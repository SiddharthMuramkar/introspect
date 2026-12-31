import { AsyncLocalStorage } from 'node:async_hooks';
import * as React from 'react';
import type { QueryResult, QueryResultRow } from 'pg';
import { getDbPool } from '@/lib/db/pool';
import {
  getDefaultCcarFContract,
  getExamContract,
  type ExamContract,
} from './exam-contracts';
import {
  UnknownExamCodeError,
  examOfId,
  normalizeExamCode,
  type ExamCode,
} from './exam-registry';

/**
 * Sole request-path server visibility and `active_release` lookup module (#206).
 *
 * SERVER-ONLY MODULE: Do NOT import at runtime from any `'use client'` file or
 * shared browser helper. Isolation is enforced statically by
 * `tests/content/client-contract-import-guard.test.ts` rather than Next.js's
 * `server-only` package so `tsx`-executed CLI scripts (such as the drift monitor)
 * run cleanly.
 */

export interface VisibilityDbQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
}

export type ExamVisibility = 'live' | 'hidden';

export interface ExamContext {
  readonly examCode: ExamCode;
  readonly rowNumber: number;
  readonly contract: ExamContract;
  readonly releaseId: string;
  readonly namespace: string;
  readonly visibility: ExamVisibility;
}

export interface ExamViewerById {
  readonly id: string;
  readonly isGuest?: boolean;
  readonly canOpenHiddenCourses?: boolean;
}

export interface ExamViewerByLearnerId {
  readonly learnerId: string;
  readonly isGuest?: boolean;
  readonly canOpenHiddenCourses?: boolean;
}

/**
 * Viewer identity evaluated for Exam visibility.
 * Accepts `null` (visitor), `{ id, isGuest, canOpenHiddenCourses }`, `LearnerRow`,
 * or `AuthenticatedLearner` directly.
 */
export type ExamViewer = ExamViewerById | ExamViewerByLearnerId | null;

export interface ExamTarget {
  readonly exam?: string | null;
  readonly id?: string | null;
  readonly lessonId?: string | null;
}

export interface ActiveExamRelease {
  readonly examCode: ExamCode;
  readonly releaseId: string;
  readonly namespace: string;
}

export interface DriftActiveRelease {
  readonly examCode: ExamCode;
  readonly rowNumber: number;
  readonly releaseId: string;
  readonly namespace: string;
  readonly visibility: ExamVisibility;
  readonly liveSince: string | null;
}

export interface ListActiveReleasesForDriftOptions {
  /**
   * When `true` (default; used by `--public-safe-only` and `--create-issue`), returns
   * only live releases (`ccar-f` plus rows with `live_since IS NOT NULL`, matching
   * `openExams(null)`), skipping Hidden Courses (`live_since IS NULL`).
   * When `false` (private dry-runs), returns all active releases including Hidden Courses.
   */
  readonly liveOnly?: boolean;
  /** Optional Exam code or alias filter (throws `UnknownExamCodeError` if unknown). */
  readonly examCode?: string;
}

export interface AttemptOwnershipSummary {
  readonly id: string;
  readonly learnerId: string;
  readonly formId: string;
  readonly formKind: 'topic_test' | 'mock_exam';
  readonly topicId: string | null;
  readonly pinnedContentReleaseId: string;
  readonly pinnedCorpusNamespace: string;
  readonly status: 'in_progress' | 'submitted' | 'abandoned' | 'expired';
  readonly isPractice: boolean;
  readonly startedAt: string;
  readonly expiresAt: string | null;
  readonly submittedAt: string | null;
  readonly abandonedAt: string | null;
  readonly updatedAt: string;
}

export interface AttemptExamResolution {
  readonly exam: ExamContext;
  readonly isCourseOpen: boolean;
  readonly attempt: AttemptOwnershipSummary;
}

export interface LessonOpenCoursesResult {
  readonly lessonId: string;
  readonly homeExamCode: ExamCode | null;
  readonly openCourses: readonly ExamContext[];
}

interface ActiveReleaseSnapshotRow {
  readonly singletonId: number;
  readonly examId: string;
  readonly contentReleaseId: string;
  readonly pineconeNamespace: string;
  readonly liveSince: Date | string | null;
  readonly examGuideVersion: string | null;
}

export interface ExamVisibilityRequestCache {
  promise: Promise<readonly ActiveReleaseSnapshotRow[]> | null;
}

