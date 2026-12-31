import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import {
  activateRelease,
  publishRelease,
} from '@/lib/content/release-cli';
import { loadPersistedReleaseForGates } from '@/lib/content/qa/release-gates';
import { loadContentRelease } from '@/lib/content/loader';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { DISTRACTOR_FLAW_TYPES } from '@/lib/content/schemas';
import {
  SecretLeakageError,
  assertNoSecretFields,
  getActiveReleasePair,
  getCourseOutline,
  getPublicAssessmentForm,
  getPublicLesson,
} from '@/lib/content/projections';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const DEMO_F_FIXTURE_DIR = path.resolve(process.cwd(), 'content/fixtures/demo-f');

const FORBIDDEN_JSON_KEYS = [
  'item_keys',
  'answer_key',
  'answerKey',
  'correct_option_id',
  'correctOptionId',
  'correct_option_ids',
  'correctOptionIds',
  'per_option_rationales',
  'perOptionRationales',
  'per_option_rationales_json',
  'rationale',
  'rationales',
  'explanation_summary',
  'explanationSummary',
  'distractor_flaw_type',
  'distractorFlawType',
  'flaw_type',
  'flawType',
  'grading_source_refs',
  'gradingSourceRefs',
  'grading_source_refs_json',
  'server_only',
  'serverOnly',
  'server_secrets',
  'serverSecrets',
] as const;

function assertSerializedDtoHasNoForbiddenKeys(dto: unknown): void {
  const json = JSON.stringify(dto);
  for (const key of FORBIDDEN_JSON_KEYS) {
    expect(json, `public DTO leaked forbidden key "${key}"`).not.toContain(`"${key}"`);
  }
}

