import type { PoolClient } from 'pg';
import { closeOpenFixRoundsForLearnerInTx } from '@/lib/assessments/fix-rounds';
import { activeReleaseForExam } from '@/lib/content/exam-visibility';
import type { DbQueryable } from '@/lib/content/projections';
import {
  resolveExamContractForCourse,
  safeNormalizeExamCode,
} from '@/lib/course/exam-meta';
import { topicHref } from '@/lib/course/exam-urls';
import {
  UNAVAILABLE_EXAM_SKILL_LABEL,
  isArchitectFoundationsExam,
  sanitizeHumanTitle,
} from '@/lib/course/learner-copy';
import { roundAccuracyPct } from '@/lib/mastery/types';
import type {
  MockAttemptKind,
  MockDomainBreakdownRowDTO,
  MockReviewSuggestionEventDTO,
  MockScenarioBreakdownRowDTO,
  OpenReviewFlagDTO,
} from './types';

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  return value instanceof Date ? value.toISOString() : String(value);
}

interface FallbackDomainMeta {
  code: string;
  title: string;
  weightPercent: number;
  displayOrder: number;
}

function lookupFallbackDomainMetaForExam(
  examId: string,
  domainId: string,
  examGuideVersion?: string | null
): FallbackDomainMeta | null {
  const normalizedExam = safeNormalizeExamCode(examId);
  if (!normalizedExam) return null;
  const contract = resolveExamContractForCourse(normalizedExam, examGuideVersion);
  if (!contract) return null;
  const match = contract.examDomains.find((d) => d.domainId === domainId);
  if (!match) return null;
  return {
    code: match.code?.trim() || `D${match.displayOrder}`,
    title: match.title,
    weightPercent: match.weightPercent,
    displayOrder: match.displayOrder,
  };
}

export interface RecordMockResultTxContext {
  attemptId: string;
  learnerId: string;
  formId: string;
  pinnedContentReleaseId: string;
  finalizedAt: Date;
  autoSubmittedOnExpiry: boolean;
}

export interface RecordMockResultTxOutcome {
  alreadyRecorded: boolean;
  attemptKind: MockAttemptKind;
  stableFormId: string;
  overallCorrect: number;
  overallTotal: number;
  overallAccuracyPct: number;
  domainBreakdown: MockDomainBreakdownRowDTO[];
  scenarioBreakdown: MockScenarioBreakdownRowDTO[];
  raisedEvents: MockReviewSuggestionEventDTO[];
  clearedEvents: MockReviewSuggestionEventDTO[];
}

interface RawGradedMockItemRow {
  item_position: number;
  domain_id: string;
  domain_title: string | null;
  domain_weight: number | null;
  domain_display_order: number | null;
  topic_id: string | null;
  topic_title: string | null;
  topic_learner_title: string | null;
  primary_task_statement_id: string;
  task_statement_title: string | null;
  task_statement_learner_label: string | null;
  task_statement_display_order: number | null;
  scenario_id: string | null;
  scenario_title: string | null;
  scenario_archetype: string | null;
  scenario_display_order: number | null;
  is_correct: boolean;
}

/**
 * Atomically records a finalized Mock Exam attempt into `mock_results` (preserving
 * at most ONE `first_attempt` per `(learner_id, stable_form_id)` separately from
 * unlimited `practice` retakes) and updates `review_flags` strictly on `first_attempt`
 * submissions/expiries (`ADR-0003`).
 *
 * Must be executed inside the caller's learner-row-locked Postgres transaction
 * immediately after `gradeAttemptInTx`. All queries run sequentially on `client`.
 */
