/** React-free decisions used by `ProductionLessonWorkspace`. */
import type { UIMessage } from 'ai';
import type {
  CitationRecord,
  LessonProgressDTO,
  LessonViewMode,
  PersistedSurfaceDTO,
  StepWidgetLoadErrorDTO,
  StoredMessageStatus,
} from '@/lib/contracts';
import { extractClientSurfaceState } from '@/lib/a2ui/client-surface-utils';
import {
  applyNestedDraftPatch,
  decideStoredDraft,
  threeWayMergeDraftState,
  type DraftFieldConflict,
  type StoredSurfaceDraft,
} from '@/lib/a2ui/draft-sync';
import {
  patchMatchesServerState,
  type UnconfirmedDraftSend,
} from '@/lib/a2ui/step-resilience';
import { shouldApplyRevision } from '@/lib/a2ui/workspace-client';

type Patch = Record<string, unknown>;

/** The saved surface that a learner's unsaved edits were made against. */
export interface DraftBase {
  revision: number;
  state: Record<string, unknown>;
  authoredContentSha256?: string | null;
}

export function draftBaseFromSurface(surface: PersistedSurfaceDTO): DraftBase {
  return {
    revision: surface.revision,
    state: extractClientSurfaceState(surface),
    authoredContentSha256: surface.authoredContentSha256,
  };
}

/**
 * Merges incoming server surfaces with the surfaces already shown on screen, refusing to rewind
 * any surface to an older revision unless its authored content hash changed.
 */
export function selectNewestSurfaces(
  current: readonly PersistedSurfaceDTO[],
  incoming: readonly PersistedSurfaceDTO[],
  bases?: Readonly<Record<string, DraftBase>>
): PersistedSurfaceDTO[] {
  const currentById = new Map(current.map((s) => [s.surfaceId, s]));
  return incoming.map((candidate) => {
    const existing = currentById.get(candidate.surfaceId);
    if (!existing) return candidate;
    const contentChanged =
      Boolean(existing.authoredContentSha256) &&
      Boolean(candidate.authoredContentSha256) &&
      existing.authoredContentSha256 !== candidate.authoredContentSha256;
    if (contentChanged) return candidate;
    const baseRev = bases?.[candidate.surfaceId]?.revision;
    if (
      !shouldApplyRevision(existing.revision, candidate.revision) ||
      !shouldApplyRevision(baseRev, candidate.revision)
    ) {
      return existing;
    }
    return candidate;
  });
}

/**
 * Loads the Lesson session. Only POST may create the guest cookie, so a guest's first load needs
 * it. Signed-in loads and refreshes use GET.
 */
export async function requestLessonSession(
  lessonId: string,
  method: 'GET' | 'POST',
  options?: {
    ensureBeatId?: string | null;
    ensureBeatIndex?: number | null;
    fromQuestions?: boolean;
    fromLookup?: boolean;
    exam?: string | null;
    timeoutMs?: number;
  }
): Promise<{ status: number; body: unknown }> {
  const qs = new URLSearchParams({ lessonId });
  if (options?.exam) {
    qs.set('exam', options.exam);
  }
  if (options?.ensureBeatId) {
    qs.set('beatId', options.ensureBeatId);
  } else if (typeof options?.ensureBeatIndex === 'number' && Number.isInteger(options.ensureBeatIndex)) {
    qs.set('beatIndex', String(options.ensureBeatIndex));
  }
  if (options?.fromLookup) {
    qs.set('from', 'lookup');
  } else if (options?.fromQuestions) {
    qs.set('from', 'questions');
  }
  const signal =
    typeof options?.timeoutMs === 'number' &&
    options.timeoutMs > 0 &&
    typeof AbortSignal !== 'undefined' &&
    typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(options.timeoutMs)
      : undefined;
  const res = await fetch(`/api/lesson/session?${qs.toString()}`, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** The parts of a step change's answer that the workspace shows. */
export interface StepMoveBody extends Record<string, unknown> {
  progress?: LessonProgressDTO;
  lessonView?: LessonViewMode;
  quizQuestionIndex?: number;
  pinnedContentReleaseId?: string;
  surfaces?: PersistedSurfaceDTO[];
  stepSources?: CitationRecord[];
  messages?: UIMessage[];
  messageSeqs?: Record<string, number>;
  messageStatuses?: Record<string, StoredMessageStatus>;
  widgetErrors?: StepWidgetLoadErrorDTO[];
}

export type LinkedStepOutcome =
  | { kind: 'moved'; body: StepMoveBody }
  /** An assessment is running, so the step can be read but not saved. */
  | { kind: 'locked'; body: StepMoveBody }
  | { kind: 'failed' };

/**
 * Moves the Lesson to the step named in its address. Tries once more after a dropped connection or
 * a server error.
 */
export async function requestLinkedStep(
  sessionId: string,
  beatIndex: number,
  retryDelayMs = 500,
  options?: { fromQuestions?: boolean; exam?: string | null }
): Promise<LinkedStepOutcome> {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch('/api/lesson/progress', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        action: 'go_to_beat',
        beatIndex,
        ...(options?.fromQuestions ? { fromQuestions: true } : {}),
        ...(options?.exam ? { exam: options.exam } : {}),
      }),
    }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as StepMoveBody | null | undefined;
    if (res?.ok && body) return { kind: 'moved', body };
    if (res?.status === 403 && body?.error === 'assessment_lock_active') {
      return { kind: 'locked', body };
    }
    if (attempt === 2 || (res && res.status < 500)) return { kind: 'failed' };
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }
}

