'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

const MAX_TRACKED_RENDER_IDS = 200;
const seenRenderIds = new Set<string>();

export function shouldRefreshStaleRenderId(renderId: string): boolean {
  return Boolean(renderId) && seenRenderIds.has(renderId);
}

export function markRenderIdSeen(renderId: string): void {
  if (!renderId) return;
  if (seenRenderIds.size >= MAX_TRACKED_RENDER_IDS) {
    seenRenderIds.clear();
  }
  seenRenderIds.add(renderId);
}

export function resetSeenRenderIds(): void {
  seenRenderIds.clear();
}

export interface RefreshOnBackNavigationProps {
  renderId: string;
}

/**
 * Keeps Server Component progress pages (`/course`, `/topics/[topicId]`, `/mocks`)
 * fresh after browser Back/Forward with bfcache BOTH on and off:
 * - bfcache ON: listens for `pageshow` (`event.persisted === true`) and triggers `router.refresh()`.
 * - bfcache OFF (Next.js App Router client cache): detects a re-mounted cached RSC payload via
 *   its previously seen server `renderId` and triggers `router.refresh()` once.
 * - Cross-tab return: refreshes when returning to a previously hidden tab.
 */
export function RefreshOnBackNavigation({ renderId }: RefreshOnBackNavigationProps) {
  const router = useRouter();
  const wasHiddenRef = useRef<boolean>(false);

  useEffect(() => {
    const mountedPathname =
      typeof window !== 'undefined' ? window.location.pathname : '';

    let markTimer: ReturnType<typeof setTimeout> | null = null;

    if (shouldRefreshStaleRenderId(renderId)) {
      router.refresh();
    } else {
      // Defer marking past StrictMode's synchronous double-mount so initial loads never double-fetch.
      markTimer = setTimeout(() => {
        markTimer = null;
        markRenderIdSeen(renderId);
      }, 0);
    }

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        router.refresh();
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHiddenRef.current = true;
      } else if (document.visibilityState === 'visible' && wasHiddenRef.current) {
        wasHiddenRef.current = false;
        router.refresh();
      }
    };

    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (markTimer !== null) {
        clearTimeout(markTimer);
      }
      // If leaving this route immediately (faster than setTimeout 0), still record renderId as seen
      // so returning via Back refreshes the stale Router Cache entry.
      if (typeof window !== 'undefined' && window.location.pathname !== mountedPathname) {
        markRenderIdSeen(renderId);
      }
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [renderId, router]);

  return null;
}
