'use client';

import { useRef } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { applyNestedDraftPatch } from '@/lib/a2ui/draft-sync';
import { buildSizeRequest, cleanSizeDraft } from '@/lib/labs/request-lab/size/evaluate';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { LabSettings } from '@/lib/labs/shared/settings';
import { findVerticalScrollContainer } from '@/lib/tutor/scroll-helpers';
import { ClaudeRepliesBox, ProgramSendsBox, SizeLine, type CodePart } from './boxes';
import { ControlsPanel, SettingsControls, firstFocusableInput } from './controls';
import {
  ASK_ABOUT_REPLY,
  AskAboutButton,
  GoalLine,
  LabActions,
  LabFrame,
  PlainLine,
} from './LabFrame';
import { useLab } from './use-lab';

function formatSizeText(tokens: number, limit: number): string {
  return `About ${tokens.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} tokens`;
}

/** The "size" form on screen (#169). Built from `useLab`, `LabFrame`, `boxes` and `controls`. */
export function SizeView({ context }: { context: ComponentContext }) {
  const controlsRef = useRef<HTMLDivElement>(null);
  const sizeLineRef = useRef<HTMLDivElement>(null);
  const sendBtnRef = useRef<HTMLButtonElement>(null);
  const replyBoxRef = useRef<HTMLDivElement>(null);
  const replyWhyRef = useRef<HTMLDivElement>(null);

  const lab = useLab<SizeScreen, SizeDraft, SizeAction>(context, {
    kind: 'request_lab',
    cleanDraft: cleanSizeDraft,
    afterAction: (action, next) => {
      const nextRequest = buildSizeRequest(next.screen, next.draft);
      if (action.type === 'reset') {
        return {
          reveal: [controlsRef.current],
          focus: firstFocusableInput(controlsRef.current) ?? sendBtnRef.current,
          announce: `Reset. ${formatSizeText(nextRequest.totalTokens, next.screen.limitTokens)}.`,
        };
      }
      return {
        reveal: () => {
          const base = [sendBtnRef.current, replyBoxRef.current, replyWhyRef.current];
          const endEl = replyWhyRef.current ?? replyBoxRef.current;
          if (sizeLineRef.current && sendBtnRef.current && endEl) {
            const container = findVerticalScrollContainer(sendBtnRef.current);
            const viewHeight = container
              ? container.clientHeight
              : typeof window !== 'undefined'
                ? window.innerHeight
                : 0;
            const maxSpan = viewHeight > 0 ? Math.max(0, viewHeight - 24) : Infinity;
            const sizeLineRect = sizeLineRef.current.getBoundingClientRect();
            const endRect = endEl.getBoundingClientRect();
            if (endRect.bottom - sizeLineRect.top <= maxSpan) {
              return [sizeLineRef.current, ...base];
            }
          }
          return base;
        },
        focus: sendBtnRef.current,
        announce: next.screen.reply
          ? next.screen.reply.addedParts.length > 0
            ? `${formatSizeText(nextRequest.totalTokens, next.screen.limitTokens)}. Claude replies. ${next.screen.reply.why}`
            : `Claude replies. ${next.screen.reply.why}`
          : undefined,
      };
    },
  });

  if (!lab) return null;

  const { screen, draft } = lab;
  const request = buildSizeRequest(screen, draft);
  const activeReply = !draft.changed ? screen.reply : null;

  const codeParts: CodePart[] = request.parts.map((part) => ({
    id: part.id,
    name: part.name,
    detail: `about ${part.tokens.toLocaleString('en-US')}`,
    code: part.code,
  }));

  const handleControlChange = (patch: LabSettings) => {
    const draftPatch: Partial<SizeDraft> = screen.reply
      ? { settings: patch, changed: true }
      : { settings: patch };
    const nextDraft = cleanSizeDraft(
      screen,
      applyNestedDraftPatch(
        draft as unknown as Record<string, unknown>,
        draftPatch as Record<string, unknown>
      )
    );
    const nextRequest = buildSizeRequest(screen, nextDraft);
    lab.setDraft(draftPatch);
    lab.announce(`${formatSizeText(nextRequest.totalTokens, screen.limitTokens)}.`);
  };

  return (
    <LabFrame lab={lab} testId="request-lab-widget">
      <GoalLine text={screen.goal} />
      <div className="space-y-3">
        <div ref={controlsRef} className="min-w-0">
          <ControlsPanel>
            <SettingsControls
              controls={screen.controls}
              settings={draft.settings}
              disabled={lab.busy}
              onChange={handleControlChange}
            />
          </ControlsPanel>
        </div>
        <SizeLine boxRef={sizeLineRef} tokens={request.totalTokens} limit={screen.limitTokens} />
        <ProgramSendsBox parts={codeParts} />
        <LabActions
          lab={lab}
          label="Send to Claude"
          busyLabel="Sending…"
          actionType="send"
          canAct
          actionRef={sendBtnRef}
        />
      </div>
      {activeReply && (
        <div className="space-y-3">
          <ClaudeRepliesBox key={lab.actionCount} code={activeReply.code} boxRef={replyBoxRef} />
          <div ref={replyWhyRef}>
            <PlainLine text={activeReply.why} />
          </div>
          <AskAboutButton lab={lab} prompt={ASK_ABOUT_REPLY} />
        </div>
      )}
    </LabFrame>
  );
}
