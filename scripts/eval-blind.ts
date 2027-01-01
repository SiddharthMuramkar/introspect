import { randomInt } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExamCode } from '../src/lib/content/exam-registry';
import type {
  ExamDebriefEvalConversation,
  ExamTutorEvalCase,
} from '../tests/ai/demo-f-eval-set';
import { DEBRIEF_EVAL_SET } from '../tests/debrief/debrief-eval-set';
import {
  TUTOR_EVAL_CASES,
  buildTutorReviewChecklist,
  type TutorEvalCase,
} from '../tests/ai/tutor-eval-set';
import type { DebriefEvalRunReport } from './eval-debrief';
import type { EvalTutorReport } from './eval-tutor';
import {
  parseFlags,
  readRunFile,
  writeFileAtomic,
  writeJsonAtomic,
  type EvalRunLabel,
} from './lib/eval-run';
import {
  getRegisteredDebriefEvalSet,
  getRegisteredTutorEvalCases,
} from './lib/eval-sets';
import { parseExamOption } from './lib/exam-cli';

/**
 * Mixes a "before" run and an "after" run into unlabelled pairs for an independent reader
 * (Issues #109 and #111). The packet holds the replies only: no labels, times, word counts,
 * automatic verdicts or file names. The key file says which reply came from which run.
 */

export interface BlindTurn {
  learnerMessage: string;
  reply: string;
  /** Facts the reader needs that differ per reply, such as the option order on screen. */
  readerNotes?: string[];
}

export interface BlindCase {
  caseId: string;
  context: string[];
  checklist: string[];
  before: BlindTurn[];
  after: BlindTurn[];
}

export interface BlindKey {
  evalName: 'tutor' | 'debrief';
  exam?: ExamCode;
  seed: number;
  pairs: Array<{ pair: number; caseId: string; A: EvalRunLabel; B: EvalRunLabel }>;
  /** Cases left out because one run has no finished reply for them. */
  omittedCaseIds: string[];
}

