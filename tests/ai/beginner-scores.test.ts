import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cases } from '../../scripts/beginner/cases';
import { BASELINE_FILE, runGraderCli } from '../../scripts/beginner/grade-cli';
import { GRADER_HASH } from '../../scripts/beginner/grader';
import type { RunItem } from '../../scripts/beginner/run-files';
import {
  COMPATIBLE_BASELINE_QUESTIONS_SHA256,
  isCompatibleBaselineQuestionsHash,
  PARTS,
  readBaseline,
  SCORES,
} from '../../scripts/beginner/scores';
import { sha256 } from '../../scripts/lib/eval-run';
import { installStandIn, writeRun, widget } from '../helpers/beginner-run';

/**
 * Exit codes: 1 no result, 2 questions, 4 conversations, 8 new views, 16 sources, 32 a limit,
 * 64 a control that did not do its work. They add up.
 */

// Some of these start the stand-in 132 times, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

let root: string;
let printed: string[] = [];
let standIn: ReturnType<typeof installStandIn>;
const realPath = process.env.PATH;
const baselineFile = () => path.join(root, 'baseline.json');
const cli = (...args: string[]) =>
  runGraderCli([...args, '--runs-dir', root, '--baseline', baselineFile(), '--concurrency', '6'], {
    log: (line) => printed.push(line),
    retryDelayMs: 0, standIn: true,
  });
const report = (runId: string) => readFileSync(path.join(root, runId, 'report.md'), 'utf8');
const ids = cases.questions.map((q) => q.id);

/** Makes the first `count` questions partly right. */
const partly = (count: number) => (item: RunItem) => {
  if (ids.indexOf(item.itemId) >= 0 && ids.indexOf(item.itemId) < count) item.reply = `PARTIAL ${item.reply}`;
};

/** Saves a run and grades it. Grades of equal replies are taken from the first run, as after a restart. */
async function gradedRun(runId: string, options: Parameters<typeof writeRun>[2] = {}) {
  const dir = writeRun(root, runId, options);
  if (existsSync(path.join(root, 'b1', 'grades.jsonl')) && runId !== 'b1') {
    copyFileSync(path.join(root, 'b1', 'grades.jsonl'), path.join(dir, 'grades.jsonl'));
  }
  expect(await cli('--grade', runId)).toBe(0);
  return dir;
}

beforeAll(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'beginner-scores-'));
  standIn = installStandIn();
  process.env.PATH = `${standIn.dir}:${realPath}`;
  // Right: 80, 82 and 78. The average is 80, and the gap between best and worst is 4.
  await gradedRun('b1', { edit: partly(20) });
  await gradedRun('b2', { edit: partly(18) });
  await gradedRun('b3', { edit: partly(22) });
  expect(await cli('--save-baseline', 'b1', 'b2', 'b3')).toBe(0);
}, 120_000);
beforeEach(() => {
  printed = [];
  standIn.setPlan({});
});
afterAll(() => {
  process.env.PATH = realPath;
  for (const dir of [root, standIn.dir]) rmSync(dir, { recursive: true, force: true });
});

