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
import { firstFocusableInput } from './controls';

/** A second press of the same button within this time does nothing (#145). */
const SAME_ACTION_COOLDOWN_MS = 500;
/** A second pointer press within this radius and cooldown is treated as a double-click even across shifted controls (#8). */
const SAME_SPOT_COOLDOWN_PX = 24;

const RPC_FN = { request_lab: 'runRequestLab', what_if_lab: 'runWhatIfLab' } as const;
const STATE_PATH = { request_lab: '/requestLab', what_if_lab: '/whatIfLab' } as const;

/** Where the page goes after an action, once its result is on screen. */
export interface AfterAction {
  /** Shown together, with as little scrolling as possible: the button or control, and the result. */
  reveal?: Array<HTMLElement | null> | (() => Array<HTMLElement | null>);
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
  /** True from action start until the new server state, focus and announcement have committed. */
  settling?: boolean;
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
  fromPointer: boolean;
  target: HTMLElement | null;
  container: HTMLElement | null;
}

const LAB_CONTAINER_SELECTOR = '[data-testid$="-lab-widget"]';
const USABLE_CONTROL_SELECTOR =
  'input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)';
const FALLBACK_FOCUSABLE_SELECTOR = 'a[href], [tabindex="0"]';

function isUsableFocusTarget(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.matches(':disabled')) return false;
  if (el.closest('[inert], [hidden]')) return false;
  return el.tabIndex >= 0 || el.hasAttribute('tabindex');
}

