import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import {
  runDraftPrQaOnLoadedRelease,
  validateContentRelease,
} from '@/lib/content/qa/validator';
import { publishRelease } from '@/lib/content/release-cli';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

async function buildValidV2SubsetBundle(
  lessonFile = 'lessons/domain-1/topic-1-1-lesson-1.yaml'
): Promise<{
  dir: string;
  lessonRelPath: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t73-gates-'));
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(dir, 'topic-tests'), { recursive: true });
  await fs.mkdir(path.join(dir, 'mock-exams', 'mock-1-fixture', 'scenarios'), { recursive: true });

  // Reuse full syllabus (subset scope) + real v2 Lesson and its assets
  const fullSyllabus = parseYaml(
    await fs.readFile(path.join(CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as Record<string, unknown>;
  fullSyllabus.syllabus_scope = 'subset';
  await fs.writeFile(path.join(dir, 'syllabus.yaml'), stringifyYaml(fullSyllabus), 'utf8');

  const lessonRaw = parseYaml(
    await fs.readFile(path.join(CONTENT_DIR, lessonFile), 'utf8')
  ) as Record<string, unknown>;
  // Single-lesson subset fixture omits topic-1-1-lesson-2 (which owns the agentic_loop simulator).
  if (Array.isArray(lessonRaw.teaching_beats)) {
    for (const beat of lessonRaw.teaching_beats as Array<Record<string, unknown>>) {
      delete beat.another_way_simulators;
    }
  }
  const lessonRelPath = `lessons/${path.basename(lessonFile)}`;
  await fs.writeFile(path.join(dir, lessonRelPath), stringifyYaml(lessonRaw), 'utf8');

  const allAssetIds = [
    ...((lessonRaw.widget_asset_ids as string[]) ?? []),
    ...((lessonRaw.quiz_asset_ids as string[]) ?? []),
  ];
  const uniqueAssetIds = [...new Set(allAssetIds)];
  const assetDocs: Record<string, unknown>[] = [];
  const assetRelPaths: string[] = [];
  const domainDir = path.basename(path.dirname(lessonFile));

  for (const aid of uniqueAssetIds) {
    const src = path.join(CONTENT_DIR, 'assets', domainDir, `${aid}.yaml`);
    const raw = await fs.readFile(src, 'utf8');
    const rel = `assets/${aid}.yaml`;
    await fs.writeFile(path.join(dir, rel), raw, 'utf8');
    assetRelPaths.push(rel);
    assetDocs.push(parseYaml(raw) as Record<string, unknown>);
  }

  // Copy milestone-1 topic-test + mock-exam + item approvals so publishRelease fixture_slice works
  await fs.cp(
    path.join(MILESTONE_1_DIR, 'topic-tests/tt-1-3-end.yaml'),
    path.join(dir, 'topic-tests/tt-1-3-end.yaml')
  );
  await fs.cp(
    path.join(MILESTONE_1_DIR, 'mock-exams/mock-1-fixture'),
    path.join(dir, 'mock-exams/mock-1-fixture'),
    { recursive: true }
  );

  const m1Approvals = parseYaml(
    await fs.readFile(path.join(MILESTONE_1_DIR, 'approvals.yaml'), 'utf8')
  ) as { schema_version: 1; approvals: Array<Record<string, unknown>> };
  const parsedLesson = LessonSchema.parse(lessonRaw);
  const parsedAssets = assetDocs.map((doc) => WidgetAssetSchema.parse(doc));
  const lessonHash = computeLessonBundleSha256(
    parsedLesson as Record<string, unknown>,
    parsedAssets
  );
  const approvals = {
    schema_version: 1,
    approvals: [
      {
        target_type: 'lesson',
        target_id: String(lessonRaw.lesson_id),
        content_sha256: lessonHash,
        approved_by: 'reviewer@introspect.test',
        approved_at: '2026-12-25T00:00:00Z',
        adjudications: [],
      },
      ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
    ],
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');

  const manifest = {
    schema_version: 1,
    version_label: 't73-gate-test-v1',
    pinecone_namespace: 'ns-t73-gate-test',
    corpus_version: '2026-12-25',
    syllabus: 'syllabus.yaml',
    lessons: [lessonRelPath],
    widget_assets: assetRelPaths,
    topic_tests: ['topic-tests/tt-1-3-end.yaml'],
    mock_exams: ['mock-exams/mock-1-fixture/manifest.yaml'],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');

  return {
    dir,
    lessonRelPath,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

async function refreshLessonApproval(dir: string, lessonRelPath: string): Promise<void> {
  const lesson = parseYaml(
    await fs.readFile(path.join(dir, lessonRelPath), 'utf8')
  ) as Record<string, unknown>;
  const manifest = parseYaml(
    await fs.readFile(path.join(dir, 'release-manifest.yaml'), 'utf8')
  ) as { widget_assets: string[] };
  const assetDocs: Record<string, unknown>[] = [];
  const referenced = new Set<string>([
    ...((lesson.widget_asset_ids as string[]) ?? []),
    ...((lesson.quiz_asset_ids as string[]) ?? []),
  ]);
  for (const rel of manifest.widget_assets) {
    const doc = parseYaml(await fs.readFile(path.join(dir, rel), 'utf8')) as Record<
      string,
      unknown
    >;
    if (referenced.has(String(doc.asset_id))) {
      assetDocs.push(doc);
    }
  }
  const parsedLesson = LessonSchema.safeParse(lesson);
  const parsedAssets = assetDocs.map((doc) => {
    const res = WidgetAssetSchema.safeParse(doc);
    return (res.success ? res.data : doc) as { asset_id: string } & Record<string, unknown>;
  });
  const newHash = computeLessonBundleSha256(
    parsedLesson.success ? (parsedLesson.data as Record<string, unknown>) : lesson,
    parsedAssets
  );
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const ledger = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    schema_version: 1;
    approvals: Array<Record<string, unknown>>;
  };
  for (const entry of ledger.approvals) {
    if (entry.target_type === 'lesson' && entry.target_id === lesson.lesson_id) {
      entry.content_sha256 = newHash;
    }
  }
  await fs.writeFile(approvalsPath, stringifyYaml(ledger), 'utf8');
}

describe('Ticket #73 — Strict v2 publishing & schema gates', () => {
  let db: IsolatedTestDatabase;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t73_gates');
    await runMigrations({ connectionString: db.connectionString });
  });

  afterAll(async () => {
    await db.drop();
  });

  it('passes validation and publishRelease when every step has learner text, 1 widget, and Lesson has 3 quiz questions', async () => {
    const bundle = await buildValidV2SubsetBundle();
    try {
      const report = await validateContentRelease({ publicDir: bundle.dir });
      expect(report.ok, JSON.stringify(report.blockers)).toBe(true);
      expect(report.blockers).toEqual([]);

      const published = await publishRelease({
        dir: bundle.dir,
        releaseId: 'rel-t73-valid-v1',
        namespace: 'ns-t73-gate-test',
        releaseProfile: 'fixture_slice',
        databaseUrl: db.connectionString,
      });
      expect(published.ok).toBe(true);
      expect(published.counts.lessons).toBe(1);
    } finally {
      await bundle.cleanup();
    }
  });

  it('fails validation AND publishRelease when any step has no learner text', async () => {
    const bundle = await buildValidV2SubsetBundle();
    try {
      const lessonPath = path.join(bundle.dir, bundle.lessonRelPath);
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
        teaching_beats: Array<Record<string, unknown>>;
      };
      delete lesson.teaching_beats[1].learner;
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');
      await refreshLessonApproval(bundle.dir, bundle.lessonRelPath);

      const report = await validateContentRelease({ publicDir: bundle.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => /learner/i.test(`${b.code} ${b.message}`))
      ).toBe(true);

      await expect(
        publishRelease({
          dir: bundle.dir,
          releaseId: 'rel-t73-no-learner',
          namespace: 'ns-t73-gate-test',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/learner/i);
    } finally {
      await bundle.cleanup();
    }
  });

  it('fails validation AND publishRelease when a Lesson is missing quiz_asset_ids or does not have exactly 3 quiz questions', async () => {
    // Case A: missing quiz_asset_ids completely
    const missingQuiz = await buildValidV2SubsetBundle();
    try {
      const lessonPath = path.join(missingQuiz.dir, missingQuiz.lessonRelPath);
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as Record<string, unknown>;
      const removedQuizIds = new Set((lesson.quiz_asset_ids as string[]) ?? []);
      delete lesson.quiz_asset_ids;
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');

      // Also drop the unreferenced quiz assets from manifest so we isolate the missing-quiz check
      const manifestPath = path.join(missingQuiz.dir, 'release-manifest.yaml');
      const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
        widget_assets: string[];
      };
      manifest.widget_assets = manifest.widget_assets.filter(
        (rel) => !removedQuizIds.has(path.basename(rel, '.yaml'))
      );
      await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');
      await refreshLessonApproval(missingQuiz.dir, missingQuiz.lessonRelPath);

      const report = await validateContentRelease({ publicDir: missingQuiz.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => /quiz_asset_ids|quiz/i.test(`${b.code} ${b.message}`))
      ).toBe(true);

      await expect(
        publishRelease({
          dir: missingQuiz.dir,
          releaseId: 'rel-t73-no-quiz',
          namespace: 'ns-t73-gate-test',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/quiz/i);
    } finally {
      await missingQuiz.cleanup();
    }

    // Case B: only 2 quiz questions instead of 3
    const twoQuiz = await buildValidV2SubsetBundle();
    try {
      const lessonPath = path.join(twoQuiz.dir, twoQuiz.lessonRelPath);
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as Record<string, unknown>;
      const quizIds = (lesson.quiz_asset_ids as string[]) ?? [];
      const droppedId = quizIds[2];
      lesson.quiz_asset_ids = quizIds.slice(0, 2);
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');

      const manifestPath = path.join(twoQuiz.dir, 'release-manifest.yaml');
      const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
        widget_assets: string[];
      };
      manifest.widget_assets = manifest.widget_assets.filter(
        (rel) => path.basename(rel, '.yaml') !== droppedId
      );
      await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');
      await refreshLessonApproval(twoQuiz.dir, twoQuiz.lessonRelPath);

      const report = await validateContentRelease({ publicDir: twoQuiz.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => /quiz_asset_ids|quiz/i.test(`${b.code} ${b.message}`))
      ).toBe(true);

      await expect(
        publishRelease({
          dir: twoQuiz.dir,
          releaseId: 'rel-t73-two-quiz',
          namespace: 'ns-t73-gate-test',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/quiz/i);
    } finally {
      await twoQuiz.cleanup();
    }
  });

  it('fails validation AND publishRelease when a step has 0 widgets, 2 widgets, or repeats a Concept Check across steps', async () => {
    // Case A: 0 widgets on a step
    const zeroWidgets = await buildValidV2SubsetBundle();
    try {
      const lessonPath = path.join(zeroWidgets.dir, zeroWidgets.lessonRelPath);
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
        teaching_beats: Array<{ asset_ids: string[] }>;
      };
      lesson.teaching_beats[0].asset_ids = [];
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');
      await refreshLessonApproval(zeroWidgets.dir, zeroWidgets.lessonRelPath);

      const report = await validateContentRelease({ publicDir: zeroWidgets.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => /asset_ids|widget/i.test(`${b.code} ${b.message}`))
      ).toBe(true);

      await expect(
        publishRelease({
          dir: zeroWidgets.dir,
          releaseId: 'rel-t73-zero-widgets',
          namespace: 'ns-t73-gate-test',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/asset_ids|widget/i);
    } finally {
      await zeroWidgets.cleanup();
    }

    // Case B: 2 widgets on a step
    const twoWidgets = await buildValidV2SubsetBundle();
    try {
      const lessonPath = path.join(twoWidgets.dir, twoWidgets.lessonRelPath);
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
        widget_asset_ids: string[];
        teaching_beats: Array<{ asset_ids: string[] }>;
      };
      lesson.teaching_beats[0].asset_ids = [
        lesson.widget_asset_ids[0],
        lesson.widget_asset_ids[1],
      ];
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');
      await refreshLessonApproval(twoWidgets.dir, twoWidgets.lessonRelPath);

      const report = await validateContentRelease({ publicDir: twoWidgets.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => /asset_ids|widget/i.test(`${b.code} ${b.message}`))
      ).toBe(true);

      await expect(
        publishRelease({
          dir: twoWidgets.dir,
          releaseId: 'rel-t73-two-widgets',
          namespace: 'ns-t73-gate-test',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/asset_ids|widget/i);
    } finally {
      await twoWidgets.cleanup();
    }

    // Case C: Concept Check repeated across 2 steps of the same Lesson
    const repeatedCheck = await buildValidV2SubsetBundle(
      'lessons/domain-1/topic-1-1-lesson-2.yaml'
    );
    try {
      const lessonPath = path.join(repeatedCheck.dir, repeatedCheck.lessonRelPath);
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
        teaching_beats: Array<{ asset_ids: string[] }>;
      };
      // Beat 2 (idx 1) uses asset_d1_t1_l2_recovery_check (a concept_check); repeat it on Beat 3 (idx 2)
      const checkAssetId = lesson.teaching_beats[1].asset_ids[0];
      expect(checkAssetId).toBe('asset_d1_t1_l2_recovery_check');
      lesson.teaching_beats[2].asset_ids = [checkAssetId];
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');
      await refreshLessonApproval(repeatedCheck.dir, repeatedCheck.lessonRelPath);

      const report = await validateContentRelease({ publicDir: repeatedCheck.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) =>
          /concept_check|concept check|repeated|one step/i.test(`${b.code} ${b.message}`)
        )
      ).toBe(true);

      await expect(
        publishRelease({
          dir: repeatedCheck.dir,
          releaseId: 'rel-t73-repeated-check',
          namespace: 'ns-t73-gate-test',
          releaseProfile: 'fixture_slice',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/concept_check|concept check|repeated|one step/i);
    } finally {
      await repeatedCheck.cleanup();
    }
  });

  it('enforces defense-in-depth in runDraftPrQaOnLoadedRelease even when a LoadedContentRelease bypasses YAML schema parsing', async () => {
    const bundle = await buildValidV2SubsetBundle();
    try {
      const loaded = await loadContentRelease({
        dir: bundle.dir,
        requireApprovals: false,
      });

      // Mutate in-memory LoadedContentRelease to simulate an unvalidated DB-reconstructed release
      const mutated = structuredClone(loaded);
      (mutated.lessons[0].lesson.teaching_beats[0] as unknown as Record<string, unknown>).learner =
        undefined;
      (mutated.lessons[0].lesson as unknown as Record<string, unknown>).quiz_asset_ids = undefined;
      mutated.lessons[0].lesson.teaching_beats[1].asset_ids = [];

      const report = runDraftPrQaOnLoadedRelease(mutated);
      expect(report.ok).toBe(false);
      expect(report.blockers.some((b) => b.code === 'MISSING_LEARNER_TEXT')).toBe(true);
      expect(report.blockers.some((b) => b.code === 'INVALID_LESSON_QUIZ')).toBe(true);
      expect(report.blockers.some((b) => b.code === 'INVALID_STEP_WIDGET_COUNT')).toBe(true);
    } finally {
      await bundle.cleanup();
    }
  });
});
