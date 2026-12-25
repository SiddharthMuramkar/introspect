/**
 * React-free helpers shared by the Lesson and Debrief workspaces: reading a Tutor reply, turning
 * error responses into learner text, and saving widget drafts in order.
 */
import type { ActiveAssessmentAttemptSummary } from '@/lib/assessments/types';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataTurnStatusPayload,
  DataWidgetFallbackPayload,
} from '@/lib/contracts';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import type { DependencyDegradationMode } from '@/lib/limits/degradation';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ============================================================================
// Tutor reply stream
// ============================================================================

export interface TutorStreamHandlers {
  /** The whole reply so far, not just the newest piece. */
  onText?: (replySoFar: string) => void;
  onCitations?: (citations: CitationRecord[]) => void;
  onSurface?: (payload: DataA2uiPayload) => void;
  onWidgetFallback?: (payload: DataWidgetFallbackPayload) => void;
}

export interface TutorStreamResult {
  /**
   * The server sends this once, after it has saved the turn. Check its `status` too: an
   * `incomplete_*` turn is saved but needs a Retry.
   *
   * `null` means nothing confirmed the save: dropped connection, server error, or a stopped turn.
   * Treat the turn as not saved, but refetch before removing the learner's message, because the
   * connection can also drop between the save and this frame.
   */
  turnStatus: DataTurnStatusPayload | null;
  /** Learner-facing text from the server's `error` frame, if one arrived. */
  errorText: string | null;
}

/**
 * Reads a `POST /api/tutor` event stream to its end, including a last frame with no trailing
 * newline.
 *
 * A malformed frame, or a handler that throws, is skipped: one bad frame must not hide the turn
 * status. Rejects when the connection fails or is aborted before the status arrives. After the
 * status the turn is saved, so a later failure is ignored.
 */
export async function readTutorStream(
  body: ReadableStream<Uint8Array>,
  handlers: TutorStreamHandlers = {}
): Promise<TutorStreamResult> {
  const result: TutorStreamResult = { turnStatus: null, errorText: null };
  let reply = '';

  const handleLine = (line: string) => {
    if (!line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') return;
    try {
      const chunk = JSON.parse(raw) as unknown;
      if (!isRecord(chunk)) return;
      if (chunk.type === 'text-delta' && typeof chunk.delta === 'string') {
        reply += chunk.delta;
        handlers.onText?.(reply);
      } else if (chunk.type === 'error' && typeof chunk.errorText === 'string') {
        result.errorText = chunk.errorText;
      } else if (!isRecord(chunk.data)) {
        return;
      } else if (chunk.type === 'data-turn-status') {
        result.turnStatus = chunk.data as unknown as DataTurnStatusPayload;
      } else if (chunk.type === 'data-citation' && Array.isArray(chunk.data.citations)) {
        handlers.onCitations?.(chunk.data.citations as CitationRecord[]);
      } else if (chunk.type === 'data-a2ui') {
        handlers.onSurface?.(chunk.data as unknown as DataA2uiPayload);
      } else if (chunk.type === 'data-widget-fallback') {
        handlers.onWidgetFallback?.(chunk.data as unknown as DataWidgetFallbackPayload);
      }
    } catch {
      // Skip this frame and keep reading.
    }
  };

  const reader = body.getReader();
  const decoder = new TextDecoder();
  // The server writes each frame as one `data:` line, so lines are the unit, not blank-line blocks.
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = done ? '' : (lines.pop() ?? '');
      lines.forEach(handleLine);
      if (done) break;
    }
  } catch (err) {
    if (!result.turnStatus) throw err;
  } finally {
    reader.releaseLock();
  }
  return result;
}

// ============================================================================
// Error responses
// ============================================================================

/**
 * `turnError` text when `readTutorStream` returned neither `turnStatus` nor `errorText` and the
 * learner did not stop the reply. Written for a first send. On a Retry the message is already
 * saved, so bring back the Retry banner instead.
 */
