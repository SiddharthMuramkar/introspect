import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { makeInlineSurfaceId } from '@/lib/a2ui/ccaf-catalog-shared';
import {
  ReleaseChangedError,
  deleteProductionSurfaceInTx,
  insertFreshSurfaceInTx,
  listProductionSurfaces,
  upsertProductionSurface,
} from '@/lib/a2ui/surface-store';
import type { PublicLessonDTO } from '@/lib/content/projections';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type {
  CitationRecord,
  ConceptCheckGradingResult,
  LessonQuizQuestionMetaDTO,
  PersistedSurfaceDTO,
  StepWidgetLoadErrorDTO,
  TeachingBeatDTO,
} from '@/lib/contracts';
import { getDbPool, withTransaction } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import { getServerClock } from '@/lib/testing/adapters';
import {
  STEP_WIDGET_LOAD_ERROR_MESSAGE,
  compileAuthoredWidgetAsset,
  resolveAssetCitationIndices,
  resolveTaskStatementDomainLookupForLesson,
  type RawLessonAssetRow,
  type TaskStatementDomainLookup,
} from './step-widgets';

export function extractLessonQuizAssetIds(blueprint: Record<string, unknown>): string[] {
  if (!Array.isArray(blueprint.quiz_asset_ids)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of blueprint.quiz_asset_ids) {
    const id = String(raw ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function buildLessonQuizQuestionsMeta(
  lesson: PublicLessonDTO,
  beats: ReadonlyArray<TeachingBeatDTO>
): LessonQuizQuestionMetaDTO[] {
  const quizAssetIds = extractLessonQuizAssetIds(lesson.blueprint);
  if (quizAssetIds.length === 0) return [];

  const assetById = new Map(lesson.widgetAssets.map((a) => [a.assetId, a]));
  const beatIndexById = new Map(beats.map((b, idx) => [b.beatId, idx]));

  const out: LessonQuizQuestionMetaDTO[] = [];
  for (let i = 0; i < quizAssetIds.length; i++) {
    const assetId = quizAssetIds[i];
    const entry = assetById.get(assetId);
    const rawCoversBeatId =
      entry && typeof entry.asset.covers_beat_id === 'string'
        ? entry.asset.covers_beat_id.trim()
        : '';
    const resolvedIdx = beatIndexById.has(rawCoversBeatId)
      ? beatIndexById.get(rawCoversBeatId)!
      : 0;
    const targetBeat = beats[resolvedIdx] ?? beats[0];
    const coversBeatId = rawCoversBeatId || targetBeat?.beatId || 'beat_1';
    const coversStepTitle =
      targetBeat?.learner?.title?.trim() ||
      targetBeat?.title?.trim() ||
      `Step ${resolvedIdx + 1}`;

    out.push({
      questionIndex: i,
      assetId,
      surfaceId: makeInlineSurfaceId(assetId),
      coversBeatId,
      coversBeatIndex: resolvedIdx,
      coversStepTitle,
    });
  }
  return out;
}

export function getQuizSurfaceGrading(
  surface: PersistedSurfaceDTO | undefined
): ConceptCheckGradingResult | null {
  if (!surface || surface.widgetKind !== 'concept_check') return null;
  const state = surface.state;
  if (!state || typeof state !== 'object') return null;
  const raw = state.grading ?? state.result ?? state.lastResult;
  if (
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).submissionId === 'string' &&
    typeof (raw as Record<string, unknown>).isCorrect === 'boolean'
  ) {
    return raw as ConceptCheckGradingResult;
  }
  return null;
}

export function countGradedQuizSurfaces(
  quizAssetIds: ReadonlyArray<string>,
  surfaces: ReadonlyArray<PersistedSurfaceDTO>
): { gradedCount: number; correctCount: number; allGraded: boolean } {
  if (quizAssetIds.length === 0) {
    return { gradedCount: 0, correctCount: 0, allGraded: false };
  }
  const bySurfaceId = new Map(surfaces.map((s) => [s.surfaceId, s]));
  let gradedCount = 0;
  let correctCount = 0;
  for (const assetId of quizAssetIds) {
    const surface = bySurfaceId.get(makeInlineSurfaceId(assetId));
    const grading = getQuizSurfaceGrading(surface);
    if (grading) {
      gradedCount += 1;
      if (grading.isCorrect) correctCount += 1;
    }
  }
  return {
    gradedCount,
    correctCount,
    allGraded: gradedCount === quizAssetIds.length,
  };
}

export function findFirstUnansweredQuizIndex(
  quizAssetIds: ReadonlyArray<string>,
  surfaces: ReadonlyArray<PersistedSurfaceDTO>
): number {
  const bySurfaceId = new Map(surfaces.map((s) => [s.surfaceId, s]));
  for (let i = 0; i < quizAssetIds.length; i++) {
    const surface = bySurfaceId.get(makeInlineSurfaceId(quizAssetIds[i]));
    if (!getQuizSurfaceGrading(surface)) {
      return i;
    }
  }
  return 0;
}

/**
 * Ensures all 3 quiz Concept Check surfaces exist for this session (idempotent:
 * never overwrites an already-open or already-graded quiz surface, zero model calls).
 */
export async function ensureQuizSurfacesOpened(params: {
  sessionId: string;
  learnerId: string;
  lessonId: string;
  pinnedContentReleaseId: string;
  quizAssetIds: ReadonlyArray<string>;
  existingSurfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  lessonTaskStatementIds?: string[];
  taskStatementToDomain?: TaskStatementDomainLookup;
  pool?: Pool;
}): Promise<{
  surfaces: PersistedSurfaceDTO[];
  widgetErrors: StepWidgetLoadErrorDTO[];
  openedCount: number;
}> {
  const { quizAssetIds, existingSurfaces } = params;
  if (quizAssetIds.length === 0) {
    return { surfaces: existingSurfaces, widgetErrors: [], openedCount: 0 };
  }

  const openIds = new Set(existingSurfaces.map((s) => s.surfaceId));
  const missingAssetIds = quizAssetIds.filter(
    (assetId) => !openIds.has(makeInlineSurfaceId(assetId))
  );
  if (missingAssetIds.length === 0) {
    return { surfaces: existingSurfaces, widgetErrors: [], openedCount: 0 };
  }

  const pool = params.pool ?? (await getDbPool());
  const [res, resolvedTaskStatementToDomain] = await Promise.all([
    pool.query<RawLessonAssetRow>(
      `SELECT asset_id, widget_kind, title, asset_json, content_sha256
         FROM lesson_assets
        WHERE content_release_id = $1
          AND lesson_id = $2
          AND asset_id = ANY($3::text[])`,
      [params.pinnedContentReleaseId, params.lessonId, missingAssetIds]
    ),
    resolveTaskStatementDomainLookupForLesson({
      lessonId: params.lessonId,
      pinnedContentReleaseId: params.pinnedContentReleaseId,
      pool,
      provided: params.taskStatementToDomain,
    }),
  ]);

  const rowByAssetId = new Map(res.rows.map((r) => [r.asset_id, r]));
  const widgetErrors: StepWidgetLoadErrorDTO[] = [];
  let openedCount = 0;

  for (let i = 0; i < missingAssetIds.length; i++) {
    const assetId = missingAssetIds[i];
    const buildStartMs = performance.now();
    try {
      const row = rowByAssetId.get(assetId);
      if (!row) {
        const missingErr = new Error(
          `Lesson quiz asset "${assetId}" was not found in lesson_assets`
        ) as Error & { errorClass?: string };
        missingErr.errorClass = 'quiz_asset_not_found';
        throw missingErr;
      }

      const parsed = WidgetAssetSchema.safeParse(row.asset_json);
      if (!parsed.success || parsed.data.widget_kind !== 'concept_check') {
        const invalidErr = new Error(
          `Lesson quiz asset "${assetId}" is not a valid concept_check`
        ) as Error & { errorClass?: string };
        invalidErr.errorClass = 'quiz_schema_invalid';
        throw invalidErr;
      }

      const asset = parsed.data;
      const citationIndices = resolveAssetCitationIndices(asset, params.citations);
      const compiled = compileAuthoredWidgetAsset({
        asset,
        sessionId: params.sessionId,
        citationIndices,
        fallbackTaskStatement: params.lessonTaskStatementIds?.[0],
        taskStatementToDomain: resolvedTaskStatementToDomain,
        maxAttempts: 1,
      });

      await upsertProductionSurface({
        sessionId: params.sessionId,
        surfaceId: compiled.surfaceId,
        placement: compiled.placement,
        widgetKind: compiled.widgetKind,
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets,
        activateStageTab: false,
        assetId: asset.asset_id,
        authoredContentSha256: row.content_sha256,
        expectedContentReleaseId: params.pinnedContentReleaseId,
      });
      openedCount += 1;
    } catch (err) {
      if (isNeonOutageError(err) || err instanceof ReleaseChangedError) {
        throw err;
      }
      const errorClass = normalizeRedactedErrorClass(err) ?? 'quiz_build_error';
      console.error('[lesson/quiz] failed to build quiz widget:', {
        sessionId: params.sessionId,
        lessonId: params.lessonId,
        releaseId: params.pinnedContentReleaseId,
        assetId,
        errorClass,
      });
      await recordOperationalTelemetry({
        requestId: `quiz_widget_${params.sessionId}_${crypto.randomUUID().slice(0, 8)}`,
        traceId: params.sessionId,
        learnerId: params.learnerId,
        mode: 'lesson',
        provider: 'widget_compiler',
        providerStatus: 'build_failed',
        latencyMs: Math.round(performance.now() - buildStartMs),
        redactedErrorClass: errorClass,
      }).catch(() => {});

      widgetErrors.push({
        assetId,
        beatIndex: -1,
        message: STEP_WIDGET_LOAD_ERROR_MESSAGE,
      });
    }
  }

  const surfaces =
    openedCount > 0 ? await listProductionSurfaces(params.sessionId) : existingSurfaces;

  return { surfaces, widgetErrors, openedCount };
}

export interface CompiledQuizRetakeItem {
  assetId: string;
  contentSha256: string;
  compiled: ReturnType<typeof compileAuthoredWidgetAsset>;
}

function extractConceptCheckOptionOrder(state: unknown): string[] {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return [];
  const options = (state as Record<string, unknown>).options;
  if (!Array.isArray(options)) return [];
  const ids: string[] = [];
  for (const opt of options) {
    if (opt && typeof opt === 'object' && typeof (opt as { id?: unknown }).id === 'string') {
      ids.push((opt as { id: string }).id);
    }
  }
  return ids;
}

function sameStringOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((val, i) => val === b[i]);
}

const MAX_RETAKE_RESHUFFLE_ATTEMPTS = 16;

/**
 * Loads and compiles all authored quiz Concept Check surfaces before acquiring any DB lock.
 * Draws a fresh option order distinct from each question's prior attempt whenever possible.
 * Reports `aborted: true` if ANY expected quiz asset is missing or fails schema/compilation
 * so callers can abort retakes non-destructively without deleting existing quiz surfaces.
 */
export async function compileQuizSurfacesForRetake(params: {
  sessionId: string;
  lessonId: string;
  pinnedContentReleaseId: string;
  quizAssetIds: ReadonlyArray<string>;
  citations: CitationRecord[];
  lessonTaskStatementIds?: string[];
  taskStatementToDomain?: TaskStatementDomainLookup;
  pool?: Pool;
}): Promise<{
  compiledItems: CompiledQuizRetakeItem[];
  widgetErrors: StepWidgetLoadErrorDTO[];
  aborted: boolean;
}> {
  const pool = params.pool ?? (await getDbPool());
  const quizSurfaceIds = params.quizAssetIds.map((id) => makeInlineSurfaceId(id));
  const [res, priorRes, resolvedTaskStatementToDomain] = await Promise.all([
    pool.query<RawLessonAssetRow>(
      `SELECT asset_id, widget_kind, title, asset_json, content_sha256
         FROM lesson_assets
        WHERE content_release_id = $1
          AND lesson_id = $2
          AND asset_id = ANY($3::text[])`,
      [params.pinnedContentReleaseId, params.lessonId, [...params.quizAssetIds]]
    ),
    pool.query<{ surface_id: string; state_json: string }>(
      `SELECT surface_id, state_json
         FROM surfaces
        WHERE session_id = $1
          AND surface_id = ANY($2::text[])`,
      [params.sessionId, quizSurfaceIds]
    ),
    resolveTaskStatementDomainLookupForLesson({
      lessonId: params.lessonId,
      pinnedContentReleaseId: params.pinnedContentReleaseId,
      pool,
      provided: params.taskStatementToDomain,
    }),
  ]);
  const rowByAssetId = new Map(res.rows.map((r) => [r.asset_id, r]));
  const priorOrderBySurfaceId = new Map<string, string[]>();
  for (const prior of priorRes.rows) {
    try {
      const parsedState = JSON.parse(prior.state_json) as unknown;
      const ids = extractConceptCheckOptionOrder(parsedState);
      if (ids.length > 0) priorOrderBySurfaceId.set(prior.surface_id, ids);
    } catch {
      // Ignore malformed legacy state_json; a fresh random shuffle is still drawn.
    }
  }

  const compiledItems: CompiledQuizRetakeItem[] = [];
  const widgetErrors: StepWidgetLoadErrorDTO[] = [];

  for (const assetId of params.quizAssetIds) {
    try {
      const row = rowByAssetId.get(assetId);
      if (!row) {
        throw new Error(`Lesson quiz asset "${assetId}" not found`);
      }
      const parsed = WidgetAssetSchema.safeParse(row.asset_json);
      if (!parsed.success || parsed.data.widget_kind !== 'concept_check') {
        throw new Error(`Lesson quiz asset "${assetId}" is not a valid concept_check`);
      }
      const asset = parsed.data;
      const citationIndices = resolveAssetCitationIndices(asset, params.citations);
      const priorOrder = priorOrderBySurfaceId.get(makeInlineSurfaceId(asset.asset_id));

      let compiled = compileAuthoredWidgetAsset({
        asset,
        sessionId: params.sessionId,
        citationIndices,
        fallbackTaskStatement: params.lessonTaskStatementIds?.[0],
        taskStatementToDomain: resolvedTaskStatementToDomain,
        maxAttempts: 1,
      });
      if (priorOrder && asset.options.length > 1) {
        for (let attempt = 1; attempt < MAX_RETAKE_RESHUFFLE_ATTEMPTS; attempt++) {
          const nextOrder = extractConceptCheckOptionOrder(compiled.state);
          if (!sameStringOrder(nextOrder, priorOrder)) break;
          compiled = compileAuthoredWidgetAsset({
            asset,
            sessionId: params.sessionId,
            citationIndices,
            fallbackTaskStatement: params.lessonTaskStatementIds?.[0],
            taskStatementToDomain: resolvedTaskStatementToDomain,
            maxAttempts: 1,
          });
        }
      }

      compiledItems.push({
        assetId: asset.asset_id,
        contentSha256: row.content_sha256,
        compiled,
      });
    } catch (err) {
      if (isNeonOutageError(err)) throw err;
      widgetErrors.push({
        assetId,
        beatIndex: -1,
        message: STEP_WIDGET_LOAD_ERROR_MESSAGE,
      });
    }
  }

  return {
    compiledItems,
    widgetErrors,
    aborted: compiledItems.length !== params.quizAssetIds.length,
  };
}

/**
 * Replaces all quiz surfaces inside an existing transaction (caller already holds
 * `tutor_sessions FOR NO KEY UPDATE`), preserving strictly monotonic surface revisions
 * (`(priorRevision ?? 0) + 1`) so stale client patches/RPCs always hit 409 conflict.
 */
export async function replaceQuizSurfacesInTx(
  client: PoolClient,
  params: {
    sessionId: string;
    quizAssetIds: ReadonlyArray<string>;
    compiledItems: ReadonlyArray<CompiledQuizRetakeItem>;
    now: Date;
  }
): Promise<void> {
  const quizSurfaceIds = params.quizAssetIds.map((id) => makeInlineSurfaceId(id));
  const existingRevRes = await client.query<{ surface_id: string; revision: number }>(
    `SELECT surface_id, revision
       FROM surfaces
      WHERE session_id = $1
        AND surface_id = ANY($2::text[])`,
    [params.sessionId, quizSurfaceIds]
  );
  const existingRevBySurfaceId = new Map(
    existingRevRes.rows.map((r) => [r.surface_id, Number(r.revision)])
  );

  const maxRes = await client.query<{ max_order: number | null }>(
    `SELECT MAX(display_order) AS max_order FROM surfaces WHERE session_id = $1`,
    [params.sessionId]
  );
  let nextOrder =
    maxRes.rows[0]?.max_order !== null && maxRes.rows[0]?.max_order !== undefined
      ? Number(maxRes.rows[0].max_order) + 1
      : 0;

  for (const surfaceId of quizSurfaceIds) {
    await deleteProductionSurfaceInTx(client, params.sessionId, surfaceId);
  }

  for (const item of params.compiledItems) {
    const priorRev = existingRevBySurfaceId.get(item.compiled.surfaceId) ?? 0;
    await insertFreshSurfaceInTx(client, {
      sessionId: params.sessionId,
      surfaceId: item.compiled.surfaceId,
      placement: item.compiled.placement,
      widgetKind: item.compiled.widgetKind,
      title: item.compiled.title,
      createSurfaceMessage: item.compiled.createSurfaceMessage,
      state: item.compiled.state,
      serverSecrets: item.compiled.serverSecrets,
      displayOrder: nextOrder,
      isActiveStageTab: false,
      assetId: item.assetId,
      authoredContentSha256: item.contentSha256,
      initialRevision: priorRev + 1,
      now: params.now,
    });
    nextOrder += 1;
  }
}

/**
 * Atomically resets all 3 quiz Concept Check surfaces (deleting old surfaces and
 * cascading their old `submissions` receipts, then inserting fresh ungraded surfaces
 * with strictly monotonic revisions and server-only answer keys) and switches the
 * session back to Q1 of 3. Aborts non-destructively if any quiz asset fails to compile.
 */
export async function resetQuizSurfacesForRetake(params: {
  sessionId: string;
  learnerId: string;
  lessonId: string;
  pinnedContentReleaseId: string;
  expectedContentReleaseId?: string;
  quizAssetIds: ReadonlyArray<string>;
  citations: CitationRecord[];
  lessonTaskStatementIds?: string[];
  taskStatementToDomain?: TaskStatementDomainLookup;
  pool?: Pool;
}): Promise<{
  surfaces: PersistedSurfaceDTO[];
  widgetErrors: StepWidgetLoadErrorDTO[];
  aborted?: boolean;
}> {
  const { compiledItems, widgetErrors, aborted } = await compileQuizSurfacesForRetake({
    sessionId: params.sessionId,
    lessonId: params.lessonId,
    pinnedContentReleaseId: params.pinnedContentReleaseId,
    quizAssetIds: params.quizAssetIds,
    citations: params.citations,
    lessonTaskStatementIds: params.lessonTaskStatementIds,
    taskStatementToDomain: params.taskStatementToDomain,
    pool: params.pool,
  });

  if (aborted) {
    const existingSurfaces = await listProductionSurfaces(params.sessionId);
    return { surfaces: existingSurfaces, widgetErrors, aborted: true };
  }

  const now = getServerClock().now();
  await withTransaction(async (client) => {
    const sessRes = await client.query<{
      id: string;
      pinned_content_release_id: string;
    }>(
      `SELECT id, pinned_content_release_id
         FROM tutor_sessions
        WHERE id = $1 AND learner_id = $2
        FOR NO KEY UPDATE`,
      [params.sessionId, params.learnerId]
    );
    const sessRow = sessRes.rows[0];
    if (!sessRow) return;
    if (
      params.expectedContentReleaseId &&
      sessRow.pinned_content_release_id !== params.expectedContentReleaseId
    ) {
      throw new ReleaseChangedError(sessRow.pinned_content_release_id);
    }

    await replaceQuizSurfacesInTx(client, {
      sessionId: params.sessionId,
      quizAssetIds: params.quizAssetIds,
      compiledItems,
      now,
    });

    await client.query(
      `UPDATE tutor_sessions
          SET lesson_view = 'quiz',
              quiz_question_index = 0,
              updated_at = $2
        WHERE id = $1`,
      [params.sessionId, now]
    );
  });

  const surfaces = await listProductionSurfaces(params.sessionId);
  return { surfaces, widgetErrors, aborted: false };
}
