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
  DynamicA2uiSurface: ({
    surface,
  }: {
    surface: { surfaceId: string; title: string; state?: { prompt?: string } };
  }) =>
    React.createElement(
      'div',
      { 'data-mock-surface': surface.surfaceId },
      surface.state?.prompt ?? surface.title
    ),
}));

import {
  LessonEndScreen,
  LessonQuizNavButtons,
  LessonQuizPanel,
} from '@/components/lesson/LessonQuizPanel';
import type {
  ConceptCheckGradingResult,
  LessonQuizQuestionMetaDTO,
  PersistedSurfaceDTO,
} from '@/lib/contracts';
import type { RecallQuestionMetaDTO } from '@/lib/recall/types';

function makeSurface(
  surfaceId: string,
  title: string,
  prompt: string,
  grading?: ConceptCheckGradingResult
): PersistedSurfaceDTO {
  return {
    surfaceId,
    placement: 'inline',
    widgetKind: 'concept_check',
    catalogId: 'ccaf.v1',
    title,
    revision: grading ? 2 : 1,
    isActiveStageTab: false,
    displayOrder: 0,
    assetId: null,
    state: {
      prompt,
      options: [
        { id: 'a', label: 'Option A' },
        { id: 'b', label: 'Option B' },
      ],
      ...(grading ? { grading } : {}),
    },
    createSurfaceMessage: {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: 'ccaf.v1',
        components: [{ id: 'root', component: 'ConceptCheck', prompt }],
        dataModel: {},
      },
    },
  };
}

function makeGrading(submissionId: string, isCorrect: boolean, rationale = 'Explanation'): ConceptCheckGradingResult {
  return {
    submissionId,
    selectedOptionId: isCorrect ? 'a' : 'b',
    isCorrect,
    correctOptionId: 'a',
    correctOptionIds: ['a'],
    rationale,
    perOptionRationales: {},
    citationIndices: [],
    attemptNumber: 1,
    scoredAt: '2026-06-16T14:00:00.000Z',
  };
}

const UNANSWERED_QUIZ_META: LessonQuizQuestionMetaDTO[] = [
  {
    questionIndex: 0,
    assetId: 'inline_rq_1_abc',
    surfaceId: 'inline_rq_1_abc',
    coversBeatId: '',
    coversBeatIndex: 0,
    coversStepTitle: '',
  },
  {
    questionIndex: 1,
    assetId: 'inline_rq_2_def',
    surfaceId: 'inline_rq_2_def',
    coversBeatId: '',
    coversBeatIndex: 0,
    coversStepTitle: '',
  },
];

