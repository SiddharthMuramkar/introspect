import type { Metadata } from 'next';
import {
  readChosenExamCookie,
  resolvePageExam,
} from '@/lib/auth/chosen-exam';
import { getCurrentLearner } from '@/lib/auth/session';
import { PRODUCT_NAME } from '@/lib/brand';
import {
  getExamRegistryEntry,
  type ExamCode,
} from '@/lib/content/exam-registry';
import {
  examOfAttempt,
  openExams,
  withExamVisibilityCache,
  type ExamContext,
  type VisibilityDbQueryable,
} from '@/lib/content/exam-visibility';
import { getDbPool } from '@/lib/db/pool';

/**
 * Server-only helpers for viewer-aware browser tab titles, About the exam
 * meta descriptions, and visitor-only site metadata / sitemap / OG visibility (#227).
 *
 * SERVER-ONLY MODULE: Do NOT import at runtime from any `'use client'` file.
 */

export const TITLE_SEGMENT_SEPARATOR = ' · ' as const;

export const SHARE_IMAGE_URL = '/opengraph-image' as const;
export const SHARE_IMAGE_WIDTH = 1200 as const;
export const SHARE_IMAGE_HEIGHT = 630 as const;

export const SINGLE_COURSE_ROOT_TITLE =
  `${PRODUCT_NAME} · Claude Certified Architect exam prep` as const;
export const MULTI_EXAM_ROOT_TITLE =
  `${PRODUCT_NAME} · Claude certification exam prep` as const;

export const SINGLE_COURSE_ROOT_DESCRIPTION =
  'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.' as const;
export const MULTI_EXAM_ROOT_DESCRIPTION =
  'Lessons, labs and a tutor for Claude certification exams.' as const;

export const SINGLE_COURSE_SHARE_IMAGE_ALT =
  `${PRODUCT_NAME}: practice for the Claude Certified Architect exam` as const;
export const MULTI_EXAM_SHARE_IMAGE_ALT =
  `${PRODUCT_NAME}: practice for your Claude certification exam` as const;

export const CCAR_F_ABOUT_EXAM_DESCRIPTION =
  'Format, passing score, domain weights, all 30 exam objectives, eligibility, fees, and booking details for the Claude Certified Architect – Foundations exam.' as const;

export type SearchParamsRecord = Record<string, string | string[] | undefined>;

export function isQueryablePool(pool: unknown): pool is VisibilityDbQueryable {
  return Boolean(pool && typeof (pool as { query?: unknown }).query === 'function');
}

