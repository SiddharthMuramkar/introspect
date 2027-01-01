import { tool, type JSONValue, type Tool } from 'ai';
import { z } from 'zod';
import { joinPassage } from '@/lib/ai/prompt/sources-block';
import { foundPassages } from '@/lib/ai/source-budget';
import {
  filterCitationsForTurn,
  filterPassagesByAllowedCitations,
  isCitationAllowedForTurn,
} from '@/lib/ai/turn-sources';
import {
  getRememberedAttemptExamLinkContext,
  loadTeachingStepResolver,
} from '@/lib/assessments/grading';
import { deriveOutcomeItemMultiResponseFields } from '@/lib/assessments/multi-response';
import type {
  AssessmentFormKind,
  AttemptStatus,
  DisplayLetter,
  ResultsOptionDTO,
  ResultsTeachingStepDTO,
  ResultsVerifiedSourceRefDTO,
} from '@/lib/assessments/types';
import { normalizeExamCode } from '@/lib/content/exam-registry';
import { isAllowedIndexedCorpusUrl } from '@/lib/content/exam-url-policy';
import { activeReleaseForExam } from '@/lib/content/exam-visibility';
import type { DbQueryable } from '@/lib/content/projections';
import type { SourcePassagePart } from '@/lib/content/step-sources';
import {
  UNAVAILABLE_EXAM_SKILL_LABEL,
  isArchitectFoundationsExam,
} from '@/lib/course/learner-copy';
import { getDbPool } from '@/lib/db/pool';
import { TurnFencedError, upsertTutorSessionCitations } from '@/lib/db/tutor-sessions';
import { roundAccuracyPct } from '@/lib/mastery/types';
import type { SourceRef } from '@/lib/pinecone/client';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import { fetchLessonSources } from '@/lib/testing/adapters';
import { cleanNonAfSkillText, selectMockExamPreloadedItems } from './mock-triage';
import type {
  DebriefExtraToolHooks,
  DebriefFocusedScenarioDTO,
  DebriefPreloadedItemDTO,
  DebriefStrategy,
  LoadedDebriefSessionContext,
} from './types';

export type MockDebriefLoaderErrorCode =
  | 'attempt_scope_mismatch'
  | 'attempt_not_found'
  | 'attempt_in_progress'
  | 'attempt_abandoned'
  | 'invalid_item_selector'
  | 'item_not_found'
  | 'invalid_scenario_selector'
  | 'scenario_not_found';

export interface MockDebriefLoaderError {
  ok: false;
  status: 400 | 403 | 404 | 409;
  error: MockDebriefLoaderErrorCode;
  message: string;
}

export interface LoadAttemptItemSuccess {
  ok: true;
  attemptId: string;
  pinnedContentReleaseId: string;
  item: DebriefPreloadedItemDTO;
  scenario: DebriefFocusedScenarioDTO | null;
}

export type LoadAttemptItemResult = LoadAttemptItemSuccess | MockDebriefLoaderError;

export interface LoadScenarioMissesSuccess {
  ok: true;
  attemptId: string;
  pinnedContentReleaseId: string;
  scenario: DebriefFocusedScenarioDTO;
  score: {
    correctCount: number;
    totalCount: number;
    missedCount: number;
    unansweredCount: number;
    flaggedCount: number;
    accuracyPct: number;
  };
  missedItems: DebriefPreloadedItemDTO[];
  flaggedCorrectItems: DebriefPreloadedItemDTO[];
}

export type LoadScenarioMissesResult = LoadScenarioMissesSuccess | MockDebriefLoaderError;

interface VerifiedAttemptRow {
  id: string;
  learner_id: string;
  form_id: string;
  form_kind: AssessmentFormKind;
  pinned_content_release_id: string;
  exam_id: string;
  status: AttemptStatus;
}

interface RawPinnedOutcomeItemRow {
  item_position: number;
  item_id: string;
  item_revision_id: string;
  slot_id: string | null;
  domain_id: string;
  topic_id: string | null;
  primary_task_statement_id: string;
  primary_task_statement_title: string | null;
  primary_task_statement_learner_label: string | null;
  scenario_id: string | null;
  pick_count: number | null;
  selected_option_id: string | null;
  selected_option_ids: string[] | null;
  selected_display_letter: DisplayLetter | null;
  correct_option_id: string;
  correct_option_ids: string[] | null;
  correct_display_letter: DisplayLetter;
  is_correct: boolean;
  flagged: boolean;
  pinned_stem_markdown: string;
  pinned_options_json: ResultsOptionDTO[];
  pinned_explanation_summary: string;
  pinned_grading_source_refs_json: ResultsVerifiedSourceRefDTO[];
  raw_teaching_steps_json: unknown;
}

// Read through to_jsonb because the database may not have migration 0018/0024's columns yet.
const TEACHING_STEP_COLUMNS_SQL = `NULLIF(BTRIM(ts.title), '') AS primary_task_statement_title,
             NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS primary_task_statement_learner_label,
             i.pick_count,
             COALESCE(to_jsonb(i) -> 'teaching_steps_json', '[]'::jsonb) AS raw_teaching_steps_json`;
