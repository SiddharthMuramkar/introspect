import type { UIMessageChunk } from 'ai';
import { withoutRightChoices } from '@/lib/ai/view-right-choice';

/**
 * Case-insensitive normalized secret field names (all non-alphanumeric chars stripped).
 * Covers every grading key, rationale, flaw type, and server-only field across
 * ConceptChecks, Lesson assets, tool inputs, errors, SSE streams, and persisted transcripts.
 */
const NORMALIZED_SECRET_KEYS = new Set([
  'answerkey',
  'correctoptionid',
  'correctoptionids',
  'rationale',
  'rationales',
  'peroptionrationales',
  'peroptionrationalesjson',
  'explanationsummary',
  'flawtype',
  'flawtypes',
  'distractorflawtype',
  'distractorflawtypes',
  'serversecrets',
  'serversecretsjson',
  'serveronly',
  'itemkeys',
  'gradingsourcerefs',
  'gradingsourcerefsjson',
  'validationrules',
  'rightchoice',
  'rightchoices',
  'rightchoiceid',
  'rightchoiceids',
  'correctchoice',
  'correctchoices',
  'correctchoiceid',
  'correctchoiceids',
  'isright',
]);

/** Read-only view of all normalized secret field keys (for schema sync checks). */
export const FORBIDDEN_NORMALIZED_SECRET_KEYS: ReadonlySet<string> = NORMALIZED_SECRET_KEYS;

/**
 * Keys that are NEVER allowed anywhere in client payloads even AFTER a ConceptCheck is graded.
 */
const ALWAYS_FORBIDDEN_NORMALIZED_KEYS = new Set([
  'answerkey',
  'flawtype',
  'flawtypes',
  'distractorflawtype',
  'distractorflawtypes',
  'serversecrets',
  'serversecretsjson',
  'serveronly',
  'itemkeys',
  'gradingsourcerefs',
  'gradingsourcerefsjson',
  'validationrules',
  'rightchoice',
  'rightchoices',
  'rightchoiceid',
  'rightchoiceids',
  'correctchoice',
  'correctchoices',
  'correctchoiceid',
  'correctchoiceids',
  'isright',
]);

const CONCEPT_CHECK_TOOL_NAMES = new Set([
  'open_concept_check',
  'emit_concept_check',
]);

/** Choice fields the server reveals only after the Learner commits to a choice. */
const HIDDEN_SCENARIO_CHOICE_KEYS = new Set([
  'summary',
  'consequence',
  'consequenceMarkdown',
  'consequence_markdown',
  'tradeoffNote',
  'tradeoff_note',
  'riskLevel',
  'risk_level',
  'nextStageId',
  'next_stage_id',
]);

const HIDDEN_CONFIG_REFERENCE_KEYS = new Set([
  'referenceFiles',
  'referenceContent',
  'referenceSolution',
  'validationRules',
  'validation_rules',
]);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const omitKeys = (value: unknown, keys: ReadonlySet<string>): unknown =>
  isPlainRecord(value)
    ? Object.fromEntries(Object.entries(value).filter(([key]) => !keys.has(key)))
    : value;

/** True for tools whose raw input holds content the Learner must not see yet. */
export function hasServerOnlyToolInput(toolName: string): boolean {
  return toolName === 'open_scenario_walkthrough' || toolName === 'open_config_inspector';
}

/**
 * Removes reference answers and unrevealed ScenarioWalkthrough content from one tool's input.
 * Scoped to the tool on purpose: these names are valid in public state after a choice is made
 * and in older saved surfaces, so they must not join the global secret keys.
 */
export function stripServerOnlyToolInput(toolName: string, input: unknown): unknown {
  if (!hasServerOnlyToolInput(toolName)) return input;
  // A call the model got wrong can carry its whole input as one string.
  if (!isPlainRecord(input)) return {};
  if (toolName === 'open_config_inspector') {
    const visible = omitKeys(input, HIDDEN_CONFIG_REFERENCE_KEYS) as Record<string, unknown>;
    if (!('tabs' in visible)) return visible;
    return {
      ...visible,
      tabs: Array.isArray(visible.tabs)
        ? visible.tabs
            .filter(isPlainRecord)
            .map((tab) => omitKeys(tab, HIDDEN_CONFIG_REFERENCE_KEYS))
        : [],
    };
  }
  const cleaned = withoutRightChoices(input);
  if (!isPlainRecord(cleaned)) return {};
  if (!('stages' in cleaned)) return cleaned;
  const firstStage = Array.isArray(cleaned.stages) ? cleaned.stages[0] : undefined;
  if (!isPlainRecord(firstStage)) return { ...cleaned, stages: [] };
  return {
    ...cleaned,
    stages: [
      {
        ...firstStage,
        choices: Array.isArray(firstStage.choices)
          ? firstStage.choices
              .filter(isPlainRecord)
              .map((choice) => omitKeys(choice, HIDDEN_SCENARIO_CHOICE_KEYS))
          : [],
      },
    ],
  };
}

