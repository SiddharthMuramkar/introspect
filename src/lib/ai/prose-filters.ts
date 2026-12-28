import { createStreamingSecretFilter, type SseRedactionState } from '@/lib/a2ui/redaction';
import type { CitationRecord } from '@/lib/contracts';
import { createTutorProseUrlFilter } from '@/lib/lesson/citations';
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
  return runInOrder([
    createStreamingSecretFilter(ctx.redactionState),
    createTutorProseUrlFilter(),
    createSourceMarkFilter({ ...ctx, log: ctx.sourceMarks ?? createSourceMarkLog() }),
  ]);
}
