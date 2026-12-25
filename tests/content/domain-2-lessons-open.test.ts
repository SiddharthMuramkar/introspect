import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import type { SessionStateResponse } from '@/lib/contracts';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { CURATED_CORPUS_MANIFEST } from '@/lib/pinecone/corpus-manifest';
import {
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
  TEST_SESSION_COOKIE_NAME,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://localhost:3000';
const REAL_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

const DOMAIN_2_LESSON_TITLES: Record<string, string> = {
  'topic-2-1-lesson-1': "Write tools Claude can't mix up",
  'topic-2-1-lesson-2': 'Give each agent only the tools it needs',
  'topic-2-2-lesson-1': 'Return errors an agent can recover from',
  'topic-2-3-lesson-1': 'Connect an MCP server without leaking a key',
  'topic-2-3-lesson-2': 'MCP resource or MCP tool?',
  'topic-2-4-lesson-1': 'Find code without reading the whole repo',
};

const DOMAIN_2_TOPIC_TITLES: Record<string, string> = {
  'topic-2-1': 'Designing tools',
  'topic-2-2': 'Tool errors',
  'topic-2-3': 'Connecting MCP servers',
  'topic-2-4': "Claude Code's built-in tools",
};

const BANNED_CONTENT_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['deterministic', /\bdeterministic\w*\b/i],
  ['probabilistic', /\bprobabilistic\w*\b/i],
  ['canonical', /\bcanonical\w*\b/i],
  ['orthogonal', /\borthogonal\w*\b/i],
  ['brittle', /\bbrittle\w*\b/i],
  ['harness', /\bharness\w*\b/i],
  ['$0', /(?<!\w)\$0(?![\d,])/],
  ['DAG', /\bDAG\b/],
  ['archetype', /\barchetype\w*\b/i],
  ['tokens', /\btokens?\b/i],
  ['version', /\bv\d+\.\d+(?:\.\d+)?\b/i],
  ['TS_ID', /\bTS\s+[1-5]\./],
  ['internal_id', /\b(?:beat_\d|asset_d\d|opt_[a-z0-9]{6}|topic-\d-\d|chk_d\d|sec17)\b/i],
  ['synced', /\bsynced\b/i],
];

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

function makeDomain2CorpusChunks(): RetrievedChunk[] {
  const chunks: RetrievedChunk[] = [];
  for (const entry of CURATED_CORPUS_MANIFEST) {
    if (entry.kind === 'exam_guide_pdf') continue;
    for (let i = 0; i < 6; i++) {
      const anchor = `sec-${i + 1}`;
      chunks.push({
        id: `${entry.docSlug}#${anchor}#000`,
        score: null,
        chunkText: `${entry.docTitle} section ${i + 1} official reference.`,
        headingPath: `${entry.docTitle} > Section ${i + 1}`,
        sectionKey: `${entry.docSlug}#${anchor}`,
        docSlug: entry.docSlug,
        sourcePortal: entry.sourcePortal,
        examDomains: entry.examDomains,
        taskStatements: entry.taskStatements,
        productArea: entry.productArea,
        scopeStatus: entry.scopeStatus,
        symbols: [],
        citationUrl: `${entry.canonicalUrl}#${anchor}`,
        docTitle: entry.docTitle,
        docVersion: '2026-12-23',
        chunkIndex: 0,
        chunkCount: 1,
      });
    }
  }
  return chunks;
}

