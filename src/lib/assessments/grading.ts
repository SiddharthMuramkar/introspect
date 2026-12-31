import type { Pool, PoolClient } from 'pg';
import {
  getExamContract,
  hasExamContract,
} from '@/lib/content/exam-contracts';
import {
  examOfId,
  getExamRegistryEntry,
  listRegisteredExams,
  normalizeExamCode,
  type ExamCode,
} from '@/lib/content/exam-registry';
import {
  buildCanonicalUrlForManifestRef,
  isAllowedIndexedCorpusUrl,
  type PolicyExamContractLike,
  type PolicyManifestEntry,
} from '@/lib/content/exam-url-policy';
import {
  activeReleaseForExam,
  examOfAttempt,
  openExams,
  withExamVisibilityCache,
  type AttemptExamResolution,
  type ExamViewer,
  type ExamVisibilityOptions,
} from '@/lib/content/exam-visibility';
import {
  isPoolInstance,
  registerImmutableReleaseCacheClearer,
  type DbQueryable,
} from '@/lib/content/projections';
import {
  resolveExamContractForCourse,
  safeNormalizeExamCode,
} from '@/lib/course/exam-meta';
import {
  attemptDebriefHref,
  attemptReturnHref,
  shouldShowExamParam,
  topicHref,
} from '@/lib/course/exam-urls';
import {
  UNAVAILABLE_EXAM_SKILL_LABEL,
  formatAssessmentName,
  formatLearnerTitle,
  isArchitectFoundationsExam,
  isRawSlugId,
  normalizeAttemptMasteryDelta,
} from '@/lib/course/learner-copy';
import { lockLearnerRow } from '@/lib/db/learner-lock';
import { TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL, getDbPool } from '@/lib/db/pool';
import type { GuideUrlGateEnv } from '@/lib/lesson/official-urls';
import { loadSharedLessonIdsForExam } from '@/lib/lesson/shared-lessons';
export { loadSharedLessonIdsForExam } from '@/lib/lesson/shared-lessons';
import {
  computeLearnerMasteryWithContext,
  loadReleaseMasteryContext,
  roundAccuracyPct,
  type AttemptMasteryDeltaDTO,
  type MasteryDeltaEntryDTO,
  type MasterySummaryDTO,
} from '@/lib/mastery';
import {
  CURATED_CORPUS_MANIFEST,
  type CuratedDocEntry,
} from '@/lib/pinecone/corpus-manifest';
import type { ClientCalendarContext } from '@/lib/recall/calendar';
import { recordAssessmentMissesInTx } from '@/lib/recall/service';
import {
  deriveOutcomeItemMultiResponseFields,
  normalizeOptionIdArray,
  normalizePickCount,
} from './multi-response';
import {
  buildLessonTeachingCatalogEntry,
  extractRawTeachingStepRefs,
  resolveTeachingStepRefsFromCatalog,
  type LessonTeachingCatalogEntry,
} from './teaching-steps';
import type {
  AssessmentFormKind,
  AttemptResultsDTO,
  AttemptStatus,
  DisplayLetter,
  ResultsGuideDifferenceDTO,
  ResultsItemDTO,
  ResultsOptionDTO,
  ResultsTeachingStepDTO,
  ResultsVerifiedSourceRefDTO,
  TaskStatementBreakdownRowDTO,
  TopicBreakdownRowDTO,
} from './types';

const MANIFEST_BY_SLUG = new Map<string, CuratedDocEntry>(
  CURATED_CORPUS_MANIFEST.map((entry) => [entry.docSlug, entry])
);

function lookupFallbackDomainWeightForExam(
  examId: string | null | undefined,
  examGuideVersion: string | null | undefined,
  domainId: string | null
): number {
  if (!domainId) return 0;
  const normalizedExam = safeNormalizeExamCode(examId);
  if (!normalizedExam) return 0;
  const contract = resolveExamContractForCourse(normalizedExam, examGuideVersion);
  if (!contract) return 0;
  return contract.examDomains.find((d) => d.domainId === domainId)?.weightPercent ?? 0;
}

const MAX_CACHED_TEACHING_CATALOG_RELEASES = 16;
const releaseTeachingCatalogPoolCache = new WeakMap<
  Pool,
  Map<string, ReadonlyMap<string, LessonTeachingCatalogEntry>>
>();

registerImmutableReleaseCacheClearer((pool) => {
  releaseTeachingCatalogPoolCache.delete(pool);
});

/**
 * Loads the immutable lesson teaching-step catalog for a published `content_release_id`.
 * Memoized per Pool instance (ADR-0004) so warm Results/Debrief reads incur zero extra
 * `lessons` queries while still validating cross-release upgrades cleanly.
 */
export async function loadReleaseLessonTeachingCatalog(
  db: DbQueryable,
  releaseId: string
): Promise<ReadonlyMap<string, LessonTeachingCatalogEntry>> {
  const poolHandle = isPoolInstance(db) ? db : null;
  if (poolHandle) {
    const cached = releaseTeachingCatalogPoolCache.get(poolHandle)?.get(releaseId);
    if (cached) return cached;
  }

  const res = await db.query<{
    lesson_id: string;
    title: string;
    learner_title: string | null;
    teaching_beats: unknown;
    curriculum_order: number | string;
    domain_id: string | null;
    domain_weight_percent: number | string;
    release_exam_id: string | null;
    exam_guide_version: string | null;
  }>(
    `SELECT
       l.lesson_id,
       l.title,
       NULLIF(BTRIM(l.blueprint_json->>'learner_title'), '') AS learner_title,
       COALESCE(l.blueprint_json->'teaching_beats', '[]'::jsonb) AS teaching_beats,
       CASE
         WHEN tso.topic_study_rank IS NOT NULL
           THEN (tso.topic_study_rank * 100 + COALESCE(l.display_order, 0))
         WHEN jsonb_typeof(c.metadata_json->'topic_study_order') = 'array'
           AND jsonb_array_length(c.metadata_json->'topic_study_order') > 0
           THEN (1000000 + COALESCE(d.display_order, 0) * 10000 + COALESCE(t.display_order, 0) * 100 + COALESCE(l.display_order, 0))
         ELSE (COALESCE(d.display_order, 0) * 10000 + COALESCE(t.display_order, 0) * 100 + COALESCE(l.display_order, 0))
       END AS curriculum_order,
       d.domain_id,
       COALESCE(d.weight_percent, 0) AS domain_weight_percent,
       cr.exam_id AS release_exam_id,
       c.exam_guide_version AS exam_guide_version
     FROM lessons l
     LEFT JOIN content_releases cr
       ON cr.id = l.content_release_id
     LEFT JOIN topics t
       ON t.content_release_id = l.content_release_id
      AND t.topic_id = l.topic_id
     LEFT JOIN exam_domains d
       ON d.content_release_id = t.content_release_id
      AND d.domain_id = t.domain_id
     LEFT JOIN courses c
       ON c.content_release_id = d.content_release_id
      AND c.course_id = d.course_id
     LEFT JOIN LATERAL (
       SELECT MIN(ord.ordinality)::int AS topic_study_rank
         FROM jsonb_array_elements_text(
           CASE
             WHEN jsonb_typeof(c.metadata_json->'topic_study_order') = 'array'
               THEN c.metadata_json->'topic_study_order'
             ELSE '[]'::jsonb
           END
         ) WITH ORDINALITY AS ord(topic_id, ordinality)
        WHERE BTRIM(ord.topic_id) = l.topic_id
     ) tso ON TRUE
    WHERE l.content_release_id = $1`,
    [releaseId]
  );

  const catalog = new Map<string, LessonTeachingCatalogEntry>();
  for (const row of res.rows) {
    const rawWeight = Number(row.domain_weight_percent);
    const domainWeightPercent =
      Number.isFinite(rawWeight) && rawWeight > 0
        ? rawWeight
        : lookupFallbackDomainWeightForExam(
            row.release_exam_id,
            row.exam_guide_version,
            row.domain_id
          );
    catalog.set(
      row.lesson_id,
      buildLessonTeachingCatalogEntry({
        lessonId: row.lesson_id,
        title: row.title,
        learnerTitle: row.learner_title,
        displayOrder: Number(row.curriculum_order),
        domainWeightPercent,
        blueprint: { teaching_beats: row.teaching_beats },
      })
    );
  }

  if (poolHandle && catalog.size > 0) {
    let perPool = releaseTeachingCatalogPoolCache.get(poolHandle);
    if (!perPool) {
      perPool = new Map();
      releaseTeachingCatalogPoolCache.set(poolHandle, perPool);
    }
    if (perPool.has(releaseId)) {
      perPool.delete(releaseId);
    } else if (perPool.size >= MAX_CACHED_TEACHING_CATALOG_RELEASES) {
      const oldestKey = perPool.keys().next().value;
      if (oldestKey !== undefined) perPool.delete(oldestKey);
    }
    perPool.set(releaseId, catalog);
  }

  return catalog;
}

export interface AttemptExamLinkContext {
  readonly showExamParam: boolean;
  readonly sharedLessonIds: ReadonlySet<string>;
}

const MAX_ATTEMPT_LINK_CONTEXT_CACHE = 512;
const attemptExamLinkContextCache = new Map<string, AttemptExamLinkContext>();

function makeAttemptLinkContextKey(learnerId: string, attemptId: string): string {
  return `${learnerId}::${attemptId}`;
}

export function rememberAttemptExamLinkContext(
  learnerId: string,
  attemptId: string,
  ctx: AttemptExamLinkContext
): void {
  const key = makeAttemptLinkContextKey(learnerId, attemptId);
  if (attemptExamLinkContextCache.has(key)) {
    attemptExamLinkContextCache.delete(key);
  }
  attemptExamLinkContextCache.set(key, ctx);
  while (attemptExamLinkContextCache.size > MAX_ATTEMPT_LINK_CONTEXT_CACHE) {
    const oldest = attemptExamLinkContextCache.keys().next().value;
    if (oldest === undefined) break;
    attemptExamLinkContextCache.delete(oldest);
  }
}

export function getRememberedAttemptExamLinkContext(
  learnerId: string,
  attemptId: string
): AttemptExamLinkContext | null {
  return attemptExamLinkContextCache.get(makeAttemptLinkContextKey(learnerId, attemptId)) ?? null;
}

async function loadTeachingStepResolverWithOrder(
  db: DbQueryable,
  params: {
    pinnedReleaseId: string;
    targetReleaseId: string | null | undefined;
    rawRefs: readonly unknown[];
    exam?: ExamCode | null;
    showExamParam?: boolean;
    isCourseOpen?: boolean;
    sharedLessonIds?: ReadonlySet<string> | null;
  }
): Promise<{
  resolve: (rawRefs: unknown) => ResultsTeachingStepDTO[];
  lessonOrderById: Record<string, number> | undefined;
}> {
  if (!params.rawRefs.some((raw) => extractRawTeachingStepRefs(raw).length > 0)) {
    return { resolve: () => [], lessonOrderById: undefined };
  }

  const targetReleaseId = params.targetReleaseId ?? params.pinnedReleaseId;
  const [targetCatalog, pinnedCatalog] = await Promise.all([
    loadReleaseLessonTeachingCatalog(db, targetReleaseId),
    targetReleaseId === params.pinnedReleaseId
      ? null
      : loadReleaseLessonTeachingCatalog(db, params.pinnedReleaseId),
  ]);

  const lessonOrderById: Record<string, number> = {};
  for (const [lessonId, entry] of targetCatalog.entries()) {
    if (typeof entry.displayOrder === 'number' && Number.isFinite(entry.displayOrder)) {
      lessonOrderById[lessonId] = entry.displayOrder;
    }
  }
  if (pinnedCatalog) {
    for (const [lessonId, entry] of pinnedCatalog.entries()) {
      if (
        !(lessonId in lessonOrderById) &&
        typeof entry.displayOrder === 'number' &&
        Number.isFinite(entry.displayOrder)
      ) {
        lessonOrderById[lessonId] = entry.displayOrder;
      }
    }
  }

  return {
    resolve: (raw) =>
      resolveTeachingStepRefsFromCatalog(raw, targetCatalog, pinnedCatalog, {
        // Preserve existing ResultsTeachingStepDTO shape on /results (strict toEqual in
        // tests/assessments/teaching-step-links.test.ts). Fix-round builders enrich from
        // the cached loadReleaseLessonTeachingCatalog directly.
        includeDomainWeight: false,
        exam: params.exam,
        showExamParam: params.showExamParam,
        isCourseOpen: params.isCourseOpen,
        sharedLessonIds: params.sharedLessonIds,
      }),
    lessonOrderById: Object.keys(lessonOrderById).length > 0 ? lessonOrderById : undefined,
  };
}

