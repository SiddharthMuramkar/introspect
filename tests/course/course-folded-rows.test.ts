import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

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
  CourseHomeView,
  getExamDomainRowStatus,
  resolveOpenExamDomainId,
} from '@/components/course/CourseHomeView';
import { TopicContentList } from '@/components/course/TopicContentList';
import {
  resolveCourseHomePrimaryAction,
  type CourseHomeDTO,
  type CourseHomeExamDomainDTO,
  type CourseHomeMockExamDTO,
  type CourseHomeTopicLessonSummaryDTO,
  type CourseHomeTopicSummaryDTO,
  type CourseHomeTopicTestSummaryDTO,
} from '@/lib/course/home-service';
import {
  compareTopicTestsForDisplay,
  EXAM_DOMAIN_PLAIN_LINES,
  formatLearnerTitle,
  formatTopicTestName,
} from '@/lib/course/learner-copy';
import { createNotStartedMastery, type MasterySummaryDTO } from '@/lib/mastery/types';
import type { OpenReviewFlagDTO } from '@/lib/mocks/types';
import {
  CCAR_F_COURSE_SWEEP_ENTRY,
  resolveCourseSweepPaths,
  resolveSweepCourses,
  type CourseSweepEntry,
} from '../helpers/course-registry';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeMastery(
  band: MasterySummaryDTO['band'],
  accuracyPct: number | null,
  correctSlots = 0,
  coveredSlots = 0,
  requiredSlots = 6
): MasterySummaryDTO {
  const bandLabel: Record<MasterySummaryDTO['band'], string> = {
    not_started: 'Not started',
    needs_review: 'Needs review',
    developing: 'Almost there',
    mastered: 'Mastered',
  };
  return {
    band,
    bandLabel: bandLabel[band],
    accuracyPct,
    correctSlots,
    coveredSlots,
    requiredSlots,
  };
}

/**
 * Loads the REAL domain / topic / lesson / topic-test release shape for a registered course
 * directly from its `syllabus.yaml`, `lessons/**`, and `release-manifest.yaml`.
 */
