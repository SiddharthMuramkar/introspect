import { cookies } from 'next/headers';
import {
  examOfId,
  normalizeExamCode,
  UnknownExamCodeError,
  type ExamCode,
} from '@/lib/content/exam-registry';
import {
  openExams,
  openExamsForLesson,
  type ExamContext,
  type ExamVisibilityOptions,
} from '@/lib/content/exam-visibility';
import type { DbQueryable } from '@/lib/content/projections';
import {
  courseHomeHref,
  courseOverviewHref,
  shouldShowExamParam,
} from '@/lib/course/exam-urls';
import { getDbPool } from '@/lib/db/pool';
import { getServerClock } from '@/lib/testing/adapters';
import { parseCookieHeader, sanitizeReturnTo } from './security';

export const CHOSEN_EXAM_COOKIE_NAME = 'introspect-exam' as const;
export const CHOSEN_EXAM_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

export type ExamChoiceSource = 'home' | 'account_menu';

export interface ChosenExamViewerLike {
  readonly learnerId?: string;
  readonly id?: string;
  readonly isGuest?: boolean;
  readonly canOpenHiddenCourses?: boolean;
  readonly chosenExamId?: string | null;
}

export interface ResolvedPageExam {
  readonly exam: ExamContext;
  readonly showExamParam: boolean;
  readonly source: 'query' | 'saved' | 'default';
}

export interface ResolvedSharedLessonExam {
  readonly exam: ExamContext;
  readonly showExamParam: boolean;
  readonly isSharedLesson: boolean;
  readonly source: 'query' | 'saved' | 'home' | 'fallback';
}

export type SaveChosenExamResult =
  | {
      readonly ok: true;
      readonly status: 200;
      readonly exam: ExamCode;
      readonly redirectTo: string;
      readonly setCookie: boolean;
    }
  | {
      readonly ok: false;
      readonly status: 401 | 404;
      readonly error: string;
    };

export interface ApplyInitialChosenExamResult {
  readonly applied: boolean;
  readonly exam: ExamCode | null;
  readonly source: 'cookie' | 'returnTo_query' | 'returnTo_path' | null;
}

function getViewerId(viewer: ChosenExamViewerLike | null | undefined): string | null {
  if (!viewer) return null;
  const raw =
    typeof viewer.learnerId === 'string'
      ? viewer.learnerId
      : typeof viewer.id === 'string'
        ? viewer.id
        : '';
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isSignedInLearner(viewer: ChosenExamViewerLike | null | undefined): boolean {
  return Boolean(viewer && viewer.isGuest !== true && getViewerId(viewer) !== null);
}

/**
 * Validates an incoming `?exam=` parameter or cookie value strictly against the
 * static Exam registry (without touching `active_release`).
 *
 * Preserves any registered Exam code (including Hidden Courses) so signed-out
 * redirects can carry them in `returnTo`, while dropping unknown or malformed
 * inputs identically as `null`.
 */
export function validateRegisteredExamParam(
  raw: string | readonly string[] | null | undefined
): ExamCode | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return normalizeExamCode(trimmed);
  } catch (err) {
    if (err instanceof UnknownExamCodeError) {
      return null;
    }
    throw err;
  }
}

export function chosenExamCookieOptions(origin: string) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: origin.startsWith('https://'),
    path: '/',
    maxAge: CHOSEN_EXAM_COOKIE_MAX_AGE_SECONDS,
  };
}

