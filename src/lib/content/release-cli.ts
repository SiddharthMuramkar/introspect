import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { createUnpooledPool } from '@/lib/db/pool';
import type { GoldenRetrievalQuery } from '@/lib/pinecone/golden-queries';
import type { PineconeTestAdapter } from '@/lib/testing/adapters';
import {
  ContentValidationError,
  assertRelativePathHasNoEscape,
  loadContentRelease,
} from './loader';
import {
  ReleaseGateError,
  evaluateReleaseGates,
  loadPersistedReleaseForGates,
  type ItemHashFidelity,
  type PersistedSampleFingerprintsBinding,
} from './qa/release-gates';
import {
  computeSampleFingerprintsReleaseBinding,
  loadSampleFingerprintsFile,
  validateCanonicalSampleFingerprints,
  type SampleQuestionFingerprint,
} from './qa/fingerprints';
import {
  formatSafeAggregateDraftPrMarkdown,
  formatSafeAggregateReleaseGatesMarkdown,
  toSafeAggregateDraftPrReport,
  toSafeAggregateReleaseGatesReport,
} from './qa/safe-aggregate';
import {
  formatDraftPrQaMarkdown,
  formatReleaseGatesMarkdown,
  type DraftPrQaReport,
  type ReleaseGatesReport,
} from './qa/types';
import { resolveSampleFingerprints, validateContentRelease } from './qa/validator';
import type {
  ExamWordEntryDocument,
  GuideDifferenceEntryDocument,
  MockExamItemDocument,
  SourceRefInput,
  TopicTestItemDocument,
} from './schemas';
import {
  readStoredStepSourceSummaries,
  selectStepSources,
  storeStepSources,
  summarizeStepSources,
  type SelectedStepSources,
  type StepSourceSummary,
} from './step-sources';

export { ReleaseGateError } from './qa/release-gates';

const RELEASE_PUBLISH_LOCK_NAMESPACE = 84290261;

export class ReleaseConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseConflictError';
  }
}

export class UnregisteredReleasePairError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnregisteredReleasePairError';
  }
}

export interface ReleasePairPointer {
  contentReleaseId: string;
  pineconeNamespace: string;
}

export interface PublishReleaseOptions {
  dir: string;
  privateDir?: string;
  releaseId: string;
  namespace: string;
  actor?: string;
  databaseUrl?: string;
  requireApprovals?: boolean;
  /**
   * Release gate enforcement profile:
   * - 'full_course': enforces ALL Draft PR + Release-Blocking Gates 1, 2, 3 unconditionally.
   * - 'fixture_slice': dev/test smoke mode for Milestone 1 subset fixtures (forbidden in production).
   * When omitted programmatically, defaults to 'full_course' for syllabus_scope='full' and
   * 'fixture_slice' for syllabus_scope='subset'. CLI `publish` enforces 'full_course' by default!
   */
  releaseProfile?: 'full_course' | 'fixture_slice';
  fingerprintsFile?: string;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  pineconeAdapter?: PineconeTestAdapter;
  goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
  enforceLatencyGate?: boolean;
  /**
   * Choose and store the sources of every Step, which takes one search per Step. A full Course
   * always does. A `fixture_slice` release does only when this is set.
   */
  withStepSources?: boolean;
}

export interface PublishReleaseResult {
  ok: true;
  idempotentReplay: boolean;
  releaseId: string;
  versionLabel: string;
  manifestHash: string;
  pineconeNamespace: string;
  releaseProfile: 'full_course' | 'fixture_slice';
  gateReport?: ReleaseGatesReport;
  counts: {
    examDomains: number;
    taskStatements: number;
    topics: number;
    lessons: number;
    lessonAssets: number;
    topicTests: number;
    mockExams: number;
    scenarios: number;
    items: number;
    approvals: number;
  };
}

export interface ActivateReleaseOptions {
  releaseId: string;
  namespace: string;
  actor?: string;
  reason?: string;
  databaseUrl?: string;
  releaseProfile?: 'full_course' | 'fixture_slice';
  fingerprintsFile?: string;
  privateDir?: string;
  pineconeAdapter?: PineconeTestAdapter;
  goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  enforceLatencyGate?: boolean;
}

export interface ActivateReleaseResult {
  ok: true;
  action: 'activate';
  active: ReleasePairPointer;
  previous: ReleasePairPointer | null;
  releaseProfile: 'full_course' | 'fixture_slice';
  gateReport?: ReleaseGatesReport;
}

export interface RollbackReleaseOptions {
  toReleaseId?: string;
  namespace?: string;
  actor?: string;
  reason?: string;
  databaseUrl?: string;
}

export interface RollbackReleaseResult {
  ok: true;
  action: 'rollback';
  active: ReleasePairPointer;
  previous: ReleasePairPointer;
}

export interface ReleaseStatusResult {
  ok: true;
  active: {
    contentReleaseId: string;
    pineconeNamespace: string;
    activatedBy: string | null;
    activatedAt: string;
  } | null;
  releases: Array<{
    id: string;
    versionLabel: string;
    manifestHash: string;
    status: string;
    createdBy: string | null;
    publishedAt: string;
    namespaces: string[];
  }>;
  history: Array<{
    id: number;
    action: 'activate' | 'rollback';
    contentReleaseId: string;
    pineconeNamespace: string;
    actor: string | null;
    reason: string | null;
    createdAt: string;
  }>;
}

/**
 * Resolves the direct unpooled Postgres connection string for Release CLI operations.
 * NEVER falls back to pooled runtime DATABASE_URL.
 */
function resolveUnpooledConnectionString(override?: string): string {
  const url = override ?? process.env.DATABASE_URL_UNPOOLED ?? process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL_UNPOOLED is not set (Release CLI requires a direct unpooled Postgres connection, --database-url, or TEST_DATABASE_URL; pooled DATABASE_URL is never used)'
    );
  }
  return url;
}

const MAX_COMPACT_ROWS = 1000;
const MAX_JSONB_ROWS = 250;

function chunkRows<T>(rows: ReadonlyArray<T>, chunkSize: number): Array<ReadonlyArray<T>> {
  const chunks: Array<ReadonlyArray<T>> = [];
  for (let i = 0; i < rows.length; i += chunkSize) {
    chunks.push(rows.slice(i, i + chunkSize));
  }
  return chunks;
}

function buildItemHashFidelity(
  item: TopicTestItemDocument | MockExamItemDocument
): ItemHashFidelity {
  const fidelity: ItemHashFidelity = {};
  if (item.slot_id === null) {
    fidelity.slot_id_explicit_null = true;
  }
  if (item.supersedes?.confirmed_at !== undefined) {
    fidelity.supersedes_confirmed_at_raw = item.supersedes.confirmed_at;
  }
  const omittedFlawOptionIds = item.options
    .filter((o) => o.distractor_flaw_type === undefined)
    .map((o) => o.option_id);
  if (omittedFlawOptionIds.length > 0) {
    fidelity.omitted_flaw_option_ids = omittedFlawOptionIds;
  }
  if (item.teaching_steps !== undefined) {
    fidelity.teaching_steps_present = true;
  }
  return fidelity;
}

async function runPoolTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error; surface original failure
    }
    throw err;
  } finally {
    client.release();
  }
}

async function withUnpooledTransaction<T>(
  databaseUrl: string | undefined,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const conn = resolveUnpooledConnectionString(databaseUrl);
  const pool: Pool = await createUnpooledPool(conn);
  try {
    return await runPoolTransaction(pool, fn);
  } finally {
    await pool.end();
  }
}

interface SourceRefRow {
  ownerType: 'lesson' | 'lesson_asset' | 'scenario';
  ownerId: string;
  refType: SourceRefInput['ref_type'];
  refValue: string;
  scopeConstraint: SourceRefInput['scope_constraint'];
  displayOrder: number;
}

interface AssessmentFormRow {
  formId: string;
  formKind: 'topic_test' | 'mock_exam';
  stableFormId: string;
  topicId: string | null;
  afterLessonId: string | null;
  title: string;
  slug: string;
  timeLimitSeconds: number | null;
  displayOrder: number;
  formRole: 'end_of_topic' | 'mid_topic' | 'mock';
  description: string;
}

interface ScenarioRow {
  scenarioId: string;
  formId: string;
  archetype: string;
  title: string;
  bodyMarkdown: string;
  artifactsJson: string;
  displayOrder: number;
}

interface GradedItemBatchRow {
  itemKind: 'topic_test' | 'mock_exam';
  item: TopicTestItemDocument | MockExamItemDocument;
  itemHash: string;
  formId: string;
  scenarioId: string | null;
  formDisplayOrder: number;
}

async function batchInsertExamDomains(
  client: PoolClient,
  releaseId: string,
  courseId: string,
  rows: ReadonlyArray<{
    domain_id: string;
    title: string;
    weight_percent: number;
    display_order: number;
  }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO exam_domains (
         content_release_id, domain_id, course_id, title, weight_percent, display_order
       )
       SELECT $1::text, u.domain_id, $2::text, u.title, u.weight_percent, u.display_order
         FROM unnest($3::text[], $4::text[], $5::int4[], $6::int4[])
           AS u(domain_id, title, weight_percent, display_order)`,
      [
        releaseId,
        courseId,
        chunk.map((r) => r.domain_id),
        chunk.map((r) => r.title),
        chunk.map((r) => r.weight_percent),
        chunk.map((r) => r.display_order),
      ]
    );
  }
}

async function batchInsertTaskStatements(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<{
    task_statement_id: string;
    domain_id: string;
    title: string;
    description: string;
    exam_guide_version: string;
    is_v1_2_addition: boolean;
    display_order: number;
  }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description,
         exam_guide_version, is_v1_2_addition, display_order
       )
       SELECT $1::text, u.task_statement_id, u.domain_id, u.title, u.description,
              u.exam_guide_version, u.is_v1_2_addition, u.display_order
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::bool[], $8::int4[]
         ) AS u(
           task_statement_id, domain_id, title, description,
           exam_guide_version, is_v1_2_addition, display_order
         )`,
      [
        releaseId,
        chunk.map((r) => r.task_statement_id),
        chunk.map((r) => r.domain_id),
        chunk.map((r) => r.title),
        chunk.map((r) => r.description),
        chunk.map((r) => r.exam_guide_version),
        chunk.map((r) => r.is_v1_2_addition),
        chunk.map((r) => r.display_order),
      ]
    );
  }
}

