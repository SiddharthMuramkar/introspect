'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { InlineText } from '@/components/a2ui/widgets/shared';
import type { LessonViewMode, TeachingBeatDTO } from '@/lib/contracts';

export interface LessonStepMenuProps {
  beats: TeachingBeatDTO[];
  totalBeats: number;
  currentBeatIndex: number;
  completedBeats?: readonly number[];
  lessonView: LessonViewMode;
  disabled: boolean;
  onSelectStep: (beatIndex: number) => void;
  hasQuiz?: boolean;
  quizDisabled?: boolean;
  onSelectQuiz?: () => void;
  className?: string;
}

export function formatStepMenuLabel(
  lessonView: LessonViewMode,
  currentBeatIndex: number,
  totalBeats: number
): string {
  if (lessonView === 'quiz') return 'Quiz';
  if (lessonView === 'complete') return 'Complete';
  return `Step ${currentBeatIndex + 1} of ${totalBeats}`;
}

function positionWithoutAnchors(panel: HTMLElement, trigger: HTMLButtonElement) {
  const rect = trigger.getBoundingClientRect();
  const viewport = document.documentElement;
  const rootFontSize = Number.parseFloat(getComputedStyle(viewport).fontSize);
  const gap = 0.375 * rootFontSize;
  const edge = 0.75 * rootFontSize;
  const width = Math.min(20 * rootFontSize, viewport.clientWidth - edge * 2);
  const left = Math.max(edge, Math.min(rect.right - width, viewport.clientWidth - width - edge));
  const spaceBelow = viewport.clientHeight - rect.bottom - gap - edge;
  const spaceAbove = rect.top - gap - edge;
  const opensAbove = spaceBelow < 24 * rootFontSize && spaceAbove > spaceBelow;

  panel.style.setProperty('--step-menu-top', opensAbove ? 'auto' : `${rect.bottom + gap}px`);
  panel.style.setProperty('--step-menu-bottom', opensAbove ? `${viewport.clientHeight - rect.top + gap}px` : 'auto');
  panel.style.setProperty('--step-menu-left', `${left}px`);
  panel.style.setProperty('--step-menu-space', `${Math.max(0, opensAbove ? spaceAbove : spaceBelow)}px`);
}

