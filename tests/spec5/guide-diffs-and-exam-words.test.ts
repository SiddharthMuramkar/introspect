import crypto from 'node:crypto';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/course/overview',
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

import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import {
  OVERVIEW_LOOKUP_STORAGE_KEY,
  consumeOverviewLookupState,
  saveOverviewLookupState,
} from '@/components/course/OverviewLookupRestoration';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { buildLessonImmutableSystemPrompt } from '@/lib/ai/compaction';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { lessonGuideDifferencesBlock } from '@/lib/ai/prompt/lesson-facts-block';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import type { AttemptResultsDTO } from '@/lib/assessments/types';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import {
  deduplicateLessonGuideDifferences,
  type LessonFact,
  type LessonGuideDifference,
} from '@/lib/content/lesson-facts';
import { loadContentRelease } from '@/lib/content/loader';
import {
  clearImmutableReleaseCachesForTests,
  getCourseOutline,
  getExamWords,
  getGuideDifferences,
  getGuideDifferencesForLesson,
  getPublicAssessmentForm,
  getPublicLesson,
  type ExamWordDTO,
  type GuideDifferenceDTO,
} from '@/lib/content/projections';
import { stringify as stringifyYaml } from 'yaml';
import {
  CCAR_F_EXAM_WORD_PATTERNS,
  getDefaultCcarFContract,
  getExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import {
  CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS,
  CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL,
  CCDV_F_EXAM_GUIDE_PDF_URL,
  DEMO_F_EXAM_GUIDE_PDF_URL,
} from '@/lib/content/exam-url-policy';
import { loadPersistedReleaseForGates } from '@/lib/content/qa/release-gates';
import {
  runDraftPrQaOnLoadedRelease,
  runGuideDifferencesAndExamWordsQaCheck,
} from '@/lib/content/qa/validator';
import { scanLessonYamlForBannedTerms } from '../helpers/learner-copy-scanner';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  CheckedFactSchema,
  QuestionDifferencesDocumentSchema,
} from '@/lib/content/schemas';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { startOrResumeLessonSession } from '@/lib/lesson/session-service';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import {
  CURATED_CORPUS_MANIFEST,
  EXAM_GUIDE_V1_2_PDF_URL,
} from '@/lib/pinecone/corpus-manifest';
import {
  formatDriftErrataIssue,
  runDriftMonitor,
  type DriftBaselineConfig,
  type DriftHttpFetcher,
} from '@/lib/pinecone/drift';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import {
  createDrainingTestPool,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from '../helpers/pg-test-db';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC_CONTENT_DIR = path.join(REPO_ROOT, 'content');
const LOOK_LOCK_DIR = path.join(REPO_ROOT, 'content/fixtures/look-lock');
const APP_ORIGIN = 'http://127.0.0.1:3205';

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

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function textReply(content: string): Response {
  const chunk = (delta: object, finish_reason: string | null) => ({
    id: 'chatcmpl_spec5',
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
    choices: [{ index: 0, delta, finish_reason }],
  });
  const chunks = [
    chunk({ role: 'assistant', content }, null),
    {
      ...chunk({}, 'stop'),
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  );
}

describe('Spec 5 (#187 & #188) — Content Loader, QA Checks, and Deduplication', () => {
  it('loads and validates the real public content directory (20 guide differences + 96 exam words) with zero QA blockers', async () => {
    const loaded = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
      requireApprovals: false,
    });

    expect(loaded.guideDifferences).toHaveLength(20);
    expect(loaded.examWords?.length ?? 0).toBeGreaterThanOrEqual(90);
    expect(Object.keys(loaded.questionDifferences ?? {})).toHaveLength(0);

    const taskToolWord = loaded.examWords?.find((w) => w.id === 'task-tool');
    expect(taskToolWord?.plain_sentence).toContain('Agent');
    const forkSessionWord = loaded.examWords?.find((w) => w.id === 'fork-session');
    expect(forkSessionWord?.plain_sentence).not.toMatch(/\bwith this option\b/i);

    const qaIssues = runGuideDifferencesAndExamWordsQaCheck(loaded);
    const qaBlockers = qaIssues.filter((i) => i.severity === 'blocker');
    expect(qaBlockers).toEqual([]);

    // Verify all 6 surgically edited Steps keep `explain` <= 120 words and state the Exam guide side
    const editedSteps: Array<{ lessonId: string; beatId: string }> = [
      { lessonId: 'topic-1-1-lesson-1', beatId: 'beat_2_stop_reason_branching' },
      { lessonId: 'topic-1-3-lesson-1', beatId: 'beat_1_deterministic_vs_probabilistic' },
      { lessonId: 'topic-2-1-lesson-2', beatId: 'beat_1_scoped_tool_budgets' },
      { lessonId: 'topic-3-2-lesson-1', beatId: 'beat_1_commands_vs_skills' },
      { lessonId: 'topic-5-1-lesson-2', beatId: 'beat_1_compaction_triggers' },
      { lessonId: 'topic-5-1-lesson-2', beatId: 'beat_4_exploration_scratchpads' },
    ];
    for (const { lessonId, beatId } of editedSteps) {
      const lesson = loaded.lessons.find((l) => l.lesson.lesson_id === lessonId);
      expect(lesson, `Missing lesson ${lessonId}`).toBeDefined();
      const beat = lesson!.lesson.teaching_beats.find((b) => b.beat_id === beatId);
      expect(beat, `Missing beat ${beatId}`).toBeDefined();
      const explainWords = (beat!.learner?.explain ?? '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      expect(
        explainWords.length,
        `${lessonId}/${beatId} explain exceeded 120 words (${explainWords.length})`
      ).toBeLessThanOrEqual(120);
      expect(beat!.learner?.explain ?? '').toMatch(/exam guide/i);
    }

    // Verify every doc_url across both files is an approved official URL
    for (const d of loaded.guideDifferences ?? []) {
      expect(isAllowedOfficialUrl(d.doc_url), `Invalid doc_url on ${d.id}`).toBe(true);
    }
    for (const w of loaded.examWords ?? []) {
      expect(isAllowedOfficialUrl(w.doc_url), `Invalid doc_url on ${w.id}`).toBe(true);
    }
  });

  it('loads and validates look-lock fixtures including invented guide differences, exam words, and question differences', async () => {
    const loaded = await loadContentRelease({
      dir: LOOK_LOCK_DIR,
      requireApprovals: false,
    });

    expect(loaded.guideDifferences).toHaveLength(3);
    expect(loaded.examWords).toHaveLength(6);
    expect(loaded.questionDifferences).toEqual({
      item_ll_m2s1_01_v1: 'diff_ll_01_stop_reason_values',
    });

    const qaBlockers = runGuideDifferencesAndExamWordsQaCheck(loaded).filter(
      (i) => i.severity === 'blocker'
    );
    expect(qaBlockers).toEqual([]);
  });

  it('rejects plain_sentence > 25 words, guide differences > 10 min reading time, out-of-order exam words, and duplicate item_id mappings', async () => {
    const loaded = await loadContentRelease({
      dir: LOOK_LOCK_DIR,
      requireApprovals: false,
    });

    // 1. plain_sentence > 25 words + out-of-order exam words
    const badWordsLoaded = structuredClone(loaded);
    badWordsLoaded.examWords![0].plain_sentence = Array.from(
      { length: 26 },
      (_, idx) => `word${idx + 1}`
    ).join(' ');
    const swapped = badWordsLoaded.examWords![0];
    badWordsLoaded.examWords![0] = badWordsLoaded.examWords![1];
    badWordsLoaded.examWords![1] = swapped;
    const wordIssues = runGuideDifferencesAndExamWordsQaCheck(badWordsLoaded);
    expect(wordIssues.some((i) => i.code === 'EXAM_WORD_PLAIN_SENTENCE_TOO_LONG')).toBe(true);
    expect(wordIssues.some((i) => i.code === 'EXAM_WORD_OUT_OF_ALPHABETICAL_ORDER')).toBe(true);

    // 2. Total guide differences reading time > 10 min (1200 words at 120 wpm)
    const longDiffLoaded = structuredClone(loaded);
    longDiffLoaded.guideDifferences![0].today_says = Array.from(
      { length: 1205 },
      (_, idx) => `detail${idx}`
    ).join(' ');
    const diffIssues = runGuideDifferencesAndExamWordsQaCheck(longDiffLoaded);
    expect(diffIssues.some((i) => i.code === 'GUIDE_DIFFERENCES_READING_TIME_EXCEEDED')).toBe(true);

    // 3. Duplicate item_id in question_differences (each question belongs to at most 1 difference)
    const dupRes = QuestionDifferencesDocumentSchema.safeParse({
      schema_version: 1,
      question_differences: [
        { item_id: 'item_a', diff_id: 'diff_1' },
        { item_id: 'item_a', diff_id: 'diff_2' },
      ],
    });
    expect(dupRes.success).toBe(false);
  });

  it('deduplicates Lesson guide differences against #156 checked_facts across all 38 real Lessons without dropping uncovered entries', async () => {
    const loaded = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
      requireApprovals: false,
    });

    const uncoveredIds: string[] = [];
    const deduplicatedIds: string[] = [];

    for (const diff of loaded.guideDifferences ?? []) {
      const lesson = loaded.lessons.find((l) => l.lesson.lesson_id === diff.lesson_id)!;
      const rawFacts = CheckedFactSchema.array().safeParse(
        (lesson.lesson as Record<string, unknown>).checked_facts
      );
      const facts: LessonFact[] = rawFacts.success
        ? rawFacts.data.map((f) => ({
            id: f.id,
            wrongBelief: f.wrong_belief,
            fact: f.fact,
            sources: f.sources,
            officialUrl: f.official_url ?? null,
            beatIds: f.steps,
          }))
        : [];
      const diffInput: LessonGuideDifference = {
        diffId: diff.id,
        situation: diff.situation,
        examGuideSays: diff.exam_guide_says,
        todaySays: diff.today_says,
        beatId: diff.beat_id,
        docUrl: diff.doc_url,
        docSlug: diff.doc_slug,
      };
      const kept = deduplicateLessonGuideDifferences([diffInput], facts);
      if (kept.length === 1) {
        uncoveredIds.push(diff.id);
      } else {
        deduplicatedIds.push(diff.id);
      }
    }

    // diff_07 and diff_20 are not covered by their Lesson's 3 checked_facts, so the Tutor receives them!
    expect(uncoveredIds).toEqual([
      'diff_07_personal_mcp_scope',
      'diff_20_subagents_for_context_space',
    ]);
    // The 18 differences already covered by checked_facts (including diff_01, diff_12, diff_13, diff_19) are deduplicated!
    expect(deduplicatedIds).toHaveLength(18);
    expect(deduplicatedIds).toContain('diff_01_stop_reason_values');
    expect(deduplicatedIds).toContain('diff_12_skill_argument_hint');
    expect(deduplicatedIds).toContain('diff_13_skill_allowed_tools');
    expect(deduplicatedIds).toContain('diff_19_prefix_checks_and_cutting_turns');

    // Verify lessonGuideDifferencesBlock formatting & omission when empty
    const block = lessonGuideDifferencesBlock(
      [
        {
          diffId: 'diff_07_personal_mcp_scope',
          situation: 'Choosing where to store a personal MCP server',
          examGuideSays:
            'Put shared servers in .mcp.json and personal ones in user scope in ~/.claude.json.',
          todaySays:
            'Local scope is the default in ~/.claude.json for one project, while user scope applies across all projects.',
          beatId: 'beat_1_project_vs_user_scoping',
          docUrl: 'https://code.claude.com/docs/en/mcp#mcp-installation-scopes',
          docSlug: 'claude-code/mcp',
        },
      ],
      []
    );
    expect(block).toContain("## Exam Guide vs. Today's Docs for This Lesson");
    expect(block).toContain('Exam guide:');
    expect(block).toContain('Today:');
    expect(lessonGuideDifferencesBlock([], [])).toBe('');
  });
});

