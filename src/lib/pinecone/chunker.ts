import crypto from 'node:crypto';
import { marked, type Token, type Tokens } from 'marked';
import {
  getExamContract,
  hasExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import {
  evaluateIndexedCorpusUrl,
  type PolicyExamContractLike,
  type PolicyManifestEntry,
} from '@/lib/content/exam-url-policy';
import {
  detectDuplicateAndSampleMatches,
  type SampleQuestionFingerprint,
} from '@/lib/content/qa/fingerprints';
import type { GuideUrlGateEnv } from '@/lib/lesson/official-urls';
import {
  DOC_VERSION,
  EXAM_GUIDE_VERSION,
  type CuratedDocEntry,
  type ScopeStatus,
} from './corpus-manifest';
import { validateChunkDocumentSchema } from './index-schema';

export type SampleQuestionFingerprintInput = string | SampleQuestionFingerprint;

export const CHUNK_MIN_TOKENS = 100 as const;
export const CHUNK_TARGET_MIN_TOKENS = 300 as const;
export const CHUNK_TARGET_MAX_TOKENS = 500 as const;
export const CHUNK_HARD_MAX_TOKENS = 800 as const;

const CHARS_PER_TOKEN = 4;
const TARGET_MAX_CHARS = 1800; // ~450 tokens (inside 300–500 target)
const HARD_MAX_CHARS = 3100; // ~775 tokens (strictly <= 800 hard max)
const MIN_MERGE_CHARS = CHUNK_MIN_TOKENS * CHARS_PER_TOKEN; // ~100 tokens min floor

export type CorpusRejectionCode =
  | 'DISALLOWED_URL'
  | 'OUT_OF_SCOPE_SUBTREE'
  | 'SAMPLE_QUESTION_REJECTED'
  | 'AUTHORED_CONTENT_REJECTED'
  | 'INVALID_CHUNK_SCHEMA';

export class CorpusRejectionError extends Error {
  readonly code: CorpusRejectionCode;
  readonly docSlug: string;

  constructor(code: CorpusRejectionCode, docSlug: string, message: string) {
    super(`[${code}] (${docSlug}): ${message}`);
    this.name = 'CorpusRejectionError';
    this.code = code;
    this.docSlug = docSlug;
  }
}

export interface ChunkDocument {
  _id: string;
  chunk_text: string;
  heading_path: string;
  identifiers: string;
  // Filterable metadata (exact 10 fields on Pinecone Document Index)
  section_key: string;
  doc_slug: string;
  source_portal: string;
  exam_domains: string[];
  task_statements: string[];
  product_area: string;
  scope_status: ScopeStatus;
  symbols: string[];
  exam_guide_version: string;
  doc_version: string;
  // Display-only metadata (unindexed)
  canonical_url: string;
  section_anchor: string;
  citation_url: string;
  doc_title: string;
  chunk_index: number;
  chunk_count: number;
  content_hash: string;
  pdf_page?: number;
}

/**
 * Deterministic token estimator (~4 chars per token for English prose + code).
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / CHARS_PER_TOKEN);
}

export function slugifyAnchor(heading: string): string {
  const slug = heading
    .toLowerCase()
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
  return slug || 'overview';
}

const SAMPLE_QUESTION_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'sample_question_numbered', regex: /\bsample\s+question\s+\d+\b/i },
  { label: 'section_9_sample_questions', regex: /(?:^|\n)\s*(?:#{1,4}\s*)?9\.\s*sample\s+questions\b/i },
  { label: 'section_7_sample_questions', regex: /(?:^|\n)\s*(?:#{1,4}\s*)?7\.\s*sample\s+questions\b/i },
  { label: 'unnumbered_sample_item', regex: /(?:^|\n)\s*(?:#{1,4}\s*)?sample\s+[1-9]\d*\s*(?:[:–—-]|$)/im },
  { label: 'answer_key_and_rationale', regex: /\banswer\s+key\s+and\s+rationale\b/i },
  { label: 'correct_answer_key', regex: /\bcorrect\s+answer\s*:\s*[A-D]\b/i },
  { label: 'exam_answer_key_heading', regex: /(?:^|\n)\s*(?:#{1,4}\s*)?(?:10\.\s*)?sample\s+question\s+answer\s+key\b/i },
];

const AUTHORED_CONTENT_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'correct_option_id', regex: /\bcorrect_option_id\s*:/i },
  { label: 'per_option_rationales', regex: /\bper_option_rationales\s*:/i },
  { label: 'distractor_flaw_type', regex: /\bdistractor_flaw_type\s*:/i },
  { label: 'grading_source_refs', regex: /\bgrading_source_refs\s*:/i },
  { label: 'lesson_teaching_beats', regex: /\bteaching_beats\s*:/i },
  { label: 'answer_key_yaml', regex: /(?:^|\n)\s*answer_key\s*:\s*\n/i },
];

/**
 * Detects Exam Guide sample question markers or operator-supplied private fingerprints.
 */
export function detectSampleQuestionContent(
  text: string,
  extraFingerprints?: ReadonlyArray<SampleQuestionFingerprintInput>
): string | null {
  for (const { label, regex } of SAMPLE_QUESTION_PATTERNS) {
    if (regex.test(text)) {
      return `Detected Exam Guide sample question marker (${label})`;
    }
  }
  if (extraFingerprints && extraFingerprints.length > 0) {
    const stringNeedles: string[] = [];
    const canonicalFingerprints: SampleQuestionFingerprint[] = [];
    for (const fp of extraFingerprints) {
      if (typeof fp === 'string') {
        stringNeedles.push(fp);
      } else {
        canonicalFingerprints.push(fp);
      }
    }

    if (stringNeedles.length > 0) {
      const normalized = text.toLowerCase().replace(/\s+/g, ' ');
      for (const fp of stringNeedles) {
        const needle = fp.trim().toLowerCase().replace(/\s+/g, ' ');
        if (needle.length >= 16 && normalized.includes(needle)) {
          return `Matched excluded Exam Guide sample question fingerprint`;
        }
      }
    }

    if (canonicalFingerprints.length > 0) {
      const scan = detectDuplicateAndSampleMatches(
        [{ itemId: 'corpus_chunk', bank: 'concept_check', stem: text }],
        { sampleFingerprints: canonicalFingerprints }
      );
      if (scan.sampleMatches.length > 0) {
        const hit = scan.sampleMatches[0];
        return `Matched excluded Exam Guide sample question fingerprint (${hit.sampleId}, ${hit.matchKind})`;
      }
    }
  }
  return null;
}

/**
 * Detects authored Introspect Lesson, Topic Test, Mock Exam, or answer-key content
 * that must NEVER enter Pinecone (ADR-0002).
 */
export function detectAuthoredContent(text: string): string | null {
  for (const { label, regex } of AUTHORED_CONTENT_PATTERNS) {
    if (regex.test(text)) {
      return `Detected app-authored Lesson/Assessment content marker (${label})`;
    }
  }
  return null;
}

export interface ChunkPolicyOptions {
  examCode?: string;
  guideVersion?: string;
  contract?: PolicyExamContractLike | null;
  manifest?: ReadonlyArray<PolicyManifestEntry>;
  env?: GuideUrlGateEnv;
}

export interface UnnumberedExamGuideDomainSpec {
  readonly domainNumber: number;
  readonly domainId: string;
  readonly title?: string;
}

export interface UnnumberedExamGuideSkillSpec {
  readonly domainId: string;
  readonly taskStatementId: string;
  readonly title: string;
}

export interface UnnumberedExamGuideSpec {
  readonly examCode: string;
  readonly guideVersion: string;
  readonly domains: readonly UnnumberedExamGuideDomainSpec[];
  readonly skills: readonly UnnumberedExamGuideSkillSpec[];
}

/**
 * Builds an unnumbered Exam Guide cutter spec purely from a typed ExamContract
 * (ordered domains -> 1-indexed domain numbers, official skill titles -> prefixed
 * skill/domain IDs, and guide version). Never reads a syllabus file from disk.
 */
export function buildUnnumberedExamGuideSpecFromContract(
  contract: Pick<ExamContract, 'examCode' | 'guideVersion' | 'examDomains' | 'taskStatements'>
): UnnumberedExamGuideSpec {
  const orderedDomains = [...contract.examDomains].sort(
    (a, b) => a.displayOrder - b.displayOrder
  );
  const domains: UnnumberedExamGuideDomainSpec[] = orderedDomains.map((d, idx) => ({
    domainNumber: idx + 1,
    domainId: d.domainId,
    title: d.title,
  }));
  const orderedSkills = [...contract.taskStatements].sort(
    (a, b) => a.displayOrder - b.displayOrder
  );
  const skills: UnnumberedExamGuideSkillSpec[] = orderedSkills.map((ts) => ({
    domainId: ts.domainId,
    taskStatementId: ts.taskStatementId,
    title: ts.title,
  }));
  return {
    examCode: contract.examCode,
    guideVersion: contract.guideVersion,
    domains,
    skills,
  };
}

/**
 * Validates that a manifest entry passes Part 2 Indexed-corpus URL rules for its exam,
 * rejecting `linkOnly: true` entries, off-limits subtrees, unmanifested URLs, and other
 * exams' guide PDFs.
 */
export function assertEntryAllowedForIngestion(
  entry: CuratedDocEntry,
  options?: ChunkPolicyOptions
): void {
  if (entry.linkOnly === true) {
    throw new CorpusRejectionError(
      'DISALLOWED_URL',
      entry.docSlug,
      `Manifest entry "${entry.docSlug}" is marked linkOnly: true and cannot be ingested`
    );
  }

  const examCode = options?.examCode ?? options?.contract?.examCode ?? 'ccar-f';
  const guideVersion = options?.guideVersion ?? options?.contract?.guideVersion;
  const contract =
    options?.contract !== undefined
      ? options.contract
      : guideVersion && hasExamContract(examCode, guideVersion)
        ? getExamContract(examCode, guideVersion)
        : undefined;
  const policyOpts = {
    guideVersion,
    contract,
    manifest: options?.manifest,
    docSlug: entry.docSlug,
    env: options?.env,
  };

  for (const [label, url] of [
    ['sourceUrl', entry.sourceUrl],
    ['canonicalUrl', entry.canonicalUrl],
  ] as const) {
    const res = evaluateIndexedCorpusUrl(url, examCode, policyOpts);
    if (!res.allowed) {
      const code: CorpusRejectionCode =
        res.ruleId && res.ruleId !== 'authored_content_forbidden'
          ? 'OUT_OF_SCOPE_SUBTREE'
          : 'DISALLOWED_URL';
      throw new CorpusRejectionError(
        code,
        entry.docSlug,
        `${label} "${url}" rejected by Indexed-corpus policy: ${res.reason ?? 'disallowed URL'}`
      );
    }
  }
}

/**
 * Extracts exact technical symbols/identifiers for both `identifiers` (BM25 string)
 * and `symbols` (exact case-/punctuation-preserving metadata array).
 */
export function extractTechnicalSymbols(text: string, headingPath: string): {
  symbols: string[];
  identifiers: string;
} {
  const combined = `${headingPath}\n${text}`;
  const found = new Set<string>();

  const patterns: RegExp[] = [
    // CLI flags like --max-turns, --output-format, --json-schema, --allowedTools, -p
    /(?:^|[\s(`"'])(--[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}|-[pP]\b)/g,
    // File paths & config files (.mcp.json, ~/.claude.json, .claude/settings.json, CLAUDE.md, REVIEW.md, SKILL.md)
    /(?:^|[\s(`"'])((?:~\/|\.?\/)?(?:\.claude\/[a-zA-Z0-9_./*-]+|\.mcp\.json|~\/\.claude\.json|CLAUDE\.md|REVIEW\.md|SKILL\.md|settings\.json|settings\.local\.json))/g,
    // Env var templates like ${ENV_VAR} or ALL_CAPS_ENV
    /\$\{[A-Z][A-Z0-9_]{2,40}\}/g,
    // Slash commands like /compact, /memory
    /(?:^|[\s(`"'])(\/(?:compact|memory|permissions|hooks|mcp|clear|resume|init|review|agents))\b/g,
    // MCP JSON-RPC methods like tools/call, resources/read
    /\b(?:tools|resources|prompts)\/(?:list|call|read|subscribe|get)\b/g,
    // Inline code tokens that look like identifiers, hook events, keys, types
    /`([A-Za-z_$.-][A-Za-z0-9_.:/\-${}-]{1,48})`/g,
    // Well-known CCA-F camelCase / snake_case / PascalCase protocol identifiers
    /\b(PreToolUse|PostToolUse|PostToolUseFailure|UserPromptSubmit|SubagentStart|SubagentStop|Notification|PermissionRequest|SessionStart|SessionEnd|PreCompact|Stop|hookEventName|permissionDecision|permissionDecisionReason|updatedInput|additionalContext|continue|stopReason|suppressOutput|systemMessage|stop_reason|tool_use|end_turn|max_tokens|tool_choice|input_schema|tool_result|is_error|isError|errorCategory|isRetryable|AgentDefinition|allowedTools|disallowedTools|canUseTool|permissionMode|bypassPermissions|acceptEdits|dontAsk|fork_session|forkSession|custom_id|context:\s*fork|allowed-tools|argument-hint|matcher|mcpServers)\b/g,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(combined)) !== null) {
      const token = (match[1] ?? match[0]).trim();
      if (token.length >= 2 && token.length <= 64 && !/^\d+$/.test(token)) {
        found.add(token);
      }
    }
  }

  const priority = new Set([
    'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'hookEventName',
    'permissionDecision', 'permissionDecisionReason', 'updatedInput', 'additionalContext',
    'stop_reason', 'tool_use', 'end_turn', 'max_tokens', 'tool_choice', 'isError', 'is_error',
    'AgentDefinition', 'Task', 'allowedTools', 'canUseTool', 'permissionMode',
    'CLAUDE.md', 'REVIEW.md', 'SKILL.md', '.mcp.json', '~/.claude.json', '.claude/settings.json',
    '.claude/rules/', 'fork_session', '--resume', '--max-turns', '--max-budget-usd',
    '--output-format', '--json-schema', '--system-prompt', '--append-system-prompt', '-p',
    'custom_id', '/compact', '/memory', 'tools/call', 'resources/read', 'mcpServers',
  ]);

  const sorted = Array.from(found).sort((a, b) => {
    const pa = priority.has(a) ? 0 : 1;
    const pb = priority.has(b) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return a.localeCompare(b);
  });

  const symbols = sorted.slice(0, 40);
  const identifiers = sorted.slice(0, 80).join(' ');
  return { symbols, identifiers };
}

interface ContentBlock {
  kind: 'prose' | 'code' | 'table';
  text: string;
}

interface RawSection {
  headingPath: string;
  sectionAnchor: string;
  explicitAnchor?: string;
  blocks: ContentBlock[];
  scopeStatusOverride?: ScopeStatus;
  examDomainsOverride?: string[];
  taskStatementsOverride?: string[];
  pdfPage?: number;
}

function serializeCodeToken(token: Tokens.Code): string {
  const lang = (token.lang ?? '').trim();
  const body = token.text;
  const useTilde = /```/.test(body);
  const fence = useTilde ? '~~~' : '```';
  return `${fence}${lang}\n${body}\n${fence}`;
}

function serializeTableToken(token: Tokens.Table): string {
  const escapeCell = (s: string) => s.replace(/\n+/g, ' ').trim();
  const headerCells = token.header.map((c) => escapeCell(c.text));
  const sepCells = token.header.map((_, i) => {
    const align = token.align[i];
    if (align === 'left') return ':---';
    if (align === 'right') return '---:';
    if (align === 'center') return ':---:';
    return '---';
  });
  const lines = [
    `| ${headerCells.join(' | ')} |`,
    `| ${sepCells.join(' | ')} |`,
    ...token.rows.map((row) => `| ${row.map((c) => escapeCell(c.text)).join(' | ')} |`),
  ];
  return lines.join('\n');
}

function blocksTextLength(blocks: ReadonlyArray<ContentBlock>): number {
  if (blocks.length === 0) return 0;
  return blocks.reduce((acc, b, idx) => acc + b.text.length + (idx > 0 ? 2 : 0), 0);
}

/**
 * Markdown-AST heading splitter (`marked.lexer`) targeting H1–H4 headings:
 * - Preserves fenced code blocks and tables as typed AST blocks
 * - Never misparses `#` comments inside fenced code blocks as headings
 * - Keeps H5/H6 headings inside their enclosing H1–H4 section body
 * - Merges tiny sections under ~100 min tokens with neighbors
 */
function parseMarkdownSectionsAst(
  markdown: string,
  docTitle: string,
  overviewOnly?: boolean
): RawSection[] {
  let clean = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  clean = clean.replace(/^(?:import|export)\s+.*$/gm, '').trim();

  const tokens = marked.lexer(clean);
  const headingStack: Array<{ level: number; text: string }> = [];
  const sections: RawSection[] = [];
  let currentHeadingPath = docTitle;
  let currentAnchor = 'overview';
  let currentExplicitAnchor: string | undefined;
  let currentBlocks: ContentBlock[] = [];
  const anchorCounts = new Map<string, number>();

  const flush = () => {
    if (currentBlocks.length > 0) {
      sections.push({
        headingPath: currentHeadingPath,
        sectionAnchor: currentAnchor,
        explicitAnchor: currentExplicitAnchor,
        blocks: currentBlocks,
      });
    }
    currentBlocks = [];
  };

  for (const token of tokens as Token[]) {
    if (token.type === 'space') {
      continue;
    }

    if (token.type === 'heading') {
      const h = token as Tokens.Heading;
      if (h.depth >= 1 && h.depth <= 4) {
        flush();
        const rawText = h.text.trim();
        const explicitIdMatch = rawText.match(/\{#([^}]+)\}/);
        const text = rawText.replace(/\s*\{#[^}]+\}\s*$/, '').trim();

        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= h.depth) {
          headingStack.pop();
        }
        headingStack.push({ level: h.depth, text });

        const pathParts = [docTitle, ...headingStack.map((item) => item.text)];
        if (pathParts.length > 1 && pathParts[0].toLowerCase() === pathParts[1].toLowerCase()) {
          pathParts.shift();
        }
        currentHeadingPath = pathParts.join(' > ');

        currentExplicitAnchor = explicitIdMatch?.[1];
        const baseAnchor = currentExplicitAnchor ?? slugifyAnchor(text);
        const count = anchorCounts.get(baseAnchor) ?? 0;
        anchorCounts.set(baseAnchor, count + 1);
        currentAnchor = count === 0 ? baseAnchor : `${baseAnchor}-${count}`;
        continue;
      }

      // H5–H6 stay inside the enclosing H1–H4 section body
      const raw = h.raw.trim();
      if (raw) currentBlocks.push({ kind: 'prose', text: raw });
      continue;
    }

    if (token.type === 'code') {
      currentBlocks.push({
        kind: 'code',
        text: serializeCodeToken(token as Tokens.Code),
      });
      continue;
    }

    if (token.type === 'table') {
      currentBlocks.push({
        kind: 'table',
        text: serializeTableToken(token as Tokens.Table),
      });
      continue;
    }

    const raw = (token.raw ?? '').trim();
    if (raw) {
      currentBlocks.push({ kind: 'prose', text: raw });
    }
  }
  flush();

  if (overviewOnly) {
    return sections.slice(0, 3).map((s) => ({
      ...s,
      scopeStatusOverride: 'conceptual_only' as ScopeStatus,
    }));
  }

  // Merge tiny sections under MIN_MERGE_CHARS (~100 tokens) cleanly with a neighbor
  const merged: RawSection[] = [];
  let pendingLeadingTiny: RawSection | null = null;

  for (const sec of sections) {
    const secLen = blocksTextLength(sec.blocks);
    if (pendingLeadingTiny) {
      const subTitle = pendingLeadingTiny.headingPath.split(' > ').pop();
      const leadingBlocks: ContentBlock[] = [
        ...(subTitle ? [{ kind: 'prose' as const, text: `### ${subTitle}` }] : []),
        ...pendingLeadingTiny.blocks,
      ];
      sec.blocks = [...leadingBlocks, ...sec.blocks];
      pendingLeadingTiny = null;
    }

    const updatedLen = blocksTextLength(sec.blocks);
    if (updatedLen < MIN_MERGE_CHARS) {
      if (
        merged.length > 0 &&
        blocksTextLength(merged[merged.length - 1].blocks) + updatedLen + 20 <= TARGET_MAX_CHARS
      ) {
        const subTitle = sec.headingPath.split(' > ').pop();
        merged[merged.length - 1].blocks.push(
          ...(subTitle ? [{ kind: 'prose' as const, text: `### ${subTitle}` }] : []),
          ...sec.blocks
        );
      } else if (merged.length === 0) {
        pendingLeadingTiny = sec;
      } else {
        merged.push(sec);
      }
    } else {
      merged.push(sec);
    }
  }

  if (pendingLeadingTiny) {
    merged.push(pendingLeadingTiny);
  }

  return merged;
}

/**
 * Splits an oversized code block ONLY at newline boundaries, preserving the exact
 * opening fence + language tag and matching closing fence in every split chunk.
 */
function splitOversizedCode(codeText: string, maxChars: number): string[] {
  if (codeText.length <= maxChars) return [codeText];
  const lines = codeText.split('\n');
  const openFence = lines[0];
  const fenceChar = openFence.trim().startsWith('~') ? '~' : '`';
  const hasCloseFence =
    lines.length > 1 && new RegExp(`^\\s*${fenceChar}{3,}\\s*$`).test(lines[lines.length - 1]);
  const closeFence = hasCloseFence ? lines[lines.length - 1] : fenceChar.repeat(3);
  const inner = lines.slice(1, hasCloseFence ? -1 : undefined);
  const overhead = openFence.length + closeFence.length + 2;
  const maxInnerLine = Math.max(40, maxChars - overhead);

  const normalizedLines: string[] = [];
  for (const line of inner) {
    if (line.length <= maxInnerLine) {
      normalizedLines.push(line);
    } else {
      for (let pos = 0; pos < line.length; pos += maxInnerLine) {
        normalizedLines.push(line.slice(pos, pos + maxInnerLine));
      }
    }
  }

  const parts: string[] = [];
  let cur: string[] = [];
  let curLen = overhead;

  for (const l of normalizedLines) {
    if (cur.length > 0 && curLen + l.length + 1 > maxChars) {
      parts.push([openFence, ...cur, closeFence].join('\n'));
      cur = [l];
      curLen = overhead + l.length + 1;
    } else {
      cur.push(l);
      curLen += l.length + 1;
    }
  }
  if (cur.length > 0) {
    parts.push([openFence, ...cur, closeFence].join('\n'));
  }
  return parts;
}

/**
 * Splits an oversized markdown table by row groups, repeating the header + separator
 * rows in every split chunk.
 */
function splitOversizedTable(tableText: string, maxChars: number): string[] {
  if (tableText.length <= maxChars) return [tableText];
  const lines = tableText.split('\n');
  if (lines.length < 3) return [tableText.slice(0, maxChars)];
  const header = `${lines[0]}\n${lines[1]}`;
  const rows = lines.slice(2);
  const parts: string[] = [];
  let cur: string[] = [];
  let curLen = header.length;

  for (const row of rows) {
    const safeRow =
      header.length + 1 + row.length <= maxChars
        ? row
        : row.slice(0, Math.max(20, maxChars - header.length - 1));
    if (cur.length > 0 && curLen + safeRow.length + 1 > maxChars) {
      parts.push(`${header}\n${cur.join('\n')}`);
      cur = [safeRow];
      curLen = header.length + 1 + safeRow.length;
    } else {
      cur.push(safeRow);
      curLen += safeRow.length + 1;
    }
  }
  if (cur.length > 0) {
    parts.push(`${header}\n${cur.join('\n')}`);
  }
  return parts;
}

/**
 * Splits prose into chunks bounded by maxChars, preferring sentence boundaries,
 * then newline/word boundaries, and never exceeding maxChars.
 */
function splitOversizedProse(proseText: string, maxChars: number): string[] {
  if (proseText.length <= maxChars) return [proseText];
  const sentences = proseText.split(/(?<=[.!?])\s+|\n+/);
  const parts: string[] = [];
  let cur = '';

  const pushWordSafe = (segment: string) => {
    const words = segment.split(/\s+/);
    let buf = '';
    for (const w of words) {
      if (w.length > maxChars) {
        if (buf.trim()) {
          parts.push(buf.trim());
          buf = '';
        }
        for (let i = 0; i < w.length; i += maxChars) {
          parts.push(w.slice(i, i + maxChars));
        }
        continue;
      }
      if (buf && buf.length + 1 + w.length > maxChars) {
        parts.push(buf.trim());
        buf = w;
      } else {
        buf = buf ? `${buf} ${w}` : w;
      }
    }
    if (buf.trim()) parts.push(buf.trim());
  };

  for (const s of sentences) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxChars) {
      if (cur.trim()) {
        parts.push(cur.trim());
        cur = '';
      }
      pushWordSafe(trimmed);
      continue;
    }
    if (cur && cur.length + 1 + trimmed.length > maxChars) {
      parts.push(cur.trim());
      cur = trimmed;
    } else {
      cur = cur ? `${cur} ${trimmed}` : trimmed;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/**
 * Extracts a clean 10–15% (target 12.5%) prose-only trailing overlap snippet
 * aligned to a word boundary.
 */
function buildProseOverlapTail(prevProseText: string, maxAllowedOverlapChars: number): string | null {
  if (prevProseText.length < 160 || maxAllowedOverlapChars < 60) return null;
  const targetChars = Math.min(
    maxAllowedOverlapChars,
    Math.max(80, Math.round(prevProseText.length * 0.125))
  );
  const rawTail = prevProseText.slice(-targetChars).trim();
  const wordAligned = rawTail.includes(' ') ? rawTail.replace(/^\S+\s+/, '') : rawTail;
  return wordAligned.length >= 40 ? wordAligned : null;
}

function chunkSectionBlocks(section: RawSection): string[] {
  const headerPrefix = `[${section.headingPath}]\n\n`;
  const maxBodyChars = Math.max(400, HARD_MAX_CHARS - headerPrefix.length);
  const targetBodyChars = Math.min(maxBodyChars, Math.max(400, TARGET_MAX_CHARS - headerPrefix.length));

  const normalized: ContentBlock[] = [];
  for (const block of section.blocks) {
    if (block.kind === 'code') {
      const limit = block.text.length <= maxBodyChars ? maxBodyChars : Math.min(targetBodyChars, maxBodyChars);
      for (const p of splitOversizedCode(block.text, block.text.length <= maxBodyChars ? maxBodyChars : Math.max(1200, limit))) {
        normalized.push({ kind: 'code', text: p });
      }
    } else if (block.kind === 'table') {
      for (const p of splitOversizedTable(block.text, block.text.length <= maxBodyChars ? maxBodyChars : Math.max(1200, targetBodyChars))) {
        normalized.push({ kind: 'table', text: p });
      }
    } else if (block.text.length > targetBodyChars) {
      for (const p of splitOversizedProse(block.text, targetBodyChars)) {
        normalized.push({ kind: 'prose', text: p });
      }
    } else {
      normalized.push(block);
    }
  }

  const emittedBodies: Array<{ body: string; hasCodeOrTable: boolean }> = [];
  let curBlocks: ContentBlock[] = [];
  let curLen = 0;

  const emitChunk = () => {
    if (curBlocks.length === 0) return;
    const body = curBlocks.map((b) => b.text).join('\n\n').trim();
    if (body) {
      emittedBodies.push({
        body,
        hasCodeOrTable: curBlocks.some((b) => b.kind !== 'prose'),
      });
    }
  };

  for (const block of normalized) {
    const wouldBe = curLen + (curLen > 0 ? 2 : 0) + block.text.length;
    const exceedsTarget = wouldBe > targetBodyChars;
    const exceedsHard = wouldBe > maxBodyChars;

    // Keep intact code blocks with their preceding short lead-in prose if still <= hard max,
    // otherwise start a clean new chunk.
    const shouldSplit =
      curBlocks.length > 0 &&
      (exceedsHard || (exceedsTarget && !(block.kind === 'code' && curLen < 320 && !exceedsHard)));

    if (shouldSplit) {
      const prevBlocks = curBlocks;
      emitChunk();

      // Apply 10–15% prose-only overlap strictly between prose chunks (never across code/tables)
      const prevTailBlock = prevBlocks[prevBlocks.length - 1];
      if (prevTailBlock?.kind === 'prose' && block.kind === 'prose') {
        const prevAllProse = prevBlocks
          .filter((b) => b.kind === 'prose')
          .map((b) => b.text)
          .join('\n\n');
        const remainingForOverlap = maxBodyChars - block.text.length - 4;
        const overlap = buildProseOverlapTail(prevAllProse, Math.min(360, remainingForOverlap));
        curBlocks = overlap ? [{ kind: 'prose', text: overlap }, block] : [block];
      } else {
        curBlocks = [block];
      }
      curLen = blocksTextLength(curBlocks);
    } else {
      curBlocks.push(block);
      curLen = wouldBe;
    }
  }
  emitChunk();

  // Merge a tiny trailing prose chunk (< 100 tokens) back into the previous prose chunk if it stays <= hard max
  if (emittedBodies.length >= 2) {
    const last = emittedBodies[emittedBodies.length - 1];
    const prev = emittedBodies[emittedBodies.length - 2];
    if (
      !last.hasCodeOrTable &&
      !prev.hasCodeOrTable &&
      last.body.length < MIN_MERGE_CHARS &&
      prev.body.length + 2 + last.body.length <= maxBodyChars
    ) {
      prev.body = `${prev.body}\n\n${last.body}`;
      emittedBodies.pop();
    }
  }

  return emittedBodies.map(({ body }) => `${headerPrefix}${body}`);
}

export interface ChunkMarkdownOptions extends ChunkPolicyOptions {
  extraSampleQuestionFingerprints?: ReadonlyArray<SampleQuestionFingerprintInput>;
  examGuideVersion?: string;
}

export interface ChunkUnnumberedExamGuideOptions extends ChunkMarkdownOptions {
  guideSpec?: UnnumberedExamGuideSpec;
  contract?: ExamContract;
}

/**
 * Chunks an official Markdown document using Markdown-AST heading boundaries (H1–H4),
 * enforcing the Part 2 Indexed-corpus URL policy, contract subtree exclusions, zero
 * sample-question leakage, and zero app-authored Lesson/Assessment content.
 */
export function chunkMarkdownDocument(
  entry: CuratedDocEntry,
  markdown: string,
  options?: ChunkMarkdownOptions
): ChunkDocument[] {
  assertEntryAllowedForIngestion(entry, options);

  const authoredReason = detectAuthoredContent(markdown);
  if (authoredReason) {
    throw new CorpusRejectionError('AUTHORED_CONTENT_REJECTED', entry.docSlug, authoredReason);
  }

  const sampleReason = detectSampleQuestionContent(
    markdown,
    options?.extraSampleQuestionFingerprints
  );
  if (sampleReason) {
    throw new CorpusRejectionError('SAMPLE_QUESTION_REJECTED', entry.docSlug, sampleReason);
  }

  const sections = parseMarkdownSectionsAst(markdown, entry.docTitle, entry.overviewOnly);
  return materializeSections(entry, sections, options);
}

/**
 * Parses Exam Guide v1.2 PDF page-separated text (from `pdftotext`), keeping §3–§8 & §17
 * (`#page=N` citation anchors) while strictly EXCLUDING §9 (12 public sample questions)
 * and §10 Answer Key per ADR-0002.
 */
export function chunkExamGuidePdfText(
  entry: CuratedDocEntry,
  rawPdfText: string,
  options?: ChunkMarkdownOptions
): ChunkDocument[] {
  assertEntryAllowedForIngestion(entry, options);

  const pages = rawPdfText.split('\f');
  const sections: RawSection[] = [];

  let currentSectionTitle = 'Overview';
  let currentSectionNumber = 0;
  let currentAnchor = 'overview';
  let currentPage = 1;
  let buffer: string[] = [];
  let excludedSampleSection = false;

  const flush = () => {
    const body = buffer.join('\n').trim();
    if (!body || excludedSampleSection) {
      buffer = [];
      return;
    }
    const isOutOfScopeSection =
      currentSectionNumber === 17 || /out[- ]of[- ]scope/i.test(currentSectionTitle);
    const keep =
      currentSectionNumber === 3 ||
      (currentSectionNumber >= 4 && currentSectionNumber <= 8) ||
      isOutOfScopeSection ||
      /domain\s+[1-5]|task statement|exercise\s+[1-4]|out[- ]of[- ]scope|in[- ]scope|scenario/i.test(
        currentSectionTitle
      );

    if (keep && body.length > 60) {
      sections.push({
        headingPath: `${entry.docTitle} > ${currentSectionTitle}`,
        sectionAnchor: currentAnchor,
        blocks: [{ kind: 'prose', text: body }],
        scopeStatusOverride: isOutOfScopeSection ? 'out_of_scope_rule' : entry.scopeStatus,
        pdfPage: currentPage,
      });
    }
    buffer = [];
  };

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const pageNum = pIdx + 1;
    const lines = pages[pIdx].split('\n').map((l) => l.trimEnd());
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        buffer.push('');
        continue;
      }
      const secMatch = trimmed.match(/^(\d{1,2})\.\s+([A-Z][^\n]{3,90})$/);
      const domainMatch = trimmed.match(/^(Domain\s+[1-5]\s*[:–-].{3,100})$/i);
      const taskMatch = trimmed.match(/^(Task Statement\s+\d\.\d\s*[:–-].{3,120})$/i);
      const exMatch = trimmed.match(/^(Exercise\s+[1-4]\s*[:–-].{3,120})$/i);
      const outScopeSub = trimmed.match(
        /^(Out-of-Scope Topics|Explicitly Out-of-Scope|In-Scope Technologies.*)$/i
      );

      const secMatchNum = secMatch ? Number(secMatch[1]) : null;
      const secHeadingText = secMatch ? secMatch[2].trim() : '';
      const looksLikeSentence = /[.?!,;:]\s*$/.test(secHeadingText);
      const isAnswerKeyHeading =
        secMatchNum === 10 && /sample question|answer key/i.test(secHeadingText);
      const isTopLevelSection =
        secMatch !== null &&
        secMatchNum !== null &&
        secMatchNum > currentSectionNumber &&
        secMatchNum <= 20 &&
        !looksLikeSentence &&
        (!excludedSampleSection || isAnswerKeyHeading || secMatchNum >= 13);

      if (isTopLevelSection && secMatch && secMatchNum !== null) {
        flush();
        currentSectionNumber = secMatchNum;
        currentSectionTitle = `${secMatchNum}. ${secHeadingText}`;
        currentAnchor = `page-${pageNum}-${slugifyAnchor(secHeadingText).slice(0, 40)}`;
        currentPage = pageNum;
        // Strictly exclude §9 Sample Questions and §10 Answer Key
        excludedSampleSection =
          secMatchNum === 9 ||
          secMatchNum === 10 ||
          /sample question|answer key/i.test(secHeadingText);
        continue;
      }

      if (!excludedSampleSection && (domainMatch || taskMatch || exMatch || outScopeSub)) {
        flush();
        const heading = (domainMatch?.[1] || taskMatch?.[1] || exMatch?.[1] || outScopeSub?.[1])!;
        currentSectionTitle = heading;
        currentAnchor = `page-${pageNum}-${slugifyAnchor(heading).slice(0, 40)}`;
        currentPage = pageNum;
        continue;
      }

      if (!excludedSampleSection) {
        buffer.push(line);
      }
    }
  }
  flush();

  return materializeSections(entry, sections, options);
}

function normalizeUnnumberedGuideHeading(text: string): string {
  return text
    .replace(/^[•·▪‣◦*-]\s+/, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[:.;\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isUnnumberedGuideRunningHeaderOrPageNumber(trimmedLine: string): boolean {
  if (/^claude\s+certification\s+program(?:\s*[|·•–—-]?\s*exam\s+guide)?$/i.test(trimmedLine)) {
    return true;
  }
  if (/^exam\s+guide$/i.test(trimmedLine)) {
    return true;
  }
  if (/^(?:page\s+)?\d{1,3}(?:\s+of\s+\d{1,3})?$/i.test(trimmedLine)) {
    return true;
  }
  return false;
}

/**
 * Second Exam Guide PDF cutter for unnumbered exam guides (`ccdv-f`, `ccar-p`, `ccdv-p`,
 * and test fixtures like `demo-f`), driven strictly by a typed exam-contract guide spec
 * (never reading a syllabus file from disk).
 *
 * - Strips running headers (`Claude Certification Program` / `Exam guide`) and page numbers.
 * - Drops sections `1.`–`3.`, `7. Sample Questions` (`Sample 1`–`Sample 3`,
 *   `Answer key and rationale`, through `8. How the Exam Is Scored`), and `9.` onward.
 * - Keeps `4.` (`Exam Details at a Glance`), `5.` (`Exam Content Outline (Blueprint)`,
 *   cutting at every `Domain N:` and matching official skill heading), `6.` (`How to Prepare`),
 *   and `8.` (`How the Exam Is Scored`).
 * - Applies per-section `exam_domains` and `task_statements` overrides:
 *   - Matched official skill under `Domain N:`: `[domainId]` / `[skillId]`
 *   - `Domain N:` intro prose before first skill: `[domainId]` / `[]`
 *   - Kept non-domain sections (`4.`, `5.` intro, `6.`, `8.`): all exam domain IDs / `[]`
 * - Stamps `exam_guide_version` from the guide spec / contract (never hard-coded `'1.2'`).
 */
export function chunkUnnumberedExamGuidePdfText(
  entry: CuratedDocEntry,
  rawPdfText: string,
  options: ChunkUnnumberedExamGuideOptions
): ChunkDocument[] {
  const guideSpec =
    options.guideSpec ??
    (options.contract ? buildUnnumberedExamGuideSpecFromContract(options.contract) : null);
  if (!guideSpec) {
    throw new Error(
      `chunkUnnumberedExamGuidePdfText requires a typed guideSpec or ExamContract for "${entry.docSlug}"`
    );
  }

  const examCode = options.examCode ?? guideSpec.examCode;
  const guideVersion = options.examGuideVersion ?? options.guideVersion ?? guideSpec.guideVersion;
  const effectiveOpts: ChunkMarkdownOptions = {
    ...options,
    examCode,
    guideVersion,
    examGuideVersion: guideVersion,
  };

  assertEntryAllowedForIngestion(entry, effectiveOpts);

  const orderedDomains = [...guideSpec.domains].sort(
    (a, b) => a.domainNumber - b.domainNumber
  );
  const allDomainIds = orderedDomains.map((d) => d.domainId);
  const domainByNumber = new Map<number, UnnumberedExamGuideDomainSpec>(
    orderedDomains.map((d) => [d.domainNumber, d])
  );

  const skillsByDomainId = new Map<string, Map<string, UnnumberedExamGuideSkillSpec>>();
  for (const skill of guideSpec.skills) {
    const key = normalizeUnnumberedGuideHeading(skill.title);
    if (!key) continue;
    let domainMap = skillsByDomainId.get(skill.domainId);
    if (!domainMap) {
      domainMap = new Map();
      skillsByDomainId.set(skill.domainId, domainMap);
    }
    domainMap.set(key, skill);
  }

  const pages = rawPdfText.split('\f');
  const sections: RawSection[] = [];

  let currentSectionNumber = 0;
  let currentSectionTitle = 'Overview';
  let currentAnchor = 'overview';
  let currentPage = 1;
  let currentDomainId: string | null = null;
  let currentDomainHeading: string | null = null;
  let currentExamDomains: string[] = allDomainIds;
  let currentTaskStatements: string[] = [];
  let inKeptSection = false;
  let excludedSampleSection = false;
  let droppedTailSection = false;
  let buffer: string[] = [];

  const flush = () => {
    const body = buffer.join('\n').trim();
    buffer = [];
    if (!body || !inKeptSection || excludedSampleSection || droppedTailSection) {
      return;
    }
    sections.push({
      headingPath: `${entry.docTitle} > ${currentSectionTitle}`,
      sectionAnchor: currentAnchor,
      blocks: [{ kind: 'prose', text: body }],
      scopeStatusOverride: entry.scopeStatus,
      examDomainsOverride: [...currentExamDomains],
      taskStatementsOverride: [...currentTaskStatements],
      pdfPage: currentPage,
    });
  };

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const pageNum = pIdx + 1;
    const rawLines = pages[pIdx].split('\n').map((l) => l.trimEnd());

    for (let lIdx = 0; lIdx < rawLines.length; lIdx++) {
      const line = rawLines[lIdx];
      const trimmed = line.trim();
      if (!trimmed) {
        if (inKeptSection && !excludedSampleSection && !droppedTailSection) {
          buffer.push('');
        }
        continue;
      }

      if (isUnnumberedGuideRunningHeaderOrPageNumber(trimmed)) {
        continue;
      }

      // Check top-level numbered section heading (1..15)
      const secMatch = trimmed.match(/^(\d{1,2})\.\s+([A-Z][^\n]{2,120})$/);
      const secMatchNum = secMatch ? Number(secMatch[1]) : null;
      const secHeadingText = secMatch ? secMatch[2].trim() : '';
      const looksLikeSentence = /[.?!,;:]\s*$/.test(secHeadingText);
      const canTransitionOutOfSample =
        !excludedSampleSection ||
        (secMatchNum === 8 && /\bscor(?:ed|ing)\b/i.test(secHeadingText)) ||
        (secMatchNum !== null &&
          secMatchNum >= 9 &&
          /\b(?:registration|scheduling|policies|retake|accommodations|security|validity|document\s+control|resources|support|appendix)\b/i.test(
            secHeadingText
          ));

      const isTopLevelSection =
        secMatch !== null &&
        secMatchNum !== null &&
        secMatchNum > currentSectionNumber &&
        secMatchNum <= 20 &&
        !looksLikeSentence &&
        canTransitionOutOfSample;

      if (isTopLevelSection && secMatchNum !== null) {
        flush();
        currentSectionNumber = secMatchNum;
        currentSectionTitle = `${secMatchNum}. ${secHeadingText}`;
        currentAnchor = `page-${pageNum}-${slugifyAnchor(secHeadingText).slice(0, 40)}`;
        currentPage = pageNum;
        currentDomainId = null;
        currentDomainHeading = null;
        currentExamDomains = allDomainIds;
        currentTaskStatements = [];

        if (secMatchNum === 7 || /\bsample\s+questions\b/i.test(secHeadingText)) {
          excludedSampleSection = true;
          inKeptSection = false;
          droppedTailSection = false;
        } else if (secMatchNum >= 9) {
          excludedSampleSection = false;
          inKeptSection = false;
          droppedTailSection = true;
        } else if (secMatchNum === 4 || secMatchNum === 5 || secMatchNum === 6 || secMatchNum === 8) {
          excludedSampleSection = false;
          droppedTailSection = false;
          inKeptSection = true;
        } else {
          // 1..3 dropped
          excludedSampleSection = false;
          droppedTailSection = false;
          inKeptSection = false;
        }
        continue;
      }

      if (excludedSampleSection || droppedTailSection || !inKeptSection) {
        continue;
      }

      // Inside section 5 (Exam Content Outline): cut at Domain N: and official skill headings
      if (currentSectionNumber === 5) {
        const domainMatch = trimmed.match(/^(Domain\s+([1-9]\d*)\s*[:–—-]\s*.{2,160})$/i);
        if (domainMatch) {
          const domNum = Number(domainMatch[2]);
          const domSpec = domainByNumber.get(domNum);
          if (domSpec) {
            flush();
            currentDomainId = domSpec.domainId;
            currentDomainHeading = domainMatch[1].trim();
            currentSectionTitle = currentDomainHeading;
            currentAnchor = `page-${pageNum}-${slugifyAnchor(currentDomainHeading).slice(0, 40)}`;
            currentPage = pageNum;
            currentExamDomains = [domSpec.domainId];
            currentTaskStatements = [];
            continue;
          }
        }

        if (currentDomainId) {
          const domainSkills = skillsByDomainId.get(currentDomainId);
          if (domainSkills && domainSkills.size > 0) {
            const singleNorm = normalizeUnnumberedGuideHeading(trimmed);
            let matchedSkill = domainSkills.get(singleNorm);
            let inlineRemainder = '';

            // Support wrapped 2-line skill heading when pdftotext breaks a long title across lines
            if (!matchedSkill && lIdx + 1 < rawLines.length) {
              const nextTrimmed = rawLines[lIdx + 1].trim();
              if (
                nextTrimmed &&
                !isUnnumberedGuideRunningHeaderOrPageNumber(nextTrimmed)
              ) {
                const combinedNorm = normalizeUnnumberedGuideHeading(`${trimmed} ${nextTrimmed}`);
                const twoLineSkill = domainSkills.get(combinedNorm);
                if (twoLineSkill) {
                  matchedSkill = twoLineSkill;
                  lIdx += 1;
                }
              }
            }

            // Support "Official skill title: inline detail..."
            if (!matchedSkill) {
              const colonIdx = trimmed.indexOf(':');
              if (colonIdx > 0) {
                const beforeColon = normalizeUnnumberedGuideHeading(trimmed.slice(0, colonIdx));
                const prefixSkill = domainSkills.get(beforeColon);
                if (prefixSkill) {
                  matchedSkill = prefixSkill;
                  inlineRemainder = trimmed.slice(colonIdx + 1).trim();
                }
              }
            }

            if (matchedSkill) {
              flush();
              currentSectionTitle = currentDomainHeading
                ? `${currentDomainHeading} > ${matchedSkill.title}`
                : matchedSkill.title;
              currentAnchor = `page-${pageNum}-${slugifyAnchor(matchedSkill.title).slice(0, 40)}`;
              currentPage = pageNum;
              currentExamDomains = [matchedSkill.domainId];
              currentTaskStatements = [matchedSkill.taskStatementId];
              if (inlineRemainder) {
                buffer.push(inlineRemainder);
              }
              continue;
            }
          }
        }
      }

      buffer.push(line);
    }
  }
  flush();

  return materializeSections(entry, sections, effectiveOpts);
}

function materializeSections(
  entry: CuratedDocEntry,
  sections: RawSection[],
  options?: ChunkMarkdownOptions
): ChunkDocument[] {
  const docs: ChunkDocument[] = [];
  const usedSectionKeys = new Map<string, number>();
  const extraSampleQuestionFingerprints = options?.extraSampleQuestionFingerprints;
  const examCode = options?.examCode ?? options?.contract?.examCode ?? 'ccar-f';
  const guideVersion = options?.guideVersion ?? options?.contract?.guideVersion;
  const contract =
    options?.contract !== undefined
      ? options.contract
      : guideVersion && hasExamContract(examCode, guideVersion)
        ? getExamContract(examCode, guideVersion)
        : undefined;
  const examGuideVersion = options?.examGuideVersion ?? guideVersion ?? EXAM_GUIDE_VERSION;

  for (const sec of sections) {
    const rawKey = `${entry.docSlug}#${sec.sectionAnchor}`;
    const keyCount = usedSectionKeys.get(rawKey) ?? 0;
    usedSectionKeys.set(rawKey, keyCount + 1);
    const sectionAnchor = keyCount === 0 ? sec.sectionAnchor : `${sec.sectionAnchor}-${keyCount}`;
    const sectionKey = `${entry.docSlug}#${sectionAnchor}`;

    const chunkTexts = chunkSectionBlocks(sec);
    const chunkCount = chunkTexts.length;

    for (let idx = 0; idx < chunkCount; idx++) {
      const chunkText = chunkTexts[idx];

      // Defense-in-depth post-chunk guard against sample-question or authored-content leakage
      const leakedSample = detectSampleQuestionContent(chunkText, extraSampleQuestionFingerprints);
      if (leakedSample) {
        throw new CorpusRejectionError('SAMPLE_QUESTION_REJECTED', entry.docSlug, leakedSample);
      }
      const leakedAuthored = detectAuthoredContent(chunkText);
      if (leakedAuthored) {
        throw new CorpusRejectionError('AUTHORED_CONTENT_REJECTED', entry.docSlug, leakedAuthored);
      }

      const { symbols, identifiers } = extractTechnicalSymbols(chunkText, sec.headingPath);
      const contentHash = crypto.createHash('sha256').update(chunkText).digest('hex').slice(0, 16);
      const padded = String(idx).padStart(3, '0');
      const _id = `${sectionKey}#${padded}`;
      const citationAnchor = sec.pdfPage
        ? `page=${sec.pdfPage}`
        : entry.kind === 'html_article'
          ? sec.explicitAnchor
          : sectionAnchor;
      const citationUrl = citationAnchor
        ? `${entry.canonicalUrl}#${citationAnchor}`
        : entry.canonicalUrl;

      const citationCheck = evaluateIndexedCorpusUrl(citationUrl, examCode, {
        guideVersion,
        contract,
        manifest: options?.manifest,
        docSlug: entry.docSlug,
        env: options?.env,
      });
      if (!citationCheck.allowed) {
        throw new CorpusRejectionError(
          'DISALLOWED_URL',
          entry.docSlug,
          `Computed citationUrl "${citationUrl}" failed Indexed-corpus URL policy: ${citationCheck.reason ?? 'disallowed URL'}`
        );
      }

      const doc: ChunkDocument = {
        _id,
        chunk_text: chunkText,
        heading_path: sec.headingPath,
        identifiers: identifiers || sec.headingPath,
        section_key: sectionKey,
        doc_slug: entry.docSlug,
        source_portal: entry.sourcePortal,
        exam_domains: sec.examDomainsOverride ?? entry.examDomains,
        task_statements: sec.taskStatementsOverride ?? entry.taskStatements,
        product_area: entry.productArea,
        scope_status: sec.scopeStatusOverride ?? entry.scopeStatus,
        symbols,
        exam_guide_version: examGuideVersion,
        doc_version: DOC_VERSION,
        canonical_url: entry.canonicalUrl,
        section_anchor: sectionAnchor,
        citation_url: citationUrl,
        doc_title: entry.docTitle,
        chunk_index: idx,
        chunk_count: chunkCount,
        content_hash: contentHash,
      };
      if (sec.pdfPage !== undefined) {
        doc.pdf_page = sec.pdfPage;
      }

      const schemaCheck = validateChunkDocumentSchema(doc as unknown as Record<string, unknown>);
      if (!schemaCheck.valid) {
        throw new CorpusRejectionError(
          'INVALID_CHUNK_SCHEMA',
          entry.docSlug,
          schemaCheck.errors.join('; ')
        );
      }

      docs.push(doc);
    }
  }

  return docs;
}
