import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { ConceptCheckAssetSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';

/** Ticket #280: every combination and round of the returns desk lab (2^4), both decisions of the
 * walkthrough, and the sums behind the tables of `ccdvp-let-the-numbers-decide`. */

const ASSETS = path.resolve(
  process.cwd(),
  'content/courses/ccdv-p/assets/ccdvp-agent-teams'
);
const readAsset = (id: string) =>
  WidgetAssetSchema.parse(parseYaml(fs.readFileSync(path.join(ASSETS, `${id}.yaml`), 'utf8')));

type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
const FACTS = ['refunds', 'stuck', 'agent_steps', 'rival'] as const;
type FactId = (typeof FACTS)[number];
type Facts = Record<FactId, FactState>;
const ANSWERS = ['more_freedom', 'into_code', 'repair', 'no_change'];
const letterOf = (answerId: string) => 'ABCD'[ANSWERS.indexOf(answerId)];

const START: Facts = { refunds: 'start', stuck: 'start', agent_steps: 'start', rival: 'start' };
const flip = (facts: Facts, id: FactId): Facts => ({
  ...facts,
  [id]: facts[id] === 'start' ? 'other' : 'start',
});
const ALL = Array.from({ length: 16 }, (_, bits) =>
  Object.fromEntries(FACTS.map((id, i) => [id, bits & (1 << i) ? 'other' : 'start']))
) as Facts[];

/** The order that the first sentence of the case states: wrong refunds, stuck returns, costs. */
function expectedBest(facts: Facts): string {
  if (facts.refunds === 'other') return 'repair';
  if (facts.stuck === 'other') return 'more_freedom';
  if (facts.agent_steps === 'start') return 'into_code';
  return 'no_change';
}

const asset = readAsset('ccdvp_numbers_direction_lab');
if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
  throw new Error('ccdvp_numbers_direction_lab is not a change_a_fact lab');
}
const lab: ChangeAFactLab = asset.lab;
const newPlayer = () => createLabPlayer(asset) as unknown as Player;

describe('ccdvp_numbers_direction_lab: 2 × 2 × 2 × 2 = 16 combinations', () => {
  it('gives the best answer of the rule in every combination, and a reason that is true there', () => {
    const seen: Record<string, number> = {};
    for (const facts of ALL) {
      const label = JSON.stringify(facts);
      const { best, why } = findBestAnswer(lab, facts);
      expect(best, label).toBe(expectedBest(facts));
      seen[best] = (seen[best] ?? 0) + 1;

      // Another shop's design never changes the answer.
      expect(findBestAnswer(lab, flip(facts, 'rival')).best, label).toBe(best);
      // A reason may name only what this combination shows.
      if (/\bsix agents\b|\bteam costs\b/i.test(why)) expect(facts.rival, label).toBe('other');
      if (/five usual steps|same five steps/.test(why)) expect(facts.agent_steps, label).toBe('start');
      if (/stuck ones/.test(why)) expect(facts.stuck, label).toBe('other');
      if (/purchase date|missing date/.test(why)) expect(facts.refunds, label).toBe('other');
      if (/[Ff]ew returns get stuck/.test(why)) expect(facts.stuck, label).toBe('start');
    }
    expect(seen).toEqual({ repair: 8, more_freedom: 4, into_code: 2, no_change: 2 });
  });

  it('opens on B with nothing found, and passes the dry run', () => {
    const player = newPlayer();
    expect(player.completed).toBe(false);
    expect(player.screen.phase).toBe('find');
    expect(player.screen.bestAnswerId).toBe('into_code');
    expect(player.screen.answers.map((answer) => answer.id)).toEqual(ANSWERS);
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  it('accepts exactly the three sentences that decide at the start', () => {
    for (const sentence of lab.sentences) {
      const player = newPlayer();
      player.act({ type: 'click_sentence', sentenceId: sentence.id });
      const id = sentence.id as FactId;
      const decides = FACTS.includes(id) && expectedBest(flip(START, id)) !== 'into_code';
      expect(player.screen.solved, sentence.id).toBe(decides);
      expect(player.screen.reply?.tone, sentence.id).toBe(decides ? 'right' : 'wrong');
    }
  });

  it('has one solution in each round, and every reply names the answer that is best then', () => {
    let facts = START;
    const targets: string[] = [];
    for (const round of lab.rounds) {
      if (round.type === 'trick') {
        const before = expectedBest(facts);
        expect(round.switches).toBe('rival');
        facts = flip(facts, 'rival');
        expect(round.reply).toContain(`${letterOf(before)} stays the best answer`);
        targets.push('trick');
        continue;
      }
      const solutions = FACTS.filter((id) => expectedBest(flip(facts, id)) === round.target);
      expect(solutions, round.target).toHaveLength(1);
      expect(round.task).toContain(`so that ${letterOf(round.target)} becomes`);
      for (const id of FACTS) {
        const said = /\b([A-D]) (?:is|becomes|stays) the best answer/.exec(round.replies[id]);
        expect(said?.[1], `${round.target}/${id}`).toBe(letterOf(expectedBest(flip(facts, id))));
      }
      facts = flip(facts, solutions[0]);
      targets.push(round.target);
    }
    expect(targets).toEqual(['no_change', 'trick', 'more_freedom', 'repair']);
  });

  it('reaches the free play, where the player shows the same 16 answers', () => {
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'stuck' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'agent_steps', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'pick_answer', answerId: 'no_change' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'stuck', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'refunds', to: 'other' });
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    for (const facts of ALL) {
      for (const factId of FACTS) {
        if (player.screen.facts![factId].state !== facts[factId]) {
          player.act({ type: 'switch_fact', factId, to: facts[factId] });
        }
      }
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(expectedBest(facts));
    }
  });
});

