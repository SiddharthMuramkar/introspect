'use client';
import { useRef } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { cleanTurnsDraft, listOnScreen } from '@/lib/labs/request-lab/turns/evaluate';
import type { TurnsAction, TurnsDraft, TurnsScreen } from '@/lib/labs/request-lab/turns/types';
import { ClaudeRepliesBox, ProgramSendsBox } from './boxes';
import { ControlGroup, OptionCards } from './controls';
import { ASK_ABOUT_REPLY, AskAboutButton, GoalLine, LabActions, LabFrame, PlainLine, SmallLine } from './LabFrame';
import { useLab } from './use-lab';
export function TurnsView({ context }: { context: ComponentContext }) {
  const button = useRef<HTMLButtonElement>(null);
  const reply = useRef<HTMLDivElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  const lab = useLab<TurnsScreen, TurnsDraft, TurnsAction>(context, {
    kind: 'request_lab', cleanDraft: cleanTurnsDraft,
    afterAction: (action, next) => action.type === 'reset'
      ? { focus: button.current, announce: 'Started again.' }
      : { reveal: [button.current, reply.current], focus: cards.current?.querySelector('input'), announce: `Claude replies: ${next.screen.reply?.note ?? 'done'}` },
  });
  if (!lab) return null;
  const { screen, draft } = lab;
  return (
    <LabFrame lab={lab} testId="request-lab-widget">
      <GoalLine text={screen.goal} />
      <PlainLine text={screen.intro} />
      <ProgramSendsBox followNewest parts={listOnScreen(screen, draft).map((m, i) => ({ id: `m${i}`, name: m.name, code: m.code.trimEnd() }))} />
      <LabActions lab={lab} label="Send to Claude" busyLabel="Sending" actionType="send" canAct={!screen.reply || draft.cardId !== null} actionRef={button} />
      {screen.reply && <SmallLine>{screen.sentCount} messages sent. {screen.resendNote}</SmallLine>}
      {screen.reply && <ClaudeRepliesBox key={lab.actionCount} code={screen.reply.code.trimEnd()} boxRef={reply} />}
      {screen.reply?.note && <PlainLine text={screen.reply.note} />}
      {screen.reply && <AskAboutButton lab={lab} prompt={ASK_ABOUT_REPLY} />}
      {screen.cards.length > 0 && <div ref={cards}><ControlGroup label={screen.choicesLabel} bare><OptionCards options={screen.cards} value={draft.cardId} onChange={(cardId) => lab.setDraft({ cardId })} disabled={lab.busy} /></ControlGroup></div>}
    </LabFrame>
  );
}
