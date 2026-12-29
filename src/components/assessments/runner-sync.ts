'use client';

import {
  isEntryAnswerConfirmed,
  isEntryFlagConfirmed,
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

function getAnswerTs(resp: { answerUpdatedAtMs?: number | null } | undefined): number | null {
  return typeof resp?.answerUpdatedAtMs === 'number' && Number.isFinite(resp.answerUpdatedAtMs)
    ? resp.answerUpdatedAtMs
    : null;
}

function getFlagTs(resp: { flagUpdatedAtMs?: number | null } | undefined): number | null {
  return typeof resp?.flagUpdatedAtMs === 'number' && Number.isFinite(resp.flagUpdatedAtMs)
    ? resp.flagUpdatedAtMs
    : null;
}

/**
 * Merges authoritative server responses from `GET /api/attempts/[attemptId]`
 * into local runner state independently for answers and flags using server-clock
 * click timestamps (`answerUpdatedAtMs` / `flagUpdatedAtMs`), falling back to
 * `sequenceRev` when timestamps are absent.
 */
export function mergeServerItemsIntoResponses(
  prev: LocalResponseMap,
  freshItems: readonly AttemptItemDTO[],
  learnerId: string,
  attemptId: string
): {
  next: LocalResponseMap;
  confirmedPositions: number[];
  confirmedAnswerPositions: number[];
  confirmedFlagPositions: number[];
  serverConfirmedOptions: Record<number, string | null>;
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const confirmedPositions: number[] = [];
  const confirmedAnswerPositions: number[] = [];
  const confirmedFlagPositions: number[] = [];
  const serverConfirmedOptions: Record<number, string | null> = {};

  for (const item of freshItems) {
    const pos = item.itemPosition;
    const serverResp = item.response;
    const localResp = prev[pos];
    const localRev = localResp?.sequenceRev ?? 0;

    serverConfirmedOptions[pos] = serverResp.selectedOptionId;

    const serverAnsTs = getAnswerTs(serverResp);
    const localAnsTs = getAnswerTs(localResp);
    const serverFlagTs = getFlagTs(serverResp);
    const localFlagTs = getFlagTs(localResp);

    const useAnswerTs = serverAnsTs !== null || localAnsTs !== null;
    const useFlagTs = serverFlagTs !== null || localFlagTs !== null;

    let nextSelectedOptionId = localResp?.selectedOptionId ?? null;
    let nextAnsTs = localAnsTs;
    let answerConfirmedByServer = false;
    let answerChanged = false;

    if (useAnswerTs) {
      if (
        serverAnsTs !== null &&
        (localAnsTs === null ||
          serverAnsTs > localAnsTs ||
          (serverAnsTs === localAnsTs &&
            (serverResp.selectedOptionId === localResp?.selectedOptionId ||
              serverResp.sequenceRev >= localRev)))
      ) {
        if (
          nextSelectedOptionId !== serverResp.selectedOptionId ||
          nextAnsTs !== serverAnsTs
        ) {
          answerChanged = true;
        }
        nextSelectedOptionId = serverResp.selectedOptionId;
        nextAnsTs = serverAnsTs;
        answerConfirmedByServer = true;
      }
    } else if (
      serverResp.sequenceRev > localRev ||
      (serverResp.sequenceRev > 0 &&
        serverResp.sequenceRev === localRev &&
        serverResp.selectedOptionId !== localResp?.selectedOptionId)
    ) {
      nextSelectedOptionId = serverResp.selectedOptionId;
      answerConfirmedByServer = true;
      answerChanged = true;
    } else if (
      serverResp.sequenceRev > 0 &&
      serverResp.sequenceRev === localRev &&
      serverResp.selectedOptionId === localResp?.selectedOptionId
    ) {
      answerConfirmedByServer = true;
    } else if (serverResp.sequenceRev === 0 && localRev === 0) {
      answerConfirmedByServer = true;
    }

    let nextFlagged = localResp?.flagged ?? false;
    let nextFlagTs = localFlagTs;
    let flagConfirmedByServer = false;
    let flagChanged = false;

    if (useFlagTs) {
      if (
        serverFlagTs !== null &&
        (localFlagTs === null ||
          serverFlagTs > localFlagTs ||
          (serverFlagTs === localFlagTs &&
            (serverResp.flagged === localResp?.flagged ||
              serverResp.sequenceRev >= localRev)))
      ) {
        if (nextFlagged !== serverResp.flagged || nextFlagTs !== serverFlagTs) {
          flagChanged = true;
        }
        nextFlagged = serverResp.flagged;
        nextFlagTs = serverFlagTs;
        flagConfirmedByServer = true;
      }
    } else if (
      serverResp.sequenceRev > localRev ||
      (serverResp.sequenceRev > 0 &&
        serverResp.sequenceRev === localRev &&
        serverResp.flagged !== localResp?.flagged)
    ) {
      nextFlagged = serverResp.flagged;
      flagConfirmedByServer = true;
      flagChanged = true;
    } else if (
      serverResp.sequenceRev > 0 &&
      serverResp.sequenceRev === localRev &&
      serverResp.flagged === localResp?.flagged
    ) {
      flagConfirmedByServer = true;
    } else if (serverResp.sequenceRev === 0 && localRev === 0) {
      flagConfirmedByServer = true;
    }

    const nextRev = Math.max(localRev, serverResp.sequenceRev);
    const revChanged = nextRev !== localRev;

    if (answerChanged || flagChanged || revChanged) {
      next[pos] = {
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: serverResp.updatedAt ?? localResp?.updatedAt ?? null,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
      };
      changed = true;
    }

    if (answerConfirmedByServer) {
      confirmedAnswerPositions.push(pos);
    }
    if (flagConfirmedByServer) {
      confirmedFlagPositions.push(pos);
    }
    if (answerConfirmedByServer && flagConfirmedByServer) {
      confirmedPositions.push(pos);
    }

    if (answerChanged || flagChanged || serverResp.sequenceRev > 0) {
      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition: pos,
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: serverResp.updatedAt ?? localResp?.updatedAt ?? new Date().toISOString(),
        confirmed: answerConfirmedByServer && flagConfirmedByServer,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
        answerConfirmed: answerConfirmedByServer,
        flagConfirmed: flagConfirmedByServer,
        serverConfirmedOptionId: serverResp.selectedOptionId,
      });
    } else if (answerConfirmedByServer && flagConfirmedByServer && serverResp.sequenceRev > 0) {
      markAttemptOfflineEntryConfirmed(learnerId, attemptId, pos, serverResp.sequenceRev, {
        kind: 'both',
        serverConfirmedOptionId: serverResp.selectedOptionId,
      });
    }
  }

  return {
    next,
    confirmedPositions,
    confirmedAnswerPositions,
    confirmedFlagPositions,
    serverConfirmedOptions,
    changed,
  };
}

