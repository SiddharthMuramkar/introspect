import {
  isBrowserDraftStorageLocked,
  purgeBrowserDraftStorage,
} from '@/lib/auth/client-storage';

/**
 * Shared prefix matched by `src/lib/auth/client-storage.ts` (`introspect:`)
 * so sign-out or account change purges every learner/session/surface draft.
 */
export const BROWSER_DRAFT_PREFIX = 'introspect:draft:' as const;
export const ACTIVE_LEARNER_STORAGE_KEY = 'introspect:active_learner_id' as const;
/** Holds the active learner's ID while that learner is a guest. */
const ACTIVE_GUEST_STORAGE_KEY = 'introspect:active_guest_id' as const;
export const LESSON_COMPOSER_PREFIX = 'introspect:composer:lesson:' as const;

/**
 * Tutor-owned or server-computed fields that never conflict with learner drafts:
 * server values always win for these keys during 3-way merge.
 */
const SERVER_OWNED_MERGE_KEYS = new Set([
  'tutorAnnotation',
  'diagnostics',
  'otherStepDiagnostics',
  'highlightLines',
  'referenceDiff',
  'validationStale',
  'citations',
  'hint',
  'activeTraceNodeIds',
  'activeTraceEdgeIds',
  'explanationNote',
  'highlightStepIndex',
  'lastRun',
  'lastValidation',
  'machine',
  'machinesByBeat',
  'grading',
  'firstAttempt',
  'maxAttempts',
  'options',
  'nodes',
  'edges',
  'participants',
  'messages',
  'stages',
  'currentStage',
  'stageCount',
  'activeStageNumber',
  'remainingStageRange',
  'checkId',
  'checkKind',
  'excludedFromMastery',
  'archetype',
  'tableVersion',
  'initialVariables',
  'initialConfig',
  'layout',
  'lab',
  'finishedExample',
  'lastLearnerTabId',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function canonicalDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!canonicalDeepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const k of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!canonicalDeepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

export interface DraftFieldConflict {
  path: string;
  baseValue: unknown;
  localValue: unknown;
  serverValue: unknown;
}

export interface ThreeWayMergeResult {
  hasConflicts: boolean;
  /** Resulting full state (keeps learner's local values on conflicted fields so text is never lost). */
  mergedState: Record<string, unknown>;
  /** Patch containing only the fields where mergedState differs from serverState. */
  mergedPatch: Record<string, unknown>;
  conflicts: DraftFieldConflict[];
}

/**
 * Applies a partial nested patch onto a base state non-destructively (returns a new object).
 */
export function applyNestedDraftPatch(
  base: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue;
    if (isPlainObject(val) && isPlainObject(out[key])) {
      out[key] = applyNestedDraftPatch(out[key] as Record<string, unknown>, val);
    } else {
      out[key] = structuredClone(val);
    }
  }
  return out;
}

function diffFromServer(
  serverObj: Record<string, unknown>,
  mergedObj: Record<string, unknown>
): Record<string, unknown> {
  const diff: Record<string, unknown> = {};
  for (const [key, mergedVal] of Object.entries(mergedObj)) {
    if (SERVER_OWNED_MERGE_KEYS.has(key)) continue;
    const serverVal = serverObj[key];
    if (canonicalDeepEqual(serverVal, mergedVal)) continue;
    if (isPlainObject(serverVal) && isPlainObject(mergedVal)) {
      const nested = diffFromServer(serverVal, mergedVal);
      if (Object.keys(nested).length > 0) {
        diff[key] = nested;
      }
    } else {
      diff[key] = structuredClone(mergedVal);
    }
  }
  return diff;
}

/**
 * Deterministic 3-way merge for optimistic draft conflict resolution (409 revision_conflict):
 * - Disjoint field edits (including nested keys like `config.requireIdentityGate` vs
 *   `config.learnerNotes`, or `notes` vs `activeTab`) auto-merge cleanly with `hasConflicts: false`.
 * - Same-field divergent edits surface in `conflicts[]` without dropping the learner's local edit.
 */
export function threeWayMergeDraftState(params: {
  baseState: Record<string, unknown>;
  localState: Record<string, unknown>;
  serverState: Record<string, unknown>;
}): ThreeWayMergeResult {
  const conflicts: DraftFieldConflict[] = [];

  const mergeObjects = (
    baseObj: Record<string, unknown>,
    localObj: Record<string, unknown>,
    serverObj: Record<string, unknown>,
    prefix: string
  ): Record<string, unknown> => {
    const keys = new Set<string>([
      ...Object.keys(baseObj),
      ...Object.keys(localObj),
      ...Object.keys(serverObj),
    ]);
    const result: Record<string, unknown> = {};

    for (const key of keys) {
      const path = prefix ? `${prefix}.${key}` : key;
      const baseVal = baseObj[key];
      const localVal = localObj[key];
      const serverVal = serverObj[key];

      // Tutor-owned / server-computed fields always defer to server
      if (!prefix && SERVER_OWNED_MERGE_KEYS.has(key)) {
        if (serverVal !== undefined) {
          result[key] = structuredClone(serverVal);
        }
        continue;
      }

      const localUnchanged = canonicalDeepEqual(localVal, baseVal);
      const serverUnchanged = canonicalDeepEqual(serverVal, baseVal);

      if (localUnchanged) {
        if (serverVal !== undefined) result[key] = structuredClone(serverVal);
        continue;
      }
      if (serverUnchanged) {
        if (localVal !== undefined) result[key] = structuredClone(localVal);
        continue;
      }
      if (canonicalDeepEqual(localVal, serverVal)) {
        if (localVal !== undefined) result[key] = structuredClone(localVal);
        continue;
      }

      // Both changed this key differently: recurse if both are plain objects
      if (isPlainObject(localVal) && isPlainObject(serverVal)) {
        result[key] = mergeObjects(
          isPlainObject(baseVal) ? baseVal : {},
          localVal,
          serverVal,
          path
        );
        continue;
      }

      // Same-field conflict: preserve learner's local value so text is NEVER lost
      conflicts.push({
        path,
        baseValue: baseVal,
        localValue: localVal,
        serverValue: serverVal,
      });
      if (localVal !== undefined) {
        result[key] = structuredClone(localVal);
      } else if (serverVal !== undefined) {
        result[key] = structuredClone(serverVal);
      }
    }

    return result;
  };

  const mergedState = mergeObjects(params.baseState, params.localState, params.serverState, '');
  const mergedPatch = diffFromServer(params.serverState, mergedState);

  return {
    hasConflicts: conflicts.length > 0,
    mergedState,
    mergedPatch,
    conflicts,
  };
}

// ============================================================================
// Learner / Session / Surface-Scoped Browser Local Draft Persistence
// ============================================================================

export interface StoredSurfaceDraft {
  learnerId: string;
  sessionId: string;
  surfaceId: string;
  baseRevision: number;
  baseState: Record<string, unknown>;
  patch: Record<string, unknown>;
  dirty: boolean;
  updatedAt: string;
  /**
   * `authoredContentSha256` of the surface the learner was editing. Absent on Tutor-made surfaces
   * and on drafts saved before this field existed; absent means "unknown", never "changed".
   */
  authoredContentSha256?: string | null;
}

export function makeBrowserDraftKey(
  learnerId: string,
  sessionId: string,
  surfaceId: string
): string {
  return `${BROWSER_DRAFT_PREFIX}${learnerId}:${sessionId}:${surfaceId}`;
}

/**
 * Ensures browser draft storage belongs strictly to the currently authenticated learner.
 * If another learner previously used this browser without signing out, purges ALL
 * `introspect:` / `introspect_` local & session drafts immediately before continuing!
 *
 * Text a guest typed for the Lesson Tutor moves to the account they sign up for or sign in to,
 * as their progress does on the server.
 */
export function ensureBrowserDraftScopeForLearner(
  learnerId: string,
  storageOverride?: Storage,
  options: { isGuest?: boolean } = {}
): { purgedPreviousAccount: boolean } {
  if (isBrowserDraftStorageLocked()) return { purgedPreviousAccount: false };
  const storage =
    storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!storage || !learnerId) return { purgedPreviousAccount: false };

  try {
    const previous = storage.getItem(ACTIVE_LEARNER_STORAGE_KEY);
    if (previous && previous !== learnerId) {
      const wasGuest = storage.getItem(ACTIVE_GUEST_STORAGE_KEY) === previous;
      const typedByGuest = wasGuest && !options.isGuest ? readLessonTexts(storage, previous) : [];
      if (storageOverride) {
        const toDelete: string[] = [];
        for (let i = 0; i < storageOverride.length; i++) {
          const k = storageOverride.key(i);
          if (k && (k.startsWith('introspect:') || k.startsWith('introspect_'))) {
            toDelete.push(k);
          }
        }
        for (const k of toDelete) storageOverride.removeItem(k);
      } else {
        purgeBrowserDraftStorage();
      }
      storage.setItem(ACTIVE_LEARNER_STORAGE_KEY, learnerId);
      if (options.isGuest) storage.setItem(ACTIVE_GUEST_STORAGE_KEY, learnerId);
      for (const { lessonKey, text } of typedByGuest) {
        storage.setItem(
          `${LESSON_COMPOSER_PREFIX}${encodeURIComponent(learnerId)}:${lessonKey}`,
          text
        );
      }
      return { purgedPreviousAccount: true };
    }
    storage.setItem(ACTIVE_LEARNER_STORAGE_KEY, learnerId);
    if (options.isGuest) storage.setItem(ACTIVE_GUEST_STORAGE_KEY, learnerId);
  } catch {
    // Ignore storage errors in restricted browser modes
  }
  return { purgedPreviousAccount: false };
}

