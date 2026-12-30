import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { activeReleaseForExam } from '@/lib/content/exam-visibility';
import { isPoolInstance, type DbQueryable } from '@/lib/content/projections';
import { lockLearnerRow, resolveAuthoritativeTxNow } from '@/lib/db/learner-lock';
import { withPoolTransaction } from '@/lib/db/pool';
import { analyzeMockExamScenarios } from '@/lib/mocks/scenarios';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';
import type { MockExamScenarioSummaryDTO, MockResultMetadataDTO } from '@/lib/mocks/types';
import {
  getAttemptResultsForLearner,
  loadReleaseLessonTeachingCatalog,
} from './grading';
import { buildTeachingStepHref } from './teaching-steps';
import type {
  ActiveFixRoundDTO,
  AttemptFixRoundStateDTO,
  AttemptResultsDTO,
  FixRoundCandidateStepDTO,
  FixRoundStepDTO,
  MockFixRoundSummaryDTO,
  ResultsTeachingStepDTO,
  SuggestedNextMockDTO,
  TopicTestFixRoundSummaryDTO,
} from './types';

export interface SelectFixRoundStepsParams {
  items: ReadonlyArray<{
    itemPosition: number;
    isCorrect: boolean;
    teachingSteps?: ReadonlyArray<ResultsTeachingStepDTO>;
  }>;
  maxSteps: number;
}

export interface SelectFixRoundStepsResult {
  steps: FixRoundCandidateStepDTO[];
  coveredMistakeCount: number;
  totalMistakeCount: number;
}

interface CandidateAccumulator {
  key: string;
  lessonId: string;
  beatId: string;
  stepTitle: string;
  lessonTitle: string;
  href: string;
  domainWeightPercent: number;
  curriculumOrder: number;
  beatIndex: number;
  coveredPositions: Set<number>;
}

/**
 * Pure greedy set-cover selector for Fix Rounds.
 * Considers only missed items (`!item.isCorrect`, i.e., wrong AND blank).
 * Ties break by:
 *   1. marginal newly-covered mistakes DESC
 *   2. Exam Domain weight percent DESC
 *   3. curriculum order ASC (Domain, Topic, Lesson displayOrder)
 *   4. beatIndex ASC
 *   5. lessonId ASC, beatId ASC
 */
