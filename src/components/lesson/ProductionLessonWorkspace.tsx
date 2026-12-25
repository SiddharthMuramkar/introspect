'use client';

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { UIMessage } from 'ai';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataTurnStatusPayload,
  DataWidgetFallbackPayload,
  LessonProgressDTO,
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
import { CCAF_CATALOG_ID } from '@/lib/a2ui/ccaf-catalog-shared';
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
import type { DependencyDegradationMode } from '@/lib/limits/degradation';
import { TopNav } from '@/components/chrome/TopNav';
import { AssessmentLockBanner } from './AssessmentLockBanner';
import { CitationText } from './CitationText';
import { DegradationNotice } from './DegradationNotice';
import { SOURCE_CARD_ID, SourceCard } from './SourceCard';

const VALID_DEGRADATION_MODES = new Set<DependencyDegradationMode>([
  'lithosai_unavailable',
  'quota_exceeded',
  'spend_cap_reached',
  'answer_disclosure_paused',
  'pinecone_unavailable',
  'pinecone_ru_capped',
  'neon_unavailable',
  'auth_provider_unavailable',
]);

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
    isActiveStageTab: payload.placement === 'stage' ? true : false,
    displayOrder: existing?.displayOrder ?? prev.length,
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

interface DraftConflictState {
  surfaceId: string;
  currentRevision: number;
  currentState: Record<string, unknown>;
  currentSurface: PersistedSurfaceDTO;
  localPatch: Record<string, unknown>;
  conflicts: DraftFieldConflict[];
}

const DEFAULT_STARTERS = [
  'Walk me through this beat and check my understanding.',
  'Why do hook rules enforce limits more reliably than prompt instructions?',
  'Look up official PreToolUse hook decision rules.',
] as const;

declare global {
  interface Window {
    __introspectTriggerSurfaceRenderFault?: (surfaceId: string) => void;
    __introspectClearSurfaceRenderFault?: (surfaceId: string) => void;
  }
}

export interface ProductionLessonWorkspaceProps {
  lessonId: string;
  learnerEmail: string | null;
  stillWorkingDelayMs?: number;
}

