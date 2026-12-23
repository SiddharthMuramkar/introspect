'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { Ellipsis } from 'lucide-react';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataWidgetFallbackPayload,
  LessonPhase,
  PersistedSurfaceDTO,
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
  WidgetKind,
} from '@/lib/contracts';
import { CCAF_CATALOG_ID } from '@/lib/a2ui/ccaf-catalog-shared';
import { signOutAndPurgeDrafts } from '@/lib/auth/client-storage';
import { DynamicA2uiSurface } from '@/components/a2ui/DynamicA2uiSurface';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/ccaf-catalog-react';
import { CitationText } from './CitationText';
import { SOURCE_CARD_ID, SourceCard } from './SourceCard';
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

const STARTERS = [
  {
    label: 'Start the lesson',
    prompt: 'Walk me through Maya Chen’s $640 refund scenario and why hooks matter here.',
  },
  {
    label: 'Hooks or prompt rules?',
    prompt: 'Explain PreToolUse permissionDecision vs prompt-only guardrails.',
  },
  {
    label: 'Check my understanding',
    prompt: 'Give me a Concept Check on PostToolUse payload normalization.',
  },
];

const LESSON_PHASES: LessonPhase[] = [
  'intro',
  'simulation',
  'concept_check',
  'debrief',
  'complete',
];

const STAGE_LABELS: Record<WidgetKind, string> = {
  simulation_lab: 'Lab',
  config_inspector: 'Config',
  architecture_diagram: 'Diagram',
  scenario_walkthrough: 'Scenario',
  concept_check: 'Concept Check',
  debrief_summary: 'Debrief',
};

/** Drops syllabus codes: "Topic 1.3 · Lesson 3: [Ex 1 A2UI Lab] Agent w/ Hooks" becomes "Agent with Hooks". */
function toDisplayTitle(raw: string): string {
  return raw
    .replace(/^Topic\s+[\d.]+\s*·\s*Lesson\s+\d+:\s*/i, '')
    .replace(/^\[[^\]]*\]\s*/, '')
    .replace(/\bw\/\s*/g, 'with ')
    .trim();
}

