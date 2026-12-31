'use client';

import { Fragment, useMemo, type ReactNode, type RefObject } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleDot,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  ConceptCheckGradingResult,
  LessonNextStepDTO,
  LessonQuizQuestionMetaDTO,
  PersistedSurfaceDTO,
  StepWidgetLoadErrorDTO,
} from '@/lib/contracts';
import type { RecallQuestionMetaDTO } from '@/lib/recall/types';
import {
  LESSON_BOTTOM_BAR_ROW_CLASS,
  LESSON_NAVIGATION_CONTROLS_CLASS,
} from './lesson-chrome-styles';
import { formatStepNumbersList } from '@/lib/assessments/teaching-steps';
import { signInHref, signUpHref } from '@/lib/course/exam-urls';
import {
  getScoreRailClass,
  getScoreTagClass,
  getScoreTextClass,
} from '@/lib/ui/score-bands';
import { DynamicA2uiSurface } from '@/components/a2ui/DynamicA2uiSurface';
import {
  InlineText,
  useWidgetCallbacks,
  WidgetCallbacksContext,
} from '@/components/a2ui/widgets/shared';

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

function extractSurfaceOptionSignature(surface: PersistedSurfaceDTO | undefined): string {
  if (!surface || surface.widgetKind !== 'concept_check') return '';
  const state = isRecord(surface.state) ? surface.state : null;
  const options = Array.isArray(state?.options) ? state.options : [];
  return options
    .filter(isRecord)
    .map((opt) => (typeof opt.id === 'string' ? opt.id : ''))
    .filter(Boolean)
    .join(',');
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

export interface LessonQuizProgressSummary {
  safeIndex: number;
  currentQuestion: LessonQuizQuestionMetaDTO | undefined;
  currentSurface: PersistedSurfaceDTO | undefined;
  currentGrading: ConceptCheckGradingResult | null;
  surfaceById: Map<string, PersistedSurfaceDTO>;
  gradedCount: number;
  correctCount: number;
  firstUnansweredIndex: number;
  allGraded: boolean;
  isLastQuestion: boolean;
}

export function computeLessonQuizProgress(
  quizQuestions: LessonQuizQuestionMetaDTO[],
  questionIndex: number,
  surfaces: PersistedSurfaceDTO[]
): LessonQuizProgressSummary {
  const safeIndex = Math.max(0, Math.min(questionIndex, Math.max(0, quizQuestions.length - 1)));
  const currentQuestion = quizQuestions[safeIndex];
  const surfaceById = new Map(surfaces.map((s) => [s.surfaceId, s]));
  const currentSurface = currentQuestion ? surfaceById.get(currentQuestion.surfaceId) : undefined;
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

  return {
    safeIndex,
    currentQuestion,
    currentSurface,
    currentGrading,
    surfaceById,
    gradedCount,
    correctCount,
    firstUnansweredIndex,
    allGraded: quizQuestions.length > 0 && gradedCount === quizQuestions.length,
    isLastQuestion: safeIndex >= quizQuestions.length - 1,
  };
}

export interface LessonQuizNavButtonsProps {
  mode?: 'lesson' | 'recall';
  courseHref?: string;
  quizQuestions: LessonQuizQuestionMetaDTO[];
  questionIndex: number;
  surfaces: PersistedSurfaceDTO[];
  totalBeats: number;
  busy: boolean;
  onSelectQuestion: (questionIndex: number) => void;
  onGoToStep: (beatIndex: number) => void;
  onFinishQuiz: () => void;
  /** Optional mobile-only control (e.g., Ask the Tutor) placed inside the same persistent bottom bar. */
  mobileSlot?: ReactNode;
}

export function LessonQuizNavButtons({
  mode = 'lesson',
  courseHref = '/course',
  quizQuestions,
  questionIndex,
  surfaces,
  totalBeats,
  busy,
  onSelectQuestion,
  onGoToStep,
  onFinishQuiz,
  mobileSlot,
}: LessonQuizNavButtonsProps) {
  const { safeIndex, currentGrading, firstUnansweredIndex, allGraded, isLastQuestion } =
    computeLessonQuizProgress(quizQuestions, questionIndex, surfaces);

  return (
    <div className={LESSON_BOTTOM_BAR_ROW_CLASS}>
      <div className={LESSON_NAVIGATION_CONTROLS_CLASS}>
        {safeIndex > 0 ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onSelectQuestion(safeIndex - 1)}
            data-testid="quiz-prev-button"
            className="btn-secondary gap-1.5"
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>Previous question</span>
          </button>
        ) : mode === 'recall' ? (
          <Link
            href={courseHref}
            data-testid="quiz-back-to-course-link"
            className="btn-secondary gap-1.5"
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>Back to course</span>
          </Link>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => onGoToStep(Math.max(0, totalBeats - 1))}
            data-testid="quiz-back-to-step-button"
            className="btn-secondary gap-1.5"
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>Back to Step {totalBeats}</span>
          </button>
        )}
        {mobileSlot}

        {currentGrading &&
          (!isLastQuestion ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onSelectQuestion(safeIndex + 1)}
              data-testid="quiz-next-button"
              className="btn-primary gap-1.5"
            >
              <span>Next question</span>
              <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
            </button>
          ) : allGraded ? (
            <button
              type="button"
              disabled={busy}
              onClick={onFinishQuiz}
              data-testid="quiz-finish-button"
              className="btn-primary gap-1.5"
            >
              <span>{mode === 'recall' ? 'Finish recall' : 'Finish quiz'}</span>
              <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onSelectQuestion(firstUnansweredIndex >= 0 ? firstUnansweredIndex : 0)
              }
              data-testid="quiz-next-button"
              className="btn-primary gap-1.5"
            >
              <span>Answer remaining question</span>
              <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
            </button>
          ))}
      </div>
    </div>
  );
}

