'use client';

import { Component, type ErrorInfo, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { A2uiSurface, type ReactCatalogComponent } from '@a2ui/react';
import {
  basicCatalog,
  Catalog,
  injectBasicCatalogStyles,
  MessageProcessor,
  setMarkdownRenderer,
  type ComponentApi,
  type MarkdownRenderer,
  type ProcessableMessage,
  type SurfaceModel,
} from '@a2ui/web_core/v1_0';
import { marked } from 'marked';
import type { PersistedSurfaceDTO, WidgetActionEvent } from '@/lib/contracts';
import { getCcafReactCatalog } from './ccaf-catalog-react';
import { isRecord, useWidgetCallbacks } from './widgets/shared';

let stylesInitialized = false;
let markdownInitialized = false;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeRenderedHtml(html: string): string {
  return html
    .replace(/<\s*(script|iframe|object|embed|style|svg|math|form|input|textarea|button|select|option|link|meta|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|iframe|object|embed|style|svg|math|form|input|textarea|button|select|option|link|meta|base)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\shref\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, ' href="#"');
}

function ensureA2uiRuntimeSetup() {
  if (typeof document !== 'undefined' && !stylesInitialized) {
    injectBasicCatalogStyles();
    stylesInitialized = true;
  }

  if (!markdownInitialized) {
    const safeRenderer = new marked.Renderer();
    safeRenderer.html = ({ text }) => escapeHtml(text);
    const renderer: MarkdownRenderer = async (md: string) => {
      const parsed = await marked.parse(md, {
        async: true,
        gfm: true,
        breaks: true,
        renderer: safeRenderer,
      });
      return sanitizeRenderedHtml(parsed);
    };
    setMarkdownRenderer(renderer);
    markdownInitialized = true;
  }
}

/** Stands in for a widget that could not be loaded, or that crashed while rendering. */
function WidgetProblem({
  detail,
  onReload,
  onContinueInChat,
}: {
  detail: string;
  onReload: () => void;
  onContinueInChat?: () => void;
}) {
  return (
    <div role="alert" className="border-l-2 border-bad pl-4 text-ui">
      <p>This exercise didn’t load. Anything you entered is still saved.</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <button type="button" onClick={onReload} className="btn-secondary">
          Reload
        </button>
        {onContinueInChat && (
          <button type="button" onClick={onContinueInChat} className="btn-quiet">
            Continue in chat
          </button>
        )}
      </div>
      <details className="mt-3 text-note text-ink-faint">
        <summary>Details</summary>
        <p className="mt-1 break-words">{detail}</p>
      </details>
    </div>
  );
}

interface ErrorBoundaryProps {
  resetKey: string;
  onReload: () => void;
  onContinueInChat?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

class A2uiErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[A2uiSurfaceHost] Widget render error:', error, info);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <WidgetProblem
          detail={this.state.error.message}
          onReload={() => {
            this.setState({ error: null });
            this.props.onReload();
          }}
          onContinueInChat={this.props.onContinueInChat}
        />
      );
    }

    return this.props.children;
  }
}

export interface A2uiSurfaceHostProps {
  surface: PersistedSurfaceDTO;
  onContinueInChat?: () => void;
}

