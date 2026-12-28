import { ACTIVE_LEARNER_STORAGE_KEY } from '@/lib/a2ui/draft-sync';
import { isBrowserDraftStorageLocked } from '@/lib/auth/client-storage';

/**
 * All keys start with `introspect:` so `purgeBrowserDraftStorage()` and
 * `ensureBrowserDraftScopeForLearner()` automatically clear them on sign-out
 * or learner account switch.
 */
const LESSON_COMPOSER_PREFIX = 'introspect:composer:lesson:' as const;
const DEBRIEF_COMPOSER_PREFIX = 'introspect:composer:debrief:' as const;
const DEBRIEF_FOCUS_PREFIX = 'introspect:debrief-focus:' as const;

function resolveStorage(override?: Storage): Storage | undefined {
  if (override) return override;
  return typeof window !== 'undefined' ? window.localStorage : undefined;
}

export function readActiveBrowserLearnerId(storageOverride?: Storage): string | null {
  const storage = resolveStorage(storageOverride);
  if (!storage) return null;
  try {
    const val = storage.getItem(ACTIVE_LEARNER_STORAGE_KEY);
    return val && val.trim().length > 0 ? val : null;
  } catch {
    return null;
  }
}

export function makeLessonComposerDraftKey(learnerId: string, lessonId: string): string {
  return `${LESSON_COMPOSER_PREFIX}${encodeURIComponent(learnerId)}:${encodeURIComponent(lessonId)}`;
}

export function makeDebriefComposerDraftKey(learnerId: string, attemptId: string): string {
  return `${DEBRIEF_COMPOSER_PREFIX}${encodeURIComponent(learnerId)}:${encodeURIComponent(attemptId)}`;
}

export function makeDebriefFocusStorageKey(learnerId: string, attemptId: string): string {
  return `${DEBRIEF_FOCUS_PREFIX}${encodeURIComponent(learnerId)}:${encodeURIComponent(attemptId)}`;
}

export function readComposerDraft(key: string, storageOverride?: Storage): string | null {
  const storage = resolveStorage(storageOverride);
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    if (raw === null || raw.length === 0) return null;
    return raw;
  } catch {
    return null;
  }
}

export function writeComposerDraft(
  key: string,
  text: string,
  storageOverride?: Storage
): void {
  if (isBrowserDraftStorageLocked()) return;
  const storage = resolveStorage(storageOverride);
  if (!storage || !key) return;
  try {
    if (text.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, text);
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function clearComposerDraft(key: string, storageOverride?: Storage): void {
  const storage = resolveStorage(storageOverride);
  if (!storage || !key) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Decides whether clicking a box-filling button (such as a missed question chip or
 * scenario review button) should put its prepared sentence into the message box.
 * Replaces ONLY if the box is empty or holds an unmodified prepared sentence;
 * preserves whatever the learner typed or edited.
 */
export function decidePreparedPromptUpdate(params: {
  currentText: string;
  isPrepared: boolean;
  nextPreparedPrompt: string;
}): { text: string; isPrepared: boolean; replaced: boolean } {
  const { currentText, isPrepared, nextPreparedPrompt } = params;
  if (currentText.trim().length === 0 || isPrepared) {
    return {
      text: nextPreparedPrompt,
      isPrepared: true,
      replaced: true,
    };
  }
  return {
    text: currentText,
    isPrepared: false,
    replaced: false,
  };
}

/**
 * Reads the persisted focused question position for a Debrief page:
 * - `number`: learner last chose that item position
 * - `null`: learner explicitly closed the focused question
 * - `undefined`: no saved choice yet on this device
 */
export function readDebriefFocusedItem(
  key: string,
  storageOverride?: Storage
): number | null | undefined {
  const storage = resolveStorage(storageOverride);
  if (!storage || !key) return undefined;
  try {
    const raw = storage.getItem(key);
    if (raw === null) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;
    const rec = parsed as { itemPosition?: unknown };
    if (rec.itemPosition === null) return null;
    if (
      typeof rec.itemPosition === 'number' &&
      Number.isInteger(rec.itemPosition) &&
      rec.itemPosition >= 0
    ) {
      return rec.itemPosition;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function writeDebriefFocusedItem(
  key: string,
  itemPosition: number | null,
  storageOverride?: Storage
): void {
  if (isBrowserDraftStorageLocked()) return;
  const storage = resolveStorage(storageOverride);
  if (!storage || !key) return;
  try {
    storage.setItem(key, JSON.stringify({ itemPosition }));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Produces a relative URL (pathname + search + hash) with `?focusItem=` updated
 * to `itemPosition`, or removed cleanly when `itemPosition === null`.
 */
export function urlWithDebriefFocusItem(
  hrefOrPath: string,
  itemPosition: number | null
): string {
  const url = new URL(hrefOrPath, 'https://introspect.local');
  if (itemPosition === null) {
    url.searchParams.delete('focusItem');
  } else {
    url.searchParams.set('focusItem', String(itemPosition));
  }
  const search = url.searchParams.toString();
  return `${url.pathname}${search ? `?${search}` : ''}${url.hash}`;
}
