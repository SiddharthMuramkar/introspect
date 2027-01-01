import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { createUnpooledPool } from '@/lib/db/pool';
import type { GoldenRetrievalQuery } from '@/lib/pinecone/golden-queries';
import type { PineconeTestAdapter } from '@/lib/testing/adapters';
import {
  listRegisteredGuideDocSlugs,
  resolveHomeGuideMetadata,
  type ExamContract,
} from './exam-contracts';
import {
  UnknownExamCodeError,
  examOfId,
  getExamRegistryEntry,
  isRegisteredExamCode,
  listRegisteredExams,
  normalizeExamCode,
  type ExamCode,
} from './exam-registry';
import {
  ContentValidationError,
  assertRelativePathHasNoEscape,
  loadContentRelease,
  type LoadedContentRelease,
} from './loader';
import { assertNoSecretFields } from './projections';
import {
  ReleaseGateError,
  evaluateDbOnlyOpenGaps,
  evaluateReleaseGates,
  getSampleFingerprintRequirementsForRelease,
  loadPersistedReleaseForGates,
  resolveExamContractForRelease,
  resolveGuideDocSlugForRelease,
  type ItemHashFidelity,
  type PersistedSampleFingerprintsBinding,
  type SafeAggregateOpenGaps,
} from './qa/release-gates';
import {
  isGuideSectionKey,
  normalizeSharedLessonExamAnswersMap,
  scanDependentSharedLessonsOnDisk,
  type HomeSiblingWarning,
} from './shared-lessons';
import {
  computeSampleFingerprintsReleaseBinding,
  loadSampleFingerprintsFile,
  validateCanonicalSampleFingerprints,
  type SampleFingerprintScanSet,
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
  type QaFinding,
  type ReleaseGatesReport,
  type ReleaseProfile,
} from './qa/types';
import {
  resolveSampleFingerprintBundle,
  validateContentRelease,
  type ResolvedSampleFingerprintBundle,
} from './qa/validator';
import {
  getMockExamItems,
  type ExamWordEntryDocument,
  type GuideDifferenceEntryDocument,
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
const EXAM_LIFECYCLE_LOCK_NAMESPACE = 84290262;
const MAX_OPEN_COURSE_CONCURRENT_RETRIES = 4;

/**
 * Resolves the default public content folder for a canonical exam code when
 * `--public-dir` / `--dir` is omitted:
 * - `ccar-f`: `content` (unchanged, preserving all 458 approvals & manifest_hash)
 * - non-`ccar-f` exam `<code>`: `content/courses/<code>`
 */
export function resolveDefaultPublicDirForExam(examCode: string): string {
  const normalized = normalizeExamCode(examCode);
  return normalized === 'ccar-f' ? 'content' : path.join('content', 'courses', normalized);
}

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
  /** Optional public content directory override. Defaults to `content` for `ccar-f` or `content/courses/<code>` otherwise. */
  dir?: string;
  privateDir?: string;
  /** Optional direct override for a Home exam's public content folder (`--home-public-dir`). */
  homePublicDir?: string;
  /** Optional override for the directory holding per-exam sibling course folders (`--courses-dir`). */
  coursesDir?: string;
  /** Target exam code or alias (defaults to `'ccar-f'`). Normalized via #204 registry; syllabus mismatch is refused. */
  exam?: string;
  releaseId: string;
  namespace: string;
  actor?: string;
  databaseUrl?: string;
  requireApprovals?: boolean;
  /**
   * Release gate enforcement profile:
   * - 'full_course': enforces ALL Draft PR + Release-Blocking Gates 0, 1, 2, 3 unconditionally.
   * - 'hidden_course': publishes a hidden non-`ccar-f` course (skips Gate 1, relaxes Gate 0 graded bank, keeps Gate 2/3).
   * - 'fixture_slice': dev/test smoke mode for subset fixtures (forbidden in production or over live/full rows).
   * When omitted programmatically, defaults to 'full_course' for syllabus_scope='full' and
   * 'fixture_slice' for syllabus_scope='subset'. CLI `publish` enforces 'full_course' by default!
   */
  releaseProfile?: ReleaseProfile;
  fingerprintsFile?: string;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  /** Additional cross-guide sample fingerprint sets injected for scanning (never alters own-exam exact count or binding digest). */
  additionalSampleFingerprintSets?: ReadonlyArray<SampleFingerprintScanSet>;
  /** Optional DI for pre-selected Step sources (validated via `checkStepSources` and persisted to `lesson_step_sources`). */
  stepSources?: ReadonlyArray<SelectedStepSources>;
  /** Optional test-only exam contract override DI (e.g., Scenario-enabled `demo-f`). */
  examContractOverride?: ExamContract;
  /** Optional server-side URL allowlist predicate for Gate 3 & `selectStepSources` (#207). */
  isAllowedUrl?: (url: string, docSlug: string) => boolean;
  /** Optional server-side allowed doc slugs override for Gate 3 & `selectStepSources` (#207). */
  allowedDocSlugs?: ReadonlySet<string>;
  pineconeAdapter?: PineconeTestAdapter;
  goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
  enforceLatencyGate?: boolean;
  /**
   * Choose and store the sources of every Step, which takes one search per Step. A full Course
   * or hidden Course always does. A `fixture_slice` release does only when this is set.
   */
  withStepSources?: boolean;
}

export interface PublishReleaseResult {
  ok: true;
  idempotentReplay: boolean;
  examId: ExamCode;
  examFullName: string;
  releaseId: string;
  versionLabel: string;
  manifestHash: string;
  pineconeNamespace: string;
  releaseProfile: ReleaseProfile;
  gateReport?: ReleaseGatesReport;
  /** Non-blocking warnings from scanning sibling exams' `shared-lessons` files on disk (#207). */
  siblingWarnings?: HomeSiblingWarning[];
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
  /** Target exam code or alias (defaults to `'ccar-f'`, refusing non-Architect releases when omitted). */
  exam?: string;
  releaseId: string;
  namespace: string;
  actor?: string;
  reason?: string;
  databaseUrl?: string;
  releaseProfile?: ReleaseProfile;
  fingerprintsFile?: string;
  privateDir?: string;
  /** Optional test-only exam contract override DI. */
  examContractOverride?: ExamContract;
  /** Optional server-side URL allowlist predicate for Gate 3 (#207). */
  isAllowedUrl?: (url: string, docSlug: string) => boolean;
  /** Optional server-side allowed doc slugs override for Gate 3 (#207). */
  allowedDocSlugs?: ReadonlySet<string>;
  pineconeAdapter?: PineconeTestAdapter;
  goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  enforceLatencyGate?: boolean;
  /** Test-only hook invoked after gates pass and before acquiring the final commit lock. */
  onBeforeCommitLock?: () => Promise<void>;
}

export interface ActivateReleaseResult {
  ok: true;
  action: 'activate';
  examId: ExamCode;
  examFullName: string;
  liveSince: string | null;
  active: ReleasePairPointer;
  previous: ReleasePairPointer | null;
  releaseProfile: ReleaseProfile;
  gateReport?: ReleaseGatesReport;
}

export interface OpenCourseCheckContext {
  examId: ExamCode;
  contentReleaseId: string;
  pineconeNamespace: string;
  loaded: LoadedContentRelease;
}

export interface OpenCourseOptions {
  exam: string;
  reason: string;
  actor?: string;
  databaseUrl?: string;
  fingerprintsFile?: string;
  privateDir?: string;
  pineconeAdapter?: PineconeTestAdapter;
  goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  /** Optional DI for Step sources (when overriding stored `lesson_step_sources`). */
  stepSources?: ReadonlyArray<SelectedStepSources>;
  enforceLatencyGate?: boolean;
  /** Optional test-only exam contract override DI (e.g., Scenario-enabled `demo-f`). */
  examContractOverride?: ExamContract;
  /** Optional server-side URL allowlist predicate for Gate 3 (#207). */
  isAllowedUrl?: (url: string, docSlug: string) => boolean;
  /** Optional server-side allowed doc slugs override for Gate 3 (#207). */
  allowedDocSlugs?: ReadonlySet<string>;
  /** Extension hook for #207's Shared Lesson `exam_answer` check before opening. */
  extraOpenChecks?: (ctx: OpenCourseCheckContext) => Promise<QaFinding[]>;
  /** Test-only hook invoked after gates pass and before acquiring the final commit lock. */
  onBeforeCommitLock?: (attempt: number) => Promise<void>;
}

export interface OpenCourseResult {
  ok: true;
  action: 'open-course';
  examId: ExamCode;
  examFullName: string;
  alreadyLive: boolean;
  active: ReleasePairPointer;
  liveSince: string;
  liveChangedBy: string | null;
  liveReason: string | null;
  retriedCount: number;
  gateReport?: ReleaseGatesReport;
}

export interface HideCourseOptions {
  exam: string;
  reason: string;
  actor?: string;
  databaseUrl?: string;
}

export interface HideCourseResult {
  ok: true;
  action: 'hide-course';
  examId: ExamCode;
  examFullName: string;
  alreadyHidden: boolean;
  active: ReleasePairPointer;
  liveSince: null;
  liveChangedBy: string | null;
  liveReason: string | null;
}

export interface SetPreviewAccessOptions {
  email: string;
  enabled: boolean;
  databaseUrl?: string;
}

export interface SetPreviewAccessResult {
  ok: true;
  action: 'preview-access';
  learnerId: string;
  email: string;
  canOpenHiddenCourses: boolean;
}

export interface RollbackReleaseOptions {
  /** Target exam code or alias. Required once 2+ rows exist in `active_release`; defaults to `'ccar-f'` with 1 row. */
  exam?: string;
  toReleaseId?: string;
  namespace?: string;
  actor?: string;
  reason?: string;
  databaseUrl?: string;
}

export interface RollbackReleaseResult {
  ok: true;
  action: 'rollback';
  examId: ExamCode;
  examFullName: string;
  active: ReleasePairPointer;
  previous: ReleasePairPointer;
}

export type RollbackSafeDeployFloor = 'multi_response' | 'multi_exam' | 'any';

