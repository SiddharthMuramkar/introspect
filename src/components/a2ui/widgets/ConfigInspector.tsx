'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileDiff,
  Info,
  MessageSquare,
  Play,
  RotateCcw,
} from 'lucide-react';
import type {
  ConfigDiagnostic,
  ConfigFileDiff,
  ConfigValidationResult,
  RpcResponse,
} from '@/lib/contracts';
import { sanitizeForA2uiDataModel } from '@/lib/a2ui/client-surface-utils';
import {
  InlineText,
  isRecord,
  makeSubmissionId,
  resolveStatePath,
  resolveTextProp,
  Sources,
  TutorNote,
  useDataModelSlice,
  useWidgetCallbacks,
  WidgetError,
} from './shared';

const FORMAT_BADGES: Record<string, string> = {
  claude_md: 'CLAUDE.md',
  rules_md: '.claude/rules',
  mcp_json: '.mcp.json',
  claude_json: '~/.claude.json',
  settings_json: 'settings.json',
  hooks_json: 'hooks.json',
  review_md: 'REVIEW.md',
  tool_schema_json: 'tool schema',
  json: 'JSON',
  markdown: 'Markdown',
  yaml: 'YAML',
};

interface NormalizedInspectorTab {
  id: string;
  label: string;
  filePath: string;
  format: string;
  language: string;
  originalContent: string;
  summary: string | null;
}

interface NormalizedDiagnostic {
  fileId: string;
  filePath: string;
  format: string;
  line: number;
  column?: number;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  suggestion?: string;
}

interface NormalizedFileDiff {
  fileId: string;
  filePath: string;
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  hunks: Array<{
    type: 'equal' | 'added' | 'removed';
    line: string;
    oldLineNumber: number | null;
    newLineNumber: number | null;
  }>;
  unifiedDiff: string;
}

function readEditorScrollStorage(surfaceId: string, tabId: string): number | null {
  if (typeof window === 'undefined' || !surfaceId || !tabId) return null;
  try {
    const raw = window.sessionStorage.getItem(`introspect:scroll:${surfaceId}:${tabId}`);
    if (!raw) return null;
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? num : null;
  } catch {
    return null;
  }
}

function writeEditorScrollStorage(surfaceId: string, tabId: string, scrollTop: number): void {
  if (typeof window === 'undefined' || !surfaceId || !tabId) return;
  try {
    window.sessionStorage.setItem(
      `introspect:scroll:${surfaceId}:${tabId}`,
      String(Math.max(0, Math.round(scrollTop)))
    );
  } catch {
    // Ignore storage quota errors
  }
}

function normalizeDiagnosticItem(
  item: unknown,
  fallbackFileId: string,
  fallbackPath: string
): NormalizedDiagnostic | null {
  if (typeof item === 'string') {
    const lineMatch = item.match(/\bline\s+(\d+)\b/i);
    return {
      fileId: fallbackFileId,
      filePath: fallbackPath,
      format: 'json',
      line: lineMatch ? Math.max(1, Number(lineMatch[1])) : 1,
      severity: 'warning',
      code: 'TUTOR_NOTE',
      message: item,
    };
  }
  if (!isRecord(item)) return null;
  const severity =
    item.severity === 'error' || item.severity === 'warning' || item.severity === 'info'
      ? item.severity
      : 'warning';
  const line =
    typeof item.line === 'number' && Number.isFinite(item.line) && item.line >= 1
      ? Math.floor(item.line)
      : 1;
  return {
    fileId: typeof item.fileId === 'string' && item.fileId ? item.fileId : fallbackFileId,
    filePath:
      typeof item.filePath === 'string' && item.filePath
        ? item.filePath
        : typeof item.path === 'string' && item.path
          ? item.path
          : fallbackPath,
    format: typeof item.format === 'string' ? item.format : 'json',
    line,
    ...(typeof item.column === 'number' ? { column: item.column } : {}),
    severity,
    code: typeof item.code === 'string' && item.code ? item.code : 'DIAGNOSTIC',
    message: typeof item.message === 'string' ? item.message : JSON.stringify(item),
    ...(typeof item.suggestion === 'string' && item.suggestion
      ? { suggestion: item.suggestion }
      : {}),
  };
}

