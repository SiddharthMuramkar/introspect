import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { GET as topicTestBriefingGet } from '@/app/api/assessments/[formId]/briefing/route';
import { POST as startPost } from '@/app/api/assessments/[formId]/start/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as resultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { POST as submitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as topicGet } from '@/app/api/course/topics/[topicId]/route';
import { POST as debriefPost } from '@/app/api/debrief/route';
import { GET as mockBriefingGet } from '@/app/api/mocks/[formId]/route';
import { GET as mocksGet } from '@/app/api/mocks/route';
import sitemap from '@/app/sitemap';
import type { ActiveAttemptDetailDTO, AttemptResultsDTO } from '@/lib/assessments/types';
import { getExamContract } from '@/lib/content/exam-contracts';
import { openExams, requireExam } from '@/lib/content/exam-visibility';
import { loadContentRelease } from '@/lib/content/loader';
import { assertNoSecretFields } from '@/lib/content/projections';
import { createSampleFingerprint } from '@/lib/content/qa/fingerprints';
import { activateRelease, publishRelease, setPreviewAccess } from '@/lib/content/release-cli';
import { loadVisitorLiveExamsSafe } from '@/lib/course/page-metadata';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  buildProfessionalFixtureChunks,
  professionalNamespace,
} from '../helpers/professional-corpus-fixture';
import { PROFESSIONAL_EXAM_SPECS } from '../helpers/professional-exam-specs';

/**
 * Publishes both Professional exams as hidden Courses with their real contracts and syllabuses and
 * made-up questions, next to a live Architect Foundations, and walks through them as the app's own
 * API does (#256, #275).
 */
const APP_ORIGIN = 'http://127.0.0.1:3222';
const SEVERAL_ANSWERS_SENTENCE =
  'Questions with several right answers need every right pick—there is no partial credit, and picking fewer than asked counts as unanswered.';
/** Words that belong to Architect Foundations alone. */
const ARCHITECT_FOUNDATIONS_RE = /CCA-F|CCAR-F|Architect – Foundations|scenario/i;

type Spec = (typeof PROFESSIONAL_EXAM_SPECS)[number];

interface MadeUpItem {
  readonly item_id: string;
  readonly answer_key: {
    readonly correct_option_id: string;
    readonly correct_option_ids?: string[];
    readonly [key: string]: unknown;
  };
  readonly options: ReadonlyArray<{ readonly option_id: string }>;
  readonly [key: string]: unknown;
}

const guideSlug = (spec: Spec) => `exam-guide/${spec.examCode}-v${spec.guideVersion}`;

const rightIds = (item: MadeUpItem) =>
  item.answer_key.correct_option_ids ?? [item.answer_key.correct_option_id];

/** Six letters that differ for every number, so no two made-up questions share their words. */
function token(seed: number): string {
  let n = (seed * 7919 + 104729) % 26 ** 5;
  let out = 'q';
  for (let i = 0; i < 5; i += 1) {
    out += 'abcdefghijklmnopqrstuvwxyz'[n % 26];
    n = Math.floor(n / 26);
  }
  return out;
}

