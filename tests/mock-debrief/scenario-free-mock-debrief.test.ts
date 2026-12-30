import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AttemptResultsDTO, ResultsItemDTO } from '@/lib/assessments/types';
import {
  debriefIdentitySection,
  examObjectiveBreakdownSection,
  focusedQuestionLines,
  mockExamLoadersBlock,
  mockExamSummaryBlock,
  pinnedQuestionsSection,
} from '@/lib/ai/prompt/debrief-attempt';
import { debriefPracticeRulesSection } from '@/lib/ai/prompt/debrief-practice-rules';
import { debriefReplyRulesSection } from '@/lib/ai/prompt/debrief-reply-rules';
import { debriefLookupAndScopeSection } from '@/lib/ai/prompt/scope-rules';
import { getExamContract } from '@/lib/content/exam-contracts';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  buildDebriefMockSummary,
  computeTopRecurringGapCluster,
  selectMockExamPreloadedItems,
} from '@/lib/debrief/mock-triage';
import { buildMockDebriefExtraTools } from '@/lib/debrief/mock-tools';
import {
  buildDebriefSummaryDTO,
  loadDebriefSessionById,
  startOrResumeDebriefSession,
} from '@/lib/debrief/service';
import type { LoadedDebriefSessionContext } from '@/lib/debrief/types';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const demoContract = getExamContract('demo-f', '1.0');

function makeFlatDemoMockFixture(): {
  results: AttemptResultsDTO;
  mockMeta: MockResultMetadataDTO;
} {
  const domains = demoContract.examDomains;
  const skills = demoContract.taskStatements;
  const items: ResultsItemDTO[] = [];

  for (let pos = 0; pos < 70; pos++) {
    const dIdx = pos % domains.length;
    const domain = domains[dIdx];
    const skill = skills[dIdx];
    // Miss first 14 items (concentrated in demof-ts-1 and demof-ts-2) + item 67 (Q68)
    const isCorrect = pos >= 14 && pos !== 67;
    items.push({
      itemPosition: pos,
      itemId: `demof_mock1_item_${pos + 1}`,
      itemRevisionId: `rev_${pos + 1}`,
      slotId: null,
      domainId: domain.domainId,
      topicId: `demof-topic-${dIdx + 1}`,
      primaryTaskStatementId: skill.taskStatementId,
      selectedOptionId: isCorrect ? 'opt_a' : 'opt_b',
      selectedDisplayLetter: isCorrect ? 'A' : 'B',
      correctOptionId: 'opt_a',
      correctDisplayLetter: 'A',
      isCorrect,
      isUnanswered: false,
      flagged: pos === 0 || pos === 67,
      stemMarkdown: `Demo flat mock question ${pos + 1} stem?`,
      options: [
        {
          optionId: 'opt_a',
          displayLetter: 'A',
          textMarkdown: 'Correct choice',
          rationale: 'Matches Demo Foundations guidance.',
          isCorrect: true,
          isSelected: isCorrect,
        },
        {
          optionId: 'opt_b',
          displayLetter: 'B',
          textMarkdown: 'Incorrect choice',
          rationale: 'Violates Demo Foundations guidance.',
          isCorrect: false,
          isSelected: !isCorrect,
        },
      ],
      explanationSummary: `Explanation for flat mock question ${pos + 1}.`,
      sourceRefs: [],
    });
  }

  const domainBreakdown = domains.map((d, idx) => {
    const domItems = items.filter((i) => i.domainId === d.domainId);
    const correct = domItems.filter((i) => i.isCorrect).length;
    const accuracyPct = Math.round((correct / domItems.length) * 100);
    return {
      domainId: d.domainId,
      code: `D${idx + 1}`,
      title: d.title,
      weightPercent: d.weightPercent,
      correct,
      total: domItems.length,
      accuracyPct,
      belowThreshold: correct * 100 < 80 * domItems.length,
    };
  });

  const taskStatementBreakdown = skills.map((ts, idx) => {
    const tsItems = items.filter((i) => i.primaryTaskStatementId === ts.taskStatementId);
    const correct = tsItems.filter((i) => i.isCorrect).length;
    const accuracyPct = Math.round((correct / tsItems.length) * 100);
    return {
      taskStatementId: ts.taskStatementId,
      title: ts.title,
      topicId: `demof-topic-${idx + 1}`,
      domainId: ts.domainId,
      correct,
      total: tsItems.length,
      accuracyPct,
      belowThreshold: correct * 100 < 80 * tsItems.length,
    };
  });

  const correctCount = items.filter((i) => i.isCorrect).length;
  const missedCount = items.length - correctCount;

  const mockMeta: MockResultMetadataDTO = {
    attemptId: 'att_demof_flat_1',
    stableFormId: 'demof-mock-1',
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: true,
    recordedAt: '2026-12-28T01:30:00.000Z',
    domainBreakdown,
    scenarios: [],
    scenarioBreakdown: [],
    itemScenarioByPosition: {},
    reviewSuggestionsRaised: taskStatementBreakdown
      .filter((ts) => ts.belowThreshold)
      .map((ts) => ({
        taskStatementId: ts.taskStatementId,
        title: ts.title,
        topicId: ts.topicId!,
        topicTitle: `Topic ${ts.topicId}`,
        domainId: ts.domainId,
        correct: ts.correct,
        total: ts.total,
        accuracyPct: ts.accuracyPct,
        action: 'raised' as const,
      })),
    reviewSuggestionsCleared: [],
  };

  const results: AttemptResultsDTO = {
    attemptId: 'att_demof_flat_1',
    learnerId: 'learner_1',
    formId: 'demof-mock-1',
    formKind: 'mock_exam',
    title: 'Demo Foundations Mock Exam 1',
    topicId: null,
    topicTitle: null,
    pinnedContentReleaseId: 'rel_demof_flat',
    status: 'expired',
    isPractice: false,
    startedAt: '2026-12-28T00:00:00.000Z',
    submittedAt: '2026-12-28T01:30:00.000Z',
    gradedAt: '2026-12-28T01:30:00.000Z',
    elapsedSeconds: 5400,
    totalItems: 70,
    answeredCount: 70,
    correctCount,
    missedCount,
    unansweredCount: 0,
    flaggedCount: 2,
    accuracyPct: Math.round((correctCount / 70) * 100),
    defaultFilter: 'missed',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/mocks',
    debriefUrl: '/debrief/att_demof_flat_1',
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    topicBreakdown: [],
    taskStatementBreakdown,
    items,
    topicUrl: null,
    mockMeta,
  };

  return { results, mockMeta };
}

