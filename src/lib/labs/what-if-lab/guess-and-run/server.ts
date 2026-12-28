import { z } from 'zod';
import { LabActionError, type LabForm } from '../../shared/form';
import {
  listCombinations,
  placeholderIds,
  publicControls,
  readNumberEntry,
  settingsForValues,
  startSettings,
  variableDomains,
  type LabSettings,
  type LabValues,
} from '../../shared/settings';
import { cleanGuessAndRunDraft, evaluateRun, isRunOutOfDate } from './evaluate';
import type { GuessAndRunLab } from './schema';
import { summarizeGuessAndRunForTutor } from './tutor-summary';
import type { GuessAndRunAction, GuessAndRunDraft, GuessAndRunScreen } from './types';

const GuessAndRunActionSchema: z.ZodType<GuessAndRunAction> = z
  .object({ type: z.literal('run') })
  .strict();

function formatCombinationName(values: LabValues): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join(',');
}

export const guessAndRunForm: LabForm<
  GuessAndRunLab,
  GuessAndRunScreen,
  GuessAndRunDraft,
  GuessAndRunAction
> = {
  form: 'guess_and_run',
  actionSchema: GuessAndRunActionSchema,

  open(lab) {
    return {
      screen: {
        goal: lab.goal,
        controls: publicControls(lab.controls),
        guess: {
          label: lab.guess.label,
          options: lab.guess.options.map(({ id, label }) => ({ id, label })),
        },
        rows: lab.rows.map(({ id, title, detail }) => ({
          id,
          title,
          detail: detail ?? null,
        })),
        run: null,
      },
      draft: {
        settings: startSettings(lab.controls),
        guess: null,
      },
    };
  },

  cleanDraft: cleanGuessAndRunDraft,

  act({ lab, screen, draft }) {
    if (screen.run === null && draft.guess === null) {
      throw new LabActionError('Choose what you think will happen first.', 400);
    }
    for (const control of lab.controls) {
      if (control.type === 'number' && readNumberEntry(control, draft.settings[control.id]) === null) {
        throw new LabActionError(control.error, 400);
      }
    }
    const run = evaluateRun(lab, {
      settings: draft.settings,
      guess: draft.guess,
      previous: screen.run,
    });
    if (!run) {
      throw new LabActionError('Check your settings and try again.', 400);
    }
    return {
      screen: { ...screen, run },
      draft: { settings: run.settings, guess: null },
      completed: run.goalReached,
    };
  },

  tutorSummary: summarizeGuessAndRunForTutor,

  dryRun(lab, play) {
    const played: string[] = [];
    const problems: string[] = [];
    const player = play();

    if (player.screen.run !== null) {
      problems.push('initial screen should have run = null');
    }
    if (player.completed !== false) {
      problems.push('initial completed should be false');
    }
    if (player.draft.guess !== null) {
      problems.push('initial draft.guess should be null');
    }
    for (const control of player.screen.controls) {
      if (control.type === 'number' && control.ranges.length !== 0) {
        problems.push(`public number control "${control.id}" leaked ranges`);
      }
    }

    const combinations = listCombinations(variableDomains(lab.controls));
    const cases: Array<{ name: string; settings: LabSettings }> = combinations.map((values) => ({
      name: formatCombinationName(values),
      settings: settingsForValues(lab.controls, values),
    }));

    for (const control of lab.controls) {
      if (control.type !== 'number') continue;
      for (const range of control.ranges) {
        if (range.to <= range.from) continue;
        const match = combinations.find((values) => values[control.id] === range.id);
        if (!match) continue;
        cases.push({
          name: `${formatCombinationName(match)}[${control.id}=${range.to}]`,
          settings: {
            ...settingsForValues(lab.controls, match),
            [control.id]: String(range.to),
          },
        });
      }
    }

    let sawGoal = false;
    let previousRun: GuessAndRunScreen['run'] = null;
    const firstGuessId = lab.guess.options[0]?.id ?? null;

    cases.forEach((testCase, index) => {
      const guess = index === 0 ? firstGuessId : null;
      played.push(testCase.name);

      const expected = evaluateRun(lab, {
        settings: testCase.settings,
        guess,
        previous: previousRun,
      });
      if (!expected) {
        problems.push(`${testCase.name}: evaluateRun returned null`);
        return;
      }

      try {
        player.act({ type: 'run' }, { settings: testCase.settings, guess });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        problems.push(`${testCase.name}: run threw "${message}"`);
        return;
      }

      const actual = player.screen.run;
      if (!actual) {
        problems.push(`${testCase.name}: screen.run is null after run`);
        return;
      }

      if (actual.goalReached !== expected.goalReached) {
        problems.push(
          `${testCase.name}: goalReached was ${actual.goalReached}, expected ${expected.goalReached}`
        );
      }
      if (player.completed !== expected.goalReached) {
        problems.push(
          `${testCase.name}: completed was ${player.completed}, expected ${expected.goalReached}`
        );
      }
      if (player.draft.guess !== null) {
        problems.push(`${testCase.name}: draft.guess was not cleared after run`);
      }
      if (isRunOutOfDate(player.screen, player.draft)) {
        problems.push(`${testCase.name}: run is out of date right after run`);
      }
      if (actual.guessed !== expected.guessed) {
        problems.push(
          `${testCase.name}: guessed was ${JSON.stringify(actual.guessed)}, expected ${JSON.stringify(expected.guessed)}`
        );
      }
      if (actual.line !== expected.line) {
        problems.push(
          `${testCase.name}: line was ${JSON.stringify(actual.line)}, expected ${JSON.stringify(expected.line)}`
        );
      }
      if (actual.why !== expected.why) {
        problems.push(
          `${testCase.name}: why was ${JSON.stringify(actual.why)}, expected ${JSON.stringify(expected.why)}`
        );
      }
      if (actual.note !== expected.note) {
        problems.push(
          `${testCase.name}: note was ${JSON.stringify(actual.note)}, expected ${JSON.stringify(expected.note)}`
        );
      }
      if (actual.number !== expected.number) {
        problems.push(
          `${testCase.name}: run number was ${actual.number}, expected ${expected.number}`
        );
      }

      for (const [field, text] of [
        ['line', actual.line],
        ['why', actual.why],
        ['note', actual.note],
      ] as const) {
        if (text !== null && placeholderIds(text).length > 0) {
          problems.push(
            `${testCase.name}: unresolved placeholder in ${field}: ${JSON.stringify(text)}`
          );
        }
      }

      if (Object.keys(actual.rows).length !== lab.rows.length) {
        problems.push(
          `${testCase.name}: got ${Object.keys(actual.rows).length} rows, expected ${lab.rows.length}`
        );
      }

      for (const row of lab.rows) {
        const actualRow = actual.rows[row.id];
        const expectedRow = expected.rows[row.id];
        if (!actualRow) {
          problems.push(`${testCase.name}: missing row "${row.id}"`);
          continue;
        }
        if (
          actualRow.right !== expectedRow.right ||
          actualRow.text !== expectedRow.text ||
          actualRow.changed !== expectedRow.changed
        ) {
          problems.push(
            `${testCase.name}: row "${row.id}" mismatch (got ${JSON.stringify(actualRow)}, expected ${JSON.stringify(expectedRow)})`
          );
        }
        if (placeholderIds(actualRow.text).length > 0) {
          problems.push(
            `${testCase.name}: unresolved placeholder in row "${row.id}": ${JSON.stringify(actualRow.text)}`
          );
        }
      }

      if (actual.goalReached) sawGoal = true;
      previousRun = actual;
    });

    if (!sawGoal) {
      problems.push('no combination reached the goal');
    }

    played.push('reset');
    try {
      player.act({ type: 'reset' });
      if (player.screen.run !== null) {
        problems.push('reset: screen.run was not cleared');
      }
      if (player.completed !== false) {
        problems.push('reset: completed was not cleared');
      }
      if (player.draft.guess !== null) {
        problems.push('reset: draft.guess was not cleared');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      problems.push(`reset: threw "${message}"`);
    }

    return { played, problems };
  },
};