const TEACHING_STEP_JOINS_SQL = `JOIN attempts a
             ON a.id = aoi.attempt_id
            AND a.learner_id = aoi.learner_id
            AND a.status IN ('submitted', 'expired')
           LEFT JOIN task_statements ts
             ON ts.content_release_id = a.pinned_content_release_id
            AND ts.task_statement_id = aoi.primary_task_statement_id
           LEFT JOIN items i
             ON i.content_release_id = a.pinned_content_release_id
            AND i.item_id = aoi.item_id`;

interface RawScenarioRow {
  scenario_id: string;
  archetype: string;
  title: string;
  body_markdown: string;
  artifacts_json: Array<Record<string, unknown>>;
  display_order: number;
}

/**
 * Strictly validates that:
 * 1. If a tool caller passed an optional `requestedAttemptId`, it matches `boundAttemptId`
 *    derived from the server-resolved Debrief session (NEVER trusts arbitrary cross-attempt IDs).
 * 2. The bound attempt exists in Postgres and is owned by `learnerId` (404 otherwise).
 * 3. The bound attempt is strictly finalized (`submitted` or `expired`), rejecting `in_progress`
 *    (409) and `abandoned` (403) with zero data leaked.
 */
async function verifyOwnedFinalizedAttempt(params: {
  db: DbQueryable;
  learnerId: string;
  boundAttemptId: string;
  requestedAttemptId?: string | null;
}): Promise<{ ok: true; attempt: VerifiedAttemptRow } | MockDebriefLoaderError> {
  const cleanBoundId = params.boundAttemptId.trim();
  if (!cleanBoundId) {
    return {
      ok: false,
      status: 404,
      error: 'attempt_not_found',
      message: 'Attempt not found.',
    };
  }

  if (
    typeof params.requestedAttemptId === 'string' &&
    params.requestedAttemptId.trim().length > 0 &&
    params.requestedAttemptId.trim() !== cleanBoundId
  ) {
    return {
      ok: false,
      status: 403,
      error: 'attempt_scope_mismatch',
      message:
        'Access denied: this read-only loader is strictly scoped to the current Debrief session attempt.',
    };
  }

  const res = await params.db.query<VerifiedAttemptRow>(
    `SELECT a.id, a.learner_id, a.form_id, a.form_kind, a.pinned_content_release_id,
            cr.exam_id, a.status
       FROM attempts a
       JOIN content_releases cr
         ON cr.id = a.pinned_content_release_id
      WHERE a.id = $1
      LIMIT 1`,
    [cleanBoundId]
  );

  const attempt = res.rows[0];
  if (!attempt || attempt.learner_id !== params.learnerId) {
    return {
      ok: false,
      status: 404,
      error: 'attempt_not_found',
      message: 'Attempt not found.',
    };
  }

  if (attempt.status === 'in_progress') {
    return {
      ok: false,
      status: 409,
      error: 'attempt_in_progress',
      message: 'Items and rationales are unavailable while an attempt is still in progress.',
    };
  }

  if (attempt.status === 'abandoned') {
    return {
      ok: false,
      status: 403,
      error: 'attempt_abandoned',
      message: 'Abandoned attempts cannot be inspected and never reveal answer keys or rationales.',
    };
  }

  return { ok: true, attempt };
}

async function loadPinnedScenariosForAttempt(
  db: DbQueryable,
  pinnedContentReleaseId: string,
  formId: string
): Promise<DebriefFocusedScenarioDTO[]> {
  const res = await db.query<RawScenarioRow>(
    `SELECT scenario_id, archetype, title, body_markdown, artifacts_json, display_order
       FROM scenarios
      WHERE content_release_id = $1
        AND form_id = $2
      ORDER BY display_order ASC, scenario_id ASC`,
    [pinnedContentReleaseId, formId]
  );
  return res.rows.map((row, idx) => ({
    scenarioId: row.scenario_id,
    scenarioNumber: idx + 1,
    archetype: row.archetype,
    title: row.title,
    bodyMarkdown: row.body_markdown,
    artifacts: Array.isArray(row.artifacts_json) ? row.artifacts_json : [],
    displayOrder: Number(row.display_order),
  }));
}

