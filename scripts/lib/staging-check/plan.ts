import crypto from 'node:crypto';
import path from 'node:path';
import type { TutorTurnKind } from '../../../src/lib/ai/lithosai';
import { DEFAULT_TUTOR_QUOTA_CONFIG } from '../../../src/lib/limits/quotas';
import { getRegisteredTutorEvalCases } from '../eval-sets';
import {
  discoverManifestLessonIds,
  parseExamOption,
  resolveScriptPublicDirForExam,
} from '../exam-cli';

/** What one run needs (#157). `drill` is extra practice, `debrief` is going over mistakes. */
export const RUN_MIX: Readonly<Record<TutorTurnKind, number>> = Object.freeze({
  lesson_chat: 120,
  show_another_way: 24,
  drill: 12,
  debrief: 32,
});
export const TURN_KINDS = Object.keys(RUN_MIX) as TutorTurnKind[];
export const MIN_LEARNERS = 7;
/** The ticket's own limit. The app may allow more (#158), but a run must not depend on it. */
const MAX_TURNS_PER_LEARNER = Math.min(30, DEFAULT_TUTOR_QUOTA_CONFIG.maxLogicalTurnsPer24h);

export interface PlannedTurn {
  id: string;
  kind: TutorTurnKind;
  /** `{n}` stands for the number of a question the Learner got wrong. */
  prompt: string;
  lessonId?: string;
  beatId?: string;
  missedIndex?: number;
}

// Playwright loads test imports as CommonJS, where `import.meta` is a syntax error.
const REPO_ROOT =
  typeof __dirname === 'string'
    ? path.resolve(__dirname, '../../..')
    : process.cwd();

export interface BuildPlanOptions {
  exam?: string;
  contentDir?: string;
  /** Optional test override for discovered Lesson IDs. */
  lessons?: readonly string[];
}

const MISTAKE_PROMPTS = [
  'Why was my answer to Question {n} wrong?',
  'What clue in Question {n} should have told me the right answer?',
  'I still think my pick for Question {n} is reasonable. What am I missing?',
  'Explain the rule behind Question {n} in two sentences.',
  'How do I avoid the mistake from Question {n} next time?',
];
const PRACTICE_PROMPTS = [
  'Give me a similar practice question for Question {n}.',
  'Let me practise the idea behind Question {n} with a new question.',
];

/** Turn k of a kind goes to Learner k mod n, so every Learner gets nearly the same share. */
export function buildPlan(
  learnerCount: number,
  options?: BuildPlanOptions
): PlannedTurn[][] {
  if (learnerCount < MIN_LEARNERS) throw new Error(`A run needs at least ${MIN_LEARNERS} Learners.`);
  const exam = parseExamOption(options?.exam);
  const cases = getRegisteredTutorEvalCases(exam).slice(0, 40);
  if (cases.length === 0) {
    throw new Error(`No Tutor evaluation cases registered for exam "${exam}".`);
  }
  const learners = Array.from({ length: learnerCount }, () => [] as PlannedTurn[]);
  const add = (index: number, turn: PlannedTurn) => learners[index % learnerCount].push(turn);

  for (let i = 0; i < RUN_MIX.lesson_chat; i += 1) {
    const { lessonId, beatId, learnerMessage } = cases[i % cases.length];
    add(i, { id: `chat-${i + 1}`, kind: 'lesson_chat', lessonId, beatId, prompt: learnerMessage });
  }
  const discoveredLessons = options?.lessons
    ? [...new Set(options.lessons)].sort()
    : discoverManifestLessonIds(
        resolveScriptPublicDirForExam(exam, options?.contentDir, REPO_ROOT)
      );
  if (discoveredLessons.length === 0) {
    throw new Error(`No Lessons discovered for exam "${exam}".`);
  }
  if (discoveredLessons.length < RUN_MIX.show_another_way) {
    throw new Error(
      `Exam "${exam}" has only ${discoveredLessons.length} distinct Lesson(s), fewer than the ${RUN_MIX.show_another_way} required for "Show me another way".`
    );
  }
  const unused = new Set(discoveredLessons);
  for (let i = 0; i < RUN_MIX.show_another_way; i += 1) {
    const own = new Set(learners[i % learnerCount].map((t) => t.lessonId));
    const lessonId = [...unused].find((id) => !own.has(id));
    if (!lessonId) {
      throw new Error(
        `Not enough distinct Lessons outside Learner chat assignments for "Show me another way" on exam "${exam}".`
      );
    }
    unused.delete(lessonId);
    add(i, { id: `another-way-${i + 1}`, kind: 'show_another_way', lessonId, prompt: 'Show me another way' });
  }
  // These two start at the last Learners, because the first ones already have the odd chat turns.
  const fromTheEnd = (i: number) => learnerCount - 1 - (i % learnerCount);
  for (let i = 0; i < RUN_MIX.debrief; i += 1) {
    const round = Math.floor(i / learnerCount);
    const prompt = MISTAKE_PROMPTS[round % MISTAKE_PROMPTS.length];
    add(fromTheEnd(i), { id: `mistake-${i + 1}`, kind: 'debrief', prompt, missedIndex: round });
  }
  for (let i = 0; i < RUN_MIX.drill; i += 1) {
    const round = Math.floor(i / learnerCount);
    add(fromTheEnd(i), {
      id: `practice-${i + 1}`,
      kind: 'drill',
      prompt: PRACTICE_PROMPTS[round % PRACTICE_PROMPTS.length],
      missedIndex: round,
    });
  }

  const plan = learners.map(spreadKinds);
  const busiest = Math.max(...plan.map((turns) => turns.length));
  if (busiest > MAX_TURNS_PER_LEARNER) {
    throw new Error(`One Learner would send ${busiest} messages; the limit is ${MAX_TURNS_PER_LEARNER}.`);
  }
  return plan;
}

/** Spaces each kind evenly over the Learner's turns, and keeps the order within a kind. */
function spreadKinds(turns: PlannedTurn[]): PlannedTurn[] {
  return TURN_KINDS.flatMap((kind) => {
    const own = turns.filter((t) => t.kind === kind);
    return own.map((turn, i) => ({ turn, at: (i + 0.5) / own.length }));
  })
    .sort((a, b) => a.at - b.at)
    .map(({ turn }) => turn);
}

export function planHash(plan: readonly PlannedTurn[][]): string {
  return crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 16);
}

export function fillQuestionNumber(turn: PlannedTurn, missed: readonly number[]): string {
  if (turn.missedIndex === undefined) return turn.prompt;
  return turn.prompt.replace('{n}', String(missed[turn.missedIndex % missed.length]));
}
