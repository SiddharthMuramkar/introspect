import crypto from 'node:crypto';
import {
  abortActiveTurnInProcess,
  getActiveTurnVisibleSnapshot,
  waitForActiveTurnSettlement,
} from '@/lib/ai/tutor-turn-engine';
import {
  getExamContract,
  listRegisteredExamContracts,
} from '@/lib/content/exam-contracts';
import {
  examOfId,
  normalizeExamCode,
  UnknownExamCodeError,
  type ExamCode,
} from '@/lib/content/exam-registry';
import {
  activeReleaseForExam,
  normalizeGuideVersion,
  type ExamContext,
} from '@/lib/content/exam-visibility';
import {
  assertNoSecretFields,
  getPublicAssessmentForm,
  type DbQueryable,
} from '@/lib/content/projections';
import {
  attemptResultsHref,
  attemptReturnHref,
} from '@/lib/course/exam-urls';
import {
  loadCourseReleaseExamMeta,
  resolveExamContractForCourse,
} from '@/lib/course/exam-meta';
import {
  compareTopicTestsForDisplay,
  formatAssessmentName,
  formatLearnerTitle,
} from '@/lib/course/learner-copy';
import {
  ensureOverdueAttemptsFinalized,
  expireStaleTutorTurnsInTx,
  getActiveAssessmentAttempt,
  getActiveAssessmentAttemptInTx,
  resolveAuthoritativeTxNow,
  runLazyAttemptExpiryHookInTx,
  withLearnerSerializationLock,
} from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { stopRunningTutorTurnForAttemptStartInTx } from '@/lib/db/tutor-sessions';
import {
  evaluateTopicTestReviewFlagClearanceInTx,
  recordMockResultAndReviewFlagsInTx,
} from '@/lib/mocks/review-flags';
import { ensureAttemptOutcomeInTx, gradeAttemptInTx } from './grading';
import {
  canonicalSelectionForCompare,
  normalizeOptionIdArray,
  normalizePickCount,
  sameOptionIdSelection,
} from './multi-response';
import { isSameCalendarDate, type ClientCalendarContext } from './same-day-practice';
import { cryptoShuffle, shuffleOptionsToDisplayLetters } from './shuffle';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveAttemptDetailDTO,
  ActiveTutorTurnHint,
  AssessmentBriefingDTO,
  AssessmentFormKind,
  AssessmentGateStatusDTO,
  AttemptItemDTO,
  AttemptOptionDTO,
  AttemptScenarioDTO,
  AttemptStatus,
  DisplayLetter,
  SaveResponseResultDTO,
  SubmittedAttemptHistoryItem,
} from './types';

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function buildReturnUrl(
  topicId: string | null,
  formId: string,
  formKind: AssessmentFormKind,
  options?: {
    exam?: ExamCode;
    showExamParam?: boolean;
    isCourseOpen?: boolean;
  }
): string {
  return attemptReturnHref({
    formKind,
    formId,
    topicId,
    exam: options?.exam ?? 'ccar-f',
    showExamParam: Boolean(options?.showExamParam),
    isCourseOpen: options?.isCourseOpen,
  });
}

async function resolveFallbackMockTimeLimitMinutes(
  db: DbQueryable,
  contentReleaseId: string
): Promise<number> {
  try {
    const res = await db.query<{
      exam_id: string;
      exam_code: string | null;
      exam_guide_version: string | null;
    }>(
      `SELECT cr.exam_id, c.exam_code, c.exam_guide_version
         FROM content_releases cr
         LEFT JOIN courses c
           ON c.content_release_id = cr.id
        WHERE cr.id = $1
        LIMIT 1`,
      [contentReleaseId]
    );
    const row = res.rows[0];
    if (!row) return 120;
    const examCode = normalizeExamCode(row.exam_code ?? row.exam_id);
    const guideVersion = row.exam_guide_version
      ? normalizeGuideVersion(row.exam_guide_version)
      : null;
    const contract =
      guideVersion !== null
        ? getExamContract(examCode, guideVersion)
        : listRegisteredExamContracts().find((c) => c.examCode === examCode) ?? null;
    if (contract && contract.mockShape.timeLimitMinutes > 0) {
      return contract.mockShape.timeLimitMinutes;
    }
  } catch {
    // fall back to 120 when no contract matches
  }
  return 120;
}

async function queryActiveTutorTurn(
  db: DbQueryable,
  learnerId: string,
  now: Date
): Promise<ActiveTutorTurnHint | null> {
  const res = await db.query<{
    id: string;
    session_id: string;
    lesson_id: string | null;
    created_at: Date | string;
  }>(
    `SELECT t.id, t.session_id, ts.lesson_id, t.created_at
       FROM turns t
       LEFT JOIN tutor_sessions ts ON ts.id = t.session_id
      WHERE t.learner_id = $1
        AND t.status = 'running'
        AND t.lease_expires_at > $2
      ORDER BY t.created_at DESC
      LIMIT 1`,
    [learnerId, now]
  );

  const row = res.rows[0];
  if (!row) return null;
  return {
    turnId: row.id,
    sessionId: row.session_id,
    lessonId: row.lesson_id,
    startedAt: toIso(row.created_at) ?? now.toISOString(),
  };
}

async function resolveTopicTestPosition(
  db: DbQueryable,
  contentReleaseId: string,
  topicId: string | null,
  formId: string
): Promise<{ testNumber: number | null; totalTestsInTopic: number | null }> {
  if (!topicId) {
    return { testNumber: null, totalTestsInTopic: null };
  }
  const res = await db.query<{
    form_id: string;
    form_role: string;
    display_order: number;
  }>(
    `SELECT form_id, form_role, display_order
       FROM assessment_forms
      WHERE content_release_id = $1
        AND form_kind = 'topic_test'
        AND topic_id = $2`,
    [contentReleaseId, topicId]
  );
  if (res.rows.length === 0) {
    return { testNumber: null, totalTestsInTopic: null };
  }
  const sorted = res.rows
    .map((r) => ({
      formId: r.form_id,
      formRole: r.form_role,
      displayOrder: Number(r.display_order),
    }))
    .sort(compareTopicTestsForDisplay);
  const idx = sorted.findIndex((t) => t.formId === formId);
  return {
    testNumber: idx >= 0 ? idx + 1 : null,
    totalTestsInTopic: sorted.length,
  };
}

const MULTIPLE_RESPONSE_BRIEFING_POLICY_SENTENCE =
  'Questions with several right answers need every right pick—there is no partial credit, and picking fewer than asked counts as unanswered.';

