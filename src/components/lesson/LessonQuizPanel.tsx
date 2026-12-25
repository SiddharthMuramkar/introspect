'use client';

import Link from 'next/link';
import { ArrowRight, Check, X } from 'lucide-react';
import type {
  ConceptCheckGradingResult,
  LessonNextStepDTO,
  LessonQuizQuestionMetaDTO,
  PersistedSurfaceDTO,
  StepWidgetLoadErrorDTO,
} from '@/lib/contracts';
import { DynamicA2uiSurface } from '@/components/a2ui/DynamicA2uiSurface';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractSurfaceGrading(
  surface: PersistedSurfaceDTO | undefined
): ConceptCheckGradingResult | null {
  if (!surface || surface.widgetKind !== 'concept_check') return null;
  const state = isRecord(surface.state) ? surface.state : null;
  const raw = state?.grading ?? state?.result ?? state?.lastResult;
  if (
    isRecord(raw) &&
    typeof raw.submissionId === 'string' &&
    typeof raw.isCorrect === 'boolean'
  ) {
    return raw as unknown as ConceptCheckGradingResult;
  }
  return null;
}

function extractSurfacePrompt(surface: PersistedSurfaceDTO | undefined): string {
  if (!surface) return '';
  const cs = isRecord(surface.createSurfaceMessage.createSurface)
    ? surface.createSurfaceMessage.createSurface
    : null;
  const components = Array.isArray(cs?.components) ? cs.components : [];
  for (const comp of components) {
    if (isRecord(comp) && typeof comp.prompt === 'string' && comp.prompt.trim()) {
      return comp.prompt.trim();
    }
  }
  return surface.title;
}

export interface LessonQuizPanelProps {
  quizQuestions: LessonQuizQuestionMetaDTO[];
  questionIndex: number;
  surfaces: PersistedSurfaceDTO[];
  totalBeats: number;
  retakeEpoch: number;
  busy: boolean;
  widgetErrors: StepWidgetLoadErrorDTO[];
  faultedSurfaceIds: Record<string, boolean>;
  onSelectQuestion: (questionIndex: number) => void;
  onGoToStep: (beatIndex: number) => void;
  onFinishQuiz: () => void;
  onRetryLoad: () => void;
  onContinueInChat: () => void;
  renderConflictBanner: (surfaceId: string) => React.ReactNode;
}

