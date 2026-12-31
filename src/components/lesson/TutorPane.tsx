'use client';

import type React from 'react';
import { useEffect, type ReactNode } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import type { CitationRecord } from '@/lib/contracts';
import { CitationText, type CitationTextProps } from './CitationText';

export type TutorPhase =
  | 'step'
  | 'quiz'
  | 'lesson_complete'
  | 'recall_active'
  | 'recall_complete';

export interface TutorPhaseCopy {
  subtitle: string;
  inputLabel: string;
  placeholder: string;
}

export function getTutorPhaseCopy(
  phase: TutorPhase,
  options?: { assessmentLocked?: boolean }
): TutorPhaseCopy {
  const locked = Boolean(options?.assessmentLocked);

  switch (phase) {
    case 'step':
      return {
        subtitle: locked ? 'Paused during active test' : 'Grounded in this step',
        inputLabel: 'Ask about this step',
        placeholder: locked
          ? 'Tutor paused until your active test ends'
          : 'Ask about this step',
      };
    case 'quiz':
      return {
        subtitle: locked
          ? 'Paused during active test'
          : 'Hints without giving away the answer',
        inputLabel: 'Ask for a hint on this question',
        placeholder: locked
          ? 'Tutor paused until your active test ends'
          : 'Ask for a hint on this question',
      };
    case 'lesson_complete':
      return {
        subtitle: locked ? 'Paused during active test' : 'Review what you covered',
        inputLabel: 'Ask anything about this lesson',
        placeholder: locked
          ? 'Tutor paused until your active test ends'
          : 'Ask anything about this lesson',
      };
    case 'recall_active':
      return {
        subtitle: locked
          ? 'Paused during active test'
          : 'Hints without giving away the answer',
        inputLabel: 'Ask about this question',
        placeholder: locked
          ? 'Tutor paused until your active test ends'
          : 'Ask about this question',
      };
    case 'recall_complete':
      return {
        subtitle: locked ? 'Paused during active test' : 'Review today\u2019s questions',
        inputLabel: 'Ask about today\u2019s questions',
        placeholder: locked
          ? 'Tutor paused until your active test ends'
          : 'Ask about today\u2019s questions',
      };
  }
}

export const TUTOR_FOOTER_CLASS =
  'shrink-0 space-y-1 border-t border-line bg-surface-pane px-4 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))] lg:space-y-1.5 lg:pt-1.5 lg:pb-[max(0.625rem,env(safe-area-inset-bottom,0px))]';

export interface TutorPaneHeaderProps {
  subtitle: string;
  showCloseButton?: boolean;
  onClose?: () => void;
  paused?: boolean;
  guestRemainingText?: string | null;
  fewLeftText?: string | null;
}

export function TutorPaneHeader({
  subtitle,
  showCloseButton = false,
  onClose,
  paused = false,
  guestRemainingText = null,
  fewLeftText = null,
}: TutorPaneHeaderProps) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface-pane px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <h2 className="text-body leading-snug font-semibold text-ink">Tutor</h2>
          {paused && (
            <span
              data-testid="tutor-paused-badge"
              className="text-note font-medium text-warn"
            >
              Paused
            </span>
          )}
          {guestRemainingText && (
            <span
              data-testid="guest-tutor-remaining"
              className="text-note text-ink-muted tabular-nums"
            >
              {guestRemainingText}
            </span>
          )}
          {!guestRemainingText && fewLeftText && (
            <span
              data-testid="tutor-messages-left"
              className="text-note text-ink-muted tabular-nums"
            >
              {fewLeftText}
            </span>
          )}
        </div>
        <p
          data-testid="tutor-header-subtitle"
          className="mt-0.5 truncate text-note leading-snug text-ink-muted"
        >
          {subtitle}
        </p>
      </div>
      {showCloseButton && onClose && (
        <button
          type="button"
          onClick={onClose}
          data-testid="tutor-sheet-close"
          className="btn-quiet min-h-11 min-w-11 shrink-0 justify-center rounded-lg px-2.5 transition-colors hover:bg-raised-hover hover:no-underline"
        >
          Close
        </button>
      )}
    </div>
  );
}

