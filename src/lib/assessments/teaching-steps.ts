import { formatLearnerTitle } from '@/lib/course/learner-copy';
import type {
  AttemptResultsDTO,
  ResultsItemDTO,
  ResultsTeachingStepDTO,
} from './types';

export interface RawTeachingStepRefLike {
  lesson_id?: unknown;
  lessonId?: unknown;
  beat_id?: unknown;
  beatId?: unknown;
}

export interface LessonTeachingBeatEntry {
  beatId: string;
  beatIndex: number;
  stepTitle: string;
}

export interface LessonTeachingCatalogEntry {
  lessonId: string;
  lessonTitle: string;
  displayOrder?: number;
  domainWeightPercent?: number;
  beatsById: ReadonlyMap<string, LessonTeachingBeatEntry>;
}

export interface DeduplicatedMissedTeachingStep {
  key: string;
  step: ResultsTeachingStepDTO;
  firstItemPosition: number;
  firstQuestionNumber: number;
  itemPositions: number[];
  questionNumbers: number[];
}

export interface SharedTeachingStepReference {
  step: ResultsTeachingStepDTO;
  firstItemPosition: number;
  firstQuestionNumber: number;
}

export interface ItemTeachingStepPlan {
  offerSteps: ResultsTeachingStepDTO[];
  sharedSteps: SharedTeachingStepReference[];
}

export function buildTeachingStepHref(lessonId: string, beatId: string): string {
  return `/lessons/${encodeURIComponent(lessonId)}?beat=${encodeURIComponent(beatId)}`;
}

/** Formats 1-based step numbers into learner prose (`"Step 1"`, `"Steps 1 and 2"`, `"Steps 1, 2 and 3"`). */
export function formatStepNumbersList(stepNumbers: readonly number[]): string {
  const unique = [...new Set(stepNumbers)].sort((a, b) => a - b);
  if (unique.length === 0) return '';
  if (unique.length === 1) return `Step ${unique[0]}`;
  if (unique.length === 2) return `Steps ${unique[0]} and ${unique[1]}`;
  return `Steps ${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`;
}

export function getTeachingStepKey(
  step: Pick<ResultsTeachingStepDTO, 'lessonId' | 'beatId'>
): string {
  return `${step.lessonId}::${step.beatId}`;
}

