import {
  asksForVerdict,
  givesOpenAnswerAway,
  isHarmlessSoFar,
  isRefusal,
  leansOnSentenceBefore,
  repeatsOption,
} from './answer-giveaway';
import type { QuestionOnScreen } from './question-on-screen';

export const OPEN_QUESTION_REFUSAL =
  "I can't say which options are right or wrong before you answer, but I can explain the idea behind the question.";

/** The questions on the page that the Learner has not answered yet. */
export function openQuestions(question: QuestionOnScreen | null): QuestionOnScreen[] {
  return question ? [question, ...question.alsoOnScreen].filter((q) => q.status === 'open') : [];
}

const allStrings = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(allStrings) : [];
};

/** True when notes for a widget, such as the box "From your tutor", give an open answer away. */
export function notesGiveOpenAnswerAway(params: {
  notes: Record<string, unknown>;
  /** The check the notes are for, when it is one. */
  target: QuestionOnScreen | null;
  questionOnScreen: QuestionOnScreen | null;
  learnerText?: string;
}): boolean {
  const { target, questionOnScreen, learnerText = '' } = params;
  const others = openQuestions(questionOnScreen).filter((q) => q.surfaceId !== target?.surfaceId);
  const sentences = allStrings(params.notes).flatMap(splitSentences);
  const isGivenAway = (questions: readonly QuestionOnScreen[], lettersMeanThisQuestion: boolean) =>
    questions.some((q) =>
      sentences.some((s) =>
        givesOpenAnswerAway(s, q, { learnerText, lettersMeanThisQuestion })
      )
    );
  return (
    (target?.status === 'open' && isGivenAway([target], true)) ||
    isGivenAway(others, target === null && questionOnScreen?.status === 'open')
  );
}

/** Sentences with the space that follows them. A list number belongs to its sentence. */
function splitSentences(text: string): string[] {
  const parts = text.match(/[\s\S]*?(?:\n+|(?<!(?:^|\n)\s*\d{1,2}\.)(?<=[.!?]["'”’)*\]]*)[ \t]+|$)/g);
  return (parts ?? []).filter((part) => part.length > 0);
}

/**
 * Keeps the answer to an open question out of a reply, whatever the Learner asked and whatever the
 * model wrote. The first sentence that gives it away becomes a refusal and later ones are left out.
 * Without an open question the text passes unchanged and at once. With one, a harmless sentence
 * still streams word by word, unless the Learner asked for a verdict.
 */
export function createOpenQuestionFilter(ctx: {
  questionOnScreen: QuestionOnScreen | null;
  learnerText: string;
  /** The Tutor brought the question itself, so there is nothing to refuse: giveaways just go. */
  wasOpenedThisTurn?: boolean;
}): { write(delta: string): string; finish(): string } {
  const open = openQuestions(ctx.questionOnScreen);
  if (open.length === 0) return { write: (delta) => delta, finish: () => '' };

  // While a question of a finished test is the main one, a letter means one of its options.
  const context = {
    learnerText: ctx.learnerText,
    lettersMeanThisQuestion: ctx.questionOnScreen?.status === 'open',
  };
  const isAskedForVerdict = open.some((q) => asksForVerdict(ctx.learnerText, q));
  let pending = '';
  /** How much of `pending` the Learner has read already. */
  let shownLength = 0;
  let hasRefused = ctx.wasOpenedThisTurn === true;
  let isAfterGiveaway = false;
  /** A code block is judged and kept or left out as a whole. */
  let codeBlock: string | null = null;

  const refuse = (after: string): string => {
    isAfterGiveaway = true;
    if (hasRefused) return '';
    hasRefused = true;
    return OPEN_QUESTION_REFUSAL + (/\s+$/.exec(after)?.[0] ?? '');
  };

  const passCodeBlock = (block: string): string =>
    open.some((q) => q.options.some((o) => repeatsOption(block, o, q))) ? refuse(block) : block;

  const pass = (sentence: string): string => {
    const isFence = /^\s*(?:```|~~~)/.test(sentence);
    if (codeBlock !== null) {
      const block: string = codeBlock + sentence;
      codeBlock = isFence ? null : block;
      return isFence ? passCodeBlock(block) : '';
    }
    if (isFence) {
      codeBlock = sentence;
      return '';
    }
    const bare = sentence.trim();
    if (!bare) return sentence;
    // "You picked B in question 5" is about the finished test.
    const isAboutTheTest =
      ctx.questionOnScreen?.place === 'extra_practice' && /\bquestion\s+\d/i.test(bare);
    const sentenceContext = isAboutTheTest
      ? { ...context, lettersMeanThisQuestion: false }
      : context;
    const isBlocked =
      open.some((q) => givesOpenAnswerAway(bare, q, sentenceContext)) ||
      (isAfterGiveaway && leansOnSentenceBefore(bare));
    if (!isBlocked) {
      isAfterGiveaway = false;
      hasRefused ||= isRefusal(bare);
      return sentence;
    }
    return refuse(sentence);
  };

  const passRest = (sentence: string): string => {
    const shown = sentence.slice(0, shownLength);
    shownLength = 0;
    const result = pass(sentence);
    if (!shown) return result;
    if (result === sentence) return sentence.slice(shown.length);
    return result ? `… ${result}` : '…';
  };

  const canShowStart = (start: string): boolean =>
    !hasRefused &&
    !isAskedForVerdict &&
    !isAfterGiveaway &&
    codeBlock === null &&
    !/^\s*(?:`{1,3}|~{1,3})/.test(start) &&
    open.every((q) => isHarmlessSoFar(start, q));

  return {
    write(delta) {
      pending += delta;
      const parts = splitSentences(pending);
      const last = parts.at(-1) ?? '';
      const isComplete =
        /\n$/.test(last) ||
        (/[.!?]["'”’)*\]]*[ \t]+$/.test(last) && !/(?:^|\n)\s*\d{1,2}\.[ \t]+$/.test(last));
      pending = isComplete ? '' : last;
      const complete = (isComplete ? parts : parts.slice(0, -1)).map(passRest).join('');
      if (pending.length <= shownLength || !canShowStart(pending)) return complete;
      const start = pending.slice(shownLength);
      shownLength = pending.length;
      return complete + start;
    },
    finish() {
      const rest = passRest(pending) + (codeBlock === null ? '' : passCodeBlock(codeBlock));
      pending = '';
      codeBlock = null;
      return rest;
    },
  };
}