function normalizeFileDiffList(rawDiff: unknown): {
  structured: NormalizedFileDiff[];
  rawText: string | null;
} {
  if (typeof rawDiff === 'string' && rawDiff.trim()) {
    return { structured: [], rawText: rawDiff };
  }
  if (Array.isArray(rawDiff)) {
    const structured: NormalizedFileDiff[] = [];
    for (const item of rawDiff) {
      if (!isRecord(item) || typeof item.fileId !== 'string') continue;
      const hunks = Array.isArray(item.hunks)
        ? item.hunks
            .filter(isRecord)
            .map((h) => ({
              type: (h.type === 'added' || h.type === 'removed' ? h.type : 'equal') as
                | 'equal'
                | 'added'
                | 'removed',
              line: typeof h.line === 'string' ? h.line : '',
              oldLineNumber: typeof h.oldLineNumber === 'number' ? h.oldLineNumber : null,
              newLineNumber: typeof h.newLineNumber === 'number' ? h.newLineNumber : null,
            }))
        : [];
      structured.push({
        fileId: item.fileId,
        filePath:
          typeof item.filePath === 'string'
            ? item.filePath
            : typeof item.path === 'string'
              ? item.path
              : item.fileId,
        hasChanges: Boolean(item.hasChanges),
        addedCount: typeof item.addedCount === 'number' ? item.addedCount : 0,
        removedCount: typeof item.removedCount === 'number' ? item.removedCount : 0,
        hunks,
        unifiedDiff: typeof item.unifiedDiff === 'string' ? item.unifiedDiff : '',
      });
    }
    return { structured, rawText: null };
  }
  if (isRecord(rawDiff)) {
    const entries = Object.entries(rawDiff)
      .filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
      .map(([k, v]) => `--- ${k}\n${String(v)}`);
    return { structured: [], rawText: entries.length > 0 ? entries.join('\n\n') : null };
  }
  return { structured: [], rawText: null };
}

type ValidateConfigRpcBody =
  | (RpcResponse & { error?: string })
  | { ok: false; error?: string; result?: undefined };

export async function runConfigValidationRpc(params: {
  surfaceId: string;
  validateArgs: { files: Record<string, string>; activeFileId: string | null };
  onValidateConfig?: (
    surfaceId: string,
    args: { files: Record<string, string>; activeFileId: string | null }
  ) => Promise<RpcResponse | { ok: false; error?: string } | null | undefined> | void;
  resolveSessionId: () => Promise<string>;
  fetchImpl?: typeof fetch;
}): Promise<(RpcResponse & { error?: string }) | null> {
  if (params.onValidateConfig) {
    const res = await params.onValidateConfig(params.surfaceId, params.validateArgs);
    if (res && typeof res === 'object') {
      const body = res as ValidateConfigRpcBody;
      if (!body.ok) {
        throw new Error(body.error || 'Config validation failed');
      }
      return body;
    }
    return null;
  }

  const sid = await params.resolveSessionId();
  const submissionId = makeSubmissionId('cfg_val');
  const fetchFn = params.fetchImpl ?? fetch;
  const res = await fetchFn('/api/a2ui/rpc', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: sid,
      surfaceId: params.surfaceId,
      submissionId,
      fn: 'validateConfig',
      args: params.validateArgs,
    }),
  });
  const body = (await res.json().catch(() => null)) as ValidateConfigRpcBody | null;
  if (!res.ok || !body?.ok) {
    throw new Error(body?.error || `Validation RPC failed (${res.status})`);
  }
  return body;
}

export function buildConfigAskTutorPrompt(params: {
  title: string;
  hideHeader: boolean;
  targetFile: string;
  formatLabel: string;
  diagnosticCount: number;
  diag?: {
    severity: string;
    code: string;
    filePath: string;
    line: number;
    message: string;
  };
}): string {
  if (params.diag) {
    const body = `me fix ${params.diag.severity} ${params.diag.code} at ${params.diag.filePath}:${params.diag.line} ("${params.diag.message}"). Explain the CCA-F rule without overwriting my file edits.`;
    return params.hideHeader ? `Help ${body}` : `In "${params.title}", help ${body}`;
  }
  const body = `${params.targetFile} (${params.formatLabel})${
    params.diagnosticCount > 0
      ? ` — I currently see ${params.diagnosticCount} validation diagnostic(s).`
      : '.'
  } Give me targeted feedback without overwriting my file edits.`;
  return params.hideHeader ? `Review ${body}` : `In "${params.title}", review ${body}`;
}

