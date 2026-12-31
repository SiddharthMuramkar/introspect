import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockedUpdateUser = vi.hoisted(() => vi.fn(async () => ({})));

vi.mock('next/font/google', () => ({
  Hanken_Grotesk: () => ({ variable: '--font-hanken-grotesk' }),
  JetBrains_Mono: () => ({ variable: '--font-jetbrains-mono' }),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: vi.fn(),
}));

vi.mock('@/lib/db/pool', () => ({
  dbQuery: vi.fn(async () => ({ rows: [] })),
}));

vi.mock('@workos-inc/authkit-nextjs', () => ({
  getWorkOS: () => ({
    userManagement: {
      updateUser: mockedUpdateUser,
    },
  }),
  saveSession: vi.fn(),
}));

vi.mock('@/lib/telemetry/logger', () => ({
  recordOperationalTelemetry: vi.fn(async () => {}),
}));

vi.mock('@/lib/telemetry/alerts', () => ({
  evaluateDependencyOutageAlert: vi.fn(async () => {}),
}));

import AuthLayout from '@/app/(auth)/layout';
import { SignInForm } from '@/app/(auth)/_components/AuthForms';
import GlobalError from '@/app/global-error';
import { generateMetadata } from '@/app/layout';
import { Logo } from '@/components/chrome/Logo';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import { LandingPage } from '@/components/landing/LandingPage';
import { AssessmentLockBanner } from '@/components/lesson/AssessmentLockBanner';
import { LessonEndScreen, LessonQuizPanel } from '@/components/lesson/LessonQuizPanel';
import {
  LessonPersistentBottomBar,
  LessonStepContent,
  LessonWorkspaceHeader,
} from '@/components/lesson/ProductionLessonWorkspace';
import type {
  LessonQuizQuestionMetaDTO,
  PersistedSurfaceDTO,
  TeachingBeatDTO,
} from '@/lib/contracts';
import { CCAF_CATALOG_ID as SHARED_CATALOG_ID } from '@/lib/a2ui/ccaf-catalog-shared';
import { ACTIVE_LEARNER_STORAGE_KEY, BROWSER_DRAFT_PREFIX } from '@/lib/a2ui/draft-sync';
import { CCAF_CATALOG_ID as SURFACE_CATALOG_ID } from '@/lib/a2ui/surface-ids';
import {
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
} from '@/lib/ai/compaction';
import { getAttemptBufferStorageKey } from '@/lib/assessments/offline-buffer';
import { assessmentNeonOutage } from '@/lib/assessments/outage-receipt';
import { isRefusedNewLearner } from '@/lib/auth/admission';
import { purgeBrowserDraftStorage } from '@/lib/auth/client-storage';
import { GUEST_SESSION_COOKIE_NAME } from '@/lib/auth/guest';
import { PENDING_VERIFICATION_COOKIE } from '@/lib/auth/pending-verification';
import { respondToWorkOsOutage } from '@/lib/auth/workos-outage-response';
import { PRODUCT_NAME } from '@/lib/brand';
import type { CourseHomeDTO } from '@/lib/course/home-service';
import { buildWorkOsOutagePayload } from '@/lib/limits/degradation';
import { TEST_SESSION_COOKIE_NAME } from '@/lib/testing/adapters';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectStrings(value: unknown, acc: string[] = []): string[] {
  if (typeof value === 'string') {
    acc.push(value);
  } else if (value instanceof URL) {
    acc.push(value.href);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, acc);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectStrings(v, acc);
    }
  }
  return acc;
}

