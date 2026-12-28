/**
 * React-free logic behind the Debrief workspace: request bodies, which drafts survive a reload or a
 * conflict, and whether a Tutor message was saved.
 */
import type { UIMessage } from 'ai';
import type {
  DataQuestionFocusPayload,
  PersistedSurfaceDTO,
  RpcRequest,
  SurfaceStatePatchRequest,
  TutorRequestBody,
  WidgetActionEvent,
} from '@/lib/contracts';
import {
  buildSurfaceProjections,
  extractClientSurfaceState,
} from '@/lib/a2ui/client-surface-utils';
import type { SavedDebriefFocus } from '@/lib/tutor/composer-storage';
import { decideStoredDraft, type StoredSurfaceDraft } from '@/lib/a2ui/draft-sync';

type DraftOverlay = Record<string, Record<string, unknown>>;

/** The saved surface that a draft's edits were made against. */
export interface DraftBase {
  revision: number;
  state: Record<string, unknown>;
  /** `undefined` means unknown, which skips the server's changed-content check. */
  authoredContentSha256?: string | null;
}

export function draftBaseFromSurface(surface: PersistedSurfaceDTO): DraftBase {
  return {
    revision: surface.revision,
    state: extractClientSurfaceState(surface),
    authoredContentSha256: surface.authoredContentSha256,
  };
}

export function buildDebriefTutorBody(params: {
  sessionId: string;
  logicalTurnId: string;
  retry: boolean;
  submissionId?: string;
  widgetEvent?: WidgetActionEvent;
  userMessage: UIMessage | null;
  surfaces: PersistedSurfaceDTO[];
  dirtyDraftOverlay: DraftOverlay;
  focusItemPosition: number | null;
}): TutorRequestBody {
  const projections = buildSurfaceProjections(params.surfaces, params.dirtyDraftOverlay);
  return {
    sessionId: params.sessionId,
    logicalTurnId: params.logicalTurnId,
    retry: params.retry,
    ...(params.submissionId ? { submissionId: params.submissionId } : {}),
    ...(params.widgetEvent ? { widgetEvent: params.widgetEvent } : {}),
    ...(params.focusItemPosition !== null
      ? { focusItemPosition: params.focusItemPosition }
      : {}),
    ...(projections.length > 0 ? { surfaceProjections: projections } : {}),
    messages: params.userMessage ? [params.userMessage] : [],
  };
}

/** The last reply on the page. */
export function lastReplyId(messages: readonly UIMessage[]): string | null {
  return messages.findLast((m) => m.role === 'assistant')?.id ?? null;
}

/**
 * The question the card belongs on when the last reply moved it while this page was away. Null when
 * there is nothing to catch up on, or when the Learner chose this question after that reply.
 */
export function missedCardMove(params: {
  saved: SavedDebriefFocus | undefined;
  cardPosition: number | null;
  messages: readonly UIMessage[];
}): number | null {
  const { saved, cardPosition, messages } = params;
  if (!saved || cardPosition === null || saved.itemPosition !== cardPosition) return null;
  if (saved.afterMessageId === undefined) return null;
  const reply = messages.findLast((m) => m.role === 'assistant');
  if (!reply || reply.id === saved.afterMessageId) return null;
  for (const part of reply.parts) {
    if (part.type !== 'data-question-focus') continue;
    const move = part.data as DataQuestionFocusPayload;
    return move.from === cardPosition ? move.to : null;
  }
  return null;
}

/**
 * The message for a widget's "discuss" button. The submission id stays inside `widgetEvent`: sent at
 * the top level it links the submission to one turn, and a second click is rejected.
 */
export function buildCheckpointMessage(event: WidgetActionEvent): {
  text: string;
  extra: { submissionId?: string; widgetEvent: WidgetActionEvent };
} {
  return {
    text:
      typeof event.context.prompt === 'string'
        ? event.context.prompt
        : `Review my practice submission on ${event.surfaceId} (${event.name}).`,
    extra: { widgetEvent: event },
  };
}

