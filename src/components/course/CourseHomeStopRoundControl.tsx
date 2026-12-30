'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useCourseHomePostAction } from '@/components/course/CourseHomeSkipRecallControl';

export interface CourseHomeStopRoundControlProps {
  roundId: string;
}

export function CourseHomeStopRoundControl({
  roundId,
}: CourseHomeStopRoundControlProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);
  const stoppedRef = useRef(false);

  const handleSuccess = useCallback(() => {
    stoppedRef.current = true;
    setConfirmOpen(false);
  }, []);

  const { isPending, error, clearError, execute } = useCourseHomePostAction({
    endpoint: `/api/fix-rounds/${encodeURIComponent(roundId)}/stop`,
    defaultError: 'Could not stop this round',
    networkError: 'Unable to stop this round',
    onSuccess: handleSuccess,
  });

  useEffect(() => {
    if (confirmOpen) {
      wasOpenRef.current = true;
      cancelRef.current?.focus();
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !isPending) {
          e.preventDefault();
          setConfirmOpen(false);
          clearError();
        }
      };
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      if (!stoppedRef.current) {
        triggerRef.current?.focus();
      }
    }
  }, [clearError, confirmOpen, isPending]);

  if (!confirmOpen) {
    return (
      <button
        ref={triggerRef}
        type="button"
        disabled={isPending}
        aria-busy={isPending}
        aria-expanded={false}
        onClick={() => {
          clearError();
          setConfirmOpen(true);
        }}
        data-testid="course-stop-fix-round"
        className="btn-quiet min-h-11 sm:min-h-10"
      >
        {isPending ? 'Stopping…' : 'Stop this round'}
      </button>
    );
  }

  return (
    <div
      role="region"
      aria-label="Confirm stopping this round"
      data-testid="course-stop-fix-round-confirm-panel"
      className="basis-full max-w-md border-l-2 border-warn py-1 pl-3"
    >
      <p className="text-ui text-ink-muted">
        Stopping ends this review round right away. Your lesson progress stays saved.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-note text-bad">
          {error}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          disabled={isPending}
          aria-busy={isPending}
          onClick={() => void execute()}
          data-testid="course-stop-fix-round-confirm"
          className="btn-secondary text-bad"
        >
          {isPending ? 'Stopping…' : 'Stop round'}
        </button>
        <button
          ref={cancelRef}
          type="button"
          disabled={isPending}
          onClick={() => {
            setConfirmOpen(false);
            clearError();
          }}
          data-testid="course-stop-fix-round-cancel"
          className="btn-quiet min-h-11 min-w-11 sm:min-h-10 sm:min-w-10"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
