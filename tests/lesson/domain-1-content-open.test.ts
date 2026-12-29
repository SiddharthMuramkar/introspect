import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { loadContentRelease, type LoadedLessonBundle } from '@/lib/content/loader';
import {
  evaluateLessonExamWords,
  findExamWordOccurrencesInText,
} from '@/lib/content/qa/exam-words';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { ConceptCheckGradingResult, SessionStateResponse } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { CURATED_CORPUS_MANIFEST, EXAM_GUIDE_V1_2_PDF_URL } from '@/lib/pinecone/corpus-manifest';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { TOKENS_AS_COST_RE } from '../helpers/price-tokens';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const PUBLIC_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

const EXPECTED_DOMAIN_1_LESSON_TITLES: Record<string, string> = {
  'topic-1-1-lesson-1': 'How an agent knows when to stop',
  'topic-1-1-lesson-2': 'Step through a loop and break it on purpose',
  'topic-1-2-lesson-1': 'One coordinator, several specialists',
  'topic-1-2-lesson-2': 'Give each subagent exactly what it needs',
  'topic-1-2-lesson-3': 'Lab: run a research team of agents',
  'topic-1-3-lesson-1': "Make a rule the agent can't skip",
  'topic-1-3-lesson-2': 'Block or fix a tool call with hooks',
  'topic-1-3-lesson-3': "Lab: stop a booking your agent shouldn't make",
  'topic-1-4-lesson-1': 'Pick the simplest way to split the work',
  'topic-1-4-lesson-2': 'Resume, fork or restart a session',
};

const EXPECTED_DOMAIN_1_TOPIC_TITLES: Record<string, string> = {
  'topic-1-1': 'How agents loop',
  'topic-1-2': 'Teams of agents',
  'topic-1-3': "Rules an agent can't skip",
  'topic-1-4': 'Splitting up work and picking it up later',
};

// deterministic, probabilistic, orthogonal, brittle and DAG are checked per Lesson by the
// exam-word rule (#104): at most once, next to a plain explanation.
const BANNED_LEARNER_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: 'canonical', re: /\bcanonical(?:ly)?\b/i },
  { name: '$0', re: /\$0\b/ },
  { name: 'archetype', re: /\barchetype\b/i },
  { name: 'tokens-as-cost', re: TOKENS_AS_COST_RE },
  { name: 'version number', re: /\bv\d+\.\d+(?:\.\d+)?\b/i },
  { name: 'TS X.Y', re: /\bTS\s*\d+\.\d+\b/ },
  { name: 'Stage', re: /\bStage\b/ },
  { name: 'internal ID', re: /\b(?:beat_|asset_d|chk_d|opt_|topic-\d)/i },
];

