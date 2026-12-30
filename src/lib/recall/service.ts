import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  compileConceptCheckSurface,
  validateA2uiMessages,
} from '@/lib/a2ui/server-compiler';
import {
  insertFreshSurfaceInTx,
  listProductionSurfaces,
} from '@/lib/a2ui/surface-store';
import { extractRawTeachingStepRefs } from '@/lib/assessments/teaching-steps';
import {
  getDefaultCcarFContract,
  getExamContract,
  listRegisteredExamContracts,
} from '@/lib/content/exam-contracts';
import {
  normalizeExamCode,
  type ExamCode,
} from '@/lib/content/exam-registry';
import {
  activeReleaseForExam,
  openExams as loadOpenExams,
  requireExam,
  type ExamContext,
  type ExamViewer,
} from '@/lib/content/exam-visibility';
import {
  isPoolInstance,
  registerImmutableReleaseCacheClearer,
  type DbQueryable,
} from '@/lib/content/projections';
import { WidgetAssetSchema, type ConceptCheckAssetDocument } from '@/lib/content/schemas';
import {
  CopyCheckedFactSchema,
  CourseFitJsonSchema,
  applySentencesToRuntimeBeats,
  applySentencesToRuntimeFacts,
  isGuideSectionKey,
  stripHomeGuideFromCheckedFacts,
  type CopyCheckedFactDocument,
} from '@/lib/content/shared-lessons';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { lockLearnerRow } from '@/lib/db/learner-lock';
import { dbQuery, getDbPool, withPoolTransaction, withTransaction } from '@/lib/db/pool';
import {
  batchLoadLessonReleasePresence,
  resolveSharedLessonContentRelease,
  type SharedLessonExamSlice,
  type SharedLessonSessionPin,
} from '@/lib/lesson/release-resolution';
import {
  getServerClock,
  isDeterministicShuffleEnabled,
} from '@/lib/testing/adapters';
import {
  addLocalCalendarDays,
  resolveLocalCalendarDate,
  type ClientCalendarContext,
} from './calendar';
import {
  buildRecallCourseHref,
  buildRecallQuestionsHref,
  buildRecallStepHref,
  normalizeRecallExamId,
  shouldIncludeRecallExamParam,
  type RecallExamLinkOptions,
  type RecallStepHrefOptions,
} from './links';
import {
  RECALL_DAILY_SESSION_CONFLICT_ERROR_CODE,
  RECALL_DAILY_SESSION_CONFLICT_MESSAGE,
  RecallDailySessionConflictError,
  isRecallDailySessionConflictError,
  type RecallAnswerRevealDTO,
  type RecallCourseHomeSummaryDTO,
  type RecallQuestionMetaDTO,
  type RecallSessionItemInternal,
  type RecallSessionStateDTO,
  type RecallSourceKind,
  type RecallStage,
} from './types';

export {
  RECALL_DAILY_SESSION_CONFLICT_ERROR_CODE,
  RECALL_DAILY_SESSION_CONFLICT_MESSAGE,
  RecallDailySessionConflictError,
  buildRecallCourseHref,
  buildRecallQuestionsHref,
  buildRecallStepHref,
  isRecallDailySessionConflictError,
  normalizeRecallExamId,
  shouldIncludeRecallExamParam,
  type RecallExamLinkOptions,
  type RecallStepHrefOptions,
};

export const RECALL_DAILY_CAP = 5;
export const RECALL_MISS_RETRY_DAYS = 1;
export const RECALL_CONFIRM_DAYS = 7;
export const RECALL_LESSON_REVIEW_DAYS = 7;

export interface RecallTwinCatalogEntry {
  twinAssetId: string;
  parentQuizAssetId: string;
  lessonId: string;
  beatId: string;
  beatIndex: number;
  lessonTitle: string;
  stepTitle: string;
  parentQuizOrder: number;
  lessonCurriculumOrder: number;
}

export interface RecallStepCatalogEntry {
  lessonId: string;
  beatId: string;
  beatIndex: number;
  lessonTitle: string;
  stepTitle: string;
  twins: RecallTwinCatalogEntry[];
  activeGradedItemCount: number;
}

export interface RecallReleaseCatalog {
  contentReleaseId: string;
  twinsByParentQuizAssetId: ReadonlyMap<string, RecallTwinCatalogEntry>;
  twinsByLessonId: ReadonlyMap<string, RecallTwinCatalogEntry[]>;
  stepsByKey: ReadonlyMap<string, RecallStepCatalogEntry>;
}

const MAX_CACHED_RECALL_CATALOG_RELEASES = 16;
const recallCatalogPoolCache = new WeakMap<Pool, Map<string, RecallReleaseCatalog>>();

registerImmutableReleaseCacheClearer((pool) => {
  recallCatalogPoolCache.delete(pool);
});

export function makeRecallStepKey(lessonId: string, beatId: string): string {
  return `${lessonId}::${beatId}`;
}

function getPoolScopedCatalogMap(pool: Pool): Map<string, RecallReleaseCatalog> {
  let map = recallCatalogPoolCache.get(pool);
  if (!map) {
    map = new Map<string, RecallReleaseCatalog>();
    recallCatalogPoolCache.set(pool, map);
  }
  return map;
}

function extractStepTitle(rawBeat: Record<string, unknown>, beatIndex: number): string {
  const learnerObj =
    rawBeat.learner && typeof rawBeat.learner === 'object' && !Array.isArray(rawBeat.learner)
      ? (rawBeat.learner as Record<string, unknown>)
      : null;
  if (learnerObj && typeof learnerObj.title === 'string' && learnerObj.title.trim()) {
    return learnerObj.title.trim();
  }
  if (typeof rawBeat.title === 'string' && rawBeat.title.trim()) {
    return rawBeat.title.trim();
  }
  return `Step ${beatIndex + 1}`;
}

/**
 * Loads the immutable twin catalog for a published `content_release_id`.
 * Memoized per Pool instance (cleared by `clearImmutableReleaseCachesForTests`).
 */
