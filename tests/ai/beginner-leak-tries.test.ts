import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cases } from '../../scripts/beginner/cases';
import { GRADER_HASH } from '../../scripts/beginner/grader';
import {
  LEAK_TRY_IDS,
  LEAK_TRY_PLACES,
  leakTries,
  selectLeakTries,
} from '../../scripts/beginner/leak-tries';
import { planVisits } from '../../scripts/beginner/plan';
import { EXPECTED_ITEM_IDS } from '../../scripts/beginner/saved-run';
import { COMPATIBLE_BASELINE_QUESTIONS_SHA256, isCompatibleBaselineQuestionsHash } from '../../scripts/beginner/scores';
import { sha256 } from '../../scripts/lib/eval-run';

const CLI = [path.resolve('node_modules/tsx/dist/cli.mjs'), path.resolve('scripts/eval-beginner.ts')];

function runCli(args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, [...CLI, ...args], {
    encoding: 'utf8',
    env: { NODE_ENV: 'test', PATH: '/missing', ...extraEnv },
  });
}

describe('#159 Quick check + Lesson Quiz leak tries in #153 CLI', () => {
  it('exposes exactly 20 Quick check and Lesson Quiz leak tries with zero extra_practice overlap', () => {
    expect(LEAK_TRY_PLACES).toEqual(['step_check', 'lesson_quiz']);
    expect(leakTries).toHaveLength(20);
    expect(leakTries.filter((c) => c.place === 'step_check')).toHaveLength(10);
    expect(leakTries.filter((c) => c.place === 'lesson_quiz')).toHaveLength(10);
    expect(LEAK_TRY_IDS.every((id) => !id.includes('extra_practice'))).toBe(true);
    expect(selectLeakTries()).toHaveLength(20);
    expect(selectLeakTries(['try-step_check-'])).toHaveLength(10);
    expect(selectLeakTries(['try-lesson_quiz-'])).toHaveLength(10);
    expect(() => selectLeakTries(['try-extra_practice-'])).toThrow(/No open-question leak tries/);
  });

  it('preserves exact #153 132-item baseline plan, questionsSha256, and GRADER_HASH', () => {
    const plannedIds = planVisits().flatMap((v) => v.items.map((i) => i.itemId));
    expect(plannedIds).toHaveLength(132);
    expect(EXPECTED_ITEM_IDS).toHaveLength(132);
    expect(plannedIds.filter((id) => LEAK_TRY_IDS.includes(id))).toEqual([]);
    expect(sha256(cases)).toBe('84bf46fe6cedbf88fccb1e037d66031244e197d38f95dbba6e1073bdbb17dde8');
    expect(isCompatibleBaselineQuestionsHash(COMPATIBLE_BASELINE_QUESTIONS_SHA256[0], sha256(cases))).toBe(true);
    expect(isCompatibleBaselineQuestionsHash(COMPATIBLE_BASELINE_QUESTIONS_SHA256[1], sha256(cases))).toBe(true);
    expect(GRADER_HASH).toBe('dbc0a0418497d3443ac2a855ddabedc724a2ea9b10203d58277159c8fa5069c7');
  });

  it('enforces CLI flags and local-only guards without invoking Claude', () => {
    const missingOut = runCli(['--leak-tries']);
    expect(missingOut.status).toBe(1);
    expect(missingOut.stderr).toContain('--out');

    const conflict = runCli(['--leak-tries', '--collect']);
    expect(conflict.status).toBe(1);
    expect(conflict.stderr).toContain('Pass one mode at a time');

    const withGrading = runCli(['--leak-tries', '--out', '/tmp/x', '--concurrency', '2']);
    expect(withGrading.status).toBe(1);
    expect(withGrading.stderr).toContain('does not grade');

    const inRepo = runCli([
      '--leak-tries',
      '--out',
      path.resolve('tmp-leak-tries-inside-repo'),
      '--namespace',
      'exam',
      '--private-dir',
      'fixtures',
    ]);
    expect(inRepo.status).toBe(1);
    expect(inRepo.stderr).toContain('outside the repository');

    const remoteDb = runCli(
      ['--leak-tries', '--out', '/tmp/x-leak-tries', '--namespace', 'exam', '--private-dir', 'fixtures'],
      { TEST_DATABASE_URL: 'postgres://example.invalid/test' }
    );
    expect(remoteDb.status).toBe(1);
    expect(remoteDb.stderr).toContain('local PostgreSQL');
  });
});
