import { homedir } from 'node:os';
import path from 'node:path';
import type { ExamCode } from '../../src/lib/content/exam-registry';

/** Raw runs hold full passages and stay outside the repository. */
export const RUNS_DIR = path.join(homedir(), '.local/state/implement-spec-ultra/spec-137/beginner-runs');

export type RunPart = 'question' | 'conversation' | 'new_view' | 'widget_question';

export interface SavedSource {
  sectionKey: string;
  chunkIds: string[];
  title: string;
  url: string;
  /** The whole passage, not the 380 characters that the app stores. */
  fullText: string;
}

/** One line of items.jsonl: one Tutor reply. A failed reply has `answered: false` and `error`. */
export interface RunItem {
  itemId: string;
  part: RunPart;
  caseId: string;
  turn: number;
  lessonId: string;
  step: number;
  learnerText: string;
  reply: string;
  /** Source marks in the prose. Code is not read as marks. */
  marks: number[];
  /** The passage behind each mark. */
  sources: Record<string, SavedSource>;
  /** Marks that point to no source. */
  invalidMarks: number[];
  firstWordMs: number | null;
  totalMs: number;
  /** The Tutor's final turn status, `http_<code>`, or `no_status`. */
  status: string;
  cutOff: boolean;
  answered: boolean;
  /** What the Learner's browser received for "Show me another way". */
  widget?: unknown;
  error?: string;
}

/** run.json. For the report only: the grader must never see it. */
export interface RunInfo {
  runId: string;
  exam?: ExamCode;
  startedAt: string;
  finishedAt: string | null;
  git: { commit: string; dirty: boolean; trees: Record<'src' | 'content' | 'migrations', string> };
  questionsSha256: string;
  /** Hash of the 6 widget questions (#171) when included in the run. */
  widgetQuestionsSha256?: string;
  namespace: string;
  learnersAtOnce: number;
  machineLoad: { start: number[]; end: number[] | null };
  tutorCostMicrousd: number | null;
  /** Attempts whose real use is unknown. The cost counts their full reservation. */
  attemptsAtFullReservation: number | null;
  itemsPlanned: number;
  itemsSaved: number;
  /** True only when every item of the full run was attempted. */
  complete: boolean;
  /** Set to `'widget_questions'` for a run containing only the 6 widget questions (#171). */
  mode?: 'full' | 'widget_questions';
}

export interface SourcesFile {
  questions: Record<string, { loaded: string[]; right: string[]; hit: boolean | null }>;
  hits: number;
  of: number;
}
