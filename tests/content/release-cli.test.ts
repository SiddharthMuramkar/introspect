import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import {
  activateRelease,
  getReleaseStatus,
  publishRelease,
  rollbackRelease,
  runContentCli,
  runContentCliDetailed,
  type ReleaseStatusResult,
} from '@/lib/content/release-cli';
import { computeItemContentSha256, computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const execFileAsync = promisify(execFile);
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

const ALL_CONTENT_TABLES = [
  'content_releases',
  'release_pairs',
  'active_release',
  'release_activation_history',
  'courses',
  'exam_domains',
  'task_statements',
  'topics',
  'topic_task_statements',
  'lessons',
  'lesson_assets',
  'source_refs',
  'assessment_forms',
  'scenarios',
  'items',
  'form_items',
  'item_options',
  'item_keys',
  'content_approvals',
] as const;

async function snapshotTableCounts(pool: Pool): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of ALL_CONTENT_TABLES) {
    const res = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table}`);
    counts[table] = Number(res.rows[0].count);
  }
  return counts;
}

async function createModifiedFixtureCopy(
  versionLabel: string,
  lessonTitleSuffix: string
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t26-v2-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  // Update version_label in release-manifest.yaml
  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const rawManifest = await fs.readFile(manifestPath, 'utf8');
  await fs.writeFile(
    manifestPath,
    rawManifest.replace('milestone-1-fixture-v1', versionLabel),
    'utf8'
  );

  // Update lesson title slightly so Lesson bundle hash & manifest_hash differ
  const lessonPath = path.join(dir, 'lessons/topic-1-3-lesson-3.yaml');
  const rawLesson = await fs.readFile(lessonPath, 'utf8');
  await fs.writeFile(
    lessonPath,
    rawLesson.replace('Hooks & Escalation"', `Hooks & Escalation ${lessonTitleSuffix}"`),
    'utf8'
  );

  // Recompute approvals.yaml so the modified copy is valid & approved
  const loadedUnchecked = await loadContentRelease({ dir, requireApprovals: false });
  const lessonBundle = loadedUnchecked.lessons[0];
  const newLessonHash = computeLessonBundleSha256(
    lessonBundle.lesson as Record<string, unknown>,
    lessonBundle.assets.map((a) => a.asset)
  );
  const approvalsPath = path.join(dir, 'approvals.yaml');
  let rawApprovals = await fs.readFile(approvalsPath, 'utf8');
  const oldLessonApproval = loadedUnchecked.approvals.find(
    (a) => a.target_type === 'lesson' && a.target_id === 'topic-1-3-lesson-3'
  );
  if (oldLessonApproval) {
    rawApprovals = rawApprovals.replace(oldLessonApproval.content_sha256, newLessonHash);
  }
  // Also ensure every item hash matches
  for (const [itemId, itemHash] of loadedUnchecked.itemHashes) {
    const existing = loadedUnchecked.approvals.find(
      (a) => a.target_type === 'item' && a.target_id === itemId
    );
    if (existing && existing.content_sha256 !== itemHash) {
      rawApprovals = rawApprovals.replace(existing.content_sha256, itemHash);
    }
  }
  // Verify helper is used cleanly
  expect(computeItemContentSha256(loadedUnchecked.topicTests[0].items[0])).toBe(
    loadedUnchecked.itemHashes.get(loadedUnchecked.topicTests[0].items[0].item_id)
  );
  await fs.writeFile(approvalsPath, rawApprovals, 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

describe('Additive 0003_content_releases schema & idempotent Release CLI (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t26_cli');
    const migResult = await runMigrations({ connectionString: db.connectionString });
    expect(migResult.applied).toContain('0003_content_releases.sql');
    pool = new Pool({ connectionString: db.connectionString });
  });

  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  it('refuses to run when only pooled DATABASE_URL is configured (requires direct unpooled URL)', async () => {
    const saved = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
      TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
    };
    try {
      process.env.DATABASE_URL = db.connectionString;
      delete process.env.DATABASE_URL_UNPOOLED;
      delete process.env.TEST_DATABASE_URL;

      await expect(
        getReleaseStatus()
      ).rejects.toThrow(/DATABASE_URL_UNPOOLED/);
    } finally {
      if (saved.DATABASE_URL !== undefined) process.env.DATABASE_URL = saved.DATABASE_URL;
      else delete process.env.DATABASE_URL;
      if (saved.DATABASE_URL_UNPOOLED !== undefined)
        process.env.DATABASE_URL_UNPOOLED = saved.DATABASE_URL_UNPOOLED;
      else delete process.env.DATABASE_URL_UNPOOLED;
      if (saved.TEST_DATABASE_URL !== undefined)
        process.env.TEST_DATABASE_URL = saved.TEST_DATABASE_URL;
      else delete process.env.TEST_DATABASE_URL;
    }
  });

  it('publishes Milestone 1 idempotently with zero duplicates on replay and fails loudly on manifest_hash conflict', async () => {
    const first = await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-m1-v1',
      namespace: 'cca-f-knowledge-staging-m1',
      actor: 'release-bot@introspect.test',
      databaseUrl: db.connectionString,
    });

    expect(first.ok).toBe(true);
    expect(first.idempotentReplay).toBe(false);
    expect(first.releaseId).toBe('rel-m1-v1');
    expect(first.pineconeNamespace).toBe('cca-f-knowledge-staging-m1');
    expect(first.manifestHash).toMatch(/^[a-f0-9]{64}$/);

    const countsAfterFirst = await snapshotTableCounts(pool);
    expect(countsAfterFirst.content_releases).toBe(1);
    expect(countsAfterFirst.release_pairs).toBe(1);
    expect(countsAfterFirst.active_release).toBe(0);
    expect(countsAfterFirst.courses).toBe(1);
    expect(countsAfterFirst.exam_domains).toBe(1);
    expect(countsAfterFirst.task_statements).toBe(2);
    expect(countsAfterFirst.topics).toBe(1);
    expect(countsAfterFirst.lessons).toBe(1);
    expect(countsAfterFirst.lesson_assets).toBe(5);
    expect(countsAfterFirst.assessment_forms).toBe(2);
    expect(countsAfterFirst.scenarios).toBe(1);
    expect(countsAfterFirst.items).toBe(10); // 6 topic test + 4 mock exam items
    expect(countsAfterFirst.item_options).toBe(40);
    expect(countsAfterFirst.item_keys).toBe(10);
    expect(countsAfterFirst.content_approvals).toBe(11); // 1 lesson + 10 items

    // Second publish of the exact same (release_id, manifest_hash): 100% idempotent no-op!
    const replay = await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-m1-v1',
      namespace: 'cca-f-knowledge-staging-m1',
      actor: 'release-bot@introspect.test',
      databaseUrl: db.connectionString,
    });

    expect(replay.ok).toBe(true);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.manifestHash).toBe(first.manifestHash);

    const countsAfterReplay = await snapshotTableCounts(pool);
    expect(countsAfterReplay).toEqual(countsAfterFirst);

    // Publishing a modified manifest under the EXISTING release_id MUST fail loudly
    const modified = await createModifiedFixtureCopy('milestone-1-fixture-v1-mutated', '(Mutated)');
    try {
      await expect(
        publishRelease({
          dir: modified.dir,
          releaseId: 'rel-m1-v1',
          namespace: 'cca-f-knowledge-staging-m1',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/manifest_hash|already exists|conflict/i);

      // Verify state was rolled back and untouched
      const countsAfterConflict = await snapshotTableCounts(pool);
      expect(countsAfterConflict).toEqual(countsAfterFirst);
    } finally {
      await modified.cleanup();
    }
  });

  it('atomically activates and rolls back (content_release_id, pinecone_namespace), rejects unregistered pairs, and retains prior history referenced by learner records', async () => {
    // Reject unregistered pair before activation
    await expect(
      activateRelease({
        releaseId: 'rel-m1-v1',
        namespace: 'unregistered-namespace',
        actor: 'ops@introspect.test',
        databaseUrl: db.connectionString,
      })
    ).rejects.toThrow(/not registered|release_pairs/i);

    // Activate v1
    const act1 = await activateRelease({
      releaseId: 'rel-m1-v1',
      namespace: 'cca-f-knowledge-staging-m1',
      actor: 'ops@introspect.test',
      reason: 'Initial Milestone 1 activation',
      databaseUrl: db.connectionString,
    });
    expect(act1.ok).toBe(true);
    expect(act1.active).toEqual({
      contentReleaseId: 'rel-m1-v1',
      pineconeNamespace: 'cca-f-knowledge-staging-m1',
    });

    // Simulate learner history pinned to rel-m1-v1 via ON DELETE RESTRICT foreign keys
    await pool.query(`
      CREATE TABLE IF NOT EXISTS test_pinned_learner_history (
        id BIGSERIAL PRIMARY KEY,
        content_release_id TEXT NOT NULL REFERENCES content_releases(id) ON DELETE RESTRICT,
        lesson_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        FOREIGN KEY (content_release_id, lesson_id) REFERENCES lessons(content_release_id, lesson_id) ON DELETE RESTRICT,
        FOREIGN KEY (content_release_id, item_id) REFERENCES items(content_release_id, item_id) ON DELETE RESTRICT
      )
    `);
    await pool.query(
      `INSERT INTO test_pinned_learner_history (content_release_id, lesson_id, item_id)
       VALUES ($1, $2, $3)`,
      ['rel-m1-v1', 'topic-1-3-lesson-3', 'item_tt_d1_t3_01_v1']
    );

    // Publish and activate v2 with a new coupled pinecone_namespace
    const v2 = await createModifiedFixtureCopy('milestone-1-fixture-v2', '(v2)');
    try {
      const pub2 = await publishRelease({
        dir: v2.dir,
        releaseId: 'rel-m1-v2',
        namespace: 'cca-f-knowledge-staging-m1-v2',
        actor: 'release-bot@introspect.test',
        databaseUrl: db.connectionString,
      });
      expect(pub2.idempotentReplay).toBe(false);

      const act2 = await activateRelease({
        releaseId: 'rel-m1-v2',
        namespace: 'cca-f-knowledge-staging-m1-v2',
        actor: 'ops@introspect.test',
        reason: 'Cutover to v2',
        databaseUrl: db.connectionString,
      });
      expect(act2.active).toEqual({
        contentReleaseId: 'rel-m1-v2',
        pineconeNamespace: 'cca-f-knowledge-staging-m1-v2',
      });
      expect(act2.previous).toEqual({
        contentReleaseId: 'rel-m1-v1',
        pineconeNamespace: 'cca-f-knowledge-staging-m1',
      });

      // Verify single-row active_release has exactly 1 row pointing to v2
      const activeRows = await pool.query<{
        singleton_id: number;
        content_release_id: string;
        pinecone_namespace: string;
      }>(`SELECT singleton_id, content_release_id, pinecone_namespace FROM active_release`);
      expect(activeRows.rows).toEqual([
        {
          singleton_id: 1,
          content_release_id: 'rel-m1-v2',
          pinecone_namespace: 'cca-f-knowledge-staging-m1-v2',
        },
      ]);

      // Implicit rollback restores previous pair (rel-m1-v1, cca-f-knowledge-staging-m1) atomically
      const rb1 = await rollbackRelease({
        actor: 'ops@introspect.test',
        reason: 'Rehearsal rollback to v1',
        databaseUrl: db.connectionString,
      });
      expect(rb1.active).toEqual({
        contentReleaseId: 'rel-m1-v1',
        pineconeNamespace: 'cca-f-knowledge-staging-m1',
      });

      // Explicit rollback target to v2 also works atomically
      const rbToV2 = await rollbackRelease({
        toReleaseId: 'rel-m1-v2',
        namespace: 'cca-f-knowledge-staging-m1-v2',
        actor: 'ops@introspect.test',
        reason: 'Restore v2 explicitly',
        databaseUrl: db.connectionString,
      });
      expect(rbToV2.active).toEqual({
        contentReleaseId: 'rel-m1-v2',
        pineconeNamespace: 'cca-f-knowledge-staging-m1-v2',
      });

      // Verify BOTH v1 and v2 rows remain fully intact and learner history still resolves cleanly!
      const pinnedJoin = await pool.query<{
        lesson_title: string;
        item_id: string;
      }>(`
        SELECT l.title AS lesson_title, i.item_id
          FROM test_pinned_learner_history h
          JOIN lessons l ON l.content_release_id = h.content_release_id AND l.lesson_id = h.lesson_id
          JOIN items i ON i.content_release_id = h.content_release_id AND i.item_id = h.item_id
      `);
      expect(pinnedJoin.rows).toHaveLength(1);
      expect(pinnedJoin.rows[0].lesson_title).not.toContain('(v2)');
      expect(pinnedJoin.rows[0].item_id).toBe('item_tt_d1_t3_01_v1');

      const status = await getReleaseStatus({ databaseUrl: db.connectionString });
      expect(status.active?.contentReleaseId).toBe('rel-m1-v2');
      expect(status.releases.map((r) => r.id).sort()).toEqual(['rel-m1-v1', 'rel-m1-v2']);
      expect(status.history.map((h) => h.action)).toEqual([
        'rollback',
        'rollback',
        'activate',
        'activate',
      ]);
    } finally {
      await v2.cleanup();
    }
  });

  it('executes scripts/content-cli.ts end-to-end as a subprocess and via runContentCli handler', async () => {
    const cliDb = await createIsolatedTestDatabase('t26_subproc');
    try {
      await runMigrations({ connectionString: cliDb.connectionString });

      // Subprocess: publish -> double-publish -> activate -> status
      const env = {
        ...process.env,
        DATABASE_URL_UNPOOLED: cliDb.connectionString,
      };
      const pubOut1 = await execFileAsync(
        'pnpm',
        [
          'exec',
          'tsx',
          'scripts/content-cli.ts',
          'publish',
          '--dir',
          MILESTONE_1_DIR,
          '--release-id',
          'rel-cli-1',
          '--namespace',
          'ns-cli-1',
          '--actor',
          'cli-test',
        ],
        { cwd: process.cwd(), env }
      );
      const parsedPub1 = JSON.parse(pubOut1.stdout.trim());
      expect(parsedPub1.ok).toBe(true);
      expect(parsedPub1.idempotentReplay).toBe(false);

      const pubOut2 = await execFileAsync(
        'pnpm',
        [
          'exec',
          'tsx',
          'scripts/content-cli.ts',
          'publish',
          '--dir',
          MILESTONE_1_DIR,
          '--release-id',
          'rel-cli-1',
          '--namespace',
          'ns-cli-1',
        ],
        { cwd: process.cwd(), env }
      );
      const parsedPub2 = JSON.parse(pubOut2.stdout.trim());
      expect(parsedPub2.idempotentReplay).toBe(true);

      const historyPool = new Pool({ connectionString: cliDb.connectionString });
      try {
        await historyPool.query(
          "SELECT setval(pg_get_serial_sequence('release_activation_history', 'id'), 8)"
        );
      } finally {
        await historyPool.end();
      }

      const actOut = await execFileAsync(
        'pnpm',
        [
          'exec',
          'tsx',
          'scripts/content-cli.ts',
          'activate',
          '--release-id',
          'rel-cli-1',
          '--namespace',
          'ns-cli-1',
          '--reason',
          'CLI e2e test',
        ],
        { cwd: process.cwd(), env }
      );
      expect(JSON.parse(actOut.stdout.trim()).active.contentReleaseId).toBe('rel-cli-1');
      await runContentCli([
        'activate',
        '--database-url',
        cliDb.connectionString,
        '--release-id',
        'rel-cli-1',
        '--namespace',
        'ns-cli-1',
        '--reason',
        'Re-activate after crossing to a two-digit history ID',
      ]);

      // In-process CLI handler for status
      const statusResult = (await runContentCli([
        'status',
        '--database-url',
        cliDb.connectionString,
      ])) as ReleaseStatusResult;
      expect(statusResult.ok).toBe(true);
      expect(statusResult.active?.contentReleaseId).toBe('rel-cli-1');
      expect(statusResult.active?.pineconeNamespace).toBe('ns-cli-1');
      expect(statusResult.history.map(({ id }) => id)).toEqual([10, 9]);
    } finally {
      await cliDb.drop();
    }
  });

  it('content-cli-qa-gates-F4 & release-migration-F4: prevents implicit rollback oscillation across multi-release and same-release namespace rollbacks, and validates explicit rollback targets', async () => {
    const rbDb = await createIsolatedTestDatabase('f4_rollback');
    const v2 = await createModifiedFixtureCopy('milestone-1-rb-v2', '(rb-v2)');
    const v3 = await createModifiedFixtureCopy('milestone-1-rb-v3', '(rb-v3)');
    const vNever = await createModifiedFixtureCopy('milestone-1-rb-never', '(never)');
    try {
      await runMigrations({ connectionString: rbDb.connectionString });

      await publishRelease({
        dir: MILESTONE_1_DIR,
        releaseId: 'rel-rb-v1',
        namespace: 'ns-rb-v1',
        databaseUrl: rbDb.connectionString,
      });
      await publishRelease({
        dir: MILESTONE_1_DIR,
        releaseId: 'rel-rb-v1',
        namespace: 'ns-rb-v1-b',
        databaseUrl: rbDb.connectionString,
      });
      await publishRelease({
        dir: v2.dir,
        releaseId: 'rel-rb-v2',
        namespace: 'ns-rb-v2',
        databaseUrl: rbDb.connectionString,
      });
      await publishRelease({
        dir: v3.dir,
        releaseId: 'rel-rb-v3',
        namespace: 'ns-rb-v3',
        databaseUrl: rbDb.connectionString,
      });
      await publishRelease({
        dir: vNever.dir,
        releaseId: 'rel-rb-never',
        namespace: 'ns-rb-never',
        databaseUrl: rbDb.connectionString,
      });

      // 1. Same-release namespace rollback oscillation check: (v1, ns-v1) -> (v1, ns-v1-b) -> rollback -> rollback must throw!
      await activateRelease({
        releaseId: 'rel-rb-v1',
        namespace: 'ns-rb-v1',
        databaseUrl: rbDb.connectionString,
      });
      await activateRelease({
        releaseId: 'rel-rb-v1',
        namespace: 'ns-rb-v1-b',
        databaseUrl: rbDb.connectionString,
      });
      const nsRb1 = await rollbackRelease({ databaseUrl: rbDb.connectionString });
      expect(nsRb1.active).toEqual({
        contentReleaseId: 'rel-rb-v1',
        pineconeNamespace: 'ns-rb-v1',
      });
      await expect(rollbackRelease({ databaseUrl: rbDb.connectionString })).rejects.toThrow(
        /no prior non-rolled-back release pair/i
      );

      // 2. Explicit rollback rejects already-active pair and never-activated pair
      await expect(
        rollbackRelease({
          toReleaseId: 'rel-rb-v1',
          namespace: 'ns-rb-v1',
          databaseUrl: rbDb.connectionString,
        })
      ).rejects.toThrow(/already.*active/i);

      await expect(
        rollbackRelease({
          toReleaseId: 'rel-rb-never',
          namespace: 'ns-rb-never',
          databaseUrl: rbDb.connectionString,
        })
      ).rejects.toThrow(/never been.*activated|activation history/i);

      // 3. Multi-release step-back: v1 -> v2 -> v3 -> rollback -> v2 -> rollback -> v1 -> rollback throws (ZERO oscillation to v3/v2!)
      await activateRelease({
        releaseId: 'rel-rb-v2',
        namespace: 'ns-rb-v2',
        databaseUrl: rbDb.connectionString,
      });
      await activateRelease({
        releaseId: 'rel-rb-v3',
        namespace: 'ns-rb-v3',
        databaseUrl: rbDb.connectionString,
      });

      const step1 = await rollbackRelease({ databaseUrl: rbDb.connectionString });
      expect(step1.active).toEqual({
        contentReleaseId: 'rel-rb-v2',
        pineconeNamespace: 'ns-rb-v2',
      });

      const step2 = await rollbackRelease({ databaseUrl: rbDb.connectionString });
      expect(step2.active).toEqual({
        contentReleaseId: 'rel-rb-v1',
        pineconeNamespace: 'ns-rb-v1',
      });

      await expect(rollbackRelease({ databaseUrl: rbDb.connectionString })).rejects.toThrow(
        /no prior non-rolled-back release pair/i
      );

      // 4. Stack-based rollback history: activate(v1) -> activate(v2) -> activate(v3) -> rollback(--to v1) -> rollback()
      //    MUST refuse rather than rolling forward onto skipped v2!
      await activateRelease({
        releaseId: 'rel-rb-v2',
        namespace: 'ns-rb-v2',
        databaseUrl: rbDb.connectionString,
      });
      await activateRelease({
        releaseId: 'rel-rb-v3',
        namespace: 'ns-rb-v3',
        databaseUrl: rbDb.connectionString,
      });
      const skipToV1 = await rollbackRelease({
        toReleaseId: 'rel-rb-v1',
        namespace: 'ns-rb-v1',
        databaseUrl: rbDb.connectionString,
      });
      expect(skipToV1.active).toEqual({
        contentReleaseId: 'rel-rb-v1',
        pineconeNamespace: 'ns-rb-v1',
      });
      await expect(rollbackRelease({ databaseUrl: rbDb.connectionString })).rejects.toThrow(
        /no prior non-rolled-back release pair/i
      );
    } finally {
      await v2.cleanup();
      await v3.cleanup();
      await vNever.cleanup();
      await rbDb.drop();
    }
  });

  it('content-cli-qa-gates-F14: parseFlags fails closed on unknown CLI flags', async () => {
    await expect(
      runContentCliDetailed([
        'validate',
        '--public-dir',
        MILESTONE_1_DIR,
        '--fingerprints',
        'nonexistent.yaml',
      ])
    ).rejects.toThrow(/Unknown flag "--fingerprints"/i);
  });
});