export interface ExamVisibilityOptions {
  /** Optional HTTP Request used to memoize `active_release` per request in route handlers. */
  readonly request?: Request;
  /** Optional explicit per-request cache created via `createExamVisibilityCache()`. */
  readonly cache?: ExamVisibilityRequestCache;
}

export class MissingCourseMetadataError extends Error {
  readonly examCode: ExamCode;
  readonly releaseId: string;

  constructor(examCode: ExamCode, releaseId: string) {
    super(
      `Missing courses metadata row for exam "${examCode}" (release "${releaseId}")`
    );
    this.name = 'MissingCourseMetadataError';
    this.examCode = examCode;
    this.releaseId = releaseId;
  }
}

type ReactCacheFn = <T extends (...args: never[]) => unknown>(fn: T) => T;

const reactCache: ReactCacheFn =
  typeof (React as { cache?: unknown }).cache === 'function'
    ? (React as unknown as { cache: ReactCacheFn }).cache
    : (((fn) => fn) as ReactCacheFn);

declare global {
  var __introspectExamVisibilityAls:
    | AsyncLocalStorage<ExamVisibilityRequestCache>
    | undefined;
}

function getVisibilityAls(): AsyncLocalStorage<ExamVisibilityRequestCache> {
  if (!globalThis.__introspectExamVisibilityAls) {
    globalThis.__introspectExamVisibilityAls =
      new AsyncLocalStorage<ExamVisibilityRequestCache>();
  }
  return globalThis.__introspectExamVisibilityAls;
}

const requestCacheByRequest = new WeakMap<Request, ExamVisibilityRequestCache>();

/**
 * In Next.js Server Components, `React.cache` returns the same holder across
 * `generateMetadata`, layouts, pages, and nested components in one RSC render,
 * ensuring Postgres `active_release` is queried at most once per RSC request.
 * Outside RSC (Route Handlers, Vitest, `tsx`), each call yields a fresh holder.
 */
const getReactRenderCacheHolder = reactCache(
  (): ExamVisibilityRequestCache => ({ promise: null })
);

/**
 * Creates a standalone request-scoped cache holder for memoizing `active_release`
 * queries across multiple visibility calls in a single request or job.
 */
export function createExamVisibilityCache(): ExamVisibilityRequestCache {
  return { promise: null };
}

/**
 * Runs `fn` inside a request-scoped `AsyncLocalStorage` cache so every call to
 * `openExams`, `requireExam`, `examOfAttempt`, and `activeReleaseForExam` within
 * the callback (including nested services and transactions) queries `active_release`
 * at most once. Nested calls reuse the active outer scope.
 */
export function withExamVisibilityCache<T>(fn: () => T): T {
  const als = getVisibilityAls();
  if (als.getStore()) {
    return fn();
  }
  return als.run({ promise: null }, fn);
}

