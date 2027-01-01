import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import {
  ConceptCheckAssetSchema,
  LessonSchema,
  ScenarioWalkthroughAssetSchema,
  WidgetAssetSchema,
} from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/**
 * #289: every combination of the report lab in `ccdvp-let-a-reviewer-earn-the-gate` (3 × 2 × 3 = 18),
 * and every number of the Lesson counted again from the raw numbers.
 */

type ReportPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const COURSE = path.resolve(process.cwd(), 'content/courses/ccdv-p');
const TOPIC = 'ccdvp-coding-fleets';
const readYaml = (relPath: string): unknown =>
  parseYaml(fs.readFileSync(path.join(COURSE, relPath), 'utf8'));
const readRaw = (assetId: string) => readYaml(`assets/${TOPIC}/${assetId}.yaml`);
const check = (assetId: string) => ConceptCheckAssetSchema.parse(readRaw(assetId));
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const rightLabels = (assetId: string) => {
  const { options, server_only } = check(assetId);
  return options
    .filter((o) => server_only.correct_option_ids.includes(o.option_id))
    .map((o) => o.label);
};
/** Cells of a Markdown table, without its two head lines. */
const tableRows = (assetId: string) =>
  check(assetId)
    .code_snippet!.trim()
    .split('\n')
    .slice(2)
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim())
    );

/**
 * The raw numbers of the tour company. `both`, `onlyPeople`, `onlyAi` and `nobody` split the real
 * bugs by who found them before the merge. No change has more than one bug.
 */
const CHANGES = 400;
const RAW = {
  logins: { both: 13, onlyPeople: 1, onlyAi: 5, nobody: 1, falseAlarms: 2 },
  prices: { both: 4, onlyPeople: 1, onlyAi: 0, nobody: 15, falseAlarms: 8 },
};
type Kind = keyof typeof RAW;
type RealBugs = 'comments' | 'and_later';

function countKind(kind: Kind, realBugs: RealBugs) {
  const { both, onlyPeople, onlyAi, nobody, falseAlarms } = RAW[kind];
  // Against the comments alone, a bug that only the reviewer saw looks like a false alarm
  return realBugs === 'comments'
    ? { caught: both, missed: onlyPeople, falseAlarms: falseAlarms + onlyAi }
    : { caught: both + onlyAi, missed: onlyPeople + nobody, falseAlarms };
}

function countAll(realBugs: RealBugs) {
  const logins = countKind('logins', realBugs);
  const prices = countKind('prices', realBugs);
  const caught = logins.caught + prices.caught;
  const missed = logins.missed + prices.missed;
  const falseAlarms = logins.falseAlarms + prices.falseAlarms;
  const bugs = caught + missed;
  return {
    bugs,
    caught,
    falseAlarms,
    withoutBug: CHANGES - bugs,
    right: CHANGES - missed - falseAlarms,
  };
}
const percent = (part: number, whole: number) => Math.round((part / whole) * 100);

