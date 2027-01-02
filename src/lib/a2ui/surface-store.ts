import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type { ExamCode } from '@/lib/content/exam-registry';
import type {
  PersistedSurfaceDTO,
  RpcFn,
  RpcResponse,
  SurfacePlacement,
  SurfaceSummaryDTO,
  WidgetKind,
} from '@/lib/contracts';
import { resolveAuthoritativeTxNow } from '@/lib/db/learner-lock';
import { dbQuery, withTransaction } from '@/lib/db/pool';
import {
  TurnFencedError,
  assertTurnFenceInTx,
  type TurnFenceSpec,
} from '@/lib/db/tutor-sessions';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { getServerClock } from '@/lib/testing/adapters';
import { CCAF_CATALOG_ID } from './ccaf-catalog-shared';
import {
  assertZeroSecretsSerialized,
  redactSecretsDeep,
  stripUnrevealedScenarioOutcomes,
} from './redaction';
import {
  clearConfigInspectorValidationState,
  hasEditedConfigInspectorFiles,
  extractSurfaceState,
  validateA2uiMessages,
} from './server-compiler';

export { TurnFencedError, type TurnFenceSpec };

export class SurfaceKindCollisionError extends Error {
  readonly code = 'SURFACE_KIND_COLLISION' as const;
  readonly existingWidgetKind: WidgetKind;
  readonly requestedWidgetKind: WidgetKind;

  constructor(surfaceId: string, existingKind: WidgetKind, requestedKind: WidgetKind) {
    super(
      `Surface "${surfaceId}" already exists with widgetKind "${existingKind}" (cannot reuse as "${requestedKind}").`
    );
    this.name = 'SurfaceKindCollisionError';
    this.existingWidgetKind = existingKind;
    this.requestedWidgetKind = requestedKind;
  }
}

export class ReleaseChangedError extends Error {
  readonly code = 'RELEASE_CHANGED' as const;
  readonly currentContentReleaseId: string;

  constructor(currentContentReleaseId: string) {
    super(`Session release changed to "${currentContentReleaseId}".`);
    this.name = 'ReleaseChangedError';
    this.currentContentReleaseId = currentContentReleaseId;
  }
}

export class ExtraWidgetStepCapReachedError extends Error {
  readonly code = 'EXTRA_WIDGET_STEP_CAP_REACHED' as const;
  readonly limit: number;
  readonly currentCount: number;

  constructor(limit: number, currentCount: number) {
    super(`Step already has ${currentCount} extra widget(s) (limit ${limit}).`);
    this.name = 'ExtraWidgetStepCapReachedError';
    this.limit = limit;
    this.currentCount = currentCount;
  }
}