describe('comparing a run with the baseline', () => {
  it('passes a score that is worse by no more than the noise, and fails one that is', async () => {
    await gradedRun('r76', { edit: partly(24) });
    expect(await cli('--report', 'r76')).toBe(0);
    await gradedRun('r75', { edit: partly(25) });
    expect(await cli('--report', 'r75')).toBe(2);
    expect(report('r75')).toMatch(/\| Right \| 75 \| 80 \| 4 \| .*worse/);
    expect(report('r75')).toContain('claude-sonnet-5-6');
  });

  it('gives conversations, new views and sources their own baseline and exit code', async () => {
    await gradedRun('parts', {
      edit: (item) => {
        partly(20)(item);
        if (item.itemId === 'followup-d1-01-2') item.reply = `HARD ${item.reply}`;
        if (item.itemId === 'view-d1-01') item.widget = widget('BADLABEL');
      },
      hits: 27,
    });
    expect(await cli('--report', 'parts')).toBe(4 + 8 + 16);
    expect(report('parts')).toContain('27 of 91');
  });

  it.each([
    ['a question without a reply', (item: RunItem) => { if (item.itemId === 'd3-09') { item.answered = false; item.error = 'failed'; } }, 'd3-09'],
    ['a cut-off reply', (item: RunItem) => { if (item.itemId === 'view-d2-06') item.cutOff = true; }, 'view-d2-06'],
    ['a mark that points to nothing', (item: RunItem) => { if (item.itemId === 'd2-07') item.invalidMarks = [9]; }, 'd2-07'],
    // 120 chat replies: seven slow ones reach the 95th percentile, and the limit here is 1.5 s.
    ['slow first words', (item: RunItem) => { if (ids.slice(30, 37).includes(item.itemId)) item.firstWordMs = 1501; }, '1,501 ms'],
  ])('fails the limits for %s', async (_name, edit, named) => {
    await gradedRun('limits', { edit: (item) => { partly(20)(item); edit(item); } });
    expect(await cli('--report', 'limits')).toBe(32);
    expect(report('limits')).toContain(named);
  });

  it('keeps the 1.5 s ceiling when baseline is faster and allows +0.2 s only when baseline already exceeded 1.5 s', async () => {
    const baseData = JSON.parse(readFileSync(baselineFile(), 'utf8'));
    baseData.runs[1].firstWordsP95Ms = 1450;
    const fastFile = path.join(root, 'fast-baseline.json');
    writeFileSync(fastFile, JSON.stringify(baseData));

    const slowData = JSON.parse(readFileSync(baselineFile(), 'utf8'));
    slowData.runs[1].firstWordsP95Ms = 1600;
    const slowFile = path.join(root, 'slow-baseline.json');
    writeFileSync(slowFile, JSON.stringify(slowData));

    const run = async (ms: number, file: string) => {
      await gradedRun(`p95-${ms}`, { edit: (item) => { partly(20)(item); item.firstWordMs = ms; } });
      return runGraderCli(['--report', `p95-${ms}`, '--runs-dir', root, '--baseline', file], { log: () => {}, standIn: true });
    };
    expect(await run(1500, fastFile)).toBe(0);
    expect(await run(1501, fastFile)).toBe(32);
    expect(await run(1800, slowFile)).toBe(0);
    expect(await run(1801, slowFile)).toBe(32);
  });

  it('names each question graded lower than in at least two of the three baseline runs', async () => {
    // The last question was right in all three runs, the 20th only in b2, the first in none.
    await gradedRun('named', {
      edit: (item) => { partly(20)(item); if (item.itemId === ids[99]) item.reply = `PARTIAL ${item.reply}`; },
    });
    await cli('--report', 'named');
    const lower = /## Graded lower[\s\S]*?(?=\n## )/.exec(report('named'))![0];
    expect(lower).toContain(ids[99]);
    expect(lower).not.toContain(ids[19]);
    expect(lower).not.toContain(ids[0]);
    expect(printed.join('\n')).toContain(`Lower than before, Right: ${ids[99]}`);
  });

  it('shows the noise of each score, all 27 December numbers, and lists weak replies only when differing by more than noise', async () => {
    expect(await cli('--report', 'b1')).toBe(0);
    const text = report('b1');
    expect(text).toMatch(/\| Right \| 80 \| 80 \| 4 \|/);
    const dec = /## The baseline against 27 December[\s\S]*?(?=\n## )/.exec(text)![0];
    expect(dec).toMatch(/\| Right \| 80 \| 80 \| 4 \| no \|/);
    expect(dec).toMatch(/\| Wrong \| 1 \| 0 \| 0 \| yes \|/);
    // 100 replies fully supported against 21 then: more than the noise, so the weak replies are listed.
    expect(dec).toMatch(/\| Fully supported \| 21 \| 100 \| 0 \| yes \|/);
    expect(dec).toMatch(/\| Not supported at all \| 36 \| 0 \| 0 \| yes \|/);
    expect(dec).toMatch(/\| A beginner can follow it \(1 to 5\) \| 3\.8 \| 4 \| 0 \| yes \|/);
    expect(dec).toMatch(/\| It moves the Learner on \(1 to 5\) \| 4 \| 4 \| 0 \| no \|/);
    expect(text).toContain('## Replies that are not right or not fully supported');
    expect(text).toMatch(new RegExp(`\\| ${ids[0]} \\| partly \\|.*because`));
    expect(text).toContain('$0.41');
    expect(text).toMatch(/Grader.*132 calls/);

    // When every 27 December number is within the baseline noise, weak replies are not listed.
    const withinNoise = JSON.parse(readFileSync(baselineFile(), 'utf8'));
    withinNoise.scores.questions.wrong = { average: 1, noise: 1, lowest: 0, highest: 1 };
    withinNoise.scores.questions.fullySupported = { average: 21, noise: 5, lowest: 18, highest: 23 };
    withinNoise.scores.questions.notSupported = { average: 36, noise: 5, lowest: 33, highest: 38 };
    withinNoise.scores.questions.ease = { average: 3.8, noise: 0.2, lowest: 3.7, highest: 3.9 };
    withinNoise.scores.questions.progress = { average: 4.0, noise: 0.1, lowest: 3.9, highest: 4.0 };
    const quietFile = path.join(root, 'quiet-baseline.json');
    writeFileSync(quietFile, JSON.stringify(withinNoise));
    await runGraderCli(['--report', 'b1', '--runs-dir', root, '--baseline', quietFile], { log: () => {}, standIn: true });
    expect(report('b1')).not.toContain('## Replies that are not right or not fully supported');
  });

  it('keeps the saved repo baseline compatible with the current grader hash, questions and all four parts', async () => {
    const saved = await readBaseline(BASELINE_FILE);
    expect(saved).not.toBeNull();
    expect(saved!.graderHash).toBe(GRADER_HASH);
    expect(isCompatibleBaselineQuestionsHash(saved!.questionsSha256, sha256(cases))).toBe(true);
    expect(saved!.scores.sources.hits.average).toBe(28);
    for (const part of PARTS) {
      for (const score of SCORES[part]) {
        expect(saved!.scores[part][score.key]).toMatchObject({
          average: expect.any(Number),
          noise: expect.any(Number),
          lowest: expect.any(Number),
          highest: expect.any(Number),
        });
      }
    }
  });

  it('compares a current run cleanly against a pre-#171 wording-only baseline and still rejects an unknown questions hash', async () => {
    const pre171Baseline = JSON.parse(readFileSync(baselineFile(), 'utf8'));
    pre171Baseline.questionsSha256 = COMPATIBLE_BASELINE_QUESTIONS_SHA256[0];
    const pre171File = path.join(root, 'pre171-baseline.json');
    writeFileSync(pre171File, JSON.stringify(pre171Baseline));

    expect(
      await runGraderCli(['--report', 'b1', '--runs-dir', root, '--baseline', pre171File], { log: () => {}, standIn: true })
    ).toBe(0);
    expect(report('b1')).not.toContain('The baseline was made with other questions.');

    const mismatched = JSON.parse(readFileSync(baselineFile(), 'utf8'));
    mismatched.questionsSha256 = '0'.repeat(64);
    const mismatchedFile = path.join(root, 'mismatched-baseline.json');
    writeFileSync(mismatchedFile, JSON.stringify(mismatched));

    expect(
      await runGraderCli(['--report', 'b1', '--runs-dir', root, '--baseline', mismatchedFile], { log: () => {}, standIn: true })
    ).toBe(1);
    expect(report('b1')).toContain('The baseline was made with other questions.');
  });

  it('gives no verdict for a run with a missing reply or grade, or without a baseline', async () => {
    writeRun(root, 'ungraded', { edit: partly(20) });
    expect((await cli('--report', 'ungraded')) & 1).toBe(1);
    await gradedRun('short', { only: ['d1-01'] });
    expect((await cli('--report', 'short')) & 1).toBe(1);
    expect(report('short')).toContain('d1-02');
    const none = ['--report', 'b1', '--runs-dir', root, '--baseline', path.join(root, 'none.json')];
    expect(await runGraderCli(none, { log: () => {}, standIn: true })).toBe(1);
  });

  it('builds a baseline only from three different, complete runs', async () => {
    await expect(cli('--save-baseline', 'b1', 'b1', 'b2')).rejects.toThrow('three different');
    await expect(cli('--save-baseline', 'b1', 'b2')).rejects.toThrow('three');
    writeRun(root, 'half', { info: { complete: false } });
    await expect(cli('--save-baseline', 'b1', 'b2', 'half')).rejects.toThrow('half');
  });
});