export const TUTOR_REPLY_INTERRUPTED_MESSAGE =
  "The connection was interrupted before the Tutor finished. Your message wasn't sent — try again.";

const CONTENT_CHANGED_MESSAGE =
  'This activity changed since you opened it. Check the latest version, then try again.';
const ALREADY_SENT_MESSAGE = 'The Tutor already has this message. Send a new one to keep going.';

/** Codes whose server text is a bare code or written for developers. */
const ERROR_TEXT_BY_CODE = new Map<unknown, string>([
  [
    'assessment_lock_active',
    'Assessment lock active: finish or abandon your active assessment first.',
  ],
  ['revision_conflict', CONTENT_CHANGED_MESSAGE],
  ['surface_stale_conflict', CONTENT_CHANGED_MESSAGE],
  ['submission_payload_mismatch', 'An answer was already saved for this activity.'],
  [
    'TURN_LOCK_CONFLICT',
    'The Tutor is already working on a reply. Wait for it to finish, or stop it, then try again.',
  ],
  ['SUBMISSION_ALREADY_LINKED', ALREADY_SENT_MESSAGE],
  ['LOGICAL_TURN_ALREADY_LINKED', ALREADY_SENT_MESSAGE],
  ['LOGICAL_TURN_ALREADY_USED', ALREADY_SENT_MESSAGE],
  ['PAYLOAD_TOO_LARGE', 'That message is too long. Shorten it, then try again.'],
]);

const MACHINE_CODE_RE = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/;

/**
 * Learner-facing text for a failed response. Use it wherever a workspace shows or throws
 * `body.error`. Known codes get their own text, an unknown bare code becomes `fallback`, and
 * anything else follows `extractClientErrorMessage`.
 */
export function describeRequestError(body: unknown, fallback: string, status?: number): string {
  if (isRecord(body)) {
    const known = ERROR_TEXT_BY_CODE.get(body.code) ?? ERROR_TEXT_BY_CODE.get(body.error);
    if (known) return known;
  }
  const text = extractClientErrorMessage(body, fallback, status);
  return MACHINE_CODE_RE.test(text) ? fallback : text;
}

export interface DegradationNoticeState {
  mode: DependencyDegradationMode;
  message: string | null;
  retryAfterSeconds: number | null;
}

/** A record, not a list, so a new mode fails the type check until it is added here. */
const DEGRADATION_MODES: Record<DependencyDegradationMode, true> = {
  lithosai_unavailable: true,
  quota_exceeded: true,
  guest_limit_reached: true,
  spend_cap_reached: true,
  answer_disclosure_paused: true,
  pinecone_unavailable: true,
  pinecone_ru_capped: true,
  neon_unavailable: true,
  auth_provider_unavailable: true,
};

/**
 * Reads the notice for `DegradationNotice` from a 429 or 503 body. Returns `null` when the body
 * names no known mode; show `describeRequestError` text instead.
 */
export function extractDegradationNotice(body: unknown): DegradationNoticeState | null {
  if (!isRecord(body)) return null;
  const mode = body.degradationMode;
  if (
    typeof mode !== 'string' ||
    !Object.prototype.hasOwnProperty.call(DEGRADATION_MODES, mode)
  ) {
    return null;
  }
  return {
    mode: mode as DependencyDegradationMode,
    message: typeof body.error === 'string' ? body.error : null,
    retryAfterSeconds:
      typeof body.retryAfterSeconds === 'number' && Number.isFinite(body.retryAfterSeconds)
        ? body.retryAfterSeconds
        : null,
  };
}

/**
 * Reads the active **Unassisted** attempt from a 403 body so the workspace can show its lock
 * banner. Returns `null` for any other 403. The body has no times, so `startedAt` is "now" and the
 * expiry fields are `null`; `/api/assessments/gate-status` has the real ones.
 */
