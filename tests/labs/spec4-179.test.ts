import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import { buildSizeRequest } from '@/lib/labs/request-lab/size/evaluate';
import { summarizeSizeForTutor } from '@/lib/labs/request-lab/size/tutor-summary';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { summarizeChangeAFactForTutor } from '@/lib/labs/what-if-lab/change-a-fact/tutor-summary';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { summarizeGuessAndRunForTutor } from '@/lib/labs/what-if-lab/guess-and-run/tutor-summary';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

const ROOT = process.cwd();

function loadAsset(relPath: string): WidgetAssetDocument {
  const raw = parseYaml(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
  return WidgetAssetSchema.parse(raw);
}

function loadLesson(relPath: string) {
  const raw = parseYaml(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
  return LessonSchema.parse(raw);
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

describe('Spec 4 #179 — 4.2.1 Step 1: Bug reports and quote requests (20 combinations)', () => {
  const asset = loadAsset('content/assets/domain-4/asset_d4_t2_l1_json_request.yaml');

  it('passes WidgetAssetSchema and QA dryRun with no size line and 5 options in "How to ask"', () => {
    expect(asset.widget_kind).toBe('request_lab');
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected request_lab size form');
    }

    expect(asset.lab.limit_tokens).toBeUndefined();
    expect(asset.lab.goal).toBe('Get both messages as the right record.');
    expect(asset.lab.controls).toHaveLength(3);

    const [msgCtrl, askCtrl, strictCtrl] = asset.lab.controls;
    expect(msgCtrl.type).toBe('options');
    expect(msgCtrl.label).toBe('The message');
    if (msgCtrl.type === 'options') {
      expect(msgCtrl.start).toBe('bug');
      expect(msgCtrl.options.map((o) => o.label)).toEqual([
        'The checkout failed 3 times today.',
        'Please send a quote for 12 pages.',
      ]);
    }

    expect(askCtrl.type).toBe('options');
    expect(askCtrl.label).toBe('How to ask');
    if (askCtrl.type === 'options') {
      expect(askCtrl.start).toBe('prose');
      expect(askCtrl.stacked).toBeUndefined();
      expect(askCtrl.options.map((o) => o.label)).toEqual([
        'JSON, please',
        'Two tools, `auto`',
        'Two tools, `any`',
        'Bug tool, forced',
        'Structured outputs',
      ]);
    }

    expect(strictCtrl.type).toBe('ticks');
    if (strictCtrl.type === 'ticks') {
      expect(strictCtrl.ticks).toEqual([
        { id: 'strict_tools', label: '`strict` on the tools', start: false },
      ]);
    }

    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, qa.errors.join('; ')).toBe(true);
  });

  it('exhaustively verifies all 20 combinations, reply_headers, 6 goal combos, strict behavior, and newer-models note scoping', () => {
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected request_lab size form');
    }

    const player = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
    expect(player.screen.limitTokens).toBeUndefined();

    const messages = ['bug', 'quote'] as const;
    const asks = ['prose', 'auto', 'any', 'forced', 'structured'] as const;
    const strictFlags = [false, true] as const;

    const repliesByCombo = new Map<
      string,
      {
        code: string;
        why: string;
        headers: ReadonlyArray<{ line: number; name: string }> | undefined;
      }
    >();
    const goalCombos: string[] = [];

    for (const message of messages) {
      for (const ask of asks) {
        for (const strict of strictFlags) {
          const settings = {
            message,
            ask,
            strict_opt: { strict_tools: strict },
          };
          const request = buildSizeRequest(player.screen, { settings, changed: true });
          expect(request.parts.some((p) => p.code.includes('claude-sonnet-4-6'))).toBe(true);
          expect(request.parts.every((p) => p.tokens === undefined)).toBe(true);

          player.act({ type: 'send' }, { settings, changed: true });
          const reply = player.screen.reply!;
          expect(reply).toBeDefined();
          expect(reply.error).toBeUndefined();

          const summary = summarizeSizeForTutor({
            screen: player.screen,
            draft: player.draft,
            completed: false,
          });
          assertZeroSecretsSerialized(summary, `4.2.1-s1-${message}-${ask}-${strict}`);
          expect('size' in summary).toBe(false);

          const key = `${message}:${ask}:${strict}`;
          repliesByCombo.set(key, {
            code: reply.code,
            why: reply.why,
            headers: reply.headers,
          });

          const parsed = JSON.parse(reply.code) as {
            role: string;
            content: Array<
              | { type: 'text'; text: string }
              | { type: 'tool_use'; name: string; input: Record<string, unknown> }
            >;
          };
          expect(parsed.role).toBe('assistant');
          const block = parsed.content[0];
          const lines = reply.code.split('\n');

          if (ask === 'prose') {
            expect(block.type).toBe('text');
            if (block.type === 'text') {
              expect(block.text).toContain('```json');
            }
            expect(reply.headers).toBeUndefined();
          } else if (ask === 'auto') {
            if (message === 'bug') {
              expect(block.type).toBe('tool_use');
              if (block.type === 'tool_use') {
                expect(block.name).toBe('log_bug');
                expect(block.input.failures).toBe(strict ? 3 : '3');
              }
              expect(reply.headers).toEqual([{ line: 5, name: 'Your data' }]);
              expect(lines[4]).toContain('"input":');
            } else {
              expect(block.type).toBe('text');
              expect(reply.headers).toBeUndefined();
            }
          } else if (ask === 'any') {
            expect(block.type).toBe('tool_use');
            if (block.type === 'tool_use') {
              if (message === 'bug') {
                expect(block.name).toBe('log_bug');
                expect(block.input.failures).toBe(strict ? 3 : '3');
              } else {
                expect(block.name).toBe('log_quote');
                expect(block.input.pages).toBe(strict ? 12 : '12');
              }
            }
            expect(reply.headers).toEqual([{ line: 5, name: 'Your data' }]);
            expect(lines[4]).toContain('"input":');
          } else if (ask === 'forced') {
            expect(block.type).toBe('tool_use');
            if (block.type === 'tool_use') {
              expect(block.name).toBe('log_bug');
              if (message === 'bug') {
                expect(block.input.failures).toBe(strict ? 3 : '3');
              } else {
                // Quote message forced into bug tool, and "12" as text when strict is off
                expect(block.input.failures).toBe(strict ? 12 : '12');
              }
            }
            expect(reply.headers).toEqual([{ line: 5, name: 'Your data' }]);
            expect(lines[4]).toContain('"input":');
          } else if (ask === 'structured') {
            expect(block.type).toBe('text');
            if (block.type === 'text') {
              const inner = JSON.parse(block.text) as Record<string, unknown>;
              if (message === 'bug') {
                expect(inner).toEqual({ kind: 'bug', area: 'checkout', failures: 3 });
              } else {
                expect(inner).toEqual({ kind: 'quote', pages: 12 });
              }
            }
            expect(reply.headers).toEqual([{ line: 5, name: 'Your data' }]);
            expect(lines[4]).toContain('"text":');
          }

          // No-tool and newer-models note ONLY in `any` and `structured` results, never the exam guide (#244)
          const hasNewerModelsNote =
            reply.why.includes('Structured outputs need no tool') &&
            reply.why.includes('newer models refuse both');
          expect(hasNewerModelsNote, key).toBe(ask === 'any' || ask === 'structured');
          expect(reply.why, key).not.toMatch(/exam guide/i);

          // Goal-reaching check
          if (/^Goal reached:/i.test(reply.why)) {
            goalCombos.push(key);
            expect(reply.why).toMatch(/other message works too/i);
          }
        }
      }
    }

    expect(repliesByCombo.size).toBe(20);

    // In first (`prose`) and last (`structured`) rows, ticking `strict` changes nothing
    for (const message of messages) {
      expect(repliesByCombo.get(`${message}:prose:false`)).toEqual(
        repliesByCombo.get(`${message}:prose:true`)
      );
      expect(repliesByCombo.get(`${message}:structured:false`)).toEqual(
        repliesByCombo.get(`${message}:structured:true`)
      );
    }

    // Exactly 6 combinations reach the goal: `any` + `strict`, and `structured` (both strict states)
    expect(goalCombos.sort()).toEqual([
      'bug:any:true',
      'bug:structured:false',
      'bug:structured:true',
      'quote:any:true',
      'quote:structured:false',
      'quote:structured:true',
    ]);
  });
});

