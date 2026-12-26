import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/attempts/att_test/results',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

import {
  basicCatalog,
  ComponentContext,
  MessageProcessor,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { DebriefSummaryView } from '@/components/a2ui/widgets/DebriefSummary';
import { FocusedItemStepLinks } from '@/components/debrief/FocusedItemStepLinks';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { compileDebriefSummarySurface } from '@/lib/a2ui/server-compiler';
import {
  buildItemTeachingStepPlan,
  buildLessonReturnTo,
  buildLessonTeachingCatalogEntry,
  buildTeachingStepHref,
  deduplicateMissedTeachingSteps,
  parseLessonDeepLinkSearchParams,
  resolveDeepLinkBeatIndex,
  resolveTeachingStepRefsFromCatalog,
  selectTopicTestPrimaryStepCta,
} from '@/lib/assessments/teaching-steps';
import type {
  ActiveAttemptDetailDTO,
  AttemptResultsDTO,
  ResultsItemDTO,
  ResultsTeachingStepDTO,
} from '@/lib/assessments/types';
import {
  assertNoSecretFields,
  clearImmutableReleaseCachesForTests,
  SecretLeakageError,
} from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import {
  buildDebriefSummaryDTO,
  reprojectDebriefSummarySurface,
  startOrResumeDebriefSession,
} from '@/lib/debrief/service';
import type { PersistedSurfaceDTO } from '@/lib/contracts';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { GET as briefingGet } from '@/app/api/assessments/[formId]/briefing/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { GET as attemptResultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_V1 = 'rel-t110-links-v1';
const RELEASE_V2 = 'rel-t110-links-v2';
const NAMESPACE = 'ns-t110-links-v1';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeStep(overrides: Partial<ResultsTeachingStepDTO> = {}): ResultsTeachingStepDTO {
  const lessonId = overrides.lessonId ?? 'topic-1-3-lesson-3';
  const beatId = overrides.beatId ?? 'beat_1_identity_gate';
  return {
    lessonId,
    lessonTitle: overrides.lessonTitle ?? "Lab: stop a refund your agent shouldn't make",
    beatId,
    beatIndex: overrides.beatIndex ?? 0,
    stepNumber: overrides.stepNumber ?? 1,
    stepTitle: overrides.stepTitle ?? 'Block order tools until the customer is verified',
    href: overrides.href ?? buildTeachingStepHref(lessonId, beatId),
  };
}

function makeResultsItem(
  position: number,
  overrides: Partial<ResultsItemDTO> = {}
): ResultsItemDTO {
  const isCorrect = overrides.isCorrect ?? false;
  const isUnanswered = overrides.isUnanswered ?? false;
  return {
    itemPosition: position,
    itemId: overrides.itemId ?? `fixture_item_${position + 1}`,
    itemRevisionId: `rel:fixture_item_${position + 1}:v1`,
    slotId: `slot_${position + 1}`,
    domainId: 'd1',
    topicId: 'topic-1-3',
    primaryTaskStatementId: '1.4',
    selectedOptionId: isUnanswered ? null : isCorrect ? 'opt_a' : 'opt_b',
    selectedDisplayLetter: isUnanswered ? null : isCorrect ? 'A' : 'B',
    correctOptionId: 'opt_a',
    correctDisplayLetter: 'A',
    isCorrect,
    isUnanswered,
    flagged: overrides.flagged ?? false,
    stemMarkdown: overrides.stemMarkdown ?? `Fixture stem for question ${position + 1}.`,
    options: [
      {
        displayLetter: 'A',
        optionId: 'opt_a',
        textMarkdown: 'Enforce the prerequisite in code.',
        rationale: 'Programmatic gates cannot be bypassed by prompts.',
        isCorrect: true,
        isSelected: !isUnanswered && isCorrect,
      },
      {
        displayLetter: 'B',
        optionId: 'opt_b',
        textMarkdown: 'Rely on a prompt reminder.',
        rationale: 'Prompt reminders are probabilistic.',
        isCorrect: false,
        isSelected: !isUnanswered && !isCorrect,
      },
    ],
    explanationSummary: 'Use programmatic checks for mandatory rules.',
    sourceRefs: [],
    teachingSteps: overrides.teachingSteps ?? [],
  };
}

function makeAttemptResults(overrides: Partial<AttemptResultsDTO> = {}): AttemptResultsDTO {
  const items = overrides.items ?? [
    makeResultsItem(0, { isCorrect: false, teachingSteps: [makeStep()] }),
    makeResultsItem(1, { isCorrect: false, isUnanswered: true, teachingSteps: [makeStep()] }),
  ];
  const totalItems = overrides.totalItems ?? items.length;
  const correctCount = overrides.correctCount ?? items.filter((i) => i.isCorrect).length;
  const unansweredCount = overrides.unansweredCount ?? items.filter((i) => i.isUnanswered).length;
  const missedCount = overrides.missedCount ?? totalItems - correctCount;
  return {
    attemptId: overrides.attemptId ?? 'att_fixture_110',
    learnerId: 'learner_fixture',
    formId: overrides.formId ?? 'tt-1-3-end',
    formKind: overrides.formKind ?? 'topic_test',
    topicId: overrides.topicId !== undefined ? overrides.topicId : 'topic-1-3',
    topicTitle: overrides.topicTitle !== undefined ? overrides.topicTitle : 'Hooks and prerequisites',
    title: overrides.title ?? 'Topic Test: Hooks and prerequisites',
    pinnedContentReleaseId: RELEASE_V1,
    status: 'submitted',
    startedAt: '2026-12-26T09:00:00.000Z',
    submittedAt: '2026-12-26T09:05:00.000Z',
    gradedAt: '2026-12-26T09:05:00.000Z',
    totalItems,
    answeredCount: totalItems - unansweredCount,
    correctCount,
    missedCount,
    unansweredCount,
    flaggedCount: items.filter((i) => i.flagged).length,
    accuracyPct:
      overrides.accuracyPct ??
      (totalItems > 0 ? Math.round((correctCount / totalItems) * 1000) / 10 : 0),
    elapsedSeconds: 300,
    defaultFilter: missedCount > 0 ? 'missed' : 'all',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/topics/topic-1-3/tests/tt-1-3-end',
    topicUrl: '/topics/topic-1-3',
    debriefUrl: '/attempts/att_fixture_110/debrief',
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
    items,
  };
}

function makeMockMeta(items: ResultsItemDTO[]): MockResultMetadataDTO {
  const itemScenarioByPosition: Record<number, string> = {};
  for (const item of items) {
    itemScenarioByPosition[item.itemPosition] = 'sc_fixture_1';
  }
  return {
    attemptId: 'att_fixture_110',
    stableFormId: 'mock-fixture-1',
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    recordedAt: '2026-12-26T09:05:00.000Z',
    domainBreakdown: [],
    scenarioBreakdown: [
      {
        scenarioId: 'sc_fixture_1',
        archetype: 'A1',
        title: 'Fixture Support Scenario',
        displayOrder: 0,
        correct: items.filter((i) => i.isCorrect).length,
        total: items.length,
        accuracyPct:
          items.length > 0
            ? Math.round((items.filter((i) => i.isCorrect).length / items.length) * 1000) / 10
            : 0,
      },
    ],
    scenarios: [
      {
        scenarioId: 'sc_fixture_1',
        archetype: 'A1',
        title: 'Fixture Support Scenario',
        bodyMarkdown: 'Fixture scenario brief.',
        artifacts: [],
        displayOrder: 0,
      },
    ],
    itemScenarioByPosition,
    reviewSuggestionsRaised: [],
    reviewSuggestionsCleared: [],
  };
}

describe('Issue #110 — Teaching-step helpers, deduplication, deep-link parsing & secret guards', () => {
  it('resolves valid teaching_steps from lesson catalogs and drops missing/removed steps without broken links', () => {
    const pinnedCatalog = new Map([
      [
        'topic-1-3-lesson-3',
        buildLessonTeachingCatalogEntry({
          lessonId: 'topic-1-3-lesson-3',
          title: 'Topic 1.3 · Lesson 3: Hooks Lab',
          learnerTitle: "Lab: stop a refund your agent shouldn't make",
          blueprint: {
            teaching_beats: [
              {
                beat_id: 'beat_1_identity_gate',
                title: 'Programmatic Gate',
                learner: { title: 'Block order tools until the customer is verified' },
              },
              {
                beat_id: 'beat_2_old_removed',
                title: 'Legacy Beat',
                learner: { title: 'Removed in active release' },
              },
            ],
          },
        }),
      ],
    ]);

    const activeCatalog = new Map([
      [
        'topic-1-3-lesson-3',
        buildLessonTeachingCatalogEntry({
          lessonId: 'topic-1-3-lesson-3',
          title: 'Topic 1.3 · Lesson 3: Hooks Lab',
          learnerTitle: "Lab: stop a refund your agent shouldn't make",
          blueprint: {
            teaching_beats: [
              {
                beat_id: 'beat_1_identity_gate',
                title: 'Programmatic Gate',
                learner: { title: 'Block order tools until the customer is verified' },
              },
            ],
          },
        }),
      ],
    ]);

    const resolved = resolveTeachingStepRefsFromCatalog(
      [
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_1_identity_gate' },
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_1_identity_gate' }, // duplicate
        { lesson_id: 'topic-1-3-lesson-3', beat_id: 'beat_2_old_removed' }, // gone in active release
        { lesson_id: 'deleted-lesson', beat_id: 'beat_1' }, // gone lesson
      ],
      activeCatalog,
      pinnedCatalog
    );

    expect(resolved).toEqual([
      {
        lessonId: 'topic-1-3-lesson-3',
        lessonTitle: "Lab: stop a refund your agent shouldn't make",
        beatId: 'beat_1_identity_gate',
        beatIndex: 0,
        stepNumber: 1,
        stepTitle: 'Block order tools until the customer is verified',
        href: '/lessons/topic-1-3-lesson-3?beat=beat_1_identity_gate',
      },
    ]);
  });

  it('deduplicates shared steps across missed and blank items while ignoring correct items', () => {
    const step1 = makeStep({
      beatId: 'beat_1_identity_gate',
      beatIndex: 0,
      stepNumber: 1,
      stepTitle: 'Block order tools until the customer is verified',
    });
    const step3 = makeStep({
      beatId: 'beat_3_pre_tool_denial',
      beatIndex: 2,
      stepNumber: 3,
      stepTitle: 'Block over-cap refunds before they run',
    });

    const items: ResultsItemDTO[] = [
      makeResultsItem(0, { isCorrect: true, teachingSteps: [step1] }), // correct -> ignored
      makeResultsItem(1, { isCorrect: false, teachingSteps: [step1] }), // miss #1 -> offers step1
      makeResultsItem(2, { isCorrect: false, isUnanswered: true, teachingSteps: [step1, step3] }), // blank -> shares step1, offers step3
      makeResultsItem(3, { isCorrect: false, teachingSteps: [step3] }), // miss #3 -> shares step3
    ];

    const deduped = deduplicateMissedTeachingSteps(items);
    expect(deduped).toHaveLength(2);
    expect(deduped[0].step.beatId).toBe('beat_1_identity_gate');
    expect(deduped[0].questionNumbers).toEqual([2, 3]);
    expect(deduped[1].step.beatId).toBe('beat_3_pre_tool_denial');
    expect(deduped[1].questionNumbers).toEqual([3, 4]);

    const plan = buildItemTeachingStepPlan(items);
    expect(plan.has(0)).toBe(false);
    expect(plan.get(1)?.offerSteps.map((s) => s.beatId)).toEqual(['beat_1_identity_gate']);
    expect(plan.get(1)?.sharedSteps).toEqual([]);
    expect(plan.get(2)?.offerSteps.map((s) => s.beatId)).toEqual(['beat_3_pre_tool_denial']);
    expect(plan.get(2)?.sharedSteps.map((s) => s.step.beatId)).toEqual(['beat_1_identity_gate']);
    expect(plan.get(2)?.sharedSteps[0].firstQuestionNumber).toBe(2);
    expect(plan.get(3)?.offerSteps).toEqual([]);
    expect(plan.get(3)?.sharedSteps[0].firstQuestionNumber).toBe(3);
  });

  it('selects primary step CTA on Topic Tests only when <80% and at least one missed step exists', () => {
    const step1 = makeStep();
    const belowWithStep = makeAttemptResults({
      accuracyPct: 66.7,
      items: [
        makeResultsItem(0, { isCorrect: true, teachingSteps: [step1] }),
        makeResultsItem(1, { isCorrect: false, teachingSteps: [step1] }),
      ],
    });
    expect(selectTopicTestPrimaryStepCta(belowWithStep)?.beatId).toBe('beat_1_identity_gate');

    const at80WithStep = makeAttemptResults({
      accuracyPct: 80,
      items: [
        makeResultsItem(0, { isCorrect: false, teachingSteps: [step1] }),
        makeResultsItem(1, { isCorrect: true }),
        makeResultsItem(2, { isCorrect: true }),
        makeResultsItem(3, { isCorrect: true }),
        makeResultsItem(4, { isCorrect: true }),
      ],
    });
    expect(selectTopicTestPrimaryStepCta(at80WithStep)).toBeNull();

    const belowWithoutSteps = makeAttemptResults({
      accuracyPct: 50,
      items: [makeResultsItem(0, { isCorrect: false, teachingSteps: [] })],
    });
    expect(selectTopicTestPrimaryStepCta(belowWithoutSteps)).toBeNull();
  });

  it('parses and resolves ?beat=<beatId> and ?step=<1..4> deep links gracefully', () => {
    expect(parseLessonDeepLinkSearchParams({ beat: ' beat_3_pre_tool_denial ' })).toEqual({
      initialBeatId: 'beat_3_pre_tool_denial',
      initialStepNumber: null,
    });
    expect(parseLessonDeepLinkSearchParams({ step: '3' })).toEqual({
      initialBeatId: null,
      initialStepNumber: 3,
    });
    expect(parseLessonDeepLinkSearchParams({ step: '0' })).toEqual({
      initialBeatId: null,
      initialStepNumber: null,
    });
    expect(parseLessonDeepLinkSearchParams({ step: 'not-a-number' })).toEqual({
      initialBeatId: null,
      initialStepNumber: null,
    });

    const beats = [
      { beatId: 'beat_1_identity_gate', beatIndex: 0 },
      { beatId: 'beat_2_post_tool_normalization', beatIndex: 1 },
      { beatId: 'beat_3_pre_tool_denial', beatIndex: 2 },
      { beatId: 'beat_4_structured_handoff', beatIndex: 3 },
    ];

    expect(
      resolveDeepLinkBeatIndex(beats, { beatId: 'beat_3_pre_tool_denial', stepNumber: 1 })
    ).toBe(2);
    expect(resolveDeepLinkBeatIndex(beats, { stepNumber: 4 })).toBe(3);
    expect(resolveDeepLinkBeatIndex(beats, { beatId: 'missing_beat', stepNumber: 2 })).toBe(1);
    expect(resolveDeepLinkBeatIndex(beats, { beatId: 'missing_beat', stepNumber: 99 })).toBeNull();
  });

  it('keeps both ?beat= and its ?step= fallback in the address used after sign-in', () => {
    expect(
      buildLessonReturnTo('topic-1-3-lesson-3', { initialBeatId: 'beat_x', initialStepNumber: 2 })
    ).toBe('/lessons/topic-1-3-lesson-3?beat=beat_x&step=2');
    expect(buildLessonReturnTo('l1', { initialBeatId: null, initialStepNumber: null })).toBe(
      '/lessons/l1'
    );
  });

  it('blocks teaching_steps keys inside assertNoSecretFields for pre-submit/public DTOs', () => {
    expect(() =>
      assertNoSecretFields({ items: [{ teachingSteps: [{ lessonId: 'l', beatId: 'b' }] }] }, 'test')
    ).toThrow(SecretLeakageError);
    expect(() =>
      assertNoSecretFields({ teaching_steps: [{ lesson_id: 'l', beat_id: 'b' }] }, 'test')
    ).toThrow(SecretLeakageError);
  });
});

describe('Issue #110 — Results & Debrief UI rendering (Topic Test, Mock Exam, DebriefSummary)', () => {
  it('TopicTestResultsView <80% prioritizes first missed step with Retake beside it and deduplicates shared steps', () => {
    const step1 = makeStep({
      beatId: 'beat_1_identity_gate',
      beatIndex: 0,
      stepNumber: 1,
      stepTitle: 'Block order tools until the customer is verified',
    });
    const step3 = makeStep({
      beatId: 'beat_3_pre_tool_denial',
      beatIndex: 2,
      stepNumber: 3,
      stepTitle: 'Block over-cap refunds before they run',
    });

    const results = makeAttemptResults({
      accuracyPct: 50,
      items: [
        makeResultsItem(0, { isCorrect: false, teachingSteps: [step1] }),
        makeResultsItem(1, { isCorrect: false, isUnanswered: true, teachingSteps: [step1, step3] }),
        makeResultsItem(2, { isCorrect: true, teachingSteps: [step1] }),
        makeResultsItem(3, { isCorrect: true }),
      ],
    });

    const html = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results,
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );

    // Primary CTA opens first missed step, with Retake immediately beside it
    expect(html).toContain('data-testid="results-review-first-step-cta"');
    expect(html).toContain('Review this: Block order tools until the customer is verified');
    const primaryIdx = html.indexOf('data-testid="results-review-first-step-cta"');
    const retakeIdx = html.indexOf('data-testid="results-retake-link"');
    const debriefIdx = html.indexOf('data-testid="results-open-debrief-cta"');
    expect(primaryIdx).toBeGreaterThan(-1);
    expect(retakeIdx).toBeGreaterThan(primaryIdx);
    expect(debriefIdx).toBeGreaterThan(retakeIdx);

    // Step 1 is offered ONCE in the question list (on item 0), and referenced on item 1 without duplicating the link
    const step1LinkMatches = html.match(/data-beat-id="beat_1_identity_gate"/g) ?? [];
    expect(step1LinkMatches).toHaveLength(1);
    expect(html).toContain('data-testid="results-review-step-link-0"');
    expect(html).toContain('data-testid="results-review-step-shared-1"');
    expect(html).toContain('Review step already listed on Question 1');
    // Blank question item 1 still links to its non-duplicate step 3
    expect(html).toContain('data-testid="results-review-step-link-1"');
    expect(html).toContain('data-beat-id="beat_3_pre_tool_denial"');
    expect(html).toContain('Block over-cap refunds before they run');
  });

  it('TopicTestResultsView >=80% or without teaching steps preserves existing CTA behavior', () => {
    const step1 = makeStep();
    const passingResults = makeAttemptResults({
      accuracyPct: 80,
      items: [
        makeResultsItem(0, { isCorrect: false, teachingSteps: [step1] }),
        makeResultsItem(1, { isCorrect: true }),
        makeResultsItem(2, { isCorrect: true }),
        makeResultsItem(3, { isCorrect: true }),
        makeResultsItem(4, { isCorrect: true }),
      ],
    });

    const passingHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: passingResults,
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(passingHtml).not.toContain('data-testid="results-review-first-step-cta"');
    expect(passingHtml).toContain('data-testid="results-open-debrief-cta"');
    // Missed question still links to its step
    expect(passingHtml).toContain('data-testid="results-review-step-link-0"');

    const noStepsResults = makeAttemptResults({
      accuracyPct: 50,
      items: [
        makeResultsItem(0, { isCorrect: false, teachingSteps: [] }),
        makeResultsItem(1, { isCorrect: true, teachingSteps: [] }),
      ],
    });
    const noStepsHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: noStepsResults,
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(noStepsHtml).not.toContain('data-testid="results-review-first-step-cta"');
    expect(noStepsHtml).not.toContain('results-review-step-link-');
    expect(noStepsHtml).toContain('data-testid="results-open-debrief-cta"');
  });

  it('MockExamResultsView renders deduplicated "Review this" step links on missed/blank questions', () => {
    const step1 = makeStep({
      beatId: 'beat_1_identity_gate',
      stepTitle: 'Block order tools until the customer is verified',
    });
    const step4 = makeStep({
      beatId: 'beat_4_structured_handoff',
      beatIndex: 3,
      stepNumber: 4,
      stepTitle: 'Finish the $500 cap and 4-field handoff',
    });
    const items = [
      makeResultsItem(0, { isCorrect: false, teachingSteps: [step1] }),
      makeResultsItem(1, { isCorrect: false, isUnanswered: true, teachingSteps: [step1, step4] }),
    ];
    const results = makeAttemptResults({
      formId: 'mock-exam-1',
      formKind: 'mock_exam',
      topicId: null,
      topicTitle: null,
      title: 'Mock Exam 1',
      accuracyPct: 0,
      items,
    });
    const mockMeta = makeMockMeta(items);

    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results,
        mockMeta,
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );

    expect(html).not.toContain('results-review-first-step-cta');
    expect(html).toContain('Review this:');
    expect(html).toContain('Block order tools until the customer is verified');
    expect(html).toContain('Finish the $500 cap and 4-field handoff');
    expect((html.match(/data-beat-id="beat_1_identity_gate"/g) ?? []).length).toBe(1);
    expect((html.match(/data-beat-id="beat_4_structured_handoff"/g) ?? []).length).toBe(1);
    expect(html).toContain('data-testid="results-review-step-shared-1"');
  });

  it('DebriefSummary exposes deduplicated recommendedSteps safely through server-compiler and renders step links', () => {
    const step1 = makeStep({ beatId: 'beat_1_identity_gate', stepNumber: 1 });
    const step3 = makeStep({
      beatId: 'beat_3_pre_tool_denial',
      beatIndex: 2,
      stepNumber: 3,
      stepTitle: 'Block over-cap refunds before they run',
    });
    const results = makeAttemptResults({
      accuracyPct: 33.3,
      items: [
        makeResultsItem(0, { isCorrect: false, teachingSteps: [step1] }),
        makeResultsItem(1, { isCorrect: false, teachingSteps: [step1] }),
        makeResultsItem(2, { isCorrect: false, isUnanswered: true, teachingSteps: [step3] }),
      ],
    });

    const summary = buildDebriefSummaryDTO(results, []);
    expect(summary.recommendedSteps).toHaveLength(2);
    expect(summary.recommendedSteps?.[0]).toMatchObject({
      lessonId: 'topic-1-3-lesson-3',
      beatId: 'beat_1_identity_gate',
      stepNumber: 1,
      href: '/lessons/topic-1-3-lesson-3?beat=beat_1_identity_gate',
      questionNumbers: [1, 2],
    });
    expect(summary.recommendedSteps?.[1]).toMatchObject({
      beatId: 'beat_3_pre_tool_denial',
      stepNumber: 3,
      questionNumbers: [3],
    });

    const compiled = compileDebriefSummarySurface(summary);
    const processor = new MessageProcessor([basicCatalog, getCcafReactCatalog()]);
    processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
    const surface = processor.model.getSurface(compiled.surfaceId)!;
    const rootComp = surface.componentsModel.get('root')!;
    const ctx = new ComponentContext(surface, rootComp.id, '/');

    const html = renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: async () => {},
            onSubmitConceptCheck: async () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
          },
        },
        React.createElement(DebriefSummaryView, { context: ctx })
      )
    );

    expect(html).toContain('data-testid="debrief-recommended-steps"');
    expect(html).toContain('/lessons/topic-1-3-lesson-3?beat=beat_1_identity_gate');
    expect(html).toContain('/lessons/topic-1-3-lesson-3?beat=beat_3_pre_tool_denial');
    expect(html).toContain('Questions 1, 2');
    expect(html).toContain('Question 3');

    // Reopened after a release that removed step3: no stale link stays in the saved chips
    const fresh = buildDebriefSummaryDTO(
      makeAttemptResults({
        accuracyPct: 33.3,
        items: [
          makeResultsItem(0, { teachingSteps: [step1] }),
          makeResultsItem(1, { teachingSteps: [step1] }),
          makeResultsItem(2, { isUnanswered: true, teachingSteps: [] }),
        ],
      }),
      []
    );
    const saved = {
      surfaceId: compiled.surfaceId,
      widgetKind: 'debrief_summary',
      state: compiled.state,
      createSurfaceMessage: compiled.createSurfaceMessage,
    } as unknown as PersistedSurfaceDTO;
    expect(JSON.stringify(saved)).toContain('beat_3_pre_tool_denial');
    const reopened = reprojectDebriefSummarySurface(saved, fresh);
    expect(JSON.stringify(reopened)).not.toContain('beat_3_pre_tool_denial');
    const chips = (reopened.state as { itemChips: Array<Record<string, unknown>> }).itemChips;
    expect(chips).toHaveLength(3);
    expect(chips[0].teachingSteps).toEqual([step1]);
    expect(chips[2]).toMatchObject({ questionNumber: 3, isUnanswered: true });
  });

  it('links the focused Debrief question to its step only when it was missed', () => {
    const render = (isCorrect: boolean) =>
      renderToStaticMarkup(
        React.createElement(FocusedItemStepLinks, {
          item: { isCorrect, teachingSteps: [makeStep()] },
        })
      );
    expect(render(false)).toContain('href="/lessons/topic-1-3-lesson-3?beat=beat_1_identity_gate"');
    expect(render(true)).toBe('');
  });
});

