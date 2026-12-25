'use client';

import { createContext, Fragment, useContext, useEffect, useState, type ReactNode } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { SOURCE_CARD_ID } from '@/components/lesson/SourceCard';
import type {
  CitationRecord,
  RpcResponse,
  SimulationConfigDraft,
  WidgetActionEvent,
} from '@/lib/contracts';

export interface WidgetCallbacksValue {
  onDraftChange: (surfaceId: string, draftPatch: Record<string, unknown>) => void;
  onRunSimulation: (surfaceId: string, config: SimulationConfigDraft) => Promise<void> | void;
  onStepSimulation?: (
    surfaceId: string,
    args: {
      action: 'step' | 'inject' | 'reset' | 'run_config';
      event?: string;
      config?: SimulationConfigDraft;
    }
  ) => Promise<void> | void;
  onSubmitConceptCheck: (
    surfaceId: string,
    selected: string | string[],
    submissionId?: string
  ) => Promise<void> | void;
  onValidateConfig?: (
    surfaceId: string,
    args: { files: Record<string, string>; activeFileId: string | null }
  ) => Promise<RpcResponse | null | undefined> | void;
  onCommitScenarioStage?: (
    surfaceId: string,
    args: { stageId: string; choiceId: string }
  ) => Promise<void> | void;
  onResetScenarioWalkthrough?: (surfaceId: string) => Promise<void> | void;
  onAskTutorAboutElement?: (
    prompt: string,
    context: Record<string, unknown>
  ) => void;
  onTriggerCheckpoint: (event: WidgetActionEvent) => void;
  isTutorStreaming: boolean;
  citations?: CitationRecord[];
  onOpenCitation?: (index: number, pill: HTMLElement) => void;
  dirtyDraftOverlay?: Record<string, Record<string, unknown>>;
  /** When true, the surrounding workspace renders named document sources under the widget. */
  hideInlineSources?: boolean;
}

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

const INLINE_EMPHASIS_RE =
  /(?<![/*A-Za-z0-9])\*\*([^\s*/](?:[^*\n]*?[^\s*/])?)\*\*(?![/*A-Za-z0-9])|(?<![/*A-Za-z0-9])\*([^\s*/](?:[^*\n]*?[^\s*/])?)\*(?![/*A-Za-z0-9])/g;

function renderInlineEmphasis(segment: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIdx = 0;
  let partIdx = 0;
  INLINE_EMPHASIS_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_EMPHASIS_RE.exec(segment)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(segment.slice(lastIdx, match.index));
    }
    if (match[1] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-b-${partIdx}`}>{match[1]}</strong>);
    } else if (match[2] !== undefined) {
      nodes.push(<em key={`${keyPrefix}-i-${partIdx}`}>{match[2]}</em>);
    } else {
      nodes.push(match[0]);
    }
    lastIdx = match.index + match[0].length;
    partIdx += 1;
  }

  if (lastIdx < segment.length) {
    nodes.push(segment.slice(lastIdx));
  }
  return nodes;
}

/** Tutor text often marks code with backticks and emphasis with bold or italic. Parses code spans first to protect glob literals. */
export function InlineText({ text }: { text: string }) {
  const parts = text.split(/`([^`]+)`/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <code key={`c-${i}`} className="rounded bg-raised px-1 py-0.5 font-mono text-[0.9em]">
            {part}
          </code>
        ) : (
          <Fragment key={`t-${i}`}>{renderInlineEmphasis(part, `t-${i}`)}</Fragment>
        )
      )}
    </>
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
            className="text-left text-ink-muted underline decoration-line underline-offset-4 hover:text-ink"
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
      className="border-l-2 border-accent pl-4 text-ui"
    >
      <p className="font-medium text-ink">From your tutor</p>
      {annotation && (
        <p className="mt-1 text-ink-muted">
          <InlineText text={annotation} />
        </p>
      )}
      {explanationNote && (
        <p className="mt-1 text-ink-muted">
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
          <span className="font-medium text-ink">Hint:</span> <InlineText text={hint} />
        </p>
      )}
    </section>
  );
}

/** Something the learner did in a widget failed. `detail` is the raw error, kept out of the way. */
export function WidgetError({ children, detail }: { children: string; detail: string }) {
  return (
    <div role="alert" className="border-l-2 border-bad pl-4 text-ui">
      <p>{children}</p>
      <details className="text-note text-ink-faint">
        <summary>Details</summary>
        <p className="mt-1 break-words">{detail}</p>
      </details>
    </div>
  );
}
