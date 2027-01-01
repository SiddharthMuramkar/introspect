import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { ConceptCheckAssetSchema, LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** Ticket #276: every combination of the two labs in `ccdvp-record-a-run` (8 + 24). */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const COURSE = path.resolve(process.cwd(), 'content/courses/ccdv-p');
const readYaml = (relPath: string): unknown =>
  parseYaml(fs.readFileSync(path.join(COURSE, relPath), 'utf8'));
const readAsset = (assetId: string) =>
  WidgetAssetSchema.parse(readYaml(`assets/ccdvp-monitoring/${assetId}.yaml`));

function readLab(assetId: string) {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  return { lab: asset.lab, open: () => createLabPlayer(asset) as unknown as Player };
}

const rightRows = (player: Player): Record<string, boolean> =>
  Object.fromEntries(
    Object.entries(player.screen.run!.rows).map(([id, row]) => [id, row.right])
  );

describe('ccdvp_record_run_id_lab: 2 × 2 × 2 = 8 combinations', () => {
  const { lab, open } = readLab('ccdvp_record_run_id_lab');
  const LINES = [
    'The record answers none of the 4 questions.',
    null,
    'The record answers 2 of 4 questions.',
    'The record answers 3 of 4 questions.',
    'The record answers all 4 questions.',
  ];

  function run(recorded: 'coordinator' | 'every_step', passId: boolean, namesParent: boolean) {
    const player = open();
    const settings = { recorded, links: { pass_id: passId, names_parent: namesParent } };
    player.act({ type: 'run' }, { settings, guess: 'two_or_three' });
    return player;
  }

  it('passes the dry run of all 8 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(lab, open);
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(8 + 1);
  });

  it('opens with the coordinator alone, which answers no question', () => {
    const player = open();
    expect(player.draft).toEqual({
      settings: { recorded: 'coordinator', links: { pass_id: false, names_parent: false } },
      guess: null,
    });
    expect(player.screen.run).toBeNull();
    const shown = run('coordinator', false, false).screen.run!;
    expect(Object.values(shown.rows).some((row) => row.right)).toBe(false);
    expect(shown.why).toContain('the run ended badly');
  });

  it('answers a question just when the records it needs are there', () => {
    const winners: string[] = [];
    for (const recorded of ['coordinator', 'every_step'] as const) {
      for (const passId of [false, true]) {
        for (const namesParent of [false, true]) {
          const label = `${recorded} / ${passId} / ${namesParent}`;
          const player = run(recorded, passId, namesParent);
          const every = recorded === 'every_step';
          const rows = {
            which_worker: every && namesParent,
            which_call: every,
            how_long: every,
            was_it_server: every && passId,
          };
          expect(rightRows(player), label).toEqual(rows);
          const count = Object.values(rows).filter(Boolean).length;
          expect(player.screen.run!.line, label).toBe(LINES[count]);
          expect(player.screen.run!.goalReached, label).toBe(count === 4);
          expect(player.completed, label).toBe(count === 4);
          if (player.completed) winners.push(label);
        }
      }
    }
    expect(winners).toEqual(['every_step / true / true']);
  });

  it("shows the server's part as a run of its own when the ID isn't passed on", () => {
    for (const namesParent of [false, true]) {
      const { rows } = run('every_step', false, namesParent).screen.run!;
      expect(rows.was_it_server.text).toContain('a run of its own');
    }
  });
});

describe('ccdvp_record_clinic_text_lab: 3 × 2 × 2 × 2 = 24 combinations', () => {
  const { lab, open } = readLab('ccdvp_record_clinic_text_lab');
  const CHATS = ['ids_only', 'full_shared', 'tests_locked'] as const;
  const SOURCES = ['name_only', 'passage_id'] as const;
  const DETAILS = ['raw_live', 'tests_only'] as const;
  const FEATURES = ['messages_api', 'batch_files'] as const;
  const ALL = CHATS.flatMap((chat) =>
    SOURCES.flatMap((source) =>
      DETAILS.flatMap((detail) => FEATURES.map((feature) => ({ chat, source, detail, feature })))
    )
  );
  type Combination = (typeof ALL)[number];

  function run({ chat, source, detail, feature }: Combination) {
    const player = open();
    const settings = {
      chat_text: chat,
      source_fields: source,
      step_detail: detail,
      api_feature: feature,
    };
    player.act({ type: 'run' }, { settings, guess: 'two_or_three' });
    return player;
  }

  it('passes the dry run of all 24 combinations and the reset', () => {
    expect(ALL).toHaveLength(24);
    const result = guessAndRunForm.dryRun(lab, open);
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(24 + 1);
  });

  it('opens with nearly everything recorded, and just the passage check passes', () => {
    expect(open().draft).toEqual({
      settings: {
        chat_text: 'full_shared',
        source_fields: 'passage_id',
        step_detail: 'raw_live',
        api_feature: 'batch_files',
      },
      guess: null,
    });
    const opening = run({
      chat: 'full_shared',
      source: 'passage_id',
      detail: 'raw_live',
      feature: 'batch_files',
    });
    expect(rightRows(opening)).toEqual({
      finds_passage: true,
      explains_tool: false,
      hides_patients: false,
      inside_agreement: false,
    });
  });

  it('follows the four rules in every combination, with one winner', () => {
    const winners: Combination[] = [];
    for (const combination of ALL) {
      const label = Object.values(combination).join(' / ');
      const { chat, source, detail, feature } = combination;
      const player = run(combination);
      const rows = {
        finds_passage: source === 'passage_id',
        explains_tool: detail === 'tests_only' && chat !== 'ids_only',
        hides_patients: detail === 'tests_only' && chat !== 'full_shared',
        inside_agreement: feature === 'messages_api',
      };
      expect(rightRows(player), label).toEqual(rows);
      const count = Object.values(rows).filter(Boolean).length;
      const { line, why, goalReached } = player.screen.run!;
      expect(line, label).toBe(
        [
          'None of the 4 checks passes.',
          '1 of 4 checks passes.',
          '2 of 4 checks pass.',
          '3 of 4 checks pass.',
          'All 4 checks pass.',
        ][count]
      );
      expect(goalReached, label).toBe(count === 4);
      expect(player.completed, label).toBe(count === 4);
      if (player.completed) {
        winners.push(combination);
        // Who wins on the first run still reads the two facts that the quiz asks about
        expect(player.screen.run!.note).toContain('before your hook changes it');
        expect(player.screen.run!.note).toContain("doesn't cover Message Batches");
      }

      // The explanation never blames a setting that is right
      if (rows.inside_agreement) expect(why, label).not.toContain('Message Batches');
      if (rows.hides_patients) expect(why, label).not.toContain('before your hook');
      if (chat !== 'full_shared') expect(why, label).not.toContain('reads real chats');
      if (rows.finds_passage) expect(why, label).not.toMatch(/version/);
    }
    expect(winners).toEqual([
      {
        chat: 'tests_locked',
        source: 'passage_id',
        detail: 'tests_only',
        feature: 'messages_api',
      },
    ]);
  });
});

