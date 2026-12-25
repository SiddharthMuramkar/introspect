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
import type {
  CitationRecord,
  DataA2uiPayload,
  DataTurnStatusPayload,
  LessonNextStepDTO,
  LessonProgressDTO,
  LessonQuizQuestionMetaDTO,
  LessonViewMode,
  PersistedSurfaceDTO,
  RpcRequest,
  RpcResponse,
  SessionStateResponse,
  SimulationConfigDraft,
  StepWidgetLoadErrorDTO,
  SurfaceProjection,
  SurfaceStatePatchResponse,
  TeachingBeatDTO,
  TurnSummaryDTO,
  WidgetActionEvent,
} from '@/lib/contracts';
import {
  CCAF_CATALOG_ID,
  makeInlineSurfaceId,
  makeStageSurfaceId,
} from '@/lib/a2ui/ccaf-catalog-shared';
import {
  applyNestedDraftPatch,
  clearLocalSurfaceDraft,
  ensureBrowserDraftScopeForLearner,
  flushSurfaceDraftKeepalive,
  readLocalSurfaceDraft,
  threeWayMergeDraftState,
  writeLocalSurfaceDraft,
  type DraftFieldConflict,
} from '@/lib/a2ui/draft-sync';
import { DynamicA2uiSurface } from '@/components/a2ui/DynamicA2uiSurface';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/ccaf-catalog-react';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import type { DependencyDegradationMode } from '@/lib/limits/degradation';
import { Logo } from '@/components/chrome/Logo';
import { TopNav } from '@/components/chrome/TopNav';
import { AssessmentLockBanner } from './AssessmentLockBanner';
import { CitationText } from './CitationText';
import { DegradationNotice } from './DegradationNotice';
import { LessonEndScreen, LessonQuizPanel } from './LessonQuizPanel';
import { SOURCE_CARD_ID, SourceCard } from './SourceCard';

const VALID_DEGRADATION_MODES = new Set<DependencyDegradationMode>([
  'lithosai_unavailable',
  'quota_exceeded',
  'guest_limit_reached',
  'spend_cap_reached',
  'answer_disclosure_paused',
  'pinecone_unavailable',
  'pinecone_ru_capped',
  'neon_unavailable',
  'auth_provider_unavailable',
]);

// Deduplicate concurrent initial GET /api/lesson/session calls per lessonId (e.g. React
// StrictMode dev-mode double mount) so a brand-new visitor only mints one guest cookie.
type SessionFetchOutcome = {
  status: number;
  body: unknown;
};
const inflightInitialSessionFetches = new Map<string, Promise<SessionFetchOutcome>>();

function fetchLessonSessionOnce(lessonId: string): Promise<SessionFetchOutcome> {
  const existing = inflightInitialSessionFetches.get(lessonId);
  if (existing) return existing;
  const promise = fetch(`/api/lesson/session?lessonId=${encodeURIComponent(lessonId)}`, {
    cache: 'no-store',
    credentials: 'same-origin',
  })
    .then(async (res) => ({
      status: res.status,
      body: await res.json().catch(() => null),
    }))
    .finally(() => {
      inflightInitialSessionFetches.delete(lessonId);
    });
  inflightInitialSessionFetches.set(lessonId, promise);
  return promise;
}

interface DegradationNoticeState {
  mode: DependencyDegradationMode;
  message: string | null;
  retryAfterSeconds: number | null;
}

function extractDegradationNotice(
  payload: unknown
): DegradationNoticeState | null {
  if (!isRecord(payload)) return null;
  const mode = payload.degradationMode;
  if (typeof mode !== 'string' || !VALID_DEGRADATION_MODES.has(mode as DependencyDegradationMode)) {
    return null;
  }
  return {
    mode: mode as DependencyDegradationMode,
    message: typeof payload.error === 'string' ? payload.error : null,
    retryAfterSeconds:
      typeof payload.retryAfterSeconds === 'number' && Number.isFinite(payload.retryAfterSeconds)
        ? payload.retryAfterSeconds
        : null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOpenerMessage(msg: UIMessage): boolean {
  return typeof msg.id === 'string' && msg.id.startsWith('step_opener_');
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

function mergeCitations(
  existing: CitationRecord[],
  incoming: CitationRecord[]
): CitationRecord[] {
  const map = new Map<number, CitationRecord>();
  for (const c of existing) map.set(c.index, c);
  for (const c of incoming) map.set(c.index, c);
  return [...map.values()].sort((a, b) => a.index - b.index);
}

function extractClientSurfaceState(surface: PersistedSurfaceDTO): Record<string, unknown> {
  if (isRecord(surface.state)) return surface.state;
  const cs = isRecord(surface.createSurfaceMessage.createSurface)
    ? surface.createSurfaceMessage.createSurface
    : undefined;
  const dm = isRecord(cs?.dataModel) ? cs.dataModel : {};
  const firstKey = Object.keys(dm)[0];
  if (firstKey && isRecord(dm[firstKey])) {
    return dm[firstKey] as Record<string, unknown>;
  }
  return {};
}

function extractSurfaceCitationIndices(surface: PersistedSurfaceDTO): number[] {
  const state = extractClientSurfaceState(surface);
  const raw = Array.isArray(state.citations)
    ? state.citations
    : Array.isArray(state.citationIndices)
      ? state.citationIndices
      : [];
  return raw
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function setAtJsonPointer(
  root: Record<string, unknown>,
  pointer: string,
  value: unknown
): Record<string, unknown> {
  if (!pointer || pointer === '/') {
    return isRecord(value) ? { ...value } : { ...root };
  }
  const segments = pointer
    .replace(/^\//, '')
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));

  const cloned: Record<string, unknown> = { ...root };
  let cursor: Record<string, unknown> = cloned;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const next = cursor[seg];
    const copy = isRecord(next) ? { ...next } : {};
    cursor[seg] = copy;
    cursor = copy;
  }
  cursor[segments[segments.length - 1]] = value;
  return cloned;
}

function applyDataA2uiToSurfaces(
  prev: PersistedSurfaceDTO[],
  payload: DataA2uiPayload
): PersistedSurfaceDTO[] {
  const existingIdx = prev.findIndex((s) => s.surfaceId === payload.surfaceId);
  const existing = existingIdx >= 0 ? prev[existingIdx] : undefined;

  const createMsgRaw = payload.messages.find((m) => isRecord(m) && isRecord(m.createSurface));
  let nextCreateSurfaceMessage: Record<string, unknown>;

  if (createMsgRaw) {
    nextCreateSurfaceMessage = createMsgRaw;
  } else if (existing) {
    const existingCs = isRecord(existing.createSurfaceMessage.createSurface)
      ? { ...existing.createSurfaceMessage.createSurface }
      : {
          surfaceId: payload.surfaceId,
          catalogId: existing.catalogId || CCAF_CATALOG_ID,
          components: [],
          dataModel: {},
        };

    let dataModel = isRecord(existingCs.dataModel) ? { ...existingCs.dataModel } : {};
    let components: unknown[] = Array.isArray(existingCs.components)
      ? [...existingCs.components]
      : [];

    for (const msg of payload.messages) {
      if (!isRecord(msg)) continue;
      if (isRecord(msg.updateComponents) && Array.isArray(msg.updateComponents.components)) {
        components = msg.updateComponents.components;
      }
      if (isRecord(msg.updateDataModel)) {
        const p = typeof msg.updateDataModel.path === 'string' ? msg.updateDataModel.path : '/';
        dataModel = setAtJsonPointer(dataModel, p, msg.updateDataModel.value);
      }
    }

    nextCreateSurfaceMessage = {
      version: '1.0',
      createSurface: {
        ...existingCs,
        components,
        dataModel,
      },
    };
  } else {
    nextCreateSurfaceMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: payload.surfaceId,
        catalogId: CCAF_CATALOG_ID,
        components: [],
        dataModel: {},
      },
    };
  }

  const csObj = isRecord(nextCreateSurfaceMessage.createSurface)
    ? nextCreateSurfaceMessage.createSurface
    : undefined;
  const catalogId =
    typeof csObj?.catalogId === 'string'
      ? csObj.catalogId
      : existing?.catalogId ?? CCAF_CATALOG_ID;
  const dataModel = isRecord(csObj?.dataModel) ? csObj.dataModel : {};
  const firstRootKey = Object.keys(dataModel)[0];
  const state =
    firstRootKey && isRecord(dataModel[firstRootKey])
      ? (dataModel[firstRootKey] as Record<string, unknown>)
      : existing?.state ?? {};

  const updatedDto: PersistedSurfaceDTO = {
    surfaceId: payload.surfaceId,
    placement: payload.placement,
    widgetKind: payload.widgetKind,
    catalogId,
    title: payload.title,
    revision: payload.revision,
    isActiveStageTab: payload.placement === 'stage',
    displayOrder: existing?.displayOrder ?? prev.length,
    assetId: existing?.assetId ?? null,
    ...(payload.beatIndex !== undefined
      ? { beatIndex: payload.beatIndex }
      : existing?.beatIndex !== undefined
        ? { beatIndex: existing.beatIndex }
        : {}),
    ...(payload.beatId !== undefined
      ? { beatId: payload.beatId }
      : existing?.beatId !== undefined
        ? { beatId: existing.beatId }
        : {}),
    state,
    createSurfaceMessage: nextCreateSurfaceMessage,
  };

  if (existingIdx >= 0) {
    const next = [...prev];
    next[existingIdx] = updatedDto;
    return next;
  }
  return [...prev, updatedDto];
}

function buildSurfaceProjections(
  surfaces: PersistedSurfaceDTO[],
  dirtyOverlay: Record<string, Record<string, unknown>>
): SurfaceProjection[] {
  return surfaces.map((s) => {
    const baseState = extractClientSurfaceState(s);
    const overlay = dirtyOverlay[s.surfaceId];
    return {
      surfaceId: s.surfaceId,
      widgetKind: s.widgetKind,
      placement: s.placement,
      revision: s.revision,
      summary: overlay ? applyNestedDraftPatch(baseState, overlay) : baseState,
    };
  });
}

function formatConflictValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '(empty)';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function matchesAuthoredAsset(surface: PersistedSurfaceDTO, assetId: string): boolean {
  return (
    surface.assetId === assetId ||
    surface.surfaceId === makeStageSurfaceId(assetId) ||
    surface.surfaceId === makeInlineSurfaceId(assetId)
  );
}

interface DraftConflictState {
  surfaceId: string;
  currentRevision: number;
  currentState: Record<string, unknown>;
  currentSurface: PersistedSurfaceDTO;
  localPatch: Record<string, unknown>;
  conflicts: DraftFieldConflict[];
}

declare global {
  interface Window {
    __introspectTriggerSurfaceRenderFault?: (surfaceId: string) => void;
    __introspectClearSurfaceRenderFault?: (surfaceId: string) => void;
  }
}

export interface ProductionLessonWorkspaceProps {
  lessonId: string;
  learnerEmail: string | null;
  isGuest?: boolean;
  stillWorkingDelayMs?: number;
}

export function ProductionLessonWorkspace({
  lessonId,
  learnerEmail,
  isGuest = false,
  stillWorkingDelayMs = 10_000,
}: ProductionLessonWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [guestMode, setGuestMode] = useState<boolean>(isGuest);
  const [guestMessagesUsed, setGuestMessagesUsed] = useState<number>(0);
  const [guestMessageLimit, setGuestMessageLimit] = useState<number>(5);
  const [sessionId, setSessionId] = useState<string>('');
  const [learnerId, setLearnerId] = useState<string>('');
  const [lessonTitle, setLessonTitle] = useState<string>(lessonId);
  const [lessonLearnerTitle, setLessonLearnerTitle] = useState<string | null>(null);
  const [lessonSummary, setLessonSummary] = useState<string>('');
  const [pinnedReleaseId, setPinnedReleaseId] = useState<string>('');
  const [beats, setBeats] = useState<TeachingBeatDTO[]>([]);
  const [progress, setProgress] = useState<LessonProgressDTO | null>(null);
  const [lessonView, setLessonView] = useState<LessonViewMode>('step');
  const [quizQuestionIndex, setQuizQuestionIndex] = useState<number>(0);
  const [quizQuestions, setQuizQuestions] = useState<LessonQuizQuestionMetaDTO[]>([]);
  const [nextStep, setNextStep] = useState<LessonNextStepDTO | null>(null);
  const [quizRetakeEpoch, setQuizRetakeEpoch] = useState<number>(0);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [surfaces, setSurfaces] = useState<PersistedSurfaceDTO[]>([]);
  const [widgetErrors, setWidgetErrors] = useState<StepWidgetLoadErrorDTO[]>([]);
  const [citations, setCitations] = useState<CitationRecord[]>([]);
  const [incompleteTurn, setIncompleteTurn] = useState<{
    logicalTurnId: string;
    submissionId?: string;
    showAnotherWay?: boolean;
    status: 'incomplete_length' | 'incomplete_empty';
  } | null>(null);

  // Responsive mobile sheet state (< 1024px)
  const [isDesktop, setIsDesktop] = useState(true);
  const [tutorSheetOpen, setTutorSheetOpen] = useState(false);

  // Screen-reader announcement for newly arriving Tutor messages
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  // Optimistic Draft sync state (local edits + 409 merge/conflict UI)
  const [dirtyDraftOverlay, setDirtyDraftOverlay] = useState<
    Record<string, Record<string, unknown>>
  >({});
  const [draftConflicts, setDraftConflicts] = useState<Record<string, DraftConflictState>>({});
  const [draftSyncNotice, setDraftSyncNotice] = useState<string | null>(null);

  // Live streaming & fallback banners
  const [composerInput, setComposerInput] = useState('');
  const [assessmentLock, setAssessmentLock] =
    useState<ActiveAssessmentAttemptSummary | null>(null);
  const [degradationNotice, setDegradationNotice] =
    useState<DegradationNoticeState | null>(null);
  const [checkingLock, setCheckingLock] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [stillWorking, setStillWorking] = useState(false);
  const [streamingAssistantText, setStreamingAssistantText] = useState('');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);

  // Step navigation busy & error states
  const [progressBusy, setProgressBusy] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);

  // Citation popover
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);

  // Per-surface fault isolation state (supports deterministic E2E testing of SurfaceErrorBoundary)
  const [faultedSurfaceIds, setFaultedSurfaceIds] = useState<Record<string, boolean>>({});

  // Refs for scroll preservation, focus return, timers, and latest state
  const activeAbortRef = useRef<AbortController | null>(null);
  const activeTurnRef = useRef<{ logicalTurnId: string; turnId?: string } | null>(null);
  const stillWorkingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const citationPillRef = useRef<HTMLElement | null>(null);
  const lessonScrollRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const openTutorSheetBtnRef = useRef<HTMLButtonElement | null>(null);
  const savedLessonScrollTopRef = useRef<number>(0);
  const savedFocusBeforeSheetRef = useRef<HTMLElement | null>(null);
  const hasHydratedRef = useRef<boolean>(false);
  const lastAnnouncedMessageIdRef = useRef<string | null>(null);

  const draftBaseStateRef = useRef<
    Record<string, { revision: number; state: Record<string, unknown> }>
  >({});
  const draftDebounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const draftVersionCounterRef = useRef<Record<string, number>>({});
  const stateRef = useRef({
    sessionId,
    learnerId,
    surfaces,
    dirtyDraftOverlay,
    isDesktop,
  });
  stateRef.current = { sessionId, learnerId, surfaces, dirtyDraftOverlay, isDesktop };

  // Track 1024px desktop vs mobile breakpoint cleanly
  useLayoutEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => {
      setIsDesktop(mq.matches);
      if (mq.matches) {
        setTutorSheetOpen(false);
      }
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Register non-production fault-isolation hook on window for E2E verification
  useEffect(() => {
    if (typeof window === 'undefined' || process.env.NODE_ENV === 'production') return;
    window.__introspectTriggerSurfaceRenderFault = (targetSurfaceId: string) => {
      setFaultedSurfaceIds((prev) => ({ ...prev, [targetSurfaceId]: true }));
    };
    window.__introspectClearSurfaceRenderFault = (targetSurfaceId: string) => {
      setFaultedSurfaceIds((prev) => {
        const next = { ...prev };
        delete next[targetSurfaceId];
        return next;
      });
    };
    return () => {
      delete window.__introspectTriggerSurfaceRenderFault;
      delete window.__introspectClearSurfaceRenderFault;
    };
  }, []);

  const clearStillWorkingTimer = useCallback(() => {
    if (stillWorkingTimerRef.current) {
      clearTimeout(stillWorkingTimerRef.current);
      stillWorkingTimerRef.current = null;
    }
    setStillWorking(false);
  }, []);

  const openTutorSheet = useCallback(() => {
    if (stateRef.current.isDesktop) return;
    savedLessonScrollTopRef.current = lessonScrollRef.current?.scrollTop ?? 0;
    savedFocusBeforeSheetRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTutorSheetOpen(true);
    requestAnimationFrame(() => {
      composerRef.current?.focus({ preventScroll: true });
      chatEndRef.current?.scrollIntoView({ block: 'nearest' });
    });
  }, []);

  const closeTutorSheet = useCallback(() => {
    setTutorSheetOpen(false);
    const savedScroll = savedLessonScrollTopRef.current;
    const returnFocusEl = savedFocusBeforeSheetRef.current ?? openTutorSheetBtnRef.current;
    requestAnimationFrame(() => {
      if (lessonScrollRef.current) {
        lessonScrollRef.current.scrollTop = savedScroll;
      }
      if (returnFocusEl && document.contains(returnFocusEl)) {
        returnFocusEl.focus({ preventScroll: true });
      }
    });
  }, []);

  // Escape closes mobile Tutor sheet (unless the source-card popover is open on top)
  useEffect(() => {
    if (!tutorSheetOpen || isDesktop) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const card = document.getElementById(SOURCE_CARD_ID);
      if (card?.matches(':popover-open')) return;
      e.preventDefault();
      closeTutorSheet();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tutorSheetOpen, isDesktop, closeTutorSheet]);

  const hydrateFromSession = useCallback((data: SessionStateResponse) => {
    if (data.learnerId) {
      ensureBrowserDraftScopeForLearner(data.learnerId);
    }

    setSessionId(data.sessionId);
    setLearnerId(data.learnerId);
    if (typeof data.isGuest === 'boolean') {
      setGuestMode(data.isGuest);
    }
    if (typeof data.guestTutorMessagesUsed === 'number') {
      setGuestMessagesUsed(data.guestTutorMessagesUsed);
    }
    if (typeof data.guestTutorMessageLimit === 'number') {
      setGuestMessageLimit(data.guestTutorMessageLimit);
    }
    setLessonTitle(data.lessonTitle);
    setLessonLearnerTitle(data.lessonLearnerTitle ?? null);
    setLessonSummary(data.lessonSummary ?? '');
    setPinnedReleaseId(data.pinnedContentReleaseId ?? '');
    setBeats(data.beats ?? []);
    setProgress(data.progress ?? null);
    setLessonView(data.lessonView ?? 'step');
    setQuizQuestionIndex(data.quizQuestionIndex ?? 0);
    setQuizQuestions(data.quizQuestions ?? []);
    setNextStep(data.nextStep ?? null);

    const hydratedMessages = data.messages ?? [];
    if (!hasHydratedRef.current) {
      hasHydratedRef.current = true;
      const lastAssistant = [...hydratedMessages]
        .reverse()
        .find((m) => m.role === 'assistant');
      lastAnnouncedMessageIdRef.current = lastAssistant?.id ?? null;
    }
    setMessages(hydratedMessages);
    setCitations(data.citations ?? []);

    const restoredSurfaces = data.surfaces ?? [];
    setSurfaces(restoredSurfaces);
    setWidgetErrors(data.widgetErrors ?? []);

    // Hydrate base states & restore any learner/session/surface-scoped dirty local drafts
    const restoredOverlay: Record<string, Record<string, unknown>> = {};
    for (const s of restoredSurfaces) {
      const serverState = extractClientSurfaceState(s);
      const localDraft = readLocalSurfaceDraft(data.learnerId, data.sessionId, s.surfaceId);
      if (localDraft && localDraft.dirty && Object.keys(localDraft.patch).length > 0) {
        restoredOverlay[s.surfaceId] = localDraft.patch;
        draftBaseStateRef.current[s.surfaceId] = {
          revision: localDraft.baseRevision,
          state: Object.keys(localDraft.baseState).length > 0 ? localDraft.baseState : serverState,
        };
      } else {
        draftBaseStateRef.current[s.surfaceId] = {
          revision: s.revision,
          state: serverState,
        };
      }
    }
    if (Object.keys(restoredOverlay).length > 0) {
      setDirtyDraftOverlay((prev) => ({ ...restoredOverlay, ...prev }));
    }

    const inc: TurnSummaryDTO | null | undefined = data.latestIncompleteTurn;
    if (inc && (inc.status === 'incomplete_length' || inc.status === 'incomplete_empty')) {
      setIncompleteTurn({
        logicalTurnId: inc.logicalTurnId,
        submissionId: inc.submissionId ?? undefined,
        status: inc.status,
      });
    } else {
      setIncompleteTurn(null);
    }
  }, []);

  // Announce newly committed Tutor messages (replies or step openers) politely to screen readers
  useEffect(() => {
    if (!hasHydratedRef.current || messages.length === 0) return;
    const latestAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    if (!latestAssistant || latestAssistant.id === lastAnnouncedMessageIdRef.current) return;
    lastAnnouncedMessageIdRef.current = latestAssistant.id;
    const text = getMessagePlainText(latestAssistant).trim();
    if (text) {
      setLiveAnnouncement((prev) => {
        const next = `Tutor: ${text}`;
        return prev === next ? `${next}\u200B` : next;
      });
    }
  }, [messages]);

  const fetchSession = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setSessionError(null);
      }
      try {
        let status: number;
        let body: unknown;
        if (!silent) {
          const outcome = await fetchLessonSessionOnce(lessonId);
          status = outcome.status;
          body = outcome.body;
        } else {
          const res = await fetch(
            `/api/lesson/session?lessonId=${encodeURIComponent(lessonId)}`,
            { cache: 'no-store', credentials: 'same-origin' }
          );
          status = res.status;
          body = await res.json().catch(() => null);
        }
        if (status === 401) {
          window.location.href = `/sign-in?returnTo=${encodeURIComponent(`/lessons/${lessonId}`)}`;
          return;
        }
        if (status < 200 || status >= 300 || !body) {
          const errBody = body as { error?: string } | null;
          throw new Error(errBody?.error || `Failed to load lesson (${status})`);
        }
        hydrateFromSession(body as SessionStateResponse);
      } catch (err) {
        setSessionError(err instanceof Error ? err.message : 'Unable to load lesson');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [lessonId, hydrateFromSession]
  );

  const extractAssessmentLockFrom403 = useCallback(
    (body: Record<string, unknown> | null): ActiveAssessmentAttemptSummary | null => {
      if (!body || body.error !== 'assessment_lock_active') return null;
      if (typeof body.attemptId !== 'string' || typeof body.resumeUrl !== 'string') return null;
      return {
        attemptId: body.attemptId,
        formId: typeof body.formId === 'string' ? body.formId : '',
        formKind: body.formKind === 'mock_exam' ? 'mock_exam' : 'topic_test',
        topicId: typeof body.topicId === 'string' ? body.topicId : null,
        title: typeof body.title === 'string' ? body.title : 'Active assessment',
        resumeUrl: body.resumeUrl,
        startedAt: new Date().toISOString(),
        expiresAt: null,
        remainingSeconds: null,
      };
    },
    []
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
      setAssessmentLock(status.activeAttempt ?? null);
    } catch {
      // Ignore transient network errors; existing banner/draft stays intact
    } finally {
      setCheckingLock(false);
    }
  }, []);

  useEffect(() => {
    if (guestMode) return;
    void checkAssessmentLockStatus();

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
  }, [guestMode, checkAssessmentLockStatus]);

  useEffect(() => {
    void fetchSession(false);
    return () => {
      clearStillWorkingTimer();
      activeAbortRef.current?.abort();
      for (const timer of draftDebounceTimersRef.current.values()) {
        clearTimeout(timer);
      }
    };
  }, [fetchSession, clearStillWorkingTimer]);

  // Keep latest Tutor message scrolled into view inside the Tutor pane
  useEffect(() => {
    if (isDesktop || tutorSheetOpen) {
      chatEndRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [messages.length, streamingAssistantText, isStreaming, isDesktop, tutorSheetOpen]);

  // Optimistic Draft Synchronization (PATCH + 409 3-way merge / conflict UI)
  const syncSurfaceDraft = useCallback(
    async (
      surfaceId: string,
      options?: {
        overrideRevision?: number;
        overridePatch?: Record<string, unknown>;
        activeStageTab?: boolean;
        keepalive?: boolean;
      }
    ) => {
      const { sessionId: sid, learnerId: lid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      if (!sid) return;

      const targetSurface = curSurfaces.find((s) => s.surfaceId === surfaceId);
      if (!targetSurface) return;

      const patchToSend = options?.overridePatch ?? curOverlay[surfaceId];
      if (!patchToSend && options?.activeStageTab === undefined) return;

      const baseEntry = draftBaseStateRef.current[surfaceId] ?? {
        revision: targetSurface.revision,
        state: extractClientSurfaceState(targetSurface),
      };
      const expectedRevision = options?.overrideRevision ?? baseEntry.revision;
      const versionAtStart = draftVersionCounterRef.current[surfaceId] ?? 0;

      try {
        const res = options?.keepalive
          ? await flushSurfaceDraftKeepalive({
              sessionId: sid,
              surfaceId,
              expectedRevision,
              patch: patchToSend ?? {},
              baseState: baseEntry.state,
              activeStageTab: options?.activeStageTab,
            })
          : await fetch(`/api/a2ui/surfaces/${encodeURIComponent(surfaceId)}/state`, {
              method: 'PATCH',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sessionId: sid,
                expectedRevision,
                patch: patchToSend ?? {},
                baseState: baseEntry.state,
                ...(options?.activeStageTab !== undefined
                  ? { activeStageTab: options.activeStageTab }
                  : {}),
              }),
            });

        if (res.ok) {
          const okBody = (await res.json()) as SurfaceStatePatchResponse;
          setSurfaces((prev) =>
            prev.map((s) => (s.surfaceId === surfaceId ? okBody.surface : s))
          );
          draftBaseStateRef.current[surfaceId] = {
            revision: okBody.revision,
            state: okBody.state ?? extractClientSurfaceState(okBody.surface),
          };
          setDraftConflicts((prev) => {
            if (!prev[surfaceId]) return prev;
            const next = { ...prev };
            delete next[surfaceId];
            return next;
          });

          if ((draftVersionCounterRef.current[surfaceId] ?? 0) === versionAtStart) {
            setDirtyDraftOverlay((prev) => {
              if (!prev[surfaceId]) return prev;
              const next = { ...prev };
              delete next[surfaceId];
              return next;
            });
            if (lid) clearLocalSurfaceDraft(lid, sid, surfaceId);
          }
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
          return;
        }

        if (res.status === 409) {
          const conflictBody = (await res.json()) as SurfaceStatePatchResponse;
          const serverRev = conflictBody.currentRevision ?? conflictBody.revision;
          const serverState =
            conflictBody.currentState ?? extractClientSurfaceState(conflictBody.surface);
          const localState = applyNestedDraftPatch(baseEntry.state, patchToSend ?? {});

          const merge = threeWayMergeDraftState({
            baseState: baseEntry.state,
            localState,
            serverState,
          });

          if (!merge.hasConflicts) {
            setSurfaces((prev) =>
              prev.map((s) => (s.surfaceId === surfaceId ? conflictBody.surface : s))
            );
            draftBaseStateRef.current[surfaceId] = {
              revision: serverRev,
              state: serverState,
            };
            if (Object.keys(merge.mergedPatch).length > 0) {
              setDraftSyncNotice('Merged updates cleanly with latest saved state.');
              await syncSurfaceDraft(surfaceId, {
                overrideRevision: serverRev,
                overridePatch: merge.mergedPatch,
              });
            } else {
              setDirtyDraftOverlay((prev) => {
                const next = { ...prev };
                delete next[surfaceId];
                return next;
              });
              if (lid) clearLocalSurfaceDraft(lid, sid, surfaceId);
            }
          } else {
            setDraftConflicts((prev) => ({
              ...prev,
              [surfaceId]: {
                surfaceId,
                currentRevision: serverRev,
                currentState: serverState,
                currentSurface: conflictBody.surface,
                localPatch: patchToSend ?? {},
                conflicts: merge.conflicts,
              },
            }));
          }
        }
      } catch {
        // Keep local draft intact in browser storage for retry
      }
    },
    [extractAssessmentLockFrom403]
  );

  // Flush dirty drafts via `fetch(..., { keepalive: true })` on visibilitychange (hidden) & pagehide
  useEffect(() => {
    const flushAllDirty = () => {
      const { sessionId: sid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      if (!sid) return;
      for (const [surfaceId, patch] of Object.entries(curOverlay)) {
        if (!patch || Object.keys(patch).length === 0) continue;
        const target = curSurfaces.find((s) => s.surfaceId === surfaceId);
        if (!target) continue;
        const base = draftBaseStateRef.current[surfaceId] ?? {
          revision: target.revision,
          state: extractClientSurfaceState(target),
        };
        void flushSurfaceDraftKeepalive({
          sessionId: sid,
          surfaceId,
          expectedRevision: base.revision,
          patch,
          baseState: base.state,
        }).catch(() => {});
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushAllDirty();
      }
    };
    const onPageHide = () => {
      flushAllDirty();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);

  const handleDraftChange = useCallback(
    (surfaceId: string, draftPatch: Record<string, unknown>) => {
      const { sessionId: sid, learnerId: lid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      const target = curSurfaces.find((s) => s.surfaceId === surfaceId);
      const baseEntry = draftBaseStateRef.current[surfaceId] ?? {
        revision: target?.revision ?? 1,
        state: target ? extractClientSurfaceState(target) : {},
      };
      if (!draftBaseStateRef.current[surfaceId]) {
        draftBaseStateRef.current[surfaceId] = baseEntry;
      }

      const mergedPatch = applyNestedDraftPatch(curOverlay[surfaceId] ?? {}, draftPatch);
      draftVersionCounterRef.current[surfaceId] =
        (draftVersionCounterRef.current[surfaceId] ?? 0) + 1;

      setDirtyDraftOverlay((prev) => ({
        ...prev,
        [surfaceId]: mergedPatch,
      }));
      setDraftSyncNotice(null);

      if (lid && sid) {
        writeLocalSurfaceDraft({
          learnerId: lid,
          sessionId: sid,
          surfaceId,
          baseRevision: baseEntry.revision,
          baseState: baseEntry.state,
          patch: mergedPatch,
          dirty: true,
          updatedAt: new Date().toISOString(),
        });
      }

      const prevTimer = draftDebounceTimersRef.current.get(surfaceId);
      if (prevTimer) clearTimeout(prevTimer);
      const timer = setTimeout(() => {
        draftDebounceTimersRef.current.delete(surfaceId);
        void syncSurfaceDraft(surfaceId);
      }, 450);
      draftDebounceTimersRef.current.set(surfaceId, timer);
    },
    [syncSurfaceDraft]
  );

  const handleResolveConflictKeepLocal = useCallback(
    async (surfaceId: string) => {
      const conflict = draftConflicts[surfaceId];
      if (!conflict) return;
      await syncSurfaceDraft(surfaceId, {
        overrideRevision: conflict.currentRevision,
        overridePatch: conflict.localPatch,
      });
    },
    [draftConflicts, syncSurfaceDraft]
  );

  const handleResolveConflictUseServer = useCallback(
    (surfaceId: string) => {
      const conflict = draftConflicts[surfaceId];
      if (!conflict) return;
      setSurfaces((prev) =>
        prev.map((s) => (s.surfaceId === surfaceId ? conflict.currentSurface : s))
      );
      draftBaseStateRef.current[surfaceId] = {
        revision: conflict.currentRevision,
        state: conflict.currentState,
      };
      setDirtyDraftOverlay((prev) => {
        const next = { ...prev };
        delete next[surfaceId];
        return next;
      });
      setDraftConflicts((prev) => {
        const next = { ...prev };
        delete next[surfaceId];
        return next;
      });
      if (learnerId && sessionId) {
        clearLocalSurfaceDraft(learnerId, sessionId, surfaceId);
      }
    },
    [draftConflicts, learnerId, sessionId]
  );

  // Server-evaluated interactive widget RPC caller (`POST /api/a2ui/rpc`)
  const invokeSurfaceRpc = useCallback(
    async (req: Omit<RpcRequest, 'sessionId'>): Promise<RpcResponse> => {
      const sid = stateRef.current.sessionId;
      if (!sid) throw new Error('Lesson session not initialized');

      const res = await fetch('/api/a2ui/rpc', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: sid,
          ...req,
        }),
      });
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
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || `RPC failed (${res.status})`);
      }

      setSurfaces((prev) =>
        prev.map((s) => (s.surfaceId === req.surfaceId ? body.surface : s))
      );
      draftBaseStateRef.current[req.surfaceId] = {
        revision: body.revision,
        state: body.surface.state ?? extractClientSurfaceState(body.surface),
      };
      return body;
    },
    [extractAssessmentLockFrom403]
  );

  const handleStepSimulation = useCallback(
    async (
      surfaceId: string,
      args: {
        action: 'step' | 'inject' | 'reset' | 'run_config';
        event?: string;
        config?: SimulationConfigDraft;
      }
    ) => {
      await invokeSurfaceRpc({
        surfaceId,
        submissionId: makeClientId('sim_sub'),
        fn: 'stepSimulation',
        args: args as unknown as Record<string, unknown>,
      });
    },
    [invokeSurfaceRpc]
  );

  const handleRunSimulation = useCallback(
    async (surfaceId: string, config: SimulationConfigDraft) => {
      await invokeSurfaceRpc({
        surfaceId,
        submissionId: makeClientId('sim_run'),
        fn: 'stepSimulation',
        args: { action: 'run_config', config },
      });
    },
    [invokeSurfaceRpc]
  );

  const handleSubmitConceptCheck = useCallback(
    async (surfaceId: string, selected: string | string[]) => {
      const pendingTimer = draftDebounceTimersRef.current.get(surfaceId);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        draftDebounceTimersRef.current.delete(surfaceId);
      }
      const args = Array.isArray(selected)
        ? { selectedOptionIds: selected }
        : { selectedOptionId: selected };
      await invokeSurfaceRpc({
        surfaceId,
        submissionId: makeClientId('cc_sub'),
        fn: 'checkConceptAnswer',
        args,
      });
      setDirtyDraftOverlay((prev) => {
        if (!prev[surfaceId]) return prev;
        const next = { ...prev };
        delete next[surfaceId];
        return next;
      });
      if (stateRef.current.learnerId && stateRef.current.sessionId) {
        clearLocalSurfaceDraft(stateRef.current.learnerId, stateRef.current.sessionId, surfaceId);
      }
    },
    [invokeSurfaceRpc]
  );

  const handleCommitScenarioStage = useCallback(
    async (surfaceId: string, args: { stageId: string; choiceId: string }) => {
      await invokeSurfaceRpc({
        surfaceId,
        submissionId: makeClientId('scn_sub'),
        fn: 'commitScenarioStage',
        args,
      });
    },
    [invokeSurfaceRpc]
  );

  const handleOpenCitation = useCallback((index: number, pill: HTMLElement) => {
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current !== pill && card?.matches(':popover-open')) {
      card.hidePopover();
    }
    citationPillRef.current = pill;
    setActiveCitationIndex(index);
  }, []);

  const executeTutorTurn = useCallback(
    async (params: {
      userText?: string;
      logicalTurnId: string;
      retry: boolean;
      showAnotherWay?: boolean;
      submissionId?: string;
      widgetEvent?: WidgetActionEvent;
    }) => {
      if (!sessionId || isStreaming) return;

      setTurnError(null);
      setStatusNotice(null);
      setStreamingAssistantText('');
      setIsStreaming(true);

      clearStillWorkingTimer();
      stillWorkingTimerRef.current = setTimeout(() => {
        setStillWorking(true);
      }, stillWorkingDelayMs);

      const controller = new AbortController();
      activeAbortRef.current = controller;
      const activeTurn: { logicalTurnId: string; turnId?: string } = {
        logicalTurnId: params.logicalTurnId,
      };
      activeTurnRef.current = activeTurn;

      let optimisticUserMsg: UIMessage | null = null;
      if (!params.retry && params.userText) {
        optimisticUserMsg = {
          id: makeClientId('usr'),
          role: 'user',
          parts: [{ type: 'text', text: params.userText }],
        };
        setMessages((prev) => [...prev, optimisticUserMsg!]);
      }

      if (params.retry) {
        setIncompleteTurn(null);
      }

      const projections = buildSurfaceProjections(
        stateRef.current.surfaces,
        stateRef.current.dirtyDraftOverlay
      );

      try {
        const res = await fetch('/api/tutor', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            sessionId,
            logicalTurnId: params.logicalTurnId,
            retry: params.retry,
            ...(params.showAnotherWay ? { showAnotherWay: true } : {}),
            ...(params.submissionId ? { submissionId: params.submissionId } : {}),
            ...(params.widgetEvent ? { widgetEvent: params.widgetEvent } : {}),
            ...(projections.length > 0 ? { surfaceProjections: projections } : {}),
            messages: optimisticUserMsg ? [optimisticUserMsg] : [],
          }),
        });

        const serverTurnId = res.headers.get('X-Introspect-Turn-Id');
        if (serverTurnId) {
          activeTurn.turnId = serverTurnId;
        }

        if (!res.ok) {
          const errJson = (await res.json().catch(() => null)) as
            | ({ error?: string } & Record<string, unknown>)
            | null;
          if (res.status === 403) {
            const lockInfo = extractAssessmentLockFrom403(errJson);
            if (lockInfo) {
              setAssessmentLock(lockInfo);
              if (optimisticUserMsg) {
                setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg!.id));
                if (params.userText) {
                  setComposerInput((prev) => (prev.trim().length > 0 ? prev : params.userText!));
                }
              }
              return;
            }
          }
          if (res.status === 429 || res.status === 503) {
            if (errJson?.code === 'GUEST_MESSAGE_LIMIT_REACHED') {
              setGuestMode(true);
              setGuestMessagesUsed((prev) => Math.max(prev, guestMessageLimit));
              if (optimisticUserMsg) {
                setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg!.id));
              }
              return;
            }
            const notice = extractDegradationNotice(errJson);
            if (notice) {
              setDegradationNotice(notice);
              if (optimisticUserMsg) {
                setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg!.id));
                if (params.userText) {
                  setComposerInput((prev) => (prev.trim().length > 0 ? prev : params.userText!));
                }
              }
              return;
            }
          }
          if (optimisticUserMsg) {
            setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg!.id));
          }
          throw new Error(errJson?.error || `Tutor request failed (${res.status})`);
        }
        setDegradationNotice(null);

        const contentType = res.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          await fetchSession(true);
          return;
        }

        if (!res.body) {
          throw new Error('Empty response stream from tutor');
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let liveText = '';
        let receivedTurnStatus: DataTurnStatusPayload | null = null;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const events = buffer.split('\n\n');
            buffer = events.pop() ?? '';

            for (const eventChunk of events) {
              const lines = eventChunk.split('\n');
              for (const line of lines) {
                if (!line.startsWith('data:')) continue;
                const rawData = line.slice(5).trim();
                if (!rawData || rawData === '[DONE]') continue;

                try {
                  const parsed = JSON.parse(rawData) as Record<string, unknown>;
                  if (parsed.type === 'text-delta' && typeof parsed.delta === 'string') {
                    liveText += parsed.delta;
                    setStreamingAssistantText(liveText);
                  } else if (parsed.type === 'data-citation' && parsed.data) {
                    const dataObj = parsed.data as { citations?: CitationRecord[] };
                    if (Array.isArray(dataObj.citations)) {
                      setCitations((prev) => mergeCitations(prev, dataObj.citations!));
                    }
                  } else if (parsed.type === 'data-a2ui' && parsed.data) {
                    const a2uiPayload = parsed.data as DataA2uiPayload;
                    setSurfaces((prev) => applyDataA2uiToSurfaces(prev, a2uiPayload));
                  } else if (parsed.type === 'data-widget-fallback') {
                    // Per #66: if a Tutor widget can't be built, show only the Tutor's plain explanation (never an error panel).
                  } else if (parsed.type === 'data-turn-status' && parsed.data) {
                    receivedTurnStatus = parsed.data as DataTurnStatusPayload;
                  } else if (parsed.type === 'error' && typeof parsed.errorText === 'string') {
                    setTurnError(parsed.errorText);
                  }
                } catch {
                  // Ignore malformed partial SSE frames
                }
              }
            }
          }
        } finally {
          reader.releaseLock();
        }

        if (
          receivedTurnStatus &&
          (receivedTurnStatus.status === 'incomplete_length' ||
            receivedTurnStatus.status === 'incomplete_empty')
        ) {
          setIncompleteTurn({
            logicalTurnId: receivedTurnStatus.logicalTurnId,
            submissionId: params.submissionId,
            showAnotherWay: params.showAnotherWay,
            status: receivedTurnStatus.status,
          });
        } else {
          setIncompleteTurn(null);
        }

        await fetchSession(true);
      } catch (err) {
        if (controller.signal.aborted) {
          setStatusNotice('Reply stopped.');
          await fetchSession(true);
        } else {
          setTurnError(err instanceof Error ? err.message : 'Tutor reply failed');
          await fetchSession(true);
        }
      } finally {
        clearStillWorkingTimer();
        activeAbortRef.current = null;
        activeTurnRef.current = null;
        setStreamingAssistantText('');
        setIsStreaming(false);
      }
    },
    [
      sessionId,
      isStreaming,
      stillWorkingDelayMs,
      guestMessageLimit,
      clearStillWorkingTimer,
      fetchSession,
      extractAssessmentLockFrom403,
    ]
  );

  const guestTutorLimitReached = guestMode && guestMessagesUsed >= guestMessageLimit;
  const guestReturnTo =
    lessonView === 'complete' && nextStep?.href ? nextStep.href : `/lessons/${lessonId}`;

  const handleSendMessage = useCallback(
    (overrideText?: string, extra?: { submissionId?: string; widgetEvent?: WidgetActionEvent }) => {
      const trimmed = (overrideText ?? composerInput).trim();
      if (!trimmed || isStreaming || !sessionId || assessmentLock || guestTutorLimitReached) return;
      if (!overrideText) setComposerInput('');
      void executeTutorTurn({
        userText: trimmed,
        logicalTurnId: makeClientId('lt'),
        retry: false,
        submissionId: extra?.submissionId,
        widgetEvent: extra?.widgetEvent,
      });
    },
    [composerInput, isStreaming, sessionId, assessmentLock, guestTutorLimitReached, executeTutorTurn]
  );

  const handleShowAnotherWay = useCallback(() => {
    if (isStreaming || !sessionId || assessmentLock || guestTutorLimitReached) return;
    void executeTutorTurn({
      userText: 'Show me another way',
      logicalTurnId: makeClientId('lt'),
      retry: false,
      showAnotherWay: true,
    });
  }, [isStreaming, sessionId, assessmentLock, guestTutorLimitReached, executeTutorTurn]);

  const handleAskTutorAboutElement = useCallback(
    (prompt: string, context: Record<string, unknown>) => {
      if (isStreaming || !sessionId) return;
      if (!stateRef.current.isDesktop) {
        openTutorSheet();
      }
      const surfaceId =
        typeof context.surfaceId === 'string' ? context.surfaceId : 'lesson_diagram';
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
    [isStreaming, sessionId, openTutorSheet, handleSendMessage]
  );

  const handleTriggerCheckpoint = useCallback(
    (event: WidgetActionEvent) => {
      if (isStreaming || !sessionId) return;
      if (!stateRef.current.isDesktop) {
        openTutorSheet();
      }
      const promptText =
        typeof event.context.prompt === 'string'
          ? event.context.prompt
          : `Review my progress on ${event.surfaceId} (${event.name}).`;
      handleSendMessage(promptText, {
        submissionId:
          event.submissionId.startsWith('sim_sub_') || event.submissionId.startsWith('cc_sub_')
            ? event.submissionId
            : undefined,
        widgetEvent: event,
      });
    },
    [isStreaming, sessionId, openTutorSheet, handleSendMessage]
  );

  const handleStopTurn = async () => {
    const activeTurn = activeTurnRef.current;
    if (!isStreaming || !sessionId || !activeTurn) return;
    clearStillWorkingTimer();

    const stopRequest = fetch('/api/tutor/stop', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        ...activeTurn,
      }),
    }).catch(() => {});

    activeAbortRef.current?.abort();
    await stopRequest;
    if (activeTurnRef.current === activeTurn) {
      setStatusNotice('Reply stopped.');
    }
  };

  const handleRetryIncomplete = () => {
    if (!incompleteTurn || isStreaming || !sessionId) return;
    void executeTutorTurn({
      logicalTurnId: incompleteTurn.logicalTurnId,
      submissionId: incompleteTurn.submissionId,
      showAnotherWay: incompleteTurn.showAnotherWay,
      retry: true,
    });
  };

  const handleGoToStep = useCallback(
    async (targetBeatIndex: number) => {
      if (!sessionId || progressBusy) return;
      if (targetBeatIndex < 0 || targetBeatIndex >= Math.max(1, beats.length)) return;
      setProgressBusy(true);
      setProgressError(null);
      try {
        const res = await fetch('/api/lesson/progress', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            action: 'go_to_beat',
            beatIndex: targetBeatIndex,
          }),
        });
        const body = (await res.json().catch(() => null)) as
          | ({
              progress?: LessonProgressDTO;
              lessonView?: LessonViewMode;
              quizQuestionIndex?: number;
              surfaces?: PersistedSurfaceDTO[];
              messages?: UIMessage[];
              widgetErrors?: StepWidgetLoadErrorDTO[];
              error?: string;
            } & Record<string, unknown>)
          | null;
        if (res.status === 403) {
          const lockInfo = extractAssessmentLockFrom403(body);
          if (lockInfo) {
            setAssessmentLock(lockInfo);
            return;
          }
        }
        if (!res.ok) {
          throw new Error(body?.error || `Step change failed (${res.status})`);
        }
        if (body?.progress) {
          setProgress(body.progress);
        }
        setLessonView(body?.lessonView ?? 'step');
        if (typeof body?.quizQuestionIndex === 'number') {
          setQuizQuestionIndex(body.quizQuestionIndex);
        }
        if (Array.isArray(body?.surfaces)) {
          setSurfaces(body.surfaces);
          for (const s of body.surfaces) {
            if (!draftBaseStateRef.current[s.surfaceId]) {
              draftBaseStateRef.current[s.surfaceId] = {
                revision: s.revision,
                state: extractClientSurfaceState(s),
              };
            }
          }
        }
        if (Array.isArray(body?.messages)) {
          setMessages(body.messages);
        }
        if (body?.widgetErrors !== undefined) {
          setWidgetErrors(body.widgetErrors);
        } else if (Array.isArray(body?.surfaces)) {
          setWidgetErrors([]);
        }
        if (lessonScrollRef.current) {
          lessonScrollRef.current.scrollTop = 0;
        }
      } catch (err) {
        setProgressError(err instanceof Error ? err.message : 'Unable to change step');
      } finally {
        setProgressBusy(false);
      }
    },
    [sessionId, progressBusy, beats.length, extractAssessmentLockFrom403]
  );

  const runQuizProgressAction = useCallback(
    async (
      payload:
        | { action: 'start_quiz'; questionIndex?: number }
        | { action: 'go_to_quiz_question'; questionIndex: number }
        | { action: 'complete_lesson' }
        | { action: 'retake_quiz' }
    ) => {
      if (!sessionId || progressBusy) return;
      setProgressBusy(true);
      setProgressError(null);

      if (payload.action === 'retake_quiz') {
        const quizSurfaceIds = quizQuestions.map((q) => q.surfaceId);
        for (const qSid of quizSurfaceIds) {
          const pendingTimer = draftDebounceTimersRef.current.get(qSid);
          if (pendingTimer) {
            clearTimeout(pendingTimer);
            draftDebounceTimersRef.current.delete(qSid);
          }
          delete draftBaseStateRef.current[qSid];
          if (stateRef.current.learnerId && stateRef.current.sessionId) {
            clearLocalSurfaceDraft(stateRef.current.learnerId, stateRef.current.sessionId, qSid);
          }
        }
        setDirtyDraftOverlay((prev) => {
          const next = { ...prev };
          for (const qSid of quizSurfaceIds) delete next[qSid];
          return next;
        });
      }

      try {
        const res = await fetch('/api/lesson/progress', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, ...payload }),
        });
        const body = (await res.json().catch(() => null)) as
          | ({
              progress?: LessonProgressDTO;
              lessonView?: LessonViewMode;
              quizQuestionIndex?: number;
              quizQuestions?: LessonQuizQuestionMetaDTO[];
              nextStep?: LessonNextStepDTO | null;
              surfaces?: PersistedSurfaceDTO[];
              widgetErrors?: StepWidgetLoadErrorDTO[];
              error?: string;
            } & Record<string, unknown>)
          | null;

        if (res.status === 403) {
          const lockInfo = extractAssessmentLockFrom403(body);
          if (lockInfo) {
            setAssessmentLock(lockInfo);
            return;
          }
        }
        if (!res.ok) {
          throw new Error(body?.error || `Quiz action failed (${res.status})`);
        }
        if (body?.progress) setProgress(body.progress);
        if (body?.lessonView) setLessonView(body.lessonView);
        if (typeof body?.quizQuestionIndex === 'number') {
          setQuizQuestionIndex(body.quizQuestionIndex);
        }
        if (Array.isArray(body?.quizQuestions)) setQuizQuestions(body.quizQuestions);
        if (body?.nextStep !== undefined) setNextStep(body.nextStep);
        if (Array.isArray(body?.surfaces)) {
          setSurfaces(body.surfaces);
          for (const s of body.surfaces) {
            if (payload.action === 'retake_quiz' || !draftBaseStateRef.current[s.surfaceId]) {
              draftBaseStateRef.current[s.surfaceId] = {
                revision: s.revision,
                state: extractClientSurfaceState(s),
              };
            }
          }
        }
        if (body?.widgetErrors !== undefined) {
          setWidgetErrors(body.widgetErrors);
        } else if (Array.isArray(body?.surfaces)) {
          setWidgetErrors([]);
        }
        if (payload.action === 'retake_quiz') {
          setQuizRetakeEpoch((n) => n + 1);
        }
        if (lessonScrollRef.current) {
          lessonScrollRef.current.scrollTop = 0;
        }
      } catch (err) {
        setProgressError(err instanceof Error ? err.message : 'Unable to update quiz state');
      } finally {
        setProgressBusy(false);
      }
    },
    [sessionId, progressBusy, quizQuestions, extractAssessmentLockFrom403]
  );

  const handleStartQuiz = useCallback(() => {
    void runQuizProgressAction({ action: 'start_quiz' });
  }, [runQuizProgressAction]);

  const handleSelectQuizQuestion = useCallback(
    (index: number) => {
      void runQuizProgressAction({ action: 'go_to_quiz_question', questionIndex: index });
    },
    [runQuizProgressAction]
  );

  const handleCompleteLesson = useCallback(() => {
    void runQuizProgressAction({ action: 'complete_lesson' });
  }, [runQuizProgressAction]);

  const handleRetakeQuiz = useCallback(() => {
    void runQuizProgressAction({ action: 'retake_quiz' });
  }, [runQuizProgressAction]);

  const widgetCallbacks = useMemo<WidgetCallbacksValue>(
    () => ({
      onDraftChange: handleDraftChange,
      onRunSimulation: handleRunSimulation,
      onStepSimulation: handleStepSimulation,
      onSubmitConceptCheck: handleSubmitConceptCheck,
      onCommitScenarioStage: handleCommitScenarioStage,
      onAskTutorAboutElement: handleAskTutorAboutElement,
      onTriggerCheckpoint: handleTriggerCheckpoint,
      isTutorStreaming: isStreaming,
      citations,
      onOpenCitation: handleOpenCitation,
      dirtyDraftOverlay,
      hideInlineSources: true,
    }),
    [
      handleDraftChange,
      handleRunSimulation,
      handleStepSimulation,
      handleSubmitConceptCheck,
      handleCommitScenarioStage,
      handleAskTutorAboutElement,
      handleTriggerCheckpoint,
      isStreaming,
      citations,
      handleOpenCitation,
      dirtyDraftOverlay,
    ]
  );

  const currentBeatIndex = progress?.currentBeatIndex ?? 0;
  const totalBeats = progress?.totalBeats ?? Math.max(1, beats.length);
  const currentBeat = beats[currentBeatIndex] ?? beats[0];
  const displayLessonTitle = useMemo(
    () => formatLearnerTitle(lessonTitle, lessonLearnerTitle),
    [lessonTitle, lessonLearnerTitle]
  );

  // Partition persisted surfaces into:
  // 1) Current step's authored widget(s)
  // 2) Extra dynamic Tutor-created widgets (not authored assets of any step or the quiz)
  const { stepSurfaces, extraSurfaces } = useMemo(() => {
    const allAuthoredIds = new Set<string>();
    for (const beat of beats) {
      for (const aid of beat.assetIds) {
        allAuthoredIds.add(aid);
      }
    }
    const quizSurfaceIds = new Set<string>();
    for (const q of quizQuestions) {
      allAuthoredIds.add(q.assetId);
      quizSurfaceIds.add(q.surfaceId);
    }

    const activeStepAssetIds = currentBeat?.assetIds ?? [];
    const matchedStep: PersistedSurfaceDTO[] = [];
    const matchedStepIds = new Set<string>();
    for (const aid of activeStepAssetIds) {
      const found = surfaces.find((s) => matchesAuthoredAsset(s, aid));
      if (found && !matchedStepIds.has(found.surfaceId)) {
        matchedStepIds.add(found.surfaceId);
        matchedStep.push(found);
      }
    }

    const extra: PersistedSurfaceDTO[] = [];
    for (const s of surfaces) {
      if (matchedStepIds.has(s.surfaceId) || quizSurfaceIds.has(s.surfaceId)) continue;
      let belongsToAnyAuthoredBeat = false;
      for (const aid of allAuthoredIds) {
        if (matchesAuthoredAsset(s, aid)) {
          belongsToAnyAuthoredBeat = true;
          break;
        }
      }
      if (!belongsToAnyAuthoredBeat) {
        const belongsToCurrentStep =
          s.beatId != null
            ? s.beatId === currentBeat?.beatId
            : s.beatIndex != null
              ? s.beatIndex === currentBeatIndex
              : true;
        if (belongsToCurrentStep) {
          extra.push(s);
        }
      }
    }

    return { stepSurfaces: matchedStep, extraSurfaces: extra };
  }, [beats, currentBeat, currentBeatIndex, surfaces, quizQuestions]);

  // Deduplicated named official documents shown under the step's widget
  const namedStepSources = useMemo(() => {
    const verified = citations.filter((c) => isAllowedOfficialUrl(c.citationUrl));
    if (verified.length === 0) return [];

    const byIndex = new Map(verified.map((c) => [c.index, c]));
    const prioritized: CitationRecord[] = [];
    const seenDocs = new Set<string>();

    const addUnique = (c: CitationRecord) => {
      const key = (c.docSlug || c.docTitle).trim().toLowerCase();
      if (!key || seenDocs.has(key)) return;
      seenDocs.add(key);
      prioritized.push(c);
    };

    for (const s of stepSurfaces) {
      for (const idx of extractSurfaceCitationIndices(s)) {
        const cit = byIndex.get(idx);
        if (cit) addUnique(cit);
      }
    }
    for (const c of verified) {
      addUnique(c);
    }
    return prioritized;
  }, [citations, stepSurfaces]);

  const stepStarters = currentBeat?.learner?.starters ?? [];

  const activeCitation = useMemo(
    () => citations.find((c) => c.index === activeCitationIndex),
    [citations, activeCitationIndex]
  );

  const renderConflictBanner = (surfaceId: string) => {
    const conflict = draftConflicts[surfaceId];
    if (!conflict) return null;
    return (
      <div
        role="alert"
        data-testid="draft-conflict-banner"
        data-surface-id={surfaceId}
        className="panel mb-4 border-warn p-4 text-ui"
      >
        <p className="font-medium text-ink">Draft conflict detected</p>
        <p className="mt-1 text-ink-muted">
          Another tab or device updated the same field while you were editing. Choose which version
          to keep:
        </p>
        <ul className="mt-2 space-y-1 text-note text-ink-muted">
          {conflict.conflicts.map((c) => (
            <li key={c.path}>
              <span className="font-mono text-ink">{c.path}</span>: yours{' '}
              <code className="rounded bg-raised px-1 text-accent">
                {formatConflictValue(c.localValue)}
              </code>{' '}
              vs server{' '}
              <code className="rounded bg-raised px-1 text-ink">
                {formatConflictValue(c.serverValue)}
              </code>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleResolveConflictKeepLocal(surfaceId)}
            data-testid="conflict-keep-local"
            className="btn-primary"
          >
            Keep my edit
          </button>
          <button
            type="button"
            onClick={() => handleResolveConflictUseServer(surfaceId)}
            data-testid="conflict-use-server"
            className="btn-secondary"
          >
            Use latest server state
          </button>
        </div>
      </div>
    );
  };

  // LEFT COLUMN: Lesson title -> progress segments -> step explanation -> widget -> named sources -> Back / Next step
  const lessonColumn = (
    <div
      ref={lessonScrollRef}
      data-testid="lesson-teaching-pane"
      className="min-h-0 min-w-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6 sm:px-8 sm:py-8">
        {/* Lesson Title + Segmented Progress Bar + Step N of M */}
        <header className="space-y-4" data-release-id={pinnedReleaseId || undefined}>
          <h1 className="font-display text-display text-balance text-ink">{displayLessonTitle}</h1>

          <div className="flex items-center gap-4">
            <div
              role="group"
              aria-label="Lesson steps"
              data-testid="step-progress-segments"
              className="flex min-w-0 flex-1 items-center gap-2"
            >
              {Array.from({ length: totalBeats }, (_, idx) => {
                const beat = beats[idx];
                const isCurrent = lessonView === 'step' && idx === currentBeatIndex;
                const isVisited = lessonView !== 'step' || idx < currentBeatIndex;
                const labelText = beat?.learner?.title || beat?.title || `Step ${idx + 1}`;
                return (
                  <button
                    key={beat?.beatId ?? idx}
                    type="button"
                    disabled={progressBusy}
                    aria-current={isCurrent ? 'step' : undefined}
                    aria-label={`Step ${idx + 1} of ${totalBeats}: ${labelText}`}
                    data-testid={`step-segment-${idx}`}
                    data-active={isCurrent ? 'true' : 'false'}
                    onClick={() => void handleGoToStep(idx)}
                    className="group flex min-w-0 flex-1 items-center py-2"
                  >
                    <span
                      className={`block h-1.5 w-full rounded-full transition-colors ${
                        isCurrent
                          ? 'bg-accent'
                          : isVisited
                            ? 'bg-accent/60 group-hover:bg-accent'
                            : 'bg-line group-hover:bg-ink-faint'
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            <p
              className="shrink-0 text-note text-ink-faint tabular-nums"
              data-testid="step-indicator"
            >
              {lessonView === 'quiz'
                ? 'Quiz'
                : lessonView === 'complete'
                  ? 'Complete'
                  : `Step ${currentBeatIndex + 1} of ${totalBeats}`}
            </p>
          </div>
        </header>

        {lessonView === 'quiz' && quizQuestions.length > 0 ? (
          <>
            {progressError && (
              <p role="alert" className="text-note text-bad">
                {progressError}
              </p>
            )}
            <LessonQuizPanel
              quizQuestions={quizQuestions}
              questionIndex={quizQuestionIndex}
              surfaces={surfaces}
              totalBeats={totalBeats}
              retakeEpoch={quizRetakeEpoch}
              busy={progressBusy}
              widgetErrors={widgetErrors}
              faultedSurfaceIds={faultedSurfaceIds}
              onSelectQuestion={handleSelectQuizQuestion}
              onGoToStep={(beatIndex) => void handleGoToStep(beatIndex)}
              onFinishQuiz={handleCompleteLesson}
              onRetryLoad={() => void fetchSession(true)}
              onContinueInChat={() => {
                if (!isDesktop) openTutorSheet();
              }}
              renderConflictBanner={renderConflictBanner}
            />
          </>
        ) : lessonView === 'complete' ? (
          <>
            {progressError && (
              <p role="alert" className="text-note text-bad">
                {progressError}
              </p>
            )}
            <LessonEndScreen
              quizQuestions={quizQuestions}
              surfaces={surfaces}
              nextStep={nextStep}
              busy={progressBusy}
              isGuest={guestMode}
              onGoToStep={(beatIndex) => void handleGoToStep(beatIndex)}
              onRetakeQuiz={handleRetakeQuiz}
            />
          </>
        ) : (
          <>
        {/* Step Teaching Text (or fallback step title + concept for unwritten Lessons) */}
        <section aria-label="Step explanation" className="space-y-3">
          {currentBeat?.learner ? (
            <>
              <h2 className="text-title text-ink" data-testid="step-title">
                {currentBeat.learner.title}
              </h2>
              <div data-testid="step-explanation">
                <CitationText
                  text={currentBeat.learner.explain}
                  citations={citations}
                  onOpenCitation={handleOpenCitation}
                />
              </div>
              {currentBeat.learner.tryIt && (
                <p className="pt-1 text-body text-ink-muted" data-testid="step-try-it">
                  <strong className="font-semibold text-ink">Try it.</strong>{' '}
                  {currentBeat.learner.tryIt}
                </p>
              )}
            </>
          ) : (
            <>
              <h2 className="text-title text-ink" data-testid="step-title">
                {currentBeat?.title || displayLessonTitle}
              </h2>
              <div className="prose-tutor" data-testid="step-explanation">
                <p>{currentBeat?.targetConcept || lessonSummary}</p>
              </div>
            </>
          )}
        </section>

        {/* Step Interactive Widget (rendered directly inline, zero Stage tab bar) */}
        <section
          aria-label="Step activity"
          data-testid="step-widget-region"
          className="flex flex-col gap-5"
        >
          {widgetErrors.length > 0 && (
            <div
              role="alert"
              data-testid="step-widget-error"
              className="panel border-bad p-5 text-ui"
            >
              <p className="font-medium text-ink">{widgetErrors[0].message}</p>
              <button
                type="button"
                onClick={() => void fetchSession(true)}
                data-testid="step-widget-retry"
                className="btn-secondary mt-3"
              >
                Try again
              </button>
            </div>
          )}

          {stepSurfaces.map((surface) => (
            <div
              key={surface.surfaceId}
              data-testid={`lesson-surface-${surface.surfaceId}`}
              data-surface-id={surface.surfaceId}
            >
              {renderConflictBanner(surface.surfaceId)}
              <DynamicA2uiSurface
                surface={surface}
                simulateRenderError={Boolean(faultedSurfaceIds[surface.surfaceId])}
                onContinueInChat={() => {
                  if (!isDesktop) openTutorSheet();
                }}
              />
            </div>
          ))}

          {extraSurfaces.length > 0 && (
            <div
              aria-labelledby="another-way-heading"
              data-testid="extra-widgets-region"
              className="flex flex-col gap-5 border-t border-line pt-5"
            >
              <h3
                id="another-way-heading"
                data-testid="another-way-heading"
                className="text-lead font-semibold text-ink"
              >
                Another way to see it
              </h3>
              {extraSurfaces.map((surface) => (
                <div
                  key={surface.surfaceId}
                  data-testid={`lesson-surface-${surface.surfaceId}`}
                  data-surface-id={surface.surfaceId}
                >
                  {renderConflictBanner(surface.surfaceId)}
                  <DynamicA2uiSurface
                    surface={surface}
                    simulateRenderError={Boolean(faultedSurfaceIds[surface.surfaceId])}
                    onContinueInChat={() => {
                      if (!isDesktop) openTutorSheet();
                    }}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Named Official Document Sources directly below the widget */}
        {namedStepSources.length > 0 && (
          <section
            aria-label="Step sources"
            data-testid="lesson-sources"
            className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-note text-ink-faint"
          >
            <span className="shrink-0 font-medium text-ink-faint">Sources:</span>
            {namedStepSources.map((source, idx) => (
              <React.Fragment key={`${source.docSlug}-${source.index}`}>
                {idx > 0 && <span aria-hidden="true">·</span>}
                <button
                  type="button"
                  popoverTarget={SOURCE_CARD_ID}
                  data-testid="lesson-source-link"
                  data-citation-index={source.index}
                  data-doc-slug={source.docSlug}
                  onClick={(e) => handleOpenCitation(source.index, e.currentTarget)}
                  className="text-left text-ink-muted underline decoration-line underline-offset-4 hover:text-ink"
                >
                  {source.docTitle}
                </button>
              </React.Fragment>
            ))}
          </section>
        )}

        {draftSyncNotice && (
          <p role="status" data-testid="draft-sync-notice" className="text-note text-ok">
            {draftSyncNotice}
          </p>
        )}

        {progressError && (
          <p role="alert" className="text-note text-bad">
            {progressError}
          </p>
        )}

        {/* Step Navigation: Back / Next step (or Take the quiz / Finish lesson on last step) */}
        <nav
          aria-label="Step navigation"
          data-testid="step-navigation"
          className="flex items-center justify-between gap-4 border-t border-line pt-5"
        >
          <button
            type="button"
            disabled={progressBusy || currentBeatIndex <= 0}
            onClick={() => void handleGoToStep(currentBeatIndex - 1)}
            data-testid="step-back-button"
            className="btn-quiet"
          >
            Back
          </button>

          {currentBeatIndex < totalBeats - 1 ? (
            <button
              type="button"
              disabled={progressBusy}
              onClick={() => void handleGoToStep(currentBeatIndex + 1)}
              data-testid="step-next-button"
              className="btn-primary"
            >
              Next step
            </button>
          ) : quizQuestions.length > 0 ? (
            <button
              type="button"
              disabled={progressBusy}
              onClick={handleStartQuiz}
              data-testid="take-quiz-button"
              className="btn-primary"
            >
              Take the quiz
            </button>
          ) : (
            <button
              type="button"
              disabled={progressBusy}
              onClick={handleCompleteLesson}
              data-testid="finish-lesson-button"
              className="btn-primary"
            >
              Finish lesson
            </button>
          )}
        </nav>
          </>
        )}
      </div>
    </div>
  );

  // RIGHT COLUMN (>= 1024px, ~400px) / MODAL SHEET (< 1024px): Tutor
  const tutorInner = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="flex items-baseline gap-2">
          <h2 className="text-body font-semibold text-ink">Tutor</h2>
          {guestMode && (
            <span
              data-testid="guest-tutor-remaining"
              className="text-note text-ink-faint tabular-nums"
            >
              {Math.max(0, guestMessageLimit - guestMessagesUsed)} of {guestMessageLimit} free left
            </span>
          )}
        </div>
        {!isDesktop && (
          <button
            type="button"
            onClick={closeTutorSheet}
            data-testid="tutor-sheet-close"
            className="btn-quiet"
          >
            Close
          </button>
        )}
      </div>

      {!isDesktop && tutorSheetOpen && assessmentLock && (
        <AssessmentLockBanner
          lock={assessmentLock}
          checking={checkingLock}
          onCheckAgain={() => void checkAssessmentLockStatus()}
        />
      )}

      {!isDesktop && tutorSheetOpen && degradationNotice && (
        <DegradationNotice
          mode={degradationNotice.mode}
          message={degradationNotice.message}
          retryAfterSeconds={degradationNotice.retryAfterSeconds}
          onDismiss={() => setDegradationNotice(null)}
        />
      )}

      {/* Chat Transcript */}
      <div
        ref={tutorScrollRef}
        data-testid="tutor-scroll-container"
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        <div aria-label="Tutor conversation" className="flex flex-col gap-5">
          {messages.length === 0 && !isStreaming && (
            <p className="text-ui text-ink-muted" data-testid="tutor-empty-fallback">
              Ask anything about this step.
            </p>
          )}

          {messages.map((msg) => {
            const isUser = msg.role === 'user';
            const text = getMessagePlainText(msg);
            if (!text) return null;
            const opener = !isUser && isOpenerMessage(msg);

            return (
              <div
                key={msg.id}
                data-testid={isUser ? 'message-user' : 'message-assistant'}
                data-message-kind={isUser ? 'user' : opener ? 'opener' : 'reply'}
                className={isUser ? 'flex justify-end' : 'flex flex-col gap-3'}
              >
                <span className="sr-only">{isUser ? 'You said' : 'Tutor said'}</span>
                {isUser ? (
                  <p className="max-w-[85%] rounded-2xl bg-raised px-3.5 py-2 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                    {text}
                  </p>
                ) : (
                  <CitationText
                    text={text}
                    citations={citations}
                    onOpenCitation={handleOpenCitation}
                  />
                )}
              </div>
            );
          })}

          {isStreaming && streamingAssistantText && (
            <div data-testid="message-assistant-streaming" className="flex flex-col gap-2">
              <CitationText
                text={streamingAssistantText}
                citations={citations}
                onOpenCitation={handleOpenCitation}
              />
            </div>
          )}

          {isStreaming && (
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

          {statusNotice && !isStreaming && (
            <p
              role="status"
              data-testid="tutor-status-notice"
              className="text-note text-ink-faint"
            >
              {statusNotice}
            </p>
          )}

          {incompleteTurn && !isStreaming && (
            <div
              role="alert"
              data-testid="incomplete-reply-banner"
              className="panel border-warn p-4 text-ui"
            >
              <p className="text-ink">
                {incompleteTurn.status === 'incomplete_length'
                  ? 'The Tutor reply hit its length limit before finishing. Your message is saved safely.'
                  : 'The Tutor returned an empty reply. Your message is saved safely.'}
              </p>
              <button
                type="button"
                disabled={Boolean(assessmentLock) || isStreaming}
                onClick={handleRetryIncomplete}
                className="btn-secondary mt-3"
                data-testid="retry-reply-button"
              >
                Retry reply
              </button>
            </div>
          )}

          {turnError && !isStreaming && (
            <div role="alert" data-testid="tutor-turn-error" className="panel border-bad p-4 text-ui text-bad">
              {turnError}
            </div>
          )}

          <div ref={chatEndRef} />
        </div>
      </div>

      {/* Per-Step Suggested Questions + "Show me another way" + Composer (or Guest Free-Account Prompt after 5 messages) */}
      <div className="shrink-0 border-t border-line bg-canvas px-4 py-3">
        {guestTutorLimitReached ? (
          <div
            role="status"
            data-testid="guest-tutor-limit-prompt"
            className="panel space-y-3 border-line p-4 text-ui"
          >
            <p className="font-medium text-ink">
              You&apos;ve used your {guestMessageLimit} free Tutor messages.
            </p>
            <p className="text-note text-ink-muted">
              Create a free account to keep asking the Tutor and save your progress. You can still
              finish this lesson, its activities, and the quiz right here.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href={`/sign-up?returnTo=${encodeURIComponent(guestReturnTo)}`}
                data-testid="guest-tutor-signup-link"
                className="btn-primary"
              >
                Create a free account
              </Link>
              <Link
                href={`/sign-in?returnTo=${encodeURIComponent(guestReturnTo)}`}
                data-testid="guest-tutor-signin-link"
                className="btn-quiet"
              >
                Sign in
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {stepStarters.length > 0 && (
                <div
                  aria-label="Suggested questions"
                  data-testid="tutor-starters"
                  className="inline-flex flex-wrap gap-2"
                >
                  {stepStarters.map((prompt, idx) => (
                    <button
                      key={`${currentBeat?.beatId ?? currentBeatIndex}-${idx}`}
                      type="button"
                      disabled={Boolean(assessmentLock) || isStreaming}
                      onClick={() => handleSendMessage(prompt)}
                      data-testid={`tutor-starter-${idx}`}
                      className="rounded-2xl border border-line bg-surface px-3 py-1.5 text-left text-note text-ink-muted hover:border-ink-faint hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                disabled={Boolean(assessmentLock) || isStreaming || !sessionId}
                onClick={handleShowAnotherWay}
                data-testid="show-another-way-button"
                className="rounded-2xl border border-line bg-surface px-3 py-1.5 text-left text-note text-ink-muted hover:border-ink-faint hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
              >
                Show me another way
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
            >
              <div className="flex items-end gap-2 rounded-3xl border border-line bg-surface p-1.5 focus-within:border-ink-faint">
                <label htmlFor="lesson-tutor-composer" className="sr-only">
                  Ask about this step
                </label>
                <textarea
                  ref={composerRef}
                  id="lesson-tutor-composer"
                  rows={1}
                  value={composerInput}
                  onChange={(e) => setComposerInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      e.preventDefault();
                      handleSendMessage();
                    }
                  }}
                  placeholder="Ask about this step"
                  className="max-h-32 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-3 py-2 text-ui leading-normal text-ink outline-none placeholder:text-ink-faint"
                />
                {isStreaming ? (
                  <button
                    type="button"
                    onClick={() => void handleStopTurn()}
                    className="btn-secondary"
                    data-testid="tutor-stop-button"
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!composerInput.trim() || !sessionId || Boolean(assessmentLock)}
                    className="btn-secondary"
                    data-testid="tutor-send-button"
                  >
                    Send
                  </button>
                )}
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );

  return (
    <WidgetCallbacksContext.Provider value={widgetCallbacks}>
      <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
        <div className="shrink-0">
          {guestMode ? (
            <header
              data-testid="guest-lesson-header"
              className="sticky top-0 z-30 h-14 border-b border-line bg-canvas"
            >
              <div className="page flex h-full items-center gap-3 sm:gap-6">
                <Logo />
                <div className="ml-auto flex items-center gap-3 sm:gap-4">
                  <Link
                    href={`/sign-in?returnTo=${encodeURIComponent(guestReturnTo)}`}
                    className="btn-quiet whitespace-nowrap"
                  >
                    Sign in
                  </Link>
                  <Link
                    href={`/sign-up?returnTo=${encodeURIComponent(guestReturnTo)}`}
                    data-testid="guest-header-signup-link"
                    className="btn-secondary px-3 text-note whitespace-nowrap sm:px-4 sm:text-ui"
                  >
                    Create a free account
                  </Link>
                </div>
              </div>
            </header>
          ) : (
            <TopNav learnerEmail={learnerEmail} />
          )}
        </div>

        {assessmentLock && (isDesktop || !tutorSheetOpen) && (
          <AssessmentLockBanner
            lock={assessmentLock}
            checking={checkingLock}
            onCheckAgain={() => void checkAssessmentLockStatus()}
          />
        )}

        {degradationNotice && (isDesktop || !tutorSheetOpen) && (
          <DegradationNotice
            mode={degradationNotice.mode}
            message={degradationNotice.message}
            retryAfterSeconds={degradationNotice.retryAfterSeconds}
            onDismiss={() => setDegradationNotice(null)}
          />
        )}

        {/* Screen-reader live region announcing new Tutor messages */}
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
          data-testid="tutor-live-announcement"
        >
          {liveAnnouncement}
        </div>

        <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {loading ? (
            <div className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8">
              <p role="status" className="text-ui text-ink-muted">
                Opening your lesson…
              </p>
            </div>
          ) : sessionError ? (
            <div className="mx-auto w-full max-w-3xl px-5 py-8 sm:px-8">
              <div role="alert" className="panel p-6">
                <p className="text-ui text-bad">{sessionError}</p>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void fetchSession(false)}
                    className="btn-secondary"
                  >
                    Try again
                  </button>
                  {guestMode && (
                    <Link
                      href={`/sign-up?returnTo=${encodeURIComponent(`/lessons/${lessonId}`)}`}
                      className="btn-primary"
                    >
                      Create a free account
                    </Link>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
              {/* 1. Lesson Teaching Column (full width on < 1024px, flex-1 left column on >= 1024px) */}
              {lessonColumn}

              {/* 2. Mobile-only bottom "Ask the Tutor" trigger (< 1024px) */}
              <div className="shrink-0 border-t border-line bg-surface px-4 py-3 lg:hidden">
                <button
                  ref={openTutorSheetBtnRef}
                  type="button"
                  onClick={openTutorSheet}
                  data-testid="open-tutor-sheet-button"
                  className="btn-secondary w-full"
                >
                  Ask the Tutor
                </button>
              </div>

              {/* 3. Tutor Column (>= 1024px, ~400px right side) OR Mobile Sheet (< 1024px when open) */}
              {isDesktop ? (
                <section
                  aria-label="Tutor"
                  data-testid="workspace-tutor-pane"
                  className="hidden min-h-0 lg:flex lg:w-[400px] lg:shrink-0 lg:flex-col lg:border-l lg:border-line"
                >
                  {tutorInner}
                </section>
              ) : tutorSheetOpen ? (
                <div
                  data-testid="tutor-sheet-backdrop"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) {
                      closeTutorSheet();
                    }
                  }}
                  className="fixed inset-0 z-50 flex flex-col justify-end bg-canvas/75"
                >
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Tutor"
                    data-testid="tutor-sheet"
                    className="flex h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-line bg-canvas"
                  >
                    {tutorInner}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </main>

        <SourceCard citation={activeCitation} />
      </div>
    </WidgetCallbacksContext.Provider>
  );
}