describe('Spec 5 (#187 & #188) — About the Exam SSR, Visitor Gating, Back Restoration, and Results UI', () => {
  const sampleWords: ExamWordDTO[] = [
    {
      wordId: 'word_agent_loop',
      word: 'Agent loop',
      plainSentence:
        'The repeat cycle where Claude calls a tool, reads the result, and decides what to do next.',
      webDevComparison: 'Like a while loop driven by the model.',
      lessonId: GUEST_LESSON_ID,
      lessonTitle: 'How an agent knows when to stop',
      beatId: 'beat_1_agent_loop_basics',
      stepNumber: 1,
      docUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
      displayOrder: 0,
    },
    {
      wordId: 'word_mcp',
      word: 'MCP',
      plainSentence:
        'A shared protocol that lets Claude connect to outside tools and data servers.',
      webDevComparison: null,
      lessonId: 'topic-2-3-lesson-1',
      lessonTitle: 'Connect an MCP server without leaking a key',
      beatId: 'beat_1_project_vs_user_scoping',
      stepNumber: 1,
      docUrl: 'https://code.claude.com/docs/en/mcp',
      displayOrder: 1,
    },
  ];

  const sampleDiffs: GuideDifferenceDTO[] = [
    {
      diffId: 'diff_01',
      domainId: 'd1',
      examObjective: '1.1',
      situation: 'Checking stop_reason to decide whether an agent loop continues',
      examGuideSays: 'Continue on tool_use and stop on end_turn.',
      todaySays: 'There are nine stop_reason values including max_tokens and pause_turn.',
      lessonId: GUEST_LESSON_ID,
      lessonTitle: 'How an agent knows when to stop',
      beatId: 'beat_2_stop_reason_branching',
      stepNumber: 2,
      docTitle: 'Handling stop reasons',
      docUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
      docSlug: 'platform/handling-stop-reasons',
      checkedDate: '2026-12-29',
      displayOrder: 0,
    },
    {
      diffId: 'diff_02',
      domainId: 'd3',
      examObjective: '3.2',
      situation: 'Using allowed-tools in a skill frontmatter',
      examGuideSays: 'allowed-tools restricts which tools a skill can use.',
      todaySays: 'allowed-tools only pre-approves listed tools; disallowed-tools blocks tools.',
      lessonId: 'topic-3-2-lesson-1',
      lessonTitle: 'Slash command or skill?',
      beatId: 'beat_4_allowed_tools_and_invocation',
      stepNumber: 4,
      docTitle: 'Pre-approve skill tools',
      docUrl: 'https://code.claude.com/docs/en/skills#pre-approve-tools-for-a-skill',
      docSlug: 'claude-code/skills',
      checkedDate: '2027-01-05',
      displayOrder: 1,
    },
  ];

  it('renders Exam words directly above Guide differences, both closed, uses oldest checked_date, omits 0-entry domains, uses plain text without <code>, and restricts visitor links to Lesson 1.1.1', () => {
    const visitorHtml = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: false,
        learnerEmail: null,
        examWords: sampleWords,
        guideDifferences: sampleDiffs,
      })
    );

    const wordsIdx = visitorHtml.indexOf('data-testid="overview-section-words"');
    const diffsIdx = visitorHtml.indexOf('data-testid="overview-section-differences"');
    expect(wordsIdx).toBeGreaterThan(0);
    expect(diffsIdx).toBeGreaterThan(wordsIdx);

    const wordsMatch = visitorHtml.match(
      /<details\b[^>]*data-testid="overview-section-words"[^>]*>([\s\S]*?)<\/details>/
    );
    const diffsMatch = visitorHtml.match(
      /<details\b[^>]*data-testid="overview-section-differences"[^>]*>([\s\S]*?)<\/details>\s*<\/section>/
    );
    expect(wordsMatch).not.toBeNull();
    expect(diffsMatch).not.toBeNull();

    // Neither row is open by default, and neither uses <code> boxes
    expect(wordsMatch![0]).not.toMatch(/^<details\b[^>]*\bopen(?:=|\s|>)/i);
    expect(diffsMatch![0]).not.toMatch(/^<details\b[^>]*\bopen(?:=|\s|>)/i);
    expect(wordsMatch![0]).not.toContain('<code');
    expect(diffsMatch![0]).not.toContain('<code');

    // Oldest checked_date (2026-12-29, NOT 2027-01-05) appears in the intro paragraph
    const diffsText = stripHtml(diffsMatch![0]);
    expect(diffsText).toContain(
      'We compared exam guide v1.2 with the official docs, last checked on December 29, 2026. The exam guide describes what the exam tests, so know its answer. At work, follow the docs.'
    );

    // Domains with 0 entries (d2, d4, d5) are omitted; d1 and d3 are shown
    expect(diffsMatch![0]).toContain('data-testid="guide-diff-domain-d1"');
    expect(diffsMatch![0]).toContain('data-testid="guide-diff-domain-d3"');
    expect(diffsMatch![0]).not.toContain('data-testid="guide-diff-domain-d2"');
    expect(diffsMatch![0]).not.toContain('data-testid="guide-diff-domain-d4"');
    expect(diffsMatch![0]).not.toContain('data-testid="guide-diff-domain-d5"');

    // Visitor link gating: ONLY Lesson 1.1.1 gets a lookup link; other Lessons are plain text (never /sign-in!)
    expect(wordsMatch![0]).toContain(
      `href="/lessons/${GUEST_LESSON_ID}?beat=beat_1_agent_loop_basics&amp;from=lookup"`
    );
    expect(wordsMatch![0]).not.toContain('href="/lessons/topic-2-3-lesson-1');
    expect(wordsMatch![0]).toContain(
      'Explained in Connect an MCP server without leaking a key, Step 1'
    );
    expect(diffsMatch![0]).toContain(
      `href="/lessons/${GUEST_LESSON_ID}?beat=beat_2_stop_reason_branching&amp;from=lookup"`
    );
    expect(diffsMatch![0]).not.toContain('href="/lessons/topic-3-2-lesson-1');
    expect(diffsMatch![0]).toContain('Learn it in Slash command or skill?, Step 4');
    // Official docs links still open in a new tab
    expect(diffsMatch![0]).toContain('target="_blank"');
    expect(diffsMatch![0]).toContain('rel="noopener noreferrer"');
    expect(diffsMatch![0]).toContain(
      'href="https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons"'
    );

    // Signed-in Learners get lookup links for ALL Lessons
    const learnerHtml = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: true,
        learnerEmail: 'learner@example.com',
        examWords: sampleWords,
        guideDifferences: sampleDiffs,
      })
    );
    expect(learnerHtml).toContain(
      'href="/lessons/topic-2-3-lesson-1?beat=beat_1_project_vs_user_scoping&amp;from=lookup"'
    );
    expect(learnerHtml).toContain(
      'href="/lessons/topic-3-2-lesson-1?beat=beat_4_allowed_tools_and_invocation&amp;from=lookup"'
    );
  });

  it('saves and consumes Browser Back restoration state for both Exam words and Guide differences', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };

    saveOverviewLookupState({ section: 'words', scrollY: 420 }, fakeStorage);
    expect(store.has(OVERVIEW_LOOKUP_STORAGE_KEY)).toBe(true);
    expect(consumeOverviewLookupState(fakeStorage)).toEqual({ section: 'words', scrollY: 420 });
    expect(consumeOverviewLookupState(fakeStorage)).toBeNull();

    saveOverviewLookupState(
      {
        section: 'differences',
        diffId: 'diff_01_stop_reason_values',
        scrollY: 980,
      },
      fakeStorage
    );
    expect(consumeOverviewLookupState(fakeStorage)).toEqual({
      section: 'differences',
      diffId: 'diff_01_stop_reason_values',
      scrollY: 980,
    });
    expect(consumeOverviewLookupState(fakeStorage)).toBeNull();
  });

  it('renders Exam guide and Today lines inside Summary box on BOTH TopicTestResultsView and MockExamResultsView for right AND wrong answers, and omits them on unmapped questions', () => {
    const baseResults: AttemptResultsDTO = {
      attemptId: 'att_spec5_results',
      learnerId: 'lrn_1',
      formId: 'tt-1-1-end',
      formKind: 'topic_test',
      topicId: 'topic-1-1',
      topicTitle: 'How agent loops work',
      title: 'Topic test: How agent loops work',
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      startedAt: '2026-12-29T00:00:00.000Z',
      submittedAt: '2026-12-29T00:05:00.000Z',
      gradedAt: '2026-12-29T00:05:00.000Z',
      totalItems: 3,
      answeredCount: 3,
      correctCount: 2,
      missedCount: 1,
      unansweredCount: 0,
      flaggedCount: 0,
      accuracyPct: 66.7,
      elapsedSeconds: 300,
      defaultFilter: 'all',
      deterministicCostLabel: 'Instant score',
      returnUrl: '/topics/topic-1-1/tests/tt-1-1-end',
      topicUrl: '/topics/topic-1-1',
      debriefUrl: '/attempts/att_spec5_results/debrief',
      topicBreakdown: [],
      taskStatementBreakdown: [],
      masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
      items: [
        {
          itemPosition: 0,
          itemId: 'item_right_diff',
          itemRevisionId: 'rev_1',
          slotId: 'slot_1',
          domainId: 'd1',
          topicId: 'topic-1-1',
          primaryTaskStatementId: '1.1',
          selectedOptionId: 'opt_a',
          selectedDisplayLetter: 'A',
          correctOptionId: 'opt_a',
          correctDisplayLetter: 'A',
          isCorrect: true,
          isUnanswered: false,
          flagged: false,
          stemMarkdown: 'Question 1 stem',
          options: [
            {
              displayLetter: 'A',
              optionId: 'opt_a',
              textMarkdown: 'Option A',
              rationale: 'Correct rationale.',
              isCorrect: true,
              isSelected: true,
            },
          ],
          explanationSummary: 'Base summary for Q1.',
          sourceRefs: [],
          guideDifference: {
            examGuideSays: 'Continue on tool_use and stop on end_turn.',
            todaySays: 'There are nine stop_reason values today.',
          },
        },
        {
          itemPosition: 1,
          itemId: 'item_wrong_diff',
          itemRevisionId: 'rev_2',
          slotId: 'slot_2',
          domainId: 'd2',
          topicId: 'topic-1-1',
          primaryTaskStatementId: '2.3',
          selectedOptionId: 'opt_b',
          selectedDisplayLetter: 'B',
          correctOptionId: 'opt_a',
          correctDisplayLetter: 'A',
          isCorrect: false,
          isUnanswered: false,
          flagged: false,
          stemMarkdown: 'Question 2 stem',
          options: [
            {
              displayLetter: 'A',
              optionId: 'opt_a',
              textMarkdown: 'Option A',
              rationale: 'Correct rationale.',
              isCorrect: true,
              isSelected: false,
            },
            {
              displayLetter: 'B',
              optionId: 'opt_b',
              textMarkdown: 'Option B',
              rationale: 'Wrong rationale.',
              isCorrect: false,
              isSelected: true,
            },
          ],
          explanationSummary: 'Base summary for Q2.',
          sourceRefs: [],
          guideDifference: {
            examGuideSays: 'tool_choice any guarantees a tool call.',
            todaySays: 'Newer models return 400; use auto instead.',
          },
        },
        {
          itemPosition: 2,
          itemId: 'item_no_diff',
          itemRevisionId: 'rev_3',
          slotId: 'slot_3',
          domainId: 'd1',
          topicId: 'topic-1-1',
          primaryTaskStatementId: '1.1',
          selectedOptionId: 'opt_a',
          selectedDisplayLetter: 'A',
          correctOptionId: 'opt_a',
          correctDisplayLetter: 'A',
          isCorrect: true,
          isUnanswered: false,
          flagged: false,
          stemMarkdown: 'Question 3 stem',
          options: [
            {
              displayLetter: 'A',
              optionId: 'opt_a',
              textMarkdown: 'Option A',
              rationale: 'Correct rationale.',
              isCorrect: true,
              isSelected: true,
            },
          ],
          explanationSummary: 'Base summary for Q3.',
          sourceRefs: [],
        },
      ],
    };

    const topicHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: baseResults,
        learnerEmail: 'learner@example.com',
      })
    );
    expect(topicHtml).toContain('data-testid="results-item-guide-diff-0"');
    expect(topicHtml).toContain('data-testid="results-item-guide-diff-1"');
    expect(topicHtml).not.toContain('data-testid="results-item-guide-diff-2"');
    expect(stripHtml(topicHtml)).toContain('Exam guide: Continue on tool_use and stop on end_turn.');
    expect(stripHtml(topicHtml)).toContain('Today: There are nine stop_reason values today.');
    expect(stripHtml(topicHtml)).toContain('Exam guide: tool_choice any guarantees a tool call.');
    expect(stripHtml(topicHtml)).toContain('Today: Newer models return 400; use auto instead.');

    const mockMeta: MockResultMetadataDTO = {
      attemptId: 'att_spec5_results',
      stableFormId: 'mock-exam-2',
      attemptKind: 'first_attempt',
      isFirstAttempt: true,
      isPractice: false,
      autoSubmittedOnExpiry: false,
      domainBreakdown: [],
      scenarioBreakdown: [
        {
          scenarioId: 'sc_1',
          title: 'Scenario 1',
          archetype: 'customer_support_resolution',
          displayOrder: 1,
          correct: 2,
          total: 3,
          accuracyPct: 66.7,
        },
      ],
      scenarios: [
        {
          scenarioId: 'sc_1',
          archetype: 'customer_support_resolution',
          title: 'Scenario 1',
          bodyMarkdown: 'Scenario context.',
          artifacts: [],
          displayOrder: 1,
        },
      ],
      itemScenarioByPosition: { 0: 'sc_1', 1: 'sc_1', 2: 'sc_1' },
      reviewSuggestionsRaised: [],
      reviewSuggestionsCleared: [],
      recordedAt: '2026-12-29T00:05:00.000Z',
    };
    const mockHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: { ...baseResults, formKind: 'mock_exam', formId: 'mock-exam-2', mockMeta },
        mockMeta,
        learnerEmail: 'learner@example.com',
      })
    );
    expect(mockHtml).toContain('data-testid="results-item-guide-diff-0"');
    expect(mockHtml).toContain('data-testid="results-item-guide-diff-1"');
    expect(mockHtml).not.toContain('data-testid="results-item-guide-diff-2"');
    expect(stripHtml(mockHtml)).toContain('Exam guide: Continue on tool_use and stop on end_turn.');
    expect(stripHtml(mockHtml)).toContain('Today: Newer models return 400; use auto instead.');
  });
});

