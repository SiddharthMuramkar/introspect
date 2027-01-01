'use client';

import { useEffect, useRef } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { focusElementAfterAction } from '@/lib/a2ui/step-resilience';
import {
  cleanBuildDraft,
  composeNextMessage,
  formatBuildPieceCode,
} from '@/lib/labs/request-lab/build/evaluate';
import type { BuildAction, BuildDraft, BuildScreen } from '@/lib/labs/request-lab/build/types';
import { moveItem } from '@/lib/labs/shared/orders';
import type { WidgetRoleKey } from '../shared';
import { ApiErrorBox, ClaudeRepliesBox, ProgramSendsBox, type CodePart } from './boxes';
import { ControlGroup, TickCards } from './controls';
import {
  ASK_ABOUT_API_ERROR,
  ASK_ABOUT_REPLY,
  GoalLine,
  LabActions,
  LabFrame,
  MoveButtons,
  PlainLine,
  plainLabText,
} from './LabFrame';
import { useLab } from './use-lab';

interface PendingMoveFocus {
  pieceId: string;
  direction: 'up' | 'down';
  fromPointer: boolean;
  expectedOrder: string;
}

function messageRoleDot(name: string, code: string): WidgetRoleKey {
  if (/"type"\s*:\s*"tool_result"/.test(code) || /tool result/i.test(name)) return 'tool';
  if (/"role"\s*:\s*"assistant"/.test(code) || /claude|assistant/i.test(name)) return 'agent';
  if (/rule|system|policy/i.test(name)) return 'policy';
  return 'user';
}