function readLessonTexts(
  storage: Storage,
  learnerId: string
): Array<{ lessonKey: string; text: string }> {
  const prefix = `${LESSON_COMPOSER_PREFIX}${encodeURIComponent(learnerId)}:`;
  const texts: Array<{ lessonKey: string; text: string }> = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    const text = key?.startsWith(prefix) ? storage.getItem(key) : null;
    if (key && text) texts.push({ lessonKey: key.slice(prefix.length), text });
  }
  return texts;
}

export function readLocalSurfaceDraft(
  learnerId: string,
  sessionId: string,
  surfaceId: string,
  storageOverride?: Storage
): StoredSurfaceDraft | null {
  const storage =
    storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!storage || !learnerId || !sessionId || !surfaceId) return null;

  try {
    const raw = storage.getItem(makeBrowserDraftKey(learnerId, sessionId, surfaceId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isPlainObject(parsed)) return null;
    if (
      parsed.learnerId !== learnerId ||
      parsed.sessionId !== sessionId ||
      parsed.surfaceId !== surfaceId ||
      !isPlainObject(parsed.patch)
    ) {
      return null;
    }
    return {
      learnerId,
      sessionId,
      surfaceId,
      baseRevision: typeof parsed.baseRevision === 'number' ? parsed.baseRevision : 1,
      baseState: isPlainObject(parsed.baseState) ? parsed.baseState : {},
      patch: parsed.patch,
      dirty: Boolean(parsed.dirty),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      ...(typeof parsed.authoredContentSha256 === 'string'
        ? { authoredContentSha256: parsed.authoredContentSha256 }
        : {}),
    };
  } catch {
    return null;
  }
}