export function A2uiSurfaceHost({ surface, onContinueInChat }: A2uiSurfaceHostProps) {
  const callbacks = useWidgetCallbacks();
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const [reloadEpoch, setReloadEpoch] = useState(0);
  const [surfaceError, setSurfaceError] = useState<string | null>(null);
  const [surfaceModel, setSurfaceModel] = useState<SurfaceModel<ReactCatalogComponent> | undefined>(
    undefined,
  );

  const processorRef = useRef<MessageProcessor<ComponentApi> | null>(null);
  const appliedStateRef = useRef<{
    surfaceId: string;
    revision: number;
    epoch: number;
    msgRef: Record<string, unknown>;
  } | null>(null);

  useEffect(() => {
    ensureA2uiRuntimeSetup();
  }, []);

  const ccafCatalog = useMemo(() => getCcafReactCatalog(), []);

  // Initialize / tear down MessageProcessor per surfaceId or manual reload
  useEffect(() => {
    ensureA2uiRuntimeSetup();
    setSurfaceError(null);

    const processor = new MessageProcessor<ComponentApi>(
      [basicCatalog as unknown as Catalog<ComponentApi>, ccafCatalog],
      (action) => {
        const event: WidgetActionEvent = {
          name: action.name,
          surfaceId: action.surfaceId,
          sourceComponentId: action.sourceComponentId,
          submissionId:
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? `act_${crypto.randomUUID()}`
              : `act_${Date.now().toString(36)}`,
          context: action.context ?? {},
        };
        callbacksRef.current.onTriggerCheckpoint(event);
      },
      {
        version: '1.0',
        reportErrorsOnly: true,
        errorHandler: (err) => {
          console.error('[A2uiSurfaceHost] Processor error:', err);
          setSurfaceError(err.error?.message ?? 'A2UI surface processing error');
        },
      },
    );

    processorRef.current = processor;
    appliedStateRef.current = null;

    return () => {
      processor.dispose();
      if (processorRef.current === processor) {
        processorRef.current = null;
      }
      appliedStateRef.current = null;
    };
  }, [surface.surfaceId, ccafCatalog, reloadEpoch]);

  // Apply initial createSurface or incremental update when revision changes
  useEffect(() => {
    const processor = processorRef.current;
    if (!processor) return;

    const alreadyApplied =
      appliedStateRef.current &&
      appliedStateRef.current.surfaceId === surface.surfaceId &&
      appliedStateRef.current.revision === surface.revision &&
      appliedStateRef.current.epoch === reloadEpoch &&
      appliedStateRef.current.msgRef === surface.createSurfaceMessage;

    if (alreadyApplied) return;

    try {
      setSurfaceError(null);
      const existing = processor.getSurface(surface.surfaceId);
      const createMsg = surface.createSurfaceMessage;

      if (!existing) {
        processor.processMessages([createMsg as unknown as ProcessableMessage]);
      } else {
        const cs = isRecord(createMsg.createSurface) ? createMsg.createSurface : undefined;
        const updates: ProcessableMessage[] = [];

        if (cs && Array.isArray(cs.components) && cs.components.length > 0) {
          updates.push({
            version: '1.0',
            updateComponents: {
              surfaceId: surface.surfaceId,
              components: cs.components,
            },
          } as unknown as ProcessableMessage);
        }

        if (cs && isRecord(cs.dataModel)) {
          updates.push({
            version: '1.0',
            updateDataModel: {
              surfaceId: surface.surfaceId,
              path: '/',
              value: cs.dataModel,
            },
          } as unknown as ProcessableMessage);
        }

        if (updates.length > 0) {
          processor.processMessages(updates);
        }
      }

      appliedStateRef.current = {
        surfaceId: surface.surfaceId,
        revision: surface.revision,
        epoch: reloadEpoch,
        msgRef: surface.createSurfaceMessage,
      };

      const nextModel = processor.getSurface(surface.surfaceId) as
        | SurfaceModel<ReactCatalogComponent>
        | undefined;
      setSurfaceModel(nextModel);
    } catch (err) {
      setSurfaceError(err instanceof Error ? err.message : 'Failed to load A2UI surface');
    }
  }, [surface.surfaceId, surface.revision, surface.createSurfaceMessage, reloadEpoch]);

  if (surfaceError) {
    return (
      <WidgetProblem
        detail={`${surface.title}: ${surfaceError}`}
        onReload={() => setReloadEpoch((n) => n + 1)}
        onContinueInChat={onContinueInChat}
      />
    );
  }

  if (!surfaceModel) {
    return <p className="text-ui text-ink-faint">Opening…</p>;
  }

  return (
    <A2uiErrorBoundary
      resetKey={`${surface.surfaceId}:${reloadEpoch}`}
      onReload={() => setReloadEpoch((n) => n + 1)}
      onContinueInChat={onContinueInChat}
    >
      <div className="a2ui-surface a2ui-dark">
        <A2uiSurface surface={surfaceModel} />
      </div>
    </A2uiErrorBoundary>
  );
}
