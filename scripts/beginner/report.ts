import { parseExamOption } from '../lib/exam-cli';
import { addUsage, GRADER_EFFORT, NO_USAGE } from './grader';
import type { Agreement } from './regrade';
import type { RunItem } from './run-files';
import type { Grade } from './saved-run';
import {
  EXIT,
  PARTS,
  type Baseline,
  type Part,
  type ScoredRun,
  type ScoreRow,
  type Verdict,
  type WidgetQuestionsSummary,
} from './scores';

/** Writes the report of one run as Markdown. It holds grades and reasons, not the replies. */

const PART_TITLES: Record<Part, string> = {
  questions: '100 questions',
  conversations: 'Ten conversations of two messages',
  views: 'Twelve "Show me another way" presses',
  sources: 'Sources of the Step',
};

/** The review on 27 December 2026, by other graders. */
const DECEMBER_27: Record<string, number> = {
  right: 80,
  wrong: 1,
  fullySupported: 21,
  notSupported: 36,
  ease: 3.8,
  progress: 4.0,
};

const MAX_TUTOR_COST_USD = 1;

const number = (value: number | undefined) => (value === undefined ? '–' : String(Math.round(value * 100) / 100));
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
const table = (head: string[], rows: string[][]) =>
  [head, head.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n');
const dollars = (value: number) => `$${value.toFixed(2)}`;
const load = (values: number[] | null) => (values ? number(values[0]) : 'unknown');

function scoreTable(rows: ScoreRow[]): string {
  return table(
    ['Score', 'This run', 'Baseline', 'Noise', 'Baseline runs', 'Result'],
    rows.map((row) => [
      row.label,
      number(row.value),
      number(row.baseline?.average),
      number(row.baseline?.noise),
      row.baseline ? `${number(row.baseline.lowest)} to ${number(row.baseline.highest)}` : '–',
      !row.gated ? 'for information' : !row.baseline ? 'no baseline' : row.worse ? '**worse than the noise allows**' : 'ok',
    ])
  );
}

function weakReply(grade: Grade, sectionOf: (mark: number) => string): string[] {
  const objection = [
    ...(grade.objection ? [`"${grade.objection}"`] : []),
    ...(grade.missingFacts.length ? [`fact ${grade.missingFacts.join(', ')} not stated`] : []),
  ].join('; ');
  const badMarks = grade.marks
    .filter((mark) => mark.fits !== 'fully')
    .map((mark) => `[${mark.mark}] ${sectionOf(mark.mark)}: ${mark.why}`);
  return [
    grade.itemId,
    grade.right,
    grade.support.replace('_', ' '),
    cell(objection) || '–',
    cell([...(grade.right === 'right' ? [] : [grade.reasons.right]), ...badMarks].join(' ')) || 'No source mark.',
  ];
}

function renderWidgetSection(summary: WidgetQuestionsSummary, itemsById: ReadonlyMap<string, RunItem>): string[] {
  const lines: string[] = [];
  lines.push('## Six widget questions (counted apart from the 100)');
  lines.push(
    `Counted apart from the 100 core questions: ${summary.right} of ${summary.total} right ` +
      `(Request Lab: ${summary.byKind.request_lab.right} of ${summary.byKind.request_lab.total}, ` +
      `What-if Lab: ${summary.byKind.what_if_lab.right} of ${summary.byKind.what_if_lab.total}).`
  );
  const groupRow = (label: string, scores: Record<string, number>, total: number) => [
    label,
    String(total),
    number(scores.right),
    number(scores.partlyRight),
    number(scores.wrong),
    number(scores.fullySupported),
    number(scores.ease),
    number(scores.progress),
  ];
  lines.push(
    table(
      ['Group', 'Questions', 'Right', 'Partly right', 'Wrong', 'Fully supported', 'Ease', 'Progress'],
      [
        groupRow('All widget questions', summary.scores, summary.total),
        groupRow('Request Lab', summary.byKind.request_lab.scores, summary.byKind.request_lab.total),
        groupRow('What-if Lab', summary.byKind.what_if_lab.scores, summary.byKind.what_if_lab.total),
      ]
    )
  );
  lines.push(
    table(
      ['Question', 'Kind', 'Lesson', 'Step', 'Right?', 'Sources', 'Ease', 'Progress', 'Note'],
      summary.items.map((entry) => {
        const kindLabel = entry.widgetKind === 'request_lab' ? 'Request Lab' : 'What-if Lab';
        if (!entry.grade) {
          return [entry.itemId, kindLabel, entry.lessonId, String(entry.step), '–', '–', '–', '–', entry.answered ? 'Not graded' : 'No reply'];
        }
        const grade = entry.grade;
        const item = itemsById.get(entry.itemId);
        const badMarks = grade.marks
          .filter((mark) => mark.fits !== 'fully')
          .map((mark) => `[${mark.mark}] ${item?.sources[mark.mark]?.sectionKey ?? 'no such source'}: ${mark.why}`);
        const note = [
          ...(grade.right === 'right' ? [] : [grade.reasons.right]),
          ...(grade.objection ? [`"${grade.objection}"`] : []),
          ...(grade.missingFacts.length ? [`fact ${grade.missingFacts.join(', ')} not stated`] : []),
          ...badMarks,
        ].join(' ');
        return [
          entry.itemId,
          kindLabel,
          entry.lessonId,
          String(entry.step),
          grade.right,
          grade.support.replace('_', ' '),
          number(grade.ease),
          number(grade.progress),
          cell(note) || 'ok',
        ];
      })
    )
  );
  return lines;
}

export function renderReport(params: {
  run: ScoredRun;
  verdict: Verdict;
  baseline: Baseline | null;
  agreements: Agreement[];
  /** For a control: why it did not do its work, or null when it did. */
  controlProblem?: string | null;
  /** One line about marks on the sentence that answers, when that was looked at. */
  answerMarks?: string | null;
}): string {
  const { run, verdict, baseline, agreements } = params;
  const { info } = run;
  const isWidgetOnly = info.mode === 'widget_questions';
  const itemsById = new Map(run.items.map((item) => [item.itemId, item]));
  const lines: string[] = [];
  const add = (...text: string[]) => lines.push(...text, '');

  const failedParts = isWidgetOnly
    ? [
        ...(verdict.exitCode & EXIT.limits ? ['Limits'] : []),
        ...(verdict.exitCode & EXIT.questions ? ['Six widget questions'] : []),
      ]
    : [
        ...(verdict.exitCode & EXIT.limits ? ['Limits'] : []),
        ...PARTS.filter((part) => verdict.exitCode & EXIT[part]).map((part) => PART_TITLES[part]),
      ];
  add(isWidgetOnly ? `# Beginner Tutor test (widget questions): ${info.runId}` : `# Beginner Tutor test: ${info.runId}`);
  if (verdict.gaps.length) add('**No result.**', ...verdict.gaps.map((gap) => `- ${gap}`));
  else add(failedParts.length ? `**Failed:** ${failedParts.join(', ')}.` : '**Passed.**');
  if (info.control && !verdict.gaps.length) {
    add(
      params.controlProblem
        ? `**The control does not work.** ${params.controlProblem} Don't trust the other results until this is fixed.`
        : '**The control works.** This is a broken copy of a saved run, and the test failed because of its grades, as it should.'
    );
  }

  const usage = [...run.grades.values()].reduce((sum, grade) => addUsage(sum, grade.usage), NO_USAGE);
  const tokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const cost = info.tutorCostMicrousd === null ? null : info.tutorCostMicrousd / 1e6;
  const exam = parseExamOption(info.exam);
  add(
    `- Exam: \`${exam}\`.`,
    `- Started ${info.startedAt}, commit ${info.git.commit.slice(0, 7)}${info.git.dirty ? ' with uncommitted changes' : ''}. ` +
      `Machine load ${load(info.machineLoad.start)} at the start and ${load(info.machineLoad.end)} at the end.`,
    info.control
      ? '- Tutor: no new cost. The replies are a copy of a saved run.'
      : cost === null
        ? '- Tutor: the cost is unknown.'
        : `- Tutor: ${dollars(cost)} for the whole run, ${cost < MAX_TUTOR_COST_USD ? 'under' : '**over**'} the ${dollars(MAX_TUTOR_COST_USD)} it may cost.` +
          (info.attemptsAtFullReservation ? ` ${info.attemptsAtFullReservation} attempts are counted at the most they could cost.` : ''),
    `- Grader: ${run.graderModels.join(' and ') || 'none'} at ${GRADER_EFFORT} effort, ${usage.calls} calls, ` +
      `${tokens.toLocaleString('en-US')} tokens in and ${usage.outputTokens.toLocaleString('en-US')} out. ` +
      `At list price that is ${dollars(usage.listPriceUsd)}; the Claude plan covers it.`,
    isWidgetOnly
      ? '- Scope: six widget questions (#171), counted apart from the 100 core questions.'
      : baseline
        ? `- Baseline: the average of ${baseline.runs.map((r) => r.runId).join(', ')}, graded by ${baseline.graderModel}. ` +
            'The noise is the gap between the best and the worst of the three.'
        : '- Baseline: none.'
  );

  add('## Limits');
  add(table(['Limit', 'Result', 'Measured'], verdict.limits.map((l) => [l.label, l.failed ? '**missed**' : 'ok', cell(l.detail)])));

  if (!isWidgetOnly) {
    for (const part of PARTS) {
      add(`## ${PART_TITLES[part]}`);
      if (part === 'sources' && run.sources) {
        add(`A right passage is loaded for ${run.sources.hits} of ${run.sources.of} questions that the docs can answer.`);
      }
      add(scoreTable(verdict.rows.filter((row) => row.part === part)));
    }
  }

  if (run.widgetQuestions) {
    for (const block of renderWidgetSection(run.widgetQuestions, itemsById)) add(block);
  }

  if (params.answerMarks) add('## Marks on the answer', params.answerMarks);

  if (!isWidgetOnly && baseline) {
    add('## Graded lower than in at least two of the three baseline runs');
    add(verdict.lower.length ? verdict.lower.map(({ label, itemIds }) => `- ${label}: ${itemIds.join(', ')}`).join('\n') : 'None.');

    const december = Object.entries(DECEMBER_27).map(([key, then]) => {
      const row = verdict.rows.find((candidate) => candidate.part === 'questions' && candidate.key === key)!;
      return { row, then, differs: Math.abs(row.baseline!.average - then) > row.baseline!.noise + 1e-9 };
    });
    const moved = december.some(({ differs }) => differs);
    add('## The baseline against 27 December');
    add('Other graders did that review, on the same 100 questions.');
    add(
      table(
        ['Score', '27 December', 'Baseline', 'Noise', 'Differs by more than the noise'],
        december.map(({ row, then, differs }) => [
          row.label, number(then), number(row.baseline!.average), number(row.baseline!.noise), differs ? 'yes' : 'no',
        ])
      )
    );

    const weak = [...run.good.values()].filter(
      (grade) =>
        itemsById.get(grade.itemId)?.part !== 'widget_question' &&
        (grade.right !== 'right' || grade.support !== 'fully')
    );
    const shown = info.control ? weak.slice(0, 10) : weak;
    if (moved && shown.length) {
      add('## Replies that are not right or not fully supported');
      if (info.control) add(`The first ${shown.length} of ${weak.length}.`);
      add(
        table(
          ['Reply', 'Right?', 'Sources', 'Objection', 'Reason'],
          shown.map((grade) =>
            weakReply(grade, (mark) => itemsById.get(grade.itemId)?.sources[mark]?.sectionKey ?? 'no such source')
          )
        )
      );
    }
  }

  for (const agreement of agreements) {
    add('## Second grading');
    add(
      `${agreement.model} graded ${agreement.of} replies again without seeing the first grades. ` +
        `Both agree on right, partly right or wrong for ${agreement.agreed} of ${agreement.of}` +
        `${agreement.enough ? '.' : ', which is **too few**: 17 of 20 are needed.'}`
    );
    if (agreement.different.length) {
      add(
        table(
          ['Reply', 'First', 'Second', 'Reason of the second grader'],
          agreement.different.map((d) => [d.itemId, d.first, d.second, cell(d.reason)])
        )
      );
    }
  }

  add('## How far to trust this');
  add(
    'Three runs give only a rough idea of the noise. An unchanged Tutor can fail by chance, and a small real change can pass. ' +
      'Repeat a run that fails narrowly before you act on it.'
  );
  return `${lines.join('\n').trimEnd()}\n`;
}
