import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { publishRelease, activateRelease } from '@/lib/content/release-cli';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

describe('0004_tutor_sessions_and_progress schema & relational invariants (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t28_schema');
    pool = new Pool({ connectionString: db.connectionString });
  });

  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  it('applies 0004_tutor_sessions_and_progress.sql idempotently with zero effort columns and exact TEXT message storage', async () => {
    const first = await runMigrations({ connectionString: db.connectionString });
    expect(first.applied).toContain('0004_tutor_sessions_and_progress.sql');

    const second = await runMigrations({ connectionString: db.connectionString });
    expect(second.applied).toEqual([]);
    expect(second.skipped).toContain('0004_tutor_sessions_and_progress.sql');

    // Verify all 5 new tables exist
    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('tutor_sessions', 'turns', 'messages', 'citations', 'lesson_progress')
        ORDER BY table_name ASC`
    );
    expect(tablesRes.rows.map((r) => r.table_name)).toEqual([
      'citations',
      'lesson_progress',
      'messages',
      'turns',
      'tutor_sessions',
    ]);

    // Verify messages.message_text is strictly TEXT (never jsonb)
    const msgColRes = await pool.query<{ column_name: string; data_type: string }>(
      `SELECT column_name, data_type
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'messages'
          AND column_name = 'message_text'`
    );
    expect(msgColRes.rows).toEqual([{ column_name: 'message_text', data_type: 'text' }]);

    // Verify ZERO columns matching %effort% anywhere in public schema
    const effortCols = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND column_name ILIKE '%effort%'`
    );
    expect(effortCols.rows).toEqual([]);
  });

  it('enforces single Lesson session per (learner, lesson), single running turn per learner, session_kind CHECK, and multi-version citations', async () => {
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-schema-v1',
      namespace: 'ns-schema-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-schema-v1',
      namespace: 'ns-schema-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learnerRes = await pool.query<{ id: string }>(
      `INSERT INTO learners (workos_user_id, email)
       VALUES ('wos_schema_learner_1', 'schema1@example.com')
       RETURNING id`
    );
    const learnerId = learnerRes.rows[0].id;

    // CHECK: lesson session requires lesson_id (and null attempt_id)
    await expect(
      pool.query(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id, attempt_id,
           pinned_content_release_id, pinned_corpus_namespace
         ) VALUES ('ts_bad_1', $1, 'lesson', NULL, NULL, 'rel-schema-v1', 'ns-schema-v1')`,
        [learnerId]
      )
    ).rejects.toThrow();

    // CHECK: debrief session requires attempt_id (and null lesson_id)
    await expect(
      pool.query(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id, attempt_id,
           pinned_content_release_id, pinned_corpus_namespace
         ) VALUES ('ts_bad_2', $1, 'debrief', 'topic-1-3-lesson-3', NULL, 'rel-schema-v1', 'ns-schema-v1')`,
        [learnerId]
      )
    ).rejects.toThrow();

    // Valid Lesson session inserts cleanly
    await pool.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id,
         pinned_content_release_id, pinned_corpus_namespace
       ) VALUES ('ts_lesson_1', $1, 'lesson', 'topic-1-3-lesson-3', 'rel-schema-v1', 'ns-schema-v1')`,
      [learnerId]
    );

    // Partial unique index prevents duplicate Lesson session for same (learner_id, lesson_id)
    await expect(
      pool.query(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id,
           pinned_content_release_id, pinned_corpus_namespace
         ) VALUES ('ts_lesson_dup', $1, 'lesson', 'topic-1-3-lesson-3', 'rel-schema-v1', 'ns-schema-v1')`,
        [learnerId]
      )
    ).rejects.toThrow(/unique|duplicate/i);

    // Partial unique index on turns allows at most ONE running turn per learner
    await pool.query(
      `INSERT INTO turns (
         id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at
       ) VALUES ('turn_run_1', 'ts_lesson_1', $1, 'lt_1', 1, 'running', now() + INTERVAL '150 seconds')`,
      [learnerId]
    );

    await expect(
      pool.query(
        `INSERT INTO turns (
           id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at
         ) VALUES ('turn_run_2', 'ts_lesson_1', $1, 'lt_2', 1, 'running', now() + INTERVAL '150 seconds')`,
        [learnerId]
      )
    ).rejects.toThrow(/unique|duplicate/i);

    // citations allows same chunk_id with a NEW citation_index when content_sha256 changes
    await pool.query(
      `INSERT INTO citations (
         session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
         doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage
       ) VALUES (
         'ts_lesson_1', 1, 'agent-sdk/hooks#outputs#000', 'sha_v1', 'agent-sdk/hooks',
         'agent-sdk/hooks#outputs', 'Hooks', 'Hooks > Outputs',
         'https://code.claude.com/docs/en/agent-sdk/hooks#outputs', 'v1 excerpt',
         '2026-12-23', 'preload'
       )`
    );
    await pool.query(
      `INSERT INTO citations (
         session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
         doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage
       ) VALUES (
         'ts_lesson_1', 2, 'agent-sdk/hooks#outputs#000', 'sha_v2', 'agent-sdk/hooks',
         'agent-sdk/hooks#outputs', 'Hooks', 'Hooks > Outputs',
         'https://code.claude.com/docs/en/agent-sdk/hooks#outputs', 'v2 updated excerpt',
         '2026-12-30', 'search_docs'
       )`
    );

    const citRes = await pool.query<{ citation_index: number; content_sha256: string }>(
      `SELECT citation_index, content_sha256 FROM citations WHERE session_id = 'ts_lesson_1' ORDER BY citation_index ASC`
    );
    expect(citRes.rows).toEqual([
      { citation_index: 1, content_sha256: 'sha_v1' },
      { citation_index: 2, content_sha256: 'sha_v2' },
    ]);
  });
});
