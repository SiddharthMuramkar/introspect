import { resolveHydratedTaskStatementLabels } from '@/lib/assessments/grading';
import { normalizeScenarioArchetype } from '@/lib/assessments/scenario-labels';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveTutorTurnHint,
  AttemptScenarioDTO,
} from '@/lib/assessments/types';
import type {
  ExamContract,
  ExamContractPlannedMock,
} from '@/lib/content/exam-contracts';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  assertNoSecretFields,
  getActiveReleasePair,
  getCourseOutline,
  getPublicAssessmentForm,
  isPoolInstance,
  type CourseOutlineDTO,
  type DbQueryable,
} from '@/lib/content/projections';
import {
  loadCourseReleaseExamMeta,
  resolveExamCodeFromOutline,
  resolveExamContractForCourse,
} from '@/lib/course/exam-meta';
import {
  attemptResultsHref,
  courseHomeHref,
  mockBriefingHref,
  topicHref,
} from '@/lib/course/exam-urls';
import {
  formatActiveAttemptPlainTitle,
  formatLearnerTitle,
  formatMockExamName,
  formatTaskStatementPairedLine,
  isArchitectFoundationsExam,
} from '@/lib/course/learner-copy';
import {
  ensureOverdueAttemptsFinalized,
  getActiveAssessmentAttempt,
  resolveAuthoritativeTxNow,
} from '@/lib/db/learner-lock';
import {
  computeLearnerMastery,
  createNotStartedMastery,
  formatAccuracyPct,
  type LearnerMasterySnapshot,
} from '@/lib/mastery';
import { getOpenReviewFlagsForLearner } from './review-flags';
import type {
  MockAttemptKind,
  MockBriefingHistoryItemDTO,
  MockDomainBreakdownRowDTO,
  MockExamBriefingDTO,
  MockExamIndexDTO,
  MockExamSummaryDTO,
  MockFirstAttemptSummaryDTO,
  MockPracticeSummaryDTO,
  MockReadinessGapDTO,
  MockResultMetadataDTO,
  MockReviewSuggestionEventDTO,
  MockScenarioBreakdownRowDTO,
  OpenReviewFlagDTO,
} from './types';

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  return value instanceof Date ? value.toISOString() : String(value);
}

