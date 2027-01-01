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

/** Ticket #267: every combination of the two labs in `ccarp-pick-where-claude-runs` (16 + 16). */

type RulePlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
type FeaturesPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const COURSE = path.resolve(process.cwd(), 'content/courses/ccar-p');
const readYaml = (relPath: string): unknown =>
  parseYaml(fs.readFileSync(path.join(COURSE, relPath), 'utf8'));
const readAsset = (assetId: string) =>
  WidgetAssetSchema.parse(readYaml(`assets/ccarp-whole-design/${assetId}.yaml`));

describe('ccarp_where_rule_lab: 2 × 2 × 2 × 2 = 16 combinations', () => {
  const asset = readAsset('ccarp_where_rule_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
    throw new Error('not a change_a_fact lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as RulePlayer;
  const FACTS = ['provider_only', 'us_only', 'zdr_signed', 'api_skills'] as const;
  type Facts = Record<(typeof FACTS)[number], FactState>;
  const factsFor = (bits: number) =>
    Object.fromEntries(
      FACTS.map((id, i): [string, FactState] => [id, (bits >> i) & 1 ? 'other' : 'start'])
    ) as Facts;

  const expectedBest = (facts: Facts): string => {
    if (facts.provider_only === 'other') {
      return facts.api_skills === 'other' ? 'google_with_sdk' : 'google_surface';
    }
    return facts.us_only === 'other' ? 'claude_us' : 'claude_global';
  };

  /** The deciding sentence and the four rounds, up to free play. */
  function playToFree(player: RulePlayer) {
    player.act({ type: 'click_sentence', sentenceId: 'us_only' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'us_only', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('claude_us');
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('trick');
    player.act({ type: 'pick_answer', answerId: 'claude_us' });
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'provider_only', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('google_surface');
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'api_skills', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('google_with_sdk');
  }

  it('passes the dry run', () => {
    expect(changeAFactForm.dryRun(lab, open).problems).toEqual([]);
  });

  it('opens on the global setting, and only the sentence about the country decides', () => {
    const player = open();
    expect(player.screen.phase).toBe('find');
    expect(player.screen.bestAnswerId).toBe('claude_global');
    expect(player.completed).toBe(false);
    expect(lab.sentences.filter((s) => s.decides).map((s) => s.id)).toEqual(['us_only']);
    for (const id of ['goal_line', 'provider_only', 'zdr_signed', 'api_skills']) {
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(false);
    }
  });

  it('gives each of the 16 combinations the answer of the rule, and retention never matters', () => {
    const seen: Record<string, number> = {};
    for (let bits = 0; bits < 16; bits += 1) {
      const facts = factsFor(bits);
      const label = JSON.stringify(facts);
      const { best, why } = findBestAnswer(lab, facts);
      expect(best, label).toBe(expectedBest(facts));
      const flipped: Facts = {
        ...facts,
        zdr_signed: facts.zdr_signed === 'start' ? 'other' : 'start',
      };
      expect(findBestAnswer(lab, flipped).best, label).toBe(best);

      // The reason names the US whenever the contract does, on each surface
      if (facts.us_only === 'other') expect(why, label).toMatch(/\bUS\b/);
      // Google's US endpoint meets the US rule, too, so the reason says why the Claude API wins
      if (best === 'claude_us') expect(why, label).toMatch(/Google/);
      // The agreement doesn't cover Skills that are uploaded through Anthropic's API
      const uncovered =
        facts.provider_only === 'start' &&
        facts.zdr_signed === 'other' &&
        facts.api_skills === 'other';
      expect(/doesn't cover Skills/.test(why), label).toBe(uncovered);
      seen[best] = (seen[best] ?? 0) + 1;
    }
    expect(seen).toEqual({
      claude_global: 4,
      claude_us: 4,
      google_surface: 4,
      google_with_sdk: 4,
    });
  });

  it('plays the four rounds to the end, then shows each of the 16 combinations in free play', () => {
    const player = open();
    playToFree(player);
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    for (let bits = 0; bits < 16; bits += 1) {
      const wanted = factsFor(bits);
      for (const factId of FACTS) {
        if (player.screen.facts![factId].state !== wanted[factId]) {
          player.act({ type: 'switch_fact', factId, to: wanted[factId] });
        }
      }
      expect(player.screen.bestAnswerId, JSON.stringify(wanted)).toBe(expectedBest(wanted));
    }
  });
});

describe('ccarp_where_features_lab: 4 × 2 × 2 = 16 combinations', () => {
  const asset = readAsset('ccarp_where_features_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as FeaturesPlayer;

  /** What the official pages say about each surface. Every row follows from this. */
  const SURFACES = {
    claude_api: { operator: 'Anthropic', batches: true, skillsApi: true, inAws: true },
    bedrock: { operator: 'AWS', batches: false, skillsApi: false, inAws: true },
    google_cloud: { operator: 'Google', batches: false, skillsApi: false, inAws: false },
    foundry: { operator: 'Anthropic', batches: false, skillsApi: false, inAws: false },
  } as const;
  type Surface = keyof typeof SURFACES;
  const NIGHTLY = ['message_batches', 'aws_queue'] as const;
  const SKILLS = ['skills_api', 'local_files'] as const;
  const ALL = (Object.keys(SURFACES) as Surface[]).flatMap((surface) =>
    NIGHTLY.flatMap((nightly) => SKILLS.map((skills) => ({ surface, nightly, skills })))
  );

  function run(settings: (typeof ALL)[number]) {
    const player = open();
    player.act({ type: 'run' }, { settings, guess: 'three' });
    return { shown: player.screen.run!, completed: player.completed };
  }

  it('passes the dry run of all 16 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(lab, open);
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(16 + 1);
  });

  it('opens on a plan whose features all work but which breaks the contract', () => {
    const player = open();
    const settings = {
      surface: 'claude_api',
      nightly: 'message_batches',
      skills: 'skills_api',
    } as const;
    expect(player.draft).toEqual({ settings, guess: null });
    expect(player.screen.run).toBeNull();
    const { shown, completed } = run(settings);
    expect(Object.entries(shown.rows).filter(([, row]) => !row.right).map(([id]) => id)).toEqual([
      'aws_only',
    ]);
    expect(completed).toBe(false);
  });

  it('shows in every combination what follows from the surface, and has one winner', () => {
    expect(ALL).toHaveLength(16);
    const winners: string[] = [];
    for (const settings of ALL) {
      const label = Object.values(settings).join(' / ');
      const facts = SURFACES[settings.surface];
      const { shown, completed } = run(settings);
      const rows = {
        aws_only: facts.operator === 'AWS',
        reports_ready: settings.nightly === 'aws_queue' || facts.batches,
        skills_load: settings.skills === 'local_files' || facts.skillsApi,
        team_work: facts.inAws,
      };
      expect(
        Object.fromEntries(Object.entries(shown.rows).map(([id, row]) => [id, row.right])),
        label
      ).toEqual(rows);

      const count = Object.values(rows).filter(Boolean).length;
      expect(shown.line, label).toBe(
        [
          'None of the 4 rows is right.',
          '1 of 4 rows is right.',
          '2 of 4 rows are right.',
          '3 of 4 rows are right.',
          '4 of 4 rows are right.',
        ][count]
      );
      expect(shown.goalReached, label).toBe(count === 4);
      expect(completed, label).toBe(count === 4);
      if (completed) winners.push(label);

      expect(shown.rows.aws_only.text, label).toContain(`${facts.operator} runs Claude here`);
      if (facts.inAws) {
        const extraParts =
          Number(settings.nightly === 'aws_queue') + Number(settings.skills === 'local_files');
        expect(shown.rows.team_work.text, label).toContain(
          ['no extra part', 'one extra part', 'two extra parts'][extraParts]
        );
      }
    }
    expect(winners).toEqual(['bedrock / aws_queue / local_files']);
  });
});

describe('ccarp-pick-where-claude-runs: the Lesson and its recall twins', () => {
  const lesson = LessonSchema.parse(
    readYaml('lessons/ccarp-whole-design/ccarp-pick-where-claude-runs.yaml')
  );
  const check = (assetId: string) =>
    ConceptCheckAssetSchema.parse(readYaml(`assets/ccarp-whole-design/${assetId}.yaml`));
  const rightLabel = (assetId: string) => {
    const { options, server_only } = check(assetId);
    return options.find((o) => o.option_id === server_only.correct_option_ids[0])!.label;
  };

  it('keeps every Step within 60 to 120 words and pins the sources of its checked facts', () => {
    expect(lesson.teaching_beats.map((beat) => beat.beat_id)).toEqual([
      'beat_1_who_runs_each_surface',
      'beat_2_residency_rule_first',
      'beat_3_missing_features',
      'beat_4_what_you_give_up',
    ]);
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

  it.each(lesson.quiz_asset_ids)('%s: another fact decides the twin, so the answer of the quiz is not right there', (id) => {
    const twin = check(`${id}_twin`);
    expect(twin.twin_of_asset_id).toBe(id);
    expect(rightLabel(twin.asset_id)).not.toBe(rightLabel(id));
    expect(twin.prompt_markdown).not.toBe(check(id).prompt_markdown);
    expect(new Set(twin.options.map((o) => o.label)).size).toBe(4);
  });
});
