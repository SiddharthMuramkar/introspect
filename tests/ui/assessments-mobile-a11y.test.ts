import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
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
  getAttemptBufferStorageKey,
  readAttemptOfflineBuffer,
  writeAttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import { LandingPage } from '@/components/landing/LandingPage';
import { LandingLessonPreview } from '@/components/landing/LandingLessonPreview';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';
import { TopicTestRunner } from '@/components/assessments/TopicTestRunner';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import TopicNotFoundPage from '@/app/topics/[topicId]/not-found';
import type { CourseHomeDTO, TopicDetailDTO } from '@/lib/course/home-service';
import type {
  ActiveAttemptDetailDTO,
  AssessmentBriefingDTO,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import type { MockExamBriefingDTO, MockExamIndexDTO, MockResultMetadataDTO } from '@/lib/mocks/types';

function installMockLocalStorage() {
  const store = new Map<string, string>();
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
  vi.stubGlobal('window', { localStorage: localStorageMock });
  return { store, localStorageMock };
}

describe('Slice 1 — offline-buffer guard, client-error sanitizer, globals.css, and route loading skeletons', () => {
  beforeEach(() => {
    installMockLocalStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('multi-tab-races-F4: rejects unconfirmed offline-buffer overwrite at equal sequenceRev when an entry is already confirmed', () => {
    const learnerId = 'learner_1';
    const attemptId = 'att_1';

    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: 'opt_A',
      flagged: false,
      sequenceRev: 1,
      updatedAt: '2026-12-25T10:00:00.000Z',
      confirmed: true,
    });

    // Tab 2 tries to write an unconfirmed flag toggle at the same rev=1 with null selectedOptionId
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: null,
      flagged: true,
      sequenceRev: 1,
      updatedAt: '2026-12-25T10:00:01.000Z',
      confirmed: false,
    });

    const afterUnconfirmed = readAttemptOfflineBuffer(learnerId, attemptId)['0'];
    expect(afterUnconfirmed).toMatchObject({
      selectedOptionId: 'opt_A',
      flagged: false,
      sequenceRev: 1,
      confirmed: true,
    });

    // Server authoritative confirmed overwrite at equal rev=1 IS allowed (stale PUT recovery)
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: 'opt_B',
      flagged: true,
      sequenceRev: 1,
      updatedAt: '2026-12-25T10:00:02.000Z',
      confirmed: true,
    });
    expect(readAttemptOfflineBuffer(learnerId, attemptId)['0']).toMatchObject({
      selectedOptionId: 'opt_B',
      flagged: true,
      sequenceRev: 1,
      confirmed: true,
    });
    expect(getAttemptBufferStorageKey(learnerId, attemptId)).toBe('introspect:attempt:learner_1:att_1');
  });

  it('loading-error-states-F1: extractClientErrorMessage safely extracts strings from flat and nested edge/WAF error payloads', async () => {
    const modPath = '@/lib/http/client-error';
    const { extractClientErrorMessage } = (await import(modPath)) as {
      extractClientErrorMessage: (body: unknown, fallback: string, status?: number) => string;
    };

    expect(extractClientErrorMessage({ message: '  Custom message  ' }, 'Fallback')).toBe(
      'Custom message'
    );
    expect(extractClientErrorMessage({ error: 'Plain error string' }, 'Fallback')).toBe(
      'Plain error string'
    );
    expect(
      extractClientErrorMessage(
        { error: { code: 'RATE_LIMITED', message: 'Upstream limit hit' } },
        'Fallback',
        429
      )
    ).toBe('Upstream limit hit');
    // Object error without nested message must never return an object or "[object Object]"
    const nestedNoMsg = extractClientErrorMessage(
      { error: { code: 'WAF_BLOCKED' } },
      'Fallback copy',
      429
    );
    expect(typeof nestedNoMsg).toBe('string');
    expect(nestedNoMsg).not.toContain('[object Object]');
    expect(nestedNoMsg.toLowerCase()).toContain('too many requests');

    expect(
      extractClientErrorMessage({ error: { code: 'BAD_GATEWAY' } }, 'Fallback copy', 502)
    ).toBe('Fallback copy');
    expect(extractClientErrorMessage(null, 'Fallback copy', 500)).toBe('Fallback copy');
  });

  it('accessibility-F7, accessibility-F9, mobile-390px-F6: globals.css supports aria-selected tabs, 3:1 field borders, 4.5:1 bad-on-hover contrast, and 44px mobile touch targets without enlarging inline citation-pill', async () => {
    const css = await fs.readFile(path.resolve(process.cwd(), 'src/app/globals.css'), 'utf8');

    // F7: .tab must match both aria-selected="true" and aria-pressed="true"
    expect(css).toMatch(
      /\.tab:is\(\s*\[aria-selected="true"\]\s*,\s*\[aria-pressed="true"\]\s*\)|\.tab:is\(\s*\[aria-pressed="true"\]\s*,\s*\[aria-selected="true"\]\s*\)/
    );
    expect(css).not.toMatch(/\.tab\[aria-pressed="true"\]\s*\{/);

    // F9: .field border >= 3:1 (var(--color-line-strong) = #636c7c) and .btn-secondary:hover >= 4.5:1 with --color-bad (var(--color-raised-hover) = #242934)
    expect(css).toMatch(/--color-line-strong:\s*#636c7c;/);
    expect(css).toMatch(/--color-raised-hover:\s*#242934;/);
    expect(css).toMatch(/\.field\s*\{[^}]*border:\s*1px solid var\(--color-line-strong\);/s);
    expect(css).toMatch(/\.btn-secondary:hover\s*\{[^}]*background-color:\s*var\(--color-raised-hover\);/s);

    // mobile-390px-F6: 44px (2.75rem) mobile touch targets for primary/secondary, quiet, lesson-menu-item
    expect(css).toMatch(/\.btn-primary,\s*\.btn-secondary\s*\{[^}]*min-height:\s*2\.75rem;/s);
    expect(css).toMatch(/\.btn-quiet\s*\{[^}]*min-height:\s*2\.75rem;/s);
    expect(css).toMatch(/\.lesson-menu-item\s*\{[^}]*min-height:\s*2\.75rem;/s);

    // Guardrail: .citation-pill must NOT be enlarged globally to 2.5rem/40px
    const citationMatch = css.match(/\.citation-pill\s*\{([^}]*)\}/s);
    expect(citationMatch).not.toBeNull();
    expect(citationMatch![1]).not.toMatch(/min-height:\s*(?:2\.5|2\.75)rem/);
  });
});

function makeMinimalMastery() {
  return {
    band: 'not_started' as const,
    bandLabel: 'Not started',
    accuracyPct: null,
    correctSlots: 0,
    coveredSlots: 0,
    requiredSlots: 4,
    allRequiredSlotsCovered: false,
    meetsThreshold: false,
  };
}

