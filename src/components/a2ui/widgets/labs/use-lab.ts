'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { applyNestedDraftPatch, canonicalDeepEqual } from '@/lib/a2ui/draft-sync';
import {
  focusElementAfterAction,
  LESSON_NO_ANSWER_MESSAGE,
  normalizeLessonActionError,
  type LessonActionErrorKind,
} from '@/lib/a2ui/step-resilience';
import type { LabWidgetKind } from '@/lib/labs/kinds';
import { LAB_CHANGED_ELSEWHERE_MESSAGE, type LabState } from '@/lib/labs/shared/form';
import { revealElements } from '@/lib/tutor/scroll-helpers';
import {
  isRecord,
  makeSubmissionId,
  resolveStatePath,
  resolveTextProp,
  useDataModelSlice,
  useWidgetCallbacks,
} from '../shared';

/** A second press of the same button within this time does nothing (#145). */
const SAME_ACTION_COOLDOWN_MS = 500;

const RPC_FN = { request_lab: 'runRequestLab', what_if_lab: 'runWhatIfLab' } as const;
const STATE_PATH = { request_lab: '/requestLab', what_if_lab: '/whatIfLab' } as const;

/** Where the page goes after an action, once its result is on screen. */
export interface AfterAction {
  /** Shown together, with as little scrolling as possible: the button or control, and the result. */
  reveal?: Array<HTMLElement | null>;
  focus?: HTMLElement | null;
  /** Read out by screen readers. */
  announce?: string;
}

export interface Lab<TScreen, TDraft, TAction> {
  surfaceId: string;
  title: string;
  /** The whole surface state, for the Tutor's note and the sources. */
  state: Record<string, unknown> | undefined;
  screen: TScreen;
  /** The Learner's work since the last action, already without ids this screen doesn't have. */
  draft: TDraft;
  completed: boolean;
  /** 0 until the first action. "Reset" also counts. */
  actionCount: number;
  busy: boolean;
  error: { kind: LessonActionErrorKind; message: string } | null;
  announcement: string;
  /** Changes the draft now and saves it like every other widget draft. */
  setDraft: (patch: Partial<TDraft>) => void;
  /** Sends one action. `event` tells a mouse press from a key press. */
  act: (action: LabAction<TAction>, event?: React.SyntheticEvent) => Promise<void>;
  reset: (event?: React.SyntheticEvent) => Promise<void>;
  announce: (text: string) => void;
}

export type LabAction<TAction> = TAction | { type: 'reset' };

interface PendingAction<TAction> {
  submissionId: string;
  args: { action: LabAction<TAction>; labDraft: unknown; actionCount: number };
}

/** The pressed button, or the first control of its lab when the newest version turned it off. */
function usableElement(pressed: HTMLElement | null): HTMLElement | null {
  if (!pressed?.matches(':disabled')) return pressed;
  const lab = pressed.closest('[data-testid$="-lab-widget"]');
  return lab?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? null;
}

/**
 * State and actions of a lab in the browser. All forms use it, so saving, lost requests (#151),
 * double clicks (#145), focus and announcements work the same way in each.
 *
 * `afterAction` runs once the new state has rendered. It reads the view's refs, so it always sees
 * the elements of the new screen. After an error the pressed button keeps the focus.
 *
 * Returns null while the surface has no readable state.
 */
