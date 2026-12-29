'use client';

import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { InlineText } from '@/components/a2ui/widgets/shared';
import type { LessonViewMode, TeachingBeatDTO } from '@/lib/contracts';

export interface LessonStepMenuProps {
  beats: TeachingBeatDTO[];
  totalBeats: number;
  currentBeatIndex: number;
  lessonView: LessonViewMode;
  disabled: boolean;
  onSelectStep: (beatIndex: number) => void;
  /** Whether the lesson has a quiz entry to display in the menu. */
  hasQuiz?: boolean;
  /** Disables navigating to the quiz row (e.g., while an assessment lock is active). */
  quizDisabled?: boolean;
  /** Optional handler invoked when selecting the Quiz entry from the menu. */
  onSelectQuiz?: () => void;
  /** Optional extra classes for the outer menu wrapper (e.g. header alignment). */
  className?: string;
  /** Optional initial open state (defaults to false; useful for SSR/unit testing). */
  initialOpen?: boolean;
}

export interface StepMenuDismissListenerOptions {
  doc: Pick<Document, 'addEventListener' | 'removeEventListener'>;
  isInsideContainer: (target: EventTarget | null) => boolean;
  onDismiss: () => void;
  focusTrigger: () => void;
}

interface FloatingPanelPosition {
  top?: number;
  bottom?: number;
  right: number;
  maxHeight: number;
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

export function attachStepMenuDismissListeners({
  doc,
  isInsideContainer,
  onDismiss,
  focusTrigger,
}: StepMenuDismissListenerOptions): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onDismiss();
      focusTrigger();
    }
  };

  const onOutsidePointer = (event: Event) => {
    if (!isInsideContainer(event.target)) {
      onDismiss();
    }
  };

  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('pointerdown', onOutsidePointer);
  doc.addEventListener('mousedown', onOutsidePointer);

  return () => {
    doc.removeEventListener('keydown', onKeyDown);
    doc.removeEventListener('pointerdown', onOutsidePointer);
    doc.removeEventListener('mousedown', onOutsidePointer);
  };
}