export function selectFixRoundSteps(
  params: SelectFixRoundStepsParams
): SelectFixRoundStepsResult {
  const missedItems = params.items.filter((item) => !item.isCorrect);
  const totalMistakeCount = missedItems.length;

  if (params.maxSteps <= 0 || totalMistakeCount === 0) {
    return { steps: [], coveredMistakeCount: 0, totalMistakeCount };
  }

  const candidatesByKey = new Map<string, CandidateAccumulator>();

  for (const item of missedItems) {
    const steps = item.teachingSteps ?? [];
    for (const step of steps) {
      const lessonId = step?.lessonId?.trim();
      const beatId = step?.beatId?.trim();
      if (!lessonId || !beatId) continue;

      const key = `${lessonId}::${beatId}`;
      const domainWeightPercent =
        typeof step.domainWeightPercent === 'number' && Number.isFinite(step.domainWeightPercent)
          ? step.domainWeightPercent
          : 0;
      const curriculumOrder =
        typeof step.lessonDisplayOrder === 'number' && Number.isFinite(step.lessonDisplayOrder)
          ? step.lessonDisplayOrder
          : Number.MAX_SAFE_INTEGER;
      const beatIndex =
        typeof step.beatIndex === 'number' && Number.isFinite(step.beatIndex)
          ? step.beatIndex
          : Number.MAX_SAFE_INTEGER;
      const href = step.href || buildTeachingStepHref(lessonId, beatId);

      const existing = candidatesByKey.get(key);
      if (existing) {
        existing.coveredPositions.add(item.itemPosition);
        if (existing.domainWeightPercent === 0 && domainWeightPercent > 0) {
          existing.domainWeightPercent = domainWeightPercent;
        }
        if (
          existing.curriculumOrder === Number.MAX_SAFE_INTEGER &&
          curriculumOrder !== Number.MAX_SAFE_INTEGER
        ) {
          existing.curriculumOrder = curriculumOrder;
        }
        if (
          existing.beatIndex === Number.MAX_SAFE_INTEGER &&
          beatIndex !== Number.MAX_SAFE_INTEGER
        ) {
          existing.beatIndex = beatIndex;
        }
      } else {
        candidatesByKey.set(key, {
          key,
          lessonId,
          beatId,
          stepTitle: step.stepTitle,
          lessonTitle: step.lessonTitle,
          href,
          domainWeightPercent,
          curriculumOrder,
          beatIndex,
          coveredPositions: new Set([item.itemPosition]),
        });
      }
    }
  }

  const coveredSoFar = new Set<number>();
  const selectedKeys = new Set<string>();
  const selected: FixRoundCandidateStepDTO[] = [];

  while (selected.length < params.maxSteps) {
    const ranked: Array<{ candidate: CandidateAccumulator; marginal: number }> = [];

    for (const candidate of candidatesByKey.values()) {
      if (selectedKeys.has(candidate.key)) continue;
      let marginal = 0;
      for (const pos of candidate.coveredPositions) {
        if (!coveredSoFar.has(pos)) marginal += 1;
      }
      if (marginal > 0) {
        ranked.push({ candidate, marginal });
      }
    }

    if (ranked.length === 0) break;

    ranked.sort((a, b) => {
      if (a.marginal !== b.marginal) return b.marginal - a.marginal;
      if (a.candidate.domainWeightPercent !== b.candidate.domainWeightPercent) {
        return b.candidate.domainWeightPercent - a.candidate.domainWeightPercent;
      }
      if (a.candidate.curriculumOrder !== b.candidate.curriculumOrder) {
        return a.candidate.curriculumOrder - b.candidate.curriculumOrder;
      }
      if (a.candidate.beatIndex !== b.candidate.beatIndex) {
        return a.candidate.beatIndex - b.candidate.beatIndex;
      }
      const lessonCmp = a.candidate.lessonId.localeCompare(b.candidate.lessonId);
      if (lessonCmp !== 0) return lessonCmp;
      return a.candidate.beatId.localeCompare(b.candidate.beatId);
    });

    const best = ranked[0].candidate;
    selectedKeys.add(best.key);
    for (const pos of best.coveredPositions) {
      coveredSoFar.add(pos);
    }

    selected.push({
      lessonId: best.lessonId,
      beatId: best.beatId,
      stepTitle: best.stepTitle,
      lessonTitle: best.lessonTitle,
      href: best.href,
      missedCount: best.coveredPositions.size,
      domainWeightPercent: best.domainWeightPercent,
      curriculumOrder: best.curriculumOrder,
      beatIndex: best.beatIndex,
    });
  }

  return {
    steps: selected,
    coveredMistakeCount: coveredSoFar.size,
    totalMistakeCount,
  };
}

export function formatMockFixSummaryHeader(params: {
  stepCount: number;
  coveredMistakeCount: number;
  totalMistakeCount: number;
  roundCompleted: boolean;
}): string {
  const { stepCount, coveredMistakeCount, totalMistakeCount, roundCompleted } = params;
  if (roundCompleted) {
    return `${stepCount} of ${stepCount} ${stepCount === 1 ? 'step' : 'steps'} reviewed`;
  }
  if (stepCount === 1 && totalMistakeCount === 1) {
    return 'This step is behind your mistake.';
  }
  if (stepCount === 1) {
    return `This step is behind ${coveredMistakeCount} of your ${totalMistakeCount} mistakes.`;
  }
  return `These ${stepCount} steps are behind ${coveredMistakeCount} of your ${totalMistakeCount} mistakes.`;
}

export function formatTopicTestRoundDoneSentence(totalSteps: number): string {
  return `${totalSteps} of ${totalSteps} ${totalSteps === 1 ? 'step' : 'steps'} reviewed.`;
}

export function formatQuestionMissedLabel(count: number): string {
  return count === 1 ? '1 question missed' : `${count} questions missed`;
}