function toIsoNullable(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

interface RawMockResultRow {
  attempt_id: string;
  stable_form_id: string;
  form_id: string;
  attempt_kind: MockAttemptKind;
  auto_submitted_on_expiry: boolean;
  overall_correct: number;
  overall_total: number;
  overall_accuracy_pct: string;
  domain_breakdown_json: MockDomainBreakdownRowDTO[];
  scenario_breakdown_json: MockScenarioBreakdownRowDTO[];
  raised_task_statements_json: MockReviewSuggestionEventDTO[];
  cleared_task_statements_json: MockReviewSuggestionEventDTO[];
  recorded_at: Date | string;
}

export interface LearnerMockResultsSummaryByForm {
  firstAttemptByStableFormId: Map<string, MockFirstAttemptSummaryDTO>;
  practiceCountByStableFormId: Map<string, number>;
  latestPracticeByStableFormId: Map<string, MockPracticeSummaryDTO>;
  practicedScenarioArchetypes: string[];
  totalFirstAttempts: number;
  hasAnyMockResult: boolean;
}

interface RawMockResultSummaryWindowRow {
  attempt_id: string;
  stable_form_id: string;
  attempt_kind: MockAttemptKind;
  auto_submitted_on_expiry: boolean;
  overall_correct: number;
  overall_total: number;
  overall_accuracy_pct: string;
  domain_breakdown_json: MockDomainBreakdownRowDTO[] | null;
  recorded_at: Date | string;
  kind_count: number;
  practiced_archetypes: string[] | null;
}

const AF_DEFAULT_MOCK_DESCRIPTION =
  'Full-length timed mock exam without the Tutor across 4 enterprise scenarios.';

const FLAT_DEFAULT_MOCK_DESCRIPTION =
  'Full-length timed mock exam without the Tutor.';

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

function resolveMockDescriptionFallback(params: {
  examCode: ExamCode;
  scenarioCount: number;
  plannedDescription?: string | null;
  liveDescription?: string | null;
}): string {
  const planned = params.plannedDescription?.trim() ?? '';
  if (planned.length > 0) return planned;
  const live = params.liveDescription?.trim() ?? '';
  if (live.length > 0) return live;
  if (params.scenarioCount === 0) {
    return FLAT_DEFAULT_MOCK_DESCRIPTION;
  }
  return isArchitectFoundationsExam(params.examCode)
    ? AF_DEFAULT_MOCK_DESCRIPTION
    : FLAT_DEFAULT_MOCK_DESCRIPTION;
}

/**
 * Loads bounded per-form `mock_results` summaries for a learner scoped strictly to `examId`
 * (derived from `attempts.pinned_content_release_id -> content_releases.exam_id`), grouped
 * by `stable_form_id`, returning at most 1 `first_attempt` + 1 latest `practice` row (with
 * total practice count) per form, plus the distinct scenario archetypes practiced across all
 * submitted/expired mocks for that exam.
 */
export async function getLearnerMockResultsByForm(
  db: DbQueryable,
  learnerId: string,
  examId: ExamCode
): Promise<LearnerMockResultsSummaryByForm> {
  const normalizedExamId = examId.trim() as ExamCode;
  if (!normalizedExamId) {
    throw new Error('getLearnerMockResultsByForm requires a non-empty examId');
  }

  const res = await db.query<RawMockResultSummaryWindowRow>(
    `WITH ranked AS (
       SELECT
         mr.attempt_id,
         mr.stable_form_id,
         mr.attempt_kind,
         mr.auto_submitted_on_expiry,
         mr.overall_correct,
         mr.overall_total,
         mr.overall_accuracy_pct::text AS overall_accuracy_pct,
         CASE
           WHEN mr.attempt_kind = 'first_attempt' THEN mr.domain_breakdown_json
           ELSE NULL
         END AS domain_breakdown_json,
         mr.recorded_at,
         ROW_NUMBER() OVER (
           PARTITION BY mr.stable_form_id, mr.attempt_kind
           ORDER BY mr.recorded_at DESC, mr.attempt_id DESC
         ) AS rn,
         COUNT(*) OVER (
           PARTITION BY mr.stable_form_id, mr.attempt_kind
         )::int AS kind_count
       FROM mock_results mr
       JOIN attempts a ON a.id = mr.attempt_id
       JOIN content_releases cr ON cr.id = a.pinned_content_release_id
      WHERE mr.learner_id = $1
        AND cr.exam_id = $2
     ),
     practiced AS (
       SELECT DISTINCT elem ->> 'archetype' AS archetype
       FROM mock_results mr
       JOIN attempts a ON a.id = mr.attempt_id
       JOIN content_releases cr ON cr.id = a.pinned_content_release_id
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE
           WHEN jsonb_typeof(mr.scenario_breakdown_json) = 'array'
             THEN mr.scenario_breakdown_json
           ELSE '[]'::jsonb
         END
       ) AS elem
      WHERE mr.learner_id = $1
        AND cr.exam_id = $2
        AND elem ->> 'archetype' IS NOT NULL
     )
     SELECT
       r.attempt_id,
       r.stable_form_id,
       r.attempt_kind,
       r.auto_submitted_on_expiry,
       r.overall_correct,
       r.overall_total,
       r.overall_accuracy_pct,
       r.domain_breakdown_json,
       r.recorded_at,
       r.kind_count,
       (
         SELECT COALESCE(array_agg(p.archetype ORDER BY p.archetype), ARRAY[]::text[])
         FROM practiced p
       ) AS practiced_archetypes
     FROM ranked r
    WHERE r.rn = 1`,
    [learnerId, normalizedExamId]
  );

  const firstAttemptByStableFormId = new Map<string, MockFirstAttemptSummaryDTO>();
  const practiceCountByStableFormId = new Map<string, number>();
  const latestPracticeByStableFormId = new Map<string, MockPracticeSummaryDTO>();
  const practicedSet = new Set<string>();

  for (const row of res.rows) {
    if (Array.isArray(row.practiced_archetypes)) {
      for (const rawArchetype of row.practiced_archetypes) {
        const normalized = normalizeScenarioArchetype(rawArchetype);
        if (normalized) {
          practicedSet.add(normalized);
        }
      }
    }
    const resultsUrl = attemptResultsHref(row.attempt_id);
    const recordedAt = toIso(row.recorded_at);

    if (row.attempt_kind === 'first_attempt') {
      firstAttemptByStableFormId.set(row.stable_form_id, {
        attemptId: row.attempt_id,
        overallCorrect: Number(row.overall_correct),
        overallTotal: Number(row.overall_total),
        overallAccuracyPct: Number(row.overall_accuracy_pct),
        autoSubmittedOnExpiry: Boolean(row.auto_submitted_on_expiry),
        domainBreakdown: Array.isArray(row.domain_breakdown_json)
          ? row.domain_breakdown_json
          : [],
        recordedAt,
        resultsUrl,
      });
    } else {
      practiceCountByStableFormId.set(row.stable_form_id, Number(row.kind_count));
      latestPracticeByStableFormId.set(row.stable_form_id, {
        attemptId: row.attempt_id,
        overallCorrect: Number(row.overall_correct),
        overallTotal: Number(row.overall_total),
        overallAccuracyPct: Number(row.overall_accuracy_pct),
        autoSubmittedOnExpiry: Boolean(row.auto_submitted_on_expiry),
        recordedAt,
        resultsUrl,
      });
    }
  }

  return {
    firstAttemptByStableFormId,
    practiceCountByStableFormId,
    latestPracticeByStableFormId,
    practicedScenarioArchetypes: [...practicedSet].sort(),
    totalFirstAttempts: firstAttemptByStableFormId.size,
    hasAnyMockResult: res.rows.length > 0,
  };
}

/**
 * Builds the readiness gap list used on first attempts of Mock Exams:
 * - Merges the server exam contract's ordered Exam Domains with `outline.examDomains`
 *   (for non-`ccar-f` partial releases, unpublished areas stay not-started gaps so
 *   `allDomainsMastered` never flips true early)
 * - With no outline, reads domain fallback from the existing Mastery snapshot when no
 *   contract applies (or when the snapshot holds domains outside the contract), otherwise
 *   uses the exam's contract domains while reading live mastery from the snapshot
 * - Plus every currently `'open'` Task Statement review suggestion (`review_flags`)
 */
export function buildMockReadinessGaps(params: {
  outline: CourseOutlineDTO | null;
  masterySnapshot: LearnerMasterySnapshot | null;
  openReviewFlags: readonly OpenReviewFlagDTO[];
  examCode?: ExamCode;
  contract?: ExamContract | null;
  showExamParam?: boolean;
}): { allDomainsMastered: boolean; readinessGaps: MockReadinessGapDTO[] } {
  const { outline, masterySnapshot, openReviewFlags } = params;
  const effectiveExamCode: ExamCode =
    params.examCode ?? resolveExamCodeFromOutline(outline) ?? 'ccar-f';
  const contract =
    params.contract !== undefined
      ? params.contract
      : resolveExamContractForCourse(
          effectiveExamCode,
          outline?.course.examGuideVersion
        );
  const gaps: MockReadinessGapDTO[] = [];

  const liveDomainById = new Map(
    (outline?.examDomains ?? []).map((d) => [d.domainId, d])
  );
  const snapshotDomains = Object.values(masterySnapshot?.domainsById ?? {}).sort(
    (a, b) => a.displayOrder - b.displayOrder || a.domainId.localeCompare(b.domainId)
  );
  const requirePublishedContent =
    outline !== null &&
    (contract?.plannedMocks?.length ?? 0) === 0 &&
    effectiveExamCode !== 'ccar-f';

  const expectedDomains: ReadonlyArray<{
    domainId: string;
    title: string;
    requirePublishedContent: boolean;
  }> = (() => {
    if (outline !== null) {
      if (contract && contract.examDomains.length > 0) {
        return [...contract.examDomains]
          .sort(
            (a, b) =>
              a.displayOrder - b.displayOrder ||
              a.domainId.localeCompare(b.domainId)
          )
          .map((d) => ({
            domainId: d.domainId,
            title: d.title,
            requirePublishedContent,
          }));
      }
      return [...outline.examDomains]
        .sort(
          (a, b) =>
            a.displayOrder - b.displayOrder ||
            a.domainId.localeCompare(b.domainId)
        )
        .map((d) => ({
          domainId: d.domainId,
          title: d.title,
          requirePublishedContent,
        }));
    }

    if (snapshotDomains.length > 0) {
      const contractDomainIds = new Set(
        (contract?.examDomains ?? []).map((d) => d.domainId)
      );
      const snapshotOutsideContract = snapshotDomains.some(
        (d) => !contractDomainIds.has(d.domainId)
      );
      if (!contract || contract.examDomains.length === 0 || snapshotOutsideContract) {
        return snapshotDomains.map((d) => ({
          domainId: d.domainId,
          title: d.title,
          requirePublishedContent: false,
        }));
      }
    }

    if (contract && contract.examDomains.length > 0) {
      return [...contract.examDomains]
        .sort(
          (a, b) =>
            a.displayOrder - b.displayOrder ||
            a.domainId.localeCompare(b.domainId)
        )
        .map((d) => ({
          domainId: d.domainId,
          title: d.title,
          requirePublishedContent: false,
        }));
    }

    return snapshotDomains.map((d) => ({
      domainId: d.domainId,
      title: d.title,
      requirePublishedContent: false,
    }));
  })();

  let masteredCount = 0;

  for (const expected of expectedDomains) {
    const liveDomain = liveDomainById.get(expected.domainId);
    const hasPublishedTopics = Boolean(liveDomain && liveDomain.topics.length > 0);
    const domainMastery =
      expected.requirePublishedContent && !hasPublishedTopics
        ? createNotStartedMastery(0)
        : (masterySnapshot?.domainsById[expected.domainId] ?? createNotStartedMastery(0));

    if (domainMastery.band === 'mastered') {
      masteredCount += 1;
      continue;
    }

    const domainTopics = liveDomain?.topics ?? [];
    const targetTopic =
      domainTopics.find(
        (t) => masterySnapshot?.topicsById[t.topicId]?.band === 'needs_review'
      ) ??
      domainTopics.find(
        (t) => masterySnapshot?.topicsById[t.topicId]?.band !== 'mastered'
      ) ??
      domainTopics[0] ??
      null;

    const accuracyText =
      domainMastery.accuracyPct !== null
        ? ` (${formatAccuracyPct(domainMastery.accuracyPct)})`
        : '';

    // A Domain can score 80% or more and still not be Mastered, because some of its
    // Topic Tests are unanswered or one Topic is weak. "Below 80%" would then be false.
    const reachedTarget =
      domainMastery.coveredSlots > 0 &&
      domainMastery.correctSlots * 100 >= 80 * domainMastery.coveredSlots;
    const reason = !reachedTarget
      ? 'below 80% target'
      : domainMastery.coveredSlots < domainMastery.requiredSlots
        ? 'some Topic Tests still to take'
        : 'one Topic still needs review';

    gaps.push({
      kind: 'domain_below_mastered',
      id: expected.domainId,
      label: liveDomain?.title ?? expected.title,
      detail: `${domainMastery.bandLabel}${accuracyText} · ${reason}`,
      href: targetTopic
        ? topicHref(targetTopic.topicId)
        : courseHomeHref({
            exam: effectiveExamCode,
            showExamParam: Boolean(params.showExamParam),
          }),
      domainId: expected.domainId,
      topicId: targetTopic?.topicId ?? null,
      taskStatementId: null,
    });
  }

  for (const flag of openReviewFlags) {
    const gapLabel = isArchitectFoundationsExam(effectiveExamCode)
      ? `Exam objective ${flag.taskStatementId}: ${flag.taskStatementTitle}`
      : formatTaskStatementPairedLine({
          examId: effectiveExamCode,
          taskStatementId: flag.taskStatementId,
          title: flag.taskStatementTitle,
          learnerLabel: flag.learnerLabel,
        });
    gaps.push({
      kind: 'open_review_flag',
      id: `ts:${flag.taskStatementId}`,
      label: gapLabel,
      detail: `Review suggested (${flag.lastCorrect}/${flag.lastTotal} · ${formatAccuracyPct(
        flag.lastAccuracyPct
      )}) in ${formatLearnerTitle(flag.topicTitle)}`,
      href: flag.topicHref,
      domainId: flag.domainId,
      topicId: flag.topicId,
      taskStatementId: flag.taskStatementId,
    });
  }

  return {
    allDomainsMastered:
      expectedDomains.length > 0 && masteredCount === expectedDomains.length,
    readinessGaps: gaps,
  };
}

function isColdBaselineMockForm(
  contract: ExamContract | null | undefined,
  candidateIds: ReadonlyArray<string | null | undefined>
): boolean {
  const coldIds = contract?.coldBaselineFormIds ?? [];
  if (coldIds.length === 0) {
    return false;
  }
  return candidateIds.some((id) => Boolean(id && coldIds.includes(id)));
}

export function formatActiveAttemptForMocks(
  activeAttempt: ActiveAssessmentAttemptSummary | null,
  outline: CourseOutlineDTO | null
): ActiveAssessmentAttemptSummary | null {
  if (!activeAttempt) return null;
  const title = formatActiveAttemptPlainTitle(activeAttempt, outline);
  if (title === activeAttempt.title) {
    return activeAttempt;
  }
  return {
    ...activeAttempt,
    title,
  };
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
    startedAt: toIso(row.created_at),
  };
}

