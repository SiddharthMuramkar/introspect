import type { ExamCode } from '@/lib/content/exam-registry';

/**
 * Pure server/client central exam-aware URL builder (#220).
 *
 * CLIENT-SAFE MODULE: MUST NEVER import server-only `exam-contracts.ts`,
 * `exam-registry.ts`, `exam-visibility.ts`, or `schemas.ts` at runtime.
 * Only type-only imports (`import type`) are permitted.
 */

export interface ExamUrlContext {
  readonly exam: ExamCode;
  readonly showExamParam: boolean;
}

export type LessonLinkFrom = 'lookup' | 'questions';

export interface LessonHrefOptions {
  readonly exam?: ExamCode | null;
  readonly showExamParam?: boolean;
  /** True when the Lesson belongs to 2+ open Courses or is opened in a non-home Course. */
  readonly isSharedLesson?: boolean;
  /** True for visitor first-Lesson links from Home or About (keeps `?exam=` when 2+ Courses are open). */
  readonly isVisitorFirstLesson?: boolean;
  /** Set `false` for closed-course attempt links; omits `?exam=` even on Shared Lessons. */
  readonly isCourseOpen?: boolean;
  readonly beatId?: string | null;
  readonly stepNumber?: number | null;
  readonly view?: 'quiz' | 'complete' | null;
  readonly quizQuestionNumber?: number | null;
  readonly from?: LessonLinkFrom | null;
}

export interface TeachingStepHrefOptions {
  readonly lessonId: string;
  readonly beatId: string;
  readonly exam?: ExamCode | null;
  readonly showExamParam?: boolean;
  readonly isSharedLesson?: boolean;
  readonly isCourseOpen?: boolean;
  readonly from?: LessonLinkFrom | null;
}

export interface RebuildStoredStepHrefOptions {
  readonly lessonId: string;
  readonly beatId: string;
  /** Row `exam_id` (legacy rows without `exam_id` default to `'ccar-f'`). */
  readonly rowExamId?: ExamCode | null;
  readonly showExamParam: boolean;
  readonly isSharedLesson: boolean;
  readonly isCourseOpen?: boolean;
  readonly from?: 'questions' | null;
}

export interface LessonReturnToOptions {
  readonly initialBeatId: string | null;
  readonly initialStepNumber: number | null;
  readonly initialView?: 'quiz' | 'complete' | null;
  readonly initialQuizQuestionNumber?: number | null;
  readonly exam?: ExamCode | null;
  readonly showExamParam?: boolean;
  readonly isSharedLesson?: boolean;
  readonly isVisitorFirstLesson?: boolean;
  readonly from?: LessonLinkFrom | null;
}

export interface AttemptBackHrefOptions {
  readonly exam: ExamCode;
  readonly showExamParam: boolean;
  /** Defaults to `true`; when `false`, always omits `?exam=`. */
  readonly isCourseOpen?: boolean;
}

export interface AttemptReturnHrefOptions extends AttemptBackHrefOptions {
  readonly formKind: 'topic_test' | 'mock_exam';
  readonly formId: string;
  readonly topicId: string | null;
}

export interface VisitorHeaderHrefsOptions {
  readonly currentPath?: string | null;
  /**
   * On `/course/overview`: the resolved open Exam code.
   * On `/`: the open `introspect-exam` cookie Exam code, or `null` when absent/closed.
   */
  readonly openExam?: ExamCode | null;
  readonly showExamParam: boolean;
}

export interface VisitorHeaderHrefs {
  readonly overviewHref: string;
  readonly signInHref: string;
}

export interface SignedOutRedirectOptions {
  readonly pathname: string;
  /**
   * Exam code validated against the static registry (via server-side
   * `validateRegisteredExamParam`), preserving even Hidden registered codes and
   * dropping unknown/malformed codes without querying `active_release`.
   */
  readonly registeredExam?: ExamCode | null;
  readonly extraParams?: Readonly<Record<string, string | null | undefined>>;
}