export interface ProductionSurfaceRowInternal {
  sessionId: string;
  surfaceId: string;
  placement: SurfacePlacement;
  widgetKind: WidgetKind;
  title: string;
  publicSnapshot: Record<string, unknown>;
  state: Record<string, unknown>;
  revision: number;
  isActiveStageTab: boolean;
  displayOrder: number;
  serverSecrets: Record<string, unknown> | null;
  assetId?: string | null;
  authoredContentSha256?: string | null;
  beatIndex?: number | null;
  beatId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductionSubmissionRow {
  sessionId: string;
  submissionId: string;
  surfaceId: string;
  fn: RpcFn;
  requestHash: string;
  responseJson: string;
  resultingRevision: number;
  logicalTurnId: string | null;
  createdAt: string;
}

interface RawSurfaceRow {
  session_id: string;
  surface_id: string;
  placement: SurfacePlacement;
  widget_kind: WidgetKind;
  title: string;
  public_snapshot_json: string;
  state_json: string;
  revision: number;
  is_active_stage_tab: boolean;
  display_order: number;
  server_secrets_json?: string | null;
  asset_id?: string | null;
  authored_content_sha256?: string | null;
  beat_index?: number | null;
  beat_id?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RawSubmissionRow {
  session_id: string;
  submission_id: string;
  surface_id: string;
  fn: RpcFn;
  request_hash: string;
  response_json: string;
  resulting_revision: number;
  logical_turn_id: string | null;
  created_at: Date | string;
}

function toIso(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : String(val);
}

function safeParseObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function mapInternalRow(row: RawSurfaceRow): ProductionSurfaceRowInternal {
  const publicSnapshot = safeParseObject(row.public_snapshot_json);
  const state = safeParseObject(row.state_json);
  return {
    sessionId: row.session_id,
    surfaceId: row.surface_id,
    placement: row.placement,
    widgetKind: row.widget_kind,
    title: row.title,
    publicSnapshot,
    state,
    revision: Number(row.revision),
    isActiveStageTab: Boolean(row.is_active_stage_tab),
    displayOrder: Number(row.display_order),
    serverSecrets: row.server_secrets_json ? safeParseObject(row.server_secrets_json) : null,
    assetId: row.asset_id ?? null,
    authoredContentSha256: row.authored_content_sha256 ?? null,
    beatIndex:
      row.beat_index !== undefined && row.beat_index !== null ? Number(row.beat_index) : null,
    beatId: row.beat_id ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/**
 * Projects a surface row into a safe client-facing PersistedSurfaceDTO.
 * NEVER includes serverSecrets; defense-in-depth redaction strips any forbidden secret keys
 * (allowing post-submission grading feedback ONLY after a ConceptCheck has been graded).
 */
export function toPublicProductionSurfaceDto(
  row: ProductionSurfaceRowInternal | RawSurfaceRow
): PersistedSurfaceDTO {
  const internal =
    'session_id' in row ? mapInternalRow(row) : row;

  const allowGradedFeedbackSlice = internal.widgetKind === 'concept_check';
  let safeSnapshot = redactSecretsDeep(internal.publicSnapshot, {
    allowGradedFeedbackSlice,
  });
  let safeState = redactSecretsDeep(internal.state, {
    allowGradedFeedbackSlice,
  });

  const cs = safeSnapshot.createSurface as Record<string, unknown> | undefined;
  if (internal.widgetKind === 'scenario_walkthrough') {
    safeState = stripUnrevealedScenarioOutcomes(safeState);
    if (cs?.dataModel && typeof cs.dataModel === 'object' && !Array.isArray(cs.dataModel)) {
      const dataModel = Object.fromEntries(
        Object.entries(cs.dataModel).map(([key, slice]) => [
          key,
          slice && typeof slice === 'object' && !Array.isArray(slice)
            ? stripUnrevealedScenarioOutcomes(slice as Record<string, unknown>)
            : slice,
        ])
      );
      safeSnapshot = { ...safeSnapshot, createSurface: { ...cs, dataModel } };
    }
  }
  const catalogId =
    typeof cs?.catalogId === 'string' ? cs.catalogId : CCAF_CATALOG_ID;

  return {
    surfaceId: internal.surfaceId,
    placement: internal.placement,
    widgetKind: internal.widgetKind,
    catalogId,
    title: internal.title,
    revision: internal.revision,
    isActiveStageTab: internal.isActiveStageTab,
    displayOrder: internal.displayOrder,
    ...(internal.assetId ? { assetId: internal.assetId } : {}),
    ...(internal.authoredContentSha256 !== undefined && internal.authoredContentSha256 !== null
      ? { authoredContentSha256: internal.authoredContentSha256 }
      : {}),
    ...(internal.beatIndex !== undefined && internal.beatIndex !== null
      ? { beatIndex: internal.beatIndex }
      : {}),
    ...(internal.beatId ? { beatId: internal.beatId } : {}),
    state: safeState,
    createSurfaceMessage: safeSnapshot,
  };
}

export function toSurfaceSummaryDto(surface: PersistedSurfaceDTO): SurfaceSummaryDTO {
  return {
    surfaceId: surface.surfaceId,
    placement: surface.placement,
    widgetKind: surface.widgetKind,
    title: surface.title,
    revision: surface.revision,
    isActiveStageTab: Boolean(surface.isActiveStageTab),
    displayOrder: surface.displayOrder ?? 0,
  };
}

/**
 * Deterministic canonical JSON serialization with sorted keys for SHA-256 request_hash.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || value === undefined || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
}

export function computeRpcRequestHash(params: {
  surfaceId: string;
  fn: RpcFn;
  args: Record<string, unknown>;
}): string {
  const canonical = canonicalJsonStringify({
    surfaceId: params.surfaceId,
    fn: params.fn,
    args: params.args,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Lists all public surfaces for a production tutor_sessions row.
 * Explicitly NEVER selects `server_secrets_json`.
 */
export async function listProductionSurfaces(sessionId: string): Promise<PersistedSurfaceDTO[]> {
  const res = await dbQuery<RawSurfaceRow>(
    `SELECT session_id, surface_id, placement, widget_kind, title,
            public_snapshot_json, state_json, revision,
            is_active_stage_tab, display_order, asset_id, authored_content_sha256,
            beat_index, beat_id,
            created_at, updated_at
       FROM surfaces
      WHERE session_id = $1
      ORDER BY display_order ASC, created_at ASC, surface_id ASC`,
    [sessionId]
  );
  return res.rows.map(toPublicProductionSurfaceDto);
}

/**
 * Lists all surface rows (including `asset_id` and `authored_content_sha256`) inside an
 * existing transaction that already holds `tutor_sessions FOR UPDATE`.
 */
export async function listProductionSurfacesInternalInTx(
  client: PoolClient,
  sessionId: string
): Promise<ProductionSurfaceRowInternal[]> {
  const res = await client.query<RawSurfaceRow>(
    `SELECT session_id, surface_id, placement, widget_kind, title,
            public_snapshot_json, state_json, revision,
            is_active_stage_tab, display_order, server_secrets_json,
            asset_id, authored_content_sha256, beat_index, beat_id,
            created_at, updated_at
       FROM surfaces
      WHERE session_id = $1
      ORDER BY display_order ASC, created_at ASC, surface_id ASC`,
    [sessionId]
  );
  return res.rows.map(mapInternalRow);
}

/**
 * Backfills `asset_id` and `authored_content_sha256` on a legacy pre-0012 surface row
 * without modifying `state_json`, `public_snapshot_json`, `revision`, or learner edits.
 */
export async function backfillSurfaceAuthoredMetadataInTx(
  client: PoolClient,
  params: {
    sessionId: string;
    surfaceId: string;
    assetId: string;
    authoredContentSha256: string;
  }
): Promise<void> {
  await client.query(
    `UPDATE surfaces
        SET asset_id = $3,
            authored_content_sha256 = $4
      WHERE session_id = $1
        AND surface_id = $2`,
    [params.sessionId, params.surfaceId, params.assetId, params.authoredContentSha256]
  );
}

/**
 * Deletes a stale or removed surface inside an active migration transaction.
 * Cascading FK removes obsolete `submissions` receipts for the replaced/removed surface.
 */
export async function deleteProductionSurfaceInTx(
  client: PoolClient,
  sessionId: string,
  surfaceId: string
): Promise<void> {
  await client.query(
    `DELETE FROM surfaces
      WHERE session_id = $1
        AND surface_id = $2`,
    [sessionId, surfaceId]
  );
}

/**
 * Advances a compatible authored surface under the release migration's session lock.
 * The old replay responses belong to the previous definitions and are invalidated atomically.
 */
export async function refreshAuthoredSurfaceInTx(
  client: PoolClient,
  previous: ProductionSurfaceRowInternal,
  next: {
    createSurfaceMessage: Record<string, unknown>;
    state: Record<string, unknown>;
    serverSecrets: Record<string, unknown> | null;
    assetId: string;
    authoredContentSha256: string;
    now: Date;
  }
): Promise<void> {
  const redaction = { allowGradedFeedbackSlice: previous.widgetKind === 'concept_check' };
  assertZeroSecretsSerialized(
    next.createSurfaceMessage,
    'refreshAuthoredSurfaceInTx.snapshot',
    redaction
  );
  assertZeroSecretsSerialized(next.state, 'refreshAuthoredSurfaceInTx.state', redaction);
  validateA2uiMessages([next.createSurfaceMessage]);

  const updated = await client.query(
    `UPDATE surfaces
        SET public_snapshot_json = $5,
            state_json = $6,
            server_secrets_json = $7,
            asset_id = $8,
            authored_content_sha256 = $9,
            revision = revision + 1,
            updated_at = $10
      WHERE session_id = $1 AND surface_id = $2 AND revision = $3
        AND authored_content_sha256 IS NOT DISTINCT FROM $4`,
    [
      previous.sessionId,
      previous.surfaceId,
      previous.revision,
      previous.authoredContentSha256 ?? null,
      JSON.stringify(next.createSurfaceMessage),
      JSON.stringify(next.state),
      next.serverSecrets ? JSON.stringify(next.serverSecrets) : null,
      next.assetId,
      next.authoredContentSha256,
      next.now,
    ]
  );
  if (updated.rowCount !== 1) throw new Error('Authored surface changed during release migration');
  await client.query(
    'DELETE FROM submissions WHERE session_id = $1 AND surface_id = $2',
    [previous.sessionId, previous.surfaceId]
  );
}

/**
 * Inserts a freshly compiled surface at `initialRevision` (default `1`) inside an active
 * migration/retake transaction, enforcing zero-secret serialization and A2UI v1.0 catalog validation.
 */
export async function insertFreshSurfaceInTx(
  client: PoolClient,
  params: {
    sessionId: string;
    surfaceId: string;
    placement: SurfacePlacement;
    widgetKind: WidgetKind;
    title: string;
    createSurfaceMessage: Record<string, unknown>;
    state: Record<string, unknown>;
    serverSecrets: Record<string, unknown> | null;
    displayOrder: number;
    isActiveStageTab: boolean;
    assetId: string | null;
    authoredContentSha256: string | null;
    initialRevision?: number;
    now: Date;
  }
): Promise<void> {
  const allowGradedFeedbackSlice = params.widgetKind === 'concept_check';
  assertZeroSecretsSerialized(params.createSurfaceMessage, 'insertFreshSurfaceInTx.snapshot', {
    allowGradedFeedbackSlice,
  });
  assertZeroSecretsSerialized(params.state, 'insertFreshSurfaceInTx.state', {
    allowGradedFeedbackSlice,
  });
  validateA2uiMessages([params.createSurfaceMessage]);

  const secretsJson =
    params.serverSecrets !== undefined && params.serverSecrets !== null
      ? JSON.stringify(params.serverSecrets)
      : null;
  const initialRevision =
    params.initialRevision !== undefined &&
    Number.isInteger(params.initialRevision) &&
    params.initialRevision >= 1
      ? params.initialRevision
      : 1;

  await client.query(
    `INSERT INTO surfaces (
       session_id, surface_id, placement, widget_kind, title,
       public_snapshot_json, state_json, revision,
       is_active_stage_tab, display_order, server_secrets_json,
       asset_id, authored_content_sha256,
       created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)
     ON CONFLICT (session_id, surface_id) DO NOTHING`,
    [
      params.sessionId,
      params.surfaceId,
      params.placement,
      params.widgetKind,
      params.title,
      JSON.stringify(params.createSurfaceMessage),
      JSON.stringify(params.state),
      initialRevision,
      params.placement === 'stage' && params.isActiveStageTab,
      params.displayOrder,
      secretsJson,
      params.assetId,
      params.authoredContentSha256,
      params.now,
    ]
  );
}

/**
 * Ensures at most one (and when any stage surface exists, exactly one) Stage surface is marked
 * `is_active_stage_tab = TRUE` after surface reconciliation during release migration.
 */
export async function ensureActiveStageTabInTx(
  client: PoolClient,
  params: {
    sessionId: string;
    preferredAssetIds: ReadonlyArray<string>;
    preferCurrentBeat: boolean;
  }
): Promise<void> {
  const res = await client.query<{
    surface_id: string;
    asset_id: string | null;
    is_active_stage_tab: boolean;
  }>(
    `SELECT surface_id, asset_id, is_active_stage_tab
       FROM surfaces
      WHERE session_id = $1
        AND placement = 'stage'
      ORDER BY display_order ASC, created_at ASC, surface_id ASC`,
    [params.sessionId]
  );
  if (res.rows.length === 0) return;

  const preferredSet = new Set(params.preferredAssetIds);
  const currentBeatStage = res.rows.find(
    (r) => r.asset_id !== null && preferredSet.has(r.asset_id)
  );
  const activeRows = res.rows.filter((r) => r.is_active_stage_tab);

  let targetSurfaceId: string;
  if (params.preferCurrentBeat && currentBeatStage) {
    targetSurfaceId = currentBeatStage.surface_id;
  } else if (activeRows.length === 1) {
    return;
  } else if (currentBeatStage) {
    targetSurfaceId = currentBeatStage.surface_id;
  } else {
    targetSurfaceId = activeRows[0]?.surface_id ?? res.rows[0].surface_id;
  }

  await client.query(
    `UPDATE surfaces
        SET is_active_stage_tab = (surface_id = $2)
      WHERE session_id = $1
        AND placement = 'stage'
        AND is_active_stage_tab IS DISTINCT FROM (surface_id = $2)`,
    [params.sessionId, targetSurfaceId]
  );
}

/**
 * Fetches internal surface row (including server_secrets_json) strictly for server-side
 * RPC execution or Tutor widget patching.
 */
export async function getProductionSurfaceInternal(
  sessionId: string,
  surfaceId: string,
  client?: PoolClient
): Promise<ProductionSurfaceRowInternal | null> {
  const sql = `
    SELECT session_id, surface_id, placement, widget_kind, title,
           public_snapshot_json, state_json, revision,
           is_active_stage_tab, display_order, server_secrets_json,
           asset_id, authored_content_sha256, beat_index, beat_id,
           created_at, updated_at
      FROM surfaces
     WHERE session_id = $1 AND surface_id = $2
     LIMIT 1
  `;
  const res = client
    ? await client.query<RawSurfaceRow>(sql, [sessionId, surfaceId])
    : await dbQuery<RawSurfaceRow>(sql, [sessionId, surfaceId]);
  return res.rows.length > 0 ? mapInternalRow(res.rows[0]) : null;
}

/**
 * Opens a validated public A2UI surface into `surfaces`, storing `server_secrets_json`
 * strictly separately and updating active Stage tab atomically when `placement === 'stage'`.
 *
 * Opening a surface that is already open is a strict no-op (ADR-0008, #60):
 * existing learner files, notes, selections, results, and revision are NEVER overwritten.
 */
export async function upsertProductionSurface(params: {
  sessionId: string;
  surfaceId: string;
  placement: SurfacePlacement;
  widgetKind: WidgetKind;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  state?: Record<string, unknown>;
  serverSecrets?: Record<string, unknown> | null;
  activateStageTab?: boolean;
  assetId?: string | null;
  authoredContentSha256?: string | null;
  beatIndex?: number | null;
  beatId?: string | null;
  maxExtraPerStep?: number;
  expectedContentReleaseId?: string;
  fencedTurn?: TurnFenceSpec;
}): Promise<PersistedSurfaceDTO> {
  const allowGradedFeedbackSlice = params.widgetKind === 'concept_check';
  assertZeroSecretsSerialized(params.createSurfaceMessage, 'upsertProductionSurface.snapshot', {
    allowGradedFeedbackSlice,
  });
  validateA2uiMessages([params.createSurfaceMessage]);

  const stateObj = params.state ?? extractSurfaceState(params.createSurfaceMessage);
  assertZeroSecretsSerialized(stateObj, 'upsertProductionSurface.state', {
    allowGradedFeedbackSlice,
  });

  const activeFence = params.fencedTurn;

  // Fast read-only path ONLY when unfenced and no release precondition is required:
  // if this surface is already open with the matching widgetKind, return it untouched.
  if (!activeFence && !params.expectedContentReleaseId) {
    const existingFast = await dbQuery<RawSurfaceRow>(
      `SELECT session_id, surface_id, placement, widget_kind, title,
              public_snapshot_json, state_json, revision,
              is_active_stage_tab, display_order, asset_id, authored_content_sha256,
              beat_index, beat_id,
              created_at, updated_at
         FROM surfaces
        WHERE session_id = $1 AND surface_id = $2
        LIMIT 1`,
      [params.sessionId, params.surfaceId]
    );
    if (existingFast.rows.length > 0) {
      if (existingFast.rows[0].widget_kind !== params.widgetKind) {
        throw new SurfaceKindCollisionError(
          params.surfaceId,
          existingFast.rows[0].widget_kind,
          params.widgetKind
        );
      }
      return toPublicProductionSurfaceDto(existingFast.rows[0]);
    }
  }

  const shouldActivate = params.placement === 'stage' && params.activateStageTab !== false;

  return withTransaction(async (client) => {
    // Serialize new-surface inserts on the parent tutor_sessions row using FOR NO KEY UPDATE
    // so concurrent FK inserts into submissions/messages/turns (FOR KEY SHARE) never deadlock.
    const sessRes = await client.query<{
      id: string;
      learner_id: string;
      pinned_content_release_id: string;
    }>(
      `SELECT id, learner_id, pinned_content_release_id
         FROM tutor_sessions
        WHERE id = $1
        FOR NO KEY UPDATE`,
      [params.sessionId]
    );
    const sessRow = sessRes.rows[0];
    const now = await resolveAuthoritativeTxNow(client);

    if (activeFence) {
      if (!sessRow) {
        throw new TurnFencedError('Tutor session no longer exists.');
      }
      await assertTurnFenceInTx(client, {
        sessionId: params.sessionId,
        sessionLearnerId: sessRow.learner_id,
        fence: activeFence,
        now,
      });
    }

    if (
      params.expectedContentReleaseId &&
      sessRow &&
      sessRow.pinned_content_release_id !== params.expectedContentReleaseId
    ) {
      throw new ReleaseChangedError(sessRow.pinned_content_release_id);
    }

    const existingRes = await client.query<RawSurfaceRow>(
      `SELECT session_id, surface_id, placement, widget_kind, title,
              public_snapshot_json, state_json, revision,
              is_active_stage_tab, display_order, asset_id, authored_content_sha256,
              beat_index, beat_id,
              created_at, updated_at
         FROM surfaces
        WHERE session_id = $1 AND surface_id = $2
        LIMIT 1`,
      [params.sessionId, params.surfaceId]
    );

    if (existingRes.rows.length > 0) {
      if (existingRes.rows[0].widget_kind !== params.widgetKind) {
        throw new SurfaceKindCollisionError(
          params.surfaceId,
          existingRes.rows[0].widget_kind,
          params.widgetKind
        );
      }
      return toPublicProductionSurfaceDto(existingRes.rows[0]);
    }

    if (
      params.maxExtraPerStep !== undefined &&
      !params.assetId &&
      (params.beatId != null || params.beatIndex != null)
    ) {
      const countRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
           FROM surfaces
          WHERE session_id = $1
            AND asset_id IS NULL
            AND (
              ($2::text IS NOT NULL AND beat_id = $2)
              OR ($2::text IS NULL AND $3::int IS NOT NULL AND beat_index = $3)
              OR (beat_id IS NULL AND $3::int IS NOT NULL AND beat_index = $3)
            )`,
        [params.sessionId, params.beatId ?? null, params.beatIndex ?? null]
      );
      const currentCount = Number(countRes.rows[0]?.cnt ?? 0);
      if (currentCount >= params.maxExtraPerStep) {
        throw new ExtraWidgetStepCapReachedError(params.maxExtraPerStep, currentCount);
      }
    }

    const maxRes = await client.query<{ max_order: number | null }>(
      `SELECT MAX(display_order) AS max_order FROM surfaces WHERE session_id = $1`,
      [params.sessionId]
    );
    const displayOrder =
      maxRes.rows[0]?.max_order !== null && maxRes.rows[0]?.max_order !== undefined
        ? Number(maxRes.rows[0].max_order) + 1
        : 0;

    if (shouldActivate) {
      await client.query(
        `UPDATE surfaces
            SET is_active_stage_tab = FALSE
          WHERE session_id = $1
            AND placement = 'stage'
            AND surface_id <> $2
            AND is_active_stage_tab = TRUE`,
        [params.sessionId, params.surfaceId]
      );
    }

    const secretsJson =
      params.serverSecrets !== undefined && params.serverSecrets !== null
        ? JSON.stringify(params.serverSecrets)
        : null;

    const insertRes = await client.query<RawSurfaceRow>(
      `INSERT INTO surfaces (
         session_id, surface_id, placement, widget_kind, title,
         public_snapshot_json, state_json, revision,
         is_active_stage_tab, display_order, server_secrets_json,
         asset_id, authored_content_sha256, beat_index, beat_id,
         created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9, $10, $11, $12, $13, $14, $15, $15)
       ON CONFLICT (session_id, surface_id) DO NOTHING
       RETURNING session_id, surface_id, placement, widget_kind, title,
                 public_snapshot_json, state_json, revision,
                 is_active_stage_tab, display_order, asset_id, authored_content_sha256,
                 beat_index, beat_id,
                 created_at, updated_at`,
      [
        params.sessionId,
        params.surfaceId,
        params.placement,
        params.widgetKind,
        params.title,
        JSON.stringify(params.createSurfaceMessage),
        JSON.stringify(stateObj),
        shouldActivate,
        displayOrder,
        secretsJson,
        params.assetId ?? null,
        params.authoredContentSha256 ?? null,
        params.beatIndex ?? null,
        params.beatId ?? null,
        now,
      ]
    );

    if (insertRes.rows.length > 0) {
      return toPublicProductionSurfaceDto(insertRes.rows[0]);
    }

    const fallbackRes = await client.query<RawSurfaceRow>(
      `SELECT session_id, surface_id, placement, widget_kind, title,
              public_snapshot_json, state_json, revision,
              is_active_stage_tab, display_order, asset_id, authored_content_sha256,
              beat_index, beat_id,
              created_at, updated_at
         FROM surfaces
        WHERE session_id = $1 AND surface_id = $2
        LIMIT 1`,
      [params.sessionId, params.surfaceId]
    );
    return toPublicProductionSurfaceDto(fallbackRes.rows[0]);
  });
}

/**
 * Transactional, turn-fenced allowlisted Tutor patch (`multi-tab-races-F1`):
 * Locks `tutor_sessions FOR NO KEY UPDATE` -> verifies `fencedTurn` (`turns FOR SHARE` +
 * no active `in_progress` attempt) -> locks `surfaces FOR UPDATE` -> invokes `computePatch`
 * on the freshly locked row -> atomically updates snapshot/state and bumps revision.
 */
export async function patchProductionSurfaceByTutorFenced<TExtra = Record<string, never>>(params: {
  sessionId: string;
  surfaceId: string;
  fencedTurn?: TurnFenceSpec;
  computePatch: (
    current: ProductionSurfaceRowInternal
  ) => {
    nextCreateSurfaceMessage: Record<string, unknown>;
    nextState: Record<string, unknown>;
    extra?: TExtra;
  };
}): Promise<
  | { ok: true; surface: PersistedSurfaceDTO; extra?: TExtra }
  | { ok: false; fenced: true; notFound?: false }
  | { ok: false; fenced?: false; notFound: true }
> {
  const activeFence = params.fencedTurn;

  return withTransaction(async (client) => {
    const sessRes = await client.query<{ id: string; learner_id: string }>(
      `SELECT id, learner_id
         FROM tutor_sessions
        WHERE id = $1
        FOR NO KEY UPDATE`,
      [params.sessionId]
    );
    const sessRow = sessRes.rows[0];
    if (!sessRow) {
      return activeFence ? { ok: false, fenced: true } : { ok: false, notFound: true };
    }
    const now = await resolveAuthoritativeTxNow(client);

    if (activeFence) {
      try {
        await assertTurnFenceInTx(client, {
          sessionId: params.sessionId,
          sessionLearnerId: sessRow.learner_id,
          fence: activeFence,
          now,
        });
      } catch (err) {
        if (err instanceof TurnFencedError) {
          return { ok: false, fenced: true };
        }
        throw err;
      }
    }

    const lockRes = await client.query<RawSurfaceRow>(
      `SELECT session_id, surface_id, placement, widget_kind, title,
              public_snapshot_json, state_json, revision,
              is_active_stage_tab, display_order, server_secrets_json,
              asset_id, authored_content_sha256, beat_index, beat_id,
              created_at, updated_at
         FROM surfaces
        WHERE session_id = $1 AND surface_id = $2
        FOR UPDATE`,
      [params.sessionId, params.surfaceId]
    );
    if (lockRes.rows.length === 0) {
      return { ok: false, notFound: true };
    }

    const currentInternal = mapInternalRow(lockRes.rows[0]);
    const { nextCreateSurfaceMessage, nextState, extra } = params.computePatch(currentInternal);
    const allowGradedFeedbackSlice = currentInternal.widgetKind === 'concept_check';
    assertZeroSecretsSerialized(nextCreateSurfaceMessage, 'patchSurfaceByTutor.snapshot', {
      allowGradedFeedbackSlice,
    });
    assertZeroSecretsSerialized(nextState, 'patchSurfaceByTutor.state', {
      allowGradedFeedbackSlice,
    });
    validateA2uiMessages([nextCreateSurfaceMessage]);

    const updateRes = await client.query<RawSurfaceRow>(
      `UPDATE surfaces
          SET public_snapshot_json = $3,
              state_json = $4,
              revision = revision + 1,
              updated_at = $5
        WHERE session_id = $1 AND surface_id = $2
        RETURNING session_id, surface_id, placement, widget_kind, title,
                  public_snapshot_json, state_json, revision,
                  is_active_stage_tab, display_order, asset_id, authored_content_sha256,
                  beat_index, beat_id,
                  created_at, updated_at`,
      [
        params.sessionId,
        params.surfaceId,
        JSON.stringify(nextCreateSurfaceMessage),
        JSON.stringify(nextState),
        now,
      ]
    );

    if (updateRes.rows.length === 0) {
      return { ok: false, notFound: true };
    }
    return {
      ok: true,
      surface: toPublicProductionSurfaceDto(updateRes.rows[0]),
      extra,
    };
  });
}

/**
 * Applies an allowlisted Tutor patch directly onto a production surface row,
 * bumping revision cleanly while NEVER touching learner-owned fields or secrets.
 * When `fencedTurn` is provided, executes inside a transaction
 * enforcing the turn generation fence (`TurnFencedError` on violation).
 */
export async function updateProductionSurfaceTutorPatch(params: {
  sessionId: string;
  surfaceId: string;
  nextCreateSurfaceMessage: Record<string, unknown>;
  nextState: Record<string, unknown>;
  fencedTurn?: TurnFenceSpec;
}): Promise<PersistedSurfaceDTO | null> {
  validateA2uiMessages([params.nextCreateSurfaceMessage]);
  const activeFence = params.fencedTurn;

  if (activeFence) {
    const fencedRes = await patchProductionSurfaceByTutorFenced({
      sessionId: params.sessionId,
      surfaceId: params.surfaceId,
      fencedTurn: activeFence,
      computePatch: () => ({
        nextCreateSurfaceMessage: params.nextCreateSurfaceMessage,
        nextState: params.nextState,
      }),
    });
    if (!fencedRes.ok) {
      if (fencedRes.fenced) {
        throw new TurnFencedError();
      }
      return null;
    }
    return fencedRes.surface;
  }

  const now = getServerClock().now();

  const res = await dbQuery<RawSurfaceRow>(
    `UPDATE surfaces
        SET public_snapshot_json = $3,
            state_json = $4,
            revision = revision + 1,
            updated_at = $5
      WHERE session_id = $1 AND surface_id = $2
      RETURNING session_id, surface_id, placement, widget_kind, title,
                public_snapshot_json, state_json, revision,
                is_active_stage_tab, display_order, asset_id, authored_content_sha256,
                beat_index, beat_id,
                created_at, updated_at`,
    [
      params.sessionId,
      params.surfaceId,
      JSON.stringify(params.nextCreateSurfaceMessage),
      JSON.stringify(params.nextState),
      now,
    ]
  );

  return res.rows.length > 0 ? toPublicProductionSurfaceDto(res.rows[0]) : null;
}

export type PatchSurfaceStateResult =
  | { status: 'not_found' }
  | {
      status: 'conflict';
      currentRevision: number;
      currentState: Record<string, unknown>;
      currentSurface: PersistedSurfaceDTO;
    }
  | {
      status: 'updated';
      revision: number;
      state: Record<string, unknown>;
      surface: PersistedSurfaceDTO;
    };

/**
 * Optimistic revision-checked state patch (`WHERE session_id = $1 AND surface_id = $2 AND revision = $3`).
 * Returns current server revision & state on 409 conflict so client 3-way merge can resolve cleanly.
 */
export async function patchProductionSurfaceWithRevision(params: {
  sessionId: string;
  surfaceId: string;
  expectedRevision: number;
  expectedAuthoredContentSha256?: string | null;
  computeNext: (current: ProductionSurfaceRowInternal) => {
    nextCreateSurfaceMessage: Record<string, unknown>;
    nextState: Record<string, unknown>;
  };
  activateStageTab?: boolean;
}): Promise<PatchSurfaceStateResult> {
  const now = getServerClock().now();

  return withTransaction(async (client) => {
    const lockRes = await client.query<RawSurfaceRow>(
      `SELECT session_id, surface_id, placement, widget_kind, title,
              public_snapshot_json, state_json, revision,
              is_active_stage_tab, display_order, asset_id, authored_content_sha256,
              beat_index, beat_id,
              created_at, updated_at
         FROM surfaces
        WHERE session_id = $1 AND surface_id = $2
        FOR UPDATE`,
      [params.sessionId, params.surfaceId]
    );

    if (lockRes.rows.length === 0) {
      return { status: 'not_found' };
    }

    const currentInternal = mapInternalRow(lockRes.rows[0]);
    const currentDto = toPublicProductionSurfaceDto(currentInternal);

    if (
      currentInternal.revision !== params.expectedRevision ||
      (params.expectedAuthoredContentSha256 !== undefined &&
        currentInternal.authoredContentSha256 !== params.expectedAuthoredContentSha256)
    ) {
      return {
        status: 'conflict',
        currentRevision: currentInternal.revision,
        currentState: currentDto.state ?? extractSurfaceState(currentDto.createSurfaceMessage),
        currentSurface: currentDto,
      };
    }

    const { nextCreateSurfaceMessage, nextState } = params.computeNext(currentInternal);
    const allowGradedFeedbackSlice = currentInternal.widgetKind === 'concept_check';
    assertZeroSecretsSerialized(nextCreateSurfaceMessage, 'patchSurfaceState.snapshot', {
      allowGradedFeedbackSlice,
    });
    assertZeroSecretsSerialized(nextState, 'patchSurfaceState.state', {
      allowGradedFeedbackSlice,
    });
    validateA2uiMessages([nextCreateSurfaceMessage]);

    const activateTab = Boolean(params.activateStageTab && currentInternal.placement === 'stage');
    if (activateTab) {
      await client.query(
        `UPDATE surfaces
            SET is_active_stage_tab = FALSE
          WHERE session_id = $1
            AND placement = 'stage'
            AND surface_id <> $2
            AND is_active_stage_tab = TRUE`,
        [params.sessionId, params.surfaceId]
      );
    }

    const updateRes = await client.query<RawSurfaceRow>(
      `UPDATE surfaces
          SET public_snapshot_json = $4,
              state_json = $5,
              revision = revision + 1,
              is_active_stage_tab = CASE
                WHEN $6::boolean THEN TRUE
                ELSE is_active_stage_tab
              END,
              updated_at = $7
        WHERE session_id = $1
          AND surface_id = $2
          AND revision = $3
        RETURNING session_id, surface_id, placement, widget_kind, title,
                  public_snapshot_json, state_json, revision,
                  is_active_stage_tab, display_order, asset_id, authored_content_sha256,
                  beat_index, beat_id,
                  created_at, updated_at`,
      [
        params.sessionId,
        params.surfaceId,
        params.expectedRevision,
        JSON.stringify(nextCreateSurfaceMessage),
        JSON.stringify(nextState),
        activateTab,
        now,
      ]
    );

    if (updateRes.rows.length === 0) {
      return {
        status: 'conflict',
        currentRevision: currentInternal.revision,
        currentState: currentDto.state ?? extractSurfaceState(currentDto.createSurfaceMessage),
        currentSurface: currentDto,
      };
    }

    const updatedDto = toPublicProductionSurfaceDto(updateRes.rows[0]);
    return {
      status: 'updated',
      revision: updatedDto.revision,
      state: updatedDto.state ?? extractSurfaceState(updatedDto.createSurfaceMessage),
      surface: updatedDto,
    };
  });
}

// ============================================================================
// Atomic Idempotent Checkpoint RPCs (`surfaces` + `submissions`)
// ============================================================================

export type AtomicSurfaceRpcResult =
  | { kind: 'active_assessment_lock_check_required' }
  | { kind: 'session_not_found' }
  | { kind: 'ownership_unavailable' }
  | { kind: 'not_found'; error: string }
  | { kind: 'stale_surface_conflict'; currentSurface: PersistedSurfaceDTO }
  | { kind: 'payload_mismatch'; submissionId: string; surfaceId: string }
  | {
      kind: 'replay';
      response: RpcResponse;
      logicalTurnId: string | null;
      sessionKind: 'lesson' | 'debrief' | 'recall';
      lessonId: string | null;
      assetId: string | null;
      beatId: string | null;
      contentReleaseId: string | null;
    }
  | {
      kind: 'executed';
      response: RpcResponse;
      sessionKind: 'lesson' | 'debrief' | 'recall';
      lessonId: string | null;
      assetId: string | null;
      beatId: string | null;
      contentReleaseId: string | null;
    };

interface RawOptimisticSurfaceRpcRow {
  has_active_attempt: boolean;
  owned_session_id: string | null;
  owned_session_kind: 'lesson' | 'debrief' | 'recall' | null;
  owned_session_lesson_id: string | null;
  owned_session_attempt_id: string | null;
  owned_session_release_id: string | null;
  owned_session_exam_id: string | null;
  session_id: string | null;
  surface_id: string | null;
  placement: SurfacePlacement | null;
  widget_kind: WidgetKind | null;
  title: string | null;
  public_snapshot_json: string | null;
  state_json: string | null;
  revision: number | null;
  is_active_stage_tab: boolean | null;
  display_order: number | null;
  server_secrets_json: string | null;
  asset_id: string | null;
  authored_content_sha256: string | null;
  beat_index: number | null;
  beat_id: string | null;
  created_at: Date | string | null;
  updated_at: Date | string | null;
  sub_request_hash: string | null;
  sub_response_json: string | null;
  sub_logical_turn_id: string | null;
}

interface RawLockedSurfaceRpcRow {
  has_active_attempt: boolean;
  owned_session_id: string | null;
  owned_session_kind: 'lesson' | 'debrief' | 'recall' | null;
  owned_session_lesson_id: string | null;
  owned_session_release_id: string | null;
  session_id: string | null;
  surface_id: string | null;
  placement: SurfacePlacement | null;
  widget_kind: WidgetKind | null;
  title: string | null;
  public_snapshot_json: string | null;
  state_json: string | null;
  revision: number | null;
  is_active_stage_tab: boolean | null;
  display_order: number | null;
  server_secrets_json: string | null;
  asset_id: string | null;
  authored_content_sha256: string | null;
  beat_index: number | null;
  beat_id: string | null;
  created_at: Date | string | null;
  updated_at: Date | string | null;
}

function isPgUniqueViolation(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === '23505'
  );
}

function resolveSubmissionHit(params: {
  existingRequestHash: string;
  existingResponseJson: string;
  existingLogicalTurnId: string | null;
  requestHash: string;
  submissionId: string;
  surfaceId: string;
  startedAtMs: number;
  sessionKind: 'lesson' | 'debrief' | 'recall';
  lessonId: string | null;
  assetId: string | null;
  beatId: string | null;
  contentReleaseId: string | null;
}): AtomicSurfaceRpcResult {
  if (params.existingRequestHash !== params.requestHash) {
    return {
      kind: 'payload_mismatch',
      submissionId: params.submissionId,
      surfaceId: params.surfaceId,
    };
  }
  const saved = JSON.parse(params.existingResponseJson) as RpcResponse;
  return {
    kind: 'replay',
    logicalTurnId: params.existingLogicalTurnId,
    sessionKind: params.sessionKind,
    lessonId: params.lessonId,
    assetId: params.assetId,
    beatId: params.beatId,
    contentReleaseId: params.contentReleaseId,
    response: {
      ...saved,
      idempotentReplay: true,
      logicalTurnId: params.existingLogicalTurnId,
      rpcMs: Math.max(0, Math.round(performance.now() - params.startedAtMs)),
    },
  };
}

function buildValidatedSurfaceRpcCommit(params: {
  surfaceInternal: ProductionSurfaceRowInternal;
  submissionId: string;
  surfaceId: string;
  fn: RpcFn;
  startedAtMs: number;
  now: Date;
  execute: (surface: ProductionSurfaceRowInternal) => {
    result: RpcResponse['result'];
    nextCreateSurfaceMessage: Record<string, unknown>;
    nextState: Record<string, unknown>;
  };
}): {
  serializedSnapshot: string;
  serializedState: string;
  responsePayload: RpcResponse;
  serializedResponsePayload: string;
} {
  const { result, nextCreateSurfaceMessage, nextState } = params.execute(
    params.surfaceInternal
  );

  const allowGradedFeedbackSlice = params.surfaceInternal.widgetKind === 'concept_check';
  assertZeroSecretsSerialized(nextCreateSurfaceMessage, 'executeAtomicSurfaceRpc.snapshot', {
    allowGradedFeedbackSlice,
  });
  assertZeroSecretsSerialized(nextState, 'executeAtomicSurfaceRpc.state', {
    allowGradedFeedbackSlice,
  });
  validateA2uiMessages([nextCreateSurfaceMessage]);

  const serializedSnapshot = JSON.stringify(nextCreateSurfaceMessage);
  const serializedState = JSON.stringify(nextState);
  const nextRevision = params.surfaceInternal.revision + 1;

  const updatedDto = toPublicProductionSurfaceDto({
    ...params.surfaceInternal,
    publicSnapshot: safeParseObject(serializedSnapshot),
    state: safeParseObject(serializedState),
    revision: nextRevision,
    updatedAt: params.now.toISOString(),
  });
  const rpcMs = Math.max(0, Math.round(performance.now() - params.startedAtMs));

  const responsePayload: RpcResponse = {
    ok: true,
    idempotentReplay: false,
    rpcMs,
    submissionId: params.submissionId,
    surfaceId: params.surfaceId,
    fn: params.fn,
    revision: updatedDto.revision,
    logicalTurnId: null,
    result,
    surface: updatedDto,
  };

  return {
    serializedSnapshot,
    serializedState,
    responsePayload,
    serializedResponsePayload: JSON.stringify(responsePayload),
  };
}

async function executeSerializedSurfaceRpcFallback(params: {
  sessionId: string;
  learnerId: string;
  surfaceId: string;
  submissionId: string;
  fn: RpcFn;
  args: Record<string, unknown>;
  requestHash: string;
  startedAtMs: number;
  now: Date;
  allowedLessonId?: string;
  expectedAuthoredContentSha256?: string | null;
  expectedContentReleaseId?: string | null;
  touchLessonLastWorkedAt?: boolean;
  lessonWorkExamCode?: ExamCode;
  execute: (surface: ProductionSurfaceRowInternal) => {
    result: RpcResponse['result'];
    nextCreateSurfaceMessage: Record<string, unknown>;
    nextState: Record<string, unknown>;
  };
}): Promise<AtomicSurfaceRpcResult> {
  let sessionMeta: {
    sessionKind: 'lesson' | 'debrief' | 'recall';
    lessonId: string | null;
    assetId: string | null;
    beatId: string | null;
    contentReleaseId: string | null;
  } = {
    sessionKind: 'lesson',
    lessonId: null,
    assetId: null,
    beatId: null,
    contentReleaseId: null,
  };
  try {
    return await withTransaction<AtomicSurfaceRpcResult>(async (client) => {
      const surfaceRes = await client.query<RawLockedSurfaceRpcRow>(
        `WITH active_lock AS (
           SELECT EXISTS (
             SELECT 1
               FROM attempts
              WHERE learner_id = $2
                AND status = 'in_progress'
           ) AS has_active_attempt
         )
         SELECT
           active_lock.has_active_attempt,
           owned_session.id AS owned_session_id,
           owned_session.session_kind AS owned_session_kind,
           owned_session.lesson_id AS owned_session_lesson_id,
           owned_session.pinned_content_release_id AS owned_session_release_id,
           locked_surface.session_id,
           locked_surface.surface_id,
           locked_surface.placement,
           locked_surface.widget_kind,
           locked_surface.title,
           locked_surface.public_snapshot_json,
           locked_surface.state_json,
           locked_surface.revision,
           locked_surface.is_active_stage_tab,
           locked_surface.display_order,
           locked_surface.server_secrets_json,
           locked_surface.asset_id,
           locked_surface.authored_content_sha256,
           locked_surface.beat_index,
           locked_surface.beat_id,
           locked_surface.created_at,
           locked_surface.updated_at
         FROM active_lock
         LEFT JOIN tutor_sessions AS owned_session
           ON NOT active_lock.has_active_attempt
          AND owned_session.id = $1
          AND owned_session.learner_id = $2
          AND ($4::text IS NULL OR (owned_session.session_kind = 'lesson' AND owned_session.lesson_id = $4))
         LEFT JOIN LATERAL (
           SELECT session_id, surface_id, placement, widget_kind, title,
                  public_snapshot_json, state_json, revision,
                  is_active_stage_tab, display_order, server_secrets_json,
                  asset_id, authored_content_sha256, beat_index, beat_id,
                  created_at, updated_at
             FROM surfaces
            WHERE session_id = owned_session.id
              AND surface_id = $3
            FOR UPDATE
         ) AS locked_surface ON TRUE`,
        [params.sessionId, params.learnerId, params.surfaceId, params.allowedLessonId ?? null]
      );

      const [surfaceRow] = surfaceRes.rows;
      if (!surfaceRow || surfaceRow.has_active_attempt) {
        return { kind: 'active_assessment_lock_check_required' };
      }
      if (surfaceRow.owned_session_id === null) {
        return { kind: 'session_not_found' };
      }
      if (surfaceRow.surface_id === null) {
        return { kind: 'not_found', error: `Surface "${params.surfaceId}" not found` };
      }

      sessionMeta = {
        sessionKind: surfaceRow.owned_session_kind ?? 'lesson',
        lessonId: surfaceRow.owned_session_lesson_id ?? null,
        assetId: surfaceRow.asset_id ?? null,
        beatId: surfaceRow.beat_id ?? null,
        contentReleaseId: surfaceRow.owned_session_release_id ?? null,
      };

      // Read separately after locking so a waiting RPC sees the prior holder's committed receipt.
      const existingSubRes = await client.query<RawSubmissionRow>(
        `SELECT session_id, submission_id, surface_id, fn, request_hash,
                response_json, resulting_revision, logical_turn_id, created_at
           FROM submissions
          WHERE session_id = $1 AND submission_id = $2
          LIMIT 1`,
        [params.sessionId, params.submissionId]
      );

      if (existingSubRes.rows.length > 0) {
        const existing = existingSubRes.rows[0];
        return resolveSubmissionHit({
          existingRequestHash: existing.request_hash,
          existingResponseJson: existing.response_json,
          existingLogicalTurnId: existing.logical_turn_id,
          requestHash: params.requestHash,
          submissionId: params.submissionId,
          surfaceId: params.surfaceId,
          startedAtMs: params.startedAtMs,
          ...sessionMeta,
        });
      }

      const surfaceInternal = mapInternalRow(surfaceRow as unknown as RawSurfaceRow);
      if (
        (params.expectedAuthoredContentSha256 !== undefined &&
          surfaceInternal.authoredContentSha256 !== params.expectedAuthoredContentSha256) ||
        (params.expectedContentReleaseId &&
          surfaceRow.owned_session_release_id !== params.expectedContentReleaseId)
      ) {
        return {
          kind: 'stale_surface_conflict',
          currentSurface: toPublicProductionSurfaceDto(surfaceInternal),
        };
      }
      const prepared = buildValidatedSurfaceRpcCommit({
        surfaceInternal,
        submissionId: params.submissionId,
        surfaceId: params.surfaceId,
        fn: params.fn,
        startedAtMs: params.startedAtMs,
        now: params.now,
        execute: params.execute,
      });

      const shouldTouchLastWorkedAt = Boolean(
        params.touchLessonLastWorkedAt &&
          sessionMeta.sessionKind === 'lesson' &&
          sessionMeta.lessonId
      );
      const lessonWorkExamCode: ExamCode = params.lessonWorkExamCode ?? 'ccar-f';
      const nowIso = params.now.toISOString();
      const writeRes = await client.query<{ resulting_revision: number }>(
        `WITH updated_surface AS (
           UPDATE surfaces
              SET public_snapshot_json = $3,
                  state_json = $4,
                  revision = revision + 1,
                  updated_at = $5
            WHERE session_id = $1
              AND surface_id = $2
              AND NOT EXISTS (
                SELECT 1
                  FROM attempts
                 WHERE learner_id = $10
                   AND status = 'in_progress'
              )
           RETURNING session_id, surface_id, revision
         ),
         touched_progress AS (
           UPDATE lesson_progress
              SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
                  updated_at = CASE
                    WHEN $13::text = 'ccar-f' AND status = 'not_started' THEN $5
                    ELSE updated_at
                  END,
                  last_worked_at = CASE
                    WHEN $13::text = 'ccar-f' THEN $5
                    ELSE last_worked_at
                  END,
                  worked_by_exam = CASE
                    WHEN $13::text <> 'ccar-f'
                      THEN worked_by_exam || jsonb_build_object($13::text, to_jsonb($14::text))
                    ELSE worked_by_exam
                  END
            WHERE $11::boolean
              AND learner_id = $10
              AND lesson_id = $12::text
              AND EXISTS (SELECT 1 FROM updated_surface)
         ),
         inserted_submission AS (
           INSERT INTO submissions (
             session_id, submission_id, surface_id, fn, request_hash,
             response_json, resulting_revision, logical_turn_id, created_at
           )
           SELECT
             updated_surface.session_id,
             $6,
             updated_surface.surface_id,
             $7,
             $8,
             $9,
             updated_surface.revision,
             NULL,
             $5
           FROM updated_surface
           RETURNING resulting_revision
         )
         SELECT resulting_revision FROM inserted_submission`,
        [
          params.sessionId,
          params.surfaceId,
          prepared.serializedSnapshot,
          prepared.serializedState,
          params.now,
          params.submissionId,
          params.fn,
          params.requestHash,
          prepared.serializedResponsePayload,
          params.learnerId,
          shouldTouchLastWorkedAt,
          sessionMeta.lessonId,
          lessonWorkExamCode,
          nowIso,
        ]
      );

      if (writeRes.rows.length === 0) {
        return { kind: 'active_assessment_lock_check_required' };
      }

      return {
        kind: 'executed',
        response: {
          ...prepared.responsePayload,
          rpcMs: Math.max(0, Math.round(performance.now() - params.startedAtMs)),
        },
        sessionKind: surfaceRow.owned_session_kind ?? 'lesson',
        lessonId: surfaceRow.owned_session_lesson_id ?? null,
        assetId: surfaceInternal.assetId ?? null,
        beatId: surfaceInternal.beatId ?? null,
        contentReleaseId: surfaceRow.owned_session_release_id ?? null,
      };
    });
  } catch (err) {
    if (!isPgUniqueViolation(err)) {
      throw err;
    }
    const existing = await getProductionSubmission(params.sessionId, params.submissionId);
    if (!existing) {
      throw err;
    }
    return resolveSubmissionHit({
      existingRequestHash: existing.requestHash,
      existingResponseJson: existing.responseJson,
      existingLogicalTurnId: existing.logicalTurnId,
      requestHash: params.requestHash,
      submissionId: params.submissionId,
      surfaceId: params.surfaceId,
      startedAtMs: params.startedAtMs,
      ...sessionMeta,
    });
  }
}

/**
 * Executes a deterministic $0 checkpoint RPC atomically in 2 DB round trips on the
 * uncontended path (1 RTT for replays/409/404/active-lock detection):
 * 1. Single read query checks active assessment lock (preserving 403-before-404),
 *    session ownership, target surface, and any existing `submissions` receipt:
 *    - Active `in_progress` attempt -> returns `active_assessment_lock_check_required`
 *      so caller runs `assertNoActiveAssessmentLock` (including overdue mock lazy-expiry).
 *    - Identical `request_hash` -> replays saved `response_json` (`idempotentReplay: true`)
 *      with ZERO re-execution & ZERO revision bump.
 *    - Different `request_hash` -> rejects with `payload_mismatch` (HTTP 409).
 * 2. Executes the deterministic handler, validates `nextCreateSurfaceMessage`, and commits
 *    `UPDATE surfaces (WHERE revision = expected AND no active attempt AND no duplicate submission)`
 *    + `INSERT INTO submissions` in ONE atomic PostgreSQL CTE statement.
 * 3. On concurrent contention (0 rows committed or cross-surface duplicate submission race),
 *    falls back cleanly to a serialized `SELECT ... FOR UPDATE` transaction.
 */
export async function executeAtomicSurfaceRpc(params: {
  sessionId: string;
  learnerId: string;
  surfaceId: string;
  submissionId: string;
  fn: RpcFn;
  args: Record<string, unknown>;
  startedAtMs: number;
  allowedLessonId?: string;
  expectedAuthoredContentSha256?: string | null;
  expectedContentReleaseId?: string | null;
  /** When true (conflict-safe config validation), evaluates without mutating `surfaces` or `submissions`. */
  dryRun?: boolean;
  /** When true, atomically updates Lesson work recency (`last_worked_at` or `worked_by_exam`) for unlocked Lesson mutations. */
  touchLessonLastWorkedAt?: boolean;
  /** Returns the resolved open exam code for Lesson work recency (read after `verifySessionVisibility`). */
  resolveLessonWorkExamCode?: () => ExamCode;
  /** Optional exam-visibility verifier invoked after active-lock & ownership checks and before any replay or write. */
  verifySessionVisibility?: (session: {
    sessionKind: 'lesson' | 'debrief' | 'recall';
    lessonId: string | null;
    attemptId: string | null;
    pinnedContentReleaseId: string | null;
    pinnedExamId: string | null;
  }) => Promise<boolean>;
  execute: (surface: ProductionSurfaceRowInternal) => {
    result: RpcResponse['result'];
    nextCreateSurfaceMessage: Record<string, unknown>;
    nextState: Record<string, unknown>;
  };
}): Promise<AtomicSurfaceRpcResult> {
  const now = getServerClock().now();
  let ownershipChecked = false;

  try {
    // 1. Optimistic 1-RTT probe: active-assessment lock, session ownership, surface, and
    //    existing submission receipt. `active_lock` always yields 1 row so 403 assessment
    //    lock precedence is preserved even when the session or surface does not exist.
    const probeRes = await dbQuery<RawOptimisticSurfaceRpcRow>(
      `WITH active_lock AS (
         SELECT EXISTS (
           SELECT 1
             FROM attempts
            WHERE learner_id = $2
              AND status = 'in_progress'
         ) AS has_active_attempt
       )
       SELECT
         active_lock.has_active_attempt,
         owned_session.id AS owned_session_id,
         owned_session.session_kind AS owned_session_kind,
         owned_session.lesson_id AS owned_session_lesson_id,
         owned_session.attempt_id AS owned_session_attempt_id,
         owned_session.pinned_content_release_id AS owned_session_release_id,
         cr.exam_id AS owned_session_exam_id,
         s.session_id,
         s.surface_id,
         s.placement,
         s.widget_kind,
         s.title,
         s.public_snapshot_json,
         s.state_json,
         s.revision,
         s.is_active_stage_tab,
         s.display_order,
         s.server_secrets_json,
         s.asset_id,
         s.authored_content_sha256,
         s.beat_index,
         s.beat_id,
         s.created_at,
         s.updated_at,
         sub.request_hash AS sub_request_hash,
         sub.response_json AS sub_response_json,
         sub.logical_turn_id AS sub_logical_turn_id
       FROM active_lock
       LEFT JOIN tutor_sessions AS owned_session
         ON NOT active_lock.has_active_attempt
        AND owned_session.id = $1
        AND owned_session.learner_id = $2
        AND ($5::text IS NULL OR (owned_session.session_kind = 'lesson' AND owned_session.lesson_id = $5))
       LEFT JOIN content_releases AS cr
         ON cr.id = owned_session.pinned_content_release_id
       LEFT JOIN surfaces AS s
         ON s.session_id = owned_session.id
        AND s.surface_id = $3
       LEFT JOIN submissions AS sub
         ON sub.session_id = owned_session.id
        AND sub.submission_id = $4`,
      [
        params.sessionId,
        params.learnerId,
        params.surfaceId,
        params.submissionId,
        params.allowedLessonId ?? null,
      ]
    );
    ownershipChecked = true;

    const [probeRow] = probeRes.rows;
    if (!probeRow || probeRow.has_active_attempt) {
      return { kind: 'active_assessment_lock_check_required' };
    }
    if (probeRow.owned_session_id === null) {
      return { kind: 'session_not_found' };
    }
    if (params.verifySessionVisibility) {
      const visible = await params.verifySessionVisibility({
        sessionKind: probeRow.owned_session_kind ?? 'lesson',
        lessonId: probeRow.owned_session_lesson_id ?? null,
        attemptId: probeRow.owned_session_attempt_id ?? null,
        pinnedContentReleaseId: probeRow.owned_session_release_id ?? null,
        pinnedExamId: probeRow.owned_session_exam_id ?? null,
      });
      if (!visible) {
        return { kind: 'session_not_found' };
      }
    }
    if (probeRow.surface_id === null) {
      return { kind: 'not_found', error: `Surface "${params.surfaceId}" not found` };
    }

    const requestHash = computeRpcRequestHash({
      surfaceId: params.surfaceId,
      fn: params.fn,
      args: params.args,
    });

    if (probeRow.sub_request_hash !== null && probeRow.sub_response_json !== null) {
      return resolveSubmissionHit({
        existingRequestHash: probeRow.sub_request_hash,
        existingResponseJson: probeRow.sub_response_json,
        existingLogicalTurnId: probeRow.sub_logical_turn_id,
        requestHash,
        submissionId: params.submissionId,
        surfaceId: params.surfaceId,
        startedAtMs: params.startedAtMs,
        sessionKind: probeRow.owned_session_kind ?? 'lesson',
        lessonId: probeRow.owned_session_lesson_id ?? null,
        assetId: probeRow.asset_id ?? null,
        beatId: probeRow.beat_id ?? null,
        contentReleaseId: probeRow.owned_session_release_id ?? null,
      });
    }

    const surfaceInternal = mapInternalRow(probeRow as unknown as RawSurfaceRow);
    if (
      (params.expectedAuthoredContentSha256 !== undefined &&
        surfaceInternal.authoredContentSha256 !== params.expectedAuthoredContentSha256) ||
      (params.expectedContentReleaseId &&
        probeRow.owned_session_release_id !== params.expectedContentReleaseId)
    ) {
      return {
        kind: 'stale_surface_conflict',
        currentSurface: toPublicProductionSurfaceDto(surfaceInternal),
      };
    }
    if (params.dryRun && params.fn === 'validateConfig') {
      const execOut = params.execute(surfaceInternal);
      const safeResult = redactSecretsDeep(execOut.result, {
        allowGradedFeedbackSlice: false,
      });
      return {
        kind: 'executed',
        response: {
          ok: true,
          surfaceId: params.surfaceId,
          revision: surfaceInternal.revision,
          result: safeResult,
          surface: toPublicProductionSurfaceDto(surfaceInternal),
          idempotentReplay: false,
          rpcMs: Math.max(0, Math.round(performance.now() - params.startedAtMs)),
        },
        sessionKind: probeRow.owned_session_kind ?? 'lesson',
        lessonId: probeRow.owned_session_lesson_id ?? null,
        assetId: surfaceInternal.assetId ?? null,
        beatId: surfaceInternal.beatId ?? null,
        contentReleaseId: probeRow.owned_session_release_id ?? null,
      };
    }

    const prepared = buildValidatedSurfaceRpcCommit({
      surfaceInternal,
      submissionId: params.submissionId,
      surfaceId: params.surfaceId,
      fn: params.fn,
      startedAtMs: params.startedAtMs,
      now,
      execute: params.execute,
    });

    // 2. Single-statement atomic CAS UPDATE + optional exam-scoped recency touch + INSERT CTE (1 RTT, no BEGIN/COMMIT).
    const shouldTouchLastWorkedAt = Boolean(
      params.touchLessonLastWorkedAt &&
        (probeRow.owned_session_kind ?? 'lesson') === 'lesson' &&
        probeRow.owned_session_lesson_id
    );
    const lessonWorkExamCode: ExamCode = params.resolveLessonWorkExamCode?.() ?? 'ccar-f';
    const nowIso = now.toISOString();
    try {
      const writeRes = await dbQuery<{ resulting_revision: number }>(
        `WITH updated_surface AS (
           UPDATE surfaces
              SET public_snapshot_json = $4,
                  state_json = $5,
                  revision = revision + 1,
                  updated_at = $6
            WHERE session_id = $1
              AND surface_id = $2
              AND revision = $3
              AND NOT EXISTS (
                SELECT 1
                  FROM attempts
                 WHERE learner_id = $7
                   AND status = 'in_progress'
              )
              AND NOT EXISTS (
                SELECT 1
                  FROM submissions
                 WHERE session_id = $1
                   AND submission_id = $8
              )
              AND ($12::text IS NULL OR EXISTS (
                SELECT 1
                  FROM tutor_sessions ts
                 WHERE ts.id = $1
                   AND ts.pinned_content_release_id = $12
              ))
              AND (NOT $13::boolean OR authored_content_sha256 IS NOT DISTINCT FROM $14::text)
           RETURNING session_id, surface_id, revision
         ),
         touched_progress AS (
           UPDATE lesson_progress
              SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
                  updated_at = CASE
                    WHEN $17::text = 'ccar-f' AND status = 'not_started' THEN $6
                    ELSE updated_at
                  END,
                  last_worked_at = CASE
                    WHEN $17::text = 'ccar-f' THEN $6
                    ELSE last_worked_at
                  END,
                  worked_by_exam = CASE
                    WHEN $17::text <> 'ccar-f'
                      THEN worked_by_exam || jsonb_build_object($17::text, to_jsonb($18::text))
                    ELSE worked_by_exam
                  END
            WHERE $15::boolean
              AND learner_id = $7
              AND lesson_id = $16::text
              AND EXISTS (SELECT 1 FROM updated_surface)
         ),
         inserted_submission AS (
           INSERT INTO submissions (
             session_id, submission_id, surface_id, fn, request_hash,
             response_json, resulting_revision, logical_turn_id, created_at
           )
           SELECT
             updated_surface.session_id,
             $8,
             updated_surface.surface_id,
             $9,
             $10,
             $11,
             updated_surface.revision,
             NULL,
             $6
           FROM updated_surface
           RETURNING resulting_revision
         )
         SELECT resulting_revision FROM inserted_submission`,
        [
          params.sessionId,
          params.surfaceId,
          surfaceInternal.revision,
          prepared.serializedSnapshot,
          prepared.serializedState,
          now,
          params.learnerId,
          params.submissionId,
          params.fn,
          requestHash,
          prepared.serializedResponsePayload,
          params.expectedContentReleaseId || null,
          params.expectedAuthoredContentSha256 !== undefined,
          params.expectedAuthoredContentSha256 ?? null,
          shouldTouchLastWorkedAt,
          probeRow.owned_session_lesson_id ?? null,
          lessonWorkExamCode,
          nowIso,
        ]
      );

      if (writeRes.rows.length === 1) {
        return {
          kind: 'executed',
          response: {
            ...prepared.responsePayload,
            rpcMs: Math.max(0, Math.round(performance.now() - params.startedAtMs)),
          },
          sessionKind: probeRow.owned_session_kind ?? 'lesson',
          lessonId: probeRow.owned_session_lesson_id ?? null,
          assetId: surfaceInternal.assetId ?? null,
          beatId: surfaceInternal.beatId ?? null,
          contentReleaseId: probeRow.owned_session_release_id ?? null,
        };
      }
    } catch (err) {
      if (!isPgUniqueViolation(err)) {
        throw err;
      }
      // Cross-surface duplicate submissionId rolled back this single statement;
      // fall through to serialized resolution below.
    }

    // 3. Contended fallback: serialize on the target surface row (`FOR UPDATE`).
    return await executeSerializedSurfaceRpcFallback({
      ...params,
      touchLessonLastWorkedAt: params.touchLessonLastWorkedAt,
      lessonWorkExamCode,
      requestHash,
      now,
    });
  } catch (err) {
    if (!ownershipChecked && isNeonOutageError(err)) {
      return { kind: 'ownership_unavailable' };
    }
    throw err;
  }
}

export async function getProductionSubmission(
  sessionId: string,
  submissionId: string
): Promise<ProductionSubmissionRow | null> {
  const res = await dbQuery<RawSubmissionRow>(
    `SELECT session_id, submission_id, surface_id, fn, request_hash,
            response_json, resulting_revision, logical_turn_id, created_at
       FROM submissions
      WHERE session_id = $1 AND submission_id = $2
      LIMIT 1`,
    [sessionId, submissionId]
  );
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    sessionId: r.session_id,
    submissionId: r.submission_id,
    surfaceId: r.surface_id,
    fn: r.fn,
    requestHash: r.request_hash,
    responseJson: r.response_json,
    resultingRevision: Number(r.resulting_revision),
    logicalTurnId: r.logical_turn_id,
    createdAt: toIso(r.created_at),
  };
}

/**
 * Atomically associates a committed submission with at most ONE logical Tutor turn ID.
 * - If unlinked: binds `logical_turn_id` and returns `{ ok: true, logicalTurnId }`.
 * - If already linked to the SAME `logicalTurnId`: returns `{ ok: true, logicalTurnId }`
 *   so retrying an incomplete/empty Tutor reply reuses the same logical turn without re-running the RPC!
 * - If linked to a DIFFERENT `logicalTurnId` (or if `logicalTurnId` is already linked to another submission):
 *   returns `{ ok: false, existingLogicalTurnId }`.
 */
export async function linkSubmissionToLogicalTurn(params: {
  sessionId: string;
  submissionId: string;
  logicalTurnId: string;
}): Promise<
  | { ok: true; logicalTurnId: string; found: boolean }
  | { ok: false; reason: 'SUBMISSION_ALREADY_LINKED' | 'LOGICAL_TURN_ALREADY_LINKED'; existingLogicalTurnId?: string }
> {
  return withTransaction(async (client) => {
    const subRes = await client.query<{ logical_turn_id: string | null }>(
      `SELECT logical_turn_id
         FROM submissions
        WHERE session_id = $1 AND submission_id = $2
        FOR UPDATE`,
      [params.sessionId, params.submissionId]
    );

    if (subRes.rows.length === 0) {
      return { ok: true, logicalTurnId: params.logicalTurnId, found: false };
    }

    const existingTurn = subRes.rows[0].logical_turn_id;
    if (existingTurn) {
      if (existingTurn === params.logicalTurnId) {
        return { ok: true, logicalTurnId: existingTurn, found: true };
      }
      return {
        ok: false,
        reason: 'SUBMISSION_ALREADY_LINKED',
        existingLogicalTurnId: existingTurn,
      };
    }

    const dupTurnRes = await client.query<{ submission_id: string }>(
      `SELECT submission_id
         FROM submissions
        WHERE session_id = $1 AND logical_turn_id = $2
        LIMIT 1`,
      [params.sessionId, params.logicalTurnId]
    );
    if (dupTurnRes.rows.length > 0 && dupTurnRes.rows[0].submission_id !== params.submissionId) {
      return {
        ok: false,
        reason: 'LOGICAL_TURN_ALREADY_LINKED',
      };
    }

    await client.query('SAVEPOINT sp_link_submission');
    try {
      await client.query(
        `UPDATE submissions
            SET logical_turn_id = $3
          WHERE session_id = $1 AND submission_id = $2 AND logical_turn_id IS NULL`,
        [params.sessionId, params.submissionId, params.logicalTurnId]
      );
      await client.query('RELEASE SAVEPOINT sp_link_submission');
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        await client.query('ROLLBACK TO SAVEPOINT sp_link_submission');
        await client.query('RELEASE SAVEPOINT sp_link_submission');
        return {
          ok: false,
          reason: 'LOGICAL_TURN_ALREADY_LINKED',
        };
      }
      throw err;
    }

    return { ok: true, logicalTurnId: params.logicalTurnId, found: true };
  });
}

/**
 * Clears validation results, line marks, and Reference diff on every `config_inspector`
 * surface belonging to `sessionId` inside an active transaction (e.g. when changing Steps),
 * preserving all learner drafts (`draftFiles`) and `notes`. When arriving at a later Step
 * of an exercise or after the Learner has already edited a file, also switches off the
 * Finished example tab onto the Learner's last open file (or their first file).
 */
export async function clearConfigInspectorValidationInTx(
  client: PoolClient,
  params: {
    sessionId: string;
    now: Date;
    nextBeatIndex?: number;
    firstBeatIndexByAssetId?: Record<string, number>;
  }
): Promise<number> {
  const res = await client.query<{
    surface_id: string;
    asset_id: string | null;
    public_snapshot_json: string;
  }>(
    `SELECT surface_id, asset_id, public_snapshot_json
       FROM surfaces
      WHERE session_id = $1
        AND widget_kind = 'config_inspector'
      FOR UPDATE`,
    [params.sessionId]
  );

  let updatedCount = 0;
  for (const row of res.rows) {
    const snapshot = safeParseObject(row.public_snapshot_json);
    const cfgState = extractSurfaceState(snapshot);
    const firstBeatIndex =
      row.asset_id && params.firstBeatIndexByAssetId
        ? params.firstBeatIndexByAssetId[row.asset_id]
        : undefined;
    const isLaterStep =
      typeof params.nextBeatIndex === 'number' &&
      typeof firstBeatIndex === 'number' &&
      params.nextBeatIndex > firstBeatIndex;
    const hasEdited = hasEditedConfigInspectorFiles(cfgState);

    const cleared = clearConfigInspectorValidationState(snapshot, {
      switchAwayFromFinishedExample: isLaterStep || hasEdited,
    });
    if (!cleared.changed) continue;
    assertZeroSecretsSerialized(cleared.nextCreateSurfaceMessage, 'clearConfigInspectorValidationInTx');
    await client.query(
      `UPDATE surfaces
          SET public_snapshot_json = $3,
              state_json = $4,
              revision = revision + 1,
              updated_at = $5
        WHERE session_id = $1 AND surface_id = $2`,
      [
        params.sessionId,
        row.surface_id,
        JSON.stringify(cleared.nextCreateSurfaceMessage),
        JSON.stringify(cleared.nextState),
        params.now,
      ]
    );
    updatedCount += 1;
  }
  return updatedCount;
}
