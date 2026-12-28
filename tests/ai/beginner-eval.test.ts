import { expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { cases, widgetQuestions, type WidgetQuestion } from '../../scripts/beginner/cases';
import { runGraderCli } from '../../scripts/beginner/grade-cli';
import { planVisits, planWidgetVisits } from '../../scripts/beginner/plan';
import type { RunItem, SavedSource } from '../../scripts/beginner/run-files';
import { EXPECTED_ITEM_IDS } from '../../scripts/beginner/saved-run';
import { readBaseline, readScoredRun } from '../../scripts/beginner/scores';
import { sha256 } from '../../scripts/lib/eval-run';
import { installStandIn, writeRun } from '../helpers/beginner-run';

const cli = ['node_modules/tsx/dist/cli.mjs', 'scripts/eval-beginner.ts'];

const widgetSource = (id: string): SavedSource => ({
  sectionKey: `made-up/${id}#part`,
  chunkIds: [`made-up/${id}#part#000`],
  title: `Passage of ${id}`,
  url: `https://example.com/${id}`,
  fullText: 'This made-up passage holds the full official text for the widget question. It states the fact of topic-d1-01.',
});

function makeWidgetItems(edit?: (item: RunItem) => void): RunItem[] {
  const items: RunItem[] = widgetQuestions.map((q) => ({
    itemId: q.id,
    part: 'widget_question',
    caseId: q.id,
    turn: 1,
    lessonId: q.lessonId,
    step: q.step,
    learnerText: q.question,
    reply: 'A good answer about topic-d1-01 [1].',
    marks: [1],
    sources: { 1: widgetSource(q.id) },
    invalidMarks: [],
    firstWordMs: 900,
    totalMs: 1800,
    status: 'completed',
    cutOff: false,
    answered: true,
  }));
  items.forEach((item) => edit?.(item));
  return items;
}

function writeWidgetOnlyRun(root: string, runId: string, edit?: (item: RunItem) => void): string {
  const dir = path.join(root, runId);
  mkdirSync(dir, { recursive: true });
  const items = makeWidgetItems(edit);
  writeFileSync(path.join(dir, 'items.jsonl'), items.map((item) => `${JSON.stringify(item)}\n`).join(''));
  writeFileSync(
    path.join(dir, 'run.json'),
    JSON.stringify({
      runId,
      startedAt: '2026-12-28T00:00:00.000Z',
      finishedAt: '2026-12-28T00:02:00.000Z',
      git: { commit: 'c'.repeat(40), dirty: false, trees: { src: 's1', content: 'c1', migrations: 'm1' } },
      questionsSha256: sha256(cases),
      widgetQuestionsSha256: sha256(widgetQuestions),
      namespace: 'made-up',
      learnersAtOnce: 1,
      machineLoad: { start: [1, 1, 1], end: [1, 1, 1] },
      tutorCostMicrousd: 25_000,
      attemptsAtFullReservation: 0,
      itemsPlanned: items.length,
      itemsSaved: items.length,
      complete: true,
      mode: 'widget_questions',
    })
  );
  return dir;
}

it('shows 100 beginner questions and 91 with official answers, ten follow-ups, twelve new views, and six separate widget questions', () => {
  const output = execFileSync(process.execPath, [...cli, '--list'], { encoding: 'utf8' });
  const listed = JSON.parse(output);
  expect(listed.questions).toHaveLength(100);
  expect(listed.questions.filter((q: { passages: string[] }) => q.passages.length)).toHaveLength(91);
  expect(listed.questions[0]).toMatchObject({
    id: 'd1-01', lessonId: 'topic-1-1-lesson-1', step: 1,
    question: 'so claude connect to my mysql and run check_slots by himself? where i put the db password for him',
    passages: ['platform/how-tool-use-works#user-defined-tools-client-executed'],
  });
  expect(listed.followups).toHaveLength(10);
  expect(listed.views).toHaveLength(12);
  expect(listed.widgetQuestions).toHaveLength(6);

  // The 11 core questions on the three Spec 3 Lessons match what is currently on screen.
  const spec3Lessons = new Set(['topic-1-1-lesson-1', 'topic-2-2-lesson-1', 'topic-5-1-lesson-1']);
  const spec3Questions = listed.questions.filter((q: { lessonId: string }) => spec3Lessons.has(q.lessonId));
  expect(spec3Questions).toHaveLength(11);
  const byId = Object.fromEntries(spec3Questions.map((q: { id: string; question: string }) => [q.id, q.question]));
  for (const text of Object.values(byId) as string[]) {
    expect(text).not.toMatch(/lookup_order|appointment|40 fields/i);
  }
  expect(byId['d2-12']).toContain('concert invitations');
  expect(byId['d5-01']).toContain('every request');
  expect(byId['d5-02']).toContain('pitch lookup');
  expect(byId['d5-04']).toContain('pitch fields');
});

it('keeps the 6 widget questions apart from the 100 core questions and bound to real lab Steps', () => {
  expect('widgetQuestions' in cases).toBe(false);
  const coreIds = new Set(cases.questions.map((q) => q.id));
  const widgetIds = widgetQuestions.map((q) => q.id);
  expect(new Set(widgetIds).size).toBe(6);
  for (const id of widgetIds) expect(coreIds.has(id)).toBe(false);

  const reqQuestions = widgetQuestions.filter((q) => q.widgetKind === 'request_lab');
  const wifQuestions = widgetQuestions.filter((q) => q.widgetKind === 'what_if_lab');
  expect(reqQuestions).toHaveLength(3);
  expect(wifQuestions).toHaveLength(3);
  expect(new Set(reqQuestions.map((q) => q.lessonId))).toEqual(new Set(['topic-1-1-lesson-1', 'topic-5-1-lesson-1']));
  expect(new Set(wifQuestions.map((q) => q.lessonId))).toEqual(new Set(['topic-1-1-lesson-1', 'topic-2-2-lesson-1']));

  const lessonFileFor = (lessonId: string) => {
    const domain = /^topic-(\d+)-/.exec(lessonId)?.[1];
    return path.join('content', 'lessons', `domain-${domain}`, `${lessonId}.yaml`);
  };
  const assetFileFor = (q: WidgetQuestion) => {
    const domain = /^topic-(\d+)-/.exec(q.lessonId)?.[1];
    return path.join('content', 'assets', `domain-${domain}`, `${q.assetId}.yaml`);
  };
  for (const q of widgetQuestions) {
    // Never show internal widget kind names in learner-facing questions.
    expect(q.question).not.toMatch(/request lab|what-if lab/i);
    expect(q.passages.length).toBeGreaterThan(0);

    const lesson = parseYaml(readFileSync(lessonFileFor(q.lessonId), 'utf8')) as {
      teaching_beats: Array<{ asset_ids?: string[] }>;
    };
    const beat = lesson.teaching_beats[q.step - 1];
    expect(beat?.asset_ids).toContain(q.assetId);

    const asset = parseYaml(readFileSync(assetFileFor(q), 'utf8')) as { widget_kind: string };
    expect(asset.widget_kind).toBe(q.widgetKind);
  }

  // Default planVisits() stays at 132 core items; widget questions are planned separately or opted in.
  const corePlan = planVisits().flatMap((v) => v.items);
  expect(corePlan).toHaveLength(132);
  expect(corePlan.some((item) => item.part === 'widget_question')).toBe(false);

  const widgetPlan = planWidgetVisits().flatMap((v) => v.items);
  expect(widgetPlan).toHaveLength(6);
  expect(widgetPlan.every((item) => item.part === 'widget_question')).toBe(true);

  const combinedPlan = planVisits(undefined, { includeWidgetQuestions: true }).flatMap((v) => v.items);
  expect(combinedPlan).toHaveLength(138);
  expect(planVisits(['w-req-01']).flatMap((v) => v.items)).toHaveLength(1);
  expect(planWidgetVisits(['w-wif-03']).flatMap((v) => v.items)).toHaveLength(1);
  expect(() => planWidgetVisits(['d1-01'])).toThrow('Unknown item: d1-01');
});

it('counts and reports the 6 widget questions apart from the 100 core questions in a full run', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'beginner-widget-full-'));
  const standIn = installStandIn();
  const realPath = process.env.PATH;
  process.env.PATH = `${standIn.dir}:${realPath}`;
  const baselineFile = path.join(root, 'baseline.json');
  const runCli = (...args: string[]) =>
    runGraderCli([...args, '--runs-dir', root, '--baseline', baselineFile, '--concurrency', '6'], {
      log: () => {},
      retryDelayMs: 0,
      standIn: true,
    });
  try {
    const appendWidgets = (dir: string, edit?: (item: RunItem) => void) => {
      const extra = makeWidgetItems(edit);
      const existing = readFileSync(path.join(dir, 'items.jsonl'), 'utf8');
      writeFileSync(path.join(dir, 'items.jsonl'), existing + extra.map((item) => `${JSON.stringify(item)}\n`).join(''));
      const info = JSON.parse(readFileSync(path.join(dir, 'run.json'), 'utf8'));
      info.itemsPlanned = 138;
      info.itemsSaved = 138;
      info.widgetQuestionsSha256 = sha256(widgetQuestions);
      writeFileSync(path.join(dir, 'run.json'), JSON.stringify(info));
    };

    const b1 = writeRun(root, 'b1');
    appendWidgets(b1);
    expect(await runCli('--grade', 'b1')).toBe(0);
    for (const id of ['b2', 'b3']) {
      const dir = writeRun(root, id);
      appendWidgets(dir);
      copyFileSync(path.join(b1, 'grades.jsonl'), path.join(dir, 'grades.jsonl'));
      expect(await runCli('--grade', id)).toBe(0);
    }
    expect(await runCli('--save-baseline', 'b1', 'b2', 'b3')).toBe(0);

    // Baseline keeps only the 132 core items and scores out of 100 core questions.
    const savedBaseline = await readBaseline(baselineFile);
    expect(savedBaseline).not.toBeNull();
    expect(savedBaseline!.scores.questions.right.average).toBe(100);
    expect(Object.keys(savedBaseline!.runs[0].items)).toHaveLength(EXPECTED_ITEM_IDS.length);
    expect(savedBaseline!.runs[0].items['w-req-01']).toBeUndefined();

    // Even when two widget questions miss, the 100 core questions stay 100/100 and pass,
    // while the separate widget section reports 4 of 6 right (Request Lab 2/3, What-if Lab 2/3).
    const fullDir = writeRun(root, 'full-138');
    appendWidgets(fullDir, (item) => {
      if (item.itemId === 'w-req-02') item.reply = 'FALSE answer about topic-d1-01 [1].';
      if (item.itemId === 'w-wif-03') item.reply = 'PARTIAL answer about topic-d1-01 [1].';
    });
    copyFileSync(path.join(b1, 'grades.jsonl'), path.join(fullDir, 'grades.jsonl'));
    expect(await runCli('--grade', 'full-138')).toBe(0);
    expect(await runCli('--report', 'full-138')).toBe(0);

    const scored = await readScoredRun(fullDir);
    expect(scored.scores.questions.right).toBe(100);
    expect(scored.widgetQuestions).not.toBeNull();
    expect(scored.widgetQuestions).toMatchObject({
      total: 6,
      graded: 6,
      right: 4,
      byKind: {
        request_lab: { total: 3, graded: 3, right: 2 },
        what_if_lab: { total: 3, graded: 3, right: 2 },
      },
    });

    const reportText = readFileSync(path.join(fullDir, 'report.md'), 'utf8');
    expect(reportText).toMatch(/## 100 questions[\s\S]*\| Right \| 100 \| 100 \| 0 \|/);
    expect(reportText).toContain('## Six widget questions (counted apart from the 100)');
    expect(reportText).toContain('4 of 6 right (Request Lab: 2 of 3, What-if Lab: 2 of 3)');
    for (const q of widgetQuestions) expect(reportText).toContain(`| ${q.id} |`);
  } finally {
    process.env.PATH = realPath;
    rmSync(root, { recursive: true, force: true });
    rmSync(standIn.dir, { recursive: true, force: true });
  }
}, 60_000);

