import fs from 'node:fs';
import path from 'node:path';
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
  LessonPersistentBottomBar,
  type LessonFixStepAction,
} from '@/components/lesson/ProductionLessonWorkspace';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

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
        components: [{ id: 'root', component: 'ConceptCheckCard', prompt: `Prompt for ${assetId}` }],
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

function renderBottomBar(
  overrides: Partial<React.ComponentProps<typeof LessonPersistentBottomBar>>
): string {
  return renderToStaticMarkup(
    React.createElement(LessonPersistentBottomBar, {
      lessonView: 'step',
      quizQuestions: SAMPLE_QUIZ_QUESTIONS,
      quizQuestionIndex: 0,
      surfaces: [],
      currentBeatIndex: 0,
      totalBeats: 4,
      progressBusy: false,
      progressError: null,
      onOpenTutorSheet: () => {},
      onGoToStep: () => {},
      onAdvanceStep: () => {},
      onStartQuiz: () => {},
      onSelectQuizQuestion: () => {},
      onCompleteLesson: () => {},
      ...overrides,
    })
  );
}

describe('Issue #165 Slice 4 — LessonPersistentBottomBar Fix Round navigation', () => {
  it('renders step-next-fix-button ("Next fix: 2 of 8") and hides step-next-button on a non-last beat', () => {
    const fixStepAction: LessonFixStepAction = {
      label: 'Next fix: 2 of 8',
      isLastFix: false,
      busy: false,
      onAdvance: () => {},
    };
    const html = renderBottomBar({
      currentBeatIndex: 1,
      totalBeats: 4,
      fixStepAction,
    });
    const text = stripHtml(html);

    expect(html).toContain('data-testid="step-next-fix-button"');
    expect(html).toContain('data-fix-last="false"');
    expect(text).toContain('Next fix: 2 of 8');
    expect(html).not.toContain('data-testid="step-next-button"');
    expect(html).not.toContain('data-testid="take-quiz-button"');
    expect(html).toContain('data-testid="step-back-button"');
    const nextFixButton = html.match(/<button[^>]+data-testid="step-next-fix-button"[^>]*>/)?.[0];
    expect(nextFixButton).toMatch(/class="[^"]*\bbtn-primary\b/);
  });

  it('renders step-next-fix-button ("Back to your results") and hides take-quiz-button and lock helper on the last beat', () => {
    const fixStepAction: LessonFixStepAction = {
      label: 'Back to your results',
      isLastFix: true,
      busy: false,
      onAdvance: () => {},
    };
    const html = renderBottomBar({
      currentBeatIndex: 3,
      totalBeats: 4,
      assessmentLocked: true,
      fixStepAction,
    });
    const text = stripHtml(html);

    expect(html).toContain('data-testid="step-next-fix-button"');
    expect(html).toContain('data-fix-last="true"');
    expect(text).toContain('Back to your results');
    expect(html).not.toContain('data-testid="take-quiz-button"');
    expect(html).not.toContain('data-testid="take-quiz-lock-helper"');
    expect(html).toMatch(/data-testid="step-next-fix-button"[^>]*disabled=""|disabled=""[^>]*data-testid="step-next-fix-button"/);
  });

  it('disables step-next-fix-button when busy is true', () => {
    const html = renderBottomBar({
      currentBeatIndex: 0,
      totalBeats: 4,
      fixStepAction: {
        label: 'Next fix: 2 of 8',
        isLastFix: false,
        busy: true,
        onAdvance: () => {},
      },
    });
    expect(html).toContain('data-testid="step-next-fix-button"');
    expect(html).toMatch(/data-testid="step-next-fix-button"[^>]*disabled=""|disabled=""[^>]*data-testid="step-next-fix-button"/);
  });

  it('renders normal step-next-button ("Next step") when fixStepAction is null on a non-last beat', () => {
    const html = renderBottomBar({
      currentBeatIndex: 0,
      totalBeats: 4,
      fixStepAction: null,
    });
    const text = stripHtml(html);

    expect(html).toContain('data-testid="step-next-button"');
    expect(text).toContain('Next step');
    expect(html).not.toContain('data-testid="step-next-fix-button"');
  });

  it('renders normal take-quiz-button ("Take the quiz" and "See your quiz result") when fixStepAction is null on the last beat', () => {
    const takeQuizHtml = renderBottomBar({
      currentBeatIndex: 3,
      totalBeats: 4,
      fixStepAction: null,
    });
    expect(takeQuizHtml).toContain('data-testid="take-quiz-button"');
    expect(stripHtml(takeQuizHtml)).toContain('Take the quiz');
    expect(takeQuizHtml).not.toContain('data-testid="step-next-fix-button"');

    const seeResultHtml = renderBottomBar({
      currentBeatIndex: 3,
      totalBeats: 4,
      lessonCompleted: true,
      quizRetakeInProgress: false,
      surfaces: SAMPLE_QUIZ_QUESTIONS.map((q) => makeGradedQuizSurface(q.assetId)),
      fixStepAction: null,
    });
    expect(seeResultHtml).toContain('data-testid="take-quiz-button"');
    expect(stripHtml(seeResultHtml)).toContain('See your quiz result');
    expect(seeResultHtml).not.toContain('data-testid="step-next-fix-button"');
  });

  it('does NOT render step-next-fix-button in quiz or complete views even when fixStepAction is passed', () => {
    const fixStepAction: LessonFixStepAction = {
      label: 'Next fix: 2 of 8',
      isLastFix: false,
      busy: false,
      onAdvance: () => {},
    };

    const quizHtml = renderBottomBar({
      lessonView: 'quiz',
      fixStepAction,
    });
    expect(quizHtml).not.toContain('data-testid="step-next-fix-button"');

    const quizEmptyHtml = renderBottomBar({
      lessonView: 'quiz',
      quizQuestions: [],
      fixStepAction,
    });
    expect(quizEmptyHtml).not.toContain('data-testid="step-next-fix-button"');

    const completeHtml = renderBottomBar({
      lessonView: 'complete',
      fixStepAction,
    });
    expect(completeHtml).not.toContain('data-testid="step-next-fix-button"');
  });

  it('keeps ProductionLessonWorkspace client-bundle safe (no server-only/pg/fix-rounds imports)', () => {
    const source = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/lesson/ProductionLessonWorkspace.tsx'),
      'utf8'
    );
    expect(source).toMatch(/^['"]use client['"];/m);
    expect(source).not.toMatch(/from\s+['"]@\/lib\/assessments\/fix-rounds['"]/);
    expect(source).not.toMatch(/from\s+['"]pg['"]/);
    expect(source).not.toMatch(/from\s+['"]@\/lib\/db\//);
    expect(source).not.toMatch(/from\s+['"]server-only['"]/);
    expect(source).not.toMatch(/from\s+['"]node:/);
  });
});