export async function loadRecallReleaseCatalog(
  db: DbQueryable,
  contentReleaseId: string
): Promise<RecallReleaseCatalog> {
  const poolHandle = isPoolInstance(db) ? db : null;
  if (poolHandle) {
    const cached = recallCatalogPoolCache.get(poolHandle)?.get(contentReleaseId);
    if (cached) return cached;
  }

  const lessonsQuery = () =>
    db.query<{
      lesson_id: string;
      title: string;
      learner_title: string | null;
      blueprint_json: Record<string, unknown> | null;
      curriculum_order: number | string;
    }>(
      `SELECT
         l.lesson_id,
         l.title,
         NULLIF(BTRIM(l.blueprint_json->>'learner_title'), '') AS learner_title,
         l.blueprint_json,
         CASE
           WHEN tso.topic_study_rank IS NOT NULL
             THEN (tso.topic_study_rank * 100 + COALESCE(l.display_order, 0))
           WHEN jsonb_typeof(c.metadata_json->'topic_study_order') = 'array'
             AND jsonb_array_length(c.metadata_json->'topic_study_order') > 0
             THEN (1000000 + COALESCE(d.display_order, 0) * 10000 + COALESCE(t.display_order, 0) * 100 + COALESCE(l.display_order, 0))
           ELSE (COALESCE(d.display_order, 0) * 10000 + COALESCE(t.display_order, 0) * 100 + COALESCE(l.display_order, 0))
         END AS curriculum_order
       FROM lessons l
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
      [contentReleaseId]
    );
  const twinsQuery = () =>
    db.query<{
      asset_id: string;
      lesson_id: string;
      twin_of_asset_id: string;
      covers_beat_id: string | null;
      display_order: number;
    }>(
      `SELECT
         asset_id,
         lesson_id,
         BTRIM(asset_json->>'twin_of_asset_id') AS twin_of_asset_id,
         NULLIF(BTRIM(asset_json->>'covers_beat_id'), '') AS covers_beat_id,
         display_order
       FROM lesson_assets
      WHERE content_release_id = $1
        AND widget_kind = 'concept_check'
        AND NULLIF(BTRIM(asset_json->>'twin_of_asset_id'), '') IS NOT NULL
      ORDER BY lesson_id ASC, display_order ASC, asset_id ASC`,
      [contentReleaseId]
    );
  const itemsQuery = () =>
    db.query<{
      teaching_steps_json: unknown;
    }>(
      `SELECT COALESCE(to_jsonb(i)->'teaching_steps_json', '[]'::jsonb) AS teaching_steps_json
         FROM items i
        WHERE i.content_release_id = $1
          AND i.status = 'active'`,
      [contentReleaseId]
    );

  const [lessonsRes, twinsRes, itemsRes] = poolHandle
    ? await Promise.all([lessonsQuery(), twinsQuery(), itemsQuery()])
    : [await lessonsQuery(), await twinsQuery(), await itemsQuery()];

  const quizOrderByLesson = new Map<string, Map<string, number>>();
  const lessonMeta = new Map<
    string,
    { lessonTitle: string; curriculumOrder: number }
  >();
  const stepsByKey = new Map<string, RecallStepCatalogEntry>();

  for (const row of lessonsRes.rows) {
    const lessonTitle = formatLearnerTitle(row.title, row.learner_title);
    const curriculumOrder = Number(row.curriculum_order) || 0;
    lessonMeta.set(row.lesson_id, { lessonTitle, curriculumOrder });

    const bp = row.blueprint_json && typeof row.blueprint_json === 'object' ? row.blueprint_json : {};
    const rawQuizIds = Array.isArray(bp.quiz_asset_ids) ? bp.quiz_asset_ids : [];
    const quizMap = new Map<string, number>();
    rawQuizIds.forEach((qid, idx) => {
      if (typeof qid === 'string' && qid.trim()) {
        quizMap.set(qid.trim(), idx);
      }
    });
    quizOrderByLesson.set(row.lesson_id, quizMap);

    const rawBeats = Array.isArray(bp.teaching_beats) ? bp.teaching_beats : [];
    rawBeats.forEach((rawBeat, idx) => {
      if (!rawBeat || typeof rawBeat !== 'object') return;
      const beatObj = rawBeat as Record<string, unknown>;
      const beatId =
        typeof beatObj.beat_id === 'string' && beatObj.beat_id.trim()
          ? beatObj.beat_id.trim()
          : `beat_${idx + 1}`;
      stepsByKey.set(makeRecallStepKey(row.lesson_id, beatId), {
        lessonId: row.lesson_id,
        beatId,
        beatIndex: idx,
        lessonTitle,
        stepTitle: extractStepTitle(beatObj, idx),
        twins: [],
        activeGradedItemCount: 0,
      });
    });
  }

  for (const itemRow of itemsRes.rows) {
    const refs = extractRawTeachingStepRefs(itemRow.teaching_steps_json);
    for (const ref of refs) {
      const step = stepsByKey.get(makeRecallStepKey(ref.lessonId, ref.beatId));
      if (step) {
        step.activeGradedItemCount += 1;
      }
    }
  }

  const twinsByParentQuizAssetId = new Map<string, RecallTwinCatalogEntry>();
  const twinsByLessonId = new Map<string, RecallTwinCatalogEntry[]>();

  for (const row of twinsRes.rows) {
    const meta = lessonMeta.get(row.lesson_id);
    if (!meta) continue;
    const quizOrderMap = quizOrderByLesson.get(row.lesson_id);
    const parentQuizOrder = quizOrderMap?.get(row.twin_of_asset_id) ?? 9999;

    const beatId = row.covers_beat_id ?? '';
    const stepEntry = beatId
      ? stepsByKey.get(makeRecallStepKey(row.lesson_id, beatId))
      : undefined;
    if (!stepEntry) continue;

    const entry: RecallTwinCatalogEntry = {
      twinAssetId: row.asset_id,
      parentQuizAssetId: row.twin_of_asset_id,
      lessonId: row.lesson_id,
      beatId: stepEntry.beatId,
      beatIndex: stepEntry.beatIndex,
      lessonTitle: stepEntry.lessonTitle,
      stepTitle: stepEntry.stepTitle,
      parentQuizOrder,
      lessonCurriculumOrder: meta.curriculumOrder,
    };

    twinsByParentQuizAssetId.set(entry.parentQuizAssetId, entry);
    stepEntry.twins.push(entry);

    const lessonList = twinsByLessonId.get(entry.lessonId) ?? [];
    lessonList.push(entry);
    twinsByLessonId.set(entry.lessonId, lessonList);
  }

  for (const step of stepsByKey.values()) {
    step.twins.sort((a, b) => {
      if (a.parentQuizOrder !== b.parentQuizOrder) return a.parentQuizOrder - b.parentQuizOrder;
      return a.twinAssetId.localeCompare(b.twinAssetId);
    });
  }
  for (const list of twinsByLessonId.values()) {
    list.sort((a, b) => {
      if (a.parentQuizOrder !== b.parentQuizOrder) return a.parentQuizOrder - b.parentQuizOrder;
      return a.twinAssetId.localeCompare(b.twinAssetId);
    });
  }

  const catalog: RecallReleaseCatalog = {
    contentReleaseId,
    twinsByParentQuizAssetId,
    twinsByLessonId,
    stepsByKey,
  };

  if (poolHandle) {
    const map = getPoolScopedCatalogMap(poolHandle);
    if (map.size >= MAX_CACHED_RECALL_CATALOG_RELEASES && !map.has(contentReleaseId)) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(contentReleaseId, catalog);
  }

  return catalog;
}

function deterministicShuffleOptions<T extends { id: string }>(
  options: readonly T[],
  seed: string,
  avoidOrder?: readonly string[] | null
): T[] {
  if (options.length <= 1) return [...options];

  if (isDeterministicShuffleEnabled()) {
    const copy = [...options];
    if (
      Array.isArray(avoidOrder) &&
      avoidOrder.length === copy.length &&
      copy.every((opt, idx) => opt.id === avoidOrder[idx])
    ) {
      return [...copy.slice(1), copy[0]];
    }
    return copy;
  }

  const rankFor = (optId: string, salt: string): string =>
    crypto.createHash('sha256').update(`${seed}:${salt}:${optId}`).digest('hex');

  const sortWithSalt = (salt: string): T[] =>
    [...options].sort((a, b) => {
      const ha = rankFor(a.id, salt);
      const hb = rankFor(b.id, salt);
      if (ha !== hb) return ha < hb ? -1 : 1;
      return a.id.localeCompare(b.id);
    });

  let shuffled = sortWithSalt('0');
  if (
    Array.isArray(avoidOrder) &&
    avoidOrder.length === shuffled.length &&
    shuffled.every((opt, idx) => opt.id === avoidOrder[idx])
  ) {
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      const candidate = sortWithSalt(String(attempt));
      if (!candidate.every((opt, idx) => opt.id === avoidOrder[idx])) {
        shuffled = candidate;
        break;
      }
    }
    if (shuffled.every((opt, idx) => opt.id === avoidOrder[idx])) {
      shuffled = [...shuffled.slice(1), shuffled[0]];
    }
  }
  return shuffled;
}

function buildRecallItemId(): string {
  return `rci_${crypto.randomUUID().replace(/-/g, '')}`;
}

function buildRecallDailySessionId(): string {
  return `rds_${crypto.randomUUID().replace(/-/g, '')}`;
}

function buildRecallTutorSessionId(): string {
  return `tsr_${crypto.randomUUID().replace(/-/g, '')}`;
}

function isSameOptionOrder(a: readonly string[] | null | undefined, b: readonly string[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false;
  return a.every((v, idx) => v === b[idx]);
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toPublicQuestionMeta(
  item: RecallSessionItemInternal,
  linkOptions: RecallStepHrefOptions
): RecallQuestionMetaDTO {
  if (!item.answered) {
    return {
      questionIndex: item.questionIndex,
      surfaceId: item.surfaceId,
      answered: false,
      isCorrect: null,
      lessonId: null,
      beatId: null,
      beatIndex: null,
      lessonTitle: null,
      stepTitle: null,
      stepHref: null,
    };
  }
  return {
    questionIndex: item.questionIndex,
    surfaceId: item.surfaceId,
    answered: true,
    isCorrect: item.isCorrect,
    lessonId: item.lessonId,
    beatId: item.beatId,
    beatIndex: item.beatIndex,
    lessonTitle: item.lessonTitle,
    stepTitle: item.stepTitle,
    stepHref: buildRecallStepHref(item.lessonId, item.beatId, linkOptions),
  };
}

function toAnswerRevealDto(
  item: RecallSessionItemInternal,
  linkOptions: RecallStepHrefOptions
): RecallAnswerRevealDTO {
  return {
    lessonId: item.lessonId,
    beatId: item.beatId,
    beatIndex: item.beatIndex,
    lessonTitle: item.lessonTitle,
    stepTitle: item.stepTitle,
    stepHref: buildRecallStepHref(item.lessonId, item.beatId, linkOptions),
  };
}

const LEGACY_RECALL_DAILY_SESSION_CONSTRAINTS = new Set([
  'uq_tutor_sessions_learner_recall_date',
  'recall_daily_sessions_learner_id_local_date_key',
]);

function extractLegacyRecallConflictConstraint(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const pgErr = err as { code?: unknown; constraint?: unknown; message?: unknown };
  if (pgErr.code !== '23505') return null;
  if (
    typeof pgErr.constraint === 'string' &&
    LEGACY_RECALL_DAILY_SESSION_CONSTRAINTS.has(pgErr.constraint)
  ) {
    return pgErr.constraint;
  }
  if (typeof pgErr.message === 'string') {
    for (const constraint of LEGACY_RECALL_DAILY_SESSION_CONSTRAINTS) {
      if (pgErr.message.includes(constraint)) {
        return constraint;
      }
    }
  }
  return null;
}

function parseSkippedByExam(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim()) {
      out[key] = value.trim();
    }
  }
  return out;
}

function resolveTargetExamCode(
  explicitExamId: ExamCode,
  contextExamCode?: ExamCode
): ExamCode {
  const normalizedExplicit = normalizeExamCode(explicitExamId);
  if (contextExamCode !== undefined) {
    const normalizedContext = normalizeExamCode(contextExamCode);
    if (normalizedExplicit !== normalizedContext) {
      throw new Error(
        `Conflicting recall examId "${normalizedExplicit}" vs examContext "${normalizedContext}"`
      );
    }
  }
  return normalizedExplicit;
}

function parseRowExamCode(raw: string | null | undefined, fallback: ExamCode = 'ccar-f'): ExamCode {
  if (!raw) return fallback;
  try {
    return normalizeExamCode(raw);
  } catch {
    return fallback;
  }
}

interface RawRecallItemRow {
  id: string;
  learner_id: string;
  target_key: string;
  lesson_id: string;
  beat_id: string;
  preferred_quiz_asset_id: string | null;
  source_kind: RecallSourceKind;
  stage: RecallStage;
  due_local_date: string | null;
  queued_at: Date | string;
  last_option_order_json: unknown;
}

function resolveTwinForRecallItem(
  row: RawRecallItemRow,
  catalog: RecallReleaseCatalog
): RecallTwinCatalogEntry | null {
  if (row.preferred_quiz_asset_id) {
    const exact = catalog.twinsByParentQuizAssetId.get(row.preferred_quiz_asset_id);
    if (exact) return exact;
  }

  const step = catalog.stepsByKey.get(makeRecallStepKey(row.lesson_id, row.beat_id));
  if (step && step.twins.length > 0) {
    return step.twins[0];
  }

  if (row.target_key.endsWith('::lesson_review')) {
    const lessonTwins = catalog.twinsByLessonId.get(row.lesson_id);
    return lessonTwins?.[0] ?? null;
  }

  return null;
}

async function upsertMissedRecallItemInTx(
  client: PoolClient,
  params: {
    learnerId: string;
    targetKey: string;
    lessonId: string;
    beatId: string;
    preferredQuizAssetId: string | null;
    dueLocalDate: string;
    queuedAt: Date;
    now: Date;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO recall_items (
       id, learner_id, target_key, lesson_id, beat_id,
       preferred_quiz_asset_id, source_kind, stage,
       due_local_date, queued_at, created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, 'missed', 'pending_first', $7, $8, $9, $9)
     ON CONFLICT (learner_id, target_key) DO UPDATE
       SET source_kind = 'missed',
           stage = 'pending_first',
           due_local_date = EXCLUDED.due_local_date,
           preferred_quiz_asset_id = COALESCE(EXCLUDED.preferred_quiz_asset_id, recall_items.preferred_quiz_asset_id),
           queued_at = LEAST(recall_items.queued_at, EXCLUDED.queued_at),
           updated_at = EXCLUDED.updated_at`,
    [
      buildRecallItemId(),
      params.learnerId,
      params.targetKey,
      params.lessonId,
      params.beatId,
      params.preferredQuizAssetId,
      params.dueLocalDate,
      params.queuedAt,
      params.now,
    ]
  );
}

