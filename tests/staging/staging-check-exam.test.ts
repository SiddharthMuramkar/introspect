import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildPlan,
  planHash,
  RUN_MIX,
  TURN_KINDS,
} from '../../scripts/lib/staging-check/plan';
import {
  buildReport,
  compareReports,
  formatComparison,
  formatReport,
  type RunHeader,
  type TurnRow,
} from '../../scripts/lib/staging-check/report';
import { runStagingCheck, type CheckLearner, type ViewDriver } from '../../scripts/lib/staging-check/runner';
import { openViewBrowser } from '../../scripts/lib/staging-check/browser';
import { SecretScrubber } from '../../scripts/lib/preview-harness';
import { UnregisteredEvalSetError } from '../../scripts/lib/exam-cli';
import { UnknownExamCodeError } from '../../src/lib/content/exam-registry';

const BASE = 'deepseek-ai/DeepSeek-V4.1-Flash';

function makeRows(setting: 'off' | 'on'): TurnRow[] {
  return TURN_KINDS.flatMap((kind) =>
    Array.from({ length: RUN_MIX[kind] }, (_, i): TurnRow => {
      const isView = kind === 'show_another_way' || kind === 'drill';
      const ultra = setting === 'on' && kind !== 'lesson_chat';
      return {
        type: 'turn',
        id: `${kind}-${i}`,
        learner: 1,
        kind,
        turnId: `turn_${kind}_${i}`,
        answered: true,
        failure: null,
        firstWordMs: 900,
        wholeTurnMs: 3_500,
        viewOnScreenMs: isView ? (setting === 'on' ? 2_500 : 5_000) : null,
        modelId: ultra ? `${BASE}-ultra` : BASE,
        effort: kind === 'lesson_chat' ? 'none' : 'low',
        fitsSetting: true,
        inputTokens: 1_000,
        completionTokens: 100,
        cachedTokens: 500,
      };
    })
  );
}