export function readExamQueryParam(sp: SearchParamsRecord | undefined): string | null {
  const raw = sp?.exam;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function formatExamPageTitle(
  baseTitle: string,
  examShortName: string | null | undefined,
  openCourseCount: number
): string {
  const trimmedShortName = typeof examShortName === 'string' ? examShortName.trim() : '';
  if (openCourseCount >= 2 && trimmedShortName.length > 0) {
    return `${baseTitle}${TITLE_SEGMENT_SEPARATOR}${trimmedShortName}`;
  }
  return baseTitle;
}

export function resolveExamShortName(
  examCode: ExamCode | null | undefined,
  openCourseOptions?: readonly { readonly examCode: ExamCode; readonly shortName: string }[]
): string | null {
  if (!examCode) return null;
  const fromOptions = openCourseOptions?.find((option) => option.examCode === examCode)?.shortName;
  if (fromOptions && fromOptions.trim().length > 0) {
    return fromOptions.trim();
  }
  try {
    return getExamRegistryEntry(examCode).shortName;
  } catch {
    return null;
  }
}

export function formatAboutExamDescription(exam: ExamContext | null | undefined): string {
  if (!exam || exam.examCode === 'ccar-f') {
    return CCAR_F_ABOUT_EXAM_DESCRIPTION;
  }
  const skillCount =
    exam.contract.taskStatements.length > 0
      ? exam.contract.taskStatements.length
      : exam.contract.inventory.taskStatements;
  return `Format, passing score, area weights, all ${skillCount} exam skills, eligibility, fees, and booking details for the ${exam.contract.fullName} exam.`;
}

export function sortExamsByContractRowOrder(exams: readonly ExamContext[]): ExamContext[] {
  return [...exams].sort(
    (a, b) => a.contract.liveRowId - b.contract.liveRowId || a.rowNumber - b.rowNumber
  );
}

/**
 * Loads visitor-visible live Courses (`openExams(null)`) strictly ignoring
 * `can_open_hidden_courses` and learner sessions. Falls back to `[]` on a DB
 * outage or mocked non-queryable test pool so callers degrade to single-course output.
 */
export async function loadVisitorLiveExamsSafe(): Promise<ExamContext[]> {
  try {
    if (typeof getDbPool !== 'function') {
      return [];
    }
    const pool = await getDbPool();
    if (!isQueryablePool(pool)) {
      return [];
    }
    const liveExams = await openExams(null, pool);
    return sortExamsByContractRowOrder(liveExams);
  } catch {
    return [];
  }
}

/**
 * Builds dynamic metadata for signed-in multi-exam routes (`/course`, `/mocks`, `/questions`).
 * Falls back to plain `baseTitle` when signed out, when only 1 Course is open, or on DB outage.
 */
export async function buildSignedInMultiExamPageMetadata(params: {
  readonly baseTitle: string;
  readonly searchParams?: Promise<SearchParamsRecord>;
}): Promise<Metadata> {
  try {
    const [learner, sp] = await Promise.all([
      getCurrentLearner(),
      params.searchParams ? params.searchParams : Promise.resolve(undefined),
    ]);
    if (!learner || typeof getDbPool !== 'function') {
      return { title: params.baseTitle };
    }
    const pool = await getDbPool();
    if (!isQueryablePool(pool)) {
      return { title: params.baseTitle };
    }
    return await withExamVisibilityCache(async () => {
      const openCourses = await openExams(learner, pool);
      const resolved = resolvePageExam({
        viewer: learner,
        openCourses,
        queryExam: readExamQueryParam(sp),
      });
      if (!resolved) {
        return { title: params.baseTitle };
      }
      return {
        title: formatExamPageTitle(
          params.baseTitle,
          resolved.exam.contract.shortName,
          openCourses.length
        ),
      };
    });
  } catch {
    return { title: params.baseTitle };
  }
}

/**
 * Builds dynamic metadata for `/course/overview` (both public visitors and signed-in Learners),
 * including viewer-aware title and meta description. Falls back to Architect – Foundations
 * single-course metadata on DB outage or closed/unknown `?exam=`.
 */
export async function buildAboutExamPageMetadata(params?: {
  readonly searchParams?: Promise<SearchParamsRecord>;
}): Promise<Metadata> {
  const fallback: Metadata = {
    title: 'About the exam',
    description: CCAR_F_ABOUT_EXAM_DESCRIPTION,
  };
  try {
    const [learner, sp] = await Promise.all([
      getCurrentLearner(),
      params?.searchParams ? params.searchParams : Promise.resolve(undefined),
    ]);
    const requestedExam = readExamQueryParam(sp);
    const cookieExam = learner ? null : await readChosenExamCookie();
    if (typeof getDbPool !== 'function') {
      return fallback;
    }
    const pool = await getDbPool();
    if (!isQueryablePool(pool)) {
      return fallback;
    }
    return await withExamVisibilityCache(async () => {
      const openCourses = await openExams(learner, pool);
      const resolved = resolvePageExam({
        viewer: learner,
        openCourses,
        queryExam: requestedExam,
        cookieExam,
      });
      if (!resolved) {
        return fallback;
      }
      return {
        title: formatExamPageTitle(
          'About the exam',
          resolved.exam.contract.shortName,
          openCourses.length
        ),
        description: formatAboutExamDescription(resolved.exam),
      };
    });
  } catch {
    return fallback;
  }
}

/**
 * Builds dynamic metadata for owned-attempt routes (`/attempts/[attemptId]`,
 * `/attempts/[attemptId]/results`, `/attempts/[attemptId]/debrief`).
 * Resolves via `examOfAttempt` (ownership only, never gating on `isCourseOpen`)
 * so an owned attempt keeps `<Page> · <short name>` when 2+ Courses are open
 * even if its Course is later hidden.
 */
export async function buildAttemptPageMetadata(params: {
  readonly baseTitle: string;
  readonly attemptId: string;
}): Promise<Metadata> {
  try {
    const learner = await getCurrentLearner();
    if (!learner || typeof getDbPool !== 'function') {
      return { title: params.baseTitle };
    }
    const pool = await getDbPool();
    if (!isQueryablePool(pool)) {
      return { title: params.baseTitle };
    }
    return await withExamVisibilityCache(async () => {
      const [resolution, openCourses] = await Promise.all([
        examOfAttempt(learner, params.attemptId, pool),
        openExams(learner, pool),
      ]);
      if (!resolution) {
        return { title: params.baseTitle };
      }
      return {
        title: formatExamPageTitle(
          params.baseTitle,
          resolution.exam.contract.shortName,
          openCourses.length
        ),
      };
    });
  } catch {
    return { title: params.baseTitle };
  }
}