export function LessonQuizPanel({
  quizQuestions,
  questionIndex,
  surfaces,
  totalBeats,
  retakeEpoch,
  busy,
  widgetErrors,
  faultedSurfaceIds,
  onSelectQuestion,
  onGoToStep,
  onFinishQuiz,
  onRetryLoad,
  onContinueInChat,
  renderConflictBanner,
}: LessonQuizPanelProps) {
  const safeIndex = Math.max(0, Math.min(questionIndex, Math.max(0, quizQuestions.length - 1)));
  const currentQuestion = quizQuestions[safeIndex];
  const surfaceById = new Map(surfaces.map((s) => [s.surfaceId, s]));

  const currentSurface = currentQuestion
    ? surfaceById.get(currentQuestion.surfaceId)
    : undefined;
  const currentGrading = extractSurfaceGrading(currentSurface);

  let gradedCount = 0;
  let correctCount = 0;
  let firstUnansweredIndex = -1;
  for (let i = 0; i < quizQuestions.length; i++) {
    const g = extractSurfaceGrading(surfaceById.get(quizQuestions[i].surfaceId));
    if (g) {
      gradedCount += 1;
      if (g.isCorrect) correctCount += 1;
    } else if (firstUnansweredIndex === -1) {
      firstUnansweredIndex = i;
    }
  }
  const allGraded = quizQuestions.length > 0 && gradedCount === quizQuestions.length;
  const isLastQuestion = safeIndex >= quizQuestions.length - 1;

  return (
    <section
      aria-label="Lesson quiz"
      data-testid="lesson-quiz-panel"
      className="flex min-w-0 flex-col gap-6"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-title text-ink">Quiz</h2>
          <p
            data-testid="quiz-progress-indicator"
            className="text-note text-ink-faint tabular-nums"
          >
            Question {safeIndex + 1} of {quizQuestions.length}
            {gradedCount > 0 ? ` · ${correctCount} of ${quizQuestions.length} right` : ''}
          </p>
        </div>

        <div
          role="group"
          aria-label="Quiz questions"
          className="flex items-center gap-2"
        >
          {quizQuestions.map((q, idx) => {
            const g = extractSurfaceGrading(surfaceById.get(q.surfaceId));
            const isCurrent = idx === safeIndex;
            const canJump = Boolean(g) || idx === safeIndex || idx === firstUnansweredIndex;
            const barClass = isCurrent
              ? 'bg-accent'
              : g?.isCorrect
                ? 'bg-ok/70'
                : g
                  ? 'bg-warn/70'
                  : 'bg-line';
            return (
              <button
                key={q.assetId}
                type="button"
                disabled={busy || !canJump}
                aria-current={isCurrent ? 'step' : undefined}
                aria-label={`Question ${idx + 1} of ${quizQuestions.length}`}
                data-testid={`quiz-dot-${idx}`}
                onClick={() => onSelectQuestion(idx)}
                className="flex min-w-0 flex-1 items-center py-1.5 disabled:cursor-default"
              >
                <span className={`block h-1.5 w-full rounded-full transition-colors ${barClass}`} />
              </button>
            );
          })}
        </div>
      </div>

      {widgetErrors.length > 0 && (
        <div
          role="alert"
          data-testid="quiz-widget-error"
          className="panel border-bad p-5 text-ui"
        >
          <p className="font-medium text-ink">{widgetErrors[0].message}</p>
          <button
            type="button"
            onClick={onRetryLoad}
            className="btn-secondary mt-3"
          >
            Try again
          </button>
        </div>
      )}

      {currentSurface ? (
        <div
          key={`${currentSurface.surfaceId}:${retakeEpoch}`}
          data-testid={`quiz-surface-${currentSurface.surfaceId}`}
          data-surface-id={currentSurface.surfaceId}
          className="min-w-0"
        >
          {renderConflictBanner(currentSurface.surfaceId)}
          <DynamicA2uiSurface
            surface={currentSurface}
            simulateRenderError={Boolean(faultedSurfaceIds[currentSurface.surfaceId])}
            onContinueInChat={onContinueInChat}
          />
        </div>
      ) : (
        <div className="panel p-5 text-ui text-ink-muted">
          <p>Opening question…</p>
        </div>
      )}

      {currentQuestion && currentGrading && !currentGrading.isCorrect && (
        <div
          data-testid="quiz-missed-step-callout"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-ui"
        >
          <p className="min-w-0 text-ink-muted">
            Need a quick refresher? This question covers Step {currentQuestion.coversBeatIndex + 1}.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => onGoToStep(currentQuestion.coversBeatIndex)}
            data-testid="quiz-missed-step-link"
            className="btn-quiet shrink-0 text-accent"
          >
            Review Step {currentQuestion.coversBeatIndex + 1}: {currentQuestion.coversStepTitle}
          </button>
        </div>
      )}

      <nav
        aria-label="Quiz navigation"
        data-testid="quiz-navigation"
        className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-5"
      >
        {safeIndex > 0 ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onSelectQuestion(safeIndex - 1)}
            data-testid="quiz-prev-button"
            className="btn-quiet"
          >
            Previous question
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => onGoToStep(Math.max(0, totalBeats - 1))}
            data-testid="quiz-back-to-step-button"
            className="btn-quiet"
          >
            Back to Step {totalBeats}
          </button>
        )}

        {currentGrading && (
          !isLastQuestion ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onSelectQuestion(safeIndex + 1)}
              data-testid="quiz-next-button"
              className="btn-primary"
            >
              Next question
            </button>
          ) : allGraded ? (
            <button
              type="button"
              disabled={busy}
              onClick={onFinishQuiz}
              data-testid="quiz-finish-button"
              className="btn-primary"
            >
              Finish quiz
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onSelectQuestion(firstUnansweredIndex >= 0 ? firstUnansweredIndex : 0)
              }
              data-testid="quiz-next-button"
              className="btn-primary"
            >
              Answer remaining question
            </button>
          )
        )}
      </nav>
    </section>
  );
}

export interface LessonEndScreenProps {
  quizQuestions: LessonQuizQuestionMetaDTO[];
  surfaces: PersistedSurfaceDTO[];
  nextStep: LessonNextStepDTO | null;
  busy: boolean;
  isGuest?: boolean;
  onGoToStep: (beatIndex: number) => void;
  onRetakeQuiz: () => void;
}