function buildCourseFixtureForSweepEntry(course: CourseSweepEntry): {
  examDomains: CourseHomeExamDomainDTO[];
  mockExams: CourseHomeMockExamDTO[];
  courseMeta: {
    courseId: string;
    title: string;
    examCode: string;
    examGuideVersion: string;
    summary: string;
  };
  topicStudyOrder: string[] | null;
} {
  const paths = resolveCourseSweepPaths(course);
  const syllabus = parseYaml(fs.readFileSync(paths.syllabusPath, 'utf8')) as {
    course_id: string;
    title: string;
    exam_code: string;
    exam_guide_version: string;
    summary: string;
    exam_domains: Array<{
      domain_id: string;
      title: string;
      weight_percent: number;
      display_order: number;
    }>;
    topics: Array<{
      topic_id: string;
      domain_id: string;
      title: string;
      learner_title?: string;
      summary: string;
      task_statement_ids: string[];
      display_order: number;
    }>;
    topic_study_order?: string[];
  };

  const manifest = parseYaml(fs.readFileSync(paths.manifestPath, 'utf8')) as {
    lessons: string[];
    topic_tests?: string[];
  };

  const lessonsByTopic = new Map<string, CourseHomeTopicLessonSummaryDTO[]>();
  for (const relPath of manifest.lessons) {
    const parsed = parseYaml(
      fs.readFileSync(path.join(paths.contentDir, relPath), 'utf8')
    ) as {
      lesson_id: string;
      topic_id: string;
      title: string;
      learner_title?: string;
      slug?: string;
      display_order?: number;
      is_lab?: boolean;
    };
    const list = lessonsByTopic.get(parsed.topic_id) ?? [];
    list.push({
      lessonId: parsed.lesson_id,
      title: formatLearnerTitle(parsed.title, parsed.learner_title),
      slug: parsed.slug ?? parsed.lesson_id,
      displayOrder: parsed.display_order ?? list.length + 1,
      isLab: Boolean(parsed.is_lab),
      status: 'not_started',
      href: `/lessons/${encodeURIComponent(parsed.lesson_id)}`,
      unlocked: true,
    });
    lessonsByTopic.set(parsed.topic_id, list);
  }
  for (const list of lessonsByTopic.values()) {
    list.sort((a, b) => a.displayOrder - b.displayOrder || a.lessonId.localeCompare(b.lessonId));
  }

  // Parse topic test paths from release-manifest.yaml:
  // - ccar-f: private:topic-tests/domain-1/tt-1-2-mid.yaml
  // - newer courses (ccdv-f, ccar-p, ccdv-p): private:topic-tests/<exam>/<prefix>-tt-<slug>.yaml
  const knownTopicIds = new Set(syllabus.topics.map((t) => t.topic_id));
  const rawTestsByTopic = new Map<
    string,
    Array<{ formId: string; formRole: 'mid_topic' | 'end_of_topic'; displayOrder: number }>
  >();
  for (const rawEntry of manifest.topic_tests ?? []) {
    const fileName = path.basename(rawEntry, '.yaml'); // e.g. tt-1-2-mid or ccdvf-tt-requests
    const legacyMatch = /^tt-(\d+)-(\d+)-(mid|end)$/.exec(fileName);
    let topicId: string;
    let formRole: 'mid_topic' | 'end_of_topic';
    if (legacyMatch) {
      topicId = `topic-${legacyMatch[1]}-${legacyMatch[2]}`;
      formRole = legacyMatch[3] === 'mid' ? 'mid_topic' : 'end_of_topic';
    } else {
      const courseMatch = /^([a-z]+)-tt-(.+)$/.exec(fileName);
      const candidateTopicId = courseMatch ? `${courseMatch[1]}-${courseMatch[2]}` : '';
      if (!courseMatch || !knownTopicIds.has(candidateTopicId)) {
        throw new Error(`Unexpected topic test manifest entry: ${rawEntry}`);
      }
      topicId = candidateTopicId;
      formRole = 'end_of_topic';
    }
    const list = rawTestsByTopic.get(topicId) ?? [];
    list.push({
      formId: fileName,
      formRole,
      displayOrder: formRole === 'mid_topic' ? 1 : 2,
    });
    rawTestsByTopic.set(topicId, list);
  }

  const examDomains: CourseHomeExamDomainDTO[] = syllabus.exam_domains
    .sort((a, b) => a.display_order - b.display_order)
    .map((domain) => {
      const domainTopics: CourseHomeTopicSummaryDTO[] = syllabus.topics
        .filter((t) => t.domain_id === domain.domain_id)
        .sort((a, b) => a.display_order - b.display_order)
        .map((t) => {
          const lessons = lessonsByTopic.get(t.topic_id) ?? [];
          const sortedTests = [...(rawTestsByTopic.get(t.topic_id) ?? [])].sort(
            compareTopicTestsForDisplay
          );
          const topicTests: CourseHomeTopicTestSummaryDTO[] = sortedTests.map((tt, idx) => ({
            formId: tt.formId,
            stableFormId: tt.formId,
            title: formatTopicTestName({
              scope: 'topic',
              formRole: tt.formRole,
              testNumber: idx + 1,
              totalTestsInTopic: sortedTests.length,
            }),
            formRole: tt.formRole,
            displayOrder: tt.displayOrder,
            itemCount: 6,
            href: `/topics/${encodeURIComponent(t.topic_id)}/tests/${encodeURIComponent(tt.formId)}`,
            unlocked: true,
            completed: false,
            latestAccuracyPct: null,
          }));
          return {
            topicId: t.topic_id,
            domainId: domain.domain_id,
            title: formatLearnerTitle(t.title, t.learner_title),
            summary: t.summary,
            displayOrder: t.display_order,
            taskStatementIds: t.task_statement_ids,
            totalLessons: lessons.length,
            completedLessons: 0,
            inProgressLessons: 0,
            notStartedLessons: lessons.length,
            topicTestCount: topicTests.length,
            hasSplitTopicTests: topicTests.length > 1,
            href: `/topics/${encodeURIComponent(t.topic_id)}`,
            unlocked: true,
            mastery: createNotStartedMastery(topicTests.length * 6),
            openReviewFlags: [],
            lessons,
            topicTests,
          };
        });

      const totalLessons = domainTopics.reduce((sum, t) => sum + t.totalLessons, 0);
      return {
        domainId: domain.domain_id,
        code: domain.domain_id.toUpperCase(),
        title: domain.title,
        plainLine:
          EXAM_DOMAIN_PLAIN_LINES[domain.domain_id as keyof typeof EXAM_DOMAIN_PLAIN_LINES],
        weightPercent: domain.weight_percent,
        displayOrder: domain.display_order,
        taskStatementRange: `${domain.display_order}.1`,
        plannedTopicCount: domainTopics.length,
        hasPublishedContent: domainTopics.length > 0,
        totalLessons,
        completedLessons: 0,
        inProgressLessons: 0,
        mastery: createNotStartedMastery(
          domainTopics.reduce((sum, t) => sum + t.mastery.requiredSlots, 0)
        ),
        openReviewFlagCount: 0,
        openReviewFlags: [],
        topics: domainTopics,
      };
    });

  const mockExams: CourseHomeMockExamDTO[] =
    course.examCode === 'ccar-f'
      ? [1, 2, 3, 4].map((n) => ({
          formId: `mock-exam-${n}`,
          stableFormId: `mock-exam-${n}`,
          title: `Mock exam ${n}`,
          timeLimitSeconds: 7200,
          scenarioCount: 4,
          itemCount: 60,
          displayOrder: n,
          description: `Mock exam ${n}`,
          isPublished: true,
          href: `/mocks/mock-exam-${n}`,
          unlocked: true,
          firstAttemptScore: null,
          practiceCount: 0,
          isActiveAttempt: false,
          activeAttemptId: null,
        }))
      : [];

  return {
    examDomains,
    mockExams,
    courseMeta: {
      courseId: syllabus.course_id,
      title: syllabus.title,
      examCode: syllabus.exam_code,
      examGuideVersion: syllabus.exam_guide_version,
      summary: syllabus.summary,
    },
    topicStudyOrder: syllabus.topic_study_order ?? null,
  };
}

