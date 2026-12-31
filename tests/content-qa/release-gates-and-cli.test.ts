import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Pool, Client } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDbPools } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { computeItemContentSha256, computeLessonBundleSha256 } from '@/lib/content/hash';
import {
  ReleaseConflictError,
  ReleaseGateError,
  activateRelease,
  publishRelease,
  rollbackRelease,
  runContentCli,
  runContentCliDetailed,
} from '@/lib/content/release-cli';
import {
  GUESSING_CHECK_MODE,
  TEACHING_STEP_CHECK_MODE,
  type QaGateMode,
} from '@/lib/content/qa/gate-config';
import { runConfigRulesQaCheck } from '@/lib/content/qa/config-rules-check';
import { runLessonFactsCheck } from '@/lib/content/qa/lesson-facts-check';
import { evaluateReleaseGates } from '@/lib/content/qa/release-gates';
import { toSafeAggregateReleaseGatesReport } from '@/lib/content/qa/safe-aggregate';
import { formatReleaseGatesMarkdown } from '@/lib/content/qa/types';
import { loadContentRelease } from '@/lib/content/loader';
import {
  createInMemoryPineconeAdapter,
  type PineconeTestAdapter,
} from '@/lib/testing/adapters';
import {
  CURATED_CORPUS_MANIFEST,
  EXAM_GUIDE_V1_2_PDF_URL,
} from '@/lib/pinecone/corpus-manifest';
import {
  getListedDocumentSlugs,
  type PineconeSearchTransport,
  type RetrievedChunk,
  type SourceRef,
} from '@/lib/pinecone/client';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  resolveCourseSweepPaths,
  resolveSweepCourses,
} from '../helpers/course-registry';
import {
  buildPassingGoldenPineconeChunks,
  createFullCourseFixture,
  type FullCourseFixtureHandle,
} from './full-course-fixture';

// The real check, wrapped so one test can publish a release as it was before the check existed
vi.mock('@/lib/content/qa/config-rules-check', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/content/qa/config-rules-check')>();
  return { ...actual, runConfigRulesQaCheck: vi.fn(actual.runConfigRulesQaCheck) };
});
vi.mock('@/lib/content/qa/lesson-facts-check', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/content/qa/lesson-facts-check')>();
  return { ...actual, runLessonFactsCheck: vi.fn(actual.runLessonFactsCheck) };
});

const execFileAsync = promisify(execFile);
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

