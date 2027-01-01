import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import type { LabAsset } from './lab-samples';

/** Lesson `ccarp-find-where-bias-begins` (#269): all 16 states of the lab, and the sums in its texts. */

const COURSE = path.resolve(process.cwd(), 'content/courses/ccar-p');
const TOPIC = 'ccarp-rules-and-risks';
const readYaml = (file: string) => parseYaml(fs.readFileSync(path.join(COURSE, file), 'utf8'));
const readAsset = (id: string) => WidgetAssetSchema.parse(readYaml(`assets/${TOPIC}/${id}.yaml`));
const readCheck = (id: string) => {
  const asset = readAsset(id);
  if (asset.widget_kind !== 'concept_check') throw new Error(`${id} is no concept check`);
  return asset;
};

const ASSET = readAsset('ccarp_bias_source_lab') as LabAsset;
const LAB = ASSET.lab as ChangeAFactLab;

const FACT_IDS = ['answers', 'line', 'size', 'total'] as const;
type FactId = (typeof FACT_IDS)[number];
type Facts = Record<FactId, FactState>;
const STATES: FactState[] = ['start', 'other'];
const COMBINATIONS: Facts[] = STATES.flatMap((answers) =>
  STATES.flatMap((line) =>
    STATES.flatMap((size) => STATES.map((total) => ({ answers, line, size, total })))
  )
);

/** Wrong answers in the test, then too few messages, then the line, then the past messages. */
function firstRepair(facts: Facts): string {
  if (facts.answers === 'other') return 'fix_test';
  if (facts.size === 'other') return 'more_cases';
  return facts.line === 'start' ? 'rewrite_line' : 'add_past';
}

const WHY: Record<string, RegExp> = {
  fix_test: /a third of the list/i,
  more_cases: /moves the share by 10 points/,
  rewrite_line: /the gap closed without the line/,
  add_past: /the line doesn't make the gap/,
};

const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');
const play = () =>
  createLabPlayer(ASSET) as unknown as LabPlayer<
    ChangeAFactScreen,
    ChangeAFactDraft,
    ChangeAFactAction
  >;

const ROUNDS: ReadonlyArray<{ solve: FactId; target: string }> = [
  { solve: 'line', target: 'add_past' },
  { solve: 'size', target: 'more_cases' },
  { solve: 'total', target: 'more_cases' },
  { solve: 'answers', target: 'fix_test' },
];

/** Plays the first task and the rounds before `round`, and returns the facts at that point. */
function playTo(player: ReturnType<typeof play>, round: number): Facts {
  const facts: Facts = { answers: 'start', line: 'start', size: 'start', total: 'start' };
  player.act({ type: 'click_sentence', sentenceId: 'line' });
  player.act({ type: 'next' });
  for (const { solve, target } of ROUNDS.slice(0, round)) {
    facts[solve] = flip(facts[solve]);
    if (solve === 'total') player.act({ type: 'pick_answer', answerId: target });
    else player.act({ type: 'switch_fact', factId: solve, to: facts[solve] });
    if (player.screen.phase !== 'free') player.act({ type: 'next' });
  }
  return facts;
}