export function extractAssessmentLockFrom403(
  body: unknown
): ActiveAssessmentAttemptSummary | null {
  if (!isRecord(body) || body.error !== 'assessment_lock_active') return null;
  if (typeof body.attemptId !== 'string' || typeof body.resumeUrl !== 'string') return null;
  return {
    attemptId: body.attemptId,
    formId: typeof body.formId === 'string' ? body.formId : '',
    formKind: body.formKind === 'mock_exam' ? 'mock_exam' : 'topic_test',
    topicId: typeof body.topicId === 'string' ? body.topicId : null,
    title: typeof body.title === 'string' ? body.title : 'Active assessment',
    resumeUrl: body.resumeUrl,
    startedAt: new Date().toISOString(),
    expiresAt: null,
    remainingSeconds: null,
  };
}

// ============================================================================
// Draft saves
// ============================================================================

/**
 * Whether a surface from a save or RPC response may replace the one on screen. Equal revisions
 * apply, because a replayed response is still current.
 *
 * Do not use it when the whole session is loaded or a Lesson Quiz is retaken: those replace
 * surfaces outright, and a fresh surface can start again at revision 1.
 */
export function shouldApplyRevision(
  current: number | null | undefined,
  incoming: number
): boolean {
  return current === null || current === undefined || incoming >= current;
}

export interface SurfaceSaveSerializer {
  /**
   * Runs `save` now, synchronously, when the surface has no save in flight. Otherwise `save`
   * becomes the one follow-up that runs when the current save settles, replacing a follow-up that
   * was already waiting. `save` must therefore read the latest patch and base revision when it is
   * called, not when it is created.
   *
   * `version` is the draft version being saved. A request for the version already in flight is not
   * queued. Leave it out for a save that must not be skipped this way, such as "Keep my edit".
   *
   * The promise settles with the save that covers this request, and rejects if that save rejects.
   * A failed save does not block its follow-up.
   *
   * Never await `request` for the same surface inside `save`: it would wait for itself. To send
   * again after a clean merge, call the save function directly.
   */
  request(surfaceId: string, save: () => Promise<void>, version?: number): Promise<void>;
  /**
   * Whether a save is in flight for the surface, or for exactly `version` when given. On
   * `pagehide`, skip surfaces whose current version is in flight and flush the rest directly: a
   * queued follow-up would never run.
   */
  isSaving(surfaceId: string, version?: number): boolean;
}

/**
 * Keeps draft saves for one surface in order: one in flight and at most one waiting. Without this,
 * typing during a slow save sends a second one with a stale revision, and the learner gets a
 * conflict with their own edit. Different surfaces save independently.
 *
 * Create one per workspace and keep it in a ref.
 */
export function createSurfaceSaveSerializer(): SurfaceSaveSerializer {
  interface Lane {
    version: number | undefined;
    done: Promise<void>;
    next: { save: () => Promise<void>; version: number | undefined; done: Promise<void> } | null;
  }
  const lanes = new Map<string, Lane>();

  const start = (
    surfaceId: string,
    save: () => Promise<void>,
    version: number | undefined
  ): Promise<void> => {
    const run = async () => {
      try {
        await save();
      } finally {
        // A waiting follow-up takes over the lane itself.
        if (!lane.next) lanes.delete(surfaceId);
      }
    };
    const lane: Lane = { version, done: Promise.resolve(), next: null };
    lanes.set(surfaceId, lane);
    lane.done = run();
    return lane.done;
  };

  return {
    request(surfaceId, save, version) {
      const lane = lanes.get(surfaceId);
      if (!lane) return start(surfaceId, save, version);
      if (version !== undefined && lane.version === version) return lane.done;
      if (lane.next) {
        lane.next.save = save;
        lane.next.version = version;
        return lane.next.done;
      }
      const startNext = () => {
        const next = lane.next!;
        return start(surfaceId, next.save, next.version);
      };
      lane.next = { save, version, done: lane.done.then(startNext, startNext) };
      return lane.next.done;
    },
    isSaving(surfaceId, version) {
      const lane = lanes.get(surfaceId);
      return lane !== undefined && (version === undefined || lane.version === version);
    },
  };
}