describe('Spec 4 #179 — 4.2.1 Step 4: Checks before saving five quotes (8 combinations)', () => {
  const asset = loadAsset('content/assets/domain-4/asset_d4_t2_l1_quote_checks_lab.yaml');

  it('passes schema and dryRun with 5 compact rows, 3 unchecked boxes, and 3 guesses', () => {
    expect(asset.widget_kind).toBe('what_if_lab');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
      throw new Error('Expected what_if_lab guess_and_run');
    }

    expect(asset.lab.goal).toBe('Save only what is right, and know why the rest stopped.');
    expect(asset.lab.rows).toHaveLength(5);
    expect(asset.lab.rows.every((r) => r.detail === undefined)).toBe(true);
    expect(asset.lab.guess.options.map((o) => o.label)).toEqual([
      'All 5 go right',
      '3 or 4',
      '1 or 2',
    ]);
    expect(asset.lab.controls).toHaveLength(1);
    const ctrl = asset.lab.controls[0];
    expect(ctrl.type).toBe('ticks');
    expect(ctrl.label).toBe('Checks before saving');
    if (ctrl.type === 'ticks') {
      expect(ctrl.ticks).toEqual([
        { id: 'stop_reason', label: 'Read `stop_reason`', start: false },
        { id: 'add_lines', label: 'Add up the lines', start: false },
        { id: 'measure_title', label: 'Measure the title', start: false },
      ]);
    }

    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, qa.errors.join('; ')).toBe(true);
  });

  it('exhaustively verifies all 8 tick combinations and confirms only all three reach the goal', () => {
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
      throw new Error('Expected what_if_lab guess_and_run');
    }
    const player = createLabPlayer(asset) as unknown as LabPlayer<
      GuessAndRunScreen,
      GuessAndRunDraft,
      GuessAndRunAction
    >;

    const goalCombos: string[] = [];
    let count = 0;

    for (const stopReason of [false, true]) {
      for (const addLines of [false, true]) {
        for (const measureTitle of [false, true]) {
          count += 1;
          const draft: GuessAndRunDraft = {
            settings: {
              checks: {
                stop_reason: stopReason,
                add_lines: addLines,
                measure_title: measureTitle,
              },
            },
            guess: 'all_5',
          };
          player.act({ type: 'run' }, draft);
          const run = player.screen.run!;
          expect(run).toBeDefined();

          const byId = run.rows;
          expect(byId.ok_quote.right).toBe(true);
          expect(byId.cut_off.right).toBe(stopReason);
          expect(byId.refused.right).toBe(stopReason);
          expect(byId.wrong_total.right).toBe(addLines);
          expect(byId.long_title.right).toBe(measureTitle);

          if (stopReason) {
            expect(byId.cut_off.text).toMatch(/max_tokens/);
            expect(byId.refused.text).toMatch(/person/i);
            expect(run.note).toMatch(/`tool_use`.*`end_turn`/);
          } else {
            expect(byId.cut_off.text).toMatch(/fails/i);
            expect(byId.refused.text).toMatch(/fails/i);
          }

          if (addLines) {
            expect(byId.wrong_total.text).toMatch(/difference/i);
          } else {
            expect(byId.wrong_total.text).toMatch(/saved/i);
          }

          if (measureTitle) {
            expect(byId.long_title.text).toMatch(/limit/i);
          } else {
            expect(byId.long_title.text).toMatch(/refuses/i);
          }

          const allRight = Object.values(run.rows).every((r) => r.right);
          expect(run.goalReached).toBe(stopReason && addLines && measureTitle);
          expect(allRight).toBe(stopReason && addLines && measureTitle);
          if (allRight) {
            goalCombos.push(`${stopReason}:${addLines}:${measureTitle}`);
          }

          const summary = summarizeGuessAndRunForTutor({
            screen: player.screen,
            draft: player.draft,
            completed: allRight,
          });
          assertZeroSecretsSerialized(summary, `4.2.1-s4-${stopReason}-${addLines}-${measureTitle}`);
        }
      }
    }

    expect(count).toBe(8);
    expect(goalCombos).toEqual(['true:true:true']);
  });
});