describe('Issue #110 — Server/DB end-to-end verification (zero leak in active attempts, submitted resolution, old releases, Debrief)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t110_step_links');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_V1,
      namespace: NAMESPACE,
      actor: 't110-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_V1,
      namespace: NAMESPACE,
      actor: 't110-test',
      databaseUrl: db.connectionString,
    });

    // Attach teaching_steps_json to public milestone-1 fixture items in RELEASE_V1:
    // items 01 & 02 share beat_1_identity_gate; item 03 points to beat_3_pre_tool_denial;
    // item 04 points to beat_4_structured_handoff; items 05 & 06 intentionally have none.
    await dbQuery(
      `UPDATE items
          SET teaching_steps_json = CASE item_id
            WHEN 'item_tt_d1_t3_01_v1' THEN '[{"lesson_id":"topic-1-3-lesson-3","beat_id":"beat_1_identity_gate"}]'::jsonb
            WHEN 'item_tt_d1_t3_02_v1' THEN '[{"lesson_id":"topic-1-3-lesson-3","beat_id":"beat_1_identity_gate"}]'::jsonb
            WHEN 'item_tt_d1_t3_03_v1' THEN '[{"lesson_id":"topic-1-3-lesson-3","beat_id":"beat_3_pre_tool_denial"}]'::jsonb
            WHEN 'item_tt_d1_t3_04_v1' THEN '[{"lesson_id":"topic-1-3-lesson-3","beat_id":"beat_4_structured_handoff"}]'::jsonb
            ELSE '[]'::jsonb
          END
        WHERE content_release_id = $1`,
      [RELEASE_V1]
    );
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('reveals ZERO teaching_steps during briefing, active attempt, or abandoned attempt, and resolves them ONLY after submit', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([]));
    const token = mintTestSessionToken({
      workosUserId: 'wos_t110_zero_leak',
      email: 't110-zeroleak@example.com',
    });

    // 1. Briefing must expose ZERO teaching_steps
    const briefRes = await briefingGet(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/briefing`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect(briefRes.status).toBe(200);
    const briefText = await briefRes.text();
    expect(briefText).not.toContain('teachingSteps');
    expect(briefText).not.toContain('teaching_steps');
    expect(briefText).not.toContain('beat_1_identity_gate');
    expect(briefText).not.toContain('Block order tools until the customer is verified');

    // 2. Start attempt -> active attempt GET reveals ZERO teaching_steps
    const startRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect([200, 201]).toContain(startRes.status);
    const { attemptId } = (await startRes.json()) as { attemptId: string };

    const activeRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(activeRes.status).toBe(200);
    const activeBody = (await activeRes.json()) as ActiveAttemptDetailDTO;
    assertNoSecretFields(activeBody, 'GET /api/attempts/[id] active');
    const activeJson = JSON.stringify(activeBody);
    expect(activeJson).not.toContain('teachingSteps');
    expect(activeJson).not.toContain('teaching_steps');
    expect(activeJson).not.toContain('beat_1_identity_gate');
    expect(activeJson).not.toContain('beat_3_pre_tool_denial');
    expect(activeJson).not.toContain('Block order tools until the customer is verified');

    // 3. Results route MUST reject in_progress attempt with 409 and zero step data
    const earlyResultsRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(earlyResultsRes.status).toBe(409);
    const earlyResultsText = await earlyResultsRes.text();
    expect(earlyResultsText).not.toContain('beat_1_identity_gate');
    expect(earlyResultsText).not.toContain('teachingSteps');

    // 4. Answer ONLY one item wrong, leave others blank -> submit (<80%)
    const keysRes = await dbQuery<{ item_id: string; correct_option_id: string }>(
      `SELECT item_id, correct_option_id FROM item_keys WHERE content_release_id = $1`,
      [RELEASE_V1]
    );
    const correctByItem = new Map(keysRes.rows.map((r) => [r.item_id, r.correct_option_id]));

    const firstItem = activeBody.items[0];
    const wrongOpt = firstItem.options.find(
      (o) => o.optionId !== correctByItem.get(firstItem.itemId)
    )!;
    const saveRes = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/${firstItem.itemPosition}`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedOptionId: wrongOpt.optionId,
          flagged: false,
          sequenceRev: 1,
        }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: String(firstItem.itemPosition) }) }
    );
    expect(saveRes.status).toBe(200);
    const saveText = await saveRes.text();
    expect(saveText).not.toContain('teachingSteps');
    expect(saveText).not.toContain('beat_1_identity_gate');

    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(submitRes.status).toBe(200);

    // 5. Submitted results MUST resolve teaching_steps cleanly
    const resultsRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(resultsRes.status).toBe(200);
    const results = (await resultsRes.json()) as AttemptResultsDTO;
    expect(results.accuracyPct).toBe(0);

    const item01 = results.items.find((i) => i.itemId === 'item_tt_d1_t3_01_v1')!;
    const item02 = results.items.find((i) => i.itemId === 'item_tt_d1_t3_02_v1')!;
    const item03 = results.items.find((i) => i.itemId === 'item_tt_d1_t3_03_v1')!;
    const item05 = results.items.find((i) => i.itemId === 'item_tt_d1_t3_05_v1')!;

    expect(item01.teachingSteps).toEqual([
      {
        lessonId: 'topic-1-3-lesson-3',
        lessonTitle: "Lab: stop a refund your agent shouldn't make",
        beatId: 'beat_1_identity_gate',
        beatIndex: 0,
        stepNumber: 1,
        stepTitle: 'Block order tools until the customer is verified',
        href: '/lessons/topic-1-3-lesson-3?beat=beat_1_identity_gate',
      },
    ]);
    expect(item02.teachingSteps?.[0]?.beatId).toBe('beat_1_identity_gate');
    expect(item03.teachingSteps?.[0]).toMatchObject({
      beatId: 'beat_3_pre_tool_denial',
      beatIndex: 2,
      stepNumber: 3,
      stepTitle: 'Block over-cap refunds before they run',
      href: '/lessons/topic-1-3-lesson-3?beat=beat_3_pre_tool_denial',
    });
    expect(item05.teachingSteps).toEqual([]);

    // 6. Debrief service exposes deduplicated recommendedSteps & per-item teachingSteps
    const debriefOutcome = await startOrResumeDebriefSession({
      learnerId: results.learnerId,
      attemptId,
      deferPreload: true,
    });
    expect(debriefOutcome.ok).toBe(true);
    if (debriefOutcome.ok) {
      const steps = debriefOutcome.context.debriefSummary.recommendedSteps ?? [];
      const beat1Entries = steps.filter((s) => s.beatId === 'beat_1_identity_gate');
      expect(beat1Entries).toHaveLength(1);
      expect(beat1Entries[0].questionNumbers).toHaveLength(2);
      expect(steps.map((s) => s.beatId)).toContain('beat_3_pre_tool_denial');
      expect(steps.map((s) => s.beatId)).toContain('beat_4_structured_handoff');
      const preloaded01 = debriefOutcome.context.preloadedItems.find(
        (p) => p.itemId === 'item_tt_d1_t3_01_v1'
      );
      expect(preloaded01?.teachingSteps?.[0]?.href).toBe(
        '/lessons/topic-1-3-lesson-3?beat=beat_1_identity_gate'
      );
    }

    // 7. Abandoned attempt reveals ZERO teaching_steps
    const start2 = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    const { attemptId: abandonedId } = (await start2.json()) as { attemptId: string };
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${abandonedId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: abandonedId }) }
    );
    expect(abandonRes.status).toBe(200);
    const abandonedResultsRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${abandonedId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: abandonedId }) }
    );
    expect(abandonedResultsRes.status).toBe(403);
    expect(await abandonedResultsRes.text()).not.toContain('beat_1_identity_gate');

    // 8. Older-release safety: publish & activate RELEASE_V2 with beat_3_pre_tool_denial removed;
    //    re-reading the V1 submitted attempt drops the removed beat (ZERO broken links) while
    //    preserving still-valid links!
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_V2,
      namespace: NAMESPACE,
      actor: 't110-test-v2',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_V2,
      namespace: NAMESPACE,
      actor: 't110-test-v2',
      databaseUrl: db.connectionString,
    });
    await dbQuery(
      `UPDATE lessons
          SET blueprint_json = jsonb_set(
            blueprint_json,
            '{teaching_beats}',
            (
              SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb)
                FROM jsonb_array_elements(blueprint_json->'teaching_beats') AS elem
               WHERE elem->>'beat_id' <> 'beat_3_pre_tool_denial'
            )
          )
        WHERE content_release_id = $1
          AND lesson_id = 'topic-1-3-lesson-3'`,
      [RELEASE_V2]
    );

    const oldAttemptAfterUpgradeRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(oldAttemptAfterUpgradeRes.status).toBe(200);
    const upgradedResults = (await oldAttemptAfterUpgradeRes.json()) as AttemptResultsDTO;
    const upgradedItem01 = upgradedResults.items.find((i) => i.itemId === 'item_tt_d1_t3_01_v1')!;
    const upgradedItem03 = upgradedResults.items.find((i) => i.itemId === 'item_tt_d1_t3_03_v1')!;
    expect(upgradedItem01.teachingSteps).toHaveLength(1);
    expect(upgradedItem01.teachingSteps?.[0]?.beatId).toBe('beat_1_identity_gate');
    // Removed beat is omitted -> zero broken links!
    expect(upgradedItem03.teachingSteps).toEqual([]);

    // Clearing the release caches also clears the step catalog
    await dbQuery(
      `UPDATE lessons SET blueprint_json = jsonb_set(blueprint_json, '{teaching_beats}', '[]'::jsonb)
        WHERE content_release_id = $1 AND lesson_id = 'topic-1-3-lesson-3'`,
      [RELEASE_V2]
    );
    clearImmutableReleaseCachesForTests(await getDbPool());
    const recheckRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    const recheck = (await recheckRes.json()) as AttemptResultsDTO;
    expect(recheck.items.flatMap((i) => i.teachingSteps ?? [])).toEqual([]);
  });
});
