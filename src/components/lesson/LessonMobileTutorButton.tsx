import type { Ref } from 'react';

export function LessonMobileTutorButton({
  buttonRef,
  onOpen,
  fullWidth = false,
  paused = false,
  replying = false,
  unreadCount = 0,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  onOpen: () => void;
  fullWidth?: boolean;
  paused?: boolean;
  replying?: boolean;
  unreadCount?: number;
}) {
  const label = paused
    ? 'Ask the Tutor (paused)'
    : replying
      ? 'Ask the Tutor (replying)'
      : unreadCount > 0
        ? `Ask the Tutor (${unreadCount} new ${unreadCount === 1 ? 'message' : 'messages'})`
        : undefined;

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onOpen}
      aria-label={label}
      data-testid="open-tutor-sheet-button"
      className={`lesson-mobile-tutor-button btn-secondary gap-1.5 lg:hidden ${fullWidth ? 'min-h-11 w-full' : ''}`}
    >
      <span>Ask the Tutor</span>
      {paused ? (
        <span data-testid="tutor-mobile-status-badge" className="text-note font-medium text-warn">
          · Paused
        </span>
      ) : replying ? (
        <span
          aria-hidden="true"
          data-testid="tutor-mobile-status-badge"
          className="inline-block h-2 w-2 shrink-0 rounded-full bg-accent"
        />
      ) : unreadCount > 0 ? (
        <span
          aria-hidden="true"
          data-testid="tutor-mobile-unread-badge"
          className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-accent px-1.5 text-note font-semibold text-canvas tabular-nums"
        >
          {unreadCount > 9 ? '9+' : unreadCount}
        </span>
      ) : null}
    </button>
  );
}
