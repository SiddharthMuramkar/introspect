'use client';

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Clock, Ellipsis, Eye, EyeOff, Flag } from 'lucide-react';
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
import {
  formatScenarioHeading,
  stripScenarioPrefix,
} from '@/lib/assessments/scenario-labels';
import type {
  ActiveAttemptDetailDTO,
  AttemptItemDTO,
  AttemptResponseStateDTO,
  AttemptScenarioDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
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
} from '@/components/assessments/runner-sync';

const VERIFY_TIMEOUT_MS = 5_000;

export interface MockExamRunnerProps {
  initialAttempt: ActiveAttemptDetailDTO;
}

type NavFilter = 'all' | 'unanswered' | 'flagged';
type RunnerMode = 'question' | 'review';
type MobileTab = 'scenario' | 'question';

interface ScenarioGroup {
  scenarioId: string;
  scenarioNumber: number;
  title: string;
  archetype: string;
  bodyMarkdown: string;
  artifacts: Array<Record<string, unknown>>;
  items: AttemptItemDTO[];
}

const EXPIRY_RETRY_SCHEDULE_MS = [2_000, 5_000, 10_000, 15_000] as const;
const MAX_RETRY_AFTER_MS = 30_000;
const TIMER_ANNOUNCE_THRESHOLDS: ReadonlyArray<{ seconds: number; message: string }> = [
  { seconds: 900, message: '15 minutes remaining.' },
  { seconds: 300, message: '5 minutes remaining. Timer is now visible.' },
  { seconds: 60, message: '1 minute remaining.' },
];

export function computeExpiryRetryDelayMs(
  attemptIndex: number,
  retryAfterHeader?: string | null
): number {
  if (retryAfterHeader) {
    const trimmed = retryAfterHeader.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsedSeconds = Number.parseFloat(trimmed);
      if (Number.isFinite(parsedSeconds) && parsedSeconds > 0) {
        return Math.min(MAX_RETRY_AFTER_MS, Math.max(1_000, Math.round(parsedSeconds * 1000)));
      }
    }
  }

  const safeIndex = Math.max(0, Math.min(attemptIndex, EXPIRY_RETRY_SCHEDULE_MS.length - 1));
  return EXPIRY_RETRY_SCHEDULE_MS[safeIndex];
}

export function resolveTimerThresholdAnnouncement(
  remainingSeconds: number,
  announcedThresholds: Set<number>
): string | null {
  if (remainingSeconds <= 0) return null;

  let chosenMessage: string | null = null;
  for (const threshold of TIMER_ANNOUNCE_THRESHOLDS) {
    if (remainingSeconds <= threshold.seconds && !announcedThresholds.has(threshold.seconds)) {
      announcedThresholds.add(threshold.seconds);
      chosenMessage = threshold.message;
    }
  }
  return chosenMessage;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof err === 'object' &&
      err !== null &&
      'name' in err &&
      (err as { name?: unknown }).name === 'AbortError')
  );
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

function computeRemainingFromClock(expiresAtMs: number, serverOffsetMs: number): number {
  const serverNowMs = Date.now() + serverOffsetMs;
  const diffMs = expiresAtMs - serverNowMs;
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / 1000);
}

function renderScenarioArtifact(
  artifact: Record<string, unknown>,
  index: number
): { title: string; content: string; kind: string | null } | null {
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
  const rawKind =
    typeof artifact.kind === 'string'
      ? artifact.kind
      : typeof artifact.format === 'string'
        ? artifact.format
        : null;
  const kind = rawKind ? rawKind.trim().toLowerCase() : null;
  return { title, content: rawContent, kind };
}

export interface MockExamTimerProps {
  expiresAtMs: number;
  serverOffsetMs: number;
  expiredLock: boolean;
  isVerifying?: boolean;
  onExpired: () => void;
}

/**
 * Isolated self-contained countdown timer for the timed mock exam header.
 * Owns 1-second tick state, Hide/Show toggle, <= 5:00 auto-expand, and
 * single-fire polite threshold announcements so per-second ticks never
 * re-render the scenario brief, stem, options, or 60-item navigator.
 */