describe('Spec 5 (#187 & #188) — Real Postgres End-to-End Verification', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let closeTestPool: () => Promise<void>;
  const savedEnv = ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'APP_ORIGIN'].map(
    (name) => [name, process.env[name]] as const
  );

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('spec5_187_188');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    const mig = await runMigrations({ connectionString: db.connectionString });
    expect(mig.applied).toContain('0032_guide_diffs_and_exam_words.sql');

    ({ pool, close: closeTestPool } = createDrainingTestPool(db.connectionString));

    await publishRelease({
      dir: LOOK_LOCK_DIR,
      releaseId: 'rel-spec5-looklock',
      namespace: 'cca-f-spec5-looklock',
      actor: 'spec5-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-spec5-looklock',
      namespace: 'cca-f-spec5-looklock',
      actor: 'spec5-test',
      reason: 'Activate look-lock release with guide_differences, exam_words, and item_guide_differences',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
    clearImmutableReleaseCachesForTests(pool);
  });

  afterAll(async () => {
    await closeDbPools();
    await closeTestPool();
    for (const [name, value] of savedEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db.drop();
  });

  it('publishes guide_differences, exam_words, and server-only item_guide_differences with manifest hash parity and zero public leakage', async () => {
    const gateClient = await pool.connect();
    let persisted: Awaited<ReturnType<typeof loadPersistedReleaseForGates>>;
    const [diffs, words, lessonDiffs, outline, lesson, form] = await Promise.all([
      getGuideDifferences(pool, 'rel-spec5-looklock'),
      getExamWords(pool, 'rel-spec5-looklock'),
      getGuideDifferencesForLesson(pool, 'topic-1-1-lesson-1', 'rel-spec5-looklock'),
      getCourseOutline(pool, 'rel-spec5-looklock'),
      getPublicLesson(pool, 'topic-1-1-lesson-1', 'rel-spec5-looklock'),
      getPublicAssessmentForm(pool, 'mock-exam-2', 'rel-spec5-looklock'),
    ]);
    try {
      persisted = await loadPersistedReleaseForGates(gateClient, 'rel-spec5-looklock');
    } finally {
      gateClient.release();
    }

    expect(diffs).toHaveLength(3);
    expect(words).toHaveLength(6);
    expect(lessonDiffs).toHaveLength(1);
    expect(lessonDiffs[0].diffId).toBe('diff_ll_01_stop_reason_values');

    // Reconstructed persisted release manifest hash matches published manifest_sha256 cleanly!
    expect(persisted.manifestHashMismatch).toBeNull();
    expect(persisted.loaded.guideDifferences).toHaveLength(3);
    expect(persisted.loaded.examWords).toHaveLength(6);
    expect(persisted.loaded.questionDifferences).toEqual({
      item_ll_m2s1_01_v1: 'diff_ll_01_stop_reason_values',
    });

    // Server-only item_guide_differences NEVER appears in ANY public projection!
    const publicPayloads = [
      JSON.stringify(diffs),
      JSON.stringify(words),
      JSON.stringify(outline),
      JSON.stringify(lesson),
      JSON.stringify(form),
    ];
    for (const payload of publicPayloads) {
      expect(payload).not.toContain('item_guide_differences');
      expect(payload).not.toContain('question_differences');
    }
    expect(JSON.stringify(diffs)).not.toContain('item_ll_m2s1_01_v1');
  });

  it('keeps Lesson status, saved step, last_worked_at, and Course page top block completely unchanged after from=lookup on not_started, in_progress, and completed Lessons, then resumes persistence upon interaction', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_spec5_lookup_learner',
      'lookup@example.com'
    );
    const authHeaders = {
      Origin: APP_ORIGIN,
      Cookie: `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({ workosUserId: 'wos_spec5_lookup_learner' })}`,
    };

    const lessonId = 'topic-1-1-lesson-1';
    const lesson = (await getPublicLesson(pool, lessonId, 'rel-spec5-looklock'))!;
    const beats = (lesson.blueprint.teaching_beats as Array<{ beat_id: string }>) ?? [];
    expect(beats.length).toBeGreaterThanOrEqual(2);
    const beat1Id = beats[0].beat_id;
    const beat2Id = beats[1].beat_id;

    // 1. NEVER OPENED (not_started)
    const homeBeforeNotStarted = await getCourseHomeForLearner(pool, learner.id);
    const lookupNotStartedRes = await sessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?lessonId=${lessonId}&beat=${encodeURIComponent(beat2Id)}&from=lookup`,
        { headers: authHeaders }
      )
    );
    expect(lookupNotStartedRes.status).toBe(200);
    const lookupNotStartedBody = (await lookupNotStartedRes.json()) as {
      sessionId: string;
      progress: { status: string; currentBeatIndex: number };
    };
    expect(lookupNotStartedBody.progress.status).toBe('not_started');
    expect(lookupNotStartedBody.progress.currentBeatIndex).toBe(0);

    const lpAfterNotStarted = await pool.query<{
      status: string;
      current_beat_index: number;
      last_worked_at: Date | null;
    }>(
      `SELECT status, current_beat_index, last_worked_at FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
      [learner.id, lessonId]
    );
    if (lpAfterNotStarted.rows.length > 0) {
      expect(lpAfterNotStarted.rows[0].status).toBe('not_started');
      expect(lpAfterNotStarted.rows[0].current_beat_index).toBe(0);
      expect(lpAfterNotStarted.rows[0].last_worked_at).toBeNull();
    }
    const tsAfterNotStarted = (
      await pool.query<{ updated_at: Date }>(
        `SELECT updated_at FROM tutor_sessions WHERE id = $1`,
        [lookupNotStartedBody.sessionId]
      )
    ).rows[0];
    expect(tsAfterNotStarted.updated_at.getTime()).toBe(0);
    const msgsAfterNotStarted = (
      await pool.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM messages WHERE session_id = $1`,
        [lookupNotStartedBody.sessionId]
      )
    ).rows[0];
    expect(Number(msgsAfterNotStarted.cnt)).toBe(0);

    const homeAfterNotStarted = await getCourseHomeForLearner(pool, learner.id);
    expect(homeAfterNotStarted.primaryAction).toEqual(homeBeforeNotStarted.primaryAction);

    // 2. Learner interacts (clicks Step navigation) -> transitions cleanly to in_progress and bumps updated_at!
    const navRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: lookupNotStartedBody.sessionId,
          action: 'go_to_beat',
          beatIndex: 0,
        }),
      })
    );
    expect(navRes.status).toBe(200);
    const tsAfterSameBeatNav = (
      await pool.query<{ updated_at: Date }>(
        `SELECT updated_at FROM tutor_sessions WHERE id = $1`,
        [lookupNotStartedBody.sessionId]
      )
    ).rows[0];
    expect(tsAfterSameBeatNav.updated_at.getTime()).toBeGreaterThan(0);

    // Re-visiting the exact same beat via go_to_beat (e.g. clicking #190 Priority 6 Review Step
    // when already parked on that beat after a <80% Topic Test retake) bumps updated_at cleanly.
    await pool.query(
      `UPDATE tutor_sessions SET updated_at = NOW() - INTERVAL '1 hour' WHERE id = $1`,
      [lookupNotStartedBody.sessionId]
    );
    const olderUpdatedAt = (
      await pool.query<{ updated_at: Date }>(
        `SELECT updated_at FROM tutor_sessions WHERE id = $1`,
        [lookupNotStartedBody.sessionId]
      )
    ).rows[0].updated_at.getTime();
    const sameBeatRetryRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: lookupNotStartedBody.sessionId,
          action: 'go_to_beat',
          beatIndex: 0,
        }),
      })
    );
    expect(sameBeatRetryRes.status).toBe(200);
    const bumpedUpdatedAt = (
      await pool.query<{ updated_at: Date }>(
        `SELECT updated_at FROM tutor_sessions WHERE id = $1`,
        [lookupNotStartedBody.sessionId]
      )
    ).rows[0].updated_at.getTime();
    expect(bumpedUpdatedAt).toBeGreaterThan(olderUpdatedAt);
    const lpInProgressBefore = (
      await pool.query<{
        status: string;
        current_beat_index: number;
        last_worked_at: Date | null;
      }>(
        `SELECT status, current_beat_index, last_worked_at FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [learner.id, lessonId]
      )
    ).rows[0];
    expect(lpInProgressBefore.status).toBe('in_progress');
    expect(lpInProgressBefore.current_beat_index).toBe(0);
    expect(lpInProgressBefore.last_worked_at).not.toBeNull();
    const homeBeforeInProgressLookup = await getCourseHomeForLearner(pool, learner.id);

    // Lookup Step 2 while Lesson is IN PROGRESS on Step 1
    const lookupInProgress = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId,
      fromLookup: true,
      ensureBeatId: beat2Id,
    });
    expect(lookupInProgress.ok).toBe(true);
    if (!lookupInProgress.ok) return;
    expect(lookupInProgress.context.progress.status).toBe('in_progress');
    expect(lookupInProgress.context.progress.currentBeatIndex).toBe(0);

    const lpInProgressAfter = (
      await pool.query<{
        status: string;
        current_beat_index: number;
        last_worked_at: Date | null;
      }>(
        `SELECT status, current_beat_index, last_worked_at FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [learner.id, lessonId]
      )
    ).rows[0];
    expect(lpInProgressAfter.status).toBe('in_progress');
    expect(lpInProgressAfter.current_beat_index).toBe(0);
    expect(lpInProgressAfter.last_worked_at?.toISOString()).toBe(
      lpInProgressBefore.last_worked_at?.toISOString()
    );
    const homeAfterInProgressLookup = await getCourseHomeForLearner(pool, learner.id);
    expect(homeAfterInProgressLookup.primaryAction).toEqual(
      homeBeforeInProgressLookup.primaryAction
    );

    // 3. FINISHED (completed) Lesson lookup
    const completedStamp = new Date('2026-12-20T12:00:00.000Z');
    await pool.query(
      `UPDATE lesson_progress
          SET status = 'completed',
              current_beat_index = 0,
              completed_at = $3,
              last_worked_at = $3
        WHERE learner_id = $1 AND lesson_id = $2`,
      [learner.id, lessonId, completedStamp]
    );
    const homeBeforeCompletedLookup = await getCourseHomeForLearner(pool, learner.id);

    const lookupCompleted = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId,
      fromLookup: true,
      ensureBeatId: beat2Id,
    });
    expect(lookupCompleted.ok).toBe(true);
    if (!lookupCompleted.ok) return;
    expect(lookupCompleted.context.progress.status).toBe('completed');
    expect(lookupCompleted.context.progress.currentBeatIndex).toBe(0);

    const lpCompletedAfter = (
      await pool.query<{
        status: string;
        current_beat_index: number;
        last_worked_at: Date | null;
      }>(
        `SELECT status, current_beat_index, last_worked_at FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [learner.id, lessonId]
      )
    ).rows[0];
    expect(lpCompletedAfter.status).toBe('completed');
    expect(lpCompletedAfter.current_beat_index).toBe(0);
    expect(lpCompletedAfter.last_worked_at?.toISOString()).toBe(completedStamp.toISOString());
    const homeAfterCompletedLookup = await getCourseHomeForLearner(pool, learner.id);
    expect(homeAfterCompletedLookup.primaryAction).toEqual(
      homeBeforeCompletedLookup.primaryAction
    );

    // 4. Tutor turn after lookup on a never-opened Lesson injects guide_differences AND promotes status to in_progress
    const tutorLearner = await upsertLearnerByWorkOsUserId(
      'wos_spec5_tutor_diff',
      'tutordiff@example.com'
    );
    const tutorHeaders = {
      Origin: APP_ORIGIN,
      Cookie: `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({ workosUserId: 'wos_spec5_tutor_diff' })}`,
    };
    const tutorOpenRes = await sessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?lessonId=${lessonId}&beat=${encodeURIComponent(beat1Id)}&from=lookup`,
        { headers: tutorHeaders }
      )
    );
    expect(tutorOpenRes.status).toBe(200);
    const { sessionId: tutorSessionId } = (await tutorOpenRes.json()) as { sessionId: string };

    let capturedSystemPrompt = '';
    setPineconeAdapter(createInMemoryPineconeAdapter([]));
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ role: string; content: string }>;
        };
        capturedSystemPrompt = body.messages.find((m) => m.role === 'system')?.content ?? '';
        return textReply('The exam guide says two stop reasons; today there are nine.');
      },
    });

    const tutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: { ...tutorHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: tutorSessionId,
          logicalTurnId: 'lt_spec5_diff_check',
          messages: [
            {
              id: 'msg_1',
              role: 'user',
              parts: [{ type: 'text', text: 'What stop_reason values exist?' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    const streamText = await tutorRes.text();
    expect(streamText).toContain('"status":"completed"');

    // Tutor prompt received the Lesson's guide_differences entry (both Exam guide & Today)!
    expect(capturedSystemPrompt).toContain("## Exam Guide vs. Today's Docs for This Lesson");
    expect(capturedSystemPrompt).toContain('Exam guide:');
    expect(capturedSystemPrompt).toContain('Today:');
    expect(capturedSystemPrompt).toContain('pause_turn');

    // Sending a Tutor message promoted the never-opened Lesson from not_started to in_progress!
    const lpTutorAfter = (
      await pool.query<{ status: string; last_worked_at: Date | null }>(
        `SELECT status, last_worked_at FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [tutorLearner.id, lessonId]
      )
    ).rows[0];
    expect(lpTutorAfter.status).toBe('in_progress');
    expect(lpTutorAfter.last_worked_at).not.toBeNull();
  });

  it('attaches guideDifference to mapped Mock Exam Results items (both right and wrong answers, plus older-release fallback) and never on unmapped items', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_spec5_results_learner',
      'results@example.com'
    );

    const keyRes = await pool.query<{ item_id: string; correct_option_id: string }>(
      `SELECT item_id, correct_option_id
         FROM item_keys
        WHERE content_release_id = 'rel-spec5-looklock'
          AND item_id IN ('item_ll_m2s1_01_v1', 'item_ll_m2s1_02_v1')`
    );
    const correctByItem = new Map(keyRes.rows.map((r) => [r.item_id, r.correct_option_id]));
    expect(correctByItem.get('item_ll_m2s1_01_v1')).toBeTruthy();

    // 1. Attempt where mapped item is answered RIGHT
    const startedRight = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'mock-exam-2',
    });
    expect(startedRight.ok).toBe(true);
    if (!startedRight.ok) return;
    const attemptRightId = startedRight.attemptId;

    const posRes = await pool.query<{ item_position: number }>(
      `SELECT item_position
         FROM attempt_items
        WHERE attempt_id = $1
          AND item_id = 'item_ll_m2s1_01_v1'
        LIMIT 1`,
      [attemptRightId]
    );
    expect(posRes.rows).toHaveLength(1);
    const saveRes = await saveAttemptResponse({
      learnerId: learner.id,
      attemptId: attemptRightId,
      itemPosition: Number(posRes.rows[0].item_position),
      selectedOptionId: correctByItem.get('item_ll_m2s1_01_v1')!,
      sequenceRev: 1,
    });
    expect(saveRes.ok).toBe(true);
    const subRight = await submitAttempt({
      learnerId: learner.id,
      attemptId: attemptRightId,
    });
    expect(subRight.ok).toBe(true);

    const resRight = await getAttemptResultsForLearner(learner.id, attemptRightId);
    expect(resRight.ok).toBe(true);
    if (!resRight.ok) return;
    const mappedRightItem = resRight.results.items.find((i) => i.itemId === 'item_ll_m2s1_01_v1')!;
    const unmappedItem = resRight.results.items.find((i) => i.itemId !== 'item_ll_m2s1_01_v1')!;
    expect(mappedRightItem).toBeDefined();
    expect(unmappedItem).toBeDefined();
    expect(mappedRightItem.isCorrect).toBe(true);
    expect(mappedRightItem.guideDifference).toEqual({
      examGuideSays: 'Continue on tool_use and stop on end_turn.',
      todaySays:
        "Today's docs list nine stop_reason values including max_tokens, pause_turn, and refusal, so a loop needs paths for the others.",
    });
    expect(unmappedItem.guideDifference).toBeUndefined();

    // Verify MockExamResultsView renders the Summary lines for this real Postgres attempt
    const mockMeta = (await getMockResultMetadataForAttempt(
      pool,
      learner.id,
      attemptRightId,
      resRight.results.pinnedContentReleaseId,
      resRight.results.formId
    ))!;
    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: { ...resRight.results, defaultFilter: 'all', mockMeta },
        mockMeta,
        learnerEmail: 'results@example.com',
      })
    );
    expect(html).toContain(`data-testid="results-item-guide-diff-${mappedRightItem.itemPosition}"`);
    expect(html).not.toContain(`data-testid="results-item-guide-diff-${unmappedItem.itemPosition}"`);

    // 2. Attempt where mapped item is answered WRONG ALSO gets guideDifference
    const startedWrong = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'mock-exam-2',
    });
    expect(startedWrong.ok).toBe(true);
    if (!startedWrong.ok) return;
    const attemptWrongId = startedWrong.attemptId;
    const subWrong = await submitAttempt({
      learnerId: learner.id,
      attemptId: attemptWrongId,
    });
    expect(subWrong.ok).toBe(true);
    const resWrong = await getAttemptResultsForLearner(learner.id, attemptWrongId);
    expect(resWrong.ok).toBe(true);
    if (!resWrong.ok) return;
    const mappedWrongItem = resWrong.results.items.find((i) => i.itemId === 'item_ll_m2s1_01_v1')!;
    expect(mappedWrongItem.isCorrect).toBe(false);
    expect(mappedWrongItem.guideDifference).toEqual(mappedRightItem.guideDifference);

    // 3. Older-release fallback: an attempt pinned to a release predating #187 falls back to active release
    await pool.query(
      `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ('rel-legacy-pre-187', '0000000000000000000000000000000000000000000000000000000000000000', 'legacy', 'published', '{}'::jsonb, 'test')`
    );
    await pool.query(
      `UPDATE attempts SET pinned_content_release_id = 'rel-legacy-pre-187' WHERE id = $1`,
      [attemptWrongId]
    );
    const resFallback = await getAttemptResultsForLearner(learner.id, attemptWrongId);
    expect(resFallback.ok).toBe(true);
    if (!resFallback.ok) return;
    const fallbackItem = resFallback.results.items.find((i) => i.itemId === 'item_ll_m2s1_01_v1')!;
    expect(fallbackItem.guideDifference).toEqual(mappedRightItem.guideDifference);
  });

  it('flags impacted guide differences in runDriftMonitor and formatDriftErrataIssue when a watched docs page changes (including the 3 newly watched URLs)', async () => {
    const manifestSlugs = new Set(CURATED_CORPUS_MANIFEST.map((e) => e.docSlug));
    expect(manifestSlugs.has('platform/tool-search-tool')).toBe(true);
    expect(manifestSlugs.has('platform/structured-outputs-troubleshooting')).toBe(true);
    expect(manifestSlugs.has('platform/preserved-thinking-prefix-checks')).toBe(true);

    const toolSearchUrl =
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool.md';
    const platformLlmsUrl = 'https://platform.claude.com/docs/llms.txt';
    const llmsBody = `- ${toolSearchUrl}`;
    const originalBody = '# Tool Search Tool v1';

    const baselines: DriftBaselineConfig = {
      schemaVersion: 1,
      baselineVersion: 'spec5-drift-test',
      capturedAt: '2026-12-29T00:00:00Z',
      llmsTxtManifests: [
        {
          portal: 'platform_docs',
          url: platformLlmsUrl,
          sha256: sha256(llmsBody),
          trackedUrls: [toolSearchUrl],
        },
      ],
      officialUrls: [
        {
          docSlug: 'platform/tool-search-tool',
          sourceUrl: toolSearchUrl,
          canonicalUrl:
            'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool',
          sourcePortal: 'platform_docs',
          sha256: sha256(originalBody),
        },
      ],
      examGuidePdf: {
        docSlug: 'exam-guide/ccar-f-v1.2',
        url: EXAM_GUIDE_V1_2_PDF_URL,
        etag: '"etag-1"',
        lastModified: 'Thu, 10 Dec 2026 23:07:30 GMT',
        contentLength: 382498,
        sha256: sha256('pdf'),
      },
    };

    const fetcher: DriftHttpFetcher = {
      async fetchText(url) {
        if (url === platformLlmsUrl) return { status: 200, body: llmsBody };
        if (url === toolSearchUrl) return { status: 200, body: '# Tool Search Tool v2 CHANGED' };
        return { status: 404, body: '' };
      },
      async checkPdf() {
        return {
          status: 200,
          etag: '"etag-1"',
          lastModified: 'Thu, 10 Dec 2026 23:07:30 GMT',
          contentLength: 382498,
          sha256: sha256('pdf'),
        };
      },
    };

    const report = await runDriftMonitor({
      baselines,
      fetcher,
      guideDifferencesPath: path.join(PUBLIC_CONTENT_DIR, 'guide-differences.yaml'),
    });

    expect(report.hasDrift).toBe(true);
    expect(report.driftedDocSlugs).toContain('platform/tool-search-tool');
    expect(report.impacted.guideDifferences.map((d) => d.diffId)).toEqual([
      'diff_06_tool_count_budget',
    ]);

    const issue = formatDriftErrataIssue(report, false);
    const publicIssue = formatDriftErrataIssue(report, true);
    for (const payload of [issue, publicIssue]) {
      expect(payload.body).toContain("## 5. Impacted Exam Guide vs. Today's Docs Differences");
      expect(payload.body).toContain('diff_06_tool_count_budget');
      expect(payload.body).toContain('topic-2-1-lesson-2');
      expect(payload.body).toContain('Step 1');
    }
  });
});

