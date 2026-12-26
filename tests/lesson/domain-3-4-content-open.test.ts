import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { loadContentRelease } from '@/lib/content/loader';
import { getPublicLesson } from '@/lib/content/projections';
import { evaluateLessonExamWords } from '@/lib/content/qa/exam-words';
import { validateContentRelease } from '@/lib/content/qa/validator';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { PersistedSurfaceDTO, SessionStateResponse } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');

const EXPECTED_TOPIC_TITLES: Record<string, string> = {
  'topic-3-1': 'CLAUDE.md, rules and settings',
  'topic-3-2': 'Slash commands and skills',
  'topic-3-3': 'Planning and refining',
  'topic-3-4': 'Claude Code in CI',
  'topic-4-1': 'Clear instructions and examples',
  'topic-4-2': 'Reliable structured output',
  'topic-4-3': 'Batch processing',
  'topic-4-4': 'Independent review',
};

const EXPECTED_LESSON_TITLES: Record<string, string> = {
  'topic-3-1-lesson-1': 'Where CLAUDE.md files go and what each is for',
  'topic-3-1-lesson-2': 'Load rules only for the files they cover',
  'topic-3-1-lesson-3': "Settings the agent can't ignore",
  'topic-3-2-lesson-1': 'Slash command or skill?',
  'topic-3-2-lesson-2': 'Lab: fix a messy Claude Code setup',
  'topic-3-3-lesson-1': 'When to plan first and when to just do it',
  'topic-3-3-lesson-2': 'Get better code with examples and tests',
  'topic-3-4-lesson-1': 'Run Claude Code in your CI pipeline',
  'topic-3-4-lesson-2': 'Set up automatic code review',
  'topic-4-1-lesson-1': 'Say exactly what counts',
  'topic-4-1-lesson-2': 'Teach the tricky cases with examples',
  'topic-4-2-lesson-1': 'Get JSON you can rely on',
  'topic-4-2-lesson-2': 'Check the answer, then retry with a reason',
  'topic-4-2-lesson-3': 'Lab: pull clean data out of messy documents',
  'topic-4-3-lesson-1': 'When a 24-hour batch is the right choice',
  'topic-4-4-lesson-1': "Don't let Claude mark its own homework",
};

// Matches Domain 2/5 banned learner-copy rules (intentionally omitting "Stage"
// because ScenarioWalkthrough steps legitimately refer to "Stage 1" / "Stage 2").
const BANNED_LEARNER_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: 'deterministic', re: /deterministic/i },
  { name: 'probabilistic', re: /probabilistic/i },
  { name: 'canonical', re: /canonical/i },
  { name: 'orthogonal', re: /orthogonal/i },
  { name: 'brittle', re: /brittle/i },
  { name: 'harness', re: /\bharness\b/i },
  { name: '$0', re: /(?<!\w)\$0(?![\d,])/ },
  { name: 'DAG', re: /\bDAG\b/ },
  { name: 'archetype', re: /\barchetype\b/i },
  { name: 'tokens-as-cost', re: /\b(?:\$0|0)\s+tokens?\b|\btokens?\s+(?:cost|burn|used|spent|billed|per\s+turn|quota|budget)\b|\btoken\s+(?:cost|burn|quota|budget|limit|usage)\b/i },
  { name: 'version', re: /\bv\d+\.\d+(?:\.\d+)?\b/i },
  { name: 'TS_id', re: /\bTS\s+[1-5]\./ },
  { name: 'internal_id', re: /\b(?:beat_\d|asset_d\d|topic-\d-\d|chk_d\d|opt_[a-z0-9]{6,})\b/ },
  { name: 'synced', re: /\bsynced\b/i },
];

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

// Step text may use these once per Lesson, next to a plain explanation (checked with
// evaluateLessonExamWords below). Quiz text may not use them at all.
const EXPLAINED_ONCE_IN_STEPS = new Set(['deterministic', 'probabilistic']);

function assertNoBannedWords(label: string, text: string, allowed = new Set<string>()): void {
  for (const { name, re } of BANNED_LEARNER_PATTERNS) {
    if (allowed.has(name)) continue;
    const match = re.exec(text);
    expect(match, `${label} matched banned rule "${name}": "${match?.[0] ?? ''}"`).toBeNull();
  }
}