export function writeLocalSurfaceDraft(
  entry: StoredSurfaceDraft,
  storageOverride?: Storage
): void {
  if (isBrowserDraftStorageLocked()) return;
  const storage =
    storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!storage) return;
  try {
    storage.setItem(
      makeBrowserDraftKey(entry.learnerId, entry.sessionId, entry.surfaceId),
      JSON.stringify(entry)
    );
  } catch {
    // Ignore quota errors
  }
}

export function clearLocalSurfaceDraft(
  learnerId: string,
  sessionId: string,
  surfaceId: string,
  storageOverride?: Storage
): void {
  const storage =
    storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!storage) return;
  try {
    storage.removeItem(makeBrowserDraftKey(learnerId, sessionId, surfaceId));
  } catch {
    // Ignore errors
  }
}

/**
 * Removes a selection the server no longer accepts from a quick check's draft: any selection once
 * the check is graded, and an option already tried on a check with one right answer.
 */
export function dropSettledSelection(
  patch: Record<string, unknown>,
  state: Record<string, unknown>
): Record<string, unknown> {
  if (!('selectedOptionId' in patch) && !('selectedOptionIds' in patch)) return patch;
  const graded = [state.grading, state.result, state.lastResult].some(isPlainObject);
  const first = isPlainObject(state.firstAttempt) ? state.firstAttempt : null;
  if (!graded) {
    if (!first || state.checkKind === 'multi_select') return patch;
    const tried = [first.selectedOptionId, first.selectedOptionIds].flat();
    const picked = Array.isArray(patch.selectedOptionIds)
      ? patch.selectedOptionIds
      : [patch.selectedOptionId];
    if (!picked.some((id) => typeof id === 'string' && tried.includes(id))) return patch;
  }
  const rest = { ...patch };
  delete rest.selectedOptionId;
  delete rest.selectedOptionIds;
  return rest;
}

function readLabActionCount(state: Record<string, unknown> | undefined): number | null {
  if (!state || !isPlainObject(state.lab)) return null;
  const count = state.lab.actionCount;
  return typeof count === 'number' && Number.isFinite(count) ? count : null;
}

/**
 * Returns true when `patch` carries a `labDraft` made against an older `lab.actionCount` than
 * `serverState`, meaning another action (for example in another tab) already moved the lab on.
 */
