import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runGraderCli } from '../../scripts/beginner/grade-cli';
import { installStandIn, widget, writeRun } from '../helpers/beginner-run';

let root: string;
let standIn: ReturnType<typeof installStandIn>;
let printed: string[];
const realPath = process.env.PATH;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'beginner-runs-'));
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
    retryDelayMs: 0, standIn: true,
  });
const grades = (runId: string): Record<string, Record<string, unknown>> =>
  Object.fromEntries(
    readFileSync(path.join(root, runId, 'grades.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line)).map((grade) => [grade.itemId, grade])
  );

describe('grading a saved run', () => {
  it('sends each reply to Claude in its own call and saves the four grades', async () => {
    writeRun(root, 'r1', {
      only: ['d1-01', 'd1-02', 'd1-03'],
      edit: (item) => {
        if (item.itemId === 'd1-02') item.reply = 'PARTIAL topic-d1-02 [1]. topic-d1-02 again [2].';
        if (item.itemId === 'd1-02') item.sources[2] = { ...item.sources[1], fullText: 'Something else.' };
        if (item.itemId === 'd1-03') item.reply = 'This is FALSE for topic-d1-03.';
      },
    });
    expect(await cli('--grade', 'r1')).toBe(0);
    expect(standIn.gradingCalls()).toHaveLength(3);
    expect(grades('r1')).toMatchObject({
      'd1-01': { graderModel: 'claude-sonnet-5-6', right: 'right', objection: '', support: 'fully', ease: 4, progress: 4 },
      'd1-02': { right: 'partly', support: 'partly', missingFacts: [1, 2, 3] },
      'd1-03': { right: 'wrong', objection: 'FALSE', support: 'no_mark' },
    });
    expect(grades('r1')['d1-01'].usage).toMatchObject({ calls: 1, inputTokens: 10, outputTokens: 20, listPriceUsd: 0.01 });
  });

  it('does not hold loose wording against a reply', async () => {
    writeRun(root, 'r1', { only: ['d1-01'], edit: (item) => { item.reply = `LOOSE ${item.reply}`; } });
    expect(await cli('--grade', 'r1')).toBe(0);
    expect(grades('r1')['d1-01']).toMatchObject({ right: 'right', objection: '' });
  });

  it('shows the grader the Step, the facts and the whole passage, and nothing about the run', async () => {
    writeRun(root, 'secret-run-name', { only: ['d1-01'], info: { git: { commit: 'abc1234def', dirty: false, trees: { src: 's', content: 'c' } }, namespace: 'secret-namespace' } });
    process.env.SECRET_PROVIDER_KEY = 'do-not-pass-on';
    try {
      await cli('--grade', 'secret-run-name');
    } finally {
      delete process.env.SECRET_PROVIDER_KEY;
    }
    const [call] = standIn.gradingCalls();
    expect(call.prompt).toContain('An agent is a loop');
    expect(call.prompt).toContain('the database password stays in their app');
    expect(call.prompt).toContain('It states the fact of topic-d1-01.');
    const shown = call.prompt + call.args.join(' ') + call.cwd;
    for (const hidden of ['secret-run-name', 'abc1234def', 'secret-namespace', 'beginner-runs-']) {
      expect(shown).not.toContain(hidden);
    }
    expect(call.args).toEqual(expect.arrayContaining(['--safe-mode', '--strict-mcp-config', '--no-session-persistence']));
    expect(call.args[call.args.indexOf('--tools') + 1]).toBe('');
    expect(call.files).toEqual([]);
    expect(call.env).not.toContain('SECRET_PROVIDER_KEY');
    expect(call.env.filter((name) => name.startsWith('CLAUDE'))).toEqual([]);
  });

  it('grades several replies at the same time, and only the missing ones after a stop', async () => {
    standIn.setPlan({ barrier: 4 });
    const dir = writeRun(root, 'r1', { only: ['d1-01', 'd1-02', 'd1-03', 'd1-04'] });
    expect(await cli('--grade', 'r1')).toBe(0);
    const calls = standIn.gradingCalls();
    expect(Math.max(...calls.map((call) => call.start))).toBeLessThan(Math.min(...calls.map((call) => call.end)));

    // A process that is killed can leave half a line behind.
    standIn.setPlan({});
    const lines = readFileSync(path.join(dir, 'grades.jsonl'), 'utf8').trim().split('\n');
    const lost = JSON.parse(lines[3]).itemId;
    writeFileSync(path.join(dir, 'grades.jsonl'), `${lines.slice(0, 3).join('\n')}\n${lines[3].slice(0, 40)}`);
    expect(await cli('--grade', 'r1')).toBe(0);
    expect(standIn.gradingCalls()).toHaveLength(5);
    expect(standIn.gradingCalls()[4].prompt).toContain(`topic-${lost}`);
    expect(Object.keys(grades('r1'))).toHaveLength(4);
  });

  it('grades a reply again when its text changed', async () => {
    const dir = writeRun(root, 'r1', { only: ['d1-01'] });
    await cli('--grade', 'r1');
    const items = readFileSync(path.join(dir, 'items.jsonl'), 'utf8');
    writeFileSync(path.join(dir, 'items.jsonl'), items.replace('A good answer', 'A FALSE answer'));
    expect(await cli('--grade', 'r1')).toBe(0);
    expect(grades('r1')['d1-01'].right).toBe('wrong');
  });

  it('tries again after a broken answer or invented words, and records a reply it could not grade', async () => {
    writeRun(root, 'r1', { only: ['d1-01', 'd1-02', 'd1-03'] });
    standIn.setPlan({ fail: {
      'topic-d1-01': { kind: 'broken', times: 1 },
      'topic-d1-02': { kind: 'quote', times: 2 },
      'topic-d1-03': { kind: 'broken', times: 99 },
    } });
    expect(await cli('--grade', 'r1')).toBe(1);
    expect(grades('r1')).toMatchObject({
      'd1-01': { right: 'right', usage: { calls: 2 } },
      'd1-02': { right: 'right', usage: { calls: 3 } },
      'd1-03': { failed: true },
    });
    standIn.setPlan({});
    expect(await cli('--grade', 'r1')).toBe(0);
    expect(grades('r1')['d1-03']).toMatchObject({ failed: false, right: 'right' });
  });

  it('stops when the Claude plan has no usage left, and blames no reply for it', async () => {
    writeRun(root, 'r1');
    standIn.setPlan({ fail: { topic: { kind: 'limit', times: 999 } } });
    expect(await cli('--grade', 'r1')).toBe(1);
    expect(standIn.gradingCalls().length).toBeLessThan(10);
    expect(printed.join('\n')).toContain('usage limit');
    expect(existsSync(path.join(root, 'r1', 'grades.jsonl'))).toBe(false);
  });

  it('accepts no grade from another model than the one it asked for', async () => {
    writeRun(root, 'r1', { only: ['d1-01'] });
    standIn.setPlan({ model: 'claude-other-1' });
    expect(await cli('--grade', 'r1')).toBe(1);
    expect(printed.join('\n')).toContain('claude-other-1');
    expect(existsSync(path.join(root, 'r1', 'grades.jsonl'))).toBe(false);
  });

  it.each([
    ['is missing', () => { process.env.PATH = '/missing'; }, 'Claude Code is required'],
    ['is not signed in', () => standIn.setPlan({ loggedIn: false }), 'not signed in'],
  ])('stops before the first reply when Claude Code %s', async (_name, breakIt, reason) => {
    writeRun(root, 'r1', { only: ['d1-01'] });
    breakIt();
    await expect(cli('--grade', 'r1')).rejects.toThrow(reason);
    expect(standIn.gradingCalls()).toHaveLength(0);
  });

  it('gives the lowest grades to a missing reply, and counts a mark without a source as unsupported', async () => {
    writeRun(root, 'r1', {
      only: ['d1-01', 'd1-02', 'd1-03'],
      edit: (item) => {
        if (item.itemId === 'd1-01') Object.assign(item, { reply: '', answered: false, marks: [], sources: {}, error: 'failed' });
        if (item.itemId === 'd1-02') Object.assign(item, { reply: 'Only topic-d1-02 [7].', marks: [7], sources: {}, invalidMarks: [7] });
        if (item.itemId === 'd1-03') item.reply = 'topic-d1-03: use `items[4]` here [1].';
      },
    });
    expect(await cli('--grade', 'r1')).toBe(0);
    expect(grades('r1')).toMatchObject({
      'd1-01': { graderModel: 'none', right: 'wrong', support: 'no_mark', ease: 1, progress: 1 },
      'd1-02': { support: 'none' },
      'd1-03': { support: 'fully', marks: [{ mark: 1, fits: 'fully' }] },
    });
    expect(standIn.gradingCalls()).toHaveLength(2);
  });

  it('grades the second message of a conversation by its own facts, with the first one in view', async () => {
    writeRun(root, 'r1', { only: ['followup-d1-01-1', 'followup-d1-01-2'] });
    expect(await cli('--grade', 'r1')).toBe(0);
    const second = standIn.gradingCalls().find((call) => call.prompt.includes('<earlier-reply-'))!;
    expect(second.prompt).toContain('Set is_error to true');
    expect(second.prompt).toContain('where i put the db password for him');
    expect(second.prompt).not.toContain('Claude executes the tool itself');
  });

  it('also grades the widget of a new view, without facts for a question nobody asked', async () => {
    writeRun(root, 'r1', {
      only: ['view-d1-01', 'view-d1-04'],
      edit: (item) => { if (item.itemId === 'view-d1-04') item.widget = widget('BADLABEL'); },
    });
    expect(await cli('--grade', 'r1')).toBe(0);
    expect(grades('r1')).toMatchObject({
      'view-d1-01': { aboutStep: true, labelsTrue: true },
      'view-d1-04': { aboutStep: true, labelsTrue: false },
    });
    expect(standIn.gradingCalls()[0].prompt).not.toContain('<facts-');
  });

  it('grades no widget when "Show me another way" brought none', async () => {
    writeRun(root, 'r1', {
      only: ['view-d1-01'],
      edit: (item) => { item.widget = { newView: null, surfaces: [], fallback: { reason: 'made up' } }; },
    });
    expect(await cli('--grade', 'r1')).toBe(0);
    expect(grades('r1')['view-d1-01']).toMatchObject({ right: 'right', aboutStep: false, labelsTrue: false });
    expect(standIn.gradingCalls()[0].prompt).not.toContain('<widget-');
  });

  it('gives no grade when the passage behind a mark was not saved', async () => {
    writeRun(root, 'r1', { only: ['d1-01'], edit: (item) => { item.sources[1].fullText = ''; } });
    expect(await cli('--grade', 'r1')).toBe(1);
    expect(grades('r1')['d1-01']).toMatchObject({ failed: true });
    expect(standIn.gradingCalls()).toHaveLength(0);
  });

  it('refuses a reply that was asked on another Step', async () => {
    writeRun(root, 'r1', { only: ['d1-02'], edit: (item) => { item.step = 1; } });
    await expect(cli('--grade', 'r1')).rejects.toThrow('Step 1');
  });
});
