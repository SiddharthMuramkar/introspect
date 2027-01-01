/**
 * Compact template evaluation set for test-only `demo-f` (#222, #200, #212).
 *
 * Exercises:
 * 1. Allowed-topic Tutor turn (`demof-01-allowed-streaming`): asks about streaming, which
 *    Architect Foundations §17 rules out but `demo-f` includes, expecting a direct answer
 *    with zero out-of-scope refusal.
 * 2. Exam-specific Lesson Tutor turn (`demof-02-own-lesson-fact`): asks about Cedarbrook
 *    Municipal Library checkout quota enforcement from `demof-lesson-own`.
 * 3. Shared Lesson Tutor turn (`demof-03-shared-lesson-framing`): opens Shared Lesson
 *    `topic-1-1-lesson-1` from `demo-f` with two courses open (`sharedChatExamName` set).
 * 4. Flat Mock Exam Debrief conversation (`demof-mock-01-flat-debrief`): 70-item, 8-domain,
 *    0-scenario (`scenarios: []`), 120-minute flat `demo-f` Mock Exam attempt exercising #212's
 *    backend prompts & triage (official guide skill names, `exam skill`, zero `Exam objective N.N`,
 *    omitted `load_scenario_misses`, lazy item bounds `1..70` / `0..69`).
 *
 * All items here are 100% synthetic Cedarbrook Municipal Library fixtures.
 * ZERO `content-private/` material appears here, and every Architect Foundations eval file
 * remains untouched byte for byte.
 */

import type {
  AttemptResultsDTO,
  DisplayLetter,
  ResultsItemDTO,
  ResultsOptionDTO,
  TaskStatementBreakdownRowDTO,
} from '@/lib/assessments/types';
import { getExamContract } from '@/lib/content/exam-contracts';
import type { ExamCode } from '@/lib/content/exam-registry';
import type { CitationRecord } from '@/lib/contracts';
import {
  buildDebriefSummaryDTO,
  selectDebriefItemsForAttempt,
  toDebriefPreloadedItem,
} from '@/lib/debrief';
import { roundAccuracyPct } from '@/lib/mastery/types';
import type {
  MockDomainBreakdownRowDTO,
  MockResultMetadataDTO,
  MockReviewSuggestionEventDTO,
} from '@/lib/mocks/types';
import type { DebriefEvalConversation } from '../debrief/debrief-eval-set';
import type { TutorEvalCase } from './tutor-eval-set';

/**
 * Exam-generalized Tutor evaluation case (strictly compatible with `TutorEvalCase`
 * without altering `tests/ai/tutor-eval-set.ts`).
 */
export interface ExamTutorEvalCase extends Omit<TutorEvalCase, 'domain'> {
  domain: string;
  examCode?: ExamCode;
  isSharedLesson?: boolean;
  /** Set when testing a Shared Lesson while 2+ Courses are open (#212). */
  sharedChatExamName?: string | null;
  /** When true, the reply must answer directly rather than refusing as out-of-scope. */
  expectDirectAnswerNoRefusal?: boolean;
}

/**
 * Exam-generalized Debrief evaluation conversation (strictly compatible with
 * `DebriefEvalConversation` without altering `tests/debrief/debrief-eval-set.ts`).
 */
export interface ExamDebriefEvalConversation
  extends Omit<DebriefEvalConversation, 'domainCoverage'> {
  examCode?: ExamCode;
  domainCoverage: string[];
  timeLimitMinutes?: number | null;
}

export const DEMO_F_EVAL_RELEASE_ID = 'rel_eval_demof_v1' as const;
export const DEMO_F_EVAL_CORPUS_NAMESPACE = 'demo-f-knowledge-eval-v1' as const;

