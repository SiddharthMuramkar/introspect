'use client';

import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface SurfaceErrorFallbackProps {
  surfaceId: string;
  surfaceTitle?: string;
  detail: string;
  onReload: () => void;
  onContinueInChat?: () => void;
}

export function SurfaceErrorFallback({
  surfaceId,
  surfaceTitle,
  detail,
  onReload,
  onContinueInChat,
}: SurfaceErrorFallbackProps) {
  return (
    <div
      role="alert"
      data-testid="surface-error-fallback"
      data-surface-id={surfaceId}
      className="panel border-bad p-5 text-ui"
    >
      <p className="font-medium text-ink">
        {surfaceTitle
          ? `${surfaceTitle} couldn't render.`
          : "This widget couldn't render."}
      </p>
      <p className="mt-1 text-ink-muted">
        Your saved drafts, conversation, and other Stage tabs remain intact.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onReload}
          data-testid="surface-error-reload"
          className="btn-secondary"
        >
          Reload widget
        </button>
        {onContinueInChat && (
          <button
            type="button"
            onClick={onContinueInChat}
            data-testid="surface-error-continue"
            className="btn-quiet"
          >
            Continue in chat
          </button>
        )}
      </div>
      <details className="mt-3 text-note text-ink-faint">
        <summary>Technical details</summary>
        <p className="mt-1 break-words">{detail}</p>
      </details>
    </div>
  );
}

export interface SurfaceErrorBoundaryProps {
  surfaceId: string;
  surfaceTitle?: string;
  resetKey: string;
  onReload: () => void;
  onContinueInChat?: () => void;
  children: ReactNode;
}

interface SurfaceErrorBoundaryState {
  error: Error | null;
}

/**
 * Per-surface React ErrorBoundary isolating widget render faults so a single
 * faulty Interactive Widget never crashes the Lesson workspace or drops drafts.
 */
export class SurfaceErrorBoundary extends Component<
  SurfaceErrorBoundaryProps,
  SurfaceErrorBoundaryState
> {
  state: SurfaceErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): SurfaceErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[SurfaceErrorBoundary:${this.props.surfaceId}] Widget render error:`, error, info);
  }

  componentDidUpdate(prevProps: SurfaceErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <SurfaceErrorFallback
          surfaceId={this.props.surfaceId}
          surfaceTitle={this.props.surfaceTitle}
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