function mapPinnedOutcomeRowToItem(
  row: RawPinnedOutcomeItemRow,
  scenarioById: Map<string, DebriefFocusedScenarioDTO>,
  resolveTeachingSteps: (rawRefs: unknown) => ResultsTeachingStepDTO[],
  attemptExamId: string
): DebriefPreloadedItemDTO {
  const teachingSteps = resolveTeachingSteps(row.raw_teaching_steps_json);
  const rawSources = Array.isArray(row.pinned_grading_source_refs_json)
    ? row.pinned_grading_source_refs_json
    : [];
  const examCode = normalizeExamCode(attemptExamId);
  const verifiedSources = rawSources.filter(
    (s) => s && typeof s.url === 'string' && isAllowedIndexedCorpusUrl(s.url, examCode)
  );
  const sc = row.scenario_id ? scenarioById.get(row.scenario_id) : undefined;
  const pos = Number(row.item_position);
  const officialSkillTitle = !isArchitectFoundationsExam(examCode)
    ? (cleanNonAfSkillText(
        row.primary_task_statement_title,
        row.primary_task_statement_id
      ) ??
        cleanNonAfSkillText(
          row.primary_task_statement_learner_label,
          row.primary_task_statement_id
        ) ??
        UNAVAILABLE_EXAM_SKILL_LABEL)
    : null;

  const pinnedOptions = Array.isArray(row.pinned_options_json) ? row.pinned_options_json : [];
  const multi = deriveOutcomeItemMultiResponseFields({
    rawPickCount: row.pick_count,
    rawSelectedOptionId: row.selected_option_id,
    rawSelectedOptionIds: row.selected_option_ids,
    rawSelectedDisplayLetter: row.selected_display_letter,
    rawCorrectOptionId: row.correct_option_id,
    rawCorrectOptionIds: row.correct_option_ids,
    rawCorrectDisplayLetter: row.correct_display_letter,
    pinnedOptions,
  });

  return {
    itemPosition: pos,
    questionNumber: pos + 1,
    itemId: row.item_id,
    itemRevisionId: row.item_revision_id,
    slotId: row.slot_id,
    domainId: row.domain_id,
    topicId: row.topic_id,
    primaryTaskStatementId: row.primary_task_statement_id,
    ...(officialSkillTitle ? { primaryTaskStatementTitle: officialSkillTitle } : {}),
    scenarioId: sc?.scenarioId ?? row.scenario_id ?? null,
    scenarioNumber: sc?.scenarioNumber ?? null,
    scenarioTitle: sc?.title ?? null,
    scenarioArchetype: sc?.archetype ?? null,
    pickCount: multi.pickCount,
    selectedOptionId: row.selected_option_id,
    selectedOptionIds: multi.selectedOptionIds,
    selectedDisplayLetter: row.selected_display_letter,
    selectedDisplayLetters: multi.selectedDisplayLetters,
    correctOptionId: row.correct_option_id,
    correctOptionIds: multi.correctOptionIds,
    correctDisplayLetter: row.correct_display_letter,
    correctDisplayLetters: multi.correctDisplayLetters,
    isCorrect: Boolean(row.is_correct),
    isUnanswered: multi.isUnanswered,
    flagged: Boolean(row.flagged),
    stemMarkdown: row.pinned_stem_markdown,
    options: pinnedOptions,
    explanationSummary: row.pinned_explanation_summary,
    sourceRefs: verifiedSources,
    ...(teachingSteps.length > 0 ? { teachingSteps } : {}),
  };
}

/**
 * Attempt-scoped read-only server loader for a single pinned question (stem, options,
 * learner pick, official pinned rationales, explanation summary, verified official sources,
 * and pinned Scenario context) from the learner's own submitted/expired attempt.
 */