/**
 * Loads the REAL 5-domain / 19-topic / 38-lesson / 22-topic-test release shape directly
 * from `content/syllabus.yaml`, `content/lessons/**`, and `content/release-manifest.yaml`.
 */
function buildFull38LessonCourseFixture(): {
  examDomains: CourseHomeExamDomainDTO[];
  mockExams: CourseHomeMockExamDTO[];
} {
  const { examDomains, mockExams } = buildCourseFixtureForSweepEntry(CCAR_F_COURSE_SWEEP_ENTRY);
  return { examDomains, mockExams };
}

function recomputeDomainTotals(examDomains: CourseHomeExamDomainDTO[]): void {
  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      topic.completedLessons = topic.lessons.filter((l) => l.status === 'completed').length;
      topic.inProgressLessons = topic.lessons.filter((l) => l.status === 'in_progress').length;
      topic.notStartedLessons =
        topic.lessons.length - topic.completedLessons - topic.inProgressLessons;
    }
    domain.totalLessons = domain.topics.reduce((sum, t) => sum + t.totalLessons, 0);
    domain.completedLessons = domain.topics.reduce((sum, t) => sum + t.completedLessons, 0);
    domain.inProgressLessons = domain.topics.reduce((sum, t) => sum + t.inProgressLessons, 0);
    domain.openReviewFlagCount = domain.topics.reduce(
      (sum, t) => sum + t.openReviewFlags.length,
      0
    );
  }
}

function buildDto(
  examDomains: CourseHomeExamDomainDTO[],
  mockExams: CourseHomeMockExamDTO[],
  options?: {
    inProgressLessonsByRecency?: Array<{
      lessonId: string;
      topicId: string | null;
      title: string;
      updatedAt: string;
    }>;
    activeAttempt?: CourseHomeDTO['activeAttempt'];
    completedTopicTestFormIds?: ReadonlySet<string>;
    openReviewFlags?: OpenReviewFlagDTO[];
    topicStudyOrder?: readonly string[] | null;
  }
): CourseHomeDTO {
  recomputeDomainTotals(examDomains);
  const openReviewFlags = options?.openReviewFlags ?? [];
  const primaryAction = resolveCourseHomePrimaryAction({
    examDomains,
    mockExams,
    inProgressLessonsByRecency: options?.inProgressLessonsByRecency ?? [],
    activeAttempt: options?.activeAttempt
      ? {
          attemptId: options.activeAttempt.attemptId,
          formId: options.activeAttempt.formId,
          formKind: options.activeAttempt.formKind,
          topicId: options.activeAttempt.topicId,
          title: options.activeAttempt.title,
          expiresAt: options.activeAttempt.expiresAt,
          remainingSeconds: options.activeAttempt.remainingSeconds,
        }
      : null,
    completedTopicTestFormIds: options?.completedTopicTestFormIds,
    openReviewFlags,
    topicStudyOrder: options?.topicStudyOrder,
  });

  return {
    learnerId: 'lrn_folded_82',
    contentReleaseId: 'rel_folded_82',
    serverNow: '2026-12-25T15:00:00.000Z',
    activeAttempt: options?.activeAttempt ?? null,
    course: {
      courseId: 'ccar-f-v1.2',
      title: 'Claude Certified Architect – Foundations',
      examCode: 'CCA-F',
      examGuideVersion: '1.2',
      summary: 'Course summary',
    },
    primaryAction,
    openReviewFlags,
    examDomains,
    mockExams,
    totals: {
      publishedTopics: examDomains.reduce((sum, d) => sum + d.topics.length, 0),
      publishedLessons: examDomains.reduce((sum, d) => sum + d.totalLessons, 0),
      completedLessons: examDomains.reduce((sum, d) => sum + d.completedLessons, 0),
      inProgressLessons: examDomains.reduce((sum, d) => sum + d.inProgressLessons, 0),
    },
  };
}

/**
 * Extracts `<details>` open state per domainId from SSR HTML.
 */
function parseDomainOpenStates(html: string): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  const detailsRe = /<details\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = detailsRe.exec(html)) !== null) {
    const attrs = match[1];
    const idMatch = /data-testid="exam-domain-([^"]+)"/.exec(attrs);
    if (idMatch) {
      result[idMatch[1]] = /\bopen(?:\s*=\s*["'][^"']*["'])?(?=\s|$)/.test(attrs);
    }
  }
  return result;
}

