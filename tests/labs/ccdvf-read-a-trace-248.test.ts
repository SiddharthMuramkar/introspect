import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import type { LabAsset } from './lab-samples';

/** Lesson `ccdvf-read-a-trace`, Step 2 (#248): all 16 combinations of the four facts. */

const ASSET = WidgetAssetSchema.parse(
  parseYaml(
    fs.readFileSync(
      path.resolve(
        process.cwd(),
        'content/courses/ccdv-f/assets/ccdvf-test-and-debug/ccdvf_read_trace_parcel_lab.yaml'
      ),
      'utf8'
    )
  )
) as LabAsset;
const LAB = ASSET.lab as ChangeAFactLab;

const FACT_IDS = ['stop', 'lookup', 'passed', 'tone'] as const;
type Facts = Record<(typeof FACT_IDS)[number], FactState>;
const STATES: FactState[] = ['start', 'other'];
const COMBINATIONS: Facts[] = STATES.flatMap((stop) =>
  STATES.flatMap((lookup) =>
    STATES.flatMap((passed) => STATES.map((tone) => ({ stop, lookup, passed, tone })))
  )
);

/** The four checks of the Step, in their order. The tone is not one of them. */
function firstFault(facts: Facts): string {
  if (facts.stop === 'other') return 'half_answer';
  if (facts.lookup === 'start') return 'hidden_failure';
  if (facts.passed === 'other') return 'not_passed';
  return 'claude_wrong';
}

const WHY: Record<string, RegExp> = {
  half_answer: /cut off/,
  hidden_failure: /`is_error: true`/,
  not_passed: /Claude never saw/,
  claude_wrong: /Your code did its job/,
};

const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');
const play = () =>
  createLabPlayer(ASSET) as unknown as LabPlayer<
    ChangeAFactScreen,
    ChangeAFactDraft,
    ChangeAFactAction
  >;

const ROUNDS = [
  { solve: 'lookup', target: 'claude_wrong' },
  { solve: 'passed', target: 'not_passed' },
  { solve: 'tone', target: 'not_passed' },
  { solve: 'stop', target: 'half_answer' },
] as const;

/** Plays the first task and the rounds before `round`, and returns the facts at that point. */
function playTo(player: ReturnType<typeof play>, round: number): Facts {
  const facts: Facts = { stop: 'start', lookup: 'start', passed: 'start', tone: 'start' };
  player.act({ type: 'click_sentence', sentenceId: 'lookup' });
  player.act({ type: 'next' });
  for (const { solve, target } of ROUNDS.slice(0, round)) {
    facts[solve] = flip(facts[solve]);
    if (solve === 'tone') player.act({ type: 'pick_answer', answerId: target });
    else player.act({ type: 'switch_fact', factId: solve, to: facts[solve] });
    if (player.screen.phase !== 'free') player.act({ type: 'next' });
  }
  return facts;
}

describe('Where is parcel 408?: all 16 combinations (#248)', () => {
  it('opens unsolved on the hidden failed lookup', () => {
    const { screen, completed } = play();
    expect(completed).toBe(false);
    expect(screen.phase).toBe('find');
    expect(screen.solved).toBe(false);
    expect(screen.facts).toBeNull();
    expect(screen.bestAnswerId).toBe('hidden_failure');
    expect(screen.answers.map((a) => a.id)).toEqual([
      'half_answer',
      'hidden_failure',
      'not_passed',
      'claude_wrong',
    ]);
  });

  it.each(LAB.sentences.map((s) => [s.id] as const))('first task: clicking "%s"', (sentenceId) => {
    const player = play();
    player.act({ type: 'click_sentence', sentenceId });
    expect(player.screen.solved).toBe(sentenceId === 'lookup');
    expect(player.screen.reply?.tone).toBe(sentenceId === 'lookup' ? 'right' : 'wrong');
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
        expect(player.screen.bestAnswerId, factId).toBe(firstFault(facts));
        expect(player.completed || player.screen.solved, factId).toBe(factId === solve);
        // The reply names the letter of the answer that is best now.
        const letter = 'ABCD'[LAB.answers.findIndex((a) => a.id === firstFault(facts))];
        expect(round.replies[factId], factId).toMatch(new RegExp(`\\b${letter}\\b`));
        expect(player.screen.reply?.text, factId).toBe(round.replies[factId]);
      }
    }
  );

  it('gives each answer its combinations: 8, 4, 2 and 2', () => {
    const counts: Record<string, number> = {};
    for (const facts of COMBINATIONS) {
      counts[firstFault(facts)] = (counts[firstFault(facts)] ?? 0) + 1;
    }
    expect(counts).toEqual({ half_answer: 8, hidden_failure: 4, not_passed: 2, claude_wrong: 2 });
  });

  it.each(COMBINATIONS.map((facts) => [Object.values(facts).join(' '), facts] as const))(
    'stop, lookup, passed, tone: %s',
    (_name, wanted) => {
      const player = play();
      const facts = playTo(player, ROUNDS.length);
      expect(player.screen.phase).toBe('free');
      expect(player.completed).toBe(true);

      // End with a switch, so that the last reply belongs to the wanted facts.
      player.act({ type: 'switch_fact', factId: 'tone', to: flip(wanted.tone) });
      for (const factId of ['stop', 'lookup', 'passed', 'tone'] as const) {
        if (factId !== 'tone' && facts[factId] === wanted[factId]) continue;
        player.act({ type: 'switch_fact', factId, to: wanted[factId] });
      }
      const best = firstFault(wanted);
      expect(player.screen.bestAnswerId).toBe(best);
      expect(player.screen.reply?.text).toMatch(WHY[best]);
      for (const factId of FACT_IDS) {
        expect(player.screen.facts?.[factId].state).toBe(wanted[factId]);
      }
    }
  );
});
