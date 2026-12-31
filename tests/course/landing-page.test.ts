import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

const mockedHeaders = vi.hoisted(() => ({
  current: new Headers({ host: 'introclaude.online' }),
}));

const mockedCookies = vi.hoisted(() => ({
  map: new Map<string, string>(),
}));

const mockedRedirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`Unexpected redirect to ${url}`);
  })
);

const mockedDb = vi.hoisted(() => ({
  getDbPool: vi.fn(() => {
    throw new Error('Visitor home page must not open a database pool');
  }),
  dbQuery: vi.fn(() => {
    throw new Error('Visitor home page must not query the database');
  }),
}));

const mockedWorkOs = vi.hoisted(() => ({
  withAuth: vi.fn(async () => ({ user: null as { id: string; email?: string | null } | null })),
}));

vi.mock('next/headers', () => ({
  headers: async () => mockedHeaders.current,
  cookies: async () => ({
    get: (name: string) => {
      const value = mockedCookies.map.get(name);
      return value === undefined ? undefined : { name, value };
    },
    getAll: () => Array.from(mockedCookies.map.entries(), ([name, value]) => ({ name, value })),
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: mockedRedirect,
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

vi.mock('@/lib/db/pool', () => ({
  getDbPool: mockedDb.getDbPool,
  dbQuery: mockedDb.dbQuery,
}));

vi.mock('@workos-inc/authkit-nextjs', () => ({
  withAuth: mockedWorkOs.withAuth,
}));

import HomePage from '@/app/page';
import { LandingPage } from '@/components/landing/LandingPage';
import {
  LANDING_PREVIEW_CAPTION,
  LANDING_PREVIEW_LESSON_ID,
  LANDING_PREVIEW_LESSON_TITLE,
  LANDING_PREVIEW_QUESTIONS,
  LANDING_PREVIEW_STEP_TITLE,
  LandingLessonPreview,
} from '@/components/landing/LandingLessonPreview';
import { GUEST_LESSON_ID, GUEST_SESSION_COOKIE_NAME } from '@/lib/auth/guest';
import { CANONICAL_EXAM_DOMAINS } from '@/lib/course/blueprint';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/\s+/g, ' ')
    .trim();
}

function countOccurrences(text: string, needle: string): number {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (text.match(new RegExp(escaped, 'gi')) ?? []).length;
}

function findElementsInTree(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const child of node) findElementsInTree(child, predicate, acc);
    return acc;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (predicate(el)) acc.push(el);
    if (el.props && 'children' in el.props) {
      findElementsInTree(el.props.children as React.ReactNode, predicate, acc);
    }
  }
  return acc;
}

describe('Issue #86 — Home page (LandingPage)', () => {
  it('renders visitor view with verbatim headline/subline, single primary CTA, VisitorHeader, 3 How it works steps, 5 plain domains without weights, and single CCAR-F v1.2 mention', () => {
    const html = renderToStaticMarkup(React.createElement(LandingPage, { learner: null }));
    const text = stripHtml(html);

    // Header: VisitorHeader (Logo + About the exam + Sign in; no jump links, no Sign out, no Create a free account)
    expect(html).toContain('aria-label="Introclaude home"');
    expect(html).toContain('href="/course/overview"');
    expect(html).toContain('href="/sign-in"');
    expect(html).not.toContain('data-testid="account-menu"');
    expect(text).not.toContain('Sign out');
    expect(text).not.toContain('Create a free account');
    expect(html).not.toContain('href="/sign-up"');
    expect(html).not.toContain('href="#how-it-works"');
    expect(html).not.toContain('href="#exam-domains"');
    expect(html).not.toContain('href="#the-exam"');

    // Main landmark
    expect(html).toMatch(
      /<main[^>]*id="main-content"[^>]*tabindex="-1"|<main[^>]*tabindex="-1"[^>]*id="main-content"/i
    );

    // Verbatim top hero copy
    expect(html).toMatch(/<h1\b[^>]*>Get ready for the Claude Certified Architect exam<\/h1>/);
    expect(text).toContain(
      "Short lessons with an AI Tutor beside you. Read a little, try it, and ask about anything that isn't clear. No experience with Claude is needed."
    );
    expect(text).not.toContain("You don't need any background in agents.");

    // Exactly ONE .btn-primary on the page linking to Lesson 1.1.1 + free helper note
    const primaryButtons = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
    expect(primaryButtons).toHaveLength(1);
    expect(html).toContain(`href="/lessons/${GUEST_LESSON_ID}"`);
    expect(text).toContain('Try the first lesson');
    expect(text).toContain('Free. No account needed for the first lesson.');
    expect(text).not.toContain('Go to Course');

    // Interactive product preview present
    expect(html).toContain('data-testid="landing-lesson-preview"');
    expect(text).toContain(`Lesson 1 · ${LANDING_PREVIEW_LESSON_TITLE}`);
    expect(text).toContain(LANDING_PREVIEW_STEP_TITLE);
    expect(text).toContain('Claude asks');
    expect(text).toContain('your code runs it');
    expect(text).toContain('Claude reads the result');
    expect(text).toContain('What does the harness do?');
    expect(text).toContain('Show me a real example');
    expect(text).toContain(LANDING_PREVIEW_CAPTION);

    // How it works: exactly 3 steps (not 4), verbatim copy
    const howSectionMatch = html.match(
      /<section[^>]*aria-labelledby="how-heading"[\s\S]*?<\/section>/
    );
    expect(howSectionMatch).not.toBeNull();
    const howListItems = howSectionMatch![0].match(/<li\b/g) ?? [];
    expect(howListItems).toHaveLength(3);
    const howText = stripHtml(howSectionMatch![0]);
    expect(howText).toContain('How it works');
    expect(howText).toContain(
      'Learn. Every lesson is four small steps, each with something to try.'
    );
    expect(howText).toContain(
      'Ask. The Tutor sits beside every lesson and points you to the official docs.'
    );
    expect(howText).toContain(
      "Check. Each lesson ends with a three-question quiz. When you're ready, take a full mock exam."
    );

    // What you'll learn: all 5 Exam Domains with plainLine, official title, and weight % in Inset Grouped card (zero bars / objective numbers)
    const domainsSectionMatch = html.match(
      /<section[^>]*aria-labelledby="domains-heading"[\s\S]*?<\/section>/
    );
    expect(domainsSectionMatch).not.toBeNull();
    const domainsHtml = domainsSectionMatch![0];
    const domainsText = stripHtml(domainsHtml);
    expect(domainsText).toContain("What you'll learn");
    for (const domain of CANONICAL_EXAM_DOMAINS) {
      expect(domainsText).toContain(domain.plainLine);
      expect(domainsText).toContain(domain.title);
      expect(domainsText).toContain(`${domain.weightPercent}% of the exam`);
      expect(domainsText).not.toContain(domain.taskStatementRange);
    }
    expect(domainsText).not.toContain('Exam objectives');
    expect(domainsText).not.toMatch(/\b\d+\s+Topics\b/i);
    expect(domainsHtml).not.toContain('style="width:');

    // The exam: 3-stat tabular strip + partner-network paragraph + quiet link to About the exam
    const examSectionMatch = html.match(
      /<section[^>]*aria-labelledby="exam-heading"[\s\S]*?<\/section>/
    );
    expect(examSectionMatch).not.toBeNull();
    const examHtml = examSectionMatch![0];
    const examText = stripHtml(examHtml);
    expect(examText).toContain('The exam');
    expect(examText).toContain('60');
    expect(examText).toContain('Questions');
    expect(examText).toContain('120 min');
    expect(examText).toContain('Time limit');
    expect(examText).toContain('720 / 1000');
    expect(examText).toContain('Passing score');
    expect(examText).toContain(
      'Claude Certified Architect – Foundations (CCAR-F v1.2): 60 questions in 120 minutes, and 720 out of 1000 to pass. For now, only people at companies in the Claude Partner Network can book it. Anyone can take this course.'
    );
    expect(examHtml).toContain('href="/course/overview"');
    expect(examText).toContain('About the exam');

    // "CCAR-F v1.2" appears EXACTLY ONCE across the entire page
    expect(countOccurrences(text, 'CCAR-F v1.2')).toBe(1);
    expect(text).not.toMatch(/introspect/i);
    expect(html).not.toMatch(/introspect/i);
  });

  it('renders signed-in view with TopNav, learner email, Sign out, Go to Course CTA, and zero Create a free account links', () => {
    const html = renderToStaticMarkup(
      React.createElement(LandingPage, { learner: { email: 'architect@partner.example' } })
    );
    const text = stripHtml(html);

    expect(html).toContain('data-testid="account-menu"');
    expect(text).toContain('architect@partner.example');
    expect(text).toContain('Sign out');
    expect(html).not.toContain('href="/sign-in"');
    expect(html).not.toContain('href="/sign-up"');
    expect(text).not.toContain('Create a free account');

    const primaryButtons = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
    expect(primaryButtons).toHaveLength(1);
    expect(html).toContain('href="/course"');
    expect(text).toContain('Go to Course');
    expect(text).not.toContain('Try the first lesson');
    expect(text).not.toContain('Free. No account needed for the first lesson.');
    expect(countOccurrences(text, 'CCAR-F v1.2')).toBe(1);
  });
});

describe('Issue #86 AC #4 — Preview content-file sync with Lesson 1.1.1 YAML', () => {
  it('matches lesson_id, learner_title, Step 1 title, and starter questions from content/lessons/domain-1/topic-1-1-lesson-1.yaml', () => {
    const lessonYamlPath = path.join(
      REPO_ROOT,
      'content/lessons/domain-1/topic-1-1-lesson-1.yaml'
    );
    const parsed = parseYaml(fs.readFileSync(lessonYamlPath, 'utf8')) as {
      lesson_id: string;
      learner_title: string;
      teaching_beats: Array<{
        beat_id: string;
        learner: {
          title: string;
          explain: string;
          starters: string[];
        };
      }>;
    };

    const step1 = parsed.teaching_beats[0];
    expect(step1).toBeDefined();

    expect(LANDING_PREVIEW_LESSON_ID).toBe(parsed.lesson_id);
    expect(LANDING_PREVIEW_LESSON_ID).toBe(GUEST_LESSON_ID);
    expect(LANDING_PREVIEW_LESSON_TITLE).toBe(parsed.learner_title);
    expect(LANDING_PREVIEW_STEP_TITLE).toBe(step1.learner.title);
    expect(LANDING_PREVIEW_STEP_TITLE).toBe('An agent is a loop');

    for (const q of LANDING_PREVIEW_QUESTIONS) {
      expect(step1.learner.starters).toContain(q.question);
    }

    const html = renderToStaticMarkup(React.createElement(LandingPage, { learner: null }));
    const text = stripHtml(html);
    expect(text).toContain(parsed.learner_title);
    expect(text).toContain(step1.learner.title);
  });
});

describe('Issue #86 — Zero database reads for visitors on src/app/page.tsx', () => {
  beforeEach(() => {
    mockedHeaders.current = new Headers({ host: 'introclaude.online' });
    mockedCookies.map.clear();
    mockedRedirect.mockClear();
    mockedDb.getDbPool.mockClear();
    mockedDb.dbQuery.mockClear();
    mockedWorkOs.withAuth.mockReset();
    mockedWorkOs.withAuth.mockResolvedValue({ user: null });
    vi.stubEnv('APP_ORIGIN', 'https://introclaude.online');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('WORKOS_CLIENT_ID', 'client_test_123');
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'test-password-at-least-32-chars-long!!');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('never imports database pool or query modules in src/app/page.tsx', () => {
    const pageSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/app/page.tsx'), 'utf8');
    expect(pageSrc).not.toContain('getDbPool');
    expect(pageSrc).not.toContain('dbQuery');
    expect(pageSrc).not.toContain('@/lib/db/');
    expect(pageSrc).not.toContain('getCourseOutline');
    expect(pageSrc).not.toContain('getCourseHomeForLearner');
  });

  it('renders / for an unauthenticated visitor (even with a guest cookie) with zero DB pool/query calls', async () => {
    mockedCookies.map.set(GUEST_SESSION_COOKIE_NAME, 'fake-guest-cookie-value');

    const element = await HomePage();
    const html = renderToStaticMarkup(element);
    const text = stripHtml(html);

    expect(mockedRedirect).not.toHaveBeenCalled();
    expect(mockedDb.getDbPool).not.toHaveBeenCalled();
    expect(mockedDb.dbQuery).not.toHaveBeenCalled();
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain(`href="/lessons/${GUEST_LESSON_ID}"`);
    expect(text).toContain('Get ready for the Claude Certified Architect exam');
  });

  it('passes signed-in learner email to LandingPage when session is valid and falls back safely to visitor view if session lookup throws', async () => {
    mockedWorkOs.withAuth.mockResolvedValueOnce({
      user: { id: 'wos_signed_in_1', email: 'member@partner.example' },
    });
    mockedDb.dbQuery.mockResolvedValueOnce({
      rows: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          workos_user_id: 'wos_signed_in_1',
          email: 'member@partner.example',
          created_at: '2026-12-25T00:00:00.000Z',
          updated_at: '2026-12-25T00:00:00.000Z',
        },
      ],
    } as never);

    const signedInEl = await HomePage();
    const signedInHtml = renderToStaticMarkup(signedInEl);
    expect(signedInHtml).toContain('data-testid="account-menu"');
    expect(signedInHtml).toContain('member@partner.example');
    expect(signedInHtml).toContain('href="/course"');
    expect(stripHtml(signedInHtml)).toContain('Go to Course');

    // If session lookup fails (e.g. transient DB error for a signed-in cookie), / still serves the visitor page
    mockedWorkOs.withAuth.mockResolvedValueOnce({
      user: { id: 'wos_signed_in_2', email: 'outage@partner.example' },
    });
    mockedDb.dbQuery.mockRejectedValueOnce(new Error('DB temporarily unavailable'));

    const fallbackEl = await HomePage();
    const fallbackHtml = renderToStaticMarkup(fallbackEl);
    expect(fallbackHtml).toContain('href="/sign-in"');
    expect(fallbackHtml).toContain(`href="/lessons/${GUEST_LESSON_ID}"`);
  });
});