export async function recordMockResultAndReviewFlagsInTx(
  client: PoolClient,
  ctx: RecordMockResultTxContext
): Promise<RecordMockResultTxOutcome> {
  // 1. Idempotency guard — never double-record or re-mutate review flags for the same attempt
  const existingRes = await client.query<{
    stable_form_id: string;
    attempt_kind: MockAttemptKind;
    overall_correct: number;
    overall_total: number;
    overall_accuracy_pct: string;
    domain_breakdown_json: MockDomainBreakdownRowDTO[];
    scenario_breakdown_json: MockScenarioBreakdownRowDTO[];
    raised_task_statements_json: MockReviewSuggestionEventDTO[];
    cleared_task_statements_json: MockReviewSuggestionEventDTO[];
  }>(
    `SELECT
       stable_form_id,
       attempt_kind,
       overall_correct,
       overall_total,
       overall_accuracy_pct::text AS overall_accuracy_pct,
       domain_breakdown_json,
       scenario_breakdown_json,
       raised_task_statements_json,
       cleared_task_statements_json
     FROM mock_results
    WHERE attempt_id = $1
    LIMIT 1`,
    [ctx.attemptId]
  );

  if (existingRes.rows.length > 0) {
    const row = existingRes.rows[0];
    return {
      alreadyRecorded: true,
      attemptKind: row.attempt_kind,
      stableFormId: row.stable_form_id,
      overallCorrect: Number(row.overall_correct),
      overallTotal: Number(row.overall_total),
      overallAccuracyPct: Number(row.overall_accuracy_pct),
      domainBreakdown: Array.isArray(row.domain_breakdown_json) ? row.domain_breakdown_json : [],
      scenarioBreakdown: Array.isArray(row.scenario_breakdown_json)
        ? row.scenario_breakdown_json
        : [],
      raisedEvents: Array.isArray(row.raised_task_statements_json)
        ? row.raised_task_statements_json
        : [],
      clearedEvents: Array.isArray(row.cleared_task_statements_json)
        ? row.cleared_task_statements_json
        : [],
    };
  }

  // 2. Resolve stable_form_id and exam_id for this Mock Exam form
  const formRes = await client.query<{ stable_form_id: string }>(
    `SELECT stable_form_id
       FROM assessment_forms
      WHERE content_release_id = $1
        AND form_id = $2
      LIMIT 1`,
    [ctx.pinnedContentReleaseId, ctx.formId]
  );
  const stableFormId = formRes.rows[0]?.stable_form_id ?? ctx.formId;

  const releaseExamRes = await client.query<{
    exam_id: string;
    exam_guide_version: string | null;
  }>(
    `SELECT cr.exam_id, c.exam_guide_version
       FROM content_releases cr
       LEFT JOIN courses c
         ON c.content_release_id = cr.id
      WHERE cr.id = $1
      LIMIT 1`,
    [ctx.pinnedContentReleaseId]
  );
  const examId = releaseExamRes.rows[0]?.exam_id ?? 'ccar-f';
  const examGuideVersion = releaseExamRes.rows[0]?.exam_guide_version ?? null;

  // 3. Determine first_attempt vs practice (serialized under learner row FOR UPDATE + partial unique index)
  const priorFirstRes = await client.query<{ attempt_id: string }>(
    `SELECT attempt_id
       FROM mock_results
      WHERE learner_id = $1
        AND stable_form_id = $2
        AND attempt_kind = 'first_attempt'
      LIMIT 1`,
    [ctx.learnerId, stableFormId]
  );
  const attemptKind: MockAttemptKind =
    priorFirstRes.rows.length === 0 ? 'first_attempt' : 'practice';

  // 4. Load frozen graded item outcomes with pinned Domain, Topic, Task Statement & Scenario metadata
  const gradedItemsRes = await client.query<RawGradedMockItemRow>(
    `SELECT
       aoi.item_position,
       aoi.domain_id,
       ed.title AS domain_title,
       ed.weight_percent AS domain_weight,
       ed.display_order AS domain_display_order,
       aoi.topic_id,
       t.title AS topic_title,
       NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title,
       aoi.primary_task_statement_id,
       ts.title AS task_statement_title,
       NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS task_statement_learner_label,
       ts.display_order AS task_statement_display_order,
       ai.scenario_id,
       s.title AS scenario_title,
       s.archetype AS scenario_archetype,
       s.display_order AS scenario_display_order,
       aoi.is_correct
     FROM attempt_outcome_items aoi
     LEFT JOIN attempt_items ai
       ON ai.attempt_id = aoi.attempt_id
      AND ai.item_position = aoi.item_position
     LEFT JOIN scenarios s
       ON s.content_release_id = $2
      AND s.scenario_id = ai.scenario_id
     LEFT JOIN exam_domains ed
       ON ed.content_release_id = $2
      AND ed.domain_id = aoi.domain_id
     LEFT JOIN courses c
       ON c.content_release_id = ed.content_release_id
      AND c.course_id = ed.course_id
     LEFT JOIN topics t
       ON t.content_release_id = $2
      AND t.topic_id = aoi.topic_id
     LEFT JOIN task_statements ts
       ON ts.content_release_id = $2
      AND ts.task_statement_id = aoi.primary_task_statement_id
    WHERE aoi.attempt_id = $1
    ORDER BY aoi.item_position ASC`,
    [ctx.attemptId, ctx.pinnedContentReleaseId]
  );

  const topicMapRes = await client.query<{
    task_statement_id: string;
    topic_id: string;
    topic_title: string;
    topic_learner_title: string | null;
  }>(
    `SELECT tts.task_statement_id, tts.topic_id, t.title AS topic_title,
            NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title
       FROM topic_task_statements tts
       JOIN topics t
         ON t.content_release_id = tts.content_release_id
        AND t.topic_id = tts.topic_id
       LEFT JOIN exam_domains ed
         ON ed.content_release_id = t.content_release_id
        AND ed.domain_id = t.domain_id
       LEFT JOIN courses c
         ON c.content_release_id = ed.content_release_id
        AND c.course_id = ed.course_id
       LEFT JOIN LATERAL (
         SELECT MIN(ord.ordinality)::int AS topic_study_rank
           FROM jsonb_array_elements_text(
             CASE
               WHEN jsonb_typeof(c.metadata_json->'topic_study_order') = 'array'
                 THEN c.metadata_json->'topic_study_order'
               ELSE '[]'::jsonb
             END
           ) WITH ORDINALITY AS ord(topic_id, ordinality)
          WHERE BTRIM(ord.topic_id) = t.topic_id
       ) tso ON TRUE
      WHERE tts.content_release_id = $1
      ORDER BY tso.topic_study_rank ASC NULLS LAST, t.display_order ASC, tts.display_order ASC`,
    [ctx.pinnedContentReleaseId]
  );
  // A Task Statement shared by several Topics belongs to the earliest one in `topic_study_order`
  // (guide `display_order` when the Course has no Study Order).
  const fallbackTopicByTs = new Map<
    string,
    { topicId: string; topicTitle: string; topicLearnerTitle: string | null }
  >();
  for (const r of topicMapRes.rows) {
    if (!fallbackTopicByTs.has(r.task_statement_id)) {
      fallbackTopicByTs.set(r.task_statement_id, {
        topicId: r.topic_id,
        topicTitle: r.topic_title,
        topicLearnerTitle: r.topic_learner_title,
      });
    }
  }

  const rows = gradedItemsRes.rows;
  const overallTotal = rows.length;
  if (overallTotal === 0) {
    throw new Error(
      `Cannot record mock_results for attempt "${ctx.attemptId}": no graded outcome items found.`
    );
  }
  const overallCorrect = rows.filter((r) => Boolean(r.is_correct)).length;
  const overallAccuracyPct = roundAccuracyPct(overallCorrect, overallTotal);

  // Per-Exam Domain aggregation
  const domainAgg = new Map<
    string,
    {
      domainId: string;
      code: string;
      title: string;
      weightPercent: number;
      displayOrder: number;
      correct: number;
      total: number;
    }
  >();

  // Per-Scenario aggregation
  const scenarioAgg = new Map<
    string,
    {
      scenarioId: string;
      title: string;
      archetype: string;
      displayOrder: number;
      correct: number;
      total: number;
    }
  >();

  // Per-Task Statement aggregation
  const tsAgg = new Map<
    string,
    {
      taskStatementId: string;
      title: string;
      learnerLabel: string | null;
      topicId: string;
      topicTitle: string;
      domainId: string;
      domainDisplayOrder: number;
      tsDisplayOrder: number;
      correct: number;
      total: number;
    }
  >();

  for (const row of rows) {
    const correct = Boolean(row.is_correct);
    const fallbackDomain = lookupFallbackDomainMetaForExam(
      examId,
      row.domain_id,
      examGuideVersion
    );
    const domainDisplayOrder =
      row.domain_display_order !== null
        ? Number(row.domain_display_order)
        : fallbackDomain?.displayOrder ?? 99;

    const existingDomain = domainAgg.get(row.domain_id);
    if (existingDomain) {
      existingDomain.total += 1;
      if (correct) existingDomain.correct += 1;
    } else {
      domainAgg.set(row.domain_id, {
        domainId: row.domain_id,
        code:
          fallbackDomain?.code ??
          (row.domain_display_order !== null
            ? `D${Number(row.domain_display_order)}`
            : row.domain_id.toUpperCase()),
        title: sanitizeHumanTitle(
          row.domain_title ?? fallbackDomain?.title,
          'Exam area',
          { forbiddenIds: [row.domain_id] }
        ),
        weightPercent:
          row.domain_weight !== null
            ? Number(row.domain_weight)
            : fallbackDomain?.weightPercent ?? 0,
        displayOrder: domainDisplayOrder,
        correct: correct ? 1 : 0,
        total: 1,
      });
    }

    if (row.scenario_id) {
      const existingScenario = scenarioAgg.get(row.scenario_id);
      if (existingScenario) {
        existingScenario.total += 1;
        if (correct) existingScenario.correct += 1;
      } else {
        const archetype = row.scenario_archetype?.trim();
        if (!archetype) {
          throw new Error(
            `Missing scenario archetype for scenario_id "${row.scenario_id}" in release "${ctx.pinnedContentReleaseId}"`
          );
        }
        scenarioAgg.set(row.scenario_id, {
          scenarioId: row.scenario_id,
          title: sanitizeHumanTitle(row.scenario_title, 'Scenario', {
            forbiddenIds: [row.scenario_id],
          }),
          archetype,
          displayOrder:
            row.scenario_display_order !== null ? Number(row.scenario_display_order) : 0,
          correct: correct ? 1 : 0,
          total: 1,
        });
      }
    }

    const fallbackTopic = fallbackTopicByTs.get(row.primary_task_statement_id);
    const resolvedTopicId = row.topic_id ?? fallbackTopic?.topicId ?? row.domain_id;
    const resolvedTopicTitle = sanitizeHumanTitle(
      row.topic_title ?? fallbackTopic?.topicTitle,
      'Topic',
      {
        learnerTitle: row.topic_title
          ? row.topic_learner_title
          : fallbackTopic?.topicLearnerTitle,
        forbiddenIds: [resolvedTopicId, row.domain_id],
      }
    );

    const existingTs = tsAgg.get(row.primary_task_statement_id);
    if (existingTs) {
      existingTs.total += 1;
      if (correct) existingTs.correct += 1;
    } else {
      const learnerLabel = row.task_statement_learner_label?.trim() || null;
      tsAgg.set(row.primary_task_statement_id, {
        taskStatementId: row.primary_task_statement_id,
        title:
          row.task_statement_title ?? `Exam objective ${row.primary_task_statement_id}`,
        learnerLabel,
        topicId: resolvedTopicId,
        topicTitle: resolvedTopicTitle,
        domainId: row.domain_id,
        domainDisplayOrder,
        tsDisplayOrder:
          row.task_statement_display_order !== null
            ? Number(row.task_statement_display_order)
            : 0,
        correct: correct ? 1 : 0,
        total: 1,
      });
    }
  }

  const domainBreakdown: MockDomainBreakdownRowDTO[] = [...domainAgg.values()]
    .sort((a, b) => {
      if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
      return a.domainId.localeCompare(b.domainId);
    })
    .map((d) => ({
      domainId: d.domainId,
      code: d.code,
      title: d.title,
      weightPercent: d.weightPercent,
      correct: d.correct,
      total: d.total,
      accuracyPct: roundAccuracyPct(d.correct, d.total),
      belowThreshold: d.correct * 100 < 80 * d.total,
    }));

  const scenarioBreakdown: MockScenarioBreakdownRowDTO[] = [...scenarioAgg.values()]
    .sort((a, b) => {
      if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
      return a.scenarioId.localeCompare(b.scenarioId);
    })
    .map((s) => ({
      scenarioId: s.scenarioId,
      title: s.title,
      archetype: s.archetype,
      displayOrder: s.displayOrder,
      correct: s.correct,
      total: s.total,
      accuracyPct: roundAccuracyPct(s.correct, s.total),
    }));

  const orderedTsList = [...tsAgg.values()].sort((a, b) => {
    if (a.domainDisplayOrder !== b.domainDisplayOrder) {
      return a.domainDisplayOrder - b.domainDisplayOrder;
    }
    if (a.tsDisplayOrder !== b.tsDisplayOrder) {
      return a.tsDisplayOrder - b.tsDisplayOrder;
    }
    return a.taskStatementId.localeCompare(b.taskStatementId);
  });

  // 5. Evaluate Task Statement review_flags STRICTLY on first_attempt (NEVER on Practice retakes!)
  const raisedEvents: MockReviewSuggestionEventDTO[] = [];
  const clearedEvents: MockReviewSuggestionEventDTO[] = [];

  if (attemptKind === 'first_attempt') {
    await closeOpenFixRoundsForLearnerInTx(client, ctx.learnerId, examId, ctx.finalizedAt);

    const openFlagsRes = await client.query<{
      task_statement_id: string;
      source_stable_form_id: string;
    }>(
      `SELECT rf.task_statement_id, rf.source_stable_form_id
         FROM review_flags rf
         JOIN attempts src_a
           ON src_a.id = rf.source_attempt_id
         JOIN content_releases src_cr
           ON src_cr.id = src_a.pinned_content_release_id
        WHERE rf.learner_id = $1
          AND rf.status = 'open'
          AND src_cr.exam_id = $2
        FOR UPDATE OF rf`,
      [ctx.learnerId, examId]
    );
    const openFlagsByTs = new Map(
      openFlagsRes.rows.map((r) => [r.task_statement_id, r.source_stable_form_id])
    );

    const toRaise: Array<{
      ts: (typeof orderedTsList)[number];
      accuracyPct: number;
      existingSourceStableFormId: string | undefined;
    }> = [];
    const toClear: Array<{
      ts: (typeof orderedTsList)[number];
      accuracyPct: number;
    }> = [];

    for (const ts of orderedTsList) {
      const accuracyPct = roundAccuracyPct(ts.correct, ts.total);
      const existingSourceStableFormId = openFlagsByTs.get(ts.taskStatementId);

      if (ts.correct * 100 < 80 * ts.total) {
        toRaise.push({ ts, accuracyPct, existingSourceStableFormId });
      } else if (
        existingSourceStableFormId !== undefined &&
        existingSourceStableFormId !== stableFormId
      ) {
        toClear.push({ ts, accuracyPct });
      }
    }

    if (toRaise.length > 0) {
      await client.query(
        `INSERT INTO review_flags (
           learner_id,
           task_statement_id,
           topic_id,
           domain_id,
           status,
           last_correct,
           last_total,
           last_accuracy_pct,
           source_attempt_id,
           source_stable_form_id,
           raised_at,
           cleared_at,
           cleared_by_attempt_id,
           updated_at
         )
         SELECT
           $1,
           v.task_statement_id,
           v.topic_id,
           v.domain_id,
           'open',
           v.last_correct,
           v.last_total,
           v.last_accuracy_pct,
           $2,
           $3,
           $4,
           NULL,
           NULL,
           $4
         FROM unnest(
           $5::text[],
           $6::text[],
           $7::text[],
           $8::int[],
           $9::int[],
           $10::numeric[]
         ) AS v(
           task_statement_id,
           topic_id,
           domain_id,
           last_correct,
           last_total,
           last_accuracy_pct
         )
         ON CONFLICT (learner_id, task_statement_id) DO UPDATE
           SET topic_id = EXCLUDED.topic_id,
               domain_id = EXCLUDED.domain_id,
               status = 'open',
               last_correct = EXCLUDED.last_correct,
               last_total = EXCLUDED.last_total,
               last_accuracy_pct = EXCLUDED.last_accuracy_pct,
               source_attempt_id = EXCLUDED.source_attempt_id,
               source_stable_form_id = EXCLUDED.source_stable_form_id,
               raised_at = EXCLUDED.raised_at,
               cleared_at = NULL,
               cleared_by_attempt_id = NULL,
               updated_at = EXCLUDED.updated_at`,
        [
          ctx.learnerId,
          ctx.attemptId,
          stableFormId,
          ctx.finalizedAt,
          toRaise.map((r) => r.ts.taskStatementId),
          toRaise.map((r) => r.ts.topicId),
          toRaise.map((r) => r.ts.domainId),
          toRaise.map((r) => r.ts.correct),
          toRaise.map((r) => r.ts.total),
          toRaise.map((r) => r.accuracyPct),
        ]
      );

      for (const { ts, accuracyPct, existingSourceStableFormId } of toRaise) {
        raisedEvents.push({
          taskStatementId: ts.taskStatementId,
          title: ts.title,
          ...(ts.learnerLabel ? { learnerLabel: ts.learnerLabel } : {}),
          topicId: ts.topicId,
          topicTitle: ts.topicTitle,
          domainId: ts.domainId,
          correct: ts.correct,
          total: ts.total,
          accuracyPct,
          action: existingSourceStableFormId !== undefined ? 'refreshed' : 'raised',
        });
      }
    }

    if (toClear.length > 0) {
      const clearedRes = await client.query<{ task_statement_id: string }>(
        `UPDATE review_flags rf
            SET status = 'cleared',
                last_correct = v.last_correct,
                last_total = v.last_total,
                last_accuracy_pct = v.last_accuracy_pct,
                cleared_at = $3,
                cleared_by_attempt_id = $4,
                updated_at = $3
           FROM unnest(
             $5::text[],
             $6::int[],
             $7::int[],
             $8::numeric[]
           ) AS v(
             task_statement_id,
             last_correct,
             last_total,
             last_accuracy_pct
           ),
           attempts src_a,
           content_releases src_cr
          WHERE rf.learner_id = $1
            AND rf.task_statement_id = v.task_statement_id
            AND rf.status = 'open'
            AND rf.source_stable_form_id <> $2
            AND src_a.id = rf.source_attempt_id
            AND src_cr.id = src_a.pinned_content_release_id
            AND src_cr.exam_id = $9
         RETURNING rf.task_statement_id`,
        [
          ctx.learnerId,
          stableFormId,
          ctx.finalizedAt,
          ctx.attemptId,
          toClear.map((c) => c.ts.taskStatementId),
          toClear.map((c) => c.ts.correct),
          toClear.map((c) => c.ts.total),
          toClear.map((c) => c.accuracyPct),
          examId,
        ]
      );

      const clearedSet = new Set(clearedRes.rows.map((r) => r.task_statement_id));
      for (const { ts, accuracyPct } of toClear) {
        if (clearedSet.has(ts.taskStatementId)) {
          clearedEvents.push({
            taskStatementId: ts.taskStatementId,
            title: ts.title,
            ...(ts.learnerLabel ? { learnerLabel: ts.learnerLabel } : {}),
            topicId: ts.topicId,
            topicTitle: ts.topicTitle,
            domainId: ts.domainId,
            correct: ts.correct,
            total: ts.total,
            accuracyPct,
            action: 'cleared',
          });
        }
      }
    }
  }

  // 6. Insert immutable mock_results row
  const insertRes = await client.query<{ attempt_id: string }>(
    `INSERT INTO mock_results (
       attempt_id,
       learner_id,
       stable_form_id,
       form_id,
       attempt_kind,
       auto_submitted_on_expiry,
       overall_correct,
       overall_total,
       overall_accuracy_pct,
       domain_breakdown_json,
       scenario_breakdown_json,
       raised_task_statements_json,
       cleared_task_statements_json,
       recorded_at
     )
     VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9,
       $10::jsonb, $11::jsonb, $12::jsonb, $13::jsonb, $14
     )
     ON CONFLICT (attempt_id) DO NOTHING
     RETURNING attempt_id`,
    [
      ctx.attemptId,
      ctx.learnerId,
      stableFormId,
      ctx.formId,
      attemptKind,
      ctx.autoSubmittedOnExpiry,
      overallCorrect,
      overallTotal,
      overallAccuracyPct,
      JSON.stringify(domainBreakdown),
      JSON.stringify(scenarioBreakdown),
      JSON.stringify(raisedEvents),
      JSON.stringify(clearedEvents),
      ctx.finalizedAt,
    ]
  );

  return {
    alreadyRecorded: insertRes.rows.length === 0,
    attemptKind,
    stableFormId,
    overallCorrect,
    overallTotal,
    overallAccuracyPct,
    domainBreakdown,
    scenarioBreakdown,
    raisedEvents,
    clearedEvents,
  };
}