/** Outcome fields only: older saved widgets still need `nextStageId` to count what is left. */
const HIDDEN_SAVED_CHOICE_KEYS = new Set(
  [...HIDDEN_SCENARIO_CHOICE_KEYS].filter((k) => k !== 'nextStageId' && k !== 'next_stage_id')
);

/**
 * Removes choice outcomes from the stage on screen and from any full stage list in the state of a
 * ScenarioWalkthrough saved before #105. Committed outcomes stay readable in `history`.
 */
export function stripUnrevealedScenarioOutcomes(
  state: Record<string, unknown>
): Record<string, unknown> {
  const stripStage = (stage: unknown): unknown =>
    isPlainRecord(stage) && Array.isArray(stage.choices)
      ? { ...stage, choices: stage.choices.map((c) => omitKeys(c, HIDDEN_SAVED_CHOICE_KEYS)) }
      : stage;
  return {
    ...state,
    ...('currentStage' in state ? { currentStage: stripStage(state.currentStage) } : {}),
    ...(Array.isArray(state.stages) ? { stages: state.stages.map(stripStage) } : {}),
  };
}

/**
 * Structural identifier keys whose values are widget/option/file IDs rather than prose.
 * Skipping literal-prose scrubbing on these prevents model-generated ConceptCheck prose
 * collisions from corrupting surface/option IDs or triggering false-positive leak alerts.
 */
const STRUCTURAL_ID_KEYS = new Set([
  'surfaceId',
  'checkId',
  'id',
  'surface_id',
  'check_id',
  'optionId',
  'choiceId',
  'stageId',
  'nodeId',
  'edgeId',
  'fileId',
  'activeTab',
  'activeFileId',
  'lastLearnerTabId',
]);

const REDACTION_MARK = '[redacted]';

/**
 * Words of every secret field key that raw JSON-style or key=value echoes may carry inside
 * strings (e.g., malformed tool-input error messages or accidental prose echoes). Words may
 * be joined by `_`, `-` or nothing (`answer_key`, `answer-key`, `answerKey`).
 */
const SECRET_FIELD_KEY_WORDS: ReadonlyArray<readonly string[]> = [
  ['answer', 'key'],
  ['correct', 'option', 'id'],
  ['correct', 'option', 'ids'],
  ['per', 'option', 'rationales'],
  ['per', 'option', 'rationales', 'json'],
  ['rationale'],
  ['rationales'],
  ['explanation', 'summary'],
  ['flaw', 'type'],
  ['flaw', 'types'],
  ['distractor', 'flaw', 'type'],
  ['distractor', 'flaw', 'types'],
  ['server', 'secrets'],
  ['server', 'secrets', 'json'],
  ['server', 'only'],
  ['item', 'keys'],
  ['grading', 'source', 'refs'],
  ['grading', 'source', 'refs', 'json'],
  ['validation', 'rules'],
  ['right', 'choice'],
  ['right', 'choices'],
  ['right', 'choice', 'id'],
  ['right', 'choice', 'ids'],
  ['correct', 'choice'],
  ['correct', 'choices'],
  ['correct', 'choice', 'id'],
  ['correct', 'choice', 'ids'],
  ['is', 'right'],
];

const SECRET_FIELD_KEY_SOURCE = SECRET_FIELD_KEY_WORDS.map((words) => words.join('[_-]?')).join('|');

/** Matches every prefix of a key, including the empty one: `answ`, `answer_`, `answer_k`. */
const SECRET_FIELD_KEY_PREFIX_SOURCE = SECRET_FIELD_KEY_WORDS.map((words) =>
  words.reduceRight((rest, word, index) => {
    const wordPrefix = [...word].reduceRight((tail, char) => `(?:${char}${tail})?`, rest);
    return index > 0 ? `[_-]?${wordPrefix}` : wordPrefix;
  }, '')
).join('|');