describe('Spec 5 (#187) — buildLessonImmutableSystemPrompt integration', () => {
  it('injects deduplicated guide differences immediately after checked_facts', async () => {
    const loaded = await loadContentRelease({
      dir: LOOK_LOCK_DIR,
      requireApprovals: false,
    });
    const rawLesson = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1')!;
    const prompt = buildLessonImmutableSystemPrompt({
      lesson: {
        contentReleaseId: 'rel-test',
        lessonId: rawLesson.lesson.lesson_id,
        topicId: rawLesson.lesson.topic_id,
        title: rawLesson.lesson.title,
        learnerTitle: rawLesson.lesson.learner_title ?? null,
        slug: rawLesson.lesson.slug,
        displayOrder: rawLesson.lesson.display_order,
        isLab: rawLesson.lesson.is_lab,
        contentSha256: rawLesson.contentSha256,
        blueprint: rawLesson.lesson as unknown as Record<string, unknown>,
        widgetAssets: [],
        sourceRefs: [],
      },
      beats: [],
      preloadedCitations: [],
      outOfScopeRules: [],
      facts: [],
      guideDifferences: [
        {
          diffId: 'diff_ll_01_stop_reason_values',
          situation: 'Checking stop_reason in an agent loop',
          examGuideSays: 'Loop on tool_use and stop on end_turn.',
          todaySays: 'Check all nine stop_reason values.',
          beatId: 'beat_1',
          docUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
          docSlug: 'platform/handling-stop-reasons',
        },
      ],
    });
    expect(prompt).toContain("## Exam Guide vs. Today's Docs for This Lesson");
    expect(prompt).toContain('Exam guide: Loop on tool_use and stop on end_turn.');
    expect(prompt).toContain('Today: Check all nine stop_reason values.');
  });
});

