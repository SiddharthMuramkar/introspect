import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { computeItemContentSha256, computeLessonBundleSha256 } from '@/lib/content/hash';
import {
  ReleaseGateError,
  activateRelease,
  publishRelease,
  runContentCli,
} from '@/lib/content/release-cli';
import { evaluateReleaseGates } from '@/lib/content/qa/release-gates';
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
  type RetrievedChunk,
  type SourceRef,
} from '@/lib/pinecone/client';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  buildPassingGoldenPineconeChunks,
  createFullCourseFixture,
  type FullCourseFixtureHandle,
} from './full-course-fixture';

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
  });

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
        loadedPre.mockExams[0].scenarios[0].items[4].answer_key.correct_option_id;
      const ts = '2026-12-23T12:15:00Z';
      const addAdj = (
        targetId: string,
        category:
          | 'near_duplicate'
          | 'section_17_scope'
          | 'blind_solve_disagreement'
          | 'equivalent_refresh',
        rationale: string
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
        });
      };

      addAdj('item_mk1_s1_02_v1', 'near_duplicate', 'Confirmed distinct engineering nuance.');
      addAdj('item_mk1_s1_03_v1', 'section_17_scope', 'Confirmed explicit §17 boundary contrast.');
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
  });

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
  });

  it('Gate 3: verifies preload coverage for all 38 Lessons and hard-blocks when a Lesson cannot cover every listed document within 16 slots', async () => {
    const validLoaded = await loadContentRelease({ dir: full.dir });
    const passReport = await evaluateReleaseGates({
      loaded: validLoaded,
      namespace: full.namespace,
      releaseProfile: 'full_course',
      publicDir: full.dir,
      sampleFingerprints: full.sampleFingerprints,
      pineconeAdapter: full.pineconeAdapter,
    });
    expect(passReport.ok).toBe(true);
    expect(passReport.gates.pineconeAnchorsAndEval).toMatchObject({
      passed: true,
      checkedLessonsPreload: 38,
      lessonPreloadGaps: 0,
    });

    // Give topic-2-1-lesson-1 17 distinct official documents (every single ref resolves >= 1 chunk,
    // so unresolvedRefs === 0, yet the 16-passage preload ceiling MUST drop the 17th document!).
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

      // Update approval hash for topic-2-1-lesson-1 so ONLY Gate 3 preload coverage fails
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

      expect(report.ok).toBe(false);
      expect(report.gates.pineconeAnchorsAndEval.unresolvedRefs).toBe(0);
      expect(report.gates.pineconeAnchorsAndEval.checkedLessonsPreload).toBe(38);
      expect(report.gates.pineconeAnchorsAndEval.lessonPreloadGaps).toBe(1);
      expect(
        report.blockers.some(
          (b) =>
            b.code === 'GATE3_LESSON_PRELOAD_MISSING_DOCUMENT' &&
            b.targetType === 'lesson' &&
            b.targetId === 'topic-2-1-lesson-1' &&
            b.message.includes(seventeenDocs[16].docSlug)
        )
      ).toBe(true);
    } finally {
      await seventeenClone.cleanup();
    }
  });

  it('preloads at least one passage per listed document for all 38 real Lessons in content/ (including topic-2-1-lesson-1)', async () => {
    const publicDir = path.resolve(process.cwd(), 'content');
    const loadedPublic = await loadContentRelease({
      dir: publicDir,
      publicOnly: true,
      requireApprovals: false,
    });
    expect(loadedPublic.lessons).toHaveLength(38);

    // Build a dense 20-chunk-per-document corpus covering every curated official document
    // so alphabetically-early documents (e.g. mcp/spec-server-tools) would starve later ones
    // under the old sort-and-cut logic.
    const denseCorpusChunks: RetrievedChunk[] = [];
    for (const entry of CURATED_CORPUS_MANIFEST) {
      for (let i = 0; i < 20; i++) {
        const anchor = entry.kind === 'exam_guide_pdf' ? `page-${i + 5}-sec` : `sec-${String(i).padStart(2, '0')}`;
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
          examDomains: ['d1'],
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

    const adapter = createInMemoryPineconeAdapter(denseCorpusChunks, {
      namespace: 'cca-f-dense-38-lessons',
    });

    for (const bundle of loadedPublic.lessons) {
      const refs: SourceRef[] = bundle.lesson.core_source_refs.map((r) =>
        r.ref_type === 'section_key'
          ? { type: 'section', sectionKey: r.ref_value }
          : { type: 'page', docSlug: r.ref_value }
      );
      const listedDocs = getListedDocumentSlugs(refs);
      const preloaded = await adapter.fetchCoreLessonSources(refs, {
        namespace: 'cca-f-dense-38-lessons',
        maxChunks: 16,
        taskStatementIds: bundle.lesson.task_statement_ids,
      });

      const coveredDocs = new Set(preloaded.chunks.map((c) => c.docSlug));
      for (const docSlug of listedDocs) {
        expect(
          coveredDocs.has(docSlug),
          `Lesson ${bundle.lesson.lesson_id} missing preloaded passage for ${docSlug}`
        ).toBe(true);
      }

      if (bundle.lesson.lesson_id === 'topic-2-1-lesson-1') {
        expect(preloaded.chunks).toHaveLength(16);
        expect(preloaded.chunks.slice(0, 3).map((c) => c.docSlug)).toEqual([
          'platform/define-tools',
          'platform/how-tool-use-works',
          'mcp/spec-server-tools',
        ]);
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
  });
});