describe('Spec 4 #179 — 4.2.3 Step 3: Freight record change-a-fact (8 combinations + rounds)', () => {
  const asset = loadAsset('content/assets/domain-4/asset_d4_t2_l3_freight_facts_lab.yaml');

  it('passes schema and dryRun with Fact 3 deciding, D never best with exact closing text, and rounds trick(1), B, A, C', () => {
    expect(asset.widget_kind).toBe('what_if_lab');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('Expected what_if_lab change_a_fact');
    }

    const lab = asset.lab;
    expect(lab.sentences).toHaveLength(4);
    expect(lab.sentences[0].text).toBe(
      "Claude's draft of a freight record says $700 for a charge that should be $1,200."
    );
    expect(lab.sentences.filter((s) => s.decides).map((s) => s.id)).toEqual(['repair_limit']);

    expect(lab.answers.map((a) => a.text)).toEqual([
      'Repair with the exact error',
      'Add the letter and repair',
      'Ask a person',
      'Send the same request again',
    ]);
    expect(lab.answers[3].fits).toBe('Only when the API was too busy and Claude never saw it.');

    expect(lab.rounds.map((r) => (r.type === 'trick' ? `trick:${r.switches}` : r.target))).toEqual([
      'trick:source_doc',
      'add_letter',
      'repair',
      'ask_person',
    ]);

    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, qa.errors.join('; ')).toBe(true);
  });

  it('exhaustively verifies all 8 fact combinations and plays through the complete guided round sequence', () => {
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('Expected what_if_lab change_a_fact');
    }
    const player = createLabPlayer(asset) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;

    // Phase 1: find — clicking a non-deciding sentence stays unsolved; Fact 3 (repair_limit) solves
    expect(player.screen.phase).toBe('find');
    expect(player.screen.bestAnswerId).toBe('ask_person');

    player.act({ type: 'click_sentence', sentenceId: 'source_doc' }, {});
    expect(player.screen.phase).toBe('find');
    expect(player.screen.solved).toBe(false);

    player.act({ type: 'click_sentence', sentenceId: 'repair_limit' }, {});
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' }, {});

    // Round 0: trick on Fact 1 (source_doc)
    expect(player.screen.phase).toBe('trick');
    expect(player.screen.round).toBe(0);
    expect(player.screen.facts?.source_doc.state).toBe('other');

    // Solve trick round by picking C (ask_person)
    player.act({ type: 'pick_answer', answerId: 'ask_person' }, {});
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('ask_person');
    player.act({ type: 'next' }, {});

    // Round 1: target B (add_letter) -> switch repair_limit to 'other'
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(1);
    player.act({ type: 'switch_fact', factId: 'repair_limit', to: 'other' }, {});
    expect(player.screen.bestAnswerId).toBe('add_letter');
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' }, {});

    // Round 2: target A (repair) -> switch source_doc back to 'start'
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(2);
    player.act({ type: 'switch_fact', factId: 'source_doc', to: 'start' }, {});
    expect(player.screen.bestAnswerId).toBe('repair');
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' }, {});

    // Round 3 (final): target C (ask_person) -> switching figures_agree to 'other' immediately completes and enters free play
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(3);
    player.act({ type: 'switch_fact', factId: 'figures_agree', to: 'other' }, {});
    expect(player.screen.bestAnswerId).toBe('ask_person');
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    expect(player.screen.summary?.find((s) => s.answerId === 'resend_same')?.fits).toBe(
      'Only when the API was too busy and Claude never saw it.'
    );

    // Also verify the other final-round solution (switching repair_limit back to 'start') completes Round 3 too
    const altPlayer = createLabPlayer(asset) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;
    altPlayer.act({ type: 'click_sentence', sentenceId: 'repair_limit' }, {});
    altPlayer.act({ type: 'next' }, {});
    altPlayer.act({ type: 'pick_answer', answerId: 'ask_person' }, {});
    altPlayer.act({ type: 'next' }, {});
    altPlayer.act({ type: 'switch_fact', factId: 'repair_limit', to: 'other' }, {});
    altPlayer.act({ type: 'next' }, {});
    altPlayer.act({ type: 'switch_fact', factId: 'source_doc', to: 'start' }, {});
    altPlayer.act({ type: 'next' }, {});
    altPlayer.act({ type: 'switch_fact', factId: 'repair_limit', to: 'start' }, {});
    expect(altPlayer.screen.bestAnswerId).toBe('ask_person');
    expect(altPlayer.screen.phase).toBe('free');
    expect(altPlayer.completed).toBe(true);

    // Exhaustively test all 8 combinations in free play
    const states = ['start', 'other'] as const;
    let cCount = 0;
    let aCount = 0;
    let bCount = 0;
    let dCount = 0;
    const seen = new Set<string>();

    const setTo = (target: Record<'source_doc' | 'figures_agree' | 'repair_limit', 'start' | 'other'>) => {
      for (const id of ['source_doc', 'figures_agree', 'repair_limit'] as const) {
        if (player.screen.facts![id].state !== target[id]) {
          player.act({ type: 'switch_fact', factId: id, to: target[id] }, {});
        }
      }
    };

    for (const sourceDoc of states) {
      for (const figuresAgree of states) {
        for (const repairLimit of states) {
          setTo({
            source_doc: sourceDoc,
            figures_agree: figuresAgree,
            repair_limit: repairLimit,
          });
          const key = `${sourceDoc}:${figuresAgree}:${repairLimit}`;
          seen.add(key);

          const expectedBest =
            repairLimit === 'start' || figuresAgree === 'other'
              ? 'ask_person'
              : sourceDoc === 'start'
                ? 'repair'
                : 'add_letter';
          expect(player.screen.bestAnswerId, key).toBe(expectedBest);

          if (expectedBest === 'ask_person') cCount += 1;
          else if (expectedBest === 'repair') aCount += 1;
          else if (expectedBest === 'add_letter') bCount += 1;
          else dCount += 1;

          const summary = summarizeChangeAFactForTutor({
            screen: player.screen,
            draft: player.draft,
            completed: player.completed,
          });
          assertZeroSecretsSerialized(summary, `4.2.3-s3-${key}`);
        }
      }
    }

    expect(seen.size).toBe(8);
    expect({ cCount, aCount, bCount, dCount }).toEqual({
      cCount: 6,
      aCount: 1,
      bCount: 1,
      dCount: 0,
    });
  });
});

