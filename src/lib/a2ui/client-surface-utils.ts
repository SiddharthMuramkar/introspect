import type {
  CitationRecord,
  DataA2uiPayload,
  PersistedSurfaceDTO,
  SurfaceProjection,
} from '@/lib/contracts';
import { applyNestedDraftPatch, type DraftFieldConflict } from './draft-sync';
import { CCAF_CATALOG_ID } from './surface-ids';

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface DraftConflictState {
  surfaceId: string;
  currentRevision: number;
  currentState: Record<string, unknown>;
  currentSurface: PersistedSurfaceDTO;
  localPatch: Record<string, unknown>;
  conflicts: DraftFieldConflict[];
}

/** Keeps the places found for earlier marks: an update carries only the new ones. */
export function mergeCitations(
  existing: CitationRecord[],
  incoming: CitationRecord[]
): CitationRecord[] {
  const map = new Map<number, CitationRecord>();
  for (const c of existing) map.set(c.index, c);
  for (const c of incoming) {
    const marks = new Map(map.get(c.index)?.markExcerpts?.map((m) => [m.mark, m]));
    for (const m of c.markExcerpts ?? []) marks.set(m.mark, m);
    map.set(c.index, marks.size > 0 ? { ...c, markExcerpts: [...marks.values()] } : c);
  }
  return [...map.values()].sort((a, b) => a.index - b.index);
}

export function extractClientSurfaceState(surface: PersistedSurfaceDTO): Record<string, unknown> {
  if (isRecord(surface.state)) return surface.state;
  const cs = isRecord(surface.createSurfaceMessage.createSurface)
    ? surface.createSurfaceMessage.createSurface
    : undefined;
  const dm = isRecord(cs?.dataModel) ? cs.dataModel : {};
  const firstKey = Object.keys(dm)[0];
  if (firstKey && isRecord(dm[firstKey])) {
    return dm[firstKey] as Record<string, unknown>;
  }
  return {};
}

export function setAtJsonPointer(
  root: Record<string, unknown>,
  pointer: string,
  value: unknown
): Record<string, unknown> {
  if (!pointer || pointer === '/') {
    if (!isRecord(value)) return { ...root };
    const safeRoot: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (UNSAFE_OBJECT_KEYS.has(k)) continue;
      safeRoot[k] = v;
    }
    return safeRoot;
  }
  const segments = pointer
    .replace(/^\//, '')
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));

  if (segments.some((seg) => UNSAFE_OBJECT_KEYS.has(seg))) {
    return { ...root };
  }

  const cloned: Record<string, unknown> = { ...root };
  let cursor: Record<string, unknown> = cloned;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const next = Object.prototype.hasOwnProperty.call(cursor, seg) ? cursor[seg] : undefined;
    const copy = isRecord(next) ? { ...next } : {};
    cursor[seg] = copy;
    cursor = copy;
  }
  cursor[segments[segments.length - 1]] = value;
  return cloned;
}

export function applyDataA2uiToSurfaces(
  prev: PersistedSurfaceDTO[],
  payload: DataA2uiPayload
): PersistedSurfaceDTO[] {
  const existingIdx = prev.findIndex((s) => s.surfaceId === payload.surfaceId);
  const existing = existingIdx >= 0 ? prev[existingIdx] : undefined;

  if (existing && payload.revision < existing.revision) {
    return prev;
  }

  const createMsgRaw = payload.messages.find((m) => isRecord(m) && isRecord(m.createSurface));
  let nextCreateSurfaceMessage: Record<string, unknown>;

  if (createMsgRaw) {
    nextCreateSurfaceMessage = createMsgRaw;
  } else if (existing) {
    const existingCs = isRecord(existing.createSurfaceMessage.createSurface)
      ? { ...existing.createSurfaceMessage.createSurface }
      : {
          surfaceId: payload.surfaceId,
          catalogId: existing.catalogId || CCAF_CATALOG_ID,
          components: [],
          dataModel: {},
        };

    let dataModel = isRecord(existingCs.dataModel) ? { ...existingCs.dataModel } : {};
    let components: unknown[] = Array.isArray(existingCs.components)
      ? [...existingCs.components]
      : [];

    for (const msg of payload.messages) {
      if (!isRecord(msg)) continue;
      if (isRecord(msg.updateComponents) && Array.isArray(msg.updateComponents.components)) {
        components = msg.updateComponents.components;
      }
      if (isRecord(msg.updateDataModel)) {
        const p = typeof msg.updateDataModel.path === 'string' ? msg.updateDataModel.path : '/';
        dataModel = setAtJsonPointer(dataModel, p, msg.updateDataModel.value);
      }
    }

    nextCreateSurfaceMessage = {
      version: '1.0',
      createSurface: {
        ...existingCs,
        components,
        dataModel,
      },
    };
  } else {
    nextCreateSurfaceMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: payload.surfaceId,
        catalogId: CCAF_CATALOG_ID,
        components: [],
        dataModel: {},
      },
    };
  }

  const csObj = isRecord(nextCreateSurfaceMessage.createSurface)
    ? nextCreateSurfaceMessage.createSurface
    : undefined;
  const catalogId =
    typeof csObj?.catalogId === 'string'
      ? csObj.catalogId
      : existing?.catalogId ?? CCAF_CATALOG_ID;
  const dataModel = isRecord(csObj?.dataModel) ? csObj.dataModel : {};
  const firstRootKey = Object.keys(dataModel)[0];
  const state =
    firstRootKey && isRecord(dataModel[firstRootKey])
      ? (dataModel[firstRootKey] as Record<string, unknown>)
      : existing?.state ?? {};

  const updatedDto: PersistedSurfaceDTO = {
    surfaceId: payload.surfaceId,
    placement: payload.placement,
    widgetKind: payload.widgetKind,
    catalogId,
    title: payload.title,
    revision: payload.revision,
    isActiveStageTab: payload.placement === 'stage',
    displayOrder: existing?.displayOrder ?? prev.length,
    assetId: existing?.assetId ?? null,
    ...(payload.beatIndex !== undefined
      ? { beatIndex: payload.beatIndex }
      : existing?.beatIndex !== undefined
        ? { beatIndex: existing.beatIndex }
        : {}),
    ...(payload.beatId !== undefined
      ? { beatId: payload.beatId }
      : existing?.beatId !== undefined
        ? { beatId: existing.beatId }
        : {}),
    state,
    createSurfaceMessage: nextCreateSurfaceMessage,
  };

  if (existingIdx >= 0) {
    const next = [...prev];
    next[existingIdx] = updatedDto;
    return next;
  }
  return [...prev, updatedDto];
}