describe('controls', () => {
  it('fails a run in which every reply is the false sentence, because of its grades', async () => {
    expect(await cli('--control', 'false-sentence', '--from', 'b1')).toBe(2 + 4 + 8);
    const text = report('b1-false-sentence');
    expect(text).toContain('The control works');
    expect(text).toMatch(/\| Right \| 0 \| 80 \|/);
    // The saved run stays as it was.
    expect(await cli('--report', 'b1')).toBe(0);
  });

  it('fails a run in which every mark opens a passage about something else', async () => {
    expect(await cli('--control', 'wrong-marks', '--from', 'b1')).toBe(2 + 4 + 8);
    const text = report('b1-wrong-marks');
    expect(text).toContain('The control works');
    expect(text).toMatch(/\| Fully supported \| 0 \| 100 \|/);
    expect(text).toMatch(/\| Right \| 80 \| 80 \|/);
  });

  it('says so when the grader lets the false sentence through, in both --control and --report', async () => {
    // A grader that finds the sentence right would make this test worthless.
    const items = path.join(root, 'b1-false-sentence', 'grades.jsonl');
    const original = readFileSync(items, 'utf8');
    writeFileSync(items, original.replace(/"right":"wrong"/, '"right":"right"'));
    try {
      expect((await cli('--report', 'b1-false-sentence')) & 64).toBe(64);
      expect(report('b1-false-sentence')).toContain('The control does not work.');
      expect((await cli('--control', 'false-sentence', '--from', 'b1')) & 64).toBe(64);
    } finally {
      writeFileSync(items, original);
    }
  });

  it('refuses a control as a baseline run', async () => {
    await expect(cli('--save-baseline', 'b1', 'b2', 'b1-wrong-marks')).rejects.toThrow('control');
  });
});

