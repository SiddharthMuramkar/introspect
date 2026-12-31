import type { DisplayLetter, ResultsOptionDTO } from './types';

const DISPLAY_LETTER_ORDER: Record<DisplayLetter, number> = {
  A: 0,
  B: 1,
  C: 2,
  D: 3,
};

export function isDisplayLetter(value: unknown): value is DisplayLetter {
  return value === 'A' || value === 'B' || value === 'C' || value === 'D';
}

export function normalizePickCount(raw: unknown): 2 | 3 | null {
  if (raw === null || raw === undefined) return null;
  const num = Number(raw);
  if (num === 2) return 2;
  if (num === 3) return 3;
  return null;
}

export function normalizeOptionIdArray(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const cleaned = raw.filter((v): v is string => typeof v === 'string' && v.length > 0);
  return cleaned.length > 0 ? cleaned : null;
}

export function sortDisplayLetters(letters: readonly DisplayLetter[]): DisplayLetter[] {
  const unique = new Set<DisplayLetter>();
  for (const letter of letters) {
    if (isDisplayLetter(letter)) {
      unique.add(letter);
    }
  }
  return [...unique].sort((a, b) => DISPLAY_LETTER_ORDER[a] - DISPLAY_LETTER_ORDER[b]);
}

export type AnswerSelectionInput = string | readonly string[] | null | undefined;

function toSelectionSet(input: AnswerSelectionInput): Set<string> {
  const out = new Set<string>();
  if (typeof input === 'string') {
    if (input.length > 0) out.add(input);
    return out;
  }
  if (Array.isArray(input)) {
    for (const id of input) {
      if (typeof id === 'string' && id.length > 0) {
        out.add(id);
      }
    }
  }
  return out;
}

/**
 * Compares two answer selections as normalized, deduplicated option-ID sets.
 * Empty arrays, `null`, `undefined`, and empty strings are all equal; comparison
 * is independent of array order.
 */
export function sameAnswer(a: AnswerSelectionInput, b: AnswerSelectionInput): boolean {
  const setA = toSelectionSet(a);
  const setB = toSelectionSet(b);
  if (setA.size !== setB.size) return false;
  for (const id of setA) {
    if (!setB.has(id)) return false;
  }
  return true;
}

/**
 * Normalizes a response's selected option IDs: reads the full option-ID list first,
 * falls back to the single mirrored option ID, deduplicates, orders by `orderedOptionIds`
 * (A–D option display order) when provided, and returns `null` (never `[]`) when empty.
 */
export function normalizeSelectedOptionIds(
  rawSelectedOptionIds: readonly string[] | null | undefined,
  rawSelectedOptionId?: string | null,
  orderedOptionIds?: readonly string[]
): string[] | null {
  const rawList: string[] = [];
  if (Array.isArray(rawSelectedOptionIds)) {
    for (const id of rawSelectedOptionIds) {
      if (typeof id === 'string' && id.length > 0) {
        rawList.push(id);
      }
    }
  }
  if (rawList.length === 0 && typeof rawSelectedOptionId === 'string' && rawSelectedOptionId.length > 0) {
    rawList.push(rawSelectedOptionId);
  }
  if (rawList.length === 0) return null;

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of rawList) {
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }

  if (orderedOptionIds && orderedOptionIds.length > 0) {
    const orderIndex = new Map<string, number>();
    for (let i = 0; i < orderedOptionIds.length; i += 1) {
      if (!orderIndex.has(orderedOptionIds[i])) {
        orderIndex.set(orderedOptionIds[i], i);
      }
    }
    const originalIndex = new Map<string, number>();
    for (let i = 0; i < unique.length; i += 1) {
      originalIndex.set(unique[i], i);
    }
    unique.sort((a, b) => {
      const idxA = orderIndex.get(a);
      const idxB = orderIndex.get(b);
      if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
      if (idxA !== undefined) return -1;
      if (idxB !== undefined) return 1;
      return (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0);
    });
  }

  return unique.length > 0 ? unique : null;
}

export function countSelectedOptions(
  selectedOptionIds: readonly string[] | null | undefined,
  selectedOptionId?: string | null
): number {
  return normalizeSelectedOptionIds(selectedOptionIds, selectedOptionId)?.length ?? 0;
}

