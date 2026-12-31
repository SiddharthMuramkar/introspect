import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import {
  createFixedClock,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const MIGRATION_0038 = '0038_multiple_response_questions.sql';
const LOCK_NOT_AVAILABLE = '55P03';
const CHECK_VIOLATION = '23514';

const LEARNER_ID = '00000000-0000-4000-8000-000000000038';
const RELEASE_ID = 'rel_mig_0038_demo';
const NAMESPACE = 'ns_mig_0038_demo';
const ATTEMPT_ID = 'att_mig_0038_1';

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function firstSqlStatement(sql: string): string {
  const withoutComments = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .trim();
  const semi = withoutComments.indexOf(';');
  return semi === -1 ? withoutComments : withoutComments.slice(0, semi + 1).trim();
}

describe('migration 0038: multiple-response questions (#221)', () => {
  let db: IsolatedTestDatabase;
  let priorMigrationsDir: string;
  let targetMigrationsDir: string;
  let client: Client;
  let blocker: Client;

  beforeAll(async () => {
    priorMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pre-0038-'));
    targetMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0038-'));
    const files = (await fs.readdir(MIGRATIONS_DIR))
      .filter((name) => name.endsWith('.sql') && name <= MIGRATION_0038)
      .sort((a, b) => a.localeCompare(b));

    expect(files).toContain(MIGRATION_0038);

    for (const name of files) {
      const source = path.join(MIGRATIONS_DIR, name);
      await fs.copyFile(source, path.join(targetMigrationsDir, name));
      if (name !== MIGRATION_0038) {
        await fs.copyFile(source, path.join(priorMigrationsDir, name));
      }
    }
  });

  afterAll(async () => {
    await fs.rm(priorMigrationsDir, { recursive: true, force: true });
    await fs.rm(targetMigrationsDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    db = await createIsolatedTestDatabase('mig_0038');
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: priorMigrationsDir,
    });
    client = new Client({ connectionString: db.connectionString });
    blocker = new Client({ connectionString: db.connectionString });
    await client.connect();
    await blocker.connect();

    await client.query(
      `INSERT INTO learners (id, workos_user_id, email)
       VALUES ($1, 'wos_mig_0038', 'mig0038@example.com')`,
      [LEARNER_ID]
    );
    await client.query(
      `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json)
       VALUES ($1, 'demo-f', 'sha256_mig_0038_demo', 'v1.0-test', 'published', '{}'::jsonb)`,
      [RELEASE_ID]
    );
    await client.query(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES ($1, $2, 'cv_0038_demo')`,
      [RELEASE_ID, NAMESPACE]
    );
    await client.query(
      `INSERT INTO active_release (
         singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_by
       ) VALUES (90, 'demo-f', $1, $2, NOW(), 'seed-pre-0038')`,
      [RELEASE_ID, NAMESPACE]
    );
    await client.query(
      `INSERT INTO courses (
         content_release_id, course_id, title, exam_code, exam_guide_version, summary, metadata_json
       ) VALUES ($1, 'course-0038', 'Course 0038', 'demo-f', '1.0', 'Summary', '{}'::jsonb)`,
      [RELEASE_ID]
    );
    await client.query(
      `INSERT INTO exam_domains (
         content_release_id, domain_id, course_id, title, weight_percent, display_order
       ) VALUES ($1, 'demof-d1', 'course-0038', 'Domain 1', 100, 1)`,
      [RELEASE_ID]
    );
    await client.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description,
         exam_guide_version, is_v1_2_addition, display_order, learner_label
       ) VALUES ($1, 'demof-ts-1', 'demof-d1', 'TS 1', 'TS 1 desc', '1.0', FALSE, 1, 'TS 1')`,
      [RELEASE_ID]
    );
    await client.query(
      `INSERT INTO topics (
         content_release_id, topic_id, domain_id, title, summary, display_order
       ) VALUES ($1, 'demof-topic-1', 'demof-d1', 'Topic 1', 'Topic summary', 1)`,
      [RELEASE_ID]
    );
    await client.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       ) VALUES ($1, 'demof-tt-0038', 'demof-tt-0038', 'topic_test', 'demof-topic-1',
                 'Topic Test 0038', 'demof-tt-0038', NULL, 1, 'end_of_topic', 'Desc')`,
      [RELEASE_ID]
    );

    // Pre-0038 single-answer item, options, key, attempt, response, and outcome item
    await seedItem({
      itemId: 'item_single_pre0038',
      slotId: 'slot_single_pre0038',
      displayOrder: 1,
    });
    await client.query(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status, submitted_at
       ) VALUES ($1, $2, 'demof-tt-0038', 'topic_test', 'demof-topic-1', $3, $4, 'submitted', NOW())`,
      [ATTEMPT_ID, LEARNER_ID, RELEASE_ID, NAMESPACE]
    );
    await client.query(
      `INSERT INTO attempt_items (
         attempt_id, item_position, item_id, item_revision_id, slot_id, scenario_id
       ) VALUES ($1, 0, 'item_single_pre0038', $2, 'slot_single_pre0038', NULL)`,
      [ATTEMPT_ID, sha256(`${RELEASE_ID}:item_single_pre0038`)]
    );
    for (let idx = 0; idx < 4; idx++) {
      await client.query(
        `INSERT INTO attempt_options (
           attempt_id, item_position, display_letter, option_id, display_order
         ) VALUES ($1, 0, $2, $3, $4)`,
        [ATTEMPT_ID, ['A', 'B', 'C', 'D'][idx], `opt_item_single_pre0038_${idx + 1}`, idx]
      );
    }
    await client.query(
      `INSERT INTO responses (
         attempt_id, item_position, selected_option_id, flagged, sequence_rev
       ) VALUES ($1, 0, 'opt_item_single_pre0038_1', FALSE, 1)`,
      [ATTEMPT_ID]
    );
    await client.query(
      `INSERT INTO attempt_outcomes (
         attempt_id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, total_items, correct_count, unanswered_count,
         accuracy_pct, elapsed_seconds
       ) VALUES ($1, $2, 'demof-tt-0038', 'topic_test', 'demof-topic-1',
                 $3, 5, 1, 0, 20.00, 30)`,
      [ATTEMPT_ID, LEARNER_ID, RELEASE_ID]
    );
    await client.query(
      `INSERT INTO attempt_outcome_items (
         attempt_id, learner_id, item_position, item_id, item_revision_id, slot_id,
         form_kind, domain_id, topic_id, primary_task_statement_id,
         selected_option_id, selected_display_letter, correct_option_id, correct_display_letter,
         is_correct, flagged, pinned_stem_markdown, pinned_options_json, pinned_explanation_summary
       ) VALUES ($1, $2, 0, 'item_single_pre0038', $3, 'slot_single_pre0038',
                 'topic_test', 'demof-d1', 'demof-topic-1', 'demof-ts-1',
                 'opt_item_single_pre0038_1', 'A', 'opt_item_single_pre0038_1', 'A',
                 TRUE, FALSE, 'Stem text', '[]'::jsonb, 'Explanation')`,
      [ATTEMPT_ID, LEARNER_ID, sha256(`${RELEASE_ID}:item_single_pre0038`)]
    );
  });

  afterEach(async () => {
    await blocker.end().catch(() => {});
    await client.end().catch(() => {});
    await db.drop();
  });

  async function seedItem(params: {
    itemId: string;
    slotId: string;
    displayOrder: number;
    pickCount?: number | null;
    correctOptionIds?: string[] | null;
  }) {
    const opts = [1, 2, 3, 4].map((n) => `opt_${params.itemId}_${n}`);
    if (params.pickCount !== undefined) {
      await client.query(
        `INSERT INTO items (
           content_release_id, item_id, content_version, content_sha256,
           item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
           difficulty, stem_markdown, source_refs_json, status, teaching_steps_json, pick_count
         ) VALUES ($1, $2, 1, $3, 'topic_test', $4, 'demof-ts-1', '{}', 'applied',
                   'Stem text', '[]'::jsonb, 'active', '[]'::jsonb, $5)`,
        [RELEASE_ID, params.itemId, sha256(`${RELEASE_ID}:${params.itemId}`), params.slotId, params.pickCount]
      );
    } else {
      await client.query(
        `INSERT INTO items (
           content_release_id, item_id, content_version, content_sha256,
           item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
           difficulty, stem_markdown, source_refs_json, status, teaching_steps_json
         ) VALUES ($1, $2, 1, $3, 'topic_test', $4, 'demof-ts-1', '{}', 'applied',
                   'Stem text', '[]'::jsonb, 'active', '[]'::jsonb)`,
        [RELEASE_ID, params.itemId, sha256(`${RELEASE_ID}:${params.itemId}`), params.slotId]
      );
    }

    for (let i = 0; i < opts.length; i++) {
      const isCorrect = params.correctOptionIds
        ? params.correctOptionIds.includes(opts[i])
        : i === 0;
      await client.query(
        `INSERT INTO item_options (
           content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          RELEASE_ID,
          params.itemId,
          opts[i],
          `Option ${i + 1}`,
          isCorrect ? null : 'wrong_scope_or_precedence',
          i + 1,
        ]
      );
    }

    if (params.correctOptionIds !== undefined) {
      await client.query(
        `INSERT INTO item_keys (
           content_release_id, item_id, correct_option_id, correct_option_ids,
           per_option_rationales_json, explanation_summary, grading_source_refs_json
         ) VALUES ($1, $2, $3, $4, $5::jsonb, 'Explanation', '[]'::jsonb)`,
        [
          RELEASE_ID,
          params.itemId,
          opts[0],
          params.correctOptionIds,
          JSON.stringify(Object.fromEntries(opts.map((id) => [id, 'Rationale']))),
        ]
      );
    } else {
      await client.query(
        `INSERT INTO item_keys (
           content_release_id, item_id, correct_option_id,
           per_option_rationales_json, explanation_summary, grading_source_refs_json
         ) VALUES ($1, $2, $3, $4::jsonb, 'Explanation', '[]'::jsonb)`,
        [
          RELEASE_ID,
          params.itemId,
          opts[0],
          JSON.stringify(Object.fromEntries(opts.map((id) => [id, 'Rationale']))),
        ]
      );
    }

    await client.query(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       VALUES ($1, 'demof-tt-0038', NULL, $2, $3)`,
      [RELEASE_ID, params.itemId, params.displayOrder]
    );

    return opts;
  }

  async function apply0038() {
    return runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });
  }

  it('starts with SET LOCAL lock_timeout = 500ms, adds ONLY the 5 nullable no-default columns & 5 CHECK constraints, preserves pre-0038 rows, and is idempotent across migrator and raw re-runs', async () => {
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, MIGRATION_0038), 'utf8');
    expect(firstSqlStatement(sql)).toBe("SET LOCAL lock_timeout = '500ms';");

    const colsBefore = await client.query<{ def: string }>(
      `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || udt_name || ' ' || is_nullable || ' ' || COALESCE(column_default, '') AS def
         FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY def`
    );
    const consBefore = await client.query<{ key: string }>(
      `SELECT conrelid::regclass::text || '.' || conname AS key
         FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace
        ORDER BY key`
    );

    const first = await apply0038();
    expect(first.applied).toEqual([MIGRATION_0038]);

    const colsAfter = await client.query<{ def: string }>(
      `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || udt_name || ' ' || is_nullable || ' ' || COALESCE(column_default, '') AS def
         FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY def`
    );
    const consAfter = await client.query<{ key: string }>(
      `SELECT conrelid::regclass::text || '.' || conname AS key
         FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace
        ORDER BY key`
    );

    const beforeColSet = new Set(colsBefore.rows.map((r) => r.def));
    const afterColSet = new Set(colsAfter.rows.map((r) => r.def));
    const addedCols = [...afterColSet].filter((d) => !beforeColSet.has(d)).sort();
    const removedCols = [...beforeColSet].filter((d) => !afterColSet.has(d)).sort();

    expect(removedCols).toEqual([]);
    expect(addedCols).toEqual([
      'attempt_outcome_items.correct_option_ids ARRAY _text YES ',
      'attempt_outcome_items.selected_option_ids ARRAY _text YES ',
      'item_keys.correct_option_ids ARRAY _text YES ',
      'items.pick_count smallint int2 YES ',
      'responses.selected_option_ids ARRAY _text YES ',
    ]);

    const beforeConSet = new Set(consBefore.rows.map((r) => r.key));
    const afterConSet = new Set(consAfter.rows.map((r) => r.key));
    const addedCons = [...afterConSet].filter((k) => !beforeConSet.has(k)).sort();
    const removedCons = [...beforeConSet].filter((k) => !afterConSet.has(k)).sort();

    expect(removedCons).toEqual([]);
    expect(addedCons).toEqual([
      'attempt_outcome_items.attempt_outcome_items_correct_option_ids_chk',
      'attempt_outcome_items.attempt_outcome_items_selected_option_ids_chk',
      'item_keys.item_keys_correct_option_ids_chk',
      'items.items_pick_count_chk',
      'responses.responses_selected_option_ids_chk',
    ]);

    // Pre-0038 rows stay intact with NULL in all 5 new columns
    const preItem = await client.query<{ pick_count: number | null }>(
      `SELECT pick_count FROM items WHERE content_release_id = $1 AND item_id = 'item_single_pre0038'`,
      [RELEASE_ID]
    );
    expect(preItem.rows).toEqual([{ pick_count: null }]);
    const preKey = await client.query<{ correct_option_ids: string[] | null }>(
      `SELECT correct_option_ids FROM item_keys WHERE content_release_id = $1 AND item_id = 'item_single_pre0038'`,
      [RELEASE_ID]
    );
    expect(preKey.rows).toEqual([{ correct_option_ids: null }]);
    const preResp = await client.query<{ selected_option_ids: string[] | null }>(
      `SELECT selected_option_ids FROM responses WHERE attempt_id = $1 AND item_position = 0`,
      [ATTEMPT_ID]
    );
    expect(preResp.rows).toEqual([{ selected_option_ids: null }]);
    const preOut = await client.query<{
      correct_option_ids: string[] | null;
      selected_option_ids: string[] | null;
    }>(
      `SELECT correct_option_ids, selected_option_ids
         FROM attempt_outcome_items
        WHERE attempt_id = $1 AND item_position = 0`,
      [ATTEMPT_ID]
    );
    expect(preOut.rows).toEqual([{ correct_option_ids: null, selected_option_ids: null }]);

    // Second migrator run applies nothing
    const second = await apply0038();
    expect(second.applied).toEqual([]);
    expect(second.skipped).toContain(MIGRATION_0038);

    // Direct raw SQL re-run is an idempotent no-op and does not leak lock_timeout
    const schemaSnapshot = async () =>
      (
        await client.query<{ def: string }>(
          `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '') AS def
             FROM information_schema.columns WHERE table_schema = 'public'
            UNION ALL
           SELECT conrelid::regclass::text || '.' || conname || ' ' || pg_get_constraintdef(oid)
             FROM pg_constraint
            WHERE connamespace = 'public'::regnamespace
            ORDER BY def`
        )
      ).rows;

    const beforeRaw = await schemaSnapshot();
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    expect(await schemaSnapshot()).toEqual(beforeRaw);

    const timeout = await client.query<{ lock_timeout: string }>('SHOW lock_timeout');
    expect(timeout.rows[0].lock_timeout).toBe('0');
  });

  it('accepts valid NULL, pick-2, and pick-3 rows across items, item_keys, responses, and attempt_outcome_items', async () => {
    await apply0038();

    const pick2OptsA = await seedItem({
      itemId: 'item_pick2_a',
      slotId: 'slot_pick2_a',
      displayOrder: 2,
      pickCount: 2,
      correctOptionIds: ['opt_item_pick2_a_1', 'opt_item_pick2_a_3'],
    });
    const pick2OptsB = await seedItem({
      itemId: 'item_pick2_b',
      slotId: 'slot_pick2_b',
      displayOrder: 3,
      pickCount: 2,
      correctOptionIds: ['opt_item_pick2_b_1', 'opt_item_pick2_b_3'],
    });
    const pick3OptsA = await seedItem({
      itemId: 'item_pick3_a',
      slotId: 'slot_pick3_a',
      displayOrder: 4,
      pickCount: 3,
      correctOptionIds: ['opt_item_pick3_a_1', 'opt_item_pick3_a_2', 'opt_item_pick3_a_4'],
    });
    const pick3OptsB = await seedItem({
      itemId: 'item_pick3_b',
      slotId: 'slot_pick3_b',
      displayOrder: 5,
      pickCount: 3,
      correctOptionIds: ['opt_item_pick3_b_1', 'opt_item_pick3_b_2', 'opt_item_pick3_b_4'],
    });

    // Verify stored values
    const storedItems = await client.query<{ item_id: string; pick_count: number | null }>(
      `SELECT item_id, pick_count FROM items WHERE content_release_id = $1 ORDER BY item_id`,
      [RELEASE_ID]
    );
    expect(storedItems.rows).toEqual([
      { item_id: 'item_pick2_a', pick_count: 2 },
      { item_id: 'item_pick2_b', pick_count: 2 },
      { item_id: 'item_pick3_a', pick_count: 3 },
      { item_id: 'item_pick3_b', pick_count: 3 },
      { item_id: 'item_single_pre0038', pick_count: null },
    ]);

    const storedKeys = await client.query<{
      item_id: string;
      correct_option_id: string;
      correct_option_ids: string[] | null;
    }>(
      `SELECT item_id, correct_option_id, correct_option_ids
         FROM item_keys WHERE content_release_id = $1 ORDER BY item_id`,
      [RELEASE_ID]
    );
    expect(storedKeys.rows).toEqual([
      {
        item_id: 'item_pick2_a',
        correct_option_id: pick2OptsA[0],
        correct_option_ids: [pick2OptsA[0], pick2OptsA[2]],
      },
      {
        item_id: 'item_pick2_b',
        correct_option_id: pick2OptsB[0],
        correct_option_ids: [pick2OptsB[0], pick2OptsB[2]],
      },
      {
        item_id: 'item_pick3_a',
        correct_option_id: pick3OptsA[0],
        correct_option_ids: [pick3OptsA[0], pick3OptsA[1], pick3OptsA[3]],
      },
      {
        item_id: 'item_pick3_b',
        correct_option_id: pick3OptsB[0],
        correct_option_ids: [pick3OptsB[0], pick3OptsB[1], pick3OptsB[3]],
      },
      {
        item_id: 'item_single_pre0038',
        correct_option_id: 'opt_item_single_pre0038_1',
        correct_option_ids: null,
      },
    ]);

    // Seed attempt_items + attempt_options for positions 1..4 to test 0, 1, 2, and 3 selected options
    const extraAttemptItems = [
      { pos: 1, itemId: 'item_pick2_a', slotId: 'slot_pick2_a', opts: pick2OptsA },
      { pos: 2, itemId: 'item_pick2_b', slotId: 'slot_pick2_b', opts: pick2OptsB },
      { pos: 3, itemId: 'item_pick3_a', slotId: 'slot_pick3_a', opts: pick3OptsA },
      { pos: 4, itemId: 'item_pick3_b', slotId: 'slot_pick3_b', opts: pick3OptsB },
    ];
    for (const row of extraAttemptItems) {
      await client.query(
        `INSERT INTO attempt_items (
           attempt_id, item_position, item_id, item_revision_id, slot_id, scenario_id
         ) VALUES ($1, $2, $3, $4, $5, NULL)`,
        [ATTEMPT_ID, row.pos, row.itemId, sha256(`${RELEASE_ID}:${row.itemId}`), row.slotId]
      );
      for (let i = 0; i < 4; i++) {
        await client.query(
          `INSERT INTO attempt_options (
             attempt_id, item_position, display_letter, option_id, display_order
           ) VALUES ($1, $2, $3, $4, $5)`,
          [ATTEMPT_ID, row.pos, ['A', 'B', 'C', 'D'][i], row.opts[i], i]
        );
      }
    }

    // responses: NULL (0 picks), 1 pick, 2 picks, 3 picks
    await client.query(
      `INSERT INTO responses (
         attempt_id, item_position, selected_option_id, selected_option_ids, flagged, sequence_rev
       ) VALUES
         ($1, 1, NULL, NULL, FALSE, 1),
         ($1, 2, $2, ARRAY[$2], FALSE, 1),
         ($1, 3, $3, ARRAY[$3, $4], FALSE, 1),
         ($1, 4, $5, ARRAY[$5, $6, $7], FALSE, 1)`,
      [
        ATTEMPT_ID,
        pick2OptsB[0],
        pick3OptsA[0],
        pick3OptsA[1],
        pick3OptsB[0],
        pick3OptsB[1],
        pick3OptsB[3],
      ]
    );

    // attempt_outcome_items: NULL selected, 1 pick, 2 picks, 3 picks + pick-2 and pick-3 keys
    await client.query(
      `INSERT INTO attempt_outcome_items (
         attempt_id, learner_id, item_position, item_id, item_revision_id, slot_id,
         form_kind, domain_id, topic_id, primary_task_statement_id,
         selected_option_id, selected_display_letter, selected_option_ids,
         correct_option_id, correct_display_letter, correct_option_ids,
         is_correct, flagged, pinned_stem_markdown, pinned_options_json, pinned_explanation_summary
       ) VALUES
         ($1, $2, 1, 'item_pick2_a', 'rev_1', 'slot_pick2_a',
          'topic_test', 'demof-d1', 'demof-topic-1', 'demof-ts-1',
          NULL, NULL, NULL, $3, 'A', ARRAY[$3, $4], FALSE, FALSE, 'Stem', '[]'::jsonb, 'Exp'),
         ($1, $2, 2, 'item_pick2_b', 'rev_2', 'slot_pick2_b',
          'topic_test', 'demof-d1', 'demof-topic-1', 'demof-ts-1',
          $5, 'A', ARRAY[$5], $5, 'A', ARRAY[$5, $6], FALSE, FALSE, 'Stem', '[]'::jsonb, 'Exp'),
         ($1, $2, 3, 'item_pick3_a', 'rev_3', 'slot_pick3_a',
          'topic_test', 'demof-d1', 'demof-topic-1', 'demof-ts-1',
          $7, 'A', ARRAY[$7, $8], $7, 'A', ARRAY[$7, $8, $9], FALSE, FALSE, 'Stem', '[]'::jsonb, 'Exp'),
         ($1, $2, 4, 'item_pick3_b', 'rev_4', 'slot_pick3_b',
          'topic_test', 'demof-d1', 'demof-topic-1', 'demof-ts-1',
          $10, 'A', ARRAY[$10, $11, $12], $10, 'A', ARRAY[$10, $11, $12], TRUE, FALSE, 'Stem', '[]'::jsonb, 'Exp')`,
      [
        ATTEMPT_ID,
        LEARNER_ID,
        pick2OptsA[0],
        pick2OptsA[2],
        pick2OptsB[0],
        pick2OptsB[2],
        pick3OptsA[0],
        pick3OptsA[1],
        pick3OptsA[3],
        pick3OptsB[0],
        pick3OptsB[1],
        pick3OptsB[3],
      ]
    );

    const outRes = await client.query<{
      item_position: number;
      selected_option_ids: string[] | null;
      correct_option_ids: string[] | null;
      is_correct: boolean;
    }>(
      `SELECT item_position, selected_option_ids, correct_option_ids, is_correct
         FROM attempt_outcome_items
        WHERE attempt_id = $1 AND item_position >= 1
        ORDER BY item_position`,
      [ATTEMPT_ID]
    );
    expect(outRes.rows).toEqual([
      {
        item_position: 1,
        selected_option_ids: null,
        correct_option_ids: [pick2OptsA[0], pick2OptsA[2]],
        is_correct: false,
      },
      {
        item_position: 2,
        selected_option_ids: [pick2OptsB[0]],
        correct_option_ids: [pick2OptsB[0], pick2OptsB[2]],
        is_correct: false,
      },
      {
        item_position: 3,
        selected_option_ids: [pick3OptsA[0], pick3OptsA[1]],
        correct_option_ids: [pick3OptsA[0], pick3OptsA[1], pick3OptsA[3]],
        is_correct: false,
      },
      {
        item_position: 4,
        selected_option_ids: [pick3OptsB[0], pick3OptsB[1], pick3OptsB[3]],
        correct_option_ids: [pick3OptsB[0], pick3OptsB[1], pick3OptsB[3]],
        is_correct: true,
      },
    ]);
  });

  it('rejects every invalid pick_count and array shape across items, item_keys, responses, and attempt_outcome_items', async () => {
    await apply0038();

    // 1. items.pick_count outside {NULL, 2, 3}
    for (const badPickCount of [-1, 0, 1, 4, 10]) {
      await expect(
        client.query(
          `UPDATE items SET pick_count = $1
            WHERE content_release_id = $2 AND item_id = 'item_single_pre0038'`,
          [badPickCount, RELEASE_ID]
        )
      ).rejects.toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'items_pick_count_chk',
      });
    }

    // 2. item_keys.correct_option_ids negative cases
    const badCorrectOptionIdsSqls: Array<[string, string]> = [
      ['empty array', `'{}'::text[]`],
      ['length 1', `ARRAY['opt_item_single_pre0038_1']::text[]`],
      [
        'length 4',
        `ARRAY['opt_item_single_pre0038_1','opt_item_single_pre0038_2','opt_item_single_pre0038_3','opt_item_single_pre0038_4']::text[]`,
      ],
      [
        '2D array',
        `ARRAY[['opt_item_single_pre0038_1','opt_item_single_pre0038_2'],['opt_item_single_pre0038_3','opt_item_single_pre0038_4']]::text[]`,
      ],
      [
        '0-based array',
        `'[0:1]={opt_item_single_pre0038_1,opt_item_single_pre0038_2}'::text[]`,
      ],
      [
        '2-based array',
        `'[2:3]={opt_item_single_pre0038_1,opt_item_single_pre0038_2}'::text[]`,
      ],
      ['NULL element in length 2', `ARRAY['opt_item_single_pre0038_1', NULL]::text[]`],
      [
        'NULL element in length 3',
        `ARRAY['opt_item_single_pre0038_1', 'opt_item_single_pre0038_2', NULL]::text[]`,
      ],
      [
        'duplicate in length 2',
        `ARRAY['opt_item_single_pre0038_1', 'opt_item_single_pre0038_1']::text[]`,
      ],
      [
        'duplicate [1]=[3] in length 3',
        `ARRAY['opt_item_single_pre0038_1', 'opt_item_single_pre0038_2', 'opt_item_single_pre0038_1']::text[]`,
      ],
      [
        'duplicate [2]=[3] in length 3',
        `ARRAY['opt_item_single_pre0038_1', 'opt_item_single_pre0038_2', 'opt_item_single_pre0038_2']::text[]`,
      ],
      [
        'mismatched element [1] mirror',
        `ARRAY['opt_item_single_pre0038_2', 'opt_item_single_pre0038_1']::text[]`,
      ],
    ];

    for (const [label, arrayExpr] of badCorrectOptionIdsSqls) {
      await expect(
        client.query(
          `UPDATE item_keys
              SET correct_option_ids = ${arrayExpr}
            WHERE content_release_id = $1 AND item_id = 'item_single_pre0038'`,
          [RELEASE_ID]
        ),
        `item_keys should reject ${label}`
      ).rejects.toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'item_keys_correct_option_ids_chk',
      });

      await expect(
        client.query(
          `UPDATE attempt_outcome_items
              SET correct_option_ids = ${arrayExpr}
            WHERE attempt_id = $1 AND item_position = 0`,
          [ATTEMPT_ID]
        ),
        `attempt_outcome_items.correct_option_ids should reject ${label}`
      ).rejects.toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'attempt_outcome_items_correct_option_ids_chk',
      });
    }

    // 3. responses.selected_option_ids and attempt_outcome_items.selected_option_ids negative cases
    const badSelectedSqls: Array<[string, string, string | null]> = [
      ['empty array with non-null scalar', `'{}'::text[]`, 'opt_item_single_pre0038_1'],
      ['empty array with null scalar', `'{}'::text[]`, null],
      [
        'length 4',
        `ARRAY['opt_item_single_pre0038_1','opt_item_single_pre0038_2','opt_item_single_pre0038_3','opt_item_single_pre0038_4']::text[]`,
        'opt_item_single_pre0038_1',
      ],
      [
        '2D array',
        `ARRAY[['opt_item_single_pre0038_1','opt_item_single_pre0038_2'],['opt_item_single_pre0038_3','opt_item_single_pre0038_4']]::text[]`,
        'opt_item_single_pre0038_1',
      ],
      [
        '0-based array',
        `'[0:1]={opt_item_single_pre0038_1,opt_item_single_pre0038_2}'::text[]`,
        'opt_item_single_pre0038_1',
      ],
      [
        '2-based array',
        `'[2:2]={opt_item_single_pre0038_1}'::text[]`,
        'opt_item_single_pre0038_1',
      ],
      ['NULL element in length 1', `ARRAY[NULL]::text[]`, 'opt_item_single_pre0038_1'],
      ['NULL element in length 2', `ARRAY['opt_item_single_pre0038_1', NULL]::text[]`, 'opt_item_single_pre0038_1'],
      [
        'NULL element in length 3',
        `ARRAY['opt_item_single_pre0038_1', 'opt_item_single_pre0038_2', NULL]::text[]`,
        'opt_item_single_pre0038_1',
      ],
      [
        'duplicate in length 2',
        `ARRAY['opt_item_single_pre0038_1', 'opt_item_single_pre0038_1']::text[]`,
        'opt_item_single_pre0038_1',
      ],
      [
        'duplicate in length 3',
        `ARRAY['opt_item_single_pre0038_1', 'opt_item_single_pre0038_2', 'opt_item_single_pre0038_1']::text[]`,
        'opt_item_single_pre0038_1',
      ],
      [
        'null scalar with non-null array',
        `ARRAY['opt_item_single_pre0038_1']::text[]`,
        null,
      ],
      [
        'mismatched element [1] mirror',
        `ARRAY['opt_item_single_pre0038_2', 'opt_item_single_pre0038_1']::text[]`,
        'opt_item_single_pre0038_1',
      ],
    ];

    for (const [label, arrayExpr, scalar] of badSelectedSqls) {
      await expect(
        client.query(
          `UPDATE responses
              SET selected_option_id = $1,
                  selected_option_ids = ${arrayExpr}
            WHERE attempt_id = $2 AND item_position = 0`,
          [scalar, ATTEMPT_ID]
        ),
        `responses should reject ${label}`
      ).rejects.toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'responses_selected_option_ids_chk',
      });

      await expect(
        client.query(
          `UPDATE attempt_outcome_items
              SET selected_option_id = $1::text,
                  selected_option_ids = ${arrayExpr},
                  selected_display_letter = CASE WHEN $1::text IS NULL THEN NULL ELSE 'A' END,
                  is_correct = FALSE
            WHERE attempt_id = $2 AND item_position = 0`,
          [scalar, ATTEMPT_ID]
        ),
        `attempt_outcome_items.selected_option_ids should reject ${label}`
      ).rejects.toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'attempt_outcome_items_selected_option_ids_chk',
      });
    }
  });

  it('keeps pre-0038 single-answer assessment runtime services working unchanged on the migrated database', async () => {
    await apply0038();

    const prevDbUrl = process.env.DATABASE_URL;
    const prevDbUnpooled = process.env.DATABASE_URL_UNPOOLED;
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    try {
      await closeDbPools();
      const pool = await getDbPool();
      clearImmutableReleaseCachesForTests(pool);
      setDeterministicShuffleForTests(true);
      setServerClock(createFixedClock('2026-12-30T12:00:00.000Z'));

      const started = await startAssessmentAttempt({
        learnerId: LEARNER_ID,
        formId: 'demof-tt-0038',
        action: 'start',
        examContext: { examCode: 'demo-f', releaseId: RELEASE_ID, namespace: NAMESPACE },
      });
      expect(started.ok).toBe(true);
      if (!started.ok) throw new Error(started.error);

      const attempt = await getAttemptForLearner(LEARNER_ID, started.attemptId);
      expect(attempt?.items).toHaveLength(1);

      const saved = await saveAttemptResponse({
        learnerId: LEARNER_ID,
        attemptId: started.attemptId,
        itemPosition: 0,
        selectedOptionId: 'opt_item_single_pre0038_1',
        flagged: false,
        sequenceRev: 1,
      });
      expect(saved.ok).toBe(true);

      const submitted = await submitAttempt({
        learnerId: LEARNER_ID,
        attemptId: started.attemptId,
      });
      expect(submitted.ok).toBe(true);

      const savedRow = await client.query<{
        selected_option_id: string | null;
        selected_option_ids: string[] | null;
      }>(
        `SELECT selected_option_id, selected_option_ids
           FROM responses
          WHERE attempt_id = $1 AND item_position = 0`,
        [started.attemptId]
      );
      expect(savedRow.rows).toEqual([
        { selected_option_id: 'opt_item_single_pre0038_1', selected_option_ids: null },
      ]);
    } finally {
      resetAllTestAdapters();
      await closeDbPools();
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
      if (prevDbUnpooled === undefined) delete process.env.DATABASE_URL_UNPOOLED;
      else process.env.DATABASE_URL_UNPOOLED = prevDbUnpooled;
    }
  });

  it.each([
    ['items', 'LOCK TABLE items IN ROW EXCLUSIVE MODE'],
    ['item_keys', 'LOCK TABLE item_keys IN ROW EXCLUSIVE MODE'],
    ['responses', 'LOCK TABLE responses IN ROW EXCLUSIVE MODE'],
    ['attempt_outcome_items', 'LOCK TABLE attempt_outcome_items IN ROW EXCLUSIVE MODE'],
  ])(
    'enforces 500ms lock_timeout when %s is busy, rolls back cleanly, and succeeds on retry',
    async (_table, holdLockSql) => {
      await blocker.query('BEGIN');
      await blocker.query(holdLockSql);

      const startedAt = Date.now();
      const err = await apply0038().then(
        () => null,
        (e: { code?: string }) => e
      );
      const elapsedMs = Date.now() - startedAt;
      await blocker.query('ROLLBACK');

      expect(err).not.toBeNull();
      expect(err?.code).toBe(LOCK_NOT_AVAILABLE);
      expect(elapsedMs).toBeGreaterThanOrEqual(400);
      expect(elapsedMs).toBeLessThan(2_500);

      // Zero partial additions: none of the 5 columns exist and 0038 is not recorded
      const remaining = await client.query<{ name: string }>(
        `SELECT table_name || '.' || column_name AS name
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND (
              (table_name = 'items' AND column_name = 'pick_count')
              OR (table_name = 'item_keys' AND column_name = 'correct_option_ids')
              OR (table_name = 'responses' AND column_name = 'selected_option_ids')
              OR (table_name = 'attempt_outcome_items' AND column_name IN ('correct_option_ids', 'selected_option_ids'))
            )
          UNION ALL
         SELECT version AS name
           FROM schema_migrations
          WHERE version = $1`,
        [MIGRATION_0038]
      );
      expect(remaining.rows).toEqual([]);

      // Retry after blocker releases succeeds cleanly
      const retry = await apply0038();
      expect(retry.applied).toEqual([MIGRATION_0038]);
    }
  );
});
