import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { getPublicLesson } from '@/lib/content/projections';
import { loadContentRelease } from '@/lib/content/loader';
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
import { TOKENS_AS_COST_RE } from '../helpers/price-tokens';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');

const EXPECTED_TOPIC_TITLES: Record<string, string> = {
  'topic-5-1': 'Managing context',
  'topic-5-2': 'Asking for help and handling failure',
  'topic-5-3': 'Confidence and sources',
};

const EXPECTED_LESSON_TITLES: Record<string, string> = {
  'topic-5-1-lesson-1': 'Spend your context window wisely',
  'topic-5-1-lesson-2': 'Shrink a long chat without losing the facts',
  'topic-5-2-lesson-1': 'When the agent should ask a person',
  'topic-5-2-lesson-2': 'When one agent fails, say so',
  'topic-5-3-lesson-1': 'Why "90% sure" means little until you test it',
  'topic-5-3-lesson-2': 'Track where every claim came from',
};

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
  { name: 'tokens-as-cost', re: TOKENS_AS_COST_RE },
  { name: 'version', re: /\bv\d+\.\d+(?:\.\d+)?\b/i },
  { name: 'TS_id', re: /\bTS\s+[1-5]\./ },
  { name: 'internal_id', re: /\b(?:beat_\d|asset_d\d|topic-\d-\d|chk_d\d|opt_[a-z0-9]{6,})\b/ },
  { name: 'synced', re: /\bsynced\b/i },
];

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function assertNoBannedWords(label: string, text: string): void {
  for (const { name, re } of BANNED_LEARNER_PATTERNS) {
    const match = re.exec(text);
    expect(match, `${label} matched banned rule "${name}": "${match?.[0] ?? ''}"`).toBeNull();
  }
}

