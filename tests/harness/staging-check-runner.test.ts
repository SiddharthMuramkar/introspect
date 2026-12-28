import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PreviewHttpClient, SecretScrubber, makeUserUiMessage } from '../../scripts/lib/preview-harness';
import { compareReports } from '../../scripts/lib/staging-check/report';
import {
  readRunFile,
  readTurnFacts,
  runStagingCheck,
  type CheckLearner,
  type StagingCheckOptions,
  type ViewDriver,
} from '../../scripts/lib/staging-check/runner';
import { startLocalPreviewServer, type LocalPreviewServerHandle } from './local-preview-server';

const TOKENS = Array.from({ length: 14 }, (_, i) => `local-learner-token-${i + 1}-secret`);

describe('Staging check runner against the local preview server (#157)', () => {
  let dir = '';
  let server: LocalPreviewServerHandle;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-staging-check-'));
  });
  afterEach(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const learners = (from: number, to: number): CheckLearner[] =>
    TOKENS.slice(from - 1, to).map((token, i) => ({
      number: from + i,
      auth: { label: `learner-${from + i}`, getAuthHeaders: async () => ({ authorization: `Bearer ${token}` }) },
    }));

  /** The local server has no pages, so the view turns go over HTTP. The e2e spec covers the browser. */
  const fakeDriver =
    (viewMs: number, seen?: string[]) =>
    async (learner: CheckLearner): Promise<ViewDriver> => {
      const client = new PreviewHttpClient({
        baseUrl: server.baseUrl,
        auth: learner.auth,
        scrubber: new SecretScrubber(),
      });
      return {
        async runTurn(turn) {
          await turn.beforePress();
          seen?.push(turn.kind === 'drill' ? turn.prompt : turn.lessonId);
          const sessionId =
            turn.kind === 'drill'
              ? turn.debriefSessionId
              : String((await client.getLessonSession({ lessonId: turn.lessonId })).data?.sessionId);
          const res = await client.streamTutorTurn({
            sessionId,
            messages: [makeUserUiMessage(turn.kind === 'drill' ? turn.prompt : 'Show me another way')],
            ...(turn.kind === 'show_another_way' ? { showAnotherWay: true } : {}),
          });
          return { ...readTurnFacts(res), viewOnScreenMs: viewMs };
        },
        close: async () => {},
      };
    };

  const options = (extra: Partial<StagingCheckOptions>): StagingCheckOptions => ({
    baseUrl: server.baseUrl,
    setting: 'off',
    learners: learners(1, 7),
    openBrowser: fakeDriver(5_000),
    runFile: path.join(dir, 'off.jsonl'),
    scrubber: new SecretScrubber(),
    log: () => {},
    ...extra,
  });

  it('runs both runs of 188 turns with the same questions and compares them', async () => {
    server = await startLocalPreviewServer({ extraLearnerTokens: TOKENS });
    const asked: string[] = [];
    const off = await runStagingCheck(options({ openBrowser: fakeDriver(5_000, asked) }));
    expect(server.getStats().tutorTurnsReceived).toBe(188);
    expect(server.getStats().tutorTurnsPerLearner).toHaveLength(7);
    expect(Math.max(...server.getStats().tutorTurnsPerLearner)).toBeLessThanOrEqual(30);
    expect(off.complete).toBe(true);
    expect(off.unanswered).toEqual([]);
    expect(off.kinds.lesson_chat).toMatchObject({ done: 120, policies: { 'base/none': 120 } });
    expect(off.kinds.lesson_chat.firstWordMs.count).toBe(120);

    server.faults.ultraEnabled = true;
    const askedOn: string[] = [];
    const on = await runStagingCheck(
      options({
        setting: 'on',
        learners: learners(8, 14),
        openBrowser: fakeDriver(3_000, askedOn),
        runFile: path.join(dir, 'on.jsonl'),
      })
    );
    expect(on.kinds.show_another_way.policies).toEqual({ 'ultra/low': 24 });
    expect(on.kinds.debrief.policies).toEqual({ 'ultra/low': 32 });
    expect(askedOn.sort()).toEqual(asked.sort());

    const comparison = compareReports(off, on);
    expect(comparison.sameMistakes).toBe(true);
    expect(comparison.passed).toBe(true);
  });

  it('keeps questions, answers, replies and secrets out of the run file, which only the owner can read', async () => {
    server = await startLocalPreviewServer({ extraLearnerTokens: TOKENS });
    const { runFile } = options({});
    await runStagingCheck(options({}));
    const text = fs.readFileSync(runFile, 'utf8');
    expect(fs.statSync(runFile).mode & 0o777).toBe(0o600);
    expect(text).not.toMatch(/refund|PreToolUse|Question|secret|opt_[a-d]|item_/i);
  });

  it('stops at the first turn that shows the other state of the setting', async () => {
    server = await startLocalPreviewServer({ extraLearnerTokens: TOKENS, ultraEnabled: true });
    await expect(runStagingCheck(options({ setting: 'off' }))).rejects.toThrow(/ran with Ultra on/);
    expect(server.getStats().tutorTurnsReceived).toBeLessThan(60);
  });

  it('records a failed turn and goes on, and resumes a stopped run without asking again', async () => {
    server = await startLocalPreviewServer({ extraLearnerTokens: TOKENS });
    let calls = 0;
    const flaky = async (learner: CheckLearner): Promise<ViewDriver> => {
      const real = await fakeDriver(5_000)(learner);
      return {
        ...real,
        runTurn: async (turn) => {
          calls += 1;
          if (calls === 2) throw new Error('page crashed with Bearer abc');
          return real.runTurn(turn);
        },
      };
    };
    const first = await runStagingCheck(options({ openBrowser: flaky }));
    expect(first.unanswered).toHaveLength(1);
    expect(first.unanswered[0].failure).toBe('browser_error');

    const file = options({}).runFile;
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    fs.writeFileSync(file, `${lines.slice(0, -10).join('\n')}\n`);
    const before = server.getStats().tutorTurnsReceived;
    await expect(runStagingCheck(options({}))).rejects.toThrow(/--resume/);
    const resumed = await runStagingCheck(options({ resume: true }));
    expect(server.getStats().tutorTurnsReceived - before).toBe(10);
    expect(resumed.complete).toBe(true);
    await expect(
      runStagingCheck(options({ resume: true, learners: learners(8, 14) }))
    ).rejects.toThrow(/other Learners/);
  });

  it('waits for the shared pacer before every message, in the browser too', async () => {
    server = await startLocalPreviewServer({ extraLearnerTokens: TOKENS });
    let waits = 0;
    await runStagingCheck(
      options({ createPacer: () => ({ waitForStart: async () => void (waits += 1) }) as never })
    );
    expect(waits).toBe(188);
  });

  it('fails fast and marks fitsSetting false when lesson_chat reports effort low without opening a view', async () => {
    server = await startLocalPreviewServer({
      extraLearnerTokens: TOKENS,
      ultraEnabled: true,
      lessonChatPolicyAsShowAnotherWay: true,
    });
    const runFile = path.join(dir, 'misrouted-chat.jsonl');
    await expect(
      runStagingCheck(
        options({
          setting: 'on',
          runFile,
          learners: learners(1, 1),
          plan: [
            [
              {
                id: 'chat-1',
                kind: 'lesson_chat',
                lessonId: 'topic-1-3-lesson-3',
                prompt: 'Plain question without any view.',
              },
              {
                id: 'chat-2',
                kind: 'lesson_chat',
                lessonId: 'topic-1-3-lesson-3',
                prompt: 'Second plain question that should not run after fail-fast.',
              },
            ],
          ],
        })
      )
    ).rejects.toThrow(/chat-1.*does not fit Ultra on/);
    const saved = readRunFile(runFile);
    expect(saved.turns).toHaveLength(1);
    expect(saved.turns[0]).toMatchObject({ id: 'chat-1', effort: 'low', fitsSetting: false });
    expect('openedView' in saved.turns[0]).toBe(false);

    // Same regression with Ultra off (base/low without opening a view) must also fail fast.
    server.faults.ultraEnabled = false;
    const offRunFile = path.join(dir, 'misrouted-chat-off.jsonl');
    await expect(
      runStagingCheck(
        options({
          setting: 'off',
          runFile: offRunFile,
          learners: learners(2, 2),
          plan: [
            [
              {
                id: 'chat-off-1',
                kind: 'lesson_chat',
                lessonId: 'topic-1-3-lesson-3',
                prompt: 'Plain question without any view.',
              },
            ],
          ],
        })
      )
    ).rejects.toThrow(/chat-off-1.*does not fit Ultra off/);
    const savedOff = readRunFile(offRunFile);
    expect(savedOff.turns).toHaveLength(1);
    expect(savedOff.turns[0]).toMatchObject({ id: 'chat-off-1', effort: 'low', fitsSetting: false });
  });

  it('accepts a lesson_chat turn on low/Ultra when it genuinely opened a view, and still rejects wrong Ultra setting', async () => {
    server = await startLocalPreviewServer({
      extraLearnerTokens: TOKENS,
      ultraEnabled: true,
      lessonChatPolicyAsShowAnotherWay: true,
    });
    const okReport = await runStagingCheck(
      options({
        setting: 'on',
        runFile: path.join(dir, 'handoff-on.jsonl'),
        learners: learners(1, 1),
        plan: [
          [
            {
              id: 'chat-view-1',
              kind: 'lesson_chat',
              lessonId: 'topic-1-3-lesson-3',
              prompt: 'open ArchitectureDiagram for hooks',
            },
          ],
        ],
      })
    );
    expect(okReport.wrongPolicy).toEqual([]);
    expect(okReport.kinds.lesson_chat.policies).toEqual({ 'ultra/low': 1 });

    await expect(
      runStagingCheck(
        options({
          setting: 'off',
          runFile: path.join(dir, 'handoff-mismatch.jsonl'),
          learners: learners(2, 2),
          plan: [
            [
              {
                id: 'chat-view-2',
                kind: 'lesson_chat',
                lessonId: 'topic-1-3-lesson-3',
                prompt: 'open ArchitectureDiagram for hooks',
              },
            ],
          ],
        })
      )
    ).rejects.toThrow(/ran with Ultra on/);
  });
});