describe('Recall mode in LessonQuizPanel, LessonQuizNavButtons, and LessonEndScreen (#184)', () => {
  it('offers Finish recall once all questions have answers', () => {
    const html = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        mode: 'recall',
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 1,
        surfaces: [
          makeSurface('inline_rq_1_abc', 'Question 1', 'First prompt', makeGrading('s1', true)),
          makeSurface('inline_rq_2_def', 'Question 2', 'Second prompt', makeGrading('s2', true)),
        ],
        totalBeats: 0,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );

    expect(html).toContain('Finish recall');
  });

  it('renders Q1 bottom-left as "Back to course" link and Q2 as "Previous question" in recall mode', () => {
    const surfaces = [
      makeSurface('inline_rq_1_abc', 'Question 1', 'First prompt'),
      makeSurface('inline_rq_2_def', 'Question 2', 'Second prompt'),
    ];

    const q1Html = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        mode: 'recall',
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 0,
        surfaces,
        totalBeats: 0,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );
    expect(q1Html).toContain('Back to course');
    expect(q1Html).toContain('href="/course"');
    expect(q1Html).not.toContain('Back to Step');

    const q2Html = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        mode: 'recall',
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 1,
        surfaces,
        totalBeats: 0,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );
    expect(q2Html).toContain('Previous question');
    expect(q2Html).not.toContain('Back to course');
  });

  it('keeps pre-answer recall screen free of origin names, hides box on right answer, and shows refresher box on wrong answer', () => {
    const recallMetaUnanswered = new Map<number, RecallQuestionMetaDTO>([
      [
        0,
        {
          questionIndex: 0,
          surfaceId: 'inline_rq_1_abc',
          answered: false,
          isCorrect: null,
          lessonId: null,
          beatId: null,
          beatIndex: null,
          lessonTitle: null,
          stepTitle: null,
          stepHref: null,
        },
      ],
    ]);

    const unansweredHtml = renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMetaUnanswered,
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 0,
        surfaces: [makeSurface('inline_rq_1_abc', 'Question 1', 'Neutral prompt')],
        retakeEpoch: 0,
        busy: false,
        widgetErrors: [],
        faultedSurfaceIds: {},
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(unansweredHtml).toContain('Neutral prompt');
    expect(unansweredHtml).not.toContain('Need a quick refresher');
    expect(unansweredHtml).not.toContain('How agents loop');
    expect(unansweredHtml).not.toContain('Open the step');

    const recallMetaAnswered = new Map<number, RecallQuestionMetaDTO>([
      [
        0,
        {
          questionIndex: 0,
          surfaceId: 'inline_rq_1_abc',
          answered: true,
          isCorrect: true,
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_1_route_flow',
          beatIndex: 0,
          lessonTitle: 'How agents loop',
          stepTitle: 'Route flow',
          stepHref: '/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow&from=questions',
        },
      ],
    ]);

    const rightHtml = renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMetaAnswered,
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 0,
        surfaces: [makeSurface('inline_rq_1_abc', 'Question 1', 'Neutral prompt', makeGrading('s1', true))],
        retakeEpoch: 0,
        busy: false,
        widgetErrors: [],
        faultedSurfaceIds: {},
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(rightHtml).not.toContain('quiz-missed-step-callout');
    expect(rightHtml).not.toContain('Need a quick refresher');

    const wrongMeta = new Map<number, RecallQuestionMetaDTO>([
      [
        0,
        {
          ...recallMetaAnswered.get(0)!,
          isCorrect: false,
        },
      ],
    ]);
    const wrongHtml = renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        mode: 'recall',
        recallMetaByQuestionIndex: wrongMeta,
        quizQuestions: UNANSWERED_QUIZ_META,
        questionIndex: 0,
        surfaces: [makeSurface('inline_rq_1_abc', 'Question 1', 'Neutral prompt', makeGrading('s2', false))],
        retakeEpoch: 0,
        busy: false,
        widgetErrors: [],
        faultedSurfaceIds: {},
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );
    expect(wrongHtml).toContain('Need a quick refresher? This question is from How agents loop.');
    expect(wrongHtml).toContain('Open the step');
    expect(wrongHtml).toContain(
      'href="/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow&amp;from=questions"'
    );
  });

  it('renders recall End screen with exact copy for 0, 1, and 2 missed questions and no retake or uncovered-steps copy', () => {
    const recallMeta = new Map<number, RecallQuestionMetaDTO>([
      [
        0,
        {
          questionIndex: 0,
          surfaceId: 'inline_rq_1_abc',
          answered: true,
          isCorrect: false,
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_1_route_flow',
          beatIndex: 0,
          lessonTitle: 'How agents loop',
          stepTitle: 'Route flow',
          stepHref: '/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow&from=questions',
        },
      ],
      [
        1,
        {
          questionIndex: 1,
          surfaceId: 'inline_rq_2_def',
          answered: true,
          isCorrect: false,
          lessonId: 'topic-2-1-lesson-1',
          beatId: 'beat_1_tool_boundary',
          beatIndex: 0,
          lessonTitle: 'Tool boundaries',
          stepTitle: 'Boundaries',
          stepHref: '/lessons/topic-2-1-lesson-1?beat=beat_1_tool_boundary&from=questions',
        },
      ],
    ]);

    // 0 missed
    const html0 = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMeta,
        quizQuestions: UNANSWERED_QUIZ_META,
        surfaces: [
          makeSurface('inline_rq_1_abc', 'Question 1', 'P1', makeGrading('s1', true)),
          makeSurface('inline_rq_2_def', 'Question 2', 'P2', makeGrading('s2', true)),
        ],
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(html0).toContain('Done for today');
    expect(html0).toContain('You got 2 out of 2');
    expect(html0).toContain('Nice work.');
    expect(html0).toContain('Back to course');
    expect(html0).not.toContain('Take the quiz again');
    expect(html0).not.toContain('lesson-end-uncovered-steps');

    // 1 missed
    const html1 = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMeta,
        quizQuestions: UNANSWERED_QUIZ_META,
        surfaces: [
          makeSurface('inline_rq_1_abc', 'Question 1', 'P1', makeGrading('s1', false)),
          makeSurface('inline_rq_2_def', 'Question 2', 'P2', makeGrading('s2', true)),
        ],
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(html1).toContain('You got 1 out of 2');
    expect(html1).toContain('The one you missed comes back tomorrow.');
    expect(html1).toContain('Open the step');
    expect(html1).not.toContain('Take the quiz again');
    expect(html1).not.toContain('lesson-end-uncovered-steps');

    // 2 missed
    const html2 = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        mode: 'recall',
        recallMetaByQuestionIndex: recallMeta,
        quizQuestions: UNANSWERED_QUIZ_META,
        surfaces: [
          makeSurface('inline_rq_1_abc', 'Question 1', 'P1', makeGrading('s1', false)),
          makeSurface('inline_rq_2_def', 'Question 2', 'P2', makeGrading('s2', false)),
        ],
        totalBeats: 4,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(html2).toContain('You got 0 out of 2');
    expect(html2).toContain('The 2 you missed come back tomorrow.');
  });

  it('keeps default Lesson mode completely unchanged', () => {
    const lessonMeta: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'asset_q1',
        surfaceId: 'surf_q1',
        coversBeatId: 'beat_1',
        coversBeatIndex: 0,
        coversStepTitle: 'Intro Step',
      },
    ];
    const navHtml = renderToStaticMarkup(
      React.createElement(LessonQuizNavButtons, {
        quizQuestions: lessonMeta,
        questionIndex: 0,
        surfaces: [makeSurface('surf_q1', 'Q1', 'Prompt 1')],
        totalBeats: 3,
        busy: false,
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onFinishQuiz: () => {},
      })
    );
    expect(navHtml).toContain('Back to Step 3');

    const endHtml = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: lessonMeta,
        surfaces: [makeSurface('surf_q1', 'Q1', 'Prompt 1', makeGrading('s1', false))],
        totalBeats: 3,
        nextStep: null,
        busy: false,
        onGoToStep: () => {},
        onRetakeQuiz: () => {},
      })
    );
    expect(endHtml).toContain('Lesson complete');
    expect(endHtml).toContain('Take the quiz again');
    expect(endHtml).toContain('Review Step 1:');
    expect(endHtml).toContain('lesson-end-uncovered-steps');
  });
});
