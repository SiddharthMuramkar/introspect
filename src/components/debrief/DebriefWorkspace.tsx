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
import type { UIMessage } from 'ai';
import { ChevronDown, ExternalLink, X } from 'lucide-react';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataQuestionFocusPayload,
  DataWidgetFallbackPayload,
  PersistedSurfaceDTO,
  RpcRequest,
  RpcResponse,
  SimulationConfigDraft,
  StoredMessageStatus,
  SurfaceStatePatchResponse,
  TurnSummaryDTO,
  WidgetActionEvent,
} from '@/lib/contracts';
import { formatScenarioHeading } from '@/lib/assessments/scenario-labels';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  type DebriefFocusedScenarioDTO,
  type DebriefPreloadedItemDTO,
  type DebriefSessionApiResponse,
  type DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { formatExamObjectiveLabel } from '@/lib/course/learner-copy';
import { citedSources } from '@/lib/lesson/cited-sources';
import { isBrowserDraftStorageLocked } from '@/lib/auth/client-storage';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { sourceName } from '@/lib/lesson/source-names';
import {
  applyDataA2uiToSurfaces,
  extractClientSurfaceState,
  mergeCitations,
  type DraftConflictState,
} from '@/lib/a2ui/client-surface-utils';
import {
  applyNestedDraftPatch,
  clearLocalSurfaceDraft,
  decideStoredDraft,
  ensureBrowserDraftScopeForLearner,
  flushSurfaceDraftKeepalive,
  readLocalSurfaceDraft,
  writeLocalSurfaceDraft,
} from '@/lib/a2ui/draft-sync';
import {
  DEFAULT_TUTOR_SILENCE_TIMEOUT_MS,
  TUTOR_REPLY_INTERRUPTED_MESSAGE,
  TutorStreamSilenceError,
  buildOrderedTutorTranscript,
  createSurfaceSaveSerializer,
  describeRequestError,
  extractAssessmentLockFrom403,
  extractDegradationNotice,
  getMaxKnownMessageSeq,
  readTutorStream,
  shouldApplyRevision,
  type DegradationNoticeState,
  type LiveStreamingTurnItem,
  type LocalInterruptedTurnState,
} from '@/lib/a2ui/workspace-client';
import {
  DOUBLE_CLICK_GUARD_MS,
  LessonActionError,
  createDoubleClickGuard,
  type UnconfirmedDraftSend,
} from '@/lib/a2ui/step-resilience';
import { DraftConflictBanner } from '@/components/a2ui/DraftConflictBanner';
import { DynamicA2uiSurface } from '@/components/a2ui/DynamicA2uiSurface';
import { resolveSaveConflict } from '@/components/lesson/lesson-workspace-logic';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/ccaf-catalog-react';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import { TopNav } from '@/components/chrome/TopNav';
import { AssessmentLockBanner } from '@/components/lesson/AssessmentLockBanner';
import { CitationText } from '@/components/lesson/CitationText';
import { DegradationNotice } from '@/components/lesson/DegradationNotice';
import {
  TUTOR_COMPOSER_SHELL_CLASS,
  TUTOR_COMPOSER_TEXTAREA_CLASS,
} from '@/components/lesson/lesson-chrome-styles';
import { SOURCE_CARD_ID, SourceCard } from '@/components/lesson/SourceCard';
import {
  clearComposerDraft,
  decidePreparedPromptUpdate,
  makeDebriefComposerDraftKey,
  makeDebriefFocusStorageKey,
  readActiveBrowserLearnerId,
  readComposerDraft,
  readDebriefFocus,
  urlWithDebriefFocusItem,
  writeComposerDraft,
  writeDebriefFocus,
} from '@/lib/tutor/composer-storage';
import {
  TUTOR_MESSAGE_TOO_LONG_MESSAGE,
  isUserMessageWithinLimit,
} from '@/lib/tutor/message-limits';
import {
  computeNextTutorPinnedState,
  measureTutorScrolledNearEnd,
} from '@/lib/tutor/scroll-helpers';
import {
  buildCheckpointMessage,
  buildDebriefTutorBody,
  buildSurfacePatchBody,
  buildSurfaceRpcBody,
  draftBaseFromSurface,
  lastReplyId,
  missedCardMove,
  planDraftRestore,
  shouldClearDraftAfterRpc,
  wasMessageSaved,
  type DraftBase,
} from './debrief-client';
import { FocusedItemPicks } from './FocusedItemPicks';
import { FocusedItemStepLinks } from './FocusedItemStepLinks';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeClientId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function getMessagePlainText(msg: UIMessage): string {
  if (!Array.isArray(msg.parts)) return '';
  return msg.parts
    .filter((p): p is Extract<typeof p, { type: 'text' }> => p?.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

function getMessageInlineSurfaceIds(msg: UIMessage): string[] {
  if (!Array.isArray(msg.parts)) return [];
  const ids: string[] = [];
  for (const part of msg.parts) {
    if (!isRecord(part)) continue;
    if (part.type === 'data-a2ui' && isRecord(part.data)) {
      const data = part.data as unknown as DataA2uiPayload;
      if (data.placement === 'inline' && typeof data.surfaceId === 'string') {
        ids.push(data.surfaceId);
      }
    }
  }
  return ids;
}

function getMessageFallbacks(msg: UIMessage): DataWidgetFallbackPayload[] {
  if (!Array.isArray(msg.parts)) return [];
  const list: DataWidgetFallbackPayload[] = [];
  for (const part of msg.parts) {
    if (!isRecord(part)) continue;
    if (part.type === 'data-widget-fallback' && isRecord(part.data)) {
      list.push(part.data as unknown as DataWidgetFallbackPayload);
    }
  }
  return list;
}

/** Arrow keys, Home and End for a `role="tablist"`. Selects the tab it moves to. */
function handleTabListKeyDown(e: React.KeyboardEvent<HTMLElement>) {
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
  const current = tabs.indexOf(e.target as HTMLElement);
  if (current < 0) return;
  const next = {
    ArrowRight: (current + 1) % tabs.length,
    ArrowLeft: (current - 1 + tabs.length) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

function buildFocusedPrompt(item: DebriefPreloadedItemDTO): string {
  const scenarioPart = item.scenarioNumber ? ` in Scenario ${item.scenarioNumber}` : '';
  if (!item.isCorrect) {
    const pickText = item.selectedDisplayLetter
      ? `option ${item.selectedDisplayLetter}`
      : 'leaving it unanswered';
    return `Walk me through Question ${item.questionNumber}${scenarioPart} (${formatExamObjectiveLabel(item.primaryTaskStatementId)}): why did ${pickText} miss the official rule, and can we do some extra practice?`;
  }
  return `Walk me through Question ${item.questionNumber}${scenarioPart} (${formatExamObjectiveLabel(item.primaryTaskStatementId)}) to confirm my reasoning and offer extra practice if useful.`;
}

export interface DebriefWorkspaceProps {
  attemptId: string;
  learnerEmail: string | null;
  initialFocusItemPosition?: number | null;
  stillWorkingDelayMs?: number;
}

export function DebriefWorkspace({
  attemptId,
  learnerEmail,
  initialFocusItemPosition = null,
  stillWorkingDelayMs = 10_000,
}: DebriefWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string>('');
  const [learnerId, setLearnerId] = useState<string>('');
  const [pinnedReleaseId, setPinnedReleaseId] = useState<string>('');
  const [debriefSummary, setDebriefSummary] = useState<DebriefSummaryDTO | null>(null);
  const [focusItemPosition, setFocusItemPosition] = useState<number | null>(
    initialFocusItemPosition
  );
  const [focusedItem, setFocusedItem] = useState<DebriefPreloadedItemDTO | null>(null);
  const [focusedScenario, setFocusedScenario] = useState<DebriefFocusedScenarioDTO | null>(null);
  const [focusedItemCollapsed, setFocusedItemCollapsed] = useState(false);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [messageSeqs, setMessageSeqs] = useState<Record<string, number>>({});
  const [messageStatuses, setMessageStatuses] = useState<Record<string, StoredMessageStatus>>({});
  const [unfinishedTurns, setUnfinishedTurns] = useState<TurnSummaryDTO[]>([]);
  const [latestRetryableTurnId, setLatestRetryableTurnId] = useState<string | null>(null);
  const [liveTurn, setLiveTurn] = useState<LiveStreamingTurnItem | null>(null);
  const [localInterruptedTurn, setLocalInterruptedTurn] =
    useState<LocalInterruptedTurnState | null>(null);
  const [retryDismissed, setRetryDismissed] = useState<boolean>(false);
  const [surfaces, setSurfaces] = useState<PersistedSurfaceDTO[]>([]);
  const [citations, setCitations] = useState<CitationRecord[]>([]);
  const [incompleteTurn, setIncompleteTurn] = useState<{
    logicalTurnId: string;
    submissionId?: string;
    status: 'incomplete_length' | 'incomplete_empty';
  } | null>(null);
  // A reply the server is still working on that this page is not streaming (reload or another tab)
  const [runningTurn, setRunningTurn] = useState<TurnSummaryDTO | null>(null);
  // True when a live reply went silent and we switched to polling while keeping "Tutor is thinking…"
  const [pollingLiveReply, setPollingLiveReply] = useState<boolean>(false);
  const [runningPollTick, setRunningPollTick] = useState(0);

  // Stage & Mobile Pane state (anchored by server-built DebriefSummary)
  const [activeStageSurfaceId, setActiveStageSurfaceId] = useState<string>(
    DEBRIEF_SUMMARY_SURFACE_ID
  );
  const [mobilePane, setMobilePane] = useState<'tutor' | 'stage'>('tutor');
  const [isDesktop, setIsDesktop] = useState(true);

  // Optimistic Draft Sync state ($0 PATCH + 409 conflict merge UI)
  const [dirtyDraftOverlay, setDirtyDraftOverlay] = useState<
    Record<string, Record<string, unknown>>
  >({});
  const [draftConflicts, setDraftConflicts] = useState<Record<string, DraftConflictState>>({});
  const [draftSyncNotice, setDraftSyncNotice] = useState<string | null>(null);

  // Live streaming & lock banners
  const [composerInput, setComposerInput] = useState('');
  const [assessmentLock, setAssessmentLock] =
    useState<ActiveAssessmentAttemptSummary | null>(null);
  const [degradationNotice, setDegradationNotice] =
    useState<DegradationNoticeState | null>(null);
  const [checkingLock, setCheckingLock] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [stillWorking, setStillWorking] = useState(false);
  const [streamingAssistantText, setStreamingAssistantText] = useState('');
  const [liveFallbacks, setLiveFallbacks] = useState<DataWidgetFallbackPayload[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);

  // Citation popover
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);
  const [activeCitationExcerpt, setActiveCitationExcerpt] = useState<string | undefined>();

  // Refs for scroll preservation, timers, and latest state
  const activeAbortRef = useRef<AbortController | null>(null);
  const activeTurnRef = useRef<{
    logicalTurnId: string;
    turnId?: string;
    stoppedByLearner?: boolean;
  } | null>(null);
  const stillWorkingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasLockedRef = useRef<boolean>(false);
  const runningPollFailuresRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const citationPillRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const mobileTutorTabRef = useRef<HTMLButtonElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollTopRef = useRef<number>(0);
  const isTutorPinnedToBottomRef = useRef<boolean>(true);
  const composerIsPreparedRef = useRef<boolean>(false);
  const composerDraftWriteSeqRef = useRef<number>(0);
  const hasRestoredComposerDraftRef = useRef<boolean>(false);
  const stagePanelRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const stageScrollTopsRef = useRef<Map<string, number>>(new Map());
  const prefilledInitialFocusRef = useRef<boolean>(false);

  const stopRequestRef = useRef<Promise<unknown> | null>(null);
  const stopGuardRef = useRef(createDoubleClickGuard());
  const sendGuardRef = useRef(createDoubleClickGuard());

  const draftBaseStateRef = useRef<Record<string, DraftBase>>({});
  const draftDebounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const draftRetryTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const draftRetryAttemptsRef = useRef<Record<string, number>>({});
  const draftVersionCounterRef = useRef<Record<string, number>>({});
  const saveSerializerRef = useRef(createSurfaceSaveSerializer());
  const unconfirmedDraftSendsRef = useRef<Record<string, UnconfirmedDraftSend[]>>({});
  const draftConflictsRef = useRef<Record<string, DraftConflictState>>({});
  draftConflictsRef.current = draftConflicts;
  const pendingRetrySurfaceIdsRef = useRef<Set<string>>(new Set());

  const stateRef = useRef({
    sessionId,
    learnerId,
    pinnedReleaseId,
    messages,
    messageSeqs,
    incompleteTurn,
    runningTurn,
    localInterruptedTurn,
    surfaces,
    dirtyDraftOverlay,
    focusItemPosition,
    composerInput,
    isStreaming,
    pollingLiveReply,
    assessmentLock,
  });
  stateRef.current = {
    sessionId,
    learnerId,
    pinnedReleaseId,
    messages,
    messageSeqs,
    incompleteTurn,
    runningTurn,
    localInterruptedTurn,
    surfaces,
    dirtyDraftOverlay,
    focusItemPosition,
    composerInput,
    isStreaming,
    pollingLiveReply,
    assessmentLock,
  };

  const stageSurfaces = useMemo(
    () => surfaces.filter((s) => s.placement === 'stage'),
    [surfaces]
  );
  const inlineSurfaces = useMemo(
    () => surfaces.filter((s) => s.placement === 'inline'),
    [surfaces]
  );
  const hasStage = stageSurfaces.length > 0;

  useLayoutEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  /**
   * Shows the Tutor pane and moves focus into it. On phones the pane the learner was in becomes
   * inert, so focus would be lost. Waits a frame because the Tutor pane is inert until it renders.
   */
  const showTutorPane = useCallback((focus: 'composer' | 'tab') => {
    setMobilePane('tutor');
    requestAnimationFrame(() => {
      // The tab is not displayed on desktop, where this does nothing.
      (focus === 'composer' ? composerRef : mobileTutorTabRef).current?.focus();
    });
  }, []);

  const clearStillWorkingTimer = useCallback(() => {
    if (stillWorkingTimerRef.current) {
      clearTimeout(stillWorkingTimerRef.current);
      stillWorkingTimerRef.current = null;
    }
    setStillWorking(false);
  }, []);

  const syncDebriefFocusUrl = useCallback((itemPosition: number | null) => {
    if (typeof window === 'undefined') return;
    const nextUrl = urlWithDebriefFocusItem(window.location.href, itemPosition);
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(window.history.state, '', nextUrl);
    }
  }, []);

  const applyPreparedPrompt = useCallback((prompt: string) => {
    const decision = decidePreparedPromptUpdate({
      currentText: stateRef.current.composerInput,
      isPrepared: composerIsPreparedRef.current,
      nextPreparedPrompt: prompt,
    });
    if (decision.replaced) {
      composerIsPreparedRef.current = true;
      setComposerInput(decision.text);
    }
  }, []);

  /** Points the card at a question, or closes it, and remembers that for the next visit. */
  const setCardFocus = useCallback(
    (
      itemPosition: number | null,
      lid = stateRef.current.learnerId,
      onPage = stateRef.current.messages,
      syncUrl = true
    ) => {
      stateRef.current = { ...stateRef.current, focusItemPosition: itemPosition };
      setFocusItemPosition(itemPosition);
      setFocusedItemCollapsed(false);
      if (itemPosition === null) {
        setFocusedItem(null);
        setFocusedScenario(null);
      }
      if (lid) {
        writeDebriefFocus(makeDebriefFocusStorageKey(lid, attemptId), {
          itemPosition,
          afterMessageId: lastReplyId(onPage),
        });
      }
      if (syncUrl) {
        syncDebriefFocusUrl(itemPosition);
      }
    },
    [attemptId, syncDebriefFocusUrl]
  );

  /** Follows the Tutor to another question. Leaves the message box and the conversation alone. */
  const followTutorToQuestion = useCallback(
    async (sid: string, move: DataQuestionFocusPayload) => {
      if (stateRef.current.focusItemPosition !== move.from) return;
      setCardFocus(move.to);
      try {
        const res = await fetch(`/api/debrief/${encodeURIComponent(sid)}?focusItem=${move.to}`, {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!res.ok || stateRef.current.focusItemPosition !== move.to) return;
        const data = (await res.json()) as DebriefSessionApiResponse;
        if (stateRef.current.focusItemPosition !== move.to) return;
        setFocusedItem(data.focusedItem);
        setFocusedScenario(data.focusedScenario ?? null);
      } catch {
        // The reload after the reply brings the question.
      }
    },
    [setCardFocus]
  );

  const hydrateFromDebriefResponse = useCallback(
    (data: DebriefSessionApiResponse, allowPrefillFocus: boolean, keepCard = false) => {
      let restoredTypedDraft: string | null = null;
      if (data.session.learnerId) {
        ensureBrowserDraftScopeForLearner(data.session.learnerId);
        if (!hasRestoredComposerDraftRef.current) {
          hasRestoredComposerDraftRef.current = true;
          restoredTypedDraft = readComposerDraft(
            makeDebriefComposerDraftKey(data.session.learnerId, attemptId)
          );
          if (restoredTypedDraft && stateRef.current.composerInput.length === 0) {
            composerIsPreparedRef.current = false;
            setComposerInput(restoredTypedDraft);
          }
        }
      }

      setSessionId(data.session.id);
      setLearnerId(data.session.learnerId);
      setPinnedReleaseId(data.session.pinnedContentReleaseId);
      setDebriefSummary(data.debriefSummary);
      setMessages(data.messages ?? []);
      setMessageSeqs(data.messageSeqs ?? {});
      setMessageStatuses(data.messageStatuses ?? {});
      setUnfinishedTurns(data.session.unfinishedTurns ?? []);
      setCitations(data.citations ?? []);
      setAssessmentLock(data.activeAssessmentLock ?? null);
      wasLockedRef.current = Boolean(data.activeAssessmentLock);

      if (keepCard) {
        // The card changed while this response was on its way.
      } else if (data.focusedItem) {
        const position = data.focusedItem.itemPosition;
        const missedMove =
          activeTurnRef.current && Boolean(data.session.runningTurn)
            ? null
            : missedCardMove({
                saved: readDebriefFocus(
                  makeDebriefFocusStorageKey(data.session.learnerId, attemptId)
                ),
                cardPosition: position,
                messages: data.messages ?? [],
              });
        setFocusedItem(data.focusedItem);
        setFocusedScenario(data.focusedScenario ?? null);
        setCardFocus(position, data.session.learnerId, data.messages ?? [], false);
        if (missedMove !== null) {
          void followTutorToQuestion(data.session.id, { from: position, to: missedMove });
        } else if (allowPrefillFocus && !prefilledInitialFocusRef.current) {
          prefilledInitialFocusRef.current = true;
          if (!restoredTypedDraft) {
            applyPreparedPrompt(buildFocusedPrompt(data.focusedItem));
          }
        }
      } else {
        setFocusedItem(null);
        if (data.focusedScenario === null) {
          setFocusedScenario(null);
        }
      }

      const restoredSurfaces = data.surfaces ?? [];
      setSurfaces(restoredSurfaces);

      const plan = planDraftRestore({
        surfaces: restoredSurfaces,
        overlay: stateRef.current.dirtyDraftOverlay,
        bases: draftBaseStateRef.current,
        readStored: (surfaceId) =>
          readLocalSurfaceDraft(data.session.learnerId, data.session.id, surfaceId),
      });
      Object.assign(draftBaseStateRef.current, plan.bases);
      for (const surfaceId of plan.drop) {
        clearLocalSurfaceDraft(data.session.learnerId, data.session.id, surfaceId);
      }
      const nextOverlay: Record<string, Record<string, unknown>> = {
        ...plan.overlay,
        ...stateRef.current.dirtyDraftOverlay,
      };
      for (const surfaceId of plan.drop) delete nextOverlay[surfaceId];
      // While a reply streams, an activity it just opened may not be saved yet, so keep its draft.
      if (!activeTurnRef.current) {
        for (const surfaceId of Object.keys(nextOverlay)) {
          if (!plan.bases[surfaceId]) delete nextOverlay[surfaceId];
        }
      }
      stateRef.current = { ...stateRef.current, dirtyDraftOverlay: nextOverlay };
      setDirtyDraftOverlay(nextOverlay);

      // Restore unresolved real conflicts on reload without sending any save (#151)
      const restoredConflicts: Record<string, DraftConflictState> = {};
      for (const surface of restoredSurfaces) {
        const sid = surface.surfaceId;
        const patch = nextOverlay[sid];
        const base = draftBaseStateRef.current[sid];
        if (!patch || !base) continue;
        if (base.revision < surface.revision) {
          const serverBase = draftBaseFromSurface(surface);
          const outcome = resolveSaveConflict({
            base,
            patch,
            server: serverBase,
            unconfirmedSends: unconfirmedDraftSendsRef.current[sid],
          });
          if (outcome.kind === 'conflict') {
            restoredConflicts[sid] = {
              surfaceId: sid,
              currentRevision: serverBase.revision,
              currentState: serverBase.state,
              currentSurface: surface,
              localPatch: patch,
              conflicts: outcome.conflicts,
            };
          } else {
            pendingRetrySurfaceIdsRef.current.add(sid);
          }
        } else {
          pendingRetrySurfaceIdsRef.current.add(sid);
        }
      }
      setDraftConflicts((prev) => {
        const merged: Record<string, DraftConflictState> = {};
        for (const [id, existing] of Object.entries(prev)) {
          if (nextOverlay[id]) merged[id] = existing;
        }
        for (const [id, restored] of Object.entries(restoredConflicts)) {
          merged[id] = restored;
        }
        draftConflictsRef.current = merged;
        return merged;
      });

      const restoredStage = restoredSurfaces.filter((s) => s.placement === 'stage');
      if (restoredStage.length > 0) {
        setActiveStageSurfaceId((prev) => {
          if (prev && restoredStage.some((s) => s.surfaceId === prev)) return prev;
          const serverActive = restoredStage.find((s) => s.isActiveStageTab);
          return serverActive?.surfaceId ?? restoredStage[0].surfaceId;
        });
      }

      const inc: TurnSummaryDTO | null | undefined = data.session.latestIncompleteTurn;
      if (inc && (inc.status === 'incomplete_length' || inc.status === 'incomplete_empty')) {
        setIncompleteTurn({
          logicalTurnId: inc.logicalTurnId,
          submissionId: inc.submissionId ?? undefined,
          status: inc.status,
        });
        setLatestRetryableTurnId(null);
      } else if (inc && (inc.status === 'stopped' || inc.status === 'failed')) {
        setIncompleteTurn(null);
        setLatestRetryableTurnId(inc.id);
        setRetryDismissed(false);
      } else {
        setIncompleteTurn(null);
        setLatestRetryableTurnId(null);
      }
      setRunningTurn(data.session.runningTurn ?? null);
      if (!data.session.runningTurn) {
        setPollingLiveReply(false);
        runningPollFailuresRef.current = 0;
      }

      const existingLocal = stateRef.current.localInterruptedTurn;
      if (existingLocal && !activeTurnRef.current) {
        const coveredByServer =
          data.session.runningTurn?.logicalTurnId === existingLocal.logicalTurnId ||
          (data.session.unfinishedTurns ?? []).some(
            (t) => t.logicalTurnId === existingLocal.logicalTurnId
          );
        if (coveredByServer) {
          setLocalInterruptedTurn(null);
        }
      }
    },
    [attemptId, applyPreparedPrompt, followTutorToQuestion, setCardFocus]
  );

  /** Resolves to `null` when the review could not be reloaded. Never rejects. */
  const refreshExistingDebrief = useCallback(
    async (
      sid: string,
      focusPos: number | null = stateRef.current.focusItemPosition,
      options?: { timeoutMs?: number }
    ): Promise<DebriefSessionApiResponse | null> => {
      try {
        const cardAtStart = stateRef.current.focusItemPosition;
        const qs = focusPos !== null ? `?focusItem=${encodeURIComponent(String(focusPos))}` : '';
        const signal =
          typeof options?.timeoutMs === 'number' &&
          options.timeoutMs > 0 &&
          typeof AbortSignal !== 'undefined' &&
          typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(options.timeoutMs)
            : undefined;
        const res = await fetch(`/api/debrief/${encodeURIComponent(sid)}${qs}`, {
          cache: 'no-store',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        if (res.status === 401) {
          window.location.href = `/sign-in?returnTo=${encodeURIComponent(`/attempts/${attemptId}/debrief`)}`;
          return null;
        }
        if (!res.ok) return null;
        const data = (await res.json()) as DebriefSessionApiResponse;
        const cardNow = stateRef.current.focusItemPosition;
        hydrateFromDebriefResponse(data, false, cardNow !== cardAtStart && cardNow !== focusPos);
        return data;
      } catch {
        return null;
      }
    },
    [attemptId, hydrateFromDebriefResponse]
  );

  const openOrResumeDebrief = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setSessionError(null);
      }
      let requestedFocusPos: number | null = initialFocusItemPosition;
      if (requestedFocusPos === null) {
        const activeLid = readActiveBrowserLearnerId();
        if (activeLid) {
          const savedFocus = readDebriefFocus(
            makeDebriefFocusStorageKey(activeLid, attemptId)
          )?.itemPosition;
          if (typeof savedFocus === 'number') {
            requestedFocusPos = savedFocus;
          }
        }
      }
      try {
        const res = await fetch('/api/debrief', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            attemptId,
            ...(requestedFocusPos !== null
              ? { focusItemPosition: requestedFocusPos }
              : {}),
          }),
        });

        if (res.status === 401) {
          window.location.href = `/sign-in?returnTo=${encodeURIComponent(`/attempts/${attemptId}/debrief`)}`;
          return;
        }

        if (res.status === 403) {
          const errBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const lockInfo = extractAssessmentLockFrom403(errBody);
          if (lockInfo) {
            setAssessmentLock(lockInfo);
            // If a Debrief already exists, load it in read-only mode so it stays readable!
            const existsRes = await fetch(
              `/api/debrief?attemptId=${encodeURIComponent(attemptId)}`,
              { cache: 'no-store', credentials: 'same-origin' }
            );
            if (existsRes.ok) {
              const info = (await existsRes.json()) as { exists?: boolean; sessionId?: string | null };
              if (info.exists && info.sessionId) {
                await refreshExistingDebrief(info.sessionId, requestedFocusPos);
              }
            }
            return;
          }
          throw new Error(
            typeof errBody?.message === 'string'
              ? errBody.message
              : 'Review is unavailable for this attempt.'
          );
        }

        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as {
            message?: string;
            error?: string;
          } | null;
          throw new Error(
            errBody?.message || errBody?.error || `Failed to open review (${res.status})`
          );
        }

        const data = (await res.json()) as DebriefSessionApiResponse;
        hydrateFromDebriefResponse(data, true);
        // Fallback if activeLearnerId was not yet recorded in localStorage before POST /api/debrief
        if (
          requestedFocusPos === null &&
          !data.focusedItem &&
          data.session.learnerId
        ) {
          const savedFocus = readDebriefFocus(
            makeDebriefFocusStorageKey(data.session.learnerId, attemptId)
          )?.itemPosition;
          if (typeof savedFocus === 'number') {
            await refreshExistingDebrief(data.session.id, savedFocus);
          }
        }
      } catch (err) {
        setSessionError(err instanceof Error ? err.message : 'Unable to open review');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [
      attemptId,
      initialFocusItemPosition,
      hydrateFromDebriefResponse,
      refreshExistingDebrief,
    ]
  );

  const checkAssessmentLockStatus = useCallback(async () => {
    setCheckingLock(true);
    try {
      const res = await fetch('/api/assessments/gate-status', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!res.ok) return;
      const status = (await res.json()) as AssessmentGateStatusDTO;
      const wasLocked = wasLockedRef.current;
      const nextLock = status.activeAttempt ?? null;
      setAssessmentLock(nextLock);
      wasLockedRef.current = Boolean(nextLock);
      // If lock cleared and session was blocked on initial mount, initialize Debrief now;
      // otherwise refresh existing Debrief so any stopped reply hidden during the test appears!
      if (!nextLock && !stateRef.current.sessionId) {
        await openOrResumeDebrief(false);
      } else if (wasLocked && !nextLock && stateRef.current.sessionId) {
        await refreshExistingDebrief(stateRef.current.sessionId);
      }
    } catch {
      // Preserve current banner & drafts on transient network errors
    } finally {
      setCheckingLock(false);
    }
  }, [openOrResumeDebrief, refreshExistingDebrief]);

  useEffect(() => {
    wasLockedRef.current = Boolean(assessmentLock);
  }, [assessmentLock]);

  // Auto-poll every 2.5s while a reply is still running on the server so the banner disappears
  // by itself as soon as the server finishes (and falls back cleanly if the server stops answering).
  useEffect(() => {
    if (!runningTurn || isStreaming || !sessionId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const refreshed = await refreshExistingDebrief(sessionId, stateRef.current.focusItemPosition, {
          timeoutMs: 3_500,
        });
        if (cancelled) return;
        if (refreshed) {
          runningPollFailuresRef.current = 0;
          if (refreshed.session.runningTurn) {
            setRunningPollTick((n) => n + 1);
          } else {
            void checkAssessmentLockStatus();
          }
        } else {
          runningPollFailuresRef.current += 1;
          if (runningPollFailuresRef.current >= 3) {
            runningPollFailuresRef.current = 0;
            const stalled = stateRef.current.runningTurn;
            setRunningTurn(null);
            setPollingLiveReply(false);
            if (stalled?.userMessage) {
              setLocalInterruptedTurn({
                logicalTurnId: stalled.logicalTurnId,
                userMessage: stalled.userMessage,
                partialAssistantText: stalled.partialAssistantText ?? '',
                anchorSeq:
                  stalled.anchorSeq ??
                  getMaxKnownMessageSeq(stateRef.current.messages, stateRef.current.messageSeqs) + 1,
                kind: 'interrupted',
                submissionId: stalled.submissionId ?? undefined,
              });
            } else {
              setTurnError(TUTOR_REPLY_INTERRUPTED_MESSAGE);
            }
          } else {
            setRunningPollTick((n) => n + 1);
          }
        }
      })();
    }, 2_500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [runningTurn, runningPollTick, isStreaming, sessionId, refreshExistingDebrief, checkAssessmentLockStatus]);

  useEffect(() => {
    isMountedRef.current = true;
    void openOrResumeDebrief(false);
    return () => {
      isMountedRef.current = false;
      clearStillWorkingTimer();
      activeAbortRef.current?.abort();
      for (const timer of draftDebounceTimersRef.current.values()) {
        clearTimeout(timer);
      }
      for (const timer of draftRetryTimersRef.current.values()) {
        clearTimeout(timer);
      }
    };
  }, [openOrResumeDebrief, clearStillWorkingTimer]);

  // Auto-recheck assessment lock on window focus & tab return so banner clears cleanly!
  useEffect(() => {
    const onFocus = () => {
      void checkAssessmentLockStatus();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkAssessmentLockStatus();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [checkAssessmentLockStatus]);

  useLayoutEffect(() => {
    if (activeStageSurfaceId) {
      const panel = stagePanelRefs.current.get(activeStageSurfaceId);
      const savedTop = stageScrollTopsRef.current.get(activeStageSurfaceId);
      if (panel && typeof savedTop === 'number') {
        panel.scrollTop = savedTop;
      }
    }
    if (mobilePane === 'tutor' && tutorScrollRef.current) {
      tutorScrollRef.current.scrollTop = tutorScrollTopRef.current;
    }
  }, [activeStageSurfaceId, mobilePane]);

  const scrollTutorToBottom = useCallback(() => {
    chatEndRef.current?.scrollIntoView({ block: 'nearest' });
    if (tutorScrollRef.current) {
      tutorScrollTopRef.current = tutorScrollRef.current.scrollTop;
    }
  }, []);

  useEffect(() => {
    if (
      (messages.length > 0 || isStreaming || Boolean(turnError)) &&
      (!hasStage || mobilePane === 'tutor') &&
      isTutorPinnedToBottomRef.current
    ) {
      scrollTutorToBottom();
    }
  }, [
    messages.length,
    streamingAssistantText,
    isStreaming,
    turnError,
    hasStage,
    mobilePane,
    scrollTutorToBottom,
  ]);

  // Auto-grow Debrief Tutor composer height so multi-line & prefilled prompts expand without clipping
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
    }
  }, [composerInput, loading, mobilePane, isDesktop]);

  const cancelDraftSync = useCallback((surfaceId: string) => {
    const timer = draftDebounceTimersRef.current.get(surfaceId);
    if (timer) clearTimeout(timer);
    draftDebounceTimersRef.current.delete(surfaceId);
    const retryTimer = draftRetryTimersRef.current.get(surfaceId);
    if (retryTimer) clearTimeout(retryTimer);
    draftRetryTimersRef.current.delete(surfaceId);
  }, []);

  const clearDraft = useCallback(
    (surfaceId: string) => {
      cancelDraftSync(surfaceId);
      delete unconfirmedDraftSendsRef.current[surfaceId];
      delete draftRetryAttemptsRef.current[surfaceId];
      const { sessionId: sid, learnerId: lid } = stateRef.current;
      setDirtyDraftOverlay((prev) => {
        if (!prev[surfaceId]) return prev;
        const next = { ...prev };
        delete next[surfaceId];
        stateRef.current = { ...stateRef.current, dirtyDraftOverlay: next };
        return next;
      });
      setDraftConflicts((prev) => {
        if (!prev[surfaceId]) return prev;
        const next = { ...prev };
        delete next[surfaceId];
        draftConflictsRef.current = next;
        return next;
      });
      if (lid && sid) clearLocalSurfaceDraft(lid, sid, surfaceId);
    },
    [cancelDraftSync]
  );

  const scheduleDraftRetryRef = useRef<(surfaceId: string) => void>(() => {});

  const sendSurfaceDraftOnce = useCallback(
    async (
      surfaceId: string,
      options?: {
        overrideRevision?: number;
        overridePatch?: Record<string, unknown>;
        activeStageTab?: boolean;
        keepalive?: boolean;
        resolvingConflict?: boolean;
      }
    ): Promise<void> => {
      if (isBrowserDraftStorageLocked()) return;
      if (draftConflictsRef.current[surfaceId] && !options?.resolvingConflict) return;
      const { sessionId: sid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      if (!sid) return;

      const targetSurface = curSurfaces.find((s) => s.surfaceId === surfaceId);
      if (!targetSurface) return;

      const patchToSend = options?.overridePatch ?? curOverlay[surfaceId];
      if (!patchToSend && options?.activeStageTab === undefined) return;

      const baseEntry =
        draftBaseStateRef.current[surfaceId] ?? draftBaseFromSurface(targetSurface);
      const expectedRevision = options?.overrideRevision ?? baseEntry.revision;
      const versionAtStart = draftVersionCounterRef.current[surfaceId] ?? 0;

      try {
        const res = options?.keepalive
          ? await flushSurfaceDraftKeepalive({
              sessionId: sid,
              surfaceId,
              expectedRevision,
              expectedAuthoredContentSha256: baseEntry.authoredContentSha256,
              patch: patchToSend ?? {},
              baseState: baseEntry.state,
              activeStageTab: options?.activeStageTab,
            })
          : await fetch(`/api/a2ui/surfaces/${encodeURIComponent(surfaceId)}/state`, {
              method: 'PATCH',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(
                buildSurfacePatchBody({
                  sessionId: sid,
                  expectedRevision,
                  base: baseEntry,
                  patch: patchToSend ?? {},
                  activeStageTab: options?.activeStageTab,
                })
              ),
            });

        if (isBrowserDraftStorageLocked()) {
          cancelDraftSync(surfaceId);
          return;
        }

        if (res.ok) {
          const okBody = (await res.json()) as SurfaceStatePatchResponse;
          delete unconfirmedDraftSendsRef.current[surfaceId];
          delete draftRetryAttemptsRef.current[surfaceId];
          // A widget action may have saved a newer revision while this request was in flight.
          if (shouldApplyRevision(draftBaseStateRef.current[surfaceId]?.revision, okBody.revision)) {
            setSurfaces((prev) =>
              prev.map((s) => (s.surfaceId === surfaceId ? okBody.surface : s))
            );
            draftBaseStateRef.current[surfaceId] = {
              ...draftBaseFromSurface(okBody.surface),
              revision: okBody.revision,
              ...(okBody.state ? { state: okBody.state } : {}),
            };
          }
          if ((draftVersionCounterRef.current[surfaceId] ?? 0) === versionAtStart) {
            clearDraft(surfaceId);
          } else {
            setDraftConflicts((prev) => {
              if (!prev[surfaceId]) return prev;
              const next = { ...prev };
              delete next[surfaceId];
              draftConflictsRef.current = next;
              return next;
            });
            if (stateRef.current.learnerId) {
              const latestPatch = stateRef.current.dirtyDraftOverlay[surfaceId];
              const nextBase = draftBaseStateRef.current[surfaceId];
              if (latestPatch && nextBase) {
                writeLocalSurfaceDraft({
                  learnerId: stateRef.current.learnerId,
                  sessionId: sid,
                  surfaceId,
                  baseRevision: nextBase.revision,
                  baseState: nextBase.state,
                  patch: latestPatch,
                  authoredContentSha256: nextBase.authoredContentSha256,
                  dirty: true,
                  updatedAt: new Date().toISOString(),
                });
              }
            }
          }
          return;
        }

        if (res.status === 401) {
          cancelDraftSync(surfaceId);
          return;
        }

        if (res.status === 403) {
          const errBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const lockInfo = extractAssessmentLockFrom403(errBody);
          if (lockInfo) {
            setAssessmentLock(lockInfo);
          }
          return;
        }

        if (res.status === 503 || res.status === 429) {
          const errBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const notice = extractDegradationNotice(errBody);
          if (notice) {
            setDegradationNotice(notice);
          }
          scheduleDraftRetryRef.current(surfaceId);
          return;
        }

        if (res.status === 409) {
          const conflictBody = (await res.json()) as SurfaceStatePatchResponse;
          const serverRev = conflictBody.currentRevision ?? conflictBody.revision;
          const serverState =
            conflictBody.currentState ?? extractClientSurfaceState(conflictBody.surface);
          const server: DraftBase = {
            ...draftBaseFromSurface(conflictBody.surface),
            revision: serverRev,
            state: serverState,
          };
          const latestPatch = options?.resolvingConflict
            ? (stateRef.current.dirtyDraftOverlay[surfaceId] ?? options.overridePatch)
            : stateRef.current.dirtyDraftOverlay[surfaceId];
          if (!latestPatch) {
            setSurfaces((prev) =>
              prev.map((s) => (s.surfaceId === surfaceId ? conflictBody.surface : s))
            );
            draftBaseStateRef.current[surfaceId] = server;
            delete unconfirmedDraftSendsRef.current[surfaceId];
            return;
          }

          const outcome = resolveSaveConflict({
            base: baseEntry,
            patch: latestPatch,
            server,
            unconfirmedSends: unconfirmedDraftSendsRef.current[surfaceId],
          });

          if (outcome.kind === 'conflict') {
            cancelDraftSync(surfaceId);
            setDraftConflicts((prev) => {
              const next = {
                ...prev,
                [surfaceId]: {
                  surfaceId,
                  currentRevision: serverRev,
                  currentState: serverState,
                  currentSurface: conflictBody.surface,
                  localPatch: latestPatch,
                  conflicts: outcome.conflicts,
                },
              };
              draftConflictsRef.current = next;
              return next;
            });
            return;
          }

          delete unconfirmedDraftSendsRef.current[surfaceId];
          setSurfaces((prev) =>
            prev.map((s) => (s.surfaceId === surfaceId ? conflictBody.surface : s))
          );
          draftBaseStateRef.current[surfaceId] = server;
          if (outcome.kind === 'resend') {
            await sendSurfaceDraftOnce(surfaceId, {
              overrideRevision: serverRev,
              overridePatch: outcome.patch,
              resolvingConflict: options?.resolvingConflict,
            });
            return;
          }
          clearDraft(surfaceId);
          if (outcome.kind === 'content-replaced') {
            setDraftSyncNotice('This activity was updated. Here is the latest version.');
          }
          return;
        }

        if (res.status >= 500) {
          scheduleDraftRetryRef.current(surfaceId);
        }
      } catch {
        // Remember this tab's unconfirmed save so a subsequent 409 recognizing our own lost-reply
        // commit never self-conflicts, and schedule automatic retry.
        if (patchToSend && Object.keys(patchToSend).length > 0) {
          const prevList = unconfirmedDraftSendsRef.current[surfaceId] ?? [];
          unconfirmedDraftSendsRef.current[surfaceId] = [
            ...prevList.slice(-4),
            {
              baseRevision: expectedRevision,
              patch: patchToSend,
              expectedState: applyNestedDraftPatch(baseEntry.state, patchToSend),
            },
          ];
        }
        if (!draftConflictsRef.current[surfaceId]) {
          scheduleDraftRetryRef.current(surfaceId);
        }
      }
    },
    [cancelDraftSync, clearDraft]
  );

  // Optimistic Draft Synchronization (serialized per surface via `saveSerializerRef`)
  const syncSurfaceDraft = useCallback(
    (
      surfaceId: string,
      options?: {
        overrideRevision?: number;
        overridePatch?: Record<string, unknown>;
        activeStageTab?: boolean;
        keepalive?: boolean;
        resolvingConflict?: boolean;
      }
    ): Promise<void> => {
      if (draftConflictsRef.current[surfaceId] && !options?.resolvingConflict) {
        return Promise.resolve();
      }
      const version = options?.resolvingConflict
        ? undefined
        : (draftVersionCounterRef.current[surfaceId] ?? 0);
      return saveSerializerRef.current.request(
        surfaceId,
        () => sendSurfaceDraftOnce(surfaceId, options),
        version
      );
    },
    [sendSurfaceDraftOnce]
  );

  const scheduleDraftRetry = useCallback(
    (surfaceId: string) => {
      if (draftConflictsRef.current[surfaceId]) return;
      if (draftRetryTimersRef.current.has(surfaceId)) return;
      const attempt = draftRetryAttemptsRef.current[surfaceId] ?? 0;
      const delays = [2_000, 4_000, 8_000];
      const delayMs = delays[Math.min(attempt, delays.length - 1)];
      draftRetryAttemptsRef.current[surfaceId] = attempt + 1;
      const timer = setTimeout(() => {
        draftRetryTimersRef.current.delete(surfaceId);
        if (!isMountedRef.current || draftConflictsRef.current[surfaceId]) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          scheduleDraftRetryRef.current(surfaceId);
          return;
        }
        if (stateRef.current.dirtyDraftOverlay[surfaceId]) {
          void syncSurfaceDraft(surfaceId);
        }
      }, delayMs);
      draftRetryTimersRef.current.set(surfaceId, timer);
    },
    [syncSurfaceDraft]
  );
  scheduleDraftRetryRef.current = scheduleDraftRetry;

  useEffect(() => {
    if (pendingRetrySurfaceIdsRef.current.size === 0 || !sessionId) return;
    const ids = [...pendingRetrySurfaceIdsRef.current];
    pendingRetrySurfaceIdsRef.current.clear();
    for (const id of ids) {
      if (!draftConflictsRef.current[id] && stateRef.current.dirtyDraftOverlay[id]) {
        void syncSurfaceDraft(id);
      }
    }
  }, [surfaces, sessionId, syncSurfaceDraft]);

  useEffect(() => {
    const handleOnline = () => {
      const { sessionId: sid, dirtyDraftOverlay: curOverlay } = stateRef.current;
      if (!sid) return;
      for (const [surfaceId, patch] of Object.entries(curOverlay)) {
        if (!patch || Object.keys(patch).length === 0) continue;
        if (draftConflictsRef.current[surfaceId]) continue;
        cancelDraftSync(surfaceId);
        draftRetryAttemptsRef.current[surfaceId] = 0;
        void syncSurfaceDraft(surfaceId);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [cancelDraftSync, syncSurfaceDraft]);

  useEffect(() => {
    const flushAllDirty = () => {
      if (isBrowserDraftStorageLocked()) return;
      const { sessionId: sid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      if (!sid) return;
      for (const [surfaceId, patch] of Object.entries(curOverlay)) {
        if (!patch || Object.keys(patch).length === 0) continue;
        if (draftConflictsRef.current[surfaceId]) continue;
        const curVersion = draftVersionCounterRef.current[surfaceId] ?? 0;
        if (saveSerializerRef.current.isSaving(surfaceId, curVersion)) continue;
        const target = curSurfaces.find((s) => s.surfaceId === surfaceId);
        if (!target) continue;
        const base = draftBaseStateRef.current[surfaceId] ?? draftBaseFromSurface(target);
        void flushSurfaceDraftKeepalive({
          sessionId: sid,
          surfaceId,
          expectedRevision: base.revision,
          expectedAuthoredContentSha256: base.authoredContentSha256,
          patch,
          baseState: base.state,
        }).catch(() => {});
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushAllDirty();
    };
    const onPageHide = () => flushAllDirty();

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);

  const scheduleDraftSync = useCallback(
    (surfaceId: string) => {
      if (draftConflictsRef.current[surfaceId]) return;
      cancelDraftSync(surfaceId);
      const timer = setTimeout(() => {
        draftDebounceTimersRef.current.delete(surfaceId);
        if (draftConflictsRef.current[surfaceId]) return;
        void syncSurfaceDraft(surfaceId);
      }, 450);
      draftDebounceTimersRef.current.set(surfaceId, timer);
    },
    [cancelDraftSync, syncSurfaceDraft]
  );

  const handleDraftChange = useCallback(
    (surfaceId: string, draftPatch: Record<string, unknown>) => {
      const { sessionId: sid, learnerId: lid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      const target = curSurfaces.find((s) => s.surfaceId === surfaceId);
      const baseEntry: DraftBase =
        draftBaseStateRef.current[surfaceId] ??
        (target ? draftBaseFromSurface(target) : { revision: 1, state: {} });
      if (!draftBaseStateRef.current[surfaceId]) {
        draftBaseStateRef.current[surfaceId] = baseEntry;
      }

      const mergedPatch = applyNestedDraftPatch(curOverlay[surfaceId] ?? {}, draftPatch);
      draftVersionCounterRef.current[surfaceId] =
        (draftVersionCounterRef.current[surfaceId] ?? 0) + 1;

      const nextOverlay = {
        ...curOverlay,
        [surfaceId]: mergedPatch,
      };
      stateRef.current = { ...stateRef.current, dirtyDraftOverlay: nextOverlay };
      setDirtyDraftOverlay(nextOverlay);
      setDraftSyncNotice(null);

      if (lid && sid) {
        writeLocalSurfaceDraft({
          learnerId: lid,
          sessionId: sid,
          surfaceId,
          baseRevision: baseEntry.revision,
          baseState: baseEntry.state,
          patch: mergedPatch,
          authoredContentSha256: baseEntry.authoredContentSha256,
          dirty: true,
          updatedAt: new Date().toISOString(),
        });
      }

      if (!draftConflictsRef.current[surfaceId]) {
        scheduleDraftSync(surfaceId);
      }
    },
    [scheduleDraftSync]
  );

  const handleResolveConflictKeepLocal = useCallback(
    async (surfaceId: string) => {
      const conflict = draftConflictsRef.current[surfaceId];
      if (!conflict) return;
      await syncSurfaceDraft(surfaceId, {
        overrideRevision: conflict.currentRevision,
        overridePatch: stateRef.current.dirtyDraftOverlay[surfaceId] ?? conflict.localPatch,
        resolvingConflict: true,
      });
    },
    [syncSurfaceDraft]
  );

  const handleResolveConflictUseServer = useCallback(
    (surfaceId: string) => {
      const conflict = draftConflictsRef.current[surfaceId];
      if (!conflict) return;
      const revertedSurface: PersistedSurfaceDTO = {
        ...conflict.currentSurface,
        createSurfaceMessage: { ...conflict.currentSurface.createSurfaceMessage },
      };
      setSurfaces((prev) =>
        prev.map((s) => (s.surfaceId === surfaceId ? revertedSurface : s))
      );
      draftBaseStateRef.current[surfaceId] = {
        ...draftBaseFromSurface(revertedSurface),
        revision: conflict.currentRevision,
        state: conflict.currentState,
      };
      clearDraft(surfaceId);
    },
    [clearDraft]
  );

  const handleSwitchStageTab = useCallback(
    (nextSurfaceId: string) => {
      if (activeStageSurfaceId) {
        const currentEl = stagePanelRefs.current.get(activeStageSurfaceId);
        if (currentEl) {
          stageScrollTopsRef.current.set(activeStageSurfaceId, currentEl.scrollTop);
        }
      }
      setActiveStageSurfaceId(nextSurfaceId);
    },
    [activeStageSurfaceId]
  );

  const handleSwitchMobilePane = useCallback(
    (nextPane: 'tutor' | 'stage') => {
      if (mobilePane === 'tutor' && tutorScrollRef.current) {
        tutorScrollTopRef.current = tutorScrollRef.current.scrollTop;
      }
      if (mobilePane === 'stage' && activeStageSurfaceId) {
        const panel = stagePanelRefs.current.get(activeStageSurfaceId);
        if (panel) {
          stageScrollTopsRef.current.set(activeStageSurfaceId, panel.scrollTop);
        }
      }
      setMobilePane(nextPane);
    },
    [mobilePane, activeStageSurfaceId]
  );

  const handleRefreshSurfaceState = useCallback(
    async (surfaceId: string): Promise<PersistedSurfaceDTO | null> => {
      const sid = stateRef.current.sessionId;
      if (!sid) throw new LessonActionError('no_answer');
      let res: Response;
      try {
        const qs =
          stateRef.current.focusItemPosition !== null
            ? `?focusItem=${encodeURIComponent(String(stateRef.current.focusItemPosition))}`
            : '';
        res = await fetch(`/api/debrief/${encodeURIComponent(sid)}${qs}`, {
          cache: 'no-store',
          credentials: 'same-origin',
        });
      } catch {
        throw new LessonActionError('no_answer');
      }
      if (res.status === 401) {
        throw new LessonActionError('signed_out', undefined, 401);
      }
      if (!res.ok) {
        throw new LessonActionError('no_answer');
      }
      const data = (await res.json()) as DebriefSessionApiResponse;
      hydrateFromDebriefResponse(data, false);
      return (data.surfaces ?? []).find((s) => s.surfaceId === surfaceId) ?? null;
    },
    [hydrateFromDebriefResponse]
  );

  // Deterministic $0 RPC caller (`POST /api/a2ui/rpc`) for remedial Drills (ConceptCheck, ConfigInspector)
  const invokeSurfaceRpc = useCallback(
    async (
      req: Omit<RpcRequest, 'sessionId'>,
      options?: { skipSurfaceCommit?: boolean }
    ): Promise<RpcResponse> => {
      const sid = stateRef.current.sessionId;
      if (!sid) throw new LessonActionError('no_answer');

      let res: Response;
      try {
        res = await fetch('/api/a2ui/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            buildSurfaceRpcBody({
              sessionId: sid,
              contentReleaseId: stateRef.current.pinnedReleaseId,
              surface: stateRef.current.surfaces.find((s) => s.surfaceId === req.surfaceId),
              request: req,
            })
          ),
        });
      } catch {
        throw new LessonActionError('no_answer');
      }
      if (res.status === 401) {
        throw new LessonActionError('signed_out', undefined, 401);
      }
      const body = (await res.json().catch(() => null)) as
        | (RpcResponse & { error?: string } & Record<string, unknown>)
        | null;
      if (res.status === 403) {
        const lockInfo = extractAssessmentLockFrom403(body);
        if (lockInfo) {
          setAssessmentLock(lockInfo);
          throw new Error('Assessment lock active: finish or abandon your active assessment first.');
        }
      }
      if (res.status === 503 || res.status === 429) {
        const notice = extractDegradationNotice(body);
        if (notice) {
          setDegradationNotice(notice);
        }
      }
      if (res.status === 409) {
        // The activity, or its saved answer, is not the one on screen: show the server's version.
        const current = body?.surface as PersistedSurfaceDTO | undefined;
        if (current) {
          const patch = stateRef.current.dirtyDraftOverlay[req.surfaceId];
          const decision = decideStoredDraft(
            patch
              ? {
                  patch,
                  dirty: true,
                  authoredContentSha256:
                    draftBaseStateRef.current[req.surfaceId]?.authoredContentSha256,
                }
              : null,
            {
              state: extractClientSurfaceState(current),
              authoredContentSha256: current.authoredContentSha256,
            }
          );
          setSurfaces((prev) =>
            prev.map((s) => (s.surfaceId === req.surfaceId ? current : s))
          );
          if (decision !== 'restore') {
            draftBaseStateRef.current[req.surfaceId] = draftBaseFromSurface(current);
            clearDraft(req.surfaceId);
          }
        }
        if (!activeTurnRef.current) await refreshExistingDebrief(sid);
      }
      if (!res.ok || !body?.ok) {
        if (body === null && res.status >= 500) {
          throw new LessonActionError('no_answer');
        }
        throw new LessonActionError(
          'server_error',
          describeRequestError(body, 'That did not go through. Please try again.', res.status),
          res.status
        );
      }
      setDegradationNotice(null);

      if (!options?.skipSurfaceCommit) {
        if (shouldApplyRevision(draftBaseStateRef.current[req.surfaceId]?.revision, body.revision)) {
          setSurfaces((prev) =>
            prev.map((s) => (s.surfaceId === req.surfaceId ? body.surface : s))
          );
          draftBaseStateRef.current[req.surfaceId] = {
            ...draftBaseFromSurface(body.surface),
            revision: body.revision,
          };
        }
      }
      return body;
    },
    [clearDraft, refreshExistingDebrief]
  );

  /**
   * Runs a widget action without losing a draft: the pending autosave waits for the action, and the
   * draft is deleted only when the action used it up or the server already has it.
   */
  const runWidgetAction = useCallback(
    async (
      req: Omit<RpcRequest, 'sessionId'>,
      options: { usesUpDraft: boolean; skipSurfaceCommit?: boolean }
    ): Promise<RpcResponse> => {
      const { surfaceId } = req;
      cancelDraftSync(surfaceId);
      const versionAtStart = draftVersionCounterRef.current[surfaceId] ?? 0;
      let cleared = false;
      try {
        const body = await invokeSurfaceRpc(req, {
          skipSurfaceCommit: options.skipSurfaceCommit,
        });
        if (!options.skipSurfaceCommit) {
          cleared = shouldClearDraftAfterRpc({
            usesUpDraft: options.usesUpDraft,
            draftChangedSinceStart:
              (draftVersionCounterRef.current[surfaceId] ?? 0) !== versionAtStart,
            patch: stateRef.current.dirtyDraftOverlay[surfaceId],
            serverState: extractClientSurfaceState(body.surface),
          });
          if (cleared) clearDraft(surfaceId);
        }
        return body;
      } finally {
        // Does nothing when no draft is left or a real conflict is active.
        if (!cleared && !draftConflictsRef.current[surfaceId]) scheduleDraftSync(surfaceId);
      }
    },
    [cancelDraftSync, clearDraft, invokeSurfaceRpc, scheduleDraftSync]
  );

  const handleStepSimulation = useCallback<NonNullable<WidgetCallbacksValue['onStepSimulation']>>(
    async (surfaceId, args) => {
      const { submissionId, ...rpcArgs } = args;
      await runWidgetAction(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId(args.action === 'run_config' ? 'sim_run' : 'sim_step'),
          fn: 'stepSimulation',
          args: rpcArgs,
        },
        { usesUpDraft: false }
      );
    },
    [runWidgetAction]
  );

  const handleRunSimulation = useCallback(
    (surfaceId: string, config: SimulationConfigDraft) =>
      handleStepSimulation(surfaceId, { action: 'run_config', config }),
    [handleStepSimulation]
  );

  const handleSubmitConceptCheck = useCallback(
    async (surfaceId: string, selected: string | string[], submissionId?: string) => {
      await runWidgetAction(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('cc_drill'),
          fn: 'checkConceptAnswer',
          args: Array.isArray(selected)
            ? { selectedOptionIds: selected }
            : { selectedOptionId: selected },
        },
        { usesUpDraft: true }
      );
    },
    [runWidgetAction]
  );

  // Checking a configuration does not save the learner's files. During a real conflict,
  // run in dryRun mode so nothing in Postgres or conflict state changes (#151).
  const handleValidateConfig = useCallback<NonNullable<WidgetCallbacksValue['onValidateConfig']>>(
    (surfaceId, args) => {
      const { submissionId, ...rpcArgs } = args;
      const inConflict = Boolean(draftConflictsRef.current[surfaceId]);
      return runWidgetAction(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('cfg_val'),
          fn: 'validateConfig',
          args: inConflict ? { ...rpcArgs, dryRun: true } : rpcArgs,
        },
        { usesUpDraft: false, skipSurfaceCommit: inConflict }
      );
    },
    [runWidgetAction]
  );

  const handleResetConfigFile = useCallback<NonNullable<WidgetCallbacksValue['onResetConfigFile']>>(
    async (surfaceId, args) => {
      if (draftConflictsRef.current[surfaceId]) {
        handleDraftChange(surfaceId, { draftFiles: args.files });
        return null;
      }
      const { submissionId, ...rpcArgs } = args;
      return runWidgetAction(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('cfg_rst'),
          fn: 'validateConfig',
          args: { ...rpcArgs, action: 'reset' },
        },
        { usesUpDraft: true }
      );
    },
    [handleDraftChange, runWidgetAction]
  );

  const handleScenarioAction = useCallback(
    async (surfaceId: string, args: { stageId: string; choiceId: string; submissionId?: string }) => {
      const { submissionId, ...rpcArgs } = args;
      await runWidgetAction(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('scn'),
          fn: 'commitScenarioStage',
          args: rpcArgs,
        },
        { usesUpDraft: true }
      );
    },
    [runWidgetAction]
  );
  const handleResetScenario = useCallback(
    async (surfaceId: string, submissionId?: string) => {
      await runWidgetAction(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('scn_rst'),
          fn: 'commitScenarioStage',
          args: { action: 'reset' },
        },
        { usesUpDraft: true }
      );
    },
    [runWidgetAction]
  );

  const handleOpenCitation = useCallback((index: number, pill: HTMLElement, excerpt?: string) => {
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current !== pill && card?.matches(':popover-open')) {
      card.hidePopover();
    }
    citationPillRef.current = pill;
    setActiveCitationIndex(index);
    setActiveCitationExcerpt(excerpt);
  }, []);

  const executeTutorTurn = useCallback(
    async (params: {
      userText?: string;
      typed?: boolean;
      logicalTurnId: string;
      retry: boolean;
      existingUserMessage?: UIMessage | null;
      anchorSeq?: number;
      submissionId?: string;
      widgetEvent?: WidgetActionEvent;
    }) => {
      const { sessionId: sid, isStreaming: curStreaming } = stateRef.current;
      if (!sid || curStreaming || activeTurnRef.current) return;

      setTurnError(null);
      setStatusNotice(null);
      setLocalInterruptedTurn(null);
      setPollingLiveReply(false);
      setLiveFallbacks([]);
      setStreamingAssistantText('');
      setIsStreaming(true);
      if (!params.retry) {
        setRetryDismissed(true);
        setIncompleteTurn(null);
      } else {
        setRetryDismissed(false);
        setIncompleteTurn(null);
      }

      clearStillWorkingTimer();
      stillWorkingTimerRef.current = setTimeout(() => {
        setStillWorking(true);
      }, stillWorkingDelayMs);

      const controller = new AbortController();
      activeAbortRef.current = controller;
      const activeTurn: {
        logicalTurnId: string;
        turnId?: string;
        stoppedByLearner?: boolean;
      } = { logicalTurnId: params.logicalTurnId };
      activeTurnRef.current = activeTurn;

      const curState = stateRef.current;
      let anchorSeq =
        typeof params.anchorSeq === 'number' && params.anchorSeq > 0
          ? params.anchorSeq
          : getMaxKnownMessageSeq(curState.messages, curState.messageSeqs) + 1;

      const userMsgForTurn: UIMessage | null =
        params.existingUserMessage ??
        (!params.retry && params.userText
          ? {
              id: makeClientId('usr'),
              role: 'user',
              parts: [{ type: 'text', text: params.userText }],
            }
          : null);
      const userTextForMatch =
        params.userText ??
        (userMsgForTurn ? getMessagePlainText(userMsgForTurn) : undefined);

      setLiveTurn({
        logicalTurnId: params.logicalTurnId,
        userMessage: userMsgForTurn,
        assistantText: '',
        anchorSeq,
      });

      const idsBeforeSend = new Set(curState.messages.map((m) => m.id));
      const messagesCountBefore = curState.messages.length;
      const turnBeforeRetry = params.retry ? curState.incompleteTurn : null;
      const draftSeqAtSend = composerDraftWriteSeqRef.current;

      // Sending a new message re-engages bottom auto-scroll as today (#147)
      isTutorPinnedToBottomRef.current = true;

      const clearTypedDraftIfUnchanged = () => {
        if (
          params.typed &&
          draftSeqAtSend === composerDraftWriteSeqRef.current &&
          stateRef.current.learnerId
        ) {
          clearComposerDraft(
            makeDebriefComposerDraftKey(stateRef.current.learnerId, attemptId)
          );
        }
      };

      // Server explicitly refused the turn: restore text to composer without leaving it in chat.
      const rollBackRefusal = () => {
        if (turnBeforeRetry) setIncompleteTurn(turnBeforeRetry);
        if (params.typed && params.userText) {
          composerIsPreparedRef.current = false;
          setComposerInput((prev) => (prev.trim().length > 0 ? prev : params.userText!));
        }
      };

      let replyText = '';
      let preHeaderSilenceTimer: ReturnType<typeof setTimeout> | null = null;

      try {
        preHeaderSilenceTimer = setTimeout(() => {
          if (!activeTurn.stoppedByLearner) {
            controller.abort('pre_header_silence');
          }
        }, DEFAULT_TUTOR_SILENCE_TIMEOUT_MS);

        const res = await fetch('/api/tutor', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify(
            buildDebriefTutorBody({
              sessionId: sid,
              logicalTurnId: params.logicalTurnId,
              retry: params.retry,
              submissionId: params.submissionId,
              widgetEvent: params.widgetEvent,
              userMessage: userMsgForTurn,
              surfaces: stateRef.current.surfaces,
              dirtyDraftOverlay: stateRef.current.dirtyDraftOverlay,
              focusItemPosition: stateRef.current.focusItemPosition,
            })
          ),
        });
        if (preHeaderSilenceTimer) {
          clearTimeout(preHeaderSilenceTimer);
          preHeaderSilenceTimer = null;
        }

        const serverTurnId = res.headers.get('X-Introspect-Turn-Id');
        if (serverTurnId) {
          activeTurn.turnId = serverTurnId;
        }
        const serverAnchorHeader = Number(res.headers.get('X-Introspect-Anchor-Seq'));
        if (Number.isInteger(serverAnchorHeader) && serverAnchorHeader > 0) {
          anchorSeq = serverAnchorHeader;
          setLiveTurn((prev) => (prev ? { ...prev, anchorSeq: serverAnchorHeader } : prev));
        }

        if (!res.ok) {
          const errJson = (await res.json().catch(() => null)) as
            | ({ error?: string } & Record<string, unknown>)
            | null;
          if (res.status === 403) {
            const lockInfo = extractAssessmentLockFrom403(errJson);
            if (lockInfo) {
              setAssessmentLock(lockInfo);
              wasLockedRef.current = true;
              rollBackRefusal();
              return;
            }
          }
          if (res.status === 429 || res.status === 503) {
            const extracted = extractDegradationNotice(errJson);
            const notice: DegradationNoticeState | null =
              extracted ??
              (res.status === 503
                ? {
                    mode: 'lithosai_unavailable',
                    message: describeRequestError(
                      errJson,
                      'The Tutor is temporarily unavailable. Your summary, results, and saved work remain available.',
                      res.status
                    ),
                    retryAfterSeconds:
                      typeof errJson?.retryAfterSeconds === 'number' &&
                      Number.isFinite(errJson.retryAfterSeconds)
                        ? errJson.retryAfterSeconds
                        : null,
                  }
                : null);
            if (notice) {
              setDegradationNotice(notice);
              rollBackRefusal();
              return;
            }
          }
          if (errJson?.code === 'TURN_FENCED') {
            clearTypedDraftIfUnchanged();
            const refreshed = await refreshExistingDebrief(sid, stateRef.current.focusItemPosition, {
              timeoutMs: 3_500,
            });
            const serverHasTurn = Boolean(
              refreshed &&
                ((userTextForMatch &&
                  wasMessageSaved(refreshed.messages, idsBeforeSend, userTextForMatch)) ||
                  refreshed.session.unfinishedTurns?.some(
                    (t) => t.logicalTurnId === params.logicalTurnId
                  ))
            );
            if (!serverHasTurn && userMsgForTurn) {
              setLocalInterruptedTurn({
                logicalTurnId: params.logicalTurnId,
                userMessage: userMsgForTurn,
                partialAssistantText: replyText,
                anchorSeq,
                kind: replyText.trim().length > 0 ? 'stopped_partial' : 'stopped_early',
                submissionId: params.submissionId,
              });
              setRetryDismissed(false);
            } else if (!serverHasTurn) {
              setStatusNotice('Stopped before the reply began.');
            }
            return;
          }
          if (res.status >= 400 && res.status < 500) {
            setTurnError(
              describeRequestError(errJson, 'The Tutor could not reply. Try again.', res.status)
            );
            rollBackRefusal();
            return;
          }
          // 5xx unexpected error: treat as interrupted and check server state
          throw new Error(`HTTP ${res.status}`);
        }
        setDegradationNotice(null);
        clearTypedDraftIfUnchanged();

        // 204: detached or stopped before stream headers
        if (res.status === 204) {
          if (activeTurn.stoppedByLearner) {
            await stopRequestRef.current;
          }
          const refreshed = await refreshExistingDebrief(sid, stateRef.current.focusItemPosition, {
            timeoutMs: 3_500,
          });
          if (activeTurn.stoppedByLearner) {
            if (!refreshed && userMsgForTurn) {
              setLocalInterruptedTurn({
                logicalTurnId: params.logicalTurnId,
                userMessage: userMsgForTurn,
                partialAssistantText: replyText,
                anchorSeq,
                kind: 'stopped_early',
                submissionId: params.submissionId,
              });
              setRetryDismissed(false);
            }
            return;
          }
          if (refreshed?.session.runningTurn?.logicalTurnId === params.logicalTurnId) {
            setPollingLiveReply(true);
            return;
          }
          if (
            refreshed &&
            ((userTextForMatch &&
              wasMessageSaved(refreshed.messages, idsBeforeSend, userTextForMatch)) ||
              (params.retry && refreshed.messages.length > messagesCountBefore))
          ) {
            return;
          }
          if (
            !refreshed?.session.unfinishedTurns?.some(
              (t) => t.logicalTurnId === params.logicalTurnId
            ) &&
            userMsgForTurn
          ) {
            setLocalInterruptedTurn({
              logicalTurnId: params.logicalTurnId,
              userMessage: userMsgForTurn,
              partialAssistantText: replyText,
              anchorSeq,
              kind: 'interrupted',
              submissionId: params.submissionId,
            });
            setRetryDismissed(false);
          }
          return;
        }

        const contentType = res.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          await refreshExistingDebrief(sid);
          return;
        }

        if (!res.body) {
          throw new Error('Empty response stream from tutor');
        }

        const { turnStatus, errorText } = await readTutorStream(
          res.body,
          {
            onText: (text) => {
              replyText = text;
              setStreamingAssistantText(text);
              setLiveTurn((prev) => (prev ? { ...prev, assistantText: text } : prev));
            },
            onCitations: (incoming) => setCitations((prev) => mergeCitations(prev, incoming)),
            onSurface: (payload) => {
              setSurfaces((prev) => applyDataA2uiToSurfaces(prev, payload));
              if (payload.placement === 'stage') setActiveStageSurfaceId(payload.surfaceId);
            },
            onWidgetFallback: (fb) => setLiveFallbacks((prev) => [...prev, fb]),
            onQuestionFocus: (move) => void followTutorToQuestion(sid, move),
          },
          { silenceTimeoutMs: DEFAULT_TUTOR_SILENCE_TIMEOUT_MS }
        );

        if (!isMountedRef.current) return;

        if (!turnStatus) {
          if (activeTurn.stoppedByLearner) {
            await stopRequestRef.current;
            const refreshed = await refreshExistingDebrief(
              sid,
              stateRef.current.focusItemPosition,
              { timeoutMs: 3_500 }
            );
            if (!refreshed && userMsgForTurn) {
              setLocalInterruptedTurn({
                logicalTurnId: params.logicalTurnId,
                userMessage: userMsgForTurn,
                partialAssistantText: replyText,
                anchorSeq,
                kind: replyText.trim().length > 0 ? 'stopped_partial' : 'stopped_early',
                submissionId: params.submissionId,
              });
              setRetryDismissed(false);
            }
            return;
          }

          if (errorText) {
            setTurnError(errorText);
            await refreshExistingDebrief(sid, stateRef.current.focusItemPosition, {
              timeoutMs: 3_500,
            });
            return;
          }

          // Stream ended unexpectedly without status -> recover via server check
          throw new Error('Stream ended without turn status');
        }

        if (
          turnStatus.status === 'incomplete_length' ||
          turnStatus.status === 'incomplete_empty'
        ) {
          setIncompleteTurn({
            logicalTurnId: turnStatus.logicalTurnId,
            submissionId: params.submissionId,
            status: turnStatus.status,
          });
        } else {
          setIncompleteTurn(null);
        }

        const refreshed = await refreshExistingDebrief(sid);
        if (!refreshed) {
          // Saved, but the reload failed. Keep the question & reply on screen.
          setRunningTurn(null);
          setMessages((prev) => [
            ...prev,
            ...(userMsgForTurn ? [userMsgForTurn] : []),
            ...(replyText
              ? [
                  {
                    id: makeClientId('asst'),
                    role: 'assistant' as const,
                    parts: [{ type: 'text' as const, text: replyText }],
                  },
                ]
              : []),
          ]);
        }
      } catch (err) {
        if (preHeaderSilenceTimer) {
          clearTimeout(preHeaderSilenceTimer);
          preHeaderSilenceTimer = null;
        }
        if (err instanceof TutorStreamSilenceError) {
          controller.abort('stream_silence');
        }
        if (!isMountedRef.current) return;

        if (activeTurn.stoppedByLearner) {
          await stopRequestRef.current;
          const refreshed = await refreshExistingDebrief(
            sid,
            stateRef.current.focusItemPosition,
            { timeoutMs: 3_500 }
          );
          if (!refreshed && userMsgForTurn) {
            setLocalInterruptedTurn({
              logicalTurnId: params.logicalTurnId,
              userMessage: userMsgForTurn,
              partialAssistantText: replyText,
              anchorSeq,
              kind: replyText.trim().length > 0 ? 'stopped_partial' : 'stopped_early',
              submissionId: params.submissionId,
            });
            setRetryDismissed(false);
          }
          return;
        }

        // Silence or dropped connection: check server status within bounded timeout
        const refreshed = await refreshExistingDebrief(sid, stateRef.current.focusItemPosition, {
          timeoutMs: 3_500,
        });

        const serverSaved = Boolean(
          refreshed &&
            ((userTextForMatch &&
              wasMessageSaved(refreshed.messages, idsBeforeSend, userTextForMatch)) ||
              (params.retry && refreshed.messages.length > messagesCountBefore))
        );
        const serverRunning = Boolean(
          refreshed?.session.runningTurn?.logicalTurnId === params.logicalTurnId
        );

        if (!serverSaved && !serverRunning) {
          try {
            const gateRes = await fetch('/api/assessments/gate-status', {
              cache: 'no-store',
              credentials: 'same-origin',
              signal:
                typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                  ? AbortSignal.timeout(2_500)
                  : undefined,
            });
            if (gateRes.ok) {
              const gateStatus = (await gateRes.json()) as AssessmentGateStatusDTO;
              if (gateStatus.activeAttempt) {
                setAssessmentLock(gateStatus.activeAttempt);
                wasLockedRef.current = true;
                return;
              }
            }
          } catch {
            // Server unreachable
          }
        }

        if (serverSaved) {
          return;
        }

        if (serverRunning && refreshed?.session.runningTurn) {
          setPollingLiveReply(true);
          if (replyText.length > (refreshed.session.runningTurn.partialAssistantText?.length ?? 0)) {
            setRunningTurn({
              ...refreshed.session.runningTurn,
              partialAssistantText: replyText,
              hasVisibleOutput: replyText.trim().length > 0,
            });
          }
          return;
        }

        const serverUnfinished = refreshed?.session.unfinishedTurns?.find(
          (t) => t.logicalTurnId === params.logicalTurnId
        );
        if (serverUnfinished) {
          if (replyText.length > (serverUnfinished.partialAssistantText?.length ?? 0)) {
            setUnfinishedTurns((prev) =>
              prev.map((t) =>
                t.id === serverUnfinished.id ? { ...t, partialAssistantText: replyText } : t
              )
            );
          }
          return;
        }

        if (
          refreshed?.session.latestIncompleteTurn &&
          (refreshed.session.latestIncompleteTurn.status === 'incomplete_length' ||
            refreshed.session.latestIncompleteTurn.status === 'incomplete_empty')
        ) {
          return;
        }

        if (params.retry && turnBeforeRetry) {
          setIncompleteTurn(turnBeforeRetry);
          setTurnError(TUTOR_REPLY_INTERRUPTED_MESSAGE);
        } else if (userMsgForTurn) {
          setLocalInterruptedTurn({
            logicalTurnId: params.logicalTurnId,
            userMessage: userMsgForTurn,
            partialAssistantText: replyText,
            anchorSeq,
            kind: 'interrupted',
            submissionId: params.submissionId,
            widgetEvent: params.widgetEvent,
          });
          setRetryDismissed(false);
        } else {
          setTurnError(TUTOR_REPLY_INTERRUPTED_MESSAGE);
        }
      } finally {
        if (preHeaderSilenceTimer) {
          clearTimeout(preHeaderSilenceTimer);
          preHeaderSilenceTimer = null;
        }
        clearStillWorkingTimer();
        activeAbortRef.current = null;
        activeTurnRef.current = null;
        stopRequestRef.current = null;
        setLiveTurn(null);
        setStreamingAssistantText('');
        setLiveFallbacks([]);
        setIsStreaming(false);
      }
    },
    [
      attemptId,
      stillWorkingDelayMs,
      clearStillWorkingTimer,
      refreshExistingDebrief,
      followTutorToQuestion,
    ]
  );

  const handleComposerChange = useCallback(
    (nextValue: string) => {
      composerDraftWriteSeqRef.current += 1;
      composerIsPreparedRef.current = false;
      setComposerInput(nextValue);
      const lid = stateRef.current.learnerId;
      if (lid) {
        writeComposerDraft(makeDebriefComposerDraftKey(lid, attemptId), nextValue);
      }
    },
    [attemptId]
  );

  const handleSendMessage = useCallback(
    (overrideText?: string, extra?: { submissionId?: string; widgetEvent?: WidgetActionEvent }) => {
      if (!overrideText && sendGuardRef.current.isGuarded()) return;
      const {
        composerInput: curInput,
        isStreaming: curStreaming,
        sessionId: curSessionId,
        assessmentLock: curLock,
        runningTurn: curRunning,
      } = stateRef.current;
      const trimmed = (overrideText ?? curInput).trim();
      if (!trimmed || curStreaming || curRunning || !curSessionId || curLock) return;
      if (!isUserMessageWithinLimit(trimmed)) {
        isTutorPinnedToBottomRef.current = true;
        setTurnError(TUTOR_MESSAGE_TOO_LONG_MESSAGE);
        return;
      }
      stopGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
      if (!overrideText) {
        composerIsPreparedRef.current = false;
        setComposerInput('');
      }
      void executeTutorTurn({
        userText: trimmed,
        typed: !overrideText,
        logicalTurnId: makeClientId('lt_debrief'),
        retry: false,
        submissionId: extra?.submissionId,
        widgetEvent: extra?.widgetEvent,
      });
    },
    [executeTutorTurn]
  );

  const handleFocusItemFromChip = useCallback(
    async (itemPosition: number, prompt: string) => {
      setCardFocus(itemPosition);
      applyPreparedPrompt(prompt);
      setMobilePane('tutor');
      if (stateRef.current.sessionId) {
        await refreshExistingDebrief(stateRef.current.sessionId, itemPosition);
      }
      composerRef.current?.focus();
    },
    [applyPreparedPrompt, refreshExistingDebrief, setCardFocus]
  );

  const handleAskTutorAboutElement = useCallback(
    (prompt: string, context: Record<string, unknown>) => {
      // Quick-jump chip inside DebriefSummary -> focus item & prepare composer cleanly
      if (context.action === 'focus_debrief_item' && typeof context.itemPosition === 'number') {
        void handleFocusItemFromChip(context.itemPosition, prompt);
        return;
      }
      // Scenario misses action inside MockTriagePanel -> prepare composer & switch to Tutor pane
      if (context.action === 'ask_scenario_misses') {
        applyPreparedPrompt(prompt);
        showTutorPane('composer');
        return;
      }
      const { isStreaming: curStreaming, sessionId: curSessionId } = stateRef.current;
      if (curStreaming || !curSessionId) return;
      showTutorPane('tab');
      const surfaceId =
        typeof context.surfaceId === 'string' ? context.surfaceId : 'stage_diagram';
      handleSendMessage(prompt, {
        widgetEvent: {
          name: 'ask_tutor_element',
          surfaceId,
          sourceComponentId: 'root',
          submissionId: makeClientId('ask'),
          context,
        },
      });
    },
    [applyPreparedPrompt, handleSendMessage, handleFocusItemFromChip, showTutorPane]
  );

  const handleTriggerCheckpoint = useCallback(
    (event: WidgetActionEvent) => {
      const { isStreaming: curStreaming, sessionId: curSessionId } = stateRef.current;
      if (curStreaming || !curSessionId) return;
      showTutorPane('tab');
      const { text, extra } = buildCheckpointMessage(event);
      handleSendMessage(text, extra);
    },
    [handleSendMessage, showTutorPane]
  );

  const handleStopTurn = async () => {
    if (stopGuardRef.current.isGuarded()) return;
    sendGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    const activeTurn = activeTurnRef.current;
    if (!sessionId) return;
    if (!isStreaming || !activeTurn) {
      if (runningTurn) {
        await handleStopRunningTurn();
      }
      return;
    }
    clearStillWorkingTimer();
    activeTurn.stoppedByLearner = true;

    const stopRequest = fetch('/api/tutor/stop', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        logicalTurnId: activeTurn.logicalTurnId,
        turnId: activeTurn.turnId,
      }),
    }).catch(() => {});
    stopRequestRef.current = stopRequest;

    activeAbortRef.current?.abort();
    await stopRequest;
  };

  const handleStopRunningTurn = async () => {
    if (!runningTurn || !sessionId) return;
    setPollingLiveReply(false);
    await fetch('/api/tutor/stop', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        turnId: runningTurn.id,
        logicalTurnId: runningTurn.logicalTurnId,
      }),
    }).catch(() => {});
    await refreshExistingDebrief(sessionId);
  };

  const handleRetryIncomplete = () => {
    if (!incompleteTurn || isStreaming || runningTurn || !sessionId) return;
    void executeTutorTurn({
      logicalTurnId: incompleteTurn.logicalTurnId,
      submissionId: incompleteTurn.submissionId,
      retry: true,
    });
  };

  const handleTryAgainTurn = useCallback(
    (turn: TurnSummaryDTO) => {
      if (
        stateRef.current.isStreaming ||
        stateRef.current.runningTurn ||
        !stateRef.current.sessionId ||
        stateRef.current.assessmentLock
      ) {
        return;
      }
      const promptText = turn.userMessage ? getMessagePlainText(turn.userMessage) : undefined;
      void executeTutorTurn({
        userText: promptText,
        existingUserMessage: turn.userMessage ?? null,
        logicalTurnId: turn.logicalTurnId,
        retry: true,
        anchorSeq: turn.anchorSeq ?? undefined,
        submissionId: turn.submissionId ?? undefined,
      });
    },
    [executeTutorTurn]
  );

  const handleTryAgainLocal = useCallback(
    (local: LocalInterruptedTurnState) => {
      if (
        stateRef.current.isStreaming ||
        stateRef.current.runningTurn ||
        !stateRef.current.sessionId ||
        stateRef.current.assessmentLock
      ) {
        return;
      }
      const promptText = getMessagePlainText(local.userMessage);
      void executeTutorTurn({
        userText: promptText,
        existingUserMessage: local.userMessage,
        logicalTurnId: local.logicalTurnId,
        retry: true,
        anchorSeq: local.anchorSeq,
        submissionId: local.submissionId,
        widgetEvent: local.widgetEvent,
      });
    },
    [executeTutorTurn]
  );

  const widgetCallbacks = useMemo<WidgetCallbacksValue>(
    () => ({
      onDraftChange: handleDraftChange,
      onRunSimulation: handleRunSimulation,
      onStepSimulation: handleStepSimulation,
      onSubmitConceptCheck: handleSubmitConceptCheck,
      onValidateConfig: handleValidateConfig,
      onResetConfigFile: handleResetConfigFile,
      onCommitScenarioStage: handleScenarioAction,
      onResetScenarioWalkthrough: handleResetScenario,
      onRefreshSurfaceState: handleRefreshSurfaceState,
      onClearSurfaceDraft: clearDraft,
      signInHref: `/sign-in?returnTo=${encodeURIComponent(`/attempts/${attemptId}/debrief`)}`,
      onAskTutorAboutElement: handleAskTutorAboutElement,
      onTriggerCheckpoint: handleTriggerCheckpoint,
      isTutorStreaming: isStreaming,
      citations,
      onOpenCitation: handleOpenCitation,
      dirtyDraftOverlay,
    }),
    [
      attemptId,
      handleDraftChange,
      handleRunSimulation,
      handleStepSimulation,
      handleSubmitConceptCheck,
      handleValidateConfig,
      handleResetConfigFile,
      handleScenarioAction,
      handleResetScenario,
      handleRefreshSurfaceState,
      clearDraft,
      handleAskTutorAboutElement,
      handleTriggerCheckpoint,
      isStreaming,
      citations,
      handleOpenCitation,
      dirtyDraftOverlay,
    ]
  );

  const referencedInlineIds = useMemo(() => {
    const set = new Set<string>();
    for (const msg of messages) {
      for (const id of getMessageInlineSurfaceIds(msg)) {
        set.add(id);
      }
    }
    return set;
  }, [messages]);

  const unreferencedInlineSurfaces = useMemo(
    () => inlineSurfaces.filter((s) => !referencedInlineIds.has(s.surfaceId)),
    [inlineSurfaces, referencedInlineIds]
  );

  // Every reply on the page counts, also one that is still running or was stopped.
  const sourcesInUse = useMemo(
    () =>
      citedSources(
        [
          ...messages.filter((m) => m.role === 'assistant').map(getMessagePlainText),
          ...unfinishedTurns.map((t) => t.partialAssistantText ?? ''),
          runningTurn?.partialAssistantText ?? '',
          localInterruptedTurn?.partialAssistantText ?? '',
          liveTurn?.assistantText ?? '',
        ],
        citations
      ),
    [messages, unfinishedTurns, runningTurn, localInterruptedTurn, liveTurn, citations]
  );

  const activeCitation = useMemo(
    () => citations.find((c) => c.index === activeCitationIndex),
    [citations, activeCitationIndex]
  );

  const isMockExamDebrief = debriefSummary?.formKind === 'mock_exam';

  const starterPrompts = useMemo(() => {
    if (focusedItem) {
      return [
        `Walk me through why the right answer works on Question ${focusedItem.questionNumber}.`,
        `What rule should I remember for ${formatExamObjectiveLabel(focusedItem.primaryTaskStatementId)}?`,
        `Give me a similar practice question for Question ${focusedItem.questionNumber}.`,
      ];
    }
    if (debriefSummary?.overallScore.isPerfectScore) {
      return [
        'What rule should I remember for edge cases here?',
        'Give me a similar practice question to stretch my understanding.',
      ];
    }
    if (isMockExamDebrief) {
      const firstWeakScenario = debriefSummary?.mockSummary?.scenarioBreakdown.find(
        (sc) => sc.missed > 0
      );
      const scenarioPrompt = firstWeakScenario
        ? `Walk me through what I missed in ${formatScenarioHeading(firstWeakScenario.scenarioNumber, firstWeakScenario.title)}.`
        : 'Walk me through why the right answers work on my missed questions.';
      return [
        'Walk me through my biggest area to review first.',
        scenarioPrompt,
        'Give me a similar practice question on my weakest exam objective.',
      ];
    }
    const topicSubject = debriefSummary?.topicTitle;
    return [
      'Walk me through why the right answer works on my missed questions.',
      topicSubject
        ? `What rules should I remember for ${topicSubject}?`
        : 'What rule should I remember for this?',
      'Give me a similar practice question on what I missed.',
    ];
  }, [
    focusedItem,
    debriefSummary?.overallScore.isPerfectScore,
    debriefSummary?.mockSummary?.scenarioBreakdown,
    debriefSummary?.topicTitle,
    isMockExamDebrief,
  ]);

  const renderConflictBanner = (surfaceId: string) => {
    if (!draftConflicts[surfaceId]) return null;
    return (
      <DraftConflictBanner
        surfaceId={surfaceId}
        variant="debrief"
        onKeepLocal={() => void handleResolveConflictKeepLocal(surfaceId)}
        onUseOther={() => handleResolveConflictUseServer(surfaceId)}
      />
    );
  };

  const renderFallbackBanner = (fb: DataWidgetFallbackPayload, key: string) => (
    <div
      key={key}
      role="status"
      data-testid="widget-fallback-banner"
      className="panel border-l-2 border-l-warn p-4 text-ui"
    >
      <p className="font-medium text-ink">Extra practice unavailable</p>
      <p className="mt-1 text-ink-muted">
        This practice activity could not load right now. Your summary and open tabs were kept
        intact.
      </p>
      {fb.canRetry && (
        <button
          type="button"
          disabled={isStreaming}
          onClick={() =>
            handleSendMessage('Please try opening that extra practice activity again.')
          }
          data-testid="widget-fallback-retry"
          className="btn-secondary mt-3"
        >
          Try again
        </button>
      )}
    </div>
  );

  const showLiveThinking = isStreaming || (pollingLiveReply && runningTurn !== null);
  const tutorBusy = isStreaming || runningTurn !== null;

  const orderedTranscript = useMemo(
    () =>
      buildOrderedTutorTranscript({
        messages,
        messageSeqs,
        messageStatuses,
        liveTurn,
        runningTurn: isStreaming ? null : runningTurn,
        unfinishedTurns,
        latestRetryableTurnId,
        localInterruptedTurn,
        retryDismissed,
      }),
    [
      messages,
      messageSeqs,
      messageStatuses,
      liveTurn,
      isStreaming,
      runningTurn,
      unfinishedTurns,
      latestRetryableTurnId,
      localInterruptedTurn,
      retryDismissed,
    ]
  );

  const tutorColumn = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={tutorScrollRef}
        style={{ overflowAnchor: 'none' }}
        onScroll={(e) => {
          const container = e.currentTarget;
          const prevScrollTop = tutorScrollTopRef.current;
          const nextScrollTop = container.scrollTop;
          tutorScrollTopRef.current = nextScrollTop;
          const nearEnd = measureTutorScrolledNearEnd(container, chatEndRef.current);
          isTutorPinnedToBottomRef.current = computeNextTutorPinnedState({
            wasPinned: isTutorPinnedToBottomRef.current,
            prevScrollTop,
            scrollTop: nextScrollTop,
            nearEnd,
          });
        }}
        data-testid="debrief-tutor-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div
          className={`mx-auto flex w-full flex-col gap-4 px-5 py-4 sm:px-7 sm:py-5 ${
            hasStage ? 'max-w-2xl' : 'max-w-4xl'
          }`}
        >
          <header className="space-y-2" data-release-id={pinnedReleaseId || undefined}>
            <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
              <ol className="flex flex-wrap items-center gap-2">
                <li>
                  <Link href="/course" className="hover:text-ink hover:underline underline-offset-4">
                    Course
                  </Link>
                </li>
                {isMockExamDebrief ? (
                  <>
                    <li aria-hidden="true">/</li>
                    <li>
                      <Link
                        href="/mocks"
                        className="hover:text-ink hover:underline underline-offset-4"
                      >
                        Mock exams
                      </Link>
                    </li>
                  </>
                ) : (
                  debriefSummary?.topicUrl && (
                    <>
                      <li aria-hidden="true">/</li>
                      <li>
                        <Link
                          href={debriefSummary.topicUrl}
                          className="hover:text-ink hover:underline underline-offset-4"
                        >
                          {debriefSummary.topicTitle?.trim() || 'Topic'}
                        </Link>
                      </li>
                    </>
                  )
                )}
                <li aria-hidden="true">/</li>
                <li>
                  <Link
                    href={`/attempts/${encodeURIComponent(attemptId)}/results`}
                    data-testid="debrief-back-to-results"
                    className="hover:text-ink hover:underline underline-offset-4"
                  >
                    Results
                  </Link>
                </li>
                <li aria-hidden="true">/</li>
                <li aria-current="page" className="text-ink">
                  Go over your mistakes
                </li>
              </ol>
            </nav>

            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h1 className="font-display text-title text-balance text-ink">
                {debriefSummary?.formTitle ||
                  (isMockExamDebrief ? 'Mock exam review' : 'Topic test review')}
              </h1>
              <p
                data-testid="debrief-workspace-ungraded-note"
                className="text-note text-ink-muted"
              >
                {debriefSummary?.ungradedDrillsNote ?? 'Extra practice'}
              </p>
            </div>
          </header>

          {/* Verified Official Sources Bar */}
          {sourcesInUse.length > 0 && (
            <section
              aria-label="Verified official sources"
              data-testid="debrief-citations-bar"
              className="flex flex-wrap items-center gap-2"
            >
              <span className="text-note text-ink-faint">Verified sources:</span>
              {sourcesInUse.map((c) => (
                <button
                  key={c.index}
                  type="button"
                  popoverTarget={SOURCE_CARD_ID}
                  data-citation-index={c.index}
                  onClick={(e) => handleOpenCitation(c.index, e.currentTarget)}
                  title={sourceName(c).label}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-line-strong bg-raised px-2.5 py-1 text-note tabular-nums text-ink-muted transition-colors hover:bg-raised-hover hover:text-ink sm:min-h-8 sm:min-w-8"
                  aria-label={`Source ${c.index}: ${sourceName(c).label}`}
                >
                  {c.index}
                </button>
              ))}
            </section>
          )}

          {/* Conversation & Inline Extra Practice */}
          <section aria-label="Tutor conversation" className="flex min-w-0 flex-col gap-6 pb-4">
            {orderedTranscript.length === 0 && !tutorBusy && (
              <div className="panel p-5">
                <p className="text-ui text-ink-muted">
                  Ask about any missed or flagged question, or ask for extra practice.
                </p>
                <div className="mt-4 flex flex-wrap gap-2.5">
                  {starterPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={Boolean(assessmentLock) || tutorBusy}
                      onClick={() => handleSendMessage(prompt)}
                      className="min-h-11 rounded-xl border border-line-strong bg-raised px-3.5 py-2.5 text-left text-ui text-ink transition-colors hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {orderedTranscript.map((item) => {
              if (item.kind === 'message') {
                const msg = item.message;
                const isUser = msg.role === 'user';
                const text = getMessagePlainText(msg);
                const inlineIds = getMessageInlineSurfaceIds(msg);
                const fallbacks = getMessageFallbacks(msg);
                if (!text && inlineIds.length === 0 && fallbacks.length === 0) return null;

                return (
                  <div
                    key={msg.id}
                    data-testid={isUser ? 'message-user' : 'message-assistant'}
                    className={isUser ? 'flex justify-end' : 'flex min-w-0 flex-col gap-4'}
                  >
                    <span className="sr-only">{isUser ? 'You said' : 'Tutor said'}</span>
                    {isUser ? (
                      <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                        {text}
                      </p>
                    ) : (
                      <>
                        {text && (
                          <CitationText
                            compact
                            text={text}
                            citations={citations}
                            onOpenCitation={handleOpenCitation}
                          />
                        )}
                        {item.status === 'stopped' && (
                          <p
                            role="status"
                            data-testid="tutor-status-notice"
                            className="text-note text-ink-faint"
                          >
                            Stopped
                          </p>
                        )}
                        {fallbacks.map((fb, i) => renderFallbackBanner(fb, `${msg.id}-fb-${i}`))}
                        {inlineIds.map((id) => {
                          const liveSurface = inlineSurfaces.find((s) => s.surfaceId === id);
                          if (!liveSurface) return null;
                          return (
                            <div key={id} data-testid={`inline-surface-${id}`}>
                              {renderConflictBanner(id)}
                              <DynamicA2uiSurface
                                surface={liveSurface}
                                onContinueInChat={() => setMobilePane('tutor')}
                              />
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>
                );
              }

              if (item.kind === 'live') {
                const userText = item.userMessage ? getMessagePlainText(item.userMessage) : '';
                return (
                  <React.Fragment key={`live_${item.logicalTurnId}`}>
                    {userText && (
                      <div data-testid="message-user" className="flex justify-end">
                        <span className="sr-only">You said</span>
                        <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                          {userText}
                        </p>
                      </div>
                    )}
                    {item.assistantText && (
                      <div data-testid="message-assistant-streaming" className="flex min-w-0 flex-col gap-2">
                        <CitationText
                          compact
                          text={item.assistantText}
                          citations={citations}
                          onOpenCitation={handleOpenCitation}
                        />
                      </div>
                    )}
                  </React.Fragment>
                );
              }

              if (item.kind === 'running') {
                const userText = item.turn.userMessage
                  ? getMessagePlainText(item.turn.userMessage)
                  : '';
                const partialText = item.turn.partialAssistantText ?? '';
                return (
                  <React.Fragment key={`running_${item.turn.id}`}>
                    {userText && (
                      <div data-testid="message-user" className="flex justify-end">
                        <span className="sr-only">You said</span>
                        <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                          {userText}
                        </p>
                      </div>
                    )}
                    {partialText && (
                      <div data-testid="message-assistant-streaming" className="flex min-w-0 flex-col gap-2">
                        <CitationText
                          compact
                          text={partialText}
                          citations={citations}
                          onOpenCitation={handleOpenCitation}
                        />
                      </div>
                    )}
                  </React.Fragment>
                );
              }

              if (item.kind === 'unfinished') {
                const userText = item.turn.userMessage
                  ? getMessagePlainText(item.turn.userMessage)
                  : '';
                const partialText = item.turn.partialAssistantText ?? '';
                const isStoppedEarly = item.turn.status === 'stopped';
                return (
                  <React.Fragment key={`unfinished_${item.turn.id}`}>
                    {userText && (
                      <div data-testid="message-user" className="flex justify-end">
                        <span className="sr-only">You said</span>
                        <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                          {userText}
                        </p>
                      </div>
                    )}
                    {partialText && (
                      <div data-testid="message-assistant" className="flex min-w-0 flex-col gap-2">
                        <span className="sr-only">Tutor said</span>
                        <CitationText
                          compact
                          text={partialText}
                          citations={citations}
                          onOpenCitation={handleOpenCitation}
                        />
                      </div>
                    )}
                    {isStoppedEarly ? (
                      <div className="flex flex-col items-start gap-2">
                        <p
                          role="status"
                          data-testid="tutor-status-notice"
                          className="text-note text-ink-faint"
                        >
                          Stopped before the reply began.
                        </p>
                        {item.canTryAgain && !tutorBusy && (
                          <button
                            type="button"
                            disabled={Boolean(assessmentLock) || tutorBusy}
                            onClick={() => handleTryAgainTurn(item.turn)}
                            className="btn-secondary"
                            data-testid="tutor-try-again-button"
                          >
                            Try again
                          </button>
                        )}
                      </div>
                    ) : (
                      item.canTryAgain &&
                      !tutorBusy && (
                        <div
                          role="alert"
                          data-testid="tutor-turn-error"
                          className="panel border-l-2 border-l-bad p-4 text-ui text-ink"
                        >
                          <p>{TUTOR_REPLY_INTERRUPTED_MESSAGE}</p>
                          <button
                            type="button"
                            disabled={Boolean(assessmentLock) || tutorBusy}
                            onClick={() => handleTryAgainTurn(item.turn)}
                            className="btn-secondary mt-3"
                            data-testid="tutor-try-again-button"
                          >
                            Try again
                          </button>
                        </div>
                      )
                    )}
                  </React.Fragment>
                );
              }

              // item.kind === 'local_interrupted'
              const localUserText = getMessagePlainText(item.local.userMessage);
              const localPartialText = item.local.partialAssistantText;
              return (
                <React.Fragment key={`local_${item.local.logicalTurnId}`}>
                  {localUserText && (
                    <div data-testid="message-user" className="flex justify-end">
                      <span className="sr-only">You said</span>
                      <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                        {localUserText}
                      </p>
                    </div>
                  )}
                  {localPartialText && (
                    <div data-testid="message-assistant" className="flex min-w-0 flex-col gap-2">
                      <span className="sr-only">Tutor said</span>
                      <CitationText
                        compact
                        text={localPartialText}
                        citations={citations}
                        onOpenCitation={handleOpenCitation}
                      />
                      {item.local.kind === 'stopped_partial' && (
                        <p
                          role="status"
                          data-testid="tutor-status-notice"
                          className="text-note text-ink-faint"
                        >
                          Stopped
                        </p>
                      )}
                    </div>
                  )}
                  {item.local.kind === 'stopped_early' ? (
                    <div className="flex flex-col items-start gap-2">
                      <p
                        role="status"
                        data-testid="tutor-status-notice"
                        className="text-note text-ink-faint"
                      >
                        Stopped before the reply began.
                      </p>
                      {item.canTryAgain && !tutorBusy && (
                        <button
                          type="button"
                          disabled={Boolean(assessmentLock) || tutorBusy}
                          onClick={() => handleTryAgainLocal(item.local)}
                          className="btn-secondary"
                          data-testid="tutor-try-again-button"
                        >
                          Try again
                        </button>
                      )}
                    </div>
                  ) : item.local.kind === 'interrupted' ? (
                    item.canTryAgain &&
                    !tutorBusy && (
                      <div
                        role="alert"
                        data-testid="tutor-turn-error"
                        className="panel border-l-2 border-l-bad p-4 text-ui text-ink"
                      >
                        <p>{TUTOR_REPLY_INTERRUPTED_MESSAGE}</p>
                        <button
                          type="button"
                          disabled={Boolean(assessmentLock) || tutorBusy}
                          onClick={() => handleTryAgainLocal(item.local)}
                          className="btn-secondary mt-3"
                          data-testid="tutor-try-again-button"
                        >
                          Try again
                        </button>
                      </div>
                    )
                  ) : null}
                </React.Fragment>
              );
            })}

            {unreferencedInlineSurfaces.map((s) => (
              <div key={s.surfaceId} data-testid={`inline-surface-${s.surfaceId}`}>
                {renderConflictBanner(s.surfaceId)}
                <DynamicA2uiSurface
                  surface={s}
                  onContinueInChat={() => setMobilePane('tutor')}
                />
              </div>
            ))}

            {isStreaming && liveFallbacks.map((fb, i) => renderFallbackBanner(fb, `live-fb-${i}`))}

            {showLiveThinking && (
              <div className="flex flex-col gap-1.5">
                <p
                  role="status"
                  data-testid="tutor-reasoning-status"
                  className="text-ui text-ink-muted"
                >
                  Tutor is thinking…
                </p>
                {stillWorking && (
                  <p
                    role="status"
                    data-testid="tutor-still-working"
                    className="text-note text-warn"
                  >
                    Still working on a grounded reply… You can stop anytime.
                  </p>
                )}
              </div>
            )}

            {statusNotice && !tutorBusy && (
              <p
                role="status"
                data-testid="tutor-status-notice"
                className="text-note text-ink-faint"
              >
                {statusNotice}
              </p>
            )}

            {draftSyncNotice && (
              <p role="status" data-testid="draft-sync-notice" className="text-note text-ok">
                {draftSyncNotice}
              </p>
            )}

            {runningTurn && !showLiveThinking && (
              <div
                role="status"
                data-testid="running-reply-banner"
                className="panel p-4 text-ui"
              >
                <p className="text-ink">The Tutor is still working on an earlier reply.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleStopRunningTurn()}
                    className="btn-secondary"
                  >
                    Stop reply
                  </button>
                  <button
                    type="button"
                    onClick={() => void refreshExistingDebrief(sessionId)}
                    className="btn-quiet"
                  >
                    Check again
                  </button>
                </div>
              </div>
            )}

            {incompleteTurn && !tutorBusy && (
              <div
                role="alert"
                data-testid="incomplete-reply-banner"
                className="panel border-l-2 border-l-warn p-4 text-ui"
              >
                <p className="text-ink">
                  {incompleteTurn.status === 'incomplete_length'
                    ? 'The Tutor reply hit its length ceiling before finishing. Your message is saved safely.'
                    : 'The Tutor returned an empty reply. Your message is saved safely.'}
                </p>
                <button
                  type="button"
                  disabled={Boolean(assessmentLock) || tutorBusy}
                  onClick={handleRetryIncomplete}
                  className="btn-secondary mt-3"
                  data-testid="retry-reply-button"
                >
                  Retry reply
                </button>
              </div>
            )}

            {turnError && !tutorBusy && (
              <div
                role="alert"
                data-testid="tutor-turn-error"
                className="panel border-l-2 border-l-bad p-4 text-ui text-ink"
              >
                {turnError}
              </div>
            )}

            <div ref={chatEndRef} />
          </section>
        </div>
      </div>

      {/* Focused Question Context Strip + Bottom Composer */}
      <div className="shrink-0 border-t border-line bg-canvas px-4 py-2.5 sm:px-6">
        <div className={`mx-auto w-full space-y-2 ${hasStage ? 'max-w-2xl' : 'max-w-4xl'}`}>
          {focusedItem && (
            <div
              tabIndex={focusedItemCollapsed ? undefined : 0}
              role="region"
              aria-label={`Focused Question ${focusedItem.questionNumber}`}
              data-testid="debrief-focused-item-card"
              data-focus-position={focusedItem.itemPosition}
              className={`rounded-xl border border-line bg-surface px-3.5 ${
                focusedItemCollapsed
                  ? 'py-2'
                  : 'max-h-[min(32vh,16rem)] overflow-y-auto overscroll-contain py-2.5'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 truncate text-note font-medium text-ink-muted tabular-nums">
                  <span className="text-ink">Question {focusedItem.questionNumber}</span>
                  {focusedItem.scenarioNumber ? ` · Scenario ${focusedItem.scenarioNumber}` : ''}
                  {' · '}
                  {formatExamObjectiveLabel(focusedItem.primaryTaskStatementId)}
                </p>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-expanded={!focusedItemCollapsed}
                    aria-controls={focusedItemCollapsed ? undefined : 'debrief-focused-item-details'}
                    aria-label={
                      focusedItemCollapsed
                        ? 'Expand focused question'
                        : 'Collapse focused question'
                    }
                    data-testid="toggle-focused-item-collapse"
                    onClick={() => setFocusedItemCollapsed((prev) => !prev)}
                    className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-raised hover:text-ink sm:min-h-8 sm:min-w-8"
                  >
                    <ChevronDown
                      aria-hidden="true"
                      className={`size-4 transition-transform ${
                        focusedItemCollapsed ? '' : 'rotate-180'
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    aria-label="Clear focused question"
                    data-testid="clear-focused-item"
                    onClick={() => setCardFocus(null)}
                    className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-raised hover:text-ink sm:min-h-8 sm:min-w-8"
                  >
                    <X aria-hidden="true" className="size-4" />
                  </button>
                </div>
              </div>

              {!focusedItemCollapsed && (
                <div
                  id="debrief-focused-item-details"
                  className="mt-2 space-y-2.5 border-t border-line pt-2.5"
                >
                  <PlainMarkdown
                    text={focusedItem.stemMarkdown}
                    className="space-y-1.5 text-ui text-ink"
                  />
                  <FocusedItemPicks item={focusedItem} />

                  {focusedItem.explanationSummary && (
                    <div
                      data-testid="debrief-focused-item-rationale"
                      className="space-y-1"
                    >
                      <p className="text-note font-medium text-ink-faint">Explanation</p>
                      <PlainMarkdown
                        text={focusedItem.explanationSummary}
                        className="space-y-1.5 text-ui text-ink-body"
                      />
                    </div>
                  )}

                  <FocusedItemStepLinks item={focusedItem} />

                  {focusedScenario && (
                    <details
                      data-testid="debrief-focused-scenario-context"
                      className="group border-t border-line pt-2"
                    >
                      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-ui font-medium text-ink select-none [&::-webkit-details-marker]:hidden sm:min-h-8">
                        <span>
                          {formatScenarioHeading(
                            focusedScenario.scenarioNumber,
                            focusedScenario.title
                          )}
                        </span>
                        <ChevronDown
                          aria-hidden="true"
                          className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                        />
                      </summary>
                      <div
                        role="region"
                        aria-label="Scenario text"
                        className="mt-1.5 text-ui text-ink-body"
                      >
                        <PlainMarkdown
                          text={focusedScenario.bodyMarkdown}
                          className="space-y-1.5"
                        />
                      </div>
                    </details>
                  )}

                  {(() => {
                    const verifiedFocusedRefs = focusedItem.sourceRefs.filter((r) =>
                      isAllowedOfficialUrl(r.url)
                    );
                    if (verifiedFocusedRefs.length === 0) return null;
                    return (
                      <div
                        data-testid="debrief-focused-item-sources"
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2 text-note"
                      >
                        <span className="text-ink-faint">Official sources:</span>
                        {verifiedFocusedRefs.map((ref) => (
                          <a
                            key={ref.url}
                            href={ref.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-11 items-center gap-1 font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover break-words sm:min-h-6"
                          >
                            <span>{ref.label}</span>
                            <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                          </a>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className={`w-full ${TUTOR_COMPOSER_SHELL_CLASS}`}
          >
            <label htmlFor="debrief-tutor-composer" className="sr-only">
              Message the Tutor
            </label>
            <textarea
              ref={composerRef}
              id="debrief-tutor-composer"
              rows={1}
              enterKeyHint="send"
              value={composerInput}
              onChange={(e) => handleComposerChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              placeholder="Ask about a question"
              className={`${TUTOR_COMPOSER_TEXTAREA_CLASS} [field-sizing:content]`}
            />
            {showLiveThinking ? (
              <button
                type="button"
                onClick={() => void handleStopTurn()}
                className="btn-secondary"
                data-testid="tutor-stop-button"
              >
                Stop
              </button>
            ) : (() => {
              const activeStageSurface =
                stageSurfaces.find((s) => s.surfaceId === activeStageSurfaceId) ??
                stageSurfaces[0] ??
                null;
              const hasActiveInteractiveDrill =
                Boolean(activeStageSurface) &&
                activeStageSurface.widgetKind !== 'debrief_summary';
              const sendReady =
                Boolean(composerInput.trim()) && Boolean(sessionId) && !assessmentLock && !tutorBusy;
              return (
                <button
                  type="submit"
                  disabled={!sendReady}
                  className={
                    !hasActiveInteractiveDrill
                      ? 'btn-primary'
                      : sendReady
                        ? 'inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-ink-muted bg-raised-hover px-5 py-2 text-ui leading-tight font-semibold text-ink transition-colors hover:border-ink hover:bg-raised sm:min-h-10'
                        : 'btn-secondary'
                  }
                  data-testid="tutor-send-button"
                >
                  Send
                </button>
              );
            })()}
          </form>
        </div>
      </div>
    </div>
  );

  // Persistent Stage Panel anchored by server-built DebriefSummary + any remedial Drills
  const hasMultipleStageTabs = stageSurfaces.length > 1;
  const stageColumn = hasStage ? (
    <section
      aria-label="Summary and practice workspace"
      data-testid="stage-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas lg:border-l lg:border-line"
    >
      {hasMultipleStageTabs && (
        <div
          role="tablist"
          aria-label="Open tabs"
          data-testid="stage-tab-list"
          onKeyDown={handleTabListKeyDown}
          className="flex shrink-0 items-center gap-5 overflow-x-auto border-b border-line bg-surface px-4 sm:px-6"
        >
          {stageSurfaces.map((surface) => {
            const isActive = surface.surfaceId === activeStageSurfaceId;
            const isDirty = Boolean(dirtyDraftOverlay[surface.surfaceId]);
            const hasConflict = Boolean(draftConflicts[surface.surfaceId]);
            return (
              <button
                key={surface.surfaceId}
                type="button"
                role="tab"
                id={`stage-tab-${surface.surfaceId}`}
                aria-selected={isActive}
                tabIndex={isActive ? 0 : -1}
                aria-controls={`stage-tabpanel-${surface.surfaceId}`}
                data-testid={`stage-tab-${surface.surfaceId}`}
                onClick={() => handleSwitchStageTab(surface.surfaceId)}
                className="tab inline-flex items-center gap-2 whitespace-nowrap"
              >
                <span>{surface.title}</span>
                {(hasConflict || isDirty) && (
                  <>
                    <span
                      aria-hidden="true"
                      className={`size-2 rounded-full ${hasConflict ? 'bg-warn' : 'bg-accent'}`}
                    />
                    <span className="sr-only">{hasConflict ? 'Conflict' : 'Unsaved edits'}</span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {stageSurfaces.map((surface) => {
          const isActive = !hasMultipleStageTabs || surface.surfaceId === activeStageSurfaceId;
          return (
            <div
              key={surface.surfaceId}
              id={`stage-tabpanel-${surface.surfaceId}`}
              role={hasMultipleStageTabs ? 'tabpanel' : undefined}
              aria-labelledby={hasMultipleStageTabs ? `stage-tab-${surface.surfaceId}` : undefined}
              hidden={!isActive}
              inert={!isActive}
              data-testid={`stage-tabpanel-${surface.surfaceId}`}
              data-active={isActive ? 'true' : 'false'}
              ref={(el) => {
                if (el) {
                  stagePanelRefs.current.set(surface.surfaceId, el);
                } else {
                  stagePanelRefs.current.delete(surface.surfaceId);
                }
              }}
              onScroll={(e) => {
                stageScrollTopsRef.current.set(surface.surfaceId, e.currentTarget.scrollTop);
              }}
              className={
                isActive
                  ? 'min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-6'
                  : 'hidden'
              }
            >
              {renderConflictBanner(surface.surfaceId)}
              <DynamicA2uiSurface
                surface={surface}
                onContinueInChat={() => {
                  handleSwitchMobilePane('tutor');
                  showTutorPane('tab');
                }}
              />
            </div>
          );
        })}
      </div>
    </section>
  ) : null;

  // On phones the panes are tabs, and the one off screen must not be reachable.
  const paneProps = (pane: 'tutor' | 'stage') => {
    const hidden = !isDesktop && mobilePane !== pane;
    return {
      id: `debrief-pane-${pane}`,
      inert: hidden,
      'aria-hidden': hidden || undefined,
      ...(isDesktop ? {} : { role: 'tabpanel', 'aria-labelledby': `debrief-tab-${pane}` }),
    };
  };

  return (
    <WidgetCallbacksContext.Provider value={widgetCallbacks}>
      <div
        data-testid="debrief-workspace"
        data-session-id={sessionId}
        className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink"
      >
        <div className="shrink-0">
          <TopNav learnerEmail={learnerEmail} />
        </div>

        {/* Calm Cross-Tab Assessment Lock Banner */}
        {assessmentLock && (
          <AssessmentLockBanner
            lock={assessmentLock}
            checking={checkingLock}
            onCheckAgain={() => void checkAssessmentLockStatus()}
          />
        )}

        {/* Calm Dependency Degradation / Quota / Outage Notice */}
        {degradationNotice && (
          <DegradationNotice
            mode={degradationNotice.mode}
            message={degradationNotice.message}
            retryAfterSeconds={degradationNotice.retryAfterSeconds}
            limit={degradationNotice.limit}
            onRetry={
              degradationNotice.mode === 'lithosai_unavailable' &&
              composerInput.trim() &&
              !isStreaming
                ? () => handleSendMessage()
                : undefined
            }
            onDismiss={() => setDegradationNotice(null)}
          />
        )}

        {/* Mobile Tutor | Summary Switcher (sticky under TopNav on < lg) */}
        {!loading && !sessionError && hasStage && (
          <div
            role="tablist"
            aria-label="Workspace view"
            data-testid="mobile-pane-switcher"
            onKeyDown={handleTabListKeyDown}
            className="flex shrink-0 items-center gap-6 border-b border-line bg-surface px-5 lg:hidden"
          >
            <button
              type="button"
              role="tab"
              id="debrief-tab-tutor"
              aria-controls="debrief-pane-tutor"
              aria-selected={mobilePane === 'tutor'}
              tabIndex={mobilePane === 'tutor' ? 0 : -1}
              ref={mobileTutorTabRef}
              data-testid="mobile-tab-tutor"
              onClick={() => handleSwitchMobilePane('tutor')}
              className="tab"
            >
              Tutor
            </button>
            <button
              type="button"
              role="tab"
              id="debrief-tab-stage"
              aria-controls="debrief-pane-stage"
              aria-selected={mobilePane === 'stage'}
              tabIndex={mobilePane === 'stage' ? 0 : -1}
              data-testid="mobile-tab-stage"
              onClick={() => handleSwitchMobilePane('stage')}
              className="tab"
            >
              Summary ({stageSurfaces.length})
            </button>
          </div>
        )}

        <main
          id="main-content"
          tabIndex={-1}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {loading ? (
            <div className="page py-12">
              <p role="status" className="text-ui text-ink-muted">
                Opening your review…
              </p>
            </div>
          ) : sessionError ? (
            <div className="page py-8">
              <div role="alert" className="panel border-l-2 border-l-bad p-6">
                <p className="text-ui text-ink">{sessionError}</p>
                <div className="action-row mt-4">
                  <button
                    type="button"
                    onClick={() => void openOrResumeDebrief(false)}
                    className="btn-secondary"
                  >
                    Try again
                  </button>
                  <Link
                    href={`/attempts/${encodeURIComponent(attemptId)}/results`}
                    className="btn-quiet"
                  >
                    Back to results
                  </Link>
                </div>
              </div>
            </div>
          ) : !sessionId && assessmentLock ? (
            <div className="page py-12 sm:py-16">
              <div className="max-w-[62ch]">
                <h1 className="font-display text-display text-ink">
                  Paused during your active test
                </h1>
                <p className="mt-4 text-lead text-ink-muted">
                  Finish or abandon your active test to go over your mistakes with the Tutor.
                </p>
                <div className="action-row mt-8">
                  <Link href={assessmentLock.resumeUrl} className="btn-primary">
                    Resume active attempt
                  </Link>
                  <Link
                    href={`/attempts/${encodeURIComponent(attemptId)}/results`}
                    className="btn-quiet"
                  >
                    Back to results
                  </Link>
                </div>
              </div>
            </div>
          ) : !hasStage ? (
            tutorColumn
          ) : (
            <div className="relative flex min-h-0 flex-1 overflow-hidden lg:flex-row">
              <div
                {...paneProps('tutor')}
                data-testid="workspace-tutor-pane"
                className={`flex min-h-0 min-w-0 flex-col lg:w-[46%] lg:shrink-0 ${
                  mobilePane === 'tutor' ? 'max-lg:flex-1' : 'max-lg:hidden'
                }`}
              >
                {tutorColumn}
              </div>

              <div
                {...paneProps('stage')}
                data-testid="workspace-stage-pane"
                className={`flex min-h-0 min-w-0 flex-1 flex-col ${
                  mobilePane === 'stage' ? '' : 'max-lg:hidden'
                }`}
              >
                {stageColumn}
              </div>
            </div>
          )}
        </main>

        <SourceCard citation={activeCitation} excerpt={activeCitationExcerpt} />
      </div>
    </WidgetCallbacksContext.Provider>
  );
}
