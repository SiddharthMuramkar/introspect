import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type { UIMessage } from 'ai';
import type {
  CitationRecord,
  CompactionSummary,
  LessonProgressDTO,
  LessonProgressStatus,
  LessonQuizQuestionMetaDTO,
  LessonViewMode,
  StoredMessageStatus,
  TeachingBeatDTO,
  TurnStatus,
  TurnSummaryDTO,
} from '@/lib/contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import type { SourcePassagePart, StepSource } from '@/lib/content/step-sources';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { isAllowedOfficialUrl } from '@/lib/lesson/citations';
import { parseWorkedByExam } from '@/lib/lesson/progress';
import type { ActiveAssessmentAttemptSummary } from '@/lib/assessments/types';
import { getServerClock } from '@/lib/testing/adapters';
import type { ClientCalendarContext } from '@/lib/recall/calendar';
import { recordLessonFinishedInTx } from '@/lib/recall/service';
import {
  groupChunksBySection,
  numberSections,
  sectionOfStepSource,
  type CitationRow,
} from './citation-sections';
import {
  getActiveAssessmentAttemptInTx,
  hasCustomLazyAttemptExpiryHandler,
  isLazyAttemptExpiryEnabled,
  mapActiveAttemptRow,
  resolveAuthoritativeTxNow,
  runLazyAttemptExpiryHookInTx,
  withLearnerSerializationLock,
  type RawActiveAttemptRow,
} from './learner-lock';
import { MARK_EXCERPTS_COLUMN } from './mark-excerpts';
import { dbQuery, withTransaction } from './pool';

export const DEFAULT_TURN_LEASE_MS = 150_000;
export const CURRENT_LESSON_PRELOAD_VERSION = 2 as const;

export interface TurnFenceSpec {
  turnId: string;
  expectedGeneration: number;
  learnerId?: string;
}

export class TurnFencedError extends Error {
  readonly code = 'TURN_FENCED' as const;

  constructor(message = 'Tutor turn was stopped, superseded, or blocked by an active assessment.') {
    super(message);
    this.name = 'TurnFencedError';
  }
}

/**
 * Verifies inside an active transaction that already holds `tutor_sessions FOR NO KEY UPDATE`
 * that the fenced Tutor turn is still running at `expectedGeneration`, unexpired, owned by
 * the expected learner (when provided), and that no unassisted assessment is `in_progress`.
 * Lock hierarchy: `tutor_sessions (FOR NO KEY UPDATE) -> turns (FOR SHARE)`.
 */
export async function assertTurnFenceInTx(
  client: PoolClient,
  params: {
    sessionId: string;
    sessionLearnerId: string;
    fence: TurnFenceSpec;
    now?: Date;
  }
): Promise<void> {
  const { sessionId, sessionLearnerId, fence } = params;
  if (fence.learnerId && sessionLearnerId !== fence.learnerId) {
    throw new TurnFencedError();
  }
  const now = params.now ?? (await resolveAuthoritativeTxNow(client));
  const turnRes = await client.query<{ ok: number }>(
    `SELECT 1 AS ok
       FROM turns
      WHERE id = $1
        AND session_id = $2
        AND status = 'running'
        AND generation = $3
        AND lease_expires_at > $4
        AND ($5::uuid IS NULL OR learner_id = $5)
      FOR SHARE`,
    [fence.turnId, sessionId, fence.expectedGeneration, now, fence.learnerId ?? null]
  );
  if (turnRes.rows.length === 0) {
    throw new TurnFencedError();
  }
  const lockRes = await client.query<{ ok: number }>(
    `SELECT 1 AS ok
       FROM attempts
      WHERE learner_id = $1
        AND status = 'in_progress'
      LIMIT 1`,
    [sessionLearnerId]
  );
  if (lockRes.rows.length > 0) {
    throw new TurnFencedError();
  }
}