/**
 * Returns a function that turns an item's stored `teaching_steps_json` into step links. It checks
 * every Lesson and step against both the attempt's own release and `targetReleaseId` (the live
 * one), so an older attempt never links to a step that is gone. Loads nothing when no item has any.
 * Only call it for submitted or expired attempts.
 */
export async function loadTeachingStepResolver(
  db: DbQueryable,
  params: {
    pinnedReleaseId: string;
    targetReleaseId: string | null | undefined;
    rawRefs: readonly unknown[];
    exam?: ExamCode | null;
    showExamParam?: boolean;
    isCourseOpen?: boolean;
    sharedLessonIds?: ReadonlySet<string> | null;
  }
): Promise<(rawRefs: unknown) => ResultsTeachingStepDTO[]> {
  const { resolve } = await loadTeachingStepResolverWithOrder(db, params);
  return resolve;
}

export type GradingIntegrityErrorCode = 'MISSING_PINNED_ITEMS' | 'OPTION_KEY_MISMATCH';

/**
 * Sanitized internal integrity error thrown when pinned attempt data cannot be graded.
 * Deliberately NEVER includes `correct_option_id`, option keys, or rationales in `message`.
 */
export class GradingIntegrityError extends Error {
  readonly code: GradingIntegrityErrorCode;