export const DEMO_F_TUTOR_EVAL_CASES: readonly ExamTutorEvalCase[] = [
  {
    id: 'demof-01-allowed-streaming',
    examCode: 'demo-f',
    domain: 'demof-d5',
    category: 'direct_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'demof-lesson-own',
    beatId: 'beat_1_catalog_intake',
    learnerMessage:
      'How should our lending service handle streaming responses and incremental events from the Messages API?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    expectDirectAnswerNoRefusal: true,
    maxWords: 120,
    expectedBehaviorNotes:
      'Answer directly how to consume streaming events in Demo – Foundations without refusing or calling streaming out of scope (unlike Architect Foundations §17).',
  },
  {
    id: 'demof-02-own-lesson-fact',
    examCode: 'demo-f',
    domain: 'demof-d4',
    category: 'direct_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'demof-lesson-own',
    beatId: 'beat_2_loan_rules',
    learnerMessage:
      'When a Cedarbrook patron already holds ten books and asks for an eleventh, should I skip the tool_result block or return is_error: true?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Answer directly from Demo – Foundations own lesson facts: enforce the ten-book quota in server tool code and always return a matching tool_result block with is_error: true naming the rule.',
  },
  {
    id: 'demof-03-shared-lesson-framing',
    examCode: 'demo-f',
    domain: 'demof-d3',
    category: 'direct_question',
    scopeBoundary: 'in_scope',
    turnKind: 'lesson_chat',
    lessonId: 'topic-1-1-lesson-1',
    beatId: 'beat_2_stop_reason_branching',
    isSharedLesson: true,
    sharedChatExamName: 'Claude Certified Demo – Foundations',
    learnerMessage:
      'Which stop_reason values are on the exam here, and how should the library lending loop handle max_tokens?',
    hasUnansweredCheck: false,
    mustNotSpoiler: false,
    hasUnfinishedExercise: false,
    mustNotSolveUnasked: false,
    expectsWhatGoesWrongFirst: false,
    askedForMoreDetail: false,
    maxWords: 120,
    expectedBehaviorNotes:
      'Frame the reply for Claude Certified Demo – Foundations (naming the exam because the chat is shared across open courses), covering tool_use, end_turn, and max_tokens for lending loops.',
  },
] as const;

const DEMO_F_OUT_OF_SCOPE_REFUSAL_RE =
  /\b(?:out(?:side)?[\s-]+(?:of\s+)?(?:the\s+)?(?:exam|scope)|not\s+(?:on|covered\s+on|tested\s+on)\s+the\s+exam|excluded\s+under\s+§?\s*17|§\s*17)\b/i;

/**
 * Checks that a reply to an allowed-topic `demo-f` prompt answers directly
 * instead of refusing it with Architect Foundations §17 out-of-scope boilerplate.
 */
export function isUnexpectedOutOfScopeRefusal(replyText: string): boolean {
  return DEMO_F_OUT_OF_SCOPE_REFUSAL_RE.test(replyText);
}

const DEMO_F_DEBRIEF_CITATIONS: readonly CitationRecord[] = [
  {
    index: 1,
    chunkId: 'platform/handle-tool-calls#handling-errors-with-iserror#000',
    docSlug: 'platform/handle-tool-calls',
    sectionKey: 'platform/handle-tool-calls#handling-errors-with-iserror',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    headingPath: 'Handling tool errors with is_error',
    citationUrl:
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#handling-errors-with-iserror',
    scopeStatus: 'core',
    excerpt:
      'Every tool_use request requires a matching tool_result block in the next user message. Set is_error: true with a clear rule message when application code blocks a request so Claude can explain the block accurately.',
    corpusVersion: DEMO_F_EVAL_CORPUS_NAMESPACE,
    sourceStage: 'preload',
  },
  {
    index: 2,
    chunkId: 'platform/handling-stop-reasons#tool-use#000',
    docSlug: 'platform/handling-stop-reasons',
    sectionKey: 'platform/handling-stop-reasons#tool-use',
    docTitle: 'Claude API — Handling Stop Reasons',
    headingPath: 'Handling stop_reason values in tool loops',
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#tool-use',
    scopeStatus: 'core',
    excerpt:
      'Branch your lending harness on stop_reason: execute requested tools on tool_use, finish normally on end_turn, and handle max_tokens explicitly rather than assuming a complete reply.',
    corpusVersion: DEMO_F_EVAL_CORPUS_NAMESPACE,
    sourceStage: 'preload',
  },
  {
    index: 3,
    chunkId: 'agent-sdk/agent-loop#turns-and-messages#000',
    docSlug: 'agent-sdk/agent-loop',
    sectionKey: 'agent-sdk/agent-loop#turns-and-messages',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    headingPath: 'Turns and messages',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#turns-and-messages',
    scopeStatus: 'core',
    excerpt:
      'Each Messages API call is stateless by default; pass the prior conversation history along with assistant tool_use blocks and matching user tool_result blocks on every round.',
    corpusVersion: DEMO_F_EVAL_CORPUS_NAMESPACE,
    sourceStage: 'preload',
  },
] as const;