/** "Lab" says enough, unless two open widgets are the same kind. */
function stageLabel(surface: PersistedSurfaceDTO, all: PersistedSurfaceDTO[]): string {
  const sameKind = all.filter((s) => s.widgetKind === surface.widgetKind);
  return sameKind.length > 1 ? surface.title : STAGE_LABELS[surface.widgetKind];
}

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
  const followChatRef = useRef(true);
  const citationPillRef = useRef<HTMLElement | null>(null);

  const stateRef = useRef({
    sessionId,
    surfaces,
    dirtyDraftOverlay,
    injectWidgetFault,
  });
  stateRef.current = {
    sessionId,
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

  // Follow the conversation as it grows, unless the learner has scrolled up to read. Widgets load
  // after their message, so this watches the height instead of the messages.
  useEffect(() => {
    const scroller = chatScrollRef.current;
    const conversation = scroller?.firstElementChild;
    if (!scroller || !conversation) return;
    const observer = new ResizeObserver(() => {
      if (followChatRef.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(conversation);
    return () => observer.disconnect();
  }, [loadingSession]);

  // A reply that is still streaming replaces its own pills, which would leave the source card adrift
  useEffect(() => {
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current?.isConnected === false && card?.matches(':popover-open')) {
      card.hidePopover();
    }
  }, [messages]);

  const handleOpenCitation = useCallback((index: number, pill: HTMLElement) => {
    // The browser toggles the card after this click. Close it first when the learner picks a
    // different pill, so the toggle reopens it there instead of just closing it.
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current !== pill && card?.matches(':popover-open')) {
      card.hidePopover();
    }
    citationPillRef.current = pill;
    setActiveCitationIndex(index);
  }, []);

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
    async (surfaceId: string, selected: string | string[]) => {
      const args = Array.isArray(selected)
        ? { selectedOptionIds: selected, selectedOptionId: selected[0] ?? '' }
        : { selectedOptionId: selected };
      await callRpc(surfaceId, 'checkConceptAnswer', args);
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
      followChatRef.current = true;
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
    followChatRef.current = true;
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
      onOpenCitation: handleOpenCitation,
      dirtyDraftOverlay,
    }),
    [
      handleDraftChange,
      handleRunSimulation,
      handleSubmitConceptCheck,
      handleTriggerCheckpoint,
      isTutorStreaming,
      citations,
      handleOpenCitation,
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
      <div
        role="status"
        className="grid h-dvh place-items-center bg-canvas text-ui text-ink-muted"
      >
        Opening your lesson…
      </div>
    );
  }

  const isNewConversation = messages.length === 0;
  const hasStage = stageSurfaces.length > 0;
  const displayTitle = toDisplayTitle(lessonTitle);
  const progress = Math.max(0, LESSON_PHASES.indexOf(phase)) / (LESSON_PHASES.length - 1);

  return (
    <WidgetCallbacksContext.Provider value={widgetCallbacks}>
      <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
        <header className="relative flex h-14 shrink-0 items-center gap-5 border-b border-line px-5">
          <Link href="/" className="text-ui font-semibold text-accent">
            Introspect
          </Link>
          {!isNewConversation && (
            <p className="min-w-0 truncate text-ui text-ink-faint">{displayTitle}</p>
          )}

          <button
            type="button"
            popoverTarget="lesson-menu"
            aria-label="Lesson menu"
            className="-mr-2 ml-auto grid size-10 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-raised hover:text-ink"
          >
            <Ellipsis aria-hidden="true" className="size-5" />
          </button>
          <div id="lesson-menu" popover="auto" className="lesson-menu">
            {userEmail && (
              <p className="truncate px-3 pt-2 pb-1.5 text-note text-ink-faint">{userEmail}</p>
            )}
            <button
              type="button"
              popoverTarget="lesson-menu"
              popoverTargetAction="hide"
              onClick={handleResetSession}
              disabled={isResetting || isTutorStreaming}
              className="lesson-menu-item"
            >
              Start over
            </button>
            <button
              type="button"
              popoverTarget="lesson-menu"
              popoverTargetAction="hide"
              onClick={() => setDrawerOpen(true)}
              className="lesson-menu-item"
            >
              Diagnostics
              {injectWidgetFault && <span className="text-note text-warn">Test fault on</span>}
            </button>
            <button
              type="button"
              popoverTarget="lesson-menu"
              popoverTargetAction="hide"
              onClick={() => void signOutAndPurgeDrafts()}
              className="lesson-menu-item"
            >
              Sign out
            </button>
          </div>

          <div
            role="progressbar"
            aria-label="Lesson progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            className="absolute inset-x-0 -bottom-px h-0.5"
          >
            <div
              className="h-full bg-accent transition-[width] duration-500"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
        </header>

        {sessionError && (
          <div
            role="alert"
            className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-b border-line px-5 py-3 text-ui"
          >
            <span className="text-bad">{sessionError}</span>
            <button type="button" onClick={() => void loadSession()} className="btn-quiet">
              Try again
            </button>
          </div>
        )}

        {/* Small screens switch between the two panes. Nothing to switch until the Stage is in use. */}
        {hasStage && (
          <div className="flex shrink-0 gap-6 border-b border-line px-5 lg:hidden">
            {(['tutor', 'stage'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                aria-pressed={mobileTab === tab}
                onClick={() => setMobileTab(tab)}
                className="tab"
              >
                {tab === 'tutor' ? 'Tutor' : 'Lab'}
              </button>
            ))}
          </div>
        )}

        {/* Panes are hidden with CSS on small screens so state and scroll never unmount. */}
        <div
          className={`flex min-h-0 flex-1 flex-col ${
            hasStage ? 'lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]' : ''
          }`}
        >
          <section
            aria-label="Tutor"
            className={`@container ${
              !hasStage || mobileTab === 'tutor' ? 'flex' : 'hidden lg:flex'
            } min-h-0 flex-1 flex-col`}
          >
            <div
              ref={chatScrollRef}
              onScroll={(e) => {
                const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
                followChatRef.current = scrollHeight - scrollTop - clientHeight < 80;
              }}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              <div className="mx-auto flex min-h-full w-full max-w-[46rem] flex-col gap-7 px-5 py-8">
                {isNewConversation && (
                  <div className="my-auto py-6">
                    <h1 className="font-display text-display text-balance">{displayTitle}</h1>
                    <p className="mt-6 max-w-[54ch] text-lead text-ink-muted">
                      Maya Chen wants a $640 refund. Decide what your agent may do on its own, and
                      when it has to hand off to a person.
                    </p>
                    <div className="mt-9 flex flex-wrap items-center gap-x-7 gap-y-3">
                      {STARTERS.map(({ label, prompt }, i) => (
                        <button
                          key={label}
                          type="button"
                          onClick={() => handleSendComposer(prompt)}
                          disabled={!sessionId}
                          className={i === 0 ? 'btn-primary btn-lg' : 'btn-quiet'}
                        >
                          {label}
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
                      className={isUser ? 'flex flex-col items-end gap-5' : 'flex flex-col gap-5'}
                    >
                      <span className="sr-only">{isUser ? 'You said' : 'Tutor said'}</span>
                      {textParts &&
                        (isUser ? (
                          <p className="max-w-[85%] rounded-[1.125rem] bg-raised px-4 py-2.5 text-body leading-normal break-words whitespace-pre-wrap">
                            {textParts}
                          </p>
                        ) : (
                          <CitationText
                            text={textParts}
                            citations={citations}
                            onOpenCitation={handleOpenCitation}
                          />
                        ))}

                      {inlineParts.map((part) => {
                        const liveSurface = surfaces.find(
                          (s) => s.surfaceId === part.data.surfaceId,
                        );
                        if (!liveSurface) return null;
                        return (
                          <div key={liveSurface.surfaceId} className="w-full">
                            <DynamicA2uiSurface
                              surface={liveSurface}
                              onContinueInChat={() => composerRef.current?.focus()}
                            />
                          </div>
                        );
                      })}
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
                  <p role="status" className="text-ui text-ink-faint">
                    Tutor is replying…
                  </p>
                )}

                {/* Shown in the conversation so it is visible even when the Stage is closed. */}
                {widgetFallback && (
                  <div role="alert" className="border-l-2 border-warn pl-4 text-ui">
                    <p>The exercise didn’t load properly. Anything you entered is still there.</p>
                    {widgetFallback.canRetry && (
                      <button
                        type="button"
                        disabled={isTutorStreaming}
                        onClick={handleRetryFallbackWidget}
                        className="btn-quiet"
                      >
                        Try again
                      </button>
                    )}
                    <details className="text-note text-ink-faint">
                      <summary>Details</summary>
                      <p className="mt-1 break-words">
                        {widgetFallback.widgetKind}: {widgetFallback.reason} (retries:{' '}
                        {widgetFallback.retriesAttempted})
                      </p>
                    </details>
                  </div>
                )}

                {chatError && (
                  <div role="alert" className="border-l-2 border-bad pl-4 text-ui">
                    <p>The tutor didn’t finish replying. Send your message again.</p>
                    <details className="text-note text-ink-faint">
                      <summary>Details</summary>
                      <p className="mt-1 break-words">{chatError.message}</p>
                    </details>
                  </div>
                )}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendComposer();
              }}
              className="shrink-0 px-5 pt-2 pb-5"
            >
              <div className="mx-auto flex w-full max-w-[43.5rem] items-end gap-2 rounded-[1.625rem] border border-line bg-surface p-1.5 focus-within:border-ink-faint">
                <label htmlFor="tutor-composer" className="sr-only">
                  Message the tutor
                </label>
                <textarea
                  id="tutor-composer"
                  ref={composerRef}
                  rows={1}
                  value={composerInput}
                  onChange={(e) => setComposerInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      // Enter also confirms IME candidates; don't send half-composed text.
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      e.preventDefault();
                      handleSendComposer();
                    }
                  }}
                  placeholder="Ask about this lesson"
                  className="field-sizing-content max-h-48 min-h-10 w-full flex-1 resize-none bg-transparent px-3.5 py-2 text-body leading-normal text-ink outline-none placeholder:text-ink-faint"
                />
                {isTutorStreaming ? (
                  <button type="button" onClick={() => stop()} className="btn-secondary">
                    Stop
                  </button>
                ) : (
                  <button type="submit" disabled={!composerInput.trim()} className="btn-primary">
                    Send
                  </button>
                )}
              </div>
            </form>
          </section>

          {hasStage && (
            <section
              aria-label="Lab"
              className={`${
                mobileTab === 'stage' ? 'flex' : 'hidden lg:flex'
              } min-h-0 flex-1 flex-col border-line lg:border-l`}
            >
              <div className="flex min-h-12 shrink-0 items-center gap-6 px-6">
                {stageSurfaces.length === 1 ? (
                  <h2 className="text-ui font-medium max-lg:sr-only">
                    {stageLabel(stageSurfaces[0], stageSurfaces)}
                  </h2>
                ) : (
                  <div className="flex min-w-0 gap-6 overflow-x-auto">
                    {stageSurfaces.map((s) => {
                      const active = activeStageSurface?.surfaceId === s.surfaceId;
                      return (
                        <button
                          key={s.surfaceId}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setActiveStageSurfaceId(s.surfaceId)}
                          className="tab"
                        >
                          {stageLabel(s, stageSurfaces)}
                        </button>
                      );
                    })}
                  </div>
                )}
                <p role="status" className="ml-auto shrink-0 text-note text-ink-faint">
                  {saveStatus === 'saving'
                    ? 'Saving…'
                    : saveStatus === 'error'
                      ? 'Not saved. Kept in this browser.'
                      : 'Saved'}
                </p>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-2 pb-8">
                {activeStageSurface && (
                  <div className="mx-auto max-w-[60rem]">
                    <DynamicA2uiSurface
                      surface={activeStageSurface}
                      onContinueInChat={() => {
                        setMobileTab('tutor');
                        composerRef.current?.focus();
                      }}
                    />
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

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
        <SourceCard citation={citations.find((c) => c.index === activeCitationIndex)} />
      </div>
    </WidgetCallbacksContext.Provider>
  );
}