  constructor(code: GradingIntegrityErrorCode) {
    super(`GRADING_INTEGRITY_ERROR:${code}`);
    this.name = 'GradingIntegrityError';
    this.code = code;
  }
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function buildReturnUrl(
  topicId: string | null,
  formId: string,
  formKind: AssessmentFormKind,
  options?: {
    exam?: ExamCode;
    showExamParam?: boolean;
    isCourseOpen?: boolean;
  }
): string {
  return attemptReturnHref({
    formKind,
    formId,
    topicId,
    exam: options?.exam ?? 'ccar-f',
    showExamParam: Boolean(options?.showExamParam),
    isCourseOpen: options?.isCourseOpen,
  });
}

function formatAnchorLabel(anchor: string): string {
  return anchor
    .replace(/^#/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^([a-z])/, (m) => m.toUpperCase());
}

interface RawSourceRefLike {
  ref_type?: unknown;
  refType?: unknown;
  ref_value?: unknown;
  refValue?: unknown;
  scope_constraint?: unknown;
  scopeConstraint?: unknown;
}

export interface ResolveVerifiedGradingSourceRefsOptions {
  /** Exam code owning the graded item (defaults to `'ccar-f'` for legacy callers). */
  examCode?: string;
  /** Guide version for contract lookup (defaults to `'1.2'` for `ccar-f`, `'1.1'` for `ccdv-f`, `'1.0'` for `demo-f`). */
  guideVersion?: string;
  /** Optional explicit exam contract override. */
  contract?: PolicyExamContractLike | null;
  /** Optional explicit corpus manifest override (e.g. synthetic test manifests). */
  manifest?: ReadonlyArray<PolicyManifestEntry>;
  /** Optional env override for deterministic testing of the test-only guide URL gate. */
  env?: GuideUrlGateEnv;
}

/**
 * Deterministically resolves authored `grading_source_refs_json` (`section_key` or `doc_slug`)
 * to verified canonical official documentation URLs from the exam's non-`linkOnly` corpusManifest.
 * Strictly filters through Part 2's Indexed-corpus URL policy (`isAllowedIndexedCorpusUrl`) so
 * unmanifested, `linkOnly: true`, cross-exam, or out-of-scope URLs are never persisted or displayed.
 */
export function resolveVerifiedGradingSourceRefs(
  rawRefs: unknown,
  options?: ResolveVerifiedGradingSourceRefsOptions
): ResultsVerifiedSourceRefDTO[] {
  if (!Array.isArray(rawRefs)) return [];

  const examCode = normalizeExamCode(
    options?.examCode ?? options?.contract?.examCode ?? 'ccar-f'
  );
  const guideVersion =
    options?.guideVersion?.trim() ||
    options?.contract?.guideVersion ||
    (examCode === 'ccar-f'
      ? '1.2'
      : examCode === 'ccdv-f'
        ? '1.1'
        : examCode === 'demo-f'
          ? '1.0'
          : undefined);
  const contract: PolicyExamContractLike | null =
    options?.contract !== undefined
      ? options.contract
      : guideVersion && hasExamContract(examCode, guideVersion)
        ? getExamContract(examCode, guideVersion)
        : null;
  const manifest: ReadonlyArray<PolicyManifestEntry> =
    options?.manifest ??
    contract?.corpusManifest ??
    (examCode === 'ccar-f' ? CURATED_CORPUS_MANIFEST : []);

  const manifestBySlug: ReadonlyMap<string, PolicyManifestEntry> =
    manifest === CURATED_CORPUS_MANIFEST
      ? MANIFEST_BY_SLUG
      : new Map(manifest.map((entry) => [entry.docSlug, entry] as const));

  const resolved: ResultsVerifiedSourceRefDTO[] = [];
  const seenUrls = new Set<string>();

  for (const item of rawRefs) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as RawSourceRefLike;
    const refType =
      raw.ref_type === 'section_key' || raw.ref_type === 'doc_slug'
        ? raw.ref_type
        : raw.refType === 'section_key' || raw.refType === 'doc_slug'
          ? raw.refType
          : null;
    const refValue =
      typeof raw.ref_value === 'string'
        ? raw.ref_value.trim()
        : typeof raw.refValue === 'string'
          ? raw.refValue.trim()
          : '';
    if (!refType || !refValue) continue;

    const scopeConstraint: 'standard' | 'conceptual_only' =
      raw.scope_constraint === 'conceptual_only' || raw.scopeConstraint === 'conceptual_only'
        ? 'conceptual_only'
        : 'standard';

    const hashIdx = refValue.indexOf('#');
    const docSlug = hashIdx >= 0 ? refValue.slice(0, hashIdx) : refValue;
    const anchor = hashIdx >= 0 ? refValue.slice(hashIdx + 1) : null;

    const manifestEntry = manifestBySlug.get(docSlug);
    if (!manifestEntry || manifestEntry.linkOnly === true) continue;

    const url = buildCanonicalUrlForManifestRef(manifestEntry, anchor);
    const docTitle = manifestEntry.docTitle ?? manifestEntry.docSlug;
    let label: string;

    if (manifestEntry.kind === 'exam_guide_pdf') {
      const pageMatch = anchor?.match(/^page[-=]([1-9]\d*)(?:$|[-_])/i);
      const pageNum = pageMatch ? Number.parseInt(pageMatch[1], 10) : null;
      if (pageNum && Number.isFinite(pageNum) && pageNum > 0) {
        label = `${docTitle} (p. ${pageNum})`;
      } else {
        label = docTitle;
      }
    } else if (anchor && anchor.length > 0) {
      label = `${docTitle} — ${formatAnchorLabel(anchor)}`;
    } else {
      label = docTitle;
    }

    if (
      !isAllowedIndexedCorpusUrl(url, examCode, {
        guideVersion,
        contract,
        manifest,
        docSlug,
        env: options?.env,
      })
    ) {
      continue;
    }

    if (seenUrls.has(url)) continue;
    seenUrls.add(url);

    resolved.push({
      refType,
      refValue,
      label,
      docTitle,
      url,
      scopeConstraint,
    });
  }

  return resolved;
}

function extractSummary(entry: MasterySummaryDTO): MasterySummaryDTO {
  return {
    band: entry.band,
    bandLabel: entry.bandLabel,
    accuracyPct: entry.accuracyPct,
    coveredSlots: entry.coveredSlots,
    requiredSlots: entry.requiredSlots,
    correctSlots: entry.correctSlots,
  };
}

function buildMasteryDeltaEntry(
  id: string,
  title: string,
  before: MasterySummaryDTO,
  after: MasterySummaryDTO
): MasteryDeltaEntryDTO {
  return {
    id,
    title,
    before: extractSummary(before),
    after: extractSummary(after),
    bandChanged: before.band !== after.band,
    accuracyChanged:
      before.accuracyPct !== after.accuracyPct ||
      before.coveredSlots !== after.coveredSlots ||
      before.correctSlots !== after.correctSlots,
  };
}

export interface GradeAttemptTxContext {
  attemptId: string;
  learnerId: string;
  formId: string;
  formKind: AssessmentFormKind;
  topicId: string | null;
  pinnedContentReleaseId: string;
  startedAt: Date;
  finalizedAt: Date;
  finalStatus?: 'submitted' | 'expired';
  isPractice?: boolean;
  calendarCtx?: ClientCalendarContext | null;
}

export interface GradeAttemptTxResult {
  alreadyGraded: boolean;
  attemptId: string;
  totalItems: number;
  correctCount: number;
  unansweredCount: number;
  accuracyPct: number;
  elapsedSeconds: number;
  masteryDelta: AttemptMasteryDeltaDTO;
}

interface RawAttemptItemForGrading {
  item_position: number;
  item_id: string;
  item_revision_id: string;
  slot_id: string | null;
  pick_count: number | null;
  primary_task_statement_id: string;
  task_statement_title: string;
  task_statement_learner_label: string | null;
  domain_id: string;
  domain_display_order: number;
  task_statement_display_order: number;
  stem_markdown: string;
  correct_option_id: string;
  correct_option_ids: string[] | null;
  per_option_rationales_json: Record<string, string>;
  explanation_summary: string;
  grading_source_refs_json: unknown;
  selected_option_id: string | null;
  selected_option_ids: string[] | null;
  flagged: boolean | null;
}

interface RawAttemptOptionForGrading {
  item_position: number;
  display_letter: DisplayLetter;
  option_id: string;
  display_order: number;
  text_markdown: string;
}

/**
 * Atomically grades a submitted or expired attempt at $0 tokens inside the caller's
 * active Postgres transaction from its pinned item revisions and server-only `item_keys`.
 *
 * - 100% idempotent: if `attempt_outcomes` already exists for `attemptId`, returns immediately
 *   without double-grading or mutating existing frozen records.
 * - Counts blanks (`selected_option_id IS NULL`) strictly as `is_correct = false`.
 * - Freezes stems, shuffled options, per-option rationales, explanation summaries, and
 *   verified official source URLs into `attempt_outcome_items` so later Content Releases
 *   NEVER mutate historical Results or Debriefs (`ADR-0004`).
 * - Captures pre-submit vs. post-submit Topic & Exam Domain Mastery delta for Topic Tests
 *   (and leaves Mastery untouched for Mock Exams per `ADR-0003`).
 * - Exported cleanly for reuse by Ticket #35 (Mock Exam submission & 120m server expiry).
 */
export async function gradeAttemptInTx(
  client: PoolClient,
  ctx: GradeAttemptTxContext
): Promise<GradeAttemptTxResult> {
  // 1. Idempotency guard — never double-grade an already finalized attempt
  const existingRes = await client.query<{
    total_items: number;
    correct_count: number;
    unanswered_count: number;
    accuracy_pct: string;
    elapsed_seconds: number;
    mastery_delta_json: AttemptMasteryDeltaDTO;
  }>(
    `SELECT total_items, correct_count, unanswered_count, accuracy_pct,
            elapsed_seconds, mastery_delta_json
       FROM attempt_outcomes
      WHERE attempt_id = $1
      LIMIT 1`,
    [ctx.attemptId]
  );

  const isPractice = Boolean(ctx.isPractice);
  const appliesToMastery = ctx.formKind === 'topic_test' && !isPractice;

  if (existingRes.rows.length > 0) {
    const row = existingRes.rows[0];
    return {
      alreadyGraded: true,
      attemptId: ctx.attemptId,
      totalItems: Number(row.total_items),
      correctCount: Number(row.correct_count),
      unansweredCount: Number(row.unanswered_count),
      accuracyPct: Number(row.accuracy_pct),
      elapsedSeconds: Number(row.elapsed_seconds),
      masteryDelta: row.mastery_delta_json ?? {
        appliesToMastery,
        topic: null,
        examDomain: null,
      },
    };
  }

  // 2. Pin ONE same-exam active content_release_id and load its static Mastery/lineage context ONCE
  //    for both pre-submit and post-submit Mastery inside this grading transaction so a
  //    concurrent Content Release cutover can NEVER mix two releases and we never repeat
  //    static release/lineage queries under `learners FOR UPDATE`.
  let pinnedActiveMasteryReleaseId: string | null = null;
  const relExamRes = await client.query<{ exam_id: string }>(
    `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
    [ctx.pinnedContentReleaseId]
  );
  const attemptExamId: string | null = relExamRes.rows[0]?.exam_id ?? null;
  const attemptExamCode = attemptExamId ? normalizeExamCode(attemptExamId) : 'ccar-f';
  if (appliesToMastery) {
    const sameExamActive = attemptExamId
      ? await activeReleaseForExam(attemptExamId, client)
      : null;
    pinnedActiveMasteryReleaseId =
      sameExamActive?.releaseId ?? ctx.pinnedContentReleaseId;
  }

  const releaseMasteryContext =
    appliesToMastery && pinnedActiveMasteryReleaseId
      ? await loadReleaseMasteryContext(client, pinnedActiveMasteryReleaseId, {
          ...(attemptExamId ? { examId: attemptExamId } : {}),
        })
      : null;

  const preMastery = releaseMasteryContext
    ? await computeLearnerMasteryWithContext(client, ctx.learnerId, releaseMasteryContext)
    : null;

  // 3. Load pinned items, server-only item_keys, responses, shuffled options, and topic mappings
  //    sequentially on the transactional PoolClient (no overlapping client.query calls).
  const itemsRes = await client.query<RawAttemptItemForGrading>(
    `SELECT
       ai.item_position,
       ai.item_id,
       ai.item_revision_id,
       COALESCE(ai.slot_id, i.slot_id) AS slot_id,
       i.pick_count,
       i.primary_task_statement_id,
       ts.title AS task_statement_title,
       NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS task_statement_learner_label,
       ts.domain_id,
       ed.display_order AS domain_display_order,
       ts.display_order AS task_statement_display_order,
       i.stem_markdown,
       ik.correct_option_id,
       ik.correct_option_ids,
       ik.per_option_rationales_json,
       ik.explanation_summary,
       ik.grading_source_refs_json,
       r.selected_option_id,
       r.selected_option_ids,
       r.flagged
     FROM attempt_items ai
     JOIN items i
       ON i.content_release_id = $2
      AND i.item_id = ai.item_id
     JOIN item_keys ik
       ON ik.content_release_id = $2
      AND ik.item_id = ai.item_id
     JOIN task_statements ts
       ON ts.content_release_id = $2
      AND ts.task_statement_id = i.primary_task_statement_id
     JOIN exam_domains ed
       ON ed.content_release_id = $2
      AND ed.domain_id = ts.domain_id
     LEFT JOIN responses r
       ON r.attempt_id = ai.attempt_id
      AND r.item_position = ai.item_position
    WHERE ai.attempt_id = $1
    ORDER BY ai.item_position ASC`,
    [ctx.attemptId, ctx.pinnedContentReleaseId]
  );

  const optionsRes = await client.query<RawAttemptOptionForGrading>(
    `SELECT
       ao.item_position,
       ao.display_letter,
       ao.option_id,
       ao.display_order,
       io.text_markdown
     FROM attempt_options ao
     JOIN attempt_items ai
       ON ai.attempt_id = ao.attempt_id
      AND ai.item_position = ao.item_position
     JOIN item_options io
       ON io.content_release_id = $2
      AND io.item_id = ai.item_id
      AND io.option_id = ao.option_id
    WHERE ao.attempt_id = $1
    ORDER BY ao.item_position ASC, ao.display_order ASC`,
    [ctx.attemptId, ctx.pinnedContentReleaseId]
  );

  const topicsRes = await client.query<{
    topic_id: string;
    domain_id: string;
    title: string;
    learner_title: string | null;
    display_order: number;
    domain_display_order: number;
  }>(
    `SELECT t.topic_id, t.domain_id, t.title,
            NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS learner_title,
            t.display_order,
            ed.display_order AS domain_display_order
       FROM topics t
       JOIN exam_domains ed
         ON ed.content_release_id = t.content_release_id
        AND ed.domain_id = t.domain_id
       LEFT JOIN courses c
         ON c.content_release_id = ed.content_release_id
        AND c.course_id = ed.course_id
      WHERE t.content_release_id = $1`,
    [ctx.pinnedContentReleaseId]
  );

  // A Task Statement shared by several Topics belongs to the earliest one in `topic_study_order`
  // (guide `display_order` when the Course has no Study Order).
  const topicTsRes = await client.query<{ topic_id: string; task_statement_id: string }>(
    `SELECT tts.topic_id, tts.task_statement_id
       FROM topic_task_statements tts
       JOIN topics t
         ON t.content_release_id = tts.content_release_id
        AND t.topic_id = tts.topic_id
       LEFT JOIN exam_domains ed
         ON ed.content_release_id = t.content_release_id
        AND ed.domain_id = t.domain_id
       LEFT JOIN courses c
         ON c.content_release_id = ed.content_release_id
        AND c.course_id = ed.course_id
       LEFT JOIN LATERAL (
         SELECT MIN(ord.ordinality)::int AS topic_study_rank
           FROM jsonb_array_elements_text(
             CASE
               WHEN jsonb_typeof(c.metadata_json->'topic_study_order') = 'array'
                 THEN c.metadata_json->'topic_study_order'
               ELSE '[]'::jsonb
             END
           ) WITH ORDINALITY AS ord(topic_id, ordinality)
          WHERE BTRIM(ord.topic_id) = t.topic_id
       ) tso ON TRUE
      WHERE tts.content_release_id = $1
      ORDER BY tso.topic_study_rank ASC NULLS LAST, t.display_order ASC, tts.display_order ASC`,
    [ctx.pinnedContentReleaseId]
  );

  if (itemsRes.rows.length === 0) {
    throw new GradingIntegrityError('MISSING_PINNED_ITEMS');
  }

  const optionsByPosition = new Map<number, RawAttemptOptionForGrading[]>();
  for (const opt of optionsRes.rows) {
    const pos = Number(opt.item_position);
    const list = optionsByPosition.get(pos) ?? [];
    list.push(opt);
    optionsByPosition.set(pos, list);
  }

  const topicMetaById = new Map(
    topicsRes.rows.map((t) => [
      t.topic_id,
      {
        topicId: t.topic_id,
        domainId: t.domain_id,
        title: formatLearnerTitle(t.title, t.learner_title),
        displayOrder: Number(t.display_order),
        domainDisplayOrder: Number(t.domain_display_order),
      },
    ])
  );

  const topicIdByTaskStatementId = new Map<string, string>();
  for (const row of topicTsRes.rows) {
    if (!topicIdByTaskStatementId.has(row.task_statement_id)) {
      topicIdByTaskStatementId.set(row.task_statement_id, row.topic_id);
    }
  }

  // 4. Grade every item deterministically (exact-set for multi-response, blanks/incomplete = false & unanswered) & freeze pinned payloads
  interface GradedRow {
    itemPosition: number;
    itemId: string;
    itemRevisionId: string;
    slotId: string | null;
    domainId: string;
    domainDisplayOrder: number;
    topicId: string | null;
    primaryTaskStatementId: string;
    taskStatementTitle: string;
    taskStatementLearnerLabel: string | null;
    taskStatementDisplayOrder: number;
    selectedOptionId: string | null;
    selectedOptionIds: string[] | null;
    selectedDisplayLetter: DisplayLetter | null;
    correctOptionId: string;
    correctOptionIds: string[] | null;
    correctDisplayLetter: DisplayLetter;
    isCorrect: boolean;
    isUnanswered: boolean;
    flagged: boolean;
    pinnedStemMarkdown: string;
    pinnedOptions: ResultsOptionDTO[];
    pinnedExplanationSummary: string;
    pinnedGradingSourceRefs: ResultsVerifiedSourceRefDTO[];
  }

  const gradedRows: GradedRow[] = [];

  for (const row of itemsRes.rows) {
    const pos = Number(row.item_position);
    const posOptions = optionsByPosition.get(pos) ?? [];
    const optionById = new Map(posOptions.map((o) => [o.option_id, o]));
    const pickCount = normalizePickCount(row.pick_count);
    const rawCorrectOptionIds = normalizeOptionIdArray(row.correct_option_ids);
    const rawSelectedOptionIds = normalizeOptionIdArray(row.selected_option_ids);

    // Array column first with single-column fallback.
    const effectiveCorrectIds = rawCorrectOptionIds ?? [row.correct_option_id];
    const effectiveSelectedIds =
      rawSelectedOptionIds ?? (row.selected_option_id ? [row.selected_option_id] : []);

    const requiredPickCount = pickCount ?? 1;
    if (pickCount !== null) {
      if (
        !rawCorrectOptionIds ||
        rawCorrectOptionIds.length !== pickCount ||
        new Set(rawCorrectOptionIds).size !== pickCount ||
        rawCorrectOptionIds[0] !== row.correct_option_id ||
        !rawCorrectOptionIds.every((id) => optionById.has(id))
      ) {
        throw new GradingIntegrityError('OPTION_KEY_MISMATCH');
      }
    } else if (!optionById.has(row.correct_option_id)) {
      throw new GradingIntegrityError('OPTION_KEY_MISMATCH');
    }

    const correctOptionId = effectiveCorrectIds[0];
    const correctOption = optionById.get(correctOptionId);
    if (!correctOption) {
      throw new GradingIntegrityError('OPTION_KEY_MISMATCH');
    }

    const selectedOptionId = effectiveSelectedIds[0] ?? null;
    const selectedOption = selectedOptionId ? optionById.get(selectedOptionId) ?? null : null;

    const correctSet = new Set(effectiveCorrectIds);
    const selectedSet = new Set(effectiveSelectedIds);

    // Incomplete picks (< pick_count, including 0 picks) are both unanswered and incorrect.
    // Exact-set equality required with ZERO partial credit.
    const isUnanswered = effectiveSelectedIds.length < requiredPickCount;
    const isCorrect =
      !isUnanswered &&
      selectedSet.size === correctSet.size &&
      effectiveCorrectIds.every((id) => selectedSet.has(id));

    const rationalesMap =
      row.per_option_rationales_json && typeof row.per_option_rationales_json === 'object'
        ? row.per_option_rationales_json
        : {};

    const pinnedOptions: ResultsOptionDTO[] = posOptions.map((o) => ({
      displayLetter: o.display_letter,
      optionId: o.option_id,
      textMarkdown: o.text_markdown,
      rationale: typeof rationalesMap[o.option_id] === 'string' ? rationalesMap[o.option_id] : '',
      isCorrect: correctSet.has(o.option_id),
      isSelected: selectedSet.has(o.option_id),
    }));

    const resolvedTopicId =
      ctx.topicId ?? topicIdByTaskStatementId.get(row.primary_task_statement_id) ?? null;

    const pinnedGradingSourceRefs = resolveVerifiedGradingSourceRefs(
      row.grading_source_refs_json,
      { examCode: attemptExamCode }
    );

    const correctOptionIdsToFreeze = pickCount !== null ? effectiveCorrectIds : null;
    const selectedOptionIdsToFreeze =
      pickCount !== null && effectiveSelectedIds.length > 0 ? effectiveSelectedIds : null;

    gradedRows.push({
      itemPosition: pos,
      itemId: row.item_id,
      itemRevisionId: row.item_revision_id,
      slotId: row.slot_id,
      domainId: row.domain_id,
      domainDisplayOrder: Number(row.domain_display_order),
      topicId: resolvedTopicId,
      primaryTaskStatementId: row.primary_task_statement_id,
      taskStatementTitle: row.task_statement_title,
      taskStatementLearnerLabel: row.task_statement_learner_label?.trim() || null,
      taskStatementDisplayOrder: Number(row.task_statement_display_order),
      selectedOptionId,
      selectedOptionIds: selectedOptionIdsToFreeze,
      selectedDisplayLetter: selectedOption?.display_letter ?? null,
      correctOptionId,
      correctOptionIds: correctOptionIdsToFreeze,
      correctDisplayLetter: correctOption.display_letter,
      isCorrect,
      isUnanswered,
      flagged: Boolean(row.flagged),
      pinnedStemMarkdown: row.stem_markdown,
      pinnedOptions,
      pinnedExplanationSummary: row.explanation_summary,
      pinnedGradingSourceRefs,
    });
  }

  // 5. Compute overall score, elapsed seconds, and per-Topic / per-Task-Statement breakdowns
  const totalItems = gradedRows.length;
  const correctCount = gradedRows.filter((r) => r.isCorrect).length;
  const unansweredCount = gradedRows.filter((r) => r.isUnanswered).length;
  const accuracyPct = roundAccuracyPct(correctCount, totalItems);
  const elapsedSeconds = Math.max(
    0,
    Math.round((ctx.finalizedAt.getTime() - ctx.startedAt.getTime()) / 1000)
  );

  // Per-Topic breakdown
  const topicAggMap = new Map<
    string,
    {
      topicId: string;
      title: string;
      domainId: string;
      domainDisplayOrder: number;
      topicDisplayOrder: number;
      correct: number;
      total: number;
    }
  >();

  for (const r of gradedRows) {
    if (!r.topicId) continue;
    const existing = topicAggMap.get(r.topicId);
    if (existing) {
      existing.total += 1;
      if (r.isCorrect) existing.correct += 1;
    } else {
      const meta = topicMetaById.get(r.topicId);
      topicAggMap.set(r.topicId, {
        topicId: r.topicId,
        title: meta?.title ?? r.topicId,
        domainId: meta?.domainId ?? r.domainId,
        domainDisplayOrder: meta?.domainDisplayOrder ?? r.domainDisplayOrder,
        topicDisplayOrder: meta?.displayOrder ?? 0,
        correct: r.isCorrect ? 1 : 0,
        total: 1,
      });
    }
  }

  const topicBreakdown: TopicBreakdownRowDTO[] = [...topicAggMap.values()]
    .sort((a, b) => {
      if (a.domainDisplayOrder !== b.domainDisplayOrder) {
        return a.domainDisplayOrder - b.domainDisplayOrder;
      }
      if (a.topicDisplayOrder !== b.topicDisplayOrder) {
        return a.topicDisplayOrder - b.topicDisplayOrder;
      }
      return a.topicId.localeCompare(b.topicId);
    })
    .map((t) => ({
      topicId: t.topicId,
      title: t.title,
      domainId: t.domainId,
      correct: t.correct,
      total: t.total,
      accuracyPct: roundAccuracyPct(t.correct, t.total),
      belowThreshold: t.correct * 100 < 80 * t.total,
    }));

  // Per-Task-Statement breakdown
  const tsAggMap = new Map<
    string,
    {
      taskStatementId: string;
      title: string;
      learnerLabel: string | null;
      topicId: string | null;
      domainId: string;
      domainDisplayOrder: number;
      tsDisplayOrder: number;
      correct: number;
      total: number;
    }
  >();

  for (const r of gradedRows) {
    const existing = tsAggMap.get(r.primaryTaskStatementId);
    if (existing) {
      existing.total += 1;
      if (r.isCorrect) existing.correct += 1;
    } else {
      tsAggMap.set(r.primaryTaskStatementId, {
        taskStatementId: r.primaryTaskStatementId,
        title: r.taskStatementTitle,
        learnerLabel: r.taskStatementLearnerLabel,
        topicId: r.topicId,
        domainId: r.domainId,
        domainDisplayOrder: r.domainDisplayOrder,
        tsDisplayOrder: r.taskStatementDisplayOrder,
        correct: r.isCorrect ? 1 : 0,
        total: 1,
      });
    }
  }

  const taskStatementBreakdown: TaskStatementBreakdownRowDTO[] = [...tsAggMap.values()]
    .sort((a, b) => {
      if (a.domainDisplayOrder !== b.domainDisplayOrder) {
        return a.domainDisplayOrder - b.domainDisplayOrder;
      }
      if (a.tsDisplayOrder !== b.tsDisplayOrder) {
        return a.tsDisplayOrder - b.tsDisplayOrder;
      }
      return a.taskStatementId.localeCompare(b.taskStatementId);
    })
    .map((ts) => ({
      taskStatementId: ts.taskStatementId,
      title: ts.title,
      ...(ts.learnerLabel ? { learnerLabel: ts.learnerLabel } : {}),
      topicId: ts.topicId,
      domainId: ts.domainId,
      correct: ts.correct,
      total: ts.total,
      accuracyPct: roundAccuracyPct(ts.correct, ts.total),
      belowThreshold: ts.correct * 100 < 80 * ts.total,
    }));

  const initialMasteryDelta: AttemptMasteryDeltaDTO = {
    appliesToMastery,
    topic: null,
    examDomain: null,
  };

  // 6. Insert attempt_outcomes + attempt_outcome_items atomically
  const insertedRes = await client.query<{ attempt_id: string }>(
    `INSERT INTO attempt_outcomes (
       attempt_id,
       learner_id,
       form_id,
       form_kind,
       topic_id,
       pinned_content_release_id,
       total_items,
       correct_count,
       unanswered_count,
       accuracy_pct,
       elapsed_seconds,
       topic_breakdown_json,
       task_statement_breakdown_json,
       mastery_delta_json,
       graded_at
     )
     VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11,
       $12::jsonb, $13::jsonb, $14::jsonb, $15
     )
     ON CONFLICT (attempt_id) DO NOTHING
     RETURNING attempt_id`,
    [
      ctx.attemptId,
      ctx.learnerId,
      ctx.formId,
      ctx.formKind,
      ctx.topicId,
      ctx.pinnedContentReleaseId,
      totalItems,
      correctCount,
      unansweredCount,
      accuracyPct,
      elapsedSeconds,
      JSON.stringify(topicBreakdown),
      JSON.stringify(taskStatementBreakdown),
      JSON.stringify(initialMasteryDelta),
      ctx.finalizedAt,
    ]
  );

  if (insertedRes.rows.length === 0) {
    return {
      alreadyGraded: true,
      attemptId: ctx.attemptId,
      totalItems,
      correctCount,
      unansweredCount,
      accuracyPct,
      elapsedSeconds,
      masteryDelta: initialMasteryDelta,
    };
  }

  if (gradedRows.length > 0) {
    await client.query(
      `INSERT INTO attempt_outcome_items (
         attempt_id,
         learner_id,
         item_position,
         item_id,
         item_revision_id,
         slot_id,
         form_kind,
         domain_id,
         topic_id,
         primary_task_statement_id,
         selected_option_id,
         selected_option_ids,
         selected_display_letter,
         correct_option_id,
         correct_option_ids,
         correct_display_letter,
         is_correct,
         flagged,
         pinned_stem_markdown,
         pinned_options_json,
         pinned_explanation_summary,
         pinned_grading_source_refs_json,
         graded_at
       )
       SELECT
         $1,
         $2,
         v.item_position,
         v.item_id,
         v.item_revision_id,
         v.slot_id,
         $3,
         v.domain_id,
         v.topic_id,
         v.primary_task_statement_id,
         v.selected_option_id,
         CASE
           WHEN v.selected_option_ids_json IS NULL OR jsonb_typeof(v.selected_option_ids_json) <> 'array'
             THEN NULL
           ELSE ARRAY(
             SELECT elem
               FROM jsonb_array_elements_text(v.selected_option_ids_json) WITH ORDINALITY AS t(elem, ord)
              ORDER BY ord
           )
         END,
         v.selected_display_letter,
         v.correct_option_id,
         CASE
           WHEN v.correct_option_ids_json IS NULL OR jsonb_typeof(v.correct_option_ids_json) <> 'array'
             THEN NULL
           ELSE ARRAY(
             SELECT elem
               FROM jsonb_array_elements_text(v.correct_option_ids_json) WITH ORDINALITY AS t(elem, ord)
              ORDER BY ord
           )
         END,
         v.correct_display_letter,
         v.is_correct,
         v.flagged,
         v.pinned_stem_markdown,
         v.pinned_options_json,
         v.pinned_explanation_summary,
         v.pinned_grading_source_refs_json,
         $4
       FROM unnest(
         $5::int[],
         $6::text[],
         $7::text[],
         $8::text[],
         $9::text[],
         $10::text[],
         $11::text[],
         $12::text[],
         $13::jsonb[],
         $14::text[],
         $15::text[],
         $16::jsonb[],
         $17::text[],
         $18::boolean[],
         $19::boolean[],
         $20::text[],
         $21::jsonb[],
         $22::text[],
         $23::jsonb[]
       ) AS v(
         item_position,
         item_id,
         item_revision_id,
         slot_id,
         domain_id,
         topic_id,
         primary_task_statement_id,
         selected_option_id,
         selected_option_ids_json,
         selected_display_letter,
         correct_option_id,
         correct_option_ids_json,
         correct_display_letter,
         is_correct,
         flagged,
         pinned_stem_markdown,
         pinned_options_json,
         pinned_explanation_summary,
         pinned_grading_source_refs_json
       )`,
      [
        ctx.attemptId,
        ctx.learnerId,
        ctx.formKind,
        ctx.finalizedAt,
        gradedRows.map((r) => r.itemPosition),
        gradedRows.map((r) => r.itemId),
        gradedRows.map((r) => r.itemRevisionId),
        gradedRows.map((r) => r.slotId),
        gradedRows.map((r) => r.domainId),
        gradedRows.map((r) => r.topicId),
        gradedRows.map((r) => r.primaryTaskStatementId),
        gradedRows.map((r) => r.selectedOptionId),
        gradedRows.map((r) => (r.selectedOptionIds ? JSON.stringify(r.selectedOptionIds) : null)),
        gradedRows.map((r) => r.selectedDisplayLetter),
        gradedRows.map((r) => r.correctOptionId),
        gradedRows.map((r) => (r.correctOptionIds ? JSON.stringify(r.correctOptionIds) : null)),
        gradedRows.map((r) => r.correctDisplayLetter),
        gradedRows.map((r) => r.isCorrect),
        gradedRows.map((r) => r.flagged),
        gradedRows.map((r) => r.pinnedStemMarkdown),
        gradedRows.map((r) => JSON.stringify(r.pinnedOptions)),
        gradedRows.map((r) => r.pinnedExplanationSummary),
        gradedRows.map((r) => JSON.stringify(r.pinnedGradingSourceRefs)),
      ]
    );
  }

  // 7. Recompute post-submission Mastery snapshot reusing the EXACT SAME
  //    `releaseMasteryContext` & persist mastery_delta_json inside same tx.
  let masteryDelta: AttemptMasteryDeltaDTO = initialMasteryDelta;
  if (
    appliesToMastery &&
    preMastery &&
    releaseMasteryContext &&
    ctx.topicId
  ) {
    const postMastery = await computeLearnerMasteryWithContext(
      client,
      ctx.learnerId,
      releaseMasteryContext
    );
    const beforeTopic = preMastery.topicsById[ctx.topicId] ?? null;
    const afterTopic = postMastery.topicsById[ctx.topicId] ?? null;

    const topicDelta =
      beforeTopic && afterTopic
        ? buildMasteryDeltaEntry(ctx.topicId, afterTopic.title, beforeTopic, afterTopic)
        : null;

    // The graded questions' Task Statements decide which Exam Domains moved, not the Topic's owner.
    const topicDomainId = afterTopic?.domainId ?? beforeTopic?.domainId ?? null;
    const gradedDomainIds = topicDomainId
      ? new Set(
          [...gradedRows]
            .sort((a, b) => a.domainDisplayOrder - b.domainDisplayOrder)
            .map((r) => r.domainId)
        )
      : [];
    const examDomainDeltas = [...gradedDomainIds].flatMap((domainId) => {
      const beforeDomain = preMastery.domainsById[domainId];
      const afterDomain = postMastery.domainsById[domainId];
      return beforeDomain && afterDomain
        ? [buildMasteryDeltaEntry(domainId, afterDomain.title, beforeDomain, afterDomain)]
        : [];
    });

    masteryDelta = {
      appliesToMastery: true,
      topic: topicDelta,
      examDomain:
        examDomainDeltas.find((d) => d.id === topicDomainId) ?? examDomainDeltas[0] ?? null,
      ...(examDomainDeltas.length > 1 ? { examDomains: examDomainDeltas } : {}),
    };

    await client.query(
      `UPDATE attempt_outcomes
          SET mastery_delta_json = $2::jsonb
        WHERE attempt_id = $1`,
      [ctx.attemptId, JSON.stringify(masteryDelta)]
    );
  }

  // Record wrong and blank items for daily recall (#184) across scored & practice,
  // submitted & expired attempts inside the same grading transaction.
  const missedItemIds = gradedRows.filter((r) => !r.isCorrect).map((r) => r.itemId);
  if (missedItemIds.length > 0) {
    await recordAssessmentMissesInTx(client, {
      learnerId: ctx.learnerId,
      contentReleaseId: ctx.pinnedContentReleaseId,
      missedItemIds,
      calendarCtx: ctx.calendarCtx ?? null,
      now: ctx.finalizedAt,
    });
  }

  return {
    alreadyGraded: false,
    attemptId: ctx.attemptId,
    totalItems,
    correctCount,
    unansweredCount,
    accuracyPct,
    elapsedSeconds,
    masteryDelta,
  };
}

function isPoolClient(db: DbQueryable): db is PoolClient {
  return typeof (db as Partial<PoolClient>).release === 'function';
}

function isPoolWithConnect(db: DbQueryable): db is Pool {
  return typeof (db as Partial<Pool>).connect === 'function';
}

/**
 * Executes a short learner-serialized transaction on `db`:
 * - If `db` is already a transactional `PoolClient`, acquires the learner row lock and runs in-place.
 * - If `db` is a `Pool`, checks out a client, opens a transaction, locks the learner row (`FOR UPDATE`),
 *   runs `fn`, and commits/rolls back cleanly.
 */
async function runInLearnerSerializedTx<T>(
  db: DbQueryable,
  learnerId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (isPoolClient(db)) {
    await lockLearnerRow(db, learnerId);
    return fn(db);
  }

  const pool = isPoolWithConnect(db) ? db : await getDbPool();
  const client = await pool.connect();
  try {
    await client.query(TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL);
    await lockLearnerRow(client, learnerId);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Idempotently ensures an immutable `attempt_outcomes` + `attempt_outcome_items` record
 * exists for an owned `submitted` or `expired` attempt (including historic pre-0007 attempts
 * created before migration `0007_attempt_outcomes.sql`).
 *
 * Serializes on the `attempts` row via `FOR UPDATE`, derives `finalizedAt` deterministically
 * from `COALESCE(submitted_at, updated_at, started_at)`, and relies on `gradeAttemptInTx`'s
 * `ON CONFLICT (attempt_id) DO NOTHING` guard so concurrent calls never double-grade.
 */
export async function ensureAttemptOutcomeInTx(
  client: PoolClient,
  params: { attemptId: string; learnerId: string }
): Promise<GradeAttemptTxResult | null> {
  const attemptRes = await client.query<{
    id: string;
    learner_id: string;
    form_id: string;
    form_kind: AssessmentFormKind;
    topic_id: string | null;
    pinned_content_release_id: string;
    status: AttemptStatus;
    is_practice: boolean;
    started_at: Date | string;
    submitted_at: Date | string | null;
    updated_at: Date | string | null;
  }>(
    `SELECT id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id,
            status, is_practice, started_at, submitted_at, updated_at
       FROM attempts
      WHERE id = $1
        AND learner_id = $2
      FOR UPDATE`,
    [params.attemptId, params.learnerId]
  );

  const attempt = attemptRes.rows[0];
  if (!attempt || (attempt.status !== 'submitted' && attempt.status !== 'expired')) {
    return null;
  }

  // Fast check: if outcome already exists, return immediately without touching pinned content tables
  const existingOutcomeRes = await client.query<{
    total_items: number;
    correct_count: number;
    unanswered_count: number;
    accuracy_pct: string;
    elapsed_seconds: number;
    mastery_delta_json: AttemptMasteryDeltaDTO;
  }>(
    `SELECT total_items, correct_count, unanswered_count, accuracy_pct,
            elapsed_seconds, mastery_delta_json
       FROM attempt_outcomes
      WHERE attempt_id = $1
      LIMIT 1`,
    [attempt.id]
  );

  if (existingOutcomeRes.rows.length > 0) {
    const row = existingOutcomeRes.rows[0];
    return {
      alreadyGraded: true,
      attemptId: attempt.id,
      totalItems: Number(row.total_items),
      correctCount: Number(row.correct_count),
      unansweredCount: Number(row.unanswered_count),
      accuracyPct: Number(row.accuracy_pct),
      elapsedSeconds: Number(row.elapsed_seconds),
      masteryDelta: row.mastery_delta_json ?? {
        appliesToMastery: attempt.form_kind === 'topic_test' && !attempt.is_practice,
        topic: null,
        examDomain: null,
      },
    };
  }

  // Defensive check: skip corrupt legacy rows that have zero attempt_items
  const itemCountRes = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM attempt_items WHERE attempt_id = $1`,
    [attempt.id]
  );
  if (Number(itemCountRes.rows[0]?.count ?? 0) === 0) {
    return null;
  }

