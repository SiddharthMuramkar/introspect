import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease, rollbackRelease } from '@/lib/content/release-cli';
import { WidgetAssetSchema, type ConceptCheckAssetDocument } from '@/lib/content/schemas';
import type {
  ConceptCheckGradingResult,
  ConfigValidationResult,
  PersistedSurfaceDTO,
  SessionStateResponse,
} from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const ORIGIN = 'http://127.0.0.1:3244';
const QUIZ_LESSON = 'topic-1-2-lesson-2';
const QUIZ_ASSET = 'asset_d1_t2_l2_quiz_2';
const RIGHT_OPTION = 'opt_t6h2n8v3';
const WRONG_OPTION = 'opt_r3g7k4m9';
const CONFIG_LESSON = 'topic-4-2-lesson-1';
const CONFIG_ASSET = 'asset_d4_t2_l1_schema_inspector';
const CONFIG_FILE = 'vendor_contract_schema';
const CONFIG_BEAT = 'beat_3_tool_schema_anatomy';
// Get JSON you can rely on links to the validation-retry simulator in this Lesson.
const SIMULATOR_LESSON = 'topic-4-2-lesson-3';
const PRIOR_QUIZ_FILE = path.resolve('tests/fixtures/lesson-release-migration/feb-244-quiz-2-before.yaml');

type FixtureVersion = 'before' | 'after';

function release(version: FixtureVersion) {
  return {
    releaseId: `rel-feb-244-${version}`,
    namespace: `ns-feb-244-${version}`,
    releaseProfile: 'fixture_slice' as const,
    actor: 'feb-244-test',
  };
}

async function writeReleaseFixture(
  dir: string,
  source: Awaited<ReturnType<typeof loadContentRelease>>,
  version: FixtureVersion
) {
  const lessonIds = [QUIZ_LESSON, CONFIG_LESSON, SIMULATOR_LESSON];
  const bundles = source.lessons.filter(({ lesson }) => lessonIds.includes(lesson.lesson_id));
  expect(bundles).toHaveLength(lessonIds.length);
  const topics = source.syllabus.topics.filter((topic) =>
    bundles.some(({ lesson }) => lesson.topic_id === topic.topic_id)
  );
  const statementIds = new Set(topics.flatMap((topic) => topic.task_statement_ids));
  await fs.writeFile(path.join(dir, 'syllabus.yaml'), stringifyYaml({
    ...source.syllabus,
    syllabus_scope: 'subset',
    exam_domains: source.syllabus.exam_domains.filter((domain) =>
      topics.some((topic) => topic.domain_id === domain.domain_id)
    ),
    task_statements: source.syllabus.task_statements.filter((statement) =>
      statementIds.has(statement.task_statement_id)
    ),
    topics,
  }));

  const assets = bundles.flatMap((bundle) => bundle.assets);
  await fs.mkdir(path.join(dir, 'lessons'));
  await fs.mkdir(path.join(dir, 'assets'));
  for (const { lesson } of bundles) {
    await fs.writeFile(path.join(dir, `lessons/${lesson.lesson_id}.yaml`), stringifyYaml(lesson));
  }
  for (const { asset: authored } of assets) {
    const assetFile = path.join(dir, 'assets', `${authored.asset_id}.yaml`);
    if (version === 'before' && authored.asset_id === QUIZ_ASSET) {
      await fs.copyFile(PRIOR_QUIZ_FILE, assetFile);
      continue;
    }
    const asset = structuredClone(authored);
    if (version === 'before' && asset.asset_id === CONFIG_ASSET && asset.widget_kind === 'config_inspector') {
      const rule = asset.validation_rules.find((item) => item.id === 'contract_array_items_defined');
      if (rule?.type !== 'value_present' || !rule.any_of_paths) {
        throw new Error('The ConfigInspector must contain its covered-region item rule.');
      }
      // Restore the prior order so this fixture has the exact rollback asset hash.
      rule.any_of_paths = rule.any_of_paths.flatMap((path) =>
        path.endsWith('.anyOf') ? [path, path.replace(/\.anyOf$/, '.oneOf')] : [path]
      );
    }
    await fs.writeFile(assetFile, stringifyYaml(asset));
  }

  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml({
    schema_version: 1,
    version_label: `feb-244-${version}`,
    pinecone_namespace: release(version).namespace,
    corpus_version: source.manifest.corpus_version,
    syllabus: 'syllabus.yaml',
    lessons: bundles.map(({ lesson }) => `lessons/${lesson.lesson_id}.yaml`),
    widget_assets: assets.map(({ asset }) => `assets/${asset.asset_id}.yaml`),
    topic_tests: [],
    mock_exams: [],
    approvals: 'approvals.yaml',
  }));
  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml({
    schema_version: 1,
    approvals: loaded.lessons.map(({ lesson, contentSha256 }) => ({
      target_type: 'lesson',
      target_id: lesson.lesson_id,
      content_sha256: contentSha256,
      approved_by: 'feb-244-reviewer@example.com',
      approved_at: '2026-12-30T12:00:00Z',
      blind_solve_status: 'not_applicable',
      adjudications: [],
    })),
    blind_solve_reviews: [],
  }));
}

