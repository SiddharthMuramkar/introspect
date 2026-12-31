import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/topics/demof-topic-1',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

import { TopicDetailView } from '@/components/course/TopicDetailView';
import { getExamContract } from '@/lib/content/exam-contracts';
import {
  clearImmutableReleaseCachesForTests,
  getCourseOutline,
  getReleaseOutOfScopeRules,
} from '@/lib/content/projections';
import {
  getCourseHomeForLearner,
  getTopicDetailForLearner,
} from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  getMockExamBriefingForLearner,
  getMockExamsIndexForLearner,
} from '@/lib/mocks/service';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { seedMultiDomainCourseRelease } from './seed-fixtures';

const REL_CCAR = 'rel-cutover-ccar-v1';
const NS_CCAR = 'ns-cutover-ccar-v1';
const REL_DEMO = 'rel-cutover-demo-v1';
const NS_DEMO = 'ns-cutover-demo-v1';

describe('Server contract cutover behavior (#213)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('server_cutover_213');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });

    // Seed live ccar-f release (active_release singleton_id = 1)
    await seedMultiDomainCourseRelease({
      connectionString: db.connectionString,
      releaseId: REL_CCAR,
      namespace: NS_CCAR,
      activate: true,
    });

    // Seed a demo-f release with:
    // - empty courses.summary (to test contract.courseSummary fallback)
    // - 2 published domains (demof-d1, demof-d2), with demof-topic-1 in demof-d1
    //   referencing BOTH in-domain demof-ts-1 AND out-of-domain demof-ts-2 (with learner_label)
    // - 1 published flat mock exam with empty description (to test scenario-free fallback,
    //   strict ID matching, formatMockExamName, and isColdBaselineForm: false)
    const demoContract = getExamContract('demo-f', '1.0');
    const demoD1 = demoContract.examDomains[0];
    const demoD2 = demoContract.examDomains[1];
    const demoTs1 = demoContract.taskStatements[0];
    const demoTs2 = demoContract.taskStatements[1];

    await dbQuery(
      `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ($1, 'demo-f', 'hash_cutover_demo_v1', 'v1.0', 'published', '{}'::jsonb, 'test')`,
      [REL_DEMO]
    );
    await dbQuery(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES ($1, $2, '2026-12-30')`,
      [REL_DEMO, NS_DEMO]
    );
    await dbQuery(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json)
       VALUES ($1, 'course-demo-f', $2, 'DEMO-F', '1.0', '   ', $3::jsonb)`,
      [
        REL_DEMO,
        `${demoContract.fullName} (${demoContract.blueprintLabel})`,
        JSON.stringify([
          {
            rule_id: 'demo_oos_1',
            title: 'Demo Out of Scope',
            section_ref: 'Demo §9',
            description: 'Excluded in demo-f.',
            redirect_concept: 'Focus on Messages API basics.',
            keywords: ['demo-oos'],
          },
        ]),
      ]
    );
    await dbQuery(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES
         ($1, $2, 'course-demo-f', $3, $4, 1),
         ($1, $5, 'course-demo-f', $6, $7, 2)`,
      [
        REL_DEMO,
        demoD1.domainId,
        demoD1.title,
        demoD1.weightPercent,
        demoD2.domainId,
        demoD2.title,
        demoD2.weightPercent,
      ]
    );
    await dbQuery(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, learner_label,
         description, exam_guide_version, is_v1_2_addition, display_order
       )
       VALUES
         ($1, $2, $3, $4, $5, 'In-domain skill', '1.0', false, 1),
         ($1, $6, $7, $8, $9, 'Out-of-domain skill', '1.0', false, 2)`,
      [
        REL_DEMO,
        demoTs1.taskStatementId,
        demoD1.domainId,
        demoTs1.title,
        demoTs1.learner_label ?? null,
        demoTs2.taskStatementId,
        demoD2.domainId,
        demoTs2.title,
        demoTs2.learner_label ?? null,
      ]
    );
    await dbQuery(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
       VALUES ($1, 'demof-topic-1', $2, 'Cross-domain Demo Topic', 'Covers in-domain and out-of-domain skills.', 1)`,
      [REL_DEMO, demoD1.domainId]
    );
    await dbQuery(
      `INSERT INTO topic_task_statements (content_release_id, topic_id, task_statement_id, display_order)
       VALUES
         ($1, 'demof-topic-1', $2, 1),
         ($1, 'demof-topic-1', $3, 2)`,
      [REL_DEMO, demoTs1.taskStatementId, demoTs2.taskStatementId]
    );
    await dbQuery(
      `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256)
       VALUES ($1, 'demof-lesson-1', 'demof-topic-1', 'First Demo Lesson', 'demof-lesson-1', 1, '{}'::jsonb, 'sha_demof_l1')`,
      [REL_DEMO]
    );
    await dbQuery(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256,
         item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
         difficulty, stem_markdown, source_refs_json, status
       )
       VALUES (
         $1, 'demof-mock-item-1', 1, 'sha_demof_mock_item_1',
         'mock_exam', NULL, $2, ARRAY[]::text[],
         'applied', 'Flat demo mock question 1', '[]'::jsonb, 'active'
       )`,
      [REL_DEMO, demoTs1.taskStatementId]
    );
    await dbQuery(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, form_role,
         topic_id, title, slug, time_limit_seconds, display_order, description
       )
       VALUES (
         $1, 'demof-mock-1', 'demof-mock-1', 'mock_exam', 'mock',
         NULL, 'Author Raw Mock One', 'demof-mock-1', 7200, 1, '   '
       )`,
      [REL_DEMO]
    );
    await dbQuery(
      `INSERT INTO form_items (content_release_id, form_id, item_id, scenario_id, display_order)
       VALUES ($1, 'demof-mock-1', 'demof-mock-item-1', NULL, 1)`,
      [REL_DEMO]
    );
    await dbQuery(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, activated_by, live_since)
       VALUES (90, 'demo-f', $1, $2, 'test', now())`,
      [REL_DEMO, NS_DEMO]
    );
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  it('enforces exam matching and cache isolation on getCourseOutline and getReleaseOutOfScopeRules while preserving legacy 1-arg and 2-arg test calls', async () => {
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);

    // Mismatched (releaseId, examId) returns null without poisoning cache for the valid pair
    expect(await getCourseOutline(pool, REL_DEMO, 'ccar-f')).toBeNull();
    expect(await getCourseOutline(pool, REL_CCAR, 'demo-f')).toBeNull();

    const demoOutline = await getCourseOutline(pool, REL_DEMO, 'demo-f');
    expect(demoOutline).not.toBeNull();
    expect(demoOutline!.contentReleaseId).toBe(REL_DEMO);
    expect(demoOutline!.course.examCode).toBe('DEMO-F');

    // Repeat mismatch after valid pair is cached -> still null!
    expect(await getCourseOutline(pool, REL_DEMO, 'ccar-f')).toBeNull();

    // Legacy 1-arg call resolves active ccar-f release
    const legacyDefault = await getCourseOutline(pool);
    expect(legacyDefault).not.toBeNull();
    expect(legacyDefault!.contentReleaseId).toBe(REL_CCAR);

    // Legacy 2-arg call derives exam from release's content_releases.exam_id
    const legacyDemo = await getCourseOutline(pool, REL_DEMO);
    expect(legacyDemo).not.toBeNull();
    expect(legacyDemo!.contentReleaseId).toBe(REL_DEMO);

    // Out-of-scope rules return [] on exam mismatch and non-empty on matching exam
    expect(await getReleaseOutOfScopeRules(pool, REL_DEMO, 'ccar-f')).toEqual([]);
    const demoRules = await getReleaseOutOfScopeRules(pool, REL_DEMO, 'demo-f');
    expect(demoRules.map((r) => r.ruleId)).toEqual(['demo_oos_1']);
  });

  it('reads non-AF courseSummary fallback, 8 contract domains, and strict-ID published flat mocks with scenario-free fallback and no cold baseline', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_cutover_demo_home',
      'cutover-demo@example.com'
    );
    const demoContract = getExamContract('demo-f', '1.0');

    const home = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: REL_DEMO,
      examCode: 'demo-f',
    });

    // Empty courses.summary falls back to contract.courseSummary
    expect(home.course.summary).toBe(demoContract.courseSummary);

    // All 8 demo-f domains carry D1..D8 codes, empty taskStatementRange, contract plannedTopicCount & plainLabel
    expect(home.examDomains).toHaveLength(8);
    expect(home.examDomains.map((d) => d.code)).toEqual([
      'D1',
      'D2',
      'D3',
      'D4',
      'D5',
      'D6',
      'D7',
      'D8',
    ]);
    expect(home.examDomains.every((d) => d.taskStatementRange === '')).toBe(true);
    expect(home.examDomains.every((d) => d.plannedTopicCount === 1)).toBe(true);
    expect(home.examDomains.map((d) => d.plainLine)).toEqual(
      demoContract.examDomains.map((d) => d.plainLabel)
    );

    // Non-AF lists ONLY published mocks (no 4-slot padding), formats title via formatMockExamName,
    // and uses scenario-free fallback description when empty
    expect(home.mockExams).toHaveLength(1);
    expect(home.mockExams[0]).toMatchObject({
      formId: 'demof-mock-1',
      stableFormId: 'demof-mock-1',
      title: 'Mock exam 1',
      description: 'Full-length timed mock exam without the Tutor.',
      isPublished: true,
      scenarioCount: 0,
      itemCount: 1,
    });

    const mocksIndex = await getMockExamsIndexForLearner(pool, learner.id, {
      releaseId: REL_DEMO,
      examCode: 'demo-f',
    });
    expect(mocksIndex.mocks).toHaveLength(1);
    expect(mocksIndex.mocks[0]).toMatchObject({
      formId: 'demof-mock-1',
      title: 'Mock exam 1',
      description: 'Full-length timed mock exam without the Tutor.',
      isColdBaselineForm: false,
      isPublished: true,
    });

    // Strict ID matching for non-AF briefing: valid ID resolves with isColdBaselineForm: false;
    // Architect form ID 'mock-exam-1' does NOT match by display_order!
    const demoBriefing = await getMockExamBriefingForLearner(pool, learner.id, 'demof-mock-1', {
      releaseId: REL_DEMO,
      examCode: 'demo-f',
    });
    expect(demoBriefing).not.toBeNull();
    expect(demoBriefing!.title).toBe('Mock exam 1');
    expect(demoBriefing!.description).toBe('Full-length timed mock exam without the Tutor.');
    expect(demoBriefing!.isColdBaselineForm).toBe(false);
    expect(demoBriefing!.showReadinessWarning).toBe(true);

    expect(
      await getMockExamBriefingForLearner(pool, learner.id, 'mock-exam-1', {
        releaseId: REL_DEMO,
        examCode: 'demo-f',
      })
    ).toBeNull();
  });

  it('resolves out-of-domain Topic Detail skills across all outline domains and renders guide title + learnerLabel without raw IDs', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_cutover_topic_detail',
      'cutover-topic@example.com'
    );
    const demoContract = getExamContract('demo-f', '1.0');
    const demoTs1 = demoContract.taskStatements[0];
    const demoTs2 = demoContract.taskStatements[1];

    const detail = await getTopicDetailForLearner(pool, learner.id, 'demof-topic-1', {
      releaseId: REL_DEMO,
      examCode: 'demo-f',
    });
    expect(detail).not.toBeNull();
    expect(detail!.examDomain.code).toBe('D1');
    expect(detail!.taskStatements).toHaveLength(2);
    expect(detail!.taskStatements[0]).toMatchObject({
      taskStatementId: demoTs1.taskStatementId,
      title: demoTs1.title,
      learnerLabel: demoTs1.learner_label,
    });
    // Out-of-domain skill (belongs to demof-d2, attached to demof-topic-1 in demof-d1)
    expect(detail!.taskStatements[1]).toMatchObject({
      taskStatementId: demoTs2.taskStatementId,
      title: demoTs2.title,
      learnerLabel: demoTs2.learner_label,
    });

    const html = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail: detail!,
        learnerEmail: 'cutover-topic@example.com',
      })
    );
    expect(html).toContain(demoTs1.title);
    expect(html).toContain(demoTs1.learner_label!);
    expect(html).toContain(demoTs2.title);
    expect(html).toContain(demoTs2.learner_label!);
    expect(html).not.toContain('demof-ts-1');
    expect(html).not.toContain('demof-ts-2');
    expect(html).not.toContain('Exam objective demof-ts-');

    // Architect Foundations Topic Detail continues rendering "Exam objective 1.1 — <title>" verbatim
    const ccarDetail = await getTopicDetailForLearner(pool, learner.id, 'topic-1-1', {
      releaseId: REL_CCAR,
      examCode: 'ccar-f',
    });
    expect(ccarDetail).not.toBeNull();
    expect(ccarDetail!.taskStatements[0].learnerLabel).toBeUndefined();
    const ccarHtml = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail: ccarDetail!,
        learnerEmail: 'cutover-topic@example.com',
      })
    );
    expect(ccarHtml).toContain('Exam objective 1.1');
    expect(ccarHtml).toContain(ccarDetail!.taskStatements[0].title);
  });
});