describe('Slice 2 — Landing, PlainMarkdown, ActiveMockCountdown, Course & Briefing views', () => {
  it('mobile-390px-F7 & accessibility-F5: LandingLessonPreview has mobile touch targets and always-mounted polite live status region', () => {
    const html = renderToStaticMarkup(React.createElement(LandingLessonPreview));

    expect(html).toContain('data-testid="landing-lesson-preview"');
    expect(html).toContain('min-h-11');
    // Live status region must exist in initial render BEFORE any question is clicked
    expect(html).toMatch(/role="status"[^>]*aria-live="polite"|aria-live="polite"[^>]*role="status"/);
  });

  it('accessibility-F2 & bundle-render-speed-F8: PlainMarkdown adds tabIndex={0} to fenced code blocks and is wrapped in React.memo', () => {
    const html = renderToStaticMarkup(
      React.createElement(PlainMarkdown, {
        text: 'Intro\n\n```ts\nconst longLine = "example";\n```',
      })
    );
    expect(html).toMatch(/<pre[^>]*tabindex="0"[^>]*class="code-block"|<pre[^>]*class="code-block"[^>]*tabindex="0"/i);
    expect((PlainMarkdown as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for('react.memo')
    );
  });

  it('PlainMarkdown keeps indented bullets inside the bullet above them', () => {
    const html = renderToStaticMarkup(
      React.createElement(PlainMarkdown, {
        text: '- Refunds\n  - Under $50: automatic\n  - Over $50: ask a person\n- Returns',
      })
    );
    expect(html.match(/<ul/g)).toHaveLength(2);
    const firstRule = html.slice(html.indexOf('Refunds'), html.indexOf('Returns'));
    expect(firstRule).toMatch(/<ul[^>]*>.*Under \$50: automatic.*Over \$50: ask a person.*<\/ul><\/li>/s);
  });

  it('mastery-grading-F5: ActiveMockCountdown resyncs serverNow offset and retries expiry refresh with bounded 2s x 5 cap', async () => {
    const mod = (await import('@/components/course/ActiveMockCountdown')) as {
      computeCountdownRemainingSeconds?: (expiresMs: number, offsetMs: number, nowMs: number) => number;
      nextExpiryRefreshAction?: (params: {
        remainingSeconds: number;
        attemptCount: number;
        lastRefreshAtMs: number | null;
        nowMs: number;
      }) => { shouldRefresh: boolean; nextAttemptCount: number; nextLastRefreshAtMs: number | null };
    };

    expect(typeof mod.computeCountdownRemainingSeconds).toBe('function');
    expect(typeof mod.nextExpiryRefreshAction).toBe('function');

    // Immediate refresh on hitting 0
    const r1 = mod.nextExpiryRefreshAction!({
      remainingSeconds: 0,
      attemptCount: 0,
      lastRefreshAtMs: null,
      nowMs: 10_000,
    });
    expect(r1).toEqual({ shouldRefresh: true, nextAttemptCount: 1, nextLastRefreshAtMs: 10_000 });

    // Too soon (1s later) -> skip
    const rTooSoon = mod.nextExpiryRefreshAction!({
      remainingSeconds: 0,
      attemptCount: 1,
      lastRefreshAtMs: 10_000,
      nowMs: 11_000,
    });
    expect(rTooSoon.shouldRefresh).toBe(false);

    // 2s later -> retry
    const r2 = mod.nextExpiryRefreshAction!({
      remainingSeconds: 0,
      attemptCount: 1,
      lastRefreshAtMs: 10_000,
      nowMs: 12_000,
    });
    expect(r2).toEqual({ shouldRefresh: true, nextAttemptCount: 2, nextLastRefreshAtMs: 12_000 });

    // At cap (5 attempts) -> stop retrying
    const rCapped = mod.nextExpiryRefreshAction!({
      remainingSeconds: 0,
      attemptCount: 5,
      lastRefreshAtMs: 18_000,
      nowMs: 30_000,
    });
    expect(rCapped.shouldRefresh).toBe(false);

    // Updated serverNow restores remainingSeconds > 0 -> resets counter
    const rReset = mod.nextExpiryRefreshAction!({
      remainingSeconds: 12,
      attemptCount: 3,
      lastRefreshAtMs: 14_000,
      nowMs: 15_000,
    });
    expect(rReset).toEqual({ shouldRefresh: false, nextAttemptCount: 0, nextLastRefreshAtMs: null });
  });

  it('accessibility-F10 & mobile-390px-F6: Course, Landing, and Briefing pages all render <main id="main-content" tabIndex={-1}> and CourseHome lesson links have mobile touch target height', async () => {
    const courseData: CourseHomeDTO = {
      learnerId: 'learner_1',
      contentReleaseId: 'rel_1',
      serverNow: '2026-12-25T10:00:00.000Z',
      activeAttempt: null,
      course: {
        courseId: 'ccar-f',
        title: 'Claude Certified Architect – Foundations',
        examCode: 'CCAR-F',
        examGuideVersion: '1.2',
        summary: 'Course summary',
      },
      primaryAction: {
        kind: 'start_lesson',
        isBrandNewLearner: true,
        label: 'Start here',
        headline: 'How an agent knows when to stop',
        description: 'Lesson 1 of 1 · Agentic Loops',
        ctaLabel: 'Start lesson',
        ctaHref: '/lessons/topic-1-1-lesson-1',
        lessonId: 'topic-1-1-lesson-1',
        topicId: 'topic-1-1',
        attemptId: null,
        secondaryActions: [],
      },
      openReviewFlags: [],
      totals: {
        publishedLessons: 1,
        completedLessons: 0,
        inProgressLessons: 0,
        publishedTopics: 1,
      },
      examDomains: [
        {
          domainId: 'd1',
          code: 'D1',
          title: 'Agentic Architecture',
          plainLine: 'How agents work, alone and in teams',
          weightPercent: 27,
          displayOrder: 1,
          taskStatementRange: '1.1–1.7',
          plannedTopicCount: 3,
          hasPublishedContent: true,
          totalLessons: 1,
          completedLessons: 0,
          inProgressLessons: 0,
          openReviewFlagCount: 0,
          openReviewFlags: [],
          mastery: makeMinimalMastery(),
          topics: [
            {
              topicId: 'topic-1-1',
              domainId: 'd1',
              title: 'Agentic Loops',
              summary: 'Loops',
              displayOrder: 1,
              taskStatementIds: ['1.1'],
              totalLessons: 1,
              completedLessons: 0,
              inProgressLessons: 0,
              notStartedLessons: 1,
              topicTestCount: 1,
              hasSplitTopicTests: false,
              href: '/topics/topic-1-1',
              unlocked: true,
              mastery: makeMinimalMastery(),
              openReviewFlags: [],
              lessons: [
                {
                  lessonId: 'topic-1-1-lesson-1',
                  title: 'How an agent knows when to stop',
                  slug: 'topic-1-1-lesson-1',
                  displayOrder: 1,
                  isLab: false,
                  status: 'not_started',
                  href: '/lessons/topic-1-1-lesson-1',
                  unlocked: true,
                },
              ],
              topicTests: [],
            },
          ],
        },
      ],
      mockExams: [],
    };

    const topicDetail: TopicDetailDTO = {
      learnerId: 'learner_1',
      contentReleaseId: 'rel_1',
      examDomain: {
        domainId: 'd1',
        code: 'D1',
        title: 'Agentic Architecture',
        weightPercent: 27,
        displayOrder: 1,
      },
      topic: {
        topicId: 'topic-1-1',
        title: 'Agentic Loops',
        summary: 'Loops summary',
        displayOrder: 1,
        taskStatementIds: ['1.1'],
        unlocked: true,
      },
      mastery: makeMinimalMastery(),
      openReviewFlags: [],
      taskStatements: [],
      progressSummary: {
        totalLessons: 1,
        completedLessons: 0,
        inProgressLessons: 0,
        notStartedLessons: 1,
      },
      primaryAction: {
        kind: 'start_lesson',
        description: 'Open lesson 1.',
        ctaLabel: 'Open lesson',
        ctaHref: '/lessons/topic-1-1-lesson-1',
      },
      lessons: [],
      topicTests: [],
      pastAttempts: [],
    };

    const ttBriefing: AssessmentBriefingDTO = {
      formId: 'tt-1-1',
      stableFormId: 'tt-1-1',
      formKind: 'topic_test',
      formRole: 'end_of_topic',
      title: 'Agentic Loops topic test',
      description: 'Topic test briefing.',
      topicId: 'topic-1-1',
      topicTitle: 'Agentic Loops',
      questionCount: 6,
      timeLimitMinutes: null,
      timingPolicy: 'untimed',
      unassistedPolicySummary: 'Taken without the Tutor.',
      activeAttempt: null,
      activeTutorTurn: null,
      pastAttempts: [],
    };

    const mockBriefing: MockExamBriefingDTO = {
      formId: 'mock-exam-1',
      stableFormId: 'mock-exam-1',
      title: 'Mock exam 1',
      description: 'Baseline exam.',
      displayOrder: 1,
      questionCount: 60,
      scenarioCount: 4,
      timeLimitMinutes: 120,
      timeLimitSeconds: 7200,
      timingPolicy: 'timed',
      unassistedPolicySummary: 'Taken without the Tutor.',
      isPublished: true,
      isColdBaselineForm: true,
      nextAttemptKind: 'first_attempt',
      firstAttemptScore: null,
      practiceCount: 0,
      showReadinessWarning: false,
      readinessGaps: [],
      activeAttempt: null,
      activeTutorTurn: null,
      pastAttempts: [],
    };

    const mockIndex: MockExamIndexDTO = {
      learnerId: 'learner_1',
      contentReleaseId: 'rel_1',
      mocks: [],
      activeAttempt: null,
      readinessGaps: [],
      openReviewFlags: [],
      allDomainsMastered: false,
    };

    const views: Array<[string, string]> = [
      ['LandingPage', renderToStaticMarkup(React.createElement(LandingPage, { learner: null }))],
      [
        'CourseHomeView',
        renderToStaticMarkup(React.createElement(CourseHomeView, { data: courseData, learnerEmail: 'a@b.com' })),
      ],
      [
        'CourseOverviewView',
        renderToStaticMarkup(
          React.createElement(CourseOverviewView, {
            learnerEmail: 'a@b.com',
          })
        ),
      ],
      [
        'TopicDetailView',
        renderToStaticMarkup(React.createElement(TopicDetailView, { detail: topicDetail, learnerEmail: 'a@b.com' })),
      ],
      ['TopicNotFoundPage', renderToStaticMarkup(await TopicNotFoundPage())],
      [
        'TopicTestBriefingView',
        renderToStaticMarkup(
          React.createElement(TopicTestBriefingView, { initialBriefing: ttBriefing, topicId: 'topic-1-1' })
        ),
      ],
      [
        'MockExamBriefingView',
        renderToStaticMarkup(React.createElement(MockExamBriefingView, { initialBriefing: mockBriefing })),
      ],
      [
        'MockExamsIndexView',
        renderToStaticMarkup(React.createElement(MockExamsIndexView, { data: mockIndex, learnerEmail: 'a@b.com' })),
      ],
    ];

    for (const [name, html] of views) {
      expect(html, `${name} must render <main id="main-content" tabIndex={-1}>`).toMatch(
        /<main[^>]*id="main-content"[^>]*tabindex="-1"|<main[^>]*tabindex="-1"[^>]*id="main-content"/i
      );
    }

    // CourseHomeView lesson link touch target (44px on mobile), wrapping hero headline, and zero quiet secondary links
    const courseHtml = views[1][1];
    expect(courseHtml).toMatch(
      /data-testid="course-lesson-link-topic-1-1-lesson-1"[^>]*class="[^"]*min-h-11|class="[^"]*min-h-11[^"]*"[^>]*data-testid="course-lesson-link-topic-1-1-lesson-1"/
    );
    expect(courseHtml).toContain('data-testid="course-home-primary-label"');
    expect(courseHtml).toMatch(/<h1[^>]*id="course-home-headline"[^>]*class="[^"]*\bbreak-words\b/);
    expect(courseHtml).not.toContain('data-testid="secondary-action-');
  });

  it('loading-error-states-F1 & F6: Briefing views and CourseHomeAbandonControl sanitize server errors and preserve busy state while navigating/refreshing', async () => {
    const files = [
      'src/components/assessments/CourseHomeAbandonControl.tsx',
      'src/components/assessments/TopicTestBriefingView.tsx',
      'src/components/mocks/MockExamBriefingView.tsx',
    ];
    for (const rel of files) {
      const src = await fs.readFile(path.resolve(process.cwd(), rel), 'utf8');
      expect(src, `${rel} must use extractClientErrorMessage`).toContain('extractClientErrorMessage');
      expect(src, `${rel} must not use raw body?.message || body?.error`).not.toMatch(
        /body\?\.message\s*\|\|\s*body\?\.error/
      );
    }
  });
});

