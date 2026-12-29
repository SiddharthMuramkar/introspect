import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as attemptResponsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as attemptResultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { FINISHED_EXAMPLE_TAB_ID } from '@/lib/a2ui/finished-example';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { extractSurfaceState } from '@/lib/a2ui/server-compiler';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { PersistedSurfaceDTO, SessionStateResponse } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3583';
const CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

const LESSON_112 = 'topic-1-1-lesson-2';
const LESSON_231 = 'topic-2-3-lesson-1';
const LESSON_312 = 'topic-3-1-lesson-2';
const LESSON_322 = 'topic-3-2-lesson-2';

const LESSON_SPECS = [
  { lessonId: LESSON_112, domainDir: 'domain-1', file: 'lessons/domain-1/topic-1-1-lesson-2.yaml' },
  { lessonId: LESSON_231, domainDir: 'domain-2', file: 'lessons/domain-2/topic-2-3-lesson-1.yaml' },
  { lessonId: LESSON_312, domainDir: 'domain-3', file: 'lessons/domain-3/topic-3-1-lesson-2.yaml' },
  { lessonId: LESSON_322, domainDir: 'domain-3', file: 'lessons/domain-3/topic-3-2-lesson-2.yaml' },
] as const;

const TT_13_CORRECT_BY_ITEM_ID: Record<string, string> = {
  item_tt_d1_t3_01_v1: 'opt_k7m2p9x4',
  item_tt_d1_t3_02_v1: 'opt_b4x9f2d7',
  item_tt_d1_t3_03_v1: 'opt_c3p7w9k2',
  item_tt_d1_t3_04_v1: 'opt_x2m8p4v6',
  item_tt_d1_t3_05_v1: 'opt_y7k3m9n2',
  item_tt_d1_t3_06_v1: 'opt_h9t4k2p7',
};

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeCorpusChunks(): RetrievedChunk[] {
  return [
    {
      id: 'agent-sdk/agent-loop#overview#000',
      score: null,
      chunkText: 'Branch on stop_reason and return is_error: true for recoverable tool failures.',
      headingPath: 'Claude Agent SDK > Agent Loop',
      sectionKey: 'agent-sdk/agent-loop#overview',
      docSlug: 'agent-sdk/agent-loop',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: ['stop_reason', 'tool_use', 'tool_result', 'is_error'],
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
      docTitle: 'Claude Agent SDK — Agent Loop',
      docVersion: '2026-12-28',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'claude-code/mcp#scoping#000',
      score: null,
      chunkText: 'Use .mcp.json for team servers and ~/.claude.json for personal servers, expanding secrets with ${VAR}.',
      headingPath: 'Claude Code > MCP',
      sectionKey: 'claude-code/mcp#scoping',
      docSlug: 'claude-code/mcp',
      sourcePortal: 'code_docs',
      examDomains: ['d2'],
      taskStatements: ['2.4'],
      productArea: 'claude-code',
      scopeStatus: 'in_scope',
      symbols: ['.mcp.json', 'mcpServers'],
      citationUrl: 'https://code.claude.com/docs/en/mcp',
      docTitle: 'Claude Code — MCP',
      docVersion: '2026-12-28',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'claude-code/memory#rules#000',
      score: null,
      chunkText: 'Store path-scoped rules under .claude/rules/ with YAML paths: frontmatter globs.',
      headingPath: 'Claude Code > Memory',
      sectionKey: 'claude-code/memory#rules',
      docSlug: 'claude-code/memory',
      sourcePortal: 'code_docs',
      examDomains: ['d3'],
      taskStatements: ['3.1', '3.2', '3.3'],
      productArea: 'claude-code',
      scopeStatus: 'in_scope',
      symbols: ['CLAUDE.md', 'paths'],
      citationUrl: 'https://code.claude.com/docs/en/memory',
      docTitle: 'Claude Code — Memory',
      docVersion: '2026-12-28',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];
}

async function writeSubsetSyllabus(targetDir: string): Promise<void> {
  const fullSyllabus = parseYaml(
    await fs.readFile(path.join(CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as {
    exam_domains: Array<{ domain_id: string }>;
    task_statements: Array<{ task_statement_id: string; domain_id: string }>;
    topics: Array<{ topic_id: string; domain_id: string; task_statement_ids: string[] }>;
    [key: string]: unknown;
  };
  // Include topic-1-3 so fixture Topic Test tt-1-3-end validates and scores real Mastery & Results.
  const keepTopics = new Set(['topic-1-1', 'topic-1-3', 'topic-2-3', 'topic-3-1', 'topic-3-2']);
  const keptTopics = fullSyllabus.topics.filter((t) => keepTopics.has(t.topic_id));
  const keepTasks = new Set(keptTopics.flatMap((t) => t.task_statement_ids));
  const keepDomains = new Set(keptTopics.map((t) => t.domain_id));
  const subsetSyllabus = {
    ...fullSyllabus,
    syllabus_scope: 'subset',
    exam_domains: fullSyllabus.exam_domains.filter((d) => keepDomains.has(d.domain_id)),
    task_statements: fullSyllabus.task_statements.filter((t) =>
      keepTasks.has(t.task_statement_id)
    ),
    topics: keptTopics,
  };
  await fs.writeFile(path.join(targetDir, 'syllabus.yaml'), stringifyYaml(subsetSyllabus), 'utf8');
}

async function writeComputedApprovals(targetDir: string): Promise<void> {
  await fs.writeFile(
    path.join(targetDir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );
  const loaded = await loadContentRelease({ dir: targetDir, requireApprovals: false });
  const m1Approvals = parseYaml(
    await fs.readFile(path.join(MILESTONE_1_DIR, 'approvals.yaml'), 'utf8')
  ) as { approvals: Array<{ target_type: string; target_id: string; [k: string]: unknown }> };
  const ttApprovals = m1Approvals.approvals.filter(
    (a) => a.target_type === 'item' && a.target_id.startsWith('item_tt_d1_t3_')
  );
  expect(ttApprovals.length).toBe(6);

  const approvals = [
    ...loaded.lessons.map((entry) => ({
      target_type: 'lesson',
      target_id: entry.lesson.lesson_id,
      content_sha256: computeLessonBundleSha256(
        entry.lesson as Record<string, unknown>,
        entry.assets.map((a) => a.asset)
      ),
      approved_by: 'spec4-migration-test@introspect.test',
      approved_at: '2026-12-28T12:00:00Z',
      adjudications: [],
    })),
    ...ttApprovals,
  ];

  await fs.writeFile(
    path.join(targetDir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals }),
    'utf8'
  );
}

/**
 * Builds a pre-#172 / pre-Spec-4 release snapshot:
 * - 2.3.1: `asset_d2_t3_l1_mcp_config_inspector` has NO `finished_example`.
 * - 3.1.2: `asset_d3_t1_l2_rules_md_inspector` has NO `finished_example` and serves Steps 1..3.
 * - 1.1.2: Steps 1..2 use the exact same assets as post-Spec-4 (unchanged SHA); Steps 3..4 use
 *   the legacy `asset_d1_t1_l2_loop_sim` (before #173 introduced `what_if_lab`s on Steps 3 & 4).
 * - 3.2.2: Steps 1..2 use the exact same `asset_d3_t2_l2_ex2_workspace_inspector` (unchanged SHA);
 *   Step 3 uses it too (before #178 introduced `asset_d3_t2_l2_permissions_lab`).
 * - Topic Test `tt-1-3-end` from milestone-1 fixture for real Mastery + Results verification.
 */
async function buildPreSpec4ReleaseDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-spec4-pre172-'));
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(dir, 'topic-tests'), { recursive: true });
  await writeSubsetSyllabus(dir);
  await fs.copyFile(
    path.join(MILESTONE_1_DIR, 'topic-tests/tt-1-3-end.yaml'),
    path.join(dir, 'topic-tests/tt-1-3-end.yaml')
  );

  const lessonPaths: string[] = [];
  const widgetAssetPaths: string[] = [];
  const copiedAssets = new Set<string>();

  async function copyAsset(
    domainDir: string,
    assetId: string,
    mutate?: (doc: Record<string, unknown>) => void
  ): Promise<void> {
    if (copiedAssets.has(assetId)) return;
    copiedAssets.add(assetId);
    const srcPath = path.join(CONTENT_DIR, 'assets', domainDir, `${assetId}.yaml`);
    const relPath = `assets/${assetId}.yaml`;
    if (mutate) {
      const doc = parseYaml(await fs.readFile(srcPath, 'utf8')) as Record<string, unknown>;
      mutate(doc);
      await fs.writeFile(path.join(dir, relPath), stringifyYaml(doc), 'utf8');
    } else {
      await fs.copyFile(srcPath, path.join(dir, relPath));
    }
    widgetAssetPaths.push(relPath);
  }

  for (const spec of LESSON_SPECS) {
    const rawLesson = parseYaml(
      await fs.readFile(path.join(CONTENT_DIR, spec.file), 'utf8')
    ) as {
      lesson_id: string;
      widget_asset_ids: string[];
      quiz_asset_ids: string[];
      teaching_beats: Array<{ beat_id: string; asset_ids?: string[]; [k: string]: unknown }>;
      [k: string]: unknown;
    };

    rawLesson.teaching_beats = rawLesson.teaching_beats.map((b) => {
      const copy = { ...b };
      delete copy.another_way_simulators;
      return copy;
    });

    if (spec.lessonId === LESSON_112) {
      // Steps 1 & 2 stay byte-identical to post-Spec-4; Steps 3 & 4 point to legacy loop sim.
      rawLesson.widget_asset_ids = [
        'asset_d1_t1_l2_loop_sim',
        'asset_d1_t1_l2_recovery_check',
      ];
      rawLesson.teaching_beats[0].asset_ids = ['asset_d1_t1_l2_loop_sim'];
      rawLesson.teaching_beats[1].asset_ids = ['asset_d1_t1_l2_recovery_check'];
      rawLesson.teaching_beats[2].asset_ids = ['asset_d1_t1_l2_loop_sim'];
      rawLesson.teaching_beats[3].asset_ids = ['asset_d1_t1_l2_loop_sim'];
      await copyAsset(spec.domainDir, 'asset_d1_t1_l2_loop_sim');
      await copyAsset(spec.domainDir, 'asset_d1_t1_l2_recovery_check');
    } else if (spec.lessonId === LESSON_231) {
      for (const assetId of rawLesson.widget_asset_ids) {
        await copyAsset(
          spec.domainDir,
          assetId,
          assetId === 'asset_d2_t3_l1_mcp_config_inspector'
            ? (doc) => {
                delete doc.finished_example;
              }
            : undefined
        );
      }
    } else if (spec.lessonId === LESSON_312) {
      rawLesson.widget_asset_ids = [
        'asset_d3_t1_l2_rules_md_inspector',
        'asset_d3_t1_l2_scope_choice_check',
      ];
      rawLesson.teaching_beats[0].asset_ids = ['asset_d3_t1_l2_rules_md_inspector'];
      rawLesson.teaching_beats[1].asset_ids = ['asset_d3_t1_l2_rules_md_inspector'];
      rawLesson.teaching_beats[2].asset_ids = ['asset_d3_t1_l2_rules_md_inspector'];
      rawLesson.teaching_beats[3].asset_ids = ['asset_d3_t1_l2_scope_choice_check'];
      await copyAsset(spec.domainDir, 'asset_d3_t1_l2_rules_md_inspector', (doc) => {
        delete doc.finished_example;
      });
      await copyAsset(spec.domainDir, 'asset_d3_t1_l2_scope_choice_check');
    } else if (spec.lessonId === LESSON_322) {
      // Unchanged workspace config inspector on Steps 1..3 (pre-#178 Step 3 permissions lab).
      rawLesson.widget_asset_ids = [
        'asset_d3_t2_l2_ex2_workspace_inspector',
        'asset_d3_t2_l2_ex2_lab_check',
      ];
      rawLesson.teaching_beats[0].asset_ids = ['asset_d3_t2_l2_ex2_workspace_inspector'];
      rawLesson.teaching_beats[1].asset_ids = ['asset_d3_t2_l2_ex2_workspace_inspector'];
      rawLesson.teaching_beats[2].asset_ids = ['asset_d3_t2_l2_ex2_workspace_inspector'];
      rawLesson.teaching_beats[3].asset_ids = ['asset_d3_t2_l2_ex2_lab_check'];
      await copyAsset(spec.domainDir, 'asset_d3_t2_l2_ex2_workspace_inspector');
      await copyAsset(spec.domainDir, 'asset_d3_t2_l2_ex2_lab_check');
    }

    for (const qid of rawLesson.quiz_asset_ids) {
      await copyAsset(spec.domainDir, qid);
    }

    const lessonRel = `lessons/${spec.lessonId}.yaml`;
    await fs.writeFile(path.join(dir, lessonRel), stringifyYaml(rawLesson), 'utf8');
    lessonPaths.push(lessonRel);
  }

  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: 'spec4-pre172-v1',
      pinecone_namespace: 'ns-spec4-pre172',
      corpus_version: '2026-12-27',
      syllabus: 'syllabus.yaml',
      lessons: lessonPaths,
      widget_assets: widgetAssetPaths,
      topic_tests: ['topic-tests/tt-1-3-end.yaml'],
      mock_exams: [],
      approvals: 'approvals.yaml',
    }),
    'utf8'
  );
  await writeComputedApprovals(dir);
  return dir;
}

