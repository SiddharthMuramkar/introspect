'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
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
  className,
  initialOpen = false,
}: LessonStepMenuProps) {
  const [open, setOpen] = useState(initialOpen && !disabled);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (disabled) {
      setOpen(false);
    }
  }, [disabled]);

  const isOpen = open && !disabled;

  useEffect(() => {
    if (!isOpen) return;
    return attachStepMenuDismissListeners({
      doc: document,
      isInsideContainer: (target) =>
        Boolean(
          typeof Node !== 'undefined' &&
            target instanceof Node &&
            containerRef.current?.contains(target)
        ),
      onDismiss: () => setOpen(false),
      focusTrigger: () => {
        triggerRef.current?.focus();
      },
    });
  }, [isOpen]);

  const buttonLabel = formatStepMenuLabel(lessonView, currentBeatIndex, totalBeats);

  return (
    <div
      ref={containerRef}
      className={className ? `relative shrink-0 ${className}` : 'relative shrink-0'}
      onBlur={(event) => {
        if (
          isOpen &&
          typeof Node !== 'undefined' &&
          event.relatedTarget instanceof Node &&
          !containerRef.current?.contains(event.relatedTarget) &&
          // Pressing something the browser can't focus (any button in Safari, the menu's
          // scrollbar) moves focus to the focusable <main> around us. Closing then would
          // remove the item before its click fires.
          !event.relatedTarget.contains(containerRef.current)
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
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-2 text-note font-medium whitespace-nowrap text-ink-muted tabular-nums transition-colors hover:border-ink-faint hover:bg-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-8 sm:px-2.5 sm:py-1"
      >
        <span>{buttonLabel}</span>
        <ChevronDown
          aria-hidden="true"
          className={`size-3.5 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && (
        <nav
          id={panelId}
          aria-label="Lesson steps"
          data-testid="step-menu-list"
          className="absolute right-0 top-full z-40 mt-1.5 max-h-[min(24rem,65vh)] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-line bg-raised p-1.5 shadow-lg"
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
                    className={`flex min-h-11 w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-ui leading-snug transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-10 ${
                      isCurrent
                        ? 'border-accent/60 bg-surface font-medium text-ink'
                        : 'border-transparent text-ink-muted hover:border-line hover:bg-surface/70 hover:text-ink'
                    }`}
                  >
                    <span className="shrink-0 pt-0.5 text-note font-medium text-ink-faint tabular-nums">
                      {idx + 1}.
                    </span>
                    <span className="min-w-0 flex-1 break-words">
                      <InlineText text={stepTitle} />
                    </span>
                    {isCurrent && (
                      <span className="inline-flex shrink-0 items-center gap-1 pt-0.5 text-note font-medium text-accent">
                        <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />
                        <span>Current</span>
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      )}
    </div>
  );
}