function makeMinimalAttemptResults(formKind: 'topic_test' | 'mock_exam'): AttemptResultsDTO {
  return {
    attemptId: 'att_res_1',
    learnerId: 'learner_1',
    formId: formKind === 'mock_exam' ? 'mock-exam-1' : 'tt-1-1',
    formKind,
    title: formKind === 'mock_exam' ? 'Mock exam 1' : 'Topic test: Agentic Loops',
    topicId: formKind === 'mock_exam' ? null : 'topic-1-1',
    topicTitle: formKind === 'mock_exam' ? null : 'Agentic Loops',
    topicUrl: formKind === 'mock_exam' ? null : '/topics/topic-1-1',
    returnUrl: formKind === 'mock_exam' ? '/mocks/mock-exam-1' : '/topics/topic-1-1/tests/tt-1-1',
    debriefUrl: '/attempts/att_res_1/debrief',
    status: 'submitted',
    startedAt: '2026-12-25T09:00:00.000Z',
    submittedAt: '2026-12-25T09:10:00.000Z',
    gradedAt: '2026-12-25T09:10:00.000Z',
    elapsedSeconds: 600,
    pinnedContentReleaseId: 'rel_1',
    deterministicCostLabel: 'Instant score',
    totalItems: 2,
    answeredCount: 2,
    unansweredCount: 0,
    correctCount: 1,
    missedCount: 1,
    flaggedCount: 1,
    accuracyPct: 50,
    defaultFilter: 'missed',
    masteryDelta: {
      appliesToMastery: false,
      topic: null,
      examDomain: null,
    },
    topicBreakdown: [],
    taskStatementBreakdown: [],
    items: [
      {
        itemPosition: 0,
        itemId: 'item_1',
        itemRevisionId: 'rev_1',
        slotId: 'slot_1',
        domainId: 'd1',
        topicId: 'topic-1-1',
        primaryTaskStatementId: '1.1',
        stemMarkdown: 'Question stem 1',
        selectedOptionId: 'opt_b',
        selectedDisplayLetter: 'B',
        correctOptionId: 'opt_a',
        correctDisplayLetter: 'A',
        isCorrect: false,
        isUnanswered: false,
        flagged: true,
        explanationSummary: 'Summary 1',
        sourceRefs: [],
        options: [
          {
            optionId: 'opt_a',
            displayLetter: 'A',
            textMarkdown: 'Option A',
            isSelected: false,
            isCorrect: true,
            rationale: 'Correct rationale',
          },
          {
            optionId: 'opt_b',
            displayLetter: 'B',
            textMarkdown: 'Option B',
            isSelected: true,
            isCorrect: false,
            rationale: 'Wrong rationale',
          },
        ],
      },
    ],
  };
}

describe('Slice 3 — Results Views and Attempt Route Pages', () => {
  it('accessibility-F7, accessibility-F10, mobile-390px-F6, bundle-render-speed-F9: TopicTestResultsView & MockExamResultsView use group+aria-pressed filters (no role="tablist"/"tab"), main landmark, 44px scenario pills, and honor SSR hasExistingDebrief', async () => {
    const ttHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: makeMinimalAttemptResults('topic_test'),
        learnerEmail: 'a@b.com',
        hasExistingDebrief: true,
      })
    );

    expect(ttHtml).toMatch(/<main[^>]*id="main-content"[^>]*tabindex="-1"|<main[^>]*tabindex="-1"[^>]*id="main-content"/i);
    expect(ttHtml).toContain('Continue going over mistakes');
    // Filter buttons MUST keep aria-pressed="true" and NEVER have role="tab" or role="tablist"
    expect(ttHtml).not.toContain('role="tablist"');
    expect(ttHtml).not.toContain('role="tab"');
    expect(ttHtml).not.toContain('aria-selected=');
    expect(ttHtml).toMatch(/role="group"[^>]*aria-label="Filter graded questions"/);
    expect(ttHtml).toMatch(
      /aria-pressed="true"[^>]*data-testid="results-filter-missed"|data-testid="results-filter-missed"[^>]*aria-pressed="true"/
    );

    const mockMeta: MockResultMetadataDTO = {
      attemptId: 'att_res_1',
      stableFormId: 'mock-exam-1',
      attemptKind: 'first_attempt',
      isFirstAttempt: true,
      isPractice: false,
      autoSubmittedOnExpiry: false,
      scenarios: [
        {
          scenarioId: 's1',
          displayOrder: 1,
          title: 'Scenario 1',
          archetype: 'A1',
          bodyMarkdown: 'Body',
          artifacts: [],
        },
      ],
      itemScenarioByPosition: { 0: 's1' },
      domainBreakdown: [],
      scenarioBreakdown: [
        {
          scenarioId: 's1',
          title: 'Scenario 1',
          archetype: 'A1',
          displayOrder: 1,
          correct: 1,
          total: 2,
          accuracyPct: 50,
        },
      ],
      reviewSuggestionsRaised: [],
      reviewSuggestionsCleared: [],
      recordedAt: '2026-12-25T09:10:00.000Z',
    };

    const mockHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMinimalAttemptResults('mock_exam'),
        mockMeta,
        learnerEmail: 'a@b.com',
        hasExistingDebrief: false,
      })
    );

    expect(mockHtml).toMatch(/<main[^>]*id="main-content"[^>]*tabindex="-1"|<main[^>]*tabindex="-1"[^>]*id="main-content"/i);
    expect(mockHtml).toContain('Go over your mistakes');
    expect(mockHtml).not.toContain('role="tablist"');
    expect(mockHtml).not.toContain('role="tab"');
    expect(mockHtml).not.toContain('aria-selected=');
    expect(mockHtml).toMatch(/role="group"[^>]*aria-label="Filter graded questions"/);
    expect(mockHtml).toMatch(
      /aria-pressed="true"[^>]*data-testid="results-filter-missed"|data-testid="results-filter-missed"[^>]*aria-pressed="true"/
    );
    // mobile-390px-F6: scenario filter buttons >= 44px on mobile
    expect(mockHtml).toMatch(
      /data-testid="results-scenario-all"[^>]*class="[^"]*min-h-11|class="[^"]*min-h-11[^"]*"[^>]*data-testid="results-scenario-all"/
    );
    expect(mockHtml).toMatch(
      /data-testid="results-scenario-s1"[^>]*class="[^"]*min-h-11|class="[^"]*min-h-11[^"]*"[^>]*data-testid="results-scenario-s1"/
    );

    // bundle-render-speed-F9: results views skip client fetch when SSR passes boolean false
    const ttSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/results/TopicTestResultsView.tsx'),
      'utf8'
    );
    const mockSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/results/MockExamResultsView.tsx'),
      'utf8'
    );
    expect(ttSrc).toContain('initialHasExistingDebrief !== undefined');
    expect(mockSrc).toContain('initialHasExistingDebrief !== undefined');

    const resultsPageSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/app/attempts/[attemptId]/results/page.tsx'),
      'utf8'
    );
    expect(resultsPageSrc).toContain('findDebriefSessionForLearnerAndAttempt');
    expect(resultsPageSrc).toContain('hasExistingDebrief=');
    // Ticket #149: abandoned attempts redirect straight to start page (no "Attempt abandoned" view)
    expect(resultsPageSrc).toContain('redirect(returnUrl)');

    const attemptPageSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/app/attempts/[attemptId]/page.tsx'),
      'utf8'
    );
    expect(attemptPageSrc).toContain("redirect(attempt.returnUrl || '/course')");
  });
});

function makeActiveTopicTestAttempt(): ActiveAttemptDetailDTO {
  return {
    attemptId: 'att_tt_1',
    learnerId: 'learner_1',
    formId: 'tt-1-1',
    formKind: 'topic_test',
    title: 'Agentic Loops topic test',
    description: 'Topic test description.',
    pinnedContentReleaseId: 'rel_1',
    topicId: 'topic-1-1',
    returnUrl: '/topics/topic-1-1/tests/tt-1-1',
    resultsUrl: '/attempts/att_tt_1/results',
    status: 'in_progress',
    startedAt: '2026-12-25T10:00:00.000Z',
    submittedAt: null,
    abandonedAt: null,
    expiresAt: null,
    serverNow: '2026-12-25T10:00:00.000Z',
    questionCount: 2,
    answeredCount: 1,
    flaggedCount: 1,
    items: [
      {
        itemPosition: 0,
        itemId: 'item_1',
        itemRevisionId: 'rev_1',
        slotId: 'slot_1',
        scenarioId: null,
        stemMarkdown: 'Question 1 stem\n\n```ts\nconst x = 1;\n```',
        options: [
          { optionId: 'opt_a', displayLetter: 'A', textMarkdown: 'Choice A', displayOrder: 0 },
          { optionId: 'opt_b', displayLetter: 'B', textMarkdown: 'Choice B', displayOrder: 1 },
        ],
        response: {
          selectedOptionId: 'opt_a',
          flagged: true,
          sequenceRev: 1,
          updatedAt: '2026-12-25T10:00:05.000Z',
        },
      },
      {
        itemPosition: 1,
        itemId: 'item_2',
        itemRevisionId: 'rev_2',
        slotId: 'slot_2',
        scenarioId: null,
        stemMarkdown: 'Question 2 stem',
        options: [
          { optionId: 'opt_c', displayLetter: 'A', textMarkdown: 'Choice C', displayOrder: 0 },
          { optionId: 'opt_d', displayLetter: 'B', textMarkdown: 'Choice D', displayOrder: 1 },
        ],
        response: {
          selectedOptionId: null,
          flagged: false,
          sequenceRev: 0,
          updatedAt: null,
        },
      },
    ],
  };
}

