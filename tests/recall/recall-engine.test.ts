import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import { executeAtomicSurfaceRpc } from '@/lib/a2ui/surface-store';
import { questionOnScreenLines } from '@/lib/ai/prompt/question-on-screen-block';
import { questionOfSurface } from '@/lib/ai/question-on-screen';
import { recordAssessmentMissesInTx } from '@/lib/recall/service';
import {
  clearImmutableReleaseCachesForTests,
  getActiveReleasePair,
} from '@/lib/content/projections';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool, withTransaction } from '@/lib/db/pool';
import { applyLessonProgressMutation } from '@/lib/db/tutor-sessions';
import { startOrResumeLessonSession } from '@/lib/lesson/session-service';
import { computeLearnerMastery } from '@/lib/mastery';
import {
  getCourseHomeRecallSummary,
  getOrCreateDailyRecallSession,
  getRecallQuestionContextForTutor,
  isSameOptionOrder,
  recordLessonQuizMiss,
  recordRecallSurfaceAnswer,
  skipRecallForToday,
} from '@/lib/recall/service';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const LOOK_LOCK_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');
const RELEASE_V1_NO_TWINS = 'rel-recall-v1-no-twins';
const RELEASE_V2_WITH_TWINS = 'rel-recall-v2-with-twins';
const NAMESPACE_TEST = 'ns-recall-engine-test';

function makeTwinAsset(params: {
  assetId: string;
  lessonId: string;
  twinOfAssetId: string;
  coversBeatId: string;
  taskStatementId: string;
  docSlug: string;
  promptMarkdown: string;
  correctOptionId: string;
  distractorIds: [string, string, string];
}) {
  return {
    asset_id: params.assetId,
    lesson_id: params.lessonId,
    widget_kind: 'concept_check',
    title: `Twin ${params.assetId}`,
    check_id: `chk_${params.assetId}`,
    check_kind: 'single_choice',
    covers_beat_id: params.coversBeatId,
    twin_of_asset_id: params.twinOfAssetId,
    task_statement_ids: [params.taskStatementId],
    source_refs: [
      {
        ref_type: 'doc_slug',
        ref_value: params.docSlug,
        scope_constraint: 'standard',
      },
    ],
    tutor_notes: `Author tutor notes for ${params.assetId}.`,
    prompt_markdown: params.promptMarkdown,
    options: [
      {
        option_id: params.correctOptionId,
        label: 'Inspect the structured field directly before taking the next step',
        detail: 'Uses the contract directly.',
      },
      {
        option_id: params.distractorIds[0],
        label: 'Guess from free-form prose wording inside the reply paragraph',
        detail: 'Fragile text matching.',
      },
      {
        option_id: params.distractorIds[1],
        label: 'Skip error handling and assume every request finishes cleanly',
        detail: 'Drops failures.',
      },
      {
        option_id: params.distractorIds[2],
        label: 'Erase earlier turn history whenever a tool call pauses',
        detail: 'Loses state.',
      },
    ],
    server_only: {
      correct_option_ids: [params.correctOptionId],
      per_option_rationales: {
        [params.correctOptionId]: 'Reading the structured contract field keeps the loop predictable.',
        [params.distractorIds[0]]: 'Free-form prose wording varies between turns and is unsafe.',
        [params.distractorIds[1]]: 'Assuming success hides real failures from the caller.',
        [params.distractorIds[2]]: 'Wiping history drops context that later turns depend on.',
      },
      explanation_summary: 'Always use the structured contract signal and handle errors explicitly.',
      grading_source_refs: [
        {
          ref_type: 'doc_slug',
          ref_value: params.docSlug,
          scope_constraint: 'standard',
        },
      ],
    },
  };
}

