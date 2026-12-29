'use client';

import { useEffect, useId, useRef } from 'react';
import {
  CONFLICT_BODY,
  CONFLICT_HEADING,
  CONFLICT_KEEP_LOCAL_LABEL,
  CONFLICT_USE_OTHER_LABEL,
  scrollElementIntoViewIfNeeded,
} from '@/lib/a2ui/step-resilience';

export interface DraftConflictBannerProps {
  surfaceId: string;
  variant: 'lesson' | 'debrief';
  onKeepLocal: () => void;
  onUseOther: () => void;
}

/**
 * Plain-language conflict resolution banner shown above an activity when two tabs or computers
 * changed the same field. Scrolls into view once on appearance if off-screen without stealing
 * keyboard focus.
 */
export function DraftConflictBanner({
  surfaceId,
  variant,
  onKeepLocal,
  onUseOther,
}: DraftConflictBannerProps) {
  const headingId = useId();
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const scrolledOnceRef = useRef<string | null>(null);

  useEffect(() => {
    if (scrolledOnceRef.current === surfaceId) return;
    scrolledOnceRef.current = surfaceId;
    scrollElementIntoViewIfNeeded(bannerRef.current, 'nearest');
  }, [surfaceId]);

  return (
    <div
      ref={bannerRef}
      role="region"
      aria-labelledby={headingId}
      data-testid="draft-conflict-banner"
      data-surface-id={surfaceId}
      data-variant={variant}
      className="panel mb-4 border-y-[color:var(--ccaf-surface-border)] border-r-[color:var(--ccaf-surface-border)] border-l-2 border-l-warn bg-[var(--ccaf-surface-bg)] p-4 text-ui"
    >
      <div role="alert">
        <h3 id={headingId} className="font-semibold text-ink">
          {CONFLICT_HEADING}
        </h3>
        <p className="mt-1 text-ink-muted">{CONFLICT_BODY}</p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onKeepLocal}
          data-testid="conflict-keep-local"
          className="btn-secondary"
        >
          {CONFLICT_KEEP_LOCAL_LABEL}
        </button>
        <button
          type="button"
          onClick={onUseOther}
          data-testid="conflict-use-server"
          className="btn-quiet"
        >
          {CONFLICT_USE_OTHER_LABEL}
        </button>
      </div>
    </div>
  );
}
