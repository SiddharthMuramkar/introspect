import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { LabSettings } from '@/lib/labs/shared/settings';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * Ticket #249: every combination of the two labs of `ccdvf-place-cache-marks`, checked against a
 * small cache that follows the rules of the official prompt caching page:
 *   - Step 2 (`ccdvf_cache_marks_lab`): 2 x 2 x 2 = 8
 *   - Step 3 (`ccdvf_cache_chat_lab`): 3 x 2 = 6
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const MARKS_LAB = 'ccdvf_cache_marks_lab';
const CHAT_LAB = 'ccdvf_cache_chat_lab';

function readAsset(assetId: string): LabAsset {
  const file = path.resolve(
    process.cwd(),
    `content/courses/ccdv-f/assets/ccdvf-production/${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8'))) as LabAsset;
}

function open(assetId: string): Player {
  return createLabPlayer(readAsset(assetId)) as unknown as Player;
}

function run(assetId: string, settings: LabSettings, guess: string) {
  const player = open(assetId);
  player.act({ type: 'run' }, { settings, guess });
  expect(player.completed).toBe(player.screen.run!.goalReached);
  return player.screen.run!;
}

interface Block {
  text: string;
  tokens: number;
  type?: 'tool_use' | 'tool_result';
}
interface Bill {
  read: number;
  written: number;
  full: number;
}

const LOOKBACK_POSITIONS = 20;
const MAX_MARKS = 4;
const sum = (blocks: readonly Block[]) => blocks.reduce((total, block) => total + block.tokens, 0);

/** Writes one entry per mark, and from each mark checks 20 positions, the marked one included. */
class PromptCache {
  private entries = new Set<string>();

  send(blocks: readonly Block[], marks: readonly number[]): Bill {
    expect(marks.length).toBeLessThanOrEqual(MAX_MARKS);
    const key = (end: number) => JSON.stringify(blocks.slice(0, end + 1).map((b) => b.text));

    let hit = -1;
    for (const mark of marks) {
      let positions = 0;
      for (let at = mark; at >= 0; at -= 1) {
        // A run of tool calls, or of tool results, counts as one position.
        const sameRun = at < mark && blocks[at].type && blocks[at].type === blocks[at + 1].type;
        if (!sameRun) positions += 1;
        if (positions > LOOKBACK_POSITIONS) break;
        if (this.entries.has(key(at))) {
          hit = Math.max(hit, at);
          break;
        }
      }
    }
    for (const mark of marks) this.entries.add(key(mark));

    const last = Math.max(-1, ...marks);
    const read = sum(blocks.slice(0, hit + 1));
    return {
      read,
      written: sum(blocks.slice(hit + 1, last + 1)),
      full: sum(blocks.slice(last + 1)),
    };
  }
}

const n = (value: number) => value.toLocaleString('en-US');
const billText = ({ read, written, full }: Bill) =>
  `Reused: ${n(read)}. Saved: ${n(written)}. Normal price: ${n(full)}. `;

describe('Place cache marks: QA dry runs', () => {
  it.each([MARKS_LAB, CHAT_LAB])('%s passes the dry run', (assetId) => {
    const report = runWidgetAssetQaDryRun(readAsset(assetId));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe('Step 2: put a mark after each part that stays (8 combinations)', () => {
  const rules: Block = { text: 'rules and tools', tokens: 6_000 };
  const contract = (text: string): Block => ({ text, tokens: 4_000 });
  const question = (text: string): Block => ({ text, tokens: 100 });
  const REQUESTS: Array<[string, Block[]]> = [
    ['first_q', [rules, contract('A'), question('1')]],
    ['same_customer', [rules, contract('A'), question('2')]],
    ['other_customer', [rules, contract('B'), question('3')]],
    ['changed_contract', [rules, contract('B with a new end date'), question('4')]],
  ];

  // [rules, contract, question, rows that are right, cost in normal input tokens], from #249.
  const CASES: Array<[boolean, boolean, boolean, string[], number]> = [
    [false, false, false, ['first_q'], 40_400],
    [false, false, true, [], 50_500],
    [false, true, false, ['first_q', 'same_customer'], 38_900],
    [false, true, true, [], 39_000],
    [true, false, false, ['first_q', 'other_customer', 'changed_contract'], 25_700],
    [true, false, true, [], 29_800],
    [true, true, false, ['first_q', 'same_customer', 'other_customer', 'changed_contract'], 25_100],
    [true, true, true, [], 25_200],
  ];

  it('opens with the mark after the question, which costs more than no mark', () => {
    expect(open(MARKS_LAB).draft.settings).toEqual({
      marks: { mark_rules: false, mark_contract: false, mark_question: true },
    });
    const cost = (index: number) => CASES[index][4];
    expect(cost(1)).toBeGreaterThan(cost(0));
    expect(Math.min(...CASES.map((c) => c[4]))).toBe(cost(6));
  });

  it.each(CASES)('rules %s, contract %s, question %s', (onRules, onContract, onQuestion, right, cost) => {
    const settings = {
      marks: { mark_rules: onRules, mark_contract: onContract, mark_question: onQuestion },
    };
    const result = run(MARKS_LAB, settings, 'some');
    const marks = [onRules, onContract, onQuestion].flatMap((on, i) => (on ? [i] : []));
    const cache = new PromptCache();
    let units = 0;

    REQUESTS.forEach(([rowId, blocks], index) => {
      const bill = cache.send(blocks, marks);
      units += bill.written * 1.25 + bill.read * 0.1 + bill.full;

      const earlier = REQUESTS.slice(0, index).map(([, sent]) => sent);
      const sentBefore = blocks.filter((block, at) => earlier.some((b) => b[at].text === block.text));
      const expected = bill.read === sum(sentBefore) && !(onQuestion && bill.written > 0);

      const row = result.rows[rowId];
      expect(row.text.startsWith(billText(bill)), `${rowId}: ${row.text}`).toBe(true);
      expect(row.right, rowId).toBe(expected);
      expect(row.right, rowId).toBe(right.includes(rowId));
    });

    expect(Math.round(units)).toBe(cost);
    expect(result.line).toBe(
      `${right.length} of 4 right. You pay as much as for ${n(cost)} normal input tokens.`
    );
    expect(result.goalReached).toBe(right.length === 4);
  });
});

describe('Step 3: move the mark as the chat grows (6 combinations)', () => {
  const RULES: Block = { text: 'rules and tools', tokens: 6_000 };
  const M1: Block = { text: 'message 1 with the contract', tokens: 4_000 };
  const TURN_2: Block[] = [
    { text: 'answer 1', tokens: 200 },
    { text: 'message 2', tokens: 100 },
  ];
  // 11 calls one after another: a text block, 11 calls, 11 results, the answer and message 3.
  const SEARCH: Block[] = Array.from({ length: 11 }, (_, i): Block[] => [
    { text: `call ${i}`, tokens: 50, type: 'tool_use' },
    { text: `result ${i}`, tokens: 350, type: 'tool_result' },
  ]).flat();
  const TURN_3: Block[] = [
    { text: 'first a short text', tokens: 100 },
    ...SEARCH,
    { text: 'answer 2', tokens: 400 },
    { text: 'message 3', tokens: 100 },
  ];
  const TURN_4: Block[] = [
    { text: 'answer 3', tokens: 200 },
    { text: 'message 4', tokens: 100 },
  ];
  const CHAT = [RULES, M1, ...TURN_2, ...TURN_3, ...TURN_4];
  const at = (text: string) => CHAT.findIndex((block) => block.text === text);
  const MESSAGES = [at(M1.text), at('message 2'), at('message 3'), at('message 4')];
  const ROWS = ['turn_2', 'turn_3', 'turn_4'];

  // [chat marks, mark on the rules, rows that are right], from #249.
  const CASES: Array<['none' | 'moving' | 'moving_plus_second', boolean, string[]]> = [
    ['none', false, []],
    ['none', true, []],
    ['moving', true, ['turn_2', 'turn_4']],
    ['moving', false, ['turn_2', 'turn_4']],
    ['moving_plus_second', true, ROWS],
    ['moving_plus_second', false, ROWS],
  ];

  it('opens with one fault: message 3, which comes 25 blocks after message 2', () => {
    const { settings } = open(CHAT_LAB).draft;
    expect(settings).toEqual({ chat_mark: 'moving', other_marks: { rules_mark: true } });
    expect(TURN_3).toHaveLength(25);
    const { rows } = run(CHAT_LAB, settings, 'some');
    expect(ROWS.filter((id) => !rows[id].right)).toEqual(['turn_3']);
  });

  it.each(CASES)('chat marks %s, mark on the rules %s', (chatMark, rulesMark, right) => {
    const result = run(
      CHAT_LAB,
      { chat_mark: chatMark, other_marks: { rules_mark: rulesMark } },
      'some'
    );
    const cache = new PromptCache();
    const marksFor = (message: number) => [
      ...(rulesMark ? [0] : []),
      ...(chatMark === 'moving_plus_second' && message > 0 ? [MESSAGES[message - 1]] : []),
      ...(chatMark === 'none' ? [] : [MESSAGES[message]]),
    ];

    cache.send(CHAT.slice(0, MESSAGES[0] + 1), marksFor(0));
    ROWS.forEach((rowId, i) => {
      const message = i + 1;
      const bill = cache.send(CHAT.slice(0, MESSAGES[message] + 1), marksFor(message));
      if (message === 1) {
        // Each tool result goes back in its own request, with the marks still on the messages.
        for (let done = 1; done <= 11; done += 1) {
          cache.send(CHAT.slice(0, MESSAGES[1] + 2 + 2 * done), marksFor(1));
        }
      }
      const row = result.rows[rowId];
      expect(row.text.startsWith(billText(bill)), `${rowId}: ${row.text}`).toBe(true);
      expect(row.right, rowId).toBe(bill.read === sum(CHAT.slice(0, MESSAGES[i] + 1)));
      expect(row.right, rowId).toBe(right.includes(rowId));
    });

    expect(result.line).toBe(`${right.length} of 3 right.`);
    expect(result.goalReached).toBe(right.length === 3);
  });

  it('says why the mark on the rules still matters when all three messages go right', () => {
    const win = run(
      CHAT_LAB,
      { chat_mark: 'moving_plus_second', other_marks: { rules_mark: false } },
      'all_three'
    );
    expect(win.note).toMatch(/new chat starts with the same rules/);
  });
});