function madeUpItem(spec: Spec, group: string, n: number, skillId: string, picks: number): MadeUpItem {
  const seed = (group === 'tt' ? 1_000 : 0) + n;
  const number = String(n + 1).padStart(2, '0');
  const words = Array.from({ length: 12 }, (_, i) => token(seed * 20 + i)).join(' ');
  const options = [0, 1, 2, 3].map((i) => ({
    option_id: `opt_${token(seed * 20 + 12 + i)}${i}`,
    text_markdown: `Use ${token(seed * 20 + 16 + i)} here`,
  }));
  const right = new Set(Array.from({ length: picks }, (_, i) => (n + i) % 4));
  const correct = options.filter((_, i) => right.has(i)).map((o) => o.option_id);
  const ending = picks === 1 ? 'Which choice fits?' : `Choose ${picks === 2 ? 'two' : 'three'}.`;
  const refs = [
    { ref_type: 'doc_slug', ref_value: guideSlug(spec), scope_constraint: 'standard' },
  ];
  return {
    item_id: `${spec.idPrefix}q-${group}-${number}`,
    content_version: 1,
    slot_id: `${spec.idPrefix}slot-${group}-${number}`,
    primary_task_statement_id: skillId,
    secondary_task_statement_ids: [],
    difficulty: 'applied',
    ...(picks > 1 ? { pick_count: picks } : {}),
    stem_markdown: `${words}. ${ending}`,
    source_refs: refs,
    teaching_steps: [{ lesson_id: `${spec.idPrefix}made-up-lesson`, beat_id: 'beat_1_catalog_intake' }],
    status: 'active',
    options: options.map((o, i) => ({
      ...o,
      distractor_flaw_type: right.has(i) ? null : 'wrong_scope_or_precedence',
    })),
    answer_key: {
      correct_option_id: correct[0],
      ...(picks > 1 ? { correct_option_ids: correct } : {}),
      per_option_rationales: Object.fromEntries(
        options.map((o) => [o.option_id, `Made-up reason for ${o.option_id}.`])
      ),
      explanation_summary: `Made-up summary for ${words.slice(0, 20)}.`,
      grading_source_refs: refs,
    },
  };
}

function buildCourse(spec: Spec) {
  const contract = getExamContract(spec.examCode, spec.guideVersion);
  const several = contract.mockShape.allowsMultipleResponse;
  const topic = spec.topics[0];
  const topicItems = [1, 2, 3].map((picks, i) =>
    madeUpItem(spec, 'tt', i, topic.skills[i % topic.skills.length], several ? picks : 1)
  );
  const mockId = `${spec.idPrefix}mock-1`;
  let n = 0;
  const mockItems = Object.entries(contract.mockShape.domainSplitByFormId![mockId]).flatMap(
    ([domainId, count]) => {
      const skills = spec.skills.filter(([, owner]) => owner === domainId).map(([id]) => id);
      return Array.from({ length: count }, (_, i) => {
        const picks = !several ? 1 : n % 5 === 0 ? 2 : n % 17 === 1 ? 3 : 1;
        return madeUpItem(spec, 'mock', n++, skills[i % skills.length], picks);
      });
    }
  );
  return {
    spec,
    contract,
    topicId: topic.id,
    releaseId: `rel-${spec.examCode}-hidden`,
    namespace: professionalNamespace(spec.examCode),
    topicTest: { formId: `${spec.idPrefix}tt-${topic.id.slice(spec.idPrefix.length)}`, items: topicItems },
    mock: { formId: mockId, items: mockItems },
  };
}

type Course = ReturnType<typeof buildCourse>;

const LIBRARY_DIR = path.resolve('content/fixtures/demo-f');
const LIBRARY_ASSETS = [
  'lending_flow',
  ...[1, 2, 3].flatMap((n) => [`own_quiz_${n}`, `own_quiz_${n}_twin`]),
];

/**
 * The library Lesson of the test-only exam and its assets, moved to the Course's first Topic. Every
 * made-up question names a Step of it, and the guide is its only source.
 */
async function writeLibraryLesson(course: Course, dir: string): Promise<string[]> {
  const { spec } = course;
  const files = [
    'lessons/demof-lesson-own.yaml',
    ...LIBRARY_ASSETS.map((name) => `assets/demof_${name}.yaml`),
  ];
  for (const folder of ['lessons', 'assets']) await fs.mkdir(path.join(dir, folder));
  return Promise.all(
    files.map(async (file) => {
      const move = (text: string) =>
        text
          .replaceAll('demof-lesson-own', `${spec.idPrefix}made-up-lesson`)
          .replaceAll('demof-topic-beta', course.topicId)
          .replaceAll('demof_', spec.widgetPrefix)
          .replace(/(ref_value: )"[^"]+"/g, `$1"${guideSlug(spec)}"`);
      const doc = parseYaml(move(await fs.readFile(path.join(LIBRARY_DIR, file), 'utf8')));
      doc.task_statement_ids = [...spec.topics[0].skills];
      if (doc.core_source_refs) doc.core_source_refs = doc.core_source_refs.slice(0, 1);
      if (doc.widget_kind) doc.source_refs = doc.source_refs.slice(0, 1);
      for (const fact of doc.checked_facts ?? []) {
        fact.sources = [];
        fact.official_url = spec.guideUrl;
      }
      const target = move(file);
      await fs.writeFile(path.join(dir, target), stringifyYaml(doc), 'utf8');
      return target;
    })
  );
}

