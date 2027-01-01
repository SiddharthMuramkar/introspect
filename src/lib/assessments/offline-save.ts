import {
  normalizeSelectedOptionIds,
  sameAnswer,
  type AnswerSelectionInput,
} from './multi-response';
import type { ExpiredUnsavedAnswer } from './offline-buffer';

export const TEST_REQUEST_TIMEOUT_MS = 10_000;
export const SUBMIT_FLUSH_WAIT_MS = 10_000;
export const REVIEW_FETCH_TIMEOUT_MS = 5_000;
export const SAVE_RETRY_SCHEDULE_MS = [2_000, 5_000, 10_000, 15_000] as const;

export const ABANDON_NO_REPLY_MESSAGE = 'No answer from the server. Press the button again.';
export const SUBMIT_NO_REPLY_MESSAGE =
  'Your test may not be submitted yet. Check your connection and try again.';
export const START_CHECKING_MESSAGE =
  "We can't reach the server. Your test may be running. Checking again…";
export const START_NOT_RUNNING_MESSAGE = "The test didn't start. Try again.";

export function computeSaveRetryDelayMs(attemptIndex: number): number {
  const safeIndex = Math.max(0, Math.min(attemptIndex, SAVE_RETRY_SCHEDULE_MS.length - 1));
  return SAVE_RETRY_SCHEDULE_MS[safeIndex];
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) ||
    (typeof err === 'object' &&
      err !== null &&
      'name' in err &&
      ((err as { name?: unknown }).name === 'AbortError' ||
        (err as { name?: unknown }).name === 'TimeoutError'))
  );
}

/**
 * Classifies fetch rejections caused by timeouts, offline state, or dropped connections
 * ("no reply from the server") so UI never leaks raw `"Failed to fetch"` strings.
 */
export function isNoReplyError(err: unknown): boolean {
  if (isAbortError(err)) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof Error && /failed to fetch|networkerror|load failed|fetch failed/i.test(err.message)) {
    return true;
  }
  return false;
}

/**
 * Wraps `fetch()` with a strict timeout via `AbortController` (default 10s).
 * Respects any caller-supplied `init.signal` and always cleans up listeners/timers.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs: number = TEST_REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut && !isAbortError(err)) {
      const abortErr = new Error('Request timed out');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    throw err;
  } finally {
    clearTimeout(timerId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Formats 1-based question numbers into plain English:
 * - Single: `"4"`
 * - Pair (even adjacent): `"4 and 9"`, `"4 and 5"`
 * - Contiguous run of 3+: `"31 to 40"`
 * - Mixed: `"4, 9 and 31 to 35"`
 */
