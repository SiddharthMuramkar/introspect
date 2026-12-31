import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/attempts/att_multi',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

import { AttemptQuestionChoices } from '@/components/assessments/AttemptQuestionChoices';
import {
  TopicTestReviewSelectionBadge,
  TopicTestRunner,
} from '@/components/assessments/TopicTestRunner';
import {
  buildSaveResponseRequestBody,
  hydrateResponsesFromDeviceBuffer,
  mergeServerItemsIntoResponses,
  mergeStorageBufferIntoResponses,
  reconcileSavedResponse,
  resolveBaseResponseForMutation,
  resolveLastTouchedItemPosition,
  type LocalResponseMap,
} from '@/components/assessments/runner-sync';
import {
  countSelectedOptions,
  formatDisplayLettersCompact,
  formatDisplayLettersProse,
  isQuestionAnswered,
  isQuestionTouched,
  normalizeSelectedOptionIds,
  resolveItemLetters,
  sameAnswer,
  toggleMultipleResponseOption,
} from '@/lib/assessments/multi-response';
import {
  getUnconfirmedAnswerOfflineEntries,
  isEntryAnswerUnconfirmed,
  readAttemptExpiredUnsavedAnswers,
  readAttemptOfflineBuffer,
  writeAttemptExpiredUnsavedAnswers,
  writeAttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import {
  classifyUnsavedAnswerForPosition,
  computeResultsExpiredUnsavedDiff,
  formatBlockedSubmitBody,
} from '@/lib/assessments/offline-save';
import type { ActiveAttemptDetailDTO, AttemptItemDTO } from '@/lib/assessments/types';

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

function makeFourOptions(prefix = 'opt') {
  return [
    { displayLetter: 'A' as const, optionId: `${prefix}_a`, textMarkdown: 'Choice A', displayOrder: 0 },
    { displayLetter: 'B' as const, optionId: `${prefix}_b`, textMarkdown: 'Choice B', displayOrder: 1 },
    { displayLetter: 'C' as const, optionId: `${prefix}_c`, textMarkdown: 'Choice C', displayOrder: 2 },
    { displayLetter: 'D' as const, optionId: `${prefix}_d`, textMarkdown: 'Choice D', displayOrder: 3 },
  ];
}

function makeMultiItem(
  itemPosition: number,
  pickCount: 2 | 3 | null,
  response?: Partial<AttemptItemDTO['response']>
): AttemptItemDTO {
  const prefix = `q${itemPosition}`;
  return {
    itemPosition,
    itemId: `item_${itemPosition}`,
    itemRevisionId: `rev_${itemPosition}`,
    slotId: `slot_${itemPosition}`,
    scenarioId: null,
    pickCount,
    stemMarkdown: `Question ${itemPosition + 1} stem`,
    options: makeFourOptions(prefix),
    response: {
      selectedOptionId: null,
      selectedOptionIds: null,
      flagged: false,
      sequenceRev: 0,
      updatedAt: null,
      answerUpdatedAtMs: null,
      flagUpdatedAtMs: null,
      ...response,
    },
  };
}

function makeTopicTestAttempt(items: AttemptItemDTO[]): ActiveAttemptDetailDTO {
  return {
    attemptId: 'att_multi_1',
    learnerId: 'learner_multi_1',
    formId: 'demof-tt-multi',
    formKind: 'topic_test',
    title: 'Multi-response check',
    description: 'Topic test with multiple-response items.',
    pinnedContentReleaseId: 'rel_multi_1',
    topicId: 'topic-multi',
    returnUrl: '/topics/topic-multi/tests/demof-tt-multi',
    resultsUrl: '/attempts/att_multi_1/results',
    status: 'in_progress',
    startedAt: '2026-12-30T10:00:00.000Z',
    submittedAt: null,
    abandonedAt: null,
    expiresAt: null,
    serverNow: '2026-12-30T10:00:00.000Z',
    questionCount: items.length,
    answeredCount: 0,
    flaggedCount: 0,
    items,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Issue #226 Part A — Shared multiple-response helpers', () => {
  it('sameAnswer compares normalized, deduplicated option-ID sets independently of order', () => {
    expect(sameAnswer(null, undefined)).toBe(true);
    expect(sameAnswer(null, [])).toBe(true);
    expect(sameAnswer('', null)).toBe(true);
    expect(sameAnswer('opt_a', ['opt_a'])).toBe(true);
    expect(sameAnswer(['opt_a', 'opt_a'], 'opt_a')).toBe(true);
    expect(sameAnswer(['opt_a', 'opt_c'], ['opt_c', 'opt_a'])).toBe(true);
    expect(sameAnswer(['opt_a', 'opt_b'], ['opt_a', 'opt_c'])).toBe(false);
    expect(sameAnswer(['opt_a', 'opt_c'], null)).toBe(false);
    expect(sameAnswer(['opt_a'], ['opt_a', 'opt_c'])).toBe(false);
  });

  it('normalizeSelectedOptionIds prefers list over single ID, deduplicates, orders A–D, and returns null when empty', () => {
    const order = ['opt_a', 'opt_b', 'opt_c', 'opt_d'];
    expect(normalizeSelectedOptionIds(['opt_d', 'opt_b', 'opt_d'], 'opt_a', order)).toEqual([
      'opt_b',
      'opt_d',
    ]);
    expect(normalizeSelectedOptionIds(null, 'opt_c', order)).toEqual(['opt_c']);
    expect(normalizeSelectedOptionIds([], 'opt_c', order)).toEqual(['opt_c']);
    expect(normalizeSelectedOptionIds([], null, order)).toBeNull();
    expect(normalizeSelectedOptionIds(null, null, order)).toBeNull();
  });

  it('isQuestionAnswered requires exact pickCount for multi-response and 1 for single-answer; isQuestionTouched detects partial drafts', () => {
    expect(isQuestionAnswered(null, null, null)).toBe(false);
    expect(isQuestionAnswered(null, null, 'opt_a')).toBe(true);
    expect(isQuestionAnswered(null, ['opt_a'], 'opt_a')).toBe(true);

    expect(isQuestionAnswered(2, null, null)).toBe(false);
    expect(isQuestionAnswered(2, ['opt_a'], 'opt_a')).toBe(false);
    expect(isQuestionAnswered(2, ['opt_a', 'opt_c'], 'opt_a')).toBe(true);
    expect(isQuestionAnswered(2, ['opt_a', 'opt_a'], 'opt_a')).toBe(false);

    expect(isQuestionAnswered(3, ['opt_a'], 'opt_a')).toBe(false);
    expect(isQuestionAnswered(3, ['opt_a', 'opt_b'], 'opt_a')).toBe(false);
    expect(isQuestionAnswered(3, ['opt_a', 'opt_b', 'opt_d'], 'opt_a')).toBe(true);

    expect(isQuestionTouched(null, null)).toBe(false);
    expect(isQuestionTouched(['opt_b'], null)).toBe(true);
    expect(isQuestionTouched(null, 'opt_b')).toBe(true);
    expect(countSelectedOptions(['opt_b', 'opt_d'], 'opt_b')).toBe(2);
  });

  it('toggleMultipleResponseOption enforces A–D order, selection cap, unticking, and null when cleared', () => {
    const order = ['opt_a', 'opt_b', 'opt_c', 'opt_d'];
    let sel = toggleMultipleResponseOption(null, 'opt_d', order, 2);
    expect(sel).toEqual(['opt_d']);
    sel = toggleMultipleResponseOption(sel, 'opt_b', order, 2);
    expect(sel).toEqual(['opt_b', 'opt_d']);
    // At cap (2): adding a 3rd option is ignored
    sel = toggleMultipleResponseOption(sel, 'opt_a', order, 2);
    expect(sel).toEqual(['opt_b', 'opt_d']);
    // Unticking one re-allows adding another
    sel = toggleMultipleResponseOption(sel, 'opt_d', order, 2);
    expect(sel).toEqual(['opt_b']);
    sel = toggleMultipleResponseOption(sel, 'opt_a', order, 2);
    expect(sel).toEqual(['opt_a', 'opt_b']);
    // Unticking all returns null (never [])
    sel = toggleMultipleResponseOption(sel, 'opt_a', order, 2);
    sel = toggleMultipleResponseOption(sel, 'opt_b', order, 2);
    expect(sel).toBeNull();
  });

  it('formats A–D letter lists in prose and compact styles and resolves letters with fallbacks', () => {
    expect(formatDisplayLettersProse([])).toBe('');
    expect(formatDisplayLettersProse(['B'])).toBe('B');
    expect(formatDisplayLettersProse(['D', 'B'])).toBe('B and D');
    expect(formatDisplayLettersProse(['D', 'A', 'C'])).toBe('A, C, and D');

    expect(formatDisplayLettersCompact([])).toBe('');
    expect(formatDisplayLettersCompact(['B'])).toBe('B');
    expect(formatDisplayLettersCompact(['D', 'B'])).toBe('B, D');
    expect(formatDisplayLettersCompact(['D', 'A', 'C'])).toBe('A, C, D');

    // Primary: option flags
    expect(
      resolveItemLetters({
        options: [
          { displayLetter: 'A', optionId: 'o1', isSelected: false, isCorrect: true },
          { displayLetter: 'B', optionId: 'o2', isSelected: true, isCorrect: false },
          { displayLetter: 'C', optionId: 'o3', isSelected: false, isCorrect: true },
          { displayLetter: 'D', optionId: 'o4', isSelected: true, isCorrect: true },
        ],
      })
    ).toEqual({
      selectedLetters: ['B', 'D'],
      correctLetters: ['A', 'C', 'D'],
    });

    // Fallback 1: saved display letter arrays
    expect(
      resolveItemLetters({
        selectedDisplayLetters: ['D', 'B'],
        correctDisplayLetters: ['C', 'A'],
      })
    ).toEqual({
      selectedLetters: ['B', 'D'],
      correctLetters: ['A', 'C'],
    });

    // Fallback 2: option IDs mapped through options (used in Topic Test Review)
    expect(
      resolveItemLetters({
        options: makeFourOptions('q0'),
        selectedOptionIds: ['q0_d', 'q0_b'],
        correctOptionIds: ['q0_c', 'q0_a'],
      })
    ).toEqual({
      selectedLetters: ['B', 'D'],
      correctLetters: ['A', 'C'],
    });

    // Fallback 3: legacy single-letter fields
    expect(
      resolveItemLetters({
        selectedDisplayLetter: 'B',
        correctDisplayLetter: 'A',
      })
    ).toEqual({
      selectedLetters: ['B'],
      correctLetters: ['A'],
    });
  });
});

describe('Issue #226 Part A — All 7 client sync, offline buffer, blocked-submit, and time-up receipt scenarios', () => {
  const ordered = ['q0_a', 'q0_b', 'q0_c', 'q0_d'];

  it('builds exact wire PUT bodies (single-answer omits selectedOptionIds; multi-response sends full list + mirrored first ID or both null)', () => {
    const singleBody = buildSaveResponseRequestBody('answer', {
      selectedOptionId: 'q0_b',
      sequenceRev: 1,
      answerUpdatedAtMs: 1_000,
    });
    expect(singleBody).toEqual({
      sequenceRev: 1,
      selectedOptionId: 'q0_b',
      answerUpdatedAtMs: 1_000,
    });
    expect(Object.prototype.hasOwnProperty.call(singleBody, 'selectedOptionIds')).toBe(false);

    // Scenario 1: Pick 1 of 2 online
    const partialBody = buildSaveResponseRequestBody(
      'answer',
      {
        selectedOptionId: 'q0_a',
        selectedOptionIds: ['q0_a'],
        isMultiResponse: true,
        sequenceRev: 1,
        answerUpdatedAtMs: 1_000,
      },
      ordered
    );
    expect(partialBody).toEqual({
      sequenceRev: 1,
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a'],
      answerUpdatedAtMs: 1_000,
    });

    // Scenario 2: Pick 2nd option online (normalized to A–D order)
    const completeBody = buildSaveResponseRequestBody(
      'answer',
      {
        selectedOptionId: 'q0_c',
        selectedOptionIds: ['q0_c', 'q0_a'],
        isMultiResponse: true,
        sequenceRev: 2,
        answerUpdatedAtMs: 2_000,
      },
      ordered
    );
    expect(completeBody).toEqual({
      sequenceRev: 2,
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a', 'q0_c'],
      answerUpdatedAtMs: 2_000,
    });

    // Scenario 3: Untick 1 option online -> [C]
    const untickOneBody = buildSaveResponseRequestBody(
      'answer',
      {
        selectedOptionId: 'q0_c',
        selectedOptionIds: ['q0_c'],
        isMultiResponse: true,
        sequenceRev: 3,
        answerUpdatedAtMs: 3_000,
      },
      ordered
    );
    expect(untickOneBody).toEqual({
      sequenceRev: 3,
      selectedOptionId: 'q0_c',
      selectedOptionIds: ['q0_c'],
      answerUpdatedAtMs: 3_000,
    });

    // Scenario 4: Untick all options -> both null
    const clearedBody = buildSaveResponseRequestBody(
      'answer',
      {
        selectedOptionId: null,
        selectedOptionIds: null,
        isMultiResponse: true,
        sequenceRev: 4,
        answerUpdatedAtMs: 4_000,
      },
      ordered
    );
    expect(clearedBody).toEqual({
      sequenceRev: 4,
      selectedOptionId: null,
      selectedOptionIds: null,
      answerUpdatedAtMs: 4_000,
    });

    // Flag-only stays independent
    expect(
      buildSaveResponseRequestBody('flag', {
        flagged: true,
        sequenceRev: 5,
        flagUpdatedAtMs: 5_000,
      })
    ).toEqual({
      sequenceRev: 5,
      flagged: true,
      flagUpdatedAtMs: 5_000,
    });
  });

  it('Scenario 4: Unticking all options offline ([A, C] -> null) stays unconfirmed across buffer, hydration, blocked-submit guard, and time-up receipt', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });
    const learnerId = 'lrn_s4';
    const attemptId = 'att_s4';

    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: null,
      selectedOptionIds: null,
      flagged: false,
      sequenceRev: 3,
      updatedAt: '2026-12-30T10:01:00.000Z',
      confirmed: false,
      answerUpdatedAtMs: 3_000,
      flagUpdatedAtMs: null,
      answerConfirmed: false,
      flagConfirmed: true,
      serverConfirmedOptionId: 'q0_a',
      serverConfirmedOptionIds: ['q0_a', 'q0_c'],
    });

    // Unconfirmed buffer entry check detects offline clear
    const unconfirmed = getUnconfirmedAnswerOfflineEntries(learnerId, attemptId);
    expect(unconfirmed.map((e) => e.itemPosition)).toEqual([0]);
    expect(isEntryAnswerUnconfirmed(unconfirmed[0])).toBe(true);

    // Hydration preserves cleared state (null) and marks position 0 unconfirmed
    const serverItem = makeMultiItem(0, 2, {
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a', 'q0_c'],
      sequenceRev: 2,
      updatedAt: '2026-12-30T10:00:30.000Z',
      answerUpdatedAtMs: 2_000,
    });
    const hydrated = hydrateResponsesFromDeviceBuffer(
      { 0: serverItem.response },
      [serverItem],
      readAttemptOfflineBuffer(learnerId, attemptId)
    );
    expect(hydrated.changed).toBe(true);
    expect(hydrated.next[0].selectedOptionId).toBeNull();
    expect(hydrated.next[0].selectedOptionIds).toBeNull();
    expect(hydrated.unconfirmedAnswerPositions).toEqual([0]);
    expect(hydrated.serverConfirmedOptionIds[0]).toEqual(['q0_a', 'q0_c']);

    // Blocked-submit classification reports earlier answer on server
    expect(
      classifyUnsavedAnswerForPosition({
        localSelection: null,
        serverConfirmedSelection: ['q0_a', 'q0_c'],
      })
    ).toBe('earlier');
    expect(formatBlockedSubmitBody([], [1])).toBe('For question 1, your earlier answer counts.');

    // Time-up receipt round-trips null clear and lists Q1 under earlierNumbers
    writeAttemptExpiredUnsavedAnswers(learnerId, attemptId, [
      { itemPosition: 0, selectedOptionId: null, selectedOptionIds: null },
    ]);
    const savedSnapshot = readAttemptExpiredUnsavedAnswers(learnerId, attemptId);
    expect(savedSnapshot).toEqual([
      { itemPosition: 0, selectedOptionId: null, selectedOptionIds: null },
    ]);

    const diff = computeResultsExpiredUnsavedDiff(savedSnapshot, [
      { itemPosition: 0, selectedOptionId: 'q0_a', selectedOptionIds: ['q0_a', 'q0_c'] },
    ]);
    expect(diff.blankNumbers).toEqual([]);
    expect(diff.earlierNumbers).toEqual([1]);
    expect(diff.sentence).toBe('For question 1, your earlier answer counts.');
  });

  it('Scenario 5: Swapping 2nd option offline ([A, B] -> [A, C]) is detected despite identical first option A', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });
    const learnerId = 'lrn_s5';
    const attemptId = 'att_s5';

    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a', 'q0_c'],
      flagged: false,
      sequenceRev: 3,
      updatedAt: '2026-12-30T10:02:00.000Z',
      confirmed: false,
      answerUpdatedAtMs: 3_000,
      flagUpdatedAtMs: null,
      answerConfirmed: false,
      flagConfirmed: true,
      serverConfirmedOptionId: 'q0_a',
      serverConfirmedOptionIds: ['q0_a', 'q0_b'],
    });

    expect(getUnconfirmedAnswerOfflineEntries(learnerId, attemptId).map((e) => e.itemPosition)).toEqual([0]);

    const serverItem = makeMultiItem(0, 2, {
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a', 'q0_b'],
      sequenceRev: 2,
      answerUpdatedAtMs: 2_000,
    });
    const hydrated = hydrateResponsesFromDeviceBuffer(
      { 0: serverItem.response },
      [serverItem],
      readAttemptOfflineBuffer(learnerId, attemptId)
    );
    expect(hydrated.next[0].selectedOptionIds).toEqual(['q0_a', 'q0_c']);
    expect(hydrated.unconfirmedAnswerPositions).toEqual([0]);

    expect(
      classifyUnsavedAnswerForPosition({
        localSelection: ['q0_a', 'q0_c'],
        serverConfirmedSelection: ['q0_a', 'q0_b'],
      })
    ).toBe('earlier');

    writeAttemptExpiredUnsavedAnswers(learnerId, attemptId, [
      { itemPosition: 0, selectedOptionId: 'q0_a', selectedOptionIds: ['q0_a', 'q0_c'] },
    ]);
    const diff = computeResultsExpiredUnsavedDiff(
      readAttemptExpiredUnsavedAnswers(learnerId, attemptId),
      [{ itemPosition: 0, selectedOptionId: 'q0_a', selectedOptionIds: ['q0_a', 'q0_b'] }]
    );
    expect(diff.earlierNumbers).toEqual([1]);
    expect(diff.sentence).toBe('For question 1, your earlier answer counts.');
  });

  it('Scenario 6: Same set in another order ([A, C] vs [C, A]) normalizes to A–D order and settles on Saved', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });
    const learnerId = 'lrn_s6';
    const attemptId = 'att_s6';

    // Server returns authored order ['q0_c', 'q0_a'] while display order is ['q0_a', 'q0_c']
    const reconciled = reconcileSavedResponse({
      learnerId,
      attemptId,
      itemPosition: 0,
      payloadSequenceRev: 2,
      kind: 'answer',
      sentAnswerUpdatedAtMs: 2_000,
      orderedOptionIds: ordered,
      saved: {
        ok: true,
        stale: false,
        itemPosition: 0,
        selectedOptionId: 'q0_c',
        selectedOptionIds: ['q0_c', 'q0_a'],
        flagged: false,
        sequenceRev: 2,
        savedAt: '2026-12-30T10:03:00.000Z',
        answerUpdatedAtMs: 2_000,
        flagUpdatedAtMs: null,
      },
      latestLocal: {
        selectedOptionId: 'q0_a',
        selectedOptionIds: ['q0_a', 'q0_c'],
        flagged: false,
        sequenceRev: 2,
        updatedAt: '2026-12-30T10:03:00.000Z',
        answerUpdatedAtMs: 2_000,
        flagUpdatedAtMs: null,
      },
    });
    expect(reconciled.shouldClearAnswerUnconfirmed).toBe(true);
    expect(reconciled.nextEntry.selectedOptionIds).toEqual(['q0_a', 'q0_c']);
    expect(reconciled.nextEntry.selectedOptionId).toBe('q0_a');

    // Server GET with reversed authored order also confirms local answer and normalizes order
    const freshItem = makeMultiItem(0, 2, {
      selectedOptionId: 'q0_c',
      selectedOptionIds: ['q0_c', 'q0_a'],
      sequenceRev: 2,
      answerUpdatedAtMs: 1_500,
    });
    const merged = mergeServerItemsIntoResponses(
      {
        0: {
          selectedOptionId: 'q0_a',
          selectedOptionIds: ['q0_a', 'q0_c'],
          flagged: false,
          sequenceRev: 2,
          updatedAt: '2026-12-30T10:03:00.000Z',
          answerUpdatedAtMs: 2_000,
          flagUpdatedAtMs: null,
        },
      },
      [freshItem],
      learnerId,
      attemptId
    );
    expect(merged.confirmedAnswerPositions).toEqual([0]);
    expect(merged.serverConfirmedOptionIds[0]).toEqual(['q0_a', 'q0_c']);

    // Time-up receipt treats reordered sets as equal (lost reply actually saved -> sentence is null)
    const diff = computeResultsExpiredUnsavedDiff(
      [{ itemPosition: 0, selectedOptionId: 'q0_a', selectedOptionIds: ['q0_a', 'q0_c'] }],
      [{ itemPosition: 0, selectedOptionId: 'q0_c', selectedOptionIds: ['q0_c', 'q0_a'] }]
    );
    expect(diff.sentence).toBeNull();
  });

  it('Scenario 7: Two tabs open on same attempt adopt [A, C] cleanly via storage sync without sticking on Not saved yet', () => {
    const localStorage = createMemoryStorage();
    vi.stubGlobal('window', { localStorage });
    const learnerId = 'lrn_s7';
    const attemptId = 'att_s7';
    const item = makeMultiItem(0, 2);

    // Tab 1 picked A at t=1000 and saved it to buffer
    const tab1State: LocalResponseMap = {
      0: {
        selectedOptionId: 'q0_a',
        selectedOptionIds: ['q0_a'],
        flagged: false,
        sequenceRev: 1,
        updatedAt: '2026-12-30T10:00:01.000Z',
        answerUpdatedAtMs: 1_000,
        flagUpdatedAtMs: null,
      },
    };
    writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a'],
      flagged: false,
      sequenceRev: 1,
      updatedAt: '2026-12-30T10:00:01.000Z',
      confirmed: true,
      answerUpdatedAtMs: 1_000,
      flagUpdatedAtMs: null,
      answerConfirmed: true,
      flagConfirmed: true,
      serverConfirmedOptionId: 'q0_a',
      serverConfirmedOptionIds: ['q0_a'],
    });

    // Tab 2 resolves base from shared buffer, toggles C on top of A, and confirms [A, C]
    const tab2Base = resolveBaseResponseForMutation(
      undefined,
      readAttemptOfflineBuffer(learnerId, attemptId)['0'],
      ordered
    );
    expect(tab2Base.selectedOptionIds).toEqual(['q0_a']);
    const tab2Next = toggleMultipleResponseOption(tab2Base.selectedOptionIds, 'q0_c', ordered, 2);
    expect(tab2Next).toEqual(['q0_a', 'q0_c']);

    const updatedBuffer = writeAttemptOfflineEntry(learnerId, attemptId, {
      itemPosition: 0,
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a', 'q0_c'],
      flagged: false,
      sequenceRev: 2,
      updatedAt: '2026-12-30T10:00:02.000Z',
      confirmed: true,
      answerUpdatedAtMs: 2_000,
      flagUpdatedAtMs: null,
      answerConfirmed: true,
      flagConfirmed: true,
      serverConfirmedOptionId: 'q0_a',
      serverConfirmedOptionIds: ['q0_a', 'q0_c'],
    });

    // Tab 1 processes the localStorage storage event
    const synced = mergeStorageBufferIntoResponses(tab1State, updatedBuffer, [item]);
    expect(synced.changed).toBe(true);
    expect(synced.next[0].selectedOptionIds).toEqual(['q0_a', 'q0_c']);
    expect(synced.next[0].selectedOptionId).toBe('q0_a');
    expect(synced.confirmedAnswerPositions).toEqual([0]);
    expect(synced.serverConfirmedOptionIds[0]).toEqual(['q0_a', 'q0_c']);
  });

  it('resolveLastTouchedItemPosition treats a partial multi-response draft as touched', () => {
    const items = [
      makeMultiItem(0, null, {
        selectedOptionId: 'q0_a',
        selectedOptionIds: null,
        answerUpdatedAtMs: 1_000,
      }),
      makeMultiItem(1, 2, {
        selectedOptionId: null,
        selectedOptionIds: ['q1_c'],
        answerUpdatedAtMs: 2_000,
      }),
    ];
    expect(resolveLastTouchedItemPosition(items)).toBe(1);
  });
});