/**
 * The address of this Lesson without `?beat=`, `?step=`, `?view=`, and `?question=`, or `null`
 * when there is nothing to remove. Without this, a reload would send the learner back to the
 * linked step or quiz question.
 */
export function addressWithoutLinkedStep(
  lessonId: string,
  location: Pick<Location, 'pathname' | 'search' | 'hash'>
): string | null {
  if (location.pathname !== `/lessons/${encodeURIComponent(lessonId)}`) return null;
  const params = new URLSearchParams(location.search);
  if (
    !params.has('beat') &&
    !params.has('step') &&
    !params.has('view') &&
    !params.has('question') &&
    !params.has('from')
  ) {
    return null;
  }
  params.delete('beat');
  params.delete('step');
  params.delete('view');
  params.delete('question');
  params.delete('from');
  const query = params.toString();
  return `${location.pathname}${query ? `?${query}` : ''}${location.hash}`;
}

export interface ReconciledDraftConflict {
  surfaceId: string;
  currentRevision: number;
  currentState: Record<string, unknown>;
  currentSurface: PersistedSurfaceDTO;
  localPatch: Patch;
  conflicts: DraftFieldConflict[];
}

/**
 * Matches unsaved edits to the surfaces the server just returned. Edits that still apply stay in
 * `overlay` with the base they were made against. Real conflicts with a newer server revision are
 * reported in `conflicts` so a reload restores the conflict box immediately without sending a save.
 * The rest are listed in `discarded`.
 */
export function reconcileDrafts(params: {
  surfaces: PersistedSurfaceDTO[];
  overlay: Record<string, Patch>;
  bases: Record<string, DraftBase>;
  readStored: (surfaceId: string) => StoredSurfaceDraft | null;
  /** Surfaces that only failed to load. Their edits are kept. */
  failedSurfaceIds: ReadonlySet<string>;
  unconfirmedSendsBySurfaceId?: Record<string, ReadonlyArray<UnconfirmedDraftSend>>;
}): {
  overlay: Record<string, Patch>;
  bases: Record<string, DraftBase>;
  conflicts: Record<string, ReconciledDraftConflict>;
  discarded: string[];
  /** Whether edits were dropped because their content was replaced. */
  contentReplaced: boolean;
} {
  const overlay: Record<string, Patch> = {};
  const bases: Record<string, DraftBase> = {};
  const conflicts: Record<string, ReconciledDraftConflict> = {};
  const discarded: string[] = [];
  let contentReplaced = false;

  for (const surface of params.surfaces) {
    const id = surface.surfaceId;
    const server = draftBaseFromSurface(surface);
    let draft: { patch: Patch; dirty: boolean; base: DraftBase } | null = null;
    if (params.overlay[id] && params.bases[id]) {
      draft = { patch: params.overlay[id], dirty: true, base: params.bases[id] };
    } else {
      const stored = params.readStored(id);
      if (stored) {
        draft = {
          patch: stored.patch,
          dirty: stored.dirty,
          base: {
            revision: stored.baseRevision,
            state: Object.keys(stored.baseState).length > 0 ? stored.baseState : server.state,
            authoredContentSha256: stored.authoredContentSha256,
          },
        };
      }
    }

    const decision = decideStoredDraft(
      draft && {
        patch: draft.patch,
        dirty: draft.dirty,
        authoredContentSha256: draft.base.authoredContentSha256,
        baseState: draft.base.state,
      },
      server
    );
    if (draft && decision === 'restore') {
      overlay[id] = draft.patch;
      bases[id] = draft.base;
      if (draft.base.revision < server.revision) {
        const outcome = resolveSaveConflict({
          base: draft.base,
          patch: draft.patch,
          server,
          unconfirmedSends: params.unconfirmedSendsBySurfaceId?.[id],
        });
        if (outcome.kind === 'conflict') {
          conflicts[id] = {
            surfaceId: id,
            currentRevision: server.revision,
            currentState: server.state,
            currentSurface: surface,
            localPatch: draft.patch,
            conflicts: outcome.conflicts,
          };
        }
      }
      continue;
    }
    bases[id] = server;
    if (draft) discarded.push(id);
    if (decision === 'purge') contentReplaced = true;
  }

  for (const id of Object.keys(params.overlay)) {
    if (bases[id]) continue;
    if (params.failedSurfaceIds.has(id)) {
      overlay[id] = params.overlay[id];
      if (params.bases[id]) bases[id] = params.bases[id];
    } else {
      discarded.push(id);
      contentReplaced = true;
    }
  }

  return { overlay, bases, conflicts, discarded, contentReplaced };
}