async function batchInsertTopics(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<{
    topic_id: string;
    domain_id: string;
    title: string;
    summary: string;
    display_order: number;
  }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO topics (
         content_release_id, topic_id, domain_id, title, summary, display_order
       )
       SELECT $1::text, u.topic_id, u.domain_id, u.title, u.summary, u.display_order
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int4[])
           AS u(topic_id, domain_id, title, summary, display_order)`,
      [
        releaseId,
        chunk.map((r) => r.topic_id),
        chunk.map((r) => r.domain_id),
        chunk.map((r) => r.title),
        chunk.map((r) => r.summary),
        chunk.map((r) => r.display_order),
      ]
    );
  }
}

async function batchInsertTopicTaskStatements(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<{ topicId: string; taskStatementId: string; displayOrder: number }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO topic_task_statements (
         content_release_id, topic_id, task_statement_id, display_order
       )
       SELECT $1::text, u.topic_id, u.task_statement_id, u.display_order
         FROM unnest($2::text[], $3::text[], $4::int4[])
           AS u(topic_id, task_statement_id, display_order)`,
      [
        releaseId,
        chunk.map((r) => r.topicId),
        chunk.map((r) => r.taskStatementId),
        chunk.map((r) => r.displayOrder),
      ]
    );
  }
}

async function batchInsertLessons(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<{
    lessonId: string;
    topicId: string;
    title: string;
    slug: string;
    displayOrder: number;
    isLab: boolean;
    blueprintJson: string;
    contentSha256: string;
  }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_JSONB_ROWS)) {
    await client.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug,
         display_order, is_lab, blueprint_json, content_sha256
       )
       SELECT $1::text, u.lesson_id, u.topic_id, u.title, u.slug,
              u.display_order, u.is_lab, u.blueprint_json::jsonb, u.content_sha256
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[],
           $6::int4[], $7::bool[], $8::text[], $9::text[]
         ) AS u(
           lesson_id, topic_id, title, slug,
           display_order, is_lab, blueprint_json, content_sha256
         )`,
      [
        releaseId,
        chunk.map((r) => r.lessonId),
        chunk.map((r) => r.topicId),
        chunk.map((r) => r.title),
        chunk.map((r) => r.slug),
        chunk.map((r) => r.displayOrder),
        chunk.map((r) => r.isLab),
        chunk.map((r) => r.blueprintJson),
        chunk.map((r) => r.contentSha256),
      ]
    );
  }
}

async function batchInsertLessonAssets(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<{
    assetId: string;
    lessonId: string;
    widgetKind: string;
    title: string;
    assetJson: string;
    contentSha256: string;
    displayOrder: number;
  }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_JSONB_ROWS)) {
    await client.query(
      `INSERT INTO lesson_assets (
         content_release_id, asset_id, lesson_id, widget_kind, title,
         asset_json, content_sha256, display_order
       )
       SELECT $1::text, u.asset_id, u.lesson_id, u.widget_kind, u.title,
              u.asset_json::jsonb, u.content_sha256, u.display_order
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::text[], $8::int4[]
         ) AS u(
           asset_id, lesson_id, widget_kind, title,
           asset_json, content_sha256, display_order
         )`,
      [
        releaseId,
        chunk.map((r) => r.assetId),
        chunk.map((r) => r.lessonId),
        chunk.map((r) => r.widgetKind),
        chunk.map((r) => r.title),
        chunk.map((r) => r.assetJson),
        chunk.map((r) => r.contentSha256),
        chunk.map((r) => r.displayOrder),
      ]
    );
  }
}

async function batchInsertAssessmentForms(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<AssessmentFormRow>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, form_kind, stable_form_id, topic_id,
         after_lesson_id, title, slug, time_limit_seconds, display_order, form_role, description
       )
       SELECT $1::text, u.form_id, u.form_kind, u.stable_form_id, u.topic_id,
              u.after_lesson_id, u.title, u.slug, u.time_limit_seconds, u.display_order, u.form_role, u.description
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
           $7::text[], $8::text[], $9::int4[], $10::int4[], $11::text[], $12::text[]
         ) AS u(
           form_id, form_kind, stable_form_id, topic_id, after_lesson_id,
           title, slug, time_limit_seconds, display_order, form_role, description
         )`,
      [
        releaseId,
        chunk.map((r) => r.formId),
        chunk.map((r) => r.formKind),
        chunk.map((r) => r.stableFormId),
        chunk.map((r) => r.topicId ?? null),
        chunk.map((r) => r.afterLessonId ?? null),
        chunk.map((r) => r.title),
        chunk.map((r) => r.slug),
        chunk.map((r) => r.timeLimitSeconds ?? null),
        chunk.map((r) => r.displayOrder),
        chunk.map((r) => r.formRole),
        chunk.map((r) => r.description),
      ]
    );
  }
}

async function batchInsertScenarios(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<ScenarioRow>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_JSONB_ROWS)) {
    await client.query(
      `INSERT INTO scenarios (
         content_release_id, scenario_id, form_id, archetype, title,
         body_markdown, artifacts_json, display_order
       )
       SELECT $1::text, u.scenario_id, u.form_id, u.archetype, u.title,
              u.body_markdown, u.artifacts_json::jsonb, u.display_order
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::text[], $8::int4[]
         ) AS u(
           scenario_id, form_id, archetype, title,
           body_markdown, artifacts_json, display_order
         )`,
      [
        releaseId,
        chunk.map((r) => r.scenarioId),
        chunk.map((r) => r.formId),
        chunk.map((r) => r.archetype),
        chunk.map((r) => r.title),
        chunk.map((r) => r.bodyMarkdown),
        chunk.map((r) => r.artifactsJson),
        chunk.map((r) => r.displayOrder),
      ]
    );
  }
}

async function batchInsertSourceRefs(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<SourceRefRow>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO source_refs (
         content_release_id, owner_type, owner_id, ref_type, ref_value, scope_constraint, display_order
       )
       SELECT $1::text, u.owner_type, u.owner_id, u.ref_type, u.ref_value, u.scope_constraint, u.display_order
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int4[]
         ) AS u(owner_type, owner_id, ref_type, ref_value, scope_constraint, display_order)
       ON CONFLICT (content_release_id, owner_type, owner_id, ref_type, ref_value) DO NOTHING`,
      [
        releaseId,
        chunk.map((r) => r.ownerType),
        chunk.map((r) => r.ownerId),
        chunk.map((r) => r.refType),
        chunk.map((r) => r.refValue),
        chunk.map((r) => r.scopeConstraint),
        chunk.map((r) => r.displayOrder),
      ]
    );
  }
}

async function batchInsertGradedItems(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<GradedItemBatchRow>
): Promise<void> {
  // 1. items (all JSONB columns + secondary_task_statement_ids passed as $n::text[] of JSON.stringify)
  for (const chunk of chunkRows(rows, MAX_JSONB_ROWS)) {
    await client.query(
      `INSERT INTO items (
         content_release_id,
         item_id,
         content_version,
         content_sha256,
         item_kind,
         slot_id,
         supersedes_item_id,
         supersedes_reason,
         supersedes_confirmed_by,
         supersedes_confirmed_at,
         supersedes_notes,
         primary_task_statement_id,
         secondary_task_statement_ids,
         difficulty,
         stem_markdown,
         source_refs_json,
         teaching_steps_json,
         status,
         hash_fidelity_json
       )
       SELECT $1::text,
              u.item_id,
              u.content_version,
              u.content_sha256,
              u.item_kind,
              u.slot_id,
              u.supersedes_item_id,
              u.supersedes_reason,
              u.supersedes_confirmed_by,
              u.supersedes_confirmed_at,
              u.supersedes_notes,
              u.primary_task_statement_id,
              COALESCE(ARRAY(SELECT jsonb_array_elements_text(u.secondary_task_statement_ids_json::jsonb)), '{}'::text[]),
              u.difficulty,
              u.stem_markdown,
              u.source_refs_json::jsonb,
              u.teaching_steps_json::jsonb,
              u.status,
              u.hash_fidelity_json::jsonb
         FROM unnest(
           $2::text[], $3::int4[], $4::text[], $5::text[], $6::text[],
           $7::text[], $8::text[], $9::text[], $10::timestamptz[], $11::text[],
           $12::text[], $13::text[], $14::text[], $15::text[], $16::text[],
           $17::text[], $18::text[], $19::text[]
         ) AS u(
           item_id, content_version, content_sha256, item_kind, slot_id,
           supersedes_item_id, supersedes_reason, supersedes_confirmed_by,
           supersedes_confirmed_at, supersedes_notes,
           primary_task_statement_id, secondary_task_statement_ids_json,
           difficulty, stem_markdown, source_refs_json, teaching_steps_json,
           status, hash_fidelity_json
         )`,
      [
        releaseId,
        chunk.map((r) => r.item.item_id),
        chunk.map((r) => r.item.content_version),
        chunk.map((r) => r.itemHash),
        chunk.map((r) => r.itemKind),
        chunk.map((r) => r.item.slot_id ?? null),
        chunk.map((r) => r.item.supersedes?.item_id ?? null),
        chunk.map((r) => r.item.supersedes?.reason ?? null),
        chunk.map((r) => r.item.supersedes?.confirmed_by ?? null),
        chunk.map((r) => r.item.supersedes?.confirmed_at ?? null),
        chunk.map((r) => r.item.supersedes?.notes ?? null),
        chunk.map((r) => r.item.primary_task_statement_id),
        chunk.map((r) => JSON.stringify(r.item.secondary_task_statement_ids)),
        chunk.map((r) => r.item.difficulty),
        chunk.map((r) => r.item.stem_markdown),
        chunk.map((r) => JSON.stringify(r.item.source_refs)),
        chunk.map((r) => JSON.stringify(r.item.teaching_steps ?? [])),
        chunk.map((r) => r.item.status),
        chunk.map((r) => JSON.stringify(buildItemHashFidelity(r.item))),
      ]
    );
  }

  // 2. form_items
  for (const chunk of chunkRows(rows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO form_items (
         content_release_id, form_id, scenario_id, item_id, display_order
       )
       SELECT $1::text, u.form_id, u.scenario_id, u.item_id, u.display_order
         FROM unnest($2::text[], $3::text[], $4::text[], $5::int4[])
           AS u(form_id, scenario_id, item_id, display_order)`,
      [
        releaseId,
        chunk.map((r) => r.formId),
        chunk.map((r) => r.scenarioId ?? null),
        chunk.map((r) => r.item.item_id),
        chunk.map((r) => r.formDisplayOrder),
      ]
    );
  }

  // 3. item_options (ALL chunks MUST finish BEFORE item_keys due to composite FK!)
  const optionRows: Array<{
    itemId: string;
    optionId: string;
    textMarkdown: string;
    distractorFlawType: string | null;
    displayOrder: number;
  }> = [];
  for (const r of rows) {
    for (let i = 0; i < r.item.options.length; i++) {
      const opt = r.item.options[i];
      optionRows.push({
        itemId: r.item.item_id,
        optionId: opt.option_id,
        textMarkdown: opt.text_markdown,
        distractorFlawType: opt.distractor_flaw_type ?? null,
        displayOrder: i + 1,
      });
    }
  }
  for (const chunk of chunkRows(optionRows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO item_options (
         content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
       )
       SELECT $1::text, u.item_id, u.option_id, u.text_markdown, u.distractor_flaw_type, u.display_order
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::int4[])
           AS u(item_id, option_id, text_markdown, distractor_flaw_type, display_order)`,
      [
        releaseId,
        chunk.map((o) => o.itemId),
        chunk.map((o) => o.optionId),
        chunk.map((o) => o.textMarkdown),
        chunk.map((o) => o.distractorFlawType),
        chunk.map((o) => o.displayOrder),
      ]
    );
  }

  // 4. item_keys (strictly AFTER all item_options chunks complete)
  for (const chunk of chunkRows(rows, MAX_JSONB_ROWS)) {
    await client.query(
      `INSERT INTO item_keys (
         content_release_id,
         item_id,
         correct_option_id,
         per_option_rationales_json,
         explanation_summary,
         grading_source_refs_json
       )
       SELECT $1::text,
              u.item_id,
              u.correct_option_id,
              u.per_option_rationales_json::jsonb,
              u.explanation_summary,
              u.grading_source_refs_json::jsonb
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
           AS u(
             item_id, correct_option_id, per_option_rationales_json,
             explanation_summary, grading_source_refs_json
           )`,
      [
        releaseId,
        chunk.map((r) => r.item.item_id),
        chunk.map((r) => r.item.answer_key.correct_option_id),
        chunk.map((r) => JSON.stringify(r.item.answer_key.per_option_rationales)),
        chunk.map((r) => r.item.answer_key.explanation_summary),
        chunk.map((r) => JSON.stringify(r.item.answer_key.grading_source_refs)),
      ]
    );
  }
}

async function batchInsertGuideDifferences(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<GuideDifferenceEntryDocument>
): Promise<void> {
  if (rows.length === 0) return;
  const indexed = rows.map((row, idx) => ({ row, displayOrder: idx }));
  for (const chunk of chunkRows(indexed, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO guide_differences (
         content_release_id, diff_id, domain_id, exam_objective,
         situation, exam_guide_says, today_says,
         lesson_id, lesson_title, beat_id, step_number,
         doc_title, doc_url, doc_slug, checked_date, display_order
       )
       SELECT $1::text,
              u.diff_id, u.domain_id, u.exam_objective,
              u.situation, u.exam_guide_says, u.today_says,
              u.lesson_id, u.lesson_title, u.beat_id, u.step_number,
              u.doc_title, u.doc_url, u.doc_slug, u.checked_date, u.display_order
         FROM unnest(
           $2::text[], $3::text[], $4::text[],
           $5::text[], $6::text[], $7::text[],
           $8::text[], $9::text[], $10::text[], $11::int4[],
           $12::text[], $13::text[], $14::text[], $15::date[], $16::int4[]
         ) AS u(
           diff_id, domain_id, exam_objective,
           situation, exam_guide_says, today_says,
           lesson_id, lesson_title, beat_id, step_number,
           doc_title, doc_url, doc_slug, checked_date, display_order
         )`,
      [
        releaseId,
        chunk.map((c) => c.row.id),
        chunk.map((c) => c.row.domain_id),
        chunk.map((c) => c.row.exam_objective),
        chunk.map((c) => c.row.situation),
        chunk.map((c) => c.row.exam_guide_says),
        chunk.map((c) => c.row.today_says),
        chunk.map((c) => c.row.lesson_id),
        chunk.map((c) => c.row.lesson_title),
        chunk.map((c) => c.row.beat_id),
        chunk.map((c) => c.row.step_number),
        chunk.map((c) => c.row.doc_title),
        chunk.map((c) => c.row.doc_url),
        chunk.map((c) => c.row.doc_slug),
        chunk.map((c) => c.row.checked_date),
        chunk.map((c) => c.displayOrder),
      ]
    );
  }
}