export function formatFixProgressLabel(currentIndex: number, totalSteps: number): string {
  return `Fix ${currentIndex + 1} of ${totalSteps}`;
}

export function formatNextFixButtonLabel(currentIndex: number, totalSteps: number): string {
  return currentIndex >= totalSteps - 1
    ? 'Back to your results'
    : `Next fix: ${currentIndex + 2} of ${totalSteps}`;
}

interface RawFixRoundRow {
  id: string;
  learner_id: string;
  source_attempt_id: string;
  source_kind: 'mock_exam' | 'topic_test';
  status: 'open' | 'completed' | 'stopped';
  steps_json: unknown;
  current_index: number;
}

function parseFixRoundSteps(raw: unknown): FixRoundStepDTO[] {
  if (!Array.isArray(raw)) return [];
  const out: FixRoundStepDTO[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const lessonId = typeof obj.lessonId === 'string' ? obj.lessonId : '';
    const beatId = typeof obj.beatId === 'string' ? obj.beatId : '';
    if (!lessonId || !beatId) continue;
    out.push({
      lessonId,
      beatId,
      stepTitle: typeof obj.stepTitle === 'string' ? obj.stepTitle : '',
      lessonTitle: typeof obj.lessonTitle === 'string' ? obj.lessonTitle : '',
      href:
        typeof obj.href === 'string' && obj.href.length > 0
          ? obj.href
          : buildTeachingStepHref(lessonId, beatId),
      reviewedAt: typeof obj.reviewedAt === 'string' ? obj.reviewedAt : null,
    });
  }
  return out;
}

function toActiveFixRoundDTO(row: RawFixRoundRow): ActiveFixRoundDTO | null {
  if (row.status !== 'open') return null;
  const steps = parseFixRoundSteps(row.steps_json);
  if (steps.length === 0) return null;
  const currentIndex = Number(row.current_index);
  const currentStep = steps[currentIndex];
  if (!currentStep) return null;
  return {
    roundId: row.id,
    sourceAttemptId: row.source_attempt_id,
    sourceKind: row.source_kind,
    currentIndex,
    totalSteps: steps.length,
    currentStep,
    steps,
  };
}

function toAttemptFixRoundStateDTO(row: RawFixRoundRow): AttemptFixRoundStateDTO {
  const steps = parseFixRoundSteps(row.steps_json);
  const currentIndex = Number(row.current_index);
  return {
    roundId: row.id,
    status: row.status,
    currentIndex,
    totalSteps: steps.length,
    currentStep: row.status === 'open' ? (steps[currentIndex] ?? null) : null,
    steps,
  };
}

function buildResultsHref(attemptId: string): string {
  return `/attempts/${encodeURIComponent(attemptId)}/results`;
}