/** Writes the Course with the real syllabus and an approval for everything in it. */
async function writeCourse(course: Course, dir: string): Promise<void> {
  const { spec } = course;
  await fs.mkdir(dir, { recursive: true });
  const [lesson, ...assets] = await writeLibraryLesson(course, dir);
  await fs.copyFile(
    path.resolve(`content/courses/${spec.examCode}/syllabus.yaml`),
    path.join(dir, 'syllabus.yaml')
  );
  const write = (file: string, value: unknown) =>
    fs.writeFile(path.join(dir, file), stringifyYaml(value), 'utf8');
  await write('topic-test.yaml', {
    form_id: course.topicTest.formId,
    stable_form_id: course.topicTest.formId,
    form_kind: 'topic_test',
    form_role: 'end_of_topic',
    topic_id: course.topicId,
    title: 'Made-up Topic Test',
    slug: course.topicTest.formId,
    display_order: 1,
    description: 'Made-up questions.',
    items: course.topicTest.items,
  });
  await write('mock.yaml', {
    form_id: course.mock.formId,
    stable_form_id: course.mock.formId,
    form_kind: 'mock_exam',
    form_role: 'mock',
    title: 'Made-up Mock Exam',
    slug: course.mock.formId,
    time_limit_seconds: course.contract.mockShape.timeLimitMinutes * 60,
    display_order: 1,
    description: 'Made-up questions.',
    items: course.mock.items,
  });
  await write('release-manifest.yaml', {
    schema_version: 1,
    version_label: `${spec.examCode}-made-up`,
    pinecone_namespace: course.namespace,
    syllabus: 'syllabus.yaml',
    lessons: [lesson],
    widget_assets: assets,
    topic_tests: ['topic-test.yaml'],
    mock_exams: ['mock.yaml'],
    approvals: 'approvals.yaml',
  });
  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const at = '2026-12-30T00:00:00Z';
  const approval = (target_type: string, target_id: string, content_sha256?: string) => ({
    target_type,
    target_id,
    content_sha256,
    approved_by: 'made-up-reviewer@introspect.test',
    approved_at: at,
    adjudications: [],
  });
  await write('approvals.yaml', {
    schema_version: 1,
    approvals: [
      ...loaded.lessons.map((l) => approval('lesson', l.lesson.lesson_id, l.contentSha256)),
      ...[...course.topicTest.items, ...course.mock.items].map((item) => ({
        ...approval('item', item.item_id, loaded.itemHashes.get(item.item_id)),
        blind_solve_status: 'agreed',
        blind_solver: 'made-up-solver@introspect.test',
        blind_solved_at: at,
        blind_solve_selected_option_id: rightIds(item)[0],
        ...(item.answer_key.correct_option_ids
          ? { blind_solve_selected_option_ids: rightIds(item) }
          : {}),
      })),
    ],
  });
}

/**
 * One made-up docs passage and one guide passage for every Step. Given to publish directly, because a
 * contract has no docs pages until its Topics add them.
 */
async function stepSourcesFor(course: Course, dir: string) {
  const { spec } = course;
  const { lessons } = await loadContentRelease({ dir, requireApprovals: false });
  const passage = (rank: number, origin: 'docs' | 'exam_guide', docSlug: string, url: string) => {
    const text = `Made-up ${origin} passage about the library desk.`;
    const chunkId = `${spec.idPrefix}made-up-${origin}`;
    return {
      rank,
      origin,
      sectionKey: `${docSlug}#made-up`,
      docSlug,
      docTitle: 'Made-up page',
      headingPath: 'Made-up page',
      citationUrl: url,
      scopeStatus: 'in_scope',
      corpusVersion: '2026-12-30',
      closestChunkId: chunkId,
      parts: [
        { chunkId, chunkIndex: 0, contentSha256: computeChunkSha256(text), citationUrl: url, text },
      ],
    };
  };
  const docsUrl = 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works';
  return lessons.flatMap(({ lesson }) =>
    lesson.teaching_beats.map((beat) => ({
      lessonId: lesson.lesson_id,
      beatId: beat.beat_id,
      sources: [
        passage(1, 'docs', 'platform/how-tool-use-works', docsUrl),
        passage(2, 'exam_guide', guideSlug(spec), `${spec.guideUrl}#page=4`),
      ],
    }))
  );
}

