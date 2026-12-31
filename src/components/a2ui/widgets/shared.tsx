'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { StickyNote } from 'lucide-react';
import { SOURCE_CARD_ID } from '@/components/lesson/SourceCard';
import type {
  CitationRecord,
  PersistedSurfaceDTO,
  RpcResponse,
  SimulationConfigDraft,
  WidgetActionEvent,
} from '@/lib/contracts';
import { tokenizeInline, type InlineToken } from '@/lib/text/inline-tokens';

export interface WidgetCallbacksValue {
  onDraftChange: (surfaceId: string, draftPatch: Record<string, unknown>) => void;
  onRunSimulation: (surfaceId: string, config: SimulationConfigDraft) => Promise<void> | void;
  onStepSimulation?: (
    surfaceId: string,
    args: {
      action: 'step' | 'inject' | 'reset' | 'run_config';
      event?: string;
      config?: SimulationConfigDraft;
      beatId?: string;
      firstBeatId?: string;
      submissionId?: string;
    }
  ) => Promise<void> | void;
  onSubmitConceptCheck: (
    surfaceId: string,
    selected: string | string[],
    submissionId?: string
  ) => Promise<void> | void;
  onRevealConceptAnswer?: (
    surfaceId: string,
    submissionId?: string
  ) => Promise<void> | void;
  onValidateConfig?: (
    surfaceId: string,
    args: { files: Record<string, string>; activeFileId: string | null; submissionId?: string }
  ) => Promise<RpcResponse | null | undefined> | void;
  onResetConfigFile?: (
    surfaceId: string,
    args: { files: Record<string, string>; activeFileId: string | null; submissionId?: string }
  ) => Promise<RpcResponse | null | undefined> | void;
  /** Active Teaching beat id (`beatId`) in the Lesson workspace (used for per-Step config check scoping, per-Step simulation runs, and Step-owned walkthrough decisions; undefined in Debrief or standalone widgets). */
  activeBeatId?: string | null;
  onCommitScenarioStage?: (
    surfaceId: string,
    args: { stageId: string; choiceId: string; submissionId?: string }
  ) => Promise<void> | void;
  /** Sends one action of a Request Lab or What-if Lab. Used by `labs/use-lab.ts` only. */
  onLabAction?: (
    surfaceId: string,
    request: {
      fn: 'runRequestLab' | 'runWhatIfLab';
      args: Record<string, unknown>;
      submissionId: string;
    }
  ) => Promise<RpcResponse>;
  onResetScenarioWalkthrough?: (surfaceId: string, submissionId?: string) => Promise<void> | void;
  /** Fetches the latest server state for a surface after a lost request/reply without reloading. */
  onRefreshSurfaceState?: (surfaceId: string) => Promise<PersistedSurfaceDTO | null>;
  /** Clears stale local draft overlay for `surfaceId` after dropped-reply recovery confirms server commit. */
  onClearSurfaceDraft?: (surfaceId: string) => void;
  /** Sign-in link returning the learner to the exact same Step or quiz question. */
  signInHref?: string;
  /** Persists any in-memory unsaved work to browser storage right before navigating to Sign in. */
  onPrepareSignIn?: () => void;
  onAskTutorAboutElement?: (
    prompt: string,
    context: Record<string, unknown>
  ) => void;
  onTriggerCheckpoint: (event: WidgetActionEvent) => void;
  /** Disables every button that sends the Tutor a message: a reply is running, or a guest has none left. */
  isTutorStreaming: boolean;
  citations?: CitationRecord[];
  onOpenCitation?: (index: number, pill: HTMLElement) => void;
  dirtyDraftOverlay?: Record<string, Record<string, unknown>>;
  /** When true, the surrounding workspace renders named document sources under the widget. */
  hideInlineSources?: boolean;
  /** When true, widgets hide their built-in title/subtitle header (e.g. authored step widgets whose step already renders a heading). */
  hideHeader?: boolean;
  /** When true, ConceptCheck renders as a scored end-of-lesson quiz item rather than an ungraded practice check. */
  isLessonQuiz?: boolean;
  /** When true (non-home Shared Lesson copy), hides Home-exam objective metadata and swaps Home-specific widget prompts (#207). */
  isNonHomeSharedLesson?: boolean;
  /** First Teaching beat id that uses each authored surfaceId (for migrating pre-change saved runs into the first Step). */
  firstBeatIdBySurfaceId?: Record<string, string>;
  /** Ordered Teaching beat IDs for the current Lesson, used to resolve Step-owned walkthrough decisions. */
  beatOrder?: readonly string[];
  /** Resolved address exam code for the open Lesson so widget fallbacks forward `exam` (#208). */
  exam?: string | null;
}

