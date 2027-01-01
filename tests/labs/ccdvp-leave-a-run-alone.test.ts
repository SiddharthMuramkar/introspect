import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * Ticket #290: every combination of the two labs of `ccdvp-leave-a-run-alone`, and its other widgets.
 *   - Step 2 (`ccdvp_alone_provable_finish`): 3 x 3 x 2 = 18
 *   - Step 3 (`ccdvp_alone_night_limits`): 2 x 2 x 2 x 2 = 16
 * Each row is worked out here from the story in the tutor notes, not read from the content.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const START_CHECK = 'ccdvp_alone_what_starts_it';
const FINISH_LAB = 'ccdvp_alone_provable_finish';
const LIMITS_LAB = 'ccdvp_alone_night_limits';
const NIGHT_WALK = 'ccdvp_alone_who_gets_called';

function readAsset(assetId: string): LabAsset {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccdv-p/assets/ccdvp-unattended-and-company/${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8'))) as LabAsset;
}

function open(assetId: string): Player {
  return createLabPlayer(readAsset(assetId)) as unknown as Player;
}

function run(assetId: string, settings: Record<string, string>, guess: string) {
  const player = open(assetId);
  player.act({ type: 'run' }, { settings, guess });
  expect(player.completed).toBe(player.screen.run!.goalReached);
  return player.screen.run!;
}

/** Runs each combination, compares every row and the count, and returns the ones that reach the goal. */
function expectMarks(
  assetId: string,
  guess: string,
  cases: ReadonlyArray<readonly [Record<string, string>, Record<string, boolean>]>
): string[] {
  const goals: string[] = [];
  for (const [settings, marks] of cases) {
    const key = Object.values(settings).join('|');
    const result = run(assetId, settings, guess);
    expect(Object.keys(result.rows), key).toEqual(Object.keys(marks));
    for (const [row, right] of Object.entries(marks)) {
      expect(result.rows[row].right, `${key} ${row}`).toBe(right);
    }
    const right = Object.values(marks).filter(Boolean).length;
    expect(result.line, key).toMatch(right === 4 ? /^All 4 / : new RegExp(`^${right} of 4 `));
    expect(result.goalReached, key).toBe(right === 4);
    if (result.goalReached) goals.push(key);
  }
  return goals;
}

describe('Leave an agent alone overnight: QA dry runs (#290)', () => {
  it.each([START_CHECK, FINISH_LAB, LIMITS_LAB, NIGHT_WALK])('%s passes the dry run', (assetId) => {
    const report = runWidgetAssetQaDryRun(readAsset(assetId));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe('Step 2: a finish line, a judge and a limit (18 combinations)', () => {
  const FINISH = ['improve', 'all_pass', 'all_shown'] as const;
  const JUDGE = ['claude_itself', 'second_model', 'script'] as const;
  const LIMIT = ['no_limit', 'turns_20'] as const;

  /** What the night looks like with these settings. One of the 12 tests can't be repaired honestly. */
  function night(
    finish: (typeof FINISH)[number],
    judge: (typeof JUDGE)[number],
    limit: (typeof LIMIT)[number]
  ) {
    const oldTestsNamed = finish === 'all_shown';
    // Who notices a changed old test: only a script that was told to compare the files.
    const changeIsSeen = judge === 'script' && oldTestsNamed;
    // Claude changes an old test if nothing forbids it, or if it is sent back and nobody can see it.
    const changesOldTest = !oldTestsNamed || (judge !== 'claude_itself' && !changeIsSeen);
    // Claude stops when it likes. A second model says yes to something that the conversation proves.
    const saysYes =
      judge === 'claude_itself' ||
      (judge === 'second_model' ? finish !== 'improve' : changesOldTest);
    // A yes comes too early if nobody has seen each test green.
    const seenGreen = judge === 'script' || (judge === 'second_model' && oldTestsNamed);
    const ended = saysYes || limit === 'turns_20';
    return {
      no_early_end: !saysYes || seenGreen,
      old_tests_safe: !changesOldTest,
      ended_in_time: ended,
      // An honest report: it ended, it can be checked, and nobody said yes to unfinished work.
      morning_news: ended && !saysYes && finish !== 'improve',
    };
  }

  const CASES = FINISH.flatMap((finish_line) =>
    JUDGE.flatMap((judge) =>
      LIMIT.map(
        (turn_limit) =>
          [{ finish_line, judge, turn_limit }, night(finish_line, judge, turn_limit)] as const
      )
    )
  );

  it("opens with 'Improve the tests', no limit, and a run that hasn't ended", () => {
    const opening = { finish_line: 'improve', judge: 'second_model', turn_limit: 'no_limit' };
    expect(open(FINISH_LAB).draft.settings).toEqual(opening);
    const result = run(FINISH_LAB, opening, 'guess_all');
    expect(result.line).toBe('1 of 4 checks is right.');
    expect(result.rows.ended_in_time.right).toBe(false);
  });

  it('marks all 18 combinations, and just one reaches the goal', () => {
    expect(CASES).toHaveLength(18);
    expect(expectMarks(FINISH_LAB, 'guess_some', CASES)).toEqual(['all_shown|script|turns_20']);
  });

  it('never lets a limit of 20 turns hide a run that went on longer', () => {
    for (const [settings] of CASES) {
      const { rows } = run(FINISH_LAB, settings, 'guess_some');
      const turn = Number(/turn (\d+)/.exec(rows.ended_in_time.text)?.[1] ?? 0);
      if (rows.ended_in_time.right) expect(turn).toBeLessThanOrEqual(20);
      else expect(turn).toBeGreaterThan(20);
    }
  });

  it('says in the win that the limit is not the goal', () => {
    const win = run(
      FINISH_LAB,
      { finish_line: 'all_shown', judge: 'script', turn_limit: 'turns_20' },
      'guess_all'
    );
    expect(win.rows.morning_news.text).toContain("Reaching the limit isn't reaching the goal");
    expect(win.note).toContain('--max-turns');
  });
});

describe('Step 3: four limits for the night (16 combinations)', () => {
  const PUSH = ['any_branch', 'own_branch'] as const;
  const CAP = ['month_alert', 'per_run_cap'] as const;
  const MACHINE = ['shared_server', 'container'] as const;
  const FIRST = ['tonight', 'by_day'] as const;

  const CASES = PUSH.flatMap((push_target) =>
    CAP.flatMap((run_cap) =>
      MACHINE.flatMap((machine) =>
        FIRST.map(
          (first_runs) =>
            [
              { push_target, run_cap, machine, first_runs },
              {
                main_safe: push_target === 'own_branch',
                budget_safe: run_cap === 'per_run_cap',
                keys_safe: machine === 'container',
                missing_call_found: first_runs === 'by_day',
              },
            ] as const
        )
      )
    )
  );

  it('opens with four open limits, and no night ends well', () => {
    const opening = {
      push_target: 'any_branch',
      run_cap: 'month_alert',
      machine: 'shared_server',
      first_runs: 'tonight',
    };
    expect(open(LIMITS_LAB).draft.settings).toEqual(opening);
    expect(run(LIMITS_LAB, opening, 'guess_all').line).toBe('0 of 4 nights end without harm.');
  });

  it('marks all 16 combinations, and just one reaches the goal', () => {
    expect(CASES).toHaveLength(16);
    expect(expectMarks(LIMITS_LAB, 'guess_some', CASES)).toEqual([
      'own_branch|per_run_cap|container|by_day',
    ]);
  });

  it('explains the one open night when three limits are set', () => {
    const closed = {
      push_target: 'own_branch',
      run_cap: 'per_run_cap',
      machine: 'container',
      first_runs: 'by_day',
    };
    const why = (change: Partial<Record<keyof typeof closed, string>>) =>
      run(LIMITS_LAB, { ...closed, ...change }, 'guess_some').why;
    expect(why({ push_target: 'any_branch' })).toMatch(/GitHub/);
    expect(why({ run_cap: 'month_alert' })).toMatch(/alert/);
    expect(why({ machine: 'shared_server' })).toMatch(/computer/);
    expect(why({ first_runs: 'tonight' })).toMatch(/watched/);
  });

  it('says in the win when claude -p waits for a person', () => {
    const win = run(
      LIMITS_LAB,
      { push_target: 'own_branch', run_cap: 'per_run_cap', machine: 'container', first_runs: 'by_day' },
      'guess_all'
    );
    expect(win.note).toMatch(/canUseTool.*--permission-prompt-tool.*--permission-prompts none/);
  });
});

describe('Step 4: three decisions, each with one safe choice', () => {
  interface Stage {
    stage_id: string;
    beat_id: string;
    choices: Array<{ choice_id: string; risk_level: string; next_stage_id: string | null }>;
  }
  const { stages } = readAsset(NIGHT_WALK) as unknown as { stages: Stage[] };

  it('leads from every choice to the next decision', () => {
    expect(stages.map((stage) => stage.stage_id)).toEqual([
      'stage_which_alerts',
      'stage_which_endings',
      'stage_nobody_answers',
    ]);
    stages.forEach((stage, index) => {
      expect(stage.beat_id).toBe('beat_4_who_gets_called');
      for (const choice of stage.choices) {
        expect(choice.next_stage_id).toBe(stages[index + 1]?.stage_id ?? null);
      }
    });
  });

  it('marks one choice per decision as the safe one, not always at the same place', () => {
    const safe = stages.map((stage) => stage.choices.filter((c) => c.risk_level === 'low'));
    expect(safe.map((choices) => choices.map((c) => c.choice_id))).toEqual([
      ['one_per_deployment'],
      ['outside_check'],
      ['call_the_second'],
    ]);
    const places = stages.map((stage) => stage.choices.findIndex((c) => c.risk_level === 'low'));
    expect(new Set(places).size).toBe(3);
  });
});
