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

export interface RecallSessionStateDTO {
  dailySessionId: string;
  sessionId: string;
  localDate: string;
  contentReleaseId: string;
  currentQuestionIndex: number;
  completed: boolean;
  completedAt: string | null;
  questions: RecallQuestionMetaDTO[];
  surfaces: PersistedSurfaceDTO[];
}