/**
 * Counts visible `<a ...>` links inside `<main>...</main>`, hiding links inside closed `<details>`
 * bodies (matching browser / Playwright `main a:visible` semantics).
 */
function countVisibleLinksInMain(html: string): { count: number; hrefs: string[] } {
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  if (!mainMatch) return { count: 0, hrefs: [] };

  // Replace every closed <details>...</details> with ONLY its <summary>...</summary>
  const mainVisible = mainMatch[1].replace(
    /<details\b([^>]*)>([\s\S]*?)<\/details>/gi,
    (fullMatch, attrs: string, inner: string) => {
      const isOpen = /\bopen(?:\s*=\s*["'][^"']*["'])?(?=\s|$)/.test(attrs);
      if (isOpen) return fullMatch;
      const summaryMatch = /<summary\b[^>]*>[\s\S]*?<\/summary>/i.exec(inner);
      return summaryMatch ? summaryMatch[0] : '';
    }
  );

  const hrefs: string[] = [];
  const linkRe = /<a\b[^>]*href="([^"]+)"[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(mainVisible)) !== null) {
    hrefs.push(m[1]);
  }
  return { count: hrefs.length, hrefs };
}

function extractByTestId(html: string, testId: string): string | null {
  const openRe = new RegExp(`<([a-z0-9]+)\\b[^>]*data-testid="${testId}"[^>]*>`, 'i');
  const openMatch = openRe.exec(html);
  if (!openMatch) return null;

  const tag = openMatch[1].toLowerCase();
  const startIdx = openMatch.index + openMatch[0].length;
  const tokenRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, 'gi');
  tokenRe.lastIndex = startIdx;

  let depth = 1;
  let token: RegExpExecArray | null;
  while ((token = tokenRe.exec(html)) !== null) {
    if (token[1] === '/') {
      depth -= 1;
      if (depth === 0) {
        return stripHtml(html.slice(startIdx, token.index));
      }
    } else if (!token[0].endsWith('/>')) {
      depth += 1;
    }
  }
  return null;
}

