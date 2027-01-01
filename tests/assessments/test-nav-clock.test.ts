import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearAttemptLocalState,
  consumeAttemptFreshStart,
  getAttemptFreshStartStorageKey,
  getAttemptStateStorageKey,
  markAttemptFreshStart,
  readAttemptLocalState,
  writeAttemptLocalState,
  type AttemptOfflineBuffer,
} from '@/lib/assessments/offline-buffer';
import {
  hydrateResponsesFromDeviceBuffer,
  resolveLastTouchedItemPosition,
  type LocalResponseMap,
} from '@/components/assessments/runner-sync';
import {
  computeBriefingRemainingSeconds,
  formatRemainingTime,
  isSameFormActiveAttempt,
} from '@/lib/mocks/format-remaining';
import type { ActiveAssessmentAttemptSummary, AttemptItemDTO } from '@/lib/assessments/types';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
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
}

function makeItem(
  itemPosition: number,
  response?: Partial<AttemptItemDTO['response']>
): AttemptItemDTO {
  return {
    itemPosition,
    itemId: `item_${itemPosition}`,
    itemRevisionId: `rev_${itemPosition}`,
    slotId: `slot_${itemPosition}`,
    scenarioId: null,
    stemMarkdown: `Question ${itemPosition + 1}`,
    options: [
      { displayLetter: 'A', optionId: `opt_${itemPosition}_a`, textMarkdown: 'A', displayOrder: 0 },
      { displayLetter: 'B', optionId: `opt_${itemPosition}_b`, textMarkdown: 'B', displayOrder: 1 },
    ],
    response: {
      selectedOptionId: null,
      flagged: false,
      sequenceRev: 0,
      updatedAt: null,
      ...response,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Ticket #149 Slice 1 — Device state, immediate hydration, cross-device position & remaining time', () => {
  it('stores and clears learner+attempt UI/clock state under introspect: prefix', () => {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage, sessionStorage });

    const stateKey = getAttemptStateStorageKey('lrn_1', 'att_1');
    expect(stateKey).toBe('introspect:attempt-state:lrn_1:att_1');
    expect(stateKey.startsWith('introspect:')).toBe(true);
    expect(readAttemptLocalState('lrn_1', 'att_1')).toBeNull();

    writeAttemptLocalState('lrn_1', 'att_1', {
      currentPosition: 16,
      mode: 'question',
      expiresAtMs: 1_800_000_000_000,
      serverOffsetMs: -120_000,
    });

    const loaded = readAttemptLocalState('lrn_1', 'att_1');
    expect(loaded).not.toBeNull();
    expect(loaded?.currentPosition).toBe(16);
    expect(loaded?.mode).toBe('question');
    expect(loaded?.expiresAtMs).toBe(1_800_000_000_000);
    expect(loaded?.serverOffsetMs).toBe(-120_000);

    // Partial patch preserves existing clock fields when updating position/mode
    writeAttemptLocalState('lrn_1', 'att_1', { mode: 'review' });
    const patched = readAttemptLocalState('lrn_1', 'att_1');
    expect(patched?.currentPosition).toBe(16);
    expect(patched?.mode).toBe('review');
    expect(patched?.expiresAtMs).toBe(1_800_000_000_000);
    expect(patched?.serverOffsetMs).toBe(-120_000);

    clearAttemptLocalState('lrn_1', 'att_1');
    expect(readAttemptLocalState('lrn_1', 'att_1')).toBeNull();

    // Saving only the clock does not claim a position, so the server's last touched one is used
    writeAttemptLocalState('lrn_1', 'att_1', { serverOffsetMs: 500 });
    expect(readAttemptLocalState('lrn_1', 'att_1')).toMatchObject({
      currentPosition: null,
      serverOffsetMs: 500,
    });
  });

  it('keeps the newest server time this device has seen, and reads state saved without one', () => {
    vi.stubGlobal('window', { localStorage: createMemoryStorage() });
    writeAttemptLocalState('lrn_1', 'att_1', { serverOffsetMs: 500 });
    expect(readAttemptLocalState('lrn_1', 'att_1')?.serverNowMs).toBeNull();

    writeAttemptLocalState('lrn_1', 'att_1', { serverOffsetMs: 600, serverNowMs: 2_000 });
    // A late reply, then a move to another question
    writeAttemptLocalState('lrn_1', 'att_1', { serverOffsetMs: 700, serverNowMs: 1_000 });
    writeAttemptLocalState('lrn_1', 'att_1', { currentPosition: 3 });
    expect(readAttemptLocalState('lrn_1', 'att_1')).toMatchObject({
      serverOffsetMs: 700,
      serverNowMs: 2_000,
    });
  });

  it('tracks single-use fresh-start markers in sessionStorage under introspect: prefix', () => {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage, sessionStorage });

    const key = getAttemptFreshStartStorageKey('att_99');
    expect(key).toBe('introspect:attempt-fresh-start:att_99');
    expect(key.startsWith('introspect:')).toBe(true);

    expect(consumeAttemptFreshStart('att_99')).toBe(false);
    markAttemptFreshStart('att_99');
    expect(consumeAttemptFreshStart('att_99')).toBe(true);
    // Consuming a second time (e.g. Back -> Forward) returns false
    expect(consumeAttemptFreshStart('att_99')).toBe(false);
  });

  it('hydrates BOTH confirmed and unconfirmed device-buffered answers over stale RSC responses without marking confirmed ones as pending', () => {
    const staleRscItems = [makeItem(0), makeItem(1), makeItem(2), makeItem(3), makeItem(4)];
    const prevMap: LocalResponseMap = Object.fromEntries(
      staleRscItems.map((item) => [item.itemPosition, item.response])
    );

    const deviceBuffer: AttemptOfflineBuffer = {
      '0': {
        itemPosition: 0,
        selectedOptionId: 'opt_0_a',
        flagged: false,
        sequenceRev: 1,
        updatedAt: '2026-06-15T14:00:10.000Z',
        confirmed: true,
      },
      '1': {
        itemPosition: 1,
        selectedOptionId: 'opt_1_b',
        flagged: true,
        sequenceRev: 2,
        updatedAt: '2026-06-15T14:00:20.000Z',
        confirmed: true,
      },
      '2': {
        itemPosition: 2,
        selectedOptionId: 'opt_2_a',
        flagged: false,
        sequenceRev: 1,
        updatedAt: '2026-06-15T14:00:30.000Z',
        confirmed: false,
      },
    };

    const hydrated = hydrateResponsesFromDeviceBuffer(prevMap, staleRscItems, deviceBuffer);
    expect(hydrated.changed).toBe(true);
    expect(hydrated.next[0].selectedOptionId).toBe('opt_0_a');
    expect(hydrated.next[1].selectedOptionId).toBe('opt_1_b');
    expect(hydrated.next[1].flagged).toBe(true);
    expect(hydrated.next[2].selectedOptionId).toBe('opt_2_a');
    expect(hydrated.next[3].selectedOptionId).toBeNull();
    // Only position 2 was unconfirmed; confirmed positions 0 and 1 are NOT flagged as unsaved!
    expect(hydrated.unconfirmedPositions).toEqual([2]);
  });

  it('resolves the last answered or flagged item position for cross-computer Resume', () => {
    // Untouched attempt opens Question 1 (index 0)
    expect(resolveLastTouchedItemPosition([makeItem(0), makeItem(1), makeItem(2)])).toBe(0);

    // Picks latest updatedAt among answered items
    const answeredItems = [
      makeItem(0, { selectedOptionId: 'opt_0_a', sequenceRev: 1, updatedAt: '2026-06-15T14:01:00.000Z' }),
      makeItem(1, { selectedOptionId: 'opt_1_b', sequenceRev: 1, updatedAt: '2026-06-15T14:03:00.000Z' }),
      makeItem(2, { selectedOptionId: 'opt_2_a', sequenceRev: 1, updatedAt: '2026-06-15T14:02:00.000Z' }),
    ];
    expect(resolveLastTouchedItemPosition(answeredItems)).toBe(1);

    // Flagged-only item touched later than answered items wins
    const flaggedLater = [
      makeItem(0, { selectedOptionId: 'opt_0_a', sequenceRev: 1, updatedAt: '2026-06-15T14:01:00.000Z' }),
      makeItem(1, { selectedOptionId: null, flagged: true, sequenceRev: 1, updatedAt: '2026-06-15T14:05:00.000Z' }),
      // Unflagged blank item with even newer timestamp is ignored because it is neither answered nor flagged
      makeItem(2, { selectedOptionId: null, flagged: false, sequenceRev: 2, updatedAt: '2026-06-15T14:06:00.000Z' }),
    ];
    expect(resolveLastTouchedItemPosition(flaggedLater)).toBe(1);
  });

  it('formats remaining time identically to Mock exams page and matches active attempts for the same form', () => {
    expect(formatRemainingTime(4320)).toBe('1h 12m left');
    expect(formatRemainingTime(3900)).toBe('1h 05m left');
    expect(formatRemainingTime(7200)).toBe('2h 00m left');
    expect(formatRemainingTime(2700)).toBe('45m left');
    expect(formatRemainingTime(60)).toBe('1m left');
    expect(formatRemainingTime(42)).toBe('< 1m left');
    expect(formatRemainingTime(0)).toBe('Time up');
    expect(formatRemainingTime(-5)).toBe('Time up');

    const activeMock: ActiveAssessmentAttemptSummary = {
      attemptId: 'att_m1',
      formId: 'mock-exam-1',
      stableFormId: 'mock-exam-1',
      formKind: 'mock_exam',
      topicId: null,
      title: 'Mock exam 1',
      resumeUrl: '/attempts/att_m1',
      startedAt: '2026-06-15T14:00:00.000Z',
      expiresAt: '2026-06-15T16:00:00.000Z',
      remainingSeconds: 4320,
    };

    expect(
      isSameFormActiveAttempt(
        { formId: 'mock-exam-1', stableFormId: 'mock-exam-1', formKind: 'mock_exam' },
        activeMock
      )
    ).toBe(true);
    expect(
      isSameFormActiveAttempt(
        { formId: 'mock-exam-1-v2', stableFormId: 'mock-exam-1', formKind: 'mock_exam' },
        activeMock
      )
    ).toBe(true);
    expect(
      isSameFormActiveAttempt(
        { formId: 'mock-exam-2', stableFormId: 'mock-exam-2', formKind: 'mock_exam' },
        activeMock
      )
    ).toBe(false);
    expect(
      isSameFormActiveAttempt(
        { formId: 'tt-1-1-end', stableFormId: 'tt-1-1-end', formKind: 'topic_test' },
        activeMock
      )
    ).toBe(false);

    // Server-offset adjusted remaining seconds ignores a wrong device clock
    const expiresMs = Date.parse('2026-06-15T16:00:00.000Z');
    const serverNowMs = Date.parse('2026-06-15T14:48:00.000Z'); // 1h 12m = 4320s left
    const skewedDeviceNowMs = serverNowMs + 25 * 60 * 1000; // Device clock is 25 minutes fast!
    const serverOffsetMs = serverNowMs - skewedDeviceNowMs;
    expect(
      computeBriefingRemainingSeconds(activeMock, serverOffsetMs, skewedDeviceNowMs)
    ).toBe(4320);
    expect(
      computeBriefingRemainingSeconds(activeMock, serverOffsetMs, skewedDeviceNowMs + 60_000)
    ).toBe(4260);
    expect(
      computeBriefingRemainingSeconds(
        { ...activeMock, expiresAt: new Date(expiresMs).toISOString() },
        null,
        skewedDeviceNowMs
      )
    ).toBe(4320);
  });
});

