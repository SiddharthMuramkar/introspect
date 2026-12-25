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

/**
 * Keys offline assessment response buffers under `introspect:` scoped to both
 * `learnerId` and `attemptId` so `purgeBrowserDraftStorage()` on sign-out wipes
 * them automatically and separate learners on the same device never collide.
 */
export function getAttemptBufferStorageKey(learnerId: string, attemptId: string): string {
  return `introspect:attempt:${learnerId}:${attemptId}`;
}

function getSafeStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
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