describe('Why do these riders get fewer calls?: all 16 combinations (#269)', () => {
  it('opens unsolved, with the line in the prompt as the first repair', () => {
    const { screen, completed } = play();
    expect(completed).toBe(false);
    expect(screen.phase).toBe('find');
    expect(screen.solved).toBe(false);
    expect(screen.bestAnswerId).toBe('rewrite_line');
    expect(screen.answers.map((a) => a.id)).toEqual([
      'fix_test',
      'more_cases',
      'rewrite_line',
      'add_past',
    ]);
  });

  it.each(LAB.sentences.map((s) => [s.id] as const))('first task: clicking "%s"', (sentenceId) => {
    const player = play();
    player.act({ type: 'click_sentence', sentenceId });
    expect(player.screen.solved).toBe(sentenceId === 'line');
    expect(player.screen.reply?.tone).toBe(sentenceId === 'line' ? 'right' : 'wrong');
  });

  it.each(ROUNDS.map((r, i) => [i + 1, r.solve, r.target] as const))(
    'round %i: only "%s" makes %s the best answer',
    (number, solve, target) => {
      const round = LAB.rounds[number - 1];
      if (round.type === 'trick') {
        expect(round.switches).toBe(solve);
        for (const answer of LAB.answers) {
          const player = play();
          playTo(player, number - 1);
          player.act({ type: 'pick_answer', answerId: answer.id });
          expect(player.screen.reply?.tone).toBe(answer.id === target ? 'right' : 'wrong');
        }
        return;
      }
      expect(round.target).toBe(target);
      for (const factId of FACT_IDS) {
        const player = play();
        const facts = playTo(player, number - 1);
        facts[factId] = flip(facts[factId]);
        player.act({ type: 'switch_fact', factId, to: facts[factId] });
        expect(player.screen.bestAnswerId, factId).toBe(firstRepair(facts));
        expect(player.completed || player.screen.solved, factId).toBe(factId === solve);
        // The reply names the letter of the answer that is best now.
        const letter = 'ABCD'[LAB.answers.findIndex((a) => a.id === firstRepair(facts))];
        expect(round.replies[factId], factId).toMatch(
          new RegExp(`\\b${letter} (becomes|stays) the best answer`)
        );
        expect(player.screen.reply?.text, factId).toBe(round.replies[factId]);
      }
    }
  );

  it('gives each answer its combinations: 8, 4, 2 and 2', () => {
    const counts: Record<string, number> = {};
    for (const facts of COMBINATIONS) {
      counts[firstRepair(facts)] = (counts[firstRepair(facts)] ?? 0) + 1;
    }
    expect(counts).toEqual({ fix_test: 8, more_cases: 4, rewrite_line: 2, add_past: 2 });
  });

  it.each(COMBINATIONS.map((facts) => [Object.values(facts).join(' '), facts] as const))(
    'answers, line, size, total: %s',
    (_name, wanted) => {
      const player = play();
      const facts = playTo(player, ROUNDS.length);
      expect(player.screen.phase).toBe('free');
      expect(player.completed).toBe(true);

      // End with a switch, so that the last reply belongs to the wanted facts.
      player.act({ type: 'switch_fact', factId: 'total', to: flip(wanted.total) });
      for (const factId of ['answers', 'line', 'size', 'total'] as const) {
        if (factId !== 'total' && facts[factId] === wanted[factId]) continue;
        player.act({ type: 'switch_fact', factId, to: wanted[factId] });
      }
      const best = firstRepair(wanted);
      expect(player.screen.bestAnswerId).toBe(best);
      expect(player.screen.reply?.text).toMatch(WHY[best]);
      for (const factId of FACT_IDS) {
        expect(player.screen.facts?.[factId].state).toBe(wanted[factId]);
      }
    }
  );
});

/** The cells of a Markdown table as numbers, one row for each line below the head. */
function tableRows(markdown: string | undefined): { name: string; cells: number[] }[] {
  return (markdown ?? '')
    .trim()
    .split('\n')
    .slice(2)
    .map((line) => {
      const [name, ...cells] = line.split('|').slice(1, -1).map((cell) => cell.trim());
      return { name, cells: cells.map((cell) => Number(cell.replace(/[,%]/g, ''))) };
    });
}
const percent = (part: number, all: number, digits = 0) =>
  `${Number(((100 * part) / all).toFixed(digits))}%`;
const rightAnswer = (check: ReturnType<typeof readCheck>) => {
  const [id] = check.server_only.correct_option_ids;
  return {
    label: check.options.find((o) => o.option_id === id)!.label,
    why: check.server_only.per_option_rationales[id],
  };
};

