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

/** #270: every combination (3 x 2 x 2 = 12 each) of the two labs in ccarp-keep-code-owned. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/assets/ccarp-claude-code-for-teams'
);

function openLab(fileName: string) {
  const asset = WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSETS_DIR, fileName), 'utf8'))
  );
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

function rightRows(rows: Record<string, { right: boolean }>) {
  return Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, row.right]));
}

describe('ccarp-keep-code-owned Step 3 lab (12 combinations)', () => {
  const FILE = 'ccarp_code_owner_review_lab.yaml';
  const WHOSE_YES = ['anyone', 'any_person', 'not_author'] as const;
  const AFTER_PUSH = ['stays', 'new_yes'] as const;
  const AGENT_SKIPS = ['may_skip', 'no_skip'] as const;
  const ALL = WHOSE_YES.flatMap((whose_yes) =>
    AFTER_PUSH.flatMap((after_push) =>
      AGENT_SKIPS.map((agent_skips) => ({ whose_yes, after_push, agent_skips }))
    )
  );

  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab(FILE);
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(ALL).toHaveLength(12);
    expect(dryRun.played).toHaveLength(12 + 1);
  });

  it('opens with a rule that lets all four pull requests in', () => {
    const { newPlayer } = openLab(FILE);
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      whose_yes: 'anyone',
      after_push: 'stays',
      agent_skips: 'may_skip',
    });
    player.act({ type: 'run' }, { guess: 'some_wait' });
    const run = player.screen.run!;
    expect(Object.values(rightRows(run.rows))).toEqual([false, false, false, false]);
    expect(run.goalReached).toBe(false);
    expect(player.completed).toBe(false);
  });

  it('gives the right rows, counts and goal for each combination', () => {
    const { lab, newPlayer } = openLab(FILE);
    const goals: unknown[] = [];

    for (const settings of ALL) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'all_wait', previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'all_wait' });
      expect(player.screen.run, name).toEqual(run);

      const { whose_yes, after_push, agent_skips } = settings;
      const expected = {
        claude_approved: whose_yes !== 'anyone',
        author_alone: whose_yes === 'not_author',
        changed_later: whose_yes === 'not_author' && after_push === 'new_yes',
        agent_merges: whose_yes !== 'anyone' && agent_skips === 'no_skip',
      };
      expect(rightRows(run.rows), name).toEqual(expected);

      const waiting = Object.values(expected).filter(Boolean).length;
      // When the author's own yes counts, a pull request waits for a person, not for a colleague.
      const waitsFor = whose_yes === 'any_person' ? 'person' : 'colleague';
      expect(run.line, name).toBe(
        `${waiting} of 4 ${waiting === 1 ? 'waits' : 'wait'} for a ${waitsFor}.`
      );
      expect(run.goalReached, name).toBe(waiting === 4);
      if (run.goalReached) goals.push(settings);
    }

    expect(goals).toEqual([
      { whose_yes: 'not_author', after_push: 'new_yes', agent_skips: 'no_skip' },
    ]);
  });
});

describe('ccarp-keep-code-owned Step 4 lab (12 combinations)', () => {
  const FILE = 'ccarp_code_owner_time_lab.yaml';
  const PAYMENT_READERS = ['pay_nobody', 'pay_colleague', 'pay_experts'] as const;
  const DATA_READERS = ['data_nobody', 'data_colleague'] as const;
  const CHECKS_FIRST = ['no_checks', 'with_checks'] as const;
  const ALL = PAYMENT_READERS.flatMap((payment_readers) =>
    DATA_READERS.flatMap((data_readers) =>
      CHECKS_FIRST.map((checks_first) => ({ payment_readers, data_readers, checks_first }))
    )
  );

  const PAYMENT_CHANGES = 12;
  const DATA_CHANGES = 48;
  const CAN_READ = 20;

  /** How many changes ask a colleague for a yes in a week. */
  function asked(settings: (typeof ALL)[number]) {
    return (
      (settings.payment_readers === 'pay_nobody' ? 0 : PAYMENT_CHANGES) +
      (settings.data_readers === 'data_nobody' ? 0 : DATA_CHANGES)
    );
  }

  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab(FILE);
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(ALL).toHaveLength(12);
    expect(dryRun.played).toHaveLength(12 + 1);
  });

  it('opens with any colleague for everything: 40 changes get a yes that nobody read', () => {
    const { newPlayer } = openLab(FILE);
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      payment_readers: 'pay_colleague',
      data_readers: 'data_colleague',
      checks_first: 'no_checks',
    });
    player.act({ type: 'run' }, { guess: 'some_right' });
    const run = player.screen.run!;
    expect(Object.values(rightRows(run.rows))).toEqual([false, false, false, false]);
    expect(run.rows.unread_yes.text).toMatch(/^40:/);
    expect(run.goalReached).toBe(false);
    expect(player.completed).toBe(false);
  });

  it('gives the right rows, numbers, counts and goal for each combination', () => {
    const { lab, newPlayer } = openLab(FILE);
    const goals: unknown[] = [];

    for (const settings of ALL) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'all_right', previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'all_right' });
      expect(player.screen.run, name).toEqual(run);

      const unread = Math.max(0, asked(settings) - CAN_READ);
      const withChecks = settings.checks_first === 'with_checks';
      const expected = {
        payment_read: settings.payment_readers === 'pay_experts',
        waiting_time: unread === 0 && (asked(settings) === 0 || withChecks),
        unread_yes: unread === 0,
        broken_data: withChecks,
      };
      expect(rightRows(run.rows), name).toEqual(expected);
      expect(run.rows.unread_yes.text, name).toMatch(
        unread === 0 ? /^None:/ : new RegExp(`^${unread}:`)
      );

      const right = Object.values(expected).filter(Boolean).length;
      expect(run.line, name).toBe(`${right} of 4 went right.`);
      expect(run.goalReached, name).toBe(right === 4);
      if (run.goalReached) goals.push(settings);
    }

    expect(goals).toEqual([
      { payment_readers: 'pay_experts', data_readers: 'data_nobody', checks_first: 'with_checks' },
    ]);
  });
});
