import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  closeDbPools,
  dbQuery,
  getDbPool,
  withTransaction,
} from '@/lib/db/pool';
import {
  listLearnerDrafts,
  upsertLearnerByWorkOsUserId,
  upsertLearnerDraft,
  upsertLearnerForSession,
} from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import {
  mintTestSessionToken,
  resetAllTestAdapters,
  TEST_SESSION_COOKIE_NAME,
} from '@/lib/testing/adapters';
import { PUT as draftsPut } from '@/app/api/lesson/drafts/route';
import { PATCH as draftPatch } from '@/app/api/lesson/drafts/[draftId]/route';
import { GET as gateStatusGet } from '@/app/api/assessments/gate-status/route';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as debriefGet, POST as debriefPost } from '@/app/api/debrief/route';
import { GET as debriefSessionGet } from '@/app/api/debrief/[sessionId]/route';
import {
  SurfaceKindCollisionError,
  TurnFencedError,
  linkSubmissionToLogicalTurn,
  patchProductionSurfaceByTutorFenced,
  upsertProductionSurface,
} from '@/lib/a2ui/surface-store';
import { compileSimulationLabSurface } from '@/lib/a2ui/server-compiler';
import {
  admitTutorTurn,
  createOrGetPinnedLessonSession,
  finalizeTutorTurnFenced,
  stopRunningTutorTurn,
  upsertTutorSessionCitations,
} from '@/lib/db/tutor-sessions';
import { resolveMigratedCompletedBeats } from '@/lib/lesson/session-service';
import type { TeachingBeatDTO } from '@/lib/contracts';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3000';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

