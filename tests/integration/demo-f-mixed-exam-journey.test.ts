import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

class RedirectSignal extends Error {
  readonly location: string;
  constructor(location: string) {
    super(`NEXT_REDIRECT:${location}`);
    this.name = 'RedirectSignal';
    this.location = location;
  }
}

class NotFoundSignal extends Error {
  constructor() {
    super('NEXT_NOT_FOUND');
    this.name = 'NotFoundSignal';
  }
}

interface MockSsrLearner {
  learnerId: string;
  workosUserId: string;
  userId: string;
  email: string | null;
  authMethod: 'cookie';
  sessionId: string | null;
  isGuest: boolean;
  canOpenHiddenCourses: boolean;
  chosenExamId: string | null;
}

const ssrHoisted = vi.hoisted(() => ({
  headers: new Headers({ host: '127.0.0.1:3214' }),
  cookiesMap: new Map<string, string>(),
  currentLearner: null as MockSsrLearner | null,
}));

vi.mock('next/headers', () => ({
  headers: async () => ssrHoisted.headers,
  cookies: async () => ({
    get: (name: string) => {
      const value = ssrHoisted.cookiesMap.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
    getAll: () => Array.from(ssrHoisted.cookiesMap.entries(), ([name, value]) => ({ name, value })),
  }),
}));

vi.mock('next/navigation', () => ({
  redirect: (location: string) => {
    throw new RedirectSignal(location);
  },
  notFound: () => {
    throw new NotFoundSignal();
  },
  usePathname: () => '/course',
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

vi.mock('@/lib/auth/session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/session')>('@/lib/auth/session');
  return {
    ...actual,
    getCurrentLearner: async () => ssrHoisted.currentLearner,
  };
});

// Lightweight UI view stubs so SSR page routes execute against real Postgres & services
vi.mock('@/components/chrome/RefreshOnBackNavigation', () => ({
  RefreshOnBackNavigation: ({ renderId }: { renderId: string }) =>
    React.createElement('div', { 'data-testid': 'refresh-on-back', 'data-render-id': renderId }),
}));
vi.mock('@/components/chrome/TopNav', () => ({
  TopNav: ({ learnerEmail }: { learnerEmail?: string | null }) =>
    React.createElement('nav', { 'data-testid': 'top-nav' }, learnerEmail ?? ''),
}));
vi.mock('@/components/chrome/SiteFooter', () => ({
  SiteFooter: () => React.createElement('footer', { 'data-testid': 'site-footer' }),
}));
vi.mock('@/components/course/CourseHomeView', () => ({
  CourseHomeView: ({
    data,
    examId,
  }: {
    data: { course: { examCode: string }; contentReleaseId: string | null };
    examId: string;
  }) =>
    React.createElement('div', {
      'data-testid': 'course-home-view',
      'data-exam-id': examId,
      'data-exam-code': data.course.examCode,
      'data-release-id': data.contentReleaseId ?? '',
    }),
}));
vi.mock('@/components/course/TopicDetailView', () => ({
  TopicDetailView: ({
    detail,
  }: {
    detail: { topic: { topicId: string }; examDomain: { domainId: string } };
  }) =>
    React.createElement('div', {
      'data-testid': 'topic-detail-view',
      'data-topic-id': detail.topic.topicId,
      'data-domain-id': detail.examDomain.domainId,
    }),
}));
vi.mock('@/components/mocks/MockExamsIndexView', () => ({
  MockExamsIndexView: ({
    data,
  }: {
    data: { contentReleaseId: string | null; mocks: Array<{ formId: string }> };
  }) =>
    React.createElement('div', {
      'data-testid': 'mocks-index-view',
      'data-release-id': data.contentReleaseId ?? '',
      'data-mock-ids': data.mocks.map((m) => m.formId).join(','),
    }),
}));
vi.mock('@/components/mocks/MockExamBriefingView', () => ({
  MockExamBriefingView: ({ initialBriefing }: { initialBriefing: { formId: string; title: string } }) =>
    React.createElement('div', {
      'data-testid': 'mock-briefing-view',
      'data-form-id': initialBriefing.formId,
    }),
}));
vi.mock('@/components/assessments/TopicTestBriefingView', () => ({
  TopicTestBriefingView: ({
    initialBriefing,
    topicId,
  }: {
    initialBriefing: { formId: string };
    topicId: string;
  }) =>
    React.createElement('div', {
      'data-testid': 'topic-test-briefing-view',
      'data-topic-id': topicId,
      'data-form-id': initialBriefing.formId,
    }),
}));
vi.mock('@/components/lesson/ProductionLessonWorkspace', () => ({
  ProductionLessonWorkspace: ({
    lessonId,
    initialExam,
  }: {
    lessonId: string;
    initialExam?: string | null;
  }) =>
    React.createElement('div', {
      'data-testid': 'lesson-workspace',
      'data-lesson-id': lessonId,
      'data-exam': initialExam ?? '',
    }),
}));
vi.mock('@/components/recall/RecallQuestionsWorkspace', () => ({
  RecallQuestionsWorkspace: ({
    initialSession,
    examId,
  }: {
    initialSession: { sessionId: string; questions: unknown[] };
    examId: string;
  }) =>
    React.createElement('div', {
      'data-testid': 'recall-workspace',
      'data-session-id': initialSession.sessionId,
      'data-exam-id': examId,
      'data-question-count': String(initialSession.questions.length),
    }),
}));

// SSR page routes
import CourseHomePage from '@/app/course/page';
import LessonPage from '@/app/lessons/[lessonId]/page';
import MockExamsIndexPage from '@/app/mocks/page';
import MockExamBriefingPage from '@/app/mocks/[formId]/page';
import RecallQuestionsPage from '@/app/questions/page';
import TopicDetailPage from '@/app/topics/[topicId]/page';
import TopicTestBriefingPage from '@/app/topics/[topicId]/tests/[formId]/page';

// API routes
import { POST as a2uiRpcPost } from '@/app/api/a2ui/rpc/route';
import { GET as assessmentBriefingGet } from '@/app/api/assessments/[formId]/briefing/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as attemptResultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as topicDetailGet } from '@/app/api/course/topics/[topicId]/route';
import { POST as debriefPost } from '@/app/api/debrief/route';
import { POST as fixRoundsPost } from '@/app/api/fix-rounds/route';
import {
  GET as lessonProgressGet,
  POST as lessonProgressPost,
} from '@/app/api/lesson/progress/route';
import {
  GET as lessonSessionGet,
  POST as lessonSessionPost,
} from '@/app/api/lesson/session/route';
import { GET as mockBriefingGet } from '@/app/api/mocks/[formId]/route';
import { GET as mocksIndexGet } from '@/app/api/mocks/route';
import { GET as recallSessionGet } from '@/app/api/recall/session/route';
import { POST as recallSkipPost } from '@/app/api/recall/skip/route';
import { POST as tutorPost } from '@/app/api/tutor/route';

// Services & domain modules
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { resolveTurnSources } from '@/lib/ai/turn-sources';
import { getActiveFixRoundForLearner } from '@/lib/assessments/fix-rounds';
import type { ActiveAttemptDetailDTO, AttemptResultsDTO } from '@/lib/assessments/types';
import {
  GUEST_SESSION_COOKIE_NAME,
  createGuestLearnerWithIpLimit,
} from '@/lib/auth/guest';
import { getDefaultCcarFContract, getExamContract } from '@/lib/content/exam-contracts';
import { examOfId, isTestExamEnvironment } from '@/lib/content/exam-registry';
import {
  examOfAttempt,
  openExams,
  requireExam,
} from '@/lib/content/exam-visibility';
import {
  computeItemContentSha256,
  computeLessonBundleSha256,
} from '@/lib/content/hash';
import {
  computeScenarioContentSha256,
  loadContentRelease,
} from '@/lib/content/loader';
import {
  clearImmutableReleaseCachesForTests,
  getCourseOutline,
  getReleasePairMetadata,
} from '@/lib/content/projections';
import {
  createSampleFingerprint,
  type SampleQuestionFingerprint,
} from '@/lib/content/qa/fingerprints';
import { validateContentRelease } from '@/lib/content/qa/validator';
import {
  activateRelease,
  hideCourse,
  publishRelease,
  rollbackRelease,
  setPreviewAccess,
} from '@/lib/content/release-cli';
import type {
  ApprovalsLedgerDocument,
  LessonDocument,
  SyllabusDocument,
  TopicTestDocument,
  WidgetAssetDocument,
} from '@/lib/content/schemas';
import {
  getCourseHomeForLearner,
  resolveCourseHomePrimaryAction,
  type CourseHomeDTO,
  type TopicDetailDTO,
} from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import {
  listTutorSessionCitations,
  listTutorSessionMessages,
} from '@/lib/db/tutor-sessions';
import { reprojectDebriefSummarySurface } from '@/lib/debrief/service';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  type DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { startOrResumeLessonSession } from '@/lib/lesson/session-service';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import type { GoldenRetrievalQuery } from '@/lib/pinecone/golden-queries';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
  type PineconeTestAdapter,
} from '@/lib/testing/adapters';
import type { PersistedSurfaceDTO } from '@/lib/contracts';
import {
  assertDigestManifestMatches,
  buildArchitectFoundationsLessonPrompts,
  buildCanonicalMockExamDebriefPrompt,
  DEBRIEF_MANIFEST_KEY,
  type PromptBaselineManifest,
} from '../baselines/ccar-f-prompts/helpers';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3214';
const REPO_ROOT = process.cwd();
const CONTENT_DIR = path.resolve(REPO_ROOT, 'content');
const DEMO_F_FIXTURE_DIR = path.resolve(REPO_ROOT, 'content/fixtures/demo-f');
const PROMPTS_MANIFEST_PATH = path.resolve(
  REPO_ROOT,
  'tests/baselines/ccar-f-prompts/manifest.json'
);

const SHARED_LESSON_ID = 'topic-1-1-lesson-1';
const AF_SECOND_LESSON_ID = 'topic-1-1-lesson-2';
const AF_TT_FORM_ID = 'tt-1-1-end';
const AF_MOCK_FORM_ID = 'mock-1';
const AF_SCENARIO_ID = 'sc-af-journey-1';

const DEMOF_OWN_LESSON_ID = 'demof-lesson-own';
const DEMOF_TOPIC_ALPHA = 'demof-topic-alpha';
const DEMOF_TOPIC_BETA = 'demof-topic-beta';
const DEMOF_TT_FORM_ID = 'demof-tt-1';
const DEMOF_MOCK_FORM_ID = 'demof-mock-1';

const CCARF_NS_V1 = 'ns-214-ccarf-v1';
const CCARF_REL_V1 = 'rel-214-ccarf-v1';
const CCARF_NS_V2 = 'ns-214-ccarf-v2';
const CCARF_REL_V2 = 'rel-214-ccarf-v2';

const DEMOF_NS_V1 = 'demo-f-knowledge-test-v1';
const DEMOF_REL_V1 = 'rel-214-demof-v1';
const DEMOF_NS_V2 = 'demo-f-knowledge-test-v2';
const DEMOF_REL_V2 = 'rel-214-demof-v2';

// Correct option IDs for demo-f assessments (from content/fixtures/demo-f/)
const DEMOF_TT_CORRECT: Record<string, string> = {
  'demof-q-alpha-01': 'opt_da1r4n9w',
  'demof-q-alpha-02': 'opt_da2w3j8f',
  'demof-q-alpha-03': 'opt_da3q2w9p',
  'demof-q-alpha-04': 'opt_da4t7n4r',
};
const DEMOF_MOCK_CORRECT: Record<string, string> = {
  'demof-q-mock1-01': 'opt_dm1r7n2x',
  'demof-q-mock1-02': 'opt_dm2p5x3n',
  'demof-q-mock1-03': 'opt_dm3f6p9w',
  'demof-q-mock1-04': 'opt_dm4j5q6x',
  'demof-q-mock1-05': 'opt_dm5c3n9v',
  'demof-q-mock1-06': 'opt_dm6x5v8n',
  'demof-q-mock1-07': 'opt_dm7t8v2c',
  'demof-q-mock1-08': 'opt_dm8q7m5t',
};

// Correct option IDs for real public topic-1-1-lesson-1 quizzes
const L1_QUIZ_CORRECT: Record<string, string> = {
  asset_d1_t1_l1_quiz_1: 'opt_v3p9k6w4',
  asset_d1_t1_l1_quiz_2: 'opt_j4v7b6q3',
  asset_d1_t1_l1_quiz_3: 'opt_w9f3k7m2',
};

// Correct option IDs for demo-f own lesson quizzes
const DEMOF_OWN_QUIZ_CORRECT: Record<string, string> = {
  demof_own_quiz_1: 'opt_df1n4r8w',
  demof_own_quiz_2: 'opt_df2t3x7n',
  demof_own_quiz_3: 'opt_df3m7k4v',
};

// Synthetic AF test item correct options
const AF_TT_CORRECT: Record<string, string> = {
  'item_af_tt_01': 'opt_af1c2k9m',
  'item_af_tt_02': 'opt_af2c7p4w',
  'item_af_tt_03': 'opt_af3c5n8r',
  'item_af_tt_04': 'opt_af4c9v3x',
};
const AF_MOCK_CORRECT: Record<string, string> = {
  'item_af_mk_01': 'opt_am1c6r2n',
  'item_af_mk_02': 'opt_am2c8w4q',
  'item_af_mk_03': 'opt_am3c3j7p',
  'item_af_mk_04': 'opt_am4c5t9v',
};

// All 20 learner-state Postgres tables required by Comment 1 §3
const LEARNER_STATE_TABLES = [
  'learners',
  'lesson_progress',
  'tutor_sessions',
  'surfaces',
  'submissions',
  'turns',
  'messages',
  'citations',
  'attempts',
  'attempt_items',
  'responses',
  'attempt_outcomes',
  'attempt_outcome_items',
  'mock_results',
  'review_flags',
  'fix_rounds',
  'recall_items',
  'recall_finished_lessons',
  'recall_daily_sessions',
  'recall_learner_settings',
] as const;

type LearnerStateTableName = (typeof LEARNER_STATE_TABLES)[number];

interface MutableTestClock {
  now(): Date;
  nowMs(): number;
  set(isoOrMs: string | number | Date): void;
  advanceMs(deltaMs: number): Date;
}

function createMutableClock(initialIso: string): MutableTestClock {
  let currentMs = new Date(initialIso).getTime();
  return {
    now: () => new Date(currentMs),
    nowMs: () => currentMs,
    set: (isoOrMs) => {
      currentMs =
        isoOrMs instanceof Date
          ? isoOrMs.getTime()
          : typeof isoOrMs === 'number'
            ? isoOrMs
            : new Date(isoOrMs).getTime();
    },
    advanceMs: (deltaMs) => {
      currentMs += deltaMs;
      return new Date(currentMs);
    },
  };
}

interface CapturedLithosRequest {
  url: string;
  body: Record<string, unknown>;
  systemPrompt: string;
  messages: Array<{ role: string; content: unknown }>;
  toolNames: string[];
}

function mintLongSessionToken(params: {
  workosUserId: string;
  email: string | null;
}): string {
  return mintTestSessionToken({
    workosUserId: params.workosUserId,
    email: params.email,
    ttlMs: 14 * 24 * 60 * 60 * 1000,
  });
}

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function guestCookieHeader(rawToken: string): string {
  return `${GUEST_SESSION_COOKIE_NAME}=${rawToken}`;
}

function makeAuthGet(urlPath: string, token?: string): Request {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = cookieHeader(token);
  return new Request(`${APP_ORIGIN}${urlPath}`, { method: 'GET', headers });
}

function makeAuthPost(urlPath: string, body: unknown, token?: string): Request {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    origin: APP_ORIGIN,
  };
  if (token) headers.cookie = cookieHeader(token);
  return new Request(`${APP_ORIGIN}${urlPath}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function makeAuthPut(urlPath: string, body: unknown, token?: string): Request {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    origin: APP_ORIGIN,
  };
  if (token) headers.cookie = cookieHeader(token);
  return new Request(`${APP_ORIGIN}${urlPath}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
  });
}

function makeTextSse(content: string): Response {
  const chunks = [
    {
      id: `chatcmpl_${crypto.randomUUID().slice(0, 8)}`,
      object: 'chat.completion.chunk',
      created: 1767096000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: `chatcmpl_${crypto.randomUUID().slice(0, 8)}`,
      object: 'chat.completion.chunk',
      created: 1767096000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 240,
        completion_tokens: 36,
        total_tokens: 276,
        prompt_tokens_details: { cached_tokens: 120 },
      },
    },
  ];
  const body =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function buildRuntimeDemoFSampleFingerprints(): SampleQuestionFingerprint[] {
  return [
    createSampleFingerprint(
      'demof_sample_fp_1',
      'Cedarbrook Municipal Library circulation kiosk checks patron card tiers before lending rare atlases.'
    ),
    createSampleFingerprint(
      'demof_sample_fp_2',
      'Maple Street branch hold shelves expire unclaimed book reservations after seven calendar days.'
    ),
    createSampleFingerprint(
      'demof_sample_fp_3',
      'Bookmobile crate manifests track interlibrary hardcover transfers between Riverview and Westside branches.'
    ),
  ];
}

function buildChunksForContract(params: {
  examCode: 'ccar-f' | 'demo-f';
}): RetrievedChunk[] {
  const contract =
    params.examCode === 'ccar-f'
      ? getDefaultCcarFContract()
      : getExamContract('demo-f', '1.0');
  const manifestBySlug = new Map(contract.corpusManifest.map((e) => [e.docSlug, e]));

  const sharedDefs: Array<{
    id: string;
    docSlug: string;
    sectionKey: string;
    headingPath: string;
    text: string;
  }> = [
    {
      id: `chk_${params.examCode}_agent_loop_1`,
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#turns-and-messages',
      headingPath: 'Agent SDK > Agent Loop > Turns and Messages',
      text: 'The agentic loop resends conversation messages each turn, executes requested tool calls in the harness, and returns matching tool_result blocks until stop_reason equals end_turn.',
    },
    {
      id: `chk_${params.examCode}_agent_overview_1`,
      docSlug: 'agent-sdk/overview',
      sectionKey: 'agent-sdk/overview#core-concepts',
      headingPath: 'Agent SDK > Overview',
      text: 'The Claude Agent SDK automates the harness loop around Claude API tool use, message history accumulation, and safe round limits.',
    },
    {
      id: `chk_${params.examCode}_effective_agents_1`,
      docSlug: 'anthropic-research/building-effective-agents',
      sectionKey: 'anthropic-research/building-effective-agents#agents',
      headingPath: 'Building Effective Agents > Agents',
      text: 'Model-driven agents dynamically pick tools based on returned environment feedback rather than running rigid pre-fetched scripts.',
    },
    {
      id: `chk_${params.examCode}_handle_tool_calls_1`,
      docSlug: 'platform/handle-tool-calls',
      sectionKey: 'platform/handle-tool-calls#handling-errors-with-iserror',
      headingPath: 'Tool Use > Handle Tool Calls > Errors',
      text: 'Return a matching tool_result block for every tool_use_id in the next user message, setting is_error: true when a tool execution or validation fails.',
    },
    {
      id: `chk_${params.examCode}_stop_reasons_1`,
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'platform/handling-stop-reasons#quick-reference',
      headingPath: 'Messages API > Handling Stop Reasons > Quick Reference',
      text: 'Inspect response.stop_reason programmatically: tool_use requests tools, end_turn finishes normally, max_tokens means the reply was cut off and partial tool_use blocks must be discarded before retrying.',
    },
    {
      id: `chk_${params.examCode}_how_tool_use_1`,
      docSlug: 'platform/how-tool-use-works',
      sectionKey: 'platform/how-tool-use-works#user-defined-tools-client-executed',
      headingPath: 'Tool Use > How Tool Use Works > Client-Executed Tools',
      text: 'User-defined tools execute inside your application harness, never on Anthropic servers; Claude emits structured tool_use requests with tool definitions and reads your tool_result replies.',
    },
    {
      id: `chk_${params.examCode}_how_tool_use_2`,
      docSlug: 'platform/how-tool-use-works',
      sectionKey: 'platform/how-tool-use-works#the-agentic-loop-client-tools',
      headingPath: 'Tool Use > How Tool Use Works > The Agentic Loop',
      text: 'In the agentic loop for client tools, inspect stop_reason tool_use, run requested tools, keep the assistant content array intact, and send tool_result content blocks back.',
    },
  ];

  const examSpecificDefs =
    params.examCode === 'demo-f'
      ? [
          {
            id: 'chk_demof_guide_1',
            docSlug: 'exam-guide/demo-f-v1.0',
            sectionKey: 'exam-guide/demo-f-v1.0#page-1-overview',
            headingPath: 'Demo Foundations Guide > Core Requests & Tool Loops',
            text: 'Claude Certified Demo – Foundations exam guide v1.0 covers Messages API system instructions, content blocks, tool schemas, structured tool errors, and stop_reason handling (tool_use, end_turn, max_tokens).',
            pdfPage: 1,
          },
        ]
      : [
          {
            id: 'chk_ccarf_guide_1',
            docSlug: 'exam-guide/ccar-f-v1.2',
            sectionKey: 'exam-guide/ccar-f-v1.2#page-5-task-statement-11-design-and-implement-a',
            headingPath: 'Exam Guide v1.2 > Task Statement 1.1',
            text: 'Task Statement 1.1 tests designing an agentic loop that branches deterministically on stop_reason tool_use and end_turn and manages tool execution cleanly.',
            pdfPage: 5,
          },
          {
            id: 'chk_ccarf_hooks_1',
            docSlug: 'claude-code/hooks',
            sectionKey: 'claude-code/hooks#pretooluse',
            headingPath: 'Claude Code Hooks > PreToolUse',
            text: 'PreToolUse hooks intercept tool calls deterministically in Claude Code before execution and return permissionDecision deny or allow.',
          },
        ];

  const allDefs: Array<{
    id: string;
    docSlug: string;
    sectionKey: string;
    headingPath: string;
    text: string;
    pdfPage?: number;
  }> = [...examSpecificDefs, ...sharedDefs];

  return allDefs.map((def, idx) => {
    const meta = manifestBySlug.get(def.docSlug);
    if (!meta) {
      throw new Error(
        `Missing manifest entry for test Pinecone chunk docSlug "${def.docSlug}" in exam "${params.examCode}"`
      );
    }
    const anchor = def.sectionKey.includes('#') ? def.sectionKey.split('#')[1] : '';
    const citationUrl = meta.canonicalUrl.endsWith('.pdf')
      ? `${meta.canonicalUrl}#page=${def.pdfPage ?? 1}`
      : anchor && !meta.canonicalUrl.includes('#')
        ? `${meta.canonicalUrl}#${anchor}`
        : meta.canonicalUrl;
    return {
      id: def.id,
      score: 0.96 - idx * 0.005,
      chunkText: def.text,
      docSlug: def.docSlug,
      docTitle: meta.docTitle,
      headingPath: def.headingPath,
      sectionKey: def.sectionKey,
      citationUrl,
      sourcePortal: meta.sourcePortal,
      productArea: meta.productArea,
      examDomains: [...meta.examDomains],
      taskStatements: [...meta.taskStatements],
      scopeStatus: meta.scopeStatus,
      symbols: [],
      docVersion: '2026-12-30',
      chunkIndex: 0,
      chunkCount: 1,
      ...(def.pdfPage ? { pdfPage: def.pdfPage } : {}),
    };
  });
}