/**
 * Loads the `/mocks` index projection with the exam's Mock Exams, first-attempt scores
 * and per-Domain %, practice counts, readiness gaps, open review flags, and any active attempt.
 */
export async function getMockExamsIndexForLearner(
  db: DbQueryable,
  learnerId: string,
  options?: { releaseId?: string; examCode?: ExamCode; showExamParam?: boolean }
): Promise<MockExamIndexDTO> {
  // Always finalize overdue timed attempts FIRST so index reflects completed scores & flags
  await ensureOverdueAttemptsFinalized(learnerId, db);

  // Pin ONE active content_release_id before fanning out so reads are release-consistent.
  const lookupExamCode: ExamCode = options?.examCode ?? 'ccar-f';
  const activePair = options?.releaseId
    ? null
    : await getActiveReleasePair(db, lookupExamCode);
  const releaseId = options?.releaseId ?? activePair?.contentReleaseId;
  const releaseMeta = await loadCourseReleaseExamMeta(db, releaseId);
  const initialExamCode: ExamCode =
    options?.examCode ?? releaseMeta?.examCode ?? 'ccar-f';

  let [outline, activeAttempt, masterySnapshot, openReviewFlags, mockResultsSummary] =
    isPoolInstance(db)
      ? await Promise.all([
          releaseId ? getCourseOutline(db, releaseId, initialExamCode) : Promise.resolve(null),
          getActiveAssessmentAttempt(learnerId, db),
          computeLearnerMastery(db, learnerId, {
            ...(releaseId ? { contentReleaseId: releaseId } : {}),
            examId: initialExamCode,
          }),
          getOpenReviewFlagsForLearner(db, learnerId, releaseId ?? null, initialExamCode),
          getLearnerMockResultsByForm(db, learnerId, initialExamCode),
        ])
      : [
          releaseId ? await getCourseOutline(db, releaseId, initialExamCode) : null,
          await getActiveAssessmentAttempt(learnerId, db),
          await computeLearnerMastery(db, learnerId, {
            ...(releaseId ? { contentReleaseId: releaseId } : {}),
            examId: initialExamCode,
          }),
          await getOpenReviewFlagsForLearner(
            db,
            learnerId,
            releaseId ?? null,
            initialExamCode
          ),
          await getLearnerMockResultsByForm(db, learnerId, initialExamCode),
        ];

  const examCode: ExamCode =
    options?.examCode ??
    releaseMeta?.examCode ??
    resolveExamCodeFromOutline(outline) ??
    'ccar-f';
  if (examCode !== initialExamCode) {
    [masterySnapshot, openReviewFlags, mockResultsSummary] = isPoolInstance(db)
      ? await Promise.all([
          computeLearnerMastery(db, learnerId, {
            ...(releaseId ? { contentReleaseId: releaseId } : {}),
            examId: examCode,
          }),
          getOpenReviewFlagsForLearner(db, learnerId, releaseId ?? null, examCode),
          getLearnerMockResultsByForm(db, learnerId, examCode),
        ])
      : [
          await computeLearnerMastery(db, learnerId, {
            ...(releaseId ? { contentReleaseId: releaseId } : {}),
            examId: examCode,
          }),
          await getOpenReviewFlagsForLearner(db, learnerId, releaseId ?? null, examCode),
          await getLearnerMockResultsByForm(db, learnerId, examCode),
        ];
  }
  const contract = resolveExamContractForCourse(
    examCode,
    releaseMeta?.examGuideVersion ?? outline?.course.examGuideVersion
  );

  const { allDomainsMastered, readinessGaps } = buildMockReadinessGaps({
    outline,
    masterySnapshot,
    openReviewFlags,
    examCode,
    contract,
    showExamParam: options?.showExamParam,
  });

  const formattedActiveAttempt = formatActiveAttemptForMocks(activeAttempt, outline);

  const liveMocks = outline?.mockExams ?? [];
  const plannedMocks = contract?.plannedMocks ?? [];
  let mocks: MockExamSummaryDTO[];

  if (plannedMocks.length > 0) {
    const liveByStableId = new Map(liveMocks.map((m) => [m.stableFormId, m]));
    const liveByFormId = new Map(liveMocks.map((m) => [m.formId, m]));
    const liveByDisplayOrder = new Map(liveMocks.map((m) => [m.displayOrder, m]));

    mocks = plannedMocks.map((planned) => {
      const live =
        liveByStableId.get(planned.stableFormId) ??
        liveByFormId.get(planned.formId) ??
        liveByDisplayOrder.get(planned.displayOrder);
      const formId = live?.formId ?? planned.formId;
      const stableFormId = live?.stableFormId ?? planned.stableFormId;
      const timeLimitSeconds = live?.timeLimitSeconds ?? planned.timeLimitSeconds;
      const displayOrder = live?.displayOrder ?? planned.displayOrder;

      const firstAttempt =
        mockResultsSummary.firstAttemptByStableFormId.get(stableFormId) ?? null;
      const practiceCount =
        mockResultsSummary.practiceCountByStableFormId.get(stableFormId) ?? 0;
      const latestPracticeAttempt =
        mockResultsSummary.latestPracticeByStableFormId.get(stableFormId) ?? null;

      const formActiveAttempt =
        formattedActiveAttempt &&
        formattedActiveAttempt.formKind === 'mock_exam' &&
        formattedActiveAttempt.formId === formId
          ? formattedActiveAttempt
          : null;

      return {
        formId,
        stableFormId,
        title: formatMockExamName({
          displayOrder,
          stableFormId,
          formId,
          rawTitle: live?.title ?? planned.title,
        }),
        description: planned.description,
        displayOrder,
        timeLimitSeconds,
        timeLimitMinutes: Math.round(timeLimitSeconds / 60),
        scenarioCount: live ? live.scenarioCount : planned.scenarioCount,
        itemCount: live ? live.itemCount : planned.itemCount,
        scenarios: live?.scenarios ?? [],
        isPublished: Boolean(live && live.itemCount > 0),
        isColdBaselineForm: isColdBaselineMockForm(contract, [
          formId,
          stableFormId,
          planned.formId,
          planned.stableFormId,
        ]),
        href: mockBriefingHref(formId),
        unlocked: true,
        firstAttempt,
        practiceCount,
        latestPracticeAttempt,
        activeAttempt: formActiveAttempt,
      };
    });
  } else {
    const publishedLiveMocks = liveMocks
      .filter((m) => m.itemCount > 0)
      .sort(
        (a, b) =>
          a.displayOrder - b.displayOrder ||
          a.stableFormId.localeCompare(b.stableFormId) ||
          a.formId.localeCompare(b.formId)
      );
    const contractFallbackTimeLimitSeconds = contract
      ? contract.mockShape.timeLimitMinutes * 60
      : 7200;

    mocks = publishedLiveMocks.map((live) => {
      const timeLimitSeconds =
        live.timeLimitSeconds > 0
          ? live.timeLimitSeconds
          : contractFallbackTimeLimitSeconds;
      const firstAttempt =
        mockResultsSummary.firstAttemptByStableFormId.get(live.stableFormId) ??
        mockResultsSummary.firstAttemptByStableFormId.get(live.formId) ??
        null;
      const practiceCount =
        mockResultsSummary.practiceCountByStableFormId.get(live.stableFormId) ??
        mockResultsSummary.practiceCountByStableFormId.get(live.formId) ??
        0;
      const latestPracticeAttempt =
        mockResultsSummary.latestPracticeByStableFormId.get(live.stableFormId) ??
        mockResultsSummary.latestPracticeByStableFormId.get(live.formId) ??
        null;
      const formActiveAttempt =
        formattedActiveAttempt &&
        formattedActiveAttempt.formKind === 'mock_exam' &&
        (formattedActiveAttempt.formId === live.formId ||
          formattedActiveAttempt.formId === live.stableFormId)
          ? formattedActiveAttempt
          : null;
      return {
        formId: live.formId,
        stableFormId: live.stableFormId,
        title: formatMockExamName({
          displayOrder: live.displayOrder,
          stableFormId: live.stableFormId,
          formId: live.formId,
          rawTitle: live.title,
        }),
        description: resolveMockDescriptionFallback({
          examCode,
          scenarioCount: live.scenarioCount,
          liveDescription: live.description,
        }),
        displayOrder: live.displayOrder,
        timeLimitSeconds,
        timeLimitMinutes: Math.round(timeLimitSeconds / 60),
        scenarioCount: live.scenarioCount,
        itemCount: live.itemCount,
        scenarios: live.scenarios ?? [],
        isPublished: true,
        isColdBaselineForm: isColdBaselineMockForm(contract, [
          live.formId,
          live.stableFormId,
        ]),
        href: mockBriefingHref(live.formId),
        unlocked: true,
        firstAttempt,
        practiceCount,
        latestPracticeAttempt,
        activeAttempt: formActiveAttempt,
      };
    });
  }

  const domainPlainLines: Record<string, string> = {};
  const domainShortLabels: Record<string, string> = {};
  for (const domain of contract?.examDomains ?? []) {
    const plain = domain.plainLine?.trim() || domain.plainLabel?.trim();
    if (plain) {
      domainPlainLines[domain.domainId] = plain;
    }
    const short = domain.shortLabel?.trim();
    if (short) {
      domainShortLabels[domain.domainId] = short;
    }
  }
  const examDisplay = contract
    ? {
        examCode,
        shortName: contract.shortName,
        questionsPerMock: contract.mockShape.questionsPerMock,
        timeLimitMinutes: contract.mockShape.timeLimitMinutes,
        unscoredQuestions:
          typeof contract.unscoredQuestions === 'number'
            ? contract.unscoredQuestions
            : Math.max(
                0,
                contract.mockShape.questionsPerMock -
                  contract.mockShape.scoredQuestionsPerMock
              ),
        contractMockCount: contract.mockShape.mockExams,
        domainPlainLines,
        domainShortLabels,
      }
    : undefined;

  const dto: MockExamIndexDTO = {
    learnerId,
    contentReleaseId: releaseId ?? outline?.contentReleaseId ?? null,
    activeAttempt: formattedActiveAttempt,
    allDomainsMastered,
    readinessGaps,
    openReviewFlags,
    practicedScenarioArchetypes: mockResultsSummary.practicedScenarioArchetypes,
    ...(examDisplay ? { examDisplay } : {}),
    mocks,
  };

  assertNoSecretFields(dto, 'getMockExamsIndexForLearner');
  return dto;
}