describe('Scenario-free (flat) Mock Exam Debrief backend (#212)', () => {
  it('computes non-ccar-f triage, gap cluster, summary, prompts, and registers ONLY load_attempt_item (1..70) when scenarios.length === 0', () => {
    const { results, mockMeta } = makeFlatDemoMockFixture();

    const cluster = computeTopRecurringGapCluster(results, mockMeta, { examCode: 'demo-f' });
    expect(cluster).not.toBeNull();
    expect(cluster!.label).not.toMatch(/Exam objective/i);
    expect(cluster!.label).not.toContain('demof-ts-');
    expect(cluster!.summary).not.toMatch(/Exam objective/i);
    expect(cluster!.summary).not.toContain('demof-ts-');
    expect(cluster!.label).toContain(demoContract.taskStatements[0].title);

    const selected = selectMockExamPreloadedItems({
      results,
      mockMeta,
      timeLimitMinutes: 90,
      examCode: 'demo-f',
    });
    expect(selected.items.length).toBeLessThanOrEqual(6);
    expect(selected.items[0].primaryTaskStatementTitle).toBeTruthy();

    const triageJoined = selected.triageSummaryLines.join('\n');
    expect(triageJoined).toContain('90-minute timer expiry');
    expect(triageJoined).toContain('8-Domain breakdown:');
    expect(triageJoined).not.toContain('Scenario overview:');
    expect(triageJoined).not.toMatch(/Exam objective/i);
    expect(triageJoined).not.toContain('demof-ts-');
    expect(triageJoined).toContain('preloaded 6 of 70 questions; 64 remaining questions');

    const mockSummary = buildDebriefMockSummary({
      results,
      mockMeta,
      preloadedItemPositions: selected.items.map((i) => i.itemPosition),
      examCode: 'demo-f',
      timeLimitMinutes: 90,
    });
    expect(mockSummary.timeLimitMinutes).toBe(90);
    expect(mockSummary.domainBreakdown).toHaveLength(8);
    expect(mockSummary.scenarioBreakdown).toEqual([]);
    expect(mockSummary.lazyLoadAvailableCount).toBe(64);

    const debriefSummary = buildDebriefSummaryDTO(results, [], {
      mockMeta,
      preloadedItems: selected.items,
      examCode: 'demo-f',
      timeLimitMinutes: 90,
    });

    const prompt = [
      debriefIdentitySection(debriefSummary, { exam: demoContract }),
      mockExamSummaryBlock(debriefSummary, { exam: demoContract, hasScenarios: false }),
      debriefReplyRulesSection(true, { exam: demoContract, hasScenarios: false }),
      examObjectiveBreakdownSection(debriefSummary, { exam: demoContract }),
      mockExamLoadersBlock(debriefSummary, selected.items, {
        exam: demoContract,
        hasScenarios: false,
      }),
      debriefPracticeRulesSection({ exam: demoContract }),
      debriefLookupAndScopeSection([], { exam: demoContract }),
      pinnedQuestionsSection(selected.items, { exam: demoContract, hasScenarios: false }),
    ].join('\n\n');

    expect(prompt).toContain('90-minute timer expiry');
    expect(prompt).toContain('### 8-Exam Domain Breakdown');
    expect(prompt).toContain('(70-Item Mock Exam Context Budget)');
    expect(prompt).toContain('`questionNumber` 1..70');
    expect(prompt).not.toContain('Scenario Breakdown');
    expect(prompt).not.toContain(', Scenario N');
    expect(prompt).not.toContain('load_scenario_misses');
    expect(prompt).not.toContain('CCA-F');
    expect(prompt).not.toContain('§17');
    expect(prompt).not.toMatch(/Exam objective/i);
    expect(prompt).not.toContain('demof-ts-');

    const focusLines = focusedQuestionLines({
      preloadedItems: selected.items,
      focusedItem: selected.items[0],
      focusedScenario: null,
      exam: demoContract,
      hasScenarios: false,
    });
    expect(focusLines.join('\n')).not.toContain('focused_scenario');

    // Tool registration: ONLY load_attempt_item with 1..70 / 0..69 bounds; NO load_scenario_misses!
    const fakeContext: LoadedDebriefSessionContext = {
      session: {
        id: 'dsess_flat_1',
        learnerId: 'learner_1',
        sessionKind: 'debrief',
        lessonId: null,
        attemptId: results.attemptId,
        pinnedContentReleaseId: results.pinnedContentReleaseId,
        pinnedCorpusNamespace: 'ns_demof',
        currentBeatIndex: 0,
        lessonView: 'step',
        quizQuestionIndex: 0,
        compactionSummary: null,
        compactionVersion: 0,
        preloadedAt: null,
        preloadVersion: 0,
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-28T00:00:00.000Z',
      },
      isNew: false,
      examCode: 'demo-f',
      results,
      mockMeta,
      debriefSummary,
      preloadedItems: selected.items,
      triageSummaryLines: selected.triageSummaryLines,
      focusItemPosition: null,
      cardPosition: null,
      focusedItem: null,
      focusedScenario: null,
      messages: [],
      surfaces: [],
      citations: [],
      activeReleasePair: null,
      outOfScopeRules: [],
      runningTurn: null,
      latestIncompleteTurn: null,
      unfinishedTurns: [],
    };

    const flatTools = buildMockDebriefExtraTools(fakeContext);
    expect(Object.keys(flatTools)).toEqual(['load_attempt_item']);
    expect(flatTools.load_scenario_misses).toBeUndefined();
    expect(flatTools.load_attempt_item.description).not.toContain('Scenario');

    const inputSchema = flatTools.load_attempt_item.inputSchema as unknown as {
      safeParse: (input: unknown) => { success: boolean };
    };
    expect(inputSchema.safeParse({ questionNumber: 70 }).success).toBe(true);
    expect(inputSchema.safeParse({ questionNumber: 71 }).success).toBe(false);
    expect(inputSchema.safeParse({ itemPosition: 69 }).success).toBe(true);
    expect(inputSchema.safeParse({ itemPosition: 70 }).success).toBe(false);

    // Architect Foundations 60-item 4-Scenario Mock Exam keeps BOTH tools with 1..60 and 1..4 bounds
    const ccarFContext: LoadedDebriefSessionContext = {
      ...fakeContext,
      examCode: 'ccar-f',
      results: { ...results, totalItems: 60 },
      mockMeta: {
        ...mockMeta,
        scenarios: [1, 2, 3, 4].map((n) => ({
          scenarioId: `mock1_s${n}`,
          archetype: 'support',
          title: `Scenario ${n}`,
          bodyMarkdown: `Body ${n}`,
          artifacts: [],
          displayOrder: n,
        })),
      },
      debriefSummary: {
        ...debriefSummary,
        overallScore: { ...debriefSummary.overallScore, totalItems: 60 },
      },
    };
    const afTools = buildMockDebriefExtraTools(ccarFContext);
    expect(Object.keys(afTools).sort()).toEqual(['load_attempt_item', 'load_scenario_misses']);
    const afItemSchema = afTools.load_attempt_item.inputSchema as unknown as {
      safeParse: (input: unknown) => { success: boolean };
    };
    expect(afItemSchema.safeParse({ questionNumber: 60 }).success).toBe(true);
    expect(afItemSchema.safeParse({ questionNumber: 61 }).success).toBe(false);
    const afScenarioSchema = afTools.load_scenario_misses.inputSchema as unknown as {
      safeParse: (input: unknown) => { success: boolean };
    };
    expect(afScenarioSchema.safeParse({ scenarioNumber: 4 }).success).toBe(true);
    expect(afScenarioSchema.safeParse({ scenarioNumber: 5 }).success).toBe(false);
  });

  describe('Postgres integration: flat 70-item 8-domain 0-scenario demo-f Mock Exam Debrief', () => {
    let db: IsolatedTestDatabase;
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    };
    const REL_FLAT = 'rel-212-demof-flat-v1';
    const NS_FLAT = 'ns-212-demof-flat-v1';
    const FORM_ID = 'demof-mock-flat-1';
    let learnerId = '';
    let attemptId = '';

    beforeAll(async () => {
      db = await createIsolatedTestDatabase('t212_flat_mock');
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;
      await closeDbPools();
      setPineconeAdapter(createInMemoryPineconeAdapter([]));
      await runMigrations({ connectionString: db.connectionString });
      const pool = await getDbPool();
      clearImmutableReleaseCachesForTests(pool);

      await dbQuery(
        `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
         VALUES ($1, 'demo-f', 'sha_flat_v1', 'v1', 'published', '{}'::jsonb, 'test')`,
        [REL_FLAT]
      );
      await dbQuery(
        `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
         VALUES ($1, $2, 'demof-v1')`,
        [REL_FLAT, NS_FLAT]
      );
      await dbQuery(
        `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json, metadata_json)
         VALUES ($1, 'course-demo-f', 'Demo Foundations', 'DEMO-F', '1.0', 'Demo', '[]'::jsonb, '{}'::jsonb)`,
        [REL_FLAT]
      );
      await dbQuery(
        `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_at)
         VALUES (2, 'demo-f', $1, $2, NOW(), NOW())
         ON CONFLICT (exam_id) DO UPDATE SET
           content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           live_since = EXCLUDED.live_since,
           activated_at = NOW()`,
        [REL_FLAT, NS_FLAT]
      );

      for (const d of demoContract.examDomains) {
        await dbQuery(
          `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
           VALUES ($1, $2, 'course-demo-f', $3, $4, $5)`,
          [REL_FLAT, d.domainId, d.title, d.weightPercent, d.displayOrder]
        );
      }
      for (const ts of demoContract.taskStatements) {
        await dbQuery(
          `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order)
           VALUES ($1, $2, $3, $4, $4, '1.0', $5)`,
          [REL_FLAT, ts.taskStatementId, ts.domainId, ts.title, ts.displayOrder]
        );
      }
      for (let i = 0; i < demoContract.examDomains.length; i++) {
        const d = demoContract.examDomains[i];
        const topicId = `demof-topic-${i + 1}`;
        await dbQuery(
          `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
           VALUES ($1, $2, $3, $4, 'Summary', $5)`,
          [REL_FLAT, topicId, d.domainId, `Topic ${i + 1}`, i + 1]
        );
        await dbQuery(
          `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
           VALUES ($1, $2, $3, $4, $2, 1, false, '{}'::jsonb, 'sha_l')`,
          [REL_FLAT, `demof-lesson-${i + 1}`, topicId, `Demo Lesson ${i + 1}`]
        );
      }

      // Flat 70-item Mock Exam form with 90-minute timer (5400s) and ZERO scenarios
      await dbQuery(
        `INSERT INTO assessment_forms (
           content_release_id, form_id, form_kind, stable_form_id, topic_id,
           title, slug, time_limit_seconds, display_order, form_role, description
         )
         VALUES ($1, $2, 'mock_exam', $2, NULL, 'Demo Foundations Flat Mock 1', $2, 5400, 1, 'mock', 'Flat mock')`,
        [REL_FLAT, FORM_ID]
      );

      const learner = await upsertLearnerByWorkOsUserId('wos_t212_flat', 't212_flat@example.com');
      learnerId = learner.id;
      attemptId = `att_${crypto.randomUUID().replace(/-/g, '')}`;
      const now = new Date('2026-12-28T01:30:00.000Z');
      const started = new Date('2026-12-28T00:00:00.000Z');

      await dbQuery(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, topic_id,
           pinned_content_release_id, pinned_corpus_namespace, status,
           started_at, submitted_at
         )
         VALUES ($1, $2, $3, 'mock_exam', NULL, $4, $5, 'expired', $6, $7)`,
        [attemptId, learnerId, FORM_ID, REL_FLAT, NS_FLAT, started, now]
      );

      const { results, mockMeta } = makeFlatDemoMockFixture();
      await dbQuery(
        `INSERT INTO attempt_outcomes (
           attempt_id, learner_id, form_id, form_kind, topic_id,
           pinned_content_release_id, total_items, correct_count,
           unanswered_count, accuracy_pct, elapsed_seconds,
           topic_breakdown_json, task_statement_breakdown_json,
           mastery_delta_json, graded_at
         )
         VALUES ($1, $2, $3, 'mock_exam', NULL, $4, 70, $5, 0, $6, 5400, '[]'::jsonb, $7::jsonb, $8::jsonb, $9)`,
        [
          attemptId,
          learnerId,
          FORM_ID,
          REL_FLAT,
          results.correctCount,
          results.accuracyPct,
          JSON.stringify(results.taskStatementBreakdown),
          JSON.stringify(results.masteryDelta),
          now,
        ]
      );

      await dbQuery(
        `INSERT INTO mock_results (
           attempt_id, learner_id, stable_form_id, form_id, attempt_kind,
           auto_submitted_on_expiry, overall_correct, overall_total, overall_accuracy_pct,
           domain_breakdown_json, scenario_breakdown_json,
           raised_task_statements_json, cleared_task_statements_json, recorded_at
         )
         VALUES ($1, $2, $3, $3, 'first_attempt', true, $4, 70, $5, $6::jsonb, '[]'::jsonb, $7::jsonb, '[]'::jsonb, $8)`,
        [
          attemptId,
          learnerId,
          FORM_ID,
          results.correctCount,
          results.accuracyPct,
          JSON.stringify(mockMeta.domainBreakdown),
          JSON.stringify(mockMeta.reviewSuggestionsRaised),
          now,
        ]
      );

      for (const item of results.items) {
        await dbQuery(
          `INSERT INTO items (
             content_release_id, item_id, content_sha256, item_kind,
             primary_task_statement_id, difficulty, stem_markdown
           )
           VALUES ($1, $2, 'sha_item', 'mock_exam', $3, 'applied', $4)`,
          [REL_FLAT, item.itemId, item.primaryTaskStatementId, item.stemMarkdown]
        );
        await dbQuery(
          `INSERT INTO attempt_items (
             attempt_id, item_position, item_id, item_revision_id, slot_id, scenario_id
           )
           VALUES ($1, $2, $3, $4, NULL, NULL)`,
          [attemptId, item.itemPosition, item.itemId, item.itemRevisionId]
        );
        await dbQuery(
          `INSERT INTO attempt_outcome_items (
             attempt_id, learner_id, item_position, item_id, item_revision_id, slot_id,
             form_kind, domain_id, topic_id, primary_task_statement_id,
             selected_option_id, selected_display_letter, correct_option_id, correct_display_letter,
             is_correct, flagged, pinned_stem_markdown, pinned_options_json,
             pinned_explanation_summary, pinned_grading_source_refs_json
           )
           VALUES ($1, $2, $3, $4, $5, NULL, 'mock_exam', $6, $7, $8, $9, $10, 'opt_a', 'A', $11, $12, $13, $14::jsonb, $15, '[]'::jsonb)`,
          [
            attemptId,
            learnerId,
            item.itemPosition,
            item.itemId,
            item.itemRevisionId,
            item.domainId,
            item.topicId,
            item.primaryTaskStatementId,
            item.selectedOptionId,
            item.selectedDisplayLetter,
            item.isCorrect,
            item.flagged,
            item.stemMarkdown,
            JSON.stringify(item.options),
            item.explanationSummary,
          ]
        );
      }
    }, 60_000);

    afterAll(async () => {
      resetAllTestAdapters();
      const pool = await getDbPool();
      clearImmutableReleaseCachesForTests(pool);
      await closeDbPools();
      process.env.DATABASE_URL = prevEnv.DATABASE_URL;
      process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
      await db.drop();
    }, 30_000);

    it('reads exam_id, 90-minute timer, 8 domains, 0 scenarios, official skill names, and loads Q68 via load_attempt_item without load_scenario_misses', async () => {
      const started = await startOrResumeDebriefSession({
        learnerId,
        attemptId,
        focusItemPosition: 67,
        skipOverdueCheck: true,
      });
      expect(started.ok).toBe(true);
      if (!started.ok) return;

      const ctx = started.context;
      expect(ctx.examCode).toBe('demo-f');
      expect(ctx.outOfScopeRules).toEqual([]);
      expect(ctx.focusedScenario).toBeNull();
      expect(ctx.focusedItem?.questionNumber).toBe(68);
      expect(ctx.focusedItem?.primaryTaskStatementTitle).toBeTruthy();
      expect(ctx.debriefSummary.overallScore.totalItems).toBe(70);
      expect(ctx.debriefSummary.mockSummary?.timeLimitMinutes).toBe(90);
      expect(ctx.debriefSummary.mockSummary?.domainBreakdown).toHaveLength(8);
      expect(ctx.debriefSummary.mockSummary?.scenarioBreakdown).toEqual([]);
      expect(ctx.triageSummaryLines.join('\n')).toContain('90-minute timer expiry');
      expect(ctx.triageSummaryLines.join('\n')).not.toContain('Scenario overview:');
      expect(ctx.debriefSummary.recommendedLessons.length).toBeGreaterThan(0);
      for (const lesson of ctx.debriefSummary.recommendedLessons) {
        expect(lesson.reason).not.toMatch(/Exam objective/i);
        expect(lesson.reason).not.toContain('demof-ts-');
      }

      // Warm reload via loadDebriefSessionById preserves examCode, timer, and zero scenarios
      const reloaded = await loadDebriefSessionById({
        learnerId,
        sessionId: ctx.session.id,
        focusItemPosition: 67,
      });
      expect(reloaded.ok).toBe(true);
      if (!reloaded.ok) return;
      expect(reloaded.context.examCode).toBe('demo-f');
      expect(reloaded.context.debriefSummary.mockSummary?.timeLimitMinutes).toBe(90);
      expect(reloaded.context.focusedScenario).toBeNull();

      // Registered mock tools omit load_scenario_misses and load Question 68 cleanly
      const tools = buildMockDebriefExtraTools(reloaded.context);
      expect(Object.keys(tools)).toEqual(['load_attempt_item']);
      const loadedQ68 = (await tools.load_attempt_item.execute!(
        { questionNumber: 68 },
        { toolCallId: 'tc_q68', messages: [] } as never
      )) as {
        ok: boolean;
        item?: { questionNumber: number; primaryTaskStatementTitle?: string | null };
        scenario?: unknown;
      };
      expect(loadedQ68.ok).toBe(true);
      expect(loadedQ68.item?.questionNumber).toBe(68);
      expect(loadedQ68.item?.primaryTaskStatementTitle).toBeTruthy();
      expect(loadedQ68.scenario).toBeNull();
    });

    it('passes examCode to lazy citation hydration and filters disallowed chunks out of verifiedCitations and admitSources (#212)', async () => {
      const demoGuideUrl = demoContract.guide.url;
      await dbQuery(
        `UPDATE attempt_outcome_items
         SET pinned_grading_source_refs_json = $1::jsonb
         WHERE attempt_id = $2 AND item_position = 66`,
        [
          JSON.stringify([
            {
              refType: 'doc_slug',
              refValue: 'exam-guide/demo-f-v1.0',
              label: 'Demo Exam Guide v1.0',
              docTitle: 'Demo Exam Guide v1.0',
              url: `${demoGuideUrl}#page=4`,
              scopeConstraint: 'standard',
            },
            {
              refType: 'doc_slug',
              refValue: 'agent-sdk/agent-loop',
              label: 'Agent SDK Loop',
              docTitle: 'Agent SDK Loop',
              url: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
              scopeConstraint: 'standard',
            },
          ]),
          attemptId,
        ]
      );

      const capturedExamCodes: Array<string | undefined> = [];
      const admittedIndices: number[] = [];
      const updatedDocTitles: string[] = [];

      setPineconeAdapter({
        async fetchCoreLessonSources(_refs, options) {
          capturedExamCodes.push(options?.examCode);
          return {
            pineconeMs: 1,
            resolvedNamespace: 'demo-f-flat-v1',
            chunks: [
              {
                id: 'exam-guide/demo-f-v1.0#page-4#000',
                score: 0.99,
                sectionKey: 'exam-guide/demo-f-v1.0#page-4',
                docSlug: 'exam-guide/demo-f-v1.0',
                headingPath: 'Domain 1',
                docTitle: 'Demo Exam Guide v1.0',
                chunkText: 'Allowed demo-f exam guide passage.',
                sourcePortal: 'exam_guide',
                examDomains: ['demof-d1'],
                taskStatements: ['demof-ts-1'],
                productArea: 'exam-guide',
                scopeStatus: 'core',
                symbols: [],
                citationUrl: `${demoGuideUrl}#page=4`,
                docVersion: '1.0',
                chunkIndex: 0,
                chunkCount: 1,
              },
              {
                id: 'agent-sdk/agent-loop#overview#000',
                score: 0.95,
                sectionKey: 'agent-sdk/agent-loop#overview',
                docSlug: 'agent-sdk/agent-loop',
                headingPath: 'Agent loop',
                docTitle: 'Agent SDK Loop',
                chunkText: 'Allowed shared Agent SDK doc passage.',
                sourcePortal: 'code_docs',
                examDomains: ['demof-d1'],
                taskStatements: ['demof-ts-1'],
                productArea: 'agent-sdk',
                scopeStatus: 'core',
                symbols: [],
                citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
                docVersion: '1',
                chunkIndex: 0,
                chunkCount: 1,
              },
              {
                id: 'claude-code/hooks#pretooluse#000',
                score: 0.92,
                sectionKey: 'claude-code/hooks#pretooluse',
                docSlug: 'claude-code/hooks',
                headingPath: 'Hooks',
                docTitle: 'Disallowed Claude Code Hooks',
                chunkText: 'Disallowed for demo-f.',
                sourcePortal: 'code_docs',
                examDomains: ['d1'],
                taskStatements: ['1.5'],
                productArea: 'claude-code',
                scopeStatus: 'core',
                symbols: [],
                citationUrl: 'https://code.claude.com/docs/en/hooks',
                docVersion: '1',
                chunkIndex: 0,
                chunkCount: 1,
              },
              {
                id: 'exam-guide/ccar-f-v1.2#page-3#000',
                score: 0.91,
                sectionKey: 'exam-guide/ccar-f-v1.2#page-3',
                docSlug: 'exam-guide/ccar-f-v1.2',
                headingPath: 'AF Guide',
                docTitle: 'Disallowed AF Exam Guide',
                chunkText: 'Disallowed other-exam guide.',
                sourcePortal: 'exam_guide',
                examDomains: ['d1'],
                taskStatements: ['1.1'],
                productArea: 'exam-guide',
                scopeStatus: 'core',
                symbols: [],
                citationUrl:
                  'https://everpath-course-content.s3-accelerate.amazonaws.com/instructor%2F8lsy2etsqitzp0NYsvh5Qe%2Fpublic%2F1798161298%2FClaude+Certified+Architect+%E2%80%93+Foundations+Exam+Guide.pdf#page=3',
                docVersion: '1.2',
                chunkIndex: 0,
                chunkCount: 1,
              },
            ],
          };
        },
        async searchDocs() {
          return {
            chunks: [],
            pineconeMs: 1,
            rerankMs: null,
            rerankFallbackReason: null,
            unscopedRetryUsed: false,
            neighborExpansionCount: 0,
            resolvedNamespace: 'demo-f-flat-v1',
            mode: 'rrf2',
          };
        },
      });

      const started = await startOrResumeDebriefSession({
        learnerId,
        attemptId,
        focusItemPosition: 67,
        skipOverdueCheck: true,
      });
      expect(started.ok).toBe(true);
      if (!started.ok) return;

      const tools = buildMockDebriefExtraTools(started.context, {
        onCitationsUpdated: (allCitations) => {
          updatedDocTitles.push(...allCitations.map((c) => c.docTitle));
        },
        admitSources: (found) => {
          const out = new Map();
          for (const entry of found) {
            admittedIndices.push(entry.index);
            out.set(entry.index, entry.parts);
          }
          return out;
        },
      });

      const loadedQ67 = (await tools.load_attempt_item.execute!(
        { questionNumber: 67 },
        { toolCallId: 'tc_q67', messages: [] } as never
      )) as {
        ok: boolean;
        verifiedCitations?: Array<{ citationIndex: number; docTitle: string; headingPath: string }>;
      };

      expect(loadedQ67.ok).toBe(true);
      expect(capturedExamCodes).toEqual(['demo-f']);
      const titles = (loadedQ67.verifiedCitations ?? []).map((c) => c.docTitle);
      expect(titles).toContain('Demo Exam Guide v1.0');
      expect(titles).toContain('Agent SDK Loop');
      expect(titles).not.toContain('Disallowed Claude Code Hooks');
      expect(titles).not.toContain('Disallowed AF Exam Guide');
      expect(updatedDocTitles).toContain('Demo Exam Guide v1.0');
      expect(updatedDocTitles).toContain('Agent SDK Loop');
      expect(updatedDocTitles).not.toContain('Disallowed Claude Code Hooks');
      expect(updatedDocTitles).not.toContain('Disallowed AF Exam Guide');
      expect(admittedIndices.sort((a, b) => a - b)).toEqual(
        (loadedQ67.verifiedCitations ?? []).map((c) => c.citationIndex).sort((a, b) => a - b)
      );
    });
  });
});