export function extractRawTeachingStepRefs(
  rawRefs: unknown
): Array<{ lessonId: string; beatId: string }> {
  if (!Array.isArray(rawRefs)) return [];
  const out: Array<{ lessonId: string; beatId: string }> = [];
  const seen = new Set<string>();
  for (const entry of rawRefs) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as RawTeachingStepRefLike;
    const lessonId =
      typeof raw.lesson_id === 'string'
        ? raw.lesson_id.trim()
        : typeof raw.lessonId === 'string'
          ? raw.lessonId.trim()
          : '';
    const beatId =
      typeof raw.beat_id === 'string'
        ? raw.beat_id.trim()
        : typeof raw.beatId === 'string'
          ? raw.beatId.trim()
          : '';
    if (!lessonId || !beatId) continue;
    const key = `${lessonId}::${beatId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ lessonId, beatId });
  }
  return out;
}

/**
 * Extracts a lookup catalog entry for a published lesson row's `teaching_beats`.
 */
export function buildLessonTeachingCatalogEntry(row: {
  lessonId: string;
  title: string;
  learnerTitle?: string | null;
  displayOrder?: number;
  domainWeightPercent?: number;
  blueprint: Record<string, unknown> | null | undefined;
}): LessonTeachingCatalogEntry {
  const rawBeats = Array.isArray(row.blueprint?.teaching_beats)
    ? row.blueprint.teaching_beats
    : [];
  const beatsById = new Map<string, LessonTeachingBeatEntry>();

  rawBeats.forEach((rawBeat, idx) => {
    if (!rawBeat || typeof rawBeat !== 'object') return;
    const beatObj = rawBeat as Record<string, unknown>;
    const beatId =
      typeof beatObj.beat_id === 'string' && beatObj.beat_id.trim()
        ? beatObj.beat_id.trim()
        : `beat_${idx + 1}`;
    const rawLearner =
      beatObj.learner && typeof beatObj.learner === 'object' && !Array.isArray(beatObj.learner)
        ? (beatObj.learner as Record<string, unknown>)
        : null;
    const learnerBeatTitle =
      typeof rawLearner?.title === 'string' ? rawLearner.title.trim() : '';
    const rawBeatTitle =
      typeof beatObj.title === 'string' ? beatObj.title.trim() : '';
    const stepTitle =
      learnerBeatTitle ||
      (rawBeatTitle ? formatLearnerTitle(rawBeatTitle) : '') ||
      `Step ${idx + 1}`;

    if (!beatsById.has(beatId)) {
      beatsById.set(beatId, {
        beatId,
        beatIndex: idx,
        stepTitle,
      });
    }
  });

  return {
    lessonId: row.lessonId,
    lessonTitle: formatLearnerTitle(row.title, row.learnerTitle ?? null),
    ...(typeof row.displayOrder === 'number' && Number.isFinite(row.displayOrder)
      ? { displayOrder: row.displayOrder }
      : {}),
    ...(typeof row.domainWeightPercent === 'number' &&
    Number.isFinite(row.domainWeightPercent) &&
    row.domainWeightPercent > 0
      ? { domainWeightPercent: row.domainWeightPercent }
      : {}),
    beatsById,
  };
}

/**
 * Resolves raw authored `teaching_steps_json` references against a verified lesson catalog.
 * Any missing lesson or beat (for example from an older or retired release) is skipped
 * silently so results and Debriefs never emit broken links.
 */
export function resolveTeachingStepRefsFromCatalog(
  rawRefs: unknown,
  catalogByLessonId: ReadonlyMap<string, LessonTeachingCatalogEntry>,
  pinnedCatalogByLessonId?: ReadonlyMap<string, LessonTeachingCatalogEntry> | null,
  options?: { includeDomainWeight?: boolean }
): ResultsTeachingStepDTO[] {
  const parsed = extractRawTeachingStepRefs(rawRefs);
  if (parsed.length === 0) return [];

  const includeDomainWeight = options?.includeDomainWeight ?? true;
  const resolved: ResultsTeachingStepDTO[] = [];
  const seen = new Set<string>();

  for (const ref of parsed) {
    // Must exist in the live/target catalog so the deep-link URL never 404s.
    const targetLesson = catalogByLessonId.get(ref.lessonId);
    const targetBeat = targetLesson?.beatsById.get(ref.beatId);
    if (!targetLesson || !targetBeat) continue;

    // When a separate pinned catalog is provided, confirm the authored reference also
    // existed in the pinned release (defense-in-depth against stale/mismatched data).
    if (pinnedCatalogByLessonId) {
      const pinnedLesson = pinnedCatalogByLessonId.get(ref.lessonId);
      if (!pinnedLesson || !pinnedLesson.beatsById.has(ref.beatId)) {
        continue;
      }
    }

    const key = `${targetLesson.lessonId}::${targetBeat.beatId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    resolved.push({
      lessonId: targetLesson.lessonId,
      lessonTitle: targetLesson.lessonTitle,
      beatId: targetBeat.beatId,
      beatIndex: targetBeat.beatIndex,
      stepNumber: targetBeat.beatIndex + 1,
      stepTitle: targetBeat.stepTitle,
      href: buildTeachingStepHref(targetLesson.lessonId, targetBeat.beatId),
      ...(includeDomainWeight &&
      typeof targetLesson.domainWeightPercent === 'number' &&
      targetLesson.domainWeightPercent > 0
        ? { domainWeightPercent: targetLesson.domainWeightPercent }
        : {}),
    });
  }

  return resolved;
}

/**
 * Deduplicates teaching steps across all missed/blank questions (`!item.isCorrect`),
 * preserving first-occurrence question order and recording all question numbers that
 * share each step.
 */