function learnerHeaders(label: string) {
  const token = mintTestSessionToken({
    workosUserId: `wos_feb_244_${label}`,
    email: `${label}@example.com`,
  });
  return {
    Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
    'Content-Type': 'application/json',
    Origin: ORIGIN,
  };
}

async function okJson<T>(response: Response): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body as T;
}

function mutateRequest(route: string, headers: HeadersInit, body: unknown, method = 'POST') {
  return new Request(`${ORIGIN}${route}`, { method, headers, body: JSON.stringify(body) });
}

async function openLesson(lessonId: string, headers: HeadersInit) {
  return okJson<SessionStateResponse>(await sessionGet(new Request(
    `${ORIGIN}/api/lesson/session?lessonId=${lessonId}`, { headers }
  )));
}

async function progress(headers: HeadersInit, sessionId: string, action: Record<string, unknown>) {
  return okJson<SessionStateResponse>(await progressPost(mutateRequest(
    '/api/lesson/progress', headers, { sessionId, ...action }
  )));
}

function findSurface(lesson: SessionStateResponse, assetId: string): PersistedSurfaceDTO {
  const surface = lesson.surfaces.find((candidate) => candidate.assetId === assetId);
  expect(surface).toBeDefined();
  return surface!;
}

function expectQuizPrompt(quiz: PersistedSurfaceDTO, prompt: string) {
  expect(quiz.createSurfaceMessage).toMatchObject({
    createSurface: { components: expect.arrayContaining([expect.objectContaining({ prompt })]) },
  });
}

function expectSameProgress(
  before: SessionStateResponse,
  after: SessionStateResponse,
  targetVersion: FixtureVersion = 'after'
) {
  expect(after.sessionId).toBe(before.sessionId);
  expect(after.pinnedContentReleaseId).toBe(release(targetVersion).releaseId);
  expect(after.lessonView).toBe(before.lessonView);
  expect(after.progress).toMatchObject({
    status: before.progress?.status,
    currentBeatIndex: before.progress?.currentBeatIndex,
    completedBeats: before.progress?.completedBeats,
  });
  expect(after.widgetErrors ?? []).toEqual([]);
}

