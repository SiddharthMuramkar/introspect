import { listOnScreen } from './evaluate';
import type { TurnsDraft, TurnsScreen } from './types';

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
const MAX_TUTOR_SUMMARY_CHARS = 3_200;
const MIN_KEPT_MESSAGE_CHARS = 40;

type SummaryMessage = {
  name: string;
  message: string;
};

type SummaryReply = {
  message: string;
  note?: string;
};

type TurnsTutorSummary = {
  goal: string;
  tools: string;
  sentCount: number;
  readyToSend?: SummaryMessage[];
  sentMessages?: SummaryMessage[];
  replyOnScreen: SummaryReply | null;
  openPath: string[];
  pathStatus: string;
  availableChoices: string[];
  selectedChoice: string | null;
  nextSendCount?: number;
  pathsFinishedCount: number;
  allPathsTaken: boolean;
};

function compactJson(code: string): string {
  try {
    return JSON.stringify(JSON.parse(code));
  } catch {
    return code.trim();
  }
}

function describePathStatus(screen: TurnsScreen): string {
  if (screen.sentCount === 0) return 'Not sent yet';
  if (!screen.pathEnded) return 'Waiting for tool result';
  return screen.allPathsTaken ? 'All paths taken' : 'Path ended; another path is still open';
}

function serializedLength(summary: TurnsTutorSummary, completed: boolean): number {
  return JSON.stringify({ ...summary, completed }).length;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, Math.max(0, maxChars));
  return `${text.slice(0, maxChars - 3)}...`;
}

function shrinkField(
  summary: TurnsTutorSummary,
  completed: boolean,
  get: () => string,
  set: (next: string) => void
): void {
  while (serializedLength(summary, completed) > MAX_TUTOR_SUMMARY_CHARS) {
    const current = get();
    if (current.length === 0) break;
    const excess = serializedLength(summary, completed) - MAX_TUTOR_SUMMARY_CHARS;
    const target = Math.max(0, current.length - excess);
    set(truncateText(current, target));
  }
}

function trimMessageList(
  summary: TurnsTutorSummary,
  list: SummaryMessage[],
  completed: boolean
): void {
  while (list.length > 1 && serializedLength(summary, completed) > MAX_TUTOR_SUMMARY_CHARS) {
    list.shift();
  }
  if (list.length === 1 && serializedLength(summary, completed) > MAX_TUTOR_SUMMARY_CHARS) {
    const newest = list[0];
    const excess = serializedLength(summary, completed) - MAX_TUTOR_SUMMARY_CHARS;
    if (newest.message.length - excess >= MIN_KEPT_MESSAGE_CHARS) {
      shrinkField(
        summary,
        completed,
        () => newest.message,
        (next) => {
          newest.message = next;
        }
      );
    } else {
      list.shift();
    }
  }
}

function enforceBudget(summary: TurnsTutorSummary, completed: boolean): void {
  if (serializedLength(summary, completed) <= MAX_TUTOR_SUMMARY_CHARS) return;

  if (summary.sentMessages) {
    trimMessageList(summary, summary.sentMessages, completed);
  }
  if (summary.readyToSend) {
    trimMessageList(summary, summary.readyToSend, completed);
  }

  if (summary.replyOnScreen) {
    const reply = summary.replyOnScreen;
    shrinkField(
      summary,
      completed,
      () => reply.message,
      (next) => {
        reply.message = next;
      }
    );
    if (typeof reply.note === 'string') {
      shrinkField(
        summary,
        completed,
        () => reply.note ?? '',
        (next) => {
          reply.note = next;
        }
      );
    }
  }

  shrinkField(
    summary,
    completed,
    () => summary.tools,
    (next) => {
      summary.tools = next;
    }
  );
  shrinkField(
    summary,
    completed,
    () => summary.goal,
    (next) => {
      summary.goal = next;
    }
  );

  while (
    summary.openPath.length > 0 &&
    serializedLength(summary, completed) > MAX_TUTOR_SUMMARY_CHARS
  ) {
    summary.openPath.shift();
  }
  for (let i = 0; i < summary.availableChoices.length; i += 1) {
    shrinkField(
      summary,
      completed,
      () => summary.availableChoices[i],
      (next) => {
        summary.availableChoices[i] = next;
      }
    );
  }
  if (typeof summary.selectedChoice === 'string') {
    shrinkField(
      summary,
      completed,
      () => summary.selectedChoice ?? '',
      (next) => {
        summary.selectedChoice = next;
      }
    );
  }
}

export function summarizeTurnsForTutor(params: {
  screen: TurnsScreen;
  draft: TurnsDraft;
  completed: boolean;
}): Record<string, unknown> {
  const { screen, draft, completed } = params;
  const formattedMessages: SummaryMessage[] = screen.messages.map((message) => ({
    name: message.name,
    message: compactJson(message.code),
  }));

  const selectedCard =
    typeof draft.cardId === 'string'
      ? (screen.cards.find((card) => card.id === draft.cardId) ?? null)
      : null;

  const summary: TurnsTutorSummary = {
    goal: screen.goal,
    tools: screen.intro,
    sentCount: screen.sentCount,
    ...(screen.sentCount === 0
      ? { readyToSend: formattedMessages }
      : { sentMessages: formattedMessages }),
    replyOnScreen: screen.reply
      ? {
          message: compactJson(screen.reply.code),
          ...(screen.reply.note ? { note: screen.reply.note } : {}),
        }
      : null,
    openPath: [...screen.chosenLabels],
    pathStatus: describePathStatus(screen),
    availableChoices: screen.cards.map((card) => card.label),
    selectedChoice: selectedCard ? selectedCard.label : null,
    ...(selectedCard ? { nextSendCount: listOnScreen(screen, draft).length } : {}),
    pathsFinishedCount: screen.endedPaths.length,
    allPathsTaken: screen.allPathsTaken,
  };

  enforceBudget(summary, completed);
  return summary;
}
