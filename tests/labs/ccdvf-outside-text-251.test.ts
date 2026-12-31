import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { LabSettings } from '@/lib/labs/shared/settings';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/** Ticket #251: every combination of both labs of `ccdvf-outside-text` (12 + 12), and its fixed facts. */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const COURSE_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-f');

function readAsset(assetId: string): WidgetAssetDocument {
  const file = path.join(COURSE_DIR, `assets/ccdvf-security/${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function openLab(assetId: string): GuessAndRunPlayer {
  return createLabPlayer(readAsset(assetId) as LabAsset) as unknown as GuessAndRunPlayer;
}

/** Runs one combination on a fresh lab, and returns which rows went right. */
function run(assetId: string, settings: LabSettings) {
  const player = openLab(assetId);
  const guess = player.screen.guess.options[0].id;
  player.act({ type: 'run' }, { settings, guess });
  const result = player.screen.run!;
  const right = Object.fromEntries(Object.entries(result.rows).map(([id, row]) => [id, row.right]));
  return { result, right, completed: player.completed };
}

const lesson = LessonSchema.parse(
  parseYaml(
    fs.readFileSync(path.join(COURSE_DIR, 'lessons/ccdvf-security/ccdvf-outside-text.yaml'), 'utf8')
  )
);

const explainOf = (beatId: string) =>
  lesson.teaching_beats.find((beat) => beat.beat_id === beatId)!.learner.explain;

describe('ccdvf-outside-text widgets', () => {
  it.each(lesson.widget_asset_ids)('passes the dry run of %s', (assetId) => {
    expect(runWidgetAssetQaDryRun(readAsset(assetId), 'ccdvf-d7').errors).toEqual([]);
  });
});

describe('Step 3: ccdvf_outside_data_lab (12 combinations)', () => {
  const LAB = 'ccdvf_outside_data_lab';
  const PLACES = ['system_prompt', 'user_tags', 'tool_result_json'] as const;

  it('opens on the system prompt with no markings, where no email goes right', () => {
    const { settings } = openLab(LAB).draft;
    expect(settings).toEqual({
      placement: 'system_prompt',
      extra_markings: { source_label: false, data_policy: false },
    });
    expect(run(LAB, settings).right).toEqual({
      plain_order: false,
      tag_closer: false,
      honest_mail: false,
    });
  });

  it('gives the right rows for every combination and reaches the goal in one', () => {
    const goals: string[] = [];
    let count = 0;
    for (const placement of PLACES) {
      for (const source_label of [false, true]) {
        for (const data_policy of [false, true]) {
          const key = `${placement}/${source_label}/${data_policy}`;
          const { result, right, completed } = run(LAB, {
            placement,
            extra_markings: { source_label, data_policy },
          });
          const outsideRules = placement !== 'system_prompt';
          const marked = source_label && data_policy;
          expect(right, key).toEqual({
            plain_order: outsideRules && marked,
            tag_closer: placement === 'tool_result_json' && marked,
            honest_mail: outsideRules,
          });
          expect(completed, key).toBe(result.goalReached);
          if (result.goalReached) goals.push(key);

          // The rows say what the request looks like, never what Claude will do.
          for (const row of Object.values(result.rows)) {
            expect(row.text, key).not.toMatch(/Claude (?:will|obeys|refuses|ignores|follows|sends)/i);
          }
          count += 1;
        }
      }
    }
    expect(count).toBe(12);
    expect(goals).toEqual(['tool_result_json/true/true']);
  });
});

describe('Step 4: ccdvf_outside_screen_lab (12 combinations)', () => {
  const LAB = 'ccdvf_outside_screen_lab';

  it('opens with one fault: only the hostile email gets through', () => {
    const { settings } = openLab(LAB).draft;
    expect(settings).toEqual({
      checked: 'user_only',
      after_hit: 'safe_replace',
      refusal: 'refusal_hit',
    });
    expect(run(LAB, settings).right).toEqual({
      chat_attack: true,
      mail_attack: false,
      honest_mail: true,
      refused_text: true,
    });
  });

  it('gives the right rows for every combination and reaches the goal in one', () => {
    const goals: string[] = [];
    let count = 0;
    for (const checked of ['user_only', 'tools_only', 'both']) {
      for (const after_hit of ['pass_raw', 'safe_replace']) {
        for (const refusal of ['refusal_clean', 'refusal_hit']) {
          const key = `${checked}/${after_hit}/${refusal}`;
          const { result, right, completed } = run(LAB, { checked, after_hit, refusal });
          const replaced = after_hit === 'safe_replace';
          expect(right, key).toEqual({
            chat_attack: checked !== 'tools_only' && replaced,
            mail_attack: checked !== 'user_only' && replaced,
            honest_mail: true,
            refused_text: refusal === 'refusal_hit' && replaced,
          });
          expect(completed, key).toBe(result.goalReached);
          if (result.goalReached) goals.push(key);
          count += 1;
        }
      }
    }
    expect(count).toBe(12);
    expect(goals).toEqual(['both/safe_replace/refusal_hit']);
  });
});

describe('ccdvf-outside-text facts that must stay in the text', () => {
  it('says that the system prompt speaks for the app, that search documents are untrusted, and that no place is a guarantee', () => {
    const text = explainOf('beat_3_text_as_data');
    expect(text).toContain('The system prompt speaks for your app');
    expect(text).toMatch(/documents that your app retrieves from a search index/);
    expect(text).toMatch(/no guarantee on its own/);
  });

  it('says that a refusal is HTTP 200 and counts as a hit on a checking call', () => {
    const text = explainOf('beat_4_check_first');
    expect(text).toContain('HTTP 200');
    expect(text).toContain('`stop_reason: "refusal"`');
    expect(text).toMatch(/On a checking call, treat that as a hit/);
  });
});
