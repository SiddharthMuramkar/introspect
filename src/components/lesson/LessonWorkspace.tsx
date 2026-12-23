'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import {
  Activity,
  AlertCircle,
  Cpu,
  Layers,
  LogOut,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
} from 'lucide-react';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataWidgetFallbackPayload,
  LessonPhase,
  PersistedSurfaceDTO,
  ReasoningEffort,
  RpcRequest,
  RpcResponse,
  SessionStateResponse,
  SimulationConfigDraft,
  SurfaceProjection,
  SurfaceStatePatchRequest,
  SurfaceStatePatchResponse,
  TelemetryEntry,
  TutorRequestBody,
  TutorUIMessage,
  WidgetActionEvent,
} from '@/lib/contracts';
import { CCAF_CATALOG_ID } from '@/lib/a2ui/ccaf-catalog-shared';
import { DynamicA2uiSurface } from '@/components/a2ui/DynamicA2uiSurface';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/ccaf-catalog-react';
import { CitationText } from './CitationText';
import { TelemetryDrawer } from './TelemetryDrawer';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function draftStorageKey(sessionId: string, surfaceId: string): string {
  return `introspect:proto:draft:${sessionId}:${surfaceId}`;
}

interface StoredDraftEntry {
  revision: number;
  dirty: boolean;
  draft: Record<string, unknown>;
}

function readStoredDraft(sessionId: string, surfaceId: string): StoredDraftEntry | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(draftStorageKey(sessionId, surfaceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed.draft)) return null;
    return {
      revision: typeof parsed.revision === 'number' ? parsed.revision : 0,
      dirty: Boolean(parsed.dirty),
      draft: parsed.draft,
    };
  } catch {
    return null;
  }
}

function writeStoredDraft(
  sessionId: string,
  surfaceId: string,
  entry: StoredDraftEntry,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(draftStorageKey(sessionId, surfaceId), JSON.stringify(entry));
  } catch {
    // Ignore storage quota errors
  }
}

function clearSessionStoredDrafts(sessionId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const prefix = `introspect:proto:draft:${sessionId}:`;
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch {
    // Ignore storage errors
  }
}

function setAtJsonPointer(
  root: Record<string, unknown>,
  pointer: string,
  value: unknown,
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
  const leaf = segments[segments.length - 1];
  cursor[leaf] = value;
  return cloned;
}

