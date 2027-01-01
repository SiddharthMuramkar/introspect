import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import {
  clearImmutableReleaseCachesForTests,
  getPublicLesson,
} from '@/lib/content/projections';
import { validateContentRelease } from '@/lib/content/qa/validator';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  ConceptCheckAssetSchema,
  type ConceptCheckAssetDocument,
} from '@/lib/content/schemas';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  getCourseHomeRecallSummary,
  getOrCreateDailyRecallSession,
  loadRecallReleaseCatalog,
  recordLessonQuizMiss,
  recordRecallSurfaceAnswer,
} from '@/lib/recall/service';
import {
  createFixedClock,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  ownLessonsOf,
  resolveCourseSweepPaths,
  resolveSweepCourses,
  type CourseSweepEntry,
} from '../helpers/course-registry';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

const NAMESPACE_TEST = 'ns-spec5-twins-185-186-test';
const RELEASE_PRE_185_186 = 'rel-spec5-pre-185-186-v1';
const RELEASE_FULL_114_TWINS = 'rel-spec5-full-114-twins-v1';

const ISSUE_184_TWINS = new Set([
  'asset_d1_t1_l1_quiz_1_twin',
  'asset_d1_t1_l1_quiz_2_twin',
  'asset_d1_t1_l1_quiz_3_twin',
]);

const EXPECTED_DOMAIN_TWIN_COUNTS: Record<string, number> = {
  d1: 30, // 3 from #184 + 27 from #185
  d2: 18, // 18 from #186
  d3: 27, // 27 from #185
  d4: 21, // 21 from #186
  d5: 18, // 18 from #186
};

const TARGET_FIVE_LESSONS = [
  { lessonId: 'topic-1-2-lesson-1', domain: 'd1', issue: '#185' },
  { lessonId: 'topic-3-2-lesson-1', domain: 'd3', issue: '#185' },
  { lessonId: 'topic-2-3-lesson-1', domain: 'd2', issue: '#186' },
  { lessonId: 'topic-4-2-lesson-1', domain: 'd4', issue: '#186' },
  { lessonId: 'topic-5-2-lesson-1', domain: 'd5', issue: '#186' },
] as const;