describe('Spec 4 #179 — 4.2.3 Step 4: Museum wall text repair call (8 combinations)', () => {
  const asset = loadAsset('content/assets/domain-4/asset_d4_t2_l3_repair_request.yaml');

  it('passes schema and dryRun with no size line and opens with original + length ticked', () => {
    expect(asset.widget_kind).toBe('request_lab');
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected request_lab size form');
    }

    expect(asset.lab.limit_tokens).toBeUndefined();
    expect(asset.lab.goal).toBe('Get a text that fits the sign, and lose nothing.');
    expect(asset.lab.controls).toHaveLength(1);

    const ctrl = asset.lab.controls[0];
    expect(ctrl.type).toBe('ticks');
    expect(ctrl.label).toBe('The next request sends');
    if (ctrl.type === 'ticks') {
      expect(ctrl.ticks).toEqual([
        { id: 'original', label: 'Original text', start: true },
        { id: 'translation', label: 'Last translation', start: false },
        { id: 'length', label: 'Measured length and limit', start: true },
      ]);
    }

    const qa = runWidgetAssetQaDryRun(asset);
    expect(qa.ok, qa.errors.join('; ')).toBe(true);
  });

  it('exhaustively verifies all 8 combinations match the ticket table and only all three reach the goal', () => {
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected request_lab size form');
    }
    const player = createLabPlayer(asset) as unknown as LabPlayer<SizeScreen, SizeDraft, SizeAction>;
    const goalCombos: string[] = [];
    let count = 0;

    for (const original of [false, true]) {
      for (const translation of [false, true]) {
        for (const length of [false, true]) {
          count += 1;
          const settings = {
            next_request: { original, translation, length },
          };
          player.act({ type: 'send' }, { settings, changed: true });
          const reply = player.screen.reply!;
          expect(reply).toBeDefined();

          const parsed = JSON.parse(reply.code) as {
            role: string;
            content: Array<{ type: 'text'; text: string }>;
          };
          const text = parsed.content[0].text;
          const key = `${original}:${translation}:${length}`;

          if (original && translation && length) {
            // All three: fits (<= 300), right title, every fact (including both dates)
            expect(text.length, key).toBeLessThanOrEqual(300);
            expect(text, key).toContain("Mariner's Astrolabe");
            expect(text, key).toContain('1584');
            expect(text, key).toContain('1922');
            expect(reply.why, key).toMatch(/^Goal reached:/i);
          } else if (original && !translation && length) {
            // Original + length: fits, wrong title is back
            expect(text.length, key).toBeLessThanOrEqual(300);
            expect(text, key).toContain('Sea Compass');
            expect(text, key).not.toContain("Mariner's Astrolabe");
            expect(reply.why, key).toMatch(/wrong title/i);
          } else if (!original && translation && length) {
            // Translation + length: fits, a date is gone
            expect(text.length, key).toBeLessThanOrEqual(300);
            expect(text, key).toContain("Mariner's Astrolabe");
            expect(text, key).not.toContain('1584');
            expect(reply.why, key).toMatch(/1584.*gone/i);
          } else if (translation && !length) {
            // Translation with or without original, no length: exact same 412 characters
            expect(text.length, key).toBe(412);
            expect(reply.why, key).toMatch(/412/);
          } else if (original && !translation && !length) {
            // Original only: too long (> 300) and wrong title
            expect(text.length, key).toBeGreaterThan(300);
            expect(text, key).toContain('Sea Compass');
            expect(reply.why, key).toMatch(/too long/i);
          } else {
            // Length only or nothing: Claude asks for the text
            expect(text, key).toMatch(/send the wall text/i);
            expect(reply.why, key).toMatch(/ask for the text/i);
          }

          if (/^Goal reached:/i.test(reply.why)) {
            goalCombos.push(key);
          }

          const summary = summarizeSizeForTutor({
            screen: player.screen,
            draft: player.draft,
            completed: false,
          });
          assertZeroSecretsSerialized(summary, `4.2.3-s4-${key}`);
        }
      }
    }

    expect(count).toBe(8);
    expect(goalCombos).toEqual(['true:true:true']);
  });
});

