import type { ChangeAFactDraft, ChangeAFactScreen } from './types';

const MAX_TUTOR_SUMMARY_CHARS = 3150;

function answerLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function describeStage(screen: ChangeAFactScreen): string {
  switch (screen.phase) {
    case 'find':
      return 'Find the deciding sentence';
    case 'switch':
      return `Round ${(screen.round ?? 0) + 1}: change one fact`;
    case 'trick':
      return `Round ${(screen.round ?? 0) + 1}: pick the best answer`;
    case 'free':
      return 'All rounds finished; free exploration';
  }
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 1) return text.slice(0, Math.max(0, maxLen));
  return `${text.slice(0, maxLen - 1)}…`;
}

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeChangeAFactForTutor(params: {
  screen: ChangeAFactScreen;
  draft: ChangeAFactDraft;
  completed: boolean;
}): Record<string, unknown> {
  const { screen, draft, completed } = params;
  void draft;
  void completed;

  const answerLetterById = new Map<string, string>();
  const answerLabelById = new Map<string, string>();
  const answers = screen.answers.map((answer, index) => {
    const letter = answerLetter(index);
    const label = `${letter}: ${answer.text}`;
    answerLetterById.set(answer.id, letter);
    answerLabelById.set(answer.id, label);
    return label;
  });

  const currentCase = screen.sentences.map((sentence) => {
    const fact =
      screen.facts !== null && Object.hasOwn(screen.facts, sentence.id)
        ? screen.facts[sentence.id]
        : undefined;
    if (!fact) return sentence.text;
    return fact.state === 'other' ? fact.other : fact.start;
  });

  const switchableFacts =
    screen.facts !== null
      ? screen.sentences.flatMap((sentence) => {
          if (!screen.facts || !Object.hasOwn(screen.facts, sentence.id)) return [];
          const fact = screen.facts[sentence.id];
          return [
            {
              current: fact.state === 'other' ? fact.other : fact.start,
              alternative: fact.state === 'other' ? fact.start : fact.other,
            },
          ];
        })
      : null;

  const markedBestAnswerLetter =
    screen.bestAnswerId !== null ? (answerLetterById.get(screen.bestAnswerId) ?? null) : null;

  const bestAnswerNow =
    screen.bestAnswerId !== null
      ? (answerLabelById.get(screen.bestAnswerId) ?? 'None')
      : 'Hidden until an answer is picked';

  const clickedSentence =
    screen.clickedSentenceId !== null
      ? (() => {
          const index = screen.sentences.findIndex((s) => s.id === screen.clickedSentenceId);
          return index >= 0 ? currentCase[index] : undefined;
        })()
      : undefined;

  const pickedAnswer =
    screen.pickedAnswerId !== null ? answerLabelById.get(screen.pickedAnswerId) : undefined;

  const lastReply =
    screen.reply !== null
      ? screen.reply.tone === 'neutral'
        ? { text: screen.reply.text }
        : {
            outcome: screen.reply.tone === 'right' ? 'Correct' : 'Not quite',
            text: screen.reply.text,
          }
      : undefined;

  const whenEachAnswerFits =
    screen.summary !== null
      ? screen.summary.flatMap((entry) => {
          const letter = answerLetterById.get(entry.answerId);
          return letter ? [`${letter}: ${entry.fits}`] : [];
        })
      : null;

  const tutorSpoilerGuard =
    screen.phase !== 'free' && !screen.solved
      ? 'Current round is unsolved: answer conceptual questions in general terms without quoting or singling out any sentence from currentCase or revealing which fact or letter solves the unsolved round.'
      : undefined;

  const result: Record<string, unknown> = {
    task: screen.task,
    stage: describeStage(screen),
    currentCase,
    ...(switchableFacts !== null ? { switchableFacts } : {}),
    answers,
    bestAnswerNow,
    ...(markedBestAnswerLetter !== null ? { markedBestAnswerLetter } : {}),
    ...(tutorSpoilerGuard !== undefined ? { tutorSpoilerGuard } : {}),
    ...(clickedSentence !== undefined ? { clickedSentence } : {}),
    ...(pickedAnswer !== undefined ? { pickedAnswer } : {}),
    ...(lastReply !== undefined ? { lastReply } : {}),
    ...(screen.solved ? { readyForNextQuestion: true } : {}),
    ...(whenEachAnswerFits !== null ? { whenEachAnswerFits } : {}),
  };

  if (
    JSON.stringify(result).length > MAX_TUTOR_SUMMARY_CHARS &&
    typeof result.tutorSpoilerGuard === 'string'
  ) {
    delete result.tutorSpoilerGuard;
  }

  if (
    JSON.stringify(result).length > MAX_TUTOR_SUMMARY_CHARS &&
    Array.isArray(result.whenEachAnswerFits)
  ) {
    const fits = [...(result.whenEachAnswerFits as string[])];
    while (
      fits.length > 0 &&
      JSON.stringify({ ...result, whenEachAnswerFits: fits }).length > MAX_TUTOR_SUMMARY_CHARS
    ) {
      fits.pop();
    }
    if (fits.length > 0) {
      result.whenEachAnswerFits = fits;
    } else {
      delete result.whenEachAnswerFits;
    }
  }

  if (
    JSON.stringify(result).length > MAX_TUTOR_SUMMARY_CHARS &&
    Array.isArray(result.switchableFacts)
  ) {
    const factList = [...(result.switchableFacts as Array<{ current: string; alternative: string }>)];
    while (
      factList.length > 0 &&
      JSON.stringify({ ...result, switchableFacts: factList }).length > MAX_TUTOR_SUMMARY_CHARS
    ) {
      factList.pop();
    }
    if (factList.length > 0) {
      result.switchableFacts = factList;
    } else {
      delete result.switchableFacts;
    }
  }

  if (JSON.stringify(result).length > MAX_TUTOR_SUMMARY_CHARS) {
    for (const cap of [240, 140, 80]) {
      if (JSON.stringify(result).length <= MAX_TUTOR_SUMMARY_CHARS) break;
      result.task = truncateText(String(result.task), cap);
      result.currentCase = currentCase.map((s) => truncateText(s, cap));
      result.answers = answers.map((a) => truncateText(a, cap));
      result.bestAnswerNow = truncateText(String(result.bestAnswerNow), cap);
      if (typeof result.clickedSentence === 'string') {
        result.clickedSentence = truncateText(result.clickedSentence, cap);
      }
      if (typeof result.pickedAnswer === 'string') {
        result.pickedAnswer = truncateText(result.pickedAnswer, cap);
      }
      if (result.lastReply && typeof result.lastReply === 'object') {
        const replyObj = result.lastReply as { outcome?: string; text: string };
        result.lastReply = {
          ...(replyObj.outcome ? { outcome: replyObj.outcome } : {}),
          text: truncateText(replyObj.text, cap),
        };
      }
    }
  }

  return result;
}
