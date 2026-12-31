'use client';

import type { ReactNode, Ref } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, ChevronUp, MessageSquare, RotateCcw } from 'lucide-react';
import { focusElementAfterAction } from '@/lib/a2ui/step-resilience';
import {
  ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS,
  InlineText,
  Sources,
  TutorNote,
  useWidgetCallbacks,
  WidgetError,
} from '../shared';
import type { Lab } from './use-lab';

/** Frame, lines and buttons that every lab form uses. Built from the classes of today's widgets. */

// The forms have different types, and the frame needs none of them.
type AnyLab = Lab<any, any, any>;

/** Strips inline Markdown backticks so screen-reader labels and announcements read naturally. */
export function plainLabText(text: string): string {
  return text.replace(/`/g, '');
}

/**
 * The box around a lab: title outside a Lesson Step, children, error, Tutor's note, sources and the
 * live region. The name of the kind is never shown.
 */
export function LabFrame({
  lab,
  testId,
  panel = false,
  children,
}: {
  lab: AnyLab;
  testId: 'request-lab-widget' | 'what-if-lab-widget';
  /** Wraps the frame in the Quick check `.panel` box, without its header row (#164). */
  panel?: boolean;
  children: ReactNode;
}) {
  const { hideHeader } = useWidgetCallbacks();
  const regionLabel = plainLabText(lab.title).trim();
  return (
    <div
      className={`@container flex min-w-0 flex-col gap-3.5${panel ? ' panel p-4 sm:p-5' : ''}`}
      data-testid={testId}
      data-lab-busy={lab.busy || lab.settling ? 'true' : undefined}
      {...(hideHeader && regionLabel.length > 0
        ? { role: 'region', 'aria-label': regionLabel }
        : {})}
    >
      {!hideHeader && (
        <h3 className="text-lead leading-snug font-medium break-words text-ink">
          <InlineText text={lab.title} />
        </h3>
      )}
      {children}
      {lab.error && (
        <WidgetError signedOut={lab.error.kind === 'signed_out'} testId="lab-error">
          {lab.error.message}
        </WidgetError>
      )}
      <TutorNote state={lab.state} />
      <Sources indices={lab.state?.citations} />
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="lab-announcement"
        className="sr-only"
      >
        {lab.announcement}
      </div>
    </div>
  );
}

/** The goal or task, like the question of a Quick check. `reached` turns it green (#162). */
export function GoalLine({ text, reached = false }: { text: string; reached?: boolean }) {
  return (
    <p
      data-testid="lab-goal"
      data-reached={reached ? 'true' : undefined}
      className={`flex items-start gap-2 text-body leading-snug font-medium break-words ${
        reached ? 'text-ok' : 'text-ink'
      }`}
    >
      {reached && (
        <CheckCircle2
          role="img"
          aria-label="Goal reached:"
          className="mt-0.5 size-5 shrink-0"
        />
      )}
      <span className="min-w-0 flex-1">
        <InlineText text={text} />
      </span>
    </p>
  );
}

/** A plain sentence between the parts, such as the tools of the program. */
export function PlainLine({ text }: { text: string }) {
  return (
    <p className="text-ui break-words text-ink-muted">
      <InlineText text={text} />
    </p>
  );
}

/** The small line below a button or a box. */
export function SmallLine({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p data-testid={testId} className="text-note break-words text-ink-muted tabular-nums">
      {children}
    </p>
  );
}

/** The one main button of a form with "Reset" beside it: "Send to Claude" or "Run". */
export function LabActions({
  lab,
  label,
  busyLabel,
  actionType,
  canAct,
  actionRef,
  resetRef,
  askPrompt,
}: {
  lab: AnyLab;
  label: string;
  busyLabel: string;
  actionType: string;
  canAct: boolean;
  actionRef?: Ref<HTMLButtonElement>;
  resetRef?: Ref<HTMLButtonElement>;
  askPrompt?: string;
}) {
  return (
    <div className="action-row gap-x-4 gap-y-1">
      <button
        ref={actionRef}
        type="button"
        data-testid="lab-act-button"
        className="btn-primary max-w-full"
        disabled={lab.busy || !canAct}
        onClick={(e) => void lab.act({ type: actionType }, e)}
      >
        {lab.busy ? busyLabel : label}
      </button>
      <ResetButton lab={lab} buttonRef={resetRef} />
      {askPrompt && <AskAboutButton lab={lab} prompt={askPrompt} />}
    </div>
  );
}

/** "Reset" works at any time, so a Learner can always start again. */
export function ResetButton({
  lab,
  buttonRef,
}: {
  lab: AnyLab;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="lab-reset-button"
      className="btn-quiet min-h-11 min-w-11 gap-1.5 sm:pointer-fine:min-h-10 sm:pointer-fine:min-w-10"
      disabled={lab.busy}
      onClick={(e) => void lab.reset(e)}
    >
      <RotateCcw aria-hidden="true" className="size-4" />
      Reset
    </button>
  );
}

/** "Next question", as in the quiz (#164). */
export function NextQuestionButton({
  lab,
  canGoOn,
  buttonRef,
}: {
  lab: AnyLab;
  canGoOn: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="lab-next-button"
      className="btn-primary max-w-full gap-1.5"
      disabled={lab.busy || !canGoOn}
      onClick={(e) => void lab.act({ type: 'next' }, e)}
    >
      Next question
      <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
    </button>
  );
}

export const ASK_ABOUT_REPLY = 'Explain this reply from Claude.';
export const ASK_ABOUT_API_ERROR = 'Explain this error from the API.';
export const ASK_ABOUT_RESULT = 'Explain this result.';

/**
 * "Ask about this": sends `prompt` to the Tutor, who reads the lab's state from the server. It waits
 * while the Tutor is writing, and keeps the focus.
 */
export function AskAboutButton({ lab, prompt }: { lab: AnyLab; prompt: string }) {
  const { isTutorStreaming, onAskTutorAboutElement } = useWidgetCallbacks();
  const disabled = isTutorStreaming || !onAskTutorAboutElement;
  return (
    <button
      type="button"
      data-testid="lab-ask-button"
      aria-disabled={disabled || undefined}
      className={`btn-quiet min-h-11 min-w-11 gap-2 text-left sm:pointer-fine:min-h-10 sm:pointer-fine:min-w-10 ${ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS}`}
      onClick={(e) => {
        if (disabled) return;
        onAskTutorAboutElement(prompt, { surfaceId: lab.surfaceId, title: lab.title });
        focusElementAfterAction(e.currentTarget, { fromPointer: e.detail > 0 });
      }}
    >
      <MessageSquare aria-hidden="true" className="size-4 shrink-0" />
      Ask about this
    </button>
  );
}

/** Quiet section header for Inset Grouped lab sections (Facts, Answers, etc.). */
export function LabSectionHeader({
  title,
  hint,
}: {
  title: string;
  hint?: string | null;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <p className="text-note font-medium text-ink-muted">{title}</p>
      {hint && <p className="text-note text-ink-faint">{hint}</p>}
    </div>
  );
}

/** Fixed-width joined ↑ | ↓ segmented chevron pills beside a piece or a part. */
export function MoveButtons({
  name,
  canMoveUp,
  canMoveDown,
  disabled = false,
  onMove,
}: {
  name: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  disabled?: boolean;
  onMove: (by: -1 | 1) => void;
}) {
  const cleanName = plainLabText(name);
  const move = (by: -1 | 1, label: 'Up' | 'Down', enabled: boolean) => {
    const Icon = by === -1 ? ChevronUp : ChevronDown;
    return (
      <button
        type="button"
        data-testid={`lab-move-${label.toLowerCase()}`}
        className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center bg-raised text-ink-body transition-colors hover:bg-raised-hover hover:text-ink active:bg-raised-pressed focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-default disabled:bg-surface-pane disabled:text-ink-faint sm:pointer-fine:h-10 sm:pointer-fine:w-10"
        aria-label={`${label}: ${cleanName}`}
        disabled={disabled || !enabled}
        onClick={() => onMove(by)}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
      </button>
    );
  };
  return (
    <span className="inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-line bg-raised divide-x divide-line forced-colors:border-[ButtonBorder]">
      {move(-1, 'Up', canMoveUp)}
      {move(1, 'Down', canMoveDown)}
    </span>
  );
}
