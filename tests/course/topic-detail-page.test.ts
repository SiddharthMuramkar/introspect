import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

vi.mock('next/navigation', () => ({
  usePathname: () => '/topics/topic-1-2',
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
  TopicDetailView,
  formatTopicSummaryLine,
} from '@/components/course/TopicDetailView';
import {
  getTopicDetailForLearner,
  resolveTopicDetailPrimaryAction,
  type TopicDetailDTO,
} from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { resetAllTestAdapters } from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { seedMultiDomainCourseRelease, upsertTestLessonProgress } from './seed-fixtures';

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

function extractMainHtml(html: string): string {
  const m = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  return m ? m[1] : html;
}

function extractByTestId(html: string, testId: string): string | null {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRe = new RegExp(`<([a-z0-9]+)[^>]*\\bdata-testid="${escaped}"[^>]*>`, 'i');
  const openMatch = openRe.exec(html);
  if (!openMatch) return null;

  const tag = openMatch[1].toLowerCase();
  const contentStart = openMatch.index + openMatch[0].length;
  const tagRe = new RegExp(`<(\\/)?${tag}\\b[^>]*>`, 'gi');
  tagRe.lastIndex = contentStart;

  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    if (match[1]) {
      depth -= 1;
      if (depth === 0) {
        return stripHtml(html.slice(contentStart, match.index));
      }
    } else if (!match[0].endsWith('/>')) {
      depth += 1;
    }
  }
  return null;
}

function makeBaseDetail(overrides: Partial<TopicDetailDTO> = {}): TopicDetailDTO {
  return {
    learnerId: 'lrn_t83',
    contentReleaseId: 'rel_t83',
    activeAttempt: null,
    examDomain: {
      domainId: 'd1',
      code: 'D1',
      title: 'Agentic Architecture & Orchestration',
      weightPercent: 27,
      displayOrder: 1,
    },
    topic: {
      topicId: 'topic-1-1',
      title: 'How agents loop',
      summary:
        'Drive autonomous model-tool loops strictly via stop_reason signals (tool_use, end_turn, max_tokens), clean tool result feedback, and deterministic loop guards.',
      displayOrder: 1,
      taskStatementIds: ['1.1'],
      unlocked: true,
    },
    mastery: {
      band: 'not_started',
      bandLabel: 'Not started',
      accuracyPct: null,
      coveredSlots: 0,
      requiredSlots: 6,
      correctSlots: 0,
    },
    openReviewFlags: [],
    taskStatements: [
      {
        taskStatementId: '1.1',
        title: 'Design and implement agentic loops for autonomous task execution',
        description:
          'Manage the iterative model-tool execution lifecycle by inspecting API stop_reason values (tool_use, end_turn, max_tokens), returning tool results cleanly, and enforcing safe termination boundaries without brittle heuristic parsing.',
        examGuideVersion: '1.2',
        isV12Addition: false,
      },
    ],
    progressSummary: {
      totalLessons: 2,
      completedLessons: 0,
      inProgressLessons: 0,
      notStartedLessons: 2,
    },
    primaryAction: {
      kind: 'start_lesson',
      ctaLabel: 'Start lesson',
      ctaHref: '/lessons/topic-1-1-lesson-1',
      description: 'Start the next lesson with the Tutor alongside.',
      lessonId: 'topic-1-1-lesson-1',
      formId: null,
      attemptId: null,
    },
    lessons: [
      {
        lessonId: 'topic-1-1-lesson-1',
        title: 'How an agent knows when to stop',
        slug: 'topic-1-1-lesson-1',
        displayOrder: 1,
        isLab: false,
        status: 'not_started',
        currentBeatIndex: 0,
        totalBeats: null,
        completedAt: null,
        updatedAt: null,
        href: '/lessons/topic-1-1-lesson-1',
        unlocked: true,
      },
      {
        lessonId: 'topic-1-1-lesson-2',
        title: 'Debugging a stuck agent loop',
        slug: 'topic-1-1-lesson-2',
        displayOrder: 2,
        isLab: false,
        status: 'not_started',
        currentBeatIndex: 0,
        totalBeats: null,
        completedAt: null,
        updatedAt: null,
        href: '/lessons/topic-1-1-lesson-2',
        unlocked: true,
      },
    ],
    topicTests: [
      {
        formId: 'tt-1-1-end',
        stableFormId: 'tt-1-1-end',
        title: 'Topic test',
        slug: 'tt-1-1-end',
        formRole: 'end_of_topic',
        displayOrder: 1,
        itemCount: 6,
        description: 'Unassisted Topic Test covering Task Statement 1.1.',
        timingPolicy: 'untimed',
        assistancePolicy: 'unassisted',
        href: '/topics/topic-1-1/tests/tt-1-1-end',
        unlocked: true,
        completed: false,
        latestAccuracyPct: null,
      },
    ],
    pastAttempts: [],
    ...overrides,
  };
}

describe('Issue #83 — TopicDetailView summary line, 7-part layout, and pure button cascade', () => {
  it('formats the summary line cleanly for every lesson & test combination (unstarted and started)', () => {
    expect(
      formatTopicSummaryLine({ totalLessons: 1, completedLessons: 0, totalTests: 1 })
    ).toBe('1 lesson and a test');
    expect(
      formatTopicSummaryLine({ totalLessons: 2, completedLessons: 0, totalTests: 1 })
    ).toBe('2 lessons and a test');
    expect(
      formatTopicSummaryLine({ totalLessons: 3, completedLessons: 0, totalTests: 1 })
    ).toBe('3 lessons and a test');
    expect(
      formatTopicSummaryLine({ totalLessons: 1, completedLessons: 0, totalTests: 2 })
    ).toBe('1 lesson and 2 tests');
    expect(
      formatTopicSummaryLine({ totalLessons: 3, completedLessons: 0, totalTests: 2 })
    ).toBe('3 lessons and 2 tests');
    expect(
      formatTopicSummaryLine({ totalLessons: 1, completedLessons: 0, totalTests: 0 })
    ).toBe('1 lesson');
    expect(
      formatTopicSummaryLine({ totalLessons: 3, completedLessons: 0, totalTests: 0 })
    ).toBe('3 lessons');
    expect(
      formatTopicSummaryLine({ totalLessons: 1, completedLessons: 1, totalTests: 1 })
    ).toBe('1 of 1 lesson done');
    expect(
      formatTopicSummaryLine({ totalLessons: 2, completedLessons: 1, totalTests: 1 })
    ).toBe('1 of 2 lessons done');
    expect(
      formatTopicSummaryLine({ totalLessons: 3, completedLessons: 3, totalTests: 2 })
    ).toBe('3 of 3 lessons done');
  });

  it('renders the 7-part compact layout for a new learner: zero topic.summary, zero ts.description, closed "What the exam expects", exact Anthropic titles, zero "01"/"02", zero "Not started", zero empty results, zero extra links', () => {
    const detail = makeBaseDetail({
      topic: {
        topicId: 'topic-1-2',
        title: 'Teams of agents',
        summary:
          'Drive autonomous model-tool loops strictly via stop_reason signals and explicit AgentDefinition contracts.',
        displayOrder: 2,
        taskStatementIds: ['1.2', '1.3'],
        unlocked: true,
      },
      progressSummary: {
        totalLessons: 3,
        completedLessons: 0,
        inProgressLessons: 0,
        notStartedLessons: 3,
      },
      primaryAction: {
        kind: 'start_lesson',
        ctaLabel: 'Start lesson',
        ctaHref: '/lessons/topic-1-2-lesson-1',
        description: 'Start the next lesson with the Tutor alongside.',
        lessonId: 'topic-1-2-lesson-1',
        formId: null,
        attemptId: null,
      },
      lessons: [
        {
          lessonId: 'topic-1-2-lesson-1',
          title: 'Splitting work across subagents',
          slug: 'topic-1-2-lesson-1',
          displayOrder: 1,
          isLab: false,
          status: 'not_started',
          currentBeatIndex: 0,
          totalBeats: null,
          completedAt: null,
          updatedAt: null,
          href: '/lessons/topic-1-2-lesson-1',
          unlocked: true,
        },
        {
          lessonId: 'topic-1-2-lesson-2',
          title: 'Give each subagent what it needs',
          slug: 'topic-1-2-lesson-2',
          displayOrder: 2,
          isLab: false,
          status: 'not_started',
          currentBeatIndex: 0,
          totalBeats: null,
          completedAt: null,
          updatedAt: null,
          href: '/lessons/topic-1-2-lesson-2',
          unlocked: true,
        },
        {
          lessonId: 'topic-1-2-lesson-3',
          title: 'Build a small team of agents',
          slug: 'topic-1-2-lesson-3',
          displayOrder: 3,
          isLab: true,
          status: 'not_started',
          currentBeatIndex: 0,
          totalBeats: null,
          completedAt: null,
          updatedAt: null,
          href: '/lessons/topic-1-2-lesson-3',
          unlocked: true,
        },
      ],
      topicTests: [
        {
          formId: 'tt-1-2-mid',
          stableFormId: 'tt-1-2-mid',
          title: 'Topic test 1 of 2',
          slug: 'tt-1-2-mid',
          formRole: 'mid_topic',
          displayOrder: 1,
          itemCount: 6,
          description: 'Mid-topic unassisted check.',
          timingPolicy: 'untimed',
          assistancePolicy: 'unassisted',
          href: '/topics/topic-1-2/tests/tt-1-2-mid',
          unlocked: true,
          completed: false,
          latestAccuracyPct: null,
        },
        {
          formId: 'tt-1-2-end',
          stableFormId: 'tt-1-2-end',
          title: 'Topic test 2 of 2',
          slug: 'tt-1-2-end',
          formRole: 'end_of_topic',
          displayOrder: 2,
          itemCount: 8,
          description: 'End-of-topic unassisted check.',
          timingPolicy: 'untimed',
          assistancePolicy: 'unassisted',
          href: '/topics/topic-1-2/tests/tt-1-2-end',
          unlocked: true,
          completed: false,
          latestAccuracyPct: null,
        },
      ],
      taskStatements: [
        {
          taskStatementId: '1.2',
          title: 'Orchestrate multi-agent systems with coordinator-subagent patterns',
          description: 'Structure hub-and-spoke coordinator architectures that decompose goals.',
          examGuideVersion: '1.2',
          isV12Addition: false,
        },
        {
          taskStatementId: '1.3',
          title: 'Configure subagent invocation, context passing, and spawning',
          description: 'Configure explicit AgentDefinition declarations and pass curated context.',
          examGuideVersion: '1.2',
          isV12Addition: false,
        },
      ],
    });

    const html = renderToStaticMarkup(
      React.createElement(TopicDetailView, { detail, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(html);
    const mainText = stripHtml(mainHtml);

    // 1. Breadcrumb: Course / Teams of agents (NO domain title, NO weight eyebrow)
    expect(mainHtml).toMatch(/<nav[^>]*aria-label="Breadcrumb"/);
    expect(mainText).toContain('Course / Teams of agents');
    expect(mainText).not.toContain('Agentic Architecture & Orchestration');
    expect(mainText).not.toContain('27% of the exam');

    // 2. Summary line: "3 lessons and 2 tests" (no Mastery label or answered count yet)
    expect(extractByTestId(mainHtml, 'topic-detail-summary')).toBe('3 lessons and 2 tests');
    expect(mainHtml).not.toContain('data-testid="topic-detail-mastery"');
    expect(mainHtml).not.toContain('data-testid="topic-detail-slot-coverage"');

    // 3. Exactly ONE .btn-primary ("Start lesson" -> lesson 1) and NO extra links to Course/About the exam
    const primaryMatches = mainHtml.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
    expect(primaryMatches).toHaveLength(1);
    expect(extractByTestId(mainHtml, 'topic-primary-cta')).toBe('Start lesson');
    expect(mainHtml).not.toContain('/course/overview');
    expect(mainText).not.toContain('About the exam');
    expect(mainText).not.toContain('Back to course');

    // 4. Conditional review suggestions omitted when empty
    expect(mainHtml).not.toContain('data-testid="topic-review-suggestions"');

    // 5. ONE shared TopicContentList with 3 lessons + 2 tests; first lesson marked Next; zero Not started; zero 01/02
    expect(mainHtml).toContain('data-testid="topic-content-list-topic-1-2"');
    expect(extractByTestId(mainHtml, 'lesson-status-topic-1-2-lesson-1')).toBe('Next');
    expect(mainHtml).not.toContain('data-testid="lesson-status-topic-1-2-lesson-2"');
    expect(mainHtml).not.toContain('data-testid="topic-test-status-tt-1-2-mid"');
    expect(mainText).not.toMatch(/not started/i);
    expect(mainText).not.toMatch(/\b01\b|\b02\b|\b03\b/);

    // 6. Empty "Your results" completely omitted
    expect(mainHtml).not.toContain('data-testid="topic-past-attempts-section"');
    expect(mainText).not.toContain('Your results');
    expect(mainText).not.toContain('No submitted');

    // 7. Closed native <details> "What the exam expects" with exact Anthropic titles and ZERO descriptions
    expect(mainHtml).toMatch(/<details[^>]*data-testid="topic-exam-expects"[^>]*>/);
    expect(mainHtml).not.toMatch(/<details[^>]*data-testid="topic-exam-expects"[^>]*\bopen\b/);
    expect(mainText).toContain('What the exam expects');
    expect(mainText).toContain('Orchestrate multi-agent systems with coordinator-subagent patterns');
    expect(mainText).toContain('Configure subagent invocation, context passing, and spawning');

    // Author summary & objective descriptions NEVER appear anywhere
    expect(mainText).not.toContain('Drive autonomous model-tool loops strictly via stop_reason');
    expect(mainText).not.toContain('hub-and-spoke coordinator architectures');
    expect(mainText).not.toContain('explicit AgentDefinition declarations');
  });

  it('shows Mastery label, answered test question count, review suggestions ("1 of 3 right"), and "Your results" with Debrief links ONLY when present', () => {
    const detail = makeBaseDetail({
      progressSummary: {
        totalLessons: 2,
        completedLessons: 1,
        inProgressLessons: 1,
        notStartedLessons: 0,
      },
      mastery: {
        band: 'needs_review',
        bandLabel: 'Needs review',
        accuracyPct: 50,
        coveredSlots: 4,
        requiredSlots: 6,
        correctSlots: 2,
      },
      openReviewFlags: [
        {
          taskStatementId: '1.1',
          taskStatementTitle: 'Design and implement agentic loops for autonomous task execution',
          topicId: 'topic-1-1',
          topicTitle: 'How agents loop',
          domainId: 'd1',
          domainCode: 'D1',
          domainTitle: 'Agentic Architecture & Orchestration',
          lastCorrect: 1,
          lastTotal: 3,
          lastAccuracyPct: 33.3,
          sourceAttemptId: 'att_mock_99',
          sourceStableFormId: 'mock-exam-1',
          raisedAt: '2026-12-24T00:00:00.000Z',
          topicHref: '/topics/topic-1-1',
        },
      ],
      primaryAction: {
        kind: 'continue_lesson',
        ctaLabel: 'Continue lesson',
        ctaHref: '/lessons/topic-1-1-lesson-2',
        description: 'Pick up where you left off.',
        lessonId: 'topic-1-1-lesson-2',
        formId: null,
        attemptId: null,
      },
      lessons: [
        {
          lessonId: 'topic-1-1-lesson-1',
          title: 'How an agent knows when to stop',
          slug: 'topic-1-1-lesson-1',
          displayOrder: 1,
          isLab: false,
          status: 'completed',
          currentBeatIndex: 3,
          totalBeats: 3,
          completedAt: '2026-12-24T10:00:00.000Z',
          updatedAt: '2026-12-24T10:00:00.000Z',
          href: '/lessons/topic-1-1-lesson-1',
          unlocked: true,
        },
        {
          lessonId: 'topic-1-1-lesson-2',
          title: 'Debugging a stuck agent loop',
          slug: 'topic-1-1-lesson-2',
          displayOrder: 2,
          isLab: false,
          status: 'in_progress',
          currentBeatIndex: 1,
          totalBeats: 3,
          completedAt: null,
          updatedAt: '2026-12-24T11:00:00.000Z',
          href: '/lessons/topic-1-1-lesson-2',
          unlocked: true,
        },
      ],
      topicTests: [
        {
          formId: 'tt-1-1-end',
          stableFormId: 'tt-1-1-end',
          title: 'Topic test',
          slug: 'tt-1-1-end',
          formRole: 'end_of_topic',
          displayOrder: 1,
          itemCount: 6,
          description: '',
          timingPolicy: 'untimed',
          assistancePolicy: 'unassisted',
          href: '/topics/topic-1-1/tests/tt-1-1-end',
          unlocked: true,
          completed: true,
          latestAccuracyPct: 50,
        },
      ],
      pastAttempts: [
        {
          attemptId: 'att_with_debrief',
          formId: 'tt-1-1-end',
          formTitle: 'Topic test',
          status: 'submitted',
          submittedAt: '2026-12-24T12:00:00.000Z',
          correctCount: 3,
          totalItems: 6,
          unansweredCount: 0,
          accuracyPct: 50,
          elapsedSeconds: 185,
          resultsUrl: '/attempts/att_with_debrief/results',
          hasDebriefSession: true,
          debriefUrl: '/attempts/att_with_debrief/debrief',
        },
        {
          attemptId: 'att_without_debrief',
          formId: 'tt-1-1-end',
          formTitle: 'Topic test',
          status: 'submitted',
          submittedAt: '2026-12-23T12:00:00.000Z',
          correctCount: 2,
          totalItems: 6,
          unansweredCount: 0,
          accuracyPct: 33.3,
          elapsedSeconds: 140,
          resultsUrl: '/attempts/att_without_debrief/results',
          hasDebriefSession: false,
          debriefUrl: '/attempts/att_without_debrief/debrief',
        },
      ],
    });

    const html = renderToStaticMarkup(
      React.createElement(TopicDetailView, { detail, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(html);
    const mainText = stripHtml(mainHtml);

    // Summary line combines lesson progress, Mastery label, and answered test questions
    expect(extractByTestId(mainHtml, 'topic-detail-mastery')).toBe('Needs review');
    expect(mainHtml).toContain('data-mastery-band="needs_review"');
    expect(extractByTestId(mainHtml, 'topic-detail-slot-coverage')).toBe(
      '4 of 6 test questions answered'
    );
    expect(mainText).toContain(
      '1 of 2 lessons done · Needs review · 4 of 6 test questions answered'
    );

    // Review suggestions show "1 of 3 right" and link to mock results
    expect(mainHtml).toContain('data-testid="topic-review-suggestions"');
    expect(mainHtml).toContain('data-testid="topic-review-flag-row-1.1"');
    expect(mainText).toContain('1 of 3 right');
    expect(mainHtml).toContain('href="/attempts/att_mock_99/results"');

    // Shared list shows completed tick, Next · In progress (with real DOM whitespace around ·), and completed test score
    expect(mainHtml).toMatch(
      /data-testid="lesson-status-topic-1-1-lesson-1"[\s\S]*?<span class="sr-only">Completed<\/span>/
    );
    expect(extractByTestId(mainHtml, 'lesson-status-topic-1-1-lesson-2')).toBe(
      'Next · In progress'
    );
    expect(mainHtml).toMatch(
      /data-testid="lesson-status-topic-1-1-lesson-2"[^>]*><span[^>]*>Next<\/span> <span aria-hidden="true"[^>]*>·<\/span> <span[^>]*>In progress<\/span><\/span>/
    );
    expect(mainHtml).toMatch(
      /data-testid="topic-test-status-tt-1-1-end"[\s\S]*?<span class="sr-only">Completed, <\/span>50%/
    );

    // "Your results" shows both attempts; Debrief link ONLY on attempt with existing debrief session
    expect(mainHtml).toContain('data-testid="topic-past-attempts-section"');
    expect(mainText).toContain('Your results');
    expect(extractByTestId(mainHtml, 'topic-past-attempt-score-att_with_debrief')).toBe(
      '50% (3 / 6)'
    );
    expect(extractByTestId(mainHtml, 'topic-past-attempt-debrief-att_with_debrief')).toBe(
      'Continue going over mistakes'
    );
    expect(mainHtml).toContain('href="/attempts/att_with_debrief/debrief"');
    expect(mainHtml).toContain('href="/attempts/att_with_debrief/results"');
    expect(mainHtml).not.toContain('data-testid="topic-past-attempt-debrief-att_without_debrief"');
    expect(mainHtml).toContain('href="/attempts/att_without_debrief/results"');
  });

  it('preserves exact Anthropic exam objective titles from content/syllabus.yaml word-for-word while hiding syllabus topic.summary and ts.description', () => {
    const syllabusPath = path.resolve(process.cwd(), 'content/syllabus.yaml');
    const syllabus = parseYaml(fs.readFileSync(syllabusPath, 'utf8')) as {
      task_statements: Array<{
        task_statement_id: string;
        title: string;
        description: string;
      }>;
      topics: Array<{
        topic_id: string;
        title: string;
        learner_title?: string;
        summary: string;
        task_statement_ids: string[];
      }>;
    };

    const topic11 = syllabus.topics.find((t) => t.topic_id === 'topic-1-1')!;
    const ts11 = syllabus.task_statements.find((ts) => ts.task_statement_id === '1.1')!;

    const detail = makeBaseDetail({
      topic: {
        topicId: topic11.topic_id,
        title: topic11.learner_title ?? topic11.title,
        summary: topic11.summary,
        displayOrder: 1,
        taskStatementIds: topic11.task_statement_ids,
        unlocked: true,
      },
      taskStatements: [
        {
          taskStatementId: ts11.task_statement_id,
          title: ts11.title,
          description: ts11.description,
          examGuideVersion: '1.2',
          isV12Addition: false,
        },
      ],
    });

    const mainText = stripHtml(
      extractMainHtml(
        renderToStaticMarkup(
          React.createElement(TopicDetailView, { detail, learnerEmail: 'learner@example.com' })
        )
      )
    );

    expect(mainText).toContain(ts11.title);
    expect(mainText).not.toContain('stop_reason');
    expect(mainText).not.toContain('deterministic loop guards');
    expect(mainText).not.toContain('brittle heuristic parsing');
  });

  it('shows both Next and failing score (Next · 50%) on a retake-target Topic Test while keeping untaken Next tests as Next only', () => {
    const retakeDetail = makeBaseDetail({
      progressSummary: {
        totalLessons: 2,
        completedLessons: 2,
        inProgressLessons: 0,
        notStartedLessons: 0,
      },
      mastery: {
        band: 'needs_review',
        bandLabel: 'Needs review',
        accuracyPct: 50,
        coveredSlots: 6,
        requiredSlots: 6,
        correctSlots: 3,
      },
      primaryAction: {
        kind: 'retake_topic_test',
        ctaLabel: 'Retake topic test',
        ctaHref: '/topics/topic-1-1/tests/tt-1-1-mid',
        description: 'Retake the topic test to reach 80%.',
        lessonId: null,
        formId: 'tt-1-1-mid',
        attemptId: null,
      },
      lessons: [
        {
          lessonId: 'topic-1-1-lesson-1',
          title: 'How an agent knows when to stop',
          slug: 'topic-1-1-lesson-1',
          displayOrder: 1,
          isLab: false,
          status: 'completed',
          currentBeatIndex: 3,
          totalBeats: 3,
          completedAt: '2026-12-24T10:00:00.000Z',
          updatedAt: '2026-12-24T10:00:00.000Z',
          href: '/lessons/topic-1-1-lesson-1',
          unlocked: true,
        },
      ],
      topicTests: [
        {
          formId: 'tt-1-1-mid',
          stableFormId: 'tt-1-1-mid',
          title: 'Topic test 1 of 2',
          slug: 'tt-1-1-mid',
          formRole: 'mid_topic',
          displayOrder: 1,
          itemCount: 6,
          description: '',
          timingPolicy: 'untimed',
          assistancePolicy: 'unassisted',
          href: '/topics/topic-1-1/tests/tt-1-1-mid',
          unlocked: true,
          completed: true,
          latestAccuracyPct: 50,
        },
        {
          formId: 'tt-1-1-end',
          stableFormId: 'tt-1-1-end',
          title: 'Topic test 2 of 2',
          slug: 'tt-1-1-end',
          formRole: 'end_of_topic',
          displayOrder: 2,
          itemCount: 6,
          description: '',
          timingPolicy: 'untimed',
          assistancePolicy: 'unassisted',
          href: '/topics/topic-1-1/tests/tt-1-1-end',
          unlocked: true,
          completed: true,
          latestAccuracyPct: 83.3,
        },
      ],
    });

    const retakeHtml = renderToStaticMarkup(
      React.createElement(TopicDetailView, { detail: retakeDetail, learnerEmail: 'learner@example.com' })
    );
    // Retake target (Test 1 scored 50%) shows BOTH Next and 50% with spaces around · and text-bad
    expect(retakeHtml).toMatch(
      /data-testid="topic-test-status-tt-1-1-mid"[^>]*><span[^>]*>Next<\/span> <span aria-hidden="true"[^>]*>·<\/span> <span[^>]*text-bad[^>]*><span class="sr-only">Completed, <\/span>50%<\/span><\/span>/
    );
    expect(extractByTestId(retakeHtml, 'topic-test-status-tt-1-1-mid')).toBe(
      'Next · Completed, 50%'
    );
    // Non-target passing test keeps score only
    expect(retakeHtml).toMatch(
      /data-testid="topic-test-status-tt-1-1-end"[^>]*><span[^>]*text-ok[^>]*><span class="sr-only">Completed, <\/span>83\.3%<\/span><\/span>/
    );

    // Untaken Next test still shows only Next
    const untakenNextDetail = makeBaseDetail({
      primaryAction: {
        kind: 'take_topic_test',
        ctaLabel: 'Open topic test',
        ctaHref: '/topics/topic-1-1/tests/tt-1-1-end',
        description: 'Take the topic test.',
        lessonId: null,
        formId: 'tt-1-1-end',
        attemptId: null,
      },
    });
    const untakenHtml = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail: untakenNextDetail,
        learnerEmail: 'learner@example.com',
      })
    );
    expect(extractByTestId(untakenHtml, 'topic-test-status-tt-1-1-end')).toBe('Next');
  });

  it('handles 0-test partial releases and active attempts cleanly in resolveTopicDetailPrimaryAction', () => {
    const zeroTestDone = resolveTopicDetailPrimaryAction({
      topicId: 'topic-partial',
      lessons: [
        {
          lessonId: 'l1',
          status: 'completed',
          updatedAt: '2026-12-25T00:00:00.000Z',
          href: '/lessons/l1',
        },
      ],
      topicTests: [],
      mastery: { band: 'not_started' },
    });
    expect(zeroTestDone).toMatchObject({
      kind: 'back_to_course',
      ctaLabel: 'Back to the course',
      ctaHref: '/course',
      lessonId: null,
      formId: null,
    });

    const activeOtherMock = resolveTopicDetailPrimaryAction({
      topicId: 'topic-1-1',
      lessons: [
        { lessonId: 'l1', status: 'not_started', updatedAt: null, href: '/lessons/l1' },
      ],
      topicTests: [],
      mastery: { band: 'not_started' },
      activeAttempt: {
        attemptId: 'att_m1',
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        topicId: null,
        title: 'Mock exam 1',
        resumeUrl: '/attempts/att_m1',
        startedAt: '2026-12-25T00:00:00.000Z',
        expiresAt: '2026-12-25T02:00:00.000Z',
        remainingSeconds: 7000,
      },
    });
    expect(activeOtherMock).toMatchObject({
      kind: 'resume_attempt',
      ctaLabel: 'Resume mock exam',
      ctaHref: '/attempts/att_m1',
      formId: null,
      lessonId: null,
    });
  });

  it('prioritizes a Topic Test with uncovered slots over a lower-scoring sibling in Topics 1.2 and 3.1 (#166)', () => {
    // Topic 1.2: tt-1-2-mid has lower accuracy (66.7% with a missed step) and full coverage,
    // while tt-1-2-end has 100% prior score but uncovered slots after objective_changed replacement.
    const topic12Action = resolveTopicDetailPrimaryAction({
      topicId: 'topic-1-2',
      lessons: [
        {
          lessonId: 'topic-1-2-lesson-1',
          status: 'completed',
          updatedAt: '2026-12-25T10:00:00.000Z',
          href: '/lessons/topic-1-2-lesson-1',
        },
        {
          lessonId: 'topic-1-2-lesson-2',
          status: 'completed',
          updatedAt: '2026-12-25T10:30:00.000Z',
          href: '/lessons/topic-1-2-lesson-2',
        },
      ],
      topicTests: [
        {
          formId: 'tt-1-2-mid',
          stableFormId: 'tt-1-2-mid',
          formRole: 'mid_topic',
          afterLessonId: 'topic-1-2-lesson-2',
          displayOrder: 1,
          href: '/topics/topic-1-2/tests/tt-1-2-mid',
          completed: true,
          latestAccuracyPct: 66.7,
          hasUncoveredSlots: false,
          mostMissedStep: {
            lessonId: 'topic-1-2-lesson-1',
            lessonTitle: 'Splitting work across subagents',
            beatId: 'beat-1',
            beatIndex: 0,
            stepNumber: 1,
            stepTitle: 'Coordinator basics',
            href: '/lessons/topic-1-2-lesson-1?step=1',
          },
        },
        {
          formId: 'tt-1-2-end',
          stableFormId: 'tt-1-2-end',
          formRole: 'end_of_topic',
          afterLessonId: null,
          displayOrder: 2,
          href: '/topics/topic-1-2/tests/tt-1-2-end',
          completed: true,
          latestAccuracyPct: 100,
          hasUncoveredSlots: true,
        },
      ],
      mastery: { band: 'developing' },
    });

    expect(topic12Action).toMatchObject({
      kind: 'retake_topic_test',
      ctaLabel: 'Retake topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-end',
      formId: 'tt-1-2-end',
    });
    expect(topic12Action.secondaryAction).toBeUndefined();

    // Topic 3.1: tt-3-1-end has lower accuracy (75%), while tt-3-1-mid has 100% but an uncovered slot.
    const topic31Action = resolveTopicDetailPrimaryAction({
      topicId: 'topic-3-1',
      lessons: [
        {
          lessonId: 'topic-3-1-lesson-1',
          status: 'completed',
          updatedAt: '2026-12-25T10:00:00.000Z',
          href: '/lessons/topic-3-1-lesson-1',
        },
        {
          lessonId: 'topic-3-1-lesson-2',
          status: 'completed',
          updatedAt: '2026-12-25T10:30:00.000Z',
          href: '/lessons/topic-3-1-lesson-2',
        },
      ],
      topicTests: [
        {
          formId: 'tt-3-1-mid',
          stableFormId: 'tt-3-1-mid',
          formRole: 'mid_topic',
          afterLessonId: 'topic-3-1-lesson-2',
          displayOrder: 1,
          href: '/topics/topic-3-1/tests/tt-3-1-mid',
          completed: true,
          latestAccuracyPct: 100,
          hasUncoveredSlots: true,
        },
        {
          formId: 'tt-3-1-end',
          stableFormId: 'tt-3-1-end',
          formRole: 'end_of_topic',
          afterLessonId: null,
          displayOrder: 2,
          href: '/topics/topic-3-1/tests/tt-3-1-end',
          completed: true,
          latestAccuracyPct: 75,
          hasUncoveredSlots: false,
        },
      ],
      mastery: { band: 'developing' },
    });

    expect(topic31Action).toMatchObject({
      kind: 'retake_topic_test',
      ctaLabel: 'Retake topic test',
      ctaHref: '/topics/topic-3-1/tests/tt-3-1-mid',
      formId: 'tt-3-1-mid',
    });

    // Fallback when all slots have valid evidence: still picks the lower-scoring test.
    const allCoveredAction = resolveTopicDetailPrimaryAction({
      topicId: 'topic-1-2',
      lessons: [
        {
          lessonId: 'topic-1-2-lesson-1',
          status: 'completed',
          updatedAt: '2026-12-25T10:00:00.000Z',
          href: '/lessons/topic-1-2-lesson-1',
        },
      ],
      topicTests: [
        {
          formId: 'tt-1-2-mid',
          stableFormId: 'tt-1-2-mid',
          formRole: 'mid_topic',
          displayOrder: 1,
          href: '/topics/topic-1-2/tests/tt-1-2-mid',
          completed: true,
          latestAccuracyPct: 66.7,
          hasUncoveredSlots: false,
        },
        {
          formId: 'tt-1-2-end',
          stableFormId: 'tt-1-2-end',
          formRole: 'end_of_topic',
          displayOrder: 2,
          href: '/topics/topic-1-2/tests/tt-1-2-end',
          completed: true,
          latestAccuracyPct: 87.5,
          hasUncoveredSlots: false,
        },
      ],
      mastery: { band: 'developing' },
    });

    expect(allCoveredAction).toMatchObject({
      kind: 'retake_topic_test',
      ctaLabel: 'Retake topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-mid',
      formId: 'tt-1-2-mid',
    });
  });
});

describe('Issue #83 — Real Postgres 5-case button cascade, 2-test split Topic progression, uncapped taken-test tracking, and active attempt resume', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };
  const RELEASE_ID = 'rel-t83-topic-v1';
  const NAMESPACE = 'ns-t83-topic-v1';

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t83_topic');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    await seedMultiDomainCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      activate: true,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  async function seedSubmittedTopicTestAttempt(params: {
    attemptId: string;
    learnerId: string;
    formId: string;
    topicId: string;
    domainId?: string;
    correctCount: number;
    submittedAtIso: string;
  }): Promise<void> {
    const domainId = params.domainId ?? 'd1';
    const itemsRes = await dbQuery<{
      item_id: string;
      slot_id: string;
      primary_task_statement_id: string;
      stem_markdown: string;
      correct_option_id: string;
      wrong_option_id: string;
    }>(
      `SELECT
         fi.item_id,
         i.slot_id,
         i.primary_task_statement_id,
         i.stem_markdown,
         ik.correct_option_id,
         (SELECT io.option_id FROM item_options io
           WHERE io.content_release_id = fi.content_release_id
             AND io.item_id = fi.item_id
             AND io.option_id <> ik.correct_option_id
           LIMIT 1) AS wrong_option_id
       FROM form_items fi
       JOIN items i
         ON i.content_release_id = fi.content_release_id
        AND i.item_id = fi.item_id
       JOIN item_keys ik
         ON ik.content_release_id = fi.content_release_id
        AND ik.item_id = fi.item_id
      WHERE fi.content_release_id = $1
        AND fi.form_id = $2
      ORDER BY fi.display_order ASC`,
      [RELEASE_ID, params.formId]
    );

    const totalItems = itemsRes.rows.length;
    const clampedCorrect = Math.max(0, Math.min(totalItems, params.correctCount));
    const accuracyPct =
      totalItems > 0 ? Math.round((clampedCorrect / totalItems) * 10000) / 100 : 0;

    await dbQuery(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status, started_at, submitted_at
       ) VALUES ($1, $2, $3, 'topic_test', $4, $5, $6, 'submitted', $7, $7)`,
      [
        params.attemptId,
        params.learnerId,
        params.formId,
        params.topicId,
        RELEASE_ID,
        NAMESPACE,
        params.submittedAtIso,
      ]
    );

    await dbQuery(
      `INSERT INTO attempt_outcomes (
         attempt_id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, total_items,
         correct_count, unanswered_count,
         accuracy_pct, elapsed_seconds, graded_at
       ) VALUES ($1, $2, $3, 'topic_test', $4, $5, $6, $7, 0, $8, 120, $9)`,
      [
        params.attemptId,
        params.learnerId,
        params.formId,
        params.topicId,
        RELEASE_ID,
        totalItems,
        clampedCorrect,
        accuracyPct,
        params.submittedAtIso,
      ]
    );

    for (let i = 0; i < itemsRes.rows.length; i += 1) {
      const row = itemsRes.rows[i];
      const isCorrect = i < clampedCorrect;
      const selectedOptionId = isCorrect ? row.correct_option_id : row.wrong_option_id;
      const selectedLetter = isCorrect ? 'A' : 'B';
      await dbQuery(
        `INSERT INTO attempt_outcome_items (
           attempt_id, learner_id, item_position, item_id, item_revision_id,
           slot_id, form_kind, domain_id, topic_id, primary_task_statement_id,
           selected_option_id, selected_display_letter,
           correct_option_id, correct_display_letter,
           is_correct, flagged, pinned_stem_markdown,
           pinned_options_json, pinned_explanation_summary, graded_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 'topic_test', $7, $8, $9, $10, $11, $12, 'A', $13, false, $14, '[]'::jsonb, '', $15)`,
        [
          params.attemptId,
          params.learnerId,
          i,
          row.item_id,
          `${row.item_id}:v1`,
          row.slot_id,
          domainId,
          params.topicId,
          row.primary_task_statement_id,
          selectedOptionId,
          selectedLetter,
          row.correct_option_id,
          isCorrect,
          row.stem_markdown,
          params.submittedAtIso,
        ]
      );
    }
  }

  it('walks through all 5 button cascade cases on 2-test split Topic 1.2 (Start -> Continue -> Open test 1 -> Open test 2 -> Retake lowest test -> Back to the course)', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_t83_cascade',
      't83-cascade@example.com'
    );

    // Case 2: Brand new -> Start lesson (lesson 1)
    const step0 = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(step0).not.toBeNull();
    expect(step0!.primaryAction).toMatchObject({
      kind: 'start_lesson',
      ctaLabel: 'Start lesson',
      ctaHref: '/lessons/topic-1-2-lesson-1',
      lessonId: 'topic-1-2-lesson-1',
      formId: null,
    });
    expect(step0!.topicTests.map((t) => [t.formId, t.completed, t.latestAccuracyPct])).toEqual([
      ['tt-1-2-mid', false, null],
      ['tt-1-2-end', false, null],
    ]);

    // Case 1: Lesson 1 completed, Lesson 2 in_progress -> Continue lesson (lesson 2)
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-1-2-lesson-1',
      status: 'completed',
      updatedAtIso: '2026-12-25T10:00:00.000Z',
    });
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-1-2-lesson-2',
      status: 'in_progress',
      updatedAtIso: '2026-12-25T10:15:00.000Z',
    });
    const step1 = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(step1!.primaryAction).toMatchObject({
      kind: 'continue_lesson',
      ctaLabel: 'Continue lesson',
      ctaHref: '/lessons/topic-1-2-lesson-2',
      lessonId: 'topic-1-2-lesson-2',
      formId: null,
    });

    // Case 3a: Both lessons completed, neither Topic Test taken -> Open topic test (1 of 2)
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-1-2-lesson-2',
      status: 'completed',
      updatedAtIso: '2026-12-25T10:30:00.000Z',
    });
    const step2 = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(step2!.primaryAction).toMatchObject({
      kind: 'take_topic_test',
      ctaLabel: 'Open topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-mid',
      lessonId: null,
      formId: 'tt-1-2-mid',
    });

    // Case 3b: Pass test 1 of 2 (6/6 = 100%) -> advances to Open topic test pointing to test 2 of 2!
    await seedSubmittedTopicTestAttempt({
      attemptId: 'att_t83_mid_pass',
      learnerId: learner.id,
      formId: 'tt-1-2-mid',
      topicId: 'topic-1-2',
      correctCount: 6,
      submittedAtIso: '2026-12-25T11:00:00.000Z',
    });
    const step3 = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(step3!.topicTests.map((t) => [t.formId, t.completed, t.latestAccuracyPct])).toEqual([
      ['tt-1-2-mid', true, 100],
      ['tt-1-2-end', false, null],
    ]);
    expect(step3!.primaryAction).toMatchObject({
      kind: 'take_topic_test',
      ctaLabel: 'Open topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-end',
      lessonId: null,
      formId: 'tt-1-2-end',
    });
    const step3Html = renderToStaticMarkup(
      React.createElement(TopicDetailView, { detail: step3!, learnerEmail: learner.email })
    );
    expect(extractByTestId(step3Html, 'topic-test-status-tt-1-2-end')).toBe('Next');
    expect(step3Html).toMatch(
      /data-testid="topic-test-status-tt-1-2-mid"[\s\S]*?<span class="sr-only">Completed, <\/span>100%/
    );

    // Case 4: Take test 2 of 2 and score 4/8 (50%) -> total 10/14 = 71.43% (developing, != mastered) -> Retake topic test pointing to lowest test (tt-1-2-end)!
    await seedSubmittedTopicTestAttempt({
      attemptId: 'att_t83_end_low',
      learnerId: learner.id,
      formId: 'tt-1-2-end',
      topicId: 'topic-1-2',
      correctCount: 4,
      submittedAtIso: '2026-12-25T11:30:00.000Z',
    });
    const step4 = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(step4!.mastery.band).toBe('developing');
    expect(step4!.topicTests.map((t) => [t.formId, t.completed, t.latestAccuracyPct])).toEqual([
      ['tt-1-2-mid', true, 100],
      ['tt-1-2-end', true, 50],
    ]);
    expect(step4!.primaryAction).toMatchObject({
      kind: 'retake_topic_test',
      ctaLabel: 'Retake topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-end',
      lessonId: null,
      formId: 'tt-1-2-end',
    });
    const step4Html = renderToStaticMarkup(
      React.createElement(TopicDetailView, { detail: step4!, learnerEmail: learner.email })
    );
    expect(step4Html).toMatch(
      /data-testid="topic-test-status-tt-1-2-end"[^>]*><span[^>]*>Next<\/span> <span aria-hidden="true"[^>]*>·<\/span> <span[^>]*text-bad[^>]*><span class="sr-only">Completed, <\/span>50%<\/span><\/span>/
    );

    // Case 5: Retake test 2 of 2 and pass 8/8 (100%) -> total 14/14 = 100% (mastered) -> Back to the course (/course)!
    await seedSubmittedTopicTestAttempt({
      attemptId: 'att_t83_end_pass',
      learnerId: learner.id,
      formId: 'tt-1-2-end',
      topicId: 'topic-1-2',
      correctCount: 8,
      submittedAtIso: '2026-12-25T12:00:00.000Z',
    });
    const step5 = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(step5!.mastery.band).toBe('mastered');
    expect(step5!.mastery.coveredSlots).toBe(14);
    expect(step5!.mastery.requiredSlots).toBe(14);
    expect(step5!.primaryAction).toMatchObject({
      kind: 'back_to_course',
      ctaLabel: 'Back to the course',
      ctaHref: '/course',
      lessonId: null,
      formId: null,
    });

    const step5Html = renderToStaticMarkup(
      React.createElement(TopicDetailView, { detail: step5!, learnerEmail: learner.email })
    );
    expect(extractByTestId(step5Html, 'topic-primary-cta')).toBe('Back to the course');
    expect(extractByTestId(step5Html, 'topic-detail-mastery')).toBe('Mastered');
    expect(extractByTestId(step5Html, 'topic-detail-slot-coverage')).toBe(
      '14 of 14 test questions answered'
    );
  });

  it('tracks taken Topic Tests uncapped past the pastAttempts LIMIT and resumes an active Topic Test attempt cleanly', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_t83_uncapped',
      't83-uncapped@example.com'
    );

    // Complete all lessons in topic-1-2
    for (const lessonId of ['topic-1-2-lesson-1', 'topic-1-2-lesson-2']) {
      await upsertTestLessonProgress({
        connectionString: db.connectionString,
        learnerId: learner.id,
        lessonId,
        status: 'completed',
        updatedAtIso: '2026-12-25T08:00:00.000Z',
      });
    }

    // Submit 1 old attempt on tt-1-2-mid (6/6 = 100%)
    await seedSubmittedTopicTestAttempt({
      attemptId: 'att_t83_old_mid',
      learnerId: learner.id,
      formId: 'tt-1-2-mid',
      topicId: 'topic-1-2',
      correctCount: 6,
      submittedAtIso: '2026-12-24T00:00:00.000Z',
    });

    // Insert 55 newer submitted attempts on tt-1-2-end (3/8 = 37.5%) so att_t83_old_mid falls outside LIMIT 50!
    for (let i = 1; i <= 55; i += 1) {
      const ts = new Date(Date.UTC(2026, 11, 25, 0, i, 0)).toISOString();
      const attemptId = `att_t83_many_end_${String(i).padStart(2, '0')}`;
      await dbQuery(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, topic_id,
           pinned_content_release_id, pinned_corpus_namespace, status, started_at, submitted_at
         ) VALUES ($1, $2, 'tt-1-2-end', 'topic_test', 'topic-1-2', $3, $4, 'submitted', $5, $5)`,
        [attemptId, learner.id, RELEASE_ID, NAMESPACE, ts]
      );
      await dbQuery(
        `INSERT INTO attempt_outcomes (
           attempt_id, learner_id, form_id, form_kind, topic_id,
           pinned_content_release_id, total_items,
           correct_count, unanswered_count,
           accuracy_pct, elapsed_seconds, graded_at
         ) VALUES ($1, $2, 'tt-1-2-end', 'topic_test', 'topic-1-2', $3, 8, 3, 0, 37.5, 90, $4)`,
        [attemptId, learner.id, RELEASE_ID, ts]
      );
    }

    const detail = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(detail).not.toBeNull();
    // Display list is capped at 50 and contains ONLY tt-1-2-end
    expect(detail!.pastAttempts).toHaveLength(50);
    expect(detail!.pastAttempts.every((a) => a.formId === 'tt-1-2-end')).toBe(true);

    // Yet uncapped tracking STILL knows tt-1-2-mid WAS taken (100%) AND tt-1-2-end WAS taken (37.5%)!
    expect(detail!.topicTests.map((t) => [t.formId, t.completed, t.latestAccuracyPct])).toEqual([
      ['tt-1-2-mid', true, 100],
      ['tt-1-2-end', true, 37.5],
    ]);
    // Therefore Case 4 fires (Retake topic test pointing to lowest accuracy tt-1-2-end), NOT Case 3!
    expect(detail!.primaryAction).toMatchObject({
      kind: 'retake_topic_test',
      ctaLabel: 'Retake topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-end',
      formId: 'tt-1-2-end',
    });

    // Active attempt check: insert an active in_progress Topic Test on topic-1-1 for a fresh learner
    const learnerActive = await upsertLearnerByWorkOsUserId(
      'wos_t83_active',
      't83-active@example.com'
    );
    await dbQuery(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status, started_at
       ) VALUES ('att_t83_active_11', $1, 'tt-1-1-end', 'topic_test', 'topic-1-1', $2, $3, 'in_progress', now())`,
      [learnerActive.id, RELEASE_ID, NAMESPACE]
    );

    const activeDetail = await getTopicDetailForLearner(pool, learnerActive.id, 'topic-1-1');
    expect(activeDetail!.primaryAction).toMatchObject({
      kind: 'resume_attempt',
      ctaLabel: 'Resume topic test',
      ctaHref: '/attempts/att_t83_active_11',
      formId: 'tt-1-1-end',
      attemptId: 'att_t83_active_11',
    });
    const activeHtml = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail: activeDetail!,
        learnerEmail: learnerActive.email,
      })
    );
    expect(extractByTestId(activeHtml, 'topic-test-status-tt-1-1-end')).toBe('In progress');
  });
});

describe('Issue #166 — Real Postgres uncovered-slot retake routing in multi-test Topics 1.2 and 3.1', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };
  const RELEASE_V1 = 'rel-166-retake-v1';
  const RELEASE_V2 = 'rel-166-retake-v2';
  const NAMESPACE = 'ns-166-retake';

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t166_retake');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    await seedMultiDomainCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE_V1,
      namespace: NAMESPACE,
      activate: true,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  async function seedSubmittedAttemptForRelease(params: {
    attemptId: string;
    learnerId: string;
    releaseId: string;
    formId: string;
    topicId: string;
    domainId: string;
    correctCount: number;
    submittedAtIso: string;
    isPractice?: boolean;
  }): Promise<void> {
    const itemsRes = await dbQuery<{
      item_id: string;
      slot_id: string;
      primary_task_statement_id: string;
      stem_markdown: string;
      correct_option_id: string;
      wrong_option_id: string;
    }>(
      `SELECT
         fi.item_id,
         i.slot_id,
         i.primary_task_statement_id,
         i.stem_markdown,
         ik.correct_option_id,
         (SELECT io.option_id FROM item_options io
           WHERE io.content_release_id = fi.content_release_id
             AND io.item_id = fi.item_id
             AND io.option_id <> ik.correct_option_id
           LIMIT 1) AS wrong_option_id
       FROM form_items fi
       JOIN items i
         ON i.content_release_id = fi.content_release_id
        AND i.item_id = fi.item_id
       JOIN item_keys ik
         ON ik.content_release_id = fi.content_release_id
        AND ik.item_id = fi.item_id
      WHERE fi.content_release_id = $1
        AND fi.form_id = $2
      ORDER BY fi.display_order ASC`,
      [params.releaseId, params.formId]
    );

    const totalItems = itemsRes.rows.length;
    const clampedCorrect = Math.max(0, Math.min(totalItems, params.correctCount));
    const accuracyPct =
      totalItems > 0 ? Math.round((clampedCorrect / totalItems) * 10000) / 100 : 0;

    await dbQuery(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status, is_practice, started_at, submitted_at
       ) VALUES ($1, $2, $3, 'topic_test', $4, $5, $6, 'submitted', $7, $8, $8)`,
      [
        params.attemptId,
        params.learnerId,
        params.formId,
        params.topicId,
        params.releaseId,
        NAMESPACE,
        Boolean(params.isPractice),
        params.submittedAtIso,
      ]
    );

    await dbQuery(
      `INSERT INTO attempt_outcomes (
         attempt_id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, total_items,
         correct_count, unanswered_count,
         accuracy_pct, elapsed_seconds, graded_at
       ) VALUES ($1, $2, $3, 'topic_test', $4, $5, $6, $7, 0, $8, 120, $9)`,
      [
        params.attemptId,
        params.learnerId,
        params.formId,
        params.topicId,
        params.releaseId,
        totalItems,
        clampedCorrect,
        accuracyPct,
        params.submittedAtIso,
      ]
    );

    for (let i = 0; i < itemsRes.rows.length; i += 1) {
      const row = itemsRes.rows[i];
      const isCorrect = i < clampedCorrect;
      const selectedOptionId = isCorrect ? row.correct_option_id : row.wrong_option_id;
      await dbQuery(
        `INSERT INTO attempt_outcome_items (
           attempt_id, learner_id, item_position, item_id, item_revision_id,
           slot_id, form_kind, domain_id, topic_id, primary_task_statement_id,
           selected_option_id, selected_display_letter,
           correct_option_id, correct_display_letter,
           is_correct, flagged, pinned_stem_markdown,
           pinned_options_json, pinned_explanation_summary, graded_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 'topic_test', $7, $8, $9, $10, $11, $12, 'A', $13, false, $14, '[]'::jsonb, '', $15)`,
        [
          params.attemptId,
          params.learnerId,
          i,
          row.item_id,
          `${row.item_id}:rev`,
          row.slot_id,
          params.domainId,
          params.topicId,
          row.primary_task_statement_id,
          selectedOptionId,
          isCorrect ? 'A' : 'B',
          row.correct_option_id,
          isCorrect,
          row.stem_markdown,
          params.submittedAtIso,
        ]
      );
    }
  }

  async function supersedeSlotInRelease(params: {
    releaseId: string;
    formId: string;
    oldItemId: string;
    newItemId: string;
    slotId: string;
    reason: 'objective_changed' | 'equivalent_refresh';
  }): Promise<void> {
    await dbQuery(
      `UPDATE items
          SET status = 'retired'
        WHERE content_release_id = $1 AND item_id = $2`,
      [params.releaseId, params.oldItemId]
    );
    await dbQuery(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256,
         item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
         difficulty, stem_markdown, source_refs_json, status,
         supersedes_item_id, supersedes_reason
       )
       SELECT
         content_release_id, $2, content_version + 1, md5($2),
         item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
         difficulty, stem_markdown || ' (updated)', source_refs_json, 'active',
         $3, $4
       FROM items
       WHERE content_release_id = $1 AND item_id = $3`,
      [params.releaseId, params.newItemId, params.oldItemId, params.reason]
    );
    await dbQuery(
      `INSERT INTO item_options (
         content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
       )
       SELECT content_release_id, $2, option_id, text_markdown, distractor_flaw_type, display_order
       FROM item_options
       WHERE content_release_id = $1 AND item_id = $3`,
      [params.releaseId, params.newItemId, params.oldItemId]
    );
    await dbQuery(
      `INSERT INTO item_keys (
         content_release_id, item_id, correct_option_id,
         per_option_rationales_json, explanation_summary, grading_source_refs_json
       )
       SELECT content_release_id, $2, correct_option_id,
              per_option_rationales_json, explanation_summary, grading_source_refs_json
       FROM item_keys
       WHERE content_release_id = $1 AND item_id = $3`,
      [params.releaseId, params.newItemId, params.oldItemId]
    );
    await dbQuery(
      `UPDATE form_items
          SET item_id = $2
        WHERE content_release_id = $1
          AND form_id = $3
          AND item_id = $4`,
      [params.releaseId, params.newItemId, params.formId, params.oldItemId]
    );
  }

  it('routes "Retake topic test" to the changed test in Topics 1.2 and 3.1 even when the unchanged sibling has a lower score, and restores Mastered after a counting retake', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_t166_uncovered',
      't166-uncovered@example.com'
    );

    // Complete all lessons in Topics 1.2 and 3.1
    for (const lessonId of [
      'topic-1-2-lesson-1',
      'topic-1-2-lesson-2',
      'topic-3-1-lesson-1',
      'topic-3-1-lesson-2',
    ]) {
      await upsertTestLessonProgress({
        connectionString: db.connectionString,
        learnerId: learner.id,
        lessonId,
        status: 'completed',
        updatedAtIso: '2026-12-25T10:00:00.000Z',
      });
    }

    // Topic 1.2 on v1: mid = 5/6 (83.33% - lower), end = 8/8 (100% - higher) -> Mastered (13/14 = 92.86%)
    await seedSubmittedAttemptForRelease({
      attemptId: 'att_166_t12_mid_v1',
      learnerId: learner.id,
      releaseId: RELEASE_V1,
      formId: 'tt-1-2-mid',
      topicId: 'topic-1-2',
      domainId: 'd1',
      correctCount: 5,
      submittedAtIso: '2026-12-25T11:00:00.000Z',
    });
    await seedSubmittedAttemptForRelease({
      attemptId: 'att_166_t12_end_v1',
      learnerId: learner.id,
      releaseId: RELEASE_V1,
      formId: 'tt-1-2-end',
      topicId: 'topic-1-2',
      domainId: 'd1',
      correctCount: 8,
      submittedAtIso: '2026-12-25T11:10:00.000Z',
    });

    // Topic 3.1 on v1: mid = 6/6 (100% - higher), end = 7/8 (87.5% - lower) -> Mastered (13/14 = 92.86%)
    await seedSubmittedAttemptForRelease({
      attemptId: 'att_166_t31_mid_v1',
      learnerId: learner.id,
      releaseId: RELEASE_V1,
      formId: 'tt-3-1-mid',
      topicId: 'topic-3-1',
      domainId: 'd3',
      correctCount: 6,
      submittedAtIso: '2026-12-25T11:20:00.000Z',
    });
    await seedSubmittedAttemptForRelease({
      attemptId: 'att_166_t31_end_v1',
      learnerId: learner.id,
      releaseId: RELEASE_V1,
      formId: 'tt-3-1-end',
      topicId: 'topic-3-1',
      domainId: 'd3',
      correctCount: 7,
      submittedAtIso: '2026-12-25T11:30:00.000Z',
    });

    const t12Before = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    const t31Before = await getTopicDetailForLearner(pool, learner.id, 'topic-3-1');
    expect(t12Before!.mastery.band).toBe('mastered');
    expect(t31Before!.mastery.band).toBe('mastered');

    // Publish and activate Release v2 where tt-1-2-end (slot 02) and tt-3-1-mid (slot 06)
    // each have an objective_changed replacement.
    await seedMultiDomainCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE_V2,
      namespace: NAMESPACE,
      activate: false,
    });
    await supersedeSlotInRelease({
      releaseId: RELEASE_V2,
      formId: 'tt-1-2-end',
      oldItemId: 'item_tt_1_2_end_02_v1',
      newItemId: 'item_tt_1_2_end_02_v2',
      slotId: 'slot_tt_1_2_end_02',
      reason: 'objective_changed',
    });
    await supersedeSlotInRelease({
      releaseId: RELEASE_V2,
      formId: 'tt-3-1-mid',
      oldItemId: 'item_tt_3_1_mid_06_v1',
      newItemId: 'item_tt_3_1_mid_06_v2',
      slotId: 'slot_tt_3_1_mid_06',
      reason: 'objective_changed',
    });
    await dbQuery(
      `UPDATE active_release
          SET content_release_id = $1, activated_at = now()
        WHERE singleton_id = 1`,
      [RELEASE_V2]
    );

    const t12After = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(t12After!.mastery.band).toBe('developing');
    expect(t12After!.mastery.coveredSlots).toBe(13);
    expect(t12After!.mastery.requiredSlots).toBe(14);
    expect(
      t12After!.topicTests.map((t) => [t.formId, t.latestAccuracyPct, t.hasUncoveredSlots])
    ).toEqual([
      ['tt-1-2-mid', 83.33, false],
      ['tt-1-2-end', 100, true],
    ]);
    expect(t12After!.primaryAction).toMatchObject({
      kind: 'retake_topic_test',
      ctaLabel: 'Retake topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-end',
      formId: 'tt-1-2-end',
    });

    const t31After = await getTopicDetailForLearner(pool, learner.id, 'topic-3-1');
    expect(t31After!.mastery.band).toBe('developing');
    expect(t31After!.mastery.coveredSlots).toBe(13);
    expect(t31After!.mastery.requiredSlots).toBe(14);
    expect(
      t31After!.topicTests.map((t) => [t.formId, t.latestAccuracyPct, t.hasUncoveredSlots])
    ).toEqual([
      ['tt-3-1-mid', 100, true],
      ['tt-3-1-end', 87.5, false],
    ]);
    expect(t31After!.primaryAction).toMatchObject({
      kind: 'retake_topic_test',
      ctaLabel: 'Retake topic test',
      ctaHref: '/topics/topic-3-1/tests/tt-3-1-mid',
      formId: 'tt-3-1-mid',
    });

    // A same-day practice run on tt-1-2-end does NOT cover the new slot
    await seedSubmittedAttemptForRelease({
      attemptId: 'att_166_t12_end_v2_practice',
      learnerId: learner.id,
      releaseId: RELEASE_V2,
      formId: 'tt-1-2-end',
      topicId: 'topic-1-2',
      domainId: 'd1',
      correctCount: 8,
      submittedAtIso: '2026-12-25T15:00:00.000Z',
      isPractice: true,
    });
    const t12AfterPractice = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(t12AfterPractice!.mastery.band).toBe('developing');
    expect(t12AfterPractice!.primaryAction).toMatchObject({
      kind: 'retake_topic_test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-end',
      formId: 'tt-1-2-end',
    });

    // A counting retake on a later day restores Mastered and clears hasUncoveredSlots
    await seedSubmittedAttemptForRelease({
      attemptId: 'att_166_t12_end_v2_counting',
      learnerId: learner.id,
      releaseId: RELEASE_V2,
      formId: 'tt-1-2-end',
      topicId: 'topic-1-2',
      domainId: 'd1',
      correctCount: 8,
      submittedAtIso: '2026-12-26T12:00:00.000Z',
      isPractice: false,
    });
    const t12Restored = await getTopicDetailForLearner(pool, learner.id, 'topic-1-2');
    expect(t12Restored!.mastery.band).toBe('mastered');
    expect(t12Restored!.topicTests.every((t) => t.hasUncoveredSlots === false)).toBe(true);
    expect(t12Restored!.primaryAction).toMatchObject({
      kind: 'back_to_course',
      ctaLabel: 'Back to the course',
      ctaHref: '/course',
    });
  });
});
