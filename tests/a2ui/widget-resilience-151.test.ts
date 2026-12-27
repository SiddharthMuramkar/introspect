import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ConceptCheckView } from '@/components/a2ui/widgets/ConceptCheck';
import { ConfigInspectorView } from '@/components/a2ui/widgets/ConfigInspector';
import { ScenarioWalkthroughView } from '@/components/a2ui/widgets/ScenarioWalkthrough';
import { SimulationLabView } from '@/components/a2ui/widgets/SimulationLab';
import { SignedOutInlineMessage, WidgetError } from '@/components/a2ui/widgets/shared';
import { LessonQuizPanel } from '@/components/lesson/LessonQuizPanel';
import { LessonPersistentBottomBar } from '@/components/lesson/ProductionLessonWorkspace';
import {
  applyRpcResultToSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileScenarioWalkthroughSurface,
  compileSimulationLabSurface,
} from '@/lib/a2ui/server-compiler';
import { LESSON_NO_ANSWER_MESSAGE } from '@/lib/a2ui/step-resilience';

function renderWidgetWithCallbacks(
  surfaceId: string,
  createSurfaceMessage: Record<string, unknown>,
  View: React.ComponentType<{ context: ComponentContext }>,
  overrides: Partial<React.ContextType<typeof WidgetCallbacksContext>> = {}
): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(surfaceId)!;
    const ctx = new ComponentContext(model, 'root');
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
            ...overrides,
          },
        },
        React.createElement(View, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

describe('WidgetError, SignedOutInlineMessage, and bottom bar errors (#151)', () => {
  it('WidgetError omits Details disclosure completely and never leaks raw detail strings', () => {
    const html = renderToStaticMarkup(
      React.createElement(WidgetError, null, LESSON_NO_ANSWER_MESSAGE)
    );
    expect(html).toContain(LESSON_NO_ANSWER_MESSAGE);
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Details');
    expect(html).not.toContain('Failed to fetch');
  });

  it('WidgetError renders cream underlined Sign in link when signedOut is true', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
            signInHref: '/sign-in?returnTo=%2Flessons%2Ftopic-1-1-lesson-1%3Fstep%3D3',
          },
        },
        React.createElement(WidgetError, { signedOut: true }, '')
      )
    );
    expect(html).toContain('You&#x27;re signed out.');
    expect(html).toContain('Sign in');
    expect(html).toContain('to go on.');
    expect(html).toContain('href="/sign-in?returnTo=%2Flessons%2Ftopic-1-1-lesson-1%3Fstep%3D3"');
    expect(html).toContain('text-accent');
    expect(html).toContain('underline');
    expect(html).not.toContain('Details');
  });

  it('SignedOutInlineMessage renders inline at inherited text size', () => {
    const html = renderToStaticMarkup(
      React.createElement(SignedOutInlineMessage, {
        signInHref: '/sign-in?returnTo=%2Flessons%2Fl1%3Fview%3Dquiz%26question%3D2',
      })
    );
    expect(html).toContain('You&#x27;re signed out.');
    expect(html).toContain('href="/sign-in?returnTo=%2Flessons%2Fl1%3Fview%3Dquiz%26question%3D2"');
    expect(html).toContain('text-accent');
    expect(html).toContain('underline');
  });

  it('LessonPersistentBottomBar renders signed-out error with cream underlined Sign in link above buttons', () => {
    const html = renderToStaticMarkup(
      React.createElement(LessonPersistentBottomBar, {
        lessonView: 'step',
        quizQuestions: [],
        quizQuestionIndex: 0,
        surfaces: [],
        currentBeatIndex: 1,
        totalBeats: 4,
        progressBusy: false,
        progressError: null,
        progressSignedOut: true,
        signInHref: '/sign-in?returnTo=%2Flessons%2Fl1%3Fstep%3D2',
        onOpenTutorSheet: () => {},
        onGoToStep: () => {},
        onAdvanceStep: () => {},
        onStartQuiz: () => {},
        onSelectQuizQuestion: () => {},
        onCompleteLesson: () => {},
      })
    );
    expect(html).toContain('data-testid="step-navigation-error"');
    expect(html).toContain('You&#x27;re signed out.');
    expect(html).toContain('Sign in');
    expect(html).toContain('to go on.');
    expect(html).toContain('href="/sign-in?returnTo=%2Flessons%2Fl1%3Fstep%3D2"');
  });
});