/** Builds the post-Spec-4 release directly from the current `content/` files for the same 4 Lessons + Topic Test. */
async function buildPostSpec4ReleaseDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-spec4-post183-'));
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(dir, 'topic-tests'), { recursive: true });
  await writeSubsetSyllabus(dir);
  await fs.copyFile(
    path.join(MILESTONE_1_DIR, 'topic-tests/tt-1-3-end.yaml'),
    path.join(dir, 'topic-tests/tt-1-3-end.yaml')
  );

  const lessonPaths: string[] = [];
  const widgetAssetPaths: string[] = [];
  const copiedAssets = new Set<string>();

  for (const spec of LESSON_SPECS) {
    const rawLesson = parseYaml(
      await fs.readFile(path.join(CONTENT_DIR, spec.file), 'utf8')
    ) as {
      lesson_id: string;
      widget_asset_ids: string[];
      quiz_asset_ids: string[];
      teaching_beats: Array<Record<string, unknown>>;
      [k: string]: unknown;
    };
    rawLesson.teaching_beats = rawLesson.teaching_beats.map((b) => {
      const copy = { ...b };
      delete copy.another_way_simulators;
      return copy;
    });
    const lessonRel = `lessons/${spec.lessonId}.yaml`;
    await fs.writeFile(path.join(dir, lessonRel), stringifyYaml(rawLesson), 'utf8');
    lessonPaths.push(lessonRel);

    for (const assetId of [...rawLesson.widget_asset_ids, ...rawLesson.quiz_asset_ids]) {
      if (copiedAssets.has(assetId)) continue;
      copiedAssets.add(assetId);
      const relPath = `assets/${assetId}.yaml`;
      await fs.copyFile(
        path.join(CONTENT_DIR, 'assets', spec.domainDir, `${assetId}.yaml`),
        path.join(dir, relPath)
      );
      widgetAssetPaths.push(relPath);
    }
  }

  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: 'spec4-post183-v2',
      pinecone_namespace: 'ns-spec4-post183',
      corpus_version: '2026-12-28',
      syllabus: 'syllabus.yaml',
      lessons: lessonPaths,
      widget_assets: widgetAssetPaths,
      topic_tests: ['topic-tests/tt-1-3-end.yaml'],
      mock_exams: [],
      approvals: 'approvals.yaml',
    }),
    'utf8'
  );
  await writeComputedApprovals(dir);
  return dir;
}

