'use client';

import { useRef } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { applyNestedDraftPatch } from '@/lib/a2ui/draft-sync';
import { buildSizeRequest, cleanSizeDraft } from '@/lib/labs/request-lab/size/evaluate';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { LabSettings } from '@/lib/labs/shared/settings';
import { findVerticalScrollContainer } from '@/lib/tutor/scroll-helpers';
import {
  ApiErrorBox,
  ClaudeRepliesBox,
  ProgramSendsBox,
  ResultBox,
  SizeLine,
  type CodePart,
} from './boxes';
import { ControlsPanel, SettingsControls, firstFocusableInput } from './controls';
import {
  ASK_ABOUT_API_ERROR,
  ASK_ABOUT_REPLY,
  AskAboutButton,
  GoalLine,
  LabActions,
  LabFrame,
  PlainLine,
  plainLabText,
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
          announce:
            next.screen.limitTokens !== undefined
              ? `Reset. ${formatSizeText(nextRequest.totalTokens, next.screen.limitTokens)}.`
              : 'Reset to the start.',
        };
      }
      const reply = next.screen.reply;
      const sizePrefix =
        next.screen.limitTokens !== undefined && reply && reply.addedParts.length > 0
          ? `${formatSizeText(nextRequest.totalTokens, next.screen.limitTokens)}. `
          : '';
      const announce = reply
        ? reply.error === true
          ? `${sizePrefix}The API refuses. ${plainLabText(reply.why)}`
          : `${sizePrefix}Claude replies. ${plainLabText(reply.why)}`
        : undefined;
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
        announce,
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
    ...(screen.limitTokens !== undefined && part.tokens !== undefined
      ? { detail: `about ${part.tokens.toLocaleString('en-US')}` }
      : {}),
    code: part.code,
  }));

  const handleControlChange = (patch: LabSettings) => {
    const hadActiveReply = screen.reply !== null && !draft.changed;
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
    lab.setDraft(draftPatch);
    const clearedNote = hadActiveReply ? ' Reply cleared.' : '';
    if (screen.limitTokens !== undefined) {
      const nextRequest = buildSizeRequest(screen, nextDraft);
      lab.announce(
        `${formatSizeText(nextRequest.totalTokens, screen.limitTokens)}.${clearedNote}`
      );
    } else {
      lab.announce(`Request updated.${clearedNote}`);
    }
  };

  return (
    <LabFrame lab={lab} testId="request-lab-widget">
      <GoalLine text={screen.goal} />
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
      <div className="space-y-3">
        {screen.limitTokens !== undefined && (
          <SizeLine boxRef={sizeLineRef} tokens={request.totalTokens} limit={screen.limitTokens} />
        )}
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
      {activeReply ? (
        <div className="space-y-3">
          {activeReply.error === true ? (
            <>
              <ApiErrorBox code={activeReply.code} why={activeReply.why} boxRef={replyBoxRef} />
              <AskAboutButton lab={lab} prompt={ASK_ABOUT_API_ERROR} />
            </>
          ) : (
            <>
              <ClaudeRepliesBox
                key={lab.actionCount}
                code={activeReply.code}
                headers={activeReply.headers}
                boxRef={replyBoxRef}
              />
              <div ref={replyWhyRef}>
                <PlainLine text={activeReply.why} />
              </div>
              <AskAboutButton lab={lab} prompt={ASK_ABOUT_REPLY} />
            </>
          )}
        </div>
      ) : (
        draft.changed &&
        screen.reply !== null && (
          <ResultBox
            tone="neutral"
            line="Settings changed. Send again to see the new reply."
          />
        )
      )}
    </LabFrame>
  );
}
