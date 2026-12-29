import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TeachingBeatDTO } from '@/lib/contracts';
import {
  LessonStepMenu,
  attachStepMenuDismissListeners,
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
      // Closed: the panel isn't in the page, so nothing may point at it. It is a plain
      // disclosure, not an ARIA menu with arrow keys.
      expect(triggerHtml).not.toContain('aria-controls');
      expect(triggerHtml).not.toContain('aria-haspopup');
      expect(triggerHtml).toContain(`aria-label="${testCase.expectedText}, choose a step"`);

      // Mobile >= 44px touch target & decorative chevron SVG
      expect(triggerHtml).toContain('min-h-11');
      expect(triggerHtml).toMatch(/<svg\b[^>]*aria-hidden="true"[^>]*>/);

      // Popover is closed by default
      expect(html).not.toContain('data-testid="step-menu-list"');

      // Forbidden elements, testids, and legacy copy
      expect(html).not.toContain('<select');
      expect(html).not.toContain('step-progress-segments');
      expect(html).not.toContain('step-segment-');
      expect(html).not.toContain('Visited');
      expect(html).not.toContain('Upcoming');
    }
  });

  it('disables the trigger button and keeps the popover closed when disabled is true', () => {
    const html = renderMenu({ disabled: true, initialOpen: true });
    const triggerHtml = extractTriggerButtonHtml(html);

    expect(triggerHtml).toContain('disabled=""');
    expect(triggerHtml).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-testid="step-menu-list"');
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

describe('LessonStepMenu open popover list', () => {
  it('renders all step titles unwrapped with inline formatting, links aria-controls to panel id, and marks only the active step with aria-current, Check icon, and Current text', () => {
    // Omit beat 3 from beats array to also verify `Step 4` fallback when beat metadata is absent
    const partialBeats = makeSampleBeats().slice(0, 3);
    const html = renderMenu({
      beats: partialBeats,
      totalBeats: 4,
      currentBeatIndex: 1,
      lessonView: 'step',
      initialOpen: true,
    });

    const triggerHtml = extractTriggerButtonHtml(html);
    expect(triggerHtml).toContain('aria-expanded="true"');
    expect(triggerHtml).toContain('rotate-180');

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
    expect(item0).toContain('min-h-11');
    expect(item0).toContain('1.');
    expect(item0).toContain('An agent is a loop');
    expect(item0).not.toContain('aria-current');
    expect(item0).not.toContain('<svg');
    expect(item0).not.toContain('Current');

    // Step 1 (current, learner.title with inline code via InlineText)
    const item1 = extractStepItemHtml(html, 1);
    expect(item1).toContain('aria-current="step"');
    expect(item1).toContain('2.');
    expect(item1).toContain('<code class="prose-code">stop_reason</code>');
    expect(item1).toContain('before every tool call and never trust raw text');
    expect(item1).not.toContain('`stop_reason`');
    expect(item1).toMatch(/<svg\b[^>]*aria-hidden="true"[^>]*>/);
    expect(item1).toContain('>Current<');
    expect(item1).toContain('border-line-strong');
    expect(item1).toContain('text-accent');
    expect(item1).toContain('bg-surface');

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
        initialOpen: true,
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

function createFakeDocument() {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, event: Record<string, unknown>) {
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(event as unknown as Event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

describe('attachStepMenuDismissListeners', () => {
  it('closes on Escape and synchronously returns focus to the trigger button', () => {
    const doc = createFakeDocument();
    const events: string[] = [];
    const preventDefault = vi.fn();

    const detach = attachStepMenuDismissListeners({
      doc: doc as unknown as Document,
      isInsideContainer: () => true,
      onDismiss: () => events.push('dismiss'),
      focusTrigger: () => events.push('focus'),
    });

    // Non-Escape key does not dismiss
    doc.dispatch('keydown', { key: 'ArrowDown', preventDefault });
    expect(events).toEqual([]);
    expect(preventDefault).not.toHaveBeenCalled();

    // Escape closes and returns focus synchronously in the same tick
    doc.dispatch('keydown', { key: 'Escape', preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['dismiss', 'focus']);

    detach();
    doc.dispatch('keydown', { key: 'Escape', preventDefault });
    expect(events).toEqual(['dismiss', 'focus']);
    expect(doc.listenerCount('keydown')).toBe(0);
  });

  it('closes on outside pointerdown/mousedown and ignores inside interactions', () => {
    const doc = createFakeDocument();
    const insideTarget = { tag: 'inside' } as unknown as EventTarget;
    const outsideTarget = { tag: 'outside' } as unknown as EventTarget;
    const onDismiss = vi.fn();
    const focusTrigger = vi.fn();

    const detach = attachStepMenuDismissListeners({
      doc: doc as unknown as Document,
      isInsideContainer: (target) => target === insideTarget,
      onDismiss,
      focusTrigger,
    });

    doc.dispatch('pointerdown', { target: insideTarget });
    doc.dispatch('mousedown', { target: insideTarget });
    expect(onDismiss).not.toHaveBeenCalled();

    doc.dispatch('pointerdown', { target: outsideTarget });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(focusTrigger).not.toHaveBeenCalled();

    doc.dispatch('mousedown', { target: outsideTarget });
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(focusTrigger).not.toHaveBeenCalled();

    detach();
    doc.dispatch('pointerdown', { target: outsideTarget });
    doc.dispatch('mousedown', { target: outsideTarget });
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(doc.listenerCount('pointerdown')).toBe(0);
    expect(doc.listenerCount('mousedown')).toBe(0);
  });
});