async function resolveSameExamActiveReleaseId(
  db: DbQueryable,
  pinnedContentReleaseId: string | null
): Promise<string | null> {
  if (!pinnedContentReleaseId) {
    const active = await activeReleaseForExam('ccar-f', db);
    return active?.releaseId ?? null;
  }
  const relRes = await db.query<{ exam_id: string }>(
    `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
    [pinnedContentReleaseId]
  );
  const examId = relRes.rows[0]?.exam_id ?? null;
  const active = examId ? await activeReleaseForExam(examId, db) : null;
  return active?.releaseId ?? pinnedContentReleaseId;
}

async function enrichItemsWithCatalogMetadata(
  db: DbQueryable,
  pinnedContentReleaseId: string,
  items: ReadonlyArray<{
    itemPosition: number;
    isCorrect: boolean;
    teachingSteps?: ReadonlyArray<ResultsTeachingStepDTO>;
  }>,
  targetReleaseIdOverride?: string | null
): Promise<
  Array<{
    itemPosition: number;
    isCorrect: boolean;
    teachingSteps?: ResultsTeachingStepDTO[];
  }>
> {
  const needsEnrichment = items.some(
    (item) =>
      !item.isCorrect &&
      (item.teachingSteps ?? []).some(
        (step) =>
          typeof step.domainWeightPercent !== 'number' ||
          typeof step.lessonDisplayOrder !== 'number'
      )
  );
  if (!needsEnrichment) {
    return items.map((item) => ({
      itemPosition: item.itemPosition,
      isCorrect: item.isCorrect,
      teachingSteps: item.teachingSteps ? [...item.teachingSteps] : undefined,
    }));
  }

  const targetReleaseId =
    targetReleaseIdOverride ??
    (await resolveSameExamActiveReleaseId(db, pinnedContentReleaseId)) ??
    pinnedContentReleaseId;
  const catalog = await loadReleaseLessonTeachingCatalog(db, targetReleaseId);

  return items.map((item) => {
    if (item.isCorrect || !item.teachingSteps || item.teachingSteps.length === 0) {
      return {
        itemPosition: item.itemPosition,
        isCorrect: item.isCorrect,
        teachingSteps: item.teachingSteps ? [...item.teachingSteps] : undefined,
      };
    }

    return {
      itemPosition: item.itemPosition,
      isCorrect: item.isCorrect,
      teachingSteps: item.teachingSteps.map((step) => {
        const entry = catalog.get(step.lessonId);
        if (!entry) return step;
        return {
          ...step,
          ...(typeof step.domainWeightPercent === 'number'
            ? {}
            : typeof entry.domainWeightPercent === 'number'
              ? { domainWeightPercent: entry.domainWeightPercent }
              : {}),
          ...(typeof step.lessonDisplayOrder === 'number'
            ? {}
            : typeof entry.displayOrder === 'number'
              ? { lessonDisplayOrder: entry.displayOrder }
              : {}),
        };
      }),
    };
  });
}

/**
 * Stops any open Fix Round for `learnerId` inside the caller's locked transaction.
 */
export async function closeOpenFixRoundsForLearnerInTx(
  client: PoolClient,
  learnerId: string,
  now: Date
): Promise<number> {
  const res = await client.query(
    `UPDATE fix_rounds
        SET status = 'stopped',
            stopped_at = $2,
            updated_at = $2
      WHERE learner_id = $1
        AND status = 'open'`,
    [learnerId, now]
  );
  return res.rowCount ?? 0;
}

export type StartFixRoundOutcome =
  | {
      ok: true;
      roundId: string;
      firstHref: string;
      round: AttemptFixRoundStateDTO;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409;
      error: string;
      message: string;
    };

export async function startFixRoundForAttempt(
  pool: Pool,
  params: { learnerId: string; attemptId: string }
): Promise<StartFixRoundOutcome> {
  const resultsOutcome = await getAttemptResultsForLearner(
    params.learnerId,
    params.attemptId,
    pool
  );
  if (!resultsOutcome.ok) {
    return {
      ok: false,
      status: resultsOutcome.status,
      error: resultsOutcome.error,
      message: resultsOutcome.message,
    };
  }

  const results = resultsOutcome.results;
  if (results.isPractice) {
    return {
      ok: false,
      status: 400,
      error: 'PRACTICE_ATTEMPT',
      message: 'Fix rounds are not available for practice retakes.',
    };
  }

  let maxSteps: number;
  if (results.formKind === 'mock_exam') {
    const mockMeta = await getMockResultMetadataForAttempt(
      pool,
      params.learnerId,
      results.attemptId,
      results.pinnedContentReleaseId,
      results.formId
    );
    if (
      !mockMeta ||
      !mockMeta.isFirstAttempt ||
      mockMeta.isPractice ||
      mockMeta.reviewSuggestionsRaised.length === 0
    ) {
      return {
        ok: false,
        status: 400,
        error: 'NOT_ELIGIBLE',
        message: 'This mock exam result does not have a fix round available.',
      };
    }
    maxSteps = Math.min(8, mockMeta.reviewSuggestionsRaised.length);
  } else {
    if (!(results.accuracyPct < 80 && results.missedCount >= 2)) {
      return {
        ok: false,
        status: 400,
        error: 'NOT_ELIGIBLE',
        message: 'This topic test result does not qualify for a fix round.',
      };
    }
    maxSteps = 3;
  }

  const enrichedItems = await enrichItemsWithCatalogMetadata(
    pool,
    results.pinnedContentReleaseId,
    results.items
  );
  const selected = selectFixRoundSteps({ items: enrichedItems, maxSteps });

  if (selected.steps.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'NO_FIX_STEPS',
      message: 'No review steps are linked to the missed questions.',
    };
  }

  const initialSteps: FixRoundStepDTO[] = selected.steps.map((step) => ({
    lessonId: step.lessonId,
    beatId: step.beatId,
    stepTitle: step.stepTitle,
    lessonTitle: step.lessonTitle,
    href: step.href,
    reviewedAt: null,
  }));

  return withPoolTransaction(pool, async (client) => {
    await lockLearnerRow(client, params.learnerId);
    const now = await resolveAuthoritativeTxNow(client);

    const existingRes = await client.query<RawFixRoundRow>(
      `SELECT id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index
         FROM fix_rounds
        WHERE learner_id = $1
          AND source_attempt_id = $2
          AND status = 'open'
        LIMIT 1`,
      [params.learnerId, results.attemptId]
    );

    const existing = existingRes.rows[0];
    if (existing) {
      const round = toAttemptFixRoundStateDTO(existing);
      return {
        ok: true,
        roundId: round.roundId,
        firstHref: round.currentStep?.href ?? round.steps[0]?.href ?? buildResultsHref(results.attemptId),
        round,
      };
    }

    await closeOpenFixRoundsForLearnerInTx(client, params.learnerId, now);

    const roundId = `frnd_${crypto.randomUUID().replace(/-/g, '')}`;
    const insertRes = await client.query<RawFixRoundRow>(
      `INSERT INTO fix_rounds (
         id,
         learner_id,
         source_attempt_id,
         source_kind,
         status,
         steps_json,
         current_index,
         created_at,
         updated_at
       )
       VALUES ($1, $2, $3, $4, 'open', $5::jsonb, 0, $6, $6)
       RETURNING id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index`,
      [
        roundId,
        params.learnerId,
        results.attemptId,
        results.formKind,
        JSON.stringify(initialSteps),
        now,
      ]
    );

    const round = toAttemptFixRoundStateDTO(insertRes.rows[0]);
    return {
      ok: true,
      roundId: round.roundId,
      firstHref: initialSteps[0].href,
      round,
    };
  });
}

export type AdvanceFixRoundOutcome =
  | {
      ok: true;
      advanced: boolean;
      completed: boolean;
      nextHref: string;
      nextStep: FixRoundStepDTO | null;
      fixRound: ActiveFixRoundDTO | null;
    }
  | {
      ok: false;
      status: 404 | 409;
      error: 'ROUND_NOT_FOUND' | 'ROUND_STOPPED' | 'STEP_MISMATCH';
      message: string;
    };

export async function advanceFixRoundStep(
  pool: Pool,
  params: { learnerId: string; roundId: string; expectedStepIndex: number }
): Promise<AdvanceFixRoundOutcome> {
  return withPoolTransaction(pool, async (client) => {
    const rowRes = await client.query<RawFixRoundRow>(
      `SELECT id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index
         FROM fix_rounds
        WHERE id = $1
          AND learner_id = $2
        FOR UPDATE`,
      [params.roundId, params.learnerId]
    );

    const row = rowRes.rows[0];
    if (!row) {
      return {
        ok: false,
        status: 404,
        error: 'ROUND_NOT_FOUND',
        message: 'Fix round not found.',
      };
    }

    const now = await resolveAuthoritativeTxNow(client);
    const resultsHref = buildResultsHref(row.source_attempt_id);

    if (row.status === 'stopped') {
      return {
        ok: false,
        status: 409,
        error: 'ROUND_STOPPED',
        message: 'This review round was stopped.',
      };
    }

    if (row.status === 'completed') {
      return {
        ok: true,
        advanced: false,
        completed: true,
        nextHref: resultsHref,
        nextStep: null,
        fixRound: null,
      };
    }

    const steps = parseFixRoundSteps(row.steps_json);
    const currentIndex = Number(row.current_index);

    if (params.expectedStepIndex < currentIndex) {
      const currentStep = steps[currentIndex] ?? null;
      return {
        ok: true,
        advanced: false,
        completed: false,
        nextHref: currentStep?.href ?? resultsHref,
        nextStep: currentStep,
        fixRound: toActiveFixRoundDTO(row),
      };
    }

    if (params.expectedStepIndex > currentIndex) {
      return {
        ok: false,
        status: 409,
        error: 'STEP_MISMATCH',
        message: 'This review round moved to a different step.',
      };
    }

    if (steps[currentIndex]) {
      steps[currentIndex] = {
        ...steps[currentIndex],
        reviewedAt: now.toISOString(),
      };
    }

    const nextIndex = currentIndex + 1;
    if (nextIndex >= steps.length) {
      await client.query(
        `UPDATE fix_rounds
            SET steps_json = $2::jsonb,
                status = 'completed',
                completed_at = $3,
                updated_at = $3
          WHERE id = $1
            AND learner_id = $4`,
        [row.id, JSON.stringify(steps), now, params.learnerId]
      );
      return {
        ok: true,
        advanced: true,
        completed: true,
        nextHref: resultsHref,
        nextStep: null,
        fixRound: null,
      };
    }

    const updateRes = await client.query<RawFixRoundRow>(
      `UPDATE fix_rounds
          SET steps_json = $2::jsonb,
              current_index = $3,
              updated_at = $4
        WHERE id = $1
          AND learner_id = $5
        RETURNING id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index`,
      [row.id, JSON.stringify(steps), nextIndex, now, params.learnerId]
    );

    const updatedRow = updateRes.rows[0];
    const nextStep = steps[nextIndex];
    return {
      ok: true,
      advanced: true,
      completed: false,
      nextHref: nextStep.href,
      nextStep,
      fixRound: toActiveFixRoundDTO(updatedRow),
    };
  });
}

export type StopFixRoundOutcome =
  | { ok: true; stopped: true }
  | {
      ok: false;
      status: 404;
      error: 'ROUND_NOT_FOUND';
      message: string;
    };

export async function stopFixRound(
  pool: Pool,
  params: { learnerId: string; roundId: string }
): Promise<StopFixRoundOutcome> {
  return withPoolTransaction(pool, async (client) => {
    const checkRes = await client.query<{ id: string }>(
      `SELECT id
         FROM fix_rounds
        WHERE id = $1
          AND learner_id = $2
        FOR UPDATE`,
      [params.roundId, params.learnerId]
    );
    if (checkRes.rows.length === 0) {
      return {
        ok: false,
        status: 404,
        error: 'ROUND_NOT_FOUND',
        message: 'Fix round not found.',
      };
    }

    const now = await resolveAuthoritativeTxNow(client);
    await client.query(
      `UPDATE fix_rounds
          SET status = 'stopped',
              stopped_at = $3,
              updated_at = $3
        WHERE id = $1
          AND learner_id = $2
          AND status = 'open'`,
      [params.roundId, params.learnerId, now]
    );
    return { ok: true, stopped: true };
  });
}

export async function getActiveFixRoundForLearner(
  db: DbQueryable,
  learnerId: string
): Promise<ActiveFixRoundDTO | null> {
  const res = await db.query<RawFixRoundRow>(
    `SELECT id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index
       FROM fix_rounds
      WHERE learner_id = $1
        AND status = 'open'
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [learnerId]
  );
  const row = res.rows[0];
  if (!row) return null;
  return toActiveFixRoundDTO(row);
}