describe('v2 DB hardening: migration 0017, pool/tx timeouts, learner read-only fast path, draft caps', () => {
  let db: IsolatedTestDatabase;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('v2_db_hard');
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('DATABASE_URL_UNPOOLED', db.connectionString);
    vi.stubEnv('APP_ORIGIN', APP_ORIGIN);
    vi.stubEnv('INTROSPECT_TEST_ADAPTERS', '1');
    await runMigrations({ connectionString: db.connectionString });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    await dbQuery(`DELETE FROM submissions`);
    await dbQuery(`DELETE FROM surfaces`);
    await dbQuery(`DELETE FROM citations`);
    await dbQuery(`DELETE FROM messages`);
    await dbQuery(`DELETE FROM turns`);
    await dbQuery(`DELETE FROM lesson_progress`);
    await dbQuery(`DELETE FROM tutor_sessions`);
    await dbQuery(`DELETE FROM learner_drafts`);
    await dbQuery(`DELETE FROM revoked_sessions`);
    await dbQuery(`DELETE FROM learners`);
    await dbQuery(`DELETE FROM content_releases`);
  });

  afterAll(async () => {
    await closeDbPools();
    vi.unstubAllEnvs();
    await db.drop();
  });

  it('applies additive migration 0017 creating all required hardening indexes and turns.show_another_way', async () => {
    const idxRes = await dbQuery<{ indexname: string }>(
      `SELECT indexname
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = ANY($1::text[])`,
      [
        [
          'idx_turns_learner_logical',
          'idx_messages_turn_id',
          'idx_spend_reservations_turn_id',
          'idx_revoked_sessions_learner_id',
          'idx_items_topic_test_supersession',
          'idx_spend_reservations_active_spend_cover',
          'idx_pinecone_ru_usage_created_covering',
        ],
      ]
    );
    const names = new Set(idxRes.rows.map((r) => r.indexname));
    expect(names).toEqual(
      new Set([
        'idx_turns_learner_logical',
        'idx_messages_turn_id',
        'idx_spend_reservations_turn_id',
        'idx_revoked_sessions_learner_id',
        'idx_items_topic_test_supersession',
        'idx_spend_reservations_active_spend_cover',
        'idx_pinecone_ru_usage_created_covering',
      ])
    );

    const colRes = await dbQuery<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'turns'
          AND column_name = 'show_another_way'`
    );
    expect(colRes.rows).toHaveLength(1);
    expect(colRes.rows[0].data_type).toBe('boolean');
    expect(colRes.rows[0].is_nullable).toBe('NO');
    expect(colRes.rows[0].column_default).toContain('false');
  });

  it('configures runtime pool query_timeout without PgBouncer-hostile startup params and sets SET LOCAL timeouts inside withTransaction', async () => {
    const pool = await getDbPool();
    const opts = (pool as unknown as { options?: Record<string, unknown> }).options ?? {};
    expect(opts.query_timeout).toBe(15_000);
    // CRITICAL PgBouncer guardrail: NEVER pass statement_timeout or lock_timeout as startup params
    expect(opts.statement_timeout).toBeUndefined();
    expect(opts.lock_timeout).toBeUndefined();

    const txTimeouts = await withTransaction(async (client) => {
      const res = await client.query<{ lt: string; st: string }>(
        `SELECT current_setting('lock_timeout') AS lt,
                current_setting('statement_timeout') AS st`
      );
      return res.rows[0];
    });
    expect(txTimeouts.lt).toBe('5s');
    expect(txTimeouts.st).toBe('15s');
  });

  it('upsertLearnerForSession takes a lock-free read-only fast path for existing unchanged learners without blocking on learners FOR UPDATE', async () => {
    const created = await upsertLearnerByWorkOsUserId('wos_fast_path_1', 'fast@example.com');
    const beforeTuple = await dbQuery<{ ctid: string; xmin: string }>(
      `SELECT ctid::text AS ctid, xmin::text AS xmin FROM learners WHERE id = $1`,
      [created.id]
    );

    // Hold FOR UPDATE on the learner row on a separate client while calling upsertLearnerForSession
    const pool = await getDbPool();
    const locker = await pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query(`SELECT id FROM learners WHERE id = $1 FOR UPDATE`, [created.id]);

      // Must complete immediately without waiting for locker (proves zero row lock!)
      const resolved = await Promise.race([
        upsertLearnerForSession('wos_fast_path_1', 'fast@example.com', 'sess_active_1'),
        new Promise<null>((_, reject) =>
          setTimeout(() => reject(new Error('upsertLearnerForSession blocked on FOR UPDATE')), 400)
        ),
      ]);
      expect(resolved?.id).toBe(created.id);
      expect(resolved?.email).toBe('fast@example.com');

      await locker.query('COMMIT');
    } finally {
      locker.release();
    }

    // Physical tuple must not have been updated (0 WAL / 0 XID burn)
    const afterTuple = await dbQuery<{ ctid: string; xmin: string }>(
      `SELECT ctid::text AS ctid, xmin::text AS xmin FROM learners WHERE id = $1`,
      [created.id]
    );
    expect(afterTuple.rows[0]).toEqual(beforeTuple.rows[0]);

    // Revoked session must still return null on the fast path
    await dbQuery(
      `INSERT INTO revoked_sessions (session_id, learner_id) VALUES ('sess_revoked_fp', $1)`,
      [created.id]
    );
    const revokedRes = await upsertLearnerForSession(
      'wos_fast_path_1',
      'fast@example.com',
      'sess_revoked_fp'
    );
    expect(revokedRes).toBeNull();

    // Changed email must still update learners.email
    const updated = await upsertLearnerForSession(
      'wos_fast_path_1',
      'new-email@example.com',
      'sess_active_2'
    );
    expect(updated?.email).toBe('new-email@example.com');
  });

  it('caps learner draft payload bytes (<= 64KB) on PUT/PATCH and caps distinct drafts per learner (<= 100)', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_draft_caps', 'drafts@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
    });

    const oversized = 'x'.repeat(70_000);
    const putTooBig = await draftsPut(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ draftKey: 'big_key', payload: { blob: oversized } }),
      })
    );
    expect(putTooBig.status).toBe(413);

    const validPut = await draftsPut(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ draftKey: 'valid_key', payload: { text: 'hello' } }),
      })
    );
    expect(validPut.status).toBe(200);
    const createdDraft = ((await validPut.json()) as { draft: { id: string } }).draft;

    const patchTooBig = await draftPatch(
      new Request(`${APP_ORIGIN}/api/lesson/drafts/${createdDraft.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ payload: { blob: oversized } }),
      }),
      { params: Promise.resolve({ draftId: createdDraft.id }) }
    );
    expect(patchTooBig.status).toBe(413);

    // Seed up to 100 drafts total (already have 1)
    for (let i = 1; i < 100; i += 1) {
      await upsertLearnerDraft({
        learnerId: learner.id,
        draftKey: `cap_key_${i}`,
        payload: { i },
      });
    }

    // Updating an existing key at 100 still succeeds
    const existingUpdate = await draftsPut(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ draftKey: 'valid_key', payload: { text: 'updated' } }),
      })
    );
    expect(existingUpdate.status).toBe(200);

    // Inserting 101st distinct key is rejected
    const put101 = await draftsPut(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ draftKey: 'cap_key_101', payload: { text: 'overflow' } }),
      })
    );
    expect(put101.status).toBe(400);

    const listed = await listLearnerDrafts(learner.id);
    expect(listed.length).toBeLessThanOrEqual(100);
  });

  it('returns 503 Retry-After on Neon outages in Debrief routes and sanitizes raw err.message on 500 across API routes (debrief-drill-F8 / secret-answer-leakage-F2)', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_err_san', 'err-san@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
    });
    const pool = await getDbPool();

    // 1. Raw internal error message MUST NEVER leak to HTTP 500 body on gate-status or course/home
    const secretLeakMsg = 'SECRET_INTERNAL_PG_HOST_10_0_0_99_PASSWORD_XYZ';
    const origQuery = pool.query.bind(pool);
    const leakSpy = vi.spyOn(pool, 'query').mockImplementation((...args: Parameters<typeof pool.query>) => {
      const sql = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
      if (/FROM\s+attempts\b|FROM\s+active_release\b|FROM\s+courses\b/i.test(sql)) {
        return Promise.reject(new Error(secretLeakMsg)) as unknown as ReturnType<typeof pool.query>;
      }
      return (origQuery as (...a: unknown[]) => unknown)(...args) as ReturnType<typeof pool.query>;
    });

    const gateRes = await gateStatusGet(
      new Request(`${APP_ORIGIN}/api/assessments/gate-status`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(gateRes.status).toBe(500);
    expect(await gateRes.text()).not.toContain(secretLeakMsg);

    const homeRes = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(homeRes.status).toBe(500);
    expect(await homeRes.text()).not.toContain(secretLeakMsg);
    leakSpy.mockRestore();

    // 2. Neon outage error during auth/read MUST return 503 with Retry-After: 15 on Debrief routes
    const outageErr = Object.assign(new Error('Connection terminated unexpectedly'), {
      code: '57P01',
    });
    const outageSpy = vi.spyOn(pool, 'query').mockRejectedValue(outageErr);

    const dGetRes = await debriefGet(
      new Request(`${APP_ORIGIN}/api/debrief?attemptId=att_1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(dGetRes.status).toBe(503);
    expect(dGetRes.headers.get('retry-after')).toBe('15');

    const dPostRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ attemptId: 'att_1' }),
      })
    );
    expect(dPostRes.status).toBe(503);
    expect(dPostRes.headers.get('retry-after')).toBe('15');

    const dSessRes = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/dsess_1`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ sessionId: 'dsess_1' }) }
    );
    expect(dSessRes.status).toBe(503);
    expect(dSessRes.headers.get('retry-after')).toBe('15');
    outageSpy.mockRestore();
  });

  it('enforces TurnFencedError, SurfaceKindCollisionError, 23505 logical-turn linking, showAnotherWay retry inheritance, and beatId-mapped completedBeats', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_fence_suite', 'fence@example.com');
    await dbQuery(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, status)
       VALUES ('rel_fence_1', 'sha_fence_1', 'v1', '{}'::jsonb, 'published')`
    );
    const { session } = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: 'rel_fence_1',
      pinnedCorpusNamespace: 'ns_fence_1',
      totalBeats: 3,
    });

    // 1. Admit turn with showAnotherWay: true, finalize incomplete_length, retry with allowIncompleteRetry -> inherits true!
    const adm1 = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_saw_1',
      resolvedNamespace: 'ns_fence_1',
      showAnotherWay: true,
    });
    expect(adm1.admitted).toBe(true);
    if (!adm1.admitted) return;
    expect(adm1.turn.showAnotherWay).toBe(true);

    await finalizeTutorTurnFenced({
      turnId: adm1.turn.id,
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_saw_1',
      expectedGeneration: adm1.turn.generation,
      status: 'incomplete_length',
      finishReason: 'length',
      inputTokens: 100,
      completionTokens: 50,
      cachedTokens: 0,
      userMessageText: JSON.stringify({
        id: 'msg_saw_u1',
        role: 'user',
        parts: [{ type: 'text', text: 'Show me another way' }],
      }),
      assistantMessageText: null,
    });

    const admRetry = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_saw_1',
      resolvedNamespace: 'ns_fence_1',
      allowIncompleteRetry: true,
    });
    expect(admRetry.admitted).toBe(true);
    if (!admRetry.admitted) return;
    expect(admRetry.turn.showAnotherWay).toBe(true);

    // 2. Stop turn -> fenced writes on upsertProductionSurface, patchProductionSurfaceByTutorFenced, upsertTutorSessionCitations MUST fail fenced!
    const staleFence = { turnId: admRetry.turn.id, expectedGeneration: admRetry.turn.generation };
    const stopped = await stopRunningTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
    });
    expect(stopped?.id).toBe(admRetry.turn.id);

    const sim = compileSimulationLabSurface({
      surfaceId: 'sim_fenced_test',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
      title: 'Fenced Sim',
      scenarioSummary: 'Test fenced surface write.',
    });

    await expect(
      upsertProductionSurface({
        sessionId: session.id,
        surfaceId: sim.surfaceId,
        placement: 'stage',
        widgetKind: 'simulation_lab',
        title: sim.title,
        createSurfaceMessage: sim.createSurfaceMessage,
        state: sim.state,
        fencedTurn: staleFence,
      })
    ).rejects.toBeInstanceOf(TurnFencedError);

    await expect(
      upsertTutorSessionCitations(
        session.id,
        [
          {
            id: 'c1',
            score: 0.9,
            chunkText: 'Official hook guidance.',
            headingPath: 'Hooks',
            sectionKey: 'agent-sdk/hooks#pre',
            docSlug: 'agent-sdk/hooks',
            sourcePortal: 'code_docs',
            examDomains: ['d1'],
            taskStatements: ['1.5'],
            productArea: 'agent-sdk',
            scopeStatus: 'core',
            symbols: [],
            citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#pre',
            docTitle: 'Hooks',
            docVersion: 'v1',
            chunkIndex: 0,
            chunkCount: 1,
          },
        ],
        'search_docs',
        'v1',
        { fencedTurn: staleFence }
      )
    ).rejects.toBeInstanceOf(TurnFencedError);

    // 3. Unfenced create succeeds; colliding same surfaceId with a DIFFERENT widgetKind throws SurfaceKindCollisionError
    const createdSurface = await upsertProductionSurface({
      sessionId: session.id,
      surfaceId: sim.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: sim.title,
      createSurfaceMessage: sim.createSurfaceMessage,
      state: sim.state,
    });
    expect(createdSurface.surfaceId).toBe(sim.surfaceId);

    const fencedPatchRes = await patchProductionSurfaceByTutorFenced({
      sessionId: session.id,
      surfaceId: sim.surfaceId,
      fencedTurn: staleFence,
      computePatch: (cur) => ({
        nextCreateSurfaceMessage: cur.publicSnapshot,
        nextState: cur.state,
      }),
    });
    expect(fencedPatchRes.ok).toBe(false);
    if (!fencedPatchRes.ok) {
      expect(fencedPatchRes.fenced).toBe(true);
    }

    await expect(
      upsertProductionSurface({
        sessionId: session.id,
        surfaceId: sim.surfaceId,
        placement: 'stage',
        widgetKind: 'config_inspector',
        title: 'Colliding Config',
        createSurfaceMessage: sim.createSurfaceMessage,
        state: sim.state,
      })
    ).rejects.toBeInstanceOf(SurfaceKindCollisionError);

    // 4. linkSubmissionToLogicalTurn catches Postgres 23505 cleanly as LOGICAL_TURN_ALREADY_LINKED
    await dbQuery(
      `INSERT INTO submissions (session_id, submission_id, surface_id, fn, request_hash, response_json, resulting_revision, logical_turn_id)
       VALUES ($1, 'sub_a', $2, 'stepSimulation', 'hash_a', '{}', 2, 'lt_shared_1'),
              ($1, 'sub_b', $2, 'stepSimulation', 'hash_b', '{}', 3, NULL)`,
      [session.id, sim.surfaceId]
    );
    const dupLink = await linkSubmissionToLogicalTurn({
      sessionId: session.id,
      submissionId: 'sub_b',
      logicalTurnId: 'lt_shared_1',
    });
    expect(dupLink).toEqual({
      ok: false,
      reason: 'LOGICAL_TURN_ALREADY_LINKED',
    });

    // 5. resolveMigratedCompletedBeats remaps by beatId, drops removed beats, and sorts ascending
    const makeBeat = (beatIndex: number, beatId: string): TeachingBeatDTO => ({
      beatIndex,
      beatId,
      title: beatId,
      targetConcept: '',
      examTraps: [],
      checkGoal: '',
      assetIds: [],
    });
    const oldBeats = [makeBeat(0, 'b_intro'), makeBeat(1, 'b_removed'), makeBeat(2, 'b_core')];
    const newBeats = [makeBeat(0, 'b_new_prefix'), makeBeat(1, 'b_core'), makeBeat(2, 'b_intro')];
    expect(resolveMigratedCompletedBeats([0, 1, 2], oldBeats, newBeats)).toEqual([1, 2]);
  });
});
