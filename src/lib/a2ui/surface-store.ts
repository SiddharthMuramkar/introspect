import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  PersistedSurfaceDTO,
  RpcFn,
  RpcResponse,
  SurfacePlacement,
  SurfaceSummaryDTO,
  WidgetKind,
} from '@/lib/contracts';
import { dbQuery, withTransaction } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { getServerClock } from '@/lib/testing/adapters';
import { CCAF_CATALOG_ID } from './ccaf-catalog-shared';
import {
  assertZeroSecretsSerialized,
  redactSecretsDeep,
} from './redaction';
import { extractSurfaceState, validateA2uiMessages } from './server-compiler';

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
  const safeSnapshot = redactSecretsDeep(internal.publicSnapshot, {
    allowGradedFeedbackSlice,
  });
  const safeState = redactSecretsDeep(internal.state, {
    allowGradedFeedbackSlice,
  });

  const cs = safeSnapshot.createSurface as Record<string, unknown> | undefined;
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
            is_active_stage_tab, display_order, created_at, updated_at
       FROM surfaces
      WHERE session_id = $1
      ORDER BY display_order ASC, created_at ASC, surface_id ASC`,
    [sessionId]
  );
  return res.rows.map(toPublicProductionSurfaceDto);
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
 * Upserts a validated public A2UI surface into `surfaces`, storing `server_secrets_json`
 * strictly separately and updating active Stage tab atomically when `placement === 'stage'`.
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

  const now = getServerClock().now();
  const shouldActivate = params.placement === 'stage' && params.activateStageTab !== false;

  return withTransaction(async (client) => {
    const existingRes = await client.query<{
      display_order: number;
      revision: number;
    }>(
      `SELECT display_order, revision
         FROM surfaces
        WHERE session_id = $1 AND surface_id = $2
        FOR UPDATE`,
      [params.sessionId, params.surfaceId]
    );

    let displayOrder: number;
    if (existingRes.rows.length > 0) {
      displayOrder = Number(existingRes.rows[0].display_order);
    } else {
      const maxRes = await client.query<{ max_order: number | null }>(
        `SELECT MAX(display_order) AS max_order FROM surfaces WHERE session_id = $1`,
        [params.sessionId]
      );
      displayOrder = maxRes.rows[0]?.max_order !== null && maxRes.rows[0]?.max_order !== undefined
        ? Number(maxRes.rows[0].max_order) + 1
        : 0;
    }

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

    const upsertRes = await client.query<RawSurfaceRow>(
      `INSERT INTO surfaces (
         session_id, surface_id, placement, widget_kind, title,
         public_snapshot_json, state_json, revision,
         is_active_stage_tab, display_order, server_secrets_json,
         created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9, $10, $11, $11)
       ON CONFLICT (session_id, surface_id) DO UPDATE
          SET title = EXCLUDED.title,
              public_snapshot_json = EXCLUDED.public_snapshot_json,
              state_json = EXCLUDED.state_json,
              revision = surfaces.revision + 1,
              is_active_stage_tab = CASE
                WHEN $8::boolean THEN TRUE
                ELSE surfaces.is_active_stage_tab
              END,
              server_secrets_json = COALESCE(EXCLUDED.server_secrets_json, surfaces.server_secrets_json),
              updated_at = EXCLUDED.updated_at
       RETURNING session_id, surface_id, placement, widget_kind, title,
                 public_snapshot_json, state_json, revision,
                 is_active_stage_tab, display_order, created_at, updated_at`,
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
        now,
      ]
    );

    return toPublicProductionSurfaceDto(upsertRes.rows[0]);
  });
}

/**
 * Applies an allowlisted Tutor patch directly onto a production surface row,
 * bumping revision cleanly while NEVER touching learner-owned fields or secrets.
 */
export async function updateProductionSurfaceTutorPatch(params: {
  sessionId: string;
  surfaceId: string;
  nextCreateSurfaceMessage: Record<string, unknown>;
  nextState: Record<string, unknown>;
}): Promise<PersistedSurfaceDTO | null> {
  validateA2uiMessages([params.nextCreateSurfaceMessage]);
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
                is_active_stage_tab, display_order, created_at, updated_at`,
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
              is_active_stage_tab, display_order, created_at, updated_at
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

    if (currentInternal.revision !== params.expectedRevision) {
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
                  is_active_stage_tab, display_order, created_at, updated_at`,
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
  | { kind: 'session_not_found' }
  | { kind: 'ownership_unavailable' }
  | { kind: 'not_found'; error: string }
  | { kind: 'payload_mismatch'; submissionId: string; surfaceId: string }
  | { kind: 'replay'; response: RpcResponse; logicalTurnId: string | null }
  | { kind: 'executed'; response: RpcResponse };

/**
 * Executes a deterministic $0 checkpoint RPC atomically under a `FOR UPDATE` row lock
 * on the target surface after checking session ownership in the same query:
 * 1. Checks `submissions` for `(session_id, submission_id)`:
 *    - Identical `request_hash` -> replays saved `response_json` (`idempotentReplay: true`) with ZERO re-execution & ZERO revision bump.
 *    - Different `request_hash` -> rejects with `payload_mismatch` (HTTP 409).
 * 2. Executes the deterministic handler, validates `nextCreateSurfaceMessage` via `RendererState.commit`,
 *    updates `surfaces` (revision + 1), and inserts the receipt into `submissions` in ONE atomic transaction!
 */
export async function executeAtomicSurfaceRpc(params: {
  sessionId: string;
  learnerId: string;
  surfaceId: string;
  submissionId: string;
  fn: RpcFn;
  args: Record<string, unknown>;
  startedAtMs: number;
  execute: (surface: ProductionSurfaceRowInternal) => {
    result: RpcResponse['result'];
    nextCreateSurfaceMessage: Record<string, unknown>;
    nextState: Record<string, unknown>;
  };
}): Promise<AtomicSurfaceRpcResult> {
  const now = getServerClock().now();
  let ownershipChecked = false;

  return withTransaction<AtomicSurfaceRpcResult>(async (client) => {
    // Owned sessions without the requested surface still need a distinct 404.
    const surfaceRes = await client.query<RawSurfaceRow | { surface_id: null }>(
      `SELECT locked_surface.*
         FROM tutor_sessions AS owned_session
         LEFT JOIN LATERAL (
           SELECT session_id, surface_id, placement, widget_kind, title,
                  public_snapshot_json, state_json, revision,
                  is_active_stage_tab, display_order, server_secrets_json,
                  created_at, updated_at
             FROM surfaces
            WHERE session_id = owned_session.id AND surface_id = $3
            FOR UPDATE
         ) AS locked_surface ON TRUE
        WHERE owned_session.id = $1 AND owned_session.learner_id = $2`,
      [params.sessionId, params.learnerId, params.surfaceId]
    );
    ownershipChecked = true;

    const [surfaceRow] = surfaceRes.rows;
    if (!surfaceRow) return { kind: 'session_not_found' };
    const requestHash = computeRpcRequestHash({
      surfaceId: params.surfaceId,
      fn: params.fn,
      args: params.args,
    });
    if (surfaceRow.surface_id === null) {
      return { kind: 'not_found', error: `Surface "${params.surfaceId}" not found` };
    }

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
      if (existing.request_hash !== requestHash) {
        return {
          kind: 'payload_mismatch',
          submissionId: params.submissionId,
          surfaceId: params.surfaceId,
        };
      }
      const saved = JSON.parse(existing.response_json) as RpcResponse;
      return {
        kind: 'replay',
        logicalTurnId: existing.logical_turn_id,
        response: {
          ...saved,
          idempotentReplay: true,
          logicalTurnId: existing.logical_turn_id,
          rpcMs: Math.max(0, Math.round(performance.now() - params.startedAtMs)),
        },
      };
    }

    // 3. Execute deterministic $0 handler & validate snapshot
    const surfaceInternal = mapInternalRow(surfaceRow);
    const { result, nextCreateSurfaceMessage, nextState } = params.execute(surfaceInternal);

    const allowGradedFeedbackSlice = surfaceInternal.widgetKind === 'concept_check';
    assertZeroSecretsSerialized(nextCreateSurfaceMessage, 'executeAtomicSurfaceRpc.snapshot', {
      allowGradedFeedbackSlice,
    });
    assertZeroSecretsSerialized(nextState, 'executeAtomicSurfaceRpc.state', {
      allowGradedFeedbackSlice,
    });
    validateA2uiMessages([nextCreateSurfaceMessage]);

    // 4. Commit updated surface (revision + 1)
    const updatedRes = await client.query<RawSurfaceRow>(
      `UPDATE surfaces
          SET public_snapshot_json = $3,
              state_json = $4,
              revision = revision + 1,
              updated_at = $5
        WHERE session_id = $1 AND surface_id = $2
        RETURNING session_id, surface_id, placement, widget_kind, title,
                  public_snapshot_json, state_json, revision,
                  is_active_stage_tab, display_order, created_at, updated_at`,
      [
        params.sessionId,
        params.surfaceId,
        JSON.stringify(nextCreateSurfaceMessage),
        JSON.stringify(nextState),
        now,
      ]
    );

    const updatedDto = toPublicProductionSurfaceDto(updatedRes.rows[0]);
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

    // 5. Insert checkpoint receipt atomically in the same transaction
    await client.query(
      `INSERT INTO submissions (
         session_id, submission_id, surface_id, fn, request_hash,
         response_json, resulting_revision, logical_turn_id, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8)`,
      [
        params.sessionId,
        params.submissionId,
        params.surfaceId,
        params.fn,
        requestHash,
        JSON.stringify(responsePayload),
        updatedDto.revision,
        now,
      ]
    );

    return {
      kind: 'executed',
      response: responsePayload,
    };
  }).catch((err: unknown) => {
    if (!ownershipChecked && isNeonOutageError(err)) {
      return { kind: 'ownership_unavailable' };
    }
    throw err;
  });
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

    await client.query(
      `UPDATE submissions
          SET logical_turn_id = $3
        WHERE session_id = $1 AND submission_id = $2 AND logical_turn_id IS NULL`,
      [params.sessionId, params.submissionId, params.logicalTurnId]
    );

    return { ok: true, logicalTurnId: params.logicalTurnId, found: true };
  });
}
