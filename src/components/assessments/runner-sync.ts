'use client';

import {
  markAttemptOfflineEntryConfirmed,
  writeAttemptOfflineEntry,
  type AttemptOfflineBuffer,
  type AttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import type {
  AttemptItemDTO,
  AttemptResponseStateDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';

export type LocalResponseMap = Record<number, AttemptResponseStateDTO>;

/**
 * Merges authoritative server responses from `GET /api/attempts/[attemptId]`
 * into local runner state without regressing newer local sequence revisions.
 */
export function mergeServerItemsIntoResponses(
  prev: LocalResponseMap,
  freshItems: readonly AttemptItemDTO[],
  learnerId: string,
  attemptId: string
): {
  next: LocalResponseMap;
  confirmedPositions: number[];
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const confirmedPositions: number[] = [];

  for (const item of freshItems) {
    const serverResp = item.response;
    const localResp = prev[item.itemPosition];
    const localRev = localResp?.sequenceRev ?? 0;

    if (
      serverResp.sequenceRev > localRev ||
      (serverResp.sequenceRev > 0 &&
        serverResp.sequenceRev === localRev &&
        (serverResp.selectedOptionId !== localResp?.selectedOptionId ||
          serverResp.flagged !== localResp?.flagged))
    ) {
      next[item.itemPosition] = {
        selectedOptionId: serverResp.selectedOptionId,
        flagged: serverResp.flagged,
        sequenceRev: serverResp.sequenceRev,
        updatedAt: serverResp.updatedAt,
      };
      changed = true;
      confirmedPositions.push(item.itemPosition);
      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition: item.itemPosition,
        selectedOptionId: serverResp.selectedOptionId,
        flagged: serverResp.flagged,
        sequenceRev: serverResp.sequenceRev,
        updatedAt: serverResp.updatedAt ?? new Date().toISOString(),
        confirmed: true,
      });
    } else if (
      serverResp.sequenceRev > 0 &&
      serverResp.sequenceRev === localRev &&
      serverResp.selectedOptionId === localResp?.selectedOptionId &&
      serverResp.flagged === localResp?.flagged
    ) {
      confirmedPositions.push(item.itemPosition);
      markAttemptOfflineEntryConfirmed(
        learnerId,
        attemptId,
        item.itemPosition,
        serverResp.sequenceRev
      );
    }
  }

  return { next, confirmedPositions, changed };
}

/**
 * Merges cross-tab `localStorage` `storage` event entries into local runner state
 * when another tab wrote a newer revision (or confirmed an equal revision).
 */
export function mergeStorageBufferIntoResponses(
  prev: LocalResponseMap,
  buffer: AttemptOfflineBuffer
): {
  next: LocalResponseMap;
  confirmedPositions: number[];
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const confirmedPositions: number[] = [];

  for (const entry of Object.values(buffer)) {
    if (
      !entry ||
      typeof entry.itemPosition !== 'number' ||
      !Number.isFinite(entry.itemPosition) ||
      typeof entry.sequenceRev !== 'number' ||
      !Number.isFinite(entry.sequenceRev)
    ) {
      continue;
    }
    const localResp = prev[entry.itemPosition];
    const localRev = localResp?.sequenceRev ?? 0;

    if (
      entry.sequenceRev > localRev ||
      (entry.sequenceRev === localRev &&
        entry.confirmed &&
        (entry.selectedOptionId !== localResp?.selectedOptionId ||
          entry.flagged !== localResp?.flagged))
    ) {
      next[entry.itemPosition] = {
        selectedOptionId: entry.selectedOptionId,
        flagged: entry.flagged,
        sequenceRev: entry.sequenceRev,
        updatedAt: entry.updatedAt,
      };
      changed = true;
      if (entry.confirmed) {
        confirmedPositions.push(entry.itemPosition);
      }
    } else if (entry.sequenceRev === localRev && entry.confirmed) {
      confirmedPositions.push(entry.itemPosition);
    }
  }

  return { next, confirmedPositions, changed };
}

/**
 * Reconciles a `200 OK` `PUT /responses/[itemPosition]` response with the
 * local offline buffer and React state. When `saved.stale === true`, writes
 * the server's authoritative answer/flag/rev as confirmed instead of wrongly
 * confirming the stale local payload.
 */
export function reconcileSavedResponse(params: {
  learnerId: string;
  attemptId: string;
  itemPosition: number;
  payloadSequenceRev: number;
  saved: SaveResponseResultDTO;
  latestLocal: AttemptResponseStateDTO | undefined;
}): {
  shouldUpdateState: boolean;
  shouldClearUnconfirmed: boolean;
  nextEntry: AttemptResponseStateDTO;
} {
  const { learnerId, attemptId, itemPosition, payloadSequenceRev, saved, latestLocal } = params;

  if (saved.stale || saved.sequenceRev > payloadSequenceRev) {
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition,
      selectedOptionId: saved.selectedOptionId,
      flagged: saved.flagged,
      sequenceRev: saved.sequenceRev,
      updatedAt: saved.savedAt,
      confirmed: true,
    });
  } else {
    markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, payloadSequenceRev);
  }

  const nextEntry: AttemptResponseStateDTO = {
    selectedOptionId: saved.selectedOptionId,
    flagged: saved.flagged,
    sequenceRev: saved.sequenceRev,
    updatedAt: saved.savedAt,
  };

  const localRev = latestLocal?.sequenceRev ?? 0;
  const serverCoversLocal = saved.sequenceRev >= localRev;

  return {
    shouldUpdateState: serverCoversLocal,
    shouldClearUnconfirmed: serverCoversLocal,
    nextEntry,
  };
}