export type SaveConflictOutcome =
  | { kind: 'content-replaced' }
  | { kind: 'already-saved' }
  | { kind: 'resend'; patch: Patch }
  | { kind: 'conflict'; conflicts: DraftFieldConflict[] };

/**
 * Decides what to do after a 409 on a draft save. `patch` is the learner's latest edit.
 * When `unconfirmedSends` contains a save from THIS page whose reply was lost and whose written
 * fields match `server.state`, that save is treated as the effective base so a page never
 * conflicts with its own lost-reply edit.
 */
export function resolveSaveConflict(params: {
  base: DraftBase;
  patch: Patch;
  server: DraftBase;
  unconfirmedSends?: ReadonlyArray<UnconfirmedDraftSend>;
}): SaveConflictOutcome {
  const decision = decideStoredDraft(
    {
      patch: params.patch,
      dirty: true,
      authoredContentSha256: params.base.authoredContentSha256,
      baseState: params.base.state,
    },
    params.server
  );
  if (decision === 'purge') return { kind: 'content-replaced' };
  if (decision === 'adopt-server') return { kind: 'already-saved' };

  let effectiveBaseState = params.base.state;
  const localState = applyNestedDraftPatch(params.base.state, params.patch);
  if (params.unconfirmedSends && params.unconfirmedSends.length > 0) {
    // Check newest unconfirmed send first; if every field it wrote matches the server,
    // the server's version is THIS page's own lost-reply commit (possibly plus disjoint edits).
    for (let i = params.unconfirmedSends.length - 1; i >= 0; i -= 1) {
      const sent = params.unconfirmedSends[i];
      if (patchMatchesServerState(sent.patch, sent.expectedState, params.server.state)) {
        effectiveBaseState = sent.expectedState;
        break;
      }
    }
  }

  const merge = threeWayMergeDraftState({
    baseState: effectiveBaseState,
    localState,
    serverState: params.server.state,
  });
  if (merge.hasConflicts) return { kind: 'conflict', conflicts: merge.conflicts };
  return Object.keys(merge.mergedPatch).length > 0
    ? { kind: 'resend', patch: merge.mergedPatch }
    : { kind: 'already-saved' };
}

export type DraftPatch409Outcome =
  | { kind: 'stale-retry' }
  | { kind: 'stale-ignore' }
  | { kind: 'adopt-server' }
  | SaveConflictOutcome;

/**
 * Decides what to do when an in-flight draft PATCH returns 409.
 *
 * Accounts for `baseNow` advancing past `baseAtStart` while the PATCH was in flight (for example,
 * a local Run/Send/Reset RPC committed on this tab and the learner then made new edits on top of
 * `baseNow`):
 * - If `server.revision <= baseNow.revision` (and content hash did not change), the 409 response
 *   is already on screen or older, so we never run `resolveSaveConflict` or clear `latestPatch`.
 * - If `server.revision > baseNow.revision`, `latestPatch` was built on top of `baseNow`, so
 *   `resolveSaveConflict` runs against `baseNow` rather than the stale `baseAtStart`.
 */
export function resolveDraftPatch409(params: {
  baseAtStart: DraftBase;
  baseNow: DraftBase;
  server: DraftBase;
  latestPatch: Patch | undefined;
  resolvingConflict?: boolean;
  unconfirmedSends?: ReadonlyArray<UnconfirmedDraftSend>;
}): DraftPatch409Outcome {
  const baseAdvancedLocally =
    !params.resolvingConflict && params.baseNow.revision > params.baseAtStart.revision;
  const sameContent =
    !params.baseNow.authoredContentSha256 ||
    !params.server.authoredContentSha256 ||
    params.baseNow.authoredContentSha256 === params.server.authoredContentSha256;
  const serverOlderThanBaseNow = sameContent && params.server.revision < params.baseNow.revision;

  if (
    serverOlderThanBaseNow ||
    (baseAdvancedLocally && sameContent && params.server.revision <= params.baseNow.revision)
  ) {
    return params.latestPatch ? { kind: 'stale-retry' } : { kind: 'stale-ignore' };
  }
  if (!params.latestPatch) {
    return !sameContent || params.server.revision >= params.baseNow.revision
      ? { kind: 'adopt-server' }
      : { kind: 'stale-ignore' };
  }
  const effectiveBase = baseAdvancedLocally ? params.baseNow : params.baseAtStart;
  const unconfirmedSends = baseAdvancedLocally
    ? params.unconfirmedSends?.filter((entry) => entry.baseRevision >= effectiveBase.revision)
    : params.unconfirmedSends;
  return resolveSaveConflict({
    base: effectiveBase,
    patch: params.latestPatch,
    server: params.server,
    unconfirmedSends,
  });
}

