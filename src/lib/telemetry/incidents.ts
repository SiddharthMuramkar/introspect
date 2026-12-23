import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { getDbPool } from '@/lib/db/pool';
import { getServerClock } from '@/lib/testing/adapters';
import { scrubTelemetryString } from './redaction';

export type AssessmentIncidentKind =
  | 'mock_exam_connectivity_loss'
  | 'mock_exam_dependency_outage'
  | 'mock_exam_client_crash'
  | 'mock_exam_platform_interruption'
  | string;

export interface AssessmentIncidentRecord {
  id: string;
  attemptId: string;
  learnerId: string;
  incidentKind: string;
  originalExpiresAt: string | null;
  approvedMakeGoodAttemptId: string | null;
  approvedBy: string | null;
  notes: string | null;
  createdAt: string;
}

interface RawIncidentRow {
  id: string;
  attempt_id: string;
  learner_id: string;
  incident_kind: string;
  original_expires_at: Date | string | null;
  approved_make_good_attempt_id: string | null;
  approved_by: string | null;
  notes: string | null;
  created_at: Date | string;
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapIncidentRow(row: RawIncidentRow): AssessmentIncidentRecord {
  return {
    id: row.id,
    attemptId: row.attempt_id,
    learnerId: row.learner_id,
    incidentKind: row.incident_kind,
    originalExpiresAt: toIso(row.original_expires_at),
    approvedMakeGoodAttemptId: row.approved_make_good_attempt_id,
    approvedBy: row.approved_by,
    notes: row.notes,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  };
}

export interface RecordInterruptedMockIncidentParams {
  attemptId: string;
  learnerId: string;
  incidentKind: AssessmentIncidentKind;
  notes?: string | null;
  pool?: Pool;
  now?: Date;
}

export interface RecordInterruptedMockIncidentResult {
  incident: AssessmentIncidentRecord;
  /** The attempt's original 120-minute server deadline — strictly preserved, NEVER extended or paused. */
  preservedExpiresAt: string | null;
  clockExtended: false;
}

/**
 * Records an audit incident for an interrupted Mock Exam while strictly preserving
 * the attempt's original 120-minute `expires_at` server deadline (NEVER pauses or
 * extends the clock). Approved make-goods are issued ONLY as audited fresh attempts.
 */
export async function recordInterruptedMockIncident(
  params: RecordInterruptedMockIncidentParams
): Promise<RecordInterruptedMockIncidentResult> {
  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();

  const attemptRes = await pool.query<{
    id: string;
    learner_id: string;
    form_kind: string;
    expires_at: Date | string | null;
  }>(
    `SELECT id, learner_id, form_kind, expires_at
       FROM attempts
      WHERE id = $1
        AND learner_id = $2
      LIMIT 1`,
    [params.attemptId, params.learnerId]
  );

  if (attemptRes.rows.length === 0) {
    throw new Error('Attempt not found for learner');
  }

  const attempt = attemptRes.rows[0];
  if (attempt.form_kind !== 'mock_exam') {
    throw new Error(
      `Interrupted Mock Exam incident requires form_kind='mock_exam', got '${attempt.form_kind}'`
    );
  }

  const originalExpiresAt = attempt.expires_at ? new Date(attempt.expires_at) : null;
  const incidentId = `inc_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const safeKind = scrubTelemetryString(params.incidentKind).trim().slice(0, 80);
  if (!safeKind) {
    throw new Error('incidentKind is required');
  }
  const safeNotes =
    typeof params.notes === 'string' && params.notes.trim().length > 0
      ? scrubTelemetryString(params.notes).trim().slice(0, 1000)
      : null;

  const insertRes = await pool.query<RawIncidentRow>(
    `INSERT INTO assessment_incidents (
       id,
       attempt_id,
       learner_id,
       incident_kind,
       original_expires_at,
       approved_make_good_attempt_id,
       approved_by,
       notes,
       created_at
     )
     VALUES ($1, $2, $3, $4, $5, NULL, NULL, $6, $7)
     RETURNING id, attempt_id, learner_id, incident_kind, original_expires_at,
               approved_make_good_attempt_id, approved_by, notes, created_at`,
    [
      incidentId,
      attempt.id,
      attempt.learner_id,
      safeKind,
      originalExpiresAt,
      safeNotes,
      now,
    ]
  );

  const incident = mapIncidentRow(insertRes.rows[0]);
  return {
    incident,
    preservedExpiresAt: incident.originalExpiresAt,
    clockExtended: false,
  };
}

export interface RecordApprovedMakeGoodParams {
  incidentId: string;
  learnerId: string;
  approvedMakeGoodAttemptId: string;
  approvedBy: string;
  notes?: string | null;
  pool?: Pool;
}

/**
 * Records an audited operator approval linking a distinct fresh Mock Exam attempt
 * as the approved make-good for an interrupted Mock Exam incident.
 * Rejects reusing the interrupted attempt (make-goods must always be fresh attempts)
 * and never mutates the original attempt's `expires_at`.
 */
export async function recordApprovedMakeGood(
  params: RecordApprovedMakeGoodParams
): Promise<AssessmentIncidentRecord> {
  const approvedBy = scrubTelemetryString(params.approvedBy).trim();
  if (!approvedBy) {
    throw new Error('approvedBy is required for audited make-good approval');
  }

  const pool = params.pool ?? (await getDbPool());

  const incRes = await pool.query<RawIncidentRow>(
    `SELECT id, attempt_id, learner_id, incident_kind, original_expires_at,
            approved_make_good_attempt_id, approved_by, notes, created_at
       FROM assessment_incidents
      WHERE id = $1
        AND learner_id = $2
      LIMIT 1`,
    [params.incidentId, params.learnerId]
  );

  if (incRes.rows.length === 0) {
    throw new Error('Assessment incident not found for learner');
  }

  const existing = incRes.rows[0];
  if (params.approvedMakeGoodAttemptId === existing.attempt_id) {
    throw new Error(
      'Approved make-good must reference a distinct fresh Mock Exam attempt, never the interrupted attempt itself.'
    );
  }

  const freshAttemptRes = await pool.query<{
    id: string;
    learner_id: string;
    form_kind: string;
  }>(
    `SELECT id, learner_id, form_kind
       FROM attempts
      WHERE id = $1
        AND learner_id = $2
      LIMIT 1`,
    [params.approvedMakeGoodAttemptId, params.learnerId]
  );

  if (freshAttemptRes.rows.length === 0) {
    throw new Error('Make-good attempt not found for learner');
  }
  if (freshAttemptRes.rows[0].form_kind !== 'mock_exam') {
    throw new Error('Make-good attempt must be a mock_exam attempt');
  }

  const safeNotes =
    typeof params.notes === 'string' && params.notes.trim().length > 0
      ? scrubTelemetryString(params.notes).trim().slice(0, 1000)
      : existing.notes;

  const updated = await pool.query<RawIncidentRow>(
    `UPDATE assessment_incidents
        SET approved_make_good_attempt_id = $3,
            approved_by = $4,
            notes = $5
      WHERE id = $1
        AND learner_id = $2
      RETURNING id, attempt_id, learner_id, incident_kind, original_expires_at,
                approved_make_good_attempt_id, approved_by, notes, created_at`,
    [
      params.incidentId,
      params.learnerId,
      params.approvedMakeGoodAttemptId,
      approvedBy.slice(0, 120),
      safeNotes,
    ]
  );

  return mapIncidentRow(updated.rows[0]);
}

export async function listAssessmentIncidentsForLearner(
  learnerId: string,
  options?: { attemptId?: string; pool?: Pool }
): Promise<AssessmentIncidentRecord[]> {
  const pool = options?.pool ?? (await getDbPool());
  const res = options?.attemptId
    ? await pool.query<RawIncidentRow>(
        `SELECT id, attempt_id, learner_id, incident_kind, original_expires_at,
                approved_make_good_attempt_id, approved_by, notes, created_at
           FROM assessment_incidents
          WHERE learner_id = $1
            AND attempt_id = $2
          ORDER BY created_at DESC`,
        [learnerId, options.attemptId]
      )
    : await pool.query<RawIncidentRow>(
        `SELECT id, attempt_id, learner_id, incident_kind, original_expires_at,
                approved_make_good_attempt_id, approved_by, notes, created_at
           FROM assessment_incidents
          WHERE learner_id = $1
          ORDER BY created_at DESC`,
        [learnerId]
      );
  return res.rows.map(mapIncidentRow);
}
