import { canonicalDeepEqual } from '@/lib/a2ui/draft-sync';
export {
  DOUBLE_CLICK_GUARD_MS,
  createDoubleClickGuard,
  type DoubleClickGuard,
} from '@/lib/ui/double-click-guard';

export const LESSON_NO_ANSWER_MESSAGE =
  'No answer from the server. Press the button again.' as const;
export const QUIZ_CHECKING_AGAIN_MESSAGE =
  "We don't know yet if your answer arrived. Checking again." as const;
export const QUIZ_NOT_CHECKED_MESSAGE =
  "Your answer wasn't checked. Try again." as const;
export const SIGNED_OUT_MESSAGE_FULL = "You're signed out. Sign in to go on." as const;

export const CONFLICT_HEADING =
  'You changed this in another tab or on another computer.' as const;
export const CONFLICT_BODY =
  "The version you see here isn't saved yet. Choose which one to keep." as const;
export const CONFLICT_KEEP_LOCAL_LABEL = 'Keep this version' as const;
export const CONFLICT_USE_OTHER_LABEL = 'Use the other version' as const;

export const BUSY_GREY_DELAY_MS = 300;
export const QUIZ_RECHECK_INTERVAL_MS = 5_000;

export type LessonActionErrorKind = 'no_answer' | 'signed_out' | 'server_error';

export class LessonActionError extends Error {
  readonly kind: LessonActionErrorKind;
  readonly status?: number;

  constructor(kind: LessonActionErrorKind, message?: string, status?: number) {
    const resolvedMessage =
      kind === 'signed_out'
        ? SIGNED_OUT_MESSAGE_FULL
        : kind === 'no_answer'
          ? LESSON_NO_ANSWER_MESSAGE
          : (message && message.trim().length > 0 ? message : LESSON_NO_ANSWER_MESSAGE);
    super(resolvedMessage);
    this.name = 'LessonActionError';
    this.kind = kind;
    this.status = status;
  }
}

export function isLessonActionError(err: unknown): err is LessonActionError {
  return (
    err instanceof LessonActionError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { name?: unknown }).name === 'LessonActionError' &&
      typeof (err as { kind?: unknown }).kind === 'string')
  );
}

const BROWSER_NETWORK_ERROR_RE =
  /failed to fetch|load failed|networkerror|network request failed|fetch failed|the internet connection appears to be offline|aborted|timed out|timeout|err_network|err_connection|err_internet/i;

export function isNetworkNoAnswerError(err: unknown): boolean {
  if (isLessonActionError(err)) return err.kind === 'no_answer';
  if (err instanceof TypeError) return true;
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
    return BROWSER_NETWORK_ERROR_RE.test(err.message);
  }
  return false;
}

export function normalizeLessonActionError(
  err: unknown,
  fallbackMessage: string = LESSON_NO_ANSWER_MESSAGE
): LessonActionError {
  if (isLessonActionError(err)) return err;
  if (isNetworkNoAnswerError(err)) {
    return new LessonActionError('no_answer');
  }
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    if (!trimmed || BROWSER_NETWORK_ERROR_RE.test(trimmed)) {
      return new LessonActionError('no_answer');
    }
    if (trimmed === 'Unauthorized') {
      return new LessonActionError('signed_out', undefined, 401);
    }
    return new LessonActionError('server_error', trimmed);
  }
  return new LessonActionError('server_error', fallbackMessage);
}

/**
 * Snapshot of a draft save sent by THIS page whose HTTP reply was lost.
 * Used to recognize our own committed edit on a subsequent 409 so a page never
 * conflicts with itself after a dropped reply.
 */
