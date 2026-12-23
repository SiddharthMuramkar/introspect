import crypto from 'node:crypto';
import { redactSecretsDeep } from '@/lib/a2ui/redaction';
import { compileDebriefSummarySurface } from '@/lib/a2ui/server-compiler';
import {
  listProductionSurfaces,
  upsertProductionSurface,
} from '@/lib/a2ui/surface-store';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import type {
  ActiveAssessmentAttemptSummary,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import {
  getActiveReleasePair,
  getCourseOutline,
  type DbQueryable,
} from '@/lib/content/projections';
import type { CompactionSummary } from '@/lib/contracts';
import { getDbPool, withTransaction } from '@/lib/db/pool';
import {
  getLatestIncompleteTurnForSession,
  getRunningTurnForSession,
  getTutorSessionForLearner,
  listTutorSessionCitations,
  listTutorSessionMessages,
  type TutorSessionRow,
} from '@/lib/db/tutor-sessions';
import type { OutOfScopeRuleSummary } from '@/lib/lesson/session-service';
import { formatAccuracyPct } from '@/lib/mastery/types';
import { getServerClock } from '@/lib/testing/adapters';
import {
  ensureDebriefSessionPreloaded,
  selectDebriefItemsForAttempt,
} from './preload';
import {
  DEBRIEF_SERVER_BUILT_NOTICE,
  DEBRIEF_SUMMARY_SURFACE_ID,
  DEBRIEF_UNGRADED_DRILLS_NOTE,
  type DebriefRecommendedLessonDTO,
  type DebriefSessionApiResponse,
  type DebriefSessionMetaDTO,
  type DebriefSummaryDTO,
  type DebriefSummaryItemChipDTO,
  type LoadedDebriefSessionContext,
} from './types';

interface RawTutorSessionRow {
  id: string;
  learner_id: string;
  session_kind: 'lesson' | 'debrief';
  lesson_id: string | null;
  attempt_id: string | null;
  pinned_content_release_id: string;
  pinned_corpus_namespace: string;
  current_beat_index: number;
  compaction_summary_json: string | null;
  compaction_version: number;
  preloaded_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function safeParseCompaction(raw: string | null | undefined): CompactionSummary | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CompactionSummary;
  } catch {
    return null;
  }
}