/** The "build" form on screen (#161): pick pieces for the next message, order them, and send. */
export function BuildView({ context }: { context: ComponentContext }) {
  const programSendsRef = useRef<HTMLDivElement | null>(null);
  const cardsRef = useRef<HTMLDivElement | null>(null);
  const actRef = useRef<HTMLButtonElement | null>(null);
  const resetRef = useRef<HTMLButtonElement | null>(null);
  const resultRef = useRef<HTMLDivElement | null>(null);
  const whyRef = useRef<HTMLDivElement | null>(null);
  const pendingMoveFocusRef = useRef<PendingMoveFocus | null>(null);

  const firstCard = () =>
    cardsRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)') ??
    null;

  const lab = useLab<BuildScreen, BuildDraft, BuildAction>(context, {
    kind: 'request_lab',
    cleanDraft: cleanBuildDraft,
    afterAction(action, next) {
      if (action.type === 'reset') {
        return {
          reveal: [cardsRef.current],
          focus: firstCard() ?? resetRef.current,
          announce: 'Reset to the start.',
        };
      }
      const focus = next.screen.finished
        ? resetRef.current
        : next.draft.pieces.length > 0 && actRef.current && !actRef.current.disabled
          ? actRef.current
          : (firstCard() ?? resetRef.current);
      const answer = next.screen.answer;
      let announce: string | undefined;
      if (answer?.type === 'error') {
        announce = `The API refuses. ${plainLabText(answer.why ?? answer.code)}`;
      } else if (answer?.type === 'next_round') {
        announce = `Claude replied and started the next round.${answer.why ? ` ${plainLabText(answer.why)}` : ''}`;
      } else if (answer) {
        announce = `Claude replied.${answer.why ? ` ${plainLabText(answer.why)}` : ''}`;
      }
      return {
        reveal: [cardsRef.current, resultRef.current, whyRef.current],
        focus,
        announce,
      };
    },
  });

  const draftOrderKey = lab ? lab.draft.pieces.join(',') : '';

  useEffect(() => {
    const pending = pendingMoveFocusRef.current;
    if (!pending) return;
    pendingMoveFocusRef.current = null;
    if (draftOrderKey !== pending.expectedOrder) return;
    const partEl = programSendsRef.current?.querySelector<HTMLElement>(
      `[data-testid="lab-part-${pending.pieceId}"]`
    );
    const btn = partEl?.querySelector<HTMLButtonElement>(
      `[data-testid="lab-move-${pending.direction}"]`
    );
    if (btn && !btn.disabled) {
      focusElementAfterAction(btn, { fromPointer: pending.fromPointer, scroll: 'never' });
    }
  }, [draftOrderKey]);

  if (!lab) return null;

  const { screen, draft } = lab;
  const locked = lab.busy || screen.finished;
  const pieceById = new Map(screen.pieces.map((piece) => [piece.id, piece]));
  const selectedPieces = draft.pieces.flatMap((id) => {
    const piece = pieceById.get(id);
    return piece ? [piece] : [];
  });
  const selectedIds = selectedPieces.map((piece) => piece.id);

  const handleToggle = (id: string, on: boolean) => {
    if (locked) return;
    const piece = pieceById.get(id);
    if (!piece) return;
    pendingMoveFocusRef.current = null;
    if (on) {
      const nextPieces = draft.pieces.includes(id) ? draft.pieces : [...draft.pieces, id];
      lab.setDraft({ pieces: nextPieces });
      lab.announce(
        `Added ${plainLabText(piece.label)} in position ${nextPieces.length} of ${nextPieces.length}.`
      );
    } else {
      const nextPieces = draft.pieces.filter((pieceId) => pieceId !== id);
      lab.setDraft({ pieces: nextPieces });
      lab.announce(
        `Removed ${plainLabText(piece.label)}. ${
          nextPieces.length === 0
            ? 'Next message is empty.'
            : `${nextPieces.length} ${nextPieces.length === 1 ? 'piece' : 'pieces'} left.`
        }`
      );
    }
  };

  const handleMove = (index: number, by: -1 | 1) => {
    if (locked) return;
    const nextIndex = index + by;
    if (
      index < 0 ||
      index >= selectedIds.length ||
      nextIndex < 0 ||
      nextIndex >= selectedIds.length
    ) {
      return;
    }
    const piece = selectedPieces[index];
    const nextPieces = moveItem(selectedIds, index, by);
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const wasFocused =
      active instanceof HTMLElement &&
      programSendsRef.current?.contains(active) &&
      (active.dataset.testid === 'lab-move-up' || active.dataset.testid === 'lab-move-down')
        ? active
        : null;
    let fromPointer = wasFocused === null;
    if (wasFocused) {
      try {
        fromPointer = !wasFocused.matches(':focus-visible');
      } catch {
        fromPointer = false;
      }
    }
    const direction: 'up' | 'down' =
      by === -1
        ? nextIndex > 0
          ? 'up'
          : 'down'
        : nextIndex < nextPieces.length - 1
          ? 'down'
          : 'up';
    pendingMoveFocusRef.current = {
      pieceId: piece.id,
      direction,
      fromPointer,
      expectedOrder: nextPieces.join(','),
    };
    lab.setDraft({ pieces: nextPieces });
    lab.announce(
      `Moved ${plainLabText(piece.label)} ${by === -1 ? 'up' : 'down'} to position ${nextIndex + 1} of ${nextPieces.length}.`
    );
  };

  const parts: CodePart[] = screen.messages.map((message, idx) => ({
    id: `message-${idx}`,
    name: message.name,
    roleDot: messageRoleDot(message.name, message.code),
    code: message.code,
  }));

  if (selectedPieces.length === 0) {
    parts.push({
      id: 'next-message',
      name: screen.nextMessageName,
      roleDot: 'user',
      code: composeNextMessage(screen.pieces, []),
      followTarget: true,
    });
  } else {
    parts.push({
      id: 'next-message-open',
      name: screen.nextMessageName,
      roleDot: 'user',
      code: '{\n  "role": "user",\n  "content": [',
      followTarget: true,
    });
    selectedPieces.forEach((piece, idx) => {
      parts.push({
        id: piece.id,
        code: formatBuildPieceCode(piece.code, idx < selectedPieces.length - 1),
        hoverable: !locked,
        actions: (
          <MoveButtons
            name={plainLabText(piece.label)}
            canMoveUp={idx > 0}
            canMoveDown={idx < selectedPieces.length - 1}
            disabled={locked}
            onMove={(by) => handleMove(idx, by)}
          />
        ),
      });
    });
    parts.push({
      id: 'next-message-close',
      code: '  ]\n}',
    });
  }

  return (
    <LabFrame lab={lab} testId="request-lab-widget">
      <GoalLine text={screen.goal} />
      <ProgramSendsBox parts={parts} followNewest boxRef={programSendsRef} />
      <div
        ref={cardsRef}
        className="min-w-0 rounded-xl border border-line bg-surface px-3.5 py-2.5 shadow-[var(--shadow-card)] forced-colors:border-[ButtonBorder]"
      >
        <ControlGroup bare label={screen.piecesLabel}>
          <TickCards
            options={screen.pieces}
            values={draft.pieces}
            disabled={locked}
            onToggle={handleToggle}
          />
        </ControlGroup>
      </div>
      <LabActions
        lab={lab}
        label="Send to Claude"
        busyLabel="Sending…"
        actionType="send"
        canAct={!screen.finished && draft.pieces.length > 0}
        actionRef={actRef}
        askPrompt={screen.answer ? (screen.answer.type === 'error' ? ASK_ABOUT_API_ERROR : ASK_ABOUT_REPLY) : undefined}
        resetRef={resetRef}
      />
      {screen.answer !== null && (
        <div className="space-y-3">
          {screen.answer.type === 'error' ? (
            <ApiErrorBox
              code={screen.answer.code}
              why={screen.answer.why ?? ''}
              boxRef={resultRef}
            />
          ) : (
            <>
              <ClaudeRepliesBox
                key={lab.actionCount}
                code={screen.answer.code}
                boxRef={resultRef}
              />
              {screen.answer.why && (
                <div ref={whyRef} className="min-w-0">
                  <PlainLine text={screen.answer.why} />
                </div>
              )}
            </>
          )}
        </div>
      )}
    </LabFrame>
  );
}
