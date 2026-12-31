'use client';

import { useEffect, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { focusElementAfterAction } from '@/lib/a2ui/step-resilience';
import { cleanOrderDraft, partsOnScreen } from '@/lib/labs/request-lab/order/evaluate';
import type { OrderAction, OrderDraft, OrderScreen } from '@/lib/labs/request-lab/order/types';
import { moveItem } from '@/lib/labs/shared/orders';
import type { WidgetRoleKey } from '../shared';
import { ClaudeRepliesBox, LabTag, ProgramSendsBox, type CodePart } from './boxes';
import {
  ASK_ABOUT_REPLY,
  GoalLine,
  LabActions,
  LabFrame,
  MoveButtons,
  PlainLine,
  SmallLine,
  plainLabText,
} from './LabFrame';
import { useLab } from './use-lab';

const JSON_START = /^\s*[{\[]/;

interface PendingMoveFocus {
  partId: string;
  preferred: 'up' | 'down';
  fromPointer: boolean;
  orderKey: string;
}

function ensureSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function firstEnabledMoveButton(container: HTMLElement | null): HTMLElement | null {
  return (
    container?.querySelector<HTMLElement>(
      '[data-testid="lab-move-up"]:not(:disabled), [data-testid="lab-move-down"]:not(:disabled)'
    ) ?? null
  );
}

function buildSendAnnouncement(screen: OrderScreen, draft: OrderDraft): string {
  const segments: string[] = [];
  if (screen.sentLine) segments.push(ensureSentence(plainLabText(screen.sentLine)));
  if (screen.reply) segments.push('Claude replied.');
  if (screen.sends === 2 && !draft.moved) {
    const visible = partsOnScreen(screen, draft);
    const fromCache = visible
      .filter((part) => part.tag === 'cache')
      .map((part) => plainLabText(part.name));
    const readAgain = visible
      .filter((part) => part.tag === 'again')
      .map((part) => plainLabText(part.name));
    if (fromCache.length > 0) {
      segments.push(`Read from cache: ${fromCache.join(', ')}.`);
    } else if (readAgain.length > 0) {
      segments.push('Read from cache: none.');
    }
    if (readAgain.length > 0) {
      segments.push(`Read again: ${readAgain.join(', ')}.`);
    }
  }
  if (screen.reply?.why) segments.push(ensureSentence(plainLabText(screen.reply.why)));
  if (screen.reply?.closing) segments.push(ensureSentence(plainLabText(screen.reply.closing)));
  return segments.join(' ');
}

function orderPartRole(partId: string, partName: string): WidgetRoleKey {
  const hint = `${partId} ${partName}`.toLowerCase();
  if (/tool|schema|function/.test(hint)) return 'tool';
  if (/question|guest|customer|user|message/.test(hint)) return 'user';
  if (/rule|care|guide|price|policy|instruction/.test(hint)) return 'policy';
  return 'agent';
}

/** The "order" form on screen (#170). Built from `useLab`, `LabFrame`, `boxes` and `controls`. */
export function OrderView({ context }: { context: ComponentContext }) {
  const programSendsRef = useRef<HTMLDivElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const resetButtonRef = useRef<HTMLButtonElement>(null);
  const replyWhyRef = useRef<HTMLDivElement>(null);
  const moveFromPointerRef = useRef(false);
  const pendingMoveFocusRef = useRef<PendingMoveFocus | null>(null);
  const [moveTick, setMoveTick] = useState(0);

  const lab = useLab<OrderScreen, OrderDraft, OrderAction>(context, {
    kind: 'request_lab',
    cleanDraft: cleanOrderDraft,
    afterAction: (action, next) => {
      if (action.type === 'reset') {
        return {
          reveal: [programSendsRef.current, sendButtonRef.current],
          focus: firstEnabledMoveButton(programSendsRef.current) ?? sendButtonRef.current,
          announce: 'Started again.',
        };
      }
      const sendDisabled = !next.draft.moved && next.screen.sends >= 2;
      return {
        reveal: [sendButtonRef.current, replyWhyRef.current],
        focus: sendDisabled ? resetButtonRef.current : sendButtonRef.current,
        announce: buildSendAnnouncement(next.screen, next.draft),
      };
    },
  });

  const hasLab = lab !== null;
  const isBusy = lab?.busy ?? false;
  const orderKey = lab ? lab.draft.order.join(',') : '';

  useEffect(() => {
    const pending = pendingMoveFocusRef.current;
    if (!pending) return;
    if (isBusy) {
      pendingMoveFocusRef.current = null;
      return;
    }
    if (!hasLab || orderKey !== pending.orderKey) return;
    pendingMoveFocusRef.current = null;
    const root = programSendsRef.current;
    if (!root) return;
    const partEl = root.querySelector<HTMLElement>(`[data-testid="lab-part-${pending.partId}"]`);
    const fallbackDir = pending.preferred === 'up' ? 'down' : 'up';
    const button =
      partEl?.querySelector<HTMLElement>(
        `[data-testid="lab-move-${pending.preferred}"]:not(:disabled)`
      ) ??
      partEl?.querySelector<HTMLElement>(
        `[data-testid="lab-move-${fallbackDir}"]:not(:disabled)`
      ) ??
      sendButtonRef.current;
    focusElementAfterAction(button, { fromPointer: pending.fromPointer, scroll: 'if-needed' });
  }, [moveTick, orderKey, isBusy, hasLab]);

  if (!lab) return null;

  const { screen, draft } = lab;
  const visibleParts = partsOnScreen(screen, draft);
  const canAct = draft.moved || screen.sends < 2;

  const handleMove = (partId: string, partName: string, movableIndex: number, by: -1 | 1) => {
    if (lab.busy || movableIndex < 0) return;
    const nextIndex = movableIndex + by;
    if (nextIndex < 0 || nextIndex >= draft.order.length) return;

    const nextOrder = moveItem(draft.order, movableIndex, by);
    const fromPointer = moveFromPointerRef.current;
    moveFromPointerRef.current = false;

    const preferred: 'up' | 'down' =
      by === -1
        ? nextIndex > 0
          ? 'up'
          : 'down'
        : nextIndex < nextOrder.length - 1
          ? 'down'
          : 'up';

    const nextDraft: OrderDraft = { order: nextOrder, moved: screen.sends > 0 };
    const nextParts = partsOnScreen(screen, nextDraft);
    const pos = nextParts.findIndex((part) => part.id === partId) + 1;
    const total = nextParts.length;
    const hadReply = !draft.moved && screen.sends > 0;
    const clearedNote = !hadReply
      ? ''
      : screen.sends >= 2
        ? ' Reply and cache tags cleared.'
        : ' Reply cleared.';

    pendingMoveFocusRef.current = {
      partId,
      preferred,
      fromPointer,
      orderKey: nextOrder.join(','),
    };
    lab.setDraft(nextDraft);
    setMoveTick((tick) => tick + 1);
    lab.announce(
      `Moved ${plainLabText(partName)} ${by === -1 ? 'up' : 'down'} to position ${pos} of ${total}.${clearedNote}`
    );
  };

  const firstAgainIndex = visibleParts.findIndex((part) => part.tag === 'again');

  const codeParts: CodePart[] = visibleParts.map((part, idx) => {
    const movableIndex = part.fixed ? -1 : draft.order.indexOf(part.id);
    const tag =
      part.tag === 'cache' ? (
        <LabTag tone="right">Read from cache</LabTag>
      ) : part.tag === 'again' ? (
        <LabTag tone="repeat">Read again</LabTag>
      ) : undefined;

    return {
      id: part.id,
      name: part.name,
      code: part.code,
      language: JSON_START.test(part.code) ? 'json' : 'plain',
      roleDot: orderPartRole(part.id, part.name),
      hoverable: !part.fixed,
      dividerBefore:
        idx === firstAgainIndex ? (
          <div
            data-testid="lab-cache-break"
            className="mx-3 my-1 flex items-center gap-2 font-sans"
          >
            <div aria-hidden="true" className="h-0 flex-1 border-t border-dashed border-warn" />
            <span className="shrink-0 rounded-full border border-warn/40 bg-warn-soft px-2.5 py-0.5 text-note font-medium text-warn">
              Cache prefix breaks here
            </span>
            <div aria-hidden="true" className="h-0 flex-1 border-t border-dashed border-warn" />
          </div>
        ) : undefined,
      tag,
      actions: !part.fixed ? (
        <span
          className="contents"
          onPointerDown={() => {
            moveFromPointerRef.current = true;
          }}
          onKeyDown={() => {
            moveFromPointerRef.current = false;
          }}
        >
          <MoveButtons
            name={plainLabText(part.name)}
            canMoveUp={movableIndex > 0}
            canMoveDown={movableIndex >= 0 && movableIndex < draft.order.length - 1}
            disabled={lab.busy}
            onMove={(by) => handleMove(part.id, part.name, movableIndex, by)}
          />
        </span>
      ) : undefined,
    };
  });

  const replyExplanation = screen.reply
    ? screen.reply.closing
      ? `${screen.reply.why} ${screen.reply.closing}`
      : screen.reply.why
    : '';

  return (
    <LabFrame lab={lab} testId="request-lab-widget">
      <GoalLine text={screen.goal} />
      <div className="space-y-3">
        <PlainLine text={screen.intro} />
        <ProgramSendsBox boxRef={programSendsRef} parts={codeParts} maxHeightClass="max-h-[384px]" />
      </div>
      <div className="space-y-2">
        <LabActions
          lab={lab}
          label="Send to Claude"
          busyLabel="Sending…"
          actionType="send"
          canAct={canAct}
          actionRef={sendButtonRef}
          askPrompt={!draft.moved && screen.reply ? ASK_ABOUT_REPLY : undefined}
          resetRef={resetButtonRef}
        />
        {!draft.moved && screen.sentLine && (
          <SmallLine testId="lab-sent-line">{screen.sentLine}</SmallLine>
        )}
        {!canAct && (
          <SmallLine testId="lab-order-hint">
            Move a part up or down, or click Reset, to try another order.
          </SmallLine>
        )}
      </div>
      {!draft.moved && screen.reply !== null && (
        <div className="space-y-3">
          <ClaudeRepliesBox key={lab.actionCount} code={screen.reply.code} />
          <div ref={replyWhyRef}>
            <PlainLine text={replyExplanation} />
          </div>
        </div>
      )}
    </LabFrame>
  );
}