describe('Keyboard focus attributes & Ask-Tutor button focus preservation (#151)', () => {
  it('makes quiz progress indicator focusable without outline for Next question focus', () => {
    const html = renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        quizQuestions: [
          {
            questionIndex: 0,
            assetId: 'q1',
            surfaceId: 'inline_q1',
            coversBeatId: 'b1',
            coversBeatIndex: 0,
            coversStepTitle: 'Step 1',
          },
          {
            questionIndex: 1,
            assetId: 'q2',
            surfaceId: 'inline_q2',
            coversBeatId: 'b2',
            coversBeatIndex: 1,
            coversStepTitle: 'Step 2',
          },
        ],
        questionIndex: 1,
        surfaces: [],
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
    expect(html).toMatch(
      /<p[^>]*tabindex="-1"[^>]*data-testid="quiz-progress-indicator"[^>]*outline-none/
    );
  });

  it('makes ScenarioWalkthrough outcome focusable without outline and keeps Ask Tutor buttons focusable while streaming', () => {
    const compiled = compileScenarioWalkthroughSurface({
      surfaceId: 'stage_sw',
      title: 'Walkthrough',
      stages: [
        {
          stageId: 's1',
          title: 'Decision 1',
          prompt: 'Pick one',
          choices: [
            { choiceId: 'c1', label: 'A', consequence: 'Good', nextStageId: 's2', riskLevel: 'low' },
            { choiceId: 'c2', label: 'B', consequence: 'Bad', nextStageId: 's2', riskLevel: 'high' },
          ],
        },
        {
          stageId: 's2',
          title: 'Decision 2',
          prompt: 'Pick next',
          choices: [
            { choiceId: 'c3', label: 'C', consequence: 'Done', nextStageId: null, riskLevel: 'low' },
            { choiceId: 'c4', label: 'D', consequence: 'Alt', nextStageId: null, riskLevel: 'medium' },
          ],
        },
      ],
    });
    const afterCommit = applyRpcResultToSurface(
      compiled.createSurfaceMessage,
      'scenario_walkthrough',
      {
        currentStageId: 's2',
        currentStage: null,
        completed: true,
        history: [
          {
            stageId: 's1',
            stageTitle: 'Decision 1',
            choiceId: 'c1',
            choiceLabel: 'A',
            consequence: 'Good',
            riskLevel: 'low',
          },
        ],
      }
    );

    const html = renderWidgetWithCallbacks('stage_sw', afterCommit, ScenarioWalkthroughView, {
      isTutorStreaming: true,
    });
    expect(html).toMatch(/<section[^>]*tabindex="-1"[^>]*data-testid="scenario-latest-outcome"[^>]*outline-none/);
    expect(html).toMatch(/aria-disabled="true"[^>]*data-testid="scenario-discuss-tradeoffs"/);
    expect(html).not.toMatch(/disabled=""[^>]*data-testid="scenario-discuss-tradeoffs"/);
  });

  it('keeps Discuss with tutor, Review with tutor, and Ask Tutor about this file focusable via aria-disabled while streaming', () => {
    const cc = compileConceptCheckSurface({
      surfaceId: 'inline_cc',
      checkId: 'cc1',
      prompt: 'Which one?',
      examDomain: '1.1',
      taskStatement: '1.1',
      options: [
        { id: 'a', label: 'Option A' },
        { id: 'b', label: 'Option B' },
      ],
      correctOptionIds: ['a'],
      rationale: 'Because A.',
      citationIndices: [],
    });
    const gradedCc = applyRpcResultToSurface(cc.createSurfaceMessage, 'concept_check', {
      submissionId: 'sub1',
      checkKind: 'single_choice',
      selectedOptionId: 'a',
      selectedOptionIds: ['a'],
      isCorrect: true,
      correctOptionId: 'a',
      correctOptionIds: ['a'],
      rationale: 'Because A.',
      citationIndices: [],
      excludedFromMastery: true,
      scoredAt: '2026-12-27T00:00:00Z',
    });
    const ccHtml = renderWidgetWithCallbacks('inline_cc', gradedCc, ConceptCheckView, {
      isTutorStreaming: true,
    });
    expect(ccHtml).toContain('aria-disabled="true"');
    expect(ccHtml).not.toMatch(/disabled=""[^>]*>Discuss with tutor/);

    const sim = compileSimulationLabSurface({
      surfaceId: 'stage_sim',
      archetype: 'agentic_loop',
      title: 'Loop',
    });
    const simHtml = renderWidgetWithCallbacks('stage_sim', sim.createSurfaceMessage, SimulationLabView, {
      isTutorStreaming: true,
    });
    expect(simHtml).toMatch(/aria-disabled="true"[^>]*data-testid="sim-review-with-tutor"/);

    const cfg = compileConfigInspectorSurface({
      surfaceId: 'stage_cfg',
      title: 'Config',
      tabs: [
        {
          id: 't1',
          label: 'settings.json',
          path: '.claude/settings.json',
          format: 'settings_json',
          content: '{}',
        },
      ],
    });
    const cfgHtml = renderWidgetWithCallbacks('stage_cfg', cfg.createSurfaceMessage, ConfigInspectorView, {
      isTutorStreaming: true,
    });
    expect(cfgHtml).toMatch(/aria-disabled="true"[^>]*data-testid="config-inspector-ask-tutor"/);
  });
});
