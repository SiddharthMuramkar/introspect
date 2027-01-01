import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * Ticket #278: every combination of the lab of `ccdvp-find-the-full-limit`, worked out from the
 * rules of the official rate limits page, and the sums in its other widgets.
 *   - Step 2 (`ccdvp_limit_cure_that_fits`): 3 x 2 = 6
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const LAB = 'ccdvp_limit_cure_that_fits';

function readAsset(assetId: string): WidgetAssetDocument {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccdv-p/assets/ccdvp-reliability/${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function open(): Player {
  return createLabPlayer(readAsset(LAB) as LabAsset) as unknown as Player;
}

const INPUT_CHANGES = ['as_it_is', 'batch_share', 'cache_rules'] as const;
const ANSWER_LENGTHS = ['normal', 'tight'] as const;
type InputChange = (typeof INPUT_CHANGES)[number];
type AnswerLength = (typeof ANSWER_LENGTHS)[number];

function run(input_change: InputChange, answer_length: AnswerLength) {
  const player = open();
  player.act({ type: 'run' }, { settings: { input_change, answer_length }, guess: 'few' });
  expect(player.completed).toBe(player.screen.run!.goalReached);
  return player.screen.run!;
}

const LIMITS = { requests: 1_000, tokensIn: 2_000_000, tokensOut: 400_000 };
const ARRIVING = { normal_day: 600, tax_day: 900 };

/** One minute: tokens read from the cache don't count, and a batch has limits of its own. */
function minute(arriving: number, input: InputChange, length: AnswerLength) {
  const inPerRequest = input === 'cache_rules' ? 8_000 - 6_500 : 8_000;
  const outPerRequest = length === 'tight' ? 250 : 500;
  const batched = input === 'batch_share' ? arriving * 0.1 : 0;
  const live = arriving - batched;
  const answered = Math.min(
    live,
    LIMITS.requests,
    Math.floor(LIMITS.tokensIn / inPerRequest),
    Math.floor(LIMITS.tokensOut / outPerRequest)
  );
  return {
    batched,
    live,
    answered,
    refused: live - answered,
    inPerRequest,
    outPerRequest,
    tokensIn: answered * inPerRequest,
    tokensOut: answered * outPerRequest,
  };
}

const number = (value: number) => value.toLocaleString('en-US');

describe('Find the limit that holds you back: QA dry runs', () => {
  it.each([
    'ccdvp_limit_read_the_limit',
    LAB,
    'ccdvp_limit_batch_limits',
    'ccdvp_limit_read_every_row',
  ])('%s passes the dry run', (assetId) => {
    const report = runWidgetAssetQaDryRun(readAsset(assetId));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe('Step 2: use the cure that fits the limit (6 combinations)', () => {
  it('opens with nothing changed', () => {
    expect(open().draft.settings).toEqual({ input_change: 'as_it_is', answer_length: 'normal' });
  });

  it('shows the worked-out minute in every row, and one combination wins', () => {
    const goals: string[] = [];
    for (const input of INPUT_CHANGES) {
      for (const length of ANSWER_LENGTHS) {
        const key = `${input}|${length}`;
        const result = run(input, length);

        for (const day of ['normal_day', 'tax_day'] as const) {
          const { batched, answered, refused } = minute(ARRIVING[day], input, length);
          const row = result.rows[day];
          expect(row.right, `${key} ${day}`).toBe(refused === 0);
          expect(row.text, `${key} ${day}`).toBe(
            refused === 0
              ? `All ${answered} get an answer.`
              : `${batched ? `${batched} go to the batch, ` : ''}${answered} get an answer, ${refused} get a 429.`
          );
        }

        // The three limits on tax day. A limit is full when it is used up and people are refused.
        const tax = minute(ARRIVING.tax_day, input, length);
        const inFull = tax.refused > 0 && tax.tokensIn === LIMITS.tokensIn;
        const outFull = tax.refused > 0 && tax.tokensOut === LIMITS.tokensOut;
        expect(inFull && outFull, key).toBe(false);
        expect(result.rows.tokens_in.right, key).toBe(!inFull);
        expect(result.rows.tokens_in.text, key).toBe(
          `${inFull ? 'Full' : number(tax.tokensIn)}: ${tax.answered} requests with ${number(tax.inPerRequest)} tokens each.`
        );
        expect(result.rows.tokens_out.right, key).toBe(!outFull);
        expect(result.rows.tokens_out.text, key).toBe(
          `${outFull ? 'Full' : number(tax.tokensOut)}: ${tax.answered} answers with ${tax.outPerRequest} tokens each.`
        );
        expect(tax.live, key).toBeLessThan(LIMITS.requests);
        expect(result.rows.requests.right, key).toBe(true);
        expect(result.rows.requests.text, key).toBe(
          `${tax.live} ${tax.batched ? 'without the batch' : 'arrive'}, so there is room for ${LIMITS.requests - tax.live} more.`
        );

        const right = Object.values(result.rows).filter((row) => row.right).length;
        expect(result.line, key).toMatch(new RegExp(`^${right} of 5 right\\.`));
        expect(result.goalReached, key).toBe(right === 5);
        if (result.goalReached) goals.push(key);
      }
    }
    expect(goals).toEqual(['cache_rules|tight']);
  });

  it('shows why shorter answers help just after the tokens in have room', () => {
    const answered = (input: InputChange, length: AnswerLength) =>
      minute(ARRIVING.tax_day, input, length).answered;
    expect(answered('as_it_is', 'tight')).toBe(answered('as_it_is', 'normal'));
    expect(answered('cache_rules', 'tight')).toBeGreaterThan(answered('cache_rules', 'normal'));
    expect(run('as_it_is', 'tight').line).toContain('no extra request');
  });

  it('turns the row for tokens out red after the cache alone, and names the next limit at the win', () => {
    expect(run('as_it_is', 'normal').rows.tokens_out.right).toBe(true);
    expect(run('cache_rules', 'normal').rows.tokens_out.right).toBe(false);

    const tax = minute(ARRIVING.tax_day, 'cache_rules', 'tight');
    const used = {
      requests: tax.live / LIMITS.requests,
      tokensIn: tax.tokensIn / LIMITS.tokensIn,
      tokensOut: tax.tokensOut / LIMITS.tokensOut,
    };
    expect(Math.max(...Object.values(used))).toBe(used.requests);
    expect(run('cache_rules', 'tight').note).toContain('Requests: 900 of 1,000');
  });

  it('says how much of tax day would have to move to a batch', () => {
    const { answered } = minute(ARRIVING.tax_day, 'as_it_is', 'normal');
    expect(run('batch_share', 'normal').why).toContain(
      `${ARRIVING.tax_day - answered} of the ${ARRIVING.tax_day}`
    );
  });
});

describe('Sums in the other widgets', () => {
  it('Step 1: the tokens in are the one limit that is nearly full', () => {
    const asset = readAsset('ccdvp_limit_read_the_limit');
    if (asset.widget_kind !== 'concept_check') throw new Error('not a concept check');
    const used = [...asset.code_snippet!.matchAll(/([\d,]+) of ([\d,]+)\s+(\d+)%/g)].map((m) => {
      const [value, limit] = [m[1], m[2]].map((text) => Number(text.replaceAll(',', '')));
      expect(Math.round((value / limit) * 100)).toBe(Number(m[3]));
      return Number(m[3]);
    });
    expect(used).toEqual([30, 98, 20]);
  });

  it('Step 3: done and expired rows add up, and the queue holds the Scale tier limit', () => {
    expect(380_000 + 120_000).toBe(500_000);
    expect(JSON.stringify(readAsset('ccdvp_limit_batch_limits'))).toMatch(
      /500,000 rows.*380,000 rows.*120,000 have expired/
    );
  });

  it('Step 4: the rows add up, and 400 live requests at the slow pace are done by 6:50', () => {
    const asset = readAsset('ccdvp_limit_read_every_row');
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
    expect(asset.stages).toHaveLength(3);
    expect(19_550 + 50 + 400).toBe(20_000);
    expect(asset.stages[0].prompt_markdown).toContain('19,550 rows are `succeeded`, 50 are `errored` and 400 are `expired`');
    expect(10 + 400 / 10).toBe(50);
    expect(asset.stages[2].prompt_markdown).toContain("It's 6:10 a.m.");
    const pace = asset.stages[2].choices.find((choice) => choice.choice_id === 'steady_pace')!;
    expect(pace.label).toContain('10 a minute');
    expect(pace.consequence_markdown).toContain('At 6:50 a.m.');
    // One low-risk way out per decision.
    for (const stage of asset.stages) {
      expect(stage.choices.filter((choice) => choice.risk_level === 'low')).toHaveLength(1);
    }
  });
});
