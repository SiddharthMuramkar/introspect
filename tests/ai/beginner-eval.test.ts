import { expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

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
it.each([[], ['--grade', 'run'], ['--report', 'run'], ['--save-baseline', 'run'], ['--control', 'false-sentence'], ['--regrade', '20']])(
  'refuses a mode that is not built, so it can never look like a pass: %s',
  (...mode) => {
    const result = spawnSync(process.execPath, [...cli, ...mode], {
      encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('not built');
  }
);
it('rejects non-local test databases before a source check', () => {
  const result = spawnSync(process.execPath, [...cli, '--sources-only', '--out', 'unused',
    '--namespace', 'exam', '--private-dir', 'fixtures'], {
    encoding: 'utf8', env: { NODE_ENV: 'test', TEST_DATABASE_URL: 'postgres://example.invalid/test' },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('local PostgreSQL');
});