describe('ccdvp_reviewer_count_misses: 3 × 2 × 3 = 18 combinations', () => {
  const asset = WidgetAssetSchema.parse(readRaw('ccdvp_reviewer_count_misses'));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as ReportPlayer;
  const COUNTED = ['agreement', 'one_total', 'each_kind'] as const;
  const REAL_BUGS = ['comments', 'and_later'] as const;
  const GATES = ['everywhere', 'logins_only', 'nowhere'] as const;
  const ALL = COUNTED.flatMap((counted) =>
    REAL_BUGS.flatMap((real_bugs) => GATES.map((gate) => ({ counted, real_bugs, gate })))
  );
  type Settings = (typeof ALL)[number];

  function run(settings: Settings) {
    const player = open();
    player.act({ type: 'run' }, { settings, guess: 'guess_some' });
    return { shown: player.screen.run!, completed: player.completed };
  }

  /** What the report says, built from the raw numbers. */
  function reportQuote({ counted, real_bugs }: Settings) {
    const all = countAll(real_bugs);
    if (counted === 'agreement') {
      const share = percent(all.right, CHANGES);
      return real_bugs === 'comments'
        ? `agrees with people on ${share}% of the changes`
        : `was right about ${share}% of the changes`;
    }
    if (counted === 'one_total') {
      return `It caught ${all.caught} of ${all.bugs} bugs and raised ${all.falseAlarms} false alarms.`;
    }
    const line = (kind: Kind) => {
      const { caught, missed, falseAlarms } = countKind(kind, real_bugs);
      return `${caught} caught, ${missed} missed, ${falseAlarms} false alarms.`;
    };
    return `Logins: ${line('logins')} Prices: ${line('prices')}`;
  }

  it('starts from 40 real bugs, 32 alarms and 372 right verdicts', () => {
    expect(countAll('and_later')).toEqual({
      bugs: 40,
      caught: 22,
      falseAlarms: 10,
      withoutBug: 360,
      right: 372,
    });
    expect(countAll('comments')).toEqual({
      bugs: 19,
      caught: 17,
      falseAlarms: 15,
      withoutBug: 381,
      right: 383,
    });
    // The number of alarms can't depend on what the report counts as a bug
    for (const realBugs of REAL_BUGS) {
      const { caught, falseAlarms } = countAll(realBugs);
      expect(caught + falseAlarms).toBe(32);
    }
  });

  it('passes the dry run of all 18 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(lab, open);
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(18 + 1);
  });

  it('opens on the report with the nicest number, without a result', () => {
    const player = open();
    expect(player.draft.settings).toEqual({
      counted: 'agreement',
      real_bugs: 'comments',
      gate: 'everywhere',
    });
    expect(player.screen.run).toBeNull();
  });

  it('gives each combination the result of the raw numbers, and one plan wins', () => {
    const winners: Settings[] = [];
    for (const settings of ALL) {
      const label = JSON.stringify(settings);
      const { shown, completed } = run(settings);
      const { report, prices, logins } = shown.rows;

      expect(report.text, label).toContain(reportQuote(settings));
      expect(report.right, label).toBe(
        settings.counted === 'each_kind' && settings.real_bugs === 'and_later'
      );

      // A gate is right where it catches more than people alone and mostly blocks real bugs
      const real = (kind: Kind) => countKind(kind, 'and_later');
      const helps = (kind: Kind) => {
        const { caught, falseAlarms } = real(kind);
        const people = RAW[kind].both + RAW[kind].onlyPeople;
        return caught > people && caught > falseAlarms;
      };
      const blocksPrices = settings.gate === 'everywhere';
      const blocksLogins = settings.gate !== 'nowhere';
      expect(prices.right, label).toBe(blocksPrices === helps('prices'));
      expect(logins.right, label).toBe(blocksLogins === helps('logins'));
      if (blocksPrices) {
        const { caught, missed, falseAlarms } = real('prices');
        expect(prices.text, label).toContain(
          `blocks ${caught + falseAlarms} changes, but ${falseAlarms} of them are fine. And ${missed} wrong prices`
        );
      }
      if (!blocksPrices) {
        // All the prices that the reviewer catches, people have found too
        expect(RAW.prices.onlyAi).toBe(0);
        const found = RAW.prices.both + RAW.prices.onlyPeople;
        expect(prices.text, label).toContain(`find ${found} of 20 bugs`);
        expect(prices.text, label).toContain(`stop ${RAW.prices.falseAlarms} good changes`);
      }
      const peopleFound = RAW.logins.both + RAW.logins.onlyPeople;
      if (blocksLogins) {
        const { caught, falseAlarms } = real('logins');
        expect(logins.text, label).toContain(
          `blocks ${caught + falseAlarms} changes, and ${caught} of them have a real bug`
        );
        expect(logins.text, label).toContain(`People alone had found ${peopleFound}.`);
      } else {
        expect(logins.text, label).toContain(
          `People find ${peopleFound} of 20 bugs, and ${20 - peopleFound} open pages`
        );
      }

      const right = [report, prices, logins].filter((row) => row.right).length;
      expect(shown.line, label).toBe(
        right === 3 ? 'All 3 went right.' : `${right} of 3 went right.`
      );
      if (settings.counted === 'agreement') {
        const { withoutBug } = countAll(settings.real_bugs);
        expect(shown.why, label).toContain(`${withoutBug} of the ${CHANGES} changes`);
        expect(shown.why, label).toContain(`${percent(withoutBug, CHANGES)}%`);
        expect(shown.why, label).toContain(
          `${percent(countAll(settings.real_bugs).right, CHANGES)}%`
        );
      }
      // The order of the clicks is free, so no result speaks of an earlier one
      expect(shown.why, label).not.toMatch(/\b(?:still|again)\b/);
      expect(completed, label).toBe(right === 3);
      if (completed) winners.push(settings);
    }
    expect(winners).toEqual([
      { counted: 'each_kind', real_bugs: 'and_later', gate: 'logins_only' },
    ]);
  });

  it('can be won from the start with one change at a time', () => {
    const player = open();
    const settings: Settings = { counted: 'agreement', real_bugs: 'comments', gate: 'everywhere' };
    player.act({ type: 'run' }, { settings: { ...settings }, guess: 'guess_all' });
    for (const change of [
      { gate: 'logins_only' },
      { counted: 'each_kind' },
      { real_bugs: 'and_later' },
    ] as Partial<Settings>[]) {
      expect(player.completed).toBe(false);
      Object.assign(settings, change);
      player.act({ type: 'run' }, { settings: { ...settings } });
    }
    expect(player.completed).toBe(true);
  });
});