async function buildDomain2TempReleaseDir(): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-d2-open-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  const realSyllabus = parseYaml(
    await fs.readFile(path.join(REAL_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as {
    exam_domains: Array<Record<string, unknown>>;
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
    out_of_scope_rules: Array<Record<string, unknown>>;
  };

  const fixtureSyllabusPath = path.join(dir, 'syllabus.yaml');
  const fixtureSyllabus = parseYaml(await fs.readFile(fixtureSyllabusPath, 'utf8')) as {
    exam_domains: Array<Record<string, unknown>>;
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
    out_of_scope_rules: Array<Record<string, unknown>>;
  };

  fixtureSyllabus.exam_domains.push(
    ...realSyllabus.exam_domains.filter((d) => d.domain_id === 'd2')
  );
  fixtureSyllabus.task_statements.push(
    ...realSyllabus.task_statements.filter((ts) => ts.domain_id === 'd2')
  );
  fixtureSyllabus.topics.push(...realSyllabus.topics.filter((t) => t.domain_id === 'd2'));
  const existingRuleIds = new Set(fixtureSyllabus.out_of_scope_rules.map((r) => String(r.rule_id)));
  for (const rule of realSyllabus.out_of_scope_rules) {
    if (!existingRuleIds.has(String(rule.rule_id))) {
      fixtureSyllabus.out_of_scope_rules.push(rule);
    }
  }
  await fs.writeFile(fixtureSyllabusPath, stringifyYaml(fixtureSyllabus), 'utf8');

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    version_label: string;
    lessons: string[];
    widget_assets: string[];
  };
  manifest.version_label = 't69-domain-2-open-check';

  const copiedAssets = new Set<string>();
  for (const lessonId of Object.keys(DOMAIN_2_LESSON_TITLES)) {
    const srcLessonPath = path.join(REAL_CONTENT_DIR, `lessons/domain-2/${lessonId}.yaml`);
    const destRelLesson = `lessons/${lessonId}.yaml`;
    await fs.copyFile(srcLessonPath, path.join(dir, destRelLesson));
    manifest.lessons.push(destRelLesson);

    const parsedLesson = parseYaml(await fs.readFile(srcLessonPath, 'utf8')) as {
      widget_asset_ids?: string[];
      quiz_asset_ids?: string[];
    };
    for (const assetId of [
      ...(parsedLesson.widget_asset_ids ?? []),
      ...(parsedLesson.quiz_asset_ids ?? []),
    ]) {
      if (copiedAssets.has(assetId)) continue;
      copiedAssets.add(assetId);
      const destRelAsset = `assets/${assetId}.yaml`;
      await fs.copyFile(
        path.join(REAL_CONTENT_DIR, `assets/domain-2/${assetId}.yaml`),
        path.join(dir, destRelAsset)
      );
      manifest.widget_assets.push(destRelAsset);
    }
  }
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loadedPre = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    schema_version: 1;
    approvals: Array<Record<string, unknown>>;
  };
  for (const lessonId of Object.keys(DOMAIN_2_LESSON_TITLES)) {
    const bundle = loadedPre.lessons.find((b) => b.lesson.lesson_id === lessonId)!;
    const sha = computeLessonBundleSha256(
      bundle.lesson as Record<string, unknown>,
      bundle.assets.map((a) => a.asset)
    );
    approvals.approvals.push({
      target_type: 'lesson',
      target_id: lessonId,
      content_sha256: sha,
      approved_by: 'test-reviewer@introspect.test',
      approved_at: '2026-12-25T06:00:00Z',
      adjudications: [],
    });
  }
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

function extractMessageText(message: SessionStateResponse['messages'][number]): string {
  return (message.parts ?? [])
    .map((part) => (part.type === 'text' && 'text' in part && typeof part.text === 'string' ? part.text : ''))
    .join('\n');
}

describe('Ticket #69 — Exam Domain 2 learner text, quizzes, and real-Postgres local open flow', () => {
  let db: IsolatedTestDatabase;
  let tempRelease: { dir: string; cleanup: () => Promise<void> };
  const lithosSpy = vi.fn(() => {
    throw new Error('LithosAI must not be called when opening Lessons, stepping, or taking quizzes');
  });
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t69_domain2_open');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });

    tempRelease = await buildDomain2TempReleaseDir();
    await publishRelease({
      dir: tempRelease.dir,
      releaseId: 'rel-t69-d2',
      namespace: 'ns-t69-d2',
      actor: 't69-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t69-d2',
      namespace: 'ns-t69-d2',
      actor: 't69-test',
      databaseUrl: db.connectionString,
    });

    setPineconeAdapter(
      createInMemoryPineconeAdapter(makeDomain2CorpusChunks(), { namespace: 'ns-t69-d2' })
    );
    setLithosAdapter({
      fetch: lithosSpy as unknown as typeof fetch,
    });
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    if (tempRelease) await tempRelease.cleanup();
    await db.drop();
  });

  it('satisfies all authoring rules across Domain 2 topics, all 24 steps, and all 18 quizzes', async () => {
    const loaded = await loadContentRelease({
      dir: REAL_CONTENT_DIR,
      publicOnly: true,
      requireApprovals: false,
    });

    for (const [topicId, expectedTitle] of Object.entries(DOMAIN_2_TOPIC_TITLES)) {
      const topic = loaded.syllabus.topics.find((t) => t.topic_id === topicId);
      expect(topic?.learner_title).toBe(expectedTitle);
    }

    for (const [lessonId, expectedTitle] of Object.entries(DOMAIN_2_LESSON_TITLES)) {
      const bundle = loaded.lessons.find((b) => b.lesson.lesson_id === lessonId);
      expect(bundle, `Missing Lesson ${lessonId}`).toBeDefined();
      const lesson = bundle!.lesson;
      expect(lesson.learner_title).toBe(expectedTitle);
      expect(lesson.teaching_beats).toHaveLength(4);
      expect(lesson.quiz_asset_ids).toHaveLength(3);

      const assetsById = new Map(bundle!.assets.map((a) => [a.asset.asset_id, a.asset]));
      const seenStepConceptChecks = new Set<string>();
      const stepAssetIds = new Set<string>();

      for (const beat of lesson.teaching_beats) {
        expect(beat.asset_ids).toHaveLength(1);
        const aid = beat.asset_ids[0];
        stepAssetIds.add(aid);
        const asset = assetsById.get(aid);
        expect(asset).toBeDefined();
        if (asset!.widget_kind === 'concept_check') {
          expect(seenStepConceptChecks.has(aid)).toBe(false);
          seenStepConceptChecks.add(aid);
        }

        expect(beat.learner).toBeDefined();
        const l = beat.learner!;
        expect(l.title.length).toBeLessThanOrEqual(60);
        const wordCount = l.explain.trim().split(/\s+/).filter(Boolean).length;
        expect(wordCount, `${lessonId}/${beat.beat_id} word count=${wordCount}`).toBeGreaterThanOrEqual(60);
        expect(wordCount, `${lessonId}/${beat.beat_id} word count=${wordCount}`).toBeLessThanOrEqual(120);
        expect(l.starters).toHaveLength(3);

        for (const text of [l.title, l.explain, l.try_it, l.opener, ...l.starters]) {
          for (const [ruleName, re] of BANNED_CONTENT_PATTERNS) {
            expect(re.test(text), `${lessonId}/${beat.beat_id} matched banned ${ruleName}`).toBe(false);
          }
        }
      }

      for (const qid of lesson.quiz_asset_ids!) {
        expect(stepAssetIds.has(qid)).toBe(false);
        const qa = assetsById.get(qid);
        expect(qa?.widget_kind).toBe('concept_check');
        if (qa?.widget_kind === 'concept_check') {
          expect(qa.covers_beat_id).toBeTruthy();
          expect(qa.options).toHaveLength(4);
          const allQuizText = [
            qa.title,
            qa.prompt_markdown,
            ...qa.options.map((o) => `${o.label} ${o.detail ?? ''}`),
            ...Object.values(qa.server_only.per_option_rationales),
            qa.server_only.explanation_summary,
          ];
          for (const text of allQuizText) {
            for (const [ruleName, re] of BANNED_CONTENT_PATTERNS) {
              expect(re.test(text), `${qid} matched banned ${ruleName}`).toBe(false);
            }
          }
        }
      }
    }
  });

  it('opens all 6 Domain 2 Lessons against real Postgres, stepping through all 4 steps and quiz with 0 widgetErrors and 0 LithosAI calls', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_t69_open', 't69-open@example.com');
    expect(learner.id).toBeTruthy();
    const token = mintTestSessionToken({
      workosUserId: 'wos_t69_open',
      email: 't69-open@example.com',
    });

    for (const [lessonId, expectedLearnerTitle] of Object.entries(DOMAIN_2_LESSON_TITLES)) {
      const openRes = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${lessonId}`, {
          headers: { Cookie: cookieHeader(token) },
        })
      );
      expect(openRes.status, `Open ${lessonId}`).toBe(200);
      const openState = (await openRes.json()) as SessionStateResponse;

      expect(openState.lessonId).toBe(lessonId);
      expect(openState.lessonLearnerTitle).toBe(expectedLearnerTitle);
      expect(openState.widgetErrors ?? []).toEqual([]);
      const beats = openState.beats ?? [];
      expect(beats).toHaveLength(4);
      const quizQuestions = openState.quizQuestions ?? [];
      expect(quizQuestions).toHaveLength(3);

      // Step 0 verified immediately on open
      const step0 = beats[0];
      expect(step0.learner?.title).toBeTruthy();
      expect(step0.learner?.explain).toBeTruthy();
      expect(step0.learner?.tryIt).toBeTruthy();
      expect(step0.learner?.opener).toBeTruthy();
      expect(openState.surfaces.some((s) => s.assetId === step0.assetIds[0])).toBe(true);
      expect(
        openState.messages.some((m) => extractMessageText(m).includes(step0.learner!.opener)),
        `${lessonId} beat 0 opener missing`
      ).toBe(true);

      // Step through beats 1, 2, 3 via /api/lesson/progress
      for (let beatIdx = 1; beatIdx < 4; beatIdx++) {
        const stepRes = await progressPost(
          new Request(`${APP_ORIGIN}/api/lesson/progress`, {
            method: 'POST',
            headers: {
              Cookie: cookieHeader(token),
              Origin: APP_ORIGIN,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              sessionId: openState.sessionId,
              action: 'go_to_beat',
              beatIndex: beatIdx,
            }),
          })
        );
        expect(stepRes.status, `${lessonId} beat ${beatIdx}`).toBe(200);
        const stepState = (await stepRes.json()) as {
          ok: boolean;
          surfaces?: SessionStateResponse['surfaces'];
          messages?: SessionStateResponse['messages'];
          widgetErrors?: SessionStateResponse['widgetErrors'];
        };
        expect(stepState.ok).toBe(true);
        expect(stepState.widgetErrors ?? []).toEqual([]);
        const beat = beats[beatIdx];
        expect(beat.learner?.title).toBeTruthy();
        expect(beat.learner?.explain).toBeTruthy();
        expect(beat.learner?.opener).toBeTruthy();
        expect((stepState.surfaces ?? []).some((s) => s.assetId === beat.assetIds[0])).toBe(true);
        expect(
          (stepState.messages ?? []).some((m) => extractMessageText(m).includes(beat.learner!.opener)),
          `${lessonId} beat ${beatIdx} opener missing`
        ).toBe(true);
      }

      // Open Lesson Quiz and confirm all 3 quiz Concept Check surfaces compile cleanly
      const quizRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: openState.sessionId,
            action: 'start_quiz',
            questionIndex: 0,
          }),
        })
      );
      expect(quizRes.status, `${lessonId} quiz`).toBe(200);
      const quizState = (await quizRes.json()) as {
        ok: boolean;
        lessonView?: string;
        quizQuestions?: SessionStateResponse['quizQuestions'];
        surfaces?: SessionStateResponse['surfaces'];
        widgetErrors?: SessionStateResponse['widgetErrors'];
      };
      expect(quizState.ok).toBe(true);
      expect(quizState.lessonView).toBe('quiz');
      expect(quizState.widgetErrors ?? []).toEqual([]);
      for (const q of quizState.quizQuestions ?? quizQuestions) {
        expect((quizState.surfaces ?? []).some((s) => s.assetId === q.assetId)).toBe(true);
      }
    }

    expect(lithosSpy).not.toHaveBeenCalled();
  });
});
