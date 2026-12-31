import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { makeInlineSurfaceId } from '@/lib/a2ui/ccaf-catalog-shared';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease, type LoadedLessonBundle } from '@/lib/content/loader';
import { openExams, requireExam } from '@/lib/content/exam-visibility';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { compileQuizSurfacesForRetake } from '@/lib/lesson/quiz';
import {
  applyLessonProgressActionForLearner,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import { resolveTaskStatementDomainLookupForLesson } from '@/lib/lesson/step-widgets';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { buildFixtureStepSourcesForLessons } from '../helpers/course-registry';

const DEMO_F_FIXTURE_DIR = path.resolve(__dirname, '..', 'fixtures', 'demo-f');

async function buildPublishableDemoFDir(options?: {
  versionSuffix?: string;
  mutateStepCheckPrompt?: string;
}): Promise<{ dir: string; lessons: LoadedLessonBundle[]; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-demof-runtime-'));
  const syllabus = parseYaml(
    await fs.readFile(path.join(DEMO_F_FIXTURE_DIR, 'syllabus.yaml'), 'utf8')
  ) as Record<string, unknown>;
  await fs.writeFile(
    path.join(dir, 'syllabus.yaml'),
    stringifyYaml({ ...syllabus, syllabus_scope: 'subset' }),
    'utf8'
  );
  await fs.cp(path.join(DEMO_F_FIXTURE_DIR, 'lessons'), path.join(dir, 'lessons'), {
    recursive: true,
  });
  await fs.cp(path.join(DEMO_F_FIXTURE_DIR, 'assets'), path.join(dir, 'assets'), {
    recursive: true,
  });

  if (options?.mutateStepCheckPrompt) {
    const checkPath = path.join(dir, 'assets', 'demof_request_shape_check.yaml');
    const checkDoc = parseYaml(await fs.readFile(checkPath, 'utf8')) as Record<string, unknown>;
    checkDoc.prompt_markdown = options.mutateStepCheckPrompt;
    await fs.writeFile(checkPath, stringifyYaml(checkDoc), 'utf8');
  }

  const baseManifest = parseYaml(
    await fs.readFile(path.join(DEMO_F_FIXTURE_DIR, 'release-manifest.yaml'), 'utf8')
  ) as {
    version_label: string;
    corpus_version?: string;
    lessons: string[];
    widget_assets: string[];
  };
  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: `${baseManifest.version_label}-${options?.versionSuffix ?? 'v1'}`,
      pinecone_namespace: 'ns-demof-runtime-widgets',
      corpus_version: baseManifest.corpus_version ?? '2026-12-27',
      syllabus: 'syllabus.yaml',
      lessons: baseManifest.lessons,
      widget_assets: baseManifest.widget_assets,
      topic_tests: [],
      mock_exams: [],
      approvals: 'approvals.yaml',
    }),
    'utf8'
  );
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({
      schema_version: 1,
      approvals: loaded.lessons.map((bundle) => ({
        target_type: 'lesson',
        target_id: bundle.lesson.lesson_id,
        content_sha256: computeLessonBundleSha256(
          bundle.lesson as unknown as Record<string, unknown>,
          bundle.assets.map((a) => a.asset)
        ),
        approved_by: 'test-210@introspect.test',
        approved_at: '2026-12-29T00:00:00Z',
        adjudications: [],
      })),
    }),
    'utf8'
  );

  return {
    dir,
    lessons: loaded.lessons,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

describe('Ticket #210: resolveTaskStatementDomainLookupForLesson unit behavior', () => {
  it('returns undefined without querying Postgres for Architect Foundations (ccar-f) Lessons', async () => {
    const query = vi.fn();
    const result = await resolveTaskStatementDomainLookupForLesson({
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: 'rel_ccar_f_1',
      pool: { query },
    });
    expect(result).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  it('queries release task_statements in Postgres for non-ccar-f Lessons without a registered contract', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        { task_statement_id: 'ccdvf-ts-1', domain_id: 'ccdvf-d1' },
        { task_statement_id: 'ccdvf-ts-2', domain_id: 'ccdvf-d2' },
      ],
    });
    const result = await resolveTaskStatementDomainLookupForLesson({
      lessonId: 'ccdvf-core-lesson-1',
      pinnedContentReleaseId: 'rel_ccdv_f_1',
      pool: { query },
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(result).toBeInstanceOf(Map);
    expect((result as Map<string, string>).get('ccdvf-ts-1')).toBe('ccdvf-d1');
    expect((result as Map<string, string>).get('ccdvf-ts-2')).toBe('ccdvf-d2');
  });

  it('falls back to the registered demo-f contract when release task_statements is empty', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const result = await resolveTaskStatementDomainLookupForLesson({
      lessonId: 'demof-core-requests-lesson-1',
      pinnedContentReleaseId: 'rel_demo_f_empty',
      pool: { query },
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(result).toBeInstanceOf(Map);
    expect((result as Map<string, string>).get('demof-ts-1')).toBe('demof-d1');
    expect((result as Map<string, string>).get('demof-ts-8')).toBe('demof-d8');
  });
});

function getConceptCheckRootComponent(
  createSurfaceMessage: Record<string, unknown> | undefined
): { examDomain?: string; taskStatement?: string } | undefined {
  const createSurface = createSurfaceMessage?.createSurface as
    | { components?: Array<{ examDomain?: string; taskStatement?: string }> }
    | undefined;
  return createSurface?.components?.[0];
}

describe('Ticket #210: runtime compileAuthoredWidgetAsset callers on demo-f (Steps, Quiz, Retake, Migration)', () => {
  let db: IsolatedTestDatabase;
  let prevDatabaseUrl: string | undefined;
  let prevDatabaseUrlUnpooled: string | undefined;
  let v1Fixture: { dir: string; lessons: LoadedLessonBundle[]; cleanup: () => Promise<void> };
  const releaseV1 = 'rel-demof-runtime-v1';
  const releaseV2 = 'rel-demof-runtime-v2';
  const namespace = 'ns-demof-runtime-widgets';

  beforeAll(async () => {
    prevDatabaseUrl = process.env.DATABASE_URL;
    prevDatabaseUrlUnpooled = process.env.DATABASE_URL_UNPOOLED;
    db = await createIsolatedTestDatabase('t210_demof_runtime');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });

    setPineconeAdapter(
      createInMemoryPineconeAdapter([
        {
          id: 'exam-guide/demo-f-v1.0#overview#000',
          score: 0.99,
          chunkText: 'Demo-F Messages API guide overview chunk.',
          headingPath: 'Demo-F Guide > Overview',
          sectionKey: 'exam-guide/demo-f-v1.0#overview',
          docSlug: 'exam-guide/demo-f-v1.0',
          sourcePortal: 'platform.claude.com',
          examDomains: ['demof-d1'],
          taskStatements: ['demof-ts-1'],
          productArea: 'messages_api',
          scopeStatus: 'in_scope',
          symbols: [],
          docTitle: 'Demo-F Exam Guide',
          citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/overview',
          docVersion: '2026-12-27',
          chunkIndex: 0,
          chunkCount: 1,
        },
        {
          id: 'platform/streaming#overview#000',
          score: 0.98,
          chunkText: 'Messages API streaming event sequence chunk.',
          headingPath: 'Platform > Streaming',
          sectionKey: 'platform/streaming#overview',
          docSlug: 'platform/streaming',
          sourcePortal: 'platform.claude.com',
          examDomains: ['demof-d1'],
          taskStatements: ['demof-ts-1'],
          productArea: 'messages_api',
          scopeStatus: 'in_scope',
          symbols: [],
          docTitle: 'Streaming Messages',
          citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/streaming',
          docVersion: '2026-12-27',
          chunkIndex: 0,
          chunkCount: 1,
        },
      ])
    );

    v1Fixture = await buildPublishableDemoFDir({ versionSuffix: 'v1' });
    await publishRelease({
      dir: v1Fixture.dir,
      exam: 'demo-f',
      releaseId: releaseV1,
      namespace,
      releaseProfile: 'fixture_slice',
      stepSources: buildFixtureStepSourcesForLessons('demo-f', v1Fixture.lessons),
      actor: 'test-210',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      exam: 'demo-f',
      releaseId: releaseV1,
      namespace,
      releaseProfile: 'fixture_slice',
      actor: 'test-210',
      databaseUrl: db.connectionString,
    });
  }, 60_000);

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevDatabaseUrl;
    process.env.DATABASE_URL_UNPOOLED = prevDatabaseUrlUnpooled;
    if (v1Fixture) await v1Fixture.cleanup();
    await db.drop();
  }, 30_000);

  it('compiles demof-ts-* Step concept_check, all 3 Lesson Quiz concept_checks, and quiz retakes with zero widgetErrors', async () => {
    const pool = await getDbPool();
    const learnerRes = await dbQuery<{ id: string }>(
      `INSERT INTO learners (workos_user_id, email, can_open_hidden_courses)
       VALUES ('wos_t210_demof_runtime_1', 't210-demof-1@example.com', TRUE)
       RETURNING id`
    );
    const learnerId = learnerRes.rows[0].id;
    const viewer = { id: learnerId, canOpenHiddenCourses: true };
    const addressExam = await requireExam(viewer, { exam: 'demo-f' }, pool);
    expect(addressExam).not.toBeNull();
    const visibleExams = await openExams(viewer, pool);

    // Step 1
    const started = await startOrResumeLessonSession({
      learnerId,
      lessonId: 'demof-core-requests-lesson-1',
      addressExam: addressExam!,
      openExams: visibleExams,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('Failed to start demo-f Lesson session');
    expect(started.context.widgetErrors).toEqual([]);
    const sessionId = started.context.session.id;

    // Advance through Steps 2, 3 (demof_request_shape_check concept_check!), and 4
    let latestSurfaces = started.context.surfaces;
    for (let stepNum = 2; stepNum <= 4; stepNum += 1) {
      const next = await applyLessonProgressActionForLearner({
        sessionId,
        learnerId,
        mutation: { action: 'advance_beat' },
        addressExam: addressExam!,
        openExams: visibleExams,
      });
      expect(next.ok).toBe(true);
      if (!next.ok) throw new Error(`Failed to advance to Step ${stepNum}`);
      expect(next.widgetErrors, `Step ${stepNum} widgetErrors`).toEqual([]);
      latestSurfaces = next.surfaces ?? latestSurfaces;
    }

    const stepCheckSurface = latestSurfaces.find(
      (s) => s.surfaceId === makeInlineSurfaceId('demof_request_shape_check')
    );
    expect(stepCheckSurface, 'Expected demof_request_shape_check surface to open').toBeDefined();
    const stepCheckRoot = getConceptCheckRootComponent(stepCheckSurface?.createSurfaceMessage);
    expect(stepCheckRoot?.examDomain).toBe('demof-d1');
    expect(stepCheckRoot?.taskStatement).toBe('demof-ts-1');

    // Start Lesson Quiz -> exercises ensureQuizSurfacesOpened
    const quizStart = await applyLessonProgressActionForLearner({
      sessionId,
      learnerId,
      mutation: { action: 'start_quiz' },
      addressExam: addressExam!,
      openExams: visibleExams,
    });
    expect(quizStart.ok).toBe(true);
    if (!quizStart.ok) throw new Error('Failed to start demo-f quiz');
    expect(quizStart.widgetErrors).toEqual([]);

    const quizAssetIds = [
      'demof_quiz_request_blocks',
      'demof_quiz_stop_rules',
      'demof_quiz_stream_events',
    ] as const;
    for (const assetId of quizAssetIds) {
      const surface = (quizStart.surfaces ?? []).find(
        (s) => s.surfaceId === makeInlineSurfaceId(assetId)
      );
      expect(surface, `Expected quiz surface for ${assetId}`).toBeDefined();
      const quizRoot = getConceptCheckRootComponent(surface?.createSurfaceMessage);
      expect(quizRoot?.examDomain).toBe('demof-d1');
      expect(quizRoot?.taskStatement).toBe('demof-ts-1');
    }

    // Direct compileQuizSurfacesForRetake check
    const retakeCompile = await compileQuizSurfacesForRetake({
      sessionId,
      lessonId: 'demof-core-requests-lesson-1',
      pinnedContentReleaseId: releaseV1,
      quizAssetIds,
      citations: started.context.citations,
      lessonTaskStatementIds: ['demof-ts-1'],
      pool,
    });
    expect(retakeCompile.aborted).toBe(false);
    expect(retakeCompile.widgetErrors).toEqual([]);
    expect(retakeCompile.compiledItems).toHaveLength(3);
    for (const item of retakeCompile.compiledItems) {
      const retakeRoot = getConceptCheckRootComponent(item.compiled.createSurfaceMessage);
      expect(retakeRoot?.examDomain).toBe('demof-d1');
      expect(retakeRoot?.taskStatement).toBe('demof-ts-1');
    }

    // Full retake_quiz mutation path
    const retakeAction = await applyLessonProgressActionForLearner({
      sessionId,
      learnerId,
      mutation: { action: 'retake_quiz' },
      addressExam: addressExam!,
      openExams: visibleExams,
    });
    expect(retakeAction.ok).toBe(true);
    if (!retakeAction.ok) throw new Error('Failed to retake demo-f quiz');
    expect(retakeAction.widgetErrors).toEqual([]);
    for (const assetId of quizAssetIds) {
      const surface = (retakeAction.surfaces ?? []).find(
        (s) => s.surfaceId === makeInlineSurfaceId(assetId)
      );
      const retakeActionRoot = getConceptCheckRootComponent(surface?.createSurfaceMessage);
      expect(retakeActionRoot?.examDomain).toBe('demof-d1');
      expect(retakeActionRoot?.taskStatement).toBe('demof-ts-1');
    }
  });

  it('migrates an unfinished demo-f Lesson session across a release update and rebuilds its concept_check cleanly', async () => {
    const pool = await getDbPool();
    const learnerRes = await dbQuery<{ id: string }>(
      `INSERT INTO learners (workos_user_id, email, can_open_hidden_courses)
       VALUES ('wos_t210_demof_runtime_migrate', 't210-demof-migrate@example.com', TRUE)
       RETURNING id`
    );
    const learnerId = learnerRes.rows[0].id;
    const viewer = { id: learnerId, canOpenHiddenCourses: true };
    const addressExamV1 = await requireExam(viewer, { exam: 'demo-f' }, pool);
    const visibleExamsV1 = await openExams(viewer, pool);

    const started = await startOrResumeLessonSession({
      learnerId,
      lessonId: 'demof-core-requests-lesson-1',
      addressExam: addressExamV1!,
      openExams: visibleExamsV1,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('Failed to start demo-f migration test session');

    // Step to Step 3 so `demof_request_shape_check` is persisted on releaseV1
    for (let i = 0; i < 2; i += 1) {
      const stepped = await applyLessonProgressActionForLearner({
        sessionId: started.context.session.id,
        learnerId,
        mutation: { action: 'advance_beat' },
        addressExam: addressExamV1!,
        openExams: visibleExamsV1,
      });
      expect(stepped.ok).toBe(true);
    }

    const updatedPrompt =
      'Updated v2 prompt: which top-level JSON layout sends policy rules and max_tokens cleanly?';
    const v2Fixture = await buildPublishableDemoFDir({
      versionSuffix: 'v2',
      mutateStepCheckPrompt: updatedPrompt,
    });
    try {
      await publishRelease({
        dir: v2Fixture.dir,
        exam: 'demo-f',
        releaseId: releaseV2,
        namespace,
        releaseProfile: 'fixture_slice',
        stepSources: buildFixtureStepSourcesForLessons('demo-f', v2Fixture.lessons),
        actor: 'test-210',
        databaseUrl: db.connectionString,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: releaseV2,
        namespace,
        releaseProfile: 'fixture_slice',
        actor: 'test-210',
        databaseUrl: db.connectionString,
      });

      const addressExamV2 = await requireExam(viewer, { exam: 'demo-f' }, pool);
      const visibleExamsV2 = await openExams(viewer, pool);
      expect(addressExamV2?.releaseId).toBe(releaseV2);

      // Resuming the unfinished session exercises migrateAndLoadUnfinishedLessonContext
      const resumed = await startOrResumeLessonSession({
        learnerId,
        lessonId: 'demof-core-requests-lesson-1',
        addressExam: addressExamV2!,
        openExams: visibleExamsV2,
      });
      expect(resumed.ok).toBe(true);
      if (!resumed.ok) throw new Error('Failed to migrate unfinished demo-f session');
      expect(resumed.context.session.pinnedContentReleaseId).toBe(releaseV2);
      expect(resumed.context.widgetErrors).toEqual([]);

      const migratedCheck = resumed.context.surfaces.find(
        (s) => s.surfaceId === makeInlineSurfaceId('demof_request_shape_check')
      );
      expect(migratedCheck).toBeDefined();
      const migratedRoot = getConceptCheckRootComponent(migratedCheck?.createSurfaceMessage);
      expect(migratedRoot?.examDomain).toBe('demof-d1');
      expect(migratedRoot?.taskStatement).toBe('demof-ts-1');
      expect(JSON.stringify(migratedCheck?.createSurfaceMessage)).toContain(updatedPrompt);
    } finally {
      await v2Fixture.cleanup();
    }
  });
});
