import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { validateContentRelease } from '@/lib/content/qa/validator';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LessonSchema, TeachingBeatSchema } from '@/lib/content/schemas';
import type { SessionStateResponse } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { LESSON_111_ASSET_IDS } from '../helpers/lesson-assets';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeTextSse(content: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_t61',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_t61',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 180, completion_tokens: 35, total_tokens: 215 },
    },
  ];
  const body =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function createLesson111CombinedFixture(): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t61-fixture-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  // Add Task Statement 1.1 and topic-1-1 into syllabus.yaml
  const syllabusPath = path.join(dir, 'syllabus.yaml');
  const syllabus = parseYaml(await fs.readFile(syllabusPath, 'utf8')) as {
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
  };
  syllabus.task_statements.unshift({
    task_statement_id: '1.1',
    domain_id: 'd1',
    title: 'Design and implement agentic loops for autonomous task execution',
    description: 'Model-driven tool loops branching on stop_reason.',
    exam_guide_version: '1.2',
    is_v1_2_addition: false,
    display_order: 1,
  });
  syllabus.topics.unshift({
    topic_id: 'topic-1-1',
    domain_id: 'd1',
    title: 'Topic 1.1: Agentic Loop Architecture',
    learner_title: 'How agent loops work',
    summary: 'How Claude asks for tools and decides when to stop.',
    task_statement_ids: ['1.1'],
    display_order: 1,
  });
  await fs.writeFile(syllabusPath, stringifyYaml(syllabus), 'utf8');

  // Copy real authored Lesson 1.1.1 and its 3 widget assets from content/
  // (Strip cross-lesson another_way_simulators since this subset omits topic-1-1-lesson-2.)
  const lesson111Raw = parseYaml(
    await fs.readFile(
      path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-1.yaml'),
      'utf8'
    )
  ) as Record<string, unknown>;
  if (Array.isArray(lesson111Raw.teaching_beats)) {
    for (const beat of lesson111Raw.teaching_beats as Array<Record<string, unknown>>) {
      delete beat.another_way_simulators;
    }
  }
  await fs.writeFile(
    path.join(dir, 'lessons/topic-1-1-lesson-1.yaml'),
    stringifyYaml(lesson111Raw),
    'utf8'
  );
  for (const assetFile of [
    ...LESSON_111_ASSET_IDS.map((id) => `${id}.yaml`),
  ]) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1', assetFile),
      path.join(dir, 'assets', assetFile)
    );
  }

  // Register lesson and assets in release-manifest.yaml
  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    lessons: string[];
    widget_assets: string[];
  };
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml');
  manifest.widget_assets.unshift(
    ...LESSON_111_ASSET_IDS.map((id) => `assets/${id}.yaml`)
  );
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  // Add exact approval hash for topic-1-1-lesson-1
  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const lesson111Bundle = loaded.lessons.find(
    (l) => l.lesson.lesson_id === 'topic-1-1-lesson-1'
  )!;
  const lesson111Hash = computeLessonBundleSha256(
    lesson111Bundle.lesson as unknown as Record<string, unknown>,
    lesson111Bundle.assets.map((a) => a.asset)
  );

  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };
  approvals.approvals.push({
    target_type: 'lesson',
    target_id: 'topic-1-1-lesson-1',
    content_sha256: lesson111Hash,
    approved_by: 'test-reviewer@introspect.test',
    approved_at: '2026-12-25T00:00:00Z',
    adjudications: [],
  });
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

