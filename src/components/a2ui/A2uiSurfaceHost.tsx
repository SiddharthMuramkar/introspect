'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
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
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { getCcafReactCatalog } from './ccaf-catalog-react';
import { SurfaceErrorBoundary, SurfaceErrorFallback } from './SurfaceErrorBoundary';
import { isRecord, useWidgetCallbacks, WidgetCallbacksContext } from './widgets/shared';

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
    .replace(
      /<\s*(script|iframe|object|embed|style|svg|math|form|input|textarea|button|select|option|link|meta|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
      ''
    )
    .replace(
      /<\s*(script|iframe|object|embed|style|svg|math|form|input|textarea|button|select|option|link|meta|base)\b[^>]*\/?>/gi,
      ''
    )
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
    safeRenderer.link = ({ href, title, text }) => {
      const rawLabel = text ?? href ?? '';
      const safeLabel = escapeHtml(rawLabel.length > 0 ? rawLabel : (href ?? ''));
      if (href && isAllowedOfficialUrl(href)) {
        const safeHref = escapeHtml(href);
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
        return `<a href="${safeHref}"${titleAttr} target="_blank" rel="noopener noreferrer">${safeLabel}</a>`;
      }
      return safeLabel;
    };
    safeRenderer.image = ({ text }) => {
      const alt = (text ?? '').trim();
      return alt ? ` ${escapeHtml(alt)} ` : '';
    };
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

function RenderFaultTrigger({ shouldThrow, surfaceId }: { shouldThrow: boolean; surfaceId: string }) {
  if (shouldThrow) {
    throw new Error(`Simulated widget renderer fault on surface ${surfaceId}`);
  }
  return null;
}

const A2UI_SURFACE_BRIDGE_STYLE = {
  '--ccaf-surface-bg': 'var(--a2ui-color-surface, var(--color-surface))',
  '--ccaf-surface-border': 'var(--a2ui-color-border, var(--color-line))',
  '--ccaf-surface-text': 'var(--a2ui-color-on-surface, var(--color-ink))',
  '--ccaf-accent': 'var(--a2ui-color-primary, var(--color-accent))',
  '--ccaf-radius': 'var(--a2ui-border-radius, 0.75rem)',
  color: 'var(--ccaf-surface-text)',
} as CSSProperties;

export interface A2uiSurfaceHostProps {
  surface: PersistedSurfaceDTO;
  simulateRenderError?: boolean;
  onContinueInChat?: () => void;
  /** Called after the surface's widget tree has rendered into the DOM. */
  onReady?: (surfaceId: string) => void;
  /** When true, hides the widget's built-in title/subtitle header and strips surfaceTitle from error fallbacks. */
  hideHeader?: boolean;
}

export interface A2uiSurfaceHostViewProps {
  surfaceId: string;
  surfaceTitle?: string;
  hideHeader?: boolean;
  surfaceError: string | null;
  surfaceModel: SurfaceModel<ReactCatalogComponent> | undefined;
  reloadEpoch: number;
  simulateRenderError: boolean;
  onReload: () => void;
  onContinueInChat?: () => void;
  /** Optional renderer override for unit tests in Node SSR (defaults to `<A2uiSurface>`). */
  renderSurface?: (surface: SurfaceModel<ReactCatalogComponent>) => ReactNode;
}

export function A2uiSurfaceHostView({
  surfaceId,
  surfaceTitle,
  hideHeader,
  surfaceError,
  surfaceModel,
  reloadEpoch,
  simulateRenderError,
  onReload,
  onContinueInChat,
  renderSurface,
}: A2uiSurfaceHostViewProps) {
  const callbacks = useWidgetCallbacks();
  const effectiveHideHeader = hideHeader ?? Boolean(callbacks.hideHeader);
  const visibleSurfaceTitle = effectiveHideHeader ? undefined : surfaceTitle;
  const surfaceCallbacks = useMemo(
    () =>
      effectiveHideHeader === Boolean(callbacks.hideHeader)
        ? callbacks
        : { ...callbacks, hideHeader: effectiveHideHeader },
    [callbacks, effectiveHideHeader]
  );

  if (surfaceError) {
    return (
      <SurfaceErrorFallback
        surfaceId={surfaceId}
        surfaceTitle={visibleSurfaceTitle}
        detail={surfaceError}
        onReload={onReload}
        onContinueInChat={onContinueInChat}
      />
    );
  }

  if (!surfaceModel) {
    return (
      <p role="status" className="text-ui text-ink-faint">
        Loading…
      </p>
    );
  }

  const surfaceBody = (
    <div
      className="a2ui-surface a2ui-dark min-w-0"
      data-surface-id={surfaceId}
      style={A2UI_SURFACE_BRIDGE_STYLE}
    >
      {renderSurface ? (
        renderSurface(surfaceModel)
      ) : (
        <A2uiSurface key={`${surfaceId}:${reloadEpoch}`} surface={surfaceModel} />
      )}
    </div>
  );

  return (
    <SurfaceErrorBoundary
      surfaceId={surfaceId}
      surfaceTitle={visibleSurfaceTitle}
      resetKey={`${surfaceId}:${reloadEpoch}:${simulateRenderError ? 'fault' : 'ok'}`}
      onReload={onReload}
      onContinueInChat={onContinueInChat}
    >
      <RenderFaultTrigger shouldThrow={simulateRenderError} surfaceId={surfaceId} />
      {surfaceCallbacks !== callbacks ? (
        <WidgetCallbacksContext.Provider value={surfaceCallbacks}>
          {surfaceBody}
        </WidgetCallbacksContext.Provider>
      ) : (
        surfaceBody
      )}
    </SurfaceErrorBoundary>
  );
}

export function A2uiSurfaceHost({
  surface,
  simulateRenderError = false,
  onContinueInChat,
  onReady,
  hideHeader,
}: A2uiSurfaceHostProps) {
  const callbacks = useWidgetCallbacks();
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const [reloadEpoch, setReloadEpoch] = useState(0);
  const [surfaceError, setSurfaceError] = useState<string | null>(null);
  const [surfaceModel, setSurfaceModel] = useState<
    SurfaceModel<ReactCatalogComponent> | undefined
  >(undefined);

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
          setSurfaceError(err.error?.message ?? 'Could not display this activity.');
        },
      }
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
      setSurfaceError(err instanceof Error ? err.message : 'Could not load this activity.');
    }
  }, [surface.surfaceId, surface.revision, surface.createSurfaceMessage, reloadEpoch]);

  const handleReload = () => {
    setSurfaceModel(undefined);
    setSurfaceError(null);
    setReloadEpoch((n) => n + 1);
  };

  useEffect(() => {
    if (!surfaceModel) return;
    onReadyRef.current?.(surface.surfaceId);
  }, [surfaceModel, surface.surfaceId]);

  return (
    <A2uiSurfaceHostView
      surfaceId={surface.surfaceId}
      surfaceTitle={surface.title}
      hideHeader={hideHeader}
      surfaceError={surfaceError}
      surfaceModel={surfaceModel}
      reloadEpoch={reloadEpoch}
      simulateRenderError={simulateRenderError}
      onReload={handleReload}
      onContinueInChat={onContinueInChat}
    />
  );
}