describe('Explicit public read projections & secret-leakage defense-in-depth (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let v2TmpDir: string;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t26_proj');
    await runMigrations({ connectionString: db.connectionString });
    pool = new Pool({ connectionString: db.connectionString });

    // Prepare v2 fixture copy with updated lesson title for pinned-release read proof
    v2TmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t26-proj-v2-'));
    await fs.cp(MILESTONE_1_DIR, v2TmpDir, { recursive: true });
    const manifestPath = path.join(v2TmpDir, 'release-manifest.yaml');
    const rawManifest = await fs.readFile(manifestPath, 'utf8');
    await fs.writeFile(
      manifestPath,
      rawManifest.replace('milestone-1-fixture-v1', 'milestone-1-fixture-v2'),
      'utf8'
    );
    const lessonPath = path.join(v2TmpDir, 'lessons/topic-1-3-lesson-3.yaml');
    const rawLesson = await fs.readFile(lessonPath, 'utf8');
    await fs.writeFile(
      lessonPath,
      rawLesson.replace('Hooks & Escalation"', 'Hooks & Escalation (Pinned V2)"'),
      'utf8'
    );
    const loadedV2 = await loadContentRelease({ dir: v2TmpDir, requireApprovals: false });
    const newLessonHash = computeLessonBundleSha256(
      loadedV2.lessons[0].lesson as Record<string, unknown>,
      loadedV2.lessons[0].assets.map((a) => a.asset)
    );
    const oldHash = loadedV2.approvals.find(
      (a) => a.target_type === 'lesson' && a.target_id === 'topic-1-3-lesson-3'
    )!.content_sha256;
    const approvalsPath = path.join(v2TmpDir, 'approvals.yaml');
    const rawApprovals = await fs.readFile(approvalsPath, 'utf8');
    await fs.writeFile(approvalsPath, rawApprovals.replace(oldHash, newLessonHash), 'utf8');
  });

  afterAll(async () => {
    await pool.end();
    await fs.rm(v2TmpDir, { recursive: true, force: true });
    await db.drop();
  });

  it('returns null before any release is activated, then serves active and pinned release projections cleanly', async () => {
    expect(await getActiveReleasePair(pool)).toBeNull();
    expect(await getCourseOutline(pool)).toBeNull();

    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-proj-v1',
      namespace: 'ns-proj-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-proj-v1',
      namespace: 'ns-proj-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const active1 = await getActiveReleasePair(pool);
    expect(active1).not.toBeNull();
    expect(active1?.contentReleaseId).toBe('rel-proj-v1');
    expect(active1?.pineconeNamespace).toBe('ns-proj-v1');
    expect(active1?.versionLabel).toBe('milestone-1-fixture-v1');

    const outline1 = await getCourseOutline(pool);
    expect(outline1).not.toBeNull();
    expect(outline1?.contentReleaseId).toBe('rel-proj-v1');
    expect(outline1?.course.courseId).toBe('ccar-f-v1.2');
    expect(outline1?.course.outOfScopeRules.length).toBeGreaterThanOrEqual(4);
    expect(outline1?.examDomains).toHaveLength(1);
    expect(outline1?.examDomains[0].domainId).toBe('d1');
    expect(outline1?.examDomains[0].taskStatements.map((ts) => ts.taskStatementId)).toEqual([
      '1.4',
      '1.5',
    ]);
    expect(outline1?.examDomains[0].topics).toHaveLength(1);
    expect(outline1?.examDomains[0].topics[0].lessons[0].lessonId).toBe('topic-1-3-lesson-3');
    expect(outline1?.examDomains[0].topics[0].topicTests[0]).toMatchObject({
      formId: 'tt-1-3-end',
      formRole: 'end_of_topic',
      itemCount: 6,
    });
    expect(outline1?.mockExams).toHaveLength(1);
    expect(outline1?.mockExams[0]).toMatchObject({
      formId: 'mock-1-fixture',
      timeLimitSeconds: 7200,
      scenarioCount: 1,
      itemCount: 4,
    });
    assertSerializedDtoHasNoForbiddenKeys(outline1);

    // Publish and activate v2, then prove pinned v1 read still returns v1 while default returns v2
    await publishRelease({
      dir: v2TmpDir,
      releaseId: 'rel-proj-v2',
      namespace: 'ns-proj-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-proj-v2',
      namespace: 'ns-proj-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const activeLesson = await getPublicLesson(pool, 'topic-1-3-lesson-3');
    const pinnedV1Lesson = await getPublicLesson(pool, 'topic-1-3-lesson-3', 'rel-proj-v1');
    expect(activeLesson?.contentReleaseId).toBe('rel-proj-v2');
    expect(activeLesson?.title).toContain('(Pinned V2)');
    expect(pinnedV1Lesson?.contentReleaseId).toBe('rel-proj-v1');
    expect(pinnedV1Lesson?.title).not.toContain('(Pinned V2)');
  });

  it('returns Lesson blueprint, official source refs, and widget assets while strictly stripping ConceptCheck keys and rationales', async () => {
    const lesson = await getPublicLesson(pool, 'topic-1-3-lesson-3', 'rel-proj-v1');
    expect(lesson).not.toBeNull();
    expect(lesson?.lessonId).toBe('topic-1-3-lesson-3');
    expect(lesson?.isLab).toBe(true);
    expect(lesson?.sourceRefs.length).toBeGreaterThanOrEqual(10);
    expect(lesson?.widgetAssets).toHaveLength(5);

    const simAsset = lesson?.widgetAssets.find((a) => a.assetId === 'asset_ex1_hook_lifecycle_sim');
    expect(simAsset?.widgetKind).toBe('simulation_lab');
    expect(simAsset?.sourceRefs.length).toBeGreaterThanOrEqual(1);

    const checkAsset = lesson?.widgetAssets.find(
      (a) => a.assetId === 'asset_ex1_hooks_concept_check'
    );
    expect(checkAsset?.widgetKind).toBe('concept_check');
    expect(Array.isArray(checkAsset?.asset.options)).toBe(true);
    expect((checkAsset?.asset.options as unknown[]).length).toBe(4);
    expect(checkAsset?.asset.server_only).toBeUndefined();

    assertSerializedDtoHasNoForbiddenKeys(lesson);

    // Ensure literal ConceptCheck secret rationale text never appears in public payload
    const serialized = JSON.stringify(lesson);
    expect(serialized).not.toContain('PreToolUse executes before process_refund runs');
    expect(serialized).not.toContain('Financial and compliance blocks must run in PreToolUse');
  });

  it('returns public Topic Test and Mock Exam projections while strictly omitting item_keys, correct_option_id, rationales, distractor flaw_types, and grading refs', async () => {
    const rawFixture = await loadContentRelease({ dir: MILESTONE_1_DIR });

    // 1. Topic Test public projection
    const topicTest = await getPublicAssessmentForm(pool, 'tt-1-3-end', 'rel-proj-v1');
    expect(topicTest).not.toBeNull();
    expect(topicTest?.formKind).toBe('topic_test');
    expect(topicTest?.topicId).toBe('topic-1-3');
    expect(topicTest?.timeLimitSeconds).toBeNull();
    expect(topicTest?.scenarios).toEqual([]);
    expect(topicTest?.items).toHaveLength(6);

    for (const item of topicTest!.items) {
      expect(item.slotId).toBeTruthy();
      expect(item.options).toHaveLength(4);
      for (const opt of item.options) {
        expect(Object.keys(opt).sort()).toEqual(['displayOrder', 'optionId', 'textMarkdown']);
      }
    }

    assertSerializedDtoHasNoForbiddenKeys(topicTest);
    const ttJson = JSON.stringify(topicTest);
    for (const flaw of DISTRACTOR_FLAW_TYPES) {
      expect(ttJson, `Topic Test projection leaked flaw_type "${flaw}"`).not.toContain(flaw);
    }
    for (const srcItem of rawFixture.topicTests[0].items) {
      expect(ttJson).not.toContain(srcItem.answer_key.explanation_summary.slice(0, 32));
      for (const rationale of Object.values(srcItem.answer_key.per_option_rationales)) {
        expect(ttJson).not.toContain(rationale.slice(0, 32));
      }
      for (const gref of srcItem.answer_key.grading_source_refs) {
        expect(ttJson).not.toContain(gref.ref_value);
      }
    }

    // 2. Mock Exam public projection
    const mockExam = await getPublicAssessmentForm(pool, 'mock-1-fixture', 'rel-proj-v1');
    expect(mockExam).not.toBeNull();
    expect(mockExam?.formKind).toBe('mock_exam');
    expect(mockExam?.topicId).toBeNull();
    expect(mockExam?.timeLimitSeconds).toBe(7200);
    expect(mockExam?.scenarios).toHaveLength(1);
    expect(mockExam?.scenarios[0].scenarioId).toBe('mock-1-fixture-s1');
    expect(mockExam?.scenarios[0].archetype).toBe('A1');
    expect(mockExam?.scenarios[0].artifacts).toHaveLength(1);
    expect(mockExam?.items).toHaveLength(4);
    expect(mockExam?.items.every((i) => i.scenarioId === 'mock-1-fixture-s1')).toBe(true);

    assertSerializedDtoHasNoForbiddenKeys(mockExam);
    const mockJson = JSON.stringify(mockExam);
    for (const flaw of DISTRACTOR_FLAW_TYPES) {
      expect(mockJson, `Mock Exam projection leaked flaw_type "${flaw}"`).not.toContain(flaw);
    }
    for (const srcItem of rawFixture.mockExams[0].scenarios![0].items) {
      expect(mockJson).not.toContain(srcItem.answer_key.explanation_summary.slice(0, 32));
      for (const rationale of Object.values(srcItem.answer_key.per_option_rationales)) {
        expect(mockJson).not.toContain(rationale.slice(0, 32));
      }
    }
  });

  it('defense-in-depth assertNoSecretFields catches any nested forbidden secret keys', () => {
    expect(() =>
      assertNoSecretFields({ items: [{ options: [{ optionId: 'opt_k7m2p9x4', textMarkdown: 'Ok' }] }] }, 'safe')
    ).not.toThrow();

    expect(() =>
      assertNoSecretFields({ items: [{ correctOptionId: 'opt_k7m2p9x4' }] }, 'leak1')
    ).toThrow(SecretLeakageError);

    expect(() =>
      assertNoSecretFields(
        { items: [{ options: [{ distractor_flaw_type: 'over_engineering' }] }] },
        'leak2'
      )
    ).toThrow(SecretLeakageError);

    expect(() =>
      assertNoSecretFields({ widgetAssets: [{ asset: { server_only: { x: 1 } } }] }, 'leak3')
    ).toThrow(SecretLeakageError);
  });

  it('never reads or populates the Pool immutable release cache when given a transactional PoolClient', async () => {
    const client = await pool.connect();
    try {
      const clientQuerySpy = vi.spyOn(client, 'query');
      // First query on PoolClient hits Postgres directly
      const first = await getPublicLesson(client, 'topic-1-3-lesson-3', 'rel-proj-v1');
      expect(first?.lessonId).toBe('topic-1-3-lesson-3');
      expect(clientQuerySpy).toHaveBeenCalledTimes(1);

      // Second query on PoolClient MUST still query Postgres directly (never cached by PoolClient)
      const second = await getPublicLesson(client, 'topic-1-3-lesson-3', 'rel-proj-v1');
      expect(second?.lessonId).toBe('topic-1-3-lesson-3');
      expect(clientQuerySpy).toHaveBeenCalledTimes(2);
    } finally {
      client.release();
    }
  });

  it('Issue #112: persists after_lesson_id, round-trips manifest_hash via loadPersistedReleaseForGates, and suggests mid-topic test before next lesson in getPublicLesson', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-112-proj-'));
    try {
      await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });
      const manifestPath = path.join(tmpDir, 'release-manifest.yaml');
      const rawManifest = await fs.readFile(manifestPath, 'utf8');
      await fs.writeFile(
        manifestPath,
        rawManifest.replace('milestone-1-fixture-v1', 'milestone-1-after-lesson-v1'),
        'utf8'
      );
      const ttPath = path.join(tmpDir, 'topic-tests/tt-1-3-end.yaml');
      const rawTt = await fs.readFile(ttPath, 'utf8');
      await fs.writeFile(
        ttPath,
        rawTt
          .replace('form_id: tt-1-3-end', 'form_id: tt-1-3-mid')
          .replace('stable_form_id: tt-1-3-end', 'stable_form_id: tt-1-3-mid')
          .replace('slug: tt-1-3-end', 'slug: tt-1-3-mid')
          .replace(
            'form_role: end_of_topic',
            'form_role: mid_topic\nafter_lesson_id: topic-1-3-lesson-3'
          ),
        'utf8'
      );

      const pub = await publishRelease({
        dir: tmpDir,
        releaseId: 'rel-112-after-lesson',
        namespace: 'ns-112-after-lesson',
        actor: 'test',
        databaseUrl: db.connectionString,
      });

      // Exact manifest_hash round-trip through Postgres (after_lesson_id preserved losslessly)
      const gateClient = await pool.connect();
      try {
        const persisted = await loadPersistedReleaseForGates(gateClient, 'rel-112-after-lesson');
        expect(persisted.loaded.topicTests[0].after_lesson_id).toBe('topic-1-3-lesson-3');
        expect(persisted.loaded.manifestHash).toBe(pub.manifestHash);
      } finally {
        gateClient.release();
      }

      // getCourseOutline and getPublicAssessmentForm expose afterLessonId
      const outline = await getCourseOutline(pool, 'rel-112-after-lesson');
      expect(outline?.examDomains[0].topics[0].topicTests[0]).toMatchObject({
        formId: 'tt-1-3-mid',
        formRole: 'mid_topic',
        afterLessonId: 'topic-1-3-lesson-3',
      });
      const form = await getPublicAssessmentForm(pool, 'tt-1-3-mid', 'rel-112-after-lesson');
      expect(form?.afterLessonId).toBe('topic-1-3-lesson-3');

      // Add a follow-up lesson (display_order 4) + end_of_topic test (display_order 2) in the same Topic
      // and verify getPublicLesson on Lesson 3 suggests tt-1-3-mid (Topic test 1 of 2) BEFORE Lesson 4!
      await pool.query(
        `INSERT INTO lessons (
           content_release_id, lesson_id, topic_id, title, slug,
           display_order, is_lab, blueprint_json, content_sha256
         )
         VALUES (
           'rel-112-after-lesson', 'topic-1-3-lesson-4', 'topic-1-3',
           'Follow-up lesson', 'topic-1-3-lesson-4', 4, false, '{}'::jsonb, $1
         )`,
        ['b'.repeat(64)]
      );
      await pool.query(
        `INSERT INTO assessment_forms (
           content_release_id, form_id, form_kind, stable_form_id, topic_id,
           after_lesson_id, title, slug, time_limit_seconds, display_order, form_role, description
         )
         VALUES (
           'rel-112-after-lesson', 'tt-1-3-end', 'topic_test', 'tt-1-3-end', 'topic-1-3',
           NULL, 'End-of-topic test', 'tt-1-3-end', NULL, 2, 'end_of_topic', ''
         )`
      );

      // Query via PoolClient to bypass immutable release cache populated above
      const client = await pool.connect();
      try {
        const lesson3 = await getPublicLesson(client, 'topic-1-3-lesson-3', 'rel-112-after-lesson');
        expect(lesson3?.nextStep).toMatchObject({
          kind: 'topic_test',
          formId: 'tt-1-3-mid',
          label: 'Take the topic test',
          href: '/topics/topic-1-3/tests/tt-1-3-mid',
        });
        expect(lesson3?.nextStep?.title).toContain('Topic test 1 of 2');

        const lesson4 = await getPublicLesson(client, 'topic-1-3-lesson-4', 'rel-112-after-lesson');
        expect(lesson4?.nextStep).toMatchObject({
          kind: 'topic_test',
          formId: 'tt-1-3-end',
          label: 'Take the topic test',
          href: '/topics/topic-1-3/tests/tt-1-3-end',
        });
        expect(lesson4?.nextStep?.title).toContain('Topic test 2 of 2');
      } finally {
        client.release();
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('Issue #221: returns public projection for multiple-response demof-tt-multi without leaking correct_option_ids, item_keys, or flaw types', async () => {
    await publishRelease({
      dir: DEMO_F_FIXTURE_DIR,
      exam: 'demo-f',
      releaseId: 'rel-proj-demof-mr-v1',
      namespace: 'ns-proj-demof-mr-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });

    const multiForm = await getPublicAssessmentForm(
      pool,
      'demof-tt-multi',
      'rel-proj-demof-mr-v1'
    );
    expect(multiForm).not.toBeNull();
    expect(multiForm?.formId).toBe('demof-tt-multi');
    expect(multiForm?.topicId).toBe('demof-topic-beta');
    expect(multiForm?.items).toHaveLength(1);
    expect(multiForm?.items[0].itemId).toBe('demof-q-multi-01');
    expect(multiForm?.items[0].options).toHaveLength(4);
    for (const opt of multiForm!.items[0].options) {
      expect(Object.keys(opt).sort()).toEqual(['displayOrder', 'optionId', 'textMarkdown']);
    }

    assertSerializedDtoHasNoForbiddenKeys(multiForm);
    const json = JSON.stringify(multiForm);
    for (const flaw of DISTRACTOR_FLAW_TYPES) {
      expect(json, `demof-tt-multi projection leaked flaw_type "${flaw}"`).not.toContain(flaw);
    }
  });
});
