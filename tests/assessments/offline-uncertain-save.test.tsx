import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMiniDom, MiniEvent, type MiniElement } from '../helpers/mini-dom';

vi.mock('next/navigation', () => {
  const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
  return { usePathname: () => '/attempts/att_uncertain', useRouter: () => router };
});

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));

import { adjustServerOffsetMs, resolveStartOffsetMs } from '@/components/assessments/runner-sync';
import { TopicTestRunner } from '@/components/assessments/TopicTestRunner';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';
import {
  getAttemptBufferStorageKey,
  readAttemptExpiredUnsavedAnswers,
  readAttemptOfflineBuffer,
  type AttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import { computeResultsExpiredUnsavedDiff } from '@/lib/assessments/offline-save';
import type { ActiveAttemptDetailDTO, AttemptItemDTO } from '@/lib/assessments/types';

const ATTEMPT_ID = 'att_uncertain';
const LEARNER_ID = 'learner_uncertain';

const trueNowMs = Date.now.bind(Date);

/** Changes the clock of this device only. `vi.restoreAllMocks()` puts it right again. */
const setDeviceClock = (aheadMs: number) =>
  void vi.spyOn(Date, 'now').mockImplementation(() => trueNowMs() + aheadMs);

/** How the stub server treats the next answer saves. */
type SaveMode = 'ok' | 'saved_reply_lost' | 'never_arrives' | 'attempt_expired';

interface ServerAnswer {
  ids: string[] | null;
  atMs: number | null;
  rev: number;
}

/**
 * Follows the real save rule in `saveAttemptResponse`: the newest click time wins,
 * whatever order the saves arrive in.
 */
class StubServer {
  online = true;
  status: 'in_progress' | 'expired' = 'in_progress';
  saveMode: SaveMode = 'ok';
  answer: ServerAnswer;
  flag = { flagged: false, atMs: null as number | null };
  answerPuts: (string[] | null)[] = [];
  submits = 0;
  graded: string[] | null = null;
  readsFail = false;
  constructor(
    private readonly multi: boolean,
    initialIds: string[]
  ) {
    this.answer = { ids: initialIds, atMs: trueNowMs() - 60_000, rev: 1 };
  }

  private response() {
    return {
      selectedOptionId: this.answer.ids?.[0] ?? null,
      selectedOptionIds: this.multi ? this.answer.ids : null,
      flagged: this.flag.flagged,
      sequenceRev: this.answer.rev,
      answerUpdatedAtMs: this.answer.atMs,
      flagUpdatedAtMs: this.flag.atMs,
    };
  }

  attempt(formKind: 'topic_test' | 'mock_exam'): ActiveAttemptDetailDTO {
    const item: AttemptItemDTO = {
      itemPosition: 0,
      itemId: 'item_0',
      itemRevisionId: 'rev_0',
      slotId: 'slot_0',
      scenarioId: null,
      pickCount: this.multi ? 2 : null,
      stemMarkdown: 'Question 1 stem',
      options: (['A', 'B', 'C', 'D'] as const).map((displayLetter, displayOrder) => ({
        displayLetter,
        optionId: displayLetter,
        textMarkdown: `Choice ${displayLetter}`,
        displayOrder,
      })),
      response: {
        ...this.response(),
        updatedAt: this.answer.atMs === null ? null : new Date(this.answer.atMs).toISOString(),
      },
    };
    const isMock = formKind === 'mock_exam';
    return {
      attemptId: ATTEMPT_ID,
      learnerId: LEARNER_ID,
      formId: 'form_uncertain',
      formKind,
      title: 'Uncertain save check',
      description: '',
      pinnedContentReleaseId: 'rel_uncertain',
      topicId: isMock ? null : 'topic-uncertain',
      returnUrl: '/course',
      resultsUrl: `/attempts/${ATTEMPT_ID}/results`,
      status: this.status,
      startedAt: new Date(trueNowMs() - 120_000).toISOString(),
      submittedAt: null,
      abandonedAt: null,
      expiresAt: isMock ? new Date(trueNowMs() + 3_600_000).toISOString() : null,
      serverNow: new Date().toISOString(),
      questionCount: 1,
      answeredCount: 1,
      flaggedCount: 0,
      items: [item],
    };
  }

  handle(formKind: 'topic_test' | 'mock_exam', url: string, init?: RequestInit): Response {
    if (!this.online) throw new TypeError('Failed to fetch');
    if (url.endsWith('/submit')) {
      this.submits += 1;
      this.graded = this.answer.ids;
      return Response.json({ ok: true, resultsUrl: `/attempts/${ATTEMPT_ID}/results` });
    }
    if (init?.method !== 'PUT') {
      if (this.readsFail) throw new TypeError('Failed to fetch');
      return Response.json(this.attempt(formKind));
    }

    const body = JSON.parse(String(init.body)) as {
      selectedOptionId?: string | null;
      selectedOptionIds?: string[] | null;
      flagged?: boolean;
      sequenceRev: number;
      answerUpdatedAtMs?: number;
      flagUpdatedAtMs?: number;
    };
    if (body.flagged !== undefined) {
      this.flag = { flagged: body.flagged, atMs: body.flagUpdatedAtMs! };
    } else {
      const ids = this.multi
        ? (body.selectedOptionIds ?? null)
        : body.selectedOptionId
          ? [body.selectedOptionId]
          : null;
      this.answerPuts.push(ids);
      if (this.saveMode === 'never_arrives') throw new TypeError('Failed to fetch');
      if (this.saveMode === 'attempt_expired') {
        return Response.json({ error: 'attempt_expired' }, { status: 409 });
      }
      if (body.answerUpdatedAtMs! > (this.answer.atMs ?? 0)) {
        this.answer = { ids, atMs: body.answerUpdatedAtMs!, rev: body.sequenceRev };
      }
      if (this.saveMode === 'saved_reply_lost') throw new TypeError('Failed to fetch');
    }
    const now = new Date().toISOString();
    return Response.json({
      ok: true,
      stale: false,
      itemPosition: 0,
      ...this.response(),
      savedAt: now,
      serverNow: now,
    });
  }
}

describe('adjustServerOffsetMs', () => {
  // The server is 5s ahead of this device, and read its clock halfway through each request.
  const reply = (estimateMs: number, sentAtMs: number, receivedAtMs: number) =>
    adjustServerOffsetMs(
      estimateMs,
      new Date((sentAtMs + receivedAtMs) / 2 + 5_000).toISOString(),
      sentAtMs,
      receivedAtMs
    );

  it('moves a wrong estimate to the nearest offset the reply allows', () => {
    expect(reply(-60_000, 1_000_000, 1_000_200)).toBe(4_900);
    expect(reply(90_000, 1_000_000, 1_000_200)).toBe(5_100);
  });

  it('keeps an estimate the reply allows, however slow the reply was', () => {
    expect(reply(4_950, 1_000_000, 1_000_200)).toBe(4_950);
    expect(reply(4_950, 1_000_000, 1_008_000)).toBe(4_950);
  });

  it('ignores a missing or malformed server time', () => {
    expect(adjustServerOffsetMs(7, undefined, 0, 1)).toBe(7);
    expect(adjustServerOffsetMs(7, 'soon', 0, 1)).toBe(7);
  });
});

describe('resolveStartOffsetMs', () => {
  const at = (ms: number) => new Date(ms).toISOString();

  it('uses the clock of a fresh page, even if the saved one is higher', () => {
    const saved = { serverOffsetMs: 600_000, serverNowMs: 1_000_000 };
    expect(resolveStartOffsetMs(0, at(1_000_001), saved)).toBe(0);
  });

  it('uses the saved clock for a page restored from cache, unless the page proves it wrong', () => {
    const page = at(1_000_000);
    expect(
      resolveStartOffsetMs(-60_000, page, { serverOffsetMs: 5_000, serverNowMs: 1_000_000 })
    ).toBe(5_000);
    expect(
      resolveStartOffsetMs(-60_000, page, { serverOffsetMs: -600_000, serverNowMs: 1_000_000 })
    ).toBe(-60_000);
  });

  it('takes the higher offset when the saved clock has no server time yet', () => {
    const page = at(1_000_000);
    expect(resolveStartOffsetMs(-60_000, page, { serverOffsetMs: 5_000, serverNowMs: null })).toBe(
      5_000
    );
    expect(resolveStartOffsetMs(0, page, { serverOffsetMs: -600_000, serverNowMs: null })).toBe(0);
  });

  it('uses the only clock there is', () => {
    expect(resolveStartOffsetMs(7, at(1_000_000), null)).toBe(7);
    expect(
      resolveStartOffsetMs(0, undefined, { serverOffsetMs: 5_000, serverNowMs: 1_000_000 })
    ).toBe(5_000);
  });
});

const RUNNERS = [
  { runner: 'TopicTestRunner', Runner: TopicTestRunner, formKind: 'topic_test' as const },
  { runner: 'MockExamRunner', Runner: MockExamRunner, formKind: 'mock_exam' as const },
];

// `away` and `back` are the clicks that change the confirmed answer and restore it.
const KINDS = [
  { kind: 'single-answer', multi: false, original: ['A'], changed: ['B'], away: 'B', back: 'A' },
  { kind: 'multiple-answer', multi: true, original: ['A', 'B'], changed: ['A'], away: 'B', back: 'B' },
];

const CASES = RUNNERS.flatMap((r) => KINDS.map((k) => ({ ...r, ...k })));

describe.each(CASES)(
  '$runner, $kind question: a save whose outcome is unknown',
  ({ Runner, formKind, multi, original, changed, away, back }) => {
    let server: StubServer;
    let dom: ReturnType<typeof createMiniDom>;
    let container: MiniElement;
    let root: Root | null = null;

    const settle = (ms = 5) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

    const openTab = async (attempt: ActiveAttemptDetailDTO) => {
      const tab = dom.doc.body.appendChild(dom.doc.createElement('div'));
      const tabRoot = createRoot(tab as unknown as HTMLElement);
      await act(async () =>
        tabRoot.render(React.createElement(Runner, { initialAttempt: attempt }))
      );
      await settle();
      return { tab, tabRoot };
    };

    const mount = async (attempt: ActiveAttemptDetailDTO) => {
      const { tab, tabRoot } = await openTab(attempt);
      container = tab;
      root = tabRoot;
    };

    const unmount = async () => {
      await act(async () => root?.unmount());
      root = null;
    };

    const click = async (target: MiniElement | null | undefined) => {
      expect(target).toBeTruthy();
      await act(async () => {
        target!.dispatchEvent(new MiniEvent('click', { bubbles: true, button: 0, detail: 1 }));
      });
      await settle();
    };

    const choose = (letter: string) =>
      click(container.findByTestId(`option-${letter}`)?.findAll((el) => el.tagName === 'INPUT')[0]);

    const goOffline = async () => {
      server.online = false;
      (navigator as unknown as { onLine: boolean }).onLine = false;
      await act(async () => void dom.win.dispatchEvent(new MiniEvent('offline')));
    };

    const goOnline = async () => {
      server.online = true;
      (navigator as unknown as { onLine: boolean }).onLine = true;
      await act(async () => void dom.win.dispatchEvent(new MiniEvent('online')));
      await settle();
    };

    const status = () => container.findByTestId('save-status')?.textContent;
    const entry = () => readAttemptOfflineBuffer(LEARNER_ID, ATTEMPT_ID)['0'];
    const recordedAsUnsaved = () =>
      readAttemptExpiredUnsavedAnswers(LEARNER_ID, ATTEMPT_ID).map(
        (a) => a.selectedOptionIds ?? [a.selectedOptionId]
      );
    /** What the results page says about unsaved answers, given what the server graded. */
    const resultsPageSentence = () =>
      computeResultsExpiredUnsavedDiff(readAttemptExpiredUnsavedAnswers(LEARNER_ID, ATTEMPT_ID), [
        {
          itemPosition: 0,
          selectedOptionId: server.answer.ids?.[0] ?? null,
          selectedOptionIds: server.answer.ids,
        },
      ]).sentence;
    const shown = () =>
      container
        .findAll((el) => el.tagName === 'INPUT' && el.checked)
        .map((el) => el.value)
        .sort();

    // Back and Forward reuse the page data from the first load, clock included.
    const cachedPageData = () => ({
      ...server.attempt(formKind),
      serverNow: new Date(Date.now() - 60_000).toISOString(),
    });

    // Another device saves an answer that differs from every answer used here.
    const otherDeviceSaves = (atMs: number) => {
      server.answer = { ids: multi ? ['C', 'D'] : ['D'], atMs, rev: server.answer.rev + 1 };
    };

    const openReviewAndSubmit = async () => {
      await click(container.findByTestId('review-submit-button'));
      await click(container.findByTestId('confirm-submit-button'));
    };
    /** The test DOM keeps no history, so it has to leave the review screen itself. */
    const goBackInBrowser = () =>
      act(async () => {
        dom.win.history.replaceState(null);
        dom.win.dispatchEvent(new MiniEvent('popstate'));
      });
    const submitWarning = () => container.findByTestId('pre-submit-flush-guard')?.textContent;
    const timeUpBar = () => container.findByTestId('mock-expiry-lock-banner')?.textContent;
    const runOutOfTime = async () => {
      setDeviceClock(7_200_000);
      await vi.waitFor(async () => {
        await settle();
        expect(timeUpBar()).toBeTruthy();
      });
    };
    const startBlank = async () => {
      await unmount();
      dom.win.localStorage.clear();
      server.answer = { ids: null, atMs: null, rev: 0 };
      await mount(server.attempt(formKind));
    };

    const WAITING = "You're offline. 1 answer is waiting on this device.";
    const TRYING_AGAIN = 'Not saved yet. Trying again.';
    const MAY_COUNT =
      'Question 1 may not be saved yet. If you submit now, it may count as blank, or your earlier answer may count.';
    const MAY_HAVE_BEEN_SAVED =
      "Time's up. Question 1 may not have been saved in time. It may count as blank, or your earlier answer may count.";

    beforeEach(async () => {
      dom = createMiniDom(`/attempts/${ATTEMPT_ID}`);
      for (const [name, value] of Object.entries(dom.globals)) vi.stubGlobal(name, value);
      vi.stubGlobal('navigator', { onLine: true });
      server = new StubServer(multi, original);
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
        server.handle(formKind, String(url), init)
      );
      await mount(server.attempt(formKind));
      expect(status()).toBe('Saved');
    });

    afterEach(async () => {
      await unmount();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const loseReplyThenRestoreOffline = async () => {
      server.saveMode = 'saved_reply_lost';
      await choose(away);
      expect(server.answer.ids).toEqual(changed);
      expect(status()).toBe('Not saved yet. Trying again.');
      await goOffline();
      await choose(back);
      expect(shown()).toEqual(original);
    };

    it('keeps the restored answer pending offline, then saves it once back online', async () => {
      await loseReplyThenRestoreOffline();
      expect(status()).toBe(WAITING);
      expect(entry().answerConfirmed).toBe(false);

      server.saveMode = 'ok';
      await goOnline();
      expect(server.answer.ids).toEqual(original);
      expect(shown()).toEqual(original);
      expect(status()).toBe('Saved');
      expect(entry().answerConfirmed).toBe(true);
    });

    it('warns instead of submitting while the restored answer cannot be saved', async () => {
      await loseReplyThenRestoreOffline();
      await openReviewAndSubmit();
      expect(submitWarning()).toContain(MAY_COUNT);
      expect(server.submits).toBe(0);
    });

    it('keeps the restored answer pending after a reload, then saves it', async () => {
      const cachedPage = cachedPageData();
      await loseReplyThenRestoreOffline();
      await unmount();
      await mount(cachedPage);
      expect(shown()).toEqual(original);
      expect(status()).toBe(WAITING);

      server.saveMode = 'ok';
      await goOnline();
      expect(server.answer.ids).toEqual(original);
      expect(status()).toBe('Saved');
    });

    it('remembers the unknown save when the page reloads before the answer is restored', async () => {
      const cachedPage = cachedPageData();
      server.saveMode = 'saved_reply_lost';
      await choose(away);
      await goOffline();
      await unmount();
      await mount(cachedPage);
      expect(shown()).toEqual(changed);
      await choose(back);
      expect(status()).toBe(WAITING);

      server.saveMode = 'ok';
      await goOnline();
      expect(server.answer.ids).toEqual(original);
      expect(status()).toBe('Saved');
    });

    it('retries the restored answer online when its own save fails too', async () => {
      server.saveMode = 'saved_reply_lost';
      await choose(away);
      server.saveMode = 'never_arrives';
      await choose(back);
      expect(status()).toBe('Not saved yet. Trying again.');

      server.saveMode = 'ok';
      await click(container.findByTestId('save-status'));
      expect(server.answer.ids).toEqual(original);
      expect(status()).toBe('Saved');
    });

    it('does not take an older server read or a flag reply as proof', async () => {
      // The changed answer is still on its way: the server has not seen it yet.
      server.saveMode = 'never_arrives';
      await choose(away);
      await choose(back);
      expect(server.answer.ids).toEqual(original);

      await act(async () => void dom.win.dispatchEvent(new MiniEvent('focus')));
      await settle();
      expect(status()).toBe('Not saved yet. Trying again.');
      await click(container.findByTestId('flag-toggle-button'));
      expect(server.flag.flagged).toBe(true);
      expect(status()).toBe('Not saved yet. Trying again.');
      expect(entry().answerConfirmed).toBe(false);

      server.saveMode = 'ok';
      await click(container.findByTestId('save-status'));
      expect(status()).toBe('Saved');
      expect(server.answer.atMs).toBe(entry().answerUpdatedAtMs);
    });

    it('learns of an unknown save from another tab, and of its later confirmation', async () => {
      const key = getAttemptBufferStorageKey(LEARNER_ID, ATTEMPT_ID);
      const otherTabWrites = async (patch: Partial<AttemptOfflineEntry>) => {
        const newValue = JSON.stringify({ 0: { ...entry(), ...patch } });
        dom.win.localStorage.setItem(key, newValue);
        await act(async () => void dom.win.dispatchEvent(new MiniEvent('storage', { key, newValue })));
      };
      const sentAtMs = Date.now();
      await otherTabWrites({
        selectedOptionId: changed[0],
        selectedOptionIds: changed,
        answerUpdatedAtMs: sentAtMs,
        answerConfirmed: false,
        confirmed: false,
        uncertainAnswerSentAtMs: sentAtMs,
      });
      expect(shown()).toEqual(changed);
      await goOffline();
      await choose(back);
      expect(status()).toBe(WAITING);

      await otherTabWrites({
        answerUpdatedAtMs: entry().answerUpdatedAtMs! + 1,
        answerConfirmed: true,
        confirmed: true,
        uncertainAnswerSentAtMs: null,
      });
      expect(status()).toBe('Saved');
      await choose(away);
      await choose(back);
      expect(status()).toBe('Saved');
    });

    it('works when the browser blocks device storage', async () => {
      vi.stubGlobal('window', Object.assign(dom.win, { localStorage: null }));
      await loseReplyThenRestoreOffline();
      expect(status()).toBe(WAITING);
      server.saveMode = 'ok';
      await goOnline();
      expect(server.answer.ids).toEqual(original);
      expect(status()).toBe('Saved');
    });

    it('still settles at once offline when no save is unknown', async () => {
      await goOffline();
      await choose(away);
      expect(status()).toBe(WAITING);
      await choose(back);
      expect(status()).toBe('Saved');
      await goOnline();
      expect(server.answerPuts).toEqual([]);
      expect(server.answer.ids).toEqual(original);
    });

    it('settles at once offline again after the server confirms a later save', async () => {
      await loseReplyThenRestoreOffline();
      server.saveMode = 'ok';
      await goOnline();
      const putsBefore = server.answerPuts.length;
      await goOffline();
      await choose(away);
      await choose(back);
      expect(status()).toBe('Saved');
      await goOnline();
      expect(server.answerPuts).toHaveLength(putsBefore);
    });

    const isRead = (init?: RequestInit) => init?.method !== 'PUT';
    const isFlagSave = (init?: RequestInit) =>
      init?.method === 'PUT' && String(init.body).includes('flagged');
    const isAnswerSave = (init?: RequestInit) => init?.method === 'PUT' && !isFlagSave(init);

    /** Delivers one reply late: the server has already handled the request. */
    const holdReply = (matches: (init?: RequestInit) => boolean) => {
      let release = () => {};
      let held = false;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const reply = server.handle(formKind, String(url), init);
        if (!held && matches(init)) {
          held = true;
          await new Promise<void>((resolve) => (release = resolve));
        }
        return reply;
      });
      return async () => {
        await act(async () => release());
        await settle();
      };
    };

    const waitForStatus = (text: string) =>
      vi.waitFor(async () => {
        await settle();
        expect(status()).toBe(text);
      });

    const LATE_REPLIES = [
      {
        late: 'server read',
        matches: isRead,
        request: () => act(async () => void dom.win.dispatchEvent(new MiniEvent('focus'))),
      },
      {
        late: 'flag reply',
        matches: isFlagSave,
        request: () => click(container.findByTestId('flag-toggle-button')),
      },
    ];

    it.each(LATE_REPLIES)(
      'ignores the older answer in a $late that arrives after a newer save',
      async ({ matches, request }) => {
        const release = holdReply(matches);
        await request();
        await choose(away);
        await release();
        expect(shown()).toEqual(changed);
        expect(status()).toBe('Saved');
        expect(server.answerPuts).toHaveLength(1);

        await goOffline();
        await choose(back);
        expect(status()).toBe(WAITING);
        await goOnline();
        await waitForStatus('Saved');
        expect(server.answer.ids).toEqual(original);
      }
    );

    it.each(LATE_REPLIES)(
      'still ignores the older answer in a late $late after a reload',
      async ({ matches, request }) => {
        const cachedPage = cachedPageData();
        const release = holdReply(matches);
        await request();
        await choose(away);
        await release();
        await goOffline();
        await unmount();
        await mount(cachedPage);
        expect(shown()).toEqual(changed);
        await choose(back);
        expect(status()).toBe(WAITING);
      }
    );

    it('ignores the older answer when two answer replies arrive out of order', async () => {
      const release = holdReply(isAnswerSave);
      await choose(away);
      await choose('C');
      const newest = server.answer.ids;
      await release();
      expect(shown()).toEqual(newest);
      expect(status()).toBe('Saved');

      // Return to the first of the two answers, which the server no longer holds.
      await goOffline();
      await choose(multi ? 'C' : away);
      expect(shown()).toEqual(changed);
      expect(status()).toBe(WAITING);
    });

    it('ignores an older server answer passed on by another tab', async () => {
      const older = { ids: server.answer.ids, atMs: server.answer.atMs };
      await choose(away);
      expect(status()).toBe('Saved');
      const key = getAttemptBufferStorageKey(LEARNER_ID, ATTEMPT_ID);
      const newValue = JSON.stringify({
        0: {
          ...entry(),
          serverConfirmedOptionId: older.ids![0],
          serverConfirmedOptionIds: older.ids,
          serverConfirmedAnswerMs: older.atMs,
        },
      });
      await act(async () => void dom.win.dispatchEvent(new MiniEvent('storage', { key, newValue })));
      await goOffline();
      await choose(back);
      expect(status()).toBe(WAITING);
    });

    describe('when another device saves a different answer while this one is offline', () => {
      let cachedPage: ActiveAttemptDetailDTO;

      beforeEach(async () => {
        cachedPage = cachedPageData();
        await goOffline();
        // Newer than the answer this device knows, older than the clicks below.
        server.answer = {
          ids: multi ? ['C', 'D'] : ['C'],
          atMs: server.answer.atMs! + 1_000,
          rev: 2,
        };
        await choose(away);
        await choose(back);
      });

      it('sends the restored answer once back online', async () => {
        await goOnline();
        await vi.waitFor(async () => {
          await settle();
          expect(server.answer.ids).toEqual(original);
        });
        expect(shown()).toEqual(original);
        await waitForStatus('Saved');
      });

      it('sends the restored answer before submitting, even if the server read failed', async () => {
        server.readsFail = true;
        await goOnline();
        await click(container.findByTestId('review-submit-button'));
        await click(container.findByTestId('confirm-submit-button'));
        await vi.waitFor(async () => {
          await settle();
          expect(server.submits).toBe(1);
        });
        expect(server.graded).toEqual(original);
      });

      it('keeps the restored answer pending when sending it fails, also after a reload', async () => {
        server.saveMode = 'never_arrives';
        await goOnline();
        await waitForStatus('Not saved yet. Trying again.');
        await goOffline();
        await unmount();
        await mount(cachedPage);
        expect(shown()).toEqual(original);
        expect(status()).toBe(WAITING);

        server.saveMode = 'ok';
        await goOnline();
        await waitForStatus('Saved');
        expect(server.answer.ids).toEqual(original);
      });
    });

    describe('when a second tab flags the question', () => {
      let secondTab: MiniElement;
      let secondRoot: Root;

      const shareStorage = async () => {
        const key = getAttemptBufferStorageKey(LEARNER_ID, ATTEMPT_ID);
        const newValue = dom.win.localStorage.getItem(key);
        await act(async () => void dom.win.dispatchEvent(new MiniEvent('storage', { key, newValue })));
      };

      beforeEach(async () => {
        ({ tab: secondTab, tabRoot: secondRoot } = await openTab(server.attempt(formKind)));
        server.saveMode = 'never_arrives';
        await choose(away);
        await shareStorage();
        await click(secondTab.findByTestId('flag-toggle-button'));
        await shareStorage();
        expect(server.flag.flagged).toBe(true);
        expect(server.answer.ids).toEqual(original);
      });

      afterEach(async () => {
        await act(async () => secondRoot.unmount());
      });

      it('keeps the unsaved answer of the first tab pending, then saves it', async () => {
        expect(entry().answerConfirmed).toBe(false);
        expect(status()).toBe(TRYING_AGAIN);

        server.saveMode = 'ok';
        await click(container.findByTestId('save-status'));
        expect(server.answer.ids).toEqual(changed);
        expect(status()).toBe('Saved');
      });

      if (formKind === 'mock_exam') {
        it('lists that answer as unsaved when time runs out', async () => {
          server.status = 'expired';
          await goOnline();
          expect(recordedAsUnsaved()).toEqual([changed]);
          expect(resultsPageSentence()).toBe('For question 1, your earlier answer counts.');
        });
      }
    });

    describe('server clock', () => {
      it('does not pin the question to resume at', async () => {
        const twoQuestions = (lastTouched: 0 | 1) => {
          const attempt = server.attempt(formKind);
          const [first] = attempt.items;
          const touched = { ...first.response, answerUpdatedAtMs: Date.now() };
          attempt.items = [0, 1].map((itemPosition) => ({
            ...first,
            itemPosition,
            stemMarkdown: `Stem ${itemPosition + 1}`,
            response: itemPosition === lastTouched ? touched : first.response,
          }));
          return attempt;
        };
        server.readsFail = true;
        await unmount();
        dom.win.localStorage.clear();
        await mount(twoQuestions(0));
        expect(container.textContent).toContain('Stem 1');
        await unmount();
        // Another device went on to question 2. Only the Mock Exam remembers its own place.
        await mount(twoQuestions(1));
        expect(container.textContent).toContain(formKind === 'mock_exam' ? 'Stem 1' : 'Stem 2');
      });

      it('stamps clicks on a page restored from cache by the last known server clock', async () => {
        const cachedPage = cachedPageData();
        await goOffline();
        await unmount();
        await mount(cachedPage);
        otherDeviceSaves(Date.now());
        await settle(100);
        await choose(away);
        expect(entry().answerUpdatedAtMs).toBeGreaterThan(server.answer.atMs!);

        await goOnline();
        await waitForStatus('Saved');
        expect(server.answer.ids).toEqual(changed);
        expect(shown()).toEqual(changed);
      });

      it.each([
        ...LATE_REPLIES,
        {
          late: 'server read for the review screen',
          matches: isRead,
          request: () => click(container.findByTestId('review-submit-button')),
        },
      ])('does not fall behind after a slow $late', async ({ matches, request }) => {
        const release = holdReply(matches);
        await request();
        await settle(400);
        await release();
        await goBackInBrowser();
        otherDeviceSaves(Date.now());
        await settle(100);
        await choose(away);
        expect(server.answer.ids).toEqual(changed);
        expect(shown()).toEqual(changed);
      });
    });

    describe('after a slow device clock was put right and the page reloaded', () => {
      beforeEach(async () => {
        await unmount();
        dom.win.localStorage.clear();
        setDeviceClock(-600_000);
        await mount(server.attempt(formKind));
        await unmount();
        setDeviceClock(0);
        // The check after the reload gets no reply, so only the page itself tells the time.
        server.readsFail = true;
        await mount(server.attempt(formKind));
      });

      it('does not stamp a click later than it was', async () => {
        await choose(away);
        expect(server.answer.ids).toEqual(changed);
        await settle(20);
        // Otherwise the server would ignore every later choice made on another device.
        expect(server.answer.atMs).toBeLessThan(trueNowMs());
      });

      if (formKind === 'mock_exam') {
        it('shows the right time left', () => {
          expect(container.findByTestId('mock-timer-display')?.textContent).toMatch(
            /0:59:5\d|1:00:00/
          );
        });
      }
    });

    describe.each(['blank', 'answered'])(
      'when the question was %s, and a save arrived but its reply was lost',
      (before) => {
        beforeEach(async () => {
          if (before === 'blank') await startBlank();
          server.saveMode = 'saved_reply_lost';
          await choose('B');
          expect(server.answer.ids).toEqual(before === 'blank' ? ['B'] : changed);
          await goOffline();
        });

        it('does not claim to know what a submit would count', async () => {
          await openReviewAndSubmit();
          expect(submitWarning()).toContain(MAY_COUNT);
          expect(submitWarning()).not.toMatch(/it counts as blank|your earlier answer counts/);
        });

        if (formKind === 'mock_exam') {
          it('does not claim it at time-up, and names nothing once that answer is graded', async () => {
            await runOutOfTime();
            expect(timeUpBar()).toContain(MAY_HAVE_BEEN_SAVED);
            expect(timeUpBar()).not.toMatch(/counts as blank|your earlier answer counts/);

            server.status = 'expired';
            await goOnline();
            expect(timeUpBar()).toBeTruthy();
            expect(timeUpBar()).not.toMatch(/question 1|earlier answer/i);
            expect(resultsPageSentence()).toBeNull();
          });
        }
      }
    );

    describe('when the question was blank', () => {
      beforeEach(startBlank);

      const loseReplyThenFail = async () => {
        server.saveMode = 'saved_reply_lost';
        await choose('B');
        server.saveMode = 'never_arrives';
        await choose('C');
        expect(server.answer.ids).toEqual(['B']);
      };

      it('warns that an earlier answer may count when its save got no reply', async () => {
        await loseReplyThenFail();
        await openReviewAndSubmit();
        expect(submitWarning()).toContain(MAY_COUNT);
        await click(container.findByTestId('flush-submit-server-saved'));
        expect(server.graded).toEqual(['B']);
      });

      it('gives the same warning after a reload, and for a second answer picked offline', async () => {
        const cachedPage = cachedPageData();
        await loseReplyThenFail();
        await goOffline();
        await unmount();
        await mount(cachedPage);
        await openReviewAndSubmit();
        expect(submitWarning()).toContain(MAY_COUNT);

        await goBackInBrowser();
        await unmount();
        dom.win.localStorage.clear();
        server.answer = { ids: null, atMs: null, rev: 0 };
        await mount(cachedPage);
        await goOnline();
        server.saveMode = 'saved_reply_lost';
        await choose('B');
        await goOffline();
        await choose('C');
        await openReviewAndSubmit();
        expect(submitWarning()).toContain(MAY_COUNT);
      });

      it('still says it counts as blank when no earlier answer was sent', async () => {
        await goOffline();
        await choose('B');
        await choose('C');
        await openReviewAndSubmit();
        expect(submitWarning()).toContain(
          "Question 1 isn't saved yet. If you submit now, it counts as blank."
        );
      });

      it('no longer says it counts as blank once a later try gets no reply', async () => {
        await goOffline();
        await choose('B');
        await openReviewAndSubmit();
        expect(submitWarning()).toContain('it counts as blank.');
        server.saveMode = 'saved_reply_lost';
        server.readsFail = true;
        await goOnline();
        expect(server.answer.ids).toEqual(['B']);
        expect(submitWarning()).toContain(MAY_COUNT);
      });

      if (formKind === 'mock_exam') {
        it('says the same when time runs out, until the graded answer is known', async () => {
          await loseReplyThenFail();
          server.status = 'expired';
          server.saveMode = 'attempt_expired';
          server.readsFail = true;
          await click(container.findByTestId('save-status'));
          expect(timeUpBar()).toContain(MAY_HAVE_BEEN_SAVED);

          server.readsFail = false;
          await goOnline();
          expect(timeUpBar()).toContain("Time's up. For question 1, your earlier answer counts.");
          expect(resultsPageSentence()).toBe('For question 1, your earlier answer counts.');
        });
      }
    });

    if (formKind === 'mock_exam') {
      it('lists the restored answer as unsaved when time runs out', async () => {
        await loseReplyThenRestoreOffline();
        server.saveMode = 'attempt_expired';
        await goOnline();
        expect(recordedAsUnsaved()).toEqual([original]);
      });

      it('tells the learner when another device replaced the answer restored offline', async () => {
        await goOffline();
        otherDeviceSaves(Date.now());
        await settle(100);
        await choose(away);
        await choose(back);
        expect(status()).toBe('Saved');
        server.status = 'expired';
        await goOnline();
        expect(recordedAsUnsaved()).toEqual([original]);
        expect(resultsPageSentence()).toBe('For question 1, your earlier answer counts.');
      });

      it('keeps telling the learner after the cached exam page was opened again', async () => {
        const cachedPage = cachedPageData();
        await goOffline();
        await choose(away);
        server.status = 'expired';
        server.saveMode = 'attempt_expired';
        await goOnline();
        expect(resultsPageSentence()).toBe('For question 1, your earlier answer counts.');

        await unmount();
        await mount(cachedPage);
        expect(recordedAsUnsaved()).toEqual([changed]);
        expect(resultsPageSentence()).toBe('For question 1, your earlier answer counts.');
      });

      it('says nothing when the other device answered last', async () => {
        await goOffline();
        await choose(away);
        await choose(back);
        await settle(100);
        otherDeviceSaves(Date.now());
        server.status = 'expired';
        await goOnline();
        expect(resultsPageSentence()).toBeNull();
      });

      it('does not warn about the restored answer while time-up cannot be checked', async () => {
        const cachedPage = cachedPageData();
        await goOffline();
        await choose(away);
        await choose(back);
        await unmount();
        await mount({ ...cachedPage, expiresAt: new Date(Date.now() - 120_000).toISOString() });
        const banner = container.findByTestId('mock-expiry-lock-banner')?.textContent;
        expect(banner).toBeTruthy();
        expect(banner).not.toContain('earlier answer');

        server.status = 'expired';
        await goOnline();
        expect(resultsPageSentence()).toBeNull();
      });
    }
  }
);