function createNamespaceAwareLocalPineconeAdapter(): PineconeTestAdapter {
  const ccarfAdapter = createInMemoryPineconeAdapter(
    buildChunksForContract({ examCode: 'ccar-f' }),
    { namespace: CCARF_NS_V1 }
  );
  const demofAdapter = createInMemoryPineconeAdapter(
    buildChunksForContract({ examCode: 'demo-f' }),
    { namespace: DEMOF_NS_V1 }
  );
  const pickAdapter = (namespace?: string, examCode?: string): PineconeTestAdapter => {
    if (
      examCode === 'demo-f' ||
      (namespace && (namespace.includes('demo-f') || namespace.includes('demof')))
    ) {
      return demofAdapter;
    }
    return ccarfAdapter;
  };
  return {
    fetchCoreLessonSources: (refs, opts) =>
      pickAdapter(opts?.namespace).fetchCoreLessonSources(refs, opts),
    searchDocs: (params) =>
      pickAdapter(params.namespace, params.examCode).searchDocs(params),
  };
}

const CCARF_SUBSET_GOLDEN_QUERIES: GoldenRetrievalQuery[] = [
  {
    id: 'ccarf_subset_q01_loop',
    query: 'How should the agentic loop branch on stop_reason tool_use versus end_turn?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.1'],
    expectedDocSlugs: ['platform/handling-stop-reasons', 'platform/how-tool-use-works'],
    expectedTerm: 'tool_use',
  },
  {
    id: 'ccarf_subset_q02_hooks',
    query: 'How does a PreToolUse hook block a tool call with permissionDecision deny?',
    category: 'd1_hooks_and_loop',
    examDomain: 'd1',
    taskStatements: ['1.4'],
    expectedDocSlugs: ['claude-code/hooks'],
    expectedTerm: 'PreToolUse',
  },
];

async function copyFileEnsureDir(src: string, dst: string): Promise<void> {
  await fs.mkdir(path.dirname(dst), { recursive: true });
  await fs.copyFile(src, dst);
}

/**
 * Builds a clean temporary Architect Foundations (`ccar-f`) subset release directory using
 * the REAL public `topic-1-1-lesson-1` and `topic-1-1-lesson-2` lessons & assets plus
 * synthetic AF `tt-1-1-end` and scenario-based `mock-1` (zero private-repo reads).
 */
