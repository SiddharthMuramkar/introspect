import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { ConceptCheckAssetSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** Ticket #249: every combination of the upgrade lab, and the totals in the tables of quiz 3. */

const ASSETS = path.resolve(process.cwd(), 'content/courses/ccdv-f/assets/ccdvf-production');
const LAB = 'ccdvf_pin_upgrade_lab';

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Settings = {
  change: 'id_only' | 'id_and_migration';
  compare: 'overall' | 'by_group';
  repeat_5: boolean;
};

const readYaml = (assetId: string): unknown =>
  parseYaml(fs.readFileSync(path.join(ASSETS, `${assetId}.yaml`), 'utf8'));
function readLab() {
  const asset = WidgetAssetSchema.parse(readYaml(LAB));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${LAB} is not a guess_and_run lab`);
  }
  return { ...asset, lab: asset.lab };
}
const openLab = () => createLabPlayer(readLab()) as unknown as Player;

const labSettings = ({ change, compare, repeat_5 }: Settings) => ({
  change,
  compare,
  runs: { repeat_5 },
});

function run(settings: Settings) {
  const player = openLab();
  player.act({ type: 'run' }, { settings: labSettings(settings), guess: 'two_or_three' });
  return { run: player.screen.run!, completed: player.completed };
}

const COMBINATIONS: Settings[] = (['id_only', 'id_and_migration'] as const).flatMap((change) =>
  (['overall', 'by_group'] as const).flatMap((compare) =>
    [false, true].map((repeat_5) => ({ change, compare, repeat_5 }))
  )
);

/** 190 everyday cases (one of them passes 3 of 5 runs) and 10 refund cases. */
const RUNS = 5;
const EVERYDAY = { cases: 190, before: 171, after: 185, flakyPasses: 3 };
const REFUNDS = { cases: 10, before: 9, after: 4 };
const CASES = EVERYDAY.cases + REFUNDS.cases;

function resultsFor(repeat: boolean) {
  const runs = repeat ? RUNS : 1;
  const everyday = repeat
    ? (EVERYDAY.after - 1) * RUNS + EVERYDAY.flakyPasses
    : EVERYDAY.after;
  const refunds = REFUNDS.after * runs;
  return {
    everyday,
    everydayRuns: EVERYDAY.cases * runs,
    everydayBefore: EVERYDAY.before * runs,
    refunds,
    refundRuns: REFUNDS.cases * runs,
    refundsBefore: REFUNDS.before * runs,
    average: `${Number((((everyday + refunds) / (CASES * runs)) * 100).toFixed(1))}%`,
  };
}

describe('ccdvf-pin-versions: the upgrade lab', () => {
  it('passes the dry run of all 8 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(readLab().lab, () => openLab());
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(COMBINATIONS.length + 1);
  });

  it.each(COMBINATIONS)('$change, $compare, five runs: $repeat_5', (settings) => {
    const { run: shown, completed } = run(settings);
    const works = settings.change === 'id_and_migration';
    const byGroup = settings.compare === 'by_group';
    const ok = {
      requests_work: works,
      everyday: works,
      refunds: works && byGroup,
      flaky: works && settings.repeat_5,
    };
    expect(
      Object.fromEntries(Object.entries(shown.rows).map(([id, row]) => [id, row.right]))
    ).toEqual(ok);

    const count = Object.values(ok).filter(Boolean).length;
    expect(shown.line).toBe(
      count === 0
        ? 'None of the 4 rows is OK.'
        : count === 4
          ? 'All 4 rows are OK.'
          : `${count} of 4 rows are OK.`
    );
    expect(completed).toBe(count === 4);
    expect(shown.goalReached).toBe(count === 4);

    const { everyday, refunds, flaky, requests_work: requests } = shown.rows;
    if (!works) {
      expect(requests.text).toContain('HTTP 400');
      for (const row of [everyday, refunds, flaky]) {
        expect(row.text).toBe('No replies, so there is nothing to compare.');
      }
      return;
    }
    const numbers = resultsFor(settings.repeat_5);
    const unit = settings.repeat_5 ? ' runs' : '';
    expect(refunds.text).toContain(`only ${numbers.refunds} of ${numbers.refundRuns}${unit} are right`);
    if (byGroup) {
      expect(everyday.text).toContain(`${numbers.everyday} of ${numbers.everydayRuns}${unit} are right`);
      if (settings.repeat_5) {
        expect(everyday.text).toContain(`had ${numbers.everydayBefore}.`);
        expect(refunds.text).toContain(`had ${numbers.refundsBefore}.`);
      }
    } else {
      expect(everyday.text).toContain(`from 90% to ${numbers.average}`);
      expect(refunds.text).toContain(`the average of ${numbers.average} hides that`);
    }
    expect(flaky.text).toContain(settings.repeat_5 ? '3 of its 5 runs' : 'its only run');
  });

  it('states the old results on screen, and they make 90%', () => {
    const rows = Object.fromEntries(readLab().lab.rows.map((row) => [row.id, row.detail ?? '']));
    expect(rows.everyday).toBe('190 of the 200 saved cases. The old model gets 171 of them right.');
    expect(rows.refunds).toBe('10 of the 200 saved cases. The old model gets 9 of them right.');
    expect((EVERYDAY.before + REFUNDS.before) / CASES).toBe(0.9);
  });

  it('has one winner, opens on an error, and shows 2 of 4 after the first fix', () => {
    expect(COMBINATIONS.filter((settings) => run(settings).completed)).toEqual([
      { change: 'id_and_migration', compare: 'by_group', repeat_5: true },
    ]);
    const player = openLab();
    expect(player.draft).toEqual({
      settings: { change: 'id_only', compare: 'overall', runs: { repeat_5: false } },
      guess: null,
    });
    expect(player.screen.run).toBeNull();
    expect(
      run({ change: 'id_and_migration', compare: 'overall', repeat_5: false }).run.line
    ).toBe('2 of 4 rows are OK.');
  });
});

describe('ccdvf-pin-versions: the tables of quiz 3 and its twin', () => {
  function readTable(assetId: string) {
    const check = ConceptCheckAssetSchema.parse(readYaml(assetId));
    const rows = check
      .code_snippet!.split('\n')
      .slice(2)
      .map((line) => line.split('|').map((cell) => cell.trim()))
      .map(([, name, before, after]) => ({
        cases: Number(/\((\d+)\)/.exec(name)?.[1] ?? 0),
        before: Number.parseInt(before, 10),
        after: Number.parseInt(after, 10),
      }));
    const right = check.options.find(
      (option) => option.option_id === check.server_only.correct_option_ids[0]
    )!.label;
    return { groups: rows.slice(0, -1), total: rows.at(-1)!, right };
  }

  it.each(['ccdvf_pin_quiz_3', 'ccdvf_pin_quiz_3_twin'])('%s: the total fits its groups', (id) => {
    const { groups, total, right } = readTable(id);
    expect(groups.reduce((sum, group) => sum + group.cases, 0)).toBe(200);
    for (const side of ['before', 'after'] as const) {
      const average = groups.reduce((sum, group) => sum + group.cases * group[side], 0) / 200;
      expect(total[side]).toBe(Math.round(average));
    }
    expect(total.after).toBeGreaterThan(total.before);

    const someGroupFell = groups.some((group) => group.after < group.before);
    expect(someGroupFell).toBe(id === 'ccdvf_pin_quiz_3');
    expect(right.startsWith(someGroupFell ? 'Keep the old model live' : 'Move the live app')).toBe(true);
  });
});
