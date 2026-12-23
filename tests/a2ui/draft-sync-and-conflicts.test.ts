import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
  ensureBrowserDraftScopeForLearner,
  makeBrowserDraftKey,
  readLocalSurfaceDraft,
  threeWayMergeDraftState,
  writeLocalSurfaceDraft,
} from '@/lib/a2ui/draft-sync';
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