async function batchInsertExamWords(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<ExamWordEntryDocument>
): Promise<void> {
  if (rows.length === 0) return;
  const indexed = rows.map((row, idx) => ({ row, displayOrder: idx }));
  for (const chunk of chunkRows(indexed, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO exam_words (
         content_release_id, word_id, word, plain_sentence, web_dev_comparison,
         lesson_id, lesson_title, beat_id, step_number, doc_url, display_order
       )
       SELECT $1::text,
              u.word_id, u.word, u.plain_sentence, u.web_dev_comparison,
              u.lesson_id, u.lesson_title, u.beat_id, u.step_number, u.doc_url, u.display_order
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::text[], $8::text[], $9::int4[], $10::text[], $11::int4[]
         ) AS u(
           word_id, word, plain_sentence, web_dev_comparison,
           lesson_id, lesson_title, beat_id, step_number, doc_url, display_order
         )`,
      [
        releaseId,
        chunk.map((c) => c.row.id),
        chunk.map((c) => c.row.word),
        chunk.map((c) => c.row.plain_sentence),
        chunk.map((c) => c.row.web_dev_comparison ?? null),
        chunk.map((c) => c.row.lesson_id),
        chunk.map((c) => c.row.lesson_title),
        chunk.map((c) => c.row.beat_id),
        chunk.map((c) => c.row.step_number),
        chunk.map((c) => c.row.doc_url),
        chunk.map((c) => c.displayOrder),
      ]
    );
  }
}

async function batchInsertItemGuideDifferences(
  client: PoolClient,
  releaseId: string,
  mapping: Readonly<Record<string, string>>
): Promise<void> {
  const entries = Object.entries(mapping);
  if (entries.length === 0) return;
  for (const chunk of chunkRows(entries, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO item_guide_differences (content_release_id, item_id, diff_id)
       SELECT $1::text, u.item_id, u.diff_id
         FROM unnest($2::text[], $3::text[]) AS u(item_id, diff_id)`,
      [
        releaseId,
        chunk.map(([itemId]) => itemId),
        chunk.map(([, diffId]) => diffId),
      ]
    );
  }
}

async function batchInsertContentApprovals(
  client: PoolClient,
  releaseId: string,
  rows: ReadonlyArray<{
    target_type: string;
    target_id: string;
    content_sha256: string;
    approved_by: string;
    approved_at: string;
    adjudications: unknown[];
  }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_JSONB_ROWS)) {
    await client.query(
      `INSERT INTO content_approvals (
         content_release_id, target_type, target_id, content_sha256,
         approved_by, approved_at, adjudications_json
       )
       SELECT $1::text, u.target_type, u.target_id, u.content_sha256,
              u.approved_by, u.approved_at, u.adjudications_json::jsonb
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[], $7::text[])
           AS u(target_type, target_id, content_sha256, approved_by, approved_at, adjudications_json)`,
      [
        releaseId,
        chunk.map((a) => a.target_type),
        chunk.map((a) => a.target_id),
        chunk.map((a) => a.content_sha256),
        chunk.map((a) => a.approved_by),
        chunk.map((a) => a.approved_at),
        chunk.map((a) => JSON.stringify(a.adjudications)),
      ]
    );
  }
}

function isProductionEnvironment(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
}

function assertFixtureProfileAllowedInEnv(profile: 'full_course' | 'fixture_slice'): void {
  if (profile === 'fixture_slice' && isProductionEnvironment()) {
    throw new Error(
      'Partial fixture mode (--allow-partial-fixture / releaseProfile="fixture_slice") is strictly forbidden in production environments.'
    );
  }
}

function makePrerequisiteFailureReport(params: {
  namespace: string;
  releaseProfile: 'full_course' | 'fixture_slice';
  code: string;
  message: string;
}): ReleaseGatesReport {
  return {
    ok: false,
    evaluatedAt: new Date().toISOString(),
    releaseProfile: params.releaseProfile,
    namespace: params.namespace,
    gates: {
      privatePrerequisites: {
        passed: false,
        blockerCount: 1,
        sampleFingerprintsChecked: 0,
      },
      draftPrQa: { passed: true, blockerCount: 0, warningCount: 0 },
      inventoryAndSplits: { passed: true, blockerCount: 0 },
      approvalsAndAdjudications: { passed: true, blockerCount: 0 },
      pineconeAnchorsAndEval: {
        passed: true,
        blockerCount: 0,
        checkedSourceRefs: 0,
        unresolvedRefs: 0,
      },
    },
    blockers: [
      {
        code: params.code,
        severity: 'blocker',
        category: 'private_prerequisites',
        message: params.message,
      },
    ],
    warnings: [],
  };
}

async function resolveContainedActivateFingerprintsFile(
  filePath: string,
  privateDir?: string
): Promise<SampleQuestionFingerprint[]> {
  assertRelativePathHasNoEscape(filePath, '--fingerprints-file');
  const resolved = path.resolve(filePath);
  const allowedRoots = privateDir ? [path.resolve(privateDir)] : [process.cwd()];
  let realTarget: string;
  try {
    realTarget = await fs.realpath(resolved);
  } catch (err) {
    throw new ContentValidationError(
      `Sample fingerprints file not found or unresolvable: ${filePath} (${
        err instanceof Error ? err.message : String(err)
      })`
    );
  }

  let contained = false;
  for (const root of allowedRoots) {
    try {
      const realRoot = await fs.realpath(root);
      const rel = path.relative(realRoot, realTarget);
      if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
        contained = true;
        break;
      }
    } catch {
      // try next allowed root
    }
  }
  if (!contained) {
    throw new ContentValidationError(
      `Path containment violation for --fingerprints-file: "${filePath}" resolves outside allowed root`
    );
  }
  return loadSampleFingerprintsFile(realTarget);
}

/**
 * Validates all YAML files, runs Draft PR QA + Release-Blocking Gates (Gates 0, 1, 2, 3),
 * and publishes the full Course + Assessment Bank + Approvals release atomically inside
 * a single Postgres transaction. Re-publishing the exact same (release_id, manifest_hash)
 * is a 100% idempotent no-op with zero duplicate rows.
 */