describe('ccdvp_numbers_take_out_walkthrough: 3 × 3 = 9 paths', () => {
  it('leads every first choice to the second decision, with one good choice in each', () => {
    const walk = readAsset('ccdvp_numbers_take_out_walkthrough');
    if (walk.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
    const [first, second] = walk.stages;
    expect(walk.stages).toHaveLength(2);
    expect(first.choices.map((c) => c.next_stage_id)).toEqual(Array(3).fill(second.stage_id));
    expect(second.choices.map((c) => c.next_stage_id)).toEqual(Array(3).fill(null));
    const good = walk.stages.map((s) => s.choices.filter((c) => c.risk_level === 'low'));
    expect(good.map((g) => g.map((c) => c.choice_id))).toEqual([
      ['without_reviewer'],
      ['reviewer_for_some'],
    ]);
    // Every path meets the second decision, so it can't lean on what was chosen first.
    expect(second.prompt_markdown).toMatch(/^Suppose /);
    // The prompt is one paragraph on screen: a list would run together.
    for (const stage of walk.stages) expect(stage.prompt_markdown.trim()).not.toContain('\n');
  });
});

/** The numbers of one table row, for example `[980, 980]`. */
function row(snippet: string, title: string, nth = 0): number[] {
  const lines = snippet.split('\n').filter((l) => l.trim().startsWith(title));
  const numbers = lines[nth]?.trim().slice(title.length).trim().split(/\s+/) ?? [];
  expect(numbers, title).toHaveLength(2);
  return numbers.map((n) => Number(n.replace(/[$,]/g, '')));
}
const cents = (x: number) => Math.round(x * 100) / 100;
const check = (id: string) => {
  const c = ConceptCheckAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSETS, `${id}.yaml`), 'utf8'))
  );
  const rightId = c.server_only.correct_option_ids[0];
  return {
    snippet: c.code_snippet!,
    right: c.options.find((o) => o.option_id === rightId)!.label,
    reasons: Object.values(c.server_only.per_option_rationales).join(' '),
  };
};

/** Cases that are right in all runs, plus the runs of the others, must add up to the runs that worked. */
function expectPossible(worked: number, always: number, cases: number, runs: number) {
  const rest = worked - always * runs;
  expect(rest).toBeGreaterThanOrEqual(0);
  expect(rest).toBeLessThanOrEqual((cases - always) * (runs - 1));
}

