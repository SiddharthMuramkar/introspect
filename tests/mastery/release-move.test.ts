import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import { executeAtomicSurfaceRpc } from '@/lib/a2ui/surface-store';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease, rollbackRelease } from '@/lib/content/release-cli';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { admitTutorTurn, finalizeTutorTurnFenced } from '@/lib/db/tutor-sessions';
import {
  buildDebriefSessionApiResponse,
  loadDebriefSessionById,
  startOrResumeDebriefSession,
} from '@/lib/debrief/service';
import {
  applyLessonProgressActionForLearner,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import { computeLearnerMastery } from '@/lib/mastery';
import { getLearnerMockResultsByForm } from '@/lib/mocks/service';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  createFixedClock,
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

/**
 * Ticket #129: a Learner with a history on release A keeps it when release B goes live.
 *
 * Built from the public milestone-1 fixture plus made-up questions, never real graded content.
 * How each supersede reason counts on its own is covered in mastery-and-supersession.test.ts, and
 * how an unfinished Lesson moves in tests/lesson/release-migration.test.ts. This test covers the
 * whole move, through the same publish, activate and rollback functions a real release uses.
 */

const FIXTURE_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const NAMESPACE = 'ns-release-move';
const RELEASE_A = 'rel-move-a';
const RELEASE_B = 'rel-move-b';
const DONE_LESSON = 'topic-1-3-lesson-3';
const OPEN_LESSON = 'topic-1-3-lesson-2';
const PASSED_TEST = 'tt-1-3-end';
const FAILED_TEST = 'tt-1-3-mid';
const MOCK = 'mock-1-fixture';

/** Old item id -> its replacement in release B. Every other question stays as it is. */
const REPLACED = {
  item_tt_d1_t3_01_v1: { id: 'item_tt_d1_t3_01_v2', reason: 'objective_changed' },
  item_tt_d1_t3_02_v1: { id: 'item_tt_d1_t3_02_v2', reason: 'invalid_key' },
  item_tt_d1_t3_mid_01_v1: { id: 'item_tt_d1_t3_mid_01_v2', reason: 'objective_changed' },
} as Record<string, { id: string; reason: string }>;
const REPLACEMENT_IDS = Object.values(REPLACED)
  .map((r) => r.id)
  .sort();
const NEW_TEXT = 'Rewritten for release B.';

type Doc = Record<string, any>;

async function editYaml(file: string, edit: (doc: Doc) => void, saveAs = file) {
  const doc = parseYaml(await fs.readFile(file, 'utf8')) as Doc;
  edit(doc);
  await fs.writeFile(saveAs, stringifyYaml(doc), 'utf8');
}

/** Approves exactly the text in `dir`, as a reviewer would before a release. */
async function approveAll(dir: string) {
  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const lessonApproval = loaded.approvals.find((a) => a.target_type === 'lesson')!;
  const approve = (target_type: string, target_id: string, content_sha256: string) => ({
    target_type,
    target_id,
    content_sha256,
    approved_by: 'reviewer@introspect.test',
    approved_at: '2026-12-23T11:00:00Z',
    adjudications:
      loaded.approvals.find((a) => a.target_type === target_type && a.target_id === target_id)
        ?.adjudications ?? (target_type === 'lesson' ? lessonApproval.adjudications : []),
  });
  await editYaml(path.join(dir, 'approvals.yaml'), (doc) => {
    doc.approvals = [
      ...loaded.lessons.map((l) => approve('lesson', l.lesson.lesson_id, l.contentSha256)),
      ...[...loaded.itemHashes].map(([id, sha]) => approve('item', id, sha)),
      ...[...loaded.scenarioHashes].map(([id, sha]) => approve('scenario', id, sha)),
    ];
  });
}

/** Release A: the fixture plus a second Lesson and a second, made-up Topic Test. */
async function writeReleaseA(dir: string) {
  await fs.cp(FIXTURE_DIR, dir, { recursive: true });

  const lesson = await fs.readFile(path.join(dir, `lessons/${DONE_LESSON}.yaml`), 'utf8');
  const secondLesson = path.join(dir, `lessons/${OPEN_LESSON}.yaml`);
  await fs.writeFile(
    secondLesson,
    lesson.replaceAll(DONE_LESSON, OPEN_LESSON).replaceAll('asset_ex1_', 'asset_ex2_')
  );
  await editYaml(secondLesson, (doc) => {
    doc.slug = OPEN_LESSON;
    doc.display_order = 2;
  });
  const assets = (await fs.readdir(path.join(dir, 'assets'))).filter((f) => f.includes('_ex1_'));
  for (const file of assets) {
    const text = await fs.readFile(path.join(dir, 'assets', file), 'utf8');
    const copy = path.join(dir, 'assets', file.replace('_ex1_', '_ex2_'));
    await fs.writeFile(
      copy,
      text.replaceAll('asset_ex1_', 'asset_ex2_').replaceAll(DONE_LESSON, OPEN_LESSON)
    );
    await editYaml(copy, (doc) => {
      // The release gate refuses two questions with the same wording.
      if (doc.prompt_markdown) doc.prompt_markdown = `Made-up question for ${doc.asset_id}?`;
    });
  }

  await editYaml(
    path.join(dir, `topic-tests/${PASSED_TEST}.yaml`),
    (doc) => {
      Object.assign(doc, {
        form_id: FAILED_TEST,
        stable_form_id: FAILED_TEST,
        slug: FAILED_TEST,
        form_role: 'mid_topic',
        title: 'Made-up mid-topic test',
        display_order: 2,
      });
      doc.items.forEach((item: Doc, i: number) => {
        item.item_id = item.item_id.replace('_t3_', '_t3_mid_');
        item.slot_id = item.slot_id.replace('_t3_', '_t3_mid_');
        item.stem_markdown = `Made-up question ${i + 1}: which colour is door ${i + 1}?`;
        item.options.forEach((option: Doc, j: number) => {
          option.text_markdown = `Colour ${j + 1} of door ${i + 1}`;
        });
      });
    },
    path.join(dir, `topic-tests/${FAILED_TEST}.yaml`)
  );

  await editYaml(path.join(dir, 'release-manifest.yaml'), (doc) => {
    doc.version_label = RELEASE_A;
    doc.lessons.push(`lessons/${OPEN_LESSON}.yaml`);
    doc.widget_assets.push(...assets.map((f) => `assets/${f.replace('_ex1_', '_ex2_')}`));
    doc.topic_tests.push(`topic-tests/${FAILED_TEST}.yaml`);
  });
  await approveAll(dir);
}

/** Release B: new text in both Lessons, three replaced questions, everything else the same. */
async function writeReleaseB(fromDir: string, dir: string) {
  await fs.cp(fromDir, dir, { recursive: true });
  for (const id of [DONE_LESSON, OPEN_LESSON]) {
    await editYaml(path.join(dir, `lessons/${id}.yaml`), (doc) => {
      doc.title = `${doc.title} (release B)`;
    });
  }
  for (const form of [PASSED_TEST, FAILED_TEST]) {
    await editYaml(path.join(dir, `topic-tests/${form}.yaml`), (doc) => {
      for (const item of doc.items as Doc[]) {
        const replacement = REPLACED[item.item_id];
        if (!replacement) continue;
        item.supersedes = { item_id: item.item_id, reason: replacement.reason };
        item.item_id = replacement.id;
        item.stem_markdown = `${NEW_TEXT} ${item.stem_markdown}`;
        item.answer_key.explanation_summary = `${NEW_TEXT} ${item.answer_key.explanation_summary}`;
      }
    });
  }
  await editYaml(path.join(dir, 'release-manifest.yaml'), (doc) => {
    doc.version_label = RELEASE_B;
  });
  await approveAll(dir);
}

function corpusChunk(ref: string): RetrievedChunk {
  return {
    id: `${ref}#000`,
    score: null,
    chunkText: `Made-up source text for ${ref}`,
    headingPath: ref,
    sectionKey: ref,
    docSlug: ref.split('#')[0],
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'claude-code',
    scopeStatus: 'in_scope',
    symbols: [],
    citationUrl: `https://code.claude.com/docs/en/${ref}`,
    docTitle: ref,
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  };
}

/** Takes a whole test, with the first `correct` questions answered right and the rest wrong. */
async function takeTest(learnerId: string, formId: string, correct: number): Promise<string> {
  const started = await startAssessmentAttempt({ learnerId, formId });
  if (!started.ok) throw new Error(`${formId} did not start: ${started.error}`);
  const { attemptId } = started;
  const { rows } = await dbQuery<{ position: number; right: string; wrong: string }>(
    `SELECT ai.item_position AS position, k.correct_option_id AS "right",
            (SELECT min(o.option_id) FROM item_options o
              WHERE o.content_release_id = k.content_release_id AND o.item_id = k.item_id
                AND o.option_id <> k.correct_option_id) AS wrong
       FROM attempts a
       JOIN attempt_items ai ON ai.attempt_id = a.id
       JOIN item_keys k
         ON k.content_release_id = a.pinned_content_release_id AND k.item_id = ai.item_id
      WHERE a.id = $1 ORDER BY ai.item_position`,
    [attemptId]
  );
  for (const [i, row] of rows.entries()) {
    const saved = await saveAttemptResponse({
      learnerId,
      attemptId,
      itemPosition: row.position,
      selectedOptionId: i < correct ? row.right : row.wrong,
      flagged: i === 0,
      sequenceRev: 1,
    });
    expect(saved.ok).toBe(true);
  }
  expect((await submitAttempt({ learnerId, attemptId })).ok).toBe(true);
  return attemptId;
}

async function chat(learnerId: string, sessionId: string) {
  const logicalTurnId = `lt_${sessionId}`;
  const admitted = await admitTutorTurn({
    sessionId,
    learnerId,
    logicalTurnId,
    resolvedNamespace: NAMESPACE,
  });
  if (!admitted.admitted) throw new Error(`turn refused: ${admitted.reason}`);
  const saved = await finalizeTutorTurnFenced({
    turnId: admitted.turn.id,
    sessionId,
    learnerId,
    logicalTurnId,
    expectedGeneration: admitted.turn.generation,
    status: 'completed',
    finishReason: 'stop',
    inputTokens: 1,
    completionTokens: 1,
    cachedTokens: 0,
    userMessageText: 'A made-up question',
    assistantMessageText: 'A made-up answer',
  });
  expect(saved.committed).toBe(true);
}

/** Answers every open Concept Check correctly. */
async function answerChecks(learnerId: string, sessionId: string) {
  const { rows } = await dbQuery<{ surface_id: string; correct: string[] }>(
    `SELECT s.surface_id, la.asset_json->'server_only'->'correct_option_ids' AS correct
       FROM surfaces s
       JOIN tutor_sessions t ON t.id = s.session_id
       JOIN lesson_assets la
         ON la.content_release_id = t.pinned_content_release_id AND la.asset_id = s.asset_id
      WHERE s.session_id = $1 AND s.widget_kind = 'concept_check'
        AND NOT EXISTS (SELECT 1 FROM submissions x
                         WHERE x.session_id = s.session_id AND x.surface_id = s.surface_id)`,
    [sessionId]
  );
  for (const row of rows) {
    const submissionId = `sub_${row.surface_id}`;
    const args = { selectedOptionIds: row.correct };
    const outcome = await executeAtomicSurfaceRpc({
      sessionId,
      learnerId,
      surfaceId: row.surface_id,
      submissionId,
      fn: 'checkConceptAnswer',
      args,
      startedAtMs: performance.now(),
      execute: (surface) =>
        executeDeterministicRpcHandler({ fn: 'checkConceptAnswer', surface, submissionId, args }),
    });
    expect(outcome.kind).toBe('executed');
  }
}

async function openLesson(learnerId: string, lessonId: string) {
  const opened = await startOrResumeLessonSession({ learnerId, lessonId });
  if (!opened.ok) throw new Error(`${lessonId} did not open: ${opened.error}`);
  return opened.context;
}

async function studyLesson(learnerId: string, lessonId: string, steps: number, finish: boolean) {
  const context = await openLesson(learnerId, lessonId);
  const sessionId = context.session.id;
  type Mutation = Parameters<typeof applyLessonProgressActionForLearner>[0]['mutation'];
  const act = async (mutation: Mutation) => {
    const result = await applyLessonProgressActionForLearner({ sessionId, learnerId, mutation });
    expect(result.ok, `${mutation.action} in ${lessonId}`).toBe(true);
  };
  await answerChecks(learnerId, sessionId);
  for (let i = 0; i < steps; i += 1) {
    await act({ action: 'advance_beat' });
    await answerChecks(learnerId, sessionId);
  }
  if (finish) {
    await act({ action: 'start_quiz' });
    await answerChecks(learnerId, sessionId);
    await act({ action: 'complete_lesson' });
  }
  await chat(learnerId, sessionId);
}

async function resultsOf(learnerId: string, attemptId: string) {
  const outcome = await getAttemptResultsForLearner(learnerId, attemptId, await getDbPool());
  if (!outcome.ok) throw new Error(`no results for ${attemptId}`);
  return outcome.results;
}

async function masteryOf(learnerId: string) {
  const mastery = await computeLearnerMastery(await getDbPool(), learnerId);
  const ids = (valid: boolean) =>
    mastery.slots
      .filter((s) => s.hasValidEvidence === valid)
      .map((s) => s.activeItemId)
      .sort();
  return {
    slots: mastery.slots,
    topics: mastery.topicsById,
    counted: ids(true),
    needsAnswer: ids(false),
  };
}

describe('Ticket #129: moving a Learner to a new content release', () => {
  let db: IsolatedTestDatabase;
  let tmpDir: string;
  let learnerId: string;
  let debriefId: string;
  const attempts: Record<string, string> = {};
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };
  const release = (releaseId: string) => ({
    releaseId,
    namespace: NAMESPACE,
    actor: 'test',
    databaseUrl: db.connectionString,
  });

  /** Everything the Learner finished, as the app shows it. */
  async function finishedWork() {
    const pool = await getDbPool();
    const loadedDebrief = await loadDebriefSessionById({ learnerId, sessionId: debriefId });
    if (!loadedDebrief.ok) throw new Error('the Debrief did not open');
    const debrief = buildDebriefSessionApiResponse(loadedDebrief.context);
    const lesson = await openLesson(learnerId, DONE_LESSON);
    const home = await getCourseHomeForLearner(pool, learnerId);
    const topic = home.examDomains.flatMap((d) => d.topics)[0];
    return {
      results: {
        passed: await resultsOf(learnerId, attempts[PASSED_TEST]),
        failed: await resultsOf(learnerId, attempts[FAILED_TEST]),
        mock: await resultsOf(learnerId, attempts[MOCK]),
      },
      mockSummary: (await getLearnerMockResultsByForm(pool, learnerId, 'ccar-f')).firstAttemptByStableFormId,
      // The one field that names the live release rather than the Debrief's own.
      debrief: { ...debrief, session: { ...debrief.session, activeContentReleaseId: null } },
      lesson: {
        pinnedTo: lesson.session.pinnedContentReleaseId,
        progress: lesson.progress,
        beats: lesson.beats,
        messages: lesson.messages,
        surfaces: lesson.surfaces,
      },
      coursePage: {
        lessons: topic.lessons.map((l) => [l.lessonId, l.status]),
        tests: topic.topicTests.map((t) => [t.formId, t.completed, t.latestAccuracyPct]),
      },
    };
  }

  /** Where the Learner is in the Lesson they have not finished. */
  async function unfinishedWork() {
    const lesson = await openLesson(learnerId, OPEN_LESSON);
    return {
      status: lesson.progress.status,
      step: lesson.progress.currentBeatIndex,
      completedBeats: lesson.progress.completedBeats,
      messages: lesson.messages.map((m) => m.messageText),
    };
  }

  let finishedOnA: Awaited<ReturnType<typeof finishedWork>>;
  let unfinishedOnA: Awaited<ReturnType<typeof unfinishedWork>>;
  let masteryOnA: Awaited<ReturnType<typeof masteryOf>>;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t129_move');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-release-move-'));
    const dirA = path.join(tmpDir, 'a');
    const dirB = path.join(tmpDir, 'b');
    await writeReleaseA(dirA);
    await writeReleaseB(dirA, dirB);

    const refs = new Set<string>();
    for (const file of (await fs.readdir(dirA, { recursive: true })).filter((f) =>
      f.endsWith('.yaml')
    )) {
      const text = await fs.readFile(path.join(dirA, file), 'utf8');
      for (const m of text.matchAll(/ref_value:\s*["']?([^"'\s]+)/g)) refs.add(m[1]);
    }
    setPineconeAdapter(
      createInMemoryPineconeAdapter([...refs].map(corpusChunk), { namespace: NAMESPACE })
    );

    await publishRelease({ ...release(RELEASE_A), dir: dirA });
    await activateRelease(release(RELEASE_A));

    setServerClock(createFixedClock('2026-12-23T10:00:00.000Z'));
    const learner = await upsertLearnerByWorkOsUserId('wos_t129', 't129@introspect.test');
    learnerId = learner.id;
    await studyLesson(learnerId, DONE_LESSON, 3, true);
    await studyLesson(learnerId, OPEN_LESSON, 2, false);
    attempts[PASSED_TEST] = await takeTest(learnerId, PASSED_TEST, 6);
    attempts[FAILED_TEST] = await takeTest(learnerId, FAILED_TEST, 2);
    attempts[MOCK] = await takeTest(learnerId, MOCK, 3);
    const debrief = await startOrResumeDebriefSession({
      learnerId,
      attemptId: attempts[FAILED_TEST],
    });
    if (!debrief.ok) throw new Error('the Debrief did not start');
    debriefId = debrief.context.session.id;
    await chat(learnerId, debriefId);

    finishedOnA = await finishedWork();
    unfinishedOnA = await unfinishedWork();
    masteryOnA = await masteryOf(learnerId);

    await publishRelease({ ...release(RELEASE_B), dir: dirB });
  }, 120_000);

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await db?.drop();
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('starts from a real history on release A', () => {
    expect(finishedOnA.results.passed).toMatchObject({ accuracyPct: 100, correctCount: 6 });
    expect(finishedOnA.results.failed).toMatchObject({ correctCount: 2, totalItems: 6 });
    expect(finishedOnA.results.mock).toMatchObject({ correctCount: 3, totalItems: 4 });
    expect(finishedOnA.lesson.pinnedTo).toBe(RELEASE_A);
    expect(finishedOnA.lesson.progress.status).toBe('completed');
    expect(finishedOnA.mockSummary.size).toBe(1);
    expect(JSON.stringify(finishedOnA.debrief)).toContain('A made-up answer');
    expect(unfinishedOnA).toMatchObject({ status: 'in_progress', step: 2 });
    expect(unfinishedOnA.completedBeats.length).toBeGreaterThan(0);
    expect(masteryOnA.counted).toHaveLength(12);
    expect(masteryOnA.needsAnswer).toEqual([]);
  });

  it('keeps Lesson progress, results and Debriefs when release B goes live', async () => {
    await activateRelease(release(RELEASE_B));

    const finishedOnB = await finishedWork();
    expect(finishedOnB).toEqual(finishedOnA);
    expect(JSON.stringify(finishedOnB)).not.toContain(NEW_TEXT);

    expect(await unfinishedWork()).toEqual(unfinishedOnA);
    const reopened = await openLesson(learnerId, OPEN_LESSON);
    expect(reopened.session.pinnedContentReleaseId).toBe(RELEASE_B);
  });

  it('asks for a new answer only where the question was replaced', async () => {
    const onB = await masteryOf(learnerId);
    expect(onB.needsAnswer).toEqual(REPLACEMENT_IDS);
    expect(onB.counted).toEqual(masteryOnA.counted.filter((id) => !(id in REPLACED)));

    // The questions that still count keep the answer the Learner gave, right or wrong.
    const carried = (m: typeof onB) =>
      m.slots
        .filter((s) => onB.counted.includes(s.activeItemId))
        .map((s) => [s.slotId, s.activeItemId, s.latestOutcomeIsCorrect]);
    expect(carried(onB)).toEqual(carried(masteryOnA));
  });

  it('goes back to the previous state when release B is rolled back', async () => {
    await rollbackRelease({
      toReleaseId: RELEASE_A,
      namespace: NAMESPACE,
      databaseUrl: db.connectionString,
      actor: 'test',
      reason: 'rehearsal',
    });
    expect(await finishedWork()).toEqual(finishedOnA);
    expect(await unfinishedWork()).toEqual(unfinishedOnA);
    expect(await masteryOf(learnerId)).toEqual(masteryOnA);
  });

  it('counts the new answers after a retake, and leaves the first results alone', async () => {
    await activateRelease(release(RELEASE_B));
    // Next calendar day so the retake counts under the same-day practice rule (#148).
    setServerClock(createFixedClock('2026-12-24T10:00:00.000Z'));
    await takeTest(learnerId, PASSED_TEST, 6);
    const afterOne = await masteryOf(learnerId);
    expect(afterOne.needsAnswer).toEqual(['item_tt_d1_t3_mid_01_v2']);

    await takeTest(learnerId, FAILED_TEST, 6);
    expect((await masteryOf(learnerId)).needsAnswer).toEqual([]);
    expect((await finishedWork()).results).toEqual(finishedOnA.results);
  });
});