describe('Ticket #211 — Per-Exam Guide Differences, Real Guide Versions, and Contract examWordPatterns', () => {
  it('renders real examGuideVersion in lessonGuideDifferencesBlock & buildLessonImmutableSystemPrompt and omits empty/deduplicated blocks', async () => {
    const sampleDiff: LessonGuideDifference = {
      diffId: 'diff_211_ver',
      situation: 'Checking stop_reason values in a loop',
      examGuideSays: 'Loop on tool_use and stop on end_turn.',
      todaySays: 'Handle all current stop_reason values.',
      beatId: 'beat_1',
      docUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
      docSlug: 'platform/handling-stop-reasons',
    };

    // Default preserves ccar-f v1.2 wording verbatim
    const defaultBlock = lessonGuideDifferencesBlock([sampleDiff], []);
    expect(defaultBlock).toContain('exam guide v1.2');

    // Non-ccar-f guide version renders the real version (never hardcoded v1.2)
    const v11Block = lessonGuideDifferencesBlock([sampleDiff], [], '1.1');
    expect(v11Block).toContain('exam guide v1.1');
    expect(v11Block).not.toContain('exam guide v1.2');

    // Empty or fully deduplicated against checked_facts omits the entire block
    expect(lessonGuideDifferencesBlock([], [], '1.1')).toBe('');
    const coveringFact: LessonFact = {
      id: 'fact_covers_diff',
      wrongBelief: 'Only two stop_reason values exist.',
      fact: 'The exam guide lists two stop_reason values, while today docs list nine.',
      sources: ['platform/handling-stop-reasons#stop-reasons'],
      officialUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
      beatIds: ['beat_1'],
    };
    expect(lessonGuideDifferencesBlock([sampleDiff], [coveringFact], '1.1')).toBe('');

    const loaded = await loadContentRelease({ dir: LOOK_LOCK_DIR, requireApprovals: false });
    const rawLesson = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1')!;
    const lessonBase = {
      contentReleaseId: 'rel-test-211',
      lessonId: rawLesson.lesson.lesson_id,
      topicId: rawLesson.lesson.topic_id,
      title: rawLesson.lesson.title,
      learnerTitle: rawLesson.lesson.learner_title ?? null,
      slug: rawLesson.lesson.slug,
      displayOrder: rawLesson.lesson.display_order,
      isLab: rawLesson.lesson.is_lab,
      contentSha256: rawLesson.contentSha256,
      blueprint: rawLesson.lesson as unknown as Record<string, unknown>,
      widgetAssets: [],
      sourceRefs: [],
    };
    const promptV10 = buildLessonImmutableSystemPrompt({
      lesson: lessonBase,
      beats: [],
      preloadedCitations: [],
      outOfScopeRules: [],
      facts: [],
      guideDifferences: [sampleDiff],
      examGuideVersion: '1.0',
    });
    expect(promptV10).toContain('exam guide v1.0');
    expect(promptV10).not.toContain('exam guide v1.2');

    const promptEmpty = buildLessonImmutableSystemPrompt({
      lesson: lessonBase,
      beats: [],
      preloadedCitations: [],
      outOfScopeRules: [],
      facts: [],
      guideDifferences: [],
      examGuideVersion: '1.0',
    });
    expect(promptEmpty).not.toContain("## Exam Guide vs. Today's Docs for This Lesson");
  });

  it('validates per-exam guide differences & exam words: prefixed domainIds, unknown area refusal, 1,200-word cap, and Part 2 Reference-link rules', async () => {
    const loaded = await loadContentRelease({ dir: LOOK_LOCK_DIR, requireApprovals: false });
    const demoContract = getExamContract('demo-f', '1.0');

    // 1. ccar-f rejects all 5 leaking URLs, approved outside pages, and other exams' guides in doc_url
    for (const badCcarfUrl of [
      ...CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS,
      'https://genai.owasp.org/llm-top-10/',
      'https://sre.google/sre-book/service-level-objectives/',
      'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
      `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=4`,
      `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=4`,
    ]) {
      const badDiffLoaded = structuredClone(loaded);
      badDiffLoaded.guideDifferences![0].doc_url = badCcarfUrl;
      const diffIssues = runGuideDifferencesAndExamWordsQaCheck(badDiffLoaded);
      expect(
        diffIssues.some((i) => i.code === 'GUIDE_DIFFERENCE_UNOFFICIAL_URL'),
        `ccar-f guide_differences must reject ${badCcarfUrl}`
      ).toBe(true);

      const badWordLoaded = structuredClone(loaded);
      badWordLoaded.examWords![0].doc_url = badCcarfUrl;
      const wordIssues = runGuideDifferencesAndExamWordsQaCheck(badWordLoaded);
      expect(
        wordIssues.some((i) => i.code === 'EXAM_WORD_UNOFFICIAL_URL'),
        `ccar-f exam_words must reject ${badCcarfUrl}`
      ).toBe(true);
    }

    // 2. Non-ccar-f (demo-f) with prefixed domainId ('demof-d1') & objective ('demof-ts-1')
    const demoLoaded = structuredClone(loaded);
    demoLoaded.syllabus.exam_code = 'DEMO-F';
    demoLoaded.syllabus.exam_guide_version = '1.0';
    demoLoaded.syllabus.exam_domains = [
      {
        domain_id: 'demof-d1',
        title: 'Demo Foundations Core Requests',
        weight_percent: 100,
        display_order: 1,
      },
    ];
    demoLoaded.syllabus.task_statements = [
      {
        task_statement_id: 'demof-ts-1',
        domain_id: 'demof-d1',
        title: 'Construct valid Messages API requests',
        learner_label: 'Building well-formed Messages API requests',
        description: 'Build valid requests.',
        exam_guide_version: '1.0',
        is_v1_2_addition: false,
        display_order: 1,
      },
    ];
    demoLoaded.guideDifferences = [
      {
        ...demoLoaded.guideDifferences![0],
        id: 'diff_demof_01',
        domain_id: 'demof-d1',
        exam_objective: 'demof-ts-1',
        doc_url: 'https://sre.google/sre-book/service-level-objectives/',
      },
    ];
    demoLoaded.examWords = [
      {
        ...demoLoaded.examWords![0],
        id: 'word_demof_slo',
        word: 'SLO',
        doc_url: 'https://genai.owasp.org/llm-top-10/',
      },
    ];
    demoLoaded.questionDifferences = {};

    // Approved outside pages (OWASP, Google SRE) PASS Reference-link rule on demo-f!
    expect(
      runGuideDifferencesAndExamWordsQaCheck(demoLoaded, { contract: demoContract }).filter(
        (i) => i.severity === 'blocker'
      )
    ).toEqual([]);

    // Unknown area -> GUIDE_DIFFERENCE_UNKNOWN_DOMAIN
    const unknownDomain = structuredClone(demoLoaded);
    unknownDomain.guideDifferences![0].domain_id = 'demof-d99';
    expect(
      runGuideDifferencesAndExamWordsQaCheck(unknownDomain, { contract: demoContract }).some(
        (i) => i.code === 'GUIDE_DIFFERENCE_UNKNOWN_DOMAIN'
      )
    ).toBe(true);

    // Cross-exam ccar-f guide URL on demo-f -> GUIDE_DIFFERENCE_UNOFFICIAL_URL
    const crossExamGuide = structuredClone(demoLoaded);
    crossExamGuide.guideDifferences![0].doc_url = `${CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL}#page=5`;
    expect(
      runGuideDifferencesAndExamWordsQaCheck(crossExamGuide, { contract: demoContract }).some(
        (i) => i.code === 'GUIDE_DIFFERENCE_UNOFFICIAL_URL'
      )
    ).toBe(true);

    // 1,200-word cap enforced on demo-f too
    const overBudget = structuredClone(demoLoaded);
    overBudget.guideDifferences![0].today_says = Array.from(
      { length: 1205 },
      (_, idx) => `w${idx}`
    ).join(' ');
    expect(
      runGuideDifferencesAndExamWordsQaCheck(overBudget, { contract: demoContract }).some(
        (i) => i.code === 'GUIDE_DIFFERENCES_READING_TIME_EXCEEDED'
      )
    ).toBe(true);
  });

  it('isolates guide_differences (with prefixed domainId: string) and exam_words per release in Postgres', async () => {
    const isoDb = await createIsolatedTestDatabase('spec5_211_isolation');
    const isoPool = new Pool({ connectionString: isoDb.connectionString });
    try {
      await runMigrations({ connectionString: isoDb.connectionString });

      // Insert two distinct releases: ccar-f ('d1') and demo-f ('demof-d1')
      for (const [relId, examId, domainId, tsId, lessonId, diffId, wordId] of [
        ['rel-iso-ccarf', 'ccar-f', 'd1', '1.1', 'topic-1-1-lesson-1', 'diff_ccarf_1', 'word_ccarf_1'],
        ['rel-iso-demof', 'demo-f', 'demof-d1', 'demof-ts-1', 'demof-lesson-1', 'diff_demof_1', 'word_demof_1'],
      ] as const) {
        await isoPool.query(
          `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
           VALUES ($1, $2, $3, $1, 'published', '{}'::jsonb, 'test')`,
          [relId, examId, sha256(relId)]
        );
        await isoPool.query(
          `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json)
           VALUES ($1, $2, $2, $3, '1.0', 'summary', '[]'::jsonb)`,
          [relId, `${examId}-course`, examId.toUpperCase()]
        );
        await isoPool.query(
          `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
           VALUES ($1, $2, $3, 'Domain', 100, 1)`,
          [relId, domainId, `${examId}-course`]
        );
        await isoPool.query(
          `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, is_v1_2_addition, display_order)
           VALUES ($1, $2, $3, 'Skill', 'Desc', '1.0', FALSE, 1)`,
          [relId, tsId, domainId]
        );
        await isoPool.query(
          `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
           VALUES ($1, $2, $3, 'Topic', 'Summary', 1)`,
          [relId, `${examId}-topic-1`, domainId]
        );
        await isoPool.query(
          `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
           VALUES ($1, $2, $3, 'Lesson Title', $2, 1, FALSE, '{}'::jsonb, $4)`,
          [relId, lessonId, `${examId}-topic-1`, sha256(lessonId)]
        );
        await isoPool.query(
          `INSERT INTO guide_differences (content_release_id, diff_id, domain_id, exam_objective, situation, exam_guide_says, today_says, lesson_id, lesson_title, beat_id, step_number, doc_title, doc_url, doc_slug, checked_date, display_order)
           VALUES ($1, $2, $3, $4, 'Situation', 'Guide says', 'Today says', $5, 'Lesson Title', 'beat_1', 1, 'Doc', 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons', 'platform/handling-stop-reasons', '2026-12-29', 0)`,
          [relId, diffId, domainId, tsId, lessonId]
        );
        await isoPool.query(
          `INSERT INTO exam_words (content_release_id, word_id, word, plain_sentence, web_dev_comparison, lesson_id, lesson_title, beat_id, step_number, doc_url, display_order)
           VALUES ($1, $2, 'Term', 'Plain explanation.', NULL, $3, 'Lesson Title', 'beat_1', 1, 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons', 0)`,
          [relId, wordId, lessonId]
        );
      }

      const [ccarfDiffs, demofDiffs, ccarfWords, demofWords, demofLessonDiffs] = await Promise.all([
        getGuideDifferences(isoPool, 'rel-iso-ccarf'),
        getGuideDifferences(isoPool, 'rel-iso-demof'),
        getExamWords(isoPool, 'rel-iso-ccarf'),
        getExamWords(isoPool, 'rel-iso-demof'),
        getGuideDifferencesForLesson(isoPool, 'demof-lesson-1', 'rel-iso-demof'),
      ]);

      expect(ccarfDiffs.map((d) => ({ id: d.diffId, domainId: d.domainId }))).toEqual([
        { id: 'diff_ccarf_1', domainId: 'd1' },
      ]);
      expect(demofDiffs.map((d) => ({ id: d.diffId, domainId: d.domainId }))).toEqual([
        { id: 'diff_demof_1', domainId: 'demof-d1' },
      ]);
      expect(ccarfWords.map((w) => w.wordId)).toEqual(['word_ccarf_1']);
      expect(demofWords.map((w) => w.wordId)).toEqual(['word_demof_1']);
      expect(demofLessonDiffs.map((d) => d.diffId)).toEqual(['diff_demof_1']);
      expect(await getGuideDifferencesForLesson(isoPool, 'demof-lesson-1', 'rel-iso-ccarf')).toEqual(
        []
      );
    } finally {
      await isoPool.end();
      await isoDb.drop();
    }
  });

  it('drives BOTH runDraftPrQaOnLoadedRelease and learner-copy-scanner from contract examWordPatterns', async () => {
    const ccarfContract = getDefaultCcarFContract();
    const demoContract = getExamContract('demo-f', '1.0');
    expect(ccarfContract.examWordPatterns).toEqual(CCAR_F_EXAM_WORD_PATTERNS);
    expect(demoContract.examWordPatterns).toEqual([]);

    const loaded = await loadContentRelease({ dir: LOOK_LOCK_DIR, requireApprovals: false });
    const unglossedLessonText =
      'Use a deterministic DAG pipeline here so every step runs cleanly in sequence.';

    // 1. On ccar-f: unglossed "deterministic" and "DAG" trigger LESSON_EXAM_WORD_VIOLATION in draft QA & scanner
    const ccarfBad = structuredClone(loaded);
    ccarfBad.lessons[0].lesson.teaching_beats[0].learner!.explain = unglossedLessonText;
    const ccarfReport = runDraftPrQaOnLoadedRelease(ccarfBad, {
      publicOnly: true,
      strictGateModes: true,
    });
    expect(
      ccarfReport.blockers.filter((b) => b.code === 'LESSON_EXAM_WORD_VIOLATION').length
    ).toBeGreaterThanOrEqual(2);

    const rawYaml = stringifyYaml(ccarfBad.lessons[0].lesson);
    const scannerCcarf = scanLessonYamlForBannedTerms('lesson.yaml', rawYaml, {
      examWordPatterns: ccarfContract.examWordPatterns,
    });
    expect(scannerCcarf.violations.some((v) => v.rule === 'deterministic')).toBe(true);
    expect(scannerCcarf.violations.some((v) => v.rule === 'DAG')).toBe(true);

    // 2. On demo-f (examWordPatterns: []): ZERO Architect-only violations in BOTH draft QA & scanner!
    const demoCopy = structuredClone(ccarfBad);
    demoCopy.syllabus.exam_code = 'DEMO-F';
    demoCopy.syllabus.exam_guide_version = '1.0';
    const demoReport = runDraftPrQaOnLoadedRelease(demoCopy, {
      publicOnly: true,
      strictGateModes: true,
      examContractOverride: demoContract,
    });
    expect(
      demoReport.blockers.filter((b) => b.code === 'LESSON_EXAM_WORD_VIOLATION')
    ).toEqual([]);

    const scannerDemo = scanLessonYamlForBannedTerms('lesson.yaml', rawYaml, {
      examWordPatterns: demoContract.examWordPatterns,
    });
    expect(
      scannerDemo.violations.filter((v) => v.rule === 'deterministic' || v.rule === 'DAG')
    ).toEqual([]);

    // 3. Custom contract examWordPatterns enforces custom words in BOTH draft QA & scanner!
    const customPatterns = [
      { word: 'idempotent', pattern: /\bidempotent(?:ly)?\b/gi },
    ] as const;
    const customContract: ExamContract = {
      ...demoContract,
      examWordPatterns: customPatterns,
    };
    const customLoaded = structuredClone(demoCopy);
    customLoaded.lessons[0].lesson.teaching_beats[0].learner!.explain =
      'Make every retry idempotent before storing the final ledger state.';
    const customReport = runDraftPrQaOnLoadedRelease(customLoaded, {
      publicOnly: true,
      strictGateModes: true,
      examContractOverride: customContract,
    });
    expect(
      customReport.blockers.filter((b) => b.code === 'LESSON_EXAM_WORD_VIOLATION')
    ).toHaveLength(1);
    expect(
      customReport.blockers.find((b) => b.code === 'LESSON_EXAM_WORD_VIOLATION')?.detail?.word
    ).toBe('idempotent');

    const scannerCustom = scanLessonYamlForBannedTerms(
      'lesson.yaml',
      stringifyYaml(customLoaded.lessons[0].lesson),
      { examWordPatterns: customPatterns }
    );
    expect(scannerCustom.violations.some((v) => v.rule === 'idempotent')).toBe(true);
  });
});
