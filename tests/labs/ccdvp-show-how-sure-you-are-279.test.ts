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

/**
 * #279: all 2 × 2 × 2 × 2 = 16 combinations of the lab in `ccdvp-show-how-sure-you-are`. Who gets
 * shown is calculated from the five answers below, so the lab's texts can't drift from the numbers.
 * The checks around the lab use counts too, which are calculated at the end.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

function load(assetId: string) {
  const file = path.resolve(
    process.cwd(),
    'content/courses/ccdv-p/assets/ccdvp-releases-and-search',
    `${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

/** The five answers: the two scores, a citation for each claim, and the same answer in three runs. */
const ANSWERS = {
  shed: { correct: true, own: 82, search: 93, citation: true, runsAgree: true },
  fee: { correct: false, own: 96, search: 95, citation: false, runsAgree: true },
  corner: { correct: false, own: 94, search: 92, citation: true, runsAgree: false },
  deck: { correct: false, own: 93, search: 71, citation: true, runsAgree: true },
  balcony: { correct: true, own: 95, search: 81, citation: true, runsAgree: true },
} as const;
type AnswerId = keyof typeof ANSWERS;
const IDS = Object.keys(ANSWERS) as AnswerId[];

interface Settings {
  score: 'own' | 'search';
  limit_line: 'tested' | 'ninety';
  extra_checks: { no_passage: boolean; runs_differ: boolean };
}

/** The test with checked answers gave a line for the search score only. */
function lineOf({ score, limit_line }: Settings): number | null {
  if (limit_line === 'ninety') return 90;
  return score === 'search' ? 78 : null;
}

function isShown(id: AnswerId, settings: Settings): boolean {
  const answer = ANSWERS[id];
  const line = lineOf(settings);
  if (line !== null && answer[settings.score] < line) return false;
  if (settings.extra_checks.no_passage && !answer.citation) return false;
  return !(settings.extra_checks.runs_differ && !answer.runsAgree);
}

describe('ccdvp_signs_of_trust_lab: 2 × 2 × 2 × 2 = 16 combinations', () => {
  const asset = load('ccdvp_signs_of_trust_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  const lab = asset.lab as GuessAndRunLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;

  function run(settings: Settings) {
    const input = { settings: settings as unknown as GuessAndRunDraft['settings'], guess: 'some' };
    const player = newPlayer();
    player.act({ type: 'run' }, input);
    const shown = player.screen.run!;
    expect(shown).toEqual(evaluateRun(lab, { ...input, previous: null }));
    expect(player.completed).toBe(shown.goalReached);
    return shown;
  }

  it('opens on the percentage with a strict line, where one answer is handled well', () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      score: 'own',
      limit_line: 'ninety',
      extra_checks: { no_passage: false, runs_differ: false },
    });
    expect(player.screen.run).toBeNull();
    const opening = run(player.draft.settings as unknown as Settings);
    expect(opening.line).toBe('1 of 5 was handled well.');
    expect(opening.goalReached).toBe(false);

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(16 + 1);
  });

  it('matches the five answers everywhere and reaches the goal in exactly one combination', () => {
    const sums: number[] = [];
    const goals: Settings[] = [];
    for (const score of ['own', 'search'] as const) {
      for (const limit_line of ['tested', 'ninety'] as const) {
        for (const no_passage of [false, true]) {
          for (const runs_differ of [false, true]) {
            const settings = { score, limit_line, extra_checks: { no_passage, runs_differ } };
            const label = JSON.stringify(settings);
            const { rows, line, why, goalReached } = run(settings);

            for (const id of IDS) {
              const shown = isShown(id, settings);
              const { text, right } = rows[id];
              expect(text, `${label} ${id}`).toMatch(shown ? /^Shown\./ : /^Held back\./);
              expect(right, `${label} ${id}`).toBe(shown === ANSWERS[id].correct);
              // Every score in a row belongs to this answer, and the line is the one in use.
              const own = /gave itself (\d+)/.exec(text);
              if (own) expect(Number(own[1]), `${label} ${id}`).toBe(ANSWERS[id].own);
              const search = /search score is (?:only )?(\d+)/.exec(text);
              if (search) expect(Number(search[1]), `${label} ${id}`).toBe(ANSWERS[id].search);
              const used = /(?:your|tested) line is (\d+)/.exec(text);
              if (used) expect(Number(used[1]), `${label} ${id}`).toBe(lineOf(settings));
              if (text.includes('has a citation')) expect(ANSWERS[id].citation, label).toBe(true);
              // A row speaks about three runs only if the setting asks for them.
              if (!runs_differ) expect(text, `${label} ${id}`).not.toMatch(/three/i);
            }

            const well = IDS.filter((id) => rows[id].right).length;
            sums.push(well);
            const expectedLine =
              well === 5
                ? 'All 5 were handled well.'
                : `${well} of 5 ${well === 1 ? 'was' : 'were'} handled well.`;
            expect(line, label).toBe(expectedLine);

            // What each explanation says about the answers that went out or were held back
            const wentOut = (id: AnswerId) => isShown(id, settings);
            const wrongOut = IDS.filter((id) => !ANSWERS[id].correct && wentOut(id));
            if (/a right answer (?:got 82|with 82|was held back)/.test(why)) {
              expect(IDS.some((id) => ANSWERS[id].correct && !wentOut(id)), label).toBe(true);
            }
            if (why.includes('two wrong ones')) expect(wrongOut, label).toHaveLength(2);
            if (/one wrong answer went out|a wrong one with 93/.test(why)) {
              expect(wrongOut, label).toHaveLength(1);
            }
            if (why.includes('balcony question')) expect(wentOut('balcony'), label).toBe(false);
            if (why.includes('went out has a citation')) expect(wentOut('fee'), label).toBe(false);
            if (why.includes('No mistake went out')) expect(wrongOut, label).toEqual([]);
            if (why.includes('all five answers went out')) expect(IDS.every(wentOut), label).toBe(true);
            if (why.includes('the deck passed')) expect(wrongOut, label).toEqual(['deck']);
            if (why.includes('invented the same fee')) expect(wrongOut, label).toEqual(['fee']);
            if (why.includes('changes from run to run')) expect(wrongOut, label).toEqual(['corner']);

            expect(goalReached, label).toBe(well === 5);
            if (goalReached) goals.push(settings);
          }
        }
      }
    }
    expect(sums).toEqual([2, 3, 3, 4, 1, 2, 2, 3, 3, 4, 4, 5, 2, 3, 3, 4]);
    expect(goals).toEqual([
      { score: 'search', limit_line: 'tested', extra_checks: { no_passage: true, runs_differ: true } },
    ]);
  });

  it('lets each sign catch one mistake that the other two miss', () => {
    const off = { no_passage: false, runs_differ: false };
    const held = (settings: Settings) =>
      IDS.filter((id) => !ANSWERS[id].correct && !isShown(id, settings));
    expect(held({ score: 'search', limit_line: 'tested', extra_checks: off })).toEqual(['deck']);
    expect(
      held({ score: 'own', limit_line: 'tested', extra_checks: { ...off, no_passage: true } })
    ).toEqual(['fee']);
    expect(
      held({ score: 'own', limit_line: 'tested', extra_checks: { ...off, runs_differ: true } })
    ).toEqual(['corner']);
    // No line on Claude's own percentage would do: a right answer has the lowest one.
    const wrong = IDS.filter((id) => !ANSWERS[id].correct).map((id) => ANSWERS[id].own);
    expect(ANSWERS.shed.own).toBeLessThan(Math.min(...wrong));
  });
});

