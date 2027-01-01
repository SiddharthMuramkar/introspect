import type { TutorTurnKind } from '../../../src/lib/ai/lithosai';
import type { ExamCode } from '../../../src/lib/content/exam-registry';
import { parseExamOption } from '../exam-cli';
import { computeLatencyStats } from '../preview-harness';
import { costMicrousd, tierOfModel, type UltraSetting } from '../tutor-policy';
import { RUN_MIX, TURN_KINDS } from './plan';

/** Lines of the run file. None of them can hold a question, an answer or a reply: only IDs and numbers. */
export interface RunHeader {
  type: 'run';
  exam?: ExamCode;
  setting: UltraSetting;
  baseUrl: string;
  planHash: string;
  learners: number[];
  startedAt: string;
}

export interface LearnerRow {
  type: 'learner';
  learner: number;
  formId: string;
  attemptId: string;
  debriefSessionId: string;
  missedPositions: number[];
  /** Hash of the missed question IDs, to show that both runs went over the same mistakes. */
  missedHash: string;
}

export interface TurnRow {
  type: 'turn';
  id: string;
  learner: number;
  kind: TutorTurnKind;
  turnId: string | null;
  answered: boolean;
  failure: string | null;
  /** Measured by the server, from the turn status. */
  firstWordMs: number | null;
  wholeTurnMs: number | null;
  /** Measured in the browser, from the press until the new view is in sight. */
  viewOnScreenMs: number | null;
  modelId: string | null;
  effort: string | null;
  fitsSetting: boolean;
  inputTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
}

interface Timing {
  median: number | null;
  p95: number | null;
  count: number;
}

export interface KindReport {
  planned: number;
  done: number;
  unanswered: number;
  firstWordMs: Timing;
  viewOnScreenMs: Timing;
  wholeTurnMs: Timing;
  /** `tier/effort` to the number of turns. A Lesson chat turn on `low` became "Show me another way". */
  policies: Record<string, number>;
}

export interface StagingCheckReport {
  exam: ExamCode;
  setting: UltraSetting;
  baseUrl: string;
  planHash: string;
  learners: number[];
  startedAt: string;
  complete: boolean;
  kinds: Record<TutorTurnKind, KindReport>;
  unanswered: Array<Pick<TurnRow, 'id' | 'kind' | 'turnId' | 'failure'>>;
  wrongPolicy: string[];
  /** One hash per Learner, in order. */
  mistakes: string[];
  costUsd: number;
}

function timing(values: Array<number | null>): Timing {
  const stats = computeLatencyStats(values.filter((v): v is number => v !== null));
  return { median: stats.p50, p95: stats.p95, count: stats.count };
}

export function buildReport(
  header: RunHeader,
  learners: readonly LearnerRow[],
  rows: readonly TurnRow[]
): StagingCheckReport {
  const kinds = {} as Record<TutorTurnKind, KindReport>;
  for (const kind of TURN_KINDS) {
    const own = rows.filter((r) => r.kind === kind);
    const answered = own.filter((r) => r.answered);
    const policies: Record<string, number> = {};
    for (const r of own) {
      const key = `${tierOfModel(r.modelId) ?? 'unknown'}/${r.effort ?? 'unknown'}`;
      policies[key] = (policies[key] ?? 0) + 1;
    }
    kinds[kind] = {
      planned: RUN_MIX[kind],
      done: own.length,
      unanswered: own.length - answered.length,
      firstWordMs: timing(answered.map((r) => r.firstWordMs)),
      viewOnScreenMs: timing(answered.map((r) => r.viewOnScreenMs)),
      wholeTurnMs: timing(answered.map((r) => r.wholeTurnMs)),
      policies,
    };
  }
  const cost = rows.reduce((sum, r) => {
    const tier = tierOfModel(r.modelId);
    if (!tier || r.inputTokens === null || r.completionTokens === null) return sum;
    const { inputTokens, completionTokens, cachedTokens } = r;
    return sum + costMicrousd(tier, { inputTokens, completionTokens, cachedTokens });
  }, 0);
  return {
    exam: parseExamOption(header.exam),
    setting: header.setting,
    baseUrl: header.baseUrl,
    planHash: header.planHash,
    learners: header.learners,
    startedAt: header.startedAt,
    complete: TURN_KINDS.every((kind) => kinds[kind].done >= RUN_MIX[kind]),
    kinds,
    unanswered: rows
      .filter((r) => !r.answered)
      .map(({ id, kind, turnId, failure }) => ({ id, kind, turnId, failure })),
    wrongPolicy: rows.filter((r) => !r.fitsSetting).map((r) => r.id),
    mistakes: [...learners].sort((a, b) => a.learner - b.learner).map((l) => l.missedHash),
    costUsd: Math.round(cost / 10_000) / 100,
  };
}

const KIND_LABELS: Record<TutorTurnKind, string> = {
  lesson_chat: 'Lesson chat',
  show_another_way: 'Show me another way',
  drill: 'Extra practice',
  debrief: 'Going over mistakes',
};

const seconds = (ms: number | null) => (ms === null ? '-' : `${(ms / 1000).toFixed(2)} s`);

