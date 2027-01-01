'use client';

import {
  isQuestionTouched,
  normalizeSelectedOptionIds,
  sameAnswer,
  sameOptionIdSelection,
} from '@/lib/assessments/multi-response';
import {
  getEntryServerAnswerMs,
  getEntryUncertainAnswerFirstSentAtMs,
  getEntryUncertainAnswerSentAtMs,
  isEntryAnswerConfirmed,
  isEntryFlagConfirmed,
  markAttemptOfflineEntryConfirmed,
  readAttemptOfflineBuffer,
  setAttemptOfflineUncertainAnswer,
  writeAttemptOfflineEntry,
  type AttemptLocalState,
  type AttemptOfflineBuffer,
  type AttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import type {
  AttemptItemDTO,
  AttemptResponseStateDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';

export type LocalResponseMap = Record<number, AttemptResponseStateDTO>;

/** Reads the `serverNow` of a page or reply, or `null` when it is missing or malformed. */
export function parseServerNowMs(serverNow: string | null | undefined): number | null {
  const serverNowMs = serverNow ? Date.parse(serverNow) : NaN;
  return Number.isFinite(serverNowMs) ? serverNowMs : null;
}

type SavedServerClock = Pick<AttemptLocalState, 'serverOffsetMs' | 'serverNowMs'>;

/**
 * True when the server sent this page after everything else this device has seen from it. Its
 * clock is then right even if the device clock was changed since. A page restored from cache is
 * never newer, and state saved before `serverNowMs` existed cannot tell.
 */
export function isPageNewerThanSavedClock(
  pageServerNow: string | null | undefined,
  saved: SavedServerClock
): boolean {
  const pageServerNowMs = parseServerNowMs(pageServerNow);
  return (
    pageServerNowMs !== null && saved.serverNowMs !== null && pageServerNowMs > saved.serverNowMs
  );
}

/**
 * Picks the clock offset a page starts with: its own when the page is fresh, else the one saved
 * on this device. A page's clock reading can only be too old, never too new, so a saved offset
 * below the page's own is wrong.
 */
export function resolveStartOffsetMs(
  pageOffsetMs: number,
  pageServerNow: string | null | undefined,
  saved: SavedServerClock | null
): number {
  if (!saved || saved.serverOffsetMs === null) return pageOffsetMs;
  if (parseServerNowMs(pageServerNow) === null) return saved.serverOffsetMs;
  if (isPageNewerThanSavedClock(pageServerNow, saved)) return pageOffsetMs;
  return Math.max(pageOffsetMs, saved.serverOffsetMs);
}

/**
 * Corrects `offsetMs`, the estimated server clock minus the device clock, with one reply.
 *
 * The server read its clock at some moment between sending and receiving, so a reply only
 * proves that the offset lies between two bounds. An estimate within them stays: a slow
 * reply proves little and must not replace a better estimate. Outside them (a page restored
 * from cache, or a device clock that was changed) it moves to the nearest bound.
 */
export function adjustServerOffsetMs(
  offsetMs: number,
  serverNow: string | null | undefined,
  sentAtMs: number,
  receivedAtMs: number = Date.now()
): number {
  const serverNowMs = parseServerNowMs(serverNow);
  if (serverNowMs === null) return offsetMs;
  return Math.max(serverNowMs - receivedAtMs, Math.min(offsetMs, serverNowMs - sentAtMs));
}

/**
 * Per question, the click times of the oldest and newest answer sent without a settled outcome.
 *
 * A save whose reply is lost may or may not have reached the server. Saves are ordered by
 * click time there, so the question is settled only once the server reports an answer at
 * least as new as the newest one sent. Until then a learner who goes back to the last
 * confirmed answer still has an unsaved change. Mirrored in the offline buffer so it
 * survives a reload; this copy covers browsers that block device storage.
 */
export type UncertainAnswerSaves = Map<number, UncertainAnswerSave>;

interface UncertainAnswerSave {
  firstAtMs: number;
  lastAtMs: number;
}

/**
 * Call right before sending an answer, so even a reload mid-request remembers it. Nothing leaves
 * an offline device, so the outcome of such a try is known: it was not saved.
 */
export function trackSentAnswer(
  uncertainSaves: UncertainAnswerSaves,
  learnerId: string,
  attemptId: string,
  itemPosition: number,
  sentAtMs: number
): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const buffered = readAttemptOfflineBuffer(learnerId, attemptId)[String(itemPosition)];
  const known = getUncertainAnswerSave(uncertainSaves, itemPosition, buffered);
  const sent = {
    firstAtMs: Math.min(sentAtMs, known?.firstAtMs ?? sentAtMs),
    lastAtMs: Math.max(sentAtMs, known?.lastAtMs ?? sentAtMs),
  };
  uncertainSaves.set(itemPosition, sent);
  setAttemptOfflineUncertainAnswer(learnerId, attemptId, itemPosition, sent);
}

function getUncertainAnswerSave(
  uncertainSaves: UncertainAnswerSaves | undefined,
  itemPosition: number,
  buffered: AttemptOfflineEntry | undefined
): UncertainAnswerSave | null {
  const inTab = uncertainSaves?.get(itemPosition) ?? null;
  const firstAtMs = getEntryUncertainAnswerFirstSentAtMs(buffered);
  const lastAtMs = getEntryUncertainAnswerSentAtMs(buffered);
  if (firstAtMs === null || lastAtMs === null) return inTab;
  return {
    firstAtMs: Math.min(firstAtMs, inTab?.firstAtMs ?? firstAtMs),
    lastAtMs: Math.max(lastAtMs, inTab?.lastAtMs ?? lastAtMs),
  };
}

/** True while the server may hold an answer other than the last one it confirmed. */
export function hasUncertainAnswerSave(
  uncertainSaves: UncertainAnswerSaves,
  itemPosition: number,
  buffered?: AttemptOfflineEntry
): boolean {
  return getUncertainAnswerSave(uncertainSaves, itemPosition, buffered) !== null;
}

/** True while the server may hold an answer clicked before the one from `answerMs`. */
export function mayHoldEarlierAnswer(
  uncertainSaves: UncertainAnswerSaves,
  itemPosition: number,
  answerMs: number | null | undefined
): boolean {
  const sent = uncertainSaves.get(itemPosition);
  return sent !== undefined && typeof answerMs === 'number' && sent.firstAtMs < answerMs;
}

/**
 * Settles sent answers against the click time of the answer the server now holds.
 * Returns true when no outcome is left unknown for this question.
 */
function settleSentAnswers(
  uncertainSaves: UncertainAnswerSaves | undefined,
  learnerId: string,
  attemptId: string,
  itemPosition: number,
  buffered: AttemptOfflineEntry | undefined,
  serverAnswerMs: number | null
): boolean {
  const sent = getUncertainAnswerSave(uncertainSaves, itemPosition, buffered);
  if (sent === null) return true;
  if (serverAnswerMs === null || serverAnswerMs < sent.lastAtMs) return false;
  uncertainSaves?.delete(itemPosition);
  setAttemptOfflineUncertainAnswer(learnerId, attemptId, itemPosition, null);
  return true;
}

/** Per question, the click time of the newest answer the server has reported. */
export type ServerAnswerTimes = Map<number, number>;

/**
 * Records the click time of an answer the server reported. Returns false for a late reply
 * whose answer the server has since replaced with a newer one.
 */
function noteServerAnswer(
  serverAnswerTimes: ServerAnswerTimes | undefined,
  itemPosition: number,
  buffered: AttemptOfflineEntry | undefined,
  answer: string[] | null,
  answerMs: number | null
): boolean {
  const bufferedMs = getEntryServerAnswerMs(buffered) ?? -Infinity;
  const knownMs = Math.max(serverAnswerTimes?.get(itemPosition) ?? -Infinity, bufferedMs);
  const reportedMs = answerMs ?? -Infinity;
  const newestMs = Math.max(knownMs, reportedMs);
  if (newestMs > -Infinity) serverAnswerTimes?.set(itemPosition, newestMs);
  if (reportedMs >= knownMs) return true;
  const knownAnswer = normalizeSelectedOptionIds(
    buffered?.serverConfirmedOptionIds,
    buffered?.serverConfirmedOptionId
  );
  return bufferedMs === knownMs && sameAnswer(answer, knownAnswer);
}

/**
 * Questions whose answer on screen was clicked after the newest one the server reported.
 * An offline return to the last confirmed answer is one: it reads as saved, but another
 * device may have replaced that answer since. Submit sends these first.
 */
export function getAnswersNewerThanServer(
  responses: LocalResponseMap,
  serverAnswerTimes: ServerAnswerTimes
): number[] {
  return Object.keys(responses)
    .map(Number)
    .filter((pos) => {
      const localMs = getAnswerTs(responses[pos]);
      return localMs !== null && localMs > (serverAnswerTimes.get(pos) ?? -Infinity);
    });
}

/**
 * Builds the exact JSON body for `PUT /api/attempts/[attemptId]/responses/[itemPosition]`.
 *
 * - Single-answer (`isMultiResponse` falsy): keeps today's exact wire shape
 *   (`{ sequenceRev, selectedOptionId, answerUpdatedAtMs? }`) with NO `selectedOptionIds` key.
 * - Multiple-response (`isMultiResponse: true`): sends both `selectedOptionId`
 *   (mirrored first ID or `null`) and `selectedOptionIds` (normalized A–D list or `null`).
 * - Flag updates remain independent (`{ sequenceRev, flagged, flagUpdatedAtMs? }`).
 */
export function buildSaveResponseRequestBody(
  kind: 'answer' | 'flag',
  payload: {
    selectedOptionId?: string | null;
    selectedOptionIds?: readonly string[] | null;
    isMultiResponse?: boolean;
    flagged?: boolean;
    sequenceRev: number;
    answerUpdatedAtMs?: number | null;
    flagUpdatedAtMs?: number | null;
  },
  orderedOptionIds?: readonly string[]
): Record<string, unknown> {
  const requestBody: Record<string, unknown> = {
    sequenceRev: payload.sequenceRev,
  };
  if (kind === 'answer') {
    if (payload.isMultiResponse) {
      const normalizedIds = normalizeSelectedOptionIds(
        payload.selectedOptionIds,
        payload.selectedOptionId,
        orderedOptionIds
      );
      requestBody.selectedOptionId = normalizedIds?.[0] ?? null;
      requestBody.selectedOptionIds = normalizedIds;
    } else {
      requestBody.selectedOptionId = payload.selectedOptionId ?? null;
    }
    if (typeof payload.answerUpdatedAtMs === 'number') {
      requestBody.answerUpdatedAtMs = payload.answerUpdatedAtMs;
    }
  } else {
    requestBody.flagged = Boolean(payload.flagged);
    if (typeof payload.flagUpdatedAtMs === 'number') {
      requestBody.flagUpdatedAtMs = payload.flagUpdatedAtMs;
    }
  }
  return requestBody;
}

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

function getOrderedOptionIds(item: AttemptItemDTO | undefined): string[] | undefined {
  return item?.options.map((o) => o.optionId);
}

function getResponseSelection(
  resp:
    | {
        selectedOptionId?: string | null;
        selectedOptionIds?: readonly string[] | null;
      }
    | undefined,
  orderedOptionIds?: readonly string[]
): string[] | null {
  return normalizeSelectedOptionIds(
    resp?.selectedOptionIds,
    resp?.selectedOptionId,
    orderedOptionIds
  );
}

function storedSelectionOrderDiffers(
  rawSelectedOptionIds: readonly string[] | null | undefined,
  normalized: string[] | null
): boolean {
  if (!Array.isArray(rawSelectedOptionIds)) return false;
  return !sameOptionIdSelection(rawSelectedOptionIds, normalized ?? []);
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
  attemptId: string,
  uncertainSaves?: UncertainAnswerSaves,
  serverAnswerTimes?: ServerAnswerTimes
): {
  next: LocalResponseMap;
  confirmedPositions: number[];
  confirmedAnswerPositions: number[];
  confirmedFlagPositions: number[];
  /** Questions whose newer answer on this device differs from the one the server holds. */
  unsavedAnswerPositions: number[];
  serverConfirmedOptions: Record<number, string | null>;
  serverConfirmedOptionIds: Record<number, string[] | null>;
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const confirmedPositions: number[] = [];
  const confirmedAnswerPositions: number[] = [];
  const confirmedFlagPositions: number[] = [];
  const unsavedAnswerPositions: number[] = [];
  const serverConfirmedOptions: Record<number, string | null> = {};
  const serverConfirmedOptionIds: Record<number, string[] | null> = {};

  const buffer = readAttemptOfflineBuffer(learnerId, attemptId);

  for (const item of freshItems) {
    const pos = item.itemPosition;
    const orderedOptionIds = getOrderedOptionIds(item);
    const serverResp = item.response;
    const localResp = prev[pos];
    const localRev = localResp?.sequenceRev ?? 0;

    const serverSel = getResponseSelection(serverResp, orderedOptionIds);
    const localSel = getResponseSelection(localResp, orderedOptionIds);

    const serverAnsTs = getAnswerTs(serverResp);
    const localAnsTs = getAnswerTs(localResp);
    const serverFlagTs = getFlagTs(serverResp);
    const localFlagTs = getFlagTs(localResp);

    const isNewest = noteServerAnswer(
      serverAnswerTimes,
      pos,
      buffer[String(pos)],
      serverSel,
      serverAnsTs
    );
    if (isNewest) {
      serverConfirmedOptions[pos] = serverSel?.[0] ?? null;
      serverConfirmedOptionIds[pos] = serverSel;
    }

    const serverHoldsLocalAnswer =
      settleSentAnswers(
        uncertainSaves,
        learnerId,
        attemptId,
        pos,
        buffer[String(pos)],
        serverAnsTs
      ) &&
      isNewest &&
      sameAnswer(serverSel, localSel);

    const useAnswerTs = serverAnsTs !== null || localAnsTs !== null;
    const useFlagTs = serverFlagTs !== null || localFlagTs !== null;

    let nextSel: string[] | null = localSel;
    let nextAnsTs = localAnsTs;
    let answerConfirmedByServer = false;
    let answerChanged = false;

    if (useAnswerTs) {
      if (
        serverAnsTs !== null &&
        (localAnsTs === null ||
          serverAnsTs > localAnsTs ||
          (serverAnsTs === localAnsTs &&
            (sameAnswer(serverSel, localSel) || serverResp.sequenceRev >= localRev)))
      ) {
        if (
          !sameAnswer(nextSel, serverSel) ||
          nextAnsTs !== serverAnsTs ||
          storedSelectionOrderDiffers(localResp?.selectedOptionIds, serverSel)
        ) {
          answerChanged = true;
        }
        nextSel = serverSel;
        nextAnsTs = serverAnsTs;
        answerConfirmedByServer = true;
      } else if (serverHoldsLocalAnswer) {
        if (storedSelectionOrderDiffers(localResp?.selectedOptionIds, serverSel)) {
          answerChanged = true;
        }
        nextSel = serverSel;
        answerConfirmedByServer = true;
      }
    } else if (
      serverResp.sequenceRev > localRev ||
      (serverResp.sequenceRev > 0 &&
        serverResp.sequenceRev === localRev &&
        !sameAnswer(serverSel, localSel))
    ) {
      nextSel = serverSel;
      answerConfirmedByServer = true;
      answerChanged = true;
    } else if (
      (serverResp.sequenceRev === 0 && localRev === 0) ||
      serverHoldsLocalAnswer
    ) {
      if (storedSelectionOrderDiffers(localResp?.selectedOptionIds, serverSel)) {
        answerChanged = true;
      }
      nextSel = serverSel;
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
    const nextSelectedOptionId = nextSel?.[0] ?? null;

    if (answerChanged || flagChanged || revChanged) {
      next[pos] = {
        selectedOptionId: nextSelectedOptionId,
        selectedOptionIds: nextSel,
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
    } else if (useAnswerTs && isNewest && !sameAnswer(serverSel, localSel)) {
      unsavedAnswerPositions.push(pos);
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
        selectedOptionIds: nextSel,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: serverResp.updatedAt ?? localResp?.updatedAt ?? new Date().toISOString(),
        confirmed: answerConfirmedByServer && flagConfirmedByServer,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
        answerConfirmed: answerConfirmedByServer,
        flagConfirmed: flagConfirmedByServer,
        serverConfirmedOptionId: serverSel?.[0] ?? null,
        serverConfirmedOptionIds: serverSel,
        serverConfirmedAnswerMs: serverAnsTs,
      });
    } else if (answerConfirmedByServer && flagConfirmedByServer && serverResp.sequenceRev > 0) {
      markAttemptOfflineEntryConfirmed(learnerId, attemptId, pos, serverResp.sequenceRev, {
        kind: 'both',
        serverConfirmedOptionId: serverSel?.[0] ?? null,
        serverConfirmedOptionIds: serverSel,
      });
    }
  }

  return {
    next,
    confirmedPositions,
    confirmedAnswerPositions,
    confirmedFlagPositions,
    unsavedAnswerPositions,
    serverConfirmedOptions,
    serverConfirmedOptionIds,
    changed,
  };
}

/**
 * Merges cross-tab `localStorage` `storage` event entries into local runner state
 * independently for answers and flags.
 */
export function mergeStorageBufferIntoResponses(
  prev: LocalResponseMap,
  buffer: AttemptOfflineBuffer,
  items?: readonly AttemptItemDTO[],
  uncertainSaves?: UncertainAnswerSaves,
  serverAnswerTimes?: ServerAnswerTimes
): {
  next: LocalResponseMap;
  confirmedPositions: number[];
  confirmedAnswerPositions: number[];
  confirmedFlagPositions: number[];
  serverConfirmedOptions: Record<number, string | null>;
  serverConfirmedOptionIds: Record<number, string[] | null>;
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const confirmedPositions: number[] = [];
  const confirmedAnswerPositions: number[] = [];
  const confirmedFlagPositions: number[] = [];
  const serverConfirmedOptions: Record<number, string | null> = {};
  const serverConfirmedOptionIds: Record<number, string[] | null> = {};
  const orderedByPos = items
    ? new Map<number, string[]>(items.map((item) => [item.itemPosition, item.options.map((o) => o.optionId)]))
    : null;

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
    const orderedOptionIds = orderedByPos?.get(pos);
    const localResp = prev[pos];
    const localRev = localResp?.sequenceRev ?? 0;

    const entrySel = getResponseSelection(entry, orderedOptionIds);
    const localSel = getResponseSelection(localResp, orderedOptionIds);

    if (
      entry.serverConfirmedOptionIds !== undefined ||
      entry.serverConfirmedOptionId !== undefined
    ) {
      const confirmedSel = normalizeSelectedOptionIds(
        entry.serverConfirmedOptionIds,
        entry.serverConfirmedOptionId,
        orderedOptionIds
      );
      const confirmedAtMs = getEntryServerAnswerMs(entry);
      if (noteServerAnswer(serverAnswerTimes, pos, entry, confirmedSel, confirmedAtMs)) {
        serverConfirmedOptions[pos] = confirmedSel?.[0] ?? null;
        serverConfirmedOptionIds[pos] = confirmedSel;
      }
    }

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
          (!sameAnswer(entrySel, localSel) || entry.flagged !== localResp?.flagged))
      ) {
        next[pos] = {
          selectedOptionId: entrySel?.[0] ?? null,
          selectedOptionIds: entrySel,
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

    let nextSel = localSel;
    let nextAnsTs = localAnsTs;
    let itemChanged = false;
    const entryAnsConfirmed = isEntryAnswerConfirmed(entry);
    const entryFlagConfirmed = isEntryFlagConfirmed(entry);

    // Another tab shares its sent answers, and settles this tab's once it confirms a newer one.
    const sent = getUncertainAnswerSave(uncertainSaves, pos, entry);
    const settledByOtherTab =
      sent === null ||
      (entryAnsConfirmed &&
        getEntryUncertainAnswerSentAtMs(entry) === null &&
        entryAnsTs !== null &&
        entryAnsTs >= sent.lastAtMs);
    if (settledByOtherTab) uncertainSaves?.delete(pos);
    else uncertainSaves?.set(pos, sent);

    if (
      entryAnsTs !== null &&
      (localAnsTs === null ||
        entryAnsTs > localAnsTs ||
        (entryAnsTs === localAnsTs && entryAnsConfirmed && !sameAnswer(entrySel, localSel)))
    ) {
      nextSel = entrySel;
      nextAnsTs = entryAnsTs;
      itemChanged = true;
    } else if (
      entryAnsConfirmed &&
      sameAnswer(entrySel, localSel) &&
      storedSelectionOrderDiffers(localResp?.selectedOptionIds, entrySel)
    ) {
      nextSel = entrySel;
      itemChanged = true;
    }
    if (
      entryAnsConfirmed &&
      (localAnsTs === null ||
        (entryAnsTs !== null && entryAnsTs >= localAnsTs) ||
        (settledByOtherTab && sameAnswer(entrySel, localSel)))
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
        selectedOptionId: nextSel?.[0] ?? null,
        selectedOptionIds: nextSel,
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
    serverConfirmedOptions,
    serverConfirmedOptionIds,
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
  orderedOptionIds?: readonly string[];
  uncertainSaves?: UncertainAnswerSaves;
  serverAnswerTimes?: ServerAnswerTimes;
}): {
  shouldUpdateState: boolean;
  shouldClearUnconfirmed: boolean;
  shouldClearAnswerUnconfirmed: boolean;
  shouldClearFlagUnconfirmed: boolean;
  /** False when a newer server answer is already known, so the one in this reply is outdated. */
  serverAnswerIsNewest: boolean;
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
    orderedOptionIds,
    uncertainSaves,
    serverAnswerTimes,
  } = params;

  const savedSel = getResponseSelection(saved, orderedOptionIds);
  const localSel = getResponseSelection(latestLocal, orderedOptionIds);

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
        selectedOptionId: savedSel?.[0] ?? null,
        selectedOptionIds: savedSel,
        flagged: saved.flagged,
        sequenceRev: saved.sequenceRev,
        updatedAt: saved.savedAt,
        confirmed: true,
        serverConfirmedOptionId: savedSel?.[0] ?? null,
        serverConfirmedOptionIds: savedSel,
      });
    } else {
      markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, payloadSequenceRev, {
        kind: 'both',
        serverConfirmedOptionId: savedSel?.[0] ?? null,
        serverConfirmedOptionIds: savedSel,
      });
    }

    const nextEntry: AttemptResponseStateDTO = {
      selectedOptionId: savedSel?.[0] ?? null,
      selectedOptionIds: savedSel,
      flagged: saved.flagged,
      sequenceRev: saved.sequenceRev,
      updatedAt: saved.savedAt,
    };

    const localRev = latestLocal?.sequenceRev ?? 0;
    const serverCoversLocal = saved.sequenceRev >= localRev || sameAnswer(savedSel, localSel);

    return {
      shouldUpdateState: serverCoversLocal,
      shouldClearUnconfirmed: serverCoversLocal,
      shouldClearAnswerUnconfirmed: serverCoversLocal,
      shouldClearFlagUnconfirmed: serverCoversLocal,
      serverAnswerIsNewest: true,
      nextEntry,
    };
  }

  // Independent answer reconciliation:
  // Server covers local answer iff server's answerUpdatedAtMs >= local's answerUpdatedAtMs,
  // or local has no answer timestamp yet, or the server already holds the exact same answer set
  // and no other sent answer can still replace it.
  const effectiveSavedAnsTs = savedAnsTs ?? (kind === 'answer' ? sentAnswerUpdatedAtMs : null);
  const buffered = readAttemptOfflineBuffer(learnerId, attemptId)[String(itemPosition)];
  const isNewest = noteServerAnswer(
    serverAnswerTimes,
    itemPosition,
    buffered,
    savedSel,
    effectiveSavedAnsTs
  );
  const serverMatchesLocalAnswer =
    settleSentAnswers(
      uncertainSaves,
      learnerId,
      attemptId,
      itemPosition,
      buffered,
      effectiveSavedAnsTs
    ) &&
    isNewest &&
    sameAnswer(savedSel, localSel);
  const serverCoversLocalAnswer =
    localAnsTs === null
      ? true
      : (effectiveSavedAnsTs !== null && effectiveSavedAnsTs >= localAnsTs) ||
        serverMatchesLocalAnswer;

  const nextSel = serverCoversLocalAnswer ? savedSel : localSel;
  const nextAnsTs = serverCoversLocalAnswer
    ? effectiveSavedAnsTs !== null && (localAnsTs === null || effectiveSavedAnsTs >= localAnsTs)
      ? effectiveSavedAnsTs
      : localAnsTs
    : localAnsTs;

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
  const nextSelectedOptionId = nextSel?.[0] ?? null;

  // Persist authoritative confirmed fields into localStorage without clobbering newer unconfirmed fields
  if (kind === 'answer') {
    if (serverCoversLocalAnswer) {
      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition,
        selectedOptionId: nextSelectedOptionId,
        selectedOptionIds: nextSel,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: saved.savedAt,
        confirmed: serverCoversLocalFlag,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
        answerConfirmed: true,
        flagConfirmed: serverCoversLocalFlag,
        serverConfirmedOptionId: savedSel?.[0] ?? null,
        serverConfirmedOptionIds: savedSel,
        serverConfirmedAnswerMs: effectiveSavedAnsTs,
      });
    } else {
      markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, nextRev, {
        kind: 'answer',
        confirmedTimestampMs: effectiveSavedAnsTs,
        serverConfirmedOptionId: savedSel?.[0] ?? null,
        serverConfirmedOptionIds: savedSel,
      });
    }
  } else if (kind === 'flag') {
    if (serverCoversLocalFlag) {
      writeAttemptOfflineEntry(learnerId, attemptId, {
        itemPosition,
        selectedOptionId: nextSelectedOptionId,
        selectedOptionIds: nextSel,
        flagged: nextFlagged,
        sequenceRev: nextRev,
        updatedAt: saved.savedAt,
        confirmed: serverCoversLocalAnswer,
        answerUpdatedAtMs: nextAnsTs,
        flagUpdatedAtMs: nextFlagTs,
        answerConfirmed: serverCoversLocalAnswer,
        flagConfirmed: true,
        serverConfirmedOptionId: savedSel?.[0] ?? null,
        serverConfirmedOptionIds: savedSel,
        serverConfirmedAnswerMs: effectiveSavedAnsTs,
      });
    } else {
      markAttemptOfflineEntryConfirmed(learnerId, attemptId, itemPosition, nextRev, {
        kind: 'flag',
        confirmedTimestampMs: effectiveSavedFlagTs,
        serverConfirmedOptionId: savedSel?.[0] ?? null,
        serverConfirmedOptionIds: savedSel,
      });
    }
  } else {
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition,
      selectedOptionId: nextSelectedOptionId,
      selectedOptionIds: nextSel,
      flagged: nextFlagged,
      sequenceRev: nextRev,
      updatedAt: saved.savedAt,
      confirmed: serverCoversLocalAnswer && serverCoversLocalFlag,
      answerUpdatedAtMs: nextAnsTs,
      flagUpdatedAtMs: nextFlagTs,
      answerConfirmed: serverCoversLocalAnswer,
      flagConfirmed: serverCoversLocalFlag,
      serverConfirmedOptionId: savedSel?.[0] ?? null,
      serverConfirmedOptionIds: savedSel,
      serverConfirmedAnswerMs: effectiveSavedAnsTs,
    });
  }

  const nextEntry: AttemptResponseStateDTO = {
    selectedOptionId: nextSelectedOptionId,
    selectedOptionIds: nextSel,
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
    serverAnswerIsNewest: isNewest,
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
  buffered: AttemptOfflineEntry | undefined,
  orderedOptionIds?: readonly string[]
): AttemptResponseStateDTO {
  const localSel = getResponseSelection(local, orderedOptionIds);
  const localResp: AttemptResponseStateDTO = local
    ? {
        ...local,
        selectedOptionId: localSel?.[0] ?? null,
        selectedOptionIds: localSel,
      }
    : {
        selectedOptionId: null,
        selectedOptionIds: null,
        flagged: false,
        sequenceRev: 0,
        updatedAt: null,
        answerUpdatedAtMs: null,
        flagUpdatedAtMs: null,
      };

  if (!buffered || typeof buffered.sequenceRev !== 'number' || !Number.isFinite(buffered.sequenceRev)) {
    return localResp;
  }

  const bufSel = getResponseSelection(buffered, orderedOptionIds);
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
        selectedOptionId: bufSel?.[0] ?? null,
        selectedOptionIds: bufSel,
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

  const chosenSel = useBufferedAnswer ? bufSel : localSel;

  return {
    selectedOptionId: chosenSel?.[0] ?? null,
    selectedOptionIds: chosenSel,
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
  buffer: AttemptOfflineBuffer,
  uncertainSaves?: UncertainAnswerSaves,
  serverAnswerTimes?: ServerAnswerTimes
): {
  next: LocalResponseMap;
  unconfirmedPositions: number[];
  unconfirmedAnswerPositions: number[];
  unconfirmedFlagPositions: number[];
  serverConfirmedOptions: Record<number, string | null>;
  serverConfirmedOptionIds: Record<number, string[] | null>;
  changed: boolean;
} {
  let changed = false;
  const next: LocalResponseMap = { ...prev };
  const unconfirmedPositions: number[] = [];
  const unconfirmedAnswerPositions: number[] = [];
  const unconfirmedFlagPositions: number[] = [];
  const serverConfirmedOptions: Record<number, string | null> = {};
  const serverConfirmedOptionIds: Record<number, string[] | null> = {};

  for (const item of items) {
    const pos = item.itemPosition;
    const orderedOptionIds = getOrderedOptionIds(item);
    const itemServerSel = getResponseSelection(item.response, orderedOptionIds);
    serverConfirmedOptions[pos] = itemServerSel?.[0] ?? null;
    serverConfirmedOptionIds[pos] = itemServerSel;

    const buffered = buffer[String(pos)];
    const itemServerAnsTs = getAnswerTs(item.response);
    const bufServerAnsTs = getEntryServerAnswerMs(buffered);
    const pageIsNewest = noteServerAnswer(
      serverAnswerTimes,
      pos,
      buffered,
      itemServerSel,
      itemServerAnsTs
    );
    if (
      !buffered ||
      typeof buffered.sequenceRev !== 'number' ||
      !Number.isFinite(buffered.sequenceRev)
    ) {
      continue;
    }

    const bufAnsTs = getAnswerTs(buffered);
    if (
      buffered.serverConfirmedOptionIds !== undefined ||
      buffered.serverConfirmedOptionId !== undefined
    ) {
      const bufServerConfirmed = normalizeSelectedOptionIds(
        buffered.serverConfirmedOptionIds,
        buffered.serverConfirmedOptionId,
        orderedOptionIds
      );
      if (
        bufServerAnsTs !== null
          ? !pageIsNewest
          : bufServerConfirmed !== null ||
            (isEntryAnswerConfirmed(buffered) &&
              bufAnsTs !== null &&
              (itemServerAnsTs === null || bufAnsTs > itemServerAnsTs))
      ) {
        serverConfirmedOptions[pos] = bufServerConfirmed?.[0] ?? null;
        serverConfirmedOptionIds[pos] = bufServerConfirmed;
      }
    }

    const sent = getUncertainAnswerSave(uncertainSaves, pos, buffered);
    if (sent !== null) uncertainSaves?.set(pos, sent);

    const current = prev[pos] ?? item.response;
    const currentRev = current?.sequenceRev ?? 0;
    const bufSel = getResponseSelection(buffered, orderedOptionIds);
    const curSel = getResponseSelection(current, orderedOptionIds);

    const curAnsTs = getAnswerTs(current);
    const bufFlagTs = getFlagTs(buffered);
    const curFlagTs = getFlagTs(current);
    const useTs =
      bufAnsTs !== null || curAnsTs !== null || bufFlagTs !== null || curFlagTs !== null;

    if (!useTs) {
      const hasAnswerDiff =
        sent !== null || !sameAnswer(bufSel, serverConfirmedOptionIds[pos]);
      if (
        buffered.sequenceRev > currentRev ||
        (buffered.sequenceRev === currentRev &&
          buffered.confirmed &&
          (!sameAnswer(bufSel, curSel) || buffered.flagged !== current?.flagged))
      ) {
        next[pos] = {
          selectedOptionId: bufSel?.[0] ?? null,
          selectedOptionIds: bufSel,
          flagged: buffered.flagged,
          sequenceRev: buffered.sequenceRev,
          updatedAt: buffered.updatedAt,
        };
        changed = true;
        if (!buffered.confirmed) {
          unconfirmedPositions.push(pos);
          if (hasAnswerDiff) {
            unconfirmedAnswerPositions.push(pos);
          }
          unconfirmedFlagPositions.push(pos);
        }
      } else if (!buffered.confirmed && buffered.sequenceRev > item.response.sequenceRev) {
        unconfirmedPositions.push(pos);
        if (hasAnswerDiff) {
          unconfirmedAnswerPositions.push(pos);
        }
        unconfirmedFlagPositions.push(pos);
      }
      continue;
    }

    const bufAnsConfirmed = isEntryAnswerConfirmed(buffered);
    const bufFlagConfirmed = isEntryFlagConfirmed(buffered);

    let nextSel = curSel;
    let nextAnsTs = curAnsTs;
    let itemChanged = false;

    if (
      bufAnsTs !== null &&
      (curAnsTs === null ||
        bufAnsTs > curAnsTs ||
        (bufAnsTs === curAnsTs && bufAnsConfirmed && !sameAnswer(bufSel, curSel)))
    ) {
      nextSel = bufSel;
      nextAnsTs = bufAnsTs;
      itemChanged = true;
    }
    const hasAnswerDiff =
      sent !== null || !sameAnswer(bufSel, serverConfirmedOptionIds[pos]);
    if (
      !bufAnsConfirmed &&
      hasAnswerDiff &&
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
        selectedOptionId: nextSel?.[0] ?? null,
        selectedOptionIds: nextSel,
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
    serverConfirmedOptionIds,
    changed,
  };
}

/**
 * Picks the item position that was answered or flagged most recently for
 * cross-computer Resume when no local device position exists.
 * Treats any non-empty option-ID list (including partial drafts) as touched.
 */
export function resolveLastTouchedItemPosition(items: readonly AttemptItemDTO[]): number {
  let bestPos = 0;
  let bestMs = -Infinity;

  for (const item of items) {
    const {
      selectedOptionId,
      selectedOptionIds,
      flagged,
      updatedAt,
      answerUpdatedAtMs,
      flagUpdatedAtMs,
    } = item.response;
    if (!isQuestionTouched(selectedOptionIds, selectedOptionId) && !flagged) continue;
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