export function ConfigInspectorView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const hideHeader = Boolean(callbacks.hideHeader);
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'stage_config_inspector';
  const statePath = resolveStatePath(props.statePath, '/configInspector');

  const cfgState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Configuration Inspector');
  const subtitle = resolveTextProp(context, props.subtitle, '');
  const configFormat = typeof props.configFormat === 'string' ? props.configFormat : 'json';

  const [copied, setCopied] = useState(false);
  const [validating, setValidating] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [focusedLine, setFocusedLine] = useState<number | null>(null);

  const cachedSessionIdRef = useRef<string>('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const tabButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevActiveTabIdRef = useRef<string>('');
  const editorScrollMapRef = useRef<
    Map<string, { scrollTop: number; selectionStart: number; selectionEnd: number }>
  >(new Map());

  const tabs = useMemo<NormalizedInspectorTab[]>(() => {
    if (!Array.isArray(cfgState?.tabs)) return [];
    return cfgState.tabs
      .filter(
        (t): t is Record<string, unknown> =>
          isRecord(t) && typeof t.id === 'string' && typeof t.content === 'string'
      )
      .map((t) => {
        const id = String(t.id);
        const label = typeof t.label === 'string' && t.label ? t.label : id;
        const filePath =
          typeof t.filePath === 'string' && t.filePath
            ? t.filePath
            : typeof t.path === 'string' && t.path
              ? t.path
              : label;
        const format =
          typeof t.format === 'string' && t.format
            ? t.format
            : typeof t.fileKind === 'string' && t.fileKind
              ? t.fileKind
              : configFormat;
        return {
          id,
          label,
          filePath,
          format,
          language: typeof t.language === 'string' ? t.language : 'json',
          originalContent: String(t.content),
          summary: typeof t.summary === 'string' ? t.summary : null,
        };
      });
  }, [cfgState?.tabs, configFormat]);

  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId];
  const overlayDraftFiles = isRecord(overlay?.draftFiles)
    ? (overlay.draftFiles as Record<string, unknown>)
    : isRecord(overlay?.files)
      ? (overlay.files as Record<string, unknown>)
      : {};
  const stateDraftFiles = isRecord(cfgState?.draftFiles)
    ? (cfgState.draftFiles as Record<string, unknown>)
    : {};
  const stateFiles = isRecord(cfgState?.files) ? (cfgState.files as Record<string, unknown>) : {};

  // Effective per-file contents (learner overlay -> server draftFiles -> server files -> authored content)
  const fileContents = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const tab of tabs) {
      const val =
        typeof overlayDraftFiles[tab.id] === 'string'
          ? (overlayDraftFiles[tab.id] as string)
          : typeof stateDraftFiles[tab.id] === 'string'
            ? (stateDraftFiles[tab.id] as string)
            : typeof stateFiles[tab.id] === 'string'
              ? (stateFiles[tab.id] as string)
              : tab.originalContent;
      out[tab.id] = val;
    }
    return out;
  }, [tabs, overlayDraftFiles, stateDraftFiles, stateFiles]);

  // Effective active file tab ID (strictly derived so reload & patch_widget never clobber it)
  const activeTabId = useMemo(() => {
    const overlayActive =
      typeof overlay?.activeFileId === 'string'
        ? overlay.activeFileId
        : typeof overlay?.activeTab === 'string'
          ? overlay.activeTab
          : null;
    const stateActive =
      typeof cfgState?.activeFileId === 'string'
        ? cfgState.activeFileId
        : typeof cfgState?.activeTab === 'string'
          ? cfgState.activeTab
          : typeof cfgState?.activeFile === 'string'
            ? cfgState.activeFile
            : null;
    if (overlayActive && tabs.some((t) => t.id === overlayActive)) return overlayActive;
    if (stateActive && tabs.some((t) => t.id === stateActive)) return stateActive;
    return tabs[0]?.id ?? '';
  }, [overlay?.activeFileId, overlay?.activeTab, cfgState?.activeFileId, cfgState?.activeTab, cfgState?.activeFile, tabs]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null,
    [tabs, activeTabId]
  );

  const activeCode = activeTab ? (fileContents[activeTab.id] ?? activeTab.originalContent) : '';
  const activeLines = useMemo(() => activeCode.split('\n'), [activeCode]);
  const isActiveFileModified = activeTab ? activeCode !== activeTab.originalContent : false;

  const notes =
    typeof overlay?.notes === 'string'
      ? overlay.notes
      : typeof cfgState?.notes === 'string'
        ? cfgState.notes
        : '';

  // Diagnostics & highlighted lines
  const diagnostics = useMemo<NormalizedDiagnostic[]>(() => {
    if (!Array.isArray(cfgState?.diagnostics)) return [];
    const fallbackId = activeTab?.id ?? 'file';
    const fallbackPath = activeTab?.filePath ?? fallbackId;
    return cfgState.diagnostics
      .map((item) => normalizeDiagnosticItem(item, fallbackId, fallbackPath))
      .filter((d): d is NormalizedDiagnostic => d !== null);
  }, [cfgState?.diagnostics, activeTab?.id, activeTab?.filePath]);

  const activeFileHighlightSet = useMemo(() => {
    const set = new Set<number>();
    if (!activeTab) return set;
    const hl = cfgState?.highlightLines;
    if (Array.isArray(hl)) {
      for (const n of hl) {
        if (typeof n === 'number' && n >= 1) set.add(Math.floor(n));
      }
    } else if (isRecord(hl) && Array.isArray(hl[activeTab.id])) {
      for (const n of hl[activeTab.id] as unknown[]) {
        if (typeof n === 'number' && n >= 1) set.add(Math.floor(n));
      }
    }
    for (const d of diagnostics) {
      if (d.fileId === activeTab.id && (d.severity === 'error' || d.severity === 'warning')) {
        set.add(d.line);
      }
    }
    if (focusedLine !== null) set.add(focusedLine);
    return set;
  }, [cfgState?.highlightLines, activeTab, diagnostics, focusedLine]);

  const lastValidation = isRecord(cfgState?.lastValidation)
    ? (cfgState.lastValidation as Record<string, unknown>)
    : null;
  const validationSummary =
    typeof lastValidation?.summary === 'string' ? lastValidation.summary : null;
  const validationValid =
    typeof lastValidation?.valid === 'boolean'
      ? lastValidation.valid
      : typeof lastValidation?.passed === 'boolean'
        ? lastValidation.passed
        : null;

  const parsedDiff = useMemo(
    () => normalizeFileDiffList(cfgState?.referenceDiff),
    [cfgState?.referenceDiff]
  );
  const activeStructuredDiff = useMemo(() => {
    if (!activeTab) return parsedDiff.structured[0] ?? null;
    return (
      parsedDiff.structured.find((d) => d.fileId === activeTab.id) ??
      parsedDiff.structured[0] ??
      null
    );
  }, [parsedDiff.structured, activeTab]);
  const hasAnyDiff = parsedDiff.structured.length > 0 || Boolean(parsedDiff.rawText);

  // Restore editor scroll position across file tab switches, surface updates, and page reloads
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!activeTab || !el) return;
    const saved = editorScrollMapRef.current.get(activeTab.id);
    const targetScroll =
      saved?.scrollTop ?? readEditorScrollStorage(surfaceId, activeTab.id) ?? 0;
    const tabChanged = prevActiveTabIdRef.current !== activeTab.id;
    prevActiveTabIdRef.current = activeTab.id;
    if (tabChanged || (targetScroll > 0 && el.scrollTop === 0)) {
      el.scrollTop = targetScroll;
      if (gutterRef.current) {
        gutterRef.current.scrollTop = targetScroll;
      }
    }
  }, [surfaceId, activeTab?.id, cfgState]);

  // Cache sessionId when provided in dataModel
  useEffect(() => {
    if (typeof cfgState?.sessionId === 'string' && cfgState.sessionId) {
      cachedSessionIdRef.current = cfgState.sessionId;
    }
  }, [cfgState?.sessionId]);

  const resolveSessionId = useCallback(async (): Promise<string> => {
    if (typeof cfgState?.sessionId === 'string' && cfgState.sessionId) {
      cachedSessionIdRef.current = cfgState.sessionId;
      return cfgState.sessionId;
    }
    if (cachedSessionIdRef.current) return cachedSessionIdRef.current;

    if (typeof window !== 'undefined') {
      const match = window.location.pathname.match(/^\/lessons\/([^/]+)/);
      if (match) {
        const query = `?lessonId=${encodeURIComponent(decodeURIComponent(match[1]))}`;
        const res = await fetch(`/api/lesson/session${query}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as { sessionId?: string };
          if (typeof data.sessionId === 'string' && data.sessionId) {
            cachedSessionIdRef.current = data.sessionId;
            return data.sessionId;
          }
        }
      }
    }
    throw new Error('Unable to resolve active lesson session for config validation.');
  }, [cfgState?.sessionId]);

  const handleSelectTab = (nextTabId: string) => {
    if (activeTab && textareaRef.current) {
      const snapshot = {
        scrollTop: textareaRef.current.scrollTop,
        selectionStart: textareaRef.current.selectionStart ?? 0,
        selectionEnd: textareaRef.current.selectionEnd ?? 0,
      };
      editorScrollMapRef.current.set(activeTab.id, snapshot);
      writeEditorScrollStorage(surfaceId, activeTab.id, snapshot.scrollTop);
    }
    setFocusedLine(null);
    context.dataContext.dataModel.set(`${statePath}/activeTab`, nextTabId);
    context.dataContext.dataModel.set(`${statePath}/activeFile`, nextTabId);
    context.dataContext.dataModel.set(`${statePath}/activeFileId`, nextTabId);
    callbacks.onDraftChange(surfaceId, {
      activeTab: nextTabId,
      activeFileId: nextTabId,
    });
  };

  const handleEditorChange = (nextContent: string) => {
    if (!activeTab) return;
    const updatedMap = {
      ...fileContents,
      [activeTab.id]: nextContent,
    };
    context.dataContext.dataModel.set(`${statePath}/draftFiles`, updatedMap);
    callbacks.onDraftChange(surfaceId, {
      draftFiles: { [activeTab.id]: nextContent },
    });
  };

  const handleResetActiveFile = () => {
    if (!activeTab) return;
    handleEditorChange(activeTab.originalContent);
  };

  const handleNotesChange = (nextNotes: string) => {
    context.dataContext.dataModel.set(`${statePath}/notes`, nextNotes);
    callbacks.onDraftChange(surfaceId, { notes: nextNotes });
  };

  const handleEditorScroll = () => {
    const el = textareaRef.current;
    if (!el || !activeTab) return;
    if (el.closest('[inert]')) return;
    if (gutterRef.current) {
      gutterRef.current.scrollTop = el.scrollTop;
    }
    editorScrollMapRef.current.set(activeTab.id, {
      scrollTop: el.scrollTop,
      selectionStart: el.selectionStart ?? 0,
      selectionEnd: el.selectionEnd ?? 0,
    });
    writeEditorScrollStorage(surfaceId, activeTab.id, el.scrollTop);
  };

  const handleValidateConfig = async () => {
    if (validating || tabs.length === 0) return;
    setRpcError(null);
    setValidating(true);
    try {
      const validateArgs = {
        files: fileContents,
        activeFileId: activeTab?.id ?? null,
      };
      const body = await runConfigValidationRpc({
        surfaceId,
        validateArgs,
        onValidateConfig: callbacks.onValidateConfig,
        resolveSessionId,
      });

      if (body?.ok && body.result) {
        const result = body.result as ConfigValidationResult;
        const safeDiags = sanitizeForA2uiDataModel<ConfigDiagnostic[]>(result.diagnostics ?? []);
        const safeDiff = sanitizeForA2uiDataModel<ConfigFileDiff[]>(result.referenceDiff ?? []);
        const safeValidation = sanitizeForA2uiDataModel(result);

        context.dataContext.dataModel.set(`${statePath}/diagnostics`, safeDiags);
        context.dataContext.dataModel.set(`${statePath}/highlightLines`, result.highlightLines ?? {});
        context.dataContext.dataModel.set(`${statePath}/referenceDiff`, safeDiff);
        context.dataContext.dataModel.set(`${statePath}/lastValidation`, safeValidation);
      }
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Config validation failed');
    } finally {
      setValidating(false);
    }
  };

  const handleJumpToDiagnostic = (diag: NormalizedDiagnostic) => {
    if (diag.fileId && tabs.some((t) => t.id === diag.fileId) && diag.fileId !== activeTab?.id) {
      handleSelectTab(diag.fileId);
    }
    setFocusedLine(diag.line);
    const targetLineHeight = 22;
    const targetScroll = Math.max(0, (diag.line - 3) * targetLineHeight);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.scrollTop = targetScroll;
        textareaRef.current.focus();
      }
      if (gutterRef.current) {
        gutterRef.current.scrollTop = targetScroll;
      }
    });
  };

  const handleAskTutor = (diag?: NormalizedDiagnostic) => {
    if (callbacks.isTutorStreaming) return;
    const targetFile =
      diag?.filePath ?? activeTab?.filePath ?? (hideHeader ? 'this configuration file' : title);
    const targetFormat = diag?.format ?? activeTab?.format ?? configFormat;
    const prompt = buildConfigAskTutorPrompt({
      title,
      hideHeader,
      targetFile,
      formatLabel: FORMAT_BADGES[targetFormat] ?? targetFormat,
      diagnosticCount: diagnostics.length,
      diag,
    });

    const ctxPayload: Record<string, unknown> = {
      surfaceId,
      title,
      activeFileId: activeTab?.id ?? null,
      filePath: targetFile,
      format: targetFormat,
      ...(diag
        ? {
            diagnosticCode: diag.code,
            diagnosticLine: diag.line,
            diagnosticSeverity: diag.severity,
            diagnosticMessage: diag.message,
          }
        : {}),
    };

    if (callbacks.onAskTutorAboutElement) {
      callbacks.onAskTutorAboutElement(prompt, ctxPayload);
      return;
    }
    callbacks.onTriggerCheckpoint({
      name: 'inspect_config_checkpoint',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: makeSubmissionId('cfg_ask'),
      context: { ...ctxPayload, prompt },
    });
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  // TutorNote without duplicating diagnostics (rendered cleanly below with line numbers & Ask Tutor)
  const tutorNoteState = useMemo(
    () => ({
      tutorAnnotation: cfgState?.tutorAnnotation,
      explanationNote: cfgState?.explanationNote,
      hint: cfgState?.hint,
    }),
    [cfgState?.tutorAnnotation, cfgState?.explanationNote, cfgState?.hint]
  );

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;

  return (
    <div
      className="min-w-0 space-y-5"
      data-testid="config-inspector-widget"
      data-surface-id={surfaceId}
      {...(hideHeader ? { role: 'region', 'aria-label': 'Configuration files' } : {})}
    >
      {/* Header */}
      {!hideHeader && (
        <div className="min-w-0 max-w-[68ch] break-words">
          <h3 className="text-lead leading-snug font-medium text-ink">{title}</h3>
          {subtitle && (
            <p className="mt-1 text-ui text-ink-muted">
              <InlineText text={subtitle} />
            </p>
          )}
        </div>
      )}

      {/* Calm Tutor feedback block (patched via patch_widget allowlist) */}
      <TutorNote state={tutorNoteState} />

      {/* Multi-file Tab Bar (wraps cleanly so widget never scrolls sideways) */}
      {tabs.length > 0 ? (
        <div className="min-w-0 space-y-3">
          <div
            role="tablist"
            aria-label={hideHeader ? 'Configuration files' : `${title} configuration files`}
            data-testid="config-inspector-file-tabs"
            className="flex flex-wrap gap-x-4 gap-y-1 border-b border-line pb-0.5"
          >
            {tabs.map((tab, tabIdx) => {
              const isSelected = activeTab?.id === tab.id;
              const tabDiags = diagnostics.filter((d) => d.fileId === tab.id);
              const tabErrors = tabDiags.filter((d) => d.severity === 'error').length;
              const tabWarnings = tabDiags.filter((d) => d.severity === 'warning').length;
              const tabDirty = (fileContents[tab.id] ?? tab.originalContent) !== tab.originalContent;
              const formatLabel = FORMAT_BADGES[tab.format] ?? tab.format;
              const tabDomId = `${surfaceId}-tab-${tab.id}`;
              const panelDomId = `${surfaceId}-panel-${tab.id}`;

              const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
                if (tabs.length < 2) return;
                let targetIdx: number | null = null;
                if (e.key === 'ArrowRight') {
                  targetIdx = (tabIdx + 1) % tabs.length;
                } else if (e.key === 'ArrowLeft') {
                  targetIdx = (tabIdx - 1 + tabs.length) % tabs.length;
                } else if (e.key === 'Home') {
                  targetIdx = 0;
                } else if (e.key === 'End') {
                  targetIdx = tabs.length - 1;
                }
                if (targetIdx !== null) {
                  e.preventDefault();
                  const nextTab = tabs[targetIdx];
                  if (nextTab) {
                    handleSelectTab(nextTab.id);
                    tabButtonRefs.current[nextTab.id]?.focus();
                  }
                }
              };

              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabButtonRefs.current[tab.id] = el;
                  }}
                  id={tabDomId}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={panelDomId}
                  tabIndex={isSelected ? 0 : -1}
                  data-testid={`config-file-tab-${tab.id}`}
                  data-format={tab.format}
                  onClick={() => handleSelectTab(tab.id)}
                  onKeyDown={handleTabKeyDown}
                  className="tab inline-flex max-w-full min-w-0 items-center gap-2 -outline-offset-2"
                >
                  <span className="truncate font-mono text-[0.875rem]">{tab.label}</span>
                  <span className="tag shrink-0 font-normal text-ink-faint">
                    {formatLabel}
                  </span>
                  {tabErrors > 0 ? (
                    <span
                      aria-label={`${tabErrors} errors`}
                      className="rounded-full bg-bad/20 px-1.5 py-0.5 text-[0.72rem] text-bad tabular-nums"
                    >
                      {tabErrors}
                    </span>
                  ) : tabWarnings > 0 ? (
                    <span
                      aria-label={`${tabWarnings} warnings`}
                      className="rounded-full bg-warn/20 px-1.5 py-0.5 text-[0.72rem] text-warn tabular-nums"
                    >
                      {tabWarnings}
                    </span>
                  ) : tabDirty ? (
                    <span
                      aria-label="Edited"
                      className="size-1.5 rounded-full bg-accent"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          {activeTab?.summary && (
            <p className="max-w-[68ch] text-ui break-words text-ink-muted">
              <InlineText text={activeTab.summary} />
            </p>
          )}

          {/* Editor Toolbar */}
          {activeTab && (
            <div
              role="tabpanel"
              id={`${surfaceId}-panel-${activeTab.id}`}
              aria-labelledby={`${surfaceId}-tab-${activeTab.id}`}
              className="panel overflow-hidden"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised px-3.5 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    data-testid="config-active-file-path"
                    className="truncate font-mono text-note text-ink"
                  >
                    {activeTab.filePath}
                  </span>
                  <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 text-[0.75rem] text-ink-faint">
                    {FORMAT_BADGES[activeTab.format] ?? activeTab.format}
                  </span>
                  {isActiveFileModified && (
                    <span
                      data-testid="config-active-file-edited"
                      className="shrink-0 text-[0.75rem] text-accent"
                    >
                      Edited
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  {isActiveFileModified && (
                    <button
                      type="button"
                      onClick={handleResetActiveFile}
                      data-testid="config-reset-file"
                      className="btn-quiet inline-flex items-center gap-1 text-note"
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      Reset
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="btn-quiet inline-flex items-center gap-1 text-note"
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                    <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              {/* Line-numbered Scrollable Code Editor */}
              <div className="relative flex max-h-80 min-h-52 bg-canvas" data-code-block="true">
                <div
                  ref={gutterRef}
                  aria-hidden="true"
                  data-testid="config-editor-gutter"
                  className="w-11 shrink-0 select-none overflow-hidden border-r border-line bg-surface py-3 pr-2 text-right font-mono text-[0.8125rem] leading-[1.375rem] text-ink-faint tabular-nums"
                >
                  {activeLines.map((_, idx) => {
                    const lineNum = idx + 1;
                    const isHighlighted = activeFileHighlightSet.has(lineNum);
                    return (
                      <div
                        key={lineNum}
                        data-line={lineNum}
                        data-highlighted={isHighlighted ? 'true' : undefined}
                        className={
                          isHighlighted
                            ? 'bg-warn/20 pr-1 font-semibold text-accent'
                            : 'pr-1'
                        }
                      >
                        {lineNum}
                      </div>
                    );
                  })}
                </div>

                <label htmlFor={`${surfaceId}-editor`} className="sr-only">
                  Edit {activeTab.filePath}
                </label>
                <textarea
                  ref={textareaRef}
                  id={`${surfaceId}-editor`}
                  data-testid="config-inspector-editor"
                  data-active-file-id={activeTab.id}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  value={activeCode}
                  onChange={(e) => handleEditorChange(e.target.value)}
                  onScroll={handleEditorScroll}
                  rows={Math.max(10, Math.min(18, activeLines.length + 1))}
                  className="min-w-0 flex-1 resize-y overflow-auto bg-transparent p-3 font-mono text-[0.875rem] leading-[1.375rem] whitespace-pre text-ink outline-none focus-visible:outline-none"
                />
              </div>
            </div>
          )}

          {/* Action Row: Check my work + quiet actions */}
          <div className="action-row">
            <button
              type="button"
              disabled={validating || tabs.length === 0}
              onClick={() => void handleValidateConfig()}
              data-testid="config-inspector-validate-btn"
              className="btn-primary inline-flex items-center gap-2"
            >
              <Play className="size-4" aria-hidden="true" />
              {validating ? 'Checking…' : 'Check my work'}
            </button>

            {hasAnyDiff && (
              <button
                type="button"
                aria-expanded={showDiff}
                onClick={() => setShowDiff((prev) => !prev)}
                data-testid="config-inspector-diff-toggle"
                className="btn-quiet inline-flex items-center gap-2"
              >
                <FileDiff className="size-4" aria-hidden="true" />
                {showDiff ? 'Hide reference diff' : 'Reference diff'}
              </button>
            )}

            <button
              type="button"
              disabled={callbacks.isTutorStreaming}
              onClick={() => handleAskTutor()}
              data-testid="config-inspector-ask-tutor"
              className="btn-quiet inline-flex items-center gap-2"
            >
              <MessageSquare className="size-4" aria-hidden="true" />
              Ask Tutor about this file
            </button>
          </div>
        </div>
      ) : (
        <p className="text-ui text-ink-muted">
          There is no configuration loaded yet. Ask the Tutor to open one.
        </p>
      )}

      {rpcError && (
        <WidgetError detail={rpcError}>Could not validate configuration files.</WidgetError>
      )}

      {/* Validation Status Summary & Line-Indexed Diagnostics */}
      {(validationSummary || diagnostics.length > 0) && (
        <section
          aria-label="Configuration validation results"
          data-testid="config-inspector-diagnostics"
          className="panel divide-y divide-line"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div className="flex items-center gap-2 text-ui">
              {validationValid === true && warningCount === 0 ? (
                <CheckCircle2 className="size-4 shrink-0 text-ok" aria-hidden="true" />
              ) : errorCount > 0 ? (
                <AlertCircle className="size-4 shrink-0 text-bad" aria-hidden="true" />
              ) : (
                <AlertTriangle className="size-4 shrink-0 text-warn" aria-hidden="true" />
              )}
              <span
                data-testid="config-validation-summary"
                className={
                  validationValid === true && warningCount === 0
                    ? 'font-medium text-ok'
                    : errorCount > 0
                      ? 'font-medium text-bad'
                      : 'font-medium text-warn'
                }
              >
                {validationSummary ??
                  `${errorCount} ${errorCount === 1 ? 'error' : 'errors'}, ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}`}
              </span>
            </div>
          </div>

          {diagnostics.length > 0 && (
            <ul className="divide-y divide-line">
              {diagnostics.map((diag, idx) => (
                <li
                  key={`${diag.fileId}-${diag.line}-${diag.code}-${idx}`}
                  data-testid={`config-diagnostic-${idx}`}
                  data-code={diag.code}
                  data-severity={diag.severity}
                  data-line={diag.line}
                  className="flex flex-col gap-2 px-4 py-3 text-ui sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {diag.severity === 'error' ? (
                        <AlertCircle className="size-4 shrink-0 text-bad" aria-hidden="true" />
                      ) : diag.severity === 'warning' ? (
                        <AlertTriangle className="size-4 shrink-0 text-warn" aria-hidden="true" />
                      ) : (
                        <Info className="size-4 shrink-0 text-accent" aria-hidden="true" />
                      )}
                      <button
                        type="button"
                        onClick={() => handleJumpToDiagnostic(diag)}
                        className="font-mono text-note break-all text-accent underline-offset-2 hover:underline"
                      >
                        {diag.filePath}:{diag.line}
                      </button>
                    </div>
                    <p className="text-ui break-words text-ink">
                      <InlineText text={diag.message} />
                    </p>
                    {diag.suggestion && (
                      <p className="text-note break-words text-ink-muted">
                        <InlineText text={diag.suggestion} />
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={callbacks.isTutorStreaming}
                    onClick={() => handleAskTutor(diag)}
                    data-testid={`ask-tutor-diagnostic-${idx}`}
                    className="btn-quiet shrink-0 self-start text-note text-accent"
                  >
                    Ask Tutor
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Toggleable Reference Diff Panel */}
      {showDiff && hasAnyDiff && (
        <section
          aria-label="Reference diff"
          data-testid="config-inspector-reference-diff"
          className="panel overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised px-4 py-2.5 text-note">
            <span className="font-medium text-ink">
              Reference diff
              {activeStructuredDiff ? ` · ${activeStructuredDiff.filePath}` : ''}
            </span>
            {activeStructuredDiff && (
              <span className="tabular-nums text-ink-faint">
                {activeStructuredDiff.hasChanges ? (
                  <>
                    <span className="text-ok">+{activeStructuredDiff.addedCount}</span>{' '}
                    <span className="text-bad">-{activeStructuredDiff.removedCount}</span>
                  </>
                ) : (
                  <span className="text-ok">Matches reference</span>
                )}
              </span>
            )}
          </div>

          {activeStructuredDiff && activeStructuredDiff.hunks.length > 0 ? (
            <div
              data-code-block="true"
              className="max-h-72 overflow-auto bg-canvas py-2 font-mono text-[0.8125rem] leading-6"
            >
              {activeStructuredDiff.hunks.map((hunk, i) => (
                <div
                  key={i}
                  data-diff-type={hunk.type}
                  className={`flex gap-3 px-3 whitespace-pre ${
                    hunk.type === 'added'
                      ? 'bg-ok/10 text-ok'
                      : hunk.type === 'removed'
                        ? 'bg-bad/10 text-bad'
                        : 'text-ink-muted'
                  }`}
                >
                  <span className="w-6 shrink-0 select-none text-right text-ink-faint tabular-nums">
                    {hunk.oldLineNumber ?? ''}
                  </span>
                  <span className="w-6 shrink-0 select-none text-right text-ink-faint tabular-nums">
                    {hunk.newLineNumber ?? ''}
                  </span>
                  <span className="w-3 shrink-0 select-none">
                    {hunk.type === 'added' ? '+' : hunk.type === 'removed' ? '-' : ' '}
                  </span>
                  <span className="min-w-0 flex-1">{hunk.line}</span>
                </div>
              ))}
            </div>
          ) : parsedDiff.rawText ? (
            <pre
              data-code-block="true"
              className="max-h-64 overflow-auto bg-canvas p-4 font-mono text-[0.8125rem] leading-6 text-ink-muted"
            >
              <code>{parsedDiff.rawText}</code>
            </pre>
          ) : null}
        </section>
      )}

      {/* Learner Notes */}
      <div className="min-w-0">
        <label htmlFor={`${surfaceId}-notes`} className="text-ui font-medium text-ink">
          Notes
        </label>
        <textarea
          id={`${surfaceId}-notes`}
          data-testid="config-inspector-notes"
          rows={2}
          maxLength={2000}
          value={notes}
          onChange={(e) => handleNotesChange(e.target.value)}
          placeholder="Notes on precedence, matchers, or scope…"
          className="field mt-2 block min-h-16 w-full resize-y"
        />
      </div>

      <Sources indices={cfgState?.citations} />
    </div>
  );
}