export type TutorMessageBubbleProps =
  | {
      role: 'user';
      text: string;
    }
  | {
      role: 'assistant';
      text: string;
      citations: CitationRecord[];
      onOpenCitation: CitationTextProps['onOpenCitation'];
      messageKind?: 'opener' | 'reply';
      streaming?: boolean;
      footer?: ReactNode;
    };

export function TutorMessageBubble(props: TutorMessageBubbleProps) {
  if (props.role === 'user') {
    return (
      <div
        data-testid="message-user"
        data-message-kind="user"
        className="flex justify-end"
      >
        <span className="sr-only">You said</span>
        <p className="max-w-[85%] rounded-2xl rounded-br-md bg-selection px-3.5 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
          {props.text}
        </p>
      </div>
    );
  }

  if (props.streaming) {
    return (
      <div
        data-testid="message-assistant-streaming"
        className="flex min-w-0 flex-col gap-1"
      >
        <span className="sr-only">Tutor said</span>
        <CitationText
          text={props.text}
          citations={props.citations}
          onOpenCitation={props.onOpenCitation}
          compact
        />
        {props.footer}
      </div>
    );
  }

  const kind = props.messageKind ?? 'reply';
  return (
    <div
      data-testid="message-assistant"
      data-message-kind={kind}
      className={kind === 'opener' && !props.footer ? 'min-w-0' : 'flex min-w-0 flex-col gap-1'}
    >
      <span className="sr-only">Tutor said</span>
      <CitationText
        text={props.text}
        citations={props.citations}
        onOpenCitation={props.onOpenCitation}
        compact
      />
      {props.footer}
    </div>
  );
}

export interface TutorComposerProps {
  id: string;
  composerRef?: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (nextValue: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  busy: boolean;
  canSend: boolean;
  label: string;
  placeholder: string;
}

export function TutorComposer({
  id,
  composerRef,
  value,
  onChange,
  onSubmit,
  onStop,
  busy,
  canSend,
  label,
  placeholder,
}: TutorComposerProps) {
  // Progressive enhancement fallback for browsers without CSS `field-sizing: content`.
  useEffect(() => {
    const el = composerRef?.current;
    if (!el) return;
    if (
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('field-sizing', 'content')
    ) {
      el.style.height = '';
      return;
    }
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
    }
  }, [composerRef, value]);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="flex items-end gap-2 rounded-2xl border border-line bg-surface p-1.5 pl-3.5 transition-colors focus-within:border-accent has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-accent forced-colors:has-[textarea:focus-visible]:outline-[Highlight]">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <textarea
          ref={composerRef}
          id={id}
          rows={1}
          enterKeyHint="send"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              onSubmit();
            }
          }}
          placeholder={placeholder}
          className="max-h-32 min-h-11 w-full min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-2 text-body leading-normal text-ink outline-none placeholder:text-ink-faint [field-sizing:content] lg:min-h-10 lg:text-ui"
        />
        {busy ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop"
            title="Stop"
            data-testid="tutor-stop-button"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line-strong bg-raised text-ink transition-colors hover:bg-raised-hover active:bg-raised-pressed lg:size-10"
          >
            <Square aria-hidden="true" className="size-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!canSend}
            aria-label="Send"
            title="Send"
            data-testid="tutor-send-button"
            className={`inline-flex size-11 shrink-0 items-center justify-center rounded-full transition-colors lg:size-10 ${
              canSend
                ? 'bg-accent-fill text-accent-ink hover:bg-accent-fill-hover active:bg-accent-fill-pressed'
                : 'cursor-not-allowed bg-raised text-ink-faint'
            }`}
          >
            <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2.25} />
          </button>
        )}
      </div>
    </form>
  );
}
