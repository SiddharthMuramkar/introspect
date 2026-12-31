'use client';

import { useCallback, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import { normalizeRecallExamId } from '@/lib/recall/links';
import { createDoubleClickGuard } from '@/lib/ui/double-click-guard';

export interface UseCourseHomePostActionOptions {
  endpoint: string;
  body?: Record<string, unknown>;
  defaultError: string;
  networkError?: string;
  onSuccess?: () => void;
}

export interface CourseHomePostActionState {
  isPending: boolean;
  error: string | null;
  clearError: () => void;
  execute: () => Promise<boolean>;
}

/**
 * Shared POST + double-click guard + transition-tracked `router.refresh()` hook
 * used by Course Home secondary action controls (Skip today / Stop this round).
 * Always resets local in-flight state in `finally` while keeping `isPending` true
 * through the refresh transition so a transient refresh failure never bricks the control.
 */
export function useCourseHomePostAction({
  endpoint,
  body: requestPayload,
  defaultError,
  networkError,
  onSuccess,
}: UseCourseHomePostActionOptions): CourseHomePostActionState {
  const router = useRouter();
  const inFlightRef = useRef(false);
  const clickGuardRef = useRef(createDoubleClickGuard());
  const [busy, setBusy] = useState(false);
  const [isRefreshing, startRefreshTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const serializedPayload =
    requestPayload !== undefined ? JSON.stringify(requestPayload) : undefined;

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const execute = useCallback(async (): Promise<boolean> => {
    if (busy || isRefreshing || inFlightRef.current || clickGuardRef.current.isGuarded()) {
      return false;
    }

    inFlightRef.current = true;
    clickGuardRef.current.arm();
    setBusy(true);
    setError(null);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        ...(serializedPayload !== undefined
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: serializedPayload,
            }
          : {}),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: unknown;
        message?: unknown;
      } | null;

      if (!res.ok || !body?.ok) {
        setError(extractClientErrorMessage(body, defaultError, res.status));
        return false;
      }

      onSuccess?.();
      startRefreshTransition(() => {
        router.refresh();
      });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : (networkError ?? defaultError));
      return false;
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [busy, defaultError, endpoint, isRefreshing, networkError, onSuccess, router, serializedPayload]);

  return {
    isPending: busy || isRefreshing,
    error,
    clearError,
    execute,
  };
}

export interface CourseHomeSkipRecallControlProps {
  examId?: string;
}

export function CourseHomeSkipRecallControl({
  examId,
}: CourseHomeSkipRecallControlProps = {}) {
  const resolvedExam = normalizeRecallExamId(examId);
  const { isPending, error, execute } = useCourseHomePostAction({
    endpoint: '/api/recall/skip',
    body: { exam: resolvedExam },
    defaultError: 'Could not skip today',
    networkError: 'Unable to skip today',
  });

  return (
    <>
      <button
        type="button"
        disabled={isPending}
        aria-busy={isPending}
        onClick={() => void execute()}
        data-testid="course-skip-recall-today"
        className="btn-quiet min-h-11 sm:min-h-10"
      >
        {isPending ? 'Skipping…' : 'Skip today'}
      </button>
      {error && (
        <p role="alert" className="basis-full text-note text-bad">
          {error}
        </p>
      )}
    </>
  );
}