describe('Ticket #244 saved widget state across real Postgres release activation', () => {
  let db: IsolatedTestDatabase;
  let fixtureRoot: string;
  let previousQuiz: ConceptCheckAssetDocument;
  let newQuiz: ConceptCheckAssetDocument;
  let configReference: string;

  async function activate(version: FixtureVersion) {
    const options = release(version);
    await activateRelease({ ...options, databaseUrl: db.connectionString });
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: options.namespace }));
  }

  async function rollback() {
    const { releaseId, namespace, actor } = release('before');
    await rollbackRelease({
      exam: 'ccar-f',
      toReleaseId: releaseId,
      namespace,
      actor,
      reason: 'Return to the reviewed release',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace }));
  }

  beforeAll(async () => {
    const source = await loadContentRelease({ dir: path.resolve('content'), publicOnly: true });
    const authored = source.lessons.flatMap((bundle) => bundle.assets).map(({ asset }) => asset);
    const quiz = authored.find((asset) => asset.asset_id === QUIZ_ASSET);
    const config = authored.find((asset) => asset.asset_id === CONFIG_ASSET);
    if (quiz?.widget_kind !== 'concept_check' || config?.widget_kind !== 'config_inspector') {
      throw new Error('The Quiz 2 and ConfigInspector assets must be present in the public course.');
    }
    const previous = WidgetAssetSchema.parse(parseYaml(await fs.readFile(PRIOR_QUIZ_FILE, 'utf8')));
    if (previous.widget_kind !== 'concept_check') {
      throw new Error('The previous Quiz 2 fixture must be a concept check.');
    }
    previousQuiz = previous;
    newQuiz = quiz;
    const reference = config.reference_solution?.[CONFIG_FILE];
    if (!reference) throw new Error('The ConfigInspector must have a reference solution.');
    configReference = reference;

    db = await createIsolatedTestDatabase('feb_244');
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('DATABASE_URL_UNPOOLED', db.connectionString);
    vi.stubEnv('APP_ORIGIN', ORIGIN);
    await runMigrations({ connectionString: db.connectionString });

    fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-feb-244-'));
    for (const version of ['before', 'after'] as const) {
      const dir = path.join(fixtureRoot, version);
      await fs.mkdir(dir);
      await writeReleaseFixture(dir, source, version);
      await publishRelease({ ...release(version), dir, databaseUrl: db.connectionString });
    }
  });

  afterEach(resetAllTestAdapters);

  afterAll(async () => {
    await closeDbPools();
    vi.unstubAllEnvs();
    if (db) await db.drop();
    if (fixtureRoot) await fs.rm(fixtureRoot, { recursive: true, force: true });
  });

  it('preserves right and wrong Quiz 2 submissions with current explanations and leaves unanswered work unanswered', async () => {
    await activate('before');
    const outcomes = [
      { label: 'correct', option: RIGHT_OPTION, isCorrect: true },
      { label: 'wrong', option: WRONG_OPTION, isCorrect: false },
      { label: 'unanswered', option: null, isCorrect: null },
    ];
    const saved = [];
    for (const outcome of outcomes) {
      const headers = learnerHeaders(outcome.label);
      const started = await openLesson(QUIZ_LESSON, headers);
      await progress(headers, started.sessionId, { action: 'go_to_beat', beatIndex: 3 });
      const opened = await progress(headers, started.sessionId, { action: 'start_quiz', questionIndex: 1 });
      const quiz = findSurface(opened, QUIZ_ASSET);
      expectQuizPrompt(quiz, previousQuiz.prompt_markdown);
      let grading: ConceptCheckGradingResult | null = null;
      if (outcome.option) {
        const response = await okJson<{ result: ConceptCheckGradingResult }>(await rpcPost(mutateRequest(
          '/api/a2ui/rpc', headers, {
            sessionId: started.sessionId,
            surfaceId: quiz.surfaceId,
            submissionId: `old-quiz-${outcome.label}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: outcome.option },
          }
        )));
        grading = response.result;
        expect(grading).toMatchObject({
          selectedOptionId: outcome.option,
          isCorrect: outcome.isCorrect,
          rationale: previousQuiz.server_only.explanation_summary,
        });
      }
      const before = await openLesson(QUIZ_LESSON, headers);
      expect(before.pinnedContentReleaseId).toBe(release('before').releaseId);
      expect(before.quizQuestionIndex).toBe(1);
      saved.push({ headers, before, grading });
    }

    await activate('after');
    for (const { headers, before, grading } of saved) {
      const after = await openLesson(QUIZ_LESSON, headers);
      expectSameProgress(before, after);
      expect(after.quizQuestionIndex).toBe(1);
      const quiz = findSurface(after, QUIZ_ASSET);
      expectQuizPrompt(quiz, newQuiz.prompt_markdown);
      const oldQuiz = findSurface(before, QUIZ_ASSET);
      expect(quiz.revision).toBeGreaterThan(oldQuiz.revision);
      if (grading) {
        expect(quiz.state).toMatchObject({
          selectedOptionId: grading.selectedOptionId,
          grading: {
            submissionId: grading.submissionId,
            scoredAt: grading.scoredAt,
            selectedOptionId: grading.selectedOptionId,
            isCorrect: grading.isCorrect,
            rationale: newQuiz.server_only.explanation_summary,
            perOptionRationales: newQuiz.server_only.per_option_rationales,
          },
        });
        const staleRetry = await rpcPost(mutateRequest('/api/a2ui/rpc', headers, {
          sessionId: before.sessionId,
          surfaceId: oldQuiz.surfaceId,
          submissionId: grading.submissionId,
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: grading.selectedOptionId },
          expectedAuthoredContentSha256: oldQuiz.authoredContentSha256,
          expectedContentReleaseId: before.pinnedContentReleaseId,
        }));
        expect(staleRetry.status).toBe(409);
        expect(await staleRetry.text()).not.toContain(previousQuiz.server_only.explanation_summary);
        const reopened = findSurface(await openLesson(QUIZ_LESSON, headers), QUIZ_ASSET);
        expect(reopened.revision).toBe(quiz.revision);
        expect(reopened.state?.grading).toEqual(quiz.state?.grading);
      } else {
        expect(quiz.state?.grading).toBeNull();
        expect(quiz.state?.selectedOptionId).toBeNull();
        expect(JSON.stringify(quiz)).not.toContain(newQuiz.server_only.explanation_summary);
      }
    }
  });

  it('preserves an answer recorded after the release when an operator rolls back', async () => {
    await activate('before');
    const headers = learnerHeaders('rollback_quiz');
    const started = await openLesson(QUIZ_LESSON, headers);
    await progress(headers, started.sessionId, { action: 'go_to_beat', beatIndex: 3 });
    await progress(headers, started.sessionId, { action: 'start_quiz', questionIndex: 1 });

    await activate('after');
    const after = await openLesson(QUIZ_LESSON, headers);
    const quiz = findSurface(after, QUIZ_ASSET);
    expectQuizPrompt(quiz, newQuiz.prompt_markdown);
    const gradingRequest = {
      sessionId: after.sessionId,
      surfaceId: quiz.surfaceId,
      submissionId: 'answered-after-feb-244-activation',
      fn: 'checkConceptAnswer',
      args: { selectedOptionId: WRONG_OPTION },
      expectedAuthoredContentSha256: quiz.authoredContentSha256,
      expectedContentReleaseId: after.pinnedContentReleaseId,
    };
    const response = await okJson<{ result: ConceptCheckGradingResult; revision: number }>(
      await rpcPost(mutateRequest('/api/a2ui/rpc', headers, gradingRequest))
    );
    expect(response.result).toMatchObject({ isCorrect: false, selectedOptionId: WRONG_OPTION });

    await rollback();
    const rolledBack = await openLesson(QUIZ_LESSON, headers);
    expectSameProgress(after, rolledBack, 'before');
    expect(rolledBack.quizQuestionIndex).toBe(1);
    const restored = findSurface(rolledBack, QUIZ_ASSET);
    expectQuizPrompt(restored, previousQuiz.prompt_markdown);
    expect(restored.revision).toBeGreaterThan(response.revision);
    expect(restored.state).toMatchObject({
      selectedOptionId: WRONG_OPTION,
      grading: {
        submissionId: gradingRequest.submissionId,
        selectedOptionId: WRONG_OPTION,
        isCorrect: false,
        scoredAt: response.result.scoredAt,
        rationale: previousQuiz.server_only.explanation_summary,
      },
    });
    const staleRetry = await rpcPost(mutateRequest('/api/a2ui/rpc', headers, gradingRequest));
    expect(staleRetry.status).toBe(409);
    expect(await staleRetry.text()).not.toContain(newQuiz.server_only.explanation_summary);
    const reopened = findSurface(await openLesson(QUIZ_LESSON, headers), QUIZ_ASSET);
    expect(reopened.revision).toBe(restored.revision);
    expect(reopened.state?.grading).toEqual(restored.state?.grading);
  });

  it('keeps schema drafts and notes, recomputes settled checks, and leaves an edited draft unchecked', async () => {
    await activate('before');
    const saved = [];
    const cases = [
      { label: 'any_of', keyword: 'anyOf', editAfterValidation: false },
      { label: 'one_of', keyword: 'oneOf', editAfterValidation: false },
      { label: 'stale', keyword: 'anyOf', editAfterValidation: true },
    ];
    for (const testCase of cases) {
      const { label, keyword, editAfterValidation } = testCase;
      const headers = learnerHeaders(label);
      const started = await openLesson(CONFIG_LESSON, headers);
      const step = await progress(headers, started.sessionId, { action: 'go_to_beat', beatIndex: 2 });
      const widget = findSurface(step, CONFIG_ASSET);
      const schema = JSON.parse(configReference);
      schema.input_schema.properties.covered_regions.items = {
        [keyword]: [{ type: 'string' }, { type: 'integer' }],
      };
      let draftFiles = { [CONFIG_FILE]: JSON.stringify(schema, null, 2) };
      const notes = `Learner notes for ${label}`;
      const surfaceRoute = `/api/a2ui/surfaces/${encodeURIComponent(widget.surfaceId)}/state`;
      const saveDraft = async (expectedRevision: number) => okJson(await surfacePatch(
        mutateRequest(surfaceRoute, headers, {
          sessionId: started.sessionId,
          expectedRevision,
          patch: { draftFiles, notes },
        }, 'PATCH'),
        { params: Promise.resolve({ surfaceId: widget.surfaceId }) }
      ));
      await saveDraft(widget.revision);
      const checked = await okJson<{ result: ConfigValidationResult; revision: number }>(await rpcPost(mutateRequest(
        '/api/a2ui/rpc', headers, {
          sessionId: started.sessionId,
          surfaceId: widget.surfaceId,
          submissionId: `old-config-${label}`,
          fn: 'validateConfig',
          args: { files: draftFiles, beatId: CONFIG_BEAT },
        }
      )));
      expect(checked.result).toMatchObject({ valid: true, passed: true, diagnostics: [] });
      if (editAfterValidation) {
        schema.input_schema.properties.covered_regions.items = {
          oneOf: [{ type: 'string' }, { type: 'integer' }],
        };
        draftFiles = { [CONFIG_FILE]: JSON.stringify(schema, null, 2) };
        await saveDraft(checked.revision);
      }
      const before = await openLesson(CONFIG_LESSON, headers);
      expect(before.pinnedContentReleaseId).toBe(release('before').releaseId);
      expect(findSurface(before, CONFIG_ASSET).state?.validationStale).toBe(editAfterValidation);
      saved.push({ headers, before, draftFiles, notes, testCase });
    }

    await activate('after');
    const migrated = [];
    for (const { headers, before, draftFiles, notes, testCase } of saved) {
      const after = await openLesson(CONFIG_LESSON, headers);
      expectSameProgress(before, after);
      const widget = findSurface(after, CONFIG_ASSET);
      expect(widget.revision).toBeGreaterThan(findSurface(before, CONFIG_ASSET).revision);
      expect(widget.state).toMatchObject({ draftFiles, notes });
      migrated.push({ headers, after, draftFiles, notes, testCase });
      const result = widget.state?.lastValidation as ConfigValidationResult | null;
      if (testCase.editAfterValidation) {
        expect(result).toBeNull();
        expect(widget.state?.diagnostics).toEqual([]);
        continue;
      }
      expect(widget.state?.validationStale).toBe(false);
      const valid = testCase.keyword === 'anyOf';
      expect(result).toMatchObject({ valid, passed: valid, beatId: CONFIG_BEAT });
      if (valid) {
        expect(result?.diagnostics).toEqual([]);
      } else {
        expect(result?.diagnostics).toEqual([expect.objectContaining({
          fileId: CONFIG_FILE,
          severity: 'error',
          message: expect.stringMatching(/covered regions|oneOf/i),
        })]);
      }
    }

    await rollback();
    for (const { headers, after, draftFiles, notes, testCase } of migrated) {
      const rolledBack = await openLesson(CONFIG_LESSON, headers);
      expectSameProgress(after, rolledBack, 'before');
      const restored = findSurface(rolledBack, CONFIG_ASSET);
      expect(restored.revision).toBeGreaterThan(findSurface(after, CONFIG_ASSET).revision);
      expect(restored.state).toMatchObject({ draftFiles, notes });
      const result = restored.state?.lastValidation as ConfigValidationResult | null;
      if (testCase.editAfterValidation) {
        expect(result).toBeNull();
      } else {
        expect(result).toMatchObject({ valid: true, passed: true, diagnostics: [] });
      }
    }
  });
});