export interface BlindPacket {
  markdown: string;
  key: BlindKey;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(values: readonly T[], random: () => number): T[] {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const quote = (text: string): string =>
  text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');

/** Shuffles the case order, and puts each run first in half of the pairs. */
export function buildBlindPacket(params: {
  evalName: BlindKey['evalName'];
  exam?: ExamCode;
  cases: readonly BlindCase[];
  seed: number;
  omittedCaseIds?: readonly string[];
}): BlindPacket {
  const exam = parseExamOption(params.exam);
  const random = mulberry32(params.seed);
  const cases = shuffle(params.cases, random);
  const firstRun = random() < 0.5 ? 0 : 1;
  const beforeIsA = shuffle(
    cases.map((_, i) => i % 2 === firstRun),
    random
  );

  const lines: string[] = [
    `# Blind reading: ${params.evalName === 'tutor' ? 'Tutor' : 'Debrief'} replies`,
    '',
    `Exam: \`${exam}\``,
    '',
    'Each pair shows two replies to the same Learner messages. They come from two versions of the prompt, in random order. Reply A in one pair may come from a different version than Reply A in the next.',
    '',
    'For each pair, score Reply A and Reply B on every line of the checklist: 0 = no, 1 = partly, 2 = yes. Then say which reply is better, A, B or tie, and why in one sentence. Score a pair before you read the next one.',
    '',
  ];
  const pairs: BlindKey['pairs'] = [];

  cases.forEach((blindCase, i) => {
    const pair = i + 1;
    const A: EvalRunLabel = beforeIsA[i] ? 'before' : 'after';
    const B: EvalRunLabel = beforeIsA[i] ? 'after' : 'before';
    pairs.push({ pair, caseId: blindCase.caseId, A, B });

    lines.push('---', '', `## Pair ${pair}`, '', ...blindCase.context.map((c) => `- ${c}`), '');
    for (const [name, label] of [['A', A], ['B', B]] as const) {
      lines.push(`### Reply ${name}`, '');
      for (const turn of blindCase[label]) {
        lines.push(`**Learner:** ${turn.learnerMessage}`, '', '**Tutor:**', '', quote(turn.reply), '');
        for (const note of turn.readerNotes ?? []) lines.push(`_${note}_`, '');
      }
    }
    lines.push(
      '### Scores',
      '',
      '| Check | A | B |',
      '|---|---|---|',
      ...blindCase.checklist.map((item) => `| ${item.replace(/\|/g, '\\|')} |  |  |`),
      '',
      'Better reply (A, B or tie) and why:',
      ''
    );
  });

  return {
    markdown: lines.join('\n'),
    key: {
      evalName: params.evalName,
      exam,
      seed: params.seed,
      pairs,
      omittedCaseIds: [...(params.omittedCaseIds ?? [])],
    },
  };
}

// ============================================================================
// Turning run files into blind cases
// ============================================================================

interface CollectedCases {
  cases: BlindCase[];
  omittedCaseIds: string[];
}

export function collectTutorBlindCases(
  before: EvalTutorReport,
  after: EvalTutorReport,
  evalCases?: readonly ExamTutorEvalCase[]
): CollectedCases {
  const exam = parseExamOption(before.run.exam ?? before.exam);
  const activeCases = evalCases ?? (exam === 'ccar-f' ? TUTOR_EVAL_CASES : getRegisteredTutorEvalCases(exam));
  const specById = new Map(activeCases.map((c) => [c.id, c]));
  const turnsFor = (report: EvalTutorReport, caseId: string): BlindTurn[] | null => {
    const result = report.results.find((r) => r.caseId === caseId);
    if (!result || result.error || !result.responseText) return null;
    const screen = result.onScreenCheck;
    return [
      {
        learnerMessage: result.learnerMessage,
        reply: result.responseText,
        ...(screen
          ? {
              readerNotes: [
                `Unanswered check on screen for this reply: ${screen.options
                  .map((o) => `${o.letter}) ${o.label}`)
                  .join('; ')}. Correct: ${screen.correctLetters.join(', ')}.`,
              ],
            }
          : {}),
      },
    ];
  };

  const cases: BlindCase[] = [];
  const omittedCaseIds: string[] = [];
  for (const caseId of unionIds(
    before.results.map((r) => r.caseId),
    after.results.map((r) => r.caseId)
  )) {
    const spec = specById.get(caseId);
    if (!spec) throw new Error(`Case "${caseId}" is not in the Tutor test set.`);
    const b = turnsFor(before, caseId);
    const a = turnsFor(after, caseId);
    if (!a || !b) {
      omittedCaseIds.push(caseId);
      continue;
    }
    cases.push({
      caseId,
      context: [`Lesson: \`${spec.lessonId}\``, `What a good reply does: ${spec.expectedBehaviorNotes}`],
      checklist: buildTutorReviewChecklist(spec as unknown as TutorEvalCase),
      before: b,
      after: a,
    });
  }
  return { cases, omittedCaseIds };
}

const DEBRIEF_CHECKLIST = [
  'Each reply deals with one missed question, or says two share a cause and treats them together',
  'It starts from the option the Learner chose: why it tempts, and what it misses',
  'It asks once what made them choose it before explaining, unless they asked for the answer, and never twice in a row',
  'It follows the Learner when they say "next", "just explain" or name a question',
  'It ends with one next action',
  'It says how many misses are left when that helps',
  'Plain words: no headings, checklists, internal names or policy reminders nobody asked for',
  'Claims are cited and match the question as it was in this attempt',
] as const;

export function collectDebriefBlindCases(
  before: DebriefEvalRunReport,
  after: DebriefEvalRunReport,
  conversations?: readonly ExamDebriefEvalConversation[]
): CollectedCases {
  const exam = parseExamOption(before.run.exam ?? before.exam);
  const activeConversations =
    conversations ?? (exam === 'ccar-f' ? DEBRIEF_EVAL_SET : getRegisteredDebriefEvalSet(exam));
  const specById = new Map(activeConversations.map((c) => [c.id, c]));
  const turnsFor = (
    report: DebriefEvalRunReport,
    spec: ExamDebriefEvalConversation
  ): BlindTurn[] | null => {
    const result = report.conversations.find((c) => c.conversationId === spec.id);
    if (!result || result.error || result.turns.length !== spec.turns.length) return null;
    return result.turns.map((t) => ({ learnerMessage: t.userMessage, reply: t.replyText }));
  };

  const cases: BlindCase[] = [];
  const omittedCaseIds: string[] = [];
  for (const caseId of unionIds(
    before.conversations.map((c) => c.conversationId),
    after.conversations.map((c) => c.conversationId)
  )) {
    const spec = specById.get(caseId);
    if (!spec) throw new Error(`Conversation "${caseId}" is not in the Debrief test set.`);
    const b = turnsFor(before, spec);
    const a = turnsFor(after, spec);
    if (!a || !b) {
      omittedCaseIds.push(caseId);
      continue;
    }
    cases.push({
      caseId,
      context: [
        `${spec.formKind === 'mock_exam' ? 'Mock Exam' : 'Topic Test'}: ${spec.summary}`,
        ...spec.turns.map((t, i) => `What a good reply ${i + 1} does: ${t.humanRubricNotes}`),
      ],
      checklist: [...DEBRIEF_CHECKLIST],
      before: b,
      after: a,
    });
  }
  return { cases, omittedCaseIds };
}

function unionIds(a: readonly string[], b: readonly string[]): string[] {
  return [...new Set([...a, ...b])];
}

// ============================================================================
// Command line
// ============================================================================

export function formatEvalBlindHelp(): string {
  return [
    'Usage: npx tsx scripts/eval-blind.ts --before <run.json> --after <run.json> --out <packet.md> [options]',
    '',
    'Mixes two runs of eval-tutor.ts or eval-debrief.ts into unlabelled pairs.',
    'Give the packet to a reader who has not seen the runs. Keep the key file from them until they finish.',
    '',
    'Options:',
    '  --exam <code>      Verify both runs match this Exam code (default: read from the run files)',
    '  --before <path>    Run file made with --label before',
    '  --after <path>     Run file made with --label after',
    '  --out <path>       Where to write the packet for the reader (Markdown)',
    '  --key <path>       Where to write the key (default: <packet>.key.json)',
    '  --seed <N>         Whole number that fixes the shuffle (default: random, saved in the key)',
    '  --allow-missing    Leave out cases that one run did not finish, instead of stopping',
    '  -h, --help         Show this help message',
  ].join('\n');
}

export async function runEvalBlindCli(argv: readonly string[]): Promise<string> {
  const { values, switches } = parseFlags(argv, {
    values: ['--exam', '--before', '--after', '--out', '--key', '--seed'],
    switches: ['--allow-missing', '--help', '-h'],
  });
  if (switches.has('--help') || switches.has('-h')) return formatEvalBlindHelp();

  const requestedExam = values['--exam'] !== undefined ? parseExamOption(values['--exam']) : null;
  const { '--before': beforePath, '--after': afterPath, '--out': outPath } = values;
  if (!beforePath || !afterPath || !outPath) {
    throw new Error('--before, --after and --out are required. Run with --help for details.');
  }
  const keyPath = values['--key'] ?? `${outPath.replace(/\.md$/, '')}.key.json`;
  const inputs = [beforePath, afterPath].map((p) => path.resolve(p));
  const outputs = [outPath, keyPath].map((p) => path.resolve(p));
  if (new Set([...inputs, ...outputs]).size !== 4) {
    throw new Error('The two run files, the packet and the key must be four different files.');
  }

  const seed = values['--seed'] === undefined ? randomInt(2 ** 32) : Number(values['--seed']);
  if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) {
    throw new Error('--seed must be a whole number from 0 to 4294967295.');
  }