export function LessonStepMenu({
  beats,
  totalBeats,
  currentBeatIndex,
  completedBeats,
  lessonView,
  disabled,
  onSelectStep,
  hasQuiz,
  quizDisabled = false,
  onSelectQuiz,
  className,
}: LessonStepMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!panel || !trigger) return;
    const supportsAnchors = CSS.supports('position-area: block-end');

    const updatePosition = () => {
      const rect = trigger.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= document.documentElement.clientHeight) {
        panel.hidePopover();
      } else {
        positionWithoutAnchors(panel, trigger);
      }
    };

    const beforeToggle = (event: ToggleEvent) => {
      if (!supportsAnchors && event.newState === 'open') positionWithoutAnchors(panel, trigger);
    };

    const stopTracking = () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };

    const onToggle = (event: ToggleEvent) => {
      const isOpen = event.newState === 'open';
      setOpen(isOpen);
      if (isOpen) {
        if (!supportsAnchors) {
          window.addEventListener('resize', updatePosition);
          window.addEventListener('scroll', updatePosition, { capture: true, passive: true });
        }
        return;
      }
      stopTracking();
      // A click on reading text can leave focus on the document or the workspace landmark.
      if (document.activeElement === document.body || document.activeElement === panel.closest('main')) {
        trigger.focus({ preventScroll: true });
      }
    };

    panel.addEventListener('beforetoggle', beforeToggle);
    panel.addEventListener('toggle', onToggle);
    return () => {
      panel.removeEventListener('beforetoggle', beforeToggle);
      panel.removeEventListener('toggle', onToggle);
      stopTracking();
    };
  }, []);

  useEffect(() => {
    if (disabled) panelRef.current?.hidePopover?.();
  }, [disabled]);

  const buttonLabel = formatStepMenuLabel(lessonView, currentBeatIndex, totalBeats);
  const completedSet = new Set(completedBeats ?? []);
  const showQuizItem = Boolean(hasQuiz) || lessonView === 'quiz' || lessonView === 'complete';
  const isQuizCurrent = lessonView === 'quiz';
  const isQuizComplete = lessonView === 'complete';
  const canNavigateQuiz = Boolean(onSelectQuiz) && !disabled && !quizDisabled;

  return (
    <div
      className={className}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (
          open &&
          relatedTarget instanceof Node &&
          !currentTarget.contains(relatedTarget) &&
          !relatedTarget.contains(currentTarget)
        ) {
          panelRef.current?.hidePopover?.();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid="step-indicator"
        disabled={disabled}
        popoverTarget={panelId}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${buttonLabel}, choose a step`}
        className="lesson-step-trigger inline-flex min-h-11 min-w-11 max-w-full items-center justify-end gap-1.5 rounded-md py-1.5 pl-2 pr-1 text-right text-note font-semibold text-ink-muted tabular-nums transition-colors hover:bg-surface hover:text-ink disabled:cursor-not-allowed sm:pointer-fine:min-h-10"
      >
        <span className="min-w-0 wrap-anywhere">{buttonLabel}</span>
        <ChevronDown aria-hidden="true" className={`size-3.5 shrink-0 ${open ? 'rotate-180' : ''}`} />
      </button>

      <nav
        ref={panelRef}
        id={panelId}
        popover="auto"
        aria-label="Lesson steps"
        data-testid="step-menu-list"
        className="lesson-menu lesson-step-picker"
      >
        <ol>
          {Array.from({ length: Math.max(0, totalBeats) }, (_, idx) => {
            const beat = beats[idx];
            const isCurrent = lessonView === 'step' && idx === currentBeatIndex;
            const isCompleted = completedSet.has(idx);
            const stepTitle = beat?.learner?.title || beat?.title || `Step ${idx + 1}`;
            return (
              <li key={beat?.beatId ?? idx}>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid={`step-menu-item-${idx}`}
                  aria-current={isCurrent ? 'step' : undefined}
                  onClick={() => {
                    panelRef.current?.hidePopover?.();
                    onSelectStep(idx);
                  }}
                  className="lesson-menu-item lesson-step-picker-row"
                >
                  <span className="shrink-0 text-note text-ink-faint tabular-nums">{idx + 1}.</span>
                  <span className="min-w-0 flex-1 wrap-anywhere"><InlineText text={stepTitle} /></span>
                  {(isCurrent || isCompleted) && (
                    <StepStatus current={isCurrent} completed={isCompleted} />
                  )}
                </button>
              </li>
            );
          })}
          {showQuizItem && (
            <li className="mt-1 border-t border-line pt-1">
              <button
                type="button"
                disabled={!isQuizCurrent && !canNavigateQuiz}
                data-testid="step-menu-quiz"
                aria-current={isQuizCurrent ? 'step' : undefined}
                onClick={() => {
                  panelRef.current?.hidePopover?.();
                  if (!isQuizCurrent) onSelectQuiz?.();
                }}
                className="lesson-menu-item lesson-step-picker-row"
              >
                <span className="min-w-0 flex-1 wrap-anywhere">Quiz</span>
                {(isQuizCurrent || isQuizComplete) && (
                  <StepStatus current={isQuizCurrent} completed={isQuizComplete} showCompleteLabel />
                )}
              </button>
            </li>
          )}
        </ol>
      </nav>
    </div>
  );
}

function StepStatus({
  current,
  completed,
  showCompleteLabel = false,
}: {
  current: boolean;
  completed: boolean;
  showCompleteLabel?: boolean;
}) {
  if (current) {
    return (
      <span className="inline-flex items-center gap-1.5 text-note font-medium text-accent">
        {completed ? (
          <Check aria-hidden="true" className="size-4 shrink-0 text-ok" />
        ) : (
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent" />
        )}
        <span>Current</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-note font-medium text-ok">
      <Check aria-hidden="true" className="size-4 shrink-0" />
      <span className={showCompleteLabel ? undefined : 'sr-only'}>Complete</span>
    </span>
  );
}
