import { createStreamingSecretFilter, type SseRedactionState } from '@/lib/a2ui/redaction';
import type { CitationRecord } from '@/lib/contracts';
import { createTutorProseUrlFilter } from '@/lib/lesson/citations';
import { createOpenQuestionFilter } from './open-question-filter';
import type { QuestionOnScreen } from './question-on-screen';
import { createSourceMarkFilter, createSourceMarkLog, type SourceMarkLog } from './source-mark-filter';
import type { CitationPassages } from './turn-sources';

/** Changes a reply while it streams. `finish` returns what `write` still held back. */
export interface TutorProseFilter {
  write(delta: string): string;
  finish(): string;
}

export interface TutorProseFilterContext {
  isDebrief: boolean;
  redactionState: SseRedactionState;
  questionOnScreen: QuestionOnScreen | null;
  learnerText: string;
  /** The Tutor opened the question on screen during this turn. */
  wasOpenedThisTurn?: boolean;
  /** Skip open-question filtering when Debrief practiceIntro guards complete held paragraphs. */
  skipOpenQuestionFilter?: boolean;
  /** Read at each use: a search adds numbers during the turn. */
  getCitations(): readonly CitationRecord[];
  getPassages(): CitationPassages;
  /** One for all text parts of a message. Without it, no mark gets its own place in the source. */
  sourceMarks?: SourceMarkLog;
}

/** One filter that sends the text through all of them, first to last. */
export function runInOrder(filters: readonly TutorProseFilter[]): TutorProseFilter {
  return {
    write: (delta) => filters.reduce((text, filter) => filter.write(text), delta),
    finish: () =>
      filters.reduce((held, filter) => (held ? filter.write(held) : '') + filter.finish(), ''),
  };
}

/**
 * The filter for one text part. Its output is what the Learner reads and what is saved. Secrets go
 * first, so that no later filter can split one and hide it from the scrubber.
 */
export function createTutorProseFilter(ctx: TutorProseFilterContext): TutorProseFilter {
  const filters: TutorProseFilter[] = [
    createStreamingSecretFilter(ctx.redactionState),
    createTutorProseUrlFilter(),
  ];
  if (!ctx.skipOpenQuestionFilter) {
    filters.push(createOpenQuestionFilter(ctx));
  }
  filters.push(createSourceMarkFilter({ ...ctx, log: ctx.sourceMarks ?? createSourceMarkLog() }));
  return runInOrder(filters);
}