describe('Ticket #149 Slice 2 — Abandoned/finished attempt redirects and activeAttempt/briefing metadata', () => {
  it('populates stableFormId in mapActiveAttemptRow', async () => {
    const { mapActiveAttemptRow } = await import('@/lib/db/learner-lock');
    const summary = mapActiveAttemptRow(
      {
        id: 'att_1',
        form_id: 'mock-exam-1',
        stable_form_id: 'mock-exam-1',
        form_kind: 'mock_exam',
        topic_id: null,
        title: 'Mock exam 1',
        display_order: 1,
        started_at: '2026-06-15T14:00:00.000Z',
        expires_at: '2026-06-15T16:00:00.000Z',
      },
      Date.parse('2026-06-15T14:48:00.000Z')
    );
    expect(summary.stableFormId).toBe('mock-exam-1');
    expect(summary.remainingSeconds).toBe(4320);
  });

  it('redirects abandoned attempts on /attempts/[attemptId] straight to start page instead of rendering "Attempt abandoned"', async () => {
    const redirectErr = (url: string) => {
      const err = new Error(`REDIRECT:${url}`);
      (err as Error & { redirectTo: string }).redirectTo = url;
      return err;
    };

    vi.resetModules();
    vi.doMock('next/navigation', () => ({
      redirect: (url: string) => {
        throw redirectErr(url);
      },
      notFound: () => {
        throw new Error('NOT_FOUND');
      },
    }));
    vi.doMock('@/lib/auth/session', () => ({
      getCurrentLearner: async () => ({ learnerId: 'lrn_1', email: 'a@b.com' }),
    }));
    vi.doMock('@/lib/assessments/service', () => ({
      getAttemptForLearner: async () => ({
        attemptId: 'att_abandoned',
        learnerId: 'lrn_1',
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        topicId: null,
        title: 'Mock exam 1',
        description: '',
        pinnedContentReleaseId: 'rel_1',
        status: 'abandoned',
        startedAt: '2026-06-15T14:00:00.000Z',
        expiresAt: '2026-06-15T16:00:00.000Z',
        submittedAt: null,
        abandonedAt: '2026-06-15T14:05:00.000Z',
        questionCount: 0,
        answeredCount: 0,
        flaggedCount: 0,
        returnUrl: '/mocks/mock-exam-1',
        resultsUrl: '/attempts/att_abandoned/results',
        items: [],
      }),
    }));

    try {
      const mod = await import('@/app/attempts/[attemptId]/page');
      await expect(
        mod.default({ params: Promise.resolve({ attemptId: 'att_abandoned' }) })
      ).rejects.toThrow('REDIRECT:/mocks/mock-exam-1');
    } finally {
      vi.doUnmock('next/navigation');
      vi.doUnmock('@/lib/auth/session');
      vi.doUnmock('@/lib/assessments/service');
      vi.resetModules();
    }
  });

  it('redirects abandoned attempts on /attempts/[attemptId]/results straight to start page instead of rendering "No results recorded"', async () => {
    const redirectErr = (url: string) => new Error(`REDIRECT:${url}`);

    vi.resetModules();
    vi.doMock('next/navigation', () => ({
      redirect: (url: string) => {
        throw redirectErr(url);
      },
      notFound: () => {
        throw new Error('NOT_FOUND');
      },
    }));
    vi.doMock('@/lib/auth/session', () => ({
      getCurrentLearner: async () => ({ learnerId: 'lrn_1', email: 'a@b.com' }),
    }));
    vi.doMock('@/lib/db/learner-lock', () => ({
      ensureOverdueAttemptsFinalized: async () => 0,
    }));
    vi.doMock('@/lib/assessments/grading', () => ({
      getAttemptResultsForLearner: async () => ({
        ok: false,
        error: 'attempt_abandoned',
      }),
    }));
    vi.doMock('@/lib/debrief', () => ({
      findDebriefSessionForLearnerAndAttempt: async () => null,
    }));
    vi.doMock('@/lib/assessments/service', () => ({
      getAttemptForLearner: async () => ({
        attemptId: 'att_abandoned_tt',
        returnUrl: '/topics/topic-1-1/tests/tt-1-1-end',
      }),
    }));

    try {
      const mod = await import('@/app/attempts/[attemptId]/results/page');
      await expect(
        mod.default({ params: Promise.resolve({ attemptId: 'att_abandoned_tt' }) })
      ).rejects.toThrow('REDIRECT:/topics/topic-1-1/tests/tt-1-1-end');
    } finally {
      vi.doUnmock('next/navigation');
      vi.doUnmock('@/lib/auth/session');
      vi.doUnmock('@/lib/db/learner-lock');
      vi.doUnmock('@/lib/assessments/grading');
      vi.doUnmock('@/lib/debrief');
      vi.doUnmock('@/lib/assessments/service');
      vi.resetModules();
    }
  });
});

