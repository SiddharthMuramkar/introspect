'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Ellipsis, Flag } from 'lucide-react';
import {
  clearAttemptOfflineBuffer,
  getUnconfirmedOfflineEntries,
  markAttemptOfflineEntryConfirmed,
  readAttemptOfflineBuffer,
  writeAttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import type {
  ActiveAttemptDetailDTO,
  AttemptResponseStateDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import { PlainMarkdown } from './PlainMarkdown';

export interface TopicTestRunnerProps {
  initialAttempt: ActiveAttemptDetailDTO;
}

type NavFilter = 'all' | 'unanswered' | 'flagged';
type RunnerMode = 'question' | 'review';

interface LocalResponseMap {
  [itemPosition: number]: AttemptResponseStateDTO;
}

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
  const [currentPosition, setCurrentPosition] = useState<number>(0);
  const [navFilter, setNavFilter] = useState<NavFilter>('all');
  const [mode, setMode] = useState<RunnerMode>('question');

  const [inFlightCount, setInFlightCount] = useState<number>(0);
  const [unconfirmedPositions, setUnconfirmedPositions] = useState<number[]>([]);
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
  const responsesRef = useRef<LocalResponseMap>(responses);
  responsesRef.current = responses;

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

        if (!res.ok) {
          setUnconfirmedPositions((prev) =>
            prev.includes(itemPosition) ? prev : [...prev, itemPosition].sort((a, b) => a - b)
          );
          return false;
        }

        const saved = (await res.json()) as SaveResponseResultDTO;
        markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, payload.sequenceRev);

        // If a newer local edit already occurred while this PUT was in flight, keep it pending
        const latestLocal = responsesRef.current[itemPosition];
        if (!latestLocal || latestLocal.sequenceRev <= payload.sequenceRev) {
          setResponses((prev) => {
            const cur = prev[itemPosition];
            if (cur && cur.sequenceRev > saved.sequenceRev) {
              return prev;
            }
            return {
              ...prev,
              [itemPosition]: {
                selectedOptionId: saved.selectedOptionId,
                flagged: saved.flagged,
                sequenceRev: saved.sequenceRev,
                updatedAt: saved.savedAt,
              },
            };
          });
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
    [attemptId, learnerId]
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

  // Hydrate any unconfirmed learner+attempt-scoped offline edits on mount (e.g. after reload)
  useEffect(() => {
    const buffer = readAttemptOfflineBuffer(learnerId, attemptId);
    const pendingPositions: number[] = [];
    const mergedOverlay: LocalResponseMap = {};

    for (const item of items) {
      const buffered = buffer[String(item.itemPosition)];
      if (!buffered) continue;
      if (buffered.sequenceRev > item.response.sequenceRev && !buffered.confirmed) {
        mergedOverlay[item.itemPosition] = {
          selectedOptionId: buffered.selectedOptionId,
          flagged: buffered.flagged,
          sequenceRev: buffered.sequenceRev,
          updatedAt: buffered.updatedAt,
        };
        pendingPositions.push(item.itemPosition);
      }
    }

    if (pendingPositions.length > 0) {
      setResponses((prev) => ({ ...prev, ...mergedOverlay }));
      setUnconfirmedPositions(pendingPositions.sort((a, b) => a - b));
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        void flushAllUnconfirmed();
      }
    }
  }, [attemptId, learnerId, items, flushAllUnconfirmed]);

  // Auto-flush buffered local edits when browser connectivity returns
  useEffect(() => {
    const handleOnline = () => {
      if (getUnconfirmedOfflineEntries(learnerId, attemptId).length > 0) {
        void flushAllUnconfirmed();
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [learnerId, attemptId, flushAllUnconfirmed]);

  // Close overflow menu on Escape or outside click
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

  const applyLocalResponseMutation = useCallback(
    (itemPosition: number, nextSelectedOptionId: string | null, nextFlagged: boolean) => {
      const current = responsesRef.current[itemPosition] ?? {
        selectedOptionId: null,
        flagged: false,
        sequenceRev: 0,
        updatedAt: null,
      };
      const nextRev = current.sequenceRev + 1;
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
    try {
      const res = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}/submit`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        resultsUrl?: string;
        error?: string;
        message?: string;
      } | null;

      if (!res.ok || !body?.ok) {
        setSubmitError(body?.message || body?.error || `Submission failed (${res.status})`);
        return;
      }

      clearAttemptOfflineBuffer(learnerId, attemptId);
      router.push(body.resultsUrl || `/attempts/${encodeURIComponent(attemptId)}/results`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to submit Topic Test');
    } finally {
      setSubmitBusy(false);
    }
  }, [attemptId, learnerId, router, submitBusy]);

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
    clearAttemptOfflineBuffer(learnerId, attemptId);
    setUnconfirmedPositions([]);
    setFlushGuardHighlighted(false);
    await executeServerSubmit();
  };

  const handleConfirmAbandon = async () => {
    if (abandonBusy) return;
    setAbandonBusy(true);
    setAbandonError(null);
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
        error?: string;
        message?: string;
      } | null;

      if (!res.ok || !body?.ok) {
        setAbandonError(body?.message || body?.error || 'Could not abandon attempt');
        return;
      }

      clearAttemptOfflineBuffer(learnerId, attemptId);
      router.push(body.returnUrl || initialAttempt.returnUrl || '/');
    } catch (err) {
      setAbandonError(err instanceof Error ? err.message : 'Unable to abandon attempt');
    } finally {
      setAbandonBusy(false);
    }
  };

  const totalQuestions = items.length;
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
      : 'Submit Topic Test';

  return (
    <div
      data-testid="topic-test-runner"
      className="min-h-dvh bg-canvas text-ink"
    >
      {/* Distraction-free Runner Bar — strictly NO TopNav or Course links */}
      <header className="sticky top-0 z-30 h-14 border-b border-line bg-canvas">
        <div className="mx-auto flex h-full w-full max-w-3xl items-center justify-between gap-3 px-4 sm:px-8">
          <div className="min-w-0">
            <p className="truncate text-ui font-medium text-ink">{title}</p>
            <p className="font-mono text-note text-ink-faint">Untimed · Unassisted</p>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            {saveStatusState === 'local_pending' ? (
              <button
                type="button"
                onClick={() => void flushAllUnconfirmed()}
                data-testid="save-status"
                className="font-mono text-note text-warn underline underline-offset-4"
              >
                Saved locally — retry
              </button>
            ) : (
              <span
                role="status"
                aria-live="polite"
                data-testid="save-status"
                className={`font-mono text-note ${
                  saveStatusState === 'saving' ? 'text-ink-muted' : 'text-ok'
                }`}
              >
                {saveStatusState === 'saving' ? 'Saving…' : 'Saved'}
              </span>
            )}

            <div ref={menuContainerRef} className="relative">
              <button
                ref={menuTriggerRef}
                type="button"
                aria-label="Attempt options"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                data-testid="runner-menu-trigger"
                onClick={() => setMenuOpen((v) => !v)}
                className="grid size-10 place-items-center rounded-full text-ink-muted hover:bg-raised hover:text-ink"
              >
                <Ellipsis aria-hidden="true" className="size-5" />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  aria-label="Attempt options"
                  className="absolute right-0 mt-1.5 w-56 rounded-xl border border-line bg-surface p-1.5 text-ui text-ink"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      setMode('review');
                    }}
                    className="lesson-menu-item"
                  >
                    Review before submitting
                  </button>
                  <button
                    type="button"
                    role="menuitem"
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

      <main className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-8 sm:py-10">
        {/* Question Navigator */}
        <section
          aria-label="Question navigator"
          data-testid="question-navigator"
          className="panel p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div className="flex flex-wrap items-center gap-4" role="tablist" aria-label="Filter questions">
              <button
                type="button"
                role="tab"
                aria-selected={navFilter === 'all'}
                aria-pressed={navFilter === 'all'}
                data-testid="nav-filter-all"
                onClick={() => setNavFilter('all')}
                className="tab py-1"
              >
                All ({totalQuestions})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={navFilter === 'unanswered'}
                aria-pressed={navFilter === 'unanswered'}
                data-testid="nav-filter-unanswered"
                onClick={() => setNavFilter('unanswered')}
                className="tab py-1"
              >
                Unanswered ({unansweredCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={navFilter === 'flagged'}
                aria-pressed={navFilter === 'flagged'}
                data-testid="nav-filter-flagged"
                onClick={() => setNavFilter('flagged')}
                className="tab py-1"
              >
                Flagged ({flaggedCount})
              </button>
            </div>

            <span className="font-mono text-note text-ink-faint tabular-nums">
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
                const isCurrent = mode === 'question' && item.itemPosition === currentPosition;
                return (
                  <button
                    key={item.itemPosition}
                    type="button"
                    data-testid={`nav-item-${item.itemPosition}`}
                    data-answered={isAnswered ? 'true' : 'false'}
                    data-flagged={isFlagged ? 'true' : 'false'}
                    aria-current={isCurrent ? 'step' : undefined}
                    onClick={() => {
                      setCurrentPosition(item.itemPosition);
                      setMode('question');
                    }}
                    className={`inline-flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-lg border px-2.5 font-mono text-note font-medium tabular-nums transition-colors ${
                      isCurrent
                        ? 'border-accent bg-raised text-accent'
                        : isAnswered
                          ? 'border-line bg-raised text-ink hover:border-ink-faint'
                          : 'border-line bg-canvas text-ink-muted hover:border-ink-faint hover:text-ink'
                    }`}
                  >
                    <span>{item.itemPosition + 1}</span>
                    {isFlagged && (
                      <Flag
                        aria-label="Flagged"
                        className="size-3.5 text-warn"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Active Question View */}
        {mode === 'question' && currentItem && (
          <section
            aria-labelledby="question-heading"
            data-testid="active-question-panel"
            className="mt-8"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1
                id="question-heading"
                data-testid="question-counter"
                className="font-display text-display text-ink"
              >
                Question {currentItem.itemPosition + 1} of {totalQuestions}
              </h1>

              <button
                type="button"
                aria-pressed={currentResponse.flagged}
                data-testid="flag-toggle-button"
                onClick={() =>
                  applyLocalResponseMutation(
                    currentItem.itemPosition,
                    currentResponse.selectedOptionId,
                    !currentResponse.flagged
                  )
                }
                className={`inline-flex min-h-10 items-center gap-2 rounded-full border px-4 py-1.5 text-ui font-medium transition-colors ${
                  currentResponse.flagged
                    ? 'border-warn bg-raised text-warn'
                    : 'border-line text-ink-muted hover:border-ink-faint hover:text-ink'
                }`}
              >
                <Flag aria-hidden="true" className="size-4" />
                <span>{currentResponse.flagged ? 'Flagged for review' : 'Flag for review'}</span>
              </button>
            </div>

            <div
              data-testid="question-stem"
              className="mt-6 text-body text-ink"
            >
              <PlainMarkdown text={currentItem.stemMarkdown} />
            </div>

            <fieldset className="mt-6">
              <legend className="sr-only">
                Select one best answer for Question {currentItem.itemPosition + 1}
              </legend>
              <div className="space-y-3" role="radiogroup">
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
                        onChange={() =>
                          applyLocalResponseMutation(
                            currentItem.itemPosition,
                            opt.optionId,
                            currentResponse.flagged
                          )
                        }
                      />
                      <span className="font-mono text-ui font-semibold text-accent">
                        {opt.displayLetter}.
                      </span>
                      <span className="min-w-0 flex-1 text-ui text-ink">
                        <PlainMarkdown text={opt.textMarkdown} />
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {/* Footer Controls */}
            <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={currentPosition === 0}
                  data-testid="prev-question-button"
                  onClick={() => setCurrentPosition((p) => Math.max(0, p - 1))}
                  className="btn-secondary"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={currentPosition >= totalQuestions - 1}
                  data-testid="next-question-button"
                  onClick={() =>
                    setCurrentPosition((p) => Math.min(totalQuestions - 1, p + 1))
                  }
                  className="btn-secondary"
                >
                  Next
                </button>
              </div>

              <button
                type="button"
                data-testid="review-submit-button"
                onClick={() => setMode('review')}
                className="btn-primary"
              >
                Review &amp; submit
              </button>
            </div>
          </section>
        )}

        {/* Review Before Submitting Screen */}
        {mode === 'review' && (
          <section
            aria-labelledby="review-heading"
            data-testid="review-before-submit"
            className="mt-8"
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
                  className="mt-1 font-mono text-lead font-medium text-ok tabular-nums"
                >
                  {answeredCount}
                </dd>
              </div>
              <div>
                <dt className="text-note text-ink-faint">Unanswered</dt>
                <dd
                  data-testid="review-unanswered-count"
                  className={`mt-1 font-mono text-lead font-medium tabular-nums ${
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
                  className={`mt-1 font-mono text-lead font-medium tabular-nums ${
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
                className="panel mt-6 border-warn p-5"
              >
                <h2 className="text-body font-medium text-ink">
                  Unsaved local changes pending sync
                </h2>
                <p className="mt-1.5 text-ui text-ink-muted">
                  {unconfirmedPositions.length}{' '}
                  {unconfirmedPositions.length === 1 ? 'question has' : 'questions have'} local
                  changes saved in this browser that have not reached the server yet. Retry saving
                  once you are online, or explicitly submit using only server-saved answers.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-4">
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
              <div role="alert" data-testid="submit-error" className="panel mt-6 border-bad p-4 text-ui text-bad">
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
                      onClick={() => {
                        setCurrentPosition(item.itemPosition);
                        setMode('question');
                      }}
                      className="flex w-full flex-wrap items-center justify-between gap-3 py-3.5 text-left transition-colors hover:bg-raised px-3 -mx-3 rounded-lg"
                    >
                      <span className="font-mono text-ui font-medium text-ink tabular-nums">
                        Question {item.itemPosition + 1}
                      </span>

                      <div className="flex flex-wrap items-center gap-3 text-note font-mono">
                        {chosenOption ? (
                          <span className="text-ok">Selected {chosenOption.displayLetter}</span>
                        ) : (
                          <span className="text-warn">Unanswered</span>
                        )}
                        {isFlagged && <span className="text-warn">Flagged</span>}
                        {isPendingLocal && <span className="text-warn">Unsynced local</span>}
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
                onClick={() => setMode('question')}
                className="btn-secondary"
              >
                Back to questions
              </button>

              <button
                type="button"
                disabled={submitBusy || flushBusy}
                data-testid="confirm-submit-button"
                onClick={() => void handleRequestSubmit()}
                className="btn-primary btn-lg"
              >
                {submitBusy
                  ? 'Submitting…'
                  : flushBusy
                    ? 'Syncing answers…'
                    : submitButtonLabel}
              </button>
            </div>
          </section>
        )}
      </main>

      {/* Explicitly Confirmed Abandonment Dialog */}
      {abandonDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="abandon-dialog-title"
          data-testid="abandon-confirm-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-4"
        >
          <div className="panel w-full max-w-md border-warn p-6">
            <h2 id="abandon-dialog-title" className="text-body font-medium text-ink">
              Abandon this Topic Test?
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              Abandoning ends this attempt immediately and releases the Tutor lock across all
              tabs. No answer keys, rationales, grading evidence, history entries, or Mastery
              changes will be recorded.
            </p>
            {abandonError && (
              <p role="alert" className="mt-3 text-note text-bad">
                {abandonError}
              </p>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
              <button
                type="button"
                disabled={abandonBusy}
                data-testid="abandon-cancel"
                onClick={() => {
                  setAbandonDialogOpen(false);
                  setAbandonError(null);
                }}
                className="btn-secondary"
              >
                Keep taking test
              </button>
              <button
                type="button"
                disabled={abandonBusy}
                data-testid="abandon-confirm"
                onClick={() => void handleConfirmAbandon()}
                className="btn-secondary text-bad"
              >
                {abandonBusy ? 'Abandoning…' : 'Abandon attempt'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