it('grades and reports a standalone 6-question widget run without needing a #153 baseline', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'beginner-widget-only-'));
  const standIn = installStandIn();
  const realPath = process.env.PATH;
  process.env.PATH = `${standIn.dir}:${realPath}`;
  const runCli = (...args: string[]) =>
    runGraderCli([...args, '--runs-dir', root, '--baseline', path.join(root, 'missing-baseline.json'), '--concurrency', '6'], {
      log: () => {},
      retryDelayMs: 0,
      standIn: true,
    });
  try {
    const passDir = writeWidgetOnlyRun(root, 'w-pass');
    expect(await runCli('--grade', 'w-pass')).toBe(0);
    expect(standIn.gradingCalls()).toHaveLength(6);
    expect(await runCli('--report', 'w-pass')).toBe(0);

    const passReport = readFileSync(path.join(passDir, 'report.md'), 'utf8');
    expect(passReport).toContain('**Passed.**');
    expect(passReport).toContain('## Six widget questions (counted apart from the 100)');
    expect(passReport).toContain('6 of 6 right (Request Lab: 3 of 3, What-if Lab: 3 of 3)');
    expect(passReport).not.toContain('## 100 questions');

    const failDir = writeWidgetOnlyRun(root, 'w-fail', (item) => {
      if (item.itemId === 'w-wif-01') item.reply = 'PARTIAL answer about topic-d1-01 [1].';
    });
    expect(await runCli('--grade', 'w-fail')).toBe(0);
    expect(await runCli('--report', 'w-fail')).toBe(2);

    const failReport = readFileSync(path.join(failDir, 'report.md'), 'utf8');
    expect(failReport).toContain('**Failed:** Six widget questions.');
    expect(failReport).toContain('5 of 6 right (Request Lab: 3 of 3, What-if Lab: 2 of 3)');

    // A widget-only run cannot be saved as a #153 core baseline.
    const w3 = writeWidgetOnlyRun(root, 'w-pass-3');
    copyFileSync(path.join(passDir, 'grades.jsonl'), path.join(w3, 'grades.jsonl'));
    await expect(runCli('--save-baseline', 'w-pass', 'w-fail', 'w-pass-3')).rejects.toThrow('only widget questions');
  } finally {
    process.env.PATH = realPath;
    rmSync(root, { recursive: true, force: true });
    rmSync(standIn.dir, { recursive: true, force: true });
  }
}, 30_000);
it('stops without Claude Code before opening a Lesson or spending money', () => {
  const result = spawnSync(process.execPath, [...cli, '--collect', '--out', 'unused'], {
    encoding: 'utf8', env: { NODE_ENV: 'test', PATH: '/missing' },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Claude Code');
});
it.each([
  ['is signed out', 'false', 'exit 0', 'not signed in'],
  ['cannot reach the grading model', 'true', 'exit 1', 'did not answer'],
])('stops when Claude Code %s', (_case, loggedIn, call, message) => {
  const bin = mkdtempSync(path.join(tmpdir(), 'claude-stand-in-'));
  const claude = path.join(bin, 'claude');
  writeFileSync(claude, `#!/bin/sh
case "$1" in --version) echo 1;; auth) echo '{"loggedIn": ${loggedIn}}';; *) ${call};; esac\n`);
  chmodSync(claude, 0o755);
  try {
    const result = spawnSync(process.execPath, [...cli, '--collect', '--namespace', 'n', '--private-dir', 'p'], {
      encoding: 'utf8', env: { NODE_ENV: 'test', PATH: `${bin}:/bin:/usr/bin` },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  } finally {
    rmSync(bin, { recursive: true });
  }
});
it('keeps provider secrets and outer Claude session vars out of requireClaudeCode probe calls', () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'claude-env-probe-'));
  const claude = path.join(bin, 'claude');
  const logFile = path.join(bin, 'probe-env.jsonl');
  writeFileSync(
    claude,
    `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, env: Object.keys(process.env) }) + '\\n');
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
console.log('ready');
`
  );
  chmodSync(claude, 0o755);
  try {
    const result = spawnSync(process.execPath, [...cli, '--collect'], {
      encoding: 'utf8',
      env: {
        NODE_ENV: 'test',
        PATH: `${bin}:/bin:/usr/bin`,
        CLAUDE_CONFIG_DIR: '/tmp/allowed-claude-config',
        LITHOSAI_API_KEY: 'secret-lithos-key',
        PINECONE_API_KEY: 'secret-pinecone-key',
        PINECONE_INDEX_HOST: 'https://secret-index.invalid',
        CLAUDE_CODE_SSE_PORT: '9999',
      },
    });
    // Stops right after requireClaudeCode because --namespace / --private-dir were omitted.
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--namespace');

    const calls = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { args: string[]; env: string[] });
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.env).toContain('PATH');
      expect(call.env).toContain('CLAUDE_CONFIG_DIR');
      expect(call.env).not.toContain('LITHOSAI_API_KEY');
      expect(call.env).not.toContain('PINECONE_API_KEY');
      expect(call.env).not.toContain('PINECONE_INDEX_HOST');
      expect(call.env).not.toContain('CLAUDE_CODE_SSE_PORT');
    }
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
it('grades nothing without Claude Code', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'beginner-eval-'));
  try {
    writeRun(root, 'run');
    const result = spawnSync(process.execPath, [...cli, '--grade', path.join(root, 'run')], {
      encoding: 'utf8', env: { NODE_ENV: 'test', PATH: '/missing' },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Claude Code');

    const answerMarks = spawnSync(process.execPath, [...cli, '--answer-marks', path.join(root, 'run')], {
      encoding: 'utf8', env: { NODE_ENV: 'test', PATH: '/missing' },
    });
    expect(answerMarks.status).toBe(1);
    expect(answerMarks.stderr).toContain('Claude Code');

    const ciRefused = spawnSync(process.execPath, [...cli, '--answer-marks', path.join(root, 'run')], {
      encoding: 'utf8', env: { NODE_ENV: 'test', CI: '1', PATH: '/missing' },
    });
    expect(ciRefused.status).toBe(1);
    expect(ciRefused.stderr).toContain('CI must not call real models');
  } finally {
    rmSync(root, { recursive: true });
  }
});
it('hands the exit code of a report on, so a failed run fails the command', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'beginner-eval-'));
  try {
    writeRun(root, 'run', { edit: item => { if (item.itemId === 'd1-01') item.cutOff = true; } });
    const result = spawnSync(process.execPath, [...cli, '--report', path.join(root, 'run')], {
      encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH },
    });
    // No grades, and a missed limit.
    expect(result.status).toBe(1 + 32);
    expect(result.stdout).toContain('No result');
  } finally {
    rmSync(root, { recursive: true });
  }
});
it.each([
  [[], 'Claude Code'],
  [['--widget-questions'], 'Claude Code'],
  [['--only', 'd1-01'], '--only goes with --collect'],
  [['--widget-questions', '--only', 'w-req-01'], '--only goes with --collect'],
  [['--collect', '--sources-only'], 'one mode'],
  [['--widget-questions', '--sources-only'], 'one mode'],
  [['--widget-questions', '--list'], 'one mode'],
  [['--collect', '--concurrency', '2'], 'does not grade'],
  [['--collect', '--widget-questions', '--concurrency', '2'], 'does not grade'],
  [['--collect', '--grade', 'run'], '--collect'],
  [['--nonsense'], '--nonsense'],
])('refuses %j before it asks anything', (args, reason) => {
  const result = spawnSync(process.execPath, [...cli, ...args], {
    encoding: 'utf8', env: { NODE_ENV: 'test', PATH: '/missing' },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(reason);
});
it('rejects non-local test databases before a source check', () => {
  const result = spawnSync(process.execPath, [...cli, '--sources-only', '--out', 'unused',
    '--namespace', 'exam', '--private-dir', 'fixtures'], {
    encoding: 'utf8', env: { NODE_ENV: 'test', TEST_DATABASE_URL: 'postgres://example.invalid/test' },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('local PostgreSQL');
});