/**
 * Evaluates open Task Statement review suggestions when a learner submits an unassisted
 * Topic Test: any Task Statement achieving >= 80% accuracy on that Topic Test clears
 * its open `review_flags` row (`ADR-0003`). Topic Tests never raise review flags.
 */
export async function evaluateTopicTestReviewFlagClearanceInTx(
  client: PoolClient,
  ctx: {
    attemptId: string;
    learnerId: string;
    finalizedAt: Date;
  }
): Promise<string[]> {
  const tsRes = await client.query<{
    primary_task_statement_id: string;
    exam_id: string;
    correct_count: string;
    total_count: string;
  }>(
    `SELECT
       aoi.primary_task_statement_id,
       cr.exam_id,
       count(*) FILTER (WHERE aoi.is_correct)::text AS correct_count,
       count(*)::text AS total_count
     FROM attempt_outcome_items aoi
     JOIN attempts a
       ON a.id = aoi.attempt_id
     JOIN content_releases cr
       ON cr.id = a.pinned_content_release_id
    WHERE aoi.attempt_id = $1
      AND aoi.learner_id = $2
      AND aoi.form_kind = 'topic_test'
      AND a.form_kind = 'topic_test'
      AND NOT a.is_practice
    GROUP BY aoi.primary_task_statement_id, cr.exam_id`,
    [ctx.attemptId, ctx.learnerId]
  );

  const attemptExamId = tsRes.rows[0]?.exam_id ?? null;
  if (!attemptExamId) {
    return [];
  }

  const qualifying: Array<{
    taskStatementId: string;
    correct: number;
    total: number;
    accuracyPct: number;
  }> = [];

  for (const row of tsRes.rows) {
    const correct = Number(row.correct_count);
    const total = Number(row.total_count);
    if (total <= 0) continue;

    // Exact integer check: >= 80% clears any open review suggestion for this Task Statement
    if (correct * 100 >= 80 * total) {
      qualifying.push({
        taskStatementId: row.primary_task_statement_id,
        correct,
        total,
        accuracyPct: roundAccuracyPct(correct, total),
      });
    }
  }

  if (qualifying.length === 0) {
    return [];
  }

  const upd = await client.query<{ task_statement_id: string }>(
    `UPDATE review_flags rf
        SET status = 'cleared',
            last_correct = v.last_correct,
            last_total = v.last_total,
            last_accuracy_pct = v.last_accuracy_pct,
            cleared_at = $2,
            cleared_by_attempt_id = $3,
            updated_at = $2
       FROM unnest(
         $4::text[],
         $5::int[],
         $6::int[],
         $7::numeric[]
       ) AS v(
         task_statement_id,
         last_correct,
         last_total,
         last_accuracy_pct
       ),
       attempts src_a,
       content_releases src_cr
      WHERE rf.learner_id = $1
        AND rf.task_statement_id = v.task_statement_id
        AND rf.status = 'open'
        AND src_a.id = rf.source_attempt_id
        AND src_cr.id = src_a.pinned_content_release_id
        AND src_cr.exam_id = $8
     RETURNING rf.task_statement_id`,
    [
      ctx.learnerId,
      ctx.finalizedAt,
      ctx.attemptId,
      qualifying.map((q) => q.taskStatementId),
      qualifying.map((q) => q.correct),
      qualifying.map((q) => q.total),
      qualifying.map((q) => q.accuracyPct),
      attemptExamId,
    ]
  );

  const clearedSet = new Set(upd.rows.map((r) => r.task_statement_id));
  return qualifying
    .filter((q) => clearedSet.has(q.taskStatementId))
    .map((q) => q.taskStatementId);
}