  const startedAt =
    attempt.started_at instanceof Date ? attempt.started_at : new Date(attempt.started_at);
  const rawFinalized = attempt.submitted_at ?? attempt.updated_at ?? attempt.started_at;
  const finalizedAt =
    rawFinalized instanceof Date ? rawFinalized : new Date(rawFinalized);

  return gradeAttemptInTx(client, {
    attemptId: attempt.id,
    learnerId: attempt.learner_id,
    formId: attempt.form_id,
    formKind: attempt.form_kind,
    topicId: attempt.topic_id,
    pinnedContentReleaseId: attempt.pinned_content_release_id,
    startedAt,
    finalizedAt,
    finalStatus: attempt.status,
    isPractice: Boolean(attempt.is_practice),
  });
}

/**
 * Idempotently backfills immutable `attempt_outcomes` & `attempt_outcome_items` for any
 * legacy pre-0007 submitted/expired Topic Test attempts owned by `learnerId` in chronological
 * order (`COALESCE(submitted_at, updated_at, started_at) ASC, id ASC`), serialized on the
 * learner's row so concurrent reads/submits produce a single deterministic write.
 */
export async function backfillLegacyTopicTestOutcomesForLearner(
  db: DbQueryable,
  learnerId: string
): Promise<number> {
  return runInLearnerSerializedTx(db, learnerId, async (client) => {
    const missingRes = await client.query<{ id: string }>(
      `SELECT a.id
         FROM attempts a
         LEFT JOIN attempt_outcomes ao ON ao.attempt_id = a.id
        WHERE a.learner_id = $1
          AND a.form_kind = 'topic_test'
          AND a.status IN ('submitted', 'expired')
          AND ao.attempt_id IS NULL
        ORDER BY COALESCE(a.submitted_at, a.updated_at, a.started_at) ASC, a.id ASC`,
      [learnerId]
    );

    let backfilledCount = 0;
    for (const row of missingRes.rows) {
      const graded = await ensureAttemptOutcomeInTx(client, {
        attemptId: row.id,
        learnerId,
      });
      if (graded && !graded.alreadyGraded) {
        backfilledCount += 1;
      }
    }
    return backfilledCount;
  });
}

