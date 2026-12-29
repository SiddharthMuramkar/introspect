import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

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

vi.mock('@/components/a2ui/DynamicA2uiSurface', () => ({
  DynamicA2uiSurface: () => React.createElement('div', { 'data-mock-surface': 'true' }),
}));

import { makeInlineSurfaceId } from '@/lib/a2ui/ccaf-catalog-shared';
import type { LessonQuizQuestionMetaDTO, PersistedSurfaceDTO } from '@/lib/contracts';
import {
  resolveStepPrimaryButtonAction,
  type ResolveStepPrimaryButtonInput,
  type StepPrimaryButtonAction,
} from '@/components/lesson/lesson-workspace-logic';
import {
  LessonPersistentBottomBar,
  type LessonFixStepAction,
} from '@/components/lesson/ProductionLessonWorkspace';

const EXPECTED_PRIMARY_BUTTON_CLASS =
  'btn-primary !min-h-10 gap-1 !px-3.5 whitespace-nowrap shadow-[0_1px_12px_rgb(252_224_177/0.16)] sm:!px-5';

const SAMPLE_QUIZ_QUESTIONS: LessonQuizQuestionMetaDTO[] = [
  {
    questionIndex: 0,
    assetId: 'q1',
    surfaceId: makeInlineSurfaceId('q1'),
    coversBeatId: 'beat_1',
    coversBeatIndex: 0,
    coversStepTitle: 'Step 1',
  },
  {
    questionIndex: 1,
    assetId: 'q2',
    surfaceId: makeInlineSurfaceId('q2'),
    coversBeatId: 'beat_2',
    coversBeatIndex: 1,
    coversStepTitle: 'Step 2',
  },
];

function makeGradedQuizSurface(assetId: string): PersistedSurfaceDTO {
  return {
    surfaceId: makeInlineSurfaceId(assetId),
    catalogId: 'ccaf-v1',
    placement: 'inline',
    widgetKind: 'concept_check',
    title: `Prompt for ${assetId}`,
    revision: 2,
    isActiveStageTab: false,
    displayOrder: 0,
    createSurfaceMessage: {
      version: 'v0.10',
      createSurface: {
        surfaceId: makeInlineSurfaceId(assetId),
        catalogId: 'ccaf-v1',
        components: [
          {
            id: 'root',
            component: 'ConceptCheckCard',
            prompt: `Prompt for ${assetId}`,
          },
        ],
      },
    },
    state: {
      grading: {
        submissionId: `sub_${assetId}`,
        isCorrect: true,
        rationale: 'Explanation text.',
      },
    },
  };
}

const GRADED_QUIZ_SURFACES = SAMPLE_QUIZ_QUESTIONS.map((q) =>
  makeGradedQuizSurface(q.assetId)
);

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractButtonByTestId(html: string, testId: string): string | null {
  const re = new RegExp(`<button\\b[^>]*data-testid="${testId}"[^>]*>[\\s\\S]*?<\\/button>`);
  const match = re.exec(html);
  return match ? match[0] : null;
}

function expectedActionFor(
  input: ResolveStepPrimaryButtonInput
): StepPrimaryButtonAction {
  const progressBusy = Boolean(input.progressBusy);
  const assessmentLocked = Boolean(input.assessmentLocked);
  const isLastStep = input.currentBeatIndex >= Math.max(1, input.totalBeats) - 1;

  // 1. In the Step of the current fix -> the button of the round (#165)
  if (input.lessonView === 'step' && input.fixStepAction) {
    return {
      kind: 'fix_round',
      label: input.fixStepAction.label,
      testId: 'step-next-fix-button',
      isLastFix: input.fixStepAction.isLastFix,
      disabled: progressBusy || Boolean(input.fixStepAction.busy) || assessmentLocked,
      showAssessmentLockHelper: false,
    };
  }

  // 2. On Step 4 (last Step) after a finished quiz -> "See your quiz result" (#152)
  if (isLastStep && input.hasFinishedQuiz) {
    return {
      kind: 'see_quiz_result',
      label: 'See your quiz result',
      testId: 'take-quiz-button',
      quizAction: 'see-result',
      disabled: progressBusy || assessmentLocked,
      showAssessmentLockHelper: assessmentLocked,
    };
  }

  // 3. "Next step" (Steps 1..N-1) or "Take the quiz" (last Step)
  if (!isLastStep) {
    return {
      kind: 'next_step',
      label: 'Next step',
      testId: 'step-next-button',
      disabled: progressBusy,
      showAssessmentLockHelper: false,
    };
  }

  return {
    kind: 'take_quiz',
    label: 'Take the quiz',
    testId: 'take-quiz-button',
    quizAction: 'take-quiz',
    disabled: progressBusy || assessmentLocked,
    showAssessmentLockHelper: assessmentLocked,
  };
}

