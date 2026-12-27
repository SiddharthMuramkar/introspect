'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Ellipsis, Flag } from 'lucide-react';
import {
  clearAttemptLocalState,
  clearAttemptOfflineBuffer,
  consumeAttemptFreshStart,
  getAttemptBufferStorageKey,
  getUnconfirmedOfflineEntries,
  readAttemptLocalState,
  readAttemptOfflineBuffer,
  writeAttemptLocalState,
  writeAttemptOfflineEntry,
  type AttemptOfflineBuffer,
} from '@/lib/assessments/offline-buffer';
import type {
  ActiveAttemptDetailDTO,
  AttemptResponseStateDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import { PlainMarkdown } from './PlainMarkdown';
import {
  clearReviewHashIfDirect,
  hasPushedQuestionEntryBeforeReview,
  hydrateResponsesFromDeviceBuffer,
  isReviewHistoryActive,
  mergeServerItemsIntoResponses,
  mergeStorageBufferIntoResponses,
  pushReviewHistoryEntry,
  reconcileSavedResponse,
  resolveBaseResponseForMutation,
  resolveLastTouchedItemPosition,
  trapDialogTabKey,
  type LocalResponseMap,
} from './runner-sync';

const VERIFY_TIMEOUT_MS = 5_000;

export interface TopicTestRunnerProps {
  initialAttempt: ActiveAttemptDetailDTO;
}

type NavFilter = 'all' | 'unanswered' | 'flagged';
type RunnerMode = 'question' | 'review';

function buildInitialResponses(attempt: ActiveAttemptDetailDTO): LocalResponseMap {
  const map: LocalResponseMap = {};
  for (const item of attempt.items) {
    map[item.itemPosition] = {
      selectedOptionId: item.response.selectedOptionId,
      flagged: item.response.flagged,
      sequenceRev: item.response.sequenceRev,
      updatedAt: item.response.updatedAt,
    };
  }
  return map;
}

/**
 * Plain deterministic single-column Topic Test runner.
 * STRICTLY ZERO A2UI runtime imports and ZERO Course navigation (TopNav).
 */
export function TopicTestRunner({ initialAttempt }: TopicTestRunnerProps) {
  const router = useRouter();
  const { attemptId, learnerId, title, items } = initialAttempt;

  const [responses, setResponses] = useState<LocalResponseMap>(() =>
    buildInitialResponses(initialAttempt)
  );
  const [currentPosition, setCurrentPosition] = useState<number>(() =>
    resolveLastTouchedItemPosition(initialAttempt.items)
  );
  const [navFilter, setNavFilter] = useState<NavFilter>('all');
  const [mode, setMode] = useState<RunnerMode>('question');
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [questionScrollResetKey, setQuestionScrollResetKey] = useState<number>(0);
  const [questionAnnouncement, setQuestionAnnouncement] = useState<string>('');

  const [inFlightCount, setInFlightCount] = useState<number>(0);
  const [unconfirmedPositions, setUnconfirmedPositions] = useState<number[]>([]);
  const [sessionExpired, setSessionExpired] = useState<boolean>(false);
  const [flushBusy, setFlushBusy] = useState<boolean>(false);
  const [flushGuardHighlighted, setFlushGuardHighlighted] = useState<boolean>(false);
  const [submitBusy, setSubmitBusy] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [abandonDialogOpen, setAbandonDialogOpen] = useState<boolean>(false);
  const [abandonBusy, setAbandonBusy] = useState<boolean>(false);
  const [abandonError, setAbandonError] = useState<string | null>(null);

  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const abandonDialogRef = useRef<HTMLDivElement | null>(null);
  const abandonCancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const questionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingQuestionFocusRef = useRef<boolean>(false);
  const responsesRef = useRef<LocalResponseMap>(responses);
  responsesRef.current = responses;
  const currentPositionRef = useRef<number>(currentPosition);
  currentPositionRef.current = currentPosition;
  const modeRef = useRef<RunnerMode>(mode);
  modeRef.current = mode;
  const isVerifyingRef = useRef<boolean>(isVerifying);
  isVerifyingRef.current = isVerifying;
  const isMountedRef = useRef<boolean>(true);
  const redirectedRef = useRef<boolean>(false);
  const isFreshStartRef = useRef<boolean | null>(null);
  const hasLocalPositionRef = useRef<boolean>(false);
  const verifyTokenRef = useRef<number>(0);
  const verifyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const pendingReplaceUrlRef = useRef<string | null>(null);
  const pendingReplaceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearVerifyTimers = useCallback(() => {
    if (verifyTimeoutRef.current !== null) {
      clearTimeout(verifyTimeoutRef.current);
      verifyTimeoutRef.current = null;
    }
    if (verifyAbortRef.current) {
      verifyAbortRef.current.abort();
      verifyAbortRef.current = null;
    }
  }, []);

  const clearPendingReplaceTimer = useCallback(() => {
    if (pendingReplaceTimerRef.current !== null) {
      clearTimeout(pendingReplaceTimerRef.current);
      pendingReplaceTimerRef.current = null;
    }
  }, []);

  const replaceOutOfAttempt = useCallback(
    (targetUrl: string) => {
      if (redirectedRef.current) return;
      redirectedRef.current = true;
      clearVerifyTimers();
      clearAttemptOfflineBuffer(learnerId, attemptId);
      clearAttemptLocalState(learnerId, attemptId);

      if (
        hasPushedQuestionEntryBeforeReview(attemptId) &&
        typeof window !== 'undefined' &&
        typeof window.history?.back === 'function'
      ) {
        pendingReplaceUrlRef.current = targetUrl;
        clearPendingReplaceTimer();
        pendingReplaceTimerRef.current = setTimeout(() => {
          pendingReplaceTimerRef.current = null;
          if (pendingReplaceUrlRef.current) {
            const url = pendingReplaceUrlRef.current;
            pendingReplaceUrlRef.current = null;
            router.replace(url);
          }
        }, 150);
        window.history.back();
        return;
      }

      router.replace(targetUrl);
    },
    [attemptId, clearPendingReplaceTimer, clearVerifyTimers, learnerId, router]
  );

  const navigateToResults = useCallback(
    (resultsUrl?: string) => {
      replaceOutOfAttempt(resultsUrl || `/attempts/${encodeURIComponent(attemptId)}/results`);
    },
    [attemptId, replaceOutOfAttempt]
  );

  const syncAttemptWithServer = useCallback(
    async (options?: { blocking?: boolean }) => {
      const blocking = Boolean(options?.blocking);
      if (!isMountedRef.current || redirectedRef.current) return;

      let token = verifyTokenRef.current;
      let signal: AbortSignal | undefined;

      if (blocking) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          clearVerifyTimers();
          setIsVerifying(false);
          return;
        }
        clearVerifyTimers();
        token = verifyTokenRef.current + 1;
        verifyTokenRef.current = token;
        const controller = new AbortController();
        verifyAbortRef.current = controller;
        signal = controller.signal;
        setIsVerifying(true);
        verifyTimeoutRef.current = setTimeout(() => {
          verifyTimeoutRef.current = null;
          if (verifyAbortRef.current === controller) {
            verifyAbortRef.current = null;
          }
          controller.abort();
          if (isMountedRef.current && verifyTokenRef.current === token && !redirectedRef.current) {
            setIsVerifying(false);
          }
        }, VERIFY_TIMEOUT_MS);
      }

      const unlockIfCurrent = () => {
        if (!blocking) return;
        if (verifyTimeoutRef.current !== null && verifyTokenRef.current === token) {
          clearTimeout(verifyTimeoutRef.current);
          verifyTimeoutRef.current = null;
        }
        if (isMountedRef.current && verifyTokenRef.current === token && !redirectedRef.current) {
          setIsVerifying(false);
        }
      };

      try {
        const res = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        if (!isMountedRef.current || signal?.aborted || redirectedRef.current) return;

        if (res.status === 401) {
          setSessionExpired(true);
          unlockIfCurrent();
          return;
        }
        if (!res.ok) {
          unlockIfCurrent();
          return;
        }

        setSessionExpired(false);
        const fresh = (await res.json()) as ActiveAttemptDetailDTO;
        if (!isMountedRef.current || signal?.aborted || redirectedRef.current) return;

        if (fresh.status === 'submitted' || fresh.status === 'expired') {
          navigateToResults(fresh.resultsUrl);
          return;
        }

        if (fresh.status === 'abandoned') {
          replaceOutOfAttempt(fresh.returnUrl || initialAttempt.returnUrl || '/course');
          return;
        }

        const merged = mergeServerItemsIntoResponses(
          responsesRef.current,
          fresh.items,
          learnerId,
          attemptId
        );
        if (merged.changed) {
          responsesRef.current = merged.next;
          setResponses(merged.next);
        }
        if (merged.confirmedPositions.length > 0) {
          const confirmedSet = new Set(merged.confirmedPositions);
          setUnconfirmedPositions((prev) => prev.filter((pos) => !confirmedSet.has(pos)));
        }

        if (!hasLocalPositionRef.current) {
          const serverPos = resolveLastTouchedItemPosition(fresh.items);
          setCurrentPosition(serverPos);
          currentPositionRef.current = serverPos;
        }

        unlockIfCurrent();
      } catch {
        // Transient offline/network error or 5s timeout: keep working against local state
        unlockIfCurrent();
      }
    },
    [
      attemptId,
      clearVerifyTimers,
      initialAttempt.returnUrl,
      learnerId,
      navigateToResults,
      replaceOutOfAttempt,
    ]
  );

  const persistSingleResponse = useCallback(
    async (
      itemPosition: number,
      payload: { selectedOptionId: string | null; flagged: boolean; sequenceRev: number }
    ): Promise<boolean> => {
      setInFlightCount((c) => c + 1);
      try {
        const res = await fetch(
          `/api/attempts/${encodeURIComponent(attemptId)}/responses/${itemPosition}`,
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }
        );

        if (res.status === 401) {
          setSessionExpired(true);
          setUnconfirmedPositions((prev) =>
            prev.includes(itemPosition) ? prev : [...prev, itemPosition].sort((a, b) => a - b)
          );
          return false;
        }

        if (res.status === 409) {
          const errBody = (await res.json().catch(() => null)) as { error?: unknown } | null;
          if (
            errBody?.error === 'attempt_not_in_progress' ||
            errBody?.error === 'attempt_expired'
          ) {
            setUnconfirmedPositions((prev) => prev.filter((pos) => pos !== itemPosition));
            void syncAttemptWithServer();
            return false;
          }
        }

        if (!res.ok) {
          setUnconfirmedPositions((prev) =>
            prev.includes(itemPosition) ? prev : [...prev, itemPosition].sort((a, b) => a - b)
          );
          return false;
        }

        setSessionExpired(false);
        const saved = (await res.json()) as SaveResponseResultDTO;
        const reconciled = reconcileSavedResponse({
          learnerId,
          attemptId,
          itemPosition,
          payloadSequenceRev: payload.sequenceRev,
          saved,
          latestLocal: responsesRef.current[itemPosition],
        });

        if (reconciled.shouldUpdateState) {
          setResponses((prev) => {
            const cur = prev[itemPosition];
            if (cur && cur.sequenceRev > reconciled.nextEntry.sequenceRev) {
              return prev;
            }
            const nextMap = {
              ...prev,
              [itemPosition]: reconciled.nextEntry,
            };
            responsesRef.current = nextMap;
            return nextMap;
          });
        }
        if (reconciled.shouldClearUnconfirmed) {
          setUnconfirmedPositions((prev) => prev.filter((pos) => pos !== itemPosition));
        }

        return true;
      } catch {
        setUnconfirmedPositions((prev) =>
          prev.includes(itemPosition) ? prev : [...prev, itemPosition].sort((a, b) => a - b)
        );
        return false;
      } finally {
        setInFlightCount((c) => Math.max(0, c - 1));
      }
    },
    [attemptId, learnerId, syncAttemptWithServer]
  );

  const flushAllUnconfirmed = useCallback(async (): Promise<boolean> => {
    const pendingEntries = getUnconfirmedOfflineEntries(learnerId, attemptId);
    if (pendingEntries.length === 0) {
      setUnconfirmedPositions([]);
      setFlushGuardHighlighted(false);
      return true;
    }

    setFlushBusy(true);
    setSubmitError(null);
    try {
      let allSucceeded = true;
      for (const entry of pendingEntries) {
        const latest = responsesRef.current[entry.itemPosition];
        const effective =
          latest && latest.sequenceRev >= entry.sequenceRev
            ? {
                selectedOptionId: latest.selectedOptionId,
                flagged: latest.flagged,
                sequenceRev: latest.sequenceRev,
              }
            : {
                selectedOptionId: entry.selectedOptionId,
                flagged: entry.flagged,
                sequenceRev: entry.sequenceRev,
              };

        const ok = await persistSingleResponse(entry.itemPosition, effective);
        if (!ok) {
          allSucceeded = false;
        }
      }
      if (allSucceeded) {
        setFlushGuardHighlighted(false);
      }
      return allSucceeded;
    } finally {
      setFlushBusy(false);
    }
  }, [learnerId, attemptId, persistSingleResponse]);

  // StrictMode-safe mount/unmount lifecycle (runs before hydrate/verify useLayoutEffect)
  useLayoutEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearVerifyTimers();
      clearPendingReplaceTimer();
    };
  }, [clearPendingReplaceTimer, clearVerifyTimers]);

  const hydrateFromDeviceStorage = useCallback(() => {
    const buffer = readAttemptOfflineBuffer(learnerId, attemptId);
    const hydrated = hydrateResponsesFromDeviceBuffer(responsesRef.current, items, buffer);
    if (hydrated.changed) {
      responsesRef.current = hydrated.next;
      setResponses(hydrated.next);
    }
    if (hydrated.unconfirmedPositions.length > 0) {
      setUnconfirmedPositions(hydrated.unconfirmedPositions);
    }
    return hydrated.unconfirmedPositions.length > 0;
  }, [attemptId, items, learnerId]);

  const syncAttemptRef = useRef(syncAttemptWithServer);
  syncAttemptRef.current = syncAttemptWithServer;
  const flushAllUnconfirmedRef = useRef(flushAllUnconfirmed);
  flushAllUnconfirmedRef.current = flushAllUnconfirmed;
  const hydrateFromDeviceStorageRef = useRef(hydrateFromDeviceStorage);
  hydrateFromDeviceStorageRef.current = hydrateFromDeviceStorage;
  const itemsLengthRef = useRef(items.length);
  itemsLengthRef.current = items.length;

  // Synchronously hydrate device answers, saved position/review mode, and enter waiting state
  // before first paint on Back/Forward/Resume/Reload so "0/N answered" never flashes.
  useLayoutEffect(() => {
    if (isFreshStartRef.current === null) {
      isFreshStartRef.current = consumeAttemptFreshStart(attemptId);
    }

    const hasPendingOffline = hydrateFromDeviceStorageRef.current();

    const savedState = readAttemptLocalState(learnerId, attemptId);
    const reviewHashActive = isReviewHistoryActive();
    if (savedState) {
      hasLocalPositionRef.current = true;
      const clampedPos = Math.max(
        0,
        Math.min(Math.max(0, itemsLengthRef.current - 1), savedState.currentPosition)
      );
      setCurrentPosition(clampedPos);
      currentPositionRef.current = clampedPos;
      const restoredMode: RunnerMode = reviewHashActive ? 'review' : 'question';
      setMode(restoredMode);
      modeRef.current = restoredMode;
    } else if (reviewHashActive) {
      setMode('review');
      modeRef.current = 'review';
    }

    if (!isFreshStartRef.current) {
      void syncAttemptRef.current({ blocking: true });
    }

    if (hasPendingOffline && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      void flushAllUnconfirmedRef.current();
    }
  }, [attemptId, learnerId]);

  // Re-verify with blocking lock on bfcache restore (`pageshow` with persisted === true)
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      hydrateFromDeviceStorage();
      void syncAttemptWithServer({ blocking: true });
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [hydrateFromDeviceStorage, syncAttemptWithServer]);

  // Auto-flush buffered local edits & resync on reconnect; unlock verification immediately if offline
  useEffect(() => {
    const handleOnline = () => {
      if (getUnconfirmedOfflineEntries(learnerId, attemptId).length > 0) {
        void flushAllUnconfirmed();
      }
      void syncAttemptWithServer({ blocking: false });
    };
    const handleOffline = () => {
      if (isVerifyingRef.current) {
        clearVerifyTimers();
        setIsVerifying(false);
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [learnerId, attemptId, clearVerifyTimers, flushAllUnconfirmed, syncAttemptWithServer]);

  // Sync attempt state & responses on focus and visibilitychange without disabling options
  useEffect(() => {
    const onFocus = () => {
      void syncAttemptWithServer({ blocking: false });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncAttemptWithServer({ blocking: false });
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [syncAttemptWithServer]);

  // Sync Review screen Back/Forward and handle history replace on submit/abandon
  useEffect(() => {
    const onPopState = () => {
      if (pendingReplaceUrlRef.current) {
        const targetUrl = pendingReplaceUrlRef.current;
        pendingReplaceUrlRef.current = null;
        clearPendingReplaceTimer();
        // Defer one macrotask so Next.js finishes committing its own popstate traverse before replace
        pendingReplaceTimerRef.current = setTimeout(() => {
          pendingReplaceTimerRef.current = null;
          router.replace(targetUrl);
        }, 0);
        return;
      }
      const nextMode: RunnerMode = isReviewHistoryActive() ? 'review' : 'question';
      setMode(nextMode);
      modeRef.current = nextMode;
      writeAttemptLocalState(learnerId, attemptId, {
        currentPosition: currentPositionRef.current,
        mode: nextMode,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [attemptId, clearPendingReplaceTimer, learnerId, router]);

  // Adopt cross-tab updates immediately via localStorage storage events
  useEffect(() => {
    const storageKey = getAttemptBufferStorageKey(learnerId, attemptId);
    const onStorage = (e: StorageEvent) => {
      if (e.key !== storageKey || !e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        const merged = mergeStorageBufferIntoResponses(
          responsesRef.current,
          parsed as AttemptOfflineBuffer
        );
        if (merged.changed) {
          responsesRef.current = merged.next;
          setResponses(merged.next);
        }
        if (merged.confirmedPositions.length > 0) {
          const confirmedSet = new Set(merged.confirmedPositions);
          setUnconfirmedPositions((prev) => prev.filter((pos) => !confirmedSet.has(pos)));
        }
      } catch {
        // Ignore malformed storage values
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [attemptId, learnerId]);

  // Close overflow popover on Escape or outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [menuOpen]);

  const closeAbandonDialog = useCallback(() => {
    setAbandonDialogOpen(false);
    setAbandonError(null);
    requestAnimationFrame(() => {
      menuTriggerRef.current?.focus();
    });
  }, []);

  // Manage focus, Escape dismissal, and Tab trap inside abandon confirmation modal
  useEffect(() => {
    if (!abandonDialogOpen) return;
    abandonCancelButtonRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!abandonBusy) {
          e.preventDefault();
          closeAbandonDialog();
        }
        return;
      }
      trapDialogTabKey(e, abandonDialogRef.current);
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [abandonBusy, abandonDialogOpen, closeAbandonDialog]);

  const applyLocalResponseMutation = useCallback(
    (
      itemPosition: number,
      mutation:
        | { kind: 'select_option'; optionId: string }
        | { kind: 'toggle_flag' }
    ) => {
      if (isVerifyingRef.current) return;
      const buffered = readAttemptOfflineBuffer(learnerId, attemptId)[String(itemPosition)];
      const base = resolveBaseResponseForMutation(responsesRef.current[itemPosition], buffered);
      const nextSelectedOptionId =
        mutation.kind === 'select_option' ? mutation.optionId : base.selectedOptionId;
      const nextFlagged = mutation.kind === 'toggle_flag' ? !base.flagged : base.flagged;
      const nextRev = base.sequenceRev + 1;
      const nowIso = new Date().toISOString();

      const updated: AttemptResponseStateDTO = {
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: nowIso,
      };

      // Immediately update UI & write learner+attempt-scoped offline local buffer
      setResponses((prev) => ({
        ...prev,
        [itemPosition]: updated,
      }));
      responsesRef.current = {
        ...responsesRef.current,
        [itemPosition]: updated,
      };

      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition,
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: nowIso,
        confirmed: false,
      });

      void persistSingleResponse(itemPosition, {
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: nextRev,
      });
    },
    [learnerId, attemptId, persistSingleResponse]
  );

  const executeServerSubmit = useCallback(async () => {
    if (submitBusy) return;
    setSubmitBusy(true);
    setSubmitError(null);
    let didNavigate = false;
    try {
      const res = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}/submit`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        setSessionExpired(true);
        setSubmitError('Your session expired. Sign in to submit your answers.');
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        resultsUrl?: string;
        error?: unknown;
        message?: unknown;
      } | null;

      if (!res.ok || !body?.ok) {
        setSubmitError(
          extractClientErrorMessage(body, `Submission failed (${res.status})`, res.status)
        );
        return;
      }

      didNavigate = true;
      navigateToResults(body.resultsUrl);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to submit topic test');
    } finally {
      if (!didNavigate) {
        setSubmitBusy(false);
      }
    }
  }, [attemptId, navigateToResults, submitBusy]);

  const handleRequestSubmit = async () => {
    if (submitBusy || flushBusy) return;
    const pending = getUnconfirmedOfflineEntries(learnerId, attemptId);
    if (pending.length > 0 || unconfirmedPositions.length > 0) {
      const flushed = await flushAllUnconfirmed();
      if (!flushed) {
        setFlushGuardHighlighted(true);
        return;
      }
    }
    await executeServerSubmit();
  };

  const handleSubmitServerSavedOnly = async () => {
    if (submitBusy) return;
    await executeServerSubmit();
  };

  const handleConfirmAbandon = async () => {
    if (abandonBusy) return;
    setAbandonBusy(true);
    setAbandonError(null);
    let didNavigate = false;
    try {
      const res = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}/abandon`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        returnUrl?: string;
        error?: unknown;
        message?: unknown;
      } | null;

      if (res.status === 409 && body?.error === 'attempt_already_finalized') {
        setAbandonDialogOpen(false);
        void syncAttemptWithServer();
        return;
      }

      if (!res.ok || !body?.ok) {
        setAbandonError(
          extractClientErrorMessage(body, 'Could not abandon attempt', res.status)
        );
        return;
      }

      didNavigate = true;
      replaceOutOfAttempt(body.returnUrl || initialAttempt.returnUrl || '/course');
    } catch (err) {
      setAbandonError(err instanceof Error ? err.message : 'Unable to abandon attempt');
    } finally {
      if (!didNavigate) {
        setAbandonBusy(false);
      }
    }
  };

  const totalQuestions = items.length;

  const openReviewScreen = useCallback(() => {
    if (modeRef.current === 'review') return;
    setMode('review');
    modeRef.current = 'review';
    hasLocalPositionRef.current = true;
    writeAttemptLocalState(learnerId, attemptId, {
      currentPosition: currentPositionRef.current,
      mode: 'review',
    });
    pushReviewHistoryEntry(attemptId);
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [attemptId, learnerId]);

  const closeReviewToQuestion = useCallback(
    (targetPos?: number) => {
      const nextPos =
        typeof targetPos === 'number'
          ? Math.max(0, Math.min(Math.max(0, totalQuestions - 1), targetPos))
          : currentPositionRef.current;
      hasLocalPositionRef.current = true;
      setCurrentPosition(nextPos);
      currentPositionRef.current = nextPos;
      writeAttemptLocalState(learnerId, attemptId, {
        currentPosition: nextPos,
        mode: 'question',
      });

      if (
        hasPushedQuestionEntryBeforeReview(attemptId) &&
        typeof window !== 'undefined' &&
        typeof window.history?.back === 'function'
      ) {
        window.history.back();
        return;
      }

      clearReviewHashIfDirect(attemptId);
      setMode('question');
      modeRef.current = 'question';
    },
    [attemptId, learnerId, totalQuestions]
  );

  const jumpToQuestion = useCallback(
    (nextPos: number) => {
      const clamped = Math.max(0, Math.min(Math.max(0, totalQuestions - 1), nextPos));
      const targetItem = items[clamped];
      const questionNum = (targetItem?.itemPosition ?? clamped) + 1;
      pendingQuestionFocusRef.current = true;
      hasLocalPositionRef.current = true;
      setCurrentPosition(clamped);
      currentPositionRef.current = clamped;
      setQuestionAnnouncement(`Question ${questionNum} of ${totalQuestions}`);
      setQuestionScrollResetKey((k) => k + 1);
      if (modeRef.current === 'review') {
        closeReviewToQuestion(clamped);
      } else {
        setMode('question');
        modeRef.current = 'question';
        writeAttemptLocalState(learnerId, attemptId, {
          currentPosition: clamped,
          mode: 'question',
        });
      }
    },
    [attemptId, closeReviewToQuestion, items, learnerId, totalQuestions]
  );

  // On question navigation, scroll back to top and move keyboard focus to the question heading
  useEffect(() => {
    if (mode !== 'question' || !pendingQuestionFocusRef.current) return;
    pendingQuestionFocusRef.current = false;
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    if (typeof questionHeadingRef.current?.focus === 'function') {
      questionHeadingRef.current.focus({ preventScroll: true });
    }
  }, [currentPosition, mode, questionScrollResetKey]);
  const answeredCount = useMemo(
    () => items.filter((item) => Boolean(responses[item.itemPosition]?.selectedOptionId)).length,
    [items, responses]
  );
  const unansweredCount = totalQuestions - answeredCount;
  const flaggedCount = useMemo(
    () => items.filter((item) => Boolean(responses[item.itemPosition]?.flagged)).length,
    [items, responses]
  );

  const filteredItems = useMemo(() => {
    if (navFilter === 'unanswered') {
      return items.filter((item) => !responses[item.itemPosition]?.selectedOptionId);
    }
    if (navFilter === 'flagged') {
      return items.filter((item) => Boolean(responses[item.itemPosition]?.flagged));
    }
    return items;
  }, [items, navFilter, responses]);

  const currentItem = items[currentPosition] ?? items[0];
  const currentResponse = responses[currentItem?.itemPosition ?? 0] ?? {
    selectedOptionId: null,
    flagged: false,
    sequenceRev: 0,
    updatedAt: null,
  };

  const hasUnconfirmedLocal = unconfirmedPositions.length > 0;
  const saveStatusState: 'saving' | 'local_pending' | 'saved' =
    inFlightCount > 0 || flushBusy
      ? 'saving'
      : hasUnconfirmedLocal
        ? 'local_pending'
        : 'saved';

  const submitButtonLabel =
    unansweredCount > 0
      ? `Submit with ${unansweredCount} unanswered`
      : 'Submit topic test';
  const isNextDisabled = currentPosition >= totalQuestions - 1;

  const signInHref = `/sign-in?returnTo=${encodeURIComponent(`/attempts/${attemptId}`)}`;

  return (
    <div
      data-testid="topic-test-runner"
      className="min-h-dvh bg-canvas text-ink"
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="question-nav-announcement"
        className="sr-only"
      >
        {questionAnnouncement}
      </div>
      <div inert={abandonDialogOpen} aria-hidden={abandonDialogOpen || undefined}>
        {/* Distraction-free Runner Bar — strictly NO TopNav or Course links */}
        <header className="sticky top-0 z-30 min-h-14 border-b border-line bg-canvas py-1.5">
          <div className="mx-auto flex min-h-11 w-full max-w-3xl items-center justify-between gap-3 px-5 sm:px-8">
            <div className="min-w-0">
              <p className="truncate text-ui font-medium text-ink">{title}</p>
              <p className="truncate text-note text-ink-faint">No time limit · Without the Tutor</p>
            </div>

            <div className="flex shrink-0 items-center gap-3">
              {saveStatusState === 'local_pending' ? (
                <button
                  type="button"
                  onClick={() => void flushAllUnconfirmed()}
                  data-testid="save-status"
                  className="inline-flex min-h-11 items-center text-note text-warn underline underline-offset-4 sm:min-h-0"
                >
                  {sessionExpired ? 'Sign in required' : 'Saved locally — retry'}
                </button>
              ) : (
                <span
                  role="status"
                  aria-live="polite"
                  data-testid="save-status"
                  className={`text-note ${
                    saveStatusState === 'saving' ? 'text-ink-muted' : 'text-ok'
                  }`}
                >
                  {saveStatusState === 'saving' ? 'Saving…' : 'Saved'}
                </span>
              )}

              <div
                ref={menuContainerRef}
                className="relative"
                onBlur={(e) => {
                  if (
                    menuOpen &&
                    e.relatedTarget instanceof Node &&
                    !menuContainerRef.current?.contains(e.relatedTarget)
                  ) {
                    setMenuOpen(false);
                  }
                }}
              >
                <button
                  ref={menuTriggerRef}
                  type="button"
                  aria-label="Attempt options"
                  aria-expanded={menuOpen}
                  data-testid="runner-menu-trigger"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="grid size-11 place-items-center rounded-full text-ink-muted hover:bg-raised hover:text-ink"
                >
                  <Ellipsis aria-hidden="true" className="size-5" />
                </button>

                {menuOpen && (
                  <div className="absolute right-0 mt-1.5 w-56 rounded-xl border border-line bg-surface p-1.5 text-ui text-ink">
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        openReviewScreen();
                      }}
                      className="lesson-menu-item"
                    >
                      Review before submitting
                    </button>
                    <button
                      type="button"
                      data-testid="runner-abandon-trigger"
                      onClick={() => {
                        setMenuOpen(false);
                        setAbandonDialogOpen(true);
                      }}
                      className="lesson-menu-item text-bad"
                    >
                      Abandon attempt
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        {sessionExpired && (
          <div
            role="alert"
            data-testid="session-expired-banner"
            className="border-b border-warn bg-raised px-5 py-3 text-ui text-ink"
          >
            <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3">
              <p className="text-warn">
                Your session expired. Your answers are saved in this browser.
              </p>
              <Link href={signInHref} className="btn-quiet text-accent">
                Sign in to save your answers
              </Link>
            </div>
          </div>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-3xl px-5 py-6 sm:px-8 sm:py-10 focus:outline-none"
        >
          {/* Active Question View — Question 1 starts above the fold on mobile, navigator below */}
          {mode === 'question' && currentItem && (
            <>
              <section
                aria-labelledby="question-heading"
                data-testid="active-question-panel"
                className="panel p-5 sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h1
                    ref={questionHeadingRef}
                    id="question-heading"
                    tabIndex={-1}
                    data-testid="question-counter"
                    className="font-display text-title sm:text-display text-ink tabular-nums focus:outline-none"
                  >
                    Question {currentItem.itemPosition + 1} of {totalQuestions}
                  </h1>

                  <button
                    type="button"
                    disabled={isVerifying}
                    aria-pressed={currentResponse.flagged}
                    data-testid="flag-toggle-button"
                    onClick={() =>
                      applyLocalResponseMutation(currentItem.itemPosition, { kind: 'toggle_flag' })
                    }
                    className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 py-1.5 text-ui font-medium transition-colors disabled:opacity-50 ${
                      currentResponse.flagged
                        ? 'border-warn/60 bg-warn/10 text-warn'
                        : 'border-line text-ink-muted hover:border-ink-faint hover:text-ink'
                    }`}
                  >
                    <Flag aria-hidden="true" className="size-4" />
                    <span>{currentResponse.flagged ? 'Flagged' : 'Flag for review'}</span>
                  </button>
                </div>

                <div
                  data-testid="question-stem"
                  className="mt-5 text-body text-ink"
                >
                  <PlainMarkdown text={currentItem.stemMarkdown} allowLinks={false} />
                </div>

                <fieldset className="mt-6 disabled:opacity-50" disabled={isVerifying}>
                  <legend className="sr-only">
                    Select one best answer for Question {currentItem.itemPosition + 1}
                  </legend>
                  <div className="space-y-3">
                    {currentItem.options.map((opt) => {
                      const isSelected = currentResponse.selectedOptionId === opt.optionId;
                      return (
                        <label
                          key={opt.optionId}
                          data-testid={`option-${opt.displayLetter}`}
                          data-option-id={opt.optionId}
                          className="choice"
                        >
                          <input
                            type="radio"
                            name={`question-${currentItem.itemPosition}`}
                            value={opt.optionId}
                            checked={isSelected}
                            disabled={isVerifying}
                            onChange={() =>
                              applyLocalResponseMutation(currentItem.itemPosition, {
                                kind: 'select_option',
                                optionId: opt.optionId,
                              })
                            }
                          />
                          <span className="text-ui font-semibold text-accent">
                            {opt.displayLetter}.
                          </span>
                          <div className="min-w-0 flex-1 text-ui text-ink">
                            <PlainMarkdown text={opt.textMarkdown} allowLinks={false} />
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                {/* Footer Controls */}
                <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={currentPosition === 0}
                      data-testid="prev-question-button"
                      onClick={() => jumpToQuestion(currentPosition - 1)}
                      className="btn-secondary"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={isNextDisabled}
                      data-testid="next-question-button"
                      onClick={() => jumpToQuestion(currentPosition + 1)}
                      className={isNextDisabled ? 'btn-secondary' : 'btn-primary'}
                    >
                      Next
                    </button>
                  </div>

                  <button
                    type="button"
                    data-testid="review-submit-button"
                    onClick={openReviewScreen}
                    className={isNextDisabled ? 'btn-primary' : 'btn-secondary'}
                  >
                    Review &amp; submit
                  </button>
                </div>
              </section>

              {/* Question Navigator — below active question card */}
              <section
                aria-label="Question navigator"
                data-testid="question-navigator"
                className="panel mt-6 p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                  <div
                    className="flex flex-wrap items-center gap-4"
                    role="group"
                    aria-label="Filter questions"
                  >
                    <button
                      type="button"
                      aria-pressed={navFilter === 'all'}
                      data-testid="nav-filter-all"
                      onClick={() => setNavFilter('all')}
                      className="tab"
                    >
                      All ({totalQuestions})
                    </button>
                    <button
                      type="button"
                      aria-pressed={navFilter === 'unanswered'}
                      data-testid="nav-filter-unanswered"
                      onClick={() => setNavFilter('unanswered')}
                      className="tab"
                    >
                      Unanswered ({unansweredCount})
                    </button>
                    <button
                      type="button"
                      aria-pressed={navFilter === 'flagged'}
                      data-testid="nav-filter-flagged"
                      onClick={() => setNavFilter('flagged')}
                      className="tab"
                    >
                      Flagged ({flaggedCount})
                    </button>
                  </div>

                  <span className="text-note text-ink-faint tabular-nums">
                    {answeredCount}/{totalQuestions} answered
                  </span>
                </div>

                {filteredItems.length === 0 ? (
                  <p data-testid="nav-filter-empty" className="mt-3 text-note text-ink-faint">
                    No questions match this filter.
                  </p>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {filteredItems.map((item) => {
                      const resp = responses[item.itemPosition];
                      const isAnswered = Boolean(resp?.selectedOptionId);
                      const isFlagged = Boolean(resp?.flagged);
                      const isCurrent = item.itemPosition === currentPosition;
                      const itemAriaLabel = `Question ${item.itemPosition + 1}, ${
                        isAnswered ? 'answered' : 'unanswered'
                      }${isFlagged ? ', flagged' : ''}`;
                      return (
                        <button
                          key={item.itemPosition}
                          type="button"
                          data-testid={`nav-item-${item.itemPosition}`}
                          data-answered={isAnswered ? 'true' : 'false'}
                          data-flagged={isFlagged ? 'true' : 'false'}
                          aria-label={itemAriaLabel}
                          aria-current={isCurrent ? 'step' : undefined}
                          onClick={() => jumpToQuestion(item.itemPosition)}
                          className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-2.5 text-note font-medium tabular-nums transition-colors ${
                            isCurrent
                              ? isFlagged
                                ? 'border-accent bg-warn/[0.08] text-accent'
                                : 'border-accent bg-raised text-accent'
                              : isFlagged
                                ? isAnswered
                                  ? 'border-warn/60 bg-warn/[0.08] text-ink hover:border-warn'
                                  : 'border-dashed border-warn/60 bg-warn/[0.08] text-ink-muted hover:border-warn hover:text-ink'
                                : isAnswered
                                  ? 'border-ink-faint/60 bg-raised text-ink hover:border-ink-faint'
                                  : 'border-dashed border-line bg-canvas text-ink-muted hover:border-ink-faint hover:text-ink'
                          }`}
                        >
                          <span>{item.itemPosition + 1}</span>
                          {isAnswered && (
                            <span
                              aria-hidden="true"
                              className="size-1.5 rounded-full bg-ok"
                            />
                          )}
                          {isFlagged && (
                            <Flag
                              aria-hidden="true"
                              className="size-3.5 text-warn"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}

          {/* Review Before Submitting Screen */}
          {mode === 'review' && (
            <section
              aria-labelledby="review-heading"
              data-testid="review-before-submit"
              className="mt-2"
            >
              <h1 id="review-heading" className="font-display text-display text-ink">
                Review before submitting
              </h1>
              <p className="mt-3 text-lead text-ink-muted">
                Confirm your picks below. You can jump back to any question before submitting.
              </p>

              {/* Summary counts */}
              <dl className="panel mt-6 grid grid-cols-3 gap-4 p-5">
                <div>
                  <dt className="text-note text-ink-faint">Answered</dt>
                  <dd
                    data-testid="review-answered-count"
                    className="mt-1 text-lead font-medium text-ok tabular-nums"
                  >
                    {answeredCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-note text-ink-faint">Unanswered</dt>
                  <dd
                    data-testid="review-unanswered-count"
                    className={`mt-1 text-lead font-medium tabular-nums ${
                      unansweredCount > 0 ? 'text-warn' : 'text-ink'
                    }`}
                  >
                    {unansweredCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-note text-ink-faint">Flagged</dt>
                  <dd
                    data-testid="review-flagged-count"
                    className={`mt-1 text-lead font-medium tabular-nums ${
                      flaggedCount > 0 ? 'text-warn' : 'text-ink'
                    }`}
                  >
                    {flaggedCount}
                  </dd>
                </div>
              </dl>

              {/* Pre-Submit Flush Guard when unconfirmed local edits exist */}
              {(hasUnconfirmedLocal || flushGuardHighlighted) && (
                <div
                  role="alert"
                  data-testid="pre-submit-flush-guard"
                  className="panel mt-6 border-warn/50 bg-warn/[0.04] p-5"
                >
                  <h2 className="text-body font-medium text-ink">
                    Some answers are saved on this device only
                  </h2>
                  <p className="mt-1.5 text-ui text-ink-muted">
                    {unconfirmedPositions.length}{' '}
                    {unconfirmedPositions.length === 1 ? 'question has' : 'questions have'} answers
                    saved in this browser that have not reached the server yet. Retry saving once you
                    are online, or submit using only server-saved answers.
                  </p>
                  <div className="action-row mt-4">
                    <button
                      type="button"
                      disabled={flushBusy || submitBusy}
                      data-testid="flush-retry-save"
                      onClick={() => void flushAllUnconfirmed()}
                      className="btn-secondary"
                    >
                      {flushBusy ? 'Retrying save…' : 'Retry save'}
                    </button>
                    <button
                      type="button"
                      disabled={flushBusy || submitBusy}
                      data-testid="flush-submit-server-saved"
                      onClick={() => void handleSubmitServerSavedOnly()}
                      className="btn-quiet"
                    >
                      Submit with server-saved answers
                    </button>
                  </div>
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  data-testid="submit-error"
                  className="panel mt-6 border-bad/50 bg-bad/[0.05] p-4 text-ui text-bad"
                >
                  {submitError}
                </div>
              )}

              {/* Question Review List */}
              <ul className="mt-6 divide-y divide-line border-y border-line">
                {items.map((item) => {
                  const resp = responses[item.itemPosition];
                  const chosenOption = resp?.selectedOptionId
                    ? item.options.find((o) => o.optionId === resp.selectedOptionId)
                    : null;
                  const isFlagged = Boolean(resp?.flagged);
                  const isPendingLocal = unconfirmedPositions.includes(item.itemPosition);

                  return (
                    <li key={item.itemPosition}>
                      <button
                        type="button"
                        data-testid={`review-jump-${item.itemPosition}`}
                        onClick={() => jumpToQuestion(item.itemPosition)}
                        className="flex w-full flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-3.5 text-left transition-colors hover:bg-raised"
                      >
                        <span className="text-ui font-medium text-ink tabular-nums">
                          Question {item.itemPosition + 1}
                        </span>

                        <div className="flex flex-wrap items-center gap-2 text-note tabular-nums">
                          {chosenOption ? (
                            <span className="tag border-accent/40 bg-accent/10 text-accent">
                              Selected {chosenOption.displayLetter}
                            </span>
                          ) : (
                            <span className="tag border-warn/45 bg-warn/10 text-warn">
                              Unanswered
                            </span>
                          )}
                          {isFlagged && (
                            <span className="tag border-warn/45 bg-warn/10 text-warn">
                              Flagged
                            </span>
                          )}
                          {isPendingLocal && (
                            <span className="tag border-warn/45 bg-warn/10 text-warn">
                              Saved locally
                            </span>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div className="mt-8 flex flex-wrap items-center justify-between gap-4">
                <button
                  type="button"
                  disabled={submitBusy || flushBusy}
                  data-testid="review-back-button"
                  onClick={() => closeReviewToQuestion()}
                  className="btn-secondary"
                >
                  Back to questions
                </button>

                <button
                  type="button"
                  disabled={submitBusy || flushBusy || isVerifying}
                  data-testid="confirm-submit-button"
                  onClick={() => void handleRequestSubmit()}
                  className="btn-primary btn-lg"
                >
                  {submitBusy
                    ? 'Submitting…'
                    : flushBusy
                      ? 'Saving answers…'
                      : submitButtonLabel}
                </button>
              </div>
            </section>
          )}
        </main>
      </div>

      {/* Explicitly Confirmed Abandonment Dialog */}
      {abandonDialogOpen && (
        <div
          ref={abandonDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="abandon-dialog-title"
          data-testid="abandon-confirm-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-4"
        >
          <div className="panel w-full max-w-md border-warn/50 bg-surface p-6">
            <h2 id="abandon-dialog-title" className="text-body font-medium text-ink">
              Abandon this topic test?
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              Abandoning ends this attempt now and unlocks the Tutor across all tabs. No answers,
              explanations, history, or progress will be saved.
            </p>
            {abandonError && (
              <p role="alert" className="mt-3 text-note text-bad">
                {abandonError}
              </p>
            )}
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <button
                type="button"
                disabled={abandonBusy}
                data-testid="abandon-confirm"
                onClick={() => void handleConfirmAbandon()}
                className="btn-secondary border border-bad/50 text-bad"
              >
                {abandonBusy ? 'Abandoning…' : 'Confirm abandon attempt'}
              </button>
              <button
                ref={abandonCancelButtonRef}
                type="button"
                disabled={abandonBusy}
                data-testid="abandon-cancel"
                onClick={closeAbandonDialog}
                className="btn-quiet"
              >
                Keep working
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