function MockExamTimerImpl({
  expiresAtMs,
  serverOffsetMs,
  expiredLock,
  isVerifying = false,
  onExpired,
}: MockExamTimerProps) {
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() =>
    computeRemainingFromClock(expiresAtMs, serverOffsetMs)
  );
  const [timerHidden, setTimerHidden] = useState<boolean>(false);
  const [announcement, setAnnouncement] = useState<string>('');

  const notifiedExpiredRef = useRef<boolean>(expiredLock);
  const [announcedThresholds] = useState<Set<number>>(
    () =>
      new Set(
        TIMER_ANNOUNCE_THRESHOLDS.filter((t) => remainingSeconds <= t.seconds).map(
          (t) => t.seconds
        )
      )
  );

  useEffect(() => {
    if (expiredLock) {
      notifiedExpiredRef.current = true;
      setRemainingSeconds(0);
      setTimerHidden(false);
      return;
    }

    if (isVerifying) {
      return;
    }

    const tick = () => {
      const rem = computeRemainingFromClock(expiresAtMs, serverOffsetMs);
      setRemainingSeconds(rem);

      // Mandatory auto-expand at <= 5:00
      if (rem <= 300) {
        setTimerHidden(false);
      }

      const nextAnnouncement = resolveTimerThresholdAnnouncement(rem, announcedThresholds);
      if (nextAnnouncement) {
        setAnnouncement(nextAnnouncement);
      }

      if (rem <= 0) {
        if (!notifiedExpiredRef.current) {
          notifiedExpiredRef.current = true;
          onExpired();
        }
      } else {
        notifiedExpiredRef.current = false;
      }
    };

    tick();
    const intervalId = setInterval(tick, 500);
    return () => clearInterval(intervalId);
  }, [expiresAtMs, serverOffsetMs, expiredLock, isVerifying, onExpired, announcedThresholds]);

  const waitingForServer = isVerifying && !expiredLock;
  const effectiveRemaining = expiredLock ? 0 : remainingSeconds;
  const isUrgent = !waitingForServer && effectiveRemaining <= 300;
  const isWarn = !waitingForServer && !isUrgent && effectiveRemaining <= 900;
  const timerState: 'waiting' | 'expired' | 'urgent' | 'warn' | 'normal' =
    waitingForServer
      ? 'waiting'
      : expiredLock || effectiveRemaining <= 0
        ? 'expired'
        : isUrgent
          ? 'urgent'
          : isWarn
            ? 'warn'
            : 'normal';
  const effectiveTimerHidden = timerHidden && !isUrgent && !expiredLock && !waitingForServer;

  const timerClass =
    timerState === 'waiting'
      ? 'border-line bg-surface text-ink-muted'
      : timerState === 'expired' || timerState === 'urgent'
        ? 'border-bad bg-raised text-bad'
        : timerState === 'warn'
          ? 'border-warn bg-raised text-warn'
          : 'border-line bg-surface text-ink';

  return (
    <div className="flex items-center gap-1.5">
      {effectiveTimerHidden ? (
        <span data-testid="mock-timer-hidden-indicator" className="tag bg-surface py-1">
          Timer hidden
        </span>
      ) : (
        <span
          role="timer"
          aria-live="off"
          data-testid="mock-timer-display"
          data-timer-state={timerState}
          className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-note font-semibold tabular-nums ${timerClass}`}
        >
          <Clock aria-hidden="true" className="size-3.5 shrink-0" />
          {waitingForServer ? (
            <span className="inline-grid text-center after:invisible after:col-start-1 after:row-start-1 after:h-0 after:overflow-hidden after:content-['0:00:00']">
              <span className="col-start-1 row-start-1">-:--:--</span>
            </span>
          ) : (
            <span>{formatHms(effectiveRemaining)}</span>
          )}
        </span>
      )}

      <button
        type="button"
        disabled={isUrgent || expiredLock || waitingForServer}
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
          if (!isUrgent && !expiredLock && !waitingForServer) {
            setTimerHidden((prev) => !prev);
          }
        }}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full border border-line px-2.5 py-1 text-note font-medium text-ink-muted hover:bg-raised hover:text-ink disabled:opacity-50"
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

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="mock-timer-announcement"
        className="sr-only"
      >
        {announcement}
      </div>
    </div>
  );
}

export const MockExamTimer = React.memo(MockExamTimerImpl);

/**
 * Plain distraction-free 60-item / 4-Scenario timed mock exam runner.
 * STRICTLY ZERO TopNav, ZERO Course links, ZERO A2UI runtime imports, and ZERO answer keys.
 *
 * - Preserves Scenario order (1..4) and within-Scenario item order (1..15) while displaying
 *   persisted shuffled A–D options mapped to opaque `option_id`s.
 * - Desktop (`>= lg`): `5:7` split (`lg:grid-cols-12`, Scenario `col-span-5` with independent
 *   scroll, Question + A–D + Navigator `col-span-7`).
 * - Mobile (`< lg`, e.g. `390px`): sticky **Scenario | Question** tabs preserving scroll
 *   position per Scenario across all 15 items.
 * - Strict 120-minute server countdown synced on load, focus, and visibilitychange, warning at
 *   `<= 15:00`, urgent visual alert at `<= 5:00`, Hide timer toggle auto-expanding at `<= 5:00`,
 *   and automatic input lock + server expiry finalization at `00:00`.
 */
export function MockExamRunner({ initialAttempt }: MockExamRunnerProps) {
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
  const [mobileTab, setMobileTab] = useState<MobileTab>('question');
  const [isDesktopSplit, setIsDesktopSplit] = useState<boolean>(false);
  const [questionScrollResetKey, setQuestionScrollResetKey] = useState<number>(0);
  const [questionAnnouncement, setQuestionAnnouncement] = useState<string>('');

  useLayoutEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktopSplit(mql.matches);
    update();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', update);
      return () => mql.removeEventListener('change', update);
    }
    mql.addListener(update);
    return () => mql.removeListener(update);
  }, []);

  // Strict server-synced deadline parameters (passed into isolated <MockExamTimer>)
  const initialExpiresMs = initialAttempt.expiresAt
    ? Date.parse(initialAttempt.expiresAt)
    : Date.now() + 7200 * 1000;
  const initialServerOffsetMs =
    initialAttempt.serverNow && Number.isFinite(Date.parse(initialAttempt.serverNow))
      ? Date.parse(initialAttempt.serverNow) - Date.now()
      : 0;
  const safeInitialExpiresMs = Number.isFinite(initialExpiresMs)
    ? initialExpiresMs
    : Date.now() + 7200 * 1000;

  const [timerClock, setTimerClock] = useState<{
    expiresAtMs: number;
    serverOffsetMs: number;
  }>({
    expiresAtMs: safeInitialExpiresMs,
    serverOffsetMs: initialServerOffsetMs,
  });

  const expiresAtMsRef = useRef<number>(safeInitialExpiresMs);
  const serverOffsetMsRef = useRef<number>(initialServerOffsetMs);

  const computeRemainingSeconds = useCallback((): number => {
    return computeRemainingFromClock(expiresAtMsRef.current, serverOffsetMsRef.current);
  }, []);

  const [expiredLock, setExpiredLock] = useState<boolean>(
    () => computeRemainingFromClock(safeInitialExpiresMs, initialServerOffsetMs) <= 0
  );
  const [expirySyncing, setExpirySyncing] = useState<boolean>(false);
  const [expirySyncError, setExpirySyncError] = useState<string | null>(null);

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
  const scenarioTabRef = useRef<HTMLButtonElement | null>(null);
  const questionTabRef = useRef<HTMLButtonElement | null>(null);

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
  const expiryRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expiryAbortRef = useRef<AbortController | null>(null);
  const expirySyncInFlightRef = useRef<boolean>(false);
  const expiryRetryAttemptRef = useRef<number>(0);

  // Per-tab scroll preservation refs (Scenario scroll preserved per scenarioId across all 15 items)
  const scenarioPaneRef = useRef<HTMLElement | null>(null);
  const questionPaneRef = useRef<HTMLElement | null>(null);
  const questionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingQuestionFocusRef = useRef<boolean>(false);
  const pendingMobileTabScrollRef = useRef<boolean>(false);
  const suppressScenarioScrollSaveRef = useRef<boolean>(false);
  const scenarioScrollByIdRef = useRef<Record<string, number>>({});
  const scenarioWindowScrollByIdRef = useRef<Record<string, number>>({});
  const questionScrollRef = useRef<number>(0);
  const questionWindowScrollRef = useRef<number>(0);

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

  const totalQuestions = items.length;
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

  const saveCurrentScenarioScroll = useCallback(() => {
    if (scenarioPaneRef.current && (isDesktopSplit || mobileTab === 'scenario')) {
      scenarioScrollByIdRef.current[currentScenarioId] = scenarioPaneRef.current.scrollTop;
    }
  }, [currentScenarioId, isDesktopSplit, mobileTab]);

  // Restore saved scroll position synchronously whenever switching Scenario, mobile tabs, or returning from Review.
  // An unvisited Scenario always opens at its title (scrollTop = 0); returning to a visited Scenario restores its scrollTop.
  useLayoutEffect(() => {
    if (mode !== 'question') return;
    const shouldRestoreMobileWindow = pendingMobileTabScrollRef.current;
    pendingMobileTabScrollRef.current = false;

    if (scenarioPaneRef.current && (isDesktopSplit || mobileTab === 'scenario')) {
      const targetScroll = scenarioScrollByIdRef.current[currentScenarioId] ?? 0;
      suppressScenarioScrollSaveRef.current = true;
      scenarioPaneRef.current.scrollTop = targetScroll;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          suppressScenarioScrollSaveRef.current = false;
        });
      } else {
        suppressScenarioScrollSaveRef.current = false;
      }
    }

    if (mobileTab === 'scenario') {
      if (
        shouldRestoreMobileWindow &&
        !isDesktopSplit &&
        typeof window !== 'undefined' &&
        typeof window.scrollTo === 'function'
      ) {
        window.scrollTo({
          top: scenarioWindowScrollByIdRef.current[currentScenarioId] ?? 0,
          behavior: 'auto',
        });
      }
    } else if (mobileTab === 'question') {
      if (questionPaneRef.current) {
        questionPaneRef.current.scrollTop = questionScrollRef.current;
      }
      if (
        shouldRestoreMobileWindow &&
        !isDesktopSplit &&
        typeof window !== 'undefined' &&
        typeof window.scrollTo === 'function'
      ) {
        window.scrollTo({
          top: questionWindowScrollRef.current,
          behavior: 'auto',
        });
      }
    }
  }, [mode, mobileTab, currentScenarioId, questionScrollResetKey, isDesktopSplit]);

  // On question navigation, scroll back to top of the question and move keyboard focus to the heading
  useEffect(() => {
    if (mode !== 'question' || !pendingQuestionFocusRef.current) return;
    pendingQuestionFocusRef.current = false;
    if (questionPaneRef.current) {
      if (typeof questionPaneRef.current.scrollTo === 'function') {
        questionPaneRef.current.scrollTo({ top: 0, behavior: 'auto' });
      } else {
        questionPaneRef.current.scrollTop = 0;
      }
    }
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    if (typeof questionHeadingRef.current?.focus === 'function') {
      questionHeadingRef.current.focus({ preventScroll: true });
    }
  }, [currentPosition, mode, questionScrollResetKey]);

  const handleSelectMobileTab = useCallback(
    (nextTab: MobileTab) => {
      if (nextTab === mobileTab) return;
      const currentWindowY =
        typeof window !== 'undefined' && typeof window.scrollY === 'number'
          ? window.scrollY
          : 0;
      if (mobileTab === 'scenario') {
        if (scenarioPaneRef.current) {
          scenarioScrollByIdRef.current[currentScenarioId] = scenarioPaneRef.current.scrollTop;
        }
        if (!isDesktopSplit) {
          scenarioWindowScrollByIdRef.current[currentScenarioId] = currentWindowY;
        }
      } else if (mobileTab === 'question') {
        if (questionPaneRef.current) {
          questionScrollRef.current = questionPaneRef.current.scrollTop;
        }
        if (!isDesktopSplit) {
          questionWindowScrollRef.current = currentWindowY;
        }
      }
      pendingMobileTabScrollRef.current = true;
      setMobileTab(nextTab);
    },
    [mobileTab, currentScenarioId, isDesktopSplit]
  );

  const handleMobileTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      let next: MobileTab | null = null;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        next = mobileTab === 'scenario' ? 'question' : 'scenario';
      } else if (e.key === 'Home') {
        next = 'scenario';
      } else if (e.key === 'End') {
        next = 'question';
      }
      if (!next) return;
      e.preventDefault();
      handleSelectMobileTab(next);
      (next === 'scenario' ? scenarioTabRef : questionTabRef).current?.focus();
    },
    [handleSelectMobileTab, mobileTab]
  );

  const openReviewScreen = useCallback(() => {
    if (modeRef.current === 'review') return;
    saveCurrentScenarioScroll();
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
  }, [attemptId, learnerId, saveCurrentScenarioScroll]);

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

  // Jump to any question from review, navigator, or prev/next:
  // always switches to Question mode + mobile Question tab and scrolls Question pane to top,
  // while preserving Scenario scroll position in scenarioScrollByIdRef.
  const jumpToQuestion = useCallback(
    (nextPos: number) => {
      const clamped = Math.max(0, Math.min(Math.max(0, totalQuestions - 1), nextPos));
      const targetItem = items[clamped];
      const questionNum = (targetItem?.itemPosition ?? clamped) + 1;
      saveCurrentScenarioScroll();
      questionScrollRef.current = 0;
      questionWindowScrollRef.current = 0;
      pendingQuestionFocusRef.current = true;
      hasLocalPositionRef.current = true;
      if (questionPaneRef.current) {
        questionPaneRef.current.scrollTop = 0;
      }
      setCurrentPosition(clamped);
      currentPositionRef.current = clamped;
      setMobileTab('question');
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
    [attemptId, closeReviewToQuestion, items, learnerId, saveCurrentScenarioScroll, totalQuestions]
  );

  const clearExpiryRetryTimer = useCallback(() => {
    if (expiryRetryTimeoutRef.current !== null) {
      clearTimeout(expiryRetryTimeoutRef.current);
      expiryRetryTimeoutRef.current = null;
    }
  }, []);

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
      clearExpiryRetryTimer();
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
    [
      attemptId,
      clearExpiryRetryTimer,
      clearPendingReplaceTimer,
      clearVerifyTimers,
      learnerId,
      router,
    ]
  );

  const navigateToResults = useCallback(
    (resultsUrl?: string) => {
      replaceOutOfAttempt(resultsUrl || `/attempts/${encodeURIComponent(attemptId)}/results`);
    },
    [attemptId, replaceOutOfAttempt]
  );

  const resultsPath = `/attempts/${encodeURIComponent(attemptId)}/results`;
  const signInAttemptHref = `/sign-in?returnTo=${encodeURIComponent(`/attempts/${attemptId}`)}`;
  const signInResultsHref = `/sign-in?returnTo=${encodeURIComponent(resultsPath)}`;

  const syncAttemptRef = useRef<
    (triggeredByExpiry?: boolean, options?: { blocking?: boolean }) => Promise<void>
  >(async () => {});

  const scheduleExpiryRetry = useCallback(
    (delayMs: number) => {
      clearExpiryRetryTimer();
      if (!isMountedRef.current || redirectedRef.current) return;
      expiryRetryTimeoutRef.current = setTimeout(() => {
        expiryRetryTimeoutRef.current = null;
        if (!isMountedRef.current || redirectedRef.current) return;
        void syncAttemptRef.current(true);
      }, delayMs);
    },
    [clearExpiryRetryTimer]
  );

  const syncAttemptWithServer = useCallback(
    async (triggeredByExpiry = false, options?: { blocking?: boolean }) => {
      const blocking = Boolean(options?.blocking) && !triggeredByExpiry;
      if (!isMountedRef.current || redirectedRef.current) return;

      let verifyToken = verifyTokenRef.current;
      let verifyController: AbortController | null = null;

      if (blocking) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          clearVerifyTimers();
          setIsVerifying(false);
          return;
        }
        clearVerifyTimers();
        verifyToken = verifyTokenRef.current + 1;
        verifyTokenRef.current = verifyToken;
        verifyController = new AbortController();
        verifyAbortRef.current = verifyController;
        setIsVerifying(true);
        verifyTimeoutRef.current = setTimeout(() => {
          verifyTimeoutRef.current = null;
          if (verifyAbortRef.current === verifyController) {
            verifyAbortRef.current = null;
          }
          verifyController?.abort();
          if (
            isMountedRef.current &&
            verifyTokenRef.current === verifyToken &&
            !redirectedRef.current
          ) {
            setIsVerifying(false);
          }
        }, VERIFY_TIMEOUT_MS);
      }

      const unlockVerifyIfCurrent = () => {
        if (!blocking) return;
        if (verifyTimeoutRef.current !== null && verifyTokenRef.current === verifyToken) {
          clearTimeout(verifyTimeoutRef.current);
          verifyTimeoutRef.current = null;
        }
        if (
          isMountedRef.current &&
          verifyTokenRef.current === verifyToken &&
          !redirectedRef.current
        ) {
          setIsVerifying(false);
        }
      };

      if (triggeredByExpiry) {
        if (expirySyncInFlightRef.current) return;
        expirySyncInFlightRef.current = true;
        clearExpiryRetryTimer();
        setExpirySyncing(true);
      }

      let signal: AbortSignal;
      if (verifyController) {
        signal = verifyController.signal;
      } else {
        let abortController = expiryAbortRef.current;
        if (!abortController || abortController.signal.aborted) {
          abortController = new AbortController();
          expiryAbortRef.current = abortController;
        }
        signal = abortController.signal;
      }

      try {
        const res = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          signal,
        });

        if (!isMountedRef.current || signal.aborted) return;

        if (res.status === 401) {
          setSessionExpired(true);
          if (triggeredByExpiry) {
            setExpirySyncError('Your session expired. Sign in to open your results.');
            if (!redirectedRef.current) {
              redirectedRef.current = true;
              clearExpiryRetryTimer();
              router.push(signInResultsHref);
            }
          } else {
            unlockVerifyIfCurrent();
          }
          return;
        }

        if (!res.ok) {
          if (triggeredByExpiry) {
            const errBody = await res.json().catch(() => null);
            if (!isMountedRef.current || signal.aborted) return;
            if (res.status === 429 || res.status >= 500) {
              setExpirySyncError(
                extractClientErrorMessage(
                  errBody,
                  'Could not reach the server to open your results yet. Retrying automatically…',
                  res.status
                )
              );
              const delayMs = computeExpiryRetryDelayMs(
                expiryRetryAttemptRef.current,
                res.headers.get('retry-after')
              );
              expiryRetryAttemptRef.current += 1;
              scheduleExpiryRetry(delayMs);
            } else {
              setExpirySyncError(
                extractClientErrorMessage(
                  errBody,
                  'Could not open your results automatically.',
                  res.status
                )
              );
            }
          } else {
            unlockVerifyIfCurrent();
          }
          return;
        }

        const fresh = (await res.json()) as ActiveAttemptDetailDTO;
        if (!isMountedRef.current || signal.aborted) return;

        setSessionExpired(false);
        setExpirySyncError(null);
        expiryRetryAttemptRef.current = 0;

        if (fresh.status === 'expired' || fresh.status === 'submitted') {
          setExpiredLock(true);
          navigateToResults(fresh.resultsUrl);
          return;
        }

        if (fresh.status === 'abandoned') {
          replaceOutOfAttempt(
            fresh.returnUrl || `/mocks/${encodeURIComponent(initialAttempt.formId)}`
          );
          return;
        }

        // Merge authoritative server responses across tabs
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

        let nextExpiresAtMs = expiresAtMsRef.current;
        let nextServerOffsetMs = serverOffsetMsRef.current;
        if (fresh.expiresAt && Number.isFinite(Date.parse(fresh.expiresAt))) {
          nextExpiresAtMs = Date.parse(fresh.expiresAt);
          expiresAtMsRef.current = nextExpiresAtMs;
        }
        if (fresh.serverNow && Number.isFinite(Date.parse(fresh.serverNow))) {
          nextServerOffsetMs = Date.parse(fresh.serverNow) - Date.now();
          serverOffsetMsRef.current = nextServerOffsetMs;
        }
        setTimerClock({ expiresAtMs: nextExpiresAtMs, serverOffsetMs: nextServerOffsetMs });
        writeAttemptLocalState(learnerId, attemptId, {
          expiresAtMs: nextExpiresAtMs,
          serverOffsetMs: nextServerOffsetMs,
        });

        const nextRem = computeRemainingSeconds();
        if (nextRem <= 0) {
          setExpiredLock(true);
          // Server still had a tiny positive clock delta; retry shortly until server expires
          scheduleExpiryRetry(400);
        } else {
          if (triggeredByExpiry) {
            // Server had more time remaining than stale local clock; keep unlocked
            setExpiredLock(false);
          }
          unlockVerifyIfCurrent();
        }
      } catch (err) {
        if (!isMountedRef.current || signal.aborted || isAbortError(err)) {
          return;
        }
        if (triggeredByExpiry) {
          setExpirySyncError(
            'Could not reach the server to open your results yet. Retrying automatically…'
          );
          const delayMs = computeExpiryRetryDelayMs(expiryRetryAttemptRef.current, null);
          expiryRetryAttemptRef.current += 1;
          scheduleExpiryRetry(delayMs);
        } else {
          unlockVerifyIfCurrent();
        }
      } finally {
        if (triggeredByExpiry && !signal.aborted) {
          expirySyncInFlightRef.current = false;
          if (isMountedRef.current) {
            setExpirySyncing(false);
          }
        }
      }
    },
    [
      attemptId,
      clearExpiryRetryTimer,
      clearVerifyTimers,
      computeRemainingSeconds,
      initialAttempt.formId,
      learnerId,
      navigateToResults,
      replaceOutOfAttempt,
      router,
      scheduleExpiryRetry,
      signInResultsHref,
    ]
  );
  syncAttemptRef.current = syncAttemptWithServer;

  // StrictMode-safe mount/unmount lifecycle (runs before hydrate/verify useLayoutEffect)
  useLayoutEffect(() => {
    isMountedRef.current = true;
    expiryAbortRef.current = new AbortController();
    return () => {
      isMountedRef.current = false;
      expiryAbortRef.current?.abort();
      expiryAbortRef.current = null;
      expirySyncInFlightRef.current = false;
      clearExpiryRetryTimer();
      clearVerifyTimers();
      clearPendingReplaceTimer();
    };
  }, [clearExpiryRetryTimer, clearPendingReplaceTimer, clearVerifyTimers]);

  // Single authoritative expiry-sync trigger whenever expiredLock is active
  useEffect(() => {
    if (expiredLock) {
      void syncAttemptWithServer(true);
    }
  }, [expiredLock, syncAttemptWithServer]);

  const handleTimerExpired = useCallback(() => {
    setExpiredLock(true);
  }, []);

  // Sync timer, responses, & expiry status on window focus and visibilitychange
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
          if (errBody?.error === 'attempt_expired' || errBody?.error === 'attempt_not_in_progress') {
            setUnconfirmedPositions((prev) => prev.filter((pos) => pos !== itemPosition));
            setExpiredLock(true);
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
    [attemptId, learnerId]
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

  const flushAllUnconfirmedRef = useRef(flushAllUnconfirmed);
  flushAllUnconfirmedRef.current = flushAllUnconfirmed;
  const hydrateFromDeviceStorageRef = useRef(hydrateFromDeviceStorage);
  hydrateFromDeviceStorageRef.current = hydrateFromDeviceStorage;
  const itemsLengthRef = useRef(items.length);
  itemsLengthRef.current = items.length;
  const expiredLockRef = useRef(expiredLock);
  expiredLockRef.current = expiredLock;

  // Synchronously hydrate device answers, saved position/review mode, and server clock before first paint
  // on Back/Forward/Resume/Reload so "0/60 answered" never flashes and stale clocks never show.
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

      if (savedState.expiresAtMs !== null && savedState.serverOffsetMs !== null) {
        expiresAtMsRef.current = savedState.expiresAtMs;
        serverOffsetMsRef.current = savedState.serverOffsetMs;
        setTimerClock({
          expiresAtMs: savedState.expiresAtMs,
          serverOffsetMs: savedState.serverOffsetMs,
        });
      }
    } else {
      if (reviewHashActive) {
        setMode('review');
        modeRef.current = 'review';
      }
      writeAttemptLocalState(learnerId, attemptId, {
        currentPosition: currentPositionRef.current,
        mode: reviewHashActive ? 'review' : 'question',
        expiresAtMs: expiresAtMsRef.current,
        serverOffsetMs: serverOffsetMsRef.current,
      });
    }

    if (!expiredLockRef.current && !isFreshStartRef.current) {
      void syncAttemptRef.current(false, { blocking: true });
    }

    if (
      hasPendingOffline &&
      !expiredLockRef.current &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    ) {
      void flushAllUnconfirmedRef.current();
    }
  }, [attemptId, learnerId]);

  // Re-verify with blocking lock on bfcache restore (`pageshow` with persisted === true)
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      hydrateFromDeviceStorage();
      if (!expiredLock && !redirectedRef.current) {
        void syncAttemptWithServer(false, { blocking: true });
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [expiredLock, hydrateFromDeviceStorage, syncAttemptWithServer]);

  useEffect(() => {
    const handleOnline = () => {
      if (!expiredLock && getUnconfirmedOfflineEntries(learnerId, attemptId).length > 0) {
        void flushAllUnconfirmed();
      }
      void syncAttemptWithServer(false);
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
  }, [
    attemptId,
    clearVerifyTimers,
    expiredLock,
    flushAllUnconfirmed,
    learnerId,
    syncAttemptWithServer,
  ]);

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
      if (nextMode === 'review' && modeRef.current === 'question') {
        saveCurrentScenarioScroll();
      }
      setMode(nextMode);
      modeRef.current = nextMode;
      writeAttemptLocalState(learnerId, attemptId, {
        currentPosition: currentPositionRef.current,
        mode: nextMode,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [attemptId, clearPendingReplaceTimer, learnerId, router, saveCurrentScenarioScroll]);

  // Close overflow popover on Escape / outside click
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
      if (expiredLock || isVerifyingRef.current) return;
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
      setSubmitError(err instanceof Error ? err.message : 'Unable to submit mock exam');
    } finally {
      if (!didNavigate) {
        setSubmitBusy(false);
      }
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
        void syncAttemptWithServer(true);
        return;
      }

      if (!res.ok || !body?.ok) {
        setAbandonError(
          extractClientErrorMessage(body, 'Could not abandon attempt', res.status)
        );
        return;
      }

      didNavigate = true;
      replaceOutOfAttempt(body.returnUrl || initialAttempt.returnUrl || '/mocks');
    } catch (err) {
      setAbandonError(err instanceof Error ? err.message : 'Unable to abandon attempt');
    } finally {
      if (!didNavigate) {
        setAbandonBusy(false);
      }
    }
  };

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

  const isInteractionDisabled = expiredLock || isVerifying;
  const submitButtonLabel =
    unansweredCount > 0
      ? `Submit with ${unansweredCount} unanswered`
      : 'Submit mock exam';
  const isNextDisabled = currentPosition >= totalQuestions - 1 || expiredLock;

  return (
    <div data-testid="mock-exam-runner" className="min-h-dvh bg-canvas text-ink">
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
        {/* Single sticky header container prevents header/sub-bar growth from overlapping mobile tabs */}
        <div className="sticky top-0 z-30 bg-canvas">
          {/* Distraction-free Mock Runner Bar — strictly ZERO TopNav or Course links */}
          <header className="min-h-14 border-b border-line bg-canvas py-1.5">
            <div className="mx-auto flex min-h-11 w-full max-w-7xl items-center justify-between gap-2 px-4 sm:px-6">
              <div className="min-w-0">
                <h1 className="truncate text-ui font-medium text-ink">{title}</h1>
                <p className="truncate text-note text-ink-faint tabular-nums">
                  Scenario {currentScenarioGroup?.scenarioNumber ?? 1} of {scenarioGroups.length} ·
                  Without the Tutor
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2 sm:gap-3">
                <MockExamTimer
                  expiresAtMs={timerClock.expiresAtMs}
                  serverOffsetMs={timerClock.serverOffsetMs}
                  expiredLock={expiredLock}
                  isVerifying={isVerifying}
                  onExpired={handleTimerExpired}
                />

                {saveStatusState !== 'local_pending' && (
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
                        disabled={expiredLock}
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

          {/* Full-width wrapping sub-bar when offline edits are pending (keeps 390px header overflow-free) */}
          {saveStatusState === 'local_pending' && (
            <div className="border-b border-warn bg-raised px-4 py-2 text-center">
              <button
                type="button"
                disabled={expiredLock}
                onClick={() => void flushAllUnconfirmed()}
                data-testid="save-status"
                className="inline-flex min-h-11 items-center text-note font-medium text-warn underline underline-offset-4 sm:min-h-0"
              >
                {sessionExpired
                  ? 'Sign in required — answers saved locally · Retry'
                  : 'Offline — saved locally · Retry'}
              </button>
            </div>
          )}

          {/* Session Expired Banner on 401 */}
          {sessionExpired && !expiredLock && (
            <div
              role="alert"
              data-testid="session-expired-banner"
              className="border-b border-warn bg-raised px-4 py-2.5 text-ui text-ink"
            >
              <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 sm:px-2">
                <p className="text-warn">
                  Your session expired. Your answers are saved in this browser.
                </p>
                <Link href={signInAttemptHref} className="btn-quiet text-accent">
                  Sign in to save your answers
                </Link>
              </div>
            </div>
          )}

          {/* Auto-Expiry Lock Banner at 00:00 with recovery controls */}
          {expiredLock && (
            <div
              role="alert"
              data-testid="mock-expiry-lock-banner"
              className="border-b border-bad bg-raised px-4 py-3 text-ui text-bad"
            >
              <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-x-4 gap-y-2 text-center">
                <p>
                  {expirySyncError
                    ? expirySyncError
                    : expirySyncing
                      ? 'Time expired (0:00:00). Locking inputs and finalizing your saved answers…'
                      : 'Time expired (0:00:00). Opening your results…'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={expirySyncing}
                    data-testid="expiry-retry-button"
                    onClick={() => void syncAttemptWithServer(true)}
                    className="btn-secondary"
                  >
                    {expirySyncing ? 'Checking results…' : 'Retry opening results'}
                  </button>
                  {sessionExpired ? (
                    <Link
                      href={signInResultsHref}
                      data-testid="expiry-sign-in-link"
                      className="btn-quiet text-accent"
                    >
                      Sign in to open your results
                    </Link>
                  ) : (
                    <Link
                      href={resultsPath}
                      data-testid="expiry-open-results-link"
                      className="btn-quiet text-accent"
                    >
                      Open results
                    </Link>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Mobile Sticky Scenario | Question Tabs (< lg / 390px) */}
          {mode === 'question' && (
            <div
              data-testid="mock-mobile-tabs"
              role="tablist"
              aria-label="Mock exam view switcher"
              className="flex border-b border-line bg-canvas px-4 lg:hidden"
            >
              <button
                ref={scenarioTabRef}
                id="mock-mobile-tab-scenario"
                type="button"
                role="tab"
                aria-selected={mobileTab === 'scenario'}
                aria-controls="mock-scenario-pane"
                tabIndex={mobileTab === 'scenario' ? 0 : -1}
                data-testid="mock-mobile-tab-scenario"
                onClick={() => handleSelectMobileTab('scenario')}
                onKeyDown={handleMobileTabKeyDown}
                className="tab flex-1 text-center"
              >
                Scenario {currentScenarioGroup?.scenarioNumber ?? 1}
              </button>
              <button
                ref={questionTabRef}
                id="mock-mobile-tab-question"
                type="button"
                role="tab"
                aria-selected={mobileTab === 'question'}
                aria-controls="mock-question-pane"
                tabIndex={mobileTab === 'question' ? 0 : -1}
                data-testid="mock-mobile-tab-question"
                onClick={() => handleSelectMobileTab('question')}
                onKeyDown={handleMobileTabKeyDown}
                className="tab flex-1 text-center tabular-nums"
              >
                Question {(currentItem?.itemPosition ?? 0) + 1}/{totalQuestions}
              </button>
            </div>
          )}
        </div>

        {/* Active Question Mode: Desktop 5:7 Split (lg:grid-cols-12) & Mobile Tab Panes */}
        {mode === 'question' && currentItem && (
          <main
            id="main-content"
            tabIndex={-1}
            className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-6 lg:py-6 focus:outline-none"
          >
            {/* Scenario Brief Pane — Desktop col-span-5 with independent scroll; Mobile Scenario tab with scroll preservation */}
            <section
              ref={scenarioPaneRef}
              id="mock-scenario-pane"
              role={isDesktopSplit ? undefined : 'tabpanel'}
              aria-labelledby={
                isDesktopSplit ? 'scenario-brief-heading' : 'mock-mobile-tab-scenario'
              }
              tabIndex={0}
              data-testid="mock-scenario-pane"
              data-scenario-id={currentScenarioId}
              onScroll={(e) => {
                if (suppressScenarioScrollSaveRef.current) return;
                if (!isDesktopSplit && mobileTab !== 'scenario') return;
                scenarioScrollByIdRef.current[currentScenarioId] = e.currentTarget.scrollTop;
              }}
              className={`panel max-h-[calc(100dvh-9rem)] overflow-y-auto p-5 sm:p-6 lg:sticky lg:top-20 lg:col-span-5 lg:block lg:max-h-[calc(100dvh-6.5rem)] lg:overflow-y-auto ${
                mobileTab === 'scenario' ? 'block' : 'hidden'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                <span className="text-note font-semibold text-accent">
                  Scenario {currentScenarioGroup?.scenarioNumber ?? 1} of {scenarioGroups.length}
                </span>
              </div>

              <h2
                id="scenario-brief-heading"
                className="mt-4 text-lead font-medium text-ink"
              >
                {currentScenarioGroup
                  ? stripScenarioPrefix(currentScenarioGroup.title)
                  : 'Enterprise Scenario'}
              </h2>

              {currentScenarioGroup?.bodyMarkdown && (
                <div className="mt-4 text-body text-ink-body">
                  <PlainMarkdown text={currentScenarioGroup.bodyMarkdown} allowLinks={false} />
                </div>
              )}

              {currentScenarioGroup && currentScenarioGroup.artifacts.length > 0 && (
                <div className="mt-6 space-y-4 border-t border-line pt-5">
                  <p className="text-note text-ink-faint">Scenario artifacts</p>
                  {currentScenarioGroup.artifacts.map((art, idx) => {
                    const rendered = renderScenarioArtifact(art, idx);
                    if (!rendered) return null;
                    return (
                      <div key={idx} className="space-y-1.5">
                        <p className="text-note font-medium text-accent">
                          {rendered.title}
                        </p>
                        {rendered.kind === 'markdown' ? (
                          <div className="rounded-xl border border-line bg-canvas/70 px-4 py-3.5 text-ui text-ink-body">
                            <PlainMarkdown text={rendered.content} allowLinks={false} />
                          </div>
                        ) : (
                          <pre tabIndex={0} className="code-block">
                            <code>{rendered.content}</code>
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Question + A-D + Scenario-Grouped Navigator Pane — Desktop col-span-7; Mobile Question tab */}
            <section
              ref={questionPaneRef}
              id="mock-question-pane"
              role={isDesktopSplit ? undefined : 'tabpanel'}
              aria-labelledby={
                isDesktopSplit ? 'question-heading' : 'mock-mobile-tab-question'
              }
              data-testid="mock-question-pane"
              onScroll={(e) => {
                questionScrollRef.current = e.currentTarget.scrollTop;
              }}
              className={`lg:col-span-7 lg:block ${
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
                    <p className="text-note text-accent tabular-nums">
                      Scenario {currentScenarioGroup?.scenarioNumber ?? 1} · Item{' '}
                      {withinScenarioIndex + 1} of {currentScenarioGroup?.items.length ?? 15}
                    </p>
                    <h2
                      ref={questionHeadingRef}
                      id="question-heading"
                      tabIndex={-1}
                      data-testid="question-counter"
                      className="mt-1 font-display text-title text-ink tabular-nums focus:outline-none"
                    >
                      Question {currentItem.itemPosition + 1} of {totalQuestions}
                    </h2>
                  </div>

                  <button
                    type="button"
                    disabled={isInteractionDisabled}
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

                <div data-testid="question-stem" className="mt-5 text-body text-ink">
                  <PlainMarkdown text={currentItem.stemMarkdown} allowLinks={false} />
                </div>

                <fieldset className="mt-6 disabled:opacity-50" disabled={isInteractionDisabled}>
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
                            disabled={isInteractionDisabled}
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
                      disabled={currentPosition === 0 || expiredLock}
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
                    disabled={expiredLock}
                    data-testid="review-submit-button"
                    onClick={openReviewScreen}
                    className={isNextDisabled ? 'btn-primary' : 'btn-secondary'}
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
                            <p className="text-note font-medium text-ink-muted tabular-nums">
                              {formatScenarioHeading(group.scenarioNumber, group.title)}
                            </p>
                            <span className="shrink-0 text-note text-ink-faint tabular-nums">
                              {group.answeredInGroup}/{group.items.length}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {group.visibleItems.map((item) => {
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
                                  disabled={expiredLock}
                                  data-testid={`nav-item-${item.itemPosition}`}
                                  data-answered={isAnswered ? 'true' : 'false'}
                                  data-flagged={isFlagged ? 'true' : 'false'}
                                  aria-label={itemAriaLabel}
                                  aria-current={isCurrent ? 'step' : undefined}
                                  onClick={() => jumpToQuestion(item.itemPosition)}
                                  className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-2 text-note font-medium tabular-nums transition-colors ${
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
                                    <Flag aria-hidden="true" className="size-3 text-warn" />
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
          <main
            id="main-content"
            tabIndex={-1}
            className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 sm:py-10 focus:outline-none"
          >
            <section
              aria-labelledby="review-heading"
              data-testid="review-before-submit"
              className="max-w-3xl"
            >
              <h2 id="review-heading" className="font-display text-display text-ink">
                Review before submitting
              </h2>
              <p className="mt-3 text-lead text-ink-muted">
                Check your progress across all four Scenarios before submitting. Blank questions are
                graded incorrect.
              </p>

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

              {(hasUnconfirmedLocal || flushGuardHighlighted) && (
                <div
                  role="alert"
                  data-testid="pre-submit-flush-guard"
                  className="panel mt-6 border-warn/50 bg-warn/[0.04] p-5"
                >
                  <h3 className="text-body font-medium text-ink">
                    Some answers are saved on this device only
                  </h3>
                  <p className="mt-1.5 text-ui text-ink-muted">
                    {unconfirmedPositions.length}{' '}
                    {unconfirmedPositions.length === 1 ? 'question has' : 'questions have'} answers
                    saved in this browser that have not reached the server yet. Retry saving, or
                    submit with only server-saved answers.
                  </p>
                  <div className="action-row mt-4">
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
                  className="panel mt-6 border-bad/50 bg-bad/[0.05] p-4 text-ui text-bad"
                >
                  {submitError}
                </div>
              )}

              <div className="mt-6 space-y-4">
                {scenarioGroups.map((group) => (
                  <div key={group.scenarioId} className="panel p-4">
                    <p className="text-note font-medium text-ink-muted tabular-nums">
                      {formatScenarioHeading(group.scenarioNumber, group.title)}
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {group.items.map((item) => {
                        const resp = responses[item.itemPosition];
                        const isAnswered = Boolean(resp?.selectedOptionId);
                        const isFlagged = Boolean(resp?.flagged);
                        const itemAriaLabel = `Question ${item.itemPosition + 1}, ${
                          isAnswered ? 'answered' : 'unanswered'
                        }${isFlagged ? ', flagged' : ''}`;
                        return (
                          <button
                            key={item.itemPosition}
                            type="button"
                            disabled={expiredLock}
                            data-testid={`review-jump-${item.itemPosition}`}
                            aria-label={itemAriaLabel}
                            onClick={() => jumpToQuestion(item.itemPosition)}
                            className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-2 text-note font-medium tabular-nums transition-colors ${
                              isFlagged
                                ? isAnswered
                                  ? 'border-warn/60 bg-warn/[0.08] text-ink hover:border-warn'
                                  : 'border-dashed border-warn/60 bg-warn/[0.08] text-warn hover:border-warn'
                                : isAnswered
                                  ? 'border-ink-faint/60 bg-raised text-ink hover:border-ink-faint'
                                  : 'border-dashed border-warn bg-canvas text-warn hover:bg-raised'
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
                              <Flag aria-hidden="true" className="size-3 text-warn" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              <div className="action-row mt-8">
                <button
                  type="button"
                  disabled={submitBusy || flushBusy || expiredLock || isVerifying}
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
                  onClick={() => closeReviewToQuestion()}
                  className="btn-quiet"
                >
                  Back to questions
                </button>
              </div>
            </section>
          </main>
        )}
      </div>

      {/* Explicit Abandon Confirmation Modal */}
      {abandonDialogOpen && (
        <div
          ref={abandonDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="abandon-dialog-title"
          data-testid="runner-abandon-dialog"
          className="fixed inset-0 z-50 grid place-items-center bg-canvas/85 p-4"
        >
          <div className="panel w-full max-w-md border-warn/50 bg-surface p-6">
            <h2 id="abandon-dialog-title" className="text-body font-medium text-ink">
              Abandon this mock exam?
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              Abandoning ends this attempt immediately and unlocks the Tutor. No answers,
              explanations, mock exam scores, history, or review suggestions will be saved.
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
                className="btn-secondary border border-bad/50 text-bad"
              >
                {abandonBusy ? 'Abandoning…' : 'Confirm abandon attempt'}
              </button>
              <button
                ref={abandonCancelButtonRef}
                type="button"
                disabled={abandonBusy}
                data-testid="runner-abandon-cancel"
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