function applyDataA2uiToSurfaces(
  prev: PersistedSurfaceDTO[],
  payload: DataA2uiPayload,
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

  const updatedDto: PersistedSurfaceDTO = {
    surfaceId: payload.surfaceId,
    placement: payload.placement,
    widgetKind: payload.widgetKind,
    catalogId,
    title: payload.title,
    revision: payload.revision,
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
  dirtyOverlay: Record<string, Record<string, unknown>>,
): SurfaceProjection[] {
  return surfaces.map((s) => {
    const cs = isRecord(s.createSurfaceMessage.createSurface)
      ? s.createSurfaceMessage.createSurface
      : undefined;
    const dataModel = isRecord(cs?.dataModel) ? cs.dataModel : {};
    const overlay = dirtyOverlay[s.surfaceId];
    return {
      surfaceId: s.surfaceId,
      widgetKind: s.widgetKind,
      placement: s.placement,
      revision: s.revision,
      summary: overlay ? { ...dataModel, localDraftOverlay: overlay } : dataModel,
    };
  });
}

function mergeCitations(
  existing: CitationRecord[],
  incoming: CitationRecord[],
): CitationRecord[] {
  const map = new Map<number, CitationRecord>();
  for (const c of existing) map.set(c.index, c);
  for (const c of incoming) map.set(c.index, c);
  return [...map.values()].sort((a, b) => a.index - b.index);
}

const QUICK_START_PROMPTS = [
  'Walk me through Maya Chen’s $640 refund scenario and why hooks matter here.',
  'Explain PreToolUse permissionDecision vs prompt-only guardrails.',
  'Quiz me with a quick Concept Check on PostToolUse payload normalization.',
];

export interface LessonWorkspaceProps {
  userEmail: string | null;
}

export function LessonWorkspace({ userEmail }: LessonWorkspaceProps) {
  const [loadingSession, setLoadingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string>('');
  const [lessonTitle, setLessonTitle] = useState<string>(
    'Topic 1.3 · Lesson 3: Multi-Tool Support Agent w/ Hooks & Escalation',
  );
  const [phase, setPhase] = useState<LessonPhase>('intro');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>('none');
  const [modelVariant, setModelVariant] = useState<'base' | 'fast'>('fast');
  const [region, setRegion] = useState<string>('local');
  const [preloadPineconeMs, setPreloadPineconeMs] = useState<number | undefined>(undefined);

  const [surfaces, setSurfaces] = useState<PersistedSurfaceDTO[]>([]);
  const [activeStageSurfaceId, setActiveStageSurfaceId] = useState<string | null>(null);
  const [citations, setCitations] = useState<CitationRecord[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetryEntry[]>([]);
  const [widgetFallback, setWidgetFallback] = useState<DataWidgetFallbackPayload | null>(null);

  const [mobileTab, setMobileTab] = useState<'tutor' | 'stage'>('tutor');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [injectWidgetFault, setInjectWidgetFault] = useState<
    'retry_then_succeed' | 'force_fallback' | null
  >(null);
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [composerInput, setComposerInput] = useState('');
  const [isResetting, setIsResetting] = useState(false);

  const [dirtyDraftOverlay, setDirtyDraftOverlay] = useState<
    Record<string, Record<string, unknown>>
  >({});

  const pendingDraftsRef = useRef<Record<string, Record<string, unknown>>>({});
  const debounceTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const pendingWidgetEventRef = useRef<WidgetActionEvent | undefined>(undefined);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const stateRef = useRef({
    sessionId,
    reasoningEffort,
    modelVariant,
    surfaces,
    dirtyDraftOverlay,
    injectWidgetFault,
  });
  stateRef.current = {
    sessionId,
    reasoningEffort,
    modelVariant,
    surfaces,
    dirtyDraftOverlay,
    injectWidgetFault,
  };

  const flushSurfaceDraft = useCallback(
    async (surfaceId: string, keepalive = false) => {
      const draftPatch = pendingDraftsRef.current[surfaceId];
      const currentSessionId = stateRef.current.sessionId;
      if (!draftPatch || !currentSessionId) return;

      const timer = debounceTimersRef.current[surfaceId];
      if (timer) {
        clearTimeout(timer);
        delete debounceTimersRef.current[surfaceId];
      }

      // Snapshot and remove current pending patch; new edits during await will re-populate
      delete pendingDraftsRef.current[surfaceId];

      const targetSurface = stateRef.current.surfaces.find((s) => s.surfaceId === surfaceId);
      const expectedRevision = targetSurface?.revision ?? 0;

      if (!keepalive) {
        setSaveStatus('saving');
      }

      const sendPatch = async (rev: number): Promise<Response> => {
        const body: SurfaceStatePatchRequest = {
          sessionId: currentSessionId,
          expectedRevision: rev,
          draftPatch,
        };
        return fetch(`/api/a2ui/surfaces/${encodeURIComponent(surfaceId)}/state`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          keepalive,
        });
      };

      try {
        let res = await sendPatch(expectedRevision);
        if (res.status === 409) {
          const conflictJson = (await res.json()) as SurfaceStatePatchResponse;
          const serverRev = conflictJson.revision;
          setSurfaces((prev) =>
            prev.map((s) =>
              s.surfaceId === surfaceId ? { ...s, revision: serverRev } : s,
            ),
          );
          if (!keepalive) {
            res = await sendPatch(serverRev);
          }
        }

        if (!res.ok) {
          pendingDraftsRef.current[surfaceId] = {
            ...draftPatch,
            ...(pendingDraftsRef.current[surfaceId] ?? {}),
          };
          if (!keepalive) setSaveStatus('error');
          return;
        }

        const data = (await res.json()) as SurfaceStatePatchResponse;
        const hasNewerPending = Boolean(pendingDraftsRef.current[surfaceId]);
        setSurfaces((prev) =>
          prev.map((s) =>
            s.surfaceId === surfaceId
              ? hasNewerPending
                ? { ...s, revision: data.revision }
                : data.surface
              : s,
          ),
        );

        // Only clear overlay if user hasn't made newer local edits while PATCH was in-flight
        if (!hasNewerPending) {
          writeStoredDraft(currentSessionId, surfaceId, {
            revision: data.revision,
            dirty: false,
            draft: draftPatch,
          });
          setDirtyDraftOverlay((prev) => {
            if (!(surfaceId in prev)) return prev;
            const next = { ...prev };
            delete next[surfaceId];
            return next;
          });
        }
        if (!keepalive) setSaveStatus('saved');
      } catch {
        pendingDraftsRef.current[surfaceId] = {
          ...draftPatch,
          ...(pendingDraftsRef.current[surfaceId] ?? {}),
        };
        if (!keepalive) setSaveStatus('error');
      }
    },
    [],
  );

  const flushAllPendingDrafts = useCallback(
    async (keepalive = false) => {
      const surfaceIds = Object.keys(pendingDraftsRef.current);
      if (surfaceIds.length === 0) return;
      await Promise.all(surfaceIds.map((id) => flushSurfaceDraft(id, keepalive)));
    },
    [flushSurfaceDraft],
  );

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushAllPendingDrafts(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [flushAllPendingDrafts]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<TutorUIMessage>({
        api: '/api/tutor',
        prepareSendMessagesRequest: async ({ messages, body }) => {
          await flushAllPendingDrafts(false);

          const bodyRecord = isRecord(body) ? body : {};
          const widgetEvent =
            (bodyRecord.widgetEvent as WidgetActionEvent | undefined) ??
            pendingWidgetEventRef.current;
          pendingWidgetEventRef.current = undefined;

          const submissionId =
            typeof bodyRecord.submissionId === 'string'
              ? bodyRecord.submissionId
              : makeId('turn');

          const reqBody: TutorRequestBody = {
            sessionId: stateRef.current.sessionId,
            messages,
            submissionId,
            reasoningEffort: stateRef.current.reasoningEffort,
            modelVariant: stateRef.current.modelVariant,
            widgetEvent,
            surfaceProjections: buildSurfaceProjections(
              stateRef.current.surfaces,
              stateRef.current.dirtyDraftOverlay,
            ),
            ...(stateRef.current.injectWidgetFault
              ? { injectWidgetFault: stateRef.current.injectWidgetFault }
              : {}),
          };

          return { body: reqBody };
        },
      }),
    [flushAllPendingDrafts],
  );

  const {
    messages,
    sendMessage,
    stop,
    setMessages,
    status,
    error: chatError,
    clearError,
  } = useChat<TutorUIMessage>({
    transport,
    onData: (dataPart) => {
      if (dataPart.type === 'data-a2ui') {
        const payload = dataPart.data;
        setSurfaces((prev) => applyDataA2uiToSurfaces(prev, payload));
        if (payload.placement === 'stage') {
          setActiveStageSurfaceId(payload.surfaceId);
        }
        setWidgetFallback((curr) =>
          curr && (!curr.surfaceId || curr.surfaceId === payload.surfaceId) ? null : curr,
        );
      } else if (dataPart.type === 'data-citation') {
        setCitations((prev) => mergeCitations(prev, dataPart.data.citations));
      } else if (dataPart.type === 'data-telemetry') {
        setTelemetry((prev) => [...prev, dataPart.data]);
        setPhase(dataPart.data.phase);
      } else if (dataPart.type === 'data-widget-fallback') {
        setWidgetFallback(dataPart.data);
      }
    },
  });

  const isTutorStreaming = status === 'streaming' || status === 'submitted';

  const loadSession = useCallback(async () => {
    setLoadingSession(true);
    setSessionError(null);
    try {
      const res = await fetch('/api/lesson/session', { cache: 'no-store' });
      if (res.status === 401) {
        window.location.href = '/sign-in';
        return;
      }
      if (!res.ok) {
        throw new Error(`Failed to load lesson session (${res.status})`);
      }
      const data = (await res.json()) as SessionStateResponse;
      setSessionId(data.sessionId);
      setLessonTitle(data.lessonTitle);
      setPhase(data.phase);
      setReasoningEffort(data.reasoningEffort);
      setRegion(data.region);
      setPreloadPineconeMs(data.preloadPineconeMs);
      setCitations(data.citations ?? []);
      setTelemetry(data.telemetry ?? []);
      setMessages((data.messages ?? []) as TutorUIMessage[]);

      const restoredSurfaces = data.surfaces ?? [];
      setSurfaces(restoredSurfaces);

      const firstStage = restoredSurfaces.find((s) => s.placement === 'stage');
      setActiveStageSurfaceId(firstStage?.surfaceId ?? null);

      // Rehydrate any unsaved localStorage drafts
      const restoredOverlays: Record<string, Record<string, unknown>> = {};
      for (const s of restoredSurfaces) {
        const stored = readStoredDraft(data.sessionId, s.surfaceId);
        if (stored && stored.dirty) {
          restoredOverlays[s.surfaceId] = stored.draft;
          pendingDraftsRef.current[s.surfaceId] = stored.draft;
        }
      }
      setDirtyDraftOverlay(restoredOverlays);
      if (Object.keys(restoredOverlays).length > 0) {
        setSaveStatus('saving');
      } else {
        setSaveStatus('saved');
      }
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : 'Unable to initialize session');
    } finally {
      setLoadingSession(false);
    }
  }, [setMessages]);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  // Sync any rehydrated unsaved drafts once session finishes loading
  useEffect(() => {
    if (!loadingSession && sessionId && Object.keys(pendingDraftsRef.current).length > 0) {
      void flushAllPendingDrafts(false);
    }
  }, [loadingSession, sessionId, flushAllPendingDrafts]);

  // Scroll chat to bottom when messages update
  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, isTutorStreaming]);

  const handleDraftChange = useCallback(
    (surfaceId: string, draftPatch: Record<string, unknown>) => {
      const currentSessionId = stateRef.current.sessionId;
      const mergedDraft = {
        ...(pendingDraftsRef.current[surfaceId] ?? {}),
        ...draftPatch,
      };
      pendingDraftsRef.current[surfaceId] = mergedDraft;

      setDirtyDraftOverlay((prev) => ({
        ...prev,
        [surfaceId]: {
          ...(prev[surfaceId] ?? {}),
          ...draftPatch,
        },
      }));

      const surfaceRev =
        stateRef.current.surfaces.find((s) => s.surfaceId === surfaceId)?.revision ?? 0;
      if (currentSessionId) {
        writeStoredDraft(currentSessionId, surfaceId, {
          revision: surfaceRev,
          dirty: true,
          draft: mergedDraft,
        });
      }

      setSaveStatus('saving');
      if (debounceTimersRef.current[surfaceId]) {
        clearTimeout(debounceTimersRef.current[surfaceId]);
      }
      debounceTimersRef.current[surfaceId] = setTimeout(() => {
        void flushSurfaceDraft(surfaceId, false);
      }, 400);
    },
    [flushSurfaceDraft],
  );

  const callRpc = useCallback(
    async (
      surfaceId: string,
      fn: RpcRequest['fn'],
      args: Record<string, unknown>,
    ): Promise<RpcResponse> => {
      const currentSessionId = stateRef.current.sessionId;
      const reqBody: RpcRequest = {
        sessionId: currentSessionId,
        surfaceId,
        submissionId: makeId(`rpc_${fn}`),
        fn,
        args,
      };

      const res = await fetch('/api/a2ui/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBody),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `RPC ${fn} failed (${res.status})`);
      }

      const data = (await res.json()) as RpcResponse;
      setSurfaces((prev) =>
        prev.map((s) => (s.surfaceId === surfaceId ? data.surface : s)),
      );
      setTelemetry((prev) => [
        ...prev,
        {
          eventType: `rpc_${fn}`,
          rpcMs: data.rpcMs,
          meta: { surfaceId, idempotentReplay: data.idempotentReplay },
          createdAt: new Date().toISOString(),
        },
      ]);
      return data;
    },
    [],
  );

  const handleRunSimulation = useCallback(
    async (surfaceId: string, config: SimulationConfigDraft) => {
      if (debounceTimersRef.current[surfaceId]) {
        clearTimeout(debounceTimersRef.current[surfaceId]);
        delete debounceTimersRef.current[surfaceId];
      }
      delete pendingDraftsRef.current[surfaceId];
      await callRpc(
        surfaceId,
        'stepSimulation',
        config as unknown as Record<string, unknown>,
      );
      setDirtyDraftOverlay((prev) => {
        if (!(surfaceId in prev)) return prev;
        const next = { ...prev };
        delete next[surfaceId];
        return next;
      });
      setSaveStatus('saved');
    },
    [callRpc],
  );

  const handleSubmitConceptCheck = useCallback(
    async (surfaceId: string, selectedOptionId: string) => {
      await callRpc(surfaceId, 'checkConceptAnswer', { selectedOptionId });
    },
    [callRpc],
  );

  const handleTriggerCheckpoint = useCallback(
    (event: WidgetActionEvent) => {
      if (isTutorStreaming) return;
      clearError();
      pendingWidgetEventRef.current = event;

      let summaryText = `Checkpoint action: ${event.name}`;
      if (event.name === 'review_simulation_checkpoint') {
        summaryText =
          'Please review my Hook Lifecycle Simulation Lab configuration and execution trace.';
      } else if (event.name === 'discuss_concept_check') {
        const sel = event.context.selectedOptionId ?? '';
        summaryText = `Let’s discuss my Concept Check response${sel ? ` (option ${String(sel)})` : ''}.`;
      } else if (event.name === 'inspect_config_checkpoint') {
        summaryText = 'Walk me through the key hook rules in this configuration.';
      } else if (event.name === 'discuss_architecture_checkpoint') {
        summaryText = 'Explain the control flow and hook boundaries in this architecture.';
      }

      setMobileTab('tutor');
      void sendMessage(
        { text: summaryText },
        { body: { widgetEvent: event, submissionId: event.submissionId } },
      );
    },
    [isTutorStreaming, clearError, sendMessage],
  );

  const handleSendComposer = (textOverride?: string) => {
    const trimmed = (textOverride ?? composerInput).trim();
    if (!trimmed || isTutorStreaming) return;
    clearError();
    if (!textOverride) setComposerInput('');
    void sendMessage({ text: trimmed }, { body: { submissionId: makeId('turn') } });
  };

  const handleRetryFallbackWidget = () => {
    if (!widgetFallback || isTutorStreaming) return;
    const targetKind = widgetFallback.widgetKind;
    setWidgetFallback(null);
    void sendMessage(
      { text: `Please retry generating the ${targetKind} interactive widget.` },
      { body: { submissionId: makeId('retry') } },
    );
  };

  const handleResetSession = async () => {
    if (isResetting || isTutorStreaming) return;
    setIsResetting(true);
    try {
      const currentSessionId = stateRef.current.sessionId;
      for (const t of Object.values(debounceTimersRef.current)) {
        clearTimeout(t);
      }
      debounceTimersRef.current = {};
      pendingDraftsRef.current = {};
      if (currentSessionId) {
        clearSessionStoredDrafts(currentSessionId);
      }
      const res = await fetch('/api/lesson/session', { method: 'DELETE' });
      if (!res.ok) {
        throw new Error(`Reset failed (${res.status})`);
      }
      setWidgetFallback(null);
      await loadSession();
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : 'Unable to reset session');
    } finally {
      setIsResetting(false);
    }
  };

  const stageSurfaces = useMemo(
    () => surfaces.filter((s) => s.placement === 'stage'),
    [surfaces],
  );

  const inlineSurfaces = useMemo(
    () => surfaces.filter((s) => s.placement === 'inline'),
    [surfaces],
  );

  const activeStageSurface = useMemo(() => {
    if (stageSurfaces.length === 0) return undefined;
    return (
      stageSurfaces.find((s) => s.surfaceId === activeStageSurfaceId) ?? stageSurfaces[0]
    );
  }, [stageSurfaces, activeStageSurfaceId]);

  const widgetCallbacks: WidgetCallbacksValue = useMemo(
    () => ({
      onDraftChange: handleDraftChange,
      onRunSimulation: handleRunSimulation,
      onSubmitConceptCheck: handleSubmitConceptCheck,
      onTriggerCheckpoint: handleTriggerCheckpoint,
      isTutorStreaming,
      citations,
      onOpenCitation: (idx) => setActiveCitationIndex(idx),
      dirtyDraftOverlay,
    }),
    [
      handleDraftChange,
      handleRunSimulation,
      handleSubmitConceptCheck,
      handleTriggerCheckpoint,
      isTutorStreaming,
      citations,
      dirtyDraftOverlay,
    ],
  );

  // Track which inline surfaces are explicitly referenced inside persisted/streamed message parts
  const referencedInlineSurfaceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const msg of messages) {
      for (const part of msg.parts ?? []) {
        if (part.type === 'data-a2ui' && part.data.placement === 'inline') {
          ids.add(part.data.surfaceId);
        }
      }
    }
    return ids;
  }, [messages]);

  const unattachedInlineSurfaces = useMemo(
    () => inlineSurfaces.filter((s) => !referencedInlineSurfaceIds.has(s.surfaceId)),
    [inlineSurfaces, referencedInlineSurfaceIds],
  );

  if (loadingSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/80 px-5 py-3.5 text-sm">
          <RefreshCw className="h-4 w-4 animate-spin text-indigo-400" />
          Restoring CCA-F Topic 1.3 Lesson session...
        </div>
      </div>
    );
  }

  return (
    <WidgetCallbacksContext.Provider value={widgetCallbacks}>
      <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
        {/* Top Bar */}
        <header className="shrink-0 border-b border-slate-800 bg-slate-900/90 px-4 py-2.5 backdrop-blur">
          <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="truncate text-sm font-semibold text-white">
                Topic 1.3 · Lesson 3
              </span>
              <span className="hidden truncate text-xs text-slate-400 xl:inline">
                {lessonTitle.replace(/^Topic 1\.3 · Lesson 3:\s*/i, '')}
              </span>
              <span className="rounded-full border border-indigo-500/35 bg-indigo-500/10 px-2 py-0.5 font-mono text-[11px] text-indigo-300">
                D1
              </span>
              <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                TS 1.4–1.5
              </span>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                phase: {phase}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Reasoning Effort Toggle */}
              <div
                className="flex items-center rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]"
                title="Tutor reasoning effort"
              >
                <span className="hidden items-center gap-1 px-2 text-slate-400 sm:inline-flex">
                  <Cpu className="h-3 w-3" />
                  Effort
                </span>
                {(['low', 'none'] as const).map((eff) => (
                  <button
                    key={eff}
                    type="button"
                    onClick={() => {
                      setReasoningEffort(eff);
                      if (sessionId) {
                        void fetch('/api/lesson/session', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            action: 'set_effort',
                            sessionId,
                            reasoningEffort: eff,
                          }),
                        }).catch(() => {});
                      }
                    }}
                    className={`rounded-md px-2 py-0.5 font-mono transition ${
                      reasoningEffort === eff
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {eff}
                  </button>
                ))}
              </div>

              {/* Model Variant Toggle */}
              <div
                className="flex items-center rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs"
                title="LithosAI model variant (Fast vs Base)"
              >
                {(['fast', 'base'] as const).map((variant) => (
                  <button
                    key={variant}
                    type="button"
                    onClick={() => setModelVariant(variant)}
                    className={`rounded-md px-2 py-0.5 font-mono transition ${
                      modelVariant === variant
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {variant}
                  </button>
                ))}
              </div>

              {/* Telemetry Drawer Toggle */}
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <Activity className="h-3.5 w-3.5 text-indigo-400" />
                <span>Telemetry</span>
                <span className="rounded bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  {telemetry.length}
                </span>
                {injectWidgetFault && (
                  <span className="h-2 w-2 rounded-full bg-amber-400" title="Fault injection active" />
                )}
              </button>

              {/* Reset Session */}
              <button
                type="button"
                onClick={handleResetSession}
                disabled={isResetting || isTutorStreaming}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-50"
              >
                <RotateCcw className={`h-3.5 w-3.5 ${isResetting ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Reset</span>
              </button>

              {/* User + Sign Out */}
              {userEmail && (
                <span className="hidden font-mono text-[11px] text-slate-400 md:inline">
                  {userEmail}
                </span>
              )}
              <a
                href="/sign-out"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign out</span>
              </a>
            </div>
          </div>
        </header>

        {/* Mobile Sticky Segmented Tab Bar (<lg) */}
        <div className="sticky top-0 z-20 flex shrink-0 border-b border-slate-800 bg-slate-900/95 p-1.5 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileTab('tutor')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition ${
              mobileTab === 'tutor'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            Tutor
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('stage')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition ${
              mobileTab === 'stage'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Stage ({stageSurfaces.length})
          </button>
        </div>

        {/* Session Error Banner */}
        {sessionError && (
          <div className="shrink-0 border-b border-rose-500/30 bg-rose-950/50 px-4 py-2 text-xs text-rose-200">
            <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-2">
              <span>{sessionError}</span>
              <button
                type="button"
                onClick={() => void loadSession()}
                className="rounded border border-rose-400/40 px-2 py-0.5 text-xs hover:bg-rose-900/60"
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {/* Main 12-col Hybrid Tutor + Stage Grid (CSS-hidden on mobile so state/scroll never unmounts) */}
        <div className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col lg:grid lg:grid-cols-12">
          {/* LEFT 5 COLS: TUTOR CHAT */}
          <section
            aria-label="Tutor Conversation"
            className={`${
              mobileTab === 'tutor' ? 'flex' : 'hidden lg:flex'
            } min-h-0 flex-1 flex-col border-slate-800 bg-slate-950 lg:col-span-5 lg:border-r`}
          >
            <div ref={chatScrollRef} className="flex-1 space-y-4 overflow-y-auto p-4">
              {messages.length === 0 && (
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
                    <Sparkles className="h-4 w-4" />
                    Tutor Ready · Topic 1.3 Lesson 3
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                    Ask a question below, use a quick-start prompt, or adjust the Hook Lifecycle
                    Simulation Lab on the Stage right away.
                  </p>
                  <div className="mt-3 flex flex-col gap-1.5">
                    {QUICK_START_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => handleSendComposer(prompt)}
                        className="rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-2 text-left text-xs text-slate-200 transition hover:border-indigo-500/50 hover:bg-slate-900"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const textParts = (msg.parts ?? [])
                  .filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
                  .map((p) => p.text)
                  .join('\n');

                const inlineParts = (msg.parts ?? []).filter(
                  (p): p is Extract<typeof p, { type: 'data-a2ui' }> =>
                    p.type === 'data-a2ui' && p.data.placement === 'inline',
                );

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[95%] rounded-2xl px-4 py-3 ${
                        isUser
                          ? 'bg-indigo-600/25 border border-indigo-500/40 text-slate-100'
                          : 'w-full bg-slate-900/80 border border-slate-800 text-slate-100'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-slate-400">
                        <span>{isUser ? 'Learner' : 'Tutor'}</span>
                      </div>

                      {textParts &&
                        (isUser ? (
                          <div className="whitespace-pre-wrap text-xs leading-relaxed text-slate-100">
                            {textParts}
                          </div>
                        ) : (
                          <CitationText
                            text={textParts}
                            citations={citations}
                            activeCitationIndex={activeCitationIndex}
                            onActiveCitationChange={setActiveCitationIndex}
                          />
                        ))}

                      {inlineParts.map((part) => {
                        const liveSurface = surfaces.find(
                          (s) => s.surfaceId === part.data.surfaceId,
                        );
                        if (!liveSurface) return null;
                        return (
                          <div key={liveSurface.surfaceId} className="mt-3">
                            <DynamicA2uiSurface
                              surface={liveSurface}
                              onContinueInChat={() => composerRef.current?.focus()}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Persist inline surfaces across reloads if message.parts omitted data-a2ui */}
              {unattachedInlineSurfaces.map((inlineSurface) => (
                <div key={inlineSurface.surfaceId}>
                  <DynamicA2uiSurface
                    surface={inlineSurface}
                    onContinueInChat={() => composerRef.current?.focus()}
                  />
                </div>
              ))}

              {isTutorStreaming && (
                <div className="flex items-center gap-2 text-xs text-indigo-300">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-400" />
                  Tutor is thinking &amp; streaming...
                </div>
              )}

              {chatError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertCircle className="h-4 w-4 text-rose-400" />
                    Tutor stream error
                  </div>
                  <p className="mt-1 text-rose-300">{chatError.message}</p>
                </div>
              )}
            </div>

            {/* Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendComposer();
              }}
              className="shrink-0 border-t border-slate-800 bg-slate-900/70 p-3"
            >
              <div className="flex items-end gap-2">
                <textarea
                  ref={composerRef}
                  rows={2}
                  value={composerInput}
                  onChange={(e) => setComposerInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendComposer();
                    }
                  }}
                  placeholder="Ask Tutor about hooks, escalation, or your simulation results..."
                  className="min-h-[44px] flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                {isTutorStreaming ? (
                  <button
                    type="button"
                    onClick={() => stop()}
                    className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-rose-500/50 bg-rose-600/20 px-3.5 text-xs font-semibold text-rose-200 hover:bg-rose-600/35"
                  >
                    <Square className="h-3.5 w-3.5" />
                    Stop
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!composerInput.trim()}
                    className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Send
                  </button>
                )}
              </div>
            </form>
          </section>

          {/* RIGHT 7 COLS: PERSISTENT STAGE */}
          <section
            aria-label="Interactive Stage"
            className={`${
              mobileTab === 'stage' ? 'flex' : 'hidden lg:flex'
            } min-h-0 flex-1 flex-col bg-slate-950/60 lg:col-span-7`}
          >
            {/* Stage Tab Strip & Autosave Indicator */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/70 px-4 py-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {stageSurfaces.length === 0 ? (
                  <span className="text-xs font-medium text-slate-400">Stage</span>
                ) : (
                  stageSurfaces.map((s) => {
                    const active = activeStageSurface?.surfaceId === s.surfaceId;
                    return (
                      <button
                        key={s.surfaceId}
                        type="button"
                        onClick={() => setActiveStageSurfaceId(s.surfaceId)}
                        className={`rounded-lg px-3 py-1 text-xs font-medium transition ${
                          active
                            ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/50'
                            : 'border border-transparent text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                        }`}
                      >
                        {s.title}
                      </button>
                    );
                  })
                )}
              </div>

              {activeStageSurface && (
                <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
                  <span>
                    {saveStatus === 'saving'
                      ? 'Saving...'
                      : saveStatus === 'error'
                        ? 'Save failed (local backup kept)'
                        : `Saved rev ${activeStageSurface.revision}`}
                  </span>
                </div>
              )}
            </div>

            {/* Non-destructive Widget Fallback Banner */}
            {widgetFallback && (
              <div className="shrink-0 border-b border-amber-500/35 bg-amber-950/40 px-4 py-2.5 text-xs text-amber-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold">
                      Widget update fallback ({widgetFallback.widgetKind}):
                    </span>{' '}
                    <span className="text-amber-200">{widgetFallback.reason}</span>
                    <span className="ml-2 font-mono text-[11px] text-amber-300/80">
                      (retries: {widgetFallback.retriesAttempted}; existing Stage preserved)
                    </span>
                  </div>
                  {widgetFallback.canRetry && (
                    <button
                      type="button"
                      disabled={isTutorStreaming}
                      onClick={handleRetryFallbackWidget}
                      className="rounded-md border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-100 hover:bg-amber-500/35 disabled:opacity-50"
                    >
                      Retry widget
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Stage Content */}
            <div className="flex-1 overflow-y-auto p-4">
              {activeStageSurface ? (
                <DynamicA2uiSurface
                  surface={activeStageSurface}
                  onContinueInChat={() => {
                    setMobileTab('tutor');
                    composerRef.current?.focus();
                  }}
                />
              ) : (
                <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                  No active Stage widgets yet. Start a Tutor turn or reset the session to load the
                  Hook Lifecycle Simulation Lab.
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Telemetry Drawer */}
        <TelemetryDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          sessionId={sessionId}
          region={region}
          preloadPineconeMs={preloadPineconeMs}
          surfaces={surfaces}
          citations={citations}
          telemetry={telemetry}
          injectWidgetFault={injectWidgetFault}
          onChangeInjectWidgetFault={setInjectWidgetFault}
        />
      </div>
    </WidgetCallbacksContext.Provider>
  );
}
