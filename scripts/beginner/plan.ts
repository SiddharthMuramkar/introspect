import { cases } from './cases';
import type { RunPart } from './run-files';

export interface PlannedItem {
  itemId: string;
  part: RunPart;
  caseId: string;
  turn: number;
  learnerText: string;
}

/** Messages that one test Learner sends on one Step, in order. */
export interface PlannedVisit {
  lessonId: string;
  step: number;
  items: PlannedItem[];
}

function questionById(id: string) {
  const question = cases.questions.find(q => q.id === id);
  if (!question) throw new Error(`Unknown question ${id}`);
  return question;
}

/** The 100 questions, the ten two-message conversations and the twelve new views: 132 replies. */
export function planVisits(only?: readonly string[]): PlannedVisit[] {
  const visits: PlannedVisit[] = [
    ...cases.questions.map(q => ({
      lessonId: q.lessonId,
      step: q.step,
      items: [{ itemId: q.id, part: 'question' as const, caseId: q.id, turn: 1, learnerText: q.question }],
    })),
    ...cases.followups.map(f => {
      const q = questionById(f.after);
      const item = (turn: number, learnerText: string) =>
        ({ itemId: `followup-${q.id}-${turn}`, part: 'conversation' as const, caseId: q.id, turn, learnerText });
      return { lessonId: q.lessonId, step: q.step, items: [item(1, q.question), item(2, f.question)] };
    }),
    ...cases.views.map(id => {
      const q = questionById(id);
      return {
        lessonId: q.lessonId,
        step: q.step,
        items: [{ itemId: `view-${id}`, part: 'new_view' as const, caseId: id, turn: 1, learnerText: 'Show me another way' }],
      };
    }),
  ];
  if (!only) return visits;
  const picked = visits.filter(v => v.items.some(i => only.includes(i.itemId)));
  const known = new Set(picked.flatMap(v => v.items.map(i => i.itemId)));
  const unknown = only.filter(id => !known.has(id));
  if (unknown.length) throw new Error(`Unknown item: ${unknown.join(', ')}`);
  return picked;
}
