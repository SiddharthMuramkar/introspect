import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
  CourseCurriculumNavigator,
  type CourseCurriculumNavigatorProps,
  type CurriculumDomainItem,
} from '@/components/course/CourseCurriculumNavigator';

function buildFiveDomainFixture(): CurriculumDomainItem[] {
  return [
    {
      domainId: 'd1',
      title: 'Agentic Architecture & Orchestration',
      plainLine: 'How agents work, alone and in teams',
      weightPercent: 27,
      displayOrder: 1,
      hasPublishedContent: true,
      totalLessons: 10,
      completedLessons: 2,
      masteryBand: null,
      reviewFlagCount: 0,
      status: {
        kind: 'lesson_progress',
        label: '2 of 10 done',
        className: 'text-ink-muted',
      },
      topics: [
        {
          topicId: 'topic-1-1',
          title: 'How agents loop',
          href: '/topics/topic-1-1',
          masteryBand: 'mastered',
          masteryLabel: 'Mastered',
          reviewFlagStatus: null,
          lessons: [
            {
              lessonId: 'topic-1-1-lesson-1',
              title: 'How an agent knows when to stop',
              href: '/lessons/topic-1-1-lesson-1',
              status: 'completed',
              isLab: false,
            },
            {
              lessonId: 'topic-1-1-lesson-2',
              title: 'Lab: Tracing stop_reason loops',
              href: '/lessons/topic-1-1-lesson-2',
              status: 'in_progress',
              isLab: true,
            },
          ],
          topicTests: [
            {
              formId: 'tt-1-1-end',
              stableFormId: 'tt-1-1-end',
              title: 'Topic test',
              href: '/topics/topic-1-1/tests/tt-1-1-end',
              completed: true,
              latestAccuracyPct: 83,
              itemCount: 6,
            },
          ],
        },
      ],
    },
    {
      domainId: 'd2',
      title: 'Tool Design & MCP Integration',
      plainLine: 'Giving Claude tools and connecting external servers',
      weightPercent: 18,
      displayOrder: 2,
      hasPublishedContent: true,
      totalLessons: 6,
      completedLessons: 0,
      masteryBand: null,
      reviewFlagCount: 1,
      status: {
        kind: 'review_suggested',
        label: 'Review suggested',
        className: 'text-warn',
      },
      topics: [
        {
          topicId: 'topic-2-1',
          title: 'Designing tools',
          href: '/topics/topic-2-1',
          masteryBand: 'developing',
          masteryLabel: 'Almost there',
          reviewFlagStatus: 'Review suggested · 1 of 3 right',
          lessons: [
            {
              lessonId: 'topic-2-1-lesson-1',
              title: 'Writing clear tool descriptions',
              href: '/lessons/topic-2-1-lesson-1',
              status: 'upcoming',
              isLab: false,
            },
          ],
          topicTests: [
            {
              formId: 'tt-2-1-end',
              stableFormId: 'tt-2-1-end',
              title: 'Topic test',
              href: '/topics/topic-2-1/tests/tt-2-1-end',
              completed: false,
              latestAccuracyPct: null,
              itemCount: 6,
            },
          ],
        },
      ],
    },
    {
      domainId: 'd3',
      title: 'Claude Code Configuration & Workflows',
      plainLine: 'Setting up Claude Code rules, hooks, and CI',
      weightPercent: 20,
      displayOrder: 3,
      hasPublishedContent: true,
      totalLessons: 9,
      completedLessons: 0,
      masteryBand: null,
      reviewFlagCount: 0,
      status: {
        kind: 'lesson_count',
        label: '9 lessons',
        className: 'text-ink-faint',
      },
      topics: [
        {
          topicId: 'topic-3-1',
          title: 'Memory files and rules',
          href: '/topics/topic-3-1',
          masteryBand: null,
          masteryLabel: null,
          reviewFlagStatus: null,
          lessons: [
            {
              lessonId: 'topic-3-1-lesson-1',
              title: 'How CLAUDE.md loads',
              href: '/lessons/topic-3-1-lesson-1',
              status: 'upcoming',
              isLab: false,
            },
          ],
          topicTests: [],
        },
      ],
    },
    {
      domainId: 'd4',
      title: 'Prompt Engineering & Structured Output',
      plainLine: 'Writing reliable prompts and structured schemas',
      weightPercent: 20,
      displayOrder: 4,
      hasPublishedContent: true,
      totalLessons: 7,
      completedLessons: 0,
      masteryBand: null,
      reviewFlagCount: 0,
      status: {
        kind: 'lesson_count',
        label: '7 lessons',
        className: 'text-ink-faint',
      },
      topics: [
        {
          topicId: 'topic-4-1',
          title: 'Structured outputs',
          href: '/topics/topic-4-1',
          masteryBand: null,
          masteryLabel: null,
          reviewFlagStatus: null,
          lessons: [
            {
              lessonId: 'topic-4-1-lesson-1',
              title: 'Strict JSON schemas',
              href: '/lessons/topic-4-1-lesson-1',
              status: 'upcoming',
              isLab: false,
            },
          ],
          topicTests: [],
        },
      ],
    },
    {
      domainId: 'd5',
      title: 'Context Management & Reliability',
      plainLine: 'Keeping long sessions fast and accurate',
      weightPercent: 15,
      displayOrder: 5,
      hasPublishedContent: true,
      totalLessons: 6,
      completedLessons: 0,
      masteryBand: null,
      reviewFlagCount: 0,
      status: {
        kind: 'lesson_count',
        label: '6 lessons',
        className: 'text-ink-faint',
      },
      topics: [
        {
          topicId: 'topic-5-1',
          title: 'Managing context windows',
          href: '/topics/topic-5-1',
          masteryBand: null,
          masteryLabel: null,
          reviewFlagStatus: null,
          lessons: [
            {
              lessonId: 'topic-5-1-lesson-1',
              title: 'Trimming verbose tool outputs',
              href: '/lessons/topic-5-1-lesson-1',
              status: 'upcoming',
              isLab: false,
            },
          ],
          topicTests: [],
        },
      ],
    },
  ];
}

function findElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  out: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) {
      findElements(child, predicate, out);
    }
    return out;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (predicate(el)) {
      out.push(el);
    }
    if (el.props && 'children' in el.props) {
      findElements(el.props.children as React.ReactNode, predicate, out);
    }
  }
  return out;
}

function getTextContent(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(getTextContent).join('');
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    return getTextContent(el.props.children as React.ReactNode);
  }
  return '';
}

function getOpenStateByDomain(tree: React.ReactElement): Record<string, boolean> {
  const details = findElements(tree, (el) => el.type === 'details');
  const states: Record<string, boolean> = {};
  for (const el of details) {
    const testId = el.props['data-testid'];
    if (typeof testId === 'string' && testId.startsWith('exam-domain-')) {
      const domainId = testId.slice('exam-domain-'.length);
      states[domainId] = Boolean(el.props.open);
    }
  }
  return states;
}

async function mountInteractiveNavigator(
  props: CourseCurriculumNavigatorProps,
  domMock?: {
    prefersReducedMotion?: boolean;
    elementsById?: Record<
      string,
      {
        scrollIntoView?: ReturnType<typeof vi.fn>;
        focus?: ReturnType<typeof vi.fn>;
      }
    >;
  }
) {
  const stateSlots: unknown[] = [];
  let cursor = 0;

  const actualReact = await vi.importActual<typeof import('react')>('react');
  const useStateMock = <T,>(
    initial: T | (() => T)
  ): [T, React.Dispatch<React.SetStateAction<T>>] => {
    const idx = cursor++;
    if (!(idx in stateSlots)) {
      stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
    }
    const setState: React.Dispatch<React.SetStateAction<T>> = (update) => {
      const prev = stateSlots[idx] as T;
      stateSlots[idx] =
        typeof update === 'function' ? (update as (p: T) => T)(prev) : update;
    };
    return [stateSlots[idx] as T, setState];
  };

  if (domMock) {
    const elementsById = domMock.elementsById ?? {};
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({
        matches: Boolean(domMock.prefersReducedMotion),
      })),
    });
    vi.stubGlobal('document', {
      getElementById: vi.fn((id: string) => elementsById[id] ?? null),
    });
  }

  vi.resetModules();
  vi.doMock('react', () => ({
    ...actualReact,
    default: { ...actualReact, useState: useStateMock },
    useState: useStateMock,
  }));
  vi.doMock('next/link', () => ({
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

  const { CourseCurriculumNavigator: InteractiveNavigator } = await import(
    '@/components/course/CourseCurriculumNavigator'
  );

  let currentTree = (() => {
    cursor = 0;
    return InteractiveNavigator(props);
  })();

  return {
    tree: () => currentTree,
    rerender: () => {
      cursor = 0;
      currentTree = InteractiveNavigator(props);
      return currentTree;
    },
  };
}

describe('CourseCurriculumNavigator', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock('react');
    vi.doUnmock('next/link');
    vi.resetModules();
  });

  it('renders all 5 exam areas, proportional exam weights, jump controls, and preserves key data-testids', () => {
    const examDomains = buildFiveDomainFixture();
    const html = renderToStaticMarkup(
      <CourseCurriculumNavigator
        examDomains={examDomains}
        defaultOpenDomainId="d1"
        totalLessons={38}
        completedLessons={2}
        nextStepTarget={{ kind: 'lesson', id: 'topic-1-1-lesson-2' }}
      />
    );

    // Core container, progress total, progress bar, toggle-all control, and weight strip testids
    expect(html).toContain('data-testid="exam-domains-section"');
    expect(html).toContain('data-testid="course-lesson-totals"');
    expect(html).toContain('2 of 38 lessons done');
    expect(html).toContain('data-testid="course-progress-bar"');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('data-testid="course-toggle-all-domains"');
    expect(html).toContain('Expand all');
    expect(html).toContain('data-testid="course-weight-jump-strip"');

    // Proportional exam weight grid matches 27 / 18 / 20 / 20 / 15
    expect(html).toContain('grid-template-columns:27fr 18fr 20fr 20fr 15fr');

    // All 5 exam areas, desktop & mobile jump controls, summaries, statuses, and topic links
    for (const domain of examDomains) {
      expect(html).toContain(`data-testid="exam-domain-${domain.domainId}"`);
      expect(html).toContain(`id="exam-domain-card-${domain.domainId}"`);
      expect(html).toContain(`data-testid="exam-domain-summary-${domain.domainId}"`);
      expect(html).toContain(`id="exam-domain-summary-${domain.domainId}"`);
      expect(html).toContain(`data-testid="exam-domain-status-${domain.domainId}"`);
      expect(html).toContain(`data-testid="exam-domain-jump-${domain.domainId}"`);
      expect(html).toContain(`data-testid="exam-domain-jump-mobile-${domain.domainId}"`);
      expect(html).toContain(`${domain.weightPercent}%`);
      expect(html).toContain(`${domain.weightPercent}% of the exam`);

      for (const topic of domain.topics) {
        expect(html).toContain(`data-testid="course-topic-${topic.topicId}"`);
        expect(html).toContain(`data-testid="topic-link-${topic.topicId}"`);
        for (const lesson of topic.lessons) {
          expect(html).toContain(`data-testid="course-lesson-link-${lesson.lessonId}"`);
        }
        for (const test of topic.topicTests) {
          expect(html).toContain(`data-testid="course-topic-test-link-${test.formId}"`);
        }
      }
    }

    // Topic mastery & review flag testids plus next-step marker
    expect(html).toContain('data-testid="topic-mastery-topic-1-1"');
    expect(html).toContain('data-testid="topic-review-flag-topic-2-1"');
    expect(html).toContain('data-testid="lesson-status-topic-1-1-lesson-2"');

    // Fresh learner with 0 completed lessons renders the 0% progress track + lesson count;
    // unpublished domains show the fallback note cleanly
    const freshDomains = examDomains.map((d) =>
      d.domainId === 'd5' ? { ...d, hasPublishedContent: false, topics: [] } : d
    );
    const freshHtml = renderToStaticMarkup(
      <CourseCurriculumNavigator
        examDomains={freshDomains}
        defaultOpenDomainId="d5"
        totalLessons={38}
        completedLessons={0}
      />
    );
    expect(freshHtml).toContain('38 lessons');
    expect(freshHtml).toContain('data-testid="course-progress-bar"');
    expect(freshHtml).toContain('aria-valuenow="0"');
    expect(freshHtml).toContain('aria-valuemax="38"');
    expect(freshHtml).toContain('Topics for this area are not yet available.');
  });

  it('toggles all 5 exam areas cleanly via Expand all / Collapse all and individual summary clicks', async () => {
    const examDomains = buildFiveDomainFixture();
    const inst = await mountInteractiveNavigator({
      examDomains,
      defaultOpenDomainId: 'd1',
      totalLessons: 38,
      completedLessons: 0,
    });

    // Initial state: only d1 open; button says "Expand all"
    expect(getOpenStateByDomain(inst.tree())).toEqual({
      d1: true,
      d2: false,
      d3: false,
      d4: false,
      d5: false,
    });

    const getToggleBtn = () =>
      findElements(
        inst.tree(),
        (el) => el.props['data-testid'] === 'course-toggle-all-domains'
      )[0];

    expect(getToggleBtn()).toBeDefined();
    expect(getTextContent(getToggleBtn())).toContain('Expand all');

    // Click "Expand all" -> all 5 domains open, label switches to "Collapse all"
    (getToggleBtn().props.onClick as () => void)();
    inst.rerender();

    expect(getOpenStateByDomain(inst.tree())).toEqual({
      d1: true,
      d2: true,
      d3: true,
      d4: true,
      d5: true,
    });
    expect(getTextContent(getToggleBtn())).toContain('Collapse all');

    // Click "Collapse all" -> all 5 domains close, label returns to "Expand all"
    (getToggleBtn().props.onClick as () => void)();
    inst.rerender();

    expect(getOpenStateByDomain(inst.tree())).toEqual({
      d1: false,
      d2: false,
      d3: false,
      d4: false,
      d5: false,
    });
    expect(getTextContent(getToggleBtn())).toContain('Expand all');

    // Toggling an individual <details> via native onToggle opens only that domain
    const d3Details = findElements(
      inst.tree(),
      (el) => el.type === 'details' && el.props.id === 'exam-domain-card-d3'
    )[0];
    expect(d3Details).toBeDefined();
    (d3Details.props.onToggle as (e: { currentTarget: { open: boolean } }) => void)({
      currentTarget: { open: true },
    });
    inst.rerender();

    expect(getOpenStateByDomain(inst.tree())).toEqual({
      d1: false,
      d2: false,
      d3: true,
      d4: false,
      d5: false,
    });
  });

  it('opens the target domain and moves focus to its <summary> when clicking desktop or mobile jump buttons', async () => {
    const examDomains = buildFiveDomainFixture();
    const d4CardScroll = vi.fn();
    const d4SummaryFocus = vi.fn();
    const d3CardScroll = vi.fn();
    const d3SummaryFocus = vi.fn();

    const inst = await mountInteractiveNavigator(
      {
        examDomains,
        defaultOpenDomainId: 'd1',
        totalLessons: 38,
        completedLessons: 0,
      },
      {
        prefersReducedMotion: false,
        elementsById: {
          'exam-domain-card-d4': { scrollIntoView: d4CardScroll },
          'exam-domain-summary-d4': { focus: d4SummaryFocus },
          'exam-domain-card-d3': { scrollIntoView: d3CardScroll },
          'exam-domain-summary-d3': { focus: d3SummaryFocus },
        },
      }
    );

    // Click desktop jump button for d4
    const d4JumpBtn = findElements(
      inst.tree(),
      (el) => el.props['data-testid'] === 'exam-domain-jump-d4'
    )[0];
    expect(d4JumpBtn).toBeDefined();
    (d4JumpBtn.props.onClick as () => void)();
    inst.rerender();

    expect(getOpenStateByDomain(inst.tree())).toEqual({
      d1: true,
      d2: false,
      d3: false,
      d4: true,
      d5: false,
    });
    expect(d4CardScroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(d4SummaryFocus).toHaveBeenCalledWith({ preventScroll: true });

    // Clicking jump on an already-open domain keeps it open and still focuses its <summary>
    const d4JumpBtnAgain = findElements(
      inst.tree(),
      (el) => el.props['data-testid'] === 'exam-domain-jump-d4'
    )[0];
    (d4JumpBtnAgain.props.onClick as () => void)();
    inst.rerender();

    expect(getOpenStateByDomain(inst.tree()).d4).toBe(true);
    expect(d4SummaryFocus).toHaveBeenCalledTimes(2);

    // Click mobile jump button for d3
    const d3MobileJumpBtn = findElements(
      inst.tree(),
      (el) => el.props['data-testid'] === 'exam-domain-jump-mobile-d3'
    )[0];
    expect(d3MobileJumpBtn).toBeDefined();
    (d3MobileJumpBtn.props.onClick as () => void)();
    inst.rerender();

    expect(getOpenStateByDomain(inst.tree())).toEqual({
      d1: true,
      d2: false,
      d3: true,
      d4: true,
      d5: false,
    });
    expect(d3CardScroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(d3SummaryFocus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('respects prefers-reduced-motion when jumping to a domain', async () => {
    const examDomains = buildFiveDomainFixture();
    const d5CardScroll = vi.fn();
    const d5SummaryFocus = vi.fn();

    const inst = await mountInteractiveNavigator(
      {
        examDomains,
        defaultOpenDomainId: null,
        totalLessons: 38,
        completedLessons: 0,
      },
      {
        prefersReducedMotion: true,
        elementsById: {
          'exam-domain-card-d5': { scrollIntoView: d5CardScroll },
          'exam-domain-summary-d5': { focus: d5SummaryFocus },
        },
      }
    );

    expect(getOpenStateByDomain(inst.tree())).toEqual({
      d1: false,
      d2: false,
      d3: false,
      d4: false,
      d5: false,
    });

    const d5JumpBtn = findElements(
      inst.tree(),
      (el) => el.props['data-testid'] === 'exam-domain-jump-d5'
    )[0];
    (d5JumpBtn.props.onClick as () => void)();
    inst.rerender();

    expect(getOpenStateByDomain(inst.tree()).d5).toBe(true);
    expect(d5CardScroll).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });
    expect(d5SummaryFocus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