export const SIGN_IN_INLINE_LINK_CLASS =
  'font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover';

/** Visual muted classes for aria-disabled Ask-Tutor buttons so keyboard focus never drops to body. */
export const ASK_TUTOR_SECONDARY_ARIA_DISABLED_CLASS =
  'aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:bg-raised aria-disabled:text-ink-faint';

export const ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS =
  'aria-disabled:cursor-not-allowed aria-disabled:text-ink-faint aria-disabled:no-underline';

/** Single Apple Inset Grouped card shell shared across all teaching widgets. */
export const WIDGET_SHELL_CLASS =
  'teaching-widget rounded-xl border border-line bg-surface p-4 sm:p-5';

const noopCallbacks: WidgetCallbacksValue = {
  onDraftChange: () => {},
  onRunSimulation: () => {},
  onSubmitConceptCheck: () => {},
  onTriggerCheckpoint: () => {},
  isTutorStreaming: false,
};

export const WidgetCallbacksContext = createContext<WidgetCallbacksValue>(noopCallbacks);

export function useWidgetCallbacks(): WidgetCallbacksValue {
  return useContext(WidgetCallbacksContext);
}

/**
 * Resolves the active Lesson's exam parameter for standalone/fallback widget requests:
 * prefers the callback-supplied resolved address exam, falling back to `?exam=` in the URL.
 */
export function resolveWidgetExamParam(callbackExam?: string | null): string | null {
  const fromCallback = typeof callbackExam === 'string' ? callbackExam.trim() : '';
  if (fromCallback.length > 0) return fromCallback;
  if (typeof window !== 'undefined') {
    const fromUrl = new URLSearchParams(window.location.search).get('exam')?.trim() ?? '';
    if (fromUrl.length > 0) return fromUrl;
  }
  return null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resolveTextProp(context: ComponentContext, value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  try {
    const resolved = context.dataContext.resolveDynamicValue<unknown>(value);
    if (typeof resolved === 'string') return resolved;
    if (typeof resolved === 'number' || typeof resolved === 'boolean') return String(resolved);
  } catch {
    // Fall back to literal if expression fails
  }
  return typeof value === 'string' ? value : fallback;
}

export function resolveStatePath(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.startsWith('/') ? value : fallback;
}

export function useDataModelSlice<T>(context: ComponentContext, statePath: string): T | undefined {
  const dataModel = context.dataContext.dataModel;
  const [slice, setSlice] = useState<T | undefined>(() => {
    try {
      return dataModel.get<T>(statePath);
    } catch {
      return undefined;
    }
  });

  useEffect(() => {
    try {
      setSlice(dataModel.get<T>(statePath));
    } catch {
      setSlice(undefined);
    }
    const sub = dataModel.subscribe<T>(statePath, (next) => {
      setSlice(next);
    });
    return () => {
      sub.unsubscribe();
    };
  }, [dataModel, statePath]);

  return slice;
}

export function makeSubmissionId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function renderInlineTokens(tokens: InlineToken[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, partIdx) => {
    switch (token.kind) {
      case 'text':
        return token.value;
      case 'code':
        return (
          <code key={`${keyPrefix}-c-${partIdx}`} className="prose-code">
            {token.value}
          </code>
        );
      case 'bold':
        return (
          <strong key={`${keyPrefix}-b-${partIdx}`}>
            {renderInlineTokens(token.children, `${keyPrefix}-bi-${partIdx}`)}
          </strong>
        );
      case 'italic':
        return (
          <em key={`${keyPrefix}-i-${partIdx}`}>
            {renderInlineTokens(token.children, `${keyPrefix}-em-${partIdx}`)}
          </em>
        );
      case 'quote':
        return (
          <span key={`${keyPrefix}-q-${partIdx}`} className="prose-quote">
            &quot;{renderInlineTokens(token.children, `${keyPrefix}-qi-${partIdx}`)}&quot;
          </span>
        );
      case 'link':
        return (
          <span key={`${keyPrefix}-l-${partIdx}`}>
            {renderInlineTokens(token.children, `${keyPrefix}-li-${partIdx}`)}
          </span>
        );
      case 'citation':
        return token.raw;
    }
  });
}

