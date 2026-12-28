import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, withTransaction } from '@/lib/db/pool';
import {
  admitTutorTurn,
  createOrGetPinnedLessonSession,
  finalizeTutorTurnFenced,
  getLatestIncompleteTurnForSession,
  getRunningTurnForSession,
  listTutorSessionMessages,
  saveRunningTurnProgressFenced,
  startRunningTurnTracking,
  stopRunningTutorTurn,
} from '@/lib/db/tutor-sessions';
import { appendStepOpenerMessageInTx, ensureInitialStepOpenerMessage } from '@/lib/lesson/step-openers';
import type { TeachingBeatDTO } from '@/lib/contracts';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const RELEASE_ID = 'rel-turn-persist-v1';
const NAMESPACE = 'ns-turn-persist-v1';

const BEAT_1: TeachingBeatDTO = {
  beatIndex: 0,
  beatId: 'beat_1_intro',
  title: 'Step 1',
  targetConcept: 'First concept',
  examTraps: [],
  checkGoal: 'Understand step 1',
  assetIds: [],
  learner: {
    title: 'Step 1 title',
    explain: 'Explain 1',
    tryIt: 'Try 1',
    opener: 'Welcome to Step 1.',
    starters: [],
  },
};

const BEAT_2: TeachingBeatDTO = {
  beatIndex: 1,
  beatId: 'beat_2_next',
  title: 'Step 2',
  targetConcept: 'Second concept',
  examTraps: [],
  checkGoal: 'Understand step 2',
  assetIds: [],
  learner: {
    title: 'Step 2 title',
    explain: 'Explain 2',
    tryIt: 'Try 2',
    opener: 'Welcome to Step 2.',
    starters: [],
  },
};