describe('ccdvp_reviewer_block_where_good: the three decisions', () => {
  const { stages } = ScenarioWalkthroughAssetSchema.parse(
    readRaw('ccdvp_reviewer_block_where_good')
  );

  it('shows one safe choice for each decision, never twice in the same place', () => {
    for (const stage of stages) {
      expect(stage.choices.filter((c) => c.risk_level === 'low')).toHaveLength(1);
      expect(stage.choices).toHaveLength(3);
    }
    const places = stages.map((s) => s.choices.findIndex((c) => c.risk_level === 'low'));
    expect(new Set(places).size).toBe(3);
  });

  it('leads through all three decisions, whatever the Learner picks', () => {
    stages.forEach((stage, index) => {
      for (const choice of stage.choices) {
        expect(choice.next_stage_id, choice.choice_id).toBe(stages[index + 1]?.stage_id ?? null);
      }
    });
  });

  it('keeps the same 14 changes and the same bar', () => {
    const text = (choiceId: string) =>
      flat(
        stages.flatMap((s) => s.choices).find((c) => c.choice_id === choiceId)!.consequence_markdown
      );
    expect(flat(stages[0].prompt_markdown)).toContain('14 changes have passed their tests');
    expect(text('named_people')).toContain('The other 13 changes wait');
    // 13 of 20 is under the bar of 17 of 20 from the text of the Step
    expect(text('go_on')).toContain('only 13 of 20');
    expect(text('comment_only')).toContain('13 of 20 missing login checks, so it only comments');
  });
});