const LESSON_111_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/agent-loop#overview#000',
    score: null,
    chunkText:
      'An agentic loop repeatedly sends messages and tool schemas to Claude until stop_reason is end_turn.',
    headingPath: 'Agent SDK > The Agent Loop',
    sectionKey: 'agent-sdk/agent-loop#overview',
    docSlug: 'agent-sdk/agent-loop',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['stop_reason', 'tool_use'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
    docTitle: 'Agent loop',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
  {
    id: 'platform/handling-stop-reasons#values#000',
    score: null,
    chunkText:
      'Every response includes stop_reason: tool_use means run the requested tools, end_turn means finished, and max_tokens means truncated.',
    headingPath: 'Messages API > Handling stop reasons',
    sectionKey: 'platform/handling-stop-reasons#values',
    docSlug: 'platform/handling-stop-reasons',
    sourcePortal: 'platform_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1'],
    productArea: 'anthropic-api',
    scopeStatus: 'in_scope',
    symbols: ['stop_reason', 'end_turn', 'max_tokens'],
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values',
    docTitle: 'Handling stop reasons',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

describe('Ticket #61 Slice 1 — TeachingBeat learner schema & Lesson 1.1.1 authored content', () => {
  it('requires learner block shape on TeachingBeatSchema and rejects missing or invalid shapes', () => {
    const baseBeat = {
      beat_id: 'beat_1_loop_structure',
      title: 'The Model-Driven While Loop',
      target_concept: 'How an agentic harness loops until stop_reason is end_turn.',
      check_goal: 'Learner maps each stage of the loop.',
      asset_ids: ['asset_d1_t1_l1_loop_arch'],
    };

    // Strict v2 gate (#73): learner block is required on every step
    expect(TeachingBeatSchema.safeParse(baseBeat).success).toBe(false);

    const validLearner = {
      title: 'An agent is a loop',
      explain:
        'Claude cannot run your code directly. It asks for tools and reads results in a loop.',
      try_it: 'Start at User Request and follow the arrows.',
      opener: 'Follow the arrows in the diagram and tell me which box sends you back round the loop.',
      starters: [
        'What does the harness do?',
        'Show me a real example',
        'Why not script the steps?',
      ],
    };

    const parsedValid = TeachingBeatSchema.safeParse({
      ...baseBeat,
      learner: validLearner,
    });
    expect(parsedValid.success).toBe(true);
    if (parsedValid.success) {
      expect(parsedValid.data.learner?.title).toBe('An agent is a loop');
      expect(parsedValid.data.learner?.starters).toHaveLength(3);
    }

    expect(
      TeachingBeatSchema.safeParse({
        ...baseBeat,
        learner: { ...validLearner, title: 'x'.repeat(61) },
      }).success
    ).toBe(false);

    expect(
      TeachingBeatSchema.safeParse({
        ...baseBeat,
        learner: { ...validLearner, starters: ['Only one', 'Only two'] },
      }).success
    ).toBe(false);

    expect(
      TeachingBeatSchema.safeParse({
        ...baseBeat,
        learner: { ...validLearner, starters: ['One', 'Two', 'Three', 'Four'] },
      }).success
    ).toBe(false);

    expect(
      TeachingBeatSchema.safeParse({
        ...baseBeat,
        learner: { ...validLearner, extra_field: 'nope' },
      }).success
    ).toBe(false);

    const lessonParsed = LessonSchema.safeParse({
      lesson_id: 'topic-1-1-lesson-1',
      topic_id: 'topic-1-1',
      title: 'Topic 1.1 · Lesson 1: Agentic Loop Lifecycle & Stop Reasons',
      learner_title: 'How an agent knows when to stop',
      slug: 'topic-1-1-lesson-1-agentic-loop-stop-reasons',
      display_order: 1,
      learning_goal: 'Understand stop_reason branching in agentic loops.',
      summary: 'Covers stop_reason values, tool results, and runaway safety limits.',
      task_statement_ids: ['1.1'],
      core_source_refs: [{ ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop' }],
      widget_asset_ids: ['asset_d1_t1_l1_loop_arch'],
      quiz_asset_ids: ['asset_q1', 'asset_q2', 'asset_q3'],
      teaching_beats: [{ ...baseBeat, learner: validLearner }],
    });
    expect(lessonParsed.success).toBe(true);
  });

  it('loads and validates Lesson 1.1.1 authored learner text and Step 2 / Step 4 What-if Labs cleanly via public content QA', async () => {
    const loaded = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
    });

    const lesson111 = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1');
    expect(lesson111).toBeDefined();
    expect(lesson111!.lesson.learner_title).toBe('How an agent knows when to stop');
    expect(lesson111!.lesson.teaching_beats).toHaveLength(4);

    expect(lesson111!.lesson.teaching_beats.map((b) => b.asset_ids)).toEqual([
      ['asset_d1_t1_l1_visit_request'],
      ['asset_d1_t1_l1_stop_rule_lab'],
      ['asset_d1_t1_l1_next_message'],
      ['asset_d1_t1_l1_round_limit_lab'],
    ]);

    expect(lesson111!.lesson.teaching_beats.map((b) => b.learner?.title)).toEqual([
      'An agent is a loop',
      'One field says what to do next',
      'Match every answer to its request',
      'A safety limit is not the finish line',
    ]);

    for (const beat of lesson111!.lesson.teaching_beats) {
      expect(beat.learner).toBeDefined();
      expect(beat.learner!.starters).toHaveLength(3);
      expect(beat.learner!.explain.length).toBeGreaterThan(200);
      expect(beat.learner!.try_it.length).toBeGreaterThan(20);
      expect(beat.learner!.opener.length).toBeGreaterThan(20);
    }

    const stopRuleLab = lesson111!.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_stop_rule_lab'
    );
    expect(stopRuleLab).toBeDefined();
    expect(stopRuleLab!.asset.widget_kind).toBe('what_if_lab');
    if (stopRuleLab!.asset.widget_kind === 'what_if_lab') {
      expect(stopRuleLab!.asset.lab.form).toBe('guess_and_run');
      if (stopRuleLab!.asset.lab.form === 'guess_and_run') {
        expect(stopRuleLab!.asset.lab.goal).toBe('Handle all four example replies the right way.');
        expect(stopRuleLab!.asset.lab.rows).toHaveLength(4);
      }
    }

    const roundLimitLab = lesson111!.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_round_limit_lab'
    );
    expect(roundLimitLab).toBeDefined();
    expect(roundLimitLab!.asset.widget_kind).toBe('what_if_lab');
    if (roundLimitLab!.asset.widget_kind === 'what_if_lab') {
      expect(roundLimitLab!.asset.lab.form).toBe('guess_and_run');
      if (roundLimitLab!.asset.lab.form === 'guess_and_run') {
        expect(roundLimitLab!.asset.lab.goal).toContain('eight warehouses');
        expect(roundLimitLab!.asset.lab.controls[0]).toMatchObject({
          type: 'number',
          min: 1,
          max: 50,
          start: 3,
          error: 'Enter a whole number from 1 to 50.',
        });
      }
    }

    const qaReport = await validateContentRelease({
      publicDir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
    });
    expect(qaReport.ok, `QA blockers: ${JSON.stringify(qaReport.blockers)}`).toBe(true);
    expect(qaReport.blockers).toEqual([]);
  });
});