describe('Staging check --exam support (#222)', () => {
  let tmpDir = '';

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-staging-exam-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps ccar-f default planHash byte-identical and supports prefixed + shared Lessons when >= 24 exist', () => {
    const defaultPlan = buildPlan(7);
    const explicitAfPlan = buildPlan(7, { exam: 'ccar-f' });
    expect(planHash(explicitAfPlan)).toBe(planHash(defaultPlan));

    // Build a synthetic 25-Lesson demo-f manifest with prefixed IDs + 1 Shared Lesson
    const syntheticLessons = [
      'topic-1-1-lesson-1',
      ...Array.from({ length: 24 }, (_, idx) => `demof-t-1-1-lesson-${idx + 1}`),
    ];
    const demoPlan = buildPlan(7, { exam: 'demo-f', lessons: syntheticLessons });
    const allTurns = demoPlan.flat();
    expect(allTurns).toHaveLength(188);
    const anotherWayLessons = allTurns
      .filter((t) => t.kind === 'show_another_way')
      .map((t) => t.lessonId!);
    expect(new Set(anotherWayLessons).size).toBe(24);
    expect(anotherWayLessons.some((id) => id.startsWith('demof-'))).toBe(true);
    const chatLessonIds = new Set(
      allTurns.filter((t) => t.kind === 'lesson_chat').map((t) => t.lessonId!)
    );
    expect(chatLessonIds.has('demof-lesson-own')).toBe(true);
    expect(chatLessonIds.has('topic-1-1-lesson-1')).toBe(true);
  });

  it('fails loudly for unknown exams, unregistered exams, 0 Lessons, or < 24 distinct Lessons', () => {
    expect(() => buildPlan(7, { exam: 'bogus' })).toThrow(UnknownExamCodeError);
    expect(() => buildPlan(7, { exam: 'ccdv-f' })).toThrow(UnregisteredEvalSetError);
    // Real demo-f fixture only has 3 Lessons (< 24)
    expect(() => buildPlan(7, { exam: 'demo-f' })).toThrow(/fewer than the 24 required/);
    expect(() => buildPlan(7, { exam: 'demo-f', lessons: [] })).toThrow(/No Lessons discovered/);
  });

  it('records exam on reports (defaulting legacy missing exam to ccar-f) and refuses cross-exam compareReports', () => {
    const legacyHeader: RunHeader = {
      type: 'run',
      setting: 'off',
      baseUrl: 'https://introspect-staging.vercel.app',
      planHash: 'same-hash',
      learners: [1, 2, 3, 4, 5, 6, 7],
      startedAt: '2026-12-28T10:00:00.000Z',
    };
    const afReport = buildReport(legacyHeader, [], makeRows('off'));
    expect(afReport.exam).toBe('ccar-f');
    expect(formatReport(afReport)).toContain('Exam `ccar-f`');

    const demoHeader: RunHeader = {
      ...legacyHeader,
      exam: 'demo-f',
      setting: 'on',
    };
    const demoReport = buildReport(demoHeader, [], makeRows('on'));
    expect(demoReport.exam).toBe('demo-f');
    expect(formatReport(demoReport)).toContain('Exam `demo-f`');

    expect(() => compareReports(afReport, demoReport)).toThrow(/different exams/i);

    const demoOff = buildReport({ ...legacyHeader, exam: 'demo-f', setting: 'off' }, [], makeRows('off'));
    const cmp = compareReports(demoOff, demoReport);
    expect(cmp.passed).toBe(true);
    expect(formatComparison(cmp)).toContain('Exam: `demo-f`');
  });

  it('refuses --resume across different Exams', async () => {
    const runFile = path.join(tmpDir, 'af.jsonl');
    const plan = [
      [
        {
          id: 'chat-1',
          kind: 'lesson_chat' as const,
          lessonId: 'topic-1-1-lesson-1',
          prompt: 'Hello',
        },
      ],
    ];
    fs.writeFileSync(
      runFile,
      `${JSON.stringify({
        type: 'run',
        exam: 'ccar-f',
        setting: 'off',
        baseUrl: 'http://127.0.0.1:3000',
        planHash: planHash(plan),
        learners: [1],
        startedAt: '2026-12-28T10:00:00.000Z',
      })}\n`
    );
    const learner: CheckLearner = {
      number: 1,
      auth: { label: 'l1', getAuthHeaders: async () => ({ authorization: 'Bearer tok' }) },
    };
    await expect(
      runStagingCheck({
        baseUrl: 'http://127.0.0.1:3000',
        exam: 'demo-f',
        setting: 'off',
        learners: [learner],
        plan,
        openBrowser: async (): Promise<ViewDriver> => ({
          runTurn: async () => {
            throw new Error('should not run');
          },
          close: async () => {},
        }),
        runFile,
        resume: true,
        scrubber: new SecretScrubber(),
        log: () => {},
      })
    ).rejects.toThrow(/belongs to exam "ccar-f", not "demo-f"/);
  });

  it('navigates show_another_way browser turns to /lessons/<lessonId>?exam=<code>', async () => {
    const visitedUrls: string[] = [];
    const fakePage = {
      goto: async (url: string) => {
        visitedUrls.push(url);
      },
      getByTestId: () => ({
        click: async () => {},
      }),
      evaluate: async () => null,
      waitForResponse: async () => ({
        body: async () =>
          Buffer.from(
            `data: ${JSON.stringify({ type: 'text-delta', delta: 'Hi' })}\n\n` +
              `data: ${JSON.stringify({ type: 'finish', finishReason: 'stop' })}\n\n`
          ),
        status: () => 200,
        headers: () => ({ 'content-type': 'text/event-stream' }),
        finished: async () => null,
      }),
      waitForFunction: async () => {},
    };
    const fakeContext = {
      newPage: async () => fakePage,
      close: async () => {},
    };
    const fakeBrowser = {
      newContext: async () => fakeContext,
    };

    const driver = await openViewBrowser({
      browser: fakeBrowser as never,
      baseUrl: 'http://127.0.0.1:3000',
      exam: 'demo-f',
      scrubber: new SecretScrubber(),
      signIn: async () => {},
    });
    await driver.runTurn({
      kind: 'show_another_way',
      lessonId: 'topic-1-1-lesson-1',
      beforePress: async () => {},
    });
    await driver.close();

    expect(visitedUrls).toEqual(['/lessons/topic-1-1-lesson-1?exam=demo-f']);
  });
});