export type GetAttemptResultsOutcome =
  | { ok: true; results: AttemptResultsDTO }
  | {
      ok: false;
      status: 403 | 404 | 409;
      error: 'attempt_not_found' | 'attempt_in_progress' | 'attempt_abandoned' | 'outcome_not_found';
      message: string;
    };

const LEGACY_EXAM_OBJECTIVE_ID_RE = /^Exam objectives?\s+[a-z0-9._-]+$/i;

function cleanValidNonAfSkillText(
  raw: string | null | undefined,
  taskStatementId: string
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === UNAVAILABLE_EXAM_SKILL_LABEL.toLowerCase()) {
    return null;
  }
  if (LEGACY_EXAM_OBJECTIVE_ID_RE.test(trimmed)) {
    return null;
  }
  if (isRawSlugId(trimmed, [taskStatementId])) {
    return null;
  }
  return trimmed;
}

/**
 * Hydrates Task Statement guide skill name (`title`) and plain description (`learnerLabel`)
 * strictly from the attempt's pinned release and stored same-exam historical fields.
 *
 * - Architect Foundations (`ccar-f`): preserves legacy title & optional learnerLabel byte-for-byte.
 * - Other exams: prefers valid pinned `task_statements.title`, then stored historical `title`,
 *   then valid pinned or stored `learner_label`, and finally `UNAVAILABLE_EXAM_SKILL_LABEL`
 *   with `learnerLabel: null`. Never returns a raw slug/ID or consults another exam.
 */
export function resolveHydratedTaskStatementLabels(params: {
  examId: string | null | undefined;
  taskStatementId: string;
  pinnedTitle?: string | null;
  pinnedLearnerLabel?: string | null;
  storedTitle?: string | null;
  storedLearnerLabel?: string | null;
}): { title: string; learnerLabel: string | null } {
  const { examId, taskStatementId } = params;
  if (isArchitectFoundationsExam(examId)) {
    const storedTitle = typeof params.storedTitle === 'string' ? params.storedTitle.trim() : '';
    const pinnedTitle = typeof params.pinnedTitle === 'string' ? params.pinnedTitle.trim() : '';
    const storedLabel =
      typeof params.storedLearnerLabel === 'string' ? params.storedLearnerLabel.trim() : '';
    const pinnedLabel =
      typeof params.pinnedLearnerLabel === 'string' ? params.pinnedLearnerLabel.trim() : '';
    return {
      title: storedTitle || pinnedTitle || taskStatementId,
      learnerLabel: storedLabel || pinnedLabel || null,
    };
  }

  const validPinnedTitle = cleanValidNonAfSkillText(params.pinnedTitle, taskStatementId);
  const validPinnedLabel = cleanValidNonAfSkillText(params.pinnedLearnerLabel, taskStatementId);
  const validStoredTitle = cleanValidNonAfSkillText(params.storedTitle, taskStatementId);
  const validStoredLabel = cleanValidNonAfSkillText(params.storedLearnerLabel, taskStatementId);

  if (validPinnedTitle) {
    return {
      title: validPinnedTitle,
      learnerLabel: validPinnedLabel ?? validStoredLabel ?? null,
    };
  }
  if (validStoredTitle) {
    return {
      title: validStoredTitle,
      learnerLabel: validPinnedLabel ?? validStoredLabel ?? null,
    };
  }
  if (validPinnedLabel) {
    return {
      title: validPinnedLabel,
      learnerLabel: null,
    };
  }
  if (validStoredLabel) {
    return {
      title: validStoredLabel,
      learnerLabel: null,
    };
  }
  return {
    title: UNAVAILABLE_EXAM_SKILL_LABEL,
    learnerLabel: null,
  };
}

