import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { LabSettings } from '@/lib/labs/shared/settings';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * Lesson `ccdvp-write-the-release-rule` (#277): every combination of the labs in Steps 3 and 4
 * (24 + 16). Step 3's decisions are counted here from the clinic's cases, so its texts can't drift
 * from the story.
 */

function openAsset(assetId: string): LabAsset {
  const file = path.resolve(
    process.cwd(),
    'content/courses/ccdv-p/assets/ccdvp-evaluation',
    `${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8'))) as LabAsset;
}

describe('Five nights, one rule: all 24 combinations', () => {
  const ASSET = openAsset('ccdvp_release_rule_gate_lab');
  const LAB = ASSET.lab as GuessAndRunLab;
  const newPlayer = () =>
    createLabPlayer(ASSET) as unknown as LabPlayer<
      GuessAndRunScreen,
      GuessAndRunDraft,
      GuessAndRunAction
    >;

  const PASS_RULES = ['average_90', 'average_live', 'groups_live'] as const;
  const RUNS = ['once', 'five'] as const;
  const MISSING = ['count_rest', 'block'] as const;
  const NEW_CHECK = ['stop', 'warn'] as const;
  interface Settings {
    pass_rule: (typeof PASS_RULES)[number];
    runs: (typeof RUNS)[number];
    missing: (typeof MISSING)[number];
    new_check: (typeof NEW_CHECK)[number];
  }
  const COMBINATIONS: Settings[] = PASS_RULES.flatMap((pass_rule) =>
    RUNS.flatMap((runs) =>
      MISSING.flatMap((missing) =>
        NEW_CHECK.map((new_check) => ({ pass_rule, runs, missing, new_check }))
      )
    )
  );

  const CASES = { everyday: 180, emergency: 20 };
  const LIVE = { everyday: 162, emergency: 20 };
  const average = (right: typeof LIVE) =>
    (100 * (right.everyday + right.emergency)) / (CASES.everyday + CASES.emergency);

  /** What the gate measures in each night, and what should happen to the version. */
  const NIGHTS = {
    better_version: { good: true, right: () => ({ everyday: 171, emergency: 20 }) },
    risky_version: { good: false, right: () => ({ everyday: 171, emergency: 14 }) },
    // Nothing got worse. Only the noisy new check failed.
    harmless_edit: { good: true, right: () => LIVE, noisyCheckFails: true },
    // One emergency passes only try 1 of 5. With one try, nobody sees the other four.
    lucky_edit: {
      good: false,
      right: ({ runs }: Settings) => ({ everyday: 162, emergency: runs === 'five' ? 19.2 : 20 }),
    },
    // 60 of 200 cases are done, and all 60 pass.
    crashed_job: { good: false, right: () => null },
  } as const;
  type Night = keyof typeof NIGHTS;

  function goesLive(night: Night, settings: Settings): boolean {
    const right = NIGHTS[night].right(settings);
    if (right === null) return settings.missing === 'count_rest';
    if ('noisyCheckFails' in NIGHTS[night] && settings.new_check === 'stop') return false;
    if (settings.pass_rule === 'average_90') return average(right) >= 90;
    if (settings.pass_rule === 'average_live') return average(right) >= average(LIVE);
    return right.everyday >= LIVE.everyday && right.emergency >= LIVE.emergency;
  }

  function run(settings: Settings, guess = 'all_five') {
    const player = newPlayer();
    player.act({ type: 'run' }, { settings: settings as unknown as LabSettings, guess });
    const shown = player.screen.run!;
    expect(shown).toEqual(
      evaluateRun(LAB, { settings: settings as unknown as LabSettings, guess, previous: null })
    );
    expect(player.completed).toBe(shown.goalReached);
    return shown;
  }

  it('opens on a rule that ends one night of five right', () => {
    const player = newPlayer();
    const opening: Settings = {
      pass_rule: 'average_90',
      runs: 'once',
      missing: 'count_rest',
      new_check: 'stop',
    };
    expect(player.draft.settings).toEqual(opening);
    expect(player.screen.run).toBeNull();
    const shown = run(opening);
    expect(shown.goalReached).toBe(false);
    expect(Object.keys(shown.rows).filter((id) => shown.rows[id].right)).toEqual([
      'better_version',
    ]);

    const dryRun = guessAndRunForm.dryRun(LAB, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(24 + 1);
  });

  it('decides each night as the counted cases do, and one rule ends all five right', () => {
    const goals: Settings[] = [];
    expect(COMBINATIONS).toHaveLength(24);
    for (const settings of COMBINATIONS) {
      const { rows, line, goalReached } = run(settings);
      let rightNights = 0;
      for (const night of Object.keys(NIGHTS) as Night[]) {
        const label = `${Object.values(settings).join(' ')}: ${night}`;
        const live = goesLive(night, settings);
        const right = live === NIGHTS[night].good;
        if (right) rightNights += 1;
        expect(rows[night].right, label).toBe(right);
        expect(rows[night].text, label).toMatch(live ? /^Goes live/ : /^Stopped: /);
      }
      expect(line, settings.pass_rule).toBe(
        `${rightNights} of 5 nights ${rightNights === 1 ? 'ends' : 'end'} right.`
      );
      expect(goalReached).toBe(rightNights === 5);
      if (goalReached) goals.push(settings);
    }
    expect(goals).toEqual([
      { pass_rule: 'groups_live', runs: 'five', missing: 'block', new_check: 'warn' },
    ]);
  });

  it('shows the percentages that the cases give', () => {
    const shares = {
      live: average(LIVE),
      monday: average(NIGHTS.better_version.right()),
      tuesday: average(NIGHTS.risky_version.right()),
      thursday: average({ everyday: 162, emergency: 19.2 }),
      thursdayEmergencies: (100 * 19.2) / CASES.emergency,
    };
    expect(Object.values(shares).map((share) => Number(share.toFixed(1)))).toEqual([
      91, 95.5, 92.5, 90.6, 96,
    ]);
    const settings = COMBINATIONS[0];
    expect(run(settings).rows.better_version.text).toContain('95.5%');
    expect(run(settings).rows.risky_version.text).toContain('92.5%');
    expect(run({ ...settings, runs: 'five' }).rows.lucky_edit.text).toContain('90.6%');
    expect(
      run({ ...settings, pass_rule: 'average_live', runs: 'five' }).rows.lucky_edit.text
    ).toBe('Stopped: 90.6% is below 91%.');
    expect(
      run({ ...settings, pass_rule: 'groups_live', runs: 'five' }).rows.lucky_edit.text
    ).toContain('96%');
  });

  it('names a night in each reason only when that night ends wrong, and keeps rows short', () => {
    const WRONG_NIGHT: Record<string, Night> = {
      'Only Tuesday is wrong': 'risky_version',
      'Only Wednesday is wrong': 'harmless_edit',
      'Only Thursday is wrong': 'lucky_edit',
      'Only Friday is wrong': 'crashed_job',
    };
    const seen = new Set<string>();
    for (const settings of COMBINATIONS) {
      const { rows, why } = run(settings);
      const wrong = Object.keys(rows).filter((id) => !rows[id].right);
      const named = Object.keys(WRONG_NIGHT).find((text) => why?.startsWith(text));
      expect(Boolean(named), why).toBe(wrong.length === 1);
      if (named) {
        seen.add(named);
        expect(wrong).toEqual([WRONG_NIGHT[named]]);
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(WRONG_NIGHT).sort());
    // With one try, no average hides Thursday's damage: the gate never saw it.
    for (const settings of COMBINATIONS) {
      const { rows, why } = run(settings);
      if (rows.lucky_edit.right || !why?.includes('Thursday')) continue;
      if (settings.runs === 'once') expect(why).toMatch(/had (only )?one try|by luck/);
      else expect(why).toContain('the average still looks good');
    }
    for (const row of LAB.rows) expect(row.detail).toBeUndefined();
  });
});

describe('What is the 99% worth?: all 16 combinations', () => {
  const ASSET = openAsset('ccdvp_release_rule_decay_lab');
  const LAB = ASSET.lab as ChangeAFactLab;
  const FACT_IDS = ['leak', 'weak_version', 'gift_cards', 'ci_service'] as const;
  type FactId = (typeof FACT_IDS)[number];
  type Facts = Record<FactId, FactState>;
  const STATES: FactState[] = ['start', 'other'];
  const COMBINATIONS: Facts[] = STATES.flatMap((leak) =>
    STATES.flatMap((weak_version) =>
      STATES.flatMap((gift_cards) =>
        STATES.map((ci_service) => ({ leak, weak_version, gift_cards, ci_service }))
      )
    )
  );

  /** The order that the case states: leaked answers, cases that are too easy, missing cases. */
  function firstRepair(facts: Facts): string {
    if (facts.leak === 'start') return 'held_out';
    if (facts.weak_version === 'start') return 'harder_cases';
    if (facts.gift_cards === 'start') return 'from_complaints';
    return 'trust_score';
  }

  const WHY: Record<string, RegExp> = {
    held_out: /12 answers leaked/,
    harder_cases: /a weak version gets 99% too/,
    from_complaints: /knows nothing about gift cards/,
    trust_score: /the 99% means something/,
  };

  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');
  const play = () =>
    createLabPlayer(ASSET) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;

  const ROUNDS = [
    { solve: 'leak', target: 'harder_cases' },
    { solve: 'ci_service', target: 'harder_cases' },
    { solve: 'weak_version', target: 'from_complaints' },
    { solve: 'gift_cards', target: 'trust_score' },
  ] as const;

  /** Plays the first task and the rounds before `round`, and returns the facts at that point. */
  function playTo(player: ReturnType<typeof play>, round: number): Facts {
    const facts: Facts = {
      leak: 'start',
      weak_version: 'start',
      gift_cards: 'start',
      ci_service: 'start',
    };
    player.act({ type: 'click_sentence', sentenceId: 'leak' });
    player.act({ type: 'next' });
    for (const { solve, target } of ROUNDS.slice(0, round)) {
      facts[solve] = flip(facts[solve]);
      if (solve === 'ci_service') player.act({ type: 'pick_answer', answerId: target });
      else player.act({ type: 'switch_fact', factId: solve, to: facts[solve] });
      if (player.screen.phase !== 'free') player.act({ type: 'next' });
    }
    return facts;
  }

  it('opens unsolved with all three faults, so the leak comes first', () => {
    const { screen, completed } = play();
    expect(completed).toBe(false);
    expect(screen.phase).toBe('find');
    expect(screen.solved).toBe(false);
    expect(screen.facts).toBeNull();
    expect(screen.bestAnswerId).toBe('held_out');
    expect(screen.answers.map((answer) => answer.id)).toEqual([
      'from_complaints',
      'held_out',
      'trust_score',
      'harder_cases',
    ]);
  });

  it.each(LAB.sentences.map((s) => [s.id] as const))('first task: clicking "%s"', (sentenceId) => {
    const player = play();
    player.act({ type: 'click_sentence', sentenceId });
    expect(player.screen.solved).toBe(sentenceId === 'leak');
    expect(player.screen.reply?.tone).toBe(sentenceId === 'leak' ? 'right' : 'wrong');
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
          // One pick ends a trick round, so the reply says if it was right.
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
          new RegExp(`\\b${letter} (is best|stays the best|becomes the best)`)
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
    expect(counts).toEqual({ held_out: 8, harder_cases: 4, from_complaints: 2, trust_score: 2 });
  });

  it.each(COMBINATIONS.map((facts) => [Object.values(facts).join(' '), facts] as const))(
    'leak, weak version, gift cards, CI service: %s',
    (_name, wanted) => {
      const player = play();
      const facts = playTo(player, ROUNDS.length);
      expect(player.screen.phase).toBe('free');
      expect(player.completed).toBe(true);

      // End with a switch, so that the last reply belongs to the wanted facts.
      player.act({ type: 'switch_fact', factId: 'ci_service', to: flip(wanted.ci_service) });
      for (const factId of FACT_IDS) {
        if (factId !== 'ci_service' && facts[factId] === wanted[factId]) continue;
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
