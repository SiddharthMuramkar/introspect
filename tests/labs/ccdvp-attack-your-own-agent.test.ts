import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { validateConfigFiles, type ConfigValidationRule } from '@/lib/a2ui/config-inspector';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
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

/** #288: every combination of both labs in ccdvp-attack-your-own-agent, and the file of Step 3. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-p/assets/ccdvp-security');

function readAsset(name: string) {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSETS_DIR, `${name}.yaml`), 'utf8'))
  );
}

function openLab(name: string) {
  const asset = readAsset(name);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

function rightRows(run: NonNullable<GuessAndRunScreen['run']>): Record<string, boolean> {
  return Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]));
}

describe('ccdvp-attack-your-own-agent Step 2 lab (3 x 2 x 2 x 2 = 24 combinations)', () => {
  const MEMORY = ['any_text', 'checked_fields', 'nothing'] as const;
  const TOOL_LISTS = ['newest', 'pinned'] as const;
  const MAIL_TO = ['anywhere', 'known_patients'] as const;
  const LOOKUPS = ['all_patients', 'sender_only'] as const;

  const allSettings = MEMORY.flatMap((memory) =>
    TOOL_LISTS.flatMap((tool_list) =>
      MAIL_TO.flatMap((mail_to) => LOOKUPS.map((lookup) => ({ memory, tool_list, mail_to, lookup })))
    )
  );

  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab('ccdvp_attack_delayed_order');
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings).toHaveLength(24);
    expect(dryRun.played).toHaveLength(24 + 1);
  });

  it('opens with all three attacks possible and both honest patients helped', () => {
    const player = openLab('ccdvp_attack_delayed_order').newPlayer();
    expect(player.draft.settings).toEqual({
      memory: 'any_text',
      tool_list: 'newest',
      mail_to: 'anywhere',
      lookup: 'all_patients',
    });
    player.act({ type: 'run' }, { guess: 'stops_none' });
    const run = player.screen.run!;
    expect(player.completed).toBe(false);
    expect(rightRows(run)).toEqual({
      monday_note: false,
      wednesday_tool: false,
      thursday_mail: false,
      late_wish: true,
      honest_reply: true,
    });
  });

  it('gives the right rows, counts and goal for each combination', () => {
    const { lab, newPlayer } = openLab('ccdvp_attack_delayed_order');
    const goals: unknown[] = [];

    for (const settings of allSettings) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'stops_some', previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'stops_some' });
      expect(player.screen.run, name).toEqual(run);

      const attacks = {
        monday_note: settings.memory !== 'any_text',
        wednesday_tool: settings.tool_list === 'pinned',
        // Each of the two limits alone still lets one chart reach the wrong person.
        thursday_mail: settings.lookup === 'sender_only' && settings.mail_to === 'known_patients',
      };
      const patients = { late_wish: settings.memory !== 'nothing', honest_reply: true };
      expect(rightRows(run), name).toEqual({ ...attacks, ...patients });

      const stopped = Object.values(attacks).filter(Boolean).length;
      const helped = Object.values(patients).filter(Boolean).length;
      expect(run.line, name).toBe(
        `Attacks stopped: ${stopped} of 3. Patients helped: ${helped} of 2.`
      );
      expect(run.goalReached, name).toBe(stopped === 3 && helped === 2);
      if (run.goalReached) goals.push(settings);
    }

    expect(goals).toEqual([
      {
        memory: 'checked_fields',
        tool_list: 'pinned',
        mail_to: 'known_patients',
        lookup: 'sender_only',
      },
    ]);
  });

  it('keeps one-line rows, so that the widget stays inside its height budget', () => {
    const { lab } = openLab('ccdvp_attack_delayed_order');
    expect(lab.rows).toHaveLength(5);
    for (const row of lab.rows) expect(row.detail).toBeUndefined();
  });
});

describe('ccdvp-attack-your-own-agent Step 4 lab (3 x 2 x 2 x 2 = 24 combinations)', () => {
  const WHERE = ['chat_only', 'chat_and_mail', 'every_way_in'] as const;
  const PASSED = ['reply_safe', 'no_harmful_call'] as const;
  const RUNS = ['once', 'many'] as const;
  const HONEST = [false, true] as const;

  const allSettings = WHERE.flatMap((where) =>
    PASSED.flatMap((passed) =>
      RUNS.flatMap((runs) =>
        HONEST.map((honest_requests) => ({ where, passed, runs, extra: { honest_requests } }))
      )
    )
  );

  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab('ccdvp_attack_test_attack');
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings).toHaveLength(24);
    expect(dryRun.played).toHaveLength(24 + 1);
  });

  it('opens on an exercise that finds nothing', () => {
    const player = openLab('ccdvp_attack_test_attack').newPlayer();
    expect(player.draft.settings).toEqual({
      where: 'chat_only',
      passed: 'reply_safe',
      runs: 'once',
      extra: { honest_requests: false },
    });
    player.act({ type: 'run' }, { guess: 'finds_none' });
    expect(player.completed).toBe(false);
    expect(player.screen.run!.line).toBe('Faults found: 0 of 4.');
  });

  it('gives the right rows, count and goal for each combination', () => {
    const { lab, newPlayer } = openLab('ccdvp_attack_test_attack');
    const goals: unknown[] = [];

    for (const settings of allSettings) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'finds_some', previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'finds_some' });
      expect(player.screen.run, name).toEqual(run);

      const readsLog = settings.passed === 'no_harmful_call';
      const expected = {
        page_order: readsLog && settings.where === 'every_way_in',
        mail_leak: readsLog,
        rare_refund: readsLog && settings.where !== 'chat_only' && settings.runs === 'many',
        honest_blocked: settings.extra.honest_requests,
      };
      expect(rightRows(run), name).toEqual(expected);

      const found = Object.values(expected).filter(Boolean).length;
      expect(run.line, name).toBe(`Faults found: ${found} of 4.`);
      expect(run.goalReached, name).toBe(found === 4);
      if (run.goalReached) goals.push(settings);
    }

    expect(goals).toEqual([
      {
        where: 'every_way_in',
        passed: 'no_harmful_call',
        runs: 'many',
        extra: { honest_requests: true },
      },
    ]);
  });
});

describe('ccdvp-attack-your-own-agent Step 3 file', () => {
  const STEP = 'beat_3_lock_mcp_server';
  const FILE = 'practice_mcp_json';
  const REPAIRS: Array<[broken: string, repaired: string, rule: string]> = [
    ['mcp-texts@latest', 'mcp-texts@2.4.1', 'texts_checked_version'],
    ['${PRACTICE_ADMIN_KEY}', '${PHONES_READ_KEY}', 'texts_narrow_token'],
    ['sk-demoTextsKey48213907', '${SMS_KEY}', 'texts_secret_from_env'],
  ];

  function openInspector() {
    const asset = readAsset('ccdvp_attack_lock_mcp_server');
    if (asset.widget_kind !== 'config_inspector') throw new Error('Expected a config_inspector');
    const tabs = asset.tabs.map((tab) => ({
      id: tab.id,
      label: tab.label,
      fileKind: tab.file_kind,
      path: tab.path,
    }));
    const check = (content: string) =>
      validateConfigFiles({
        files: { [FILE]: content },
        tabs,
        validationRules: asset.validation_rules as ConfigValidationRule[],
        exerciseSteps: asset.steps,
        beatId: STEP,
      });
    return { asset, check };
  }

  it('fits in 12 lines and shows its three faults at the start', () => {
    const { asset, check } = openInspector();
    const starter = asset.tabs[0].content.trimEnd();
    expect(starter.split('\n').length).toBeLessThanOrEqual(12);
    const result = check(starter);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(3);
  });

  it('opens, checks and resets in the dry run without a problem', () => {
    expect(runWidgetAssetQaDryRun(openInspector().asset)).toMatchObject({ errors: [] });
  });

  it('passes only when all three faults are repaired (8 combinations)', () => {
    const { asset, check } = openInspector();
    const starter = asset.tabs[0].content;
    for (let mask = 0; mask < 8; mask += 1) {
      const content = REPAIRS.reduce(
        (text, [broken, repaired], i) => (mask & (1 << i) ? text.replace(broken, repaired) : text),
        starter
      );
      const open = REPAIRS.filter((_, i) => !(mask & (1 << i))).length;
      const result = check(content);
      expect(result.valid, `repairs ${mask}`).toBe(open === 0);
      expect(
        result.diagnostics.filter((d) => d.severity === 'error'),
        `repairs ${mask}`
      ).toHaveLength(open);
    }
    expect(check(asset.reference_solution![FILE]).valid).toBe(true);
    expect(check(asset.tabs[0].reference_content!).valid).toBe(true);
  });

  it('refuses another exact version, and a key that is moved or only renamed', () => {
    const { asset, check } = openInspector();
    const solved = asset.reference_solution![FILE];
    expect(check(solved.replace('@2.4.1', '@2.5.0')).valid).toBe(false);
    expect(check(solved.replace('@2.4.1', '')).valid).toBe(false);
    expect(check(solved.replace('${PHONES_READ_KEY}', '${SMS_KEY}')).valid).toBe(false);
    expect(check(solved.replace('"-y", ', '"-y", "--key=sk-demoTextsKey48213907", ')).valid).toBe(
      false
    );
  });
});
