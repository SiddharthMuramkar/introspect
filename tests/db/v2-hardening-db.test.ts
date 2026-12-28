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
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
  TEST_SESSION_COOKIE_NAME,
} from '@/lib/testing/adapters';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PUT as draftsPut } from '@/app/api/lesson/drafts/route';
import { PATCH as draftPatch } from '@/app/api/lesson/drafts/[draftId]/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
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
  getRunningTurnForSession,
  stopRunningTutorTurn,
  upsertTutorSessionCitations,
} from '@/lib/db/tutor-sessions';
import {
  applyLessonProgressActionForLearner,
  buildProductionSessionStateResponse,
  resolveMigratedCompletedBeats,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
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
    await dbQuery(`DELETE FROM active_release`);
    await dbQuery(`DELETE FROM release_activation_history`);
    await dbQuery(`DELETE FROM release_pairs`);
    await dbQuery(`DELETE FROM source_refs`);
    await dbQuery(`DELETE FROM lesson_assets`);
    await dbQuery(`DELETE FROM lessons`);
    await dbQuery(`DELETE FROM topic_task_statements`);
    await dbQuery(`DELETE FROM topics`);
    await dbQuery(`DELETE FROM task_statements`);
    await dbQuery(`DELETE FROM exam_domains`);
    await dbQuery(`DELETE FROM courses`);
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
      await locker.query('ROLLBACK').catch(() => {});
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

  it('rejects optimistic CAS RPC with 409 surface_stale_conflict when pinned_content_release_id or authored_content_sha256 changes concurrently at unchanged revision', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_cas_precond', 'cas-precond@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
    });
    await dbQuery(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, status)
       VALUES ('rel_cas_v1', 'sha_rel_cas_v1', 'v1', '{}'::jsonb, 'published'),
              ('rel_cas_v2', 'sha_rel_cas_v2', 'v2', '{}'::jsonb, 'published')`
    );
    const { session } = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: 'rel_cas_v1',
      pinnedCorpusNamespace: 'ns_cas_v1',
      totalBeats: 2,
    });

    const sim1 = compileSimulationLabSurface({
      surfaceId: 'sim_cas_rel_race',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
      title: 'CAS Release Race',
      scenarioSummary: 'Verify release precondition in optimistic CAS UPDATE.',
    });
    await upsertProductionSurface({
      sessionId: session.id,
      surfaceId: sim1.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: sim1.title,
      createSurfaceMessage: sim1.createSurfaceMessage,
      state: sim1.state,
      authoredContentSha256: 'sha_cas_v1',
    });

    const pool = await getDbPool();
    const origQuery = pool.query.bind(pool);

    // 1. Concurrent tutor_sessions.pinned_content_release_id change between probe & CAS UPDATE
    //    while surfaces.revision stays at 1 -> MUST fail CAS and return 409 surface_stale_conflict.
    let injectedReleaseMigration = false;
    const relRaceSpy = vi
      .spyOn(pool, 'query')
      .mockImplementation((...args: Parameters<typeof pool.query>) => {
        const sql =
          typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
        if (!injectedReleaseMigration && /WITH\s+updated_surface\s+AS/i.test(sql)) {
          injectedReleaseMigration = true;
          return (async () => {
            await origQuery(
              `UPDATE tutor_sessions SET pinned_content_release_id = 'rel_cas_v2' WHERE id = $1`,
              [session.id]
            );
            return (origQuery as (...a: unknown[]) => Promise<unknown>)(...args);
          })() as unknown as ReturnType<typeof pool.query>;
        }
        return (origQuery as (...a: unknown[]) => unknown)(...args) as ReturnType<typeof pool.query>;
      });

    const relRaceRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: session.id,
          surfaceId: sim1.surfaceId,
          submissionId: 'sub_cas_rel_race_1',
          fn: 'stepSimulation',
          args: { action: 'step' },
          expectedContentReleaseId: 'rel_cas_v1',
          expectedAuthoredContentSha256: 'sha_cas_v1',
        }),
      })
    );
    relRaceSpy.mockRestore();

    expect(injectedReleaseMigration).toBe(true);
    expect(relRaceRes.status).toBe(409);
    const relRaceBody = (await relRaceRes.json()) as { error: string };
    expect(relRaceBody.error).toBe('surface_stale_conflict');

    const sim1After = await dbQuery<{ revision: number }>(
      `SELECT revision FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [session.id, sim1.surfaceId]
    );
    expect(sim1After.rows[0].revision).toBe(1);
    const sub1After = await dbQuery<{ submission_id: string }>(
      `SELECT submission_id FROM submissions WHERE session_id = $1 AND submission_id = 'sub_cas_rel_race_1'`,
      [session.id]
    );
    expect(sub1After.rows).toHaveLength(0);

    // 2. Concurrent authored_content_sha256 metadata backfill (NULL -> hash) at unchanged revision 1
    //    -> MUST fail CAS and return 409 surface_stale_conflict.
    const sim2 = compileSimulationLabSurface({
      surfaceId: 'sim_cas_sha_race',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
      title: 'CAS Sha Backfill Race',
      scenarioSummary: 'Verify authored_content_sha256 precondition in optimistic CAS UPDATE.',
    });
    await upsertProductionSurface({
      sessionId: session.id,
      surfaceId: sim2.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: sim2.title,
      createSurfaceMessage: sim2.createSurfaceMessage,
      state: sim2.state,
      authoredContentSha256: null,
    });

    let injectedShaBackfill = false;
    const shaRaceSpy = vi
      .spyOn(pool, 'query')
      .mockImplementation((...args: Parameters<typeof pool.query>) => {
        const sql =
          typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
        if (!injectedShaBackfill && /WITH\s+updated_surface\s+AS/i.test(sql)) {
          injectedShaBackfill = true;
          return (async () => {
            await origQuery(
              `UPDATE surfaces SET authored_content_sha256 = 'sha_backfilled_v2' WHERE session_id = $1 AND surface_id = $2`,
              [session.id, sim2.surfaceId]
            );
            return (origQuery as (...a: unknown[]) => Promise<unknown>)(...args);
          })() as unknown as ReturnType<typeof pool.query>;
        }
        return (origQuery as (...a: unknown[]) => unknown)(...args) as ReturnType<typeof pool.query>;
      });

    const shaRaceRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: session.id,
          surfaceId: sim2.surfaceId,
          submissionId: 'sub_cas_sha_race_1',
          fn: 'stepSimulation',
          args: { action: 'step' },
          expectedContentReleaseId: 'rel_cas_v2',
          expectedAuthoredContentSha256: null,
        }),
      })
    );
    shaRaceSpy.mockRestore();

    expect(injectedShaBackfill).toBe(true);
    expect(shaRaceRes.status).toBe(409);
    const shaRaceBody = (await shaRaceRes.json()) as { error: string };
    expect(shaRaceBody.error).toBe('surface_stale_conflict');

    const sim2After = await dbQuery<{ revision: number }>(
      `SELECT revision FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [session.id, sim2.surfaceId]
    );
    expect(sim2After.rows[0].revision).toBe(1);
    const sub2After = await dbQuery<{ submission_id: string }>(
      `SELECT submission_id FROM submissions WHERE session_id = $1 AND submission_id = 'sub_cas_sha_race_1'`,
      [session.id]
    );
    expect(sub2After.rows).toHaveLength(0);
  });

  async function seedMinimalPublishedLesson(params: {
    releaseId: string;
    namespace: string;
    lessonId: string;
  }) {
    const blueprint = {
      summary: 'Hooks lifecycle lesson summary.',
      learning_goal: 'Understand PreToolUse and PostToolUse hooks.',
      task_statement_ids: ['1.5'],
      teaching_beats: [
        {
          beat_id: 'b_intro',
          title: 'Intro to Hooks',
          target_concept: 'Hook events',
          exam_traps: [],
          check_goal: 'Explain PreToolUse',
          asset_ids: [],
        },
        {
          beat_id: 'b_deep',
          title: 'Blocking vs Allowing',
          target_concept: 'Exit code 2 blocking',
          exam_traps: [],
          check_goal: 'Differentiate exit code 2',
          asset_ids: [],
        },
      ],
    };

    await dbQuery(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, status)
       VALUES ($1, $2, 'v1', '{}'::jsonb, 'published')`,
      [params.releaseId, `sha_${params.releaseId}`]
    );
    await dbQuery(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES ($1, $2, 'v1')`,
      [params.releaseId, params.namespace]
    );
    await dbQuery(
      `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, activated_by)
       VALUES (1, $1, $2, 'test')
       ON CONFLICT (singleton_id) DO UPDATE
         SET content_release_id = EXCLUDED.content_release_id,
             pinecone_namespace = EXCLUDED.pinecone_namespace`,
      [params.releaseId, params.namespace]
    );
    await dbQuery(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
       VALUES ($1, 'ccaf', 'CCA-F', 'CCA-F', 'v1.2')`,
      [params.releaseId]
    );
    await dbQuery(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, 'd1', 'ccaf', 'Domain 1', 100, 0)`,
      [params.releaseId]
    );
    await dbQuery(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
       VALUES ($1, 'topic-1-1', 'd1', 'Topic 1.1', 0)`,
      [params.releaseId]
    );
    await dbQuery(
      `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256)
       VALUES ($1, $2, 'topic-1-1', 'Lesson 1', 'lesson-1', 0, $3::jsonb, $4)`,
      [params.releaseId, params.lessonId, JSON.stringify(blueprint), `lsha_${params.releaseId}`]
    );
    await dbQuery(
      `INSERT INTO source_refs (content_release_id, owner_type, owner_id, ref_type, ref_value, scope_constraint, display_order)
       VALUES ($1, 'lesson', $2, 'section_key', 'agent-sdk/hooks#pre', 'standard', 0)`,
      [params.releaseId, params.lessonId]
    );
  }

  it('keeps an active running Tutor turn running when learner advances lesson progress via POST /api/lesson/progress (#146) while still fencing explicit stop', async () => {
    const { stopRunningTutorTurn } = await import('@/lib/db/tutor-sessions');
    await seedMinimalPublishedLesson({
      releaseId: 'rel_prog_fence_1',
      namespace: 'ns_prog_fence_1',
      lessonId: 'topic-1-1-lesson-1',
    });
    const learner = await upsertLearnerByWorkOsUserId('wos_prog_fence', 'prog-fence@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
    });
    const { session } = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: 'rel_prog_fence_1',
      pinnedCorpusNamespace: 'ns_prog_fence_1',
      totalBeats: 2,
    });

    const adm = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_prog_fence_1',
      resolvedNamespace: 'ns_prog_fence_1',
    });
    expect(adm.admitted).toBe(true);
    if (!adm.admitted) return;
    expect(adm.turn.status).toBe('running');
    expect(adm.turn.generation).toBe(1);

    // Direct learner navigation via POST /api/lesson/progress MUST NOT stop the running turn (#146)
    const progressRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: session.id,
          action: 'advance_beat',
        }),
      })
    );
    expect(progressRes.status).toBe(200);
    const progressBody = (await progressRes.json()) as {
      ok: boolean;
      progress: { currentBeatIndex: number };
    };
    expect(progressBody.ok).toBe(true);
    expect(progressBody.progress.currentBeatIndex).toBe(1);

    const runningAfterNav = await getRunningTurnForSession(session.id);
    expect(runningAfterNav?.id).toBe(adm.turn.id);
    expect(runningAfterNav?.status).toBe('running');

    // Explicit stop still bumps generation so stale workers are fenced
    const stopped = await stopRunningTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: adm.turn.id,
    });
    expect(stopped?.status).toBe('stopped');
    expect(Number(stopped?.generation)).toBeGreaterThan(adm.turn.generation);
    expect(await getRunningTurnForSession(session.id)).toBeNull();

    // Late writes from the stale turn generation MUST be rejected by the DB fence
    const lateFinalize = await finalizeTutorTurnFenced({
      turnId: adm.turn.id,
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_prog_fence_1',
      expectedGeneration: adm.turn.generation,
      status: 'completed',
      finishReason: 'stop',
      inputTokens: 50,
      completionTokens: 20,
      cachedTokens: 0,
      userMessageText: null,
      assistantMessageText: null,
    });
    expect(lateFinalize.committed).toBe(false);
    expect(lateFinalize.fenced).toBe(true);

    const lateProgress = await applyLessonProgressActionForLearner({
      sessionId: session.id,
      learnerId: learner.id,
      mutation: { action: 'go_to_beat', beatIndex: 0 },
      fencedTurn: { turnId: adm.turn.id, expectedGeneration: adm.turn.generation },
    });
    expect(lateProgress.ok).toBe(false);
    if (!lateProgress.ok) {
      expect(lateProgress.code).toBe('FENCED');
    }
  });

  it('defers Pinecone preload when startOrResumeLessonSession is called with deferPreload: true (area-bundle-render-perf F3)', async () => {
    await seedMinimalPublishedLesson({
      releaseId: 'rel_defer_preload_1',
      namespace: 'ns_defer_preload_1',
      lessonId: 'topic-1-1-lesson-1',
    });
    const learner = await upsertLearnerByWorkOsUserId('wos_defer_preload', 'defer@example.com');

    const pineconeAdapter = createInMemoryPineconeAdapter(
      [
        {
          id: 'chunk_hooks_pre_1',
          score: 0.95,
          chunkText: 'PreToolUse hooks can block tool calls via exit code 2.',
          headingPath: 'Hooks > PreToolUse',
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
      { namespace: 'ns_defer_preload_1' }
    );
    const fetchCoreSpy = vi.spyOn(pineconeAdapter, 'fetchCoreLessonSources');
    setPineconeAdapter(pineconeAdapter);

    // 1. Cold session creation with deferPreload: true -> preloadPending: true, 0 Pinecone calls
    const created = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      deferPreload: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.context.preloadPending).toBe(true);
    expect(created.context.preloadPineconeMs).toBeUndefined();
    expect(fetchCoreSpy).toHaveBeenCalledTimes(0);

    const dto = buildProductionSessionStateResponse(created.context, {
      learnerId: learner.id,
      userId: learner.id,
      workosUserId: learner.workosUserId,
      email: learner.email,
      authMethod: 'test_cookie',
      sessionId: 'sess_defer_1',
      isGuest: false,
    });
    expect(dto.preloadPending).toBe(true);

    // 2. Cold resume by sessionId and by lessonId with deferPreload: true -> still 0 Pinecone calls
    const resumedById = await startOrResumeLessonSession({
      learnerId: learner.id,
      sessionId: created.context.session.id,
      deferPreload: true,
    });
    expect(resumedById.ok).toBe(true);
    if (!resumedById.ok) return;
    expect(resumedById.context.preloadPending).toBe(true);
    expect(fetchCoreSpy).toHaveBeenCalledTimes(0);

    const resumedByLesson = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      deferPreload: true,
    });
    expect(resumedByLesson.ok).toBe(true);
    if (!resumedByLesson.ok) return;
    expect(resumedByLesson.context.preloadPending).toBe(true);
    expect(fetchCoreSpy).toHaveBeenCalledTimes(0);

    // 3. Control: non-deferred resume executes Pinecone preload (proves source_refs genuinely trigger Pinecone)
    const preloaded = await startOrResumeLessonSession({
      learnerId: learner.id,
      sessionId: created.context.session.id,
    });
    expect(preloaded.ok).toBe(true);
    if (!preloaded.ok) return;
    expect(preloaded.context.preloadPending).toBeUndefined();
    expect(fetchCoreSpy).toHaveBeenCalledTimes(1);
    expect(preloaded.context.citations.length).toBeGreaterThan(0);
  });

  it('recovers cleanly via SAVEPOINT when linkSubmissionToLogicalTurn hits a concurrent 23505 unique violation without aborting the outer transaction', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_sp_23505', 'sp-23505@example.com');
    await dbQuery(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, status)
       VALUES ('rel_sp_1', 'sha_sp_1', 'v1', '{}'::jsonb, 'published')`
    );
    const { session } = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: 'rel_sp_1',
      pinnedCorpusNamespace: 'ns_sp_1',
      totalBeats: 2,
    });
    const sim = compileSimulationLabSurface({
      surfaceId: 'sim_sp_test',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
      title: 'Savepoint Test',
      scenarioSummary: 'Verify SAVEPOINT recovery on concurrent 23505.',
    });
    await upsertProductionSurface({
      sessionId: session.id,
      surfaceId: sim.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: sim.title,
      createSurfaceMessage: sim.createSurfaceMessage,
      state: sim.state,
    });
    await dbQuery(
      `INSERT INTO submissions (session_id, submission_id, surface_id, fn, request_hash, response_json, resulting_revision, logical_turn_id)
       VALUES ($1, 'sub_sp_a', $2, 'stepSimulation', 'h_sp_a', '{}', 2, NULL),
              ($1, 'sub_sp_b', $2, 'stepSimulation', 'h_sp_b', '{}', 3, NULL)`,
      [session.id, sim.surfaceId]
    );

    const pool = await getDbPool();
    const origConnect = pool.connect.bind(pool);
    let injectedRace = false;
    let commitCommand: string | null = null;

    const connectSpy = vi.spyOn(pool, 'connect').mockImplementationOnce((async () => {
      const client = await origConnect();
      const origClientQuery = client.query.bind(client);
      const origRelease = client.release.bind(client);
      (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
        const sql =
          typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
        if (!injectedRace && /UPDATE\s+submissions\s+SET\s+logical_turn_id\s*=/i.test(sql)) {
          injectedRace = true;
          return (async () => {
            await dbQuery(
              `UPDATE submissions SET logical_turn_id = 'lt_sp_race_1' WHERE session_id = $1 AND submission_id = 'sub_sp_a'`,
              [session.id]
            );
            return (origClientQuery as (...a: unknown[]) => Promise<unknown>)(...args);
          })();
        }
        if (/^\s*COMMIT\s*;?\s*$/i.test(sql)) {
          return (origClientQuery as (...a: unknown[]) => Promise<{ command?: string }>)(...args).then(
            (res) => {
              commitCommand = res?.command ?? null;
              return res;
            }
          );
        }
        return (origClientQuery as (...a: unknown[]) => unknown)(...args);
      };
      client.release = ((err?: Error | boolean) => {
        (client as unknown as { query: unknown }).query = origClientQuery;
        client.release = origRelease;
        return origRelease(err);
      }) as typeof client.release;
      return client;
    }) as typeof pool.connect);

    const linkRes = await linkSubmissionToLogicalTurn({
      sessionId: session.id,
      submissionId: 'sub_sp_b',
      logicalTurnId: 'lt_sp_race_1',
    });
    connectSpy.mockRestore();

    expect(injectedRace).toBe(true);
    expect(linkRes).toEqual({
      ok: false,
      reason: 'LOGICAL_TURN_ALREADY_LINKED',
    });
    // Without a SAVEPOINT around the UPDATE, Postgres aborts the outer tx and COMMIT returns 'ROLLBACK'.
    expect(commitCommand).toBe('COMMIT');
  });
});
