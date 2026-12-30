'use client';

import { useId, useLayoutEffect, useRef, type RefObject } from 'react';

interface AttemptAbandonDialogProps {
  open: boolean;
  busy: boolean;
  ended?: boolean;
  error: string | null;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onConfirm: () => void;
  kind: 'topic-test' | 'mock-exam';
}

export function AttemptAbandonDialog({
  open,
  busy,
  ended,
  error,
  triggerRef,
  onClose,
  onConfirm,
  kind,
}: AttemptAbandonDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const keepWorkingRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const isMock = kind === 'mock-exam';

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open === open) return;
    if (open) {
      // The browser restores focus to the element that was focused before showModal().
      triggerRef.current?.focus({ preventScroll: true });
      keepWorkingRef.current?.setAttribute('autofocus', '');
      dialog.showModal();
    } else {
      dialog.close();
    }
  }, [open, triggerRef]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      closedby={busy ? 'none' : 'closerequest'}
      data-testid={isMock ? 'runner-abandon-dialog' : 'abandon-confirm-dialog'}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      className="glass-chrome m-auto w-[calc(100%-2rem)] max-w-md rounded-xl p-6"
    >
      <h2 id={titleId} className="text-body font-medium text-ink">
        {isMock ? 'Abandon this mock exam?' : 'Abandon this topic test?'}
      </h2>
      <p id={descriptionId} className="mt-2 text-ui text-ink-muted">
        {isMock
          ? 'Abandoning ends this attempt immediately and unlocks the Tutor. No answers, explanations, mock exam scores, history, or review suggestions will be saved.'
          : 'Abandoning ends this attempt now and unlocks the Tutor across all tabs. No answers, explanations, history, or progress will be saved.'}
      </p>
      {error && open && (
        <p role="alert" className="mt-3 text-note text-bad">
          {error}
        </p>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          disabled={busy || ended}
          data-testid={isMock ? 'runner-abandon-confirm' : 'abandon-confirm'}
          onClick={onConfirm}
          className="btn-secondary max-w-full whitespace-normal text-bad"
        >
          {busy ? 'Abandoning…' : 'Confirm abandon attempt'}
        </button>
        <button
          ref={keepWorkingRef}
          type="button"
          disabled={busy}
          data-testid={isMock ? 'runner-abandon-cancel' : 'abandon-cancel'}
          onClick={() => dialogRef.current?.close()}
          className="btn-secondary max-w-full whitespace-normal"
        >
          Keep working
        </button>
      </div>
    </dialog>
  );
}