function resolveRequestCacheHolder(
  options?: ExamVisibilityOptions
): ExamVisibilityRequestCache {
  if (options?.cache) {
    return options.cache;
  }
  if (options?.request) {
    let holder = requestCacheByRequest.get(options.request);
    if (!holder) {
      holder = { promise: null };
      requestCacheByRequest.set(options.request, holder);
    }
    return holder;
  }
  const alsHolder = getVisibilityAls().getStore();
  if (alsHolder) {
    return alsHolder;
  }
  return getReactRenderCacheHolder();
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function toNullableIso(val: Date | string | null): string | null {
  return val === null || val === undefined ? null : toIso(val);
}

/**
 * Strips a single leading `v`/`V` prefix from `courses.exam_guide_version`
 * (`v1.2` -> `1.2`, `1.2` -> `1.2`) for #204 contract lookup.
 */
export function normalizeGuideVersion(raw: string): string {
  return raw.trim().replace(/^[vV]/, '');
}

function getViewerLearnerId(viewer: ExamViewer): string | null {
  if (!viewer) return null;
  const raw =
    'learnerId' in viewer && typeof viewer.learnerId === 'string'
      ? viewer.learnerId
      : 'id' in viewer && typeof viewer.id === 'string'
        ? viewer.id
        : '';
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Returns `true` iff `viewer` is a signed-in, non-guest Learner with
 * `learners.can_open_hidden_courses = true`. Visitors (`null`) and guests
 * (`isGuest = true`) NEVER receive hidden-course access.
 */
export function canViewerOpenHiddenCourses(viewer: ExamViewer): boolean {
  if (!viewer) return false;
  if (viewer.isGuest === true) return false;
  if (getViewerLearnerId(viewer) === null) return false;
  return viewer.canOpenHiddenCourses === true;
}

function isActiveRowOpenToViewer(
  row: ActiveReleaseSnapshotRow,
  viewer: ExamViewer
): boolean {
  if (row.examId === 'ccar-f') {
    return true;
  }
  if (row.liveSince !== null) {
    return true;
  }
  return canViewerOpenHiddenCourses(viewer);
}

function resolveRowVisibility(row: ActiveReleaseSnapshotRow): ExamVisibility {
  if (row.examId === 'ccar-f' || row.liveSince !== null) {
    return 'live';
  }
  return 'hidden';
}

function resolveExamContractForRelease(
  examCode: ExamCode,
  releaseId: string,
  rawGuideVersion: string | null
): ExamContract {
  if (rawGuideVersion === null) {
    if (examCode === 'ccar-f') {
      return getDefaultCcarFContract();
    }
    throw new MissingCourseMetadataError(examCode, releaseId);
  }
  const normalizedVersion = normalizeGuideVersion(rawGuideVersion);
  return getExamContract(examCode, normalizedVersion);
}

function buildExamContextFromActiveRow(row: ActiveReleaseSnapshotRow): ExamContext {
  const examCode = normalizeExamCode(row.examId);
  const contract = resolveExamContractForRelease(
    examCode,
    row.contentReleaseId,
    row.examGuideVersion
  );
  return {
    examCode,
    rowNumber: row.singletonId,
    contract,
    releaseId: row.contentReleaseId,
    namespace: row.pineconeNamespace,
    visibility: resolveRowVisibility(row),
  };
}

interface RawActiveReleaseDbRow {
  singleton_id: number | string;
  exam_id: string;
  content_release_id: string;
  pinecone_namespace: string;
  live_since: Date | string | null;
  exam_guide_version: string | null;
}

async function fetchActiveReleaseRowsUncached(
  db: VisibilityDbQueryable
): Promise<readonly ActiveReleaseSnapshotRow[]> {
  const res = await db.query<RawActiveReleaseDbRow>(
    `SELECT
       ar.singleton_id,
       ar.exam_id,
       ar.content_release_id,
       ar.pinecone_namespace,
       ar.live_since,
       c.exam_guide_version
     FROM active_release ar
     LEFT JOIN LATERAL (
       SELECT exam_guide_version
         FROM courses
        WHERE content_release_id = ar.content_release_id
        LIMIT 1
     ) c ON TRUE
     ORDER BY ar.singleton_id ASC`
  );

  return res.rows.map((row) => ({
    singletonId: Number(row.singleton_id),
    examId: row.exam_id,
    contentReleaseId: row.content_release_id,
    pineconeNamespace: row.pinecone_namespace,
    liveSince: row.live_since ?? null,
    examGuideVersion: row.exam_guide_version ?? null,
  }));
}

function loadActiveReleaseRows(
  db?: VisibilityDbQueryable,
  options?: ExamVisibilityOptions
): Promise<readonly ActiveReleaseSnapshotRow[]> {
  const holder = resolveRequestCacheHolder(options);
  if (holder.promise) {
    return holder.promise;
  }

  const promise = (async () => {
    const queryable = db ?? (await getDbPool());
    return fetchActiveReleaseRowsUncached(queryable);
  })();

  holder.promise = promise;
  promise.catch(() => {
    if (holder.promise === promise) {
      holder.promise = null;
    }
  });

  return promise;
}

function tryNormalizeExamCode(raw: string): ExamCode | null {
  try {
    return normalizeExamCode(raw);
  } catch (err) {
    if (err instanceof UnknownExamCodeError) {
      return null;
    }
    throw err;
  }
}

function tryExamOfId(raw: string): ExamCode | null {
  try {
    return examOfId(raw);
  } catch (err) {
    if (err instanceof UnknownExamCodeError) {
      return null;
    }
    throw err;
  }
}

/**
 * Returns every Exam in `active_release` open to `viewer`, ordered by live row number
 * (`singleton_id ASC`).
 *
 * Visibility rules:
 * 1. `ccar-f` is always open (`visibility: 'live'`).
 * 2. Any row with `live_since IS NOT NULL` is open to all viewers (`visibility: 'live'`).
 * 3. A hidden row (`live_since IS NULL`, non-`ccar-f`) is open ONLY to signed-in,
 *    non-guest Learners with `canOpenHiddenCourses === true` (`visibility: 'hidden'`).
 */
export async function openExams(
  viewer: ExamViewer,
  db?: VisibilityDbQueryable,
  options?: ExamVisibilityOptions
): Promise<ExamContext[]> {
  const rows = await loadActiveReleaseRows(db, options);
  const results: ExamContext[] = [];
  for (const row of rows) {
    if (!isActiveRowOpenToViewer(row, viewer)) {
      continue;
    }
    results.push(buildExamContextFromActiveRow(row));
  }
  return results;
}

/**
 * Derives a Lesson's home Exam via `examOfId(lessonId)` and finds every open Course
 * containing `lessonId` by matching `lessons` across the `releaseId`s of `openExams(viewer)`,
 * ordered by live row number (`singleton_id ASC`).
 */
export async function openExamsForLesson(
  viewer: ExamViewer,
  lessonId: string,
  db?: VisibilityDbQueryable,
  options?: ExamVisibilityOptions
): Promise<LessonOpenCoursesResult> {
  const trimmedLessonId = typeof lessonId === 'string' ? lessonId.trim() : '';
  if (!trimmedLessonId) {
    return {
      lessonId: '',
      homeExamCode: null,
      openCourses: [],
    };
  }

  const homeExamCode = tryExamOfId(trimmedLessonId);
  const exams = await openExams(viewer, db, options);
  if (exams.length === 0) {
    return {
      lessonId: trimmedLessonId,
      homeExamCode,
      openCourses: [],
    };
  }

  const queryable = db ?? (await getDbPool());
  const releaseIds = exams.map((exam) => exam.releaseId);
  const lessonRes = await queryable.query<{ content_release_id: string }>(
    `SELECT content_release_id
       FROM lessons
      WHERE content_release_id = ANY($1::text[])
        AND lesson_id = $2`,
    [releaseIds, trimmedLessonId]
  );

  const holdingReleaseIds = new Set(
    lessonRes.rows.map((row) => row.content_release_id)
  );
  const openCourses = exams.filter((exam) => holdingReleaseIds.has(exam.releaseId));

  return {
    lessonId: trimmedLessonId,
    homeExamCode,
    openCourses,
  };
}

/**
 * Resolves a verified `ExamContext` for `viewer` from:
 * - `{ lessonId, exam? }`: open Course holding `lessonId` in precedence order:
 *   requested open `exam` holding `lessonId` -> home Exam if open & holding `lessonId`
 *   -> first other open Course holding `lessonId` (ordered by live row number).
 *   Closed or unknown `exam` is silently ignored identically; returns `null` if no
 *   open Course holds `lessonId`.
 * - `{ exam }` and/or `{ id }`: resolves canonical Exam code via `normalizeExamCode`
 *   and/or `examOfId` (returning `null` if invalid or if both are given and disagree),
 *   and returns its `ExamContext` iff that Exam is open to `viewer` (closed and unknown
 *   both return `null` identically).
 */
export async function requireExam(
  viewer: ExamViewer,
  target: ExamTarget,
  db?: VisibilityDbQueryable,
  options?: ExamVisibilityOptions
): Promise<ExamContext | null> {
  if (target.lessonId !== undefined && target.lessonId !== null) {
    const trimmedLessonId = target.lessonId.trim();
    if (!trimmedLessonId) {
      return null;
    }

    const { homeExamCode, openCourses } = await openExamsForLesson(
      viewer,
      trimmedLessonId,
      db,
      options
    );
    if (openCourses.length === 0) {
      return null;
    }

    if (target.exam !== undefined && target.exam !== null) {
      const requestedCode = tryNormalizeExamCode(target.exam);
      if (requestedCode !== null) {
        const matchingRequested = openCourses.find(
          (exam) => exam.examCode === requestedCode
        );
        if (matchingRequested) {
          return matchingRequested;
        }
      }
    }

    if (homeExamCode !== null) {
      const matchingHome = openCourses.find(
        (exam) => exam.examCode === homeExamCode
      );
      if (matchingHome) {
        return matchingHome;
      }
    }

    return openCourses[0] ?? null;
  }

  const hasExam = target.exam !== undefined && target.exam !== null;
  const hasId = target.id !== undefined && target.id !== null;
  if (!hasExam && !hasId) {
    return null;
  }

  const examFromCode = hasExam ? tryNormalizeExamCode(target.exam!) : null;
  if (hasExam && examFromCode === null) {
    return null;
  }

  const examFromId = hasId ? tryExamOfId(target.id!) : null;
  if (hasId && examFromId === null) {
    return null;
  }

  if (examFromCode !== null && examFromId !== null && examFromCode !== examFromId) {
    return null;
  }

  const resolvedCode = examFromCode ?? examFromId;
  if (resolvedCode === null) {
    return null;
  }

  const rows = await loadActiveReleaseRows(db, options);
  const matchingRow = rows.find((row) => row.examId === resolvedCode);
  if (!matchingRow || !isActiveRowOpenToViewer(matchingRow, viewer)) {
    return null;
  }

  return buildExamContextFromActiveRow(matchingRow);
}

interface RawAttemptExamDbRow {
  id: string;
  learner_id: string;
  form_id: string;
  form_kind: 'topic_test' | 'mock_exam';
  topic_id: string | null;
  pinned_content_release_id: string;
  pinned_corpus_namespace: string;
  status: 'in_progress' | 'submitted' | 'abandoned' | 'expired';
  is_practice: boolean;
  started_at: Date | string;
  expires_at: Date | string | null;
  submitted_at: Date | string | null;
  abandoned_at: Date | string | null;
  updated_at: Date | string;
  exam_id: string;
  exam_guide_version: string | null;
}

/**
 * Loads an attempt strictly owned by `viewer` (returning `null` for visitors,
 * unknown attempt IDs, or attempts belonging to another Learner), derives its Exam
 * from `attempts.pinned_content_release_id` -> `content_releases.exam_id`, and
 * returns `ExamContext` using the attempt's pinned release ID, pinned namespace,
 * and pinned guide-version contract WITHOUT blocking on hidden state, alongside
 * `isCourseOpen` (whether that Exam is currently open to `viewer`).
 */
export async function examOfAttempt(
  viewer: ExamViewer,
  attemptId: string,
  db?: VisibilityDbQueryable,
  options?: ExamVisibilityOptions
): Promise<AttemptExamResolution | null> {
  const learnerId = getViewerLearnerId(viewer);
  if (!learnerId) {
    return null;
  }
  const trimmedAttemptId = typeof attemptId === 'string' ? attemptId.trim() : '';
  if (!trimmedAttemptId) {
    return null;
  }

  const queryable = db ?? (await getDbPool());
  const res = await queryable.query<RawAttemptExamDbRow>(
    `SELECT
       a.id,
       a.learner_id::text AS learner_id,
       a.form_id,
       a.form_kind,
       a.topic_id,
       a.pinned_content_release_id,
       a.pinned_corpus_namespace,
       a.status,
       a.is_practice,
       a.started_at,
       a.expires_at,
       a.submitted_at,
       a.abandoned_at,
       a.updated_at,
       cr.exam_id,
       c.exam_guide_version
     FROM attempts a
     JOIN content_releases cr
       ON cr.id = a.pinned_content_release_id
     LEFT JOIN LATERAL (
       SELECT exam_guide_version
         FROM courses
        WHERE content_release_id = a.pinned_content_release_id
        LIMIT 1
     ) c ON TRUE
     WHERE a.id = $1
       AND a.learner_id::text = $2
     LIMIT 1`,
    [trimmedAttemptId, learnerId]
  );

  const row = res.rows[0];
  if (!row) {
    return null;
  }

  const examCode = normalizeExamCode(row.exam_id);
  const contract = resolveExamContractForRelease(
    examCode,
    row.pinned_content_release_id,
    row.exam_guide_version
  );

  const activeRows = await loadActiveReleaseRows(queryable, options);
  const activeRow = activeRows.find((ar) => ar.examId === examCode);
  const isCourseOpen =
    activeRow !== undefined && isActiveRowOpenToViewer(activeRow, viewer);
  const visibility: ExamVisibility =
    examCode === 'ccar-f' || (activeRow !== undefined && activeRow.liveSince !== null)
      ? 'live'
      : 'hidden';
  const rowNumber = activeRow ? activeRow.singletonId : contract.liveRowId;

  const exam: ExamContext = {
    examCode,
    rowNumber,
    contract,
    releaseId: row.pinned_content_release_id,
    namespace: row.pinned_corpus_namespace,
    visibility,
  };

  const attempt: AttemptOwnershipSummary = {
    id: row.id,
    learnerId: row.learner_id,
    formId: row.form_id,
    formKind: row.form_kind,
    topicId: row.topic_id ?? null,
    pinnedContentReleaseId: row.pinned_content_release_id,
    pinnedCorpusNamespace: row.pinned_corpus_namespace,
    status: row.status,
    isPractice: Boolean(row.is_practice),
    startedAt: toIso(row.started_at),
    expiresAt: toNullableIso(row.expires_at),
    submittedAt: toNullableIso(row.submitted_at),
    abandonedAt: toNullableIso(row.abandoned_at),
    updatedAt: toIso(row.updated_at),
  };

  return {
    exam,
    isCourseOpen,
    attempt,
  };
}

/**
 * Internal server helper returning the active `(releaseId, namespace, examCode)` for
 * `examCode` regardless of `live_since`, or `null` if no active row exists for that
 * exact Exam. Never resolves to another Exam (callers fall back to
 * `pinned_content_release_id` when `null`).
 */
export async function activeReleaseForExam(
  examCode: string,
  db?: VisibilityDbQueryable,
  options?: ExamVisibilityOptions
): Promise<ActiveExamRelease | null> {
  const normalizedCode = tryNormalizeExamCode(examCode);
  if (normalizedCode === null) {
    return null;
  }

  const rows = await loadActiveReleaseRows(db, options);
  const matchingRow = rows.find((row) => row.examId === normalizedCode);
  if (!matchingRow) {
    return null;
  }

  return {
    examCode: normalizedCode,
    releaseId: matchingRow.contentReleaseId,
    namespace: matchingRow.pineconeNamespace,
  };
}

/**
 * Checks whether `releaseId` is currently the active live release in `active_release`
 * (optionally constrained to `examCode`), routing through the sole request-path
 * `active_release` reader (#206, #212, #213).
 */
export async function isReleaseActiveForExam(
  releaseId: string,
  examCode?: string,
  db?: VisibilityDbQueryable,
  options?: ExamVisibilityOptions
): Promise<boolean> {
  const trimmedReleaseId = releaseId.trim();
  if (!trimmedReleaseId) {
    return false;
  }

  let normalizedCode: ExamCode | null = null;
  if (examCode !== undefined) {
    normalizedCode = tryNormalizeExamCode(examCode);
    if (normalizedCode === null) {
      return false;
    }
  }

  const rows = await loadActiveReleaseRows(db, options);
  return rows.some(
    (row) =>
      row.contentReleaseId === trimmedReleaseId &&
      (normalizedCode === null || row.examId === normalizedCode)
  );
}

interface RawDriftActiveReleaseDbRow {
  singleton_id: number | string;
  exam_id: string;
  content_release_id: string;
  pinecone_namespace: string;
  live_since: Date | string | null;
}

/**
 * Drift-monitor helper (#222) reading `active_release` through #206's sole
 * visibility module so `src/lib/pinecone/drift.ts` never queries `active_release`
 * directly. Queries only `active_release` (never requiring `courses` privileges or
 * a registered Exam contract for newly seeded Exams).
 *
 * - `liveOnly: true` (default) matches `openExams(null)`: returns `ccar-f` plus any
 *   row with `live_since IS NOT NULL`, skipping Hidden Courses (`live_since IS NULL`).
 * - `liveOnly: false` returns all active releases including Hidden Courses.
 * - Ordered by `singleton_id ASC`.
 */
export async function listActiveReleasesForDrift(
  db: VisibilityDbQueryable,
  options?: boolean | ListActiveReleasesForDriftOptions
): Promise<DriftActiveRelease[]> {
  const liveOnly =
    typeof options === 'boolean' ? options : (options?.liveOnly ?? true);
  const rawExamCode =
    typeof options === 'object' && options !== null ? options.examCode : undefined;
  const normalizedFilter =
    rawExamCode !== undefined ? normalizeExamCode(rawExamCode) : null;

  const res = await db.query<RawDriftActiveReleaseDbRow>(
    `SELECT
       singleton_id,
       exam_id,
       content_release_id,
       pinecone_namespace,
       live_since
     FROM active_release
     ORDER BY singleton_id ASC`
  );

  const results: DriftActiveRelease[] = [];
  for (const row of res.rows) {
    const examCode = tryNormalizeExamCode(row.exam_id);
    if (examCode === null) {
      continue;
    }
    if (normalizedFilter !== null && examCode !== normalizedFilter) {
      continue;
    }
    const visibility: ExamVisibility =
      examCode === 'ccar-f' || (row.live_since !== null && row.live_since !== undefined)
        ? 'live'
        : 'hidden';
    if (liveOnly && visibility !== 'live') {
      continue;
    }
    results.push({
      examCode,
      rowNumber: Number(row.singleton_id),
      releaseId: row.content_release_id,
      namespace: row.pinecone_namespace,
      visibility,
      liveSince: toNullableIso(row.live_since ?? null),
    });
  }
  return results;
}