/** A secret field key and its separator, up to where the value starts. */
const SECRET_FIELD_HEAD_RE = new RegExp(
  `["']?(?:${SECRET_FIELD_KEY_SOURCE})["']?\\s*[:=]\\s*`,
  'gi'
);

/**
 * A text tail that later text could still turn into a secret field with a value. Always
 * matches (the empty tail qualifies), so `search` returns the text length when nothing is held.
 */
const PARTIAL_SECRET_FIELD_HEAD_RE = new RegExp(
  `["']?(?:(?:${SECRET_FIELD_KEY_SOURCE})["']?\\s*(?:[:=]\\s*)?|${SECRET_FIELD_KEY_PREFIX_SOURCE})$`,
  'i'
);

const BARE_FIELD_VALUE_END_RE = /[\s,;}\]]/g;

/** Longest text the streaming filter holds back when no registered literal is longer. */
const MIN_STREAM_HOLDBACK_CAP = 1024;

/** Upper bound on scrub passes when a literal can match text that contains a redaction. */
const MAX_CHAINED_SCRUB_PASSES = 16;

export class SecretLeakError extends Error {
  readonly kind: 'forbidden_key_path' | 'secret_literal';
  readonly keyPath: string | null;

  constructor(
    message: string,
    kind: 'forbidden_key_path' | 'secret_literal',
    keyPath: string | null = null
  ) {
    super(message);
    this.name = 'SecretLeakError';
    this.kind = kind;
    this.keyPath = keyPath;
  }
}

