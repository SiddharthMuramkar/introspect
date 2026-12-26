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
  pinnedCatalogByLessonId?: ReadonlyMap<string, LessonTeachingCatalogEntry> | null
): ResultsTeachingStepDTO[] {
  const parsed = extractRawTeachingStepRefs(rawRefs);
  if (parsed.length === 0) return [];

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

/**
 * On Topic Tests below 80%, returns the first missed question's teaching step so the
 * primary CTA opens that step with Retake beside it. At >= 80% or when no missed steps
 * are recorded, returns `null` so existing results CTA behavior is preserved unchanged.
 */
export function selectTopicTestPrimaryStepCta(
  results: Pick<AttemptResultsDTO, 'accuracyPct' | 'items'>
): ResultsTeachingStepDTO | null {
  if (results.accuracyPct >= 80) return null;
  const uniqueMissed = deduplicateMissedTeachingSteps(results.items);
  return uniqueMissed[0]?.step ?? null;
}

/**
 * Parses `/lessons/[lessonId]?beat=<beatId>` and `?step=<1..N>` search parameters cleanly.
 */
export function parseLessonDeepLinkSearchParams(
  searchParams: Record<string, string | string[] | undefined>
): {
  initialBeatId: string | null;
  initialStepNumber: number | null;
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

  return { initialBeatId, initialStepNumber };
}

/** The Lesson address to return to after sign-in, with the linked step kept. */
export function buildLessonReturnTo(
  lessonId: string,
  link: { initialBeatId: string | null; initialStepNumber: number | null }
): string {
  const params = new URLSearchParams();
  if (link.initialBeatId) params.set('beat', link.initialBeatId);
  // `step` is also the fallback for a `beat` that no longer exists, so keep both
  if (link.initialStepNumber !== null) params.set('step', String(link.initialStepNumber));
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
