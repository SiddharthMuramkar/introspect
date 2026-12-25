import type { UIMessageChunk } from 'ai';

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
]);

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
]);

const CONCEPT_CHECK_TOOL_NAMES = new Set([
  'open_concept_check',
  'emit_concept_check',
]);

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
]);

/**
 * Regex scrubbing raw JSON-style or key=value echoes of forbidden secret fields inside
 * strings (e.g., malformed tool-input error messages or accidental prose echoes).
 */
const SECRET_STRING_FIELD_RE =
  /["']?(?:answer[_-]?key|correct[_-]?option[_-]?ids?|per[_-]?option[_-]?rationales(?:_json)?|rationales?|explanation[_-]?summary|(?:distractor[_-]?)?flaw[_-]?types?|server[_-]?secrets(?:_json)?|server[_-]?only|item[_-]?keys|grading[_-]?source[_-]?refs(?:_json)?)["']?\s*[:=]\s*(?:\[[^\]]*\]|\{[^}]*\}|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;}\]]+)/gi;

const INCOMPLETE_SECRET_FIELD_TAIL_RE =
  /["']?(?:answer[_-]?key|correct[_-]?option[_-]?ids?|per[_-]?option[_-]?rationales(?:_json)?|rationales?|explanation[_-]?summary|(?:distractor[_-]?)?flaw[_-]?types?|server[_-]?secrets(?:_json)?|server[_-]?only|item[_-]?keys|grading[_-]?source[_-]?refs(?:_json)?)["']?(?:\s*[:=]\s*(?:"(?:[^"\\]|\\.)*\\?|'(?:[^'\\]|\\.)*\\?|\[[^\]]*|\{[^}]*|[^\s,;}\]"']*)?|\s*)$/i;

const UNCLOSED_SECRET_FIELD_ASSIGNMENT_TAIL_RE =
  /["']?(?:answer[_-]?key|correct[_-]?option[_-]?ids?|per[_-]?option[_-]?rationales(?:_json)?|rationales?|explanation[_-]?summary|(?:distractor[_-]?)?flaw[_-]?types?|server[_-]?secrets(?:_json)?|server[_-]?only|item[_-]?keys|grading[_-]?source[_-]?refs(?:_json)?)["']?\s*[:=]\s*(?:"(?:[^"\\]|\\.)*\\?|'(?:[^'\\]|\\.)*\\?|\[[^\]]*|\{[^}]*|[^\s,;}\]"']*)$/i;

const SECRET_FIELD_KEY_NAMES: readonly string[] = [
  'answerkey',
  'answer_key',
  'answer-key',
  'correctoptionid',
  'correct_option_id',
  'correct-option-id',
  'correctoptionids',
  'correct_option_ids',
  'correct-option-ids',
  'peroptionrationale',
  'per_option_rationale',
  'per-option-rationale',
  'peroptionrationales',
  'per_option_rationales',
  'per-option-rationales',
  'per_option_rationales_json',
  'per-option-rationales_json',
  'rationale',
  'rationales',
  'explanationsummary',
  'explanation_summary',
  'explanation-summary',
  'flawtype',
  'flaw_type',
  'flaw-type',
  'flawtypes',
  'flaw_types',
  'flaw-types',
  'distractorflawtype',
  'distractor_flaw_type',
  'distractor-flaw-type',
  'distractorflawtypes',
  'distractor_flaw_types',
  'distractor-flaw-types',
  'serversecrets',
  'server_secrets',
  'server-secrets',
  'server_secrets_json',
  'server-secrets_json',
  'serveronly',
  'server_only',
  'server-only',
  'itemkeys',
  'item_keys',
  'item-keys',
  'gradingsourcerefs',
  'grading_source_refs',
  'grading-source-refs',
  'grading_source_refs_json',
  'grading-source-refs_json',
];

const MAX_SECRET_FIELD_KEY_LEN = SECRET_FIELD_KEY_NAMES.reduce(
  (max, key) => Math.max(max, key.length),
  0
);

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
    if (trimmed.toLowerCase() === '[redacted]') continue;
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

/**
 * Scrubs secret field JSON/key-value substrings AND any known literal secret values
 * (such as unsubmitted ConceptCheck rationales) from untrusted text or error strings.
 * Runs longest-first to a bounded fixed point so chained `[redacted]` compositions
 * cannot survive single-pass ordering.
 */
export function scrubSecretText(text: string, knownSecretLiterals: readonly string[] = []): string {
  if (!text) return text;
  const sortedKnown = prepareKnownSecretLiterals(knownSecretLiterals, 10);
  const maxPasses = Math.min(sortedKnown.length + 2, 16);
  let cleaned = text;
  for (let pass = 0; pass < maxPasses; pass++) {
    let next = cleaned.replace(SECRET_STRING_FIELD_RE, '[redacted]');
    for (const literal of sortedKnown) {
      if (next.includes(literal)) {
        next = next.split(literal).join('[redacted]');
      }
    }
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
    if (trimmed.toLowerCase() === '[redacted]') return;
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

function isIndexInsideCompleteLiteralMatch(
  buffer: string,
  idx: number,
  sortedKnown: readonly string[],
  maxEnd: number
): boolean {
  for (const literal of sortedKnown) {
    const searchFrom = Math.max(0, idx - literal.length + 1);
    const hit = buffer.indexOf(literal, searchFrom);
    if (hit !== -1 && hit < idx && idx < hit + literal.length && hit + literal.length <= maxEnd) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the earliest index `idx < maxEnd` where `buffer.slice(idx)` is a strict prefix of
 * a literal in `sortedKnown`, WITHOUT cutting strictly inside any complete match
 * `[mStart, mEnd)` (where `mStart < idx < mEnd <= maxEnd`) of any literal in `sortedKnown`.
 * If a complete match `L_short` starts at `idx` (`mStart === idx`) AND `buffer.slice(idx)`
 * is a strict prefix of a longer literal `L_long`, `idx` is NOT strictly inside `L_short`,
 * so we hold from `idx` (keeping the entire `L_short` buffered with 0 leaked chars).
 */
function findUnblockedStrictLiteralPrefixStart(
  buffer: string,
  sortedKnown: readonly string[],
  maxEnd: number
): number {
  let earliest = maxEnd;
  for (const literal of sortedKnown) {
    const maxLen = Math.min(buffer.length, literal.length - 1);
    if (maxLen <= 0) continue;
    const minSearchStart = buffer.length - maxLen;
    const firstChar = literal[0];
    let idx = buffer.indexOf(firstChar, minSearchStart);
    while (idx !== -1 && idx < earliest) {
      const tail = buffer.slice(idx);
      if (
        literal.startsWith(tail) &&
        !isIndexInsideCompleteLiteralMatch(buffer, idx, sortedKnown, maxEnd)
      ) {
        earliest = idx;
        break;
      }
      idx = buffer.indexOf(firstChar, idx + 1);
    }
  }
  return earliest;
}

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

function findSecretFieldKeyPrefixStart(buffer: string): number {
  let earliest = buffer.length;
  const maxCheck = Math.min(buffer.length, MAX_SECRET_FIELD_KEY_LEN + 2);
  for (let len = maxCheck; len >= 1; len--) {
    const start = buffer.length - len;
    if (start >= earliest) break;
    // Key prefix must begin at a boundary (start of buffer or non-identifier char)
    if (start > 0 && /[A-Za-z0-9_]/.test(buffer[start - 1])) {
      continue;
    }
    const rawSuffix = buffer.slice(start);
    const hasLeadingQuote = rawSuffix[0] === '"' || rawSuffix[0] === "'";
    const keyPart = (hasLeadingQuote ? rawSuffix.slice(1) : rawSuffix).toLowerCase();
    if (hasLeadingQuote && keyPart.length === 0) {
      earliest = start;
      continue;
    }
    if (keyPart.length === 0 || !/^[a-z][a-z0-9_-]*$/.test(keyPart)) {
      continue;
    }
    for (const keyName of SECRET_FIELD_KEY_NAMES) {
      if (keyName.startsWith(keyPart)) {
        earliest = start;
        break;
      }
    }
  }
  return earliest;
}

function findIncompleteSecretFieldTailStart(buffer: string): number {
  const match = INCOMPLETE_SECRET_FIELD_TAIL_RE.exec(buffer);
  return match ? match.index : buffer.length;
}

/**
 * Stateful, prefix-aware cross-chunk SSE secret filter for Tutor `text-delta` streams.
 * Dynamically inspects `state.knownSecretLiterals` and `SECRET_STRING_FIELD_RE`, holding
 * back ONLY suffixes that could complete a secret field assignment or known literal so
 * normal prose streams with zero TTFT buffering delay while split secrets never leak.
 */
export function createStreamingSecretFilter(state: SseRedactionState): {
  write(delta: string): string;
  finish(): string;
} {
  let pending = '';

  return {
    write(delta: string): string {
      if (!delta) return '';
      pending += delta;
      const sortedKnown = prepareKnownSecretLiterals(state.knownSecretLiterals, 10);

      // Step 1: Scrub complete matches up to `incompleteFieldStart`, NEVER letting a
      // trailing literal prefix cut strictly across a complete match of any literal in
      // `sortedKnown`. Only hold back a complete match `L_short` starting at `idx` when
      // `pending.slice(idx)` is itself a strict prefix of a longer literal `L_long`.
      const incompleteFieldStart = findIncompleteSecretFieldTailStart(pending);
      const scrubBoundary = findUnblockedStrictLiteralPrefixStart(
        pending,
        sortedKnown,
        incompleteFieldStart
      );

      if (scrubBoundary > 0) {
        const scrubbedHead = scrubSecretText(pending.slice(0, scrubBoundary), sortedKnown);
        pending = scrubbedHead + pending.slice(scrubBoundary);
      }

      // Step 2: Re-evaluate holdback (including partial field-key prefixes) on scrubbed pending
      const holdStart = Math.min(
        findIncompleteSecretFieldTailStart(pending),
        findStrictLiteralPrefixStart(pending, sortedKnown),
        findSecretFieldKeyPrefixStart(pending)
      );

      // Cap maximum holdback to prevent unbounded buffering on malformed unclosed quotes/brackets
      const maxHoldback = Math.max(
        1024,
        sortedKnown.length > 0 ? sortedKnown[0].length + 64 : 1024
      );
      if (pending.length - holdStart > maxHoldback) {
        const unclosedMatch = UNCLOSED_SECRET_FIELD_ASSIGNMENT_TAIL_RE.exec(pending);
        if (unclosedMatch && pending.length - unclosedMatch.index > maxHoldback) {
          const prefixEmit = scrubSecretText(pending.slice(0, unclosedMatch.index), sortedKnown);
          const tail = pending.slice(unclosedMatch.index);
          const delimMatch = /^["']?[a-z_-]+["']?\s*[:=]\s*(["'\[{])/i.exec(tail);
          if (delimMatch) {
            const delim = delimMatch[1];
            const trailingBackslashes = tail.match(/\\+$/)?.[0].length ?? 0;
            const trailingEscape =
              (delim === '"' || delim === "'") && trailingBackslashes % 2 === 1 ? '\\' : '';
            pending = `rationale: ${delim}${trailingEscape}`;
          } else {
            pending = 'rationale: x';
          }
          return prefixEmit;
        }
        const overflowCut = pending.length - maxHoldback;
        const overflowHead = pending
          .slice(0, overflowCut)
          .replace(UNCLOSED_SECRET_FIELD_ASSIGNMENT_TAIL_RE, '[redacted]');
        const scrubbedOverflow = scrubSecretText(overflowHead, sortedKnown);
        pending = pending.slice(overflowCut);
        return scrubbedOverflow;
      }

      if (holdStart <= 0) return '';
      const emit = pending.slice(0, holdStart);
      pending = pending.slice(holdStart);
      return emit;
    },
    finish(): string {
      if (!pending) return '';
      const sortedKnown = prepareKnownSecretLiterals(state.knownSecretLiterals, 10);
      const tailWithoutUnclosedField = pending.replace(
        UNCLOSED_SECRET_FIELD_ASSIGNMENT_TAIL_RE,
        '[redacted]'
      );
      const tail = scrubSecretText(tailWithoutUnclosedField, sortedKnown);
      pending = '';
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
    const redactedInput = redactSecretsDeep(raw.input, {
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
      input: redactSecretsDeep(raw.input, {
        scrubStrings: true,
        knownSecretLiterals: state.knownSecretLiterals,
      }),
      errorText: isConceptCheck
        ? 'Invalid ConceptCheck parameters (details redacted server-side).'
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