function prepareKnownSecretLiterals(
  knownSecretLiterals: readonly string[],
  minLen = 10
): string[] {
  const unique = new Set<string>();
  for (const raw of knownSecretLiterals) {
    const trimmed = raw.trim();
    if (trimmed.length < minLen) continue;
    if (trimmed.toLowerCase() === REDACTION_MARK) continue;
    unique.add(trimmed);
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

export function normalizeFieldKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function isForbiddenSecretKey(key: string): boolean {
  return NORMALIZED_SECRET_KEYS.has(normalizeFieldKey(key));
}

export function isAlwaysForbiddenSecretKey(key: string): boolean {
  return ALWAYS_FORBIDDEN_NORMALIZED_KEYS.has(normalizeFieldKey(key));
}

/**
 * Returns the JSONPath of the first forbidden secret key found anywhere in `value`,
 * or `null` if completely clean.
 */
export function findForbiddenSecretKeyPath(
  value: unknown,
  options?: { allowGradedFeedbackSlice?: boolean }
): string | null {
  const walk = (node: unknown, path: string, insideGradedFeedback: boolean): string | null => {
    if (node === null || node === undefined || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const hit = walk(node[i], `${path}[${i}]`, insideGradedFeedback);
        if (hit) return hit;
      }
      return null;
    }
    const obj = node as Record<string, unknown>;
    const isCompletedGradingBlock =
      Boolean(options?.allowGradedFeedbackSlice) &&
      path.endsWith('.grading') &&
      typeof obj.submissionId === 'string' &&
      obj.submissionId.length > 0;

    for (const [k, v] of Object.entries(obj)) {
      const nextPath = `${path}.${k}`;
      const inGrading = insideGradedFeedback || isCompletedGradingBlock;
      if (inGrading) {
        if (isAlwaysForbiddenSecretKey(k)) return nextPath;
      } else if (isForbiddenSecretKey(k)) {
        return nextPath;
      }
      const hit = walk(v, nextPath, inGrading);
      if (hit) return hit;
    }
    return null;
  };
  return walk(value, '$', false);
}

interface SecretSpan {
  start: number;
  end: number;
}

type FieldValueCloser = ']' | '}' | '"' | "'" | 'bare';

/** A secret field value whose end is not in the text yet; scanning continues at `resumeAt`. */
interface OpenFieldValue {
  closer: FieldValueCloser;
  resumeAt: number;
}

function fieldValueCloser(firstChar: string): FieldValueCloser | null {
  if (firstChar === '[') return ']';
  if (firstChar === '{') return '}';
  if (firstChar === '"' || firstChar === "'") return firstChar;
  return ',;}]'.includes(firstChar) ? null : 'bare';
}

/** Finds where a secret field value ends, scanning from `from` (inside the value). */
function scanFieldValue(
  text: string,
  from: number,
  closer: FieldValueCloser
): { end: number; open: OpenFieldValue | null } {
  const stillOpen = (resumeAt: number) => ({ end: text.length, open: { closer, resumeAt } });

  if (closer === 'bare') {
    BARE_FIELD_VALUE_END_RE.lastIndex = from;
    const delimiter = BARE_FIELD_VALUE_END_RE.exec(text);
    return delimiter ? { end: delimiter.index, open: null } : stillOpen(text.length);
  }
  if (closer === ']' || closer === '}') {
    const closeAt = text.indexOf(closer, from);
    return closeAt === -1 ? stillOpen(text.length) : { end: closeAt + 1, open: null };
  }
  for (let i = from; i < text.length; i++) {
    if (text[i] === closer) return { end: i + 1, open: null };
    if (text[i] === '\\') {
      // Re-read an escape whose second half has not arrived yet.
      if (i + 1 === text.length) return stillOpen(i);
      i += 1;
    }
  }
  return stillOpen(text.length);
}

function collectLiteralSpans(
  text: string,
  literals: readonly string[],
  spans: SecretSpan[]
): void {
  for (const literal of literals) {
    // Step by one so self-overlapping occurrences are all covered.
    for (let at = text.indexOf(literal); at !== -1; at = text.indexOf(literal, at + 1)) {
      spans.push({ start: at, end: at + literal.length });
    }
  }
}

/** Collects the span of every secret field, plus the values that are still open at the end. */
function collectFieldSpans(text: string, spans: SecretSpan[], stillOpen: OpenFieldValue[]): void {
  for (const head of text.matchAll(SECRET_FIELD_HEAD_RE)) {
    const valueStart = head.index + head[0].length;
    if (valueStart === text.length) continue;
    const closer = fieldValueCloser(text[valueStart]);
    if (!closer) continue;
    const value = scanFieldValue(text, closer === 'bare' ? valueStart : valueStart + 1, closer);
    spans.push({ start: head.index, end: value.end });
    if (value.open) stillOpen.push(value.open);
  }
}

/** Joins spans that overlap; spans that only touch stay separate redactions. */
function mergeOverlappingSpans(spans: SecretSpan[]): SecretSpan[] {
  const merged: SecretSpan[] = [];
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

/**
 * One left-to-right redaction pass over text that may arrive in chunks. Known literals and
 * secret field assignments are both located in the unmodified text and their union is
 * redacted, so neither can hide part of the other. `advance` only releases text that no
 * later chunk can change, which makes the joined output independent of the chunking.
 */
function createScrubPass(): {
  advance(delta: string, literals: readonly string[], isLast: boolean): string;
} {
  /** Unreleased text, preceded by `redactedLength` chars an emitted redaction already covers. */
  let buffer = '';
  let redactedLength = 0;
  let openValues: OpenFieldValue[] = [];

  return {
    advance(delta, literals, isLast) {
      buffer += delta;

      // Spans continuing an emitted redaction start before the buffer and add no new mark.
      const spans: SecretSpan[] = redactedLength > 0 ? [{ start: -1, end: redactedLength }] : [];
      const stillOpen: OpenFieldValue[] = [];
      for (const { closer, resumeAt } of openValues) {
        const value = scanFieldValue(buffer, resumeAt, closer);
        spans.push({ start: -1, end: value.end });
        if (value.open) stillOpen.push(value.open);
      }
      collectFieldSpans(buffer, spans, stillOpen);
      collectLiteralSpans(buffer, literals, spans);

      // Nothing at or after `holdStart` is final: a literal or field may still begin there.
      const holdStart = isLast
        ? buffer.length
        : Math.min(
            findStrictLiteralPrefixStart(buffer, literals),
            buffer.search(PARTIAL_SECRET_FIELD_HEAD_RE)
          );

      // Literal and key prefixes are shorter than the cap, so only whitespace around a field
      // separator can exceed it. Redact that field now instead of buffering without limit.
      const holdbackCap = Math.max(MIN_STREAM_HOLDBACK_CAP, (literals[0]?.length ?? 0) + 64);
      const exceedsCap = buffer.length - holdStart > holdbackCap;
      if (exceedsCap) spans.push({ start: holdStart, end: buffer.length });

      let released = '';
      let settled = 0;
      for (const span of mergeOverlappingSpans(spans)) {
        if (span.start > holdStart) break;
        if (span.start >= 0) released += buffer.slice(settled, span.start) + REDACTION_MARK;
        settled = span.end;
      }
      if (settled < holdStart) {
        released += buffer.slice(settled, holdStart);
        settled = holdStart;
      }

      if (exceedsCap) {
        buffer = buffer.slice(holdStart).replace(/\s+/g, ' ');
        redactedLength = buffer.length;
        openValues = stillOpen.map(({ closer }) => ({ closer, resumeAt: redactedLength }));
        return released;
      }

      // Open values always reach the buffer end; if that is not settled yet, their field is
      // still in the retained text and will be found again.
      openValues = [];
      if (settled === buffer.length) {
        for (const value of stillOpen) {
          if (!openValues.some(({ closer }) => closer === value.closer)) openValues.push(value);
        }
      }
      const keepFrom = Math.min(holdStart, settled, ...openValues.map((v) => v.resumeAt));
      buffer = buffer.slice(keepFrom);
      redactedLength = settled - keepFrom;
      openValues = openValues.map((v) => ({ ...v, resumeAt: v.resumeAt - keepFrom }));
      return released;
    },
  };
}

/**
 * A further pass can only find something new where a match touches an inserted redaction:
 * a literal that contains, starts with the end of, or ends with the start of the mark, or
 * one whose first char could not start a field value until the mark replaced it.
 */
function scrubPassCount(literals: readonly string[]): number {
  const isChained = literals.some(
    (literal) =>
      literal.includes(REDACTION_MARK) ||
      /^[,;}\]]/.test(literal) ||
      [...REDACTION_MARK].some(
        (_, i) =>
          i > 0 &&
          (literal.startsWith(REDACTION_MARK.slice(i)) ||
            literal.endsWith(REDACTION_MARK.slice(0, i)))
      )
  );
  return isChained ? MAX_CHAINED_SCRUB_PASSES : 1;
}