export async function loadAttemptItemForDebrief(params: {
  learnerId: string;
  boundAttemptId: string;
  requestedAttemptId?: string | null;
  itemPosition?: number;
  questionNumber?: number;
  itemId?: string;
  isCourseOpen?: boolean;
  openLessonIds?: ReadonlySet<string> | null;
  showExamParam?: boolean;
  sharedLessonIds?: ReadonlySet<string> | null;
  db?: DbQueryable;
}): Promise<LoadAttemptItemResult> {
  const db = params.db ?? (await getDbPool());

  const verified = await verifyOwnedFinalizedAttempt({
    db,
    learnerId: params.learnerId,
    boundAttemptId: params.boundAttemptId,
    requestedAttemptId: params.requestedAttemptId,
  });
  if (!verified.ok) return verified;

  const { attempt } = verified;

  let resolvedPosition: number | null = null;
  if (typeof params.itemPosition === 'number' && Number.isInteger(params.itemPosition) && params.itemPosition >= 0) {
    resolvedPosition = params.itemPosition;
  } else if (
    typeof params.questionNumber === 'number' &&
    Number.isInteger(params.questionNumber) &&
    params.questionNumber >= 1
  ) {
    resolvedPosition = params.questionNumber - 1;
  }

  const cleanItemId = typeof params.itemId === 'string' ? params.itemId.trim() : '';
  if (resolvedPosition === null && !cleanItemId) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_item_selector',
      message: 'Specify questionNumber (1-indexed), itemPosition (0-indexed), or itemId.',
    };
  }

  const itemRes =
    resolvedPosition !== null
      ? await db.query<RawPinnedOutcomeItemRow>(
          `SELECT
             aoi.item_position,
             aoi.item_id,
             aoi.item_revision_id,
             aoi.slot_id,
             aoi.domain_id,
             aoi.topic_id,
             aoi.primary_task_statement_id,
             ai.scenario_id,
             aoi.selected_option_id,
             aoi.selected_option_ids,
             aoi.selected_display_letter,
             aoi.correct_option_id,
             aoi.correct_option_ids,
             aoi.correct_display_letter,
             aoi.is_correct,
             aoi.flagged,
             aoi.pinned_stem_markdown,
             aoi.pinned_options_json,
             aoi.pinned_explanation_summary,
             aoi.pinned_grading_source_refs_json,
             ${TEACHING_STEP_COLUMNS_SQL}
           FROM attempt_outcome_items aoi
           LEFT JOIN attempt_items ai
             ON ai.attempt_id = aoi.attempt_id
            AND ai.item_position = aoi.item_position
           ${TEACHING_STEP_JOINS_SQL}
          WHERE aoi.attempt_id = $1
            AND aoi.learner_id = $2
            AND aoi.item_position = $3
          LIMIT 1`,
          [attempt.id, params.learnerId, resolvedPosition]
        )
      : await db.query<RawPinnedOutcomeItemRow>(
          `SELECT
             aoi.item_position,
             aoi.item_id,
             aoi.item_revision_id,
             aoi.slot_id,
             aoi.domain_id,
             aoi.topic_id,
             aoi.primary_task_statement_id,
             ai.scenario_id,
             aoi.selected_option_id,
             aoi.selected_option_ids,
             aoi.selected_display_letter,
             aoi.correct_option_id,
             aoi.correct_option_ids,
             aoi.correct_display_letter,
             aoi.is_correct,
             aoi.flagged,
             aoi.pinned_stem_markdown,
             aoi.pinned_options_json,
             aoi.pinned_explanation_summary,
             aoi.pinned_grading_source_refs_json,
             ${TEACHING_STEP_COLUMNS_SQL}
           FROM attempt_outcome_items aoi
           LEFT JOIN attempt_items ai
             ON ai.attempt_id = aoi.attempt_id
            AND ai.item_position = aoi.item_position
           ${TEACHING_STEP_JOINS_SQL}
          WHERE aoi.attempt_id = $1
            AND aoi.learner_id = $2
            AND aoi.item_id = $3
          LIMIT 1`,
          [attempt.id, params.learnerId, cleanItemId]
        );

  const row = itemRes.rows[0];
  if (!row) {
    return {
      ok: false,
      status: 404,
      error: 'item_not_found',
      message: 'Requested question was not found in this submitted attempt.',
    };
  }

  const [scenarios, sameExamActive] = await Promise.all([
    loadPinnedScenariosForAttempt(
      db,
      attempt.pinned_content_release_id,
      attempt.form_id
    ),
    activeReleaseForExam(attempt.exam_id, db),
  ]);
  const scenarioById = new Map(scenarios.map((s) => [s.scenarioId, s]));
  const remembered =
    params.showExamParam === undefined && params.sharedLessonIds === undefined
      ? getRememberedAttemptExamLinkContext(params.learnerId, attempt.id)
      : null;
  const showExamParam = params.showExamParam ?? remembered?.showExamParam ?? false;
  const sharedLessonIds = params.sharedLessonIds ?? remembered?.sharedLessonIds ?? null;
  const baseResolveTeachingSteps = await loadTeachingStepResolver(db, {
    pinnedReleaseId: attempt.pinned_content_release_id,
    targetReleaseId: sameExamActive?.releaseId ?? attempt.pinned_content_release_id,
    rawRefs: [row.raw_teaching_steps_json],
    exam: normalizeExamCode(attempt.exam_id),
    showExamParam,
    isCourseOpen: params.isCourseOpen !== false,
    sharedLessonIds,
  });
  const resolveTeachingSteps = (rawRefs: unknown): ResultsTeachingStepDTO[] => {
    const steps = baseResolveTeachingSteps(rawRefs);
    if (params.isCourseOpen !== false) return steps;
    return params.openLessonIds
      ? steps.filter((step) => params.openLessonIds!.has(step.lessonId))
      : [];
  };
  const item = mapPinnedOutcomeRowToItem(row, scenarioById, resolveTeachingSteps, attempt.exam_id);
  const scenario = row.scenario_id ? scenarioById.get(row.scenario_id) ?? null : null;

  return {
    ok: true,
    attemptId: attempt.id,
    pinnedContentReleaseId: attempt.pinned_content_release_id,
    item,
    scenario,
  };
}

/**
 * Attempt-scoped read-only server loader returning a pinned Mock Exam Scenario and all
 * missed (plus optionally flagged-correct) items inside that Scenario from the learner's
 * own submitted/expired attempt.
 */