async function buildTempTwinsReleaseDir(): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-recall-engine-'));
  fs.cpSync(LOOK_LOCK_DIR, dir, { recursive: true });

  // Add twin assets across all 5 lessons, including 2 twins on topic-1-1-lesson-1 beat_2_stop_checks
  const d1Quiz2Path = path.join(dir, 'assets/asset_ll_d1_quiz_2.yaml');
  const d1Quiz2 = YAML.parse(fs.readFileSync(d1Quiz2Path, 'utf8')) as Record<string, unknown>;
  d1Quiz2.covers_beat_id = 'beat_2_stop_checks';
  fs.writeFileSync(d1Quiz2Path, YAML.stringify(d1Quiz2), 'utf8');

  const twins = [
    makeTwinAsset({
      assetId: 'asset_rc_d1_q1_twin',
      lessonId: 'topic-1-1-lesson-1',
      twinOfAssetId: 'asset_ll_d1_quiz_1',
      coversBeatId: 'beat_1_route_flow',
      taskStatementId: '1.1',
      docSlug: 'agent-sdk/agent-loop',
      promptMarkdown: 'In a new freight dispatch loop, which signal tells the harness to invoke a route lookup tool?',
      correctOptionId: 'opt_rcd1q1c2k7m1',
      distractorIds: ['opt_rcd1q1d3v8n2', 'opt_rcd1q1d4x9p3', 'opt_rcd1q1d5w2q4'],
    }),
    makeTwinAsset({
      assetId: 'asset_rc_d1_q2_twin',
      lessonId: 'topic-1-1-lesson-1',
      twinOfAssetId: 'asset_ll_d1_quiz_2',
      coversBeatId: 'beat_2_stop_checks',
      taskStatementId: '1.1',
      docSlug: 'platform/handling-stop-reasons',
      promptMarkdown: 'When a dock loop receives a stop signal after a tool request is cut off, what keeps the run safe?',
      correctOptionId: 'opt_rcd1q2c2k7m1',
      distractorIds: ['opt_rcd1q2d3v8n2', 'opt_rcd1q2d4x9p3', 'opt_rcd1q2d5w2q4'],
    }),
    makeTwinAsset({
      assetId: 'asset_rc_d1_q3_twin',
      lessonId: 'topic-1-1-lesson-1',
      twinOfAssetId: 'asset_ll_d1_quiz_3',
      coversBeatId: 'beat_2_stop_checks',
      taskStatementId: '1.1',
      docSlug: 'platform/handling-stop-reasons',
      promptMarkdown: 'When a warehouse agent must verify a run really finished, which check decides whether to stop?',
      correctOptionId: 'opt_rcd1q3c2k7m1',
      distractorIds: ['opt_rcd1q3d3v8n2', 'opt_rcd1q3d4x9p3', 'opt_rcd1q3d5w2q4'],
    }),
    makeTwinAsset({
      assetId: 'asset_rc_d2_q1_twin',
      lessonId: 'topic-2-1-lesson-1',
      twinOfAssetId: 'asset_ll_d2_quiz_1',
      coversBeatId: 'beat_1_tool_boundary',
      taskStatementId: '2.1',
      docSlug: 'platform/handle-tool-calls',
      promptMarkdown: 'Two inventory lookup tools keep getting confused in a greenhouse app. What fixes tool routing cleanly?',
      correctOptionId: 'opt_rcd2q1c2k7m1',
      distractorIds: ['opt_rcd2q1d3v8n2', 'opt_rcd2q1d4x9p3', 'opt_rcd2q1d5w2q4'],
    }),
    makeTwinAsset({
      assetId: 'asset_rc_d3_q1_twin',
      lessonId: 'topic-3-1-lesson-1',
      twinOfAssetId: 'asset_ll_d3_quiz_1',
      coversBeatId: 'beat_1_rules_layers',
      taskStatementId: '3.1',
      docSlug: 'platform/handle-tool-calls',
      promptMarkdown: 'In a multi-team CLI repo, how should shared standards be layered so every session loads them reliably?',
      correctOptionId: 'opt_rcd3q1c2k7m1',
      distractorIds: ['opt_rcd3q1d3v8n2', 'opt_rcd3q1d4x9p3', 'opt_rcd3q1d5w2q4'],
    }),
    makeTwinAsset({
      assetId: 'asset_rc_d4_q1_twin',
      lessonId: 'topic-4-1-lesson-1',
      twinOfAssetId: 'asset_ll_d4_quiz_1',
      coversBeatId: 'beat_1_prompt_contract',
      taskStatementId: '4.1',
      docSlug: 'platform/handle-tool-calls',
      promptMarkdown: 'An extraction prompt keeps drifting across ticket batches. What keeps output fields consistent?',
      correctOptionId: 'opt_rcd4q1c2k7m1',
      distractorIds: ['opt_rcd4q1d3v8n2', 'opt_rcd4q1d4x9p3', 'opt_rcd4q1d5w2q4'],
    }),
    makeTwinAsset({
      assetId: 'asset_rc_d5_q1_twin',
      lessonId: 'topic-5-1-lesson-1',
      twinOfAssetId: 'asset_ll_d5_quiz_1',
      coversBeatId: 'beat_1_bounds',
      taskStatementId: '5.1',
      docSlug: 'agent-sdk/agent-loop',
      promptMarkdown: 'When a review pipeline hits repeated downstream errors, what keeps it from running forever?',
      correctOptionId: 'opt_rcd5q1c2k7m1',
      distractorIds: ['opt_rcd5q1d3v8n2', 'opt_rcd5q1d4x9p3', 'opt_rcd5q1d5w2q4'],
    }),
  ];

  // Read beat IDs for d3, d4, d5 dynamically so fixture stays aligned with look-lock
  const resolveFirstBeatId = (lessonFile: string) => {
    const raw = YAML.parse(
      fs.readFileSync(path.join(dir, 'lessons', lessonFile), 'utf8')
    ) as { teaching_beats: Array<{ beat_id: string }> };
    return raw.teaching_beats[0].beat_id;
  };
  twins[4].covers_beat_id = resolveFirstBeatId('topic-3-1-lesson-1.yaml');
  twins[5].covers_beat_id = resolveFirstBeatId('topic-4-1-lesson-1.yaml');
  twins[6].covers_beat_id = resolveFirstBeatId('topic-5-1-lesson-1.yaml');

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = YAML.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    version_label: string;
    widget_assets: string[];
  };
  manifest.version_label = 'recall-engine-test-v2';

  // Strip any twins shipped inside look-lock so this temp fixture controls its own twin set.
  manifest.widget_assets = manifest.widget_assets.filter((relPath) => {
    const abs = path.join(dir, relPath);
    if (!fs.existsSync(abs)) return false;
    const raw = YAML.parse(fs.readFileSync(abs, 'utf8')) as { twin_of_asset_id?: string };
    if (raw?.twin_of_asset_id) {
      fs.unlinkSync(abs);
      return false;
    }
    return true;
  });

  for (const twin of twins) {
    const relPath = `assets/${twin.asset_id}.yaml`;
    fs.writeFileSync(path.join(dir, relPath), YAML.stringify(twin), 'utf8');
    manifest.widget_assets.push(relPath);
  }
  fs.writeFileSync(manifestPath, YAML.stringify(manifest), 'utf8');

  // Re-sign lesson hashes using the exact bundle loader hash function
  const bundle = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = YAML.parse(fs.readFileSync(approvalsPath, 'utf8')) as {
    approvals: Array<{ target_type: string; target_id: string; content_sha256: string }>;
  };
  for (const loadedLesson of bundle.lessons) {
    const entry = approvals.approvals.find(
      (a) => a.target_type === 'lesson' && a.target_id === loadedLesson.lesson.lesson_id
    );
    if (entry) {
      entry.content_sha256 = loadedLesson.contentSha256;
    }
  }
  fs.writeFileSync(approvalsPath, YAML.stringify(approvals), 'utf8');

  return dir;
}

async function createTestLearner(tag: string) {
  return upsertLearnerByWorkOsUserId(`wos_recall_${tag}`, `recall-${tag}@example.com`);
}

async function buildTempNoTwinsReleaseDir(): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-recall-no-twins-'));
  fs.cpSync(LOOK_LOCK_DIR, dir, { recursive: true });

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = YAML.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    version_label: string;
    widget_assets: string[];
  };
  manifest.version_label = 'recall-engine-test-v1-no-twins';
  manifest.widget_assets = manifest.widget_assets.filter((relPath) => {
    const abs = path.join(dir, relPath);
    if (!fs.existsSync(abs)) return false;
    const raw = YAML.parse(fs.readFileSync(abs, 'utf8')) as { twin_of_asset_id?: string };
    if (raw?.twin_of_asset_id) {
      fs.unlinkSync(abs);
      return false;
    }
    return true;
  });
  fs.writeFileSync(manifestPath, YAML.stringify(manifest), 'utf8');

  const bundle = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = YAML.parse(fs.readFileSync(approvalsPath, 'utf8')) as {
    approvals: Array<{ target_type: string; target_id: string; content_sha256: string }>;
  };
  for (const loadedLesson of bundle.lessons) {
    const entry = approvals.approvals.find(
      (a) => a.target_type === 'lesson' && a.target_id === loadedLesson.lesson.lesson_id
    );
    if (entry) {
      entry.content_sha256 = loadedLesson.contentSha256;
    }
  }
  fs.writeFileSync(approvalsPath, YAML.stringify(approvals), 'utf8');

  return dir;
}