function longestPlainRun(markdown: string): string {
  return markdown
    .replace(/\s+/g, ' ')
    .split(/[`*]/)
    .map((run) => run.trim())
    .reduce((longest, run) => (run.length > longest.length ? run : longest), '');
}

async function createFull38FixtureDir(options: {
  includeNewTwins: boolean;
  versionSuffix: string;
}): Promise<string> {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), `introspect-spec5-${options.versionSuffix}-`)
  );

  const syllabus = parseYaml(
    await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as Record<string, unknown>;
  await fs.writeFile(
    path.join(dir, 'syllabus.yaml'),
    stringifyYaml({ ...syllabus, syllabus_scope: 'subset' }),
    'utf8'
  );
  await fs.cp(path.join(PUBLIC_CONTENT_DIR, 'lessons'), path.join(dir, 'lessons'), {
    recursive: true,
  });
  await fs.cp(path.join(PUBLIC_CONTENT_DIR, 'assets'), path.join(dir, 'assets'), {
    recursive: true,
  });
  await fs.cp(path.join(MILESTONE_1_DIR, 'topic-tests'), path.join(dir, 'topic-tests'), {
    recursive: true,
  });
  await fs.cp(path.join(MILESTONE_1_DIR, 'mock-exams'), path.join(dir, 'mock-exams'), {
    recursive: true,
  });

  const prodManifest = parseYaml(
    await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'release-manifest.yaml'), 'utf8')
  ) as {
    version_label: string;
    corpus_version?: string;
    lessons: string[];
    widget_assets: string[];
  };

  let widgetAssets = [...prodManifest.widget_assets];
  if (!options.includeNewTwins) {
    widgetAssets = widgetAssets.filter((relPath) => {
      if (!relPath.endsWith('_twin.yaml')) return true;
      const base = path.basename(relPath, '.yaml');
      return ISSUE_184_TWINS.has(base);
    });
  }

  const manifest = {
    schema_version: 1,
    version_label: `${prodManifest.version_label}-${options.versionSuffix}`,
    pinecone_namespace: NAMESPACE_TEST,
    corpus_version: prodManifest.corpus_version ?? '2026-12-23',
    syllabus: 'syllabus.yaml',
    lessons: prodManifest.lessons,
    widget_assets: widgetAssets,
    topic_tests: ['topic-tests/tt-1-3-end.yaml'],
    mock_exams: ['mock-exams/mock-1-fixture/manifest.yaml'],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const m1Approvals = parseYaml(
    await fs.readFile(path.join(MILESTONE_1_DIR, 'approvals.yaml'), 'utf8')
  ) as { approvals: Array<Record<string, unknown>> };

  const approvals = {
    schema_version: 1,
    approvals: [
      ...loaded.lessons.map((bundle) => ({
        target_type: 'lesson',
        target_id: bundle.lesson.lesson_id,
        content_sha256: computeLessonBundleSha256(
          bundle.lesson as unknown as Record<string, unknown>,
          bundle.assets.map((a) => a.asset)
        ),
        approved_by: 'spec5-test@introspect.test',
        approved_at: '2026-12-29T00:00:00Z',
        adjudications: [],
      })),
      ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
    ],
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');
  return dir;
}

describe('Recall twins full inventory across all registered courses (#184 + #185 + #186 + #210)', () => {
  let loadedByCourse: Array<{ course: CourseSweepEntry; release: LoadedContentRelease }> = [];

  beforeAll(async () => {
    const courses = resolveSweepCourses();
    loadedByCourse = [];
    for (const course of courses) {
      const paths = resolveCourseSweepPaths(course);
      const release = await loadContentRelease({
        dir: paths.contentDir,
        publicOnly: true,
      });
      loadedByCourse.push({ course, release });
    }
  });

  it('has 3 valid recall twins paired 1:1 with every Lesson Quiz across all registered courses (114 for ccar-f, 3 for demo-f)', () => {
    expect(loadedByCourse.length).toBeGreaterThan(0);

    for (const { course, release: publicRelease } of loadedByCourse) {
      const lessons = ownLessonsOf(publicRelease);
      expect(lessons, `${course.examCode} lesson count`).toHaveLength(
        course.expectedLessonCount
      );

      const topicDomainById = new Map(
        publicRelease.syllabus.topics.map((t) => [t.topic_id, t.domain_id])
      );
      const taskStatementDomainById = new Map(
        publicRelease.syllabus.task_statements.map((ts) => [ts.task_statement_id, ts.domain_id])
      );

      const twinsByDomain: Record<string, number> = {};
      for (const domain of publicRelease.syllabus.exam_domains) {
        twinsByDomain[domain.domain_id] = 0;
      }
      const seenAssetIds = new Set<string>();
      const seenCheckIds = new Set<string>();
      const seenOptionIds = new Set<string>();
      let totalTwins = 0;

      for (const bundle of lessons) {
        const { lesson, assets } = bundle;
        const domainId = topicDomainById.get(lesson.topic_id);
        expect(domainId, `${course.examCode} domain for ${lesson.lesson_id}`).toBeDefined();

        const assetById = new Map(assets.map((a) => [a.asset.asset_id, a.asset]));
        const beatIds = new Set(lesson.teaching_beats.map((b) => b.beat_id));
        const stepAssetIds = new Set(lesson.teaching_beats.flatMap((b) => b.asset_ids));
        const widgetIds = new Set(lesson.widget_asset_ids);
        const quizIds = new Set(lesson.quiz_asset_ids);

        expect(lesson.quiz_asset_ids, `${course.examCode}:${lesson.lesson_id} quiz count`).toHaveLength(
          3
        );

        const lessonTwins = assets
          .map((a) => a.asset)
          .filter(
            (a): a is ConceptCheckAssetDocument =>
              a.widget_kind === 'concept_check' && Boolean(a.twin_of_asset_id)
          );

        expect(lessonTwins, `${course.examCode}:${lesson.lesson_id} twin count`).toHaveLength(3);

        const pairedQuizIds = new Set<string>();
        for (const twin of lessonTwins) {
          totalTwins += 1;
          twinsByDomain[domainId!] = (twinsByDomain[domainId!] ?? 0) + 1;

          // Strict Zod validation
          const parsed = ConceptCheckAssetSchema.safeParse(twin);
          expect(parsed.success, `Zod parse failed for ${twin.asset_id}`).toBe(true);

          // Unique IDs across the course's twin corpus
          expect(seenAssetIds.has(twin.asset_id), `duplicate asset_id ${twin.asset_id}`).toBe(false);
          seenAssetIds.add(twin.asset_id);
          expect(seenCheckIds.has(twin.check_id), `duplicate check_id ${twin.check_id}`).toBe(false);
          seenCheckIds.add(twin.check_id);

          // Structural isolation from teaching steps & quiz_asset_ids
          expect(widgetIds.has(twin.asset_id), `${twin.asset_id} not in widget_asset_ids`).toBe(
            false
          );
          expect(quizIds.has(twin.asset_id), `${twin.asset_id} not in quiz_asset_ids`).toBe(false);
          expect(stepAssetIds.has(twin.asset_id), `${twin.asset_id} not in teaching_beats`).toBe(
            false
          );

          // Single-choice 4 options, 1 correct option, unique opaque option_ids
          expect(twin.check_kind).toBe('single_choice');
          expect(twin.options).toHaveLength(4);
          expect(twin.server_only.correct_option_ids).toHaveLength(1);
          for (const opt of twin.options) {
            expect(seenOptionIds.has(opt.option_id), `duplicate option_id ${opt.option_id}`).toBe(
              false
            );
            seenOptionIds.add(opt.option_id);
            expect(
              (twin.server_only.per_option_rationales[opt.option_id] ?? '').trim().length
            ).toBeGreaterThanOrEqual(8);
          }

          // Exact 1:1 pairing with parent Lesson Quiz asset
          const parentId = twin.twin_of_asset_id!;
          expect(quizIds.has(parentId), `${twin.asset_id} parent ${parentId} in quiz_asset_ids`).toBe(
            true
          );
          expect(pairedQuizIds.has(parentId), `duplicate twin for ${parentId}`).toBe(false);
          pairedQuizIds.add(parentId);

          const parent = assetById.get(parentId);
          expect(parent?.widget_kind).toBe('concept_check');
          if (parent?.widget_kind === 'concept_check') {
            expect(twin.lesson_id).toBe(lesson.lesson_id);
            expect(twin.covers_beat_id).toBe(parent.covers_beat_id);
            expect(beatIds.has(twin.covers_beat_id!)).toBe(true);
            expect(twin.prompt_markdown.trim()).not.toBe(parent.prompt_markdown.trim());
          }

          // A twin tests a skill that its own Lesson covers
          for (const ts of twin.task_statement_ids) {
            expect(lesson.task_statement_ids, `${course.examCode}:${twin.asset_id} TS ${ts}`).toContain(ts);
          }

          // Architect Foundations Topics stay inside one Exam Domain. Other Courses' Topics may not.
          for (const ts of course.examCode === 'ccar-f' ? twin.task_statement_ids : []) {
            expect(
              taskStatementDomainById.get(ts),
              `${course.examCode}:${twin.asset_id} TS ${ts} in ${domainId}`
            ).toBe(domainId);
          }
        }

        expect(pairedQuizIds).toEqual(quizIds);
      }

      expect(totalTwins, `${course.examCode} total twins`).toBe(course.expectedTwinCount);
      expect(totalTwins, `${course.examCode} twins === 3 * lessons`).toBe(
        course.expectedLessonCount * 3
      );
      if (course.examCode === 'ccar-f') {
        expect(twinsByDomain).toEqual(EXPECTED_DOMAIN_TWIN_COUNTS);
        // #185 (Domains 1 & 3 new twins) = 27 + 27 = 54; #186 (Domains 2, 4 & 5) = 18 + 21 + 18 = 57
        expect(twinsByDomain.d1 - ISSUE_184_TWINS.size + twinsByDomain.d3).toBe(54);
        expect(twinsByDomain.d2 + twinsByDomain.d4 + twinsByDomain.d5).toBe(57);
      }
    }
  });

  it('passes full public content QA validation with 0 blockers and 0 warnings across all registered courses', async () => {
    for (const { course } of loadedByCourse) {
      const paths = resolveCourseSweepPaths(course);
      const report = await validateContentRelease({
        publicDir: paths.contentDir,
        publicOnly: true,
      });

      expect(report.ok, `${course.examCode}: ${JSON.stringify(report.blockers, null, 2)}`).toBe(
        true
      );
      expect(report.blockers, `${course.examCode} blockers`).toEqual([]);
      expect(report.warnings, `${course.examCode} warnings`).toEqual([]);
      expect(report.summary.lessons, `${course.examCode} lessons`).toBe(
        course.expectedLessonCount + course.expectedSharedLessonCount
      );
      expect(report.summary.widgetDryRunsExecuted, `${course.examCode} dry runs`).toBe(
        report.summary.widgetAssets
      );
      if (course.examCode === 'ccar-f') {
        expect(report.summary.widgetAssets).toBe(351);
        expect(report.summary.widgetDryRunsExecuted).toBe(351);
      } else if (course.examCode === 'demo-f') {
        expect(report.summary.widgetAssets).toBe(10);
        expect(report.summary.widgetDryRunsExecuted).toBe(10);
      }
    }
  }, 120_000);
});

describe('Recall selection across all 5 domains & pre-existing mistake surfacing (#185 & #186)', () => {
  let db: IsolatedTestDatabase;
  let preTwinsDir: string;
  let fullTwinsDir: string;
  let publicRelease: LoadedContentRelease;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    INTROSPECT_TEST_ADAPTERS: process.env.INTROSPECT_TEST_ADAPTERS,
  };

  beforeAll(async () => {
    process.env.INTROSPECT_TEST_ADAPTERS = '1';
    publicRelease = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
    });

    db = await createIsolatedTestDatabase('spec5_twins');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await runMigrations({ connectionString: db.connectionString });
    preTwinsDir = await createFull38FixtureDir({
      includeNewTwins: false,
      versionSuffix: 'pre185186',
    });
    fullTwinsDir = await createFull38FixtureDir({
      includeNewTwins: true,
      versionSuffix: 'full114',
    });

    await publishRelease({
      dir: preTwinsDir,
      releaseId: RELEASE_PRE_185_186,
      namespace: NAMESPACE_TEST,
      releaseProfile: 'fixture_slice',
      actor: 'spec5-test',
      databaseUrl: db.connectionString,
    });
    await publishRelease({
      dir: fullTwinsDir,
      releaseId: RELEASE_FULL_114_TWINS,
      namespace: NAMESPACE_TEST,
      releaseProfile: 'fixture_slice',
      actor: 'spec5-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_FULL_114_TWINS,
      namespace: NAMESPACE_TEST,
      releaseProfile: 'fixture_slice',
      actor: 'spec5-test',
      databaseUrl: db.connectionString,
    });
  }, 60_000);

  afterEach(async () => {
    resetAllTestAdapters();
    await activateRelease({
      releaseId: RELEASE_FULL_114_TWINS,
      namespace: NAMESPACE_TEST,
      releaseProfile: 'fixture_slice',
      actor: 'spec5-test',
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
    if (preTwinsDir) {
      await fs.rm(preTwinsDir, { recursive: true, force: true });
    }
    if (fullTwinsDir) {
      await fs.rm(fullTwinsDir, { recursive: true, force: true });
    }
    await db.drop();
  });

  it('indexes all 114 twins across all 38 Lessons in RecallReleaseCatalog while hiding twins from getPublicLesson', async () => {
    const pool = await getDbPool();
    const catalog = await loadRecallReleaseCatalog(pool, RELEASE_FULL_114_TWINS);

    expect(catalog.twinsByParentQuizAssetId.size).toBe(114);
    expect(catalog.twinsByLessonId.size).toBe(38);
    for (const bundle of publicRelease.lessons) {
      const lessonId = bundle.lesson.lesson_id;
      const twins = catalog.twinsByLessonId.get(lessonId) ?? [];
      expect(twins, `catalog twins for ${lessonId}`).toHaveLength(3);
    }

    // Spot-check getPublicLesson omits twins in every domain
    for (const target of TARGET_FIVE_LESSONS) {
      const pub = await getPublicLesson(pool, target.lessonId, RELEASE_FULL_114_TWINS);
      expect(pub).not.toBeNull();
      expect(pub!.widgetAssets.some((a) => a.assetId.endsWith('_twin'))).toBe(false);
    }
  });

  it('selects real recall twins from all 5 domains (1.2.1, 3.2.1, 2.3.1, 4.2.1, 5.2.1) with zero pre-answer origin leaks', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_spec5_all5domains',
      'spec5-all5@example.com'
    );
    const clock = createFixedClock('2026-07-01T14:00:00.000Z');
    setServerClock(clock);

    const expectedByOrder: Array<{
      lessonId: string;
      quizAssetId: string;
      twinAsset: ConceptCheckAssetDocument;
    }> = [];

    for (const [idx, target] of TARGET_FIVE_LESSONS.entries()) {
      const bundle = publicRelease.lessons.find((b) => b.lesson.lesson_id === target.lessonId)!;
      const quiz1Id = bundle.lesson.quiz_asset_ids[0];
      const quiz1 = bundle.assets.find((a) => a.asset.asset_id === quiz1Id)!
        .asset as ConceptCheckAssetDocument;
      const twin1 = bundle.assets.find(
        (a) => a.asset.widget_kind === 'concept_check' && a.asset.twin_of_asset_id === quiz1Id
      )!.asset as ConceptCheckAssetDocument;

      await recordLessonQuizMiss({
        learnerId: learner.id,
        lessonId: target.lessonId,
        beatId: quiz1.covers_beat_id!,
        quizAssetId: quiz1Id,
        now: new Date(`2026-07-01T14:0${idx}:00.000Z`),
      });

      expectedByOrder.push({
        lessonId: target.lessonId,
        quizAssetId: quiz1Id,
        twinAsset: twin1,
      });
    }

    // Day 2: all 5 domains are due (exact daily cap of 5)
    clock.set('2026-07-02T14:00:00.000Z');
    const summary = await getCourseHomeRecallSummary({
      learnerId: learner.id,
      examId: 'ccar-f',
      now: clock.now(),
    });
    expect(summary).toEqual({
      dueCount: 5,
      remainingCount: 5,
      skippedToday: false,
      completedToday: false,
    });

    const session = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'ccar-f',
      now: clock.now(),
    });
    expect(session).not.toBeNull();
    expect(session!.questions).toHaveLength(5);

    for (let i = 0; i < 5; i += 1) {
      const q = session!.questions[i];
      const expected = expectedByOrder[i];
      const surf = session!.surfaces.find((s) => s.surfaceId === q.surfaceId)!;
      const createSurface = surf.createSurfaceMessage.createSurface as {
        components?: Array<{ prompt?: string; examDomain?: string; taskStatement?: string }>;
      };
      const rootComponent = createSurface.components?.[0];
      const surfacePrompt = rootComponent?.prompt ?? '';

      // Pre-answer zero-leak check
      expect(q.answered).toBe(false);
      expect(q.lessonId).toBeNull();
      expect(q.beatId).toBeNull();
      expect(q.lessonTitle).toBeNull();
      expect(q.stepHref).toBeNull();
      expect(surf.title).toBe(`Question ${i + 1}`);
      expect(rootComponent?.examDomain).toBe('');
      expect(rootComponent?.taskStatement).toBe('');

      // Surface carries the exact real recall twin prompt for that domain's Lesson
      expect(surfacePrompt).toContain(longestPlainRun(expected.twinAsset.prompt_markdown));

      // Post-answer reveals the real Lesson & Step
      const reveal = await recordRecallSurfaceAnswer({
        sessionId: session!.sessionId,
        learnerId: learner.id,
        examId: 'ccar-f',
        surfaceId: q.surfaceId,
        isCorrect: true,
        now: clock.now(),
      });
      expect(reveal).not.toBeNull();
      expect(reveal!.lessonId).toBe(expected.lessonId);
      expect(reveal!.beatId).toBe(expected.twinAsset.covers_beat_id);
      expect(reveal!.stepHref).toContain(
        `/lessons/${encodeURIComponent(expected.lessonId)}?beat=${encodeURIComponent(expected.twinAsset.covers_beat_id!)}&from=questions`
      );
    }
  });

  it('surfaces pre-existing mistakes & clean finishes from prior Lessons once #185/#186 twins publish without touching old Lessons', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_spec5_preexisting',
      'spec5-preexisting@example.com'
    );
    const day1Iso = '2026-07-01T14:00:00.000Z';
    const clock = createFixedClock(day1Iso);
    setServerClock(clock);

    // 1. Activate pre-#185/#186 release (only 1.1.1 has twins; Domains 2, 4, 5 & 1.2.1/3.2.1 have NONE)
    await activateRelease({
      releaseId: RELEASE_PRE_185_186,
      namespace: NAMESPACE_TEST,
      releaseProfile: 'fixture_slice',
      actor: 'spec5-test',
      databaseUrl: db.connectionString,
    });
    clearImmutableReleaseCachesForTests(await getDbPool());

    const preExistingMistakes = [
      { lessonId: 'topic-2-3-lesson-1', quizIndex: 1 },
      { lessonId: 'topic-4-2-lesson-1', quizIndex: 1 },
      { lessonId: 'topic-5-2-lesson-1', quizIndex: 1 },
    ] as const;

    for (const [idx, entry] of preExistingMistakes.entries()) {
      const bundle = publicRelease.lessons.find((b) => b.lesson.lesson_id === entry.lessonId)!;
      const quizId = bundle.lesson.quiz_asset_ids[entry.quizIndex];
      const quiz = bundle.assets.find((a) => a.asset.asset_id === quizId)!
        .asset as ConceptCheckAssetDocument;

      await dbQuery(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, completed_at, updated_at, last_worked_at,
           last_quiz_correct_count, last_quiz_total_count, last_quiz_missed_beats_json
         )
         VALUES ($1, $2, 'completed', 3, 4, '[0,1,2,3]', $3, $3, $3, 2, 3, '[1]')`,
        [learner.id, entry.lessonId, day1Iso]
      );
      await recordLessonQuizMiss({
        learnerId: learner.id,
        lessonId: entry.lessonId,
        beatId: quiz.covers_beat_id!,
        quizAssetId: quizId,
        now: new Date(`2026-07-01T14:0${idx}:00.000Z`),
      });
    }

    // Also record a pre-existing mistake-free Lesson completion in Domain 3 (3.2.1)
    await dbQuery(
      `INSERT INTO recall_finished_lessons (
         learner_id, lesson_id, completed_local_date, eligible_local_date, created_at
       )
       VALUES ($1, 'topic-3-2-lesson-1', '2026-07-01', '2026-07-08', $2)`,
      [learner.id, day1Iso]
    );

    // 2. Day 9 (+8d): under pre-#185/#186 release, 0 due because none of those Lessons have twins yet
    clock.set('2026-07-09T14:00:00.000Z');
    const preSummary = await getCourseHomeRecallSummary({
      learnerId: learner.id,
      examId: 'ccar-f',
      now: clock.now(),
    });
    expect(preSummary.dueCount).toBe(0);
    expect(
      await getOrCreateDailyRecallSession({
        learnerId: learner.id,
        examId: 'ccar-f',
        now: clock.now(),
      })
    ).toBeNull();

    // 3. Activate full 114-twin release WITHOUT touching or re-taking any old Lesson
    await activateRelease({
      releaseId: RELEASE_FULL_114_TWINS,
      namespace: NAMESPACE_TEST,
      releaseProfile: 'fixture_slice',
      actor: 'spec5-test',
      databaseUrl: db.connectionString,
    });
    clearImmutableReleaseCachesForTests(await getDbPool());

    // All 3 pre-existing mistakes + 1 mistake-free review immediately surface (4 total, misses first)!
    const postSummary = await getCourseHomeRecallSummary({
      learnerId: learner.id,
      examId: 'ccar-f',
      now: clock.now(),
    });
    expect(postSummary).toEqual({
      dueCount: 4,
      remainingCount: 4,
      skippedToday: false,
      completedToday: false,
    });

    const session = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'ccar-f',
      now: clock.now(),
    });
    expect(session).not.toBeNull();
    expect(session!.questions).toHaveLength(4);

    const revealedLessons: string[] = [];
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
      revealedLessons.push(reveal!.lessonId);
    }
    expect(revealedLessons).toEqual([
      'topic-2-3-lesson-1',
      'topic-4-2-lesson-1',
      'topic-5-2-lesson-1',
      'topic-3-2-lesson-1',
    ]);

    // Confirm old lesson_progress rows were NEVER modified
    const lpRes = await dbQuery<{ lesson_id: string; last_worked_at: Date | string }>(
      `SELECT lesson_id, last_worked_at
         FROM lesson_progress
        WHERE learner_id = $1
        ORDER BY lesson_id ASC`,
      [learner.id]
    );
    expect(lpRes.rows.map((r) => [r.lesson_id, new Date(r.last_worked_at).toISOString()])).toEqual([
      ['topic-2-3-lesson-1', day1Iso],
      ['topic-4-2-lesson-1', day1Iso],
      ['topic-5-2-lesson-1', day1Iso],
    ]);
  });
});