async function cloneFullFixture(base: FullCourseFixtureHandle): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t38-clone-'));
  await fs.cp(base.dir, dir, { recursive: true });
  return { dir, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

const allSteps = (loaded: { lessons: Array<{ lesson: { teaching_beats: unknown[] } }> }) =>
  loaded.lessons.reduce((sum, l) => sum + l.lesson.teaching_beats.length, 0);

describe('Release-Blocking Publish & Activation Gates (real Postgres + Pinecone adapter)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let full: FullCourseFixtureHandle;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t38_gates');
    await runMigrations({ connectionString: db.connectionString });
    pool = new Pool({ connectionString: db.connectionString });
    full = await createFullCourseFixture();
  });

  afterAll(async () => {
    await full.cleanup();
    await pool.end();
    await db.drop();
  });

  it('publishes and activates a valid full-course 19/38/22(162)/4(240) release end-to-end when all 3 gates pass', async () => {
    const pub = await publishRelease({
      dir: full.dir,
      releaseId: 'rel-full-v1',
      namespace: full.namespace,
      actor: 'release-bot@introspect.test',
      databaseUrl: db.connectionString,
      releaseProfile: 'full_course',
      pineconeAdapter: full.pineconeAdapter,
    });

    expect(pub.ok).toBe(true);
    expect(pub.idempotentReplay).toBe(false);
    expect(pub.counts.examDomains).toBe(5);
    expect(pub.counts.taskStatements).toBe(30);
    expect(pub.counts.topics).toBe(19);
    expect(pub.counts.lessons).toBe(38);
    expect(pub.counts.topicTests).toBe(22);
    expect(pub.counts.mockExams).toBe(4);
    expect(pub.counts.scenarios).toBe(16);
    expect(pub.counts.items).toBe(402);

    // Idempotent replay also passes all gates cleanly
    const replay = await publishRelease({
      dir: full.dir,
      releaseId: 'rel-full-v1',
      namespace: full.namespace,
      actor: 'release-bot@introspect.test',
      databaseUrl: db.connectionString,
      releaseProfile: 'full_course',
      pineconeAdapter: full.pineconeAdapter,
    });
    expect(replay.idempotentReplay).toBe(true);

    // Activate re-evaluates all 3 gates against persisted Postgres release + candidate Pinecone namespace
    const act = await activateRelease({
      releaseId: 'rel-full-v1',
      namespace: full.namespace,
      actor: 'ops@introspect.test',
      reason: 'Full-course v1 launch',
      databaseUrl: db.connectionString,
      releaseProfile: 'full_course',
      pineconeAdapter: full.pineconeAdapter,
    });
    expect(act.ok).toBe(true);
    expect(act.active).toEqual({
      contentReleaseId: 'rel-full-v1',
      pineconeNamespace: full.namespace,
    });
  });

  it('Gate 1: hard-blocks on wrong Topic/Lesson/TopicTest/Mock counts, wrong Mock 16/11/12/12/9 split, missing v1.2 3.6 in Mock 3, and < 30 Task Statement coverage', async () => {
    // 1a. Wrong Topic count (18 instead of 19) & wrong Lesson count (37 instead of 38)
    const badCounts = await cloneFullFixture(full);
    try {
      const manifestPath = path.join(badCounts.dir, 'release-manifest.yaml');
      const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
        lessons: string[];
        widget_assets: string[];
        topic_tests: string[];
        mock_exams: string[];
      };
      const droppedLessonRel = manifest.lessons.pop()!; // 37 lessons
      const droppedLesson = parseYaml(
        await fs.readFile(path.join(badCounts.dir, droppedLessonRel), 'utf8')
      ) as { widget_asset_ids?: string[]; quiz_asset_ids?: string[] };
      const droppedAssetIds = new Set([
        ...(droppedLesson.widget_asset_ids ?? []),
        ...(droppedLesson.quiz_asset_ids ?? []),
      ]);
      manifest.widget_assets = manifest.widget_assets.filter(
        (rel) => !droppedAssetIds.has(path.basename(rel, '.yaml'))
      );
      manifest.topic_tests.pop(); // 21 topic tests
      manifest.mock_exams.pop(); // 3 mock exams
      await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

      const loaded = await loadContentRelease({ dir: badCounts.dir, requireApprovals: false });
      const gateRes = await evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(gateRes.ok).toBe(false);
      const codes = new Set(gateRes.blockers.map((b) => b.code));
      expect(codes.has('GATE1_LESSON_COUNT_MISMATCH')).toBe(true);
      expect(codes.has('GATE1_TOPIC_TEST_COUNT_MISMATCH')).toBe(true);
      expect(codes.has('GATE1_MOCK_EXAM_COUNT_MISMATCH')).toBe(true);
    } finally {
      await badCounts.cleanup();
    }

    // 1b. Wrong Mock Exam domain split (17/10/12/12/9 instead of 16/11/12/12/9)
    const badSplit = await cloneFullFixture(full);
    try {
      const s2Path = path.join(badSplit.dir, 'mock-exams/mock-exam-1/scenarios/s2.yaml');
      const s2 = parseYaml(await fs.readFile(s2Path, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      // Change one D2 item (2.1) into D1 (1.1) -> D1=17, D2=10!
      const d2Item = s2.items.find((i) => String(i.primary_task_statement_id).startsWith('2.'))!;
      d2Item.primary_task_statement_id = '1.1';
      await fs.writeFile(s2Path, stringifyYaml(s2), 'utf8');

      // Update approval hash for that modified item so ONLY Gate 1 fails
      const loaded = await loadContentRelease({ dir: badSplit.dir, requireApprovals: false });
      const gateRes = await evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(gateRes.ok).toBe(false);
      expect(gateRes.blockers.some((b) => b.code === 'GATE1_MOCK_DOMAIN_SPLIT_MISMATCH')).toBe(true);
    } finally {
      await badSplit.cleanup();
    }

    // 1c. Missing v1.2 addition 3.6 in Mock Exam 3 (keep D3=12 by switching 3.6 -> 3.2!)
    const missingV12 = await cloneFullFixture(full);
    try {
      for (const s of [1, 2, 3, 4]) {
        const sp = path.join(missingV12.dir, `mock-exams/mock-exam-3/scenarios/s${s}.yaml`);
        const scen = parseYaml(await fs.readFile(sp, 'utf8')) as {
          items: Array<Record<string, unknown>>;
        };
        let modified = false;
        for (const item of scen.items) {
          if (item.primary_task_statement_id === '3.6') {
            item.primary_task_statement_id = '3.2';
            modified = true;
          }
        }
        if (modified) await fs.writeFile(sp, stringifyYaml(scen), 'utf8');
      }

      await expect(
        publishRelease({
          dir: missingV12.dir,
          releaseId: 'rel-missing-v12',
          namespace: full.namespace,
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(ReleaseGateError);

      const loaded = await loadContentRelease({ dir: missingV12.dir, requireApprovals: false });
      const gateRes = await evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(
        gateRes.blockers.some(
          (b) => b.code === 'GATE1_MISSING_V1_2_MOCK_COVERAGE' && b.targetId === 'mock-exam-3'
        )
      ).toBe(true);
    } finally {
      await missingV12.cleanup();
    }

    // 1d. Missing < 30 Task Statement coverage (eliminate TS 5.6 across all Mock Exams & Topic Test 5.3)
    const missingTs = await cloneFullFixture(full);
    try {
      const tt53Path = path.join(missingTs.dir, 'topic-tests/tt-5-3-end.yaml');
      const tt53 = parseYaml(await fs.readFile(tt53Path, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      for (const item of tt53.items) {
        if (item.primary_task_statement_id === '5.6') item.primary_task_statement_id = '5.5';
      }
      await fs.writeFile(tt53Path, stringifyYaml(tt53), 'utf8');

      for (const m of [1, 2, 3, 4]) {
        for (const s of [1, 2, 3, 4]) {
          const sp = path.join(missingTs.dir, `mock-exams/mock-exam-${m}/scenarios/s${s}.yaml`);
          const scen = parseYaml(await fs.readFile(sp, 'utf8')) as {
            items: Array<Record<string, unknown>>;
          };
          let changed = false;
          for (const item of scen.items) {
            if (item.primary_task_statement_id === '5.6') {
              item.primary_task_statement_id = '5.5';
              changed = true;
            }
          }
          if (changed) await fs.writeFile(sp, stringifyYaml(scen), 'utf8');
        }
      }

      const loaded = await loadContentRelease({ dir: missingTs.dir, requireApprovals: false });
      const gateRes = await evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(gateRes.ok).toBe(false);
      expect(gateRes.blockers.some((b) => b.code === 'GATE1_MISSING_TASK_STATEMENT_COVERAGE')).toBe(
        true
      );
    } finally {
      await missingTs.cleanup();
    }

    // 1e. Partial fixture (Milestone 1) hard-blocked in full_course mode on publish AND activate
    await expect(
      publishRelease({
        dir: MILESTONE_1_DIR,
        releaseId: 'rel-m1-blocked',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      })
    ).rejects.toThrow(ReleaseGateError);
  }, 90_000);

  it('Gate 2: hard-blocks on stale Lesson approval (edited widget asset), missing item/scenario approval, and missing adjudications (near-duplicate, §17, blind-solve disagreement, equivalent_refresh)', async () => {
    // 2a. Stale Lesson approval after editing a referenced widget asset
    const staleAsset = await cloneFullFixture(full);
    try {
      const assetPath = path.join(staleAsset.dir, 'assets/asset_sim_hook_lifecycle.yaml');
      const raw = await fs.readFile(assetPath, 'utf8');
      await fs.writeFile(
        assetPath,
        raw.replace('Hook Lifecycle Simulation Lab', 'Hook Lifecycle Simulation Lab (Edited)'),
        'utf8'
      );

      await expect(
        publishRelease({
          dir: staleAsset.dir,
          releaseId: 'rel-stale-asset',
          namespace: full.namespace,
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(ReleaseGateError);

      const loaded = await loadContentRelease({ dir: staleAsset.dir, requireApprovals: false });
      const gateRes = await evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(
        gateRes.blockers.some(
          (b) =>
            b.code === 'GATE2_APPROVAL_HASH_MISMATCH' &&
            b.targetType === 'lesson' &&
            b.targetId === 'topic-1-1-lesson-1'
        )
      ).toBe(true);
    } finally {
      await staleAsset.cleanup();
    }

    // 2b. Missing item approval & missing scenario approval
    const missingApprovals = await cloneFullFixture(full);
    try {
      const appPath = path.join(missingApprovals.dir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<{ target_type: string; target_id: string }>;
      };
      ledger.approvals = ledger.approvals.filter(
        (a) =>
          !(a.target_type === 'item' && a.target_id === 'item_tt_1_1_end_01_v1') &&
          !(a.target_type === 'scenario' && a.target_id === 'mock-exam-1-s1')
      );
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      const loaded = await loadContentRelease({ dir: missingApprovals.dir, requireApprovals: false });
      const gateRes = await evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(gateRes.ok).toBe(false);
      expect(
        gateRes.blockers.some(
          (b) => b.code === 'GATE2_MISSING_APPROVAL' && b.targetId === 'item_tt_1_1_end_01_v1'
        )
      ).toBe(true);
      expect(
        gateRes.blockers.some(
          (b) => b.code === 'GATE2_MISSING_APPROVAL' && b.targetId === 'mock-exam-1-s1'
        )
      ).toBe(true);
    } finally {
      await missingApprovals.cleanup();
    }

    // 2c. Missing adjudications for ALL 4 flagged conditions:
    //     - near-duplicate pair
    //     - §17 scope boundary flag
    //     - blind-solve disagreement
    //     - equivalent_refresh slot_id carry-forward
    const missingAdjs = await cloneFullFixture(full);
    try {
      // Near-duplicate: make item 2 of mock-exam-1 s1 nearly identical to item 1
      const m1s1Path = path.join(missingAdjs.dir, 'mock-exams/mock-exam-1/scenarios/s1.yaml');
      const m1s1 = parseYaml(await fs.readFile(m1s1Path, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      m1s1.items[1].stem_markdown = `${String(m1s1.items[0].stem_markdown)} variant`;

      // §17 scope boundary flag on item 3
      m1s1.items[2].stem_markdown = `${String(m1s1.items[2].stem_markdown)} Contrast briefly with Amazon Bedrock boundary.`;
      m1s1.items[2].section_17_boundary_note =
        'Explicit boundary note clarifying Amazon Bedrock is out of scope per CCAR-F §17.';
      await fs.writeFile(m1s1Path, stringifyYaml(m1s1), 'utf8');

      // equivalent_refresh on topic test item 1 (with confirmed_by/confirmed_at, but NO adjudication yet)
      const tt11Path = path.join(missingAdjs.dir, 'topic-tests/tt-1-1-end.yaml');
      const tt11 = parseYaml(await fs.readFile(tt11Path, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      tt11.items[0].supersedes = {
        item_id: 'item_tt_1_1_end_01_v0',
        reason: 'equivalent_refresh',
        confirmed_by: 'reviewer@introspect.test',
        confirmed_at: '2026-12-23T11:30:00Z',
      };
      await fs.writeFile(tt11Path, stringifyYaml(tt11), 'utf8');

      // Recompute hashes in approvals.yaml, mark item 4 as blind_solve_status: 'disagreement' (no adjudication),
      // AND strip blind-solve review from item 5 to prove Gate 2 rejects missing key-free blind-solve reviews!
      const appPath = path.join(missingAdjs.dir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<Record<string, unknown>>;
      };
      const loadedPre = await loadContentRelease({ dir: missingAdjs.dir, requireApprovals: false });
      for (const app of ledger.approvals) {
        if (app.target_type === 'item') {
          const freshHash = loadedPre.itemHashes.get(String(app.target_id));
          if (freshHash) app.content_sha256 = freshHash;
        }
        if (app.target_type === 'item' && app.target_id === 'item_mk1_s1_04_v1') {
          app.blind_solve_status = 'disagreement';
        }
        if (app.target_type === 'item' && app.target_id === 'item_mk1_s1_05_v1') {
          delete app.blind_solve_status;
          delete app.blind_solve_selected_option_id;
        }
      }
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      const loadedBefore = await loadContentRelease({ dir: missingAdjs.dir, requireApprovals: false });
      const blocked = await evaluateReleaseGates({
        loaded: loadedBefore,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(blocked.ok).toBe(false);
      const blockerCodes = new Set(blocked.blockers.map((b) => b.code));
      expect(blockerCodes.has('GATE2_MISSING_NEAR_DUPLICATE_ADJUDICATION')).toBe(true);
      expect(blockerCodes.has('GATE2_MISSING_SECTION_17_ADJUDICATION')).toBe(true);
      expect(blockerCodes.has('GATE2_MISSING_BLIND_SOLVE_ADJUDICATION')).toBe(true);
      expect(blockerCodes.has('GATE2_MISSING_BLIND_SOLVE_REVIEW')).toBe(true);
      expect(blockerCodes.has('GATE2_MISSING_EQUIVALENT_REFRESH_ADJUDICATION')).toBe(true);

      // Restore blind-solve review on item 5 AND add written human adjudications for all 4 conditions -> Gate 2 MUST PASS!
      const item5Approval = ledger.approvals.find(
        (a) => a.target_type === 'item' && a.target_id === 'item_mk1_s1_05_v1'
      )!;
      item5Approval.blind_solve_status = 'agreed';
      item5Approval.blind_solve_selected_option_id =
        loadedPre.mockExams[0].scenarios![0].items[4].answer_key.correct_option_id;
      const ts = '2026-12-23T12:15:00Z';
      const addAdj = (
        targetId: string,
        category:
          | 'near_duplicate'
          | 'section_17_scope'
          | 'blind_solve_disagreement'
          | 'equivalent_refresh',
        rationale: string,
        extra?: Record<string, unknown>
      ) => {
        const entry = ledger.approvals.find(
          (a) => a.target_type === 'item' && a.target_id === targetId
        )!;
        (entry.adjudications as Array<Record<string, unknown>>).push({
          category,
          reviewer: 'lead-reviewer@introspect.test',
          adjudicated_at: ts,
          resolution: 'confirmed',
          rationale,
          ...(extra ?? {}),
        });
      };

      addAdj('item_mk1_s1_02_v1', 'near_duplicate', 'Confirmed distinct engineering nuance.', {
        related_target_id: 'item_mk1_s1_01_v1',
      });
      addAdj('item_mk1_s1_03_v1', 'section_17_scope', 'Confirmed explicit §17 boundary contrast.', {
        rule_id: 'sec17_third_party_cloud_providers',
      });
      addAdj('item_mk1_s1_03_v1', 'section_17_scope', 'Confirmed syllabus §17 boundary contrast.', {
        rule_id: 'sec17_third_party_clouds',
      });
      addAdj('item_mk1_s1_04_v1', 'blind_solve_disagreement', 'Reviewed stem ambiguity and confirmed key.');
      addAdj('item_tt_1_1_end_01_v1', 'equivalent_refresh', 'Confirmed skill-equivalent wording refresh.');
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      const loadedAfter = await loadContentRelease({ dir: missingAdjs.dir, requireApprovals: false });
      const passed = await evaluateReleaseGates({
        loaded: loadedAfter,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(passed.ok, `Unexpected blockers after adjudication: ${JSON.stringify(passed.blockers)}`).toBe(
        true
      );
    } finally {
      await missingAdjs.cleanup();
    }

    // 2d. Tampering with a Lesson asset directly in Postgres MUST hard-block activateRelease!
    const tamperDb = await createIsolatedTestDatabase('t38_tamper_act');
    const tamperPool = new Pool({ connectionString: tamperDb.connectionString });
    try {
      await runMigrations({ connectionString: tamperDb.connectionString });
      await publishRelease({
        dir: full.dir,
        releaseId: 'rel-tamper-test',
        namespace: full.namespace,
        databaseUrl: tamperDb.connectionString,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      // Mutate lesson_assets.asset_json directly in DB without updating content_approvals
      await tamperPool.query(
        `UPDATE lesson_assets
            SET asset_json = jsonb_set(asset_json, '{title}', '"Tampered In DB"'::jsonb)
          WHERE content_release_id = $1 AND asset_id = $2`,
        ['rel-tamper-test', 'asset_sim_hook_lifecycle']
      );

      await expect(
        activateRelease({
          releaseId: 'rel-tamper-test',
          namespace: full.namespace,
          databaseUrl: tamperDb.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(ReleaseGateError);
    } finally {
      await tamperPool.end();
      await tamperDb.drop();
    }
  }, 90_000);

  it('resolves required anchors after the first 500 matching chunks', async () => {
    const earlyChunk = full.pineconeChunks.find(
      (chunk) => chunk.sectionKey === 'agent-sdk/hooks#outputs'
    )!;
    const manyEarlyChunks = Array.from({ length: 501 }, (_, index) => ({
      ...earlyChunk,
      id: `${earlyChunk.sectionKey}#bulk-${index}`,
      chunkIndex: index + 1,
      chunkCount: 502,
    }));
    const anchorAdapter = createInMemoryPineconeAdapter(
      [...full.pineconeChunks, ...manyEarlyChunks],
      { namespace: full.namespace }
    );
    const loaded = await loadContentRelease({ dir: full.dir });

    const report = await evaluateReleaseGates({
      loaded,
      namespace: full.namespace,
      releaseProfile: 'full_course',
      publicDir: full.dir,
      pineconeAdapter: {
        fetchCoreLessonSources: anchorAdapter.fetchCoreLessonSources,
        searchDocs: full.pineconeAdapter.searchDocs,
      },
    });

    expect(report.gates.pineconeAnchorsAndEval).toMatchObject({
      passed: true,
      unresolvedRefs: 0,
      retrievalEval: { anchorRegressions: 0, gatePassed: true },
    });
  });

  it('Gate 3: hard-blocks on unresolved Pinecone anchor, out_of_scope_rule ref, conceptual_only violation, and failing golden retrieval eval (Recall@5, MRR@5, anchor regression) on BOTH publish and activate', async () => {
    // 3a. Unresolved Pinecone anchor (drop agent-sdk/hooks#outputs chunk -> 0 chunks)
    const missingAnchorChunks = full.pineconeChunks.filter(
      (c) => c.sectionKey !== 'agent-sdk/hooks#outputs'
    );
    const missingAnchorAdapter = createInMemoryPineconeAdapter(missingAnchorChunks, {
      namespace: full.namespace,
    });

    await expect(
      publishRelease({
        dir: full.dir,
        releaseId: 'rel-missing-anchor',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: missingAnchorAdapter,
      })
    ).rejects.toThrow(/GATE3_UNRESOLVED_SOURCE_REF|0 chunk|resolved 0/i);

    // Also blocks activateRelease on an already-published release when candidate namespace drops anchor!
    await expect(
      activateRelease({
        releaseId: 'rel-full-v1',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: missingAnchorAdapter,
      })
    ).rejects.toThrow(/GATE3_UNRESOLVED_SOURCE_REF|0 chunk|resolved 0/i);

    // 3b. Source ref resolving to scope_status === 'out_of_scope_rule'
    const oosChunks = full.pineconeChunks.map((c) =>
      c.sectionKey === 'agent-sdk/hooks#outputs' ? { ...c, scopeStatus: 'out_of_scope_rule' } : c
    );
    const oosAdapter = createInMemoryPineconeAdapter(oosChunks, { namespace: full.namespace });
    await expect(
      publishRelease({
        dir: full.dir,
        releaseId: 'rel-oos-ref',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: oosAdapter,
      })
    ).rejects.toThrow(/GATE3_OUT_OF_SCOPE_SOURCE_REF|out_of_scope_rule/i);

    // 3c. scope_status === 'conceptual_only' ref used without scope_constraint: 'conceptual_only'
    const conceptualChunks = full.pineconeChunks.map((c) =>
      c.sectionKey === 'platform/compaction#server-side-compaction'
        ? { ...c, scopeStatus: 'conceptual_only' }
        : c
    );
    const conceptualAdapter = createInMemoryPineconeAdapter(conceptualChunks, {
      namespace: full.namespace,
    });
    await expect(
      publishRelease({
        dir: full.dir,
        releaseId: 'rel-conceptual-violation',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: conceptualAdapter,
      })
    ).rejects.toThrow(/GATE3_CONCEPTUAL_ONLY_VIOLATION|conceptual_only/i);

    // 3c-ii. conceptual_only chunk ALLOWS conceptual item with scope_constraint: 'conceptual_only',
    //        but still HARD-BLOCKS if the item tests implementation-level cache_control syntax!
    const conceptualClone = await cloneFullFixture(full);
    try {
      const tt51Path = path.join(conceptualClone.dir, 'topic-tests/tt-5-1-end.yaml');
      const tt51 = parseYaml(await fs.readFile(tt51Path, 'utf8')) as {
        items: Array<{
          item_id: string;
          stem_markdown: string;
          source_refs: Array<{ ref_type: string; ref_value: string; scope_constraint: string }>;
          answer_key: {
            grading_source_refs: Array<{ ref_type: string; ref_value: string; scope_constraint: string }>;
          };
        }>;
      };
      const conceptualRef = {
        ref_type: 'section_key',
        ref_value: 'platform/prompt-caching-overview#sec-q30_out_of_scope_conceptual_caching_and_sec17',
        scope_constraint: 'conceptual_only',
      };
      tt51.items[0].source_refs = [conceptualRef];
      tt51.items[0].answer_key.grading_source_refs = [conceptualRef];
      await fs.writeFile(tt51Path, stringifyYaml(tt51), 'utf8');

      // Recompute approval hash for modified item
      const appPath = path.join(conceptualClone.dir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<Record<string, unknown>>;
      };
      const loadedClean = await loadContentRelease({ dir: conceptualClone.dir, requireApprovals: false });
      const appEntry = ledger.approvals.find(
        (a) => a.target_type === 'item' && a.target_id === tt51.items[0].item_id
      )!;
      appEntry.content_sha256 = loadedClean.itemHashes.get(tt51.items[0].item_id)!;
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      const loadedConceptualOk = await loadContentRelease({
        dir: conceptualClone.dir,
        requireApprovals: false,
      });
      const okReport = await evaluateReleaseGates({
        loaded: loadedConceptualOk,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(okReport.ok, `Expected conceptual_only ref with conceptual_only constraint to pass, got: ${JSON.stringify(okReport.blockers)}`).toBe(true);

      // Now inject implementation-level cache_control syntax into that conceptual item -> MUST FAIL!
      tt51.items[0].stem_markdown = `${tt51.items[0].stem_markdown} Configure cache_control with type: "ephemeral" and inspect cache_creation_input_tokens.`;
      await fs.writeFile(tt51Path, stringifyYaml(tt51), 'utf8');
      const loadedImpl = await loadContentRelease({ dir: conceptualClone.dir, requireApprovals: false });
      appEntry.content_sha256 = loadedImpl.itemHashes.get(tt51.items[0].item_id)!;
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      const loadedImplChecked = await loadContentRelease({
        dir: conceptualClone.dir,
        requireApprovals: false,
      });
      const badImplReport = await evaluateReleaseGates({
        loaded: loadedImplChecked,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(badImplReport.ok).toBe(false);
      expect(
        badImplReport.blockers.some((b) => b.code === 'GATE3_CONCEPTUAL_ONLY_VIOLATION')
      ).toBe(true);
    } finally {
      await conceptualClone.cleanup();
    }

    // 3d. Failing Golden Retrieval Eval: Recall@5 < 90%
    const lowRecallAdapter: PineconeTestAdapter = {
      fetchCoreLessonSources: full.pineconeAdapter.fetchCoreLessonSources,
      async searchDocs(params) {
        return {
          chunks: [], // 0% Recall@5 & 0.0 MRR@5!
          pineconeMs: 2,
          rerankMs: null,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          resolvedNamespace: params.namespace ?? full.namespace,
          mode: params.mode ?? 'rrf2',
        };
      },
    };
    await expect(
      publishRelease({
        dir: full.dir,
        releaseId: 'rel-low-recall',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: lowRecallAdapter,
      })
    ).rejects.toThrow(/GATE3_GOLDEN_RETRIEVAL_EVAL_FAILED|Recall@5/i);

    // Also blocks activateRelease!
    await expect(
      activateRelease({
        releaseId: 'rel-full-v1',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: lowRecallAdapter,
      })
    ).rejects.toThrow(/GATE3_GOLDEN_RETRIEVAL_EVAL_FAILED|Recall@5/i);

    // 3e. Failing Golden Retrieval Eval: Recall@5 = 100%, but MRR@5 < 0.75 (expected hit always at rank 5 -> MRR = 0.20!)
    const fillerChunks: RetrievedChunk[] = [1, 2, 3, 4].map((n) => ({
      id: `filler-${n}#000`,
      score: 0.99 - n * 0.01,
      chunkText: 'Filler official doc chunk',
      headingPath: 'Filler',
      sectionKey: `agent-sdk/overview#filler-${n}`,
      docSlug: 'agent-sdk/overview',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'core',
      symbols: [],
      citationUrl: `https://code.claude.com/docs/en/agent-sdk/overview#filler-${n}`,
      docTitle: 'Claude Agent SDK — Overview',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    }));

    const lowMrrAdapter: PineconeTestAdapter = {
      fetchCoreLessonSources: full.pineconeAdapter.fetchCoreLessonSources,
      async searchDocs(params) {
        const real = await full.pineconeAdapter.searchDocs(params);
        const topMatch = real.chunks[0];
        return {
          ...real,
          chunks: topMatch ? [...fillerChunks, topMatch] : fillerChunks,
        };
      },
    };

    await expect(
      publishRelease({
        dir: full.dir,
        releaseId: 'rel-low-mrr',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: lowMrrAdapter,
      })
    ).rejects.toThrow(/MRR@5|GATE3_GOLDEN_RETRIEVAL_EVAL_FAILED/i);

    // 3f. Anchor regression (chunk returns anchorless citationUrl)
    const brokenCitationChunks = buildPassingGoldenPineconeChunks().map((c, idx) =>
      idx === 0 ? { ...c, citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks' } : c
    );
    const brokenCitationAdapter = createInMemoryPineconeAdapter(brokenCitationChunks, {
      namespace: full.namespace,
    });
    await expect(
      publishRelease({
        dir: full.dir,
        releaseId: 'rel-anchor-regression',
        namespace: full.namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: brokenCitationAdapter,
      })
    ).rejects.toThrow(/anchor regression|GATE3_/i);
  }, 90_000);

  it('Gate 3: wants a docs and an exam guide passage for every Step, and no longer every listed document among 16', async () => {
    const validLoaded = await loadContentRelease({ dir: full.dir });
    const passReport = await evaluateReleaseGates({
      loaded: validLoaded,
      namespace: full.namespace,
      releaseProfile: 'full_course',
      publicDir: full.dir,
      sampleFingerprints: full.sampleFingerprints,
      pineconeAdapter: full.pineconeAdapter,
      privateDir: full.dir,
    });
    expect(passReport.ok).toBe(true);
    // #104: the gate report carries every form's guessing scores, but no item-level detail
    expect(passReport.guessingCheck?.topicTests).toHaveLength(22);
    expect(passReport.guessingCheck?.mockExams).toHaveLength(4);
    expect(formatReleaseGatesMarkdown(passReport)).toContain('| `tt-1-1-end` |');
    const safeGates = toSafeAggregateReleaseGatesReport(passReport);
    expect(safeGates.guessingCheck?.topicTests).toHaveLength(22);
    expect(JSON.stringify([passReport, safeGates])).not.toContain('localItemDetails');
    expect(passReport.gates.pineconeAnchorsAndEval).toMatchObject({
      passed: true,
      checkedSteps: allSteps(validLoaded),
      stepSourceGaps: 0,
    });

    // topic-2-1-lesson-1 lists 17 documents, one more than the old limit of 16 passages.
    const seventeenDocs = CURATED_CORPUS_MANIFEST.filter(
      (entry) => entry.scopeStatus === 'core'
    ).slice(0, 17);
    expect(seventeenDocs).toHaveLength(17);

    const extraChunks: RetrievedChunk[] = seventeenDocs.map((entry) => ({
      id: `${entry.docSlug}#overview#000`,
      score: null,
      chunkText: `Official documentation for ${entry.docTitle}.`,
      headingPath: `${entry.docTitle} > Overview`,
      sectionKey: `${entry.docSlug}#overview`,
      docSlug: entry.docSlug,
      sourcePortal: entry.sourcePortal,
      examDomains: entry.examDomains,
      taskStatements: entry.taskStatements,
      productArea: entry.productArea,
      scopeStatus: 'core',
      symbols: [],
      citationUrl:
        entry.kind === 'exam_guide_pdf'
          ? `${EXAM_GUIDE_V1_2_PDF_URL}#page=7`
          : `${entry.canonicalUrl}#overview`,
      docTitle: entry.docTitle,
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
      ...(entry.kind === 'exam_guide_pdf' ? { pdfPage: 7 } : {}),
    }));

    const seventeenClone = await cloneFullFixture(full);
    try {
      const lessonPath = path.join(seventeenClone.dir, 'lessons/topic-2-1-lesson-1.yaml');
      const lessonDoc = parseYaml(await fs.readFile(lessonPath, 'utf8')) as Record<string, unknown>;
      lessonDoc.core_source_refs = seventeenDocs.map((entry) => ({
        ref_type: 'doc_slug',
        ref_value: entry.docSlug,
        scope_constraint: 'standard',
      }));
      await fs.writeFile(lessonPath, stringifyYaml(lessonDoc), 'utf8');

      // Update approval hash for topic-2-1-lesson-1 so only Gate 3 could fail
      const loadedPre = await loadContentRelease({
        dir: seventeenClone.dir,
        requireApprovals: false,
      });
      const updatedBundle = loadedPre.lessons.find(
        (b) => b.lesson.lesson_id === 'topic-2-1-lesson-1'
      )!;
      const newHash = computeLessonBundleSha256(
        updatedBundle.lesson as Record<string, unknown>,
        updatedBundle.assets.map((a) => a.asset)
      );
      const appPath = path.join(seventeenClone.dir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<Record<string, unknown>>;
      };
      const appEntry = ledger.approvals.find(
        (a) => a.target_type === 'lesson' && a.target_id === 'topic-2-1-lesson-1'
      )!;
      appEntry.content_sha256 = newHash;
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      const loadedBlocked = await loadContentRelease({
        dir: seventeenClone.dir,
        requireApprovals: false,
      });
      const adapterWith17Docs = createInMemoryPineconeAdapter(
        [...full.pineconeChunks, ...extraChunks],
        { namespace: full.namespace }
      );
      const report = await evaluateReleaseGates({
        loaded: loadedBlocked,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: {
          fetchCoreLessonSources: adapterWith17Docs.fetchCoreLessonSources,
          searchDocs: full.pineconeAdapter.searchDocs,
        },
      });

      expect(report.blockers).toEqual([]);
      expect(report.ok).toBe(true);

      // Without the exam guide, no Step can be published.
      const withoutGuide = await evaluateReleaseGates({
        loaded: validLoaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: createInMemoryPineconeAdapter(
          full.pineconeChunks.filter((c) => c.docSlug !== 'exam-guide/ccar-f-v1.2'),
          { namespace: full.namespace }
        ),
      });
      expect(withoutGuide.ok).toBe(false);
      expect(withoutGuide.gates.pineconeAnchorsAndEval.stepSourceGaps).toBe(allSteps(validLoaded));
      expect(withoutGuide.blockers).toContainEqual(
        expect.objectContaining({
          code: 'GATE3_STEP_WITHOUT_SOURCES',
          targetType: 'lesson',
          targetId: 'topic-2-1-lesson-1',
          message: expect.stringContaining('no passage from the exam guide'),
        })
      );
    } finally {
      await seventeenClone.cleanup();
    }
  });

  it('Gate 3 and the draft checks: a pinned passage must exist and be in scope, an excluded one must only exist', async () => {
    const loaded = await loadContentRelease({ dir: full.dir });
    const beat = loaded.lessons[0].lesson.teaching_beats[0];
    const check = (chunks: RetrievedChunk[] = full.pineconeChunks) =>
      evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: createInMemoryPineconeAdapter(chunks, { namespace: full.namespace }),
      });
    // Editing the Lesson here outdates its approval, which is another gate's business.
    const codes = async (chunks?: RetrievedChunk[]) =>
      (await check(chunks)).blockers.filter((b) => b.category !== 'approvals').map((b) => b.code);
    const target = full.pineconeChunks.find((c) => c.docSlug === 'agent-sdk/hooks')!;
    const leftOut = [
      ...full.pineconeChunks,
      { ...target, id: 'x#000', sectionKey: 'agent-sdk/hooks#left-out', scopeStatus: 'out_of_scope_rule' },
      { ...target, id: 'y#000', sectionKey: 'agent-sdk/hooks#concept', scopeStatus: 'conceptual_only' },
      {
        ...target,
        id: 'z#000',
        docSlug: 'claude-code/voice-dictation',
        docTitle: 'Voice Dictation',
        headingPath: 'Voice Dictation > Setup',
        sectionKey: 'claude-code/voice-dictation#setup',
        chunkText: 'Microphone dictation setup notes.',
        citationUrl: 'https://code.claude.com/docs/en/voice-dictation#setup',
        examDomains: [],
        taskStatements: [],
        scopeStatus: 'out_of_scope_rule',
        symbols: [],
      },
    ];

    beat.pinned_source_refs = ['agent-sdk/hooks#not-there'];
    expect(await codes()).toContain('GATE3_UNRESOLVED_SOURCE_REF');
    beat.pinned_source_refs = ['agent-sdk/hooks#left-out'];
    expect(await codes(leftOut)).toContain('GATE3_OUT_OF_SCOPE_SOURCE_REF');
    beat.pinned_source_refs = ['agent-sdk/hooks#concept'];
    expect(await codes(leftOut)).toEqual([]);
    beat.pinned_source_refs = ['claude-code/voice-dictation#setup'];
    const pinnedSec17 = await codes(leftOut);
    expect(pinnedSec17).toContain('SECTION_17_EXCLUSION_VIOLATION');
    expect(pinnedSec17).toContain('GATE3_OUT_OF_SCOPE_SOURCE_REF');

    beat.pinned_source_refs = undefined;
    beat.excluded_source_refs = ['agent-sdk/hooks#not-there'];
    expect(await codes()).toContain('GATE3_UNRESOLVED_SOURCE_REF');
    beat.excluded_source_refs = [
      'agent-sdk/hooks#left-out',
      'agent-sdk/hooks#concept',
      'claude-code/voice-dictation#setup',
    ];
    expect(await codes(leftOut)).toEqual([]);

    beat.excluded_source_refs = undefined;
  });

  it('Gate 3 and the draft checks: checked_facts sources must exist and be in scope', async () => {
    const loaded = await loadContentRelease({ dir: full.dir });
    const lessonDoc = loaded.lessons[0].lesson;
    const beat = lessonDoc.teaching_beats[0];
    const check = (chunks: RetrievedChunk[] = full.pineconeChunks) =>
      evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: createInMemoryPineconeAdapter(chunks, { namespace: full.namespace }),
      });
    const codes = async (chunks?: RetrievedChunk[]) =>
      (await check(chunks)).blockers.filter((b) => b.category !== 'approvals').map((b) => b.code);
    const target = full.pineconeChunks.find((c) => c.docSlug === 'agent-sdk/hooks')!;
    const leftOut = [
      ...full.pineconeChunks,
      { ...target, id: 'x#000', sectionKey: 'agent-sdk/hooks#left-out', scopeStatus: 'out_of_scope_rule' },
      { ...target, id: 'y#000', sectionKey: 'agent-sdk/hooks#concept', scopeStatus: 'conceptual_only' },
      {
        ...target,
        id: 'z#000',
        docSlug: 'claude-code/voice-dictation',
        docTitle: 'Voice Dictation',
        headingPath: 'Voice Dictation > Setup',
        sectionKey: 'claude-code/voice-dictation#setup',
        chunkText: 'Microphone dictation setup notes.',
        citationUrl: 'https://code.claude.com/docs/en/voice-dictation#setup',
        examDomains: [],
        taskStatements: [],
        scopeStatus: 'out_of_scope_rule',
        symbols: [],
      },
    ];
    const factBase = {
      id: 'hook_fact',
      wrong_belief: 'A hook cannot deny a tool call.',
      fact: 'A PreToolUse hook can deny a tool call.',
      steps: [beat.beat_id],
    };
    const siblingFacts = [
      {
        id: 'hook_fact_two',
        wrong_belief: 'PostToolUse hooks block calls before execution.',
        fact: 'PostToolUse hooks run after a tool call finishes.',
        steps: [beat.beat_id],
        sources: ['agent-sdk/hooks#concept'],
      },
      {
        id: 'hook_fact_three',
        wrong_belief: 'Hooks only run on Bash tool calls.',
        fact: 'Hook matchers can match any tool name.',
        steps: [beat.beat_id],
        sources: ['agent-sdk/hooks#concept'],
      },
    ];
    lessonDoc.checked_facts = [
      { ...factBase, sources: ['agent-sdk/hooks#not-there'] },
      ...siblingFacts,
    ];
    expect(await codes(leftOut)).toContain('GATE3_UNRESOLVED_SOURCE_REF');
    lessonDoc.checked_facts = [
      { ...factBase, sources: ['agent-sdk/hooks#left-out'] },
      ...siblingFacts,
    ];
    expect(await codes(leftOut)).toContain('GATE3_OUT_OF_SCOPE_SOURCE_REF');
    lessonDoc.checked_facts = [
      { ...factBase, sources: ['claude-code/voice-dictation#setup'] },
      ...siblingFacts,
    ];
    const factSec17 = await codes(leftOut);
    expect(factSec17).toContain('SECTION_17_EXCLUSION_VIOLATION');
    expect(factSec17).toContain('GATE3_OUT_OF_SCOPE_SOURCE_REF');
    lessonDoc.checked_facts = [
      { ...factBase, sources: ['agent-sdk/hooks#concept'] },
      ...siblingFacts,
    ];
    expect(await codes(leftOut)).toEqual([]);
    lessonDoc.checked_facts = undefined;
  });

  it('preloads at least one passage per listed document for all real Lessons across all registered courses (including topic-2-1-lesson-1)', async () => {
    const courses = resolveSweepCourses();
    expect(courses.length).toBeGreaterThan(0);

    for (const course of courses) {
      const { contentDir } = resolveCourseSweepPaths(course);
      const loadedPublic = await loadContentRelease({
        dir: contentDir,
        publicOnly: true,
        requireApprovals: false,
      });
      expect(loadedPublic.lessons, `${course.examCode} lesson count`).toHaveLength(
        course.expectedLessonCount + course.expectedSharedLessonCount
      );

      // Build a dense 20-chunk-per-document corpus covering every curated official document
      // plus any extra doc_slugs referenced by this course (e.g. demo-f's exam-guide/demo-f-v1.0
      // and platform/streaming) so alphabetically-early documents would starve later ones under
      // the old sort-and-cut logic.
      const denseCorpusChunks: RetrievedChunk[] = [];
      const seenDocSlugs = new Set<string>();
      for (const entry of CURATED_CORPUS_MANIFEST) {
        seenDocSlugs.add(entry.docSlug);
        for (let i = 0; i < 20; i++) {
          const anchor =
            entry.kind === 'exam_guide_pdf'
              ? `page-${i + 5}-sec`
              : `sec-${String(i).padStart(2, '0')}`;
          const sectionKey = `${entry.docSlug}#${anchor}`;
          denseCorpusChunks.push({
            id: `${sectionKey}#000`,
            score: null,
            chunkText: `${entry.docTitle} section ${i} official documentation content.`,
            headingPath: `${entry.docTitle} > Section ${i}`,
            sectionKey,
            docSlug: entry.docSlug,
            sourcePortal: entry.sourcePortal,
            examDomains: entry.examDomains,
            taskStatements: entry.taskStatements,
            productArea: entry.productArea,
            scopeStatus: entry.scopeStatus,
            symbols: [],
            citationUrl:
              entry.kind === 'exam_guide_pdf'
                ? `${EXAM_GUIDE_V1_2_PDF_URL}#page=${i + 5}`
                : `${entry.canonicalUrl}#${anchor}`,
            docTitle: entry.docTitle,
            docVersion: '2026-12-23',
            chunkIndex: 0,
            chunkCount: 1,
            ...(entry.kind === 'exam_guide_pdf' ? { pdfPage: i + 5 } : {}),
          });
        }
      }

      // Add dense chunks for any course-specific doc_slugs not in CURATED_CORPUS_MANIFEST
      for (const bundle of loadedPublic.lessons) {
        for (const ref of bundle.lesson.core_source_refs) {
          const slug = ref.ref_type === 'section_key' ? ref.ref_value.split('#')[0] : ref.ref_value;
          if (seenDocSlugs.has(slug)) continue;
          seenDocSlugs.add(slug);
          const isExamGuide = slug.startsWith('exam-guide/');
          for (let i = 0; i < 20; i++) {
            const anchor = isExamGuide
              ? `page-${i + 5}-sec`
              : `sec-${String(i).padStart(2, '0')}`;
            const sectionKey = `${slug}#${anchor}`;
            denseCorpusChunks.push({
              id: `${sectionKey}#000`,
              score: null,
              chunkText: `${slug} section ${i} official documentation content.`,
              headingPath: `${slug} > Section ${i}`,
              sectionKey,
              docSlug: slug,
              sourcePortal: isExamGuide ? 'exam_guide' : 'platform',
              examDomains: [loadedPublic.syllabus.exam_domains[0].domain_id],
              taskStatements: bundle.lesson.task_statement_ids,
              productArea: isExamGuide ? 'exam-guide' : 'messages-api',
              scopeStatus: 'core',
              symbols: [],
              citationUrl: `https://platform.claude.com/docs/en/${slug}#${anchor}`,
              docTitle: slug,
              docVersion: '2026-12-23',
              chunkIndex: 0,
              chunkCount: 1,
              ...(isExamGuide ? { pdfPage: i + 5 } : {}),
            });
          }
        }
      }

      // Include all explicit section_keys referenced by public Lessons (e.g. Exam Guide Task Statements & Exercise 1)
      const seenExplicitSections = new Set(denseCorpusChunks.map((c) => c.sectionKey));
      for (const bundle of loadedPublic.lessons) {
        for (const ref of bundle.lesson.core_source_refs) {
          if (ref.ref_type !== 'section_key' || seenExplicitSections.has(ref.ref_value)) continue;
          seenExplicitSections.add(ref.ref_value);
          const [docSlug, anchor] = ref.ref_value.split('#');
          const isExamGuide = docSlug === 'exam-guide/ccar-f-v1.2';
          const pageMatch = anchor?.match(/^page-(\d+)/);
          const pdfPage = pageMatch ? Number(pageMatch[1]) : 5;
          denseCorpusChunks.push({
            id: `${ref.ref_value}#000`,
            score: null,
            chunkText: `Official reference passage for ${ref.ref_value}.`,
            headingPath: isExamGuide ? `Exam Guide > ${anchor}` : `${docSlug} > ${anchor}`,
            sectionKey: ref.ref_value,
            docSlug,
            sourcePortal: isExamGuide ? 'exam_guide' : 'platform',
            examDomains: [loadedPublic.syllabus.exam_domains[0].domain_id],
            taskStatements: bundle.lesson.task_statement_ids,
            productArea: isExamGuide ? 'exam-guide' : 'agent-sdk',
            scopeStatus: 'core',
            symbols: [],
            citationUrl: isExamGuide
              ? `${EXAM_GUIDE_V1_2_PDF_URL}#page=${pdfPage}`
              : `https://docs.anthropic.com/en/docs/${docSlug}#${anchor}`,
            docTitle: isExamGuide
              ? 'Claude Certified Architect – Foundations Exam Guide (v1.2)'
              : docSlug,
            docVersion: '2026-12-23',
            chunkIndex: 0,
            chunkCount: 1,
            ...(isExamGuide ? { pdfPage } : {}),
          });
        }
      }

      const namespace = `${course.examCode}-dense-lessons`;
      const adapter = createInMemoryPineconeAdapter(denseCorpusChunks, { namespace });

      for (const bundle of loadedPublic.lessons) {
        const refs: SourceRef[] = bundle.lesson.core_source_refs.map((r) =>
          r.ref_type === 'section_key'
            ? { type: 'section', sectionKey: r.ref_value }
            : { type: 'page', docSlug: r.ref_value }
        );
        const listedDocs = getListedDocumentSlugs(refs);
        const preloaded = await adapter.fetchCoreLessonSources(refs, {
          namespace,
          maxChunks: 16,
          taskStatementIds: bundle.lesson.task_statement_ids,
        });

        const coveredDocs = new Set(preloaded.chunks.map((c) => c.docSlug));
        for (const docSlug of listedDocs) {
          expect(
            coveredDocs.has(docSlug),
            `${course.examCode} Lesson ${bundle.lesson.lesson_id} missing preloaded passage for ${docSlug}`
          ).toBe(true);
        }

        if (course.examCode === 'ccar-f' && bundle.lesson.lesson_id === 'topic-2-1-lesson-1') {
          expect(preloaded.chunks).toHaveLength(16);
          expect(preloaded.chunks.slice(0, 3).map((c) => c.docSlug)).toEqual([
            'platform/define-tools',
            'platform/how-tool-use-works',
            'mcp/spec-server-tools',
          ]);
        }
      }
    }
  });

  it('CLI (scripts/content-cli.ts & runContentCli): supports --help, validate (JSON/Markdown, exit 0/1), full-course publish/activate, and --allow-partial-fixture guard', async () => {
    // 1. --help exits 0 cleanly
    const helpOut = await execFileAsync(
      'pnpm',
      ['exec', 'tsx', 'scripts/content-cli.ts', '--help'],
      { cwd: process.cwd() }
    );
    expect(helpOut.stdout).toContain('validate');
    expect(helpOut.stdout).toContain('publish');
    expect(helpOut.stdout).toContain('activate');
    expect(helpOut.stdout).toContain('--allow-partial-fixture');

    // 2. validate CLI exits 0 on valid fixture (JSON & Markdown)
    const valJson = await execFileAsync(
      'pnpm',
      ['exec', 'tsx', 'scripts/content-cli.ts', 'validate', '--public-dir', full.dir, '--json'],
      { cwd: process.cwd() }
    );
    const parsedVal = JSON.parse(valJson.stdout.trim());
    expect(parsedVal.ok).toBe(true);
    expect(parsedVal.summary.totalItems).toBe(402);

    const valMd = await execFileAsync(
      'pnpm',
      ['exec', 'tsx', 'scripts/content-cli.ts', 'validate', '--public-dir', MILESTONE_1_DIR, '--markdown'],
      { cwd: process.cwd() }
    );
    expect(valMd.stdout).toContain('# Content QA Validation Report');
    expect(valMd.stdout).toContain('**Status:** PASS');

    // 3. validate CLI exits 1 on §17 violation and outputs structured JSON blocker
    const badDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-cli-bad-'));
    try {
      await fs.cp(MILESTONE_1_DIR, badDir, { recursive: true });
      const ttPath = path.join(badDir, 'topic-tests/tt-1-3-end.yaml');
      const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
        items: Array<{ stem_markdown: string }>;
      };
      tt.items[0].stem_markdown = 'Configure Amazon Bedrock cross-region inference with SAML SSO.';
      await fs.writeFile(ttPath, stringifyYaml(tt), 'utf8');

      let failedCode: number | undefined;
      let stdout = '';
      try {
        await execFileAsync(
          'pnpm',
          ['exec', 'tsx', 'scripts/content-cli.ts', 'validate', '--public-dir', badDir, '--json'],
          { cwd: process.cwd() }
        );
      } catch (err) {
        const e = err as { code?: number; stdout?: string };
        failedCode = e.code;
        stdout = e.stdout ?? '';
      }
      expect(failedCode).toBe(1);
      const parsedErr = JSON.parse(stdout.trim());
      expect(parsedErr.ok).toBe(false);
      expect(
        parsedErr.blockers.some((b: { code: string }) => b.code === 'SECTION_17_EXCLUSION_VIOLATION')
      ).toBe(true);
    } finally {
      await fs.rm(badDir, { recursive: true, force: true });
    }

    // 4. Non-test CLI (VITEST unset, NODE_ENV=development) HARD-BLOCKS partial fixture without --allow-partial-fixture,
    //    allows with --allow-partial-fixture in dev, and REFUSES --allow-partial-fixture in production!
    const cliDb = await createIsolatedTestDatabase('t38_cli_subproc');
    try {
      await runMigrations({ connectionString: cliDb.connectionString });
      const devEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'development',
        DATABASE_URL_UNPOOLED: cliDb.connectionString,
      };
      for (const [k, v] of Object.entries(process.env)) {
        if (
          v !== undefined &&
          k !== 'NODE_ENV' &&
          k !== 'DATABASE_URL_UNPOOLED' &&
          k !== 'VITEST' &&
          k !== 'VITEST_POOL_ID' &&
          k !== 'VITEST_WORKER_ID'
        ) {
          devEnv[k] = v;
        }
      }

      // Without --allow-partial-fixture -> MUST FAIL in release mode!
      await expect(
        execFileAsync(
          'pnpm',
          [
            'exec',
            'tsx',
            'scripts/content-cli.ts',
            'publish',
            '--dir',
            MILESTONE_1_DIR,
            '--release-id',
            'rel-dev-blocked',
            '--namespace',
            'ns-dev',
          ],
          { cwd: process.cwd(), env: devEnv }
        )
      ).rejects.toThrow();

      // With --allow-partial-fixture in production -> MUST FAIL!
      await expect(
        execFileAsync(
          'pnpm',
          [
            'exec',
            'tsx',
            'scripts/content-cli.ts',
            'publish',
            '--dir',
            MILESTONE_1_DIR,
            '--release-id',
            'rel-prod-blocked',
            '--namespace',
            'ns-prod',
            '--allow-partial-fixture',
          ],
          { cwd: process.cwd(), env: { ...devEnv, NODE_ENV: 'production' } }
        )
      ).rejects.toThrow(/production/i);

      // With --allow-partial-fixture in development -> SUCCEEDS!
      const devSmoke = await execFileAsync(
        'pnpm',
        [
          'exec',
          'tsx',
          'scripts/content-cli.ts',
          'publish',
          '--dir',
          MILESTONE_1_DIR,
          '--release-id',
          'rel-dev-smoke',
          '--namespace',
          'ns-dev',
          '--allow-partial-fixture',
        ],
        { cwd: process.cwd(), env: devEnv }
      );
      expect(JSON.parse(devSmoke.stdout.trim()).ok).toBe(true);

      // In-process runContentCli with injectable pineconeAdapter publishes & activates full course!
      const cliPub = (await runContentCli(
        [
          'publish',
          '--dir',
          full.dir,
          '--release-id',
          'rel-full-cli',
          '--namespace',
          full.namespace,
          '--database-url',
          cliDb.connectionString,
        ],
        { pineconeAdapter: full.pineconeAdapter }
      )) as { ok: boolean; releaseId: string };
      expect(cliPub.ok).toBe(true);
      expect(cliPub.releaseId).toBe('rel-full-cli');

      const cliAct = (await runContentCli(
        [
          'activate',
          '--release-id',
          'rel-full-cli',
          '--namespace',
          full.namespace,
          '--database-url',
          cliDb.connectionString,
        ],
        { pineconeAdapter: full.pineconeAdapter }
      )) as { ok: boolean; active: { contentReleaseId: string } };
      expect(cliAct.ok).toBe(true);
      expect(cliAct.active.contentReleaseId).toBe('rel-full-cli');
    } finally {
      await cliDb.drop();
    }
  }, 90_000);

  it('content-publish-perf-F1, F3, F4: batches publishRelease <= 30 queries, collapses activateRelease <= 12 queries + 1 pool, and deduplicates Gate 3 fetchCoreLessonSources calls', async () => {
    const perfDb = await createIsolatedTestDatabase('perf_f1_f3_f4');
    const perfClone = await cloneFullFixture(full);
    try {
      await runMigrations({ connectionString: perfDb.connectionString });

      // Inject ragged secondary_task_statement_ids ([], ['1.2'], ['1.2', '1.3']),
      // duplicate source_refs (verifying 1-based display_order gaps), supersedes.notes,
      // explicit slot_id: null vs omitted slot_id, and omitted distractor_flaw_type!
      const ttPath = path.join(perfClone.dir, 'topic-tests/tt-1-1-end.yaml');
      const ttDoc = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      ttDoc.items[0].secondary_task_statement_ids = [];
      ttDoc.items[1].secondary_task_statement_ids = ['1.2'];
      ttDoc.items[2].secondary_task_statement_ids = ['1.2', '1.3'];
      ttDoc.items[0].supersedes = {
        item_id: 'item_tt_1_1_end_01_v0',
        reason: 'objective_changed',
        notes: 'Preserved supersedes notes across DB round-trip.',
      };
      // Remove distractor_flaw_type on correct option of item 0 (omitted vs explicit null)
      const opts0 = ttDoc.items[0].options as Array<Record<string, unknown>>;
      const key0 = (ttDoc.items[0].answer_key as { correct_option_id: string }).correct_option_id;
      for (const opt of opts0) {
        if (opt.option_id === key0) delete opt.distractor_flaw_type;
      }
      await fs.writeFile(ttPath, stringifyYaml(ttDoc), 'utf8');

      // Add duplicate source_refs on lesson 1: [A, A, B] -> must keep A at display_order=1 and B at display_order=3!
      const l1Path = path.join(perfClone.dir, 'lessons/topic-1-1-lesson-1.yaml');
      const l1Doc = parseYaml(await fs.readFile(l1Path, 'utf8')) as {
        core_source_refs: Array<{ ref_type: string; ref_value: string; scope_constraint: string }>;
      };
      const firstRef = l1Doc.core_source_refs[0];
      const secondRef =
        firstRef.ref_value === 'claude-code/mcp#project-scope'
          ? { ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' }
          : { ref_type: 'section_key', ref_value: 'claude-code/mcp#project-scope', scope_constraint: 'standard' };
      l1Doc.core_source_refs = [firstRef, { ...firstRef }, secondRef];
      await fs.writeFile(l1Path, stringifyYaml(l1Doc), 'utf8');

      // Recompute approval hashes for mutated lesson & topic test items
      const loadedPre = await loadContentRelease({ dir: perfClone.dir, requireApprovals: false });
      const appPath = path.join(perfClone.dir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<Record<string, unknown>>;
      };
      for (const app of ledger.approvals) {
        if (app.target_type === 'item') {
          const fresh = loadedPre.itemHashes.get(String(app.target_id));
          if (fresh) app.content_sha256 = fresh;
        } else if (app.target_type === 'lesson' && app.target_id === 'topic-1-1-lesson-1') {
          const lb = loadedPre.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1')!;
          app.content_sha256 = lb.contentSha256;
        }
      }
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      // Count fetchCoreLessonSources calls in Gate 3 (F3: strictly Math.ceil(uniqueRefs / 40), zero duplicate during runRetrievalEval)
      const fetchCallSizes: number[] = [];
      const spiedAdapter: PineconeTestAdapter = {
        searchDocs: full.pineconeAdapter.searchDocs,
        async fetchCoreLessonSources(refs, opts) {
          fetchCallSizes.push(refs.length);
          return full.pineconeAdapter.fetchCoreLessonSources(refs, opts);
        },
      };

      // Spy on pg Client.prototype.query to count exact DB round-trips during publishRelease
      const querySpy = vi.spyOn(Client.prototype, 'query');
      let publishQueryCount = 0;
      try {
        querySpy.mockClear();
        const pub = await publishRelease({
          dir: perfClone.dir,
          releaseId: 'rel-perf-v1',
          namespace: full.namespace,
          databaseUrl: perfDb.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: spiedAdapter,
        });
        publishQueryCount = querySpy.mock.calls.length;
        expect(pub.ok).toBe(true);
        expect(pub.counts.items).toBe(402);
      } finally {
        querySpy.mockRestore();
      }

      // F1: <= 30 queries for full 402-item / 152-asset course (vs 3,799 previously!)
      expect(publishQueryCount).toBeLessThanOrEqual(30);
      // F3: Gate 3 fetched refs ONLY once (no duplicate fetch during runRetrievalEval!). The second
      // fetch is the exam guide, for the sources of the Steps.
      expect(fetchCallSizes.length).toBe(2);
      expect(fetchCallSizes[1]).toBe(1);

      // Verify ragged secondary_task_statement_ids, supersedes_notes, and source_refs display_order gaps in DB
      const checkPool = new Pool({ connectionString: perfDb.connectionString });
      try {
        const itemsCheck = await checkPool.query<{
          item_id: string;
          secondary_task_statement_ids: string[];
          supersedes_notes: string | null;
        }>(
          `SELECT item_id, secondary_task_statement_ids, supersedes_notes
             FROM items
            WHERE content_release_id = 'rel-perf-v1'
              AND item_id IN ('item_tt_1_1_end_01_v1', 'item_tt_1_1_end_02_v1', 'item_tt_1_1_end_03_v1')
            ORDER BY item_id ASC`
        );
        expect(itemsCheck.rows).toEqual([
          {
            item_id: 'item_tt_1_1_end_01_v1',
            secondary_task_statement_ids: [],
            supersedes_notes: 'Preserved supersedes notes across DB round-trip.',
          },
          {
            item_id: 'item_tt_1_1_end_02_v1',
            secondary_task_statement_ids: ['1.2'],
            supersedes_notes: null,
          },
          {
            item_id: 'item_tt_1_1_end_03_v1',
            secondary_task_statement_ids: ['1.2', '1.3'],
            supersedes_notes: null,
          },
        ]);

        const refOrderCheck = await checkPool.query<{
          ref_value: string;
          display_order: number;
        }>(
          `SELECT ref_value, display_order
             FROM source_refs
            WHERE content_release_id = 'rel-perf-v1'
              AND owner_type = 'lesson'
              AND owner_id = 'topic-1-1-lesson-1'
            ORDER BY display_order ASC`
        );
        expect(refOrderCheck.rows.map((r) => r.display_order)).toEqual([1, 3]);
      } finally {
        await checkPool.end();
      }

      // F4: activateRelease executes <= 12 total DB queries and reuses a single unpooled Pool
      fetchCallSizes.length = 0;
      const actQuerySpy = vi.spyOn(Client.prototype, 'query');
      const poolEndSpy = vi.spyOn(Pool.prototype, 'end');
      let activateQueryCount = 0;
      let poolsClosed = 0;
      try {
        actQuerySpy.mockClear();
        poolEndSpy.mockClear();
        const act = await activateRelease({
          releaseId: 'rel-perf-v1',
          namespace: full.namespace,
          databaseUrl: perfDb.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: spiedAdapter,
        });
        activateQueryCount = actQuerySpy.mock.calls.length;
        poolsClosed = poolEndSpy.mock.calls.length;
        expect(act.ok).toBe(true);
      } finally {
        actQuerySpy.mockRestore();
        poolEndSpy.mockRestore();
      }

      expect(activateQueryCount).toBeLessThanOrEqual(12);
      expect(poolsClosed).toBe(1);
      expect(fetchCallSizes.length).toBe(1);
    } finally {
      await perfClone.cleanup();
      await perfDb.drop();
    }
  });

  it('content-cli-qa-gates-F1: detects DB tampering on items, item_options, item_keys, supersedes_notes, manifest_hash, and missing item_keys in BOTH full_course and fixture_slice', async () => {
    const f1Db = await createIsolatedTestDatabase('f1_item_tamper');
    const f1Pool = new Pool({ connectionString: f1Db.connectionString });
    try {
      await runMigrations({ connectionString: f1Db.connectionString });
      await publishRelease({
        dir: MILESTONE_1_DIR,
        releaseId: 'rel-f1-slice',
        namespace: 'ns-f1-slice',
        databaseUrl: f1Db.connectionString,
        releaseProfile: 'fixture_slice',
      });

      // Baseline clean activation succeeds
      const cleanAct = await activateRelease({
        releaseId: 'rel-f1-slice',
        namespace: 'ns-f1-slice',
        databaseUrl: f1Db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      expect(cleanAct.ok).toBe(true);

      // 1. Tamper items.stem_markdown without updating items.content_sha256 or content_approvals -> MUST fail Gate 2!
      const origStem = (
        await f1Pool.query<{ stem_markdown: string }>(
          `SELECT stem_markdown FROM items WHERE content_release_id = 'rel-f1-slice' AND item_id = 'item_tt_d1_t3_01_v1'`
        )
      ).rows[0].stem_markdown;
      await f1Pool.query(
        `UPDATE items SET stem_markdown = $1 WHERE content_release_id = 'rel-f1-slice' AND item_id = 'item_tt_d1_t3_01_v1'`,
        [`${origStem} (TAMPERED)`]
      );
      await expect(
        activateRelease({
          releaseId: 'rel-f1-slice',
          namespace: 'ns-f1-slice',
          databaseUrl: f1Db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/GATE2_APPROVAL_HASH_MISMATCH|GATE2_RELEASE_MANIFEST_HASH_MISMATCH/);

      // Restore stem_markdown
      await f1Pool.query(
        `UPDATE items SET stem_markdown = $1 WHERE content_release_id = 'rel-f1-slice' AND item_id = 'item_tt_d1_t3_01_v1'`,
        [origStem]
      );

      // 2. Tamper item_keys.explanation_summary directly in Postgres -> MUST fail Gate 2!
      const origExp = (
        await f1Pool.query<{ explanation_summary: string }>(
          `SELECT explanation_summary FROM item_keys WHERE content_release_id = 'rel-f1-slice' AND item_id = 'item_tt_d1_t3_01_v1'`
        )
      ).rows[0].explanation_summary;
      await f1Pool.query(
        `UPDATE item_keys SET explanation_summary = 'Tampered key explanation' WHERE content_release_id = 'rel-f1-slice' AND item_id = 'item_tt_d1_t3_01_v1'`
      );
      await expect(
        activateRelease({
          releaseId: 'rel-f1-slice',
          namespace: 'ns-f1-slice',
          databaseUrl: f1Db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/GATE2_APPROVAL_HASH_MISMATCH/);
      await f1Pool.query(
        `UPDATE item_keys SET explanation_summary = $1 WHERE content_release_id = 'rel-f1-slice' AND item_id = 'item_tt_d1_t3_01_v1'`,
        [origExp]
      );

      // 3. Tamper content_releases.manifest_hash directly in Postgres -> MUST fail Gate 2!
      const origManifestHash = (
        await f1Pool.query<{ manifest_hash: string }>(
          `SELECT manifest_hash FROM content_releases WHERE id = 'rel-f1-slice'`
        )
      ).rows[0].manifest_hash;
      await f1Pool.query(
        `UPDATE content_releases SET manifest_hash = $1 WHERE id = 'rel-f1-slice'`,
        ['f'.repeat(64)]
      );
      await expect(
        activateRelease({
          releaseId: 'rel-f1-slice',
          namespace: 'ns-f1-slice',
          databaseUrl: f1Db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/GATE2_RELEASE_MANIFEST_HASH_MISMATCH/);
      await f1Pool.query(
        `UPDATE content_releases SET manifest_hash = $1 WHERE id = 'rel-f1-slice'`,
        [origManifestHash]
      );

      // 4. Delete item_keys row in fixture_slice mode -> MUST fail Gate 2 (never fabricate passing dummy key!)
      await f1Pool.query(
        `DELETE FROM item_keys WHERE content_release_id = 'rel-f1-slice' AND item_id = 'item_tt_d1_t3_01_v1'`
      );
      await expect(
        activateRelease({
          releaseId: 'rel-f1-slice',
          namespace: 'ns-f1-slice',
          databaseUrl: f1Db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/GATE2_MISSING_ITEM_KEY|item_keys/i);
    } finally {
      await f1Pool.end();
      await f1Db.drop();
    }
  });

  it('content-cli-qa-gates-F2, F3, F10, F14: enforces blind-solve SHA binding, adjudication scoping, replay qa_metadata upgrade, and Gate 1 per-topic invariants', async () => {
    // 1. F2: stale blind_solve_reviews[].content_sha256 fails Gate 2, and editing blind_solve_reviews causes ReleaseConflictError on replay
    const f2Dir = await cloneFullFixture(full);
    const f2Db = await createIsolatedTestDatabase('f2_f10_gates');
    try {
      await runMigrations({ connectionString: f2Db.connectionString });

      const appPath = path.join(f2Dir.dir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<Record<string, unknown>>;
        blind_solve_reviews?: Array<Record<string, unknown>>;
      };
      const targetItem = 'item_mk1_s1_01_v1';
      const targetApproval = ledger.approvals.find(
        (a) => a.target_type === 'item' && a.target_id === targetItem
      )!;
      const correctOpt = String(targetApproval.blind_solve_selected_option_id);
      delete targetApproval.blind_solve_status;
      delete targetApproval.blind_solve_selected_option_id;
      ledger.blind_solve_reviews = [
        {
          item_id: targetItem,
          content_sha256: '0'.repeat(64), // stale SHA!
          reviewer: 'blind-solver@introspect.test',
          solved_at: '2026-12-23T12:00:00Z',
          selected_option_id: correctOpt,
          blind_solve_status: 'agreed',
        },
      ];
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      const loadedStale = await loadContentRelease({ dir: f2Dir.dir, requireApprovals: false });
      const staleGate = await evaluateReleaseGates({
        loaded: loadedStale,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(staleGate.ok).toBe(false);
      expect(
        staleGate.blockers.some(
          (b) => b.code === 'GATE2_STALE_BLIND_SOLVE_REVIEW' && b.targetId === targetItem
        )
      ).toBe(true);

      // Fix content_sha256 to match -> passes!
      ledger.blind_solve_reviews[0].content_sha256 = loadedStale.itemHashes.get(targetItem)!;
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');
      await publishRelease({
        dir: f2Dir.dir,
        releaseId: 'rel-f2-blind',
        namespace: full.namespace,
        databaseUrl: f2Db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: full.pineconeAdapter,
      });

      // Editing blind_solve_reviews under same releaseId MUST throw ReleaseConflictError (not silent replay)!
      ledger.blind_solve_reviews[0].notes = 'Edited blind-solve audit note';
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');
      await expect(
        publishRelease({
          dir: f2Dir.dir,
          releaseId: 'rel-f2-blind',
          namespace: full.namespace,
          databaseUrl: f2Db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(ReleaseConflictError);

      // 2. F10: fixture_slice publish (0 fingerprints) -> full_course replay with 12 fingerprints upgrades qa_metadata binding so activateRelease PASSES!
      await publishRelease({
        dir: full.dir,
        releaseId: 'rel-f10-upgrade',
        namespace: full.namespace,
        databaseUrl: f2Db.connectionString,
        releaseProfile: 'fixture_slice',
        sampleFingerprints: [],
        pineconeAdapter: full.pineconeAdapter,
      });
      const upgraded = await publishRelease({
        dir: full.dir,
        releaseId: 'rel-f10-upgrade',
        namespace: full.namespace,
        databaseUrl: f2Db.connectionString,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(upgraded.idempotentReplay).toBe(true);

      const actUpgraded = await activateRelease({
        releaseId: 'rel-f10-upgrade',
        namespace: full.namespace,
        databaseUrl: f2Db.connectionString,
        releaseProfile: 'full_course',
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(actUpgraded.ok).toBe(true);

      // Re-publishing same releaseId with a DIFFERENT 12-fingerprint binding throws ReleaseConflictError!
      const altFps = full.sampleFingerprints.map((fp, idx) => ({
        ...fp,
        sample_id: `alt_eg_v1_2_${idx + 1}`,
      }));
      await expect(
        publishRelease({
          dir: full.dir,
          releaseId: 'rel-f10-upgrade',
          namespace: full.namespace,
          databaseUrl: f2Db.connectionString,
          releaseProfile: 'full_course',
          sampleFingerprints: altFps,
          pineconeAdapter: full.pineconeAdapter,
        })
      ).rejects.toThrow(ReleaseConflictError);
    } finally {
      await f2Dir.cleanup();
      await f2Db.drop();
    }

    // 3. F3: near_duplicate adjudication for (A, B) MUST NOT waive (A, C); section_17_scope requires matching rule_id
    const f3Dir = await cloneFullFixture(full);
    try {
      const s1Path = path.join(f3Dir.dir, 'mock-exams/mock-exam-1/scenarios/s1.yaml');
      const s1 = parseYaml(await fs.readFile(s1Path, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      // Make item 1, item 2, and item 3 near-duplicates of each other
      const baseStem = String(s1.items[0].stem_markdown);
      s1.items[1].stem_markdown = `${baseStem} variant one`;
      s1.items[2].stem_markdown = `${baseStem} variant two`;
      await fs.writeFile(s1Path, stringifyYaml(s1), 'utf8');

      const loadedPre = await loadContentRelease({ dir: f3Dir.dir, requireApprovals: false });
      const appPath = path.join(f3Dir.dir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<Record<string, unknown>>;
      };
      for (const app of ledger.approvals) {
        if (app.target_type === 'item') {
          const fresh = loadedPre.itemHashes.get(String(app.target_id));
          if (fresh) app.content_sha256 = fresh;
        }
      }
      // Adjudicate ONLY (item 1, item 2) via related_target_id — MUST NOT waive (item 1, item 3) or (item 2, item 3)!
      const appItem1 = ledger.approvals.find(
        (a) => a.target_type === 'item' && a.target_id === 'item_mk1_s1_01_v1'
      )!;
      (appItem1.adjudications as Array<Record<string, unknown>>).push({
        category: 'near_duplicate',
        reviewer: 'lead@introspect.test',
        adjudicated_at: '2026-12-23T12:15:00Z',
        resolution: 'kept_distinct',
        rationale: 'Distinct nuance from item 2.',
        related_target_id: 'item_mk1_s1_02_v1',
      });
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      const loadedF3 = await loadContentRelease({ dir: f3Dir.dir, requireApprovals: false });
      const f3Report = await evaluateReleaseGates({
        loaded: loadedF3,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(f3Report.ok).toBe(false);
      expect(
        f3Report.blockers.some((b) => b.code === 'GATE2_MISSING_NEAR_DUPLICATE_ADJUDICATION')
      ).toBe(true);
    } finally {
      await f3Dir.cleanup();
    }

    // 4. F14: Gate 1 catches Topic with 0 Lessons, 0 end_of_topic Topic Tests, and unexpected mid_topic Topic Test
    const loadedBase = await loadContentRelease({ dir: full.dir, requireApprovals: false });
    const mutatedF14 = structuredClone(loadedBase);
    // Move both lessons of topic-5-3 onto topic-5-2 (total lessons still 38, but topic-5-3 has 0 lessons!)
    for (const lb of mutatedF14.lessons) {
      if (lb.lesson.topic_id === 'topic-5-3') {
        lb.lesson.topic_id = 'topic-5-2';
      }
    }
    // Change tt-5-3-end to mid_topic on topic-5-2 (total topicTests still 22, but topic-5-3 lacks end_of_topic AND topic-5-2 has unexpected mid_topic!)
    const tt53 = mutatedF14.topicTests.find((t) => t.topic_id === 'topic-5-3')!;
    tt53.topic_id = 'topic-5-2';
    tt53.form_role = 'mid_topic';

    const f14Report = await evaluateReleaseGates({
      loaded: mutatedF14,
      namespace: full.namespace,
      releaseProfile: 'full_course',
      sampleFingerprints: full.sampleFingerprints,
      pineconeAdapter: full.pineconeAdapter,
    });
    const f14Codes = new Set(f14Report.blockers.map((b) => b.code));
    expect(f14Codes.has('GATE1_TOPIC_MISSING_LESSON')).toBe(true);
    expect(f14Codes.has('GATE1_TOPIC_MISSING_END_TEST')).toBe(true);
    expect(f14Codes.has('GATE1_UNEXPECTED_MID_TOPIC_TEST')).toBe(true);
  }, 90_000);

  it('content-cli-qa-gates-F8: supports --safe-aggregate-only=true, auto-enables safe-aggregate with --private-dir on publish/activate, writes --out-json/--out-md on ReleaseGateError, and honors --markdown', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-f8-cli-'));
    const outJson = path.join(tmpDir, 'gate-fail.json');
    const outMd = path.join(tmpDir, 'gate-fail.md');
    try {
      // 1. Subprocess with --safe-aggregate-only=true on failing publish -> prints safe-aggregate JSON (NOT raw stderr!)
      const subEnv: NodeJS.ProcessEnv = {
        ...process.env,
        PINECONE_API_KEY: '',
        PINECONE_INDEX_HOST: '',
        DATABASE_URL: '',
        DATABASE_URL_UNPOOLED: '',
      };
      delete subEnv.VITEST;
      delete subEnv.VITEST_POOL_ID;
      delete subEnv.VITEST_WORKER_ID;
      let exitCode: number | undefined;
      let stdout = '';
      let stderr = '';
      try {
        await execFileAsync(
          'pnpm',
          [
            'exec',
            'tsx',
            'scripts/content-cli.ts',
            'publish',
            '--public-dir',
            MILESTONE_1_DIR,
            '--release-id',
            'rel-f8-eq',
            '--namespace',
            'ns-f8-eq',
            '--safe-aggregate-only=true',
            '--out-json',
            outJson,
            '--out-md',
            outMd,
          ],
          { cwd: process.cwd(), env: subEnv }
        );
      } catch (err) {
        const e = err as { code?: number; stdout?: string; stderr?: string };
        exitCode = e.code;
        stdout = e.stdout ?? '';
        stderr = e.stderr ?? '';
      }
      expect(exitCode).toBe(1);
      expect(stderr).not.toContain('Release gates failed');
      const parsedOut = JSON.parse(stdout.trim());
      expect(parsedOut.mode).toBe('safe_aggregate_only');
      expect(parsedOut.ok).toBe(false);
      expect(parsedOut.gates).toBeDefined();
      expect(JSON.parse(await fs.readFile(outJson, 'utf8')).mode).toBe('safe_aggregate_only');
      expect(await fs.readFile(outMd, 'utf8')).toContain('Safe Aggregate');

      // 2. runContentCliDetailed on publish with --markdown & --private-dir catches ReleaseGateError and returns safe-aggregate Markdown
      const resMd = await runContentCliDetailed(
        [
          'publish',
          '--public-dir',
          MILESTONE_1_DIR,
          '--private-dir',
          MILESTONE_1_DIR,
          '--release-id',
          'rel-f8-md',
          '--namespace',
          'ns-f8-md',
          '--release-profile',
          'full_course',
          '--markdown',
        ],
        { pineconeAdapter: full.pineconeAdapter }
      );
      expect(resMd.exitCode).toBe(1);
      expect(resMd.format).toBe('markdown');
      expect(resMd.output).toContain('# ');
      expect(resMd.output).toContain('FAIL');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('content-publish-perf-F2: Gate 3 non-adapter path disables RU tracking (0 pooled DB queries, 0 pinecone_ru_usage rows, passes even at >= 95% RU cap)', async () => {
    const ruDb = await createIsolatedTestDatabase('f2_gate3_no_ru');
    const ruPool = new Pool({ connectionString: ruDb.connectionString });
    const prevDatabaseUrl = process.env.DATABASE_URL;
    const prevPineconeKey = process.env.PINECONE_API_KEY;
    const prevPineconeHost = process.env.PINECONE_INDEX_HOST;
    try {
      delete process.env.PINECONE_API_KEY;
      delete process.env.PINECONE_INDEX_HOST;
      await runMigrations({ connectionString: ruDb.connectionString });
      await ruPool.query(
        `INSERT INTO pinecone_ru_usage (operation, discretionary, ru_units, learner_id)
         VALUES ('search_docs', true, 19500000, NULL)`
      );
      await closeDbPools();
      process.env.DATABASE_URL = ruDb.connectionString;

      const transport: PineconeSearchTransport = {
        async search(req) {
          const semantic = req.scoreBy.find((s) => s.alias === 'semantic');
          const query = String(semantic?.query ?? '');
          const res = await full.pineconeAdapter.searchDocs({
            query,
            namespace: full.namespace,
            topK: req.topK,
          });
          return {
            namespace: full.namespace,
            matches: res.chunks.map((c) => ({
              _id: c.id,
              _score: c.score ?? 0.9,
              chunk_text: c.chunkText,
              heading_path: c.headingPath,
              section_key: c.sectionKey,
              doc_slug: c.docSlug,
              source_portal: c.sourcePortal,
              exam_domains: c.examDomains,
              task_statements: c.taskStatements,
              product_area: c.productArea,
              scope_status: c.scopeStatus,
              symbols: c.symbols,
              citation_url: c.citationUrl,
              doc_title: c.docTitle,
              doc_version: c.docVersion,
              chunk_index: c.chunkIndex,
              chunk_count: c.chunkCount,
              ...(c.pdfPage !== undefined ? { pdf_page: c.pdfPage } : {}),
            })),
          };
        },
        async fetch(req) {
          const filter = (req.filter ?? {}) as {
            section_key?: { $in?: string[] };
            doc_slug?: { $in?: string[] };
          };
          const refs: SourceRef[] = [
            ...(filter.section_key?.$in ?? []).map((sectionKey) => ({
              type: 'section' as const,
              sectionKey,
            })),
            ...(filter.doc_slug?.$in ?? []).map((docSlug) => ({
              type: 'page' as const,
              docSlug,
            })),
          ];
          const res = await full.pineconeAdapter.fetchCoreLessonSources(refs, {
            namespace: full.namespace,
            maxChunks: Number.POSITIVE_INFINITY,
          });
          const documents: Record<string, Record<string, unknown>> = {};
          for (const c of res.chunks) {
            documents[c.id] = {
              chunk_text: c.chunkText,
              heading_path: c.headingPath,
              section_key: c.sectionKey,
              doc_slug: c.docSlug,
              source_portal: c.sourcePortal,
              exam_domains: c.examDomains,
              task_statements: c.taskStatements,
              product_area: c.productArea,
              scope_status: c.scopeStatus,
              symbols: c.symbols,
              citation_url: c.citationUrl,
              doc_title: c.docTitle,
              doc_version: c.docVersion,
              chunk_index: c.chunkIndex,
              chunk_count: c.chunkCount,
              ...(c.pdfPage !== undefined ? { pdf_page: c.pdfPage } : {}),
            };
          }
          return { namespace: full.namespace, documents };
        },
      };

      const loaded = await loadContentRelease({ dir: full.dir });
      const report = await evaluateReleaseGates({
        loaded,
        namespace: full.namespace,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeSearchTransport: transport,
      });
      expect(report.ok, JSON.stringify(report.blockers)).toBe(true);
      expect(globalThis.__introspectRuntimePool).toBeUndefined();
      const countRes = await ruPool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM pinecone_ru_usage`
      );
      expect(Number(countRes.rows[0].count)).toBe(1);
    } finally {
      await closeDbPools();
      if (prevDatabaseUrl !== undefined) process.env.DATABASE_URL = prevDatabaseUrl;
      else delete process.env.DATABASE_URL;
      if (prevPineconeKey !== undefined) process.env.PINECONE_API_KEY = prevPineconeKey;
      else delete process.env.PINECONE_API_KEY;
      if (prevPineconeHost !== undefined) process.env.PINECONE_INDEX_HOST = prevPineconeHost;
      else delete process.env.PINECONE_INDEX_HOST;
      await ruPool.end();
      await ruDb.drop();
    }
  });

  it('going back to a full course published before the guessing, teaching-step, config-rule and facts checks is never blocked by them', async () => {
    const oldDb = await createIsolatedTestDatabase('pre_content_checks');
    const oldPool = new Pool({ connectionString: oldDb.connectionString });
    const old = await cloneFullFixture(full);
    const modes = [GUESSING_CHECK_MODE, TEACHING_STEP_CHECK_MODE] as Array<Record<string, QaGateMode>>;
    const configured = modes.map((mode) => ({ ...mode }));
    const release = {
      databaseUrl: oldDb.connectionString,
      releaseProfile: 'full_course' as const,
      namespace: full.namespace,
      pineconeAdapter: full.pineconeAdapter,
    };
    const publishOld = (releaseId: string) =>
      publishRelease({ ...release, dir: old.dir, releaseId });
    const newCheckCodes = (findings: ReadonlyArray<{ code: string }>) => [
      ...new Set(
        findings
          .map((f) => f.code)
          .filter(
            (c) =>
              c === 'MISSING_TEACHING_STEPS' ||
              c === 'CONFIG_VALIDATION_RULES_MISSING' ||
              c === 'LESSON_FACTS_NOT_THREE' ||
              c.startsWith('GUESSING_CHECK_')
          )
      ),
    ];
    const allNewChecks = [
      'MISSING_TEACHING_STEPS',
      'CONFIG_VALIDATION_RULES_MISSING',
      'LESSON_FACTS_NOT_THREE',
      'GUESSING_CHECK_TOPIC_TEST_EXCEEDED',
    ];
    try {
      await runMigrations({ connectionString: oldDb.connectionString });

      // One Topic Test as it was before #104 and #110: no teaching steps, longest option right
      const ttPath = path.join(old.dir, 'topic-tests/tt-1-1-end.yaml');
      const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
        items: Array<{
          teaching_steps?: unknown;
          options: Array<{ option_id: string; text_markdown: string }>;
          answer_key: { correct_option_id: string };
        }>;
      };
      for (const item of tt.items) {
        delete item.teaching_steps;
        for (const option of item.options) {
          if (option.option_id === item.answer_key.correct_option_id) {
            option.text_markdown += ' and then some more words';
          }
        }
      }
      await fs.writeFile(ttPath, stringifyYaml(tt), 'utf8');
      // Config exercises as they were before #107: no rules
      const assetsDir = path.join(old.dir, 'assets');
      for (const name of await fs.readdir(assetsDir)) {
        const assetPath = path.join(assetsDir, name);
        const asset = parseYaml(await fs.readFile(assetPath, 'utf8')) as Record<string, unknown>;
        if (asset.widget_kind !== 'config_inspector') continue;
        await fs.writeFile(assetPath, stringifyYaml({ ...asset, validation_rules: [] }), 'utf8');
      }
      // Lessons as they were before #156: no checked facts
      const lessonsDir = path.join(old.dir, 'lessons');
      for (const name of await fs.readdir(lessonsDir)) {
        const lessonPath = path.join(lessonsDir, name);
        const { checked_facts: _facts, ...lesson } = parseYaml(
          await fs.readFile(lessonPath, 'utf8')
        ) as Record<string, unknown>;
        await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');
      }
      const { itemHashes, lessons } = await loadContentRelease({
        dir: old.dir,
        requireApprovals: false,
      });
      const lessonHashes = new Map(
        lessons.map(({ lesson, assets }) => [
          lesson.lesson_id,
          computeLessonBundleSha256(
            lesson as unknown as Record<string, unknown>,
            assets.map((a) => a.asset)
          ),
        ])
      );
      const ledgerPath = path.join(old.dir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(ledgerPath, 'utf8')) as {
        approvals: Array<Record<string, unknown>>;
      };
      for (const approval of ledger.approvals) {
        if (approval.target_type === 'item') {
          approval.content_sha256 = itemHashes.get(String(approval.target_id));
        } else if (approval.target_type === 'lesson') {
          approval.content_sha256 = lessonHashes.get(String(approval.target_id));
        }
      }
      await fs.writeFile(ledgerPath, stringifyYaml(ledger), 'utf8');

      // Published today, all four checks block it
      const refused = await publishOld('rel-refused').catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(ReleaseGateError);
      expect(newCheckCodes((refused as ReleaseGateError).report.blockers)).toEqual(
        expect.arrayContaining(allNewChecks)
      );

      // Rebuild the old state: published while the checks could not block, without the stamp
      for (const mode of modes) for (const key of Object.keys(mode)) mode[key] = 'warning';
      vi.mocked(runConfigRulesQaCheck).mockReturnValue([]);
      vi.mocked(runLessonFactsCheck).mockReturnValue([]);
      await publishOld('rel-old');
      vi.mocked(runConfigRulesQaCheck).mockReset();
      vi.mocked(runLessonFactsCheck).mockReset();
      modes.forEach((mode, i) => Object.assign(mode, configured[i]));

      // While stamped as published under the checks, activation applies them
      const stamped = await activateRelease({ ...release, releaseId: 'rel-old' }).catch(
        (e: unknown) => e
      );
      expect(stamped).toBeInstanceOf(ReleaseGateError);

      await oldPool.query(
        `UPDATE content_releases SET manifest_json = manifest_json #- '{qa_metadata,content_checks_v1}'
          WHERE id = 'rel-old'`
      );
      const activated = await activateRelease({ ...release, releaseId: 'rel-old' });
      expect(activated.ok).toBe(true);
      expect(newCheckCodes(activated.gateReport!.blockers)).toEqual([]);
      expect(newCheckCodes(activated.gateReport!.warnings)).toEqual(
        expect.arrayContaining(allNewChecks)
      );

      // Move to a finished course, then roll back and also re-activate the old one
      await publishRelease({ ...release, dir: full.dir, releaseId: 'rel-new' });
      await activateRelease({ ...release, releaseId: 'rel-new' });
      const back = await rollbackRelease({
        databaseUrl: oldDb.connectionString,
        toReleaseId: 'rel-old',
        namespace: full.namespace,
      });
      expect(back.active.contentReleaseId).toBe('rel-old');
      await activateRelease({ ...release, releaseId: 'rel-new' });
      expect((await activateRelease({ ...release, releaseId: 'rel-old' })).ok).toBe(true);

      // A broken teaching-step link still blocks, even in an old release
      await oldPool.query(
        `UPDATE items SET teaching_steps_json = '[{"lesson_id":"nope","beat_id":"nope"}]'::jsonb
          WHERE content_release_id = 'rel-old' AND item_id = (
            SELECT min(item_id) FROM items WHERE content_release_id = 'rel-old')`
      );
      const broken = await activateRelease({ ...release, releaseId: 'rel-old' }).catch(
        (e: unknown) => e
      );
      expect(broken).toBeInstanceOf(ReleaseGateError);
      expect((broken as ReleaseGateError).report.blockers.map((b) => b.code)).toContain(
        'TEACHING_STEP_UNKNOWN_LESSON'
      );
    } finally {
      vi.mocked(runConfigRulesQaCheck).mockReset();
      vi.mocked(runLessonFactsCheck).mockReset();
      modes.forEach((mode, i) => Object.assign(mode, configured[i]));
      await old.cleanup();
      await oldPool.end();
      await oldDb.drop();
    }
  });

  it('pre-0016 release compatibility: activates legacy releases (hash_fidelity_json=NULL, slot_id: null, omitted distractor_flaw_type, Z confirmed_at) while catching real stem/option/key tampering and safely upgrading non-object qa_metadata', async () => {
    const legacyDb = await createIsolatedTestDatabase('pre_0016_compat');
    const legacyPool = new Pool({ connectionString: legacyDb.connectionString });
    const legacyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pre0016-'));
    try {
      await runMigrations({ connectionString: legacyDb.connectionString });
      await fs.cp(MILESTONE_1_DIR, legacyDir, { recursive: true });

      // Customize fixture so it exercises ALL narrow pre-0016 representation cases:
      // - Mock Exam items with explicit `slot_id: null` (already in s1.yaml!)
      // - Correct option omitting `distractor_flaw_type` (instead of explicit `null`)
      // - Superseded item with `confirmed_at` ending in `Z` (not `.000Z`)
      const ttPath = path.join(legacyDir, 'topic-tests/tt-1-3-end.yaml');
      const ttDoc = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
        items: Array<{
          item_id: string;
          supersedes?: Record<string, unknown>;
          options: Array<{ option_id: string; distractor_flaw_type?: string | null }>;
          answer_key: { correct_option_id: string };
        }>;
      };
      const firstTtItem = ttDoc.items[0];
      const correctOpt = firstTtItem.options.find(
        (o) => o.option_id === firstTtItem.answer_key.correct_option_id
      )!;
      delete correctOpt.distractor_flaw_type;
      firstTtItem.supersedes = {
        item_id: 'item_tt_d1_t3_01_v0',
        reason: 'equivalent_refresh',
        confirmed_by: 'reviewer@introspect.test',
        confirmed_at: '2026-12-23T12:00:00Z',
      };
      await fs.writeFile(ttPath, stringifyYaml(ttDoc), 'utf8');

      // Recompute approval hash + add equivalent_refresh adjudication for the modified item
      const loadedPre = await loadContentRelease({ dir: legacyDir, requireApprovals: false });
      const appPath = path.join(legacyDir, 'approvals.yaml');
      const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as {
        schema_version: 1;
        approvals: Array<Record<string, unknown>>;
      };
      const ttApp = ledger.approvals.find(
        (a) => a.target_type === 'item' && a.target_id === firstTtItem.item_id
      )!;
      ttApp.content_sha256 = loadedPre.itemHashes.get(firstTtItem.item_id)!;
      ttApp.adjudications = [
        ...((ttApp.adjudications as Array<Record<string, unknown>>) ?? []),
        {
          category: 'equivalent_refresh',
          reviewer: 'reviewer@introspect.test',
          adjudicated_at: '2026-12-23T12:00:00Z',
          resolution: 'confirmed',
          rationale: 'Equivalent wording refresh preserving task statement psychometric target.',
        },
      ];
      await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

      await publishRelease({
        dir: legacyDir,
        releaseId: 'rel-pre-0016',
        namespace: 'ns-pre-0016',
        databaseUrl: legacyDb.connectionString,
        releaseProfile: 'fixture_slice',
      });

      // Simulate a pre-0016 persisted DB release after applying additive migration 0016:
      // - hash_fidelity_json = NULL, supersedes_notes = NULL
      // - legacy qa_metadata without canonical_manifest_check_v1 or approval_approved_at_raw
      await legacyPool.query(
        `UPDATE items
            SET hash_fidelity_json = NULL,
                supersedes_notes = NULL
          WHERE content_release_id = 'rel-pre-0016'`
      );
      await legacyPool.query(
        `UPDATE content_releases
            SET manifest_json = jsonb_set(
                  manifest_json,
                  '{qa_metadata}',
                  (manifest_json->'qa_metadata') - 'canonical_manifest_check_v1' - 'approval_approved_at_raw' - 'content_checks_v1',
                  true
                )
          WHERE id = 'rel-pre-0016'`
      );

      // 1. Clean pre-0016 persisted release MUST activate and pass Gate 2!
      const actOk = await activateRelease({
        releaseId: 'rel-pre-0016',
        namespace: 'ns-pre-0016',
        databaseUrl: legacyDb.connectionString,
        releaseProfile: 'fixture_slice',
      });
      expect(actOk.ok).toBe(true);

      // 2. Real stem tampering on a pre-0016 Mock Exam item (slot_id: null) MUST fail Gate 2!
      const mockItemId = 'item_mk1_s1_01_v1';
      const origStem = (
        await legacyPool.query<{ stem_markdown: string }>(
          `SELECT stem_markdown FROM items WHERE content_release_id = 'rel-pre-0016' AND item_id = $1`,
          [mockItemId]
        )
      ).rows[0].stem_markdown;
      await legacyPool.query(
        `UPDATE items SET stem_markdown = $1 WHERE content_release_id = 'rel-pre-0016' AND item_id = $2`,
        [`${origStem} (PRE-0016 TAMPERED STEM)`, mockItemId]
      );
      await expect(
        activateRelease({
          releaseId: 'rel-pre-0016',
          namespace: 'ns-pre-0016',
          databaseUrl: legacyDb.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/GATE2_APPROVAL_HASH_MISMATCH/);
      await legacyPool.query(
        `UPDATE items SET stem_markdown = $1 WHERE content_release_id = 'rel-pre-0016' AND item_id = $2`,
        [origStem, mockItemId]
      );

      // 3. Real option tampering on a pre-0016 item MUST fail Gate 2!
      const origOpt = (
        await legacyPool.query<{ option_id: string; text_markdown: string }>(
          `SELECT option_id, text_markdown
             FROM item_options
            WHERE content_release_id = 'rel-pre-0016' AND item_id = $1
            ORDER BY display_order ASC
            LIMIT 1`,
          [firstTtItem.item_id]
        )
      ).rows[0];
      await legacyPool.query(
        `UPDATE item_options
            SET text_markdown = $1
          WHERE content_release_id = 'rel-pre-0016' AND item_id = $2 AND option_id = $3`,
        [`${origOpt.text_markdown} (TAMPERED OPTION)`, firstTtItem.item_id, origOpt.option_id]
      );
      await expect(
        activateRelease({
          releaseId: 'rel-pre-0016',
          namespace: 'ns-pre-0016',
          databaseUrl: legacyDb.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/GATE2_APPROVAL_HASH_MISMATCH/);
      await legacyPool.query(
        `UPDATE item_options
            SET text_markdown = $1
          WHERE content_release_id = 'rel-pre-0016' AND item_id = $2 AND option_id = $3`,
        [origOpt.text_markdown, firstTtItem.item_id, origOpt.option_id]
      );

      // 4. Guard against JSON null manifest_json->'qa_metadata' during idempotent full_course replay!
      await publishRelease({
        dir: full.dir,
        releaseId: 'rel-null-qameta',
        namespace: full.namespace,
        databaseUrl: legacyDb.connectionString,
        releaseProfile: 'fixture_slice',
        sampleFingerprints: [],
        pineconeAdapter: full.pineconeAdapter,
      });
      await legacyPool.query(
        `UPDATE content_releases
            SET manifest_json = jsonb_set(manifest_json, '{qa_metadata}', 'null'::jsonb, true)
          WHERE id = 'rel-null-qameta'`
      );
      const replayRes = await publishRelease({
        dir: full.dir,
        releaseId: 'rel-null-qameta',
        namespace: full.namespace,
        databaseUrl: legacyDb.connectionString,
        releaseProfile: 'full_course',
        sampleFingerprints: full.sampleFingerprints,
        pineconeAdapter: full.pineconeAdapter,
      });
      expect(replayRes.idempotentReplay).toBe(true);
      const qaMetaTypeRes = await legacyPool.query<{ t: string; has_binding: boolean }>(
        `SELECT jsonb_typeof(manifest_json->'qa_metadata') AS t,
                (manifest_json->'qa_metadata'->>'sample_fingerprints_binding_sha256') IS NOT NULL AS has_binding
           FROM content_releases
          WHERE id = 'rel-null-qameta'`
      );
      expect(qaMetaTypeRes.rows[0]).toEqual({ t: 'object', has_binding: true });
    } finally {
      await fs.rm(legacyDir, { recursive: true, force: true });
      await legacyPool.end();
      await legacyDb.drop();
    }
  });
});
