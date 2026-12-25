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
  MockExamItemDocument,
  SourceRefInput,
  TopicTestItemDocument,
} from './schemas';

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

async function withUnpooledTransaction<T>(
  databaseUrl: string | undefined,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const conn = resolveUnpooledConnectionString(databaseUrl);
  const pool: Pool = await createUnpooledPool(conn);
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
    await pool.end();
  }
}

async function insertSourceRefs(
  client: PoolClient,
  releaseId: string,
  ownerType: 'lesson' | 'lesson_asset' | 'scenario',
  ownerId: string,
  refs: ReadonlyArray<SourceRefInput>
): Promise<void> {
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    await client.query(
      `INSERT INTO source_refs (
         content_release_id, owner_type, owner_id, ref_type, ref_value, scope_constraint, display_order
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (content_release_id, owner_type, owner_id, ref_type, ref_value) DO NOTHING`,
      [releaseId, ownerType, ownerId, ref.ref_type, ref.ref_value, ref.scope_constraint, i + 1]
    );
  }
}

async function insertGradedItem(
  client: PoolClient,
  releaseId: string,
  itemKind: 'topic_test' | 'mock_exam',
  item: TopicTestItemDocument | MockExamItemDocument,
  itemHash: string,
  formId: string,
  scenarioId: string | null,
  formDisplayOrder: number
): Promise<void> {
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
       primary_task_statement_id,
       secondary_task_statement_ids,
       difficulty,
       stem_markdown,
       source_refs_json,
       status
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10,
       $11, $12, $13, $14, $15::jsonb, $16
     )`,
    [
      releaseId,
      item.item_id,
      item.content_version,
      itemHash,
      itemKind,
      item.slot_id ?? null,
      item.supersedes?.item_id ?? null,
      item.supersedes?.reason ?? null,
      item.supersedes?.confirmed_by ?? null,
      item.supersedes?.confirmed_at ?? null,
      item.primary_task_statement_id,
      item.secondary_task_statement_ids,
      item.difficulty,
      item.stem_markdown,
      JSON.stringify(item.source_refs),
      item.status,
    ]
  );

  await client.query(
    `INSERT INTO form_items (
       content_release_id, form_id, scenario_id, item_id, display_order
     ) VALUES ($1, $2, $3, $4, $5)`,
    [releaseId, formId, scenarioId, item.item_id, formDisplayOrder]
  );

  for (let i = 0; i < item.options.length; i++) {
    const opt = item.options[i];
    await client.query(
      `INSERT INTO item_options (
         content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        releaseId,
        item.item_id,
        opt.option_id,
        opt.text_markdown,
        opt.distractor_flaw_type ?? null,
        i + 1,
      ]
    );
  }

  await client.query(
    `INSERT INTO item_keys (
       content_release_id,
       item_id,
       correct_option_id,
       per_option_rationales_json,
       explanation_summary,
       grading_source_refs_json
     ) VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb)`,
    [
      releaseId,
      item.item_id,
      item.answer_key.correct_option_id,
      JSON.stringify(item.answer_key.per_option_rationales),
      item.answer_key.explanation_summary,
      JSON.stringify(item.answer_key.grading_source_refs),
    ]
  );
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
  for (const app of loaded.approvals) {
    if (
      app.blind_solve_status !== undefined ||
      app.blind_solver !== undefined ||
      app.blind_solved_at !== undefined ||
      app.blind_solve_selected_option_id !== undefined
    ) {
      approvalBlindSolve[`${app.target_type}:${app.target_id}`] = {
        ...(app.blind_solve_status ? { blind_solve_status: app.blind_solve_status } : {}),
        ...(app.blind_solver ? { blind_solver: app.blind_solver } : {}),
        ...(app.blind_solved_at ? { blind_solved_at: app.blind_solved_at } : {}),
        ...(app.blind_solve_selected_option_id
          ? { blind_solve_selected_option_id: app.blind_solve_selected_option_id }
          : {}),
      };
    }
  }

  return withUnpooledTransaction(options.databaseUrl, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [
      RELEASE_PUBLISH_LOCK_NAMESPACE,
      releaseId,
    ]);

    const existingRes = await client.query<{ id: string; manifest_hash: string }>(
      `SELECT id, manifest_hash FROM content_releases WHERE id = $1 FOR UPDATE`,
      [releaseId]
    );

    if (existingRes.rows.length > 0) {
      const existingHash = existingRes.rows[0].manifest_hash;
      if (existingHash !== loaded.manifestHash) {
        throw new ReleaseConflictError(
          `Content release "${releaseId}" already exists with a different manifest_hash (existing=${existingHash}, attempted=${loaded.manifestHash}). Releases are append-only; publish under a new --release-id.`
        );
      }

      // Idempotent replay: ensure release_pair exists without duplicating any content rows.
      await client.query(
        `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
         VALUES ($1, $2, $3)
         ON CONFLICT (content_release_id, pinecone_namespace) DO NOTHING`,
        [releaseId, namespace, loaded.manifest.corpus_version ?? null]
      );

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
            ...sampleFingerprintsBinding,
            blind_solve_reviews: loaded.blindSolveReviews,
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

    // 2. Course + Exam Domains + Task Statements + Topics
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

    for (const domain of loaded.syllabus.exam_domains) {
      await client.query(
        `INSERT INTO exam_domains (
           content_release_id, domain_id, course_id, title, weight_percent, display_order
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          releaseId,
          domain.domain_id,
          loaded.syllabus.course_id,
          domain.title,
          domain.weight_percent,
          domain.display_order,
        ]
      );
    }

    for (const ts of loaded.syllabus.task_statements) {
      await client.query(
        `INSERT INTO task_statements (
           content_release_id, task_statement_id, domain_id, title, description,
           exam_guide_version, is_v1_2_addition, display_order
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          releaseId,
          ts.task_statement_id,
          ts.domain_id,
          ts.title,
          ts.description,
          ts.exam_guide_version,
          ts.is_v1_2_addition,
          ts.display_order,
        ]
      );
    }

    for (const topic of loaded.syllabus.topics) {
      await client.query(
        `INSERT INTO topics (
           content_release_id, topic_id, domain_id, title, summary, display_order
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [releaseId, topic.topic_id, topic.domain_id, topic.title, topic.summary, topic.display_order]
      );

      for (let i = 0; i < topic.task_statement_ids.length; i++) {
        await client.query(
          `INSERT INTO topic_task_statements (
             content_release_id, topic_id, task_statement_id, display_order
           ) VALUES ($1, $2, $3, $4)`,
          [releaseId, topic.topic_id, topic.task_statement_ids[i], i + 1]
        );
      }
    }

    // 3. Lessons + Interactive Widget Assets + Source Refs
    for (const lessonBundle of loaded.lessons) {
      const { lesson, assets, contentSha256 } = lessonBundle;
      await client.query(
        `INSERT INTO lessons (
           content_release_id, lesson_id, topic_id, title, slug,
           display_order, is_lab, blueprint_json, content_sha256
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
        [
          releaseId,
          lesson.lesson_id,
          lesson.topic_id,
          lesson.title,
          lesson.slug,
          lesson.display_order,
          lesson.is_lab,
          JSON.stringify(lesson),
          contentSha256,
        ]
      );

      await insertSourceRefs(client, releaseId, 'lesson', lesson.lesson_id, lesson.core_source_refs);

      for (let i = 0; i < assets.length; i++) {
        const loadedAsset = assets[i];
        await client.query(
          `INSERT INTO lesson_assets (
             content_release_id, asset_id, lesson_id, widget_kind, title,
             asset_json, content_sha256, display_order
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
          [
            releaseId,
            loadedAsset.asset.asset_id,
            lesson.lesson_id,
            loadedAsset.asset.widget_kind,
            loadedAsset.asset.title,
            JSON.stringify(loadedAsset.asset),
            loadedAsset.contentSha256,
            i + 1,
          ]
        );

        await insertSourceRefs(
          client,
          releaseId,
          'lesson_asset',
          loadedAsset.asset.asset_id,
          loadedAsset.asset.source_refs
        );
      }
    }

    // 4. Topic Tests
    for (const tt of loaded.topicTests) {
      await client.query(
        `INSERT INTO assessment_forms (
           content_release_id, form_id, form_kind, stable_form_id, topic_id,
           title, slug, time_limit_seconds, display_order, form_role, description
         ) VALUES ($1, $2, 'topic_test', $3, $4, $5, $6, NULL, $7, $8, $9)`,
        [
          releaseId,
          tt.form_id,
          tt.stable_form_id,
          tt.topic_id,
          tt.title,
          tt.slug,
          tt.display_order,
          tt.form_role,
          tt.description,
        ]
      );

      for (let i = 0; i < tt.items.length; i++) {
        const item = tt.items[i];
        const hash = loaded.itemHashes.get(item.item_id)!;
        await insertGradedItem(client, releaseId, 'topic_test', item, hash, tt.form_id, null, i + 1);
      }
    }

    // 5. Mock Exams + Scenarios
    for (const mock of loaded.mockExams) {
      await client.query(
        `INSERT INTO assessment_forms (
           content_release_id, form_id, form_kind, stable_form_id, topic_id,
           title, slug, time_limit_seconds, display_order, form_role, description
         ) VALUES ($1, $2, 'mock_exam', $3, NULL, $4, $5, $6, $7, 'mock', $8)`,
        [
          releaseId,
          mock.form_id,
          mock.stable_form_id,
          mock.title,
          mock.slug,
          mock.time_limit_seconds,
          mock.display_order,
          mock.description,
        ]
      );

      let formOrder = 0;
      const orderedScenarios = [...mock.scenarios].sort((a, b) => a.display_order - b.display_order);
      for (const scenario of orderedScenarios) {
        await client.query(
          `INSERT INTO scenarios (
             content_release_id, scenario_id, form_id, archetype, title,
             body_markdown, artifacts_json, display_order
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
          [
            releaseId,
            scenario.scenario_id,
            mock.form_id,
            scenario.archetype,
            scenario.title,
            scenario.body_markdown,
            JSON.stringify(scenario.artifacts),
            scenario.display_order,
          ]
        );

        await insertSourceRefs(
          client,
          releaseId,
          'scenario',
          scenario.scenario_id,
          scenario.source_refs
        );

        for (const item of scenario.items) {
          formOrder += 1;
          const hash = loaded.itemHashes.get(item.item_id)!;
          await insertGradedItem(
            client,
            releaseId,
            'mock_exam',
            item,
            hash,
            mock.form_id,
            scenario.scenario_id,
            formOrder
          );
        }
      }
    }

    // 6. Exact-Revision Approvals Ledger
    for (const approval of loaded.approvals) {
      await client.query(
        `INSERT INTO content_approvals (
           content_release_id, target_type, target_id, content_sha256,
           approved_by, approved_at, adjudications_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          releaseId,
          approval.target_type,
          approval.target_id,
          approval.content_sha256,
          approval.approved_by,
          approval.approved_at,
          JSON.stringify(approval.adjudications),
        ]
      );
    }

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

  // Step 1: Verify pair registration & read persisted release snapshot WITHOUT holding active_release lock
  const conn = resolveUnpooledConnectionString(options.databaseUrl);
  const readPool: Pool = await createUnpooledPool(conn);
  let persistedLoaded: Awaited<ReturnType<typeof loadPersistedReleaseForGates>>['loaded'];
  let syllabusScope: 'full' | 'subset';
  let missingItemKeys: string[];
  let persistedSampleFingerprints: PersistedSampleFingerprintsBinding;
  try {
    const readClient = await readPool.connect();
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
    } finally {
      readClient.release();
    }
  } finally {
    await readPool.end();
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
    pineconeAdapter: options.pineconeAdapter,
    goldenQueries: options.goldenQueries,
    enforceLatencyGate: options.enforceLatencyGate,
  });

  if (!gateReport.ok) {
    throw new ReleaseGateError(gateReport);
  }

  // Step 3: Atomically switch active_release inside a short single Postgres transaction
  return withUnpooledTransaction(options.databaseUrl, async (client) => {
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
      target = { contentReleaseId: targetReleaseId, pineconeNamespace: targetNamespace };
    } else {
      const histRes = await client.query<{
        content_release_id: string;
        pinecone_namespace: string;
      }>(
        `SELECT content_release_id, pinecone_namespace
           FROM release_activation_history
          WHERE NOT (content_release_id = $1 AND pinecone_namespace = $2)
          ORDER BY id DESC
          LIMIT 1`,
        [previous.contentReleaseId, previous.pineconeNamespace]
      );
      if (histRes.rows.length === 0) {
        throw new Error('Cannot rollback: no prior release pair exists in activation history');
      }
      target = {
        contentReleaseId: histRes.rows[0].content_release_id,
        pineconeNamespace: histRes.rows[0].pinecone_namespace,
      };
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

export const CONTENT_CLI_HELP_TEXT = `Introspect Content QA & Release CLI (ADR-0002, ADR-0004)

Usage:
  pnpm content:cli <command> [options]

Commands:
  validate   Run fast Draft PR deterministic QA without requiring human approvals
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
        if (val !== 'false' && val !== '0') booleans.add(key);
      } else {
        values[key] = val;
      }
    } else {
      const key = token.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        booleans.add(key);
        continue;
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

      if (safeAggregateOnly || Boolean(flags['private-dir'])) {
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
      const res = await publishRelease({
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

      if (safeAggregateOnly && res.gateReport) {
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
      const res = await activateRelease({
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

      if (safeAggregateOnly && res.gateReport) {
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
