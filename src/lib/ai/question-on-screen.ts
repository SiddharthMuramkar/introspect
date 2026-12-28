import type { LessonViewMode, SurfaceProjection } from '@/lib/contracts';
import type { LoadedDebriefSessionContext } from '@/lib/debrief';
import type { LoadedTutorSessionContext } from '@/lib/lesson/session-service';

/** The question the Learner is looking at, as the server knows it. */
export interface QuestionOnScreen {
  place: 'step_check' | 'new_view_check' | 'lesson_quiz' | 'extra_practice' | 'debrief_question';
  surfaceId: string | null;
  /** The number the Learner sees, from 1. */
  questionNumber: number | null;
  /** Position in the submitted attempt, from 0. */
  itemPosition: number | null;
  text: string;
  options: Array<{ letter: string; optionId: string; text: string; isPicked: boolean }>;
  /** Answered: solved, no try left, the Learner chose "Show the answer", or the test was submitted. */
  status: 'open' | 'answered';
  firstTryWrong: boolean;
  /** Null while the question is open. */
  correctLetters: string[] | null;
  /** Null while the question is open. */
  explanation: string | null;
}

/** Today the prompt gets only the widgets on screen, so no question is resolved (#159 adds it). */
export async function resolveQuestionOnScreen(_input: {
  lessonContext: LoadedTutorSessionContext | null;
  debriefContext: LoadedDebriefSessionContext | null;
  beatIndex: number;
  lessonView: LessonViewMode;
  quizQuestionIndex: number;
  learnerText: string;
  surfaceProjections: readonly SurfaceProjection[];
}): Promise<QuestionOnScreen | null> {
  return null;
}