export interface ReleaseStatusExamEntry {
  examId: string;
  fullName: string;
  shortName: string;
  liveRowId: number | null;
  state: 'live' | 'hidden' | 'not_activated';
  liveSince: string | null;
  liveChangedBy: string | null;
  liveReason: string | null;
  active: {
    contentReleaseId: string;
    pineconeNamespace: string;
    activatedBy: string | null;
    activatedAt: string;
  } | null;
  implicitRollbackTarget: ReleasePairPointer | null;
  differingSharedLessonCopies: string[];
  openGaps: SafeAggregateOpenGaps | null;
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
    examId: string;
    versionLabel: string;
    manifestHash: string;
    status: string;
    createdBy: string | null;
    publishedAt: string;
    namespaces: string[];
  }>;
  history: Array<{
    id: number;
    examId: string;
    action: 'activate' | 'rollback';
    contentReleaseId: string;
    pineconeNamespace: string;
    actor: string | null;
    reason: string | null;
    createdAt: string;
  }>;
  exams: ReleaseStatusExamEntry[];
  rollbackSafeDeployFloor: RollbackSafeDeployFloor;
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
    learner_label?: string | null;
  }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_COMPACT_ROWS)) {
    await client.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description,
         exam_guide_version, is_v1_2_addition, display_order, learner_label
       )
       SELECT $1::text, u.task_statement_id, u.domain_id, u.title, u.description,
              u.exam_guide_version, u.is_v1_2_addition, u.display_order, u.learner_label
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::bool[], $8::int4[], $9::text[]
         ) AS u(
           task_statement_id, domain_id, title, description,
           exam_guide_version, is_v1_2_addition, display_order, learner_label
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
        chunk.map((r) => r.learner_label ?? null),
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
    homeExamId: string | null;
    courseFitJson: string | null;
  }>
): Promise<void> {
  for (const chunk of chunkRows(rows, MAX_JSONB_ROWS)) {
    await client.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug,
         display_order, is_lab, blueprint_json, content_sha256,
         home_exam_id, course_fit_json
       )
       SELECT $1::text, u.lesson_id, u.topic_id, u.title, u.slug,
              u.display_order, u.is_lab, u.blueprint_json::jsonb, u.content_sha256,
              u.home_exam_id, u.course_fit_json::jsonb
         FROM unnest(
           $2::text[], $3::text[], $4::text[], $5::text[],
           $6::int4[], $7::bool[], $8::text[], $9::text[],
           $10::text[], $11::text[]
         ) AS u(
           lesson_id, topic_id, title, slug,
           display_order, is_lab, blueprint_json, content_sha256,
           home_exam_id, course_fit_json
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
        chunk.map((r) => r.homeExamId),
        chunk.map((r) => r.courseFitJson),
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
         pick_count,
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
              u.pick_count,
              u.stem_markdown,
              u.source_refs_json::jsonb,
              u.teaching_steps_json::jsonb,
              u.status,
              u.hash_fidelity_json::jsonb
         FROM unnest(
           $2::text[], $3::int4[], $4::text[], $5::text[], $6::text[],
           $7::text[], $8::text[], $9::text[], $10::timestamptz[], $11::text[],
           $12::text[], $13::text[], $14::text[], $15::int2[], $16::text[],
           $17::text[], $18::text[], $19::text[], $20::text[]
         ) AS u(
           item_id, content_version, content_sha256, item_kind, slot_id,
           supersedes_item_id, supersedes_reason, supersedes_confirmed_by,
           supersedes_confirmed_at, supersedes_notes,
           primary_task_statement_id, secondary_task_statement_ids_json,
           difficulty, pick_count, stem_markdown, source_refs_json, teaching_steps_json,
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
        chunk.map((r) => r.item.pick_count ?? null),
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
         correct_option_ids,
         per_option_rationales_json,
         explanation_summary,
         grading_source_refs_json
       )
       SELECT $1::text,
              u.item_id,
              u.correct_option_id,
              CASE
                WHEN u.correct_option_ids_json IS NULL THEN NULL
                ELSE ARRAY(SELECT jsonb_array_elements_text(u.correct_option_ids_json::jsonb))
              END,
              u.per_option_rationales_json::jsonb,
              u.explanation_summary,
              u.grading_source_refs_json::jsonb
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
           AS u(
             item_id, correct_option_id, correct_option_ids_json, per_option_rationales_json,
             explanation_summary, grading_source_refs_json
           )`,
      [
        releaseId,
        chunk.map((r) => r.item.item_id),
        chunk.map((r) => r.item.answer_key.correct_option_id),
        chunk.map((r) =>
          r.item.answer_key.correct_option_ids
            ? JSON.stringify(r.item.answer_key.correct_option_ids)
            : null
        ),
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

function assertFixtureProfileAllowedInEnv(profile: ReleaseProfile): void {
  if (profile === 'fixture_slice' && isProductionEnvironment()) {
    throw new Error(
      'Partial fixture mode (--allow-partial-fixture / releaseProfile="fixture_slice") is strictly forbidden in production environments.'
    );
  }
}

interface ActiveReleaseGuardRow {
  exists: boolean;
  liveSince: Date | string | null;
  syllabusScope: string | null;
}

/**
 * Enforces the DB live-row guard before publishing or activating under `hidden_course`
 * or `fixture_slice` (in addition to shell `NODE_ENV`/`VERCEL_ENV` production refusal):
 * - `hidden_course`: ALWAYS refused for `ccar-f`; refused for other exams when `live_since IS NOT NULL`.
 * - `fixture_slice`: refused for `ccar-f` whenever row 1 exists AND (`live_since IS NOT NULL` OR
 *   `courses.metadata_json->>'syllabus_scope' = 'full'`), continuing to allow over `subset` row 1;
 *   refused for other exams whenever `live_since IS NOT NULL`.
 * - `full_course`: always allowed (preserves existing `live_since`).
 */
function assertProfileAllowedAgainstActiveRow(
  examId: ExamCode,
  profile: ReleaseProfile,
  activeRow: ActiveReleaseGuardRow
): void {
  if (profile === 'full_course') return;

  if (profile === 'hidden_course') {
    if (examId === 'ccar-f') {
      throw new Error(
        'Release profile "hidden_course" is permanently forbidden for Architect Foundations ("ccar-f").'
      );
    }
    if (activeRow.exists && activeRow.liveSince !== null) {
      throw new Error(
        `Refusing release profile "hidden_course" for live exam "${examId}" (active_release.live_since is set). Run hide-course first or use "full_course".`
      );
    }
    return;
  }

  // fixture_slice
  assertFixtureProfileAllowedInEnv('fixture_slice');
  if (examId === 'ccar-f') {
    if (
      activeRow.exists &&
      (activeRow.liveSince !== null || activeRow.syllabusScope === 'full')
    ) {
      throw new Error(
        'Refusing release profile "fixture_slice" for "ccar-f": active_release row 1 already holds a live or full-course release.'
      );
    }
    return;
  }

  if (activeRow.exists && activeRow.liveSince !== null) {
    throw new Error(
      `Refusing release profile "fixture_slice" for live exam "${examId}" (active_release.live_since is set). Run hide-course first or use "full_course".`
    );
  }
}

async function readActiveReleaseGuardRow(
  client: PoolClient,
  examId: ExamCode
): Promise<ActiveReleaseGuardRow> {
  const res = await client.query<{
    live_since: Date | string | null;
    syllabus_scope: string | null;
  }>(
    `SELECT ar.live_since, c.metadata_json->>'syllabus_scope' AS syllabus_scope
       FROM active_release ar
       LEFT JOIN courses c ON c.content_release_id = ar.content_release_id
      WHERE ar.exam_id = $1
      LIMIT 1`,
    [examId]
  );
  if (res.rows.length === 0) {
    return { exists: false, liveSince: null, syllabusScope: null };
  }
  return {
    exists: true,
    liveSince: res.rows[0].live_since,
    syllabusScope: res.rows[0].syllabus_scope,
  };
}

function makePrerequisiteFailureReport(params: {
  namespace: string;
  releaseProfile: ReleaseProfile;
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
 * and publishes the Course + Assessment Bank + Approvals release atomically inside
 * a single Postgres transaction. Re-publishing the exact same (release_id, exam_id, manifest_hash)
 * is a 100% idempotent no-op with zero duplicate rows.
 */
export async function publishRelease(
  options: PublishReleaseOptions
): Promise<PublishReleaseResult> {
  const releaseId = options.releaseId.trim();
  const namespace = options.namespace.trim();
  if (!releaseId) throw new Error('--release-id is required');
  if (!namespace) throw new Error('--namespace is required');

  const examId = normalizeExamCode(options.exam ?? 'ccar-f');
  const examEntry = getExamRegistryEntry(examId);
  const publicDirInput = options.dir ?? resolveDefaultPublicDirForExam(examId);

  if (options.releaseProfile === 'hidden_course' && examId === 'ccar-f') {
    throw new Error(
      'Release profile "hidden_course" is permanently forbidden for Architect Foundations ("ccar-f").'
    );
  }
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

  // Load with requireApprovals=false first so Release Gate 2 produces structured
  // ReleaseGateError diagnostics (while fixture_slice enforces exact approvals as before).
  let loaded: Awaited<ReturnType<typeof loadContentRelease>>;
  try {
    loaded = await loadContentRelease({
      dir: publicDirInput,
      privateDir: options.privateDir,
      homePublicDir: options.homePublicDir,
      coursesDir: options.coursesDir,
      requireApprovals: false,
      examContractOverride: options.examContractOverride,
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

  // Normalize syllabus.exam_code via #204 registry and refuse mismatch with --exam BEFORE any DB write!
  const syllabusExamId = normalizeExamCode(loaded.syllabus.exam_code);
  if (syllabusExamId !== examId) {
    throw new Error(
      `Syllabus exam_code "${loaded.syllabus.exam_code}" (normalized "${syllabusExamId}") does not match requested --exam "${examId}".`
    );
  }

  const effectiveProfile: ReleaseProfile =
    options.releaseProfile ??
    (loaded.syllabus.syllabus_scope === 'full' ? 'full_course' : 'fixture_slice');

  if (effectiveProfile === 'hidden_course' && examId === 'ccar-f') {
    throw new Error(
      'Release profile "hidden_course" is permanently forbidden for Architect Foundations ("ccar-f").'
    );
  }
  assertFixtureProfileAllowedInEnv(effectiveProfile);

  // DB live-row guard BEFORE publish under `hidden_course` or `fixture_slice`
  // (reuses the same unpooled pool for the final transaction so 1 pool is opened).
  // For `full_course`, defer connecting until AFTER release gates pass so gate-only
  // failures report ReleaseGateError even when DATABASE_URL is unset.
  let pool: Pool | null = null;
  try {
    if (effectiveProfile === 'hidden_course' || effectiveProfile === 'fixture_slice') {
      const conn = resolveUnpooledConnectionString(options.databaseUrl);
      pool = await createUnpooledPool(conn);
      const guardClient = await pool.connect();
      try {
        const activeRow = await readActiveReleaseGuardRow(guardClient, examId);
        assertProfileAllowedAgainstActiveRow(examId, effectiveProfile, activeRow);
      } finally {
        guardClient.release();
      }
    }

    const fingerprintsExplicitlySupplied = Boolean(
      options.fingerprintsFile ||
        options.sampleFingerprints !== undefined ||
        loaded.manifest.fingerprints
    );
    let fingerprintBundle: ResolvedSampleFingerprintBundle;
    try {
      fingerprintBundle = await resolveSampleFingerprintBundle({
        publicDir: path.resolve(publicDirInput),
        privateDir: options.privateDir ? path.resolve(options.privateDir) : undefined,
        examCode: examId,
        fingerprintsFile: options.fingerprintsFile,
        manifestFingerprints: loaded.manifest.fingerprints,
        sampleFingerprints: options.sampleFingerprints,
        additionalSampleFingerprintSets: options.additionalSampleFingerprintSets,
      });
    } catch (err) {
      if (effectiveProfile === 'full_course' || effectiveProfile === 'hidden_course') {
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
    const sampleFingerprints = fingerprintBundle.ownFingerprints;

    const fpReq = getSampleFingerprintRequirementsForRelease(
      loaded,
      options.examContractOverride
    );
    const canonicalFpValidation =
      fpReq.hasContract && fpReq.requiredCount !== null
        ? validateCanonicalSampleFingerprints(sampleFingerprints, {
            requiredCount: fpReq.requiredCount,
            label: fpReq.label,
          })
        : {
            ok: false,
            distinctCount: sampleFingerprints.length,
            digestSha256: null,
            errors: [],
          };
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

    const resolvedContract = resolveExamContractForRelease(
      loaded,
      options.examContractOverride
    ).contract;
    const guideDocSlug = resolveGuideDocSlugForRelease(loaded, options.examContractOverride);
    const registeredGuideDocSlugs = listRegisteredGuideDocSlugs(
      resolvedContract ?? options.examContractOverride
    );
    const effectiveAllowedDocSlugs =
      options.allowedDocSlugs ??
      (examId !== 'ccar-f' && resolvedContract
        ? new Set([...resolvedContract.allowedDocSlugs, resolvedContract.guide.docSlug])
        : undefined);
    const effectiveSkillsByLessonId = new Map<string, readonly string[]>();
    for (const bundle of loaded.lessons) {
      if (bundle.sharedCopy) {
        effectiveSkillsByLessonId.set(bundle.lesson.lesson_id, bundle.sharedCopy.entry.skills);
      }
    }

    let stepSources: SelectedStepSources[] | null =
      options.stepSources !== undefined ? [...options.stepSources] : null;
    const shouldCheckStepSources =
      options.stepSources !== undefined ||
      effectiveProfile === 'full_course' ||
      effectiveProfile === 'hidden_course' ||
      Boolean(options.withStepSources);

    const gateReport = await evaluateReleaseGates({
      loaded,
      namespace,
      releaseProfile: effectiveProfile,
      publicDir: path.resolve(publicDirInput),
      privateDir: options.privateDir ? path.resolve(options.privateDir) : undefined,
      sampleFingerprints,
      ownSampleGuideLabel: fingerprintBundle.ownGuideLabel,
      additionalSampleFingerprintSets: fingerprintBundle.siblingSets,
      fingerprintsExplicitlySupplied,
      examContractOverride: options.examContractOverride,
      isAllowedUrl: options.isAllowedUrl,
      allowedDocSlugs: effectiveAllowedDocSlugs,
      registeredGuideDocSlugs,
      pineconeAdapter: options.pineconeAdapter,
      goldenQueries: options.goldenQueries,
      enforceLatencyGate: options.enforceLatencyGate,
      ...(shouldCheckStepSources && {
        stepSources: async (index) => {
          if (options.stepSources !== undefined) {
            return summarizeStepSources(options.stepSources);
          }
          stepSources = await selectStepSources(
            loaded.lessons.map((l) => l.sharedCopy?.effectiveLesson ?? l.lesson),
            namespace,
            index,
            {
              examCode: examId,
              guideVersion: loaded.syllabus.exam_guide_version,
              contract: resolvedContract ?? undefined,
              guideDocSlug,
              registeredGuideDocSlugs,
              allowedDocSlugs: effectiveAllowedDocSlugs,
              isAllowedUrl: options.isAllowedUrl,
              effectiveSkillsByLessonId,
              useNumberedGuideHeadings: examId === 'ccar-f',
            }
          );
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
    const totalScenarios = loaded.mockExams.reduce(
      (sum, m) => sum + (m.scenarios?.length ?? 0),
      0
    );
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
    // so `activateRelease` / `openCourse` / `getReleaseStatus` can re-verify Gate 2 from Postgres.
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
      for (const scen of mock.scenarios ?? []) {
        if (scen.section_17_boundary_note) {
          scenarioBoundaryNotes[scen.scenario_id] = scen.section_17_boundary_note;
        }
      }
      for (const item of getMockExamItems(mock)) {
        if (item.section_17_boundary_note) {
          itemBoundaryNotes[item.item_id] = item.section_17_boundary_note;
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
        app.blind_solve_selected_option_id !== undefined ||
        app.blind_solve_selected_option_ids !== undefined
      ) {
        approvalBlindSolve[key] = {
          ...(app.blind_solve_status ? { blind_solve_status: app.blind_solve_status } : {}),
          ...(app.blind_solver ? { blind_solver: app.blind_solver } : {}),
          ...(app.blind_solved_at ? { blind_solved_at: app.blind_solved_at } : {}),
          ...(app.blind_solve_selected_option_id
            ? { blind_solve_selected_option_id: app.blind_solve_selected_option_id }
            : {}),
          ...(app.blind_solve_selected_option_ids
            ? { blind_solve_selected_option_ids: app.blind_solve_selected_option_ids }
            : {}),
        };
      }
    }

    const pairKey = { contentReleaseId: releaseId, pineconeNamespace: namespace };
    if (!pool) {
      const conn = resolveUnpooledConnectionString(options.databaseUrl);
      pool = await createUnpooledPool(conn);
    }
    const publishOutcome = await runPoolTransaction(pool, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [
        RELEASE_PUBLISH_LOCK_NAMESPACE,
        releaseId,
      ]);

      if (effectiveProfile === 'hidden_course' || effectiveProfile === 'fixture_slice') {
        const activeRow = await readActiveReleaseGuardRow(client, examId);
        assertProfileAllowedAgainstActiveRow(examId, effectiveProfile, activeRow);
      }

      const existingRes = await client.query<{
        id: string;
        exam_id: string;
        manifest_hash: string;
        manifest_json: Record<string, unknown>;
      }>(
        `SELECT id, exam_id, manifest_hash, manifest_json FROM content_releases WHERE id = $1 FOR UPDATE`,
        [releaseId]
      );

      if (existingRes.rows.length > 0) {
        const existingExamId = existingRes.rows[0].exam_id;
        if (existingExamId !== examId) {
          throw new ReleaseConflictError(
            `Content release "${releaseId}" already exists for exam "${existingExamId}" (attempted exam="${examId}"). Releases are append-only; publish under a new --release-id.`
          );
        }
        const existingHash = existingRes.rows[0].manifest_hash;
        if (existingHash !== loaded.manifestHash) {
          throw new ReleaseConflictError(
            `Content release "${releaseId}" already exists with a different manifest_hash (existing=${existingHash}, attempted=${loaded.manifestHash}). Releases are append-only; publish under a new --release-id.`
          );
        }

        // F10: Atomically upgrade missing sample-fingerprint binding on replay,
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
          ok: true as const,
          idempotentReplay: true,
          examId,
          examFullName: examEntry.fullName,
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
           id, exam_id, manifest_hash, version_label, status, manifest_json, created_by
         ) VALUES ($1, $2, $3, $4, 'published', $5::jsonb, $6)`,
        [
          releaseId,
          examId,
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
              ...(loaded.sharedLessonExamAnswers &&
              Object.keys(loaded.sharedLessonExamAnswers).length > 0
                ? {
                    shared_lesson_exam_answers: normalizeSharedLessonExamAnswersMap(
                      loaded.sharedLessonExamAnswers
                    ),
                  }
                : {}),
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
            ...(loaded.syllabus.topic_study_order && loaded.syllabus.topic_study_order.length > 0
              ? { topic_study_order: loaded.syllabus.topic_study_order }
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
      const contractLearnerLabels = new Map(
        (resolvedContract?.taskStatements ?? []).map(
          (ts) => [ts.taskStatementId, ts.learner_label] as const
        )
      );
      const taskStatementRows = loaded.syllabus.task_statements.map((ts) => {
        if (examId === 'ccar-f') {
          return { ...ts, learner_label: null };
        }
        const resolvedLabel =
          contractLearnerLabels.get(ts.task_statement_id)?.trim() ||
          ts.learner_label?.trim() ||
          '';
        if (!resolvedLabel) {
          throw new Error(
            `Non-Architect Task Statement "${ts.task_statement_id}" is missing required learner_label`
          );
        }
        return { ...ts, learner_label: resolvedLabel };
      });
      await batchInsertTaskStatements(client, releaseId, taskStatementRows);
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
        homeExamId: string | null;
        courseFitJson: string | null;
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
        const { lesson, assets, contentSha256, sharedCopy } = lessonBundle;
        const homeGuide = sharedCopy
          ? resolveHomeGuideMetadata(sharedCopy.homeExamId, undefined, options.examContractOverride)
          : null;
        const filterCopyRefs = (refs: ReadonlyArray<SourceRefInput>): ReadonlyArray<SourceRefInput> =>
          homeGuide
            ? refs.filter((r) => !isGuideSectionKey(r.ref_value, homeGuide.docSlug))
            : refs;

        lessonRows.push({
          lessonId: lesson.lesson_id,
          topicId: sharedCopy ? sharedCopy.entry.topic_id : lesson.topic_id,
          title: lesson.title,
          slug: lesson.slug,
          displayOrder: sharedCopy ? sharedCopy.entry.display_order : lesson.display_order,
          isLab: lesson.is_lab,
          blueprintJson: JSON.stringify(lesson),
          contentSha256,
          homeExamId: sharedCopy ? sharedCopy.homeExamId : null,
          courseFitJson: sharedCopy ? JSON.stringify(sharedCopy.courseFit) : null,
        });
        collectSourceRefs('lesson', lesson.lesson_id, filterCopyRefs(lesson.core_source_refs));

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
          collectSourceRefs(
            'lesson_asset',
            loadedAsset.asset.asset_id,
            filterCopyRefs(loadedAsset.asset.source_refs)
          );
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
        if (mock.scenarios && mock.scenarios.length > 0) {
          const orderedScenarios = [...mock.scenarios].sort(
            (a, b) => a.display_order - b.display_order
          );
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
        } else {
          for (const item of mock.items ?? []) {
            formOrder += 1;
            gradedItemRows.push({
              itemKind: 'mock_exam',
              item,
              itemHash: loaded.itemHashes.get(item.item_id)!,
              formId: mock.form_id,
              scenarioId: null,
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
        ok: true as const,
        idempotentReplay: false,
        examId,
        examFullName: examEntry.fullName,
        releaseId,
        versionLabel: loaded.manifest.version_label,
        manifestHash: loaded.manifestHash,
        pineconeNamespace: namespace,
        releaseProfile: effectiveProfile,
        gateReport,
        counts,
      };
    });

    // Disk-only scan of sibling exams' `shared-lessons` files (zero extra DB queries, #207).
    const ownHomeLessons = loaded.lessons
      .filter((b) => {
        if (b.sharedCopy) return false;
        try {
          return examOfId(b.lesson.lesson_id) === examId;
        } catch {
          return false;
        }
      })
      .map((b) => b.lesson);

    let siblingWarnings: HomeSiblingWarning[] = [];
    if (ownHomeLessons.length > 0) {
      const resolvedPublicDir = path.resolve(publicDirInput);
      const siblingCoursesDir = options.coursesDir
        ? path.resolve(options.coursesDir)
        : examId === 'ccar-f'
          ? path.join(resolvedPublicDir, 'courses')
          : path.basename(path.dirname(resolvedPublicDir)) === 'courses'
            ? path.dirname(resolvedPublicDir)
            : path.resolve('content', 'courses');
      const scanRes = await scanDependentSharedLessonsOnDisk({
        homeExamCode: examId,
        homeLessons: ownHomeLessons,
        coursesDir: siblingCoursesDir,
        editedLessonIds: new Set(ownHomeLessons.map((l) => l.lesson_id)),
      });
      siblingWarnings = scanRes.warnings;
      for (const warn of siblingWarnings) {
        console.warn(`[content-cli] [${warn.code}] ${warn.message}`);
      }
    }

    return {
      ...publishOutcome,
      ...(siblingWarnings.length > 0 ? { siblingWarnings } : {}),
    };
  } finally {
    if (pool) {
      await pool.end();
    }
  }
}

/**
 * Atomically switches an exam's `active_release` row to a registered
 * `(content_release_id, pinecone_namespace)` pair after verifying ALL Release-Blocking Gates
 * outside DB locks, then serializes under the exam-scoped transaction advisory lock, re-checks
 * the live-row guard, preserves existing `live_since`, and commits atomically in <= 12 queries
 * on a single unpooled pool.
 */
export async function activateRelease(
  options: ActivateReleaseOptions
): Promise<ActivateReleaseResult> {
  const releaseId = options.releaseId.trim();
  const namespace = options.namespace.trim();
  if (!releaseId) throw new Error('--release-id is required');
  if (!namespace) throw new Error('--namespace is required');

  const examId = normalizeExamCode(options.exam ?? 'ccar-f');
  const examEntry = getExamRegistryEntry(examId);

  if (options.releaseProfile === 'hidden_course' && examId === 'ccar-f') {
    throw new Error(
      'Release profile "hidden_course" is permanently forbidden for Architect Foundations ("ccar-f").'
    );
  }
  if (options.releaseProfile) {
    assertFixtureProfileAllowedInEnv(options.releaseProfile);
  }

  // Reuse ONE unpooled Pool across Step 1 (read snapshot) and Step 3 (atomic swap),
  // releasing the client completely BEFORE Step 2 (Pinecone Gate 3) so no DB connection/lock is held during Pinecone I/O.
  const conn = resolveUnpooledConnectionString(options.databaseUrl);
  const pool: Pool = await createUnpooledPool(conn);
  try {
    // Step 1 (4 queries): Verify pair + exam_id + live-row guard & read persisted release snapshot WITHOUT holding locks
    let persistedLoaded: Awaited<ReturnType<typeof loadPersistedReleaseForGates>>['loaded'];
    let syllabusScope: 'full' | 'subset';
    let missingItemKeys: string[];
    let multipleResponseMismatches: Array<{ itemId: string; reason: string }>;
    let persistedSampleFingerprints: PersistedSampleFingerprintsBinding;
    let manifestHashMismatch: { stored: string; recomputed: string } | null;
    let legacyPre0016ItemHashCandidates: Map<string, Set<string>>;
    let legacyPre0016SupersededWithoutNotesItemIds: Set<string>;
    let publishedBeforeContentChecks: boolean;
    let storedStepSources: StepSourceSummary[] | null;
    let precheckActiveRow: ActiveReleaseGuardRow;

    const readClient = await pool.connect();
    try {
      const precheckRes = await readClient.query<{
        pair_release_id: string | null;
        release_exam_id: string | null;
        active_exists: boolean;
        active_live_since: Date | string | null;
        active_syllabus_scope: string | null;
      }>(
        `SELECT rp.content_release_id AS pair_release_id,
                cr.exam_id AS release_exam_id,
                (ar.exam_id IS NOT NULL) AS active_exists,
                ar.live_since AS active_live_since,
                ac.metadata_json->>'syllabus_scope' AS active_syllabus_scope
           FROM (SELECT $1::text AS rid, $2::text AS ns, $3::text AS eid) q
           LEFT JOIN release_pairs rp
             ON rp.content_release_id = q.rid AND rp.pinecone_namespace = q.ns
           LEFT JOIN content_releases cr
             ON cr.id = q.rid
           LEFT JOIN active_release ar
             ON ar.exam_id = q.eid
           LEFT JOIN courses ac
             ON ac.content_release_id = ar.content_release_id`,
        [releaseId, namespace, examId]
      );
      const pre = precheckRes.rows[0];
      if (!pre?.pair_release_id) {
        throw new UnregisteredReleasePairError(
          `Release pair (${releaseId}, ${namespace}) is not registered in release_pairs. Publish it first.`
        );
      }
      const storedExamId = pre.release_exam_id ? normalizeExamCode(pre.release_exam_id) : null;
      if (storedExamId !== examId) {
        throw new Error(
          `Release "${releaseId}" belongs to exam "${storedExamId ?? 'unknown'}", not requested --exam "${examId}". Pass --exam ${storedExamId ?? '<code>'} explicitly.`
        );
      }
      precheckActiveRow = {
        exists: Boolean(pre.active_exists),
        liveSince: pre.active_live_since,
        syllabusScope: pre.active_syllabus_scope,
      };

      const persisted = await loadPersistedReleaseForGates(readClient, releaseId);
      persistedLoaded = persisted.loaded;
      syllabusScope = persisted.syllabusScope;
      missingItemKeys = persisted.missingItemKeys;
      multipleResponseMismatches = persisted.multipleResponseMismatches;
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
      // Published before Step sources existed (legacy ccar-f): the Tutor works with it as it did then.
      if (
        examId === 'ccar-f' &&
        storedStepSources.length === 0 &&
        !persisted.publishedWithStepSources
      ) {
        storedStepSources = null;
      }
    } finally {
      readClient.release();
    }

    const effectiveProfile: ReleaseProfile =
      options.releaseProfile ?? (syllabusScope === 'full' ? 'full_course' : 'fixture_slice');

    assertFixtureProfileAllowedInEnv(effectiveProfile);
    assertProfileAllowedAgainstActiveRow(examId, effectiveProfile, precheckActiveRow);

    // Optional file-backed --fingerprints-file verification on activate (bound to immutable release)
    let explicitSampleFingerprints: ReadonlyArray<SampleQuestionFingerprint> | undefined =
      options.sampleFingerprints;
    const fingerprintsExplicitlySupplied = Boolean(
      options.fingerprintsFile || options.sampleFingerprints !== undefined
    );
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

    // Step 2: Evaluate ALL release gates (including Gate 0 + Pinecone anchors & golden eval) BEFORE acquiring DB lock
    const gateReport = await evaluateReleaseGates({
      loaded: persistedLoaded,
      namespace,
      releaseProfile: effectiveProfile,
      sampleFingerprints: explicitSampleFingerprints,
      fingerprintsExplicitlySupplied,
      examContractOverride: options.examContractOverride,
      isAllowedUrl: options.isAllowedUrl,
      allowedDocSlugs: options.allowedDocSlugs,
      persistedSampleFingerprints,
      missingItemKeys,
      multipleResponseMismatches,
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

    if (options.onBeforeCommitLock) {
      await options.onBeforeCommitLock();
    }

    // Step 3 (7 queries including BEGIN/COMMIT): Serialize via exam advisory lock, re-check guards, and swap atomically
    return await runPoolTransaction(pool, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [
        EXAM_LIFECYCLE_LOCK_NAMESPACE,
        examId,
      ]);

      const lockedRes = await client.query<{
        pair_release_id: string | null;
        release_exam_id: string | null;
        active_exists: boolean;
        prev_release_id: string | null;
        prev_namespace: string | null;
        active_live_since: Date | string | null;
        active_syllabus_scope: string | null;
      }>(
        `SELECT rp.content_release_id AS pair_release_id,
                cr.exam_id AS release_exam_id,
                (ar.exam_id IS NOT NULL) AS active_exists,
                ar.content_release_id AS prev_release_id,
                ar.pinecone_namespace AS prev_namespace,
                ar.live_since AS active_live_since,
                ac.metadata_json->>'syllabus_scope' AS active_syllabus_scope
           FROM (SELECT $1::text AS rid, $2::text AS ns, $3::text AS eid) q
           LEFT JOIN release_pairs rp
             ON rp.content_release_id = q.rid AND rp.pinecone_namespace = q.ns
           LEFT JOIN content_releases cr
             ON cr.id = q.rid
           LEFT JOIN active_release ar
             ON ar.exam_id = q.eid
           LEFT JOIN courses ac
             ON ac.content_release_id = ar.content_release_id`,
        [releaseId, namespace, examId]
      );

      const locked = lockedRes.rows[0];
      if (!locked?.pair_release_id) {
        throw new UnregisteredReleasePairError(
          `Release pair (${releaseId}, ${namespace}) is not registered in release_pairs. Publish it first.`
        );
      }
      if (locked.release_exam_id !== examId) {
        throw new Error(
          `Release "${releaseId}" belongs to exam "${locked.release_exam_id ?? 'unknown'}", not "${examId}".`
        );
      }

      // Repeat live-profile guard under the exam advisory lock so a concurrent open-course
      // can NEVER be overwritten by a racing hidden_course or fixture_slice activation!
      assertProfileAllowedAgainstActiveRow(examId, effectiveProfile, {
        exists: Boolean(locked.active_exists),
        liveSince: locked.active_live_since,
        syllabusScope: locked.active_syllabus_scope,
      });

      const previous: ReleasePairPointer | null =
        locked.active_exists && locked.prev_release_id && locked.prev_namespace
          ? {
              contentReleaseId: locked.prev_release_id,
              pineconeNamespace: locked.prev_namespace,
            }
          : null;

      // Single UPDATE: mark target 'published' and supersede ONLY this exam's previous release
      await client.query(
        `UPDATE content_releases
            SET status = CASE
                           WHEN id = $1 THEN 'published'
                           WHEN id = $2 AND status = 'published' THEN 'superseded'
                           ELSE status
                         END
          WHERE exam_id = $3
            AND (id = $1 OR ($2::text IS NOT NULL AND id = $2 AND status = 'published'))`,
        [
          releaseId,
          previous && previous.contentReleaseId !== releaseId ? previous.contentReleaseId : null,
          examId,
        ]
      );

      // Upsert per-exam active_release row using registry liveRowId, preserving existing live_since/actor/reason
      const upsertRes = await client.query<{ live_since: Date | null }>(
        `INSERT INTO active_release (
           singleton_id, exam_id, content_release_id, pinecone_namespace, activated_by, activated_at
         ) VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (exam_id) DO UPDATE
           SET content_release_id = EXCLUDED.content_release_id,
               pinecone_namespace = EXCLUDED.pinecone_namespace,
               activated_by = EXCLUDED.activated_by,
               activated_at = now()
         RETURNING live_since`,
        [examEntry.liveRowId, examId, releaseId, namespace, options.actor ?? null]
      );

      await client.query(
        `INSERT INTO release_activation_history (
           action, content_release_id, pinecone_namespace, actor, reason
         ) VALUES ('activate', $1, $2, $3, $4)`,
        [releaseId, namespace, options.actor ?? null, options.reason ?? null]
      );

      const liveSince = upsertRes.rows[0]?.live_since ?? null;
      return {
        ok: true,
        action: 'activate',
        examId,
        examFullName: examEntry.fullName,
        liveSince: liveSince ? new Date(liveSince).toISOString() : null,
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
 * Opens a hidden non-Architect exam (`live_since = now()`) after running full `full_course`
 * Gates 0–3 on its persisted active release outside DB locks, then verifying under the
 * exam-scoped transaction advisory lock that the gated release/namespace, history identity,
 * and hidden state have not changed concurrently (retrying from fresh gates on any concurrent
 * transition so an ungated release can never be exposed).
 */
export async function openCourse(options: OpenCourseOptions): Promise<OpenCourseResult> {
  const examId = normalizeExamCode(options.exam);
  const examEntry = getExamRegistryEntry(examId);
  if (examId === 'ccar-f') {
    throw new Error(
      'Cannot run open-course on Architect Foundations ("ccar-f"): row 1 is permanently live.'
    );
  }
  const reason = options.reason?.trim();
  if (!reason) {
    throw new Error('open-course requires a non-empty --reason <text>.');
  }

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
          namespace: '',
          releaseProfile: 'full_course',
          code: 'GATE0_MISSING_SAMPLE_FINGERPRINTS',
          message: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  const conn = resolveUnpooledConnectionString(options.databaseUrl);
  const pool: Pool = await createUnpooledPool(conn);
  try {
    for (let attempt = 0; attempt < MAX_OPEN_COURSE_CONCURRENT_RETRIES; attempt++) {
      // Step 1: Read active_release snapshot, latest activation history ID, and persisted release WITHOUT locks
      let activeReleaseId: string;
      let activeNamespace: string;
      let snapshotLatestHistoryId: string | null;
      let persisted: Awaited<ReturnType<typeof loadPersistedReleaseForGates>>;
      let storedStepSources: StepSourceSummary[];

      const readClient = await pool.connect();
      try {
        const snapRes = await readClient.query<{
          content_release_id: string;
          pinecone_namespace: string;
          live_since: Date | null;
          live_changed_by: string | null;
          live_reason: string | null;
          latest_history_id: string | null;
        }>(
          `SELECT ar.content_release_id,
                  ar.pinecone_namespace,
                  ar.live_since,
                  ar.live_changed_by,
                  ar.live_reason,
                  (
                    SELECT MAX(h.id)::text
                      FROM release_activation_history h
                      JOIN content_releases cr ON cr.id = h.content_release_id
                     WHERE cr.exam_id = $1
                  ) AS latest_history_id
             FROM active_release ar
            WHERE ar.exam_id = $1
            LIMIT 1`,
          [examId]
        );
        const snap = snapRes.rows[0];
        if (!snap) {
          throw new Error(
            `Cannot open-course: exam "${examId}" (${examEntry.fullName}) is not activated. Publish and activate a release first.`
          );
        }
        if (snap.live_since !== null) {
          return {
            ok: true,
            action: 'open-course',
            examId,
            examFullName: examEntry.fullName,
            alreadyLive: true,
            active: {
              contentReleaseId: snap.content_release_id,
              pineconeNamespace: snap.pinecone_namespace,
            },
            liveSince: new Date(snap.live_since).toISOString(),
            liveChangedBy: snap.live_changed_by,
            liveReason: snap.live_reason,
            retriedCount: attempt,
          };
        }

        activeReleaseId = snap.content_release_id;
        activeNamespace = snap.pinecone_namespace;
        snapshotLatestHistoryId = snap.latest_history_id;

        persisted = await loadPersistedReleaseForGates(readClient, activeReleaseId);
        storedStepSources = await readStoredStepSourceSummaries(readClient, {
          contentReleaseId: activeReleaseId,
          pineconeNamespace: activeNamespace,
        });
      } finally {
        readClient.release();
      }

      // Step 2: Run full `full_course` Gates 0–3 (+ optional #207 extraOpenChecks hook) OUTSIDE DB locks
      const extraBlockers = options.extraOpenChecks
        ? await options.extraOpenChecks({
            examId,
            contentReleaseId: activeReleaseId,
            pineconeNamespace: activeNamespace,
            loaded: persisted.loaded,
          })
        : [];

      const gateReport = await evaluateReleaseGates({
        loaded: persisted.loaded,
        namespace: activeNamespace,
        releaseProfile: 'full_course',
        sampleFingerprints: explicitSampleFingerprints,
        fingerprintsExplicitlySupplied: Boolean(
          options.fingerprintsFile || options.sampleFingerprints !== undefined
        ),
        examContractOverride: options.examContractOverride,
        isAllowedUrl: options.isAllowedUrl,
        allowedDocSlugs: options.allowedDocSlugs,
        extraBlockers,
        persistedSampleFingerprints: persisted.persistedSampleFingerprints,
        missingItemKeys: persisted.missingItemKeys,
        multipleResponseMismatches: persisted.multipleResponseMismatches,
        manifestHashMismatch: persisted.manifestHashMismatch,
        legacyPre0016ItemHashCandidates: persisted.legacyPre0016ItemHashCandidates,
        legacyPre0016SupersededWithoutNotesItemIds:
          persisted.legacyPre0016SupersededWithoutNotesItemIds,
        publishedBeforeContentChecks: false,
        pineconeAdapter: options.pineconeAdapter,
        goldenQueries: options.goldenQueries,
        enforceLatencyGate: options.enforceLatencyGate,
        stepSources: async () =>
          options.stepSources ? summarizeStepSources(options.stepSources) : storedStepSources,
      });

      if (!gateReport.ok) {
        throw new ReleaseGateError(gateReport);
      }

      if (options.onBeforeCommitLock) {
        await options.onBeforeCommitLock(attempt);
      }

      // Step 3: Serialize under exam-scoped advisory lock and verify state did not change concurrently
      const commitOutcome = await runPoolTransaction(pool, async (client) => {
        await client.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [
          EXAM_LIFECYCLE_LOCK_NAMESPACE,
          examId,
        ]);

        const lockedRes = await client.query<{
          content_release_id: string;
          pinecone_namespace: string;
          live_since: Date | null;
          live_changed_by: string | null;
          live_reason: string | null;
          latest_history_id: string | null;
        }>(
          `SELECT ar.content_release_id,
                  ar.pinecone_namespace,
                  ar.live_since,
                  ar.live_changed_by,
                  ar.live_reason,
                  (
                    SELECT MAX(h.id)::text
                      FROM release_activation_history h
                      JOIN content_releases cr ON cr.id = h.content_release_id
                     WHERE cr.exam_id = $1
                  ) AS latest_history_id
             FROM active_release ar
            WHERE ar.exam_id = $1
            LIMIT 1`,
          [examId]
        );
        const locked = lockedRes.rows[0];
        if (!locked) {
          throw new Error(
            `Cannot open-course: exam "${examId}" no longer has an active release row.`
          );
        }
        if (locked.live_since !== null) {
          return {
            kind: 'already_live' as const,
            result: {
              ok: true as const,
              action: 'open-course' as const,
              examId,
              examFullName: examEntry.fullName,
              alreadyLive: true,
              active: {
                contentReleaseId: locked.content_release_id,
                pineconeNamespace: locked.pinecone_namespace,
              },
              liveSince: new Date(locked.live_since).toISOString(),
              liveChangedBy: locked.live_changed_by,
              liveReason: locked.live_reason,
              retriedCount: attempt,
            },
          };
        }
        if (
          locked.content_release_id !== activeReleaseId ||
          locked.pinecone_namespace !== activeNamespace ||
          locked.latest_history_id !== snapshotLatestHistoryId
        ) {
          return { kind: 'retry' as const };
        }

        const updatedRes = await client.query<{ live_since: Date }>(
          `UPDATE active_release
              SET live_since = now(),
                  live_changed_by = $2,
                  live_reason = $3
            WHERE exam_id = $1
            RETURNING live_since`,
          [examId, options.actor ?? null, reason]
        );
        const openedAt = new Date(updatedRes.rows[0].live_since).toISOString();
        return {
          kind: 'opened' as const,
          result: {
            ok: true as const,
            action: 'open-course' as const,
            examId,
            examFullName: examEntry.fullName,
            alreadyLive: false,
            active: {
              contentReleaseId: activeReleaseId,
              pineconeNamespace: activeNamespace,
            },
            liveSince: openedAt,
            liveChangedBy: options.actor ?? null,
            liveReason: reason,
            retriedCount: attempt,
            gateReport,
          },
        };
      });

      if (commitOutcome.kind !== 'retry') {
        return commitOutcome.result;
      }
    }

    throw new ReleaseConflictError(
      `open-course for "${examId}" observed concurrent lifecycle transitions across ${MAX_OPEN_COURSE_CONCURRENT_RETRIES} attempts; aborting without changing visibility.`
    );
  } finally {
    await pool.end();
  }
}

/**
 * Hides a live non-Architect exam by clearing `active_release.live_since` to NULL under
 * the exam-scoped advisory lock, leaving `active_release`, `chosen_exam_id`, attempts,
 * and all Learner rows intact.
 */
export async function hideCourse(options: HideCourseOptions): Promise<HideCourseResult> {
  const examId = normalizeExamCode(options.exam);
  const examEntry = getExamRegistryEntry(examId);
  if (examId === 'ccar-f') {
    throw new Error(
      'Cannot run hide-course on Architect Foundations ("ccar-f"): row 1 is permanently live.'
    );
  }
  const reason = options.reason?.trim();
  if (!reason) {
    throw new Error('hide-course requires a non-empty --reason <text>.');
  }

  return withUnpooledTransaction(options.databaseUrl, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [
      EXAM_LIFECYCLE_LOCK_NAMESPACE,
      examId,
    ]);

    const activeRes = await client.query<{
      content_release_id: string;
      pinecone_namespace: string;
      live_since: Date | null;
      live_changed_by: string | null;
      live_reason: string | null;
    }>(
      `SELECT content_release_id, pinecone_namespace, live_since, live_changed_by, live_reason
         FROM active_release
        WHERE exam_id = $1
        LIMIT 1`,
      [examId]
    );

    const row = activeRes.rows[0];
    if (!row) {
      throw new Error(
        `Cannot hide-course: exam "${examId}" (${examEntry.fullName}) has no active release.`
      );
    }

    const active: ReleasePairPointer = {
      contentReleaseId: row.content_release_id,
      pineconeNamespace: row.pinecone_namespace,
    };

    if (row.live_since === null) {
      return {
        ok: true,
        action: 'hide-course',
        examId,
        examFullName: examEntry.fullName,
        alreadyHidden: true,
        active,
        liveSince: null,
        liveChangedBy: row.live_changed_by,
        liveReason: row.live_reason,
      };
    }

    await client.query(
      `UPDATE active_release
          SET live_since = NULL,
              live_changed_by = $2,
              live_reason = $3
        WHERE exam_id = $1`,
      [examId, options.actor ?? null, reason]
    );

    return {
      ok: true,
      action: 'hide-course',
      examId,
      examFullName: examEntry.fullName,
      alreadyHidden: false,
      active,
      liveSince: null,
      liveChangedBy: options.actor ?? null,
      liveReason: reason,
    };
  });
}

/**
 * Toggles `learners.can_open_hidden_courses` for a single non-guest Learner matched
 * case- and whitespace-insensitively by email; refuses with zero writes unless exactly
 * one row matches.
 */
export async function setPreviewAccess(
  options: SetPreviewAccessOptions
): Promise<SetPreviewAccessResult> {
  const email = options.email?.trim();
  if (!email) {
    throw new Error('preview-access requires a non-empty --email <address>.');
  }

  return withUnpooledTransaction(options.databaseUrl, async (client) => {
    const matchRes = await client.query<{
      id: string;
      email: string | null;
    }>(
      `SELECT id, email
         FROM learners
        WHERE is_guest = FALSE
          AND LOWER(TRIM(email)) = LOWER(TRIM($1))
          FOR UPDATE`,
      [email]
    );

    if (matchRes.rows.length === 0) {
      throw new Error(
        `preview-access refused: no non-guest learner matches email "${email}" (zero writes performed).`
      );
    }
    if (matchRes.rows.length > 1) {
      throw new Error(
        `preview-access refused: ${matchRes.rows.length} non-guest learners match email "${email}" (expected exactly 1; zero writes performed).`
      );
    }

    const learner = matchRes.rows[0];
    await client.query(
      `UPDATE learners
          SET can_open_hidden_courses = $2,
              updated_at = now()
        WHERE id = $1`,
      [learner.id, options.enabled]
    );

    return {
      ok: true,
      action: 'preview-access',
      learnerId: learner.id,
      email: learner.email ?? email,
      canOpenHiddenCourses: options.enabled,
    };
  });
}

interface ActivationHistoryEntryRow {
  id: string;
  action: 'activate' | 'rollback';
  content_release_id: string;
  pinecone_namespace: string;
  status: string;
  created_at?: Date | string;
}

function computeImplicitRollbackCandidateFromHistory(
  rows: ReadonlyArray<ActivationHistoryEntryRow>,
  current: ReleasePairPointer
): ReleasePairPointer | null {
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
  for (const row of rows) {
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

  for (let i = activeStack.length - 1; i >= 0; i--) {
    const entry = activeStack[i];
    if (
      entry.contentReleaseId === current.contentReleaseId &&
      entry.pineconeNamespace === current.pineconeNamespace
    ) {
      continue;
    }
    if (entry.status === 'rolled_back') continue;
    return {
      contentReleaseId: entry.contentReleaseId,
      pineconeNamespace: entry.pineconeNamespace,
    };
  }
  return null;
}

async function isPairAllowedByPreOpenFloor(
  client: PoolClient | Pool,
  examId: string,
  liveSince: Date | string,
  target: ReleasePairPointer
): Promise<{ allowed: boolean; openingPair: ReleasePairPointer | null }> {
  const openingRes = await client.query<{
    id: string;
    content_release_id: string;
    pinecone_namespace: string;
  }>(
    `SELECT h.id::text, h.content_release_id, h.pinecone_namespace
       FROM release_activation_history h
       JOIN content_releases cr ON cr.id = h.content_release_id
      WHERE cr.exam_id = $1
        AND h.action IN ('activate', 'rollback')
        AND h.created_at <= $2
      ORDER BY h.id DESC
      LIMIT 1`,
    [examId, liveSince]
  );

  const opening = openingRes.rows[0];
  if (!opening) {
    return { allowed: false, openingPair: null };
  }
  const openingPair: ReleasePairPointer = {
    contentReleaseId: opening.content_release_id,
    pineconeNamespace: opening.pinecone_namespace,
  };
  if (
    target.contentReleaseId === openingPair.contentReleaseId &&
    target.pineconeNamespace === openingPair.pineconeNamespace
  ) {
    return { allowed: true, openingPair };
  }

  const postOpenActivateRes = await client.query(
    `SELECT 1
       FROM release_activation_history h
       JOIN content_releases cr ON cr.id = h.content_release_id
      WHERE cr.exam_id = $1
        AND h.content_release_id = $2
        AND h.pinecone_namespace = $3
        AND h.action = 'activate'
        AND h.id > $4::bigint
      LIMIT 1`,
    [examId, target.contentReleaseId, target.pineconeNamespace, opening.id]
  );
  return { allowed: postOpenActivateRes.rows.length > 0, openingPair };
}

/**
 * Atomically rolls back an exam's `active_release` row either to an explicit registered
 * `(toReleaseId, namespace)` pair belonging to that exam or to the immediately previous
 * activated pair from that exam's history, enforcing the pre-open rollback floor whenever
 * `live_since IS NOT NULL` and serializing under the exam-scoped advisory lock.
 */
export async function rollbackRelease(
  options: RollbackReleaseOptions = {}
): Promise<RollbackReleaseResult> {
  const hasReleaseId = Boolean(options.toReleaseId?.trim());
  const hasNamespace = Boolean(options.namespace?.trim());
  if (hasReleaseId !== hasNamespace) {
    throw new Error('rollback requires both --to-release-id and --namespace when specifying an explicit target');
  }

  const explicitExamId =
    options.exam !== undefined ? normalizeExamCode(options.exam) : undefined;

  return withUnpooledTransaction(options.databaseUrl, async (client) => {
    let examId: ExamCode;
    if (explicitExamId !== undefined) {
      examId = explicitExamId;
    } else {
      const countRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM active_release`
      );
      if ((countRes.rows[0]?.cnt ?? 0) >= 2) {
        throw new Error(
          'rollback requires --exam <code> once 2 or more exams have active_release rows.'
        );
      }
      examId = 'ccar-f';
    }

    const examEntry = getExamRegistryEntry(examId);

    await client.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [
      EXAM_LIFECYCLE_LOCK_NAMESPACE,
      examId,
    ]);

    // Re-check 2+ row guard under lock when --exam was omitted
    if (explicitExamId === undefined) {
      const countRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM active_release`
      );
      if ((countRes.rows[0]?.cnt ?? 0) >= 2) {
        throw new Error(
          'rollback requires --exam <code> once 2 or more exams have active_release rows.'
        );
      }
    }

    const activeRes = await client.query<{
      content_release_id: string;
      pinecone_namespace: string;
      live_since: Date | null;
    }>(
      `SELECT content_release_id, pinecone_namespace, live_since
         FROM active_release
        WHERE exam_id = $1
          FOR UPDATE`,
      [examId]
    );

    if (activeRes.rows.length === 0) {
      throw new Error(`Cannot rollback: no active release is currently configured for exam "${examId}"`);
    }

    const activeRow = activeRes.rows[0];
    const previous: ReleasePairPointer = {
      contentReleaseId: activeRow.content_release_id,
      pineconeNamespace: activeRow.pinecone_namespace,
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

      const relExamRes = await client.query<{ exam_id: string }>(
        `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
        [targetReleaseId]
      );
      if (relExamRes.rows.length > 0 && relExamRes.rows[0].exam_id !== examId) {
        throw new Error(
          `Cannot rollback exam "${examId}": target release "${targetReleaseId}" belongs to exam "${relExamRes.rows[0].exam_id}".`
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
        `SELECT 1
           FROM release_activation_history h
           JOIN content_releases cr ON cr.id = h.content_release_id
          WHERE cr.exam_id = $1
            AND h.content_release_id = $2
            AND h.pinecone_namespace = $3
            AND h.action = 'activate'
          LIMIT 1`,
        [examId, targetReleaseId, targetNamespace]
      );
      if (priorActivateRes.rows.length === 0) {
        throw new Error(
          `Cannot rollback: target pair (${targetReleaseId}, ${targetNamespace}) has never been gate-verified and activated for exam "${examId}"`
        );
      }
      target = { contentReleaseId: targetReleaseId, pineconeNamespace: targetNamespace };
    } else {
      const histRes = await client.query<ActivationHistoryEntryRow>(
        `SELECT h.id::text, h.action, h.content_release_id, h.pinecone_namespace, cr.status
           FROM release_activation_history h
           JOIN content_releases cr ON cr.id = h.content_release_id
          WHERE cr.exam_id = $1
          ORDER BY h.id ASC`,
        [examId]
      );

      const candidate = computeImplicitRollbackCandidateFromHistory(histRes.rows, previous);
      if (!candidate) {
        throw new Error(
          `Cannot rollback: no prior non-rolled-back release pair exists in activation history for exam "${examId}"`
        );
      }
      target = candidate;
    }

    // Enforce pre-open rollback floor under the exam advisory lock whenever `live_since IS NOT NULL`
    if (activeRow.live_since !== null) {
      const floorCheck = await isPairAllowedByPreOpenFloor(
        client,
        examId,
        activeRow.live_since,
        target
      );
      if (!floorCheck.allowed) {
        throw new Error(
          `Cannot rollback live exam "${examId}" to pre-open release pair (${target.contentReleaseId}, ${target.pineconeNamespace}): run hide-course --exam ${examId} --reason "<reason>" first before rolling back before the release that opened the course.`
        );
      }
    }

    if (previous.contentReleaseId !== target.contentReleaseId) {
      await client.query(
        `UPDATE content_releases SET status = 'rolled_back' WHERE id = $1 AND exam_id = $2`,
        [previous.contentReleaseId, examId]
      );
    }

    await client.query(
      `UPDATE content_releases SET status = 'published' WHERE id = $1 AND exam_id = $2`,
      [target.contentReleaseId, examId]
    );

    await client.query(
      `UPDATE active_release
          SET content_release_id = $1,
              pinecone_namespace = $2,
              activated_by = $3,
              activated_at = now()
        WHERE exam_id = $4`,
      [target.contentReleaseId, target.pineconeNamespace, options.actor ?? null, examId]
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
      examId,
      examFullName: examEntry.fullName,
      active: target,
      previous,
    };
  });
}

async function computeRollbackSafeDeployFloor(
  pool: Pool
): Promise<RollbackSafeDeployFloor> {
  // Tier 1: 'multi_response' (requires #201 or later) — check information_schema.columns first!
  const colCheck = await pool.query<{ exists: number }>(
    `SELECT 1 AS exists
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'items'
        AND column_name = 'pick_count'
      LIMIT 1`
  );
  if (colCheck.rows.length > 0) {
    const mrRes = await pool.query<{ exists: number }>(
      `SELECT 1 AS exists
         FROM items i
        WHERE i.pick_count > 1
          AND (
            EXISTS (
              SELECT 1 FROM active_release ar
               WHERE ar.content_release_id = i.content_release_id
            )
            OR EXISTS (
              SELECT 1 FROM attempts a
               WHERE a.pinned_content_release_id = i.content_release_id
            )
          )
        LIMIT 1`
    );
    if (mrRes.rows.length > 0) {
      return 'multi_response';
    }
  }

  // Tier 2: 'multi_exam' (requires #200 or later)
  const meRes = await pool.query<{ has_multi_exam: boolean }>(
    `SELECT (
       EXISTS (
         SELECT 1 FROM learners
          WHERE chosen_exam_id IS NOT NULL AND chosen_exam_id <> 'ccar-f'
          LIMIT 1
       )
       OR EXISTS (
         SELECT 1 FROM attempts a
         JOIN content_releases r ON r.id = a.pinned_content_release_id
          WHERE r.exam_id <> 'ccar-f'
          LIMIT 1
       )
       OR EXISTS (
         SELECT 1 FROM tutor_sessions s
         JOIN content_releases r ON r.id = s.pinned_content_release_id
          WHERE r.exam_id <> 'ccar-f'
          LIMIT 1
       )
     ) AS has_multi_exam`
  );
  if (meRes.rows[0]?.has_multi_exam) {
    return 'multi_exam';
  }

  return 'any';
}

export async function getReleaseStatus(options?: {
  databaseUrl?: string;
  /** Optional test-only exam contract override DI (e.g., Scenario-enabled `demo-f`). */
  examContractOverride?: ExamContract;
}): Promise<ReleaseStatusResult> {
  const conn = resolveUnpooledConnectionString(options?.databaseUrl);
  const pool = await createUnpooledPool(conn);
  try {
    const activeRowsRes = await pool.query<{
      singleton_id: number;
      exam_id: string;
      content_release_id: string;
      pinecone_namespace: string;
      activated_by: string | null;
      activated_at: Date;
      live_since: Date | null;
      live_changed_by: string | null;
      live_reason: string | null;
    }>(
      `SELECT singleton_id, exam_id, content_release_id, pinecone_namespace,
              activated_by, activated_at, live_since, live_changed_by, live_reason
         FROM active_release
        ORDER BY singleton_id ASC`
    );

    const releasesRes = await pool.query<{
      id: string;
      exam_id: string;
      version_label: string;
      manifest_hash: string;
      status: string;
      created_by: string | null;
      published_at: Date;
    }>(
      `SELECT id, exam_id, version_label, manifest_hash, status, created_by, published_at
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
      exam_id: string;
      action: 'activate' | 'rollback';
      content_release_id: string;
      pinecone_namespace: string;
      actor: string | null;
      reason: string | null;
      created_at: Date;
    }>(
      `SELECT h.id::text, cr.exam_id, h.action, h.content_release_id, h.pinecone_namespace,
              h.actor, h.reason, h.created_at
         FROM release_activation_history h
         JOIN content_releases cr ON cr.id = h.content_release_id
        ORDER BY h.id DESC
        LIMIT 50`
    );

    const allHistAscRes = await pool.query<ActivationHistoryEntryRow & { exam_id: string }>(
      `SELECT h.id::text, cr.exam_id, h.action, h.content_release_id, h.pinecone_namespace, cr.status
         FROM release_activation_history h
         JOIN content_releases cr ON cr.id = h.content_release_id
        ORDER BY h.id ASC`
    );
    const histAscByExam = new Map<string, ActivationHistoryEntryRow[]>();
    for (const row of allHistAscRes.rows) {
      const list = histAscByExam.get(row.exam_id) ?? [];
      list.push(row);
      histAscByExam.set(row.exam_id, list);
    }

    const activeRowByExam = new Map(activeRowsRes.rows.map((r) => [r.exam_id, r] as const));
    const registeredExams = listRegisteredExams();
    const seenExamIds = new Set<string>();
    const orderedExams: Array<{
      examId: string;
      fullName: string;
      shortName: string;
      liveRowId: number | null;
    }> = [];

    for (const reg of registeredExams) {
      seenExamIds.add(reg.code);
      orderedExams.push({
        examId: reg.code,
        fullName: reg.fullName,
        shortName: reg.shortName,
        liveRowId: reg.liveRowId,
      });
    }
    for (const row of activeRowsRes.rows) {
      if (!seenExamIds.has(row.exam_id)) {
        seenExamIds.add(row.exam_id);
        orderedExams.push({
          examId: row.exam_id,
          fullName: row.exam_id,
          shortName: row.exam_id,
          liveRowId: row.singleton_id,
        });
      }
    }

    const differingCopiesRes = await pool.query<{
      exam_id: string;
      lesson_id: string;
    }>(
      `SELECT copy_ar.exam_id,
              copy_l.lesson_id
         FROM active_release copy_ar
         JOIN lessons copy_l
           ON copy_l.content_release_id = copy_ar.content_release_id
         LEFT JOIN active_release home_ar
           ON home_ar.exam_id = (to_jsonb(copy_l) ->> 'home_exam_id')
         LEFT JOIN lessons home_l
           ON home_l.content_release_id = home_ar.content_release_id
          AND home_l.lesson_id = copy_l.lesson_id
        WHERE (to_jsonb(copy_l) ->> 'home_exam_id') IS NOT NULL
          AND (home_l.content_sha256 IS NULL OR home_l.content_sha256 <> copy_l.content_sha256)
        ORDER BY copy_ar.exam_id ASC, copy_l.lesson_id ASC`
    );
    const differingCopiesByExam = new Map<string, string[]>();
    for (const row of differingCopiesRes.rows) {
      const list = differingCopiesByExam.get(row.exam_id) ?? [];
      list.push(row.lesson_id);
      differingCopiesByExam.set(row.exam_id, list);
    }

    const exams: ReleaseStatusExamEntry[] = [];
    const gapClient = await pool.connect();
    try {
      for (const meta of orderedExams) {
        const ar = activeRowByExam.get(meta.examId);
        if (!ar) {
          exams.push({
            examId: meta.examId,
            fullName: meta.fullName,
            shortName: meta.shortName,
            liveRowId: meta.liveRowId,
            state: 'not_activated',
            liveSince: null,
            liveChangedBy: null,
            liveReason: null,
            active: null,
            implicitRollbackTarget: null,
            differingSharedLessonCopies: [],
            openGaps: null,
          });
          continue;
        }

        const isRow1 = ar.singleton_id === 1;
        const isLive = isRow1 || ar.live_since !== null;
        const state: 'live' | 'hidden' = isLive ? 'live' : 'hidden';
        const activePair: ReleasePairPointer = {
          contentReleaseId: ar.content_release_id,
          pineconeNamespace: ar.pinecone_namespace,
        };

        let implicitRollbackTarget = computeImplicitRollbackCandidateFromHistory(
          histAscByExam.get(meta.examId) ?? [],
          activePair
        );
        if (implicitRollbackTarget && ar.live_since !== null) {
          const floorCheck = await isPairAllowedByPreOpenFloor(
            gapClient,
            meta.examId,
            ar.live_since,
            implicitRollbackTarget
          );
          if (!floorCheck.allowed) {
            implicitRollbackTarget = null;
          }
        }

        let openGaps: SafeAggregateOpenGaps | null = null;
        if (!isRow1 && ar.live_since === null) {
          if (!isRegisteredExamCode(meta.examId)) {
            openGaps = {
              readyToOpen: false,
              blockerCount: 1,
              blockerCountsByCode: { STATUS_UNREGISTERED_EXAM_CONTRACT: 1 },
              blockerCountsByCategory: { release_inventory: 1 },
            };
          } else {
            try {
              const persisted = await loadPersistedReleaseForGates(
                gapClient,
                ar.content_release_id
              );
              const storedStepSources = await readStoredStepSourceSummaries(gapClient, activePair);
              openGaps = await evaluateDbOnlyOpenGaps({
                loaded: persisted.loaded,
                namespace: ar.pinecone_namespace,
                persistedSampleFingerprints: persisted.persistedSampleFingerprints,
                missingItemKeys: persisted.missingItemKeys,
                multipleResponseMismatches: persisted.multipleResponseMismatches,
                manifestHashMismatch: persisted.manifestHashMismatch,
                legacyPre0016ItemHashCandidates: persisted.legacyPre0016ItemHashCandidates,
                legacyPre0016SupersededWithoutNotesItemIds:
                  persisted.legacyPre0016SupersededWithoutNotesItemIds,
                storedStepSources,
                examContractOverride: options?.examContractOverride,
              });
            } catch (err) {
              if (err instanceof UnknownExamCodeError) {
                openGaps = {
                  readyToOpen: false,
                  blockerCount: 1,
                  blockerCountsByCode: { STATUS_UNREGISTERED_EXAM_CONTRACT: 1 },
                  blockerCountsByCategory: { release_inventory: 1 },
                };
              } else {
                throw err;
              }
            }
          }
        }

        exams.push({
          examId: meta.examId,
          fullName: meta.fullName,
          shortName: meta.shortName,
          liveRowId: ar.singleton_id,
          state,
          liveSince: ar.live_since ? new Date(ar.live_since).toISOString() : null,
          liveChangedBy: ar.live_changed_by,
          liveReason: ar.live_reason,
          active: {
            contentReleaseId: ar.content_release_id,
            pineconeNamespace: ar.pinecone_namespace,
            activatedBy: ar.activated_by,
            activatedAt: new Date(ar.activated_at).toISOString(),
          },
          implicitRollbackTarget,
          differingSharedLessonCopies: differingCopiesByExam.get(meta.examId) ?? [],
          openGaps,
        });
      }
    } finally {
      gapClient.release();
    }

    const rollbackSafeDeployFloor = await computeRollbackSafeDeployFloor(pool);

    const row1 = activeRowsRes.rows.find((r) => r.singleton_id === 1);
    return {
      ok: true,
      active: row1
        ? {
            contentReleaseId: row1.content_release_id,
            pineconeNamespace: row1.pinecone_namespace,
            activatedBy: row1.activated_by,
            activatedAt: new Date(row1.activated_at).toISOString(),
          }
        : null,
      releases: releasesRes.rows.map((r) => ({
        id: r.id,
        examId: r.exam_id,
        versionLabel: r.version_label,
        manifestHash: r.manifest_hash,
        status: r.status,
        createdBy: r.created_by,
        publishedAt: r.published_at.toISOString(),
        namespaces: nsByRelease.get(r.id) ?? [],
      })),
      history: histRes.rows.map((h) => ({
        id: Number(h.id),
        examId: h.exam_id,
        action: h.action,
        contentReleaseId: h.content_release_id,
        pineconeNamespace: h.pinecone_namespace,
        actor: h.actor,
        reason: h.reason,
        createdAt: h.created_at.toISOString(),
      })),
      exams,
      rollbackSafeDeployFloor,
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
  'on',
  'off',
  'help',
]);

const VALUE_FLAGS = new Set([
  'exam',
  'email',
  'public-dir',
  'dir',
  'private-dir',
  'home-public-dir',
  'courses-dir',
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

const STATUS_ALLOWED_VALUE_FLAGS = new Set(['database-url']);
const STATUS_ALLOWED_BOOLEAN_FLAGS = new Set(['json', 'help']);

export const CONTENT_CLI_HELP_TEXT = `Introspect Content QA & Release CLI (ADR-0002, ADR-0004)

Usage:
  pnpm content:cli <command> [options]

Commands:
  validate        Run fast Draft PR deterministic QA without requiring independent reviewer approvals
  publish         Run Draft PR QA + Release-Blocking Gates (0, 1, 2, 3) and publish atomically &
                  idempotently to Neon for --exam (default ccar-f)
  activate        Re-verify Release-Blocking Gates & immutable fingerprint binding against persisted
                  release + candidate Pinecone namespace and atomically switch that exam's active_release
  open-course     Run full full_course Gates 0–3 on a hidden non-Architect exam's active release and
                  set active_release.live_since = now()
  hide-course     Clear active_release.live_since to NULL for a live non-Architect exam (preserving
                  active_release, chosen_exam_id, attempts, and all Learner rows)
  rollback        Atomically roll back an exam's active_release to a prior registered release pair
                  (enforces pre-open rollback floor while live; requires --exam once 2+ rows exist)
  preview-access  Toggle learners.can_open_hidden_courses for a single non-guest Learner by email
  status          Inspect active release pointer, per-exam live/hidden state & DB-only open gaps,
                  releases, history, and rollbackSafeDeployFloor (--database-url only)

Options:
  --exam <code>                      Exam code or alias (default ccar-f for validate/publish/activate)
  --email <address>                  Non-guest learner email (preview-access)
  --on / --off                       Enable or disable hidden-course preview access (preview-access)
  --public-dir, --dir <path>         Direct override for public content directory (defaults to content or content/courses/<code>)
  --private-dir <path>               Private repository root directory (never guessed when omitted)
  --home-public-dir <path>           Override Home exam public content directory for Shared Lessons
  --courses-dir <path>               Override parent directory holding per-exam sibling course folders
  --fingerprints-file <path>         Sample fingerprints YAML/JSON (validate/publish/activate/open-course)
  --release-mode                     Require canonical Exam Guide sample fingerprints on validate
  --public-only                      Validate ONLY public Course YAML (skips private graded banks)
  --safe-aggregate-only              Emit ONLY safe aggregate metadata (auto-enabled whenever --private-dir is set)
  --private-diagnostics-out <path>   Optional local-only private detailed diagnostics file (never printed to stdout)
  --release-id <id>                  Append-only content_release_id (publish/activate)
  --to-release-id <id>               Explicit rollback target content_release_id
  --namespace <ns>                   Candidate versioned Pinecone namespace
  --release-profile <profile>        full_course (default in release mode) | hidden_course | fixture_slice
  --allow-partial-fixture            Allow subset fixture_slice smoke mode in non-prod dev/CI only
  --actor <name>                     Operator identity recorded in audit columns
  --reason <text>                    Activation, open-course, hide-course, or rollback reason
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
  stepSources?: ReadonlyArray<SelectedStepSources>;
  examContractOverride?: ExamContract;
  extraOpenChecks?: OpenCourseOptions['extraOpenChecks'];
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
): ReleaseProfile | undefined {
  if (booleans.has('allow-partial-fixture')) {
    assertFixtureProfileAllowedInEnv('fixture_slice');
    return 'fixture_slice';
  }
  if (values['release-profile']) {
    const raw = values['release-profile'];
    if (raw !== 'full_course' && raw !== 'hidden_course' && raw !== 'fixture_slice') {
      throw new Error(
        `Invalid --release-profile "${raw}". Expected "full_course", "hidden_course", or "fixture_slice".`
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
      const explicitDir = flags['public-dir'] ?? flags.dir;
      let examForValidate: ExamCode | undefined;
      let publicDir: string;
      if (flags.exam !== undefined) {
        examForValidate = normalizeExamCode(flags.exam);
        publicDir = explicitDir ?? resolveDefaultPublicDirForExam(examForValidate);
      } else if (explicitDir) {
        publicDir = explicitDir;
        examForValidate = undefined;
      } else {
        examForValidate = 'ccar-f';
        publicDir = resolveDefaultPublicDirForExam('ccar-f');
      }

      const report: DraftPrQaReport = await validateContentRelease({
        publicDir,
        privateDir: flags['private-dir'],
        homePublicDir: flags['home-public-dir'],
        coursesDir: flags['courses-dir'],
        exam: examForValidate,
        examContractOverride: deps?.examContractOverride,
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
      const examCode = normalizeExamCode(flags.exam ?? 'ccar-f');
      const dir = flags.dir ?? flags['public-dir'] ?? resolveDefaultPublicDirForExam(examCode);
      if (!flags['release-id']) throw new Error('publish requires --release-id <id>');
      if (!flags.namespace) throw new Error('publish requires --namespace <ns>');

      const releaseProfile = resolveCliReleaseProfile(flags, booleans);
      let res: PublishReleaseResult;
      try {
        res = await publishRelease({
          dir,
          privateDir: flags['private-dir'],
          homePublicDir: flags['home-public-dir'],
          coursesDir: flags['courses-dir'],
          exam: examCode,
          fingerprintsFile: flags['fingerprints-file'],
          releaseId: flags['release-id'],
          namespace: flags.namespace,
          actor: flags.actor,
          databaseUrl: flags['database-url'],
          releaseProfile,
          pineconeAdapter: deps?.pineconeAdapter,
          sampleFingerprints: deps?.sampleFingerprints,
          goldenQueries: deps?.goldenQueries,
          stepSources: deps?.stepSources,
          examContractOverride: deps?.examContractOverride,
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
      const examCode = normalizeExamCode(flags.exam ?? 'ccar-f');
      if (!flags['release-id']) throw new Error('activate requires --release-id <id>');
      if (!flags.namespace) throw new Error('activate requires --namespace <ns>');

      const releaseProfile = resolveCliReleaseProfile(flags, booleans);
      let res: ActivateReleaseResult;
      try {
        res = await activateRelease({
          exam: examCode,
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
          examContractOverride: deps?.examContractOverride,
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

    case 'open-course': {
      if (!flags.exam) throw new Error('open-course requires --exam <code>');
      if (!flags.reason || !flags.reason.trim()) {
        throw new Error('open-course requires --reason <text>');
      }

      let res: OpenCourseResult;
      try {
        res = await openCourse({
          exam: flags.exam,
          reason: flags.reason,
          actor: flags.actor,
          databaseUrl: flags['database-url'],
          fingerprintsFile: flags['fingerprints-file'],
          privateDir: flags['private-dir'],
          pineconeAdapter: deps?.pineconeAdapter,
          sampleFingerprints: deps?.sampleFingerprints,
          goldenQueries: deps?.goldenQueries,
          stepSources: deps?.stepSources,
          examContractOverride: deps?.examContractOverride,
          extraOpenChecks: deps?.extraOpenChecks,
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
        const safeOut = {
          ...safeGate,
          action: res.action,
          examId: res.examId,
          examFullName: res.examFullName,
          alreadyLive: res.alreadyLive,
          liveSince: res.liveSince,
        };
        assertNoSecretFields(safeOut, 'openCourseSafeAggregate');
        assertZeroSecretsSerialized(safeOut, 'openCourseSafeAggregate');
        const safeJson = JSON.stringify(safeOut, null, 2);
        const safeMd = formatSafeAggregateReleaseGatesMarkdown(safeGate);
        await writeArtifactIfRequested(flags['out-json'], safeJson, '--out-json');
        await writeArtifactIfRequested(flags['out-md'], safeMd, '--out-md');
        return {
          exitCode: 0,
          format: wantsMarkdown ? 'markdown' : 'json',
          output: wantsMarkdown ? safeMd : safeJson,
          data: safeOut,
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

    case 'hide-course': {
      if (!flags.exam) throw new Error('hide-course requires --exam <code>');
      if (!flags.reason || !flags.reason.trim()) {
        throw new Error('hide-course requires --reason <text>');
      }
      const res = await hideCourse({
        exam: flags.exam,
        reason: flags.reason,
        actor: flags.actor,
        databaseUrl: flags['database-url'],
      });
      return {
        exitCode: 0,
        format: 'json',
        output: JSON.stringify(res),
        data: res,
      };
    }

    case 'rollback': {
      const res = await rollbackRelease({
        exam: flags.exam,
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

    case 'preview-access': {
      if (!flags.email || !flags.email.trim()) {
        throw new Error('preview-access requires --email <address>');
      }
      const hasOn = booleans.has('on');
      const hasOff = booleans.has('off');
      if (hasOn === hasOff) {
        throw new Error('preview-access requires exactly one of --on or --off');
      }
      const res = await setPreviewAccess({
        email: flags.email,
        enabled: hasOn,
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
      for (const flagKey of Object.keys(flags)) {
        if (!STATUS_ALLOWED_VALUE_FLAGS.has(flagKey)) {
          throw new Error(
            `status accepts only --database-url (unsupported flag "--${flagKey}"; status performs zero disk reads, zero --private-dir access, and zero Pinecone calls).`
          );
        }
      }
      for (const boolKey of booleans) {
        if (!STATUS_ALLOWED_BOOLEAN_FLAGS.has(boolKey)) {
          throw new Error(
            `status accepts only --database-url (unsupported flag "--${boolKey}"; status performs zero disk reads, zero --private-dir access, and zero Pinecone calls).`
          );
        }
      }
      const res = await getReleaseStatus({
        databaseUrl: flags['database-url'],
        examContractOverride: deps?.examContractOverride,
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
        `Unknown content-cli command "${command}". Expected validate, publish, activate, open-course, hide-course, rollback, preview-access, or status.`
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
