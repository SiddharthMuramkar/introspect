import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TeachingBeatDTO } from '@/lib/contracts';
import {
  LessonStepMenu,
  formatStepMenuLabel,
  type LessonStepMenuProps,
} from '@/components/lesson/LessonStepMenu';

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
}

function extractTriggerButtonHtml(html: string): string {
  const match = html.match(/<button\b[^>]*data-testid="step-indicator"[^>]*>[\s\S]*?<\/button>/);
  if (!match) {
    throw new Error(`Expected data-testid="step-indicator" button in markup:\n${html}`);
  }
  return match[0];
}

function makeSampleBeats(): TeachingBeatDTO[] {
  return [
    {
      beatIndex: 0,
      beatId: 'beat_1_loop',
      title: 'Loop Structure',
      targetConcept: 'Model-driven loop.',
      examTraps: [],
      checkGoal: 'Trace the loop.',
      assetIds: ['asset_step_1'],
      learner: {
        title: 'An agent is a loop',
        explain: 'Inspect `stop_reason`.',
        tryIt: 'Trace step 1.',
        opener: 'Opener 1',
        starters: ['Q1'],
      },
    },
    {
      beatIndex: 1,
      beatId: 'beat_2_stop',
      title: 'Stop Reasons and Loop Termination Rules for Long-Running Agent Workflows',
      targetConcept: 'Inspect stop_reason.',
      examTraps: [],
      checkGoal: 'Distinguish tool_use from end_turn.',
      assetIds: ['asset_step_2'],
      learner: {
        title: 'Check `stop_reason` before every tool call and never trust raw text',
        explain: 'Check `stop_reason`.',
        tryIt: 'Trace step 2.',
        opener: 'Opener 2',
        starters: ['Q2'],
      },
    },
    {
      beatIndex: 2,
      beatId: 'beat_3_fallback_title',
      title: 'Fallback Beat Title Without Learner Copy',
      targetConcept: 'Fallback title.',
      examTraps: [],
      checkGoal: 'Use beat.title.',
      assetIds: ['asset_step_3'],
    },
    {
      beatIndex: 3,
      beatId: 'beat_4_guardrails',
      title: 'Guardrails',
      targetConcept: 'Max turns.',
      examTraps: [],
      checkGoal: 'Cap turns.',
      assetIds: ['asset_step_4'],
      learner: {
        title: 'Put a cap on turns and spend',
        explain: 'Bound retries.',
        tryIt: 'Trace step 4.',
        opener: 'Opener 4',
        starters: ['Q4'],
      },
    },
  ];
}