export async function loadScenarioMissesForDebrief(params: {
  learnerId: string;
  boundAttemptId: string;
  requestedAttemptId?: string | null;
  scenarioId?: string;
  scenarioNumber?: number;
  includeFlaggedCorrect?: boolean;
  isCourseOpen?: boolean;
  openLessonIds?: ReadonlySet<string> | null;
  showExamParam?: boolean;
  sharedLessonIds?: ReadonlySet<string> | null;
  db?: DbQueryable;
}): Promise<LoadScenarioMissesResult> {
  const db = params.db ?? (await getDbPool());

  const verified = await verifyOwnedFinalizedAttempt({
    db,
    learnerId: params.learnerId,
    boundAttemptId: params.boundAttemptId,
    requestedAttemptId: params.requestedAttemptId,
  });
  if (!verified.ok) return verified;

  const { attempt } = verified;

  const cleanScenarioId = typeof params.scenarioId === 'string' ? params.scenarioId.trim() : '';
  const hasScenarioNum =
    typeof params.scenarioNumber === 'number' &&
    Number.isInteger(params.scenarioNumber) &&
    params.scenarioNumber >= 1;

  if (!cleanScenarioId && !hasScenarioNum) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_scenario_selector',
      message: 'Specify scenarioId (e.g. mock1_s4) or scenarioNumber (1..4).',
    };
  }

  const scenarios = await loadPinnedScenariosForAttempt(
    db,
    attempt.pinned_content_release_id,
    attempt.form_id
  );
  const scenarioById = new Map(scenarios.map((s) => [s.scenarioId, s]));

  const targetScenario = cleanScenarioId
    ? scenarioById.get(cleanScenarioId) ?? null
    : scenarios.find((s) => s.scenarioNumber === params.scenarioNumber) ?? null;

  if (!targetScenario) {
    return {
      ok: false,
      status: 404,
      error: 'scenario_not_found',
      message: 'Requested Scenario was not found in this submitted attempt.',
    };
  }

  const rowsRes = await db.query<RawPinnedOutcomeItemRow>(
    `SELECT
       aoi.item_position,
       aoi.item_id,
       aoi.item_revision_id,
       aoi.slot_id,
       aoi.domain_id,
       aoi.topic_id,
       aoi.primary_task_statement_id,
       ai.scenario_id,
       aoi.selected_option_id,
       aoi.selected_option_ids,
       aoi.selected_display_letter,
       aoi.correct_option_id,
       aoi.correct_option_ids,
       aoi.correct_display_letter,
       aoi.is_correct,
       aoi.flagged,
       aoi.pinned_stem_markdown,
       aoi.pinned_options_json,
       aoi.pinned_explanation_summary,
       aoi.pinned_grading_source_refs_json,
       ${TEACHING_STEP_COLUMNS_SQL}
     FROM attempt_outcome_items aoi
     JOIN attempt_items ai
       ON ai.attempt_id = aoi.attempt_id
      AND ai.item_position = aoi.item_position
     ${TEACHING_STEP_JOINS_SQL}
    WHERE aoi.attempt_id = $1
      AND aoi.learner_id = $2
      AND ai.scenario_id = $3
    ORDER BY aoi.item_position ASC`,
    [attempt.id, params.learnerId, targetScenario.scenarioId]
  );

  const sameExamActive = await activeReleaseForExam(attempt.exam_id, db);
  const remembered =
    params.showExamParam === undefined && params.sharedLessonIds === undefined
      ? getRememberedAttemptExamLinkContext(params.learnerId, attempt.id)
      : null;
  const showExamParam = params.showExamParam ?? remembered?.showExamParam ?? false;
  const sharedLessonIds = params.sharedLessonIds ?? remembered?.sharedLessonIds ?? null;
  const baseResolveTeachingSteps = await loadTeachingStepResolver(db, {
    pinnedReleaseId: attempt.pinned_content_release_id,
    targetReleaseId: sameExamActive?.releaseId ?? attempt.pinned_content_release_id,
    rawRefs: rowsRes.rows.map((row) => row.raw_teaching_steps_json),
    exam: normalizeExamCode(attempt.exam_id),
    showExamParam,
    isCourseOpen: params.isCourseOpen !== false,
    sharedLessonIds,
  });
  const resolveTeachingSteps = (rawRefs: unknown): ResultsTeachingStepDTO[] => {
    const steps = baseResolveTeachingSteps(rawRefs);
    if (params.isCourseOpen !== false) return steps;
    return params.openLessonIds
      ? steps.filter((step) => params.openLessonIds!.has(step.lessonId))
      : [];
  };
  const allItems = rowsRes.rows.map((row) =>
    mapPinnedOutcomeRowToItem(row, scenarioById, resolveTeachingSteps, attempt.exam_id)
  );
  const totalCount = allItems.length;
  const correctCount = allItems.filter((i) => i.isCorrect).length;
  const missedItems = allItems.filter((i) => !i.isCorrect);
  const unansweredCount = allItems.filter((i) => i.isUnanswered).length;
  const flaggedCount = allItems.filter((i) => i.flagged).length;
  const includeFlaggedCorrect = params.includeFlaggedCorrect !== false;
  const flaggedCorrectItems = includeFlaggedCorrect
    ? allItems.filter((i) => i.isCorrect && i.flagged)
    : [];

  return {
    ok: true,
    attemptId: attempt.id,
    pinnedContentReleaseId: attempt.pinned_content_release_id,
    scenario: targetScenario,
    score: {
      correctCount,
      totalCount,
      missedCount: missedItems.length,
      unansweredCount,
      flaggedCount,
      accuracyPct: roundAccuracyPct(correctCount, totalCount),
    },
    missedItems,
    flaggedCorrectItems,
  };
}