export async function publishRelease(
  options: PublishReleaseOptions
): Promise<PublishReleaseResult> {
  const releaseId = options.releaseId.trim();
  const namespace = options.namespace.trim();
  if (!releaseId) throw new Error('--release-id is required');
  if (!namespace) throw new Error('--namespace is required');

  if (options.releaseProfile) {
    assertFixtureProfileAllowedInEnv(options.releaseProfile);
  }

  if (options.privateDir) {
    assertRelativePathHasNoEscape(options.privateDir, '--private-dir');
    let statOk = false;
    try {
      const stat = await fs.stat(path.resolve(options.privateDir));
      statOk = stat.isDirectory();
    } catch {
      statOk = false;
    }
    if (!statOk) {
      throw new ReleaseGateError(
        makePrerequisiteFailureReport({
          namespace,
          releaseProfile: options.releaseProfile ?? 'full_course',
          code: 'GATE0_MISSING_PRIVATE_GRADED_BANK',
          message: `Private graded-content directory does not exist: "${options.privateDir}"`,
        })
      );
    }
  }

  // Load with requireApprovals=false first so full-course Release Gate 2 produces structured
  // ReleaseGateError diagnostics (while fixture_slice enforces exact approvals as before).
  let loaded: Awaited<ReturnType<typeof loadContentRelease>>;
  try {
    loaded = await loadContentRelease({
      dir: options.dir,
      privateDir: options.privateDir,
      requireApprovals: false,
    });
  } catch (err) {
    if (
      err instanceof ContentValidationError &&
      /private-dir|private content file not found|private path/i.test(err.message)
    ) {
      throw new ReleaseGateError(
        makePrerequisiteFailureReport({
          namespace,
          releaseProfile: options.releaseProfile ?? 'full_course',
          code: 'GATE0_MISSING_PRIVATE_GRADED_BANK',
          message: err.message,
        })
      );
    }
    throw err;
  }

  const effectiveProfile: 'full_course' | 'fixture_slice' =
    options.releaseProfile ??
    (loaded.syllabus.syllabus_scope === 'full' ? 'full_course' : 'fixture_slice');

  assertFixtureProfileAllowedInEnv(effectiveProfile);

  let sampleFingerprints: SampleQuestionFingerprint[];
  try {
    sampleFingerprints = await resolveSampleFingerprints({
      publicDir: path.resolve(options.dir),
      privateDir: options.privateDir ? path.resolve(options.privateDir) : undefined,
      fingerprintsFile: options.fingerprintsFile,
      manifestFingerprints: loaded.manifest.fingerprints,
      sampleFingerprints: options.sampleFingerprints,
    });
  } catch (err) {
    if (effectiveProfile === 'full_course') {
      throw new ReleaseGateError(
        makePrerequisiteFailureReport({
          namespace,
          releaseProfile: effectiveProfile,
          code: 'GATE0_MISSING_SAMPLE_FINGERPRINTS',
          message: err instanceof Error ? err.message : String(err),
        })
      );
    }
    throw err;
  }

  const canonicalFpValidation = validateCanonicalSampleFingerprints(sampleFingerprints);
  const sampleFingerprintsBinding =
    canonicalFpValidation.ok && canonicalFpValidation.digestSha256
      ? {
          sample_fingerprints_checked: canonicalFpValidation.distinctCount,
          sample_fingerprints_digest_sha256: canonicalFpValidation.digestSha256,
          sample_fingerprints_bound_manifest_hash: loaded.manifestHash,
          sample_fingerprints_binding_sha256: computeSampleFingerprintsReleaseBinding(
            loaded.manifestHash,
            canonicalFpValidation.digestSha256,
            canonicalFpValidation.distinctCount
          ),
        }
      : {
          sample_fingerprints_checked: canonicalFpValidation.distinctCount,
          sample_fingerprints_digest_sha256: null,
          sample_fingerprints_bound_manifest_hash: null,
          sample_fingerprints_binding_sha256: null,
        };

  let stepSources: SelectedStepSources[] | null = null;
  const gateReport = await evaluateReleaseGates({
    loaded,
    namespace,
    releaseProfile: effectiveProfile,
    publicDir: path.resolve(options.dir),
    privateDir: options.privateDir ? path.resolve(options.privateDir) : undefined,
    sampleFingerprints,
    pineconeAdapter: options.pineconeAdapter,
    goldenQueries: options.goldenQueries,
    enforceLatencyGate: options.enforceLatencyGate,
    ...((effectiveProfile === 'full_course' || options.withStepSources) && {
      stepSources: async (index) => {
        stepSources = await selectStepSources(loaded.lessons.map((l) => l.lesson), namespace, index);
        return summarizeStepSources(stepSources);
      },
    }),
  });

  if (!gateReport.ok) {
    if (effectiveProfile === 'fixture_slice' && options.requireApprovals === false) {
      const nonApprovalBlockers = gateReport.blockers.filter((b) => b.category !== 'approvals');
      if (nonApprovalBlockers.length > 0) {
        throw new ReleaseGateError({ ...gateReport, blockers: nonApprovalBlockers });
      }
    } else {
      throw new ReleaseGateError(gateReport);
    }
  }

  const totalAssets = loaded.lessons.reduce((sum, l) => sum + l.assets.length, 0);
  const totalScenarios = loaded.mockExams.reduce((sum, m) => sum + m.scenarios.length, 0);
  const counts = {
    examDomains: loaded.syllabus.exam_domains.length,
    taskStatements: loaded.syllabus.task_statements.length,
    topics: loaded.syllabus.topics.length,
    lessons: loaded.lessons.length,
    lessonAssets: totalAssets,
    topicTests: loaded.topicTests.length,
    mockExams: loaded.mockExams.length,
    scenarios: totalScenarios,
    items: loaded.itemHashes.size,
    approvals: loaded.approvals.length,
  };

  // Capture QA adjudication metadata (blind-solve & §17 boundary notes) inside manifest_json
  // so `activateRelease` can re-verify Gate 2 completely from Postgres with zero schema changes.
  const scenarioBoundaryNotes: Record<string, string> = {};
  const itemBoundaryNotes: Record<string, string> = {};
  for (const tt of loaded.topicTests) {
    for (const item of tt.items) {
      if (item.section_17_boundary_note) {
        itemBoundaryNotes[item.item_id] = item.section_17_boundary_note;
      }
    }
  }
  for (const mock of loaded.mockExams) {
    for (const scen of mock.scenarios) {
      if (scen.section_17_boundary_note) {
        scenarioBoundaryNotes[scen.scenario_id] = scen.section_17_boundary_note;
      }
      for (const item of scen.items) {
        if (item.section_17_boundary_note) {
          itemBoundaryNotes[item.item_id] = item.section_17_boundary_note;
        }
      }
    }
  }
  const approvalBlindSolve: Record<string, Record<string, unknown>> = {};
  const approvalApprovedAtRaw: Record<string, string> = {};
  for (const app of loaded.approvals) {
    const key = `${app.target_type}:${app.target_id}`;
    approvalApprovedAtRaw[key] = app.approved_at;
    if (
      app.blind_solve_status !== undefined ||
      app.blind_solver !== undefined ||
      app.blind_solved_at !== undefined ||
      app.blind_solve_selected_option_id !== undefined
    ) {
      approvalBlindSolve[key] = {
        ...(app.blind_solve_status ? { blind_solve_status: app.blind_solve_status } : {}),
        ...(app.blind_solver ? { blind_solver: app.blind_solver } : {}),
        ...(app.blind_solved_at ? { blind_solved_at: app.blind_solved_at } : {}),
        ...(app.blind_solve_selected_option_id
          ? { blind_solve_selected_option_id: app.blind_solve_selected_option_id }
          : {}),
      };
    }
  }

  const pairKey = { contentReleaseId: releaseId, pineconeNamespace: namespace };
  return withUnpooledTransaction(options.databaseUrl, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [
      RELEASE_PUBLISH_LOCK_NAMESPACE,
      releaseId,
    ]);

    const existingRes = await client.query<{
      id: string;
      manifest_hash: string;
      manifest_json: Record<string, unknown>;
    }>(
      `SELECT id, manifest_hash, manifest_json FROM content_releases WHERE id = $1 FOR UPDATE`,
      [releaseId]
    );

    if (existingRes.rows.length > 0) {
      const existingHash = existingRes.rows[0].manifest_hash;
      if (existingHash !== loaded.manifestHash) {
        throw new ReleaseConflictError(
          `Content release "${releaseId}" already exists with a different manifest_hash (existing=${existingHash}, attempted=${loaded.manifestHash}). Releases are append-only; publish under a new --release-id.`
        );
      }

      // F10: Atomically upgrade missing sample-fingerprint binding on full_course replay,
      // and reject conflicting non-null bindings!
      const rawExistingQaMeta = existingRes.rows[0].manifest_json?.qa_metadata;
      const existingQaMeta = (
        rawExistingQaMeta &&
        typeof rawExistingQaMeta === 'object' &&
        !Array.isArray(rawExistingQaMeta)
          ? rawExistingQaMeta
          : {}
      ) as Record<string, unknown>;
      const existingBinding =
        typeof existingQaMeta.sample_fingerprints_binding_sha256 === 'string'
          ? existingQaMeta.sample_fingerprints_binding_sha256
          : null;
      const newBinding = sampleFingerprintsBinding.sample_fingerprints_binding_sha256;

      if (existingBinding === null && newBinding !== null) {
        await client.query(
          `UPDATE content_releases
              SET manifest_json = jsonb_set(
                    manifest_json,
                    '{qa_metadata}',
                    (CASE
                       WHEN jsonb_typeof(manifest_json->'qa_metadata') = 'object'
                       THEN manifest_json->'qa_metadata'
                       ELSE '{}'::jsonb
                     END) || $2::jsonb,
                    true
                  )
            WHERE id = $1`,
          [releaseId, JSON.stringify(sampleFingerprintsBinding)]
        );
      } else if (
        existingBinding !== null &&
        newBinding !== null &&
        existingBinding !== newBinding
      ) {
        throw new ReleaseConflictError(
          `Content release "${releaseId}" already has an immutable sample_fingerprints_binding_sha256 (${existingBinding}) that conflicts with replay binding (${newBinding}).`
        );
      }

      // Idempotent replay: ensure release_pair exists without duplicating any content rows.
      await client.query(
        `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
         VALUES ($1, $2, $3)
         ON CONFLICT (content_release_id, pinecone_namespace) DO NOTHING`,
        [releaseId, namespace, loaded.manifest.corpus_version ?? null]
      );
      if (stepSources) await storeStepSources(client, pairKey, stepSources);

      return {
        ok: true,
        idempotentReplay: true,
        releaseId,
        versionLabel: loaded.manifest.version_label,
        manifestHash: loaded.manifestHash,
        pineconeNamespace: namespace,
        releaseProfile: effectiveProfile,
        gateReport,
        counts,
      };
    }

    // 1. Release control + coupled pair
    await client.query(
      `INSERT INTO content_releases (
         id, manifest_hash, version_label, status, manifest_json, created_by
       ) VALUES ($1, $2, $3, 'published', $4::jsonb, $5)`,
      [
        releaseId,
        loaded.manifestHash,
        loaded.manifest.version_label,
        JSON.stringify({
          ...loaded.manifest,
          published_namespace: namespace,
          counts,
          qa_metadata: {
            canonical_manifest_check_v1: true,
            // Published under the #104, #107 and #110 blockers, so activation
            // applies them too. Older releases lack this and only get warnings.
            content_checks_v1: true,
            // Activation then insists on a source for every Step (#154).
            ...(stepSources && { step_sources_v1: true }),
            ...sampleFingerprintsBinding,
            blind_solve_reviews: loaded.blindSolveReviews,
            approval_approved_at_raw: approvalApprovedAtRaw,
            approval_blind_solve: approvalBlindSolve,
            section_17_boundary_notes: {
              scenarios: scenarioBoundaryNotes,
              items: itemBoundaryNotes,
            },
          },
        }),
        options.actor ?? null,
      ]
    );

    await client.query(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES ($1, $2, $3)`,
      [releaseId, namespace, loaded.manifest.corpus_version ?? null]
    );

    const topicLearnerTitles: Record<string, string> = {};
    for (const topic of loaded.syllabus.topics) {
      if (topic.learner_title) {
        topicLearnerTitles[topic.topic_id] = topic.learner_title;
      }
    }

    // 2. Course + Exam Domains + Task Statements + Topics (chunked UNNEST in strict FK order)
    await client.query(
      `INSERT INTO courses (
         content_release_id, course_id, title, exam_code, exam_guide_version, summary,
         out_of_scope_rules_json, metadata_json
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
      [
        releaseId,
        loaded.syllabus.course_id,
        loaded.syllabus.title,
        loaded.syllabus.exam_code,
        loaded.syllabus.exam_guide_version,
        loaded.syllabus.summary,
        JSON.stringify(loaded.syllabus.out_of_scope_rules),
        JSON.stringify({
          syllabus_scope: loaded.syllabus.syllabus_scope,
          ...(Object.keys(topicLearnerTitles).length > 0
            ? { topic_learner_titles: topicLearnerTitles }
            : {}),
        }),
      ]
    );

    await batchInsertExamDomains(
      client,
      releaseId,
      loaded.syllabus.course_id,
      loaded.syllabus.exam_domains
    );
    await batchInsertTaskStatements(client, releaseId, loaded.syllabus.task_statements);
    await batchInsertTopics(client, releaseId, loaded.syllabus.topics);

    const topicTaskRows: Array<{
      topicId: string;
      taskStatementId: string;
      displayOrder: number;
    }> = [];
    for (const topic of loaded.syllabus.topics) {
      for (let i = 0; i < topic.task_statement_ids.length; i++) {
        topicTaskRows.push({
          topicId: topic.topic_id,
          taskStatementId: topic.task_statement_ids[i],
          displayOrder: i + 1,
        });
      }
    }
    await batchInsertTopicTaskStatements(client, releaseId, topicTaskRows);

    // 3. Collect Lessons, Widget Assets, Assessment Forms, Scenarios, Source Refs, and Graded Items
    const lessonRows: Array<{
      lessonId: string;
      topicId: string;
      title: string;
      slug: string;
      displayOrder: number;
      isLab: boolean;
      blueprintJson: string;
      contentSha256: string;
    }> = [];
    const lessonAssetRows: Array<{
      assetId: string;
      lessonId: string;
      widgetKind: string;
      title: string;
      assetJson: string;
      contentSha256: string;
      displayOrder: number;
    }> = [];
    const sourceRefRows: SourceRefRow[] = [];
    const seenSourceRefKeys = new Set<string>();

    const collectSourceRefs = (
      ownerType: SourceRefRow['ownerType'],
      ownerId: string,
      refs: ReadonlyArray<SourceRefInput>
    ) => {
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i];
        const dedupKey = `${ownerType}\0${ownerId}\0${ref.ref_type}\0${ref.ref_value}`;
        if (seenSourceRefKeys.has(dedupKey)) continue;
        seenSourceRefKeys.add(dedupKey);
        sourceRefRows.push({
          ownerType,
          ownerId,
          refType: ref.ref_type,
          refValue: ref.ref_value,
          scopeConstraint: ref.scope_constraint,
          displayOrder: i + 1,
        });
      }
    };

    for (const lessonBundle of loaded.lessons) {
      const { lesson, assets, contentSha256 } = lessonBundle;
      lessonRows.push({
        lessonId: lesson.lesson_id,
        topicId: lesson.topic_id,
        title: lesson.title,
        slug: lesson.slug,
        displayOrder: lesson.display_order,
        isLab: lesson.is_lab,
        blueprintJson: JSON.stringify(lesson),
        contentSha256,
      });
      collectSourceRefs('lesson', lesson.lesson_id, lesson.core_source_refs);

      for (let i = 0; i < assets.length; i++) {
        const loadedAsset = assets[i];
        lessonAssetRows.push({
          assetId: loadedAsset.asset.asset_id,
          lessonId: lesson.lesson_id,
          widgetKind: loadedAsset.asset.widget_kind,
          title: loadedAsset.asset.title,
          assetJson: JSON.stringify(loadedAsset.asset),
          contentSha256: loadedAsset.contentSha256,
          displayOrder: i + 1,
        });
        collectSourceRefs('lesson_asset', loadedAsset.asset.asset_id, loadedAsset.asset.source_refs);
      }
    }

    const formRows: AssessmentFormRow[] = [];
    const scenarioRows: ScenarioRow[] = [];
    const gradedItemRows: GradedItemBatchRow[] = [];

    for (const tt of loaded.topicTests) {
      formRows.push({
        formId: tt.form_id,
        formKind: 'topic_test',
        stableFormId: tt.stable_form_id,
        topicId: tt.topic_id,
        afterLessonId: tt.after_lesson_id ?? null,
        title: tt.title,
        slug: tt.slug,
        timeLimitSeconds: null,
        displayOrder: tt.display_order,
        formRole: tt.form_role,
        description: tt.description,
      });

      for (let i = 0; i < tt.items.length; i++) {
        const item = tt.items[i];
        gradedItemRows.push({
          itemKind: 'topic_test',
          item,
          itemHash: loaded.itemHashes.get(item.item_id)!,
          formId: tt.form_id,
          scenarioId: null,
          formDisplayOrder: i + 1,
        });
      }
    }

    for (const mock of loaded.mockExams) {
      formRows.push({
        formId: mock.form_id,
        formKind: 'mock_exam',
        stableFormId: mock.stable_form_id,
        topicId: null,
        afterLessonId: null,
        title: mock.title,
        slug: mock.slug,
        timeLimitSeconds: mock.time_limit_seconds,
        displayOrder: mock.display_order,
        formRole: 'mock',
        description: mock.description,
      });

      let formOrder = 0;
      const orderedScenarios = [...mock.scenarios].sort((a, b) => a.display_order - b.display_order);
      for (const scenario of orderedScenarios) {
        scenarioRows.push({
          scenarioId: scenario.scenario_id,
          formId: mock.form_id,
          archetype: scenario.archetype,
          title: scenario.title,
          bodyMarkdown: scenario.body_markdown,
          artifactsJson: JSON.stringify(scenario.artifacts),
          displayOrder: scenario.display_order,
        });
        collectSourceRefs('scenario', scenario.scenario_id, scenario.source_refs);

        for (const item of scenario.items) {
          formOrder += 1;
          gradedItemRows.push({
            itemKind: 'mock_exam',
            item,
            itemHash: loaded.itemHashes.get(item.item_id)!,
            formId: mock.form_id,
            scenarioId: scenario.scenario_id,
            formDisplayOrder: formOrder,
          });
        }
      }
    }

    // Execute batched inserts in strict FK topological order
    await batchInsertLessons(client, releaseId, lessonRows);
    if (stepSources) await storeStepSources(client, pairKey, stepSources);
    await batchInsertLessonAssets(client, releaseId, lessonAssetRows);
    await batchInsertAssessmentForms(client, releaseId, formRows);
    await batchInsertScenarios(client, releaseId, scenarioRows);
    await batchInsertSourceRefs(client, releaseId, sourceRefRows);
    await batchInsertGradedItems(client, releaseId, gradedItemRows);
    await batchInsertGuideDifferences(client, releaseId, loaded.guideDifferences ?? []);
    await batchInsertExamWords(client, releaseId, loaded.examWords ?? []);
    await batchInsertItemGuideDifferences(client, releaseId, loaded.questionDifferences ?? {});
    await batchInsertContentApprovals(client, releaseId, loaded.approvals);

    return {
      ok: true,
      idempotentReplay: false,
      releaseId,
      versionLabel: loaded.manifest.version_label,
      manifestHash: loaded.manifestHash,
      pineconeNamespace: namespace,
      releaseProfile: effectiveProfile,
      gateReport,
      counts,
    };
  });
}