async function formHasActiveMultipleResponseItem(
  db: DbQueryable,
  contentReleaseId: string,
  formId: string
): Promise<boolean> {
  const res = await db.query<{ has_multi_response: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM form_items fi
         JOIN items i
           ON i.content_release_id = fi.content_release_id
          AND i.item_id = fi.item_id
        WHERE fi.content_release_id = $1
          AND fi.form_id = $2
          AND i.status = 'active'
          AND i.pick_count IS NOT NULL
          AND i.pick_count > 1
     ) AS has_multi_response`,
    [contentReleaseId, formId]
  );
  return Boolean(res.rows[0]?.has_multi_response);
}

/**
 * Loads the pre-start briefing for a Topic Test or Mock Exam.
 * Strictly read-only: NEVER creates an `attempts` row, NEVER includes abandoned attempts
 * in history, and strictly omits all answer keys, rationales, and grading refs.
 */
export async function getAssessmentBriefing(
  learnerId: string,
  formId: string,
  options?: { releaseId?: string }
): Promise<AssessmentBriefingDTO | null> {
  const cleanFormId = formId.trim();
  if (!cleanFormId) return null;

  const pool = await getDbPool();
  await ensureOverdueAttemptsFinalized(learnerId, pool);
  const now = await resolveAuthoritativeTxNow(pool);

  const form = await getPublicAssessmentForm(pool, cleanFormId, options?.releaseId);
  if (!form) return null;

  const [
    topicRes,
    siblingPosition,
    historyRes,
    lastEndedRes,
    activeAttempt,
    activeTutorTurn,
    releaseMeta,
  ] = await Promise.all([
    form.topicId
      ? pool.query<{ title: string; learner_title: string | null }>(
          `SELECT t.title,
                  NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS learner_title
             FROM topics t
             LEFT JOIN exam_domains ed
               ON ed.content_release_id = t.content_release_id
              AND ed.domain_id = t.domain_id
             LEFT JOIN courses c
               ON c.content_release_id = ed.content_release_id
              AND c.course_id = ed.course_id
            WHERE t.content_release_id = $1
              AND t.topic_id = $2
            LIMIT 1`,
          [form.contentReleaseId, form.topicId]
        )
      : Promise.resolve({ rows: [] as Array<{ title: string; learner_title: string | null }> }),
    form.formKind === 'topic_test' && form.topicId
      ? resolveTopicTestPosition(pool, form.contentReleaseId, form.topicId, form.formId)
      : Promise.resolve({ testNumber: null, totalTestsInTopic: null }),
    // Explicitly ONLY submitted/expired attempts appear in history — abandoned attempts NEVER appear!
    // Match both current form_id and stable_form_id so rotating a Topic Test's form_id across
    // releases preserves prior attempt history.
    pool.query<{
      id: string;
      status: 'submitted' | 'expired';
      is_practice: boolean;
      started_at: Date | string;
      submitted_at: Date | string | null;
      question_count: string;
      answered_count: string;
      correct_count: number | null;
      accuracy_pct: string | null;
      elapsed_seconds: number | null;
    }>(
      `SELECT
         a.id,
         a.status,
         a.is_practice,
         a.started_at,
         a.submitted_at,
         (SELECT count(*)::text FROM attempt_items ai WHERE ai.attempt_id = a.id) AS question_count,
         (SELECT count(*)::text
            FROM responses r
            JOIN attempt_items ai
              ON ai.attempt_id = r.attempt_id
             AND ai.item_position = r.item_position
            LEFT JOIN items i
              ON i.content_release_id = a.pinned_content_release_id
             AND i.item_id = ai.item_id
           WHERE r.attempt_id = a.id
             AND (
               (i.pick_count IS NULL AND r.selected_option_id IS NOT NULL)
               OR (i.pick_count IS NOT NULL AND COALESCE(cardinality(r.selected_option_ids), 0) = i.pick_count)
             )
         ) AS answered_count,
         ao.correct_count,
         ao.accuracy_pct::text AS accuracy_pct,
         ao.elapsed_seconds
       FROM attempts a
       LEFT JOIN assessment_forms af
         ON af.content_release_id = a.pinned_content_release_id
        AND af.form_id = a.form_id
       LEFT JOIN attempt_outcomes ao ON ao.attempt_id = a.id
      WHERE a.learner_id = $1
        AND (a.form_id = $2 OR af.stable_form_id = $3)
        AND a.status IN ('submitted', 'expired')
      ORDER BY COALESCE(a.submitted_at, a.started_at) DESC, a.id DESC
      LIMIT 25`,
      [learnerId, form.formId, form.stableFormId]
    ),
    // Same-day practice rule (#148): latest submitted, expired, OR abandoned run of this exact Topic Test.
    form.formKind === 'topic_test'
      ? pool.query<{ ended_at: Date | string | null }>(
          `SELECT COALESCE(a.submitted_at, a.abandoned_at, a.updated_at, a.started_at) AS ended_at
             FROM attempts a
             LEFT JOIN assessment_forms af
               ON af.content_release_id = a.pinned_content_release_id
              AND af.form_id = a.form_id
            WHERE a.learner_id = $1
              AND a.form_kind = 'topic_test'
              AND (a.form_id = $2 OR af.stable_form_id = $3)
              AND a.status IN ('submitted', 'expired', 'abandoned')
            ORDER BY COALESCE(a.submitted_at, a.abandoned_at, a.updated_at, a.started_at) DESC,
                     a.id DESC
            LIMIT 1`,
          [learnerId, form.formId, form.stableFormId]
        )
      : Promise.resolve({ rows: [] as Array<{ ended_at: Date | string | null }> }),
    getActiveAssessmentAttempt(learnerId, pool),
    queryActiveTutorTurn(pool, learnerId, now),
    loadCourseReleaseExamMeta(pool, form.contentReleaseId),
  ]);

  const lastEndedAt = toIso(lastEndedRes.rows[0]?.ended_at);

  const pastAttempts: SubmittedAttemptHistoryItem[] = historyRes.rows.map((row) => ({
    attemptId: row.id,
    status: row.status,
    isPractice: Boolean(row.is_practice),
    startedAt: toIso(row.started_at) ?? now.toISOString(),
    submittedAt: toIso(row.submitted_at),
    answeredCount: Number(row.answered_count),
    questionCount: Number(row.question_count),
    correctCount: row.correct_count !== null ? Number(row.correct_count) : null,
    accuracyPct: row.accuracy_pct !== null ? Number(row.accuracy_pct) : null,
    elapsedSeconds: row.elapsed_seconds !== null ? Number(row.elapsed_seconds) : null,
    resultsUrl: `/attempts/${encodeURIComponent(row.id)}/results`,
  }));

  const isMock = form.formKind === 'mock_exam';
  const timeLimitMinutes = isMock
    ? typeof form.timeLimitSeconds === 'number' && form.timeLimitSeconds > 0
      ? Math.round(form.timeLimitSeconds / 60)
      : await resolveFallbackMockTimeLimitMinutes(pool, form.contentReleaseId)
    : null;

  const topicRow = topicRes.rows[0];
  const questionCount = form.items.length;
  const questionWord = questionCount === 1 ? 'question' : 'questions';

  const formattedTitle = formatAssessmentName({
    formKind: form.formKind,
    scope: 'topic',
    formId: form.formId,
    stableFormId: form.stableFormId,
    displayOrder: form.displayOrder,
    formRole: form.formRole,
    testNumber: siblingPosition.testNumber,
    totalTestsInTopic: siblingPosition.totalTestsInTopic,
    topicTitle: topicRow?.title ?? null,
    topicLearnerTitle: topicRow?.learner_title ?? null,
    rawTitle: form.title,
  });

  const examContract = releaseMeta
    ? resolveExamContractForCourse(releaseMeta.examCode, releaseMeta.examGuideVersion)
    : null;
  const includeMultiResponsePolicy =
    Boolean(examContract?.mockShape.allowsMultipleResponse) &&
    form.items.length > 0 &&
    (await formHasActiveMultipleResponseItem(pool, form.contentReleaseId, form.formId));
  const basePolicySummary = isMock
    ? `This mock exam has ${questionCount} ${questionWord} and a strict ${timeLimitMinutes ?? 120}-minute timer with no pause. The Tutor is off until you finish.`
    : `This topic test has ${questionCount} multiple-choice ${questionWord} with no time limit. The Tutor is off until you finish.`;
  const unassistedPolicySummary = includeMultiResponsePolicy
    ? `${basePolicySummary} ${MULTIPLE_RESPONSE_BRIEFING_POLICY_SENTENCE}`
    : basePolicySummary;

  const dto: AssessmentBriefingDTO = {
    formId: form.formId,
    stableFormId: form.stableFormId,
    formKind: form.formKind,
    formRole: form.formRole,
    topicId: form.topicId,
    topicTitle: topicRow ? formatLearnerTitle(topicRow.title, topicRow.learner_title) : null,
    title: formattedTitle,
    description: form.description,
    questionCount,
    timeLimitMinutes,
    timingPolicy: isMock ? 'timed' : 'untimed',
    unassistedPolicySummary,
    lastEndedAt,
    serverNow: now.toISOString(),
    pastAttempts,
    activeAttempt,
    activeTutorTurn,
  };

  assertNoSecretFields(dto, 'getAssessmentBriefing');
  return dto;
}

/**
 * Lightweight status endpoint for Wait-for-reply polling and Lesson cross-tab lock checks.
 */
export async function getAssessmentGateStatus(
  learnerId: string
): Promise<AssessmentGateStatusDTO> {
  const pool = await getDbPool();
  const now = await resolveAuthoritativeTxNow(pool);

  const [activeTutorTurn, activeAttempt] = await Promise.all([
    queryActiveTutorTurn(pool, learnerId, now),
    getActiveAssessmentAttempt(learnerId, pool),
  ]);

  const dto: AssessmentGateStatusDTO = {
    hasActiveTutorTurn: activeTutorTurn !== null,
    activeTutorTurn,
    activeAttempt,
  };
  assertNoSecretFields(dto, 'getAssessmentGateStatus');
  return dto;
}

export type StartAssessmentResult =
  | {
      ok: true;
      attemptId: string;
      formId: string;
      formKind: AssessmentFormKind;
      topicId: string | null;
      title: string;
      resumeUrl: string;
      pinnedContentReleaseId: string;
      isPractice: boolean;
    }
  | {
      ok: false;
      status: 404 | 400;
      error: 'form_not_found' | 'form_has_no_items';
      message: string;
    }
  | {
      ok: false;
      status: 409;
      error: 'attempt_active';
      activeAttempt: ActiveAssessmentAttemptSummary;
    }
  | {
      ok: false;
      status: 409;
      error: 'tutor_turn_active';
      activeTurn: ActiveTutorTurnHint;
    };

/**
 * Starts a new unassisted assessment attempt serialized on the learner's row (`FOR UPDATE`).
 * - Expires stale Tutor turns.
 * - Rejects with 409 `attempt_active` if an `in_progress` attempt already exists.
 * - Rejects with 409 `tutor_turn_active` if a Tutor turn is running unless `action === 'stop_tutor_and_start'`,
 *   in which case it atomically stops and bumps generation on the running turn to fence in-flight workers.
 * - Pins to active `(content_release_id, pinecone_namespace)` and persists shuffled items & A–D options.
 */
export async function startAssessmentAttempt(params: {
  learnerId: string;
  formId: string;
  action?: 'start' | 'stop_tutor_and_start';
  clientCalendar?: ClientCalendarContext;
  examContext?: Pick<ExamContext, 'examCode' | 'releaseId' | 'namespace'> & {
    contract?: ExamContext['contract'];
  };
}): Promise<StartAssessmentResult> {
  const cleanFormId = params.formId.trim();
  const action = params.action ?? 'start';

  // Verify exam & form existence BEFORE checking attempt_active / tutor_turn_active or
  // stopping an active Tutor turn so closed and unknown formIds both return 404 with zero mutations.
  const preflightPool = await getDbPool();
  let targetReleaseId: string;
  let targetNamespace: string;
  if (params.examContext) {
    targetReleaseId = params.examContext.releaseId;
    targetNamespace = params.examContext.namespace;
  } else {
    let derivedExamCode: ReturnType<typeof examOfId>;
    try {
      derivedExamCode = examOfId(cleanFormId);
    } catch (err) {
      if (err instanceof UnknownExamCodeError) {
        return {
          ok: false,
          status: 404,
          error: 'form_not_found',
          message: 'Assessment form not found.',
        };
      }
      throw err;
    }
    const active = await activeReleaseForExam(derivedExamCode, preflightPool);
    if (!active) {
      return {
        ok: false,
        status: 404,
        error: 'form_not_found',
        message: 'No active content release is currently published.',
      };
    }
    targetReleaseId = active.releaseId;
    targetNamespace = active.namespace;
  }

  const preflightForm = await getPublicAssessmentForm(
    preflightPool,
    cleanFormId,
    targetReleaseId
  );
  if (!preflightForm) {
    return {
      ok: false,
      status: 404,
      error: 'form_not_found',
      message: 'Assessment form not found.',
    };
  }

  type StartTxResult =
    | {
        ok: true;
        attemptId: string;
        formId: string;
        stableFormId: string;
        formKind: AssessmentFormKind;
        formRole: string | null;
        displayOrder: number | null;
        topicId: string | null;
        rawTitle: string;
        pinnedContentReleaseId: string;
        isPractice: boolean;
      }
    | Exclude<StartAssessmentResult, { ok: true }>;

  let stoppedTurnIds: string[] = [];

  const txOutcome = await withLearnerSerializationLock<StartTxResult>(
    params.learnerId,
    async (client) => {
      // Resolve authoritative server timestamp AFTER acquiring learners FOR UPDATE (ADR-0005)
      const now = await resolveAuthoritativeTxNow(client);

      // 1. Expire stale Tutor turns & run lazy mock expiry hook
      await expireStaleTutorTurnsInTx(client, params.learnerId, now);
      await runLazyAttemptExpiryHookInTx(client, params.learnerId, now);

      // 2. Enforce at most ONE in_progress attempt per learner globally
      const activeAttempt = await getActiveAssessmentAttemptInTx(client, params.learnerId, now);
      if (activeAttempt) {
        return {
          ok: false,
          status: 409,
          error: 'attempt_active',
          activeAttempt,
        };
      }

      // Pre-allocate attemptId so a stopped Tutor reply can be tagged `hidden_for_attempt_id`
      // and stay hidden until this assessment finishes (ADR-0005, #146).
      const attemptId = `att_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

      // 3. Gate on active Tutor turn
      const activeTurn = await queryActiveTutorTurn(client, params.learnerId, now);
      if (activeTurn) {
        if (action === 'stop_tutor_and_start') {
          const snapshot = getActiveTurnVisibleSnapshot(activeTurn.turnId, activeTurn.sessionId);
          stoppedTurnIds = await stopRunningTutorTurnForAttemptStartInTx(client, {
            learnerId: params.learnerId,
            sessionId: activeTurn.sessionId,
            now,
            visibleAssistantText: snapshot?.visibleAssistantText ?? null,
            userMessageJson: snapshot?.userMessageJson ?? null,
            hiddenForAttemptId: attemptId,
          });
        } else {
          return {
            ok: false,
            status: 409,
            error: 'tutor_turn_active',
            activeTurn,
          };
        }
      }

      // 4. Load public assessment form from the resolved open release (zero item_keys!)
      const activePair = {
        contentReleaseId: targetReleaseId,
        pineconeNamespace: targetNamespace,
      };

      const form = await getPublicAssessmentForm(
        client,
        cleanFormId,
        activePair.contentReleaseId
      );
      if (!form) {
        return {
          ok: false,
          status: 404,
          error: 'form_not_found',
          message: 'Assessment form not found.',
        };
      }

      if (form.items.length === 0) {
        return {
          ok: false,
          status: 400,
          error: 'form_has_no_items',
          message: `Assessment form "${cleanFormId}" contains no active items.`,
        };
      }

      // Load content_sha256 for exact pinned item_revision_id
      const itemIds = form.items.map((i) => i.itemId);
      const revRes = await client.query<{
        item_id: string;
        content_version: number;
        content_sha256: string;
      }>(
        `SELECT item_id, content_version, content_sha256
           FROM items
          WHERE content_release_id = $1
            AND item_id = ANY($2::text[])`,
        [activePair.contentReleaseId, itemIds]
      );
      const shaByItemId = new Map(
        revRes.rows.map((r) => [
          r.item_id,
          `${activePair.contentReleaseId}:${r.item_id}:v${r.content_version}:${r.content_sha256.slice(0, 12)}`,
        ])
      );

      // 4b. Same-day Topic Test practice rule (#148, ADR-0003):
      //     A Topic Test run is practice iff the latest submitted, expired, or abandoned run
      //     of this exact Topic Test ended on the same calendar date on the learner's device.
      //     Mock Exams track first_attempt vs practice separately in mock_results.
      let isPractice = false;
      if (form.formKind === 'topic_test') {
        const lastEndedRes = await client.query<{ ended_at: Date | string | null }>(
          `SELECT COALESCE(a.submitted_at, a.abandoned_at, a.updated_at, a.started_at) AS ended_at
             FROM attempts a
             LEFT JOIN assessment_forms af
               ON af.content_release_id = a.pinned_content_release_id
              AND af.form_id = a.form_id
            WHERE a.learner_id = $1
              AND a.form_kind = 'topic_test'
              AND (a.form_id = $2 OR af.stable_form_id = $3)
              AND a.status IN ('submitted', 'expired', 'abandoned')
            ORDER BY COALESCE(a.submitted_at, a.abandoned_at, a.updated_at, a.started_at) DESC,
                     a.id DESC
            LIMIT 1`,
          [params.learnerId, form.formId, form.stableFormId]
        );
        const lastEndedAt = lastEndedRes.rows[0]?.ended_at ?? null;
        isPractice =
          lastEndedAt !== null && isSameCalendarDate(lastEndedAt, now, params.clientCalendar);
      }

      // 5. Create attempts row pinned to (content_release_id, pinecone_namespace)
      const mockLimitSeconds =
        form.formKind === 'mock_exam'
          ? typeof form.timeLimitSeconds === 'number' && form.timeLimitSeconds > 0
            ? form.timeLimitSeconds
            : (params.examContext?.contract?.mockShape.timeLimitMinutes ??
                (await resolveFallbackMockTimeLimitMinutes(
                  client,
                  activePair.contentReleaseId
                ))) * 60
          : 0;
      const expiresAt =
        form.formKind === 'mock_exam'
          ? new Date(now.getTime() + mockLimitSeconds * 1000)
          : null;

      await client.query(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, topic_id,
           pinned_content_release_id, pinned_corpus_namespace,
           status, is_practice, started_at, expires_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'in_progress', $8, $9, $10, $9)`,
        [
          attemptId,
          params.learnerId,
          form.formId,
          form.formKind,
          form.topicId,
          activePair.contentReleaseId,
          activePair.pineconeNamespace,
          isPractice,
          now,
          expiresAt,
        ]
      );

      // 6. Shuffle items for Topic Tests; preserve Scenario order (1..4) and
      //    within-Scenario item order (1..15) for Mock Exams while shuffling
      //    A–D options mapped to opaque option_ids for both!
      const scenarioOrderById = new Map(
        form.scenarios.map((s) => [s.scenarioId, s.displayOrder])
      );
      const orderedItems =
        form.formKind === 'topic_test'
          ? cryptoShuffle(form.items)
          : [...form.items].sort((a, b) => {
              const sA = a.scenarioId ? (scenarioOrderById.get(a.scenarioId) ?? 999) : 999;
              const sB = b.scenarioId ? (scenarioOrderById.get(b.scenarioId) ?? 999) : 999;
              if (sA !== sB) return sA - sB;
              if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
              return a.itemId.localeCompare(b.itemId);
            });

      const itemPositions: number[] = [];
      const itemIdsCol: string[] = [];
      const itemRevisionIdsCol: string[] = [];
      const slotIdsCol: Array<string | null> = [];
      const scenarioIdsCol: Array<string | null> = [];

      const optPositions: number[] = [];
      const optDisplayLetters: string[] = [];
      const optOptionIds: string[] = [];
      const optDisplayOrders: number[] = [];

      for (let pos = 0; pos < orderedItems.length; pos += 1) {
        const item = orderedItems[pos];
        const itemRevisionId =
          shaByItemId.get(item.itemId) ??
          `${activePair.contentReleaseId}:${item.itemId}:v${item.contentVersion}`;

        itemPositions.push(pos);
        itemIdsCol.push(item.itemId);
        itemRevisionIdsCol.push(itemRevisionId);
        slotIdsCol.push(item.slotId);
        scenarioIdsCol.push(item.scenarioId);

        const shuffledOptions = shuffleOptionsToDisplayLetters(item.options);
        for (const opt of shuffledOptions) {
          optPositions.push(pos);
          optDisplayLetters.push(opt.displayLetter);
          optOptionIds.push(opt.optionId);
          optDisplayOrders.push(opt.displayOrder);
        }
      }

      if (itemPositions.length > 0) {
        await client.query(
          `INSERT INTO attempt_items (
             attempt_id, item_position, item_id, item_revision_id, slot_id, scenario_id
           )
           SELECT $1, pos, item_id, item_revision_id, slot_id, scenario_id
             FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[])
               AS v(pos, item_id, item_revision_id, slot_id, scenario_id)`,
          [
            attemptId,
            itemPositions,
            itemIdsCol,
            itemRevisionIdsCol,
            slotIdsCol,
            scenarioIdsCol,
          ]
        );
      }

      if (optPositions.length > 0) {
        await client.query(
          `INSERT INTO attempt_options (
             attempt_id, item_position, display_letter, option_id, display_order
           )
           SELECT $1, pos, display_letter, option_id, display_order
             FROM unnest($2::int[], $3::text[], $4::text[], $5::int[])
               AS v(pos, display_letter, option_id, display_order)`,
          [
            attemptId,
            optPositions,
            optDisplayLetters,
            optOptionIds,
            optDisplayOrders,
          ]
        );
      }

      return {
        ok: true,
        attemptId,
        formId: form.formId,
        stableFormId: form.stableFormId,
        formKind: form.formKind,
        formRole: form.formRole,
        displayOrder: form.displayOrder,
        topicId: form.topicId,
        rawTitle: form.title,
        pinnedContentReleaseId: activePair.contentReleaseId,
        isPractice,
      };
    }
  );

  // Best-effort abort + settlement wait for any stopped in-process Tutor stream AFTER committing the DB fence
  for (const turnId of stoppedTurnIds) {
    abortActiveTurnInProcess(turnId);
  }
  if (stoppedTurnIds.length > 0) {
    await Promise.all(
      stoppedTurnIds.map((turnId) => waitForActiveTurnSettlement(turnId, 1_500))
    );
  }

  if (!txOutcome.ok) {
    assertNoSecretFields(txOutcome, 'startAssessmentAttempt');
    return txOutcome;
  }

  // ADR-0005: Read-only display metadata runs AFTER releasing the learner serialization lock,
  // keyed by the immutable pinnedContentReleaseId captured in the committed transaction.
  let topicTitle: string | null = null;
  let topicLearnerTitle: string | null = null;
  let testNumber: number | null = null;
  let totalTestsInTopic: number | null = null;

  if (txOutcome.formKind === 'topic_test' && txOutcome.topicId) {
    const pool = await getDbPool();
    const metaRes = await pool.query<{
      topic_title: string | null;
      topic_learner_title: string | null;
      test_number: number | null;
      total_tests_in_topic: number | null;
    }>(
      `SELECT
         t.title AS topic_title,
         NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title,
         sibling_tests.test_number,
         sibling_tests.total_tests_in_topic
       FROM assessment_forms af
       LEFT JOIN topics t
         ON t.content_release_id = af.content_release_id
        AND t.topic_id = $2
       LEFT JOIN exam_domains ed
         ON ed.content_release_id = t.content_release_id
        AND ed.domain_id = t.domain_id
       LEFT JOIN courses c
         ON c.content_release_id = ed.content_release_id
        AND c.course_id = ed.course_id
       LEFT JOIN LATERAL (
         SELECT
           ranked.test_number,
           ranked.total_tests_in_topic
         FROM (
           SELECT
             af2.form_id,
             ROW_NUMBER() OVER (
               ORDER BY
                 CASE af2.form_role
                   WHEN 'mid_topic' THEN 0
                   WHEN 'end_of_topic' THEN 1
                   ELSE 2
                 END ASC,
                 af2.display_order ASC,
                 af2.form_id ASC
             )::int AS test_number,
             COUNT(*) OVER ()::int AS total_tests_in_topic
           FROM assessment_forms af2
           WHERE af2.content_release_id = af.content_release_id
             AND af2.form_kind = 'topic_test'
             AND af2.topic_id = $2
         ) ranked
         WHERE ranked.form_id = af.form_id
       ) sibling_tests ON TRUE
      WHERE af.content_release_id = $1
        AND af.form_id = $3
      LIMIT 1`,
      [txOutcome.pinnedContentReleaseId, txOutcome.topicId, txOutcome.formId]
    );
    const metaRow = metaRes.rows[0];
    topicTitle = metaRow?.topic_title ?? null;
    topicLearnerTitle = metaRow?.topic_learner_title ?? null;
    testNumber = metaRow?.test_number != null ? Number(metaRow.test_number) : null;
    totalTestsInTopic =
      metaRow?.total_tests_in_topic != null ? Number(metaRow.total_tests_in_topic) : null;
  }

  const formattedTitle = formatAssessmentName({
    formKind: txOutcome.formKind,
    scope: 'global',
    formId: txOutcome.formId,
    stableFormId: txOutcome.stableFormId,
    displayOrder: txOutcome.displayOrder,
    formRole: txOutcome.formRole,
    testNumber,
    totalTestsInTopic,
    topicTitle,
    topicLearnerTitle,
    rawTitle: txOutcome.rawTitle,
  });

  const result: StartAssessmentResult = {
    ok: true,
    attemptId: txOutcome.attemptId,
    formId: txOutcome.formId,
    formKind: txOutcome.formKind,
    topicId: txOutcome.topicId,
    title: formattedTitle,
    resumeUrl: `/attempts/${encodeURIComponent(txOutcome.attemptId)}`,
    pinnedContentReleaseId: txOutcome.pinnedContentReleaseId,
    isPractice: txOutcome.isPractice,
  };

  assertNoSecretFields(result, 'startAssessmentAttempt');
  return result;
}

/**
 * Loads a learner-owned attempt with persisted shuffled items, A–D opaque options,
 * and saved responses. Strictly NEVER queries `item_keys`, rationales, `distractor_flaw_type`,
 * or grading source refs. Abandoned attempts return zero items.
 */
export async function getAttemptForLearner(
  learnerId: string,
  attemptId: string,
  options?: { isCourseOpen?: boolean; examCode?: ExamCode; showExamParam?: boolean }
): Promise<ActiveAttemptDetailDTO | null> {
  const cleanAttemptId = attemptId.trim();
  if (!cleanAttemptId) return null;

  const pool = await getDbPool();
  await ensureOverdueAttemptsFinalized(learnerId, pool);
  const now = await resolveAuthoritativeTxNow(pool);
  const attemptRes = await pool.query<{
    id: string;
    learner_id: string;
    form_id: string;
    form_kind: AssessmentFormKind;
    topic_id: string | null;
    pinned_content_release_id: string;
    status: AttemptStatus;
    is_practice: boolean;
    started_at: Date | string;
    expires_at: Date | string | null;
    submitted_at: Date | string | null;
    abandoned_at: Date | string | null;
    form_title: string | null;
    form_description: string | null;
    stable_form_id: string | null;
    form_display_order: number | null;
    form_role: string | null;
    topic_title: string | null;
    topic_learner_title: string | null;
    test_number: number | null;
    total_tests_in_topic: number | null;
  }>(
    `SELECT
       a.id,
       a.learner_id,
       a.form_id,
       a.form_kind,
       a.topic_id,
       a.pinned_content_release_id,
       a.status,
       a.is_practice,
       a.started_at,
       a.expires_at,
       a.submitted_at,
       a.abandoned_at,
       af.title AS form_title,
       af.description AS form_description,
       af.stable_form_id,
       af.display_order AS form_display_order,
       af.form_role,
       t.title AS topic_title,
       NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title,
       sibling_tests.test_number,
       sibling_tests.total_tests_in_topic
     FROM attempts a
     LEFT JOIN assessment_forms af
       ON af.content_release_id = a.pinned_content_release_id
      AND af.form_id = a.form_id
     LEFT JOIN topics t
       ON t.content_release_id = a.pinned_content_release_id
      AND t.topic_id = a.topic_id
     LEFT JOIN exam_domains ed
       ON ed.content_release_id = t.content_release_id
      AND ed.domain_id = t.domain_id
     LEFT JOIN courses c
       ON c.content_release_id = ed.content_release_id
      AND c.course_id = ed.course_id
     LEFT JOIN LATERAL (
       SELECT
         ranked.test_number,
         ranked.total_tests_in_topic
       FROM (
         SELECT
           af2.form_id,
           ROW_NUMBER() OVER (
             ORDER BY
               CASE af2.form_role
                 WHEN 'mid_topic' THEN 0
                 WHEN 'end_of_topic' THEN 1
                 ELSE 2
               END ASC,
               af2.display_order ASC,
               af2.form_id ASC
           )::int AS test_number,
           COUNT(*) OVER ()::int AS total_tests_in_topic
         FROM assessment_forms af2
         WHERE af2.content_release_id = a.pinned_content_release_id
           AND af2.form_kind = 'topic_test'
           AND af2.topic_id = a.topic_id
       ) ranked
       WHERE ranked.form_id = a.form_id
     ) sibling_tests ON a.form_kind = 'topic_test' AND a.topic_id IS NOT NULL
    WHERE a.id = $1
      AND a.learner_id = $2
    LIMIT 1`,
    [cleanAttemptId, learnerId]
  );

  const attempt = attemptRes.rows[0];
  if (!attempt) return null;

  const formattedTitle = formatAssessmentName({
    formKind: attempt.form_kind,
    scope: 'global',
    formId: attempt.form_id,
    stableFormId: attempt.stable_form_id,
    displayOrder:
      attempt.form_display_order !== null ? Number(attempt.form_display_order) : null,
    formRole: attempt.form_role,
    testNumber: attempt.test_number !== null ? Number(attempt.test_number) : null,
    totalTestsInTopic:
      attempt.total_tests_in_topic !== null ? Number(attempt.total_tests_in_topic) : null,
    topicTitle: attempt.topic_title,
    topicLearnerTitle: attempt.topic_learner_title,
    rawTitle: attempt.form_title,
  });

  const returnUrl = buildReturnUrl(attempt.topic_id, attempt.form_id, attempt.form_kind, {
    exam: options?.examCode,
    showExamParam: options?.showExamParam,
    isCourseOpen: options?.isCourseOpen,
  });
  const resultsUrl = attemptResultsHref(attempt.id);

  // Abandoned attempts strictly withhold all items, options, keys, rationales, and evidence.
  if (attempt.status === 'abandoned') {
    const abandonedDto: ActiveAttemptDetailDTO = {
      attemptId: attempt.id,
      learnerId: attempt.learner_id,
      formId: attempt.form_id,
      formKind: attempt.form_kind,
      topicId: attempt.topic_id,
      title: formattedTitle,
      description: attempt.form_description ?? '',
      pinnedContentReleaseId: attempt.pinned_content_release_id,
      status: 'abandoned',
      isPractice: Boolean(attempt.is_practice),
      startedAt: toIso(attempt.started_at) ?? new Date().toISOString(),
      expiresAt: toIso(attempt.expires_at),
      submittedAt: null,
      abandonedAt: toIso(attempt.abandoned_at),
      questionCount: 0,
      answeredCount: 0,
      flaggedCount: 0,
      returnUrl,
      resultsUrl,
      items: [],
    };
    assertNoSecretFields(abandonedDto, 'getAttemptForLearner(abandoned)');
    return abandonedDto;
  }

  // Explicitly select ONLY public columns — NEVER item_keys, rationales, or distractor_flaw_type!
  const [itemsRes, optionsRes, responsesRes, scenariosRes] = await Promise.all([
    pool.query<{
      item_position: number;
      item_id: string;
      item_revision_id: string;
      slot_id: string | null;
      scenario_id: string | null;
      pick_count: number | null;
      stem_markdown: string;
    }>(
      `SELECT
         ai.item_position,
         ai.item_id,
         ai.item_revision_id,
         ai.slot_id,
         ai.scenario_id,
         i.pick_count,
         i.stem_markdown
       FROM attempt_items ai
       JOIN items i
         ON i.content_release_id = $2
        AND i.item_id = ai.item_id
      WHERE ai.attempt_id = $1
      ORDER BY ai.item_position ASC`,
      [attempt.id, attempt.pinned_content_release_id]
    ),
    pool.query<{
      item_position: number;
      display_letter: DisplayLetter;
      option_id: string;
      display_order: number;
      text_markdown: string;
    }>(
      `SELECT
         ao.item_position,
         ao.display_letter,
         ao.option_id,
         ao.display_order,
         io.text_markdown
       FROM attempt_options ao
       JOIN attempt_items ai
         ON ai.attempt_id = ao.attempt_id
        AND ai.item_position = ao.item_position
       JOIN item_options io
         ON io.content_release_id = $2
        AND io.item_id = ai.item_id
        AND io.option_id = ao.option_id
      WHERE ao.attempt_id = $1
      ORDER BY ao.item_position ASC, ao.display_order ASC`,
      [attempt.id, attempt.pinned_content_release_id]
    ),
    pool.query<{
      item_position: number;
      selected_option_id: string | null;
      selected_option_ids: string[] | null;
      flagged: boolean;
      sequence_rev: number;
      updated_at: Date | string;
      answer_updated_at_ms: string | number | null;
      flag_updated_at_ms: string | number | null;
    }>(
      `SELECT item_position, selected_option_id, selected_option_ids, flagged, sequence_rev, updated_at,
              answer_updated_at_ms, flag_updated_at_ms
         FROM responses
        WHERE attempt_id = $1`,
      [attempt.id]
    ),
    attempt.form_kind === 'mock_exam'
      ? pool.query<{
          scenario_id: string;
          archetype: string;
          title: string;
          body_markdown: string;
          artifacts_json: Array<Record<string, unknown>>;
          display_order: number;
        }>(
          `SELECT scenario_id, archetype, title, body_markdown, artifacts_json, display_order
             FROM scenarios
            WHERE content_release_id = $1
              AND form_id = $2
            ORDER BY display_order ASC, scenario_id ASC`,
          [attempt.pinned_content_release_id, attempt.form_id]
        )
      : Promise.resolve({
          rows: [] as Array<{
            scenario_id: string;
            archetype: string;
            title: string;
            body_markdown: string;
            artifacts_json: Array<Record<string, unknown>>;
            display_order: number;
          }>,
        }),
  ]);

  const optionsByPosition = new Map<number, AttemptOptionDTO[]>();
  for (const opt of optionsRes.rows) {
    const pos = Number(opt.item_position);
    const list = optionsByPosition.get(pos) ?? [];
    list.push({
      displayLetter: opt.display_letter,
      optionId: opt.option_id,
      textMarkdown: opt.text_markdown,
      displayOrder: Number(opt.display_order),
    });
    optionsByPosition.set(pos, list);
  }

  const responseByPosition = new Map<
    number,
    {
      selectedOptionId: string | null;
      selectedOptionIds: string[] | null;
      flagged: boolean;
      sequenceRev: number;
      updatedAt: string | null;
      answerUpdatedAtMs: number | null;
      flagUpdatedAtMs: number | null;
    }
  >();
  for (const r of responsesRes.rows) {
    responseByPosition.set(Number(r.item_position), {
      selectedOptionId: r.selected_option_id,
      selectedOptionIds: normalizeOptionIdArray(r.selected_option_ids),
      flagged: Boolean(r.flagged),
      sequenceRev: Number(r.sequence_rev),
      updatedAt: toIso(r.updated_at),
      answerUpdatedAtMs:
        r.answer_updated_at_ms != null ? Number(r.answer_updated_at_ms) : null,
      flagUpdatedAtMs:
        r.flag_updated_at_ms != null ? Number(r.flag_updated_at_ms) : null,
    });
  }

  const items: AttemptItemDTO[] = itemsRes.rows.map((row) => {
    const pos = Number(row.item_position);
    const saved = responseByPosition.get(pos);
    const pickCount = normalizePickCount(row.pick_count);
    return {
      itemPosition: pos,
      itemId: row.item_id,
      itemRevisionId: row.item_revision_id,
      slotId: row.slot_id,
      scenarioId: row.scenario_id,
      pickCount,
      stemMarkdown: row.stem_markdown,
      options: optionsByPosition.get(pos) ?? [],
      response: saved ?? {
        selectedOptionId: null,
        selectedOptionIds: null,
        flagged: false,
        sequenceRev: 0,
        updatedAt: null,
        answerUpdatedAtMs: null,
        flagUpdatedAtMs: null,
      },
    };
  });

  const answeredCount = items.filter((item) =>
    item.pickCount !== null && item.pickCount !== undefined
      ? (item.response.selectedOptionIds?.length ?? 0) === item.pickCount
      : item.response.selectedOptionId !== null
  ).length;
  const flaggedCount = items.filter((i) => i.response.flagged).length;

  const scenarios: AttemptScenarioDTO[] | undefined =
    attempt.form_kind === 'mock_exam'
      ? scenariosRes.rows.map((s) => ({
          scenarioId: s.scenario_id,
          archetype: s.archetype,
          title: s.title,
          bodyMarkdown: s.body_markdown,
          artifacts: Array.isArray(s.artifacts_json) ? s.artifacts_json : [],
          displayOrder: Number(s.display_order),
        }))
      : undefined;

  const dto: ActiveAttemptDetailDTO = {
    attemptId: attempt.id,
    learnerId: attempt.learner_id,
    formId: attempt.form_id,
    formKind: attempt.form_kind,
    topicId: attempt.topic_id,
    title: formattedTitle,
    description: attempt.form_description ?? '',
    pinnedContentReleaseId: attempt.pinned_content_release_id,
    status: attempt.status,
    isPractice: Boolean(attempt.is_practice),
    startedAt: toIso(attempt.started_at) ?? new Date().toISOString(),
    expiresAt: toIso(attempt.expires_at),
    submittedAt: toIso(attempt.submitted_at),
    abandonedAt: toIso(attempt.abandoned_at),
    serverNow: now.toISOString(),
    questionCount: items.length,
    answeredCount,
    flaggedCount,
    returnUrl,
    resultsUrl,
    ...(scenarios ? { scenarios } : {}),
    items,
  };

  assertNoSecretFields(dto, 'getAttemptForLearner');
  return dto;
}

export type SaveAttemptResponseOutcome =
  | SaveResponseResultDTO
  | { ok: false; status: 400 | 404 | 409; error: string; message: string };

const MAX_ASSESSMENT_ITEM_POSITION = 10_000;

/**
 * Atomically saves a learner's pick and/or flag for a single item position.
 *
 * - When `answerUpdatedAtMs` / `flagUpdatedAtMs` are supplied (server-clock-adjusted
 *   click timestamps from the browser), last-clicked wins independently for answers
 *   and flags across tabs and computers, even if an older click arrives later.
 * - When timestamps are omitted (legacy callers), strictly monotonic per-item
 *   `sequence_rev` applies so out-of-order writes never roll back newer picks.
 * - Omitting `selectedOptionId` preserves existing answer state; omitting `flagged`
 *   preserves existing flag state.
 */
export async function saveAttemptResponse(params: {
  learnerId: string;
  attemptId: string;
  itemPosition: number;
  selectedOptionId?: string | null;
  selectedOptionIds?: string[] | null;
  flagged?: boolean;
  sequenceRev: number;
  answerUpdatedAtMs?: number;
  flagUpdatedAtMs?: number;
}): Promise<SaveAttemptResponseOutcome> {
  if (
    !Number.isInteger(params.itemPosition) ||
    params.itemPosition < 0 ||
    params.itemPosition > MAX_ASSESSMENT_ITEM_POSITION
  ) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_item_position',
      message: 'Invalid question position.',
    };
  }

  const hasSelectedOptionUpdate =
    params.selectedOptionIds !== undefined || params.selectedOptionId !== undefined;
  const hasFlagUpdate = params.flagged !== undefined;
  if (!hasSelectedOptionUpdate && !hasFlagUpdate) {
    return {
      ok: false,
      status: 400,
      error: 'empty_response_update',
      message: 'At least one of selectedOptionIds, selectedOptionId, or flagged must be provided.',
    };
  }
  const incomingFlagged = params.flagged ?? false;
  const usesClickTimestamps =
    params.answerUpdatedAtMs !== undefined || params.flagUpdatedAtMs !== undefined;

  return withLearnerSerializationLock(params.learnerId, async (client) => {
    const now = await resolveAuthoritativeTxNow(client);
    await runLazyAttemptExpiryHookInTx(client, params.learnerId, now);

    const attemptRes = await client.query<{
      id: string;
      status: AttemptStatus;
      expires_at: Date | string | null;
      pinned_content_release_id: string;
    }>(
      `SELECT id, status, expires_at, pinned_content_release_id
         FROM attempts
        WHERE id = $1
          AND learner_id = $2
        FOR UPDATE`,
      [params.attemptId, params.learnerId]
    );

    const attempt = attemptRes.rows[0];
    if (!attempt) {
      return {
        ok: false,
        status: 404,
        error: 'attempt_not_found',
        message: 'Attempt not found.',
      };
    }

    if (
      attempt.status === 'expired' ||
      (attempt.expires_at !== null &&
        new Date(attempt.expires_at).getTime() <= now.getTime())
    ) {
      return {
        ok: false,
        status: 409,
        error: 'attempt_expired',
        message: 'Time has expired and this attempt has been finalized.',
      };
    }

    if (attempt.status !== 'in_progress') {
      return {
        ok: false,
        status: 409,
        error: 'attempt_not_in_progress',
        message: `Attempt is already ${attempt.status} and can no longer be edited.`,
      };
    }

    const itemRes = await client.query<{
      item_position: number;
      item_id: string;
      pick_count: number | null;
    }>(
      `SELECT ai.item_position, ai.item_id, i.pick_count
         FROM attempt_items ai
         LEFT JOIN items i
           ON i.content_release_id = $3
          AND i.item_id = ai.item_id
        WHERE ai.attempt_id = $1
          AND ai.item_position = $2
        LIMIT 1`,
      [params.attemptId, params.itemPosition, attempt.pinned_content_release_id]
    );
    const attemptItem = itemRes.rows[0];
    if (!attemptItem) {
      return {
        ok: false,
        status: 404,
        error: 'item_not_found',
        message: `Question position ${params.itemPosition} not found in attempt.`,
      };
    }

    const pickCount = normalizePickCount(attemptItem.pick_count);
    const maxAllowedPicks = pickCount ?? 1;

    let incomingSelectedOptionId: string | null = null;
    let incomingSelectedOptionIds: string[] | null = null;

    if (hasSelectedOptionUpdate) {
      if (params.selectedOptionIds !== undefined) {
        // When both `selectedOptionIds` and `selectedOptionId` are sent, `selectedOptionIds`
        // takes precedence once schema-validated. `null` or `[]` clears both DB columns.
        if (params.selectedOptionIds === null || params.selectedOptionIds.length === 0) {
          incomingSelectedOptionId = null;
          incomingSelectedOptionIds = null;
        } else {
          const rawIds = params.selectedOptionIds;
          for (const id of rawIds) {
            if (typeof id !== 'string' || id.trim().length === 0 || id.length > 120) {
              return {
                ok: false,
                status: 400,
                error: 'invalid_option_id',
                message: 'Selected option does not belong to this question.',
              };
            }
          }
          if (new Set(rawIds).size !== rawIds.length) {
            return {
              ok: false,
              status: 400,
              error: 'duplicate_option_ids',
              message: 'Duplicate option IDs are not allowed.',
            };
          }
          if (rawIds.length > maxAllowedPicks) {
            return {
              ok: false,
              status: 400,
              error: 'too_many_options',
              message:
                pickCount !== null
                  ? `You can select at most ${pickCount} options for this question.`
                  : 'Only one option may be selected for this question.',
            };
          }

          const optRes = await client.query<{ option_id: string }>(
            `SELECT ao.option_id
               FROM attempt_options ao
               LEFT JOIN item_options io
                 ON io.content_release_id = $3
                AND io.item_id = $4
                AND io.option_id = ao.option_id
              WHERE ao.attempt_id = $1
                AND ao.item_position = $2
                AND ao.option_id = ANY($5::text[])
              ORDER BY COALESCE(io.display_order, ao.display_order) ASC, ao.option_id ASC`,
            [
              params.attemptId,
              params.itemPosition,
              attempt.pinned_content_release_id,
              attemptItem.item_id,
              rawIds,
            ]
          );

          if (optRes.rows.length !== rawIds.length) {
            return {
              ok: false,
              status: 400,
              error: 'invalid_option_id',
              message: 'Selected option does not belong to this question.',
            };
          }

          const authoredOrderIds = optRes.rows.map((r) => r.option_id);
          if (pickCount === null) {
            // Single-answer items ALWAYS keep `selected_option_ids = NULL`.
            incomingSelectedOptionId = authoredOrderIds[0];
            incomingSelectedOptionIds = null;
          } else {
            incomingSelectedOptionIds = authoredOrderIds;
            incomingSelectedOptionId = authoredOrderIds[0];
          }
        }
      } else if (params.selectedOptionId !== undefined) {
        if (params.selectedOptionId === null) {
          incomingSelectedOptionId = null;
          incomingSelectedOptionIds = null;
        } else {
          const optRes = await client.query<{ option_id: string }>(
            `SELECT option_id
               FROM attempt_options
              WHERE attempt_id = $1
                AND item_position = $2
                AND option_id = $3
              LIMIT 1`,
            [params.attemptId, params.itemPosition, params.selectedOptionId]
          );
          if (optRes.rows.length === 0) {
            return {
              ok: false,
              status: 400,
              error: 'invalid_option_id',
              message: 'Selected option does not belong to this question.',
            };
          }
          incomingSelectedOptionId = params.selectedOptionId;
          incomingSelectedOptionIds = pickCount !== null ? [params.selectedOptionId] : null;
        }
      }
    }

    const existingRes = await client.query<{
      selected_option_id: string | null;
      selected_option_ids: string[] | null;
      flagged: boolean;
      sequence_rev: number;
      updated_at: Date | string;
      answer_updated_at_ms: string | number | null;
      flag_updated_at_ms: string | number | null;
    }>(
      `SELECT selected_option_id, selected_option_ids, flagged, sequence_rev, updated_at,
              answer_updated_at_ms, flag_updated_at_ms
         FROM responses
        WHERE attempt_id = $1
          AND item_position = $2
        FOR UPDATE`,
      [params.attemptId, params.itemPosition]
    );

    const existing = existingRes.rows[0];
    const existingSelectedOptionIds = normalizeOptionIdArray(existing?.selected_option_ids);
    const existingRev = existing ? Number(existing.sequence_rev) : 0;
    const existingAnswerMs =
      existing?.answer_updated_at_ms != null
        ? Number(existing.answer_updated_at_ms)
        : existing &&
            (existing.selected_option_id !== null || existingSelectedOptionIds !== null)
          ? new Date(existing.updated_at).getTime()
          : null;
    const existingFlagMs =
      existing?.flag_updated_at_ms != null
        ? Number(existing.flag_updated_at_ms)
        : existing && existing.flagged
          ? new Date(existing.updated_at).getTime()
          : null;

    if (!usesClickTimestamps) {
      if (existing && params.sequenceRev <= existingRev) {
        return {
          ok: true,
          stale: true,
          itemPosition: params.itemPosition,
          selectedOptionId: existing.selected_option_id,
          selectedOptionIds: existingSelectedOptionIds,
          flagged: Boolean(existing.flagged),
          sequenceRev: existingRev,
          savedAt: toIso(existing.updated_at) ?? now.toISOString(),
          answerUpdatedAtMs: existingAnswerMs,
          flagUpdatedAtMs: existingFlagMs,
          serverNow: now.toISOString(),
        };
      }

      const nextSelectedOptionId = hasSelectedOptionUpdate
        ? incomingSelectedOptionId
        : (existing?.selected_option_id ?? null);
      const nextSelectedOptionIds = hasSelectedOptionUpdate
        ? incomingSelectedOptionIds
        : existingSelectedOptionIds;
      const nextFlagged = hasFlagUpdate ? incomingFlagged : Boolean(existing?.flagged);
      const nextAnswerMs = hasSelectedOptionUpdate
        ? now.getTime()
        : (existing?.answer_updated_at_ms != null ? Number(existing.answer_updated_at_ms) : null);
      const nextFlagMs = hasFlagUpdate
        ? now.getTime()
        : (existing?.flag_updated_at_ms != null ? Number(existing.flag_updated_at_ms) : null);

      const upsertRes = await client.query<{
        selected_option_id: string | null;
        selected_option_ids: string[] | null;
        flagged: boolean;
        sequence_rev: number;
        updated_at: Date | string;
        answer_updated_at_ms: string | number | null;
        flag_updated_at_ms: string | number | null;
      }>(
        `INSERT INTO responses (
           attempt_id, item_position, selected_option_id, selected_option_ids, flagged,
           sequence_rev, updated_at, answer_updated_at_ms, flag_updated_at_ms
         )
         VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $8, $9)
         ON CONFLICT (attempt_id, item_position) DO UPDATE
            SET selected_option_id = EXCLUDED.selected_option_id,
                selected_option_ids = EXCLUDED.selected_option_ids,
                flagged = EXCLUDED.flagged,
                sequence_rev = EXCLUDED.sequence_rev,
                updated_at = EXCLUDED.updated_at,
                answer_updated_at_ms = EXCLUDED.answer_updated_at_ms,
                flag_updated_at_ms = EXCLUDED.flag_updated_at_ms
         RETURNING selected_option_id, selected_option_ids, flagged, sequence_rev, updated_at,
                   answer_updated_at_ms, flag_updated_at_ms`,
        [
          params.attemptId,
          params.itemPosition,
          nextSelectedOptionId,
          nextSelectedOptionIds,
          nextFlagged,
          params.sequenceRev,
          now,
          nextAnswerMs,
          nextFlagMs,
        ]
      );

      await client.query(`UPDATE attempts SET updated_at = $2 WHERE id = $1`, [
        params.attemptId,
        now,
      ]);

      const saved = upsertRes.rows[0];
      return {
        ok: true,
        stale: false,
        itemPosition: params.itemPosition,
        selectedOptionId: saved.selected_option_id,
        selectedOptionIds: normalizeOptionIdArray(saved.selected_option_ids),
        flagged: Boolean(saved.flagged),
        sequenceRev: Number(saved.sequence_rev),
        savedAt: toIso(saved.updated_at) ?? now.toISOString(),
        answerUpdatedAtMs:
          saved.answer_updated_at_ms != null ? Number(saved.answer_updated_at_ms) : null,
        flagUpdatedAtMs:
          saved.flag_updated_at_ms != null ? Number(saved.flag_updated_at_ms) : null,
        serverNow: now.toISOString(),
      };
    }

    // Timestamp-based independent last-click-wins resolution for answer and flag.
    const incomingAnswerMs = hasSelectedOptionUpdate
      ? (params.answerUpdatedAtMs ?? now.getTime())
      : null;
    const incomingFlagMs = hasFlagUpdate
      ? (params.flagUpdatedAtMs ?? now.getTime())
      : null;

    const existingCanonicalSelection = canonicalSelectionForCompare(
      existing?.selected_option_id ?? null,
      existingSelectedOptionIds
    );
    const incomingCanonicalSelection = canonicalSelectionForCompare(
      incomingSelectedOptionId,
      incomingSelectedOptionIds
    );

    let answerAccepted = false;
    let answerIdempotent = false;
    if (hasSelectedOptionUpdate && incomingAnswerMs !== null) {
      if (existingAnswerMs === null || incomingAnswerMs > existingAnswerMs) {
        answerAccepted = true;
      } else if (
        incomingAnswerMs === existingAnswerMs &&
        sameOptionIdSelection(existingCanonicalSelection, incomingCanonicalSelection)
      ) {
        answerIdempotent = true;
      } else if (
        incomingAnswerMs === existingAnswerMs &&
        params.sequenceRev > existingRev
      ) {
        answerAccepted = true;
      }
    }

    let flagAccepted = false;
    let flagIdempotent = false;
    if (hasFlagUpdate && incomingFlagMs !== null) {
      if (existingFlagMs === null || incomingFlagMs > existingFlagMs) {
        flagAccepted = true;
      } else if (
        incomingFlagMs === existingFlagMs &&
        Boolean(existing?.flagged) === incomingFlagged
      ) {
        flagIdempotent = true;
      } else if (
        incomingFlagMs === existingFlagMs &&
        params.sequenceRev > existingRev
      ) {
        flagAccepted = true;
      }
    }

    const answerStale = hasSelectedOptionUpdate && !answerAccepted && !answerIdempotent;
    const flagStale = hasFlagUpdate && !flagAccepted && !flagIdempotent;
    const anyAccepted = answerAccepted || flagAccepted;

    if (!anyAccepted) {
      return {
        ok: true,
        stale: answerStale || flagStale,
        itemPosition: params.itemPosition,
        selectedOptionId: existing?.selected_option_id ?? null,
        selectedOptionIds: existingSelectedOptionIds,
        flagged: Boolean(existing?.flagged),
        sequenceRev: existingRev,
        savedAt: toIso(existing?.updated_at) ?? now.toISOString(),
        answerUpdatedAtMs:
          existing?.answer_updated_at_ms != null ? Number(existing.answer_updated_at_ms) : existingAnswerMs,
        flagUpdatedAtMs:
          existing?.flag_updated_at_ms != null ? Number(existing.flag_updated_at_ms) : existingFlagMs,
        serverNow: now.toISOString(),
      };
    }

    const nextSelectedOptionId = answerAccepted
      ? incomingSelectedOptionId
      : (existing?.selected_option_id ?? null);
    const nextSelectedOptionIds = answerAccepted
      ? incomingSelectedOptionIds
      : existingSelectedOptionIds;
    const nextFlagged = flagAccepted ? incomingFlagged : Boolean(existing?.flagged);
    const nextAnswerMs = answerAccepted
      ? incomingAnswerMs
      : (existing?.answer_updated_at_ms != null ? Number(existing.answer_updated_at_ms) : null);
    const nextFlagMs = flagAccepted
      ? incomingFlagMs
      : (existing?.flag_updated_at_ms != null ? Number(existing.flag_updated_at_ms) : null);
    const nextSequenceRev = existing
      ? Math.max(existingRev + 1, params.sequenceRev)
      : params.sequenceRev;

    const upsertRes = await client.query<{
      selected_option_id: string | null;
      selected_option_ids: string[] | null;
      flagged: boolean;
      sequence_rev: number;
      updated_at: Date | string;
      answer_updated_at_ms: string | number | null;
      flag_updated_at_ms: string | number | null;
    }>(
      `INSERT INTO responses (
         attempt_id, item_position, selected_option_id, selected_option_ids, flagged,
         sequence_rev, updated_at, answer_updated_at_ms, flag_updated_at_ms
       )
       VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $8, $9)
       ON CONFLICT (attempt_id, item_position) DO UPDATE
          SET selected_option_id = EXCLUDED.selected_option_id,
              selected_option_ids = EXCLUDED.selected_option_ids,
              flagged = EXCLUDED.flagged,
              sequence_rev = EXCLUDED.sequence_rev,
              updated_at = EXCLUDED.updated_at,
              answer_updated_at_ms = EXCLUDED.answer_updated_at_ms,
              flag_updated_at_ms = EXCLUDED.flag_updated_at_ms
       RETURNING selected_option_id, selected_option_ids, flagged, sequence_rev, updated_at,
                 answer_updated_at_ms, flag_updated_at_ms`,
      [
        params.attemptId,
        params.itemPosition,
        nextSelectedOptionId,
        nextSelectedOptionIds,
        nextFlagged,
        nextSequenceRev,
        now,
        nextAnswerMs,
        nextFlagMs,
      ]
    );

    await client.query(`UPDATE attempts SET updated_at = $2 WHERE id = $1`, [
      params.attemptId,
      now,
    ]);

    const saved = upsertRes.rows[0];
    return {
      ok: true,
      stale: answerStale || flagStale,
      itemPosition: params.itemPosition,
      selectedOptionId: saved.selected_option_id,
      selectedOptionIds: normalizeOptionIdArray(saved.selected_option_ids),
      flagged: Boolean(saved.flagged),
      sequenceRev: Number(saved.sequence_rev),
      savedAt: toIso(saved.updated_at) ?? now.toISOString(),
      answerUpdatedAtMs:
        saved.answer_updated_at_ms != null ? Number(saved.answer_updated_at_ms) : null,
      flagUpdatedAtMs:
        saved.flag_updated_at_ms != null ? Number(saved.flag_updated_at_ms) : null,
      serverNow: now.toISOString(),
    };
  });
}

export type AbandonAttemptOutcome =
  | {
      ok: true;
      attemptId: string;
      status: 'abandoned';
      returnUrl: string;
    }
  | { ok: false; status: 400 | 404 | 409; error: string; message: string };

/**
 * Explicitly confirmed abandonment of an active attempt.
 * Atomically releases the global `in_progress` lock, reveals ZERO keys/rationales/evidence,
 * and ensures the attempt never appears in history or Mastery.
 */
export async function abandonAttempt(params: {
  learnerId: string;
  attemptId: string;
  confirmed: boolean;
  isCourseOpen?: boolean;
  examCode?: ExamCode;
  showExamParam?: boolean;
}): Promise<AbandonAttemptOutcome> {
  if (params.confirmed !== true) {
    return {
      ok: false,
      status: 400,
      error: 'confirmation_required',
      message: 'Explicit confirmation (`confirmed: true`) is required to abandon an attempt.',
    };
  }

  const outcome = await withLearnerSerializationLock<AbandonAttemptOutcome>(
    params.learnerId,
    async (client) => {
      const now = await resolveAuthoritativeTxNow(client);
      await runLazyAttemptExpiryHookInTx(client, params.learnerId, now);

      const res = await client.query<{
        id: string;
        form_id: string;
        form_kind: AssessmentFormKind;
        topic_id: string | null;
        status: AttemptStatus;
        expires_at: Date | string | null;
      }>(
        `SELECT id, form_id, form_kind, topic_id, status, expires_at
           FROM attempts
          WHERE id = $1
            AND learner_id = $2
          FOR UPDATE`,
        [params.attemptId, params.learnerId]
      );

      const attempt = res.rows[0];
      if (!attempt) {
        return {
          ok: false,
          status: 404,
          error: 'attempt_not_found',
          message: 'Attempt not found.',
        };
      }

      const returnUrl = buildReturnUrl(attempt.topic_id, attempt.form_id, attempt.form_kind, {
        exam: params.examCode,
        showExamParam: params.showExamParam,
        isCourseOpen: params.isCourseOpen,
      });

      if (attempt.status === 'abandoned') {
        return {
          ok: true,
          attemptId: attempt.id,
          status: 'abandoned',
          returnUrl,
        };
      }

      if (
        attempt.status === 'expired' ||
        (attempt.expires_at !== null &&
          new Date(attempt.expires_at).getTime() <= now.getTime())
      ) {
        return {
          ok: false,
          status: 409,
          error: 'attempt_expired',
          message: 'Time has expired and this attempt has been finalized.',
        };
      }

      if (attempt.status !== 'in_progress') {
        return {
          ok: false,
          status: 409,
          error: 'attempt_already_finalized',
          message: `Cannot abandon an attempt that is already ${attempt.status}.`,
        };
      }

      await client.query(
        `UPDATE attempts
            SET status = 'abandoned',
                abandoned_at = $2,
                updated_at = $2
          WHERE id = $1`,
        [attempt.id, now]
      );

      return {
        ok: true,
        attemptId: attempt.id,
        status: 'abandoned',
        returnUrl,
      };
    }
  );

  assertNoSecretFields(outcome, 'abandonAttempt');
  return outcome;
}

export type SubmitAttemptOutcome =
  | {
      ok: true;
      attemptId: string;
      status: 'submitted' | 'expired';
      submittedAt: string;
      resultsUrl: string;
    }
  | { ok: false; status: 404 | 409; error: string; message: string };

/**
 * Atomically transitions an `in_progress` attempt to `submitted` (or `expired` if at/past
 * server `expires_at`), releasing the global unassisted lock cleanly, grading at $0, and
 * recording Mock Exam results / Task Statement review flags inside the exact same transaction.
 */
export async function submitAttempt(params: {
  learnerId: string;
  attemptId: string;
  calendarCtx?: import('@/lib/recall/calendar').ClientCalendarContext | null;
}): Promise<SubmitAttemptOutcome> {
  const outcome = await withLearnerSerializationLock<SubmitAttemptOutcome>(
    params.learnerId,
    async (client) => {
      const now = await resolveAuthoritativeTxNow(client);
      await runLazyAttemptExpiryHookInTx(client, params.learnerId, now);

      const res = await client.query<{
        id: string;
        form_id: string;
        form_kind: AssessmentFormKind;
        topic_id: string | null;
        pinned_content_release_id: string;
        status: AttemptStatus;
        is_practice: boolean;
        started_at: Date | string;
        expires_at: Date | string | null;
        submitted_at: Date | string | null;
        updated_at: Date | string | null;
      }>(
        `SELECT id, form_id, form_kind, topic_id, pinned_content_release_id, status,
                is_practice, started_at, expires_at, submitted_at, updated_at
           FROM attempts
          WHERE id = $1
            AND learner_id = $2
          FOR UPDATE`,
        [params.attemptId, params.learnerId]
      );

      const attempt = res.rows[0];
      if (!attempt) {
        return {
          ok: false,
          status: 404,
          error: 'attempt_not_found',
          message: 'Attempt not found.',
        };
      }

      const resultsUrl = `/attempts/${encodeURIComponent(attempt.id)}/results`;

      if (attempt.status === 'submitted' || attempt.status === 'expired') {
        // Ensure historic pre-0007 submitted attempts also have an immutable graded outcome.
        await ensureAttemptOutcomeInTx(client, {
          attemptId: attempt.id,
          learnerId: params.learnerId,
        });
        return {
          ok: true,
          attemptId: attempt.id,
          status: attempt.status,
          submittedAt:
            toIso(attempt.submitted_at ?? attempt.updated_at ?? attempt.started_at) ??
            now.toISOString(),
          resultsUrl,
        };
      }

      if (attempt.status !== 'in_progress') {
        return {
          ok: false,
          status: 409,
          error: 'attempt_not_in_progress',
          message: `Cannot submit an attempt with status "${attempt.status}".`,
        };
      }

      const expiresAtDate =
        attempt.expires_at !== null
          ? attempt.expires_at instanceof Date
            ? attempt.expires_at
            : new Date(attempt.expires_at)
          : null;
      const isExpiredNow =
        expiresAtDate !== null && expiresAtDate.getTime() <= now.getTime();
      const finalStatus: 'submitted' | 'expired' = isExpiredNow ? 'expired' : 'submitted';
      const finalizedAt = isExpiredNow && expiresAtDate ? expiresAtDate : now;

      await client.query(
        `UPDATE attempts
            SET status = $2,
                submitted_at = $3,
                updated_at = $4
          WHERE id = $1`,
        [attempt.id, finalStatus, finalizedAt, now]
      );

      const startedAtDate =
        attempt.started_at instanceof Date ? attempt.started_at : new Date(attempt.started_at);

      await gradeAttemptInTx(client, {
        attemptId: attempt.id,
        learnerId: params.learnerId,
        formId: attempt.form_id,
        formKind: attempt.form_kind,
        topicId: attempt.topic_id,
        pinnedContentReleaseId: attempt.pinned_content_release_id,
        startedAt: startedAtDate,
        finalizedAt,
        finalStatus,
        isPractice: Boolean(attempt.is_practice),
        calendarCtx: params.calendarCtx ?? null,
      });

      if (attempt.form_kind === 'mock_exam') {
        await recordMockResultAndReviewFlagsInTx(client, {
          attemptId: attempt.id,
          learnerId: params.learnerId,
          formId: attempt.form_id,
          pinnedContentReleaseId: attempt.pinned_content_release_id,
          finalizedAt,
          autoSubmittedOnExpiry: isExpiredNow,
        });
      } else if (attempt.form_kind === 'topic_test' && !attempt.is_practice) {
        await evaluateTopicTestReviewFlagClearanceInTx(client, {
          attemptId: attempt.id,
          learnerId: params.learnerId,
          finalizedAt,
        });
      }

      return {
        ok: true,
        attemptId: attempt.id,
        status: finalStatus,
        submittedAt: finalizedAt.toISOString(),
        resultsUrl,
      };
    }
  );

  assertNoSecretFields(outcome, 'submitAttempt');
  return outcome;
}