function renderMenu(overrides: Partial<LessonStepMenuProps> = {}): string {
  const props: LessonStepMenuProps = {
    beats: makeSampleBeats(),
    totalBeats: 4,
    currentBeatIndex: 1,
    lessonView: 'step',
    disabled: false,
    onSelectStep: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(React.createElement(LessonStepMenu, props));
}

describe('LessonStepMenu trigger button and labels', () => {
  it('formats labels for step, quiz, and complete views', () => {
    expect(formatStepMenuLabel('step', 0, 4)).toBe('Step 1 of 4');
    expect(formatStepMenuLabel('step', 1, 4)).toBe('Step 2 of 4');
    expect(formatStepMenuLabel('quiz', 3, 4)).toBe('Quiz');
    expect(formatStepMenuLabel('complete', 3, 4)).toBe('Complete');
  });

  it('renders Step 2 of 4, Quiz, and Complete as exact button textContent on step-indicator with accessible attributes, mobile hit target, chevron SVG, and no select or progress-segment relics', () => {
    const cases: Array<{
      lessonView: LessonStepMenuProps['lessonView'];
      currentBeatIndex: number;
      expectedText: string;
    }> = [
      { lessonView: 'step', currentBeatIndex: 1, expectedText: 'Step 2 of 4' },
      { lessonView: 'quiz', currentBeatIndex: 3, expectedText: 'Quiz' },
      { lessonView: 'complete', currentBeatIndex: 3, expectedText: 'Complete' },
    ];

    for (const testCase of cases) {
      const html = renderMenu({
        lessonView: testCase.lessonView,
        currentBeatIndex: testCase.currentBeatIndex,
      });
      const triggerHtml = extractTriggerButtonHtml(html);

      // Exact visible textContent must remain literally "Step X of Y" / "Quiz" / "Complete"
      expect(stripHtml(triggerHtml)).toBe(testCase.expectedText);

      // Accessible disclosure attributes
      expect(triggerHtml).toContain('type="button"');
      expect(triggerHtml).toContain('aria-expanded="false"');
      expect(triggerHtml).toContain('aria-controls');
      expect(triggerHtml).toMatch(/popovertarget=/i);
      expect(triggerHtml).not.toContain('aria-haspopup');
      expect(triggerHtml).toContain(`aria-label="${testCase.expectedText}, choose a step"`);

      // Mobile >= 44px touch target & decorative chevron SVG
      expect(triggerHtml).toContain('min-h-11');
      expect(triggerHtml).toMatch(/<svg\b[^>]*aria-hidden="true"[^>]*>/);

      // Popover is closed by default
      expect(html).toContain('popover="auto"');

      // Forbidden elements, testids, and legacy copy
      expect(html).not.toContain('<select');
      expect(html).not.toContain('step-progress-segments');
      expect(html).not.toContain('step-segment-');
      expect(html).not.toContain('Visited');
      expect(html).not.toContain('Upcoming');
    }
  });

  it('disables the trigger button and keeps the popover closed when disabled is true', () => {
    const html = renderMenu({ disabled: true });
    const triggerHtml = extractTriggerButtonHtml(html);

    expect(triggerHtml).toContain('disabled=""');
    expect(triggerHtml).toContain('aria-expanded="false"');
    expect(html).toContain('popover="auto"');
  });
});

function extractStepItemHtml(html: string, idx: number): string {
  const regex = new RegExp(
    `<button\\b[^>]*data-testid="step-menu-item-${idx}"[^>]*>[\\s\\S]*?<\\/button>`
  );
  const match = html.match(regex);
  if (!match) {
    throw new Error(`Expected data-testid="step-menu-item-${idx}" button in markup:\n${html}`);
  }
  return match[0];
}

describe('LessonStepMenu popover list', () => {
  it('renders all step titles unwrapped with inline formatting, links aria-controls to panel id, and marks only the active step with aria-current, Check icon, and Current text', () => {
    // Omit beat 3 from beats array to also verify `Step 4` fallback when beat metadata is absent
    const partialBeats = makeSampleBeats().slice(0, 3);
    const html = renderMenu({
      beats: partialBeats,
      totalBeats: 4,
      currentBeatIndex: 1,
      lessonView: 'step',
    });

    const triggerHtml = extractTriggerButtonHtml(html);

    const controlsMatch = triggerHtml.match(/aria-controls="([^"]+)"/);
    expect(controlsMatch).not.toBeNull();
    const panelId = controlsMatch![1];

    expect(html).toContain('data-testid="step-menu-list"');
    expect(html).toContain(`id="${panelId}"`);
    expect(html).toContain('aria-label="Lesson steps"');
    expect(html).toContain('<ol');

    // Never truncate titles and never emit legacy progress-segment/select/colour-literal markup
    expect(html).not.toContain('truncate');
    expect(html).not.toContain('line-clamp-');
    expect(html).not.toContain('<select');
    expect(html).not.toContain('step-progress-segments');
    expect(html).not.toContain('step-segment-');
    expect(html).not.toContain('Visited');
    expect(html).not.toContain('Upcoming');
    expect(html).not.toMatch(/class="[^"]*(?:#[0-9a-fA-F]{3,8}|rgb\(|rgba\(|hsl\()/);

    // Step 0 (non-current, learner.title)
    const item0 = extractStepItemHtml(html, 0);
    expect(item0).toContain('1.');
    expect(item0).toContain('An agent is a loop');
    expect(item0).not.toContain('aria-current');
    expect(item0).not.toContain('<svg');
    expect(item0).not.toContain('Current');

    // Step 1 (current in-progress, learner.title with inline code via InlineText):
    // renders soft accent dot (no completed green check yet)
    const item1 = extractStepItemHtml(html, 1);
    expect(item1).toContain('aria-current="step"');
    expect(item1).toContain('2.');
    expect(item1).toContain('<code class="prose-code">stop_reason</code>');
    expect(item1).toContain('before every tool call and never trust raw text');
    expect(item1).not.toContain('`stop_reason`');
    expect(item1).toContain('bg-accent');
    expect(item1).not.toContain('<svg');
    expect(item1).toContain('>Current<');

    // Completed steps (in completedBeats) render a green Check icon (text-ok)
    const completedHtml = renderMenu({ currentBeatIndex: 1, completedBeats: [0, 1] });
    const completedItem0 = extractStepItemHtml(completedHtml, 0);
    expect(completedItem0).toMatch(/<svg\b[^>]*aria-hidden="true"[^>]*>/);
    expect(completedItem0).toContain('text-ok');
    const completedItem1 = extractStepItemHtml(completedHtml, 1);
    expect(completedItem1).toContain('aria-current="step"');
    expect(completedItem1).toMatch(/<svg\b[^>]*aria-hidden="true"[^>]*>/);
    expect(completedItem1).toContain('text-ok');
    expect(completedItem1).toContain('>Current<');

    // Step 2 (non-current, falls back to beat.title)
    const item2 = extractStepItemHtml(html, 2);
    expect(item2).toContain('3.');
    expect(item2).toContain('Fallback Beat Title Without Learner Copy');
    expect(item2).not.toContain('aria-current');
    expect(item2).not.toContain('Current');

    // Step 3 (non-current, falls back to "Step 4" when beat entry is absent)
    const item3 = extractStepItemHtml(html, 3);
    expect(item3).toContain('4.');
    expect(item3).toContain('Step 4');
    expect(item3).not.toContain('aria-current');
    expect(item3).not.toContain('Current');
  });

  it('marks NO step as current when lessonView is quiz or complete', () => {
    for (const lessonView of ['quiz', 'complete'] as const) {
      const html = renderMenu({
        lessonView,
        currentBeatIndex: 1,
      });

      expect(html).toContain('data-testid="step-menu-list"');
      for (let idx = 0; idx < 4; idx += 1) {
        const itemHtml = extractStepItemHtml(html, idx);
        expect(itemHtml).not.toContain('aria-current');
        expect(itemHtml).not.toContain('<svg');
        expect(itemHtml).not.toContain('Current');
      }
    }
  });
});