export function LessonEndScreen({
  quizQuestions,
  surfaces,
  nextStep,
  busy,
  isGuest = false,
  onGoToStep,
  onRetakeQuiz,
}: LessonEndScreenProps) {
  const hasQuiz = quizQuestions.length > 0;
  const surfaceById = new Map(surfaces.map((s) => [s.surfaceId, s]));

  const reviewItems = quizQuestions.map((q) => {
    const surface = surfaceById.get(q.surfaceId);
    const grading = extractSurfaceGrading(surface);
    return {
      meta: q,
      prompt: extractSurfacePrompt(surface),
      grading,
    };
  });

  const correctCount = reviewItems.filter((item) => item.grading?.isCorrect).length;
  const totalQuestions = quizQuestions.length;

  const effectiveNextStep: LessonNextStepDTO = nextStep ?? {
    kind: 'course_home',
    href: '/course',
    label: 'Back to Course Home',
    title: 'Course Home',
  };

  const scoreSummaryText =
    correctCount === totalQuestions
      ? 'Nice work. Everything from this lesson stuck.'
      : correctCount > 0
        ? 'This lesson is complete. Jump back to any step below if you want another look.'
        : 'This lesson is complete. Revisit any step below whenever you want another pass.';

  return (
    <section
      aria-label="Lesson complete"
      data-testid="lesson-end-screen"
      className="flex min-w-0 flex-col gap-6"
    >
      <div className="space-y-3">
        <p className="text-note font-medium text-ok">Lesson complete</p>

        {hasQuiz ? (
          <>
            <h2
              data-testid="lesson-quiz-score"
              className="font-display text-title text-ink tabular-nums"
            >
              You got {correctCount} out of {totalQuestions}
            </h2>
            <p className="max-w-[60ch] text-body text-ink-muted">{scoreSummaryText}</p>
          </>
        ) : (
          <>
            <h2 className="font-display text-title text-ink">
              You finished all the steps in this lesson
            </h2>
            <p className="max-w-[60ch] text-body text-ink-muted">
              Ready for what comes next? Continue below or jump back to any step above.
            </p>
          </>
        )}
      </div>

      {hasQuiz && (
        <ul
          data-testid="lesson-end-quiz-review"
          className="divide-y divide-line border-y border-line"
        >
          {reviewItems.map(({ meta, prompt, grading }) => {
            const isCorrect = Boolean(grading?.isCorrect);
            return (
              <li
                key={meta.assetId}
                data-testid={`end-quiz-item-${meta.questionIndex}`}
                className="flex flex-col gap-2 py-4"
              >
                <div className="flex items-start gap-2.5">
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 shrink-0 ${isCorrect ? 'text-ok' : 'text-warn'}`}
                  >
                    {isCorrect ? <Check className="size-4" /> : <X className="size-4" />}
                  </span>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p className="text-ui font-medium break-words text-ink">
                      <span className="mr-2 text-note text-ink-faint tabular-nums">
                        Q{meta.questionIndex + 1}
                      </span>
                      {prompt || `Question ${meta.questionIndex + 1}`}
                    </p>
                    <p className={`text-note font-medium ${isCorrect ? 'text-ok' : 'text-warn'}`}>
                      {isCorrect ? 'Correct' : 'Missed'}
                    </p>
                    {!isCorrect && grading?.rationale && (
                      <p className="text-note break-words text-ink-muted">{grading.rationale}</p>
                    )}
                    {!isCorrect && (
                      <div className="pt-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onGoToStep(meta.coversBeatIndex)}
                          data-testid={`end-missed-step-link-${meta.questionIndex}`}
                          className="btn-quiet text-accent"
                        >
                          Review Step {meta.coversBeatIndex + 1}: {meta.coversStepTitle}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {isGuest && (
        <p
          data-testid="lesson-end-guest-note"
          className="max-w-[60ch] text-ui text-ink-muted"
        >
          Create a free account to keep your progress and continue to the next lesson.
        </p>
      )}

      <div
        data-testid="lesson-end-actions"
        className="flex flex-wrap items-center gap-x-6 gap-y-3 pt-1"
      >
        {isGuest ? (
          <>
            <Link
              href={`/sign-up?returnTo=${encodeURIComponent(effectiveNextStep.href)}`}
              data-testid="lesson-end-next-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              <span>Create a free account</span>
              <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
            </Link>
            <Link
              href={`/sign-in?returnTo=${encodeURIComponent(effectiveNextStep.href)}`}
              data-testid="lesson-end-signin-link"
              className="btn-quiet"
            >
              Sign in
            </Link>
          </>
        ) : (
          <Link
            href={effectiveNextStep.href}
            data-testid="lesson-end-next-cta"
            className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
          >
            <span>{effectiveNextStep.label}</span>
            <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
          </Link>
        )}

        {hasQuiz && (
          <button
            type="button"
            disabled={busy}
            onClick={onRetakeQuiz}
            data-testid="lesson-quiz-retake-button"
            className="btn-quiet"
          >
            Take the quiz again
          </button>
        )}
      </div>
    </section>
  );
}
