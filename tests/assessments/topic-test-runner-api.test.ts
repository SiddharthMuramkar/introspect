import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertNoSecretFields } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import type { ActiveAttemptDetailDTO, AssessmentBriefingDTO, SaveResponseResultDTO } from '@/lib/assessments/types';
import type { CourseHomeDTO } from '@/lib/course/home-service';
import {
  TEST_SESSION_COOKIE_NAME,
  mintTestSessionToken,
  resetAllTestAdapters,
} from '@/lib/testing/adapters';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as briefingGet } from '@/app/api/assessments/[formId]/briefing/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { upsertTestLessonProgress } from '../course/seed-fixtures';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t32-runner-v1';
const NAMESPACE = 'ns-t32-runner-v1';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

async function startTestAttempt(token: string, formId = 'tt-1-3-end'): Promise<string> {
  const res = await assessmentStartPost(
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
  expect([200, 201]).toContain(res.status);
  const data = (await res.json()) as { attemptId: string };
  return data.attemptId;
}

describe('Ticket #32 — Plain Topic Test Runner APIs, Shuffle Persistence, Monotonic Saves, Zero Secrets & Course Home Priority 0', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t32_runner');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't32-runner-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't32-runner-test',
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

  it('persists shuffled item & A-D opaque option order across reloads, shuffles across fresh attempts, and leaks ZERO secrets', async () => {
    const token = mintTestSessionToken({
      workosUserId: 'wos_t32_shuffle',
      email: 'shuffle@example.com',
    });

    const attemptId = await startTestAttempt(token);

    // Read attempt twice (simulating reload) -> MUST be byte-identical shuffled order!
    const read1 = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(read1.status).toBe(200);
    const body1 = (await read1.json()) as ActiveAttemptDetailDTO;
    assertNoSecretFields(body1, 'GET /api/attempts/[id] #1');

    // Verify zero secret rationale/explanation strings from tt-1-3-end.yaml appear anywhere
    const serialized1 = JSON.stringify(body1);
    expect(serialized1).not.toContain('correctOptionId');
    expect(serialized1).not.toContain('correct_option_id');
    expect(serialized1).not.toContain('probabilistic_vs_deterministic');
    expect(serialized1).not.toContain('wrong_scope_or_precedence');
    expect(serialized1).not.toContain('invented_or_misnamed_mechanic');
    expect(serialized1).not.toContain('grading_source_refs');
    expect(serialized1).not.toContain('PreToolUse runs deterministically before tool execution');

    expect(body1.questionCount).toBe(6);
    expect(body1.items).toHaveLength(6);
    for (let i = 0; i < 6; i += 1) {
      expect(body1.items[i].itemPosition).toBe(i);
      expect(body1.items[i].options.map((o) => o.displayLetter)).toEqual(['A', 'B', 'C', 'D']);
      for (const opt of body1.items[i].options) {
        expect(opt.optionId).toMatch(/^opt_/);
      }
    }

    const read2 = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(read2.status).toBe(200);
    const body2 = (await read2.json()) as ActiveAttemptDetailDTO;

    expect(body2.items.map((i) => i.itemId)).toEqual(body1.items.map((i) => i.itemId));
    expect(
      body2.items.map((i) => i.options.map((o) => `${o.displayLetter}:${o.optionId}`))
    ).toEqual(body1.items.map((i) => i.options.map((o) => `${o.displayLetter}:${o.optionId}`)));

    // Abandon and run multiple fresh attempts to confirm cryptographic shuffling varies order
    await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId }) }
    );

    // Abandoned attempt GET withholds items and secrets completely
    const abandonedRead = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(abandonedRead.status).toBe(200);
    const abandonedBody = (await abandonedRead.json()) as ActiveAttemptDetailDTO;
    assertNoSecretFields(abandonedBody, 'GET /api/attempts/[id] (abandoned)');
    expect(abandonedBody.status).toBe('abandoned');
    expect(abandonedBody.items).toEqual([]);

    // Start 4 more attempts and verify order signatures vary (P(all 5 identical) < 1e-10)
    const signatures = new Set<string>([
      body1.items.map((i) => `${i.itemId}:${i.options.map((o) => o.optionId).join(',')}`).join('|'),
    ]);
    for (let k = 0; k < 4; k += 1) {
      const nextId = await startTestAttempt(token);
      const nextRes = await attemptGet(
        new Request(`${APP_ORIGIN}/api/attempts/${nextId}`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ attemptId: nextId }) }
      );
      const nextBody = (await nextRes.json()) as ActiveAttemptDetailDTO;
      signatures.add(
        nextBody.items
          .map((i) => `${i.itemId}:${i.options.map((o) => o.optionId).join(',')}`)
          .join('|')
      );
      await attemptAbandonPost(
        new Request(`${APP_ORIGIN}/api/attempts/${nextId}/abandon`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ confirmed: true }),
        }),
        { params: Promise.resolve({ attemptId: nextId }) }
      );
    }
    expect(signatures.size).toBeGreaterThan(1);
  });

  it('enforces strictly monotonic sequence_rev, rejects invalid option_ids, enforces cross-learner ownership, and handles submission cleanly', async () => {
    const learnerA = await upsertLearnerByWorkOsUserId('wos_t32_mono_a', 'mono-a@example.com');
    const learnerB = await upsertLearnerByWorkOsUserId('wos_t32_mono_b', 'mono-b@example.com');
    const tokenA = mintTestSessionToken({ workosUserId: learnerA.workosUserId, email: learnerA.email });
    const tokenB = mintTestSessionToken({ workosUserId: learnerB.workosUserId, email: learnerB.email });

    const attemptId = await startTestAttempt(tokenA);

    const detail = (await (
      await attemptGet(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
          headers: { Cookie: cookieHeader(tokenA) },
        }),
        { params: Promise.resolve({ attemptId }) }
      )
    ).json()) as ActiveAttemptDetailDTO;

    const item0 = detail.items[0];
    const optA = item0.options[0].optionId;
    const optB = item0.options[1].optionId;
    const optC = item0.options[2].optionId;
    const foreignOpt = detail.items[1].options[0].optionId;

    // Cross-learner isolation: Learner B cannot read, save, abandon, or submit Learner A's attempt
    const readB = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: cookieHeader(tokenB) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(readB.status).toBe(404);

    const saveB = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(tokenB),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: optA, flagged: false, sequenceRev: 1 }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
    );
    expect(saveB.status).toBe(404);

    // Invalid optionId belonging to another question -> 400
    const badOptRes = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: foreignOpt, flagged: false, sequenceRev: 1 }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
    );
    expect(badOptRes.status).toBe(400);

    // Monotonic save rev 1
    const r1 = (await (
      await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
          method: 'PUT',
          headers: {
            Cookie: cookieHeader(tokenA),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ selectedOptionId: optA, flagged: false, sequenceRev: 1 }),
        }),
        { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
      )
    ).json()) as SaveResponseResultDTO;
    expect(r1).toMatchObject({ ok: true, stale: false, selectedOptionId: optA, flagged: false, sequenceRev: 1 });

    // Newer save rev 3 arrives before rev 2
    const r3 = (await (
      await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
          method: 'PUT',
          headers: {
            Cookie: cookieHeader(tokenA),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ selectedOptionId: optB, flagged: true, sequenceRev: 3 }),
        }),
        { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
      )
    ).json()) as SaveResponseResultDTO;
    expect(r3).toMatchObject({ ok: true, stale: false, selectedOptionId: optB, flagged: true, sequenceRev: 3 });

    // Out-of-order late save rev 2 MUST NOT roll back rev 3!
    const r2Stale = (await (
      await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
          method: 'PUT',
          headers: {
            Cookie: cookieHeader(tokenA),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ selectedOptionId: optA, flagged: false, sequenceRev: 2 }),
        }),
        { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
      )
    ).json()) as SaveResponseResultDTO;
    expect(r2Stale).toMatchObject({
      ok: true,
      stale: true,
      selectedOptionId: optB,
      flagged: true,
      sequenceRev: 3,
    });

    // Duplicate rev 3 MUST NOT overwrite rev 3!
    const r3Dup = (await (
      await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
          method: 'PUT',
          headers: {
            Cookie: cookieHeader(tokenA),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ selectedOptionId: optC, flagged: false, sequenceRev: 3 }),
        }),
        { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
      )
    ).json()) as SaveResponseResultDTO;
    expect(r3Dup).toMatchObject({
      ok: true,
      stale: true,
      selectedOptionId: optB,
      flagged: true,
      sequenceRev: 3,
    });

    // Flag-only save on item 1 (selectedOptionId: null) succeeds
    const rItem1 = (await (
      await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/1`, {
          method: 'PUT',
          headers: {
            Cookie: cookieHeader(tokenA),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ selectedOptionId: null, flagged: true, sequenceRev: 1 }),
        }),
        { params: Promise.resolve({ attemptId, itemPosition: '1' }) }
      )
    ).json()) as SaveResponseResultDTO;
    expect(rItem1).toMatchObject({ ok: true, stale: false, selectedOptionId: null, flagged: true, sequenceRev: 1 });

    // Submit transitions in_progress -> submitted, releases global lock, appears in briefing history
    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(submitRes.status).toBe(200);
    const submitBody = (await submitRes.json()) as {
      ok: boolean;
      attemptId: string;
      status: string;
      resultsUrl: string;
    };
    assertNoSecretFields(submitBody, 'POST /api/attempts/[id]/submit');
    expect(submitBody).toMatchObject({
      ok: true,
      attemptId,
      status: 'submitted',
      resultsUrl: `/attempts/${attemptId}/results`,
    });

    // Edits after submission rejected with 409
    const postSubmitEdit = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId: optC, flagged: false, sequenceRev: 4 }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
    );
    expect(postSubmitEdit.status).toBe(409);

    // Briefing now lists ONLY the submitted attempt with answeredCount=1, questionCount=6
    const briefing = (await (
      await briefingGet(
        new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/briefing`, {
          headers: { Cookie: cookieHeader(tokenA) },
        }),
        { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
      )
    ).json()) as AssessmentBriefingDTO;
    expect(briefing.activeAttempt).toBeNull();
    expect(briefing.pastAttempts).toHaveLength(1);
    expect(briefing.pastAttempts[0]).toMatchObject({
      attemptId,
      status: 'submitted',
      answeredCount: 1,
      questionCount: 6,
      resultsUrl: `/attempts/${attemptId}/results`,
    });
  });

  it('enforces Course Home Priority 0 (Resume Topic Test) above in_progress Lessons and enforces partial unique index at Postgres level', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_t32_priority0', 'p0@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // Learner has an in_progress Lesson (Priority 1)
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-1-3-lesson-3',
      status: 'in_progress',
      updatedAtIso: '2026-12-23T11:00:00.000Z',
    });

    const beforeHome = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, {
          headers: { Cookie: cookieHeader(token) },
        })
      )
    ).json()) as CourseHomeDTO;
    expect(beforeHome.primaryAction.kind).toBe('continue_lesson');

    // Start a Topic Test -> Priority 0 MUST preempt continue_lesson immediately!
    const attemptId = await startTestAttempt(token);

    // Verify Postgres partial unique index blocks a raw duplicate in_progress row!
    await expect(
      dbQuery(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, topic_id,
           pinned_content_release_id, pinned_corpus_namespace, status
         )
         VALUES ('att_dup_violate', $1, 'tt-1-3-end', 'topic_test', 'topic-1-3', $2, $3, 'in_progress')`,
        [learner.id, RELEASE_ID, NAMESPACE]
      )
    ).rejects.toThrow(/attempts_one_in_progress_per_learner_idx|duplicate key/i);

    const activeHome = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, {
          headers: { Cookie: cookieHeader(token) },
        })
      )
    ).json()) as CourseHomeDTO;
    assertNoSecretFields(activeHome, 'GET /api/course/home (active attempt)');
    expect(activeHome.primaryAction.kind).toBe('resume_attempt');
    expect(activeHome.primaryAction.attemptId).toBe(attemptId);
    expect(activeHome.primaryAction.ctaHref).toBe(`/attempts/${attemptId}`);
    expect(activeHome.primaryAction.ctaLabel).toBe('Resume topic test');

    // Abandon attempt -> Course Home returns immediately to continue_lesson!
    await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId }) }
    );

    const afterHome = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, {
          headers: { Cookie: cookieHeader(token) },
        })
      )
    ).json()) as CourseHomeDTO;
    expect(afterHome.primaryAction.kind).toBe('continue_lesson');
    expect(afterHome.primaryAction.attemptId).toBeNull();
  });

  it('rejects int4-overflow itemPosition with 400 and preserves selectedOptionId on flag-only PUT without selectedOptionId (mastery-grading-F6 & multi-tab-races-F4)', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_t32_f6_f4', 't32-f6f4@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
    });

    const startRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect(startRes.status).toBe(201);
    const { attemptId } = (await startRes.json()) as { attemptId: string };

    const detail = (await (
      await attemptGet(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ attemptId }) }
      )
    ).json()) as ActiveAttemptDetailDTO;
    const chosenOptionId = detail.items[0].options[0].optionId;

    // 1. int4 overflow itemPosition must return 400 (never 500 PG 22003)
    const overflowRes = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/9999999999`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedOptionId: chosenOptionId,
          flagged: false,
          sequenceRev: 1,
        }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: '9999999999' }) }
    );
    expect(overflowRes.status).toBe(400);

    // 2. Save a valid pick at sequenceRev=1
    const pickRes = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedOptionId: chosenOptionId,
          flagged: false,
          sequenceRev: 1,
        }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
    );
    expect(pickRes.status).toBe(200);

    // 3. Flag-only PUT omitting selectedOptionId at sequenceRev=2 must preserve chosenOptionId!
    const flagOnlyRes = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          flagged: true,
          sequenceRev: 2,
        }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
    );
    expect(flagOnlyRes.status).toBe(200);
    const flagOnlyBody = (await flagOnlyRes.json()) as {
      selectedOptionId: string | null;
      flagged: boolean;
      sequenceRev: number;
    };
    expect(flagOnlyBody.selectedOptionId).toBe(chosenOptionId);
    expect(flagOnlyBody.flagged).toBe(true);
    expect(flagOnlyBody.sequenceRev).toBe(2);
  });
});
