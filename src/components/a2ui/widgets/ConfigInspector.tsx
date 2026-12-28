'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  FileCode2,
  FileDiff,
  FileJson,
  FileText,
  Info,
  MessageSquare,
  Play,
  RotateCcw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import type {
  ConfigDiagnostic,
  ConfigFileDiff,
  ConfigValidationResult,
  RpcResponse,
} from '@/lib/contracts';
import {
  FINISHED_EXAMPLE_ASK_TUTOR_PROMPT,
  FINISHED_EXAMPLE_DEFAULT_MESSAGE,
  FINISHED_EXAMPLE_TAB_ID,
  splitFinishedExampleLines,
  type ConfigInspectorFinishedExampleAnnotation,
} from '@/lib/a2ui/finished-example';
import { sanitizeForA2uiDataModel } from '@/lib/a2ui/client-surface-utils';
import { canonicalDeepEqual } from '@/lib/a2ui/draft-sync';
import { isBrowserDraftStorageLocked } from '@/lib/auth/client-storage';
import {
  LESSON_NO_ANSWER_MESSAGE,
  focusElementAfterAction,
  normalizeLessonActionError,
} from '@/lib/a2ui/step-resilience';
import { formatStepNumbersList } from '@/lib/assessments/teaching-steps';
import {
  ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS,
  getFileKindMeta,
  highlightCodeLine,
  InlineText,
  isRecord,
  makeSubmissionId,
  resolveStatePath,
  resolveTextProp,
  SEVERITY_META,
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

const SEVERITY_PRIORITY: Record<'info' | 'warning' | 'error', number> = {
  info: 1,
  warning: 2,
  error: 3,
};

const LANGUAGE_LABELS: Record<
  'json' | 'markdown' | 'typescript' | 'yaml' | 'text',
  string
> = {
  json: 'JSON',
  markdown: 'Markdown',
  typescript: 'TypeScript',
  yaml: 'YAML',
  text: 'Text',
};

function getFileKindIcon(
  format: string,
  filePath?: string
): { Icon: typeof FileText; colorClass: string } {
  const key = format.trim().toLowerCase();
  if (key === 'settings_json' || key === 'hooks_json') {
    return { Icon: ShieldAlert, colorClass: 'text-role-hook' };
  }
  if (key === 'mcp_json' || key === 'tool_schema_json') {
    return { Icon: Wrench, colorClass: 'text-role-tool' };
  }
  if (key === 'claude_json') {
    return { Icon: FileJson, colorClass: 'text-role-human' };
  }
  if (key === 'rules_md') {
    return { Icon: FileText, colorClass: 'text-role-user' };
  }
  if (key === 'review_md') {
    return { Icon: FileText, colorClass: 'text-role-policy' };
  }
  if (key === 'claude_md') {
    return { Icon: FileText, colorClass: 'text-role-agent' };
  }
  const lowerPath = (filePath ?? '').toLowerCase();
  if (lowerPath.endsWith('.json') || key === 'json') {
    return { Icon: FileJson, colorClass: 'text-role-tool' };
  }
  if (lowerPath.endsWith('.ts') || lowerPath.endsWith('.tsx') || lowerPath.endsWith('.js')) {
    return { Icon: FileCode2, colorClass: 'text-role-user' };
  }
  return { Icon: FileText, colorClass: 'text-role-agent' };
}

interface NormalizedInspectorTab {
  id: string;
  label: string;
  filePath: string;
  format: string;
  language: string;
  originalContent: string;
  summary: string | null;
}

export interface NormalizedFinishedExample {
  companyLine: string;
  filePath: string;
  fileKind: string;
  language: 'json' | 'markdown' | 'typescript' | 'yaml' | 'text';
  content: string;
  lines: string[];
  annotations: ConfigInspectorFinishedExampleAnnotation[];
}

export function parseFinishedExample(raw: unknown): NormalizedFinishedExample | null {
  if (!isRecord(raw)) return null;
  const companyLine = typeof raw.companyLine === 'string' ? raw.companyLine.trim() : '';
  const filePath =
    typeof raw.filePath === 'string' && raw.filePath.trim()
      ? raw.filePath.trim()
      : typeof raw.path === 'string' && raw.path.trim()
        ? raw.path.trim()
        : '';
  const content = typeof raw.content === 'string' ? raw.content : '';
  if (!companyLine || !filePath || !content) return null;
  const lines = splitFinishedExampleLines(content);
  if (lines.length === 0 || !lines.some((line) => line.trim().length > 0)) return null;

  const fileKind =
    typeof raw.fileKind === 'string' && raw.fileKind.trim() ? raw.fileKind.trim() : 'json';
  const rawLang = typeof raw.language === 'string' ? raw.language.trim().toLowerCase() : '';
  const language: NormalizedFinishedExample['language'] =
    rawLang === 'json' ||
    rawLang === 'markdown' ||
    rawLang === 'yaml' ||
    rawLang === 'text' ||
    rawLang === 'typescript'
      ? rawLang
      : getFileKindMeta(fileKind, filePath).language;

  const annotations: ConfigInspectorFinishedExampleAnnotation[] = [];
  const seenLines = new Set<number>();
  if (Array.isArray(raw.annotations)) {
    for (const item of raw.annotations) {
      if (!isRecord(item)) continue;
      const line = typeof item.line === 'number' && Number.isInteger(item.line) ? item.line : 0;
      const note = typeof item.note === 'string' ? item.note.trim() : '';
      if (line < 1 || line > lines.length || !note || seenLines.has(line)) continue;
      seenLines.add(line);
      annotations.push({ line, note });
    }
  }
  if (annotations.length === 0) return null;

  return {
    companyLine,
    filePath,
    fileKind,
    language,
    content: lines.join('\n'),
    lines,
    annotations,
  };
}

export function resolveNextAnnotatedLine(
  annotatedLines: readonly number[],
  currentLine: number,
  key: string
): number | null {
  if (annotatedLines.length === 0) return null;
  const sorted = [...annotatedLines].sort((a, b) => a - b);
  const idx = sorted.indexOf(currentLine);
  if (key === 'Home') return sorted[0] ?? null;
  if (key === 'End') return sorted[sorted.length - 1] ?? null;
  if (key === 'ArrowDown') {
    if (idx === -1) return sorted[0] ?? null;
    return sorted[(idx + 1) % sorted.length] ?? null;
  }
  if (key === 'ArrowUp') {
    if (idx === -1) return sorted[sorted.length - 1] ?? null;
    return sorted[(idx - 1 + sorted.length) % sorted.length] ?? null;
  }
  return null;
}

function computeFrontmatterFlags(lines: readonly string[], language: string): boolean[] {
  const flags = new Array<boolean>(lines.length).fill(false);
  if (language !== 'markdown' || lines.length === 0) {
    return flags;
  }
  if (!/^\s*---\s*$/.test(lines[0])) {
    return flags;
  }
  const closingIdx = lines.findIndex((line, idx) => idx > 0 && /^\s*---\s*$/.test(line));
  const endIdx = closingIdx === -1 ? lines.length : closingIdx;
  for (let i = 1; i < endIdx; i += 1) {
    flags[i] = true;
  }
  return flags;
}

export interface FinishedExamplePanelProps {
  surfaceId: string;
  finishedExample: NormalizedFinishedExample;
  selectedLine?: number | null;
  initialSelectedLine?: number | null;
  onSelectLine?: (line: number) => void;
  isTutorStreaming?: boolean;
  onAskTutor?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

export function FinishedExamplePanel({
  surfaceId,
  finishedExample,
  selectedLine: controlledSelectedLine,
  initialSelectedLine = null,
  onSelectLine,
  isTutorStreaming = false,
  onAskTutor,
}: FinishedExamplePanelProps) {
  const isControlled = controlledSelectedLine !== undefined;
  const [internalSelectedLine, setInternalSelectedLine] = useState<number | null>(
    initialSelectedLine
  );
  const activeSelectedLine = isControlled ? controlledSelectedLine : internalSelectedLine;

  const annotationByLine = useMemo(() => {
    const map = new Map<number, ConfigInspectorFinishedExampleAnnotation>();
    for (const ann of finishedExample.annotations) {
      map.set(ann.line, ann);
    }
    return map;
  }, [finishedExample.annotations]);

  const sortedAnnotatedLines = useMemo(
    () => finishedExample.annotations.map((ann) => ann.line).sort((a, b) => a - b),
    [finishedExample.annotations]
  );

  const selectedAnnotation =
    activeSelectedLine !== null ? (annotationByLine.get(activeSelectedLine) ?? null) : null;

  const [announcement, setAnnouncement] = useState<string>(() => {
    if (activeSelectedLine !== null) {
      const initialAnn = finishedExample.annotations.find((a) => a.line === activeSelectedLine);
      if (initialAnn) return `Line ${initialAnn.line}: ${initialAnn.note}`;
    }
    return '';
  });

  useEffect(() => {
    if (selectedAnnotation) {
      const nextText = `Line ${selectedAnnotation.line}: ${selectedAnnotation.note}`;
      setAnnouncement((prev) => (prev === nextText ? prev : nextText));
    } else {
      setAnnouncement('');
    }
  }, [selectedAnnotation]);

  const lineButtonRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const fileIcon = useMemo(
    () => getFileKindIcon(finishedExample.fileKind, finishedExample.filePath),
    [finishedExample.fileKind, finishedExample.filePath]
  );
  const inFrontmatter = useMemo(
    () => computeFrontmatterFlags(finishedExample.lines, finishedExample.language),
    [finishedExample.lines, finishedExample.language]
  );
  const highlightLang =
    finishedExample.language === 'text' ? 'plain' : finishedExample.language;

  const handleActivateLine = (lineNum: number) => {
    const ann = annotationByLine.get(lineNum);
    if (!ann) return;
    if (!isControlled) {
      setInternalSelectedLine(lineNum);
    }
    onSelectLine?.(lineNum);
    const nextText = `Line ${ann.line}: ${ann.note}`;
    setAnnouncement((prev) => (prev === nextText ? `${nextText}\u200B` : nextText));
  };

  const handleLineKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, lineNum: number) => {
    const nextLine = resolveNextAnnotatedLine(sortedAnnotatedLines, lineNum, e.key);
    if (nextLine !== null) {
      e.preventDefault();
      lineButtonRefs.current[nextLine]?.focus();
    }
  };

  return (
    <div
      role="tabpanel"
      id={`${surfaceId}-panel-${FINISHED_EXAMPLE_TAB_ID}`}
      aria-labelledby={`${surfaceId}-tab-${FINISHED_EXAMPLE_TAB_ID}`}
      data-testid="config-finished-example-panel"
      className="min-w-0 space-y-3"
    >
      <div
        role="status"
        aria-live="polite"
        data-testid="config-example-live"
        className="sr-only"
      >
        {announcement}
      </div>

      <p
        data-testid="config-finished-example-company"
        className="max-w-[68ch] text-ui break-words text-ink-muted"
      >
        <InlineText text={finishedExample.companyLine} />
      </p>

      <div className="panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <fileIcon.Icon
              className={`size-3.5 shrink-0 ${fileIcon.colorClass}`}
              aria-hidden="true"
            />
            <span
              data-testid="config-active-file-path"
              className="truncate font-mono text-note text-ink"
            >
              {finishedExample.filePath}
            </span>
            <span
              data-testid="config-active-file-language"
              className="inline-flex shrink-0 items-center rounded border border-line bg-surface px-1.5 py-0.5 text-note leading-none font-medium text-ink-muted"
            >
              {LANGUAGE_LABELS[finishedExample.language]}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <div
              role="group"
              data-testid="config-editor-legend"
              aria-label="Editor gutter legend"
              className="flex flex-wrap items-center gap-2.5 text-note text-ink-faint"
            >
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
                Focus
              </span>
            </div>
          </div>
        </div>

        <div
          data-testid="config-finished-example-code"
          data-code-block="true"
          className="relative h-72 overflow-auto rounded-b-[inherit] bg-canvas font-mono text-note leading-6 tabular-nums"
        >
          <div
            className="relative flex min-h-full min-w-full w-max flex-col py-3"
            style={{ tabSize: 2 }}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 w-8 border-r border-line bg-surface sm:w-11"
            />
            {finishedExample.lines.map((line, idx) => {
              const lineNum = idx + 1;
              const ann = annotationByLine.get(lineNum);
              const highlighted = highlightCodeLine(line, highlightLang, inFrontmatter[idx]);
              if (ann) {
                const isSelected = activeSelectedLine === lineNum;
                return (
                  <button
                    key={lineNum}
                    ref={(el) => {
                      lineButtonRefs.current[lineNum] = el;
                    }}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`Line ${lineNum}, click to see what happens without it`}
                    data-testid={`config-finished-example-line-${lineNum}`}
                    data-line={lineNum}
                    data-annotated="true"
                    data-selected={isSelected ? 'true' : undefined}
                    onClick={() => handleActivateLine(lineNum)}
                    onKeyDown={(e) => handleLineKeyDown(e, lineNum)}
                    className="flex w-full cursor-pointer items-stretch border-0 bg-transparent p-0 text-left font-mono text-note leading-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                  >
                    <span
                      aria-hidden="true"
                      data-line-number={lineNum}
                      className="sticky left-0 z-10 inline-flex h-6 w-8 shrink-0 select-none items-center justify-end border-r border-line bg-surface sm:w-11"
                    >
                      <span
                        className={`inline-flex h-full w-full items-center justify-end pr-1.5 font-semibold text-accent sm:pr-2 ${
                          isSelected ? 'bg-accent/15 ring-1 ring-inset ring-accent' : ''
                        }`}
                      >
                        {lineNum}
                      </span>
                    </span>
                    <span
                      className={`inline-block h-6 flex-1 px-2 whitespace-pre text-ink sm:px-3 ${
                        isSelected ? 'bg-accent/[0.09]' : 'hover:bg-accent/[0.04]'
                      }`}
                    >
                      {highlighted}
                    </span>
                  </button>
                );
              }

              return (
                <div
                  key={lineNum}
                  data-testid={`config-finished-example-line-${lineNum}`}
                  data-line={lineNum}
                  className="flex w-full items-stretch"
                >
                  <span
                    aria-hidden="true"
                    data-line-number={lineNum}
                    className="sticky left-0 z-10 inline-flex h-6 w-8 shrink-0 select-none items-center justify-end border-r border-line bg-surface pr-1.5 text-ink-faint sm:w-11 sm:pr-2"
                  >
                    {lineNum}
                  </span>
                  <span className="inline-block h-6 flex-1 px-2 whitespace-pre text-ink sm:px-3">
                    {highlighted}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div
        data-testid="config-finished-example-message"
        className="panel px-4 py-3 text-ui text-ink"
      >
        <p className="min-h-[3em] leading-normal break-words">
          {selectedAnnotation ? (
            <InlineText text={selectedAnnotation.note} />
          ) : (
            <span className="text-ink-muted">{FINISHED_EXAMPLE_DEFAULT_MESSAGE}</span>
          )}
        </p>
      </div>

      {onAskTutor && (
        <div className="action-row">
          <button
            type="button"
            aria-disabled={isTutorStreaming || undefined}
            onClick={(e) => onAskTutor(e)}
            data-testid="config-inspector-ask-tutor"
            className={`btn-quiet inline-flex items-center gap-2 ${ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS}`}
          >
            <MessageSquare className="size-4" aria-hidden="true" />
            Ask Tutor about this file
          </button>
        </div>
      )}
    </div>
  );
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
  stepNumber?: number;
}

/**
 * Returns the exact 0-based character offset in `content` at the start of 1-based `line`.
 */
export function getLineStartOffset(content: string, line: number): number {
  const targetLine = Math.max(1, Math.floor(line));
  if (targetLine <= 1 || content.length === 0) return 0;
  let currentLine = 1;
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) {
      currentLine += 1;
      if (currentLine === targetLine) {
        return i + 1;
      }
    }
  }
  return content.length;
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
  if (typeof window === 'undefined' || !surfaceId || !tabId || isBrowserDraftStorageLocked()) {
    return;
  }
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
    ...(typeof item.stepNumber === 'number' &&
    Number.isInteger(item.stepNumber) &&
    item.stepNumber >= 1
      ? { stepNumber: item.stepNumber }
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
  validateArgs: {
    action?: 'reset';
    files: Record<string, string>;
    activeFileId: string | null;
    submissionId?: string;
  };
  onValidateConfig?: (
    surfaceId: string,
    args: { files: Record<string, string>; activeFileId: string | null; submissionId?: string }
  ) => Promise<RpcResponse | { ok: false; error?: string } | null | undefined> | void;
  resolveSessionId: () => Promise<string>;
  fetchImpl?: typeof fetch;
}): Promise<(RpcResponse & { error?: string }) | null> {
  if (params.onValidateConfig && params.validateArgs.action !== 'reset') {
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
  const submissionId = params.validateArgs.submissionId ?? makeSubmissionId('cfg_val');
  const { submissionId: _unusedSubId, ...rpcArgs } = params.validateArgs;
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
      args: rpcArgs,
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
  isFinishedExample?: boolean;
  diag?: {
    severity: string;
    code: string;
    filePath: string;
    line: number;
    message: string;
  };
}): string {
  if (params.isFinishedExample && !params.diag) {
    return FINISHED_EXAMPLE_ASK_TUTOR_PROMPT;
  }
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
  const [copyAnnouncement, setCopyAnnouncement] = useState('');
  const [validating, setValidating] = useState(false);
  const [rpcError, setRpcError] = useState<{
    kind: 'signed_out' | 'no_answer' | 'server_error';
    message: string;
  } | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [focusedLine, setFocusedLine] = useState<number | null>(null);
  const [selectedExampleLine, setSelectedExampleLine] = useState<number | null>(null);
  const [jumpRequest, setJumpRequest] = useState<{
    fileId: string;
    line: number;
    seq: number;
  } | null>(null);
  const [checkSeq, setCheckSeq] = useState(0);
  const [editorOverflowX, setEditorOverflowX] = useState(false);
  const [editorScrolledRightEnd, setEditorScrolledRightEnd] = useState(false);

  const cachedSessionIdRef = useRef<string>('');
  const prevActiveBeatIdRef = useRef<string | null | undefined>(callbacks.activeBeatId);
  const lastLearnerTabIdRef = useRef<string | null>(null);
  const lastAnnouncedCheckKeyRef = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLPreElement | null>(null);
  const diffSectionRef = useRef<HTMLElement | null>(null);
  const validateBtnRef = useRef<HTMLButtonElement | null>(null);
  const diffJustOpenedRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevActiveTabIdRef = useRef<string>('');
  const pendingFocusValidateRef = useRef<{ fromPointer: boolean } | null>(null);
  const [focusValidateTick, setFocusValidateTick] = useState(0);
  const pendingValidateRef = useRef<{
    submissionId: string;
    filesSnapshot: Record<string, string>;
    ambiguous: boolean;
  } | null>(null);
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

  const finishedExample = useMemo(
    () => parseFinishedExample(cfgState?.finishedExample),
    [cfgState?.finishedExample]
  );

  const exampleTabIcon = useMemo(
    () =>
      finishedExample
        ? getFileKindIcon(finishedExample.fileKind, finishedExample.filePath)
        : null,
    [finishedExample]
  );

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

  const hasAnyEditedFile = useMemo(
    () =>
      tabs.some(
        (tab) => (fileContents[tab.id] ?? tab.originalContent) !== tab.originalContent
      ),
    [tabs, fileContents]
  );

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
    const isValid = (id: string | null): id is string =>
      Boolean(
        id &&
          (tabs.some((t) => t.id === id) ||
            (finishedExample && id === FINISHED_EXAMPLE_TAB_ID))
      );
    if (isValid(overlayActive)) return overlayActive;
    if (isValid(stateActive)) return stateActive;
    if (finishedExample) return FINISHED_EXAMPLE_TAB_ID;
    return tabs[0]?.id ?? '';
  }, [
    overlay?.activeFileId,
    overlay?.activeTab,
    cfgState?.activeFileId,
    cfgState?.activeTab,
    cfgState?.activeFile,
    tabs,
    finishedExample,
  ]);

  const isFinishedExampleActive = Boolean(
    finishedExample && activeTabId === FINISHED_EXAMPLE_TAB_ID
  );

  const allTabIds = useMemo(
    () =>
      finishedExample
        ? [FINISHED_EXAMPLE_TAB_ID, ...tabs.map((t) => t.id)]
        : tabs.map((t) => t.id),
    [finishedExample, tabs]
  );

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null,
    [tabs, activeTabId]
  );

  useEffect(() => {
    if (!isFinishedExampleActive && activeTabId && tabs.some((t) => t.id === activeTabId)) {
      lastLearnerTabIdRef.current = activeTabId;
    } else if (
      !lastLearnerTabIdRef.current &&
      typeof cfgState?.lastLearnerTabId === 'string' &&
      tabs.some((t) => t.id === cfgState.lastLearnerTabId)
    ) {
      lastLearnerTabIdRef.current = cfgState.lastLearnerTabId;
    }
  }, [isFinishedExampleActive, activeTabId, tabs, cfgState?.lastLearnerTabId]);

  const activeCode = activeTab ? (fileContents[activeTab.id] ?? activeTab.originalContent) : '';
  const activeLines = useMemo(() => activeCode.split('\n'), [activeCode]);
  const isActiveFileModified = activeTab ? activeCode !== activeTab.originalContent : false;

  const notes =
    typeof overlay?.notes === 'string'
      ? overlay.notes
      : typeof cfgState?.notes === 'string'
        ? cfgState.notes
        : '';

  const rawLastValidation = isRecord(cfgState?.lastValidation)
    ? (cfgState.lastValidation as Record<string, unknown>)
    : null;
  const isValidationForDifferentBeat =
    typeof callbacks.activeBeatId === 'string' &&
    callbacks.activeBeatId.length > 0 &&
    typeof rawLastValidation?.beatId === 'string' &&
    rawLastValidation.beatId !== callbacks.activeBeatId;

  const lastValidation = isValidationForDifferentBeat ? null : rawLastValidation;
  const validationSummary =
    typeof lastValidation?.summary === 'string' ? lastValidation.summary : null;
  const validationValid =
    typeof lastValidation?.valid === 'boolean'
      ? lastValidation.valid
      : typeof lastValidation?.passed === 'boolean'
        ? lastValidation.passed
        : null;

  // Diagnostics & highlighted lines (only this Step's problems belong in diagnostics & counts)
  const diagnostics = useMemo<NormalizedDiagnostic[]>(() => {
    if (isValidationForDifferentBeat || !Array.isArray(cfgState?.diagnostics)) return [];
    const fallbackId = activeTab?.id ?? 'file';
    const fallbackPath = activeTab?.filePath ?? fallbackId;
    return cfgState.diagnostics
      .map((item) => normalizeDiagnosticItem(item, fallbackId, fallbackPath))
      .filter((d): d is NormalizedDiagnostic => d !== null);
  }, [isValidationForDifferentBeat, cfgState?.diagnostics, activeTab?.id, activeTab?.filePath]);

  const otherStepDiagnostics = useMemo<NormalizedDiagnostic[]>(() => {
    if (isValidationForDifferentBeat) return [];
    const rawOther = Array.isArray(cfgState?.otherStepDiagnostics)
      ? cfgState.otherStepDiagnostics
      : Array.isArray(lastValidation?.otherStepDiagnostics)
        ? lastValidation.otherStepDiagnostics
        : [];
    const fallbackId = activeTab?.id ?? 'file';
    const fallbackPath = activeTab?.filePath ?? fallbackId;
    return rawOther
      .map((item) => normalizeDiagnosticItem(item, fallbackId, fallbackPath))
      .filter((d): d is NormalizedDiagnostic => d !== null);
  }, [
    isValidationForDifferentBeat,
    cfgState?.otherStepDiagnostics,
    lastValidation?.otherStepDiagnostics,
    activeTab?.id,
    activeTab?.filePath,
  ]);

  const hasValidationResult = Boolean(
    validationSummary || diagnostics.length > 0 || otherStepDiagnostics.length > 0
  );

  const checkedFiles = isRecord(lastValidation?.checkedFiles)
    ? (lastValidation.checkedFiles as Record<string, unknown>)
    : null;

  const filesDifferFromChecked = useMemo(() => {
    if (!checkedFiles) return false;
    for (const tab of tabs) {
      const checked = checkedFiles[tab.id];
      if (
        typeof checked === 'string' &&
        (fileContents[tab.id] ?? tab.originalContent) !== checked
      ) {
        return true;
      }
    }
    return false;
  }, [checkedFiles, tabs, fileContents]);

  const isCheckAgain =
    hasValidationResult && (cfgState?.validationStale === true || filesDifferFromChecked);

  const activeLineSeverityMap = useMemo(() => {
    const map = new Map<number, 'error' | 'warning' | 'info'>();
    if (!activeTab || isCheckAgain || isValidationForDifferentBeat) return map;
    const setSeverity = (line: number, severity: 'error' | 'warning' | 'info') => {
      const current = map.get(line);
      if (!current || SEVERITY_PRIORITY[severity] > SEVERITY_PRIORITY[current]) {
        map.set(line, severity);
      }
    };
    const hl = cfgState?.highlightLines;
    if (Array.isArray(hl)) {
      for (const n of hl) {
        if (typeof n === 'number' && n >= 1) setSeverity(Math.floor(n), 'info');
      }
    } else if (isRecord(hl) && Array.isArray(hl[activeTab.id])) {
      for (const n of hl[activeTab.id] as unknown[]) {
        if (typeof n === 'number' && n >= 1) setSeverity(Math.floor(n), 'info');
      }
    }
    for (const d of diagnostics) {
      if (d.fileId === activeTab.id) {
        setSeverity(d.line, d.severity);
      }
    }
    return map;
  }, [cfgState?.highlightLines, activeTab, diagnostics, isCheckAgain, isValidationForDifferentBeat]);

  const activeFileMeta = useMemo(
    () => (activeTab ? getFileKindMeta(activeTab.format, activeTab.filePath) : null),
    [activeTab]
  );

  const inFrontmatter = useMemo<boolean[]>(
    () => computeFrontmatterFlags(activeLines, activeFileMeta?.language ?? 'json'),
    [activeLines, activeFileMeta?.language]
  );

  const activeFileIcon = useMemo(
    () => (activeTab ? getFileKindIcon(activeTab.format, activeTab.filePath) : null),
    [activeTab]
  );

  const parsedDiff = useMemo(
    () =>
      isValidationForDifferentBeat
        ? { structured: [], rawText: null }
        : normalizeFileDiffList(cfgState?.referenceDiff),
    [isValidationForDifferentBeat, cfgState?.referenceDiff]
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

  const updateEditorOverflow = useCallback(() => {
    const el = textareaRef.current;
    if (!el) {
      setEditorOverflowX(false);
      setEditorScrolledRightEnd(false);
      return;
    }
    const hasOverflow = el.scrollWidth - el.clientWidth > 2;
    const atRightEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    setEditorOverflowX(hasOverflow);
    setEditorScrolledRightEnd(atRightEnd);
  }, []);

  // Restore editor scroll position across file tab switches, surface updates, and page reloads
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (isFinishedExampleActive || !activeTab || !el) return;
    const saved = editorScrollMapRef.current.get(activeTab.id);
    const targetScroll =
      saved?.scrollTop ?? readEditorScrollStorage(surfaceId, activeTab.id) ?? 0;
    const tabChanged = prevActiveTabIdRef.current !== activeTab.id;
    prevActiveTabIdRef.current = activeTab.id;
    if (tabChanged || (targetScroll > 0 && el.scrollTop === 0)) {
      el.scrollTop = targetScroll;
      const clampedScrollTop = el.scrollTop;
      if (gutterRef.current) {
        gutterRef.current.scrollTop = clampedScrollTop;
      }
      if (backdropRef.current) {
        backdropRef.current.scrollTop = clampedScrollTop;
        backdropRef.current.scrollLeft = el.scrollLeft;
      }
    }
    updateEditorOverflow();
  }, [surfaceId, isFinishedExampleActive, activeTab?.id, activeCode, cfgState, updateEditorOverflow]);

  // Move caret synchronously to the start of the clicked diagnostic's exact line (same-tab or cross-tab)
  useLayoutEffect(() => {
    if (!jumpRequest || !activeTab || activeTab.id !== jumpRequest.fileId) return;
    const el = textareaRef.current;
    if (!el) return;
    const offset = getLineStartOffset(activeCode, jumpRequest.line);
    const targetLineHeight = 24;
    const targetScroll = Math.max(0, (jumpRequest.line - 3) * targetLineHeight);
    el.focus({ preventScroll: true });
    el.setSelectionRange(offset, offset);
    el.scrollTop = targetScroll;
    el.scrollLeft = 0;
    const clampedScrollTop = el.scrollTop;
    if (gutterRef.current) {
      gutterRef.current.scrollTop = clampedScrollTop;
    }
    if (backdropRef.current) {
      backdropRef.current.scrollTop = clampedScrollTop;
      backdropRef.current.scrollLeft = el.scrollLeft;
    }
    editorScrollMapRef.current.set(activeTab.id, {
      scrollTop: clampedScrollTop,
      selectionStart: offset,
      selectionEnd: offset,
    });
    writeEditorScrollStorage(surfaceId, activeTab.id, clampedScrollTop);
    setJumpRequest(null);
  }, [jumpRequest, activeTab, activeCode, surfaceId]);

  useEffect(() => {
    if (!hasAnyDiff) {
      setShowDiff(false);
    }
  }, [hasAnyDiff]);

  useEffect(() => {
    const el = textareaRef.current;
    if (isFinishedExampleActive || !el) return;
    updateEditorOverflow();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => updateEditorOverflow());
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateEditorOverflow);
    return () => window.removeEventListener('resize', updateEditorOverflow);
  }, [isFinishedExampleActive, activeTab?.id, updateEditorOverflow]);

  useEffect(() => {
    if (showDiff && diffJustOpenedRef.current) {
      diffJustOpenedRef.current = false;
      diffSectionRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }
  }, [showDiff]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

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
    if (!isFinishedExampleActive && activeTab && textareaRef.current) {
      const snapshot = {
        scrollTop: textareaRef.current.scrollTop,
        selectionStart: textareaRef.current.selectionStart ?? 0,
        selectionEnd: textareaRef.current.selectionEnd ?? 0,
      };
      editorScrollMapRef.current.set(activeTab.id, snapshot);
      writeEditorScrollStorage(surfaceId, activeTab.id, snapshot.scrollTop);
    }
    setFocusedLine(null);
    if (nextTabId !== FINISHED_EXAMPLE_TAB_ID && tabs.some((t) => t.id === nextTabId)) {
      lastLearnerTabIdRef.current = nextTabId;
      if (finishedExample) {
        context.dataContext.dataModel.set(`${statePath}/lastLearnerTabId`, nextTabId);
      }
    }
    context.dataContext.dataModel.set(`${statePath}/activeTab`, nextTabId);
    context.dataContext.dataModel.set(`${statePath}/activeFile`, nextTabId);
    context.dataContext.dataModel.set(`${statePath}/activeFileId`, nextTabId);
    callbacks.onDraftChange(surfaceId, {
      activeTab: nextTabId,
      activeFileId: nextTabId,
    });
  };

  const handleTabListKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    currentIndex: number
  ) => {
    if (allTabIds.length < 2) return;
    let targetIdx: number | null = null;
    if (e.key === 'ArrowRight') {
      targetIdx = (currentIndex + 1) % allTabIds.length;
    } else if (e.key === 'ArrowLeft') {
      targetIdx = (currentIndex - 1 + allTabIds.length) % allTabIds.length;
    } else if (e.key === 'Home') {
      targetIdx = 0;
    } else if (e.key === 'End') {
      targetIdx = allTabIds.length - 1;
    }
    if (targetIdx !== null) {
      e.preventDefault();
      const nextId = allTabIds[targetIdx];
      if (nextId) {
        handleSelectTab(nextId);
        tabButtonRefs.current[nextId]?.focus();
      }
    }
  };

  const handleEditorChange = (nextContent: string) => {
    if (!activeTab) return;
    lastLearnerTabIdRef.current = activeTab.id;
    const updatedMap = {
      ...fileContents,
      [activeTab.id]: nextContent,
    };
    setFocusedLine(null);
    context.dataContext.dataModel.set(`${statePath}/draftFiles`, updatedMap);
    if (hasValidationResult) {
      context.dataContext.dataModel.set(`${statePath}/validationStale`, true);
      context.dataContext.dataModel.set(`${statePath}/highlightLines`, {});
    }
    callbacks.onDraftChange(surfaceId, {
      draftFiles: { [activeTab.id]: nextContent },
    });
  };

  // Keep focus on "Check my work" after Check my work or Reset settles (#151).
  useEffect(() => {
    const req = pendingFocusValidateRef.current;
    if (!req || validating) return;
    pendingFocusValidateRef.current = null;
    focusElementAfterAction(validateBtnRef.current, { fromPointer: req.fromPointer });
  }, [focusValidateTick, validating]);

  const handleResetActiveFile = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (!activeTab) return;
    const fromPointer = Boolean(e && e.detail > 0);
    const updatedMap = {
      ...fileContents,
      [activeTab.id]: activeTab.originalContent,
    };
    setShowDiff(false);
    setFocusedLine(null);
    setJumpRequest(null);
    setRpcError(null);
    setValidationAnnouncement('');
    lastAnnouncedCheckKeyRef.current = null;
    pendingValidateRef.current = null;

    context.dataContext.dataModel.set(`${statePath}/draftFiles`, updatedMap);
    context.dataContext.dataModel.set(`${statePath}/diagnostics`, []);
    context.dataContext.dataModel.set(`${statePath}/otherStepDiagnostics`, []);
    context.dataContext.dataModel.set(`${statePath}/highlightLines`, {});
    context.dataContext.dataModel.set(`${statePath}/referenceDiff`, null);
    context.dataContext.dataModel.set(`${statePath}/lastValidation`, null);
    context.dataContext.dataModel.set(`${statePath}/validationStale`, false);

    if (callbacks.onResetConfigFile) {
      try {
        await callbacks.onResetConfigFile(surfaceId, {
          files: updatedMap,
          activeFileId: activeTab.id,
          submissionId: makeSubmissionId('cfg_rst'),
        });
      } catch (err) {
        const normalized = normalizeLessonActionError(err);
        setRpcError({
          kind: normalized.kind,
          message:
            normalized.kind === 'no_answer' ? LESSON_NO_ANSWER_MESSAGE : normalized.message,
        });
      }
      pendingFocusValidateRef.current = { fromPointer };
      setFocusValidateTick((n) => n + 1);
      return;
    }

    callbacks.onDraftChange(surfaceId, {
      draftFiles: { [activeTab.id]: activeTab.originalContent },
    });
    pendingFocusValidateRef.current = { fromPointer };
    setFocusValidateTick((n) => n + 1);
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
    if (backdropRef.current) {
      backdropRef.current.scrollTop = el.scrollTop;
      backdropRef.current.scrollLeft = el.scrollLeft;
    }
    editorScrollMapRef.current.set(activeTab.id, {
      scrollTop: el.scrollTop,
      selectionStart: el.selectionStart ?? 0,
      selectionEnd: el.selectionEnd ?? 0,
    });
    writeEditorScrollStorage(surfaceId, activeTab.id, el.scrollTop);
    updateEditorOverflow();
  };

  const handleValidateConfig = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (validating || tabs.length === 0) return;
    const fromPointer = Boolean(e && e.detail > 0);
    setRpcError(null);
    setValidationAnnouncement('');
    setValidating(true);

    const existingPending = pendingValidateRef.current;
    const filesSnapshot = { ...fileContents };
    const sameFilesAsPending = Boolean(
      existingPending && canonicalDeepEqual(existingPending.filesSnapshot, filesSnapshot)
    );
    let submissionId =
      existingPending && sameFilesAsPending
        ? existingPending.submissionId
        : makeSubmissionId('cfg_val');

    try {
      // After a lost request/reply, ask the server for its state FIRST so a dropped reply
      // displays its saved result without running a second validation RPC.
      if (existingPending?.ambiguous && callbacks.onRefreshSurfaceState) {
        const freshSurface = await callbacks.onRefreshSurfaceState(surfaceId);
        const freshState = isRecord(freshSurface?.state) ? freshSurface.state : null;
        const freshLastVal = isRecord(freshState?.lastValidation)
          ? (freshState.lastValidation as Record<string, unknown>)
          : null;
        if (
          sameFilesAsPending &&
          freshLastVal &&
          freshLastVal.submissionId === existingPending.submissionId
        ) {
          const safeDiags = sanitizeForA2uiDataModel<ConfigDiagnostic[]>(
            Array.isArray(freshState?.diagnostics) ? freshState.diagnostics : []
          );
          const safeOtherDiags = sanitizeForA2uiDataModel<ConfigDiagnostic[]>(
            Array.isArray(freshState?.otherStepDiagnostics) ? freshState.otherStepDiagnostics : []
          );
          const safeDiff = sanitizeForA2uiDataModel<ConfigFileDiff[]>(
            Array.isArray(freshState?.referenceDiff) ? freshState.referenceDiff : []
          );
          const safeValidation = sanitizeForA2uiDataModel(freshLastVal);
          context.dataContext.dataModel.set(`${statePath}/diagnostics`, safeDiags);
          context.dataContext.dataModel.set(`${statePath}/otherStepDiagnostics`, safeOtherDiags);
          context.dataContext.dataModel.set(
            `${statePath}/highlightLines`,
            isRecord(freshState?.highlightLines) ? freshState.highlightLines : {}
          );
          context.dataContext.dataModel.set(`${statePath}/referenceDiff`, safeDiff);
          context.dataContext.dataModel.set(`${statePath}/lastValidation`, safeValidation);
          context.dataContext.dataModel.set(`${statePath}/validationStale`, false);
          pendingValidateRef.current = null;
          setCheckSeq((n) => n + 1);
          pendingFocusValidateRef.current = { fromPointer };
          setFocusValidateTick((n) => n + 1);
          return;
        }
        if (!sameFilesAsPending) {
          submissionId = makeSubmissionId('cfg_val');
        }
      }

      pendingValidateRef.current = {
        submissionId,
        filesSnapshot,
        ambiguous: false,
      };

      const validateArgs = {
        files: filesSnapshot,
        activeFileId: activeTab?.id ?? null,
        submissionId,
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
        const safeOtherDiags = sanitizeForA2uiDataModel<ConfigDiagnostic[]>(
          result.otherStepDiagnostics ?? []
        );
        const safeDiff = sanitizeForA2uiDataModel<ConfigFileDiff[]>(result.referenceDiff ?? []);
        const safeValidation = sanitizeForA2uiDataModel(result);

        context.dataContext.dataModel.set(`${statePath}/diagnostics`, safeDiags);
        context.dataContext.dataModel.set(`${statePath}/otherStepDiagnostics`, safeOtherDiags);
        context.dataContext.dataModel.set(`${statePath}/highlightLines`, result.highlightLines ?? {});
        context.dataContext.dataModel.set(`${statePath}/referenceDiff`, safeDiff);
        context.dataContext.dataModel.set(`${statePath}/lastValidation`, safeValidation);
        context.dataContext.dataModel.set(`${statePath}/validationStale`, false);
        setCheckSeq((n) => n + 1);
      }
      pendingValidateRef.current = null;
      pendingFocusValidateRef.current = { fromPointer };
      setFocusValidateTick((n) => n + 1);
    } catch (err) {
      const normalized = normalizeLessonActionError(err);
      if (normalized.kind === 'no_answer') {
        pendingValidateRef.current = {
          submissionId: existingPending?.ambiguous && sameFilesAsPending
            ? existingPending.submissionId
            : submissionId,
          filesSnapshot: existingPending?.ambiguous && sameFilesAsPending
            ? existingPending.filesSnapshot
            : filesSnapshot,
          ambiguous: true,
        };
        setRpcError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else if (normalized.kind === 'signed_out') {
        if (pendingValidateRef.current) pendingValidateRef.current.ambiguous = false;
        setRpcError({ kind: 'signed_out', message: normalized.message });
      } else {
        setRpcError({ kind: 'server_error', message: normalized.message });
      }
      pendingFocusValidateRef.current = { fromPointer };
      setFocusValidateTick((n) => n + 1);
    } finally {
      setValidating(false);
    }
  };

  const handleJumpToDiagnostic = (diag: NormalizedDiagnostic) => {
    const targetFileId =
      diag.fileId && tabs.some((t) => t.id === diag.fileId)
        ? diag.fileId
        : activeTab?.id ?? '';
    if (targetFileId && targetFileId !== activeTab?.id) {
      handleSelectTab(targetFileId);
    }
    setFocusedLine(diag.line);
    if (targetFileId) {
      setJumpRequest((prev) => ({
        fileId: targetFileId,
        line: diag.line,
        seq: (prev?.seq ?? 0) + 1,
      }));
    }
  };

  const handleAskTutor = (
    diag?: NormalizedDiagnostic,
    e?: React.MouseEvent<HTMLButtonElement>
  ) => {
    if (callbacks.isTutorStreaming) return;
    const buttonEl = e?.currentTarget ?? null;
    const fromPointer = Boolean(e && e.detail > 0);
    const askingAboutExample = Boolean(!diag && isFinishedExampleActive && finishedExample);
    const targetFile = askingAboutExample
      ? finishedExample!.filePath
      : (diag?.filePath ?? activeTab?.filePath ?? (hideHeader ? 'this configuration file' : title));
    const targetFormat = askingAboutExample
      ? finishedExample!.fileKind
      : (diag?.format ?? activeTab?.format ?? configFormat);
    const prompt = buildConfigAskTutorPrompt({
      title,
      hideHeader,
      targetFile,
      formatLabel: FORMAT_BADGES[targetFormat] ?? targetFormat,
      diagnosticCount: diagnostics.length,
      isFinishedExample: askingAboutExample,
      diag,
    });

    const ctxPayload: Record<string, unknown> = {
      surfaceId,
      title,
      activeFileId: askingAboutExample ? FINISHED_EXAMPLE_TAB_ID : (activeTab?.id ?? null),
      filePath: targetFile,
      format: targetFormat,
      ...(askingAboutExample ? { isFinishedExample: true } : {}),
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
    } else {
      callbacks.onTriggerCheckpoint({
        name: 'inspect_config_checkpoint',
        surfaceId,
        sourceComponentId: context.componentModel.id,
        submissionId: makeSubmissionId('cfg_ask'),
        context: { ...ctxPayload, prompt },
      });
    }
    focusElementAfterAction(buttonEl, { fromPointer });
  };

  const handleCopy = async () => {
    let didCopy = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(activeCode);
        didCopy = true;
      }
    } catch {
      // Fall through to execCommand fallback
    }
    if (!didCopy && typeof document !== 'undefined') {
      const prevFocused =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      try {
        const temp = document.createElement('textarea');
        temp.value = activeCode;
        temp.setAttribute('readonly', '');
        temp.style.position = 'fixed';
        temp.style.opacity = '0';
        temp.style.pointerEvents = 'none';
        document.body.appendChild(temp);
        temp.select();
        didCopy = document.execCommand('copy');
        document.body.removeChild(temp);
      } catch {
        didCopy = false;
      } finally {
        prevFocused?.focus();
      }
    }
    if (didCopy) {
      setCopied(true);
      setCopyAnnouncement(
        activeTab ? `Copied ${activeTab.filePath} to clipboard.` : 'Copied to clipboard.'
      );
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        setCopyAnnouncement('');
      }, 2000);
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
  const effectiveValidationSummary =
    validationSummary ??
    (diagnostics.length > 0
      ? `${errorCount} ${errorCount === 1 ? 'error' : 'errors'}, ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}`
      : null);
  const validationStamp =
    typeof lastValidation?.checkedAt === 'string'
      ? lastValidation.checkedAt
      : typeof lastValidation?.validatedAt === 'string'
        ? lastValidation.validatedAt
        : '';
  const diagnosticsSignature = useMemo(
    () => diagnostics.map((d) => `${d.fileId}:${d.line}:${d.severity}:${d.code}`).join('|'),
    [diagnostics]
  );
  const [validationAnnouncement, setValidationAnnouncement] = useState<string>(() =>
    isCheckAgain ? '' : (effectiveValidationSummary ?? '')
  );

  const stepSwitchStateRef = useRef({
    finishedExample,
    activeTabId,
    hasAnyEditedFile,
    tabs,
    persistedLastLearnerTabId:
      typeof cfgState?.lastLearnerTabId === 'string' ? cfgState.lastLearnerTabId : null,
    firstBeatId: callbacks.firstBeatIdBySurfaceId?.[surfaceId],
    beatOrder: callbacks.beatOrder,
    selectTab: handleSelectTab,
  });
  stepSwitchStateRef.current = {
    finishedExample,
    activeTabId,
    hasAnyEditedFile,
    tabs,
    persistedLastLearnerTabId:
      typeof cfgState?.lastLearnerTabId === 'string' ? cfgState.lastLearnerTabId : null,
    firstBeatId: callbacks.firstBeatIdBySurfaceId?.[surfaceId],
    beatOrder: callbacks.beatOrder,
    selectTab: handleSelectTab,
  };

  // Reset transient local UI state when switching Steps (and switch off Finished example on later Steps / after edits)
  useEffect(() => {
    if (prevActiveBeatIdRef.current === callbacks.activeBeatId) return;
    prevActiveBeatIdRef.current = callbacks.activeBeatId;
    setShowDiff(false);
    setFocusedLine(null);
    setSelectedExampleLine(null);
    setJumpRequest(null);
    setRpcError(null);
    setValidationAnnouncement('');
    lastAnnouncedCheckKeyRef.current = null;

    const latest = stepSwitchStateRef.current;
    if (latest.finishedExample && latest.activeTabId === FINISHED_EXAMPLE_TAB_ID) {
      const nextIdx =
        callbacks.activeBeatId && latest.beatOrder
          ? latest.beatOrder.indexOf(callbacks.activeBeatId)
          : -1;
      const firstIdx =
        latest.firstBeatId && latest.beatOrder
          ? latest.beatOrder.indexOf(latest.firstBeatId)
          : -1;
      const isLaterStep = nextIdx >= 0 && firstIdx >= 0 && nextIdx > firstIdx;
      if (isLaterStep || latest.hasAnyEditedFile) {
        const candidateLast =
          lastLearnerTabIdRef.current ?? latest.persistedLastLearnerTabId;
        const targetId =
          candidateLast && latest.tabs.some((t) => t.id === candidateLast)
            ? candidateLast
            : latest.tabs[0]?.id ?? '';
        if (targetId) {
          latest.selectTab(targetId);
        }
      }
    }
  }, [callbacks.activeBeatId]);

  useEffect(() => {
    if (!hasValidationResult) {
      setValidationAnnouncement('');
      lastAnnouncedCheckKeyRef.current = null;
      return;
    }
    if (validating || rpcError || isCheckAgain) return;
    if (effectiveValidationSummary) {
      const key = `${checkSeq}|${validationStamp}|${effectiveValidationSummary}|${diagnosticsSignature}`;
      if (lastAnnouncedCheckKeyRef.current === key) return;
      lastAnnouncedCheckKeyRef.current = key;
      setValidationAnnouncement((prev) =>
        prev === effectiveValidationSummary
          ? `${effectiveValidationSummary}\u200B`
          : effectiveValidationSummary
      );
    }
  }, [
    hasValidationResult,
    validating,
    rpcError,
    isCheckAgain,
    effectiveValidationSummary,
    checkSeq,
    validationStamp,
    diagnosticsSignature,
  ]);

  const otherStepNumbers = useMemo(() => {
    const fromItems = Array.from(
      new Set(
        otherStepDiagnostics
          .map((d) => d.stepNumber)
          .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1)
      )
    ).sort((a, b) => a - b);
    if (fromItems.length > 0) return fromItems;
    if (Array.isArray(lastValidation?.otherStepNumbers)) {
      return (lastValidation.otherStepNumbers as unknown[])
        .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1)
        .sort((a, b) => a - b);
    }
    return [];
  }, [otherStepDiagnostics, lastValidation?.otherStepNumbers]);

  const otherStepsDisclosureLabel = useMemo(() => {
    const count = otherStepDiagnostics.length;
    if (count === 0) return '';
    const stepsPhrase = formatStepNumbersList(otherStepNumbers);
    const word = count === 1 ? 'thing' : 'things';
    return stepsPhrase ? `${count} ${word} left for ${stepsPhrase}` : `${count} ${word} left for another Step`;
  }, [otherStepDiagnostics.length, otherStepNumbers]);

  return (
    <div
      className="min-w-0 space-y-5"
      data-testid="config-inspector-widget"
      data-surface-id={surfaceId}
      {...(hideHeader ? { role: 'region', 'aria-label': 'Configuration files' } : {})}
    >
      {/* Persistent polite live regions for validation summaries & copy confirmation */}
      <div
        role="status"
        aria-live="polite"
        data-testid="config-validation-live"
        className="sr-only"
      >
        {validationAnnouncement}
      </div>
      <div
        role="status"
        aria-live="polite"
        data-testid="config-copy-live"
        className="sr-only"
      >
        {copyAnnouncement}
      </div>
      {/* Header */}
      {!hideHeader && (
        <div className="min-w-0 max-w-[68ch] break-words">
          <h3 className="text-lead leading-snug font-medium text-ink">
            <InlineText text={title} />
          </h3>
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
            {finishedExample && exampleTabIcon && (
              <button
                key={FINISHED_EXAMPLE_TAB_ID}
                ref={(el) => {
                  tabButtonRefs.current[FINISHED_EXAMPLE_TAB_ID] = el;
                }}
                id={`${surfaceId}-tab-${FINISHED_EXAMPLE_TAB_ID}`}
                type="button"
                role="tab"
                aria-selected={isFinishedExampleActive}
                aria-controls={`${surfaceId}-panel-${FINISHED_EXAMPLE_TAB_ID}`}
                tabIndex={isFinishedExampleActive ? 0 : -1}
                data-testid={`config-file-tab-${FINISHED_EXAMPLE_TAB_ID}`}
                data-format={finishedExample.fileKind}
                onClick={() => handleSelectTab(FINISHED_EXAMPLE_TAB_ID)}
                onKeyDown={(e) => handleTabListKeyDown(e, 0)}
                className="tab inline-flex max-w-full min-w-0 items-center gap-2 -outline-offset-2"
              >
                <exampleTabIcon.Icon
                  className={`size-3.5 shrink-0 ${exampleTabIcon.colorClass}`}
                  aria-hidden="true"
                />
                <span className="truncate text-ui leading-[1.4]">Finished example</span>
              </button>
            )}
            {tabs.map((tab, tabIdx) => {
              const isSelected = !isFinishedExampleActive && activeTab?.id === tab.id;
              const tabDiags = diagnostics.filter((d) => d.fileId === tab.id);
              const tabErrors = tabDiags.filter((d) => d.severity === 'error').length;
              const tabWarnings = tabDiags.filter((d) => d.severity === 'warning').length;
              const tabDirty = (fileContents[tab.id] ?? tab.originalContent) !== tab.originalContent;
              const tabMeta = getFileKindMeta(tab.format, tab.filePath);
              const { Icon: TabIcon, colorClass: tabIconColor } = getFileKindIcon(
                tab.format,
                tab.filePath
              );
              const hasTabDiff =
                showDiff && activeStructuredDiff?.fileId === tab.id;
              const tabDomId = `${surfaceId}-tab-${tab.id}`;
              const panelDomId = `${surfaceId}-panel-${tab.id}`;
              const listIndex = finishedExample ? tabIdx + 1 : tabIdx;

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
                  onKeyDown={(e) => handleTabListKeyDown(e, listIndex)}
                  className="tab inline-flex max-w-full min-w-0 items-center gap-2 -outline-offset-2"
                >
                  <TabIcon className={`size-3.5 shrink-0 ${tabIconColor}`} aria-hidden="true" />
                  <span className="truncate font-mono text-[0.875rem]">{tab.label}</span>
                  <span
                    className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-note leading-none font-medium ${tabMeta.badgeClass}`}
                  >
                    {tabMeta.scopeLabel}
                  </span>
                  {tabErrors > 0 && (
                    <>
                      <span
                        aria-hidden="true"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-bad/40 bg-bad/15 px-1.5 py-0.5 text-note leading-none font-semibold text-bad tabular-nums"
                      >
                        <span className="size-1.5 rounded-full bg-bad" />
                        {tabErrors}
                      </span>
                      <span className="sr-only">
                        {`, ${tabErrors} ${tabErrors === 1 ? 'error' : 'errors'}`}
                      </span>
                    </>
                  )}
                  {tabWarnings > 0 && (
                    <>
                      <span
                        aria-hidden="true"
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warn/40 bg-warn/15 px-1.5 py-0.5 text-note leading-none font-semibold text-warn tabular-nums"
                      >
                        <span className="size-1.5 rounded-full bg-warn" />
                        {tabWarnings}
                      </span>
                      <span className="sr-only">
                        {`, ${tabWarnings} ${tabWarnings === 1 ? 'warning' : 'warnings'}`}
                      </span>
                    </>
                  )}
                  {tabErrors === 0 && tabWarnings === 0 && tabDirty && (
                    <>
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-accent"
                      />
                      <span className="sr-only">, edited</span>
                    </>
                  )}
                  {hasTabDiff && (
                    <span className="sr-only">(reference diff open)</span>
                  )}
                </button>
              );
            })}
          </div>

          {isFinishedExampleActive && finishedExample ? (
            <FinishedExamplePanel
              surfaceId={surfaceId}
              finishedExample={finishedExample}
              selectedLine={selectedExampleLine}
              onSelectLine={setSelectedExampleLine}
              isTutorStreaming={callbacks.isTutorStreaming}
              onAskTutor={(e) => handleAskTutor(undefined, e)}
            />
          ) : (
            <>
              {activeTab?.summary && (
                <p className="max-w-[68ch] text-ui break-words text-ink-muted">
                  <InlineText text={activeTab.summary} />
                </p>
              )}

              {/* Editor Toolbar */}
              {activeTab && activeFileMeta && activeFileIcon && (
            <div
              role="tabpanel"
              id={`${surfaceId}-panel-${activeTab.id}`}
              aria-labelledby={`${surfaceId}-tab-${activeTab.id}`}
              className="panel overflow-hidden"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised px-3.5 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <activeFileIcon.Icon
                    className={`size-3.5 shrink-0 ${activeFileIcon.colorClass}`}
                    aria-hidden="true"
                  />
                  <span
                    data-testid="config-active-file-path"
                    className="truncate font-mono text-note text-ink"
                  >
                    {activeTab.filePath}
                  </span>
                  <span
                    data-testid="config-active-file-language"
                    className="inline-flex shrink-0 items-center rounded border border-line bg-surface px-1.5 py-0.5 text-note leading-none font-medium text-ink-muted"
                  >
                    {LANGUAGE_LABELS[activeFileMeta.language]}
                  </span>
                  {isActiveFileModified && (
                    <span
                      data-testid="config-active-file-edited"
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-note leading-none font-medium text-accent"
                    >
                      <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
                      Edited
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <div
                    role="group"
                    data-testid="config-editor-legend"
                    aria-label="Editor gutter legend"
                    className="flex flex-wrap items-center gap-2.5 text-note text-ink-faint"
                  >
                    <span className="inline-flex items-center gap-1">
                      <span aria-hidden="true" className="size-2 rounded-full bg-bad" />
                      Error
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span aria-hidden="true" className="size-2 rounded-full bg-warn" />
                      Warning
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
                      Focus
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {isActiveFileModified && (
                      <button
                        type="button"
                        onClick={(e) => void handleResetActiveFile(e)}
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
                      data-testid="config-copy-file"
                      className={`btn-quiet inline-flex items-center gap-1 text-note ${copied ? 'text-ok' : ''}`}
                    >
                      {copied ? (
                        <Check className="size-3.5 text-ok" aria-hidden="true" />
                      ) : (
                        <Copy className="size-3.5" aria-hidden="true" />
                      )}
                      <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Line-numbered Scrollable Code Editor with Scroll-Synced Syntax Backdrop */}
              <div
                className="relative flex h-72 rounded-b-[inherit] border border-transparent bg-canvas transition-[border-color,box-shadow] focus-within:border-accent/70 focus-within:ring-2 focus-within:ring-inset focus-within:ring-accent"
                data-code-block="true"
              >
                <div
                  ref={gutterRef}
                  aria-hidden="true"
                  data-testid="config-editor-gutter"
                  className="h-full w-8 shrink-0 select-none overflow-hidden border-r border-line bg-surface py-3 font-mono text-[0.75rem] leading-6 text-ink-faint tabular-nums sm:w-11 sm:text-note sm:leading-6"
                >
                  {activeLines.map((_, idx) => {
                    const lineNum = idx + 1;
                    const sev = activeLineSeverityMap.get(lineNum);
                    const isFocused = focusedLine === lineNum;
                    const isHighlighted = Boolean(sev) || isFocused;
                    const sevClass =
                      sev === 'error'
                        ? 'bg-bad/25 text-bad font-semibold'
                        : sev === 'warning'
                          ? 'bg-warn/25 text-warn font-semibold'
                          : sev === 'info'
                            ? 'bg-role-user/25 text-role-user font-semibold'
                            : isFocused
                              ? 'bg-accent/15 text-accent font-semibold'
                              : '';
                    return (
                      <div
                        key={lineNum}
                        data-line={lineNum}
                        data-highlighted={isHighlighted ? 'true' : undefined}
                        data-severity={sev}
                        className={`h-6 pr-1.5 text-right sm:pr-2 ${sevClass} ${
                          isFocused ? 'ring-1 ring-inset ring-accent' : ''
                        }`}
                      >
                        {lineNum}
                      </div>
                    );
                  })}
                </div>

                <div className="relative h-full min-w-0 flex-1 overflow-hidden">
                  <pre
                    ref={backdropRef}
                    aria-hidden="true"
                    data-testid="config-editor-backdrop"
                    style={{ tabSize: 2 }}
                    className="pointer-events-none absolute inset-0 m-0 h-full overflow-hidden bg-transparent py-3 font-mono text-[0.75rem] leading-6 whitespace-pre text-ink sm:text-note sm:leading-6"
                  >
                    <div className="min-w-full w-max">
                      {activeLines.map((line, idx) => {
                        const lineNum = idx + 1;
                        const sev = activeLineSeverityMap.get(lineNum);
                        const isFocused = focusedLine === lineNum;
                        const rowTint =
                          sev === 'error'
                            ? 'bg-bad/[0.11]'
                            : sev === 'warning'
                              ? 'bg-warn/[0.10]'
                              : sev === 'info'
                                ? 'bg-role-user/[0.09]'
                                : isFocused
                                  ? 'bg-accent/[0.09]'
                                  : '';
                        return (
                          <div key={lineNum} className={`h-6 px-2 sm:px-3 ${rowTint}`}>
                            {highlightCodeLine(line, activeFileMeta.language, inFrontmatter[idx])}
                          </div>
                        );
                      })}
                    </div>
                  </pre>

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
                    wrap="off"
                    value={activeCode}
                    onChange={(e) => handleEditorChange(e.target.value)}
                    onScroll={handleEditorScroll}
                    style={{ tabSize: 2 }}
                    className="relative z-10 block h-full w-full resize-none overflow-auto border-0 bg-transparent px-2 py-3 font-mono text-[0.75rem] leading-6 whitespace-pre text-transparent caret-ink selection:bg-accent/25 -outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60 sm:px-3 sm:text-note sm:leading-6"
                  />

                  {editorOverflowX && !editorScrolledRightEnd && (
                    <>
                      <div
                        aria-hidden="true"
                        data-testid="config-editor-overflow-fade"
                        className="pointer-events-none absolute inset-y-0 right-0 z-20 w-8 bg-gradient-to-l from-canvas via-canvas/75 to-transparent sm:w-6"
                      />
                      <span
                        aria-hidden="true"
                        data-testid="config-editor-scroll-hint"
                        className="pointer-events-none absolute right-2 bottom-2 z-20 inline-flex items-center rounded-md border border-line bg-surface/90 px-1.5 py-0.5 text-[0.6875rem] leading-none font-medium text-ink-muted shadow-sm backdrop-blur-xs sm:hidden"
                      >
                        Scroll →
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Action Row: Check my work + quiet actions */}
          <div className="action-row">
            <button
              ref={validateBtnRef}
              type="button"
              disabled={validating || tabs.length === 0}
              onClick={(e) => void handleValidateConfig(e)}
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
                onClick={() => {
                  setShowDiff((prev) => {
                    const next = !prev;
                    if (next) diffJustOpenedRef.current = true;
                    return next;
                  });
                }}
                data-testid="config-inspector-diff-toggle"
                className="btn-quiet inline-flex items-center gap-2"
              >
                <FileDiff className="size-4" aria-hidden="true" />
                {showDiff ? 'Hide reference diff' : 'Reference diff'}
              </button>
            )}

            <button
              type="button"
              aria-disabled={callbacks.isTutorStreaming || undefined}
              onClick={(e) => handleAskTutor(undefined, e)}
              data-testid="config-inspector-ask-tutor"
              className={`btn-quiet inline-flex items-center gap-2 ${ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS}`}
            >
              <MessageSquare className="size-4" aria-hidden="true" />
              Ask Tutor about this file
            </button>
          </div>
            </>
          )}
        </div>
      ) : (
        <p className="text-ui text-ink-muted">
          There is no configuration loaded yet. Ask the Tutor to open one.
        </p>
      )}

      {!isFinishedExampleActive && rpcError && (
        <WidgetError signedOut={rpcError.kind === 'signed_out'} testId="config-rpc-error">
          {rpcError.message}
        </WidgetError>
      )}

      {/* Validation Status Summary & Line-Indexed Diagnostics */}
      {!isFinishedExampleActive && hasValidationResult && (
        <section
          aria-label="Configuration validation results"
          data-testid="config-inspector-diagnostics"
          className="panel overflow-hidden divide-y divide-line"
        >
          <div
            className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3 ${
              isCheckAgain
                ? ''
                : validationValid === true && errorCount === 0 && warningCount === 0
                  ? 'bg-ok/[0.06]'
                  : errorCount > 0
                    ? 'bg-bad/[0.06]'
                    : 'bg-warn/[0.06]'
            }`}
          >
            <div className="flex items-center gap-2 text-ui">
              {!isCheckAgain &&
                (validationValid === true && errorCount === 0 && warningCount === 0 ? (
                  <CheckCircle2 className="size-4 shrink-0 text-ok" aria-hidden="true" />
                ) : errorCount > 0 ? (
                  <AlertCircle className="size-4 shrink-0 text-bad" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="size-4 shrink-0 text-warn" aria-hidden="true" />
                ))}
              <span
                data-testid="config-validation-summary"
                className={
                  isCheckAgain
                    ? 'font-medium text-ink-faint'
                    : validationValid === true && errorCount === 0 && warningCount === 0
                      ? 'font-medium text-ok'
                      : errorCount > 0
                        ? 'font-medium text-bad'
                        : 'font-medium text-warn'
                }
              >
                {isCheckAgain
                  ? 'Check again'
                  : (validationSummary ??
                    `${errorCount} ${errorCount === 1 ? 'error' : 'errors'}, ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}`)}
              </span>
            </div>
            {(errorCount > 0 || warningCount > 0) && (
              <div className="flex items-center gap-1.5 text-note tabular-nums">
                {errorCount > 0 && (
                  <span className={`inline-flex items-center rounded border px-1.5 py-0.5 leading-none font-semibold ${SEVERITY_META.error.badgeClass}`}>
                    {errorCount} {errorCount === 1 ? 'error' : 'errors'}
                  </span>
                )}
                {warningCount > 0 && (
                  <span className={`inline-flex items-center rounded border px-1.5 py-0.5 leading-none font-semibold ${SEVERITY_META.warning.badgeClass}`}>
                    {warningCount} {warningCount === 1 ? 'warning' : 'warnings'}
                  </span>
                )}
              </div>
            )}
          </div>

          {diagnostics.length > 0 && (
            <ul className="divide-y divide-line">
              {diagnostics.map((diag, idx) => {
                const sevMeta = SEVERITY_META[diag.severity];
                return (
                  <li
                    key={`${diag.fileId}-${diag.line}-${diag.code}-${idx}`}
                    data-testid={`config-diagnostic-${idx}`}
                    data-code={diag.code}
                    data-severity={diag.severity}
                    data-line={diag.line}
                    className={`flex flex-col gap-2.5 border-l-[3px] px-4 py-3 text-ui sm:flex-row sm:items-start sm:justify-between ${sevMeta.borderClass}`}
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-note leading-none font-semibold ${sevMeta.badgeClass}`}
                        >
                          {diag.severity === 'error' ? (
                            <AlertCircle className="size-3 shrink-0" aria-hidden="true" />
                          ) : diag.severity === 'warning' ? (
                            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                          ) : (
                            <Info className="size-3 shrink-0" aria-hidden="true" />
                          )}
                          {sevMeta.label}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleJumpToDiagnostic(diag)}
                          className="inline-flex max-w-full items-center gap-1.5 rounded border border-code-line bg-code-bg px-2 py-0.5 font-mono text-note text-code-ink transition-colors hover:border-accent/50 hover:text-accent"
                        >
                          <span className="truncate">{diag.filePath}</span>
                          <span aria-hidden="true" className="text-ink-faint">
                            ·
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums">
                            Line {diag.line}
                          </span>
                        </button>
                      </div>
                      <p className="text-ui break-words text-ink">
                        <InlineText text={diag.message} />
                      </p>
                      {diag.suggestion && (
                        <div className="rounded-md border border-ok/25 bg-ok/[0.06] px-2.5 py-1.5 text-note break-words text-ink-muted">
                          <span className="font-semibold text-ok">How to fix:</span>{' '}
                          <InlineText text={diag.suggestion} />
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      aria-disabled={callbacks.isTutorStreaming || undefined}
                      onClick={(e) => handleAskTutor(diag, e)}
                      data-testid={`ask-tutor-diagnostic-${idx}`}
                      className={`btn-quiet inline-flex shrink-0 items-center gap-1.5 self-start text-note text-accent ${ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS}`}
                    >
                      <MessageSquare className="size-3.5" aria-hidden="true" />
                      Ask Tutor
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {otherStepDiagnostics.length > 0 && (
            <details
              data-testid="config-other-steps-details"
              className="group px-4 py-2"
            >
              <summary
                data-testid="config-other-steps-summary"
                className="flex items-center justify-between gap-2 py-1 text-note text-ink-faint select-none list-none hover:text-ink sm:py-0.5 [&::-webkit-details-marker]:hidden"
              >
                <span>{otherStepsDisclosureLabel}</span>
                <ChevronDown
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                />
              </summary>
              <ul
                aria-label={otherStepsDisclosureLabel}
                data-testid="config-other-steps-list"
                className="mt-2 divide-y divide-line/70 pb-1 text-note"
              >
                {otherStepDiagnostics.map((diag, idx) => (
                  <li
                    key={`${diag.fileId}-${diag.line}-${diag.code}-${idx}`}
                    data-testid={`config-other-step-diagnostic-${idx}`}
                    data-line={diag.line}
                    data-step={diag.stepNumber}
                    className="py-2 first:pt-1 last:pb-0"
                  >
                    <div className="font-mono text-note text-ink-faint">
                      <span>{diag.filePath}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="tabular-nums">Line {diag.line}</span>
                    </div>
                    <p className="mt-0.5 break-words text-ui text-ink-muted">
                      <InlineText text={diag.message} />
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {/* Toggleable Reference Diff Panel */}
      {!isFinishedExampleActive && showDiff && hasAnyDiff && (
        <section
          ref={diffSectionRef}
          aria-label="Reference diff"
          data-testid="config-inspector-reference-diff"
          className="panel overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised px-4 py-2.5 text-note">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <FileDiff className="size-4 shrink-0 text-accent" aria-hidden="true" />
              <span className="font-medium text-ink">Reference diff</span>
              {(activeStructuredDiff?.filePath ?? activeTab?.filePath) && (
                <code className="truncate rounded border border-code-line bg-code-bg px-1.5 py-0.5 font-mono text-[0.78rem] text-code-ink">
                  {activeStructuredDiff?.filePath ?? activeTab?.filePath}
                </code>
              )}
              {activeStructuredDiff && activeTab && activeStructuredDiff.fileId !== activeTab.id && (
                <span className="text-[0.75rem] text-ink-faint">
                  (no reference diff for {activeTab.label})
                </span>
              )}
            </div>
            {activeStructuredDiff && (
              <span className="shrink-0 tabular-nums text-ink-faint">
                {activeStructuredDiff.hasChanges ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="rounded border border-ok/35 bg-ok/12 px-1.5 py-0.5 text-note leading-none font-semibold text-ok">
                      +{activeStructuredDiff.addedCount}
                    </span>
                    <span className="rounded border border-bad/40 bg-bad/12 px-1.5 py-0.5 text-note leading-none font-semibold text-bad">
                      -{activeStructuredDiff.removedCount}
                    </span>
                  </span>
                ) : (
                  <span className="rounded border border-ok/35 bg-ok/12 px-1.5 py-0.5 text-note leading-none font-semibold text-ok">
                    Matches reference
                  </span>
                )}
              </span>
            )}
          </div>

          {activeStructuredDiff && activeStructuredDiff.hunks.length > 0 ? (
            <div
              data-code-block="true"
              className="max-h-72 overflow-auto bg-canvas py-2 font-mono text-note leading-6"
            >
              <div className="min-w-full w-max">
                {activeStructuredDiff.hunks.map((hunk, i) => (
                  <div
                    key={i}
                    data-diff-type={hunk.type}
                    className={`flex gap-3 px-3 whitespace-pre ${
                      hunk.type === 'added'
                        ? 'bg-ok/[0.09] text-ok'
                        : hunk.type === 'removed'
                          ? 'bg-bad/[0.09] text-bad'
                          : 'text-ink-muted'
                    }`}
                  >
                    <span className="w-6 shrink-0 select-none text-right text-ink-faint tabular-nums">
                      {hunk.oldLineNumber ?? ''}
                    </span>
                    <span className="w-6 shrink-0 select-none text-right text-ink-faint tabular-nums">
                      {hunk.newLineNumber ?? ''}
                    </span>
                    <span className="w-3 shrink-0 select-none font-semibold">
                      {hunk.type === 'added' ? '+' : hunk.type === 'removed' ? '-' : ' '}
                    </span>
                    <span className="min-w-0 flex-1">{hunk.line}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : parsedDiff.rawText ? (
            <div
              data-code-block="true"
              className="max-h-64 overflow-auto bg-canvas py-2 font-mono text-note leading-6"
            >
              <div className="min-w-full w-max">
                {parsedDiff.rawText.split('\n').map((line, i) => {
                  const isAdded = line.startsWith('+') && !line.startsWith('+++');
                  const isRemoved = line.startsWith('-') && !line.startsWith('---');
                  return (
                    <div
                      key={i}
                      className={`px-4 whitespace-pre ${
                        isAdded
                          ? 'bg-ok/[0.09] text-ok'
                          : isRemoved
                            ? 'bg-bad/[0.09] text-bad'
                            : 'text-ink-muted'
                      }`}
                    >
                      {line || ' '}
                    </div>
                  );
                })}
              </div>
            </div>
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
          placeholder="Notes on what to fix or remember…"
          className="field mt-2 block min-h-16 w-full resize-y"
        />
      </div>

      <Sources indices={cfgState?.citations} />
    </div>
  );
}