export function buildSurfacePatchBody(params: {
  sessionId: string;
  expectedRevision: number;
  base: DraftBase;
  patch: Record<string, unknown>;
  activeStageTab?: boolean;
}): SurfaceStatePatchRequest {
  return {
    sessionId: params.sessionId,
    expectedRevision: params.expectedRevision,
    ...(params.base.authoredContentSha256 !== undefined
      ? { expectedAuthoredContentSha256: params.base.authoredContentSha256 }
      : {}),
    patch: params.patch,
    baseState: params.base.state,
    ...(params.activeStageTab !== undefined ? { activeStageTab: params.activeStageTab } : {}),
  };
}

export function buildSurfaceRpcBody(params: {
  sessionId: string;
  contentReleaseId: string;
  surface: PersistedSurfaceDTO | undefined;
  request: Omit<RpcRequest, 'sessionId'>;
}) {
  const sha = params.surface?.authoredContentSha256;
  return {
    sessionId: params.sessionId,
    ...params.request,
    ...(sha !== undefined ? { expectedAuthoredContentSha256: sha } : {}),
    ...(params.contentReleaseId ? { expectedContentReleaseId: params.contentReleaseId } : {}),
  };
}

/**
 * Which drafts to keep when the server's surfaces are loaded. A draft in memory is newer than its
 * stored copy, so it wins. `drop` lists drafts to delete from memory and storage.
 */
export function planDraftRestore(params: {
  surfaces: PersistedSurfaceDTO[];
  overlay: DraftOverlay;
  bases: Record<string, DraftBase>;
  readStored: (surfaceId: string) => StoredSurfaceDraft | null;
}): { overlay: DraftOverlay; bases: Record<string, DraftBase>; drop: string[] } {
  const overlay: DraftOverlay = {};
  const bases: Record<string, DraftBase> = {};
  const drop: string[] = [];

  for (const surface of params.surfaces) {
    const id = surface.surfaceId;
    const serverBase = draftBaseFromSurface(surface);
    const stored = params.readStored(id);
    const memoryPatch = params.overlay[id];
    const draftBase: DraftBase =
      memoryPatch && params.bases[id]
        ? params.bases[id]
        : stored
          ? {
              revision: stored.baseRevision,
              state:
                Object.keys(stored.baseState).length > 0 ? stored.baseState : serverBase.state,
              authoredContentSha256: stored.authoredContentSha256,
            }
          : serverBase;
    const patch = memoryPatch ?? stored?.patch;
    const draft = patch
      ? {
          patch,
          dirty: memoryPatch ? true : Boolean(stored?.dirty),
          authoredContentSha256: draftBase.authoredContentSha256,
        }
      : null;

    if (draft && decideStoredDraft(draft, serverBase) === 'restore') {
      overlay[id] = draft.patch;
      bases[id] = draftBase;
    } else {
      bases[id] = serverBase;
      if (draft) drop.push(id);
    }
  }
  return { overlay, bases, drop };
}

/**
 * Whether a widget action that succeeded also saved the draft. Answering a quick check or choosing
 * a scenario option uses the draft up. Other actions save only part of it, so keep whatever the
 * server does not have. An edit made while the action was running is always kept.
 */
export function shouldClearDraftAfterRpc(params: {
  usesUpDraft: boolean;
  draftChangedSinceStart: boolean;
  patch: Record<string, unknown> | undefined;
  serverState: Record<string, unknown>;
}): boolean {
  if (!params.patch || params.draftChangedSinceStart) return false;
  if (params.usesUpDraft) return true;
  return (
    decideStoredDraft({ patch: params.patch, dirty: true }, { state: params.serverState }) ===
    'adopt-server'
  );
}

function plainText(message: UIMessage): string {
  return (message.parts ?? [])
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n')
    .trim();
}

/** Whether the refetched conversation holds the message just sent, not an older identical one. */
export function wasMessageSaved(
  serverMessages: UIMessage[],
  idsBeforeSend: ReadonlySet<string>,
  text: string
): boolean {
  return serverMessages.some(
    (m) => m.role === 'user' && !idsBeforeSend.has(m.id) && plainText(m) === text.trim()
  );
}