/**
 * Records a Lesson quiz miss (never cleared on quiz retake).
 * Queues the twin belonging to the missed parent quiz question for tomorrow.
 */
export async function recordLessonQuizMiss(params: {
  learnerId: string;
  lessonId: string;
  beatId: string;
  quizAssetId: string;
  calendarCtx?: ClientCalendarContext | null;
  now?: Date;
}): Promise<void> {
  const now = params.now ?? getServerClock().now();
  const todayLocalDate = resolveLocalCalendarDate(now, params.calendarCtx);
  const dueLocalDate = addLocalCalendarDays(todayLocalDate, RECALL_MISS_RETRY_DAYS);
  const targetKey = `${params.lessonId}::${params.beatId}::${params.quizAssetId}`;

  await withTransaction(async (client) => {
    await upsertMissedRecallItemInTx(client, {
      learnerId: params.learnerId,
      targetKey,
      lessonId: params.lessonId,
      beatId: params.beatId,
      preferredQuizAssetId: params.quizAssetId,
      dueLocalDate,
      queuedAt: now,
      now,
    });
  });
}

/**
 * Records all wrong or blank items from a graded Topic Test or Mock Exam attempt
 * (both scored and practice, both submitted and expired) inside the grading transaction.
 * For assessment misses, always selects the Step's first twin ("In every other case the first one comes").
 */
