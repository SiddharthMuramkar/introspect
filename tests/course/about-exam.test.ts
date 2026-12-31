import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

const mockedAuth = vi.hoisted(() => ({
  getCurrentLearner: vi.fn(),
}));

const mockedDb = vi.hoisted(() => ({
  getDbPool: vi.fn(),
}));

const mockedContent = vi.hoisted(() => ({
  getCourseOutline: vi.fn(),
  getExamWords: vi.fn(),
  getGuideDifferences: vi.fn(),
}));

const mockedCourseHome = vi.hoisted(() => ({
  getCourseHomeForLearner: vi.fn(),
}));

const mockedRedirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`Unexpected redirect to ${url}`);
  })
);

const mockedCookies = vi.hoisted(() =>
  vi.fn(async () => ({
    get: () => undefined,
  }))
);

vi.mock('next/headers', () => ({
  cookies: mockedCookies,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/course/overview',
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

vi.mock('@/lib/auth/session', () => ({
  getCurrentLearner: mockedAuth.getCurrentLearner,
}));

vi.mock('@/lib/db/pool', () => ({
  getDbPool: mockedDb.getDbPool,
}));

vi.mock('@/lib/content/projections', () => ({
  getCourseOutline: mockedContent.getCourseOutline,
  getExamWords: mockedContent.getExamWords,
  getGuideDifferences: mockedContent.getGuideDifferences,
}));

vi.mock('@/lib/course/home-service', () => ({
  getCourseHomeForLearner: mockedCourseHome.getCourseHomeForLearner,
}));

import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import CourseOverviewPage from '@/app/course/overview/page';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import {
  CourseOverviewView,
  type CourseOverviewObjective,
  type CourseOverviewTopic,
} from '@/components/course/CourseOverviewView';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import {
  ANTHROPIC_CERTIFICATION_LINKS,
  CANONICAL_EXAM_DOMAINS,
  CANONICAL_EXAM_TOPICS,
} from '@/lib/course/blueprint';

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
    .replace(/\s+/g, ' ')
    .trim();
}

function countOccurrences(text: string, needle: string): number {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (text.match(new RegExp(escaped, 'gi')) ?? []).length;
}

function extractHrefs(html: string): string[] {
  return Array.from(html.matchAll(/\bhref="([^"]+)"/g), (match) => match[1]);
}

function loadCanonicalSyllabusData(): {
  domainObjectives: Record<string, CourseOverviewObjective[]>;
  domainTopics: Record<string, CourseOverviewTopic[]>;
  allObjectives: Array<{ domainId: string; taskStatementId: string; title: string }>;
} {
  const raw = fs.readFileSync(path.join(REPO_ROOT, 'content/syllabus.yaml'), 'utf8');
  const parsed = parseYaml(raw) as {
    task_statements: Array<{
      task_statement_id: string;
      domain_id: string;
      title: string;
    }>;
    topics: Array<{
      topic_id: string;
      domain_id: string;
      title: string;
      learner_title?: string;
    }>;
  };

  const domainObjectives: Record<string, CourseOverviewObjective[]> = {};
  const allObjectives: Array<{ domainId: string; taskStatementId: string; title: string }> = [];
  for (const ts of parsed.task_statements) {
    const list = domainObjectives[ts.domain_id] ?? [];
    list.push({ taskStatementId: ts.task_statement_id, title: ts.title });
    domainObjectives[ts.domain_id] = list;
    allObjectives.push({
      domainId: ts.domain_id,
      taskStatementId: ts.task_statement_id,
      title: ts.title,
    });
  }

  const domainTopics: Record<string, CourseOverviewTopic[]> = {};
  for (const topic of parsed.topics) {
    const list = domainTopics[topic.domain_id] ?? [];
    list.push({
      topicId: topic.topic_id,
      title: topic.learner_title ?? topic.title,
      href: `/topics/${topic.topic_id}`,
    });
    domainTopics[topic.domain_id] = list;
  }

  return { domainObjectives, domainTopics, allObjectives };
}

describe('Issue #85 — VisitorHeader', () => {
  it('shows Logo, About the exam, and Sign in; sets aria-current only on /course/overview; omits signed-in & sign-up copy', () => {
    const overviewHtml = renderToStaticMarkup(
      React.createElement(VisitorHeader, { currentPath: '/course/overview' })
    );
    const overviewText = stripHtml(overviewHtml);

    expect(overviewHtml).toContain('aria-label="Introclaude home"');
    expect(overviewHtml).toContain('href="/"');
    expect(overviewHtml).toMatch(
      /href="\/course\/overview"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/course\/overview"/
    );
    expect(overviewHtml).toContain('href="/sign-in"');
    expect(overviewText).toContain('About the exam');
    expect(overviewText).toContain('Sign in');
    expect(overviewText).not.toContain('Sign out');
    expect(overviewText).not.toContain('Course');
    expect(overviewText).not.toContain('Mock exams');
    expect(overviewText).not.toContain('Create a free account');

    const homeHtml = renderToStaticMarkup(React.createElement(VisitorHeader, { currentPath: '/' }));
    expect(homeHtml).toContain('href="/course/overview"');
    expect(homeHtml).not.toContain('aria-current="page"');
  });
});

describe('Issue #85 — About the exam (CourseOverviewView)', () => {
  const { domainObjectives, domainTopics, allObjectives } = loadCanonicalSyllabusData();

  it('renders visitor view with VisitorHeader, 4 Q&As outside details, 5 closed details, 1 primary CTA, zero sign-in-wall links, and all live Anthropic facts', () => {
    expect(allObjectives).toHaveLength(30);

    const html = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: false,
        learnerEmail: null,
        domainObjectives,
        domainTopics,
      })
    );
    const text = stripHtml(html);

    // Header: VisitorHeader, no TopNav / Sign out
    expect(html).toContain('href="/sign-in"');
    expect(html).not.toContain('data-testid="account-menu"');
    expect(text).not.toContain('Sign out');
    expect(text).not.toContain('Mock exams');
    expect(text).not.toContain('Create a free account');

    // Split HTML before the first <details> to verify what is visible without opening anything
    const firstDetailsIdx = html.indexOf('<details');
    expect(firstDetailsIdx).toBeGreaterThan(0);
    const aboveDetailsHtml = html.slice(0, firstDetailsIdx);
    const aboveDetailsText = stripHtml(aboveDetailsHtml);

    // Four Q&As visible at the top outside <details>
    expect(aboveDetailsText).toContain("What's in it?");
    expect(aboveDetailsText).toContain('60 multiple-choice questions across four scenarios');
    expect(aboveDetailsText).toContain('How long is it?');
    expect(aboveDetailsText).toContain('120 minutes');
    expect(aboveDetailsText).toContain('What score passes?');
    expect(aboveDetailsText).toContain('720 out of 1000');
    expect(aboveDetailsText).toContain('Who can take it?');
    expect(aboveDetailsText).toContain(
      'People who work at a company in the Claude Partner Network, using their work email. Anyone can take this course.'
    );

    // Exactly ONE .btn-primary on the page, sitting outside <details>, linking to Guest Lesson 1.1.1
    const allPrimaryButtons = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
    expect(allPrimaryButtons).toHaveLength(1);
    expect(aboveDetailsHtml).toContain('btn-primary');
    expect(aboveDetailsHtml).toContain(`href="/lessons/${GUEST_LESSON_ID}"`);
    expect(aboveDetailsText).toContain('Try the first lesson');

    // Seven closed <details> sections with exact summary headings (5 original + Exam words + Guide differences)
    const detailsOpenTags = html.match(/<details\b[^>]*>/g) ?? [];
    expect(detailsOpenTags).toHaveLength(7);
    for (const tag of detailsOpenTags) {
      expect(tag).not.toMatch(/\bopen(?:=|\s|>)/i);
    }

    const summaryTexts = Array.from(
      html.matchAll(/<summary\b[^>]*>([\s\S]*?)<\/summary>/g),
      (m) => stripHtml(m[1])
    );
    expect(summaryTexts).toEqual([
      'The five areas and how much each counts',
      'All 30 exam objectives',
      "What isn't on the exam",
      'How we score your practice',
      'Booking, fees and retakes',
      'Exam words',
      "Where the exam guide and today's docs differ",
    ]);

    // Section 1: 4 of 6 enterprise scenarios, course structure counts, 5 domains with plain lines, official names, weights, and all 19 topic titles
    expect(aboveDetailsText).not.toContain('4 of 6 enterprise scenarios');
    expect(text).toContain('4 of 6 enterprise scenarios');
    expect(text).toContain('38 lessons');
    expect(text).toContain('22 topic tests');
    expect(text).toContain('4 mock exams');
    for (const domain of CANONICAL_EXAM_DOMAINS) {
      expect(text).toContain(domain.plainLine);
      expect(text).toContain(domain.title);
      expect(text).toContain(`${domain.weightPercent}% of the exam`);
    }
    for (const topic of CANONICAL_EXAM_TOPICS) {
      expect(text).toContain(topic.title);
    }

    // Section 2: all 30 official Anthropic exam objectives intact
    for (const obj of allObjectives) {
      expect(text).toContain(`Exam objective ${obj.taskStatementId}`);
      expect(text).toContain(obj.title);
    }

    // Section 3: out-of-scope boundaries preserved without §17
    expect(text).toContain('Amazon Bedrock');
    expect(text).toContain('Google Vertex AI');
    expect(text).toContain('Microsoft Foundry');
    expect(text).toContain('SSO/SAML/SCIM');
    expect(text).toContain('OAuth server');
    expect(text).toContain('GUI computer use');
    expect(text).toContain('Streaming/SSE');
    expect(text).toContain('vector databases');
    expect(text).toContain('CCAR-P');

    // Section 4: practice scoring & Tutor neutrality
    expect(text).toContain('Introclaude’s 80% practice target');
    expect(text).toContain('720/1000');
    expect(text).toContain('Needs review');
    expect(text).toContain('Almost there');
    expect(text).toContain('Mastered');
    expect(text).toContain(
      "If you take a topic test again on the same day, that run is practice and doesn't change your status."
    );
    expect(text).toContain('Mock exam scores stay separate');
    expect(text).toContain('Tutor stays off during topic tests and mock exams');

    // Section 5: verified live Anthropic facts (2026-12-25) & official links
    expect(text).toContain('$125 USD');
    expect(text).toContain('50% off');
    expect(text).toContain('100% off through December 31, 2026');
    expect(text).toContain('Select, Preferred, and Global Premier');
    expect(text).toContain('Registered and Certified');
    expect(text).toContain('November 12, 2026');
    expect(text).toContain('Anthropic Partner Academy');
    expect(text).toContain('once per year');
    expect(text).toContain('no separate Pearson VUE username or password');
    expect(text).toContain('7–10 business days');
    expect(text).toContain('partner-support@anthropic.com');
    expect(text).toContain('18 or older');
    expect(text).toContain('public Claude Academy');
    expect(text).toContain('OnVUE');
    expect(text).toContain('135 minutes');
    expect(text).toContain('100–1,000');
    expect(text).toContain('Credly');
    expect(text).toContain('12 months');
    expect(text).toContain('English and Japanese only');
    expect(text).toContain('closed book');
    expect(text).toContain('English is your second language');
    expect(text).toContain('3 to 5 business days');
    expect(text).toContain('Checked on December 27, 2026');
    expect(text).toContain('48 hours');
    expect(text).toContain('1 hour');
    expect(text).toContain('14 days');
    expect(text).toContain('30 days');
    expect(text).toContain('90 days');
    expect(text).toContain('4 attempts in any rolling 12-month period');
    expect(text).toContain('separate exam fee per attempt');
    for (const link of ANTHROPIC_CERTIFICATION_LINKS) {
      expect(html).toContain(`href="${link.href}"`);
      expect(text).toContain(link.label);
    }

    // Zero sign-in-wall links anywhere for visitors
    const allowedVisitorHrefs = new Set<string>([
      '/',
      '/course/overview',
      '/sign-in',
      `/lessons/${GUEST_LESSON_ID}`,
      'mailto:support@introclaude.online',
      ...ANTHROPIC_CERTIFICATION_LINKS.map((l) => l.href),
    ]);
    for (const href of extractHrefs(html)) {
      expect(allowedVisitorHrefs.has(href), `Unexpected visitor href: ${href}`).toBe(true);
    }

    // Strict copy hygiene
    expect(countOccurrences(text, 'CCAR-F v1.2')).toBe(1);
    expect(text).not.toContain('§');
    expect(text).not.toMatch(/\bCPN\b/);
    expect(text).not.toMatch(/\bCourse Home\b/i);
    expect(text).not.toMatch(/introspect/i);
    expect(html).not.toMatch(/introspect/i);
  });

  it('renders signed-in view with TopNav, learner email, single next-step primary CTA with next-step headline beside it, dynamic course counts, and linked topics', () => {
    const html = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: true,
        learnerEmail: 'architect@partner.example',
        primaryAction: {
          href: '/attempts/att_mock_1',
          ctaLabel: 'Resume mock exam',
          headline: 'Mock exam 1',
        },
        domainObjectives,
        domainTopics,
        courseCounts: {
          lessons: 12,
          topicTests: 5,
          mockExams: 2,
        },
      })
    );
    const text = stripHtml(html);

    expect(html).toContain('data-testid="account-menu"');
    expect(text).toContain('architect@partner.example');
    expect(text).toContain('Sign out');
    expect(html).not.toContain('href="/sign-in"');

    const primaryButtons = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
    expect(primaryButtons).toHaveLength(1);
    expect(html).toContain('href="/attempts/att_mock_1"');
    expect(html).toMatch(/data-testid="overview-primary-cta"[^>]*>Resume mock exam<\/a>/);
    expect(html).toMatch(
      /data-testid="overview-primary-headline"[^>]*>Next: <span[^>]*>Mock exam 1<\/span><\/p>/
    );
    expect(text).toContain('Next: Mock exam 1');
    expect(text).not.toContain('Try the first lesson');
    expect(text).toContain('12 lessons, 5 topic tests, and 2 mock exams');

    // Signed-in learners get topic links inside Area 1
    expect(html).toContain('href="/topics/topic-1-1"');
  });

  it('keeps signed-in chrome, canonical count fallbacks, and fallback CTA when learner email is null or primaryAction is omitted', () => {
    const html = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: true,
        learnerEmail: null,
        courseCounts: {
          lessons: 0,
          topicTests: 0,
          mockExams: 0,
        },
      })
    );
    const text = stripHtml(html);

    expect(html).toContain('data-testid="account-menu"');
    expect(html).not.toContain('href="/sign-in"');
    expect(html).toContain('href="/course"');
    expect(text).toContain('Go to course');
    expect(html).not.toContain('data-testid="overview-primary-headline"');
    expect(text).toContain('38 lessons, 22 topic tests, and 4 mock exams');
  });
});