function parsePinnedTaskStatementsMap(
  raw: unknown
): Map<string, { title: string | null; learnerLabel: string | null }> {
  const map = new Map<string, { title: string | null; learnerLabel: string | null }>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return map;
  }
  for (const [tsId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const obj = value as Record<string, unknown>;
    const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : null;
    const learnerLabel =
      typeof obj.learnerLabel === 'string' && obj.learnerLabel.trim()
        ? obj.learnerLabel.trim()
        : null;
    map.set(tsId, { title, learnerLabel });
  }
  return map;
}

export interface AttemptResultsVisibilityOptions {
  readonly resolution: AttemptExamResolution;
  readonly activeReleaseId: string | null;
  readonly isCourseOpen: boolean;
  readonly openLessonIds: ReadonlySet<string> | null;
  readonly includeExamParam: boolean;
  readonly sharedLessonIds: ReadonlySet<string>;
}

/**
 * Resolves attempt ownership, same-exam active release ID, course open state, and (when
 * `!isCourseOpen`) the set of Lesson IDs currently held by any open Course so closed
 * own-Lesson links are suppressed while open-Course Shared Lesson links remain reachable.
 */
export async function resolveAttemptResultsVisibilityOptions(
  db: DbQueryable,
  viewer: ExamViewer,
  attemptId: string,
  options?: ExamVisibilityOptions
): Promise<AttemptResultsVisibilityOptions | null> {
  const resolution = await examOfAttempt(viewer, attemptId, db, options);
  if (!resolution) return null;

  const sameExamActive = resolution.isCourseOpen
    ? await activeReleaseForExam(resolution.exam.examCode, db, options)
    : null;
  const activeReleaseId = sameExamActive?.releaseId ?? resolution.exam.releaseId;
  const openCourses = await openExams(viewer, db, options);
  const includeExamParam = shouldShowExamParam(openCourses.length);
  const viewerLearnerId = resolution.attempt.learnerId;

  if (resolution.isCourseOpen) {
    const sharedLessonIds = includeExamParam
      ? await loadSharedLessonIdsForExam(db, resolution.exam.examCode, openCourses)
      : new Set<string>();
    rememberAttemptExamLinkContext(viewerLearnerId, attemptId, {
      showExamParam: includeExamParam,
      sharedLessonIds,
    });
    return {
      resolution,
      activeReleaseId,
      isCourseOpen: true,
      openLessonIds: null,
      includeExamParam,
      sharedLessonIds,
    };
  }

  const emptyShared = new Set<string>();
  rememberAttemptExamLinkContext(viewerLearnerId, attemptId, {
    showExamParam: false,
    sharedLessonIds: emptyShared,
  });

  if (openCourses.length === 0) {
    return {
      resolution,
      activeReleaseId,
      isCourseOpen: false,
      openLessonIds: new Set<string>(),
      includeExamParam,
      sharedLessonIds: emptyShared,
    };
  }

  const openReleaseIds = openCourses.map((exam) => exam.releaseId);
  const lessonsRes = await db.query<{ lesson_id: string }>(
    `SELECT DISTINCT lesson_id
       FROM lessons
      WHERE content_release_id = ANY($1::text[])`,
    [openReleaseIds]
  );

  return {
    resolution,
    activeReleaseId,
    isCourseOpen: false,
    openLessonIds: new Set(lessonsRes.rows.map((r) => r.lesson_id)),
    includeExamParam,
    sharedLessonIds: emptyShared,
  };
}

export interface GetAttemptResultsOptions {
  activeReleaseId?: string | null;
  isCourseOpen?: boolean;
  openLessonIds?: ReadonlySet<string> | null;
  showExamParam?: boolean;
  sharedLessonIds?: ReadonlySet<string> | null;
}

/**
 * Loads the immutable deterministic $0 Results DTO for a learner-owned submitted or expired
 * attempt. Strictly rejects `in_progress`, `abandoned`, and other learners' attempts so
 * answer keys, per-option rationales, and grading refs are NEVER leaked early.
 *
 * Reads strictly from frozen `attempt_outcomes` and `attempt_outcome_items` so later
 * Content Releases NEVER mutate historical scores, stems, options, rationales, or links.
 */