/** Tutor text often marks code with backticks, quoted phrases with double quotes, and emphasis with bold or italic. Parses code spans atomically so emphasis can wrap code containing `*` while protecting literal globs and wildcards. */
export function InlineText({ text }: { text: string }) {
  const tokens = tokenizeInline(text, {
    quoteMode: 'multiword_prose',
    linkMode: 'neutralize',
  });
  return <>{renderInlineTokens(tokens, 'it')}</>;
}

export type WidgetRoleKey = 'user' | 'agent' | 'policy' | 'tool' | 'hook' | 'human';

export interface WidgetRoleStyle {
  key: WidgetRoleKey;
  label: string;
  badgeClass: string;
  borderClass: string;
  className: string;
  dotClass: string;
  textClass: string;
}

export const WIDGET_ROLE_META: Record<WidgetRoleKey, WidgetRoleStyle> = {
  user: {
    key: 'user',
    label: 'User',
    badgeClass: 'border-line bg-raised text-role-user',
    borderClass: 'border-l-role-user',
    className: 'bg-surface hover:bg-raised',
    dotClass: 'bg-role-user',
    textClass: 'text-role-user',
  },
  agent: {
    key: 'agent',
    label: 'Agent',
    badgeClass: 'border-line bg-raised text-role-agent',
    borderClass: 'border-l-role-agent',
    className: 'bg-surface hover:bg-raised',
    dotClass: 'bg-role-agent',
    textClass: 'text-role-agent',
  },
  policy: {
    key: 'policy',
    label: 'Policy',
    badgeClass: 'border-line bg-raised text-role-policy',
    borderClass: 'border-l-role-policy',
    className: 'bg-surface hover:bg-raised',
    dotClass: 'bg-role-policy',
    textClass: 'text-role-policy',
  },
  tool: {
    key: 'tool',
    label: 'Tool',
    badgeClass: 'border-line bg-raised text-role-tool',
    borderClass: 'border-l-role-tool',
    className: 'bg-surface hover:bg-raised',
    dotClass: 'bg-role-tool',
    textClass: 'text-role-tool',
  },
  hook: {
    key: 'hook',
    label: 'Hook',
    badgeClass: 'border-line bg-raised text-role-hook',
    borderClass: 'border-l-role-hook',
    className: 'bg-surface hover:bg-raised',
    dotClass: 'bg-role-hook',
    textClass: 'text-role-hook',
  },
  human: {
    key: 'human',
    label: 'Human reviewer',
    badgeClass: 'border-line bg-raised text-role-human',
    borderClass: 'border-l-role-human',
    className: 'bg-surface hover:bg-raised',
    dotClass: 'bg-role-human',
    textClass: 'text-role-human',
  },
};

