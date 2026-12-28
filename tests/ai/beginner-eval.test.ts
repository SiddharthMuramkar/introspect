import { expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeRun } from '../helpers/beginner-run';

const cli = ['node_modules/tsx/dist/cli.mjs', 'scripts/eval-beginner.ts'];

it('shows 100 beginner questions and 91 with official answers, ten follow-ups and twelve new views', () => {
  const output = execFileSync(process.execPath, [...cli, '--list'], { encoding: 'utf8' });
  const cases = JSON.parse(output);
  expect(cases.questions).toHaveLength(100);
  expect(cases.questions.filter((q: { passages: string[] }) => q.passages.length)).toHaveLength(91);
  expect(cases.questions[0]).toMatchObject({
    id: 'd1-01', lessonId: 'topic-1-1-lesson-1', step: 1,
    question: 'so claude connect to my mysql and run lookup_order by himself? where i put the db password for him',
    passages: ['platform/how-tool-use-works#user-defined-tools-client-executed'],
  });
  expect(cases.followups).toHaveLength(10);
  expect(cases.views).toHaveLength(12);
});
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
  [['--only', 'd1-01'], '--only goes with --collect'],
  [['--collect', '--sources-only'], 'one mode'],
  [['--collect', '--concurrency', '2'], 'does not grade'],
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