export function useLab<TScreen, TDraft, TAction extends { type: string }>(
  context: ComponentContext,
  options: {
    kind: LabWidgetKind;
    cleanDraft: (screen: TScreen, raw: unknown) => TDraft;
    afterAction: (
      action: LabAction<TAction>,
      next: { screen: TScreen; draft: TDraft; completed: boolean }
    ) => AfterAction;
  }
): Lab<TScreen, TDraft, TAction> | null {
  const { kind, cleanDraft, afterAction } = options;
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? `stage_${kind}`;
  const statePath = resolveStatePath(props.statePath, STATE_PATH[kind]);
  const title = resolveTextProp(context, props.title, '');
  const state = useDataModelSlice<Record<string, unknown>>(context, statePath);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Lab<TScreen, TDraft, TAction>['error']>(null);
  const [announcement, setAnnouncement] = useState('');
  const busyRef = useRef(false);
  const lastPressRef = useRef<{ action: unknown; at: number } | null>(null);
  /** An action whose reply never came. The server may have run it. */
  const lostRef = useRef<PendingAction<TAction> | null>(null);
  const doneRef = useRef<{
    action: LabAction<TAction>;
    fromPointer: boolean;
    minActionCount: number;
  } | null>(null);
  const [doneTick, setDoneTick] = useState(0);
  const failedRef = useRef<{ target: HTMLElement | null; fromPointer: boolean } | null>(null);

  const lab = isRecord(state?.lab) ? (state.lab as unknown as LabState<TScreen>) : null;
  const actionCount = lab?.actionCount ?? 0;
  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId]?.labDraft;
  const savedDraft = isRecord(state?.labDraft) ? state.labDraft : {};
  const draft = lab
    ? cleanDraft(
        lab.screen,
        isRecord(overlay) ? applyNestedDraftPatch(savedDraft, overlay) : savedDraft
      )
    : null;
  const completed = state?.completed === true;

  // The empty character makes screen readers repeat a sentence that is the same as the last one.
  const announce = useCallback((text: string) => {
    setAnnouncement((previous) => (previous === text ? `${text}\u200B` : text));
  }, []);

  const afterActionRef = useRef(afterAction);
  useEffect(() => {
    afterActionRef.current = afterAction;
  });

  // Wait for the new state: the RPC reply and its render are not the same moment.
  useEffect(() => {
    if (busy) return;
    const failed = failedRef.current;
    if (failed) {
      failedRef.current = null;
      focusElementAfterAction(usableElement(failed.target), {
        fromPointer: failed.fromPointer,
        scroll: 'never',
      });
      return;
    }
    const done = doneRef.current;
    if (!done || !lab || draft === null || actionCount < done.minActionCount) return;
    doneRef.current = null;
    const next = afterActionRef.current(done.action, { screen: lab.screen, draft, completed });
    if (next.announce) announce(next.announce);
    // No cleanup: a render in between must not cancel the scroll of a finished action.
    window.requestAnimationFrame(() => {
      revealElements(next.reveal ?? []);
      focusElementAfterAction(next.focus, { fromPointer: done.fromPointer, scroll: 'never' });
    });
  }, [busy, doneTick, actionCount, lab, draft, completed, announce]);

  if (!lab || draft === null) return null;

  const setDraft = (patch: Partial<TDraft>) => {
    setError(null);
    const record = patch as Record<string, unknown>;
    const next = applyNestedDraftPatch(draft as Record<string, unknown>, record);
    context.dataContext.dataModel.set(`${statePath}/labDraft`, next);
    callbacks.onDraftChange(surfaceId, { labDraft: record });
  };

  const act = async (action: LabAction<TAction>, event?: React.SyntheticEvent) => {
    const now = performance.now();
    const last = lastPressRef.current;
    if (busyRef.current || !callbacks.onLabAction) return;
    if (
      last &&
      now - last.at < SAME_ACTION_COOLDOWN_MS &&
      canonicalDeepEqual(last.action, action)
    ) {
      return;
    }
    lastPressRef.current = { action, at: now };
    busyRef.current = true;
    const fromPointer =
      event?.nativeEvent instanceof MouseEvent ? event.nativeEvent.detail > 0 : false;
    const pressed = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    setError(null);
    setBusy(true);

    const lost = lostRef.current;
    const args = { action, labDraft: draft, actionCount };
    const isRepeat = lost !== null && canonicalDeepEqual(lost.args, args);
    const request: PendingAction<TAction> = {
      submissionId: isRepeat ? lost.submissionId : makeSubmissionId('lab'),
      args,
    };
    const finish = (finished: LabAction<TAction>, minActionCount: number) => {
      lostRef.current = null;
      doneRef.current = { action: finished, fromPointer, minActionCount };
      setDoneTick((tick) => tick + 1);
    };

    try {
      if (lost && callbacks.onRefreshSurfaceState) {
        // The reply was lost, maybe not the request. Look before sending again.
        const fresh = await callbacks.onRefreshSurfaceState(surfaceId);
        const freshLab = isRecord(fresh?.state?.lab) ? fresh.state.lab : null;
        const freshCount = Number(freshLab?.actionCount ?? actionCount);
        if (freshLab?.lastSubmissionId === lost.submissionId) {
          // It ran. Work changed since then stays, because only the sent draft is settled.
          if (canonicalDeepEqual(lost.args.labDraft, draft)) {
            callbacks.onClearSurfaceDraft?.(surfaceId);
          }
          if (isRepeat || action.type !== 'reset') {
            finish(lost.args.action, freshCount);
            return;
          }
          request.args = { ...args, actionCount: freshCount };
        } else if (freshCount !== actionCount) {
          lostRef.current = null;
          failedRef.current = { target: pressed, fromPointer };
          setError({ kind: 'server_error', message: LAB_CHANGED_ELSEWHERE_MESSAGE });
          return;
        }
      }
      await callbacks.onLabAction(surfaceId, { fn: RPC_FN[kind], ...request });
      finish(action, request.args.actionCount + 1);
    } catch (err) {
      lastPressRef.current = null;
      failedRef.current = { target: pressed, fromPointer };
      const failure = normalizeLessonActionError(err);
      if (failure.kind === 'no_answer') {
        // A failed look keeps the first lost action. It is still the one in doubt.
        lostRef.current = lostRef.current ?? request;
        setError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else {
        if (failure.kind === 'server_error') lostRef.current = null;
        setError({ kind: failure.kind, message: failure.message });
        if (failure.status === 409) {
          await callbacks.onRefreshSurfaceState?.(surfaceId).catch(() => null);
        }
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return {
    surfaceId,
    title,
    state,
    screen: lab.screen,
    draft,
    completed,
    actionCount,
    busy,
    error,
    announcement,
    setDraft,
    act,
    reset: (event) => act({ type: 'reset' }, event),
    announce,
  };
}