export function normalizeWidgetRole(raw: string): WidgetRoleKey {
  const k = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (
    k === 'human' ||
    k === 'human_reviewer' ||
    k === 'reviewer' ||
    k === 'escalation' ||
    k === 'operator' ||
    k === 'approver'
  ) {
    return 'human';
  }
  if (
    k === 'hook' ||
    k === 'interceptor' ||
    k === 'pretooluse' ||
    k === 'posttooluse' ||
    k === 'middleware'
  ) {
    return 'hook';
  }
  if (
    k === 'policy' ||
    k === 'gate' ||
    k === 'router' ||
    k === 'validator' ||
    k === 'decision' ||
    k === 'guard' ||
    k === 'evaluator' ||
    k === 'checker' ||
    k === 'rule'
  ) {
    return 'policy';
  }
  if (
    k === 'tool' ||
    k === 'mcp' ||
    k === 'executor' ||
    k === 'runtime' ||
    k === 'api' ||
    k === 'service' ||
    k === 'storage' ||
    k === 'database' ||
    k === 'file' ||
    k === 'system' ||
    k === 'handler'
  ) {
    return 'tool';
  }
  if (
    k === 'user' ||
    k === 'caller' ||
    k === 'input' ||
    k === 'client' ||
    k === 'output' ||
    k === 'requester'
  ) {
    return 'user';
  }
  return 'agent';
}

export type EdgeKindKey = 'data' | 'allow' | 'deny' | 'escalate' | 'normalize';

export const EDGE_KIND_META: Record<
  EdgeKindKey,
  { label: string; badgeClass: string; borderClass: string; className: string }
> = {
  data: {
    label: 'Data',
    badgeClass: 'border-line bg-raised text-ink-muted',
    borderClass: 'border-line',
    className: 'text-ink-faint',
  },
  allow: {
    label: 'Allow',
    badgeClass: 'border-line bg-raised text-ok',
    borderClass: 'border-ok/40',
    className: 'text-ok',
  },
  deny: {
    label: 'Deny',
    badgeClass: 'border-line bg-raised text-bad',
    borderClass: 'border-bad/45',
    className: 'text-bad',
  },
  escalate: {
    label: 'Escalate',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-warn/45',
    className: 'text-warn',
  },
  normalize: {
    label: 'Normalize',
    badgeClass: 'border-line bg-raised text-role-tool',
    borderClass: 'border-line-strong',
    className: 'text-role-tool',
  },
};

export function getEdgeKindMeta(kind: string) {
  const k = kind.trim().toLowerCase() as EdgeKindKey;
  return EDGE_KIND_META[k] ?? EDGE_KIND_META.data;
}

export type OutcomeKey =
  | 'allow'
  | 'deny'
  | 'normalize'
  | 'escalate'
  | 'retry'
  | 'tool_error'
  | 'check_error'
  | 'over_budget'
  | 'compact'
  | 'complete'
  | 'safety_limit'
  | 'api_error'
  | 'bad_result'
  | 'violation'
  | 'policy_violation';

export const OUTCOME_META: Record<
  OutcomeKey,
  { label: string; badgeClass: string; borderClass: string; className: string }
> = {
  allow: {
    label: 'Allowed',
    badgeClass: 'border-line bg-raised text-ok',
    borderClass: 'border-l-ok',
    className: 'text-ok',
  },
  complete: {
    label: 'Complete',
    badgeClass: 'border-line bg-raised text-ok',
    borderClass: 'border-l-ok',
    className: 'text-ok',
  },
  deny: {
    label: 'Blocked',
    badgeClass: 'border-line bg-raised text-bad',
    borderClass: 'border-l-bad',
    className: 'text-bad',
  },
  normalize: {
    label: 'Normalized',
    badgeClass: 'border-line bg-raised text-ink-muted',
    borderClass: 'border-l-line-strong',
    className: 'text-ink-muted',
  },
  compact: {
    label: 'Compacted',
    badgeClass: 'border-line bg-raised text-ink-muted',
    borderClass: 'border-l-line-strong',
    className: 'text-ink-muted',
  },
  escalate: {
    label: 'Escalated',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-l-warn',
    className: 'text-warn',
  },
  safety_limit: {
    label: 'Stopped by the safety limit',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-l-warn',
    className: 'text-warn',
  },
  retry: {
    label: 'Retried',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-l-warn',
    className: 'text-warn',
  },
  tool_error: {
    label: 'Error reported',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-l-warn',
    className: 'text-warn',
  },
  check_error: {
    label: 'Error reported',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-l-warn',
    className: 'text-warn',
  },
  over_budget: {
    label: 'Over budget',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-l-warn',
    className: 'text-warn',
  },
  api_error: {
    label: 'API error',
    badgeClass: 'border-line bg-raised text-bad',
    borderClass: 'border-l-bad',
    className: 'text-bad',
  },
  bad_result: {
    label: 'Bad result',
    badgeClass: 'border-line bg-raised text-bad',
    borderClass: 'border-l-bad',
    className: 'text-bad',
  },
  violation: {
    label: 'Policy violation',
    badgeClass: 'border-line bg-raised text-bad',
    borderClass: 'border-l-bad',
    className: 'text-bad',
  },
  policy_violation: {
    label: 'Policy violation',
    badgeClass: 'border-line bg-raised text-bad',
    borderClass: 'border-l-bad',
    className: 'text-bad',
  },
};

