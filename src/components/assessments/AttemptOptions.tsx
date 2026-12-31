'use client';

import { useId, useState, type KeyboardEvent, type RefObject } from 'react';
import { Ellipsis } from 'lucide-react';
import styles from './assessment-runner.module.css';

interface AttemptOptionsProps {
  triggerRef: RefObject<HTMLButtonElement | null>;
  menuRef: RefObject<HTMLDivElement | null>;
  ended: boolean;
  reviewLoading: boolean;
  onReview: () => void;
  onAbandon: () => void;
}

function getMenuItems(menu: HTMLDivElement) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
}

function focusMenuItem(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = getMenuItems(event.currentTarget);
  if (!items.length) return;
  event.preventDefault();

  const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
  let index = 0;
  if (event.key === 'ArrowDown') index = (activeIndex + 1) % items.length;
  if (event.key === 'ArrowUp') index = activeIndex > 0 ? activeIndex - 1 : items.length - 1;
  if (event.key === 'End') index = items.length - 1;
  items[index]?.focus();
}

export function AttemptOptions({
  triggerRef,
  menuRef,
  ended,
  reviewLoading,
  onReview,
  onAbandon,
}: AttemptOptionsProps) {
  const menuId = useId();
  const [open, setOpen] = useState(false);

  return (
    <div
      onBlur={(event) => {
        // Some browsers report no relatedTarget during a pointer click on a menu item.
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
          menuRef.current?.hidePopover();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        popoverTarget={menuId}
        aria-label="Attempt options"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        data-testid="runner-menu-trigger"
        className="inline-grid min-h-11 min-w-11 place-items-center rounded-lg text-ink-muted transition-colors hover:bg-raised-hover hover:text-ink active:bg-raised-pressed sm:pointer-fine:min-h-10 sm:pointer-fine:min-w-10"
      >
        <Ellipsis aria-hidden="true" className="size-5" />
      </button>
      <div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label="Attempt options"
        popover="auto"
        onToggle={(event) => {
          const opened = event.newState === 'open';
          setOpen(opened);
          if (opened) getMenuItems(event.currentTarget)[0]?.focus({ preventScroll: true });
        }}
        onKeyDown={focusMenuItem}
        className={`lesson-menu ${styles.options}`}
      >
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          disabled={ended || reviewLoading}
          data-testid="menu-review-submit"
          onClick={() => {
            menuRef.current?.hidePopover();
            onReview();
          }}
          className="lesson-menu-item disabled:opacity-50"
        >
          Review before submitting
        </button>
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          disabled={ended}
          data-testid="runner-abandon-trigger"
          onClick={() => {
            menuRef.current?.hidePopover();
            onAbandon();
          }}
          className="lesson-menu-item text-bad disabled:opacity-50"
        >
          Abandon attempt
        </button>
      </div>
    </div>
  );
}
