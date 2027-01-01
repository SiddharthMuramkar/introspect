import crypto from 'node:crypto';
import { sanitizeForA2uiDataModel } from '@/lib/a2ui/client-surface-utils';
import { redactSecretsDeep } from '@/lib/a2ui/redaction';
import { compileDebriefSummarySurface } from '@/lib/a2ui/server-compiler';
import {
  listProductionSurfaces,
  upsertProductionSurface,
} from '@/lib/a2ui/surface-store';
import {
  getAttemptResultsForLearner,
  getRememberedAttemptExamLinkContext,
} from '@/lib/assessments/grading';
import {
  isDisplayLetter,
  normalizePickCount,
  sortDisplayLetters,
} from '@/lib/assessments/multi-response';
import { deduplicateMissedTeachingSteps } from '@/lib/assessments/teaching-steps';
import type {
  ActiveAssessmentAttemptSummary,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import { listRegisteredExamContracts } from '@/lib/content/exam-contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import {
  getActiveReleasePair,
  getReleaseLessonsSummary,
  getReleaseOutOfScopeRules,
  type ActiveReleasePairDTO,
  type DbQueryable,
  type ReleaseLessonSummaryRow,
} from '@/lib/content/projections';
import type {
  CitationRecord,
  PersistedSurfaceDTO,
  StoredMessageStatus,
  TurnSummaryDTO,
} from '@/lib/contracts';
import { getDbPool, withTransaction } from '@/lib/db/pool';
import { ensureOverdueAttemptsFinalized } from '@/lib/db/learner-lock';
import {
  buildMessageStatusMaps,
  getRunningTurnForSession,
  getSessionUnfinishedTurns,
  getTutorSessionForLearner,
  listTutorSessionCitations,
  listTutorSessionMessages,
  mapRawTutorSessionRow,
  type RawTutorSessionRow,
  type StoredMessageRow,
  type TutorSessionRow,
} from '@/lib/db/tutor-sessions';
import type { OutOfScopeRuleSummary } from '@/lib/lesson/session-service';
import {
  attemptResultsHref,
  lessonHref,
} from '@/lib/course/exam-urls';
import {
  UNAVAILABLE_EXAM_SKILL_LABEL,
  formatLearnerTitle,
  isArchitectFoundationsExam,
  isRawSlugId,
} from '@/lib/course/learner-copy';
import { formatAccuracyPct } from '@/lib/mastery/types';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import { getServerClock } from '@/lib/testing/adapters';
import {
  buildDebriefMockSummary,
  cleanNonAfSkillText,
  computeTopRecurringGapCluster,
  resolveNonAfTaskStatementMetadata,
  type PinnedTaskStatementMeta,
} from './mock-triage';
import { resolveDebriefQuestion } from './question-numbers';
import {
  ensureDebriefSessionPreloaded,
  selectDebriefItemsForAttempt,
} from './preload';
import {
  DEBRIEF_SERVER_BUILT_NOTICE,
  DEBRIEF_SUMMARY_SURFACE_ID,
  DEBRIEF_UNGRADED_DRILLS_NOTE,
  MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
  type DebriefFocusedScenarioDTO,
  type DebriefPreloadedItemDTO,
  type DebriefRecommendedLessonDTO,
  type DebriefRecommendedStepDTO,
  type DebriefSessionApiResponse,
  type DebriefSessionMetaDTO,
  type DebriefSummaryDTO,
  type DebriefSummaryItemChipDTO,
  type LoadedDebriefSessionContext,
} from './types';

