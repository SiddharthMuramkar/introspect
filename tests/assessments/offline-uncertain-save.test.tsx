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

import { TopicTestRunner } from '@/components/assessments/TopicTestRunner';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';
import {
  getAttemptBufferStorageKey,
  readAttemptExpiredUnsavedAnswers,
  readAttemptOfflineBuffer,
  type AttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import type { ActiveAttemptDetailDTO, AttemptItemDTO } from '@/lib/assessments/types';

const ATTEMPT_ID = 'att_uncertain';
const LEARNER_ID = 'learner_uncertain';

/** How the stub server treats the next answer saves. */
type SaveMode = 'ok' | 'saved_reply_lost' | 'never_arrives' | 'attempt_expired';

interface ServerAnswer {
  ids: string[] | null;
  atMs: number;
  rev: number;
}

/**
 * Follows the real save rule in `saveAttemptResponse`: the newest click time wins,
 * whatever order the saves arrive in.
 */
class StubServer {
  online = true;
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
    this.answer = { ids: initialIds, atMs: Date.now() - 60_000, rev: 1 };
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
      response: { ...this.response(), updatedAt: new Date(this.answer.atMs).toISOString() },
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
      status: 'in_progress',
      startedAt: new Date(Date.now() - 120_000).toISOString(),
      submittedAt: null,
      abandonedAt: null,
      expiresAt: isMock ? new Date(Date.now() + 3_600_000).toISOString() : null,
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
      if (body.answerUpdatedAtMs! > this.answer.atMs) {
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

    const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));

    const mount = async (attempt: ActiveAttemptDetailDTO) => {
      container = dom.doc.body.appendChild(dom.doc.createElement('div'));
      root = createRoot(container as unknown as HTMLElement);
      await act(async () => root!.render(React.createElement(Runner, { initialAttempt: attempt })));
      await settle();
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

    const WAITING = "You're offline. 1 answer is waiting on this device.";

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
      await click(container.findByTestId('review-submit-button'));
      await click(container.findByTestId('confirm-submit-button'));
      expect(container.findByTestId('pre-submit-flush-guard')?.textContent).toContain(
        'For question 1, your earlier answer counts.'
      );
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
          atMs: server.answer.atMs + 1_000,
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

    if (formKind === 'mock_exam') {
      it('lists the restored answer as unsaved when time runs out', async () => {
        await loseReplyThenRestoreOffline();
        server.saveMode = 'attempt_expired';
        await goOnline();
        expect(
          readAttemptExpiredUnsavedAnswers(LEARNER_ID, ATTEMPT_ID).map(
            (a) => a.selectedOptionIds ?? [a.selectedOptionId]
          )
        ).toEqual([original]);
      });
    }
  }
);