describe('Exam Domains 3 & 4 learner text, quizzes & real-Postgres open verification', () => {
  it('satisfies all Domain 3 & 4 learner-title, word-count, widget, quiz & banned-word rules and passes public content validation', async () => {
    const loaded = await loadContentRelease({ dir: PUBLIC_CONTENT_DIR, publicOnly: true });

    for (const [topicId, expectedTitle] of Object.entries(EXPECTED_TOPIC_TITLES)) {
      const topic = loaded.syllabus.topics.find((t) => t.topic_id === topicId);
      expect(topic?.learner_title).toBe(expectedTitle);
    }

    const d34Lessons = loaded.lessons.filter(
      (l) => l.lesson.lesson_id.startsWith('topic-3-') || l.lesson.lesson_id.startsWith('topic-4-')
    );
    expect(d34Lessons).toHaveLength(16);

    for (const bundle of d34Lessons) {
      const { lesson } = bundle;
      const assetById = new Map(bundle.assets.map((a) => [a.asset.asset_id, a.asset]));

      expect(lesson.learner_title).toBe(EXPECTED_LESSON_TITLES[lesson.lesson_id]);
      assertNoBannedWords(`${lesson.lesson_id}.learner_title`, lesson.learner_title ?? '');

      expect(lesson.teaching_beats).toHaveLength(4);
      const seenStepConceptChecks = new Set<string>();

      for (const beat of lesson.teaching_beats) {
        expect(beat.asset_ids).toHaveLength(1);
        const stepAsset = assetById.get(beat.asset_ids[0]);
        expect(stepAsset).toBeDefined();
        if (stepAsset?.widget_kind === 'concept_check') {
          expect(seenStepConceptChecks.has(stepAsset.asset_id)).toBe(false);
          seenStepConceptChecks.add(stepAsset.asset_id);
        }

        expect(beat.learner).toBeDefined();
        const learner = beat.learner!;
        expect(learner.title.length).toBeLessThanOrEqual(60);

        const wc = countWords(learner.explain);
        expect(
          wc,
          `${lesson.lesson_id}/${beat.beat_id} explain word count=${wc}`
        ).toBeGreaterThanOrEqual(60);
        expect(
          wc,
          `${lesson.lesson_id}/${beat.beat_id} explain word count=${wc}`
        ).toBeLessThanOrEqual(120);
        expect(learner.starters).toHaveLength(3);

        assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.title`, learner.title);
        assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.explain`, learner.explain, EXPLAINED_ONCE_IN_STEPS);
        assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.try_it`, learner.try_it);
        assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.opener`, learner.opener);
        learner.starters.forEach((s, i) =>
          assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.starters[${i}]`, s)
        );
      }

      const examWords = evaluateLessonExamWords(
        lesson.teaching_beats.map((b) => ({
          field: `${lesson.lesson_id}/${b.beat_id}.explain`,
          text: b.learner?.explain ?? '',
        }))
      );
      expect(examWords.violations).toEqual([]);

      expect(lesson.quiz_asset_ids).toHaveLength(3);
      for (const qid of lesson.quiz_asset_ids!) {
        const qa = assetById.get(qid);
        expect(qa?.widget_kind).toBe('concept_check');
        if (qa?.widget_kind === 'concept_check') {
          expect(qa.covers_beat_id).toBeTruthy();
          assertNoBannedWords(`${qid}.title`, qa.title);
          assertNoBannedWords(`${qid}.prompt_markdown`, qa.prompt_markdown);
          qa.options.forEach((opt, i) =>
            assertNoBannedWords(`${qid}.options[${i}]`, `${opt.label} ${opt.detail ?? ''}`)
          );
          for (const [oid, rationale] of Object.entries(qa.server_only.per_option_rationales)) {
            assertNoBannedWords(`${qid}.rationale.${oid}`, rationale);
          }
          assertNoBannedWords(`${qid}.explanation_summary`, qa.server_only.explanation_summary);
        }
      }
    }

    const qaReport = await validateContentRelease({
      publicDir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
    });
    expect(qaReport.ok).toBe(true);
    expect(qaReport.blockers).toHaveLength(0);
    expect(qaReport.warnings.filter((w) => !w.code.startsWith('GUESSING_'))).toHaveLength(0);
  });

  describe('Real-Postgres open & step-through across all 16 Domain 3 & 4 Lessons', () => {
    let db: IsolatedTestDatabase | undefined;
    let tmpPubDir: string | undefined;
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
      APP_ORIGIN: process.env.APP_ORIGIN,
    };

    beforeAll(async () => {
      db = await createIsolatedTestDatabase('d3_d4_content_open');
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;
      process.env.APP_ORIGIN = APP_ORIGIN;
      await runMigrations({ connectionString: db.connectionString });

      tmpPubDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-d3-d4-open-'));
      const fullManifest = parseYaml(
        await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'release-manifest.yaml'), 'utf8')
      ) as { lessons: string[]; widget_assets: string[] };
      const d34Lessons = fullManifest.lessons.filter(
        (p) => p.includes('domain-3/') || p.includes('domain-4/')
      );
      const d34Assets = fullManifest.widget_assets.filter(
        (p) => p.includes('domain-3/') || p.includes('domain-4/')
      );

      const fullSyllabus = parseYaml(
        await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
      ) as {
        exam_domains: Array<{ domain_id: string }>;
        task_statements: Array<{ domain_id: string }>;
        topics: Array<{ domain_id: string }>;
        [k: string]: unknown;
      };
      const isD34 = (row: { domain_id: string }) => row.domain_id === 'd3' || row.domain_id === 'd4';
      const d34Syllabus = {
        ...fullSyllabus,
        syllabus_scope: 'subset',
        exam_domains: fullSyllabus.exam_domains.filter(isD34),
        task_statements: fullSyllabus.task_statements.filter(isD34),
        topics: fullSyllabus.topics.filter(isD34),
      };
      await fs.writeFile(path.join(tmpPubDir, 'syllabus.yaml'), stringifyYaml(d34Syllabus), 'utf8');
      await fs.mkdir(path.join(tmpPubDir, 'lessons/domain-3'), { recursive: true });
      await fs.mkdir(path.join(tmpPubDir, 'lessons/domain-4'), { recursive: true });
      await fs.mkdir(path.join(tmpPubDir, 'assets/domain-3'), { recursive: true });
      await fs.mkdir(path.join(tmpPubDir, 'assets/domain-4'), { recursive: true });
      for (const rel of d34Lessons) {
        await fs.copyFile(path.join(PUBLIC_CONTENT_DIR, rel), path.join(tmpPubDir, rel));
      }
      for (const rel of d34Assets) {
        await fs.copyFile(path.join(PUBLIC_CONTENT_DIR, rel), path.join(tmpPubDir, rel));
      }

      const subsetManifest = {
        schema_version: 1,
        version_label: 'ccar-f-v1.2-d34-test',
        pinecone_namespace: 'cca-f-knowledge-v1-2',
        corpus_version: '2026-12-23',
        syllabus: 'syllabus.yaml',
        lessons: d34Lessons,
        widget_assets: d34Assets,
        topic_tests: [],
        mock_exams: [],
        approvals: 'approvals.yaml',
      };
      await fs.writeFile(
        path.join(tmpPubDir, 'release-manifest.yaml'),
        stringifyYaml(subsetManifest),
        'utf8'
      );

      const preloaded = await loadContentRelease({ dir: tmpPubDir, requireApprovals: false });
      const approvals = {
        schema_version: 1,
        approvals: preloaded.lessons.map((b) => ({
          target_type: 'lesson',
          target_id: b.lesson.lesson_id,
          content_sha256: b.contentSha256,
          approved_by: 'd34-test@introspect.internal',
          approved_at: '2026-12-25T10:45:00Z',
          blind_solve_status: 'not_applicable',
          adjudications: [],
        })),
        blind_solve_reviews: [],
      };
      await fs.writeFile(path.join(tmpPubDir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');

      await publishRelease({
        dir: tmpPubDir,
        releaseId: 'rel-d34-open-test',
        namespace: 'cca-f-knowledge-v1-2',
        actor: 'd34-test',
        databaseUrl: db.connectionString,
      });
      await activateRelease({
        releaseId: 'rel-d34-open-test',
        namespace: 'cca-f-knowledge-v1-2',
        actor: 'd34-test',
        databaseUrl: db.connectionString,
      });
    }, 30_000);

    afterEach(() => {
      resetAllTestAdapters();
    });

    afterAll(async () => {
      for (const [key, prev] of Object.entries(prevEnv)) {
        if (prev === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = prev;
        }
      }
      try {
        await closeDbPools();
      } finally {
        try {
          if (tmpPubDir) {
            await fs.rm(tmpPubDir, { recursive: true, force: true });
          }
        } finally {
          if (db) {
            await db.drop();
          }
        }
      }
    });

    it('opens all 16 Domain 3 & 4 Lessons, steps through all 4 steps + 3-question quiz with zero widgetErrors and zero LithosAI calls', async () => {
      let lithosCalls = 0;
      setLithosAdapter({
        fetch: async () => {
          lithosCalls += 1;
          throw new Error('LithosAI must not be called while opening Lessons or quizzes');
        },
      });
      setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'cca-f-knowledge-v1-2' }));

      const token = mintTestSessionToken({
        workosUserId: 'wos_d34_open',
        email: 'd34-open@example.com',
      });
      const cookie = `${TEST_SESSION_COOKIE_NAME}=${token}`;

      const pool = await getDbPool();
      for (const [lessonId, expectedTitle] of Object.entries(EXPECTED_LESSON_TITLES)) {
        const publicLesson = await getPublicLesson(pool, lessonId);
        expect(publicLesson?.learnerTitle).toBe(expectedTitle);

        const openRes = await sessionGet(
          new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${lessonId}`, {
            method: 'GET',
            headers: { cookie },
          })
        );
        expect(openRes.status).toBe(200);
        const sessionState = (await openRes.json()) as SessionStateResponse;
        expect(sessionState.lessonId).toBe(lessonId);
        expect(sessionState.lessonLearnerTitle).toBe(expectedTitle);
        expect(sessionState.beats).toHaveLength(4);

        let surfaces: PersistedSurfaceDTO[] = sessionState.surfaces;
        let messages = sessionState.messages;
        let widgetErrors = sessionState.widgetErrors ?? [];

        for (let stepIdx = 0; stepIdx < 4; stepIdx++) {
          if (stepIdx > 0) {
            const stepRes = await progressPost(
              new Request(`${APP_ORIGIN}/api/lesson/progress`, {
                method: 'POST',
                headers: {
                  cookie,
                  origin: APP_ORIGIN,
                  'content-type': 'application/json',
                },
                body: JSON.stringify({
                  sessionId: sessionState.sessionId,
                  action: 'go_to_beat',
                  beatIndex: stepIdx,
                }),
              })
            );
            expect(stepRes.status).toBe(200);
            const stepBody = (await stepRes.json()) as {
              surfaces?: PersistedSurfaceDTO[];
              messages?: SessionStateResponse['messages'];
              widgetErrors?: SessionStateResponse['widgetErrors'];
            };
            if (stepBody.surfaces) surfaces = stepBody.surfaces;
            if (stepBody.messages) messages = stepBody.messages;
            widgetErrors = stepBody.widgetErrors ?? [];
          }

          const beat = sessionState.beats![stepIdx];
          expect(beat.learner).toBeDefined();
          expect(beat.assetIds).toHaveLength(1);
          expect(widgetErrors).toHaveLength(0);

          const expectedAssetId = beat.assetIds[0];
          const openSurface = surfaces.find((s) => s.assetId === expectedAssetId);
          expect(
            openSurface,
            `${lessonId} step ${stepIdx + 1} missing widget ${expectedAssetId}`
          ).toBeDefined();

          const hasOpener = messages.some((m) => {
            if (m.role !== 'assistant') return false;
            const text = (m.parts ?? [])
              .filter(
                (p): p is { type: 'text'; text: string } =>
                  p.type === 'text' && typeof (p as { text?: unknown }).text === 'string'
              )
              .map((p) => p.text)
              .join('')
              .trim();
            return text === beat.learner!.opener.trim();
          });
          expect(hasOpener, `${lessonId} step ${stepIdx + 1} missing authored Tutor opener`).toBe(
            true
          );
        }

        const quizRes = await progressPost(
          new Request(`${APP_ORIGIN}/api/lesson/progress`, {
            method: 'POST',
            headers: {
              cookie,
              origin: APP_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              sessionId: sessionState.sessionId,
              action: 'start_quiz',
            }),
          })
        );
        expect(quizRes.status).toBe(200);
        const quizBody = (await quizRes.json()) as {
          lessonView: string;
          quizQuestions?: SessionStateResponse['quizQuestions'];
          surfaces?: PersistedSurfaceDTO[];
          widgetErrors?: SessionStateResponse['widgetErrors'];
        };
        expect(quizBody.lessonView).toBe('quiz');
        expect(quizBody.widgetErrors ?? []).toHaveLength(0);
        expect(quizBody.quizQuestions).toHaveLength(3);

        const quizSurfaces = quizBody.surfaces ?? surfaces;
        for (const q of quizBody.quizQuestions ?? []) {
          const qSurf = quizSurfaces.find((s) => s.surfaceId === q.surfaceId);
          expect(qSurf, `${lessonId} missing quiz surface ${q.surfaceId}`).toBeDefined();
          const serialized = JSON.stringify(qSurf);
          expect(serialized).not.toContain('correct_option_ids');
          expect(serialized).not.toContain('per_option_rationales');
        }
      }

      expect(lithosCalls).toBe(0);
    }, 30_000);
  });
});
