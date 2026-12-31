import type { LearnerDraftDTO } from '@/lib/contracts';
import { dbQuery } from './pool';

export const MAX_LEARNER_DRAFT_BYTES = 65_536 as const;
export const MAX_LEARNER_DRAFTS_PER_LEARNER = 100 as const;

export class LearnerDraftLimitError extends Error {
  readonly code: 'DRAFT_PAYLOAD_TOO_LARGE' | 'DRAFT_COUNT_LIMIT_EXCEEDED';
  readonly status: 413 | 400;

  constructor(
    code: 'DRAFT_PAYLOAD_TOO_LARGE' | 'DRAFT_COUNT_LIMIT_EXCEEDED',
    status: 413 | 400,
    message: string
  ) {
    super(message);
    this.name = 'LearnerDraftLimitError';
    this.code = code;
    this.status = status;
  }
}

function serializeDraftPayloadBounded(payload: Record<string, unknown>): string {
  const serialized = JSON.stringify(payload);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_LEARNER_DRAFT_BYTES) {
    throw new LearnerDraftLimitError(
      'DRAFT_PAYLOAD_TOO_LARGE',
      413,
      `Draft payload exceeds maximum size of ${MAX_LEARNER_DRAFT_BYTES} bytes`
    );
  }
  return serialized;
}