export function deduplicateMissedTeachingSteps(
  items: ReadonlyArray<ResultsItemDTO>
): DeduplicatedMissedTeachingStep[] {
  const byKey = new Map<string, DeduplicatedMissedTeachingStep>();
  const ordered: DeduplicatedMissedTeachingStep[] = [];

  for (const item of items) {
    if (item.isCorrect) continue;
    const steps = item.teachingSteps ?? [];
    for (const step of steps) {
      if (!step?.lessonId || !step?.beatId || !step?.href) continue;
      const key = getTeachingStepKey(step);
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.itemPositions.includes(item.itemPosition)) {
          existing.itemPositions.push(item.itemPosition);
          existing.questionNumbers.push(item.itemPosition + 1);
        }
      } else {
        const entry: DeduplicatedMissedTeachingStep = {
          key,
          step,
          firstItemPosition: item.itemPosition,
          firstQuestionNumber: item.itemPosition + 1,
          itemPositions: [item.itemPosition],
          questionNumbers: [item.itemPosition + 1],
        };
        byKey.set(key, entry);
        ordered.push(entry);
      }
    }
  }

  return ordered;
}

/**
 * Builds the per-question teaching-step display plan across visible items so that:
 * - Only missed/blank questions (`!item.isCorrect`) show step links.
 * - Each unique `(lessonId, beatId)` step is offered as a "Review this" link ONCE across
 *   the visible missed questions (on its first visible missed question).
 * - Subsequent missed questions sharing that step record a non-duplicate cross-reference.
 */
export function buildItemTeachingStepPlan(
  visibleItems: ReadonlyArray<ResultsItemDTO>
): Map<number, ItemTeachingStepPlan> {
  const planByPosition = new Map<number, ItemTeachingStepPlan>();
  const firstSeenByKey = new Map<
    string,
    { firstItemPosition: number; firstQuestionNumber: number }
  >();

  for (const item of visibleItems) {
    if (item.isCorrect) continue;
    const steps = item.teachingSteps ?? [];
    if (steps.length === 0) continue;

    const offerSteps: ResultsTeachingStepDTO[] = [];
    const sharedSteps: SharedTeachingStepReference[] = [];
    const seenInThisItem = new Set<string>();

    for (const step of steps) {
      if (!step?.lessonId || !step?.beatId || !step?.href) continue;
      const key = getTeachingStepKey(step);
      if (seenInThisItem.has(key)) continue;
      seenInThisItem.add(key);

      const firstSeen = firstSeenByKey.get(key);
      if (!firstSeen) {
        firstSeenByKey.set(key, {
          firstItemPosition: item.itemPosition,
          firstQuestionNumber: item.itemPosition + 1,
        });
        offerSteps.push(step);
      } else {
        sharedSteps.push({
          step,
          firstItemPosition: firstSeen.firstItemPosition,
          firstQuestionNumber: firstSeen.firstQuestionNumber,
        });
      }
    }

    if (offerSteps.length > 0 || sharedSteps.length > 0) {
      planByPosition.set(item.itemPosition, { offerSteps, sharedSteps });
    }
  }

  return planByPosition;
}

export type LessonOrderLookup =
  | ReadonlyMap<string, number>
  | Readonly<Record<string, number>>;

function lookupLessonOrder(
  lessonOrderById: LessonOrderLookup | undefined,
  lessonId: string
): number | undefined {
  if (!lessonOrderById) return undefined;
  if (lessonOrderById instanceof Map) {
    return lessonOrderById.get(lessonId);
  }
  const record = lessonOrderById as Readonly<Record<string, number>>;
  return Object.prototype.hasOwnProperty.call(record, lessonId)
    ? record[lessonId]
    : undefined;
}

