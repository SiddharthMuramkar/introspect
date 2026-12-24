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
import { ExternalLink, X } from 'lucide-react';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataTurnStatusPayload,
  DataWidgetFallbackPayload,
  PersistedSurfaceDTO,
  RpcRequest,
  RpcResponse,
  SimulationConfigDraft,
  SurfaceProjection,
  SurfaceStatePatchResponse,
  TurnSummaryDTO,
  WidgetActionEvent,
} from '@/lib/contracts';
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
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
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
import { TopNav } from '@/components/chrome/TopNav';
import { AssessmentLockBanner } from '@/components/lesson/AssessmentLockBanner';
import { CitationText } from '@/components/lesson/CitationText';
import { DegradationNotice } from '@/components/lesson/DegradationNotice';
import { SOURCE_CARD_ID, SourceCard } from '@/components/lesson/SourceCard';
import type { DependencyDegradationMode } from '@/lib/limits/degradation';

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
    isActiveStageTab: payload.placement === 'stage',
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

function buildFocusedPrompt(item: DebriefPreloadedItemDTO): string {
  const scenarioPart = item.scenarioNumber ? ` in Scenario ${item.scenarioNumber}` : '';
  if (!item.isCorrect) {
    const pickText = item.selectedDisplayLetter
      ? `option ${item.selectedDisplayLetter}`
      : 'leaving it unanswered';
    return `Walk me through Question ${item.questionNumber}${scenarioPart} (Task Statement ${item.primaryTaskStatementId}): why did ${pickText} miss the official rule, and can we run a quick remedial drill?`;
  }
  return `Walk me through Question ${item.questionNumber}${scenarioPart} (Task Statement ${item.primaryTaskStatementId}) to confirm my reasoning and offer an enrichment drill if useful.`;
}

interface DraftConflictState {
  surfaceId: string;
  currentRevision: number;
  currentState: Record<string, unknown>;
  currentSurface: PersistedSurfaceDTO;
  localPatch: Record<string, unknown>;
  conflicts: DraftFieldConflict[];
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
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [surfaces, setSurfaces] = useState<PersistedSurfaceDTO[]>([]);
  const [citations, setCitations] = useState<CitationRecord[]>([]);
  const [incompleteTurn, setIncompleteTurn] = useState<{
    logicalTurnId: string;
    submissionId?: string;
    status: 'incomplete_length' | 'incomplete_empty';
  } | null>(null);

  // Stage & Mobile Pane state (anchored by server-built DebriefSummary)
  const [activeStageSurfaceId, setActiveStageSurfaceId] = useState<string>(
    DEBRIEF_SUMMARY_SURFACE_ID
  );
  const [mobilePane, setMobilePane] = useState<'tutor' | 'stage'>('tutor');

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