/**
 * Atomically switches single-row active_release to a registered (content_release_id, pinecone_namespace)
 * pair after verifying ALL Release-Blocking Gates (inventory/splits, exact-revision Lesson+asset/Scenario/Item
 * approvals & adjudications, and candidate Pinecone namespace anchor + golden retrieval eval)
 * outside the row lock, then commits atomically in one Postgres transaction.
 */
export async function activateRelease(
  options: ActivateReleaseOptions
): Promise<ActivateReleaseResult> {
  const releaseId = options.releaseId.trim();
  const namespace = options.namespace.trim();
  if (!releaseId) throw new Error('--release-id is required');
  if (!namespace) throw new Error('--namespace is required');

  if (options.releaseProfile) {
    assertFixtureProfileAllowedInEnv(options.releaseProfile);
  }

  // Reuse ONE unpooled Pool across Step 1 (read snapshot) and Step 3 (atomic swap),
  // releasing the client completely BEFORE Step 2 (Pinecone Gate 3) so no DB connection/lock is held during Pinecone I/O.
  const conn = resolveUnpooledConnectionString(options.databaseUrl);
  const pool: Pool = await createUnpooledPool(conn);
  try {
    // Step 1: Verify pair registration & read persisted release snapshot WITHOUT holding active_release lock
    let persistedLoaded: Awaited<ReturnType<typeof loadPersistedReleaseForGates>>['loaded'];
    let syllabusScope: 'full' | 'subset';
    let missingItemKeys: string[];
    let persistedSampleFingerprints: PersistedSampleFingerprintsBinding;
    let manifestHashMismatch: { stored: string; recomputed: string } | null;
    let legacyPre0016ItemHashCandidates: Map<string, Set<string>>;
    let legacyPre0016SupersededWithoutNotesItemIds: Set<string>;
    let publishedBeforeContentChecks: boolean;
    let storedStepSources: StepSourceSummary[] | null;

    const readClient = await pool.connect();
    try {
      const pairRes = await readClient.query<{
        content_release_id: string;
        pinecone_namespace: string;
      }>(
        `SELECT content_release_id, pinecone_namespace
           FROM release_pairs
          WHERE content_release_id = $1 AND pinecone_namespace = $2`,
        [releaseId, namespace]
      );
      if (pairRes.rows.length === 0) {
        throw new UnregisteredReleasePairError(
          `Release pair (${releaseId}, ${namespace}) is not registered in release_pairs. Publish it first.`
        );
      }
      const persisted = await loadPersistedReleaseForGates(readClient, releaseId);
      persistedLoaded = persisted.loaded;
      syllabusScope = persisted.syllabusScope;
      missingItemKeys = persisted.missingItemKeys;
      persistedSampleFingerprints = persisted.persistedSampleFingerprints;
      manifestHashMismatch = persisted.manifestHashMismatch;
      legacyPre0016ItemHashCandidates = persisted.legacyPre0016ItemHashCandidates;
      legacyPre0016SupersededWithoutNotesItemIds =
        persisted.legacyPre0016SupersededWithoutNotesItemIds;
      publishedBeforeContentChecks = persisted.publishedBeforeContentChecks;
      storedStepSources = await readStoredStepSourceSummaries(readClient, {
        contentReleaseId: releaseId,
        pineconeNamespace: namespace,
      });
      // Published before Step sources existed: the Tutor works with it as it did then.
      if (storedStepSources.length === 0 && !persisted.publishedWithStepSources) {
        storedStepSources = null;
      }
    } finally {
      readClient.release();
    }

    const effectiveProfile: 'full_course' | 'fixture_slice' =
      options.releaseProfile ?? (syllabusScope === 'full' ? 'full_course' : 'fixture_slice');

    assertFixtureProfileAllowedInEnv(effectiveProfile);

    // Optional file-backed --fingerprints-file verification on activate (bound to immutable release)
    let explicitSampleFingerprints: ReadonlyArray<SampleQuestionFingerprint> | undefined =
      options.sampleFingerprints;
    if (options.fingerprintsFile) {
      try {
        const loadedFps = await resolveContainedActivateFingerprintsFile(
          options.fingerprintsFile,
          options.privateDir
        );
        explicitSampleFingerprints = [...(explicitSampleFingerprints ?? []), ...loadedFps];
      } catch (err) {
        throw new ReleaseGateError(
          makePrerequisiteFailureReport({
            namespace,
            releaseProfile: effectiveProfile,
            code: 'GATE0_MISSING_SAMPLE_FINGERPRINTS',
            message: err instanceof Error ? err.message : String(err),
          })
        );
      }
    }

    // Step 2: Evaluate ALL release gates (including Gate 0 private prerequisites + Pinecone anchors & golden eval) BEFORE acquiring DB lock
    const gateReport = await evaluateReleaseGates({
      loaded: persistedLoaded,
      namespace,
      releaseProfile: effectiveProfile,
      sampleFingerprints: explicitSampleFingerprints,
      persistedSampleFingerprints,
      missingItemKeys,
      manifestHashMismatch,
      legacyPre0016ItemHashCandidates,
      legacyPre0016SupersededWithoutNotesItemIds,
      publishedBeforeContentChecks,
      pineconeAdapter: options.pineconeAdapter,
      goldenQueries: options.goldenQueries,
      enforceLatencyGate: options.enforceLatencyGate,
      stepSources: async () => storedStepSources,
    });

    if (!gateReport.ok) {
      throw new ReleaseGateError(gateReport);
    }

    // Step 3: Atomically switch active_release inside a short single Postgres transaction reusing the same Pool
    return await runPoolTransaction(pool, async (client) => {
      const pairRes = await client.query<{
        content_release_id: string;
        pinecone_namespace: string;
      }>(
        `SELECT content_release_id, pinecone_namespace
           FROM release_pairs
          WHERE content_release_id = $1 AND pinecone_namespace = $2
            FOR SHARE`,
        [releaseId, namespace]
      );

      if (pairRes.rows.length === 0) {
        throw new UnregisteredReleasePairError(
          `Release pair (${releaseId}, ${namespace}) is not registered in release_pairs. Publish it first.`
        );
      }

      const prevRes = await client.query<{
        content_release_id: string;
        pinecone_namespace: string;
      }>(
        `SELECT content_release_id, pinecone_namespace
           FROM active_release
          WHERE singleton_id = 1
            FOR UPDATE`
      );

      const previous: ReleasePairPointer | null =
        prevRes.rows.length > 0
          ? {
              contentReleaseId: prevRes.rows[0].content_release_id,
              pineconeNamespace: prevRes.rows[0].pinecone_namespace,
            }
          : null;

      if (previous && previous.contentReleaseId !== releaseId) {
        await client.query(
          `UPDATE content_releases SET status = 'superseded'
            WHERE id = $1 AND status = 'published'`,
          [previous.contentReleaseId]
        );
      }

      await client.query(
        `UPDATE content_releases SET status = 'published' WHERE id = $1`,
        [releaseId]
      );

      await client.query(
        `INSERT INTO active_release (
           singleton_id, content_release_id, pinecone_namespace, activated_by, activated_at
         ) VALUES (1, $1, $2, $3, now())
         ON CONFLICT (singleton_id) DO UPDATE
           SET content_release_id = EXCLUDED.content_release_id,
               pinecone_namespace = EXCLUDED.pinecone_namespace,
               activated_by = EXCLUDED.activated_by,
               activated_at = now()`,
        [releaseId, namespace, options.actor ?? null]
      );

      await client.query(
        `INSERT INTO release_activation_history (
           action, content_release_id, pinecone_namespace, actor, reason
         ) VALUES ('activate', $1, $2, $3, $4)`,
        [releaseId, namespace, options.actor ?? null, options.reason ?? null]
      );

      return {
        ok: true,
        action: 'activate',
        active: { contentReleaseId: releaseId, pineconeNamespace: namespace },
        previous,
        releaseProfile: effectiveProfile,
        gateReport,
      };
    });
  } finally {
    await pool.end();
  }
}