describe('Slice 4 — Multi-tab runner sync & TopicTestRunner mobile/a11y/error hardening', () => {
  beforeEach(() => {
    installMockLocalStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('multi-tab-races-F4: runner-sync merges server items, cross-tab storage updates, preserves Tab 1 answer on Tab 2 flag toggle, and writes authoritative server entry on stale PUT', async () => {
    const modPath = '@/components/assessments/runner-sync';
    const sync = (await import(modPath)) as {
      mergeServerItemsIntoResponses: (
        prev: Record<number, { selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string | null }>,
        freshItems: ActiveAttemptDetailDTO['items'],
        learnerId: string,
        attemptId: string
      ) => {
        next: Record<number, { selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string | null }>;
        confirmedPositions: number[];
        changed: boolean;
      };
      mergeStorageBufferIntoResponses: (
        prev: Record<number, { selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string | null }>,
        buffer: Record<string, { itemPosition: number; selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string; confirmed: boolean }>
      ) => {
        next: Record<number, { selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string | null }>;
        confirmedPositions: number[];
        changed: boolean;
      };
      reconcileSavedResponse: (params: {
        learnerId: string;
        attemptId: string;
        itemPosition: number;
        payloadSequenceRev: number;
        saved: {
          ok: true;
          stale: boolean;
          itemPosition: number;
          selectedOptionId: string | null;
          flagged: boolean;
          sequenceRev: number;
          savedAt: string;
        };
        latestLocal: { selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string | null } | undefined;
      }) => {
        shouldUpdateState: boolean;
        shouldClearUnconfirmed: boolean;
        nextEntry: { selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string | null };
      };
      resolveBaseResponseForMutation: (
        local: { selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string | null } | undefined,
        buffered: { itemPosition: number; selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string; confirmed: boolean } | undefined
      ) => { selectedOptionId: string | null; flagged: boolean; sequenceRev: number; updatedAt: string | null };
    };

    // 1. Focus/visibility merge adopts Tab 1's higher sequenceRev without clobbering newer local rev
    const localTab2 = {
      0: { selectedOptionId: null, flagged: false, sequenceRev: 0, updatedAt: null },
      1: { selectedOptionId: 'opt_d', flagged: false, sequenceRev: 2, updatedAt: '2026-12-25T10:01:00.000Z' },
    };
    const merged = sync.mergeServerItemsIntoResponses(
      localTab2,
      makeActiveTopicTestAttempt().items,
      'learner_1',
      'att_tt_1'
    );
    expect(merged.changed).toBe(true);
    expect(merged.next[0]).toMatchObject({ selectedOptionId: 'opt_a', flagged: true, sequenceRev: 1 });
    expect(merged.next[1]).toMatchObject({ selectedOptionId: 'opt_d', sequenceRev: 2 });
    expect(merged.confirmedPositions).toContain(0);

    // 2. Stale PUT response writes authoritative server answer into localStorage instead of confirming stale local null
    writeAttemptOfflineEntry('learner_1', 'att_stale', {
      itemPosition: 0,
      selectedOptionId: null,
      flagged: true,
      sequenceRev: 1,
      updatedAt: '2026-12-25T10:00:01.000Z',
      confirmed: false,
    });
    const rec = sync.reconcileSavedResponse({
      learnerId: 'learner_1',
      attemptId: 'att_stale',
      itemPosition: 0,
      payloadSequenceRev: 1,
      saved: {
        ok: true,
        stale: true,
        itemPosition: 0,
        selectedOptionId: 'opt_server',
        flagged: false,
        sequenceRev: 2,
        savedAt: '2026-12-25T10:00:02.000Z',
      },
      latestLocal: { selectedOptionId: null, flagged: true, sequenceRev: 1, updatedAt: '2026-12-25T10:00:01.000Z' },
    });
    expect(rec.shouldUpdateState).toBe(true);
    expect(rec.shouldClearUnconfirmed).toBe(true);
    expect(readAttemptOfflineBuffer('learner_1', 'att_stale')['0']).toMatchObject({
      selectedOptionId: 'opt_server',
      flagged: false,
      sequenceRev: 2,
      confirmed: true,
    });

    // 3. Storage event cross-tab merge adopts higher-rev confirmed entry
    const fromStorage = sync.mergeStorageBufferIntoResponses(
      { 0: { selectedOptionId: null, flagged: false, sequenceRev: 0, updatedAt: null } },
      {
        '0': {
          itemPosition: 0,
          selectedOptionId: 'opt_tab1',
          flagged: false,
          sequenceRev: 3,
          updatedAt: '2026-12-25T10:02:00.000Z',
          confirmed: true,
        },
      }
    );
    expect(fromStorage.changed).toBe(true);
    expect(fromStorage.next[0].selectedOptionId).toBe('opt_tab1');
    expect(fromStorage.confirmedPositions).toContain(0);

    // 4. Flag toggle base lookup preserves Tab 1's buffered answer when Tab 2 state is stale
    const base = sync.resolveBaseResponseForMutation(
      { selectedOptionId: null, flagged: false, sequenceRev: 0, updatedAt: null },
      {
        itemPosition: 0,
        selectedOptionId: 'opt_tab1',
        flagged: false,
        sequenceRev: 1,
        updatedAt: '2026-12-25T10:00:01.000Z',
        confirmed: true,
      }
    );
    expect(base.selectedOptionId).toBe('opt_tab1');
    expect(base.sequenceRev).toBe(1);
  });

  it('multi-tab-races-F4 (equal-rev): resolveBaseResponseForMutation adopts confirmed buffered entry at equal sequenceRev over unconfirmed local state', async () => {
    const { resolveBaseResponseForMutation } = await import('@/components/assessments/runner-sync');

    // Tab 1 confirmed answer 'opt_tab1' at sequenceRev=1 while Tab 2 has unconfirmed flag-only state at sequenceRev=1
    const adopted = resolveBaseResponseForMutation(
      {
        selectedOptionId: null,
        flagged: true,
        sequenceRev: 1,
        updatedAt: '2026-12-25T10:00:01.000Z',
      },
      {
        itemPosition: 0,
        selectedOptionId: 'opt_tab1',
        flagged: false,
        sequenceRev: 1,
        updatedAt: '2026-12-25T10:00:02.000Z',
        confirmed: true,
      }
    );
    expect(adopted).toMatchObject({
      selectedOptionId: 'opt_tab1',
      flagged: false,
      sequenceRev: 1,
    });

    // At equal sequenceRev, an UNCONFIRMED buffered entry must NOT clobber local state
    const keptLocal = resolveBaseResponseForMutation(
      {
        selectedOptionId: 'opt_local',
        flagged: false,
        sequenceRev: 1,
        updatedAt: '2026-12-25T10:00:01.000Z',
      },
      {
        itemPosition: 0,
        selectedOptionId: null,
        flagged: true,
        sequenceRev: 1,
        updatedAt: '2026-12-25T10:00:02.000Z',
        confirmed: false,
      }
    );
    expect(keptLocal).toMatchObject({
      selectedOptionId: 'opt_local',
      flagged: false,
      sequenceRev: 1,
    });
  });

  it('multi-tab-races-F4 (defensive storage): mergeStorageBufferIntoResponses ignores malformed entries with non-finite sequenceRev', async () => {
    const { mergeStorageBufferIntoResponses } = await import('@/components/assessments/runner-sync');

    const prev = {
      0: { selectedOptionId: 'opt_a', flagged: false, sequenceRev: 1, updatedAt: '2026-12-25T10:00:00.000Z' },
      1: { selectedOptionId: null, flagged: false, sequenceRev: 0, updatedAt: null },
      2: { selectedOptionId: 'opt_c', flagged: false, sequenceRev: 2, updatedAt: '2026-12-25T10:00:00.000Z' },
    };

    const malformedBuffer = {
      '0': {
        itemPosition: 0,
        selectedOptionId: 'opt_corrupt_inf',
        flagged: true,
        sequenceRev: Number.POSITIVE_INFINITY,
        updatedAt: '2026-12-25T10:01:00.000Z',
        confirmed: true,
      },
      '1': {
        itemPosition: 1,
        selectedOptionId: 'opt_corrupt_nan',
        flagged: true,
        sequenceRev: Number.NaN,
        updatedAt: '2026-12-25T10:01:00.000Z',
        confirmed: true,
      },
      '2': {
        itemPosition: 2,
        selectedOptionId: 'opt_corrupt_str',
        flagged: true,
        sequenceRev: '999' as unknown as number,
        updatedAt: '2026-12-25T10:01:00.000Z',
        confirmed: true,
      },
    };

    const result = mergeStorageBufferIntoResponses(prev, malformedBuffer);
    expect(result.changed).toBe(false);
    expect(result.confirmedPositions).toEqual([]);
    expect(result.next).toEqual(prev);
  });

  it('TopicTestRunner satisfies mobile-390px-F6/F8, accessibility-F3/F7/F8/F10/F11/F12/F13, loading-error-states-F1/F6/F10, and multi-tab-races-F4', async () => {
    const html = renderToStaticMarkup(
      React.createElement(TopicTestRunner, { initialAttempt: makeActiveTopicTestAttempt() })
    );

    // Guardrail #3: strictly ONE save-status
    expect((html.match(/data-testid="save-status"/g) ?? []).length).toBe(1);
    // Guardrail #7 / F10: main landmark with id="main-content" tabIndex={-1}
    expect(html).toMatch(/<main[^>]*id="main-content"[^>]*tabindex="-1"|<main[^>]*tabindex="-1"[^>]*id="main-content"/i);
    // F11: min-h-14 header (not fixed h-14) + truncated subtitle
    const headerTag = html.match(/<header[^>]*>/)?.[0] ?? '';
    expect(headerTag).toContain('min-h-14');
    expect(headerTag).not.toMatch(/(?:[\s"])h-14(?:[\s"])/);
    expect(html).toMatch(/class="[^"]*truncate[^"]*">No time limit · Without the Tutor/);
    // F7 + mobile-390px-F6: filter bar uses role="group" + aria-pressed, NO role="tablist"/"tab", NO py-1 on .tab
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('role="tab"');
    expect(html).not.toContain('aria-selected=');
    expect(html).toMatch(/role="group"[^>]*aria-label="Filter questions"/);
    expect(html).not.toContain('class="tab py-1"');
    // F8 + mobile-390px-F6: descriptive aria-label, aria-hidden on Flag SVG, min-h-11, non-color cue
    expect(html).toContain('aria-label="Question 1, answered, flagged"');
    expect(html).toContain('aria-label="Question 2, unanswered"');
    expect(html).not.toContain('aria-label="Flagged"');
    expect(html).toMatch(/data-testid="nav-item-0"[^>]*class="[^"]*min-h-11|class="[^"]*min-h-11[^"]*"[^>]*data-testid="nav-item-0"/);
    expect(html).toContain('border-dashed');
    // F12: overflow menu button implements the WAI-ARIA Menu Button pattern
    expect(html).toContain('aria-haspopup="menu"');
    // F13: NO unnamed role="radiogroup" inside fieldset
    expect(html).not.toContain('role="radiogroup"');

    // Source-level checks for interactive handlers (modal focus trap, 409/401, storage/focus sync, -mx-3 fix)
    const src = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/assessments/TopicTestRunner.tsx'),
      'utf8'
    );
    expect(src).toContain('extractClientErrorMessage');
    expect(src).not.toMatch(/body\?\.message\s*\|\|\s*body\?\.error/);
    expect(src).not.toMatch(/w-full[^"\n]*-mx-3/);
    expect(src).toContain('inert={abandonDialogOpen}');
    expect(src).toContain('res.status === 409');
    expect(src).toContain('res.status === 401');
    expect(src).toContain("addEventListener('storage'");
    expect(src).toContain("addEventListener('focus'");
    expect(src).toContain("addEventListener('visibilitychange'");
    expect(src).toContain('role="menu"');
    expect(src).toContain('role="menuitem"');
  });
});

function makeActiveMockExamAttempt(overrides?: {
  expiresAt?: string;
  serverNow?: string;
}): ActiveAttemptDetailDTO {
  const serverNow = overrides?.serverNow ?? '2026-12-25T10:00:00.000Z';
  const expiresAt = overrides?.expiresAt ?? '2026-12-25T12:00:00.000Z';
  return {
    attemptId: 'att_mock_1',
    learnerId: 'learner_1',
    formId: 'mock-exam-1',
    formKind: 'mock_exam',
    title: 'Mock exam 1',
    description: 'Mock exam description.',
    pinnedContentReleaseId: 'rel_1',
    topicId: null,
    returnUrl: '/mocks/mock-exam-1',
    resultsUrl: '/attempts/att_mock_1/results',
    status: 'in_progress',
    startedAt: '2026-12-25T10:00:00.000Z',
    submittedAt: null,
    abandonedAt: null,
    expiresAt,
    serverNow,
    questionCount: 2,
    answeredCount: 1,
    flaggedCount: 1,
    scenarios: [
      {
        scenarioId: 'mock1_s1',
        displayOrder: 1,
        title: 'Enterprise Triage System',
        archetype: 'A1',
        bodyMarkdown: 'Scenario narrative paragraph.',
        artifacts: [{ title: 'config.yaml', content: 'max_turns: 10\nstop_reason: end_turn' }],
      },
    ],
    items: [
      {
        itemPosition: 0,
        itemId: 'm_item_1',
        itemRevisionId: 'm_rev_1',
        slotId: 'm_slot_1',
        scenarioId: 'mock1_s1',
        stemMarkdown: 'Mock Q1 stem',
        options: [
          { optionId: 'm_opt_a', displayLetter: 'A', textMarkdown: 'Option A', displayOrder: 0 },
          { optionId: 'm_opt_b', displayLetter: 'B', textMarkdown: 'Option B', displayOrder: 1 },
        ],
        response: {
          selectedOptionId: 'm_opt_a',
          flagged: true,
          sequenceRev: 1,
          updatedAt: '2026-12-25T10:00:05.000Z',
        },
      },
      {
        itemPosition: 1,
        itemId: 'm_item_2',
        itemRevisionId: 'm_rev_2',
        slotId: 'm_slot_2',
        scenarioId: 'mock1_s1',
        stemMarkdown: 'Mock Q2 stem',
        options: [
          { optionId: 'm_opt_c', displayLetter: 'A', textMarkdown: 'Option C', displayOrder: 0 },
          { optionId: 'm_opt_d', displayLetter: 'B', textMarkdown: 'Option D', displayOrder: 1 },
        ],
        response: {
          selectedOptionId: null,
          flagged: false,
          sequenceRev: 0,
          updatedAt: null,
        },
      },
    ],
  };
}

describe('Slice 5 — MockExamRunner mobile, a11y, timer isolation, expiry retry, and multi-tab sync', () => {
  it('accessibility-F1, F2, F7, F8, F10, F11, F12, F13 & mobile-390px-F1, F6: MockExamRunner renders compliant heading hierarchy, timer semantics, 390px save-status, mobile tablist, filter group, touch targets, and scrollable scenario', () => {
    // Render in urgent window (<= 5:00 remaining) to verify timer stays role="timer" aria-live="off"
    const urgentHtml = renderToStaticMarkup(
      React.createElement(MockExamRunner, {
        initialAttempt: makeActiveMockExamAttempt({
          serverNow: '2026-12-25T11:56:00.000Z',
          expiresAt: '2026-12-25T12:00:00.000Z',
        }),
      })
    );

    // Guardrail #2 & accessibility-F10: strictly ONE <h1> (#question-heading, aligned with TopicTestRunner) and sticky bar title uses <p>
    const h1Matches = urgentHtml.match(/<h1\b[^>]*>/g) ?? [];
    expect(h1Matches).toHaveLength(1);
    expect(urgentHtml).toMatch(/<p[^>]*>Mock exam 1<\/p>/);
    expect(urgentHtml).toMatch(/<h1[^>]*id="question-heading"/);

    // Guardrail #7: <main id="main-content" tabIndex={-1}>
    expect(urgentHtml).toMatch(
      /<main[^>]*id="main-content"[^>]*tabindex="-1"|<main[^>]*tabindex="-1"[^>]*id="main-content"/i
    );

    // accessibility-F1: timer stays role="timer" + aria-live="off" even when urgent, with polite sr-only announcer
    const timerSpan = urgentHtml.match(/<span[^>]*data-testid="mock-timer-display"[^>]*>/)?.[0] ?? '';
    expect(timerSpan).toContain('data-timer-state="urgent"');
    expect(timerSpan).toContain('role="timer"');
    expect(timerSpan).toContain('aria-live="off"');
    expect(timerSpan).not.toContain('role="alert"');
    expect(timerSpan).not.toContain('aria-live="assertive"');
    expect(urgentHtml).toContain('data-testid="mock-timer-announcement"');

    // Guardrail #3 & mobile-390px-F1: strictly ONE save-status, visible at 390px (no hidden sm:inline)
    expect((urgentHtml.match(/data-testid="save-status"/g) ?? []).length).toBe(1);
    const saveStatusTag = urgentHtml.match(/<[^>]*data-testid="save-status"[^>]*>/)?.[0] ?? '';
    expect(saveStatusTag).not.toContain('hidden');

    // accessibility-F2: scenario pane & artifact <pre> keyboard focusable
    const scenarioPaneTag =
      urgentHtml.match(/<section[^>]*data-testid="mock-scenario-pane"[^>]*>/)?.[0] ?? '';
    expect(scenarioPaneTag).toMatch(/tabindex="0"/i);
    expect(urgentHtml).toMatch(/<pre[^>]*tabindex="0"[^>]*class="code-block"|<pre[^>]*class="code-block"[^>]*tabindex="0"/i);

    // accessibility-F7: true mobile tablist has NO aria-pressed, HAS id/aria-controls/roving tabIndex/tabpanel
    const mobileTabScenario =
      urgentHtml.match(/<button[^>]*data-testid="mock-mobile-tab-scenario"[^>]*>/)?.[0] ?? '';
    const mobileTabQuestion =
      urgentHtml.match(/<button[^>]*data-testid="mock-mobile-tab-question"[^>]*>/)?.[0] ?? '';
    expect(mobileTabScenario).toContain('role="tab"');
    expect(mobileTabScenario).not.toContain('aria-pressed');
    expect(mobileTabScenario).toContain('aria-controls="mock-scenario-pane"');
    expect(mobileTabScenario).toMatch(/tabindex="-1"/i);
    expect(mobileTabQuestion).toContain('role="tab"');
    expect(mobileTabQuestion).not.toContain('aria-pressed');
    expect(mobileTabQuestion).toContain('aria-controls="mock-question-pane"');
    expect(mobileTabQuestion).toMatch(/tabindex="0"/i);
    expect(scenarioPaneTag).toContain('role="tabpanel"');
    expect(scenarioPaneTag).toContain('id="mock-scenario-pane"');

    // accessibility-F7 & mobile-390px-F6: navigator filter uses role="group" + aria-pressed, NO py-1 on .tab
    expect(urgentHtml).toMatch(/role="group"[^>]*aria-label="Filter questions"/);
    expect(urgentHtml).not.toContain('class="tab py-1"');
    const navFilterAll =
      urgentHtml.match(/<button[^>]*data-testid="nav-filter-all"[^>]*>/)?.[0] ?? '';
    expect(navFilterAll).toContain('aria-pressed="true"');
    expect(navFilterAll).not.toContain('role="tab"');
    expect(navFilterAll).not.toContain('aria-selected');

    // mobile-390px-F6 & accessibility-F8: min-h-11 on timer toggle & nav items, descriptive aria-label, aria-hidden on Flag
    const timerToggle =
      urgentHtml.match(/<button[^>]*data-testid="mock-timer-toggle"[^>]*>/)?.[0] ?? '';
    expect(timerToggle).toContain('min-h-11');
    const navItem0 = urgentHtml.match(/<button[^>]*data-testid="nav-item-0"[^>]*>/)?.[0] ?? '';
    expect(navItem0).toContain('min-h-11');
    expect(navItem0).toContain('aria-label="Question 1, answered, flagged"');
    expect(urgentHtml).toContain('aria-label="Question 2, unanswered"');
    expect(urgentHtml).not.toContain('aria-label="Flagged"');
    expect(urgentHtml).toContain('border-dashed');

    // accessibility-F11: header min-h-14 (not fixed h-14), mobile tabs not hardcoded top-14
    const headerTag = urgentHtml.match(/<header[^>]*>/)?.[0] ?? '';
    expect(headerTag).toContain('min-h-14');
    expect(headerTag).not.toMatch(/(?:[\s"])h-14(?:[\s"])/);
    const mobileTabsBar =
      urgentHtml.match(/<div[^>]*data-testid="mock-mobile-tabs"[^>]*>/)?.[0] ?? '';
    expect(mobileTabsBar).not.toContain('top-14');

    // accessibility-F12 & F13: WAI-ARIA menu button & no unnamed radiogroup
    expect(urgentHtml).toContain('aria-haspopup="menu"');
    expect(urgentHtml).not.toContain('role="radiogroup"');

    // loading-error-states-F3 & mastery-grading-F5: expired banner includes recovery actions
    const expiredHtml = renderToStaticMarkup(
      React.createElement(MockExamRunner, {
        initialAttempt: makeActiveMockExamAttempt({
          serverNow: '2026-12-25T12:00:05.000Z',
          expiresAt: '2026-12-25T12:00:00.000Z',
        }),
      })
    );
    expect(expiredHtml).toContain('data-testid="mock-expiry-lock-banner"');
    expect(expiredHtml).toContain('data-testid="expiry-retry-button"');
    expect(expiredHtml).toContain('data-testid="expiry-open-results-link"');
    expect(expiredHtml).toContain('/attempts/att_mock_1/results');
  });

  it('accessibility-F1, mastery-grading-F5, loading-error-states-F3: exported MockExamRunner timer threshold & expiry retry backoff helpers behave deterministically', async () => {
    const mod = (await import('@/components/mocks/MockExamRunner')) as {
      computeExpiryRetryDelayMs?: (attemptIndex: number, retryAfterHeader?: string | null) => number;
      resolveTimerThresholdAnnouncement?: (
        remainingSeconds: number,
        announcedThresholds: Set<number>
      ) => string | null;
      MockExamTimer?: unknown;
    };

    expect(typeof mod.computeExpiryRetryDelayMs).toBe('function');
    expect(typeof mod.resolveTimerThresholdAnnouncement).toBe('function');
    expect(mod.MockExamTimer).toBeDefined();

    // Bounded exponential backoff: 2s -> 5s -> 10s -> 15s cap
    expect(mod.computeExpiryRetryDelayMs!(0)).toBe(2_000);
    expect(mod.computeExpiryRetryDelayMs!(1)).toBe(5_000);
    expect(mod.computeExpiryRetryDelayMs!(2)).toBe(10_000);
    expect(mod.computeExpiryRetryDelayMs!(3)).toBe(15_000);
    expect(mod.computeExpiryRetryDelayMs!(10)).toBe(15_000);
    // Respects Retry-After numeric header (capped at 30s)
    expect(mod.computeExpiryRetryDelayMs!(0, '7')).toBe(7_000);
    expect(mod.computeExpiryRetryDelayMs!(0, '120')).toBe(30_000);

    // Threshold announcements fire once per crossed threshold (and pick lowest when jumping)
    const announced = new Set<number>();
    expect(mod.resolveTimerThresholdAnnouncement!(1000, announced)).toBeNull();
    expect(mod.resolveTimerThresholdAnnouncement!(900, announced)).toContain('15 minutes');
    expect(mod.resolveTimerThresholdAnnouncement!(899, announced)).toBeNull();
    // Jumping from 899 straight down to 55 announces 1 minute once (not 5 min + 1 min)
    expect(mod.resolveTimerThresholdAnnouncement!(55, announced)).toContain('1 minute');
    expect(mod.resolveTimerThresholdAnnouncement!(54, announced)).toBeNull();
  });

  it('mobile-390px-F4, accessibility-F3, loading-error-states-F1/F3/F6/F10, mastery-grading-F5, multi-tab-races-F4: MockExamRunner source enforces jumpToQuestion scroll/tab reset, single-flight expiry, modal inert, and cross-tab sync', async () => {
    const src = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/mocks/MockExamRunner.tsx'),
      'utf8'
    );
    expect(src).toContain('extractClientErrorMessage');
    expect(src).not.toMatch(/body\?\.message\s*\|\|\s*body\?\.error/);
    expect(src).toContain('jumpToQuestion');
    expect(src).toContain('expirySyncInFlightRef');
    expect(src).toContain('inert={abandonDialogOpen}');
    expect(src).toContain('res.status === 401');
    expect(src).toContain("addEventListener('storage'");
    expect(src).toContain('mergeServerItemsIntoResponses');
    expect(src).toContain('reconcileSavedResponse');
    expect(src).toContain('role="menu"');
    expect(src).toContain('role="menuitem"');
  });
});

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
  if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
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

function createHookHarness() {
  let stateSlots: unknown[] = [];
  let effectSlots: Array<HookEffectRecord | undefined> = [];
  let pendingEffects: Array<{ index: number; fn: () => void | (() => void); deps: readonly unknown[] | undefined; layout: boolean }> = [];
  let cursor = 0;
  let dirty = false;
  let mounted = false;

  const hooks = {
    useState<T>(initial: T | (() => T)): [T, React.Dispatch<React.SetStateAction<T>>] {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState: React.Dispatch<React.SetStateAction<T>> = (update) => {
        const prev = stateSlots[idx] as T;
        const next =
          typeof update === 'function' ? (update as (p: T) => T)(prev) : update;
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
      const existing = stateSlots[idx] as { value: T; deps: readonly unknown[] | undefined } | undefined;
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

  function runEffects(layoutOnly: boolean) {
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
  }

  function mount<P>(Component: (props: P) => React.ReactElement | null, initialProps: P) {
    stateSlots = [];
    effectSlots = [];
    mounted = true;
    let currentProps = initialProps;
    let currentTree: React.ReactElement | null = null;

    const renderOnce = () => {
      cursor = 0;
      dirty = false;
      pendingEffects = [];
      currentTree = Component(currentProps);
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
      rerender: (nextProps: P) => {
        currentProps = nextProps;
        renderOnce();
        flush();
      },
      flush: () => {
        if (dirty && mounted) {
          flush();
        }
      },
      strictRemount: () => {
        // React 19 StrictMode: run all cleanups, then re-run all active effects preserving state/refs
        for (const rec of effectSlots) {
          if (rec && typeof rec.cleanup === 'function') {
            rec.cleanup();
            rec.cleanup = undefined;
          }
        }
        for (const rec of effectSlots) {
          if (rec) {
            rec.cleanup = rec.fn();
          }
        }
        flush();
      },
      unmount: () => {
        mounted = false;
        for (const rec of effectSlots) {
          if (rec && typeof rec.cleanup === 'function') {
            rec.cleanup();
            rec.cleanup = undefined;
          }
        }
      },
    };
  }

  return { hooks, mount };
}

async function withBehavioralHarness<T>(
  run: (ctx: {
    mount: ReturnType<typeof createHookHarness>['mount'];
    router: {
      push: ReturnType<typeof vi.fn>;
      replace: ReturnType<typeof vi.fn>;
      refresh: ReturnType<typeof vi.fn>;
    };
    windowListeners: Map<string, Set<EventListener>>;
    FakeNode: { new (): object };
  }) => Promise<T>
): Promise<T> {
  const { hooks, mount } = createHookHarness();
  const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
  const windowListeners = new Map<string, Set<EventListener>>();
  const docListeners = new Map<string, Set<EventListener>>();
  class FakeNode {}

  const { localStorageMock } = installMockLocalStorage();
  vi.stubGlobal('Node', FakeNode);
  vi.stubGlobal('window', {
    localStorage: localStorageMock,
    addEventListener(type: string, fn: EventListener) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      windowListeners.get(type)?.delete(fn);
    },
  });
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener(type: string, fn: EventListener) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      docListeners.get(type)?.delete(fn);
    },
  });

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
    usePathname: () => '/course',
    useRouter: () => router,
  }));

  try {
    return await run({ mount, router, windowListeners, FakeNode });
  } finally {
    vi.doUnmock('react');
    vi.doUnmock('next/navigation');
    vi.resetModules();
    vi.unstubAllGlobals();
  }
}