export interface TutorSessionRow {
  id: string;
  learnerId: string;
  sessionKind: 'lesson' | 'debrief' | 'recall';
  lessonId: string | null;
  attemptId: string | null;
  recallDate?: string | null;
  pinnedContentReleaseId: string;
  pinnedCorpusNamespace: string;
  currentBeatIndex: number;
  lessonView: LessonViewMode;
  quizQuestionIndex: number;
  compactionSummary: CompactionSummary | null;
  compactionVersion: number;
  preloadedAt: string | null;
  preloadVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessageRow {
  id: number;
  sessionId: string;
  turnId: string | null;
  /**
   * Exam code recorded on the message's `turns.exam_id` row (`null` for turnless rows such as
   * `step_opener_*`; pre-#208 turn-bearing rows default to `'ccar-f'`).
   */
  turnExamId?: ExamCode | null;
  seq: number;
  role: 'user' | 'assistant';
  messageText: string;
  message: UIMessage;
  messageStatus?: StoredMessageStatus | null;
  hiddenForAttemptId?: string | null;
  createdAt: string;
}

export interface RawTutorSessionRow {
  id: string;
  learner_id: string;
  session_kind: 'lesson' | 'debrief' | 'recall';
  lesson_id: string | null;
  attempt_id: string | null;
  recall_date?: string | null;
  pinned_content_release_id: string;
  pinned_corpus_namespace: string;
  current_beat_index: number;
  lesson_view?: LessonViewMode;
  quiz_question_index?: number;
  compaction_summary_json: string | null;
  compaction_version: number;
  preloaded_at: Date | string | null;
  preload_version?: number;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RawTurnRow {
  id: string;
  session_id: string;
  learner_id: string;
  logical_turn_id: string;
  generation: string | number;
  status: TurnStatus;
  lease_expires_at: Date | string;
  finish_reason: string | null;
  input_tokens: number | null;
  completion_tokens: number | null;
  cached_tokens: number | null;
  resolved_namespace: string | null;
  submission_id: string | null;
  show_another_way?: boolean;
  user_message_json?: string | null;
  partial_assistant_text?: string | null;
  anchor_seq?: number | null;
  has_visible_output?: boolean;
  estimated_input_tokens?: number | null;
  estimated_completion_tokens?: number | null;
  hidden_for_attempt_id?: string | null;
  beat_index?: number | null;
  beat_id?: string | null;
  lesson_view?: string | null;
  exam_id?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RawMessageRow {
  id: string | number;
  session_id: string;
  turn_id: string | null;
  turn_exam_id?: string | null;
  seq: number;
  role: 'user' | 'assistant';
  message_text: string;
  message_status?: string | null;
  hidden_for_attempt_id?: string | null;
  created_at: Date | string;
}

interface RawCitationRow {
  citation_index: number;
  chunk_id: string;
  content_sha256: string;
  doc_slug: string;
  section_key: string;
  doc_title: string;
  heading_path: string;
  citation_url: string;
  excerpt: string;
  corpus_version: string;
  source_stage: CitationRecord['sourceStage'];
  mark_excerpts?: CitationRecord['markExcerpts'] | null;
}

interface RawCitationSectionRow extends RawCitationRow {
  passage_parts: SourcePassagePart[] | null;
  section_identity: string | null;
}

interface RawLessonProgressRow {
  learner_id: string;
  lesson_id: string;
  status: LessonProgressStatus;
  current_beat_index: number;
  total_beats: number;
  completed_beats_json: string;
  completed_at: Date | string | null;
  updated_at: Date | string;
  last_worked_at?: Date | string | null;
  worked_by_exam?: unknown;
  last_quiz_correct_count?: number | string | null;
  last_quiz_total_count?: number | string | null;
  last_quiz_missed_beats_json?: string | null;
  quiz_retake_in_progress?: boolean | null;
}

export interface LessonProgressRecord {
  progress: LessonProgressDTO;
  lastWorkedAt: string | null;
  workedByExam: Record<string, string>;
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const parsed = new Date(val);
  return Number.isNaN(parsed.getTime()) ? String(val) : parsed.toISOString();
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeLessonView(raw: unknown): LessonViewMode {
  return raw === 'quiz' || raw === 'complete' || raw === 'step' ? raw : 'step';
}

export function mapRawTutorSessionRow(row: RawTutorSessionRow): TutorSessionRow {
  return mapTutorSessionRow(row);
}

function mapTutorSessionRow(row: RawTutorSessionRow): TutorSessionRow {
  return {
    id: row.id,
    learnerId: row.learner_id,
    sessionKind: row.session_kind,
    lessonId: row.lesson_id,
    attemptId: row.attempt_id,
    recallDate: row.recall_date ?? null,
    pinnedContentReleaseId: row.pinned_content_release_id,
    pinnedCorpusNamespace: row.pinned_corpus_namespace,
    currentBeatIndex: Number(row.current_beat_index),
    lessonView: normalizeLessonView(row.lesson_view),
    quizQuestionIndex: Math.max(0, Number(row.quiz_question_index ?? 0)),
    compactionSummary: safeParseJson<CompactionSummary | null>(row.compaction_summary_json, null),
    compactionVersion: Number(row.compaction_version),
    preloadedAt: toIso(row.preloaded_at),
    preloadVersion: Number(row.preload_version ?? 1),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

function parseOptionalUiMessage(raw: string | null | undefined, fallbackId: string): UIMessage | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).id === 'string' &&
      Array.isArray((parsed as Record<string, unknown>).parts)
    ) {
      return parsed as UIMessage;
    }
  } catch {
    // Fall through to plain text wrapper
  }
  return {
    id: fallbackId,
    role: 'user',
    parts: [{ type: 'text', text: raw }],
  };
}

function normalizeOptionalLessonView(raw: unknown): LessonViewMode | null {
  return raw === 'quiz' || raw === 'complete' || raw === 'step' ? raw : null;
}

function mapTurnRow(row: RawTurnRow): TurnSummaryDTO {
  const userMessage = parseOptionalUiMessage(row.user_message_json, `usr_${row.id}`);
  const beatIndex =
    row.beat_index !== null && row.beat_index !== undefined ? Number(row.beat_index) : null;
  const anchorSeq =
    row.anchor_seq !== null && row.anchor_seq !== undefined ? Number(row.anchor_seq) : null;
  const lessonView = normalizeOptionalLessonView(row.lesson_view);
  return {
    id: row.id,
    sessionId: row.session_id,
    logicalTurnId: row.logical_turn_id,
    generation: Number(row.generation),
    status: row.status,
    finishReason: row.finish_reason,
    inputTokens: row.input_tokens,
    completionTokens: row.completion_tokens,
    cachedTokens: row.cached_tokens,
    resolvedNamespace: row.resolved_namespace,
    submissionId: row.submission_id,
    ...(row.show_another_way ? { showAnotherWay: true } : {}),
    ...(userMessage ? { userMessage } : {}),
    ...(row.partial_assistant_text !== undefined && row.partial_assistant_text !== null
      ? { partialAssistantText: row.partial_assistant_text }
      : {}),
    ...(anchorSeq !== null ? { anchorSeq } : {}),
    ...(row.has_visible_output !== undefined ? { hasVisibleOutput: Boolean(row.has_visible_output) } : {}),
    ...(beatIndex !== null ? { beatIndex } : {}),
    ...(row.beat_id ? { beatId: row.beat_id } : {}),
    ...(lessonView ? { lessonView } : {}),
    leaseExpiresAt: toIso(row.lease_expires_at) ?? new Date().toISOString(),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

function mapCitationRow(row: RawCitationRow): CitationRecord {
  return {
    index: Number(row.citation_index),
    chunkId: row.chunk_id,
    contentSha256: row.content_sha256,
    docSlug: row.doc_slug,
    sectionKey: row.section_key,
    docTitle: row.doc_title,
    headingPath: row.heading_path,
    citationUrl: row.citation_url,
    scopeStatus: 'in_scope',
    excerpt: row.excerpt,
    corpusVersion: row.corpus_version,
    sourceStage: row.source_stage,
    ...(row.mark_excerpts ? { markExcerpts: row.mark_excerpts } : {}),
  };
}

function mapCitationSectionRow(row: RawCitationSectionRow): CitationRow {
  return {
    record: mapCitationRow(row),
    parts: row.passage_parts,
    sectionIdentity: row.section_identity,
  };
}

function parseStoredUiMessage(row: RawMessageRow): UIMessage {
  try {
    const parsed = JSON.parse(row.message_text) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).id === 'string' &&
      Array.isArray((parsed as Record<string, unknown>).parts)
    ) {
      return parsed as UIMessage;
    }
  } catch {
    // Fall through to plain text wrapper
  }
  return {
    id: `msg_${row.seq}`,
    role: row.role,
    parts: [{ type: 'text', text: row.message_text }],
  };
}

function normalizeStoredTurnExamId(raw: string | null | undefined): ExamCode {
  if (typeof raw !== 'string' || raw.trim().length === 0) return 'ccar-f';
  return normalizeExamCode(raw);
}

function mapStoredMessageRow(row: RawMessageRow): StoredMessageRow {
  const status = row.message_status === 'stopped' ? 'stopped' : null;
  return {
    id: Number(row.id),
    sessionId: row.session_id,
    turnId: row.turn_id,
    turnExamId: row.turn_id === null ? null : normalizeStoredTurnExamId(row.turn_exam_id),
    seq: Number(row.seq),
    role: row.role,
    messageText: row.message_text,
    message: parseStoredUiMessage(row),
    ...(status ? { messageStatus: status } : {}),
    ...(row.hidden_for_attempt_id ? { hiddenForAttemptId: row.hidden_for_attempt_id } : {}),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  };
}

function mapLessonProgressRow(row: RawLessonProgressRow): LessonProgressDTO {
  const completedBeats = safeParseJson<number[]>(row.completed_beats_json, [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => a - b);
  const lastQuizMissedBeats = [
    ...new Set(
      safeParseJson<number[]>(row.last_quiz_missed_beats_json ?? '[]', [])
        .map(Number)
        .filter((n) => Number.isInteger(n) && n >= 0)
    ),
  ].sort((a, b) => a - b);
  const rawCorrect = row.last_quiz_correct_count;
  const parsedCorrect =
    rawCorrect !== null && rawCorrect !== undefined && Number.isFinite(Number(rawCorrect))
      ? Number(rawCorrect)
      : null;
  const rawTotal = row.last_quiz_total_count;
  const parsedTotal =
    rawTotal !== null && rawTotal !== undefined && Number.isFinite(Number(rawTotal))
      ? Number(rawTotal)
      : null;

  return {
    learnerId: row.learner_id,
    lessonId: row.lesson_id,
    status: row.status,
    currentBeatIndex: Number(row.current_beat_index),
    totalBeats: Number(row.total_beats),
    completedBeats,
    completedAt: toIso(row.completed_at),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
    lastQuizCorrectCount: parsedCorrect,
    lastQuizTotalCount: parsedTotal,
    lastQuizMissedBeats,
    quizRetakeInProgress: Boolean(row.quiz_retake_in_progress),
  };
}

export async function findLessonSessionByLearnerAndLesson(
  learnerId: string,
  lessonId: string
): Promise<TutorSessionRow | null> {
  const res = await dbQuery<RawTutorSessionRow>(
    `SELECT id, learner_id, session_kind, lesson_id, attempt_id,
            pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
            lesson_view, quiz_question_index,
            compaction_summary_json, compaction_version, preloaded_at, preload_version,
            created_at, updated_at
       FROM tutor_sessions
      WHERE learner_id = $1
        AND session_kind = 'lesson'
        AND lesson_id = $2
      LIMIT 1`,
    [learnerId, lessonId]
  );
  return res.rows.length > 0 ? mapTutorSessionRow(res.rows[0]) : null;
}

export async function getTutorSessionForLearner(
  sessionId: string,
  learnerId: string
): Promise<TutorSessionRow | null> {
  const res = await dbQuery<RawTutorSessionRow>(
    `SELECT id, learner_id, session_kind, lesson_id, attempt_id, recall_date,
            pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
            lesson_view, quiz_question_index,
            compaction_summary_json, compaction_version, preloaded_at, preload_version,
            created_at, updated_at
       FROM tutor_sessions
      WHERE id = $1
        AND learner_id = $2
      LIMIT 1`,
    [sessionId, learnerId]
  );
  return res.rows.length > 0 ? mapTutorSessionRow(res.rows[0]) : null;
}

export async function createOrGetPinnedLessonSession(params: {
  learnerId: string;
  lessonId: string;
  pinnedContentReleaseId: string;
  pinnedCorpusNamespace: string;
  totalBeats: number;
  examCode?: ExamCode;
  fromQuestions?: boolean;
  fromLookup?: boolean;
}): Promise<{ session: TutorSessionRow; isNew: boolean; progress: LessonProgressDTO }> {
  const now = getServerClock().now();
  const safeTotalBeats = Math.max(1, params.totalBeats);
  const examCode: ExamCode = params.examCode ?? 'ccar-f';

  return withTransaction(async (client) => {
    const newId = `tsess_${crypto.randomUUID().replace(/-/g, '')}`;
    // Read-only lookup opens (#188) must not look like a fresh Step visit in
    // Course Home's #190 Priority 6 check (`tutor_sessions.updated_at > testCompletedAt`),
    // so seed a brand-new lookup session with epoch-0 `updated_at` until the Learner interacts.
    const initialUpdatedAt = params.fromLookup ? new Date(0) : now;
    const insertRes = await client.query<RawTutorSessionRow>(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id, attempt_id,
         pinned_content_release_id, pinned_corpus_namespace,
         current_beat_index, compaction_version, created_at, updated_at
       )
       VALUES ($1, $2, 'lesson', $3, NULL, $4, $5, 0, 0, $6, $7)
       ON CONFLICT (learner_id, lesson_id) WHERE session_kind = 'lesson'
       DO NOTHING
       RETURNING id, learner_id, session_kind, lesson_id, attempt_id,
                 pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
                 lesson_view, quiz_question_index,
                 compaction_summary_json, compaction_version, preloaded_at, preload_version,
                 created_at, updated_at`,
      [
        newId,
        params.learnerId,
        params.lessonId,
        params.pinnedContentReleaseId,
        params.pinnedCorpusNamespace,
        now,
        initialUpdatedAt,
      ]
    );

    let session: TutorSessionRow;
    let isNew = false;

    if (insertRes.rows.length === 1) {
      session = mapTutorSessionRow(insertRes.rows[0]);
      isNew = true;
    } else {
      const existingRes = await client.query<RawTutorSessionRow>(
        `SELECT id, learner_id, session_kind, lesson_id, attempt_id,
                pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
                lesson_view, quiz_question_index,
                compaction_summary_json, compaction_version, preloaded_at, preload_version,
                created_at, updated_at
           FROM tutor_sessions
          WHERE learner_id = $1
            AND session_kind = 'lesson'
            AND lesson_id = $2
          LIMIT 1`,
        [params.learnerId, params.lessonId]
      );
      session = mapTutorSessionRow(existingRes.rows[0]);
    }

    const skipWorkBump = Boolean(params.fromQuestions || params.fromLookup);
    // Initialize lesson_progress to in_progress (unless opened from /questions or lookup) and stamp
    // recency for the open exam in this single upsert (0 extra queries).
    const progRes =
      examCode === 'ccar-f'
        ? await client.query<RawLessonProgressRow>(
            `INSERT INTO lesson_progress (
               learner_id, lesson_id, status, current_beat_index, total_beats,
               completed_beats_json, updated_at, last_worked_at, worked_by_exam
             )
             VALUES (
               $1, $2,
               CASE WHEN $5::boolean THEN 'not_started' ELSE 'in_progress' END,
               0, $3, '[]', $4,
               CASE WHEN $5::boolean THEN NULL ELSE $4::timestamptz END,
               '{}'::jsonb
             )
             ON CONFLICT (learner_id, lesson_id) DO UPDATE
                SET status = CASE
                      WHEN lesson_progress.status = 'not_started' AND NOT $5::boolean THEN 'in_progress'
                      ELSE lesson_progress.status
                    END,
                    total_beats = GREATEST(lesson_progress.total_beats, EXCLUDED.total_beats),
                    updated_at = CASE
                      WHEN lesson_progress.status = 'not_started' AND NOT $5::boolean THEN EXCLUDED.updated_at
                      ELSE lesson_progress.updated_at
                    END,
                    last_worked_at = CASE
                      WHEN NOT $5::boolean AND (
                        lesson_progress.status = 'not_started'
                        OR (
                          lesson_progress.status = 'in_progress'
                          AND lesson_progress.last_worked_at IS NULL
                          AND NOT (lesson_progress.worked_by_exam ? 'ccar-f')
                        )
                      )
                      THEN EXCLUDED.last_worked_at
                      ELSE lesson_progress.last_worked_at
                    END
             RETURNING learner_id, lesson_id, status, current_beat_index, total_beats,
                       completed_beats_json, completed_at, updated_at,
                       last_quiz_correct_count, last_quiz_total_count,
                       last_quiz_missed_beats_json, quiz_retake_in_progress`,
            [params.learnerId, params.lessonId, safeTotalBeats, now, skipWorkBump]
          )
        : await client.query<RawLessonProgressRow>(
            `INSERT INTO lesson_progress (
               learner_id, lesson_id, status, current_beat_index, total_beats,
               completed_beats_json, updated_at, last_worked_at, worked_by_exam
             )
             VALUES (
               $1, $2,
               CASE WHEN $5::boolean THEN 'not_started' ELSE 'in_progress' END,
               0, $3, '[]', $4,
               NULL,
               CASE
                 WHEN $5::boolean THEN '{}'::jsonb
                 ELSE jsonb_build_object($6::text, to_jsonb($7::text))
               END
             )
             ON CONFLICT (learner_id, lesson_id) DO UPDATE
                SET status = CASE
                      WHEN lesson_progress.status = 'not_started' AND NOT $5::boolean THEN 'in_progress'
                      ELSE lesson_progress.status
                    END,
                    total_beats = GREATEST(lesson_progress.total_beats, EXCLUDED.total_beats),
                    worked_by_exam = CASE
                      WHEN NOT $5::boolean AND (
                        lesson_progress.status = 'not_started'
                        OR (
                          lesson_progress.status = 'in_progress'
                          AND NOT (lesson_progress.worked_by_exam ? $6::text)
                        )
                      )
                      THEN lesson_progress.worked_by_exam || EXCLUDED.worked_by_exam
                      ELSE lesson_progress.worked_by_exam
                    END
             RETURNING learner_id, lesson_id, status, current_beat_index, total_beats,
                       completed_beats_json, completed_at, updated_at,
                       last_quiz_correct_count, last_quiz_total_count,
                       last_quiz_missed_beats_json, quiz_retake_in_progress`,
            [
              params.learnerId,
              params.lessonId,
              safeTotalBeats,
              now,
              skipWorkBump,
              examCode,
              now.toISOString(),
            ]
          );

    return {
      session,
      isNew,
      progress: mapLessonProgressRow(progRes.rows[0]),
    };
  });
}

export async function markTutorSessionPreloaded(
  sessionId: string,
  preloadVersion?: number,
  options?: { preserveUpdatedAt?: boolean }
): Promise<void> {
  const now = getServerClock().now();
  const updatedAtClause = options?.preserveUpdatedAt ? '' : ',\n            updated_at = $2';
  if (preloadVersion !== undefined) {
    await dbQuery(
      `UPDATE tutor_sessions
          SET preloaded_at = COALESCE(preloaded_at, $2),
              preload_version = GREATEST(preload_version, $3)${updatedAtClause}
        WHERE id = $1`,
      [sessionId, now, preloadVersion]
    );
    return;
  }
  await dbQuery(
    `UPDATE tutor_sessions
        SET preloaded_at = COALESCE(preloaded_at, $2)${updatedAtClause}
      WHERE id = $1`,
    [sessionId, now]
  );
}

export async function listTutorSessionCitations(sessionId: string): Promise<CitationRecord[]> {
  const res = await dbQuery<RawCitationRow>(
    `SELECT citation_index, chunk_id, content_sha256, doc_slug, section_key,
            doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage,
            ${MARK_EXCERPTS_COLUMN}
       FROM citations
      WHERE session_id = $1
      ORDER BY citation_index ASC`,
    [sessionId]
  );
  return res.rows.map(mapCitationRow);
}

export async function listTutorSessionCitationsInTx(
  client: PoolClient,
  sessionId: string
): Promise<CitationRecord[]> {
  const res = await client.query<RawCitationRow>(
    `SELECT citation_index, chunk_id, content_sha256, doc_slug, section_key,
            doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage
       FROM citations
      WHERE session_id = $1
      ORDER BY citation_index ASC`,
    [sessionId]
  );
  return res.rows.map(mapCitationRow);
}

/** Full text by number, for the numbers that have it. Server only. */
export type StoredPassages = Map<number, SourcePassagePart[]>;

export function passagesOf(rows: readonly CitationRow[]): StoredPassages {
  return new Map(
    rows.flatMap((row) => (row.parts ? [[row.record.index, row.parts] as const] : []))
  );
}

const CITATION_SECTIONS_SQL = `
  SELECT citation_index, chunk_id, content_sha256, doc_slug, section_key,
         doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage,
         passage_parts, section_identity
    FROM citations
   WHERE session_id = $1
   ORDER BY citation_index ASC`;

export async function listCitationRows(sessionId: string): Promise<CitationRow[]> {
  const res = await dbQuery<RawCitationSectionRow>(CITATION_SECTIONS_SQL, [sessionId]);
  return res.rows.map(mapCitationSectionRow);
}

async function listCitationRowsInTx(client: PoolClient, sessionId: string): Promise<CitationRow[]> {
  const res = await client.query<RawCitationSectionRow>(CITATION_SECTIONS_SQL, [sessionId]);
  return res.rows.map(mapCitationSectionRow);
}

/** Inserts or updates citations in one statement, in the order given. */
async function writeCitationRowsInTx(
  client: PoolClient,
  sessionId: string,
  rows: readonly CitationRow[],
  now: Date
): Promise<void> {
  if (rows.length === 0) return;
  await client.query(
    `INSERT INTO citations (
       session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
       doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage,
       passage_parts, section_identity, created_at
     )
     SELECT $1, r.*, $3::timestamptz
       FROM jsonb_to_recordset($2::jsonb) AS r(
         citation_index INTEGER, chunk_id TEXT, content_sha256 TEXT, doc_slug TEXT,
         section_key TEXT, doc_title TEXT, heading_path TEXT, citation_url TEXT, excerpt TEXT,
         corpus_version TEXT, source_stage TEXT, passage_parts JSONB, section_identity TEXT
       )
     ON CONFLICT (session_id, citation_index) DO UPDATE
       SET chunk_id = EXCLUDED.chunk_id,
           content_sha256 = EXCLUDED.content_sha256,
           citation_url = EXCLUDED.citation_url,
           excerpt = EXCLUDED.excerpt,
           source_stage = EXCLUDED.source_stage,
           passage_parts = EXCLUDED.passage_parts,
           section_identity = EXCLUDED.section_identity`,
    [
      sessionId,
      JSON.stringify(
        rows.map(({ record, parts, sectionIdentity }) => ({
          citation_index: record.index,
          chunk_id: record.chunkId,
          content_sha256: record.contentSha256,
          doc_slug: record.docSlug,
          section_key: record.sectionKey,
          doc_title: record.docTitle,
          heading_path: record.headingPath,
          citation_url: record.citationUrl,
          excerpt: record.excerpt,
          corpus_version: record.corpusVersion,
          source_stage: record.sourceStage,
          passage_parts: parts,
          section_identity: sectionIdentity,
        }))
      ),
      now,
    ]
  );
}

/** Runs `change` on the citations of a session while no one else can number a source in it. */
async function withLockedCitations<T>(
  sessionId: string,
  fence: TurnFenceSpec | undefined,
  change: (client: PoolClient, rows: CitationRow[], now: Date) => Promise<T>
): Promise<T> {
  return withTransaction(async (client) => {
    const sessRes = await client.query<{ id: string; learner_id: string }>(
      `SELECT id, learner_id FROM tutor_sessions WHERE id = $1 FOR NO KEY UPDATE`,
      [sessionId]
    );
    const now = await resolveAuthoritativeTxNow(client);
    if (fence) {
      const sessRow = sessRes.rows[0];
      if (!sessRow) {
        throw new TurnFencedError('Tutor session no longer exists.');
      }
      await assertTurnFenceInTx(client, {
        sessionId,
        sessionLearnerId: sessRow.learner_id,
        fence,
        now,
      });
    }
    return change(client, await listCitationRowsInTx(client, sessionId), now);
  });
}

export interface UpsertTutorCitationsResult {
  allCitations: CitationRecord[];
  addedCitations: CitationRecord[];
  rejectedCount: number;
  resolvedByChunk: Array<{ chunk: RetrievedChunk; citation: CitationRecord }>;
  passages: StoredPassages;
}

/**
 * Persists server-verified official citations for a tutor_sessions row:
 * - Strictly enforces isAllowedOfficialUrl on every chunk.
 * - Gives each section one [n]: parts of a section that is already cited join its number.
 * - Allocates a NEW monotonic [n+1] handle when the text or URL of a part changes in a newer
 *   corpus while preserving historical [m] citations untouched.
 */
export async function upsertTutorSessionCitations(
  sessionId: string,
  chunks: RetrievedChunk[],
  sourceStage: 'preload' | 'search_docs',
  defaultCorpusVersion: string,
  options?: {
    fencedTurn?: TurnFenceSpec;
  }
): Promise<UpsertTutorCitationsResult> {
  const allowed = chunks.filter((chunk) => isAllowedOfficialUrl(chunk.citationUrl));
  const sections = groupChunksBySection(allowed, defaultCorpusVersion);

  return withLockedCitations(sessionId, options?.fencedTurn, async (client, existing, now) => {
    const { rows, changed, indices } = numberSections(existing, sections, {
      stage: sourceStage,
      restage: ['step_source'],
    });
    await writeCitationRowsInTx(client, sessionId, changed, now);

    const known = new Set(existing.map((row) => row.record.index));
    const citationByIndex = new Map(rows.map((row) => [row.record.index, row.record]));
    const citationBySection = new Map(
      sections.map((section, i) => [section.sectionKey, citationByIndex.get(indices[i])!])
    );
    return {
      allCitations: rows.map((row) => row.record),
      addedCitations: changed.map((row) => row.record).filter((c) => !known.has(c.index)),
      rejectedCount: chunks.length - allowed.length,
      resolvedByChunk: allowed.map((chunk) => ({
        chunk,
        citation: citationBySection.get(chunk.sectionKey)!,
      })),
      passages: passagesOf(rows),
    };
  });
}

export interface NumberedStepSources {
  allCitations: CitationRecord[];
  /** Citations the browser doesn't have yet, or has with another passage. */
  changedCitations: CitationRecord[];
  /** The number of each source, in the order given. */
  indices: number[];
  passages: StoredPassages;
}

/**
 * Gives every source of a Step its number in the conversation. A number without a mark yet
 * shows the part closest to the Step. Writes only when a number is new or changes, so asking
 * again on the same Step costs no transaction.
 */
export async function numberStepSources(params: {
  sessionId: string;
  /** The session's citations as just read. */
  rows: readonly CitationRow[];
  sources: readonly StepSource[];
  /** Everything the Learner can already open a mark in: messages and widgets. */
  shownContent: readonly unknown[];
  fencedTurn: TurnFenceSpec;
}): Promise<NumberedStepSources> {
  const sections = params.sources.map(sectionOfStepSource);
  // A mark is `[3]` inside a text. A list of numbers in a widget's data follows `":`.
  const used = new Set(
    params.shownContent.flatMap((content) =>
      [...(JSON.stringify(content) ?? '').matchAll(/(?<!":)\[(\d{1,3})\]/g)].map(([, n]) => Number(n))
    )
  );
  const number = (rows: readonly CitationRow[]) =>
    numberSections(rows, sections, {
      stage: 'step_source',
      restage: [],
      movable: (index) => !used.has(index),
    });

  let numbered = number(params.rows);
  if (numbered.changed.length > 0) {
    numbered = await withLockedCitations(
      params.sessionId,
      params.fencedTurn,
      async (client, rows, now) => {
        const current = number(rows);
        await writeCitationRowsInTx(client, params.sessionId, current.changed, now);
        return current;
      }
    );
  }
  return {
    allCitations: numbered.rows.map((row) => row.record),
    changedCitations: numbered.changed.map((row) => row.record),
    indices: numbered.indices,
    passages: passagesOf(numbered.rows),
  };
}

function collectBracketCitationHandles(text: string, out: Set<number>): void {
  const bracketRe = /\[(\d{1,3})\]/g;
  let match: RegExpExecArray | null;
  while ((match = bracketRe.exec(text)) !== null) {
    const num = Number(match[1]);
    if (Number.isInteger(num) && num > 0) out.add(num);
  }
  const indexFieldRe = /"citationIndex"\s*:\s*(\d{1,3})\b/g;
  while ((match = indexFieldRe.exec(text)) !== null) {
    const num = Number(match[1]);
    if (Number.isInteger(num) && num > 0) out.add(num);
  }
}

function collectSurfaceCitationIndices(node: unknown, out: Set<number>): void {
  if (typeof node === 'string') {
    collectBracketCitationHandles(node, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectSurfaceCitationIndices(item, out);
    }
    return;
  }
  for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
    if ((key === 'citations' || key === 'citationIndices') && Array.isArray(val)) {
      for (const entry of val) {
        if (typeof entry === 'number' && Number.isInteger(entry) && entry > 0) {
          out.add(entry);
        } else if (typeof entry === 'string') {
          const parsed = Number(entry.trim());
          if (Number.isInteger(parsed) && parsed > 0) out.add(parsed);
          collectBracketCitationHandles(entry, out);
        }
      }
      continue;
    }
    collectSurfaceCitationIndices(val, out);
  }
}

function extractReferencedCitationIndices(
  messageTexts: ReadonlyArray<string>,
  surfaceJsonTexts: ReadonlyArray<string>
): Set<number> {
  const referenced = new Set<number>();
  for (const text of messageTexts) {
    collectBracketCitationHandles(text, referenced);
  }
  for (const rawJson of surfaceJsonTexts) {
    if (!rawJson) continue;
    try {
      collectSurfaceCitationIndices(JSON.parse(rawJson), referenced);
    } catch {
      collectBracketCitationHandles(rawJson, referenced);
    }
  }
  return referenced;
}

export interface RefreshTutorPreloadCitationsResult {
  refreshed: boolean;
  allCitations: CitationRecord[];
  rejectedCount: number;
}

/**
 * Atomically persists or refreshes a Lesson session's preloaded citations and advances
 * `tutor_sessions.preload_version` in one transaction:
 * - On an untouched session (zero messages, surfaces, or search_docs citations), replaces
 *   stale preload rows cleanly at [1..N].
 * - On a session with existing messages, surfaces, or search_docs citations:
 *   - NEVER renumbers or mutates any citation referenced by old messages/surfaces or search_docs.
 *   - Keeps overlapping sections at their existing index and ensures `source_stage = 'preload'`.
 *   - Preserves referenced non-overlapping old preload citations at their exact original index
 *     (demoted to `source_stage = 'search_docs'` so old message [n] pills still open while
 *      excluding them from the Tutor's active preload block).
 *   - Prunes unreferenced stale preload rows and inserts new preload sections at strictly
 *     monotonic indices > maxExistingIndex with `source_stage = 'preload'`.
 */
/**
 * In-transaction core of `refreshTutorSessionPreloadCitations` so both standalone preload
 * refreshes (#59) and atomic release migrations (#62) share the exact same historical
 * citation preservation algorithm without nested pool checkouts.
 */
export async function refreshTutorSessionPreloadCitationsInTx(
  client: PoolClient,
  params: {
    sessionId: string;
    chunks: ReadonlyArray<RetrievedChunk>;
    defaultCorpusVersion: string;
    targetPreloadVersion?: number;
    forceRefresh?: boolean;
    skipLock?: boolean;
    preserveUpdatedAt?: boolean;
  }
): Promise<RefreshTutorPreloadCitationsResult> {
  const now = getServerClock().now();
  const targetVersion = params.targetPreloadVersion ?? CURRENT_LESSON_PRELOAD_VERSION;

  const sessRes = await client.query<{
    id: string;
    preloaded_at: Date | string | null;
    preload_version: number;
  }>(
    `SELECT id, preloaded_at, preload_version
       FROM tutor_sessions
      WHERE id = $1${params.skipLock ? '' : '\n      FOR NO KEY UPDATE'}`,
    [params.sessionId]
  );
  if (sessRes.rows.length === 0) {
    return { refreshed: false, allCitations: [], rejectedCount: 0 };
  }
  const sessRow = sessRes.rows[0];

  const existingRows = await listCitationRowsInTx(client, params.sessionId);
  const existingCitations = existingRows.map((row) => row.record);

  if (
    !params.forceRefresh &&
    sessRow.preloaded_at &&
    Number(sessRow.preload_version ?? 1) >= targetVersion
  ) {
    return { refreshed: false, allCitations: existingCitations, rejectedCount: 0 };
  }

  const allowed = params.chunks.filter((chunk) => isAllowedOfficialUrl(chunk.citationUrl));
  const rejectedCount = params.chunks.length - allowed.length;
  const incoming = groupChunksBySection(allowed, params.defaultCorpusVersion);

  // If the corpus returned 0 valid chunks, preserve any existing citations untouched.
  if (incoming.length === 0) {
    await client.query(
      `UPDATE tutor_sessions
          SET preloaded_at = ${params.forceRefresh ? '$2' : 'COALESCE(preloaded_at, $2)'},
              preload_version = GREATEST(preload_version, $3),
              updated_at = $2
        WHERE id = $1`,
      [params.sessionId, now, targetVersion]
    );
    return { refreshed: true, allCitations: existingCitations, rejectedCount };
  }

  // Run sequentially on transactional PoolClient (never Promise.all on a PoolClient).
  const msgRes = await client.query<{ turn_id: string | null; message_text: string }>(
    `SELECT turn_id, message_text FROM messages WHERE session_id = $1`,
    [params.sessionId]
  );
  const surfRes = await client.query<{ public_snapshot_json: string; state_json: string }>(
    `SELECT public_snapshot_json, state_json FROM surfaces WHERE session_id = $1`,
    [params.sessionId]
  );
  const turnsExistRes = await client.query<{ has_turns: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM turns WHERE session_id = $1) AS has_turns`,
    [params.sessionId]
  );

  const messageTexts = msgRes.rows.map((r) => r.message_text);
  const surfaceJsonTexts = surfRes.rows.flatMap((r) => [
    r.public_snapshot_json,
    r.state_json,
  ]);
  const referencedIndices = extractReferencedCitationIndices(messageTexts, surfaceJsonTexts);
  const hasSearchDocs = existingCitations.some((c) => c.sourceStage !== 'preload');
  const hasTurns = Boolean(turnsExistRes.rows[0]?.has_turns);
  const hasConversationMessages = msgRes.rows.some((r) => {
    if (r.turn_id !== null) return true;
    try {
      const parsed = JSON.parse(r.message_text) as { id?: unknown };
      if (typeof parsed?.id === 'string' && parsed.id.startsWith('step_opener_')) {
        return false;
      }
    } catch {
      // Non-JSON legacy message row counts as conversation history
    }
    return true;
  });
  const hasHistoricalState =
    hasConversationMessages || hasSearchDocs || hasTurns || referencedIndices.size > 0;

  const number = (rows: readonly CitationRow[]) =>
    numberSections(rows, incoming, { stage: 'preload', restage: ['search_docs', 'step_source'] });
  const kept = number(existingRows);
  let refreshedRows: CitationRow[];

  if (!hasHistoricalState) {
    const alreadyInOrder =
      existingRows.length === incoming.length &&
      kept.indices.every((index, i) => index === i + 1);
    const inOrder = alreadyInOrder ? kept : number([]);
    if (!alreadyInOrder && existingRows.length > 0) {
      await client.query(
        `DELETE FROM citations WHERE session_id = $1 AND source_stage = 'preload'`,
        [params.sessionId]
      );
    }
    await writeCitationRowsInTx(client, params.sessionId, inOrder.changed, now);
    refreshedRows = inOrder.rows;
  } else {
    const wanted = new Set(kept.indices);
    const outdated = kept.rows.filter(
      (row) => row.record.sourceStage === 'preload' && !wanted.has(row.record.index)
    );
    const demoted = outdated
      .filter((row) => referencedIndices.has(row.record.index))
      .map((row) => ({ ...row, record: { ...row.record, sourceStage: 'search_docs' as const } }));
    const pruned = outdated
      .map((row) => row.record.index)
      .filter((index) => !referencedIndices.has(index));

    if (pruned.length > 0) {
      await client.query(
        `DELETE FROM citations WHERE session_id = $1 AND citation_index = ANY($2::int[])`,
        [params.sessionId, pruned]
      );
    }
    const demotedByIndex = new Map(demoted.map((row) => [row.record.index, row]));
    await writeCitationRowsInTx(
      client,
      params.sessionId,
      [
        ...demoted,
        ...kept.changed.filter(
          ({ record }) => !demotedByIndex.has(record.index) && !pruned.includes(record.index)
        ),
      ],
      now
    );
    refreshedRows = kept.rows
      .filter((row) => !pruned.includes(row.record.index))
      .map((row) => demotedByIndex.get(row.record.index) ?? row);
  }

  await client.query(
    `UPDATE tutor_sessions
        SET preloaded_at = ${params.forceRefresh ? '$2' : 'COALESCE(preloaded_at, $2)'},
            preload_version = GREATEST(preload_version, $3)${params.preserveUpdatedAt ? '' : ',\n            updated_at = $2'}
      WHERE id = $1`,
    [params.sessionId, now, targetVersion]
  );

  return {
    refreshed: true,
    allCitations: refreshedRows.map((row) => row.record),
    rejectedCount,
  };
}

export async function refreshTutorSessionPreloadCitations(params: {
  sessionId: string;
  chunks: ReadonlyArray<RetrievedChunk>;
  defaultCorpusVersion: string;
  targetPreloadVersion?: number;
  preserveUpdatedAt?: boolean;
}): Promise<RefreshTutorPreloadCitationsResult> {
  return withTransaction((client) =>
    refreshTutorSessionPreloadCitationsInTx(client, params)
  );
}

export async function listTutorSessionMessages(sessionId: string): Promise<StoredMessageRow[]> {
  const now = getServerClock().now();
  const res = await dbQuery<RawMessageRow>(
    `SELECT m.id, m.session_id, m.turn_id, m.seq, m.role, m.message_text,
            m.message_status, m.hidden_for_attempt_id, m.created_at,
            CASE
              WHEN m.turn_id IS NULL THEN NULL
              ELSE COALESCE(NULLIF(BTRIM(t.exam_id), ''), 'ccar-f')
            END AS turn_exam_id
       FROM messages m
       LEFT JOIN turns t
         ON t.id = m.turn_id
      WHERE m.session_id = $1
        AND (
          m.hidden_for_attempt_id IS NULL
          OR NOT EXISTS (
            SELECT 1
              FROM attempts a
             WHERE a.id = m.hidden_for_attempt_id
               AND a.status = 'in_progress'
               AND (a.expires_at IS NULL OR a.expires_at > $2)
          )
        )
      ORDER BY m.seq ASC`,
    [sessionId, now]
  );
  return res.rows.map(mapStoredMessageRow);
}

export function buildMessageStatusMaps(messages: ReadonlyArray<StoredMessageRow>): {
  messageSeqs: Record<string, number>;
  messageStatuses: Record<string, StoredMessageStatus>;
} {
  const messageSeqs: Record<string, number> = {};
  const messageStatuses: Record<string, StoredMessageStatus> = {};
  for (const row of messages) {
    if (row.message.id) {
      messageSeqs[row.message.id] = row.seq;
      if (row.messageStatus) {
        messageStatuses[row.message.id] = row.messageStatus;
      }
    }
  }
  return { messageSeqs, messageStatuses };
}

export async function getLessonProgressRecord(
  learnerId: string,
  lessonId: string
): Promise<LessonProgressRecord | null> {
  const res = await dbQuery<RawLessonProgressRow>(
    `SELECT learner_id, lesson_id, status, current_beat_index, total_beats,
            completed_beats_json, completed_at, updated_at,
            last_worked_at, worked_by_exam,
            last_quiz_correct_count, last_quiz_total_count,
            last_quiz_missed_beats_json, quiz_retake_in_progress
       FROM lesson_progress
      WHERE learner_id = $1 AND lesson_id = $2
      LIMIT 1`,
    [learnerId, lessonId]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  return {
    progress: mapLessonProgressRow(row),
    lastWorkedAt: toIso(row.last_worked_at),
    workedByExam: parseWorkedByExam(row.worked_by_exam),
  };
}

export async function getLessonProgress(
  learnerId: string,
  lessonId: string
): Promise<LessonProgressDTO | null> {
  const record = await getLessonProgressRecord(learnerId, lessonId);
  return record ? record.progress : null;
}

export type MigrateUnfinishedLessonSessionResult =
  | {
      outcome: 'migrated';
      session: TutorSessionRow;
      progress: LessonProgressDTO;
      previousReleaseId: string;
      previousCorpusNamespace: string;
      previousBeatIndex: number;
    }
  | {
      outcome: 'already_current' | 'skipped_completed' | 'deferred_running_turn' | 'not_found';
      session: TutorSessionRow | null;
      progress: LessonProgressDTO | null;
    };

/**
 * Atomically moves an unfinished Lesson session (`status !== 'completed'`) to the target
 * active `(content_release_id, pinecone_namespace)` under global lock order:
 * `learners FOR UPDATE` -> `tutor_sessions FOR NO KEY UPDATE` -> `lesson_progress FOR UPDATE`.
 *
 * Defers migration (`deferred_running_turn`) if a Tutor turn is actively running on this
 * session so in-flight turns complete consistently against their pinned release/citations.
 * Returns `already_current` if a concurrent tab already migrated the session, and
 * `skipped_completed` if the Lesson was completed before or during the lock wait.
 */
export async function migrateUnfinishedLessonSession(params: {
  sessionId: string;
  learnerId: string;
  targetContentReleaseId: string;
  targetCorpusNamespace: string;
  newTotalBeats: number;
  examCode?: ExamCode;
  skipWorkBump?: boolean;
  resolveBeatIndex: (currentBeatIndex: number) => number;
  resolveCompletedBeats?: (completedBeats: number[]) => number[];
  markPreloadPending?: boolean;
  onMigratedInTx?: (
    client: PoolClient,
    txState: {
      session: TutorSessionRow;
      progress: LessonProgressDTO;
      previousReleaseId: string;
      previousCorpusNamespace: string;
      previousBeatIndex: number;
      migratedBeatIndex: number;
      now: Date;
    }
  ) => Promise<void>;
}): Promise<MigrateUnfinishedLessonSessionResult> {
  const safeTotalBeats = Math.max(1, params.newTotalBeats);
  const examCode: ExamCode = params.examCode ?? 'ccar-f';
  const skipWorkBump = Boolean(params.skipWorkBump);

  return withLearnerSerializationLock(params.learnerId, async (client) => {
    const now = await resolveAuthoritativeTxNow(client);

    const sessRes = await client.query<RawTutorSessionRow>(
      `SELECT id, learner_id, session_kind, lesson_id, attempt_id,
              pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
              lesson_view, quiz_question_index,
              compaction_summary_json, compaction_version, preloaded_at, preload_version,
              created_at, updated_at
         FROM tutor_sessions
        WHERE id = $1
          AND learner_id = $2
          AND session_kind = 'lesson'
        FOR NO KEY UPDATE`,
      [params.sessionId, params.learnerId]
    );
    if (sessRes.rows.length === 0 || !sessRes.rows[0].lesson_id) {
      return { outcome: 'not_found', session: null, progress: null };
    }
    const lockedSession = mapTutorSessionRow(sessRes.rows[0]);
    const lessonId = lockedSession.lessonId!;

    const progRes = await client.query<RawLessonProgressRow>(
      `SELECT learner_id, lesson_id, status, current_beat_index, total_beats,
              completed_beats_json, completed_at, updated_at,
              last_worked_at, worked_by_exam,
              last_quiz_correct_count, last_quiz_total_count,
              last_quiz_missed_beats_json, quiz_retake_in_progress
         FROM lesson_progress
        WHERE learner_id = $1 AND lesson_id = $2
        FOR UPDATE`,
      [params.learnerId, lessonId]
    );
    const lockedProgress =
      progRes.rows.length > 0 ? mapLessonProgressRow(progRes.rows[0]) : null;

    if (
      lockedSession.pinnedContentReleaseId === params.targetContentReleaseId &&
      lockedSession.pinnedCorpusNamespace === params.targetCorpusNamespace
    ) {
      return {
        outcome: 'already_current',
        session: lockedSession,
        progress: lockedProgress,
      };
    }

    if (lockedProgress?.status === 'completed') {
      return {
        outcome: 'skipped_completed',
        session: lockedSession,
        progress: lockedProgress,
      };
    }

    // Defer release migration while an active Tutor turn is running on this session
    // so the in-flight turn finishes consistently against its pinned release & citations.
    const runningTurnCheck = await client.query<{ ok: number }>(
      `SELECT 1 AS ok
         FROM turns
        WHERE session_id = $1
          AND status = 'running'
          AND lease_expires_at > $2
        LIMIT 1`,
      [lockedSession.id, now]
    );
    if (runningTurnCheck.rows.length > 0) {
      return {
        outcome: 'deferred_running_turn',
        session: lockedSession,
        progress: lockedProgress,
      };
    }

    const previousBeatIndex = lockedProgress?.currentBeatIndex ?? lockedSession.currentBeatIndex;
    const rawTargetBeatIndex = params.resolveBeatIndex(previousBeatIndex);
    const migratedBeatIndex = Math.max(0, Math.min(rawTargetBeatIndex, safeTotalBeats - 1));

    const rawRemappedCompleted = params.resolveCompletedBeats
      ? params.resolveCompletedBeats(lockedProgress?.completedBeats ?? [])
      : (lockedProgress?.completedBeats ?? []);
    const filteredCompletedBeats = [
      ...new Set(
        rawRemappedCompleted.filter(
          (idx) => Number.isInteger(idx) && idx >= 0 && idx < safeTotalBeats
        )
      ),
    ].sort((a, b) => a - b);
    const nextStatus: LessonProgressStatus =
      lockedProgress && lockedProgress.status !== 'not_started'
        ? lockedProgress.status
        : skipWorkBump
          ? 'not_started'
          : 'in_progress';

    const updatedSessRes = await client.query<RawTutorSessionRow>(
      `UPDATE tutor_sessions
          SET pinned_content_release_id = $2,
              pinned_corpus_namespace = $3,
              current_beat_index = $4,
              preloaded_at = CASE WHEN $5::boolean THEN NULL ELSE preloaded_at END,
              updated_at = $6
        WHERE id = $1
        RETURNING id, learner_id, session_kind, lesson_id, attempt_id,
                  pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
                  lesson_view, quiz_question_index,
                  compaction_summary_json, compaction_version, preloaded_at, preload_version,
                  created_at, updated_at`,
      [
        lockedSession.id,
        params.targetContentReleaseId,
        params.targetCorpusNamespace,
        migratedBeatIndex,
        Boolean(params.markPreloadPending),
        now,
      ]
    );
    let updatedSession = mapTutorSessionRow(updatedSessRes.rows[0]);

    const updatedProgRes =
      examCode === 'ccar-f'
        ? await client.query<RawLessonProgressRow>(
            `INSERT INTO lesson_progress (
               learner_id, lesson_id, status, current_beat_index, total_beats,
               completed_beats_json, updated_at, last_worked_at, worked_by_exam
             )
             VALUES (
               $1, $2, $3, $4, $5, $6, $7,
               CASE WHEN $8::boolean THEN NULL ELSE $7::timestamptz END,
               '{}'::jsonb
             )
             ON CONFLICT (learner_id, lesson_id) DO UPDATE
                SET status = EXCLUDED.status,
                    current_beat_index = EXCLUDED.current_beat_index,
                    total_beats = EXCLUDED.total_beats,
                    completed_beats_json = EXCLUDED.completed_beats_json,
                    updated_at = EXCLUDED.updated_at,
                    last_worked_at = CASE
                      WHEN NOT $8::boolean AND (
                        lesson_progress.status = 'not_started'
                        OR (
                          lesson_progress.status = 'in_progress'
                          AND lesson_progress.last_worked_at IS NULL
                          AND NOT (lesson_progress.worked_by_exam ? 'ccar-f')
                        )
                      )
                      THEN EXCLUDED.last_worked_at
                      ELSE lesson_progress.last_worked_at
                    END
             RETURNING learner_id, lesson_id, status, current_beat_index, total_beats,
                       completed_beats_json, completed_at, updated_at,
                       last_quiz_correct_count, last_quiz_total_count,
                       last_quiz_missed_beats_json, quiz_retake_in_progress`,
            [
              params.learnerId,
              lessonId,
              nextStatus,
              migratedBeatIndex,
              safeTotalBeats,
              JSON.stringify(filteredCompletedBeats),
              now,
              skipWorkBump,
            ]
          )
        : await client.query<RawLessonProgressRow>(
            `INSERT INTO lesson_progress (
               learner_id, lesson_id, status, current_beat_index, total_beats,
               completed_beats_json, updated_at, last_worked_at, worked_by_exam
             )
             VALUES (
               $1, $2, $3, $4, $5, $6, $7,
               NULL,
               CASE
                 WHEN $8::boolean THEN '{}'::jsonb
                 ELSE jsonb_build_object($9::text, to_jsonb($10::text))
               END
             )
             ON CONFLICT (learner_id, lesson_id) DO UPDATE
                SET status = EXCLUDED.status,
                    current_beat_index = EXCLUDED.current_beat_index,
                    total_beats = EXCLUDED.total_beats,
                    completed_beats_json = EXCLUDED.completed_beats_json,
                    worked_by_exam = CASE
                      WHEN NOT $8::boolean AND (
                        lesson_progress.status = 'not_started'
                        OR (
                          lesson_progress.status = 'in_progress'
                          AND NOT (lesson_progress.worked_by_exam ? $9::text)
                        )
                      )
                      THEN lesson_progress.worked_by_exam || EXCLUDED.worked_by_exam
                      ELSE lesson_progress.worked_by_exam
                    END
             RETURNING learner_id, lesson_id, status, current_beat_index, total_beats,
                       completed_beats_json, completed_at, updated_at,
                       last_quiz_correct_count, last_quiz_total_count,
                       last_quiz_missed_beats_json, quiz_retake_in_progress`,
            [
              params.learnerId,
              lessonId,
              nextStatus,
              migratedBeatIndex,
              safeTotalBeats,
              JSON.stringify(filteredCompletedBeats),
              now,
              skipWorkBump,
              examCode,
              now.toISOString(),
            ]
          );
    const updatedProgress = mapLessonProgressRow(updatedProgRes.rows[0]);

    if (params.onMigratedInTx) {
      await params.onMigratedInTx(client, {
        session: updatedSession,
        progress: updatedProgress,
        previousReleaseId: lockedSession.pinnedContentReleaseId,
        previousCorpusNamespace: lockedSession.pinnedCorpusNamespace,
        previousBeatIndex,
        migratedBeatIndex,
        now,
      });

      const rereadSess = await client.query<RawTutorSessionRow>(
        `SELECT id, learner_id, session_kind, lesson_id, attempt_id,
                pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
                lesson_view, quiz_question_index,
                compaction_summary_json, compaction_version, preloaded_at, preload_version,
                created_at, updated_at
           FROM tutor_sessions
          WHERE id = $1`,
        [lockedSession.id]
      );
      if (rereadSess.rows.length > 0) {
        updatedSession = mapTutorSessionRow(rereadSess.rows[0]);
      }
    }

    return {
      outcome: 'migrated',
      session: updatedSession,
      progress: updatedProgress,
      previousReleaseId: lockedSession.pinnedContentReleaseId,
      previousCorpusNamespace: lockedSession.pinnedCorpusNamespace,
      previousBeatIndex,
    };
  });
}

export type LessonProgressAction =
  | { action: 'advance_beat'; beatIndex?: number }
  | { action: 'go_to_beat'; beatIndex: number }
  | { action: 'complete_lesson' }
  | { action: 'start_quiz'; questionIndex?: number }
  | { action: 'go_to_quiz_question'; questionIndex: number }
  | { action: 'retake_quiz' };

export type UpdateLessonProgressResult =
  | {
      ok: true;
      progress: LessonProgressDTO;
      lessonView: LessonViewMode;
      quizQuestionIndex: number;
      previousBeatIndex: number;
      pinnedContentReleaseId: string;
    }
  | {
      ok: false;
      code:
        | 'SESSION_NOT_FOUND'
        | 'INVALID_BEAT'
        | 'NO_QUIZ'
        | 'QUIZ_INCOMPLETE'
        | 'INVALID_QUIZ_QUESTION';
      error: string;
    }
  | {
      ok: false;
      code: 'RELEASE_CHANGED';
      error: string;
      currentContentReleaseId: string;
    };

function extractRawQuizSurfaceGrading(row: {
  widget_kind: string;
  state_json: string;
}): { isCorrect: boolean } | null {
  if (row.widget_kind !== 'concept_check') return null;
  const parsed = safeParseJson<Record<string, unknown>>(row.state_json, {});
  const raw = parsed.grading ?? parsed.result ?? parsed.lastResult;
  if (
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).submissionId === 'string' &&
    typeof (raw as Record<string, unknown>).isCorrect === 'boolean'
  ) {
    return { isCorrect: Boolean((raw as Record<string, unknown>).isCorrect) };
  }
  return null;
}

function isRawQuizSurfaceRowGraded(row: {
  widget_kind: string;
  state_json: string;
}): boolean {
  return extractRawQuizSurfaceGrading(row) !== null;
}

export async function applyLessonProgressMutation(params: {
  sessionId: string;
  learnerId: string;
  beats: TeachingBeatDTO[];
  mutation: LessonProgressAction;
  examCode?: ExamCode;
  quizCount?: number;
  quizSurfaceIds?: ReadonlyArray<string>;
  quizQuestions?: ReadonlyArray<Pick<LessonQuizQuestionMetaDTO, 'surfaceId' | 'coversBeatIndex'>>;
  allQuizQuestionsGraded?: boolean;
  expectedPinnedContentReleaseId?: string;
  fencedTurn?: { turnId: string; expectedGeneration: number };
  calendarCtx?: ClientCalendarContext | null;
  skipRecall?: boolean;
  fromQuestions?: boolean;
  onLockedBeforeCommit?: (
    client: PoolClient,
    txState: {
      session: TutorSessionRow;
      progress: LessonProgressDTO;
      previousBeatIndex: number;
      nextBeatIndex: number;
      nextLessonView: LessonViewMode;
      nextQuizQuestionIndex: number;
      now: Date;
    }
  ) => Promise<void>;
}): Promise<UpdateLessonProgressResult | { ok: false; code: 'FENCED'; error: string }> {
  const totalBeats = Math.max(1, params.beats.length);
  const quizSurfaceIds = params.quizSurfaceIds ?? [];
  const quizCount = Math.max(0, params.quizCount ?? quizSurfaceIds.length);
  const hasQuiz = quizCount > 0;
  const examCode: ExamCode = params.examCode ?? 'ccar-f';

  return withTransaction(async (client) => {
    const sessRes = await client.query<RawTutorSessionRow>(
      `SELECT id, learner_id, session_kind, lesson_id, attempt_id,
              pinned_content_release_id, pinned_corpus_namespace, current_beat_index,
              lesson_view, quiz_question_index,
              compaction_summary_json, compaction_version, preloaded_at, preload_version,
              created_at, updated_at
         FROM tutor_sessions
        WHERE id = $1 AND learner_id = $2 AND session_kind = 'lesson'
        FOR NO KEY UPDATE`,
      [params.sessionId, params.learnerId]
    );
    if (sessRes.rows.length === 0 || !sessRes.rows[0].lesson_id) {
      return { ok: false, code: 'SESSION_NOT_FOUND', error: 'Lesson session not found' };
    }
    const lockedSession = mapTutorSessionRow(sessRes.rows[0]);
    const lessonId = lockedSession.lessonId!;
    const now = await resolveAuthoritativeTxNow(client);

    if (
      params.expectedPinnedContentReleaseId &&
      lockedSession.pinnedContentReleaseId !== params.expectedPinnedContentReleaseId
    ) {
      return {
        ok: false,
        code: 'RELEASE_CHANGED',
        error: 'Lesson content release changed concurrently',
        currentContentReleaseId: lockedSession.pinnedContentReleaseId,
      };
    }

    // Optional generation fencing when called from an in-flight Tutor tool
    if (params.fencedTurn) {
      const turnCheck = await client.query<{ id: string }>(
        `SELECT id
           FROM turns
          WHERE id = $1
            AND session_id = $2
            AND status = 'running'
            AND generation = $3
          FOR UPDATE`,
        [params.fencedTurn.turnId, params.sessionId, params.fencedTurn.expectedGeneration]
      );
      if (turnCheck.rows.length === 0) {
        return { ok: false, code: 'FENCED', error: 'Turn was stopped or superseded' };
      }
    }

    const skipWorkBump =
      params.mutation.action === 'go_to_beat' && Boolean(params.fromQuestions);
    const nowIso = now.toISOString();

    const progRes =
      examCode === 'ccar-f'
        ? await client.query<RawLessonProgressRow>(
            `INSERT INTO lesson_progress (
               learner_id, lesson_id, status, current_beat_index, total_beats,
               completed_beats_json, updated_at, last_worked_at, worked_by_exam
             )
             VALUES (
               $1, $2,
               CASE WHEN $5::boolean THEN 'not_started' ELSE 'in_progress' END,
               0, $3, '[]', $4,
               CASE WHEN $5::boolean THEN NULL ELSE $4::timestamptz END,
               '{}'::jsonb
             )
             ON CONFLICT (learner_id, lesson_id) DO UPDATE
                SET total_beats = EXCLUDED.total_beats
             RETURNING learner_id, lesson_id, status, current_beat_index, total_beats,
                       completed_beats_json, completed_at, updated_at,
                       last_quiz_correct_count, last_quiz_total_count,
                       last_quiz_missed_beats_json, quiz_retake_in_progress`,
            [params.learnerId, lessonId, totalBeats, now, skipWorkBump]
          )
        : await client.query<RawLessonProgressRow>(
            `INSERT INTO lesson_progress (
               learner_id, lesson_id, status, current_beat_index, total_beats,
               completed_beats_json, updated_at, last_worked_at, worked_by_exam
             )
             VALUES (
               $1, $2,
               CASE WHEN $5::boolean THEN 'not_started' ELSE 'in_progress' END,
               0, $3, '[]', $4,
               NULL,
               CASE
                 WHEN $5::boolean THEN '{}'::jsonb
                 ELSE jsonb_build_object($6::text, to_jsonb($7::text))
               END
             )
             ON CONFLICT (learner_id, lesson_id) DO UPDATE
                SET total_beats = EXCLUDED.total_beats
             RETURNING learner_id, lesson_id, status, current_beat_index, total_beats,
                       completed_beats_json, completed_at, updated_at,
                       last_quiz_correct_count, last_quiz_total_count,
                       last_quiz_missed_beats_json, quiz_retake_in_progress`,
            [params.learnerId, lessonId, totalBeats, now, skipWorkBump, examCode, nowIso]
          );

    const current = mapLessonProgressRow(progRes.rows[0]);
    const previousBeatIndex = current.currentBeatIndex;
    const completedSet = new Set<number>(current.completedBeats);
    let nextBeatIndex = current.currentBeatIndex;
    let nextStatus: LessonProgressStatus =
      !skipWorkBump && current.status === 'not_started' ? 'in_progress' : current.status;
    let completedAt: Date | null = current.completedAt ? new Date(current.completedAt) : null;
    let nextLessonView: LessonViewMode = lockedSession.lessonView;
    let nextQuizQuestionIndex = lockedSession.quizQuestionIndex;
    let nextLastQuizCorrectCount: number | null = current.lastQuizCorrectCount ?? null;
    let nextLastQuizTotalCount: number | null = current.lastQuizTotalCount ?? null;
    let nextLastQuizMissedBeats: number[] = current.lastQuizMissedBeats ?? [];
    let nextQuizRetakeInProgress = Boolean(current.quizRetakeInProgress);

    const closingBeatIndex = totalBeats - 1;
    const mutation = params.mutation;

    if (mutation.action === 'advance_beat') {
      const targetIdx = mutation.beatIndex ?? current.currentBeatIndex;
      if (targetIdx < 0 || targetIdx >= totalBeats) {
        return { ok: false, code: 'INVALID_BEAT', error: `Invalid beat index ${targetIdx}` };
      }
      completedSet.add(targetIdx);
      if (targetIdx === current.currentBeatIndex && current.currentBeatIndex < closingBeatIndex) {
        nextBeatIndex = current.currentBeatIndex + 1;
      }
      // Only keep lessonView = 'step' when already on a step; never pull 'quiz' or 'complete'
      // backwards on a stale concurrent advance_beat (explicit navigation uses go_to_beat).
      if (lockedSession.lessonView === 'step') {
        nextLessonView = 'step';
      }
    } else if (mutation.action === 'go_to_beat') {
      const targetIdx = mutation.beatIndex;
      if (targetIdx < 0 || targetIdx >= totalBeats) {
        return { ok: false, code: 'INVALID_BEAT', error: `Invalid beat index ${targetIdx}` };
      }
      nextBeatIndex = targetIdx;
      nextLessonView = 'step';
    } else if (mutation.action === 'start_quiz') {
      if (!hasQuiz) {
        return {
          ok: false,
          code: 'NO_QUIZ',
          error: 'This lesson is missing its required quiz questions.',
        };
      }
      if (current.currentBeatIndex === closingBeatIndex) {
        completedSet.add(closingBeatIndex);
      }
      nextLessonView = 'quiz';
      let targetQuestionIndex = mutation.questionIndex;
      if (targetQuestionIndex === undefined && quizSurfaceIds.length > 0) {
        const surfRes = await client.query<{
          surface_id: string;
          widget_kind: string;
          state_json: string;
        }>(
          `SELECT surface_id, widget_kind, state_json
             FROM surfaces
            WHERE session_id = $1
              AND surface_id = ANY($2::text[])`,
          [params.sessionId, [...quizSurfaceIds]]
        );
        const byId = new Map(surfRes.rows.map((r) => [r.surface_id, r]));
        targetQuestionIndex = 0;
        for (let i = 0; i < quizSurfaceIds.length; i += 1) {
          const row = byId.get(quizSurfaceIds[i]);
          if (!row || !isRawQuizSurfaceRowGraded(row)) {
            targetQuestionIndex = i;
            break;
          }
        }
      }
      nextQuizQuestionIndex = Math.max(
        0,
        Math.min(targetQuestionIndex ?? 0, quizCount - 1)
      );
    } else if (mutation.action === 'go_to_quiz_question') {
      if (!hasQuiz) {
        return {
          ok: false,
          code: 'NO_QUIZ',
          error: 'This lesson is missing its required quiz questions.',
        };
      }
      if (mutation.questionIndex < 0 || mutation.questionIndex >= quizCount) {
        return {
          ok: false,
          code: 'INVALID_QUIZ_QUESTION',
          error: `Invalid quiz question index ${mutation.questionIndex}`,
        };
      }
      nextLessonView = 'quiz';
      nextQuizQuestionIndex = mutation.questionIndex;
    } else if (mutation.action === 'retake_quiz') {
      if (!hasQuiz) {
        return {
          ok: false,
          code: 'NO_QUIZ',
          error: 'This lesson is missing its required quiz questions.',
        };
      }
      nextLessonView = 'quiz';
      nextQuizQuestionIndex = 0;
      nextQuizRetakeInProgress = true;
    } else if (mutation.action === 'complete_lesson') {
      if (!hasQuiz) {
        return {
          ok: false,
          code: 'NO_QUIZ',
          error: 'This lesson is missing its required quiz questions.',
        };
      }
      let allGraded: boolean;
      if (quizSurfaceIds.length > 0) {
        // Authoritatively inspect surfaces inside the tutor_sessions lock (parsing TEXT state_json in JS)
        const surfRes = await client.query<{
          surface_id: string;
          widget_kind: string;
          state_json: string;
        }>(
          `SELECT surface_id, widget_kind, state_json
             FROM surfaces
            WHERE session_id = $1
              AND surface_id = ANY($2::text[])`,
          [params.sessionId, [...quizSurfaceIds]]
        );
        const byId = new Map(surfRes.rows.map((r) => [r.surface_id, r]));
        const beatIndexBySurfaceId = new Map(
          (params.quizQuestions ?? []).map((q) => [q.surfaceId, q.coversBeatIndex])
        );
        let gradedCorrectCount = 0;
        const missedBeatsSet = new Set<number>();
        allGraded = true;
        for (const sid of quizSurfaceIds) {
          const row = byId.get(sid);
          const grading = row ? extractRawQuizSurfaceGrading(row) : null;
          if (!grading) {
            allGraded = false;
            break;
          }
          if (grading.isCorrect) {
            gradedCorrectCount += 1;
          } else {
            const coversIdx = beatIndexBySurfaceId.get(sid);
            if (typeof coversIdx === 'number' && Number.isInteger(coversIdx) && coversIdx >= 0) {
              missedBeatsSet.add(coversIdx);
            }
          }
        }
        if (allGraded) {
          nextLastQuizCorrectCount = gradedCorrectCount;
          nextLastQuizTotalCount = quizSurfaceIds.length;
          nextLastQuizMissedBeats = [...missedBeatsSet].sort((a, b) => a - b);
        }
      } else {
        allGraded = Boolean(params.allQuizQuestionsGraded);
      }
      if (!allGraded) {
        return {
          ok: false,
          code: 'QUIZ_INCOMPLETE',
          error: `Answer all ${quizCount} quiz questions before finishing the lesson.`,
        };
      }
      completedSet.add(closingBeatIndex);
      nextStatus = 'completed';
      completedAt = completedAt ?? now;
      nextLessonView = 'complete';
      nextQuizRetakeInProgress = false;
    }

    const sortedCompleted = [...completedSet].sort((a, b) => a - b);

    const updatedProgRes =
      examCode === 'ccar-f'
        ? await client.query<RawLessonProgressRow>(
            `UPDATE lesson_progress
                SET status = $3,
                    current_beat_index = $4,
                    total_beats = $5,
                    completed_beats_json = $6,
                    completed_at = $7,
                    updated_at = CASE WHEN $13::boolean THEN updated_at ELSE $8 END,
                    last_worked_at = CASE WHEN $13::boolean THEN last_worked_at ELSE $8 END,
                    last_quiz_correct_count = $9,
                    last_quiz_total_count = $10,
                    last_quiz_missed_beats_json = $11,
                    quiz_retake_in_progress = $12
              WHERE learner_id = $1 AND lesson_id = $2
              RETURNING learner_id, lesson_id, status, current_beat_index, total_beats,
                        completed_beats_json, completed_at, updated_at,
                        last_quiz_correct_count, last_quiz_total_count,
                        last_quiz_missed_beats_json, quiz_retake_in_progress`,
            [
              params.learnerId,
              lessonId,
              nextStatus,
              nextBeatIndex,
              totalBeats,
              JSON.stringify(sortedCompleted),
              completedAt,
              now,
              nextLastQuizCorrectCount,
              nextLastQuizTotalCount,
              JSON.stringify(nextLastQuizMissedBeats),
              nextQuizRetakeInProgress,
              skipWorkBump,
            ]
          )
        : await client.query<RawLessonProgressRow>(
            `UPDATE lesson_progress
                SET status = $3,
                    current_beat_index = $4,
                    total_beats = $5,
                    completed_beats_json = $6,
                    completed_at = $7,
                    worked_by_exam = CASE
                      WHEN $12::boolean THEN worked_by_exam
                      ELSE worked_by_exam || jsonb_build_object($13::text, to_jsonb($14::text))
                    END,
                    last_quiz_correct_count = $8,
                    last_quiz_total_count = $9,
                    last_quiz_missed_beats_json = $10,
                    quiz_retake_in_progress = $11
              WHERE learner_id = $1 AND lesson_id = $2
              RETURNING learner_id, lesson_id, status, current_beat_index, total_beats,
                        completed_beats_json, completed_at, updated_at,
                        last_quiz_correct_count, last_quiz_total_count,
                        last_quiz_missed_beats_json, quiz_retake_in_progress`,
            [
              params.learnerId,
              lessonId,
              nextStatus,
              nextBeatIndex,
              totalBeats,
              JSON.stringify(sortedCompleted),
              completedAt,
              nextLastQuizCorrectCount,
              nextLastQuizTotalCount,
              JSON.stringify(nextLastQuizMissedBeats),
              nextQuizRetakeInProgress,
              skipWorkBump,
              examCode,
              nowIso,
            ]
          );

    if (mutation.action === 'complete_lesson' && !params.skipRecall) {
      await recordLessonFinishedInTx(client, {
        learnerId: params.learnerId,
        lessonId,
        calendarCtx: params.calendarCtx ?? null,
        now,
      });
    }

    await client.query(
      `UPDATE tutor_sessions
          SET current_beat_index = $2,
              lesson_view = $3,
              quiz_question_index = $4,
              updated_at = $5
        WHERE id = $1`,
      [params.sessionId, nextBeatIndex, nextLessonView, nextQuizQuestionIndex, now]
    );

    const updatedProgress = mapLessonProgressRow(updatedProgRes.rows[0]);

    if (params.onLockedBeforeCommit) {
      await params.onLockedBeforeCommit(client, {
        session: lockedSession,
        progress: updatedProgress,
        previousBeatIndex,
        nextBeatIndex,
        nextLessonView,
        nextQuizQuestionIndex,
        now,
      });
    }

    return {
      ok: true,
      progress: updatedProgress,
      lessonView: nextLessonView,
      quizQuestionIndex: nextQuizQuestionIndex,
      previousBeatIndex,
      pinnedContentReleaseId: lockedSession.pinnedContentReleaseId,
    };
  });
}

// ============================================================================
// Turn Lease Admission, Learner-Row Serialization, Stop Fencing & Finalization
// ============================================================================

export type AdmitTurnResult =
  | { admitted: true; turn: TurnSummaryDTO }
  | {
      admitted: false;
      reason: 'ASSESSMENT_LOCK_ACTIVE';
      activeAttempt: ActiveAssessmentAttemptSummary;
    }
  | {
      admitted: false;
      reason:
        | 'TURN_LOCK_CONFLICT'
        | 'LOGICAL_TURN_ALREADY_COMPLETED'
        | 'LOGICAL_TURN_ALREADY_USED';
      existingTurn: TurnSummaryDTO;
    };

const TURN_SELECT_COLUMNS = `id, session_id, learner_id, logical_turn_id, generation, status,
                lease_expires_at, finish_reason, input_tokens, completion_tokens,
                cached_tokens, resolved_namespace, submission_id, show_another_way,
                user_message_json, partial_assistant_text, anchor_seq, has_visible_output,
                estimated_input_tokens, estimated_completion_tokens, hidden_for_attempt_id,
                beat_index, beat_id, lesson_view, exam_id,
                created_at, updated_at`;

const PRE_EXECUTION_FAILURE_REASONS = [
  'session_load_failed',
  'reservation_error',
  'submission_link_error',
  'submission_link_conflict',
  'guest_message_limit_reached',
  'starts_per_minute_exceeded',
  'daily_logical_turns_exceeded',
  'daily_completion_tokens_exceeded',
  'guest_daily_spend_cap_reached',
  'aggregate_daily_spend_cap_reached',
  'aggregate_monthly_spend_cap_reached',
  'assessment_lock_active',
  'turn_fenced',
  'in_flight_turn_exceeded',
] as const;

export async function admitTutorTurn(params: {
  sessionId: string;
  learnerId: string;
  logicalTurnId: string;
  resolvedNamespace: string;
  examId?: ExamCode | string | null;
  submissionId?: string | null;
  showAnotherWay?: boolean;
  userMessageJson?: string | null;
  beatIndex?: number | null;
  beatId?: string | null;
  lessonView?: LessonViewMode | null;
  leaseDurationMs?: number;
  allowIncompleteRetry?: boolean;
}): Promise<AdmitTurnResult> {
  const allowIncompleteRetry = params.allowIncompleteRetry === true;
  const leaseDurationMs = params.leaseDurationMs ?? DEFAULT_TURN_LEASE_MS;

  return withLearnerSerializationLock(params.learnerId, async (client) => {
    // Resolve authoritative server timestamp AFTER acquiring learners FOR UPDATE
    const now = await resolveAuthoritativeTxNow(client);
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);

    // If a custom test hook was registered, run it explicitly before inspecting attempts.
    if (hasCustomLazyAttemptExpiryHandler()) {
      await runLazyAttemptExpiryHookInTx(client, params.learnerId, now);
    }

    // Collapse stale-turn expiry, active/overdue assessment check, running-turn check,
    // completed logical-turn check, prior incomplete metadata inheritance, and
    // next-generation computation into ONE round trip inside the learner row lock.
    const preflightRes = await client.query<{
      active_attempt_json: RawActiveAttemptRow | null;
      has_overdue_attempt: boolean;
      running_turn_json: RawTurnRow | null;
      completed_turn_json: RawTurnRow | null;
      reused_turn_json: RawTurnRow | null;
      prior_incomplete_json: {
        show_another_way?: boolean;
        anchor_seq?: number | null;
        user_message_json?: string | null;
        beat_index?: number | null;
        beat_id?: string | null;
        lesson_view?: string | null;
        exam_id?: string | null;
      } | null;
      max_gen: string | number | null;
      next_anchor_seq: string | number | null;
    }>(
      `WITH expired AS (
         UPDATE turns
            SET status = 'failed',
                finish_reason = 'lease_expired',
                generation = generation + 1,
                updated_at = $3
          WHERE learner_id = $1
            AND status = 'running'
            AND lease_expires_at <= $3
          RETURNING id
       ),
       active_attempt AS (
         SELECT
           a.id,
           a.form_id,
           a.form_kind,
           a.topic_id,
           cr.exam_id,
           COALESCE(c.exam_guide_version, c_rel.exam_guide_version) AS exam_guide_version,
           af.title,
           af.stable_form_id,
           af.display_order,
           af.form_role,
           t.title AS topic_title,
           NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title,
           sibling_tests.test_number,
           sibling_tests.total_tests_in_topic,
           a.started_at,
           a.expires_at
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
           LEFT JOIN LATERAL (
             SELECT exam_guide_version
               FROM courses
              WHERE content_release_id = a.pinned_content_release_id
              LIMIT 1
           ) c_rel ON TRUE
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
          WHERE a.learner_id = $1
            AND a.status = 'in_progress'
          LIMIT 1
       ),
       running_turn AS (
         SELECT ${TURN_SELECT_COLUMNS}
           FROM turns
          WHERE learner_id = $1
            AND status = 'running'
            AND lease_expires_at > $3
          LIMIT 1
       ),
       completed_turn AS (
         SELECT ${TURN_SELECT_COLUMNS}
           FROM turns
          WHERE session_id = $2
            AND logical_turn_id = $4
            AND status = 'completed'
          ORDER BY generation DESC
          LIMIT 1
       ),
       reused_turn AS (
         SELECT ${TURN_SELECT_COLUMNS}
           FROM turns
          WHERE learner_id = $1
            AND logical_turn_id = $4
            AND NOT (status = 'running' AND lease_expires_at <= $3)
            AND (
              session_id <> $2
              OR (status = 'stopped' AND (has_visible_output = TRUE OR $5::boolean = FALSE))
              OR (status IN ('incomplete_length', 'incomplete_empty') AND $5::boolean = FALSE)
              OR (
                status = 'failed'
                AND $5::boolean = FALSE
                AND COALESCE(finish_reason, '') <> 'lease_expired'
                AND (
                  EXISTS (
                    SELECT 1
                      FROM spend_reservations sr
                     WHERE sr.turn_id = turns.id
                       AND sr.status IN ('settled', 'ceiling_retained')
                  )
                  OR EXISTS (
                    SELECT 1
                      FROM messages m
                     WHERE m.turn_id = turns.id
                  )
                )
              )
            )
          ORDER BY generation DESC, created_at DESC
          LIMIT 1
       ),
       prior_incomplete AS (
         SELECT show_another_way, anchor_seq, user_message_json, beat_index, beat_id, lesson_view, exam_id
           FROM turns
          WHERE session_id = $2
            AND logical_turn_id = $4
            AND (
              status IN ('incomplete_length', 'incomplete_empty', 'failed')
              OR (status = 'stopped' AND has_visible_output = FALSE)
              OR (status = 'running' AND lease_expires_at <= $3)
            )
          ORDER BY generation DESC, created_at DESC
          LIMIT 1
       ),
       gen_calc AS (
         SELECT MAX(
           CASE
             WHEN learner_id = $1 AND status = 'running' AND lease_expires_at <= $3
               THEN generation + 1
             ELSE generation
           END
         ) AS max_gen
           FROM turns
          WHERE session_id = $2
            AND logical_turn_id = $4
       )
       SELECT
         (SELECT row_to_json(active_attempt) FROM active_attempt) AS active_attempt_json,
         EXISTS (
           SELECT 1
             FROM attempts
            WHERE learner_id = $1
              AND status = 'in_progress'
              AND expires_at IS NOT NULL
              AND expires_at <= $3
         ) AS has_overdue_attempt,
         (SELECT row_to_json(running_turn) FROM running_turn) AS running_turn_json,
         (SELECT row_to_json(completed_turn) FROM completed_turn) AS completed_turn_json,
         (SELECT row_to_json(reused_turn) FROM reused_turn) AS reused_turn_json,
         (SELECT row_to_json(prior_incomplete) FROM prior_incomplete) AS prior_incomplete_json,
         (SELECT max_gen FROM gen_calc) AS max_gen,
         GREATEST(
           COALESCE((SELECT MAX(seq) FROM messages WHERE session_id = $2), 0),
           COALESCE((SELECT MAX(anchor_seq + 1) FROM turns WHERE session_id = $2 AND anchor_seq IS NOT NULL), 0)
         ) + 1 AS next_anchor_seq`,
      [params.learnerId, params.sessionId, now, params.logicalTurnId, allowIncompleteRetry]
    );

    const preflight = preflightRes.rows[0];
    let activeAttempt: ActiveAssessmentAttemptSummary | null = null;

    if (
      preflight?.has_overdue_attempt &&
      isLazyAttemptExpiryEnabled() &&
      !hasCustomLazyAttemptExpiryHandler()
    ) {
      await runLazyAttemptExpiryHookInTx(client, params.learnerId, now);
      activeAttempt = await getActiveAssessmentAttemptInTx(client, params.learnerId, now);
    } else if (preflight?.active_attempt_json) {
      activeAttempt = mapActiveAttemptRow(preflight.active_attempt_json, now.getTime());
    }

    if (activeAttempt) {
      return {
        admitted: false,
        reason: 'ASSESSMENT_LOCK_ACTIVE',
        activeAttempt,
      };
    }

    if (preflight?.running_turn_json) {
      return {
        admitted: false,
        reason: 'TURN_LOCK_CONFLICT',
        existingTurn: mapTurnRow(preflight.running_turn_json),
      };
    }

    if (preflight?.completed_turn_json) {
      return {
        admitted: false,
        reason: 'LOGICAL_TURN_ALREADY_COMPLETED',
        existingTurn: mapTurnRow(preflight.completed_turn_json),
      };
    }

    if (preflight?.reused_turn_json) {
      return {
        admitted: false,
        reason: 'LOGICAL_TURN_ALREADY_USED',
        existingTurn: mapTurnRow(preflight.reused_turn_json),
      };
    }

    const prior = allowIncompleteRetry ? preflight?.prior_incomplete_json : null;
    const nextGeneration = Number(preflight?.max_gen ?? 0) + 1;
    const effectiveShowAnotherWay =
      Boolean(params.showAnotherWay) || Boolean(prior?.show_another_way);
    const effectiveAnchorSeq =
      prior?.anchor_seq !== null && prior?.anchor_seq !== undefined
        ? Number(prior.anchor_seq)
        : Number(preflight?.next_anchor_seq ?? 1);
    const effectiveUserMessageJson = params.userMessageJson ?? prior?.user_message_json ?? null;
    const effectiveBeatIndex =
      params.beatIndex !== undefined && params.beatIndex !== null
        ? params.beatIndex
        : prior?.beat_index !== undefined && prior?.beat_index !== null
          ? Number(prior.beat_index)
          : null;
    const effectiveBeatId = params.beatId ?? prior?.beat_id ?? null;
    const effectiveLessonView = params.lessonView ?? prior?.lesson_view ?? null;
    const effectiveExamId: ExamCode =
      typeof params.examId === 'string' && params.examId.trim().length > 0
        ? normalizeExamCode(params.examId)
        : prior?.exam_id
          ? normalizeStoredTurnExamId(prior.exam_id)
          : 'ccar-f';
    const turnId = `turn_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const insertRes = await client.query<RawTurnRow>(
      `INSERT INTO turns (
         id, session_id, learner_id, logical_turn_id, generation, status,
         lease_expires_at, resolved_namespace, submission_id, show_another_way,
         user_message_json, anchor_seq, beat_index, beat_id, lesson_view,
         exam_id, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, 'running', $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16)
       RETURNING ${TURN_SELECT_COLUMNS}`,
      [
        turnId,
        params.sessionId,
        params.learnerId,
        params.logicalTurnId,
        nextGeneration,
        leaseExpiresAt,
        params.resolvedNamespace,
        params.submissionId ?? null,
        effectiveShowAnotherWay,
        effectiveUserMessageJson,
        effectiveAnchorSeq,
        effectiveBeatIndex,
        effectiveBeatId,
        effectiveLessonView,
        effectiveExamId,
        now,
      ]
    );

    return { admitted: true, turn: mapTurnRow(insertRes.rows[0]) };
  });
}

async function allocateNextTurnAnchorSeqInTx(
  client: PoolClient,
  sessionId: string
): Promise<number> {
  const res = await client.query<{ max_seq: number | null }>(
    `SELECT GREATEST(
       COALESCE((SELECT MAX(seq) FROM messages WHERE session_id = $1), 0),
       COALESCE((SELECT MAX(anchor_seq + 1) FROM turns WHERE session_id = $1 AND anchor_seq IS NOT NULL), 0)
     ) AS max_seq`,
    [sessionId]
  );
  return Number(res.rows[0]?.max_seq ?? 0) + 1;
}

/**
 * Reserves `anchor_seq` (keeping the Q&A strictly above any later concurrent Step openers)
 * and persists the sanitized user question + input token estimate on the running `turns` row.
 */
export async function startRunningTurnTracking(params: {
  turnId: string;
  sessionId: string;
  learnerId: string;
  expectedGeneration: number;
  userMessageJson: string | null;
  estimatedInputTokens?: number | null;
}): Promise<{ ok: boolean; anchorSeq: number | null }> {
  return withTransaction(async (client) => {
    await client.query(
      `SELECT id FROM tutor_sessions WHERE id = $1 AND learner_id = $2 FOR NO KEY UPDATE`,
      [params.sessionId, params.learnerId]
    );
    const now = await resolveAuthoritativeTxNow(client);

    const existingRes = await client.query<{ anchor_seq: number | null }>(
      `SELECT anchor_seq
         FROM turns
        WHERE id = $1
          AND session_id = $2
          AND status = 'running'
          AND generation = $3
        LIMIT 1`,
      [params.turnId, params.sessionId, params.expectedGeneration]
    );
    if (existingRes.rows.length === 0) {
      return { ok: false, anchorSeq: null };
    }

    const anchorSeq =
      existingRes.rows[0].anchor_seq !== null && existingRes.rows[0].anchor_seq !== undefined
        ? Number(existingRes.rows[0].anchor_seq)
        : await allocateNextTurnAnchorSeqInTx(client, params.sessionId);

    const upd = await client.query<{ anchor_seq: number | null }>(
      `UPDATE turns
          SET anchor_seq = $4,
              user_message_json = COALESCE($5, user_message_json),
              estimated_input_tokens = COALESCE($6, estimated_input_tokens),
              updated_at = $7
        WHERE id = $1
          AND session_id = $2
          AND status = 'running'
          AND generation = $3
        RETURNING anchor_seq`,
      [
        params.turnId,
        params.sessionId,
        params.expectedGeneration,
        anchorSeq,
        params.userMessageJson,
        params.estimatedInputTokens ?? null,
        now,
      ]
    );
    if (upd.rows.length === 0) {
      return { ok: false, anchorSeq: null };
    }
    return { ok: true, anchorSeq: Number(upd.rows[0].anchor_seq) };
  });
}

/**
 * Incrementally persists the running turn's visible assistant text and estimated token counts,
 * strictly fenced by `(status = 'running' AND generation = expectedGeneration)`.
 */
export async function saveRunningTurnProgressFenced(params: {
  turnId: string;
  sessionId: string;
  expectedGeneration: number;
  partialAssistantText?: string | null;
  hasVisibleOutput?: boolean;
  estimatedCompletionTokens?: number | null;
  estimatedInputTokens?: number | null;
}): Promise<boolean> {
  const now = getServerClock().now();
  const res = await dbQuery<{ id: string }>(
    `UPDATE turns
        SET partial_assistant_text = COALESCE($4, partial_assistant_text),
            has_visible_output = (has_visible_output OR $5::boolean),
            estimated_completion_tokens = CASE
              WHEN $6::integer IS NULL THEN estimated_completion_tokens
              ELSE GREATEST(COALESCE(estimated_completion_tokens, 0), $6::integer)
            END,
            estimated_input_tokens = COALESCE($7, estimated_input_tokens),
            updated_at = $8
      WHERE id = $1
        AND session_id = $2
        AND status = 'running'
        AND generation = $3
      RETURNING id`,
    [
      params.turnId,
      params.sessionId,
      params.expectedGeneration,
      params.partialAssistantText ?? null,
      Boolean(params.hasVisibleOutput),
      params.estimatedCompletionTokens ?? null,
      params.estimatedInputTokens ?? null,
      now,
    ]
  );
  return res.rows.length > 0;
}

async function allocateSafeMessageSeqInTx(
  client: PoolClient,
  sessionId: string,
  preferredSeq: number | null | undefined
): Promise<number> {
  if (typeof preferredSeq === 'number' && Number.isInteger(preferredSeq) && preferredSeq >= 1) {
    const taken = await client.query<{ ok: number }>(
      `SELECT 1 AS ok FROM messages WHERE session_id = $1 AND seq = $2 LIMIT 1`,
      [sessionId, preferredSeq]
    );
    if (taken.rows.length === 0) {
      return preferredSeq;
    }
  }
  const maxRes = await client.query<{ max_seq: number | null }>(
    `SELECT MAX(seq) AS max_seq FROM messages WHERE session_id = $1`,
    [sessionId]
  );
  return Number(maxRes.rows[0]?.max_seq ?? 0) + 1;
}

/**
 * Commits the user question + partial assistant reply (`message_status = 'stopped'`) into
 * `messages` when a turn is stopped AFTER visible text has arrived. Caller MUST already hold
 * `tutor_sessions FOR NO KEY UPDATE` (or `FOR UPDATE`).
 */
export async function commitStoppedTurnMessagesInTx(
  client: PoolClient,
  params: {
    turnRow: RawTurnRow;
    now: Date;
    hiddenForAttemptId?: string | null;
  }
): Promise<boolean> {
  const { turnRow, now } = params;
  const visibleText = turnRow.partial_assistant_text ?? '';
  if (!turnRow.has_visible_output || visibleText.trim().length === 0) {
    return false;
  }

  const hiddenAttemptId = params.hiddenForAttemptId ?? turnRow.hidden_for_attempt_id ?? null;
  const baseAnchor =
    turnRow.anchor_seq !== null && turnRow.anchor_seq !== undefined
      ? Number(turnRow.anchor_seq)
      : null;

  // Insert user message (idempotent per logical_turn_id)
  if (turnRow.user_message_json) {
    const existingUserMsg = await client.query<{ ok: number }>(
      `SELECT 1 AS ok
         FROM messages m
         JOIN turns t ON t.id = m.turn_id
        WHERE m.session_id = $1
          AND t.session_id = $1
          AND t.logical_turn_id = $2
          AND m.role = 'user'
        LIMIT 1`,
      [turnRow.session_id, turnRow.logical_turn_id]
    );
    if (existingUserMsg.rows.length === 0) {
      const userSeq = await allocateSafeMessageSeqInTx(client, turnRow.session_id, baseAnchor);
      await client.query(
        `INSERT INTO messages (session_id, turn_id, seq, role, message_text, message_status, hidden_for_attempt_id, created_at)
         VALUES ($1, $2, $3, 'user', $4, NULL, $5, $6)`,
        [turnRow.session_id, turnRow.id, userSeq, turnRow.user_message_json, hiddenAttemptId, now]
      );
    }
  }

  // Insert partial assistant message with message_status = 'stopped'
  const existingAsstMsg = await client.query<{ ok: number }>(
    `SELECT 1 AS ok
       FROM messages
      WHERE session_id = $1
        AND turn_id = $2
        AND role = 'assistant'
      LIMIT 1`,
    [turnRow.session_id, turnRow.id]
  );
  if (existingAsstMsg.rows.length === 0) {
    const asstSeq = await allocateSafeMessageSeqInTx(
      client,
      turnRow.session_id,
      baseAnchor !== null ? baseAnchor + 1 : null
    );
    const partialUiMessage: UIMessage = {
      id: `asst_stop_${turnRow.id.slice(-10)}_${crypto.randomUUID().replace(/-/g, '').slice(0, 6)}`,
      role: 'assistant',
      parts: [{ type: 'text', text: visibleText }],
    };
    await client.query(
      `INSERT INTO messages (session_id, turn_id, seq, role, message_text, message_status, hidden_for_attempt_id, created_at)
       VALUES ($1, $2, $3, 'assistant', $4, 'stopped', $5, $6)`,
      [
        turnRow.session_id,
        turnRow.id,
        asstSeq,
        JSON.stringify(partialUiMessage),
        hiddenAttemptId,
        now,
      ]
    );
  }

  await client.query(`UPDATE tutor_sessions SET updated_at = $2 WHERE id = $1`, [
    turnRow.session_id,
    now,
  ]);
  return true;
}

/**
 * Atomically stops a running turn and increments its generation counter under the
 * learner -> tutor_sessions lock hierarchy so any in-flight/stalled worker is fenced
 * and cannot commit late writes. If visible assistant text had already arrived, keeps
 * the question + partial reply in `messages` (`message_status = 'stopped'`).
 */
export async function stopRunningTutorTurn(params: {
  sessionId: string;
  learnerId: string;
  turnId?: string;
  logicalTurnId?: string;
  visibleAssistantText?: string | null;
  userMessageJson?: string | null;
  hiddenForAttemptId?: string | null;
}): Promise<TurnSummaryDTO | null> {
  const snapshotText =
    typeof params.visibleAssistantText === 'string' && params.visibleAssistantText.trim().length > 0
      ? params.visibleAssistantText
      : null;
  const snapshotHasVisible = snapshotText !== null;

  return withTransaction(async (client) => {
    // Acyclic global lock hierarchy: learners -> tutor_sessions -> turns -> messages
    await client.query(`SELECT id FROM learners WHERE id = $1 FOR NO KEY UPDATE`, [params.learnerId]);
    await client.query(
      `SELECT id FROM tutor_sessions WHERE id = $1 AND learner_id = $2 FOR NO KEY UPDATE`,
      [params.sessionId, params.learnerId]
    );
    const now = await resolveAuthoritativeTxNow(client);
    const fallbackAnchorSeq =
      params.userMessageJson || snapshotHasVisible
        ? await allocateNextTurnAnchorSeqInTx(client, params.sessionId)
        : null;

    const res = params.turnId
      ? await client.query<RawTurnRow>(
          `UPDATE turns
              SET status = 'stopped',
                  generation = generation + 1,
                  finish_reason = 'stopped',
                  partial_assistant_text = COALESCE($5, partial_assistant_text),
                  has_visible_output = (has_visible_output OR $6::boolean),
                  user_message_json = COALESCE($7, user_message_json),
                  hidden_for_attempt_id = COALESCE($8, hidden_for_attempt_id),
                  anchor_seq = COALESCE(anchor_seq, $9),
                  updated_at = $4
            WHERE id = $1
              AND session_id = $2
              AND learner_id = $3
              AND status = 'running'
            RETURNING ${TURN_SELECT_COLUMNS}`,
          [
            params.turnId,
            params.sessionId,
            params.learnerId,
            now,
            snapshotText,
            snapshotHasVisible,
            params.userMessageJson ?? null,
            params.hiddenForAttemptId ?? null,
            fallbackAnchorSeq,
          ]
        )
      : await client.query<RawTurnRow>(
          `UPDATE turns
              SET status = 'stopped',
                  generation = generation + 1,
                  finish_reason = 'stopped',
                  partial_assistant_text = COALESCE($5, partial_assistant_text),
                  has_visible_output = (has_visible_output OR $6::boolean),
                  user_message_json = COALESCE($7, user_message_json),
                  hidden_for_attempt_id = COALESCE($8, hidden_for_attempt_id),
                  anchor_seq = COALESCE(anchor_seq, $9),
                  updated_at = $3
            WHERE session_id = $1
              AND learner_id = $2
              AND status = 'running'
              AND ($4::text IS NULL OR logical_turn_id = $4)
            RETURNING ${TURN_SELECT_COLUMNS}`,
          [
            params.sessionId,
            params.learnerId,
            now,
            params.logicalTurnId ?? null,
            snapshotText,
            snapshotHasVisible,
            params.userMessageJson ?? null,
            params.hiddenForAttemptId ?? null,
            fallbackAnchorSeq,
          ]
        );

    if (res.rows.length === 0) return null;
    const stoppedRow = res.rows[0];
    await commitStoppedTurnMessagesInTx(client, {
      turnRow: stoppedRow,
      now,
      hiddenForAttemptId: params.hiddenForAttemptId ?? null,
    });
    return mapTurnRow(stoppedRow);
  });
}

/**
 * Stops any running Tutor turn for `learnerId` inside an active assessment-start transaction
 * (caller MUST already hold `learners FOR UPDATE`), persisting visible partial text into
 * `messages` tagged with `hiddenForAttemptId` so it stays hidden while the assessment is open
 * and appears automatically once the assessment ends (ADR-0005, #146).
 */
export async function stopRunningTutorTurnForAttemptStartInTx(
  client: PoolClient,
  params: {
    learnerId: string;
    sessionId: string;
    now: Date;
    visibleAssistantText?: string | null;
    userMessageJson?: string | null;
    hiddenForAttemptId: string;
  }
): Promise<string[]> {
  const snapshotText =
    typeof params.visibleAssistantText === 'string' && params.visibleAssistantText.trim().length > 0
      ? params.visibleAssistantText
      : null;
  const snapshotHasVisible = snapshotText !== null;

  // Preserve global lock hierarchy: learners (already held) -> tutor_sessions -> turns -> messages
  await client.query(
    `SELECT id FROM tutor_sessions WHERE id = $1 AND learner_id = $2 FOR NO KEY UPDATE`,
    [params.sessionId, params.learnerId]
  );

  const fallbackAnchorSeq =
    params.userMessageJson || snapshotHasVisible
      ? await allocateNextTurnAnchorSeqInTx(client, params.sessionId)
      : null;

  const stoppedRes = await client.query<RawTurnRow>(
    `UPDATE turns
        SET status = 'stopped',
            generation = generation + 1,
            finish_reason = 'stopped',
            partial_assistant_text = COALESCE($3, partial_assistant_text),
            has_visible_output = (has_visible_output OR $4::boolean),
            user_message_json = COALESCE($5, user_message_json),
            hidden_for_attempt_id = $6,
            anchor_seq = COALESCE(anchor_seq, $7),
            updated_at = $2
      WHERE learner_id = $1
        AND status = 'running'
      RETURNING ${TURN_SELECT_COLUMNS}`,
    [
      params.learnerId,
      params.now,
      snapshotText,
      snapshotHasVisible,
      params.userMessageJson ?? null,
      params.hiddenForAttemptId,
      fallbackAnchorSeq,
    ]
  );

  for (const row of stoppedRes.rows) {
    await commitStoppedTurnMessagesInTx(client, {
      turnRow: row,
      now: params.now,
      hiddenForAttemptId: params.hiddenForAttemptId,
    });
  }

  return stoppedRes.rows.map((r) => r.id);
}

export async function hasCommittedUserMessageForLogicalTurn(
  sessionId: string,
  logicalTurnId: string
): Promise<boolean> {
  const res = await dbQuery<{ ok: number }>(
    `SELECT 1 AS ok
       FROM messages m
       JOIN turns t ON t.id = m.turn_id
      WHERE m.session_id = $1
        AND t.session_id = $1
        AND t.logical_turn_id = $2
        AND m.role = 'user'
      LIMIT 1`,
    [sessionId, logicalTurnId]
  );
  return res.rows.length > 0;
}

export async function finalizeTutorTurnFenced(params: {
  turnId: string;
  sessionId: string;
  learnerId: string;
  logicalTurnId: string;
  expectedGeneration: number;
  status: Exclude<TurnStatus, 'running'>;
  finishReason: string | null;
  inputTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  userMessageText: string | null;
  assistantMessageText: string | null;
  partialAssistantText?: string | null;
  hasVisibleOutput?: boolean;
  estimatedInputTokens?: number | null;
  estimatedCompletionTokens?: number | null;
  compactionSummary?: CompactionSummary | null;
}): Promise<{ committed: boolean; fenced: boolean; turn: TurnSummaryDTO | null }> {
  return withTransaction(async (client) => {
    await client.query(
      `SELECT id FROM tutor_sessions WHERE id = $1 AND learner_id = $2 FOR NO KEY UPDATE`,
      [params.sessionId, params.learnerId]
    );
    const now = await resolveAuthoritativeTxNow(client);

    const turnRes = await client.query<RawTurnRow>(
      `UPDATE turns
          SET status = $4,
              finish_reason = $5,
              input_tokens = $6,
              completion_tokens = $7,
              cached_tokens = $8,
              partial_assistant_text = COALESCE($10, partial_assistant_text),
              has_visible_output = (has_visible_output OR $11::boolean),
              estimated_input_tokens = COALESCE($12, estimated_input_tokens),
              estimated_completion_tokens = CASE
                WHEN $13::integer IS NULL THEN estimated_completion_tokens
                ELSE GREATEST(COALESCE(estimated_completion_tokens, 0), $13::integer)
              END,
              user_message_json = COALESCE(user_message_json, $14),
              updated_at = $9
        WHERE id = $1
          AND session_id = $2
          AND status = 'running'
          AND generation = $3
        RETURNING ${TURN_SELECT_COLUMNS}`,
      [
        params.turnId,
        params.sessionId,
        params.expectedGeneration,
        params.status,
        params.finishReason,
        params.inputTokens,
        params.completionTokens,
        params.cachedTokens,
        now,
        params.partialAssistantText ?? null,
        Boolean(params.hasVisibleOutput),
        params.estimatedInputTokens ?? null,
        params.estimatedCompletionTokens ?? null,
        params.userMessageText,
      ]
    );

    if (turnRes.rows.length === 0) {
      return { committed: false, fenced: true, turn: null };
    }

    const committedTurnRow = turnRes.rows[0];
    const baseAnchor =
      committedTurnRow.anchor_seq !== null && committedTurnRow.anchor_seq !== undefined
        ? Number(committedTurnRow.anchor_seq)
        : null;

    const effectiveUserText = params.userMessageText ?? committedTurnRow.user_message_json ?? null;
    const shouldCommitUserMessage =
      effectiveUserText !== null &&
      (params.status === 'completed' ||
        params.status === 'incomplete_length' ||
        params.status === 'incomplete_empty');

    let userSeqUsed: number | null = null;
    if (shouldCommitUserMessage) {
      const existingUserMsg = await client.query<{ seq: number }>(
        `SELECT m.seq
           FROM messages m
           JOIN turns t ON t.id = m.turn_id
          WHERE m.session_id = $1
            AND t.session_id = $1
            AND t.logical_turn_id = $2
            AND m.role = 'user'
          LIMIT 1`,
        [params.sessionId, params.logicalTurnId]
      );
      if (existingUserMsg.rows.length === 0) {
        userSeqUsed = await allocateSafeMessageSeqInTx(client, params.sessionId, baseAnchor);
        await client.query(
          `INSERT INTO messages (session_id, turn_id, seq, role, message_text, created_at)
           VALUES ($1, $2, $3, 'user', $4, $5)`,
          [params.sessionId, params.turnId, userSeqUsed, effectiveUserText, now]
        );
      } else {
        userSeqUsed = Number(existingUserMsg.rows[0].seq);
      }
    }

    if (params.status === 'completed' && params.assistantMessageText !== null) {
      const preferredAsstSeq =
        baseAnchor !== null
          ? baseAnchor + 1
          : userSeqUsed !== null
            ? userSeqUsed + 1
            : null;
      const asstSeq = await allocateSafeMessageSeqInTx(client, params.sessionId, preferredAsstSeq);
      await client.query(
        `INSERT INTO messages (session_id, turn_id, seq, role, message_text, created_at)
         VALUES ($1, $2, $3, 'assistant', $4, $5)`,
        [params.sessionId, params.turnId, asstSeq, params.assistantMessageText, now]
      );
    }

    if (params.compactionSummary) {
      await client.query(
        `UPDATE tutor_sessions
            SET compaction_summary_json = $2,
                compaction_version = $3,
                updated_at = $4
          WHERE id = $1`,
        [
          params.sessionId,
          JSON.stringify(params.compactionSummary),
          params.compactionSummary.version,
          now,
        ]
      );
    } else {
      await client.query(`UPDATE tutor_sessions SET updated_at = $2 WHERE id = $1`, [
        params.sessionId,
        now,
      ]);
    }

    return { committed: true, fenced: false, turn: mapTurnRow(committedTurnRow) };
  });
}

export async function getRunningTurnForSession(sessionId: string): Promise<TurnSummaryDTO | null> {
  const now = getServerClock().now();
  const res = await dbQuery<RawTurnRow>(
    `SELECT ${TURN_SELECT_COLUMNS}
       FROM turns
      WHERE session_id = $1
        AND status = 'running'
        AND lease_expires_at > $2
      ORDER BY created_at DESC
      LIMIT 1`,
    [sessionId, now]
  );
  return res.rows.length > 0 ? mapTurnRow(res.rows[0]) : null;
}

/**
 * Returns unfinished turns for a session in ONE `FROM turns` query:
 * - `latestIncompleteTurn`: retryable turn (`incomplete_length`, `incomplete_empty`,
 *   stopped-before-first-word, or failed/crashed with user question) ONLY when no newer
 *   logical turn has been started/completed after it and no active assessment hides it.
 * - `unfinishedTurns`: all non-completed stopped-early / failed turns with saved questions
 *   not yet committed to `messages`, hidden while their stopping assessment is `in_progress`.
 */
export async function getSessionUnfinishedTurns(sessionId: string): Promise<{
  latestIncompleteTurn: TurnSummaryDTO | null;
  unfinishedTurns: TurnSummaryDTO[];
}> {
  const now = getServerClock().now();
  const res = await dbQuery<RawTurnRow & { is_latest_learner_turn: boolean }>(
    `WITH ranked AS (
       SELECT DISTINCT ON (t.logical_turn_id)
              t.id, t.session_id, t.learner_id, t.logical_turn_id, t.generation,
              CASE
                WHEN t.status = 'running' AND t.lease_expires_at <= $2 THEN 'failed'
                ELSE t.status
              END AS status,
              t.lease_expires_at,
              CASE
                WHEN t.status = 'running' AND t.lease_expires_at <= $2 THEN 'lease_expired'
                ELSE t.finish_reason
              END AS finish_reason,
              t.input_tokens, t.completion_tokens, t.cached_tokens,
              t.resolved_namespace, t.submission_id, t.show_another_way,
              t.user_message_json, t.partial_assistant_text, t.anchor_seq,
              t.has_visible_output, t.estimated_input_tokens,
              t.estimated_completion_tokens, t.hidden_for_attempt_id,
              t.beat_index, t.beat_id, t.lesson_view,
              t.created_at, t.updated_at,
              NOT EXISTS (
                SELECT 1
                  FROM turns newer
                 WHERE newer.session_id = t.session_id
                   AND newer.logical_turn_id <> t.logical_turn_id
                   AND newer.created_at > t.created_at
                   AND COALESCE(newer.finish_reason, '') <> ALL($3::text[])
              ) AS is_latest_learner_turn
         FROM turns t
        WHERE t.session_id = $1
          AND NOT EXISTS (
            SELECT 1
              FROM turns t2
             WHERE t2.session_id = t.session_id
               AND t2.logical_turn_id = t.logical_turn_id
               AND (
                 t2.status = 'completed'
                 OR (t2.status = 'running' AND t2.lease_expires_at > $2)
               )
          )
          AND NOT EXISTS (
            SELECT 1
              FROM messages m
              JOIN turns t3 ON t3.id = m.turn_id
             WHERE m.session_id = t.session_id
               AND t3.logical_turn_id = t.logical_turn_id
               AND m.role = 'assistant'
          )
          AND (
            t.hidden_for_attempt_id IS NULL
            OR NOT EXISTS (
              SELECT 1
                FROM attempts a
               WHERE a.id = t.hidden_for_attempt_id
                 AND a.status = 'in_progress'
                 AND (a.expires_at IS NULL OR a.expires_at > $2)
            )
          )
          AND (
            t.status IN ('incomplete_length', 'incomplete_empty')
            OR (t.status = 'stopped' AND t.has_visible_output = FALSE AND t.user_message_json IS NOT NULL)
            OR (
              t.status = 'failed'
              AND t.user_message_json IS NOT NULL
              AND COALESCE(t.finish_reason, '') <> ALL($3::text[])
            )
            OR (
              t.status = 'running'
              AND t.lease_expires_at <= $2
              AND t.user_message_json IS NOT NULL
            )
          )
        ORDER BY t.logical_turn_id, t.generation DESC, t.created_at DESC
     )
     SELECT *
       FROM ranked
      ORDER BY created_at DESC, generation DESC
      LIMIT 20`,
    [sessionId, now, [...PRE_EXECUTION_FAILURE_REASONS]]
  );

  if (res.rows.length === 0) {
    return { latestIncompleteTurn: null, unfinishedTurns: [] };
  }

  const mapped = res.rows.map((row) => ({
    turn: mapTurnRow(row),
    isLatest: Boolean(row.is_latest_learner_turn),
  }));

  const top = mapped[0];
  const latestIncompleteTurn =
    top &&
    (top.turn.status === 'incomplete_length' ||
      top.turn.status === 'incomplete_empty' ||
      top.isLatest)
      ? top.turn
      : null;

  const unfinishedTurns = mapped
    .filter(
      (item) =>
        item.turn.status === 'stopped' ||
        item.turn.status === 'failed'
    )
    .map((item) => item.turn)
    .reverse();

  return { latestIncompleteTurn, unfinishedTurns };
}

/**
 * Returns the most recent incomplete (`incomplete_length` | `incomplete_empty` |
 * stopped-before-first-word | interrupted/failed) turn for a session ONLY if that
 * logical_turn_id has not subsequently completed.
 */
export async function getLatestIncompleteTurnForSession(
  sessionId: string
): Promise<TurnSummaryDTO | null> {
  const { latestIncompleteTurn } = await getSessionUnfinishedTurns(sessionId);
  return latestIncompleteTurn;
}