export async function getLatestFixRoundForAttempt(
  db: DbQueryable,
  learnerId: string,
  attemptId: string
): Promise<AttemptFixRoundStateDTO | null> {
  const res = await db.query<RawFixRoundRow>(
    `SELECT id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index
       FROM fix_rounds
      WHERE learner_id = $1
        AND source_attempt_id = $2
      ORDER BY
        created_at DESC,
        updated_at DESC,
        CASE status WHEN 'open' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END ASC,
        id DESC
      LIMIT 1`,
    [learnerId, attemptId]
  );
  const row = res.rows[0];
  if (!row) return null;
  return toAttemptFixRoundStateDTO(row);
}

export async function getSuggestedNextMockForLearner(
  db: DbQueryable,
  learnerId: string,
  fallbackReleaseId: string | null,
  options?: { targetReleaseId?: string | null; isCourseOpen?: boolean }
): Promise<SuggestedNextMockDTO> {
  if (options?.isCourseOpen === false) {
    return { kind: 'course', label: 'Back to course', href: '/course' };
  }

  const releaseId =
    options?.targetReleaseId ??
    (await resolveSameExamActiveReleaseId(db, fallbackReleaseId));

  if (!releaseId) {
    return { kind: 'course', label: 'Back to course', href: '/course' };
  }

  const queryForms = () =>
    db.query<{
      form_id: string;
      stable_form_id: string;
      display_order: number;
      scenarios_json: unknown;
    }>(
      `SELECT
         af.form_id,
         af.stable_form_id,
         af.display_order,
         COALESCE(sc_agg.scenarios_json, '[]'::json) AS scenarios_json
         FROM assessment_forms af
         LEFT JOIN (
           SELECT
             form_id,
             json_agg(
               json_build_object(
                 'scenarioId', scenario_id,
                 'archetype', archetype,
                 'displayOrder', display_order
               )
               ORDER BY display_order ASC, scenario_id ASC
             ) AS scenarios_json
           FROM scenarios
          WHERE content_release_id = $1
          GROUP BY form_id
         ) sc_agg ON sc_agg.form_id = af.form_id
        WHERE af.content_release_id = $1
          AND af.form_kind = 'mock_exam'
          AND EXISTS (
            SELECT 1
              FROM form_items fi
             WHERE fi.content_release_id = af.content_release_id
               AND fi.form_id = af.form_id
          )
        ORDER BY af.display_order ASC, af.form_id ASC`,
      [releaseId]
    );

  const queryTaken = () =>
    db.query<{
      stable_form_id: string;
      attempt_kind: string;
      scenario_breakdown_json: unknown;
    }>(
      `SELECT stable_form_id, attempt_kind, scenario_breakdown_json
         FROM mock_results
        WHERE learner_id = $1`,
      [learnerId]
    );

  const [formsRes, takenRes] = isPoolInstance(db)
    ? await Promise.all([queryForms(), queryTaken()])
    : [await queryForms(), await queryTaken()];

  const takenStableIds = new Set(
    takenRes.rows
      .filter((r) => r.attempt_kind === 'first_attempt')
      .map((r) => r.stable_form_id)
  );
  const practicedArchetypes: string[] = [];
  for (const row of takenRes.rows) {
    if (!Array.isArray(row.scenario_breakdown_json)) continue;
    for (const entry of row.scenario_breakdown_json) {
      if (entry && typeof entry === 'object') {
        const arch = (entry as Record<string, unknown>).archetype;
        if (typeof arch === 'string') {
          practicedArchetypes.push(arch);
        }
      }
    }
  }

  const analysis = analyzeMockExamScenarios({
    mocks: formsRes.rows.map((row) => {
      const scenarios: MockExamScenarioSummaryDTO[] = Array.isArray(row.scenarios_json)
        ? row.scenarios_json
            .filter(
              (entry): entry is Record<string, unknown> =>
                Boolean(entry) && typeof entry === 'object'
            )
            .map((entry) => ({
              scenarioId: String(entry.scenarioId ?? ''),
              archetype: String(entry.archetype ?? ''),
              displayOrder: Number(entry.displayOrder ?? 0),
            }))
            .filter((s) => s.scenarioId && s.archetype)
        : [];
      return {
        formId: row.form_id,
        stableFormId: row.stable_form_id,
        displayOrder: Number(row.display_order),
        isSubmitted: takenStableIds.has(row.stable_form_id),
        scenarios,
      };
    }),
    practicedScenarioArchetypes: practicedArchetypes,
    hasSubmittedAnyMock: takenRes.rows.length > 0,
  });

  const nextMock = analysis.suggestedMock;
  if (!nextMock) {
    return { kind: 'course', label: 'Back to course', href: '/course' };
  }

  return {
    kind: 'mock_exam',
    label: `Open mock exam ${nextMock.displayOrder}`,
    href: `/mocks/${encodeURIComponent(nextMock.formId)}`,
  };
}

