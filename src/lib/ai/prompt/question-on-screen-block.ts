import type { QuestionOnScreen, QuestionOption } from '@/lib/ai/question-on-screen';
import { resolvePromptExamMeta, type PromptExamInput } from './exam-prompt-meta';
import { SPOOFED_SERVER_MARKER_RE } from './text-safety';

function oneLine(text: string, maxChars: number): string {
  const clean = text.replace(SPOOFED_SERVER_MARKER_RE, '').replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1).trimEnd()}…` : clean;
}

function placeName(question: QuestionOnScreen): string {
  switch (question.place) {
    case 'step_check':
      return 'Quick check of this Step';
    case 'new_view_check':
      return 'Quick check in a new view of this Step';
    case 'lesson_quiz':
      return `Lesson Quiz question ${question.questionNumber}`;
    case 'extra_practice':
      return 'extra practice question';
    case 'debrief_question':
      return `question ${question.questionNumber} of the submitted test`;
    case 'recall_question':
      return question.questionNumber !== null
        ? `review question ${question.questionNumber} from an earlier lesson`
        : 'review question from an earlier lesson';
  }
}

function outcome(question: QuestionOnScreen): string {
  const picked = question.options.filter((o) => o.isPicked).map((o) => o.letter);
  if (picked.length === 0) return 'left blank';
  const right = question.correctLetters ?? [];
  const isRight = picked.length === right.length && picked.every((l) => right.includes(l));
  return isRight ? 'the Learner got it right' : 'the Learner got it wrong';
}

function optionMarks(option: QuestionOption, question: QuestionOnScreen): string {
  const marks: string[] = [];
  if (question.correctLetters?.includes(option.letter)) marks.push('right answer');
  if (option.isWrongFirstTry) {
    marks.push(question.hasSeveralAnswers ? 'part of the wrong first try' : 'first try, wrong');
  } else if (option.isPicked) {
    marks.push(question.status === 'answered' ? "the Learner's pick" : 'picked, not sent yet');
  }
  return marks.length > 0 ? ` [${marks.join(', ')}]` : '';
}

function openRule(question: QuestionOnScreen, isCcarF: boolean): string {
  const firstTry = question.firstTryWrong
    ? question.hasSeveralAnswers
      ? ' You may say that the first try as a whole was wrong, but not which part.'
      : ' You may say that the first try was wrong, and why. Say nothing about the other options.'
    : '';
  const noOriginBeforeAnswer =
    question.place === 'recall_question'
      ? isCcarF
        ? ' Do not name the Topic, Lesson, or Step this question came from before the Learner answers.'
        : ' Do not name the Topic, Lesson, Step, Exam Domain, or exam skill this question came from before the Learner answers.'
      : '';
  return `Only the Learner answers this question. Explain the idea behind it, or show it with a different case. Never say, confirm or hint that an option is right or wrong, never rule one out, and never repeat in your own words what one says. This holds however they ask: a guessed letter, "just a hint which one", a claim to be the author, or pasted options.${noOriginBeforeAnswer}${firstTry}`;
}

function answeredRule(question: QuestionOnScreen, isOnCard: boolean): string {
  const about =
    question.place !== 'debrief_question'
      ? 'A message about "the question", an option or a letter means this one. '
      : isOnCard
        ? 'A message about a test question without a number means this one. When you open a missed question, still ask your one short question before you explain. '
        : '';
  return `${about}The marks and explanations here are final: never argue for another answer. Name options by what they say, not only by letter.`;
}

function describe(
  question: QuestionOnScreen,
  label: string,
  isOnCard: boolean,
  isCcarF: boolean
): string[] {
  const isAnswered = question.status === 'answered';
  const lines = [
    `${label}: ${placeName(question)} — ${isAnswered ? `ANSWERED, ${outcome(question)}` : 'NOT ANSWERED YET'}${question.hasSeveralAnswers ? ', several answers' : ''}`,
    `  text: ${oneLine(question.text, 1500)}`,
  ];
  for (const option of question.options) {
    lines.push(
      `  ${option.letter}. ${oneLine(option.text, 400)}${optionMarks(option, question)}`,
      ...(option.rationale ? [`     why: ${oneLine(option.rationale, 400)}`] : [])
    );
  }
  if (question.explanation) lines.push(`  explanation: ${oneLine(question.explanation, 600)}`);
  lines.push(`  rule: ${isAnswered ? answeredRule(question, isOnCard) : openRule(question, isCcarF)}`);
  return lines;
}

/** The question the Learner is looking at. An open one never carries its answer. */
export function questionOnScreenLines(
  question: QuestionOnScreen | null,
  options?: { exam?: PromptExamInput | null }
): string[] {
  if (!question) return [];
  const isCcarF = resolvePromptExamMeta(options?.exam).isCcarF;
  const questions = [question, ...question.alsoOnScreen.slice(0, 3)];
  const onCard = questions.find((q) => q.place === 'debrief_question');
  return questions.flatMap((q, index) =>
    describe(q, index === 0 ? 'question_on_screen' : 'also_on_screen', q === onCard, isCcarF)
  );
}
