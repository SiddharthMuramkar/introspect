import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedLearner } from '@/lib/auth/session';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SINGLE_COURSE_PNG_PATH = path.join(
  REPO_ROOT,
  'src/lib/og/assets/opengraph-single-course.png'
);
const MULTI_EXAM_PNG_PATH = path.join(
  REPO_ROOT,
  'src/lib/og/assets/opengraph-multi-exam.png'
);
const EXPECTED_SINGLE_COURSE_SHA256 =
  'fa9d4000cb57d0a383f69b9bb0ab6196ce3d2584d7f1cb1e754483290446efcc';
const EXPECTED_MULTI_EXAM_SHA256 =
  '39ddb38f6279db2e12978c7a0e9ca8de6c65befb6a9ca5be887fd63ae9d7ba8d';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const REL_CCARF = 'rel-meta-227-ccarf';
const REL_DEMOF = 'rel-meta-227-demof';
const NS_CCARF = 'ns-meta-227-ccarf';
const NS_DEMOF = 'ns-meta-227-demof';

const SHARED_LESSON_ID = 'topic-1-1-lesson-1';
const CCARF_OWN_LESSON_ID = 'topic-1-1-lesson-2';
const DEMOF_OWN_LESSON_ID = 'demof-topic-1-lesson-1';

const CCARF_TOPIC_ID = 'topic-1-1';
const DEMOF_TOPIC_ID = 'demof-topic-1';

const CCARF_TT_FORM_ID = 'tt-1-1-end';
const DEMOF_TT_FORM_ID = 'demof-tt-1';

const CCARF_MOCK_FORM_ID = 'mock-exam-1';
const DEMOF_MOCK_FORM_ID = 'demof-mock-1';

const hoisted = vi.hoisted(() => ({
  cookiesMap: new Map<string, string>(),
  currentLearner: null as AuthenticatedLearner | null,
  learnerError: null as Error | null,
  dbPool: null as Pool | null,
  dbOutageError: null as Error | null,
  extraActiveReleaseRows: null as
    | Array<{
        singleton_id: number;
        exam_id: string;
        content_release_id: string;
        pinecone_namespace: string;
        live_since: Date | null;
        exam_guide_version: string | null;
      }>
    | null,
  getMockExamBriefingForLearner: vi.fn(),
  getAssessmentBriefing: vi.fn(),
  getAttemptForLearner: vi.fn(),
}));

vi.mock('next/font/google', () => ({
  Hanken_Grotesk: () => ({ variable: '--font-hanken-grotesk' }),
  JetBrains_Mono: () => ({ variable: '--font-jetbrains-mono' }),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'introclaude.online' }),
  cookies: async () => ({
    get: (name: string) => {
      const val = hoisted.cookiesMap.get(name);
      return val === undefined ? undefined : { name, value: val };
    },
    getAll: () => Array.from(hoisted.cookiesMap.entries(), ([name, value]) => ({ name, value })),
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

vi.mock('@/lib/auth/session', () => ({
  getCurrentLearner: vi.fn(async () => {
    if (hoisted.learnerError) {
      throw hoisted.learnerError;
    }
    return hoisted.currentLearner;
  }),
}));

vi.mock('@/lib/db/pool', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/pool')>();
  return {
    ...actual,
    getDbPool: vi.fn(async () => {
      if (hoisted.dbOutageError) {
        throw hoisted.dbOutageError;
      }
      if (!hoisted.dbPool) {
        throw new Error('Test DB pool not initialized');
      }
      return hoisted.dbPool;
    }),
  };
});

vi.mock('@/lib/mocks/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mocks/service')>();
  return {
    ...actual,
    getMockExamBriefingForLearner: hoisted.getMockExamBriefingForLearner,
  };
});

vi.mock('@/lib/assessments/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/assessments/service')>();
  return {
    ...actual,
    getAssessmentBriefing: hoisted.getAssessmentBriefing,
    getAttemptForLearner: hoisted.getAttemptForLearner,
  };
});

import { config as proxyConfig } from '@/proxy';
import { generateMetadata as generateRootMetadata } from '@/app/layout';
import robots from '@/app/robots';
import sitemap, * as sitemapModule from '@/app/sitemap';
import * as ogImageModule from '@/app/opengraph-image/route';
import { generateMetadata as generateCourseMetadata } from '@/app/course/page';
import { generateMetadata as generateAboutExamMetadata } from '@/app/course/overview/page';
import { generateMetadata as generateMocksMetadata } from '@/app/mocks/page';
import { generateMetadata as generateMockBriefingMetadata } from '@/app/mocks/[formId]/page';
import { generateMetadata as generateTopicMetadata } from '@/app/topics/[topicId]/page';
import { generateMetadata as generateTopicTestMetadata } from '@/app/topics/[topicId]/tests/[formId]/page';
import { generateMetadata as generateLessonMetadata } from '@/app/lessons/[lessonId]/page';
import { generateMetadata as generateAttemptMetadata } from '@/app/attempts/[attemptId]/page';
import { generateMetadata as generateResultsMetadata } from '@/app/attempts/[attemptId]/results/page';
import { generateMetadata as generateDebriefMetadata } from '@/app/attempts/[attemptId]/debrief/page';
import { generateMetadata as generateQuestionsMetadata } from '@/app/questions/page';
import { examOfAttempt, openExams } from '@/lib/content/exam-visibility';