async function getLessonSession(
  cookie: string,
  query: { lessonId?: string; sessionId?: string }
): Promise<SessionStateResponse & { progress: NonNullable<SessionStateResponse['progress']> }> {
  const params = new URLSearchParams();
  if (query.lessonId) params.set('lessonId', query.lessonId);
  if (query.sessionId) params.set('sessionId', query.sessionId);
  const res = await sessionGet(
    new Request(`${APP_ORIGIN}/api/lesson/session?${params.toString()}`, {
      headers: { Cookie: cookie },
    })
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as SessionStateResponse;
  assertZeroSecretsSerialized(body, 'GET /api/lesson/session', {
    allowGradedFeedbackSlice: true,
  });
  expect(body.progress).toBeDefined();
  return body as SessionStateResponse & {
    progress: NonNullable<SessionStateResponse['progress']>;
  };
}

async function postProgress(
  cookie: string,
  payload: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await progressPost(
    new Request(`${APP_ORIGIN}/api/lesson/progress`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookie,
      },
      body: JSON.stringify(payload),
    })
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function patchSurfaceDraft(
  cookie: string,
  surfaceId: string,
  payload: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await surfacePatch(
    new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(surfaceId)}/state`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookie,
      },
      body: JSON.stringify(payload),
    }),
    { params: Promise.resolve({ surfaceId }) }
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function postSurfaceRpc(
  cookie: string,
  payload: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await rpcPost(
    new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookie,
      },
      body: JSON.stringify(payload),
    })
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function findSurface(surfaces: readonly PersistedSurfaceDTO[], surfaceId: string): PersistedSurfaceDTO {
  const found = surfaces.find((s) => s.surfaceId === surfaceId);
  expect(found, `Expected surface "${surfaceId}" to exist`).toBeDefined();
  return found!;
}

describe('Spec 4 (#172, #183): Mid-course Learner migration from pre-#172 to Spec 4 (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const tempDirs: string[] = [];
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    WORKOS_COOKIE_PASSWORD: process.env.WORKOS_COOKIE_PASSWORD,
    LITHOSAI_API_KEY: process.env.LITHOSAI_API_KEY,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('spec4_183_mig');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    process.env.WORKOS_COOKIE_PASSWORD = 'spec4-migration-cookie-secret-at-least-32-bytes!';
    process.env.LITHOSAI_API_KEY = 'spec4-test-lithos-key';

    await runMigrations({ connectionString: db.connectionString });

    const preDir = await buildPreSpec4ReleaseDir();
    tempDirs.push(preDir);
    await publishRelease({
      dir: preDir,
      releaseId: 'rel-spec4-pre172',
      namespace: 'ns-spec4-pre172',
      releaseProfile: 'fixture_slice',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const postDir = await buildPostSpec4ReleaseDir();
    tempDirs.push(postDir);
    await publishRelease({
      dir: postDir,
      releaseId: 'rel-spec4-post183',
      namespace: 'ns-spec4-post183',
      releaseProfile: 'fixture_slice',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  }, 60_000);

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    process.env.WORKOS_COOKIE_PASSWORD = prevEnv.WORKOS_COOKIE_PASSWORD;
    process.env.LITHOSAI_API_KEY = prevEnv.LITHOSAI_API_KEY;
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    await db.drop();
  });

  function installAdapters(): void {
    setServerClock(createFixedClock('2026-12-28T16:00:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(makeCorpusChunks()));
    setLithosAdapter({
      apiKey: 'spec4-test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        throw new Error('Unexpected LithosAI call during deterministic Spec 4 migration test');
      },
    });
  }

  it('keeps finished Lessons, Mastery, results, quiz scores, and old finished config files without Finished example; migrates half-finished Lessons on the same Step refreshing only changed widgets (ADR-0005)', async () => {
    installAdapters();
    await activateRelease({
      releaseId: 'rel-spec4-pre172',
      namespace: 'ns-spec4-pre172',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learnerId = 'learner_spec4_midcourse';
    const cookie = cookieHeader(
      mintTestSessionToken({ workosUserId: learnerId, email: `${learnerId}@introspect.test` })
    );

    // ------------------------------------------------------------------
    // A) Finish Lesson 2.3.1 BEFORE #172 (saved config edits, no finishedExample, 3/3 quiz)
    // ------------------------------------------------------------------
    const s231 = await getLessonSession(cookie, { lessonId: LESSON_231 });
    expect(s231.pinnedContentReleaseId).toBe('rel-spec4-pre172');
    expect(
      (await postProgress(cookie, { sessionId: s231.sessionId, action: 'advance_beat' })).status
    ).toBe(200);
    const s231Step2 = await getLessonSession(cookie, { lessonId: LESSON_231 });
    const pre172Mcp = findSurface(
      s231Step2.surfaces,
      'stage_asset_d2_t3_l1_mcp_config_inspector'
    );
    const pre172McpState = extractSurfaceState(pre172Mcp.createSurfaceMessage);
    expect(pre172McpState.finishedExample).toBeUndefined();

    const savedMcpContent = '{"mcpServers":{"saved_before_172":{"command":"node"}}}';
    const patch231 = await patchSurfaceDraft(cookie, pre172Mcp.surfaceId, {
      sessionId: s231.sessionId,
      expectedRevision: pre172Mcp.revision,
      patch: { draftFiles: { project_mcp_json: savedMcpContent }, activeTab: 'project_mcp_json' },
    });
    expect(patch231.status).toBe(200);

    // Finish Steps 2, 3, 4 and complete the Lesson Quiz
    for (let i = 0; i < 3; i++) {
      expect(
        (await postProgress(cookie, { sessionId: s231.sessionId, action: 'advance_beat' })).status
      ).toBe(200);
    }
    expect(
      (await postProgress(cookie, { sessionId: s231.sessionId, action: 'start_quiz' })).status
    ).toBe(200);
    for (const [idx, [surfaceId, optionId]] of [
      ['inline_asset_d2_t3_l1_quiz_1', 'opt_n3kfvdth'],
      ['inline_asset_d2_t3_l1_quiz_2', 'opt_8tkfmptg'],
      ['inline_asset_d2_t3_l1_quiz_3', 'opt_rfxzhfck'],
    ].entries()) {
      expect(
        (
          await postSurfaceRpc(cookie, {
            sessionId: s231.sessionId,
            surfaceId,
            submissionId: `sub_spec4_231_q${idx + 1}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: optionId },
          })
        ).status
      ).toBe(200);
    }
    expect(
      (await postProgress(cookie, { sessionId: s231.sessionId, action: 'complete_lesson' })).status
    ).toBe(200);

    // ------------------------------------------------------------------
    // B) Complete Topic Test tt-1-3-end BEFORE Spec 4 -> real Mastery & Results
    // ------------------------------------------------------------------
    const startTtRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect(startTtRes.status).toBe(201);
    const startTtBody = (await startTtRes.json()) as {
      attempt?: { attemptId?: string };
      attemptId?: string;
    };
    const ttAttemptId = startTtBody.attempt?.attemptId ?? startTtBody.attemptId;
    expect(typeof ttAttemptId).toBe('string');

    const attemptDetailRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}`, { headers: { Cookie: cookie } }),
      { params: Promise.resolve({ attemptId: ttAttemptId! }) }
    );
    expect(attemptDetailRes.status).toBe(200);
    const attemptDetail = (await attemptDetailRes.json()) as {
      items: Array<{ itemPosition: number; itemId: string }>;
    };
    expect(attemptDetail.items.length).toBe(6);

    for (const [idx, item] of attemptDetail.items.entries()) {
      const optionId = TT_13_CORRECT_BY_ITEM_ID[item.itemId];
      expect(optionId).toBeDefined();
      const saveRes = await attemptResponsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}/responses/${item.itemPosition}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookie },
          body: JSON.stringify({
            selectedOptionId: optionId,
            sequenceRev: idx + 1,
            answerUpdatedAtMs: 1766937600000 + (idx + 1) * 1000,
          }),
        }),
        { params: Promise.resolve({ attemptId: ttAttemptId!, itemPosition: String(item.itemPosition) }) }
      );
      expect(saveRes.status).toBe(200);
    }

    const submitTtRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ attemptId: ttAttemptId! }) }
    );
    expect(submitTtRes.status).toBe(200);

    const resultsBeforeRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}/results`, {
        headers: { Cookie: cookie },
      }),
      { params: Promise.resolve({ attemptId: ttAttemptId! }) }
    );
    expect(resultsBeforeRes.status).toBe(200);
    const resultsBefore = (await resultsBeforeRes.json()) as Record<string, unknown>;

    const homeBeforeRes = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, { headers: { Cookie: cookie } })
    );
    expect(homeBeforeRes.status).toBe(200);
    const homeBefore = (await homeBeforeRes.json()) as {
      examDomains: Array<{
        domainId: string;
        mastery: Record<string, unknown>;
        topics: Array<{
          topicId: string;
          mastery: Record<string, unknown>;
          lessons: Array<{ lessonId: string; status: string }>;
        }>;
      }>;
    };
    const topic13MasteryBefore = homeBefore.examDomains
      .flatMap((d) => d.topics)
      .find((t) => t.topicId === 'topic-1-3')?.mastery;
    expect(topic13MasteryBefore).toBeDefined();
    expect((topic13MasteryBefore as { coveredSlots?: number }).coveredSlots).toBeGreaterThan(0);

    // ------------------------------------------------------------------
    // C) Half-finish Lesson 3.1.2 on Step 3 (config widget gains finished_example in #172)
    // ------------------------------------------------------------------
    const s312 = await getLessonSession(cookie, { lessonId: LESSON_312 });
    expect(
      (await postProgress(cookie, { sessionId: s312.sessionId, action: 'advance_beat' })).status
    ).toBe(200);
    expect(
      (await postProgress(cookie, { sessionId: s312.sessionId, action: 'advance_beat' })).status
    ).toBe(200);
    const s312Step3 = await getLessonSession(cookie, { lessonId: LESSON_312 });
    expect(s312Step3.progress.currentBeatIndex).toBe(2);
    expect(s312Step3.progress.completedBeats).toEqual([0, 1]);
    const pre172Rules = findSurface(
      s312Step3.surfaces,
      'stage_asset_d3_t1_l2_rules_md_inspector'
    );
    expect(extractSurfaceState(pre172Rules.createSurfaceMessage).finishedExample).toBeUndefined();
    expect(
      (
        await patchSurfaceDraft(cookie, pre172Rules.surfaceId, {
          sessionId: s312.sessionId,
          expectedRevision: pre172Rules.revision,
          patch: { draftFiles: { api_handlers_rule: '---\npaths: ["old"]\n---\n# Old draft\n' } },
        })
      ).status
    ).toBe(200);

    // ------------------------------------------------------------------
    // D) Half-finish Lesson 1.1.2 on Step 3 (Steps 1-2 unchanged, Step 3 replaced in #173)
    // ------------------------------------------------------------------
    const s112 = await getLessonSession(cookie, { lessonId: LESSON_112 });
    const sim112 = findSurface(s112.surfaces, 'stage_asset_d1_t1_l2_loop_sim');
    expect(
      (
        await patchSurfaceDraft(cookie, sim112.surfaceId, {
          sessionId: s112.sessionId,
          expectedRevision: sim112.revision,
          patch: { notes: 'Pre-Spec4 note on 1.1.2' },
        })
      ).status
    ).toBe(200);
    expect(
      (await postProgress(cookie, { sessionId: s112.sessionId, action: 'advance_beat' })).status
    ).toBe(200);
    const s112Step2 = await getLessonSession(cookie, { lessonId: LESSON_112 });
    expect(
      (
        await postSurfaceRpc(cookie, {
          sessionId: s112.sessionId,
          surfaceId: 'inline_asset_d1_t1_l2_recovery_check',
          submissionId: 'sub_spec4_112_s2',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_xzym3nj8' },
        })
      ).status
    ).toBe(200);
    expect(s112Step2.surfaces.some((s) => s.surfaceId === 'inline_asset_d1_t1_l2_recovery_check')).toBe(true);
    expect(
      (await postProgress(cookie, { sessionId: s112.sessionId, action: 'advance_beat' })).status
    ).toBe(200);

    // ------------------------------------------------------------------
    // E) Half-finish Lesson 3.2.2 on Step 3 (config widget unchanged, Step 3 replaced in #178)
    // ------------------------------------------------------------------
    const s322 = await getLessonSession(cookie, { lessonId: LESSON_322 });
    const ws322 = findSurface(s322.surfaces, 'stage_asset_d3_t2_l2_ex2_workspace_inspector');
    const savedMeridianEdit = '# Saved Meridian CLAUDE.md before Spec 4\n';
    expect(
      (
        await patchSurfaceDraft(cookie, ws322.surfaceId, {
          sessionId: s322.sessionId,
          expectedRevision: ws322.revision,
          patch: { draftFiles: { meridian_claude_md: savedMeridianEdit } },
        })
      ).status
    ).toBe(200);
    expect(
      (await postProgress(cookie, { sessionId: s322.sessionId, action: 'advance_beat' })).status
    ).toBe(200);
    expect(
      (await postProgress(cookie, { sessionId: s322.sessionId, action: 'advance_beat' })).status
    ).toBe(200);

    // ==================================================================
    // UPGRADE TO SPEC 4 RELEASE
    // ==================================================================
    await activateRelease({
      releaseId: 'rel-spec4-post183',
      namespace: 'ns-spec4-post183',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // 1) Mastery, Results, and Finished Lesson stay intact on Course Home & Attempt Results
    const resultsAfterRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}/results`, {
        headers: { Cookie: cookie },
      }),
      { params: Promise.resolve({ attemptId: ttAttemptId! }) }
    );
    expect(resultsAfterRes.status).toBe(200);
    expect(await resultsAfterRes.json()).toEqual(resultsBefore);

    const homeAfterRes = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, { headers: { Cookie: cookie } })
    );
    expect(homeAfterRes.status).toBe(200);
    const homeAfter = (await homeAfterRes.json()) as typeof homeBefore;
    const topic13MasteryAfter = homeAfter.examDomains
      .flatMap((d) => d.topics)
      .find((t) => t.topicId === 'topic-1-3')?.mastery;
    expect(topic13MasteryAfter).toEqual(topic13MasteryBefore);
    const lesson231Home = homeAfter.examDomains
      .flatMap((d) => d.topics)
      .flatMap((t) => t.lessons)
      .find((l) => l.lessonId === LESSON_231);
    expect(lesson231Home?.status).toBe('completed');

    // 2) Finished pre-#172 Lesson 2.3.1 keeps completion, quiz scores, and old files WITHOUT Finished example
    const reopened231 = await getLessonSession(cookie, { lessonId: LESSON_231 });
    expect(reopened231.pinnedContentReleaseId).toBe('rel-spec4-pre172');
    expect(reopened231.widgetErrors ?? []).toEqual([]);
    expect(reopened231.progress.status).toBe('completed');
    expect(reopened231.progress.completedBeats).toEqual([0, 1, 2, 3]);
    const kept231Mcp = findSurface(
      reopened231.surfaces,
      'stage_asset_d2_t3_l1_mcp_config_inspector'
    );
    const kept231State = extractSurfaceState(kept231Mcp.createSurfaceMessage);
    expect(kept231State.finishedExample).toBeUndefined();
    expect((kept231State.draftFiles as Record<string, string>).project_mcp_json).toBe(savedMcpContent);
    for (const qId of [
      'inline_asset_d2_t3_l1_quiz_1',
      'inline_asset_d2_t3_l1_quiz_2',
      'inline_asset_d2_t3_l1_quiz_3',
    ]) {
      const qSurface = findSurface(reopened231.surfaces, qId);
      const qState = extractSurfaceState(qSurface.createSurfaceMessage);
      expect((qState.grading as Record<string, unknown> | undefined)?.isCorrect).toBe(true);
    }

    // 3) Half-finished 3.1.2 opens on Step 3 without error; changed config widget starts fresh WITH Finished example; reload keeps active tab
    const migrated312 = await getLessonSession(cookie, { lessonId: LESSON_312 });
    expect(migrated312.pinnedContentReleaseId).toBe('rel-spec4-post183');
    expect(migrated312.widgetErrors ?? []).toEqual([]);
    expect(migrated312.progress.currentBeatIndex).toBe(2);
    expect(migrated312.progress.completedBeats).toEqual([0, 1]);
    const fresh312Rules = findSurface(
      migrated312.surfaces,
      'stage_asset_d3_t1_l2_rules_md_inspector'
    );
    const fresh312State = extractSurfaceState(fresh312Rules.createSurfaceMessage);
    expect(fresh312State.finishedExample).toBeDefined();
    expect(fresh312State.activeTab).toBe(FINISHED_EXAMPLE_TAB_ID);
    expect(
      ((fresh312State.draftFiles as Record<string, string> | undefined)?.api_handlers_rule) ?? ''
    ).not.toContain('# Old draft');

    // Switch to Learner tab and reload -> stays on the tab the Learner left (#172 AC 8)
    expect(
      (
        await patchSurfaceDraft(cookie, fresh312Rules.surfaceId, {
          sessionId: s312.sessionId,
          expectedRevision: fresh312Rules.revision,
          patch: { activeTab: 'api_handlers_rule' },
        })
      ).status
    ).toBe(200);
    const reloaded312 = await getLessonSession(cookie, { lessonId: LESSON_312 });
    const reloaded312Rules = findSurface(
      reloaded312.surfaces,
      'stage_asset_d3_t1_l2_rules_md_inspector'
    );
    expect(extractSurfaceState(reloaded312Rules.createSurfaceMessage).activeTab).toBe(
      'api_handlers_rule'
    );

    // 4) Half-finished 1.1.2 opens on Step 3 without error; unchanged Steps 1 & 2 kept, new Step 3 lab starts fresh
    const migrated112 = await getLessonSession(cookie, { lessonId: LESSON_112 });
    expect(migrated112.pinnedContentReleaseId).toBe('rel-spec4-post183');
    expect(migrated112.widgetErrors ?? []).toEqual([]);
    expect(migrated112.progress.currentBeatIndex).toBe(2);
    expect(migrated112.progress.completedBeats).toEqual([0, 1]);
    const keptSim112 = findSurface(migrated112.surfaces, 'stage_asset_d1_t1_l2_loop_sim');
    expect(extractSurfaceState(keptSim112.createSurfaceMessage).notes).toBe(
      'Pre-Spec4 note on 1.1.2'
    );
    const keptCheck112 = findSurface(
      migrated112.surfaces,
      'inline_asset_d1_t1_l2_recovery_check'
    );
    expect(
      (extractSurfaceState(keptCheck112.createSurfaceMessage).grading as Record<string, unknown>)
        ?.isCorrect
    ).toBe(true);
    const newLab112 = findSurface(migrated112.surfaces, 'stage_asset_d1_t1_l2_broken_tool_lab');
    expect(newLab112.widgetKind).toBe('what_if_lab');
    expect(newLab112.isActiveStageTab).toBe(true);

    // 5) Half-finished 3.2.2 opens on Step 3 without error; unchanged config widget keeps edits, new Step 3 lab starts fresh
    const migrated322 = await getLessonSession(cookie, { lessonId: LESSON_322 });
    expect(migrated322.pinnedContentReleaseId).toBe('rel-spec4-post183');
    expect(migrated322.widgetErrors ?? []).toEqual([]);
    expect(migrated322.progress.currentBeatIndex).toBe(2);
    expect(migrated322.progress.completedBeats).toEqual([0, 1]);
    const keptWs322 = findSurface(
      migrated322.surfaces,
      'stage_asset_d3_t2_l2_ex2_workspace_inspector'
    );
    const keptWs322State = extractSurfaceState(keptWs322.createSurfaceMessage);
    expect((keptWs322State.draftFiles as Record<string, string>).meridian_claude_md).toBe(
      savedMeridianEdit
    );
    const newLab322 = findSurface(migrated322.surfaces, 'stage_asset_d3_t2_l2_permissions_lab');
    expect(newLab322.widgetKind).toBe('what_if_lab');
  });
});
