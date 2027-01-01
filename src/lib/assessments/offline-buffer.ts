'use client';

import { isBrowserDraftStorageLocked } from '@/lib/auth/client-storage';
import { normalizeSelectedOptionIds, sameAnswer } from './multi-response';

export interface AttemptOfflineEntry {
  itemPosition: number;
  selectedOptionId: string | null;
  selectedOptionIds?: string[] | null;
  flagged: boolean;
  sequenceRev: number;
  updatedAt: string;
  confirmed: boolean;
  answerUpdatedAtMs?: number | null;
  flagUpdatedAtMs?: number | null;
  answerConfirmed?: boolean;
  flagConfirmed?: boolean;
  serverConfirmedOptionId?: string | null;
  serverConfirmedOptionIds?: string[] | null;
  /** Click time of the answer in `serverConfirmedOptionIds`, when the server reported one. */
  serverConfirmedAnswerMs?: number | null;
  /**
   * Click time of the newest answer sent without a settled outcome. Until the server
   * reports an answer at least this new, it may hold something other than
   * `serverConfirmedOptionIds`, so a matching answer is not proof that it is saved.
   */
  uncertainAnswerSentAtMs?: number | null;
  /** Click time of the oldest such answer: the server may hold it, or any later one. */
  uncertainAnswerFirstSentAtMs?: number | null;
}

export type AttemptOfflineBuffer = Record<string, AttemptOfflineEntry>;

export interface ExpiredUnsavedAnswer {
  itemPosition: number;
  selectedOptionId: string | null;
  selectedOptionIds?: string[] | null;
  /** Click time. Tells a later visit whether the server graded this answer or a newer one. */
  answerUpdatedAtMs?: number | null;
}

export interface AttemptLocalState {
  /** `null` while only the clock was saved, because the learner has not moved yet. */
  currentPosition: number | null;
  mode: 'question' | 'review';
  expiresAtMs: number | null;
  serverOffsetMs: number | null;
  /** The newest server time this device has seen. A page sent later than this is fresh. */
  serverNowMs: number | null;
  updatedAt: string;
}

export function isEntryAnswerConfirmed(entry: AttemptOfflineEntry): boolean {
  return entry.answerConfirmed ?? entry.confirmed;
}

export function isEntryFlagConfirmed(entry: AttemptOfflineEntry): boolean {
  return entry.flagConfirmed ?? entry.confirmed;
}

export function getEntryUncertainAnswerSentAtMs(
  entry: AttemptOfflineEntry | undefined
): number | null {
  const sentAtMs = entry?.uncertainAnswerSentAtMs;
  return typeof sentAtMs === 'number' && Number.isFinite(sentAtMs) ? sentAtMs : null;
}

export function getEntryUncertainAnswerFirstSentAtMs(
  entry: AttemptOfflineEntry | undefined
): number | null {
  const sentAtMs = entry?.uncertainAnswerFirstSentAtMs;
  return typeof sentAtMs === 'number' && Number.isFinite(sentAtMs)
    ? sentAtMs
    : getEntryUncertainAnswerSentAtMs(entry);
}

export function getEntryServerAnswerMs(entry: AttemptOfflineEntry | undefined): number | null {
  const answerMs = entry?.serverConfirmedAnswerMs;
  return typeof answerMs === 'number' && Number.isFinite(answerMs) ? answerMs : null;
}

