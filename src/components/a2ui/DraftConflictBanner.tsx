'use client';

import { useEffect, useRef } from 'react';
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
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const scrolledOnceRef = useRef<string | null>(null);

  useEffect(() => {
    if (scrolledOnceRef.current === surfaceId) return;
    scrolledOnceRef.current = surfaceId;
    scrollElementIntoViewIfNeeded(bannerRef.current, 'nearest');
  }, [surfaceId]);

  const keepClass = variant === 'lesson' ? 'btn-primary' : 'btn-secondary';
  const otherClass = variant === 'lesson' ? 'btn-secondary' : 'btn-quiet';

  return (
    <div
      ref={bannerRef}
      role="alert"
      data-testid="draft-conflict-banner"
      data-surface-id={surfaceId}
      className="panel mb-4 border-warn p-4 text-ui"
    >
      <p className="font-medium text-ink">{CONFLICT_HEADING}</p>
      <p className="mt-1 text-ink-muted">{CONFLICT_BODY}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onKeepLocal}
          data-testid="conflict-keep-local"
          className={keepClass}
        >
          {CONFLICT_KEEP_LOCAL_LABEL}
        </button>
        <button
          type="button"
          onClick={onUseOther}
          data-testid="conflict-use-server"
          className={otherClass}
        >
          {CONFLICT_USE_OTHER_LABEL}
        </button>
      </div>
    </div>
  );
}
