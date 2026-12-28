export interface TutorScrollEndMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  /** `endMarkerRect.bottom - containerRect.bottom`, when an end marker element exists. */
  endBottomOffsetFromContainerBottom?: number | null;
  thresholdPx?: number;
}

/**
 * Returns true when the Tutor transcript container is positioned at or near the bottom
 * (so streaming replies should keep following), and false once the learner scrolls up.
 */
export function isScrolledNearEnd(metrics: TutorScrollEndMetrics): boolean {
  const threshold = metrics.thresholdPx ?? 24;
  if (metrics.scrollHeight <= metrics.clientHeight + 2) {
    return true;
  }
  if (
    typeof metrics.endBottomOffsetFromContainerBottom === 'number' &&
    Number.isFinite(metrics.endBottomOffsetFromContainerBottom)
  ) {
    return metrics.endBottomOffsetFromContainerBottom <= threshold;
  }
  const distanceFromBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
  return distanceFromBottom <= threshold;
}

export function measureTutorScrolledNearEnd(
  container: HTMLElement | null,
  endMarker: HTMLElement | null,
  thresholdPx = 24
): boolean {
  if (!container) return true;
  const endOffset = endMarker
    ? endMarker.getBoundingClientRect().bottom - container.getBoundingClientRect().bottom
    : null;
  return isScrolledNearEnd({
    scrollTop: container.scrollTop,
    scrollHeight: container.scrollHeight,
    clientHeight: container.clientHeight,
    endBottomOffsetFromContainerBottom: endOffset,
    thresholdPx,
  });
}

export interface NextTutorPinnedStateInput {
  wasPinned: boolean;
  prevScrollTop: number;
  scrollTop: number;
  nearEnd: boolean;
}

/**
 * Updates Tutor auto-follow pinned state on a `scroll` event:
 * - Reaching near the bottom always re-enables auto-follow.
 * - While pinned, only an upward scroll (`scrollTop < prevScrollTop - 1`) unpins auto-follow.
 *   Downward or stationary scroll events (such as an async scroll event from a prior
 *   auto-follow firing after React already appended new tokens or a step opener) stay pinned.
 * - While unpinned, stays unpinned until `nearEnd` is true again.
 */
export function computeNextTutorPinnedState(input: NextTutorPinnedStateInput): boolean {
  if (input.nearEnd) {
    return true;
  }
  if (!input.wasPinned) {
    return false;
  }
  return !(input.scrollTop < input.prevScrollTop - 1);
}

export interface TargetTopScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  containerTop: number;
  targetTop: number;
  topPaddingPx?: number;
}

/**
 * Computes the scrollTop that puts `target` at the top of `container` (with a small
 * top inset matching the pane's top padding), clamped strictly to `[0, maxScrollTop]`
 * so no artificial blank space is ever added.
 */
export function computeScrollTopToTopOfTarget(metrics: TargetTopScrollMetrics): number {
  const topPadding = metrics.topPaddingPx ?? 12;
  const maxScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const desired = metrics.scrollTop + (metrics.targetTop - metrics.containerTop) - topPadding;
  return Math.max(0, Math.min(maxScrollTop, Math.round(desired)));
}

export interface MinimalRevealScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  viewTop: number;
  viewBottom: number;
  targetTop: number;
  targetBottom: number;
  marginPx?: number;
}

/**
 * Computes the minimal new `scrollTop` needed to reveal the whole `target` element inside
 * `[viewTop, viewBottom]`, or returns `null` if the entire element is ALREADY visible
 * (so the page does not move at all).
 */
export function computeMinimalRevealScrollTop(
  metrics: MinimalRevealScrollMetrics
): number | null {
  const {
    scrollTop,
    scrollHeight,
    clientHeight,
    viewTop,
    viewBottom,
    targetTop,
    targetBottom,
    marginPx = 12,
  } = metrics;

  // Already completely visible inside the viewport/container -> do not move at all!
  if (targetTop >= viewTop && targetBottom <= viewBottom) {
    return null;
  }

  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const viewHeight = Math.max(0, viewBottom - viewTop);
  const targetHeight = Math.max(0, targetBottom - targetTop);

  if (targetBottom > viewBottom) {
    const neededDown = targetBottom - viewBottom + marginPx;
    const maxWithoutClippingTop = Math.max(0, targetTop - viewTop - marginPx);
    const delta =
      targetHeight + marginPx * 2 <= viewHeight
        ? neededDown
        : Math.min(neededDown, maxWithoutClippingTop);
    if (delta <= 0) return null;
    const next = Math.min(maxScrollTop, Math.round(scrollTop + delta));
    return next === Math.round(scrollTop) ? null : next;
  }

  if (targetTop < viewTop) {
    const neededUp = viewTop - targetTop + marginPx;
    const next = Math.max(0, Math.round(scrollTop - neededUp));
    return next === Math.round(scrollTop) ? null : next;
  }

  return null;
}

export function findVerticalScrollContainer(el: HTMLElement): HTMLElement | null {
  if (typeof window === 'undefined') return null;
  let cur = el.parentElement;
  while (cur) {
    const style = window.getComputedStyle(cur);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      cur.scrollHeight > cur.clientHeight + 1
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Scrolls just enough to show all `elements` together, or not at all if they are visible already.
 * If they don't fit, the top of the first one stays in view.
 */
export function revealElements(elements: ReadonlyArray<HTMLElement | null>): void {
  const targets = elements.filter((el): el is HTMLElement => el !== null && el.isConnected);
  const docEl = typeof document === 'undefined' ? null : document.scrollingElement;
  if (targets.length === 0 || !docEl) return;
  const rects = targets.map((el) => el.getBoundingClientRect());
  const target = {
    targetTop: Math.min(...rects.map((r) => r.top)),
    targetBottom: Math.max(...rects.map((r) => r.bottom)),
  };
  const container = findVerticalScrollContainer(targets[0]);
  if (container) {
    const view = container.getBoundingClientRect();
    const nextTop = computeMinimalRevealScrollTop({
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
      viewTop: view.top,
      viewBottom: view.bottom,
      ...target,
    });
    if (nextTop !== null) container.scrollTop = nextTop;
    return;
  }
  const nextTop = computeMinimalRevealScrollTop({
    scrollTop: window.scrollY,
    scrollHeight: docEl.scrollHeight,
    clientHeight: window.innerHeight,
    viewTop: 0,
    viewBottom: window.innerHeight,
    ...target,
  });
  if (nextTop !== null) window.scrollTo({ top: nextTop, behavior: 'auto' });
}