/**
 * Scrubs known literal secret values (such as unsubmitted ConceptCheck rationales) AND secret
 * field JSON/key-value substrings from untrusted text or error strings. A quoted or bracketed
 * field value that never closes is redacted to the end of the text. Runs to a bounded fixed
 * point so chained `[redacted]` compositions cannot survive single-pass ordering.
 */
export function scrubSecretText(text: string, knownSecretLiterals: readonly string[] = []): string {
  if (!text) return text;
  const literals = prepareKnownSecretLiterals(knownSecretLiterals, 10);
  const passCount = scrubPassCount(literals);
  let cleaned = text;
  for (let pass = 0; pass < passCount; pass++) {
    const next = createScrubPass().advance(cleaned, literals, true);
    if (next === cleaned) break;
    cleaned = next;
  }
  return cleaned;
}

/**
 * Recursively strips all forbidden secret keys from any JSON-like value.
 * Also optionally scrubs string values against secret patterns & known secret literals,
 * preserving structural object keys and structural identifier values.
 */
export function redactSecretsDeep<T>(
  value: T,
  options?: {
    allowGradedFeedbackSlice?: boolean;
    scrubStrings?: boolean;
    knownSecretLiterals?: readonly string[];
  }
): T {
  const known = options?.knownSecretLiterals ?? [];
  const scrubStrings = options?.scrubStrings ?? false;

  const walk = (node: unknown, keyName: string | null, insideGradedFeedback: boolean): unknown => {
    if (node === null || node === undefined) return node;
    if (typeof node === 'string') {
      if (
        scrubStrings &&
        !insideGradedFeedback &&
        !(keyName !== null && STRUCTURAL_ID_KEYS.has(keyName))
      ) {
        return scrubSecretText(node, known);
      }
      return node;
    }
    if (typeof node !== 'object') return node;
    if (Array.isArray(node)) {
      return node.map((item) => walk(item, null, insideGradedFeedback));
    }

    const obj = node as Record<string, unknown>;
    const isCompletedGradingBlock =
      Boolean(options?.allowGradedFeedbackSlice) &&
      keyName === 'grading' &&
      typeof obj.submissionId === 'string' &&
      obj.submissionId.length > 0;

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      const inGrading = insideGradedFeedback || isCompletedGradingBlock;
      if (inGrading) {
        if (isAlwaysForbiddenSecretKey(k)) continue;
      } else if (isForbiddenSecretKey(k)) {
        continue;
      }
      out[k] = walk(v, k, inGrading);
    }
    return out;
  };

  return walk(value, null, false) as T;
}