/**
 * Atomically rolls back single-row active_release either to an explicit registered
 * (toReleaseId, namespace) pair or to the immediately previous activated pair from history,
 * retaining all historical release rows referenced by learner history.
 */
export async function rollbackRelease(
  options: RollbackReleaseOptions = {}
): Promise<RollbackReleaseResult> {
  const hasReleaseId = Boolean(options.toReleaseId?.trim());
  const hasNamespace = Boolean(options.namespace?.trim());
  if (hasReleaseId !== hasNamespace) {
    throw new Error('rollback requires both --to-release-id and --namespace when specifying an explicit target');
  }

  return withUnpooledTransaction(options.databaseUrl, async (client) => {
    const activeRes = await client.query<{
      content_release_id: string;
      pinecone_namespace: string;
    }>(
      `SELECT content_release_id, pinecone_namespace
         FROM active_release
        WHERE singleton_id = 1
          FOR UPDATE`
    );

    if (activeRes.rows.length === 0) {
      throw new Error('Cannot rollback: no active release is currently configured');
    }

    const previous: ReleasePairPointer = {
      contentReleaseId: activeRes.rows[0].content_release_id,
      pineconeNamespace: activeRes.rows[0].pinecone_namespace,
    };

    let target: ReleasePairPointer;
    if (hasReleaseId && hasNamespace) {
      const targetReleaseId = options.toReleaseId!.trim();
      const targetNamespace = options.namespace!.trim();
      if (
        targetReleaseId === previous.contentReleaseId &&
        targetNamespace === previous.pineconeNamespace
      ) {
        throw new Error(
          `Cannot rollback: target pair (${targetReleaseId}, ${targetNamespace}) is already the active release`
        );
      }
      const pairRes = await client.query(
        `SELECT 1 FROM release_pairs
          WHERE content_release_id = $1 AND pinecone_namespace = $2
            FOR SHARE`,
        [targetReleaseId, targetNamespace]
      );
      if (pairRes.rows.length === 0) {
        throw new UnregisteredReleasePairError(
          `Cannot rollback: target pair (${targetReleaseId}, ${targetNamespace}) is not registered in release_pairs`
        );
      }
      const priorActivateRes = await client.query(
        `SELECT 1 FROM release_activation_history
          WHERE content_release_id = $1
            AND pinecone_namespace = $2
            AND action = 'activate'
          LIMIT 1`,
        [targetReleaseId, targetNamespace]
      );
      if (priorActivateRes.rows.length === 0) {
        throw new Error(
          `Cannot rollback: target pair (${targetReleaseId}, ${targetNamespace}) has never been gate-verified and activated`
        );
      }
      target = { contentReleaseId: targetReleaseId, pineconeNamespace: targetNamespace };
    } else {
      const histRes = await client.query<{
        id: string;
        action: 'activate' | 'rollback';
        content_release_id: string;
        pinecone_namespace: string;
        status: string;
      }>(
        `SELECT h.id::text, h.action, h.content_release_id, h.pinecone_namespace, cr.status
           FROM release_activation_history h
           JOIN content_releases cr ON cr.id = h.content_release_id
          ORDER BY h.id ASC`
      );

      // Walk chronologically maintaining an active-history stack so rolling back to an earlier
      // pair K already in the stack pops and excludes all intermediate pairs above K (e.g.
      // activate(v1)->activate(v2)->activate(v3)->rollback(--to v1) excludes both v3 and v2 so
      // a subsequent implicit rollback never rolls forward onto skipped v2 or oscillates).
      const activeStack: Array<{
        key: string;
        contentReleaseId: string;
        pineconeNamespace: string;
        status: string;
      }> = [];
      for (const row of histRes.rows) {
        const key = `${row.content_release_id}\0${row.pinecone_namespace}`;
        if (row.action === 'activate') {
          const existingIdx = activeStack.findIndex((entry) => entry.key === key);
          if (existingIdx !== -1) {
            activeStack.splice(existingIdx, 1);
          }
          activeStack.push({
            key,
            contentReleaseId: row.content_release_id,
            pineconeNamespace: row.pinecone_namespace,
            status: row.status,
          });
        } else {
          const existingIdx = activeStack.findIndex((entry) => entry.key === key);
          if (existingIdx !== -1) {
            activeStack.splice(existingIdx + 1);
          } else {
            activeStack.pop();
            activeStack.push({
              key,
              contentReleaseId: row.content_release_id,
              pineconeNamespace: row.pinecone_namespace,
              status: row.status,
            });
          }
        }
      }

      let candidate: ReleasePairPointer | null = null;
      for (let i = activeStack.length - 1; i >= 0; i--) {
        const entry = activeStack[i];
        if (
          entry.contentReleaseId === previous.contentReleaseId &&
          entry.pineconeNamespace === previous.pineconeNamespace
        ) {
          continue;
        }
        if (entry.status === 'rolled_back') continue;
        candidate = {
          contentReleaseId: entry.contentReleaseId,
          pineconeNamespace: entry.pineconeNamespace,
        };
        break;
      }

      if (!candidate) {
        throw new Error(
          'Cannot rollback: no prior non-rolled-back release pair exists in activation history'
        );
      }
      target = candidate;
    }

    if (previous.contentReleaseId !== target.contentReleaseId) {
      await client.query(
        `UPDATE content_releases SET status = 'rolled_back' WHERE id = $1`,
        [previous.contentReleaseId]
      );
    }

    await client.query(
      `UPDATE content_releases SET status = 'published' WHERE id = $1`,
      [target.contentReleaseId]
    );

    await client.query(
      `UPDATE active_release
          SET content_release_id = $1,
              pinecone_namespace = $2,
              activated_by = $3,
              activated_at = now()
        WHERE singleton_id = 1`,
      [target.contentReleaseId, target.pineconeNamespace, options.actor ?? null]
    );

    await client.query(
      `INSERT INTO release_activation_history (
         action, content_release_id, pinecone_namespace, actor, reason
       ) VALUES ('rollback', $1, $2, $3, $4)`,
      [target.contentReleaseId, target.pineconeNamespace, options.actor ?? null, options.reason ?? null]
    );

    return {
      ok: true,
      action: 'rollback',
      active: target,
      previous,
    };
  });
}