describe('Issue #86 — Interactive LandingLessonPreview (zero network requests + aria-live)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.doUnmock('react');
  });

  it('pressing both pre-written question buttons displays each question and exact answer in an aria-live="polite" region with zero fetch calls', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('LandingLessonPreview must never call fetch');
    });
    vi.stubGlobal('fetch', fetchSpy);

    const stateSlots: unknown[] = [];
    let cursor = 0;

    const actualReact = await vi.importActual<typeof import('react')>('react');
    const useStateMock = <T,>(initial: T | (() => T)): [T, React.Dispatch<React.SetStateAction<T>>] => {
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

    vi.resetModules();
    vi.doMock('react', () => ({
      ...actualReact,
      default: actualReact,
      useState: useStateMock,
    }));

    const { LandingLessonPreview: InteractivePreview } = await import(
      '@/components/landing/LandingLessonPreview'
    );

    const renderTree = () => {
      cursor = 0;
      return InteractivePreview();
    };

    // 1. Initial render: live region mounted, both buttons unselected, honest caption present, 0 fetch calls
    let tree = renderTree();
    let html = renderToStaticMarkup(tree);
    expect(html).toMatch(/aria-live="polite"/);
    expect(html).toContain('data-testid="landing-preview-tutor-response"');
    expect(html).toContain(LANDING_PREVIEW_CAPTION);
    expect(html).not.toContain('data-testid="landing-preview-tutor-answer"');

    let buttons = findElementsInTree(tree, (el) => el.type === 'button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].props['aria-pressed']).toBe(false);
    expect(buttons[1].props['aria-pressed']).toBe(false);

    // 2. Click question 1: "What does the harness do?"
    const onClickQ1 = buttons[0].props.onClick as () => void;
    onClickQ1();
    tree = renderTree();
    html = renderToStaticMarkup(tree);
    const liveMatch1 = html.match(
      /<div[^>]*data-testid="landing-preview-tutor-response"[^>]*>([\s\S]*?)<\/div>/
    );
    expect(liveMatch1).not.toBeNull();
    expect(liveMatch1![0]).toContain('aria-live="polite"');
    const liveText1 = stripHtml(liveMatch1![1]);
    expect(liveText1).toContain('What does the harness do?');
    expect(liveText1).toContain(
      "It's the program around Claude. Claude asks for a tool, the harness runs it and hands back the result."
    );

    buttons = findElementsInTree(tree, (el) => el.type === 'button');
    expect(buttons[0].props['aria-pressed']).toBe(true);
    expect(buttons[1].props['aria-pressed']).toBe(false);

    // 3. Click question 2: "Show me a real example"
    const onClickQ2 = buttons[1].props.onClick as () => void;
    onClickQ2();
    tree = renderTree();
    html = renderToStaticMarkup(tree);
    const liveMatch2 = html.match(
      /<div[^>]*data-testid="landing-preview-tutor-response"[^>]*>([\s\S]*?)<\/div>/
    );
    expect(liveMatch2).not.toBeNull();
    expect(liveMatch2![0]).toContain('aria-live="polite"');
    const liveText2 = stripHtml(liveMatch2![1]);
    expect(liveText2).toContain('Show me a real example');
    expect(liveText2).toContain(
      'A customer wants a refund. Claude asks for the order, your code looks it up, and Claude sees it was already refunded. So it skips the refund and replies.'
    );

    buttons = findElementsInTree(tree, (el) => el.type === 'button');
    expect(buttons[0].props['aria-pressed']).toBe(false);
    expect(buttons[1].props['aria-pressed']).toBe(true);

    // Zero network requests across initial render + both clicks
    expect(fetchSpy).not.toHaveBeenCalled();

    // Sanity check: component source itself contains no fetch calls
    const previewSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/landing/LandingLessonPreview.tsx'),
      'utf8'
    );
    expect(previewSrc).not.toMatch(/\bfetch\s*\(/);
  });
});