/**
 * Defense-in-depth assertion verifying that a serialized public payload contains
 * ZERO forbidden secret keys and ZERO known secret literal strings inside non-structural
 * string values (never flagging structural object keys like `files` keys or widget/option IDs).
 */
export function assertZeroSecretsSerialized(
  value: unknown,
  contextLabel: string,
  options?: {
    allowGradedFeedbackSlice?: boolean;
    knownSecretLiterals?: readonly string[];
  }
): void {
  const keyHit = findForbiddenSecretKeyPath(value, {
    allowGradedFeedbackSlice: options?.allowGradedFeedbackSlice,
  });
  if (keyHit) {
    throw new SecretLeakError(
      `Security violation in ${contextLabel}: forbidden secret key detected at ${keyHit}`,
      'forbidden_key_path',
      keyHit
    );
  }

  const known = prepareKnownSecretLiterals(options?.knownSecretLiterals ?? [], 12);
  if (known.length > 0) {
    const walkStrings = (
      node: unknown,
      keyName: string | null,
      insideGradedFeedback: boolean
    ): void => {
      if (node === null || node === undefined) return;
      if (typeof node === 'string') {
        if (insideGradedFeedback) return;
        if (keyName !== null && STRUCTURAL_ID_KEYS.has(keyName)) return;
        for (const literal of known) {
          if (node.includes(literal)) {
            throw new SecretLeakError(
              `Security violation in ${contextLabel}: secret rationale/key text leaked into serialized output`,
              'secret_literal',
              null
            );
          }
        }
        return;
      }
      if (typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) {
          walkStrings(item, null, insideGradedFeedback);
        }
        return;
      }
      const obj = node as Record<string, unknown>;
      const isCompletedGradingBlock =
        Boolean(options?.allowGradedFeedbackSlice) &&
        keyName === 'grading' &&
        typeof obj.submissionId === 'string' &&
        obj.submissionId.length > 0;
      for (const [k, v] of Object.entries(obj)) {
        walkStrings(v, k, insideGradedFeedback || isCompletedGradingBlock);
      }
    };
    walkStrings(value, null, false);
  }
}

export interface SseRedactionState {
  /** Tracks toolCallIds whose raw input deltas must be suppressed (e.g. open_concept_check). */
  suppressedInputToolCallIds: Set<string>;
  /** Literal secret strings (e.g. ConceptCheck rationales) collected during this turn. */
  knownSecretLiterals: string[];
}

export function createSseRedactionState(): SseRedactionState {
  return {
    suppressedInputToolCallIds: new Set<string>(),
    knownSecretLiterals: [],
  };
}

function extractDistinctiveSecretLiterals(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.length < 10) return [];
  const out = new Set<string>([trimmed]);
  for (const segment of trimmed.split(/[.!?;:\n]+/)) {
    const clean = segment.trim();
    if (clean.length >= 16) out.add(clean);
  }
  const tokenMatches = trimmed.match(/\b[A-Za-z0-9]+(?:_[A-Za-z0-9]+){2,}\b/g) ?? [];
  for (const tok of tokenMatches) {
    if (tok.length >= 16) out.add(tok);
  }
  return [...out];
}