export interface LessonAddressLocation {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

/**
 * Returns `true` strictly when two or more Courses are open to the viewer (`openCourseCount >= 2`).
 * When `false`, every route emits its bare URL without `?exam=`.
 */
export function shouldShowExamParam(openCourseCount: number): boolean {
  return Number.isFinite(openCourseCount) && openCourseCount >= 2;
}

export function createExamUrlContext(exam: ExamCode, openCourseCount: number): ExamUrlContext {
  return {
    exam,
    showExamParam: shouldShowExamParam(openCourseCount),
  };
}

export function shouldCarryLessonExamParam(options: {
  readonly showExamParam?: boolean;
  readonly isSharedLesson?: boolean;
  readonly isVisitorFirstLesson?: boolean;
  readonly isCourseOpen?: boolean;
}): boolean {
  if (!options.showExamParam) return false;
  if (options.isCourseOpen === false) return false;
  return Boolean(options.isSharedLesson || options.isVisitorFirstLesson);
}

function appendExamQuery(pathname: string, ctx: ExamUrlContext): string {
  if (!ctx.showExamParam) return pathname;
  const params = new URLSearchParams();
  params.set('exam', ctx.exam);
  return `${pathname}?${params.toString()}`;
}

// ============================================================================
// Always-omit routes (exam comes from the ID or route)
// ============================================================================

export function homeHref(): '/' {
  return '/';
}

export function topicHref(topicId: string): string {
  return `/topics/${encodeURIComponent(topicId)}`;
}

export function topicTestBriefingHref(topicId: string, formId: string): string {
  return `/topics/${encodeURIComponent(topicId)}/tests/${encodeURIComponent(formId)}`;
}

export function mockBriefingHref(formId: string): string {
  return `/mocks/${encodeURIComponent(formId)}`;
}

export function attemptHref(attemptId: string): string {
  return `/attempts/${encodeURIComponent(attemptId)}`;
}

export function attemptResultsHref(attemptId: string): string {
  return `/attempts/${encodeURIComponent(attemptId)}/results`;
}

export function attemptDebriefHref(attemptId: string): string {
  return `/attempts/${encodeURIComponent(attemptId)}/debrief`;
}

export function verifyEmailHref(): '/verify-email' {
  return '/verify-email';
}

// ============================================================================
// Multi-exam routes (`/course`, `/course/overview`, `/mocks`, `/questions`)
// ============================================================================

export function courseHomeHref(ctx: ExamUrlContext): string {
  return appendExamQuery('/course', ctx);
}

export function courseOverviewHref(ctx: ExamUrlContext): string {
  return appendExamQuery('/course/overview', ctx);
}

export function mocksIndexHref(ctx: ExamUrlContext): string {
  return appendExamQuery('/mocks', ctx);
}

export function questionsHref(ctx: ExamUrlContext): string {
  return appendExamQuery('/questions', ctx);
}

export function firstMockOrCourseHref(
  options: ExamUrlContext & { readonly firstMockFormId?: string | null }
): string {
  const formId = options.firstMockFormId?.trim();
  if (formId) {
    return mockBriefingHref(formId);
  }
  return courseHomeHref(options);
}

// ============================================================================
// Attempt back links (omits `?exam=` when Course is closed or single Course open)
// ============================================================================

export function attemptCourseBackHref(options: AttemptBackHrefOptions): string {
  if (options.isCourseOpen === false || !options.showExamParam) {
    return '/course';
  }
  return courseHomeHref({ exam: options.exam, showExamParam: true });
}

export function attemptMocksBackHref(options: AttemptBackHrefOptions): string {
  if (options.isCourseOpen === false || !options.showExamParam) {
    return '/mocks';
  }
  return mocksIndexHref({ exam: options.exam, showExamParam: true });
}

export function attemptReturnHref(options: AttemptReturnHrefOptions): string {
  if (options.isCourseOpen === false) {
    return '/course';
  }
  if (options.formKind === 'topic_test' && options.topicId) {
    return topicTestBriefingHref(options.topicId, options.formId);
  }
  if (options.formKind === 'mock_exam') {
    return mockBriefingHref(options.formId);
  }
  return attemptCourseBackHref(options);
}

// ============================================================================
// Lesson routes, teaching step deep links, stored-link rebuilds & returnTo
// ============================================================================

export function lessonHref(lessonId: string, options?: LessonHrefOptions): string {
  const base = `/lessons/${encodeURIComponent(lessonId)}`;
  if (!options) return base;

  const params = new URLSearchParams();
  if (options.exam && shouldCarryLessonExamParam(options)) {
    params.set('exam', options.exam);
  }

  if (options.view === 'quiz' || options.view === 'complete') {
    params.set('view', options.view);
    if (
      options.view === 'quiz' &&
      typeof options.quizQuestionNumber === 'number' &&
      Number.isInteger(options.quizQuestionNumber) &&
      options.quizQuestionNumber >= 1
    ) {
      params.set('question', String(options.quizQuestionNumber));
    }
  } else {
    const beatId = options.beatId?.trim();
    if (beatId) {
      params.set('beat', beatId);
    }
    if (
      typeof options.stepNumber === 'number' &&
      Number.isInteger(options.stepNumber) &&
      options.stepNumber >= 1
    ) {
      params.set('step', String(options.stepNumber));
    }
  }

  if (options.from === 'lookup' || options.from === 'questions') {
    params.set('from', options.from);
  }

  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export function teachingStepHref(options: TeachingStepHrefOptions): string {
  return lessonHref(options.lessonId, {
    exam: options.exam,
    showExamParam: options.showExamParam,
    isSharedLesson: options.isSharedLesson,
    isCourseOpen: options.isCourseOpen,
    beatId: options.beatId,
    from: options.from,
  });
}

/**
 * Rebuilds stored Fix Round (`fix_rounds.steps_json`) and Daily Questions
 * (`recall_daily_sessions.items_json`) Step links from `lessonId`, `beatId`, and
 * the row's `exam_id` (defaulting legacy rows without `exam_id` to `'ccar-f'`),
 * ignoring any previously stored `href`.
 */
export function rebuildStoredStepHref(options: RebuildStoredStepHrefOptions): string {
  const exam: ExamCode = options.rowExamId ?? 'ccar-f';
  return teachingStepHref({
    lessonId: options.lessonId,
    beatId: options.beatId,
    exam,
    showExamParam: options.showExamParam,
    isSharedLesson: options.isSharedLesson,
    isCourseOpen: options.isCourseOpen,
    from: options.from ?? null,
  });
}

export function lessonReturnToHref(
  lessonId: string,
  options: LessonReturnToOptions
): string {
  return lessonHref(lessonId, {
    exam: options.exam,
    showExamParam: options.showExamParam,
    isSharedLesson: options.isSharedLesson,
    isVisitorFirstLesson: options.isVisitorFirstLesson,
    beatId: options.initialBeatId,
    stepNumber: options.initialStepNumber,
    view: options.initialView ?? null,
    quizQuestionNumber: options.initialQuizQuestionNumber ?? null,
    from: options.from ?? null,
  });
}

/**
 * Removes `?beat=`, `?step=`, `?view=`, `?question=`, and `?from=` from a Lesson URL
 * while preserving `?exam=` (and any other non-deep-link query params plus hash).
 * Returns `null` when the pathname does not match `lessonId` or nothing needs removal.
 */
export function addressWithoutLinkedStepHref(
  lessonId: string,
  location: LessonAddressLocation
): string | null {
  if (location.pathname !== `/lessons/${encodeURIComponent(lessonId)}`) return null;
  const params = new URLSearchParams(location.search);
  if (
    !params.has('beat') &&
    !params.has('step') &&
    !params.has('view') &&
    !params.has('question') &&
    !params.has('from')
  ) {
    return null;
  }
  params.delete('beat');
  params.delete('step');
  params.delete('view');
  params.delete('question');
  params.delete('from');
  const query = params.toString();
  return `${location.pathname}${query ? `?${query}` : ''}${location.hash}`;
}

// ============================================================================
// Auth links, signed-out redirects, and VisitorHeader links
// ============================================================================

export function signInHref(
  returnTo?: string | null,
  options?: { readonly error?: string | null }
): string {
  const parts: string[] = [];
  const trimmedReturnTo = returnTo?.trim();
  if (trimmedReturnTo) {
    parts.push(`returnTo=${encodeURIComponent(trimmedReturnTo)}`);
  }
  const trimmedError = options?.error?.trim();
  if (trimmedError) {
    parts.push(`error=${encodeURIComponent(trimmedError)}`);
  }
  return parts.length > 0 ? `/sign-in?${parts.join('&')}` : '/sign-in';
}

export function signUpHref(returnTo?: string | null): string {
  const trimmedReturnTo = returnTo?.trim();
  return trimmedReturnTo ? `/sign-up?returnTo=${encodeURIComponent(trimmedReturnTo)}` : '/sign-up';
}

export function googleSignInHref(returnTo?: string | null): string {
  const trimmedReturnTo = returnTo?.trim();
  return trimmedReturnTo
    ? `/sign-in/google?returnTo=${encodeURIComponent(trimmedReturnTo)}`
    : '/sign-in/google';
}

/**
 * Builds the `returnTo` path for signed-out redirects on `/course`, `/mocks`,
 * `/questions`, and non-guest `/lessons/<id>`, preserving any statically
 * registered `?exam=` code (even if Hidden) and omitting `?exam=` when absent.
 */
export function signedOutTargetHref(options: SignedOutRedirectOptions): string {
  const params = new URLSearchParams();
  if (options.registeredExam) {
    params.set('exam', options.registeredExam);
  }
  if (options.extraParams) {
    for (const [key, value] of Object.entries(options.extraParams)) {
      if (key === 'exam') continue;
      if (typeof value === 'string' && value.trim().length > 0) {
        params.set(key, value.trim());
      }
    }
  }
  const query = params.toString();
  return query ? `${options.pathname}?${query}` : options.pathname;
}

export function signedOutSignInRedirectHref(options: SignedOutRedirectOptions): string {
  return signInHref(signedOutTargetHref(options));
}

/**
 * VisitorHeader link builder (#220):
 * - Emits bare `/course/overview` and `/sign-in` when `showExamParam` is `false`,
 *   on `/` with no open `introspect-exam` cookie, or on other visitor pages.
 * - Emits `/course/overview?exam=<code>` and `/sign-in?returnTo=%2Fcourse%3Fexam%3D<code>`
 *   when `showExamParam` is `true` on `/course/overview` or on `/` with open cookie `<code>`.
 */
export function visitorHeaderHrefs(options: VisitorHeaderHrefsOptions): VisitorHeaderHrefs {
  const isContextualPage =
    options.currentPath === '/course/overview' || options.currentPath === '/';
  if (options.showExamParam && isContextualPage && options.openExam) {
    const ctx: ExamUrlContext = { exam: options.openExam, showExamParam: true };
    return {
      overviewHref: courseOverviewHref(ctx),
      signInHref: signInHref(courseHomeHref(ctx)),
    };
  }
  return {
    overviewHref: '/course/overview',
    signInHref: '/sign-in',
  };
}