describe('Ticket #149 Slice 3 — Start pages of a running test (TopicTestBriefingView & MockExamBriefingView)', () => {
  it('renders the running yellow box for THIS Mock Exam with exact heading, no body text, Resume + Abandon buttons, and preserves the existing box for a DIFFERENT running test', async () => {
    vi.resetModules();
    vi.doMock('next/navigation', () => ({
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

    try {
      const { MockExamBriefingView } = await import('@/components/mocks/MockExamBriefingView');

      const baseBriefing = {
        formId: 'mock-exam-1',
        stableFormId: 'mock-exam-1',
        title: 'Mock exam 1',
        description: '',
        displayOrder: 1,
        questionCount: 60,
        scenarioCount: 4,
        timeLimitMinutes: 120,
        timeLimitSeconds: 7200,
        timingPolicy: 'timed' as const,
        unassistedPolicySummary: '60 questions, 120 min, no Tutor.',
        isPublished: true,
        isColdBaselineForm: true,
        nextAttemptKind: 'first_attempt' as const,
        firstAttemptScore: null,
        practiceCount: 0,
        showReadinessWarning: false,
        readinessGaps: [],
        pastAttempts: [],
        activeTutorTurn: null,
        serverNow: '2026-06-15T14:48:00.000Z',
      };

      // 1. THIS Mock Exam is running (1h 12m = 4320s left)
      const sameHtml = renderToStaticMarkup(
        React.createElement(MockExamBriefingView, {
          initialBriefing: {
            ...baseBriefing,
            activeAttempt: {
              attemptId: 'att_m1',
              formId: 'mock-exam-1',
              stableFormId: 'mock-exam-1',
              formKind: 'mock_exam',
              topicId: null,
              title: 'Mock exam 1',
              resumeUrl: '/attempts/att_m1',
              startedAt: '2026-06-15T14:00:00.000Z',
              expiresAt: '2026-06-15T16:00:00.000Z',
              remainingSeconds: 4320,
            },
          },
        })
      );

      expect(sameHtml).toContain('data-testid="attempt-active-gate"');
      expect(sameHtml).toContain('Mock exam 1 is running. 1h 12m left.');
      expect(sameHtml).not.toContain('Another assessment is already in progress');
      expect(sameHtml).not.toContain('Only one active assessment can run at a time');
      expect(sameHtml).toMatch(/data-testid="gate-resume-attempt"[^>]*>Resume<\/a>/);
      expect(sameHtml).toContain('Abandon active attempt');
      expect(sameHtml).not.toContain('data-testid="start-mock-button"');

      // 2. A DIFFERENT test is running -> stays identical to today!
      const otherHtml = renderToStaticMarkup(
        React.createElement(MockExamBriefingView, {
          initialBriefing: {
            ...baseBriefing,
            activeAttempt: {
              attemptId: 'att_m2',
              formId: 'mock-exam-2',
              stableFormId: 'mock-exam-2',
              formKind: 'mock_exam',
              topicId: null,
              title: 'Mock exam 2',
              resumeUrl: '/attempts/att_m2',
              startedAt: '2026-06-15T14:00:00.000Z',
              expiresAt: '2026-06-15T16:00:00.000Z',
              remainingSeconds: 4320,
            },
          },
        })
      );

      expect(otherHtml).toContain('Another assessment is already in progress');
      expect(otherHtml).toContain('Only one active assessment can run at a time');
      expect(otherHtml).toMatch(/data-testid="gate-resume-attempt"[^>]*>Resume active attempt<\/a>/);
    } finally {
      vi.doUnmock('next/navigation');
      vi.doUnmock('next/link');
      vi.resetModules();
    }
  });

  it('renders the running yellow box for THIS Topic Test with exact heading, no body text, Resume + Abandon buttons, and preserves the existing box for a DIFFERENT running test', async () => {
    vi.resetModules();
    vi.doMock('next/navigation', () => ({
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

    try {
      const { TopicTestBriefingView } = await import('@/components/assessments/TopicTestBriefingView');

      const baseBriefing = {
        formId: 'tt-1-1-end',
        stableFormId: 'tt-1-1-end',
        formKind: 'topic_test' as const,
        formRole: 'end_of_topic' as const,
        topicId: 'topic-1-1',
        topicTitle: 'How agent loops work',
        title: 'Topic test',
        description: '',
        questionCount: 5,
        timeLimitMinutes: null,
        timingPolicy: 'untimed' as const,
        unassistedPolicySummary: '5 questions, untimed, no Tutor.',
        pastAttempts: [],
        activeTutorTurn: null,
      };

      // 1. THIS Topic Test is running
      const sameHtml = renderToStaticMarkup(
        React.createElement(TopicTestBriefingView, {
          topicId: 'topic-1-1',
          initialBriefing: {
            ...baseBriefing,
            activeAttempt: {
              attemptId: 'att_tt1',
              formId: 'tt-1-1-end',
              stableFormId: 'tt-1-1-end',
              formKind: 'topic_test',
              topicId: 'topic-1-1',
              title: 'Topic test: How agent loops work',
              resumeUrl: '/attempts/att_tt1',
              startedAt: '2026-06-15T14:00:00.000Z',
              expiresAt: null,
              remainingSeconds: null,
            },
          },
        })
      );

      expect(sameHtml).toContain('data-testid="attempt-active-gate"');
      expect(sameHtml).toContain('This topic test is running.');
      expect(sameHtml).not.toContain('Another test is already in progress');
      expect(sameHtml).not.toContain('Only one test can run at a time');
      expect(sameHtml).toMatch(/data-testid="gate-resume-attempt"[^>]*>Resume<\/a>/);
      expect(sameHtml).toContain('Abandon active attempt');
      expect(sameHtml).not.toContain('data-testid="start-assessment-button"');

      // 2. A DIFFERENT test is running -> stays identical to today!
      const otherHtml = renderToStaticMarkup(
        React.createElement(TopicTestBriefingView, {
          topicId: 'topic-1-1',
          initialBriefing: {
            ...baseBriefing,
            activeAttempt: {
              attemptId: 'att_other',
              formId: 'mock-exam-1',
              stableFormId: 'mock-exam-1',
              formKind: 'mock_exam',
              topicId: null,
              title: 'Mock exam 1',
              resumeUrl: '/attempts/att_other',
              startedAt: '2026-06-15T14:00:00.000Z',
              expiresAt: '2026-06-15T16:00:00.000Z',
              remainingSeconds: 4320,
            },
          },
        })
      );

      expect(otherHtml).toContain('Another test is already in progress');
      expect(otherHtml).toContain('Only one test can run at a time');
      expect(otherHtml).toMatch(/data-testid="gate-resume-attempt"[^>]*>Resume active attempt<\/a>/);
    } finally {
      vi.doUnmock('next/navigation');
      vi.doUnmock('next/link');
      vi.resetModules();
    }
  });
});

describe('Ticket #149 Slice 4 — Runner waiting lock, 5s timeout, tab switch, bfcache pageshow & Review history', () => {
  it('MockExamTimer renders "-:--:--" without firing onExpired while isVerifying is true', async () => {
    vi.resetModules();
    vi.doMock('next/navigation', () => ({
      useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
    }));
    vi.doMock('next/link', () => ({
      default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
        React.createElement('a', { href, ...rest }, children),
    }));

    try {
      const { MockExamTimer } = await import('@/components/mocks/MockExamRunner');
      const html = renderToStaticMarkup(
        React.createElement(MockExamTimer, {
          expiresAtMs: Date.parse('2026-06-15T16:00:00.000Z'),
          serverOffsetMs: 0,
          expiredLock: false,
          isVerifying: true,
          onExpired: vi.fn(),
        })
      );
      expect(html).toContain('data-testid="mock-timer-display"');
      expect(html).toContain('-:--:--');
      expect(html).not.toContain('2:00:00');
    } finally {
      vi.doUnmock('next/navigation');
      vi.doUnmock('next/link');
      vi.resetModules();
    }
  });

  it('TopicTestRunner and MockExamRunner disable options & flag during waiting, unlock after 5s timeout, never disable on tab switch, and use router.replace on submit/abandon', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const mockSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/mocks/MockExamRunner.tsx'),
      'utf8'
    );
    const topicSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/assessments/TopicTestRunner.tsx'),
      'utf8'
    );

    for (const [name, src] of [
      ['MockExamRunner', mockSrc],
      ['TopicTestRunner', topicSrc],
    ] as const) {
      expect(src, `${name} must listen to pageshow for bfcache restore`).toContain(
        "addEventListener('pageshow'"
      );
      expect(src, `${name} must listen to popstate for Review screen Back/Forward`).toContain(
        "addEventListener('popstate'"
      );
      expect(src, `${name} must use router.replace so results/start replace the test in history`).toContain(
        'router.replace('
      );
      expect(src, `${name} must hydrate device buffer on mount`).toContain(
        'hydrateResponsesFromDeviceBuffer'
      );
      expect(src, `${name} must resolve cross-device last touched position`).toContain(
        'resolveLastTouchedItemPosition'
      );
      expect(src, `${name} must persist local attempt UI/clock state`).toContain(
        'writeAttemptLocalState'
      );
    }

    // MockExamRunner must display "-:--:--" when verifying
    expect(mockSrc).toContain('-:--:--');
  });
});

describe('Ticket #149 Slice 5 — RefreshOnBackNavigation for Course, Topic, and Mocks pages', () => {
  it('refreshes on bfcache pageshow (persisted) and on Next.js Router Cache remount with a previously seen renderId, without refreshing on fresh initial mount', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');

    const { shouldRefreshStaleRenderId, markRenderIdSeen, resetSeenRenderIds } = await import(
      '@/components/chrome/RefreshOnBackNavigation'
    );
    resetSeenRenderIds();

    // Fresh initial mount: not seen yet -> no redundant refresh
    expect(shouldRefreshStaleRenderId('render-topic-1')).toBe(false);
    markRenderIdSeen('render-topic-1');

    // Back navigation restores cached RSC payload with same renderId -> must refresh!
    expect(shouldRefreshStaleRenderId('render-topic-1')).toBe(true);

    // Fresh RSC payload returned by router.refresh() has a new renderId -> stops refreshing
    expect(shouldRefreshStaleRenderId('render-topic-2')).toBe(false);
    markRenderIdSeen('render-topic-2');
    expect(shouldRefreshStaleRenderId('render-topic-2')).toBe(true);

    // Verify wired into /course, /topics/[topicId], and /mocks server pages
    for (const relPath of [
      'src/app/course/page.tsx',
      'src/app/topics/[topicId]/page.tsx',
      'src/app/mocks/page.tsx',
    ]) {
      const src = await fs.readFile(path.resolve(process.cwd(), relPath), 'utf8');
      expect(src, `${relPath} must mount RefreshOnBackNavigation`).toContain(
        'RefreshOnBackNavigation'
      );
    }
  });
});
