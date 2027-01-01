import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #257: every combination of both labs in ccarp-who-does-each-part (Step 2: 16, Step 4: 54). */

function readAsset(assetId: string) {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccar-p/assets/ccarp-who-does-what/${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

const gradeAsset = readAsset('ccarp_parts_grade_lab');
if (gradeAsset.widget_kind !== 'what_if_lab' || gradeAsset.lab.form !== 'change_a_fact') {
  throw new Error('ccarp_parts_grade_lab is not a change_a_fact lab');
}
const gradeLab = gradeAsset.lab;

const hallsAsset = readAsset('ccarp_parts_halls_lab');
if (hallsAsset.widget_kind !== 'what_if_lab' || hallsAsset.lab.form !== 'guess_and_run') {
  throw new Error('ccarp_parts_halls_lab is not a guess_and_run lab');
}
const hallsLab = hallsAsset.lab;

const FACTS = ['live_talk', 'serious_harm', 'cant_undo', 'says_97'] as const;
type FactId = (typeof FACTS)[number];
type Facts = Record<FactId, FactState>;
const ANSWERS = ['claude_alone', 'claude_prepares', 'person_does'];

const FACTS_AT_START: Facts = {
  live_talk: 'start',
  serious_harm: 'start',
  cant_undo: 'start',
  says_97: 'start',
};

/** The rule of the Step. The sentence on undoing opens harmless, so "other" means nobody can undo it. */
function expectedBest(facts: Facts): string {
  if (facts.live_talk === 'start') return 'person_does';
  if (facts.serious_harm === 'start' || facts.cant_undo === 'other') return 'claude_prepares';
  return 'claude_alone';
}

const flip = (facts: Facts, id: FactId): Facts => ({
  ...facts,
  [id]: facts[id] === 'start' ? 'other' : 'start',
});

const letterOf = (answerId: string) => 'ABC'[ANSWERS.indexOf(answerId)];

const allFacts = Array.from({ length: 16 }, (_, bits) =>
  Object.fromEntries(FACTS.map((id, i) => [id, bits & (1 << i) ? 'other' : 'start']))
) as Facts[];

describe('ccarp-who-does-each-part Step 2 lab (16 combinations)', () => {
  type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
  const newPlayer = () => createLabPlayer(gradeAsset) as unknown as Player;

  it('gives the best answer of the rule, and the 97% never changes it', () => {
    const seen: Record<string, number> = {};
    for (const facts of allFacts) {
      const name = JSON.stringify(facts);
      const row = findBestAnswer(gradeLab, facts);
      expect(row.best, name).toBe(expectedBest(facts));
      expect(findBestAnswer(gradeLab, flip(facts, 'says_97')).best, name).toBe(row.best);
      if (row.why.includes('97%')) expect(facts.says_97, name).toBe('other');
      if (row.why.includes('homework')) expect(facts.serious_harm, name).toBe('other');
      if (row.why.includes('university')) expect(facts.serious_harm, name).toBe('start');
      seen[row.best] = (seen[row.best] ?? 0) + 1;
    }
    expect(seen).toEqual({ claude_alone: 2, claude_prepares: 6, person_does: 8 });
  });

  it('opens on a person, and only the sentence about the talk decides that', () => {
    const player = newPlayer();
    expect(player.screen.bestAnswerId).toBe('person_does');
    expect(player.screen.answers.map((answer) => answer.id)).toEqual(ANSWERS);
    expect(player.completed).toBe(false);
    expect(changeAFactForm.dryRun(gradeLab, newPlayer).problems).toEqual([]);
    for (const sentence of gradeLab.sentences) {
      const tryOne = newPlayer();
      tryOne.act({ type: 'click_sentence', sentenceId: sentence.id });
      expect(tryOne.screen.solved, sentence.id).toBe(sentence.id === 'live_talk');
    }
  });

  it('names the answer that is best after each click, in every round', () => {
    // The last round has two ways back to B: serious harm, or a grade that nobody can change.
    const solutions: Record<number, FactId[]> = {
      0: ['live_talk'],
      2: ['serious_harm'],
      3: ['serious_harm', 'cant_undo'],
    };
    let facts = FACTS_AT_START;
    gradeLab.rounds.forEach((round, i) => {
      if (round.type === 'trick') {
        expect([i, round.switches]).toEqual([1, 'says_97']);
        const before = expectedBest(facts);
        facts = flip(facts, 'says_97');
        expect(expectedBest(facts)).toBe(before);
        expect(round.reply).toContain(`${letterOf(before)} stays the best answer`);
        return;
      }
      expect(round.task).toContain(`so that ${letterOf(round.target)} becomes`);
      const solving = FACTS.filter((id) => expectedBest(flip(facts, id)) === round.target);
      expect(solving, `round ${i}`).toEqual(solutions[i]);
      for (const id of FACTS) {
        const said = /\b([A-C]) (is|becomes|stays) the best answer/.exec(round.replies[id]);
        const after = expectedBest(flip(facts, id));
        expect(said?.[1], `round ${i}, ${id}`).toBe(letterOf(after));
        if (said?.[2] === 'stays') expect(after).toBe(expectedBest(facts));
      }
      facts = flip(facts, solving[0]);
    });
  });

  it('shows the same 16 answers in the free play', () => {
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'live_talk' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'live_talk', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'pick_answer', answerId: 'claude_prepares' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'serious_harm', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'cant_undo', to: 'other' });
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    for (const facts of allFacts) {
      for (const factId of FACTS) {
        if (player.screen.facts![factId].state !== facts[factId]) {
          player.act({ type: 'switch_fact', factId, to: facts[factId] });
        }
      }
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(expectedBest(facts));
    }
  });
});