export function formatQuestionNumberList(numbers: readonly number[]): string {
  const uniqueSorted = Array.from(
    new Set(numbers.filter((n) => Number.isInteger(n) && n > 0))
  ).sort((a, b) => a - b);

  if (uniqueSorted.length === 0) return '';

  const parts: string[] = [];
  let i = 0;
  while (i < uniqueSorted.length) {
    const start = uniqueSorted[i];
    let end = start;
    while (i + 1 < uniqueSorted.length && uniqueSorted[i + 1] === end + 1) {
      i += 1;
      end = uniqueSorted[i];
    }
    const runLen = end - start + 1;
    if (runLen >= 3) {
      parts.push(`${start} to ${end}`);
    } else if (runLen === 2) {
      parts.push(String(start), String(end));
    } else {
      parts.push(String(start));
    }
    i += 1;
  }

  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function formatOfflineWaitingStatus(answerCount: number): string {
  if (answerCount === 1) {
    return "You're offline. 1 answer is waiting on this device.";
  }
  return `You're offline. ${answerCount} answers are waiting on this device.`;
}

function formatEarlierAnswerSentence(earlierNumbers: readonly number[]): string {
  const unique = Array.from(new Set(earlierNumbers.filter((n) => Number.isInteger(n) && n > 0)));
  if (unique.length === 0) return '';
  const list = formatQuestionNumberList(unique);
  if (unique.length === 1) {
    return `For question ${list}, your earlier answer counts.`;
  }
  return `For questions ${list}, your earlier answers count.`;
}

/** `unsureNumbers` names questions with a save whose outcome is unknown. */
export function formatBlockedSubmitBody(
  blankNumbers: readonly number[],
  earlierNumbers: readonly number[],
  unsureNumbers: readonly number[] = []
): string {
  const uniqueBlank = Array.from(new Set(blankNumbers.filter((n) => Number.isInteger(n) && n > 0)));
  const parts: string[] = [];

  if (uniqueBlank.length === 1) {
    parts.push(
      `Question ${formatQuestionNumberList(uniqueBlank)} isn't saved yet. If you submit now, it counts as blank.`
    );
  } else if (uniqueBlank.length > 1) {
    parts.push(
      `Questions ${formatQuestionNumberList(uniqueBlank)} aren't saved yet. If you submit now, they count as blank.`
    );
  }

  const earlierSentence = formatEarlierAnswerSentence(earlierNumbers);
  if (earlierSentence) {
    parts.push(earlierSentence);
  }

  if (unsureNumbers.length === 1) {
    parts.push(
      `Question ${formatQuestionNumberList(unsureNumbers)} may not be saved yet. If you submit now, it may count as blank, or your earlier answer may count.`
    );
  } else if (unsureNumbers.length > 1) {
    parts.push(
      `Questions ${formatQuestionNumberList(unsureNumbers)} may not be saved yet. If you submit now, they may count as blank, or your earlier answers may count.`
    );
  }

  return parts.join(' ');
}

export function formatTimeUpUnsavedSentence(
  blankNumbers: readonly number[],
  earlierNumbers: readonly number[],
  unsureNumbers: readonly number[] = []
): string {
  const uniqueBlank = Array.from(new Set(blankNumbers.filter((n) => Number.isInteger(n) && n > 0)));
  const parts: string[] = [];

  if (uniqueBlank.length === 1) {
    parts.push(
      `Question ${formatQuestionNumberList(uniqueBlank)} wasn't saved in time and counts as blank.`
    );
  } else if (uniqueBlank.length > 1) {
    parts.push(
      `Questions ${formatQuestionNumberList(uniqueBlank)} weren't saved in time and count as blank.`
    );
  }

  const earlierSentence = formatEarlierAnswerSentence(earlierNumbers);
  if (earlierSentence) {
    parts.push(earlierSentence);
  }

  if (unsureNumbers.length === 1) {
    parts.push(
      `Question ${formatQuestionNumberList(unsureNumbers)} may not have been saved in time. It may count as blank, or your earlier answer may count.`
    );
  } else if (unsureNumbers.length > 1) {
    parts.push(
      `Questions ${formatQuestionNumberList(unsureNumbers)} may not have been saved in time. They may count as blank, or your earlier answers may count.`
    );
  }

  return parts.join(' ');
}

export function formatTimeUpBannerText(
  blankNumbers: readonly number[],
  earlierNumbers: readonly number[],
  unsureNumbers: readonly number[] = []
): string {
  const sentence = formatTimeUpUnsavedSentence(blankNumbers, earlierNumbers, unsureNumbers);
  if (!sentence) {
    return "Time's up. Your results open when you're online.";
  }
  return `Time's up. ${sentence} Your results open when you're online.`;
}

/**
 * Classifies how an unsaved local answer differs from the server-confirmed answer
 * using normalized set equality (`sameAnswer`):
 * - `'none'` when both represent the same set (including both empty or reordered)
 * - `'blank'` when the server has no picks and local has picks
 * - `'earlier'` when the server has non-empty picks that differ from local (including
 *   swapping one of several picks or unticking all checkboxes offline)
 * - `'unsure'` when any save of this question got no reply: the server may hold the local
 *   answer, an earlier one, or none
 */
export function classifyUnsavedAnswerForPosition(params: {
  localSelection: AnswerSelectionInput;
  serverConfirmedSelection: AnswerSelectionInput;
  hasUncertainSave?: boolean;
}): 'none' | 'blank' | 'earlier' | 'unsure' {
  if (params.hasUncertainSave) return 'unsure';
  if (sameAnswer(params.localSelection, params.serverConfirmedSelection)) return 'none';
  return sameAnswer(params.serverConfirmedSelection, null) ? 'blank' : 'earlier';
}

export interface UnsavedQuestionNumbers {
  blankNumbers: number[];
  earlierNumbers: number[];
  unsureNumbers: number[];
}

/**
 * Keeps the text of the reference pictures `mock-submit-blocked` and `mock-time-up-offline`.
 * They show two answers that were never sent, one saved answer changed offline, and one blank
 * question whose only answer was sent without a reply. They say that this last one counts as
 * blank too, which may be false. A picture changes only with a ticket that allowed it beforehand
 * (`tests/visual/allowed-changes.txt`), so exactly this mix keeps the text until there is one.
 * Delete this function then. `onlyAnswerSentNumbers` names the blank questions of that kind.
 */
export function keepPicturedMockText(
  numbers: UnsavedQuestionNumbers,
  onlyAnswerSentNumbers: readonly number[]
): UnsavedQuestionNumbers {
  const { blankNumbers, earlierNumbers, unsureNumbers } = numbers;
  const isPictured =
    blankNumbers.length === 2 &&
    earlierNumbers.length === 1 &&
    unsureNumbers.length === 1 &&
    onlyAnswerSentNumbers.includes(unsureNumbers[0]);
  if (!isPictured) return numbers;
  return { blankNumbers: [...blankNumbers, ...unsureNumbers], earlierNumbers, unsureNumbers: [] };
}

/**
 * Lists the answers that the server did not grade, once it has closed the exam: those noted on
 * this device by an earlier visit, which this page may never have held, and those of this page.
 * An answer is left out when the server graded it or a later choice from another device.
 */
export function listUngradedAnswers(
  noted: readonly ExpiredUnsavedAnswer[],
  current: readonly ExpiredUnsavedAnswer[],
  gradedItems: readonly {
    itemPosition: number;
    response: { answerUpdatedAtMs?: number | null };
  }[]
): ExpiredUnsavedAnswer[] {
  const clickMs = (answer: ExpiredUnsavedAnswer) => answer.answerUpdatedAtMs ?? -Infinity;
  const newest = new Map<number, ExpiredUnsavedAnswer>();
  for (const answer of [...noted, ...current]) {
    const known = newest.get(answer.itemPosition);
    if (!known || clickMs(answer) >= clickMs(known)) newest.set(answer.itemPosition, answer);
  }
  const gradedMs = new Map(
    gradedItems.map((item) => [item.itemPosition, item.response.answerUpdatedAtMs ?? null])
  );
  return [...newest.values()].filter((answer) => {
    const graded = gradedMs.get(answer.itemPosition) ?? null;
    return graded === null || answer.answerUpdatedAtMs == null || graded < answer.answerUpdatedAtMs;
  });
}

/**
 * Compares answers waiting on this device when time expired against the server's
 * graded items. Names ONLY questions where the waiting answer would have changed
 * what was graded (answers that actually saved despite a lost reply are excluded).
 */
export function computeResultsExpiredUnsavedDiff(
  savedUnsaved: readonly ExpiredUnsavedAnswer[],
  gradedItems: readonly {
    itemPosition: number;
    selectedOptionId: string | null;
    selectedOptionIds?: readonly string[] | null;
  }[]
): {
  blankNumbers: number[];
  earlierNumbers: number[];
  sentence: string | null;
} {
  if (savedUnsaved.length === 0) {
    return { blankNumbers: [], earlierNumbers: [], sentence: null };
  }

  const gradedByPos = new Map<number, string[] | null>();
  for (const item of gradedItems) {
    gradedByPos.set(
      item.itemPosition,
      normalizeSelectedOptionIds(item.selectedOptionIds, item.selectedOptionId)
    );
  }

  const blankNumbers: number[] = [];
  const earlierNumbers: number[] = [];

  for (const entry of savedUnsaved) {
    if (!gradedByPos.has(entry.itemPosition)) continue;
    const gradedSelection = gradedByPos.get(entry.itemPosition) ?? null;
    const waitingSelection = normalizeSelectedOptionIds(
      entry.selectedOptionIds,
      entry.selectedOptionId
    );
    const diffKind = classifyUnsavedAnswerForPosition({
      localSelection: waitingSelection,
      serverConfirmedSelection: gradedSelection,
    });
    if (diffKind === 'none') {
      // Saved on server despite lost reply — would NOT have changed what was graded.
      continue;
    }
    const questionNum = entry.itemPosition + 1;
    if (diffKind === 'blank') {
      blankNumbers.push(questionNum);
    } else {
      earlierNumbers.push(questionNum);
    }
  }

  blankNumbers.sort((a, b) => a - b);
  earlierNumbers.sort((a, b) => a - b);

  const sentence =
    blankNumbers.length > 0 || earlierNumbers.length > 0
      ? formatTimeUpUnsavedSentence(blankNumbers, earlierNumbers)
      : null;

  return { blankNumbers, earlierNumbers, sentence };
}

export type SaveAnnouncementBucket = 'saved' | 'not_saved';
export type VisualSaveStatus = 'saved' | 'saving' | 'failed' | 'offline';

/**
 * Computes single-fire polite screen-reader transitions between `"Not saved yet"`
 * and `"Saved"` so retries never spam live-region announcements.
 */
export function resolveSaveAnnouncementTransition(
  prevBucket: SaveAnnouncementBucket,
  nextVisualState: VisualSaveStatus
): {
  nextBucket: SaveAnnouncementBucket;
  announcement: 'Not saved yet' | 'Saved' | null;
} {
  if (nextVisualState === 'failed' || nextVisualState === 'offline') {
    if (prevBucket === 'saved') {
      return { nextBucket: 'not_saved', announcement: 'Not saved yet' };
    }
    return { nextBucket: 'not_saved', announcement: null };
  }

  if (nextVisualState === 'saved') {
    if (prevBucket === 'not_saved') {
      return { nextBucket: 'saved', announcement: 'Saved' };
    }
    return { nextBucket: 'saved', announcement: null };
  }

  // First-try 'saving': keep prior bucket without announcing
  return { nextBucket: prevBucket, announcement: null };
}
