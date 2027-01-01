import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #279: every combination of the two labs in ccdvp-release-and-roll-back (16 and 36). */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Settings = Record<string, string>;

const ASSETS = path.resolve(
  process.cwd(),
  'content/courses/ccdv-p/assets/ccdvp-releases-and-search'
);

function openLab(assetId: string) {
  const asset = WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSETS, `${assetId}.yaml`), 'utf8'))
  );
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

/** Every combination of the given options, first control slowest. */
function combinations(controls: Record<string, readonly string[]>): Settings[] {
  return Object.entries(controls).reduce<Settings[]>(
    (all, [id, options]) => all.flatMap((s) => options.map((option) => ({ ...s, [id]: option }))),
    [{}]
  );
}

interface LabCase {
  name: string;
  assetId: string;
  controls: Record<string, readonly string[]>;
  opening: Settings;
  winner: Settings;
  guess: string;
  /** The rule of the lab, written apart from the texts in the file. */
  rule: (s: Settings) => Record<string, boolean>;
  line: (s: Settings) => string;
}

const LABS: LabCase[] = [
  {
    name: 'Step 1, the ticket server',
    assetId: 'ccdvp_release_mcp_server_lab',
    controls: {
      tool: ['beside', 'replace'],
      headers: ['open', 'listed'],
      token: ['claude', 'app'],
      booking: ['private', 'public'],
    },
    opening: { tool: 'replace', headers: 'open', token: 'claude', booking: 'private' },
    winner: { tool: 'beside', headers: 'listed', token: 'app', booking: 'private' },
    guess: 'two_three',
    rule: (s) => ({
      old_apps: s.tool === 'beside',
      strange_site: s.headers === 'listed',
      one_hour: s.token === 'app',
      booking_system: s.booking === 'private',
    }),
    line: (s) => {
      if (s.tool === 'replace') return 'A wrong price, and no error says so.';
      if (s.token === 'claude') return 'Your own app stops after one hour.';
      if (s.headers === 'open') return 'A website came in through a browser.';
      if (s.booking === 'public') return 'One door is open that nobody needs.';
      return 'All four rows are right.';
    },
  },
  {
    name: 'Step 3, the release day',
    assetId: 'ccdvp_release_small_share_lab',
    controls: {
      who: ['everyone', 'share', 'behind'],
      stop: ['no_rule', 'each_kind', 'average'],
      open_chats: ['stay', 'switch'],
      old: ['keep', 'off'],
    },
    opening: { who: 'behind', stop: 'average', open_chats: 'switch', old: 'off' },
    winner: { who: 'share', stop: 'each_kind', open_chats: 'stay', old: 'keep' },
    guess: 'three_four',
    rule: (s) => ({
      cats_seen: s.stop === 'each_kind',
      few_harmed: s.stop === 'each_kind' && s.who !== 'everyone',
      half_done: s.open_chats === 'stay' && s.old === 'keep',
      way_back: s.stop !== 'no_rule' && s.old === 'keep',
      give_up: s.who === 'share',
    }),
    line: (s) => {
      if (s.stop === 'no_rule') return 'Nobody stopped the release.';
      if (s.stop === 'average') return 'The average hid the cats.';
      if (s.who === 'everyone') return 'You saw it, but too late for 160 customers.';
      if (s.who === 'behind') return 'You saw it before any customer did.';
      if (s.open_chats === 'stay') {
        return s.old === 'keep' ? 'All 5 checks passed.' : 'The old version was gone too early.';
      }
      return s.old === 'keep'
        ? 'Only the open chats broke.'
        : 'The harm stayed small, but two things broke.';
    },
  },
];

describe.each(LABS)('ccdvp-release-and-roll-back $name', (c) => {
  const all = combinations(c.controls);

  it('tests exactly the options that the lab offers', () => {
    const { lab } = openLab(c.assetId);
    const offered = Object.fromEntries(
      lab.controls.map((control) => [
        control.id,
        control.type === 'options' ? control.options.map((option) => option.id) : control.type,
      ])
    );
    expect(offered).toEqual(c.controls);
  });

  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab(c.assetId);
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(all.length + 1);
  });

  it('opens on a state that is mostly wrong, and runs only with a guess', () => {
    const { newPlayer } = openLab(c.assetId);
    const player = newPlayer();
    expect(player.draft.settings).toEqual(c.opening);
    expect(() => player.act({ type: 'run' }, {})).toThrow();
    player.act({ type: 'run' }, { guess: c.guess });
    const right = Object.values(player.screen.run!.rows).filter((row) => row.right);
    expect(right.length).toBe(Object.values(c.rule(c.opening)).filter(Boolean).length);
    expect(right.length).toBeLessThanOrEqual(1);
    expect(player.completed).toBe(false);
  });

  it('gives the right rows, line and goal for each combination, with one winner', () => {
    const { lab, newPlayer } = openLab(c.assetId);
    const winners: Settings[] = [];

    for (const settings of all) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: c.guess, previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: c.guess });
      expect(player.screen.run, name).toEqual(run);

      const expected = c.rule(settings);
      expect(
        Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right])),
        name
      ).toEqual(expected);
      expect(run.line, name).toBe(c.line(settings));
      expect(run.goalReached, name).toBe(Object.values(expected).every(Boolean));
      expect(player.completed, name).toBe(run.goalReached);
      if (run.goalReached) winners.push(settings);
    }

    expect(winners).toEqual([c.winner]);
  });
});

describe('ccdvp-release-and-roll-back Step 3, the numbers of the story', () => {
  // 4,000 customers a day, 400 about cats; the old prompt gets 90% right, the new one 97% and 60%.
  const wrongCatAnswersPerDay = 400 * 0.4;

  const harmText = (settings: Settings) => {
    const { lab } = openLab('ccdvp_release_small_share_lab');
    return evaluateRun(lab, {
      settings: { open_chats: 'stay', old: 'keep', ...settings },
      guess: 'all_five',
      previous: null,
    })!.rows.few_harmed.text;
  };

  it('counts the wrong cat answers of each choice', () => {
    expect(wrongCatAnswersPerDay).toBe(160);
    expect(harmText({ who: 'everyone', stop: 'each_kind' })).toContain('160 on the first day');
    expect(harmText({ who: 'share', stop: 'each_kind' })).toContain(
      `${wrongCatAnswersPerDay / 20} on the first day`
    );
    expect(harmText({ who: 'share', stop: 'average' })).toContain(
      `${(wrongCatAnswersPerDay / 20) * 7} in week 1`
    );
  });

  it('lets the average rise from 90% to 93.3%', () => {
    const { lab } = openLab('ccdvp_release_small_share_lab');
    const run = evaluateRun(lab, {
      settings: { who: 'share', stop: 'average', open_chats: 'stay', old: 'keep' },
      guess: 'all_five',
      previous: null,
    })!;
    expect((3600 * 0.97 + 400 * 0.6) / 4000).toBeCloseTo(0.933, 3);
    expect(run.rows.cats_seen.text).toContain('from 90% to 93.3%');
  });

  it('keeps one-line rows, so that the widget stays inside its height budget', () => {
    const { lab } = openLab('ccdvp_release_small_share_lab');
    expect(lab.rows).toHaveLength(5);
    for (const row of lab.rows) expect(row.detail).toBeUndefined();
  });
});