async function buildTempCcarFReleaseDir(params: {
  rootDir: string;
  versionLabel: string;
  namespace: string;
  editLesson1ExplainAppend?: string;
  editLesson1WidgetTitle?: string;
}): Promise<string> {
  const dir = params.rootDir;
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(dir, 'topic-tests'), { recursive: true });
  await fs.mkdir(path.join(dir, 'mock-exams', 'mock-1'), { recursive: true });

  const lesson1RelPath = 'lessons/topic-1-1-lesson-1.yaml';
  const lesson2RelPath = 'lessons/topic-1-1-lesson-2.yaml';

  const lesson1AssetFiles = [
    'asset_d1_t1_l1_visit_request.yaml',
    'asset_d1_t1_l1_stop_rule_lab.yaml',
    'asset_d1_t1_l1_next_message.yaml',
    'asset_d1_t1_l1_round_limit_lab.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_1_twin.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_2_twin.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
    'asset_d1_t1_l1_quiz_3_twin.yaml',
  ];
  const lesson2AssetFiles = [
    'asset_d1_t1_l2_loop_sim.yaml',
    'asset_d1_t1_l2_recovery_check.yaml',
    'asset_d1_t1_l2_broken_tool_lab.yaml',
    'asset_d1_t1_l2_shortcuts_lab.yaml',
    'asset_d1_t1_l2_quiz_1.yaml',
    'asset_d1_t1_l2_quiz_1_twin.yaml',
    'asset_d1_t1_l2_quiz_2.yaml',
    'asset_d1_t1_l2_quiz_2_twin.yaml',
    'asset_d1_t1_l2_quiz_3.yaml',
    'asset_d1_t1_l2_quiz_3_twin.yaml',
  ];

  // Copy real public lesson 1 (optionally editing Step 1 explain for Part 5)
  const rawL1 = await fs.readFile(
    path.join(CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-1.yaml'),
    'utf8'
  );
  const parsedL1 = parseYaml(rawL1) as LessonDocument;
  if (params.editLesson1ExplainAppend && parsedL1.teaching_beats[0]?.learner) {
    parsedL1.teaching_beats[0].learner.explain =
      `${parsedL1.teaching_beats[0].learner.explain.trimEnd()}\n\n${params.editLesson1ExplainAppend}\n`;
  }
  await fs.writeFile(path.join(dir, lesson1RelPath), stringifyYaml(parsedL1), 'utf8');

  // Copy real public lesson 2 unchanged
  await copyFileEnsureDir(
    path.join(CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-2.yaml'),
    path.join(dir, lesson2RelPath)
  );

  const allAssetRelPaths: string[] = [];
  for (const filename of [...lesson1AssetFiles, ...lesson2AssetFiles]) {
    const src = path.join(CONTENT_DIR, 'assets/domain-1', filename);
    const rel = `assets/${filename}`;
    allAssetRelPaths.push(rel);
    if (params.editLesson1WidgetTitle && filename === 'asset_d1_t1_l1_visit_request.yaml') {
      const parsedAsset = parseYaml(await fs.readFile(src, 'utf8')) as WidgetAssetDocument;
      parsedAsset.title = params.editLesson1WidgetTitle;
      await fs.writeFile(path.join(dir, rel), stringifyYaml(parsedAsset), 'utf8');
    } else {
      await copyFileEnsureDir(src, path.join(dir, rel));
    }
  }

  // Syllabus (subset with real ccar-f metadata & non-empty out_of_scope_rules)
  const syllabus: SyllabusDocument = {
    syllabus_scope: 'subset',
    course_id: 'ccar-f-v1.2',
    title: 'Claude Certified Architect – Foundations (CCAR-F v1.2)',
    exam_code: 'CCA-F',
    exam_guide_version: '1.2',
    summary:
      'Architect Foundations subset fixture covering Domain 1 Task Statement 1.1 with real public shared lesson topic-1-1-lesson-1.',
    exam_domains: [
      {
        domain_id: 'd1',
        title: 'Agentic Architecture & Orchestration',
        weight_percent: 27,
        display_order: 1,
      },
    ],
    task_statements: [
      {
        task_statement_id: '1.1',
        domain_id: 'd1',
        title: 'Design and implement agentic loops for autonomous task execution',
        description:
          'Branch programmatically on stop_reason, run client tools in the harness, return matched tool_result blocks, and bound loops safely.',
        exam_guide_version: '1.2',
        is_v1_2_addition: false,
        display_order: 1,
      },
      {
        task_statement_id: '1.4',
        domain_id: 'd1',
        title: 'Implement multi-step workflows with enforcement and handoff patterns',
        description:
          'Enforce deterministic workflow rules and hand off escalations cleanly.',
        exam_guide_version: '1.2',
        is_v1_2_addition: false,
        display_order: 4,
      },
    ],
    topics: [
      {
        topic_id: 'topic-1-1',
        domain_id: 'd1',
        title: 'Agentic Loops & Stop Reasons',
        learner_title: 'Agentic loops and stop reasons',
        summary: 'Build reliable model-driven tool loops and control termination safely.',
        task_statement_ids: ['1.1'],
        display_order: 1,
      },
    ],
    out_of_scope_rules: [
      {
        rule_id: 'sec17_streaming_sse',
        title: 'Streaming & Server-Sent Events (SSE)',
        section_ref: 'CCAR-F v1.2 §17',
        description: 'Low-level SSE streaming chunk protocols are out of scope.',
        redirect_concept: 'Turn-level stop_reason control flow (Task Statement 1.1)',
        keywords: ['sse', 'text/event-stream'],
      },
    ],
  };
  await fs.writeFile(path.join(dir, 'syllabus.yaml'), stringifyYaml(syllabus), 'utf8');

  // Synthetic AF Topic Test (tt-1-1-end) with items linked to Step 4 of topic-1-1-lesson-1
  const topicTest: TopicTestDocument = {
    form_id: AF_TT_FORM_ID,
    stable_form_id: AF_TT_FORM_ID,
    form_kind: 'topic_test',
    form_role: 'end_of_topic',
    topic_id: 'topic-1-1',
    title: 'Topic Test: Agentic Loop Control',
    slug: AF_TT_FORM_ID,
    display_order: 1,
    description: 'End-of-topic test for Agentic Loops and Stop Reasons.',
    items: [
      {
        item_id: 'item_af_tt_01',
        content_version: 1,
        slot_id: 'slot_af_tt_01',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'foundational',
        stem_markdown:
          'An inventory coordinator harness runs multi-round lookups across eight warehouses. How should normal loop termination be controlled while guarding against infinite loops?',
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'platform/handling-stop-reasons', scope_constraint: 'standard' },
        ],
        teaching_steps: [
          { lesson_id: SHARED_LESSON_ID, beat_id: 'beat_4_termination_antipatterns' },
        ],
        status: 'active',
        options: [
          { option_id: 'opt_af1c2k9m', text_markdown: 'Stop normally on stop_reason end_turn while keeping a generous safety round limit.', distractor_flaw_type: null },
          { option_id: 'opt_af1d1w4p', text_markdown: 'Hardcode a two-round exit cap and return partial warehouse totals as complete.', distractor_flaw_type: 'context_sla_or_isolation_mismatch' },
          { option_id: 'opt_af1d2x6q', text_markdown: 'Remove round limits completely and rely on prompt prose to prevent loops.', distractor_flaw_type: 'probabilistic_vs_deterministic' },
          { option_id: 'opt_af1d3z8r', text_markdown: 'Parse assistant text for the word DONE instead of inspecting stop_reason.', distractor_flaw_type: 'probabilistic_vs_deterministic' },
        ],
        answer_key: {
          correct_option_id: 'opt_af1c2k9m',
          per_option_rationales: {
            opt_af1c2k9m: 'Finish on end_turn and keep a generous safety round cap.',
            opt_af1d1w4p: 'A low cap cuts off valid multi-round work.',
            opt_af1d2x6q: 'Prompt wording cannot halt runaway tool loops.',
            opt_af1d3z8r: 'Text parsing is brittle compared with stop_reason.',
          },
          explanation_summary: 'Use stop_reason end_turn for normal exit and keep a generous safety round limit.',
          grading_source_refs: [
            { ref_type: 'doc_slug', ref_value: 'platform/handling-stop-reasons', scope_constraint: 'standard' },
          ],
        },
      },
      {
        item_id: 'item_af_tt_02',
        content_version: 1,
        slot_id: 'slot_af_tt_02',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'applied',
        stem_markdown:
          'A loop reaches its safety round limit after fifteen consecutive tool calls without an end_turn reply. What should the harness return to the caller?',
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
        ],
        teaching_steps: [
          { lesson_id: SHARED_LESSON_ID, beat_id: 'beat_4_termination_antipatterns' },
        ],
        status: 'active',
        options: [
          { option_id: 'opt_af2d1b3n', text_markdown: 'Fabricate a final success summary pretending all lookups finished.', distractor_flaw_type: 'broken_error_or_escalation_handling' },
          { option_id: 'opt_af2c7p4w', text_markdown: 'Stop the loop and surface an explicit unfinished-work notice to the caller.', distractor_flaw_type: null },
          { option_id: 'opt_af2d2h8m', text_markdown: 'Reset the round counter to zero and restart the same prompt silently.', distractor_flaw_type: 'broken_error_or_escalation_handling' },
          { option_id: 'opt_af2d3k5v', text_markdown: 'Drop earlier assistant tool_use blocks and keep sending new tool_result blocks.', distractor_flaw_type: 'wrong_scope_or_precedence' },
        ],
        answer_key: {
          correct_option_id: 'opt_af2c7p4w',
          per_option_rationales: {
            opt_af2d1b3n: 'Never claim incomplete work succeeded.',
            opt_af2c7p4w: 'Stopping cleanly with an explicit unfinished notice prevents runaway loops safely.',
            opt_af2d2h8m: 'Resetting the counter defeats the safety cap.',
            opt_af2d3k5v: 'Dropping tool_use blocks breaks tool_result pairing.',
          },
          explanation_summary: 'Halt at the safety round limit and report unfinished work explicitly.',
          grading_source_refs: [
            { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
          ],
        },
      },
      {
        item_id: 'item_af_tt_03',
        content_version: 1,
        slot_id: 'slot_af_tt_03',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'applied',
        stem_markdown:
          'When Claude requests eight parallel warehouse lookups in round 1, how many minimum model rounds does the loop need before producing a final end_turn report?',
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
        ],
        teaching_steps: [
          { lesson_id: SHARED_LESSON_ID, beat_id: 'beat_4_termination_antipatterns' },
        ],
        status: 'active',
        options: [
          { option_id: 'opt_af3d1q2j', text_markdown: 'One round because parallel calls complete before the first reply ends.', distractor_flaw_type: 'invented_or_misnamed_mechanic' },
          { option_id: 'opt_af3d2m7t', text_markdown: 'Zero rounds because the API executes user tools server-side.', distractor_flaw_type: 'invented_or_misnamed_mechanic' },
          { option_id: 'opt_af3c5n8r', text_markdown: 'At least two rounds so Claude can read the eight tool results and write the final answer.', distractor_flaw_type: null },
          { option_id: 'opt_af3d3w4y', text_markdown: 'Exactly nine rounds because each tool result requires its own separate user turn.', distractor_flaw_type: 'over_engineering' },
        ],
        answer_key: {
          correct_option_id: 'opt_af3c5n8r',
          per_option_rationales: {
            opt_af3d1q2j: 'Round 1 only requests tools; round 2 reads results.',
            opt_af3d2m7t: 'Client tools execute in your harness.',
            opt_af3c5n8r: 'Even parallel tool requests require a follow-up round for Claude to read results and emit end_turn.',
            opt_af3d3w4y: 'All eight tool_result blocks return together in one user message.',
          },
          explanation_summary: 'Parallel tool calls still require at least two rounds: request tools, then return results for final synthesis.',
          grading_source_refs: [
            { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
          ],
        },
      },
      {
        item_id: 'item_af_tt_04',
        content_version: 1,
        slot_id: 'slot_af_tt_04',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'architectural',
        stem_markdown:
          'A loop receives stop_reason max_tokens with a half-formed JSON tool_use input. What should the harness do before retrying with a larger max_tokens limit?',
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'platform/handling-stop-reasons', scope_constraint: 'standard' },
        ],
        teaching_steps: [
          { lesson_id: SHARED_LESSON_ID, beat_id: 'beat_2_stop_reason_branching' },
        ],
        status: 'active',
        options: [
          { option_id: 'opt_af4d1p6c', text_markdown: 'Append the truncated assistant reply to messages and ask Claude to continue the JSON.', distractor_flaw_type: 'wrong_scope_or_precedence' },
          { option_id: 'opt_af4d2r9b', text_markdown: 'Execute the tool with partial arguments and patch missing fields afterward.', distractor_flaw_type: 'broken_error_or_escalation_handling' },
          { option_id: 'opt_af4d3f2k', text_markdown: 'Show the truncated tool JSON directly to the end user as the final answer.', distractor_flaw_type: 'broken_error_or_escalation_handling' },
          { option_id: 'opt_af4c9v3x', text_markdown: 'Discard the cut-off assistant reply without running the tool and resend the prior messages with higher max_tokens.', distractor_flaw_type: null },
        ],
        answer_key: {
          correct_option_id: 'opt_af4c9v3x',
          per_option_rationales: {
            opt_af4d1p6c: 'Keeping an unanswered tool_use block breaks API message pairing.',
            opt_af4d2r9b: 'Never execute a cut-off tool request.',
            opt_af4d3f2k: 'Truncated output must not be presented as final.',
            opt_af4c9v3x: 'Discard the cut-off reply and resend prior messages unchanged with a higher max_tokens cap.',
          },
          explanation_summary: 'Discard cut-off max_tokens tool replies and resend prior messages with a higher cap.',
          grading_source_refs: [
            { ref_type: 'doc_slug', ref_value: 'platform/handling-stop-reasons', scope_constraint: 'standard' },
          ],
        },
      },
    ],
  };
  await fs.writeFile(
    path.join(dir, 'topic-tests/tt-1-1-end.yaml'),
    stringifyYaml(topicTest),
    'utf8'
  );

  // Synthetic AF Scenario-based Mock Exam (`mock-1`)
  const scenarioDoc = {
    scenario_id: AF_SCENARIO_ID,
    archetype: 'A1',
    title: 'Warehouse Dispatch Coordinator Agent',
    display_order: 1,
    body_markdown:
      'A logistics team runs an agentic dispatch coordinator using Claude API tools to verify warehouse stock, schedule carrier pickups, and return structured dispatch summaries.',
    artifacts: [],
    source_refs: [
      { ref_type: 'doc_slug' as const, ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' as const },
    ],
    items: [
      {
        item_id: 'item_af_mk_01',
        content_version: 1,
        slot_id: 'slot_af_mk_01',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'foundational' as const,
        stem_markdown:
          'In the dispatch coordinator, who executes the check_warehouse_stock tool when Claude returns stop_reason tool_use?',
        source_refs: [
          { ref_type: 'doc_slug' as const, ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' as const },
        ],
        teaching_steps: [
          { lesson_id: AF_SECOND_LESSON_ID, beat_id: 'beat_1_dispatch_tool_use' },
        ],
        status: 'active' as const,
        options: [
          { option_id: 'opt_am1c6r2n', text_markdown: 'Your application harness runs check_warehouse_stock and sends back a matching tool_result block.', distractor_flaw_type: null },
          { option_id: 'opt_am1d1k4v', text_markdown: 'Claude connects directly to the warehouse database and executes SQL queries itself.', distractor_flaw_type: 'invented_or_misnamed_mechanic' as const },
          { option_id: 'opt_am1d2p8m', text_markdown: 'The harness skips executing tools until stop_reason equals end_turn.', distractor_flaw_type: 'wrong_scope_or_precedence' as const },
          { option_id: 'opt_am1d3w5x', text_markdown: 'The end user runs the JSON payload manually in their browser console.', distractor_flaw_type: 'broken_error_or_escalation_handling' as const },
        ],
        answer_key: {
          correct_option_id: 'opt_am1c6r2n',
          per_option_rationales: {
            opt_am1c6r2n: 'Client tools always execute inside your harness.',
            opt_am1d1k4v: 'Claude cannot access your database directly.',
            opt_am1d2p8m: 'Tools execute on tool_use, not end_turn.',
            opt_am1d3w5x: 'The harness automates tool execution.',
          },
          explanation_summary: 'Your harness executes client-defined tools and returns tool_result blocks.',
          grading_source_refs: [
            { ref_type: 'doc_slug' as const, ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' as const },
          ],
        },
      },
      {
        item_id: 'item_af_mk_02',
        content_version: 1,
        slot_id: 'slot_af_mk_02',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'applied' as const,
        stem_markdown:
          'A carrier pickup tool fails with a temporary timeout during dispatch. How should the harness return that failure to Claude?',
        source_refs: [
          { ref_type: 'doc_slug' as const, ref_value: 'platform/handle-tool-calls', scope_constraint: 'standard' as const },
        ],
        teaching_steps: [
          { lesson_id: AF_SECOND_LESSON_ID, beat_id: 'beat_2_error_recovery_loop' },
        ],
        status: 'active' as const,
        options: [
          { option_id: 'opt_am2d1f3z', text_markdown: 'Omit the timed-out tool_result block so Claude retries automatically.', distractor_flaw_type: 'broken_error_or_escalation_handling' as const },
          { option_id: 'opt_am2c8w4q', text_markdown: 'Send a matching tool_result block with is_error: true and a clear timeout description.', distractor_flaw_type: null },
          { option_id: 'opt_am2d2h9c', text_markdown: 'Return an empty string with is_error omitted so the loop stays clean.', distractor_flaw_type: 'broken_error_or_escalation_handling' as const },
          { option_id: 'opt_am2d3r6b', text_markdown: 'Drop the previous assistant turn from messages and start over silently.', distractor_flaw_type: 'wrong_scope_or_precedence' as const },
        ],
        answer_key: {
          correct_option_id: 'opt_am2c8w4q',
          per_option_rationales: {
            opt_am2d1f3z: 'Every tool_use id needs a matching tool_result.',
            opt_am2c8w4q: 'Returning is_error: true lets Claude recover cleanly.',
            opt_am2d2h9c: 'Omitting is_error makes failure look like success.',
            opt_am2d3r6b: 'Dropping prior history loses context.',
          },
          explanation_summary: 'Always return a matching tool_result with is_error: true on tool errors.',
          grading_source_refs: [
            { ref_type: 'doc_slug' as const, ref_value: 'platform/handle-tool-calls', scope_constraint: 'standard' as const },
          ],
        },
      },
      {
        item_id: 'item_af_mk_03',
        content_version: 1,
        slot_id: 'slot_af_mk_03',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'applied' as const,
        stem_markdown:
          'How should the dispatch loop preserve message history across consecutive tool rounds?',
        source_refs: [
          { ref_type: 'doc_slug' as const, ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' as const },
        ],
        teaching_steps: [
          { lesson_id: SHARED_LESSON_ID, beat_id: 'beat_3_tool_result_feedback' },
        ],
        status: 'active' as const,
        options: [
          { option_id: 'opt_am3d1v2k', text_markdown: 'Send only the newest tool_result message because the API caches earlier turns automatically.', distractor_flaw_type: 'invented_or_misnamed_mechanic' as const },
          { option_id: 'opt_am3d2n5m', text_markdown: 'Keep only assistant prose text and remove tool_use blocks to save tokens.', distractor_flaw_type: 'wrong_scope_or_precedence' as const },
          { option_id: 'opt_am3c3j7p', text_markdown: 'Resend the full messages list including Claude full assistant content blocks and the matching user tool_result message.', distractor_flaw_type: null },
          { option_id: 'opt_am3d3q8t', text_markdown: 'Send each tool_result in an assistant-role message directly after the tool call.', distractor_flaw_type: 'invented_or_misnamed_mechanic' as const },
        ],
        answer_key: {
          correct_option_id: 'opt_am3c3j7p',
          per_option_rationales: {
            opt_am3d1v2k: 'The Claude API is stateless by default.',
            opt_am3d2n5m: 'Removing tool_use blocks breaks tool_result matching.',
            opt_am3c3j7p: 'Full history with unmodified assistant blocks and user tool_result blocks preserves state.',
            opt_am3d3q8t: 'Tool results belong in user-role messages.',
          },
          explanation_summary: 'Resend full prior history with unmodified assistant tool_use blocks and user tool_result blocks.',
          grading_source_refs: [
            { ref_type: 'doc_slug' as const, ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' as const },
          ],
        },
      },
      {
        item_id: 'item_af_mk_04',
        content_version: 1,
        slot_id: 'slot_af_mk_04',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'architectural' as const,
        stem_markdown:
          'Why should the dispatch harness inspect stop_reason rather than scanning reply prose for a finish marker?',
        source_refs: [
          { ref_type: 'doc_slug' as const, ref_value: 'platform/handling-stop-reasons', scope_constraint: 'standard' as const },
        ],
        teaching_steps: [
          { lesson_id: SHARED_LESSON_ID, beat_id: 'beat_2_stop_reason_branching' },
        ],
        status: 'active' as const,
        options: [
          { option_id: 'opt_am4d1x4w', text_markdown: 'Scanning prose works faster and catches truncated max_tokens replies automatically.', distractor_flaw_type: 'probabilistic_vs_deterministic' as const },
          { option_id: 'opt_am4d2b7y', text_markdown: 'stop_reason is optional metadata and is omitted whenever tools are enabled.', distractor_flaw_type: 'invented_or_misnamed_mechanic' as const },
          { option_id: 'opt_am4d3k9n', text_markdown: 'Prose markers are required by the API schema before end_turn can be emitted.', distractor_flaw_type: 'invented_or_misnamed_mechanic' as const },
          { option_id: 'opt_am4c5t9v', text_markdown: 'stop_reason provides an explicit API status tag distinguishing tool_use, end_turn, and cut-off max_tokens replies reliably.', distractor_flaw_type: null },
        ],
        answer_key: {
          correct_option_id: 'opt_am4c5t9v',
          per_option_rationales: {
            opt_am4d1x4w: 'Prose markers miss cut-off replies and false-trigger on quoted text.',
            opt_am4d2b7y: 'Every Messages API response carries stop_reason.',
            opt_am4d3k9n: 'No prose marker is required by the API.',
            opt_am4c5t9v: 'Branching on stop_reason is deterministic across tool_use, end_turn, and max_tokens.',
          },
          explanation_summary: 'Branch strictly on stop_reason instead of fragile text markers.',
          grading_source_refs: [
            { ref_type: 'doc_slug' as const, ref_value: 'platform/handling-stop-reasons', scope_constraint: 'standard' as const },
          ],
        },
      },
    ],
  };

  await fs.writeFile(
    path.join(dir, 'mock-exams/mock-1/scenario-1.yaml'),
    stringifyYaml(scenarioDoc),
    'utf8'
  );

  const mockManifest = {
    form_id: AF_MOCK_FORM_ID,
    stable_form_id: AF_MOCK_FORM_ID,
    form_kind: 'mock_exam',
    form_role: 'mock',
    title: 'Mock Exam 1',
    slug: AF_MOCK_FORM_ID,
    time_limit_seconds: 7200,
    display_order: 1,
    description: 'Scenario-based Architect Foundations mock exam fixture.',
    scenarios: [scenarioDoc],
  };
  await fs.writeFile(
    path.join(dir, 'mock-exams/mock-1/manifest.yaml'),
    stringifyYaml({
      form_id: mockManifest.form_id,
      stable_form_id: mockManifest.stable_form_id,
      form_kind: mockManifest.form_kind,
      form_role: mockManifest.form_role,
      title: mockManifest.title,
      slug: mockManifest.slug,
      time_limit_seconds: mockManifest.time_limit_seconds,
      display_order: mockManifest.display_order,
      description: mockManifest.description,
      scenarios: ['scenario-1.yaml'],
    }),
    'utf8'
  );

  // Release manifest
  const manifest = {
    schema_version: 1,
    version_label: params.versionLabel,
    pinecone_namespace: params.namespace,
    corpus_version: '2026-12-30',
    syllabus: 'syllabus.yaml',
    lessons: [lesson1RelPath, lesson2RelPath],
    widget_assets: allAssetRelPaths,
    topic_tests: ['topic-tests/tt-1-1-end.yaml'],
    mock_exams: ['mock-exams/mock-1/manifest.yaml'],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');

  // Write placeholder approvals first, then load to compute exact canonical hashes!
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );
  const loadedForHash = await loadContentRelease({ dir, requireApprovals: false });
  const approvals: ApprovalsLedgerDocument['approvals'] = [];
  for (const lb of loadedForHash.lessons) {
    approvals.push({
      target_type: 'lesson',
      target_id: lb.lesson.lesson_id,
      content_sha256: computeLessonBundleSha256(
        lb.lesson,
        lb.assets.map((a) => a.asset)
      ),
      approved_by: 'journey-suite@introspect.test',
      approved_at: '2026-12-30T00:00:00Z',
      adjudications: [],
    });
  }
  for (const tt of loadedForHash.topicTests) {
    for (const item of tt.items) {
      approvals.push({
        target_type: 'item',
        target_id: item.item_id,
        content_sha256: computeItemContentSha256(item),
        approved_by: 'journey-suite@introspect.test',
        approved_at: '2026-12-30T00:00:00Z',
        adjudications: [],
      });
    }
  }
  for (const mk of loadedForHash.mockExams) {
    for (const sc of mk.scenarios ?? []) {
      approvals.push({
        target_type: 'scenario',
        target_id: sc.scenario_id,
        content_sha256: computeScenarioContentSha256(sc),
        approved_by: 'journey-suite@introspect.test',
        approved_at: '2026-12-30T00:00:00Z',
        adjudications: [],
      });
      for (const item of sc.items) {
        approvals.push({
          target_type: 'item',
          target_id: item.item_id,
          content_sha256: computeItemContentSha256(item),
          approved_by: 'journey-suite@introspect.test',
          approved_at: '2026-12-30T00:00:00Z',
          adjudications: [],
        });
      }
    }
  }
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals }),
    'utf8'
  );

  return dir;
}

/**
 * Snapshots all 20 learner-state Postgres tables for a given learner in canonical JSON form
 * so before/after diffs detect even a single-column mutation.
 */
async function snapshotLearnerStateTables(
  pool: Pool,
  learnerId: string
): Promise<Record<LearnerStateTableName, Array<Record<string, unknown>>>> {
  const normalizeRows = (rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    JSON.parse(JSON.stringify(rows)) as Array<Record<string, unknown>>;

  const queries: Record<LearnerStateTableName, { sql: string; params: unknown[] }> = {
    learners: {
      sql: `SELECT * FROM learners WHERE id = $1 ORDER BY id ASC`,
      params: [learnerId],
    },
    lesson_progress: {
      sql: `SELECT * FROM lesson_progress WHERE learner_id = $1 ORDER BY lesson_id ASC`,
      params: [learnerId],
    },
    tutor_sessions: {
      sql: `SELECT * FROM tutor_sessions WHERE learner_id = $1 ORDER BY id ASC`,
      params: [learnerId],
    },
    surfaces: {
      sql: `SELECT s.* FROM surfaces s
              JOIN tutor_sessions ts ON ts.id = s.session_id
             WHERE ts.learner_id = $1
             ORDER BY s.session_id ASC, s.surface_id ASC`,
      params: [learnerId],
    },
    submissions: {
      sql: `SELECT sub.* FROM submissions sub
              JOIN tutor_sessions ts ON ts.id = sub.session_id
             WHERE ts.learner_id = $1
             ORDER BY sub.session_id ASC, sub.submission_id ASC`,
      params: [learnerId],
    },
    turns: {
      sql: `SELECT * FROM turns WHERE learner_id = $1 ORDER BY created_at ASC, id ASC`,
      params: [learnerId],
    },
    messages: {
      sql: `SELECT m.* FROM messages m
              JOIN tutor_sessions ts ON ts.id = m.session_id
             WHERE ts.learner_id = $1
             ORDER BY m.session_id ASC, m.seq ASC`,
      params: [learnerId],
    },
    citations: {
      sql: `SELECT c.* FROM citations c
              JOIN tutor_sessions ts ON ts.id = c.session_id
             WHERE ts.learner_id = $1
             ORDER BY c.session_id ASC, c.citation_index ASC`,
      params: [learnerId],
    },
    attempts: {
      sql: `SELECT * FROM attempts WHERE learner_id = $1 ORDER BY started_at ASC, id ASC`,
      params: [learnerId],
    },
    attempt_items: {
      sql: `SELECT ai.* FROM attempt_items ai
              JOIN attempts a ON a.id = ai.attempt_id
             WHERE a.learner_id = $1
             ORDER BY ai.attempt_id ASC, ai.item_position ASC`,
      params: [learnerId],
    },
    responses: {
      sql: `SELECT r.* FROM responses r
              JOIN attempts a ON a.id = r.attempt_id
             WHERE a.learner_id = $1
             ORDER BY r.attempt_id ASC, r.item_position ASC`,
      params: [learnerId],
    },
    attempt_outcomes: {
      sql: `SELECT * FROM attempt_outcomes WHERE learner_id = $1 ORDER BY graded_at ASC, attempt_id ASC`,
      params: [learnerId],
    },
    attempt_outcome_items: {
      sql: `SELECT aoi.* FROM attempt_outcome_items aoi
              JOIN attempt_outcomes ao ON ao.attempt_id = aoi.attempt_id
             WHERE ao.learner_id = $1
             ORDER BY aoi.attempt_id ASC, aoi.item_position ASC`,
      params: [learnerId],
    },
    mock_results: {
      sql: `SELECT * FROM mock_results WHERE learner_id = $1 ORDER BY recorded_at ASC, attempt_id ASC`,
      params: [learnerId],
    },
    review_flags: {
      sql: `SELECT * FROM review_flags WHERE learner_id = $1 ORDER BY task_statement_id ASC`,
      params: [learnerId],
    },
    fix_rounds: {
      sql: `SELECT * FROM fix_rounds WHERE learner_id = $1 ORDER BY created_at ASC, id ASC`,
      params: [learnerId],
    },
    recall_items: {
      sql: `SELECT * FROM recall_items WHERE learner_id = $1 ORDER BY lesson_id ASC, beat_id ASC, id ASC`,
      params: [learnerId],
    },
    recall_finished_lessons: {
      sql: `SELECT * FROM recall_finished_lessons WHERE learner_id = $1 ORDER BY lesson_id ASC`,
      params: [learnerId],
    },
    recall_daily_sessions: {
      sql: `SELECT * FROM recall_daily_sessions WHERE learner_id = $1 ORDER BY local_date ASC, exam_id ASC, id ASC`,
      params: [learnerId],
    },
    recall_learner_settings: {
      sql: `SELECT * FROM recall_learner_settings WHERE learner_id = $1 ORDER BY learner_id ASC`,
      params: [learnerId],
    },
  };

  const out = {} as Record<LearnerStateTableName, Array<Record<string, unknown>>>;
  for (const table of LEARNER_STATE_TABLES) {
    const res = await pool.query<Record<string, unknown>>(
      queries[table].sql,
      queries[table].params
    );
    out[table] = normalizeRows(res.rows);
  }
  return out;
}

/**
 * Helper: completes a full assessment attempt through the real API routes, answering
 * items in `wrongItemIds` with a wrong option and all other items with the correct option.
 */
async function runAssessmentAttemptViaApi(params: {
  formId: string;
  token: string;
  correctByItemId: Record<string, string>;
  wrongItemIds?: ReadonlySet<string>;
  clock: MutableTestClock;
}): Promise<{ attemptId: string; detail: ActiveAttemptDetailDTO; results: AttemptResultsDTO }> {
  const startRes = await assessmentStartPost(
    makeAuthPost(`/api/assessments/${encodeURIComponent(params.formId)}/start`, {}, params.token),
    { params: Promise.resolve({ formId: params.formId }) }
  );
  expect(startRes.status).toBe(201);
  const started = (await startRes.json()) as { attemptId: string };

  const getRes = await attemptGet(
    makeAuthGet(`/api/attempts/${encodeURIComponent(started.attemptId)}`, params.token),
    { params: Promise.resolve({ attemptId: started.attemptId }) }
  );
  expect(getRes.status).toBe(200);
  const detail = (await getRes.json()) as ActiveAttemptDetailDTO;

  for (const item of detail.items) {
    const correctOptId = params.correctByItemId[item.itemId];
    expect(correctOptId, `correct option for ${item.itemId}`).toBeTruthy();
    const shouldMiss = params.wrongItemIds?.has(item.itemId) ?? false;
    const chosenOption = shouldMiss
      ? item.options.find((o) => o.optionId !== correctOptId)!
      : item.options.find((o) => o.optionId === correctOptId)!;
    expect(chosenOption, `chosen option for ${item.itemId}`).toBeTruthy();

    params.clock.advanceMs(2_000);
    const putRes = await responsePut(
      makeAuthPut(
        `/api/attempts/${encodeURIComponent(started.attemptId)}/responses/${item.itemPosition}`,
        { selectedOptionId: chosenOption.optionId, sequenceRev: 1 },
        params.token
      ),
      {
        params: Promise.resolve({
          attemptId: started.attemptId,
          itemPosition: String(item.itemPosition),
        }),
      }
    );
    expect(putRes.status).toBe(200);
  }

  params.clock.advanceMs(5_000);
  const submitRes = await attemptSubmitPost(
    makeAuthPost(
      `/api/attempts/${encodeURIComponent(started.attemptId)}/submit`,
      {},
      params.token
    ),
    { params: Promise.resolve({ attemptId: started.attemptId }) }
  );
  expect(submitRes.status).toBe(200);

  const resultsRes = await attemptResultsGet(
    makeAuthGet(`/api/attempts/${encodeURIComponent(started.attemptId)}/results`, params.token),
    { params: Promise.resolve({ attemptId: started.attemptId }) }
  );
  expect(resultsRes.status).toBe(200);
  const results = (await resultsRes.json()) as AttemptResultsDTO;

  return { attemptId: started.attemptId, detail, results };
}

/**
 * Helper: submits a quiz answer via real `POST /api/a2ui/rpc` for a concept_check surface.
 */
async function submitQuizAnswerViaRpc(params: {
  sessionId: string;
  surfaceId: string;
  optionId: string;
  exam: string;
  token: string;
  submissionId?: string;
}): Promise<Record<string, unknown>> {
  const res = await a2uiRpcPost(
    makeAuthPost(
      '/api/a2ui/rpc',
      {
        sessionId: params.sessionId,
        surfaceId: params.surfaceId,
        submissionId: params.submissionId ?? `sub_${crypto.randomUUID().slice(0, 12)}`,
        fn: 'checkConceptAnswer',
        args: { selectedOptionIds: [params.optionId] },
        exam: params.exam,
      },
      params.token
    )
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

/**
 * Helper: sends one Tutor message through real `POST /api/tutor` with our fake LithosAI transport
 * and waits for the full SSE stream to finish committing.
 */
async function sendTutorTurnViaApi(params: {
  sessionId: string;
  text: string;
  token: string;
  exam?: string;
  beatIndex?: number;
  beatId?: string;
  lessonView?: 'step' | 'quiz';
  focusItemPosition?: number;
}): Promise<{ status: number; sseText: string }> {
  const payload: Record<string, unknown> = {
    sessionId: params.sessionId,
    logicalTurnId: `lt_${crypto.randomUUID().slice(0, 12)}`,
    messages: [
      {
        id: `usr_${crypto.randomUUID().slice(0, 8)}`,
        role: 'user',
        parts: [{ type: 'text', text: params.text }],
      },
    ],
  };
  if (params.exam) payload.exam = params.exam;
  if (params.beatIndex !== undefined) payload.beatIndex = params.beatIndex;
  if (params.beatId) payload.beatId = params.beatId;
  if (params.lessonView) payload.lessonView = params.lessonView;
  if (params.focusItemPosition !== undefined) payload.focusItemPosition = params.focusItemPosition;

  const res = await tutorPost(makeAuthPost('/api/tutor', payload, params.token));
  const sseText = await res.text();
  return { status: res.status, sseText };
}

async function expectSsrNotFound(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
    throw new Error('Expected SSR page to invoke notFound()');
  } catch (err) {
    expect(err).toBeInstanceOf(NotFoundSignal);
  }
}

async function expectSsrRedirect(fn: () => Promise<unknown>, expectedLocation: string): Promise<void> {
  try {
    await fn();
    throw new Error(`Expected SSR page to redirect to "${expectedLocation}"`);
  } catch (err) {
    expect(err).toBeInstanceOf(RedirectSignal);
    expect((err as RedirectSignal).location).toBe(expectedLocation);
  }
}

describe('demo-f mixed-exam integration journey on local Postgres (#214)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let tempRoot: string;
  let ccarfDirV1: string;
  let pineconeAdapter: PineconeTestAdapter;
  let demoFingerprints: SampleQuestionFingerprint[];
  let clock: MutableTestClock;

  const capturedLithosRequests: CapturedLithosRequest[] = [];
  let nextFakeTutorReply = 'Branch on `stop_reason` in your loop harness [1].';

  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    INTROSPECT_ENABLE_TEST_EXAMS: process.env.INTROSPECT_ENABLE_TEST_EXAMS,
    LITHOSAI_API_KEY: process.env.LITHOSAI_API_KEY,
  };

  beforeAll(async () => {
    process.env.INTROSPECT_ENABLE_TEST_EXAMS = 'true';
    process.env.LITHOSAI_API_KEY = 'test-fake-lithos-key-no-network';
    expect(isTestExamEnvironment()).toBe(true);

    db = await createIsolatedTestDatabase('demo_f_mixed_exam_journey_214');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await closeDbPools();
    await runMigrations({ connectionString: db.connectionString });

    pool = await getDbPool();

    // Temporary test-DB workaround until #219 ships migration 0037:
    // Drop ONLY the 3 legacy single-exam keys inside this isolated local Postgres test DB so
    // concurrent Architect Foundations and demo-f Fix Rounds and daily sets run together.
    await pool.query(`
      DROP INDEX IF EXISTS fix_rounds_one_open_per_learner_idx;
      DROP INDEX IF EXISTS uq_tutor_sessions_learner_recall_date;
      ALTER TABLE recall_daily_sessions
        DROP CONSTRAINT IF EXISTS recall_daily_sessions_learner_id_local_date_key;
    `);

    clock = createMutableClock('2026-12-30T14:00:00Z');
    setServerClock(clock);
    setDeterministicShuffleForTests(true);

    pineconeAdapter = createNamespaceAwareLocalPineconeAdapter();
    setPineconeAdapter(pineconeAdapter);

    // Fake LithosAI transport: ZERO paid API calls, captures every prompt, message, and tool
    setLithosAdapter({
      fetch: async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const rawBody = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(rawBody) as Record<string, unknown>;
        const messages = Array.isArray(parsed.messages)
          ? (parsed.messages as Array<{ role: string; content: unknown }>)
          : [];
        const systemMessages = messages
          .filter((m) => m.role === 'system')
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
        const tools = Array.isArray(parsed.tools)
          ? (parsed.tools as Array<{ function?: { name?: string }; name?: string }>)
          : [];
        const toolNames = tools
          .map((t) => t.function?.name ?? t.name ?? '')
          .filter((n): n is string => n.length > 0);
        capturedLithosRequests.push({
          url,
          body: parsed,
          systemPrompt: systemMessages.join('\n\n'),
          messages,
          toolNames,
        });
        return makeTextSse(nextFakeTutorReply);
      },
    });

    demoFingerprints = buildRuntimeDemoFSampleFingerprints();
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-214-journey-'));
    ccarfDirV1 = await buildTempCcarFReleaseDir({
      rootDir: path.join(tempRoot, 'ccar-f-v1'),
      versionLabel: 'ccar-f-journey-v1',
      namespace: CCARF_NS_V1,
    });

    // Publish & activate Architect Foundations (`ccar-f`, row 1)
    const ccarfPub = await publishRelease({
      dir: ccarfDirV1,
      exam: 'ccar-f',
      releaseId: CCARF_REL_V1,
      namespace: CCARF_NS_V1,
      releaseProfile: 'fixture_slice',
      withStepSources: true,
      pineconeAdapter,
      goldenQueries: CCARF_SUBSET_GOLDEN_QUERIES,
      enforceLatencyGate: false,
      databaseUrl: db.connectionString,
      actor: 'journey-suite',
    });
    expect(ccarfPub.ok).toBe(true);
    expect(ccarfPub.examId).toBe('ccar-f');

    const ccarfAct = await activateRelease({
      exam: 'ccar-f',
      releaseId: CCARF_REL_V1,
      namespace: CCARF_NS_V1,
      releaseProfile: 'fixture_slice',
      pineconeAdapter,
      goldenQueries: CCARF_SUBSET_GOLDEN_QUERIES,
      enforceLatencyGate: false,
      databaseUrl: db.connectionString,
      actor: 'journey-suite',
      reason: 'initial AF subset for #214 journey suite',
    });
    expect(ccarfAct.ok).toBe(true);

    // Publish & activate `demo-f` from content/fixtures/demo-f (`hidden_course`, row 90, live_since NULL)
    const demofPub = await publishRelease({
      dir: DEMO_F_FIXTURE_DIR,
      exam: 'demo-f',
      releaseId: DEMOF_REL_V1,
      namespace: DEMOF_NS_V1,
      releaseProfile: 'hidden_course',
      sampleFingerprints: demoFingerprints,
      pineconeAdapter,
      enforceLatencyGate: false,
      databaseUrl: db.connectionString,
      actor: 'journey-suite',
    });
    expect(demofPub.ok).toBe(true);
    expect(demofPub.examId).toBe('demo-f');

    const demofAct = await activateRelease({
      exam: 'demo-f',
      releaseId: DEMOF_REL_V1,
      namespace: DEMOF_NS_V1,
      releaseProfile: 'hidden_course',
      sampleFingerprints: demoFingerprints,
      pineconeAdapter,
      enforceLatencyGate: false,
      databaseUrl: db.connectionString,
      actor: 'journey-suite',
      reason: 'initial demo-f hidden release for #214 journey suite',
    });
    expect(demofAct.ok).toBe(true);
    expect(demofAct.liveSince).toBeNull();

    clearImmutableReleaseCachesForTests(pool);
  }, 120_000);

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.DATABASE_URL_UNPOOLED === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    if (prevEnv.INTROSPECT_ENABLE_TEST_EXAMS === undefined) {
      delete process.env.INTROSPECT_ENABLE_TEST_EXAMS;
    } else {
      process.env.INTROSPECT_ENABLE_TEST_EXAMS = prevEnv.INTROSPECT_ENABLE_TEST_EXAMS;
    }
    if (prevEnv.LITHOSAI_API_KEY === undefined) {
      delete process.env.LITHOSAI_API_KEY;
    } else {
      process.env.LITHOSAI_API_KEY = prevEnv.LITHOSAI_API_KEY;
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
    if (db) {
      await db.drop();
    }
  }, 60_000);

  // ==========================================================================
  // PART 1: Visibility
  // ==========================================================================
  describe('Part 1: Hidden-course visibility (visitors, ordinary accounts, and owner preview)', () => {
    it('returns 404 on demo-f-owned routes/APIs, ignores ?exam=demo-f on multi-exam routes & Shared Lessons for visitors/ordinary accounts, and opens everything for can_open_hidden_courses', async () => {
      // Confirm active_release rows: row 1 is ccar-f, row 90 is demo-f with live_since IS NULL
      const activeRes = await pool.query<{
        singleton_id: number;
        exam_id: string;
        content_release_id: string;
        live_since: Date | null;
      }>(`SELECT singleton_id, exam_id, content_release_id, live_since FROM active_release ORDER BY singleton_id ASC`);
      expect(activeRes.rows).toEqual([
        expect.objectContaining({
          singleton_id: 1,
          exam_id: 'ccar-f',
          content_release_id: CCARF_REL_V1,
        }),
        expect.objectContaining({
          singleton_id: 90,
          exam_id: 'demo-f',
          content_release_id: DEMOF_REL_V1,
          live_since: null,
        }),
      ]);

      const ordinary = await upsertLearnerByWorkOsUserId(
        'wos_214_p1_ordinary',
        'ordinary-p1@example.com'
      );
      const owner = await upsertLearnerByWorkOsUserId(
        'wos_214_p1_owner',
        'owner-p1@example.com'
      );
      const previewRes = await setPreviewAccess({
        email: 'owner-p1@example.com',
        enabled: true,
        databaseUrl: db.connectionString,
      });
      expect(previewRes.canOpenHiddenCourses).toBe(true);

      const ordinaryToken = mintLongSessionToken({
        workosUserId: ordinary.workosUserId,
        email: ordinary.email,
      });
      const ownerToken = mintLongSessionToken({
        workosUserId: owner.workosUserId,
        email: owner.email,
      });

      const ordinarySsr: MockSsrLearner = {
        learnerId: ordinary.id,
        workosUserId: ordinary.workosUserId,
        userId: ordinary.workosUserId,
        email: ordinary.email,
        authMethod: 'cookie',
        sessionId: 'sess_p1_ord',
        isGuest: false,
        canOpenHiddenCourses: false,
        chosenExamId: null,
      };
      const ownerSsr: MockSsrLearner = {
        learnerId: owner.id,
        workosUserId: owner.workosUserId,
        userId: owner.workosUserId,
        email: owner.email,
        authMethod: 'cookie',
        sessionId: 'sess_p1_owner',
        isGuest: false,
        canOpenHiddenCourses: true,
        chosenExamId: null,
      };

      // --- 1A. Visitor (unauthenticated / guest) ---
      ssrHoisted.currentLearner = null;
      // Shared lesson SSR ignores ?exam=demo-f for visitors -> resolves ccar-f
      const visitorSharedHtml = renderToStaticMarkup(
        await LessonPage({
          params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
          searchParams: Promise.resolve({ exam: 'demo-f' }),
        })
      );
      expect(visitorSharedHtml).toContain(`data-lesson-id="${SHARED_LESSON_ID}"`);
      expect(visitorSharedHtml).toContain('data-exam="ccar-f"');

      // Visitor minting guest session on Shared Lesson with ?exam=demo-f ignores demo-f -> resolves ccar-f
      const guestReq = new Request(
        `${APP_ORIGIN}/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`,
        {
          method: 'POST',
          headers: { origin: APP_ORIGIN, 'x-forwarded-for': '203.0.113.214' },
        }
      );
      const guestSessionRes = await lessonSessionPost(guestReq);
      expect(guestSessionRes.status).toBe(200);
      const guestSessionBody = (await guestSessionRes.json()) as {
        lessonId: string;
        topicId: string;
        pinnedContentReleaseId: string;
      };
      expect(guestSessionBody.lessonId).toBe(SHARED_LESSON_ID);
      expect(guestSessionBody.topicId).toBe('topic-1-1');
      expect(guestSessionBody.pinnedContentReleaseId).toBe(CCARF_REL_V1);

      // Guest trying demo-f-owned lesson API is blocked (401 guest restriction) and requireExam is null
      const guestCreated = await createGuestLearnerWithIpLimit({
        request: new Request(`${APP_ORIGIN}/api/lesson/session`, {
          headers: { 'x-forwarded-for': '203.0.113.215' },
        }),
        pool,
      });
      expect(guestCreated.ok).toBe(true);
      if (guestCreated.ok) {
        expect(await requireExam(guestCreated.learner, { exam: 'demo-f' }, pool)).toBeNull();
        expect(
          await requireExam(guestCreated.learner, { lessonId: DEMOF_OWN_LESSON_ID }, pool)
        ).toBeNull();
        const guestOwnLessonRes = await lessonSessionGet(
          new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_OWN_LESSON_ID}`, {
            headers: { cookie: guestCookieHeader(guestCreated.token) },
          })
        );
        expect([401, 404]).toContain(guestOwnLessonRes.status);
      }

      // --- 1B. Ordinary signed-in account (`can_open_hidden_courses = false`) ---
      ssrHoisted.currentLearner = ordinarySsr;

      // 404 on demo-f-owned APIs & non-shared APIs
      expect(
        (await courseHomeGet(makeAuthGet('/api/course/home?exam=demo-f', ordinaryToken))).status
      ).toBe(404);
      expect(
        (
          await topicDetailGet(
            makeAuthGet(`/api/course/topics/${DEMOF_TOPIC_ALPHA}`, ordinaryToken),
            { params: Promise.resolve({ topicId: DEMOF_TOPIC_ALPHA }) }
          )
        ).status
      ).toBe(404);
      expect(
        (await mocksIndexGet(makeAuthGet('/api/mocks?exam=demo-f', ordinaryToken))).status
      ).toBe(404);
      expect(
        (
          await mockBriefingGet(makeAuthGet(`/api/mocks/${DEMOF_MOCK_FORM_ID}`, ordinaryToken), {
            params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }),
          })
        ).status
      ).toBe(404);
      expect(
        (
          await assessmentBriefingGet(
            makeAuthGet(`/api/assessments/${DEMOF_TT_FORM_ID}/briefing`, ordinaryToken),
            { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
          )
        ).status
      ).toBe(404);
      expect(
        (
          await assessmentStartPost(
            makeAuthPost(`/api/assessments/${DEMOF_TT_FORM_ID}/start`, {}, ordinaryToken),
            { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
          )
        ).status
      ).toBe(404);
      expect(
        (
          await lessonSessionGet(
            makeAuthGet(`/api/lesson/session?lessonId=${DEMOF_OWN_LESSON_ID}`, ordinaryToken)
          )
        ).status
      ).toBe(404);
      expect(
        (await recallSessionGet(makeAuthGet('/api/recall/session?exam=demo-f', ordinaryToken)))
          .status
      ).toBe(404);
      expect(
        (await recallSkipPost(makeAuthPost('/api/recall/skip', { exam: 'demo-f' }, ordinaryToken)))
          .status
      ).toBe(404);

      // 404 on demo-f-owned SSR pages
      await expectSsrNotFound(() =>
        TopicDetailPage({ params: Promise.resolve({ topicId: DEMOF_TOPIC_ALPHA }) })
      );
      await expectSsrNotFound(() =>
        MockExamBriefingPage({ params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }) })
      );
      await expectSsrNotFound(() =>
        TopicTestBriefingPage({
          params: Promise.resolve({ topicId: DEMOF_TOPIC_ALPHA, formId: DEMOF_TT_FORM_ID }),
        })
      );
      await expectSsrNotFound(() =>
        LessonPage({
          params: Promise.resolve({ lessonId: DEMOF_OWN_LESSON_ID }),
          searchParams: Promise.resolve({}),
        })
      );

      // Ignored ?exam=demo-f on multi-exam SSR routes (/course, /mocks, /questions) & Shared Lesson
      const ordCourseHtml = renderToStaticMarkup(
        await CourseHomePage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(ordCourseHtml).toContain('data-exam-id="ccar-f"');
      expect(ordCourseHtml).toContain(`data-release-id="${CCARF_REL_V1}"`);

      const ordMocksHtml = renderToStaticMarkup(
        await MockExamsIndexPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(ordMocksHtml).toContain(`data-release-id="${CCARF_REL_V1}"`);
      expect(ordMocksHtml).not.toContain(DEMOF_MOCK_FORM_ID);

      // /questions?exam=demo-f ignores hidden demo-f and redirects to bare /course (1 open course)
      await expectSsrRedirect(
        () => RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) }),
        '/course'
      );

      // Shared Lesson SSR & API ignore ?exam=demo-f for ordinary accounts -> resolves ccar-f
      const ordSharedHtml = renderToStaticMarkup(
        await LessonPage({
          params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
          searchParams: Promise.resolve({ exam: 'demo-f' }),
        })
      );
      expect(ordSharedHtml).toContain('data-exam="ccar-f"');

      const ordSharedApiRes = await lessonSessionGet(
        makeAuthGet(
          `/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`,
          ordinaryToken
        )
      );
      expect(ordSharedApiRes.status).toBe(200);
      const ordSharedApiBody = (await ordSharedApiRes.json()) as {
        topicId: string;
      };
      expect(ordSharedApiBody.topicId).toBe('topic-1-1');

      // --- 1C. Owner account (`can_open_hidden_courses = true`) ---
      ssrHoisted.currentLearner = ownerSsr;

      const ownerCourseRes = await courseHomeGet(
        makeAuthGet('/api/course/home?exam=demo-f', ownerToken)
      );
      expect(ownerCourseRes.status).toBe(200);
      const ownerCourseBody = (await ownerCourseRes.json()) as CourseHomeDTO;
      expect(ownerCourseBody.contentReleaseId).toBe(DEMOF_REL_V1);

      expect(
        (
          await topicDetailGet(
            makeAuthGet(`/api/course/topics/${DEMOF_TOPIC_ALPHA}`, ownerToken),
            { params: Promise.resolve({ topicId: DEMOF_TOPIC_ALPHA }) }
          )
        ).status
      ).toBe(200);
      expect(
        (await mocksIndexGet(makeAuthGet('/api/mocks?exam=demo-f', ownerToken))).status
      ).toBe(200);
      expect(
        (
          await mockBriefingGet(makeAuthGet(`/api/mocks/${DEMOF_MOCK_FORM_ID}`, ownerToken), {
            params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }),
          })
        ).status
      ).toBe(200);
      expect(
        (
          await assessmentBriefingGet(
            makeAuthGet(`/api/assessments/${DEMOF_TT_FORM_ID}/briefing`, ownerToken),
            { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
          )
        ).status
      ).toBe(200);
      expect(
        (
          await lessonSessionGet(
            makeAuthGet(`/api/lesson/session?lessonId=${DEMOF_OWN_LESSON_ID}`, ownerToken)
          )
        ).status
      ).toBe(200);

      // Owner SSR pages open cleanly for demo-f
      const ownerCourseHtml = renderToStaticMarkup(
        await CourseHomePage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(ownerCourseHtml).toContain('data-exam-id="demo-f"');
      expect(ownerCourseHtml).toContain(`data-release-id="${DEMOF_REL_V1}"`);

      const ownerSharedHtml = renderToStaticMarkup(
        await LessonPage({
          params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
          searchParams: Promise.resolve({ exam: 'demo-f' }),
        })
      );
      expect(ownerSharedHtml).toContain('data-exam="demo-f"');

      const ownerTopicHtml = renderToStaticMarkup(
        await TopicDetailPage({ params: Promise.resolve({ topicId: DEMOF_TOPIC_ALPHA }) })
      );
      expect(ownerTopicHtml).toContain(`data-topic-id="${DEMOF_TOPIC_ALPHA}"`);
      expect(ownerTopicHtml).toContain('data-domain-id="demof-d3"');
    }, 60_000);
  });

  // ==========================================================================
  // PART 2: End-to-end demo-f walk + learnerLabel & plainLine DTO wiring
  // ==========================================================================
  describe('Part 2: End-to-end demo-f walk, learnerLabel/plainLine DTOs, 8-domain flat mock, and scenario-free Debrief', () => {
    it('walks Lesson 1 of 2 (demof-d3) -> demof-tt-1 -> Lesson 2 of 2 (demof-d1) -> flat demof-mock-1 -> scenario-free Debrief & reprojection', async () => {
      const demoContract = getExamContract('demo-f', '1.0');
      const expectedLabelByTs = new Map(
        demoContract.taskStatements.map((ts) => [ts.taskStatementId, ts.learner_label ?? ''])
      );
      const expectedPlainByDomain = new Map(
        demoContract.examDomains.map((d) => [d.domainId, d.plainLabel])
      );

      // Verify CourseOutlineDTO Task Statements carry learnerLabel for demo-f and null/undefined for ccar-f
      const [demoOutline, afOutline] = await Promise.all([
        getCourseOutline(pool, DEMOF_REL_V1, 'demo-f'),
        getCourseOutline(pool, CCARF_REL_V1, 'ccar-f'),
      ]);
      expect(demoOutline).not.toBeNull();
      expect(afOutline).not.toBeNull();
      expect(demoOutline!.examDomains.map((d) => d.domainId)).toEqual([
        'demof-d1',
        'demof-d2',
        'demof-d3',
        'demof-d4',
        'demof-d5',
        'demof-d6',
        'demof-d7',
        'demof-d8',
      ]);
      for (const dom of demoOutline!.examDomains) {
        for (const ts of dom.taskStatements) {
          expect(ts.learnerLabel).toBe(expectedLabelByTs.get(ts.taskStatementId));
        }
      }
      for (const dom of afOutline!.examDomains) {
        for (const ts of dom.taskStatements) {
          expect(ts.learnerLabel ?? null).toBeNull();
        }
      }

      const learner = await upsertLearnerByWorkOsUserId(
        'wos_214_p2_owner',
        'owner-p2@example.com'
      );
      await setPreviewAccess({
        email: 'owner-p2@example.com',
        enabled: true,
        databaseUrl: db.connectionString,
      });
      const token = mintLongSessionToken({
        workosUserId: learner.workosUserId,
        email: learner.email,
      });

      // 2A. Initial demo-f Course home: cross-area study order puts topic-1-1-lesson-1 (in demof-d3) as Lesson 1 of 2
      const home1Res = await courseHomeGet(makeAuthGet('/api/course/home?exam=demo-f', token));
      expect(home1Res.status).toBe(200);
      const home1 = (await home1Res.json()) as CourseHomeDTO;
      expect(home1.examDomains).toHaveLength(8);
      expect(home1.examDomains.map((d) => d.domainId)).toEqual([
        'demof-d1',
        'demof-d2',
        'demof-d3',
        'demof-d4',
        'demof-d5',
        'demof-d6',
        'demof-d7',
        'demof-d8',
      ]);
      for (const dom of home1.examDomains) {
        expect(dom.plainLine).toBe(expectedPlainByDomain.get(dom.domainId));
      }
      expect(home1.primaryAction.lessonId).toBe(SHARED_LESSON_ID);
      expect(home1.primaryAction.description).toContain('Lesson 1 of 2');

      // 2B. Topic detail for demof-topic-alpha: examDomain.plainLine & taskStatements.learnerLabel
      const topicAlphaRes = await topicDetailGet(
        makeAuthGet(`/api/course/topics/${DEMOF_TOPIC_ALPHA}`, token),
        { params: Promise.resolve({ topicId: DEMOF_TOPIC_ALPHA }) }
      );
      expect(topicAlphaRes.status).toBe(200);
      const topicAlpha = (await topicAlphaRes.json()) as TopicDetailDTO;
      expect(topicAlpha.examDomain.domainId).toBe('demof-d3');
      expect(topicAlpha.examDomain.plainLine).toBe(expectedPlainByDomain.get('demof-d3'));
      expect(topicAlpha.taskStatements).toHaveLength(1);
      expect(topicAlpha.taskStatements[0].taskStatementId).toBe('demof-ts-3');
      expect(topicAlpha.taskStatements[0].learnerLabel).toBe(expectedLabelByTs.get('demof-ts-3'));

      // Verify AF topic detail keeps learnerLabel unset
      const afTopicRes = await topicDetailGet(
        makeAuthGet('/api/course/topics/topic-1-1', token),
        { params: Promise.resolve({ topicId: 'topic-1-1' }) }
      );
      expect(afTopicRes.status).toBe(200);
      const afTopic = (await afTopicRes.json()) as TopicDetailDTO;
      expect(afTopic.taskStatements[0].learnerLabel ?? null).toBeNull();

      // 2C. Walk Lesson 1 of 2 (`topic-1-1-lesson-1` in demof-d3) and verify all 5 shared-lesson replacements
      const l1OpenRes = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`, token)
      );
      expect(l1OpenRes.status).toBe(200);
      const l1Session = (await l1OpenRes.json()) as {
        sessionId: string;
        lessonId: string;
        topicId: string;
        nextStep?: { kind: string; formId?: string } | null;
        beats: Array<{
          beatId: string;
          learner?: { explain?: string; starters?: string[] };
        }>;
        quizQuestions: Array<{ assetId: string; surfaceId: string }>;
      };
      expect(l1Session.topicId).toBe(DEMOF_TOPIC_ALPHA);

      // Check Step 2 learner-facing replacements (this_exam_says, leave_out, starter)
      const beat2 = l1Session.beats.find((b) => b.beatId === 'beat_2_stop_reason_branching')!;
      expect(beat2.learner?.explain).toContain(
        'Demo – Foundations covers `tool_use`, `end_turn`, and `max_tokens` as core `stop_reason` signals for lending-service loops.'
      );
      expect(beat2.learner?.explain).not.toContain(' (the exam says *deterministic*)');
      expect(beat2.learner?.starters).toContain(
        'How should the library lending loop handle max_tokens?'
      );
      expect(beat2.learner?.starters).not.toContain('What other stop_reason values exist?');

      // Advance Steps 1..4 (completing beats 0, 1, 2 -> lands on beat 3) -> start quiz -> answer all 3 quiz questions -> complete Lesson 1
      for (const beatIndex of [0, 1, 2]) {
        const adv = await lessonProgressPost(
          makeAuthPost(
            '/api/lesson/progress',
            { sessionId: l1Session.sessionId, action: 'advance_beat', beatIndex, exam: 'demo-f' },
            token
          )
        );
        expect(adv.status).toBe(200);
      }
      const startQuiz1 = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: l1Session.sessionId, action: 'start_quiz', questionIndex: 0, exam: 'demo-f' },
          token
        )
      );
      expect(startQuiz1.status).toBe(200);
      const quiz1Data = (await startQuiz1.json()) as {
        quizQuestions: Array<{ assetId: string; surfaceId: string }>;
      };
      for (const q of quiz1Data.quizQuestions) {
        await submitQuizAnswerViaRpc({
          sessionId: l1Session.sessionId,
          surfaceId: q.surfaceId,
          optionId: L1_QUIZ_CORRECT[q.assetId],
          exam: 'demo-f',
          token,
        });
      }
      const completeL1 = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: l1Session.sessionId, action: 'complete_lesson', exam: 'demo-f' },
          token
        )
      );
      expect(completeL1.status).toBe(200);
      const completeL1Body = (await completeL1.json()) as {
        nextStep?: { kind: string; formId?: string } | null;
      };
      expect(completeL1Body.nextStep?.formId).toBe(DEMOF_TT_FORM_ID);

      // 2D. Take & submit demof-tt-1
      const ttRun = await runAssessmentAttemptViaApi({
        formId: DEMOF_TT_FORM_ID,
        token,
        correctByItemId: DEMOF_TT_CORRECT,
        clock,
      });
      expect(ttRun.results.accuracyPct).toBe(100);
      expect(ttRun.results.taskStatementBreakdown).toEqual([
        expect.objectContaining({
          taskStatementId: 'demof-ts-3',
          learnerLabel: expectedLabelByTs.get('demof-ts-3'),
        }),
      ]);

      // 2E. Course home now promotes Lesson 2 of 2 (`demof-lesson-own` in demof-d1)
      const home2Res = await courseHomeGet(makeAuthGet('/api/course/home?exam=demo-f', token));
      expect(home2Res.status).toBe(200);
      const home2 = (await home2Res.json()) as CourseHomeDTO;
      expect(home2.primaryAction.lessonId).toBe(DEMOF_OWN_LESSON_ID);
      expect(home2.primaryAction.description).toContain('Lesson 2 of 2');

      // Walk & complete Lesson 2 of 2 (`demof-lesson-own`)
      const l2OpenRes = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${DEMOF_OWN_LESSON_ID}&exam=demo-f`, token)
      );
      expect(l2OpenRes.status).toBe(200);
      const l2Session = (await l2OpenRes.json()) as { sessionId: string };
      for (const beatIndex of [0, 1, 2]) {
        const adv = await lessonProgressPost(
          makeAuthPost(
            '/api/lesson/progress',
            { sessionId: l2Session.sessionId, action: 'advance_beat', beatIndex, exam: 'demo-f' },
            token
          )
        );
        expect(adv.status).toBe(200);
      }
      const startQuiz2 = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: l2Session.sessionId, action: 'start_quiz', questionIndex: 0, exam: 'demo-f' },
          token
        )
      );
      expect(startQuiz2.status).toBe(200);
      const quiz2Data = (await startQuiz2.json()) as {
        quizQuestions: Array<{ assetId: string; surfaceId: string }>;
      };
      for (const q of quiz2Data.quizQuestions) {
        await submitQuizAnswerViaRpc({
          sessionId: l2Session.sessionId,
          surfaceId: q.surfaceId,
          optionId: DEMOF_OWN_QUIZ_CORRECT[q.assetId],
          exam: 'demo-f',
          token,
        });
      }
      const completeL2 = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: l2Session.sessionId, action: 'complete_lesson', exam: 'demo-f' },
          token
        )
      );
      expect(completeL2.status).toBe(200);

      // 2F. Start & submit flat demof-mock-1 (missing 01, 02, 03; answering 04-08 right)
      const mockRun = await runAssessmentAttemptViaApi({
        formId: DEMOF_MOCK_FORM_ID,
        token,
        correctByItemId: DEMOF_MOCK_CORRECT,
        wrongItemIds: new Set(['demof-q-mock1-01', 'demof-q-mock1-02', 'demof-q-mock1-03']),
        clock,
      });
      expect(mockRun.detail.items).toHaveLength(8);
      expect(mockRun.detail.items.every((i) => i.scenarioId === null)).toBe(true);
      expect(mockRun.detail.items.map((i) => i.itemPosition)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

      // Verify 8-domain mock_results row with empty scenario_breakdown_json & prefixed learnerLabel suggestions
      const mrRes = await pool.query<{
        attempt_kind: string;
        overall_correct: number;
        overall_total: number;
        domain_breakdown_json: Array<{ domainId: string }>;
        scenario_breakdown_json: unknown[];
        raised_task_statements_json: Array<{
          taskStatementId: string;
          topicId: string;
          learnerLabel?: string | null;
        }>;
      }>(
        `SELECT attempt_kind, overall_correct, overall_total,
                domain_breakdown_json, scenario_breakdown_json, raised_task_statements_json
           FROM mock_results
          WHERE attempt_id = $1`,
        [mockRun.attemptId]
      );
      expect(mrRes.rows).toHaveLength(1);
      const mr = mrRes.rows[0];
      expect(mr.attempt_kind).toBe('first_attempt');
      expect(mr.overall_correct).toBe(5);
      expect(mr.overall_total).toBe(8);
      expect(mr.domain_breakdown_json.map((d) => d.domainId)).toEqual([
        'demof-d1',
        'demof-d2',
        'demof-d3',
        'demof-d4',
        'demof-d5',
        'demof-d6',
        'demof-d7',
        'demof-d8',
      ]);
      expect(mr.scenario_breakdown_json).toEqual([]);
      expect(mr.raised_task_statements_json.map((s) => s.taskStatementId)).toEqual([
        'demof-ts-1',
        'demof-ts-2',
        'demof-ts-3',
      ]);
      for (const ev of mr.raised_task_statements_json) {
        expect(ev.learnerLabel).toBe(expectedLabelByTs.get(ev.taskStatementId));
      }

      // OpenReviewFlagDTO on Course home carries learnerLabel
      const home3Res = await courseHomeGet(makeAuthGet('/api/course/home?exam=demo-f', token));
      expect(home3Res.status).toBe(200);
      const home3 = (await home3Res.json()) as CourseHomeDTO;
      expect(home3.openReviewFlags.map((f) => f.taskStatementId)).toEqual([
        'demof-ts-1',
        'demof-ts-2',
        'demof-ts-3',
      ]);
      for (const flag of home3.openReviewFlags) {
        expect(flag.learnerLabel).toBe(expectedLabelByTs.get(flag.taskStatementId));
      }

      // TaskStatementBreakdownRowDTO on AttemptResults carries learnerLabel
      expect(mockRun.results.taskStatementBreakdown).toHaveLength(8);
      for (const row of mockRun.results.taskStatementBreakdown) {
        expect(row.learnerLabel).toBe(expectedLabelByTs.get(row.taskStatementId));
      }

      // 2G. Open scenario-free Debrief and verify DebriefMockReviewSuggestionDTO + reprojection
      const debriefRes = await debriefPost(
        makeAuthPost('/api/debrief', { attemptId: mockRun.attemptId }, token)
      );
      expect(debriefRes.status).toBe(200);
      const debriefBody = (await debriefRes.json()) as {
        session: { id: string; sessionId: string };
        debriefSummary: DebriefSummaryDTO;
        surfaces: PersistedSurfaceDTO[];
      };
      expect(debriefBody.debriefSummary.mockSummary).toBeDefined();
      expect(debriefBody.debriefSummary.mockSummary!.scenarioBreakdown).toEqual([]);
      expect(debriefBody.debriefSummary.mockSummary!.domainBreakdown).toHaveLength(8);
      for (const sug of debriefBody.debriefSummary.mockSummary!.reviewSuggestionsRaised) {
        expect(sug.learnerLabel).toBe(expectedLabelByTs.get(sug.taskStatementId));
      }

      // Send one Debrief Tutor turn via fake transport and verify no Scenario tool or Scenario sections
      const beforeDebriefTurnIdx = capturedLithosRequests.length;
      const debriefTurn = await sendTutorTurnViaApi({
        sessionId: debriefBody.session.sessionId,
        text: 'Walk me through why I missed question 1.',
        token,
      });
      expect(debriefTurn.status).toBe(200);
      const debriefReq = capturedLithosRequests[beforeDebriefTurnIdx];
      expect(debriefReq).toBeDefined();
      expect(debriefReq.toolNames).not.toContain('load_scenario_misses');
      expect(debriefReq.systemPrompt).not.toContain('load_scenario_misses');
      expect(debriefReq.systemPrompt).not.toContain('### Scenario');

      // Explicitly verify reprojectDebriefSummarySurface reprojects learnerLabel onto BOTH
      // taskStatementBreakdown and mockSummary on an older saved surface missing learnerLabel
      const summarySurface = debriefBody.surfaces.find(
        (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
      )!;
      expect(summarySurface).toBeDefined();
      const staleSurface: PersistedSurfaceDTO = structuredClone(summarySurface);
      const staleState = staleSurface.state as Record<string, unknown>;
      staleState.taskStatementBreakdown = debriefBody.debriefSummary.taskStatementBreakdown.map(
        ({ learnerLabel: _dropped, ...rest }) => rest
      );
      if (debriefBody.debriefSummary.mockSummary) {
        staleState.mockSummary = {
          ...debriefBody.debriefSummary.mockSummary,
          reviewSuggestionsRaised:
            debriefBody.debriefSummary.mockSummary.reviewSuggestionsRaised.map(
              ({ learnerLabel: _dropped, ...rest }) => rest
            ),
        };
      }
      const reprojected = reprojectDebriefSummarySurface(staleSurface, debriefBody.debriefSummary);
      const reprojState = reprojected.state as {
        taskStatementBreakdown: Array<{ taskStatementId: string; learnerLabel?: string }>;
        mockSummary: {
          reviewSuggestionsRaised: Array<{ taskStatementId: string; learnerLabel?: string }>;
        };
      };
      expect(reprojState.taskStatementBreakdown).toHaveLength(8);
      for (const row of reprojState.taskStatementBreakdown) {
        expect(row.learnerLabel).toBe(expectedLabelByTs.get(row.taskStatementId));
      }
      expect(reprojState.mockSummary.reviewSuggestionsRaised).toHaveLength(3);
      for (const sug of reprojState.mockSummary.reviewSuggestionsRaised) {
        expect(sug.learnerLabel).toBe(expectedLabelByTs.get(sug.taskStatementId));
      }
    }, 90_000);
  });

  // ==========================================================================
  // PARTS 3 & 4: Full 12-step mixed-exam owner walk + 20-table before/after diff
  //              + day-2 / second-Learner recall sub-cases
  // ==========================================================================
  describe('Parts 3 & 4: Full 12-step mixed-exam owner walk, 20-table diff, and recall sub-cases', () => {
    it('executes Steps 1-12 verbatim, verifies all 20 learner-state tables before/after, AF prompts & home data, and mock-expiry/link-rebuild/second-learner invariants', async () => {
      const demoContract = getExamContract('demo-f', '1.0');
      const expectedLabelByTs = new Map(
        demoContract.taskStatements.map((ts) => [ts.taskStatementId, ts.learner_label ?? ''])
      );
      const expectedPlainByDomain = new Map(
        demoContract.examDomains.map((d) => [d.domainId, d.plainLabel])
      );

      // Start seeding yesterday so AF has a due daily recall item today
      clock.set('2026-12-29T15:00:00Z');

      const ownerMixed = await upsertLearnerByWorkOsUserId(
        'wos_214_p3_owner_mixed',
        'owner-mixed@example.com'
      );
      await setPreviewAccess({
        email: 'owner-mixed@example.com',
        enabled: true,
        databaseUrl: db.connectionString,
      });
      const token = mintLongSessionToken({
        workosUserId: ownerMixed.workosUserId,
        email: ownerMixed.email,
      });
      const ownerViewer = {
        learnerId: ownerMixed.id,
        workosUserId: ownerMixed.workosUserId,
        userId: ownerMixed.workosUserId,
        email: ownerMixed.email,
        isGuest: false,
        canOpenHiddenCourses: true,
        chosenExamId: null,
      };

      // --- Seed exact starting state (Comment 1 §2) ---
      // 1) Yesterday: complete AF's second lesson (`topic-1-1-lesson-2`) with 1 quiz miss so AF has a due daily recall set today
      const afL2Res = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${AF_SECOND_LESSON_ID}&exam=ccar-f`, token)
      );
      expect(afL2Res.status).toBe(200);
      const afL2 = (await afL2Res.json()) as { sessionId: string };
      for (const idx of [0, 1, 2]) {
        await lessonProgressPost(
          makeAuthPost(
            '/api/lesson/progress',
            { sessionId: afL2.sessionId, action: 'advance_beat', beatIndex: idx, exam: 'ccar-f' },
            token
          )
        );
      }
      const afL2StartQ = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: afL2.sessionId, action: 'start_quiz', questionIndex: 0, exam: 'ccar-f' },
          token
        )
      );
      const afL2Q = (await afL2StartQ.json()) as {
        quizQuestions: Array<{
          assetId: string;
          surfaceId: string;
          options?: Array<{ optionId: string }>;
        }>;
      };
      // Answer quiz 3 of lesson 2 wrong (different beat from mock-1's beat_1 & beat_2 misses) to schedule a recall item for 2026-12-30
      const targetL2Quiz = afL2Q.quizQuestions[2] ?? afL2Q.quizQuestions[0];
      const l2QuizSurfRes = await pool.query<{
        authored_asset_json: {
          options: Array<{ option_id: string }>;
          server_only: { correct_option_ids: string[] };
        };
      }>(
        `SELECT asset_json AS authored_asset_json FROM lesson_assets
          WHERE content_release_id = $1 AND asset_id = $2`,
        [CCARF_REL_V1, targetL2Quiz.assetId]
      );
      const l2qWrong = l2QuizSurfRes.rows[0].authored_asset_json.options.find(
        (o) =>
          !l2QuizSurfRes.rows[0].authored_asset_json.server_only.correct_option_ids.includes(
            o.option_id
          )
      )!;
      await submitQuizAnswerViaRpc({
        sessionId: afL2.sessionId,
        surfaceId: targetL2Quiz.surfaceId,
        optionId: l2qWrong.option_id,
        exam: 'ccar-f',
        token,
      });
      await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: afL2.sessionId, action: 'complete_lesson', exam: 'ccar-f' },
          token
        )
      );

      // Move to today (2026-12-30T14:00:00Z)
      clock.set('2026-12-30T14:00:00Z');

      // 2) Open Shared Lesson L (`topic-1-1-lesson-1`) under AF (`ccar-f`), advance Steps 1-3, record Step 1-3 submissions, sit on Step 3 (current_beat_index = 2, lesson_view = 'step')
      const lOpenAfRes = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=ccar-f`, token)
      );
      expect(lOpenAfRes.status).toBe(200);
      const sessionS = (await lOpenAfRes.json()) as {
        sessionId: string;
        pinnedContentReleaseId: string;
        surfaces: PersistedSurfaceDTO[];
      };
      expect(sessionS.pinnedContentReleaseId).toBe(CCARF_REL_V1);

      // Record durable submissions on Steps 1, 2, 3 and advance to Step 3 (beatIndex 2) so `submissions` has Step 1-3 rows before Step 1
      const sSurfacesByAsset = new Map(sessionS.surfaces.map((s) => [s.assetId ?? '', s]));
      for (const [stepIdx, assetId] of [
        [0, 'asset_d1_t1_l1_visit_request'],
        [1, 'asset_d1_t1_l1_stop_rule_lab'],
        [2, 'asset_d1_t1_l1_next_message'],
      ] as const) {
        if (stepIdx > 0) {
          clock.advanceMs(5_000);
          const advRes = await lessonProgressPost(
            makeAuthPost(
              '/api/lesson/progress',
              {
                sessionId: sessionS.sessionId,
                action: 'advance_beat',
                beatIndex: stepIdx - 1,
                exam: 'ccar-f',
              },
              token
            )
          );
          expect(advRes.status).toBe(200);
        }
        const surf = sSurfacesByAsset.get(assetId);
        if (surf) {
          await pool.query(
            `INSERT INTO submissions (
               session_id, submission_id, surface_id, fn, request_hash,
               response_json, resulting_revision, created_at
             ) VALUES ($1, $2, $3, 'stepSimulation', $4, $5, 1, $6)`,
            [
              sessionS.sessionId,
              `sub_seed_step_${stepIdx + 1}`,
              surf.surfaceId,
              `seed_req_hash_step_${stepIdx + 1}`,
              JSON.stringify({ ok: true, step: stepIdx + 1 }),
              clock.now(),
            ]
          );
        }
      }

      // Send TWO prior AF Tutor turns on session S:
      // - Pair 1 (older, long >32k tokens) with a misconception + `[1]` citation so Steps 5 & 12
      //   trigger real in-memory mixed-chat compaction inside `POST /api/tutor` (omitting AF Tutor
      //   turns from demo-f's rebuilt recap while preserving the learner goal!)
      // - Pair 2 (recent, short) mentioning SDK hooks + `[1]` so Step 5 keeps it with the
      //   model-only `[Earlier reply for Claude Certified Architect – Foundations]` label & stripped `[1]`
      clock.advanceMs(5_000);
      nextFakeTutorReply =
        'Actually, a misconception in Architect Foundations is assuming PreToolUse hooks run after tool execution [1]. ' +
        'Architect Foundations loop reference note. '.repeat(2600);
      const priorAfLongTurn = await sendTutorTurnViaApi({
        sessionId: sessionS.sessionId,
        text: 'Seeded learner question on deterministic loop termination in Architect Foundations?',
        token,
        exam: 'ccar-f',
        beatIndex: 2,
        beatId: 'beat_3_tool_result_feedback',
        lessonView: 'step',
      });
      expect(priorAfLongTurn.status).toBe(200);

      clock.advanceMs(5_000);
      nextFakeTutorReply =
        'In Architect Foundations, deterministic stop_reason checks pair with SDK hooks [1].';
      const priorAfTurn = await sendTutorTurnViaApi({
        sessionId: sessionS.sessionId,
        text: 'How do stop_reason rules relate to hooks in Architect Foundations?',
        token,
        exam: 'ccar-f',
        beatIndex: 2,
        beatId: 'beat_3_tool_result_feedback',
        lessonView: 'step',
      });
      expect(priorAfTurn.status).toBe(200);

      // Seed AF-only citations (`claude-code/hooks` and `exam-guide/ccar-f-v1.2`) onto S
      const maxCitRes = await pool.query<{ max_idx: number }>(
        `SELECT COALESCE(MAX(citation_index), 0)::int AS max_idx FROM citations WHERE session_id = $1`,
        [sessionS.sessionId]
      );
      const nextCitIdx = (maxCitRes.rows[0]?.max_idx ?? 0) + 1;
      const ccarfGuideUrl = getDefaultCcarFContract().guide.url;
      await pool.query(
        `INSERT INTO citations (
           session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
           doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage
         ) VALUES
           ($1, $2, 'chk_seed_hooks', 'sha256_seed_hooks', 'claude-code/hooks',
            'claude-code/hooks#pretooluse', 'Claude Code Hooks Reference',
            'Hooks > PreToolUse', 'https://code.claude.com/docs/en/hooks',
            'PreToolUse hooks block disallowed tool calls deterministically.',
            '2026-12-30', 'search_docs'),
           ($1, $3, 'chk_seed_af_guide', 'sha256_seed_af_guide', 'exam-guide/ccar-f-v1.2',
            'exam-guide/ccar-f-v1.2#page-5-task-statement-11-design-and-implement-a',
            'Claude Certified Architect – Foundations Exam Guide (v1.2)',
            'Exam Guide > Task Statement 1.1', $4,
            'Architect Foundations Task Statement 1.1 focuses on tool_use and end_turn.',
            '2026-12-30', 'preload')
         ON CONFLICT (session_id, citation_index) DO NOTHING`,
        [sessionS.sessionId, nextCitIdx, nextCitIdx + 1, ccarfGuideUrl]
      );

      // Store an AF compaction recap on S so Step 5 proves stored AF recap stays untouched
      const seededAfRecap = {
        version: 1,
        compactedThroughSeq: 2,
        summaryText:
          'Earlier Architect Foundations recap covering PreToolUse hooks and stop_reason [1].',
        updatedAt: clock.now().toISOString(),
      };
      const priorSessionUpdatedAt = clock.now();
      await pool.query(
        `UPDATE tutor_sessions
            SET compaction_summary_json = $2::jsonb,
                compaction_version = 1,
                current_beat_index = 2,
                lesson_view = 'step',
                updated_at = $3
          WHERE id = $1`,
        [sessionS.sessionId, JSON.stringify(seededAfRecap), priorSessionUpdatedAt]
      );

      // Ensure starting state matches Comment 1 §2 verbatim:
      // last_worked_at is set and worked_by_exam is empty ('{}') on L before Step 1
      const seededLastWorkedAt = new Date('2026-12-30T14:00:15.000Z');
      await pool.query(
        `UPDATE lesson_progress
            SET last_worked_at = $3,
                worked_by_exam = '{}'::jsonb,
                current_beat_index = 2,
                status = 'in_progress'
          WHERE learner_id = $1 AND lesson_id = $2`,
        [ownerMixed.id, SHARED_LESSON_ID, seededLastWorkedAt]
      );

      // 3) Submit AF Mock Exam (`mock-1`) with misses -> creates AF mock_results + open AF review_flags + AF Debrief + open AF Fix Round F1
      clock.advanceMs(30_000);
      const afMockRun = await runAssessmentAttemptViaApi({
        formId: AF_MOCK_FORM_ID,
        token,
        correctByItemId: AF_MOCK_CORRECT,
        wrongItemIds: new Set(['item_af_mk_01', 'item_af_mk_02']),
        clock,
      });
      const afDebriefRes = await debriefPost(
        makeAuthPost('/api/debrief', { attemptId: afMockRun.attemptId }, token)
      );
      expect(afDebriefRes.status).toBe(200);
      const afDebrief = (await afDebriefRes.json()) as { session: { sessionId: string } };
      const afDebriefSessionId = afDebrief.session.sessionId;

      const f1Res = await fixRoundsPost(
        makeAuthPost('/api/fix-rounds', { attemptId: afMockRun.attemptId }, token)
      );
      expect(f1Res.status).toBe(200);
      const f1Body = (await f1Res.json()) as { ok: true; roundId: string };
      const f1RoundId = f1Body.roundId;

      // 4) Open AF's daily recall set today (`2026-12-30`)
      clock.advanceMs(10_000);
      const afDailyRes = await recallSessionGet(
        makeAuthGet('/api/recall/session?exam=ccar-f', token)
      );
      expect(afDailyRes.status).toBe(200);
      const afDailyBody = (await afDailyRes.json()) as {
        ok: true;
        session: { sessionId: string; questions: unknown[] } | null;
      };
      expect(afDailyBody.session).not.toBeNull();
      expect(afDailyBody.session!.questions.length).toBeGreaterThanOrEqual(1);

      // 5) Submit AF Topic Test (`tt-1-1-end`) failing below 80% strictly AFTER S's prior updated_at/messages,
      //    with most-missed step pointing to Step 4 of L (`beat_4_termination_antipatterns`)
      clock.advanceMs(60_000);
      const afTtRun = await runAssessmentAttemptViaApi({
        formId: AF_TT_FORM_ID,
        token,
        correctByItemId: AF_TT_CORRECT,
        wrongItemIds: new Set(['item_af_tt_01', 'item_af_tt_02', 'item_af_tt_03']),
        clock,
      });
      expect(afTtRun.results.accuracyPct).toBe(25);

      // --- BEFORE Step 1 Snapshots ---
      const beforeTables = await snapshotLearnerStateTables(pool, ownerMixed.id);
      const beforeAfHomeRes = await courseHomeGet(
        makeAuthGet('/api/course/home?exam=ccar-f', token)
      );
      expect(beforeAfHomeRes.status).toBe(200);
      const beforeAfHome = (await beforeAfHomeRes.json()) as CourseHomeDTO;

      // Confirm BEFORE Step 1 that AF Topic Test review card points to Step 4 of L and is NOT cleared yet
      const beforeTopic11 = beforeAfHome.examDomains[0].topics.find((t) => t.topicId === 'topic-1-1')!;
      const beforeTtEntry = beforeTopic11.topicTests.find((tt) => tt.formId === AF_TT_FORM_ID)!;
      expect(beforeTtEntry.latestAccuracyPct).toBe(25);
      expect(beforeTtEntry.mostMissedStep?.lessonId).toBe(SHARED_LESSON_ID);
      expect(beforeTtEntry.mostMissedStep?.beatId).toBe('beat_4_termination_antipatterns');
      expect(Boolean(beforeTtEntry.mostMissedStepOpenedAfterTest)).toBe(false);
      const beforeReviewCardAction = resolveCourseHomePrimaryAction({
        examDomains: beforeAfHome.examDomains,
        mockExams: beforeAfHome.mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set([AF_TT_FORM_ID]),
        examCode: 'ccar-f',
      });
      expect(beforeReviewCardAction.kind).toBe('review_topic');
      expect(beforeReviewCardAction.ctaHref).toContain('beat_4_termination_antipatterns');

      // Capture AF single-exam baseline prompt hashes before Step 1
      const promptsManifest = JSON.parse(
        await fs.readFile(PROMPTS_MANIFEST_PATH, 'utf8')
      ) as PromptBaselineManifest;
      const beforePromptBundle = await buildArchitectFoundationsLessonPrompts();
      const beforeDebriefPrompt = buildCanonicalMockExamDebriefPrompt(
        beforePromptBundle.outOfScopeRules
      );

      // ================= STEP 1 =================
      // Switch context to demo-f
      const openListStep1 = await openExams(ownerViewer, pool);
      expect(openListStep1.map((e) => e.examCode)).toEqual(
        expect.arrayContaining(['ccar-f', 'demo-f'])
      );
      const reqDemoStep1 = await requireExam(ownerViewer, { exam: 'demo-f' }, pool);
      expect(reqDemoStep1?.examCode).toBe('demo-f');
      expect(reqDemoStep1?.releaseId).toBe(DEMOF_REL_V1);

      // ================= STEP 2 =================
      // Load demo-f Course home: L is Lesson 1 of 2 (in_progress), worked_by_exam lacks demo-f
      // -> top card label "Next lesson", CTA "Continue lesson" (NOT "Continue")
      const demoHomeStep2Res = await courseHomeGet(
        makeAuthGet('/api/course/home?exam=demo-f', token)
      );
      expect(demoHomeStep2Res.status).toBe(200);
      const demoHomeStep2 = (await demoHomeStep2Res.json()) as CourseHomeDTO;
      const alphaTopicInHome = demoHomeStep2.examDomains
        .find((d) => d.domainId === 'demof-d3')!
        .topics.find((t) => t.topicId === DEMOF_TOPIC_ALPHA)!;
      expect(alphaTopicInHome.lessons[0].lessonId).toBe(SHARED_LESSON_ID);
      expect(alphaTopicInHome.lessons[0].status).toBe('in_progress');
      expect(demoHomeStep2.primaryAction.kind).toBe('next_lesson');
      expect(demoHomeStep2.primaryAction.label).toBe('Next lesson');
      expect(demoHomeStep2.primaryAction.ctaLabel).toBe('Continue lesson');
      expect(demoHomeStep2.primaryAction.description).toContain('Lesson 1 of 2');
      expect(demoHomeStep2.openReviewFlags).toEqual([]);
      expect(
        await getActiveFixRoundForLearner(pool, ownerMixed.id, 'demo-f', { includeExamParam: true })
      ).toBeNull();
      expect(
        await (await recallSessionGet(makeAuthGet('/api/recall/session?exam=demo-f', token))).json()
      ).toEqual({ ok: true, session: null });
      expect(demoHomeStep2.mockExams[0].formId).toBe(DEMOF_MOCK_FORM_ID);

      // ================= STEP 3 =================
      // Load first Topic (`demof-topic-alpha`)
      expect(examOfId(DEMOF_TOPIC_ALPHA)).toBe('demo-f');
      const topicStep3Res = await topicDetailGet(
        makeAuthGet(`/api/course/topics/${DEMOF_TOPIC_ALPHA}`, token),
        { params: Promise.resolve({ topicId: DEMOF_TOPIC_ALPHA }) }
      );
      expect(topicStep3Res.status).toBe(200);
      const topicStep3 = (await topicStep3Res.json()) as TopicDetailDTO;
      expect(topicStep3.examDomain.domainId).toBe('demof-d3');
      expect(topicStep3.examDomain.plainLine).toBe(expectedPlainByDomain.get('demof-d3'));
      expect(topicStep3.taskStatements[0].taskStatementId).toBe('demof-ts-3');
      expect(topicStep3.taskStatements[0].learnerLabel).toBe(expectedLabelByTs.get('demof-ts-3'));
      expect(topicStep3.lessons[0].lessonId).toBe(SHARED_LESSON_ID);

      // ================= STEP 4 =================
      // Open L under demo-f and advance into Step 4 (`beat_4_termination_antipatterns`, current_beat_index = 3)
      clock.advanceMs(30_000);
      const step4OpenRes = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`, token)
      );
      expect(step4OpenRes.status).toBe(200);
      const step4Open = (await step4OpenRes.json()) as {
        sessionId: string;
        topicId: string;
        pinnedContentReleaseId: string;
        messages: Array<{ id: string }>;
        beats: Array<{ beatId: string; learner?: { explain?: string; starters?: string[] } }>;
        stepSources?: Array<{ docSlug?: string; citationUrl?: string }>;
      };
      // Session S stays intact with same chat & pinned AF live release; breadcrumb/topic resolves demo-f
      expect(step4Open.sessionId).toBe(sessionS.sessionId);
      expect(step4Open.topicId).toBe(DEMOF_TOPIC_ALPHA);
      expect(step4Open.pinnedContentReleaseId).toBe(CCARF_REL_V1);
      expect(step4Open.messages.length).toBeGreaterThanOrEqual(2);

      // Step 2 reflects this_exam_says, leave_out, and replaced starter; AF guide refs skipped
      const step4Beat2 = step4Open.beats.find((b) => b.beatId === 'beat_2_stop_reason_branching')!;
      expect(step4Beat2.learner?.explain).toContain(
        'Demo – Foundations covers `tool_use`, `end_turn`, and `max_tokens` as core `stop_reason` signals for lending-service loops.'
      );
      expect(step4Beat2.learner?.explain).not.toContain(' (the exam says *deterministic*)');
      expect(step4Beat2.learner?.starters).toContain(
        'How should the library lending loop handle max_tokens?'
      );
      if (step4Open.stepSources) {
        expect(step4Open.stepSources.every((s) => s.docSlug !== 'exam-guide/ccar-f-v1.2')).toBe(
          true
        );
      }

      // Advance from Step 3 (beatIndex 2) into Step 4 (beatIndex 3) by completing beat 2
      clock.advanceMs(5_000);
      const step4AdvRes = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          {
            sessionId: sessionS.sessionId,
            action: 'advance_beat',
            beatIndex: 2,
            exam: 'demo-f',
          },
          token
        )
      );
      expect(step4AdvRes.status).toBe(200);

      // Verify worked_by_exam['demo-f'] written WITHOUT touching last_worked_at
      const lpAfterStep4 = await pool.query<{
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
      }>(
        `SELECT last_worked_at, worked_by_exam FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [ownerMixed.id, SHARED_LESSON_ID]
      );
      expect(lpAfterStep4.rows[0].worked_by_exam['demo-f']).toBeTruthy();
      expect(lpAfterStep4.rows[0].last_worked_at?.toISOString()).toBe(
        seededLastWorkedAt.toISOString()
      );

      // Verify durable post-test step_opener message for beat_4_termination_antipatterns
      const step4Msgs = await listTutorSessionMessages(sessionS.sessionId);
      const postTestBeat4Opener = step4Msgs.find(
        (m) =>
          m.role === 'assistant' &&
          m.turnId === null &&
          m.message.id.startsWith('step_opener_beat_4_termination_antipatterns_')
      );
      expect(postTestBeat4Opener).toBeDefined();
      expect(new Date(postTestBeat4Opener!.createdAt).getTime()).toBeGreaterThan(
        new Date(afTtRun.results.submittedAt!).getTime()
      );

      // ================= STEP 5 =================
      // Send a Tutor turn on L in demo-f (fake model transport)
      clock.advanceMs(10_000);
      const capturedIdxStep5 = capturedLithosRequests.length;
      nextFakeTutorReply =
        'In Claude Certified Demo – Foundations, your lending loop finishes on `end_turn` and keeps a generous round limit [1].';
      const step5Turn = await sendTutorTurnViaApi({
        sessionId: sessionS.sessionId,
        text: 'How should my Demo – Foundations lending loop handle round limits and stop_reason?',
        token,
        exam: 'demo-f',
        beatIndex: 3,
        beatId: 'beat_4_termination_antipatterns',
        lessonView: 'step',
      });
      expect(step5Turn.status).toBe(200);
      const reqStep5 = capturedLithosRequests[capturedIdxStep5];
      expect(reqStep5).toBeDefined();

      // Verify demo-f contract, shared-chat exam-naming instruction, and replaced fact in live Tutor system prompt
      expect(reqStep5.systemPrompt).toContain('Claude Certified Demo – Foundations');
      expect(reqStep5.systemPrompt).toContain(
        "This chat is shared with another exam's course. When you say that something is or isn't on the exam, name the exam: Claude Certified Demo – Foundations."
      );
      expect(reqStep5.systemPrompt).toContain(
        'Demo – Foundations tests continuing on `tool_use`, stopping on `end_turn`, and handling `max_tokens` safely'
      );
      // Mixed-chat prompt omits AF exam guide & hooks from active sources and labels prior AF turns
      expect(reqStep5.systemPrompt).not.toContain('claude-code/hooks');
      expect(reqStep5.systemPrompt).not.toContain('exam-guide/ccar-f-v1.2');
      // Prior AF assistant turn text is stripped/rebuilt in mixed-chat history:
      // 1) Rebuilt mixed-chat recap ([COMPACTION_SUMMARY ...]) keeps learner goal but OMITS dropped AF Tutor misconception & stored AF recap
      // 2) Kept prior AF Tutor turn has model-only `[Earlier reply for Claude Certified Architect – Foundations]` label with `[1]` stripped!
      const nonSystemTextStep5 = reqStep5.messages
        .filter((m) => m.role !== 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n');
      expect(nonSystemTextStep5).toContain('[COMPACTION_SUMMARY');
      expect(nonSystemTextStep5).toContain(
        'Seeded learner question on deterministic loop termination in Architect Foundations?'
      );
      expect(nonSystemTextStep5).not.toContain(
        'assuming PreToolUse hooks run after tool execution'
      );
      expect(nonSystemTextStep5).not.toContain(
        'Earlier Architect Foundations recap covering PreToolUse hooks'
      );
      expect(nonSystemTextStep5).toContain(
        '[Earlier reply for Claude Certified Architect – Foundations]'
      );
      expect(nonSystemTextStep5).not.toContain('pair with SDK hooks [1]');

      // Verify turns row tagged exam_id = 'demo-f' and stored AF recap on S is UNTOUCHED
      const step5TurnRow = await pool.query<{ id: string; exam_id: string }>(
        `SELECT id, exam_id FROM turns WHERE session_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [sessionS.sessionId]
      );
      expect(step5TurnRow.rows[0].exam_id).toBe('demo-f');

      const sRecapAfterStep5 = await pool.query<{ compaction_summary_json: unknown }>(
        `SELECT compaction_summary_json FROM tutor_sessions WHERE id = $1`,
        [sessionS.sessionId]
      );
      const parsedRecapAfterStep5 =
        typeof sRecapAfterStep5.rows[0].compaction_summary_json === 'string'
          ? JSON.parse(sRecapAfterStep5.rows[0].compaction_summary_json)
          : sRecapAfterStep5.rows[0].compaction_summary_json;
      expect(parsedRecapAfterStep5).toEqual(seededAfRecap);

      // Verify resolveTurnSources for demo-f excludes claude-code/hooks and exam-guide/ccar-f-v1.2
      const demoCtxForSources = await startOrResumeLessonSession({
        learnerId: ownerMixed.id,
        sessionId: sessionS.sessionId,
        addressExam: reqDemoStep1!,
        openExams: openListStep1,
      });
      expect(demoCtxForSources.ok).toBe(true);
      if (demoCtxForSources.ok) {
        // Verify Step 2 `stays: true` exam_traps override is preserved on demo-f's overlaid lesson context
        const overlaidBeat2 = demoCtxForSources.context.beats.find(
          (b) => b.beatId === 'beat_2_stop_reason_branching'
        )!;
        expect(overlaidBeat2.examTraps).toContain(
          "Parsing assistant prose for phrases like 'DONE' or 'FINAL_ANSWER' to break out of the loop"
        );

        const allStoredCits = await listTutorSessionCitations(sessionS.sessionId);
        // Persisted Neon rows still hold AF citations intact
        expect(allStoredCits.some((c) => c.docSlug === 'claude-code/hooks')).toBe(true);
        expect(allStoredCits.some((c) => c.docSlug === 'exam-guide/ccar-f-v1.2')).toBe(true);

        const homeReleasePair = await getReleasePairMetadata(pool, CCARF_REL_V1, CCARF_NS_V1);
        const resolvedDemoSources = await resolveTurnSources({
          lessonContext: demoCtxForSources.context,
          debriefContext: null,
          citations: allStoredCits,
          activeRelease: homeReleasePair,
          beatIndex: 3,
          lessonView: 'step',
          quizQuestionIndex: 0,
          fencedTurn: {
            turnId: step5TurnRow.rows[0].id,
            expectedGeneration: 1,
          },
          examCode: 'demo-f',
        });
        const allowedSlugs = new Set(demoContract.allowedDocSlugs);
        expect(resolvedDemoSources.citations.length).toBeGreaterThan(0);
        for (const c of resolvedDemoSources.citations) {
          expect(allowedSlugs.has(c.docSlug), `disallowed docSlug ${c.docSlug}`).toBe(true);
          expect(c.docSlug).not.toBe('claude-code/hooks');
          expect(c.docSlug).not.toBe('exam-guide/ccar-f-v1.2');
        }
      }

      // ================= STEP 6 =================
      // Finish Step 4 and L's quiz in demo-f (miss quiz 1 so recall item schedules for tomorrow!)
      clock.advanceMs(10_000);
      const step6StartQuiz = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: sessionS.sessionId, action: 'start_quiz', questionIndex: 0, exam: 'demo-f' },
          token
        )
      );
      expect(step6StartQuiz.status).toBe(200);
      const step6Quiz = (await step6StartQuiz.json()) as {
        quizQuestions: Array<{ assetId: string; surfaceId: string }>;
      };
      for (const q of step6Quiz.quizQuestions) {
        const chosenOpt =
          q.assetId === 'asset_d1_t1_l1_quiz_1'
            ? 'opt_q7m4n2x8' // deliberate miss on beat_2_stop_reason_branching -> tomorrow's recall item!
            : L1_QUIZ_CORRECT[q.assetId];
        await submitQuizAnswerViaRpc({
          sessionId: sessionS.sessionId,
          surfaceId: q.surfaceId,
          optionId: chosenOpt,
          exam: 'demo-f',
          token,
        });
      }
      const step6CompleteRes = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: sessionS.sessionId, action: 'complete_lesson', exam: 'demo-f' },
          token
        )
      );
      expect(step6CompleteRes.status).toBe(200);
      const step6Complete = (await step6CompleteRes.json()) as {
        progress: { status: string };
        lessonView: string;
        nextStep?: { formId?: string } | null;
      };
      expect(step6Complete.progress.status).toBe('completed');
      expect(step6Complete.lessonView).toBe('complete');
      expect(step6Complete.nextStep?.formId).toBe(DEMOF_TT_FORM_ID);

      // Verify F1 still open & recall_finished_lessons has row for L
      const f1AfterStep6 = await pool.query<{ status: string }>(
        `SELECT status FROM fix_rounds WHERE id = $1`,
        [f1RoundId]
      );
      expect(f1AfterStep6.rows[0].status).toBe('open');

      // ================= STEP 7 =================
      // Start and submit demof-tt-1 (verify global active-attempt lock blocks starting AF test!)
      clock.advanceMs(10_000);
      const startDemoTtRes = await assessmentStartPost(
        makeAuthPost(`/api/assessments/${DEMOF_TT_FORM_ID}/start`, {}, token),
        { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
      );
      expect(startDemoTtRes.status).toBe(201);
      const demoTtStarted = (await startDemoTtRes.json()) as {
        attemptId: string;
        pinnedContentReleaseId: string;
      };
      expect(demoTtStarted.pinnedContentReleaseId).toBe(DEMOF_REL_V1);

      // Active demo-f attempt blocks starting AF Topic Test globally (409 attempt_active)
      const blockedAfStart = await assessmentStartPost(
        makeAuthPost(`/api/assessments/${AF_TT_FORM_ID}/start`, {}, token),
        { params: Promise.resolve({ formId: AF_TT_FORM_ID }) }
      );
      expect(blockedAfStart.status).toBe(409);
      const blockedPayload = (await blockedAfStart.json()) as { error: string };
      expect(blockedPayload.error).toBe('attempt_active');

      // Answer demof-tt-1 (miss item 03 -> beat_3_tool_result_feedback recall miss for tomorrow) and submit
      const demoTtGetRes = await attemptGet(
        makeAuthGet(`/api/attempts/${demoTtStarted.attemptId}`, token),
        { params: Promise.resolve({ attemptId: demoTtStarted.attemptId }) }
      );
      const demoTtDetail = (await demoTtGetRes.json()) as ActiveAttemptDetailDTO;
      for (const item of demoTtDetail.items) {
        const correctOpt = DEMOF_TT_CORRECT[item.itemId];
        const chosen =
          item.itemId === 'demof-q-alpha-03'
            ? item.options.find((o) => o.optionId !== correctOpt)!
            : item.options.find((o) => o.optionId === correctOpt)!;
        clock.advanceMs(2_000);
        const putR = await responsePut(
          makeAuthPut(
            `/api/attempts/${demoTtStarted.attemptId}/responses/${item.itemPosition}`,
            { selectedOptionId: chosen.optionId, sequenceRev: 1 },
            token
          ),
          {
            params: Promise.resolve({
              attemptId: demoTtStarted.attemptId,
              itemPosition: String(item.itemPosition),
            }),
          }
        );
        expect(putR.status).toBe(200);
      }
      clock.advanceMs(5_000);
      const demoTtSubmit = await attemptSubmitPost(
        makeAuthPost(`/api/attempts/${demoTtStarted.attemptId}/submit`, {}, token),
        { params: Promise.resolve({ attemptId: demoTtStarted.attemptId }) }
      );
      expect(demoTtSubmit.status).toBe(200);
      // Verify demo-f Mastery updated on demof-d3 (3/4 = 75%) while F1 stays open
      const demoHomeStep7Res = await courseHomeGet(
        makeAuthGet('/api/course/home?exam=demo-f', token)
      );
      expect(demoHomeStep7Res.status).toBe(200);
      const demoHomeStep7 = (await demoHomeStep7Res.json()) as CourseHomeDTO;
      const demofD3AfterTt = demoHomeStep7.examDomains.find((d) => d.domainId === 'demof-d3')!;
      expect(demofD3AfterTt.mastery.coveredSlots).toBe(4);
      expect(demofD3AfterTt.mastery.correctSlots).toBe(3);
      expect(demofD3AfterTt.mastery.accuracyPct).toBe(75);
      expect(
        (await pool.query<{ status: string }>(`SELECT status FROM fix_rounds WHERE id = $1`, [f1RoundId]))
          .rows[0].status
      ).toBe('open');

      // ================= STEP 8 =================
      // Start and submit flat demof-mock-1 (missing 01, 02, 03; answering 04-08 right)
      clock.advanceMs(15_000);
      const demoMockRun = await runAssessmentAttemptViaApi({
        formId: DEMOF_MOCK_FORM_ID,
        token,
        correctByItemId: DEMOF_MOCK_CORRECT,
        wrongItemIds: new Set(['demof-q-mock1-01', 'demof-q-mock1-02', 'demof-q-mock1-03']),
        clock,
      });
      expect(demoMockRun.detail.items.map((i) => i.itemPosition)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(demoMockRun.detail.items.every((i) => i.scenarioId === null)).toBe(true);

      // Verify review_flags topic_id mappings: demof-ts-1 -> demof-topic-beta, demof-ts-3 -> demof-topic-alpha, Topic-less demof-ts-2 -> demof-d2
      const demoFlagsRes = await pool.query<{
        task_statement_id: string;
        topic_id: string;
        status: string;
      }>(
        `SELECT task_statement_id, topic_id, status
           FROM review_flags
          WHERE learner_id = $1 AND task_statement_id LIKE 'demof-%'
          ORDER BY task_statement_id ASC`,
        [ownerMixed.id]
      );
      expect(demoFlagsRes.rows).toEqual([
        { task_statement_id: 'demof-ts-1', topic_id: DEMOF_TOPIC_BETA, status: 'open' },
        { task_statement_id: 'demof-ts-2', topic_id: 'demof-d2', status: 'open' },
        { task_statement_id: 'demof-ts-3', topic_id: DEMOF_TOPIC_ALPHA, status: 'open' },
      ]);
      // F1 (`ccar-f`) stayed open after submitting `demof-mock-1`
      expect(
        (await pool.query<{ status: string }>(`SELECT status FROM fix_rounds WHERE id = $1`, [f1RoundId]))
          .rows[0].status
      ).toBe('open');

      // ================= STEP 9 =================
      // Open demof-mock-1 Debrief and start Fix Round F2 (`exam_id = 'demo-f'`)
      clock.advanceMs(10_000);
      const demoDebriefRes = await debriefPost(
        makeAuthPost('/api/debrief', { attemptId: demoMockRun.attemptId }, token)
      );
      expect(demoDebriefRes.status).toBe(200);
      const demoDebrief = (await demoDebriefRes.json()) as {
        session: { sessionId: string };
        debriefSummary: DebriefSummaryDTO;
      };
      const demoDebriefSessionId = demoDebrief.session.sessionId;
      expect(demoDebrief.debriefSummary.mockSummary?.scenarioBreakdown).toEqual([]);

      // Send one Debrief turn on demo-f mock to verify no Scenario tool / Scenario prompt sections
      const capturedIdxStep9 = capturedLithosRequests.length;
      nextFakeTutorReply = 'Let us review your flat mock misses across the eight domains [1].';
      const step9Turn = await sendTutorTurnViaApi({
        sessionId: demoDebriefSessionId,
        text: 'Which skill should I review first from my Demo – Foundations mock?',
        token,
      });
      expect(step9Turn.status).toBe(200);
      expect(capturedLithosRequests[capturedIdxStep9].toolNames).not.toContain(
        'load_scenario_misses'
      );
      expect(capturedLithosRequests[capturedIdxStep9].systemPrompt).not.toContain('### Scenario');

      const f2Res = await fixRoundsPost(
        makeAuthPost('/api/fix-rounds', { attemptId: demoMockRun.attemptId }, token)
      );
      expect(f2Res.status).toBe(200);
      const f2Body = (await f2Res.json()) as { ok: true; roundId: string };
      const f2RoundId = f2Body.roundId;

      // Both F1 (`ccar-f`) and F2 (`demo-f`) are simultaneously open!
      const openRoundsRes = await pool.query<{ id: string; exam_id: string; status: string }>(
        `SELECT id, exam_id, status FROM fix_rounds WHERE learner_id = $1 AND status = 'open' ORDER BY exam_id ASC`,
        [ownerMixed.id]
      );
      expect(openRoundsRes.rows).toEqual([
        { id: f1RoundId, exam_id: 'ccar-f', status: 'open' },
        { id: f2RoundId, exam_id: 'demo-f', status: 'open' },
      ]);

      // ================= STEP 10 =================
      // Switch context back to ccar-f
      const reqAfStep10 = await requireExam(ownerViewer, { exam: 'ccar-f' }, pool);
      expect(reqAfStep10?.examCode).toBe('ccar-f');
      expect(reqAfStep10?.releaseId).toBe(CCARF_REL_V1);

      // ================= STEP 11 =================
      // Load AF Course home: verify zero unintended AF drift + Topic Test review card for Step 4 CLEARED
      const afterAfHomeRes = await courseHomeGet(
        makeAuthGet('/api/course/home?exam=ccar-f', token)
      );
      expect(afterAfHomeRes.status).toBe(200);
      const afterAfHome = (await afterAfHomeRes.json()) as CourseHomeDTO;

      // AF suggestions, F1, submitted mock, readiness/Mastery unchanged
      expect(afterAfHome.openReviewFlags).toEqual(beforeAfHome.openReviewFlags);
      expect(afterAfHome.primaryAction.kind).toBe('fix_round');
      expect(afterAfHome.primaryAction.fixRoundId).toBe(f1RoundId);
      expect(afterAfHome.mockExams).toEqual(beforeAfHome.mockExams);
      expect(afterAfHome.examDomains[0].mastery).toEqual(beforeAfHome.examDomains[0].mastery);

      // Seeded Topic Test review card for Step 4 of L IS CLEARED via Step 4 post-test opener even though Step 6 moved lesson_view to 'complete'
      const afterTopic11 = afterAfHome.examDomains[0].topics.find((t) => t.topicId === 'topic-1-1')!;
      const afterTtEntry = afterTopic11.topicTests.find((tt) => tt.formId === AF_TT_FORM_ID)!;
      expect(afterTtEntry.mostMissedStepOpenedAfterTest).toBe(true);
      const afterReviewCardAction = resolveCourseHomePrimaryAction({
        examDomains: afterAfHome.examDomains,
        mockExams: afterAfHome.mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set([AF_TT_FORM_ID]),
        examCode: 'ccar-f',
      });
      expect(afterReviewCardAction.kind).not.toBe('review_topic');

      // Confirm Steps 4-6 in demo-f NEVER touched AF's last_worked_at prior to Step 12's AF turn
      const lpBeforeStep12 = await pool.query<{
        status: string;
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
      }>(
        `SELECT status, last_worked_at, worked_by_exam
           FROM lesson_progress
          WHERE learner_id = $1 AND lesson_id = $2`,
        [ownerMixed.id, SHARED_LESSON_ID]
      );
      expect(lpBeforeStep12.rows[0].status).toBe('completed');
      expect(lpBeforeStep12.rows[0].last_worked_at?.toISOString()).toBe(
        seededLastWorkedAt.toISOString()
      );
      expect(lpBeforeStep12.rows[0].worked_by_exam['demo-f']).toBeTruthy();
      expect(lpBeforeStep12.rows[0].worked_by_exam['ccar-f']).toBeUndefined();

      // ================= STEP 12 =================
      // Re-open L under ccar-f and send one Tutor turn
      clock.advanceMs(10_000);
      const step12OpenRes = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=ccar-f`, token)
      );
      expect(step12OpenRes.status).toBe(200);
      const step12Open = (await step12OpenRes.json()) as {
        sessionId: string;
        progress: { status: string };
        messages: Array<{ id: string }>;
      };
      expect(step12Open.sessionId).toBe(sessionS.sessionId);
      expect(step12Open.progress.status).toBe('completed');
      expect(step12Open.messages.length).toBeGreaterThanOrEqual(5);

      const capturedIdxStep12 = capturedLithosRequests.length;
      nextFakeTutorReply =
        'In Claude Certified Architect – Foundations, keep stop_reason branching deterministic [1].';
      const step12Turn = await sendTutorTurnViaApi({
        sessionId: sessionS.sessionId,
        text: 'Summarize how stop_reason works for Architect Foundations now that I finished this lesson.',
        token,
        exam: 'ccar-f',
        beatIndex: 3,
        beatId: 'beat_4_termination_antipatterns',
        lessonView: 'step',
      });
      expect(step12Turn.status).toBe(200);
      const reqStep12 = capturedLithosRequests[capturedIdxStep12];
      expect(reqStep12).toBeDefined();

      // New AF turn writes exam_id = 'ccar-f', includes shared-chat exam-naming line, and labels prior demo-f turns
      const step12TurnRow = await pool.query<{ exam_id: string }>(
        `SELECT exam_id FROM turns WHERE session_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [sessionS.sessionId]
      );
      expect(step12TurnRow.rows[0].exam_id).toBe('ccar-f');
      expect(reqStep12.systemPrompt).toContain(
        "This chat is shared with another exam's course. When you say that something is or isn't on the exam, name the exam: Claude Certified Architect – Foundations."
      );
      const nonSystemTextStep12 = reqStep12.messages
        .filter((m) => m.role !== 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n');
      expect(nonSystemTextStep12).toContain('[COMPACTION_SUMMARY');
      expect(nonSystemTextStep12).toContain(
        '[Earlier reply for Claude Certified Demo – Foundations]'
      );
      expect(nonSystemTextStep12).not.toContain('generous round limit [1]');

      // AF single-exam system prompt hashes remain byte-for-byte untouched (#203)
      const afterPromptBundle = await buildArchitectFoundationsLessonPrompts();
      const afterDebriefPrompt = buildCanonicalMockExamDebriefPrompt(
        afterPromptBundle.outOfScopeRules
      );
      expect(afterPromptBundle.lessonPrompts).toEqual(beforePromptBundle.lessonPrompts);
      expect(afterDebriefPrompt).toBe(beforeDebriefPrompt);
      assertDigestManifestMatches(
        Object.fromEntries(
          Object.entries(promptsManifest.entries).filter(
            ([k]) => k.startsWith('lesson:') || k === DEBRIEF_MANIFEST_KEY
          )
        ),
        {
          ...afterPromptBundle.lessonPrompts,
          [DEBRIEF_MANIFEST_KEY]: afterDebriefPrompt,
        },
        'ccar-f-single-exam-prompts-after-step-12'
      );

      // ======================================================================
      // PART 4A: Full 20-table before/after diff across Steps 1–12
      // ======================================================================
      const afterTables = await snapshotLearnerStateTables(pool, ownerMixed.id);

      // 1. learners — untouched
      expect(afterTables.learners).toEqual(beforeTables.learners);

      // 2. lesson_progress — L updated to completed with demo-f in worked_by_exam;
      //    last_worked_at stayed untouched across demo-f Steps 4-11 (verified above) and refreshed on Step 12's ccar-f turn
      //    (ccar-f writes last_worked_at, non-ccar-f writes worked_by_exam[exam]); all other AF rows remain identical.
      const beforeLpOther = beforeTables.lesson_progress.filter(
        (r) => r.lesson_id !== SHARED_LESSON_ID
      );
      const afterLpOther = afterTables.lesson_progress.filter(
        (r) => r.lesson_id !== SHARED_LESSON_ID
      );
      expect(afterLpOther).toEqual(beforeLpOther);
      const afterLpL = afterTables.lesson_progress.find((r) => r.lesson_id === SHARED_LESSON_ID)!;
      const workedByExamAfter = afterLpL.worked_by_exam as Record<string, string>;
      expect(afterLpL.status).toBe('completed');
      expect(workedByExamAfter['demo-f']).toBeTruthy();
      expect(workedByExamAfter['ccar-f']).toBeUndefined();
      expect(new Date(String(afterLpL.last_worked_at)).getTime()).toBeGreaterThan(
        seededLastWorkedAt.getTime()
      );

      // 3. tutor_sessions — single session S kept for L; new Debrief created for demof-mock-1; AF Debrief & recall sessions unchanged
      const afterLessonSessionsForL = afterTables.tutor_sessions.filter(
        (s) => s.session_kind === 'lesson' && s.lesson_id === SHARED_LESSON_ID
      );
      expect(afterLessonSessionsForL).toHaveLength(1);
      expect(afterLessonSessionsForL[0].id).toBe(sessionS.sessionId);
      expect(afterLessonSessionsForL[0].pinned_content_release_id).toBe(CCARF_REL_V1);
      const parsedRecapAfterStep12 =
        typeof afterLessonSessionsForL[0].compaction_summary_json === 'string'
          ? JSON.parse(afterLessonSessionsForL[0].compaction_summary_json)
          : afterLessonSessionsForL[0].compaction_summary_json;
      expect(parsedRecapAfterStep12).toEqual(seededAfRecap);
      expect(afterTables.tutor_sessions.find((s) => s.id === afDebriefSessionId)).toEqual(
        beforeTables.tutor_sessions.find((s) => s.id === afDebriefSessionId)
      );
      expect(
        afterTables.tutor_sessions.find((s) => s.id === afDailyBody.session!.sessionId)
      ).toEqual(
        beforeTables.tutor_sessions.find((s) => s.id === afDailyBody.session!.sessionId)
      );
      expect(
        afterTables.tutor_sessions.find(
          (s) => s.session_kind === 'debrief' && s.attempt_id === demoMockRun.attemptId
        )
      ).toBeDefined();

      // 4. surfaces — AF Debrief & recall & L2 surfaces intact; new demo-f Debrief summary anchor created
      for (const afSid of [afDebriefSessionId, afDailyBody.session!.sessionId, afL2.sessionId]) {
        expect(afterTables.surfaces.filter((s) => s.session_id === afSid)).toEqual(
          beforeTables.surfaces.filter((s) => s.session_id === afSid)
        );
      }
      expect(
        afterTables.surfaces.some(
          (s) =>
            s.session_id === demoDebriefSessionId &&
            s.surface_id === DEBRIEF_SUMMARY_SURFACE_ID
        )
      ).toBe(true);

      // 5. submissions — prior Step 1-3 submissions intact; quiz submissions added cleanly
      for (const prevSub of beforeTables.submissions) {
        expect(
          afterTables.submissions.find(
            (s) =>
              s.session_id === prevSub.session_id && s.submission_id === prevSub.submission_id
          )
        ).toEqual(prevSub);
      }
      expect(afterTables.submissions.length).toBeGreaterThan(beforeTables.submissions.length);

      // 6. turns — prior AF turns unchanged; new demo-f turns tagged 'demo-f', new AF turn tagged 'ccar-f'
      for (const prevTurn of beforeTables.turns) {
        expect(afterTables.turns.find((t) => t.id === prevTurn.id)).toEqual(prevTurn);
      }
      const newTurnsOnS = afterTables.turns.filter(
        (t) =>
          t.session_id === sessionS.sessionId &&
          !beforeTables.turns.some((bt) => bt.id === t.id)
      );
      expect(newTurnsOnS.map((t) => t.exam_id)).toEqual(['demo-f', 'ccar-f']);

      // 7. messages — prior messages intact; Step 4 opener and Steps 5 & 12 turns appended cleanly
      for (const prevMsg of beforeTables.messages) {
        expect(
          afterTables.messages.find(
            (m) => m.session_id === prevMsg.session_id && m.seq === prevMsg.seq
          )
        ).toEqual(prevMsg);
      }
      expect(
        afterTables.messages.some(
          (m) =>
            m.session_id === sessionS.sessionId &&
            String(m.message_text).includes('step_opener_beat_4_termination_antipatterns_')
        )
      ).toBe(true);

      // 8. citations — prior AF-session & AF-only citations byte-for-byte intact; shared-session citations
      //    preserve immutable identity & all original passages (even if `numberStepSources` reuses `[n]`
      //    for a shared doc section); newly added demo-f citations contain only demo-f-allowed slugs.
      const demoAllowedSet = new Set(demoContract.allowedDocSlugs);
      for (const prevCit of beforeTables.citations) {
        const afterCit = afterTables.citations.find(
          (c) =>
            c.session_id === prevCit.session_id &&
            c.citation_index === prevCit.citation_index
        );
        expect(afterCit).toBeDefined();
        const isAfOnlyOnSharedSession =
          prevCit.session_id === sessionS.sessionId &&
          !demoAllowedSet.has(String(prevCit.doc_slug));
        if (prevCit.session_id !== sessionS.sessionId || isAfOnlyOnSharedSession) {
          expect(afterCit).toEqual(prevCit);
        } else {
          const { passage_parts: prevParts, ...prevRest } = prevCit;
          const { passage_parts: afterParts, ...afterRest } = afterCit!;
          expect(afterRest).toEqual(prevRest);
          if (Array.isArray(prevParts)) {
            expect(Array.isArray(afterParts)).toBe(true);
            for (const p of prevParts) {
              expect(afterParts).toContainEqual(p);
            }
          }
        }
      }
      const newDemoDebriefCits = afterTables.citations.filter(
        (c) => c.session_id === demoDebriefSessionId
      );
      for (const cit of newDemoDebriefCits) {
        expect(demoAllowedSet.has(String(cit.doc_slug))).toBe(true);
      }

      // 9. attempts — prior AF attempts untouched; demo-f attempts pinned to demo-f release
      for (const prevAtt of beforeTables.attempts) {
        expect(afterTables.attempts.find((a) => a.id === prevAtt.id)).toEqual(prevAtt);
      }
      const newAttempts = afterTables.attempts.filter(
        (a) => !beforeTables.attempts.some((ba) => ba.id === a.id)
      );
      expect(newAttempts).toHaveLength(2);
      expect(newAttempts.every((a) => a.pinned_content_release_id === DEMOF_REL_V1)).toBe(true);

      // 10. attempt_items — prior AF rows identical; demof-mock-1 rows have null scenario_id & 0..7 item_position
      const priorAttemptIds = new Set(beforeTables.attempts.map((a) => String(a.id)));
      expect(
        afterTables.attempt_items.filter((ai) => priorAttemptIds.has(String(ai.attempt_id)))
      ).toEqual(beforeTables.attempt_items);
      const demoMockItems = afterTables.attempt_items.filter(
        (ai) => ai.attempt_id === demoMockRun.attemptId
      );
      expect(demoMockItems.map((i) => i.item_position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(demoMockItems.every((i) => i.scenario_id === null)).toBe(true);

      // 11. responses — prior AF responses identical; demo-f responses added
      expect(
        afterTables.responses.filter((r) => priorAttemptIds.has(String(r.attempt_id)))
      ).toEqual(beforeTables.responses);
      expect(
        afterTables.responses.filter((r) => r.attempt_id === demoMockRun.attemptId)
      ).toHaveLength(8);

      // 12. attempt_outcomes — prior AF outcomes identical; demo-f outcomes added
      expect(
        afterTables.attempt_outcomes.filter((ao) => priorAttemptIds.has(String(ao.attempt_id)))
      ).toEqual(beforeTables.attempt_outcomes);
      expect(afterTables.attempt_outcomes.length).toBe(beforeTables.attempt_outcomes.length + 2);

      // 13. attempt_outcome_items — prior AF rows identical; demo-f mock rows reference demof-ts-1..8
      expect(
        afterTables.attempt_outcome_items.filter((aoi) =>
          priorAttemptIds.has(String(aoi.attempt_id))
        )
      ).toEqual(beforeTables.attempt_outcome_items);
      const demoMockOutcomeItems = afterTables.attempt_outcome_items.filter(
        (aoi) => aoi.attempt_id === demoMockRun.attemptId
      );
      expect(
        demoMockOutcomeItems.map((i) => i.primary_task_statement_id).sort()
      ).toEqual([
        'demof-ts-1',
        'demof-ts-2',
        'demof-ts-3',
        'demof-ts-4',
        'demof-ts-5',
        'demof-ts-6',
        'demof-ts-7',
        'demof-ts-8',
      ]);

      // 14. mock_results — AF row identical; demof-mock-1 row has 8 Exam Domains & empty scenario_breakdown_json
      expect(
        afterTables.mock_results.filter((mr) => priorAttemptIds.has(String(mr.attempt_id)))
      ).toEqual(beforeTables.mock_results);
      const demoMrRow = afterTables.mock_results.find(
        (mr) => mr.attempt_id === demoMockRun.attemptId
      )!;
      expect((demoMrRow.domain_breakdown_json as unknown[]).length).toBe(8);
      expect(demoMrRow.scenario_breakdown_json).toEqual([]);

      // 15. review_flags — AF flags identical; demof- flags added cleanly
      expect(
        afterTables.review_flags.filter((rf) => !String(rf.task_statement_id).startsWith('demof-'))
      ).toEqual(beforeTables.review_flags);
      expect(
        afterTables.review_flags.filter((rf) => String(rf.task_statement_id).startsWith('demof-'))
      ).toHaveLength(3);

      // 16. fix_rounds — F1 (`ccar-f`) untouched and open; F2 (`demo-f`) open beside it
      expect(afterTables.fix_rounds.find((fr) => fr.id === f1RoundId)).toEqual(
        beforeTables.fix_rounds.find((fr) => fr.id === f1RoundId)
      );
      const f2Row = afterTables.fix_rounds.find((fr) => fr.id === f2RoundId)!;
      expect(f2Row.exam_id).toBe('demo-f');
      expect(f2Row.status).toBe('open');

      // 17. recall_items — misses from steps 6-8 (Shared Lesson L + demof-lesson-own) scheduled for tomorrow (2026-12-31);
      //     unrelated AF items (e.g. topic-1-1-lesson-2) stay byte-for-byte identical.
      const beforeRecallAfUnrelated = beforeTables.recall_items.filter(
        (ri) => ri.lesson_id !== SHARED_LESSON_ID && !String(ri.lesson_id).startsWith('demof-')
      );
      const afterRecallAfUnrelated = afterTables.recall_items.filter(
        (ri) => ri.lesson_id !== SHARED_LESSON_ID && !String(ri.lesson_id).startsWith('demof-')
      );
      expect(afterRecallAfUnrelated).toEqual(beforeRecallAfUnrelated);
      const scheduledLRecall = afterTables.recall_items.filter(
        (ri) => ri.lesson_id === SHARED_LESSON_ID
      );
      expect(scheduledLRecall.length).toBeGreaterThanOrEqual(2);
      expect(
        scheduledLRecall.every((ri) => String(ri.due_local_date).startsWith('2026-12-31'))
      ).toBe(true);
      const scheduledDemoOwnRecall = afterTables.recall_items.filter(
        (ri) => ri.lesson_id === DEMOF_OWN_LESSON_ID
      );
      expect(scheduledDemoOwnRecall.length).toBeGreaterThanOrEqual(1);
      expect(
        scheduledDemoOwnRecall.every((ri) => String(ri.due_local_date).startsWith('2026-12-31'))
      ).toBe(true);

      // 18. recall_finished_lessons — one row added for L; unrelated AF rows untouched
      expect(
        afterTables.recall_finished_lessons.filter((r) => r.lesson_id !== SHARED_LESSON_ID)
      ).toEqual(beforeTables.recall_finished_lessons);
      expect(
        afterTables.recall_finished_lessons.filter((r) => r.lesson_id === SHARED_LESSON_ID)
      ).toHaveLength(1);

      // 19. recall_daily_sessions — already-opened AF daily set stays byte-for-byte identical across Steps 1-12
      expect(afterTables.recall_daily_sessions).toEqual(beforeTables.recall_daily_sessions);

      // 20. recall_learner_settings — untouched across Steps 1-12
      expect(afterTables.recall_learner_settings).toEqual(beforeTables.recall_learner_settings);

      // ======================================================================
      // Post-diff runtime link-rebuild checks (Step 9 & Table 19):
      // Corrupt stored hrefs in fix_rounds.steps_json and recall_daily_sessions.items_json
      // and confirm reads ignore stored URLs and rebuild from Lesson, Step, and row exam_id
      // ======================================================================
      await pool.query(
        `UPDATE fix_rounds
            SET steps_json = (
              SELECT jsonb_agg(elem || '{"href":"/corrupted/stale-url"}'::jsonb)
                FROM jsonb_array_elements(steps_json) AS elem
            )
          WHERE id IN ($1, $2)`,
        [f1RoundId, f2RoundId]
      );
      const [rebuiltF1, rebuiltF2] = await Promise.all([
        getActiveFixRoundForLearner(pool, ownerMixed.id, 'ccar-f', { includeExamParam: true }),
        getActiveFixRoundForLearner(pool, ownerMixed.id, 'demo-f', { includeExamParam: true }),
      ]);
      expect(rebuiltF1!.currentStep.href).not.toContain('/corrupted/stale-url');
      expect(rebuiltF1!.currentStep.href).toContain('exam=ccar-f');
      expect(rebuiltF2!.currentStep.href).not.toContain('/corrupted/stale-url');
      expect(rebuiltF2!.currentStep.href).toContain('exam=demo-f');

      // Corrupt stored stepHref inside recall_daily_sessions.items_json and verify rebuild on read
      await pool.query(
        `UPDATE recall_daily_sessions
            SET items_json = (
              SELECT jsonb_agg(
                elem || '{"answered":true,"isCorrect":true,"stepHref":"/corrupted/recall-url"}'::jsonb
              )
                FROM jsonb_array_elements(items_json) AS elem
            )
          WHERE learner_id = $1 AND exam_id = 'ccar-f'`,
        [ownerMixed.id]
      );
      const rebuiltRecallRes = await recallSessionGet(
        makeAuthGet('/api/recall/session?exam=ccar-f', token)
      );
      expect(rebuiltRecallRes.status).toBe(200);
      const rebuiltRecall = (await rebuiltRecallRes.json()) as {
        session: { questions: Array<{ stepHref: string | null }> };
      };
      expect(rebuiltRecall.session.questions[0].stepHref).not.toContain('/corrupted/recall-url');
      expect(rebuiltRecall.session.questions[0].stepHref).toContain('exam=ccar-f');
    }, 120_000);

    it('Step 8 mock-expiry sub-check: expiring an overdue demo-f mock while viewing AF closes ONLY demo-f Fix Rounds and never F1', async () => {
      clock.set('2026-12-30T16:00:00Z');
      const learner = await upsertLearnerByWorkOsUserId(
        'wos_214_p3_expiry',
        'owner-expiry@example.com'
      );
      await setPreviewAccess({
        email: 'owner-expiry@example.com',
        enabled: true,
        databaseUrl: db.connectionString,
      });
      const token = mintLongSessionToken({
        workosUserId: learner.workosUserId,
        email: learner.email,
      });

      // Create open F1 (ccar-f from mock-1) and open F2 (demo-f from demof-tt-1)
      const afMk = await runAssessmentAttemptViaApi({
        formId: AF_MOCK_FORM_ID,
        token,
        correctByItemId: AF_MOCK_CORRECT,
        wrongItemIds: new Set(['item_af_mk_01']),
        clock,
      });
      const f1 = (await (
        await fixRoundsPost(makeAuthPost('/api/fix-rounds', { attemptId: afMk.attemptId }, token))
      ).json()) as { ok: true; roundId: string };

      const dmTt = await runAssessmentAttemptViaApi({
        formId: DEMOF_TT_FORM_ID,
        token,
        correctByItemId: DEMOF_TT_CORRECT,
        wrongItemIds: new Set(['demof-q-alpha-01', 'demof-q-alpha-02']),
        clock,
      });
      const f2Res = await fixRoundsPost(
        makeAuthPost('/api/fix-rounds', { attemptId: dmTt.attemptId }, token)
      );
      expect(f2Res.status).toBe(200);
      const f2 = (await f2Res.json()) as { ok: true; roundId: string };
      expect(f2.roundId).toBeTruthy();

      // Start the first_attempt demo-f mock exam, then advance clock past 7200s expiry
      const startDemoMock = await assessmentStartPost(
        makeAuthPost(`/api/assessments/${DEMOF_MOCK_FORM_ID}/start`, {}, token),
        { params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }) }
      );
      expect(startDemoMock.status).toBe(201);
      const expiringMockAtt = (await startDemoMock.json()) as { attemptId: string };

      clock.advanceMs(7_300_000); // > 7200s

      // Trigger lazy mock expiry while viewing Architect Foundations Course home!
      const afHomeRes = await courseHomeGet(makeAuthGet('/api/course/home?exam=ccar-f', token));
      expect(afHomeRes.status).toBe(200);

      const attStatus = await pool.query<{ status: string }>(
        `SELECT status FROM attempts WHERE id = $1`,
        [expiringMockAtt.attemptId]
      );
      expect(attStatus.rows[0].status).toBe('expired');

      const roundsAfterExpiry = await pool.query<{ id: string; exam_id: string; status: string }>(
        `SELECT id, exam_id, status FROM fix_rounds WHERE id IN ($1, $2) ORDER BY exam_id ASC`,
        [f1.roundId, f2.roundId]
      );
      expect(roundsAfterExpiry.rows).toEqual([
        { id: f1.roundId, exam_id: 'ccar-f', status: 'open' },
        { id: f2.roundId, exam_id: 'demo-f', status: 'stopped' },
      ]);
    }, 60_000);

    it('Step 11 second-Learner sub-check: starting Shared Lesson L only in demo-f leaves last_worked_at NULL so L shows in_progress in AF without taking AF Continue card', async () => {
      clock.set('2026-12-30T19:00:00Z');
      const learner2 = await upsertLearnerByWorkOsUserId(
        'wos_214_p3_second_learner',
        'owner-second@example.com'
      );
      await setPreviewAccess({
        email: 'owner-second@example.com',
        enabled: true,
        databaseUrl: db.connectionString,
      });
      const token2 = mintLongSessionToken({
        workosUserId: learner2.workosUserId,
        email: learner2.email,
      });

      // Start & advance L ONLY under demo-f
      const openL = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`, token2)
      );
      expect(openL.status).toBe(200);
      const opened = (await openL.json()) as { sessionId: string };
      const adv = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: opened.sessionId, action: 'advance_beat', beatIndex: 0, exam: 'demo-f' },
          token2
        )
      );
      expect(adv.status).toBe(200);

      // Verify last_worked_at stays NULL while worked_by_exam['demo-f'] is recorded
      const lpRow = await pool.query<{
        status: string;
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
      }>(
        `SELECT status, last_worked_at, worked_by_exam FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [learner2.id, SHARED_LESSON_ID]
      );
      expect(lpRow.rows[0].status).toBe('in_progress');
      expect(lpRow.rows[0].last_worked_at).toBeNull();
      expect(lpRow.rows[0].worked_by_exam['demo-f']).toBeTruthy();

      // Load AF Course home: L shows in_progress in AF list, yet top card is NOT "Continue" (it is "Next lesson" / "Continue lesson")
      const afHomeRes = await courseHomeGet(makeAuthGet('/api/course/home?exam=ccar-f', token2));
      expect(afHomeRes.status).toBe(200);
      const afHome = (await afHomeRes.json()) as CourseHomeDTO;
      const lInAf = afHome.examDomains[0].topics
        .find((t) => t.topicId === 'topic-1-1')!
        .lessons.find((l) => l.lessonId === SHARED_LESSON_ID)!;
      expect(lInAf.status).toBe('in_progress');
      expect(afHome.primaryAction.kind).not.toBe('continue_lesson');
      expect(afHome.primaryAction.label).not.toBe('Continue');
    }, 60_000);

    it('Part 4B recall sub-cases: unopened cross-exam daily-set exclusion (including /questions redirect to /course?exam=ccar-f at zero) and isolated demo-f Skip today', async () => {
      // Seed yesterday so due item becomes due today (`2026-12-31`)
      clock.set('2026-12-30T20:00:00Z');
      const ownerRecall = await upsertLearnerByWorkOsUserId(
        'wos_214_p4_recall',
        'owner-recall@example.com'
      );
      await setPreviewAccess({
        email: 'owner-recall@example.com',
        enabled: true,
        databaseUrl: db.connectionString,
      });
      const token = mintLongSessionToken({
        workosUserId: ownerRecall.workosUserId,
        email: ownerRecall.email,
      });

      // Seed ONE due Shared Lesson Step (topic-1-1-lesson-1, beat_2_stop_reason_branching) due on 2026-12-31
      await pool.query(
        `INSERT INTO recall_items (
           id, learner_id, target_key, lesson_id, beat_id, preferred_quiz_asset_id,
           source_kind, stage, due_local_date, queued_at, created_at, updated_at
         ) VALUES (
           'rci_p4_shared_only', $1, $2, $3, 'beat_2_stop_reason_branching',
           'asset_d1_t1_l1_quiz_1', 'missed', 'pending_first', '2026-12-31', $4, $4, $4
         )`,
        [
          ownerRecall.id,
          `${SHARED_LESSON_ID}::beat_2_stop_reason_branching`,
          SHARED_LESSON_ID,
          clock.now(),
        ]
      );

      // Advance clock to tomorrow (`2026-12-31`)
      clock.set('2026-12-31T10:00:00Z');

      // Open demo-f's daily set FIRST -> due Shared Lesson item now sits unanswered in demo-f's set today
      const demoDailyRes = await recallSessionGet(
        makeAuthGet('/api/recall/session?exam=demo-f', token)
      );
      expect(demoDailyRes.status).toBe(200);
      const demoDaily = (await demoDailyRes.json()) as {
        ok: true;
        session: { sessionId: string; questions: Array<{ answered: boolean }> } | null;
      };
      expect(demoDaily.session).not.toBeNull();
      expect(demoDaily.session!.questions).toHaveLength(1);
      expect(demoDaily.session!.questions[0].answered).toBe(false);

      // AF's unopened daily set must EXCLUDE that unanswered item -> 0 due items remain -> recall card hidden
      const afHomeRes = await courseHomeGet(makeAuthGet('/api/course/home?exam=ccar-f', token));
      expect(afHomeRes.status).toBe(200);
      const afHome = (await afHomeRes.json()) as CourseHomeDTO;
      expect(afHome.primaryAction.kind).not.toBe('recall_questions');

      // GET /api/recall/session?exam=ccar-f returns null (0 remaining)
      const afRecallApi = await recallSessionGet(
        makeAuthGet('/api/recall/session?exam=ccar-f', token)
      );
      expect(afRecallApi.status).toBe(200);
      expect(await afRecallApi.json()).toEqual({ ok: true, session: null });

      // SSR /questions redirects to /course?exam=ccar-f (matching #209's 2+-open-Courses rule!)
      ssrHoisted.currentLearner = {
        learnerId: ownerRecall.id,
        workosUserId: ownerRecall.workosUserId,
        userId: ownerRecall.workosUserId,
        email: ownerRecall.email,
        authMethod: 'cookie',
        sessionId: 'sess_p4_recall',
        isGuest: false,
        canOpenHiddenCourses: true,
        chosenExamId: null,
      };
      await expectSsrRedirect(
        () => RecallQuestionsPage({ searchParams: Promise.resolve({}) }),
        '/course?exam=ccar-f'
      );

      // Sub-case B: Trigger "Skip today" for demo-f -> records skipped_by_exam['demo-f'] without touching AF skipped_local_date or ccar-f
      const skipRes = await recallSkipPost(
        makeAuthPost('/api/recall/skip', { exam: 'demo-f' }, token)
      );
      expect(skipRes.status).toBe(200);

      const settingsRes = await pool.query<{
        skipped_local_date: Date | string | null;
        skipped_by_exam: Record<string, string>;
      }>(
        `SELECT skipped_local_date, skipped_by_exam FROM recall_learner_settings WHERE learner_id = $1`,
        [ownerRecall.id]
      );
      expect(settingsRes.rows).toHaveLength(1);
      expect(settingsRes.rows[0].skipped_by_exam['demo-f']).toBe('2026-12-31');
      expect(settingsRes.rows[0].skipped_by_exam['ccar-f']).toBeUndefined();
      expect(settingsRes.rows[0].skipped_local_date).toBeNull();
    }, 60_000);
  });

  // ==========================================================================
  // PART 5: Home-only Shared Lesson fix
  // ==========================================================================
  describe('Part 5: Architect Foundations-only Shared Lesson fix', () => {
    it('propagates edited topic-1-1-lesson-1 text & widget to unfinished learners in BOTH Courses without republishing demo-f or resetting Step position/chat', async () => {
      clock.set('2026-12-31T12:00:00Z');
      const afLearner = await upsertLearnerByWorkOsUserId(
        'wos_214_p5_af',
        'p5-af@example.com'
      );
      const demoLearner = await upsertLearnerByWorkOsUserId(
        'wos_214_p5_demo',
        'p5-demo@example.com'
      );
      await setPreviewAccess({
        email: 'p5-demo@example.com',
        enabled: true,
        databaseUrl: db.connectionString,
      });
      const afToken = mintLongSessionToken({
        workosUserId: afLearner.workosUserId,
        email: afLearner.email,
      });
      const demoToken = mintLongSessionToken({
        workosUserId: demoLearner.workosUserId,
        email: demoLearner.email,
      });

      // Start unfinished sessions on topic-1-1-lesson-1 in both Courses with prior chat & Step position
      const afSessInit = (await (
        await lessonSessionGet(
          makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=ccar-f`, afToken)
        )
      ).json()) as { sessionId: string };
      for (const idx of [0, 1]) {
        const advRes = await lessonProgressPost(
          makeAuthPost(
            '/api/lesson/progress',
            { sessionId: afSessInit.sessionId, action: 'advance_beat', beatIndex: idx, exam: 'ccar-f' },
            afToken
          )
        );
        expect(advRes.status).toBe(200);
      }
      nextFakeTutorReply = 'AF prior chat reply preserved across home fix [1].';
      const afPriorTurn = await sendTutorTurnViaApi({
        sessionId: afSessInit.sessionId,
        text: 'Remember my AF question before the fix.',
        token: afToken,
        exam: 'ccar-f',
        beatIndex: 2,
        beatId: 'beat_3_tool_result_feedback',
        lessonView: 'step',
      });
      expect(afPriorTurn.status).toBe(200);

      const demoSessInit = (await (
        await lessonSessionGet(
          makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`, demoToken)
        )
      ).json()) as { sessionId: string };
      const demoAdvRes = await lessonProgressPost(
        makeAuthPost(
          '/api/lesson/progress',
          { sessionId: demoSessInit.sessionId, action: 'advance_beat', beatIndex: 0, exam: 'demo-f' },
          demoToken
        )
      );
      expect(demoAdvRes.status).toBe(200);
      nextFakeTutorReply = 'Demo prior chat reply preserved across home fix [1].';
      const demoPriorTurn = await sendTutorTurnViaApi({
        sessionId: demoSessInit.sessionId,
        text: 'Remember my demo-f question before the fix.',
        token: demoToken,
        exam: 'demo-f',
        beatIndex: 1,
        beatId: 'beat_2_stop_reason_branching',
        lessonView: 'step',
      });
      expect(demoPriorTurn.status).toBe(200);

      // Publish & activate edited copy of topic-1-1-lesson-1 in Architect Foundations ONLY
      const updatedExplainSentence =
        'Updated in Home v2: verify every harness tool return path cleanly.';
      const updatedWidgetTitle = 'Visit Request Flow (Home v2 Updated Widget)';
      const ccarfDirV2 = await buildTempCcarFReleaseDir({
        rootDir: path.join(tempRoot, 'ccar-f-v2'),
        versionLabel: 'ccar-f-journey-v2-home-fix',
        namespace: CCARF_NS_V2,
        editLesson1ExplainAppend: updatedExplainSentence,
        editLesson1WidgetTitle: updatedWidgetTitle,
      });

      const pubV2 = await publishRelease({
        dir: ccarfDirV2,
        exam: 'ccar-f',
        releaseId: CCARF_REL_V2,
        namespace: CCARF_NS_V2,
        releaseProfile: 'fixture_slice',
        withStepSources: true,
        pineconeAdapter,
        goldenQueries: CCARF_SUBSET_GOLDEN_QUERIES,
        enforceLatencyGate: false,
        databaseUrl: db.connectionString,
        actor: 'journey-suite',
      });
      expect(pubV2.ok).toBe(true);

      const actV2 = await activateRelease({
        exam: 'ccar-f',
        releaseId: CCARF_REL_V2,
        namespace: CCARF_NS_V2,
        releaseProfile: 'fixture_slice',
        pineconeAdapter,
        goldenQueries: CCARF_SUBSET_GOLDEN_QUERIES,
        enforceLatencyGate: false,
        databaseUrl: db.connectionString,
        actor: 'journey-suite',
        reason: 'home-only shared lesson fix for Part 5',
      });
      expect(actV2.ok).toBe(true);

      // Confirm demo-f was NOT republished (row 90 still points to DEMOF_REL_V1!)
      const activeCheck = await pool.query<{ exam_id: string; content_release_id: string }>(
        `SELECT exam_id, content_release_id FROM active_release ORDER BY singleton_id ASC`
      );
      expect(activeCheck.rows).toEqual([
        { exam_id: 'ccar-f', content_release_id: CCARF_REL_V2 },
        { exam_id: 'demo-f', content_release_id: DEMOF_REL_V1 },
      ]);

      // Re-open in AF -> sees updated Step 1 text & widget, keeps Step 3 (beatIndex 2) & chat!
      const afAfterRes = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=ccar-f`, afToken)
      );
      expect(afAfterRes.status).toBe(200);
      const afAfter = (await afAfterRes.json()) as {
        sessionId: string;
        pinnedContentReleaseId: string;
        progress: { currentBeatIndex: number };
        beats: Array<{ beatId: string; learner?: { explain?: string } }>;
        surfaces: PersistedSurfaceDTO[];
        messages: Array<{ parts?: Array<{ text?: string }> }>;
      };
      expect(afAfter.sessionId).toBe(afSessInit.sessionId);
      expect(afAfter.pinnedContentReleaseId).toBe(CCARF_REL_V2);
      expect(afAfter.progress.currentBeatIndex).toBe(2);
      expect(afAfter.beats[0].learner?.explain).toContain(updatedExplainSentence);
      expect(
        JSON.stringify(
          afAfter.surfaces.find((s) => s.assetId === 'asset_d1_t1_l1_visit_request')
        )
      ).toContain(updatedWidgetTitle);
      expect(JSON.stringify(afAfter.messages)).toContain('Remember my AF question before the fix.');

      // Re-open in demo-f -> ALSO sees updated Home Step 1 text & widget, keeps Step 2 (beatIndex 1), chat, AND demo-f Step 2 overlay!
      const demoAfterRes = await lessonSessionGet(
        makeAuthGet(`/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`, demoToken)
      );
      expect(demoAfterRes.status).toBe(200);
      const demoAfter = (await demoAfterRes.json()) as {
        sessionId: string;
        pinnedContentReleaseId: string;
        progress: { currentBeatIndex: number };
        beats: Array<{ beatId: string; learner?: { explain?: string } }>;
        surfaces: PersistedSurfaceDTO[];
        messages: Array<{ parts?: Array<{ text?: string }> }>;
      };
      expect(demoAfter.sessionId).toBe(demoSessInit.sessionId);
      expect(demoAfter.pinnedContentReleaseId).toBe(CCARF_REL_V2);
      expect(demoAfter.progress.currentBeatIndex).toBe(1);
      expect(demoAfter.beats[0].learner?.explain).toContain(updatedExplainSentence);
      expect(
        JSON.stringify(
          demoAfter.surfaces.find((s) => s.assetId === 'asset_d1_t1_l1_visit_request')
        )
      ).toContain(updatedWidgetTitle);
      expect(JSON.stringify(demoAfter.messages)).toContain(
        'Remember my demo-f question before the fix.'
      );
      // demo-f Step 2 replacement from unchanged demo-f release still applies cleanly
      expect(demoAfter.beats[1].learner?.explain).toContain(
        'Demo – Foundations covers `tool_use`, `end_turn`, and `max_tokens`'
      );
    }, 90_000);
  });

  // ==========================================================================
  // PART 6: Mid-test hiding
  // ==========================================================================
  describe('Part 6: Mid-test hide-course keeps running attempt finishable & abandonable with bare /course back links', () => {
    it('allows ordinary Learner to read, save, submit, and abandon an in-flight demof-tt-1 after hide-course, returns 404 on stale non-attempt writes without touching AF, and unlocks AF tests after abandon', async () => {
      clock.set('2026-12-31T14:00:00Z');
      const ordinary = await upsertLearnerByWorkOsUserId(
        'wos_214_p6_ordinary',
        'ordinary-p6@example.com'
      );
      const token = mintLongSessionToken({
        workosUserId: ordinary.workosUserId,
        email: ordinary.email,
      });
      const ordinaryViewer = {
        learnerId: ordinary.id,
        workosUserId: ordinary.workosUserId,
        userId: ordinary.workosUserId,
        email: ordinary.email,
        isGuest: false,
        canOpenHiddenCourses: false,
        chosenExamId: null,
      };

      // Seed one AF lesson progress row for this ordinary learner so we can verify AF stays untouched
      const afInit = (await (
        await lessonSessionGet(
          makeAuthGet(`/api/lesson/session?lessonId=${AF_SECOND_LESSON_ID}&exam=ccar-f`, token)
        )
      ).json()) as { sessionId: string };
      expect(afInit.sessionId).toBeTruthy();

      try {
        // --- 6A. Start demof-tt-1 while live -> hide-course -> read, save, submit ---
        await pool.query(`UPDATE active_release SET live_since = now() WHERE exam_id = 'demo-f'`);
        const startARes = await assessmentStartPost(
          makeAuthPost(`/api/assessments/${DEMOF_TT_FORM_ID}/start`, {}, token),
          { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
        );
        expect(startARes.status).toBe(201);
        const attA = (await startARes.json()) as { attemptId: string };

        const hide1 = await hideCourse({
          exam: 'demo-f',
          reason: 'Part 6 mid-test hide before submit',
          actor: 'journey-suite',
          databaseUrl: db.connectionString,
        });
        expect(hide1.ok).toBe(true);
        expect(hide1.liveSince).toBeNull();

        // examOfAttempt permits access with isCourseOpen: false
        const resA = await examOfAttempt(ordinaryViewer, attA.attemptId, pool);
        expect(resA).not.toBeNull();
        expect(resA!.isCourseOpen).toBe(false);

        // Reading attempt works and uses bare /course returnUrl (no ?exam=demo-f)
        const getARes = await attemptGet(makeAuthGet(`/api/attempts/${attA.attemptId}`, token), {
          params: Promise.resolve({ attemptId: attA.attemptId }),
        });
        expect(getARes.status).toBe(200);
        const detailA = (await getARes.json()) as ActiveAttemptDetailDTO;
        expect(detailA.returnUrl).toBe('/course');
        expect(detailA.returnUrl).not.toContain('demo-f');

        // Saving a response works while hidden
        const saveARes = await responsePut(
          makeAuthPut(
            `/api/attempts/${attA.attemptId}/responses/0`,
            { selectedOptionId: detailA.items[0].options[0].optionId, sequenceRev: 1 },
            token
          ),
          { params: Promise.resolve({ attemptId: attA.attemptId, itemPosition: '0' }) }
        );
        expect(saveARes.status).toBe(200);

        // Stale demo-f start returns 404 even while attempt is active (checked before attempt_active)
        const staleStartDuringAtt = await assessmentStartPost(
          makeAuthPost(`/api/assessments/${DEMOF_TT_FORM_ID}/start`, {}, token),
          { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
        );
        expect(staleStartDuringAtt.status).toBe(404);

        // Submitting succeeds while hidden, and results carry bare /course returnUrl
        const submitARes = await attemptSubmitPost(
          makeAuthPost(`/api/attempts/${attA.attemptId}/submit`, {}, token),
          { params: Promise.resolve({ attemptId: attA.attemptId }) }
        );
        expect(submitARes.status).toBe(200);
        const resultsARes = await attemptResultsGet(
          makeAuthGet(`/api/attempts/${attA.attemptId}/results`, token),
          { params: Promise.resolve({ attemptId: attA.attemptId }) }
        );
        expect(resultsARes.status).toBe(200);
        const resultsA = (await resultsARes.json()) as AttemptResultsDTO;
        expect(resultsA.returnUrl).toBe('/course');

        // Stale demo-f non-attempt API writes return 404 without touching AF learner rows
        const afBeforeStaleWrites = await snapshotLearnerStateTables(pool, ordinary.id);
        expect(
          (await recallSkipPost(makeAuthPost('/api/recall/skip', { exam: 'demo-f' }, token))).status
        ).toBe(404);
        expect(
          (await fixRoundsPost(makeAuthPost('/api/fix-rounds', { attemptId: attA.attemptId }, token)))
            .status
        ).toBe(404);
        expect(
          (
            await lessonSessionPost(
              makeAuthPost(
                `/api/lesson/session?lessonId=${DEMOF_OWN_LESSON_ID}&exam=demo-f`,
                {},
                token
              )
            )
          ).status
        ).toBe(404);
        expect(
          (
            await lessonProgressGet(
              makeAuthGet(`/api/lesson/progress?lessonId=${DEMOF_OWN_LESSON_ID}`, token)
            )
          ).status
        ).toBe(404);
        const afAfterStaleWrites = await snapshotLearnerStateTables(pool, ordinary.id);
        expect(afAfterStaleWrites).toEqual(afBeforeStaleWrites);

        // --- 6B. Start demof-tt-1 while live -> hide-course -> abandon with bare /course -> AF Topic Test starts cleanly ---
        await pool.query(`UPDATE active_release SET live_since = now() WHERE exam_id = 'demo-f'`);
        const startBRes = await assessmentStartPost(
          makeAuthPost(`/api/assessments/${DEMOF_TT_FORM_ID}/start`, {}, token),
          { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
        );
        expect(startBRes.status).toBe(201);
        const attB = (await startBRes.json()) as { attemptId: string };

        await hideCourse({
          exam: 'demo-f',
          reason: 'Part 6 mid-test hide before abandon',
          actor: 'journey-suite',
          databaseUrl: db.connectionString,
        });

        // While attB is running, AF Topic Test is blocked (409)
        const blockedAf = await assessmentStartPost(
          makeAuthPost(`/api/assessments/${AF_TT_FORM_ID}/start`, {}, token),
          { params: Promise.resolve({ formId: AF_TT_FORM_ID }) }
        );
        expect(blockedAf.status).toBe(409);

        // Abandon attB succeeds with bare /course returnUrl
        const abandonBRes = await attemptAbandonPost(
          makeAuthPost(`/api/attempts/${attB.attemptId}/abandon`, { confirmed: true }, token),
          { params: Promise.resolve({ attemptId: attB.attemptId }) }
        );
        expect(abandonBRes.status).toBe(200);
        const abandonB = (await abandonBRes.json()) as { status: string; returnUrl: string };
        expect(abandonB.status).toBe('abandoned');
        expect(abandonB.returnUrl).toBe('/course');

        // AF Topic Test now starts cleanly!
        const afTtStartRes = await assessmentStartPost(
          makeAuthPost(`/api/assessments/${AF_TT_FORM_ID}/start`, {}, token),
          { params: Promise.resolve({ formId: AF_TT_FORM_ID }) }
        );
        expect(afTtStartRes.status).toBe(201);
        const afTtAtt = (await afTtStartRes.json()) as { attemptId: string };

        // Clean up active AF attempt
        await attemptAbandonPost(
          makeAuthPost(`/api/attempts/${afTtAtt.attemptId}/abandon`, { confirmed: true }, token),
          { params: Promise.resolve({ attemptId: afTtAtt.attemptId }) }
        );
      } finally {
        await pool.query(`UPDATE active_release SET live_since = NULL WHERE exam_id = 'demo-f'`);
      }
    }, 60_000);
  });

  // ==========================================================================
  // PART 7: Independent rollback
  // ==========================================================================
  describe('Part 7: Independent demo-f rollback', () => {
    it('rolls demo-f row 90 back to the first release while leaving row 1 (AF) and all AF learner rows untouched', async () => {
      // Snapshot active_release row 1 and ALL AF learner rows (for owner-mixed from Part 3)
      const afActiveBefore = await pool.query(
        `SELECT singleton_id, exam_id, content_release_id, pinecone_namespace, live_since
           FROM active_release WHERE singleton_id = 1`
      );
      const ownerMixedRow = await pool.query<{ id: string }>(
        `SELECT id FROM learners WHERE workos_user_id = 'wos_214_p3_owner_mixed'`
      );
      const afLearnerId = ownerMixedRow.rows[0].id;
      const afLearnerBefore = await snapshotLearnerStateTables(pool, afLearnerId);

      // Copy content/fixtures/demo-f to temp dir and create a valid second demo-f release
      const demoV2Dir = path.join(tempRoot, 'demo-f-v2');
      await fs.cp(DEMO_F_FIXTURE_DIR, demoV2Dir, { recursive: true });
      const manifestPath = path.join(demoV2Dir, 'release-manifest.yaml');
      const manifestObj = parseYaml(await fs.readFile(manifestPath, 'utf8')) as Record<
        string,
        unknown
      >;
      manifestObj.version_label = 'demo-f-fixture-v2';
      manifestObj.pinecone_namespace = DEMOF_NS_V2;
      await fs.writeFile(manifestPath, stringifyYaml(manifestObj), 'utf8');

      // Publish & activate demo-f v2 (`hidden_course`)
      const pubV2 = await publishRelease({
        dir: demoV2Dir,
        homePublicDir: CONTENT_DIR,
        exam: 'demo-f',
        releaseId: DEMOF_REL_V2,
        namespace: DEMOF_NS_V2,
        releaseProfile: 'hidden_course',
        sampleFingerprints: demoFingerprints,
        pineconeAdapter,
        enforceLatencyGate: false,
        databaseUrl: db.connectionString,
        actor: 'journey-suite',
      });
      expect(pubV2.ok).toBe(true);

      const actV2 = await activateRelease({
        exam: 'demo-f',
        releaseId: DEMOF_REL_V2,
        namespace: DEMOF_NS_V2,
        releaseProfile: 'hidden_course',
        sampleFingerprints: demoFingerprints,
        pineconeAdapter,
        enforceLatencyGate: false,
        databaseUrl: db.connectionString,
        actor: 'journey-suite',
        reason: 'Part 7 second demo-f release before rollback',
      });
      expect(actV2.ok).toBe(true);

      // Verify row 90 moved to DEMOF_REL_V2
      const row90BeforeRollback = await pool.query<{ content_release_id: string }>(
        `SELECT content_release_id FROM active_release WHERE singleton_id = 90`
      );
      expect(row90BeforeRollback.rows[0].content_release_id).toBe(DEMOF_REL_V2);

      // Roll demo-f back via release CLI
      const rb = await rollbackRelease({
        exam: 'demo-f',
        actor: 'journey-suite',
        reason: 'Part 7 independent demo-f rollback verification',
        databaseUrl: db.connectionString,
      });
      expect(rb.ok).toBe(true);
      expect(rb.examId).toBe('demo-f');
      expect(rb.active.contentReleaseId).toBe(DEMOF_REL_V1);
      expect(rb.previous.contentReleaseId).toBe(DEMOF_REL_V2);

      // Verify row 90 returned to DEMOF_REL_V1 while row 1 (AF) and all AF learner rows stay untouched
      const row90AfterRollback = await pool.query<{ content_release_id: string }>(
        `SELECT content_release_id FROM active_release WHERE singleton_id = 90`
      );
      expect(row90AfterRollback.rows[0].content_release_id).toBe(DEMOF_REL_V1);

      const afActiveAfter = await pool.query(
        `SELECT singleton_id, exam_id, content_release_id, pinecone_namespace, live_since
           FROM active_release WHERE singleton_id = 1`
      );
      expect(afActiveAfter.rows).toEqual(afActiveBefore.rows);

      const afLearnerAfter = await snapshotLearnerStateTables(pool, afLearnerId);
      expect(afLearnerAfter).toEqual(afLearnerBefore);
    }, 60_000);
  });

  // ==========================================================================
  // PART 8: Broken-course isolation
  // ==========================================================================
  describe('Part 8: Broken-course isolation', () => {
    it('fails demo-f content checks when a required Task Statement is deleted from syllabus while AF checks & publish succeed with zero blockers', async () => {
      // Break temp copy of demo-f by deleting required Task Statement `demof-ts-3` from syllabus.yaml
      const brokenDemoDir = path.join(tempRoot, 'demo-f-broken');
      await fs.cp(DEMO_F_FIXTURE_DIR, brokenDemoDir, { recursive: true });
      const brokenSyllabusPath = path.join(brokenDemoDir, 'syllabus.yaml');
      const brokenSyllabus = parseYaml(
        await fs.readFile(brokenSyllabusPath, 'utf8')
      ) as SyllabusDocument;
      brokenSyllabus.task_statements = brokenSyllabus.task_statements.filter(
        (ts) => ts.task_statement_id !== 'demof-ts-3'
      );
      await fs.writeFile(brokenSyllabusPath, stringifyYaml(brokenSyllabus), 'utf8');

      // Broken demo-f must fail content checks with blockers
      const qaBroken = await validateContentRelease({
        publicDir: brokenDemoDir,
        homePublicDir: CONTENT_DIR,
        exam: 'demo-f',
        releaseMode: true,
        sampleFingerprints: demoFingerprints,
      });
      expect(qaBroken.ok).toBe(false);
      expect(qaBroken.blockers.length).toBeGreaterThan(0);

      // Architect Foundations checks AND publish still succeed cleanly with ZERO blockers!
      const ccarfDirP8 = await buildTempCcarFReleaseDir({
        rootDir: path.join(tempRoot, 'ccar-f-p8'),
        versionLabel: 'ccar-f-journey-p8-isolated',
        namespace: 'ns-214-ccarf-p8',
      });
      const qaAf = await validateContentRelease({
        publicDir: ccarfDirP8,
        exam: 'ccar-f',
        sampleFingerprints: [],
      });
      expect(qaAf.ok).toBe(true);
      expect(qaAf.blockers).toEqual([]);

      const pubAf = await publishRelease({
        dir: ccarfDirP8,
        exam: 'ccar-f',
        releaseId: 'rel-214-ccarf-p8',
        namespace: 'ns-214-ccarf-p8',
        releaseProfile: 'fixture_slice',
        withStepSources: true,
        pineconeAdapter,
        goldenQueries: CCARF_SUBSET_GOLDEN_QUERIES,
        enforceLatencyGate: false,
        databaseUrl: db.connectionString,
        actor: 'journey-suite',
      });
      expect(pubAf.ok).toBe(true);
      expect(pubAf.gateReport?.ok).toBe(true);
      expect(pubAf.gateReport?.blockers ?? []).toEqual([]);
    }, 60_000);
  });
});
