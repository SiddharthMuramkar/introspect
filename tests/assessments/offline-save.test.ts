import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MockExamTimer } from '@/components/mocks/MockExamRunner';
import {
  ABANDON_NO_REPLY_MESSAGE,
  START_CHECKING_MESSAGE,
  START_NOT_RUNNING_MESSAGE,
  TEST_REQUEST_TIMEOUT_MS,
  REVIEW_FETCH_TIMEOUT_MS,
  SUBMIT_FLUSH_WAIT_MS,
  computeResultsExpiredUnsavedDiff,
  computeSaveRetryDelayMs,
  fetchWithTimeout,
  formatBlockedSubmitBody,
  formatOfflineWaitingStatus,
  formatQuestionNumberList,
  formatTimeUpBannerText,
  formatTimeUpUnsavedSentence,
  isNoReplyError,
  listUngradedAnswers,
  resolveSaveAnnouncementTransition,
} from '@/lib/assessments/offline-save';
import { checkStartOutcomeOnce } from '@/components/assessments/briefing-recovery';
import {
  clearAttemptOfflineBuffer,
  getAttemptExpiredUnsavedStorageKey,
  getUnconfirmedAnswerOfflineEntries,
  getUnconfirmedFlagOfflineEntries,
  readAttemptExpiredUnsavedAnswers,
  readAttemptOfflineBuffer,
  writeAttemptExpiredUnsavedAnswers,
  writeAttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import {
  hydrateResponsesFromDeviceBuffer,
  mergeServerItemsIntoResponses,
  reconcileSavedResponse,
  type LocalResponseMap,
} from '@/components/assessments/runner-sync';
import type { AttemptItemDTO } from '@/lib/assessments/types';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeItem(
  itemPosition: number,
  response?: Partial<AttemptItemDTO['response']>
): AttemptItemDTO {
  return {
    itemPosition,
    itemId: `item_${itemPosition}`,
    itemRevisionId: `rev_${itemPosition}`,
    slotId: `slot_${itemPosition}`,
    scenarioId: null,
    stemMarkdown: `Question ${itemPosition + 1}`,
    options: [
      { displayLetter: 'A', optionId: `opt_${itemPosition}_a`, textMarkdown: 'A', displayOrder: 0 },
      { displayLetter: 'B', optionId: `opt_${itemPosition}_b`, textMarkdown: 'B', displayOrder: 1 },
    ],
    response: {
      selectedOptionId: null,
      flagged: false,
      sequenceRev: 0,
      updatedAt: null,
      answerUpdatedAtMs: null,
      flagUpdatedAtMs: null,
      ...response,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Ticket #150 Slice 2 — Retry schedule, request timeouts, copy formatting, & screen reader announcements', () => {
  it('uses exact retry schedule 2s, 5s, 10s, then every 15s and 10s/5s timeouts', () => {
    expect(TEST_REQUEST_TIMEOUT_MS).toBe(10_000);
    expect(SUBMIT_FLUSH_WAIT_MS).toBe(10_000);
    expect(REVIEW_FETCH_TIMEOUT_MS).toBe(5_000);

    expect(computeSaveRetryDelayMs(0)).toBe(2_000);
    expect(computeSaveRetryDelayMs(1)).toBe(5_000);
    expect(computeSaveRetryDelayMs(2)).toBe(10_000);
    expect(computeSaveRetryDelayMs(3)).toBe(15_000);
    expect(computeSaveRetryDelayMs(4)).toBe(15_000);
    expect(computeSaveRetryDelayMs(20)).toBe(15_000);
  });

  it('aborts hung requests after timeoutMs and classifies network/timeout errors as no-reply', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const promise = fetchWithTimeout('/api/test', { method: 'PUT' }, 10_000);
    const assertion = expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    expect(isNoReplyError(new TypeError('Failed to fetch'))).toBe(true);
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    expect(isNoReplyError(abortErr)).toBe(true);
    expect(isNoReplyError(new Error('Validation error'))).toBe(false);
  });

  it('formats question lists with singular, pairs, and contiguous ranges ("31 to 40")', () => {
    expect(formatQuestionNumberList([4])).toBe('4');
    expect(formatQuestionNumberList([4, 9])).toBe('4 and 9');
    expect(formatQuestionNumberList([4, 5])).toBe('4 and 5');
    expect(formatQuestionNumberList([4, 9, 12])).toBe('4, 9 and 12');
    expect(formatQuestionNumberList([31, 32, 33, 34, 35, 36, 37, 38, 39, 40])).toBe('31 to 40');
    expect(formatQuestionNumberList([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe('1 to 10');
    expect(formatQuestionNumberList([4, 9, 31, 32, 33, 34, 35])).toBe('4, 9 and 31 to 35');
    expect(formatQuestionNumberList([9, 4, 4])).toBe('4 and 9');
  });

  it('formats offline status, blocked submit box, time-up banner, and results sentences accurately', () => {
    expect(formatOfflineWaitingStatus(1)).toBe(
      "You're offline. 1 answer is waiting on this device."
    );
    expect(formatOfflineWaitingStatus(3)).toBe(
      "You're offline. 3 answers are waiting on this device."
    );

    expect(formatBlockedSubmitBody([4], [])).toBe(
      "Question 4 isn't saved yet. If you submit now, it counts as blank."
    );
    expect(formatBlockedSubmitBody([4, 9], [])).toBe(
      "Questions 4 and 9 aren't saved yet. If you submit now, they count as blank."
    );
    expect(formatBlockedSubmitBody([31, 32, 33, 34, 35, 36, 37, 38, 39, 40], [])).toBe(
      "Questions 31 to 40 aren't saved yet. If you submit now, they count as blank."
    );
    expect(formatBlockedSubmitBody([], [12])).toBe(
      'For question 12, your earlier answer counts.'
    );
    expect(formatBlockedSubmitBody([], [12, 15])).toBe(
      'For questions 12 and 15, your earlier answers count.'
    );
    expect(formatBlockedSubmitBody([4, 9], [12])).toBe(
      "Questions 4 and 9 aren't saved yet. If you submit now, they count as blank. For question 12, your earlier answer counts."
    );

    // An earlier pick may have been saved without a reply, so neither outcome is certain.
    expect(formatBlockedSubmitBody([4], [], [5, 7])).toBe(
      "Question 4 isn't saved yet. If you submit now, it counts as blank. Questions 5 and 7 may not be saved yet. If you submit now, they may count as blank, or your earlier answers may count."
    );
    expect(formatTimeUpBannerText([], [], [5, 7])).toBe(
      "Time's up. Questions 5 and 7 may not have been saved in time. They may count as blank, or your earlier answers may count. Your results open when you're online."
    );

    expect(formatTimeUpBannerText([4, 9], [])).toBe(
      "Time's up. Questions 4 and 9 weren't saved in time and count as blank. Your results open when you're online."
    );
    expect(formatTimeUpBannerText([4], [])).toBe(
      "Time's up. Question 4 wasn't saved in time and counts as blank. Your results open when you're online."
    );
    expect(formatTimeUpBannerText([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [11])).toBe(
      "Time's up. Questions 1 to 10 weren't saved in time and count as blank. For question 11, your earlier answer counts. Your results open when you're online."
    );
    expect(formatTimeUpUnsavedSentence([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [11])).toBe(
      "Questions 1 to 10 weren't saved in time and count as blank. For question 11, your earlier answer counts."
    );
  });

  it('keeps answers noted by an earlier visit until the server graded them or a later choice', () => {
    const noted = (itemPosition: number, selectedOptionId: string, answerUpdatedAtMs?: number) => ({
      itemPosition,
      selectedOptionId,
      ...(answerUpdatedAtMs === undefined ? {} : { answerUpdatedAtMs }),
    });
    const graded = (itemPosition: number, answerUpdatedAtMs: number | null) => ({
      itemPosition,
      response: { answerUpdatedAtMs },
    });

    // Nothing waits on this page, as when the exam page is reopened from cache after the results.
    expect(
      listUngradedAnswers(
        [noted(0, 'b', 2_000), noted(1, 'b', 2_000), noted(2, 'b', 2_000), noted(3, 'b', 2_000)],
        [],
        [graded(0, 1_000), graded(1, null), graded(2, 2_000), graded(3, 3_000)]
      )
    ).toEqual([noted(0, 'b', 2_000), noted(1, 'b', 2_000)]);

    // The newest answer per question counts, and a note without a click time stays.
    expect(
      listUngradedAnswers(
        [noted(0, 'b', 2_000), noted(1, 'b', 4_000), noted(2, 'b')],
        [noted(0, 'c', 3_000), noted(1, 'c', 3_000)],
        [graded(0, 1_000), graded(1, 1_000), graded(2, 1_000)]
      )
    ).toEqual([noted(0, 'c', 3_000), noted(1, 'b', 4_000), noted(2, 'b')]);
  });

  it('names ONLY device-waiting answers that would have changed what was graded (omits lost-reply saved answers)', () => {
    const deviceWaiting = [
      // Q1..Q10 were blank on server
      ...Array.from({ length: 10 }, (_, idx) => ({
        itemPosition: idx,
        selectedOptionId: `opt_${idx}_b`,
      })),
      // Q11 had earlier answer opt_10_a on server, device tried opt_10_b
      { itemPosition: 10, selectedOptionId: 'opt_10_b' },
      // Q12's reply was lost, BUT server actually saved opt_11_b!
      { itemPosition: 11, selectedOptionId: 'opt_11_b' },
    ];

    const gradedItems = [
      ...Array.from({ length: 10 }, (_, idx) => ({
        itemPosition: idx,
        selectedOptionId: null,
      })),
      { itemPosition: 10, selectedOptionId: 'opt_10_a' },
      { itemPosition: 11, selectedOptionId: 'opt_11_b' },
    ];

    const diff = computeResultsExpiredUnsavedDiff(deviceWaiting, gradedItems);
    expect(diff.blankNumbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(diff.earlierNumbers).toEqual([11]);
    expect(diff.sentence).toBe(
      "Questions 1 to 10 weren't saved in time and count as blank. For question 11, your earlier answer counts."
    );

    // If ALL waiting answers actually saved on the server despite lost replies -> sentence is null!
    const allActuallySaved = computeResultsExpiredUnsavedDiff(
      [{ itemPosition: 11, selectedOptionId: 'opt_11_b' }],
      [{ itemPosition: 11, selectedOptionId: 'opt_11_b' }]
    );
    expect(allActuallySaved.sentence).toBeNull();
  });

  it('announces "Not saved yet" and "Saved" strictly once per state change (zero repeats across retries)', () => {
    // Initial saved -> normal first-try saving -> saved: no spurious announcements
    let state = resolveSaveAnnouncementTransition('saved', 'saving');
    expect(state).toEqual({ nextBucket: 'saved', announcement: null });
    state = resolveSaveAnnouncementTransition(state.nextBucket, 'saved');
    expect(state).toEqual({ nextBucket: 'saved', announcement: null });

    // Failure -> announces "Not saved yet" ONCE
    state = resolveSaveAnnouncementTransition(state.nextBucket, 'failed');
    expect(state).toEqual({ nextBucket: 'not_saved', announcement: 'Not saved yet' });

    // Retries and going offline while still unsaved -> ZERO repeat announcements
    state = resolveSaveAnnouncementTransition(state.nextBucket, 'failed');
    expect(state).toEqual({ nextBucket: 'not_saved', announcement: null });
    state = resolveSaveAnnouncementTransition(state.nextBucket, 'offline');
    expect(state).toEqual({ nextBucket: 'not_saved', announcement: null });
    state = resolveSaveAnnouncementTransition(state.nextBucket, 'saving');
    expect(state).toEqual({ nextBucket: 'not_saved', announcement: null });

    // Recovery -> announces "Saved" ONCE
    state = resolveSaveAnnouncementTransition(state.nextBucket, 'saved');
    expect(state).toEqual({ nextBucket: 'saved', announcement: 'Saved' });

    // Staying saved -> ZERO repeat announcements
    state = resolveSaveAnnouncementTransition(state.nextBucket, 'saved');
    expect(state).toEqual({ nextBucket: 'saved', announcement: null });
  });

  it('tracks unconfirmed answers and flags independently in offline buffer and persists expired unsaved answers under introspect:', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });

    const learnerId = 'learner_150';
    const attemptId = 'att_150';

    expect(getAttemptExpiredUnsavedStorageKey(learnerId, attemptId)).toBe(
      'introspect:attempt-expired-unsaved:learner_150:att_150'
    );

    // Flag-only pending entry MUST NOT appear in unconfirmed answers!
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: 'opt_0_a',
      flagged: true,
      sequenceRev: 2,
      updatedAt: '2026-12-27T14:00:02.000Z',
      confirmed: false,
      answerUpdatedAtMs: 1_000,
      flagUpdatedAtMs: 2_000,
      answerConfirmed: true,
      flagConfirmed: false,
      serverConfirmedOptionId: 'opt_0_a',
    });

    // Unconfirmed answer entry
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 1,
      selectedOptionId: 'opt_1_b',
      flagged: false,
      sequenceRev: 1,
      updatedAt: '2026-12-27T14:00:03.000Z',
      confirmed: false,
      answerUpdatedAtMs: 3_000,
      flagUpdatedAtMs: null,
      answerConfirmed: false,
      flagConfirmed: true,
      serverConfirmedOptionId: null,
    });

    expect(getUnconfirmedAnswerOfflineEntries(learnerId, attemptId).map((e) => e.itemPosition)).toEqual([1]);
    expect(getUnconfirmedFlagOfflineEntries(learnerId, attemptId).map((e) => e.itemPosition)).toEqual([0]);

    writeAttemptExpiredUnsavedAnswers(learnerId, attemptId, [
      { itemPosition: 1, selectedOptionId: 'opt_1_b' },
    ]);
    clearAttemptOfflineBuffer(learnerId, attemptId);
    expect(readAttemptOfflineBuffer(learnerId, attemptId)).toEqual({});
    // Clearing active buffer MUST NOT clear expired-unsaved snapshot needed by Results page
    expect(readAttemptExpiredUnsavedAnswers(learnerId, attemptId)).toEqual([
      { itemPosition: 1, selectedOptionId: 'opt_1_b' },
    ]);
  });

  it('merges server items and reconciles responses independently by answerUpdatedAtMs and flagUpdatedAtMs', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });

    // Local device clicked opt_0_a at t=1000 (rev 3) and flagged at t=4000 (rev 4).
    // Another computer clicked opt_0_b at t=2000 (rev 1) and never flagged (flagUpdatedAtMs: null).
    const prev: LocalResponseMap = {
      0: {
        selectedOptionId: 'opt_0_a',
        flagged: true,
        sequenceRev: 4,
        updatedAt: '2026-12-27T14:00:04.000Z',
        answerUpdatedAtMs: 1_000,
        flagUpdatedAtMs: 4_000,
      },
    };

    const freshItems: AttemptItemDTO[] = [
      makeItem(0, {
        selectedOptionId: 'opt_0_b',
        flagged: false,
        sequenceRev: 1,
        updatedAt: '2026-12-27T14:00:02.000Z',
        answerUpdatedAtMs: 2_000,
        flagUpdatedAtMs: null,
      }),
    ];

    const merged = mergeServerItemsIntoResponses(prev, freshItems, 'learner_1', 'att_1');
    expect(merged.changed).toBe(true);
    // Newer server answer (2000 > 1000) wins EVEN THOUGH server sequenceRev (1) < local sequenceRev (4)!
    expect(merged.next[0].selectedOptionId).toBe('opt_0_b');
    expect(merged.next[0].answerUpdatedAtMs).toBe(2_000);
    // Newer local flag (4000 > null) is PRESERVED!
    expect(merged.next[0].flagged).toBe(true);
    expect(merged.next[0].flagUpdatedAtMs).toBe(4_000);
    expect(merged.confirmedAnswerPositions).toEqual([0]);
    expect(merged.confirmedFlagPositions).toEqual([]);

    // Reconciling a flag-only save response MUST NOT overwrite or confirm a newer unconfirmed local answer!
    const reconciled = reconcileSavedResponse({
      learnerId: 'learner_1',
      attemptId: 'att_1',
      itemPosition: 0,
      payloadSequenceRev: 2,
      kind: 'flag',
      sentFlagUpdatedAtMs: 4_000,
      saved: {
        ok: true,
        stale: false,
        itemPosition: 0,
        selectedOptionId: 'opt_0_a',
        selectedOptionIds: null,
        flagged: true,
        sequenceRev: 2,
        savedAt: '2026-12-27T14:00:04.000Z',
        answerUpdatedAtMs: 1_000,
        flagUpdatedAtMs: 4_000,
      },
      latestLocal: {
        selectedOptionId: 'opt_0_b',
        flagged: true,
        sequenceRev: 5,
        updatedAt: '2026-12-27T14:00:05.000Z',
        answerUpdatedAtMs: 5_000,
        flagUpdatedAtMs: 4_000,
      },
    });
    expect(reconciled.nextEntry.selectedOptionId).toBe('opt_0_b');
    expect(reconciled.nextEntry.answerUpdatedAtMs).toBe(5_000);
    expect(reconciled.shouldClearAnswerUnconfirmed).toBe(false);
    expect(reconciled.shouldClearFlagUnconfirmed).toBe(true);
  });

  it('keeps untouched flag confirmed after saving an answer so reload never triggers spurious flag PUTs', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });

    const learnerId = 'learner_reload_166';
    const attemptId = 'att_reload_166';

    // Learner answers Q1 without ever toggling Flag.
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: 'opt_0_a',
      flagged: false,
      sequenceRev: 1,
      updatedAt: '2026-12-28T10:00:01.000Z',
      confirmed: false,
      answerUpdatedAtMs: 1_000,
      flagUpdatedAtMs: null,
      answerConfirmed: false,
      flagConfirmed: true,
      serverConfirmedOptionId: null,
    });

    const reconciled = reconcileSavedResponse({
      learnerId,
      attemptId,
      itemPosition: 0,
      payloadSequenceRev: 1,
      kind: 'answer',
      sentAnswerUpdatedAtMs: 1_000,
      saved: {
        ok: true,
        stale: false,
        itemPosition: 0,
        selectedOptionId: 'opt_0_a',
        selectedOptionIds: null,
        flagged: false,
        sequenceRev: 1,
        savedAt: '2026-12-28T10:00:01.050Z',
        answerUpdatedAtMs: 1_000,
        flagUpdatedAtMs: null,
      },
      latestLocal: {
        selectedOptionId: 'opt_0_a',
        flagged: false,
        sequenceRev: 1,
        updatedAt: '2026-12-28T10:00:01.000Z',
        answerUpdatedAtMs: 1_000,
        flagUpdatedAtMs: null,
      },
    });

    expect(reconciled.shouldClearAnswerUnconfirmed).toBe(true);
    expect(reconciled.shouldClearFlagUnconfirmed).toBe(true);
    expect(getUnconfirmedAnswerOfflineEntries(learnerId, attemptId)).toEqual([]);
    expect(getUnconfirmedFlagOfflineEntries(learnerId, attemptId)).toEqual([]);

    // Reloading the attempt from server + device buffer must report ZERO unconfirmed mutations.
    const reloadedItem = makeItem(0, {
      selectedOptionId: 'opt_0_a',
      flagged: false,
      sequenceRev: 1,
      updatedAt: '2026-12-28T10:00:01.050Z',
      answerUpdatedAtMs: 1_000,
      flagUpdatedAtMs: null,
    });
    const hydrated = hydrateResponsesFromDeviceBuffer(
      { 0: reloadedItem.response },
      [reloadedItem],
      readAttemptOfflineBuffer(learnerId, attemptId)
    );
    expect(hydrated.unconfirmedAnswerPositions).toEqual([]);
    expect(hydrated.unconfirmedFlagPositions).toEqual([]);
    expect(hydrated.unconfirmedPositions).toEqual([]);

    // Symmetrically, toggling a flag on an unanswered question must keep untouched answer confirmed.
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 1,
      selectedOptionId: null,
      flagged: true,
      sequenceRev: 1,
      updatedAt: '2026-12-28T10:00:02.000Z',
      confirmed: false,
      answerUpdatedAtMs: null,
      flagUpdatedAtMs: 2_000,
      answerConfirmed: true,
      flagConfirmed: false,
      serverConfirmedOptionId: null,
    });

    const flagReconciled = reconcileSavedResponse({
      learnerId,
      attemptId,
      itemPosition: 1,
      payloadSequenceRev: 1,
      kind: 'flag',
      sentFlagUpdatedAtMs: 2_000,
      saved: {
        ok: true,
        stale: false,
        itemPosition: 1,
        selectedOptionId: null,
        selectedOptionIds: null,
        flagged: true,
        sequenceRev: 1,
        savedAt: '2026-12-28T10:00:02.050Z',
        answerUpdatedAtMs: null,
        flagUpdatedAtMs: 2_000,
      },
      latestLocal: {
        selectedOptionId: null,
        flagged: true,
        sequenceRev: 1,
        updatedAt: '2026-12-28T10:00:02.000Z',
        answerUpdatedAtMs: null,
        flagUpdatedAtMs: 2_000,
      },
    });
    expect(flagReconciled.shouldClearFlagUnconfirmed).toBe(true);
    expect(flagReconciled.shouldClearAnswerUnconfirmed).toBe(true);
    expect(getUnconfirmedAnswerOfflineEntries(learnerId, attemptId)).toEqual([]);
    expect(getUnconfirmedFlagOfflineEntries(learnerId, attemptId)).toEqual([]);
  });
});

