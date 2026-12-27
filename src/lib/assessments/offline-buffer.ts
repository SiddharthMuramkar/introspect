'use client';

export interface AttemptOfflineEntry {
  itemPosition: number;
  selectedOptionId: string | null;
  flagged: boolean;
  sequenceRev: number;
  updatedAt: string;
  confirmed: boolean;
}

export type AttemptOfflineBuffer = Record<string, AttemptOfflineEntry>;

export interface AttemptLocalState {
  currentPosition: number;
  mode: 'question' | 'review';
  expiresAtMs: number | null;
  serverOffsetMs: number | null;
  updatedAt: string;
}

/**
 * Keys offline assessment response buffers under `introspect:` scoped to both
 * `learnerId` and `attemptId` so `purgeBrowserDraftStorage()` on sign-out wipes
 * them automatically and separate learners on the same device never collide.
 */
export function getAttemptBufferStorageKey(learnerId: string, attemptId: string): string {
  return `introspect:attempt:${learnerId}:${attemptId}`;
}

export function getAttemptStateStorageKey(learnerId: string, attemptId: string): string {
  return `introspect:attempt-state:${learnerId}:${attemptId}`;
}

export function getAttemptFreshStartStorageKey(attemptId: string): string {
  return `introspect:attempt-fresh-start:${attemptId}`;
}

function getSafeStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function getSafeSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readAttemptOfflineBuffer(
  learnerId: string,
  attemptId: string
): AttemptOfflineBuffer {
  const storage = getSafeStorage();
  if (!storage || !learnerId || !attemptId) return {};
  try {
    const raw = storage.getItem(getAttemptBufferStorageKey(learnerId, attemptId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as AttemptOfflineBuffer;
  } catch {
    return {};
  }
}

export function writeAttemptOfflineEntry(
  learnerId: string,
  attemptId: string,
  entry: AttemptOfflineEntry
): AttemptOfflineBuffer {
  const storage = getSafeStorage();
  const current = readAttemptOfflineBuffer(learnerId, attemptId);
  const key = String(entry.itemPosition);
  const existing = current[key];

  // Maintain strict monotonicity locally and never let an unconfirmed local write
  // clobber a server-confirmed entry at the same revision.
  if (
    existing &&
    (entry.sequenceRev < existing.sequenceRev ||
      (entry.sequenceRev === existing.sequenceRev && existing.confirmed && !entry.confirmed))
  ) {
    return current;
  }

  const next: AttemptOfflineBuffer = {
    ...current,
    [key]: entry,
  };

  if (storage && learnerId && attemptId) {
    try {
      storage.setItem(getAttemptBufferStorageKey(learnerId, attemptId), JSON.stringify(next));
    } catch {
      // Ignore quota errors cleanly
    }
  }
  return next;
}

export function markAttemptOfflineEntryConfirmed(
  learnerId: string,
  attemptId: string,
  itemPosition: number,
  confirmedSequenceRev: number
): AttemptOfflineBuffer {
  const storage = getSafeStorage();
  const current = readAttemptOfflineBuffer(learnerId, attemptId);
  const key = String(itemPosition);
  const existing = current[key];
  if (!existing || existing.sequenceRev > confirmedSequenceRev) {
    return current;
  }

  const next: AttemptOfflineBuffer = {
    ...current,
    [key]: {
      ...existing,
      confirmed: true,
    },
  };

  if (storage && learnerId && attemptId) {
    try {
      storage.setItem(getAttemptBufferStorageKey(learnerId, attemptId), JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }
  return next;
}

export function getUnconfirmedOfflineEntries(
  learnerId: string,
  attemptId: string
): AttemptOfflineEntry[] {
  const current = readAttemptOfflineBuffer(learnerId, attemptId);
  return Object.values(current)
    .filter((entry) => !entry.confirmed)
    .sort((a, b) => a.itemPosition - b.itemPosition);
}

export function clearAttemptOfflineBuffer(learnerId: string, attemptId: string): void {
  const storage = getSafeStorage();
  if (!storage || !learnerId || !attemptId) return;
  try {
    storage.removeItem(getAttemptBufferStorageKey(learnerId, attemptId));
  } catch {
    // Ignore storage errors
  }
}

export function readAttemptLocalState(
  learnerId: string,
  attemptId: string
): AttemptLocalState | null {
  const storage = getSafeStorage();
  if (!storage || !learnerId || !attemptId) return null;
  try {
    const raw = storage.getItem(getAttemptStateStorageKey(learnerId, attemptId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    const currentPosition =
      typeof rec.currentPosition === 'number' &&
      Number.isInteger(rec.currentPosition) &&
      rec.currentPosition >= 0
        ? rec.currentPosition
        : 0;
    const mode = rec.mode === 'review' ? 'review' : 'question';
    const expiresAtMs =
      typeof rec.expiresAtMs === 'number' && Number.isFinite(rec.expiresAtMs)
        ? rec.expiresAtMs
        : null;
    const serverOffsetMs =
      typeof rec.serverOffsetMs === 'number' && Number.isFinite(rec.serverOffsetMs)
        ? rec.serverOffsetMs
        : null;
    const updatedAt = typeof rec.updatedAt === 'string' ? rec.updatedAt : '';
    return {
      currentPosition,
      mode,
      expiresAtMs,
      serverOffsetMs,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export function writeAttemptLocalState(
  learnerId: string,
  attemptId: string,
  patch: Partial<Omit<AttemptLocalState, 'updatedAt'>>
): AttemptLocalState | null {
  const storage = getSafeStorage();
  if (!storage || !learnerId || !attemptId) return null;
  const existing = readAttemptLocalState(learnerId, attemptId);
  const next: AttemptLocalState = {
    currentPosition:
      typeof patch.currentPosition === 'number' &&
      Number.isInteger(patch.currentPosition) &&
      patch.currentPosition >= 0
        ? patch.currentPosition
        : (existing?.currentPosition ?? 0),
    mode: patch.mode ?? existing?.mode ?? 'question',
    expiresAtMs:
      patch.expiresAtMs !== undefined ? patch.expiresAtMs : (existing?.expiresAtMs ?? null),
    serverOffsetMs:
      patch.serverOffsetMs !== undefined
        ? patch.serverOffsetMs
        : (existing?.serverOffsetMs ?? null),
    updatedAt: new Date().toISOString(),
  };
  try {
    storage.setItem(getAttemptStateStorageKey(learnerId, attemptId), JSON.stringify(next));
  } catch {
    // Ignore quota errors cleanly
  }
  return next;
}

export function clearAttemptLocalState(learnerId: string, attemptId: string): void {
  const storage = getSafeStorage();
  if (!storage || !learnerId || !attemptId) return;
  try {
    storage.removeItem(getAttemptStateStorageKey(learnerId, attemptId));
  } catch {
    // Ignore storage errors
  }
}

const FRESH_START_TTL_MS = 60_000;

export function markAttemptFreshStart(attemptId: string): void {
  const storage = getSafeSessionStorage();
  if (!storage || !attemptId) return;
  try {
    storage.setItem(getAttemptFreshStartStorageKey(attemptId), String(Date.now()));
  } catch {
    // Ignore storage errors
  }
}

export function consumeAttemptFreshStart(attemptId: string): boolean {
  const storage = getSafeSessionStorage();
  if (!storage || !attemptId) return false;
  const key = getAttemptFreshStartStorageKey(attemptId);
  try {
    const raw = storage.getItem(key);
    if (!raw) return false;
    storage.removeItem(key);
    const ts = Number.parseInt(raw, 10);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts <= FRESH_START_TTL_MS && ts - Date.now() <= FRESH_START_TTL_MS;
  } catch {
    return false;
  }
}