/**
 * Returns `true` iff a single-answer question (`pickCount == null`) has 1 selection,
 * or a multiple-response question (`pickCount` 2 or 3) has **exactly** `pickCount`
 * distinct selections. Partial drafts (e.g. 1 of 2, 1 or 2 of 3) return `false`.
 */
export function isQuestionAnswered(
  pickCount: number | null | undefined,
  selectedOptionIds: readonly string[] | null | undefined,
  selectedOptionId?: string | null
): boolean {
  const required = normalizePickCount(pickCount);
  const count = countSelectedOptions(selectedOptionIds, selectedOptionId);
  if (required === null) {
    return count === 1;
  }
  return count === required;
}

/**
 * Returns `true` iff any non-empty option-ID list or single option selection exists.
 * Used when selecting the most recently touched question on resume (including partial drafts).
 */
export function isQuestionTouched(
  selectedOptionIds: readonly string[] | null | undefined,
  selectedOptionId?: string | null
): boolean {
  return countSelectedOptions(selectedOptionIds, selectedOptionId) > 0;
}

/**
 * Toggles an option in a multiple-response selection while enforcing:
 * - A–D display ordering (`orderedOptionIds`)
 * - deduplication
 * - selection cap (`pickCount`, preventing adding past `pickCount` while always allowing untick)
 * - `null` (never `[]`) when zero options remain checked.
 */
export function toggleMultipleResponseOption(
  currentSelectedIds: readonly string[] | null | undefined,
  optionId: string,
  orderedOptionIds: readonly string[],
  pickCount: 2 | 3
): string[] | null {
  const current = normalizeSelectedOptionIds(currentSelectedIds, null, orderedOptionIds) ?? [];
  if (current.includes(optionId)) {
    const remaining = current.filter((id) => id !== optionId);
    return normalizeSelectedOptionIds(remaining, null, orderedOptionIds);
  }
  if (current.length >= pickCount) {
    return normalizeSelectedOptionIds(current, null, orderedOptionIds);
  }
  return normalizeSelectedOptionIds([...current, optionId], null, orderedOptionIds);
}

export interface ResolvableLetterOption {
  displayLetter: DisplayLetter;
  optionId?: string;
  isSelected?: boolean;
  isCorrect?: boolean;
}

export interface ResolvableItemLettersInput {
  options?: readonly ResolvableLetterOption[] | null;
  selectedOptionId?: string | null;
  selectedOptionIds?: readonly string[] | null;
  selectedDisplayLetter?: DisplayLetter | null;
  selectedDisplayLetters?: readonly DisplayLetter[] | null;
  correctOptionId?: string | null;
  correctOptionIds?: readonly string[] | null;
  correctDisplayLetter?: DisplayLetter | null;
  correctDisplayLetters?: readonly DisplayLetter[] | null;
}

export interface ResolvedItemLetters {
  selectedLetters: DisplayLetter[];
  correctLetters: DisplayLetter[];
}

/**
 * Resolves sorted A–D selected and correct display letters for an assessment item.
 * Reads option `isSelected` / `isCorrect` flags first, then falls back to saved
 * letter lists, option-ID lists mapped through `options`, and finally single-letter
 * fields so older stored results and compact chips keep rendering accurately.
 */
