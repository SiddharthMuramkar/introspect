import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { ConceptCheckAssetSchema, LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** Ticket #242: every combination of the two labs in `ccdvf-who-runs-the-agent` (64 + 16). */

type JobsPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type RestartPlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;

const COURSE = path.resolve(process.cwd(), 'content/courses/ccdv-f');
const readYaml = (relPath: string): unknown =>
  parseYaml(fs.readFileSync(path.join(COURSE, relPath), 'utf8'));
const readAsset = (assetId: string) =>
  WidgetAssetSchema.parse(readYaml(`assets/ccdvf-agent-design/${assetId}.yaml`));

describe('ccdvf_runner_jobs_lab: 4 × 4 × 4 = 64 combinations', () => {
  const asset = readAsset('ccdvf_runner_jobs_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as JobsPlayer;

  /** Who runs each part in a setup. Every row follows from this. */
  const SETUPS = {
    own_loop: { yourServer: true, scripts: 'you', history: 'you' },
    agent_sdk: { yourServer: true, scripts: 'you', history: 'you' },
    managed_cloud: { yourServer: false, scripts: 'anthropic', history: 'anthropic' },
    managed_own: { yourServer: true, scripts: 'you', history: 'anthropic' },
  } as const;
  type Setup = keyof typeof SETUPS;
  const IDS = Object.keys(SETUPS) as Setup[];
  const ALL = IDS.flatMap((nightly) =>
    IDS.flatMap((db) => IDS.map((history) => [nightly, db, history] as const))
  );

  function run(nightly: Setup, db: Setup, history: Setup) {
    const player = open();
    const settings = { run_nightly: nightly, run_db: db, run_history: history };
    player.act({ type: 'run' }, { settings, guess: 'one_or_two' });
    return { shown: player.screen.run!, completed: player.completed };
  }

  it('passes the dry run of all 64 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(lab, open);
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(64 + 1);
  });

  it('opens on 1 of 3: only the database job meets its limit', () => {
    const player = open();
    expect(player.draft).toEqual({
      settings: { run_nightly: 'own_loop', run_db: 'agent_sdk', run_history: 'managed_own' },
      guess: null,
    });
    expect(player.screen.run).toBeNull();
    const { shown, completed } = run('own_loop', 'agent_sdk', 'managed_own');
    expect(Object.values(shown.rows).map((row) => row.right)).toEqual([false, true, false]);
    expect(shown.line).toBe('1 of 3 jobs meets its limit.');
    expect(completed).toBe(false);
  });

  it('shows in every combination what follows from who runs each part', () => {
    expect(ALL).toHaveLength(64);
    const winners: string[] = [];
    for (const [nightly, db, history] of ALL) {
      const label = `${nightly} / ${db} / ${history}`;
      const { shown, completed } = run(nightly, db, history);
      const rows = {
        nightly: !SETUPS[nightly].yourServer,
        internal_db: SETUPS[db].scripts === 'you',
        no_external_history: SETUPS[history].history === 'you',
      };
      expect(
        Object.fromEntries(Object.entries(shown.rows).map(([id, row]) => [id, row.right])),
        label
      ).toEqual(rows);

      const count = Object.values(rows).filter(Boolean).length;
      expect(shown.line, label).toBe(
        [
          'None of the 3 jobs meets its limit.',
          '1 of 3 jobs meets its limit.',
          '2 of 3 jobs meet their limits.',
          'All 3 jobs meet their limits.',
        ][count]
      );
      expect(shown.goalReached, label).toBe(count === 3);
      expect(completed, label).toBe(count === 3);
      if (completed) winners.push(label);

      // Every row says what Anthropic gets or runs, and what the team runs
      for (const [id, setup] of [
        ['nightly', nightly],
        ['internal_db', db],
        ['no_external_history', history],
      ] as const) {
        const { text } = shown.rows[id];
        expect(text, label).toContain('Anthropic');
        expect(/[Yy]our team runs no(?:thing| server)/.test(text), `${label}: ${text}`).toBe(
          !SETUPS[setup].yourServer
        );
        if (SETUPS[setup].yourServer) {
          expect(text, label).toMatch(/[Yy]our team (?:runs|has to|still has to)/);
        }
      }
    }
    expect(winners).toEqual([
      'managed_cloud / own_loop / own_loop',
      'managed_cloud / own_loop / agent_sdk',
      'managed_cloud / agent_sdk / own_loop',
      'managed_cloud / agent_sdk / agent_sdk',
      'managed_cloud / managed_own / own_loop',
      'managed_cloud / managed_own / agent_sdk',
    ]);
  });

  it('has no single setup that fits all three jobs', () => {
    for (const setup of IDS) expect(run(setup, setup, setup).completed, setup).toBe(false);
  });
});

describe('ccdvf_runner_restart_lab: 2 × 2 × 2 × 2 = 16 combinations', () => {
  const asset = readAsset('ccdvf_runner_restart_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
    throw new Error('not a change_a_fact lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as RestartPlayer;
  const FACTS = ['no_ops', 'plain_chat', 'many_servers', 'traffic'] as const;
  type Facts = Record<(typeof FACTS)[number], FactState>;

  const expectedBest = (facts: Facts): string => {
    if (facts.no_ops === 'other') return 'managed_agents';
    if (facts.plain_chat === 'other') return 'own_db';
    return facts.many_servers === 'other' ? 'session_store' : 'one_server';
  };

  /** The deciding sentence and the four rounds, up to free play. */
  function playToFree(player: RestartPlayer) {
    player.act({ type: 'click_sentence', sentenceId: 'many_servers' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'many_servers', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('session_store');
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'plain_chat', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('own_db');
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('trick');
    player.act({ type: 'pick_answer', answerId: 'own_db' });
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'no_ops', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('managed_agents');
  }

  it('passes the dry run', () => {
    expect(changeAFactForm.dryRun(lab, open).problems).toEqual([]);
  });

  it('opens on one server, and only the sentence about the disk decides', () => {
    const player = open();
    expect(player.screen.phase).toBe('find');
    expect(player.screen.bestAnswerId).toBe('one_server');
    expect(player.completed).toBe(false);
    expect(lab.sentences.filter((s) => s.decides).map((s) => s.id)).toEqual(['many_servers']);
    for (const id of ['goal_line', 'no_ops', 'plain_chat', 'traffic']) {
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(false);
    }
  });

  it('gives each of the 16 combinations the answer of the rule, and traffic never matters', () => {
    const seen: Record<string, number> = {};
    for (let bits = 0; bits < 16; bits += 1) {
      const facts = Object.fromEntries(
        FACTS.map((id, i): [string, FactState] => [id, (bits >> i) & 1 ? 'other' : 'start'])
      ) as Facts;
      const { best } = findBestAnswer(lab, facts);
      expect(best, JSON.stringify(facts)).toBe(expectedBest(facts));
      const flipped = { ...facts, traffic: facts.traffic === 'start' ? 'other' : 'start' } as Facts;
      expect(findBestAnswer(lab, flipped).best, JSON.stringify(facts)).toBe(best);
      seen[best] = (seen[best] ?? 0) + 1;
    }
    expect(seen).toEqual({ one_server: 2, session_store: 2, own_db: 4, managed_agents: 8 });
  });

  it('plays the four rounds to the end, then shows each of the 16 combinations in free play', () => {
    const player = open();
    playToFree(player);
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    for (let bits = 0; bits < 16; bits += 1) {
      FACTS.forEach((factId, i) => {
        const to: FactState = (bits >> i) & 1 ? 'other' : 'start';
        if (player.screen.facts![factId].state !== to) {
          player.act({ type: 'switch_fact', factId, to });
        }
      });
      const facts = Object.fromEntries(
        FACTS.map((id) => [id, player.screen.facts![id].state])
      ) as Facts;
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(expectedBest(facts));
    }
  });
});

describe('ccdvf-who-runs-the-agent: the Lesson and its recall twins', () => {
  const lesson = LessonSchema.parse(
    readYaml('lessons/ccdvf-agent-design/ccdvf-who-runs-the-agent.yaml')
  );
  const check = (assetId: string) =>
    ConceptCheckAssetSchema.parse(readYaml(`assets/ccdvf-agent-design/${assetId}.yaml`));
  const rightLabel = (assetId: string) => {
    const { options, server_only } = check(assetId);
    return options.find((o) => o.option_id === server_only.correct_option_ids[0])!.label;
  };

  it('keeps every Step within 60 to 120 words and pins the sources of its checked facts', () => {
    expect(lesson.teaching_beats).toHaveLength(4);
    for (const beat of lesson.teaching_beats) {
      const words = beat.learner!.explain.trim().split(/\s+/).length;
      expect(words, beat.beat_id).toBeGreaterThanOrEqual(60);
      expect(words, beat.beat_id).toBeLessThanOrEqual(120);
      const sources = lesson.checked_facts!.filter((f) => f.steps.includes(beat.beat_id));
      expect([...beat.pinned_source_refs!].sort(), beat.beat_id).toEqual(
        [...new Set(sources.flatMap((f) => f.sources))].sort()
      );
    }
  });

  it.each(lesson.quiz_asset_ids)('%s: the twin makes a wrong option of the quiz right', (id) => {
    const twin = check(`${id}_twin`);
    expect(twin.twin_of_asset_id).toBe(id);
    expect(rightLabel(twin.asset_id)).not.toBe(rightLabel(id));
    const generic = (label: string) => label.replace(/the (?:publisher|archive)'s/, 'their');
    expect(check(id).options.map((o) => generic(o.label))).toContain(
      generic(rightLabel(twin.asset_id))
    );
  });
});