export function LessonStepMenu({
  beats,
  totalBeats,
  currentBeatIndex,
  lessonView,
  disabled,
  onSelectStep,
  hasQuiz,
  quizDisabled = false,
  onSelectQuiz,
  className,
  initialOpen = false,
}: LessonStepMenuProps) {
  const [open, setOpen] = useState(initialOpen && !disabled);
  const [floatingPos, setFloatingPos] = useState<FloatingPanelPosition | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (disabled) {
      setOpen(false);
    }
  }, [disabled]);

  const isOpen = open && !disabled;

  const updateFloatingPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    if (rect.bottom < 0 || rect.top > viewportHeight) {
      setOpen(false);
      return;
    }
    const gap = 6;
    const edgePad = 12;
    const right = Math.max(edgePad, Math.min(viewportWidth - edgePad, viewportWidth - rect.right));
    const spaceBelow = viewportHeight - rect.bottom - gap - edgePad;
    const spaceAbove = rect.top - gap - edgePad;
    if (spaceBelow >= 180 || spaceBelow >= spaceAbove) {
      setFloatingPos({
        top: Math.max(edgePad, rect.bottom + gap),
        right,
        maxHeight: Math.max(140, Math.min(384, spaceBelow)),
      });
    } else {
      setFloatingPos({
        bottom: Math.max(edgePad, viewportHeight - rect.top + gap),
        right,
        maxHeight: Math.max(140, Math.min(384, spaceAbove)),
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) {
      setFloatingPos(null);
      return;
    }
    updateFloatingPosition();
    const onViewportChange = () => updateFloatingPosition();
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [isOpen, updateFloatingPosition]);

  useEffect(() => {
    if (!isOpen) return;
    return attachStepMenuDismissListeners({
      doc: document,
      isInsideContainer: (target) =>
        Boolean(
          typeof Node !== 'undefined' &&
            target instanceof Node &&
            (containerRef.current?.contains(target) || panelRef.current?.contains(target))
        ),
      onDismiss: () => setOpen(false),
      focusTrigger: () => {
        triggerRef.current?.focus();
      },
    });
  }, [isOpen]);

  const buttonLabel = formatStepMenuLabel(lessonView, currentBeatIndex, totalBeats);
  const showQuizItem = Boolean(hasQuiz) || lessonView === 'quiz' || lessonView === 'complete';
  const isQuizCurrent = lessonView === 'quiz';
  const isQuizComplete = lessonView === 'complete';
  const canNavigateQuiz = Boolean(onSelectQuiz) && !disabled && !quizDisabled;

  const menuNav = isOpen ? (
    <nav
      ref={panelRef}
      id={panelId}
      aria-label="Lesson steps"
      data-testid="step-menu-list"
      style={
        floatingPos
          ? {
              top: floatingPos.top,
              bottom: floatingPos.bottom,
              right: floatingPos.right,
              maxHeight: floatingPos.maxHeight,
            }
          : undefined
      }
      className={
        floatingPos
          ? 'fixed z-50 w-[min(20rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl border border-line-strong bg-raised p-1.5 shadow-lg'
          : 'absolute right-0 top-full z-40 mt-1.5 max-h-[min(24rem,65vh)] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl border border-line-strong bg-raised p-1.5 shadow-lg'
      }
    >
      <ol className="space-y-0.5">
        {Array.from({ length: Math.max(0, totalBeats) }, (_, idx) => {
          const beat = beats[idx];
          const isCurrent = lessonView === 'step' && idx === currentBeatIndex;
          const stepTitle = beat?.learner?.title || beat?.title || `Step ${idx + 1}`;
          return (
            <li key={beat?.beatId ?? idx}>
              <button
                type="button"
                disabled={disabled}
                data-testid={`step-menu-item-${idx}`}
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() => {
                  setOpen(false);
                  onSelectStep(idx);
                }}
                className={`flex min-h-11 w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-ui leading-snug transition-colors disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-10 ${
                  isCurrent
                    ? 'border-line-strong bg-surface font-medium text-ink'
                    : 'border-transparent text-ink-muted hover:border-line hover:bg-surface hover:text-ink'
                }`}
              >
                <span className="shrink-0 pt-0.5 text-note font-medium text-ink-faint tabular-nums">
                  {idx + 1}.
                </span>
                <span className="min-w-0 flex-1 break-words">
                  <InlineText text={stepTitle} />
                </span>
                {isCurrent && (
                  <span className="inline-flex shrink-0 items-center gap-1 pt-0.5 text-note font-medium text-ink-muted">
                    <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />
                    <span>Current</span>
                  </span>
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
                setOpen(false);
                if (!isQuizCurrent && canNavigateQuiz) {
                  onSelectQuiz?.();
                }
              }}
              className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-ui leading-snug transition-colors disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-10 ${
                isQuizCurrent
                  ? 'border-line-strong bg-surface font-medium text-ink'
                  : 'border-transparent text-ink-muted hover:border-line hover:bg-surface hover:text-ink'
              }`}
            >
              <span className="min-w-0 flex-1 break-words">Quiz</span>
              {isQuizCurrent ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-note font-medium text-ink-muted">
                  <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />
                  <span>Current</span>
                </span>
              ) : isQuizComplete ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-note font-medium text-ok">
                  <Check aria-hidden="true" className="size-4 shrink-0 text-ok" />
                  <span>Complete</span>
                </span>
              ) : null}
            </button>
          </li>
        )}
      </ol>
    </nav>
  ) : null;

  return (
    <div
      ref={containerRef}
      className={className ? `relative shrink-0 ${className}` : 'relative shrink-0'}
      onBlur={(event) => {
        const related = event.relatedTarget;
        if (
          isOpen &&
          typeof Node !== 'undefined' &&
          related instanceof Node &&
          !containerRef.current?.contains(related) &&
          !panelRef.current?.contains(related) &&
          // Pressing something the browser can't focus (any button in Safari, the menu's
          // scrollbar) moves focus to the focusable <main> around us. Closing then would
          // remove the item before its click fires.
          !related.contains(containerRef.current)
        ) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid="step-indicator"
        disabled={disabled}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        aria-label={`${buttonLabel}, choose a step`}
        onClick={() => {
          if (!disabled) {
            setOpen((prev) => !prev);
          }
        }}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 py-2 text-note font-medium whitespace-nowrap text-ink-muted tabular-nums transition-colors hover:border-ink-muted hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-8 sm:px-2.5 sm:py-1"
      >
        <span>{buttonLabel}</span>
        <ChevronDown
          aria-hidden="true"
          className={`size-3.5 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {menuNav &&
        (floatingPos && typeof document !== 'undefined'
          ? createPortal(menuNav, document.body)
          : menuNav)}
    </div>
  );
}