describe('Ticket #72 — Exam Domain 5 learner text, quizzes & local open verification', () => {
  it('satisfies all Domain 5 learner-title, word-count, widget, quiz & banned-word rules and passes public content validation', async () => {
    const loaded = await loadContentRelease({ dir: PUBLIC_CONTENT_DIR, publicOnly: true });

    for (const [topicId, expectedTitle] of Object.entries(EXPECTED_TOPIC_TITLES)) {
      const topic = loaded.syllabus.topics.find((t) => t.topic_id === topicId);
      expect(topic?.learner_title).toBe(expectedTitle);
    }

    const d5Lessons = loaded.lessons.filter((l) => l.lesson.lesson_id.startsWith('topic-5-'));
    expect(d5Lessons).toHaveLength(6);

    for (const bundle of d5Lessons) {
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
        expect(wc, `${lesson.lesson_id}/${beat.beat_id} explain word count=${wc}`).toBeGreaterThanOrEqual(60);
        expect(wc, `${lesson.lesson_id}/${beat.beat_id} explain word count=${wc}`).toBeLessThanOrEqual(120);
        expect(learner.starters).toHaveLength(3);

        assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.title`, learner.title);
        assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.explain`, learner.explain);
        assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.try_it`, learner.try_it);
        assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.opener`, learner.opener);
        learner.starters.forEach((s, i) =>
          assertNoBannedWords(`${lesson.lesson_id}/${beat.beat_id}.starters[${i}]`, s)
        );
      }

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

  describe('Real-Postgres open & step-through across all 6 Domain 5 Lessons', () => {
    let db: IsolatedTestDatabase;
    let tmpPubDir: string;
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
      APP_ORIGIN: process.env.APP_ORIGIN,
    };

    beforeAll(async () => {
      db = await createIsolatedTestDatabase('t72_d5_open');
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;
      process.env.APP_ORIGIN = APP_ORIGIN;
      await runMigrations({ connectionString: db.connectionString });

      tmpPubDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t72-d5-'));
      const fullManifest = parseYaml(
        await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'release-manifest.yaml'), 'utf8')
      ) as { lessons: string[]; widget_assets: string[] };
      const d5Lessons = fullManifest.lessons.filter((p) => p.includes('domain-5/'));
      const d5Assets = fullManifest.widget_assets.filter((p) => p.includes('domain-5/'));

      const fullSyllabus = parseYaml(
        await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
      ) as {
        exam_domains: Array<{ domain_id: string }>;
        task_statements: Array<{ domain_id: string }>;
        topics: Array<{ domain_id: string }>;
        [k: string]: unknown;
      };
      const d5Syllabus = {
        ...fullSyllabus,
        syllabus_scope: 'subset',
        exam_domains: fullSyllabus.exam_domains.filter((d) => d.domain_id === 'd5'),
        task_statements: fullSyllabus.task_statements.filter((t) => t.domain_id === 'd5'),
        topics: fullSyllabus.topics.filter((t) => t.domain_id === 'd5'),
      };
      await fs.writeFile(path.join(tmpPubDir, 'syllabus.yaml'), stringifyYaml(d5Syllabus), 'utf8');
      await fs.mkdir(path.join(tmpPubDir, 'lessons/domain-5'), { recursive: true });
      await fs.mkdir(path.join(tmpPubDir, 'assets/domain-5'), { recursive: true });
      for (const rel of d5Lessons) {
        await fs.copyFile(path.join(PUBLIC_CONTENT_DIR, rel), path.join(tmpPubDir, rel));
      }
      for (const rel of d5Assets) {
        await fs.copyFile(path.join(PUBLIC_CONTENT_DIR, rel), path.join(tmpPubDir, rel));
      }

      const subsetManifest = {
        schema_version: 1,
        version_label: 'ccar-f-v1.2-d5-test',
        pinecone_namespace: 'cca-f-knowledge-v1-2',
        corpus_version: '2026-12-23',
        syllabus: 'syllabus.yaml',
        lessons: d5Lessons,
        widget_assets: d5Assets,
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
          approved_by: 't72-test@introspect.internal',
          approved_at: '2026-12-25T05:57:00Z',
          blind_solve_status: 'not_applicable',
          adjudications: [],
        })),
        blind_solve_reviews: [],
      };
      await fs.writeFile(path.join(tmpPubDir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');

      await publishRelease({
        dir: tmpPubDir,
        releaseId: 'rel-t72-d5-test',
        namespace: 'cca-f-knowledge-v1-2',
        actor: 't72-test',
        databaseUrl: db.connectionString,
      });
      await activateRelease({
        releaseId: 'rel-t72-d5-test',
        namespace: 'cca-f-knowledge-v1-2',
        actor: 't72-test',
        databaseUrl: db.connectionString,
      });
    });

    afterEach(() => {
      resetAllTestAdapters();
    });

    afterAll(async () => {
      await closeDbPools();
      process.env.DATABASE_URL = prevEnv.DATABASE_URL;
      process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
      process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
      await fs.rm(tmpPubDir, { recursive: true, force: true });
      await db.drop();
    });

    it('opens all 6 Domain 5 Lessons, steps through all 4 steps + 3-question quiz with zero widgetErrors and zero LithosAI calls', async () => {
      let lithosCalls = 0;
      setLithosAdapter({
        fetch: async () => {
          lithosCalls += 1;
          throw new Error('LithosAI must not be called while opening Lessons or quizzes');
        },
      });
      setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'cca-f-knowledge-v1-2' }));

      const token = mintTestSessionToken({
        workosUserId: 'wos_t72_d5_open',
        email: 't72-d5-open@example.com',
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
          expect(openSurface, `${lessonId} step ${stepIdx + 1} missing widget ${expectedAssetId}`).toBeDefined();

          const hasOpener = messages.some((m) => {
            if (m.role !== 'assistant') return false;
            const text = (m.parts ?? [])
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text' && typeof (p as { text?: unknown }).text === 'string')
              .map((p) => p.text)
              .join('')
              .trim();
            return text === beat.learner!.opener.trim();
          });
          expect(hasOpener, `${lessonId} step ${stepIdx + 1} missing authored Tutor opener`).toBe(true);

          if (lessonId === 'topic-5-1-lesson-2' && stepIdx === 2 && openSurface) {
            for (const eventId of [
              'append_verbose_tool_outputs',
              'compact_preserve_prefix',
              'resume_grounded_turn',
            ]) {
              const rpcRes = await rpcPost(
                new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
                  method: 'POST',
                  headers: {
                    cookie,
                    origin: APP_ORIGIN,
                    'content-type': 'application/json',
                  },
                  body: JSON.stringify({
                    sessionId: sessionState.sessionId,
                    surfaceId: openSurface.surfaceId,
                    fn: 'stepSimulation',
                    submissionId: `sub_t72_${eventId}`,
                    args: { action: 'step', event: eventId },
                  }),
                })
              );
              expect(rpcRes.status).toBe(200);
              const rpcBody = (await rpcRes.json()) as {
                result: { variables: Record<string, unknown> };
              };
              expect(rpcBody.result.variables.savedHistoryIntact).toBe(true);
              expect(rpcBody.result.variables.prefixCacheHit).toBe(true);
            }
          }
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
    });
  });
});
