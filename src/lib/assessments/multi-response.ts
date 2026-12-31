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