function findLabContainer(
  pressed: HTMLElement | null,
  knownContainer: HTMLElement | null,
  surfaceId: string
): HTMLElement | null {
  if (knownContainer?.isConnected) return knownContainer;
  if (pressed?.isConnected) {
    const nearest = pressed.closest<HTMLElement>(LAB_CONTAINER_SELECTOR);
    if (nearest) return nearest;
  }
  if (typeof document === 'undefined') return null;
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(surfaceId)
      : surfaceId.replace(/["\\]/g, '\\$&');
  const surfaceRoot = document.querySelector<HTMLElement>(`[data-surface-id="${escaped}"]`);
  return surfaceRoot?.querySelector<HTMLElement>(LAB_CONTAINER_SELECTOR) ?? surfaceRoot ?? null;
}

function firstUsableControl(container: HTMLElement | null): HTMLElement | null {
  if (!container?.isConnected) return null;
  for (const selector of [USABLE_CONTROL_SELECTOR, FALLBACK_FOCUSABLE_SELECTOR]) {
    for (const candidate of container.querySelectorAll<HTMLElement>(selector)) {
      if (!isUsableFocusTarget(candidate)) continue;
      if (candidate.tagName === 'INPUT') {
        const input = firstFocusableInput(container);
        if (isUsableFocusTarget(input)) return input;
      }
      return candidate;
    }
  }
  return null;
}

/**
 * The preferred element if it is still mounted and enabled; otherwise an optional fallback or the
 * first usable enabled control inside the lab so focus never drops to BODY.
 */
function usableElement(
  preferred: HTMLElement | null | undefined,
  container: HTMLElement | null,
  fallback?: HTMLElement | null
): HTMLElement | null {
  if (isUsableFocusTarget(preferred)) return preferred;
  if (isUsableFocusTarget(fallback)) return fallback;
  return firstUsableControl(container);
}

function isFocusInsideLabOrBody(container: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return true;
  return Boolean(container?.isConnected && container.contains(active));
}

function isFocusLostToBody(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  return !active || active === document.body || active === document.documentElement;
}

interface PendingDone<TAction> {
  action: LabAction<TAction>;
  fromPointer: boolean;
  minActionCount: number;
  target: HTMLElement | null;
  container: HTMLElement | null;
  background?: boolean;
}

interface PendingFailure {
  target: HTMLElement | null;
  container: HTMLElement | null;
  fromPointer: boolean;
  prevActionCount: number;
  waitForActionCount: number | null;
  stateBeforeRefresh: Record<string, unknown> | undefined;
  waitForStateChange: boolean;
}

/**
 * State and actions of a lab in the browser. All forms use it, so saving, lost requests (#151),
 * double clicks (#145), focus and announcements work the same way in each.
 *
 * `afterAction` runs once the new state has rendered. It reads the view's refs, so it always sees
 * the elements of the new screen. After an error the pressed button keeps the focus, or focus
 * moves to the first usable enabled control in the lab if the refreshed state disabled or removed
 * that button.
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
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState<Lab<TScreen, TDraft, TAction>['error']>(null);
  const [announcement, setAnnouncement] = useState('');
  const busyRef = useRef(false);
  const lastPressRef = useRef<{
    action: unknown;
    at: number;
    pointer: { x: number; y: number } | null;
  } | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  /** An action whose reply never came. The server may have run it. */
  const lostRef = useRef<PendingAction<TAction> | null>(null);
  const doneRef = useRef<PendingDone<TAction> | null>(null);
  const failedRef = useRef<PendingFailure | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const latestStateRef = useRef(state);
  const mountedRef = useRef(true);
  const pendingRafIdsRef = useRef<Set<number>>(new Set());
  const lastOwnSubmissionIdRef = useRef<string | null>(null);
  const pendingDraftRef = useRef<{
    actionCount: number;
    stateAtClear: Record<string, unknown> | undefined;
    cleared: boolean;
  } | null>(null);
  const heldOverlayRef = useRef<{
    state: Record<string, unknown> | undefined;
    overlay: Record<string, unknown>;
  } | null>(null);
  const [, setOverlaySyncTick] = useState(0);

  const lab = isRecord(state?.lab) ? (state.lab as unknown as LabState<TScreen>) : null;
  const actionCount = lab?.actionCount ?? 0;
  const labActionCount = lab?.actionCount;
  const labLastSubmissionId = lab?.lastSubmissionId;
  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId]?.labDraft;
  const heldOverlay = heldOverlayRef.current;
  // When a background PATCH 200 clears dirtyDraftOverlay in the same React batch as setSurfaces,
  // A2uiSurfaceHost's parent useEffect has not yet flushed the new surface state into DataModel.
  // Hold the previous overlay for that single render so controls do not briefly disable and drop
  // focus to BODY before DataModel receives the saved draft.
  const effectiveOverlay = isRecord(overlay)
    ? overlay
    : heldOverlay && heldOverlay.state === state
      ? heldOverlay.overlay
      : undefined;
  const savedDraft = isRecord(state?.labDraft) ? state.labDraft : {};
  const draft = lab
    ? cleanDraft(
        lab.screen,
        isRecord(effectiveOverlay) ? applyNestedDraftPatch(savedDraft, effectiveOverlay) : savedDraft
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
    latestStateRef.current = state;
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onPointerDown = (event: Event) => {
      const pointerEvent = event as PointerEvent;
      if (
        typeof pointerEvent.clientX === 'number' &&
        typeof pointerEvent.clientY === 'number' &&
        Number.isFinite(pointerEvent.clientX) &&
        Number.isFinite(pointerEvent.clientY)
      ) {
        lastPointerRef.current = { x: pointerEvent.clientX, y: pointerEvent.clientY };
      }
    };
    const onKeyDown = () => {
      lastPointerRef.current = null;
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const rafIds = pendingRafIdsRef.current;
    return () => {
      mountedRef.current = false;
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        for (const id of rafIds) {
          window.cancelAnimationFrame(id);
        }
      }
      rafIds.clear();
    };
  }, []);

  useEffect(() => {
    lostRef.current = null;
    lastOwnSubmissionIdRef.current = null;
    pendingDraftRef.current = null;
    doneRef.current = null;
    failedRef.current = null;
    setSettling(false);
  }, [surfaceId]);

  useEffect(() => {
    if (busy || busyRef.current) return;
    const lost = lostRef.current;
    if (lost && labActionCount !== undefined) {
      if (labLastSubmissionId === lost.submissionId) {
        lostRef.current = null;
        pendingDraftRef.current = null;
        setError((prev) => (prev?.kind === 'no_answer' ? null : prev));
        doneRef.current = {
          action: lost.args.action,
          fromPointer: lost.fromPointer,
          minActionCount: labActionCount,
          target: lost.target,
          container: lost.container,
          background: true,
        };
        setFocusTick((tick) => tick + 1);
        return;
      }
      if (labActionCount > lost.args.actionCount) {
        lostRef.current = null;
        pendingDraftRef.current = null;
        setError({ kind: 'server_error', message: LAB_CHANGED_ELSEWHERE_MESSAGE });
        const container = findLabContainer(lost.target, lost.container, surfaceId);
        if (isFocusInsideLabOrBody(container)) {
          failedRef.current = {
            target: usableElement(lost.target, container),
            container,
            fromPointer: lost.fromPointer,
            prevActionCount: labActionCount,
            waitForActionCount: null,
            stateBeforeRefresh: undefined,
            waitForStateChange: false,
          };
          setFocusTick((tick) => tick + 1);
        }
        return;
      }
    }

    // Another tab advanced lab.actionCount and discarded our active lab draft (e.g. a background
    // draft PATCH 409 via dropSettledLabDraft): surface the notice and recover focus if it dropped
    // to BODY because the focused control disabled or unmounted.
    const pendingDraft = pendingDraftRef.current;
    if (
      pendingDraft &&
      labActionCount !== undefined &&
      labActionCount > pendingDraft.actionCount &&
      !doneRef.current &&
      !failedRef.current &&
      (!lastOwnSubmissionIdRef.current || labLastSubmissionId !== lastOwnSubmissionIdRef.current)
    ) {
      pendingDraftRef.current = null;
      setError({ kind: 'server_error', message: LAB_CHANGED_ELSEWHERE_MESSAGE });
      if (isFocusLostToBody()) {
        const container = findLabContainer(null, null, surfaceId);
        focusElementAfterAction(firstUsableControl(container), {
          fromPointer: lastPointerRef.current !== null,
          scroll: 'never',
        });
      }
    }
  }, [busy, labLastSubmissionId, labActionCount, surfaceId]);

  useEffect(() => {
    if (isRecord(overlay)) {
      heldOverlayRef.current = { state, overlay };
      if (labActionCount !== undefined) {
        pendingDraftRef.current = {
          actionCount: labActionCount,
          stateAtClear: undefined,
          cleared: false,
        };
      }
      return;
    }
    if (pendingDraftRef.current) {
      if (!pendingDraftRef.current.cleared) {
        if (callbacks.dirtyDraftOverlay !== undefined) {
          pendingDraftRef.current = {
            ...pendingDraftRef.current,
            stateAtClear: state,
            cleared: true,
          };
        }
      } else if (
        state !== pendingDraftRef.current.stateAtClear &&
        labActionCount !== undefined &&
        labActionCount <= pendingDraftRef.current.actionCount
      ) {
        pendingDraftRef.current = null;
      }
    }
    if (heldOverlayRef.current !== null) {
      heldOverlayRef.current = null;
      setOverlaySyncTick((tick) => tick + 1);
    }
  }, [overlay, state, labActionCount, callbacks.dirtyDraftOverlay]);

  // Wait for the new state: the RPC/refresh reply and A2uiSurfaceHost's DataModel commit are not
  // the same render.
  useEffect(() => {
    if (busy) return;
    const failed = failedRef.current;
    if (failed) {
      if (failed.waitForActionCount !== null && actionCount === failed.prevActionCount) {
        return;
      }
      if (failed.waitForStateChange && state === failed.stateBeforeRefresh) {
        return;
      }
      failedRef.current = null;
      setSettling(false);
      const container = findLabContainer(failed.target, failed.container, surfaceId);
      focusElementAfterAction(usableElement(failed.target, container), {
        fromPointer: failed.fromPointer,
        scroll: 'never',
      });
      return;
    }
    const done = doneRef.current;
    if (!done) {
      if (settling) setSettling(false);
      return;
    }
    if (!lab || draft === null || actionCount < done.minActionCount) return;
    doneRef.current = null;
    setSettling(false);
    const next = afterActionRef.current(done.action, { screen: lab.screen, draft, completed });
    if (next.announce) announce(next.announce);
    const containerNow = findLabContainer(done.target, done.container, surfaceId);
    if (done.background && !isFocusInsideLabOrBody(containerNow)) {
      return;
    }
    focusElementAfterAction(usableElement(next.focus, containerNow, done.target), {
      fromPointer: done.fromPointer,
      scroll: 'never',
    });
    // No cleanup in this effect: a render in between must not cancel the scroll of a finished
    // action. Pending frames are cancelled only on unmount.
    const rafId = window.requestAnimationFrame(() => {
      pendingRafIdsRef.current.delete(rafId);
      if (!mountedRef.current) return;
      const container = findLabContainer(done.target, done.container, surfaceId);
      if (done.background && !isFocusInsideLabOrBody(container)) return;
      const reveal = typeof next.reveal === 'function' ? next.reveal() : next.reveal;
      revealElements(reveal ?? []);
    });
    pendingRafIdsRef.current.add(rafId);
  }, [busy, settling, focusTick, actionCount, state, lab, draft, completed, surfaceId, announce]);

  if (!lab || draft === null) return null;

  const setDraft = (patch: Partial<TDraft>) => {
    if (busyRef.current) return;
    lastPressRef.current = null;
    setError(null);
    failedRef.current = null;
    if (settling && !doneRef.current) setSettling(false);
    pendingDraftRef.current = {
      actionCount,
      stateAtClear: undefined,
      cleared: false,
    };
    const record = patch as Record<string, unknown>;
    if (callbacks.dirtyDraftOverlay === undefined) {
      const next = applyNestedDraftPatch(draft as Record<string, unknown>, record);
      context.dataContext.dataModel.set(`${statePath}/labDraft`, next);
    }
    callbacks.onDraftChange(surfaceId, { labDraft: record });
  };

  const act = async (action: LabAction<TAction>, event?: React.SyntheticEvent) => {
    const now = performance.now();
    const last = lastPressRef.current;
    if (busyRef.current || !callbacks.onLabAction) return;
    const pointer = lastPointerRef.current;
    lastPointerRef.current = null;
    const withinCooldown = last !== null && now - last.at < SAME_ACTION_COOLDOWN_MS;
    const sameAction = withinCooldown && canonicalDeepEqual(last.action, action);
    const sameSpotPointer =
      withinCooldown &&
      pointer !== null &&
      last.pointer !== null &&
      Math.hypot(pointer.x - last.pointer.x, pointer.y - last.pointer.y) <= SAME_SPOT_COOLDOWN_PX;
    if (sameAction || sameSpotPointer) {
      return;
    }
    lastPressRef.current = { action, at: now, pointer };
    busyRef.current = true;
    failedRef.current = null;
    doneRef.current = null;
    const fromPointer =
      pointer !== null ||
      (event?.nativeEvent instanceof MouseEvent ? event.nativeEvent.detail > 0 : false);
    const pressed = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    const container = pressed?.closest<HTMLElement>(LAB_CONTAINER_SELECTOR) ?? null;
    setError(null);
    setBusy(true);
    setSettling(true);

    const lost = lostRef.current;
    const args = { action, labDraft: draft, actionCount };
    const isRepeat = lost !== null && canonicalDeepEqual(lost.args, args);
    const request: PendingAction<TAction> = {
      submissionId: isRepeat ? lost.submissionId : makeSubmissionId('lab'),
      args,
      fromPointer,
      target: pressed,
      container,
    };
    const finish = (finished: LabAction<TAction>, minActionCount: number) => {
      lostRef.current = null;
      pendingDraftRef.current = null;
      doneRef.current = {
        action: finished,
        fromPointer,
        minActionCount,
        target: pressed,
        container,
      };
      setFocusTick((tick) => tick + 1);
    };
    const recordFailure = (
      fresh: { state?: Record<string, unknown> } | null | undefined,
      stateBeforeRefresh: Record<string, unknown> | undefined
    ) => {
      const freshLab = isRecord(fresh?.state?.lab) ? fresh.state.lab : null;
      const freshCount =
        typeof freshLab?.actionCount === 'number' ? freshLab.actionCount : null;
      const waitForActionCount =
        freshCount !== null && freshCount !== actionCount ? freshCount : null;
      const waitForStateChange =
        waitForActionCount === null &&
        isRecord(fresh?.state) &&
        !canonicalDeepEqual(fresh.state, stateBeforeRefresh);
      failedRef.current = {
        target: pressed,
        container,
        fromPointer,
        prevActionCount: actionCount,
        waitForActionCount,
        stateBeforeRefresh,
        waitForStateChange,
      };
      setFocusTick((tick) => tick + 1);
    };

    try {
      if (lost && callbacks.onRefreshSurfaceState) {
        // The reply was lost, maybe not the request. Look before sending again.
        const stateBeforeRefresh = latestStateRef.current;
        const fresh = await callbacks.onRefreshSurfaceState(surfaceId);
        if (!mountedRef.current) return;
        if (!fresh) {
          recordFailure(null, stateBeforeRefresh);
          setError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
          return;
        }
        const freshLab = isRecord(fresh?.state?.lab) ? fresh.state.lab : null;
        const freshCount = Number(freshLab?.actionCount ?? actionCount);
        if (freshLab?.lastSubmissionId === lost.submissionId) {
          // It ran. Clear the lost marker so any follow-up action is tracked independently.
          lostRef.current = null;
          const sameAction = canonicalDeepEqual(lost.args.action, action);
          const freshScreen = isRecord(freshLab.screen) ? freshLab.screen : null;
          const screenFinished = freshScreen?.finished === true;
          const cleaned =
            freshLab.screen !== undefined ? cleanDraft(freshLab.screen as TScreen, draft) : null;
          const draftFits =
            !screenFinished &&
            cleaned !== null &&
            (canonicalDeepEqual(cleaned, draft) ||
              (isRecord(draft) &&
                isRecord(cleaned) &&
                canonicalDeepEqual(cleaned, {
                  ...draft,
                  ...(draft.changed === false && typeof cleaned.changed === 'boolean'
                    ? { changed: cleaned.changed }
                    : {}),
                  ...(draft.moved === false && typeof cleaned.moved === 'boolean'
                    ? { moved: cleaned.moved }
                    : {}),
                })));
          if (isRepeat || (action.type !== 'reset' && (!sameAction || !draftFits))) {
            if (canonicalDeepEqual(lost.args.labDraft, draft) || !draftFits) {
              callbacks.onClearSurfaceDraft?.(surfaceId);
            }
            finish(lost.args.action, freshCount);
            return;
          }
          if (action.type !== 'reset' && cleaned !== null) {
            context.dataContext.dataModel.set(`${statePath}/labDraft`, cleaned);
            callbacks.onDraftChange(surfaceId, {
              labDraft: cleaned as Record<string, unknown>,
            });
            request.args = { ...args, labDraft: cleaned, actionCount: freshCount };
          } else {
            request.args = {
              ...args,
              ...(cleaned !== null ? { labDraft: cleaned } : {}),
              actionCount: freshCount,
            };
          }
        } else if (freshCount !== actionCount) {
          lostRef.current = null;
          pendingDraftRef.current = null;
          recordFailure(fresh, stateBeforeRefresh);
          setError({ kind: 'server_error', message: LAB_CHANGED_ELSEWHERE_MESSAGE });
          return;
        } else if (freshLab) {
          lostRef.current = null;
        }
      }
      lastOwnSubmissionIdRef.current = request.submissionId;
      await callbacks.onLabAction(surfaceId, {
        fn: RPC_FN[kind],
        submissionId: request.submissionId,
        args: request.args,
      });
      if (!mountedRef.current) return;
      finish(action, request.args.actionCount + 1);
    } catch (err) {
      if (!mountedRef.current) return;
      lastPressRef.current = null;
      const failure = normalizeLessonActionError(err);
      const stateBeforeRefresh = latestStateRef.current;
      let fresh: { state?: Record<string, unknown> } | null | undefined = null;
      if (failure.kind === 'no_answer') {
        // A failed look keeps the first lost action. It is still the one in doubt.
        lostRef.current = lostRef.current ?? request;
        setError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else if (
        failure.status === 409 &&
        failure.code !== 'surface_stale_conflict' &&
        callbacks.onRefreshSurfaceState
      ) {
        if (failure.kind === 'server_error') lostRef.current = null;
        pendingDraftRef.current = null;
        try {
          fresh = await callbacks.onRefreshSurfaceState(surfaceId);
          if (!mountedRef.current) return;
          if (fresh) {
            setError({ kind: failure.kind, message: failure.message });
          } else {
            setError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
          }
        } catch (refreshErr) {
          if (!mountedRef.current) return;
          const refreshFailure = normalizeLessonActionError(refreshErr);
          setError({ kind: refreshFailure.kind, message: refreshFailure.message });
        }
      } else {
        if (failure.kind === 'server_error') lostRef.current = null;
        if (failure.status === 409) pendingDraftRef.current = null;
        setError({ kind: failure.kind, message: failure.message });
      }
      recordFailure(fresh, stateBeforeRefresh);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
      }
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
    settling,
    error,
    announcement,
    setDraft,
    act,
    reset: (event) => act({ type: 'reset' }, event),
    announce,
  };
}