export async function getReleaseStatus(options?: {
  databaseUrl?: string;
}): Promise<ReleaseStatusResult> {
  const conn = resolveUnpooledConnectionString(options?.databaseUrl);
  const pool = await createUnpooledPool(conn);
  try {
    const activeRes = await pool.query<{
      content_release_id: string;
      pinecone_namespace: string;
      activated_by: string | null;
      activated_at: Date;
    }>(
      `SELECT content_release_id, pinecone_namespace, activated_by, activated_at
         FROM active_release
        WHERE singleton_id = 1`
    );

    const releasesRes = await pool.query<{
      id: string;
      version_label: string;
      manifest_hash: string;
      status: string;
      created_by: string | null;
      published_at: Date;
    }>(
      `SELECT id, version_label, manifest_hash, status, created_by, published_at
         FROM content_releases
        ORDER BY published_at DESC, id ASC`
    );

    const pairsRes = await pool.query<{
      content_release_id: string;
      pinecone_namespace: string;
    }>(
      `SELECT content_release_id, pinecone_namespace
         FROM release_pairs
        ORDER BY content_release_id ASC, pinecone_namespace ASC`
    );

    const nsByRelease = new Map<string, string[]>();
    for (const row of pairsRes.rows) {
      const list = nsByRelease.get(row.content_release_id) ?? [];
      list.push(row.pinecone_namespace);
      nsByRelease.set(row.content_release_id, list);
    }

    const histRes = await pool.query<{
      id: string;
      action: 'activate' | 'rollback';
      content_release_id: string;
      pinecone_namespace: string;
      actor: string | null;
      reason: string | null;
      created_at: Date;
    }>(
      `SELECT id::text, action, content_release_id, pinecone_namespace, actor, reason, created_at
         FROM release_activation_history
        ORDER BY release_activation_history.id DESC
        LIMIT 50`
    );

    const activeRow = activeRes.rows[0];
    return {
      ok: true,
      active: activeRow
        ? {
            contentReleaseId: activeRow.content_release_id,
            pineconeNamespace: activeRow.pinecone_namespace,
            activatedBy: activeRow.activated_by,
            activatedAt: activeRow.activated_at.toISOString(),
          }
        : null,
      releases: releasesRes.rows.map((r) => ({
        id: r.id,
        versionLabel: r.version_label,
        manifestHash: r.manifest_hash,
        status: r.status,
        createdBy: r.created_by,
        publishedAt: r.published_at.toISOString(),
        namespaces: nsByRelease.get(r.id) ?? [],
      })),
      history: histRes.rows.map((h) => ({
        id: Number(h.id),
        action: h.action,
        contentReleaseId: h.content_release_id,
        pineconeNamespace: h.pinecone_namespace,
        actor: h.actor,
        reason: h.reason,
        createdAt: h.created_at.toISOString(),
      })),
    };
  } finally {
    await pool.end();
  }
}

const BOOLEAN_FLAGS = new Set([
  'json',
  'markdown',
  'allow-partial-fixture',
  'skip-latency-gate',
  'safe-aggregate-only',
  'release-mode',
  'public-only',
  'help',
]);

const VALUE_FLAGS = new Set([
  'public-dir',
  'dir',
  'private-dir',
  'fingerprints-file',
  'private-diagnostics-out',
  'release-id',
  'to-release-id',
  'namespace',
  'release-profile',
  'actor',
  'reason',
  'database-url',
  'out-json',
  'out-md',
]);

export const CONTENT_CLI_HELP_TEXT = `Introspect Content QA & Release CLI (ADR-0002, ADR-0004)

Usage:
  pnpm content:cli <command> [options]

Commands:
  validate   Run fast Draft PR deterministic QA without requiring independent reviewer approvals
             (schemas, immutable IDs, opaque option_ids, production A2UI RendererState.commit,
              all 4 deterministic RPC dry-runs, ConceptCheck secret stripping, §17 scanner,
              exact duplicates, Exam Guide v1.2 sample fingerprints, editorial warnings)
  publish    Run Draft PR QA + ALL Release-Blocking Gates (12 canonical sample fingerprints,
             19/38/22/4 inventory, 16/11/12/12/9 Mock splits, 30/30 TS, v1.2 3.1/3.6/5.1,
             exact-revision Lesson+asset/Scenario/Item approvals & adjudications, Pinecone
             anchors & golden retrieval eval) and publish atomically & idempotently to Neon
  activate   Re-verify Release-Blocking Gates & immutable 12-fingerprint release binding against
             persisted release + candidate Pinecone namespace and atomically switch active_release
  rollback   Atomically roll back active_release to a prior registered release pair
  status     Inspect active release pointer, published releases, and activation history

Options:
  --public-dir, --dir <path>         Public content directory containing release-manifest.yaml
  --private-dir <path>               Private graded-content directory (topic-tests, mock-exams, approvals)
  --fingerprints-file <path>         Exam Guide v1.2 12-sample fingerprints YAML/JSON (validate/publish/activate)
  --release-mode                     Require 12 distinct canonical Exam Guide v1.2 sample fingerprints on validate
  --public-only                      Validate ONLY public Course YAML (syllabus, lessons, widget assets; skips private graded banks)
  --safe-aggregate-only              Emit ONLY safe aggregate metadata (counts/splits/codes/digests; zero stems/keys/rationales)
  --private-diagnostics-out <path>   Optional local-only private detailed diagnostics file (never printed to stdout)
  --release-id <id>                  Append-only content_release_id (publish/activate)
  --to-release-id <id>               Explicit rollback target content_release_id
  --namespace <ns>                   Candidate versioned Pinecone namespace
  --release-profile <profile>        full_course (default in release mode) | fixture_slice
  --allow-partial-fixture            Allow subset fixture_slice smoke mode in non-prod dev/CI only
  --actor <name>                     Operator identity recorded in audit columns
  --reason <text>                    Activation or rollback reason
  --database-url <url>               Direct unpooled Postgres URL override
  --json                             Emit machine-readable JSON output (default)
  --markdown                         Emit human-readable Markdown summary
  --out-json <path>                  Write JSON report artifact to file
  --out-md <path>                    Write Markdown report artifact to file
  --skip-latency-gate                Skip warm p95 latency gate during retrieval eval
  -h, --help                         Show this help message
`;