/**
 * Merges cross-tab `localStorage` `storage` event entries into local runner state
 * independently for answers and flags.
 */
export function mergeStorageBufferIntoResponses(
  prev: LocalResponseMap,
  buffer: AttemptOfflineBuffer
): {
  next: LocalResponseMap;
  confirmedPositions: number[];
  confirmedAnswerPositions: number[];
  confirmedFlagPositions: number[];
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const confirmedPositions: number[] = [];
  const confirmedAnswerPositions: number[] = [];
  const confirmedFlagPositions: number[] = [];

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
    const pos = entry.itemPosition;
    const localResp = prev[pos];
    const localRev = localResp?.sequenceRev ?? 0;

    const entryAnsTs = getAnswerTs(entry);
    const localAnsTs = getAnswerTs(localResp);
    const entryFlagTs = getFlagTs(entry);
    const localFlagTs = getFlagTs(localResp);
    const useTs =
      entryAnsTs !== null || localAnsTs !== null || entryFlagTs !== null || localFlagTs !== null;

    if (!useTs) {
      if (
        entry.sequenceRev > localRev ||
        (entry.sequenceRev === localRev &&
          entry.confirmed &&
          (entry.selectedOptionId !== localResp?.selectedOptionId ||
            entry.flagged !== localResp?.flagged))
      ) {
        next[pos] = {
          selectedOptionId: entry.selectedOptionId,
          flagged: entry.flagged,
          sequenceRev: entry.sequenceRev,
          updatedAt: entry.updatedAt,
        };
        changed = true;
        if (entry.confirmed) {
          confirmedPositions.push(pos);
          confirmedAnswerPositions.push(pos);
          confirmedFlagPositions.push(pos);
        }
      } else if (entry.sequenceRev === localRev && entry.confirmed) {
        confirmedPositions.push(pos);
        confirmedAnswerPositions.push(pos);
        confirmedFlagPositions.push(pos);
      }
      continue;
    }

    let nextSelectedOptionId = localResp?.selectedOptionId ?? null;
    let nextAnsTs = localAnsTs;
    let itemChanged = false;
    const entryAnsConfirmed = isEntryAnswerConfirmed(entry);
    const entryFlagConfirmed = isEntryFlagConfirmed(entry);

    if (
      entryAnsTs !== null &&
      (localAnsTs === null ||
        entryAnsTs > localAnsTs ||
        (entryAnsTs === localAnsTs &&
          entryAnsConfirmed &&
          entry.selectedOptionId !== localResp?.selectedOptionId))
    ) {
      nextSelectedOptionId = entry.selectedOptionId;
      nextAnsTs = entryAnsTs;
      itemChanged = true;
    }
    if (
      entryAnsConfirmed &&
      (localAnsTs === null || (entryAnsTs !== null && entryAnsTs >= localAnsTs))
    ) {
      confirmedAnswerPositions.push(pos);
    }

    let nextFlagged = localResp?.flagged ?? false;
    let nextFlagTs = localFlagTs;
    if (
      entryFlagTs !== null &&
      (localFlagTs === null ||
        entryFlagTs > localFlagTs ||
        (entryFlagTs === localFlagTs &&
          entryFlagConfirmed &&
          entry.flagged !== localResp?.flagged))
    ) {
      nextFlagged = entry.flagged;
      nextFlagTs = entryFlagTs;
      itemChanged = true;
    }
    if (
      entryFlagConfirmed &&
      (localFlagTs === null || (entryFlagTs !== null && entryFlagTs >= localFlagTs))
    ) {
      confirmedFlagPositions.push(pos);
    }

    if (itemChanged) {
      next[pos] = {
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: Math.max(localRev, entry.sequenceRev),
        updatedAt: entry.updatedAt,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
      };
      changed = true;
    }
    if (confirmedAnswerPositions.includes(pos) && confirmedFlagPositions.includes(pos)) {
      confirmedPositions.push(pos);
    }
  }

  return {
    next,
    confirmedPositions,
    confirmedAnswerPositions,
    confirmedFlagPositions,
    changed,
  };
}