/**
 * Loads the strictly read-only pre-start briefing for a single Mock Exam (`/mocks/[formId]`).
 * NEVER creates an `attempts` row or starts a timer!
 *
 * - Architect Foundations Mock Exam 1: `showReadinessWarning = false` (optional cold baseline)
 * - Other Mock Exams (first attempt): `showReadinessWarning = readinessGaps.length > 0`
 * - Retakes (`nextAttemptKind === 'practice'`): `showReadinessWarning = false`, clearly labeled Practice
 */
export async function getMockExamBriefingForLearner(
  db: DbQueryable,
  learnerId: string,
  formId: string,
  options?: { releaseId?: string; examCode?: ExamCode; showExamParam?: boolean }
): Promise<MockExamBriefingDTO | null> {
  const cleanFormId = formId.trim();
  if (!cleanFormId) return null;

  await ensureOverdueAttemptsFinalized(learnerId, db);
  const canParallelize = isPoolInstance(db);
  const lookupExamCode: ExamCode = options?.examCode ?? 'ccar-f';
  let releaseId = options?.releaseId;
  let now: Date;
  let releaseMeta: Awaited<ReturnType<typeof loadCourseReleaseExamMeta>>;
  if (releaseId) {
    if (canParallelize) {
      [now, releaseMeta] = await Promise.all([
        resolveAuthoritativeTxNow(db),
        loadCourseReleaseExamMeta(db, releaseId),
      ]);
    } else {
      now = await resolveAuthoritativeTxNow(db);
      releaseMeta = await loadCourseReleaseExamMeta(db, releaseId);
    }
  } else {
    const [activePair, resolvedNow] = canParallelize
      ? await Promise.all([
          getActiveReleasePair(db, lookupExamCode),
          resolveAuthoritativeTxNow(db),
        ])
      : [
          await getActiveReleasePair(db, lookupExamCode),
          await resolveAuthoritativeTxNow(db),
        ];
    releaseId = activePair?.contentReleaseId;
    now = resolvedNow;
    releaseMeta = await loadCourseReleaseExamMeta(db, releaseId);
  }

  const initialExamCode: ExamCode =
    options?.examCode ?? releaseMeta?.examCode ?? 'ccar-f';

  let [outline, directLiveForm, activeAttempt, activeTutorTurn, masterySnapshot, openReviewFlags] =
    canParallelize
      ? await Promise.all([
          releaseId ? getCourseOutline(db, releaseId, initialExamCode) : Promise.resolve(null),
          releaseId ? getPublicAssessmentForm(db, cleanFormId, releaseId) : Promise.resolve(null),
          getActiveAssessmentAttempt(learnerId, db),
          queryActiveTutorTurn(db, learnerId, now),
          computeLearnerMastery(db, learnerId, {
            ...(releaseId ? { contentReleaseId: releaseId } : {}),
            examId: initialExamCode,
          }),
          getOpenReviewFlagsForLearner(db, learnerId, releaseId ?? null, initialExamCode),
        ])
      : [
          releaseId ? await getCourseOutline(db, releaseId, initialExamCode) : null,
          releaseId ? await getPublicAssessmentForm(db, cleanFormId, releaseId) : null,
          await getActiveAssessmentAttempt(learnerId, db),
          await queryActiveTutorTurn(db, learnerId, now),
          await computeLearnerMastery(db, learnerId, {
            ...(releaseId ? { contentReleaseId: releaseId } : {}),
            examId: initialExamCode,
          }),
          await getOpenReviewFlagsForLearner(
            db,
            learnerId,
            releaseId ?? null,
            initialExamCode
          ),
        ];

  const examCode: ExamCode =
    options?.examCode ??
    releaseMeta?.examCode ??
    resolveExamCodeFromOutline(outline) ??
    'ccar-f';
  if (examCode !== initialExamCode) {
    [masterySnapshot, openReviewFlags] = canParallelize
      ? await Promise.all([
          computeLearnerMastery(db, learnerId, {
            ...(releaseId ? { contentReleaseId: releaseId } : {}),
            examId: examCode,
          }),
          getOpenReviewFlagsForLearner(db, learnerId, releaseId ?? null, examCode),
        ])
      : [
          await computeLearnerMastery(db, learnerId, {
            ...(releaseId ? { contentReleaseId: releaseId } : {}),
            examId: examCode,
          }),
          await getOpenReviewFlagsForLearner(db, learnerId, releaseId ?? null, examCode),
        ];
  }
  const contract = resolveExamContractForCourse(
    examCode,
    releaseMeta?.examGuideVersion ?? outline?.course.examGuideVersion
  );

  let liveForm = directLiveForm;
  let resolvedFormId: string;
  let resolvedStableFormId: string;
  let displayOrder: number;
  let timeLimitSeconds: number;
  let questionCount: number;
  let scenarioCount: number;
  let isPublished: boolean;
  let description: string;
  let rawTitle: string | undefined;

  const plannedMocks = contract?.plannedMocks ?? [];
  let matchedPlannedSlot: ExamContractPlannedMock | undefined;

  if (plannedMocks.length > 0) {
    const planned = plannedMocks.find(
      (m) => m.formId === cleanFormId || m.stableFormId === cleanFormId
    );

    if (!liveForm && planned && outline) {
      const matchedOutlineMock = outline.mockExams.find(
        (m) =>
          m.stableFormId === planned.stableFormId ||
          m.formId === planned.formId ||
          m.displayOrder === planned.displayOrder
      );
      if (matchedOutlineMock) {
        liveForm = await getPublicAssessmentForm(db, matchedOutlineMock.formId, releaseId);
      }
    }

    if ((!liveForm || liveForm.formKind !== 'mock_exam') && !planned) {
      return null;
    }

    resolvedFormId = liveForm?.formId ?? planned!.formId;
    resolvedStableFormId = liveForm?.stableFormId ?? planned!.stableFormId;
    displayOrder = liveForm?.displayOrder ?? planned!.displayOrder;
    timeLimitSeconds =
      liveForm?.timeLimitSeconds ??
      planned?.timeLimitSeconds ??
      (contract ? contract.mockShape.timeLimitMinutes * 60 : 7200);
    questionCount = liveForm ? liveForm.items.length : planned!.itemCount;
    scenarioCount = liveForm ? liveForm.scenarios.length : planned!.scenarioCount;
    isPublished = Boolean(liveForm && liveForm.items.length > 0);
    rawTitle = liveForm?.title ?? planned?.title;

    matchedPlannedSlot =
      planned ?? plannedMocks.find((m) => m.displayOrder === displayOrder);
    description = resolveMockDescriptionFallback({
      examCode,
      scenarioCount,
      plannedDescription: matchedPlannedSlot?.description,
      liveDescription: liveForm?.description,
    });
  } else {
    if (!liveForm && outline) {
      const matchedOutlineMock = outline.mockExams.find(
        (m) => m.formId === cleanFormId || m.stableFormId === cleanFormId
      );
      if (matchedOutlineMock) {
        liveForm = await getPublicAssessmentForm(db, matchedOutlineMock.formId, releaseId);
      }
    }

    if (!liveForm || liveForm.formKind !== 'mock_exam') {
      return null;
    }

    resolvedFormId = liveForm.formId;
    resolvedStableFormId = liveForm.stableFormId;
    displayOrder = liveForm.displayOrder;
    timeLimitSeconds =
      liveForm.timeLimitSeconds && liveForm.timeLimitSeconds > 0
        ? liveForm.timeLimitSeconds
        : contract
          ? contract.mockShape.timeLimitMinutes * 60
          : 7200;
    questionCount = liveForm.items.length;
    scenarioCount = liveForm.scenarios.length;
    isPublished = liveForm.items.length > 0;
    rawTitle = liveForm.title;
    description = resolveMockDescriptionFallback({
      examCode,
      scenarioCount,
      liveDescription: liveForm.description,
    });
  }

  const queryHistory = () =>
    db.query<{
      id: string;
      status: 'submitted' | 'expired';
      started_at: Date | string;
      submitted_at: Date | string | null;
      question_count: string;
      answered_count: string;
      correct_count: number | null;
      accuracy_pct: string | null;
      elapsed_seconds: number | null;
      attempt_kind: MockAttemptKind | null;
      auto_submitted_on_expiry: boolean | null;
    }>(
      `SELECT
         a.id,
         a.status,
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
         ao.elapsed_seconds,
         mr.attempt_kind,
         mr.auto_submitted_on_expiry
       FROM attempts a
       JOIN content_releases cr ON cr.id = a.pinned_content_release_id
       LEFT JOIN attempt_outcomes ao ON ao.attempt_id = a.id
       LEFT JOIN mock_results mr ON mr.attempt_id = a.id
      WHERE a.learner_id = $1
        AND a.form_kind = 'mock_exam'
        AND (a.form_id = $2 OR mr.stable_form_id = $3)
        AND a.status IN ('submitted', 'expired')
        AND cr.exam_id = $4
      ORDER BY COALESCE(a.submitted_at, a.started_at) DESC, a.id DESC
      LIMIT 30`,
      [learnerId, resolvedFormId, resolvedStableFormId, examCode]
    );

  const shouldCheckMultiResponse =
    Boolean(contract?.mockShape.allowsMultipleResponse) && Boolean(liveForm && isPublished);
  const queryHasMultiResponse = () =>
    shouldCheckMultiResponse && liveForm
      ? formHasActiveMultipleResponseItem(db, liveForm.contentReleaseId, liveForm.formId)
      : Promise.resolve(false);

  const [mockResultsSummary, historyRes, hasMultiResponseItems] = canParallelize
    ? await Promise.all([
        getLearnerMockResultsByForm(db, learnerId, examCode),
        queryHistory(),
        queryHasMultiResponse(),
      ])
    : [
        await getLearnerMockResultsByForm(db, learnerId, examCode),
        await queryHistory(),
        await queryHasMultiResponse(),
      ];

  const firstAttemptScore =
    mockResultsSummary.firstAttemptByStableFormId.get(resolvedStableFormId) ??
    (examCode !== 'ccar-f'
      ? (mockResultsSummary.firstAttemptByStableFormId.get(resolvedFormId) ?? null)
      : null);
  const practiceCount =
    mockResultsSummary.practiceCountByStableFormId.get(resolvedStableFormId) ??
    (examCode !== 'ccar-f'
      ? (mockResultsSummary.practiceCountByStableFormId.get(resolvedFormId) ?? 0)
      : 0);
  const nextAttemptKind: MockAttemptKind =
    firstAttemptScore === null ? 'first_attempt' : 'practice';
  const isColdBaselineForm = isColdBaselineMockForm(contract, [
    resolvedFormId,
    resolvedStableFormId,
    matchedPlannedSlot?.formId,
    matchedPlannedSlot?.stableFormId,
  ]);

  const { readinessGaps } = buildMockReadinessGaps({
    outline,
    masterySnapshot,
    openReviewFlags,
    examCode,
    contract,
    showExamParam: options?.showExamParam,
  });

  const showReadinessWarning =
    !isColdBaselineForm &&
    nextAttemptKind === 'first_attempt' &&
    readinessGaps.length > 0;

  const pastAttempts: MockBriefingHistoryItemDTO[] = historyRes.rows.map((row) => ({
    attemptId: row.id,
    status: row.status,
    startedAt: toIso(row.started_at),
    submittedAt: toIsoNullable(row.submitted_at),
    answeredCount: Number(row.answered_count),
    questionCount: Number(row.question_count),
    correctCount: row.correct_count !== null ? Number(row.correct_count) : null,
    accuracyPct: row.accuracy_pct !== null ? Number(row.accuracy_pct) : null,
    elapsedSeconds: row.elapsed_seconds !== null ? Number(row.elapsed_seconds) : null,
    resultsUrl: attemptResultsHref(row.id),
    attemptKind: row.attempt_kind ?? 'practice',
    autoSubmittedOnExpiry: Boolean(row.auto_submitted_on_expiry ?? row.status === 'expired'),
  }));

  const timeLimitMinutes = Math.round(timeLimitSeconds / 60);
  const formattedActiveAttempt = formatActiveAttemptForMocks(activeAttempt, outline);

  const basePolicySummary = `This mock exam has ${questionCount} questions and a strict ${timeLimitMinutes}-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.`;
  const unassistedPolicySummary = hasMultiResponseItems
    ? `${basePolicySummary} ${MULTIPLE_RESPONSE_BRIEFING_POLICY_SENTENCE}`
    : basePolicySummary;

  const dto: MockExamBriefingDTO = {
    formId: resolvedFormId,
    stableFormId: resolvedStableFormId,
    title: formatMockExamName({
      displayOrder,
      stableFormId: resolvedStableFormId,
      formId: resolvedFormId,
      rawTitle,
    }),
    description,
    displayOrder,
    questionCount,
    scenarioCount,
    timeLimitMinutes,
    timeLimitSeconds,
    timingPolicy: 'timed',
    unassistedPolicySummary,
    isPublished,
    isColdBaselineForm,
    nextAttemptKind,
    firstAttemptScore,
    practiceCount,
    showReadinessWarning,
    readinessGaps,
    pastAttempts,
    activeAttempt: formattedActiveAttempt,
    activeTutorTurn,
    serverNow: now.toISOString(),
  };

  assertNoSecretFields(dto, 'getMockExamBriefingForLearner');
  return dto;
}