export interface UnconfirmedDraftSend {
  baseRevision: number;
  patch: Record<string, unknown>;
  expectedState: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Returns true if every leaf field written by `patch` in `expectedState` equals the
 * corresponding leaf field in `serverState`.
 */
export function patchMatchesServerState(
  patch: Record<string, unknown>,
  expectedState: Record<string, unknown>,
  serverState: Record<string, unknown>
): boolean {
  const keys = Object.keys(patch);
  if (keys.length === 0) return false;
  for (const key of keys) {
    const patchVal = patch[key];
    if (patchVal === undefined) continue;
    const expectedVal = expectedState[key];
    const serverVal = serverState[key];
    if (isPlainObject(patchVal) && isPlainObject(expectedVal) && isPlainObject(serverVal)) {
      if (!patchMatchesServerState(patchVal, expectedVal, serverVal)) return false;
    } else if (!canonicalDeepEqual(expectedVal, serverVal)) {
      return false;
    }
  }
  return true;
}

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Computes the next `scrollTop` for the Lesson scroll container when a keyboard scroll
 * key is pressed while no specific control inside the page has focus.
 * Returns `null` when `key` is not a vertical scroll key.
 */
export function computeLessonPaneScrollTopForKey(
  metrics: ScrollMetrics,
  key: string,
  shiftKey: boolean
): number | null {
  const maxScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const pageDelta = Math.max(120, Math.round(metrics.clientHeight * 0.85));
  const lineDelta = 56;

  switch (key) {
    case 'PageDown':
      return Math.min(maxScrollTop, metrics.scrollTop + pageDelta);
    case 'PageUp':
      return Math.max(0, metrics.scrollTop - pageDelta);
    case ' ':
    case 'Spacebar':
      return shiftKey
        ? Math.max(0, metrics.scrollTop - pageDelta)
        : Math.min(maxScrollTop, metrics.scrollTop + pageDelta);
    case 'ArrowDown':
      return Math.min(maxScrollTop, metrics.scrollTop + lineDelta);
    case 'ArrowUp':
      return Math.max(0, metrics.scrollTop - lineDelta);
    case 'End':
      return maxScrollTop;
    case 'Home':
      return 0;
    default:
      return null;
  }
}

export function findVerticalScrollContainer(el: HTMLElement): HTMLElement | null {
  if (typeof window === 'undefined') return null;
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const style = window.getComputedStyle(cur);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      cur.scrollHeight > cur.clientHeight
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

export function isElementOutOfView(el: HTMLElement): boolean {
  if (typeof window === 'undefined') return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  const container = findVerticalScrollContainer(el);
  const bounds = container
    ? container.getBoundingClientRect()
    : { top: 0, bottom: window.innerHeight };
  return rect.top < bounds.top + 4 || rect.bottom > bounds.bottom - 4;
}

export function scrollElementIntoViewIfNeeded(
  el: HTMLElement | null | undefined,
  block: ScrollLogicalPosition = 'nearest'
): void {
  if (!el || typeof window === 'undefined') return;
  if (isElementOutOfView(el)) {
    el.scrollIntoView?.({ block, behavior: 'auto' });
  }
}

/**
 * Moves focus to `el` after an activity button press:
 * - Scrolls only when `el` is outside the visible viewport/scroll container (unless `scroll: 'never'`).
 * - When `fromPointer` is true (mouse/touch click), suppresses any synthetic `:focus-visible`
 *   outline via `data-pointer-focus="true"` until blur or next keyboard keydown, while still
 *   keeping keyboard Tab order anchored at `el`.
 */
export function focusElementAfterAction(
  el: HTMLElement | null | undefined,
  options?: {
    fromPointer?: boolean;
    scroll?: 'if-needed' | 'never';
    block?: ScrollLogicalPosition;
  }
): void {
  if (!el || typeof document === 'undefined') return;
  const scrollMode = options?.scroll ?? 'if-needed';
  if (scrollMode === 'if-needed') {
    scrollElementIntoViewIfNeeded(el, options?.block ?? 'nearest');
  }
  if (options?.fromPointer) {
    el.dataset.pointerFocus = 'true';
    const clear = () => {
      delete el.dataset.pointerFocus;
      el.removeEventListener('blur', clear);
      window.removeEventListener('keydown', clear, true);
    };
    el.addEventListener('blur', clear, { once: true });
    window.addEventListener('keydown', clear, { once: true, capture: true });
  } else {
    delete el.dataset.pointerFocus;
  }
  el.focus({ preventScroll: true });
}
