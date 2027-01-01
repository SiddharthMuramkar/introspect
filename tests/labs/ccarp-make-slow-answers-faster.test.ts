import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { ConceptCheckAssetSchema, LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * Lesson `ccarp-make-slow-answers-faster` (#268): every combination of its two labs, and the sums in
 * its questions.
 *   - Step 2 (`ccarp_faster_s2_limit_lab`): 2 x 2 x 2 x 3 = 24
 *   - Step 4 (`ccarp_faster_s4_fix_lab`): 2 x 2 x 2 = 8
 */

const COURSE = path.resolve(process.cwd(), 'content/courses/ccar-p');
const LIMIT_LAB = 'ccarp_faster_s2_limit_lab';
const FIX_LAB = 'ccarp_faster_s4_fix_lab';

const readYaml = (relPath: string): unknown =>
  parseYaml(fs.readFileSync(path.join(COURSE, relPath), 'utf8'));
const readAsset = (assetId: string) =>
  WidgetAssetSchema.parse(readYaml(`assets/ccarp-fix-a-live-app/${assetId}.yaml`));
const readLab = (assetId: string) => readAsset(assetId) as LabAsset;
const readCheck = (assetId: string) =>
  ConceptCheckAssetSchema.parse(readYaml(`assets/ccarp-fix-a-live-app/${assetId}.yaml`));

const LESSON = LessonSchema.parse(
  readYaml('lessons/ccarp-fix-a-live-app/ccarp-make-slow-answers-faster.yaml')
);

describe('Make slow answers faster: every widget', () => {
  it.each([...LESSON.widget_asset_ids, ...LESSON.quiz_asset_ids])(
    '%s passes the dry run',
    (assetId) => {
      const report = runWidgetAssetQaDryRun(readAsset(assetId));
      expect(report.errors).toEqual([]);
      expect(report.ok).toBe(true);
    }
  );

  it('keeps every Step within 60 to 120 words and every try_it within 30', () => {
    const words = (text: string) => text.trim().split(/\s+/).length;
    expect(LESSON.teaching_beats).toHaveLength(4);
    for (const beat of LESSON.teaching_beats) {
      expect(words(beat.learner!.explain), beat.beat_id).toBeGreaterThanOrEqual(60);
      expect(words(beat.learner!.explain), beat.beat_id).toBeLessThanOrEqual(120);
      expect(words(beat.learner!.try_it), beat.beat_id).toBeLessThanOrEqual(30);
      expect(beat.learner!.starters, beat.beat_id).toHaveLength(3);
    }
  });
});

describe('Step 2: all 24 settings of the law firm (#268)', () => {
  type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
  const open = () => createLabPlayer(readLab(LIMIT_LAB)) as unknown as Player;

  // Seconds of thinking and of answer text, right answers of 100, dollars for 1,000 answers.
  const WORK = {
    same: { medium: [12, 8, 97, 120], low: [3, 7, 96, 90] },
    fast: { medium: [4.8, 3.2, 97, 240], low: [1.2, 2.8, 96, 180] },
    small: { medium: [8, 5, 93, 60], low: [1.5, 4.5, 90, 45] },
  } as const;
  type Model = keyof typeof WORK;
  type Effort = 'medium' | 'low';
  const STARTS = 1.5;
  const round = (seconds: number) => Number(seconds.toFixed(1));

  const SETTINGS = [false, true].flatMap((parallel) =>
    [false, true].flatMap((stream) =>
      (['medium', 'low'] as Effort[]).flatMap((effort) =>
        (Object.keys(WORK) as Model[]).map((model) => ({ parallel, stream, effort, model }))
      )
    )
  );

  function expected({ parallel, stream, effort, model }: (typeof SETTINGS)[number]) {
    const [thinking, answer, score, cost] = WORK[model][effort];
    const lookups = parallel ? 1.5 : 4.5;
    const whole = round(STARTS + lookups + thinking + answer);
    const first = stream ? round(STARTS + lookups + thinking) : whole;
    return { lookups, thinking, writing: round(thinking + answer), whole, first, score, cost };
  }

  function run({ parallel, stream, effort, model }: (typeof SETTINGS)[number]) {
    const player = open();
    const settings = { steps: { parallel, stream }, effort, model };
    player.act({ type: 'run' }, { settings, guess: 'three' });
    expect(player.completed).toBe(player.screen.run!.goalReached);
    return player.screen.run!;
  }

  it('opens on the 26 seconds of today: both time limits are broken', () => {
    const player = open();
    const opening = { parallel: false, stream: false, effort: 'medium', model: 'same' } as const;
    expect(player.draft.settings).toEqual({
      steps: { parallel: false, stream: false },
      effort: 'medium',
      model: 'same',
    });
    expect(player.completed).toBe(false);
    const result = run(opening);
    expect(expected(opening).whole).toBe(26);
    expect(Object.entries(result.rows).map(([id, row]) => [id, row.right])).toEqual([
      ['first_words', false],
      ['whole_answer', false],
      ['score', true],
      ['cost', true],
    ]);
  });

  it.each(SETTINGS)(
    'parallel $parallel, stream $stream, effort $effort, model $model',
    (settings) => {
      const { lookups, thinking, writing, whole, first, score, cost } = expected(settings);
      const { rows, line, why, goalReached } = run(settings);

      expect(rows.first_words.right).toBe(first <= 8);
      expect(rows.first_words.text).toBe(
        settings.stream
          ? `After ${first} seconds: 1.5 for starts, ${lookups} for lookups, ${thinking} for thinking.`
          : `After ${whole} seconds, when the whole answer is ready.`
      );
      expect(rows.whole_answer.right).toBe(whole <= 14);
      expect(rows.whole_answer.text).toBe(
        `${whole} seconds: 1.5 for starts, ${lookups} for lookups, ${writing} for writing.` +
          (whole === 14 ? ' Just in time.' : '')
      );
      expect(rows.score.right).toBe(score >= 95);
      expect(rows.score.text).toBe(`${score} of 100.`);
      expect(rows.cost.right).toBe(cost <= 120);
      expect(rows.cost.text).toContain(`$${cost} for 1,000 answers`);

      const held = Object.values(rows).filter((row) => row.right).length;
      expect(line).toBe(
        held === 4 ? 'All 4 limits hold.' : `${held} of 4 limits ${held === 1 ? 'holds' : 'hold'}.`
      );

      // The sentence under the line must be true for this setting.
      if (/whole answer comes in time|Both times are fine/.test(why!)) expect(whole <= 14).toBe(true);
      if (/first words come too late/.test(why!)) expect(first > 8).toBe(true);
      if (/Both times are over/.test(why!)) expect(first > 8 && whole > 14).toBe(true);
      if (/costs twice as much/.test(why!)) expect(cost > 120).toBe(true);
      if (/answers are wrong, and the firm|too many answers are wrong/.test(why!)) {
        expect(score).toBeLessThan(95);
      }
      expect(goalReached).toBe(held === 4);
    }
  );

  it('has exactly one setting that keeps all four limits', () => {
    expect(SETTINGS).toHaveLength(24);
    expect(SETTINGS.filter((settings) => run(settings).goalReached)).toEqual([
      { parallel: true, stream: true, effort: 'low', model: 'same' },
    ]);
  });
});

describe('Step 3: the three wrong answers (#268)', () => {
  it('has one good choice in each decision, and every choice shows right answers and seconds', () => {
    const asset = readAsset('ccarp_faster_s3_page_arrived');
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('Expected a walkthrough');
    expect(asset.stages).toHaveLength(3);
    const good = asset.stages.map((stage) => {
      const scores = stage.choices.map((choice) => {
        const result = /^\*\*(\d+) of 100 right, [\d.]+ seconds\.\*\*/.exec(
          choice.consequence_markdown
        );
        expect(result, choice.choice_id).not.toBeNull();
        return Number(result![1]);
      });
      const low = stage.choices.filter((choice) => choice.risk_level === 'low');
      expect(low).toHaveLength(1);
      expect(scores[stage.choices.indexOf(low[0])]).toBe(Math.max(...scores));
      return low[0].choice_id;
    });
    expect(good).toEqual(['sort_again', 'more_effort', 'best_twenty']);

    // Decision 2 starts with the numbers of the good choice in Decision 1.
    const sorted = asset.stages[0].choices.find((choice) => choice.choice_id === 'sort_again')!;
    const [, right, seconds] = /(\d+) of 100 right, ([\d.]+) seconds/.exec(
      sorted.consequence_markdown
    )!;
    expect(asset.stages[1].prompt_markdown.replace(/\s+/g, ' ')).toContain(
      `${right} of 100 answers are right, in ${seconds} seconds`
    );
  });

  it('counts 7 days after a Thursday without the Sunday', () => {
    const delivery = new Date(Date.UTC(2027, 0, 7));
    expect(delivery.getUTCDay()).toBe(4);
    const day = new Date(delivery);
    for (let counted = 0; counted < 7; ) {
      day.setUTCDate(day.getUTCDate() + 1);
      if (day.getUTCDay() !== 0) counted += 1;
    }
    expect(day.getUTCDay()).toBe(5);
  });
});

describe("Step 4: all 8 combinations of the repair hotline's chat (#268)", () => {
  const LAB = readLab(FIX_LAB).lab as ChangeAFactLab;
  const FACT_IDS = ['today', 'wait_cause', 'passage'] as const;
  type Facts = Record<(typeof FACT_IDS)[number], FactState>;
  const STATES: FactState[] = ['start', 'other'];
  const COMBINATIONS: Facts[] = STATES.flatMap((today) =>
    STATES.flatMap((wait_cause) => STATES.map((passage) => ({ today, wait_cause, passage })))
  );
  const ROUNDS = [
    { solve: 'wait_cause', target: 'lookups' },
    { solve: 'today', target: 'fetch' },
    { solve: 'wait_cause', target: 'fetch' },
    { solve: 'passage', target: 'effort' },
  ] as const;

  const play = () =>
    createLabPlayer(readLab(FIX_LAB)) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;
  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');

  /** The broken limit first, then its own cause. The other cause never counts. */
  function bestFix(facts: Facts): string {
    if (facts.today === 'start') return facts.wait_cause === 'start' ? 'cache' : 'lookups';
    return facts.passage === 'start' ? 'fetch' : 'effort';
  }

  /** Plays the first task and the rounds before `round`, and returns the facts at that point. */
  function playTo(player: ReturnType<typeof play>, round: number): Facts {
    const facts: Facts = { today: 'start', wait_cause: 'start', passage: 'start' };
    player.act({ type: 'click_sentence', sentenceId: 'today' });
    player.act({ type: 'next' });
    ROUNDS.slice(0, round).forEach(({ solve, target }, index) => {
      facts[solve] = flip(facts[solve]);
      if (LAB.rounds[index].type === 'trick') player.act({ type: 'pick_answer', answerId: target });
      else player.act({ type: 'switch_fact', factId: solve, to: facts[solve] });
      if (player.screen.phase !== 'free') player.act({ type: 'next' });
    });
    return facts;
  }

  it('opens on the cache, and only the numbers of today solve the first task', () => {
    const { screen, completed } = play();
    expect(completed).toBe(false);
    expect(screen.phase).toBe('find');
    expect(screen.bestAnswerId).toBe('cache');
    for (const { id } of LAB.sentences) {
      const player = play();
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(id === 'today');
    }
  });

  it('breaks exactly one of the two limits in both versions of the numbers', () => {
    const numbers = LAB.sentences.find((s) => s.id === 'today')!;
    const broken = [numbers.text, numbers.other!].map((text) => {
      const [, seconds, score] = /after ([\d.]+) seconds, and (\d+) of 100/.exec(text)!;
      return [Number(seconds) > 2, Number(score) < 95];
    });
    expect(broken).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it.each(ROUNDS.map((r, i) => [i + 1, r.solve, r.target] as const))(
    'round %i: "%s" leads to %s, and no other fact does',
    (number, solve, target) => {
      const round = LAB.rounds[number - 1];
      if (round.type === 'trick') {
        expect(round.switches).toBe(solve);
        for (const answer of LAB.answers) {
          const player = play();
          playTo(player, number - 1);
          player.act({ type: 'pick_answer', answerId: answer.id });
          expect(player.screen.reply?.tone, answer.id).toBe(
            answer.id === target ? 'right' : 'wrong'
          );
        }
        return;
      }
      for (const factId of FACT_IDS) {
        const player = play();
        const facts = playTo(player, number - 1);
        facts[factId] = flip(facts[factId]);
        player.act({ type: 'switch_fact', factId, to: facts[factId] });
        const best = bestFix(facts);
        expect(best === target, factId).toBe(factId === solve);
        expect(player.completed || player.screen.solved, factId).toBe(factId === solve);
        // The reply names the letter of the best answer at that point.
        const letter = 'ABCD'[LAB.answers.findIndex((a) => a.id === best)];
        expect(round.replies[factId], factId).toMatch(
          new RegExp(`\\b${letter} (?:is best|becomes the best|stays the best)`)
        );
      }
    }
  );

  const WHY: Record<string, RegExp> = {
    cache: /^From the cache/,
    lookups: /^Side by side/,
    fetch: /never arrives/,
    effort: /draws the wrong conclusion/,
  };

  it.each(COMBINATIONS)(
    'free play: today $today, wait_cause $wait_cause, passage $passage',
    (wanted) => {
      const player = play();
      const facts = playTo(player, ROUNDS.length);
      expect(player.screen.phase).toBe('free');
      expect(player.completed).toBe(true);

      // End with a switch, so that the last reply belongs to the wanted facts.
      player.act({ type: 'switch_fact', factId: 'today', to: flip(wanted.today) });
      for (const factId of ['wait_cause', 'passage', 'today'] as const) {
        if (factId !== 'today' && facts[factId] === wanted[factId]) continue;
        player.act({ type: 'switch_fact', factId, to: wanted[factId] });
      }
      const best = bestFix(wanted);
      expect(player.screen.bestAnswerId).toBe(best);
      expect(player.screen.reply?.text).toMatch(WHY[best]);
      for (const factId of FACT_IDS) {
        expect(player.screen.facts?.[factId].state).toBe(wanted[factId]);
      }
    }
  );
});

describe('The sums in the questions (#268)', () => {
  const cells = (snippet: string) =>
    snippet
      .trim()
      .split('\n')
      .slice(2)
      .map((line) =>
        line
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim())
      );

  it('Step 1: the writing is the biggest part, and the booking search is the longest line', () => {
    const rows = cells(readCheck('ccarp_faster_s1_wait_parts').code_snippet!);
    const sum = (pattern: RegExp) =>
      rows.filter(([name]) => pattern.test(name)).reduce((total, [, s]) => total + Number(s), 0);
    expect([sum(/starts/), sum(/Search|Look up/), sum(/Claude/), sum(/./)]).toEqual([3, 7, 12, 22]);
    const longest = [...rows].sort((a, b) => Number(b[1]) - Number(a[1]))[0];
    expect(longest).toEqual(['Search the booking system', '6']);
  });

  // [asset, the limits that count]
  const CASES: ReadonlyArray<[string, (first: number, whole: number) => boolean]> = [
    ['ccarp_faster_quiz_3', (_first, whole) => whole <= 10],
    ['ccarp_faster_quiz_3_twin', (first) => first <= 6],
  ];
  it.each(CASES)('%s: one tested change keeps every limit', (assetId, inTime) => {
    const check = readCheck(assetId);
    const passing = cells(check.code_snippet!).filter(([, first, whole, right, cost]) => {
      const n = (cell: string) => Number(cell.replace(/[^\d.]/g, ''));
      return inTime(n(first), n(whole)) && n(right) >= 95 && n(cost) <= 40;
    });
    expect(passing).toHaveLength(1);
    const label = check.options.find(
      (o) => o.option_id === check.server_only.correct_option_ids[0]
    )!.label;
    expect(label.startsWith(`${passing[0][0]},`)).toBe(true);
  });
});
