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
 * Regex scrubbing raw JSON-style or key=value echoes of forbidden secret fields inside
 * strings (e.g., malformed tool-input error messages or accidental prose echoes).
 */
const SECRET_STRING_FIELD_RE =
  /["']?(?:answer[_-]?key|correct[_-]?option[_-]?ids?|per[_-]?option[_-]?rationales(?:_json)?|rationales?|explanation[_-]?summary|(?:distractor[_-]?)?flaw[_-]?types?|server[_-]?secrets(?:_json)?|server[_-]?only|item[_-]?keys|grading[_-]?source[_-]?refs(?:_json)?)["']?\s*[:=]\s*(?:\[[^\]]*\]|\{[^}]*\}|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;}\]]+)/gi;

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
 */
export function scrubSecretText(text: string, knownSecretLiterals: readonly string[] = []): string {
  if (!text) return text;
  let cleaned = text.replace(SECRET_STRING_FIELD_RE, '[redacted]');
  for (const literal of knownSecretLiterals) {
    const trimmed = literal.trim();
    if (trimmed.length >= 10 && cleaned.includes(trimmed)) {
      cleaned = cleaned.split(trimmed).join('[redacted]');
    }
  }
  return cleaned;
}

/**
 * Recursively strips all forbidden secret keys from any JSON-like value.
 * Also optionally scrubs string values against secret patterns & known secret literals.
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
      if (scrubStrings && !insideGradedFeedback) {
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
 * ZERO forbidden secret keys and ZERO known secret literal strings.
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
    throw new Error(
      `Security violation in ${contextLabel}: forbidden secret key detected at ${keyHit}`
    );
  }

  const known = options?.knownSecretLiterals ?? [];
  if (known.length > 0) {
    const serialized = JSON.stringify(value);
    for (const literal of known) {
      const trimmed = literal.trim();
      if (trimmed.length >= 12 && serialized.includes(trimmed)) {
        throw new Error(
          `Security violation in ${contextLabel}: secret rationale/key text leaked into serialized output`
        );
      }
    }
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
  secrets: { rationale?: string; perOptionRationales?: Record<string, unknown> }
): void {
  if (secrets.rationale) {
    for (const lit of extractDistinctiveSecretLiterals(secrets.rationale)) {
      state.knownSecretLiterals.push(lit);
    }
  }
  if (secrets.perOptionRationales) {
    for (const val of Object.values(secrets.perOptionRationales)) {
      if (typeof val === 'string') {
        for (const lit of extractDistinctiveSecretLiterals(val)) {
          state.knownSecretLiterals.push(lit);
        }
      }
    }
  }
}

/**
 * Defense-in-depth SSE chunk scrubber for `runProductionTutorTurn`:
 * - Drops ALL raw reasoning chunks (`reasoning`, `reasoning-*`).
 * - Drops raw `tool-input-delta` chunks for ConceptCheck tools (which carry raw answerKey/rationale!).
 * - Recursively redacts secret fields & error text on `tool-input-available`, `tool-input-error`,
 *   `tool-output-available`, `tool-output-error`, `data-a2ui`, `data-widget-fallback`, `text-delta`, and `error`.
 */
export function sanitizeSseChunkForClient(
  chunk: UIMessageChunk,
  state: SseRedactionState
): UIMessageChunk | null {
  const raw = chunk as unknown as Record<string, unknown>;
  const type = typeof raw.type === 'string' ? raw.type : '';

  // 1. NEVER forward raw reasoning chunks
  if (type === 'reasoning' || type.startsWith('reasoning-')) {
    return null;
  }

  const toolName = typeof raw.toolName === 'string' ? raw.toolName : '';
  const toolCallId = typeof raw.toolCallId === 'string' ? raw.toolCallId : '';

  // 2. Track & suppress raw tool-input streaming for ConceptCheck tools (and scrub any other tool-input-delta)
  if (type === 'tool-input-start') {
    if (CONCEPT_CHECK_TOOL_NAMES.has(toolName) && toolCallId) {
      state.suppressedInputToolCallIds.add(toolCallId);
      return null;
    }
    return chunk;
  }

  if (type === 'tool-input-delta') {
    if (toolCallId && state.suppressedInputToolCallIds.has(toolCallId)) {
      return null;
    }
    const deltaText = typeof raw.inputTextDelta === 'string' ? raw.inputTextDelta : '';
    if (
      /answer[_-]?key|correct[_-]?option|rationale|flaw[_-]?type|server[_-]?secrets|item[_-]?keys/i.test(
        deltaText
      )
    ) {
      return null;
    }
    return chunk;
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
      // rationale literals here before the model can echo them in fallback prose.
      const { rationale, perOptionRationales } = raw.input as Record<string, unknown>;
      registerTurnSecrets(state, {
        rationale: typeof rationale === 'string' ? rationale : undefined,
        perOptionRationales:
          perOptionRationales !== null && typeof perOptionRationales === 'object' && !Array.isArray(perOptionRationales)
            ? perOptionRationales as Record<string, unknown>
            : undefined,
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
