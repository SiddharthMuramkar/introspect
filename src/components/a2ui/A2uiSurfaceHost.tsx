'use client';

import React, { Component, type ErrorInfo, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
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
import { AlertTriangle, MessageSquare, RotateCcw } from 'lucide-react';
import type { PersistedSurfaceDTO, WidgetActionEvent } from '@/lib/contracts';
import { getCcafReactCatalog, useWidgetCallbacks } from './ccaf-catalog-react';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-4 text-slate-100">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-rose-200">
                Widget failed to render cleanly
              </div>
              <p className="mt-1 text-xs text-rose-300/90">{this.state.error.message}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    this.setState({ error: null });
                    this.props.onReload();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reload widget
                </button>
                {this.props.onContinueInChat && (
                  <button
                    type="button"
                    onClick={this.props.onContinueInChat}
                    className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-600/20 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-600/35"
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    Continue in chat
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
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
      <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-4 text-slate-100">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-rose-200">
              Unable to load widget ({surface.title})
            </div>
            <p className="mt-1 text-xs text-rose-300/90">{surfaceError}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setReloadEpoch((n) => n + 1)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reload widget
              </button>
              {onContinueInChat && (
                <button
                  type="button"
                  onClick={onContinueInChat}
                  className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-600/20 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-600/35"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  Continue in chat
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!surfaceModel) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs text-slate-400">
        Initializing A2UI surface...
      </div>
    );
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