export function ProductionLessonWorkspace({
  lessonId,
  learnerEmail,
  stillWorkingDelayMs = 10_000,
}: ProductionLessonWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string>('');
  const [learnerId, setLearnerId] = useState<string>('');
  const [lessonTitle, setLessonTitle] = useState<string>(lessonId);
  const [lessonSummary, setLessonSummary] = useState<string>('');
  const [pinnedReleaseId, setPinnedReleaseId] = useState<string>('');
  const [beats, setBeats] = useState<TeachingBeatDTO[]>([]);
  const [progress, setProgress] = useState<LessonProgressDTO | null>(null);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [surfaces, setSurfaces] = useState<PersistedSurfaceDTO[]>([]);
  const [widgetErrors, setWidgetErrors] = useState<StepWidgetLoadErrorDTO[]>([]);
  const [citations, setCitations] = useState<CitationRecord[]>([]);
  const [incompleteTurn, setIncompleteTurn] = useState<{
    logicalTurnId: string;
    submissionId?: string;
    status: 'incomplete_length' | 'incomplete_empty';
  } | null>(null);

  // Stage & Mobile Pane state (Stage stays completely hidden until first stage surface exists)
  const [activeStageSurfaceId, setActiveStageSurfaceId] = useState<string>('');
  const [mobilePane, setMobilePane] = useState<'tutor' | 'stage'>('tutor');

  // Optimistic Draft sync state ($0 local edits + 409 merge/conflict UI)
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
  const [liveFallbacks, setLiveFallbacks] = useState<DataWidgetFallbackPayload[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);

  // Beat progress controls
  const [progressBusy, setProgressBusy] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [followupOpen, setFollowupOpen] = useState(false);
  const [followupDraft, setFollowupDraft] = useState('');

  // Citation popover
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);

  // Per-surface fault isolation state (supports deterministic E2E testing of SurfaceErrorBoundary)
  const [faultedSurfaceIds, setFaultedSurfaceIds] = useState<Record<string, boolean>>({});

  // Refs for scroll preservation, timers, and latest state
  const activeAbortRef = useRef<AbortController | null>(null);
  const activeTurnRef = useRef<{ logicalTurnId: string; turnId?: string } | null>(null);
  const stillWorkingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const citationPillRef = useRef<HTMLElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollTopRef = useRef<number>(0);
  const stagePanelRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const stageScrollTopsRef = useRef<Map<string, number>>(new Map());

  const draftBaseStateRef = useRef<Record<string, { revision: number; state: Record<string, unknown> }>>({});
  const draftDebounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const draftVersionCounterRef = useRef<Record<string, number>>({});
  const stateRef = useRef({
    sessionId,
    learnerId,
    surfaces,
    dirtyDraftOverlay,
  });
  stateRef.current = { sessionId, learnerId, surfaces, dirtyDraftOverlay };

  const stageSurfaces = useMemo(
    () => surfaces.filter((s) => s.placement === 'stage'),
    [surfaces]
  );
  const inlineSurfaces = useMemo(
    () => surfaces.filter((s) => s.placement === 'inline'),
    [surfaces]
  );
  const hasStage = stageSurfaces.length > 0;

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

  const hydrateFromSession = useCallback((data: SessionStateResponse) => {
    if (data.learnerId) {
      ensureBrowserDraftScopeForLearner(data.learnerId);
    }

    setSessionId(data.sessionId);
    setLearnerId(data.learnerId);
    setLessonTitle(data.lessonTitle);
    setLessonSummary(data.lessonSummary ?? '');
    setPinnedReleaseId(data.pinnedContentReleaseId ?? '');
    setBeats(data.beats ?? []);
    setProgress(data.progress ?? null);
    setMessages(data.messages ?? []);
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

    // Select active Stage tab if Stage surfaces exist
    const restoredStage = restoredSurfaces.filter((s) => s.placement === 'stage');
    if (restoredStage.length > 0) {
      setActiveStageSurfaceId((prev) => {
        if (prev && restoredStage.some((s) => s.surfaceId === prev)) return prev;
        const serverActive = restoredStage.find((s) => s.isActiveStageTab);
        return serverActive?.surfaceId ?? restoredStage[0].surfaceId;
      });
    } else {
      setActiveStageSurfaceId('');
      setMobilePane('tutor');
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

  const fetchSession = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setSessionError(null);
      }
      try {
        const res = await fetch(
          `/api/lesson/session?lessonId=${encodeURIComponent(lessonId)}`,
          { cache: 'no-store', credentials: 'same-origin' }
        );
        if (res.status === 401) {
          window.location.href = `/sign-in?returnTo=${encodeURIComponent(`/lessons/${lessonId}`)}`;
          return;
        }
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(errBody?.error || `Failed to load lesson (${res.status})`);
        }
        const data = (await res.json()) as SessionStateResponse;
        hydrateFromSession(data);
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

  // Re-check assessment lock on mount, window focus, and tab visibility return so the banner
  // clears automatically once an attempt closes in another tab!
  useEffect(() => {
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
  }, [checkAssessmentLockStatus]);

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

  // Restore scroll positions cleanly when switching Stage tabs or mobile Tutor | Stage panes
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

  useEffect(() => {
    if (!hasStage || mobilePane === 'tutor') {
      chatEndRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [messages.length, streamingAssistantText, isStreaming, hasStage, mobilePane]);

  // Optimistic Draft Synchronization ($0 PATCH + 409 deterministic 3-way merge / conflict UI)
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

          // Only clear dirty overlay if learner hasn't typed newer edits while PATCH was in flight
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
          // Preserve dirtyDraftOverlay and localStorage draft completely intact!
          return;
        }

        if (res.status === 503 || res.status === 429) {
          const errBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const notice = extractDegradationNotice(errBody);
          if (notice) {
            setDegradationNotice(notice);
          }
          // Preserve dirtyDraftOverlay and localStorage draft completely intact!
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
            // Disjoint field edits -> auto-merge cleanly & resubmit against currentRevision!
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
            // Same-field conflict -> surface calm non-destructive conflict choice UI!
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

  // Deterministic $0 RPC caller (`POST /api/a2ui/rpc`)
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
      setDegradationNotice(null);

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
      const args = Array.isArray(selected)
        ? { selectedOptionIds: selected }
        : { selectedOptionId: selected };
      await invokeSurfaceRpc({
        surfaceId,
        submissionId: makeClientId('cc_sub'),
        fn: 'checkConceptAnswer',
        args,
      });
      // Clear local draft overlay for this graded check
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
      submissionId?: string;
      widgetEvent?: WidgetActionEvent;
    }) => {
      if (!sessionId || isStreaming) return;

      setTurnError(null);
      setStatusNotice(null);
      setLiveFallbacks([]);
      setStreamingAssistantText('');
      setIsStreaming(true);

      clearStillWorkingTimer();
      stillWorkingTimerRef.current = setTimeout(() => {
        setStillWorking(true);
      }, stillWorkingDelayMs);

      const controller = new AbortController();
      activeAbortRef.current = controller;
      const activeTurn: { logicalTurnId: string; turnId?: string } = { logicalTurnId: params.logicalTurnId };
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
              // Preserve unsaved local draft cleanly without showing a destructive error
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
                    if (a2uiPayload.placement === 'stage') {
                      setActiveStageSurfaceId(a2uiPayload.surfaceId);
                    }
                  } else if (parsed.type === 'data-widget-fallback' && parsed.data) {
                    const fb = parsed.data as DataWidgetFallbackPayload;
                    setLiveFallbacks((prev) => [...prev, fb]);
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
        setLiveFallbacks([]);
        setIsStreaming(false);
      }
    },
    [
      sessionId,
      isStreaming,
      stillWorkingDelayMs,
      clearStillWorkingTimer,
      fetchSession,
      extractAssessmentLockFrom403,
    ]
  );

  const handleSendMessage = useCallback(
    (overrideText?: string, extra?: { submissionId?: string; widgetEvent?: WidgetActionEvent }) => {
      const trimmed = (overrideText ?? composerInput).trim();
      if (!trimmed || isStreaming || !sessionId || assessmentLock) return;
      if (!overrideText) setComposerInput('');
      void executeTutorTurn({
        userText: trimmed,
        logicalTurnId: makeClientId('lt'),
        retry: false,
        submissionId: extra?.submissionId,
        widgetEvent: extra?.widgetEvent,
      });
    },
    [composerInput, isStreaming, sessionId, assessmentLock, executeTutorTurn]
  );

  const handleAskTutorAboutElement = useCallback(
    (prompt: string, context: Record<string, unknown>) => {
      if (isStreaming || !sessionId) return;
      setMobilePane('tutor');
      const surfaceId = typeof context.surfaceId === 'string' ? context.surfaceId : 'stage_diagram';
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
    [isStreaming, sessionId, handleSendMessage]
  );

  const handleTriggerCheckpoint = useCallback(
    (event: WidgetActionEvent) => {
      if (isStreaming || !sessionId) return;
      setMobilePane('tutor');
      const promptText =
        typeof event.context.prompt === 'string'
          ? event.context.prompt
          : `Review my progress on ${event.surfaceId} (${event.name}).`;
      handleSendMessage(promptText, {
        submissionId: event.submissionId.startsWith('sim_sub_') || event.submissionId.startsWith('cc_sub_')
          ? event.submissionId
          : undefined,
        widgetEvent: event,
      });
    },
    [isStreaming, sessionId, handleSendMessage]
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
      retry: true,
    });
  };

  const handleProgressMutation = async (payload: Record<string, unknown>) => {
    if (!sessionId || progressBusy) return;
    setProgressBusy(true);
    setProgressError(null);
    try {
      const res = await fetch('/api/lesson/progress', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, ...payload }),
      });
      const body = (await res.json().catch(() => null)) as {
        progress?: LessonProgressDTO;
        surfaces?: PersistedSurfaceDTO[];
        widgetErrors?: StepWidgetLoadErrorDTO[];
        error?: string;
      } | null;
      if (!res.ok) {
        throw new Error(body?.error || `Progress update failed (${res.status})`);
      }
      if (body?.progress) {
        setProgress(body.progress);
      }
      if (Array.isArray(body?.surfaces)) {
        const nextSurfaces = body.surfaces;
        setSurfaces(nextSurfaces);
        for (const s of nextSurfaces) {
          if (!draftBaseStateRef.current[s.surfaceId]) {
            draftBaseStateRef.current[s.surfaceId] = {
              revision: s.revision,
              state: extractClientSurfaceState(s),
            };
          }
        }
        const nextStageSurfaces = nextSurfaces.filter((s) => s.placement === 'stage');
        if (nextStageSurfaces.length > 0) {
          const nextBeat =
            body.progress !== undefined
              ? beats[body.progress.currentBeatIndex]
              : undefined;
          const stepStageSurface = nextBeat
            ? nextStageSurfaces.find(
                (s) => s.assetId && nextBeat.assetIds.includes(s.assetId)
              )
            : undefined;
          setActiveStageSurfaceId((prev) => {
            if (stepStageSurface) return stepStageSurface.surfaceId;
            if (prev && nextStageSurfaces.some((s) => s.surfaceId === prev)) return prev;
            const serverActive = nextStageSurfaces.find((s) => s.isActiveStageTab);
            return serverActive?.surfaceId ?? nextStageSurfaces[0].surfaceId;
          });
        }
      }
      if (body?.widgetErrors !== undefined) {
        setWidgetErrors(body.widgetErrors);
      } else if (Array.isArray(body?.surfaces)) {
        setWidgetErrors([]);
      }
    } catch (err) {
      setProgressError(err instanceof Error ? err.message : 'Unable to update progress');
    } finally {
      setProgressBusy(false);
    }
  };

  const handleAddFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    const note = followupDraft.trim();
    if (!note) return;
    await handleProgressMutation({ action: 'add_followup', note });
    setFollowupDraft('');
    setFollowupOpen(false);
  };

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

  // Track inline surfaces referenced in message parts vs orphaned inline surfaces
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

  const currentBeatIndex = progress?.currentBeatIndex ?? 0;
  const totalBeats = progress?.totalBeats ?? Math.max(1, beats.length);
  const currentBeat = beats[currentBeatIndex] ?? beats[0];
  const isClosingBeat = currentBeatIndex >= totalBeats - 1;
  const isCompleted = progress?.status === 'completed';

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
          Another tab or device updated the same field while you were editing. Choose which version to keep:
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

  const renderFallbackBanner = (fb: DataWidgetFallbackPayload, key: string) => (
    <div
      key={key}
      role="status"
      data-testid="widget-fallback-banner"
      className="panel border-warn p-4 text-ui"
    >
      <p className="font-medium text-ink">
        Interactive widget fallback ({fb.widgetKind.replace(/_/g, ' ')})
      </p>
      <p className="mt-1 text-ink-muted">
        The widget could not be validated after {fb.retriesAttempted} self-repair attempt. Your
        existing Stage tabs and drafts were preserved intact.
      </p>
      {fb.canRetry && (
        <button
          type="button"
          disabled={isStreaming}
          onClick={() =>
            handleSendMessage(`Please retry opening the ${fb.widgetKind.replace(/_/g, ' ')} widget.`)
          }
          data-testid="widget-fallback-retry"
          className="btn-secondary mt-3"
        >
          Retry widget
        </button>
      )}
    </div>
  );

  // Tutor pane content (used standalone when !hasStage, or as left/mobile-tab pane when hasStage)
  const tutorColumn = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={tutorScrollRef}
        onScroll={(e) => {
          tutorScrollTopRef.current = e.currentTarget.scrollTop;
        }}
        data-testid="tutor-scroll-container"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div
          className={`mx-auto flex w-full flex-col gap-6 px-5 py-6 sm:px-8 sm:py-8 ${
            hasStage ? 'max-w-2xl' : 'max-w-4xl'
          }`}
        >
          <header className="space-y-2" data-release-id={pinnedReleaseId || undefined}>
            <h1 className="font-display text-display text-balance text-ink">{lessonTitle}</h1>
            {lessonSummary && (
              <p className="max-w-[65ch] text-lead text-ink-muted">{lessonSummary}</p>
            )}
          </header>

          {/* Beat Progression & Explicit Controls */}
          <section aria-label="Lesson beat progress" className="panel p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div className="min-w-0">
                <p className="text-note text-ink-faint tabular-nums" data-testid="beat-indicator">
                  Beat {currentBeatIndex + 1} of {totalBeats}
                  {' · '}
                  <span className={isCompleted ? 'text-ok' : 'text-accent'}>
                    {isCompleted ? 'Completed' : 'In progress'}
                  </span>
                </p>
                {currentBeat && (
                  <h2 className="mt-1 text-body font-medium text-ink">{currentBeat.title}</h2>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 text-note text-ink-faint tabular-nums">
                <span data-testid="completed-beats-count">
                  Completed: {progress?.completedBeats.length ?? 0}
                </span>
                <span data-testid="skipped-beats-count">
                  Skipped: {progress?.skippedBeats.length ?? 0}
                </span>
                <span data-testid="followups-count">
                  Follow-ups: {progress?.followups.length ?? 0}
                </span>
              </div>
            </div>

            {currentBeat?.targetConcept && (
              <p className="mt-2 text-ui text-ink-muted">{currentBeat.targetConcept}</p>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-3">
              {!isClosingBeat && !isCompleted && (
                <>
                  <button
                    type="button"
                    disabled={progressBusy}
                    onClick={() => void handleProgressMutation({ action: 'advance_beat' })}
                    className="btn-secondary"
                    data-testid="advance-beat-button"
                  >
                    Next beat
                  </button>
                  <button
                    type="button"
                    disabled={progressBusy}
                    onClick={() =>
                      void handleProgressMutation({
                        action: 'skip_beat',
                        reason: 'Skipped by learner',
                      })
                    }
                    className="btn-quiet"
                    data-testid="skip-beat-button"
                  >
                    Skip beat
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={progressBusy}
                onClick={() => setFollowupOpen((v) => !v)}
                className="btn-quiet"
                data-testid="toggle-followup-button"
              >
                Save follow-up
              </button>

              <button
                type="button"
                disabled={progressBusy || !isClosingBeat || isCompleted}
                onClick={() => void handleProgressMutation({ action: 'complete_lesson' })}
                className="btn-secondary ml-auto"
                data-testid="complete-lesson-button"
              >
                {isCompleted ? 'Lesson completed' : 'Complete lesson'}
              </button>
            </div>

            {!isClosingBeat && !isCompleted && (
              <p className="mt-2 text-note text-ink-faint">
                Lesson completion unlocks at the closing beat ({totalBeats} of {totalBeats}).
              </p>
            )}

            {followupOpen && (
              <form onSubmit={handleAddFollowup} className="mt-3 flex flex-wrap gap-2">
                <label htmlFor="followup-note-input" className="sr-only">
                  Follow-up note
                </label>
                <input
                  id="followup-note-input"
                  type="text"
                  value={followupDraft}
                  onChange={(e) => setFollowupDraft(e.target.value)}
                  placeholder="Add a follow-up topic to revisit later"
                  className="field min-w-0 flex-1"
                />
                <button
                  type="submit"
                  disabled={progressBusy || !followupDraft.trim()}
                  className="btn-secondary"
                  data-testid="save-followup-submit"
                >
                  Save note
                </button>
              </form>
            )}

            {progressError && (
              <p role="alert" className="mt-2 text-note text-bad">
                {progressError}
              </p>
            )}
          </section>

          {/* Explicit widget build failure state (step text stays readable; learner can retry) */}
          {widgetErrors.length > 0 && (
            <section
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
            </section>
          )}

          {/* Verified Official Sources Bar */}
          {citations.length > 0 && (
            <section
              aria-label="Verified official sources"
              className="flex flex-wrap items-center gap-2"
            >
              <span className="text-note text-ink-faint">Verified sources:</span>
              {citations.map((c) => (
                <button
                  key={c.index}
                  type="button"
                  popoverTarget={SOURCE_CARD_ID}
                  data-citation-index={c.index}
                  onClick={(e) => handleOpenCitation(c.index, e.currentTarget)}
                  className="citation-pill"
                  aria-label={`Source ${c.index}: ${c.docTitle}`}
                >
                  {c.index}
                </button>
              ))}
            </section>
          )}

          {/* Live Tutor Conversation + Inline ConceptCheck Widgets */}
          <section aria-label="Tutor conversation" className="flex flex-col gap-6 pb-4">
            {messages.length === 0 && !isStreaming && (
              <div className="panel p-5">
                <p className="text-ui text-ink-muted">
                  Ask a question or pick a prompt to begin Beat {currentBeatIndex + 1}.
                </p>
                <div className="mt-4 flex flex-wrap gap-3">
                  {DEFAULT_STARTERS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={Boolean(assessmentLock) || isStreaming}
                      onClick={() => handleSendMessage(prompt)}
                      className="btn-secondary max-w-full shrink whitespace-normal text-left"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              const text = getMessagePlainText(msg);
              const inlineIds = getMessageInlineSurfaceIds(msg);
              const fallbacks = getMessageFallbacks(msg);
              if (!text && inlineIds.length === 0 && fallbacks.length === 0) return null;

              return (
                <div
                  key={msg.id}
                  data-testid={isUser ? 'message-user' : 'message-assistant'}
                  className={isUser ? 'flex justify-end' : 'flex flex-col gap-4'}
                >
                  <span className="sr-only">{isUser ? 'You said' : 'Tutor said'}</span>
                  {isUser ? (
                    <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-body leading-normal break-words whitespace-pre-wrap text-ink">
                      {text}
                    </p>
                  ) : (
                    <>
                      {text && (
                        <CitationText
                          text={text}
                          citations={citations}
                          onOpenCitation={handleOpenCitation}
                        />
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
                              simulateRenderError={Boolean(faultedSurfaceIds[id])}
                              onContinueInChat={() => setMobilePane('tutor')}
                            />
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>
              );
            })}

            {/* Render any persisted inline surfaces not explicitly attached to a message part */}
            {unreferencedInlineSurfaces.map((s) => (
              <div key={s.surfaceId} data-testid={`inline-surface-${s.surfaceId}`}>
                {renderConflictBanner(s.surfaceId)}
                <DynamicA2uiSurface
                  surface={s}
                  simulateRenderError={Boolean(faultedSurfaceIds[s.surfaceId])}
                  onContinueInChat={() => setMobilePane('tutor')}
                />
              </div>
            ))}

            {isStreaming && liveFallbacks.map((fb, i) => renderFallbackBanner(fb, `live-fb-${i}`))}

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
                  Tutor is reasoning…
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

            {draftSyncNotice && (
              <p role="status" data-testid="draft-sync-notice" className="text-note text-ok">
                {draftSyncNotice}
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
                    ? 'The Tutor reply hit its length ceiling before finishing. Your message is saved safely.'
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
              <div role="alert" className="panel border-bad p-4 text-ui text-bad">
                {turnError}
              </div>
            )}

            <div ref={chatEndRef} />
          </section>
        </div>
      </div>

      {/* Dedicated non-overlapping bottom composer bar with always-available Stop */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSendMessage();
        }}
        className="shrink-0 border-t border-line bg-canvas px-4 py-3 sm:px-6"
      >
        <div
          className={`mx-auto flex w-full items-end gap-2 rounded-3xl border border-line bg-surface p-1.5 focus-within:border-ink-faint ${
            hasStage ? 'max-w-2xl' : 'max-w-4xl'
          }`}
        >
          <label htmlFor="lesson-tutor-composer" className="sr-only">
            Message the tutor
          </label>
          <textarea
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
            placeholder="Ask the Tutor"
            className="max-h-36 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-3.5 py-2 text-body leading-normal text-ink outline-none placeholder:text-ink-faint"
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
              className="btn-primary"
              data-testid="tutor-send-button"
            >
              Send
            </button>
          )}
        </div>
      </form>
    </div>
  );

  // Persistent Stage Panel (ONLY rendered once at least one placement==='stage' surface exists)
  const stageColumn = hasStage ? (
    <section
      aria-label="Stage workspace"
      data-testid="stage-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas lg:border-l lg:border-line"
    >
      {/* Persistent Stage Tab Bar */}
      <div
        role="tablist"
        aria-label="Open Stage widgets"
        data-testid="stage-tab-list"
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
              aria-selected={isActive}
              aria-pressed={isActive}
              aria-controls={`stage-tabpanel-${surface.surfaceId}`}
              data-testid={`stage-tab-${surface.surfaceId}`}
              onClick={() => handleSwitchStageTab(surface.surfaceId)}
              className="tab inline-flex items-center gap-2 whitespace-nowrap"
            >
              <span>{surface.title}</span>
              {hasConflict ? (
                <span
                  aria-label="Conflict"
                  className="size-2 rounded-full bg-warn"
                />
              ) : isDirty ? (
                <span
                  aria-label="Unsaved edits"
                  className="size-2 rounded-full bg-accent"
                />
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Persistent Mounted Tab Panels — NEVER unmounted on tab switch or mobile toggle! */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {stageSurfaces.map((surface) => {
          const isActive = surface.surfaceId === activeStageSurfaceId;
          return (
            <div
              key={surface.surfaceId}
              id={`stage-tabpanel-${surface.surfaceId}`}
              role="tabpanel"
              aria-hidden={!isActive}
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
              className={`absolute inset-0 overflow-y-auto px-5 py-6 sm:px-6 ${
                isActive ? 'z-10 opacity-100' : 'pointer-events-none z-0 opacity-0'
              }`}
            >
              {renderConflictBanner(surface.surfaceId)}
              <DynamicA2uiSurface
                surface={surface}
                simulateRenderError={Boolean(faultedSurfaceIds[surface.surfaceId])}
                onContinueInChat={() => handleSwitchMobilePane('tutor')}
              />
            </div>
          );
        })}
      </div>
    </section>
  ) : null;

  return (
    <WidgetCallbacksContext.Provider value={widgetCallbacks}>
      <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
        <div className="shrink-0">
          <TopNav learnerEmail={learnerEmail} />
        </div>

        {/* Calm Cross-Tab Assessment Lock Banner (auto-clears on focus when attempt ends) */}
        {assessmentLock && (
          <AssessmentLockBanner
            lock={assessmentLock}
            checking={checkingLock}
            onCheckAgain={() => void checkAssessmentLockStatus()}
          />
        )}

        {/* Calm Dependency Degradation / Quota / Outage Notice */}
        {degradationNotice && (
          <div className="shrink-0 border-b border-line bg-surface px-5 py-3">
            <DegradationNotice
              mode={degradationNotice.mode}
              message={degradationNotice.message}
              retryAfterSeconds={degradationNotice.retryAfterSeconds}
              onDismiss={() => setDegradationNotice(null)}
            />
          </div>
        )}

        {/* Mobile Tutor | Stage Switcher (ONLY rendered once Stage opens, strictly < lg) */}
        {!loading && !sessionError && hasStage && (
          <div
            role="tablist"
            aria-label="Workspace view"
            data-testid="mobile-pane-switcher"
            className="flex shrink-0 items-center gap-6 border-b border-line bg-surface px-5 lg:hidden"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mobilePane === 'tutor'}
              aria-pressed={mobilePane === 'tutor'}
              data-testid="mobile-tab-tutor"
              onClick={() => handleSwitchMobilePane('tutor')}
              className="tab"
            >
              Tutor
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobilePane === 'stage'}
              aria-pressed={mobilePane === 'stage'}
              data-testid="mobile-tab-stage"
              onClick={() => handleSwitchMobilePane('stage')}
              className="tab"
            >
              Stage ({stageSurfaces.length})
            </button>
          </div>
        )}

        <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {loading ? (
            <div className="mx-auto w-full max-w-4xl px-5 py-12 sm:px-8">
              <p role="status" className="text-ui text-ink-muted">
                Opening your lesson…
              </p>
            </div>
          ) : sessionError ? (
            <div className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-8">
              <div role="alert" className="panel p-6">
                <p className="text-ui text-bad">{sessionError}</p>
                <button
                  type="button"
                  onClick={() => void fetchSession(false)}
                  className="btn-secondary mt-4"
                >
                  Try again
                </button>
              </div>
            </div>
          ) : !hasStage ? (
            tutorColumn
          ) : (
            /* Split on desktop (>= 1024px); persistent mounted panes toggled on mobile (< 1024px) */
            <div className="relative flex min-h-0 flex-1 overflow-hidden lg:flex-row">
              <div
                aria-hidden={mobilePane !== 'tutor' ? undefined : false}
                data-testid="workspace-tutor-pane"
                className={`flex min-h-0 min-w-0 flex-col lg:static lg:z-auto lg:w-[46%] lg:shrink-0 lg:opacity-100 lg:pointer-events-auto ${
                  mobilePane === 'tutor'
                    ? 'absolute inset-0 z-10 opacity-100'
                    : 'pointer-events-none absolute inset-0 z-0 opacity-0'
                }`}
              >
                {tutorColumn}
              </div>

              <div
                data-testid="workspace-stage-pane"
                className={`flex min-h-0 min-w-0 flex-1 flex-col lg:static lg:z-auto lg:opacity-100 lg:pointer-events-auto ${
                  mobilePane === 'stage'
                    ? 'absolute inset-0 z-10 opacity-100'
                    : 'pointer-events-none absolute inset-0 z-0 opacity-0'
                }`}
              >
                {stageColumn}
              </div>
            </div>
          )}
        </main>

        <SourceCard citation={activeCitation} />
      </div>
    </WidgetCallbacksContext.Provider>
  );
}
