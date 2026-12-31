import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/mocks/demof-mock-1',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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

import styles from '@/components/assessments/assessment-runner.module.css';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';
import type { ActiveAttemptDetailDTO, AttemptItemDTO, AttemptScenarioDTO } from '@/lib/assessments/types';
import type { MockExamBriefingDTO } from '@/lib/mocks/types';

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractElementTextByTestId(html: string, testId: string): string {
  const re = new RegExp(
    `<([a-z0-9-]+)[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i'
  );
  const match = html.match(re);
  expect(match, `Missing element with data-testid="${testId}"`).not.toBeNull();
  return stripHtml(match![2]);
}

function makeBriefing(overrides: Partial<MockExamBriefingDTO> = {}): MockExamBriefingDTO {
  return {
    formId: 'demof-mock-1',
    stableFormId: 'demof-mock-1',
    title: 'Demo – Foundations Mock Exam 1',
    description:
      'Full-length timed flat mock exam for Demo – Foundations covering all eight Cedarbrook Municipal Library lending domains without shared scenarios.',
    displayOrder: 1,
    questionCount: 70,
    scenarioCount: 0,
    timeLimitMinutes: 120,
    timeLimitSeconds: 7200,
    timingPolicy: 'timed',
    unassistedPolicySummary:
      'This mock exam has 70 questions and a strict 120-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.',
    isPublished: true,
    isColdBaselineForm: false,
    nextAttemptKind: 'first_attempt',
    firstAttemptScore: null,
    practiceCount: 0,
    showReadinessWarning: true,
    readinessGaps: [
      {
        kind: 'open_review_flag',
        id: 'flag:demof-ts-3',
        label: 'Circulation Loop Control & Stop Rules · Control when a lending loop runs or stops',
        detail: 'Open review suggestion · 0% on latest check',
        href: '/topics/demof-topic-alpha?exam=demo-f',
        domainId: 'demof-d3',
        topicId: 'demof-topic-alpha',
        taskStatementId: 'demof-ts-3',
      },
      {
        kind: 'domain_below_mastered',
        id: 'demof-d1',
        label: 'Catalog Intake & Metadata Hygiene',
        detail: 'Not started · below 80% target',
        href: '/topics/demof-topic-beta?exam=demo-f',
        domainId: 'demof-d1',
        topicId: 'demof-topic-beta',
        taskStatementId: null,
      },
    ],
    pastAttempts: [],
    activeAttempt: null,
    activeTutorTurn: null,
    ...overrides,
  };
}

function makeFlatMockAttempt(options?: {
  scenarios?: AttemptScenarioDTO[] | undefined;
  itemCount?: number;
}): ActiveAttemptDetailDTO {
  const count = options?.itemCount ?? 8;
  const items: AttemptItemDTO[] = Array.from({ length: count }, (_, idx) => ({
    itemPosition: idx,
    itemId: `demof-q-mock1-0${idx + 1}`,
    itemRevisionId: `rev_${idx + 1}`,
    slotId: `demof-slot-mock1-0${idx + 1}`,
    scenarioId: null,
    stemMarkdown: `Library lending question ${idx + 1} stem text.`,
    options: [
      { optionId: `opt_${idx}_a`, displayLetter: 'A', textMarkdown: 'Choice A', displayOrder: 0 },
      { optionId: `opt_${idx}_b`, displayLetter: 'B', textMarkdown: 'Choice B', displayOrder: 1 },
      { optionId: `opt_${idx}_c`, displayLetter: 'C', textMarkdown: 'Choice C', displayOrder: 2 },
      { optionId: `opt_${idx}_d`, displayLetter: 'D', textMarkdown: 'Choice D', displayOrder: 3 },
    ],
    response: {
      selectedOptionId: idx < 2 ? `opt_${idx}_a` : null,
      flagged: idx === 1,
      sequenceRev: idx < 2 ? 1 : 0,
      updatedAt:
        idx === 0
          ? '2026-12-30T10:00:06.000Z'
          : idx === 1
            ? '2026-12-30T10:00:05.000Z'
            : null,
    },
  }));

  const attempt: ActiveAttemptDetailDTO = {
    attemptId: 'att_flat_mock_1',
    learnerId: 'lrn_flat_1',
    formId: 'demof-mock-1',
    formKind: 'mock_exam',
    title: 'Mock exam 1',
    description: 'Flat mock description.',
    pinnedContentReleaseId: 'rel_demof_1',
    topicId: null,
    returnUrl: '/mocks/demof-mock-1?exam=demo-f',
    resultsUrl: '/attempts/att_flat_mock_1/results',
    status: 'in_progress',
    startedAt: '2026-12-30T10:00:00.000Z',
    submittedAt: null,
    abandonedAt: null,
    expiresAt: '2026-12-30T12:00:00.000Z',
    serverNow: '2026-12-30T10:00:00.000Z',
    questionCount: count,
    answeredCount: 2,
    flaggedCount: 1,
    items,
  };

  if (options && 'scenarios' in options) {
    attempt.scenarios = options.scenarios;
  } else {
    attempt.scenarios = [];
  }

  return attempt;
}

function makeScenarioMockAttempt(): ActiveAttemptDetailDTO {
  const scenarios: AttemptScenarioDTO[] = [
    {
      scenarioId: 'mock1_s1',
      displayOrder: 1,
      title: 'Scenario 1: Customer Support Automation',
      archetype: 'Customer Support Automation',
      bodyMarkdown: 'Scenario 1 brief.',
      artifacts: [],
    },
    {
      scenarioId: 'mock1_s2',
      displayOrder: 2,
      title: 'Scenario 2: Codebase Audit',
      archetype: 'Codebase Audit',
      bodyMarkdown: 'Scenario 2 brief.',
      artifacts: [],
    },
    {
      scenarioId: 'mock1_s3',
      displayOrder: 3,
      title: 'Scenario 3: CI Gatekeeper',
      archetype: 'CI Gatekeeper',
      bodyMarkdown: 'Scenario 3 brief.',
      artifacts: [],
    },
    {
      scenarioId: 'mock1_s4',
      displayOrder: 4,
      title: 'Scenario 4: Research Pipeline',
      archetype: 'Research Pipeline',
      bodyMarkdown: 'Scenario 4 brief.',
      artifacts: [],
    },
  ];

  const items: AttemptItemDTO[] = scenarios.flatMap((sc, scIdx) =>
    [0, 1].map((localIdx) => {
      const pos = scIdx * 2 + localIdx;
      return {
        itemPosition: pos,
        itemId: `af_item_${pos + 1}`,
        itemRevisionId: `af_rev_${pos + 1}`,
        slotId: `af_slot_${pos + 1}`,
        scenarioId: sc.scenarioId,
        stemMarkdown: `AF question ${pos + 1} stem.`,
        options: [
          { optionId: `af_opt_${pos}_a`, displayLetter: 'A', textMarkdown: 'Choice A', displayOrder: 0 },
          { optionId: `af_opt_${pos}_b`, displayLetter: 'B', textMarkdown: 'Choice B', displayOrder: 1 },
        ],
        response: {
          selectedOptionId: pos === 0 ? `af_opt_0_a` : null,
          flagged: pos === 1,
          sequenceRev: pos === 0 ? 1 : 0,
          updatedAt: pos === 0 ? '2026-12-30T10:00:05.000Z' : null,
        },
      };
    })
  );

  return {
    attemptId: 'att_af_mock_1',
    learnerId: 'lrn_af_1',
    formId: 'mock-exam-1',
    formKind: 'mock_exam',
    title: 'Mock exam 1',
    description: 'AF mock description.',
    pinnedContentReleaseId: 'rel_af_1',
    topicId: null,
    returnUrl: '/mocks/mock-exam-1',
    resultsUrl: '/attempts/att_af_mock_1/results',
    status: 'in_progress',
    startedAt: '2026-12-30T10:00:00.000Z',
    submittedAt: null,
    abandonedAt: null,
    expiresAt: '2026-12-30T12:00:00.000Z',
    serverNow: '2026-12-30T10:00:00.000Z',
    questionCount: items.length,
    answeredCount: 1,
    flaggedCount: 1,
    scenarios,
    items,
  };
}

interface HookEffectRecord {
  deps: readonly unknown[] | undefined;
  fn: () => void | (() => void);
  cleanup: (() => void) | void;
  layout: boolean;
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined
): boolean {
  if (prev === undefined || next === undefined) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

function findElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  out: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (
    node == null ||
    typeof node === 'boolean' ||
    typeof node === 'string' ||
    typeof node === 'number'
  ) {
    return out;
  }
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

function extractTreeText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) {
    return node.map(extractTreeText).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (el.props && 'children' in el.props) {
      return extractTreeText(el.props.children as React.ReactNode);
    }
  }
  return '';
}

async function mountMockRunnerWithHarness(
  initialAttempt: ActiveAttemptDetailDTO,
  options?: { initialMode?: 'question' | 'review' }
) {
  let stateSlots: unknown[] = [];
  let effectSlots: Array<HookEffectRecord | undefined> = [];
  let pendingEffects: Array<{
    index: number;
    fn: () => void | (() => void);
    deps: readonly unknown[] | undefined;
    layout: boolean;
  }> = [];
  let cursor = 0;
  let dirty = false;
  let mounted = true;

  const hooks = {
    useState<T>(initial: T | (() => T)): [T, React.Dispatch<React.SetStateAction<T>>] {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState: React.Dispatch<React.SetStateAction<T>> = (update) => {
        const prev = stateSlots[idx] as T;
        const next = typeof update === 'function' ? (update as (p: T) => T)(prev) : update;
        if (!Object.is(prev, next)) {
          stateSlots[idx] = next;
          dirty = true;
        }
      };
      return [stateSlots[idx] as T, setState];
    },
    useId(): string {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = `:r${idx}:`;
      }
      return stateSlots[idx] as string;
    },
    useRef<T>(initial: T): React.MutableRefObject<T> {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = { current: initial };
      }
      return stateSlots[idx] as React.MutableRefObject<T>;
    },
    useMemo<T>(factory: () => T, deps?: readonly unknown[]): T {
      const idx = cursor++;
      const existing = stateSlots[idx] as
        | { value: T; deps: readonly unknown[] | undefined }
        | undefined;
      if (!existing || depsChanged(existing.deps, deps)) {
        const value = factory();
        stateSlots[idx] = { value, deps };
        return value;
      }
      return existing.value;
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]): T {
      return hooks.useMemo(() => fn, deps);
    },
    useEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = cursor++;
      pendingEffects.push({ index: idx, fn, deps, layout: false });
    },
    useLayoutEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = cursor++;
      pendingEffects.push({ index: idx, fn, deps, layout: true });
    },
  };

  const store = new Map<string, string>();
  if (options?.initialMode === 'review') {
    store.set(
      `introspect:attempt-state:${initialAttempt.learnerId}:${initialAttempt.attemptId}`,
      JSON.stringify({
        currentPosition: 0,
        mode: 'review',
        expiresAtMs: Date.parse(initialAttempt.expiresAt!),
        serverOffsetMs: 0,
        updatedAt: '2026-12-30T10:01:00.000Z',
      })
    );
  }
  const localStorageMock: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };

  vi.stubGlobal('window', {
    localStorage: localStorageMock,
    location: {
      hash: options?.initialMode === 'review' ? '#review' : '',
      pathname: `/attempts/${initialAttempt.attemptId}`,
      search: '',
    },
    history: {
      state: options?.initialMode === 'review' ? { introspectReview: initialAttempt.attemptId } : null,
      replaceState: vi.fn(),
      pushState: vi.fn(),
      back: vi.fn(),
    },
    scrollTo: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('navigator', { onLine: false });

  vi.resetModules();
  vi.doMock('react', async () => {
    const actual = await vi.importActual<typeof import('react')>('react');
    return {
      ...actual,
      default: { ...actual, ...hooks },
      ...hooks,
    };
  });
  vi.doMock('next/navigation', () => ({
    usePathname: () => `/attempts/${initialAttempt.attemptId}`,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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

  const { MockExamRunner: BehavioralRunner } = await import('@/components/mocks/MockExamRunner');

  let currentTree: React.ReactElement | null = null;
  const runEffects = (layoutOnly: boolean) => {
    for (const pending of pendingEffects) {
      if (pending.layout !== layoutOnly) continue;
      const prev = effectSlots[pending.index];
      if (!prev || depsChanged(prev.deps, pending.deps)) {
        if (prev && typeof prev.cleanup === 'function') {
          prev.cleanup();
        }
        const cleanup = pending.fn();
        effectSlots[pending.index] = {
          deps: pending.deps,
          fn: pending.fn,
          cleanup,
          layout: pending.layout,
        };
      }
    }
  };
  const renderOnce = () => {
    cursor = 0;
    dirty = false;
    pendingEffects = [];
    currentTree = BehavioralRunner({ initialAttempt });
    runEffects(true);
    runEffects(false);
  };
  const flush = () => {
    for (let guard = 0; guard < 20 && dirty && mounted; guard += 1) {
      renderOnce();
    }
  };

  renderOnce();
  flush();

  return {
    tree: () => currentTree,
    flush,
    cleanup: () => {
      mounted = false;
      for (const rec of effectSlots) {
        if (rec && typeof rec.cleanup === 'function') {
          rec.cleanup();
        }
      }
      vi.doUnmock('react');
      vi.doUnmock('next/navigation');
      vi.doUnmock('next/link');
      vi.resetModules();
      vi.unstubAllGlobals();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Issue #225 Part A — Flat Mock Exam Start (MockExamBriefingView)', () => {
  it('renders flat Format cell without "0 scenarios", hides description, and preserves #224 readiness gaps on non-cold-baseline flat Mock Exam 1', () => {
    const html = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeBriefing({
          questionCount: 70,
          scenarioCount: 0,
          timeLimitMinutes: 120,
        }),
        examCode: 'demo-f',
        showExamParam: true,
        openCourseCount: 2,
      })
    );
    const text = stripHtml(html);

    expect(extractElementTextByTestId(html, 'mock-briefing-format')).toBe('70 questions');
    expect(text).toContain('Timed mock exam');
    expect(text).toContain('120 min strict');
    expect(text.toLowerCase()).not.toContain('0 scenario');
    expect(text.toLowerCase()).not.toContain('scenario');
    expect(text).not.toContain('Cedarbrook Municipal Library');

    // Readiness note stays present and closed on non-cold-baseline flat Mock Exam 1 (#224)
    expect(html).toContain('data-testid="mock-readiness-warning"');
    const readinessOpenTag = html.match(/<details[^>]*data-testid="mock-readiness-warning"[^>]*>/)![0];
    expect(readinessOpenTag).not.toMatch(/\sopen(?:=|\s|>)/i);
    expect(text).toContain(
      'Circulation Loop Control & Stop Rules · Control when a lending loop runs or stops'
    );
    expect(text).toContain('Catalog Intake & Metadata Hygiene');
    expect(html).toContain('href="/topics/demof-topic-alpha?exam=demo-f"');
    expect(html).toContain('href="/mocks?exam=demo-f"');
  });

  it('keeps Architect Foundations scenario-based Format cell and singular scenario handling byte-for-byte unchanged', () => {
    const afHtml = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeBriefing({
          formId: 'mock-exam-2',
          stableFormId: 'mock-exam-2',
          title: 'Mock exam 2',
          displayOrder: 2,
          questionCount: 60,
          scenarioCount: 4,
          timeLimitMinutes: 120,
          readinessGaps: [
            {
              kind: 'open_review_flag',
              id: 'flag:1.1',
              label: 'Exam objective 1.1: Design and implement agentic loops',
              detail: 'Open review suggestion',
              href: '/topics/topic-1-1',
              domainId: 'd1',
              topicId: 'topic-1-1',
              taskStatementId: '1.1',
            },
          ],
        }),
      })
    );

    expect(extractElementTextByTestId(afHtml, 'mock-briefing-format')).toBe(
      '60 questions · 4 scenarios'
    );
    expect(stripHtml(afHtml)).toContain('Timed mock exam');
    expect(stripHtml(afHtml)).toContain('120 min strict');
    expect(stripHtml(afHtml)).toContain('Exam objective 1.1: Design and implement agentic loops');

    const singularHtml = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeBriefing({
          questionCount: 15,
          scenarioCount: 1,
          timeLimitMinutes: 45,
        }),
      })
    );
    expect(extractElementTextByTestId(singularHtml, 'mock-briefing-format')).toBe(
      '15 questions · 1 scenario'
    );
    expect(stripHtml(singularHtml)).toContain('45 min strict');
  });

  it('uses briefing.timeLimitMinutes dynamically in Tutor gate copy without altering 120-minute AF copy', () => {
    const flat90Html = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeBriefing({
          questionCount: 50,
          scenarioCount: 0,
          timeLimitMinutes: 90,
          timeLimitSeconds: 5400,
          unassistedPolicySummary:
            'This mock exam has 50 questions and a strict 90-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.',
          activeTutorTurn: {
            turnId: 'turn_1',
            sessionId: 'sess_1',
            lessonId: 'demof-lesson-own',
            startedAt: '2026-12-30T10:00:00.000Z',
          },
        }),
      })
    );
    expect(stripHtml(flat90Html)).toContain('your 90-minute timer will never start automatically');
    expect(stripHtml(flat90Html)).not.toContain('120-minute');
  });
});

describe('Issue #225 Part A — Flat Mock Exam Runner & Review (MockExamRunner)', () => {
  it.each([
    ['empty scenarios array', [] as AttemptScenarioDTO[]],
    ['omitted scenarios field', undefined],
  ])(
    'renders centered TopicTestRunner-width single column with zero Scenario chrome or General Items when %s',
    (_label, scenarios) => {
      const html = renderToStaticMarkup(
        React.createElement(MockExamRunner, {
          initialAttempt: makeFlatMockAttempt({ scenarios, itemCount: 8 }),
        })
      );
      const text = stripHtml(html);

      // Outer container uses styles.topic (matching TopicTestRunner) and NOT styles.mock
      const outerTag = html.match(/<div[^>]*data-testid="mock-exam-runner"[^>]*>/)![0];
      expect(outerTag).toContain(styles.topic);
      expect(outerTag).not.toContain(styles.mock);

      // Header inner container and <main> match TopicTestRunner's max-w-3xl px-5 sm:px-8 width
      const headerMatch = html.match(/<header[^>]*>([\s\S]*?)<\/header>/)!;
      expect(headerMatch[0]).toContain('max-w-3xl');
      expect(headerMatch[0]).toContain('px-5');
      expect(headerMatch[0]).toContain('sm:px-8');
      expect(headerMatch[0]).not.toContain('max-w-7xl');

      const mainTag = html.match(/<main[^>]*id="main-content"[^>]*>/)![0];
      expect(mainTag).toContain('max-w-3xl');
      expect(mainTag).toContain('px-5');
      expect(mainTag).toContain('sm:px-8');
      expect(mainTag).not.toContain('max-w-7xl');
      expect(mainTag).not.toContain('lg:grid-cols-12');

      // Sticky header subtitle is "Without the Tutor" without Scenario prefix
      expect(stripHtml(headerMatch[1])).toContain('Without the Tutor');
      expect(stripHtml(headerMatch[1])).not.toContain('Scenario');

      // Scenario chrome completely absent
      expect(html).not.toContain('data-testid="mock-scenario-pane"');
      expect(html).not.toContain('data-testid="mock-scenario-header-label"');
      expect(html).not.toContain('data-testid="mock-mobile-tabs"');
      expect(html).not.toContain('data-testid="mock-mobile-tab-scenario"');
      expect(html).not.toContain('data-testid="mock-mobile-tab-question"');
      expect(html).not.toContain('nav-scenario-group-');
      expect(html).not.toContain('role="tabpanel"');

      // Zero "General Items", zero "Scenario", zero "Item 1 of" eyebrow
      expect(text).not.toContain('General Items');
      expect(text).not.toContain('Scenario');
      expect(text).not.toMatch(/Item \d+ of \d+/);

      // Question heading shows ONLY "Question 1 of 8" beside Flag button
      expect(extractElementTextByTestId(html, 'question-counter')).toBe('Question 1 of 8');
      expect(html).toContain('data-testid="flag-toggle-button"');

      // Flat wrapped question navigator with All / Unanswered / Flagged and answered counter
      expect(html).toContain('data-testid="nav-flat-grid"');
      expect(text).toContain('All (8)');
      expect(text).toContain('Unanswered (6)');
      expect(text).toContain('Flagged (1)');
      expect(text).toContain('2/8 answered');
      for (let i = 0; i < 8; i += 1) {
        expect(html).toContain(`data-testid="nav-item-${i}"`);
      }

      // Timer, single save-status, single <h1>, zero TopNav
      expect(html).toContain('data-testid="mock-timer-display"');
      expect((html.match(/data-testid="save-status"/g) ?? []).length).toBe(1);
      expect((html.match(/<h1\b/gi) ?? []).length).toBe(1);
      expect(html).not.toContain('aria-label="Primary"');
    }
  );

  it('filters flat Question Navigator (Unanswered / Flagged / All) cleanly without Scenario headings', async () => {
    const harness = await mountMockRunnerWithHarness(makeFlatMockAttempt({ itemCount: 8 }));
    try {
      const flaggedFilter = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'nav-filter-flagged'
      )[0];
      expect(flaggedFilter).toBeDefined();
      (flaggedFilter.props.onClick as () => void)();
      harness.flush();

      const flatGridFlagged = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'nav-flat-grid'
      )[0];
      expect(flatGridFlagged).toBeDefined();
      const flaggedButtons = findElements(
        flatGridFlagged,
        (el) => typeof el.props['data-testid'] === 'string' && el.props['data-testid'].startsWith('nav-item-')
      );
      expect(flaggedButtons).toHaveLength(1);
      expect(flaggedButtons[0].props['data-testid']).toBe('nav-item-1');

      const unansweredFilter = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'nav-filter-unanswered'
      )[0];
      (unansweredFilter.props.onClick as () => void)();
      harness.flush();

      const flatGridUnanswered = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'nav-flat-grid'
      )[0];
      const unansweredButtons = findElements(
        flatGridUnanswered,
        (el) => typeof el.props['data-testid'] === 'string' && el.props['data-testid'].startsWith('nav-item-')
      );
      expect(unansweredButtons).toHaveLength(6);
      expect(
        findElements(
          harness.tree(),
          (el) =>
            typeof el.props['data-testid'] === 'string' &&
            el.props['data-testid'].startsWith('nav-scenario-group-')
        )
      ).toHaveLength(0);
    } finally {
      harness.cleanup();
    }
  });

  it('renders flat Review screen with exact intro copy, ONE flat jump grid, zero Scenario headings, and preserved counts & controls', async () => {
    const harness = await mountMockRunnerWithHarness(makeFlatMockAttempt({ itemCount: 8 }), {
      initialMode: 'review',
    });
    try {
      const tree = harness.tree();
      const mainEl = findElements(tree, (el) => el.type === 'main')[0];
      expect(String(mainEl.props.className)).toContain('max-w-3xl');
      expect(String(mainEl.props.className)).toContain('px-5');
      expect(String(mainEl.props.className)).toContain('sm:px-8');
      expect(String(mainEl.props.className)).not.toContain('max-w-7xl');

      const reviewSection = findElements(
        tree,
        (el) => el.props['data-testid'] === 'review-before-submit'
      )[0];
      expect(reviewSection).toBeDefined();

      const reviewText = extractTreeText(reviewSection);
      expect(reviewText).toContain('Review before submitting');
      expect(reviewText).toContain(
        'Check your progress before submitting. Blank questions are graded incorrect.'
      );
      expect(reviewText).not.toContain('across all four Scenarios');
      expect(reviewText).not.toContain('General Items');
      expect(reviewText).not.toContain('Scenario');

      const flatGrid = findElements(
        reviewSection,
        (el) => el.props['data-testid'] === 'review-flat-grid'
      )[0];
      expect(flatGrid).toBeDefined();
      expect(findElements(flatGrid, (el) => el.type === 'h2')).toHaveLength(0);
      expect(findElements(flatGrid, (el) => el.type === 'section')).toHaveLength(0);

      const jumpButtons = findElements(
        flatGrid,
        (el) =>
          typeof el.props['data-testid'] === 'string' &&
          el.props['data-testid'].startsWith('review-jump-')
      );
      expect(jumpButtons).toHaveLength(8);

      expect(
        extractTreeText(
          findElements(reviewSection, (el) => el.props['data-testid'] === 'review-answered-count')[0]
        )
      ).toBe('2');
      expect(
        extractTreeText(
          findElements(
            reviewSection,
            (el) => el.props['data-testid'] === 'review-unanswered-count'
          )[0]
        )
      ).toBe('6');
      expect(
        extractTreeText(
          findElements(reviewSection, (el) => el.props['data-testid'] === 'review-flagged-count')[0]
        )
      ).toBe('1');
      expect(
        findElements(reviewSection, (el) => el.props['data-testid'] === 'confirm-submit-button')
      ).toHaveLength(1);
      expect(
        findElements(reviewSection, (el) => el.props['data-testid'] === 'back-to-questions-button')
      ).toHaveLength(1);
    } finally {
      harness.cleanup();
    }
  });

  it('keeps Architect Foundations scenario-based MockExamRunner question and review screens byte-for-byte intact', async () => {
    const attempt = makeScenarioMockAttempt();
    const html = renderToStaticMarkup(
      React.createElement(MockExamRunner, { initialAttempt: attempt })
    );
    const text = stripHtml(html);

    const outerTag = html.match(/<div[^>]*data-testid="mock-exam-runner"[^>]*>/)![0];
    expect(outerTag).toContain(styles.mock);
    expect(outerTag).not.toContain(styles.topic);

    const mainTag = html.match(/<main[^>]*id="main-content"[^>]*>/)![0];
    expect(mainTag).toContain('max-w-7xl');
    expect(mainTag).toContain('lg:grid-cols-12');

    expect(html).toContain('data-testid="mock-scenario-pane"');
    expect(html).toContain('data-testid="mock-mobile-tabs"');
    expect(html).toContain('data-testid="mock-mobile-tab-scenario"');
    expect(html).toContain('data-testid="nav-scenario-group-mock1_s1"');
    expect(html).toContain('data-testid="nav-scenario-group-mock1_s4"');
    expect(html).not.toContain('data-testid="nav-flat-grid"');
    expect(text).toContain('Scenario 1 of 4 · Without the Tutor');
    expect(text).toContain('Scenario 1 · Item 1 of 2');

    const harness = await mountMockRunnerWithHarness(attempt, { initialMode: 'review' });
    try {
      const tree = harness.tree();
      const mainEl = findElements(tree, (el) => el.type === 'main')[0];
      expect(String(mainEl.props.className)).toContain('max-w-7xl');

      const reviewSection = findElements(
        tree,
        (el) => el.props['data-testid'] === 'review-before-submit'
      )[0];
      const reviewText = extractTreeText(reviewSection);
      expect(reviewText).toContain(
        'Check your progress across all four Scenarios before submitting. Blank questions are graded incorrect.'
      );
      expect(
        findElements(reviewSection, (el) => el.props['data-testid'] === 'review-flat-grid')
      ).toHaveLength(0);

      const h2Headings = findElements(reviewSection, (el) => el.type === 'h2').map((h) =>
        extractTreeText(h)
      );
      expect(h2Headings).toEqual([
        'Scenario 1: Customer Support Automation',
        'Scenario 2: Codebase Audit',
        'Scenario 3: CI Gatekeeper',
        'Scenario 4: Research Pipeline',
      ]);
    } finally {
      harness.cleanup();
    }
  });
});