describe('MockExamRunner: mixed outcomes for unsaved answers', () => {
  let dom: ReturnType<typeof createMiniDom>;
  let container: MiniElement;
  let root: Root | null = null;

  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
  const click = async (testId: string) => {
    const target = container.findByTestId(testId)!;
    const input = target.findAll((el) => el.tagName === 'INPUT')[0];
    await act(async () => {
      (input ?? target).dispatchEvent(
        new MiniEvent('click', { bubbles: true, button: 0, detail: 1 })
      );
    });
    await settle();
  };
  const answer = async (questionNumber: number, letter: string) => {
    await click(`nav-item-${questionNumber - 1}`);
    await click(`option-${letter}`);
  };
  const unmount = async () => {
    await act(async () => root?.unmount());
    root = null;
  };

  /** From the first page on, no request gets a reply. Question 1 is saved as A, the rest is blank. */
  const start = async ({ answersQuestion5 }: { answersQuestion5: boolean }) => {
    await unmount();
    dom = createMiniDom(`/attempts/${ATTEMPT_ID}`);
    for (const [name, value] of Object.entries(dom.globals)) vi.stubGlobal(name, value);
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const attempt = new StubServer(false, ['A']).attempt('mock_exam');
    const [first] = attempt.items;
    const blank = { ...first.response, selectedOptionId: null, answerUpdatedAtMs: null };
    attempt.items = [0, 1, 2, 3, 4].map((itemPosition) => ({
      ...first,
      itemPosition,
      response: itemPosition === 0 ? first.response : blank,
    }));
    container = dom.doc.body.appendChild(dom.doc.createElement('div'));
    root = createRoot(container as unknown as HTMLElement);
    await act(async () =>
      root!.render(React.createElement(MockExamRunner, { initialAttempt: attempt }))
    );
    await settle();

    await answer(2, 'A');
    (navigator as unknown as { onLine: boolean }).onLine = false;
    await act(async () => void dom.win.dispatchEvent(new MiniEvent('offline')));
    await answer(3, 'A');
    await answer(4, 'B');
    if (answersQuestion5) await answer(5, 'A');
    await answer(1, 'B');
  };

  afterEach(async () => {
    await unmount();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('distinguishes confirmed blanks from unconfirmed saves in the Submit box', async () => {
    const submitWarning = async () => {
      await click('review-submit-button');
      await click('confirm-submit-button');
      return container.findByTestId('pre-submit-flush-guard')?.textContent;
    };
    await start({ answersQuestion5: false });
    expect(await submitWarning()).toContain(
      "Questions 3 and 4 aren't saved yet. If you submit now, they count as blank. For question 1, your earlier answer counts. Question 2 may not be saved yet. If you submit now, it may count as blank, or your earlier answer may count.Try again"
    );
    await start({ answersQuestion5: true });
    expect(await submitWarning()).toContain(
      "Questions 3 to 5 aren't saved yet. If you submit now, they count as blank. For question 1, your earlier answer counts. Question 2 may not be saved yet. If you submit now, it may count as blank, or your earlier answer may count.Try again"
    );
  });

  it('distinguishes confirmed blanks from unconfirmed saves in the time-up bar', async () => {
    const expectTimeUpBar = async (text: string) => {
      setDeviceClock(7_200_000);
      await vi.waitFor(async () => {
        await settle();
        expect(container.findByTestId('mock-expiry-lock-banner')?.textContent).toContain(text);
      });
      setDeviceClock(0);
    };
    await start({ answersQuestion5: false });
    await expectTimeUpBar(
      "Time's up. Questions 3 and 4 weren't saved in time and count as blank. For question 1, your earlier answer counts. Question 2 may not have been saved in time. It may count as blank, or your earlier answer may count. Your results"
    );
    await start({ answersQuestion5: true });
    await expectTimeUpBar(
      "Time's up. Questions 3 to 5 weren't saved in time and count as blank. For question 1, your earlier answer counts. Question 2 may not have been saved in time. It may count as blank, or your earlier answer may count. Your results"
    );
  });
});
