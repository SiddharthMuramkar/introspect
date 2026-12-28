import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDbPools } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import {
  ACTIVE_LEARNER_STORAGE_KEY,
  decideStoredDraft,
  ensureBrowserDraftScopeForLearner,
  flushSurfaceDraftKeepalive,
  makeBrowserDraftKey,
  readLocalSurfaceDraft,
  threeWayMergeDraftState,
  writeLocalSurfaceDraft,
} from '@/lib/a2ui/draft-sync';
import {
  isBrowserDraftStorageLocked,
  resetBrowserDraftStorageLockForTests,
  signOutAndPurgeDrafts,
} from '@/lib/auth/client-storage';
import {
  makeLessonComposerDraftKey,
  writeComposerDraft,
  writeDebriefFocus,
} from '@/lib/tutor/composer-storage';
import { compileSimulationLabSurface } from '@/lib/a2ui/server-compiler';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('Optimistic draft sync, 409 revision_conflict, 3-way merge & learner/session/surface browser storage (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t30_drafts');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t30-drafts-v1',
      namespace: 'ns-t30-drafts-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t30-drafts-v1',
      namespace: 'ns-t30-drafts-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('enforces optimistic revision, rejects cross-origin/cross-learner/secret mutations, returns 409 with currentState, and supports disjoint auto-merge vs same-field conflict', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t30-drafts-v1' }));

    const tokenA = mintTestSessionToken({
      workosUserId: 'wos_t30_draft_a',
      email: 'draft-a@example.com',
    });
    const tokenB = mintTestSessionToken({
      workosUserId: 'wos_t30_draft_b',
      email: 'draft-b@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenA) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const compiled = compileSimulationLabSurface({
      surfaceId: 'sim_draft_test',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
    });
    const created = await upsertProductionSurface({
      sessionId,
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
    });
    expect(created.revision).toBe(1);
    const baseState = created.state!;

    // 1. Cross-origin rejected with 403
    const crossOrigin = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${created.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({ sessionId, expectedRevision: 1, patch: { notes: 'x' } }),
      }),
      { params: Promise.resolve({ surfaceId: created.surfaceId }) }
    );
    expect(crossOrigin.status).toBe(403);

    // 2. Cross-learner rejected with 404
    const crossLearner = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${created.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenB),
        },
        body: JSON.stringify({ sessionId, expectedRevision: 1, patch: { notes: 'steal' } }),
      }),
      { params: Promise.resolve({ surfaceId: created.surfaceId }) }
    );
    expect(crossLearner.status).toBe(404);

    // 3. Secret field mutation rejected with 400
    const secretMutation = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${created.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: { notes: 'ok', nested: { answerKey: 'A' } },
        }),
      }),
      { params: Promise.resolve({ surfaceId: created.surfaceId }) }
    );
    expect(secretMutation.status).toBe(400);
    expect((await secretMutation.json()).error).toBe('forbidden_secret_field');

    // 4. Device B saves a change at expectedRevision=1 (toggles requireIdentityGate: true) -> revision becomes 2
    const deviceBRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${created.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: { requireIdentityGate: true },
        }),
      }),
      { params: Promise.resolve({ surfaceId: created.surfaceId }) }
    );
    expect(deviceBRes.status).toBe(200);
    const deviceBBody = (await deviceBRes.json()) as { revision: number };
    expect(deviceBBody.revision).toBe(2);

    // 5. Device A (still at stale expectedRevision=1) edits DISJOINT field `notes` -> gets 409 revision_conflict!
    const staleDisjointRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${created.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: { notes: 'Device A disjoint note' },
          baseState,
        }),
      }),
      { params: Promise.resolve({ surfaceId: created.surfaceId }) }
    );
    expect(staleDisjointRes.status).toBe(409);
    const conflictBody = (await staleDisjointRes.json()) as {
      error: string;
      surfaceId: string;
      currentRevision: number;
      currentState: Record<string, unknown>;
    };
    expect(conflictBody.error).toBe('revision_conflict');
    expect(conflictBody.surfaceId).toBe(created.surfaceId);
    expect(conflictBody.currentRevision).toBe(2);
    expect((conflictBody.currentState.config as Record<string, unknown>).requireIdentityGate).toBe(
      true
    );

    // Run deterministic 3-way merge -> DISJOINT edits auto-merge cleanly!
    const deviceALocalState = structuredClone(baseState);
    deviceALocalState.notes = 'Device A disjoint note';
    (deviceALocalState.config as Record<string, unknown>).learnerNotes = 'Device A disjoint note';

    const disjointMerge = threeWayMergeDraftState({
      baseState,
      localState: deviceALocalState,
      serverState: conflictBody.currentState,
    });
    expect(disjointMerge.hasConflicts).toBe(false);
    expect(disjointMerge.conflicts).toEqual([]);
    expect((disjointMerge.mergedState.config as Record<string, unknown>).requireIdentityGate).toBe(
      true
    );
    expect(disjointMerge.mergedState.notes).toBe('Device A disjoint note');

    // Resubmit merged patch against currentRevision=2 -> succeeds at revision=3!
    const retryRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${created.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: conflictBody.currentRevision,
          patch: disjointMerge.mergedPatch,
        }),
      }),
      { params: Promise.resolve({ surfaceId: created.surfaceId }) }
    );
    expect(retryRes.status).toBe(200);
    const retryBody = (await retryRes.json()) as {
      revision: number;
      state: Record<string, unknown>;
    };
    expect(retryBody.revision).toBe(3);
    expect((retryBody.state.config as Record<string, unknown>).requireIdentityGate).toBe(true);
    expect(retryBody.state.notes).toBe('Device A disjoint note');

    // 6. Same-field conflict detection: both Device A & Device B edit `notes` differently from rev 3
    const baseRev3 = retryBody.state;
    const serverEditRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${created.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 3,
          patch: { notes: 'Server updated note on laptop' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: created.surfaceId }) }
    );
    expect(serverEditRes.status).toBe(200);
    const serverRev4State = ((await serverEditRes.json()) as { state: Record<string, unknown> })
      .state;

    const localDivergentState = structuredClone(baseRev3);
    localDivergentState.notes = 'My unsaved phone note';
    (localDivergentState.config as Record<string, unknown>).learnerNotes = 'My unsaved phone note';

    const sameFieldMerge = threeWayMergeDraftState({
      baseState: baseRev3,
      localState: localDivergentState,
      serverState: serverRev4State,
    });
    expect(sameFieldMerge.hasConflicts).toBe(true);
    expect(sameFieldMerge.conflicts.some((c) => c.path === 'notes')).toBe(true);
    // Preserves learner's local edit non-destructively so UI can offer Keep vs Use Server!
    expect(sameFieldMerge.mergedState.notes).toBe('My unsaved phone note');
  });

  it('scopes browser drafts under introspect: prefix by learner+session+surface and purges all drafts on account change', () => {
    const storage = createMemoryStorage();

    // Learner 1 saves a draft
    expect(ensureBrowserDraftScopeForLearner('learner_1', storage)).toEqual({
      purgedPreviousAccount: false,
    });
    const key = makeBrowserDraftKey('learner_1', 'sess_1', 'stage_sim_1');
    expect(key).toBe('introspect:draft:learner_1:sess_1:stage_sim_1');
    expect(key.startsWith('introspect:')).toBe(true);

    writeLocalSurfaceDraft(
      {
        learnerId: 'learner_1',
        sessionId: 'sess_1',
        surfaceId: 'stage_sim_1',
        baseRevision: 1,
        baseState: { notes: '' },
        patch: { notes: 'Private learner 1 note' },
        dirty: true,
        updatedAt: new Date().toISOString(),
      },
      storage
    );

    expect(readLocalSurfaceDraft('learner_1', 'sess_1', 'stage_sim_1', storage)?.patch).toEqual({
      notes: 'Private learner 1 note',
    });
    // Cross-learner read returns null
    expect(readLocalSurfaceDraft('learner_2', 'sess_1', 'stage_sim_1', storage)).toBeNull();

    // Switching to learner_2 purges ALL introspect: drafts from browser storage!
    expect(ensureBrowserDraftScopeForLearner('learner_2', storage)).toEqual({
      purgedPreviousAccount: true,
    });
    expect(storage.getItem(key)).toBeNull();
    expect(storage.getItem(ACTIVE_LEARNER_STORAGE_KEY)).toBe('learner_2');
  });
});