describe('Recall questions engine (#184)', () => {
  let db: IsolatedTestDatabase;
  let tempNoTwinsDir: string;
  let tempReleaseDir: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    INTROSPECT_TEST_ADAPTERS: process.env.INTROSPECT_TEST_ADAPTERS,
  };

  beforeAll(async () => {
    process.env.INTROSPECT_TEST_ADAPTERS = '1';
    db = await createIsolatedTestDatabase('recall_engine');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await runMigrations({ connectionString: db.connectionString });
    tempNoTwinsDir = await buildTempNoTwinsReleaseDir();
    tempReleaseDir = await buildTempTwinsReleaseDir();

    await publishRelease({
      dir: tempNoTwinsDir,
      releaseId: RELEASE_V1_NO_TWINS,
      namespace: NAMESPACE_TEST,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await publishRelease({
      dir: tempReleaseDir,
      releaseId: RELEASE_V2_WITH_TWINS,
      namespace: NAMESPACE_TEST,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_V2_WITH_TWINS,
      namespace: NAMESPACE_TEST,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    await activateRelease({
      releaseId: RELEASE_V2_WITH_TWINS,
      namespace: NAMESPACE_TEST,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    clearImmutableReleaseCachesForTests(await getDbPool());
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.INTROSPECT_TEST_ADAPTERS = prevEnv.INTROSPECT_TEST_ADAPTERS;
    if (tempNoTwinsDir) {
      fs.rmSync(tempNoTwinsDir, { recursive: true, force: true });
    }
    if (tempReleaseDir) {
      fs.rmSync(tempReleaseDir, { recursive: true, force: true });
    }
    await db.drop();
  });

  it('runs the 16-day miss -> +1d -> right -> +7d -> right -> done lifecycle and miss-on-+7d branch', async () => {
    const learner = await createTestLearner('clock16');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_1_route_flow',
      quizAssetId: 'asset_ll_d1_quiz_1',
      now: clock.now(),
    });

    // Day 1: not due yet
    expect((await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(0);

    // Day 2 (+1d): due!
    clock.set('2026-06-02T14:00:00.000Z');
    const day2Summary = await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(day2Summary).toEqual({
      dueCount: 1,
      remainingCount: 1,
      skippedToday: false,
      completedToday: false,
    });

    const day2Session = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(day2Session).not.toBeNull();
    expect(day2Session!.questions).toHaveLength(1);
    // Answer RIGHT on Day 2 -> moves to +7d (Day 9)
    await recordRecallSurfaceAnswer({
      sessionId: day2Session!.sessionId,
      learnerId: learner.id,
      examId: 'ccar-f',
      surfaceId: day2Session!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });

    // Days 3..8: not due
    for (let day = 3; day <= 8; day += 1) {
      clock.set(`2026-06-${String(day).padStart(2, '0')}T14:00:00.000Z`);
      const s = await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
      expect(s.dueCount).toBe(0);
    }

    // Day 9 (+7d): due again!
    clock.set('2026-06-09T14:00:00.000Z');
    expect((await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(1);
    const day9Session = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    await recordRecallSurfaceAnswer({
      sessionId: day9Session!.sessionId,
      learnerId: learner.id,
      examId: 'ccar-f',
      surfaceId: day9Session!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });

    // Days 10..16: done, never reappears
    for (let day = 10; day <= 16; day += 1) {
      clock.set(`2026-06-${String(day).padStart(2, '0')}T14:00:00.000Z`);
      const s = await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
      expect(s.dueCount).toBe(0);
    }

    // Branch: miss on +7d -> back on +1d -> right -> +7d -> right -> done
    const learnerB = await createTestLearner('clock16_branch');
    clock.set('2026-06-01T14:00:00.000Z');
    await recordLessonQuizMiss({
      learnerId: learnerB.id,
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_1_route_flow',
      quizAssetId: 'asset_ll_d1_quiz_1',
      now: clock.now(),
    });

    clock.set('2026-06-02T14:00:00.000Z');
    const b2 = await getOrCreateDailyRecallSession({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() });
    await recordRecallSurfaceAnswer({
      sessionId: b2!.sessionId,
      learnerId: learnerB.id,
      examId: 'ccar-f',
      surfaceId: b2!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });

    // Miss on Day 9 -> back on Day 10
    clock.set('2026-06-09T14:00:00.000Z');
    const b9 = await getOrCreateDailyRecallSession({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() });
    await recordRecallSurfaceAnswer({
      sessionId: b9!.sessionId,
      learnerId: learnerB.id,
      examId: 'ccar-f',
      surfaceId: b9!.questions[0].surfaceId,
      isCorrect: false,
      now: clock.now(),
    });

    // Verify deterministic non-repeating option shuffle on Day 10
    clock.set('2026-06-10T14:00:00.000Z');
    const b10 = await getOrCreateDailyRecallSession({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() });
    expect(b10).not.toBeNull();
    const order9 = (b9!.surfaces[0].state as { options: Array<{ id: string }> }).options.map((o) => o.id);
    const order10 = (b10!.surfaces[0].state as { options: Array<{ id: string }> }).options.map((o) => o.id);
    expect(isSameOptionOrder(order9, order10)).toBe(false);

    await recordRecallSurfaceAnswer({
      sessionId: b10!.sessionId,
      learnerId: learnerB.id,
      examId: 'ccar-f',
      surfaceId: b10!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });

    clock.set('2026-06-16T14:00:00.000Z');
    expect((await getCourseHomeRecallSummary({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(0);

    clock.set('2026-06-17T14:00:00.000Z');
    const b17 = await getOrCreateDailyRecallSession({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() });
    await recordRecallSurfaceAnswer({
      sessionId: b17!.sessionId,
      learnerId: learnerB.id,
      examId: 'ccar-f',
      surfaceId: b17!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });
    clock.set('2026-06-25T14:00:00.000Z');
    expect((await getCourseHomeRecallSummary({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(0);
  });

  it('surfaces a mistake-free finished lesson 7 days later (single confirmation or +1d -> +7d on miss)', async () => {
    const learnerA = await createTestLearner('clean_finish_right');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    await dbQuery(
      `INSERT INTO recall_finished_lessons (learner_id, lesson_id, completed_local_date, eligible_local_date, created_at)
       VALUES ($1, 'topic-2-1-lesson-1', '2026-06-01', '2026-06-08', $2)`,
      [learnerA.id, clock.now()]
    );

    // Days 1..7: not due
    for (let day = 1; day <= 7; day += 1) {
      clock.set(`2026-06-${String(day).padStart(2, '0')}T14:00:00.000Z`);
      expect((await getCourseHomeRecallSummary({ learnerId: learnerA.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(0);
    }

    // Day 8 (+7d): due! Right -> done immediately
    clock.set('2026-06-08T14:00:00.000Z');
    const s8 = await getOrCreateDailyRecallSession({ learnerId: learnerA.id, examId: 'ccar-f', now: clock.now() });
    expect(s8!.questions).toHaveLength(1);
    await recordRecallSurfaceAnswer({
      sessionId: s8!.sessionId,
      learnerId: learnerA.id,
      examId: 'ccar-f',
      surfaceId: s8!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });
    for (let day = 9; day <= 17; day += 1) {
      clock.set(`2026-06-${String(day).padStart(2, '0')}T14:00:00.000Z`);
      expect((await getCourseHomeRecallSummary({ learnerId: learnerA.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(0);
    }

    // Separate learner misses on Day 8 -> back Day 9 -> right -> due Day 16 -> right -> done
    const learnerB = await createTestLearner('clean_finish_miss');
    clock.set('2026-06-01T14:00:00.000Z');
    await dbQuery(
      `INSERT INTO recall_finished_lessons (learner_id, lesson_id, completed_local_date, eligible_local_date, created_at)
       VALUES ($1, 'topic-2-1-lesson-1', '2026-06-01', '2026-06-08', $2)`,
      [learnerB.id, clock.now()]
    );
    clock.set('2026-06-08T14:00:00.000Z');
    const bm8 = await getOrCreateDailyRecallSession({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() });
    await recordRecallSurfaceAnswer({
      sessionId: bm8!.sessionId,
      learnerId: learnerB.id,
      examId: 'ccar-f',
      surfaceId: bm8!.questions[0].surfaceId,
      isCorrect: false,
      now: clock.now(),
    });
    clock.set('2026-06-09T14:00:00.000Z');
    const bm9 = await getOrCreateDailyRecallSession({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() });
    await recordRecallSurfaceAnswer({
      sessionId: bm9!.sessionId,
      learnerId: learnerB.id,
      examId: 'ccar-f',
      surfaceId: bm9!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });
    clock.set('2026-06-15T14:00:00.000Z');
    expect((await getCourseHomeRecallSummary({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(0);
    clock.set('2026-06-16T14:00:00.000Z');
    const bm16 = await getOrCreateDailyRecallSession({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() });
    await recordRecallSurfaceAnswer({
      sessionId: bm16!.sessionId,
      learnerId: learnerB.id,
      examId: 'ccar-f',
      surfaceId: bm16!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });
    clock.set('2026-06-24T14:00:00.000Z');
    expect((await getCourseHomeRecallSummary({ learnerId: learnerB.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(0);
  });

  it('caps daily recall at 5, puts missed before lesson_review oldest first, freezes daily set, and handles >5/day overflow', async () => {
    const learner = await createTestLearner('cap5');
    const clock = createFixedClock('2026-06-01T10:00:00.000Z');
    setServerClock(clock);

    // Queue 4 missed items (distinct twins) + 3 lesson_review items = 7 due items on Day 2+
    const missedSeeds = [
      { lessonId: 'topic-1-1-lesson-1', beatId: 'beat_1_route_flow', quizAssetId: 'asset_ll_d1_quiz_1', min: 1 },
      { lessonId: 'topic-1-1-lesson-1', beatId: 'beat_2_stop_checks', quizAssetId: 'asset_ll_d1_quiz_2', min: 2 },
      { lessonId: 'topic-1-1-lesson-1', beatId: 'beat_2_stop_checks', quizAssetId: 'asset_ll_d1_quiz_3', min: 3 },
      { lessonId: 'topic-2-1-lesson-1', beatId: 'beat_1_tool_boundary', quizAssetId: 'asset_ll_d2_quiz_1', min: 4 },
    ];
    for (const seed of missedSeeds) {
      await recordLessonQuizMiss({
        learnerId: learner.id,
        lessonId: seed.lessonId,
        beatId: seed.beatId,
        quizAssetId: seed.quizAssetId,
        now: new Date(`2026-06-01T10:0${seed.min}:00.000Z`),
      });
    }

    // 3 mistake-free finished lessons eligible on 2026-06-02 (simulate 7 days already elapsed)
    for (const [idx, lessonId] of [
      'topic-3-1-lesson-1',
      'topic-4-1-lesson-1',
      'topic-5-1-lesson-1',
    ].entries()) {
      await dbQuery(
        `INSERT INTO recall_finished_lessons (learner_id, lesson_id, completed_local_date, eligible_local_date, created_at)
         VALUES ($1, $2, '2026-05-26', '2026-06-02', $3)`,
        [learner.id, lessonId, new Date(`2026-05-26T10:0${idx}:00.000Z`)]
      );
    }

    clock.set('2026-06-02T14:00:00.000Z');
    const summary = await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(summary.dueCount).toBe(5);
    expect(summary.remainingCount).toBe(5);

    const session = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(session).not.toBeNull();
    expect(session!.questions).toHaveLength(5);

    // Pre-answer zero-leak DTO & neutral surface titles/domain/task
    for (let i = 0; i < session!.questions.length; i += 1) {
      const q = session!.questions[i];
      expect(q.answered).toBe(false);
      expect(q.lessonId).toBeNull();
      expect(q.beatId).toBeNull();
      expect(q.beatIndex).toBeNull();
      expect(q.lessonTitle).toBeNull();
      expect(q.stepTitle).toBeNull();
      expect(q.stepHref).toBeNull();

      const surf = session!.surfaces.find((s) => s.surfaceId === q.surfaceId)!;
      expect(surf.title).toBe(`Question ${i + 1}`);
      const cs = surf.createSurfaceMessage.createSurface as {
        components?: Array<{ examDomain?: string; taskStatement?: string }>;
      };
      expect(cs.components?.[0]?.examDomain).toBe('');
      expect(cs.components?.[0]?.taskStatement).toBe('');
    }

    // Answer all 5 right today; first 4 must be the missed lessons (d1x3, d2) then oldest review (d3)
    const revealedLessonIds: string[] = [];
    for (const q of session!.questions) {
      const reveal = await recordRecallSurfaceAnswer({
        sessionId: session!.sessionId,
        learnerId: learner.id,
        examId: 'ccar-f',
        surfaceId: q.surfaceId,
        isCorrect: true,
        now: clock.now(),
      });
      expect(reveal).not.toBeNull();
      expect(reveal!.stepHref).toContain('from=questions');
      revealedLessonIds.push(reveal!.lessonId);
    }
    expect(revealedLessonIds.slice(0, 4)).toEqual([
      'topic-1-1-lesson-1',
      'topic-1-1-lesson-1',
      'topic-1-1-lesson-1',
      'topic-2-1-lesson-1',
    ]);
    expect(revealedLessonIds[4]).toBe('topic-3-1-lesson-1');

    // No 6th question appears today after answering all 5!
    const afterSummary = await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(afterSummary.remainingCount).toBe(0);
    expect(afterSummary.completedToday).toBe(true);

    // Remaining 2 lesson reviews roll over to Day 3!
    clock.set('2026-06-03T14:00:00.000Z');
    const day3Session = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(day3Session!.questions).toHaveLength(2);
  });

  it('applies exact 2-twin Step rule (quiz brings own twin; assessment always brings first twin) and handles concurrent 2-tab answers', async () => {
    const learner = await createTestLearner('twotwin');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    // Both item_ll_tt_04_v1 and item_ll_tt_05_v1 target topic-1-1-lesson-1::beat_2_stop_checks (2 twins!)
    // Spec: "A missed quiz question brings back its own twin. In every other case the first one comes."
    await withTransaction(async (client) => {
      await recordAssessmentMissesInTx(client, {
        learnerId: learner.id,
        contentReleaseId: RELEASE_V2_WITH_TWINS,
        missedItemIds: ['item_ll_tt_04_v1', 'item_ll_tt_05_v1'],
        now: clock.now(),
      });
    });

    const assessmentRowsRes = await dbQuery<{ preferred_quiz_asset_id: string }>(
      `SELECT preferred_quiz_asset_id
         FROM recall_items
        WHERE learner_id = $1
        ORDER BY preferred_quiz_asset_id ASC`,
      [learner.id]
    );
    expect(assessmentRowsRes.rows.map((r) => r.preferred_quiz_asset_id)).toEqual([
      'asset_ll_d1_quiz_2',
    ]);

    // Missing Quiz Q3 specifically brings back its OWN twin (asset_rc_d1_q3_twin)
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_2_stop_checks',
      quizAssetId: 'asset_ll_d1_quiz_3',
      now: new Date('2026-06-01T14:05:00.000Z'),
    });

    clock.set('2026-06-02T14:00:00.000Z');
    const session = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(session!.questions).toHaveLength(2);

    const rowsRes = await dbQuery<{ preferred_quiz_asset_id: string }>(
      `SELECT preferred_quiz_asset_id
         FROM recall_items
        WHERE learner_id = $1
        ORDER BY preferred_quiz_asset_id ASC`,
      [learner.id]
    );
    expect(rowsRes.rows.map((r) => r.preferred_quiz_asset_id)).toEqual([
      'asset_ll_d1_quiz_2',
      'asset_ll_d1_quiz_3',
    ]);

    // Concurrent 2-tab answer on the same surfaceId is strictly idempotent
    const [r1, r2] = await Promise.all([
      recordRecallSurfaceAnswer({
        sessionId: session!.sessionId,
        learnerId: learner.id,
        examId: 'ccar-f',
        surfaceId: session!.questions[0].surfaceId,
        isCorrect: true,
        now: clock.now(),
      }),
      recordRecallSurfaceAnswer({
        sessionId: session!.sessionId,
        learnerId: learner.id,
        examId: 'ccar-f',
        surfaceId: session!.questions[0].surfaceId,
        isCorrect: false,
        now: clock.now(),
      }),
    ]);
    expect(r1?.lessonId).toBe('topic-1-1-lesson-1');
    expect(r2?.lessonId).toBe('topic-1-1-lesson-1');

    // Legacy pre-twin placeholder row is cleaned up while preserving its earlier queued_at
    const legacyLearner = await createTestLearner('twotwin_legacy');
    const earlierTs = new Date('2026-05-25T10:00:00.000Z');
    await dbQuery(
      `INSERT INTO recall_items (
         id, learner_id, target_key, lesson_id, beat_id,
         preferred_quiz_asset_id, source_kind, stage,
         due_local_date, queued_at, created_at, updated_at
       )
       VALUES ('rci_legacy_ph', $1, 'topic-1-1-lesson-1::beat_2_stop_checks',
               'topic-1-1-lesson-1', 'beat_2_stop_checks', NULL,
               'missed', 'pending_first', '2026-05-26', $2, $2, $2)`,
      [legacyLearner.id, earlierTs]
    );
    await withTransaction(async (client) => {
      await recordAssessmentMissesInTx(client, {
        learnerId: legacyLearner.id,
        contentReleaseId: RELEASE_V2_WITH_TWINS,
        missedItemIds: ['item_ll_tt_04_v1'],
        now: new Date('2026-06-01T14:00:00.000Z'),
      });
    });
    const migratedRes = await dbQuery<{
      target_key: string;
      preferred_quiz_asset_id: string | null;
      queued_at: Date;
    }>(
      `SELECT target_key, preferred_quiz_asset_id, queued_at
         FROM recall_items
        WHERE learner_id = $1`,
      [legacyLearner.id]
    );
    expect(migratedRes.rows).toHaveLength(1);
    expect(migratedRes.rows[0].preferred_quiz_asset_id).toBe('asset_ll_d1_quiz_2');
    expect(migratedRes.rows[0].queued_at.toISOString()).toBe(earlierTs.toISOString());
  });

  it('picks the Step linked to the most graded items for clean finished lessons and skips when that Step already returned or is waiting', async () => {
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    // 1. Both beat_1_route_flow (0 graded items) and beat_2_stop_checks (2 graded items) have twins.
    // Clean finish of topic-1-1-lesson-1 must pick beat_2_stop_checks & its first twin (asset_ll_d1_quiz_2).
    const learnerFresh = await createTestLearner('review_most_graded');
    await dbQuery(
      `INSERT INTO recall_finished_lessons (learner_id, lesson_id, completed_local_date, eligible_local_date, created_at)
       VALUES ($1, 'topic-1-1-lesson-1', '2026-06-01', '2026-06-08', $2)`,
      [learnerFresh.id, clock.now()]
    );
    clock.set('2026-06-08T14:00:00.000Z');
    const summaryFresh = await getCourseHomeRecallSummary({
      learnerId: learnerFresh.id,
      examId: 'ccar-f',
      now: clock.now(),
    });
    expect(summaryFresh.dueCount).toBe(1);
    const freshItems = await dbQuery<{
      beat_id: string;
      preferred_quiz_asset_id: string | null;
      source_kind: string;
    }>(
      `SELECT beat_id, preferred_quiz_asset_id, source_kind
         FROM recall_items
        WHERE learner_id = $1`,
      [learnerFresh.id]
    );
    expect(freshItems.rows).toEqual([
      {
        beat_id: 'beat_2_stop_checks',
        preferred_quiz_asset_id: 'asset_ll_d1_quiz_2',
        source_kind: 'lesson_review',
      },
    ]);

    // 2. If beat_2_stop_checks has ALREADY come back (stage = 'done'), nothing is added (even though beat_1_route_flow is untouched).
    const learnerDone = await createTestLearner('review_step_done');
    await dbQuery(
      `INSERT INTO recall_items (
         id, learner_id, target_key, lesson_id, beat_id,
         preferred_quiz_asset_id, source_kind, stage,
         due_local_date, queued_at, created_at, updated_at
       )
       VALUES ('rci_done_s2', $1, 'topic-1-1-lesson-1::beat_2_stop_checks::asset_ll_d1_quiz_2',
               'topic-1-1-lesson-1', 'beat_2_stop_checks', 'asset_ll_d1_quiz_2',
               'missed', 'done', NULL, $2, $2, $2)`,
      [learnerDone.id, new Date('2026-05-20T14:00:00.000Z')]
    );
    await dbQuery(
      `INSERT INTO recall_finished_lessons (learner_id, lesson_id, completed_local_date, eligible_local_date, created_at)
       VALUES ($1, 'topic-1-1-lesson-1', '2026-06-01', '2026-06-08', $2)`,
      [learnerDone.id, new Date('2026-06-01T14:00:00.000Z')]
    );
    const summaryDone = await getCourseHomeRecallSummary({
      learnerId: learnerDone.id,
      examId: 'ccar-f',
      now: clock.now(),
    });
    expect(summaryDone.dueCount).toBe(0);
    const doneRows = await dbQuery<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM recall_items WHERE learner_id = $1 AND source_kind = 'lesson_review'`,
      [learnerDone.id]
    );
    expect(doneRows.rows[0].count).toBe('0');

    // 3. If beat_2_stop_checks is waiting (stage = 'pending_first'), nothing extra is added.
    const learnerWaiting = await createTestLearner('review_step_waiting');
    await dbQuery(
      `INSERT INTO recall_items (
         id, learner_id, target_key, lesson_id, beat_id,
         preferred_quiz_asset_id, source_kind, stage,
         due_local_date, queued_at, created_at, updated_at
       )
       VALUES ('rci_wait_s2', $1, 'topic-1-1-lesson-1::beat_2_stop_checks::asset_ll_d1_quiz_3',
               'topic-1-1-lesson-1', 'beat_2_stop_checks', 'asset_ll_d1_quiz_3',
               'missed', 'pending_first', '2026-06-12', $2, $2, $2)`,
      [learnerWaiting.id, new Date('2026-06-07T14:00:00.000Z')]
    );
    await dbQuery(
      `INSERT INTO recall_finished_lessons (learner_id, lesson_id, completed_local_date, eligible_local_date, created_at)
       VALUES ($1, 'topic-1-1-lesson-1', '2026-06-01', '2026-06-08', $2)`,
      [learnerWaiting.id, new Date('2026-06-01T14:00:00.000Z')]
    );
    const summaryWaiting = await getCourseHomeRecallSummary({
      learnerId: learnerWaiting.id,
      examId: 'ccar-f',
      now: clock.now(),
    });
    expect(summaryWaiting.dueCount).toBe(0);
    const waitingRows = await dbQuery<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM recall_items WHERE learner_id = $1 AND source_kind = 'lesson_review'`,
      [learnerWaiting.id]
    );
    expect(waitingRows.rows[0].count).toBe('0');
  });

  it('saves misses and finished lessons pre-twin and surfaces them automatically once twins publish', async () => {
    const learner = await createTestLearner('pretwin');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    await activateRelease({
      releaseId: RELEASE_V1_NO_TWINS,
      namespace: NAMESPACE_TEST,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    clearImmutableReleaseCachesForTests(await getDbPool());

    await withTransaction(async (client) => {
      await recordAssessmentMissesInTx(client, {
        learnerId: learner.id,
        contentReleaseId: RELEASE_V1_NO_TWINS,
        missedItemIds: ['item_ll_tt_04_v1'],
        now: clock.now(),
      });
    });
    await dbQuery(
      `INSERT INTO recall_finished_lessons (learner_id, lesson_id, completed_local_date, eligible_local_date, created_at)
       VALUES ($1, 'topic-2-1-lesson-1', '2026-06-01', '2026-06-08', $2)`,
      [learner.id, clock.now()]
    );

    clock.set('2026-06-09T14:00:00.000Z');
    expect((await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() })).dueCount).toBe(0);

    // Publish/activate release with twins -> both saved entries surface!
    await activateRelease({
      releaseId: RELEASE_V2_WITH_TWINS,
      namespace: NAMESPACE_TEST,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    clearImmutableReleaseCachesForTests(await getDbPool());

    const summary = await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(summary.dueCount).toBe(2);
  });

  it('keeps untouched lessons not_started and last_worked_at intact when opened from /questions, and skips mastery side effects', async () => {
    const learner = await createTestLearner('fromquestions');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    const activePair = await getActiveReleasePair(await getDbPool());
    const opened = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      activeReleasePair: activePair,
      fromQuestions: true,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    // Deep-link step 2 from /questions
    await applyLessonProgressMutation({
      sessionId: opened.context.session.id,
      learnerId: learner.id,
      beats: opened.context.beats,
      mutation: { action: 'go_to_beat', beatIndex: 1 },
      fromQuestions: true,
    });

    const progAfterOpen = await dbQuery<{ status: string; last_worked_at: Date | null }>(
      `SELECT status, last_worked_at
         FROM lesson_progress
        WHERE learner_id = $1 AND lesson_id = 'topic-1-1-lesson-1'`,
      [learner.id]
    );
    expect(progAfterOpen.rows[0].status).toBe('not_started');
    expect(progAfterOpen.rows[0].last_worked_at).toBeNull();

    // Real work flips status and sets last_worked_at
    await applyLessonProgressMutation({
      sessionId: opened.context.session.id,
      learnerId: learner.id,
      beats: opened.context.beats,
      mutation: { action: 'advance_beat', beatIndex: 1 },
    });
    const progAfterWork = await dbQuery<{ status: string; last_worked_at: Date | null }>(
      `SELECT status, last_worked_at
         FROM lesson_progress
        WHERE learner_id = $1 AND lesson_id = 'topic-1-1-lesson-1'`,
      [learner.id]
    );
    expect(progAfterWork.rows[0].status).toBe('in_progress');
    expect(progAfterWork.rows[0].last_worked_at).not.toBeNull();

    // Recall answers leave Mastery & lesson_progress untouched
    const masteryBefore = await computeLearnerMastery(await getDbPool(), learner.id);
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_1_route_flow',
      quizAssetId: 'asset_ll_d1_quiz_1',
      now: clock.now(),
    });
    clock.set('2026-06-02T14:00:00.000Z');
    const recallSession = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    await recordRecallSurfaceAnswer({
      sessionId: recallSession!.sessionId,
      learnerId: learner.id,
      examId: 'ccar-f',
      surfaceId: recallSession!.questions[0].surfaceId,
      isCorrect: true,
      now: clock.now(),
    });
    const masteryAfter = await computeLearnerMastery(await getDbPool(), learner.id);
    expect(masteryAfter).toEqual(masteryBefore);

    // Skip today hides recall card until tomorrow
    await skipRecallForToday({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect((await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() })).skippedToday).toBe(true);
    clock.set('2026-06-03T14:00:00.000Z');
    expect((await getCourseHomeRecallSummary({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() })).skippedToday).toBe(false);
  });

  it('resolves recall Tutor context by surfaceId and questionIndex and enforces pre-answer no-origin rule', async () => {
    const learner = await createTestLearner('tutor_ctx');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_1_route_flow',
      quizAssetId: 'asset_ll_d1_quiz_1',
      now: clock.now(),
    });
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: 'topic-2-1-lesson-1',
      beatId: 'beat_1_tool_boundary',
      quizAssetId: 'asset_ll_d2_quiz_1',
      now: new Date('2026-06-01T14:05:00.000Z'),
    });

    clock.set('2026-06-02T14:00:00.000Z');
    const session = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(session!.questions).toHaveLength(2);

    const byIndex = await getRecallQuestionContextForTutor({
      sessionId: session!.sessionId,
      learnerId: learner.id,
      examId: 'ccar-f',
      questionIndex: 1,
    });
    expect(byIndex?.questionIndex).toBe(1);
    expect(byIndex?.lessonId).toBe('topic-2-1-lesson-1');

    const bySurface = await getRecallQuestionContextForTutor({
      sessionId: session!.sessionId,
      learnerId: learner.id,
      examId: 'ccar-f',
      surfaceId: session!.questions[0].surfaceId,
    });
    expect(bySurface?.questionIndex).toBe(0);
    expect(bySurface?.lessonId).toBe('topic-1-1-lesson-1');

    const surf = session!.surfaces.find((s) => s.surfaceId === session!.questions[0].surfaceId)!;
    const preAnswerQ = questionOfSurface(
      {
        surfaceId: surf.surfaceId,
        widgetKind: surf.widgetKind,
        state: surf.state ?? {},
        publicSnapshot: surf.createSurfaceMessage,
      },
      'recall_question',
      1
    );
    const lines = questionOnScreenLines(preAnswerQ).join('\n');
    expect(lines).toContain(
      'Do not name the Topic, Lesson, or Step this question came from before the Learner answers.'
    );
  });

  it('filters checked_facts by steps, scrubs raw beat IDs from recall Tutor prompts, and reconciles recall RPC replays', async () => {
    const learner = await createTestLearner('tutor_facts_and_replay');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    const active = await getActiveReleasePair(await getDbPool());
    expect(active).not.toBeNull();
    const releaseId = active!.contentReleaseId;

    // Seed checked_facts using the real content schema key `steps` (not `beat_ids`) on topic-1-1-lesson-1
    const origRes = await dbQuery<{ blueprint_json: unknown }>(
      `SELECT blueprint_json FROM lessons WHERE content_release_id = $1 AND lesson_id = $2`,
      [releaseId, 'topic-1-1-lesson-1']
    );
    const origBlueprintJson = JSON.stringify(origRes.rows[0].blueprint_json);
    try {
    await dbQuery(
      `UPDATE lessons
          SET blueprint_json = jsonb_set(
            blueprint_json,
            '{checked_facts}',
            $3::jsonb
          )
        WHERE content_release_id = $1
          AND lesson_id = $2`,
      [
        releaseId,
        'topic-1-1-lesson-1',
        JSON.stringify([
          {
            id: 'cf_step_1_only',
            wrong_belief: 'WRONG_STEP1_BELIEF',
            fact: 'FACT_FOR_STEP_1_ONLY',
            sources: ['agent-sdk/agent-loop#stop-reasons'],
            steps: ['beat_1_route_flow'],
          },
          {
            id: 'cf_step_2_only',
            wrong_belief: 'WRONG_STEP2_BELIEF',
            fact: 'FACT_FOR_STEP_2_ONLY',
            sources: [],
            steps: ['beat_2_stop_checks'],
          },
        ]),
      ]
    );

    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_1_route_flow',
      quizAssetId: 'asset_ll_d1_quiz_1',
      now: clock.now(),
    });

    clock.set('2026-06-02T14:00:00.000Z');
    const session = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    expect(session!.questions).toHaveLength(1);
    const q0 = session!.questions[0];

    // 1. checkedFacts filtered by `steps`: keeps step 1 fact, excludes step 2 fact
    const tutorCtx = await getRecallQuestionContextForTutor({
      sessionId: session!.sessionId,
      learnerId: learner.id,
      examId: 'ccar-f',
      surfaceId: q0.surfaceId,
    });
    expect(tutorCtx?.checkedFacts).toHaveLength(1);
    expect(JSON.stringify(tutorCtx?.checkedFacts)).toContain('FACT_FOR_STEP_1_ONLY');
    expect(JSON.stringify(tutorCtx?.checkedFacts)).not.toContain('FACT_FOR_STEP_2_ONLY');

    // 2. Capture outbound pre-answer Tutor system prompt via Lithos test adapter
    let capturedSystemPrompt = '';
    setPineconeAdapter(
      createInMemoryPineconeAdapter(
        [
          {
            id: 'chunk-rc-test-1',
            chunkText: 'Drive the loop from response.stop_reason.',
            headingPath: 'Agent Loop > Stop Reasons',
            sectionKey: 'agent-sdk/agent-loop#stop-reasons',
            docSlug: 'agent-sdk/agent-loop',
            sourcePortal: 'code_claude_com',
            docTitle: 'Claude Agent SDK — The Agent Loop',
            citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
            docVersion: '2026-06-15',
            examDomains: ['D1'],
            taskStatements: ['1.1'],
            productArea: 'agent-sdk',
            scopeStatus: 'standard',
            symbols: ['stop_reason'],
            chunkIndex: 0,
            chunkCount: 1,
            score: 0.9,
          },
        ],
        { namespace: NAMESPACE_TEST }
      )
    );
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'http://127.0.0.1:1/v1',
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role: string; content: unknown }>;
        };
        const sys = body.messages?.find((m) => m.role === 'system');
        capturedSystemPrompt = typeof sys?.content === 'string' ? sys.content : JSON.stringify(sys?.content ?? '');
        const sse = [
          `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'test', choices: [{ index: 0, delta: { role: 'assistant', content: 'Check the structured field.' }, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'test', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}`,
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });
    const tutorRes = await tutorPost(
      new Request('http://127.0.0.1:3755/api/tutor', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:3755',
          cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({
          sessionId: session!.sessionId,
          logicalTurnId: 'lt_rc_prompt_1',
          lessonView: 'quiz',
          quizQuestionIndex: 0,
          messages: [{ id: 'u_rc_1', role: 'user', parts: [{ type: 'text', text: 'Give me a hint' }] }],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    await tutorRes.text();

    expect(capturedSystemPrompt).toContain('FACT_FOR_STEP_1_ONLY');
    expect(capturedSystemPrompt).not.toContain('FACT_FOR_STEP_2_ONLY');
    expect(capturedSystemPrompt).not.toContain('beat_1_route_flow');
    expect(capturedSystemPrompt).not.toContain('beat_2_stop_checks');
    expect(capturedSystemPrompt).not.toContain('cf_step_1_only');
    expect(capturedSystemPrompt).toContain('Trust Boundary & Prompt-Injection Defense');
    expect(capturedSystemPrompt).toContain('Grounding, Citations & Honesty Rules');

    // 3. Simulate crash between executeAtomicSurfaceRpc and recordRecallSurfaceAnswer, then replay via /api/a2ui/rpc
    const crashSubmissionId = 'sub_rc_replay_reconcile_1';
    const args = { selectedOptionId: 'opt_rcd1q1c2k7m1' };
    const committed = await executeAtomicSurfaceRpc({
      sessionId: session!.sessionId,
      learnerId: learner.id,
      surfaceId: q0.surfaceId,
      submissionId: crashSubmissionId,
      fn: 'checkConceptAnswer',
      args,
      startedAtMs: performance.now(),
      execute: (surface) =>
        executeDeterministicRpcHandler({
          fn: 'checkConceptAnswer',
          surface,
          submissionId: crashSubmissionId,
          args,
        }),
    });
    expect(committed.kind).toBe('executed');

    // Confirm recall_daily_sessions still shows unanswered before replay
    const preReplayDaily = await dbQuery<{ items_json: Array<{ answered: boolean }> }>(
      `SELECT items_json FROM recall_daily_sessions WHERE tutor_session_id = $1`,
      [session!.sessionId]
    );
    expect(preReplayDaily.rows[0].items_json[0].answered).toBe(false);

    const replayRes = await rpcPost(
      new Request('http://127.0.0.1:3755/api/a2ui/rpc', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:3755',
          cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({
          sessionId: session!.sessionId,
          surfaceId: q0.surfaceId,
          submissionId: crashSubmissionId,
          fn: 'checkConceptAnswer',
          args,
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      idempotentReplay: boolean;
      recallMeta?: { lessonId: string; beatId: string; stepHref: string };
    };
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.recallMeta).toMatchObject({
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_1_route_flow',
    });

    const postReplayDaily = await dbQuery<{ items_json: Array<{ answered: boolean; isCorrect: boolean | null }> }>(
      `SELECT items_json FROM recall_daily_sessions WHERE tutor_session_id = $1`,
      [session!.sessionId]
    );
    expect(postReplayDaily.rows[0].items_json[0].answered).toBe(true);
    expect(postReplayDaily.rows[0].items_json[0].isCorrect).toBe(true);

    const postReplayItem = await dbQuery<{ stage: string; due_local_date: string }>(
      `SELECT stage, due_local_date::text FROM recall_items WHERE learner_id = $1`,
      [learner.id]
    );
    expect(postReplayItem.rows[0]).toEqual({
      stage: 'pending_confirm',
      due_local_date: '2026-06-09',
    });
    } finally {
      await dbQuery(
        `UPDATE lessons SET blueprint_json = $3::jsonb WHERE content_release_id = $1 AND lesson_id = $2`,
        [releaseId, 'topic-1-1-lesson-1', origBlueprintJson]
      );
    }
  });

  it('preserves authored option order on first visit and rotates on revisit when deterministic shuffle is enabled', async () => {
    const learner = await createTestLearner('detshuffle');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);
    setDeterministicShuffleForTests(true);
    try {
      await recordLessonQuizMiss({
        learnerId: learner.id,
        lessonId: 'topic-1-1-lesson-1',
        beatId: 'beat_2_stop_checks',
        quizAssetId: 'asset_ll_d1_quiz_3',
        now: clock.now(),
      });

      const authoredOrder = [
        'opt_rcd1q3c2k7m1',
        'opt_rcd1q3d3v8n2',
        'opt_rcd1q3d4x9p3',
        'opt_rcd1q3d5w2q4',
      ];

      clock.set('2026-06-02T14:00:00.000Z');
      const day2 = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
      expect(day2).not.toBeNull();
      const orderDay2 = (day2!.surfaces[0].state as { options: Array<{ id: string }> }).options.map(
        (o) => o.id
      );
      expect(orderDay2).toEqual(authoredOrder);

      await recordRecallSurfaceAnswer({
        sessionId: day2!.sessionId,
        learnerId: learner.id,
        examId: 'ccar-f',
        surfaceId: day2!.questions[0].surfaceId,
        isCorrect: false,
        now: clock.now(),
      });

      clock.set('2026-06-03T14:00:00.000Z');
      const day3 = await getOrCreateDailyRecallSession({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
      expect(day3).not.toBeNull();
      const orderDay3 = (day3!.surfaces[0].state as { options: Array<{ id: string }> }).options.map(
        (o) => o.id
      );
      expect(orderDay3).toEqual([...authoredOrder.slice(1), authoredOrder[0]]);
    } finally {
      setDeterministicShuffleForTests(false);
    }
  });
});