const sampleCourseHome: CourseHomeDTO = {
  learnerId: 'lrn_brand_test',
  contentReleaseId: 'rel_brand_test',
  serverNow: '2026-12-25T14:00:00.000Z',
  activeAttempt: null,
  course: {
    courseId: 'cca-f',
    title: 'Claude Certified Architect – Foundations',
    examCode: 'CCA-F',
    examGuideVersion: '1.2',
    summary: 'Independent study course for the Foundations exam.',
  },
  primaryAction: {
    kind: 'start_lesson',
    isBrandNewLearner: true,
    headline: 'Start your first lesson',
    description: 'Begin with how agents decide when to stop.',
    ctaLabel: 'Start lesson 1',
    ctaHref: '/lessons/topic-1-1-lesson-1',
    lessonId: 'topic-1-1-lesson-1',
    topicId: 'topic-1-1',
    attemptId: null,
    secondaryActions: [{ kind: 'course_overview', label: 'About the exam', href: '/course/overview' }],
  },
  openReviewFlags: [],
  examDomains: [
    {
      domainId: 'd1',
      code: 'D1',
      title: 'Agentic Architecture & Orchestration',
      plainLine: 'How agents work, alone and in teams',
      weightPercent: 27,
      displayOrder: 1,
      taskStatementRange: '1.1–1.7',
      plannedTopicCount: 4,
      hasPublishedContent: true,
      totalLessons: 1,
      completedLessons: 0,
      inProgressLessons: 0,
      mastery: {
        band: 'not_started',
        bandLabel: 'Not started',
        accuracyPct: null,
        coveredSlots: 0,
        requiredSlots: 8,
        correctSlots: 0,
      },
      openReviewFlagCount: 0,
      openReviewFlags: [],
      topics: [
        {
          topicId: 'topic-1-1',
          domainId: 'd1',
          title: 'How agents loop',
          summary: 'Build reliable loops around stop_reason.',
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
          mastery: {
            band: 'not_started',
            bandLabel: 'Not started',
            accuracyPct: null,
            coveredSlots: 0,
            requiredSlots: 8,
            correctSlots: 0,
          },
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
  mockExams: [
    {
      formId: 'mock-exam-1',
      stableFormId: 'mock-exam-1',
      title: 'Mock exam 1',
      timeLimitSeconds: 7200,
      scenarioCount: 4,
      itemCount: 60,
      displayOrder: 1,
      description: 'Full-length timed practice exam.',
      isPublished: true,
      href: '/mocks/mock-exam-1',
      unlocked: true,
      firstAttemptScore: null,
      practiceCount: 0,
      isActiveAttempt: false,
      activeAttemptId: null,
    },
  ],
  totals: {
    publishedTopics: 1,
    publishedLessons: 1,
    completedLessons: 0,
    inProgressLessons: 0,
  },
};

describe('Ticket #79 — Introclaude learner-facing brand name & preserved internal introspect identifiers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    mockedUpdateUser.mockClear();
  });

  it('defines PRODUCT_NAME as Introclaude in src/lib/brand.ts', () => {
    expect(PRODUCT_NAME).toBe('Introclaude');
  });

  it('renders Introclaude and zero /introspect/i across Home, Sign-in, Course, About the exam, GlobalError, and shared chrome', () => {
    const surfaces: Array<{ name: string; html: string; expectedSnippets: string[] }> = [
      {
        name: 'Home (signed out)',
        html: renderToStaticMarkup(React.createElement(LandingPage, { learner: null })),
        expectedSnippets: [
          'aria-label="Introclaude home"',
          'Introclaude',
          'Independent study course. Not made or endorsed by Anthropic.',
        ],
      },
      {
        name: 'Home (signed in)',
        html: renderToStaticMarkup(
          React.createElement(LandingPage, { learner: { email: 'learner@example.com' } })
        ),
        expectedSnippets: [
          'aria-label="Introclaude home"',
          'Introclaude',
          'Independent study course. Not made or endorsed by Anthropic.',
        ],
      },
      {
        name: 'Sign-in (AuthLayout + SignInForm)',
        html: renderToStaticMarkup(
          React.createElement(
            AuthLayout,
            null,
            React.createElement(SignInForm, { returnTo: '/course', notice: null })
          )
        ),
        expectedSnippets: [
          'aria-label="Introclaude home"',
          'Introclaude',
          'Independent study course. Not made or endorsed by Anthropic.',
        ],
      },
      {
        name: 'Course (CourseHomeView)',
        html: renderToStaticMarkup(
          React.createElement(CourseHomeView, {
            data: sampleCourseHome,
            learnerEmail: 'learner@example.com',
          })
        ),
        expectedSnippets: [
          'aria-label="Introclaude home"',
          'Introclaude',
          'Independent study course. Not made or endorsed by Anthropic.',
        ],
      },
      {
        name: 'Lesson chrome (Logo)',
        html: renderToStaticMarkup(React.createElement(Logo)),
        expectedSnippets: ['aria-label="Introclaude home"', 'Introclaude'],
      },
      {
        name: 'Lesson chrome (TopNav)',
        html: renderToStaticMarkup(
          React.createElement(TopNav, { learnerEmail: 'learner@example.com' })
        ),
        expectedSnippets: ['aria-label="Introclaude home"', 'Introclaude'],
      },
      {
        name: 'Lesson chrome (SiteFooter)',
        html: renderToStaticMarkup(React.createElement(SiteFooter)),
        expectedSnippets: [
          'Introclaude',
          'Independent study course. Not made or endorsed by Anthropic.',
          'mailto:support@introclaude.online',
        ],
      },
      {
        name: 'About the exam (CourseOverviewView)',
        html: renderToStaticMarkup(
          React.createElement(CourseOverviewView, {
            learnerEmail: 'learner@example.com',
          })
        ),
        expectedSnippets: [
          'aria-label="Introclaude home"',
          'Introclaude’s 80% target',
          'Introclaude’s 80% practice target',
          'Introclaude practice bar',
        ],
      },
      {
        name: 'GlobalError',
        html: renderToStaticMarkup(
          React.createElement(GlobalError, {
            error: new Error('boom'),
            reset: () => {},
            retry: () => {},
          })
        ),
        expectedSnippets: [
          'Introclaude',
          'Independent study course. Not made or endorsed by Anthropic.',
        ],
      },
    ];

    for (const surface of surfaces) {
      for (const snippet of surface.expectedSnippets) {
        expect(surface.html, `${surface.name} should contain ${snippet}`).toContain(snippet);
      }
      expect(surface.html, `${surface.name} HTML must not mention introspect`).not.toMatch(
        /introspect/i
      );
      expect(stripHtml(surface.html), `${surface.name} text must not mention introspect`).not.toMatch(
        /introspect/i
      );
    }
  });

  it('renders zero /introspect/i across Lesson workspace components (header, step content, persistent bottom bar, quiz panel, end screen, and assessment lock banner)', () => {
    const sampleBeat: TeachingBeatDTO = {
      beatIndex: 0,
      beatId: 'beat_1_loop',
      title: 'Loop Structure',
      targetConcept: 'Model-driven loop.',
      examTraps: [],
      checkGoal: 'Trace the loop.',
      assetIds: ['asset_step_1'],
      learner: {
        title: 'An agent is a loop',
        explain: 'Inspect `stop_reason` on every reply before running tools.',
        tryIt: 'Trace the loop from user request to final response.',
        opener: 'Which box sends you back around the loop?',
        starters: ['What runs the loop?'],
      },
    };

    const stepSurface: PersistedSurfaceDTO = {
      surfaceId: 'stage_step_1',
      placement: 'stage',
      widgetKind: 'architecture_diagram',
      catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
      title: 'Agent Loop Flow',
      revision: 1,
      state: {},
      createSurfaceMessage: {
        version: '1.0',
        createSurface: {
          surfaceId: 'stage_step_1',
          catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
          components: [],
          dataModel: {},
        },
      },
    };

    const quizQuestions: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'q1',
        surfaceId: 'inline_q1',
        coversBeatId: 'beat_1_loop',
        coversBeatIndex: 0,
        coversStepTitle: 'An agent is a loop',
      },
    ];

    const quizSurface: PersistedSurfaceDTO = {
      surfaceId: 'inline_q1',
      placement: 'inline',
      widgetKind: 'concept_check',
      catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
      title: 'Quick check 1',
      revision: 1,
      state: {
        grading: {
          submissionId: 'sub_1',
          isCorrect: true,
          rationale: 'Inspect stop_reason before stopping the loop.',
          selectedOptionId: 'a',
          correctOptionId: 'a',
        },
      },
      createSurfaceMessage: {
        version: '1.0',
        createSurface: {
          surfaceId: 'inline_q1',
          catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
          components: [{ id: 'root', type: 'ConceptCheck', prompt: 'What signals tool execution?' }],
          dataModel: {},
        },
      },
    };

    const lessonSurfaces: Array<{ name: string; html: string }> = [
      {
        name: 'LessonWorkspaceHeader (signed-in)',
        html: renderToStaticMarkup(
          React.createElement(LessonWorkspaceHeader, {
            topicId: 'topic-1-1',
            topicTitle: 'How agents loop',
            lessonPositionInTopic: 1,
            topicLessonCount: 2,
            displayLessonTitle: 'How an agent knows when to stop',
            isGuest: false,
            beats: [sampleBeat],
            totalBeats: 2,
            currentBeatIndex: 0,
            completedBeats: [],
            lessonView: 'step',
            progressBusy: false,
            onGoToStep: () => {},
          })
        ),
      },
      {
        name: 'LessonWorkspaceHeader (guest)',
        html: renderToStaticMarkup(
          React.createElement(LessonWorkspaceHeader, {
            topicId: 'topic-1-1',
            topicTitle: 'How agents loop',
            lessonPositionInTopic: 1,
            topicLessonCount: 2,
            displayLessonTitle: 'How an agent knows when to stop',
            isGuest: true,
            beats: [sampleBeat],
            totalBeats: 2,
            currentBeatIndex: 0,
            completedBeats: [],
            lessonView: 'step',
            progressBusy: false,
            onGoToStep: () => {},
          })
        ),
      },
      {
        name: 'LessonStepContent',
        html: renderToStaticMarkup(
          React.createElement(LessonStepContent, {
            currentBeat: sampleBeat,
            citations: [],
            stepSurfaces: [stepSurface],
            extraSurfaces: [],
            widgetErrors: [],
            faultedSurfaceIds: {},
            namedStepSources: [],
            draftSyncNotice: null,
            onOpenCitation: () => {},
            onRetryLoad: () => {},
            onContinueInChat: () => {},
            renderConflictBanner: () => null,
          })
        ),
      },
      {
        name: 'LessonPersistentBottomBar (step)',
        html: renderToStaticMarkup(
          React.createElement(LessonPersistentBottomBar, {
            lessonView: 'step',
            quizQuestions,
            quizQuestionIndex: 0,
            surfaces: [quizSurface],
            currentBeatIndex: 0,
            totalBeats: 2,
            progressBusy: false,
            progressError: null,
            onOpenTutorSheet: () => {},
            onGoToStep: () => {},
            onAdvanceStep: () => {},
            onStartQuiz: () => {},
            onSelectQuizQuestion: () => {},
            onCompleteLesson: () => {},
          })
        ),
      },
      {
        name: 'LessonPersistentBottomBar (quiz)',
        html: renderToStaticMarkup(
          React.createElement(LessonPersistentBottomBar, {
            lessonView: 'quiz',
            quizQuestions,
            quizQuestionIndex: 0,
            surfaces: [quizSurface],
            currentBeatIndex: 1,
            totalBeats: 2,
            progressBusy: false,
            progressError: null,
            onOpenTutorSheet: () => {},
            onGoToStep: () => {},
            onAdvanceStep: () => {},
            onStartQuiz: () => {},
            onSelectQuizQuestion: () => {},
            onCompleteLesson: () => {},
          })
        ),
      },
      {
        name: 'LessonQuizPanel',
        html: renderToStaticMarkup(
          React.createElement(LessonQuizPanel, {
            quizQuestions,
            questionIndex: 0,
            surfaces: [quizSurface],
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
        ),
      },
      {
        name: 'LessonEndScreen (signed-in)',
        html: renderToStaticMarkup(
          React.createElement(LessonEndScreen, {
            quizQuestions,
            surfaces: [quizSurface],
            nextStep: {
              kind: 'next_lesson',
              href: '/lessons/topic-1-1-lesson-2',
              label: 'Next lesson',
              title: 'Debugging a stuck agent loop',
            },
            busy: false,
            isGuest: false,
            onGoToStep: () => {},
            onRetakeQuiz: () => {},
          })
        ),
      },
      {
        name: 'LessonEndScreen (guest)',
        html: renderToStaticMarkup(
          React.createElement(LessonEndScreen, {
            quizQuestions,
            surfaces: [quizSurface],
            nextStep: {
              kind: 'next_lesson',
              href: '/lessons/topic-1-1-lesson-2',
              label: 'Next lesson',
              title: 'Debugging a stuck agent loop',
            },
            busy: false,
            isGuest: true,
            onGoToStep: () => {},
            onRetakeQuiz: () => {},
          })
        ),
      },
      {
        name: 'AssessmentLockBanner',
        html: renderToStaticMarkup(
          React.createElement(AssessmentLockBanner, {
            lock: {
              attemptId: 'att_1',
              formId: 'tt-1-1-end',
              formKind: 'topic_test',
              topicId: 'topic-1-1',
              title: 'Topic test',
              resumeUrl: '/attempts/att_1',
              startedAt: '2026-12-25T14:00:00.000Z',
              expiresAt: null,
              remainingSeconds: null,
            },
            checking: false,
            onCheckAgain: () => {},
          })
        ),
      },
    ];

    for (const surface of lessonSurfaces) {
      expect(surface.html.length, `${surface.name} should render non-empty HTML`).toBeGreaterThan(0);
      expect(surface.html, `${surface.name} HTML must not mention introspect`).not.toMatch(
        /introspect/i
      );
      expect(stripHtml(surface.html), `${surface.name} text must not mention introspect`).not.toMatch(
        /introspect/i
      );
      const accessibleAttrs = Array.from(
        surface.html.matchAll(/\b(?:aria-label|title)="([^"]*)"/gi),
        (m) => m[1]
      );
      for (const attr of accessibleAttrs) {
        expect(attr, `${surface.name} accessible name must not mention introspect`).not.toMatch(
          /introspect/i
        );
      }
    }
  });

  it('uses Introclaude with zero /introspect/i in Tutor Lesson and Debrief system prompts', () => {
    const lessonPrompt = buildLessonImmutableSystemPrompt({
      lesson: {
        contentReleaseId: 'rel_1',
        lessonId: 'topic-1-1-lesson-1',
        topicId: 'topic-1-1',
        title: 'How an agent knows when to stop',
        slug: 'topic-1-1-lesson-1',
        displayOrder: 1,
        isLab: false,
        contentSha256: 'sha_1',
        blueprint: {},
        sourceRefs: [],
        widgetAssets: [],
      },
      beats: [],
      preloadedCitations: [],
      outOfScopeRules: [],
    });

    const debriefPrompt = buildDebriefImmutableSystemPrompt({
      debriefSummary: {
        attemptId: 'att_1',
        formId: 'tt-1-1-end',
        formKind: 'topic_test',
        formTitle: 'Agentic Loops Topic Test',
        topicId: 'topic-1-1',
        topicTitle: 'How agents loop',
        pinnedContentReleaseId: 'rel_1',
        status: 'submitted',
        submittedAt: '2026-12-25T14:00:00.000Z',
        gradedAt: '2026-12-25T14:00:00.000Z',
        overallScore: {
          accuracyPct: 80,
          correctCount: 4,
          totalItems: 5,
          missedCount: 1,
          unansweredCount: 0,
          flaggedCount: 0,
          elapsedSeconds: 120,
          isPerfectScore: false,
        },
        masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
        topicBreakdown: [],
        taskStatementBreakdown: [],
        itemChips: [],
        recommendedLessons: [],
        resultsUrl: '/attempts/att_1/results',
        topicUrl: '/topics/topic-1-1',
        ungradedDrillsNote: 'Ungraded practice',
        serverBuiltNotice: 'Built on the server',
      },
      preloadedItems: [],
      triageSummaryLines: [],
      preloadedCitations: [],
      outOfScopeRules: [],
    });

    expect(lessonPrompt).toContain('You are the Introclaude Tutor');
    expect(lessonPrompt).not.toMatch(/introspect/i);

    expect(debriefPrompt).toContain('You are the Introclaude CCA-F AI Tutor');
    expect(debriefPrompt).not.toMatch(/introspect/i);
  });

  it('emits Introclaude across RootLayout generateMetadata titles, applicationName, and OpenGraph preview tags with zero /introspect/i', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://introclaude.online');
    vi.stubEnv('VERCEL_ENV', 'production');

    const meta = await generateMetadata();
    expect(meta.applicationName).toBe('Introclaude');
    expect(meta.title).toEqual({
      default: 'Introclaude · Claude Certified Architect exam prep',
      template: '%s · Introclaude',
    });
    expect(meta.openGraph).toMatchObject({
      type: 'website',
      siteName: 'Introclaude',
      title: 'Introclaude · Claude Certified Architect exam prep',
    });

    for (const value of collectStrings(meta)) {
      expect(value, `metadata value must not mention introspect: ${value}`).not.toMatch(
        /introspect/i
      );
    }
  });

  it('preserves internal introspect cookies, storage prefixes, X-Introspect-* headers, widget catalog URI, and WorkOS refusal marker', async () => {
    // 1. Cookies
    expect(GUEST_SESSION_COOKIE_NAME).toBe('introspect-guest-session');
    expect(PENDING_VERIFICATION_COOKIE).toBe('introspect-pending-verification');
    expect(TEST_SESSION_COOKIE_NAME).toBe('introspect_test_session');

    vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'test-outage-receipt-secret-32chars!!');
    const outageRes = assessmentNeonOutage(
      new Request('https://introclaude.online/api/attempts/att_1'),
      'att_1',
      'wos_user_1',
      'mutation',
      'save'
    );
    expect(
      outageRes.headers
        .getSetCookie()
        .some((cookie) => cookie.startsWith('introspect_assessment_outage='))
    ).toBe(true);

    // 2. Browser storage prefixes and keys
    expect(BROWSER_DRAFT_PREFIX).toBe('introspect:draft:');
    expect(ACTIVE_LEARNER_STORAGE_KEY).toBe('introspect:active_learner_id');
    expect(getAttemptBufferStorageKey('lrn_1', 'att_1')).toBe('introspect:attempt:lrn_1:att_1');

    const makeStorage = (entries: Array<[string, string]>) => {
      const map = new Map<string, string>(entries);
      return {
        get length() {
          return map.size;
        },
        key: (idx: number) => Array.from(map.keys())[idx] ?? null,
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
          map.set(k, v);
        },
        removeItem: (k: string) => {
          map.delete(k);
        },
        clear: () => map.clear(),
        keys: () => Array.from(map.keys()),
      };
    };

    const ls = makeStorage([
      ['introspect:draft:1', 'a'],
      ['introspect_exam_buffer_1', 'b'],
      ['unrelated_key', 'keep'],
    ]);
    const ss = makeStorage([
      ['introspect:scroll:s1:t1', '120'],
      ['other_session_key', 'keep'],
    ]);
    vi.stubGlobal('window', { localStorage: ls, sessionStorage: ss });

    const removed = purgeBrowserDraftStorage();
    expect(removed).toBe(3);
    expect(ls.keys()).toEqual(['unrelated_key']);
    expect(ss.keys()).toEqual(['other_session_key']);

    // 3. X-Introspect-* response headers
    const workosOutageRes = await respondToWorkOsOutage(
      new Request('https://introclaude.online/course'),
      0,
      buildWorkOsOutagePayload('session_renewal')
    );
    expect(workosOutageRes.headers.get('X-Introspect-Request-Id')).toMatch(/^req_/);

    const tutorRouteSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/app/api/tutor/route.ts'),
      'utf8'
    );
    for (const headerName of [
      'X-Introspect-Request-Id',
      'X-Introspect-Turn-Id',
      'X-Introspect-Logical-Turn-Id',
      'X-Introspect-Turn-Generation',
      'X-Introspect-Model',
      'X-Introspect-Reasoning-Effort',
      'X-Introspect-Tool-Choice',
      'X-Introspect-Server-Overhead-Ms',
      'X-Introspect-Region',
    ]) {
      expect(tutorRouteSrc).toContain(`'${headerName}'`);
    }

    // 4. Stored widget catalog URI
    expect(SURFACE_CATALOG_ID).toBe('https://introspect.app/catalogs/ccaf/v1/catalog.json');
    expect(SHARED_CATALOG_ID).toBe('https://introspect.app/catalogs/ccaf/v1/catalog.json');

    // 5. WorkOS sign-up refusal metadata marker
    vi.stubEnv('AUTH_SIGN_UP_ENABLED', '');
    const refusedNew = await isRefusedNewLearner(
      { id: 'wos_new_learner', createdAt: new Date().toISOString() },
      { checkAge: true }
    );
    expect(refusedNew).toBe(true);
    expect(mockedUpdateUser).toHaveBeenCalledWith({
      userId: 'wos_new_learner',
      metadata: { introspect_sign_up_refused: 'true' },
    });

    const refusedMarked = await isRefusedNewLearner(
      { id: 'wos_prev_refused', metadata: { introspect_sign_up_refused: 'true' } },
      { checkAge: false }
    );
    expect(refusedMarked).toBe(true);
  });
});