export async function buildMockFixRoundSummaryForAttempt(
  db: DbQueryable,
  params: {
    learnerId: string;
    results: AttemptResultsDTO;
    mockMeta: MockResultMetadataDTO | null;
    targetReleaseId?: string | null;
    isCourseOpen?: boolean;
  }
): Promise<MockFixRoundSummaryDTO | null> {
  const { learnerId, results, mockMeta } = params;
  if (
    !mockMeta ||
    !mockMeta.isFirstAttempt ||
    mockMeta.isPractice ||
    mockMeta.reviewSuggestionsRaised.length === 0
  ) {
    return null;
  }

  const isCourseOpen = params.isCourseOpen ?? results.isCourseOpen !== false;
  if (!isCourseOpen) {
    const round = await getLatestFixRoundForAttempt(db, learnerId, results.attemptId);
    return {
      steps: [],
      coveredMistakeCount: 0,
      totalMistakeCount: results.missedCount,
      round:
        round?.status === 'completed'
          ? { ...round, currentStep: null, steps: [] }
          : null,
      suggestedNextAction: {
        kind: 'course',
        label: 'Back to course',
        href: '/course',
      },
    };
  }

  const enrichedItems = await enrichItemsWithCatalogMetadata(
    db,
    results.pinnedContentReleaseId,
    results.items,
    params.targetReleaseId
  );
  const selected = selectFixRoundSteps({
    items: enrichedItems,
    maxSteps: Math.min(8, mockMeta.reviewSuggestionsRaised.length),
  });

  const [round, suggestedNextAction] = isPoolInstance(db)
    ? await Promise.all([
        getLatestFixRoundForAttempt(db, learnerId, results.attemptId),
        getSuggestedNextMockForLearner(db, learnerId, results.pinnedContentReleaseId, {
          targetReleaseId: params.targetReleaseId,
          isCourseOpen: true,
        }),
      ])
    : [
        await getLatestFixRoundForAttempt(db, learnerId, results.attemptId),
        await getSuggestedNextMockForLearner(db, learnerId, results.pinnedContentReleaseId, {
          targetReleaseId: params.targetReleaseId,
          isCourseOpen: true,
        }),
      ];

  return {
    steps: selected.steps,
    coveredMistakeCount: selected.coveredMistakeCount,
    totalMistakeCount: selected.totalMistakeCount,
    round,
    suggestedNextAction,
  };
}

