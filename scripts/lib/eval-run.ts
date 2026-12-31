import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  stepCountIs,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
  type Tool,
} from 'ai';
import { z } from 'zod';
import {
  resolvePromptExamMeta,
  type PromptExamInput,
} from '../../src/lib/ai/prompt/exam-prompt-meta';
import type { ExamCode } from '../../src/lib/content/exam-registry';
import { MAX_TASK_STATEMENT_FILTER_LENGTH } from '../../src/lib/pinecone/client';
import { PRODUCT_AREAS } from '../../src/lib/pinecone/corpus-manifest';
import { parseExamOption } from './exam-cli';

/**
 * Shared plumbing for the two manual evaluation scripts (`eval-tutor.ts`, `eval-debrief.ts`):
 * flag parsing, streaming one reply with its timings, and a run file that is saved after every
 * reply so an interrupted run can be resumed. Nothing here runs in CI against a real model.
 */

// ============================================================================
// Command-line flags
// ============================================================================

export interface FlagSpec {
  /** Flags that take a value: `--name value` or `--name=value`. */
  values: readonly string[];
  /** Flags that are either present or absent. */
  switches: readonly string[];
}

export interface ParsedFlags {
  values: Record<string, string | undefined>;
  switches: Set<string>;
}

export function parseFlags(argv: readonly string[], spec: FlagSpec): ParsedFlags {
  const parsed: ParsedFlags = { values: {}, switches: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq === -1 ? arg : arg.slice(0, eq);

    if (spec.switches.includes(name)) {
      if (eq !== -1) throw new Error(`${name} does not take a value.`);
      parsed.switches.add(name);
      continue;
    }
    if (!spec.values.includes(name)) {
      throw new Error(`Unknown option: ${arg}. Run with --help to see supported options.`);
    }
    const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
    if (value === undefined || value.trim() === '' || (eq === -1 && value.startsWith('--'))) {
      throw new Error(`${name} requires a value.`);
    }
    parsed.values[name] = value;
  }
  return parsed;
}

export const EVAL_RUN_LABELS = ['before', 'after'] as const;
export type EvalRunLabel = (typeof EVAL_RUN_LABELS)[number];

export function parseRunLabel(raw: string | undefined): EvalRunLabel | undefined {
  if (raw === undefined) return undefined;
  if (!EVAL_RUN_LABELS.includes(raw as EvalRunLabel)) {
    throw new Error(`--label must be "before" or "after", received "${raw}".`);
  }
  return raw as EvalRunLabel;
}

/** The app lets one Learner start 5 Tutor turns a minute, and a live run keeps to the same pace. */
export const DEFAULT_STARTS_PER_MINUTE = 5;

/** Waits before each live turn, so that starts are evenly spaced. The wait is never in a timing. */
export function createStartPacer(
  startsPerMinute: number = DEFAULT_STARTS_PER_MINUTE,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> } = {
    now: () => performance.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }
): () => Promise<void> {
  const gapMs = 60_000 / startsPerMinute;
  let nextAt = -Infinity;
  return async () => {
    const waitMs = nextAt - clock.now();
    if (waitMs > 0) await clock.sleep(waitMs);
    nextAt = clock.now() + gapMs;
  };
}

// ============================================================================
// Text and number helpers
// ============================================================================