describe('Issue #226 Part A — AttemptQuestionChoices & TopicTestRunner UI and Review tags', () => {
  it('keeps single-answer questions byte-for-byte unchanged (radios, legend, no instruction row, plain Review text)', () => {
    const singleItem = makeMultiItem(0, null, {
      selectedOptionId: 'q0_b',
      selectedOptionIds: null,
      sequenceRev: 1,
    });
    const html = renderToStaticMarkup(
      React.createElement(TopicTestRunner, {
        initialAttempt: makeTopicTestAttempt([singleItem]),
      })
    );

    expect(html).toContain('Select one best answer for Question 1');
    expect(html).toContain('type="radio"');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('multi-response-instruction-row');
    expect(html).not.toContain('Choose 2 answers.');
    expect(html).toContain('1/1 answered');
    expect(html).toContain('aria-label="Question 1, answered"');

    const reviewSelectedHtml = renderToStaticMarkup(
      React.createElement(TopicTestReviewSelectionBadge, {
        item: singleItem,
        response: singleItem.response,
      })
    );
    expect(reviewSelectedHtml).toBe('<span class="text-ink">Selected B</span>');

    const reviewUnansweredHtml = renderToStaticMarkup(
      React.createElement(TopicTestReviewSelectionBadge, {
        item: singleItem,
        response: { selectedOptionId: null, selectedOptionIds: null },
      })
    );
    expect(reviewUnansweredHtml).toBe('<span class="text-ink-muted">Unanswered</span>');
  });

  it('renders pick-2 partial draft (1 of 2): instruction, muted counter, enabled checkboxes, unanswered counts and aria-label', () => {
    const pick2Partial = makeMultiItem(0, 2, {
      selectedOptionId: 'q0_b',
      selectedOptionIds: ['q0_b'],
      sequenceRev: 1,
    });
    const html = renderToStaticMarkup(
      React.createElement(TopicTestRunner, {
        initialAttempt: makeTopicTestAttempt([pick2Partial]),
      })
    );

    expect(html).toContain('Choose 2 answers.');
    expect(html).toContain('1 of 2 selected');
    expect(html).toMatch(/data-testid="multi-response-selection-count"[^>]*text-ink-muted/);
    expect(html).toContain('Select 2 answers for Question 1');
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(4);
    expect(html).not.toContain('type="radio"');
    // Partial draft stays unanswered in counts, filter, and navigator aria-label
    expect(html).toContain('0/1 answered');
    expect(html).toContain('Unanswered (1)');
    expect(html).toContain('data-answered="false"');
    expect(html).toContain('aria-label="Question 1, unanswered (1 of 2 selected)"');
    // Below cap: none of the 4 option checkboxes are disabled
    const checkboxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(checkboxes).toHaveLength(4);
    for (const box of checkboxes) {
      expect(box).not.toContain('disabled');
    }
  });

  it('renders pick-2 at cap (2 of 2): green counter, disables unchecked boxes, keeps checked boxes enabled, counts as answered', () => {
    const pick2Complete = makeMultiItem(0, 2, {
      selectedOptionId: 'q0_b',
      selectedOptionIds: ['q0_b', 'q0_d'],
      sequenceRev: 2,
    });
    const html = renderToStaticMarkup(
      React.createElement(TopicTestRunner, {
        initialAttempt: makeTopicTestAttempt([pick2Complete]),
      })
    );

    expect(html).toContain('Choose 2 answers.');
    expect(html).toContain('2 of 2 selected');
    expect(html).toMatch(/data-testid="multi-response-selection-count"[^>]*text-ok/);
    expect(html).toContain('1/1 answered');
    expect(html).toContain('Unanswered (0)');
    expect(html).toContain('data-answered="true"');
    expect(html).toContain('aria-label="Question 1, answered"');

    const checkboxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(checkboxes).toHaveLength(4);
    // A (index 0) and C (index 2) unchecked -> disabled
    expect(checkboxes[0]).not.toContain('checked');
    expect(checkboxes[0]).toContain('disabled');
    expect(checkboxes[2]).not.toContain('checked');
    expect(checkboxes[2]).toContain('disabled');
    // B (index 1) and D (index 3) checked -> NOT disabled (so learner can untick to swap)
    expect(checkboxes[1]).toContain('checked');
    expect(checkboxes[1]).not.toContain('disabled');
    expect(checkboxes[3]).toContain('checked');
    expect(checkboxes[3]).not.toContain('disabled');

    // Unticking D back to [B] re-enables A and C
    const afterUntickHtml = renderToStaticMarkup(
      React.createElement(AttemptQuestionChoices, {
        itemPosition: 0,
        pickCount: 2,
        options: pick2Complete.options,
        selectedOptionId: 'q0_b',
        selectedOptionIds: ['q0_b'],
        disabled: false,
        onSelectSingle: () => {},
        onToggleMulti: () => {},
      })
    );
    const reenabledBoxes = afterUntickHtml.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(reenabledBoxes[0]).not.toContain('disabled');
    expect(reenabledBoxes[2]).not.toContain('disabled');
  });

  it('renders pick-3 partial (2 of 3) and complete (3 of 3) states with exact labels and cap behavior', () => {
    const pick3Partial = makeMultiItem(0, 3, {
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a', 'q0_c'],
      sequenceRev: 2,
    });
    const partialHtml = renderToStaticMarkup(
      React.createElement(TopicTestRunner, {
        initialAttempt: makeTopicTestAttempt([pick3Partial]),
      })
    );
    expect(partialHtml).toContain('Choose 3 answers.');
    expect(partialHtml).toContain('2 of 3 selected');
    expect(partialHtml).toMatch(/data-testid="multi-response-selection-count"[^>]*text-ink-muted/);
    expect(partialHtml).toContain('Select 3 answers for Question 1');
    expect(partialHtml).toContain('0/1 answered');
    expect(partialHtml).toContain('aria-label="Question 1, unanswered (2 of 3 selected)"');

    const pick3Complete = makeMultiItem(0, 3, {
      selectedOptionId: 'q0_a',
      selectedOptionIds: ['q0_a', 'q0_c', 'q0_d'],
      sequenceRev: 3,
    });
    const completeHtml = renderToStaticMarkup(
      React.createElement(TopicTestRunner, {
        initialAttempt: makeTopicTestAttempt([pick3Complete]),
      })
    );
    expect(completeHtml).toContain('3 of 3 selected');
    expect(completeHtml).toMatch(/data-testid="multi-response-selection-count"[^>]*text-ok/);
    expect(completeHtml).toContain('1/1 answered');
    expect(completeHtml).toContain('aria-label="Question 1, answered"');
    const boxes = completeHtml.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes[1]).toContain('disabled'); // only unchecked B is disabled
    expect(boxes[0]).not.toContain('disabled');
    expect(boxes[2]).not.toContain('disabled');
    expect(boxes[3]).not.toContain('disabled');
  });

  it('renders exact Topic Test Review tags for complete, partial, and zero-pick multiple-response items', () => {
    const pick2Item = makeMultiItem(0, 2);
    const pick3Item = makeMultiItem(1, 3);

    expect(
      renderToStaticMarkup(
        React.createElement(TopicTestReviewSelectionBadge, {
          item: pick2Item,
          response: { selectedOptionId: 'q0_b', selectedOptionIds: ['q0_b', 'q0_d'] },
        })
      )
    ).toBe('<span class="tag text-accent">Selected B and D</span>');

    expect(
      renderToStaticMarkup(
        React.createElement(TopicTestReviewSelectionBadge, {
          item: pick3Item,
          response: { selectedOptionId: 'q1_a', selectedOptionIds: ['q1_d', 'q1_a', 'q1_c'] },
        })
      )
    ).toBe('<span class="tag text-accent">Selected A, C, and D</span>');

    expect(
      renderToStaticMarkup(
        React.createElement(TopicTestReviewSelectionBadge, {
          item: pick2Item,
          response: { selectedOptionId: 'q0_b', selectedOptionIds: ['q0_b'] },
        })
      )
    ).toBe('<span class="tag text-warn">Unanswered (1 of 2 selected)</span>');

    expect(
      renderToStaticMarkup(
        React.createElement(TopicTestReviewSelectionBadge, {
          item: pick3Item,
          response: { selectedOptionId: 'q1_a', selectedOptionIds: ['q1_a', 'q1_b'] },
        })
      )
    ).toBe('<span class="tag text-warn">Unanswered (2 of 3 selected)</span>');

    expect(
      renderToStaticMarkup(
        React.createElement(TopicTestReviewSelectionBadge, {
          item: pick2Item,
          response: { selectedOptionId: null, selectedOptionIds: null },
        })
      )
    ).toBe('<span class="tag text-warn">Unanswered</span>');
  });
});