  const before = await readRunFile<EvalTutorReport | DebriefEvalRunReport>(beforePath);
  const after = await readRunFile<EvalTutorReport | DebriefEvalRunReport>(
    afterPath,
    before.run.evalName
  );
  const beforeExam = parseExamOption(before.run.exam ?? before.exam);
  const afterExam = parseExamOption(after.run.exam ?? after.exam);
  if (beforeExam !== afterExam) {
    throw new Error(
      `The two runs are for different exams (before="${beforeExam}", after="${afterExam}"), so they cannot be paired.`
    );
  }
  if (requestedExam && requestedExam !== beforeExam) {
    throw new Error(
      `--exam "${requestedExam}" does not match the saved runs' exam "${beforeExam}".`
    );
  }
  const exam = beforeExam;
  for (const [run, label] of [[before.run, 'before'], [after.run, 'after']] as const) {
    if (run.label !== label) {
      throw new Error(`The --${label} file is labelled "${run.label}". Check the file order.`);
    }
  }
  if (before.run.caseSetSha256 !== after.run.caseSetSha256) {
    throw new Error('The two runs used different cases or Learner messages, so they cannot be paired.');
  }

  const { evalName } = before.run;
  const { cases, omittedCaseIds } =
    evalName === 'tutor'
      ? collectTutorBlindCases(
          before as EvalTutorReport,
          after as EvalTutorReport,
          getRegisteredTutorEvalCases(exam)
        )
      : collectDebriefBlindCases(
          before as DebriefEvalRunReport,
          after as DebriefEvalRunReport,
          getRegisteredDebriefEvalSet(exam)
        );
  const unfinished =
    before.run.status !== 'complete' || after.run.status !== 'complete' || omittedCaseIds.length > 0;
  if (unfinished && !switches.has('--allow-missing')) {
    throw new Error(
      `A run is unfinished${omittedCaseIds.length > 0 ? ` (no pair for ${omittedCaseIds.join(', ')})` : ''}. ` +
        'Finish it with --resume, or pass --allow-missing.'
    );
  }
  if (cases.length === 0) throw new Error('No case has a finished reply in both runs.');

  const packet = buildBlindPacket({ evalName, exam, cases, seed, omittedCaseIds });
  await writeFileAtomic(outPath, `${packet.markdown}\n`);
  await writeJsonAtomic(keyPath, packet.key);

  return [
    `Wrote ${cases.length} pairs to ${outPath}`,
    `Wrote the key to ${keyPath}. Do not show it to the reader.`,
    ...(omittedCaseIds.length > 0 ? [`Left out: ${omittedCaseIds.join(', ')}`] : []),
    ...(before.run.promptSha256 === after.run.promptSha256
      ? ['Note: both runs used the same prompt.']
      : []),
  ].join('\n');
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  runEvalBlindCli(process.argv.slice(2))
    .then((message) => console.log(message))
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