export interface LearnerRow {
  id: string;
  workosUserId: string;
  email: string | null;
  canOpenHiddenCourses: boolean;
  chosenExamId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface RawLearnerDbRow {
  id: string;
  workos_user_id: string;
  email: string | null;
  can_open_hidden_courses: boolean;
  chosen_exam_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RawDraftDbRow {
  id: string;
  learner_id: string;
  draft_key: string;
  payload_json: string;
  revision: number;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapLearnerRow(row: RawLearnerDbRow): LearnerRow {
  return {
    id: row.id,
    workosUserId: row.workos_user_id,
    email: row.email,
    canOpenHiddenCourses: Boolean(row.can_open_hidden_courses),
    chosenExamId: row.chosen_exam_id ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function parseDraftPayload(raw: string): Record<string, unknown> {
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

function mapDraftRow(row: RawDraftDbRow): LearnerDraftDTO {
  return {
    id: row.id,
    learnerId: row.learner_id,
    draftKey: row.draft_key,
    payload: parseDraftPayload(row.payload_json),
    revision: Number(row.revision),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/**
 * Upserts a learner strictly keyed by immutable `workos_user_id`.
 * Changing a learner's email updates `learners.email` on the same internal UUID `id`;
 * a separate `workos_user_id` sharing the same email receives a distinct internal UUID `id`.
 */
export async function upsertLearnerByWorkOsUserId(
  workosUserId: string,
  email: string | null
): Promise<LearnerRow> {
  const learner = await upsertLearnerForSession(workosUserId, email, null);
  if (!learner) throw new Error('Learner upsert returned no row');
  return learner;
}

/** Resolve a verified identity and reject revoked sessions in one database round trip. */
export async function upsertLearnerForSession(
  workosUserId: string,
  email: string | null,
  sessionId: string | null
): Promise<LearnerRow | null> {
  const trimmedId = workosUserId.trim();
  if (!trimmedId) {
    throw new Error('workosUserId is required');
  }
  const normalizedEmail = email && email.trim().length > 0 ? email.trim() : null;
  const cleanSessionId = sessionId?.trim() || null;

  // Lock-free read-only fast path: avoids learners row locks, XID churn, and WAL writes
  // on every authenticated request when the learner already exists with an unchanged email.
  const fastRes = await dbQuery<RawLearnerDbRow & { is_revoked: boolean }>(
    `SELECT l.id, l.workos_user_id, l.email,
            l.can_open_hidden_courses, l.chosen_exam_id,
            l.created_at, l.updated_at,
            EXISTS (
              SELECT 1 FROM revoked_sessions rs WHERE rs.session_id = $2
            ) AS is_revoked
       FROM learners l
      WHERE l.workos_user_id = $1
      LIMIT 1`,
    [trimmedId, cleanSessionId]
  );

  if (fastRes.rows.length > 0) {
    const existing = fastRes.rows[0];
    if (existing.is_revoked) {
      return null;
    }
    if (normalizedEmail === null || normalizedEmail === existing.email) {
      return mapLearnerRow(existing);
    }
  }

  const res = await dbQuery<RawLearnerDbRow>(
    `INSERT INTO learners (workos_user_id, email)
     SELECT $1, $2
     WHERE NOT EXISTS (
       SELECT 1 FROM revoked_sessions WHERE session_id = $3
     )
     ON CONFLICT (workos_user_id) DO UPDATE
       SET email = COALESCE(EXCLUDED.email, learners.email),
           updated_at = CASE
             WHEN EXCLUDED.email IS NOT NULL AND EXCLUDED.email IS DISTINCT FROM learners.email
               THEN now()
             ELSE learners.updated_at
           END
     RETURNING id, workos_user_id, email,
               can_open_hidden_courses, chosen_exam_id,
               created_at, updated_at`,
    [trimmedId, normalizedEmail, cleanSessionId]
  );
  return res.rows.length > 0 ? mapLearnerRow(res.rows[0]) : null;
}

export async function revokeServerSession(
  sessionId: string,
  learnerId?: string | null
): Promise<void> {
  const cleanId = sessionId.trim();
  if (!cleanId) return;
  await dbQuery(
    `INSERT INTO revoked_sessions (session_id, learner_id)
     VALUES ($1, $2)
     ON CONFLICT (session_id) DO NOTHING`,
    [cleanId, learnerId ?? null]
  );
}

export async function listLearnerDrafts(learnerId: string): Promise<LearnerDraftDTO[]> {
  const res = await dbQuery<RawDraftDbRow>(
    `SELECT id, learner_id, draft_key, payload_json, revision, created_at, updated_at
       FROM learner_drafts
      WHERE learner_id = $1
      ORDER BY updated_at DESC
      LIMIT $2`,
    [learnerId, MAX_LEARNER_DRAFTS_PER_LEARNER]
  );
  return res.rows.map(mapDraftRow);
}

export async function getLearnerDraftById(
  draftId: string,
  learnerId: string
): Promise<LearnerDraftDTO | null> {
  const res = await dbQuery<RawDraftDbRow>(
    `SELECT id, learner_id, draft_key, payload_json, revision, created_at, updated_at
       FROM learner_drafts
      WHERE id = $1 AND learner_id = $2
      LIMIT 1`,
    [draftId, learnerId]
  );
  return res.rows.length > 0 ? mapDraftRow(res.rows[0]) : null;
}

export async function upsertLearnerDraft(params: {
  learnerId: string;
  draftKey: string;
  payload: Record<string, unknown>;
}): Promise<LearnerDraftDTO> {
  const serialized = serializeDraftPayloadBounded(params.payload);
  const res = await dbQuery<RawDraftDbRow>(
    `INSERT INTO learner_drafts (learner_id, draft_key, payload_json, revision)
     SELECT $1, $2, $3, 1
      WHERE EXISTS (
              SELECT 1
                FROM learner_drafts
               WHERE learner_id = $1 AND draft_key = $2
            )
         OR (
              SELECT COUNT(*)
                FROM learner_drafts
               WHERE learner_id = $1
            ) < $4
     ON CONFLICT (learner_id, draft_key) DO UPDATE
       SET payload_json = EXCLUDED.payload_json,
           revision = learner_drafts.revision + 1,
           updated_at = now()
     RETURNING id, learner_id, draft_key, payload_json, revision, created_at, updated_at`,
    [params.learnerId, params.draftKey, serialized, MAX_LEARNER_DRAFTS_PER_LEARNER]
  );
  if (res.rows.length === 0) {
    throw new LearnerDraftLimitError(
      'DRAFT_COUNT_LIMIT_EXCEEDED',
      400,
      `Maximum of ${MAX_LEARNER_DRAFTS_PER_LEARNER} drafts per learner reached`
    );
  }
  return mapDraftRow(res.rows[0]);
}

export async function patchLearnerDraftById(params: {
  draftId: string;
  learnerId: string;
  payload: Record<string, unknown>;
}): Promise<LearnerDraftDTO | null> {
  const serialized = serializeDraftPayloadBounded(params.payload);
  const res = await dbQuery<RawDraftDbRow>(
    `UPDATE learner_drafts
        SET payload_json = $3,
            revision = revision + 1,
            updated_at = now()
      WHERE id = $1 AND learner_id = $2
      RETURNING id, learner_id, draft_key, payload_json, revision, created_at, updated_at`,
    [params.draftId, params.learnerId, serialized]
  );
  return res.rows.length > 0 ? mapDraftRow(res.rows[0]) : null;
}

export async function deleteLearnerDraftByKey(
  learnerId: string,
  draftKey: string
): Promise<boolean> {
  const res = await dbQuery<{ id: string }>(
    `DELETE FROM learner_drafts
      WHERE learner_id = $1 AND draft_key = $2
      RETURNING id`,
    [learnerId, draftKey]
  );
  return res.rows.length > 0;
}

export async function deleteLearnerDraftById(
  draftId: string,
  learnerId: string
): Promise<boolean> {
  const res = await dbQuery<{ id: string }>(
    `DELETE FROM learner_drafts
      WHERE id = $1 AND learner_id = $2
      RETURNING id`,
    [draftId, learnerId]
  );
  return res.rows.length > 0;
}
