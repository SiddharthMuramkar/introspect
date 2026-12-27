/** React-free decisions used by `ProductionLessonWorkspace`. */
import type { UIMessage } from 'ai';
import type {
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
 * Loads the Lesson session. Only POST may create the guest cookie, so a guest's first load needs
 * it. Signed-in loads and refreshes use GET.
 */
export async function requestLessonSession(
  lessonId: string,
  method: 'GET' | 'POST',
  options?: {
    ensureBeatId?: string | null;
    ensureBeatIndex?: number | null;
    timeoutMs?: number;
  }
): Promise<{ status: number; body: unknown }> {
  const qs = new URLSearchParams({ lessonId });
  if (options?.ensureBeatId) {
    qs.set('beatId', options.ensureBeatId);
  } else if (typeof options?.ensureBeatIndex === 'number' && Number.isInteger(options.ensureBeatIndex)) {
    qs.set('beatIndex', String(options.ensureBeatIndex));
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
  retryDelayMs = 500
): Promise<LinkedStepOutcome> {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch('/api/lesson/progress', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex }),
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
 * The address of this Lesson without `?beat=` and `?step=`, or `null` when there is nothing to
 * remove. Without this, a reload would send the learner back to the linked step.
 */
export function addressWithoutLinkedStep(
  lessonId: string,
  location: Pick<Location, 'pathname' | 'search' | 'hash'>
): string | null {
  if (location.pathname !== `/lessons/${encodeURIComponent(lessonId)}`) return null;
  const params = new URLSearchParams(location.search);
  if (!params.has('beat') && !params.has('step')) return null;
  params.delete('beat');
  params.delete('step');
  const query = params.toString();
  return `${location.pathname}${query ? `?${query}` : ''}${location.hash}`;
}

/**
 * Matches unsaved edits to the surfaces the server just returned. Edits that still apply stay in
 * `overlay` with the base they were made against. The rest are listed in `discarded`.
 */
export function reconcileDrafts(params: {
  surfaces: PersistedSurfaceDTO[];
  overlay: Record<string, Patch>;
  bases: Record<string, DraftBase>;
  readStored: (surfaceId: string) => StoredSurfaceDraft | null;
  /** Surfaces that only failed to load. Their edits are kept. */
  failedSurfaceIds: ReadonlySet<string>;
}): {
  overlay: Record<string, Patch>;
  bases: Record<string, DraftBase>;
  discarded: string[];
  /** Whether edits were dropped because their content was replaced. */
  contentReplaced: boolean;
} {
  const overlay: Record<string, Patch> = {};
  const bases: Record<string, DraftBase> = {};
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
      },
      server
    );
    if (draft && decision === 'restore') {
      overlay[id] = draft.patch;
      bases[id] = draft.base;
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

  return { overlay, bases, discarded, contentReplaced };
}

export type SaveConflictOutcome =
  | { kind: 'content-replaced' }
  | { kind: 'already-saved' }
  | { kind: 'resend'; patch: Patch }
  | { kind: 'conflict'; conflicts: DraftFieldConflict[] };

/** Decides what to do after a 409 on a draft save. `patch` is the learner's latest edit. */
export function resolveSaveConflict(params: {
  base: DraftBase;
  patch: Patch;
  server: DraftBase;
}): SaveConflictOutcome {
  const decision = decideStoredDraft(
    {
      patch: params.patch,
      dirty: true,
      authoredContentSha256: params.base.authoredContentSha256,
    },
    params.server
  );
  if (decision === 'purge') return { kind: 'content-replaced' };
  if (decision === 'adopt-server') return { kind: 'already-saved' };

  const merge = threeWayMergeDraftState({
    baseState: params.base.state,
    localState: applyNestedDraftPatch(params.base.state, params.patch),
    serverState: params.server.state,
  });
  if (merge.hasConflicts) return { kind: 'conflict', conflicts: merge.conflicts };
  return Object.keys(merge.mergedPatch).length > 0
    ? { kind: 'resend', patch: merge.mergedPatch }
    : { kind: 'already-saved' };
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
