import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #269: every combination of both labs in ccarp-keep-each-data-rule, and its walkthrough. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Settings = GuessAndRunDraft['settings'];

const ASSETS = path.resolve(process.cwd(), 'content/courses/ccar-p/assets/ccarp-rules-and-risks');
const BOTH = [false, true] as const;

function readAsset(id: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSETS, `${id}.yaml`), 'utf8'))
  );
}

function openLab(id: string) {
  const asset = readAsset(id);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`Expected a guess_and_run lab in ${id}`);
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

/** Runs the settings in the pure lookup and in a played widget, and expects the same result. */
function run(opened: ReturnType<typeof openLab>, settings: Settings, guess: string) {
  const result = evaluateRun(opened.lab, { settings, guess, previous: null })!;
  const player = opened.newPlayer();
  player.act({ type: 'run' }, { settings, guess });
  expect(player.screen.run, JSON.stringify(settings)).toEqual(result);
  expect(player.completed, JSON.stringify(settings)).toBe(result.goalReached);
  return result;
}

const rights = (result: ReturnType<typeof run>) =>
  Object.fromEntries(Object.entries(result.rows).map(([id, row]) => [id, row.right]));

describe('ccarp-keep-each-data-rule Step 2 lab (32 combinations)', () => {
  const opened = openLab('ccarp_data_rule_clause_lab');
  const all = BOTH.flatMap((us_only) =>
    BOTH.flatMap((zero_retention) =>
      BOTH.flatMap((swap_names) =>
        BOTH.flatMap((access_log) =>
          BOTH.map((marketplace) => ({
            us_only,
            zero_retention,
            swap_names,
            access_log,
            marketplace,
          }))
        )
      )
    )
  );

  it('plays every combination in the dry run without a problem', () => {
    const dryRun = guessAndRunForm.dryRun(opened.lab, opened.newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(all).toHaveLength(32);
    expect(dryRun.played).toHaveLength(32 + 1);
  });

  it('opens with zero data retention and the marketplace bill: one clause of four', () => {
    const player = opened.newPlayer();
    expect(player.draft.settings).toEqual({
      firm_controls: {
        us_only: false,
        zero_retention: true,
        swap_names: false,
        access_log: false,
        marketplace: true,
      },
    });
    const result = run(opened, player.draft.settings, 'two_or_three');
    expect(result.line).toBe('Clauses met: 1 of 4.');
    expect(rights(result)).toEqual({
      clause_where: false,
      clause_keep: true,
      clause_names: false,
      clause_who: false,
    });
  });

  it('gives each clause its own control, and the marketplace bill none', () => {
    const winners: unknown[] = [];
    for (const ticks of all) {
      const name = JSON.stringify(ticks);
      const result = run(opened, { firm_controls: ticks }, 'all_four');
      const expected = {
        clause_where: ticks.us_only,
        clause_keep: ticks.zero_retention,
        clause_names: ticks.swap_names,
        clause_who: ticks.access_log,
      };
      expect(rights(result), name).toEqual(expected);
      const met = Object.values(expected).filter(Boolean).length;
      expect(result.line, name).toBe(`Clauses met: ${met} of 4.`);
      expect(result.goalReached, name).toBe(met === 4);
      for (const row of Object.values(result.rows)) {
        expect(row.text, name).toMatch(row.right ? /^Met.*Proof: / : /^Open\. /);
      }
      // A reason names the marketplace only while it is ticked. The last one sums up how you pay.
      if (!ticks.marketplace) expect(result.why, name).not.toMatch(/marketplace/i);
      if (met === 1 && ticks.marketplace) expect(result.why, name).toMatch(/^Two controls, but one/);
      // No text speaks of a control that isn't ticked.
      const texts = Object.values(result.rows).map((row) => row.text);
      if (!ticks.zero_retention) expect(texts.join(' '), name).not.toMatch(/The agreement/);
      if (!ticks.us_only) expect(texts.join(' '), name).not.toMatch(/The US setting|in the US/);
      if (!ticks.swap_names) expect(texts.join(' '), name).not.toMatch(/Placeholders/);
      if (!ticks.marketplace) expect(texts.join(' '), name).not.toMatch(/marketplace|bill/);
      if (result.goalReached) winners.push(ticks);
    }
    expect(winners).toEqual(
      [false, true].map((marketplace) => ({
        us_only: true,
        zero_retention: true,
        swap_names: true,
        access_log: true,
        marketplace,
      }))
    );
  });
});

describe('ccarp-keep-each-data-rule Step 3 lab (12 combinations)', () => {
  const opened = openLab('ccarp_data_rule_copies_lab');
  const all = (['standard', 'zero_retention'] as const).flatMap((agreement) =>
    (['batch', 'uploaded', 'inline'] as const).flatMap((route) =>
      (['full_text', 'ids_only'] as const).map((app_log) => ({ agreement, route, app_log }))
    )
  );

  it('plays every combination in the dry run without a problem', () => {
    const dryRun = guessAndRunForm.dryRun(opened.lab, opened.newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(all).toHaveLength(12);
    expect(dryRun.played).toHaveLength(12 + 1);
  });

  it('opens with an agreement that does not cover the batch', () => {
    const player = opened.newPlayer();
    expect(player.draft.settings).toEqual({
      agreement: 'zero_retention',
      route: 'batch',
      app_log: 'ids_only',
    });
    const result = run(opened, player.draft.settings, 'nowhere');
    expect(rights(result)).toEqual({ provider_copy: false, own_copy: true, auditor_proof: false });
    expect(result.rows.provider_copy.text).toContain('29 days');
  });

  it('keeps no copy in exactly one combination, and uploading the file is no way out', () => {
    const winners: unknown[] = [];
    for (const settings of all) {
      const name = JSON.stringify(settings);
      const { agreement, route, app_log } = settings;
      const result = run(opened, settings, 'nowhere');
      const provider = agreement === 'zero_retention' && route === 'inline';
      const own = app_log === 'ids_only';
      expect(rights(result), name).toEqual({
        provider_copy: provider,
        own_copy: own,
        auditor_proof: provider && own,
      });
      const sure = !(agreement === 'standard' && route === 'inline');
      const copies = Number(!provider) + Number(!own);
      expect(result.line, name).toMatch(
        copies === 0
          ? /^No copy is left\.$/
          : copies === 1
            ? sure
              ? /^One copy is left: /
              : /^A copy may be left: /
            : sure
              ? /^Two copies are left: /
              : /^Copies may be left in two places\.$/
      );
      if (copies === 1) {
        expect(result.line, name).toContain(provider ? 'in your own app' : 'at Anthropic');
      }
      const text = result.rows.provider_copy.text;
      if (route === 'batch') expect(text, name).toContain('29 days');
      if (route === 'uploaded') expect(text, name).toContain('until you delete the file');
      if (agreement === 'standard') expect(text, name).not.toContain('The agreement');
      if (result.goalReached) winners.push(settings);
    }
    expect(winners).toEqual([
      { agreement: 'zero_retention', route: 'inline', app_log: 'ids_only' },
    ]);
  });

  it('says at the goal that Claude Opus 5.6 needs more than the agreement', () => {
    const settings = { agreement: 'zero_retention', route: 'inline', app_log: 'ids_only' };
    expect(run(opened, settings, 'nowhere').note).toContain('Claude Opus 5.6');
  });
});

describe('ccarp-keep-each-data-rule walkthrough, quiz and twins', () => {
  it('has four decisions in a row, each with one low-risk choice', () => {
    const asset = readAsset('ccarp_data_rule_one_person');
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('Expected a walkthrough');
    expect(asset.stages).toHaveLength(4);
    asset.stages.forEach((stage, i) => {
      const next = asset.stages[i + 1]?.stage_id ?? null;
      expect(stage.choices.map((choice) => choice.next_stage_id)).toEqual([next, next, next]);
      expect(stage.choices.filter((choice) => choice.risk_level === 'low')).toHaveLength(1);
    });
    // The guide difference on access logs links to this Step, so both ways to meet it say it.
    const flagged = asset.stages[2].choices.filter((choice) =>
      /no prompts and no replies, unless a message was flagged/.test(
        `${choice.consequence_markdown} ${choice.tradeoff_note}`.replace(/\s+/g, ' ')
      )
    );
    expect(flagged.map((choice) => choice.choice_id)).toEqual(['record_nothing', 'record_ids']);
  });

  it.each([1, 2, 3])('pairs quiz %i with a twin on the same Step', (n) => {
    const quiz = readAsset(`ccarp_data_rule_quiz_${n}`);
    const twin = readAsset(`ccarp_data_rule_quiz_${n}_twin`);
    if (quiz.widget_kind !== 'concept_check' || twin.widget_kind !== 'concept_check') {
      throw new Error('Expected concept checks');
    }
    expect(twin.twin_of_asset_id).toBe(quiz.asset_id);
    expect(twin.covers_beat_id).toBe(quiz.covers_beat_id);
    for (const check of [quiz, twin]) {
      const lengths = check.options.map((option) => option.label.length);
      expect(Math.max(...lengths) - Math.min(...lengths), check.asset_id).toBeLessThanOrEqual(15);
      expect(check.options).toHaveLength(4);
      expect(check.server_only.correct_option_ids).toHaveLength(1);
    }
  });
});