export function registerTurnSecrets(
  state: SseRedactionState,
  secrets: {
    rationale?: string;
    perOptionRationales?: Record<string, unknown>;
    flawTypes?: Record<string, unknown>;
    excludedPublicIds?: Iterable<string>;
  }
): void {
  const excluded = new Set<string>();
  if (secrets.excludedPublicIds) {
    for (const id of secrets.excludedPublicIds) {
      const trimmed = id.trim();
      if (trimmed) excluded.add(trimmed);
    }
  }
  const existing = new Set<string>(state.knownSecretLiterals);
  const addLiteral = (lit: string) => {
    const trimmed = lit.trim();
    if (trimmed.length < 10) return;
    if (trimmed.toLowerCase() === REDACTION_MARK) return;
    if (excluded.has(trimmed)) return;
    if (!existing.has(trimmed)) {
      existing.add(trimmed);
      state.knownSecretLiterals.push(trimmed);
    }
  };

  if (secrets.rationale) {
    for (const lit of extractDistinctiveSecretLiterals(secrets.rationale)) {
      addLiteral(lit);
    }
  }
  if (secrets.perOptionRationales) {
    for (const val of Object.values(secrets.perOptionRationales)) {
      if (typeof val === 'string') {
        for (const lit of extractDistinctiveSecretLiterals(val)) {
          addLiteral(lit);
        }
      }
    }
  }
  if (secrets.flawTypes) {
    for (const val of Object.values(secrets.flawTypes)) {
      if (typeof val === 'string') {
        for (const lit of extractDistinctiveSecretLiterals(val)) {
          addLiteral(lit);
        }
      }
    }
  }
}

/** Finds the earliest index whose tail is a strict prefix of a literal in `sortedKnown`. */
function findStrictLiteralPrefixStart(buffer: string, sortedKnown: readonly string[]): number {
  let earliest = buffer.length;
  for (const literal of sortedKnown) {
    const maxLen = Math.min(buffer.length, literal.length - 1);
    if (maxLen <= 0) continue;
    const minSearchStart = buffer.length - maxLen;
    const firstChar = literal[0];
    let idx = buffer.indexOf(firstChar, minSearchStart);
    while (idx !== -1 && idx < earliest) {
      const tail = buffer.slice(idx);
      if (literal.startsWith(tail)) {
        earliest = idx;
        break;
      }
      idx = buffer.indexOf(firstChar, idx + 1);
    }
  }
  return earliest;
}

/**
 * Stateful, prefix-aware cross-chunk SSE secret filter for Tutor `text-delta` streams.
 * Runs the same passes as `scrubSecretText`, reading `state.knownSecretLiterals` on every
 * write, so the joined output equals the whole-text result for any chunking. Holds back ONLY
 * suffixes that could still become part of a known literal or secret field, capped per pass
 * at 1024 chars or just above the longest literal.
 */
export function createStreamingSecretFilter(state: SseRedactionState): {
  write(delta: string): string;
  finish(): string;
} {
  let passes: Array<ReturnType<typeof createScrubPass>> = [];

  const advance = (delta: string, isLast: boolean): string => {
    const literals = prepareKnownSecretLiterals(state.knownSecretLiterals, 10);
    while (passes.length < scrubPassCount(literals)) passes.push(createScrubPass());
    return passes.reduce((text, pass) => pass.advance(text, literals, isLast), delta);
  };

  return {
    write(delta: string): string {
      return delta ? advance(delta, false) : '';
    },
    finish(): string {
      const tail = advance('', true);
      passes = [];
      return tail;
    },
  };
}

/**
 * Defense-in-depth SSE chunk scrubber for `runProductionTutorTurn`:
 * - Drops ALL raw reasoning chunks (`reasoning`, `reasoning-*`).
 * - Drops ALL raw `tool-input-delta` chunks unconditionally (`tool-input-available` carries redacted input).
 * - Recursively redacts secret fields & error text on `tool-input-available`, `tool-input-error`,
 *   `tool-output-available`, `tool-output-error`, `data-a2ui`, `data-widget-fallback`, `text-delta`, and `error`.
 */