/**
 * Picks the freshest known base response across in-memory tab state and the
 * shared learner+attempt localStorage buffer so a flag toggle in a stale tab
 * never overwrites an answer already selected in another tab.
 */
export function resolveBaseResponseForMutation(
  local: AttemptResponseStateDTO | undefined,
  buffered: AttemptOfflineEntry | undefined
): AttemptResponseStateDTO {
  const localResp: AttemptResponseStateDTO = local ?? {
    selectedOptionId: null,
    flagged: false,
    sequenceRev: 0,
    updatedAt: null,
  };

  if (
    buffered &&
    typeof buffered.sequenceRev === 'number' &&
    Number.isFinite(buffered.sequenceRev) &&
    (buffered.sequenceRev > localResp.sequenceRev ||
      (buffered.sequenceRev === localResp.sequenceRev && buffered.confirmed))
  ) {
    return {
      selectedOptionId: buffered.selectedOptionId,
      flagged: buffered.flagged,
      sequenceRev: buffered.sequenceRev,
      updatedAt: buffered.updatedAt,
    };
  }

  return localResp;
}

/**
 * Hydrates learner+attempt device-cached responses (BOTH confirmed and unconfirmed)
 * over potentially stale RSC `initialAttempt` props so Back/Forward/Resume NEVER
 * flashes "0/60 answered". Only unconfirmed entries are returned as pending flush.
 */
export function hydrateResponsesFromDeviceBuffer(
  prev: LocalResponseMap,
  items: readonly AttemptItemDTO[],
  buffer: AttemptOfflineBuffer
): {
  next: LocalResponseMap;
  unconfirmedPositions: number[];
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const unconfirmedPositions: number[] = [];

  for (const item of items) {
    const buffered = buffer[String(item.itemPosition)];
    if (
      !buffered ||
      typeof buffered.sequenceRev !== 'number' ||
      !Number.isFinite(buffered.sequenceRev)
    ) {
      continue;
    }

    const current = prev[item.itemPosition] ?? item.response;
    const currentRev = current?.sequenceRev ?? 0;

    if (
      buffered.sequenceRev > currentRev ||
      (buffered.sequenceRev === currentRev &&
        buffered.confirmed &&
        (buffered.selectedOptionId !== current?.selectedOptionId ||
          buffered.flagged !== current?.flagged))
    ) {
      next[item.itemPosition] = {
        selectedOptionId: buffered.selectedOptionId,
        flagged: buffered.flagged,
        sequenceRev: buffered.sequenceRev,
        updatedAt: buffered.updatedAt,
      };
      changed = true;
      if (!buffered.confirmed) {
        unconfirmedPositions.push(item.itemPosition);
      }
    } else if (!buffered.confirmed && buffered.sequenceRev > item.response.sequenceRev) {
      unconfirmedPositions.push(item.itemPosition);
    }
  }

  unconfirmedPositions.sort((a, b) => a - b);
  return { next, unconfirmedPositions, changed };
}

/**
 * Picks the item position that was answered or flagged most recently for
 * cross-computer Resume when no local device position exists.
 */
export function resolveLastTouchedItemPosition(items: readonly AttemptItemDTO[]): number {
  let bestPos = 0;
  let bestMs = -Infinity;

  for (const item of items) {
    const { selectedOptionId, flagged, updatedAt } = item.response;
    if (!selectedOptionId && !flagged) continue;
    const parsedMs = updatedAt ? Date.parse(updatedAt) : NaN;
    const effectiveMs = Number.isFinite(parsedMs) ? parsedMs : 0;
    if (effectiveMs >= bestMs) {
      bestMs = effectiveMs;
      bestPos = item.itemPosition;
    }
  }

  return bestPos;
}

export const REVIEW_HASH = '#review' as const;

export function isReviewHistoryActive(): boolean {
  if (typeof window === 'undefined') return false;
  const state = window.history?.state as
    | { introspectView?: unknown }
    | null
    | undefined;
  if (state?.introspectView === 'review') return true;
  return window.location?.hash === REVIEW_HASH;
}

export function hasPushedQuestionEntryBeforeReview(attemptId: string): boolean {
  if (typeof window === 'undefined') return false;
  const state = window.history?.state as
    | { introspectView?: unknown; attemptId?: unknown; hasQuestionEntryBefore?: unknown }
    | null
    | undefined;
  return (
    state?.introspectView === 'review' &&
    state?.attemptId === attemptId &&
    state?.hasQuestionEntryBefore === true
  );
}

export function pushReviewHistoryEntry(attemptId: string): void {
  if (typeof window === 'undefined' || typeof window.history?.pushState !== 'function') return;
  if (isReviewHistoryActive()) return;
  const baseUrl = `${window.location.pathname}${window.location.search}`;
  window.history.pushState(
    {
      introspectView: 'review',
      attemptId,
      hasQuestionEntryBefore: true,
    },
    '',
    `${baseUrl}${REVIEW_HASH}`
  );
}

export function clearReviewHashIfDirect(attemptId: string): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  if (window.location?.hash !== REVIEW_HASH && !isReviewHistoryActive()) return;
  const baseUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(
    {
      introspectView: 'question',
      attemptId,
    },
    '',
    baseUrl
  );
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function trapDialogTabKey(e: KeyboardEvent, container: HTMLElement | null): void {
  if (e.key !== 'Tab' || !container) return;
  const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  if (focusables.length === 0) return;

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement as HTMLElement | null;

  if (e.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (!active || active === last || !container.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}
