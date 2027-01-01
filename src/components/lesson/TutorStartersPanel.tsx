'use client';

import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, CornerDownLeft, Layers } from 'lucide-react';
import type { UIMessage } from 'ai';

// Mirrors `STEP_OPENER_MESSAGE_ID_PREFIX` from `@/lib/lesson/step-openers` locally
// so this client component never pulls server-only Postgres/DNS imports into the bundle.
const STEP_OPENER_MESSAGE_ID_PREFIX = 'step_opener_' as const;

function isStepOpenerMessage(msg: UIMessage | null | undefined): boolean {
  return Boolean(
    msg &&
      typeof msg.id === 'string' &&
      msg.id.startsWith(STEP_OPENER_MESSAGE_ID_PREFIX)
  );
}

function messageHasNonEmptyText(msg: UIMessage): boolean {
  if (!Array.isArray(msg.parts)) return false;
  return msg.parts.some(
    (part) =>
      part?.type === 'text' &&
      typeof part.text === 'string' &&
      part.text.trim().length > 0
  );
}

/**
 * Scans the Tutor thread backward from the most recent message to determine
 * whether the learner has already asked a question on the current step.
 *
 * Returns `true` if a non-empty `user` message appears after the latest
 * assistant step opener (or with no preceding opener), and `false` if an
 * assistant step opener is reached first or no non-empty user message exists.
 */
export function hasLearnerAskedOnCurrentStep(
  messages: ReadonlyArray<UIMessage>
): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === 'assistant' && isStepOpenerMessage(msg)) {
      return false;
    }
    if (msg.role === 'user' && messageHasNonEmptyText(msg)) {
      return true;
    }
  }
  return false;
}

export interface TutorStartersPanelProps {
  stepKey: string;
  starters: string[];
  hasAskedOnStep: boolean;
  disabled: boolean;
  showActions?: boolean;
  showAnotherWayDisabled: boolean;
  composerRef?: React.RefObject<HTMLTextAreaElement | null>;
  onSelectStarter: (prompt: string) => void;
  onShowAnotherWay: () => void;
  initialExpanded?: boolean;
  children?: (content: TutorStartersContent) => React.ReactNode;
}

export interface TutorStartersContent {
  questions: React.ReactNode;
  actions: React.ReactNode;
}

const STARTER_BUTTON_CLASS =
  'group flex min-h-11 w-full items-center justify-between gap-2.5 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-left text-ui text-ink-body transition-colors hover:bg-raised-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-10';

const TUTOR_ACTION_CLASS = 'btn-quiet min-h-11 gap-1 px-1.5 text-note leading-tight lg:min-h-10';

