import type { PersistedSurfaceDTO } from '@/lib/contracts';

export type RecallSourceKind = 'missed' | 'lesson_review';
export type RecallStage = 'pending_first' | 'pending_confirm' | 'done';

export interface RecallCourseHomeSummaryDTO {
  dueCount: number;
  remainingCount: number;
  skippedToday: boolean;
  completedToday: boolean;
}

export interface RecallAnswerRevealDTO {
  lessonId: string;
  beatId: string;
  beatIndex: number;
  lessonTitle: string;
  stepTitle: string;
  stepHref: string;
}

/**
 * Public per-question metadata sent to `/questions`.
 * Strictly keeps Lesson/Topic/Step fields `null` until `answered === true`
 * so the browser never receives hidden origin metadata before the Learner answers.
 */
export interface RecallQuestionMetaDTO {
  questionIndex: number;
  surfaceId: string;
  answered: boolean;
  isCorrect: boolean | null;
  lessonId: string | null;
  beatId: string | null;
  beatIndex: number | null;
  lessonTitle: string | null;
  stepTitle: string | null;
  stepHref: string | null;
}

export interface RecallSessionItemInternal {
  questionIndex: number;
  recallItemId: string;
  targetKey: string;
  surfaceId: string;
  twinAssetId: string;
  lessonId: string;
  beatId: string;
  beatIndex: number;
  lessonTitle: string;
  stepTitle: string;
  stepHref: string;
  optionOrder: string[];
  answered: boolean;
  isCorrect: boolean | null;
  answeredAt: string | null;
}

export const RECALL_DAILY_SESSION_CONFLICT_ERROR_CODE =
  'recall_daily_session_conflict' as const;

export const RECALL_DAILY_SESSION_CONFLICT_MESSAGE =
  "Another course's daily questions are already open for today. Come back tomorrow, or return to your course.";

/**
 * Thrown when creating a second same-day recall session for another exam hits one of the
 * pre-#219 legacy single-session-per-day unique constraints (`uq_tutor_sessions_learner_recall_date`
 * or `recall_daily_sessions_learner_id_local_date_key`). Never names the other exam.
 */
export class RecallDailySessionConflictError extends Error {
  readonly code = RECALL_DAILY_SESSION_CONFLICT_ERROR_CODE;
  readonly constraint: string | null;

  constructor(options?: { constraint?: string | null; message?: string }) {
    super(options?.message ?? RECALL_DAILY_SESSION_CONFLICT_MESSAGE);
    this.name = 'RecallDailySessionConflictError';
    this.constraint = options?.constraint ?? null;
  }
}

export function isRecallDailySessionConflictError(
  err: unknown
): err is RecallDailySessionConflictError {
  if (err instanceof RecallDailySessionConflictError) return true;
  if (err instanceof Error && err.name === 'RecallDailySessionConflictError') {
    return true;
  }
  return false;
}

export interface RecallSessionStateDTO {
  dailySessionId: string;
  sessionId: string;
  examId: string;
  localDate: string;
  contentReleaseId: string;
  currentQuestionIndex: number;
  completed: boolean;
  completedAt: string | null;
  questions: RecallQuestionMetaDTO[];
  surfaces: PersistedSurfaceDTO[];
}