/**
 * Pure deterministic sorter for open Task Statement review suggestions:
 * 1. Most recently raised first (`raisedAt DESC`)
 * 2. Tie-broken by lowest `lastCorrect / lastTotal` accuracy (exact rational comparison)
 * 3. Deterministic `taskStatementId ASC`
 */
export function sortOpenReviewFlags(flags: readonly OpenReviewFlagDTO[]): OpenReviewFlagDTO[] {
  return [...flags].sort((a, b) => {
    const timeA = Date.parse(a.raisedAt);
    const timeB = Date.parse(b.raisedAt);
    if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
      return timeB - timeA;
    }
    const isoCmp = b.raisedAt.localeCompare(a.raisedAt);
    if (isoCmp !== 0) return isoCmp;

    // Exact rational comparison: lowest accuracy (lastCorrect / lastTotal) first
    const ratioDiff = a.lastCorrect * b.lastTotal - b.lastCorrect * a.lastTotal;
    if (ratioDiff !== 0) return ratioDiff;

    return a.taskStatementId.localeCompare(b.taskStatementId);
  });
}

/**
 * Loads all currently `'open'` Task Statement review suggestions for a learner in `examId`,
 * filtered via `source_attempt_id -> attempts -> content_releases.exam_id`, enriched with
 * release titles via `LEFT JOIN` (never dropping saved suggestions lacking a release title),
 * and sorted per Course Home priority rules.
 */
