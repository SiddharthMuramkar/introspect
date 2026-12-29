'use client';

import { useEffect } from 'react';

export const OVERVIEW_LOOKUP_STORAGE_KEY = 'introspect:overview-lookup:v1';

export interface OverviewLookupState {
  section: 'words' | 'differences';
  diffId?: string;
  scrollY: number;
}

export function saveOverviewLookupState(
  state: OverviewLookupState,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const target = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : null);
  if (!target) return;
  try {
    target.setItem(
      OVERVIEW_LOOKUP_STORAGE_KEY,
      JSON.stringify({
        section: state.section,
        ...(state.diffId ? { diffId: state.diffId } : {}),
        scrollY: Number.isFinite(state.scrollY) ? Math.max(0, Math.round(state.scrollY)) : 0,
      })
    );
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function consumeOverviewLookupState(
  storage?: Pick<Storage, 'getItem' | 'removeItem'> | null
): OverviewLookupState | null {
  const target = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : null);
  if (!target) return null;
  try {
    const raw = target.getItem(OVERVIEW_LOOKUP_STORAGE_KEY);
    if (!raw) return null;
    target.removeItem(OVERVIEW_LOOKUP_STORAGE_KEY);
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.section !== 'words' && obj.section !== 'differences') return null;
    const scrollY =
      typeof obj.scrollY === 'number' && Number.isFinite(obj.scrollY)
        ? Math.max(0, obj.scrollY)
        : 0;
    const diffId =
      typeof obj.diffId === 'string' && obj.diffId.trim().length > 0
        ? obj.diffId.trim()
        : undefined;
    return {
      section: obj.section,
      ...(diffId ? { diffId } : {}),
      scrollY,
    };
  } catch {
    return null;
  }
}

function findDetailsByTestId(testId: string): HTMLDetailsElement | null {
  const candidates = document.querySelectorAll<HTMLDetailsElement>('details[data-testid]');
  for (const el of candidates) {
    if (el.getAttribute('data-testid') === testId) {
      return el;
    }
  }
  return null;
}

/**
 * Records which lookup row ("Exam words" or "Where the exam guide and today's docs differ"),
 * optional difference entry, and scroll position were active when a Learner clicks a Step link,
 * and restores that open row + entry + scroll position when returning via browser Back.
 */
export function OverviewLookupRestoration() {
  useEffect(() => {
    const restoreIfNeeded = () => {
      const saved = consumeOverviewLookupState();
      if (!saved) return;

      const sectionEl = findDetailsByTestId(`overview-section-${saved.section}`);
      if (sectionEl) {
        sectionEl.open = true;
      }
      if (saved.section === 'differences' && saved.diffId) {
        const diffEl = findDetailsByTestId(`guide-diff-item-${saved.diffId}`);
        if (diffEl) {
          diffEl.open = true;
        }
      }

      const applyScroll = () => {
        window.scrollTo({ top: saved.scrollY, left: 0, behavior: 'auto' });
      };
      requestAnimationFrame(() => {
        applyScroll();
        requestAnimationFrame(applyScroll);
      });
    };

    const handleClick = (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLAnchorElement>('a[data-overview-lookup-link]');
      if (!anchor) return;
      const section = anchor.getAttribute('data-overview-lookup-link');
      if (section !== 'words' && section !== 'differences') return;
      const diffId = anchor.getAttribute('data-lookup-diff-id') ?? undefined;
      saveOverviewLookupState({
        section,
        ...(diffId ? { diffId } : {}),
        scrollY: window.scrollY,
      });
    };

    restoreIfNeeded();
    document.addEventListener('click', handleClick, true);
    window.addEventListener('pageshow', restoreIfNeeded);
    return () => {
      document.removeEventListener('click', handleClick, true);
      window.removeEventListener('pageshow', restoreIfNeeded);
    };
  }, []);

  return null;
}
