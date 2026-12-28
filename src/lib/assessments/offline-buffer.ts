'use client';

import { isBrowserDraftStorageLocked } from '@/lib/auth/client-storage';

export interface AttemptOfflineEntry {
  itemPosition: number;
  selectedOptionId: string | null;
  flagged: boolean;
  sequenceRev: number;
  updatedAt: string;
  confirmed: boolean;
  answerUpdatedAtMs?: number | null;
  flagUpdatedAtMs?: number | null;
  answerConfirmed?: boolean;
  flagConfirmed?: boolean;
  serverConfirmedOptionId?: string | null;
}

export type AttemptOfflineBuffer = Record<string, AttemptOfflineEntry>;

export interface ExpiredUnsavedAnswer {
  itemPosition: number;
  selectedOptionId: string;
}

export interface AttemptLocalState {
  currentPosition: number;
  mode: 'question' | 'review';
  expiresAtMs: number | null;
  serverOffsetMs: number | null;
  updatedAt: string;
}

export function isEntryAnswerConfirmed(entry: AttemptOfflineEntry): boolean {
  return entry.answerConfirmed ?? entry.confirmed;
}

export function isEntryFlagConfirmed(entry: AttemptOfflineEntry): boolean {
  return entry.flagConfirmed ?? entry.confirmed;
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

export function getAttemptExpiredUnsavedStorageKey(learnerId: string, attemptId: string): string {
  return `introspect:attempt-expired-unsaved:${learnerId}:${attemptId}`;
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

  const hasIndependentTimestamps =
    entry.answerUpdatedAtMs !== undefined ||
    entry.flagUpdatedAtMs !== undefined ||
    existing?.answerUpdatedAtMs !== undefined ||
    existing?.flagUpdatedAtMs !== undefined;

  let merged: AttemptOfflineEntry;

  if (!hasIndependentTimestamps) {
    // Legacy strictly-monotonic sequenceRev guard
    if (
      existing &&
      (entry.sequenceRev < existing.sequenceRev ||
        (entry.sequenceRev === existing.sequenceRev && existing.confirmed && !entry.confirmed))
    ) {
      return current;
    }
    merged = entry;
  } else {
    const existingAnsMs = existing?.answerUpdatedAtMs ?? null;
    const incomingAnsMs = entry.answerUpdatedAtMs ?? null;
    const existingAnsConfirmed = existing ? isEntryAnswerConfirmed(existing) : true;
    const incomingAnsConfirmed = isEntryAnswerConfirmed(entry);

    let selectedOptionId = entry.selectedOptionId;
    let answerUpdatedAtMs = incomingAnsMs;
    let answerConfirmed = incomingAnsConfirmed;

    if (existing) {
      if (existingAnsMs !== null && (incomingAnsMs === null || incomingAnsMs < existingAnsMs)) {
        selectedOptionId = existing.selectedOptionId;
        answerUpdatedAtMs = existingAnsMs;
        answerConfirmed = existingAnsConfirmed;
      } else if (
        existingAnsMs !== null &&
        incomingAnsMs === existingAnsMs &&
        existingAnsConfirmed &&
        !incomingAnsConfirmed
      ) {
        selectedOptionId = existing.selectedOptionId;
        answerUpdatedAtMs = existingAnsMs;
        answerConfirmed = true;
      }
    }

    const existingFlagMs = existing?.flagUpdatedAtMs ?? null;
    const incomingFlagMs = entry.flagUpdatedAtMs ?? null;
    const existingFlagConfirmed = existing ? isEntryFlagConfirmed(existing) : true;
    const incomingFlagConfirmed = isEntryFlagConfirmed(entry);

    let flagged = entry.flagged;
    let flagUpdatedAtMs = incomingFlagMs;
    let flagConfirmed = incomingFlagConfirmed;

    if (existing) {
      if (existingFlagMs !== null && (incomingFlagMs === null || incomingFlagMs < existingFlagMs)) {
        flagged = existing.flagged;
        flagUpdatedAtMs = existingFlagMs;
        flagConfirmed = existingFlagConfirmed;
      } else if (
        existingFlagMs !== null &&
        incomingFlagMs === existingFlagMs &&
        existingFlagConfirmed &&
        !incomingFlagConfirmed
      ) {
        flagged = existing.flagged;
        flagUpdatedAtMs = existingFlagMs;
        flagConfirmed = true;
      }
    }

    const serverConfirmedOptionId =
      entry.serverConfirmedOptionId !== undefined
        ? entry.serverConfirmedOptionId
        : (existing?.serverConfirmedOptionId ?? null);

    merged = {
      itemPosition: entry.itemPosition,
      selectedOptionId,
      flagged,
      sequenceRev: Math.max(entry.sequenceRev, existing?.sequenceRev ?? 0),
      updatedAt: entry.updatedAt,
      confirmed: answerConfirmed && flagConfirmed,
      answerUpdatedAtMs,
      flagUpdatedAtMs,
      answerConfirmed,
      flagConfirmed,
      serverConfirmedOptionId,
    };
  }

  const next: AttemptOfflineBuffer = {
    ...current,
    [key]: merged,
  };

  if (storage && learnerId && attemptId && !isBrowserDraftStorageLocked()) {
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
  confirmedSequenceRev: number,
  options?: {
    kind?: 'answer' | 'flag' | 'both';
    confirmedTimestampMs?: number | null;
    serverConfirmedOptionId?: string | null;
  }
): AttemptOfflineBuffer {
  const storage = getSafeStorage();
  const current = readAttemptOfflineBuffer(learnerId, attemptId);
  const key = String(itemPosition);
  const existing = current[key];
  if (!existing) return current;

  const kind = options?.kind ?? 'both';
  let answerConfirmed = isEntryAnswerConfirmed(existing);
  let flagConfirmed = isEntryFlagConfirmed(existing);
  let serverConfirmedOptionId = existing.serverConfirmedOptionId;

  if (kind === 'both') {
    if (existing.sequenceRev > confirmedSequenceRev) {
      return current;
    }
    answerConfirmed = true;
    flagConfirmed = true;
    if (options?.serverConfirmedOptionId !== undefined) {
      serverConfirmedOptionId = options.serverConfirmedOptionId;
    }
  } else if (kind === 'answer') {
    const existingAnsMs = existing.answerUpdatedAtMs ?? null;
    const confirmedTs = options?.confirmedTimestampMs ?? null;
    if (confirmedTs !== null && existingAnsMs !== null && existingAnsMs > confirmedTs) {
      if (options?.serverConfirmedOptionId !== undefined) {
        serverConfirmedOptionId = options.serverConfirmedOptionId;
      } else {
        return current;
      }
    } else if (confirmedTs === null && existing.sequenceRev > confirmedSequenceRev) {
      return current;
    } else {
      answerConfirmed = true;
      if (options?.serverConfirmedOptionId !== undefined) {
        serverConfirmedOptionId = options.serverConfirmedOptionId;
      }
    }
  } else if (kind === 'flag') {
    const existingFlagMs = existing.flagUpdatedAtMs ?? null;
    const confirmedTs = options?.confirmedTimestampMs ?? null;
    if (confirmedTs !== null && existingFlagMs !== null && existingFlagMs > confirmedTs) {
      return current;
    }
    if (confirmedTs === null && existing.sequenceRev > confirmedSequenceRev) {
      return current;
    }
    flagConfirmed = true;
  }

  const next: AttemptOfflineBuffer = {
    ...current,
    [key]: {
      ...existing,
      confirmed: answerConfirmed && flagConfirmed,
      answerConfirmed,
      flagConfirmed,
      ...(serverConfirmedOptionId !== undefined ? { serverConfirmedOptionId } : {}),
    },
  };

  if (storage && learnerId && attemptId && !isBrowserDraftStorageLocked()) {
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
    .filter((entry) => !entry.confirmed || !isEntryAnswerConfirmed(entry) || !isEntryFlagConfirmed(entry))
    .sort((a, b) => a.itemPosition - b.itemPosition);
}

export function getUnconfirmedAnswerOfflineEntries(
  learnerId: string,
  attemptId: string
): AttemptOfflineEntry[] {
  const current = readAttemptOfflineBuffer(learnerId, attemptId);
  return Object.values(current)
    .filter((entry) => !isEntryAnswerConfirmed(entry) && entry.selectedOptionId !== null)
    .sort((a, b) => a.itemPosition - b.itemPosition);
}

export function getUnconfirmedFlagOfflineEntries(
  learnerId: string,
  attemptId: string
): AttemptOfflineEntry[] {
  const current = readAttemptOfflineBuffer(learnerId, attemptId);
  return Object.values(current)
    .filter((entry) => !isEntryFlagConfirmed(entry))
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

export function writeAttemptExpiredUnsavedAnswers(
  learnerId: string,
  attemptId: string,
  answers: readonly ExpiredUnsavedAnswer[]
): void {
  if (isBrowserDraftStorageLocked()) return;
  const storage = getSafeStorage();
  if (!storage || !learnerId || !attemptId) return;
  const key = getAttemptExpiredUnsavedStorageKey(learnerId, attemptId);
  try {
    if (answers.length === 0) {
      storage.removeItem(key);
      return;
    }
    const normalized = Array.from(
      new Map(
        answers
          .filter(
            (a) =>
              Number.isInteger(a.itemPosition) &&
              a.itemPosition >= 0 &&
              typeof a.selectedOptionId === 'string' &&
              a.selectedOptionId.length > 0
          )
          .map((a) => [a.itemPosition, { itemPosition: a.itemPosition, selectedOptionId: a.selectedOptionId }])
      ).values()
    ).sort((a, b) => a.itemPosition - b.itemPosition);
    storage.setItem(key, JSON.stringify(normalized));
  } catch {
    // Ignore storage errors
  }
}

export function readAttemptExpiredUnsavedAnswers(
  learnerId: string,
  attemptId: string
): ExpiredUnsavedAnswer[] {
  const storage = getSafeStorage();
  if (!storage || !learnerId || !attemptId) return [];
  try {
    const raw = storage.getItem(getAttemptExpiredUnsavedStorageKey(learnerId, attemptId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is ExpiredUnsavedAnswer =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          Number.isInteger((entry as { itemPosition?: unknown }).itemPosition) &&
          (entry as { itemPosition: number }).itemPosition >= 0 &&
          typeof (entry as { selectedOptionId?: unknown }).selectedOptionId === 'string' &&
          (entry as { selectedOptionId: string }).selectedOptionId.length > 0
      )
      .sort((a, b) => a.itemPosition - b.itemPosition);
  } catch {
    return [];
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
  if (isBrowserDraftStorageLocked()) return null;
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
  if (isBrowserDraftStorageLocked()) return;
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