describe('Issue #190 — Step bottom-right 3-entry button priority table', () => {
  describe('resolveStepPrimaryButtonAction exhaustive Cartesian matrix', () => {
    const fixVariants: Array<{
      name: string;
      value: ResolveStepPrimaryButtonInput['fixStepAction'];
    }> = [
      { name: 'no fix', value: null },
      {
        name: 'mid-round fix',
        value: { label: 'Next fix (1 of 3)', isLastFix: false, busy: false },
      },
      {
        name: 'last fix in round',
        value: { label: 'Finish round', isLastFix: true, busy: false },
      },
      {
        name: 'mid-round fix busy',
        value: { label: 'Next fix (2 of 3)', isLastFix: false, busy: true },
      },
    ];

    const stepPositions = [
      { name: 'Step 1 of 4', currentBeatIndex: 0, totalBeats: 4 },
      { name: 'Step 2 of 4', currentBeatIndex: 1, totalBeats: 4 },
      { name: 'Step 3 of 4', currentBeatIndex: 2, totalBeats: 4 },
      { name: 'Step 4 of 4 (last)', currentBeatIndex: 3, totalBeats: 4 },
      { name: 'Step 1 of 1 (single-step last)', currentBeatIndex: 0, totalBeats: 1 },
    ];

    const lessonViews: Array<ResolveStepPrimaryButtonInput['lessonView']> = [
      'step',
      'quiz',
      'complete',
    ];
    const finishedQuizFlags = [false, true];
    const lockedFlags = [false, true];
    const busyFlags = [false, true];

    const table: Array<{
      label: string;
      input: ResolveStepPrimaryButtonInput;
      expected: StepPrimaryButtonAction;
    }> = [];

    for (const fix of fixVariants) {
      for (const pos of stepPositions) {
        for (const lessonView of lessonViews) {
          for (const hasFinishedQuiz of finishedQuizFlags) {
            for (const assessmentLocked of lockedFlags) {
              for (const progressBusy of busyFlags) {
                const input: ResolveStepPrimaryButtonInput = {
                  lessonView,
                  currentBeatIndex: pos.currentBeatIndex,
                  totalBeats: pos.totalBeats,
                  fixStepAction: fix.value,
                  hasFinishedQuiz,
                  assessmentLocked,
                  progressBusy,
                };
                table.push({
                  label: `${lessonView} | ${pos.name} | ${fix.name} | quizFinished=${hasFinishedQuiz} | locked=${assessmentLocked} | busy=${progressBusy}`,
                  input,
                  expected: expectedActionFor(input),
                });
              }
            }
          }
        }
      }
    }

    it(`evaluates all ${table.length} combinations strictly in 1 -> 2 -> 3 order`, () => {
      expect(table.length).toBe(4 * 5 * 3 * 2 * 2 * 2);
      for (const row of table) {
        expect(resolveStepPrimaryButtonAction(row.input), row.label).toEqual(row.expected);
      }
    });

    it('explicitly enforces precedence across all 8 boolean combinations of the 3 entries on Step 4 and Step 2', () => {
      const fix: NonNullable<ResolveStepPrimaryButtonInput['fixStepAction']> = {
        label: 'Next fix',
        isLastFix: false,
        busy: false,
      };

      const explicitCases: Array<{
        desc: string;
        input: ResolveStepPrimaryButtonInput;
        expectedKind: StepPrimaryButtonAction['kind'];
        expectedLabel: string;
      }> = [
        // Step 4 (last step): entry 1 > entry 2 > entry 3 ("Take the quiz")
        {
          desc: 'Step 4: [1=on, 2=on, 3=on] -> 1 wins (fix round beats See your quiz result & Take the quiz)',
          input: {
            lessonView: 'step',
            currentBeatIndex: 3,
            totalBeats: 4,
            fixStepAction: fix,
            hasFinishedQuiz: true,
          },
          expectedKind: 'fix_round',
          expectedLabel: 'Next fix',
        },
        {
          desc: 'Step 4: [1=on, 2=off, 3=on] -> 1 wins (fix round beats Take the quiz)',
          input: {
            lessonView: 'step',
            currentBeatIndex: 3,
            totalBeats: 4,
            fixStepAction: fix,
            hasFinishedQuiz: false,
          },
          expectedKind: 'fix_round',
          expectedLabel: 'Next fix',
        },
        {
          desc: 'Step 4: [1=off, 2=on, 3=on] -> 2 wins (See your quiz result beats Take the quiz)',
          input: {
            lessonView: 'step',
            currentBeatIndex: 3,
            totalBeats: 4,
            fixStepAction: null,
            hasFinishedQuiz: true,
          },
          expectedKind: 'see_quiz_result',
          expectedLabel: 'See your quiz result',
        },
        {
          desc: 'Step 4: [1=off, 2=off, 3=on] -> 3 wins (Take the quiz)',
          input: {
            lessonView: 'step',
            currentBeatIndex: 3,
            totalBeats: 4,
            fixStepAction: null,
            hasFinishedQuiz: false,
          },
          expectedKind: 'take_quiz',
          expectedLabel: 'Take the quiz',
        },
        // Step 2 (non-last step): entry 1 > entry 3 ("Next step"); entry 2 applies ONLY on last Step!
        {
          desc: 'Step 2: [1=on, 2=quizFinished, 3=on] -> 1 wins (fix round beats Next step)',
          input: {
            lessonView: 'step',
            currentBeatIndex: 1,
            totalBeats: 4,
            fixStepAction: fix,
            hasFinishedQuiz: true,
          },
          expectedKind: 'fix_round',
          expectedLabel: 'Next fix',
        },
        {
          desc: 'Step 2: [1=on, 2=off, 3=on] -> 1 wins (fix round beats Next step)',
          input: {
            lessonView: 'step',
            currentBeatIndex: 1,
            totalBeats: 4,
            fixStepAction: fix,
            hasFinishedQuiz: false,
          },
          expectedKind: 'fix_round',
          expectedLabel: 'Next fix',
        },
        {
          desc: 'Step 2: [1=off, 2=quizFinished, 3=on] -> 3 wins (Next step — See your quiz result is Step 4 only)',
          input: {
            lessonView: 'step',
            currentBeatIndex: 1,
            totalBeats: 4,
            fixStepAction: null,
            hasFinishedQuiz: true,
          },
          expectedKind: 'next_step',
          expectedLabel: 'Next step',
        },
        {
          desc: 'Step 2: [1=off, 2=off, 3=on] -> 3 wins (Next step)',
          input: {
            lessonView: 'step',
            currentBeatIndex: 1,
            totalBeats: 4,
            fixStepAction: null,
            hasFinishedQuiz: false,
          },
          expectedKind: 'next_step',
          expectedLabel: 'Next step',
        },
      ];

      for (const tc of explicitCases) {
        const res = resolveStepPrimaryButtonAction(tc.input);
        expect(res.kind, tc.desc).toBe(tc.expectedKind);
        expect(res.label, tc.desc).toBe(tc.expectedLabel);
      }
    });
  });

  describe('LessonPersistentBottomBar rendered DOM invariants across every combination', () => {
    const fixModes: Array<{ name: string; action: LessonFixStepAction | null }> = [
      { name: 'none', action: null },
      {
        name: 'mid_fix',
        action: {
          label: 'Next fix',
          isLastFix: false,
          busy: false,
          onAdvance: vi.fn(),
        },
      },
      {
        name: 'last_fix',
        action: {
          label: 'Finish round',
          isLastFix: true,
          busy: false,
          onAdvance: vi.fn(),
        },
      },
    ];

    const quizModes = [
      {
        name: 'quiz_not_taken',
        lessonCompleted: false,
        quizRetakeInProgress: false,
        surfaces: [] as PersistedSurfaceDTO[],
        expectedHasFinishedQuiz: false,
      },
      {
        name: 'quiz_finished_and_graded',
        lessonCompleted: true,
        quizRetakeInProgress: false,
        surfaces: GRADED_QUIZ_SURFACES,
        expectedHasFinishedQuiz: true,
      },
      {
        name: 'quiz_retake_in_progress',
        lessonCompleted: true,
        quizRetakeInProgress: true,
        surfaces: GRADED_QUIZ_SURFACES,
        expectedHasFinishedQuiz: false,
      },
      {
        name: 'completed_without_graded_quiz_surfaces',
        lessonCompleted: true,
        quizRetakeInProgress: false,
        surfaces: [] as PersistedSurfaceDTO[],
        expectedHasFinishedQuiz: false,
      },
    ];

    const steps = [0, 1, 2, 3];
    const lockModes = [false, true];

    it('renders strictly ONE bottom-right primary button in today’s exact style and size across all 96 DOM combinations', () => {
      let testedCount = 0;

      for (const fixMode of fixModes) {
        for (const beatIndex of steps) {
          for (const quizMode of quizModes) {
            for (const assessmentLocked of lockModes) {
              testedCount += 1;
              const desc = `step=${beatIndex + 1}/4 fix=${fixMode.name} quiz=${quizMode.name} locked=${assessmentLocked}`;

              const html = renderToStaticMarkup(
                React.createElement(LessonPersistentBottomBar, {
                  lessonView: 'step',
                  quizQuestions: SAMPLE_QUIZ_QUESTIONS,
                  quizQuestionIndex: 0,
                  surfaces: quizMode.surfaces,
                  currentBeatIndex: beatIndex,
                  totalBeats: 4,
                  progressBusy: false,
                  progressError: null,
                  lessonCompleted: quizMode.lessonCompleted,
                  quizRetakeInProgress: quizMode.quizRetakeInProgress,
                  assessmentLocked,
                  fixStepAction: fixMode.action,
                  onOpenTutorSheet: () => {},
                  onGoToStep: () => {},
                  onAdvanceStep: () => {},
                  onStartQuiz: () => {},
                  onSelectQuizQuestion: () => {},
                  onCompleteLesson: () => {},
                })
              );

              const expected = resolveStepPrimaryButtonAction({
                lessonView: 'step',
                currentBeatIndex: beatIndex,
                totalBeats: 4,
                fixStepAction: fixMode.action,
                hasFinishedQuiz: quizMode.expectedHasFinishedQuiz,
                progressBusy: false,
                assessmentLocked,
              });

              // Strictly ONE primary button (.btn-primary) in the bottom bar — never 0, never 2!
              const primaryMatches = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
              expect(primaryMatches, desc).toHaveLength(1);
              expect(primaryMatches[0], desc).toBe(`class="${EXPECTED_PRIMARY_BUTTON_CLASS}"`);

              // Strictly ONE button across all three candidate primary testids combined!
              const candidateTestIds = [
                'step-next-fix-button',
                'step-next-button',
                'take-quiz-button',
              ];
              const presentButtons = candidateTestIds
                .map((id) => ({ id, markup: extractButtonByTestId(html, id) }))
                .filter((entry): entry is { id: string; markup: string } => entry.markup !== null);

              expect(presentButtons, desc).toHaveLength(1);
              expect(presentButtons[0].id, desc).toBe(expected.testId);
              expect(stripHtml(presentButtons[0].markup), desc).toBe(expected.label);

              // Verify attributes match the winning entry
              if (expected.kind === 'fix_round') {
                expect(presentButtons[0].markup, desc).toContain(
                  `data-fix-last="${expected.isLastFix ? 'true' : 'false'}"`
                );
                expect(presentButtons[0].markup, desc).not.toContain('data-quiz-action=');
              } else if (
                expected.kind === 'see_quiz_result' ||
                expected.kind === 'take_quiz'
              ) {
                expect(presentButtons[0].markup, desc).toContain(
                  `data-quiz-action="${expected.quizAction}"`
                );
                expect(presentButtons[0].markup, desc).not.toContain('data-fix-last=');
              } else {
                expect(presentButtons[0].markup, desc).not.toContain('data-fix-last=');
                expect(presentButtons[0].markup, desc).not.toContain('data-quiz-action=');
              }

              // Verify disabled state and assessment-lock helper visibility
              if (expected.disabled) {
                expect(presentButtons[0].markup, desc).toContain('disabled=""');
              } else {
                expect(presentButtons[0].markup, desc).not.toContain('disabled=""');
              }

              if (expected.showAssessmentLockHelper) {
                expect(html, desc).toContain('data-testid="take-quiz-lock-helper"');
              } else {
                expect(html, desc).not.toContain('data-testid="take-quiz-lock-helper"');
              }
            }
          }
        }
      }

      expect(testedCount).toBe(96);
    });
  });
});
