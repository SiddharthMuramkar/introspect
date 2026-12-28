'use client';

import { useRef } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { cleanTurnsDraft, listOnScreen } from '@/lib/labs/request-lab/turns/evaluate';
import type { TurnsAction, TurnsDraft, TurnsScreen } from '@/lib/labs/request-lab/turns/types';
import { revealElements } from '@/lib/tutor/scroll-helpers';
import { ClaudeRepliesBox, ProgramSendsBox, type CodePart } from './boxes';
import { ControlGroup, OptionCards, firstFocusableInput } from './controls';
import {
  ASK_ABOUT_REPLY,
  AskAboutButton,
  GoalLine,
  LabActions,
  LabFrame,
  PlainLine,
  SmallLine,
} from './LabFrame';
import { useLab } from './use-lab';

function formatMessageCount(count: number): string {
  return `${count} ${count === 1 ? 'message' : 'messages'} sent`;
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
        reveal: [sendButtonRef.current, replyBoxRef.current, replyNoteRef.current, cardsRef.current],
        focus: firstFocusableInput(cardsRef.current),
        announce: next.screen.reply?.note
          ? `New reply from Claude. ${next.screen.reply.note}`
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
    code: message.code,
  }));

  const canSend = screen.reply === null || draft.cardId !== null;
  const sentCountText = formatMessageCount(screen.sentCount);
  const sentLine =
    screen.pathEnded && draft.cardId !== null
      ? `List rewound to ${messages.length} messages. Click Send to Claude to try this branch.`
      : screen.resendNote
        ? `${sentCountText}. ${screen.resendNote}`
        : sentCountText;
  const choicesLabel = screen.pathEnded
    ? screen.allPathsTaken
      ? 'Try either result from the first step again'
      : 'Try the other result from the first step'
    : screen.choicesLabel;

  return (
    <LabFrame lab={lab} testId="request-lab-widget">
      <GoalLine text={screen.goal} />
      <div className="space-y-2.5">
        <PlainLine text={screen.intro} />
        <ProgramSendsBox parts={parts} followNewest boxRef={programSendsRef} />
      </div>
      <div className="space-y-2">
        <LabActions
          lab={lab}
          label="Send to Claude"
          busyLabel="Sending…"
          actionType="send"
          canAct={canSend}
          actionRef={sendButtonRef}
        />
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
          <AskAboutButton lab={lab} prompt={ASK_ABOUT_REPLY} />
        </div>
      )}
      {screen.cards.length > 0 && (
        <div ref={cardsRef}>
          <ControlGroup label={choicesLabel} bare>
            <OptionCards
              options={screen.cards}
              value={draft.cardId}
              disabled={lab.busy}
              onChange={(cardId) => {
                lab.setDraft({ cardId });
                if (typeof window !== 'undefined') {
                  window.requestAnimationFrame(() => {
                    revealElements([cardsRef.current]);
                  });
                }
              }}
            />
          </ControlGroup>
        </div>
      )}
    </LabFrame>
  );
}
