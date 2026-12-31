import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** Lesson "Build a small MCP server and put it online" (#239): every combination of both labs. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = path.resolve(
  process.cwd(),
  'content/courses/ccdv-f/assets/ccdvf-tools-and-mcp'
);

function loadLab(assetId: string) {
  const raw = parseYaml(fs.readFileSync(path.join(ASSETS_DIR, `${assetId}.yaml`), 'utf8'));
  const asset = WidgetAssetSchema.parse(raw);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  return { asset, lab: asset.lab, open: () => createLabPlayer(asset) as unknown as Player };
}

interface Expected {
  /** `right` of the three rows, in screen order. */
  rights: [boolean, boolean, boolean];
  /** One telling part of each row's text. */
  texts: [RegExp, RegExp, RegExp];
  line: string;
  why: RegExp;
}

function runAndCheck(
  assetId: string,
  settings: Record<string, string>,
  expected: Expected
): boolean {
  const player = loadLab(assetId).open();
  player.act({ type: 'run' }, { settings, guess: 'guess_two' });
  const run = player.screen.run!;
  const combo = Object.values(settings).join(' + ');
  const rows = player.screen.rows.map((row) => run.rows[row.id]!);
  expect(rows.map((row) => row.right), combo).toEqual(expected.rights);
  rows.forEach((row, i) => expect(row.text, combo).toMatch(expected.texts[i]!));
  expect(run.line, combo).toBe(expected.line);
  expect(run.why, combo).toMatch(expected.why);
  expect(run.goalReached, combo).toBe(expected.rights.every(Boolean));
  expect(player.completed, combo).toBe(expected.rights.every(Boolean));
  return run.goalReached;
}

function checkOpening(assetId: string, start: Record<string, string>, opening: boolean[]) {
  const { lab, open } = loadLab(assetId);
  const player = open();
  expect(player.screen.run).toBeNull();
  expect(player.draft.settings).toEqual(start);
  expect(() => player.act({ type: 'run' })).toThrow();

  player.act({ type: 'run' }, { guess: 'guess_all' });
  expect(player.screen.rows.map((row) => player.screen.run!.rows[row.id]!.right)).toEqual(opening);
  expect(player.completed).toBe(false);

  player.act({ type: 'reset' });
  expect(player.screen.run).toBeNull();
  expect(player.draft.settings).toEqual(start);

  const report = guessAndRunForm.dryRun(lab, open);
  expect(report.problems).toEqual([]);
}

