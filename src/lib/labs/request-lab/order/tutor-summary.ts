import { cleanOrderDraft, partsOnScreen } from './evaluate';
import type { OrderDraft, OrderScreen } from './types';

const MAX_SUMMARY_CHARS = 3100;

interface SummaryPart {
  name: string;
  text?: string;
  movable: boolean;
  cache?: 'Read from cache' | 'Read again';
}

interface OrderTutorSummary extends Record<string, unknown> {
  goal: string;
  parts: SummaryPart[];
  status: string;
  sent?: string;
  reply?: string;
  why?: string;
  closing?: string;
}

function jsonLength(value: unknown): number {
  return JSON.stringify(value).length;
}

function truncateText(value: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (value.length <= maxLen) return value;
  return maxLen === 1 ? '…' : `${value.slice(0, maxLen - 1)}…`;
}

function fitStringField(
  summary: OrderTutorSummary,
  key: 'reply' | 'why' | 'closing' | 'goal' | 'sent',
  minKeep: number
): boolean {
  const current = summary[key];
  if (typeof current !== 'string') return false;

  let lo = 0;
  let hi = current.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    summary[key] = truncateText(current, mid);
    if (jsonLength(summary) <= MAX_SUMMARY_CHARS) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  if (lo >= minKeep) {
    summary[key] = truncateText(current, lo);
    return true;
  }

  summary[key] = current;
  return false;
}

function describeStatus(sends: OrderScreen['sends'], moved: boolean): string {
  if (moved) {
    return 'A part was moved since the last send; the first request is back and the cache is empty.';
  }
  if (sends === 0) {
    return 'Not sent yet; ready to send the first request.';
  }
  if (sends === 1) {
    return 'First request sent; ready to send the second request.';
  }
  return 'Both requests sent; move a part or reset to try another order.';
}

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeOrderForTutor({
  screen,
  draft,
}: {
  screen: OrderScreen;
  draft: OrderDraft;
  completed: boolean;
}): Record<string, unknown> {
  const cleaned = cleanOrderDraft(screen, draft);
  const visibleParts = partsOnScreen(screen, cleaned);

  const summary: OrderTutorSummary = {
    goal: screen.goal,
    parts: visibleParts.map((part) => ({
      name: part.name,
      text: part.code,
      movable: !part.fixed,
      ...(part.tag
        ? { cache: part.tag === 'cache' ? 'Read from cache' : 'Read again' }
        : {}),
    })),
    status: describeStatus(screen.sends, cleaned.moved),
  };

  if (!cleaned.moved && screen.reply) {
    if (screen.sentLine !== null) {
      summary.sent = screen.sentLine;
    }
    summary.reply = screen.reply.code;
    summary.why = screen.reply.why;
    if (screen.reply.closing !== null) {
      summary.closing = screen.reply.closing;
    }
  }

  if (jsonLength(summary) <= MAX_SUMMARY_CHARS) {
    return summary;
  }

  if (summary.reply !== undefined) {
    if (fitStringField(summary, 'reply', 40)) return summary;
    delete summary.reply;
    if (jsonLength(summary) <= MAX_SUMMARY_CHARS) return summary;
  }

  summary.parts = summary.parts.map((part) => ({
    name: part.name,
    movable: part.movable,
    ...(part.cache ? { cache: part.cache } : {}),
  }));
  if (jsonLength(summary) <= MAX_SUMMARY_CHARS) return summary;

  for (const key of ['why', 'closing', 'goal', 'sent'] as const) {
    if (summary[key] === undefined) continue;
    if (fitStringField(summary, key, 20)) return summary;
    summary[key] = truncateText(summary[key], 240);
    if (jsonLength(summary) <= MAX_SUMMARY_CHARS) return summary;
  }

  summary.parts = summary.parts.map((part) => ({
    ...part,
    name: truncateText(part.name, 80),
  }));
  if (jsonLength(summary) <= MAX_SUMMARY_CHARS) return summary;

  for (const key of ['sent', 'closing', 'why'] as const) {
    if (summary[key] === undefined) continue;
    if (fitStringField(summary, key, 1)) return summary;
    delete summary[key];
    if (jsonLength(summary) <= MAX_SUMMARY_CHARS) return summary;
  }

  if (fitStringField(summary, 'goal', 1)) return summary;
  summary.goal = truncateText(summary.goal, 80);
  while (summary.parts.length > 0 && jsonLength(summary) > MAX_SUMMARY_CHARS) {
    summary.parts.pop();
  }

  return summary;
}