function parseFlags(args: string[]): {
  values: Record<string, string>;
  booleans: Set<string>;
} {
  const values: Record<string, string> = {};
  const booleans = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === '-h') {
      booleans.add('help');
      continue;
    }
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument: "${token}"`);
    }
    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      const key = token.slice(2, eqIndex);
      const val = token.slice(eqIndex + 1);
      if (BOOLEAN_FLAGS.has(key)) {
        const normalized = val.trim().toLowerCase();
        if (normalized !== 'false' && normalized !== '0' && normalized !== '') {
          booleans.add(key);
        }
      } else if (VALUE_FLAGS.has(key)) {
        values[key] = val;
      } else {
        throw new Error(`Unknown flag "--${key}". Run "pnpm content:cli --help" for supported options.`);
      }
    } else {
      const key = token.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        booleans.add(key);
        continue;
      }
      if (!VALUE_FLAGS.has(key)) {
        throw new Error(`Unknown flag "--${key}". Run "pnpm content:cli --help" for supported options.`);
      }
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`Missing value for flag --${key}`);
      }
      values[key] = next;
      i += 1;
    }
  }
  return { values, booleans };
}

async function writeArtifactIfRequested(
  filePath: string | undefined,
  content: string,
  label = 'output artifact'
): Promise<void> {
  if (!filePath) return;
  assertRelativePathHasNoEscape(filePath, label);
  const resolved = path.resolve(process.cwd(), filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  await fs.writeFile(resolved, content, 'utf8');
}

export interface RunContentCliDeps {
  pineconeAdapter?: PineconeTestAdapter;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
}

export interface ContentCliExecutionResult {
  exitCode: number;
  format: 'json' | 'markdown' | 'text';
  output: string;
  data: unknown;
}

function resolveCliReleaseProfile(
  values: Record<string, string>,
  booleans: Set<string>
): 'full_course' | 'fixture_slice' | undefined {
  if (booleans.has('allow-partial-fixture')) {
    assertFixtureProfileAllowedInEnv('fixture_slice');
    return 'fixture_slice';
  }
  if (values['release-profile']) {
    const raw = values['release-profile'];
    if (raw !== 'full_course' && raw !== 'fixture_slice') {
      throw new Error(
        `Invalid --release-profile "${raw}". Expected "full_course" or "fixture_slice".`
      );
    }
    assertFixtureProfileAllowedInEnv(raw);
    return raw;
  }
  // In real CLI invocations (outside Vitest's legacy Milestone 1 smoke test), default STRICTLY to 'full_course'!
  if (process.env.VITEST === 'true') {
    return undefined; // lets publishRelease/activateRelease infer 'full_course' for full syllabi and 'fixture_slice' for legacy subset tests
  }
  return 'full_course';
}

export async function runContentCliDetailed(
  argv: string[],
  deps?: RunContentCliDeps
): Promise<ContentCliExecutionResult> {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    return {
      exitCode: 0,
      format: 'text',
      output: CONTENT_CLI_HELP_TEXT,
      data: { ok: true, help: CONTENT_CLI_HELP_TEXT },
    };
  }

  const { values: flags, booleans } = parseFlags(rest);
  if (booleans.has('help')) {
    return {
      exitCode: 0,
      format: 'text',
      output: CONTENT_CLI_HELP_TEXT,
      data: { ok: true, help: CONTENT_CLI_HELP_TEXT },
    };
  }

  const wantsMarkdown = booleans.has('markdown');
  const safeAggregateOnly = booleans.has('safe-aggregate-only');
  const effectiveSafeAggregate = safeAggregateOnly || Boolean(flags['private-dir']);

  const formatReleaseGateFailureResult = async (
    report: ReleaseGatesReport
  ): Promise<ContentCliExecutionResult> => {
    if (effectiveSafeAggregate) {
      const safeGate = toSafeAggregateReleaseGatesReport(report);
      const safeJson = JSON.stringify(safeGate, null, 2);
      const safeMd = formatSafeAggregateReleaseGatesMarkdown(safeGate);
      await writeArtifactIfRequested(flags['out-json'], safeJson, '--out-json');
      await writeArtifactIfRequested(flags['out-md'], safeMd, '--out-md');
      return {
        exitCode: 1,
        format: wantsMarkdown ? 'markdown' : 'json',
        output: wantsMarkdown ? safeMd : safeJson,
        data: safeGate,
      };
    }

    const rawJson = JSON.stringify(report, null, 2);
    const rawMd = formatReleaseGatesMarkdown(report);
    await writeArtifactIfRequested(flags['out-json'], rawJson, '--out-json');
    await writeArtifactIfRequested(flags['out-md'], rawMd, '--out-md');
    return {
      exitCode: 1,
      format: wantsMarkdown ? 'markdown' : 'json',
      output: wantsMarkdown ? rawMd : rawJson,
      data: report,
    };
  };

  switch (command) {
    case 'validate': {
      const publicDir = flags['public-dir'] ?? flags.dir;
      if (!publicDir) {
        throw new Error('validate requires --public-dir <path> (or --dir <path>)');
      }
      const report: DraftPrQaReport = await validateContentRelease({
        publicDir,
        privateDir: flags['private-dir'],
        fingerprintsFile: flags['fingerprints-file'],
        sampleFingerprints: deps?.sampleFingerprints,
        releaseMode: booleans.has('release-mode'),
        publicOnly: booleans.has('public-only'),
      });

      // Optional local-only private detailed diagnostics file (NEVER printed to stdout!)
      if (flags['private-diagnostics-out']) {
        await writeArtifactIfRequested(
          flags['private-diagnostics-out'],
          JSON.stringify(report, null, 2),
          '--private-diagnostics-out'
        );
      }

      if (effectiveSafeAggregate) {
        const safeAgg = toSafeAggregateDraftPrReport(report);
        const jsonText = JSON.stringify(safeAgg, null, 2);
        const mdText = formatSafeAggregateDraftPrMarkdown(safeAgg);
        await writeArtifactIfRequested(flags['out-json'], jsonText, '--out-json');
        await writeArtifactIfRequested(flags['out-md'], mdText, '--out-md');
        return {
          exitCode: safeAgg.ok ? 0 : 1,
          format: wantsMarkdown ? 'markdown' : 'json',
          output: wantsMarkdown ? mdText : jsonText,
          data: safeAgg,
        };
      }

      const jsonText = JSON.stringify(report, null, 2);
      const mdText = formatDraftPrQaMarkdown(report);
      await writeArtifactIfRequested(flags['out-json'], jsonText, '--out-json');
      await writeArtifactIfRequested(flags['out-md'], mdText, '--out-md');

      return {
        exitCode: report.ok ? 0 : 1,
        format: wantsMarkdown ? 'markdown' : 'json',
        output: wantsMarkdown ? mdText : jsonText,
        data: report,
      };
    }

    case 'publish': {
      const dir = flags.dir ?? flags['public-dir'];
      if (!dir) throw new Error('publish requires --dir <content-dir> (or --public-dir <path>)');
      if (!flags['release-id']) throw new Error('publish requires --release-id <id>');
      if (!flags.namespace) throw new Error('publish requires --namespace <ns>');

      const releaseProfile = resolveCliReleaseProfile(flags, booleans);
      let res: PublishReleaseResult;
      try {
        res = await publishRelease({
          dir,
          privateDir: flags['private-dir'],
          fingerprintsFile: flags['fingerprints-file'],
          releaseId: flags['release-id'],
          namespace: flags.namespace,
          actor: flags.actor,
          databaseUrl: flags['database-url'],
          releaseProfile,
          pineconeAdapter: deps?.pineconeAdapter,
          sampleFingerprints: deps?.sampleFingerprints,
          goldenQueries: deps?.goldenQueries,
          enforceLatencyGate: !booleans.has('skip-latency-gate'),
        });
      } catch (err) {
        if (err instanceof ReleaseGateError) {
          return formatReleaseGateFailureResult(err.report);
        }
        throw err;
      }

      if (effectiveSafeAggregate && res.gateReport) {
        const safeGate = toSafeAggregateReleaseGatesReport(res.gateReport, {
          manifestHash: res.manifestHash,
        });
        const safeJson = JSON.stringify(safeGate, null, 2);
        const safeMd = formatSafeAggregateReleaseGatesMarkdown(safeGate);
        await writeArtifactIfRequested(flags['out-json'], safeJson, '--out-json');
        await writeArtifactIfRequested(flags['out-md'], safeMd, '--out-md');
        return {
          exitCode: 0,
          format: wantsMarkdown ? 'markdown' : 'json',
          output: wantsMarkdown ? safeMd : safeJson,
          data: safeGate,
        };
      }

      const jsonText = JSON.stringify(res);
      await writeArtifactIfRequested(flags['out-json'], JSON.stringify(res, null, 2), '--out-json');
      if (res.gateReport) {
        await writeArtifactIfRequested(
          flags['out-md'],
          formatReleaseGatesMarkdown(res.gateReport),
          '--out-md'
        );
      }

      return {
        exitCode: 0,
        format: wantsMarkdown && res.gateReport ? 'markdown' : 'json',
        output: wantsMarkdown && res.gateReport ? formatReleaseGatesMarkdown(res.gateReport) : jsonText,
        data: res,
      };
    }

    case 'activate': {
      if (!flags['release-id']) throw new Error('activate requires --release-id <id>');
      if (!flags.namespace) throw new Error('activate requires --namespace <ns>');

      const releaseProfile = resolveCliReleaseProfile(flags, booleans);
      let res: ActivateReleaseResult;
      try {
        res = await activateRelease({
          releaseId: flags['release-id'],
          namespace: flags.namespace,
          actor: flags.actor,
          reason: flags.reason,
          databaseUrl: flags['database-url'],
          releaseProfile,
          fingerprintsFile: flags['fingerprints-file'],
          privateDir: flags['private-dir'],
          pineconeAdapter: deps?.pineconeAdapter,
          sampleFingerprints: deps?.sampleFingerprints,
          goldenQueries: deps?.goldenQueries,
          enforceLatencyGate: !booleans.has('skip-latency-gate'),
        });
      } catch (err) {
        if (err instanceof ReleaseGateError) {
          return formatReleaseGateFailureResult(err.report);
        }
        throw err;
      }

      if (effectiveSafeAggregate && res.gateReport) {
        const safeGate = toSafeAggregateReleaseGatesReport(res.gateReport);
        const safeJson = JSON.stringify(safeGate, null, 2);
        const safeMd = formatSafeAggregateReleaseGatesMarkdown(safeGate);
        await writeArtifactIfRequested(flags['out-json'], safeJson, '--out-json');
        await writeArtifactIfRequested(flags['out-md'], safeMd, '--out-md');
        return {
          exitCode: 0,
          format: wantsMarkdown ? 'markdown' : 'json',
          output: wantsMarkdown ? safeMd : safeJson,
          data: safeGate,
        };
      }

      const jsonText = JSON.stringify(res);
      await writeArtifactIfRequested(flags['out-json'], JSON.stringify(res, null, 2), '--out-json');
      if (res.gateReport) {
        await writeArtifactIfRequested(
          flags['out-md'],
          formatReleaseGatesMarkdown(res.gateReport),
          '--out-md'
        );
      }

      return {
        exitCode: 0,
        format: wantsMarkdown && res.gateReport ? 'markdown' : 'json',
        output: wantsMarkdown && res.gateReport ? formatReleaseGatesMarkdown(res.gateReport) : jsonText,
        data: res,
      };
    }

    case 'rollback': {
      const res = await rollbackRelease({
        toReleaseId: flags['to-release-id'],
        namespace: flags.namespace,
        actor: flags.actor,
        reason: flags.reason,
        databaseUrl: flags['database-url'],
      });
      return {
        exitCode: 0,
        format: 'json',
        output: JSON.stringify(res),
        data: res,
      };
    }

    case 'status': {
      const res = await getReleaseStatus({
        databaseUrl: flags['database-url'],
      });
      return {
        exitCode: 0,
        format: 'json',
        output: JSON.stringify(res),
        data: res,
      };
    }

    default:
      throw new Error(
        `Unknown content-cli command "${command}". Expected validate, publish, activate, rollback, or status.`
      );
  }
}

export async function runContentCli(
  argv: string[],
  deps?: RunContentCliDeps
): Promise<unknown> {
  const detailed = await runContentCliDetailed(argv, deps);
  return detailed.data;
}