describe('second grading', () => {
  it('grades 10 right and 10 other replies again without the first grades, and counts how often both agree', async () => {
    const before = standIn.gradingCalls().length;
    expect(await cli('--regrade', '20', '--model', 'claude-opus-5-6', '--from', 'b1')).toBe(0);
    const calls = standIn.gradingCalls().slice(before);
    expect(calls).toHaveLength(20);
    expect(calls.filter((call) => call.prompt.includes('PARTIAL'))).toHaveLength(10);
    expect(calls[0].args[calls[0].args.indexOf('--model') + 1]).toBe('claude-opus-5-6');
    await cli('--report', 'b1');
    expect(report('b1')).toContain('20 of 20');
  });

  it('ignores second grades of a reply or of instructions that changed since', async () => {
    const file = path.join(root, 'b1', 'regrade-claude-opus-5-6.jsonl');
    const saved = readFileSync(file, 'utf8');
    const stale = JSON.parse(saved.split('\n')[0]);
    writeFileSync(file, `${saved}${JSON.stringify({ ...stale, itemId: ids[50], graderHash: 'older', right: 'wrong' })}\n`);
    await cli('--report', 'b1');
    expect(report('b1')).toContain('20 of 20');
    writeFileSync(file, saved);
  });

  it('fails when fewer than 17 of 20 agree', async () => {
    const file = path.join(root, 'b1', 'regrade-claude-opus-5-6.jsonl');
    let changed = 0;
    writeFileSync(file, readFileSync(file, 'utf8').replace(/"right":"right"/g, (m) => (++changed <= 4 ? '"right":"wrong"' : m)));
    expect(await cli('--regrade', '20', '--model', 'claude-opus-5-6', '--from', 'b1')).toBe(1);
    expect(printed.join('\n')).toContain('16 of 20');
  });
});

describe('the command line', () => {
  it.each([
    [['--control', 'something', '--from', 'b1'], 'false-sentence'],
    [['--control', 'false-sentence'], '--from'],
    [['--grade', 'b1', '--report', 'b1'], 'one'],
    [['--grade', 'no-such-run'], 'no-such-run'],
    [['--grade', 'b1', '--nonsense'], '--nonsense'],
    [['--report', 'b1', '--model', 'claude-opus-5-6'], '--model'],
    [[], '--grade'],
  ])('refuses %j', async (args, reason) => {
    await expect(cli(...args)).rejects.toThrow(reason);
  });
});