export function getOutcomeMeta(outcome: string) {
  const k = outcome.trim().toLowerCase() as OutcomeKey;
  return (
    OUTCOME_META[k] ?? {
      label: outcome.replace(/_/g, ' '),
      badgeClass: 'border-line bg-raised text-ink-muted',
      borderClass: 'border-l-line',
      className: 'text-ink-muted',
    }
  );
}

export type RiskLevelKey = 'low' | 'medium' | 'high';

export const RISK_META: Record<
  RiskLevelKey,
  { label: string; badgeClass: string; borderClass: string; className: string }
> = {
  low: {
    label: 'Low risk',
    badgeClass: 'border-line bg-raised text-ok',
    borderClass: 'border-ok',
    className: 'bg-ok text-canvas',
  },
  medium: {
    label: 'Moderate risk',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-warn',
    className: 'bg-warn text-canvas',
  },
  high: {
    label: 'High risk',
    badgeClass: 'border-line bg-raised text-bad',
    borderClass: 'border-bad',
    className: 'bg-bad text-canvas',
  },
};

export type SeverityKey = 'error' | 'warning' | 'info';

export const SEVERITY_META: Record<
  SeverityKey,
  { label: string; badgeClass: string; borderClass: string; className: string }
> = {
  error: {
    label: 'Error',
    badgeClass: 'border-line bg-raised text-bad',
    borderClass: 'border-l-bad',
    className: 'bg-surface',
  },
  warning: {
    label: 'Warning',
    badgeClass: 'border-line bg-raised text-warn',
    borderClass: 'border-l-warn',
    className: 'bg-surface',
  },
  info: {
    label: 'Info',
    badgeClass: 'border-line bg-raised text-ink-muted',
    borderClass: 'border-l-line-strong',
    className: 'bg-surface',
  },
};

export interface FileKindStyle {
  label: string;
  scopeLabel: string;
  badgeClass: string;
  borderClass: string;
  language: 'json' | 'markdown' | 'typescript';
}

const NEUTRAL_FILE_BADGE = 'border-line bg-raised text-ink-muted';

export const FILE_KIND_META: Record<string, FileKindStyle> = {
  claude_md: {
    label: 'Instructions',
    scopeLabel: 'Project',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'markdown',
  },
  rules_md: {
    label: 'Rules',
    scopeLabel: 'Path rule',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'markdown',
  },
  review_md: {
    label: 'Review',
    scopeLabel: 'Checklist',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'markdown',
  },
  settings_json: {
    label: 'Settings',
    scopeLabel: 'Policy',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'json',
  },
  hooks_json: {
    label: 'Hooks',
    scopeLabel: 'Policy',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'json',
  },
  mcp_json: {
    label: 'Tools',
    scopeLabel: 'Project',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'json',
  },
  claude_json: {
    label: 'User config',
    scopeLabel: 'User',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'json',
  },
  tool_schema_json: {
    label: 'Schema',
    scopeLabel: 'Tool',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'json',
  },
};