/** Whether a refreshed conversation holds a message that was not there before it was sent. */
export function learnerMessageWasSaved(
  before: UIMessage[],
  after: UIMessage[],
  text: string
): boolean {
  const count = (messages: UIMessage[]) =>
    messages.filter(
      (m) =>
        m.role === 'user' &&
        m.parts.some((p) => p.type === 'text' && p.text.trim() === text.trim())
    ).length;
  return count(after) > count(before);
}

export interface ResolveStepPrimaryButtonInput {
  /** Current lesson view (`'step'` is the normal Step view; fix-round button only applies on `'step'`). */
  lessonView: 'step' | 'quiz' | 'complete';
  /** 0-based index of the current Step. */
  currentBeatIndex: number;
  /** Total number of Steps in this Lesson (e.g. 4). */
  totalBeats: number;
  /** Present when the current Step is the active Step of an open Fix Round (#165). */
  fixStepAction: {
    label: string;
    isLastFix: boolean;
    busy?: boolean;
  } | null;
  /** True when the Lesson's quiz was finished and graded, and no retake is in progress (#152). */
  hasFinishedQuiz: boolean;
  progressBusy?: boolean;
  assessmentLocked?: boolean;
}

export type StepPrimaryButtonAction =
  | {
      kind: 'fix_round';
      label: string;
      testId: 'step-next-fix-button';
      isLastFix: boolean;
      disabled: boolean;
      showAssessmentLockHelper: false;
    }
  | {
      kind: 'see_quiz_result';
      label: 'See your quiz result';
      testId: 'take-quiz-button';
      quizAction: 'see-result';
      disabled: boolean;
      showAssessmentLockHelper: boolean;
    }
  | {
      kind: 'next_step';
      label: 'Next step';
      testId: 'step-next-button';
      disabled: boolean;
      showAssessmentLockHelper: false;
    }
  | {
      kind: 'take_quiz';
      label: 'Take the quiz';
      testId: 'take-quiz-button';
      quizAction: 'take-quiz';
      disabled: boolean;
      showAssessmentLockHelper: boolean;
    };

/**
 * Pure 3-entry priority resolver for the single bottom-right primary button on a Step (#190):
 * 1. In the Step of the current fix -> the button of the round (#165)
 * 2. On the last Step (Step 4) after a finished quiz -> "See your quiz result" (#152)
 * 3. "Next step" (Steps 1..N-1) or "Take the quiz" (last Step)
 *
 * Always resolves to strictly one primary button action.
 */
export function resolveStepPrimaryButtonAction(
  input: ResolveStepPrimaryButtonInput
): StepPrimaryButtonAction {
  const progressBusy = Boolean(input.progressBusy);
  const assessmentLocked = Boolean(input.assessmentLocked);
  const isLastStep = input.currentBeatIndex >= Math.max(1, input.totalBeats) - 1;

  // 1. In the Step of the current fix, the button of the round (#165)
  if (input.lessonView === 'step' && input.fixStepAction) {
    return {
      kind: 'fix_round',
      label: input.fixStepAction.label,
      testId: 'step-next-fix-button',
      isLastFix: input.fixStepAction.isLastFix,
      disabled: progressBusy || Boolean(input.fixStepAction.busy) || assessmentLocked,
      showAssessmentLockHelper: false,
    };
  }

  // 2. On Step 4 (last Step) after a finished quiz, "See your quiz result" (#152)
  if (isLastStep && input.hasFinishedQuiz) {
    return {
      kind: 'see_quiz_result',
      label: 'See your quiz result',
      testId: 'take-quiz-button',
      quizAction: 'see-result',
      disabled: progressBusy || assessmentLocked,
      showAssessmentLockHelper: assessmentLocked,
    };
  }

  // 3. "Next step" (Steps 1..N-1) or "Take the quiz" (last Step), as today
  if (!isLastStep) {
    return {
      kind: 'next_step',
      label: 'Next step',
      testId: 'step-next-button',
      disabled: progressBusy,
      showAssessmentLockHelper: false,
    };
  }

  return {
    kind: 'take_quiz',
    label: 'Take the quiz',
    testId: 'take-quiz-button',
    quizAction: 'take-quiz',
    disabled: progressBusy || assessmentLocked,
    showAssessmentLockHelper: assessmentLocked,
  };
}