describe('Ticket #146 DB turn persistence, anchor_seq ordering, stop preservation & assessment hiding', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t146_turn_persist');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    await dbQuery(
      `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ($1, 'sha_t146', 'v1', 'published', '{}'::jsonb, 'test')
       ON CONFLICT (id) DO NOTHING`,
      [RELEASE_ID]
    );
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  async function createSession(key: string) {
    const learner = await upsertLearnerByWorkOsUserId(`wos_${key}`, `${key}@example.com`);
    const created = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: RELEASE_ID,
      pinnedCorpusNamespace: NAMESPACE,
      totalBeats: 2,
    });
    await ensureInitialStepOpenerMessage({
      sessionId: created.session.id,
      beat: BEAT_1,
      existingMessages: [],
    });
    return { learner, session: created.session };
  }

  it('keeps a running reply and its completed/stopped text strictly ABOVE a Step 2 opener added while running', async () => {
    const { learner, session } = await createSession('anchor_order');

    const adm = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_step1_q',
      resolvedNamespace: NAMESPACE,
      beatIndex: 0,
      beatId: 'beat_1_intro',
      lessonView: 'step',
    });
    expect(adm.admitted).toBe(true);
    if (!adm.admitted) return;

    const userMsg = {
      id: 'usr_step1_q',
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: 'Why does Step 1 check stop_reason?' }],
    };

    const tracking = await startRunningTurnTracking({
      turnId: adm.turn.id,
      sessionId: session.id,
      learnerId: learner.id,
      expectedGeneration: adm.turn.generation,
      userMessageJson: JSON.stringify(userMsg),
      estimatedInputTokens: 500,
    });
    expect(tracking.ok).toBe(true);
    expect(tracking.anchorSeq).toBe(2);

    // Learner clicks Next step -> Step 2 opener is appended WHILE Turn 1 is still running!
    await withTransaction(async (client) => {
      await client.query(`SELECT id FROM tutor_sessions WHERE id = $1 FOR NO KEY UPDATE`, [session.id]);
      await appendStepOpenerMessageInTx(client, {
        sessionId: session.id,
        beat: BEAT_2,
        now: new Date(),
      });
    });

    // Incremental partial flush saves running text fenced by generation
    const flushed = await saveRunningTurnProgressFenced({
      turnId: adm.turn.id,
      sessionId: session.id,
      expectedGeneration: adm.turn.generation,
      partialAssistantText: 'First sentence about stop_reason.',
      hasVisibleOutput: true,
      estimatedCompletionTokens: 12,
    });
    expect(flushed).toBe(true);

    const running = await getRunningTurnForSession(session.id);
    expect(running?.anchorSeq).toBe(2);
    expect(running?.partialAssistantText).toBe('First sentence about stop_reason.');
    expect(running?.hasVisibleOutput).toBe(true);
    expect(running?.userMessage?.parts).toEqual(userMsg.parts);

    // Complete Turn 1 -> its user & assistant messages must stand ABOVE Step 2's opener!
    const committed = await finalizeTutorTurnFenced({
      turnId: adm.turn.id,
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: adm.turn.logicalTurnId,
      expectedGeneration: adm.turn.generation,
      status: 'completed',
      finishReason: 'stop',
      inputTokens: 500,
      completionTokens: 40,
      cachedTokens: 0,
      userMessageText: JSON.stringify(userMsg),
      assistantMessageText: JSON.stringify({
        id: 'asst_step1_q',
        role: 'assistant',
        parts: [{ type: 'text', text: 'First sentence about stop_reason. Full explanation.' }],
      }),
    });
    expect(committed.committed).toBe(true);

    const msgs = await listTutorSessionMessages(session.id);
    expect(msgs.map((m) => [m.seq, m.role, (m.message.parts[0] as { text?: string })?.text])).toEqual([
      [1, 'assistant', 'Welcome to Step 1.'],
      [2, 'user', 'Why does Step 1 check stop_reason?'],
      [3, 'assistant', 'First sentence about stop_reason. Full explanation.'],
      [4, 'assistant', 'Welcome to Step 2.'],
    ]);
  });

  it('commits question + partial reply with messageStatus="stopped" on stop after visible text, and fences further flushes', async () => {
    const { learner, session } = await createSession('stop_with_text');

    const adm = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_stop_partial',
      resolvedNamespace: NAMESPACE,
    });
    expect(adm.admitted).toBe(true);
    if (!adm.admitted) return;

    const userMsg = {
      id: 'usr_stop_p',
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: 'Explain PreToolUse hooks' }],
    };
    await startRunningTurnTracking({
      turnId: adm.turn.id,
      sessionId: session.id,
      learnerId: learner.id,
      expectedGeneration: adm.turn.generation,
      userMessageJson: JSON.stringify(userMsg),
      estimatedInputTokens: 400,
    });
    await saveRunningTurnProgressFenced({
      turnId: adm.turn.id,
      sessionId: session.id,
      expectedGeneration: adm.turn.generation,
      partialAssistantText: 'PreToolUse runs before any tool executes.',
      hasVisibleOutput: true,
      estimatedCompletionTokens: 15,
    });

    const stopped = await stopRunningTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: adm.turn.id,
    });
    expect(stopped?.status).toBe('stopped');
    expect(stopped?.hasVisibleOutput).toBe(true);

    // Late flush with old generation MUST be fenced!
    const lateFlush = await saveRunningTurnProgressFenced({
      turnId: adm.turn.id,
      sessionId: session.id,
      expectedGeneration: adm.turn.generation,
      partialAssistantText: 'LATE TEXT MUST NOT OVERWRITE',
      hasVisibleOutput: true,
      estimatedCompletionTokens: 99,
    });
    expect(lateFlush).toBe(false);

    const msgs = await listTutorSessionMessages(session.id);
    expect(msgs).toHaveLength(3); // opener + user + stopped partial assistant
    expect(msgs[1].role).toBe('user');
    expect(msgs[2].role).toBe('assistant');
    expect(msgs[2].messageStatus).toBe('stopped');
    expect((msgs[2].message.parts[0] as { text?: string })?.text).toBe(
      'PreToolUse runs before any tool executes.'
    );
  });

  it('keeps stopped-before-first-word question on turns (0 rows in messages) and lets retry reuse logicalTurnId without duplicating question', async () => {
    const { learner, session } = await createSession('stop_early_retry');

    const adm = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_stop_early',
      resolvedNamespace: NAMESPACE,
      showAnotherWay: true,
      beatIndex: 0,
      beatId: 'beat_1_intro',
      lessonView: 'step',
    });
    expect(adm.admitted).toBe(true);
    if (!adm.admitted) return;

    const userMsg = {
      id: 'usr_early',
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: 'Show me another way' }],
    };
    await startRunningTurnTracking({
      turnId: adm.turn.id,
      sessionId: session.id,
      learnerId: learner.id,
      expectedGeneration: adm.turn.generation,
      userMessageJson: JSON.stringify(userMsg),
      estimatedInputTokens: 300,
    });

    const stopped = await stopRunningTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: adm.turn.id,
    });
    expect(stopped?.status).toBe('stopped');
    expect(stopped?.hasVisibleOutput).toBe(false);

    // Zero turn rows in `messages` (preserves existing fencing tests!)
    const dbTurnMsgs = await dbQuery(
      `SELECT id FROM messages WHERE session_id = $1 AND turn_id IS NOT NULL`,
      [session.id]
    );
    expect(dbTurnMsgs.rows).toHaveLength(0);

    // Appears in latest incomplete turn for reload recovery!
    const unfinished = await getLatestIncompleteTurnForSession(session.id);
    expect(unfinished?.logicalTurnId).toBe('lt_stop_early');
    expect(unfinished?.status).toBe('stopped');
    expect(unfinished?.hasVisibleOutput).toBe(false);
    expect(unfinished?.userMessage?.parts).toEqual(userMsg.parts);

    // Retry with same logicalTurnId MUST be admitted and inherit showAnotherWay + beatId + anchorSeq!
    const retryAdm = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_stop_early',
      resolvedNamespace: NAMESPACE,
      allowIncompleteRetry: true,
    });
    expect(retryAdm.admitted).toBe(true);
    if (!retryAdm.admitted) return;
    expect(retryAdm.turn.showAnotherWay).toBe(true);
    expect(retryAdm.turn.beatId).toBe('beat_1_intro');
    expect(retryAdm.turn.anchorSeq).toBe(2);
  });

  it('hides stopped reply text while its stopping assessment attempt is in_progress and reveals it once the test ends', async () => {
    const { learner, session } = await createSession('hide_for_attempt');

    // Insert an in_progress assessment attempt
    await dbQuery(
      `INSERT INTO attempts (id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id, pinned_corpus_namespace, status, started_at)
       VALUES ('att_hide_1', $1, 'tt-1-1', 'topic_test', 'topic-1-1', $2, $3, 'in_progress', now())`,
      [learner.id, RELEASE_ID, NAMESPACE]
    );

    // Admit a turn prior (insert directly so assessment lock doesn't block setup)
    const turnId = 'turn_stopped_by_test';
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, user_message_json, partial_assistant_text, has_visible_output, anchor_seq)
       VALUES ($1, $2, $3, 'lt_hide_1', 1, 'running', now() + INTERVAL '150 seconds', $4, $5, TRUE, 2)`,
      [
        turnId,
        session.id,
        learner.id,
        JSON.stringify({ id: 'usr_h1', role: 'user', parts: [{ type: 'text', text: 'Question before test' }] }),
        'Partial text stopped by test start.',
      ]
    );

    const stopped = await stopRunningTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      turnId,
      hiddenForAttemptId: 'att_hide_1',
    });
    expect(stopped?.status).toBe('stopped');

    // While att_hide_1 is in_progress: ONLY the older Step 1 opener is returned; stopped reply is HIDDEN!
    const msgsDuringTest = await listTutorSessionMessages(session.id);
    expect(msgsDuringTest).toHaveLength(1);
    expect((msgsDuringTest[0].message.parts[0] as { text?: string })?.text).toBe('Welcome to Step 1.');

    // End the test (status = 'submitted'): stopped reply & question now appear automatically!
    await dbQuery(`UPDATE attempts SET status = 'submitted', submitted_at = now() WHERE id = 'att_hide_1'`);
    const msgsAfterTest = await listTutorSessionMessages(session.id);
    expect(msgsAfterTest).toHaveLength(3);
    expect((msgsAfterTest[1].message.parts[0] as { text?: string })?.text).toBe('Question before test');
    expect((msgsAfterTest[2].message.parts[0] as { text?: string })?.text).toBe(
      'Partial text stopped by test start.'
    );
    expect(msgsAfterTest[2].messageStatus).toBe('stopped');
  });

  it('reveals stopped replies and unfinished turns as soon as a timed Mock Exam passes expires_at even before lazy finalization runs', async () => {
    const { learner, session } = await createSession('hide_for_expired_mock');

    // Insert a timed Mock Exam that is still `in_progress` with expires_at in the future
    await dbQuery(
      `INSERT INTO attempts (id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id, pinned_corpus_namespace, status, started_at, expires_at)
       VALUES ('att_mock_exp_1', $1, 'mock-1', 'mock_exam', NULL, $2, $3, 'in_progress', now() - INTERVAL '10 minutes', now() + INTERVAL '110 minutes')`,
      [learner.id, RELEASE_ID, NAMESPACE]
    );

    // 1. Stopped turn WITH visible output (writes hidden messages rows)
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, user_message_json, partial_assistant_text, has_visible_output, anchor_seq)
       VALUES ('turn_mock_partial', $1, $2, 'lt_mock_partial', 1, 'running', now() + INTERVAL '150 seconds', $3, $4, TRUE, 2)`,
      [
        session.id,
        learner.id,
        JSON.stringify({ id: 'usr_mp', role: 'user', parts: [{ type: 'text', text: 'Question before timed mock' }] }),
        'Partial reply hidden during mock.',
      ]
    );
    await stopRunningTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: 'turn_mock_partial',
      hiddenForAttemptId: 'att_mock_exp_1',
    });

    // 2. Stopped-early turn WITHOUT visible output (stays in `turns` with hidden_for_attempt_id)
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, user_message_json, partial_assistant_text, has_visible_output, anchor_seq)
       VALUES ('turn_mock_early', $1, $2, 'lt_mock_early', 1, 'running', now() + INTERVAL '150 seconds', $3, '', FALSE, 4)`,
      [
        session.id,
        learner.id,
        JSON.stringify({ id: 'usr_me', role: 'user', parts: [{ type: 'text', text: 'Stopped early before timed mock' }] }),
      ]
    );
    await stopRunningTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: 'turn_mock_early',
      hiddenForAttemptId: 'att_mock_exp_1',
    });

    // While expires_at > now: BOTH are hidden
    expect(await listTutorSessionMessages(session.id)).toHaveLength(1);
    expect(await getLatestIncompleteTurnForSession(session.id)).toBeNull();

    // Advance mock past expiry WITHOUT flipping attempts.status (simulating before lazy finalization runs)
    await dbQuery(
      `UPDATE attempts SET expires_at = now() - INTERVAL '1 second' WHERE id = 'att_mock_exp_1'`
    );

    const msgsAfterExpiry = await listTutorSessionMessages(session.id);
    expect(msgsAfterExpiry).toHaveLength(3);
    expect((msgsAfterExpiry[2].message.parts[0] as { text?: string })?.text).toBe(
      'Partial reply hidden during mock.'
    );
    expect(msgsAfterExpiry[2].messageStatus).toBe('stopped');

    const unfinishedAfterExpiry = await getLatestIncompleteTurnForSession(session.id);
    expect(unfinishedAfterExpiry?.logicalTurnId).toBe('lt_mock_early');
  });
});
