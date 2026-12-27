import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertNoSecretFields } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { closeDbPools } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import type {
  ActiveAttemptDetailDTO,
  AttemptResultsDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  mintTestSessionToken,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as attemptResultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3250';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t150-server-v1';
const NAMESPACE = 'ns-t150-server-v1';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

describe('Ticket #150 — Server last-click-wins & independent answer/flag saves', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t150_srv');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't150-server-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't150-server-test',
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

  async function startAttempt(token: string, formId = 'tt-1-3-end'): Promise<ActiveAttemptDetailDTO> {
    const startRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${formId}/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId }) }
    );
    expect([200, 201]).toContain(startRes.status);
    const { attemptId } = (await startRes.json()) as { attemptId: string };

    const getRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(getRes.status).toBe(200);
    return (await getRes.json()) as ActiveAttemptDetailDTO;
  }

  async function putResponse(
    token: string,
    attemptId: string,
    itemPosition: number,
    body: Record<string, unknown>
  ): Promise<Response> {
    return responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/${itemPosition}`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: String(itemPosition) }) }
    );
  }

  it('resolves two-device answer conflicts by last-clicked server timestamp regardless of arrival order or sequenceRev', async () => {
    setServerClock(createFixedClock('2026-12-27T14:00:00.000Z'));
    const learner = await upsertLearnerByWorkOsUserId('wos_t150_lww', 'lww@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });
    const attempt = await startAttempt(token);

    const q0 = attempt.items[0];
    const q1 = attempt.items[1];
    const [q0OptA, q0OptB] = [q0.options[0].optionId, q0.options[1].optionId];
    const [q1OptA, q1OptB] = [q1.options[0].optionId, q1.options[1].optionId];

    const t1 = Date.parse('2026-12-27T14:00:01.000Z');
    const t2 = Date.parse('2026-12-27T14:00:02.000Z');

    // Q0: Device A clicks earlier (t1, rev 3) and arrives FIRST;
    //     Device B clicks later (t2, rev 1) and arrives SECOND -> Device B MUST win!
    const q0ResA = await putResponse(token, attempt.attemptId, 0, {
      selectedOptionId: q0OptA,
      sequenceRev: 3,
      answerUpdatedAtMs: t1,
    });
    expect(q0ResA.status).toBe(200);
    const q0BodyA = (await q0ResA.json()) as SaveResponseResultDTO;
    expect(q0BodyA).toMatchObject({
      ok: true,
      stale: false,
      selectedOptionId: q0OptA,
      answerUpdatedAtMs: t1,
    });

    const q0ResB = await putResponse(token, attempt.attemptId, 0, {
      selectedOptionId: q0OptB,
      sequenceRev: 1,
      answerUpdatedAtMs: t2,
    });
    expect(q0ResB.status).toBe(200);
    const q0BodyB = (await q0ResB.json()) as SaveResponseResultDTO;
    expect(q0BodyB).toMatchObject({
      ok: true,
      stale: false,
      selectedOptionId: q0OptB,
      answerUpdatedAtMs: t2,
    });
    expect(q0BodyB.sequenceRev).toBeGreaterThan(q0BodyA.sequenceRev);

    // Q1: Device B clicks later (t2, rev 1) and arrives FIRST;
    //     Device A clicks earlier (t1, rev 5) and arrives SECOND -> Device B MUST STILL win!
    const q1ResB = await putResponse(token, attempt.attemptId, 1, {
      selectedOptionId: q1OptB,
      sequenceRev: 1,
      answerUpdatedAtMs: t2,
    });
    expect(q1ResB.status).toBe(200);

    const q1ResA = await putResponse(token, attempt.attemptId, 1, {
      selectedOptionId: q1OptA,
      sequenceRev: 5,
      answerUpdatedAtMs: t1,
    });
    expect(q1ResA.status).toBe(200);
    const q1BodyA = (await q1ResA.json()) as SaveResponseResultDTO;
    expect(q1BodyA).toMatchObject({
      ok: true,
      stale: true,
      selectedOptionId: q1OptB,
      answerUpdatedAtMs: t2,
    });

    // Idempotent retry of Device B's exact same click on Q1 (e.g. after lost reply) is NOT stale
    const q1RetryB = await putResponse(token, attempt.attemptId, 1, {
      selectedOptionId: q1OptB,
      sequenceRev: 1,
      answerUpdatedAtMs: t2,
    });
    expect(q1RetryB.status).toBe(200);
    expect((await q1RetryB.json()) as SaveResponseResultDTO).toMatchObject({
      ok: true,
      stale: false,
      selectedOptionId: q1OptB,
      answerUpdatedAtMs: t2,
    });

    // GET attempt returns timestamps and winning options with zero secret fields
    const freshRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(freshRes.status).toBe(200);
    const fresh = (await freshRes.json()) as ActiveAttemptDetailDTO;
    assertNoSecretFields(fresh, 'GET attempt with timestamps');
    expect(fresh.items[0].response.selectedOptionId).toBe(q0OptB);
    expect(fresh.items[0].response.answerUpdatedAtMs).toBe(t2);
    expect(fresh.items[1].response.selectedOptionId).toBe(q1OptB);
    expect(fresh.items[1].response.answerUpdatedAtMs).toBe(t2);

    // Submit and verify graded items match the last-clicked options
    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/submit`, {
        method: 'POST',
        headers: { Cookie: cookieHeader(token), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(submitRes.status).toBe(200);

    const resultsRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(resultsRes.status).toBe(200);
    const results = (await resultsRes.json()) as AttemptResultsDTO;
    expect(results.items[0].selectedOptionId).toBe(q0OptB);
    expect(results.items[1].selectedOptionId).toBe(q1OptB);
  });

  it('keeps answer and flag saves completely independent so flags never overwrite or clear answers and vice versa', async () => {
    setServerClock(createFixedClock('2026-12-27T14:05:00.000Z'));
    const learner = await upsertLearnerByWorkOsUserId('wos_t150_indep', 'indep@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });
    const attempt = await startAttempt(token);

    const q0 = attempt.items[0];
    const [optA, optB] = [q0.options[0].optionId, q0.options[1].optionId];

    const t1 = Date.parse('2026-12-27T14:05:01.000Z');
    const t2 = Date.parse('2026-12-27T14:05:02.000Z');
    const t3 = Date.parse('2026-12-27T14:05:03.000Z');
    const t4 = Date.parse('2026-12-27T14:05:04.000Z');

    // 1. Flag-only save first (t2)
    const rFlag1 = await putResponse(token, attempt.attemptId, 0, {
      flagged: true,
      sequenceRev: 1,
      flagUpdatedAtMs: t2,
    });
    expect(rFlag1.status).toBe(200);
    expect((await rFlag1.json()) as SaveResponseResultDTO).toMatchObject({
      ok: true,
      stale: false,
      selectedOptionId: null,
      flagged: true,
      flagUpdatedAtMs: t2,
      answerUpdatedAtMs: null,
    });

    // 2. Answer-only save with EARLIER timestamp (t1) MUST STILL be accepted (no answer yet) AND keep flagged: true!
    const rAns1 = await putResponse(token, attempt.attemptId, 0, {
      selectedOptionId: optA,
      sequenceRev: 1,
      answerUpdatedAtMs: t1,
    });
    expect(rAns1.status).toBe(200);
    expect((await rAns1.json()) as SaveResponseResultDTO).toMatchObject({
      ok: true,
      stale: false,
      selectedOptionId: optA,
      flagged: true,
      answerUpdatedAtMs: t1,
      flagUpdatedAtMs: t2,
    });

    // 3. Newer answer-only save (t3) updates option without clearing flag
    const rAns2 = await putResponse(token, attempt.attemptId, 0, {
      selectedOptionId: optB,
      sequenceRev: 2,
      answerUpdatedAtMs: t3,
    });
    expect(rAns2.status).toBe(200);
    expect((await rAns2.json()) as SaveResponseResultDTO).toMatchObject({
      ok: true,
      stale: false,
      selectedOptionId: optB,
      flagged: true,
      answerUpdatedAtMs: t3,
      flagUpdatedAtMs: t2,
    });

    // 4. Stale flag-only save (t1 < t2) does NOT flip flag back to false and does NOT touch optB
    const rFlagStale = await putResponse(token, attempt.attemptId, 0, {
      flagged: false,
      sequenceRev: 5,
      flagUpdatedAtMs: t1,
    });
    expect(rFlagStale.status).toBe(200);
    expect((await rFlagStale.json()) as SaveResponseResultDTO).toMatchObject({
      ok: true,
      stale: true,
      selectedOptionId: optB,
      flagged: true,
      answerUpdatedAtMs: t3,
      flagUpdatedAtMs: t2,
    });

    // 5. Newer flag-only save (t4 > t2) unflags without changing optB
    const rFlagNew = await putResponse(token, attempt.attemptId, 0, {
      flagged: false,
      sequenceRev: 1,
      flagUpdatedAtMs: t4,
    });
    expect(rFlagNew.status).toBe(200);
    expect((await rFlagNew.json()) as SaveResponseResultDTO).toMatchObject({
      ok: true,
      stale: false,
      selectedOptionId: optB,
      flagged: false,
      answerUpdatedAtMs: t3,
      flagUpdatedAtMs: t4,
    });
  });
});