describe('Local drafts pinned to the content they were written against (release-migration-F1)', () => {
  const HASH_V1 = 'a'.repeat(64);
  const HASH_V2 = 'b'.repeat(64);

  afterEach(() => {
    resetBrowserDraftStorageLockForTests();
    vi.unstubAllGlobals();
  });

  it('round-trips authoredContentSha256 and still reads drafts saved without one', () => {
    const storage = createMemoryStorage();
    const draft = {
      learnerId: 'learner_1',
      sessionId: 'sess_1',
      surfaceId: 'inline_check_1',
      baseRevision: 2,
      baseState: { selectedOptionIds: [] },
      patch: { selectedOptionIds: ['opt_a'] },
      dirty: true,
      updatedAt: '2026-07-01T10:00:00.000Z',
    };
    const read = () => readLocalSurfaceDraft('learner_1', 'sess_1', 'inline_check_1', storage);

    writeLocalSurfaceDraft({ ...draft, authoredContentSha256: HASH_V1 }, storage);
    expect(read()).toEqual({ ...draft, authoredContentSha256: HASH_V1 });

    // Exactly what Production stores today: no hash field at all.
    storage.setItem(
      makeBrowserDraftKey('learner_1', 'sess_1', 'inline_check_1'),
      JSON.stringify(draft)
    );
    expect(read()).toStrictEqual(draft);

    // A surface with no authored content has a null hash; it reads back as "unknown".
    writeLocalSurfaceDraft({ ...draft, authoredContentSha256: null }, storage);
    expect(read()).toStrictEqual(draft);
  });

  it('restores unsaved edits unless both hashes are known and differ', () => {
    const draft = { dirty: true, patch: { notes: 'mine' } };
    const state = { notes: '', hint: null };

    expect(
      decideStoredDraft(
        { ...draft, authoredContentSha256: HASH_V1 },
        { state, authoredContentSha256: HASH_V1 }
      )
    ).toBe('restore');
    // Saved by today's Production code: must never be thrown away.
    expect(decideStoredDraft(draft, { state, authoredContentSha256: HASH_V2 })).toBe('restore');
    // Server that does not send the hash (Tutor-made surface, or a rolled-back deployment).
    expect(decideStoredDraft({ ...draft, authoredContentSha256: HASH_V1 }, { state })).toBe(
      'restore'
    );
    expect(
      decideStoredDraft(
        { ...draft, authoredContentSha256: HASH_V1 },
        { state, authoredContentSha256: null }
      )
    ).toBe('restore');
  });

  it('drops a quick check selection that is already settled', () => {
    const pick = (id: string) => ({
      dirty: true,
      patch: { selectedOptionId: id, selectedOptionIds: [id] },
    });
    const open = { checkKind: 'single_choice', selectedOptionId: null, selectedOptionIds: [] };
    const tried = { ...open, firstAttempt: { selectedOptionId: 'B', selectedOptionIds: ['B'] } };
    const graded = { ...tried, selectedOptionId: 'A', grading: { isCorrect: true } };

    expect(decideStoredDraft(pick('B'), { state: open })).toBe('restore');
    expect(decideStoredDraft(pick('B'), { state: tried })).toBe('adopt-server');
    expect(decideStoredDraft(pick('C'), { state: tried })).toBe('restore');
    expect(decideStoredDraft(pick('C'), { state: graded })).toBe('adopt-server');
    // On a select-all question a tried option can be picked again
    expect(
      decideStoredDraft(pick('B'), { state: { ...tried, checkKind: 'multi_select' } })
    ).toBe('restore');
  });

  it('purges a draft whose surface is gone or whose content was replaced', () => {
    const draft = { dirty: true, patch: { notes: 'mine' }, authoredContentSha256: HASH_V1 };
    expect(decideStoredDraft(draft, null)).toBe('purge');
    expect(
      decideStoredDraft(draft, { state: { notes: '' }, authoredContentSha256: HASH_V2 })
    ).toBe('purge');
    // Even when the edit happens to match the new content.
    expect(
      decideStoredDraft(draft, { state: { notes: 'mine' }, authoredContentSha256: HASH_V2 })
    ).toBe('purge');
  });

  it('adopts the server state when nothing is unsaved, including an edit the server already has', () => {
    const state = { draftFiles: { a: 'edited', b: '2' }, notes: 'server' };
    expect(decideStoredDraft(null, { state })).toBe('adopt-server');
    expect(decideStoredDraft({ dirty: false, patch: { notes: 'x' } }, { state })).toBe(
      'adopt-server'
    );
    expect(decideStoredDraft({ dirty: true, patch: {} }, { state })).toBe('adopt-server');
    // The page closed after a keepalive save landed but before the draft was cleared.
    expect(
      decideStoredDraft({ dirty: true, patch: { draftFiles: { a: 'edited' } } }, { state })
    ).toBe('adopt-server');
    expect(
      decideStoredDraft({ dirty: true, patch: { draftFiles: { a: 'edited again' } } }, { state })
    ).toBe('restore');
  });

  it('sends expectedAuthoredContentSha256 with a keepalive flush only when the caller knows it', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const base = {
      sessionId: 'sess_1',
      surfaceId: 'inline_check_1',
      expectedRevision: 3,
      patch: { notes: 'mine' },
    };
    await flushSurfaceDraftKeepalive({ ...base, expectedAuthoredContentSha256: HASH_V1 });
    await flushSurfaceDraftKeepalive({ ...base, expectedAuthoredContentSha256: null });
    await flushSurfaceDraftKeepalive({ ...base, expectedAuthoredContentSha256: undefined });

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(bodies).toEqual([
      {
        sessionId: 'sess_1',
        expectedRevision: 3,
        patch: { notes: 'mine' },
        expectedAuthoredContentSha256: HASH_V1,
      },
      {
        sessionId: 'sess_1',
        expectedRevision: 3,
        patch: { notes: 'mine' },
        expectedAuthoredContentSha256: null,
      },
      { sessionId: 'sess_1', expectedRevision: 3, patch: { notes: 'mine' } },
    ]);
  });

  it('blocks browser draft re-writes once sign-out begins and unlocks if sign-out fails', async () => {
    const localStorageMock = createMemoryStorage();
    const sessionStorageMock = createMemoryStorage();
    const assignMock = vi.fn();
    vi.stubGlobal('window', {
      localStorage: localStorageMock,
      sessionStorage: sessionStorageMock,
      location: { assign: assignMock },
    });

    ensureBrowserDraftScopeForLearner('learner_1');
    writeLocalSurfaceDraft({
      learnerId: 'learner_1',
      sessionId: 'sess_1',
      surfaceId: 'stage_sim_1',
      baseRevision: 1,
      baseState: { notes: '' },
      patch: { notes: 'Unsaved note before sign out' },
      dirty: true,
      updatedAt: '2026-12-28T00:00:00.000Z',
    });
    expect(localStorageMock.length).toBe(2);

    // 1. Failed sign-out releases lock so learner drafts continue saving
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'temporary' }), { status: 503 }))
    );
    const failed = await signOutAndPurgeDrafts();
    expect(failed.ok).toBe(false);
    expect(isBrowserDraftStorageLocked()).toBe(false);
    writeComposerDraft(makeLessonComposerDraftKey('learner_1', 'lesson_1'), 'still working');
    expect(localStorageMock.getItem(makeLessonComposerDraftKey('learner_1', 'lesson_1'))).toBe(
      'still working'
    );

    // 2. While POST /sign-out is in flight (e.g., an in-flight draft PUT hits 401) AND after
    //    purgeBrowserDraftStorage() runs, no introspect:* keys can be written back!
    let resolveSignOut!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveSignOut = resolve;
          })
      )
    );
    const signOutPromise = signOutAndPurgeDrafts();
    expect(isBrowserDraftStorageLocked()).toBe(true);

    // Simulated 401 handler firing while sign-out is in flight
    ensureBrowserDraftScopeForLearner('learner_1');
    writeLocalSurfaceDraft({
      learnerId: 'learner_1',
      sessionId: 'sess_1',
      surfaceId: 'stage_sim_2',
      baseRevision: 1,
      baseState: {},
      patch: { notes: 'in-flight race' },
      dirty: true,
      updatedAt: '2026-12-28T00:00:01.000Z',
    });

    resolveSignOut(new Response(JSON.stringify({ ok: true, redirectTo: '/' }), { status: 200 }));
    const okResult = await signOutPromise;
    expect(okResult).toEqual({ ok: true });
    expect(assignMock).toHaveBeenCalledWith('/');
    expect(localStorageMock.length).toBe(0);

    // Simulated late async callback firing after purge before page unload
    ensureBrowserDraftScopeForLearner('learner_1');
    writeLocalSurfaceDraft({
      learnerId: 'learner_1',
      sessionId: 'sess_1',
      surfaceId: 'stage_sim_1',
      baseRevision: 1,
      baseState: {},
      patch: { notes: 'late 401 re-write' },
      dirty: true,
      updatedAt: '2026-12-28T00:00:02.000Z',
    });
    writeComposerDraft(makeLessonComposerDraftKey('learner_1', 'lesson_1'), 'late composer');
    writeDebriefFocus('introspect:debrief-focus:learner_1:att_1', { itemPosition: 2 });

    expect(localStorageMock.length).toBe(0);
    expect(sessionStorageMock.length).toBe(0);
  });
});