/**
 * Reconciles a `200 OK` `PUT /responses/[itemPosition]` response with the
 * local offline buffer and React state, keeping answer and flag timestamps independent
 * so a flag save NEVER overwrites or clears a pending newer answer (and vice versa).
 */
export function reconcileSavedResponse(params: {
  learnerId: string;
  attemptId: string;
  itemPosition: number;
  payloadSequenceRev: number;
  saved: SaveResponseResultDTO;
  latestLocal: AttemptResponseStateDTO | undefined;
  kind?: 'answer' | 'flag' | 'both';
  sentAnswerUpdatedAtMs?: number | null;
  sentFlagUpdatedAtMs?: number | null;
}): {
  shouldUpdateState: boolean;
  shouldClearUnconfirmed: boolean;
  shouldClearAnswerUnconfirmed: boolean;
  shouldClearFlagUnconfirmed: boolean;
  nextEntry: AttemptResponseStateDTO;
} {
  const {
    learnerId,
    attemptId,
    itemPosition,
    payloadSequenceRev,
    saved,
    latestLocal,
    kind = 'both',
    sentAnswerUpdatedAtMs = null,
    sentFlagUpdatedAtMs = null,
  } = params;

  const savedAnsTs = getAnswerTs(saved);
  const localAnsTs = getAnswerTs(latestLocal);
  const savedFlagTs = getFlagTs(saved);
  const localFlagTs = getFlagTs(latestLocal);

  const usesTimestamps =
    kind !== 'both' ||
    savedAnsTs !== null ||
    localAnsTs !== null ||
    savedFlagTs !== null ||
    localFlagTs !== null;

  if (!usesTimestamps) {
    if (saved.stale || saved.sequenceRev > payloadSequenceRev) {
      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition,
        selectedOptionId: saved.selectedOptionId,
        flagged: saved.flagged,
        sequenceRev: saved.sequenceRev,
        updatedAt: saved.savedAt,
        confirmed: true,
        serverConfirmedOptionId: saved.selectedOptionId,
      });
    } else {
      markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, payloadSequenceRev, {
        kind: 'both',
        serverConfirmedOptionId: saved.selectedOptionId,
      });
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
      shouldClearAnswerUnconfirmed: serverCoversLocal,
      shouldClearFlagUnconfirmed: serverCoversLocal,
      nextEntry,
    };
  }

  // Independent answer reconciliation:
  // Server covers local answer iff server's answerUpdatedAtMs >= local's answerUpdatedAtMs
  // (or local has no answer timestamp yet).
  const effectiveSavedAnsTs = savedAnsTs ?? (kind === 'answer' ? sentAnswerUpdatedAtMs : null);
  const serverCoversLocalAnswer =
    localAnsTs === null
      ? true
      : effectiveSavedAnsTs !== null && effectiveSavedAnsTs >= localAnsTs;

  const nextSelectedOptionId = serverCoversLocalAnswer
    ? saved.selectedOptionId
    : (latestLocal?.selectedOptionId ?? saved.selectedOptionId);
  const nextAnsTs = serverCoversLocalAnswer ? effectiveSavedAnsTs : localAnsTs;

  // Independent flag reconciliation:
  const effectiveSavedFlagTs = savedFlagTs ?? (kind === 'flag' ? sentFlagUpdatedAtMs : null);
  const serverCoversLocalFlag =
    localFlagTs === null
      ? true
      : effectiveSavedFlagTs !== null && effectiveSavedFlagTs >= localFlagTs;

  const nextFlagged = serverCoversLocalFlag
    ? saved.flagged
    : (latestLocal?.flagged ?? saved.flagged);
  const nextFlagTs = serverCoversLocalFlag ? effectiveSavedFlagTs : localFlagTs;

  const nextRev = Math.max(latestLocal?.sequenceRev ?? 0, saved.sequenceRev);

  // Persist authoritative confirmed fields into localStorage without clobbering newer unconfirmed fields
  if (kind === 'answer') {
    if (serverCoversLocalAnswer) {
      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition,
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: saved.savedAt,
        confirmed: serverCoversLocalFlag,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
        answerConfirmed: true,
        flagConfirmed: serverCoversLocalFlag,
        serverConfirmedOptionId: saved.selectedOptionId,
      });
    } else {
      markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, nextRev, {
        kind: 'answer',
        confirmedTimestampMs: effectiveSavedAnsTs,
        serverConfirmedOptionId: saved.selectedOptionId,
      });
    }
  } else if (kind === 'flag') {
    if (serverCoversLocalFlag) {
      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition,
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: saved.savedAt,
        confirmed: serverCoversLocalAnswer,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
        answerConfirmed: serverCoversLocalAnswer,
        flagConfirmed: true,
        serverConfirmedOptionId: saved.selectedOptionId,
      });
    } else {
      markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, nextRev, {
        kind: 'flag',
        confirmedTimestampMs: effectiveSavedFlagTs,
        serverConfirmedOptionId: saved.selectedOptionId,
      });
    }
  } else {
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition,
      selectedOptionId: nextSelectedOptionId,
      flagged: nextFlagged,
      sequenceRev: nextRev,
      updatedAt: saved.savedAt,
      confirmed: serverCoversLocalAnswer && serverCoversLocalFlag,
      answerUpdatedAtMs: nextAnsTs,
      flagUpdatedAtMs: nextFlagTs,
      answerConfirmed: serverCoversLocalAnswer,
      flagConfirmed: serverCoversLocalFlag,
      serverConfirmedOptionId: saved.selectedOptionId,
    });
  }

  const nextEntry: AttemptResponseStateDTO = {
    selectedOptionId: nextSelectedOptionId,
    flagged: nextFlagged,
    sequenceRev: nextRev,
    updatedAt: saved.savedAt,
    answerUpdatedAtMs: nextAnsTs,
    flagUpdatedAtMs: nextFlagTs,
  };

  return {
    shouldUpdateState: true,
    shouldClearUnconfirmed: serverCoversLocalAnswer && serverCoversLocalFlag,
    shouldClearAnswerUnconfirmed: serverCoversLocalAnswer,
    shouldClearFlagUnconfirmed: serverCoversLocalFlag,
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
    answerUpdatedAtMs: null,
    flagUpdatedAtMs: null,
  };

  if (!buffered || typeof buffered.sequenceRev !== 'number' || !Number.isFinite(buffered.sequenceRev)) {
    return localResp;
  }

  const bufAnsTs = getAnswerTs(buffered);
  const localAnsTs = getAnswerTs(localResp);
  const bufFlagTs = getFlagTs(buffered);
  const localFlagTs = getFlagTs(localResp);

  const useTs =
    bufAnsTs !== null || localAnsTs !== null || bufFlagTs !== null || localFlagTs !== null;

  if (!useTs) {
    if (
      buffered.sequenceRev > localResp.sequenceRev ||
      (buffered.sequenceRev === localResp.sequenceRev && buffered.confirmed)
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

  const useBufferedAnswer =
    bufAnsTs !== null &&
    (localAnsTs === null ||
      bufAnsTs > localAnsTs ||
      (bufAnsTs === localAnsTs && isEntryAnswerConfirmed(buffered)));
  const useBufferedFlag =
    bufFlagTs !== null &&
    (localFlagTs === null ||
      bufFlagTs > localFlagTs ||
      (bufFlagTs === localFlagTs && isEntryFlagConfirmed(buffered)));

  return {
    selectedOptionId: useBufferedAnswer ? buffered.selectedOptionId : localResp.selectedOptionId,
    flagged: useBufferedFlag ? buffered.flagged : localResp.flagged,
    sequenceRev: Math.max(localResp.sequenceRev, buffered.sequenceRev),
    updatedAt: buffered.updatedAt || localResp.updatedAt,
    answerUpdatedAtMs: useBufferedAnswer ? bufAnsTs : localAnsTs,
    flagUpdatedAtMs: useBufferedFlag ? bufFlagTs : localFlagTs,
  };
}

/**
 * Hydrates learner+attempt device-cached responses (BOTH confirmed and unconfirmed)
 * over potentially stale RSC `initialAttempt` props so Back/Forward/Resume NEVER
 * flashes "0/60 answered". Separates pending answers from pending flags.
 */
export function hydrateResponsesFromDeviceBuffer(
  prev: LocalResponseMap,
  items: readonly AttemptItemDTO[],
  buffer: AttemptOfflineBuffer
): {
  next: LocalResponseMap;
  unconfirmedPositions: number[];
  unconfirmedAnswerPositions: number[];
  unconfirmedFlagPositions: number[];
  serverConfirmedOptions: Record<number, string | null>;
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const unconfirmedPositions: number[] = [];
  const unconfirmedAnswerPositions: number[] = [];
  const unconfirmedFlagPositions: number[] = [];
  const serverConfirmedOptions: Record<number, string | null> = {};

  for (const item of items) {
    const pos = item.itemPosition;
    serverConfirmedOptions[pos] = item.response.selectedOptionId;
    const buffered = buffer[String(pos)];
    if (
      !buffered ||
      typeof buffered.sequenceRev !== 'number' ||
      !Number.isFinite(buffered.sequenceRev)
    ) {
      continue;
    }

    if (buffered.serverConfirmedOptionId !== undefined && buffered.serverConfirmedOptionId !== null) {
      serverConfirmedOptions[pos] = buffered.serverConfirmedOptionId;
    }

    const current = prev[pos] ?? item.response;
    const currentRev = current?.sequenceRev ?? 0;

    const bufAnsTs = getAnswerTs(buffered);
    const curAnsTs = getAnswerTs(current);
    const bufFlagTs = getFlagTs(buffered);
    const curFlagTs = getFlagTs(current);
    const useTs =
      bufAnsTs !== null || curAnsTs !== null || bufFlagTs !== null || curFlagTs !== null;

    if (!useTs) {
      if (
        buffered.sequenceRev > currentRev ||
        (buffered.sequenceRev === currentRev &&
          buffered.confirmed &&
          (buffered.selectedOptionId !== current?.selectedOptionId ||
            buffered.flagged !== current?.flagged))
      ) {
        next[pos] = {
          selectedOptionId: buffered.selectedOptionId,
          flagged: buffered.flagged,
          sequenceRev: buffered.sequenceRev,
          updatedAt: buffered.updatedAt,
        };
        changed = true;
        if (!buffered.confirmed) {
          unconfirmedPositions.push(pos);
          if (buffered.selectedOptionId !== null) {
            unconfirmedAnswerPositions.push(pos);
          }
          unconfirmedFlagPositions.push(pos);
        }
      } else if (!buffered.confirmed && buffered.sequenceRev > item.response.sequenceRev) {
        unconfirmedPositions.push(pos);
        if (buffered.selectedOptionId !== null) {
          unconfirmedAnswerPositions.push(pos);
        }
        unconfirmedFlagPositions.push(pos);
      }
      continue;
    }

    const bufAnsConfirmed = isEntryAnswerConfirmed(buffered);
    const bufFlagConfirmed = isEntryFlagConfirmed(buffered);

    let nextSelectedOptionId = current.selectedOptionId;
    let nextAnsTs = curAnsTs;
    let itemChanged = false;

    if (
      bufAnsTs !== null &&
      (curAnsTs === null ||
        bufAnsTs > curAnsTs ||
        (bufAnsTs === curAnsTs &&
          bufAnsConfirmed &&
          buffered.selectedOptionId !== current.selectedOptionId))
    ) {
      nextSelectedOptionId = buffered.selectedOptionId;
      nextAnsTs = bufAnsTs;
      itemChanged = true;
    }
    const itemServerAnsTs = getAnswerTs(item.response);
    if (
      !bufAnsConfirmed &&
      buffered.selectedOptionId !== null &&
      (itemServerAnsTs === null || (bufAnsTs !== null && bufAnsTs > itemServerAnsTs))
    ) {
      unconfirmedAnswerPositions.push(pos);
    }

    let nextFlagged = current.flagged;
    let nextFlagTs = curFlagTs;
    if (
      bufFlagTs !== null &&
      (curFlagTs === null ||
        bufFlagTs > curFlagTs ||
        (bufFlagTs === curFlagTs && bufFlagConfirmed && buffered.flagged !== current.flagged))
    ) {
      nextFlagged = buffered.flagged;
      nextFlagTs = bufFlagTs;
      itemChanged = true;
    }
    const itemServerFlagTs = getFlagTs(item.response);
    if (
      !bufFlagConfirmed &&
      (itemServerFlagTs === null || (bufFlagTs !== null && bufFlagTs > itemServerFlagTs))
    ) {
      unconfirmedFlagPositions.push(pos);
    }

    if (itemChanged) {
      next[pos] = {
        selectedOptionId: nextSelectedOptionId,
        flagged: nextFlagged,
        sequenceRev: Math.max(currentRev, buffered.sequenceRev),
        updatedAt: buffered.updatedAt,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
      };
      changed = true;
    }

    if (unconfirmedAnswerPositions.includes(pos) || unconfirmedFlagPositions.includes(pos)) {
      unconfirmedPositions.push(pos);
    }
  }

  unconfirmedPositions.sort((a, b) => a - b);
  unconfirmedAnswerPositions.sort((a, b) => a - b);
  unconfirmedFlagPositions.sort((a, b) => a - b);
  return {
    next,
    unconfirmedPositions,
    unconfirmedAnswerPositions,
    unconfirmedFlagPositions,
    serverConfirmedOptions,
    changed,
  };
}

/**
 * Picks the item position that was answered or flagged most recently for
 * cross-computer Resume when no local device position exists.
 */
export function resolveLastTouchedItemPosition(items: readonly AttemptItemDTO[]): number {
  let bestPos = 0;
  let bestMs = -Infinity;

  for (const item of items) {
    const { selectedOptionId, flagged, updatedAt, answerUpdatedAtMs, flagUpdatedAtMs } =
      item.response;
    if (!selectedOptionId && !flagged) continue;
    const parsedMs = updatedAt ? Date.parse(updatedAt) : NaN;
    const maxClickMs = Math.max(
      typeof answerUpdatedAtMs === 'number' && Number.isFinite(answerUpdatedAtMs)
        ? answerUpdatedAtMs
        : -Infinity,
      typeof flagUpdatedAtMs === 'number' && Number.isFinite(flagUpdatedAtMs)
        ? flagUpdatedAtMs
        : -Infinity,
      Number.isFinite(parsedMs) ? parsedMs : 0
    );
    if (maxClickMs >= bestMs) {
      bestMs = maxClickMs;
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
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

export function trapDialogTabKey(e: KeyboardEvent, container: HTMLElement | null): void {
  if (e.key !== 'Tab' || !container) return;
  const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isVisibleFocusable
  );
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