describe('ccdvp-let-a-reviewer-earn-the-gate: the Lesson, its quiz and its recall twins', () => {
  const lesson = LessonSchema.parse(
    readYaml(`lessons/${TOPIC}/ccdvp-let-a-reviewer-earn-the-gate.yaml`)
  );
  const explain = (beatId: string) =>
    flat(lesson.teaching_beats.find((b) => b.beat_id === beatId)!.learner!.explain);

  it('keeps every Step within 60 to 120 words and pins the sources of its checked facts', () => {
    expect(lesson.teaching_beats.map((b) => b.beat_id)).toEqual([
      'beat_1_checking_is_slow',
      'beat_2_watch_first',
      'beat_3_count_misses',
      'beat_4_block_where_good',
    ]);
    expect(lesson.checked_facts).toHaveLength(3);
    for (const { id, fact } of lesson.checked_facts!) {
      expect(fact, `${id} is one sentence`).not.toMatch(/[.!?]\s+\S/);
    }
    for (const beat of lesson.teaching_beats) {
      const words = beat.learner!.explain.trim().split(/\s+/).length;
      expect(words, beat.beat_id).toBeGreaterThanOrEqual(60);
      expect(words, beat.beat_id).toBeLessThanOrEqual(120);
      expect(beat.learner!.starters, beat.beat_id).toHaveLength(3);
      const facts = lesson.checked_facts!.filter((f) => f.steps.includes(beat.beat_id));
      expect([...beat.pinned_source_refs!].sort(), beat.beat_id).toEqual(
        [...new Set(facts.flatMap((f) => f.sources))].sort()
      );
    }
  });

  it('counts 240 waiting changes after four weeks', () => {
    const prompt = flat(check('ccdvp_reviewer_checking_is_slow').prompt_markdown);
    expect(prompt).toContain('90 pull requests a week');
    expect(prompt).toContain('read 30 of them');
    expect((90 - 30) * 4).toBe(240);
    expect(prompt).toContain('After four weeks, 240 are waiting');
    expect(rightLabels('ccdvp_reviewer_checking_is_slow')).toHaveLength(2);
  });

  it('sets a bar in Step 4 that the lab numbers reach for logins only', () => {
    expect(explain('beat_4_block_where_good')).toContain(
      'catch at least 17 of 20 bugs, and at most 2 in 10 alarms may be false'
    );
    const reaches = (kind: Kind) => {
      const { caught, missed, falseAlarms } = countKind(kind, 'and_later');
      expect(caught + missed).toBe(20);
      return caught >= 17 && falseAlarms / (caught + falseAlarms) <= 0.2;
    };
    expect(reaches('logins')).toBe(true);
    expect(reaches('prices')).toBe(false);
  });

  it('adds up the alarms of Quiz 1 and its twin', () => {
    const quiz = flat(check('ccdvp_reviewer_quiz_1').prompt_markdown);
    expect(quiz).toContain('the 60 changes');
    expect(quiz).toContain('the other 340 changes');
    expect(quiz).toContain('right about 51 of them');
    const twin = flat(check('ccdvp_reviewer_quiz_1_twin').prompt_markdown);
    expect(twin).toContain('caught 41 of 44 real bugs');
    expect(twin).toContain('79 changes that were fine');
    expect(check('ccdvp_reviewer_quiz_1_twin').title).toContain(`${41 + 79} alarms`);
  });

  it.each([
    ['ccdvp_reviewer_quiz_2', ['Slow query'], 'Only for slow queries'],
    [
      'ccdvp_reviewer_quiz_2_twin',
      ['Missing login', 'Wrong discount'],
      'For missing logins and wrong discounts',
    ],
  ])('%s: only the right kinds reach both parts of the bar', (id, kinds, label) => {
    const rows = tableRows(id).map(([kind, ...cells]) => {
      const [inReviews, later, caught, falseAlarms] = cells.map(Number);
      return { kind, inReviews, bugs: inReviews + later, caught, falseAlarms };
    });
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.caught, row.kind).toBeLessThanOrEqual(row.bugs);
    const reached = rows.filter(
      (r) => r.caught / r.bugs >= 0.8 && r.falseAlarms / (r.caught + r.falseAlarms) <= 0.2
    );
    expect(reached.map((r) => r.kind)).toEqual(kinds);
    expect(rightLabels(id)).toEqual([label]);
  });

  it.each(['ccdvp_reviewer_quiz_1', 'ccdvp_reviewer_quiz_2'])(
    '%s: the right answer is wrong in the twin, and the other way round',
    (id) => {
      const labels = (assetId: string) => check(assetId).options.map((o) => o.label);
      expect(check(`${id}_twin`).twin_of_asset_id).toBe(id);
      expect(rightLabels(`${id}_twin`)).not.toEqual(rightLabels(id));
      expect(labels(`${id}_twin`)).toEqual(expect.arrayContaining(rightLabels(id)));
      expect(labels(id)).toEqual(expect.arrayContaining(rightLabels(`${id}_twin`)));
    }
  );

  it('offers the same four answers in Quiz 2 and its twin', () => {
    const labels = (id: string) =>
      check(id)
        .options.map((o) => o.label)
        .sort();
    expect(labels('ccdvp_reviewer_quiz_2_twin')).toEqual(labels('ccdvp_reviewer_quiz_2'));
  });

  it('opens the gate by hand in Quiz 3, where the verdict is missing, but not in its twin', () => {
    const quiz = check('ccdvp_reviewer_quiz_3');
    expect(quiz.pick_count).toBe(2);
    expect(flat(quiz.prompt_markdown)).toContain('the repair has no verdict');
    expect(rightLabels('ccdvp_reviewer_quiz_3')).toEqual([
      'Let Eva open the gate for the repair and write down the reason',
      'Let the reviewer go on blocking the other changes, just as before',
    ]);
    const twin = check('ccdvp_reviewer_quiz_3_twin');
    expect(flat(twin.prompt_markdown)).toContain('the reviewer said "fine"');
    expect(twin.options.map((o) => o.label)).toContain(
      'Open the gate by hand, and note the reason for this emergency'
    );
    expect(rightLabels('ccdvp_reviewer_quiz_3_twin')).toEqual([
      'Merge the repair at once, because Ana has approved it in GitHub',
    ]);
  });
});