export function TutorStartersPanel({
  stepKey,
  starters,
  hasAskedOnStep,
  disabled,
  showActions = true,
  showAnotherWayDisabled,
  composerRef,
  onSelectStarter,
  onShowAnotherWay,
  initialExpanded,
  children,
}: TutorStartersPanelProps) {
  const startersRegionId = useId();
  const startersContainerRef = useRef<HTMLDivElement | null>(null);
  const focusWasInStartersRef = useRef(false);
  const starterClickedRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);

  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(
    initialExpanded === true ? true : null
  );
  const [prevStepKey, setPrevStepKey] = useState(stepKey);
  const [prevHasAskedOnStep, setPrevHasAskedOnStep] = useState(hasAskedOnStep);

  let effectiveExpandedOverride = expandedOverride;
  if (prevStepKey !== stepKey) {
    setPrevStepKey(stepKey);
    setPrevHasAskedOnStep(hasAskedOnStep);
    if (effectiveExpandedOverride !== null) {
      setExpandedOverride(null);
      effectiveExpandedOverride = null;
    }
  } else if (!prevHasAskedOnStep && hasAskedOnStep) {
    setPrevHasAskedOnStep(hasAskedOnStep);
    if (effectiveExpandedOverride !== null) {
      setExpandedOverride(null);
      effectiveExpandedOverride = null;
    }
  } else if (prevHasAskedOnStep !== hasAskedOnStep) {
    setPrevHasAskedOnStep(hasAskedOnStep);
  }

  const isFolded = hasAskedOnStep && effectiveExpandedOverride !== true;
  const showStarters = !isFolded && starters.length > 0;
  const showToggleRow = hasAskedOnStep && starters.length > 0;

  const prevIsFoldedRef = useRef(isFolded);

  const focusComposerIfNeeded = useCallback(
    (force = false) => {
      const composer = composerRef?.current;
      if (!composer) return;
      if (typeof document === 'undefined') {
        composer.focus();
        return;
      }
      const active = document.activeElement;
      const inStarters = Boolean(
        active && startersContainerRef.current?.contains(active)
      );
      if (force || !active || active === document.body || inStarters) {
        composer.focus();
      }
    },
    [composerRef]
  );

  useEffect(() => {
    const wasFolded = prevIsFoldedRef.current;
    prevIsFoldedRef.current = isFolded;
    if (!wasFolded && isFolded) {
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      const inStarters = Boolean(
        active && startersContainerRef.current?.contains(active)
      );
      const droppedToBody = !active || active === document.body;
      if (
        inStarters ||
        ((starterClickedRef.current || focusWasInStartersRef.current) && droppedToBody)
      ) {
        composerRef?.current?.focus();
      }
      focusWasInStartersRef.current = false;
      starterClickedRef.current = false;
    }
  }, [isFolded, composerRef]);

  useEffect(() => {
    return () => {
      if (
        rafIdRef.current !== null &&
        typeof window !== 'undefined' &&
        typeof window.cancelAnimationFrame === 'function'
      ) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  const handleStarterClick = useCallback(
    (prompt: string) => {
      starterClickedRef.current = true;
      setExpandedOverride(null);
      onSelectStarter(prompt);
      focusComposerIfNeeded(true);
      if (
        typeof window !== 'undefined' &&
        typeof window.requestAnimationFrame === 'function'
      ) {
        if (rafIdRef.current !== null) {
          window.cancelAnimationFrame(rafIdRef.current);
        }
        rafIdRef.current = window.requestAnimationFrame(() => {
          rafIdRef.current = null;
          focusComposerIfNeeded(false);
          starterClickedRef.current = false;
        });
      }
    },
    [focusComposerIfNeeded, onSelectStarter]
  );

  const handleToggleExpanded = useCallback(() => {
    setExpandedOverride((current) => (hasAskedOnStep && current !== true ? true : null));
  }, [hasAskedOnStep]);

  const questions = starters.length > 0 && (
    <div
      id={startersRegionId}
      hidden={!showStarters}
      className={hasAskedOnStep
        ? 'max-h-[min(12rem,30dvh)] overflow-y-auto overscroll-contain'
        : undefined}
    >
      {showStarters && (
        <>
          <p className="mb-1.5 text-note text-ink-faint">Try asking</p>
          <div
            ref={startersContainerRef}
            role="region"
            aria-label="Suggested questions"
            data-testid="tutor-starters"
            className="flex flex-col gap-1.5"
            onFocus={() => {
              focusWasInStartersRef.current = true;
            }}
            onBlur={(e) => {
              const related = e.relatedTarget as Node | null;
              if (related) {
                if (!e.currentTarget.contains(related)) {
                  focusWasInStartersRef.current = false;
                }
                return;
              }
              queueMicrotask(() => {
                const container = startersContainerRef.current;
                const active =
                  typeof document !== 'undefined' ? document.activeElement : null;
                if (container && (!active || !container.contains(active))) {
                  focusWasInStartersRef.current = false;
                }
              });
            }}
          >
            {starters.map((prompt, idx) => (
              <button
                key={`${stepKey}-${idx}`}
                type="button"
                disabled={disabled}
                onClick={() => handleStarterClick(prompt)}
                data-testid={`tutor-starter-${idx}`}
                className={STARTER_BUTTON_CLASS}
              >
                <span className="min-w-0 flex-1 break-words">{prompt}</span>
                <CornerDownLeft
                  aria-hidden="true"
                  className="size-4 shrink-0 text-ink-faint transition-colors group-hover:text-ink"
                />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );

  const actions = showActions && (
    <div className="flex flex-wrap items-center gap-x-2">
      {showToggleRow && (
        <button
          key="starters-toggle"
          type="button"
          aria-expanded={!isFolded}
          aria-controls={startersRegionId}
          onClick={handleToggleExpanded}
          data-testid="tutor-starters-toggle"
          className={TUTOR_ACTION_CLASS}
        >
          <span>Suggested questions</span>
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 shrink-0 motion-safe:transition-transform ${!isFolded ? 'rotate-180' : ''}`}
          />
        </button>
      )}

      <button
        key="show-another-way"
        type="button"
        disabled={showAnotherWayDisabled}
        onClick={onShowAnotherWay}
        data-testid="show-another-way-button"
        className={TUTOR_ACTION_CLASS}
      >
        <Layers aria-hidden="true" className="size-4 shrink-0 text-ink-muted" />
        <span>Show me another way</span>
      </button>
    </div>
  );

  if (children) return children({ questions, actions });
  return (
    <div>
      {questions}
      {actions}
    </div>
  );
}