export async function getOpenReviewFlagsForLearner(
  db: DbQueryable,
  learnerId: string,
  contentReleaseId: string | null | undefined,
  examId: string
): Promise<OpenReviewFlagDTO[]> {
  const normalizedExamId = examId.trim();
  if (!normalizedExamId) {
    throw new Error('getOpenReviewFlagsForLearner requires a non-empty examId');
  }

  let targetReleaseId: string | null;
  if (contentReleaseId !== undefined) {
    targetReleaseId = contentReleaseId;
  } else {
    const active = await activeReleaseForExam(normalizedExamId, db);
    targetReleaseId = active?.releaseId ?? null;
  }

  const res = await db.query<{
    task_statement_id: string;
    topic_id: string;
    domain_id: string;
    last_correct: number;
    last_total: number;
    last_accuracy_pct: string;
    source_attempt_id: string;
    source_stable_form_id: string;
    raised_at: Date | string;
    task_statement_title: string | null;
    task_statement_learner_label: string | null;
    topic_title: string | null;
    topic_learner_title: string | null;
    domain_title: string | null;
    domain_display_order?: number | null;
  }>(
    `SELECT
       rf.task_statement_id,
       rf.topic_id,
       rf.domain_id,
       rf.last_correct,
       rf.last_total,
       rf.last_accuracy_pct::text AS last_accuracy_pct,
       rf.source_attempt_id,
       rf.source_stable_form_id,
       rf.raised_at,
       ts.title AS task_statement_title,
       NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS task_statement_learner_label,
       t.title AS topic_title,
       NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title,
       ed.title AS domain_title,
       ed.display_order AS domain_display_order
     FROM review_flags rf
     JOIN attempts src_a
       ON src_a.id = rf.source_attempt_id
     JOIN content_releases src_cr
       ON src_cr.id = src_a.pinned_content_release_id
     LEFT JOIN task_statements ts
       ON ts.content_release_id = $2
      AND ts.task_statement_id = rf.task_statement_id
     LEFT JOIN topics t
       ON t.content_release_id = $2
      AND t.topic_id = rf.topic_id
     LEFT JOIN exam_domains ed
       ON ed.content_release_id = $2
      AND ed.domain_id = rf.domain_id
     LEFT JOIN courses c
       ON c.content_release_id = ed.content_release_id
      AND c.course_id = ed.course_id
    WHERE rf.learner_id = $1
      AND rf.status = 'open'
      AND src_cr.exam_id = $3
    ORDER BY rf.raised_at DESC, rf.task_statement_id ASC`,
    [learnerId, targetReleaseId, normalizedExamId]
  );

  const mapped: OpenReviewFlagDTO[] = res.rows.map((row) => {
    const fallbackDomain = lookupFallbackDomainMetaForExam(normalizedExamId, row.domain_id);
    const domainDisplayOrder =
      row.domain_display_order !== undefined && row.domain_display_order !== null
        ? Number(row.domain_display_order)
        : null;
    const learnerLabel = row.task_statement_learner_label?.trim() || null;
    return {
      taskStatementId: row.task_statement_id,
      taskStatementTitle:
        row.task_statement_title ??
        (isArchitectFoundationsExam(normalizedExamId)
          ? `Exam objective ${row.task_statement_id}`
          : UNAVAILABLE_EXAM_SKILL_LABEL),
      ...(learnerLabel ? { learnerLabel } : {}),
      topicId: row.topic_id,
      topicTitle: sanitizeHumanTitle(row.topic_title, 'Topic', {
        learnerTitle: row.topic_learner_title,
        forbiddenIds: [row.topic_id, row.domain_id],
      }),
      domainId: row.domain_id,
      domainCode:
        fallbackDomain?.code ??
        (domainDisplayOrder !== null
          ? `D${domainDisplayOrder}`
          : row.domain_id.toUpperCase()),
      domainTitle: sanitizeHumanTitle(
        row.domain_title ?? fallbackDomain?.title,
        'Exam area',
        { forbiddenIds: [row.domain_id] }
      ),
      lastCorrect: Number(row.last_correct),
      lastTotal: Number(row.last_total),
      lastAccuracyPct: Number(row.last_accuracy_pct),
      sourceAttemptId: row.source_attempt_id,
      sourceStableFormId: row.source_stable_form_id,
      raisedAt: toIso(row.raised_at),
      topicHref: topicHref(row.topic_id),
    };
  });

  return sortOpenReviewFlags(mapped);
}