/** `POST /api/tutor` rejects the whole message when a projection breaks any of these limits. */
const MAX_SURFACE_PROJECTIONS = 12;
const MAX_PROJECTION_SUMMARY_BYTES = 8_192;
const PROJECTION_SURFACE_ID_RE = /^[A-Za-z_][A-Za-z0-9_]{0,79}$/;
/**
 * Share of the route's 65,536-byte body that projections may use. The rest is reserved for the
 * largest message (26,000 bytes), the largest widget event (8,192 bytes), and the ids around them.
 */
const MAX_PROJECTIONS_TOTAL_BYTES = 28_672;

const utf8Encoder = new TextEncoder();

function utf8JsonBytes(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).length;
}

/**
 * Builds `surfaceProjections` for `POST /api/tutor`: the learner's unsaved edits, and nothing the
 * server already has.
 *
 * - Clean surfaces are left out. The Tutor reads their saved state from the database.
 * - `summary` holds only the edited top-level keys. Each one carries its full merged value (every
 *   draft file, not just the edited one) because the Tutor replaces whole top-level keys.
 * - A projection that would break a route limit is dropped, so the message still goes through and
 *   the Tutor sees the last saved state of that one surface.
 *
 * Returns `[]` when nothing is unsaved.
 */
export function buildSurfaceProjections(
  surfaces: PersistedSurfaceDTO[],
  dirtyOverlay: Record<string, Record<string, unknown>>
): SurfaceProjection[] {
  // The Tutor prompt lists surfaces in this order and stops early, so the last ones matter least.
  const ordered = [...surfaces].sort(
    (a, b) =>
      Number(Boolean(b.isActiveStageTab)) - Number(Boolean(a.isActiveStageTab)) ||
      (a.displayOrder ?? 0) - (b.displayOrder ?? 0)
  );

  const projections: SurfaceProjection[] = [];
  let totalBytes = 0;
  for (const s of ordered) {
    if (projections.length === MAX_SURFACE_PROJECTIONS) break;
    const overlay = dirtyOverlay[s.surfaceId];
    if (!overlay || !PROJECTION_SURFACE_ID_RE.test(s.surfaceId)) continue;

    const merged = applyNestedDraftPatch(extractClientSurfaceState(s), overlay);
    const summary: Record<string, unknown> = {};
    for (const key of Object.keys(overlay)) {
      if (UNSAFE_OBJECT_KEYS.has(key) || merged[key] === undefined) continue;
      summary[key] = merged[key];
    }
    if (Object.keys(summary).length === 0) continue;
    if (utf8JsonBytes(summary) > MAX_PROJECTION_SUMMARY_BYTES) continue;

    const projection: SurfaceProjection = {
      surfaceId: s.surfaceId,
      widgetKind: s.widgetKind,
      placement: s.placement,
      revision: s.revision,
      summary,
    };
    const bytes = utf8JsonBytes(projection);
    if (totalBytes + bytes > MAX_PROJECTIONS_TOTAL_BYTES) continue;
    totalBytes += bytes;
    projections.push(projection);
  }
  return projections;
}

const MAX_CONFLICT_PREVIEW_CHARS = 160;

/** One-line preview of a conflicting value for the conflict banner. Long values end in "…". */
export function formatConflictValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '(empty)';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.length <= MAX_CONFLICT_PREVIEW_CHARS) return text;
  // Drop a trailing high surrogate so an emoji is never cut in half.
  return `${text.slice(0, MAX_CONFLICT_PREVIEW_CHARS).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/**
 * `@a2ui/web_core` v1.0 integrity-checker interprets any nested object key literally named
 * `path` (or `@path`) as an RFC 6901 JSON Pointer and rejects file paths containing `~`
 * (such as `~/.claude.json`). When embedding arbitrary ConfigInspector/Debrief metadata into
 * an A2UI `dataModel`, rename `path` -> `filePath` while preserving `path` on RPC `result` objects.
 */
export function sanitizeForA2uiDataModel<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForA2uiDataModel(item)) as unknown as T;
  }
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (UNSAFE_OBJECT_KEYS.has(k)) continue;
    if (k === 'path' && typeof v === 'string') {
      if (!Object.prototype.hasOwnProperty.call(obj, 'filePath')) {
        out.filePath = v;
      }
      continue;
    }
    out[k] = sanitizeForA2uiDataModel(v);
  }
  return out as T;
}