export function isEntryAnswerUnconfirmed(entry: AttemptOfflineEntry): boolean {
  if (isEntryAnswerConfirmed(entry)) return false;
  if (getEntryUncertainAnswerSentAtMs(entry) !== null) return true;
  const localSelection = normalizeSelectedOptionIds(
    entry.selectedOptionIds,
    entry.selectedOptionId
  );
  const serverConfirmed = normalizeSelectedOptionIds(
    entry.serverConfirmedOptionIds,
    entry.serverConfirmedOptionId
  );
  return !sameAnswer(localSelection, serverConfirmed);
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
    let selectedOptionIds = entry.selectedOptionIds;
    let answerUpdatedAtMs = incomingAnsMs;
    let answerConfirmed = incomingAnsConfirmed;

    if (existing) {
      if (existingAnsMs !== null && (incomingAnsMs === null || incomingAnsMs < existingAnsMs)) {
        selectedOptionId = existing.selectedOptionId;
        selectedOptionIds = existing.selectedOptionIds;
        answerUpdatedAtMs = existingAnsMs;
        answerConfirmed = existingAnsConfirmed;
      } else if (
        existingAnsMs !== null &&
        incomingAnsMs === existingAnsMs &&
        existingAnsConfirmed &&
        !incomingAnsConfirmed
      ) {
        selectedOptionId = existing.selectedOptionId;
        selectedOptionIds = existing.selectedOptionIds;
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

    // Replies can arrive late, so an older server answer never replaces a newer one.
    const existingServerAnswerMs = getEntryServerAnswerMs(existing);
    const incomingServerAnswerMs = getEntryServerAnswerMs(entry);
    const hasIncomingServerConfirmed =
      (entry.serverConfirmedOptionIds !== undefined ||
        entry.serverConfirmedOptionId !== undefined) &&
      (existingServerAnswerMs === null ||
        (incomingServerAnswerMs !== null && incomingServerAnswerMs >= existingServerAnswerMs));
    const serverConfirmedAnswerMs = hasIncomingServerConfirmed
      ? incomingServerAnswerMs
      : existingServerAnswerMs;
    const serverConfirmedOptionIds = hasIncomingServerConfirmed
      ? entry.serverConfirmedOptionIds !== undefined
        ? normalizeSelectedOptionIds(entry.serverConfirmedOptionIds, entry.serverConfirmedOptionId)
        : undefined
      : existing?.serverConfirmedOptionIds;
    const serverConfirmedOptionId = hasIncomingServerConfirmed
      ? entry.serverConfirmedOptionIds !== undefined
        ? (serverConfirmedOptionIds?.[0] ?? null)
        : (entry.serverConfirmedOptionId ?? null)
      : (existing?.serverConfirmedOptionId ?? null);

    merged = {
      itemPosition: entry.itemPosition,
      selectedOptionId,
      ...(selectedOptionIds !== undefined ? { selectedOptionIds } : {}),
      flagged,
      sequenceRev: Math.max(entry.sequenceRev, existing?.sequenceRev ?? 0),
      updatedAt: entry.updatedAt,
      confirmed: answerConfirmed && flagConfirmed,
      answerUpdatedAtMs,
      flagUpdatedAtMs,
      answerConfirmed,
      flagConfirmed,
      serverConfirmedOptionId,
      ...(serverConfirmedOptionIds !== undefined ? { serverConfirmedOptionIds } : {}),
      ...(serverConfirmedAnswerMs !== null ? { serverConfirmedAnswerMs } : {}),
    };
  }

  // Only `setAttemptOfflineUncertainAnswer` changes these, so no other write can lose them.
  const uncertainAnswerSentAtMs = getEntryUncertainAnswerSentAtMs(existing);
  const uncertainAnswerFirstSentAtMs = getEntryUncertainAnswerFirstSentAtMs(existing);
  const next: AttemptOfflineBuffer = {
    ...current,
    [key]:
      uncertainAnswerSentAtMs === null
        ? merged
        : { ...merged, uncertainAnswerSentAtMs, uncertainAnswerFirstSentAtMs },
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

/** Records the oldest and newest answer sent without a settled outcome, or clears both. */
export function setAttemptOfflineUncertainAnswer(
  learnerId: string,
  attemptId: string,
  itemPosition: number,
  sent: { firstAtMs: number; lastAtMs: number } | null
): void {
  const storage = getSafeStorage();
  const current = readAttemptOfflineBuffer(learnerId, attemptId);
  const key = String(itemPosition);
  const existing = current[key];
  if (!storage || !existing || isBrowserDraftStorageLocked()) return;
  const nextEntry: AttemptOfflineEntry = {
    ...existing,
    uncertainAnswerSentAtMs: sent?.lastAtMs,
    uncertainAnswerFirstSentAtMs: sent?.firstAtMs,
  };
  try {
    storage.setItem(
      getAttemptBufferStorageKey(learnerId, attemptId),
      JSON.stringify({ ...current, [key]: nextEntry })
    );
  } catch {
    // Ignore storage errors
  }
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
    serverConfirmedOptionIds?: string[] | null;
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
  let serverConfirmedOptionIds = existing.serverConfirmedOptionIds;
  let serverConfirmedAnswerMs = getEntryServerAnswerMs(existing);

  const applyServerConfirmedUpdate = () => {
    if (kind === 'answer') {
      const confirmedTs = options?.confirmedTimestampMs ?? null;
      if (
        serverConfirmedAnswerMs !== null &&
        (confirmedTs === null || confirmedTs < serverConfirmedAnswerMs)
      ) {
        return;
      }
      serverConfirmedAnswerMs = confirmedTs;
    }
    if (options?.serverConfirmedOptionIds !== undefined) {
      const normalized = normalizeSelectedOptionIds(
        options.serverConfirmedOptionIds,
        options.serverConfirmedOptionId
      );
      serverConfirmedOptionIds = normalized;
      serverConfirmedOptionId = normalized?.[0] ?? null;
    } else if (options?.serverConfirmedOptionId !== undefined) {
      serverConfirmedOptionId = options.serverConfirmedOptionId;
      serverConfirmedOptionIds = undefined;
    }
  };

  const hasServerConfirmedOption =
    options?.serverConfirmedOptionIds !== undefined ||
    options?.serverConfirmedOptionId !== undefined;

  if (kind === 'both') {
    if (existing.sequenceRev > confirmedSequenceRev) {
      return current;
    }
    answerConfirmed = true;
    flagConfirmed = true;
    applyServerConfirmedUpdate();
  } else if (kind === 'answer') {
    const existingAnsMs = existing.answerUpdatedAtMs ?? null;
    const confirmedTs = options?.confirmedTimestampMs ?? null;
    if (confirmedTs !== null && existingAnsMs !== null && existingAnsMs > confirmedTs) {
      if (hasServerConfirmedOption) {
        applyServerConfirmedUpdate();
      } else {
        return current;
      }
    } else if (confirmedTs === null && existing.sequenceRev > confirmedSequenceRev) {
      return current;
    } else {
      answerConfirmed = true;
      applyServerConfirmedUpdate();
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

  const nextEntry: AttemptOfflineEntry = {
    ...existing,
    confirmed: answerConfirmed && flagConfirmed,
    answerConfirmed,
    flagConfirmed,
  };
  if (serverConfirmedOptionId !== undefined) {
    nextEntry.serverConfirmedOptionId = serverConfirmedOptionId;
  }
  if (serverConfirmedOptionIds !== undefined) {
    nextEntry.serverConfirmedOptionIds = serverConfirmedOptionIds;
  } else {
    delete nextEntry.serverConfirmedOptionIds;
  }
  if (serverConfirmedAnswerMs !== null) {
    nextEntry.serverConfirmedAnswerMs = serverConfirmedAnswerMs;
  }

  const next: AttemptOfflineBuffer = {
    ...current,
    [key]: nextEntry,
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
    .filter((entry) => isEntryAnswerUnconfirmed(entry))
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

function pickClickTime(value: unknown): { answerUpdatedAtMs?: number } {
  return typeof value === 'number' && Number.isFinite(value) ? { answerUpdatedAtMs: value } : {};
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
    const byPos = new Map<number, ExpiredUnsavedAnswer>();
    for (const a of answers) {
      if (!Number.isInteger(a.itemPosition) || a.itemPosition < 0) continue;
      const clickTime = pickClickTime(a.answerUpdatedAtMs);
      if (a.selectedOptionIds !== undefined) {
        const normalizedIds = normalizeSelectedOptionIds(a.selectedOptionIds, a.selectedOptionId);
        byPos.set(a.itemPosition, {
          itemPosition: a.itemPosition,
          selectedOptionId: normalizedIds?.[0] ?? null,
          selectedOptionIds: normalizedIds,
          ...clickTime,
        });
      } else if (a.selectedOptionId === null) {
        byPos.set(a.itemPosition, {
          itemPosition: a.itemPosition,
          selectedOptionId: null,
          ...clickTime,
        });
      } else if (typeof a.selectedOptionId === 'string' && a.selectedOptionId.length > 0) {
        byPos.set(a.itemPosition, {
          itemPosition: a.itemPosition,
          selectedOptionId: a.selectedOptionId,
          ...clickTime,
        });
      }
    }
    const normalized = Array.from(byPos.values()).sort((a, b) => a.itemPosition - b.itemPosition);
    if (normalized.length === 0) {
      storage.removeItem(key);
      return;
    }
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
    const results: ExpiredUnsavedAnswer[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rec = entry as {
        itemPosition?: unknown;
        selectedOptionId?: unknown;
        selectedOptionIds?: unknown;
        answerUpdatedAtMs?: unknown;
      };
      if (typeof rec.itemPosition !== 'number' || !Number.isInteger(rec.itemPosition) || rec.itemPosition < 0) {
        continue;
      }
      const clickTime = pickClickTime(rec.answerUpdatedAtMs);
      const hasIdsProp = Object.prototype.hasOwnProperty.call(rec, 'selectedOptionIds');
      if (hasIdsProp) {
        if (rec.selectedOptionIds !== null && !Array.isArray(rec.selectedOptionIds)) continue;
        const normalizedIds = normalizeSelectedOptionIds(
          rec.selectedOptionIds as string[] | null,
          typeof rec.selectedOptionId === 'string' ? rec.selectedOptionId : null
        );
        results.push({
          itemPosition: rec.itemPosition,
          selectedOptionId: normalizedIds?.[0] ?? null,
          selectedOptionIds: normalizedIds,
          ...clickTime,
        });
      } else if (rec.selectedOptionId === null) {
        results.push({
          itemPosition: rec.itemPosition,
          selectedOptionId: null,
          ...clickTime,
        });
      } else if (typeof rec.selectedOptionId === 'string' && rec.selectedOptionId.length > 0) {
        results.push({
          itemPosition: rec.itemPosition,
          selectedOptionId: rec.selectedOptionId,
          ...clickTime,
        });
      }
    }
    return results.sort((a, b) => a.itemPosition - b.itemPosition);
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
        : null;
    const mode = rec.mode === 'review' ? 'review' : 'question';
    const expiresAtMs =
      typeof rec.expiresAtMs === 'number' && Number.isFinite(rec.expiresAtMs)
        ? rec.expiresAtMs
        : null;
    const serverOffsetMs =
      typeof rec.serverOffsetMs === 'number' && Number.isFinite(rec.serverOffsetMs)
        ? rec.serverOffsetMs
        : null;
    const serverNowMs =
      typeof rec.serverNowMs === 'number' && Number.isFinite(rec.serverNowMs)
        ? rec.serverNowMs
        : null;
    const updatedAt = typeof rec.updatedAt === 'string' ? rec.updatedAt : '';
    return {
      currentPosition,
      mode,
      expiresAtMs,
      serverOffsetMs,
      serverNowMs,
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
  // Replies can arrive out of order, and other tabs write here too.
  const newestServerNowMs = Math.max(patch.serverNowMs ?? 0, existing?.serverNowMs ?? 0);
  const next: AttemptLocalState = {
    currentPosition:
      typeof patch.currentPosition === 'number' &&
      Number.isInteger(patch.currentPosition) &&
      patch.currentPosition >= 0
        ? patch.currentPosition
        : (existing?.currentPosition ?? null),
    mode: patch.mode ?? existing?.mode ?? 'question',
    expiresAtMs:
      patch.expiresAtMs !== undefined ? patch.expiresAtMs : (existing?.expiresAtMs ?? null),
    serverOffsetMs:
      patch.serverOffsetMs !== undefined
        ? patch.serverOffsetMs
        : (existing?.serverOffsetMs ?? null),
    serverNowMs: newestServerNowMs > 0 ? newestServerNowMs : null,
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
