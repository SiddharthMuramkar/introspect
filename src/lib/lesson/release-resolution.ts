import { examOfId, type ExamCode } from '@/lib/content/exam-registry';
import type { ExamContext } from '@/lib/content/exam-visibility';
import type { DbQueryable } from '@/lib/content/projections';
import type { LessonProgressStatus } from '@/lib/contracts';

/**
 * Shared Lesson version-resolution helper (#207).
 *
 * Reads open releases exclusively via `#206`'s `openExams(viewer)` passed in by callers
 * (NEVER queries `active_release` directly). Used identically by Lesson pages/APIs and
 * `materializeDueFinishedLessons` so every Course agrees on which release supplies a
 * Lesson's Step text, Interactive Widgets, Lesson Quiz, and returning daily-question twins.
 */

export type SharedLessonExamSlice = Pick<
  ExamContext,
  'examCode' | 'releaseId' | 'namespace'
>;

export interface SharedLessonSessionPin {
  readonly pinnedContentReleaseId: string;
  readonly pinnedCorpusNamespace: string;
}

export interface SharedLessonReleaseResolutionInput {
  readonly lessonId: string;
  readonly addressExam: SharedLessonExamSlice;
  readonly openExams: readonly SharedLessonExamSlice[];
  readonly existingSession: SharedLessonSessionPin | null;
  readonly progressStatus: LessonProgressStatus | null;
  /** Checks whether `releaseId` contains `lessonId` in `lessons`. */
  readonly releaseHasLesson: (
    releaseId: string,
    lessonId: string
  ) => Promise<boolean> | boolean;
}

export type SharedLessonResolutionReason =
  | 'finished_pinned'
  | 'home_open_release'
  | 'unfinished_pinned_open_fallback'
  | 'address_exam_release';

export interface SharedLessonReleaseResolution {
  readonly homeExamId: ExamCode;
  readonly addressExamId: ExamCode;
  readonly isCopy: boolean;
  readonly contentReleaseId: string;
  readonly corpusNamespace: string;
  /**
   * `true` when an existing unfinished session's pinned `(releaseId, namespace)` differs
   * from the resolved target `(contentReleaseId, corpusNamespace)` and should migrate.
   * Always `false` for completed Lessons with a `tutor_sessions` row and for new sessions.
   */
  readonly shouldMigrate: boolean;
  readonly reason: SharedLessonResolutionReason;
}

/**
 * Resolves the content release and corpus namespace for a Lesson:
 *
 * 1. **Finished Lesson WITH a `tutor_sessions` row** (`progressStatus === 'completed'` and
 *    `existingSession !== null`): **always stays pinned** to `existingSession.pinnedContentReleaseId`
 *    and `existingSession.pinnedCorpusNamespace`.
 * 2. **Home's open release**: if `homeExamId = examOfId(lessonId)` is in `openExams` and its
 *    active release contains `lessonId`, resolves to Home's active release (for new Lessons,
 *    unfinished Lessons, AND finished Lessons without a `tutor_sessions` row).
 * 3. **Unfinished-only fallback** (when Home is absent from `openExams` or lacks `lessonId`):
 *    if `existingSession !== null` and `progressStatus !== 'completed'`, keeps
 *    `existingSession.pinnedContentReleaseId` while it matches ANY exam's active release in
 *    `openExams` containing `lessonId` (updating namespace if that active release switched
 *    namespaces).
 * 4. **Address exam live release**: otherwise resolves to `addressExam.releaseId` and
 *    `addressExam.namespace`.
 */