export function sanitizeSseChunkForClient(
  chunk: UIMessageChunk,
  state: SseRedactionState,
  options?: { skipTextDeltaScrub?: boolean }
): UIMessageChunk | null {
  const raw = chunk as unknown as Record<string, unknown>;
  const type = typeof raw.type === 'string' ? raw.type : '';

  // 1. NEVER forward raw reasoning chunks
  if (type === 'reasoning' || type.startsWith('reasoning-')) {
    return null;
  }

  const toolName = typeof raw.toolName === 'string' ? raw.toolName : '';
  const toolCallId = typeof raw.toolCallId === 'string' ? raw.toolCallId : '';

  // 2. Track & suppress raw tool-input streaming for ConceptCheck tools and drop ALL tool-input-delta chunks
  if (type === 'tool-input-start') {
    if (CONCEPT_CHECK_TOOL_NAMES.has(toolName) && toolCallId) {
      state.suppressedInputToolCallIds.add(toolCallId);
      return null;
    }
    return chunk;
  }

  if (type === 'tool-input-delta') {
    return null;
  }

  if (type === 'tool-input-available') {
    const redactedInput = redactSecretsDeep(stripServerOnlyToolInput(toolName, raw.input), {
      scrubStrings: true,
      knownSecretLiterals: state.knownSecretLiterals,
    });
    return {
      ...raw,
      input: redactedInput,
    } as unknown as UIMessageChunk;
  }

  if (type === 'tool-input-error') {
    const isConceptCheck =
      CONCEPT_CHECK_TOOL_NAMES.has(toolName) ||
      (toolCallId && state.suppressedInputToolCallIds.has(toolCallId));
    if (isConceptCheck && raw.input !== null && typeof raw.input === 'object') {
      // Rejected calls never reach the tool's execute function, so catch any
      // rationale/flawType literals here before the model can echo them in fallback prose.
      const { rationale, perOptionRationales, flawTypes, options: rawOptions, surfaceId, checkId } =
        raw.input as Record<string, unknown>;
      const excludedPublicIds: string[] = [];
      if (typeof surfaceId === 'string') excludedPublicIds.push(surfaceId);
      if (typeof checkId === 'string') excludedPublicIds.push(checkId);
      if (Array.isArray(rawOptions)) {
        for (const opt of rawOptions) {
          if (opt && typeof opt === 'object' && typeof (opt as { id?: unknown }).id === 'string') {
            excludedPublicIds.push((opt as { id: string }).id);
          }
        }
      }
      registerTurnSecrets(state, {
        rationale: typeof rationale === 'string' ? rationale : undefined,
        perOptionRationales:
          perOptionRationales !== null && typeof perOptionRationales === 'object' && !Array.isArray(perOptionRationales)
            ? perOptionRationales as Record<string, unknown>
            : undefined,
        flawTypes:
          flawTypes !== null && typeof flawTypes === 'object' && !Array.isArray(flawTypes)
            ? flawTypes as Record<string, unknown>
            : undefined,
        excludedPublicIds,
      });
    }
    return {
      ...raw,
      input: redactSecretsDeep(stripServerOnlyToolInput(toolName, raw.input), {
        scrubStrings: true,
        knownSecretLiterals: state.knownSecretLiterals,
      }),
      // Validation errors can quote the rejected input, so these tools get a fixed message.
      errorText: isConceptCheck
        ? 'Invalid ConceptCheck parameters (details redacted server-side).'
        : hasServerOnlyToolInput(toolName)
          ? 'Invalid tool input (details redacted server-side).'
          : scrubSecretText(
              typeof raw.errorText === 'string' ? raw.errorText : 'Invalid tool input.',
              state.knownSecretLiterals
            ),
    } as unknown as UIMessageChunk;
  }

  if (type === 'tool-output-available') {
    return {
      ...raw,
      output: redactSecretsDeep(raw.output, {
        scrubStrings: true,
        knownSecretLiterals: state.knownSecretLiterals,
      }),
    } as unknown as UIMessageChunk;
  }

  if (type === 'tool-output-error') {
    return {
      ...raw,
      errorText: scrubSecretText(
        typeof raw.errorText === 'string' ? raw.errorText : 'Tool execution error.',
        state.knownSecretLiterals
      ),
    } as unknown as UIMessageChunk;
  }

  if (type === 'text-delta' && typeof raw.delta === 'string') {
    if (options?.skipTextDeltaScrub) {
      return chunk;
    }
    return {
      ...raw,
      delta: scrubSecretText(raw.delta, state.knownSecretLiterals),
    } as unknown as UIMessageChunk;
  }

  if (type === 'error' && typeof raw.errorText === 'string') {
    return {
      ...raw,
      errorText: scrubSecretText(raw.errorText, state.knownSecretLiterals),
    } as unknown as UIMessageChunk;
  }

  if (type === 'data-a2ui' || type === 'data-widget-fallback') {
    return {
      ...raw,
      data: redactSecretsDeep(raw.data, {
        scrubStrings: true,
        knownSecretLiterals: state.knownSecretLiterals,
      }),
    } as unknown as UIMessageChunk;
  }

  return chunk;
}
