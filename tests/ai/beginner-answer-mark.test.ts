import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hasMark } from '../../scripts/beginner/answer-mark';
import { runGraderCli } from '../../scripts/beginner/grade-cli';
import { installStandIn, writeRun } from '../helpers/beginner-run';

let root: string;
let standIn: ReturnType<typeof installStandIn>;
let printed: string[];
const realPath = process.env.PATH;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'answer-marks-'));
  standIn = installStandIn();
  process.env.PATH = `${standIn.dir}:${realPath}`;
  printed = [];
});
afterEach(() => {
  process.env.PATH = realPath;
  for (const dir of [root, standIn.dir]) rmSync(dir, { recursive: true, force: true });
});

const cli = (...args: string[]) =>
  runGraderCli([...args, '--runs-dir', root, '--baseline', path.join(root, 'baseline.json')], {
    log: (line) => printed.push(line),
    retryDelayMs: 0,
    standIn: true,
  });
const results = () =>
  Object.fromEntries(
    readFileSync(path.join(root, 'r1', 'answer-marks.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .map((line) => [line.itemId, line.answer])
  );

describe('a mark on the sentence that answers', () => {
  const answer = 'Use `--max-turns` to stop it.';
  it.each([
    ['before the full stop', 'Yes. Use `--max-turns` to stop it [1]. Then rest.', true],
    ['after the full stop', 'Yes. Use `--max-turns` to stop it. [1] Then rest.', true],
    ['inside the sentence', 'Yes. Use `--max-turns` [1] to stop it. Then rest.', true],
    ['on the sentence before', 'Yes [1]. Use `--max-turns` to stop it. Then rest.', false],
    ['on the sentence after', 'Yes. Use `--max-turns` to stop it. Then rest [1].', false],
    ['only in code', 'Yes. Use `--max-turns` to stop it. `items[1]`', false],
    ['nowhere, because the sentence is not there', 'Something else [1].', null],
  ])('knows a mark %s', (_name, reply, expected) => {
    expect(hasMark(reply, answer)).toBe(expected);
  });

  it('asks about each reply without showing its marks, and leaves the other grades alone', async () => {
    writeRun(root, 'r1', {
      only: ['d1-01', 'd1-02', 'd1-03', 'd1-04', 'view-d1-01'],
      edit: (item) => {
        if (item.itemId === 'd1-02') item.reply = 'A good answer about topic-d1-02. More on this [1].';
        if (item.itemId === 'd1-03') item.reply = 'A good answer about topic-d1-03.';
        if (item.itemId === 'd1-04') item.reply = 'I like this question [1].';
      },
    });
    expect(await cli('--answer-marks', 'r1')).toBe(0);
    expect(results()).toEqual({
      'd1-01': 'marked',
      'd1-02': 'not_marked',
      'd1-03': 'not_marked',
      'd1-04': 'no_answer',
    });
    // No call for the reply without a mark, and none for the new view.
    expect(standIn.gradingCalls()).toHaveLength(3);
    for (const call of standIn.gradingCalls()) expect(call.prompt).not.toContain('[1]');
    expect(existsSync(path.join(root, 'r1', 'grades.jsonl'))).toBe(false);

    await cli('--answer-marks', 'r1');
    expect(standIn.gradingCalls()).toHaveLength(3);

    await cli('--report', 'r1');
    expect(readFileSync(path.join(root, 'r1', 'report.md'), 'utf8')).toContain(
      'has a source mark in 1 of 4 replies to a question'
    );
  });

  it('records nothing when the grader names a sentence that is not there', async () => {
    writeRun(root, 'r1', { only: ['d1-01'] });
    standIn.setPlan({ answerSentence: 'These words are not in the reply.' });
    expect(await cli('--answer-marks', 'r1')).toBe(1);
    expect(existsSync(path.join(root, 'r1', 'answer-marks.jsonl'))).toBe(false);
  });
});
