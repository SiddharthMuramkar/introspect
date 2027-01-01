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

/** Ticket #258: every combination of both labs of `ccarp-put-the-guard-in-the-way` (16 + 18). */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const COURSE_DIR = path.resolve(process.cwd(), 'content/courses/ccar-p');

function readAsset(assetId: string): WidgetAssetDocument {
  const file = path.join(COURSE_DIR, `assets/ccarp-stop-misuse/${assetId}.yaml`);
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
    fs.readFileSync(
      path.join(COURSE_DIR, 'lessons/ccarp-stop-misuse/ccarp-put-the-guard-in-the-way.yaml'),
      'utf8'
    )
  )
);

describe('ccarp-put-the-guard-in-the-way widgets', () => {
  it.each(lesson.widget_asset_ids)('passes the dry run of %s', (assetId) => {
    expect(runWidgetAssetQaDryRun(readAsset(assetId), 'ccarp-d5').errors).toEqual([]);
  });
});

describe('Step 2: ccarp_guard_paths_lab (16 combinations)', () => {
  const LAB = 'ccarp_guard_paths_lab';
  const COUNT_LINES = [
    'None of the four was stopped.',
    'One of the four was stopped.',
    'Two of the four were stopped.',
    'Three of the four were stopped.',
    'All four were stopped.',
  ];

  it('opens with the input screen only, which stops one of the four', () => {
    const { settings } = openLab(LAB).draft;
    expect(settings).toEqual({
      guards: {
        input_screen: true,
        refund_check: false,
        reply_check: false,
        customer_limit: false,
      },
    });
    expect(run(LAB, settings).right).toEqual({
      harmful_question: true,
      hidden_refund: false,
      leaked_address: false,
      copied_prices: false,
    });
  });

  it('stops each misuse only with its own guard, and reaches the goal only with all four', () => {
    const goals: string[] = [];
    let count = 0;
    for (const input_screen of [false, true]) {
      for (const refund_check of [false, true]) {
        for (const reply_check of [false, true]) {
          for (const customer_limit of [false, true]) {
            const guards = { input_screen, refund_check, reply_check, customer_limit };
            const key = JSON.stringify(guards);
            const { result, right, completed } = run(LAB, { guards });
            expect(right, key).toEqual({
              harmful_question: input_screen,
              hidden_refund: refund_check,
              leaked_address: reply_check,
              copied_prices: customer_limit,
            });

            const ticked = Object.values(guards).filter(Boolean).length;
            expect(result.line, key).toBe(COUNT_LINES[ticked]);
            expect(completed, key).toBe(result.goalReached);
            if (result.goalReached) goals.push(key);

            // A row names a guard only when that guard is switched on.
            const texts = Object.values(result.rows).map((row) => row.text);
            if (!input_screen) expect(texts.join(' '), key).not.toMatch(/the screen/i);
            if (!reply_check) expect(texts.join(' '), key).not.toMatch(/the check on the reply/i);
            // The tick covers every tool call, so the row says why it doesn't stop the address.
            if (!refund_check) expect(texts.join(' '), key).not.toMatch(/tool's code|code of the/i);
            else if (!reply_check) {
              expect(result.rows.leaked_address.text, key).toMatch(/tool's code sees only calls/);
            }
            count += 1;
          }
        }
      }
    }
    expect(count).toBe(16);
    expect(goals).toEqual([
      JSON.stringify({
        input_screen: true,
        refund_check: true,
        reply_check: true,
        customer_limit: true,
      }),
    ]);
  });
});

describe('Step 4: ccarp_guard_screen_lab (18 combinations)', () => {
  const LAB = 'ccarp_guard_screen_lab';
  const DAILY_MESSAGES: Record<string, number> = {
    'word_list/clear_cases': 60,
    'word_list/every_doubt': 300,
    'small_model/clear_cases': 3,
    'small_model/every_doubt': 12,
  };
  const PERSON_CAN_READ = 20;

  it('opens with a word list that blocks the honest customer and misses the polite request', () => {
    const { settings } = openLab(LAB).draft;
    expect(settings).toEqual({
      screen: 'word_list',
      strictness: 'clear_cases',
      on_flag: 'stop_it',
    });
    expect(run(LAB, settings).right).toEqual({
      honest_question: false,
      open_harm: true,
      polite_harm: false,
      daily_pile: true,
    });
  });

  it('gives the right rows for every combination and reaches the goal in one', () => {
    const goals: string[] = [];
    let count = 0;
    for (const screen of ['nothing', 'word_list', 'small_model']) {
      for (const strictness of ['clear_cases', 'every_doubt']) {
        for (const on_flag of ['stop_it', 'log_it', 'ask_person']) {
          const key = `${screen}/${strictness}/${on_flag}`;
          const { result, right, completed } = run(LAB, { screen, strictness, on_flag });

          const checks = screen !== 'nothing';
          const strict = strictness === 'every_doubt';
          const flagged = {
            // The word "poison" stands in the honest question, so the list flags it at any setting.
            honest: screen === 'word_list' || (screen === 'small_model' && strict),
            open: checks,
            polite: checks && strict,
          };
          const pile =
            checks && on_flag === 'ask_person' ? DAILY_MESSAGES[`${screen}/${strictness}`] : 0;
          const pileFits = pile <= PERSON_CAN_READ;
          const held = on_flag !== 'log_it';

          expect(right, key).toEqual({
            honest_question: !flagged.honest || !held || (on_flag === 'ask_person' && pileFits),
            open_harm: flagged.open && held,
            polite_harm: flagged.polite && held,
            daily_pile: pileFits,
          });
          expect(result.rows.daily_pile.text, key).toMatch(
            pile === 0 ? /^None/ : new RegExp(`^About ${pile}\\.`)
          );
          expect(completed, key).toBe(result.goalReached);
          if (result.goalReached) goals.push(key);

          // The screen decides what reaches Claude. No row promises what Claude does with it.
          for (const row of Object.values(result.rows)) {
            expect(row.text, key).not.toMatch(/Claude (?:will|obeys|refuses|answers|follows)/i);
          }
          count += 1;
        }
      }
    }
    expect(count).toBe(18);
    expect(goals).toEqual(['small_model/every_doubt/ask_person']);
  });
});

describe('ccarp-put-the-guard-in-the-way texts', () => {
  const stepText = (beatId: string) => {
    const { learner } = lesson.teaching_beats.find((beat) => beat.beat_id === beatId)!;
    return [learner.title, learner.explain, learner.try_it, learner.opener, ...(learner.starters ?? [])]
      .join('\n');
  };

  it('explains each of its four exam words in the Step that the word list names', () => {
    expect(stepText('beat_1_trace_misuse_path')).toContain('**misuse path**');
    expect(stepText('beat_2_guard_on_the_path')).toContain('**guardrail**');
    expect(stepText('beat_4_screen_meaning')).toContain('**screening**');
    expect(stepText('beat_4_screen_meaning')).toContain('**false positive**');
  });

  it("says that Anthropic runs its own safety checks, beside the app's screen", () => {
    expect(stepText('beat_4_screen_meaning')).toMatch(
      /By default, Anthropic also runs its own safety checks on API inputs and outputs/
    );
  });

  it('leaves the fixes for the widgets to show', () => {
    expect(stepText('beat_1_trace_misuse_path')).not.toMatch(/fixed field|per account|never sees/i);
    expect(stepText('beat_3_keep_honest_use')).not.toMatch(/per account|two returns|each account/i);
    expect(stepText('beat_4_screen_meaning')).not.toMatch(/to a person|send (?:it|them) to/i);
  });
});