export function isSettledLabDraft(
  patch: Record<string, unknown>,
  baseState: Record<string, unknown> | undefined,
  serverState: Record<string, unknown>
): boolean {
  if (!('labDraft' in patch)) return false;
  const baseCount = readLabActionCount(baseState);
  const serverCount = readLabActionCount(serverState);
  return baseCount !== null && serverCount !== null && serverCount > baseCount;
}

/**
 * Drops a `labDraft` patch made against an older `lab.actionCount` once the server has moved on
 * (for example after a lost-reply Run/Send/Reset or an action in another tab), so a late save or
 * reload never resurrects a cleared guess or undoes a Reset.
 */
function dropSettledLabDraft(
  patch: Record<string, unknown>,
  baseState: Record<string, unknown> | undefined,
  serverState: Record<string, unknown>
): Record<string, unknown> {
  if (!isSettledLabDraft(patch, baseState, serverState)) return patch;
  const rest = { ...patch };
  delete rest.labDraft;
  return rest;
}

/**
 * What to do with a draft when a server surface arrives:
 * - `restore`: it holds unsaved edits that still apply. Put `patch` back in the dirty overlay.
 * - `purge`: it belongs to content that is gone. Delete it from storage and the overlay, and show
 *   the server surface if there is one. Never merge it.
 * - `adopt-server`: nothing is unsaved, or all that is left is a selection on a check or a
 *   lab draft from an older action count that is already settled. Delete it and use the server
 *   surface as the new base.
 */
export type StoredDraftDecision = 'restore' | 'purge' | 'adopt-server';

/**
 * Decides whether a draft survives. Call it on hydrate with the stored draft, and after a 409 with
 * `{ dirty: true, patch, authoredContentSha256, baseState }` for the edits being saved and the
 * surface from the response. Only `restore` may go on to `threeWayMergeDraftState`.
 *
 * Content counts as replaced only when both hashes are known and differ, so drafts saved before
 * the hash existed are always kept.
 *
 * @param serverSurface The surface's hash and its state from `extractClientSurfaceState`, or `null`
 *   when the session no longer has the surface. A widget that only failed to load is not gone:
 *   do not pass `null` for one listed in `widgetErrors`.
 */
export function decideStoredDraft(
  draft:
    | (Pick<StoredSurfaceDraft, 'patch' | 'dirty' | 'authoredContentSha256'> & {
        baseState?: Record<string, unknown>;
      })
    | null,
  serverSurface: {
    state: Record<string, unknown>;
    authoredContentSha256?: string | null;
  } | null
): StoredDraftDecision {
  if (!draft) return 'adopt-server';
  if (!serverSurface) return 'purge';

  const draftHash = draft.authoredContentSha256;
  const serverHash = serverSurface.authoredContentSha256;
  if (draftHash && serverHash && draftHash !== serverHash) return 'purge';

  if (!draft.dirty) return 'adopt-server';
  // Also covers a save that reached the server while the page was closing.
  const effectivePatch = dropSettledLabDraft(
    dropSettledSelection(draft.patch, serverSurface.state),
    draft.baseState,
    serverSurface.state
  );
  const withDraft = applyNestedDraftPatch(serverSurface.state, effectivePatch);
  return canonicalDeepEqual(withDraft, serverSurface.state) ? 'adopt-server' : 'restore';
}

/**
 * Flushes a surface draft patch to `PATCH /api/a2ui/surfaces/[surfaceId]/state`
 * with `keepalive: true` (for `visibilitychange` -> `hidden` and `pagehide`).
 *
 * `expectedAuthoredContentSha256` is the hash the edits were made against. The server answers 409
 * when its surface has another one. Leave it `undefined` when unknown, which skips the check;
 * `null` means "expect a surface with no authored content".
 */
export function flushSurfaceDraftKeepalive(params: {
  sessionId: string;
  surfaceId: string;
  expectedRevision: number;
  expectedAuthoredContentSha256?: string | null;
  patch: Record<string, unknown>;
  baseState?: Record<string, unknown>;
  activeStageTab?: boolean;
  exam?: string | null;
}): Promise<Response> {
  return fetch(`/api/a2ui/surfaces/${encodeURIComponent(params.surfaceId)}/state`, {
    method: 'PATCH',
    credentials: 'same-origin',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: params.sessionId,
      expectedRevision: params.expectedRevision,
      ...(params.expectedAuthoredContentSha256 !== undefined
        ? { expectedAuthoredContentSha256: params.expectedAuthoredContentSha256 }
        : {}),
      patch: params.patch,
      ...(params.baseState ? { baseState: params.baseState } : {}),
      ...(params.activeStageTab !== undefined ? { activeStageTab: params.activeStageTab } : {}),
      ...(params.exam ? { exam: params.exam } : {}),
    }),
  });
}