/** Removes fenced blocks and inline code, so `items[1]` or a `# comment` is not read as prose. */
export function stripCode(text: string): string {
  return text
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, ' ')
    .replace(/`[^`\n]*`/g, ' ');
}

/** The middle value, or the mean of the two middle values. */
export function computeMedian(values: readonly number[]): number | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// ============================================================================
// One streamed reply
// ============================================================================

export interface EvalReply {
  text: string;
  /** Milliseconds until the first visible (non-space) text, as ADR-0007 defines first words. */
  ttftMs: number | null;
  totalMs: number | null;
  toolCalls?: string[];
  /** Set when the call failed. `text` then holds whatever arrived before the failure. */
  error?: string;
}

interface StreamPartLike {
  type: string;
  text?: string;
  toolName?: string;
  error?: unknown;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Reads a `streamText` result. It reads `stream`, not `textStream`: the AI SDK puts provider errors
 * in the stream as `error` parts, and `textStream` drops them, so a failed call looks like an
 * empty reply.
 */
export async function collectReply(
  stream: AsyncIterable<StreamPartLike>,
  startedAt: number,
  now: () => number = () => performance.now()
): Promise<EvalReply> {
  let text = '';
  let ttftMs: number | null = null;
  let error: string | undefined;
  let stepBreak = false;
  const toolCalls: string[] = [];

  try {
    for await (const part of stream) {
      if (part.type === 'text-delta' && part.text) {
        if (ttftMs === null && /\S/.test(part.text)) ttftMs = round1(now() - startedAt);
        if (stepBreak && /\S/.test(text)) text += '\n\n';
        stepBreak = false;
        text += part.text;
      } else if (part.type === 'start-step') {
        stepBreak = true;
      } else if (part.type === 'tool-call' && part.toolName) {
        toolCalls.push(part.toolName);
      } else if (part.type === 'error') {
        error ??= errorMessage(part.error);
      } else if (part.type === 'abort') {
        error ??= 'The reply was aborted.';
      }
    }
  } catch (err) {
    error ??= errorMessage(err);
  }

  text = text.trim();
  if (!error && !text) error = 'The model returned no visible text.';
  return {
    text,
    ttftMs,
    totalMs: round1(now() - startedAt),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(error ? { error } : {}),
  };
}

/**
 * Stands in for the production `search_docs` tool. The model sees the same name, description and
 * inputs for the active Exam, but a search always answers "use the evidence you have", as
 * production does once its searches are used up. That keeps both runs on the same sources.
 */
export function buildEvalSearchDocsTool(exam?: ExamCode | PromptExamInput | string | null): Tool {
  const promptInput: PromptExamInput =
    typeof exam === 'string'
      ? { examCode: parseExamOption(exam) }
      : exam ?? { examCode: 'ccar-f' };
  const meta = resolvePromptExamMeta(promptInput);
  const examLabel = meta.isCcarF ? 'CCA-F' : `${meta.fullName} (${meta.blueprintLabel})`;
  const orderedDomains = [...(meta.contract?.examDomains ?? [])].sort(
    (a, b) => a.displayOrder - b.displayOrder || a.domainId.localeCompare(b.domainId)
  );
  const domainSummary =
    orderedDomains.length > 0
      ? ` Exam Domains: ${orderedDomains.map((d) => `${d.domainId} (${d.title})`).join(', ')}.`
      : '';
  const sampleSkillIds = (meta.contract?.taskStatements ?? [])
    .slice(0, 3)
    .map((ts) => ts.taskStatementId);
  const skillSummary = meta.isCcarF
    ? sampleSkillIds.length > 0
      ? ` Filter by taskStatement using unprefixed IDs (e.g. ${sampleSkillIds.map((id) => `"${id}"`).join(', ')}).`
      : ''
    : sampleSkillIds.length > 0
      ? ` Filter by taskStatement using prefixed skill IDs (e.g. ${sampleSkillIds.map((id) => `"${id}"`).join(', ')}).`
      : ` Filter by taskStatement using prefixed skill IDs (e.g. "${meta.examCode}:1.1").`;
  const description = `Hybrid search (2-clause dense + BM25 RRF) across the active curated ${examLabel} official documentation corpus.${domainSummary}${skillSummary} Returns passages, each with its [n].`;

  const domainIds = orderedDomains.map((d) => d.domainId);
  const examDomainSchema =
    domainIds.length > 0
      ? z.enum(domainIds as [string, ...string[]]).optional()
      : meta.isCcarF
        ? z.enum(['d1', 'd2', 'd3', 'd4', 'd5']).optional()
        : z.string().trim().min(1).max(64).optional();

  const symbol = z.string().min(1).max(80);
  return tool({
    description,
    inputSchema: z.object({
      query: z.string().min(2).max(300),
      examDomain: examDomainSchema,
      taskStatement: z.string().trim().min(1).max(MAX_TASK_STATEMENT_FILTER_LENGTH).optional(),
      productArea: z.enum(PRODUCT_AREAS).optional(),
      symbols: z.union([z.array(symbol).max(6), symbol]).optional(),
      topK: z.number().int().min(1).max(8).default(5),
    }),
    execute: async () => ({
      ok: false as const,
      skipped: true,
      instruction: 'Use available verified evidence. If it does not support a claim, say so.',
      results: [],
    }),
  });
}

export async function streamEvalReply(params: {
  model: LanguageModel;
  system: string;
  messages: ModelMessage[];
  tools: Record<string, Tool>;
  maxSteps: number;
  maxOutputTokens: number;
  providerOptions?: Parameters<typeof streamText>[0]['providerOptions'];
}): Promise<EvalReply> {
  const { maxSteps, ...rest } = params;
  const toolNames = Object.keys(params.tools);
  const startedAt = performance.now();
  try {
    const result = streamText({
      ...rest,
      // A hidden retry would be counted as time to first words. Failed calls are retried by --resume.
      maxRetries: 0,
      stopWhen: stepCountIs(maxSteps),
      prepareStep: ({ steps, stepNumber }) => {
        if (stepNumber >= maxSteps - 1) return { activeTools: [] };
        const searched = steps.some((s) => s.toolCalls.some((c) => c.toolName === 'search_docs'));
        return searched ? { activeTools: toolNames.filter((n) => n !== 'search_docs') } : {};
      },
      // Errors are read from the stream; the default handler would also print them.
      onError: () => {},
    });
    return await collectReply(result.stream, startedAt);
  } catch (err) {
    return {
      text: '',
      ttftMs: null,
      totalMs: round1(performance.now() - startedAt),
      error: errorMessage(err),
    };
  }
}

// ============================================================================
// Resumable run file
// ============================================================================

/** Everything that must match before replies from two sittings may sit in one run file. */
export interface EvalRunIdentity {
  evalName: 'tutor' | 'debrief';
  /** Exam code the run evaluated; omitted in legacy files means `'ccar-f'`. */
  exam?: ExamCode;
  label: string;
  mode: 'dry-run' | 'live';
  modelId: string;
  reasoningEffort: string;
  /** Which sources the prompts carry, such as live Pinecone results or fixtures. */
  sources: string;
  /** Hash of the case ids and Learner messages. Equal in a before run and its after run. */
  caseSetSha256: string;
  /** Hash of the prompts built by the code. Shows whether the prompt changed between runs. */
  promptSha256: string;
}

export interface EvalRunHeader extends EvalRunIdentity {
  status: 'in_progress' | 'complete';
  startedAt: string;
  updatedAt: string;
}

const IDENTITY_KEYS = [
  'evalName',
  'exam',
  'label',
  'mode',
  'modelId',
  'reasoningEffort',
  'sources',
  'caseSetSha256',
  'promptSha256',
] as const satisfies readonly (keyof EvalRunIdentity)[];

export async function writeFileAtomic(filePath: string, contents: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tmpPath, contents, 'utf8');
  await fs.rename(tmpPath, filePath);
}

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export async function readRunFile<T extends { run: EvalRunHeader }>(
  filePath: string,
  evalName?: EvalRunIdentity['evalName']
): Promise<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read run file ${filePath}: ${errorMessage(err)}`);
  }
  const run = (parsed as { run?: EvalRunHeader } | null)?.run;
  if (!run || (run.evalName !== 'tutor' && run.evalName !== 'debrief')) {
    throw new Error(`${filePath} is not a run file from eval-tutor.ts or eval-debrief.ts.`);
  }
  if (evalName && run.evalName !== evalName) {
    throw new Error(`${filePath} holds a ${run.evalName} run, not a ${evalName} run.`);
  }
  return parsed as T;
}