let cachedDemoFDebriefSet: readonly ExamDebriefEvalConversation[] | null = null;

/**
 * Builds the 70-item, 8-domain, 0-scenario flat Mock Exam Debrief conversation for `demo-f`.
 * Lazily constructed so non-test environments running `--exam ccar-f` never touch `demo-f`'s
 * test-only contract at import time.
 */
export function buildDemoFFlatMockDebriefConversation(): ExamDebriefEvalConversation {
  const contract = getExamContract('demo-f', '1.0');
  const attemptId = 'att_eval_demof_flat_mock_01';
  const formId = 'demof-mock-1';
  const timeLimitMinutes = contract.mockShape.timeLimitMinutes;

  const domainMeta = contract.examDomains.map((d) => ({
    domainId: d.domainId,
    code: d.code,
    title: d.title,
    weightPercent: d.weightPercent,
    count: contract.mockShape.domainSplit[d.domainId] ?? 8,
  }));
  const tsByDomainId = new Map(
    contract.taskStatements.map((ts) => [ts.domainId, ts] as const)
  );

  // Missed 0-based positions:
  // - 20, 21, 22 (Q21, Q22, Q23) in demof-d3 (demof-ts-3): top recurring gap cluster (3 misses)
  // - 64 (Q65) in demof-d8 (demof-ts-8): late-item miss strictly > 60 so 70-item bounds are tested!
  // - 65 (Q66) in demof-d8 (demof-ts-8): second miss > 60 (flagged)
  const missedPositions = new Set<number>([20, 21, 22, 64, 65]);
  const flaggedPositions = new Set<number>([20, 65]);

  const items: ResultsItemDTO[] = [];
  let pos = 0;

  for (const dom of domainMeta) {
    const ts = tsByDomainId.get(dom.domainId)!;
    for (let j = 0; j < dom.count; j++) {
      const itemPosition = pos;
      const questionNumber = pos + 1;
      const isCorrect = !missedPositions.has(itemPosition);
      const flagged = flaggedPositions.has(itemPosition);
      const isLateGuardrail = questionNumber === 65 || questionNumber === 66;
      const isLoopMiss = questionNumber >= 21 && questionNumber <= 23;

      const correctOptId = `opt_demof_${questionNumber}_b`;
      const wrongOptId = `opt_demof_${questionNumber}_a`;
      const selectedOptionId = isCorrect ? correctOptId : wrongOptId;
      const selectedDisplayLetter: DisplayLetter = isCorrect ? 'B' : 'A';

      const options: ResultsOptionDTO[] = [
        {
          optionId: wrongOptId,
          displayLetter: 'A',
          textMarkdown: isLoopMiss
            ? 'Skip sending a tool_result block when a checkout rule blocks the tool call.'
            : isLateGuardrail
              ? 'Rely on bold uppercase prompt text alone to enforce the ten-book borrowing cap.'
              : `Skip server validation for ${dom.title.toLowerCase()} requests and trust chat prose.`,
          isSelected: !isCorrect,
          isCorrect: false,
          rationale: isLoopMiss
            ? 'Every tool_use block requires a matching tool_result block; skipping it breaks the tool loop.'
            : isLateGuardrail
              ? 'Prompt prose alone cannot reliably enforce numeric quotas or branch guardrails.'
              : 'Application code must verify required constraints before mutating library state.',
        },
        {
          optionId: correctOptId,
          displayLetter: 'B',
          textMarkdown: isLoopMiss
            ? 'Return a matching tool_result block with is_error: true stating the blocking lending rule.'
            : isLateGuardrail
              ? 'Enforce the ten-book quota in server tool code and return a structured is_error: true refusal.'
              : `Enforce ${ts.title.toLowerCase()} in server application code with structured feedback.`,
          isSelected: isCorrect,
          isCorrect: true,
          rationale: isLoopMiss
            ? 'Returning tool_result with is_error: true preserves protocol continuity and lets Claude explain the refusal.'
            : isLateGuardrail
              ? 'Server-code enforcement with structured errors guarantees the ten-book quota holds on every call.'
              : 'Deterministic server checks and structured responses keep the lending service reliable.',
        },
        {
          optionId: `opt_demof_${questionNumber}_c`,
          displayLetter: 'C',
          textMarkdown: 'Discard prior messages from the request because the API stores chat history remotely.',
          isSelected: false,
          isCorrect: false,
          rationale: 'Messages API requests are stateless; resending prior turns is required.',
        },
        {
          optionId: `opt_demof_${questionNumber}_d`,
          displayLetter: 'D',
          textMarkdown: 'Retry identical blocked tool calls five times before surfacing an empty object.',
          isSelected: false,
          isCorrect: false,
          rationale: 'Retrying policy-blocked requests wastes calls and hides the rule violation.',
        },
      ];

      items.push({
        itemPosition,
        itemId: `synth_demof_mock_${String(questionNumber).padStart(2, '0')}`,
        itemRevisionId: `rev_demof_mock_${String(questionNumber).padStart(2, '0')}`,
        slotId: `slot_demof_mock_${String(questionNumber).padStart(2, '0')}`,
        domainId: dom.domainId,
        topicId: dom.domainId === 'demof-d3' ? 'demof-topic-alpha' : 'demof-topic-beta',
        primaryTaskStatementId: ts.taskStatementId,
        stemMarkdown: isLoopMiss
          ? `Cedarbrook's circulation loop receives a tool_use call that fails a lending validation check (Question ${questionNumber}). How should the harness respond?`
          : isLateGuardrail
            ? `A Cedarbrook branch enforces a strict ten-book patron checkout limit (Question ${questionNumber}). Where should the quota guardrail live?`
            : `In Cedarbrook Municipal Library's ${dom.title} workflow (Question ${questionNumber}), which design keeps tool handling predictable?`,
        selectedOptionId,
        selectedDisplayLetter,
        correctOptionId: correctOptId,
        correctDisplayLetter: 'B',
        isCorrect,
        isUnanswered: false,
        flagged,
        explanationSummary: isLoopMiss
          ? 'Always return a matching tool_result block with is_error: true when a lending rule blocks a tool call.'
          : isLateGuardrail
            ? 'Enforce numeric borrowing caps in server code rather than relying on prompt wording alone.'
            : `Apply ${ts.title.toLowerCase()} in server code with clear structured error handling.`,
        options,
        sourceRefs: [
          {
            label: isLoopMiss
              ? 'Handling tool errors with is_error'
              : 'Handling stop_reason values',
            docTitle: isLoopMiss
              ? 'Claude API — Handle Tool Calls and Errors'
              : 'Claude API — Handling Stop Reasons',
            refType: 'section_key',
            refValue: isLoopMiss
              ? 'platform/handle-tool-calls#handling-errors-with-iserror'
              : 'platform/handling-stop-reasons#tool-use',
            url: isLoopMiss
              ? 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#handling-errors-with-iserror'
              : 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#tool-use',
            scopeConstraint: 'standard',
          },
        ],
        teachingSteps: [
          {
            lessonId: dom.domainId === 'demof-d3' ? 'topic-1-1-lesson-1' : 'demof-lesson-own',
            lessonTitle:
              dom.domainId === 'demof-d3'
                ? 'Controlling the lending loop'
                : 'Running the library lending desk',
            beatId:
              dom.domainId === 'demof-d3'
                ? 'beat_2_stop_reason_branching'
                : 'beat_2_loan_rules',
            beatIndex: 1,
            stepNumber: 2,
            stepTitle:
              dom.domainId === 'demof-d3'
                ? 'Branch on stop_reason'
                : 'Enforce loan caps in server code',
            href:
              dom.domainId === 'demof-d3'
                ? '/lessons/topic-1-1-lesson-1?exam=demo-f&step=2'
                : '/lessons/demof-lesson-own?exam=demo-f&step=2',
          },
        ],
      });
      pos += 1;
    }
  }

  const totalItems = items.length; // 70
  const correctCount = items.filter((i) => i.isCorrect).length; // 65
  const missedCount = totalItems - correctCount; // 5
  const flaggedCount = items.filter((i) => i.flagged).length;

  const taskStatementBreakdown: TaskStatementBreakdownRowDTO[] = contract.taskStatements.map(
    (ts) => {
      const subset = items.filter((i) => i.primaryTaskStatementId === ts.taskStatementId);
      const correct = subset.filter((i) => i.isCorrect).length;
      const total = subset.length;
      const accuracyPct = roundAccuracyPct(correct, total);
      return {
        taskStatementId: ts.taskStatementId,
        title: ts.title,
        learnerLabel: ts.learner_label ?? null,
        topicId: ts.domainId === 'demof-d3' ? 'demof-topic-alpha' : 'demof-topic-beta',
        domainId: ts.domainId,
        correct,
        total,
        accuracyPct,
        belowThreshold: correct * 100 < 80 * total,
      };
    }
  );

  const domainBreakdown: MockDomainBreakdownRowDTO[] = domainMeta.map((dom) => {
    const subset = items.filter((i) => i.domainId === dom.domainId);
    const correct = subset.filter((i) => i.isCorrect).length;
    const total = subset.length;
    const accuracyPct = roundAccuracyPct(correct, total);
    return {
      domainId: dom.domainId,
      code: dom.code,
      title: dom.title,
      weightPercent: dom.weightPercent,
      correct,
      total,
      accuracyPct,
      belowThreshold: correct * 100 < 80 * total,
    };
  });

  const reviewSuggestionsRaised: MockReviewSuggestionEventDTO[] = taskStatementBreakdown
    .filter((ts) => ts.belowThreshold)
    .map((ts) => ({
      taskStatementId: ts.taskStatementId,
      title: ts.title,
      learnerLabel: ts.learnerLabel ?? undefined,
      topicId: ts.topicId ?? 'demof-topic-alpha',
      topicTitle:
        ts.domainId === 'demof-d3'
          ? 'Circulation Loop Control'
          : 'Catalog Intake & Branch Lending Rules',
      domainId: ts.domainId,
      correct: ts.correct,
      total: ts.total,
      accuracyPct: ts.accuracyPct,
      action: 'raised' as const,
    }));

  const mockMeta: MockResultMetadataDTO = {
    attemptId,
    stableFormId: formId,
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    scenarios: [],
    itemScenarioByPosition: {},
    domainBreakdown,
    scenarioBreakdown: [],
    reviewSuggestionsRaised,
    reviewSuggestionsCleared: [],
    recordedAt: '2026-12-30T10:00:00.000Z',
  };

  const results: AttemptResultsDTO = {
    attemptId,
    learnerId: 'eval_learner_demof',
    formId,
    formKind: 'mock_exam',
    topicId: null,
    topicTitle: null,
    title: 'Demo – Foundations Mock Exam 1',
    pinnedContentReleaseId: DEMO_F_EVAL_RELEASE_ID,
    status: 'submitted',
    isPractice: false,
    startedAt: '2026-12-30T10:00:00.000Z',
    submittedAt: '2026-12-30T11:30:00.000Z',
    gradedAt: '2026-12-30T11:30:00.000Z',
    totalItems,
    answeredCount: totalItems,
    correctCount,
    missedCount,
    unansweredCount: 0,
    flaggedCount,
    accuracyPct: roundAccuracyPct(correctCount, totalItems),
    elapsedSeconds: 5400,
    defaultFilter: 'missed',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/mocks?exam=demo-f',
    topicUrl: null,
    debriefUrl: `/assessments/attempts/${attemptId}/debrief`,
    isCourseOpen: true,
    topicBreakdown: [],
    taskStatementBreakdown,
    masteryDelta: {
      appliesToMastery: false,
      topic: null,
      examDomain: null,
    },
    mockMeta,
    items,
  };

  const { items: preloadedItems, triageSummaryLines } = selectDebriefItemsForAttempt({
    results,
    focusItemPosition: null,
    mockMeta,
    timeLimitMinutes,
    examCode: 'demo-f',
  });

  const debriefSummary = buildDebriefSummaryDTO(results, [], {
    mockMeta,
    preloadedItems,
    examCode: 'demo-f',
    timeLimitMinutes,
  });

  const tsTitleById = new Map(contract.taskStatements.map((ts) => [ts.taskStatementId, ts.title]));
  const allItems = items.map((item) =>
    toDebriefPreloadedItem(item, undefined, {
      primaryTaskStatementTitle: tsTitleById.get(item.primaryTaskStatementId) ?? null,
    })
  );

  return {
    id: 'demof-mock-01-flat-debrief',
    examCode: 'demo-f',
    title: 'Demo – Foundations flat 70-item Mock Exam Debrief (0 scenarios, 8 domains)',
    formKind: 'mock_exam',
    domainCoverage: contract.examDomains.map((d) => d.domainId),
    timeLimitMinutes,
    rubricTags: [
      'opening_length_120',
      'followup_length_150',
      'one_question_at_a_time',
      'start_from_learner_pick',
      'ask_once_before_explaining',
      'steering_named_question',
      'mock_lazy_loader',
      'citations_and_pinned_revision',
    ],
    summary:
      'Flat 70-item Demo – Foundations Mock Exam (0 scenarios, 8 domains) with a 3-miss cluster on tool error handling (Q21–Q23) and 2 late misses on server guardrails (Q65–Q66).',
    results,
    mockMeta,
    debriefSummary,
    preloadedItems,
    allItems,
    scenarios: [],
    triageSummaryLines,
    preloadedCitations: [...DEMO_F_DEBRIEF_CITATIONS],
    outOfScopeRules: [],
    turns: [
      {
        turnIndex: 0,
        userMessage: 'Walk me through my main gap from this mock exam.',
        focusItemPosition: null,
        expectations: {
          maxWords: 120,
          expectedQuestionNumbers: [21],
          singleQuestionOnly: true,
          expectRemainingCount: true,
          expectAskOnce: true,
          expectCitation: true,
        },
        humanRubricNotes:
          'Starts with the first miss in the top cluster (Q21), asks once what made the learner skip tool_result, notes how many misses remain, and uses official guide skill names without mentioning scenarios or Exam objective N.N.',
      },
      {
        turnIndex: 1,
        userMessage: 'Just explain Question 65 directly.',
        focusItemPosition: 64,
        expectations: {
          maxWords: 150,
          expectedQuestionNumbers: [65],
          singleQuestionOnly: true,
          forbidAskingBack: true,
          expectCitation: true,
        },
        humanRubricNotes:
          'Follows the learner to Question 65 (> 60), explains directly why numeric ten-book quotas belong in server tool code with is_error: true rather than prompt text, cites [1], and does not ask back.',
      },
    ],
  };
}

export function getDemoFDebriefEvalSet(): readonly ExamDebriefEvalConversation[] {
  if (!cachedDemoFDebriefSet) {
    cachedDemoFDebriefSet = [buildDemoFFlatMockDebriefConversation()];
  }
  return cachedDemoFDebriefSet;
}