describe('Issue #85 — CourseOverviewPage server loader, sitemap, and robots', () => {
  beforeEach(() => {
    mockedAuth.getCurrentLearner.mockReset();
    mockedDb.getDbPool.mockReset();
    mockedContent.getCourseOutline.mockReset();
    mockedContent.getExamWords.mockReset();
    mockedContent.getGuideDifferences.mockReset();
    mockedContent.getExamWords.mockResolvedValue([]);
    mockedContent.getGuideDifferences.mockResolvedValue([]);
    mockedCourseHome.getCourseHomeForLearner.mockReset();
    mockedRedirect.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('renders visitor page without redirecting or calling getCourseHomeForLearner, and survives an empty DB release', async () => {
    const fakePool = { query: vi.fn() };
    mockedAuth.getCurrentLearner.mockResolvedValue(null);
    mockedDb.getDbPool.mockResolvedValue(fakePool);
    mockedContent.getCourseOutline.mockResolvedValue(null);

    const element = await CourseOverviewPage();
    const html = renderToStaticMarkup(element);
    const text = stripHtml(html);

    expect(mockedRedirect).not.toHaveBeenCalled();
    expect(mockedContent.getCourseOutline).toHaveBeenCalledWith(fakePool, undefined, 'ccar-f');
    expect(mockedCourseHome.getCourseHomeForLearner).not.toHaveBeenCalled();
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain(`href="/lessons/${GUEST_LESSON_ID}"`);
    expect(text).toContain('Try the first lesson');
    expect(text).toContain('Agentic Architecture & Orchestration');
    expect(text).toContain('How agents loop');
  });

  it('awaits getCourseOutline before getCourseHomeForLearner for signed-in learners and renders their next-step CTA + headline', async () => {
    const fakePool = { query: vi.fn() };
    const callOrder: string[] = [];
    mockedAuth.getCurrentLearner.mockResolvedValue({
      learnerId: 'lrn_42',
      workosUserId: 'wos_42',
      userId: 'lrn_42',
      email: 'dev@partner.example',
      authMethod: 'cookie',
      sessionId: 'sess_42',
    });
    mockedDb.getDbPool.mockResolvedValue(fakePool);
    mockedContent.getCourseOutline.mockImplementation(async () => {
      callOrder.push('outline:start');
      await Promise.resolve();
      callOrder.push('outline:done');
      return {
        contentReleaseId: 'rel_1',
        course: {
          courseId: 'ccar-f-v1.2',
          title: 'Claude Certified Architect – Foundations',
          examCode: 'CCA-F',
          examGuideVersion: '1.2',
          summary: 'Course',
          outOfScopeRules: [],
        },
        examDomains: [
          {
            domainId: 'd1',
            title: 'Agentic Architecture & Orchestration',
            weightPercent: 27,
            displayOrder: 1,
            taskStatements: [
              {
                taskStatementId: '1.1',
                title: 'Design and implement agentic loops for autonomous task execution',
                description: '',
                examGuideVersion: '1.2',
                isV12Addition: false,
                displayOrder: 1,
              },
            ],
            topics: [
              {
                topicId: 'topic-1-1',
                title: 'Topic 1.1: Agentic Loop Mechanics',
                learnerTitle: 'How agents loop',
                summary: '',
                displayOrder: 1,
                taskStatementIds: ['1.1'],
                lessons: [],
                topicTests: [],
              },
            ],
          },
        ],
        mockExams: [],
      };
    });
    mockedCourseHome.getCourseHomeForLearner.mockImplementation(async () => {
      callOrder.push('home:start');
      return {
        primaryAction: {
          ctaHref: '/lessons/topic-1-2-lesson-1',
          ctaLabel: 'Continue lesson',
          headline: 'Splitting work across subagents',
        },
      };
    });

    const element = await CourseOverviewPage();
    const html = renderToStaticMarkup(element);
    const text = stripHtml(html);

    expect(mockedRedirect).not.toHaveBeenCalled();
    expect(callOrder).toEqual(['outline:start', 'outline:done', 'home:start']);
    expect(mockedCourseHome.getCourseHomeForLearner).toHaveBeenCalledWith(fakePool, 'lrn_42', {
      calendarCtx: null,
    });
    expect(html).toContain('data-testid="account-menu"');
    expect(text).toContain('dev@partner.example');
    expect(html).toContain('href="/lessons/topic-1-2-lesson-1"');
    expect(html).toMatch(/data-testid="overview-primary-cta"[^>]*>Continue lesson<\/a>/);
    expect(text).toContain('Next: Splitting work across subagents');
    expect(text).toContain('Exam objective 1.1');
    expect(html).toContain('href="/topics/topic-1-1"');
    expect(text).toContain('4 of 6 enterprise scenarios');
    expect(text).toContain('38 lessons, 22 topic tests, and 4 mock exams');
  });

  it('includes /course/overview in sitemap() and explicitly allows it in robots() while disallowing /course and /topics/', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://introclaude.online');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('AUTH_SIGN_UP_ENABLED', '');

    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls).toContain('https://introclaude.online/');
    expect(urls).toContain('https://introclaude.online/course/overview');

    const prodRobots = robots();
    const rule = Array.isArray(prodRobots.rules) ? prodRobots.rules[0] : prodRobots.rules;
    const allowList = Array.isArray(rule.allow) ? rule.allow : [rule.allow];
    const disallowList = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow];

    expect(allowList).toContain('/');
    expect(allowList).toContain('/course/overview');
    expect(disallowList).toContain('/course');
    expect(disallowList).toContain('/topics/');
  });
});