function makeStemPreview(stemMarkdown: string, maxLen = 110): string {
  const plain = stemMarkdown
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Read-only lookup for an existing 1-to-1 Debrief session for (learnerId, attemptId).
 * Never creates a session ($0). Used by Results & Topic Detail to display "Resume Debrief".
 */
export async function findDebriefSessionForLearnerAndAttempt(
  learnerId: string,
  attemptId: string
): Promise<TutorSessionRow | null> {
  const cleanAttemptId = attemptId.trim();
  if (!cleanAttemptId) return null;
  const pool = await getDbPool();
  const res = await pool.query<RawTutorSessionRow>(
    `SELECT id, learner_id, session_kind, lesson_id, attempt_id,
            pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
            compaction_summary_json, compaction_version, preloaded_at, preload_version,
            created_at, updated_at
       FROM tutor_sessions
      WHERE learner_id = $1
        AND session_kind = 'debrief'
        AND attempt_id = $2
      LIMIT 1`,
    [learnerId, cleanAttemptId]
  );
  return res.rows.length > 0 ? mapRawTutorSessionRow(res.rows[0]) : null;
}

/**
 * Concurrency-safe 1-to-1 idempotent upsert into `tutor_sessions (session_kind = 'debrief')`
 * protected by `idx_tutor_sessions_one_debrief_per_learner`.
 */
async function createOrGetPinnedDebriefSession(params: {
  learnerId: string;
  attemptId: string;
  pinnedContentReleaseId: string;
  pinnedCorpusNamespace: string;
}): Promise<{ session: TutorSessionRow; isNew: boolean }> {
  const now = getServerClock().now();
  const newId = `dsess_${crypto.randomUUID().replace(/-/g, '')}`;

  return withTransaction(async (client) => {
    const insertRes = await client.query<RawTutorSessionRow>(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id, attempt_id,
         pinned_content_release_id, pinned_corpus_namespace,
         current_beat_index, compaction_version, created_at, updated_at
       )
       VALUES ($1, $2, 'debrief', NULL, $3, $4, $5, 0, 0, $6, $6)
       ON CONFLICT (learner_id, attempt_id) WHERE session_kind = 'debrief'
       DO NOTHING
       RETURNING id, learner_id, session_kind, lesson_id, attempt_id,
                 pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
                 compaction_summary_json, compaction_version, preloaded_at, preload_version,
                 created_at, updated_at`,
      [
        newId,
        params.learnerId,
        params.attemptId,
        params.pinnedContentReleaseId,
        params.pinnedCorpusNamespace,
        now,
      ]
    );

    if (insertRes.rows.length === 1) {
      return {
        session: mapRawTutorSessionRow(insertRes.rows[0]),
        isNew: true,
      };
    }

    const existingRes = await client.query<RawTutorSessionRow>(
      `SELECT id, learner_id, session_kind, lesson_id, attempt_id,
              pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
              compaction_summary_json, compaction_version, preloaded_at, preload_version,
              created_at, updated_at
         FROM tutor_sessions
        WHERE learner_id = $1
          AND session_kind = 'debrief'
          AND attempt_id = $2
        LIMIT 1`,
      [params.learnerId, params.attemptId]
    );

    return {
      session: mapRawTutorSessionRow(existingRes.rows[0]),
      isNew: false,
    };
  });
}

type RawReleaseLessonRow = ReleaseLessonSummaryRow;

async function loadReleaseLessonsForDebrief(
  db: DbQueryable,
  releaseId: string
): Promise<RawReleaseLessonRow[]> {
  return getReleaseLessonsSummary(db, releaseId);
}

async function loadOutOfScopeRulesForRelease(
  releaseId: string,
  dbOverride?: DbQueryable,
  examCode: ExamCode = 'ccar-f'
): Promise<OutOfScopeRuleSummary[]> {
  const db = dbOverride ?? (await getDbPool());
  return getReleaseOutOfScopeRules(db, releaseId, examCode);
}

async function loadPinnedReleaseTaskStatements(
  db: DbQueryable,
  releaseId: string,
  examCode: ExamCode
): Promise<Map<string, PinnedTaskStatementMeta>> {
  const res = await db.query<{
    task_statement_id: string;
    title: string | null;
    learner_label: string | null;
  }>(
    `SELECT
       ts.task_statement_id,
       NULLIF(BTRIM(ts.title), '') AS title,
       NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS learner_label
     FROM task_statements ts
     JOIN content_releases cr
       ON cr.id = ts.content_release_id
     WHERE ts.content_release_id = $1
       AND LOWER(cr.exam_id) = $2`,
    [releaseId, examCode.trim().toLowerCase()]
  );
  const map = new Map<string, PinnedTaskStatementMeta>();
  for (const row of res.rows) {
    map.set(row.task_statement_id, {
      title: row.title,
      learnerLabel: row.learner_label,
    });
  }
  return map;
}

function hydrateAttemptTaskStatementsForDebrief(params: {
  results: AttemptResultsDTO;
  mockMeta: MockResultMetadataDTO | null;
  examCode: ExamCode;
  pinnedTaskStatements: ReadonlyMap<string, PinnedTaskStatementMeta>;
}): { results: AttemptResultsDTO; mockMeta: MockResultMetadataDTO | null } {
  const { results, mockMeta, examCode, pinnedTaskStatements } = params;
  const isAf = isArchitectFoundationsExam(examCode);

  if (isAf) {
    const hydratedBreakdown = results.taskStatementBreakdown.map((row) => {
      if (!isRawSlugId(row.title, [row.taskStatementId])) return row;
      const pinnedTitle = pinnedTaskStatements.get(row.taskStatementId)?.title?.trim();
      return pinnedTitle ? { ...row, title: pinnedTitle } : row;
    });
    const hydratedMockMeta = mockMeta
      ? {
          ...mockMeta,
          reviewSuggestionsRaised: mockMeta.reviewSuggestionsRaised.map((ev) => {
            if (!isRawSlugId(ev.title, [ev.taskStatementId])) return ev;
            const pinnedTitle = pinnedTaskStatements.get(ev.taskStatementId)?.title?.trim();
            return pinnedTitle ? { ...ev, title: pinnedTitle } : ev;
          }),
          reviewSuggestionsCleared: mockMeta.reviewSuggestionsCleared.map((ev) => {
            if (!isRawSlugId(ev.title, [ev.taskStatementId])) return ev;
            const pinnedTitle = pinnedTaskStatements.get(ev.taskStatementId)?.title?.trim();
            return pinnedTitle ? { ...ev, title: pinnedTitle } : ev;
          }),
        }
      : null;
    return {
      results: {
        ...results,
        examId: examCode,
        taskStatementBreakdown: hydratedBreakdown,
        ...(hydratedMockMeta ? { mockMeta: hydratedMockMeta } : {}),
      },
      mockMeta: hydratedMockMeta,
    };
  }

  const rawBreakdownById = new Map(
    results.taskStatementBreakdown.map((row) => [row.taskStatementId, row])
  );
  const hydratedBreakdown = results.taskStatementBreakdown.map((row) => {
    const resolved = resolveNonAfTaskStatementMetadata({
      taskStatementId: row.taskStatementId,
      storedTitle: row.title,
      storedLearnerLabel: row.learnerLabel,
      pinned: pinnedTaskStatements.get(row.taskStatementId) ?? null,
    });
    const { learnerLabel: _dropped, ...rest } = row;
    return {
      ...rest,
      title: resolved.title,
      ...(resolved.learnerLabel ? { learnerLabel: resolved.learnerLabel } : {}),
    };
  });

  const hydratedBreakdownById = new Map(
    hydratedBreakdown.map((row) => [row.taskStatementId, row])
  );

  const hydratedItems = results.items.map((item) => {
    const rawRow = rawBreakdownById.get(item.primaryTaskStatementId);
    const hydratedRow = hydratedBreakdownById.get(item.primaryTaskStatementId);
    const resolved = resolveNonAfTaskStatementMetadata({
      taskStatementId: item.primaryTaskStatementId,
      storedTitle: item.primaryTaskStatementTitle ?? rawRow?.title ?? hydratedRow?.title,
      storedLearnerLabel: rawRow?.learnerLabel ?? hydratedRow?.learnerLabel,
      pinned: pinnedTaskStatements.get(item.primaryTaskStatementId) ?? null,
    });
    return {
      ...item,
      primaryTaskStatementTitle: resolved.title,
    };
  });

  const hydrateReviewEvents = (
    events: MockResultMetadataDTO['reviewSuggestionsRaised']
  ): MockResultMetadataDTO['reviewSuggestionsRaised'] =>
    events.map((ev) => {
      const rawRow = rawBreakdownById.get(ev.taskStatementId);
      const resolved = resolveNonAfTaskStatementMetadata({
        taskStatementId: ev.taskStatementId,
        storedTitle: ev.title || rawRow?.title,
        storedLearnerLabel: ev.learnerLabel ?? rawRow?.learnerLabel,
        pinned: pinnedTaskStatements.get(ev.taskStatementId) ?? null,
      });
      const { learnerLabel: _dropped, ...rest } = ev;
      return {
        ...rest,
        title: resolved.title,
        ...(resolved.learnerLabel ? { learnerLabel: resolved.learnerLabel } : {}),
      };
    });

  const hydratedMockMeta = mockMeta
    ? {
        ...mockMeta,
        reviewSuggestionsRaised: hydrateReviewEvents(mockMeta.reviewSuggestionsRaised),
        reviewSuggestionsCleared: hydrateReviewEvents(mockMeta.reviewSuggestionsCleared),
      }
    : null;

  return {
    results: {
      ...results,
      examId: examCode,
      taskStatementBreakdown: hydratedBreakdown,
      items: hydratedItems,
      ...(hydratedMockMeta ? { mockMeta: hydratedMockMeta } : {}),
    },
    mockMeta: hydratedMockMeta,
  };
}

function formatRecommendedLessonSkillLabel(
  ts: { taskStatementId: string; title: string; learnerLabel?: string | null },
  examCode: ExamCode
): string {
  if (isArchitectFoundationsExam(examCode)) {
    return `Exam objective ${ts.taskStatementId}`;
  }
  return (
    cleanNonAfSkillText(ts.title, ts.taskStatementId) ??
    cleanNonAfSkillText(ts.learnerLabel, ts.taskStatementId) ??
    UNAVAILABLE_EXAM_SKILL_LABEL
  );
}

/**
 * Deterministically recommends published Lessons from the attempt's pinned Content Release
 * targeting weak Topics and below-80% Task Statements (prioritizing the top recurring gap
 * cluster and raised review suggestions on Mock Exams, or enrichment Lessons at 100%).
 */
async function loadRecommendedLessonsForAttempt(
  db: DbQueryable,
  results: AttemptResultsDTO,
  mockMeta: MockResultMetadataDTO | null = null,
  prefetchedReleaseLessons?: RawReleaseLessonRow[],
  openLessonIds?: ReadonlySet<string> | null,
  examCode: ExamCode = 'ccar-f',
  linkOptions?: {
    showExamParam?: boolean;
    sharedLessonIds?: ReadonlySet<string> | null;
  }
): Promise<DebriefRecommendedLessonDTO[]> {
  const topCluster =
    results.formKind === 'mock_exam'
      ? computeTopRecurringGapCluster(results, mockMeta, { examCode })
      : null;

  const prioritizedTopicIds: string[] = [];
  const addTopic = (id: string | null | undefined) => {
    if (id && !prioritizedTopicIds.includes(id)) {
      prioritizedTopicIds.push(id);
    }
  };

  // 1. Mock Exam top recurring gap cluster Topics first
  for (const ts of topCluster?.taskStatements ?? []) {
    addTopic(ts.topicId);
  }
  // 2. Raised Mock Exam review suggestion Topics next
  for (const ev of mockMeta?.reviewSuggestionsRaised ?? []) {
    addTopic(ev.topicId);
  }
  // 3. Below-80% Topics and Task Statements
  const weakTopicIds = results.topicBreakdown
    .filter((t) => t.belowThreshold)
    .sort((a, b) => a.accuracyPct - b.accuracyPct)
    .map((t) => t.topicId);
  for (const id of weakTopicIds) addTopic(id);

  const weakTsRows = results.taskStatementBreakdown
    .filter((ts) => ts.belowThreshold)
    .sort((a, b) => a.accuracyPct - b.accuracyPct);
  for (const ts of weakTsRows) addTopic(ts.topicId);

  addTopic(results.topicId);

  if (prioritizedTopicIds.length === 0) {
    for (const row of results.topicBreakdown) {
      addTopic(row.topicId);
    }
  }

  if (prioritizedTopicIds.length === 0) return [];

  const allReleaseLessons =
    prefetchedReleaseLessons !== undefined
      ? prefetchedReleaseLessons
      : await getReleaseLessonsSummary(db, results.pinnedContentReleaseId);
  const prioritizedTopicSet = new Set(prioritizedTopicIds);
  const isCourseOpen = results.isCourseOpen !== false;
  const matchingLessonRows = allReleaseLessons.filter(
    (row) =>
      prioritizedTopicSet.has(row.topic_id) &&
      (isCourseOpen || Boolean(openLessonIds && openLessonIds.has(row.lesson_id)))
  );

  const topicPriorityRank = new Map<string, number>();
  prioritizedTopicIds.forEach((id, idx) => topicPriorityRank.set(id, idx));

  const orderedRows = [...matchingLessonRows]
    .sort((a, b) => {
      const rankA = topicPriorityRank.get(a.topic_id) ?? 999;
      const rankB = topicPriorityRank.get(b.topic_id) ?? 999;
      if (rankA !== rankB) return rankA - rankB;
      if (a.display_order !== b.display_order) return a.display_order - b.display_order;
      return a.lesson_id.localeCompare(b.lesson_id);
    })
    .slice(0, 8);

  const weakTsByTopic = new Map<string, typeof weakTsRows>();
  for (const ts of weakTsRows) {
    if (!ts.topicId) continue;
    const list = weakTsByTopic.get(ts.topicId) ?? [];
    list.push(ts);
    weakTsByTopic.set(ts.topicId, list);
  }

  const clusterTopicIds = new Set(
    (topCluster?.taskStatements ?? []).map((ts) => ts.topicId).filter(Boolean)
  );
  const topicRowById = new Map(results.topicBreakdown.map((t) => [t.topicId, t]));
  const remembered =
    linkOptions?.showExamParam === undefined &&
    linkOptions?.sharedLessonIds === undefined
      ? getRememberedAttemptExamLinkContext(results.learnerId, results.attemptId)
      : null;
  const showExamParam = linkOptions?.showExamParam ?? remembered?.showExamParam ?? false;
  const sharedLessonIds = linkOptions?.sharedLessonIds ?? remembered?.sharedLessonIds ?? null;

  return orderedRows.map((row) => {
    const weakTs = weakTsByTopic.get(row.topic_id) ?? [];
    const topicRow = topicRowById.get(row.topic_id);
    let reason: string;
    if (clusterTopicIds.has(row.topic_id) && weakTs.length > 0) {
      const tsSummary = weakTs
        .slice(0, 2)
        .map(
          (ts) =>
            `${formatRecommendedLessonSkillLabel(ts, examCode)} (${formatAccuracyPct(ts.accuracyPct)})`
        )
        .join(', ');
      reason = `Top gap cluster review for ${tsSummary}`;
    } else if (weakTs.length > 0) {
      const tsSummary = weakTs
        .slice(0, 2)
        .map(
          (ts) =>
            `${formatRecommendedLessonSkillLabel(ts, examCode)} (${formatAccuracyPct(ts.accuracyPct)})`
        )
        .join(', ');
      reason = `Targeted review for ${tsSummary}`;
    } else if (topicRow && topicRow.belowThreshold) {
      reason = `Targeted review for ${formatLearnerTitle(topicRow.title)} (${formatAccuracyPct(topicRow.accuracyPct)})`;
    } else if (results.missedCount === 0) {
      reason = 'Optional reference lesson';
    } else {
      reason = 'Related lesson (your review stays saved)';
    }

    return {
      lessonId: row.lesson_id,
      topicId: row.topic_id,
      title: formatLearnerTitle(row.title, row.learner_title),
      href: lessonHref(row.lesson_id, {
        exam: examCode,
        showExamParam,
        isSharedLesson: Boolean(sharedLessonIds?.has(row.lesson_id)),
        isCourseOpen,
      }),
      isLab: Boolean(row.is_lab),
      reason,
    };
  });
}

/**
 * Deterministically assembles the server-built `DebriefSummaryDTO` purely from frozen
 * Neon attempt outcomes and pinned Lessons (ZERO LLM involvement).
 */
export function buildDebriefSummaryDTO(
  results: AttemptResultsDTO,
  recommendedLessons: DebriefRecommendedLessonDTO[],
  options?: {
    mockMeta?: MockResultMetadataDTO | null;
    preloadedItems?: DebriefPreloadedItemDTO[];
    examCode?: ExamCode;
    timeLimitMinutes?: number | null;
    pinnedTaskStatements?: ReadonlyMap<string, PinnedTaskStatementMeta>;
  }
): DebriefSummaryDTO {
  const effectiveExamCode: ExamCode = normalizeExamCode(
    options?.examCode ?? results.examId ?? 'ccar-f'
  );
  const isAf = isArchitectFoundationsExam(effectiveExamCode);
  const mockMeta = options?.mockMeta ?? results.mockMeta ?? null;
  const scenarioNumberById = new Map<string, number>();
  if (mockMeta) {
    mockMeta.scenarios.forEach((sc, idx) => {
      scenarioNumberById.set(sc.scenarioId, idx + 1);
    });
  }

  const normalizedTaskStatementBreakdown = isAf
    ? results.taskStatementBreakdown
    : results.taskStatementBreakdown.map((row) => {
        const resolved = resolveNonAfTaskStatementMetadata({
          taskStatementId: row.taskStatementId,
          storedTitle: row.title,
          storedLearnerLabel: row.learnerLabel,
          pinned: options?.pinnedTaskStatements?.get(row.taskStatementId) ?? null,
        });
        const { learnerLabel: _dropped, ...rest } = row;
        return {
          ...rest,
          title: resolved.title,
          ...(resolved.learnerLabel ? { learnerLabel: resolved.learnerLabel } : {}),
        };
      });

  const normalizedTsById = new Map(
    normalizedTaskStatementBreakdown.map((row) => [row.taskStatementId, row])
  );

  const itemChips: DebriefSummaryItemChipDTO[] = results.items.map((item) => {
    const scenarioId = mockMeta?.itemScenarioByPosition[item.itemPosition] ?? null;
    const scenarioNumber = scenarioId ? scenarioNumberById.get(scenarioId) ?? null : null;
    const tsRow = normalizedTsById.get(item.primaryTaskStatementId);
    const chipSkillTitle = !isAf
      ? resolveNonAfTaskStatementMetadata({
          taskStatementId: item.primaryTaskStatementId,
          storedTitle: item.primaryTaskStatementTitle ?? tsRow?.title,
          storedLearnerLabel: tsRow?.learnerLabel,
          pinned: options?.pinnedTaskStatements?.get(item.primaryTaskStatementId) ?? null,
        }).title
      : null;
    return {
      itemPosition: item.itemPosition,
      questionNumber: item.itemPosition + 1,
      itemId: item.itemId,
      primaryTaskStatementId: item.primaryTaskStatementId,
      ...(chipSkillTitle ? { primaryTaskStatementTitle: chipSkillTitle } : {}),
      pickCount: item.pickCount ?? null,
      selectedDisplayLetter: item.selectedDisplayLetter,
      selectedDisplayLetters:
        item.selectedDisplayLetters !== undefined
          ? [...item.selectedDisplayLetters]
          : item.selectedDisplayLetter
            ? [item.selectedDisplayLetter]
            : [],
      correctDisplayLetter: item.correctDisplayLetter,
      correctDisplayLetters:
        item.correctDisplayLetters !== undefined
          ? [...item.correctDisplayLetters]
          : [item.correctDisplayLetter],
      isCorrect: item.isCorrect,
      isUnanswered: item.isUnanswered,
      flagged: item.flagged,
      stemPreview: makeStemPreview(item.stemMarkdown),
      ...(scenarioId ? { scenarioId, scenarioNumber } : {}),
      ...(item.teachingSteps && item.teachingSteps.length > 0
        ? { teachingSteps: item.teachingSteps }
        : {}),
    };
  });

  const recommendedSteps: DebriefRecommendedStepDTO[] = deduplicateMissedTeachingSteps(
    results.items
  ).map(({ step, questionNumbers }) => ({
    lessonId: step.lessonId,
    lessonTitle: step.lessonTitle,
    beatId: step.beatId,
    beatIndex: step.beatIndex,
    stepNumber: step.stepNumber,
    stepTitle: step.stepTitle,
    href: step.href,
    questionNumbers,
  }));

  const isMockExam = results.formKind === 'mock_exam';
  const mockSummary =
    isMockExam && mockMeta
      ? buildDebriefMockSummary({
          results: isAf
            ? results
            : { ...results, taskStatementBreakdown: normalizedTaskStatementBreakdown },
          mockMeta,
          preloadedItemPositions: (options?.preloadedItems ?? []).map((i) => i.itemPosition),
          examCode: effectiveExamCode,
          timeLimitMinutes: options?.timeLimitMinutes,
          pinnedTaskStatements: options?.pinnedTaskStatements,
        })
      : null;

  const isFlatMockExam =
    isMockExam && (!mockSummary || mockSummary.scenarioBreakdown.length === 0);

  return {
    attemptId: results.attemptId,
    examId: effectiveExamCode,
    formId: results.formId,
    formKind: results.formKind,
    formTitle: results.title,
    topicId: results.topicId,
    topicTitle: results.topicTitle,
    pinnedContentReleaseId: results.pinnedContentReleaseId,
    status: results.status,
    isPractice: Boolean(results.isPractice),
    submittedAt: results.submittedAt,
    gradedAt: results.gradedAt,
    overallScore: {
      accuracyPct: results.accuracyPct,
      correctCount: results.correctCount,
      totalItems: results.totalItems,
      missedCount: results.missedCount,
      unansweredCount: results.unansweredCount,
      flaggedCount: results.flaggedCount,
      elapsedSeconds: results.elapsedSeconds,
      isPerfectScore: results.missedCount === 0,
    },
    masteryDelta: results.masteryDelta,
    topicBreakdown: results.topicBreakdown,
    taskStatementBreakdown: normalizedTaskStatementBreakdown,
    itemChips,
    recommendedLessons,
    recommendedSteps,
    resultsUrl: attemptResultsHref(results.attemptId),
    topicUrl: results.topicUrl,
    ungradedDrillsNote: isFlatMockExam
      ? 'Based on the questions and explanations from this attempt, plus official sources. Extra practice here never changes your progress or review suggestions.'
      : isMockExam
        ? MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE
        : DEBRIEF_UNGRADED_DRILLS_NOTE,
    serverBuiltNotice: DEBRIEF_SERVER_BUILT_NOTICE,
    ...(mockSummary ? { mockSummary } : {}),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Re-projects fresh read-only summary fields (especially the plain `formTitle`, `topicTitle`,
 * `masteryDelta`, `topicBreakdown`, `taskStatementBreakdown`, `recommendedLessons`, notices,
 * and `mockSummary`) onto a persisted `stage_debrief_summary` surface when shown, without
 * mutating stored DB rows and while strictly preserving frozen scores and every Tutor-patched
 * allowlisted field (`tutorAnnotation`, `citations`, `hint`, `explanationNote`,
 * `highlightedTopicId`).
 */
export function reprojectDebriefSummarySurface(
  surface: PersistedSurfaceDTO,
  debriefSummary: DebriefSummaryDTO
): PersistedSurfaceDTO {
  if (
    surface.surfaceId !== DEBRIEF_SUMMARY_SURFACE_ID &&
    surface.widgetKind !== 'debrief_summary'
  ) {
    return surface;
  }

  const freshProjection: Record<string, unknown> = {
    ...(debriefSummary.examId ? { examId: debriefSummary.examId } : {}),
    formTitle: debriefSummary.formTitle,
    topicTitle: debriefSummary.topicTitle,
    topicUrl: debriefSummary.topicUrl,
    masteryDelta: structuredClone(debriefSummary.masteryDelta),
    topicBreakdown: structuredClone(debriefSummary.topicBreakdown),
    taskStatementBreakdown: structuredClone(debriefSummary.taskStatementBreakdown),
    recommendedLessons: structuredClone(debriefSummary.recommendedLessons),
    recommendedSteps: structuredClone(debriefSummary.recommendedSteps ?? []),
    ungradedDrillsNote: debriefSummary.ungradedDrillsNote,
    serverBuiltNotice: debriefSummary.serverBuiltNotice,
    ...(debriefSummary.mockSummary
      ? {
          mockSummary: sanitizeForA2uiDataModel(
            structuredClone(debriefSummary.mockSummary)
          ),
        }
      : {}),
  };

  // Scores in the saved chips stay as they are. Backfill `pickCount`, `selectedDisplayLetters`,
  // `correctDisplayLetters`, and hydrated `primaryTaskStatementTitle` (omitting
  // `correctOptionIds`/`selectedOptionIds` so `assertZeroSecretsSerialized` holds) and refresh
  // step links so persisted Debrief sessions carry full metadata and valid current-release links.
  const freshChipByPosition = new Map(
    debriefSummary.itemChips.map((chip) => [chip.itemPosition, chip])
  );
  const withFreshChipFields = (slice: Record<string, unknown>): Record<string, unknown> =>
    Array.isArray(slice.itemChips)
      ? {
          itemChips: slice.itemChips.map((chip: unknown) => {
            if (!isPlainRecord(chip)) return chip;
            const {
              teachingSteps: _stale,
              correctOptionIds: _stripCorrectOptionIds,
              selectedOptionIds: _stripSelectedOptionIds,
              primaryTaskStatementTitle: existingSkillTitle,
              ...rest
            } = chip;
            const fresh = freshChipByPosition.get(Number(chip.itemPosition));
            const steps = fresh?.teachingSteps ?? [];
            const pickCount =
              fresh?.pickCount !== undefined
                ? fresh.pickCount
                : normalizePickCount(chip.pickCount);
            const selectedDisplayLetters =
              fresh?.selectedDisplayLetters !== undefined
                ? [...fresh.selectedDisplayLetters]
                : Array.isArray(chip.selectedDisplayLetters)
                  ? sortDisplayLetters(chip.selectedDisplayLetters.filter(isDisplayLetter))
                  : isDisplayLetter(chip.selectedDisplayLetter)
                    ? [chip.selectedDisplayLetter]
                    : [];
            const correctDisplayLetters =
              fresh?.correctDisplayLetters !== undefined
                ? [...fresh.correctDisplayLetters]
                : Array.isArray(chip.correctDisplayLetters)
                  ? sortDisplayLetters(chip.correctDisplayLetters.filter(isDisplayLetter))
                  : isDisplayLetter(chip.correctDisplayLetter)
                    ? [chip.correctDisplayLetter]
                    : [];
            const nextSkillTitle =
              fresh?.primaryTaskStatementTitle !== undefined
                ? fresh.primaryTaskStatementTitle
                : typeof existingSkillTitle === 'string' &&
                    existingSkillTitle.trim().length > 0
                  ? existingSkillTitle.trim()
                  : null;
            return {
              ...rest,
              ...(nextSkillTitle ? { primaryTaskStatementTitle: nextSkillTitle } : {}),
              pickCount,
              selectedDisplayLetters,
              correctDisplayLetters,
              ...(steps.length > 0 ? { teachingSteps: structuredClone(steps) } : {}),
            };
          }),
        }
      : {};

  const existingState = isPlainRecord(surface.state) ? surface.state : {};
  const nextState: Record<string, unknown> = {
    ...existingState,
    ...freshProjection,
    ...withFreshChipFields(existingState),
  };

  let nextCreateSurfaceMessage = surface.createSurfaceMessage;
  if (isPlainRecord(surface.createSurfaceMessage)) {
    const clonedMsg = structuredClone(surface.createSurfaceMessage);
    const cs = clonedMsg.createSurface;
    if (isPlainRecord(cs)) {
      if (Array.isArray(cs.components)) {
        cs.components = cs.components.map((comp) => {
          if (
            isPlainRecord(comp) &&
            (comp.component === 'DebriefSummary' || comp.id === 'root')
          ) {
            return {
              ...comp,
              title: debriefSummary.formTitle,
            };
          }
          return comp;
        });
      }
      const dataModel = isPlainRecord(cs.dataModel) ? cs.dataModel : {};
      const existingSlice = isPlainRecord(dataModel.debriefSummary)
        ? dataModel.debriefSummary
        : existingState;
      dataModel.debriefSummary = {
        ...existingSlice,
        ...structuredClone(freshProjection),
        ...withFreshChipFields(existingSlice),
      };
      cs.dataModel = dataModel;
    }
    nextCreateSurfaceMessage = clonedMsg;
  }

  return {
    ...surface,
    title: 'Summary',
    state: nextState,
    createSurfaceMessage: nextCreateSurfaceMessage,
  };
}

async function ensureAnchorDebriefSummarySurface(
  sessionId: string,
  debriefSummary: DebriefSummaryDTO,
  existingSurfacesOverride?: PersistedSurfaceDTO[]
): Promise<{ surfaces: PersistedSurfaceDTO[]; created: boolean }> {
  const existingSurfaces =
    existingSurfacesOverride ?? (await listProductionSurfaces(sessionId));
  const alreadyPresent = existingSurfaces.some(
    (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
  );
  if (alreadyPresent) {
    return { surfaces: existingSurfaces, created: false };
  }

  const hasOtherStageTabs = existingSurfaces.some((s) => s.placement === 'stage');
  const compiled = compileDebriefSummarySurface(debriefSummary);
  const hydrated = reprojectDebriefSummarySurface(
    {
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'debrief_summary',
      catalogId: '',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      revision: 1,
      isActiveStageTab: !hasOtherStageTabs,
    },
    debriefSummary
  );
  await upsertProductionSurface({
    sessionId,
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: 'debrief_summary',
    title: compiled.title,
    createSurfaceMessage: hydrated.createSurfaceMessage,
    state: hydrated.state ?? compiled.state,
    activateStageTab: !hasOtherStageTabs,
  });

  const refreshedSurfaces = await listProductionSurfaces(sessionId);
  return { surfaces: refreshedSurfaces, created: true };
}

export type StartOrResumeDebriefResult =
  | { ok: true; context: LoadedDebriefSessionContext }
  | {
      ok: false;
      status: 403 | 404 | 409;
      error:
        | 'attempt_not_found'
        | 'attempt_in_progress'
        | 'attempt_abandoned'
        | 'outcome_not_found'
        | 'session_not_found';
      message: string;
    };

/**
 * Starts or resumes the learner's single 1-to-1 Debrief session for an owned submitted
 * (or expired) attempt:
 * - Strictly rejects unowned, `in_progress` (409), and `abandoned` (403) attempts.
 * - Pins the Debrief session to the attempt's `pinned_content_release_id` and
 *   `pinned_corpus_namespace` so later Content Release switches NEVER mutate it.
 * - Upserts the 100% server-built `DebriefSummary` anchor Stage surface (never LLM-generated).
 * - Deterministically preloads missed items + pinned rationales + official Pinecone sources.
 */
export async function startOrResumeDebriefSession(params: {
  learnerId: string;
  attemptId: string;
  focusItemPosition?: number | null;
  deferPreload?: boolean;
  prefetchedResults?: AttemptResultsDTO;
  skipOverdueCheck?: boolean;
  examCode?: ExamCode;
  activeReleaseId?: string | null;
  activeReleasePair?: ActiveReleasePairDTO | null;
  isCourseOpen?: boolean;
  openLessonIds?: ReadonlySet<string> | null;
  showExamParam?: boolean;
  sharedLessonIds?: ReadonlySet<string> | null;
}): Promise<StartOrResumeDebriefResult> {
  const pool = await getDbPool();

  // 0. Ensure any overdue timed Mock Exam is atomically finalized before reading outcomes
  if (!params.skipOverdueCheck) {
    await ensureOverdueAttemptsFinalized(params.learnerId, pool);
  }

  // 1. Validate learner ownership, attempt status, and load frozen outcomes
  let results: AttemptResultsDTO;
  if (params.prefetchedResults && params.prefetchedResults.attemptId === params.attemptId) {
    results = params.prefetchedResults;
  } else {
    const resultsOutcome = await getAttemptResultsForLearner(
      params.learnerId,
      params.attemptId,
      pool,
      params.activeReleaseId !== undefined ||
        params.isCourseOpen !== undefined ||
        params.openLessonIds !== undefined ||
        params.showExamParam !== undefined ||
        params.sharedLessonIds !== undefined
        ? {
            activeReleaseId: params.activeReleaseId,
            isCourseOpen: params.isCourseOpen,
            openLessonIds: params.openLessonIds,
            showExamParam: params.showExamParam,
            sharedLessonIds: params.sharedLessonIds,
          }
        : undefined
    );
    if (!resultsOutcome.ok) {
      return {
        ok: false,
        status: resultsOutcome.status,
        error: resultsOutcome.error,
        message: resultsOutcome.message,
      };
    }
    results = resultsOutcome.results;
  }

  // 2. Read the attempt's pinned_corpus_namespace
  const attemptNsRes = await pool.query<{
    pinned_content_release_id: string;
    pinned_corpus_namespace: string;
  }>(
    `SELECT pinned_content_release_id, pinned_corpus_namespace
       FROM attempts
      WHERE id = $1 AND learner_id = $2
      LIMIT 1`,
    [results.attemptId, params.learnerId]
  );
  if (attemptNsRes.rows.length === 0) {
    return {
      ok: false,
      status: 404,
      error: 'attempt_not_found',
      message: 'Attempt not found.',
    };
  }
  const { pinned_content_release_id: pinnedReleaseId, pinned_corpus_namespace: pinnedNamespace } =
    attemptNsRes.rows[0];

  // 3. Concurrency-safe 1-to-1 upsert into tutor_sessions (session_kind = 'debrief')
  const { session, isNew } = await createOrGetPinnedDebriefSession({
    learnerId: params.learnerId,
    attemptId: results.attemptId,
    pinnedContentReleaseId: pinnedReleaseId,
    pinnedCorpusNamespace: pinnedNamespace,
  });

  return hydrateDebriefContext({
    session,
    isNew,
    results,
    focusItemPosition: params.focusItemPosition ?? null,
    deferPreload: params.deferPreload,
    examCode: params.examCode,
    activeReleasePairOverride: params.activeReleasePair,
    openLessonIds: params.openLessonIds,
    showExamParam: params.showExamParam,
    sharedLessonIds: params.sharedLessonIds,
  });
}

interface PrefetchedDebriefSessionData {
  messages: StoredMessageRow[];
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  outOfScopeRules: OutOfScopeRuleSummary[];
  activeReleasePair: ActiveReleasePairDTO | null;
  runningTurn: TurnSummaryDTO | null;
  latestIncompleteTurn: TurnSummaryDTO | null;
  unfinishedTurns: TurnSummaryDTO[];
  releaseLessons?: RawReleaseLessonRow[];
}

/**
 * Loads an existing Debrief session strictly owned by `learnerId`.
 * Used by `GET /api/debrief/[sessionId]` and `runProductionTutorTurn`.
 */
export async function loadDebriefSessionById(params: {
  learnerId: string;
  sessionId: string;
  focusItemPosition?: number | null;
  existingSession?: TutorSessionRow;
  activeReleasePair?: ActiveReleasePairDTO | null;
  examCode?: ExamCode;
  isCourseOpen?: boolean;
  openLessonIds?: ReadonlySet<string> | null;
  showExamParam?: boolean;
  sharedLessonIds?: ReadonlySet<string> | null;
  forTutorTurn?: boolean;
  /** The message of this turn. Null on a retry, when it is saved already. */
  learnerText?: string | null;
}): Promise<StartOrResumeDebriefResult> {
  const pool = await getDbPool();
  const hasMatchingExistingSession = Boolean(
    params.existingSession &&
      params.existingSession.id === params.sessionId &&
      params.existingSession.learnerId === params.learnerId
  );

  // Resolve activeReleasePair alongside session lookup when omitted so getAttemptResultsForLearner
  // receives activeReleaseId directly without a second active_release query (preserving the
  // warm-Debrief 10/6 query budget verbatim).
  const [session, resolvedActivePair] = await Promise.all([
    hasMatchingExistingSession
      ? Promise.resolve(params.existingSession!)
      : getTutorSessionForLearner(params.sessionId, params.learnerId),
    params.activeReleasePair !== undefined
      ? Promise.resolve(params.activeReleasePair)
      : getActiveReleasePair(pool, params.examCode ?? 'ccar-f'),
  ]);

  if (!session || session.sessionKind !== 'debrief' || !session.attemptId) {
    return {
      ok: false,
      status: 404,
      error: 'session_not_found',
      message: 'Debrief session not found.',
    };
  }

  const forTutorTurn = Boolean(params.forTutorTurn);
  const resultsOptions = {
    activeReleaseId: resolvedActivePair?.contentReleaseId ?? null,
    ...(params.isCourseOpen !== undefined ? { isCourseOpen: params.isCourseOpen } : {}),
    ...(params.openLessonIds !== undefined ? { openLessonIds: params.openLessonIds } : {}),
    ...(params.showExamParam !== undefined ? { showExamParam: params.showExamParam } : {}),
    ...(params.sharedLessonIds !== undefined ? { sharedLessonIds: params.sharedLessonIds } : {}),
  };

  // Warm path: session is already preloaded, so fan out attempt results + session state
  // reads in ONE parallel round trip instead of chaining them sequentially.
  if (session.preloadedAt) {
    const [
      resultsOutcome,
      messages,
      surfaces,
      citations,
      outOfScopeRules,
      runningTurn,
      unfinishedState,
      releaseLessons,
    ] = await Promise.all([
      getAttemptResultsForLearner(params.learnerId, session.attemptId, pool, resultsOptions),
      listTutorSessionMessages(session.id),
      listProductionSurfaces(session.id),
      listTutorSessionCitations(session.id),
      loadOutOfScopeRulesForRelease(
        session.pinnedContentReleaseId,
        pool,
        params.examCode ?? 'ccar-f'
      ),
      forTutorTurn ? Promise.resolve(null) : getRunningTurnForSession(session.id),
      forTutorTurn
        ? Promise.resolve({ latestIncompleteTurn: null, unfinishedTurns: [] as TurnSummaryDTO[] })
        : getSessionUnfinishedTurns(session.id),
      loadReleaseLessonsForDebrief(pool, session.pinnedContentReleaseId),
    ]);
    const { latestIncompleteTurn, unfinishedTurns } = unfinishedState;

    if (!resultsOutcome.ok) {
      return {
        ok: false,
        status: resultsOutcome.status,
        error: resultsOutcome.error,
        message: resultsOutcome.message,
      };
    }

    return hydrateDebriefContext({
      session,
      isNew: false,
      results: resultsOutcome.results,
      focusItemPosition: params.focusItemPosition ?? null,
      forTutorTurn,
      learnerText: params.learnerText,
      examCode: params.examCode,
      openLessonIds: params.openLessonIds,
      showExamParam: params.showExamParam,
      sharedLessonIds: params.sharedLessonIds,
      activeReleasePairOverride: resolvedActivePair,
      prefetched: {
        messages,
        surfaces,
        citations,
        outOfScopeRules,
        activeReleasePair: resolvedActivePair,
        runningTurn,
        latestIncompleteTurn,
        unfinishedTurns,
        releaseLessons,
      },
    });
  }

  const resultsOutcome = await getAttemptResultsForLearner(
    params.learnerId,
    session.attemptId,
    pool,
    resultsOptions
  );
  if (!resultsOutcome.ok) {
    return {
      ok: false,
      status: resultsOutcome.status,
      error: resultsOutcome.error,
      message: resultsOutcome.message,
    };
  }

  return hydrateDebriefContext({
    session,
    isNew: false,
    results: resultsOutcome.results,
    focusItemPosition: params.focusItemPosition ?? null,
    forTutorTurn,
    learnerText: params.learnerText,
    examCode: params.examCode,
    openLessonIds: params.openLessonIds,
    showExamParam: params.showExamParam,
    sharedLessonIds: params.sharedLessonIds,
    activeReleasePairOverride: resolvedActivePair,
  });
}

function isFocusedSourceRefSatisfied(
  ref: { refType: string; refValue: string },
  citations: ReadonlyArray<CitationRecord>
): boolean {
  const rawVal = ref.refValue.trim();
  if (!rawVal) return true;
  if (ref.refType === 'section_key') {
    return citations.some((c) => c.sectionKey === rawVal);
  }
  const hashIdx = rawVal.indexOf('#');
  const baseSlug = hashIdx >= 0 ? rawVal.slice(0, hashIdx) : rawVal;
  return citations.some((c) => c.docSlug === rawVal || c.docSlug === baseSlug);
}

function resolveFocusForTurn(params: {
  results: AttemptResultsDTO;
  mockMeta: MockResultMetadataDTO | null;
  cardPosition: number | null;
  learnerText: string | null;
  messages: readonly StoredMessageRow[];
  examCode?: ExamCode;
  timeLimitMinutes?: number | null;
}): number | null {
  const { results, mockMeta, messages } = params;
  const preloaded = selectDebriefItemsForAttempt({
    results,
    focusItemPosition: null,
    mockMeta,
    examCode: params.examCode,
    timeLimitMinutes: params.timeLimitMinutes,
  });
  const missed = results.items.filter((i) => !i.isCorrect);
  const missedPositions = [
    ...preloaded.items.filter((i) => !i.isCorrect).map((i) => i.itemPosition),
    ...missed.filter((i) => !i.isUnanswered).map((i) => i.itemPosition),
    ...missed.map((i) => i.itemPosition),
  ];
  return resolveDebriefQuestion({
    learnerText:
      params.learnerText ?? messages.findLast((m) => m.role === 'user')?.messageText ?? '',
    cardPosition: params.cardPosition,
    totalItems: results.totalItems,
    missedPositions,
    messages: messages.map((m) => ({ role: m.role, text: m.messageText })),
  });
}

async function hydrateDebriefContext(params: {
  session: TutorSessionRow;
  isNew: boolean;
  results: AttemptResultsDTO;
  focusItemPosition: number | null;
  forTutorTurn?: boolean;
  learnerText?: string | null;
  deferPreload?: boolean;
  examCode?: ExamCode;
  openLessonIds?: ReadonlySet<string> | null;
  showExamParam?: boolean;
  sharedLessonIds?: ReadonlySet<string> | null;
  activeReleasePairOverride?: ActiveReleasePairDTO | null;
  prefetched?: PrefetchedDebriefSessionData;
}): Promise<{ ok: true; context: LoadedDebriefSessionContext }> {
  const { session, isNew, results, prefetched } = params;
  const forTutorTurn = Boolean(params.forTutorTurn);
  const deferPreload = Boolean(params.deferPreload) && !forTutorTurn;
  const pool = await getDbPool();

  const cardPosition =
    params.focusItemPosition !== null &&
    Number.isInteger(params.focusItemPosition) &&
    params.focusItemPosition >= 0 &&
    params.focusItemPosition < results.totalItems
      ? params.focusItemPosition
      : null;

  const needsActivePairFetch =
    !prefetched && params.activeReleasePairOverride === undefined;
  const needsColdTurnMessages = !prefetched && forTutorTurn;

  let resolvedExamCode: ExamCode | undefined = params.examCode ?? results.examId;
  const resolveEffectiveExamCodeForActivePair = async (): Promise<ExamCode> => {
    if (resolvedExamCode) return resolvedExamCode;
    const relRes = await pool.query<{ exam_id: string }>(
      `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
      [session.pinnedContentReleaseId]
    );
    const rawExamId = relRes.rows[0]?.exam_id?.trim();
    resolvedExamCode = rawExamId ? normalizeExamCode(rawExamId) : 'ccar-f';
    return resolvedExamCode;
  };

  const [mockMeta, mockFormRow, prefetchedActivePair, coldTurnMessages] = await Promise.all([
    results.formKind === 'mock_exam'
      ? getMockResultMetadataForAttempt(
          pool,
          session.learnerId,
          results.attemptId,
          results.pinnedContentReleaseId,
          results.formId
        )
      : Promise.resolve(null),
    results.formKind === 'mock_exam'
      ? pool
          .query<{ time_limit_seconds: number | null; exam_id: string }>(
            `SELECT af.time_limit_seconds, cr.exam_id
               FROM assessment_forms af
               JOIN content_releases cr
                 ON cr.id = af.content_release_id
              WHERE af.content_release_id = $1
                AND af.form_id = $2
              LIMIT 1`,
            [results.pinnedContentReleaseId, results.formId]
          )
          .then((res) => res.rows[0] ?? null)
      : Promise.resolve(null),
    needsActivePairFetch
      ? resolveEffectiveExamCodeForActivePair().then((examCode) =>
          getActiveReleasePair(pool, examCode)
        )
      : Promise.resolve(
          prefetched
            ? prefetched.activeReleasePair
            : (params.activeReleasePairOverride ?? null)
        ),
    needsColdTurnMessages
      ? listTutorSessionMessages(session.id)
      : Promise.resolve<StoredMessageRow[] | null>(null),
  ]);

  if (!resolvedExamCode && mockFormRow?.exam_id?.trim()) {
    resolvedExamCode = normalizeExamCode(mockFormRow.exam_id);
  }
  const effectiveExamCode: ExamCode = resolvedExamCode ?? 'ccar-f';
  const isAf = isArchitectFoundationsExam(effectiveExamCode);

  const needsAfTaskStatementRepair =
    isAf &&
    (results.taskStatementBreakdown.some((row) =>
      isRawSlugId(row.title, [row.taskStatementId])
    ) ||
      (mockMeta?.reviewSuggestionsRaised.some((ev) =>
        isRawSlugId(ev.title, [ev.taskStatementId])
      ) ??
        false) ||
      (mockMeta?.reviewSuggestionsCleared.some((ev) =>
        isRawSlugId(ev.title, [ev.taskStatementId])
      ) ??
        false));

  const needsWrongExamActivePairRefresh =
    Boolean(prefetched) &&
    params.activeReleasePairOverride === undefined &&
    effectiveExamCode !== (params.examCode ?? 'ccar-f');

  const [pinnedTaskStatements, refreshedActivePair] = await Promise.all([
    !isAf || needsAfTaskStatementRepair
      ? loadPinnedReleaseTaskStatements(
          pool,
          results.pinnedContentReleaseId,
          effectiveExamCode
        )
      : Promise.resolve<Map<string, PinnedTaskStatementMeta> | null>(null),
    needsWrongExamActivePairRefresh
      ? getActiveReleasePair(pool, effectiveExamCode)
      : Promise.resolve(prefetchedActivePair),
  ]);

  const activeReleasePair = refreshedActivePair;

  const baseEnrichedResults: AttemptResultsDTO = mockMeta
    ? { ...results, examId: effectiveExamCode, mockMeta }
    : { ...results, examId: effectiveExamCode };

  const hydratedAttempt = pinnedTaskStatements
    ? hydrateAttemptTaskStatementsForDebrief({
        results: baseEnrichedResults,
        mockMeta,
        examCode: effectiveExamCode,
        pinnedTaskStatements,
      })
    : { results: baseEnrichedResults, mockMeta };

  const enrichedResults = hydratedAttempt.results;
  const hydratedMockMeta = hydratedAttempt.mockMeta;

  const formTimeLimitMinutes =
    typeof mockFormRow?.time_limit_seconds === 'number' &&
    Number.isFinite(mockFormRow.time_limit_seconds) &&
    mockFormRow.time_limit_seconds > 0
      ? Math.round(mockFormRow.time_limit_seconds / 60)
      : null;
  const contractTimeLimitMinutes =
    listRegisteredExamContracts().find((c) => c.examCode === effectiveExamCode)?.mockShape
      .timeLimitMinutes ?? null;
  const effectiveTimeLimitMinutes =
    results.formKind === 'mock_exam'
      ? (formTimeLimitMinutes ?? contractTimeLimitMinutes)
      : null;

  // In a Tutor turn the question is the one the message means, and the card only the fallback.
  const normalizedFocus = forTutorTurn
    ? resolveFocusForTurn({
        results: enrichedResults,
        mockMeta: hydratedMockMeta,
        cardPosition,
        learnerText: params.learnerText ?? null,
        messages: prefetched?.messages ?? coldTurnMessages ?? [],
        examCode: effectiveExamCode,
        timeLimitMinutes: effectiveTimeLimitMinutes,
      })
    : cardPosition;

  // Select missed / flagged / focused items via formKind strategy (bounded cluster on Mock Exams!)
  const { items: preloadedItems, triageSummaryLines, focusedItem } =
    selectDebriefItemsForAttempt({
      results: enrichedResults,
      focusItemPosition: normalizedFocus,
      mockMeta: hydratedMockMeta,
      timeLimitMinutes: effectiveTimeLimitMinutes,
      examCode: effectiveExamCode,
    });

  let focusedScenario: DebriefFocusedScenarioDTO | null = null;
  if (focusedItem && hydratedMockMeta && hydratedMockMeta.scenarios.length > 0) {
    const scId =
      focusedItem.scenarioId ??
      hydratedMockMeta.itemScenarioByPosition[focusedItem.itemPosition] ??
      null;
    if (scId) {
      const scIdx = hydratedMockMeta.scenarios.findIndex((s) => s.scenarioId === scId);
      if (scIdx >= 0) {
        focusedScenario = {
          ...hydratedMockMeta.scenarios[scIdx],
          scenarioNumber: scIdx + 1,
        };
      }
    }
  }

  const canReuseReleaseLessons =
    prefetched?.releaseLessons !== undefined &&
    enrichedResults.pinnedContentReleaseId === session.pinnedContentReleaseId;

  const recommendedLessons = await loadRecommendedLessonsForAttempt(
    pool,
    enrichedResults,
    hydratedMockMeta,
    canReuseReleaseLessons ? prefetched.releaseLessons : undefined,
    params.openLessonIds,
    effectiveExamCode,
    {
      showExamParam: params.showExamParam,
      sharedLessonIds: params.sharedLessonIds,
    }
  );

  const debriefSummary = buildDebriefSummaryDTO(enrichedResults, recommendedLessons, {
    mockMeta: hydratedMockMeta,
    preloadedItems,
    examCode: effectiveExamCode,
    timeLimitMinutes: effectiveTimeLimitMinutes,
    pinnedTaskStatements: pinnedTaskStatements ?? undefined,
  });

  // Anchor server-built DebriefSummary surface in Stage (idempotent; never overwrites active Drill tab).
  // On warm turns with prefetched surfaces, skip DB work completely when already present.
  let surfaces: PersistedSurfaceDTO[];
  let newlyCreatedAnchor = false;
  if (prefetched) {
    const hasAnchor = prefetched.surfaces.some(
      (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
    );
    if (hasAnchor) {
      surfaces = prefetched.surfaces;
    } else {
      const ensured = await ensureAnchorDebriefSummarySurface(
        session.id,
        debriefSummary,
        prefetched.surfaces
      );
      surfaces = ensured.surfaces;
      newlyCreatedAnchor = ensured.created;
    }
  } else {
    const ensured = await ensureAnchorDebriefSummarySurface(session.id, debriefSummary);
    surfaces = ensured.surfaces;
    newlyCreatedAnchor = ensured.created;
  }

  // Tidy pre-#80 persisted DebriefSummary surfaces once on read while preserving scores & Tutor patches.
  // Skip reprojection when the anchor surface was freshly compiled & inserted in this call.
  if (!newlyCreatedAnchor) {
    surfaces = surfaces.map((s) => reprojectDebriefSummarySurface(s, debriefSummary));
  }

  // Load existing citations upfront so warm focused-item sync only calls Pinecone when
  // at least one sourceRef on the focused item is still missing from persisted citations.
  const existingCitations = prefetched
    ? prefetched.citations
    : await listTutorSessionCitations(session.id);

  const hasUnsatisfiedFocusedSourceRef = Boolean(
    focusedItem &&
      !preloadedItems.some((p) => p.itemPosition === focusedItem.itemPosition) &&
      focusedItem.sourceRefs.length > 0 &&
      focusedItem.sourceRefs.some(
        (ref) => !isFocusedSourceRefSatisfied(ref, existingCitations)
      )
  );

  const needsInitialPreload = !session.preloadedAt;
  const needsFocusedItemCitationSync =
    Boolean(session.preloadedAt) && hasUnsatisfiedFocusedSourceRef;
  const preloadPending = needsInitialPreload && deferPreload;
  const shouldRunPreload =
    (needsInitialPreload && !deferPreload) || needsFocusedItemCitationSync;

  const preloadPineconeMs = shouldRunPreload
    ? await ensureDebriefSessionPreloaded({
        session,
        preloadedItems,
        focusedItem,
        activeNamespace: activeReleasePair?.pineconeNamespace ?? null,
        corpusVersionHint: activeReleasePair?.corpusVersion ?? session.pinnedCorpusNamespace,
        examCode: resolvedExamCode ?? (await resolveEffectiveExamCodeForActivePair()),
      })
    : undefined;

  let messages: StoredMessageRow[];
  let citations: CitationRecord[];
  let runningTurn: TurnSummaryDTO | null;
  let latestIncompleteTurn: TurnSummaryDTO | null;
  let unfinishedTurns: TurnSummaryDTO[];
  let outOfScopeRules: OutOfScopeRuleSummary[];

  if (prefetched) {
    messages = prefetched.messages;
    citations = shouldRunPreload
      ? await listTutorSessionCitations(session.id)
      : existingCitations;
    runningTurn = prefetched.runningTurn;
    latestIncompleteTurn = prefetched.latestIncompleteTurn;
    unfinishedTurns = prefetched.unfinishedTurns;
    outOfScopeRules =
      effectiveExamCode !== (params.examCode ?? 'ccar-f')
        ? await loadOutOfScopeRulesForRelease(
            session.pinnedContentReleaseId,
            pool,
            effectiveExamCode
          )
        : prefetched.outOfScopeRules;
  } else {
    let unfinishedState: { latestIncompleteTurn: TurnSummaryDTO | null; unfinishedTurns: TurnSummaryDTO[] };
    [messages, citations, runningTurn, unfinishedState, outOfScopeRules] =
      await Promise.all([
        coldTurnMessages ? Promise.resolve(coldTurnMessages) : listTutorSessionMessages(session.id),
        shouldRunPreload
          ? listTutorSessionCitations(session.id)
          : Promise.resolve(existingCitations),
        forTutorTurn ? Promise.resolve(null) : getRunningTurnForSession(session.id),
        forTutorTurn
          ? Promise.resolve({ latestIncompleteTurn: null, unfinishedTurns: [] as TurnSummaryDTO[] })
          : getSessionUnfinishedTurns(session.id),
        loadOutOfScopeRulesForRelease(session.pinnedContentReleaseId, pool, effectiveExamCode),
      ]);
    latestIncompleteTurn = unfinishedState.latestIncompleteTurn;
    unfinishedTurns = unfinishedState.unfinishedTurns;
  }

  return {
    ok: true,
    context: {
      session,
      isNew,
      examCode: effectiveExamCode,
      results: enrichedResults,
      mockMeta: hydratedMockMeta,
      debriefSummary,
      preloadedItems,
      triageSummaryLines,
      focusItemPosition: focusedItem ? focusedItem.itemPosition : null,
      cardPosition,
      focusedItem,
      focusedScenario,
      messages,
      surfaces,
      citations,
      activeReleasePair,
      outOfScopeRules,
      runningTurn,
      latestIncompleteTurn,
      unfinishedTurns,
      preloadPineconeMs,
      ...(preloadPending ? { preloadPending: true } : {}),
    },
  };
}

export function buildDebriefSessionApiResponse(
  context: LoadedDebriefSessionContext,
  activeAssessmentLock: ActiveAssessmentAttemptSummary | null = null
): DebriefSessionApiResponse {
  const {
    session,
    isNew,
    results,
    debriefSummary,
    surfaces,
    messages,
    citations,
    focusItemPosition,
    focusedItem,
    focusedScenario,
    activeReleasePair,
    runningTurn,
    latestIncompleteTurn,
    unfinishedTurns,
  } = context;

  // Defense-in-depth redaction across messages and surfaces (never exposes unsubmitted ConceptCheck keys).
  // Persisted DebriefSummary surfaces are already re-projected once inside `hydrateDebriefContext`.
  const safeMessages = messages.map((m) =>
    redactSecretsDeep(m.message, { scrubStrings: true })
  );
  const { messageSeqs, messageStatuses } = buildMessageStatusMaps(messages);
  const safeSurfaces = surfaces.map((s) =>
    redactSecretsDeep(s, {
      allowGradedFeedbackSlice: s.widgetKind === 'concept_check',
    })
  );

  const sessionMeta: DebriefSessionMetaDTO = {
    id: session.id,
    sessionId: session.id,
    learnerId: session.learnerId,
    sessionKind: 'debrief',
    attemptId: results.attemptId,
    formId: results.formId,
    formKind: results.formKind,
    pinnedContentReleaseId: session.pinnedContentReleaseId,
    pinnedCorpusNamespace: session.pinnedCorpusNamespace,
    activeContentReleaseId: activeReleasePair?.contentReleaseId ?? null,
    activeCorpusNamespace: activeReleasePair?.pineconeNamespace ?? null,
    compactionVersion: session.compactionVersion,
    preloadedAt: session.preloadedAt,
    isNew,
    runningTurn,
    latestIncompleteTurn,
    ...(unfinishedTurns.length > 0 ? { unfinishedTurns } : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };

  return {
    session: sessionMeta,
    debriefSummary,
    surfaces: safeSurfaces,
    messages: safeMessages,
    ...(Object.keys(messageSeqs).length > 0 ? { messageSeqs } : {}),
    ...(Object.keys(messageStatuses).length > 0 ? { messageStatuses } : {}),
    citations,
    focusItemPosition,
    focusedItem,
    focusedScenario,
    activeAssessmentLock,
    ...(context.preloadPending ? { preloadPending: true } : {}),
  };
}