describe('ccdvf_mcp_s3_hosting_lab', () => {
  const ID = 'ccdvf_mcp_s3_hosting_lab';
  const LAPTOP = 'Only your laptop can use this server.';
  const LOST = 'Both apps reach the server, but a cart gets lost.';
  const WIN = 'Both apps reach the server, and the cart is still there.';
  const store = /looks it up in the store/;
  const publicOk: [RegExp, RegExp] = [/open the public address/, /open the public address/];

  const COMBOS: Array<[string, string, Expected]> = [
    ['stdio_laptop', 'in_memory', { rights: [true, false, true], texts: [/starts the server itself/, /can't start a program/, /same program/], line: LAPTOP, why: /stdio/ }],
    ['stdio_laptop', 'caller_id', { rights: [true, false, true], texts: [/starts the server itself/, /can't start a program/, store], line: LAPTOP, why: /stdio/ }],
    ['local_http', 'in_memory', { rights: [true, false, true], texts: [/same laptop/, /isn't your laptop/, /same program/], line: LAPTOP, why: /HTTP alone isn't enough/ }],
    ['local_http', 'caller_id', { rights: [true, false, true], texts: [/same laptop/, /isn't your laptop/, store], line: LAPTOP, why: /HTTP alone isn't enough/ }],
    ['one_https', 'in_memory', { rights: [true, true, false], texts: [...publicOk, /restart emptied the memory/], line: LOST, why: /next restart/ }],
    ['one_https', 'caller_id', { rights: [true, true, true], texts: [...publicOk, store], line: WIN, why: /cart ID/ }],
    ['three_https', 'in_memory', { rights: [true, true, false], texts: [...publicOk, /another copy/], line: LOST, why: /own memory/ }],
    ['three_https', 'caller_id', { rights: [true, true, true], texts: [...publicOk, store], line: WIN, why: /cart ID/ }],
  ];

  it('opens on the laptop with the cart in memory, where the web app has no connection', () => {
    checkOpening(ID, { hosting: 'stdio_laptop', cart_store: 'in_memory' }, [true, false, true]);
  });

  it('gives the right rows and result for all 8 combinations, and only a public address plus a cart ID wins', () => {
    const wins = COMBOS.filter(([hosting, cart_store, expected]) =>
      runAndCheck(ID, { hosting, cart_store }, expected)
    ).map(([hosting, cart_store]) => `${hosting}+${cart_store}`);
    expect(new Set(COMBOS.map(([h, c]) => `${h}+${c}`)).size).toBe(8);
    expect(wins).toEqual(['one_https+caller_id', 'three_https+caller_id']);
  });
});

describe('ccdvf_mcp_s4_auth_lab', () => {
  const ID = 'ccdvf_mcp_s4_auth_lab';
  const gone = /can't get a new token/;
  const stays = /still knows the shared token/;
  const refused = /`401`/;
  const getsIn = /It gets in/;

  const COMBOS: Array<[string, string, string, Expected]> = [
    ['shared_token', 'any_valid', 'pass_on', { rights: [false, false, false], texts: [stays, /has that token too/, getsIn], line: 'No case ends safely.', why: /other apps/ }],
    ['shared_token', 'any_valid', 'own_token', { rights: [false, false, false], texts: [stays, /can't see that this is Ben/, getsIn], line: 'No case ends safely.', why: /other apps/ }],
    ['shared_token', 'own_only', 'pass_on', { rights: [false, false, true], texts: [stays, /has that token too/, refused], line: 'One of three cases ends safely.', why: /can't tell people apart/ }],
    ['shared_token', 'own_only', 'own_token', { rights: [false, false, true], texts: [stays, /can't see that this is Ben/, refused], line: 'One of three cases ends safely.', why: /can't tell people apart/ }],
    ['per_person', 'any_valid', 'pass_on', { rights: [true, false, false], texts: [gone, /act as Ben/, getsIn], line: 'One of three cases ends safely.', why: /should stay here/ }],
    ['per_person', 'any_valid', 'own_token', { rights: [true, true, false], texts: [gone, /`403`/, getsIn], line: 'Two of three cases end safely.', why: /doesn't mean that the token is for this server/ }],
    ['per_person', 'own_only', 'pass_on', { rights: [true, false, true], texts: [gone, /act as Ben/, refused], line: 'Two of three cases end safely.', why: /a token of its own/ }],
    ['per_person', 'own_only', 'own_token', { rights: [true, true, true], texts: [gone, /`403`/, refused], line: 'All three cases end safely.', why: /it stays here/ }],
  ];

  it('opens with one unsafe setting, so that only the foreign token goes wrong', () => {
    checkOpening(
      ID,
      { caller_auth: 'per_person', audience_check: 'any_valid', downstream_token: 'own_token' },
      [true, true, false]
    );
  });

  it('gives the right rows and result for all 8 combinations, and exactly one wins', () => {
    const wins = COMBOS.filter(([caller_auth, audience_check, downstream_token, expected]) =>
      runAndCheck(ID, { caller_auth, audience_check, downstream_token }, expected)
    ).map(([a, b, c]) => `${a}+${b}+${c}`);
    expect(new Set(COMBOS.map(([a, b, c]) => `${a}+${b}+${c}`)).size).toBe(8);
    expect(wins).toEqual(['per_person+own_only+own_token']);
  });
});