export async function buildTopicTestFixRoundSummaryForAttempt(
  db: DbQueryable,
  params: {
    learnerId: string;
    results: AttemptResultsDTO;
    targetReleaseId?: string | null;
    isCourseOpen?: boolean;
  }
): Promise<TopicTestFixRoundSummaryDTO> {
  const { learnerId, results } = params;
  const isCourseOpen = params.isCourseOpen ?? results.isCourseOpen !== false;
  if (!isCourseOpen) {
    const round = await getLatestFixRoundForAttempt(db, learnerId, results.attemptId);
    return {
      eligible: false,
      steps: [],
      round:
        round?.status === 'completed'
          ? { ...round, currentStep: null, steps: [] }
          : null,
    };
  }

  const eligible = !results.isPractice && results.accuracyPct < 80 && results.missedCount >= 2;
  if (!eligible) {
    return { eligible: false, steps: [], round: null };
  }

  const enrichedItems = await enrichItemsWithCatalogMetadata(
    db,
    results.pinnedContentReleaseId,
    results.items,
    params.targetReleaseId
  );
  const selected = selectFixRoundSteps({
    items: enrichedItems,
    maxSteps: 3,
  });

  if (selected.steps.length === 0) {
    return { eligible: false, steps: [], round: null };
  }

  const round = await getLatestFixRoundForAttempt(db, learnerId, results.attemptId);
  return {
    eligible: true,
    steps: selected.steps,
    round,
  };
}