/**
 * Returns the earlier run to continue, or null to start fresh. It never overwrites a run: an
 * existing file needs `resume`, and resuming needs the same label, model, cases and prompts.
 */
export async function openRunFile<T extends { run: EvalRunHeader }>(params: {
  filePath: string;
  resume: boolean;
  identity: EvalRunIdentity;
}): Promise<T | null> {
  const { filePath, resume, identity } = params;
  try {
    await fs.access(filePath);
  } catch {
    return null;
  }
  if (!resume) {
    throw new Error(
      `${filePath} already exists. Pass --resume to continue that run, or choose another output path.`
    );
  }
  const existing = await readRunFile<T>(filePath, identity.evalName);
  const normalizeIdentityValue = (
    key: (typeof IDENTITY_KEYS)[number],
    value: EvalRunIdentity[typeof key]
  ) => (key === 'exam' ? (value ?? 'ccar-f') : value);
  const changed = IDENTITY_KEYS.filter(
    (key) => normalizeIdentityValue(key, existing.run[key]) !== normalizeIdentityValue(key, identity[key])
  );
  if (changed.length > 0) {
    throw new Error(
      `Cannot resume ${filePath}: ${changed.join(', ')} changed since the run started. ` +
        'Mixing the replies would spoil the comparison. Start a new run at another output path.'
    );
  }
  return existing;
}