function mapRawTutorSessionRow(row: RawTutorSessionRow): TutorSessionRow {
  return {
    id: row.id,
    learnerId: row.learner_id,
    sessionKind: row.session_kind,
    lessonId: row.lesson_id,
    attemptId: row.attempt_id,
    pinnedContentReleaseId: row.pinned_content_release_id,
    pinnedCorpusNamespace: row.pinned_corpus_namespace,
    currentBeatIndex: Number(row.current_beat_index),
    compactionSummary: safeParseCompaction(row.compaction_summary_json),
    compactionVersion: Number(row.compaction_version),
    preloadedAt: toIso(row.preloaded_at),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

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
            compaction_summary_json, compaction_version, preloaded_at, created_at, updated_at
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
                 compaction_summary_json, compaction_version, preloaded_at, created_at, updated_at`,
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
              compaction_summary_json, compaction_version, preloaded_at, created_at, updated_at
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

async function loadOutOfScopeRulesForRelease(releaseId: string): Promise<OutOfScopeRuleSummary[]> {
  const pool = await getDbPool();
  const outline = await getCourseOutline(pool, releaseId);
  if (!outline) return [];
  return outline.course.outOfScopeRules.map((raw) => ({
    ruleId: String(raw.rule_id ?? ''),
    title: String(raw.title ?? ''),
    sectionRef: String(raw.section_ref ?? 'CCAR-F v1.2 §17'),
    description: String(raw.description ?? ''),
    redirectConcept: String(raw.redirect_concept ?? ''),
    keywords: Array.isArray(raw.keywords) ? raw.keywords.map(String) : [],
  }));
}

/**
 * Deterministically recommends published Lessons from the attempt's pinned Content Release
 * targeting weak Topics and below-80% Task Statements (or enrichment Lessons at 100%).
 */
async function loadRecommendedLessonsForAttempt(
  db: DbQueryable,
  results: AttemptResultsDTO
): Promise<DebriefRecommendedLessonDTO[]> {
  const weakTopicIds = results.topicBreakdown
    .filter((t) => t.belowThreshold)
    .sort((a, b) => a.accuracyPct - b.accuracyPct)
    .map((t) => t.topicId);

  const weakTsRows = results.taskStatementBreakdown
    .filter((ts) => ts.belowThreshold)
    .sort((a, b) => a.accuracyPct - b.accuracyPct);

  const targetTopicIds = new Set<string>(weakTopicIds);
  for (const ts of weakTsRows) {
    if (ts.topicId) targetTopicIds.add(ts.topicId);
  }
  if (results.topicId) {
    targetTopicIds.add(results.topicId);
  }
  if (targetTopicIds.size === 0) {
    for (const row of results.topicBreakdown) {
      targetTopicIds.add(row.topicId);
    }
  }

  const topicIdList = [...targetTopicIds];
  if (topicIdList.length === 0) return [];

  const lessonsRes = await db.query<{
    lesson_id: string;
    topic_id: string;
    title: string;
    is_lab: boolean;
    display_order: number;
  }>(
    `SELECT l.lesson_id, l.topic_id, l.title, l.is_lab, l.display_order
       FROM lessons l
       JOIN topics t
         ON t.content_release_id = l.content_release_id
        AND t.topic_id = l.topic_id
      WHERE l.content_release_id = $1
        AND l.topic_id = ANY($2::text[])
      ORDER BY t.display_order ASC, l.display_order ASC, l.lesson_id ASC
      LIMIT 8`,
    [results.pinnedContentReleaseId, topicIdList]
  );

  const weakTsByTopic = new Map<string, typeof weakTsRows>();
  for (const ts of weakTsRows) {
    if (!ts.topicId) continue;
    const list = weakTsByTopic.get(ts.topicId) ?? [];
    list.push(ts);
    weakTsByTopic.set(ts.topicId, list);
  }

  const topicRowById = new Map(results.topicBreakdown.map((t) => [t.topicId, t]));

  return lessonsRes.rows.map((row) => {
    const weakTs = weakTsByTopic.get(row.topic_id) ?? [];
    const topicRow = topicRowById.get(row.topic_id);
    let reason: string;
    if (weakTs.length > 0) {
      const tsSummary = weakTs
        .slice(0, 2)
        .map((ts) => `Task Statement ${ts.taskStatementId} (${formatAccuracyPct(ts.accuracyPct)})`)
        .join(', ');
      reason = `Targeted review for ${tsSummary}`;
    } else if (topicRow && topicRow.belowThreshold) {
      reason = `Targeted review for ${topicRow.title} (${formatAccuracyPct(topicRow.accuracyPct)})`;
    } else if (results.missedCount === 0) {
      reason = 'Optional enrichment & reference Lesson';
    } else {
      reason = 'Related Topic Lesson (Debrief stays saved)';
    }

    return {
      lessonId: row.lesson_id,
      topicId: row.topic_id,
      title: row.title,
      href: `/lessons/${encodeURIComponent(row.lesson_id)}`,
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
  recommendedLessons: DebriefRecommendedLessonDTO[]
): DebriefSummaryDTO {
  const itemChips: DebriefSummaryItemChipDTO[] = results.items.map((item) => ({
    itemPosition: item.itemPosition,
    questionNumber: item.itemPosition + 1,
    itemId: item.itemId,
    primaryTaskStatementId: item.primaryTaskStatementId,
    selectedDisplayLetter: item.selectedDisplayLetter,
    correctDisplayLetter: item.correctDisplayLetter,
    isCorrect: item.isCorrect,
    isUnanswered: item.isUnanswered,
    flagged: item.flagged,
    stemPreview: makeStemPreview(item.stemMarkdown),
  }));

  return {
    attemptId: results.attemptId,
    formId: results.formId,
    formKind: results.formKind,
    formTitle: results.title,
    topicId: results.topicId,
    topicTitle: results.topicTitle,
    pinnedContentReleaseId: results.pinnedContentReleaseId,
    status: results.status,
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
    taskStatementBreakdown: results.taskStatementBreakdown,
    itemChips,
    recommendedLessons,
    resultsUrl: `/attempts/${encodeURIComponent(results.attemptId)}/results`,
    topicUrl: results.topicUrl,
    ungradedDrillsNote: DEBRIEF_UNGRADED_DRILLS_NOTE,
    serverBuiltNotice: DEBRIEF_SERVER_BUILT_NOTICE,
  };
}

async function ensureAnchorDebriefSummarySurface(
  sessionId: string,
  debriefSummary: DebriefSummaryDTO
): Promise<void> {
  const existingSurfaces = await listProductionSurfaces(sessionId);
  const alreadyPresent = existingSurfaces.some(
    (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
  );
  if (alreadyPresent) return;

  const hasOtherStageTabs = existingSurfaces.some((s) => s.placement === 'stage');
  const compiled = compileDebriefSummarySurface(debriefSummary);
  await upsertProductionSurface({
    sessionId,
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: 'debrief_summary',
    title: compiled.title,
    createSurfaceMessage: compiled.createSurfaceMessage,
    state: compiled.state,
    activateStageTab: !hasOtherStageTabs,
  });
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
}): Promise<StartOrResumeDebriefResult> {
  const pool = await getDbPool();

  // 1. Validate learner ownership, attempt status, and load frozen outcomes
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
  });
}

/**
 * Loads an existing Debrief session strictly owned by `learnerId`.
 * Used by `GET /api/debrief/[sessionId]` and `runProductionTutorTurn`.
 */
export async function loadDebriefSessionById(params: {
  learnerId: string;
  sessionId: string;
  focusItemPosition?: number | null;
}): Promise<StartOrResumeDebriefResult> {
  const session = await getTutorSessionForLearner(params.sessionId, params.learnerId);
  if (!session || session.sessionKind !== 'debrief' || !session.attemptId) {
    return {
      ok: false,
      status: 404,
      error: 'session_not_found',
      message: 'Debrief session not found.',
    };
  }

  const pool = await getDbPool();
  const resultsOutcome = await getAttemptResultsForLearner(
    params.learnerId,
    session.attemptId,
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

  return hydrateDebriefContext({
    session,
    isNew: false,
    results: resultsOutcome.results,
    focusItemPosition: params.focusItemPosition ?? null,
  });
}

async function hydrateDebriefContext(params: {
  session: TutorSessionRow;
  isNew: boolean;
  results: AttemptResultsDTO;
  focusItemPosition: number | null;
}): Promise<{ ok: true; context: LoadedDebriefSessionContext }> {
  const { session, isNew, results } = params;
  const pool = await getDbPool();

  const normalizedFocus =
    params.focusItemPosition !== null &&
    Number.isInteger(params.focusItemPosition) &&
    params.focusItemPosition >= 0 &&
    params.focusItemPosition < results.totalItems
      ? params.focusItemPosition
      : null;

  const [recommendedLessons, activeReleasePair] = await Promise.all([
    loadRecommendedLessonsForAttempt(pool, results),
    getActiveReleasePair(pool),
  ]);

  const debriefSummary = buildDebriefSummaryDTO(results, recommendedLessons);

  // Anchor server-built DebriefSummary surface in Stage (idempotent; never overwrites active Drill tab)
  await ensureAnchorDebriefSummarySurface(session.id, debriefSummary);

  // Select missed / flagged / focused items via formKind strategy (clean seam for #36!)
  const { items: preloadedItems, triageSummaryLines, focusedItem } =
    selectDebriefItemsForAttempt({
      results,
      focusItemPosition: normalizedFocus,
    });

  // Preload official Pinecone chunks & persist verified [n] citations
  const preloadPineconeMs = await ensureDebriefSessionPreloaded({
    session,
    preloadedItems,
    focusedItem,
    activeNamespace: activeReleasePair?.pineconeNamespace ?? null,
    corpusVersionHint: activeReleasePair?.corpusVersion ?? session.pinnedCorpusNamespace,
  });

  const [
    messages,
    surfaces,
    citations,
    runningTurn,
    latestIncompleteTurn,
    outOfScopeRules,
  ] = await Promise.all([
    listTutorSessionMessages(session.id),
    listProductionSurfaces(session.id),
    listTutorSessionCitations(session.id),
    getRunningTurnForSession(session.id),
    getLatestIncompleteTurnForSession(session.id),
    loadOutOfScopeRulesForRelease(session.pinnedContentReleaseId),
  ]);

  return {
    ok: true,
    context: {
      session,
      isNew,
      results,
      debriefSummary,
      preloadedItems,
      triageSummaryLines,
      focusItemPosition: focusedItem ? focusedItem.itemPosition : null,
      focusedItem,
      messages,
      surfaces,
      citations,
      activeReleasePair,
      outOfScopeRules,
      runningTurn,
      latestIncompleteTurn,
      preloadPineconeMs,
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
    activeReleasePair,
    runningTurn,
    latestIncompleteTurn,
  } = context;

  // Defense-in-depth redaction across messages and surfaces (never exposes unsubmitted ConceptCheck keys)
  const safeMessages = messages.map((m) =>
    redactSecretsDeep(m.message, { scrubStrings: true })
  );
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
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };

  return {
    session: sessionMeta,
    debriefSummary,
    surfaces: safeSurfaces,
    messages: safeMessages,
    citations,
    focusItemPosition,
    focusedItem,
    activeAssessmentLock,
  };
}