describe('ccarp-who-does-each-part Step 4 lab (54 combinations)', () => {
  type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
  const newPlayer = () => createLabPlayer(hallsAsset) as unknown as Player;

  const WHO = ['claude', 'shared', 'person'] as const;
  /** Days of work for Ms. Ortiz. */
  const DAYS = {
    sort: { claude: 0, shared: 2, person: 3 },
    plan: { claude: 0, shared: 1, person: 3 },
    take: { claude: 0, shared: 1, person: 3 },
  };
  const allSettings = WHO.flatMap((sort) =>
    WHO.flatMap((plan) =>
      WHO.flatMap((take) =>
        [true, false].map((claude_reminds) => ({
          sort,
          plan,
          take,
          reminder_group: { claude_reminds },
        }))
      )
    )
  );

  it('plays every combination in the dry run without a problem', () => {
    const dryRun = guessAndRunForm.dryRun(hallsLab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings).toHaveLength(54);
    expect(dryRun.played).toHaveLength(54 + 1);
  });

  it('opens with a person on all four parts: no harm, 11 days, no reasons written down', () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      sort: 'person',
      plan: 'person',
      take: 'person',
      reminder_group: { claude_reminds: false },
    });
    player.act({ type: 'run' }, { guess: 'one_or_two' });
    const run = player.screen.run!;
    expect(run.goalReached).toBe(false);
    expect(run.line).toBe('Check marks: 1 of 3.');
    expect(run.rows.no_harm.right).toBe(true);
    expect(run.rows.fast_answer).toMatchObject({ right: false });
    expect(run.rows.fast_answer.text).toMatch(/^11 days\./);
    expect(run.rows.explained).toMatchObject({ right: false });
    expect(run.rows.explained.text).toContain('no reasons');
  });

  it('gives the right rows, days, count and goal for each combination', () => {
    const goals: unknown[] = [];
    for (const settings of allSettings) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(hallsLab, { settings, guess: 'all_three', previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'all_three' });
      expect(player.screen.run, name).toEqual(run);

      const { sort, plan, take, reminder_group } = settings;
      const days =
        DAYS.sort[sort] +
        DAYS.plan[plan] +
        DAYS.take[take] +
        (reminder_group.claude_reminds ? 0 : 2);
      const unread = days > 5;
      const expected = {
        no_harm: take === 'person' || (take === 'shared' && !unread),
        fast_answer: days <= 3,
        explained: plan !== 'claude' && take !== 'claude' && !unread,
      };
      for (const [row, right] of Object.entries(expected)) {
        expect(run.rows[row].right, `${name} ${row}`).toBe(right);
      }
      const shownDays =
        days === 0 ? 'The same day.' : `${days} ${days === 1 ? 'day' : 'days'}.`;
      expect(run.rows.fast_answer.text.startsWith(shownDays), name).toBe(true);

      const right = Object.values(expected).filter(Boolean).length;
      expect(run.line, name).toBe(`Check marks: ${right} of 3.`);
      expect(run.goalReached, name).toBe(right === 3);
      if (run.goalReached) goals.push(settings);

      // The box and the rows tell the same story
      const said = [run.why, ...Object.values(run.rows).map((row) => row.text)].join(' ');
      if (/unread|without reading|no time to read/.test(said)) {
        expect(unread, name).toBe(true);
        // She can only sign unread what Claude prepared for her
        expect([plan, take], name).toContain('shared');
      }
      expect(/no reasons/.test(said), name).toBe(plan === 'person' && take === 'person');
      if (/she also spends days/.test(run.why)) {
        expect(sort !== 'claude' || !reminder_group.claude_reminds, name).toBe(true);
      }
      if (/other parts/.test(run.why)) expect(days, name).toBeGreaterThan(3);
    }
    expect(goals).toEqual([
      { sort: 'claude', plan: 'shared', take: 'shared', reminder_group: { claude_reminds: true } },
    ]);
  });

  it('fails when Claude prepares everything and she approves everything', () => {
    const settings = { sort: 'shared', plan: 'shared', take: 'shared' };
    const run = (claude_reminds: boolean) =>
      evaluateRun(hallsLab, {
        settings: { ...settings, reminder_group: { claude_reminds } },
        guess: 'all_three',
        previous: null,
      })!;
    expect(run(true).line).toBe('Check marks: 2 of 3.');
    expect(run(false).line).toBe('Check marks: 0 of 3.');
  });

  it('keeps rows without detail, so that the widget stays inside its height budget', () => {
    expect(hallsLab.controls).toHaveLength(4);
    expect(hallsLab.rows).toHaveLength(3);
    for (const row of hallsLab.rows) expect(row.detail).toBeUndefined();
  });
});
