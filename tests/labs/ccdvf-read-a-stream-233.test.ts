import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { listCombinations, settingsForValues, variableDomains } from '@/lib/labs/shared/settings';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/**
 * Ticket #233: every combination (12 + 12) of the two What-if Labs in `ccdvf-read-a-stream`.
 * The rules below come from the streaming docs, not from the result tables in the YAML.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Values = Record<string, string>;
type RowRules = Record<string, (values: Values) => { right: boolean; says: RegExp }>;

const ASSETS_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-f/assets/ccdvf-requests');

function openLab(assetId: string) {
  const raw = fs.readFileSync(path.join(ASSETS_DIR, `${assetId}.yaml`), 'utf8');
  const asset = WidgetAssetSchema.parse(parseYaml(raw));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

const END_LAB_RULES: RowRules = {
  boiled_eggs: () => ({ right: true, says: /whole recipe is on the page/ }),
  apple_pie: (v) =>
    v.ends_on === 'message_stop'
      ? { right: true, says: /both blocks/ }
      : { right: false, says: /page stays empty/ },
  wedding_cake: (v) => {
    if (v.ends_on === 'first_block_stop') return { right: false, says: /never read the `stop_reason`/ };
    if (v.at_max_tokens === 'cut_off_note') return { right: true, says: /note says so/ };
    return v.at_max_tokens === 'resend'
      ? { right: false, says: /same output limit/ }
      : { right: false, says: /looks complete/ };
  },
  pancakes: (v) =>
    v.unknown_event === 'skip'
      ? { right: true, says: /skipped `ping`/ }
      : { right: false, says: /Only half/ },
};

const RECOVERY_LAB_RULES: RowRules = {
  overloaded: (v) => {
    if (v.half_text === 'keep_continue') return { right: true, says: /4 steps stay/ };
    return v.half_text === 'start_over'
      ? { right: false, says: /4 steps disappear/ }
      : { right: false, says: /as the whole answer/ };
  },
  lost_connection: (v) => {
    if (v.check_stop === 'false') return { right: false, says: /saw no error.*as the whole answer/ };
    if (v.half_text === 'keep_continue') return { right: true, says: /`message_stop` is missing.*stay/ };
    return v.half_text === 'start_over'
      ? { right: false, says: /`message_stop` is missing.*disappear/ }
      : { right: false, says: /`message_stop` is missing.*as complete/ };
  },
  machine_booking: (v) =>
    v.half_tool === 'drop'
      ? { right: true, says: /Nothing was booked/ }
      : { right: false, says: /without a day/ },
};

const LABS = [
  {
    assetId: 'ccdvf_stream_end_lab',
    rules: END_LAB_RULES,
    startSettings: { ends_on: 'first_block_stop', at_max_tokens: 'do_nothing', unknown_event: 'skip' },
    failsAtStart: ['apple_pie', 'wedding_cake'],
    onlyGoal: { ends_on: 'message_stop', at_max_tokens: 'cut_off_note', unknown_event: 'skip' },
  },
  {
    assetId: 'ccdvf_stream_recovery_lab',
    rules: RECOVERY_LAB_RULES,
    // On purpose: one single fault, which looks like a finished answer.
    startSettings: { half_text: 'keep_continue', half_tool: 'drop', at_the_end: { check_stop: false } },
    failsAtStart: ['lost_connection'],
    onlyGoal: { half_text: 'keep_continue', half_tool: 'drop', check_stop: 'true' },
  },
] as const;

describe('ccdvf-read-a-stream: both What-if Labs in every combination (#233)', () => {
  for (const { assetId, rules, startSettings, failsAtStart, onlyGoal } of LABS) {
    describe(assetId, () => {
      const { lab, newPlayer } = openLab(assetId);
      const guess = lab.guess.options[0].id;

      it('plays every path of the form without a problem', () => {
        const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
        expect(dryRun.problems).toEqual([]);
        expect(dryRun.played).toHaveLength(12 + 1);
      });

      it('opens on the settings of the ticket and fails only the intended rows', () => {
        const player = newPlayer();
        expect(player.draft.settings).toEqual(startSettings);
        player.act({ type: 'run' }, { guess });
        const wrong = Object.entries(player.screen.run!.rows)
          .filter(([, row]) => !row.right)
          .map(([id]) => id);
        expect(wrong).toEqual(failsAtStart);
        expect(player.completed).toBe(false);
      });

      it('gives the right outcome and a true count in all 12 combinations, with one goal', () => {
        const combinations = listCombinations(variableDomains(lab.controls));
        expect(combinations).toHaveLength(12);
        expect(lab.rows.map((row) => row.id)).toEqual(Object.keys(rules));

        const goals: Values[] = [];
        for (const values of combinations) {
          const label = JSON.stringify(values);
          const player = newPlayer();
          player.act({ type: 'run' }, { settings: settingsForValues(lab.controls, values), guess });
          const run = player.screen.run!;

          let rightCount = 0;
          for (const [rowId, rule] of Object.entries(rules)) {
            const expected = rule(values);
            expect(run.rows[rowId].right, `${rowId} ${label}`).toBe(expected.right);
            expect(run.rows[rowId].text, `${rowId} ${label}`).toMatch(expected.says);
            if (expected.right) rightCount += 1;
          }

          const total = lab.rows.length;
          expect(run.line, label).toBe(
            rightCount === total ? `All ${total} went right.` : `${rightCount} of ${total} went right.`
          );
          expect(run.goalReached, label).toBe(rightCount === total);
          expect(player.completed, label).toBe(rightCount === total);
          if (run.goalReached) goals.push(values);
        }
        expect(goals).toEqual([onlyGoal]);
      });
    });
  }
});