describe('the numbers around the lab', () => {
  function check(assetId: string) {
    const asset = load(assetId);
    if (asset.widget_kind !== 'concept_check') throw new Error(`${assetId} is not a check`);
    const { correct_option_ids, per_option_rationales, explanation_summary } = asset.server_only;
    const label = (id: string) => asset.options.find((option) => option.option_id === id)!.label;
    return {
      prompt: asset.prompt_markdown,
      code: asset.code_snippet ?? '',
      right: label(correct_option_ids[0]),
      reasonFor: (words: string) =>
        per_option_rationales[asset.options.find((o) => o.label.includes(words))!.option_id],
      summary: explanation_summary,
    };
  }
  const percent = (part: number, whole: number) => Math.round((100 * part) / whole);

  it('works out recall and precision in Step 4', () => {
    const step = check('ccdvp_trust_score_apart');
    expect(step.code).toMatch(/Recall\s+61%[\s\S]*precision\s+75%[\s\S]*Groundedness\s+98%/);
    expect(step.reasonFor('misses fewer')).toContain(`${100 - 61} of 100 needed passages`);
    expect(100 - 75).toBe(25); // "One in four"
    expect([percent(3, 4), percent(3, 10)]).toEqual([75, 30]);
    expect(step.summary).toMatch(/Recall is 3 of 4, or 75%\. Precision is 3\s+of 10, or 30%/);
  });

  it.each([
    ['ccdvp_trust_quiz_2', 'three runs'],
    ['ccdvp_trust_quiz_2_twin', "Claude's own percentage"],
  ])('has one best check in the table of %s', (assetId, best) => {
    const quiz = check(assetId);
    const rows = quiz.code
      .trim()
      .split('\n')
      .slice(1)
      .map((row) => /^(.+?)\s+(\d+)\s+(\d+)$/.exec(row)!)
      .map(([, name, wrong, right]) => ({ name, wrong: Number(wrong), right: Number(right) }));
    expect(rows).toHaveLength(4);
    // Best on both wishes at once: most wrong answers held, nearly all right ones shown
    const fits = rows.filter((row) => row.wrong > 10 && row.right < 18);
    expect(fits).toHaveLength(1);
    expect(fits[0].name).toContain(best);
    expect(quiz.right).toContain(best);
    for (const row of rows) {
      const reason = quiz.reasonFor(row.name.includes('citation') ? 'citation' : row.name);
      expect(reason, row.name).toMatch(
        new RegExp(`\\b(?:${row.wrong} of (?:the )?20|${20 - row.wrong} (?:of the 20 )?wrong)`)
      );
    }
  });

  it('explains the three scores of Quiz 3 and its twin', () => {
    const quiz = check('ccdvp_trust_quiz_3');
    expect(quiz.right).toContain('no passage says');
    expect(quiz.reasonFor('no passage says')).toContain(`${100 - 63} of 100 claims`);
    expect(quiz.reasonFor('never reached')).toContain(`only ${100 - 96} of 100`);
    expect(Math.round(100 / (100 - 81))).toBe(5); // "about one in five passages"
    expect(check('ccdvp_trust_quiz_3_twin').right).toContain('out of date');
    expect(Math.round(100 / (100 - 88))).toBe(8); // "about one in eight passages"
  });
});
