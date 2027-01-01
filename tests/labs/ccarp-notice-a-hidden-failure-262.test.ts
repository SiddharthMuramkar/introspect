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

/**
 * #262: every combination of the lab in `ccarp-notice-a-hidden-failure` (32). The expected rows come
 * from a small model of the bank, so the texts, the count in the result line and the goal can't
 * drift from the story.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Seen = 'same_day' | 'weeks' | 'never';

interface Setup {
  stop: boolean;
  tools: boolean;
  sample: boolean;
  counting: 'one_total' | 'each_apart';
  shown: 'page' | 'message';
}

const ASSET_FILE = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/assets/ccarp-search-and-uptime/ccarp_hidden_signals_lab.yaml'
);

function openLab() {
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(ASSET_FILE, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('ccarp_hidden_signals_lab is not a guess_and_run lab');
  }
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  return { lab: asset.lab as GuessAndRunLab, newPlayer };
}

const ALL: Setup[] = [false, true].flatMap((stop) =>
  [false, true].flatMap((tools) =>
    [false, true].flatMap((sample) =>
      (['one_total', 'each_apart'] as const).flatMap((counting) =>
        (['page', 'message'] as const).map((shown) => ({ stop, tools, sample, counting, shown }))
      )
    )
  )
);

function settingsOf(setup: Setup) {
  return {
    watch: {
      stop_reasons: setup.stop,
      failed_tools: setup.tools,
      live_sample: setup.sample,
    },
    counting: setup.counting,
    shown: setup.shown,
  };
}

/** What the team sees. A number shows a small agent only when that agent is counted apart. */
function model(setup: Setup) {
  const told: Seen = setup.shown === 'message' ? 'same_day' : 'weeks';
  const apart = setup.counting === 'each_apart';
  const lookup: Seen = setup.tools && apart ? told : 'never';
  const cutOff: Seen = setup.stop && apart ? told : setup.sample ? 'weeks' : 'never';
  const oldData: Seen = setup.sample ? told : 'never';
  const falseAlarms =
    setup.shown === 'message' && !apart && (setup.stop || setup.tools) ? 3 : 0;
  return { lookup, cutOff, oldData, falseAlarms };
}

const STARTS_WITH: Record<Seen, string> = {
  same_day: 'Seen the same day',
  weeks: 'Seen after weeks',
  never: 'Never seen',
};

function run(setup: Setup, guess = 'none_seen') {
  const { lab, newPlayer } = openLab();
  const settings = settingsOf(setup);
  const player = newPlayer();
  player.act({ type: 'run' }, { settings, guess });
  const shown = player.screen.run!;
  expect(shown).toEqual(evaluateRun(lab, { settings, guess, previous: null }));
  expect(player.completed).toBe(shown.goalReached);
  return shown;
}

describe('ccarp_hidden_signals_lab: 2 x 2 x 2 x 2 x 2 = 32 combinations', () => {
  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(ALL).toHaveLength(32);
    expect(dryRun.played).toHaveLength(32 + 1);
  });

  it('opens with nothing ticked, and no failure is seen', () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual(
      settingsOf({ stop: false, tools: false, sample: false, counting: 'one_total', shown: 'page' })
    );
    player.act({ type: 'run' }, { guess: 'none_seen' });
    const shown = player.screen.run!;
    expect(shown.goalReached).toBe(false);
    expect(Object.fromEntries(Object.entries(shown.rows).map(([id, r]) => [id, r.right]))).toEqual({
      lookup_fails: false,
      cut_off: false,
      old_data: false,
      false_alarms: true,
    });
  });

  it.each(ALL)(
    'stop $stop, tools $tools, sample $sample, $counting, $shown',
    (setup) => {
      const expected = model(setup);
      const shown = run(setup);
      const failures = [
        ['lookup_fails', expected.lookup],
        ['cut_off', expected.cutOff],
        ['old_data', expected.oldData],
      ] as const;

      for (const [rowId, seen] of failures) {
        expect(shown.rows[rowId].text.startsWith(STARTS_WITH[seen]), rowId).toBe(true);
        expect(shown.rows[rowId].right, rowId).toBe(seen === 'same_day');
      }
      const alarms = expected.falseAlarms === 0 ? 'None:' : `${expected.falseAlarms}:`;
      expect(shown.rows.false_alarms.text.startsWith(alarms)).toBe(true);
      expect(shown.rows.false_alarms.right).toBe(expected.falseAlarms === 0);

      const sameDay = failures.filter(([, seen]) => seen === 'same_day').length;
      expect(shown.line).toBe(
        `Seen the same day: ${sameDay} of 3. False alarms: ${expected.falseAlarms || 'none'}.`
      );
      expect(shown.goalReached).toBe(sameDay === 3 && expected.falseAlarms === 0);
    }
  );

  it('has one winner: all three records, each agent apart, as a message', () => {
    const winners = ALL.filter((setup) => run(setup).goalReached);
    expect(winners).toEqual([
      { stop: true, tools: true, sample: true, counting: 'each_apart', shown: 'message' },
    ]);
  });
});