describe('Ticket #61 Slice 2 — Lesson 1.1.1 opener seeding, step transitions & prompt safety (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let fixture: { dir: string; cleanup: () => Promise<void> };
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t61_lesson_screen');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    fixture = await createLesson111CombinedFixture();
    await publishRelease({
      dir: fixture.dir,
      releaseId: 'rel-t61-v1',
      namespace: 'ns-t61-v1',
      actor: 't61-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t61-v1',
      namespace: 'ns-t61-v1',
      actor: 't61-test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await fixture.cleanup();
    await db.drop();
  });

  it('opens Lesson 1.1.1 with learner title, step 1 widget, and persisted step 1 opener at 0 LithosAI calls, appends step openers on navigation, and sends clean alternating turns to LithosAI', async () => {
    setPineconeAdapter(
      createInMemoryPineconeAdapter(LESSON_111_CHUNKS, { namespace: 'ns-t61-v1' })
    );

    let lithosCalls = 0;
    const capturedRequests: Array<Record<string, unknown>> = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        lithosCalls += 1;
        if (typeof init?.body === 'string') {
          capturedRequests.push(JSON.parse(init.body) as Record<string, unknown>);
        }
        return makeTextSse('The harness is your program that calls Claude and runs tools [1].');
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t61_lesson111',
      email: 'lesson111@example.com',
    });

    // 1. Opening Lesson 1.1.1 -> zero LithosAI calls, returns learnerTitle + Step 1 widget + Step 1 opener!
    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(openRes.status).toBe(200);
    expect(lithosCalls).toBe(0);

    const opened = (await openRes.json()) as SessionStateResponse;
    expect(opened.lessonLearnerTitle).toBe('How an agent knows when to stop');
    expect(opened.topicId).toBe('topic-1-1');
    expect(opened.topicTitle).toBe('How agent loops work');
    expect(opened.lessonPositionInTopic).toBe(1);
    expect(opened.topicLessonCount).toBe(1);
    expect(opened.beats).toHaveLength(4);
    expect(opened.beats![0].learner?.title).toBe('An agent is a loop');
    expect(opened.surfaces.map((s) => s.surfaceId)).toContain(
      'stage_asset_d1_t1_l1_visit_request'
    );
    expect(opened.messages).toHaveLength(1);
    expect(opened.messages[0].role).toBe('assistant');
    expect(JSON.stringify(opened.messages[0].parts)).toContain(
      "New to Claude? Ask me any basic question. Try both paths—who ran the calendar tool, and why did you resend Ana's message?"
    );

    // Reloading on Step 1 does NOT duplicate the opener and makes 0 LithosAI calls
    const reload1Res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reload1Res.status).toBe(200);
    expect(lithosCalls).toBe(0);
    const reloaded1 = (await reload1Res.json()) as SessionStateResponse;
    expect(reloaded1.messages).toHaveLength(1);

    // 2. Move to Step 2 -> opens stop_rule_lab What-if Lab (0 LithosAI calls) & appends Step 2 opener!
    const step2Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'go_to_beat',
          beatIndex: 1,
        }),
      })
    );
    expect(step2Res.status).toBe(200);
    expect(lithosCalls).toBe(0);

    const step2Raw = await step2Res.text();
    // Lab answer tables & server-only results/outcomes must NEVER leak into initial surface props
    expect(step2Raw).not.toContain('server_only');
    expect(step2Raw).not.toContain('"outcomes"');
    expect(step2Raw).not.toContain('"results"');
    expect(step2Raw).not.toContain('This rule never looks at why the reply stopped.');
    expect(step2Raw).not.toContain('Run nothing from a cut-off reply');
    expect(step2Raw).not.toContain('It handled 4 of 4.');
    const step2Body = JSON.parse(step2Raw) as {
      ok: boolean;
      progress: { currentBeatIndex: number };
      surfaces: Array<{ surfaceId: string }>;
      messages: SessionStateResponse['messages'];
    };
    expect(step2Body.progress.currentBeatIndex).toBe(1);
    expect(step2Body.surfaces.map((s) => s.surfaceId)).toContain(
      'stage_asset_d1_t1_l1_stop_rule_lab'
    );
    expect(step2Body.messages).toHaveLength(2);
    expect(JSON.stringify(step2Body.messages[1].parts)).toContain(
      'Guess how many replies the starting settings handle, then click **Run**.'
    );

    // Calling go_to_beat for the SAME step (1) is idempotent and does NOT duplicate the opener
    const sameStepRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'go_to_beat',
          beatIndex: 1,
        }),
      })
    );
    expect(sameStepRes.status).toBe(200);
    const sameStepBody = (await sameStepRes.json()) as {
      messages: SessionStateResponse['messages'];
    };
    expect(sameStepBody.messages).toHaveLength(2);

    // 3. Ask the Tutor on Step 2 -> LithosAI receives clean non-consecutive roles (system -> user)
    //    plus Step 2's learner text & opener in [LIVE_LESSON_CONTEXT], while preserving openers in history!
    const tutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          logicalTurnId: 'lt_t61_q1',
          messages: [
            {
              id: 'u_t61_1',
              role: 'user',
              parts: [{ type: 'text', text: 'What is max_tokens for?' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    await tutorRes.text();
    expect(lithosCalls).toBe(1);
    expect(capturedRequests).toHaveLength(1);

    const sentMsgs = capturedRequests[0].messages as Array<{ role: string; content: unknown }>;
    // Must start with system -> user (no leading/consecutive synthetic assistant opener rows)
    expect(sentMsgs.map((m) => m.role)).toEqual(['system', 'user']);
    const userPayloadText =
      typeof sentMsgs[1].content === 'string'
        ? sentMsgs[1].content
        : JSON.stringify(sentMsgs[1].content);
    expect(userPayloadText).toContain('One field says what to do next');
    expect(userPayloadText).toContain(
      'Guess how many replies the starting settings handle, then click **Run**.'
    );

    // 4. Jump to Step 4 -> appends Step 4 opener AFTER the Q&A, opens asset_d1_t1_l1_round_limit_lab, persists on reload!
    const step4Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'go_to_beat',
          beatIndex: 3,
        }),
      })
    );
    expect(step4Res.status).toBe(200);
    expect(lithosCalls).toBe(1);
    const step4Raw = await step4Res.text();
    expect(step4Raw).not.toContain('server_only');
    expect(step4Raw).not.toContain('"outcomes"');
    expect(step4Raw).not.toContain('"results"');
    expect(step4Raw).not.toContain('A few repeated lookups would cut this job off.');
    expect(step4Raw).not.toContain('Both went right.');
    expect(step4Raw).not.toContain('"r9_14"');
    expect(step4Raw).not.toContain('"r15_50"');
    const step4Body = JSON.parse(step4Raw) as {
      surfaces: Array<{
        surfaceId: string;
        createSurfaceMessage?: {
          createSurface?: {
            dataModel?: {
              whatIfLab?: {
                lab?: {
                  screen?: {
                    controls?: Array<{ type: string; ranges?: unknown[] }>;
                  };
                };
              };
            };
          };
        };
      }>;
      messages: SessionStateResponse['messages'];
    };
    expect(step4Body.surfaces.map((s) => s.surfaceId)).toContain(
      'stage_asset_d1_t1_l1_round_limit_lab'
    );
    const step4Surface = step4Body.surfaces.find(
      (s) => s.surfaceId === 'stage_asset_d1_t1_l1_round_limit_lab'
    );
    const step4NumberControl =
      step4Surface?.createSurfaceMessage?.createSurface?.dataModel?.whatIfLab?.lab?.screen?.controls?.find(
        (c) => c.type === 'number'
      );
    expect(step4NumberControl).toBeDefined();
    expect(step4NumberControl?.ranges).toEqual([]);
    // Chronological order: [opener1, opener2, userQ, assistantA, opener4]
    expect(step4Body.messages).toHaveLength(5);
    expect(step4Body.messages.map((m) => m.role)).toEqual([
      'assistant',
      'assistant',
      'user',
      'assistant',
      'assistant',
    ]);
    expect(JSON.stringify(step4Body.messages[4].parts)).toContain(
      'Guess what the starting settings will do to both jobs, then click **Run**.'
    );

    // Full reload stays on Step 4 with exact 5 messages intact
    const reload4Res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reload4Res.status).toBe(200);
    const reloaded4 = (await reload4Res.json()) as SessionStateResponse;
    expect(reloaded4.progress?.currentBeatIndex).toBe(3);
    expect(reloaded4.messages).toHaveLength(5);
  });

  it('opens topic-1-3-lesson-3 with its authored learner title, learner text on every step, and seeded Step 1 opener', async () => {
    setPineconeAdapter(
      createInMemoryPineconeAdapter(LESSON_111_CHUNKS, { namespace: 'ns-t61-v1' })
    );

    const token = mintTestSessionToken({
      workosUserId: 'wos_t61_lesson_133',
      email: 'lesson133@example.com',
    });

    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(openRes.status).toBe(200);
    const opened = (await openRes.json()) as SessionStateResponse;
    expect(opened.lessonLearnerTitle).toBe("Lab: stop a refund your agent shouldn't make");
    expect(opened.topicId).toBe('topic-1-3');
    expect(opened.topicTitle).toBeTruthy();
    expect(opened.lessonPositionInTopic).toBe(1);
    expect(opened.topicLessonCount).toBe(1);
    expect(opened.messages).toHaveLength(1);
    expect(opened.beats!.every((b) => Boolean(b.learner?.title && b.learner?.explain && b.learner?.opener))).toBe(true);
    expect(JSON.stringify(opened.messages[0].parts)).toContain(opened.beats![0].learner!.opener);
  });

  it('tracks completedBeats when advancing through steps and passes accurate completed_beats into [LIVE_LESSON_CONTEXT]', async () => {
    setPineconeAdapter(
      createInMemoryPineconeAdapter(LESSON_111_CHUNKS, { namespace: 'ns-t61-v1' })
    );

    const capturedRequests: Array<Record<string, unknown>> = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedRequests.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return makeTextSse('Each tool result references its matching tool_use_id [1].');
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t61_completed_beats',
      email: 'completed-beats@example.com',
    });

    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(openRes.status).toBe(200);
    const opened = (await openRes.json()) as SessionStateResponse;
    expect(opened.progress?.completedBeats).toEqual([]);

    // Next step from Step 1 -> Step 2 marks beat 0 completed
    const adv1 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'advance_beat',
          beatIndex: 0,
        }),
      })
    );
    expect(adv1.status).toBe(200);
    const adv1Body = (await adv1.json()) as {
      progress: { currentBeatIndex: number; completedBeats: number[] };
    };
    expect(adv1Body.progress.currentBeatIndex).toBe(1);
    expect(adv1Body.progress.completedBeats).toEqual([0]);

    // Next step from Step 2 -> Step 3 marks beat 1 completed
    const adv2 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'advance_beat',
          beatIndex: 1,
        }),
      })
    );
    expect(adv2.status).toBe(200);
    const adv2Body = (await adv2.json()) as {
      progress: { currentBeatIndex: number; completedBeats: number[] };
    };
    expect(adv2Body.progress.currentBeatIndex).toBe(2);
    expect(adv2Body.progress.completedBeats).toEqual([0, 1]);

    // Ask Tutor on Step 3 -> [LIVE_LESSON_CONTEXT] includes completed_beats: [0, 1]
    const tutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          logicalTurnId: 'lt_t61_completed_beats_q1',
          messages: [
            {
              id: 'u_cb_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Why must tool_use_id match?' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    await tutorRes.text();
    expect(capturedRequests).toHaveLength(1);
    const sentMsgs = capturedRequests[0].messages as Array<{ role: string; content: unknown }>;
    const userPayloadText =
      typeof sentMsgs[1].content === 'string'
        ? sentMsgs[1].content
        : JSON.stringify(sentMsgs[1].content);
    expect(userPayloadText).toContain('completed_beats: [0, 1]');

    // Going Back via go_to_beat keeps completedBeats intact
    const backRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'go_to_beat',
          beatIndex: 0,
        }),
      })
    );
    expect(backRes.status).toBe(200);
    const backBody = (await backRes.json()) as {
      progress: { currentBeatIndex: number; completedBeats: number[] };
    };
    expect(backBody.progress.currentBeatIndex).toBe(0);
    expect(backBody.progress.completedBeats).toEqual([0, 1]);

    // Jump to final step (Step 4) and click Take the quiz -> records closing beat 3 completed
    await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'go_to_beat',
          beatIndex: 3,
        }),
      })
    );
    const quizRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: opened.sessionId,
          action: 'start_quiz',
        }),
      })
    );
    expect(quizRes.status).toBe(200);
    const quizBody = (await quizRes.json()) as {
      progress: { completedBeats: number[] };
    };
    expect(quizBody.progress.completedBeats).toEqual([0, 1, 3]);
  });
});