describe('Ticket #68 — Exam Domain 1 learner content, quizzes & real-Postgres open check', () => {
  let db: IsolatedTestDatabase;
  let tmpDir: string;
  let d1Bundles: LoadedLessonBundle[] = [];
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    const loadedPublic = await loadContentRelease({
      dir: PUBLIC_DIR,
      publicOnly: true,
      requireApprovals: false,
    });
    d1Bundles = loadedPublic.lessons.filter((l) => l.lesson.topic_id.startsWith('topic-1-'));

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t68-d1-'));
    await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });

    const d1Syllabus = {
      ...loadedPublic.syllabus,
      syllabus_scope: 'subset',
      exam_domains: loadedPublic.syllabus.exam_domains.filter((d) => d.domain_id === 'd1'),
      task_statements: loadedPublic.syllabus.task_statements.filter((ts) => ts.domain_id === 'd1'),
      topics: loadedPublic.syllabus.topics.filter((t) => t.domain_id === 'd1'),
    };
    await fs.writeFile(path.join(tmpDir, 'syllabus.yaml'), stringifyYaml(d1Syllabus), 'utf8');
    await fs.rm(path.join(tmpDir, 'lessons'), { recursive: true, force: true });
    await fs.rm(path.join(tmpDir, 'assets'), { recursive: true, force: true });
    await fs.mkdir(path.join(tmpDir, 'lessons/domain-1'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'assets/domain-1'), { recursive: true });
    await fs.cp(path.join(PUBLIC_DIR, 'lessons/domain-1'), path.join(tmpDir, 'lessons/domain-1'), {
      recursive: true,
    });
    await fs.cp(path.join(PUBLIC_DIR, 'assets/domain-1'), path.join(tmpDir, 'assets/domain-1'), {
      recursive: true,
    });

    const manifestPath = path.join(tmpDir, 'release-manifest.yaml');
    const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    manifest.version_label = 't68-d1-test-release';
    manifest.lessons = loadedPublic.manifest.lessons.filter((p) => p.startsWith('lessons/domain-1/'));
    manifest.widget_assets = loadedPublic.manifest.widget_assets.filter((p) =>
      p.startsWith('assets/domain-1/')
    );
    await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

    const tmpLoaded = await loadContentRelease({ dir: tmpDir, requireApprovals: false });
    const approvalsPath = path.join(tmpDir, 'approvals.yaml');
    const approvalsDoc = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
      approvals: Array<Record<string, unknown>>;
    };
    approvalsDoc.approvals = approvalsDoc.approvals.filter((a) => a.target_type !== 'lesson');
    for (const bundle of tmpLoaded.lessons) {
      approvalsDoc.approvals.push({
        target_type: 'lesson',
        target_id: bundle.lesson.lesson_id,
        content_sha256: bundle.contentSha256,
        approved_by: 'curriculum-reviewer@introspect.local',
        approved_at: '2026-12-25T06:00:00Z',
        adjudications: [],
      });
    }
    await fs.writeFile(approvalsPath, stringifyYaml(approvalsDoc), 'utf8');

    db = await createIsolatedTestDatabase('t68_d1');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: tmpDir,
      releaseId: 'rel-t68-d1',
      namespace: 'ns-t68-d1',
      actor: 't68-test',
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });
    await activateRelease({
      releaseId: 'rel-t68-d1',
      namespace: 'ns-t68-d1',
      actor: 't68-test',
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    await closeDbPools();
    if (db) await db.drop();
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
  });

  it('enforces Domain 1 Topic titles, Lesson titles, 60-120 word steps, 1 widget/step, unique Concept Checks, 3 new quizzes, and 0 banned words', async () => {
    const loadedPublic = await loadContentRelease({
      dir: PUBLIC_DIR,
      publicOnly: true,
      requireApprovals: false,
    });

    for (const [topicId, expectedTitle] of Object.entries(EXPECTED_DOMAIN_1_TOPIC_TITLES)) {
      const topic = loadedPublic.syllabus.topics.find((t) => t.topic_id === topicId);
      expect(topic?.learner_title).toBe(expectedTitle);
    }

    expect(d1Bundles).toHaveLength(10);

    for (const bundle of d1Bundles) {
      const { lesson, assets } = bundle;
      const isGold = lesson.lesson_id === 'topic-1-1-lesson-1';
      expect(lesson.learner_title).toBe(EXPECTED_DOMAIN_1_LESSON_TITLES[lesson.lesson_id]);
      expect(lesson.teaching_beats).toHaveLength(4);
      expect(lesson.quiz_asset_ids).toHaveLength(3);

      const lessonTexts = [
        lesson.learner_title ?? '',
        ...lesson.teaching_beats.flatMap((beat) =>
          beat.learner
            ? [
                beat.learner.title,
                beat.learner.explain,
                beat.learner.try_it,
                beat.learner.opener,
                ...beat.learner.starters,
              ]
            : []
        ),
      ];
      expect(
        evaluateLessonExamWords(
          lessonTexts.map((text) => ({ field: lesson.lesson_id, text }))
        ).violations,
        `${lesson.lesson_id} exam words`
      ).toEqual([]);

      const assetById = new Map(assets.map((a) => [a.asset.asset_id, a.asset]));
      const seenStepConceptChecks = new Set<string>();

      for (const beat of lesson.teaching_beats) {
        expect(beat.asset_ids, `${lesson.lesson_id}/${beat.beat_id}`).toHaveLength(1);
        const stepAsset = assetById.get(beat.asset_ids[0]);
        expect(stepAsset, `${lesson.lesson_id}/${beat.beat_id} asset`).toBeDefined();
        if (stepAsset?.widget_kind === 'concept_check') {
          expect(seenStepConceptChecks.has(stepAsset.asset_id)).toBe(false);
          seenStepConceptChecks.add(stepAsset.asset_id);
        }

        expect(beat.learner, `${lesson.lesson_id}/${beat.beat_id} learner`).toBeDefined();
        const learner = beat.learner!;
        expect(learner.title.length).toBeLessThanOrEqual(60);
        const words = learner.explain.trim().split(/\s+/).filter(Boolean).length;
        expect(words, `${lesson.lesson_id}/${beat.beat_id} word count`).toBeGreaterThanOrEqual(60);
        expect(words, `${lesson.lesson_id}/${beat.beat_id} word count`).toBeLessThanOrEqual(120);
        expect(learner.starters).toHaveLength(3);

        if (!isGold) {
          const learnerTexts = [
            lesson.learner_title ?? '',
            learner.title,
            learner.explain,
            learner.try_it,
            learner.opener,
            ...learner.starters,
          ];
          for (const text of learnerTexts) {
            for (const bp of BANNED_LEARNER_PATTERNS) {
              expect(
                bp.re.test(text),
                `${lesson.lesson_id}/${beat.beat_id} matched banned "${bp.name}": ${text}`
              ).toBe(false);
            }
            expect(
              /\bharness\b/i.test(text),
              `${lesson.lesson_id}/${beat.beat_id} unexplained harness`
            ).toBe(false);
          }
        }
      }

      if (!isGold) {
        for (const qid of lesson.quiz_asset_ids ?? []) {
          const quiz = assetById.get(qid);
          expect(quiz?.widget_kind).toBe('concept_check');
          if (quiz?.widget_kind === 'concept_check') {
            expect(quiz.covers_beat_id).toBeTruthy();
            const quizTexts = [
              quiz.title,
              quiz.prompt_markdown,
              ...quiz.options.map((o) => o.label),
              ...Object.values(quiz.server_only.per_option_rationales),
              quiz.server_only.explanation_summary,
            ];
            for (const text of quizTexts) {
              for (const bp of BANNED_LEARNER_PATTERNS) {
                expect(
                  bp.re.test(text),
                  `${qid} matched banned "${bp.name}": ${text}`
                ).toBe(false);
              }
              expect(
                findExamWordOccurrencesInText(text),
                `${qid} uses an exam word`
              ).toEqual([]);
            }
          }
        }
      }
    }
  });

  it('opens all 10 Domain 1 Lessons against real Postgres with 0 widgetErrors, 0 LithosAI calls, all 4 steps + openers, and 3/3 graded quiz questions', async () => {
    const chunks: RetrievedChunk[] = CURATED_CORPUS_MANIFEST.map((entry) => ({
      id: `${entry.docSlug}#overview#000`,
      score: null,
      chunkText: `${entry.docTitle} official reference overview.`,
      headingPath: `${entry.docTitle} > Overview`,
      sectionKey: `${entry.docSlug}#overview`,
      docSlug: entry.docSlug,
      sourcePortal: entry.sourcePortal,
      examDomains: entry.examDomains,
      taskStatements: entry.taskStatements,
      productArea: entry.productArea,
      scopeStatus: entry.scopeStatus,
      symbols: [],
      citationUrl:
        entry.kind === 'exam_guide_pdf'
          ? `${EXAM_GUIDE_V1_2_PDF_URL}#page=5`
          : `${entry.canonicalUrl}#overview`,
      docTitle: entry.docTitle,
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    }));
    chunks.push({
      id: 'exam-guide/ccar-f-v1.2#page-25-exercise-1-build-a-multi-tool-agent-with#000',
      score: null,
      chunkText: 'Exercise 1: Build a multi-tool agent with hooks and escalation.',
      headingPath: 'Exam Guide > Exercise 1',
      sectionKey: 'exam-guide/ccar-f-v1.2#page-25-exercise-1-build-a-multi-tool-agent-with',
      docSlug: 'exam-guide/ccar-f-v1.2',
      sourcePortal: 'exam_guide',
      examDomains: ['d1'],
      taskStatements: ['1.4', '1.5'],
      productArea: 'exam-guide',
      scopeStatus: 'core',
      symbols: [],
      citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=25`,
      docTitle: 'Claude Certified Architect – Foundations Exam Guide (v1.2)',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
      pdfPage: 25,
    });

    let lithosCalls = 0;
    setPineconeAdapter(createInMemoryPineconeAdapter(chunks, { namespace: 'ns-t68-d1' }));
    setLithosAdapter({
      fetch: async () => {
        lithosCalls += 1;
        throw new Error('LithosAI should never be called when opening steps or grading quizzes');
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t68_d1_all10',
      email: 'd1all10@example.com',
    });
    const cookie = `${TEST_SESSION_COOKIE_NAME}=${token}`;

    const extractMessageText = (parts: unknown): string => {
      if (!Array.isArray(parts)) return '';
      return parts
        .filter((p): p is { type: string; text: string } => typeof p === 'object' && p !== null && (p as { type?: unknown }).type === 'text' && typeof (p as { text?: unknown }).text === 'string')
        .map((p) => p.text)
        .join('');
    };

    for (const bundle of d1Bundles) {
      const lid = bundle.lesson.lesson_id;

      const openRes = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${lid}`, {
          headers: { Cookie: cookie },
        })
      );
      expect(openRes.status, `GET ${lid}`).toBe(200);
      const opened = (await openRes.json()) as SessionStateResponse;

      expect(opened.lessonLearnerTitle).toBe(EXPECTED_DOMAIN_1_LESSON_TITLES[lid]);
      expect(opened.beats).toHaveLength(4);
      expect(opened.widgetErrors ?? [], `${lid} step 1 widgetErrors`).toEqual([]);
      expect(opened.surfaces.some((s) => s.assetId === opened.beats![0].assetIds[0])).toBe(true);
      expect(opened.messages).toHaveLength(1);
      expect(opened.messages[0].role).toBe('assistant');
      expect(extractMessageText(opened.messages[0].parts)).toBe(opened.beats![0].learner?.opener);

      // Step through beats 2..4
      for (let idx = 1; idx < 4; idx++) {
        const beat = opened.beats![idx];
        const goRes = await progressPost(
          new Request(`${APP_ORIGIN}/api/lesson/progress`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: APP_ORIGIN,
              Cookie: cookie,
            },
            body: JSON.stringify({
              sessionId: opened.sessionId,
              action: 'go_to_beat',
              beatIndex: idx,
            }),
          })
        );
        expect(goRes.status, `${lid} step ${idx + 1}`).toBe(200);
        const goBody = (await goRes.json()) as {
          surfaces?: Array<{ assetId?: string | null }>;
          widgetErrors?: unknown[];
          messages?: Array<{ role: string; parts: unknown }>;
        };
        expect(goBody.widgetErrors ?? [], `${lid} step ${idx + 1} widgetErrors`).toEqual([]);
        expect(goBody.surfaces?.some((s) => s.assetId === beat.assetIds[0])).toBe(true);
        const latestMsg = goBody.messages?.[goBody.messages.length - 1];
        expect(latestMsg?.role).toBe('assistant');
        expect(extractMessageText(latestMsg?.parts)).toBe(beat.learner?.opener);
      }

      // Open quiz & grade all 3 quiz questions
      const startQuizRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookie,
          },
          body: JSON.stringify({
            sessionId: opened.sessionId,
            action: 'start_quiz',
          }),
        })
      );
      expect(startQuizRes.status, `${lid} start_quiz`).toBe(200);
      const quizBody = (await startQuizRes.json()) as {
        quizQuestions?: Array<{ assetId: string; surfaceId: string; coversBeatId: string }>;
        widgetErrors?: unknown[];
      };
      expect(quizBody.widgetErrors ?? [], `${lid} quiz widgetErrors`).toEqual([]);
      expect(quizBody.quizQuestions).toHaveLength(3);

      for (let qi = 0; qi < quizBody.quizQuestions!.length; qi++) {
        const qq = quizBody.quizQuestions![qi];
        const authored = bundle.assets.find((a) => a.asset.asset_id === qq.assetId)?.asset;
        expect(authored?.widget_kind).toBe('concept_check');
        if (authored?.widget_kind !== 'concept_check') continue;

        const gradeRes = await rpcPost(
          new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: APP_ORIGIN,
              Cookie: cookie,
            },
            body: JSON.stringify({
              sessionId: opened.sessionId,
              surfaceId: qq.surfaceId,
              submissionId: `sub_t68_${lid}_q${qi + 1}`,
              fn: 'checkConceptAnswer',
              args: { selectedOptionId: authored.server_only.correct_option_ids[0] },
            }),
          })
        );
        expect(gradeRes.status, `${lid} quiz ${qi + 1} grade`).toBe(200);
        const graded = (await gradeRes.json()) as { result: ConceptCheckGradingResult };
        expect(graded.result.isCorrect).toBe(true);
        expect(Object.keys(graded.result.perOptionRationales ?? {})).toHaveLength(4);
      }

      const compRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookie,
          },
          body: JSON.stringify({
            sessionId: opened.sessionId,
            action: 'complete_lesson',
          }),
        })
      );
      expect(compRes.status, `${lid} complete_lesson`).toBe(200);
    }

    expect(lithosCalls).toBe(0);
  });
});