export function resolveItemLetters(input: ResolvableItemLettersInput): ResolvedItemLetters {
  const options = Array.isArray(input.options) ? input.options : [];
  const letterByOptionId = new Map<string, DisplayLetter>();
  for (const opt of options) {
    if (typeof opt.optionId === 'string' && opt.optionId.length > 0 && isDisplayLetter(opt.displayLetter)) {
      letterByOptionId.set(opt.optionId, opt.displayLetter);
    }
  }

  let selectedLetters: DisplayLetter[] = sortDisplayLetters(
    options
      .filter((opt) => opt.isSelected === true && isDisplayLetter(opt.displayLetter))
      .map((opt) => opt.displayLetter)
  );
  if (selectedLetters.length === 0 && Array.isArray(input.selectedDisplayLetters)) {
    selectedLetters = sortDisplayLetters(input.selectedDisplayLetters);
  }
  if (selectedLetters.length === 0 && letterByOptionId.size > 0) {
    const ids = normalizeSelectedOptionIds(input.selectedOptionIds, input.selectedOptionId);
    if (ids) {
      selectedLetters = sortDisplayLetters(
        ids.map((id) => letterByOptionId.get(id)).filter(isDisplayLetter)
      );
    }
  }
  if (selectedLetters.length === 0 && isDisplayLetter(input.selectedDisplayLetter)) {
    selectedLetters = [input.selectedDisplayLetter];
  }

  let correctLetters: DisplayLetter[] = sortDisplayLetters(
    options
      .filter((opt) => opt.isCorrect === true && isDisplayLetter(opt.displayLetter))
      .map((opt) => opt.displayLetter)
  );
  if (correctLetters.length === 0 && Array.isArray(input.correctDisplayLetters)) {
    correctLetters = sortDisplayLetters(input.correctDisplayLetters);
  }
  if (correctLetters.length === 0 && letterByOptionId.size > 0) {
    const ids = normalizeSelectedOptionIds(input.correctOptionIds, input.correctOptionId);
    if (ids) {
      correctLetters = sortDisplayLetters(
        ids.map((id) => letterByOptionId.get(id)).filter(isDisplayLetter)
      );
    }
  }
  if (correctLetters.length === 0 && isDisplayLetter(input.correctDisplayLetter)) {
    correctLetters = [input.correctDisplayLetter];
  }

  return { selectedLetters, correctLetters };
}

/**
 * Formats display letters for prose labels:
 * - 1 letter: `'B'`
 * - 2 letters: `'B and D'`
 * - 3+ letters: `'A, C, and D'`
 */
export function formatDisplayLettersProse(letters: readonly DisplayLetter[]): string {
  const sorted = sortDisplayLetters(letters);
  if (sorted.length === 0) return '';
  if (sorted.length === 1) return sorted[0];
  if (sorted.length === 2) return `${sorted[0]} and ${sorted[1]}`;
  return `${sorted.slice(0, -1).join(', ')}, and ${sorted[sorted.length - 1]}`;
}

/**
 * Formats display letters for compact chips:
 * - 1 letter: `'B'`
 * - 2 letters: `'B, D'`
 * - 3 letters: `'A, C, D'`
 */
export function formatDisplayLettersCompact(letters: readonly DisplayLetter[]): string {
  return sortDisplayLetters(letters).join(', ');
}

export function canonicalSelectionForCompare(
  selectedOptionId: string | null,
  selectedOptionIds: readonly string[] | null | undefined
): string[] {
  if (Array.isArray(selectedOptionIds) && selectedOptionIds.length > 0) {
    return [...selectedOptionIds];
  }
  if (typeof selectedOptionId === 'string' && selectedOptionId.length > 0) {
    return [selectedOptionId];
  }
  return [];
}

export function sameOptionIdSelection(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, idx) => id === b[idx]);
}

export interface DerivedOutcomeMultiResponseFields {
  pickCount: 2 | 3 | null;
  selectedOptionIds: string[] | null;
  correctOptionIds: string[] | null;
  selectedDisplayLetters: DisplayLetter[];
  correctDisplayLetters: DisplayLetter[];
  isUnanswered: boolean;
}

/**
 * Derives exact Multiple-Response Question fields for `ResultsItemDTO` and
 * `DebriefPreloadedItemDTO` from frozen `attempt_outcome_items` rows + `items.pick_count`.
 *
 * Semantics (Issue #221):
 * - Single-answer / pre-0038 rows:
 *   - `pickCount: null`
 *   - `selectedOptionIds: null`
 *   - `correctOptionIds: null`
 *   - `selectedDisplayLetters`: `[selectedDisplayLetter]` if answered, else `[]`
 *   - `correctDisplayLetters`: `[correctDisplayLetter]`
 *   - `isUnanswered`: `selectedOptionId === null`
 * - Multiple-Response rows (`pickCount` 2 | 3):
 *   - `selectedOptionIds`: authored-order array (`1..pickCount` picks) or `null` (0 picks)
 *   - `correctOptionIds`: authored-order array (length `pickCount`)
 *   - `selectedDisplayLetters`: `A`–`D` sorted letters for all picked options (`[]` on 0 picks)
 *   - `correctDisplayLetters`: `A`–`D` sorted letters for all correct options
 *   - `isUnanswered`: picked count `< pickCount` (includes both 0 picks and partial drafts)
 */