describe('ccdvp-let-the-numbers-decide: the tables', () => {
  it('Step 1: the agent pays three times as much per exchange, and most of its claims failed once', () => {
    const { snippet, right, reasons } = check('ccdvp_numbers_cost_check');
    const [exchanges, claims] = [200, 50].map((cases, job) => {
      const worked = row(snippet, 'Runs that worked', job);
      const always = row(snippet, 'Cases right all 5 times', job);
      const cost = row(snippet, 'Cost of all runs', job);
      worked.forEach((w, i) => expectPossible(w, always[i], cases, 5));
      return { worked, always, each: cost.map((c, i) => cents(c / worked[i])) };
    });
    expect(exchanges.each).toEqual([0.04, 0.12]);
    expect(claims.each).toEqual([0.2, 0.2]);
    expect(exchanges.worked[0]).toBe(exchanges.worked[1]);
    expect(50 - claims.always[1]).toBe(29);
    expect(29).toBeGreaterThan(50 / 2);
    expect(claims.worked[1] / 250).toBe(0.84);
    expect(claims.always[1] / 50).toBe(0.42);
    expect([0, 1].map((i) => exchanges.worked[i] + claims.worked[i])).toEqual([1130, 1190]);
    for (const text of ['$0.04', '$0.12', '$0.20', '29 of 50', '21 of 50', '84%', '1,190 to 1,130']) {
      expect(reasons, text).toContain(text);
    }
    expect(right).toMatch(/only the claims, with a check/);
  });

  it('Quiz 1 and its twin: every time decides in one, at least once in the other', () => {
    const quiz = check('ccdvp_numbers_quiz_1');
    const lunches = row(quiz.snippet, 'Lunches that were right (of 200)');
    const everyDay = row(quiz.snippet, 'Schools right on all 5 days');
    lunches.forEach((w, i) => expectPossible(w, everyDay[i], 40, 5));
    expect(row(quiz.snippet, 'Cost of all runs').map((c, i) => cents(c / lunches[i]))).toEqual([0.05, 0.06]);
    expect(lunches[0]).toBeGreaterThan(lunches[1]);
    expect(everyDay[1]).toBeGreaterThan(everyDay[0]);
    expect(quiz.right).toMatch(/^The fixed steps: more schools/);

    const twin = check('ccdvp_numbers_quiz_1_twin');
    const names = row(twin.snippet, 'Good names (of 200)');
    const five = row(twin.snippet, 'Teas with 5 good names');
    const one = row(twin.snippet, 'Teas with at least 1 good name');
    names.forEach((n, i) => {
      const rest = n - five[i] * 5;
      const teas = one[i] - five[i];
      expect(rest).toBeGreaterThanOrEqual(teas);
      expect(rest).toBeLessThanOrEqual(teas * 4);
    });
    expect(row(twin.snippet, 'Cost of all runs').map((c, i) => cents(c / names[i]))).toEqual([0.1, 0.06]);
    expect(one[0]).toBeGreaterThan(one[1]);
    expect(twin.right).toMatch(/^The agent: more teas got at least one/);
  });

  it('Quiz 2 and its twin: a job breaks in one, and nothing does in the other', () => {
    const quiz = check('ccdvp_numbers_quiz_2');
    const all = row(quiz.snippet, 'Right answers (of 200)');
    const parties = row(quiz.snippet, 'Right, birthday parties (of 25)');
    expect(all[1]).toBeGreaterThan(all[0]);
    expect(parties[1]).toBeLessThan(parties[0]);
    expect(all.map((n, i) => n - parties[i])).toEqual([157, 169]);
    expect(quiz.right).toMatch(/^Find out what the planner did/);

    const twin = check('ccdvp_numbers_quiz_2_twin');
    const plans = row(twin.snippet, 'Right plans (of 200)');
    const groups = row(twin.snippet, 'Right plans for groups (of 25)');
    const cost = row(twin.snippet, 'Cost of one right plan');
    expect(plans[1]).toBeGreaterThan(plans[0]);
    expect(groups[1]).toBe(groups[0]);
    expect(cents(cost[0] - cost[1])).toBe(0.05);
    expect(twin.right).toMatch(/^Take the reviewer out for a few live bookings first/);
  });
});
