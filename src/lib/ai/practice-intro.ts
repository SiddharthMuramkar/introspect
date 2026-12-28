/** Keeps the words that bring an extra practice question from giving its answer away. */
import { introGivesAnswerAway } from './answer-giveaway';
import { createOpenQuestionFilter } from './open-question-filter';
import type { QuestionOnScreen } from './question-on-screen';

export const PLAIN_PRACTICE_INTRO = 'Here is one to try.';

const ASKS_FOR_PRACTICE_RE =
  /\b(?:practi[cs]e|quiz me|test me|drills?|exercise|challenge me|try (?:one|another|a|some)|another (?:one|question|example|check)|similar (?:one|question|case|check)|(?:quick|knowledge) check|check my understanding|give me (?:one|another|a (?:question|check)))\b/i;
const AGREES_RE =
  /^\W*(?:yes|yeah|yep|yup|ok(?:ay)?|sure|please|ready|go|let['’]?s|i['’]?m ready|do it|sounds good|great|alright|continue|next)\b/i;
const OFFERS_PRACTICE_RE =
  /\b(?:practi[cs]e|try (?:one|another|a)|check|quiz|similar|another|exercise)\b[^.?!]*[?!.]\s*(?:\[\d+\]\s*)?$/i;

/** True when the Learner asks for an extra practice question or agrees to one. */
export function mayBringPractice(learnerText: string, lastReply: string): boolean {
  return (
    ASKS_FOR_PRACTICE_RE.test(learnerText) ||
    (AGREES_RE.test(learnerText) && OFFERS_PRACTICE_RE.test(lastReply.trim()))
  );
}

export interface PracticeQuestion {
  text: string;
  options: Array<{ text: string; isRight: boolean }>;
}

export function practiceQuestion(
  compiled: {
    state?: Record<string, unknown>;
    serverSecrets?: { correctOptionIds?: readonly string[]; correctOptionId?: string };
  },
  asked: { prompt: string; answerKey?: string; correctOptionIds?: readonly string[] }
): PracticeQuestion {
  const canonical = compiled.serverSecrets?.correctOptionIds?.length
    ? compiled.serverSecrets.correctOptionIds
    : compiled.serverSecrets?.correctOptionId
      ? [compiled.serverSecrets.correctOptionId]
      : asked.correctOptionIds?.length
        ? asked.correctOptionIds.map((id) => id.trim()).filter(Boolean)
        : asked.answerKey?.trim()
          ? [asked.answerKey.trim()]
          : [];
  const right = new Set(canonical);
  const options = (compiled.state?.options ?? []) as Array<{ id: string; label: string }>;
  return {
    text: asked.prompt,
    options: options.map((o) => ({ text: o.label, isRight: right.has(o.id) })),
  };
}

export const SHOWN_TEXT_GIVES_ANSWER_AWAY_ERROR =
  'Your text already says the right option of this check. Ask about a different idea or a different case, where that text is not the answer.';

/** For a turn that was not expected to bring a question, so its text is on screen already. */
export function shownTextGivesAnswerAway(shown: string, question: PracticeQuestion): boolean {
  return shown.split(/\n{2,}/).some((p) => introGivesAnswerAway(p, question));
}

const TOOL_CALL_READ_TIMEOUT_MS = 1_000;

/** Lets a tool wait until the text before its call has reached the reader. */
export function createToolCallWatch() {
  const isRead = new Set<string>();
  const waiting = new Map<string, () => void>();
  return {
    mark(toolCallId: string) {
      isRead.add(toolCallId);
      waiting.get(toolCallId)?.();
    },
    async wait(toolCallId: string): Promise<void> {
      if (isRead.has(toolCallId)) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, TOOL_CALL_READ_TIMEOUT_MS);
        waiting.set(toolCallId, () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

/**
 * Text can stream before the server knows the right option. So a turn that may bring a practice
 * question holds its text until the question is there or the reply ends. Any text after the question
 * is held as well.
 */
export function createPracticeIntro(mayBring: boolean) {
  let isHolding = mayBring;
  let held = '';
  let question: PracticeQuestion | null = null;
  let openGuard: { questionOnScreen: QuestionOnScreen | null; learnerText: string } | null = null;
  let hasShown = false;

  const sanitizeParagraph = (paragraph: string): string => {
    if (!question) return paragraph;
    if (introGivesAnswerAway(paragraph, question)) return '';
    const onScreen = openGuard?.questionOnScreen ?? null;
    if (!onScreen) return paragraph;
    // The new practice question was not on screen when the learner wrote their message,
    // so only pre-existing open checks in alsoOnScreen apply learnerText verdict matching.
    const newOnly: QuestionOnScreen = { ...onScreen, alsoOnScreen: [] };
    const newFilter = createOpenQuestionFilter({
      questionOnScreen: newOnly,
      learnerText: '',
      wasOpenedThisTurn: true,
    });
    let cleaned = (newFilter.write(paragraph) + newFilter.finish()).trim();
    if (cleaned && onScreen.alsoOnScreen.length > 0) {
      const [firstOther, ...restOthers] = onScreen.alsoOnScreen;
      const otherFilter = createOpenQuestionFilter({
        questionOnScreen: { ...firstOther, alsoOnScreen: restOthers },
        learnerText: openGuard?.learnerText ?? '',
        wasOpenedThisTurn: true,
      });
      cleaned = (otherFilter.write(cleaned) + otherFilter.finish()).trim();
    }
    return cleaned;
  };

  /** Held text without the paragraphs that give the answer away. */
  const release = (): string => {
    const text = held;
    held = '';
    if (!question || !text.trim()) {
      hasShown ||= text.trim().length > 0;
      return text;
    }
    const paragraphs = text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    const cleaned = paragraphs.map(sanitizeParagraph);
    const safe = cleaned.filter((p) => p.length > 0);
    // The words right before the question are its introduction, so they are put in plain words.
    if (cleaned.at(-1) === '' && !hasShown) safe.push(PLAIN_PRACTICE_INTRO);
    hasShown ||= safe.length > 0;
    return safe.join('\n\n');
  };

  return {
    get isHolding() {
      return isHolding;
    },
    hold(text: string) {
      held += text;
    },
    endPart() {
      if (held.trim()) held = `${held.trimEnd()}\n\n`;
    },
    /** The question is on the page. Returns the text that may be shown before it. */
    opened(
      opened: PracticeQuestion,
      isTextOnScreen: boolean,
      guard?: { questionOnScreen: QuestionOnScreen | null; learnerText: string }
    ): string {
      question = opened;
      if (guard) openGuard = guard;
      hasShown ||= isTextOnScreen;
      isHolding = true;
      return release();
    },
    /** The reply is over. Returns the text that is still to be shown. */
    finish(): string {
      isHolding = false;
      return release().trimEnd();
    },
  };
}