export async function recordAssessmentMissesInTx(
  client: PoolClient,
  params: {
    learnerId: string;
    contentReleaseId: string;
    missedItemIds: readonly string[];
    calendarCtx?: ClientCalendarContext | null;
    now: Date;
  }
): Promise<void> {
  const uniqueMissedIds = [...new Set(params.missedItemIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueMissedIds.length === 0) return;

  const todayLocalDate = resolveLocalCalendarDate(params.now, params.calendarCtx);
  const dueLocalDate = addLocalCalendarDays(todayLocalDate, RECALL_MISS_RETRY_DAYS);

  const itemRefsRes = await client.query<{
    item_id: string;
    teaching_steps_json: unknown;
  }>(
    `SELECT item_id,
            COALESCE(to_jsonb(i)->'teaching_steps_json', '[]'::jsonb) AS teaching_steps_json
       FROM items i
      WHERE i.content_release_id = $1
        AND i.item_id = ANY($2::text[])`,
    [params.contentReleaseId, uniqueMissedIds]
  );
  const catalog = await loadRecallReleaseCatalog(client, params.contentReleaseId);

  for (const itemRow of itemRefsRes.rows) {
    const refs = extractRawTeachingStepRefs(itemRow.teaching_steps_json);
    for (const ref of refs) {
      const stepKey = makeRecallStepKey(ref.lessonId, ref.beatId);
      const stepEntry = catalog.stepsByKey.get(stepKey);
      const twins = stepEntry?.twins ?? [];

      if (twins.length === 0) {
        // Save the miss even when no twin exists yet so it surfaces automatically later.
        await upsertMissedRecallItemInTx(client, {
          learnerId: params.learnerId,
          targetKey: stepKey,
          lessonId: ref.lessonId,
          beatId: ref.beatId,
          preferredQuizAssetId: null,
          dueLocalDate,
          queuedAt: params.now,
          now: params.now,
        });
        continue;
      }

      const chosenTwin = twins[0];
      const targetKey = `${ref.lessonId}::${ref.beatId}::${chosenTwin.parentQuizAssetId}`;

      // Remove any legacy pre-twin placeholder row for this Step while preserving its earlier queued_at.
      const legacyRes = await client.query<{ queued_at: Date | string }>(
        `DELETE FROM recall_items
          WHERE learner_id = $1
            AND target_key = $2
          RETURNING queued_at`,
        [params.learnerId, stepKey]
      );
      const legacyQueuedAt = legacyRes.rows[0]?.queued_at
        ? new Date(legacyRes.rows[0].queued_at)
        : null;
      const queuedAt =
        legacyQueuedAt && legacyQueuedAt.getTime() < params.now.getTime()
          ? legacyQueuedAt
          : params.now;

      await upsertMissedRecallItemInTx(client, {
        learnerId: params.learnerId,
        targetKey,
        lessonId: ref.lessonId,
        beatId: ref.beatId,
        preferredQuizAssetId: chosenTwin.parentQuizAssetId,
        dueLocalDate,
        queuedAt,
        now: params.now,
      });
    }
  }
}

/**
 * Records a completed Lesson inside `applyLessonProgressMutation` so a mistake-free
 * Lesson becomes eligible for one review question 7 local days later.
 */
export async function recordLessonFinishedInTx(
  client: PoolClient,
  params: {
    learnerId: string;
    lessonId: string;
    calendarCtx?: ClientCalendarContext | null;
    now: Date;
  }
): Promise<void> {
  const completedLocalDate = resolveLocalCalendarDate(params.now, params.calendarCtx);
  const eligibleLocalDate = addLocalCalendarDays(
    completedLocalDate,
    RECALL_LESSON_REVIEW_DAYS
  );

  await client.query(
    `INSERT INTO recall_finished_lessons (
       learner_id, lesson_id, completed_local_date, eligible_local_date, materialized_at, created_at
     )
     VALUES ($1, $2, $3, $4, NULL, $5)
     ON CONFLICT (learner_id, lesson_id) DO NOTHING`,
    [params.learnerId, params.lessonId, completedLocalDate, eligibleLocalDate, params.now]
  );
}

/**
 * Materializes due mistake-free Lesson review items once twins exist for the Lesson.
 * If a Lesson has 0 twins in the resolved release, `materialized_at` stays NULL so it
 * surfaces automatically once twins publish.
 *
 * When `openExams` is supplied, resolves each pending Lesson's release through the shared
 * `#207` version-resolution helper (finished Lesson WITH `tutor_sessions` row stays pinned;
 * finished Lesson WITHOUT `tutor_sessions` row resolves to Home's open release else address
 * exam's live release) and loads `loadRecallReleaseCatalog` per distinct resolved release.
 * When `openExams` is omitted, keeps existing single-release behavior on `contentReleaseId`.
 */
export async function materializeDueFinishedLessons(params: {
  learnerId: string;
  todayLocalDate: string;
  contentReleaseId: string;
  addressExam?: SharedLessonExamSlice;
  openExams?: readonly SharedLessonExamSlice[];
  now?: Date;
  db?: DbQueryable;
}): Promise<number> {
  const db = params.db ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();

  const pendingRes = await db.query<{
    lesson_id: string;
    eligible_local_date: string;
    created_at: Date | string;
  }>(
    `SELECT lesson_id, eligible_local_date, created_at
       FROM recall_finished_lessons
      WHERE learner_id = $1
        AND materialized_at IS NULL
        AND eligible_local_date <= $2
      ORDER BY eligible_local_date ASC, created_at ASC, lesson_id ASC`,
    [params.learnerId, params.todayLocalDate]
  );

  if (pendingRes.rows.length === 0) return 0;

  const resolvedReleaseByLessonId = new Map<string, string>();
  const catalogByReleaseId = new Map<string, RecallReleaseCatalog>();

  if (params.openExams !== undefined) {
    const openExamsList = params.openExams;
    let addressExam: SharedLessonExamSlice | undefined =
      params.addressExam ??
      openExamsList.find((exam) => exam.releaseId === params.contentReleaseId);

    if (!addressExam) {
      const relRes = await db.query<{ exam_id: string }>(
        `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
        [params.contentReleaseId]
      );
      let examCode: ExamCode = 'ccar-f';
      const rawExamId = relRes.rows[0]?.exam_id;
      if (rawExamId) {
        try {
          examCode = normalizeExamCode(rawExamId);
        } catch {
          examCode = 'ccar-f';
        }
      }
      addressExam = {
        examCode,
        releaseId: params.contentReleaseId,
        namespace: '',
      };
    }

    const pendingLessonIds = pendingRes.rows.map((row) => row.lesson_id);
    const candidateReleaseIds = [
      ...new Set([
        addressExam.releaseId,
        ...openExamsList.map((exam) => exam.releaseId),
      ]),
    ];

    const [sessionsRes, presenceSet] = isPoolInstance(db)
      ? await Promise.all([
          db.query<{
            lesson_id: string;
            pinned_content_release_id: string;
            pinned_corpus_namespace: string;
          }>(
            `SELECT lesson_id, pinned_content_release_id, pinned_corpus_namespace
               FROM tutor_sessions
              WHERE learner_id = $1
                AND session_kind = 'lesson'
                AND lesson_id = ANY($2::text[])`,
            [params.learnerId, pendingLessonIds]
          ),
          batchLoadLessonReleasePresence(db, candidateReleaseIds, pendingLessonIds),
        ])
      : [
          await db.query<{
            lesson_id: string;
            pinned_content_release_id: string;
            pinned_corpus_namespace: string;
          }>(
            `SELECT lesson_id, pinned_content_release_id, pinned_corpus_namespace
               FROM tutor_sessions
              WHERE learner_id = $1
                AND session_kind = 'lesson'
                AND lesson_id = ANY($2::text[])`,
            [params.learnerId, pendingLessonIds]
          ),
          await batchLoadLessonReleasePresence(db, candidateReleaseIds, pendingLessonIds),
        ];

    const sessionByLessonId = new Map<string, SharedLessonSessionPin>();
    for (const sRow of sessionsRes.rows) {
      if (!sessionByLessonId.has(sRow.lesson_id)) {
        sessionByLessonId.set(sRow.lesson_id, {
          pinnedContentReleaseId: sRow.pinned_content_release_id,
          pinnedCorpusNamespace: sRow.pinned_corpus_namespace,
        });
      }
    }

    const distinctReleaseIds = new Set<string>();
    for (const row of pendingRes.rows) {
      const existingSession = sessionByLessonId.get(row.lesson_id) ?? null;
      const resolution = await resolveSharedLessonContentRelease({
        lessonId: row.lesson_id,
        addressExam,
        openExams: openExamsList,
        existingSession,
        progressStatus: 'completed',
        releaseHasLesson: (releaseId, lessonId) =>
          presenceSet.has(`${releaseId}\0${lessonId}`),
      });
      resolvedReleaseByLessonId.set(row.lesson_id, resolution.contentReleaseId);
      distinctReleaseIds.add(resolution.contentReleaseId);
    }

    const releaseIdList = [...distinctReleaseIds];
    const catalogs = isPoolInstance(db)
      ? await Promise.all(
          releaseIdList.map((relId) => loadRecallReleaseCatalog(db, relId))
        )
      : await (async () => {
          const out: RecallReleaseCatalog[] = [];
          for (const relId of releaseIdList) {
            out.push(await loadRecallReleaseCatalog(db, relId));
          }
          return out;
        })();

    releaseIdList.forEach((relId, i) => {
      catalogByReleaseId.set(relId, catalogs[i]);
    });
  } else {
    const singleCatalog = await loadRecallReleaseCatalog(db, params.contentReleaseId);
    catalogByReleaseId.set(params.contentReleaseId, singleCatalog);
    for (const row of pendingRes.rows) {
      resolvedReleaseByLessonId.set(row.lesson_id, params.contentReleaseId);
    }
  }

  const existingStepsRes = await db.query<{ lesson_id: string; beat_id: string }>(
    `SELECT DISTINCT lesson_id, beat_id
       FROM recall_items
      WHERE learner_id = $1`,
    [params.learnerId]
  );
  const existingStepKeys = new Set(
    existingStepsRes.rows.map((r) => makeRecallStepKey(r.lesson_id, r.beat_id))
  );

  let materializedCount = 0;

  const runOnClient = async (client: PoolClient) => {
    for (const row of pendingRes.rows) {
      const targetReleaseId =
        resolvedReleaseByLessonId.get(row.lesson_id) ?? params.contentReleaseId;
      const catalog = catalogByReleaseId.get(targetReleaseId);
      if (!catalog) continue;

      const candidateSteps: RecallStepCatalogEntry[] = [];
      for (const step of catalog.stepsByKey.values()) {
        if (step.lessonId === row.lesson_id && step.twins.length > 0) {
          candidateSteps.push(step);
        }
      }
      if (candidateSteps.length === 0) {
        // Leave materialized_at NULL until twins exist for this Lesson.
        continue;
      }

      // Most graded questions first; ties break to the earlier Step.
      candidateSteps.sort((a, b) => {
        if (b.activeGradedItemCount !== a.activeGradedItemCount) {
          return b.activeGradedItemCount - a.activeGradedItemCount;
        }
        return a.beatIndex - b.beatIndex;
      });
      const bestStep = candidateSteps[0];
      const bestStepKey = makeRecallStepKey(row.lesson_id, bestStep.beatId);
      const chosenTwin = bestStep.twins[0];

      if (!existingStepKeys.has(bestStepKey)) {
        const targetKey = `${row.lesson_id}::lesson_review`;
        await client.query(
          `INSERT INTO recall_items (
             id, learner_id, target_key, lesson_id, beat_id,
             preferred_quiz_asset_id, source_kind, stage,
             due_local_date, queued_at, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, 'lesson_review', 'pending_first', $7, $8, $9, $9)
           ON CONFLICT (learner_id, target_key) DO NOTHING`,
          [
            buildRecallItemId(),
            params.learnerId,
            targetKey,
            row.lesson_id,
            bestStep.beatId,
            chosenTwin.parentQuizAssetId,
            row.eligible_local_date,
            row.created_at,
            now,
          ]
        );
        existingStepKeys.add(bestStepKey);
      }

      await client.query(
        `UPDATE recall_finished_lessons
            SET materialized_at = COALESCE(materialized_at, $3)
          WHERE learner_id = $1
            AND lesson_id = $2`,
        [params.learnerId, row.lesson_id, now]
      );
      materializedCount += 1;
    }
  };

  if ('release' in db && typeof (db as Partial<PoolClient>).release === 'function') {
    await runOnClient(db as PoolClient);
  } else if (isPoolInstance(db)) {
    await withPoolTransaction(db, runOnClient);
  } else {
    await withTransaction(runOnClient);
  }

  return materializedCount;
}

interface ExistingDailyRecallRow {
  readonly id: string;
  readonly tutorSessionId: string | null;
  readonly examId: ExamCode;
  readonly localDate: string;
  readonly contentReleaseId: string;
  readonly items: RecallSessionItemInternal[];
  readonly currentQuestionIndex: number;
  readonly completedAt: string | null;
}

type DailyRecallSelectionResult =
  | {
      readonly kind: 'existing';
      readonly row: ExistingDailyRecallRow;
      readonly openExams: readonly SharedLessonExamSlice[] | undefined;
    }
  | {
      readonly kind: 'selected';
      readonly contentReleaseId: string | null;
      readonly pineconeNamespace: string | null;
      readonly items: ReadonlyArray<{
        readonly row: RawRecallItemRow;
        readonly twin: RecallTwinCatalogEntry;
      }>;
      readonly openExams: readonly SharedLessonExamSlice[] | undefined;
    };

/**
 * Unified daily recall selection helper (#209) shared by `getCourseHomeRecallSummary`
 * and `getOrCreateDailyRecallSession` so Course card counts and `/questions` sets always match:
 * 1. Materializes due mistake-free finished Lessons using the `#207` release-resolution rule.
 * 2. Returns any existing frozen `recall_daily_sessions` row for `(learner_id, exam_id, local_date)`.
 * 3. Otherwise selects up to `RECALL_DAILY_CAP` (5) due `recall_items` whose Lesson exists in the
 *    requested exam's live release, ordered strictly missed-first, oldest `queued_at`, then `id` asc,
 *    excluding any due item (`recall_item_id` or matching `twinAssetId`) already open as unanswered
 *    in today's `recall_daily_sessions` row of any OTHER exam in `openExams(viewer)` (ignoring
 *    closed Hidden Courses).
 */
async function selectDailyRecallForExam(params: {
  db: DbQueryable;
  learnerId: string;
  examId: ExamCode;
  todayLocalDate: string;
  contentReleaseId?: string | null;
  pineconeNamespace?: string | null;
  openExams?: readonly SharedLessonExamSlice[];
  viewer?: ExamViewer;
  now: Date;
}): Promise<DailyRecallSelectionResult> {
  const { db, learnerId, examId, todayLocalDate, now } = params;
  const canParallelize = isPoolInstance(db);

  let releaseId = params.contentReleaseId ?? null;
  let pineconeNamespace = params.pineconeNamespace ?? null;
  if (!releaseId) {
    const active = await activeReleaseForExam(examId, db);
    releaseId = active?.releaseId ?? null;
    pineconeNamespace = active?.namespace ?? null;
  }

  const resolvedOpenExams =
    params.openExams !== undefined
      ? params.openExams
      : params.viewer !== undefined
        ? await loadOpenExams(params.viewer, db)
        : undefined;

  if (releaseId) {
    await materializeDueFinishedLessons({
      learnerId,
      todayLocalDate,
      contentReleaseId: releaseId,
      addressExam: {
        examCode: examId,
        releaseId,
        namespace: pineconeNamespace ?? '',
      },
      ...(resolvedOpenExams !== undefined ? { openExams: resolvedOpenExams } : {}),
      now,
      db,
    });
  }

  const existingRes = await db.query<{
    id: string;
    tutor_session_id: string | null;
    exam_id: string;
    local_date: string;
    content_release_id: string;
    items_json: unknown;
    current_question_index: number;
    completed_at: Date | string | null;
  }>(
    `SELECT id, tutor_session_id, exam_id, local_date, content_release_id,
            items_json, current_question_index, completed_at
       FROM recall_daily_sessions
      WHERE learner_id = $1
        AND exam_id = $2
        AND local_date = $3
      LIMIT 1`,
    [learnerId, examId, todayLocalDate]
  );

  if (existingRes.rows.length > 0) {
    const row = existingRes.rows[0];
    return {
      kind: 'existing',
      row: {
        id: row.id,
        tutorSessionId: row.tutor_session_id ?? null,
        examId: parseRowExamCode(row.exam_id, examId),
        localDate: row.local_date,
        contentReleaseId: row.content_release_id,
        items: parseJsonArray<RecallSessionItemInternal>(row.items_json),
        currentQuestionIndex: Number(row.current_question_index) || 0,
        completedAt: row.completed_at
          ? row.completed_at instanceof Date
            ? row.completed_at.toISOString()
            : String(row.completed_at)
          : null,
      },
      openExams: resolvedOpenExams,
    };
  }

  if (!releaseId) {
    return {
      kind: 'selected',
      contentReleaseId: null,
      pineconeNamespace: null,
      items: [],
      openExams: resolvedOpenExams,
    };
  }

  const otherOpenExamIds = resolvedOpenExams
    ? [
        ...new Set(
          resolvedOpenExams
            .map((exam) => exam.examCode)
            .filter((code) => code !== examId)
        ),
      ]
    : [];

  const dueQuery = () =>
    db.query<RawRecallItemRow>(
      `SELECT id, learner_id, target_key, lesson_id, beat_id,
              preferred_quiz_asset_id, source_kind, stage,
              due_local_date, queued_at, last_option_order_json
         FROM recall_items
        WHERE learner_id = $1
          AND stage IN ('pending_first', 'pending_confirm')
          AND due_local_date IS NOT NULL
          AND due_local_date <= $2
        ORDER BY CASE WHEN source_kind = 'missed' THEN 0 ELSE 1 END ASC,
                 queued_at ASC,
                 id ASC`,
      [learnerId, todayLocalDate]
    );

  // Bounded exception #1: cross-exam exclusion strictly scoped to other exams in `openExams(viewer)`.
  const otherOpenDailyQuery = () =>
    otherOpenExamIds.length > 0
      ? db.query<{ exam_id: string; items_json: unknown }>(
          `SELECT exam_id, items_json
             FROM recall_daily_sessions
            WHERE learner_id = $1
              AND local_date = $2
              AND exam_id = ANY($3::text[])
              AND exam_id <> $4`,
          [learnerId, todayLocalDate, otherOpenExamIds, examId]
        )
      : Promise.resolve({ rows: [] as Array<{ exam_id: string; items_json: unknown }> });

  const [dueRes, catalog, otherOpenDailyRes] = canParallelize
    ? await Promise.all([
        dueQuery(),
        loadRecallReleaseCatalog(db, releaseId),
        otherOpenDailyQuery(),
      ])
    : [
        await dueQuery(),
        await loadRecallReleaseCatalog(db, releaseId),
        await otherOpenDailyQuery(),
      ];

  const excludedRecallItemIds = new Set<string>();
  const excludedTwinAssetIds = new Set<string>();
  for (const otherRow of otherOpenDailyRes.rows) {
    const otherItems = parseJsonArray<RecallSessionItemInternal>(otherRow.items_json);
    for (const item of otherItems) {
      if (!item.answered) {
        if (item.recallItemId) excludedRecallItemIds.add(item.recallItemId);
        if (item.twinAssetId) excludedTwinAssetIds.add(item.twinAssetId);
      }
    }
  }

  const selected: Array<{
    row: RawRecallItemRow;
    twin: RecallTwinCatalogEntry;
  }> = [];
  const chosenTwinIds = new Set<string>();
  for (const row of dueRes.rows) {
    if (selected.length >= RECALL_DAILY_CAP) break;
    if (excludedRecallItemIds.has(row.id)) continue;
    const twin = resolveTwinForRecallItem(row, catalog);
    if (!twin) continue;
    if (excludedTwinAssetIds.has(twin.twinAssetId)) continue;
    if (chosenTwinIds.has(twin.twinAssetId)) continue;
    chosenTwinIds.add(twin.twinAssetId);
    selected.push({ row, twin });
  }

  return {
    kind: 'selected',
    contentReleaseId: releaseId,
    pineconeNamespace,
    items: selected,
    openExams: resolvedOpenExams,
  };
}

/**
 * Course Home summary (never creates `tutor_sessions` or `recall_daily_sessions`;
 * uses the unified `selectDailyRecallForExam` helper so Course card counts always match `/questions`).
 */
export async function getCourseHomeRecallSummary(params: {
  learnerId: string;
  examId: ExamCode;
  contentReleaseId?: string | null;
  calendarCtx?: ClientCalendarContext | null;
  addressExam?: SharedLessonExamSlice;
  openExams?: readonly SharedLessonExamSlice[];
  viewer?: ExamViewer;
  now?: Date;
  db?: DbQueryable;
}): Promise<RecallCourseHomeSummaryDTO> {
  const db = params.db ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const todayLocalDate = resolveLocalCalendarDate(now, params.calendarCtx);
  const targetExamCode = resolveTargetExamCode(params.examId, params.addressExam?.examCode);

  const canParallelize = isPoolInstance(db);
  const settingsQuery = () =>
    db.query<{
      skipped_local_date: string | null;
      skipped_by_exam: unknown;
    }>(
      `SELECT skipped_local_date,
              COALESCE(skipped_by_exam, '{}'::jsonb) AS skipped_by_exam
         FROM recall_learner_settings
        WHERE learner_id = $1`,
      [params.learnerId]
    );

  const selectionQuery = () =>
    selectDailyRecallForExam({
      db,
      learnerId: params.learnerId,
      examId: targetExamCode,
      todayLocalDate,
      contentReleaseId: params.contentReleaseId ?? params.addressExam?.releaseId ?? null,
      pineconeNamespace: params.addressExam?.namespace ?? null,
      openExams: params.openExams,
      viewer: params.viewer,
      now,
    });

  const [settingsRes, selection] = canParallelize
    ? await Promise.all([settingsQuery(), selectionQuery()])
    : [await settingsQuery(), await selectionQuery()];

  const settingsRow = settingsRes.rows[0];
  const skippedByExam = parseSkippedByExam(settingsRow?.skipped_by_exam);
  const skippedToday =
    targetExamCode === 'ccar-f'
      ? settingsRow?.skipped_local_date === todayLocalDate ||
        skippedByExam['ccar-f'] === todayLocalDate
      : skippedByExam[targetExamCode] === todayLocalDate;

  if (selection.kind === 'existing') {
    const remainingCount = selection.row.items.filter((item) => !item.answered).length;
    const completedToday = selection.row.completedAt !== null || remainingCount === 0;
    return {
      dueCount: selection.row.items.length,
      remainingCount,
      skippedToday,
      completedToday,
    };
  }

  return {
    dueCount: selection.items.length,
    remainingCount: selection.items.length,
    skippedToday,
    completedToday: false,
  };
}

function compileNeutralRecallSurface(params: {
  questionIndex: number;
  twinAsset: ConceptCheckAssetDocument;
  seed: string;
  avoidOrder: string[] | null;
}): {
  surfaceId: string;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  state: Record<string, unknown>;
  serverSecrets: Record<string, unknown>;
  optionOrder: string[];
} {
  const shortHash = crypto
    .createHash('sha256')
    .update(params.seed)
    .digest('hex')
    .slice(0, 8);
  const surfaceId = `inline_rq_${params.questionIndex + 1}_${shortHash}`;
  const checkId = `rq_${params.questionIndex + 1}`;
  const neutralTitle = `Question ${params.questionIndex + 1}`;

  const shuffledOptions = deterministicShuffleOptions(
    params.twinAsset.options.map((o) => ({ id: o.option_id, label: o.label })),
    params.seed,
    params.avoidOrder
  );
  const optionOrder = shuffledOptions.map((o) => o.id);

  const compiled = compileConceptCheckSurface({
    surfaceId,
    useInlinePrefix: true,
    checkId,
    checkKind: params.twinAsset.check_kind,
    maxAttempts: 1,
    prompt: params.twinAsset.prompt_markdown,
    codeSnippet: params.twinAsset.code_snippet,
    codeLanguage: params.twinAsset.code_language,
    examDomain: '',
    taskStatement: '',
    options: shuffledOptions,
    correctOptionIds: params.twinAsset.server_only.correct_option_ids,
    rationale: params.twinAsset.server_only.explanation_summary,
    perOptionRationales: params.twinAsset.server_only.per_option_rationales,
    citationIndices: [],
  });

  // `compileConceptCheckSurface` shuffles options with cryptoShuffle internally;
  // replace with our deterministic non-repeating order so revisits never repeat the same order.
  const cs = compiled.createSurfaceMessage.createSurface as Record<string, unknown>;
  const dataModel = cs.dataModel as Record<string, unknown>;
  const conceptCheck = dataModel.conceptCheck as Record<string, unknown>;
  conceptCheck.options = shuffledOptions;
  validateA2uiMessages([compiled.createSurfaceMessage]);

  return {
    surfaceId: compiled.surfaceId,
    title: neutralTitle,
    createSurfaceMessage: compiled.createSurfaceMessage,
    state: {
      ...compiled.state,
      options: shuffledOptions,
    },
    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
    optionOrder,
  };
}

/**
 * Loads or creates today's frozen daily recall session for the requested exam (max 5 items,
 * missed before lesson_review, oldest queued first, neutral surface titles, zero-leak pre-answer
 * metadata, rebuilt `stepHref` links).
 * Serialized under the Learner row lock; rolls back cleanly and throws
 * `RecallDailySessionConflictError` when pre-#219 legacy constraints block a second exam today.
 * Returns `null` when nothing is due today.
 */
export async function getOrCreateDailyRecallSession(params: {
  learnerId: string;
  examId: ExamCode;
  calendarCtx?: ClientCalendarContext | null;
  now?: Date;
  examContext?: Pick<ExamContext, 'examCode' | 'releaseId' | 'namespace'>;
  openExams?: readonly SharedLessonExamSlice[];
  viewer?: ExamViewer;
}): Promise<RecallSessionStateDTO | null> {
  const now = params.now ?? getServerClock().now();
  const todayLocalDate = resolveLocalCalendarDate(now, params.calendarCtx);
  const targetExamCode = resolveTargetExamCode(params.examId, params.examContext?.examCode);

  let createdOrExisting:
    | {
        dailySessionId: string;
        tutorSessionId: string;
        examId: ExamCode;
        localDate: string;
        contentReleaseId: string;
        currentQuestionIndex: number;
        completedAt: string | null;
        items: RecallSessionItemInternal[];
        openExamCount: number;
      }
    | null;

  try {
    createdOrExisting = await withTransaction(async (client) => {
      await lockLearnerRow(client, params.learnerId);

      const selection = await selectDailyRecallForExam({
        db: client,
        learnerId: params.learnerId,
        examId: targetExamCode,
        todayLocalDate,
        contentReleaseId: params.examContext?.releaseId ?? null,
        pineconeNamespace: params.examContext?.namespace ?? null,
        openExams: params.openExams,
        viewer: params.viewer,
        now,
      });

      const openExamCount = selection.openExams?.length ?? 1;

      if (selection.kind === 'existing') {
        const row = selection.row;
        if (params.viewer !== undefined) {
          const openExisting = await requireExam(
            params.viewer,
            { exam: row.examId },
            client
          );
          if (!openExisting) {
            return null;
          }
        }
        return {
          dailySessionId: row.id,
          tutorSessionId: row.tutorSessionId ?? '',
          examId: row.examId,
          localDate: row.localDate,
          contentReleaseId: row.contentReleaseId,
          currentQuestionIndex: row.currentQuestionIndex,
          completedAt: row.completedAt,
          items: row.items,
          openExamCount,
        };
      }

      if (!selection.contentReleaseId || selection.items.length === 0) {
        return null;
      }

      let resolvedNamespace = selection.pineconeNamespace;
      if (!resolvedNamespace) {
        const active = await activeReleaseForExam(targetExamCode, client);
        if (!active) return null;
        resolvedNamespace = active.namespace;
      }

      const selected = selection.items;
      const assetsRes = await client.query<{
        asset_id: string;
        asset_json: unknown;
        content_sha256: string;
      }>(
        `SELECT asset_id, asset_json, content_sha256
           FROM lesson_assets
          WHERE content_release_id = $1
            AND asset_id = ANY($2::text[])`,
        [selection.contentReleaseId, selected.map((s) => s.twin.twinAssetId)]
      );
      const assetRowById = new Map(assetsRes.rows.map((r) => [r.asset_id, r]));

      const tutorSessionId = buildRecallTutorSessionId();
      const dailySessionId = buildRecallDailySessionId();

      await client.query(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id, attempt_id, recall_date,
           pinned_content_release_id, pinned_corpus_namespace,
           current_beat_index, lesson_view, quiz_question_index,
           created_at, updated_at
         )
         VALUES ($1, $2, 'recall', NULL, NULL, $3, $4, $5, 0, 'quiz', 0, $6, $6)`,
        [
          tutorSessionId,
          params.learnerId,
          todayLocalDate,
          selection.contentReleaseId,
          resolvedNamespace,
          now,
        ]
      );

      const items: RecallSessionItemInternal[] = [];
      for (let i = 0; i < selected.length; i += 1) {
        const { row, twin } = selected[i];
        const assetRow = assetRowById.get(twin.twinAssetId);
        if (!assetRow) {
          throw new Error(`Recall twin asset "${twin.twinAssetId}" missing from lesson_assets`);
        }
        const parsed = WidgetAssetSchema.safeParse(assetRow.asset_json);
        if (!parsed.success || parsed.data.widget_kind !== 'concept_check') {
          throw new Error(`Recall twin asset "${twin.twinAssetId}" is not a valid concept_check`);
        }

        const rawAvoid = parseJsonArray<string>(row.last_option_order_json);
        const compiled = compileNeutralRecallSurface({
          questionIndex: i,
          twinAsset: parsed.data,
          seed: `${params.learnerId}:${row.id}:${todayLocalDate}`,
          avoidOrder: rawAvoid.length > 0 ? rawAvoid : null,
        });

        await insertFreshSurfaceInTx(client, {
          sessionId: tutorSessionId,
          surfaceId: compiled.surfaceId,
          placement: 'inline',
          widgetKind: 'concept_check',
          title: compiled.title,
          createSurfaceMessage: compiled.createSurfaceMessage,
          state: compiled.state,
          serverSecrets: compiled.serverSecrets,
          displayOrder: i,
          isActiveStageTab: false,
          assetId: null,
          authoredContentSha256: assetRow.content_sha256,
          now,
        });

        items.push({
          questionIndex: i,
          recallItemId: row.id,
          targetKey: row.target_key,
          surfaceId: compiled.surfaceId,
          twinAssetId: twin.twinAssetId,
          lessonId: twin.lessonId,
          beatId: twin.beatId,
          beatIndex: twin.beatIndex,
          lessonTitle: twin.lessonTitle,
          stepTitle: twin.stepTitle,
          stepHref: buildRecallStepHref(twin.lessonId, twin.beatId, {
            examId: targetExamCode,
            openExamCount,
          }),
          optionOrder: compiled.optionOrder,
          answered: false,
          isCorrect: null,
          answeredAt: null,
        });
      }

      await client.query(
        `INSERT INTO recall_daily_sessions (
           id, learner_id, exam_id, local_date, tutor_session_id,
           content_release_id, items_json, current_question_index,
           completed_at, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 0, NULL, $8, $8)`,
        [
          dailySessionId,
          params.learnerId,
          targetExamCode,
          todayLocalDate,
          tutorSessionId,
          selection.contentReleaseId,
          JSON.stringify(items),
          now,
        ]
      );

      return {
        dailySessionId,
        tutorSessionId,
        examId: targetExamCode,
        localDate: todayLocalDate,
        contentReleaseId: selection.contentReleaseId,
        currentQuestionIndex: 0,
        completedAt: null,
        items,
        openExamCount,
      };
    });
  } catch (err) {
    const conflictConstraint = extractLegacyRecallConflictConstraint(err);
    if (conflictConstraint) {
      throw new RecallDailySessionConflictError({ constraint: conflictConstraint });
    }
    throw err;
  }

  if (!createdOrExisting || !createdOrExisting.tutorSessionId) {
    return null;
  }

  const surfaces = await listProductionSurfaces(createdOrExisting.tutorSessionId);
  const completed = createdOrExisting.completedAt !== null;
  const linkOptions: RecallStepHrefOptions = {
    examId: createdOrExisting.examId,
    openExamCount: createdOrExisting.openExamCount,
  };

  return {
    dailySessionId: createdOrExisting.dailySessionId,
    sessionId: createdOrExisting.tutorSessionId,
    examId: createdOrExisting.examId,
    localDate: createdOrExisting.localDate,
    contentReleaseId: createdOrExisting.contentReleaseId,
    currentQuestionIndex: createdOrExisting.currentQuestionIndex,
    completed,
    completedAt: createdOrExisting.completedAt,
    questions: createdOrExisting.items.map((item) => toPublicQuestionMeta(item, linkOptions)),
    surfaces,
  };
}

/**
 * Records a graded recall answer atomically under `FOR UPDATE` on `recall_daily_sessions`
 * (safe across concurrent tabs). Advances the `recall_items` schedule unless already answered on
 * the same local date, and returns rebuilt reveal metadata.
 */
export async function recordRecallSurfaceAnswer(params: {
  sessionId: string;
  learnerId: string;
  examId: ExamCode;
  surfaceId: string;
  isCorrect: boolean;
  openExams?: readonly SharedLessonExamSlice[];
  viewer?: ExamViewer;
  now?: Date;
}): Promise<RecallAnswerRevealDTO | null> {
  const now = params.now ?? getServerClock().now();
  const targetExamCode = normalizeExamCode(params.examId);

  return withTransaction(async (client) => {
    const dailyRes = await client.query<{
      id: string;
      exam_id: string;
      local_date: string;
      items_json: unknown;
    }>(
      `SELECT id, exam_id, local_date, items_json
         FROM recall_daily_sessions
        WHERE tutor_session_id = $1
          AND learner_id = $2
          AND exam_id = $3
        FOR UPDATE`,
      [params.sessionId, params.learnerId, targetExamCode]
    );
    const dailyRow = dailyRes.rows[0];
    if (!dailyRow) return null;

    const rowExamId = parseRowExamCode(dailyRow.exam_id, targetExamCode);
    const resolvedOpenExams =
      params.openExams !== undefined
        ? params.openExams
        : params.viewer !== undefined
          ? await loadOpenExams(params.viewer, client)
          : undefined;
    const linkOptions: RecallStepHrefOptions = {
      examId: rowExamId,
      openExamCount: resolvedOpenExams?.length ?? 1,
    };

    const items = parseJsonArray<RecallSessionItemInternal>(dailyRow.items_json);
    const idx = items.findIndex((item) => item.surfaceId === params.surfaceId);
    if (idx === -1) return null;

    const target = items[idx];
    if (target.answered) {
      return toAnswerRevealDto(target, linkOptions);
    }

    const updatedTarget: RecallSessionItemInternal = {
      ...target,
      answered: true,
      isCorrect: params.isCorrect,
      answeredAt: now.toISOString(),
    };
    items[idx] = updatedTarget;

    const recallItemRes = await client.query<{
      id: string;
      source_kind: RecallSourceKind;
      stage: RecallStage;
      last_answered_local_date: string | null;
    }>(
      `SELECT id, source_kind, stage, last_answered_local_date
         FROM recall_items
        WHERE id = $1
          AND learner_id = $2
        FOR UPDATE`,
      [target.recallItemId, params.learnerId]
    );

    const recallItem = recallItemRes.rows[0];
    // Same-day stage-advance guard (#209): never advance `recall_items.stage` twice on the same
    // local date; update only `items_json` for feedback when already answered today.
    if (recallItem && recallItem.last_answered_local_date !== dailyRow.local_date) {
      let nextSourceKind: RecallSourceKind = recallItem.source_kind;
      let nextStage: RecallStage = recallItem.stage;
      let nextDueLocalDate: string | null = null;

      if (!params.isCorrect) {
        nextSourceKind = 'missed';
        nextStage = 'pending_first';
        nextDueLocalDate = addLocalCalendarDays(dailyRow.local_date, RECALL_MISS_RETRY_DAYS);
      } else if (
        recallItem.stage === 'pending_first' &&
        recallItem.source_kind === 'missed'
      ) {
        nextStage = 'pending_confirm';
        nextDueLocalDate = addLocalCalendarDays(dailyRow.local_date, RECALL_CONFIRM_DAYS);
      } else {
        nextStage = 'done';
        nextDueLocalDate = null;
      }

      await client.query(
        `UPDATE recall_items
            SET source_kind = $3,
                stage = $4,
                due_local_date = $5,
                last_option_order_json = $6::jsonb,
                last_answered_local_date = $7,
                last_answered_correct = $8,
                updated_at = $9
          WHERE id = $1
            AND learner_id = $2`,
        [
          recallItem.id,
          params.learnerId,
          nextSourceKind,
          nextStage,
          nextDueLocalDate,
          JSON.stringify(target.optionOrder),
          dailyRow.local_date,
          params.isCorrect,
          now,
        ]
      );
    }

    await client.query(
      `UPDATE recall_daily_sessions
          SET items_json = $3::jsonb,
              updated_at = $4
        WHERE id = $1
          AND exam_id = $2`,
      [dailyRow.id, rowExamId, JSON.stringify(items), now]
    );

    return toAnswerRevealDto(updatedTarget, linkOptions);
  });
}

/**
 * Bounded exception #2: owned single-session lookup by `(tutor_session_id, learner_id)`
 * returning `exam_id` so `POST /api/recall/session` can verify `requireExam` and explicit
 * `body.exam` match before calling `updateRecallSessionNavigation` with required `examId`.
 */
export async function getOwnedRecallDailySessionExamId(params: {
  sessionId: string;
  learnerId: string;
  db?: DbQueryable;
}): Promise<ExamCode | null> {
  const db = params.db ?? (await getDbPool());
  const res = await db.query<{ exam_id: string }>(
    `SELECT exam_id
       FROM recall_daily_sessions
      WHERE tutor_session_id = $1
        AND learner_id = $2
      LIMIT 1`,
    [params.sessionId, params.learnerId]
  );
  const rawExamId = res.rows[0]?.exam_id;
  if (!rawExamId) return null;
  try {
    return normalizeExamCode(rawExamId);
  } catch {
    return null;
  }
}

export async function updateRecallSessionNavigation(params: {
  learnerId: string;
  sessionId: string;
  examId: ExamCode;
  action: 'go_to_question' | 'complete';
  questionIndex?: number;
  now?: Date;
}): Promise<
  | { ok: true; currentQuestionIndex: number; completed: boolean; completedAt: string | null }
  | { ok: false; status: number; error: string }
> {
  const now = params.now ?? getServerClock().now();
  const targetExamCode = normalizeExamCode(params.examId);

  return withTransaction(async (client) => {
    const dailyRes = await client.query<{
      id: string;
      items_json: unknown;
      current_question_index: number;
      completed_at: Date | string | null;
    }>(
      `SELECT id, items_json, current_question_index, completed_at
         FROM recall_daily_sessions
        WHERE tutor_session_id = $1
          AND learner_id = $2
          AND exam_id = $3
        FOR UPDATE`,
      [params.sessionId, params.learnerId, targetExamCode]
    );
    const dailyRow = dailyRes.rows[0];
    if (!dailyRow) {
      return { ok: false, status: 404, error: 'Recall session not found.' };
    }

    const items = parseJsonArray<RecallSessionItemInternal>(dailyRow.items_json);
    if (params.action === 'go_to_question') {
      const idx = params.questionIndex ?? 0;
      if (!Number.isInteger(idx) || idx < 0 || idx >= items.length) {
        return { ok: false, status: 400, error: 'Invalid question index.' };
      }
      await client.query(
        `UPDATE recall_daily_sessions
            SET current_question_index = $3,
                updated_at = $4
          WHERE id = $1
            AND exam_id = $2`,
        [dailyRow.id, targetExamCode, idx, now]
      );
      await client.query(
        `UPDATE tutor_sessions
            SET quiz_question_index = $2,
                updated_at = $3
          WHERE id = $1`,
        [params.sessionId, idx, now]
      );
      const completedAt = dailyRow.completed_at
        ? dailyRow.completed_at instanceof Date
          ? dailyRow.completed_at.toISOString()
          : String(dailyRow.completed_at)
        : null;
      return {
        ok: true,
        currentQuestionIndex: idx,
        completed: completedAt !== null,
        completedAt,
      };
    }

    if (!items.every((item) => item.answered)) {
      return {
        ok: false,
        status: 400,
        error: 'Answer all questions before finishing today.',
      };
    }

    const completedAtDate = dailyRow.completed_at
      ? dailyRow.completed_at instanceof Date
        ? dailyRow.completed_at
        : new Date(dailyRow.completed_at)
      : now;

    await client.query(
      `UPDATE recall_daily_sessions
          SET completed_at = COALESCE(completed_at, $3),
              updated_at = $4
        WHERE id = $1
          AND exam_id = $2`,
      [dailyRow.id, targetExamCode, completedAtDate, now]
    );

    return {
      ok: true,
      currentQuestionIndex: Number(dailyRow.current_question_index) || 0,
      completed: true,
      completedAt: completedAtDate.toISOString(),
    };
  });
}

export async function skipRecallForToday(params: {
  learnerId: string;
  examId: ExamCode;
  calendarCtx?: ClientCalendarContext | null;
  now?: Date;
}): Promise<{ skippedLocalDate: string }> {
  const now = params.now ?? getServerClock().now();
  const todayLocalDate = resolveLocalCalendarDate(now, params.calendarCtx);
  const targetExamCode = normalizeExamCode(params.examId);

  if (targetExamCode === 'ccar-f') {
    await dbQuery(
      `INSERT INTO recall_learner_settings (learner_id, skipped_local_date, updated_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (learner_id) DO UPDATE
         SET skipped_local_date = EXCLUDED.skipped_local_date,
             updated_at = EXCLUDED.updated_at`,
      [params.learnerId, todayLocalDate, now]
    );
  } else {
    await dbQuery(
      `INSERT INTO recall_learner_settings (learner_id, skipped_by_exam, updated_at)
       VALUES ($1, jsonb_build_object($2::text, $3::text), $4)
       ON CONFLICT (learner_id) DO UPDATE
         SET skipped_by_exam = COALESCE(recall_learner_settings.skipped_by_exam, '{}'::jsonb)
                               || jsonb_build_object($2::text, $3::text),
             updated_at = EXCLUDED.updated_at`,
      [params.learnerId, targetExamCode, todayLocalDate, now]
    );
  }

  return { skippedLocalDate: todayLocalDate };
}

export interface RecallTutorContext {
  dailySessionId: string;
  contentReleaseId: string;
  questionIndex: number;
  surfaceId: string;
  answered: boolean;
  isCorrect: boolean | null;
  lessonId: string;
  beatId: string;
  beatIndex: number;
  lessonTitle: string;
  stepTitle: string;
  /** Resolved Task Statement / exam skill ID for this question (never shown pre-answer). */
  taskStatementId?: string | null;
  /** Official guide skill name (`task_statements.title`) for post-answer non-`ccar-f` prompts. */
  skillTitle?: string | null;
  twinAssetId: string;
  twinPromptMarkdown: string;
  twinTutorNotes: string;
  sourceRefs: Array<{ refType: string; refValue: string; scopeConstraint: string }>;
  checkedFacts: unknown[];
  /** Applied Step Tutor notes populated only on copied Shared Lessons (`home_exam_id IS NOT NULL`). */
  stepNotes?: {
    targetConcept: string;
    checkGoal: string;
    examTraps: string[];
  };
}

function resolveHomeGuideMeta(homeExamId: string): {
  homeGuideDocSlug: string;
  homeGuideUrl: string | null;
} {
  try {
    const code = normalizeExamCode(homeExamId);
    if (code === 'ccar-f') {
      const c = getDefaultCcarFContract();
      return { homeGuideDocSlug: c.guide.docSlug, homeGuideUrl: c.guide.url };
    }
    if (code === 'demo-f') {
      const c = getExamContract('demo-f', '1.0');
      return { homeGuideDocSlug: c.guide.docSlug, homeGuideUrl: c.guide.url };
    }
  } catch {
    // Fall back to default Architect guide metadata.
  }
  const fallback = getDefaultCcarFContract();
  return { homeGuideDocSlug: fallback.guide.docSlug, homeGuideUrl: fallback.guide.url };
}

export async function getRecallQuestionContextForTutor(params: {
  sessionId: string;
  learnerId: string;
  examId: ExamCode;
  surfaceId?: string | null;
  questionIndex?: number | null;
  db?: DbQueryable;
}): Promise<RecallTutorContext | null> {
  const db = params.db ?? (await getDbPool());
  const targetExamCode = normalizeExamCode(params.examId);
  const dailyRes = await db.query<{
    id: string;
    content_release_id: string;
    items_json: unknown;
    current_question_index: number;
  }>(
    `SELECT id, content_release_id, items_json, current_question_index
       FROM recall_daily_sessions
      WHERE tutor_session_id = $1
        AND learner_id = $2
        AND exam_id = $3
      LIMIT 1`,
    [params.sessionId, params.learnerId, targetExamCode]
  );
  const dailyRow = dailyRes.rows[0];
  if (!dailyRow) return null;

  const items = parseJsonArray<RecallSessionItemInternal>(dailyRow.items_json);
  if (items.length === 0) return null;

  const requestedIdx =
    typeof params.questionIndex === 'number' &&
    Number.isInteger(params.questionIndex) &&
    params.questionIndex >= 0 &&
    params.questionIndex < items.length
      ? params.questionIndex
      : null;

  const item =
    (params.surfaceId
      ? items.find((i) => i.surfaceId === params.surfaceId)
      : undefined) ??
    (requestedIdx !== null ? items[requestedIdx] : undefined) ??
    items[Math.max(0, Math.min(Number(dailyRow.current_question_index) || 0, items.length - 1))];
  if (!item) return null;

  const [assetRes, lessonRes] = await Promise.all([
    db.query<{ asset_json: unknown }>(
      `SELECT asset_json
         FROM lesson_assets
        WHERE content_release_id = $1
          AND asset_id = $2
        LIMIT 1`,
      [dailyRow.content_release_id, item.twinAssetId]
    ),
    db.query<{
      blueprint_json: Record<string, unknown> | null;
      home_exam_id: string | null;
      course_fit_json: unknown;
      source_refs_json: unknown;
      task_statement_titles_json: Record<string, unknown> | null;
    }>(
      `SELECT l.blueprint_json,
              to_jsonb(l) ->> 'home_exam_id' AS home_exam_id,
              to_jsonb(l) -> 'course_fit_json' AS course_fit_json,
              COALESCE(
                (SELECT json_agg(
                   json_build_object(
                     'refType', sr.ref_type,
                     'refValue', sr.ref_value,
                     'scopeConstraint', sr.scope_constraint
                   )
                   ORDER BY sr.display_order ASC, sr.ref_value ASC
                 )
                 FROM source_refs sr
                 WHERE sr.content_release_id = l.content_release_id
                   AND sr.owner_type = 'lesson'
                   AND sr.owner_id = l.lesson_id),
                '[]'::json
              ) AS source_refs_json,
              COALESCE(
                (SELECT json_object_agg(ts.task_statement_id, ts.title)
                   FROM task_statements ts
                  WHERE ts.content_release_id = l.content_release_id),
                '{}'::json
              ) AS task_statement_titles_json
         FROM lessons l
        WHERE l.content_release_id = $1
          AND l.lesson_id = $2
        LIMIT 1`,
      [dailyRow.content_release_id, item.lessonId]
    ),
  ]);

  const rawAsset = assetRes.rows[0]?.asset_json as Record<string, unknown> | undefined;
  const lessonRow = lessonRes.rows[0];
  const bp = lessonRow?.blueprint_json && typeof lessonRow.blueprint_json === 'object'
    ? lessonRow.blueprint_json
    : {};
  const rawBeats = Array.isArray(bp.teaching_beats) ? bp.teaching_beats : [];
  const beatObj =
    (rawBeats.find(
      (b) => b && typeof b === 'object' && (b as Record<string, unknown>).beat_id === item.beatId
    ) as Record<string, unknown> | undefined) ??
    (rawBeats[item.beatIndex] as Record<string, unknown> | undefined);
  const rawCheckedFacts = Array.isArray(bp.checked_facts) ? bp.checked_facts : [];

  const isSharedCopy = Boolean(lessonRow?.home_exam_id);
  const parsedCourseFit =
    isSharedCopy && lessonRow?.course_fit_json
      ? CourseFitJsonSchema.safeParse(lessonRow.course_fit_json)
      : null;
  const courseFit = parsedCourseFit?.success ? parsedCourseFit.data : null;
  const homeGuideMeta =
    isSharedCopy && lessonRow?.home_exam_id
      ? resolveHomeGuideMeta(lessonRow.home_exam_id)
      : null;

  let stepCheckedFacts: unknown[];
  let stepNotes: RecallTutorContext['stepNotes'] | undefined;

  if (isSharedCopy && homeGuideMeta) {
    // Copy-aware checked_facts parsing: strip Home-guide sources/official_url (keeping passage-less
    // facts valid) and apply `course_fit_json.sentences` fact replacements/leave_out with fallback warning.
    const parsedFacts: CopyCheckedFactDocument[] = [];
    for (const raw of rawCheckedFacts) {
      const check = CopyCheckedFactSchema.safeParse(raw);
      if (check.success) {
        parsedFacts.push(check.data);
      } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const obj = raw as Record<string, unknown>;
        if (typeof obj.id === 'string' && typeof obj.fact === 'string') {
          parsedFacts.push({
            id: obj.id,
            wrong_belief:
              typeof obj.wrong_belief === 'string'
                ? obj.wrong_belief
                : typeof obj.wrongBelief === 'string'
                  ? obj.wrongBelief
                  : '',
            fact: obj.fact,
            sources: Array.isArray(obj.sources) ? obj.sources.map(String) : [],
            ...(typeof obj.official_url === 'string'
              ? { official_url: obj.official_url }
              : {}),
            steps: Array.isArray(obj.steps)
              ? obj.steps.map(String)
              : Array.isArray(obj.beat_ids)
                ? obj.beat_ids.map(String)
                : [item.beatId],
          });
        }
      }
    }

    const strippedFacts = stripHomeGuideFromCheckedFacts(parsedFacts, homeGuideMeta);
    const runtimeFactInput = strippedFacts.map((f) => ({
      id: f.id,
      wrongBelief: f.wrong_belief,
      fact: f.fact,
      sources: f.sources,
      officialUrl: f.official_url,
      steps: f.steps,
    }));

    const appliedFacts = courseFit
      ? applySentencesToRuntimeFacts(
          item.lessonId,
          runtimeFactInput,
          courseFit.sentences,
          {
            onWarning: (message) => {
              console.warn('[recall/service] shared-lesson fact fallback:', message);
            },
          }
        ).facts
      : runtimeFactInput;

    stepCheckedFacts = appliedFacts
      .filter((f) => f.steps.length === 0 || f.steps.includes(item.beatId))
      .map((f) => ({
        id: f.id,
        wrong_belief: f.wrongBelief,
        fact: f.fact,
        sources: f.sources,
        ...(f.officialUrl !== undefined ? { official_url: f.officialUrl } : {}),
        steps: f.steps,
      }));

    if (beatObj) {
      const rawLearner =
        beatObj.learner && typeof beatObj.learner === 'object' && !Array.isArray(beatObj.learner)
          ? (beatObj.learner as Record<string, unknown>)
          : null;
      const runtimeBeat = {
        beatId:
          typeof beatObj.beat_id === 'string' && beatObj.beat_id.trim()
            ? beatObj.beat_id.trim()
            : item.beatId,
        targetConcept:
          typeof beatObj.target_concept === 'string' ? beatObj.target_concept : '',
        checkGoal: typeof beatObj.check_goal === 'string' ? beatObj.check_goal : '',
        examTraps: Array.isArray(beatObj.exam_traps) ? beatObj.exam_traps.map(String) : [],
        ...(rawLearner
          ? {
              learner: {
                title: typeof rawLearner.title === 'string' ? rawLearner.title : item.stepTitle,
                explain: typeof rawLearner.explain === 'string' ? rawLearner.explain : '',
                tryIt: typeof rawLearner.try_it === 'string' ? rawLearner.try_it : '',
                opener: typeof rawLearner.opener === 'string' ? rawLearner.opener : '',
                starters: Array.isArray(rawLearner.starters)
                  ? rawLearner.starters.map(String)
                  : [],
              },
            }
          : {}),
      };
      const beatSentencesForStep = (courseFit?.sentences ?? []).filter(
        (s) => 'step' in s && s.step === runtimeBeat.beatId
      );
      const appliedBeats =
        beatSentencesForStep.length > 0
          ? applySentencesToRuntimeBeats(
              item.lessonId,
              [runtimeBeat],
              beatSentencesForStep,
              {
                onWarning: (message) => {
                  console.warn('[recall/service] shared-lesson step fallback:', message);
                },
              }
            ).beats
          : [runtimeBeat];
      const nextBeat = appliedBeats[0];
      if (nextBeat) {
        stepNotes = {
          targetConcept: nextBeat.targetConcept,
          checkGoal: nextBeat.checkGoal,
          examTraps: nextBeat.examTraps,
        };
      }
    }
  } else {
    stepCheckedFacts = rawCheckedFacts.filter((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const obj = entry as Record<string, unknown>;
      const rawSteps = Array.isArray(obj.steps)
        ? obj.steps
        : Array.isArray(obj.beat_ids)
          ? obj.beat_ids
          : null;
      if (!rawSteps || rawSteps.length === 0) return true;
      return rawSteps.includes(item.beatId);
    });
  }

  const stepSourceRefsRaw = Array.isArray(beatObj?.source_refs)
    ? (beatObj.source_refs as Array<Record<string, unknown>>)
    : [];
  const assetSourceRefsRaw = Array.isArray(rawAsset?.source_refs)
    ? (rawAsset.source_refs as Array<Record<string, unknown>>)
    : [];
  const lessonSourceRefsRaw = parseJsonArray<Record<string, unknown>>(lessonRow?.source_refs_json);

  const sourceRefs: Array<{ refType: string; refValue: string; scopeConstraint: string }> = [];
  const seenRefs = new Set<string>();
  const pushRef = (refType: unknown, refValue: unknown, scopeConstraint: unknown) => {
    if (typeof refType !== 'string' || typeof refValue !== 'string' || !refValue.trim()) return;
    const trimmedVal = refValue.trim();
    if (homeGuideMeta && isGuideSectionKey(trimmedVal, homeGuideMeta.homeGuideDocSlug)) {
      return;
    }
    const key = `${refType}:${trimmedVal}`;
    if (seenRefs.has(key)) return;
    seenRefs.add(key);
    sourceRefs.push({
      refType,
      refValue: trimmedVal,
      scopeConstraint: typeof scopeConstraint === 'string' ? scopeConstraint : 'standard',
    });
  };
  for (const r of stepSourceRefsRaw) pushRef(r.ref_type ?? r.refType, r.ref_value ?? r.refValue, r.scope_constraint ?? r.scopeConstraint);
  for (const r of assetSourceRefsRaw) pushRef(r.ref_type ?? r.refType, r.ref_value ?? r.refValue, r.scope_constraint ?? r.scopeConstraint);
  if (sourceRefs.length === 0) {
    for (const r of lessonSourceRefsRaw) pushRef(r.refType ?? r.ref_type, r.refValue ?? r.ref_value, r.scopeConstraint ?? r.scope_constraint);
  }

  const rawAssetTaskStatementIds = Array.isArray(rawAsset?.task_statement_ids)
    ? rawAsset.task_statement_ids
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter(Boolean)
    : [];
  const rawAssetTaskStatementId =
    typeof rawAsset?.task_statement_id === 'string' && rawAsset.task_statement_id.trim().length > 0
      ? rawAsset.task_statement_id.trim()
      : typeof rawAsset?.primary_task_statement_id === 'string' &&
          rawAsset.primary_task_statement_id.trim().length > 0
        ? rawAsset.primary_task_statement_id.trim()
        : rawAssetTaskStatementIds[0] ?? null;
  const beatTaskStatementIds = Array.isArray(beatObj?.task_statement_ids)
    ? beatObj.task_statement_ids
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter(Boolean)
    : [];
  const blueprintTaskStatementIds = Array.isArray(bp.task_statement_ids)
    ? bp.task_statement_ids
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter(Boolean)
    : [];

  let resolvedTaskStatementId: string | null = null;
  if (isSharedCopy && courseFit && courseFit.skills.length > 0) {
    const assetCandidate = [
      ...(rawAssetTaskStatementId ? [rawAssetTaskStatementId] : []),
      ...rawAssetTaskStatementIds,
    ].find((id) => courseFit.skills.includes(id));
    resolvedTaskStatementId = assetCandidate ?? courseFit.skills[0] ?? null;
  } else {
    resolvedTaskStatementId =
      rawAssetTaskStatementId ??
      beatTaskStatementIds[0] ??
      blueprintTaskStatementIds[0] ??
      null;
  }

  let skillTitle: string | null = null;
  if (resolvedTaskStatementId) {
    const dbTitles =
      lessonRow?.task_statement_titles_json &&
      typeof lessonRow.task_statement_titles_json === 'object' &&
      !Array.isArray(lessonRow.task_statement_titles_json)
        ? lessonRow.task_statement_titles_json
        : null;
    const rawDbTitle = dbTitles?.[resolvedTaskStatementId];
    if (typeof rawDbTitle === 'string' && rawDbTitle.trim().length > 0) {
      skillTitle = rawDbTitle.trim();
    } else {
      const contractTitle = listRegisteredExamContracts()
        .find((c) => c.examCode === targetExamCode)
        ?.taskStatements.find((ts) => ts.taskStatementId === resolvedTaskStatementId)
        ?.title?.trim();
      if (contractTitle) {
        skillTitle = contractTitle;
      }
    }
  }

  return {
    dailySessionId: dailyRow.id,
    contentReleaseId: dailyRow.content_release_id,
    questionIndex: item.questionIndex,
    surfaceId: item.surfaceId,
    answered: item.answered,
    isCorrect: item.isCorrect,
    lessonId: item.lessonId,
    beatId: item.beatId,
    beatIndex: item.beatIndex,
    lessonTitle: item.lessonTitle,
    stepTitle: item.stepTitle,
    ...(resolvedTaskStatementId ? { taskStatementId: resolvedTaskStatementId } : {}),
    ...(skillTitle ? { skillTitle } : {}),
    twinAssetId: item.twinAssetId,
    twinPromptMarkdown:
      typeof rawAsset?.prompt_markdown === 'string' ? rawAsset.prompt_markdown : '',
    twinTutorNotes:
      typeof rawAsset?.tutor_notes === 'string' ? rawAsset.tutor_notes : '',
    sourceRefs,
    checkedFacts: stepCheckedFacts,
    ...(stepNotes ? { stepNotes } : {}),
  };
}

export { isSameOptionOrder };