export function formatReport(r: StagingCheckReport): string {
  const lines = [
    `### Ultra ${r.setting}`,
    '',
    `Exam \`${r.exam}\`, Learners ${r.learners.join(', ')}, started ${r.startedAt}, plan \`${r.planHash}\`${r.complete ? '' : ', **not complete**'}.`,
    '',
    '| Kind | Turns | Unanswered | First word, median | First word, p95 | View on screen, median | View on screen, p95 | Views opened | Whole turn, median | Whole turn, p95 | Tier/effort |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const kind of TURN_KINDS) {
    const k = r.kinds[kind];
    const isView = kind === 'show_another_way' || kind === 'drill';
    const policies = Object.entries(k.policies)
      .map(([name, count]) => `${name}: ${count}`)
      .join(', ');
    lines.push(
      `| ${[
        KIND_LABELS[kind],
        k.done,
        k.unanswered,
        seconds(k.firstWordMs.median),
        seconds(k.firstWordMs.p95),
        seconds(k.viewOnScreenMs.median),
        seconds(k.viewOnScreenMs.p95),
        isView ? `${k.viewOnScreenMs.count} of ${k.done}` : '-',
        seconds(k.wholeTurnMs.median),
        seconds(k.wholeTurnMs.p95),
        policies,
      ].join(' | ')} |`
    );
  }
  lines.push('', `Cost at regular prices: $${r.costUsd.toFixed(2)}.`);
  if (r.unanswered.length > 0) {
    lines.push('', 'Unanswered:', '');
    for (const u of r.unanswered) {
      lines.push(`- ${u.id} (${KIND_LABELS[u.kind]}): ${u.failure ?? 'unknown'}, turn ${u.turnId ?? 'never started'}`);
    }
  }
  if (r.wrongPolicy.length > 0) {
    lines.push('', `Tier or effort does not fit the setting: ${r.wrongPolicy.join(', ')}`);
  }
  return `${lines.join('\n')}\n`;
}

export interface StagingCheckComparison {
  off: StagingCheckReport;
  on: StagingCheckReport;
  criteria: Array<{ name: string; result: string; passed: boolean }>;
  sameMistakes: boolean;
  passed: boolean;
}

const FIRST_WORD_LIMIT_MS = 1_500;
const ALLOWED_SLOWDOWN_MS = 200;
const MIN_VIEW_SPEEDUP = 0.3;

export function compareReports(a: StagingCheckReport, b: StagingCheckReport): StagingCheckComparison {
  const off = [a, b].find((r) => r.setting === 'off');
  const on = [a, b].find((r) => r.setting === 'on');
  if (!off || !on) throw new Error('Give one report with the setting off and one on.');
  const offExam = parseExamOption(off.exam);
  const onExam = parseExamOption(on.exam);
  if (offExam !== onExam) {
    throw new Error(
      `Cannot compare staging runs from different exams: "${offExam}" vs "${onExam}".`
    );
  }
  if (off.planHash !== on.planHash) throw new Error('The runs did not ask the same questions.');
  for (const r of [off, on]) if (!r.complete) throw new Error(`The run with Ultra ${r.setting} is not complete.`);

  const offWord = off.kinds.lesson_chat.firstWordMs.p95;
  const onWord = on.kinds.lesson_chat.firstWordMs.p95;
  const limit =
    offWord !== null && offWord > FIRST_WORD_LIMIT_MS ? offWord + ALLOWED_SLOWDOWN_MS : FIRST_WORD_LIMIT_MS;
  const offView = off.kinds.show_another_way.viewOnScreenMs.median;
  const onView = on.kinds.show_another_way.viewOnScreenMs.median;
  const speedup = offView !== null && onView !== null ? 1 - onView / offView : null;
  const wrong = [...off.wrongPolicy, ...on.wrongPolicy];

  const criteria = [
    {
      name: 'No turn of any kind stays unanswered with the setting on',
      result: `${on.unanswered.length} unanswered (off: ${off.unanswered.length})`,
      passed: on.unanswered.length === 0,
    },
    {
      name: `First word of Lesson chat, p95 at most ${seconds(limit)}`,
      result: `${seconds(onWord)} (off: ${seconds(offWord)})`,
      passed: onWord !== null && onWord <= limit,
    },
    {
      name: '"Show me another way" on screen, median at least 30% shorter',
      result:
        speedup === null
          ? 'no views to compare'
          : `${seconds(onView)} (off: ${seconds(offView)}), ${Math.round(Math.abs(speedup) * 100)}% ${speedup >= 0 ? 'shorter' : 'longer'}`,
      passed: speedup !== null && speedup >= MIN_VIEW_SPEEDUP,
    },
    {
      name: 'Every turn used the tier and effort of its setting',
      result: wrong.length === 0 ? 'yes' : `not: ${wrong.join(', ')}`,
      passed: wrong.length === 0,
    },
  ];
  return {
    off,
    on,
    criteria,
    sameMistakes: off.mistakes.join() === on.mistakes.join(),
    passed: criteria.every((c) => c.passed),
  };
}

export function formatComparison(c: StagingCheckComparison): string {
  return [
    `## Staging check of Ultra: ${c.passed ? 'PASS' : 'FAIL'}`,
    '',
    `Exam: \`${c.off.exam}\``,
    '',
    '| Criterion | Result | |',
    '| --- | --- | --- |',
    ...c.criteria.map((x) => `| ${x.name} | ${x.result} | ${x.passed ? 'PASS' : 'FAIL'} |`),
    '',
    c.sameMistakes
      ? 'Both runs asked the same questions and went over the same mistakes.'
      : 'Both runs asked the same questions, but the Learners had different mistakes.',
    '',
    formatReport(c.off),
    formatReport(c.on),
  ].join('\n');
}