describe('ccdvp-record-a-run: the Lesson, its walkthrough and its recall twins', () => {
  const lesson = LessonSchema.parse(
    readYaml('lessons/ccdvp-monitoring/ccdvp-record-a-run.yaml')
  );
  const check = (assetId: string) =>
    ConceptCheckAssetSchema.parse(readYaml(`assets/ccdvp-monitoring/${assetId}.yaml`));
  const rightLabel = (assetId: string) => {
    const { options, server_only } = check(assetId);
    return options.find((o) => o.option_id === server_only.correct_option_ids[0])!.label;
  };

  it('keeps every Step within 60 to 120 words and pins the sources of its checked facts', () => {
    expect(lesson.teaching_beats.map((beat) => beat.beat_id)).toEqual([
      'beat_1_one_run_id',
      'beat_2_searchable_log',
      'beat_3_count_tokens_once',
      'beat_4_keep_enough_text',
    ]);
    expect(lesson.checked_facts).toHaveLength(3);
    for (const beat of lesson.teaching_beats) {
      const words = beat.learner!.explain.trim().split(/\s+/).length;
      expect(words, beat.beat_id).toBeGreaterThanOrEqual(60);
      expect(words, beat.beat_id).toBeLessThanOrEqual(120);
      const sources = lesson.checked_facts!.filter((f) => f.steps.includes(beat.beat_id));
      expect([...(beat.pinned_source_refs ?? [])].sort(), beat.beat_id).toEqual(
        [...new Set(sources.flatMap((f) => f.sources))].sort()
      );
    }
  });

  it('adds up the invented token numbers of the walkthrough', () => {
    const walk = readAsset('ccdvp_record_tokens_cache_walk');
    if (walk.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
    const [tokens, cache] = walk.stages;
    const calls = [38_000, 12_000, 10_000];
    const sum = calls.reduce((total, n) => total + n, 0);
    for (const n of [...calls, sum, 9_000]) {
      expect(tokens.prompt_markdown).toContain(n.toLocaleString('en-US'));
    }
    expect(
      tokens.choices.map((c) => [Number(c.label.split(':')[0].replace(',', '')), c.risk_level])
    ).toEqual([
      [2 * sum, 'high'],
      [sum - 10_000, 'medium'],
      [sum, 'low'],
      [sum + 2 * 9_000, 'high'],
    ]);
    expect(tokens.choices.every((c) => c.next_stage_id === cache.stage_id)).toBe(true);
    expect(cache.choices.filter((c) => c.risk_level === 'low').map((c) => c.choice_id)).toEqual([
      'another_order',
    ]);
  });

  it('counts each message ID once in Quiz 2 and its twin', () => {
    const replies = {
      ccdvp_record_quiz_2: [12_000, 15_000],
      ccdvp_record_quiz_2_twin: [15_000, 24_000, 24_000],
    };
    for (const [assetId, tokens] of Object.entries(replies)) {
      for (const n of tokens) {
        expect(check(assetId).prompt_markdown).toContain(n.toLocaleString('en-US'));
      }
      const sum = tokens.reduce((total, n) => total + n, 0);
      expect(rightLabel(assetId)).toBe(sum.toLocaleString('en-US'));
    }
  });

  it.each(lesson.quiz_asset_ids)('%s: the twin makes a wrong option of the quiz right', (id) => {
    const twin = check(`${id}_twin`);
    expect(twin.twin_of_asset_id).toBe(id);
    expect(twin.covers_beat_id).toBe(check(id).covers_beat_id);
    expect(rightLabel(twin.asset_id)).not.toBe(rightLabel(id));
    expect(check(id).options.map((o) => o.label)).toContain(rightLabel(twin.asset_id));
  });
});