function renderTabTitle(meta: { title?: unknown }, template = '%s · Introclaude'): string {
  const raw = typeof meta.title === 'string' ? meta.title : '';
  return template.replace('%s', raw);
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readPngDimensions(buf: Buffer): { width: number; height: number } {
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

async function seedRelease(
  pool: Pool,
  params: {
    releaseId: string;
    namespace: string;
    examId: string;
    guideVersion: string;
    topicId: string;
    topicTitle: string;
    lessons: readonly { lessonId: string; title: string; learnerTitle?: string }[];
  }
): Promise<void> {
  const courseId = `${params.examId}-course`;
  const domainId = params.examId === 'ccar-f' ? 'd1' : `${params.examId.replace('-', '')}-d1`;
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v1', '{}'::jsonb, $3)`,
    [params.releaseId, `hash_${params.releaseId}`, params.examId]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace)
     VALUES ($1, $2)`,
    [params.releaseId, params.namespace]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      params.releaseId,
      courseId,
      `Course ${params.examId}`,
      params.examId.toUpperCase(),
      params.guideVersion,
    ]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, $2, $3, 'Domain 1', 100, 1)`,
    [params.releaseId, domainId, courseId]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
     VALUES ($1, $2, $3, $4, 1)`,
    [params.releaseId, params.topicId, domainId, params.topicTitle]
  );
  for (let i = 0; i < params.lessons.length; i += 1) {
    const lesson = params.lessons[i];
    await pool.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug,
         display_order, is_lab, blueprint_json, content_sha256
       )
       VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7::jsonb, $8)`,
      [
        params.releaseId,
        lesson.lessonId,
        params.topicId,
        lesson.title,
        `slug-${lesson.lessonId}`,
        i + 1,
        JSON.stringify(lesson.learnerTitle ? { learner_title: lesson.learnerTitle } : {}),
        `sha_${params.releaseId}_${lesson.lessonId}`,
      ]
    );
  }
}