describe('Spec 4 #179 — 4.2.3 Step 2: calculated_total_usd and conflict_detected config validation', () => {
  const asset = loadAsset('content/assets/domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml');
  if (asset.widget_kind !== 'config_inspector') {
    throw new Error('Expected config_inspector');
  }

  const tabs = asset.tabs.map((tab) => ({
    id: tab.id,
    label: tab.label,
    path: tab.path,
    fileKind: tab.file_kind,
    language: tab.language,
    content: tab.content,
  }));

  const runCheck = (schemaJson: string) =>
    validateConfigFiles({
      files: { shipment_manifest_schema: schemaJson },
      tabs,
      validationRules: asset.validation_rules,
      beatId: 'beat_2_schema_repair_verification',
      exerciseSteps: asset.steps,
    });

  const referenceSchema = JSON.parse(asset.reference_solution!.shipment_manifest_schema) as {
    input_schema: {
      properties: Record<string, Record<string, unknown>>;
      required: string[];
    };
  };

  it('passes on the finished version with zero errors and warnings, and fails on starter', () => {
    const starter = runCheck(asset.tabs[0].content);
    expect(starter.valid).toBe(false);
    expect(starter.diagnostics.filter((d) => d.severity === 'error').length).toBeGreaterThan(0);

    const finished = runCheck(asset.reference_solution!.shipment_manifest_schema);
    expect(finished.valid).toBe(true);
    expect(finished.passed).toBe(true);
    expect(finished.diagnostics).toEqual([]);
  });

  it('fails when calculated_total_usd is missing, omitted from required, or typed as text', () => {
    const missingField = structuredClone(referenceSchema);
    delete missingField.input_schema.properties.calculated_total_usd;
    missingField.input_schema.required = missingField.input_schema.required.filter(
      (k) => k !== 'calculated_total_usd'
    );
    expect(runCheck(JSON.stringify(missingField, null, 2)).valid).toBe(false);

    const omittedFromRequired = structuredClone(referenceSchema);
    omittedFromRequired.input_schema.required = omittedFromRequired.input_schema.required.filter(
      (k) => k !== 'calculated_total_usd'
    );
    expect(runCheck(JSON.stringify(omittedFromRequired, null, 2)).valid).toBe(false);

    const typedAsText = structuredClone(referenceSchema);
    typedAsText.input_schema.properties.calculated_total_usd.type = 'string';
    const res = runCheck(JSON.stringify(typedAsText, null, 2));
    expect(res.valid).toBe(false);
    expect(res.diagnostics.some((d) => /calculated total/i.test(d.message))).toBe(true);
  });

  it('fails when conflict_detected is missing, omitted from required, or typed as text', () => {
    const missingField = structuredClone(referenceSchema);
    delete missingField.input_schema.properties.conflict_detected;
    missingField.input_schema.required = missingField.input_schema.required.filter(
      (k) => k !== 'conflict_detected'
    );
    expect(runCheck(JSON.stringify(missingField, null, 2)).valid).toBe(false);

    const omittedFromRequired = structuredClone(referenceSchema);
    omittedFromRequired.input_schema.required = omittedFromRequired.input_schema.required.filter(
      (k) => k !== 'conflict_detected'
    );
    expect(runCheck(JSON.stringify(omittedFromRequired, null, 2)).valid).toBe(false);

    const typedAsText = structuredClone(referenceSchema);
    typedAsText.input_schema.properties.conflict_detected.type = 'string';
    const res = runCheck(JSON.stringify(typedAsText, null, 2));
    expect(res.valid).toBe(false);
    expect(res.diagnostics.some((d) => /yes-or-no switch/i.test(d.message))).toBe(true);
  });
});