describe('Professional exams as hidden Courses, from publish to results (#256, #275)', () => {
  const courses = PROFESSIONAL_EXAM_SPECS.map(buildCourse);
  const courseOf = (examCode: Spec['examCode']) =>
    courses.find((course) => course.spec.examCode === examCode)!;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let tempDir: string;
  let ordinary: { id: string; token: string };
  let preview: { id: string; token: string };

  const request = (url: string, token: string | null, body?: unknown, method = 'POST') =>
    new Request(`${APP_ORIGIN}${url}`, {
      ...(body === undefined ? {} : { method, body: JSON.stringify(body) }),
      headers: {
        Origin: APP_ORIGIN,
        'Content-Type': 'application/json',
        ...(token ? { Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}` } : {}),
      },
    });
  const briefing = (course: Course, kind: 'topicTest' | 'mock', token: string | null) => {
    const { formId } = course[kind];
    const params = { params: Promise.resolve({ formId }) };
    return kind === 'mock'
      ? mockBriefingGet(request(`/api/mocks/${formId}?exam=${course.spec.examCode}`, token), params)
      : topicTestBriefingGet(
          request(`/api/assessments/${formId}/briefing?exam=${course.spec.examCode}`, token),
          params
        );
  };
  const start = (formId: string, token: string | null) =>
    startPost(request(`/api/assessments/${formId}/start`, token, { action: 'start' }), {
      params: Promise.resolve({ formId }),
    });
  const save = (attemptId: string, itemPosition: number, body: Record<string, unknown>) =>
    responsePut(
      request(`/api/attempts/${attemptId}/responses/${itemPosition}`, preview.token, body, 'PUT'),
      { params: Promise.resolve({ attemptId, itemPosition: String(itemPosition) }) }
    );

  async function openAttempt(formId: string): Promise<ActiveAttemptDetailDTO> {
    const started = await start(formId, preview.token);
    expect([200, 201]).toContain(started.status);
    const { attemptId } = (await started.json()) as { attemptId: string };
    const read = await attemptGet(request(`/api/attempts/${attemptId}`, preview.token), {
      params: Promise.resolve({ attemptId }),
    });
    expect(read.status).toBe(200);
    const detail = (await read.json()) as ActiveAttemptDetailDTO;
    assertNoSecretFields(detail, `GET /api/attempts/${attemptId}`);
    return detail;
  }

  async function submit(attemptId: string): Promise<AttemptResultsDTO> {
    const params = { params: Promise.resolve({ attemptId }) };
    const submitted = await submitPost(
      request(`/api/attempts/${attemptId}/submit`, preview.token, {}),
      params
    );
    expect(submitted.status).toBe(200);
    const results = await resultsGet(
      request(`/api/attempts/${attemptId}/results`, preview.token),
      params
    );
    expect(results.status).toBe(200);
    return (await results.json()) as AttemptResultsDTO;
  }

  /** Answers every question right, apart from the picks given in `instead`. */
  async function answerAll(
    attempt: ActiveAttemptDetailDTO,
    items: readonly MadeUpItem[],
    instead: Readonly<Record<string, string[]>> = {}
  ): Promise<void> {
    const byId = new Map(items.map((item) => [item.item_id, item]));
    for (const shown of attempt.items) {
      const item = byId.get(shown.itemId)!;
      expect(shown.pickCount ?? null).toBe(item.pick_count ?? null);
      const picks = instead[item.item_id] ?? rightIds(item);
      const res = await save(
        attempt.attemptId,
        shown.itemPosition,
        item.pick_count
          ? { selectedOptionIds: [...picks].reverse(), sequenceRev: 1 }
          : { selectedOptionId: picks[0], sequenceRev: 1 }
      );
      expect(res.status, item.item_id).toBe(200);
    }
  }

  beforeAll(async () => {
    process.env.APP_ORIGIN = APP_ORIGIN;
    db = await createIsolatedTestDatabase('professional_hidden');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await closeDbPools();
    await runMigrations({ connectionString: db.connectionString });
    pool = await getDbPool();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-professional-hidden-'));

    await pool.query(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
       VALUES ('rel-ccar-f-live', 'hash-ccar-f-live', 'v1', '{}'::jsonb, 'ccar-f')`
    );
    await pool.query(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace)
       VALUES ('rel-ccar-f-live', 'ns-ccar-f-live')`
    );
    await pool.query(
      `INSERT INTO active_release (
         singleton_id, content_release_id, pinecone_namespace, exam_id, live_since
       ) VALUES (1, 'rel-ccar-f-live', 'ns-ccar-f-live', 'ccar-f', NOW())
       ON CONFLICT (singleton_id) DO UPDATE
         SET content_release_id = EXCLUDED.content_release_id,
             pinecone_namespace = EXCLUDED.pinecone_namespace,
             exam_id = EXCLUDED.exam_id,
             live_since = EXCLUDED.live_since`
    );

    const pineconeAdapter = createInMemoryPineconeAdapter([], {
      chunksByNamespace: Object.fromEntries(
        await Promise.all(
          courses.map(async ({ spec, namespace }) => [
            namespace,
            (await buildProfessionalFixtureChunks(spec.examCode)).chunks,
          ])
        )
      ),
    });
    setPineconeAdapter(pineconeAdapter);
    for (const course of courses) {
      const dir = path.join(tempDir, course.spec.examCode);
      await writeCourse(course, dir);
      const shared = {
        exam: course.spec.examCode,
        releaseId: course.releaseId,
        namespace: course.namespace,
        releaseProfile: 'hidden_course' as const,
        sampleFingerprints: [1, 2, 3].map((n) =>
          createSampleFingerprint(
            `${course.spec.examCode}-made-up-sample-${n}`,
            Array.from({ length: 14 }, (_, i) => token(90_000 + n * 50 + i)).join(' ')
          )
        ),
        pineconeAdapter,
        enforceLatencyGate: false,
        databaseUrl: db.connectionString,
        actor: 'professional-hidden-test',
      };
      const published = await publishRelease({
        ...shared,
        dir,
        stepSources: await stepSourcesFor(course, dir),
      });
      expect(published, JSON.stringify(published).slice(0, 3_000)).toMatchObject({ ok: true });
      const activated = await activateRelease({ ...shared, reason: 'hidden Course test' });
      expect(activated, JSON.stringify(activated).slice(0, 3_000)).toMatchObject({ ok: true });
    }

    const signIn = async (name: string) => {
      const email = `${name}@example.com`;
      const learner = await upsertLearnerByWorkOsUserId(`wos_professional_${name}`, email);
      return {
        id: learner.id,
        email,
        token: mintTestSessionToken({
          workosUserId: learner.workosUserId,
          email,
          ttlMs: 24 * 60 * 60 * 1000,
        }),
      };
    };
    ordinary = await signIn('ordinary');
    const previewLearner = await signIn('preview');
    await setPreviewAccess({
      email: previewLearner.email,
      enabled: true,
      databaseUrl: db.connectionString,
    });
    preview = previewLearner;
  }, 300_000);

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    for (const [name, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (db) await db.drop();
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('activates each hidden Course in its own row and never as a live one', async () => {
    const { rows } = await pool.query(
      `SELECT singleton_id, exam_id, live_since IS NULL AS hidden FROM active_release ORDER BY 1`
    );
    expect(rows).toEqual([
      { singleton_id: 1, exam_id: 'ccar-f', hidden: false },
      ...courses.map(({ spec }) => ({
        singleton_id: spec.liveRowId,
        exam_id: spec.examCode,
        hidden: true,
      })),
    ]);
  });

  it('shows a hidden Course to preview accounts only', async () => {
    const codes = async (viewer: Parameters<typeof openExams>[0]) =>
      (await openExams(viewer, pool)).map((exam) => exam.examCode);
    const closedTo = [
      null,
      { id: ordinary.id, isGuest: false, canOpenHiddenCourses: false },
      // A guest stays out even with the flag set.
      { id: ordinary.id, isGuest: true, canOpenHiddenCourses: true },
    ];
    for (const viewer of closedTo) {
      expect(await codes(viewer)).toEqual(['ccar-f']);
      for (const { spec } of courses) {
        expect(await requireExam(viewer, { exam: spec.examCode }, pool)).toBeNull();
      }
    }
    expect(
      await codes({ id: preview.id, isGuest: false, canOpenHiddenCourses: true })
    ).toEqual(['ccar-f', ...courses.map(({ spec }) => spec.examCode)]);

    // Home page cards, metadata and the sitemap all start from this list.
    expect((await loadVisitorLiveExamsSafe()).map((exam) => exam.examCode)).toEqual(['ccar-f']);
    expect(JSON.stringify(await sitemap())).not.toMatch(/ccar-p|ccdv-p/);
  });

  it.each(courses)(
    'answers for $spec.examCode exactly as for an exam that does not exist, unless the account has a preview',
    async (course) => {
      const { examCode, idPrefix } = course.spec;
      const topicParams = (topicId: string) => ({ params: Promise.resolve({ topicId }) });
      const calls: Array<(token: string | null, real: boolean) => Promise<Response>> = [
        (token, real) =>
          courseHomeGet(request(`/api/course/home?exam=${real ? examCode : 'no-such-exam'}`, token)),
        (token, real) =>
          mocksGet(request(`/api/mocks?exam=${real ? examCode : 'no-such-exam'}`, token)),
        (token, real) => {
          const topicId = real ? course.topicId : `${idPrefix}no-such-topic`;
          return topicGet(request(`/api/course/topics/${topicId}`, token), topicParams(topicId));
        },
        ...(['topicTest', 'mock'] as const).map(
          (kind) => (token: string | null, real: boolean) =>
            briefing(
              real ? course : { ...course, [kind]: { formId: `${idPrefix}no-such-form`, items: [] } },
              kind,
              token
            )
        ),
      ];
      for (const [i, call] of calls.entries()) {
        for (const token of [null, ordinary.token]) {
          const [closed, unknown] = [await call(token, true), await call(token, false)];
          expect([i, closed.status]).toEqual([i, token ? 404 : 401]);
          expect(unknown.status).toBe(closed.status);
          expect(await closed.json()).toEqual(await unknown.json());
        }
        expect([i, (await call(preview.token, true)).status]).toEqual([i, 200]);
      }
      for (const { formId } of [course.topicTest, course.mock]) {
        expect((await start(formId, ordinary.token)).status).toBe(404);
      }
      const { rows } = await pool.query(`SELECT 1 FROM attempts WHERE learner_id = $1`, [ordinary.id]);
      expect(rows).toEqual([]);
    }
  );

  it.each(courses)('briefs the learner with the rules of $spec.examCode', async (course) => {
    const several = course.contract.mockShape.allowsMultipleResponse;
    const topicTest = await (await briefing(course, 'topicTest', preview.token)).json();
    const mock = await (await briefing(course, 'mock', preview.token)).json();
    expect(mock).toMatchObject({
      questionCount: 70,
      timeLimitMinutes: 120,
      scenarioCount: 0,
      isPublished: true,
    });
    expect(mock.readinessGaps.length).toBeGreaterThan(0);
    for (const dto of [topicTest, mock]) {
      expect(dto.unassistedPolicySummary.includes(SEVERAL_ANSWERS_SENTENCE)).toBe(several);
      expect(
        JSON.stringify({ ...dto, scenarioCount: 0 }).replaceAll('scenarioCount', '')
      ).not.toMatch(ARCHITECT_FOUNDATIONS_RE);
    }
  });

  it('grades a ccdv-p Topic Test with one, two and three right answers by the whole set', async () => {
    const { topicTest } = courseOf('ccdv-p');
    const [, two, three] = topicTest.items;
    const wrongOf = (item: MadeUpItem) =>
      item.options.map((o) => o.option_id).filter((id) => !rightIds(item).includes(id));

    // One pick too many is refused, and an unfinished set counts as unanswered.
    const first = await openAttempt(topicTest.formId);
    const twoPosition = first.items.find((i) => i.itemId === two.item_id)!.itemPosition;
    const tooMany = await save(first.attemptId, twoPosition, {
      selectedOptionIds: [...rightIds(two), wrongOf(two)[0]],
      sequenceRev: 1,
    });
    expect(tooMany.status).toBeGreaterThanOrEqual(400);
    expect(tooMany.status).toBeLessThan(500);
    await answerAll(first, topicTest.items, {
      [two.item_id]: [rightIds(two)[0], wrongOf(two)[0]],
      [three.item_id]: rightIds(three).slice(0, 2),
    });
    const partial = await submit(first.attemptId);
    expect(partial).toMatchObject({
      examId: 'ccdv-p',
      totalItems: 3,
      correctCount: 1,
      answeredCount: 2,
      unansweredCount: 1,
    });
    const graded = (results: AttemptResultsDTO, item: MadeUpItem) =>
      results.items.find((i) => i.itemId === item.item_id)!;
    expect(graded(partial, two)).toMatchObject({
      pickCount: 2,
      isCorrect: false,
      isUnanswered: false,
      correctOptionIds: rightIds(two),
    });
    expect(graded(partial, three)).toMatchObject({
      pickCount: 3,
      isCorrect: false,
      isUnanswered: true,
      selectedOptionIds: rightIds(three).slice(0, 2),
      correctOptionIds: rightIds(three),
    });
    expect(graded(partial, three).correctDisplayLetters).toHaveLength(3);

    const debrief = await debriefPost(
      request('/api/debrief', preview.token, {
        attemptId: first.attemptId,
        focusItemPosition: graded(partial, three).itemPosition,
      })
    );
    expect(debrief.status).toBe(200);
    const { debriefSummary } = await debrief.json();
    const chips = debriefSummary.itemChips as Array<Record<string, unknown>>;
    expect(chips.map((chip) => chip.pickCount ?? null).sort()).toEqual([2, 3, null]);
    for (const chip of chips) expect(chip).not.toHaveProperty('correctOptionIds');

    // All sets complete, sent in reverse order.
    const second = await openAttempt(topicTest.formId);
    await answerAll(second, topicTest.items);
    expect(await submit(second.attemptId)).toMatchObject({
      correctCount: 3,
      unansweredCount: 0,
      accuracyPct: 100,
    });
  });

  it.each(courses)('runs a 70-question $spec.examCode Mock Exam to its results', async (course) => {
    const { spec, mock } = course;
    const attempt = await openAttempt(mock.formId);
    expect(attempt.items).toHaveLength(70);
    const missed = mock.items.find((item) => item.pick_count === 3) ?? mock.items[0];
    await answerAll(attempt, mock.items, {
      [missed.item_id]: [missed.options.map((o) => o.option_id).find((id) => !rightIds(missed).includes(id))!],
    });
    const results = await submit(attempt.attemptId);
    const unfinished = missed.pick_count ? 1 : 0;
    expect(results).toMatchObject({
      examId: spec.examCode,
      examShortName: spec.shortName,
      unscoredQuestions: 10,
      totalItems: 70,
      correctCount: 69,
      unansweredCount: unfinished,
      answeredCount: 70 - unfinished,
    });
    // Skills carry this exam's own names, and every area has its own number of questions.
    const labels = new Map(spec.skills.map(([id, , title, label]) => [id, { title, label }]));
    for (const row of results.taskStatementBreakdown) {
      expect(row.title).toBe(labels.get(row.taskStatementId)?.title);
      expect(row.learnerLabel).toBe(labels.get(row.taskStatementId)?.label);
    }
    const perDomain: Record<string, number> = {};
    for (const item of results.items) perDomain[item.domainId] = (perDomain[item.domainId] ?? 0) + 1;
    expect(perDomain).toEqual(course.contract.mockShape.domainSplitByFormId![mock.formId]);
  });
});
