import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #280: every combination of both labs in ccdvp-hold-a-workers-call: 18 in Step 2, 12 in Step 4. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Rows = Record<string, boolean>;

const ASSETS = 'content/courses/ccdv-p/assets/ccdvp-agent-teams';

function openLab(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS, `${assetId}.yaml`);
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

const rightRows = (run: NonNullable<GuessAndRunScreen['run']>): Rows =>
  Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]));

/** Plays each combination, checks rows, count and goal against `truth`, and returns the winners. */
function playAll<S extends Record<string, string>>(
  assetId: string,
  all: readonly S[],
  truth: (settings: S) => Rows
): S[] {
  const { lab, newPlayer } = openLab(assetId);
  const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
  expect(dryRun.problems).toEqual([]);
  // The dry run plays each combination once, then one more run.
  expect(dryRun.played).toHaveLength(all.length + 1);

  return all.filter((settings) => {
    const name = JSON.stringify(settings);
    const run = evaluateRun(lab, { settings, guess: 'all_four', previous: null })!;
    const player = newPlayer();
    player.act({ type: 'run' }, { settings, guess: 'all_four' });
    expect(player.screen.run, name).toEqual(run);

    const expected = truth(settings);
    expect(rightRows(run), name).toEqual(expected);
    const passed = Object.values(expected).filter(Boolean).length;
    expect(run.line, name).toBe(
      passed === 4 ? 'All 4 checks passed.' : `${passed} of 4 checks passed.`
    );
    expect(run.goalReached, name).toBe(passed === 4);
    expect(player.completed, name).toBe(passed === 4);
    return run.goalReached;
  });
}

/** Runs the lab as it opens. */
function runOpening(assetId: string, opening: Record<string, string>) {
  const player = openLab(assetId).newPlayer();
  expect(player.draft.settings).toEqual(opening);
  player.act({ type: 'run' }, { guess: 'one_none' });
  expect(player.completed).toBe(false);
  return player.screen.run!;
}

describe('ccdvp-hold-a-workers-call Step 2 lab (18 combinations)', () => {
  const LAB = 'ccdvp_worker_call_gate_lab';
  const all = ['code_check', 'instructions', 'ask_prompt'].flatMap((holder) =>
    ['inherits', 'whole_session', 'worker_only'].flatMap((mode) =>
      ['person', 'agent'].map((approver) => ({ holder, mode, approver }))
    )
  );
  const winner = { holder: 'code_check', mode: 'whole_session', approver: 'person' };
  const runWith = (changes: Partial<typeof winner>) =>
    evaluateRun(openLab(LAB).lab, {
      settings: { ...winner, ...changes },
      guess: 'all_four',
      previous: null,
    })!;

  it('opens with all four checks failing', () => {
    const run = runOpening(LAB, { holder: 'instructions', mode: 'inherits', approver: 'agent' });
    expect(Object.values(rightRows(run))).toEqual([false, false, false, false]);
    expect(run.line).toBe('0 of 4 checks passed.');
  });

  it('gives the right rows and count for each combination, with one winner', () => {
    expect(all).toHaveLength(18);
    const winners = playAll(LAB, all, ({ holder, mode, approver }) => {
      // The worker's own mode is ignored, so only the mode of the whole session brings a prompt.
      const sessionAsks = mode === 'whole_session';
      const held = holder === 'code_check' || (holder === 'ask_prompt' && sessionAsks);
      return {
        held,
        // An entry on `allowedTools` approves the call before a prompt. Code doesn't read the list.
        next_week: holder === 'code_check',
        agent_yes: held && approver === 'person',
        // A script doesn't use `issue_refund`, so a check on that tool can't see it.
        side_way: sessionAsks,
      };
    });
    expect(winners).toEqual([winner]);
  });

  it('treats a stricter mode for one worker like the inherited mode, and says why', () => {
    for (const { holder, approver } of all) {
      const own = runWith({ holder, approver, mode: 'worker_only' });
      const inherited = runWith({ holder, approver, mode: 'inherits' });
      expect(rightRows(own)).toEqual(rightRows(inherited));
      expect(own.rows.side_way.text).toContain("not the worker's");
    }
    expect(runWith({ holder: 'ask_prompt', mode: 'worker_only' }).rows.held.text).toContain(
      "the worker's own mode is ignored"
    );
  });

  it('pays without a person when an agent may say yes, even with the perfect hold', () => {
    const run = runWith({ approver: 'agent' });
    expect(rightRows(run)).toEqual({
      held: true,
      next_week: true,
      agent_yes: false,
      side_way: true,
    });
    expect(run.rows.agent_yes.text).toContain('no person has seen the refund');
  });
});

describe('ccdvp-hold-a-workers-call Step 4 lab (12 combinations)', () => {
  const LAB = 'ccdvp_worker_call_wait_lab';
  const all = ['one_call', 'whole_team'].flatMap((pause_mode) =>
    ['run_saved', 'check_again'].flatMap((on_yes) =>
      ['leave_silent', 'leave_backup', 'pay_anyway'].map((no_answer) => ({
        pause_mode,
        on_yes,
        no_answer,
      }))
    )
  );

  it('opens with all four checks failing', () => {
    const run = runOpening(LAB, {
      pause_mode: 'whole_team',
      on_yes: 'run_saved',
      no_answer: 'pay_anyway',
    });
    expect(Object.values(rightRows(run))).toEqual([false, false, false, false]);
    expect(run.line).toBe('0 of 4 checks passed.');
  });

  it('gives the right rows and count for each combination, with one winner', () => {
    expect(all).toHaveLength(12);
    const winners = playAll(LAB, all, ({ pause_mode, on_yes, no_answer }) => ({
      restart_day: pause_mode === 'one_call',
      changed_day: on_yes === 'check_again',
      silent_day: no_answer !== 'pay_anyway',
      open_request: no_answer === 'leave_backup',
    }));
    expect(winners).toEqual([
      { pause_mode: 'one_call', on_yes: 'check_again', no_answer: 'leave_backup' },
    ]);
  });

  it('names in each result exactly the days that go wrong', () => {
    const { lab } = openLab(LAB);
    for (const settings of all) {
      const run = evaluateRun(lab, { settings, guess: 'all_four', previous: null })!;
      const rows = rightRows(run);
      const why = run.why ?? '';
      const name = `${JSON.stringify(settings)}: ${why}`;
      expect(why.toLowerCase().includes('one question stops the whole team'), name).toBe(
        !rows.restart_day
      );
      expect(why.includes('silence counts as a yes'), name).toBe(!rows.silent_day);
      expect(/a yes to an old amount pays too much|no longer right/.test(why), name).toBe(
        !rows.changed_day
      );
      expect(/forgotten|never decided|just lies there/.test(why), name).toBe(
        settings.no_answer === 'leave_silent'
      );
    }
  });

  it('keeps the amounts of Tuesday right', () => {
    const { lab } = openLab(LAB);
    const row = lab.rows.find(({ id }) => id === 'changed_day')!;
    for (const { text } of row.outcomes) {
      expect(text).toContain('$520');
      expect(text).toContain(`$${1250 - 520}`);
    }
  });
});