  // Refs for scroll preservation, timers, and latest state
  const activeAbortRef = useRef<AbortController | null>(null);
  const activeTurnRef = useRef<{ logicalTurnId: string; turnId?: string } | null>(null);
  const stillWorkingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const citationPillRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollTopRef = useRef<number>(0);
  const stagePanelRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const stageScrollTopsRef = useRef<Map<string, number>>(new Map());
  const prefilledInitialFocusRef = useRef<boolean>(false);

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
    focusItemPosition,
  });
  stateRef.current = {
    sessionId,
    learnerId,
    surfaces,
    dirtyDraftOverlay,
    focusItemPosition,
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

  const clearStillWorkingTimer = useCallback(() => {
    if (stillWorkingTimerRef.current) {
      clearTimeout(stillWorkingTimerRef.current);
      stillWorkingTimerRef.current = null;
    }
    setStillWorking(false);
  }, []);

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

  const hydrateFromDebriefResponse = useCallback(
    (data: DebriefSessionApiResponse, allowPrefillFocus: boolean) => {
      if (data.session.learnerId) {
        ensureBrowserDraftScopeForLearner(data.session.learnerId);
      }

      setSessionId(data.session.id);
      setLearnerId(data.session.learnerId);
      setPinnedReleaseId(data.session.pinnedContentReleaseId);
      setDebriefSummary(data.debriefSummary);
      setMessages(data.messages ?? []);
      setCitations(data.citations ?? []);
      setAssessmentLock(data.activeAssessmentLock ?? null);

      if (data.focusedItem) {
        setFocusItemPosition(data.focusedItem.itemPosition);
        setFocusedItem(data.focusedItem);
        setFocusedScenario(data.focusedScenario ?? null);
        if (allowPrefillFocus && !prefilledInitialFocusRef.current) {
          prefilledInitialFocusRef.current = true;
          setComposerInput((prev) =>
            prev.trim().length > 0 ? prev : buildFocusedPrompt(data.focusedItem!)
          );
        }
      } else if (data.focusedScenario === null) {
        setFocusedScenario(null);
      }

      const restoredSurfaces = data.surfaces ?? [];
      setSurfaces(restoredSurfaces);

      const restoredOverlay: Record<string, Record<string, unknown>> = {};
      for (const s of restoredSurfaces) {
        const serverState = extractClientSurfaceState(s);
        const localDraft = readLocalSurfaceDraft(
          data.session.learnerId,
          data.session.id,
          s.surfaceId
        );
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
      } else {
        setIncompleteTurn(null);
      }
    },
    []
  );

  const refreshExistingDebrief = useCallback(
    async (sid: string, focusPos: number | null = stateRef.current.focusItemPosition) => {
      const qs = focusPos !== null ? `?focusItem=${encodeURIComponent(String(focusPos))}` : '';
      const res = await fetch(`/api/debrief/${encodeURIComponent(sid)}${qs}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        window.location.href = `/sign-in?returnTo=${encodeURIComponent(`/attempts/${attemptId}/debrief`)}`;
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as DebriefSessionApiResponse;
      hydrateFromDebriefResponse(data, false);
    },
    [attemptId, hydrateFromDebriefResponse]
  );

  const openOrResumeDebrief = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setSessionError(null);
      }
      try {
        const res = await fetch('/api/debrief', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            attemptId,
            ...(initialFocusItemPosition !== null
              ? { focusItemPosition: initialFocusItemPosition }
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
                await refreshExistingDebrief(info.sessionId, initialFocusItemPosition);
              }
            }
            return;
          }
          throw new Error(
            typeof errBody?.message === 'string'
              ? errBody.message
              : 'Debrief is unavailable for this attempt.'
          );
        }

        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as {
            message?: string;
            error?: string;
          } | null;
          throw new Error(
            errBody?.message || errBody?.error || `Failed to open debrief (${res.status})`
          );
        }

        const data = (await res.json()) as DebriefSessionApiResponse;
        hydrateFromDebriefResponse(data, true);
      } catch (err) {
        setSessionError(err instanceof Error ? err.message : 'Unable to open debrief');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [
      attemptId,
      initialFocusItemPosition,
      extractAssessmentLockFrom403,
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
      const nextLock = status.activeAttempt ?? null;
      setAssessmentLock(nextLock);
      // If lock cleared and session was blocked on initial mount, initialize Debrief now!
      if (!nextLock && !stateRef.current.sessionId) {
        await openOrResumeDebrief(false);
      }
    } catch {
      // Preserve current banner & drafts on transient network errors
    } finally {
      setCheckingLock(false);
    }
  }, [openOrResumeDebrief]);

  useEffect(() => {
    void openOrResumeDebrief(false);
    return () => {
      clearStillWorkingTimer();
      activeAbortRef.current?.abort();
      for (const timer of draftDebounceTimersRef.current.values()) {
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

  useEffect(() => {
    if (!hasStage || mobilePane === 'tutor') {
      chatEndRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [messages.length, streamingAssistantText, isStreaming, hasStage, mobilePane]);

  // Optimistic Draft Synchronization ($0 PATCH + 409 deterministic 3-way merge)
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

  // Deterministic $0 RPC caller (`POST /api/a2ui/rpc`) for remedial Drills (ConceptCheck, ConfigInspector)
  const invokeSurfaceRpc = useCallback(
    async (req: Omit<RpcRequest, 'sessionId'>): Promise<RpcResponse> => {
      const sid = stateRef.current.sessionId;
      if (!sid) throw new Error('Debrief session not initialized');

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
        submissionId: makeClientId('cc_drill'),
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
      const sid = stateRef.current.sessionId;
      if (!sid || isStreaming) return;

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

      // Attach focused item context cleanly if no explicit widgetEvent overrides it
      const effectiveWidgetEvent: WidgetActionEvent | undefined =
        params.widgetEvent ??
        (stateRef.current.focusItemPosition !== null
          ? {
              name: 'focus_debrief_item',
              surfaceId: DEBRIEF_SUMMARY_SURFACE_ID,
              sourceComponentId: 'root',
              submissionId: makeClientId('focus'),
              context: {
                focusItemPosition: stateRef.current.focusItemPosition,
              },
            }
          : undefined);

      try {
        const res = await fetch('/api/tutor', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            sessionId: sid,
            logicalTurnId: params.logicalTurnId,
            retry: params.retry,
            ...(params.submissionId ? { submissionId: params.submissionId } : {}),
            ...(effectiveWidgetEvent ? { widgetEvent: effectiveWidgetEvent } : {}),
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
          throw new Error(errJson?.error || `Debrief tutor request failed (${res.status})`);
        }
        setDegradationNotice(null);

        const contentType = res.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          await refreshExistingDebrief(sid);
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
                  // Ignore partial SSE frames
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

        await refreshExistingDebrief(sid);
      } catch (err) {
        if (controller.signal.aborted) {
          setStatusNotice('Reply stopped.');
          await refreshExistingDebrief(sid);
        } else {
          setTurnError(err instanceof Error ? err.message : 'Debrief tutor reply failed');
          await refreshExistingDebrief(sid);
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
      isStreaming,
      stillWorkingDelayMs,
      clearStillWorkingTimer,
      refreshExistingDebrief,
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
        logicalTurnId: makeClientId('lt_debrief'),
        retry: false,
        submissionId: extra?.submissionId,
        widgetEvent: extra?.widgetEvent,
      });
    },
    [composerInput, isStreaming, sessionId, assessmentLock, executeTutorTurn]
  );

  const handleFocusItemFromChip = useCallback(
    async (itemPosition: number, prompt: string) => {
      setFocusItemPosition(itemPosition);
      setComposerInput(prompt);
      setMobilePane('tutor');
      if (stateRef.current.sessionId) {
        await refreshExistingDebrief(stateRef.current.sessionId, itemPosition);
      }
      composerRef.current?.focus();
    },
    [refreshExistingDebrief]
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
        setComposerInput(prompt);
        setMobilePane('tutor');
        composerRef.current?.focus();
        return;
      }
      if (isStreaming || !sessionId) return;
      setMobilePane('tutor');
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
    [isStreaming, sessionId, handleSendMessage, handleFocusItemFromChip]
  );

  const handleTriggerCheckpoint = useCallback(
    (event: WidgetActionEvent) => {
      if (isStreaming || !sessionId) return;
      setMobilePane('tutor');
      const promptText =
        typeof event.context.prompt === 'string'
          ? event.context.prompt
          : `Review my remedial drill submission on ${event.surfaceId} (${event.name}).`;
      handleSendMessage(promptText, {
        submissionId: event.submissionId.startsWith('cc_drill_')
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

  const widgetCallbacks = useMemo<WidgetCallbacksValue>(
    () => ({
      onDraftChange: handleDraftChange,
      onRunSimulation: handleRunSimulation,
      onSubmitConceptCheck: handleSubmitConceptCheck,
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
      handleSubmitConceptCheck,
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

  const activeCitation = useMemo(
    () => citations.find((c) => c.index === activeCitationIndex),
    [citations, activeCitationIndex]
  );

  const isMockExamDebrief = debriefSummary?.formKind === 'mock_exam';

  const starterPrompts = useMemo(() => {
    if (debriefSummary?.overallScore.isPerfectScore) {
      return [
        'Run an ungraded enrichment Concept Check drill to test edge cases on this topic.',
        'Walk me through any subtle exam traps I should still watch for.',
      ];
    }
    if (isMockExamDebrief) {
      return [
        'Walk me through my top recurring gap cluster using the pinned rationales and official rules.',
        'Load my missed questions in Scenario 1 and explain the key architectural patterns.',
        'Give me an ungraded remedial Concept Check drill on my weakest Task Statement.',
      ];
    }
    return [
      'Unpack my missed questions using the pinned rationales and official rules.',
      'Give me an ungraded remedial Concept Check drill on my weakest Task Statement.',
      'Open a Config Inspector drill to practice the exact hook configuration pattern.',
    ];
  }, [debriefSummary?.overallScore.isPerfectScore, isMockExamDebrief]);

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
          Another tab updated the same field while you were editing. Choose which version to keep:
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
            className="btn-secondary"
          >
            Keep my edit
          </button>
          <button
            type="button"
            onClick={() => handleResolveConflictUseServer(surfaceId)}
            data-testid="conflict-use-server"
            className="btn-quiet"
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
        Remedial drill fallback ({fb.widgetKind.replace(/_/g, ' ')})
      </p>
      <p className="mt-1 text-ink-muted">
        The drill widget could not be validated after {fb.retriesAttempted} self-repair attempt. Your
        Debrief Summary and open tabs were preserved intact.
      </p>
      {fb.canRetry && (
        <button
          type="button"
          disabled={isStreaming}
          onClick={() =>
            handleSendMessage(
              `Please retry opening the ${fb.widgetKind.replace(/_/g, ' ')} remedial drill.`
            )
          }
          data-testid="widget-fallback-retry"
          className="btn-secondary mt-3"
        >
          Retry drill
        </button>
      )}
    </div>
  );

  const tutorColumn = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={tutorScrollRef}
        onScroll={(e) => {
          tutorScrollTopRef.current = e.currentTarget.scrollTop;
        }}
        data-testid="debrief-tutor-scroll"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div
          className={`mx-auto flex w-full flex-col gap-6 px-5 py-6 sm:px-8 sm:py-8 ${
            hasStage ? 'max-w-2xl' : 'max-w-4xl'
          }`}
        >
          <header className="space-y-2">
            <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
              <ol className="flex flex-wrap items-center gap-2">
                <li>
                  <Link href="/" className="hover:text-ink hover:underline underline-offset-4">
                    Course Home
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
                        Mock Exams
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
                          {debriefSummary.topicTitle || debriefSummary.topicId}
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
                  Debrief
                </li>
              </ol>
            </nav>

            <p className="font-mono text-note text-ink-faint">
              Resumable 1-to-1 Debrief
              {pinnedReleaseId ? ` · Pinned ${pinnedReleaseId}` : ''}
              {' · '}
              <span
                data-testid="debrief-workspace-ungraded-note"
                className="text-accent"
              >
                {debriefSummary?.ungradedDrillsNote ?? 'Ungraded Drills'}
              </span>
            </p>
            <h1 className="font-display text-display text-balance text-ink">
              {debriefSummary?.formTitle ||
                (isMockExamDebrief ? 'Mock Exam Debrief' : 'Topic Test Debrief')}
            </h1>
            <p className="max-w-[62ch] text-ui text-ink-muted">
              {isMockExamDebrief
                ? "Grounded strictly in this attempt's pinned item revisions, Scenarios, per-option rationales, and verified official sources. Remedial Drills never alter Mastery or clear review suggestions."
                : "Grounded strictly in this attempt's pinned item revisions, per-option rationales, and verified official sources. Remedial Drills never alter Mastery."}
            </p>
          </header>

          {/* Verified Official Sources Bar */}
          {citations.length > 0 && (
            <section
              aria-label="Verified official sources"
              data-testid="debrief-citations-bar"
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

          {/* Conversation & Inline Remedial ConceptCheck Drills */}
          <section aria-label="Debrief conversation" className="flex flex-col gap-6 pb-4">
            {messages.length === 0 && !isStreaming && (
              <div className="panel p-5">
                <p className="text-ui text-ink-muted">
                  Ask about any missed or flagged question, or start an ungraded remedial Drill.
                </p>
                <div className="mt-4 flex flex-wrap gap-2.5">
                  {starterPrompts.map((prompt) => (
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

      {/* Focused Question Context Strip + Bottom Composer */}
      <div className="shrink-0 border-t border-line bg-canvas px-4 py-3 sm:px-6">
        <div className={`mx-auto w-full space-y-2.5 ${hasStage ? 'max-w-2xl' : 'max-w-4xl'}`}>
          {focusedItem && (
            <div
              data-testid="debrief-focused-item-card"
              data-focus-position={focusedItem.itemPosition}
              className="rounded-xl border border-line bg-surface px-3.5 py-2.5 text-note"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <p className="font-mono text-accent">
                    Focused · Question {focusedItem.questionNumber}
                    {focusedItem.scenarioNumber ? ` · Scenario ${focusedItem.scenarioNumber}` : ''} ·
                    Task Statement {focusedItem.primaryTaskStatementId}
                  </p>
                  <p className="text-ink break-words line-clamp-2">
                    {focusedItem.stemMarkdown}
                  </p>
                  <p className="font-mono text-ink-muted">
                    Your pick:{' '}
                    <span className={focusedItem.isCorrect ? 'text-ok' : 'text-bad'}>
                      {focusedItem.selectedDisplayLetter ?? 'Blank'}
                    </span>{' '}
                    · Correct: <span className="text-ok">{focusedItem.correctDisplayLetter}</span>
                  </p>

                  {focusedItem.explanationSummary && (
                    <p
                      data-testid="debrief-focused-item-rationale"
                      className="text-ink-muted break-words line-clamp-2"
                    >
                      <span className="font-mono text-ink-faint">Pinned rationale: </span>
                      {focusedItem.explanationSummary}
                    </p>
                  )}

                  {focusedScenario && (
                    <details
                      data-testid="debrief-focused-scenario-context"
                      className="rounded-lg border border-line bg-raised px-2.5 py-1.5"
                    >
                      <summary className="font-mono text-note text-accent">
                        Scenario {focusedScenario.scenarioNumber} ({focusedScenario.archetype}):{' '}
                        {focusedScenario.title}
                      </summary>
                      <p className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap text-note text-ink-muted break-words">
                        {focusedScenario.bodyMarkdown}
                      </p>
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
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5"
                      >
                        <span className="font-mono text-ink-faint">Official sources:</span>
                        {verifiedFocusedRefs.map((ref) => (
                          <a
                            key={ref.url}
                            href={ref.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-accent underline underline-offset-4 hover:text-accent-hover break-all"
                          >
                            <span>{ref.label}</span>
                            <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
                          </a>
                        ))}
                      </div>
                    );
                  })()}
                </div>
                <button
                  type="button"
                  aria-label="Clear focused question"
                  data-testid="clear-focused-item"
                  onClick={() => {
                    setFocusItemPosition(null);
                    setFocusedItem(null);
                    setFocusedScenario(null);
                  }}
                  className="shrink-0 rounded p-1 text-ink-faint hover:bg-raised hover:text-ink"
                >
                  <X aria-hidden="true" className="size-4" />
                </button>
              </div>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className="flex w-full items-end gap-2 rounded-3xl border border-line bg-surface p-1.5 focus-within:border-ink-faint"
          >
            <label htmlFor="debrief-tutor-composer" className="sr-only">
              Message the debrief tutor
            </label>
            <textarea
              ref={composerRef}
              id="debrief-tutor-composer"
              rows={2}
              value={composerInput}
              onChange={(e) => setComposerInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              placeholder="Ask about a missed question, pinned rationale, or request an ungraded Drill"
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
          </form>
        </div>
      </div>
    </div>
  );

  // Persistent Stage Panel anchored by server-built DebriefSummary + any remedial Drills
  const stageColumn = hasStage ? (
    <section
      aria-label="Debrief Stage workspace"
      data-testid="stage-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas lg:border-l lg:border-line"
    >
      <div
        role="tablist"
        aria-label="Open Debrief Stage widgets"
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
                <span aria-label="Conflict" className="size-2 rounded-full bg-warn" />
              ) : isDirty ? (
                <span aria-label="Unsaved edits" className="size-2 rounded-full bg-accent" />
              ) : null}
            </button>
          );
        })}
      </div>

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
          <div className="shrink-0 border-b border-line bg-surface px-5 py-3">
            <DegradationNotice
              mode={degradationNotice.mode}
              message={degradationNotice.message}
              retryAfterSeconds={degradationNotice.retryAfterSeconds}
              onDismiss={() => setDegradationNotice(null)}
            />
          </div>
        )}

        {/* Mobile Tutor | Stage Switcher (sticky under TopNav on < lg) */}
        {!loading && !sessionError && hasStage && (
          <div
            role="tablist"
            aria-label="Debrief workspace view"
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
                Opening your debrief…
              </p>
            </div>
          ) : sessionError ? (
            <div className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-8">
              <div role="alert" className="panel p-6">
                <p className="text-ui text-bad">{sessionError}</p>
                <div className="mt-4 flex flex-wrap gap-3">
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
                    Back to Results
                  </Link>
                </div>
              </div>
            </div>
          ) : !sessionId && assessmentLock ? (
            <div className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8">
              <h1 className="font-display text-display text-ink">Debrief paused during active exam</h1>
              <p className="mt-4 text-lead text-ink-muted">
                Finish or abandon your active unassisted assessment to open a Tutor Debrief for this
                submitted attempt.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-4">
                <Link href={assessmentLock.resumeUrl} className="btn-primary">
                  Resume active attempt
                </Link>
                <Link
                  href={`/attempts/${encodeURIComponent(attemptId)}/results`}
                  className="btn-secondary"
                >
                  Back to Results
                </Link>
              </div>
            </div>
          ) : !hasStage ? (
            tutorColumn
          ) : (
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