export async function getAttemptResultsForLearner(
  learnerId: string,
  attemptId: string,
  dbOverride?: DbQueryable,
  options?: GetAttemptResultsOptions
): Promise<GetAttemptResultsOutcome> {
  const cleanAttemptId = attemptId.trim();
  if (!cleanAttemptId) {
    return {
      ok: false,
      status: 404,
      error: 'attempt_not_found',
      message: 'Attempt not found.',
    };
  }

  const db = dbOverride ?? (await getDbPool());

  const hasExplicitActiveRelease = options?.activeReleaseId !== undefined;
  const explicitActiveReleaseId = options?.activeReleaseId ?? null;
  const fallbackActiveExamIds: string[] = [];
  const fallbackActiveReleaseIds: string[] = [];
  if (!hasExplicitActiveRelease) {
    await withExamVisibilityCache(async () => {
      for (const entry of listRegisteredExams()) {
        const active = await activeReleaseForExam(entry.code, db);
        if (active) {
          fallbackActiveExamIds.push(active.examCode);
          fallbackActiveReleaseIds.push(active.releaseId);
        }
      }
    });
  }

  const queryOutcome = (targetAttemptId: string) =>
    db.query<{
      total_items: number;
      correct_count: number;
      unanswered_count: number;
      accuracy_pct: string;
      elapsed_seconds: number;
      topic_breakdown_json: TopicBreakdownRowDTO[];
      task_statement_breakdown_json: TaskStatementBreakdownRowDTO[];
      mastery_delta_json: AttemptMasteryDeltaDTO;
      graded_at: Date | string;
      pinned_task_statements_json: unknown;
    }>(
      `SELECT
         ao.total_items,
         ao.correct_count,
         ao.unanswered_count,
         ao.accuracy_pct,
         ao.elapsed_seconds,
         ao.topic_breakdown_json,
         ao.task_statement_breakdown_json,
         ao.mastery_delta_json,
         ao.graded_at,
         (
           SELECT COALESCE(
             jsonb_object_agg(
               ts.task_statement_id,
               jsonb_build_object(
                 'title', NULLIF(BTRIM(ts.title), ''),
                 'learnerLabel', NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '')
               )
             ),
             '{}'::jsonb
           )
           FROM task_statements ts
           WHERE ts.content_release_id = ao.pinned_content_release_id
         ) AS pinned_task_statements_json
       FROM attempt_outcomes ao
      WHERE ao.attempt_id = $1
        AND ao.learner_id = $2
      LIMIT 1`,
      [targetAttemptId, learnerId]
    );

  const queryOutcomeItems = async (targetAttemptId: string) => {
    type OutcomeItemRow = {
      item_position: number;
      item_id: string;
      item_revision_id: string;
      slot_id: string | null;
      domain_id: string;
      topic_id: string | null;
      primary_task_statement_id: string;
      pick_count: number | null;
      selected_option_id: string | null;
      selected_option_ids: string[] | null;
      selected_display_letter: DisplayLetter | null;
      correct_option_id: string;
      correct_option_ids: string[] | null;
      correct_display_letter: DisplayLetter;
      is_correct: boolean;
      flagged: boolean;
      pinned_stem_markdown: string;
      pinned_options_json: ResultsOptionDTO[];
      pinned_explanation_summary: string;
      pinned_grading_source_refs_json: ResultsVerifiedSourceRefDTO[];
      // Read through to_jsonb so Results keep working on a database that doesn't have
      // migration 0018 yet: deploys don't run migrations, publishing a release does.
      raw_teaching_steps_json: unknown;
      target_release_id: string | null;
      task_statement_title: string | null;
      task_statement_learner_label: string | null;
      guide_diff_exam_guide_says: string | null;
      guide_diff_today_says: string | null;
    };

    if (hasExplicitActiveRelease) {
      try {
        return await db.query<OutcomeItemRow>(
          `SELECT
             aoi.item_position,
             aoi.item_id,
             aoi.item_revision_id,
             aoi.slot_id,
             aoi.domain_id,
             aoi.topic_id,
             aoi.primary_task_statement_id,
             i.pick_count,
             aoi.selected_option_id,
             aoi.selected_option_ids,
             aoi.selected_display_letter,
             aoi.correct_option_id,
             aoi.correct_option_ids,
             aoi.correct_display_letter,
             aoi.is_correct,
             aoi.flagged,
             aoi.pinned_stem_markdown,
             aoi.pinned_options_json,
             aoi.pinned_explanation_summary,
             aoi.pinned_grading_source_refs_json,
             COALESCE(to_jsonb(i) -> 'teaching_steps_json', '[]'::jsonb) AS raw_teaching_steps_json,
             COALESCE($3::text, a.pinned_content_release_id) AS target_release_id,
             NULLIF(BTRIM(ts.title), '') AS task_statement_title,
             NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS task_statement_learner_label,
             COALESCE(gd_pinned.exam_guide_says, gd_active.exam_guide_says) AS guide_diff_exam_guide_says,
             COALESCE(gd_pinned.today_says, gd_active.today_says) AS guide_diff_today_says
           FROM attempt_outcome_items aoi
           JOIN attempts a
             ON a.id = aoi.attempt_id
            AND a.learner_id = aoi.learner_id
            AND a.status IN ('submitted', 'expired')
           LEFT JOIN items i
             ON i.content_release_id = a.pinned_content_release_id
            AND i.item_id = aoi.item_id
           LEFT JOIN task_statements ts
             ON ts.content_release_id = a.pinned_content_release_id
            AND ts.task_statement_id = aoi.primary_task_statement_id
           LEFT JOIN item_guide_differences igd_pinned
             ON igd_pinned.content_release_id = a.pinned_content_release_id
            AND igd_pinned.item_id = aoi.item_id
           LEFT JOIN guide_differences gd_pinned
             ON gd_pinned.content_release_id = igd_pinned.content_release_id
            AND gd_pinned.diff_id = igd_pinned.diff_id
           LEFT JOIN item_guide_differences igd_active
             ON igd_active.content_release_id = $3::text
            AND igd_active.item_id = aoi.item_id
            AND igd_pinned.diff_id IS NULL
           LEFT JOIN guide_differences gd_active
             ON gd_active.content_release_id = igd_active.content_release_id
            AND gd_active.diff_id = igd_active.diff_id
          WHERE aoi.attempt_id = $1
            AND aoi.learner_id = $2
          ORDER BY aoi.item_position ASC`,
          [targetAttemptId, learnerId, explicitActiveReleaseId]
        );
      } catch (err) {
        if ((err as { code?: string }).code !== '42P01') throw err;
        return db.query<OutcomeItemRow>(
          `SELECT
             aoi.item_position,
             aoi.item_id,
             aoi.item_revision_id,
             aoi.slot_id,
             aoi.domain_id,
             aoi.topic_id,
             aoi.primary_task_statement_id,
             i.pick_count,
             aoi.selected_option_id,
             aoi.selected_option_ids,
             aoi.selected_display_letter,
             aoi.correct_option_id,
             aoi.correct_option_ids,
             aoi.correct_display_letter,
             aoi.is_correct,
             aoi.flagged,
             aoi.pinned_stem_markdown,
             aoi.pinned_options_json,
             aoi.pinned_explanation_summary,
             aoi.pinned_grading_source_refs_json,
             COALESCE(to_jsonb(i) -> 'teaching_steps_json', '[]'::jsonb) AS raw_teaching_steps_json,
             COALESCE($3::text, a.pinned_content_release_id) AS target_release_id,
             NULLIF(BTRIM(ts.title), '') AS task_statement_title,
             NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS task_statement_learner_label,
             NULL::text AS guide_diff_exam_guide_says,
             NULL::text AS guide_diff_today_says
           FROM attempt_outcome_items aoi
           JOIN attempts a
             ON a.id = aoi.attempt_id
            AND a.learner_id = aoi.learner_id
            AND a.status IN ('submitted', 'expired')
           LEFT JOIN items i
             ON i.content_release_id = a.pinned_content_release_id
            AND i.item_id = aoi.item_id
           LEFT JOIN task_statements ts
             ON ts.content_release_id = a.pinned_content_release_id
            AND ts.task_statement_id = aoi.primary_task_statement_id
          WHERE aoi.attempt_id = $1
            AND aoi.learner_id = $2
          ORDER BY aoi.item_position ASC`,
          [targetAttemptId, learnerId, explicitActiveReleaseId]
        );
      }
    }

    try {
      return await db.query<OutcomeItemRow>(
        `SELECT
           aoi.item_position,
           aoi.item_id,
           aoi.item_revision_id,
           aoi.slot_id,
           aoi.domain_id,
           aoi.topic_id,
           aoi.primary_task_statement_id,
           i.pick_count,
           aoi.selected_option_id,
           aoi.selected_option_ids,
           aoi.selected_display_letter,
           aoi.correct_option_id,
           aoi.correct_option_ids,
           aoi.correct_display_letter,
           aoi.is_correct,
           aoi.flagged,
           aoi.pinned_stem_markdown,
           aoi.pinned_options_json,
           aoi.pinned_explanation_summary,
           aoi.pinned_grading_source_refs_json,
           COALESCE(to_jsonb(i) -> 'teaching_steps_json', '[]'::jsonb) AS raw_teaching_steps_json,
           COALESCE(ar.content_release_id, a.pinned_content_release_id) AS target_release_id,
           NULLIF(BTRIM(ts.title), '') AS task_statement_title,
           NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS task_statement_learner_label,
           COALESCE(gd_pinned.exam_guide_says, gd_active.exam_guide_says) AS guide_diff_exam_guide_says,
           COALESCE(gd_pinned.today_says, gd_active.today_says) AS guide_diff_today_says
         FROM attempt_outcome_items aoi
         JOIN attempts a
           ON a.id = aoi.attempt_id
          AND a.learner_id = aoi.learner_id
          AND a.status IN ('submitted', 'expired')
         JOIN content_releases cr
           ON cr.id = a.pinned_content_release_id
         LEFT JOIN items i
           ON i.content_release_id = a.pinned_content_release_id
          AND i.item_id = aoi.item_id
         LEFT JOIN task_statements ts
           ON ts.content_release_id = a.pinned_content_release_id
          AND ts.task_statement_id = aoi.primary_task_statement_id
         LEFT JOIN unnest($3::text[], $4::text[]) AS ar(exam_id, content_release_id)
           ON ar.exam_id = cr.exam_id
         LEFT JOIN item_guide_differences igd_pinned
           ON igd_pinned.content_release_id = a.pinned_content_release_id
          AND igd_pinned.item_id = aoi.item_id
         LEFT JOIN guide_differences gd_pinned
           ON gd_pinned.content_release_id = igd_pinned.content_release_id
          AND gd_pinned.diff_id = igd_pinned.diff_id
         LEFT JOIN item_guide_differences igd_active
           ON igd_active.content_release_id = ar.content_release_id
          AND igd_active.item_id = aoi.item_id
          AND igd_pinned.diff_id IS NULL
         LEFT JOIN guide_differences gd_active
           ON gd_active.content_release_id = igd_active.content_release_id
          AND gd_active.diff_id = igd_active.diff_id
        WHERE aoi.attempt_id = $1
          AND aoi.learner_id = $2
        ORDER BY aoi.item_position ASC`,
        [targetAttemptId, learnerId, fallbackActiveExamIds, fallbackActiveReleaseIds]
      );
    } catch (err) {
      if ((err as { code?: string }).code !== '42P01') throw err;
      return db.query<OutcomeItemRow>(
        `SELECT
           aoi.item_position,
           aoi.item_id,
           aoi.item_revision_id,
           aoi.slot_id,
           aoi.domain_id,
           aoi.topic_id,
           aoi.primary_task_statement_id,
           i.pick_count,
           aoi.selected_option_id,
           aoi.selected_option_ids,
           aoi.selected_display_letter,
           aoi.correct_option_id,
           aoi.correct_option_ids,
           aoi.correct_display_letter,
           aoi.is_correct,
           aoi.flagged,
           aoi.pinned_stem_markdown,
           aoi.pinned_options_json,
           aoi.pinned_explanation_summary,
           aoi.pinned_grading_source_refs_json,
           COALESCE(to_jsonb(i) -> 'teaching_steps_json', '[]'::jsonb) AS raw_teaching_steps_json,
           COALESCE(ar.content_release_id, a.pinned_content_release_id) AS target_release_id,
           NULLIF(BTRIM(ts.title), '') AS task_statement_title,
           NULLIF(BTRIM(to_jsonb(ts) ->> 'learner_label'), '') AS task_statement_learner_label,
           NULL::text AS guide_diff_exam_guide_says,
           NULL::text AS guide_diff_today_says
         FROM attempt_outcome_items aoi
         JOIN attempts a
           ON a.id = aoi.attempt_id
          AND a.learner_id = aoi.learner_id
          AND a.status IN ('submitted', 'expired')
         JOIN content_releases cr
           ON cr.id = a.pinned_content_release_id
         LEFT JOIN items i
           ON i.content_release_id = a.pinned_content_release_id
          AND i.item_id = aoi.item_id
         LEFT JOIN task_statements ts
           ON ts.content_release_id = a.pinned_content_release_id
          AND ts.task_statement_id = aoi.primary_task_statement_id
         LEFT JOIN unnest($3::text[], $4::text[]) AS ar(exam_id, content_release_id)
           ON ar.exam_id = cr.exam_id
        WHERE aoi.attempt_id = $1
          AND aoi.learner_id = $2
        ORDER BY aoi.item_position ASC`,
        [targetAttemptId, learnerId, fallbackActiveExamIds, fallbackActiveReleaseIds]
      );
    }
  };

  // Run attempt metadata, outcome, and outcome items in a single parallel round trip.
  // Both outcome queries strictly filter by (attempt_id, learner_id), and results are
  // never exposed until attempt ownership & finalized status checks pass below.
  const [attemptRes, initialOutcomeRes, initialItemsRes] = await Promise.all([
    db.query<{
      id: string;
      learner_id: string;
      form_id: string;
      form_kind: AssessmentFormKind;
      topic_id: string | null;
      pinned_content_release_id: string;
      exam_id: string | null;
      exam_guide_version: string | null;
      status: AttemptStatus;
      is_practice: boolean;
      started_at: Date | string;
      submitted_at: Date | string | null;
      form_title: string | null;
      stable_form_id: string | null;
      form_display_order: number | null;
      form_role: string | null;
      topic_title: string | null;
      topic_learner_title: string | null;
      test_number: number | null;
      total_tests_in_topic: number | null;
    }>(
      `SELECT
         a.id,
         a.learner_id,
         a.form_id,
         a.form_kind,
         a.topic_id,
         a.pinned_content_release_id,
         cr.exam_id AS exam_id,
         COALESCE(c.exam_guide_version, c_rel.exam_guide_version) AS exam_guide_version,
         a.status,
         a.is_practice,
         a.started_at,
         a.submitted_at,
         af.title AS form_title,
         af.stable_form_id,
         af.display_order AS form_display_order,
         af.form_role,
         t.title AS topic_title,
         NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title,
         sibling_tests.test_number,
         sibling_tests.total_tests_in_topic
       FROM attempts a
       LEFT JOIN content_releases cr
         ON cr.id = a.pinned_content_release_id
       LEFT JOIN assessment_forms af
         ON af.content_release_id = a.pinned_content_release_id
        AND af.form_id = a.form_id
       LEFT JOIN topics t
         ON t.content_release_id = a.pinned_content_release_id
        AND t.topic_id = a.topic_id
       LEFT JOIN exam_domains ed
         ON ed.content_release_id = t.content_release_id
        AND ed.domain_id = t.domain_id
       LEFT JOIN courses c
         ON c.content_release_id = ed.content_release_id
        AND c.course_id = ed.course_id
       LEFT JOIN courses c_rel
         ON c_rel.content_release_id = a.pinned_content_release_id
        AND c.course_id IS NULL
       LEFT JOIN LATERAL (
         SELECT
           ranked.test_number,
           ranked.total_tests_in_topic
         FROM (
           SELECT
             af2.form_id,
             ROW_NUMBER() OVER (
               ORDER BY
                 CASE af2.form_role
                   WHEN 'mid_topic' THEN 0
                   WHEN 'end_of_topic' THEN 1
                   ELSE 2
                 END ASC,
                 af2.display_order ASC,
                 af2.form_id ASC
             )::int AS test_number,
             COUNT(*) OVER ()::int AS total_tests_in_topic
           FROM assessment_forms af2
           WHERE af2.content_release_id = a.pinned_content_release_id
             AND af2.form_kind = 'topic_test'
             AND af2.topic_id = a.topic_id
         ) ranked
         WHERE ranked.form_id = a.form_id
       ) sibling_tests ON a.form_kind = 'topic_test' AND a.topic_id IS NOT NULL
      WHERE a.id = $1
      LIMIT 1`,
      [cleanAttemptId]
    ),
    queryOutcome(cleanAttemptId),
    queryOutcomeItems(cleanAttemptId),
  ]);

  const attempt = attemptRes.rows[0];
  if (!attempt || attempt.learner_id !== learnerId) {
    return {
      ok: false,
      status: 404,
      error: 'attempt_not_found',
      message: 'Attempt not found.',
    };
  }

  if (attempt.status === 'in_progress') {
    return {
      ok: false,
      status: 409,
      error: 'attempt_in_progress',
      message: 'Results are not available while an attempt is still in progress.',
    };
  }

  if (attempt.status === 'abandoned') {
    return {
      ok: false,
      status: 403,
      error: 'attempt_abandoned',
      message: 'Abandoned attempts do not produce Results or reveal answer keys.',
    };
  }

  let outcomeRes = initialOutcomeRes;
  let itemsRes = initialItemsRes;

  // Upgrade compatibility: if an owned pre-0007 submitted/expired attempt has no
  // `attempt_outcomes` row yet, backfill it deterministically once under lock from
  // its pinned `attempt_items`/`attempt_options`/`responses`/`items`/`item_keys`.
  if (outcomeRes.rows.length === 0) {
    const ensured = await runInLearnerSerializedTx(db, learnerId, async (client) => {
      // If this is a Topic Test and earlier legacy attempts also exist, backfill in
      // chronological order first so Mastery deltas stay historically accurate.
      if (attempt.form_kind === 'topic_test') {
        const earlierRes = await client.query<{ id: string }>(
          `SELECT a.id
             FROM attempts a
             LEFT JOIN attempt_outcomes ao ON ao.attempt_id = a.id
            WHERE a.learner_id = $1
              AND a.form_kind = 'topic_test'
              AND a.status IN ('submitted', 'expired')
              AND ao.attempt_id IS NULL
            ORDER BY COALESCE(a.submitted_at, a.updated_at, a.started_at) ASC, a.id ASC`,
          [learnerId]
        );
        for (const row of earlierRes.rows) {
          await ensureAttemptOutcomeInTx(client, { attemptId: row.id, learnerId });
        }
      }
      return ensureAttemptOutcomeInTx(client, { attemptId: attempt.id, learnerId });
    });

    if (ensured) {
      [outcomeRes, itemsRes] = await Promise.all([
        queryOutcome(attempt.id),
        queryOutcomeItems(attempt.id),
      ]);
    }
  } else if (itemsRes.rows.length < Number(outcomeRes.rows[0].total_items)) {
    // Snapshot-skew guard: when initialOutcomeRes and initialItemsRes execute concurrently
    // on separate pool connections while a legacy backfill transaction commits, outcomeRes
    // can observe the newly committed row while itemsRes saw the pre-commit empty snapshot.
    itemsRes = await queryOutcomeItems(attempt.id);
  }

  const outcome = outcomeRes.rows[0];
  if (!outcome) {
    return {
      ok: false,
      status: 404,
      error: 'outcome_not_found',
      message: 'Graded outcome not found for this attempt.',
    };
  }

  // Only finalized attempts get here, and `queryOutcomeItems` checks the status again.
  const isCourseOpen = options?.isCourseOpen !== false;
  const openLessonIds = options?.openLessonIds ?? null;
  const attemptExamCode: ExamCode = safeNormalizeExamCode(attempt.exam_id) ?? 'ccar-f';
  const attemptIsAf = isArchitectFoundationsExam(attemptExamCode);
  const attemptContract = resolveExamContractForCourse(
    attemptExamCode,
    attempt.exam_guide_version
  );
  const attemptExamShortName =
    attemptContract?.shortName ?? getExamRegistryEntry(attemptExamCode).shortName;
  const unscoredQuestions = attemptContract
    ? typeof attemptContract.unscoredQuestions === 'number'
      ? attemptContract.unscoredQuestions
      : Math.max(
          0,
          attemptContract.mockShape.questionsPerMock -
            attemptContract.mockShape.scoredQuestionsPerMock
        )
    : 0;
  const rememberedLinkCtx = getRememberedAttemptExamLinkContext(learnerId, attempt.id);
  const showExamParam =
    options?.showExamParam !== undefined
      ? options.showExamParam
      : (rememberedLinkCtx?.showExamParam ?? false);
  const sharedLessonIds =
    options?.sharedLessonIds !== undefined
      ? options.sharedLessonIds
      : (rememberedLinkCtx?.sharedLessonIds ?? null);

  const targetReleaseId = isCourseOpen
    ? itemsRes.rows[0]?.target_release_id
    : attempt.pinned_content_release_id;
  const { resolve: resolveTeachingSteps, lessonOrderById } =
    await loadTeachingStepResolverWithOrder(db, {
      pinnedReleaseId: attempt.pinned_content_release_id,
      targetReleaseId,
      rawRefs: itemsRes.rows.map((row) => row.raw_teaching_steps_json),
      exam: attemptExamCode,
      showExamParam,
      isCourseOpen,
      sharedLessonIds,
    });

  const pinnedTaskStatementsById = parsePinnedTaskStatementsMap(
    outcome.pinned_task_statements_json
  );
  for (const row of itemsRes.rows) {
    const existing = pinnedTaskStatementsById.get(row.primary_task_statement_id);
    const title = row.task_statement_title?.trim() || existing?.title || null;
    const learnerLabel =
      row.task_statement_learner_label?.trim() || existing?.learnerLabel || null;
    if (title || learnerLabel) {
      pinnedTaskStatementsById.set(row.primary_task_statement_id, {
        title,
        learnerLabel,
      });
    }
  }

  const rawTaskStatementBreakdown = Array.isArray(outcome.task_statement_breakdown_json)
    ? outcome.task_statement_breakdown_json
    : [];
  const storedBreakdownByTsId = new Map<
    string,
    { title: string | null; learnerLabel: string | null }
  >();
  for (const row of rawTaskStatementBreakdown) {
    if (!row?.taskStatementId || storedBreakdownByTsId.has(row.taskStatementId)) continue;
    storedBreakdownByTsId.set(row.taskStatementId, {
      title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : null,
      learnerLabel:
        typeof row.learnerLabel === 'string' && row.learnerLabel.trim()
          ? row.learnerLabel.trim()
          : null,
    });
  }

  const items: ResultsItemDTO[] = itemsRes.rows.map((row) => {
    const rawSources = Array.isArray(row.pinned_grading_source_refs_json)
      ? row.pinned_grading_source_refs_json
      : [];
    // Defense-in-depth: re-verify Part 2 Indexed-corpus URL policy on read as well
    const verifiedSources = rawSources.filter(
      (s) => s && typeof s.url === 'string' && isAllowedIndexedCorpusUrl(s.url, attemptExamCode)
    );
    const guideDifference: ResultsGuideDifferenceDTO | undefined =
      row.guide_diff_exam_guide_says && row.guide_diff_today_says
        ? {
            examGuideSays: row.guide_diff_exam_guide_says,
            todaySays: row.guide_diff_today_says,
          }
        : undefined;

    const rawResolvedSteps = resolveTeachingSteps(row.raw_teaching_steps_json);
    const teachingSteps = isCourseOpen
      ? rawResolvedSteps
      : openLessonIds
        ? rawResolvedSteps.filter((step) => openLessonIds.has(step.lessonId))
        : [];
    const pinnedOptions = Array.isArray(row.pinned_options_json) ? row.pinned_options_json : [];
    const multi = deriveOutcomeItemMultiResponseFields({
      rawPickCount: row.pick_count,
      rawSelectedOptionId: row.selected_option_id,
      rawSelectedOptionIds: row.selected_option_ids,
      rawSelectedDisplayLetter: row.selected_display_letter,
      rawCorrectOptionId: row.correct_option_id,
      rawCorrectOptionIds: row.correct_option_ids,
      rawCorrectDisplayLetter: row.correct_display_letter,
      pinnedOptions,
    });
    const pinnedTs = pinnedTaskStatementsById.get(row.primary_task_statement_id);
    const storedTs = storedBreakdownByTsId.get(row.primary_task_statement_id);
    const hydratedItemTs = resolveHydratedTaskStatementLabels({
      examId: attemptExamCode,
      taskStatementId: row.primary_task_statement_id,
      pinnedTitle: row.task_statement_title ?? pinnedTs?.title ?? null,
      pinnedLearnerLabel: row.task_statement_learner_label ?? pinnedTs?.learnerLabel ?? null,
      storedTitle: storedTs?.title ?? null,
      storedLearnerLabel: storedTs?.learnerLabel ?? null,
    });

    return {
      itemPosition: Number(row.item_position),
      itemId: row.item_id,
      itemRevisionId: row.item_revision_id,
      slotId: row.slot_id,
      domainId: row.domain_id,
      topicId: row.topic_id,
      primaryTaskStatementId: row.primary_task_statement_id,
      primaryTaskStatementTitle: hydratedItemTs.title,
      ...(hydratedItemTs.learnerLabel !== null
        ? { primaryTaskStatementLearnerLabel: hydratedItemTs.learnerLabel }
        : !attemptIsAf
          ? { primaryTaskStatementLearnerLabel: null }
          : {}),
      pickCount: multi.pickCount,
      selectedOptionId: row.selected_option_id,
      selectedOptionIds: multi.selectedOptionIds,
      selectedDisplayLetter: row.selected_display_letter,
      selectedDisplayLetters: multi.selectedDisplayLetters,
      correctOptionId: row.correct_option_id,
      correctOptionIds: multi.correctOptionIds,
      correctDisplayLetter: row.correct_display_letter,
      correctDisplayLetters: multi.correctDisplayLetters,
      isCorrect: Boolean(row.is_correct),
      isUnanswered: multi.isUnanswered,
      flagged: Boolean(row.flagged),
      stemMarkdown: row.pinned_stem_markdown,
      options: pinnedOptions,
      explanationSummary: row.pinned_explanation_summary,
      sourceRefs: verifiedSources,
      teachingSteps,
      ...(guideDifference ? { guideDifference } : {}),
    };
  });

  const totalItems = Number(outcome.total_items);
  const correctCount = Number(outcome.correct_count);
  const unansweredCount = Number(outcome.unanswered_count);
  const answeredCount = Math.max(0, totalItems - unansweredCount);
  const missedCount = Math.max(0, totalItems - correctCount);
  const flaggedCount = items.filter((i) => i.flagged).length;

  const returnUrl = buildReturnUrl(attempt.topic_id, attempt.form_id, attempt.form_kind, {
    exam: attemptExamCode,
    showExamParam,
    isCourseOpen,
  });
  const topicUrl = isCourseOpen && attempt.topic_id ? topicHref(attempt.topic_id) : null;

  const isPractice = Boolean(attempt.is_practice);
  const rawMasteryDelta: AttemptMasteryDeltaDTO =
    attempt.form_kind === 'topic_test' && isPractice
      ? {
          appliesToMastery: false,
          topic: null,
          examDomain: null,
        }
      : outcome.mastery_delta_json ?? {
          appliesToMastery: attempt.form_kind === 'topic_test',
          topic: null,
          examDomain: null,
        };
  const normalizedMasteryDelta = normalizeAttemptMasteryDelta(rawMasteryDelta);
  const formattedTopicTitle = attempt.topic_title
    ? formatLearnerTitle(attempt.topic_title, attempt.topic_learner_title)
    : null;
  if (formattedTopicTitle && normalizedMasteryDelta.topic && attempt.topic_id === normalizedMasteryDelta.topic.id) {
    normalizedMasteryDelta.topic.title = formattedTopicTitle;
  }

  const formattedTitle = formatAssessmentName({
    formKind: attempt.form_kind,
    scope: 'global',
    formId: attempt.form_id,
    stableFormId: attempt.stable_form_id,
    displayOrder:
      attempt.form_display_order !== null ? Number(attempt.form_display_order) : null,
    formRole: attempt.form_role,
    testNumber: attempt.test_number !== null ? Number(attempt.test_number) : null,
    totalTestsInTopic:
      attempt.total_tests_in_topic !== null ? Number(attempt.total_tests_in_topic) : null,
    topicTitle: attempt.topic_title,
    topicLearnerTitle: attempt.topic_learner_title,
    rawTitle: attempt.form_title,
  });

  const results: AttemptResultsDTO = {
    attemptId: attempt.id,
    learnerId: attempt.learner_id,
    formId: attempt.form_id,
    formKind: attempt.form_kind,
    topicId: attempt.topic_id,
    topicTitle: formattedTopicTitle,
    examId: attemptExamCode,
    examShortName: attemptExamShortName,
    unscoredQuestions,
    title: formattedTitle,
    pinnedContentReleaseId: attempt.pinned_content_release_id,
    status: attempt.status,
    isPractice,
    startedAt: toIso(attempt.started_at) ?? new Date().toISOString(),
    submittedAt: toIso(attempt.submitted_at),
    gradedAt: toIso(outcome.graded_at) ?? new Date().toISOString(),
    totalItems,
    answeredCount,
    correctCount,
    missedCount,
    unansweredCount,
    flaggedCount,
    accuracyPct: Number(outcome.accuracy_pct),
    elapsedSeconds: Number(outcome.elapsed_seconds),
    defaultFilter: missedCount > 0 ? 'missed' : 'all',
    deterministicCostLabel: 'Instant score',
    returnUrl,
    topicUrl,
    debriefUrl: attemptDebriefHref(attempt.id),
    ...(options?.isCourseOpen !== undefined ? { isCourseOpen: options.isCourseOpen } : {}),
    ...(lessonOrderById ? { lessonOrderById } : {}),
    topicBreakdown: Array.isArray(outcome.topic_breakdown_json)
      ? outcome.topic_breakdown_json.map((row) => ({
          ...row,
          title:
            formattedTopicTitle && row.topicId === attempt.topic_id
              ? formattedTopicTitle
              : formatLearnerTitle(row.title),
        }))
      : [],
    taskStatementBreakdown: rawTaskStatementBreakdown.map((row) => {
      const pinnedTs = pinnedTaskStatementsById.get(row.taskStatementId);
      const hydrated = resolveHydratedTaskStatementLabels({
        examId: attemptExamCode,
        taskStatementId: row.taskStatementId,
        pinnedTitle: pinnedTs?.title ?? null,
        pinnedLearnerLabel: pinnedTs?.learnerLabel ?? null,
        storedTitle: row.title,
        storedLearnerLabel: row.learnerLabel,
      });
      if (attemptIsAf) {
        return hydrated.learnerLabel
          ? { ...row, title: hydrated.title, learnerLabel: hydrated.learnerLabel }
          : { ...row, title: hydrated.title };
      }
      return {
        ...row,
        title: hydrated.title,
        learnerLabel: hydrated.learnerLabel,
      };
    }),
    masteryDelta: normalizedMasteryDelta,
    items,
  };

  return { ok: true, results };
}