describe('Spec 4 #179 — Lesson copy, prompts, another-way simulator & Tutor facts', () => {
  const l411 = loadLesson('content/lessons/domain-4/topic-4-1-lesson-1.yaml');
  const l412 = loadLesson('content/lessons/domain-4/topic-4-1-lesson-2.yaml');
  const l421 = loadLesson('content/lessons/domain-4/topic-4-2-lesson-1.yaml');
  const l422 = loadLesson('content/lessons/domain-4/topic-4-2-lesson-2.yaml');
  const l423 = loadLesson('content/lessons/domain-4/topic-4-2-lesson-3.yaml');

  it('meets prompt line limits, removed code box, <=30-word try_it, six-needs opener, and kept simulator', () => {
    // 4.1.1 Step 3 & 4.1.2 Step 3 complete prompts <= 14 lines
    for (const [label, beat] of [
      ['4.1.1 Step 3', l411.teaching_beats[2]],
      ['4.1.2 Step 3', l412.teaching_beats[2]],
    ] as const) {
      const match = /```[^\n]*\n([\s\S]*?)```/.exec(beat.learner!.explain);
      expect(match, `${label} missing code box`).not.toBeNull();
      const lines = match![1].replace(/\n$/, '').split('\n');
      expect(lines.length, `${label} prompt lines`).toBeLessThanOrEqual(14);
    }

    // 4.2.1 Step 1 loses its code box and does not put the exam-guide vs newer-models note in text
    expect(l421.teaching_beats[0].learner!.explain).not.toContain('```');
    expect(l421.teaching_beats[0].learner!.explain).not.toMatch(/newer models refuse/i);

    // 4.2.3 Step 1 lists both new fields; Step 2 opener counts six needs
    expect(l423.teaching_beats[0].learner!.explain).toContain('calculated_total_usd');
    expect(l423.teaching_beats[0].learner!.explain).toContain('conflict_detected');
    expect(l423.teaching_beats[1].learner!.opener).toContain('six needs');

    // 4.2.3 Step 3 keeps old simulator for "Show me another way" (#167)
    expect(l423.widget_asset_ids).toContain('asset_d4_t2_l3_ex3_validation_sim');
    expect(l423.teaching_beats[2].asset_ids).toEqual(['asset_d4_t2_l3_freight_facts_lab']);
    expect(l423.teaching_beats[2].another_way_simulators).toContain('validation_retry');

    // All 4 new-widget Steps have try_it <= 30 words
    for (const beat of [
      l421.teaching_beats[0],
      l421.teaching_beats[3],
      l423.teaching_beats[2],
      l423.teaching_beats[3],
    ]) {
      expect(wordCount(beat.learner!.try_it), beat.beat_id).toBeLessThanOrEqual(30);
    }

    // Every one of the 5 Lessons has exactly 3 checked_facts
    for (const lesson of [l411, l412, l421, l422, l423]) {
      expect(lesson.checked_facts, lesson.lesson_id).toHaveLength(3);
    }
  });
});