export function deriveOutcomeItemMultiResponseFields(params: {
  rawPickCount: number | null | undefined;
  rawSelectedOptionId: string | null;
  rawSelectedOptionIds: string[] | null | undefined;
  rawSelectedDisplayLetter: DisplayLetter | null;
  rawCorrectOptionId: string;
  rawCorrectOptionIds: string[] | null | undefined;
  rawCorrectDisplayLetter: DisplayLetter;
  pinnedOptions: readonly ResultsOptionDTO[];
}): DerivedOutcomeMultiResponseFields {
  const normalizedCorrectIds = normalizeOptionIdArray(params.rawCorrectOptionIds);
  const normalizedSelectedIds = normalizeOptionIdArray(params.rawSelectedOptionIds);

  let pickCount = normalizePickCount(params.rawPickCount);
  if (
    pickCount === null &&
    normalizedCorrectIds !== null &&
    (normalizedCorrectIds.length === 2 || normalizedCorrectIds.length === 3)
  ) {
    pickCount = normalizedCorrectIds.length as 2 | 3;
  }

  const letterByOptionId = new Map<string, DisplayLetter>();
  for (const opt of params.pinnedOptions) {
    if (isDisplayLetter(opt.displayLetter)) {
      letterByOptionId.set(opt.optionId, opt.displayLetter);
    }
  }

  if (pickCount === null) {
    const selectedDisplayLetters: DisplayLetter[] = isDisplayLetter(params.rawSelectedDisplayLetter)
      ? [params.rawSelectedDisplayLetter]
      : [];
    const correctDisplayLetters: DisplayLetter[] = [params.rawCorrectDisplayLetter];
    return {
      pickCount: null,
      selectedOptionIds: null,
      correctOptionIds: null,
      selectedDisplayLetters,
      correctDisplayLetters,
      isUnanswered: params.rawSelectedOptionId === null,
    };
  }

  const selectedOptionIds =
    normalizedSelectedIds ?? (params.rawSelectedOptionId ? [params.rawSelectedOptionId] : null);
  const correctOptionIds = normalizedCorrectIds ?? [params.rawCorrectOptionId];

  const mappedSelectedLetters = (selectedOptionIds ?? [])
    .map((id) => letterByOptionId.get(id))
    .filter(isDisplayLetter);
  const selectedDisplayLetters =
    mappedSelectedLetters.length > 0
      ? sortDisplayLetters(mappedSelectedLetters)
      : sortDisplayLetters(
          params.pinnedOptions
            .filter((o) => o.isSelected && isDisplayLetter(o.displayLetter))
            .map((o) => o.displayLetter)
        );
  const finalSelectedLetters =
    selectedDisplayLetters.length > 0
      ? selectedDisplayLetters
      : isDisplayLetter(params.rawSelectedDisplayLetter)
        ? [params.rawSelectedDisplayLetter]
        : [];

  const mappedCorrectLetters = correctOptionIds
    .map((id) => letterByOptionId.get(id))
    .filter(isDisplayLetter);
  const correctDisplayLetters =
    mappedCorrectLetters.length > 0
      ? sortDisplayLetters(mappedCorrectLetters)
      : sortDisplayLetters(
          params.pinnedOptions
            .filter((o) => o.isCorrect && isDisplayLetter(o.displayLetter))
            .map((o) => o.displayLetter)
        );
  const finalCorrectLetters =
    correctDisplayLetters.length > 0 ? correctDisplayLetters : [params.rawCorrectDisplayLetter];

  const pickedCount = selectedOptionIds?.length ?? 0;

  return {
    pickCount,
    selectedOptionIds,
    correctOptionIds,
    selectedDisplayLetters: finalSelectedLetters,
    correctDisplayLetters: finalCorrectLetters,
    isUnanswered: pickedCount < pickCount,
  };
}