describe('Slice 6 — Review fixes: overflow menu a11y/WebKit blur, MockExamTimerImpl boundary/interval, MockExamRunner unmount/401/retry lifecycle', () => {
  it('accessibility & WebKit blur: TopicTestRunner and MockExamRunner overflow menu renders role="menu" with aria-label and ignores onBlur when relatedTarget is null (WebKit click)', async () => {
    await withBehavioralHarness(async ({ mount, FakeNode }) => {
      const { TopicTestRunner: BehavioralTopicRunner } = await import(
        '@/components/assessments/TopicTestRunner'
      );
      const { MockExamRunner: BehavioralMockRunner } = await import(
        '@/components/mocks/MockExamRunner'
      );

      for (const [name, Component, props] of [
        ['TopicTestRunner', BehavioralTopicRunner, { initialAttempt: makeActiveTopicTestAttempt() }],
        ['MockExamRunner', BehavioralMockRunner, { initialAttempt: makeActiveMockExamAttempt() }],
      ] as const) {
        const inst = mount(
          Component as (p: { initialAttempt: ActiveAttemptDetailDTO }) => React.ReactElement,
          props
        );
        try {
          const trigger = findElements(
            inst.tree(),
            (el) => el.props['data-testid'] === 'runner-menu-trigger'
          )[0];
          expect(trigger, `${name} must render runner-menu-trigger`).toBeDefined();
          expect(trigger.props['aria-label']).toBe('Attempt options');

          // Open overflow menu
          (trigger.props.onClick as () => void)();
          inst.flush();

          const menuContainer = findElements(
            inst.tree(),
            (el) => el.type === 'div' && typeof el.props.onBlur === 'function'
          )[0];
          expect(menuContainer, `${name} must render menu container with onBlur`).toBeDefined();

          // Find opened role="menu" popover <div> containing the abandon menuitem
          const popoverDiv = findElements(
            menuContainer,
            (el) =>
              el.type === 'div' &&
              el !== menuContainer &&
              findElements(el, (c) => c.props['data-testid'] === 'runner-abandon-trigger').length > 0
          )[0];
          expect(popoverDiv, `${name} overflow menu <div> should be open`).toBeDefined();
          expect(
            popoverDiv.props['role'],
            `${name} overflow popover must declare role="menu"`
          ).toBe('menu');
          expect(
            popoverDiv.props['aria-label'],
            `${name} role="menu" popover must have aria-label="Attempt options"`
          ).toBe('Attempt options');

          // Attach fake container ref to test WebKit null relatedTarget vs outside Node
          const insideNode = new FakeNode();
          const outsideNode = new FakeNode();
          const containerRef = menuContainer.props.ref as React.MutableRefObject<unknown>;
          containerRef.current = {
            contains: (target: unknown) => target === insideNode,
          };

          // WebKit/Safari click on menu item produces relatedTarget === null -> must NOT unmount popover
          (menuContainer.props.onBlur as (e: { relatedTarget: unknown }) => void)({
            relatedTarget: null,
          });
          inst.flush();
          expect(
            findElements(inst.tree(), (c) => c.props['data-testid'] === 'runner-abandon-trigger')
              .length,
            `${name} menu must stay open on onBlur with relatedTarget === null (WebKit/Safari)`
          ).toBe(1);

          // Keyboard Tab leaving menu container to an outside DOM Node -> must close popover
          (menuContainer.props.onBlur as (e: { relatedTarget: unknown }) => void)({
            relatedTarget: outsideNode,
          });
          inst.flush();
          expect(
            findElements(inst.tree(), (c) => c.props['data-testid'] === 'runner-abandon-trigger')
              .length,
            `${name} menu must close on onBlur to an outside Node`
          ).toBe(0);
        } finally {
          inst.unmount();
        }
      }
    });
  });

  it('MockExamTimerImpl boundary expiry & cleanup: triggers onExpired() when mounted with expiredLock=false and expiresAtMs<=now, skips setInterval when expiredLock=true, and avoids per-render Set allocation', async () => {
    await withBehavioralHarness(async ({ mount }) => {
      const { MockExamTimer: BehavioralMockExamTimer } = await import(
        '@/components/mocks/MockExamRunner'
      );
      const MockExamTimerImpl = (
        BehavioralMockExamTimer as unknown as {
          type: (props: {
            expiresAtMs: number;
            serverOffsetMs: number;
            expiredLock: boolean;
            onExpired: () => void;
          }) => React.ReactElement;
        }
      ).type;
      expect(typeof MockExamTimerImpl).toBe('function');

      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
      const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

      try {
        // 1. Boundary crossing right before mount: expiresAtMs <= now while expiredLock is still false
        const onExpired = vi.fn();
        const now = Date.now();
        const boundaryInst = mount(MockExamTimerImpl, {
          expiresAtMs: now - 250,
          serverOffsetMs: 0,
          expiredLock: false,
          onExpired,
        });
        try {
          expect(
            onExpired,
            'MockExamTimerImpl must fire onExpired() when mounted past deadline with expiredLock=false'
          ).toHaveBeenCalledTimes(1);

          // Transition to expiredLock=true must clear interval and NOT start another background interval
          const callsBeforeLock = setIntervalSpy.mock.calls.length;
          boundaryInst.rerender({
            expiresAtMs: now - 250,
            serverOffsetMs: 0,
            expiredLock: true,
            onExpired,
          });
          expect(clearIntervalSpy).toHaveBeenCalled();
          expect(setIntervalSpy.mock.calls.length).toBe(callsBeforeLock);
        } finally {
          boundaryInst.unmount();
        }

        // 2. Mounted directly with expiredLock=true must NOT schedule a 500ms interval at all
        setIntervalSpy.mockClear();
        const onExpiredLocked = vi.fn();
        const lockedInst = mount(MockExamTimerImpl, {
          expiresAtMs: now - 5_000,
          serverOffsetMs: 0,
          expiredLock: true,
          onExpired: onExpiredLocked,
        });
        try {
          expect(setIntervalSpy).not.toHaveBeenCalled();
          expect(onExpiredLocked).not.toHaveBeenCalled();
        } finally {
          lockedInst.unmount();
        }

        // 3. Re-rendering MockExamTimerImpl must NOT allocate a throwaway new Set(...) per render
        const OriginalSet = globalThis.Set;
        let setAllocations = 0;
        class CountingSet<T> extends OriginalSet<T> {
          constructor(values?: readonly T[] | Iterable<T> | null) {
            super(values);
            setAllocations += 1;
          }
        }
        vi.stubGlobal('Set', CountingSet);
        const tickInst = mount(MockExamTimerImpl, {
          expiresAtMs: now + 3_600_000,
          serverOffsetMs: 0,
          expiredLock: false,
          onExpired: vi.fn(),
        });
        try {
          const afterMountAllocations = setAllocations;
          tickInst.rerender({
            expiresAtMs: now + 3_599_000,
            serverOffsetMs: 0,
            expiredLock: false,
            onExpired: vi.fn(),
          });
          tickInst.rerender({
            expiresAtMs: now + 3_598_000,
            serverOffsetMs: 0,
            expiredLock: false,
            onExpired: vi.fn(),
          });
          expect(
            setAllocations - afterMountAllocations,
            'MockExamTimerImpl must not allocate a throwaway Set on subsequent renders'
          ).toBe(0);
        } finally {
          tickInst.unmount();
          vi.stubGlobal('Set', OriginalSet);
        }
      } finally {
        setIntervalSpy.mockRestore();
        clearIntervalSpy.mockRestore();
      }
    });
  });

  it('MockExamRunner unmount guard & StrictMode: aborts in-flight expiry fetch on unmount, blocks post-unmount retries/redirects, and survives StrictMode remount', async () => {
    await withBehavioralHarness(async ({ mount, router }) => {
      const { MockExamRunner: BehavioralMockRunner } = await import(
        '@/components/mocks/MockExamRunner'
      );

      const expiredAttempt = makeActiveMockExamAttempt({
        serverNow: '2026-12-25T12:00:05.000Z',
        expiresAt: '2026-12-25T12:00:00.000Z',
      });

      const flushMicrotasks = async () => {
        for (let i = 0; i < 6; i += 1) {
          await Promise.resolve();
        }
      };

      // 1. Unmount while expiry fetch is in flight -> aborts signal and ignores late 500 response
      let resolveFetch1!: (res: Response) => void;
      let capturedSignal1: AbortSignal | undefined;
      const fetchMock1 = vi.fn((_url: string, init?: RequestInit) => {
        capturedSignal1 = init?.signal ?? undefined;
        return new Promise<Response>((resolve) => {
          resolveFetch1 = resolve;
        });
      });
      vi.stubGlobal('fetch', fetchMock1);

      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      try {
        const inst1 = mount(BehavioralMockRunner, { initialAttempt: expiredAttempt });
        expect(fetchMock1).toHaveBeenCalledTimes(1);
        expect(
          capturedSignal1,
          'syncAttemptWithServer must pass an AbortController signal to fetch'
        ).toBeInstanceOf(AbortSignal);
        expect(capturedSignal1?.aborted).toBe(false);

        const timeoutsBeforeUnmount = setTimeoutSpy.mock.calls.length;
        inst1.unmount();
        expect(capturedSignal1?.aborted).toBe(true);

        // Even if fetch resolves with 500 after unmount, no retry timer or redirect may be scheduled
        resolveFetch1(
          new Response(JSON.stringify({ message: 'Server error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          })
        );
        await flushMicrotasks();

        expect(
          setTimeoutSpy.mock.calls.length,
          'Post-unmount 500 response must NOT schedule a retry setTimeout'
        ).toBe(timeoutsBeforeUnmount);
        expect(router.push).not.toHaveBeenCalled();

        // 2. Unmount while res.json() is still pending -> late expired payload must NOT call router.push
        let resolveJson2!: (data: ActiveAttemptDetailDTO) => void;
        const fetchMock2 = vi.fn(async () => ({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: () =>
            new Promise<ActiveAttemptDetailDTO>((resolve) => {
              resolveJson2 = resolve;
            }),
        }));
        vi.stubGlobal('fetch', fetchMock2);

        const inst2 = mount(BehavioralMockRunner, { initialAttempt: expiredAttempt });
        await flushMicrotasks();
        inst2.unmount();
        resolveJson2({ ...expiredAttempt, status: 'expired' });
        await flushMicrotasks();
        expect(
          router.replace,
          'Post-unmount res.json() resolution must NOT call router.replace'
        ).not.toHaveBeenCalled();
        expect(
          router.push,
          'Post-unmount res.json() resolution must NOT call router.push'
        ).not.toHaveBeenCalled();

        // 3. StrictMode double-mount: cleanup aborts first fetch, remount completes second fetch cleanly
        let rejectStrict1!: (err: unknown) => void;
        let resolveStrict2!: (res: Response) => void;
        const signals: Array<AbortSignal | undefined> = [];
        let strictCall = 0;
        const fetchMock3 = vi.fn((_url: string, init?: RequestInit) => {
          strictCall += 1;
          signals.push(init?.signal ?? undefined);
          if (strictCall === 1) {
            return new Promise<Response>((_resolve, reject) => {
              rejectStrict1 = reject;
            });
          }
          return new Promise<Response>((resolve) => {
            resolveStrict2 = resolve;
          });
        });
        vi.stubGlobal('fetch', fetchMock3);

        const inst3 = mount(BehavioralMockRunner, { initialAttempt: expiredAttempt });
        expect(fetchMock3).toHaveBeenCalledTimes(1);

        inst3.strictRemount();
        expect(signals[0]?.aborted).toBe(true);
        expect(fetchMock3).toHaveBeenCalledTimes(2);
        expect(signals[1]?.aborted).toBe(false);

        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        rejectStrict1(abortErr);
        await flushMicrotasks();
        expect(router.push).not.toHaveBeenCalled();

        resolveStrict2(
          new Response(JSON.stringify({ ...expiredAttempt, status: 'expired' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
        await flushMicrotasks();
        expect(router.replace).toHaveBeenCalledTimes(1);
        expect(router.replace).toHaveBeenCalledWith('/attempts/att_mock_1/results');
        inst3.unmount();
      } finally {
        setTimeoutSpy.mockRestore();
      }
    });
  });

  it('MockExamRunner 401 redirect guard & clear-before-schedule: sets redirectedRef before router.push on 401 and routes all expiry retries through scheduleExpiryRetry', async () => {
    await withBehavioralHarness(async ({ mount, router, windowListeners }) => {
      const { MockExamRunner: BehavioralMockRunner } = await import(
        '@/components/mocks/MockExamRunner'
      );

      const expiredAttempt = makeActiveMockExamAttempt({
        serverNow: '2026-12-25T12:00:05.000Z',
        expiresAt: '2026-12-25T12:00:00.000Z',
      });

      const flushMicrotasks = async () => {
        for (let i = 0; i < 6; i += 1) {
          await Promise.resolve();
        }
      };

      // 1. On 401, redirectedRef must be set BEFORE router.push(signInResultsHref) so re-entrant/subsequent syncs do not fire
      const fetch401 = vi.fn(async () => new Response(null, { status: 401 }));
      vi.stubGlobal('fetch', fetch401);

      let reentrantTriggered = false;
      router.push.mockImplementation(() => {
        if (!reentrantTriggered) {
          reentrantTriggered = true;
          // Fire window focus synchronously during router.push to verify redirectedRef was set BEFORE push
          for (const listener of windowListeners.get('focus') ?? []) {
            listener(new Event('focus'));
          }
        }
      });

      const inst = mount(BehavioralMockRunner, { initialAttempt: expiredAttempt });
      try {
        await flushMicrotasks();
        expect(router.push).toHaveBeenCalledTimes(1);
        expect(router.push).toHaveBeenCalledWith(
          '/sign-in?returnTo=%2Fattempts%2Fatt_mock_1%2Fresults'
        );
        expect(
          fetch401,
          'redirectedRef must be set to true BEFORE router.push on 401 so focus/retry cannot re-fetch'
        ).toHaveBeenCalledTimes(1);

        // Subsequent manual retry click must also be a no-op
        const retryBtn = findElements(
          inst.tree(),
          (el) => el.props['data-testid'] === 'expiry-retry-button'
        )[0];
        if (retryBtn && typeof retryBtn.props.onClick === 'function') {
          (retryBtn.props.onClick as () => void)();
          await flushMicrotasks();
        }
        expect(fetch401).toHaveBeenCalledTimes(1);
        expect(router.push).toHaveBeenCalledTimes(1);
      } finally {
        inst.unmount();
      }
    });

    // 2. Behavioral clear-before-schedule: clicking manual retry while a 500 backoff timer is pending clears the prior timer (no duplicate overlapping retries)
    vi.useFakeTimers();
    try {
      await withBehavioralHarness(async ({ mount }) => {
        const { MockExamRunner: BehavioralMockRunner } = await import(
          '@/components/mocks/MockExamRunner'
        );
        const expiredAttempt = makeActiveMockExamAttempt({
          serverNow: '2026-12-25T12:00:05.000Z',
          expiresAt: '2026-12-25T12:00:00.000Z',
        });

        const flushMicrotasks = async () => {
          for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
          }
        };

        const fetch500 = vi.fn(
          async () =>
            new Response(JSON.stringify({ message: 'Transient 500' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            })
        );
        vi.stubGlobal('fetch', fetch500);

        const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
        const inst = mount(BehavioralMockRunner, { initialAttempt: expiredAttempt });
        try {
          await flushMicrotasks();
          inst.flush();
          expect(fetch500).toHaveBeenCalledTimes(1); // schedules 2000ms timer

          // Advance 1000ms (still before 2000ms timer fires) and click manual retry
          vi.advanceTimersByTime(1_000);
          const retryBtn = findElements(
            inst.tree(),
            (el) => el.props['data-testid'] === 'expiry-retry-button'
          )[0];
          expect(retryBtn).toBeDefined();
          (retryBtn.props.onClick as () => void)();
          await flushMicrotasks();
          inst.flush();
          expect(fetch500).toHaveBeenCalledTimes(2); // cleared timer 1, scheduled 5000ms timer 2
          expect(clearTimeoutSpy).toHaveBeenCalled();

          // Advance 2000ms -> old 2000ms timer was cleared so NO extra fetch fires at t=2000ms!
          vi.advanceTimersByTime(2_000);
          await flushMicrotasks();
          expect(fetch500).toHaveBeenCalledTimes(2);

          // Advance remaining 3000ms (t=5000ms after retry 2) -> single scheduled retry fires
          vi.advanceTimersByTime(3_000);
          await flushMicrotasks();
          expect(fetch500).toHaveBeenCalledTimes(3);
        } finally {
          inst.unmount();
          clearTimeoutSpy.mockRestore();
        }
      });
    } finally {
      vi.useRealTimers();
    }

    // 3. Clear-before-schedule structural invariant: all expiry retry timeouts go through scheduleExpiryRetry (single setTimeout site)
    const src = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/mocks/MockExamRunner.tsx'),
      'utf8'
    );
    expect(src).toContain('scheduleExpiryRetry');
    const rawAssignments = src.match(/expiryRetryTimeoutRef\.current\s*=\s*setTimeout\(/g) ?? [];
    expect(
      rawAssignments.length,
      'Only scheduleExpiryRetry may assign expiryRetryTimeoutRef.current = setTimeout(...)'
    ).toBe(1);
  });
});
