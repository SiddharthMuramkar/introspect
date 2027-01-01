import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * #257: every combination (3 x 2 x 2 = 12) of the lab in ccarp-one-skill-many-teams Step 2. The
 * expected marks come from the rules below, not from the asset.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS = path.resolve(process.cwd(), 'content/courses/ccar-p/assets/ccarp-who-does-what');

const HOMES = ['copies', 'own_agents', 'one_skill'] as const;
const VERSIONS = ['newest', 'fixed'] as const;
const LIMITS = ['in_text', 'in_code'] as const;
const OPENING = { home: 'copies', version: 'newest', limit: 'in_text' };

interface Settings extends Record<string, string> {
  home: (typeof HOMES)[number];
  version: (typeof VERSIONS)[number];
  limit: (typeof LIMITS)[number];
}

function readLab(): LabAsset {
  const file = path.join(ASSETS, 'ccarp_skill_hotel_lab.yaml');
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8'))) as LabAsset;
}

function openLab(): Player {
  return createLabPlayer(readLab()) as unknown as Player;
}

function run(settings: Settings, guess = 'some_pass') {
  const player = openLab();
  player.act({ type: 'run' }, { settings, guess });
  const result = player.screen.run!;
  expect(player.completed).toBe(result.goalReached);
  return result;
}

const ALL: Settings[] = HOMES.flatMap((home) =>
  VERSIONS.flatMap((version) => LIMITS.map((limit) => ({ home, version, limit })))
);

/** Which checks should pass, worked out from the rules that the Lesson teaches. */
function expectedMarks({ home, version, limit }: Settings) {
  return {
    // One folder is the same for all. Copies stay equal only while nobody can change them.
    same_steps: home === 'one_skill' || (home === 'copies' && version === 'fixed'),
    one_edit: home === 'one_skill',
    no_surprise: version === 'fixed',
    big_credit: limit === 'in_code',
  };
}

describe('Step 2: a home for the shared steps (12 combinations)', () => {
  it('passes the QA dry run', () => {
    const report = runWidgetAssetQaDryRun(readLab());
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('opens with a copy in each prompt, the newest text and the limit in the text: no check passes', () => {
    expect(openLab().draft.settings).toEqual(OPENING);
    const result = run(OPENING as Settings);
    expect(Object.values(result.rows).map((row) => row.right)).toEqual([false, false, false, false]);
    expect(result.line).toBe('0 of 4 checks pass.');
  });

  it('marks each check by the rules, counts them in the result line and has one winner', () => {
    const winners: Settings[] = [];
    for (const settings of ALL) {
      const key = Object.values(settings).join('|');
      const result = run(settings);
      const marks = Object.fromEntries(
        Object.entries(result.rows).map(([id, row]) => [id, row.right])
      );
      expect(marks, key).toEqual(expectedMarks(settings));

      const passed = Object.values(marks).filter(Boolean).length;
      expect(result.line, key).toMatch(passed === 4 ? /^All 4 / : new RegExp(`^${passed} of 4 `));
      expect(result.goalReached, key).toBe(passed === 4);
      if (result.goalReached) winners.push(settings);
    }
    expect(ALL).toHaveLength(12);
    expect(winners).toEqual([{ home: 'one_skill', version: 'fixed', limit: 'in_code' }]);
  });

  it('has tempting settings that pass three checks and still fail', () => {
    const nearMisses = ALL.filter((s) => Object.values(expectedMarks(s)).filter(Boolean).length === 3);
    expect(nearMisses).toEqual([
      { home: 'copies', version: 'fixed', limit: 'in_code' },
      { home: 'one_skill', version: 'newest', limit: 'in_code' },
      { home: 'one_skill', version: 'fixed', limit: 'in_text' },
    ]);
  });

  it('says in each row what its settings really do', () => {
    for (const settings of ALL) {
      const key = Object.values(settings).join('|');
      const { rows, why } = run(settings);
      for (const [id, row] of Object.entries(rows)) {
        expect(row.text, `${key} ${id}`).toMatch(row.right ? /^Yes/ : /^No/);
      }
      // Only one Skill with the newest text sends an unreviewed edit to all six teams.
      expect(rows.no_surprise.text.includes('all six teams'), key).toBe(
        settings.home === 'one_skill' && settings.version === 'newest'
      );
      // A limit in the text is never described as safe.
      expect(rows.big_credit.text.includes('whatever Claude wants'), key).toBe(
        settings.limit === 'in_code'
      );
      expect(why.length, key).toBeGreaterThan(40);
    }
  });
});