describe('Ticket #150 Slice 3 — Start lost-reply recovery & zero Failed to fetch on start pages', () => {
  it('opens running test when gate-status confirms THIS test started, reports not-started when absent, and keeps retrying on network failure', async () => {
    const form = { formId: 'mock-exam-1', stableFormId: 'mock-exam-1', formKind: 'mock_exam' as const };

    // 1. Network failure -> retry
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const retryRes = await checkStartOutcomeOnce(form);
    expect(retryRes).toEqual({ kind: 'retry' });

    // 2. Server answers 200 with THIS test active -> open_attempt
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            hasActiveTutorTurn: false,
            activeTutorTurn: null,
            activeAttempt: {
              attemptId: 'att_mock_1',
              formId: 'mock-exam-1',
              stableFormId: 'mock-exam-1',
              formKind: 'mock_exam',
              topicId: null,
              title: 'Mock exam 1',
              resumeUrl: '/attempts/att_mock_1',
              startedAt: '2026-12-27T14:00:00.000Z',
              expiresAt: '2026-12-27T16:00:00.000Z',
              remainingSeconds: 7200,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    const activeRes = await checkStartOutcomeOnce(form);
    expect(activeRes).toEqual({
      kind: 'open_attempt',
      attemptId: 'att_mock_1',
      resumeUrl: '/attempts/att_mock_1',
    });

    // 3. Server answers 200 with NO active attempt -> not_running
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            hasActiveTutorTurn: false,
            activeTutorTurn: null,
            activeAttempt: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    const notRunningRes = await checkStartOutcomeOnce(form);
    expect(notRunningRes).toEqual({ kind: 'not_running', message: START_NOT_RUNNING_MESSAGE });
  });

  it('uses fetchWithTimeout and never surfaces raw err.message on BriefingViews', async () => {
    expect(START_CHECKING_MESSAGE).toBe(
      "We can't reach the server. Your test may be running. Checking again…"
    );
    expect(START_NOT_RUNNING_MESSAGE).toBe("The test didn't start. Try again.");
    expect(ABANDON_NO_REPLY_MESSAGE).toBe('No answer from the server. Press the button again.');

    for (const relPath of [
      'src/components/assessments/TopicTestBriefingView.tsx',
      'src/components/mocks/MockExamBriefingView.tsx',
    ]) {
      const src = await fs.readFile(path.resolve(process.cwd(), relPath), 'utf8');
      expect(src).toContain('fetchWithTimeout');
      expect(src).toContain('checkStartOutcomeOnce');
      expect(src).toContain('ABANDON_NO_REPLY_MESSAGE');
      expect(src).not.toMatch(/err instanceof Error \? err\.message/);
    }
  });
});

describe('Ticket #150 Slice 4 — Runner & Results contracts (status, placement, ended-elsewhere, zero Failed to fetch)', () => {
  it('MockExamTimer renders -:--- and disables Hide timer when endedElsewhere is true without showing expired styling', () => {
    const html = renderToStaticMarkup(
      React.createElement(MockExamTimer, {
        expiresAtMs: Date.now() + 3_600_000,
        serverOffsetMs: 0,
        expiredLock: false,
        endedElsewhere: true,
        onExpired: () => {},
      })
    );
    expect(html).toContain('-:--:--');
    expect(html).toContain('data-timer-state="waiting"');
    expect(html).not.toContain('data-timer-state="expired"');
    const toggle = html.match(/<button[^>]*data-testid="mock-timer-toggle"[^>]*>/)?.[0] ?? '';
    expect(toggle).toContain('disabled');
  });

  it('TopicTestRunner and MockExamRunner place blocked-submit & submit-error boxes right above Submit, use single-fire live region, and never leak err.message', async () => {
    for (const relPath of [
      'src/components/assessments/TopicTestRunner.tsx',
      'src/components/mocks/MockExamRunner.tsx',
    ]) {
      const src = await fs.readFile(path.resolve(process.cwd(), relPath), 'utf8');
      expect(src).toContain('data-testid="save-status-announcement"');
      expect(src).toContain('Not saved yet. Trying again.');
      expect(src).toContain('data-testid="ended-elsewhere-banner"');
      expect(src).toContain('You submitted this test in another tab or on another computer.');
      expect(src).toContain('You left this test in another tab or on another computer.');
      expect(src).toContain('Try again');
      expect(src).toContain('Submit without them');
      expect(src).toContain('ABANDON_NO_REPLY_MESSAGE');
      expect(src).toContain('SUBMIT_NO_REPLY_MESSAGE');
      expect(src).toContain('fetchWithTimeout');
      expect(src).not.toMatch(/err instanceof Error \? err\.message/);

      // pre-submit-flush-guard and submit-error MUST appear AFTER the review question list and BEFORE confirm-submit-button
      const listIdx = src.indexOf('review-jump-');
      const guardIdx = src.indexOf('data-testid="pre-submit-flush-guard"');
      const errIdx = src.indexOf('data-testid="submit-error"');
      const submitBtnIdx = src.indexOf('data-testid="confirm-submit-button"');
      expect(listIdx).toBeGreaterThan(-1);
      expect(guardIdx).toBeGreaterThan(listIdx);
      expect(errIdx).toBeGreaterThan(listIdx);
      expect(guardIdx).toBeLessThan(submitBtnIdx);
      expect(errIdx).toBeLessThan(submitBtnIdx);
    }

    // TopicTestRunner review tag changed from "Saved locally" to "Not saved yet"
    const ttSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/assessments/TopicTestRunner.tsx'),
      'utf8'
    );
    expect(ttSrc).not.toContain('Saved locally');
    expect(ttSrc).toContain('Not saved yet');

    // MockExamResultsView reads expired unsaved answers and computes diff against graded items
    const resSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/results/MockExamResultsView.tsx'),
      'utf8'
    );
    expect(resSrc).toContain('readAttemptExpiredUnsavedAnswers');
    expect(resSrc).toContain('computeResultsExpiredUnsavedDiff');
    expect(resSrc).toContain('data-testid="mock-results-unsaved-note"');
  });
});


