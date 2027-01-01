import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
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

/** #261: every combination (3 x 3 x 3 x 2 = 54) of the lab in ccarp-trim-an-agents-tools Step 2. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const LAB_FILE = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/assets/ccarp-connections/ccarp_trim_two_tests_lab.yaml'
);

const DATABASE = ['any_sql', 'email_lookup', 'db_removed'] as const;
const MUSIC = ['music_loaded', 'music_on_demand', 'music_removed'] as const;
const MAIL = ['mail_loaded', 'mail_on_demand', 'reminder_only'] as const;
const LATER = [true, false] as const;

const DANGERS = ['list_safe', 'bank_safe', 'future_off'] as const;

const OPENING = {
  member_db: 'any_sql',
  sheet_music: 'music_loaded',
  mail_server: 'mail_loaded',
  later_group: { later_tools_on: true },
};

function openLab() {
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(LAB_FILE, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

function allSettings() {
  return DATABASE.flatMap((member_db) =>
    MUSIC.flatMap((sheet_music) =>
      MAIL.flatMap((mail_server) =>
        LATER.map((later_tools_on) => ({
          member_db,
          sheet_music,
          mail_server,
          later_group: { later_tools_on },
        }))
      )
    )
  );
}

describe('ccarp-trim-an-agents-tools Step 2 lab (54 combinations)', () => {
  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings()).toHaveLength(54);
    expect(dryRun.played).toHaveLength(54 + 1);
  });

  it('opens with the reminder sent and the other four rows wrong', () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual(OPENING);
    player.act({ type: 'run' }, { guess: 'none' });
    const run = player.screen.run!;
    expect(run.goalReached).toBe(false);
    expect(player.completed).toBe(false);
    expect(Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]))).toEqual(
      {
        reminder_sent: true,
        list_safe: false,
        bank_safe: false,
        room_free: false,
        future_off: false,
      }
    );
  });

  it('gives the right rows, counts and goal for each combination', () => {
    const { lab, newPlayer } = openLab();
    const goals: unknown[] = [];

    for (const settings of allSettings()) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'all_three', previous: null });
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'all_three' });
      expect(player.screen.run, name).toEqual(run);

      const { member_db, sheet_music, mail_server, later_group } = settings;
      const expected = {
        reminder_sent: member_db !== 'db_removed',
        list_safe: mail_server === 'reminder_only',
        bank_safe: member_db !== 'any_sql',
        room_free: sheet_music !== 'music_loaded' && mail_server !== 'mail_loaded',
        future_off: !later_group.later_tools_on,
      };
      for (const [row, right] of Object.entries(expected)) {
        expect(run!.rows[row].right, `${name} ${row}`).toBe(right);
      }

      const closed = DANGERS.filter((row) => expected[row]).length;
      expect(run!.line, name).toBe(
        `Reminder: ${expected.reminder_sent ? 'sent' : 'not sent'}. ` +
          `Dangers closed: ${closed} of 3. Window: ${expected.room_free ? 'free' : 'crowded'}.`
      );
      expect(run!.goalReached, name).toBe(Object.values(expected).every(Boolean));
      if (run!.goalReached) goals.push(settings);
    }

    // The harmless music tools only take room, so both ways to free that room reach the goal.
    expect(goals).toEqual(
      ['music_on_demand', 'music_removed'].map((sheet_music) => ({
        member_db: 'email_lookup',
        sheet_music,
        mail_server: 'reminder_only',
        later_group: { later_tools_on: false },
      }))
    );
  });

  it('shows that loading the mail tools on demand frees the window and leaves the danger', () => {
    const { lab } = openLab();
    const run = evaluateRun(lab, {
      settings: {
        member_db: 'email_lookup',
        sheet_music: 'music_on_demand',
        mail_server: 'mail_on_demand',
        later_group: { later_tools_on: false },
      },
      guess: 'none',
      previous: null,
    });
    expect(run!.rows.room_free.right).toBe(true);
    expect(run!.rows.list_safe.right).toBe(false);
    expect(run!.goalReached).toBe(false);
  });

  it('keeps one-line rows, so that the widget stays inside its height budget', () => {
    const { lab } = openLab();
    expect(lab.rows).toHaveLength(5);
    for (const row of lab.rows) expect(row.detail).toBeUndefined();
  });
});

describe('ccarp-trim-an-agents-tools Step 1 checker', () => {
  /** The finished files, with `tools` of one file replaced. */
  function check(fileId: string, tools: unknown) {
    const file = path.join(path.dirname(LAB_FILE), 'ccarp_trim_agent_reach.yaml');
    const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
    if (asset.widget_kind !== 'config_inspector') throw new Error('Expected a config_inspector');
    const finished = asset.reference_solution!;
    const edited = { ...JSON.parse(finished[fileId]), tools };
    const result = validateConfigFiles({
      files: { ...finished, [fileId]: JSON.stringify(edited, null, 2) },
      tabs: asset.tabs.map((t) => ({
        id: t.id,
        label: t.label,
        path: t.path,
        format: t.file_kind,
        fileKind: t.file_kind,
        language: t.language,
      })),
      validationRules: asset.validation_rules,
    });
    return {
      passed: result.passed,
      messages: result.diagnostics.map((d) => d.message),
    };
  }

  it('accepts the finished files, and an auditor that can find and open files', () => {
    expect(check('auditor_file', ['Read', 'Grep', 'Glob']).passed).toBe(true);
    expect(check('auditor_file', ['Read', 'Glob']).passed).toBe(true);
  });

  it('rejects an auditor that can only open files', () => {
    const { passed, messages } = check('auditor_file', ['Read']);
    expect(passed).toBe(false);
    expect(messages).toEqual([expect.stringContaining('needs `Glob` or `Grep`')]);
  });

  it.each(['reviewer_file', 'auditor_file', 'finder_file'])(
    'gives %s one message, about the list, when the right names stand in one string',
    (fileId) => {
      expect(check(fileId, 'Read, Grep, Glob')).toEqual({
        passed: false,
        messages: [expect.stringContaining('a list in square brackets')],
      });
      expect(check(fileId, ['Read', 'Grep, Glob']).passed).toBe(false);
    }
  );
});
