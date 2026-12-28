import type { BuildDraft, BuildScreen } from './types';

const MAX_TUTOR_SUMMARY_CHARS = 3200;

type SummaryMessage = { name: string; code?: string };

type SummaryLastResult =
  | 'Nothing sent yet.'
  | {
      outcome: string;
      sentPieces: string[];
      content: string;
      why?: string;
    };

type BuildTutorSummary = {
  goal: string;
  round: number;
  messagesInList: SummaryMessage[];
  availablePieces: string[];
  nextMessagePieces: string[];
  lastResult: SummaryLastResult;
};

type TextSlot = {
  get(): string;
  set(value: string): void;
};

function outcomeLabel(type: NonNullable<BuildScreen['answer']>['type']): string {
  switch (type) {
    case 'error':
      return 'The API refused';
    case 'reply':
      return 'Claude replied';
    case 'next_round':
      return 'Claude replied and started the next round';
    case 'done':
      return 'Claude gave the final reply';
  }
}

function jsonInnerLength(text: string): number {
  return JSON.stringify(text).length - 2;
}

/** Cuts `text` with `'…'` so its JSON-encoded inner length is at most `maxJsonChars`. */
function truncateToJsonBudget(text: string, maxJsonChars: number): string {
  if (jsonInnerLength(text) <= maxJsonChars) return text;
  if (maxJsonChars <= 0) return '';
  if (maxJsonChars === 1) return '…';

  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${chars.slice(0, mid).join('')}…`;
    if (jsonInnerLength(candidate) <= maxJsonChars) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return `${chars.slice(0, low).join('')}…`;
}

function truncateSlotsProportionally(
  slots: readonly TextSlot[],
  measure: () => number,
  limit: number
): void {
  for (let pass = 0; pass < 4; pass += 1) {
    const excess = measure() - limit;
    if (excess <= 0) return;

    const lengths = slots.map((slot) => jsonInnerLength(slot.get()));
    const total = lengths.reduce((sum, n) => sum + n, 0);
    if (total === 0) return;

    const targetTotal = Math.max(0, total - excess);
    let changed = false;
    for (let i = 0; i < slots.length; i += 1) {
      if (lengths[i] === 0) continue;
      const budget = Math.floor((lengths[i] / total) * targetTotal);
      const current = slots[i].get();
      const next = truncateToJsonBudget(current, budget);
      if (next !== current) {
        slots[i].set(next);
        changed = true;
      }
    }
    if (!changed) return;
  }
}

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeBuildForTutor(params: {
  screen: BuildScreen;
  draft: BuildDraft;
  completed: boolean;
}): Record<string, unknown> {
  const { screen, draft, completed } = params;
  const labelById = new Map(screen.pieces.map((p) => [p.id, p.label]));
  const seen = new Set<string>();
  const nextMessagePieces: string[] = [];
  if (Array.isArray(draft?.pieces)) {
    for (const id of draft.pieces) {
      if (seen.has(id)) continue;
      const label = labelById.get(id);
      if (label === undefined) continue;
      seen.add(id);
      nextMessagePieces.push(label);
    }
  }

  const summary: BuildTutorSummary = {
    goal: screen.goal,
    round: screen.round + 1,
    messagesInList: screen.messages.map((m) => ({ name: m.name, code: m.code })),
    availablePieces: screen.pieces.map((p) => p.label),
    nextMessagePieces,
    lastResult:
      screen.answer === null
        ? 'Nothing sent yet.'
        : {
            outcome: outcomeLabel(screen.answer.type),
            sentPieces: [...screen.answer.sentLabels],
            content: screen.answer.code,
            ...(screen.answer.why ? { why: screen.answer.why } : {}),
          },
  };

  const measure = () => JSON.stringify({ ...summary, completed }).length;
  if (measure() <= MAX_TUTOR_SUMMARY_CHARS) return summary;

  // Step 1: keep only the last 2 messages' code in messagesInList; earlier ones become `{ name }`.
  const keepCodeFrom = Math.max(0, summary.messagesInList.length - 2);
  summary.messagesInList = summary.messagesInList.map((m, index) =>
    index < keepCodeFrom ? { name: m.name } : m
  );
  if (measure() <= MAX_TUTOR_SUMMARY_CHARS) return summary;

  // Step 2: truncate remaining `code` / `content` fields proportionally with `'…'`.
  const codeSlots: TextSlot[] = [];
  for (const message of summary.messagesInList) {
    if (typeof message.code === 'string') {
      codeSlots.push({
        get: () => message.code ?? '',
        set: (value) => {
          message.code = value;
        },
      });
    }
  }
  if (typeof summary.lastResult !== 'string') {
    const result = summary.lastResult;
    codeSlots.push({
      get: () => result.content,
      set: (value) => {
        result.content = value;
      },
    });
  }
  truncateSlotsProportionally(codeSlots, measure, MAX_TUTOR_SUMMARY_CHARS);
  if (measure() <= MAX_TUTOR_SUMMARY_CHARS) return summary;

  // Step 3 (extreme fallback): strip remaining message code keys, then trim metadata if still over.
  summary.messagesInList = summary.messagesInList.map((m) => ({ name: m.name }));
  if (measure() <= MAX_TUTOR_SUMMARY_CHARS) return summary;

  const metaSlots: TextSlot[] = [
    {
      get: () => summary.goal,
      set: (value) => {
        summary.goal = value;
      },
    },
    ...summary.messagesInList.map((message) => ({
      get: () => message.name,
      set: (value: string) => {
        message.name = value;
      },
    })),
    ...summary.availablePieces.map((_, index) => ({
      get: () => summary.availablePieces[index],
      set: (value: string) => {
        summary.availablePieces[index] = value;
      },
    })),
    ...summary.nextMessagePieces.map((_, index) => ({
      get: () => summary.nextMessagePieces[index],
      set: (value: string) => {
        summary.nextMessagePieces[index] = value;
      },
    })),
  ];
  if (typeof summary.lastResult !== 'string') {
    const result = summary.lastResult;
    for (let i = 0; i < result.sentPieces.length; i += 1) {
      metaSlots.push({
        get: () => result.sentPieces[i],
        set: (value) => {
          result.sentPieces[i] = value;
        },
      });
    }
    if (typeof result.why === 'string') {
      metaSlots.push({
        get: () => result.why ?? '',
        set: (value) => {
          result.why = value;
        },
      });
    }
  }
  truncateSlotsProportionally(metaSlots, measure, MAX_TUTOR_SUMMARY_CHARS);
  while (measure() > MAX_TUTOR_SUMMARY_CHARS && summary.messagesInList.length > 0) {
    summary.messagesInList.shift();
  }

  return summary;
}