type LoadedCitation = {
  citationIndex: number;
  handle: string;
  docTitle: string;
  headingPath: string;
};

/**
 * Best-effort citation hydration for lazily loaded items so verified `[n]` handles are
 * persisted into `citations` (stage='search_docs', preserving immutable `[1..k]` preload
 * indices) and surfaced to the Tutor immediately. Degrades honestly if Pinecone is down.
 */
async function hydrateCitationsForLoadedItems(
  context: LoadedDebriefSessionContext,
  items: DebriefPreloadedItemDTO[],
  hooks: DebriefExtraToolHooks | undefined,
  /** Gets the full text for the Tutor. The browser gets only the returned citations. */
  onText: (text: Map<number, SourcePassagePart[]>) => void
): Promise<LoadedCitation[]> {
  const exactRefs: SourceRef[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    for (const ref of item.sourceRefs) {
      const key = `${ref.refType}:${ref.refValue}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (ref.refType === 'section_key') {
        exactRefs.push({ type: 'section', sectionKey: ref.refValue });
      } else {
        exactRefs.push({ type: 'page', docSlug: ref.refValue });
      }
    }
  }
  if (exactRefs.length === 0) return [];

  try {
    const targetNamespace =
      hooks?.resolvedNamespace ||
      context.activeReleasePair?.pineconeNamespace ||
      context.session.pinnedCorpusNamespace;
    const corpusVersion =
      hooks?.resolvedCorpusVersion ||
      context.activeReleasePair?.corpusVersion ||
      context.session.pinnedCorpusNamespace;

    const resolvedExamCode = context.examCode ? normalizeExamCode(context.examCode) : 'ccar-f';
    const hasScenarios = context.mockMeta
      ? context.mockMeta.scenarios.length > 0
      : (context.debriefSummary.mockSummary?.scenarioBreakdown.length ?? 0) > 0;
    const enforcePart2 = resolvedExamCode !== 'ccar-f' || !hasScenarios;

    const fetched = await fetchLessonSources(exactRefs.slice(0, 8), {
      namespace: targetNamespace,
      maxChunks: 6,
      examCode: resolvedExamCode,
      ruTracking: { learnerId: context.session.learnerId },
    });
    const chunksToUpsert = enforcePart2
      ? fetched.chunks.filter((chunk) =>
          isCitationAllowedForTurn(
            {
              citationUrl: chunk.citationUrl,
              docSlug: chunk.docSlug,
              sectionKey: chunk.sectionKey,
            },
            { examCode: resolvedExamCode }
          )
        )
      : fetched.chunks;
    if (chunksToUpsert.length === 0) return [];

    const upserted = await upsertTutorSessionCitations(
      context.session.id,
      chunksToUpsert,
      'search_docs',
      corpusVersion,
      { fencedTurn: hooks?.fencedTurn }
    );
    const allowedResolved = enforcePart2
      ? upserted.resolvedByChunk.filter(({ citation }) =>
          isCitationAllowedForTurn(citation, { examCode: resolvedExamCode })
        )
      : upserted.resolvedByChunk;
    const allowedAllCitations = enforcePart2
      ? filterCitationsForTurn(upserted.allCitations, { examCode: resolvedExamCode })
      : upserted.allCitations;
    const allowedPassages = enforcePart2
      ? filterPassagesByAllowedCitations(upserted.passages, allowedAllCitations)
      : upserted.passages;
    hooks?.onCitationsUpdated?.(allowedAllCitations, allowedPassages);
    onText(
      hooks?.admitSources?.(foundPassages(allowedResolved, allowedPassages)) ?? new Map()
    );

    const seenIndices = new Set<number>();
    const citations: LoadedCitation[] = [];
    for (const { citation } of allowedResolved) {
      if (seenIndices.has(citation.index)) continue;
      seenIndices.add(citation.index);
      citations.push({
        citationIndex: citation.index,
        handle: `[${citation.index}]`,
        docTitle: citation.docTitle,
        headingPath: citation.headingPath,
      });
    }
    return citations;
  } catch (err) {
    if (err instanceof TurnFencedError) {
      hooks?.onTurnFenced?.();
      throw err;
    }
    console.warn(
      '[debrief/mock-tools] lazy citation hydration failed (degrading honestly):',
      normalizeRedactedErrorClass(err)
    );
    return [];
  }
}

/**
 * Builds the read-only attempt-scoped lazy-loader tools (`load_attempt_item` and
 * `load_scenario_misses`) strictly bound to the server-resolved `(learnerId, attemptId)`
 * of the current Mock Exam Debrief session.
 */
export function buildMockDebriefExtraTools(
  context: LoadedDebriefSessionContext,
  hooks?: DebriefExtraToolHooks
): Record<string, Tool> {
  const boundLearnerId = context.session.learnerId;
  const boundAttemptId = context.results.attemptId;
  const totalItems = Math.max(
    1,
    context.results.totalItems || context.debriefSummary.overallScore.totalItems || 60
  );
  const maxItemPosition = Math.max(0, totalItems - 1);
  const scenarioCount = context.mockMeta
    ? context.mockMeta.scenarios.length
    : (context.debriefSummary.mockSummary?.scenarioBreakdown.length ?? 0);
  const hasScenarios = scenarioCount > 0;
  const isCourseOpen = context.results.isCourseOpen !== false;
  const openLessonIds = !isCourseOpen
    ? new Set<string>([
        ...context.debriefSummary.recommendedLessons.map((l) => l.lessonId),
        ...(context.debriefSummary.recommendedSteps ?? []).map((s) => s.lessonId),
      ])
    : null;
  const textByCall = new Map<string, Map<number, SourcePassagePart[]>>();
  /** What a loader returned, for the Tutor: with the official text that isn't there yet. */
  const withText = (toolCallId: string, citations: LoadedCitation[]) =>
    citations.map((citation) => {
      const parts = textByCall.get(toolCallId)?.get(citation.citationIndex) ?? [];
      return parts.length > 0 ? { ...citation, loadedText: joinPassage(parts) } : citation;
    });

  const loadAttemptItemTool = tool({
    description: hasScenarios
      ? "Load a single pinned question (stem, options, learner selection, official pinned rationales, explanation summary, verified official sources, and pinned Scenario context) lazily from THIS learner's own submitted/expired Mock Exam attempt."
      : "Load a single pinned question (stem, options, learner selection, official pinned rationales, explanation summary, and verified official sources) lazily from THIS learner's own submitted/expired Mock Exam attempt.",
    inputSchema: z.object({
      attemptId: z
        .string()
        .max(120)
        .optional()
        .describe(
          'Optional attemptId guard. Must omit or match this Debrief session attemptId; cross-attempt IDs are rejected.'
        ),
      questionNumber: z
        .number()
        .int()
        .min(1)
        .max(totalItems)
        .optional()
        .describe(`1-indexed question number (1..${totalItems}).`),
      itemPosition: z
        .number()
        .int()
        .min(0)
        .max(maxItemPosition)
        .optional()
        .describe(`0-indexed item position (0..${maxItemPosition}).`),
      itemId: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe('Pinned item_id within this attempt.'),
    }),
    execute: async (input, { toolCallId }) => {
      if (hooks?.abortSignal?.aborted) {
        return {
          ok: false as const,
          denied: true,
          status: 499,
          error: 'turn_aborted',
          message: 'Debrief turn was stopped before loading the item.',
        };
      }
      const result = await loadAttemptItemForDebrief({
        learnerId: boundLearnerId,
        boundAttemptId,
        requestedAttemptId: input.attemptId,
        questionNumber: input.questionNumber,
        itemPosition: input.itemPosition,
        itemId: input.itemId,
        isCourseOpen,
        openLessonIds,
      });

      if (!result.ok) {
        return {
          ok: false as const,
          denied: true,
          status: result.status,
          error: result.error,
          message: result.message,
        };
      }

      const verifiedCitations = await hydrateCitationsForLoadedItems(
        context,
        [result.item],
        hooks,
        (text) => textByCall.set(toolCallId, text)
      );

      return {
        ok: true as const,
        attemptId: result.attemptId,
        pinnedContentReleaseId: result.pinnedContentReleaseId,
        item: result.item,
        scenario:
          hasScenarios && result.scenario
            ? {
                scenarioId: result.scenario.scenarioId,
                scenarioNumber: result.scenario.scenarioNumber,
                archetype: result.scenario.archetype,
                title: result.scenario.title,
                bodyMarkdown: result.scenario.bodyMarkdown.slice(0, 2400),
                artifacts: result.scenario.artifacts.slice(0, 4),
              }
            : null,
        verifiedCitations,
      };
    },
    toModelOutput: ({ toolCallId, output }) => ({
      type: 'json',
      value: (output.ok
        ? { ...output, verifiedCitations: withText(toolCallId, output.verifiedCitations) }
        : output) as JSONValue,
    }),
  });

  if (!hasScenarios) {
    return {
      load_attempt_item: loadAttemptItemTool,
    };
  }

  return {
    load_attempt_item: loadAttemptItemTool,

    load_scenario_misses: tool({
      description:
        "Load a pinned Mock Exam Scenario brief and all missed (plus optionally flagged-correct) questions in that Scenario lazily from THIS learner's own submitted/expired Mock Exam attempt.",
      inputSchema: z.object({
        attemptId: z
          .string()
          .max(120)
          .optional()
          .describe(
            'Optional attemptId guard. Must omit or match this Debrief session attemptId; cross-attempt IDs are rejected.'
          ),
        scenarioId: z
          .string()
          .min(1)
          .max(120)
          .optional()
          .describe('Pinned scenario_id from this Mock Exam (e.g. mock1_s4).'),
        scenarioNumber: z
          .number()
          .int()
          .min(1)
          .max(scenarioCount)
          .optional()
          .describe(`1-indexed Scenario number (1..${scenarioCount}).`),
        includeFlaggedCorrect: z
          .boolean()
          .default(true)
          .describe('Include flagged items answered correctly in this Scenario.'),
      }),
      execute: async (input, { toolCallId }) => {
        if (hooks?.abortSignal?.aborted) {
          return {
            ok: false as const,
            denied: true,
            status: 499,
            error: 'turn_aborted',
            message: 'Debrief turn was stopped before loading scenario misses.',
          };
        }
        const result = await loadScenarioMissesForDebrief({
          learnerId: boundLearnerId,
          boundAttemptId,
          requestedAttemptId: input.attemptId,
          scenarioId: input.scenarioId,
          scenarioNumber: input.scenarioNumber,
          includeFlaggedCorrect: input.includeFlaggedCorrect,
          isCourseOpen,
          openLessonIds,
        });

        if (!result.ok) {
          return {
            ok: false as const,
            denied: true,
            status: result.status,
            error: result.error,
            message: result.message,
          };
        }

        const loadedItems = [...result.missedItems, ...result.flaggedCorrectItems];
        const verifiedCitations = await hydrateCitationsForLoadedItems(
          context,
          loadedItems.slice(0, 6),
          hooks,
          (text) => textByCall.set(toolCallId, text)
        );

        return {
          ok: true as const,
          attemptId: result.attemptId,
          pinnedContentReleaseId: result.pinnedContentReleaseId,
          scenario: {
            scenarioId: result.scenario.scenarioId,
            scenarioNumber: result.scenario.scenarioNumber,
            archetype: result.scenario.archetype,
            title: result.scenario.title,
            bodyMarkdown: result.scenario.bodyMarkdown.slice(0, 2400),
            artifacts: result.scenario.artifacts.slice(0, 4),
          },
          score: result.score,
          missedItems: result.missedItems,
          flaggedCorrectItems: result.flaggedCorrectItems,
          verifiedCitations,
        };
      },
      toModelOutput: ({ toolCallId, output }) => {
        if (!output.ok) return { type: 'json', value: output };

        // The scenario overview covers every missed/flagged question. Retain the full
        // pinned revision and its rationales via the separate scoped item loader.
        const summarizeItem = (item: DebriefPreloadedItemDTO) => ({
          questionNumber: item.questionNumber,
          itemPosition: item.itemPosition,
          itemId: item.itemId,
          itemRevisionId: item.itemRevisionId,
          primaryTaskStatementId: item.primaryTaskStatementId,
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
          isUnanswered: item.isUnanswered,
          flagged: item.flagged,
          explanationExcerpt: item.explanationSummary.slice(0, 240),
          ...(item.teachingSteps
            ? { teachingSteps: item.teachingSteps.map(({ stepTitle, href }) => ({ stepTitle, href })) }
            : {}),
        });
        const { artifacts: _artifacts, ...scenario } = output.scenario;
        return {
          type: 'json',
          value: {
            ...output,
            scenario,
            missedItems: output.missedItems.map(summarizeItem),
            flaggedCorrectItems: output.flaggedCorrectItems.map(summarizeItem),
            verifiedCitations: withText(toolCallId, output.verifiedCitations),
            itemDetails: 'Use load_attempt_item for the exact pinned stem, options, rationales, and sources of any question.',
          },
        };
      },
    }),
  };
}

/**
 * Ticket #36 Mock Exam Debrief strategy:
 * - Preloads compact overall/domain/scenario triage + top recurring gap cluster (<= 6 items)
 *   instead of stuffing all 60 items into the initial prompt.
 * - Registers read-only attempt-scoped lazy loaders (`load_attempt_item`, `load_scenario_misses`).
 */
export const MOCK_EXAM_DEBRIEF_STRATEGY: DebriefStrategy = {
  formKind: 'mock_exam',
  selectPreloadedItems({ results, mockMeta, timeLimitMinutes, examCode }) {
    const selected = selectMockExamPreloadedItems({
      results,
      mockMeta: mockMeta ?? results.mockMeta ?? null,
      timeLimitMinutes,
      examCode,
    });
    return {
      items: selected.items,
      triageSummaryLines: selected.triageSummaryLines,
    };
  },
  buildExtraTools: buildMockDebriefExtraTools,
};
