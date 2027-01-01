'use client';

import { useRef } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { cleanTurnsDraft, listOnScreen } from '@/lib/labs/request-lab/turns/evaluate';
import type { TurnsAction, TurnsDraft, TurnsScreen } from '@/lib/labs/request-lab/turns/types';
import { revealElements } from '@/lib/tutor/scroll-helpers';
import type { WidgetRoleKey } from '../shared';
import { ClaudeRepliesBox, ProgramSendsBox, type CodePart } from './boxes';
import { ControlGroup, OptionCards, firstFocusableInput } from './controls';
import {
  ASK_ABOUT_REPLY,
  GoalLine,
  LabActions,
  LabFrame,
  PlainLine,
  SmallLine,
  plainLabText,
} from './LabFrame';
import { useLab } from './use-lab';

function formatMessageCount(count: number): string {
  return `${count} ${count === 1 ? 'message' : 'messages'} sent`;
}

function turnMessageRoleDot(name: string, code: string): WidgetRoleKey {
  if (/"type"\s*:\s*"tool_result"/.test(code) || /tool result/i.test(name)) return 'tool';
  if (/"role"\s*:\s*"assistant"/.test(code) || /claude|assistant/i.test(name)) return 'agent';
  if (/rule|system|policy/i.test(name)) return 'policy';
  return 'user';
}

/** The "turns" form on screen (#160). Built from `useLab`, `LabFrame`, `boxes` and `controls`. */
export function TurnsView({ context }: { context: ComponentContext }) {
  const programSendsRef = useRef<HTMLDivElement | null>(null);
  const sendButtonRef = useRef<HTMLButtonElement | null>(null);
  const replyBoxRef = useRef<HTMLDivElement | null>(null);
  const replyNoteRef = useRef<HTMLDivElement | null>(null);
  const cardsRef = useRef<HTMLDivElement | null>(null);

  const lab = useLab<TurnsScreen, TurnsDraft, TurnsAction>(context, {
    kind: 'request_lab',
    cleanDraft: cleanTurnsDraft,
    afterAction: (action, next) => {
      if (action.type === 'reset') {
        return {
          reveal: [programSendsRef.current, sendButtonRef.current],
          focus: sendButtonRef.current,
          announce: 'Started again.',
        };
      }
      return {
        reveal: [
          replyBoxRef.current,
          replyNoteRef.current,
          cardsRef.current,
          sendButtonRef.current,
        ],
        focus: firstFocusableInput(cardsRef.current) ?? sendButtonRef.current,
        announce: next.screen.reply?.note
          ? `New reply from Claude. ${plainLabText(next.screen.reply.note)}`
          : `New reply from Claude. ${formatMessageCount(next.screen.sentCount)}.`,
      };
    },
  });

  if (!lab) return null;

  const { screen, draft } = lab;
  const messages = listOnScreen(screen, draft);
  const parts: CodePart[] = messages.map((message, index) => ({
    id:
      draft.cardId !== null && index === messages.length - 1
        ? `msg_${index + 1}_${draft.cardId}`
        : `msg_${index + 1}`,
    name: message.name,
    roleDot: turnMessageRoleDot(message.name, message.code),
    code: message.code,
  }));

  const canSend = screen.reply === null || draft.cardId !== null;
  const sentCountText = formatMessageCount(screen.sentCount);
  const sentLine = screen.resendNote ? `${sentCountText}. ${screen.resendNote}` : sentCountText;
  const choicesLabel = screen.choicesLabel;

  return (
    <LabFrame lab={lab} testId="request-lab-widget">
      <GoalLine text={screen.goal} />
      <div className="space-y-3">
        <PlainLine text={screen.intro} />
        <ProgramSendsBox parts={parts} followNewest boxRef={programSendsRef} />
        {screen.sentCount > 0 && <SmallLine testId="lab-sent-line">{sentLine}</SmallLine>}
      </div>
      {screen.reply !== null && (
        <div className="space-y-3">
          <ClaudeRepliesBox key={lab.actionCount} code={screen.reply.code} boxRef={replyBoxRef} />
          {screen.reply.note && (
            <div ref={replyNoteRef}>
              <PlainLine text={screen.reply.note} />
            </div>
          )}
        </div>
      )}
      {screen.cards.length > 0 && (
        <div
          ref={cardsRef}
          className="rounded-xl border border-line bg-surface px-3.5 py-2.5 shadow-[var(--shadow-card)] forced-colors:border-[ButtonBorder]"
        >
          <ControlGroup label={choicesLabel} bare>
            <OptionCards
              options={screen.cards}
              value={draft.cardId}
              disabled={lab.busy}
              onChange={(cardId) => {
                lab.setDraft({ cardId });
                if (typeof window !== 'undefined') {
                  window.requestAnimationFrame(() => {
                    revealElements([cardsRef.current, sendButtonRef.current]);
                  });
                }
              }}
            />
          </ControlGroup>
        </div>
      )}
      <LabActions
        lab={lab}
        label="Send to Claude"
        busyLabel="Sending…"
        actionType="send"
        canAct={canSend}
        actionRef={sendButtonRef}
        askPrompt={screen.reply ? ASK_ABOUT_REPLY : undefined}
      />
    </LabFrame>
  );
}