export function buildChosenExamSetCookieHeader(
  examCode: ExamCode,
  options?: { readonly secure?: boolean; readonly maxAgeSeconds?: number }
): string {
  const maxAge = Math.max(
    0,
    Math.floor(options?.maxAgeSeconds ?? CHOSEN_EXAM_COOKIE_MAX_AGE_SECONDS)
  );
  const segments = [
    `${CHOSEN_EXAM_COOKIE_NAME}=${encodeURIComponent(examCode)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'SameSite=Lax',
    'HttpOnly',
  ];
  if (options?.secure) {
    segments.push('Secure');
  }
  return segments.join('; ');
}

export async function readRawChosenExamCookie(request?: Request): Promise<string | null> {
  if (request) {
    return parseCookieHeader(request.headers.get('cookie'), CHOSEN_EXAM_COOKIE_NAME);
  }
  try {
    return (await cookies()).get(CHOSEN_EXAM_COOKIE_NAME)?.value ?? null;
  } catch {
    return null;
  }
}

export async function readChosenExamCookie(request?: Request): Promise<ExamCode | null> {
  const raw = await readRawChosenExamCookie(request);
  return validateRegisteredExamParam(raw);
}

/**
 * Resolves the viewer's saved Chosen Exam among `openCourses` WITHOUT ever
 * mutating `learners.chosen_exam_id` or `introspect-exam`.
 *
 * - Signed-in non-guest Learners read ONLY `viewer.chosenExamId`.
 * - Visitors/guests read ONLY `cookieExam` (`introspect-exam`).
 * - Closed or unknown values return `null` identically.
 */
export function resolveSavedChosenExam(params: {
  readonly viewer: ChosenExamViewerLike | null;
  readonly openCourses: readonly ExamContext[];
  readonly cookieExam?: string | null;
}): ExamContext | null {
  const rawSaved = isSignedInLearner(params.viewer)
    ? params.viewer?.chosenExamId ?? null
    : params.cookieExam ?? null;
  const normalized = validateRegisteredExamParam(rawSaved);
  if (!normalized) return null;
  return params.openCourses.find((course) => course.examCode === normalized) ?? null;
}

/**
 * Multi-exam page resolution (`/course`, `/course/overview`, `/mocks`, `/questions`).
 * Precedence:
 *   1. Open Exam matching `?exam=`
 *   2. Open saved Chosen Exam (`learners.chosen_exam_id` for signed-in; `introspect-exam` for visitors)
 *   3. `'ccar-f'` (or the first open Course if `'ccar-f'` is absent)
 *
 * Never writes `learners.chosen_exam_id` or clears closed values.
 */
export function resolvePageExam(params: {
  readonly viewer: ChosenExamViewerLike | null;
  readonly openCourses: readonly ExamContext[];
  readonly queryExam?: string | readonly string[] | null;
  readonly cookieExam?: string | null;
}): ResolvedPageExam | null {
  if (params.openCourses.length === 0) return null;
  const showExamParam = shouldShowExamParam(params.openCourses.length);

  const queryCode = validateRegisteredExamParam(params.queryExam);
  if (queryCode) {
    const queryMatch = params.openCourses.find((course) => course.examCode === queryCode);
    if (queryMatch) {
      return { exam: queryMatch, showExamParam, source: 'query' };
    }
  }

  const savedMatch = resolveSavedChosenExam({
    viewer: params.viewer,
    openCourses: params.openCourses,
    cookieExam: params.cookieExam,
  });
  if (savedMatch) {
    return { exam: savedMatch, showExamParam, source: 'saved' };
  }

  const defaultExam =
    params.openCourses.find((course) => course.examCode === 'ccar-f') ?? params.openCourses[0];
  return defaultExam ? { exam: defaultExam, showExamParam, source: 'default' } : null;
}

/**
 * Shared Lesson page resolution (`/lessons/<lessonId>`).
 * Precedence among open Courses holding the Lesson:
 *   1. `?exam=`
 *   2. Saved Chosen Exam (`chosen_exam_id` for signed-in; `introspect-exam` for visitors/guests)
 *   3. Home Course (`homeExamCode`)
 *   4. First other open Course holding the Lesson
 *
 * Never writes `learners.chosen_exam_id`.
 */
export function resolveSharedLessonExam(params: {
  readonly viewer: ChosenExamViewerLike | null;
  readonly lessonOpenCourses: readonly ExamContext[];
  readonly homeExamCode: ExamCode | null;
  readonly queryExam?: string | readonly string[] | null;
  readonly cookieExam?: string | null;
  readonly totalOpenCourseCount?: number;
}): ResolvedSharedLessonExam | null {
  if (params.lessonOpenCourses.length === 0) return null;
  const openCount = params.totalOpenCourseCount ?? params.lessonOpenCourses.length;
  const showExamParam = shouldShowExamParam(openCount);

  const finish = (
    exam: ExamContext,
    source: ResolvedSharedLessonExam['source']
  ): ResolvedSharedLessonExam => ({
    exam,
    showExamParam,
    isSharedLesson:
      params.lessonOpenCourses.length > 1 ||
      (params.homeExamCode !== null && exam.examCode !== params.homeExamCode),
    source,
  });

  const queryCode = validateRegisteredExamParam(params.queryExam);
  if (queryCode) {
    const queryMatch = params.lessonOpenCourses.find((course) => course.examCode === queryCode);
    if (queryMatch) {
      return finish(queryMatch, 'query');
    }
  }

  const savedMatch = resolveSavedChosenExam({
    viewer: params.viewer,
    openCourses: params.lessonOpenCourses,
    cookieExam: params.cookieExam,
  });
  if (savedMatch) {
    return finish(savedMatch, 'saved');
  }

  if (params.homeExamCode) {
    const homeMatch = params.lessonOpenCourses.find(
      (course) => course.examCode === params.homeExamCode
    );
    if (homeMatch) {
      return finish(homeMatch, 'home');
    }
  }

  return finish(params.lessonOpenCourses[0], 'fallback');
}

/**
 * Sole authorized runtime writer for home-row and account-menu Chosen Exam selections (#220).
 *
 * - Rejects signed-out `source === 'account_menu'` with `401`.
 * - Validates `exam` strictly via `openExams(viewer)`; rejects closed/unknown with `404` and zero writes.
 * - Signed-in non-guest Learners update `learners.chosen_exam_id` and redirect to `/course` via URL builder.
 * - Visitors (`source === 'home'`) do not write Postgres; caller sets `introspect-exam` cookie and redirects to `/course/overview`.
 */
export async function saveChosenExamChoice(params: {
  readonly viewer: ChosenExamViewerLike | null;
  readonly exam: string;
  readonly source: ExamChoiceSource;
  readonly db?: DbQueryable;
  readonly options?: ExamVisibilityOptions;
  readonly now?: Date;
}): Promise<SaveChosenExamResult> {
  const signedIn = isSignedInLearner(params.viewer);
  if (params.source === 'account_menu' && !signedIn) {
    return {
      ok: false,
      status: 401,
      error: 'Sign in required to change account exam choice.',
    };
  }

  const normalizedExam = validateRegisteredExamParam(params.exam);
  if (!normalizedExam) {
    return {
      ok: false,
      status: 404,
      error: 'Exam not found.',
    };
  }

  const queryable = params.db ?? (await getDbPool());
  const visibilityViewer = signedIn
    ? {
        id: getViewerId(params.viewer)!,
        isGuest: false,
        canOpenHiddenCourses: params.viewer?.canOpenHiddenCourses === true,
      }
    : null;

  const availableOpenExams = await openExams(visibilityViewer, queryable, params.options);
  const matched = availableOpenExams.find((course) => course.examCode === normalizedExam);
  if (!matched) {
    return {
      ok: false,
      status: 404,
      error: 'Exam not found.',
    };
  }

  const showExamParam = shouldShowExamParam(availableOpenExams.length);

  if (signedIn) {
    const learnerId = getViewerId(params.viewer)!;
    const now = params.now ?? getServerClock().now();
    await queryable.query(
      `UPDATE learners
          SET chosen_exam_id = $1,
              updated_at = $3
        WHERE id = $2
          AND is_guest = FALSE`,
      [matched.examCode, learnerId, now]
    );
    return {
      ok: true,
      status: 200,
      exam: matched.examCode,
      redirectTo: courseHomeHref({ exam: matched.examCode, showExamParam }),
      setCookie: false,
    };
  }

  return {
    ok: true,
    status: 200,
    exam: matched.examCode,
    redirectTo: courseOverviewHref({ exam: matched.examCode, showExamParam }),
    setCookie: true,
  };
}

function tryDecodeSegment(segment: string): string | null {
  try {
    const decoded = decodeURIComponent(segment).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

function tryExamOfIdSafe(id: string): ExamCode | null {
  try {
    return examOfId(id);
  } catch (err) {
    if (err instanceof UnknownExamCodeError) {
      return null;
    }
    throw err;
  }
}

type ParsedReturnToHint =
  | { readonly kind: 'none' }
  | { readonly kind: 'owned_path'; readonly exam: ExamCode }
  | { readonly kind: 'lesson'; readonly lessonId: string; readonly queryExam: ExamCode | null }
  | { readonly kind: 'query_only'; readonly queryExam: ExamCode };

function parseReturnToExamHint(rawReturnTo: string | null | undefined): ParsedReturnToHint {
  const safe = sanitizeReturnTo(rawReturnTo, '');
  if (!safe) {
    return { kind: 'none' };
  }

  let parsed: URL;
  try {
    parsed = new URL(safe, 'https://introspect.invalid');
  } catch {
    return { kind: 'none' };
  }

  const queryExam = validateRegisteredExamParam(parsed.searchParams.get('exam'));
  const segments = parsed.pathname.split('/').filter(Boolean);

  // `/attempts/...` paths carry no pick
  if (segments[0] === 'attempts') {
    return { kind: 'none' };
  }

  // `/topics/<topicId>`
  if (segments.length === 2 && segments[0] === 'topics') {
    const topicId = tryDecodeSegment(segments[1]);
    const exam = topicId ? tryExamOfIdSafe(topicId) : null;
    return exam ? { kind: 'owned_path', exam } : { kind: 'none' };
  }

  // `/topics/<topicId>/tests/<formId>`
  if (segments.length === 4 && segments[0] === 'topics' && segments[2] === 'tests') {
    const topicId = tryDecodeSegment(segments[1]);
    const formId = tryDecodeSegment(segments[3]);
    const topicExam = topicId ? tryExamOfIdSafe(topicId) : null;
    const formExam = formId ? tryExamOfIdSafe(formId) : null;
    return topicExam && formExam && topicExam === formExam
      ? { kind: 'owned_path', exam: topicExam }
      : { kind: 'none' };
  }

  // `/mocks/<formId>`
  if (segments.length === 2 && segments[0] === 'mocks') {
    const formId = tryDecodeSegment(segments[1]);
    const exam = formId ? tryExamOfIdSafe(formId) : null;
    return exam ? { kind: 'owned_path', exam } : { kind: 'none' };
  }

  // `/lessons/<lessonId>`: query exam on open course, or own non-shared Lesson vs bare Shared Lesson
  if (segments.length === 2 && segments[0] === 'lessons') {
    const lessonId = tryDecodeSegment(segments[1]);
    return lessonId ? { kind: 'lesson', lessonId, queryExam } : { kind: 'none' };
  }

  // Multi-exam routes (`/course`, `/course/overview`, `/mocks`, `/questions`, etc.) carry `?exam=`
  return queryExam ? { kind: 'query_only', queryExam } : { kind: 'none' };
}

/**
 * Shared sign-in Exam transfer called AFTER Learner upsert and BEFORE
 * `transferGuestProgressToLearner` across all four auth entry points (#220):
 *   1. Password sign-in / sign-up (`src/app/(auth)/actions.ts`)
 *   2. Email verification code (`src/app/(auth)/actions.ts`)
 *   3. Google OAuth `/callback` (`src/app/callback/route.ts`, shared with `/auth/callback`)
 *   4. `POST /auth/test-session` (`src/app/auth/test-session/route.ts`)
 *
 * Priority among `openExams(learner)`:
 *   1. Open `introspect-exam` cookie
 *   2. Else open Exam from sanitized `returnTo` (`?exam=` on multi-exam/lesson paths, or
 *      Exam-owned path `/topics/<id>`, `/topics/<id>/tests/<formId>`, `/mocks/<formId>`, or
 *      own non-shared `/lessons/<id>` via `examOfId`; bare Shared Lesson or `/attempts/...`
 *      paths carry no pick).
 *
 * Executes one atomic conditional UPDATE writing `learners.chosen_exam_id` ONLY when
 * `chosen_exam_id IS NULL` and both `lesson_progress` and `attempts` are empty for the Learner.
 */
export async function applyInitialChosenExamOnSignIn(params: {
  readonly learner: ChosenExamViewerLike;
  readonly cookieExam?: string | null;
  readonly returnTo?: string | null;
  readonly db?: DbQueryable;
  readonly options?: ExamVisibilityOptions;
  readonly now?: Date;
}): Promise<ApplyInitialChosenExamResult> {
  const learnerId = getViewerId(params.learner);
  if (!learnerId || params.learner.isGuest === true) {
    return { applied: false, exam: null, source: null };
  }
  if (params.learner.chosenExamId) {
    return { applied: false, exam: null, source: null };
  }

  const cookieCandidate = validateRegisteredExamParam(params.cookieExam);
  const returnToHint = parseReturnToExamHint(params.returnTo);

  // Fast exit when neither cookie nor returnTo carries any Exam candidate.
  if (!cookieCandidate && returnToHint.kind === 'none') {
    return { applied: false, exam: null, source: null };
  }

  const queryable = params.db ?? (await getDbPool());
  const viewer = {
    id: learnerId,
    isGuest: false,
    canOpenHiddenCourses: params.learner.canOpenHiddenCourses === true,
  };
  const openCourses = await openExams(viewer, queryable, params.options);
  if (openCourses.length === 0) {
    return { applied: false, exam: null, source: null };
  }
  const openCodeSet = new Set<ExamCode>(openCourses.map((c) => c.examCode));

  let chosenCandidate: ExamCode | null = null;
  let source: ApplyInitialChosenExamResult['source'] = null;

  if (cookieCandidate && openCodeSet.has(cookieCandidate)) {
    chosenCandidate = cookieCandidate;
    source = 'cookie';
  } else if (returnToHint.kind === 'query_only' && openCodeSet.has(returnToHint.queryExam)) {
    chosenCandidate = returnToHint.queryExam;
    source = 'returnTo_query';
  } else if (returnToHint.kind === 'owned_path' && openCodeSet.has(returnToHint.exam)) {
    chosenCandidate = returnToHint.exam;
    source = 'returnTo_path';
  } else if (returnToHint.kind === 'lesson') {
    const lessonMeta = await openExamsForLesson(
      viewer,
      returnToHint.lessonId,
      queryable,
      params.options
    );
    if (
      returnToHint.queryExam &&
      lessonMeta.openCourses.some((course) => course.examCode === returnToHint.queryExam)
    ) {
      chosenCandidate = returnToHint.queryExam;
      source = 'returnTo_query';
    } else if (
      lessonMeta.homeExamCode &&
      lessonMeta.openCourses.length === 1 &&
      lessonMeta.openCourses[0].examCode === lessonMeta.homeExamCode &&
      openCodeSet.has(lessonMeta.homeExamCode)
    ) {
      // Own non-shared Lesson carries its Home Course; bare Shared Lesson carries no non-AF pick.
      chosenCandidate = lessonMeta.homeExamCode;
      source = 'returnTo_path';
    }
  }

  if (!chosenCandidate) {
    return { applied: false, exam: null, source: null };
  }

  const now = params.now ?? getServerClock().now();
  const updateRes = await queryable.query<{ chosen_exam_id: string }>(
    `UPDATE learners
        SET chosen_exam_id = $1,
            updated_at = $3
      WHERE id = $2
        AND is_guest = FALSE
        AND chosen_exam_id IS NULL
        AND NOT EXISTS (
          SELECT 1
            FROM lesson_progress
           WHERE learner_id = $2
        )
        AND NOT EXISTS (
          SELECT 1
            FROM attempts
           WHERE learner_id = $2
        )
      RETURNING chosen_exam_id`,
    [chosenCandidate, learnerId, now]
  );

  if (updateRes.rows.length === 0) {
    return { applied: false, exam: null, source: null };
  }

  return {
    applied: true,
    exam: chosenCandidate,
    source,
  };
}