export interface LessonQuizPanelProps {
  mode?: 'lesson' | 'recall';
  recallMetaByQuestionIndex?: ReadonlyMap<number, RecallQuestionMetaDTO>;
  quizQuestions: LessonQuizQuestionMetaDTO[];
  questionIndex: number;
  surfaces: PersistedSurfaceDTO[];
  retakeEpoch: number;
  busy: boolean;
  widgetErrors: StepWidgetLoadErrorDTO[];
  faultedSurfaceIds: Record<string, boolean>;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  questionProgressRef?: RefObject<HTMLParagraphElement | null>;
  onSelectQuestion: (questionIndex: number) => void;
  onGoToStep: (beatIndex: number) => void;
  onRetryLoad: () => void;
  onContinueInChat: () => void;
  renderConflictBanner: (surfaceId: string) => ReactNode;
}

const MISSED_STEP_ACTION_LINK_CLASS =
  'inline-flex min-h-11 min-w-11 max-w-full items-center text-left text-ui font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover disabled:cursor-not-allowed disabled:opacity-60 sm:pointer-fine:min-h-10 sm:pointer-fine:min-w-10';

export function LessonQuizPanel({
  mode = 'lesson',
  recallMetaByQuestionIndex,
  quizQuestions,
  questionIndex,
  surfaces,
  retakeEpoch,
  busy,
  widgetErrors,
  faultedSurfaceIds,
  headingRef,
  questionProgressRef,
  onSelectQuestion,
  onGoToStep,
  onRetryLoad,
  onContinueInChat,
  renderConflictBanner,
}: LessonQuizPanelProps) {
  const parentCallbacks = useWidgetCallbacks();
  const isLesson = mode === 'lesson';
  const quizCallbacks = useMemo(
    () => ({ ...parentCallbacks, isLessonQuiz: true }),
    [parentCallbacks]
  );

  const {
    safeIndex,
    currentQuestion,
    currentSurface,
    currentGrading,
    surfaceById,
    gradedCount,
    correctCount,
    firstUnansweredIndex,
  } = computeLessonQuizProgress(quizQuestions, questionIndex, surfaces);
  const currentRecallMeta =
    mode === 'recall' ? recallMetaByQuestionIndex?.get(safeIndex) : undefined;

  const missedStepCallout =
    currentQuestion && currentGrading && !currentGrading.isCorrect
      ? mode === 'recall'
        ? currentRecallMeta?.lessonTitle && currentRecallMeta?.stepHref
          ? {
              prompt: `Need a quick refresher? This question is from ${currentRecallMeta.lessonTitle}.`,
              action: (
                <Link
                  href={currentRecallMeta.stepHref}
                  data-testid="quiz-missed-step-link"
                  className={MISSED_STEP_ACTION_LINK_CLASS}
                >
                  Open the step
                </Link>
              ),
            }
          : null
        : {
            prompt: `Need a quick refresher? This question covers Step ${currentQuestion.coversBeatIndex + 1}.`,
            action: (
              <button
                type="button"
                disabled={busy}
                onClick={() => onGoToStep(currentQuestion.coversBeatIndex)}
                data-testid="quiz-missed-step-link"
                className={MISSED_STEP_ACTION_LINK_CLASS}
              >
                <span className="min-w-0 wrap-anywhere">
                  Review Step {currentQuestion.coversBeatIndex + 1}:{' '}
                  <InlineText text={currentQuestion.coversStepTitle} />
                </span>
              </button>
            ),
          }
      : null;

  return (
    <section
      aria-label={mode === 'recall' ? 'Questions from earlier lessons' : 'Lesson quiz'}
      data-testid="lesson-quiz-panel"
      className={`flex min-w-0 flex-col ${isLesson ? 'lesson-quiz-prose gap-4' : 'gap-6'}`}
    >
      <div className={isLesson ? 'space-y-0.5' : 'space-y-3'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            ref={headingRef}
            tabIndex={-1}
            data-testid="quiz-heading"
            className="font-display text-display text-balance text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Quiz
          </h2>
          <p
            ref={questionProgressRef}
            tabIndex={-1}
            data-testid="quiz-progress-indicator"
            className={isLesson
              ? 'text-note font-semibold text-ink-muted tabular-nums focus:outline-none'
              : 'tag bg-surface text-ink-muted tabular-nums focus:outline-none'}
          >
            Question {safeIndex + 1} of {quizQuestions.length}
            {gradedCount > 0 ? ` · ${correctCount} of ${quizQuestions.length} right` : ''}
          </p>
        </div>

        <div
          role="group"
          aria-label="Quiz questions"
          className={isLesson ? 'flex items-center gap-2' : 'flex flex-wrap items-center gap-x-2'}
        >
          {quizQuestions.map((q, idx) => {
            const g = extractSurfaceGrading(surfaceById.get(q.surfaceId));
            const isCurrent = idx === safeIndex;
            const canJump = Boolean(g) || idx === safeIndex || idx === firstUnansweredIndex;
            const statusText = g ? (g.isCorrect ? 'Correct' : 'Incorrect') : 'Unanswered';
            const barClass = g?.isCorrect
              ? isCurrent
                ? 'bg-ok ring-2 ring-accent ring-offset-1 ring-offset-canvas'
                : 'bg-ok/80 group-hover:bg-ok'
              : g
                ? isCurrent
                  ? 'bg-bad ring-2 ring-accent ring-offset-1 ring-offset-canvas'
                  : 'bg-bad/80 group-hover:bg-bad'
                : isCurrent
                  ? 'bg-accent'
                  : canJump
                    ? 'bg-line-strong group-hover:bg-ink-muted'
                    : 'bg-line opacity-60';
            const ProgressIcon = g?.isCorrect ? Check : g ? X : isCurrent ? CircleDot : Circle;
            const segmentColor = g?.isCorrect ? 'text-ok' : g ? 'text-bad' : isCurrent ? 'text-accent' : 'text-ink-faint';
            return (
              <button
                key={q.assetId}
                type="button"
                disabled={busy || !canJump}
                aria-current={isCurrent ? 'step' : undefined}
                aria-label={`Question ${idx + 1} of ${quizQuestions.length}: ${statusText}${isCurrent ? ' (current)' : ''}`}
                data-testid={`quiz-dot-${idx}`}
                onClick={() => onSelectQuestion(idx)}
                className={isLesson
                  ? `flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-sm disabled:cursor-default sm:pointer-fine:min-h-10 ${segmentColor}`
                  : `group flex min-h-11 min-w-11 flex-1 items-center gap-1.5 rounded-sm disabled:cursor-default sm:pointer-fine:min-h-10 sm:pointer-fine:min-w-10 ${!canJump ? 'opacity-65' : ''}`}
              >
                <span className="sr-only">{statusText}</span>
                {isLesson ? (
                  <>
                    <ProgressIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    <span aria-hidden="true" className={`flex-1 border-t-current ${isCurrent ? 'border-t-2' : 'border-t'}`} />
                  </>
                ) : (
                  <>
                    <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center">
                      {g?.isCorrect ? (
                        <Check className="h-3.5 w-3.5 text-ok" />
                      ) : g ? (
                        <X className="h-3.5 w-3.5 text-bad" />
                      ) : (
                        <span
                          className={`h-1.5 w-1.5 rounded-full transition-colors ${
                            isCurrent
                              ? 'bg-accent'
                              : canJump
                                ? 'bg-line-strong group-hover:bg-ink-muted'
                                : 'bg-line'
                          }`}
                        />
                      )}
                    </span>
                    <span className={`block h-1.5 w-full rounded-full transition-colors ${barClass}`} />
                  </>
                )}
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
          key={`${currentSurface.surfaceId}:${retakeEpoch}:${extractSurfaceOptionSignature(currentSurface)}`}
          data-testid={`quiz-surface-${currentSurface.surfaceId}`}
          data-surface-id={currentSurface.surfaceId}
          className="min-w-0"
        >
          {renderConflictBanner(currentSurface.surfaceId)}
          <WidgetCallbacksContext.Provider value={quizCallbacks}>
            <DynamicA2uiSurface
              surface={currentSurface}
              hideHeader
              simulateRenderError={Boolean(faultedSurfaceIds[currentSurface.surfaceId])}
              onContinueInChat={onContinueInChat}
            />
          </WidgetCallbacksContext.Provider>
        </div>
      ) : (
        <div className="panel p-5 text-ui text-ink-muted">
          <p>Opening question…</p>
        </div>
      )}

      {missedStepCallout && (
        <div
          data-testid="quiz-missed-step-callout"
          className={isLesson
            ? 'flex flex-wrap items-start justify-between gap-x-4 gap-y-0 border-s-2 border-warn ps-4 text-ui'
            : 'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line border-l-2 border-l-warn bg-surface px-4 py-3 text-ui'}
        >
          <p className="min-w-0 text-pretty wrap-anywhere text-ink-muted">
            {!isLesson && <RotateCcw aria-hidden="true" className="me-2 inline size-4 text-warn" />}
            {missedStepCallout.prompt}
          </p>
          {missedStepCallout.action}
        </div>
      )}
    </section>
  );
}

const UNCOVERED_STEP_LINK_CLASS =
  'min-h-11 min-w-11 text-accent underline underline-offset-4 hover:text-accent-hover cursor-pointer disabled:cursor-default disabled:opacity-60 sm:pointer-fine:min-h-0 sm:pointer-fine:min-w-0';

export interface LessonQuizStepCoverage {
  coveredSteps: number[];
  uncoveredSteps: number[];
}

export function computeLessonQuizStepCoverage(
  totalBeats: number,
  quizQuestions: ReadonlyArray<Pick<LessonQuizQuestionMetaDTO, 'coversBeatIndex'>>
): LessonQuizStepCoverage {
  const safeTotal = Math.max(0, Math.floor(totalBeats));
  const coveredSet = new Set<number>();
  for (const q of quizQuestions) {
    const stepNum = q.coversBeatIndex + 1;
    if (Number.isInteger(stepNum) && stepNum >= 1 && (safeTotal === 0 || stepNum <= safeTotal)) {
      coveredSet.add(stepNum);
    }
  }
  const coveredSteps = [...coveredSet].sort((a, b) => a - b);
  const uncoveredSteps: number[] = [];
  for (let stepNum = 1; stepNum <= safeTotal; stepNum += 1) {
    if (!coveredSet.has(stepNum)) {
      uncoveredSteps.push(stepNum);
    }
  }
  return { coveredSteps, uncoveredSteps };
}

function renderUncoveredStepsSentence(params: {
  uncoveredSteps: readonly number[];
  tail: 'in it.' | 'in the quiz.';
  busy: boolean;
  onGoToStep: (beatIndex: number) => void;
}): ReactNode {
  const { uncoveredSteps, tail, busy, onGoToStep } = params;
  if (uncoveredSteps.length === 0) return null;
  if (uncoveredSteps.length === 1) {
    const stepNum = uncoveredSteps[0];
    return (
      <>
        <button
          type="button"
          disabled={busy}
          onClick={() => onGoToStep(stepNum - 1)}
          data-testid={`end-uncovered-step-link-${stepNum}`}
          className={UNCOVERED_STEP_LINK_CLASS}
        >
          Step {stepNum}
        </button>
        {` wasn't ${tail}`}
      </>
    );
  }
  return (
    <>
      {'Steps '}
      {uncoveredSteps.map((stepNum, idx) => (
        <Fragment key={stepNum}>
          {idx > 0 ? (idx === uncoveredSteps.length - 1 ? ' and ' : ', ') : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => onGoToStep(stepNum - 1)}
            data-testid={`end-uncovered-step-link-${stepNum}`}
            className={UNCOVERED_STEP_LINK_CLASS}
          >
            {stepNum}
          </button>
        </Fragment>
      ))}
      {` weren't ${tail}`}
    </>
  );
}

export interface LessonEndScreenProps {
  mode?: 'lesson' | 'recall';
  courseHref?: string;
  recallMetaByQuestionIndex?: ReadonlyMap<number, RecallQuestionMetaDTO>;
  quizQuestions: LessonQuizQuestionMetaDTO[];
  surfaces: PersistedSurfaceDTO[];
  totalBeats?: number;
  nextStep: LessonNextStepDTO | null;
  busy: boolean;
  isGuest?: boolean;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onGoToStep: (beatIndex: number) => void;
  onRetakeQuiz: () => void;
}

export function LessonEndScreen({
  mode = 'lesson',
  courseHref,
  recallMetaByQuestionIndex,
  quizQuestions,
  surfaces,
  totalBeats,
  nextStep,
  busy,
  isGuest = false,
  headingRef,
  onGoToStep,
  onRetakeQuiz,
}: LessonEndScreenProps) {
  const isLesson = mode === 'lesson';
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
  const missedCount = Math.max(0, totalQuestions - correctCount);

  const effectiveNextStep: LessonNextStepDTO = nextStep ?? {
    kind: 'course_home',
    href: courseHref ?? '/course',
    label: 'Back to course',
    title: 'Course',
  };

  const primaryLabel = isGuest
    ? 'Create a free account'
    : effectiveNextStep.kind === 'next_lesson'
      ? 'Next lesson'
      : effectiveNextStep.kind === 'topic_test'
        ? 'Take the topic test'
        : effectiveNextStep.label || 'Back to course';

  const guestNoteText =
    effectiveNextStep.kind === 'topic_test'
      ? 'Save your progress and take the topic test.'
      : effectiveNextStep.kind === 'course_home'
        ? 'Save your progress and continue the course.'
        : 'Save your progress and continue to the next lesson.';

  const nextStepBesideText =
    !isGuest &&
    (effectiveNextStep.kind === 'next_lesson' || effectiveNextStep.kind === 'topic_test') &&
    effectiveNextStep.title
      ? effectiveNextStep.title
      : null;

  const scorePct = totalQuestions > 0 ? (correctCount / totalQuestions) * 100 : 100;
  const scoreRailClass = getScoreRailClass(scorePct);
  const scoreTextClass = getScoreTextClass(scorePct);
  const scoreTagClass = getScoreTagClass(scorePct);
  const ScoreIcon = scorePct >= 80 ? CheckCircle2 : scorePct >= 65 ? RotateCcw : AlertCircle;

  const effectiveTotalBeats =
    typeof totalBeats === 'number' && totalBeats > 0
      ? totalBeats
      : quizQuestions.reduce((max, q) => Math.max(max, q.coversBeatIndex + 1), 0);
  const { coveredSteps, uncoveredSteps } = computeLessonQuizStepCoverage(
    effectiveTotalBeats,
    quizQuestions
  );

  const isPerfectScore = totalQuestions > 0 && correctCount === totalQuestions;
  const scoreSummaryNode: ReactNode =
    mode === 'recall' ? (
      missedCount === 0
        ? 'Nice work.'
        : missedCount === 1
          ? 'The one you missed comes back tomorrow.'
          : `The ${missedCount} you missed come back tomorrow.`
    ) : isPerfectScore ? (
      <>
        {coveredSteps.length > 0
          ? `Nice work. The quiz covered ${formatStepNumbersList(coveredSteps)}.`
          : 'Nice work.'}
        {uncoveredSteps.length > 0 ? (
          <>
            {' '}
            {renderUncoveredStepsSentence({
              uncoveredSteps,
              tail: 'in it.',
              busy,
              onGoToStep,
            })}
          </>
        ) : null}
      </>
    ) : totalQuestions === 0 ? (
      'This lesson is complete.'
    ) : correctCount > 0 ? (
      'This lesson is complete. Jump back to any step below if you want another look.'
    ) : (
      'This lesson is complete. Revisit any step below whenever you want another pass.'
    );

  return (
    <section
      aria-label={mode === 'recall' ? 'Done for today' : 'Lesson complete'}
      data-testid="lesson-end-screen"
      className={`flex min-w-0 flex-col ${isLesson ? 'lesson-end-reading lesson-quiz-prose gap-4' : 'gap-6'}`}
    >
      <div className={isLesson ? 'space-y-3' : 'space-y-4'}>
        <div
          className={isLesson
            ? 'space-y-1.5'
            : `space-y-2 rounded-xl border border-line border-l-2 ${scoreRailClass} bg-surface px-5 py-4`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`inline-flex items-center gap-1.5 text-note font-semibold ${scoreTextClass}`}>
              {!isLesson && <ScoreIcon aria-hidden="true" className="h-4 w-4 shrink-0" />}
              <span>{mode === 'recall' ? 'Done for today' : 'Lesson complete'}</span>
            </p>
            {totalQuestions > 0 && (
              <span className={isLesson ? 'text-note font-semibold text-ink-muted tabular-nums' : `${scoreTagClass} font-semibold tabular-nums`}>
                {Math.round(scorePct)}%
              </span>
            )}
          </div>
          <h2
            ref={headingRef}
            tabIndex={-1}
            data-testid="lesson-quiz-score"
            className="font-display text-display text-balance text-ink tabular-nums focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            You got {correctCount} out of {totalQuestions}
          </h2>
          <p className="max-w-[60ch] text-body text-pretty text-ink-muted">{scoreSummaryNode}</p>
        </div>

        <div data-testid="lesson-end-actions" className="flex flex-col gap-3 pt-1">
          {mode === 'recall' ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
              <Link
                href={courseHref ?? effectiveNextStep.href}
                data-testid="lesson-end-next-cta"
                className="btn-primary btn-lg max-w-full gap-2 text-center wrap-anywhere"
              >
                <span>Back to course</span>
                <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
              </Link>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
                {isGuest ? (
                  <>
                    <Link
                      href={signUpHref(effectiveNextStep.href)}
                      data-testid="lesson-end-next-cta"
                      className="btn-primary btn-lg max-w-full gap-2 text-center wrap-anywhere"
                    >
                      <span>{primaryLabel}</span>
                      <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
                    </Link>
                    <p
                      data-testid="lesson-end-guest-note"
                      className="min-w-0 max-w-[44ch] text-ui text-ink-muted"
                    >
                      {guestNoteText}
                    </p>
                  </>
                ) : (
                  <>
                    <Link
                      href={effectiveNextStep.href}
                      data-testid="lesson-end-next-cta"
                      className="btn-primary btn-lg max-w-full gap-2 text-center wrap-anywhere"
                    >
                      <span>{primaryLabel}</span>
                      <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
                    </Link>
                    {nextStepBesideText && (
                      <p
                        data-testid="lesson-end-next-title"
                        className="min-w-0 text-ui font-medium text-ink-muted"
                      >
                        {nextStepBesideText}
                      </p>
                    )}
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                {isGuest && (
                  <Link
                    href={signInHref(effectiveNextStep.href)}
                    data-testid="lesson-end-signin-link"
                    className="btn-quiet"
                  >
                    Sign in
                  </Link>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={onRetakeQuiz}
                  data-testid="lesson-quiz-retake-button"
                  className="btn-quiet gap-1.5"
                >
                  <RotateCcw aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span>Take the quiz again</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {reviewItems.length > 0 && (
        <div>
          <ul
            data-testid="lesson-end-quiz-review"
            className="divide-y divide-line border-y border-line"
          >
            {reviewItems.map(({ meta, prompt, grading }) => {
              const isCorrect = Boolean(grading?.isCorrect);
              const recallMeta =
                mode === 'recall'
                  ? recallMetaByQuestionIndex?.get(meta.questionIndex)
                  : undefined;
              return (
                <li
                  key={meta.assetId}
                  data-testid={`end-quiz-item-${meta.questionIndex}`}
                  className="flex flex-col gap-2 py-4"
                >
                  <div className="flex items-start gap-3">
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center ${
                        isLesson ? '' : 'rounded-full border border-line bg-raised'
                      } ${isCorrect ? 'text-ok' : 'text-bad'}`}
                    >
                      {isCorrect ? <Check className="size-3.5" /> : <X className="size-3.5" />}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="text-ui font-medium text-pretty wrap-anywhere text-ink">
                        <span className="mr-2 text-note text-ink-faint tabular-nums">
                          Q{meta.questionIndex + 1}
                        </span>
                        <InlineText text={prompt || `Question ${meta.questionIndex + 1}`} />
                      </p>
                      <p className={`text-note font-medium ${isCorrect ? 'text-ok' : 'text-bad'}`}>
                        {isCorrect ? 'Correct' : 'Missed'}
                      </p>
                      {!isCorrect && grading?.rationale && (
                        <p className="text-note text-pretty wrap-anywhere text-ink-muted">
                          <InlineText text={grading.rationale} />
                        </p>
                      )}
                      {!isCorrect &&
                        (mode === 'recall' ? (
                          recallMeta?.stepHref ? (
                            <div className="pt-1">
                              <Link
                                href={recallMeta.stepHref}
                                data-testid={`end-missed-step-link-${meta.questionIndex}`}
                                className={MISSED_STEP_ACTION_LINK_CLASS}
                              >
                                Open the step
                              </Link>
                            </div>
                          ) : null
                        ) : (
                          <div className="pt-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => onGoToStep(meta.coversBeatIndex)}
                              data-testid={`end-missed-step-link-${meta.questionIndex}`}
                              className={MISSED_STEP_ACTION_LINK_CLASS}
                            >
                              <span className="min-w-0 wrap-anywhere">
                                Review Step {meta.coversBeatIndex + 1}:{' '}
                                <InlineText text={meta.coversStepTitle} />
                              </span>
                            </button>
                          </div>
                        ))}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {mode !== 'recall' && !isPerfectScore && uncoveredSteps.length > 0 && (
            <p
              data-testid="lesson-end-uncovered-steps"
              className="mt-3 text-note text-ink-muted"
            >
              {renderUncoveredStepsSentence({
                uncoveredSteps,
                tail: 'in the quiz.',
                busy,
                onGoToStep,
              })}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