function parseLessonSortTuple(lessonId: string): [number, number, number] {
  const match = /^topic-(\d+)-(\d+)-lesson-(\d+)$/i.exec(lessonId.trim());
  if (match) {
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  return [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
}

function compareStepsTaughtFirst(
  a: ResultsTeachingStepDTO,
  b: ResultsTeachingStepDTO,
  lessonOrderById?: LessonOrderLookup
): number {
  const mappedA = lookupLessonOrder(lessonOrderById, a.lessonId);
  const mappedB = lookupLessonOrder(lessonOrderById, b.lessonId);
  const orderA =
    typeof mappedA === 'number' && Number.isFinite(mappedA)
      ? mappedA
      : typeof a.lessonDisplayOrder === 'number' && Number.isFinite(a.lessonDisplayOrder)
        ? a.lessonDisplayOrder
        : undefined;
  const orderB =
    typeof mappedB === 'number' && Number.isFinite(mappedB)
      ? mappedB
      : typeof b.lessonDisplayOrder === 'number' && Number.isFinite(b.lessonDisplayOrder)
        ? b.lessonDisplayOrder
        : undefined;
  if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
    return orderA - orderB;
  }
  if (a.lessonId !== b.lessonId) {
    const tupleA = parseLessonSortTuple(a.lessonId);
    const tupleB = parseLessonSortTuple(b.lessonId);
    for (let i = 0; i < 3; i += 1) {
      if (tupleA[i] !== tupleB[i]) return tupleA[i] - tupleB[i];
    }
    return a.lessonId.localeCompare(b.lessonId);
  }
  if (a.beatIndex !== b.beatIndex) return a.beatIndex - b.beatIndex;
  return a.beatId.localeCompare(b.beatId);
}

/**
 * Picks the teaching Step behind the most wrong or blank answers (`!item.isCorrect`).
 * Ties are broken by the Step taught first (Lesson order, then beatIndex ascending).
 * Returns `null` when no wrong/blank answer has a mapped teaching Step.
 */
export function selectMostMissedTeachingStep(
  items: ReadonlyArray<Pick<ResultsItemDTO, 'isCorrect' | 'itemPosition' | 'teachingSteps'>>,
  lessonOrderById?: LessonOrderLookup
): ResultsTeachingStepDTO | null {
  const statsByKey = new Map<
    string,
    { step: ResultsTeachingStepDTO; missCount: number; firstItemPosition: number }
  >();

  for (const item of items) {
    if (item.isCorrect) continue;
    const steps = item.teachingSteps ?? [];
    const seenInItem = new Set<string>();
    for (const step of steps) {
      if (!step?.lessonId || !step?.beatId || !step?.href) continue;
      const key = getTeachingStepKey(step);
      if (seenInItem.has(key)) continue;
      seenInItem.add(key);

      const existing = statsByKey.get(key);
      if (existing) {
        existing.missCount += 1;
      } else {
        statsByKey.set(key, {
          step,
          missCount: 1,
          firstItemPosition: item.itemPosition,
        });
      }
    }
  }

  if (statsByKey.size === 0) return null;

  const sorted = [...statsByKey.values()].sort((a, b) => {
    if (a.missCount !== b.missCount) return b.missCount - a.missCount;
    const taughtCmp = compareStepsTaughtFirst(a.step, b.step, lessonOrderById);
    if (taughtCmp !== 0) return taughtCmp;
    return a.firstItemPosition - b.firstItemPosition;
  });

  return sorted[0]?.step ?? null;
}

/**
 * On Topic Tests below 80%, returns the teaching step behind the most wrong or blank
 * answers (tie-breaking by step taught first) so the primary CTA opens that step with
 * Retake beside it. At >= 80% or when no missed steps are recorded, returns `null` so
 * existing results CTA behavior is preserved unchanged.
 */
export function selectTopicTestPrimaryStepCta(
  results: Pick<AttemptResultsDTO, 'accuracyPct' | 'items'> & {
    lessonOrderById?: LessonOrderLookup;
  },
  lessonOrderById?: LessonOrderLookup
): ResultsTeachingStepDTO | null {
  if (results.accuracyPct >= 80) return null;
  return selectMostMissedTeachingStep(
    results.items,
    lessonOrderById ?? results.lessonOrderById
  );
}

/**
 * Parses `/lessons/[lessonId]?beat=<beatId>`, `?step=<1..N>`, and `?view=quiz&question=<1..N>`
 * search parameters cleanly.
 */
export function parseLessonDeepLinkSearchParams(
  searchParams: Record<string, string | string[] | undefined>
): {
  initialBeatId: string | null;
  initialStepNumber: number | null;
  initialView?: 'quiz' | 'complete' | null;
  initialQuizQuestionNumber?: number | null;
} {
  const rawBeat = Array.isArray(searchParams.beat)
    ? searchParams.beat[0]
    : searchParams.beat;
  const initialBeatId =
    typeof rawBeat === 'string' && rawBeat.trim().length > 0 ? rawBeat.trim() : null;

  const rawStep = Array.isArray(searchParams.step)
    ? searchParams.step[0]
    : searchParams.step;
  let initialStepNumber: number | null = null;
  if (typeof rawStep === 'string' && /^\d+$/.test(rawStep.trim())) {
    const parsed = Number.parseInt(rawStep.trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 50) {
      initialStepNumber = parsed;
    }
  }

  const rawView = Array.isArray(searchParams.view)
    ? searchParams.view[0]
    : searchParams.view;
  const trimmedView = typeof rawView === 'string' ? rawView.trim().toLowerCase() : '';
  const initialView: 'quiz' | 'complete' | null =
    trimmedView === 'quiz' || trimmedView === 'complete' ? trimmedView : null;

  const rawQuestion = Array.isArray(searchParams.question)
    ? searchParams.question[0]
    : searchParams.question;
  let initialQuizQuestionNumber: number | null = null;
  if (typeof rawQuestion === 'string' && /^\d+$/.test(rawQuestion.trim())) {
    const parsed = Number.parseInt(rawQuestion.trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 20) {
      initialQuizQuestionNumber = parsed;
    }
  }

  return {
    initialBeatId,
    initialStepNumber,
    ...(initialView !== null || initialQuizQuestionNumber !== null
      ? { initialView, initialQuizQuestionNumber }
      : {}),
  };
}

/** The Lesson address to return to after sign-in, with the linked step or quiz question kept. */
export function buildLessonReturnTo(
  lessonId: string,
  link: {
    initialBeatId: string | null;
    initialStepNumber: number | null;
    initialView?: 'quiz' | 'complete' | null;
    initialQuizQuestionNumber?: number | null;
  }
): string {
  const params = new URLSearchParams();
  if (link.initialView === 'quiz' || link.initialView === 'complete') {
    params.set('view', link.initialView);
    if (link.initialView === 'quiz' && link.initialQuizQuestionNumber !== null && link.initialQuizQuestionNumber !== undefined) {
      params.set('question', String(link.initialQuizQuestionNumber));
    }
  } else {
    if (link.initialBeatId) params.set('beat', link.initialBeatId);
    // `step` is also the fallback for a `beat` that no longer exists, so keep both
    if (link.initialStepNumber !== null) params.set('step', String(link.initialStepNumber));
  }
  const query = params.toString();
  return `/lessons/${encodeURIComponent(lessonId)}${query ? `?${query}` : ''}`;
}

/**
 * Resolves a `?beat=` or `?step=` deep-link target against a lesson's loaded beats.
 * `?beat=<beatId>` takes precedence over `?step=<1..N>` when both are present.
 * Returns `null` when neither matches a valid beat (graceful no-op).
 */
export function resolveDeepLinkBeatIndex(
  beats: ReadonlyArray<{ beatId: string; beatIndex?: number }>,
  params: { beatId?: string | null; stepNumber?: number | null }
): number | null {
  if (beats.length === 0) return null;

  const trimmedBeatId = params.beatId?.trim() || null;
  if (trimmedBeatId) {
    const matchedIdx = beats.findIndex((b) => b.beatId === trimmedBeatId);
    if (matchedIdx >= 0) {
      const candidate = beats[matchedIdx]?.beatIndex;
      return typeof candidate === 'number' &&
        Number.isInteger(candidate) &&
        candidate >= 0 &&
        candidate < beats.length
        ? candidate
        : matchedIdx;
    }
  }

  const stepNum = params.stepNumber;
  if (
    typeof stepNum === 'number' &&
    Number.isInteger(stepNum) &&
    stepNum >= 1 &&
    stepNum <= beats.length
  ) {
    return stepNum - 1;
  }

  return null;
}