async function setActiveReleaseRow(
  pool: Pool,
  params: {
    rowNumber: number;
    examId: string;
    releaseId: string;
    namespace: string;
    liveSince: Date | null;
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO active_release (
       singleton_id, content_release_id, pinecone_namespace, exam_id, live_since
     )
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (singleton_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           exam_id = EXCLUDED.exam_id,
           live_since = EXCLUDED.live_since`,
    [
      params.rowNumber,
      params.releaseId,
      params.namespace,
      params.examId,
      params.liveSince,
    ]
  );
}

async function seedAttemptRow(
  pool: Pool,
  params: {
    attemptId: string;
    learnerId: string;
    formId: string;
    formKind: 'topic_test' | 'mock_exam';
    topicId: string | null;
    pinnedReleaseId: string;
    pinnedNamespace: string;
    status: 'in_progress' | 'submitted' | 'abandoned' | 'expired';
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO attempts (
       id, learner_id, form_id, form_kind, topic_id,
       pinned_content_release_id, pinned_corpus_namespace, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      params.attemptId,
      params.learnerId,
      params.formId,
      params.formKind,
      params.topicId,
      params.pinnedReleaseId,
      params.pinnedNamespace,
      params.status,
    ]
  );
}

function wrapPool(inner: Pool): Pool {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        return async (
          sql: string | { text: string },
          params?: unknown[]
        ): Promise<QueryResult<QueryResultRow>> => {
          const text = typeof sql === 'string' ? sql : sql.text;
          if (hoisted.dbOutageError) {
            throw hoisted.dbOutageError;
          }
          if (
            hoisted.extraActiveReleaseRows !== null &&
            /\bFROM\s+active_release\b/i.test(text)
          ) {
            return {
              command: 'SELECT',
              rowCount: hoisted.extraActiveReleaseRows.length,
              oid: 0,
              fields: [],
              rows: hoisted.extraActiveReleaseRows,
            };
          }
          return target.query(sql as string, params);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describe('Issue #227 — Exam browser tabs, About description, visitor-only root metadata, dynamic /opengraph-image, and sitemap', () => {
  let testDb: IsolatedTestDatabase;
  let rawPool: Pool;
  let ordinaryLearner: AuthenticatedLearner;
  let previewLearner: AuthenticatedLearner;
  let otherLearner: AuthenticatedLearner;

  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    VERCEL_ENV: process.env.VERCEL_ENV,
    AUTH_SIGN_UP_ENABLED: process.env.AUTH_SIGN_UP_ENABLED,
  };

  async function setDemoLiveSince(liveSince: Date | null): Promise<void> {
    await setActiveReleaseRow(rawPool, {
      rowNumber: 5,
      examId: 'demo-f',
      releaseId: REL_DEMOF,
      namespace: NS_DEMOF,
      liveSince,
    });
  }

  beforeAll(async () => {
    testDb = await createIsolatedTestDatabase('exam_meta_og_227');
    process.env.DATABASE_URL = testDb.connectionString;
    process.env.DATABASE_URL_UNPOOLED = testDb.connectionString;
    process.env.APP_ORIGIN = 'https://introclaude.online';
    delete process.env.VERCEL_ENV;
    delete process.env.AUTH_SIGN_UP_ENABLED;

    await runMigrations({ connectionString: testDb.connectionString });
    rawPool = new Pool({ connectionString: testDb.connectionString });
    hoisted.dbPool = wrapPool(rawPool);

    await seedRelease(rawPool, {
      releaseId: REL_CCARF,
      namespace: NS_CCARF,
      examId: 'ccar-f',
      guideVersion: 'v1.2',
      topicId: CCARF_TOPIC_ID,
      topicTitle: 'How agents loop',
      lessons: [
        {
          lessonId: SHARED_LESSON_ID,
          title: 'How an agent knows when to stop',
        },
        {
          lessonId: CCARF_OWN_LESSON_ID,
          title: 'Debugging a stuck agent loop',
        },
      ],
    });
    await seedRelease(rawPool, {
      releaseId: REL_DEMOF,
      namespace: NS_DEMOF,
      examId: 'demo-f',
      guideVersion: '1.0',
      topicId: DEMOF_TOPIC_ID,
      topicTitle: 'Demo core requests',
      lessons: [
        {
          lessonId: DEMOF_OWN_LESSON_ID,
          title: 'Sending your first demo request',
        },
        {
          lessonId: SHARED_LESSON_ID,
          title: 'How an agent knows when to stop',
        },
      ],
    });

    await setActiveReleaseRow(rawPool, {
      rowNumber: 1,
      examId: 'ccar-f',
      releaseId: REL_CCARF,
      namespace: NS_CCARF,
      liveSince: new Date('2026-12-01T00:00:00Z'),
    });
    await setDemoLiveSince(null);

    const insertLearner = async (params: {
      workosUserId: string;
      email: string;
      canOpenHiddenCourses: boolean;
    }): Promise<AuthenticatedLearner> => {
      const res = await rawPool.query<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email, can_open_hidden_courses)
         VALUES ($1, $2, $3)
         RETURNING id::text AS id`,
        [params.workosUserId, params.email, params.canOpenHiddenCourses]
      );
      const learnerId = res.rows[0].id;
      return {
        learnerId,
        workosUserId: params.workosUserId,
        userId: learnerId,
        email: params.email,
        authMethod: 'test_cookie',
        sessionId: null,
        isGuest: false,
        canOpenHiddenCourses: params.canOpenHiddenCourses,
        chosenExamId: null,
      };
    };

    ordinaryLearner = await insertLearner({
      workosUserId: 'wos_meta_227_ordinary',
      email: 'ordinary@meta227.test',
      canOpenHiddenCourses: false,
    });
    previewLearner = await insertLearner({
      workosUserId: 'wos_meta_227_preview',
      email: 'preview@meta227.test',
      canOpenHiddenCourses: true,
    });
    otherLearner = await insertLearner({
      workosUserId: 'wos_meta_227_other',
      email: 'other@meta227.test',
      canOpenHiddenCourses: false,
    });

    await seedAttemptRow(rawPool, {
      attemptId: 'att_meta_ccarf_ord',
      learnerId: ordinaryLearner.learnerId,
      formId: CCARF_MOCK_FORM_ID,
      formKind: 'mock_exam',
      topicId: null,
      pinnedReleaseId: REL_CCARF,
      pinnedNamespace: NS_CCARF,
      status: 'submitted',
    });
    await seedAttemptRow(rawPool, {
      attemptId: 'att_meta_demof_ord',
      learnerId: ordinaryLearner.learnerId,
      formId: DEMOF_MOCK_FORM_ID,
      formKind: 'mock_exam',
      topicId: null,
      pinnedReleaseId: REL_DEMOF,
      pinnedNamespace: NS_DEMOF,
      status: 'submitted',
    });
    await seedAttemptRow(rawPool, {
      attemptId: 'att_meta_demof_prev',
      learnerId: previewLearner.learnerId,
      formId: DEMOF_MOCK_FORM_ID,
      formKind: 'mock_exam',
      topicId: null,
      pinnedReleaseId: REL_DEMOF,
      pinnedNamespace: NS_DEMOF,
      status: 'in_progress',
    });
    await seedAttemptRow(rawPool, {
      attemptId: 'att_meta_ccarf_other',
      learnerId: otherLearner.learnerId,
      formId: CCARF_MOCK_FORM_ID,
      formKind: 'mock_exam',
      topicId: null,
      pinnedReleaseId: REL_CCARF,
      pinnedNamespace: NS_CCARF,
      status: 'submitted',
    });
  });

  afterAll(async () => {
    await closeDbPools();
    await rawPool?.end();
    await testDb?.drop();
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    hoisted.cookiesMap.clear();
    hoisted.currentLearner = null;
    hoisted.learnerError = null;
    hoisted.dbOutageError = null;
    hoisted.extraActiveReleaseRows = null;
    process.env.APP_ORIGIN = 'https://introclaude.online';
    delete process.env.VERCEL_ENV;
    delete process.env.AUTH_SIGN_UP_ENABLED;

    await setActiveReleaseRow(rawPool, {
      rowNumber: 1,
      examId: 'ccar-f',
      releaseId: REL_CCARF,
      namespace: NS_CCARF,
      liveSince: new Date('2026-12-01T00:00:00Z'),
    });
    await setDemoLiveSince(null);

    hoisted.getMockExamBriefingForLearner.mockImplementation(
      async (_db: unknown, _lid: string, formId: string) => {
        if (formId === CCARF_MOCK_FORM_ID) {
          return {
            formId: CCARF_MOCK_FORM_ID,
            stableFormId: CCARF_MOCK_FORM_ID,
            displayOrder: 1,
            title: 'Mock exam 1',
          };
        }
        if (formId === DEMOF_MOCK_FORM_ID) {
          return {
            formId: DEMOF_MOCK_FORM_ID,
            stableFormId: DEMOF_MOCK_FORM_ID,
            displayOrder: 1,
            title: 'Mock exam 1',
          };
        }
        return null;
      }
    );

    hoisted.getAssessmentBriefing.mockImplementation(
      async (_lid: string, formId: string) => {
        if (formId === CCARF_TT_FORM_ID) {
          return {
            formId: CCARF_TT_FORM_ID,
            formKind: 'topic_test',
            topicId: CCARF_TOPIC_ID,
            topicTitle: 'How agents loop',
            title: 'Topic test',
          };
        }
        if (formId === DEMOF_TT_FORM_ID) {
          return {
            formId: DEMOF_TT_FORM_ID,
            formKind: 'topic_test',
            topicId: DEMOF_TOPIC_ID,
            topicTitle: 'Demo core requests',
            title: 'Topic test',
          };
        }
        return null;
      }
    );

    hoisted.getAttemptForLearner.mockImplementation(
      async (learnerId: string, attemptId: string) => {
        if (attemptId === 'att_meta_ccarf_ord' && learnerId === ordinaryLearner.learnerId) {
          return { attemptId, title: 'Mock exam 1' };
        }
        if (attemptId === 'att_meta_demof_ord' && learnerId === ordinaryLearner.learnerId) {
          return { attemptId, title: 'Demo mock 1' };
        }
        if (attemptId === 'att_meta_demof_prev' && learnerId === previewLearner.learnerId) {
          return { attemptId, title: 'Demo mock 1' };
        }
        if (attemptId === 'att_meta_ccarf_other' && learnerId === otherLearner.learnerId) {
          return { attemptId, title: 'Other mock' };
        }
        return null;
      }
    );
  });

  afterEach(() => {
    hoisted.learnerError = null;
    hoisted.dbOutageError = null;
    hoisted.extraActiveReleaseRows = null;
  });

  describe('Static share image removal, server-only PNG assets, proxy bypass, and robots rules', () => {
    it('deletes old static root share assets and stores both verified 1200x630 PNG assets in src/lib/og/assets/', () => {
      expect(fs.existsSync(path.join(REPO_ROOT, 'src/app/opengraph-image.png'))).toBe(false);
      expect(fs.existsSync(path.join(REPO_ROOT, 'src/app/opengraph-image.alt.txt'))).toBe(false);

      const singleBuf = fs.readFileSync(SINGLE_COURSE_PNG_PATH);
      const multiBuf = fs.readFileSync(MULTI_EXAM_PNG_PATH);

      expect(sha256Hex(singleBuf)).toBe(EXPECTED_SINGLE_COURSE_SHA256);
      expect(sha256Hex(multiBuf)).toBe(EXPECTED_MULTI_EXAM_SHA256);
      expect(readPngDimensions(singleBuf)).toEqual({ width: 1200, height: 630 });
      expect(readPngDimensions(multiBuf)).toEqual({ width: 1200, height: 630 });
      expect(singleBuf.equals(multiBuf)).toBe(false);
    });

    it('bypasses WorkOS AuthKit proxy middleware for /opengraph-image and permits /opengraph-image and /course/overview?exam=... in robots.ts', () => {
      const matcherRe = new RegExp(`^${proxyConfig.matcher[0]}$`);
      expect(matcherRe.test('/opengraph-image')).toBe(false);
      expect(matcherRe.test('/opengraph-image/nested')).toBe(true);
      expect(matcherRe.test('/opengraph-image.png')).toBe(true);
      expect(matcherRe.test('/robots.txt')).toBe(false);
      expect(matcherRe.test('/sitemap.xml')).toBe(false);

      const prodRobots = robots();
      const rule = Array.isArray(prodRobots.rules) ? prodRobots.rules[0] : prodRobots.rules;
      const allowed = Array.isArray(rule.allow) ? rule.allow : [rule.allow];
      const disallowed = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow];
      expect(allowed).toContain('/course/overview');
      expect(disallowed).toContain('/course');
      expect(disallowed).not.toContain('/opengraph-image');
      expect(disallowed).not.toContain('/opengraph-image/');
    });
  });

  describe('Visitor-only root metadata, dynamic /opengraph-image, and XML sitemap', () => {
    it('stays single-exam when a Hidden Course exists (even for a preview account) and switches together once two Courses have live_since set', async () => {
      expect(ogImageModule.dynamic).toBe('force-dynamic');
      expect(sitemapModule.dynamic).toBe('force-dynamic');

      const singleAssetBuf = fs.readFileSync(SINGLE_COURSE_PNG_PATH);
      const multiAssetBuf = fs.readFileSync(MULTI_EXAM_PNG_PATH);

      // Even when a preview learner with can_open_hidden_courses = TRUE is signed in,
      // root metadata, /opengraph-image, and sitemap MUST remain strictly visitor-only (single-course).
      hoisted.currentLearner = previewLearner;

      const hiddenRootMeta = await generateRootMetadata();
      expect(hiddenRootMeta.title).toEqual({
        default: 'Introclaude · Claude Certified Architect exam prep',
        template: '%s · Introclaude',
      });
      expect(hiddenRootMeta.description).toBe(
        'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.'
      );
      expect(hiddenRootMeta.applicationName).toBe('Introclaude');
      expect(hiddenRootMeta.openGraph).toEqual({
        type: 'website',
        siteName: 'Introclaude',
        title: 'Introclaude · Claude Certified Architect exam prep',
        description:
          'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.',
        images: [
          {
            url: '/opengraph-image',
            width: 1200,
            height: 630,
            alt: 'Introclaude: practice for the Claude Certified Architect exam',
          },
        ],
      });
      expect(hiddenRootMeta.twitter).toEqual({
        card: 'summary_large_image',
        images: [
          {
            url: '/opengraph-image',
            width: 1200,
            height: 630,
            alt: 'Introclaude: practice for the Claude Certified Architect exam',
          },
        ],
      });

      const hiddenOgRes = await ogImageModule.GET();
      expect(hiddenOgRes.status).toBe(200);
      expect(hiddenOgRes.headers.get('content-type')).toBe('image/png');
      expect(hiddenOgRes.headers.get('cache-control')).toBe('public, max-age=300');
      const hiddenOgBuf = Buffer.from(await hiddenOgRes.arrayBuffer());
      expect(readPngDimensions(hiddenOgBuf)).toEqual({ width: 1200, height: 630 });
      expect(hiddenOgBuf.equals(singleAssetBuf)).toBe(true);
      expect(hiddenOgBuf.equals(multiAssetBuf)).toBe(false);

      expect((await sitemap()).map((entry) => entry.url)).toEqual([
        'https://introclaude.online/',
        'https://introclaude.online/course/overview',
        'https://introclaude.online/sign-in',
      ]);

      // Flip demo-f publicly live -> root metadata, OG/Twitter alt, /opengraph-image PNG,
      // and sitemap ALL switch together!
      await setDemoLiveSince(new Date('2026-12-20T00:00:00Z'));
      hoisted.currentLearner = null;

      const liveRootMeta = await generateRootMetadata();
      expect(liveRootMeta.title).toEqual({
        default: 'Introclaude · Claude certification exam prep',
        template: '%s · Introclaude',
      });
      expect(liveRootMeta.description).toBe(
        'Lessons, labs and a tutor for Claude certification exams.'
      );
      expect(liveRootMeta.applicationName).toBe('Introclaude');
      expect(liveRootMeta.openGraph).toEqual({
        type: 'website',
        siteName: 'Introclaude',
        title: 'Introclaude · Claude certification exam prep',
        description: 'Lessons, labs and a tutor for Claude certification exams.',
        images: [
          {
            url: '/opengraph-image',
            width: 1200,
            height: 630,
            alt: 'Introclaude: practice for your Claude certification exam',
          },
        ],
      });
      expect(liveRootMeta.twitter).toEqual({
        card: 'summary_large_image',
        images: [
          {
            url: '/opengraph-image',
            width: 1200,
            height: 630,
            alt: 'Introclaude: practice for your Claude certification exam',
          },
        ],
      });

      // Non-production robots noindex rule remains intact
      process.env.VERCEL_ENV = 'preview';
      const previewRootMeta = await generateRootMetadata();
      expect(previewRootMeta.robots).toEqual({ index: false, follow: false });
      expect(await sitemap()).toEqual([]);
      delete process.env.VERCEL_ENV;

      const liveOgRes = await ogImageModule.GET();
      expect(liveOgRes.status).toBe(200);
      expect(liveOgRes.headers.get('content-type')).toBe('image/png');
      expect(liveOgRes.headers.get('cache-control')).toBe('public, max-age=300');
      const liveOgBuf = Buffer.from(await liveOgRes.arrayBuffer());
      expect(readPngDimensions(liveOgBuf)).toEqual({ width: 1200, height: 630 });
      expect(liveOgBuf.equals(multiAssetBuf)).toBe(true);
      expect(liveOgBuf.equals(hiddenOgBuf)).toBe(false);

      // Sitemap emits base URLs + live /course/overview?exam=<code> in contract row order
      expect((await sitemap()).map((entry) => entry.url)).toEqual([
        'https://introclaude.online/',
        'https://introclaude.online/course/overview',
        'https://introclaude.online/sign-in',
        'https://introclaude.online/course/overview?exam=ccar-f',
        'https://introclaude.online/course/overview?exam=demo-f',
      ]);

      process.env.AUTH_SIGN_UP_ENABLED = 'true';
      expect((await sitemap()).map((entry) => entry.url)).toEqual([
        'https://introclaude.online/',
        'https://introclaude.online/course/overview',
        'https://introclaude.online/sign-in',
        'https://introclaude.online/sign-up',
        'https://introclaude.online/course/overview?exam=ccar-f',
        'https://introclaude.online/course/overview?exam=demo-f',
      ]);

      // Contract row order is respected even if DB singleton_id order is reversed
      hoisted.extraActiveReleaseRows = [
        {
          singleton_id: 1,
          exam_id: 'demo-f',
          content_release_id: REL_DEMOF,
          pinecone_namespace: NS_DEMOF,
          live_since: new Date('2026-12-20T00:00:00Z'),
          exam_guide_version: '1.0',
        },
        {
          singleton_id: 2,
          exam_id: 'ccar-f',
          content_release_id: REL_CCARF,
          pinecone_namespace: NS_CCARF,
          live_since: new Date('2026-12-01T00:00:00Z'),
          exam_guide_version: 'v1.2',
        },
      ];
      delete process.env.AUTH_SIGN_UP_ENABLED;
      expect((await sitemap()).map((entry) => entry.url)).toEqual([
        'https://introclaude.online/',
        'https://introclaude.online/course/overview',
        'https://introclaude.online/sign-in',
        'https://introclaude.online/course/overview?exam=ccar-f',
        'https://introclaude.online/course/overview?exam=demo-f',
      ]);
    });
  });

  describe('All 11 exam-scoped routes browser tab titles (1 vs 2+ open Courses, fallbacks, and hidden-course owned attempts)', () => {
    it('keeps exact single-course <Page> · Introclaude across all 11 routes when viewer has 1 open Course', async () => {
      hoisted.currentLearner = ordinaryLearner;

      expect(renderTabTitle(await generateCourseMetadata({ searchParams: Promise.resolve({}) }))).toBe(
        'Course · Introclaude'
      );
      expect(
        renderTabTitle(await generateAboutExamMetadata({ searchParams: Promise.resolve({}) }))
      ).toBe('About the exam · Introclaude');
      expect(renderTabTitle(await generateMocksMetadata({ searchParams: Promise.resolve({}) }))).toBe(
        'Mock exams · Introclaude'
      );
      expect(
        renderTabTitle(
          await generateMockBriefingMetadata({
            params: Promise.resolve({ formId: CCARF_MOCK_FORM_ID }),
          })
        )
      ).toBe('Mock exam 1 · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicMetadata({
            params: Promise.resolve({ topicId: CCARF_TOPIC_ID }),
          })
        )
      ).toBe('How agents loop · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicTestMetadata({
            params: Promise.resolve({ topicId: CCARF_TOPIC_ID, formId: CCARF_TT_FORM_ID }),
          })
        )
      ).toBe('Topic test · How agents loop · Introclaude');
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
            searchParams: Promise.resolve({}),
          })
        )
      ).toBe('How an agent knows when to stop · Introclaude');
      expect(
        renderTabTitle(
          await generateAttemptMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
          })
        )
      ).toBe('Mock exam 1 · Introclaude');
      expect(
        renderTabTitle(
          await generateResultsMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
          })
        )
      ).toBe('Results · Introclaude');
      expect(
        renderTabTitle(
          await generateDebriefMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
          })
        )
      ).toBe('Go over your mistakes · Introclaude');
      expect(
        renderTabTitle(await generateQuestionsMetadata({ searchParams: Promise.resolve({}) }))
      ).toBe('Questions from earlier lessons · Introclaude');

      // Owned attempt from hidden demo-f with only 1 open Course still keeps plain single-course title
      expect(
        renderTabTitle(
          await generateAttemptMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_ord' }),
          })
        )
      ).toBe('Demo mock 1 · Introclaude');
      expect(
        renderTabTitle(
          await generateResultsMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_ord' }),
          })
        )
      ).toBe('Results · Introclaude');
      expect(
        renderTabTitle(
          await generateDebriefMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_ord' }),
          })
        )
      ).toBe('Go over your mistakes · Introclaude');
    });

    it('inserts · <short name> across all 11 routes when viewer can open 2+ Courses (both Architect – Foundations and Demo – Foundations)', async () => {
      // Preview account has 2 open Courses even while demo-f is hidden
      hoisted.currentLearner = { ...previewLearner, chosenExamId: 'demo-f' };

      // 1. /course (?exam= overrides chosen_exam_id; omitting ?exam= uses chosen_exam_id)
      expect(
        renderTabTitle(
          await generateCourseMetadata({ searchParams: Promise.resolve({ exam: 'ccar-f' }) })
        )
      ).toBe('Course · Architect – Foundations · Introclaude');
      expect(
        renderTabTitle(await generateCourseMetadata({ searchParams: Promise.resolve({}) }))
      ).toBe('Course · Demo – Foundations · Introclaude');

      // 2. /course/overview
      expect(
        renderTabTitle(
          await generateAboutExamMetadata({ searchParams: Promise.resolve({ exam: 'ccar-f' }) })
        )
      ).toBe('About the exam · Architect – Foundations · Introclaude');
      expect(
        renderTabTitle(await generateAboutExamMetadata({ searchParams: Promise.resolve({}) }))
      ).toBe('About the exam · Demo – Foundations · Introclaude');

      // 3. /mocks
      expect(
        renderTabTitle(
          await generateMocksMetadata({ searchParams: Promise.resolve({ exam: 'ccar-f' }) })
        )
      ).toBe('Mock exams · Architect – Foundations · Introclaude');
      expect(
        renderTabTitle(await generateMocksMetadata({ searchParams: Promise.resolve({}) }))
      ).toBe('Mock exams · Demo – Foundations · Introclaude');

      // 4. /mocks/[formId]
      expect(
        renderTabTitle(
          await generateMockBriefingMetadata({
            params: Promise.resolve({ formId: CCARF_MOCK_FORM_ID }),
          })
        )
      ).toBe('Mock exam 1 · Architect – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateMockBriefingMetadata({
            params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }),
          })
        )
      ).toBe('Mock exam 1 · Demo – Foundations · Introclaude');

      // 5. /topics/[topicId]
      expect(
        renderTabTitle(
          await generateTopicMetadata({ params: Promise.resolve({ topicId: CCARF_TOPIC_ID }) })
        )
      ).toBe('How agents loop · Architect – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicMetadata({ params: Promise.resolve({ topicId: DEMOF_TOPIC_ID }) })
        )
      ).toBe('Demo core requests · Demo – Foundations · Introclaude');

      // 6. /topics/[topicId]/tests/[formId]
      expect(
        renderTabTitle(
          await generateTopicTestMetadata({
            params: Promise.resolve({ topicId: CCARF_TOPIC_ID, formId: CCARF_TT_FORM_ID }),
          })
        )
      ).toBe('Topic test · How agents loop · Architect – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicTestMetadata({
            params: Promise.resolve({ topicId: DEMOF_TOPIC_ID, formId: DEMOF_TT_FORM_ID }),
          })
        )
      ).toBe('Topic test · Demo core requests · Demo – Foundations · Introclaude');

      // 7. /lessons/[lessonId] (own lessons + Shared Lesson precedence)
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: CCARF_OWN_LESSON_ID }),
            searchParams: Promise.resolve({}),
          })
        )
      ).toBe('Debugging a stuck agent loop · Architect – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: DEMOF_OWN_LESSON_ID }),
            searchParams: Promise.resolve({}),
          })
        )
      ).toBe('Sending your first demo request · Demo – Foundations · Introclaude');
      // Shared Lesson without ?exam= follows chosen_exam_id ('demo-f')
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
            searchParams: Promise.resolve({}),
          })
        )
      ).toBe('How an agent knows when to stop · Demo – Foundations · Introclaude');
      // Shared Lesson with ?exam=ccar-f overrides chosen_exam_id
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
            searchParams: Promise.resolve({ exam: 'ccar-f' }),
          })
        )
      ).toBe('How an agent knows when to stop · Architect – Foundations · Introclaude');

      // 8, 9, 10. /attempts/[attemptId], /results, /debrief
      expect(
        renderTabTitle(
          await generateAttemptMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_prev' }),
          })
        )
      ).toBe('Demo mock 1 · Demo – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateResultsMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_prev' }),
          })
        )
      ).toBe('Results · Demo – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateDebriefMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_prev' }),
          })
        )
      ).toBe('Go over your mistakes · Demo – Foundations · Introclaude');

      // 11. /questions
      expect(
        renderTabTitle(
          await generateQuestionsMetadata({ searchParams: Promise.resolve({ exam: 'ccar-f' }) })
        )
      ).toBe('Questions from earlier lessons · Architect – Foundations · Introclaude');
      expect(
        renderTabTitle(await generateQuestionsMetadata({ searchParams: Promise.resolve({}) }))
      ).toBe('Questions from earlier lessons · Demo – Foundations · Introclaude');

      // Visitor with 2 live Courses on public routes (/course/overview and guest /lessons/[lessonId])
      await setDemoLiveSince(new Date('2026-12-20T00:00:00Z'));
      hoisted.currentLearner = null;
      hoisted.cookiesMap.set('introspect-exam', 'demo-f');

      expect(
        renderTabTitle(await generateAboutExamMetadata({ searchParams: Promise.resolve({}) }))
      ).toBe('About the exam · Demo – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: DEMOF_OWN_LESSON_ID }),
            searchParams: Promise.resolve({}),
          })
        )
      ).toBe('Sending your first demo request · Demo – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
            searchParams: Promise.resolve({ exam: 'ccar-f' }),
          })
        )
      ).toBe('How an agent knows when to stop · Architect – Foundations · Introclaude');
      // Without ?exam=ccar-f while cookie is demo-f, SHARED_LESSON_ID is not demo-f's first lesson -> plain fallback
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
            searchParams: Promise.resolve({}),
          })
        )
      ).toBe('Lesson · Introclaude');
      // Clearing cookie lets SHARED_LESSON_ID resolve to Home Course (Architect – Foundations)
      hoisted.cookiesMap.delete('introspect-exam');
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
            searchParams: Promise.resolve({}),
          })
        )
      ).toBe('How an agent knows when to stop · Architect – Foundations · Introclaude');
    });

    it('returns plain <Page> · Introclaude with no exam name for signed-out visitors on signed-in routes, unknown/hidden IDs, and other Learners attempts', async () => {
      await setDemoLiveSince(new Date('2026-12-20T00:00:00Z'));

      // Signed-out visitor on all signed-in routes even with 2 live Courses
      hoisted.currentLearner = null;
      expect(
        renderTabTitle(
          await generateCourseMetadata({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
        )
      ).toBe('Course · Introclaude');
      expect(
        renderTabTitle(
          await generateMocksMetadata({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
        )
      ).toBe('Mock exams · Introclaude');
      expect(
        renderTabTitle(
          await generateMockBriefingMetadata({
            params: Promise.resolve({ formId: CCARF_MOCK_FORM_ID }),
          })
        )
      ).toBe('Mock exam · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicMetadata({
            params: Promise.resolve({ topicId: CCARF_TOPIC_ID }),
          })
        )
      ).toBe('Topic · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicTestMetadata({
            params: Promise.resolve({ topicId: CCARF_TOPIC_ID, formId: CCARF_TT_FORM_ID }),
          })
        )
      ).toBe('Topic test · Introclaude');
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: CCARF_OWN_LESSON_ID }),
          })
        )
      ).toBe('Lesson · Introclaude');
      expect(
        renderTabTitle(
          await generateAttemptMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
          })
        )
      ).toBe('Assessment · Introclaude');
      expect(
        renderTabTitle(
          await generateResultsMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
          })
        )
      ).toBe('Results · Introclaude');
      expect(
        renderTabTitle(
          await generateDebriefMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
          })
        )
      ).toBe('Go over your mistakes · Introclaude');
      expect(
        renderTabTitle(
          await generateQuestionsMetadata({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
        )
      ).toBe('Questions from earlier lessons · Introclaude');

      // Signed-in learner with 2 open Courses hitting unknown/mismatched IDs & other Learner's attempt
      hoisted.currentLearner = ordinaryLearner;
      expect(
        renderTabTitle(
          await generateMockBriefingMetadata({
            params: Promise.resolve({ formId: 'unknown-mock-id' }),
          })
        )
      ).toBe('Mock exam · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicMetadata({
            params: Promise.resolve({ topicId: 'topic-does-not-exist' }),
          })
        )
      ).toBe('Topic · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicTestMetadata({
            params: Promise.resolve({ topicId: CCARF_TOPIC_ID, formId: DEMOF_TT_FORM_ID }),
          })
        )
      ).toBe('Topic test · Introclaude');
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: 'demof-unknown-lesson' }),
          })
        )
      ).toBe('Lesson · Introclaude');
      for (const attemptId of ['att_does_not_exist', 'att_meta_ccarf_other']) {
        expect(
          renderTabTitle(
            await generateAttemptMetadata({ params: Promise.resolve({ attemptId }) })
          )
        ).toBe('Assessment · Introclaude');
        expect(
          renderTabTitle(
            await generateResultsMetadata({ params: Promise.resolve({ attemptId }) })
          )
        ).toBe('Results · Introclaude');
        expect(
          renderTabTitle(
            await generateDebriefMetadata({ params: Promise.resolve({ attemptId }) })
          )
        ).toBe('Go over your mistakes · Introclaude');
      }

      // Signed-in ordinary learner hitting hidden demo-f IDs when demo-f is hidden
      await setDemoLiveSince(null);
      expect(
        renderTabTitle(
          await generateMockBriefingMetadata({
            params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }),
          })
        )
      ).toBe('Mock exam · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicMetadata({
            params: Promise.resolve({ topicId: DEMOF_TOPIC_ID }),
          })
        )
      ).toBe('Topic · Introclaude');
      expect(
        renderTabTitle(
          await generateTopicTestMetadata({
            params: Promise.resolve({ topicId: DEMOF_TOPIC_ID, formId: DEMOF_TT_FORM_ID }),
          })
        )
      ).toBe('Topic test · Introclaude');
      expect(
        renderTabTitle(
          await generateLessonMetadata({
            params: Promise.resolve({ lessonId: DEMOF_OWN_LESSON_ID }),
          })
        )
      ).toBe('Lesson · Introclaude');
    });

    it('keeps <Page> · <short name> · Introclaude for an owned attempt resolved via examOfAttempt even when its Course is later hidden (isCourseOpen === false)', async () => {
      hoisted.currentLearner = ordinaryLearner;

      // Simulate 2 open live Courses while demo-f is NO LONGER open (isCourseOpen === false)
      hoisted.extraActiveReleaseRows = [
        {
          singleton_id: 1,
          exam_id: 'ccar-f',
          content_release_id: REL_CCARF,
          pinecone_namespace: NS_CCARF,
          live_since: new Date('2026-12-01T00:00:00Z'),
          exam_guide_version: 'v1.2',
        },
        {
          singleton_id: 2,
          exam_id: 'ccar-f',
          content_release_id: REL_CCARF,
          pinecone_namespace: NS_CCARF,
          live_since: new Date('2026-12-02T00:00:00Z'),
          exam_guide_version: 'v1.2',
        },
      ];

      // Confirm real visibility preconditions: 2 open Courses, owned attempt resolves to demo-f with isCourseOpen === false
      const [openList, attemptResolution] = await Promise.all([
        openExams(ordinaryLearner, hoisted.dbPool!),
        examOfAttempt(ordinaryLearner, 'att_meta_demof_ord', hoisted.dbPool!),
      ]);
      expect(openList).toHaveLength(2);
      expect(attemptResolution).not.toBeNull();
      expect(attemptResolution!.exam.examCode).toBe('demo-f');
      expect(attemptResolution!.isCourseOpen).toBe(false);

      expect(
        renderTabTitle(
          await generateAttemptMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_ord' }),
          })
        )
      ).toBe('Demo mock 1 · Demo – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateResultsMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_ord' }),
          })
        )
      ).toBe('Results · Demo – Foundations · Introclaude');
      expect(
        renderTabTitle(
          await generateDebriefMetadata({
            params: Promise.resolve({ attemptId: 'att_meta_demof_ord' }),
          })
        )
      ).toBe('Go over your mistakes · Demo – Foundations · Introclaude');
    });
  });

  describe('About the exam (/course/overview) viewer-aware meta description', () => {
    const CCAR_F_DESC =
      'Format, passing score, domain weights, all 30 exam objectives, eligibility, fees, and booking details for the Claude Certified Architect – Foundations exam.';
    const DEMO_F_DESC =
      'Format, passing score, area weights, all 8 exam skills, eligibility, fees, and booking details for the Claude Certified Demo – Foundations exam.';

    it('keeps Architect – Foundations description verbatim, generates <N> exam skills + <Full name> for other open exams, and blocks hidden leaks', async () => {
      // 1. Signed-out visitor requesting ?exam=demo-f while demo-f is hidden -> Architect Foundations fallback
      hoisted.currentLearner = null;
      const visitorHidden = await generateAboutExamMetadata({
        searchParams: Promise.resolve({ exam: 'demo-f' }),
      });
      expect(visitorHidden).toEqual({
        title: 'About the exam',
        description: CCAR_F_DESC,
      });

      // 2. Ordinary signed-in learner requesting ?exam=demo-f while demo-f is hidden -> Architect Foundations fallback
      hoisted.currentLearner = ordinaryLearner;
      const ordinaryHidden = await generateAboutExamMetadata({
        searchParams: Promise.resolve({ exam: 'demo-f' }),
      });
      expect(ordinaryHidden).toEqual({
        title: 'About the exam',
        description: CCAR_F_DESC,
      });

      // 3. Preview account (can_open_hidden_courses = TRUE) opening hidden demo-f -> exact Demo Foundations description
      hoisted.currentLearner = previewLearner;
      const previewHidden = await generateAboutExamMetadata({
        searchParams: Promise.resolve({ exam: 'demo-f' }),
      });
      expect(previewHidden).toEqual({
        title: 'About the exam · Demo – Foundations',
        description: DEMO_F_DESC,
      });

      // Preview account opening Architect Foundations -> exact verbatim Architect description + short name
      const previewCcarf = await generateAboutExamMetadata({
        searchParams: Promise.resolve({ exam: 'ccar-f' }),
      });
      expect(previewCcarf).toEqual({
        title: 'About the exam · Architect – Foundations',
        description: CCAR_F_DESC,
      });

      // 4. Once demo-f is publicly live, signed-out visitor sees Demo description via ?exam=demo-f or cookie
      await setDemoLiveSince(new Date('2026-12-20T00:00:00Z'));
      hoisted.currentLearner = null;
      const visitorLiveQuery = await generateAboutExamMetadata({
        searchParams: Promise.resolve({ exam: 'demo-f' }),
      });
      expect(visitorLiveQuery).toEqual({
        title: 'About the exam · Demo – Foundations',
        description: DEMO_F_DESC,
      });

      hoisted.cookiesMap.set('introspect-exam', 'demo-f');
      const visitorLiveCookie = await generateAboutExamMetadata({
        searchParams: Promise.resolve({}),
      });
      expect(visitorLiveCookie).toEqual({
        title: 'About the exam · Demo – Foundations',
        description: DEMO_F_DESC,
      });
    });
  });

  describe('Database outage resilience during metadata, /opengraph-image, sitemap, About, and Lesson generation', () => {
    it('falls back cleanly without throwing when Postgres is unavailable (including inside getCurrentLearner)', async () => {
      await setDemoLiveSince(new Date('2026-12-20T00:00:00Z'));
      const singleAssetBuf = fs.readFileSync(SINGLE_COURSE_PNG_PATH);

      const neonOutage = Object.assign(new Error('connection terminated unexpectedly'), {
        code: '57P01',
      });
      hoisted.dbOutageError = neonOutage;
      hoisted.learnerError = neonOutage;

      // Root metadata falls back to single-course
      const rootMeta = await generateRootMetadata();
      expect(rootMeta.title).toEqual({
        default: 'Introclaude · Claude Certified Architect exam prep',
        template: '%s · Introclaude',
      });
      expect(rootMeta.description).toBe(
        'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.'
      );
      expect(rootMeta.openGraph).toMatchObject({
        title: 'Introclaude · Claude Certified Architect exam prep',
        description:
          'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.',
        images: [
          {
            url: '/opengraph-image',
            width: 1200,
            height: 630,
            alt: 'Introclaude: practice for the Claude Certified Architect exam',
          },
        ],
      });

      // /opengraph-image falls back to single-course PNG with exact headers
      const ogRes = await ogImageModule.GET();
      expect(ogRes.status).toBe(200);
      expect(ogRes.headers.get('content-type')).toBe('image/png');
      expect(ogRes.headers.get('cache-control')).toBe('public, max-age=300');
      expect(Buffer.from(await ogRes.arrayBuffer()).equals(singleAssetBuf)).toBe(true);

      // Sitemap falls back to base single-course URLs
      expect((await sitemap()).map((entry) => entry.url)).toEqual([
        'https://introclaude.online/',
        'https://introclaude.online/course/overview',
        'https://introclaude.online/sign-in',
      ]);

      // About the exam falls back to Architect Foundations title + description
      expect(
        await generateAboutExamMetadata({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).toEqual({
        title: 'About the exam',
        description:
          'Format, passing score, domain weights, all 30 exam objectives, eligibility, fees, and booking details for the Claude Certified Architect – Foundations exam.',
      });

      // Lesson metadata falls back to plain "Lesson" even when getCurrentLearner() itself throws
      expect(
        await generateLessonMetadata({
          params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
          searchParams: Promise.resolve({ exam: 'demo-f' }),
        })
      ).toEqual({ title: 'Lesson' });

      // All remaining exam-scoped routes fall back cleanly to plain <Page>
      expect(
        await generateCourseMetadata({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).toEqual({ title: 'Course' });
      expect(
        await generateMocksMetadata({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).toEqual({ title: 'Mock exams' });
      expect(
        await generateMockBriefingMetadata({
          params: Promise.resolve({ formId: CCARF_MOCK_FORM_ID }),
        })
      ).toEqual({ title: 'Mock exam' });
      expect(
        await generateTopicMetadata({ params: Promise.resolve({ topicId: CCARF_TOPIC_ID }) })
      ).toEqual({ title: 'Topic' });
      expect(
        await generateTopicTestMetadata({
          params: Promise.resolve({ topicId: CCARF_TOPIC_ID, formId: CCARF_TT_FORM_ID }),
        })
      ).toEqual({ title: 'Topic test' });
      expect(
        await generateAttemptMetadata({
          params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
        })
      ).toEqual({ title: 'Assessment' });
      expect(
        await generateResultsMetadata({
          params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
        })
      ).toEqual({ title: 'Results' });
      expect(
        await generateDebriefMetadata({
          params: Promise.resolve({ attemptId: 'att_meta_ccarf_ord' }),
        })
      ).toEqual({ title: 'Go over your mistakes' });
      expect(
        await generateQuestionsMetadata({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).toEqual({ title: 'Questions from earlier lessons' });
    });
  });
});