export function getFileKindMeta(format: string, filePath?: string): FileKindStyle {
  const key = format.trim().toLowerCase();
  if (FILE_KIND_META[key]) return FILE_KIND_META[key];
  const lowerPath = (filePath ?? '').toLowerCase();
  if (lowerPath.endsWith('.json')) {
    return {
      label: 'JSON',
      scopeLabel: 'Config',
      badgeClass: NEUTRAL_FILE_BADGE,
      borderClass: 'border-line-strong',
      language: 'json',
    };
  }
  if (lowerPath.endsWith('.ts') || lowerPath.endsWith('.tsx') || lowerPath.endsWith('.js')) {
    return {
      label: 'Code',
      scopeLabel: 'Script',
      badgeClass: NEUTRAL_FILE_BADGE,
      borderClass: 'border-line-strong',
      language: 'typescript',
    };
  }
  return {
    label: 'Markdown',
    scopeLabel: 'Doc',
    badgeClass: NEUTRAL_FILE_BADGE,
    borderClass: 'border-line-strong',
    language: 'markdown',
  };
}

export type HighlightLanguage = 'json' | 'ts' | 'typescript' | 'markdown' | 'plain';

function highlightYamlScalar(text: string): ReactNode {
  if (!text) return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return <span className="text-code-string">{text}</span>;
  }
  if (/^(?:true|false|null|yes|no|-?\d+(?:\.\d+)?)$/i.test(trimmed)) {
    return <span className="text-code-literal">{text}</span>;
  }
  // Inline YAML array or object: highlight tokens color-only
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    return highlightCodeLine(text, 'json');
  }
  return <span className="text-code-string">{text}</span>;
}

/**
 * Lightweight, zero-dependency line syntax highlighter.
 * Uses strictly 3-tone color-only spans (`text-code-key`, `text-code-string`, `text-code-literal`)
 * with zero font-weight, italic, or padding changes so backdrop overlays stay pixel-aligned
 * with native `<textarea>` carets across all browsers.
 */
