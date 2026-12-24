'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useRouter } from 'next/navigation';
import { Clock, Ellipsis, Eye, EyeOff, Flag } from 'lucide-react';
import {
  clearAttemptOfflineBuffer,
  getUnconfirmedOfflineEntries,
  markAttemptOfflineEntryConfirmed,
  readAttemptOfflineBuffer,
  writeAttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import type {
  ActiveAttemptDetailDTO,
  AttemptItemDTO,
  AttemptResponseStateDTO,
  AttemptScenarioDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';

export interface MockExamRunnerProps {
  initialAttempt: ActiveAttemptDetailDTO;
}

type NavFilter = 'all' | 'unanswered' | 'flagged';
type RunnerMode = 'question' | 'review';
type MobileTab = 'scenario' | 'question';

interface LocalResponseMap {
  [itemPosition: number]: AttemptResponseStateDTO;
}

interface ScenarioGroup {
  scenarioId: string;
  scenarioNumber: number;
  title: string;
  archetype: string;
  bodyMarkdown: string;
  artifacts: Array<Record<string, unknown>>;
  items: AttemptItemDTO[];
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

function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function renderScenarioArtifact(
  artifact: Record<string, unknown>,
  index: number
): { title: string; content: string } | null {
  const rawContent =
    typeof artifact.content === 'string'
      ? artifact.content
      : typeof artifact.body === 'string'
        ? artifact.body
        : typeof artifact.snippet === 'string'
          ? artifact.snippet
          : null;
  if (!rawContent) return null;
  const title =
    typeof artifact.title === 'string'
      ? artifact.title
      : typeof artifact.filename === 'string'
        ? artifact.filename
        : typeof artifact.name === 'string'
          ? artifact.name
          : `Artifact ${index + 1}`;
  return { title, content: rawContent };
}

/**
 * Plain deterministic distraction-free 60-item / 4-Scenario timed Mock Exam runner.
 * STRICTLY ZERO TopNav, ZERO Course links, ZERO A2UI runtime imports, and ZERO answer keys.
 *
 * - Preserves Scenario order (1..4) and within-Scenario item order (1..15) while displaying
 *   persisted shuffled A–D options mapped to opaque `option_id`s.
 * - Desktop (`>= lg`): `5:7` split (`lg:grid-cols-12`, Scenario `col-span-5` with independent
 *   scroll, Question + A–D + Navigator `col-span-7`).
 * - Mobile (`< lg`, e.g. `390px`): sticky **Scenario | Question** tabs preserving scroll
 *   position per Scenario across all 15 items.
 * - Strict 120-minute server countdown synced on load, focus, and visibilitychange, warning at
 *   `<= 15:00`, urgent alert at `<= 5:00`, Hide timer toggle auto-expanding at `<= 5:00`, and
 *   automatic input lock + server expiry finalization at `00:00`.
 */
export function MockExamRunner({ initialAttempt }: MockExamRunnerProps) {
  const router = useRouter();
  const { attemptId, learnerId, title, items } = initialAttempt;

  const [responses, setResponses] = useState<LocalResponseMap>(() =>
    buildInitialResponses(initialAttempt)
  );
  const [currentPosition, setCurrentPosition] = useState<number>(0);
  const [navFilter, setNavFilter] = useState<NavFilter>('all');
  const [mode, setMode] = useState<RunnerMode>('question');
  const [mobileTab, setMobileTab] = useState<MobileTab>('question');

  // Strict server-synced countdown state
  const initialExpiresMs = initialAttempt.expiresAt
    ? Date.parse(initialAttempt.expiresAt)
    : Date.now() + 7200 * 1000;
  const initialServerOffsetMs =
    initialAttempt.serverNow && Number.isFinite(Date.parse(initialAttempt.serverNow))
      ? Date.parse(initialAttempt.serverNow) - Date.now()
      : 0;

  const expiresAtMsRef = useRef<number>(
    Number.isFinite(initialExpiresMs) ? initialExpiresMs : Date.now() + 7200 * 1000
  );
  const serverOffsetMsRef = useRef<number>(initialServerOffsetMs);

  const computeRemainingSeconds = useCallback((): number => {
    const serverNowMs = Date.now() + serverOffsetMsRef.current;
    const diffMs = expiresAtMsRef.current - serverNowMs;
    if (diffMs <= 0) return 0;
    return Math.ceil(diffMs / 1000);
  }, []);

  const [remainingSeconds, setRemainingSeconds] = useState<number>(computeRemainingSeconds);
  const [timerHidden, setTimerHidden] = useState<boolean>(false);
  const [expiredLock, setExpiredLock] = useState<boolean>(() => computeRemainingSeconds() <= 0);
  const [expirySyncing, setExpirySyncing] = useState<boolean>(false);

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
  const redirectedRef = useRef<boolean>(false);
  const expiryRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Per-tab scroll preservation refs (Scenario scroll preserved per scenarioId across all 15 items!)
  const scenarioPaneRef = useRef<HTMLElement | null>(null);
  const questionPaneRef = useRef<HTMLElement | null>(null);
  const scenarioScrollByIdRef = useRef<Record<string, number>>({});
  const questionScrollRef = useRef<number>(0);

  // Build ordered Scenario groups preserving Scenario order (1..4) and within-Scenario item order (1..15)
  const scenarioGroups = useMemo<ScenarioGroup[]>(() => {
    const scenariosList: AttemptScenarioDTO[] = [...(initialAttempt.scenarios ?? [])].sort(
      (a, b) => a.displayOrder - b.displayOrder
    );
    const itemsByScenario = new Map<string, AttemptItemDTO[]>();
    const ungrouped: AttemptItemDTO[] = [];

    for (const item of items) {
      if (item.scenarioId) {
        const list = itemsByScenario.get(item.scenarioId) ?? [];
        list.push(item);
        itemsByScenario.set(item.scenarioId, list);
      } else {
        ungrouped.push(item);
      }
    }

    const groups: ScenarioGroup[] = [];
    for (let idx = 0; idx < scenariosList.length; idx += 1) {
      const sc = scenariosList[idx];
      const scItems = itemsByScenario.get(sc.scenarioId) ?? [];
      if (scItems.length > 0 || scenariosList.length > 0) {
        groups.push({
          scenarioId: sc.scenarioId,
          scenarioNumber: idx + 1,
          title: sc.title,
          archetype: sc.archetype,
          bodyMarkdown: sc.bodyMarkdown,
          artifacts: sc.artifacts,
          items: scItems,
        });
      }
    }

    // Fallback if items reference a scenarioId not in scenarios list or ungrouped
    for (const [scId, scItems] of itemsByScenario.entries()) {
      if (!groups.some((g) => g.scenarioId === scId)) {
        groups.push({
          scenarioId: scId,
          scenarioNumber: groups.length + 1,
          title: `Scenario ${groups.length + 1}`,
          archetype: 'A1',
          bodyMarkdown: '',
          artifacts: [],
          items: scItems,
        });
      }
    }

    if (ungrouped.length > 0) {
      groups.push({
        scenarioId: 'general',
        scenarioNumber: groups.length + 1,
        title: 'General Items',
        archetype: 'A1',
        bodyMarkdown: '',
        artifacts: [],
        items: ungrouped,
      });
    }

    return groups;
  }, [initialAttempt.scenarios, items]);

  const currentItem = items[currentPosition] ?? items[0];
  const currentScenarioGroup = useMemo(() => {
    if (!currentItem) return scenarioGroups[0] ?? null;
    return (
      scenarioGroups.find((g) => g.scenarioId === currentItem.scenarioId) ??
      scenarioGroups[0] ??
      null
    );
  }, [currentItem, scenarioGroups]);

  const currentScenarioId = currentScenarioGroup?.scenarioId ?? 'general';
  const withinScenarioIndex = useMemo(() => {
    if (!currentScenarioGroup || !currentItem) return 0;
    const idx = currentScenarioGroup.items.findIndex(
      (i) => i.itemPosition === currentItem.itemPosition
    );
    return idx >= 0 ? idx : 0;
  }, [currentScenarioGroup, currentItem]);

  // Restore saved scroll position synchronously whenever switching mobile tabs or Scenario
  useLayoutEffect(() => {
    if (mobileTab === 'scenario' && scenarioPaneRef.current) {
      scenarioPaneRef.current.scrollTop =
        scenarioScrollByIdRef.current[currentScenarioId] ?? 0;
    } else if (mobileTab === 'question' && questionPaneRef.current) {
      questionPaneRef.current.scrollTop = questionScrollRef.current;
    }
  }, [mobileTab, currentScenarioId]);

  const handleSelectMobileTab = useCallback(
    (nextTab: MobileTab) => {
      if (nextTab === mobileTab) return;
      if (mobileTab === 'scenario' && scenarioPaneRef.current) {
        scenarioScrollByIdRef.current[currentScenarioId] = scenarioPaneRef.current.scrollTop;
      } else if (mobileTab === 'question' && questionPaneRef.current) {
        questionScrollRef.current = questionPaneRef.current.scrollTop;
      }
      setMobileTab(nextTab);
    },
    [mobileTab, currentScenarioId]
  );

  const navigateToResults = useCallback(
    (resultsUrl?: string) => {
      if (redirectedRef.current) return;
      redirectedRef.current = true;
      clearAttemptOfflineBuffer(learnerId, attemptId);
      router.push(resultsUrl || `/attempts/${encodeURIComponent(attemptId)}/results`);
    },
    [attemptId, learnerId, router]
  );

  const syncAttemptWithServer = useCallback(
    async (triggeredByExpiry = false) => {
      if (redirectedRef.current) return;
      if (triggeredByExpiry) {
        setExpirySyncing(true);
      }
      try {
        const res = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}`, {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!res.ok) {
          if (triggeredByExpiry && res.status === 503) {
            if (expiryRetryTimeoutRef.current) clearTimeout(expiryRetryTimeoutRef.current);
            expiryRetryTimeoutRef.current = setTimeout(() => {
              void syncAttemptWithServer(true);
            }, 15_000);
          }
          return;
        }
        const fresh = (await res.json()) as ActiveAttemptDetailDTO;

        if (fresh.status === 'expired' || fresh.status === 'submitted') {
          setExpiredLock(true);
          setRemainingSeconds(0);
          navigateToResults(fresh.resultsUrl);
          return;
        }

        if (fresh.status === 'abandoned') {
          clearAttemptOfflineBuffer(learnerId, attemptId);
          router.push(fresh.returnUrl || `/mocks/${encodeURIComponent(initialAttempt.formId)}`);
          return;
        }

        if (fresh.expiresAt && Number.isFinite(Date.parse(fresh.expiresAt))) {
          expiresAtMsRef.current = Date.parse(fresh.expiresAt);
        }
        if (fresh.serverNow && Number.isFinite(Date.parse(fresh.serverNow))) {
          serverOffsetMsRef.current = Date.parse(fresh.serverNow) - Date.now();
        }

        const nextRem = computeRemainingSeconds();
        setRemainingSeconds(nextRem);
        if (nextRem <= 300) {
          setTimerHidden(false);
        }
        if (nextRem <= 0) {
          setExpiredLock(true);
          // Server still had tiny positive clock delta; retry shortly until server expires
          if (expiryRetryTimeoutRef.current) clearTimeout(expiryRetryTimeoutRef.current);
          expiryRetryTimeoutRef.current = setTimeout(() => {
            void syncAttemptWithServer(true);
          }, 400);
        } else if (triggeredByExpiry) {
          // Server had more time remaining than stale local clock; keep unlocked
          setExpiredLock(false);
        }
      } catch {
        // Network drop during sync: keep local deadline ticking & retry on next focus/tick
        if (triggeredByExpiry) {
          if (expiryRetryTimeoutRef.current) clearTimeout(expiryRetryTimeoutRef.current);
          expiryRetryTimeoutRef.current = setTimeout(() => {
            void syncAttemptWithServer(true);
          }, 1500);
        }
      } finally {
        if (triggeredByExpiry) {
          setExpirySyncing(false);
        }
      }
    },
    [attemptId, computeRemainingSeconds, initialAttempt.formId, learnerId, navigateToResults, router]
  );

  // Strict countdown ticker + auto-expand at <= 5:00 + expiry lock & server finalization at 00:00
  useEffect(() => {
    const tick = () => {
      const rem = computeRemainingSeconds();
      setRemainingSeconds(rem);

      // Mandatory auto-expand at <= 5:00
      if (rem <= 300) {
        setTimerHidden(false);
      }

      if (rem <= 0 && !expiredLock) {
        setExpiredLock(true);
        void syncAttemptWithServer(true);
      }
    };

    tick();
    const intervalId = setInterval(tick, 500);
    return () => {
      clearInterval(intervalId);
      if (expiryRetryTimeoutRef.current) {
        clearTimeout(expiryRetryTimeoutRef.current);
      }
    };
  }, [computeRemainingSeconds, expiredLock, syncAttemptWithServer]);

  // Trigger expiry sync immediately if mounted already at <= 0
  useEffect(() => {
    if (expiredLock) {
      void syncAttemptWithServer(true);
    }
  }, [expiredLock, syncAttemptWithServer]);

  // Sync timer & expiry status on window focus and visibilitychange
  useEffect(() => {
    const onFocus = () => {
      void syncAttemptWithServer(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncAttemptWithServer(false);
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [syncAttemptWithServer]);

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

        if (res.status === 409) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          if (errBody?.error === 'attempt_expired' || errBody?.error === 'attempt_not_in_progress') {
            setExpiredLock(true);
            void syncAttemptWithServer(true);
            return false;
          }
        }

        if (!res.ok) {
          setUnconfirmedPositions((prev) =>
            prev.includes(itemPosition) ? prev : [...prev, itemPosition].sort((a, b) => a - b)
          );
          return false;
        }

        const saved = (await res.json()) as SaveResponseResultDTO;
        markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, payload.sequenceRev);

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
    [attemptId, learnerId, syncAttemptWithServer]
  );

  const flushAllUnconfirmed = useCallback(async (): Promise<boolean> => {
    if (expiredLock) return false;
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
  }, [attemptId, expiredLock, learnerId, persistSingleResponse]);

  // Hydrate learner+attempt-scoped offline edits on mount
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
      if (!expiredLock && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        void flushAllUnconfirmed();
      }
    }
  }, [attemptId, expiredLock, flushAllUnconfirmed, items, learnerId]);

  useEffect(() => {
    const handleOnline = () => {
      if (!expiredLock && getUnconfirmedOfflineEntries(learnerId, attemptId).length > 0) {
        void flushAllUnconfirmed();
      }
      void syncAttemptWithServer(false);
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [attemptId, expiredLock, flushAllUnconfirmed, learnerId, syncAttemptWithServer]);

  // Close overflow menu on Escape / outside click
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
      if (expiredLock) return;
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
    [attemptId, expiredLock, learnerId, persistSingleResponse]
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

      navigateToResults(body.resultsUrl);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to submit Mock Exam');
    } finally {
      setSubmitBusy(false);
    }
  }, [attemptId, navigateToResults, submitBusy]);

  const handleRequestSubmit = async () => {
    if (submitBusy || flushBusy || expiredLock) return;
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
    if (submitBusy || expiredLock) return;
    await executeServerSubmit();
  };

  const handleConfirmAbandon = async () => {
    if (abandonBusy || expiredLock) return;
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

      if (res.status === 409 && body?.error === 'attempt_already_finalized') {
        setAbandonDialogOpen(false);
        void syncAttemptWithServer(true);
        return;
      }

      if (!res.ok || !body?.ok) {
        setAbandonError(body?.message || body?.error || 'Could not abandon attempt');
        return;
      }

      clearAttemptOfflineBuffer(learnerId, attemptId);
      router.push(body.returnUrl || initialAttempt.returnUrl || '/mocks');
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

  const filteredGroups = useMemo(() => {
    return scenarioGroups.map((group) => {
      const visible = group.items.filter((item) => {
        if (navFilter === 'unanswered') {
          return !responses[item.itemPosition]?.selectedOptionId;
        }
        if (navFilter === 'flagged') {
          return Boolean(responses[item.itemPosition]?.flagged);
        }
        return true;
      });
      const answeredInGroup = group.items.filter((item) =>
        Boolean(responses[item.itemPosition]?.selectedOptionId)
      ).length;
      return {
        ...group,
        visibleItems: visible,
        answeredInGroup,
      };
    });
  }, [navFilter, responses, scenarioGroups]);

  const totalMatchingNavItems = filteredGroups.reduce(
    (sum, g) => sum + g.visibleItems.length,
    0
  );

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

  const isUrgent = remainingSeconds <= 300;
  const isWarn = !isUrgent && remainingSeconds <= 900;
  const timerState: 'expired' | 'urgent' | 'warn' | 'normal' =
    expiredLock || remainingSeconds <= 0
      ? 'expired'
      : isUrgent
        ? 'urgent'
        : isWarn
          ? 'warn'
          : 'normal';
  const effectiveTimerHidden = timerHidden && !isUrgent && !expiredLock;

  const timerClass =
    timerState === 'expired' || timerState === 'urgent'
      ? 'border-bad bg-raised text-bad'
      : timerState === 'warn'
        ? 'border-warn bg-raised text-warn'
        : 'border-line bg-surface text-ink';

  const submitButtonLabel =
    unansweredCount > 0
      ? `Submit with ${unansweredCount} unanswered`
      : 'Submit Mock Exam';

  return (
    <div data-testid="mock-exam-runner" className="min-h-dvh bg-canvas text-ink">
      {/* Distraction-free Mock Runner Bar — strictly ZERO TopNav or Course links */}
      <header className="sticky top-0 z-30 h-14 border-b border-line bg-canvas">
        <div className="mx-auto flex h-full w-full max-w-7xl items-center justify-between gap-2 px-3 sm:px-6">
          <div className="min-w-0">
            <p className="truncate text-ui font-medium text-ink">{title}</p>
            <p className="truncate font-mono text-note text-ink-faint">
              Scenario {currentScenarioGroup?.scenarioNumber ?? 1} of {scenarioGroups.length} ·
              Unassisted
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            {/* Strict 120-Minute Server Timer + Hide toggle (auto-expands at <= 5:00) */}
            <div className="flex items-center gap-1.5">
              {effectiveTimerHidden ? (
                <span
                  data-testid="mock-timer-hidden-indicator"
                  className="rounded border border-line bg-surface px-2 py-1 font-mono text-note text-ink-muted"
                >
                  Timer hidden
                </span>
              ) : (
                <span
                  role={timerState === 'urgent' || timerState === 'expired' ? 'alert' : 'timer'}
                  aria-live={timerState === 'urgent' ? 'assertive' : 'off'}
                  data-testid="mock-timer-display"
                  data-timer-state={timerState}
                  className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-note font-semibold tabular-nums ${timerClass}`}
                >
                  <Clock aria-hidden="true" className="size-3.5 shrink-0" />
                  <span>{formatHms(remainingSeconds)}</span>
                </span>
              )}

              <button
                type="button"
                disabled={isUrgent || expiredLock}
                aria-label={effectiveTimerHidden ? 'Show timer' : 'Hide timer'}
                title={
                  isUrgent
                    ? 'Timer stays visible under 5 minutes remaining'
                    : effectiveTimerHidden
                      ? 'Show countdown timer'
                      : 'Hide countdown timer (auto-expands at 5:00)'
                }
                data-testid="mock-timer-toggle"
                onClick={() => {
                  if (!isUrgent && !expiredLock) {
                    setTimerHidden((prev) => !prev);
                  }
                }}
                className="inline-flex min-h-9 items-center gap-1 rounded-full border border-line px-2.5 py-1 text-note font-medium text-ink-muted hover:bg-raised hover:text-ink disabled:opacity-50"
              >
                {effectiveTimerHidden ? (
                  <>
                    <Eye aria-hidden="true" className="size-3.5" />
                    <span className="hidden sm:inline">Show timer</span>
                  </>
                ) : (
                  <>
                    <EyeOff aria-hidden="true" className="size-3.5" />
                    <span className="hidden sm:inline">Hide timer</span>
                  </>
                )}
              </button>
            </div>

            {saveStatusState === 'local_pending' ? (
              <button
                type="button"
                disabled={expiredLock}
                onClick={() => void flushAllUnconfirmed()}
                data-testid="save-status"
                className="font-mono text-note text-warn underline underline-offset-4"
              >
                Offline — saved locally · Retry
              </button>
            ) : (
              <span
                role="status"
                aria-live="polite"
                data-testid="save-status"
                className={`hidden font-mono text-note sm:inline ${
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
                    disabled={expiredLock}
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
                    disabled={expiredLock}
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

      {/* Auto-Expiry Lock Banner at 00:00 */}
      {expiredLock && (
        <div
          role="alert"
          data-testid="mock-expiry-lock-banner"
          className="border-b border-bad bg-raised px-4 py-3 text-center text-ui text-bad"
        >
          {expirySyncing
            ? 'Time expired (0:00:00). Locking inputs and finalizing your server-confirmed answers…'
            : 'Time expired (0:00:00). Redirecting to deterministic $0 Results…'}
        </div>
      )}

      {/* Mobile Sticky Scenario | Question Tabs (< lg / 390px) */}
      {mode === 'question' && (
        <div
          data-testid="mock-mobile-tabs"
          role="tablist"
          aria-label="Mock Exam view switcher"
          className="sticky top-14 z-20 flex border-b border-line bg-canvas px-4 lg:hidden"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'scenario'}
            aria-pressed={mobileTab === 'scenario'}
            data-testid="mock-mobile-tab-scenario"
            onClick={() => handleSelectMobileTab('scenario')}
            className="tab flex-1 text-center"
          >
            Scenario {currentScenarioGroup?.scenarioNumber ?? 1}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'question'}
            aria-pressed={mobileTab === 'question'}
            data-testid="mock-mobile-tab-question"
            onClick={() => handleSelectMobileTab('question')}
            className="tab flex-1 text-center"
          >
            Question {(currentItem?.itemPosition ?? 0) + 1}/{totalQuestions}
          </button>
        </div>
      )}

      {/* Active Question Mode: Desktop 5:7 Split (lg:grid-cols-12) & Mobile Tab Panes */}
      {mode === 'question' && currentItem && (
        <main className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6 lg:py-6">
          {/* Scenario Brief Pane — Desktop col-span-5 with independent scroll; Mobile Scenario tab with scroll preservation */}
          <section
            ref={scenarioPaneRef}
            aria-labelledby="scenario-brief-heading"
            data-testid="mock-scenario-pane"
            data-scenario-id={currentScenarioId}
            onScroll={(e) => {
              scenarioScrollByIdRef.current[currentScenarioId] = e.currentTarget.scrollTop;
            }}
            className={`panel max-h-[calc(100dvh-8.5rem)] overflow-y-auto p-5 sm:p-6 lg:sticky lg:top-20 lg:col-span-5 lg:block lg:max-h-[calc(100dvh-6.5rem)] ${
              mobileTab === 'scenario' ? 'block' : 'hidden'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
              <span className="font-mono text-note font-semibold text-accent">
                Scenario {currentScenarioGroup?.scenarioNumber ?? 1} of {scenarioGroups.length}
              </span>
              {currentScenarioGroup?.archetype && (
                <span className="rounded border border-line bg-raised px-2 py-0.5 font-mono text-note text-ink-muted">
                  Archetype {currentScenarioGroup.archetype}
                </span>
              )}
            </div>

            <h2
              id="scenario-brief-heading"
              className="mt-4 text-lead font-medium text-ink"
            >
              {currentScenarioGroup?.title ?? 'Enterprise Scenario'}
            </h2>

            {currentScenarioGroup?.bodyMarkdown && (
              <div className="mt-4 text-ui text-ink-muted">
                <PlainMarkdown text={currentScenarioGroup.bodyMarkdown} />
              </div>
            )}

            {currentScenarioGroup && currentScenarioGroup.artifacts.length > 0 && (
              <div className="mt-6 space-y-4 border-t border-line pt-5">
                <p className="font-mono text-note text-ink-faint">Scenario artifacts</p>
                {currentScenarioGroup.artifacts.map((art, idx) => {
                  const rendered = renderScenarioArtifact(art, idx);
                  if (!rendered) return null;
                  return (
                    <div key={idx} className="space-y-1.5">
                      <p className="font-mono text-note font-medium text-accent">
                        {rendered.title}
                      </p>
                      <pre className="code-block">
                        <code>{rendered.content}</code>
                      </pre>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Question + A-D + Scenario-Grouped Navigator Pane — Desktop col-span-7; Mobile Question tab */}
          <section
            ref={questionPaneRef}
            aria-label="Question workspace"
            data-testid="mock-question-pane"
            onScroll={(e) => {
              questionScrollRef.current = e.currentTarget.scrollTop;
            }}
            className={`max-h-[calc(100dvh-8.5rem)] overflow-y-auto lg:col-span-7 lg:block lg:max-h-none lg:overflow-visible ${
              mobileTab === 'question' ? 'block' : 'hidden'
            }`}
          >
            {/* Active Question Panel */}
            <section
              aria-labelledby="question-heading"
              data-testid="active-question-panel"
              className="panel p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-note text-accent tabular-nums">
                    Scenario {currentScenarioGroup?.scenarioNumber ?? 1} · Item{' '}
                    {withinScenarioIndex + 1} of {currentScenarioGroup?.items.length ?? 15}
                  </p>
                  <h1
                    id="question-heading"
                    data-testid="question-counter"
                    className="mt-1 font-display text-display text-ink"
                  >
                    Question {currentItem.itemPosition + 1} of {totalQuestions}
                  </h1>
                </div>

                <button
                  type="button"
                  disabled={expiredLock}
                  aria-pressed={currentResponse.flagged}
                  data-testid="flag-toggle-button"
                  onClick={() =>
                    applyLocalResponseMutation(
                      currentItem.itemPosition,
                      currentResponse.selectedOptionId,
                      !currentResponse.flagged
                    )
                  }
                  className={`inline-flex min-h-10 items-center gap-2 rounded-full border px-4 py-1.5 text-ui font-medium transition-colors disabled:opacity-50 ${
                    currentResponse.flagged
                      ? 'border-warn bg-raised text-warn'
                      : 'border-line text-ink-muted hover:border-ink-faint hover:text-ink'
                  }`}
                >
                  <Flag aria-hidden="true" className="size-4" />
                  <span>{currentResponse.flagged ? 'Flagged' : 'Flag for review'}</span>
                </button>
              </div>

              <div data-testid="question-stem" className="mt-5 text-body text-ink">
                <PlainMarkdown text={currentItem.stemMarkdown} />
              </div>

              <fieldset className="mt-6" disabled={expiredLock}>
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
                          disabled={expiredLock}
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
              <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={currentPosition === 0 || expiredLock}
                    data-testid="prev-question-button"
                    onClick={() => setCurrentPosition((p) => Math.max(0, p - 1))}
                    className="btn-secondary"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={currentPosition >= totalQuestions - 1 || expiredLock}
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
                  disabled={expiredLock}
                  data-testid="review-submit-button"
                  onClick={() => setMode('review')}
                  className="btn-primary"
                >
                  Review &amp; submit
                </button>
              </div>
            </section>

            {/* Scenario-Grouped Question Navigator */}
            <section
              aria-label="Question navigator"
              data-testid="question-navigator"
              className="panel mt-5 p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                <div
                  className="flex flex-wrap items-center gap-4"
                  role="tablist"
                  aria-label="Filter questions"
                >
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

              {totalMatchingNavItems === 0 ? (
                <p data-testid="nav-filter-empty" className="mt-3 text-note text-ink-faint">
                  No questions match this filter.
                </p>
              ) : (
                <div className="mt-4 space-y-4">
                  {filteredGroups.map((group) => {
                    if (group.visibleItems.length === 0) return null;
                    return (
                      <div
                        key={group.scenarioId}
                        data-testid={`nav-scenario-group-${group.scenarioId}`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="font-mono text-note font-medium text-ink-muted">
                            Scenario {group.scenarioNumber}: {group.title}
                          </p>
                          <span className="shrink-0 font-mono text-note text-ink-faint tabular-nums">
                            {group.answeredInGroup}/{group.items.length}
                          </span>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {group.visibleItems.map((item) => {
                            const resp = responses[item.itemPosition];
                            const isAnswered = Boolean(resp?.selectedOptionId);
                            const isFlagged = Boolean(resp?.flagged);
                            const isCurrent = item.itemPosition === currentPosition;
                            return (
                              <button
                                key={item.itemPosition}
                                type="button"
                                disabled={expiredLock}
                                data-testid={`nav-item-${item.itemPosition}`}
                                data-answered={isAnswered ? 'true' : 'false'}
                                data-flagged={isFlagged ? 'true' : 'false'}
                                aria-current={isCurrent ? 'step' : undefined}
                                onClick={() => {
                                  setCurrentPosition(item.itemPosition);
                                  setMode('question');
                                }}
                                className={`inline-flex min-h-9 min-w-9 items-center justify-center gap-0.5 rounded-lg border px-2 font-mono text-note font-medium tabular-nums transition-colors ${
                                  isCurrent
                                    ? 'border-accent bg-raised text-accent'
                                    : isAnswered
                                      ? 'border-line bg-raised text-ink hover:border-ink-faint'
                                      : 'border-line bg-canvas text-ink-muted hover:border-ink-faint hover:text-ink'
                                }`}
                              >
                                <span>{item.itemPosition + 1}</span>
                                {isFlagged && (
                                  <Flag aria-label="Flagged" className="size-3 text-warn" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </section>
        </main>
      )}

      {/* Review Before Submitting Screen */}
      {mode === 'review' && (
        <main className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-8 sm:py-10">
          <section
            aria-labelledby="review-heading"
            data-testid="review-before-submit"
          >
            <h1 id="review-heading" className="font-display text-display text-ink">
              Review before submitting
            </h1>
            <p className="mt-3 text-lead text-ink-muted">
              Check your progress across all four Scenarios before submitting. Blank questions are
              graded incorrect.
            </p>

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
                  changes buffered in this browser that have not reached the server yet. Retry
                  saving, or explicitly submit with only server-confirmed answers.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    disabled={flushBusy || submitBusy || expiredLock}
                    data-testid="flush-retry-save"
                    onClick={() => void flushAllUnconfirmed()}
                    className="btn-secondary"
                  >
                    {flushBusy ? 'Retrying save…' : 'Retry save'}
                  </button>
                  <button
                    type="button"
                    disabled={flushBusy || submitBusy || expiredLock}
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
                className="panel mt-6 border-bad p-4 text-ui text-bad"
              >
                {submitError}
              </div>
            )}

            <div className="mt-6 space-y-4">
              {scenarioGroups.map((group) => (
                <div key={group.scenarioId} className="panel p-4">
                  <p className="font-mono text-note font-medium text-ink-muted">
                    Scenario {group.scenarioNumber}: {group.title}
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {group.items.map((item) => {
                      const resp = responses[item.itemPosition];
                      const isAnswered = Boolean(resp?.selectedOptionId);
                      const isFlagged = Boolean(resp?.flagged);
                      return (
                        <button
                          key={item.itemPosition}
                          type="button"
                          disabled={expiredLock}
                          data-testid={`review-jump-${item.itemPosition}`}
                          onClick={() => {
                            setCurrentPosition(item.itemPosition);
                            setMode('question');
                          }}
                          className={`inline-flex min-h-9 min-w-9 items-center justify-center gap-0.5 rounded-lg border px-2 font-mono text-note font-medium tabular-nums ${
                            isAnswered
                              ? 'border-line bg-raised text-ink hover:border-ink-faint'
                              : 'border-warn bg-canvas text-warn hover:bg-raised'
                          }`}
                        >
                          <span>{item.itemPosition + 1}</span>
                          {isFlagged && (
                            <Flag aria-label="Flagged" className="size-3 text-warn" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
              <button
                type="button"
                disabled={submitBusy || flushBusy || expiredLock}
                data-testid="confirm-submit-button"
                onClick={() => void handleRequestSubmit()}
                className="btn-primary btn-lg"
              >
                {submitBusy ? 'Submitting…' : submitButtonLabel}
              </button>
              <button
                type="button"
                disabled={submitBusy || expiredLock}
                data-testid="back-to-questions-button"
                onClick={() => setMode('question')}
                className="btn-quiet"
              >
                Back to questions
              </button>
            </div>
          </section>
        </main>
      )}

      {/* Explicit Abandon Confirmation Modal */}
      {abandonDialogOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="abandon-dialog-title"
          data-testid="runner-abandon-dialog"
          className="fixed inset-0 z-50 grid place-items-center bg-canvas/85 p-4"
        >
          <div className="panel w-full max-w-md border-warn p-6">
            <h2 id="abandon-dialog-title" className="text-body font-medium text-ink">
              Abandon this Mock Exam?
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              Abandoning ends this attempt immediately, releases the Tutor lock, and records zero
              answer keys, rationales, Mock Exam scores, history entries, or review suggestions.
            </p>
            {abandonError && (
              <p role="alert" className="mt-3 text-note text-bad">
                {abandonError}
              </p>
            )}
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <button
                type="button"
                disabled={abandonBusy || expiredLock}
                data-testid="runner-abandon-confirm"
                onClick={() => void handleConfirmAbandon()}
                className="btn-secondary text-bad"
              >
                {abandonBusy ? 'Abandoning…' : 'Confirm abandon attempt'}
              </button>
              <button
                type="button"
                disabled={abandonBusy}
                data-testid="runner-abandon-cancel"
                onClick={() => {
                  setAbandonDialogOpen(false);
                  setAbandonError(null);
                }}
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
