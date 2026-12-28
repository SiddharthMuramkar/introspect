import { z } from 'zod';
import { LabActionError, type LabForm } from '../../shared/form';
import { cleanTurnsDraft, findNextReply, listOnScreen } from './evaluate';
import type { TurnsLab } from './schema';
import type { TurnsAction, TurnsDraft, TurnsScreen } from './types';
export const turnsForm: LabForm<TurnsLab, TurnsScreen, TurnsDraft, TurnsAction> = {
  form: 'turns',
  actionSchema: z.object({ type: z.literal('send') }).strict() as z.ZodType<TurnsAction>,
  open: (lab) => ({ screen: { goal: lab.goal, intro: lab.intro, choicesLabel: lab.choices_label, messages: lab.messages, reply: null, cards: [], cardsFollow: [], cardsReplyId: null, pathEnded: false, chosenLabels: [], endedPaths: [], allPathsTaken: false, sentCount: 0, resendNote: null }, draft: { cardId: null } }),
  cleanDraft: cleanTurnsDraft,
  act({ lab, screen, draft }) {
    if (screen.reply && !draft.cardId) throw new LabActionError('Choose a result first.');
    const messages = listOnScreen(screen, draft);
    const reply = findNextReply(lab, screen, draft.cardId);
    const first = lab.replies.find((r) => r.id === lab.first_reply)!;
    const from = reply.results ? reply : first;
    const base = reply.results ? messages : lab.messages;
    const ended = reply.results ? screen.endedPaths : [...new Set([...screen.endedPaths, reply.id])];
    const all = ended.length === lab.replies.filter((r) => !r.results).length;
    return { screen: { ...screen, messages, reply: { code: reply.code, note: all ? lab.all_paths_note : (reply.note ?? null) }, cards: from.results!.map((r) => ({ id: r.id, label: r.label, message: r.message })), cardsFollow: [...base, { name: from.name_in_list!, code: from.code }], cardsReplyId: from.id, pathEnded: !reply.results, endedPaths: ended, allPathsTaken: all, sentCount: messages.length, resendNote: screen.reply ? lab.resend_note : null }, draft: { cardId: null }, completed: all };
  },
  tutorSummary: ({ screen }) => ({ sent: screen.sentCount }),
  dryRun(_lab, play) { const p = play(); p.act({ type: 'send' }); return { played: ['first'], problems: [] }; },
};