export async function resolveSharedLessonContentRelease(
  input: SharedLessonReleaseResolutionInput
): Promise<SharedLessonReleaseResolution> {
  const homeExamId = examOfId(input.lessonId);
  const addressExamId = input.addressExam.examCode;
  const isCopy = addressExamId !== homeExamId;
  const isFinished = input.progressStatus === 'completed';

  // 1. Finished Lesson WITH `tutor_sessions` row: always stays pinned.
  if (isFinished && input.existingSession !== null) {
    return {
      homeExamId,
      addressExamId,
      isCopy,
      contentReleaseId: input.existingSession.pinnedContentReleaseId,
      corpusNamespace: input.existingSession.pinnedCorpusNamespace,
      shouldMigrate: false,
      reason: 'finished_pinned',
    };
  }

  // 2. Home's open release (applies to new, unfinished, AND finished-without-session).
  const homeOpenExam = input.openExams.find((exam) => exam.examCode === homeExamId);
  if (homeOpenExam) {
    const homeHasLesson = await input.releaseHasLesson(
      homeOpenExam.releaseId,
      input.lessonId
    );
    if (homeHasLesson) {
      const shouldMigrate =
        !isFinished &&
        input.existingSession !== null &&
        (input.existingSession.pinnedContentReleaseId !== homeOpenExam.releaseId ||
          input.existingSession.pinnedCorpusNamespace !== homeOpenExam.namespace);
      return {
        homeExamId,
        addressExamId,
        isCopy,
        contentReleaseId: homeOpenExam.releaseId,
        corpusNamespace: homeOpenExam.namespace,
        shouldMigrate,
        reason: 'home_open_release',
      };
    }
  }

  // 3. Unfinished-only fallback when Home is absent from `openExams` or lacks `lessonId`:
  //    keep `existingSession.pinnedContentReleaseId` while it matches ANY exam's active release
  //    in `openExams` containing `lessonId`.
  if (!isFinished && input.existingSession !== null) {
    const matchingOpenExam = input.openExams.find(
      (exam) => exam.releaseId === input.existingSession!.pinnedContentReleaseId
    );
    if (matchingOpenExam) {
      const pinnedHasLesson = await input.releaseHasLesson(
        matchingOpenExam.releaseId,
        input.lessonId
      );
      if (pinnedHasLesson) {
        return {
          homeExamId,
          addressExamId,
          isCopy,
          contentReleaseId: matchingOpenExam.releaseId,
          corpusNamespace: matchingOpenExam.namespace,
          shouldMigrate:
            input.existingSession.pinnedCorpusNamespace !== matchingOpenExam.namespace,
          reason: 'unfinished_pinned_open_fallback',
        };
      }
    }
  }

  // 4. Address exam's live release (new session, finished-without-session when Home is closed
  //    or lacks `lessonId`, or unfinished session whose pinned release is no longer open).
  const shouldMigrate =
    !isFinished &&
    input.existingSession !== null &&
    (input.existingSession.pinnedContentReleaseId !== input.addressExam.releaseId ||
      input.existingSession.pinnedCorpusNamespace !== input.addressExam.namespace);

  return {
    homeExamId,
    addressExamId,
    isCopy,
    contentReleaseId: input.addressExam.releaseId,
    corpusNamespace: input.addressExam.namespace,
    shouldMigrate,
    reason: 'address_exam_release',
  };
}

/**
 * Memoized single-call `releaseHasLesson` checker backed by Postgres `lessons`.
 * Optionally pre-seeds known `(releaseId, lessonId)` pairs (such as `addressExam` already
 * verified by `requireExam`) to avoid redundant round trips.
 */
export function createDbReleaseHasLessonChecker(
  db: DbQueryable,
  knownPresent?: ReadonlySet<string>
): (releaseId: string, lessonId: string) => Promise<boolean> {
  const cache = new Map<string, boolean>();
  if (knownPresent) {
    for (const key of knownPresent) {
      cache.set(key, true);
    }
  }
  return async (releaseId: string, lessonId: string): Promise<boolean> => {
    const key = `${releaseId}\0${lessonId}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;

    const res = await db.query<{ ok: number }>(
      `SELECT 1 AS ok
         FROM lessons
        WHERE content_release_id = $1
          AND lesson_id = $2
        LIMIT 1`,
      [releaseId, lessonId]
    );
    const present = res.rows.length > 0;
    cache.set(key, present);
    return present;
  };
}

/**
 * Batch-checks `(content_release_id, lesson_id)` presence in one SQL query for multi-lesson
 * callers such as `materializeDueFinishedLessons`. Returns a `Set` keyed by
 * `${releaseId}\0${lessonId}`.
 */
export async function batchLoadLessonReleasePresence(
  db: DbQueryable,
  releaseIds: readonly string[],
  lessonIds: readonly string[]
): Promise<ReadonlySet<string>> {
  const uniqueReleases = [...new Set(releaseIds.filter(Boolean))];
  const uniqueLessons = [...new Set(lessonIds.filter(Boolean))];
  if (uniqueReleases.length === 0 || uniqueLessons.length === 0) {
    return new Set<string>();
  }

  const res = await db.query<{ content_release_id: string; lesson_id: string }>(
    `SELECT content_release_id, lesson_id
       FROM lessons
      WHERE content_release_id = ANY($1::text[])
        AND lesson_id = ANY($2::text[])`,
    [uniqueReleases, uniqueLessons]
  );

  const present = new Set<string>();
  for (const row of res.rows) {
    present.add(`${row.content_release_id}\0${row.lesson_id}`);
  }
  return present;
}
