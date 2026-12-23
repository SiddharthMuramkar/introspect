import crypto from 'node:crypto';
import type { UIMessage } from 'ai';
import type {
  CitationRecord,
  LessonPhase,
  PersistedSurfaceDTO,
  SurfacePlacement,
  TelemetryEntry,
  WidgetKind,
} from '@/lib/contracts';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { dbQuery, withTransaction } from './pool';

export interface SessionRow {
  id: string;
  learnerId: string;
  lessonId: string;
  phase: LessonPhase;
  activeTurnId: string | null;
  activeTurnStartedAt: string | null;
  /** Stored as TEXT in Postgres (never JSONB) to preserve byte-identical key order for prefix caching */
  messagesJson: string;
  preloadedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SurfaceRowInternal extends PersistedSurfaceDTO {
  sessionId: string;
  serverSecrets: Record<string, unknown> | null;
}

export interface SubmissionRow {
  sessionId: string;
  submissionId: string;
  surfaceId: string;
  kind: string;
  requestJson: string;
  responseJson: string;
  createdAt: string;
}

export interface SessionBundle {
  session: SessionRow;
  messages: UIMessage[];
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  telemetry: TelemetryEntry[];
}

interface RawSessionDbRow {
  id: string;
  learner_id: string;
  lesson_id: string;
  phase: string;
  active_turn_id: string | null;
  active_turn_started_at: Date | string | null;
  messages_json: string;
  preloaded_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RawSurfaceDbRow {
  session_id: string;
  surface_id: string;
  placement: string;
  widget_kind: string;
  catalog_id: string;
  title: string;
  revision: number;
  create_surface_json: string;
  server_secrets_json?: string | null;
}

interface RawCitationDbRow {
  citation_index: number;
  chunk_id: string;
  doc_slug: string;
  section_key: string;
  doc_title: string;
  heading_path: string;
  citation_url: string;
  scope_status: string;
  excerpt: string;
  source_stage: string;
}

interface RawTelemetryDbRow {
  id: string | number;
  event_type: string;
  turn_id: string | null;
  model_id: string | null;
  ttfc_ms: number | null;
  ttfp_ms: number | null;
  total_ms: number | null;
  server_overhead_ms: number | null;
  pinecone_ms: number | null;
  rpc_ms: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cached_tokens: number | null;
  prefix_cache_ratio: number | null;
  widget_valid: boolean | null;
  widget_retried: boolean | null;
  fallback_used: boolean | null;
  traceresponse: string | null;
  region: string | null;
  meta_json: string | null;
  created_at: Date | string;
}

interface RawSubmissionDbRow {
  session_id: string;
  submission_id: string;
  surface_id: string;
  kind: string;
  request_json: string;
  response_json: string;
  created_at: Date | string;
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapSessionRow(row: RawSessionDbRow): SessionRow {
  const validPhases: LessonPhase[] = ['intro', 'simulation', 'concept_check', 'debrief', 'complete'];
  const phase: LessonPhase = validPhases.includes(row.phase as LessonPhase)
    ? (row.phase as LessonPhase)
    : 'intro';
  return {
    id: row.id,
    learnerId: row.learner_id,
    lessonId: row.lesson_id,
    phase,
    activeTurnId: row.active_turn_id,
    activeTurnStartedAt: toIso(row.active_turn_started_at),
    messagesJson: row.messages_json,
    preloadedAt: toIso(row.preloaded_at),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return {};
}

function mapPublicSurfaceRow(row: RawSurfaceDbRow): PersistedSurfaceDTO {
  return {
    surfaceId: row.surface_id,
    placement: row.placement as SurfacePlacement,
    widgetKind: row.widget_kind as WidgetKind,
    catalogId: row.catalog_id,
    title: row.title,
    revision: Number(row.revision),
    createSurfaceMessage: parseJsonObject(row.create_surface_json),
  };
}

function mapInternalSurfaceRow(row: RawSurfaceDbRow): SurfaceRowInternal {
  return {
    ...mapPublicSurfaceRow(row),
    sessionId: row.session_id,
    serverSecrets: row.server_secrets_json ? parseJsonObject(row.server_secrets_json) : null,
  };
}

function mapCitationRow(row: RawCitationDbRow): CitationRecord {
  return {
    index: Number(row.citation_index),
    chunkId: row.chunk_id,
    docSlug: row.doc_slug,
    sectionKey: row.section_key,
    docTitle: row.doc_title,
    headingPath: row.heading_path,
    citationUrl: row.citation_url,
    scopeStatus: row.scope_status,
    excerpt: row.excerpt,
    sourceStage: row.source_stage === 'search_docs' ? 'search_docs' : 'preload',
  };
}

function mapTelemetryRow(row: RawTelemetryDbRow): TelemetryEntry {
  return {
    id: Number(row.id),
    eventType: row.event_type,
    turnId: row.turn_id,
    modelId: row.model_id,
    ttfcMs: row.ttfc_ms,
    ttfpMs: row.ttfp_ms,
    totalMs: row.total_ms,
    serverOverheadMs: row.server_overhead_ms,
    pineconeMs: row.pinecone_ms,
    rpcMs: row.rpc_ms,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    cachedTokens: row.cached_tokens,
    prefixCacheRatio: row.prefix_cache_ratio,
    widgetValid: row.widget_valid,
    widgetRetried: row.widget_retried,
    fallbackUsed: row.fallback_used,
    traceresponse: row.traceresponse,
    region: row.region,
    meta: row.meta_json ? parseJsonObject(row.meta_json) : null,
    createdAt: toIso(row.created_at) ?? undefined,
  };
}

function mapSubmissionRow(row: RawSubmissionDbRow): SubmissionRow {
  return {
    sessionId: row.session_id,
    submissionId: row.submission_id,
    surfaceId: row.surface_id,
    kind: row.kind,
    requestJson: row.request_json,
    responseJson: row.response_json,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  };
}

export function parseSessionMessages(messagesJson: string): UIMessage[] {
  try {
    const parsed = JSON.parse(messagesJson);
    return Array.isArray(parsed) ? (parsed as UIMessage[]) : [];
  } catch {
    return [];
  }
}

export async function createFreshSession(
  learnerId: string,
  lessonId: string
): Promise<SessionRow> {
  const id = `sess_${crypto.randomUUID().replace(/-/g, '')}`;
  const res = await dbQuery<RawSessionDbRow>(
    `INSERT INTO lesson_workspace_sessions (id, learner_id, lesson_id, phase, messages_json)
     VALUES ($1, $2, $3, 'intro', '[]')
     RETURNING id, learner_id, lesson_id, phase, active_turn_id, active_turn_started_at,
               messages_json, preloaded_at, created_at, updated_at`,
    [id, learnerId, lessonId]
  );
  return mapSessionRow(res.rows[0]);
}

export async function getOrCreateActiveSession(
  learnerId: string,
  lessonId: string
): Promise<{ session: SessionRow; isNew: boolean }> {
  const existing = await dbQuery<RawSessionDbRow>(
    `SELECT id, learner_id, lesson_id, phase, active_turn_id, active_turn_started_at,
            messages_json, preloaded_at, created_at, updated_at
       FROM lesson_workspace_sessions
      WHERE learner_id = $1 AND lesson_id = $2
      ORDER BY updated_at DESC
      LIMIT 1`,
    [learnerId, lessonId]
  );
  if (existing.rows.length > 0) {
    return { session: mapSessionRow(existing.rows[0]), isNew: false };
  }
  const session = await createFreshSession(learnerId, lessonId);
  return { session, isNew: true };
}

export async function getSessionForUser(
  sessionId: string,
  learnerId: string
): Promise<SessionRow | null> {
  const res = await dbQuery<RawSessionDbRow>(
    `SELECT id, learner_id, lesson_id, phase, active_turn_id, active_turn_started_at,
            messages_json, preloaded_at, created_at, updated_at
       FROM lesson_workspace_sessions
      WHERE id = $1 AND learner_id = $2
      LIMIT 1`,
    [sessionId, learnerId]
  );
  return res.rows.length > 0 ? mapSessionRow(res.rows[0]) : null;
}

export async function markSessionPreloaded(sessionId: string): Promise<void> {
  await dbQuery(
    `UPDATE lesson_workspace_sessions
        SET preloaded_at = COALESCE(preloaded_at, NOW()),
            updated_at = NOW()
      WHERE id = $1`,
    [sessionId]
  );
}

export async function loadSessionBundle(
  sessionId: string,
  learnerId: string
): Promise<SessionBundle | null> {
  const session = await getSessionForUser(sessionId, learnerId);
  if (!session) return null;

  const [surfacesRes, citationsRes, telemetryRes] = await Promise.all([
    // Explicitly OMIT server_secrets_json from learner-facing queries
    dbQuery<RawSurfaceDbRow>(
      `SELECT session_id, surface_id, placement, widget_kind, catalog_id, title,
              revision, create_surface_json
         FROM lesson_workspace_surfaces
        WHERE session_id = $1
        ORDER BY created_at ASC, surface_id ASC`,
      [sessionId]
    ),
    dbQuery<RawCitationDbRow>(
      `SELECT citation_index, chunk_id, doc_slug, section_key, doc_title, heading_path,
              citation_url, scope_status, excerpt, source_stage
         FROM lesson_workspace_citations
        WHERE session_id = $1
        ORDER BY citation_index ASC`,
      [sessionId]
    ),
    dbQuery<RawTelemetryDbRow>(
      `SELECT id, event_type, turn_id, model_id,
              ttfc_ms, ttfp_ms, total_ms, server_overhead_ms, pinecone_ms, rpc_ms,
              prompt_tokens, completion_tokens, cached_tokens, prefix_cache_ratio,
              widget_valid, widget_retried, fallback_used, traceresponse, region,
              meta_json, created_at
         FROM lesson_workspace_telemetry
        WHERE session_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT 30`,
      [sessionId]
    ),
  ]);

  return {
    session,
    messages: parseSessionMessages(session.messagesJson),
    surfaces: surfacesRes.rows.map(mapPublicSurfaceRow),
    citations: citationsRes.rows.map(mapCitationRow),
    telemetry: telemetryRes.rows.map(mapTelemetryRow),
  };
}

export async function acquireTurnLock(
  sessionId: string,
  learnerId: string,
  turnId: string
): Promise<boolean> {
  const res = await dbQuery<{ id: string }>(
    `UPDATE lesson_workspace_sessions
        SET active_turn_id = $1,
            active_turn_started_at = NOW(),
            updated_at = NOW()
      WHERE id = $2
        AND learner_id = $3
        AND (active_turn_id IS NULL OR active_turn_started_at < NOW() - INTERVAL '90 seconds')
      RETURNING id`,
    [turnId, sessionId, learnerId]
  );
  return res.rows.length === 1;
}

export async function releaseTurnLockAndSaveMessages(
  sessionId: string,
  turnId: string,
  messagesJson: string,
  phase?: LessonPhase
): Promise<void> {
  if (phase) {
    await dbQuery(
      `UPDATE lesson_workspace_sessions
          SET messages_json = $3,
              phase = $4,
              active_turn_id = NULL,
              active_turn_started_at = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND active_turn_id = $2`,
      [sessionId, turnId, messagesJson, phase]
    );
  } else {
    await dbQuery(
      `UPDATE lesson_workspace_sessions
          SET messages_json = $3,
              active_turn_id = NULL,
              active_turn_started_at = NULL,
              updated_at = NOW()
        WHERE id = $1
          AND active_turn_id = $2`,
      [sessionId, turnId, messagesJson]
    );
  }
}

export async function releaseTurnLockOnly(
  sessionId: string,
  turnId: string
): Promise<void> {
  await dbQuery(
    `UPDATE lesson_workspace_sessions
        SET active_turn_id = NULL,
            active_turn_started_at = NULL,
            updated_at = NOW()
      WHERE id = $1
        AND active_turn_id = $2`,
    [sessionId, turnId]
  );
}

export async function upsertSurface(params: {
  sessionId: string;
  surfaceId: string;
  placement: SurfacePlacement;
  widgetKind: WidgetKind;
  catalogId: string;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  serverSecrets?: Record<string, unknown> | null;
}): Promise<PersistedSurfaceDTO> {
  const createSurfaceJson = JSON.stringify(params.createSurfaceMessage);
  const serverSecretsJson =
    params.serverSecrets !== undefined && params.serverSecrets !== null
      ? JSON.stringify(params.serverSecrets)
      : null;

  const res = await dbQuery<RawSurfaceDbRow>(
    `INSERT INTO lesson_workspace_surfaces (
       session_id, surface_id, placement, widget_kind, catalog_id, title,
       revision, create_surface_json, server_secrets_json
     )
     VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8)
     ON CONFLICT (session_id, surface_id) DO UPDATE
        SET placement = EXCLUDED.placement,
            widget_kind = EXCLUDED.widget_kind,
            catalog_id = EXCLUDED.catalog_id,
            title = EXCLUDED.title,
            revision = lesson_workspace_surfaces.revision + 1,
            create_surface_json = EXCLUDED.create_surface_json,
            server_secrets_json = COALESCE(EXCLUDED.server_secrets_json, lesson_workspace_surfaces.server_secrets_json),
            updated_at = NOW()
     RETURNING session_id, surface_id, placement, widget_kind, catalog_id, title,
               revision, create_surface_json`,
    [
      params.sessionId,
      params.surfaceId,
      params.placement,
      params.widgetKind,
      params.catalogId,
      params.title,
      createSurfaceJson,
      serverSecretsJson,
    ]
  );
  return mapPublicSurfaceRow(res.rows[0]);
}

export async function getSurfaceRow(
  sessionId: string,
  surfaceId: string
): Promise<SurfaceRowInternal | null> {
  const res = await dbQuery<RawSurfaceDbRow>(
    `SELECT session_id, surface_id, placement, widget_kind, catalog_id, title,
            revision, create_surface_json, server_secrets_json
       FROM lesson_workspace_surfaces
      WHERE session_id = $1 AND surface_id = $2
      LIMIT 1`,
    [sessionId, surfaceId]
  );
  return res.rows.length > 0 ? mapInternalSurfaceRow(res.rows[0]) : null;
}

export async function listSessionSurfaces(sessionId: string): Promise<PersistedSurfaceDTO[]> {
  const res = await dbQuery<RawSurfaceDbRow>(
    `SELECT session_id, surface_id, placement, widget_kind, catalog_id, title,
            revision, create_surface_json
       FROM lesson_workspace_surfaces
      WHERE session_id = $1
      ORDER BY created_at ASC, surface_id ASC`,
    [sessionId]
  );
  return res.rows.map(mapPublicSurfaceRow);
}

export async function updateSurfaceWithRevision(
  sessionId: string,
  surfaceId: string,
  expectedRevision: number,
  nextCreateSurfaceJson: string
): Promise<
  | { updated: true; revision: number; surface: PersistedSurfaceDTO }
  | { updated: false; currentRow: PersistedSurfaceDTO | null }
> {
  const res = await dbQuery<RawSurfaceDbRow>(
    `UPDATE lesson_workspace_surfaces
        SET revision = revision + 1,
            create_surface_json = $4,
            updated_at = NOW()
      WHERE session_id = $1
        AND surface_id = $2
        AND revision = $3
      RETURNING session_id, surface_id, placement, widget_kind, catalog_id, title,
                revision, create_surface_json`,
    [sessionId, surfaceId, expectedRevision, nextCreateSurfaceJson]
  );

  if (res.rows.length === 1) {
    const surface = mapPublicSurfaceRow(res.rows[0]);
    return { updated: true, revision: surface.revision, surface };
  }

  const currentRes = await dbQuery<RawSurfaceDbRow>(
    `SELECT session_id, surface_id, placement, widget_kind, catalog_id, title,
            revision, create_surface_json
       FROM lesson_workspace_surfaces
      WHERE session_id = $1 AND surface_id = $2
      LIMIT 1`,
    [sessionId, surfaceId]
  );
  return {
    updated: false,
    currentRow: currentRes.rows.length > 0 ? mapPublicSurfaceRow(currentRes.rows[0]) : null,
  };
}

export async function updateSurfaceForce(
  sessionId: string,
  surfaceId: string,
  nextCreateSurfaceJson: string
): Promise<PersistedSurfaceDTO | null> {
  const res = await dbQuery<RawSurfaceDbRow>(
    `UPDATE lesson_workspace_surfaces
        SET revision = revision + 1,
            create_surface_json = $3,
            updated_at = NOW()
      WHERE session_id = $1
        AND surface_id = $2
      RETURNING session_id, surface_id, placement, widget_kind, catalog_id, title,
                revision, create_surface_json`,
    [sessionId, surfaceId, nextCreateSurfaceJson]
  );
  return res.rows.length === 1 ? mapPublicSurfaceRow(res.rows[0]) : null;
}

export async function findSubmission(
  sessionId: string,
  submissionId: string
): Promise<SubmissionRow | null> {
  const res = await dbQuery<RawSubmissionDbRow>(
    `SELECT session_id, submission_id, surface_id, kind, request_json, response_json, created_at
       FROM lesson_workspace_submissions
      WHERE session_id = $1 AND submission_id = $2
      LIMIT 1`,
    [sessionId, submissionId]
  );
  return res.rows.length > 0 ? mapSubmissionRow(res.rows[0]) : null;
}

export async function recordSubmission(params: {
  sessionId: string;
  submissionId: string;
  surfaceId: string;
  kind: string;
  requestJson: string;
  responseJson: string;
}): Promise<{ inserted: boolean; row: SubmissionRow }> {
  const res = await dbQuery<RawSubmissionDbRow>(
    `INSERT INTO lesson_workspace_submissions (
       session_id, submission_id, surface_id, kind, request_json, response_json
     )
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (session_id, submission_id) DO NOTHING
     RETURNING session_id, submission_id, surface_id, kind, request_json, response_json, created_at`,
    [
      params.sessionId,
      params.submissionId,
      params.surfaceId,
      params.kind,
      params.requestJson,
      params.responseJson,
    ]
  );

  if (res.rows.length === 1) {
    return { inserted: true, row: mapSubmissionRow(res.rows[0]) };
  }

  const existing = await findSubmission(params.sessionId, params.submissionId);
  if (!existing) {
    throw new Error(`Submission ${params.submissionId} conflicted but could not be read back`);
  }
  return { inserted: false, row: existing };
}

function makeExcerpt(chunkText: string): string {
  const collapsed = chunkText.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= 380) return collapsed;
  return `${collapsed.slice(0, 377).trimEnd()}...`;
}

export async function listCitations(sessionId: string): Promise<CitationRecord[]> {
  const res = await dbQuery<RawCitationDbRow>(
    `SELECT citation_index, chunk_id, doc_slug, section_key, doc_title, heading_path,
            citation_url, scope_status, excerpt, source_stage
       FROM lesson_workspace_citations
      WHERE session_id = $1
      ORDER BY citation_index ASC`,
    [sessionId]
  );
  return res.rows.map(mapCitationRow);
}

export async function upsertCitations(
  sessionId: string,
  chunks: RetrievedChunk[],
  sourceStage: 'preload' | 'search_docs'
): Promise<{ allCitations: CitationRecord[]; addedCitations: CitationRecord[] }> {
  return withTransaction(async (client) => {
    // Serialize citation index assignment per session so concurrent search_docs calls stay monotonic
    await client.query(`SELECT id FROM lesson_workspace_sessions WHERE id = $1 FOR UPDATE`, [
      sessionId,
    ]);

    const existingRes = await client.query<RawCitationDbRow>(
      `SELECT citation_index, chunk_id, doc_slug, section_key, doc_title, heading_path,
              citation_url, scope_status, excerpt, source_stage
         FROM lesson_workspace_citations
        WHERE session_id = $1
        ORDER BY citation_index ASC`,
      [sessionId]
    );

    const allCitations = existingRes.rows.map(mapCitationRow);
    const seenChunkIds = new Set(allCitations.map((c) => c.chunkId));
    let nextIndex =
      allCitations.length > 0 ? allCitations[allCitations.length - 1].index + 1 : 1;
    const addedCitations: CitationRecord[] = [];

    for (const chunk of chunks) {
      if (!chunk.citationUrl || seenChunkIds.has(chunk.id)) continue;
      const excerpt = makeExcerpt(chunk.chunkText);
      const assignedIndex = nextIndex;

      const insertRes = await client.query<RawCitationDbRow>(
        `INSERT INTO lesson_workspace_citations (
           session_id, citation_index, chunk_id, doc_slug, section_key, doc_title,
           heading_path, citation_url, scope_status, excerpt, source_stage
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (session_id, chunk_id) DO NOTHING
         RETURNING citation_index, chunk_id, doc_slug, section_key, doc_title, heading_path,
                   citation_url, scope_status, excerpt, source_stage`,
        [
          sessionId,
          assignedIndex,
          chunk.id,
          chunk.docSlug,
          chunk.sectionKey,
          chunk.docTitle,
          chunk.headingPath,
          chunk.citationUrl,
          chunk.scopeStatus,
          excerpt,
          sourceStage,
        ]
      );

      if (insertRes.rows.length === 1) {
        const created = mapCitationRow(insertRes.rows[0]);
        allCitations.push(created);
        addedCitations.push(created);
        seenChunkIds.add(chunk.id);
        nextIndex += 1;
      }
    }

    return { allCitations, addedCitations };
  });
}

export async function logTelemetry(
  sessionId: string | null,
  entry: TelemetryEntry
): Promise<void> {
  await dbQuery(
    `INSERT INTO lesson_workspace_telemetry (
       session_id, event_type, turn_id, model_id,
       ttfc_ms, ttfp_ms, total_ms, server_overhead_ms, pinecone_ms, rpc_ms,
       prompt_tokens, completion_tokens, cached_tokens, prefix_cache_ratio,
       widget_valid, widget_retried, fallback_used, traceresponse, region, meta_json
     )
     VALUES (
       $1, $2, $3, $4,
       $5, $6, $7, $8, $9, $10,
       $11, $12, $13, $14,
       $15, $16, $17, $18, $19, $20
     )`,
    [
      sessionId,
      entry.eventType,
      entry.turnId ?? null,
      entry.modelId ?? null,
      entry.ttfcMs ?? null,
      entry.ttfpMs ?? null,
      entry.totalMs ?? null,
      entry.serverOverheadMs ?? null,
      entry.pineconeMs ?? null,
      entry.rpcMs ?? null,
      entry.promptTokens ?? null,
      entry.completionTokens ?? null,
      entry.cachedTokens ?? null,
      entry.prefixCacheRatio ?? null,
      entry.widgetValid ?? null,
      entry.widgetRetried ?? null,
      entry.fallbackUsed ?? null,
      entry.traceresponse ?? null,
      entry.region ?? process.env.VERCEL_REGION ?? 'local',
      entry.meta ? JSON.stringify(entry.meta) : null,
    ]
  );
}