/**
 * Loads Mock-specific immutable metadata (`first_attempt` vs `practice`, `autoSubmittedOnExpiry`,
 * per-Domain & per-Scenario breakdowns, pinned Scenarios, item->Scenario map, and
 * raised/cleared Task Statement review suggestions) for a finalized Mock Exam Results view.
 */
export async function getMockResultMetadataForAttempt(
  db: DbQueryable,
  learnerId: string,
  attemptId: string,
  pinnedContentReleaseId: string,
  formId: string
): Promise<MockResultMetadataDTO | null> {
  const queryMockResult = () =>
    db.query<RawMockResultRow>(
      `SELECT
         attempt_id,
         stable_form_id,
         form_id,
         attempt_kind,
         auto_submitted_on_expiry,
         overall_correct,
         overall_total,
         overall_accuracy_pct::text AS overall_accuracy_pct,
         domain_breakdown_json,
         scenario_breakdown_json,
         raised_task_statements_json,
         cleared_task_statements_json,
         recorded_at
       FROM mock_results
      WHERE attempt_id = $1
        AND learner_id = $2
      LIMIT 1`,
      [attemptId, learnerId]
    );
  const queryScenarios = () =>
    db.query<{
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
      [pinnedContentReleaseId, formId]
    );
  const queryAttemptItems = () =>
    db.query<{
      item_position: number;
      scenario_id: string | null;
      primary_task_statement_id: string | null;
      task_statement_title: string | null;
      task_statement_learner_label: string | null;
    }>(
      `SELECT ai.item_position,
              ai.scenario_id,
              i.primary_task_statement_id,
              NULLIF(BTRIM(ts.title), '') AS task_statement_title,
              NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS task_statement_learner_label
         FROM attempt_items ai
         LEFT JOIN items i
           ON i.content_release_id = $2
          AND i.item_id = ai.item_id
         LEFT JOIN task_statements ts
           ON ts.content_release_id = $2
          AND ts.task_statement_id = i.primary_task_statement_id
        WHERE ai.attempt_id = $1
        ORDER BY ai.item_position ASC`,
      [attemptId, pinnedContentReleaseId]
    );
  const queryPinnedTaskStatements = () =>
    db.query<{
      task_statement_id: string;
      title: string | null;
      learner_label: string | null;
    }>(
      `SELECT ts.task_statement_id,
              NULLIF(BTRIM(ts.title), '') AS title,
              NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS learner_label
         FROM task_statements ts
        WHERE ts.content_release_id = $1`,
      [pinnedContentReleaseId]
    );

  const [mrRes, scenariosRes, attemptItemsRes, pinnedTsRes, releaseMeta] = isPoolInstance(db)
    ? await Promise.all([
        queryMockResult(),
        queryScenarios(),
        queryAttemptItems(),
        queryPinnedTaskStatements(),
        loadCourseReleaseExamMeta(db, pinnedContentReleaseId),
      ])
    : [
        await queryMockResult(),
        await queryScenarios(),
        await queryAttemptItems(),
        await queryPinnedTaskStatements(),
        await loadCourseReleaseExamMeta(db, pinnedContentReleaseId),
      ];

  const row = mrRes.rows[0];
  if (!row) return null;

  const examCode: ExamCode = releaseMeta?.examCode ?? 'ccar-f';
  const isAf = isArchitectFoundationsExam(examCode);
  const contract = resolveExamContractForCourse(examCode, releaseMeta?.examGuideVersion);
  const unscoredQuestions = contract
    ? typeof contract.unscoredQuestions === 'number'
      ? contract.unscoredQuestions
      : Math.max(
          0,
          contract.mockShape.questionsPerMock - contract.mockShape.scoredQuestionsPerMock
        )
    : 0;

  const contractPlainLineByDomainId = new Map<string, string>();
  for (const domain of contract?.examDomains ?? []) {
    const plain = domain.plainLine?.trim() || domain.plainLabel?.trim() || '';
    if (plain) {
      contractPlainLineByDomainId.set(domain.domainId.trim().toLowerCase(), plain);
    }
  }

  const scenarios: AttemptScenarioDTO[] = scenariosRes.rows.map((s) => ({
    scenarioId: s.scenario_id,
    archetype: s.archetype,
    title: s.title,
    bodyMarkdown: s.body_markdown,
    artifacts: Array.isArray(s.artifacts_json) ? s.artifacts_json : [],
    displayOrder: Number(s.display_order),
  }));

  const pinnedTaskStatementsById = new Map<
    string,
    { title: string | null; learnerLabel: string | null }
  >();
  for (const ts of pinnedTsRes.rows) {
    pinnedTaskStatementsById.set(ts.task_statement_id, {
      title: ts.title?.trim() || null,
      learnerLabel: ts.learner_label?.trim() || null,
    });
  }

  const itemScenarioByPosition: Record<number, string | null> = {};
  for (const item of attemptItemsRes.rows) {
    itemScenarioByPosition[Number(item.item_position)] = item.scenario_id;
    if (item.primary_task_statement_id) {
      const existing = pinnedTaskStatementsById.get(item.primary_task_statement_id);
      const title = item.task_statement_title?.trim() || existing?.title || null;
      const learnerLabel =
        item.task_statement_learner_label?.trim() || existing?.learnerLabel || null;
      if (title || learnerLabel) {
        pinnedTaskStatementsById.set(item.primary_task_statement_id, {
          title,
          learnerLabel,
        });
      }
    }
  }

  const hydrateDomainRow = (
    domainRow: MockDomainBreakdownRowDTO
  ): MockDomainBreakdownRowDTO => {
    const storedPlainLine =
      typeof domainRow.plainLine === 'string' && domainRow.plainLine.trim().length > 0
        ? domainRow.plainLine.trim()
        : null;
    const resolvedPlainLine =
      storedPlainLine ??
      contractPlainLineByDomainId.get(domainRow.domainId.trim().toLowerCase()) ??
      null;
    if (resolvedPlainLine) {
      return { ...domainRow, plainLine: resolvedPlainLine };
    }
    const { plainLine: _omitted, ...rest } = domainRow;
    void _omitted;
    return rest;
  };

  const enrichSuggestionEvent = (
    ev: MockReviewSuggestionEventDTO
  ): MockReviewSuggestionEventDTO => {
    const pinnedTs = pinnedTaskStatementsById.get(ev.taskStatementId);
    const hydrated = resolveHydratedTaskStatementLabels({
      examId: examCode,
      taskStatementId: ev.taskStatementId,
      pinnedTitle: pinnedTs?.title ?? null,
      pinnedLearnerLabel: pinnedTs?.learnerLabel ?? null,
      storedTitle: ev.title,
      storedLearnerLabel: ev.learnerLabel,
    });
    if (isAf) {
      return hydrated.learnerLabel
        ? { ...ev, title: hydrated.title, learnerLabel: hydrated.learnerLabel }
        : { ...ev, title: hydrated.title };
    }
    return {
      ...ev,
      title: hydrated.title,
      learnerLabel: hydrated.learnerLabel,
    };
  };

  return {
    attemptId: row.attempt_id,
    stableFormId: row.stable_form_id,
    attemptKind: row.attempt_kind,
    isFirstAttempt: row.attempt_kind === 'first_attempt',
    isPractice: row.attempt_kind === 'practice',
    autoSubmittedOnExpiry: Boolean(row.auto_submitted_on_expiry),
    unscoredQuestions,
    ...(contract ? { questionsPerMock: contract.mockShape.questionsPerMock } : {}),
    ...(contract
      ? { examDomainCount: contract.examDomains.length }
      : isAf
        ? { examDomainCount: 5 }
        : {}),
    domainBreakdown: Array.isArray(row.domain_breakdown_json)
      ? row.domain_breakdown_json.map(hydrateDomainRow)
      : [],
    scenarioBreakdown: Array.isArray(row.scenario_breakdown_json)
      ? row.scenario_breakdown_json
      : [],
    scenarios,
    itemScenarioByPosition,
    reviewSuggestionsRaised: Array.isArray(row.raised_task_statements_json)
      ? row.raised_task_statements_json.map(enrichSuggestionEvent)
      : [],
    reviewSuggestionsCleared: Array.isArray(row.cleared_task_statements_json)
      ? row.cleared_task_statements_json.map(enrichSuggestionEvent)
      : [],
    recordedAt: toIso(row.recorded_at),
  };
}