export function highlightCodeLine(
  line: string,
  language: HighlightLanguage | (string & {}) = 'json',
  inFrontmatter = false
): ReactNode {
  if (!line) return ' ';
  const lang = language.toLowerCase();

  if (lang === 'plain') {
    return line;
  }

  if (lang === 'markdown' || lang === 'md' || lang === 'yaml') {
    if (/^\s*---\s*$/.test(line)) {
      return <span className="text-ink-faint">{line}</span>;
    }
    if (!inFrontmatter && lang !== 'yaml' && /^\s*#{1,6}\s/.test(line)) {
      return <span className="text-code-key">{line}</span>;
    }
    if (inFrontmatter || lang === 'yaml') {
      if (/^\s*#/.test(line)) {
        return <span className="text-ink-faint">{line}</span>;
      }
      const yamlKeyMatch = line.match(/^(\s*)([A-Za-z0-9_.-]+)(:)(\s*)(.*)$/);
      if (yamlKeyMatch && !line.trimStart().startsWith('- ')) {
        const [, indent, key, colon, space, rest] = yamlKeyMatch;
        return (
          <>
            {indent}
            <span className="text-code-key">{key}</span>
            <span className="text-ink-faint">{colon}</span>
            {space}
            {highlightYamlScalar(rest)}
          </>
        );
      }
    }
    const listMatch = line.match(/^(\s*)([-*]|\d+\.)(\s+)(.*)$/);
    if (listMatch) {
      const [, indent, marker, space, rest] = listMatch;
      return (
        <>
          {indent}
          <span className="text-ink-faint">{marker}</span>
          {space}
          {inFrontmatter || lang === 'yaml'
            ? highlightYamlScalar(rest)
            : highlightInlineBackticks(rest)}
        </>
      );
    }
    return highlightInlineBackticks(line);
  }

  // JSON and TypeScript/JavaScript tokenizer (strictly 3-tone color-only, exact character fidelity).
  const tokenRegex =
    lang === 'json'
      ? /(\/\/.*$|"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|\b-?\d+(?:\.\d+)?\b|[{}[\],:])/g
      : /(\/\/.*$|"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:true|false|null|undefined|const|let|var|function|return|async|await|export|import|from|if|else|switch|case|break|type|interface|new|throw|try|catch|for|while|of|in)\b|\b-?\d+(?:\.\d+)?\b|[{}[\],:])/g;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('//')) {
      parts.push(
        <span key={idx} className="text-ink-faint">
          {token}
        </span>
      );
    } else if (token.startsWith('"') && /^\s*:/.test(line.slice(match.index + token.length))) {
      parts.push(
        <span key={idx} className="text-code-key">
          {token}
        </span>
      );
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      parts.push(
        <span key={idx} className="text-code-string">
          {token}
        </span>
      );
    } else if (/^(?:-?\d|true$|false$|null$|undefined$)/.test(token)) {
      parts.push(
        <span key={idx} className="text-code-literal">
          {token}
        </span>
      );
    } else if (/^[{}[\],:]$/.test(token)) {
      parts.push(
        <span key={idx} className="text-ink-faint">
          {token}
        </span>
      );
    } else {
      parts.push(
        <span key={idx} className="text-code-key">
          {token}
        </span>
      );
    }
    lastIndex = match.index + token.length;
    idx += 1;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts;
}

function highlightInlineBackticks(text: string): ReactNode {
  const pieces = text.split(/(`[^`]+`)/g);
  if (pieces.length === 1) return text;
  return pieces.map((piece, i) =>
    piece.startsWith('`') && piece.endsWith('`') ? (
      <span key={i} className="text-code-string">
        {piece}
      </span>
    ) : (
      <span key={i}>{piece}</span>
    )
  );
}

/** Named links for the verified official documents a widget references. */
export function Sources({ indices }: { indices: unknown }) {
  const { citations = [], onOpenCitation, hideInlineSources } = useWidgetCallbacks();
  if (hideInlineSources) return null;
  const wanted = Array.isArray(indices) ? indices : [];
  const seenDocs = new Set<string>();
  const known: CitationRecord[] = [];
  for (const c of citations) {
    if (!wanted.includes(c.index)) continue;
    const key = (c.docSlug || c.docTitle).trim().toLowerCase();
    if (seenDocs.has(key)) continue;
    seenDocs.add(key);
    known.push(c);
  }
  if (known.length === 0) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-note text-ink-faint">
      <span className="font-medium text-ink-faint">
        {known.length === 1 ? 'Source:' : 'Sources:'}
      </span>
      {known.map((c, idx) => (
        <span key={c.index} className="inline-flex items-baseline gap-2">
          {idx > 0 && <span aria-hidden="true">·</span>}
          <button
            type="button"
            popoverTarget={SOURCE_CARD_ID}
            data-citation-index={c.index}
            onClick={(e) => onOpenCitation?.(c.index, e.currentTarget)}
            className="widget-source inline-flex items-center text-left text-ink-muted underline decoration-line underline-offset-4 hover:text-ink"
          >
            {c.docTitle}
          </button>
        </span>
      ))}
    </p>
  );
}

function diagnosticText(item: unknown): string {
  if (typeof item === 'string') return item;
  if (isRecord(item)) return String(item.message ?? item.title ?? JSON.stringify(item));
  return String(item);
}

/** What the tutor wrote onto this widget with allowlisted patch_widget fields. */
export function TutorNote({ state }: { state: Record<string, unknown> | undefined }) {
  const annotation = typeof state?.tutorAnnotation === 'string' ? state.tutorAnnotation : '';
  const explanationNote =
    typeof state?.explanationNote === 'string' ? state.explanationNote : '';
  const hint = typeof state?.hint === 'string' ? state.hint : '';
  const diagnostics = Array.isArray(state?.diagnostics) ? state.diagnostics : [];
  if (!annotation && !explanationNote && !hint && diagnostics.length === 0) return null;

  return (
    <section
      aria-label="Note from your tutor"
      data-testid="tutor-widget-note"
      className="widget-tutor-note rounded-lg border border-line border-l-2 border-l-accent bg-raised px-4 py-3 text-ui"
    >
      <p className="font-semibold text-ink">From your tutor</p>
      {annotation && (
        <p className="mt-1.5 text-ink-body">
          <InlineText text={annotation} />
        </p>
      )}
      {explanationNote && (
        <p className="mt-1.5 text-ink-muted">
          <InlineText text={explanationNote} />
        </p>
      )}
      {diagnostics.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-ink-muted marker:text-ink-faint">
          {diagnostics.map((item, i) => (
            <li key={i}>
              <InlineText text={diagnosticText(item)} />
            </li>
          ))}
        </ul>
      )}
      {hint && (
        <p className="mt-2 text-ink-muted">
          <span className="font-semibold text-ink">Hint:</span> <InlineText text={hint} />
        </p>
      )}
    </section>
  );
}

/** Inline signed-out message matching the surrounding error's text size and style. */
export function SignedOutInlineMessage({
  signInHref = '/sign-in',
  onPrepareSignIn,
}: {
  signInHref?: string;
  onPrepareSignIn?: () => void;
}) {
  return (
    <>
      You&apos;re signed out.{' '}
      <Link
        href={signInHref}
        onClick={() => onPrepareSignIn?.()}
        data-testid="signed-out-signin-link"
        className={SIGN_IN_INLINE_LINK_CLASS}
      >
        Sign in
      </Link>{' '}
      to go on.
    </>
  );
}

/** Something the learner did in a widget failed. Never exposes raw technical error details. */
export function WidgetError({
  children,
  signedOut = false,
  testId,
}: {
  children?: ReactNode;
  signedOut?: boolean;
  testId?: string;
}) {
  const { signInHref, onPrepareSignIn } = useWidgetCallbacks();
  return (
    <div role="alert" data-testid={testId} className="border-l-2 border-bad pl-4 text-ui">
      <p>
        {signedOut ? (
          <SignedOutInlineMessage signInHref={signInHref} onPrepareSignIn={onPrepareSignIn} />
        ) : (
          children
        )}
      </p>
    </div>
  );
}

export interface WidgetNotesFieldProps {
  id: string;
  testId: string;
  value: string;
  onChange: (nextValue: string) => void;
  placeholder: string;
  maxLength?: number;
  /** Optional secondary action placed inline beside the collapsed "Add note" toggle. */
  inlineAction?: ReactNode;
}

/**
 * Collapsible optional learner notes field.
 * Collapses empty notes behind a quiet "Add note" toggle to preserve vertical height budget,
 * and auto-expands whenever saved draft notes are non-empty.
 */
export function WidgetNotesField({
  id,
  testId,
  value,
  onChange,
  placeholder,
  maxLength = 2000,
  inlineAction,
}: WidgetNotesFieldProps) {
  const [manualOpen, setManualOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const hasContent = value.trim().length > 0;
  const isOpen = manualOpen || hasContent;
  const panelId = `${id}-panel`;

  const handleOpen = () => {
    setManualOpen(true);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  return (
    <div className="min-w-0">
      {!isOpen && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button
            type="button"
            aria-expanded={false}
            aria-controls={panelId}
            data-testid={`${testId}-toggle`}
            onClick={handleOpen}
            className="teaching-target btn-quiet inline-flex items-center gap-1.5 text-ui text-ink-muted hover:text-ink"
          >
            <StickyNote aria-hidden="true" className="size-3.5 shrink-0" />
            <span>Add note</span>
          </button>
          {inlineAction}
        </div>
      )}

      <div id={panelId} hidden={!isOpen} className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={id} className="text-ui font-medium text-ink">
            Notes
          </label>
          {isOpen && !hasContent && (
            <button
              type="button"
              onClick={() => setManualOpen(false)}
              className="teaching-target btn-quiet text-note text-ink-muted hover:text-ink"
            >
              Hide
            </button>
          )}
        </div>
        <textarea
          ref={textareaRef}
          id={id}
          data-testid={testId}
          rows={2}
          maxLength={maxLength}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="field mt-1.5 block min-h-16 w-full resize-y"
        />
        {isOpen && inlineAction && <div className="mt-2">{inlineAction}</div>}
      </div>
    </div>
  );
}