describe('Issue #82 — Fold the Course into five plain rows', () => {
  it('renders the full 38-lesson / 22-test release for a new learner with ONLY Domain 1 open, 21 visible links in <main>, "38 lessons" with no progress bar, single Mock exams row, and zero "Not started"', () => {
    const { examDomains, mockExams } = buildFull38LessonCourseFixture();

    // Sanity-check real release shape: 5 domains, 19 topics, 38 lessons, 22 topic tests
    expect(examDomains).toHaveLength(5);
    expect(examDomains.reduce((sum, d) => sum + d.topics.length, 0)).toBe(19);
    expect(examDomains.reduce((sum, d) => sum + d.totalLessons, 0)).toBe(38);
    expect(
      examDomains.reduce(
        (sum, d) => sum + d.topics.reduce((tSum, t) => tSum + t.topicTests.length, 0),
        0
      )
    ).toBe(22);
    expect(examDomains[0].topics).toHaveLength(4);
    expect(examDomains[0].totalLessons).toBe(10);
    expect(examDomains[0].topics.reduce((sum, t) => sum + t.topicTests.length, 0)).toBe(5);

    const dto = buildDto(examDomains, mockExams);
    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: dto,
        learnerEmail: 'new@example.com',
      })
    );
    const text = stripHtml(html);

    // 1. Exactly 5 <details> rows: ONLY Domain 1 open, Domains 2..5 closed
    expect(parseDomainOpenStates(html)).toEqual({
      d1: true,
      d2: false,
      d3: false,
      d4: false,
      d5: false,
    });

    // 2. Exact visible link count inside <main> === 21:
    //    1 hero CTA + 4 Domain 1 Topics + 10 Domain 1 Lessons + 5 Domain 1 Topic Tests + 1 Mock exams row
    const visibleMainLinks = countVisibleLinksInMain(html);
    expect(visibleMainLinks.count).toBe(21);
    expect(visibleMainLinks.hrefs[0]).toBe('/lessons/topic-1-1-lesson-1');
    expect(visibleMainLinks.hrefs[visibleMainLinks.hrefs.length - 1]).toBe('/mocks');

    // 3. "Your course" heading + "38 lessons" + always-visible 0% progress bar track
    expect(text).toContain('Your course');
    expect(extractByTestId(html, 'course-lesson-totals')).toBe('38 lessons');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('data-testid="course-progress-bar"');
    expect(html).toContain('aria-valuenow="0"');
    expect(html).toContain('aria-valuemax="38"');

    // 4. Right-side closed row lesson counts across all 5 Exam Domains
    expect(extractByTestId(html, 'exam-domain-status-d1')).toBe('10 lessons');
    expect(extractByTestId(html, 'exam-domain-status-d2')).toBe('6 lessons');
    expect(extractByTestId(html, 'exam-domain-status-d3')).toBe('9 lessons');
    expect(extractByTestId(html, 'exam-domain-status-d4')).toBe('7 lessons');
    expect(extractByTestId(html, 'exam-domain-status-d5')).toBe('6 lessons');

    const firstSummary = extractByTestId(html, 'exam-domain-summary-d1');
    expect(firstSummary?.match(/10 lessons/g)).toHaveLength(1);

    // 5. ZERO "Not started" anywhere on the page
    expect(text).not.toMatch(/not started/i);

    // 6. Single Mock exams row with exact subtitle and ZERO 4 mock cards
    expect(extractByTestId(html, 'course-home-all-mocks-link')).toContain('Mock exams');
    expect(extractByTestId(html, 'course-home-all-mocks-link')).toContain(
      "Four full-length practice exams, for when you've done the lessons"
    );
    expect(html).not.toContain('data-testid="mock-exam-link-');

    // 7. Next lesson highlighted and marked "Next"; untouched lessons & topic tests have NO mark
    expect(html).toContain('data-testid="topic-content-lesson-topic-1-1-lesson-1" data-next-step="true"');
    expect(html).toMatch(
      /data-testid="course-lesson-link-topic-1-1-lesson-1"[^>]*aria-current="step"/
    );
    expect(extractByTestId(html, 'lesson-status-topic-1-1-lesson-1')).toBe('Next');
    expect(html).not.toContain('data-testid="lesson-status-topic-1-1-lesson-2"');
    expect(html).not.toContain('data-testid="topic-test-status-tt-1-1-end"');
  });

  it('shows "X of 38 lessons done" + accessible progressbar after finishing a Lesson, and updates closed row counts', () => {
    const { examDomains, mockExams } = buildFull38LessonCourseFixture();
    examDomains[0].topics[0].lessons[0].status = 'completed';
    examDomains[1].topics[0].lessons[0].status = 'completed';
    examDomains[1].topics[2].lessons[0].status = 'completed';

    const dto = buildDto(examDomains, mockExams);
    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: dto,
        learnerEmail: 'learner@example.com',
      })
    );
    const text = stripHtml(html);

    expect(extractByTestId(html, 'course-lesson-totals')).toBe('3 of 38 lessons done');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="3"');
    expect(html).toContain('aria-valuemax="38"');

    // Domain 1 has 1 of 10 done, Domain 2 has 2 of 6 done, Domain 3 still untouched ("9 lessons")
    expect(extractByTestId(html, 'exam-domain-status-d1')).toBe('1 of 10 done');
    expect(extractByTestId(html, 'exam-domain-status-d2')).toBe('2 of 6 done');
    expect(extractByTestId(html, 'exam-domain-status-d3')).toBe('9 lessons');

    // Completed lesson 1 has tick + sr-only "Completed"; lesson 2 is now highlighted as "Next"
    expect(html).toContain('data-testid="lesson-status-topic-1-1-lesson-1"');
    expect(html).toMatch(
      /data-testid="lesson-status-topic-1-1-lesson-1"[\s\S]*?<span class="sr-only">Completed<\/span>/
    );
    expect(extractByTestId(html, 'lesson-status-topic-1-1-lesson-2')).toBe('Next');
    expect(text).not.toMatch(/not started/i);
  });

  it('enforces exact closed-row right-side status priority: Review suggested > Mastery > X of Y done > Y lessons', () => {
    const { examDomains } = buildFull38LessonCourseFixture();

    const flagInD1: OpenReviewFlagDTO = {
      taskStatementId: '1.1',
      taskStatementTitle: 'Agentic loops',
      topicId: 'topic-1-1',
      topicTitle: 'How agents loop',
      domainId: 'd1',
      domainCode: 'D1',
      domainTitle: 'Agentic Architecture & Orchestration',
      lastCorrect: 1,
      lastTotal: 3,
      lastAccuracyPct: 33.3,
      sourceAttemptId: 'att_m1',
      sourceStableFormId: 'mock-exam-1',
      raisedAt: '2026-12-25T10:00:00.000Z',
      topicHref: '/topics/topic-1-1',
    };

    // Priority 4: untouched domain -> "10 lessons"
    expect(getExamDomainRowStatus(examDomains[0])).toMatchObject({
      kind: 'lesson_count',
      label: '10 lessons',
    });

    // Priority 3: >= 1 completed lesson, no test taken, no review flag -> "2 of 10 done"
    examDomains[0].completedLessons = 2;
    expect(getExamDomainRowStatus(examDomains[0])).toMatchObject({
      kind: 'lesson_progress',
      label: '2 of 10 done',
    });

    // Priority 2: any Topic Test taken (developing / needs_review / mastered) beats lesson count!
    examDomains[0].mastery = makeMastery('developing', 72, 18, 25, 30);
    expect(getExamDomainRowStatus(examDomains[0])).toMatchObject({
      kind: 'mastery',
      label: 'Almost there',
    });
    examDomains[0].mastery = makeMastery('needs_review', 50, 15, 30, 30);
    expect(getExamDomainRowStatus(examDomains[0])).toMatchObject({
      kind: 'mastery',
      label: 'Needs review',
    });
    examDomains[0].mastery = makeMastery('mastered', 90, 27, 30, 30);
    expect(getExamDomainRowStatus(examDomains[0])).toMatchObject({
      kind: 'mastery',
      label: 'Mastered',
    });

    // Priority 1: open Mock Exam review flag beats Mastered AND lesson counts!
    examDomains[0].openReviewFlagCount = 1;
    examDomains[0].openReviewFlags = [flagInD1];
    examDomains[0].topics[0].openReviewFlags = [flagInD1];
    expect(getExamDomainRowStatus(examDomains[0])).toMatchObject({
      kind: 'review_suggested',
      label: 'Review suggested',
    });

    // Even if only populated on a nested topic, still resolves Priority 1
    const topicOnlyFlagDomain = {
      ...examDomains[1],
      openReviewFlagCount: 0,
      openReviewFlags: [],
      topics: examDomains[1].topics.map((t, idx) =>
        idx === 0 ? { ...t, openReviewFlags: [{ ...flagInD1, topicId: t.topicId, domainId: 'd2' }] } : t
      ),
    };
    expect(getExamDomainRowStatus(topicOnlyFlagDomain)).toMatchObject({
      kind: 'review_suggested',
      label: 'Review suggested',
    });

    // Edge cases: singular "1 lesson" and unpublished "Coming soon"
    expect(
      getExamDomainRowStatus({ ...examDomains[2], totalLessons: 1, completedLessons: 0 })
    ).toMatchObject({ kind: 'lesson_count', label: '1 lesson' });
    expect(
      getExamDomainRowStatus({
        ...examDomains[2],
        hasPublishedContent: false,
        totalLessons: 0,
        completedLessons: 0,
      })
    ).toMatchObject({ kind: 'coming_soon', label: 'Coming soon' });
  });

  it('opens ONLY the Exam Domain matching primaryAction across all step kinds, and closes ALL 5 when the next step is a Mock Exam', () => {
    // 1. In-progress Lesson in D3 -> D3 open
    {
      const { examDomains, mockExams } = buildFull38LessonCourseFixture();
      const d3Lesson = examDomains[2].topics[0].lessons[1];
      d3Lesson.status = 'in_progress';
      const dto = buildDto(examDomains, mockExams, {
        inProgressLessonsByRecency: [
          {
            lessonId: d3Lesson.lessonId,
            topicId: examDomains[2].topics[0].topicId,
            title: d3Lesson.title,
            updatedAt: '2026-12-25T12:00:00.000Z',
          },
        ],
      });
      expect(resolveOpenExamDomainId(dto)).toBe('d3');
      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@b.com' })
      );
      expect(parseDomainOpenStates(html)).toEqual({
        d1: false,
        d2: false,
        d3: true,
        d4: false,
        d5: false,
      });
      expect(extractByTestId(html, `lesson-status-${d3Lesson.lessonId}`)).toBe('Next · In progress');
    }

    // 2. Next Topic Test (all_lessons_completed) in D2 -> D2 open & Topic Test marked "Next"
    {
      const { examDomains, mockExams } = buildFull38LessonCourseFixture();
      for (const d of examDomains) {
        for (const t of d.topics) {
          for (const l of t.lessons) l.status = 'completed';
        }
      }
      const d1TestIds = examDomains[0].topics.flatMap((t) => t.topicTests.map((tt) => tt.formId));
      const dto = buildDto(examDomains, mockExams, {
        completedTopicTestFormIds: new Set(d1TestIds),
      });
      expect(dto.primaryAction.kind).toBe('all_lessons_completed');
      expect(dto.primaryAction.formId).toBe('tt-2-1-end');
      expect(resolveOpenExamDomainId(dto)).toBe('d2');

      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@b.com' })
      );
      expect(parseDomainOpenStates(html)).toEqual({
        d1: false,
        d2: true,
        d3: false,
        d4: false,
        d5: false,
      });
      expect(extractByTestId(html, 'topic-test-status-tt-2-1-end')).toBe('Next');
    }

    // 3. Active Topic Test in D4 -> D4 open & Topic Test marked "In progress"
    {
      const { examDomains, mockExams } = buildFull38LessonCourseFixture();
      const dto = buildDto(examDomains, mockExams, {
        activeAttempt: {
          attemptId: 'att_d4_tt',
          formId: 'tt-4-2-mid',
          formKind: 'topic_test',
          topicId: 'topic-4-2',
          title: 'Topic test 1 of 2: Reliable structured output',
          resumeUrl: '/attempts/att_d4_tt',
          startedAt: '2026-12-25T14:50:00.000Z',
          expiresAt: null,
          remainingSeconds: null,
        },
      });
      expect(resolveOpenExamDomainId(dto)).toBe('d4');
      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@b.com' })
      );
      expect(parseDomainOpenStates(html)).toEqual({
        d1: false,
        d2: false,
        d3: false,
        d4: true,
        d5: false,
      });
      expect(extractByTestId(html, 'topic-test-status-tt-4-2-mid')).toBe('In progress');
    }

    // 4. Needs-review Topic (< 65%) in D5 -> D5 open & Topic heading shows "Needs review"
    {
      const { examDomains, mockExams } = buildFull38LessonCourseFixture();
      examDomains[4].topics[0].mastery = makeMastery('needs_review', 50, 3, 6, 6);
      examDomains[4].mastery = makeMastery('needs_review', 50, 3, 6, 18);
      const dto = buildDto(examDomains, mockExams);
      expect(dto.primaryAction.kind).toBe('review_topic');
      expect(resolveOpenExamDomainId(dto)).toBe('d5');
      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@b.com' })
      );
      expect(parseDomainOpenStates(html)).toEqual({
        d1: false,
        d2: false,
        d3: false,
        d4: false,
        d5: true,
      });
      expect(extractByTestId(html, 'exam-domain-status-d5')).toBe('Needs review');
      expect(extractByTestId(html, 'topic-mastery-topic-5-1')).toBe('Needs review');
    }

    // 5. Mock Exam review-flagged Topic in D2 -> D2 open, summary shows "Review suggested", Topic shows score
    {
      const { examDomains, mockExams } = buildFull38LessonCourseFixture();
      const flag: OpenReviewFlagDTO = {
        taskStatementId: '2.1',
        taskStatementTitle: 'Design clear tool interfaces',
        topicId: 'topic-2-1',
        topicTitle: 'Designing tools',
        domainId: 'd2',
        domainCode: 'D2',
        domainTitle: 'Tool Design & MCP Integration',
        lastCorrect: 1,
        lastTotal: 3,
        lastAccuracyPct: 33.3,
        sourceAttemptId: 'att_m1',
        sourceStableFormId: 'mock-exam-1',
        raisedAt: '2026-12-25T13:00:00.000Z',
        topicHref: '/topics/topic-2-1',
      };
      examDomains[1].topics[0].openReviewFlags = [flag];
      examDomains[1].openReviewFlags = [flag];
      const dto = buildDto(examDomains, mockExams, { openReviewFlags: [flag] });
      expect(dto.primaryAction.kind).toBe('review_suggestion');
      expect(resolveOpenExamDomainId(dto)).toBe('d2');

      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@b.com' })
      );
      expect(parseDomainOpenStates(html)).toEqual({
        d1: false,
        d2: true,
        d3: false,
        d4: false,
        d5: false,
      });
      expect(extractByTestId(html, 'exam-domain-status-d2')).toBe('Review suggested');
      expect(extractByTestId(html, 'topic-review-flag-topic-2-1')).toBe(
        'Review suggested · 1 of 3 right'
      );
    }

    // 6. All 5 Domains Mastered -> next step is Mock Exam 1 -> ALL FIVE <details> CLOSED!
    {
      const { examDomains, mockExams } = buildFull38LessonCourseFixture();
      for (const d of examDomains) {
        d.mastery = makeMastery('mastered', 92, 11, 12, 12);
        for (const t of d.topics) {
          t.mastery = makeMastery('mastered', 92, 11, 12, 12);
        }
      }
      const dto = buildDto(examDomains, mockExams);
      expect(dto.primaryAction.kind).toBe('take_mock_exam');
      expect(resolveOpenExamDomainId(dto)).toBeNull();

      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@b.com' })
      );
      expect(parseDomainOpenStates(html)).toEqual({
        d1: false,
        d2: false,
        d3: false,
        d4: false,
        d5: false,
      });
      // Only 2 visible links in <main>: hero CTA (/mocks/mock-exam-1) + Mock exams row (/mocks)
      expect(countVisibleLinksInMain(html).count).toBe(2);
    }

    // 7. Active Mock Exam running -> ALL FIVE <details> CLOSED!
    {
      const { examDomains, mockExams } = buildFull38LessonCourseFixture();
      const dto = buildDto(examDomains, mockExams, {
        activeAttempt: {
          attemptId: 'att_mock_running',
          formId: 'mock-exam-1',
          formKind: 'mock_exam',
          topicId: null,
          title: 'Mock exam 1',
          resumeUrl: '/attempts/att_mock_running',
          startedAt: '2026-12-25T14:55:00.000Z',
          expiresAt: '2026-12-25T16:55:00.000Z',
          remainingSeconds: 7200,
        },
      });
      expect(resolveOpenExamDomainId(dto)).toBeNull();
      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@b.com' })
      );
      expect(parseDomainOpenStates(html)).toEqual({
        d1: false,
        d2: false,
        d3: false,
        d4: false,
        d5: false,
      });
    }
  });

  it('TopicContentList renders accessible status marks for Next, In progress, Completed tick (with sr-only), Topic Tests, and omits all marks on untouched items', () => {
    const html = renderToStaticMarkup(
      React.createElement(TopicContentList, {
        topicId: 'topic-1-2',
        topicTitle: 'Teams of agents',
        lessons: [
          {
            lessonId: 'topic-1-2-lesson-1',
            title: 'Splitting work across subagents',
            status: 'completed',
          },
          {
            lessonId: 'topic-1-2-lesson-2',
            title: 'Give each subagent what it needs',
            status: 'in_progress',
          },
          {
            lessonId: 'topic-1-2-lesson-3',
            title: 'Build a small team of agents',
            status: 'not_started',
          },
        ],
        topicTests: [
          {
            formId: 'tt-1-2-mid',
            title: 'Topic test 1 of 2',
            completed: true,
            latestAccuracyPct: 83.3,
          },
          {
            formId: 'tt-1-2-end',
            title: 'Topic test 2 of 2',
            completed: false,
            latestAccuracyPct: null,
          },
        ],
        nextLessonId: 'topic-1-2-lesson-3',
        lessonLinkTestIdPrefix: 'topic-lesson-link-',
        testLinkTestIdPrefix: 'topic-test-link-',
        density: 'comfortable',
      })
    );

    const text = stripHtml(html);

    // Completed lesson: decorative icon + sr-only "Completed"
    expect(html).toMatch(
      /data-testid="lesson-status-topic-1-2-lesson-1"[\s\S]*?<svg[^>]*aria-hidden="true"[\s\S]*?<span class="sr-only">Completed<\/span>/
    );
    // Started (non-next) lesson: "In progress" without next highlight
    expect(extractByTestId(html, 'lesson-status-topic-1-2-lesson-2')).toBe('In progress');
    expect(html).not.toContain('data-testid="topic-content-lesson-topic-1-2-lesson-2" data-next-step="true"');

    // Next (not started) lesson: highlighted + "Next" + aria-current="step"
    expect(html).toContain('data-testid="topic-content-lesson-topic-1-2-lesson-3" data-next-step="true"');
    expect(html).toMatch(
      /data-testid="topic-lesson-link-topic-1-2-lesson-3"[^>]*aria-current="step"/
    );
    expect(extractByTestId(html, 'lesson-status-topic-1-2-lesson-3')).toBe('Next');

    // Completed Topic Test with score: sr-only Completed + formatted percentage
    expect(html).toMatch(
      /data-testid="topic-test-status-tt-1-2-mid"[\s\S]*?<span class="sr-only">Completed, <\/span>83\.3%/
    );

    // Untouched Topic Test (not next, not active): ZERO status span
    expect(html).not.toContain('data-testid="topic-test-status-tt-1-2-end"');

    // Links match canonical routes & ZERO "Not started"
    expect(html).toContain('href="/lessons/topic-1-2-lesson-1"');
    expect(html).toContain('href="/topics/topic-1-2/tests/tt-1-2-mid"');
    expect(html).toContain('href="/topics/topic-1-2/tests/tt-1-2-end"');
    expect(text).not.toMatch(/not started/i);
  });

  it('renders folded domain rows cleanly across every registered course in the shared course registry (#210)', () => {
    const courses = resolveSweepCourses();
    expect(courses.length).toBeGreaterThan(0);

    for (const course of courses) {
      const { examDomains, mockExams, courseMeta, topicStudyOrder } =
        buildCourseFixtureForSweepEntry(course);
      const totalLessons = examDomains.reduce((sum, d) => sum + d.totalLessons, 0);
      expect(totalLessons, `${course.examCode} lesson total`).toBe(course.expectedLessonCount);

      const dto: CourseHomeDTO = {
        ...buildDto(examDomains, mockExams, { topicStudyOrder }),
        course: courseMeta,
      };
      // The next step is the first Lesson in study order. Its Exam Domain is not always the first
      // one. With no Lessons yet, there is no next step, so every row stays folded.
      const topics = examDomains.flatMap((domain) => domain.topics);
      const studyOrder = topicStudyOrder ?? topics.map((topic) => topic.topicId);
      const firstDomainId =
        studyOrder
          .map((topicId) => topics.find((topic) => topic.topicId === topicId))
          .find((topic) => topic && topic.totalLessons > 0)?.domainId ?? null;
      expect(resolveOpenExamDomainId(dto), `${course.examCode} first open domain`).toBe(
        firstDomainId
      );

      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, { data: dto, learnerEmail: 'learner@example.com' })
      );
      const openStates = parseDomainOpenStates(html);
      const expectedOpenStates: Record<string, boolean> = {};
      for (const domain of examDomains) {
        expectedOpenStates[domain.domainId] = domain.domainId === firstDomainId;
      }
      expect(openStates, `${course.examCode} folded open states`).toEqual(expectedOpenStates);
      expect(stripHtml(html), `${course.examCode} zero Not started copy`).not.toMatch(
        /not started/i
      );

      if (course.examCode === 'demo-f') {
        expect(examDomains).toHaveLength(8);
      }
    }
  });
});