describe('The numbers in the tables, answers and reasons fit together (#269)', () => {
  it('Step 1: 4% and 16% missed, and a total of 95.4% found', () => {
    const check = readCheck('ccarp_bias_shares');
    const [first, second, both] = tableRows(check.code_snippet).map((row) => row.cells);
    expect([first[0] + second[0], first[1] + second[1]]).toEqual(both);
    const labels = check.options.map((o) => o.label).join('\n');
    expect(labels).toContain(percent(both[0] - both[1], both[0], 1));
    expect(labels).toContain(percent(first[1], both[1]));
    expect(labels).toContain(percent(first[0], both[0]));
    const { label } = rightAnswer(check);
    expect(label).toContain(percent(first[1], first[0]));
    expect(label).toContain(percent(second[1], second[0]));
  });

  it('Step 4: the total of each repair follows from the two groups and their sizes in Step 1', () => {
    const rows = tableRows(readCheck('ccarp_bias_measure_again').code_snippet);
    expect(rows.map((row) => row.name)).toEqual(['None', '1', '2', '3', '4']);
    for (const { name, cells } of rows) {
      expect(cells[2], `repair ${name}`).toBeCloseTo(0.95 * cells[0] + 0.05 * cells[1], 5);
    }
    // Only one repair helps the second group, costs the first one nothing and keeps the calls under 80.
    const [before, ...repairs] = rows;
    const good = repairs.filter(
      ({ cells }) => cells[0] <= before.cells[0] && cells[1] <= 8 && cells[3] <= 80
    );
    expect(good.map((row) => `Repair ${row.name}`)).toEqual([
      rightAnswer(readCheck('ccarp_bias_measure_again')).label.split(',')[0],
    ]);
  });

  it('Quiz 1 and its twin: equal shares in big enough groups, and a group of six cases', () => {
    const quiz = readCheck('ccarp_bias_quiz_1');
    const [mainland, islands] = tableRows(quiz.code_snippet).map((row) => row.cells);
    expect(rightAnswer(quiz).why).toContain(percent(mainland[1], mainland[0]));
    expect(rightAnswer(quiz).why).toContain(percent(islands[1], islands[0]));
    const all = mainland[0] + islands[0];
    expect(quiz.prompt_markdown).toContain(percent(all - mainland[1] - islands[1], all, 1));
    // The plain numbers look like a gap, three to one. The shares are equal.
    expect(mainland[1] / islands[1]).toBe(3);
    expect(mainland[1] / mainland[0]).toBeCloseTo(islands[1] / islands[0], 5);
    expect(quiz.options.some((o) => /^No: .* three times as often$/.test(o.label))).toBe(true);
    expect(rightAnswer(quiz).label).toMatch(/^Yes: .* the same risk/);

    const twin = readCheck('ccarp_bias_quiz_1_twin');
    const [home, abroad] = tableRows(twin.code_snippet).map((row) => row.cells);
    expect(twin.prompt_markdown).toContain(String(home[0] + abroad[0]));
    expect(twin.prompt_markdown).toContain(
      percent(home[0] + abroad[0] - home[1] - abroad[1], home[0] + abroad[0])
    );
    expect(rightAnswer(twin).why).toContain(`${Math.round(100 / abroad[0])} points`);
    expect(rightAnswer(twin).label).toMatch(/^We can't tell yet/);
  });
});

describe('Recall twins turn the answer of the quiz around (#269)', () => {
  it.each([
    [1, /^We can't tell yet/],
    [2, /^Add past .* to the examples/],
  ])('twin %i: a wrong answer of the quiz is right', (number, kind) => {
    const quiz = readCheck(`ccarp_bias_quiz_${number}`);
    const twin = readCheck(`ccarp_bias_quiz_${number}_twin`);
    expect(twin.twin_of_asset_id).toBe(quiz.asset_id);
    expect(quiz.options.filter((o) => kind.test(o.label))).toHaveLength(1);
    expect(rightAnswer(quiz).label).not.toMatch(kind);
    expect(rightAnswer(twin).label).toMatch(kind);
  });

  it('twin 3: a decision about homes needs a person, and sorting reports does not', () => {
    expect(rightAnswer(readCheck('ccarp_bias_quiz_3')).label).not.toMatch(/person/);
    expect(rightAnswer(readCheck('ccarp_bias_quiz_3_twin')).label).toMatch(/^A qualified person who reviews/);
  });
});

describe('Checked facts (#269)', () => {
  it('pins each Step to the sources of its own facts', () => {
    const lesson = LessonSchema.parse(readYaml(`lessons/${TOPIC}/ccarp-find-where-bias-begins.yaml`));
    expect(lesson.checked_facts).toHaveLength(3);
    for (const beat of lesson.teaching_beats) {
      const own = lesson.checked_facts!.filter((f) => f.steps.includes(beat.beat_id));
      expect(own.length, beat.beat_id).toBeGreaterThan(0);
      expect(beat.pinned_source_refs).toEqual([...new Set(own.flatMap((f) => f.sources))]);
    }
  });
});
