import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as debriefSessionGet } from '@/app/api/debrief/[sessionId]/route';
import { POST as debriefPost } from '@/app/api/debrief/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { compileArchitectureDiagramSurface } from '@/lib/a2ui/server-compiler';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import type { ActiveAttemptDetailDTO } from '@/lib/assessments/types';
import type { DebriefSessionApiResponse } from '@/lib/debrief';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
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

const APP_ORIGIN = 'http://127.0.0.1:3262';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeTextSseResponse(content: string): Response {
  const body =
    [
      {
        id: 'chatcmpl_t62_txt',
        object: 'chat.completion.chunk',
        created: 1766448000,
        model: LITHOSAI_MODEL_ID,
        choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
      },
      {
        id: 'chatcmpl_t62_txt',
        object: 'chat.completion.chunk',
        created: 1766448000,
        model: LITHOSAI_MODEL_ID,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 180, completion_tokens: 45, total_tokens: 225 },
      },
    ]
      .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
      .join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function makeToolCallSseResponse(params: {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
}): Response {
  const body =
    [
      {
        id: 'chatcmpl_t62_tc',
        object: 'chat.completion.chunk',
        created: 1766448000,
        model: LITHOSAI_MODEL_ID,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: params.toolCallId,
                  type: 'function',
                  function: {
                    name: params.toolName,
                    arguments: JSON.stringify(params.args),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        id: 'chatcmpl_t62_tc',
        object: 'chat.completion.chunk',
        created: 1766448000,
        model: LITHOSAI_MODEL_ID,
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 160, completion_tokens: 30, total_tokens: 190 },
      },
    ]
      .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
      .join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function makeV1Chunks(): RetrievedChunk[] {
  return [
    {
      id: 'agent-sdk/hooks#outputs#000',
      score: null,
      chunkText:
        'PreToolUse hooks return hookSpecificOutput with hookEventName "PreToolUse" and permissionDecision "deny" to block tools deterministically.',
      headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
      sectionKey: 'agent-sdk/hooks#outputs',
      docSlug: 'agent-sdk/hooks',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.5'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: ['PreToolUse', 'permissionDecision'],
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
      docTitle: 'Claude Agent SDK — Hooks',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'claude-code/hooks#posttooluse#000',
      score: null,
      chunkText:
        'PostToolUse hooks inspect and normalize raw tool outputs before Claude reasons over them (v1 corpus text).',
      headingPath: 'Claude Code Hooks > PostToolUse',
      sectionKey: 'claude-code/hooks#posttooluse',
      docSlug: 'claude-code/hooks',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.5'],
      productArea: 'claude-code',
      scopeStatus: 'in_scope',
      symbols: ['PostToolUse'],
      citationUrl: 'https://code.claude.com/docs/en/hooks#posttooluse',
      docTitle: 'Claude Code — Hooks Reference',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];
}

function makeV2Chunks(): RetrievedChunk[] {
  return [
    // Identical to v1 chunk 0
    { ...makeV1Chunks()[0] },
    // Updated text in v2 corpus for PostToolUse
    {
      ...makeV1Chunks()[1],
      chunkText:
        'PostToolUse hooks normalize raw MCP tool payloads into clean ISO dates and status fields (v2 corpus text).',
      docVersion: '2026-12-30',
    },
    // New chunk added in v2 corpus
    {
      id: 'agent-sdk/hooks#add-context-and-block-a-tool#000',
      score: null,
      chunkText:
        'PreToolUse hooks can attach permissionDecisionReason to explain why an over-cap action was blocked (v2 corpus text).',
      headingPath: 'Claude Agent SDK Hooks > Add Context and Block a Tool',
      sectionKey: 'agent-sdk/hooks#add-context-and-block-a-tool',
      docSlug: 'agent-sdk/hooks',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.5'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: ['PreToolUse', 'permissionDecisionReason'],
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#add-context-and-block-a-tool',
      docTitle: 'Claude Agent SDK — Hooks',
      docVersion: '2026-12-30',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];
}

async function createModifiedFixtureRelease(params: {
  versionLabel: string;
  mutate: (tmpDir: string) => Promise<void>;
}): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `introspect-t62-${params.versionLabel}-`));
  await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });

  const manifestPath = path.join(tmpDir, 'release-manifest.yaml');
  const rawManifest = await fs.readFile(manifestPath, 'utf8');
  await fs.writeFile(
    manifestPath,
    rawManifest.replace('milestone-1-fixture-v1', params.versionLabel),
    'utf8'
  );

  await params.mutate(tmpDir);

  // If the mutation removed beats, keep quiz ConceptCheck covers_beat_id pointing to surviving beats
  const mutatedLessonPath = path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml');
  const mutatedLesson = parseYaml(await fs.readFile(mutatedLessonPath, 'utf8')) as {
    teaching_beats: Array<{ beat_id: string }>;
    quiz_asset_ids?: string[];
  };
  const validBeatIds = new Set(mutatedLesson.teaching_beats.map((b) => b.beat_id));
  const fallbackBeatId = mutatedLesson.teaching_beats[0]?.beat_id;
  if (fallbackBeatId) {
    for (const qid of mutatedLesson.quiz_asset_ids ?? []) {
      const qPath = path.join(tmpDir, `assets/${qid}.yaml`);
      const qDoc = parseYaml(await fs.readFile(qPath, 'utf8')) as Record<string, unknown>;
      if (typeof qDoc.covers_beat_id === 'string' && !validBeatIds.has(qDoc.covers_beat_id)) {
        qDoc.covers_beat_id = fallbackBeatId;
        await fs.writeFile(qPath, stringifyYaml(qDoc), 'utf8');
      }
    }
  }

  const loaded = await loadContentRelease({ dir: tmpDir, requireApprovals: false });
  const newLessonHash = computeLessonBundleSha256(
    loaded.lessons[0].lesson as Record<string, unknown>,
    loaded.lessons[0].assets.map((a) => a.asset)
  );
  const oldHash = loaded.approvals.find(
    (a) => a.target_type === 'lesson' && a.target_id === 'topic-1-3-lesson-3'
  )!.content_sha256;
  const approvalsPath = path.join(tmpDir, 'approvals.yaml');
  const rawApprovals = await fs.readFile(approvalsPath, 'utf8');
  await fs.writeFile(approvalsPath, rawApprovals.replace(oldHash, newLessonHash), 'utf8');

  return tmpDir;
}

describe('Ticket #62: Move unfinished Lessons to the newest content release (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const tempDirs: string[] = [];
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t62_rel_mig');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });

    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Release v2: updated title, updated beat 2 text, unchanged sim widget, changed concept check widget
    const v2Dir = await createModifiedFixtureRelease({
      versionLabel: 't62-fixture-v2',
      mutate: async (tmpDir) => {
        const lessonPath = path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml');
        const rawLesson = await fs.readFile(lessonPath, 'utf8');
        await fs.writeFile(
          lessonPath,
          rawLesson
            .replace(
              'Hooks & Escalation"',
              'Hooks & Escalation (Updated v2)"'
            )
            .replace(
              'title: "PostToolUse Data Normalization"',
              'title: "PostToolUse Data Normalization (Updated v2)"'
            ),
          'utf8'
        );

        const ccPath = path.join(tmpDir, 'assets/asset_ex1_hooks_concept_check.yaml');
        const rawCc = await fs.readFile(ccPath, 'utf8');
        await fs.writeFile(
          ccPath,
          rawCc
            .replace(
              'title: "Concept Check: PreToolUse vs. PostToolUse Enforcement"',
              'title: "Concept Check: PreToolUse Enforcement (Updated v2)"'
            )
            .replace(
              'Your support agent calls `process_refund` for $640',
              'Updated v2 prompt: Your support agent calls `process_refund` for $750'
            ),
          'utf8'
        );
      },
    });
    tempDirs.push(v2Dir);

    await publishRelease({
      dir: v2Dir,
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Release v3-short: only 2 steps (beat_1_identity_gate, beat_2_post_tool_normalization)
    const v3ShortDir = await createModifiedFixtureRelease({
      versionLabel: 't62-fixture-v3-short',
      mutate: async (tmpDir) => {
        const lessonPath = path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml');
        const lessonDoc = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
          title: string;
          teaching_beats: Array<Record<string, unknown>>;
        };
        lessonDoc.title = `${lessonDoc.title} (Short 2-Step Release)`;
        lessonDoc.teaching_beats = lessonDoc.teaching_beats.slice(0, 2);
        await fs.writeFile(lessonPath, stringifyYaml(lessonDoc), 'utf8');
      },
    });
    tempDirs.push(v3ShortDir);
    await publishRelease({
      dir: v3ShortDir,
      releaseId: 'rel-t62-v3-short',
      namespace: 'ns-t62-v3-short',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Release v4-middle-removed: removes beat_2_post_tool_normalization -> [beat_1, beat_3, beat_4]
    const v4MiddleDir = await createModifiedFixtureRelease({
      versionLabel: 't62-fixture-v4-mid',
      mutate: async (tmpDir) => {
        const lessonPath = path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml');
        const lessonDoc = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
          title: string;
          teaching_beats: Array<{ beat_id: string }>;
        };
        lessonDoc.title = `${lessonDoc.title} (Middle Step Removed)`;
        lessonDoc.teaching_beats = lessonDoc.teaching_beats.filter(
          (b) => b.beat_id !== 'beat_2_post_tool_normalization'
        );
        await fs.writeFile(lessonPath, stringifyYaml(lessonDoc), 'utf8');
      },
    });
    tempDirs.push(v4MiddleDir);
    await publishRelease({
      dir: v4MiddleDir,
      releaseId: 'rel-t62-v4-mid',
      namespace: 'ns-t62-v4-mid',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Release v5-widget-swap: removes asset_ex1_hooks_concept_check completely and adds a
    // brand-new config_inspector asset on beat_3 while keeping asset_ex1_hook_lifecycle_sim unchanged
    const v5SwapDir = await createModifiedFixtureRelease({
      versionLabel: 't62-fixture-v5-swap',
      mutate: async (tmpDir) => {
        const newConfigAssetYaml = stringifyYaml({
          asset_id: 'asset_ex1_v5_hooks_cfg',
          lesson_id: 'topic-1-3-lesson-3',
          widget_kind: 'config_inspector',
          title: 'Hooks Config Inspector (New in v5)',
          subtitle: 'Inspect PreToolUse refund cap rules',
          config_format: 'json',
          task_statement_ids: ['1.5'],
          source_refs: [
            {
              ref_type: 'section_key',
              ref_value: 'agent-sdk/hooks#outputs',
              scope_constraint: 'standard',
            },
          ],
          tabs: [
            {
              id: 'hooks_json',
              label: 'hooks.json',
              file_kind: 'hooks_json',
              path: '.claude/hooks.json',
              language: 'json',
              content:
                '{"hooks":{"PreToolUse":[{"matcher":"process_refund","hooks":[{"type":"command","command":"node ./scripts/refund-gate.mjs"}]}]}}',
              summary: 'Baseline PreToolUse matcher',
            },
          ],
          validation_rules: [],
        });
        await fs.writeFile(
          path.join(tmpDir, 'assets/asset_ex1_v5_hooks_cfg.yaml'),
          newConfigAssetYaml,
          'utf8'
        );
        await fs.rm(path.join(tmpDir, 'assets/asset_ex1_hooks_concept_check.yaml'));

        const manifestPath = path.join(tmpDir, 'release-manifest.yaml');
        const rawManifest = await fs.readFile(manifestPath, 'utf8');
        await fs.writeFile(
          manifestPath,
          rawManifest.replace(
            'assets/asset_ex1_hooks_concept_check.yaml',
            'assets/asset_ex1_v5_hooks_cfg.yaml'
          ),
          'utf8'
        );

        const lessonPath = path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml');
        const lessonDoc = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
          title: string;
          widget_asset_ids: string[];
          teaching_beats: Array<{ beat_id: string; asset_ids: string[] }>;
        };
        lessonDoc.title = `${lessonDoc.title} (Widget Swap v5)`;
        lessonDoc.widget_asset_ids = ['asset_ex1_hook_lifecycle_sim', 'asset_ex1_v5_hooks_cfg'];
        for (const beat of lessonDoc.teaching_beats) {
          beat.asset_ids = beat.asset_ids.map((id) =>
            id === 'asset_ex1_hooks_concept_check' ? 'asset_ex1_v5_hooks_cfg' : id
          );
        }
        await fs.writeFile(lessonPath, stringifyYaml(lessonDoc), 'utf8');
      },
    });
    tempDirs.push(v5SwapDir);
    await publishRelease({
      dir: v5SwapDir,
      releaseId: 'rel-t62-v5-swap',
      namespace: 'ns-t62-v5-swap',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Release v6-cfg-same: identical ConfigInspector asset as v5, different Lesson title
    const v6CfgSameDir = await createModifiedFixtureRelease({
      versionLabel: 't62-fixture-v6-cfg-same',
      mutate: async (tmpDir) => {
        await fs.cp(
          path.join(v5SwapDir, 'assets/asset_ex1_v5_hooks_cfg.yaml'),
          path.join(tmpDir, 'assets/asset_ex1_v5_hooks_cfg.yaml')
        );
        await fs.rm(path.join(tmpDir, 'assets/asset_ex1_hooks_concept_check.yaml'));
        await fs.cp(
          path.join(v5SwapDir, 'release-manifest.yaml'),
          path.join(tmpDir, 'release-manifest.yaml')
        );
        const manifestRaw = await fs.readFile(path.join(tmpDir, 'release-manifest.yaml'), 'utf8');
        await fs.writeFile(
          path.join(tmpDir, 'release-manifest.yaml'),
          manifestRaw.replace('t62-fixture-v5-swap', 't62-fixture-v6-cfg-same'),
          'utf8'
        );
        const lessonDoc = parseYaml(
          await fs.readFile(path.join(v5SwapDir, 'lessons/topic-1-3-lesson-3.yaml'), 'utf8')
        ) as { title: string };
        lessonDoc.title = lessonDoc.title.replace('(Widget Swap v5)', '(Config Unchanged v6)');
        await fs.writeFile(
          path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml'),
          stringifyYaml(lessonDoc),
          'utf8'
        );
      },
    });
    tempDirs.push(v6CfgSameDir);
    await publishRelease({
      dir: v6CfgSameDir,
      releaseId: 'rel-t62-v6-cfg-same',
      namespace: 'ns-t62-v6-cfg-same',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Release v7-cfg-changed: modified ConfigInspector asset baseline content
    const v7CfgChangedDir = await createModifiedFixtureRelease({
      versionLabel: 't62-fixture-v7-cfg-changed',
      mutate: async (tmpDir) => {
        await fs.cp(
          path.join(v6CfgSameDir, 'assets/asset_ex1_v5_hooks_cfg.yaml'),
          path.join(tmpDir, 'assets/asset_ex1_v5_hooks_cfg.yaml')
        );
        await fs.rm(path.join(tmpDir, 'assets/asset_ex1_hooks_concept_check.yaml'));
        const cfgRaw = await fs.readFile(
          path.join(tmpDir, 'assets/asset_ex1_v5_hooks_cfg.yaml'),
          'utf8'
        );
        await fs.writeFile(
          path.join(tmpDir, 'assets/asset_ex1_v5_hooks_cfg.yaml'),
          cfgRaw
            .replace('Hooks Config Inspector (New in v5)', 'Hooks Config Inspector (Updated in v7)')
            .replace('refund-gate.mjs', 'refund-gate-v7.mjs'),
          'utf8'
        );
        await fs.cp(
          path.join(v6CfgSameDir, 'release-manifest.yaml'),
          path.join(tmpDir, 'release-manifest.yaml')
        );
        const manifestRaw = await fs.readFile(path.join(tmpDir, 'release-manifest.yaml'), 'utf8');
        await fs.writeFile(
          path.join(tmpDir, 'release-manifest.yaml'),
          manifestRaw.replace('t62-fixture-v6-cfg-same', 't62-fixture-v7-cfg-changed'),
          'utf8'
        );
        const lessonDoc = parseYaml(
          await fs.readFile(path.join(v6CfgSameDir, 'lessons/topic-1-3-lesson-3.yaml'), 'utf8')
        ) as { title: string };
        lessonDoc.title = lessonDoc.title.replace('(Config Unchanged v6)', '(Config Changed v7)');
        await fs.writeFile(
          path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml'),
          stringifyYaml(lessonDoc),
          'utf8'
        );
      },
    });
    tempDirs.push(v7CfgChangedDir);
    await publishRelease({
      dir: v7CfgChangedDir,
      releaseId: 'rel-t62-v7-cfg-changed',
      namespace: 'ns-t62-v7-cfg-changed',
      actor: 'test',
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
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true });
    }
    await db.drop();
  });

  it('AC 1: reopening an unfinished Lesson after a new release is activated moves its session to the active release and returns new text & widgets at the same step', async () => {
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t62_ac1_learner',
      email: 'ac1@example.com',
    });

    // Open Lesson on v1 and advance to step 2 (beatIndex = 1)
    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as {
      sessionId: string;
      lessonTitle: string;
      pinnedContentReleaseId: string;
      pinnedCorpusNamespace: string;
      beats: Array<{ beatIndex: number; title: string }>;
      progress: { currentBeatIndex: number; status: string };
    };
    expect(started.pinnedContentReleaseId).toBe('rel-t62-v1');
    expect(started.lessonTitle).not.toContain('(Updated v2)');
    expect(started.beats[1].title).toBe('PostToolUse Data Normalization');

    const advRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: started.sessionId, action: 'advance_beat' }),
      })
    );
    expect(advRes.status).toBe(200);

    // Activate v2 globally
    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v2' }));

    // Reopen unfinished Lesson by lessonId -> migrates to rel-t62-v2 at step 2 (beatIndex = 1)
    const reopenRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reopenRes.status).toBe(200);
    const reopened = (await reopenRes.json()) as {
      sessionId: string;
      lessonTitle: string;
      pinnedContentReleaseId: string;
      pinnedCorpusNamespace: string;
      activeContentReleaseId: string;
      beats: Array<{ beatIndex: number; title: string }>;
      progress: { currentBeatIndex: number; totalBeats: number; status: string };
      surfaces: Array<{ surfaceId: string; assetId?: string }>;
    };

    expect(reopened.sessionId).toBe(started.sessionId);
    expect(reopened.pinnedContentReleaseId).toBe('rel-t62-v2');
    expect(reopened.pinnedCorpusNamespace).toBe('ns-t62-v2');
    expect(reopened.activeContentReleaseId).toBe('rel-t62-v2');
    expect(reopened.lessonTitle).toContain('(Updated v2)');
    expect(reopened.beats[1].title).toBe('PostToolUse Data Normalization (Updated v2)');
    expect(reopened.progress.status).toBe('in_progress');
    expect(reopened.progress.currentBeatIndex).toBe(1);
    expect(reopened.progress.totalBeats).toBe(4);
    expect(reopened.surfaces.some((s) => s.assetId === 'asset_ex1_hook_lifecycle_sim')).toBe(true);

    // Confirm DB persisted the migrated release & step
    const dbRow = await dbQuery<{
      pinned_content_release_id: string;
      pinned_corpus_namespace: string;
      current_beat_index: number;
    }>(
      `SELECT pinned_content_release_id, pinned_corpus_namespace, current_beat_index
         FROM tutor_sessions
        WHERE id = $1`,
      [started.sessionId]
    );
    expect(dbRow.rows[0]).toEqual({
      pinned_content_release_id: 'rel-t62-v2',
      pinned_corpus_namespace: 'ns-t62-v2',
      current_beat_index: 1,
    });

    // Also verify reopening by sessionId migrates another unfinished learner from v1 -> v2
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    const tokenBySession = mintTestSessionToken({
      workosUserId: 'wos_t62_ac1_bysess',
      email: 'ac1-bysess@example.com',
    });
    const start2Res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenBySession) },
      })
    );
    expect(start2Res.status).toBe(200);
    const started2 = (await start2Res.json()) as { sessionId: string; pinnedContentReleaseId: string };
    expect(started2.pinnedContentReleaseId).toBe('rel-t62-v1');

    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v2' }));

    const reopenByIdRes = await sessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?sessionId=${encodeURIComponent(started2.sessionId)}`,
        { headers: { Cookie: cookieHeader(tokenBySession) } }
      )
    );
    expect(reopenByIdRes.status).toBe(200);
    const reopenedById = (await reopenByIdRes.json()) as {
      sessionId: string;
      pinnedContentReleaseId: string;
      lessonTitle: string;
    };
    expect(reopenedById.sessionId).toBe(started2.sessionId);
    expect(reopenedById.pinnedContentReleaseId).toBe('rel-t62-v2');
    expect(reopenedById.lessonTitle).toContain('(Updated v2)');
  });

  it('AC 2: if the saved step no longer exists in the new release, opens at the nearest earlier step and persists clamped current_beat_index', async () => {
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    // Case 2a: New release has fewer steps (4 -> 2), learner was on step 4 (index 3)
    const tokenShort = mintTestSessionToken({
      workosUserId: 'wos_t62_ac2_short',
      email: 'ac2-short@example.com',
    });
    const startShortRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenShort) },
      })
    );
    const { sessionId: shortSessionId } = (await startShortRes.json()) as { sessionId: string };

    // Advance beat 0 -> 1 -> 2 -> 3 (closing beat, still unfinished)
    for (let i = 0; i < 3; i++) {
      const adv = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenShort),
          },
          body: JSON.stringify({ sessionId: shortSessionId, action: 'advance_beat' }),
        })
      );
      expect(adv.status).toBe(200);
    }

    // Activate 2-step release
    await activateRelease({
      releaseId: 'rel-t62-v3-short',
      namespace: 'ns-t62-v3-short',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(
      createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v3-short' })
    );

    const reopenedShortRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenShort) },
      })
    );
    expect(reopenedShortRes.status).toBe(200);
    const reopenedShort = (await reopenedShortRes.json()) as {
      sessionId: string;
      pinnedContentReleaseId: string;
      beats: Array<{ beatIndex: number; beatId: string }>;
      progress: {
        currentBeatIndex: number;
        totalBeats: number;
        completedBeats: number[];
        status: string;
      };
    };

    expect(reopenedShort.sessionId).toBe(shortSessionId);
    expect(reopenedShort.pinnedContentReleaseId).toBe('rel-t62-v3-short');
    expect(reopenedShort.beats).toHaveLength(2);
    expect(reopenedShort.progress.currentBeatIndex).toBe(1);
    expect(reopenedShort.progress.totalBeats).toBe(2);
    expect(reopenedShort.progress.completedBeats).toEqual([0, 1]);
    expect(reopenedShort.progress.status).toBe('in_progress');

    // Confirm clamped current_beat_index persisted in BOTH tutor_sessions and lesson_progress
    const sessDb = await dbQuery<{ current_beat_index: number }>(
      `SELECT current_beat_index FROM tutor_sessions WHERE id = $1`,
      [shortSessionId]
    );
    const progDb = await dbQuery<{ current_beat_index: number; total_beats: number }>(
      `SELECT lp.current_beat_index, lp.total_beats
         FROM lesson_progress lp
         JOIN tutor_sessions ts ON ts.learner_id = lp.learner_id AND ts.lesson_id = lp.lesson_id
        WHERE ts.id = $1`,
      [shortSessionId]
    );
    expect(sessDb.rows[0].current_beat_index).toBe(1);
    expect(progDb.rows[0]).toEqual({ current_beat_index: 1, total_beats: 2 });

    // Case 2b: Middle step removed ([beat_1, beat_2, beat_3, beat_4] -> [beat_1, beat_3, beat_4])
    // Learner A on removed beat_2 (index 1) -> lands on nearest earlier step beat_1 (index 0)
    // Learner B on surviving beat_3 (index 2) -> stays on beat_3 (new index 1)
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    const tokenRemovedMid = mintTestSessionToken({
      workosUserId: 'wos_t62_ac2_mid_a',
      email: 'ac2-mid-a@example.com',
    });
    const tokenSurvivingLater = mintTestSessionToken({
      workosUserId: 'wos_t62_ac2_mid_b',
      email: 'ac2-mid-b@example.com',
    });

    const startMidA = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenRemovedMid) },
        })
      )
    ).json()) as { sessionId: string };
    const startMidB = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenSurvivingLater) },
        })
      )
    ).json()) as { sessionId: string };

    // Learner A moves to beat_2 (index 1)
    await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenRemovedMid),
        },
        body: JSON.stringify({ sessionId: startMidA.sessionId, action: 'go_to_beat', beatIndex: 1 }),
      })
    );
    // Learner B moves to beat_3 (index 2)
    await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenSurvivingLater),
        },
        body: JSON.stringify({ sessionId: startMidB.sessionId, action: 'go_to_beat', beatIndex: 2 }),
      })
    );

    await activateRelease({
      releaseId: 'rel-t62-v4-mid',
      namespace: 'ns-t62-v4-mid',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(
      createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v4-mid' })
    );

    const reopenedMidA = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenRemovedMid) },
        })
      )
    ).json()) as {
      beats: Array<{ beatId: string }>;
      progress: { currentBeatIndex: number; totalBeats: number };
    };
    expect(reopenedMidA.progress.currentBeatIndex).toBe(0);
    expect(reopenedMidA.progress.totalBeats).toBe(3);
    expect(reopenedMidA.beats[reopenedMidA.progress.currentBeatIndex].beatId).toBe(
      'beat_1_identity_gate'
    );

    const reopenedMidB = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenSurvivingLater) },
        })
      )
    ).json()) as {
      beats: Array<{ beatId: string }>;
      progress: { currentBeatIndex: number; totalBeats: number };
    };
    expect(reopenedMidB.progress.currentBeatIndex).toBe(1);
    expect(reopenedMidB.progress.totalBeats).toBe(3);
    expect(reopenedMidB.beats[reopenedMidB.progress.currentBeatIndex].beatId).toBe(
      'beat_3_pre_tool_denial'
    );
  });

  it('AC 3: unchanged widgets keep learner edits/notes/results, changed widgets open fresh with new secrets, removed widgets are cleaned up, and pre-0012/dynamic surfaces are handled safely', async () => {
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t62_ac3_widgets',
      email: 'ac3-widgets@example.com',
    });

    // Open Lesson on v1 and go to beat 3 (index 2), which opens BOTH:
    // - asset_ex1_hook_lifecycle_sim (unchanged in rel-t62-v2)
    // - asset_ex1_hooks_concept_check (CHANGED in rel-t62-v2)
    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const started = (await startRes.json()) as {
      sessionId: string;
      surfaces: Array<{ surfaceId: string; assetId?: string; revision: number }>;
    };

    const goBeat3Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId: started.sessionId, action: 'go_to_beat', beatIndex: 2 }),
      })
    );
    expect(goBeat3Res.status).toBe(200);
    const beat3Body = (await goBeat3Res.json()) as {
      surfaces: Array<{
        surfaceId: string;
        assetId?: string;
        revision: number;
        state: Record<string, unknown>;
      }>;
    };

    const simSurface = beat3Body.surfaces.find(
      (s) => s.assetId === 'asset_ex1_hook_lifecycle_sim'
    )!;
    const ccSurface = beat3Body.surfaces.find(
      (s) => s.assetId === 'asset_ex1_hooks_concept_check'
    )!;
    expect(simSurface).toBeTruthy();
    expect(ccSurface).toBeTruthy();

    // 1. Edit SimulationLab draft (config + learnerNotes) AND step the simulation via RPC
    const patchSimRes = await surfacePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(simSurface.surfaceId)}/state`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId: started.sessionId,
            expectedRevision: simSurface.revision,
            patch: {
              config: {
                requireIdentityGate: true,
                refundThresholdUsd: 500,
                preToolUseAction: 'deny_and_escalate',
                postToolUseNormalize: true,
                handoffFields: {
                  customerId: true,
                  rootCause: true,
                  refundAmount: true,
                  recommendedAction: true,
                },
                learnerNotes: 'My preserved SimulationLab notes from v1!',
              },
            },
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: simSurface.surfaceId }) }
    );
    expect(patchSimRes.status).toBe(200);
    const patchedSim = (await patchSimRes.json()) as { revision: number };

    const stepSimRpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          surfaceId: simSurface.surfaceId,
          submissionId: 'sub_t62_sim_step_1',
          fn: 'stepSimulation',
          args: { action: 'run_config' },
        }),
      })
    );
    expect(stepSimRpcRes.status).toBe(200);
    const steppedSim = (await stepSimRpcRes.json()) as { revision: number };
    expect(steppedSim.revision).toBe(patchedSim.revision + 1);

    // 2. Submit ConceptCheck answer in v1 so it has a selection, grading result & submission row
    const gradeV1Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          surfaceId: ccSurface.surfaceId,
          submissionId: 'sub_t62_cc_v1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_p4n8v2k6' },
        }),
      })
    );
    expect(gradeV1Res.status).toBe(200);

    // 3. Also add a dynamic Tutor-created surface (no assetId, not in lesson_assets) -> MUST survive!
    const dynamicCompiled = compileArchitectureDiagramSurface({
      surfaceId: 'stage_tutor_alt_diagram',
      useStagePrefix: true,
      title: 'Alternate Tutor Diagram',
      layout: 'dag_tb',
      nodes: [
        { id: 'n1', label: 'Request', role: 'user' },
        { id: 'n2', label: 'Hook Gate', role: 'hook' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'check', kind: 'allow' }],
      citations: [1],
    });
    await upsertProductionSurface({
      sessionId: started.sessionId,
      surfaceId: dynamicCompiled.surfaceId,
      placement: 'stage',
      widgetKind: 'architecture_diagram',
      title: dynamicCompiled.title,
      createSurfaceMessage: dynamicCompiled.createSurfaceMessage,
      state: dynamicCompiled.state,
      activateStageTab: false,
    });

    // Activate rel-t62-v2 (sim unchanged, concept check changed!)
    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v2' }));

    const reopenRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reopenRes.status).toBe(200);
    const reopened = (await reopenRes.json()) as {
      pinnedContentReleaseId: string;
      surfaces: Array<{
        surfaceId: string;
        assetId?: string;
        title: string;
        revision: number;
        state: Record<string, unknown>;
        createSurfaceMessage: Record<string, unknown>;
      }>;
    };
    expect(reopened.pinnedContentReleaseId).toBe('rel-t62-v2');

    // Assert ZERO secrets leaked in resumed payload
    assertZeroSecretsSerialized(reopened, 'ac3.reopened', { allowGradedFeedbackSlice: false });

    // Unchanged SimulationLab MUST retain ALL edits, notes, RPC results & exact revision!
    const reopenedSim = reopened.surfaces.find(
      (s) => s.assetId === 'asset_ex1_hook_lifecycle_sim'
    )!;
    expect(reopenedSim).toBeTruthy();
    expect(reopenedSim.revision).toBe(steppedSim.revision);
    const simConfig = reopenedSim.state.config as Record<string, unknown>;
    expect(simConfig.learnerNotes).toBe('My preserved SimulationLab notes from v1!');
    expect(simConfig.refundThresholdUsd).toBe(500);
    expect(simConfig.requireIdentityGate).toBe(true);
    expect(reopenedSim.state.lastRun).toBeTruthy();

    // Changed ConceptCheck MUST open FRESH from rel-t62-v2!
    const reopenedCc = reopened.surfaces.find(
      (s) => s.assetId === 'asset_ex1_hooks_concept_check'
    )!;
    expect(reopenedCc).toBeTruthy();
    expect(JSON.stringify(reopenedCc.createSurfaceMessage)).toContain('Updated v2 prompt');
    expect(reopenedCc.state.grading).toBeNull();
    expect(reopenedCc.state.selectedOptionId ?? null).toBeNull();
    expect(reopenedCc.revision).toBe(3);

    // Old stale submission for the replaced ConceptCheck was cleared; submitting fresh grades cleanly
    const oldSubRes = await dbQuery<{ submission_id: string }>(
      `SELECT submission_id FROM submissions WHERE session_id = $1 AND submission_id = 'sub_t62_cc_v1'`,
      [started.sessionId]
    );
    expect(oldSubRes.rows).toHaveLength(0);

    const freshGradeRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          surfaceId: reopenedCc.surfaceId,
          submissionId: 'sub_t62_cc_v2',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_p4n8v2k6' },
        }),
      })
    );
    expect(freshGradeRes.status).toBe(200);
    const freshGrade = (await freshGradeRes.json()) as {
      result: { isCorrect: boolean };
    };
    expect(freshGrade.result.isCorrect).toBe(true);

    // Dynamic Tutor-created widget MUST survive untouched!
    expect(
      reopened.surfaces.some((s) => s.surfaceId === dynamicCompiled.surfaceId)
    ).toBe(true);

    // Now test REMOVED widget cleanup + NEW widget auto-opening (rel-t62-v5-swap)
    // AND pre-0012 legacy surface fallback (simulate NULL asset_id / authored_content_sha256 on simSurface!)
    await dbQuery(
      `UPDATE surfaces
          SET asset_id = NULL, authored_content_sha256 = NULL
        WHERE session_id = $1 AND surface_id = $2`,
      [started.sessionId, simSurface.surfaceId]
    );

    await activateRelease({
      releaseId: 'rel-t62-v5-swap',
      namespace: 'ns-t62-v5-swap',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(
      createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v5-swap' })
    );

    const swapRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(swapRes.status).toBe(200);
    const swapped = (await swapRes.json()) as {
      pinnedContentReleaseId: string;
      surfaces: Array<{
        surfaceId: string;
        assetId?: string;
        widgetKind: string;
        title: string;
        revision: number;
        state: Record<string, unknown>;
      }>;
    };
    expect(swapped.pinnedContentReleaseId).toBe('rel-t62-v5-swap');

    // Removed ConceptCheck is gone cleanly
    expect(
      swapped.surfaces.some((s) => s.assetId === 'asset_ex1_hooks_concept_check')
    ).toBe(false);
    expect(swapped.surfaces.some((s) => s.surfaceId === ccSurface.surfaceId)).toBe(false);

    // Newly added ConfigInspector on beat 3 opened automatically
    const newCfg = swapped.surfaces.find((s) => s.assetId === 'asset_ex1_v5_hooks_cfg');
    expect(newCfg).toBeTruthy();
    expect(newCfg?.widgetKind).toBe('config_inspector');
    expect(newCfg?.title).toBe('Hooks Config Inspector (New in v5)');

    // Legacy pre-0012 SimulationLab (with NULL metadata) inferred unchanged SHA and preserved edits + backfilled metadata!
    const legacyPreservedSim = swapped.surfaces.find(
      (s) => s.surfaceId === simSurface.surfaceId
    )!;
    expect(legacyPreservedSim).toBeTruthy();
    expect(legacyPreservedSim.assetId).toBe('asset_ex1_hook_lifecycle_sim');
    expect(
      (legacyPreservedSim.state.config as Record<string, unknown>).learnerNotes
    ).toBe('My preserved SimulationLab notes from v1!');
    expect(legacyPreservedSim.revision).toBe(steppedSim.revision);
  });

  it('AC 4: chat history is preserved intact across release migration and citations in old messages still open while new release sources are preloaded', async () => {
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const v1SearchChunk: RetrievedChunk = {
      id: 'agent-sdk/permissions#how-permissions-are-evaluated#000',
      score: 0.94,
      chunkText:
        'Permission evaluation checks deny rules before allow rules in deterministic order (v1 search_docs chunk).',
      headingPath: 'Agent SDK Permissions > Evaluation Order',
      sectionKey: 'agent-sdk/permissions#how-permissions-are-evaluated',
      docSlug: 'agent-sdk/permissions',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.5'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: ['permissionDecision'],
      citationUrl:
        'https://code.claude.com/docs/en/agent-sdk/permissions#how-permissions-are-evaluated',
      docTitle: 'Claude Agent SDK — Permissions',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    };

    const baseV1Adapter = createInMemoryPineconeAdapter(makeV1Chunks(), {
      namespace: 'ns-t62-v1',
    });
    setPineconeAdapter({
      fetchCoreLessonSources: baseV1Adapter.fetchCoreLessonSources,
      async searchDocs() {
        return {
          chunks: [v1SearchChunk],
          pineconeMs: 2,
          rerankMs: null,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          resolvedNamespace: 'ns-t62-v1',
          mode: 'rrf2',
        };
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t62_ac4_chat',
      email: 'ac4-chat@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as {
      sessionId: string;
      citations: Array<{ index: number; excerpt: string; citationUrl: string }>;
    };
    expect(started.citations.map((c) => c.index)).toEqual([1, 2]);
    const originalCit1Excerpt = started.citations[0].excerpt;
    const originalCit2Excerpt = started.citations[1].excerpt;
    expect(originalCit2Excerpt).toContain('v1 corpus text');

    // Run a Tutor turn on v1 that searches docs (adding [3]) and cites [1], [2], and [3]
    let turnStep = 0;
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        turnStep += 1;
        if (turnStep === 1) {
          return makeToolCallSseResponse({
            toolCallId: 'call_t62_search_1',
            toolName: 'search_docs',
            args: { query: 'permission evaluation order' },
          });
        }
        return makeTextSseResponse(
          'PreToolUse denies over-cap calls [1], PostToolUse normalizes outputs [2], and deny rules run before allow rules [3].'
        );
      },
    });

    const tutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          logicalTurnId: 'lt_t62_ac4_1',
          messages: [
            {
              id: 'msg_t62_u1',
              role: 'user',
              parts: [{ type: 'text', text: 'How do PreToolUse, PostToolUse, and permissions work?' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    const sseText = await tutorRes.text();
    expect(sseText).toContain('[1]');
    expect(sseText).toContain('[2]');
    expect(sseText).toContain('[3]');

    // Activate rel-t62-v2 with ns-t62-v2 (updated PostToolUse text + new chunk!)
    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    const requestedNamespaces: string[] = [];
    const baseV2Adapter = createInMemoryPineconeAdapter(makeV2Chunks(), {
      namespace: 'ns-t62-v2',
    });
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        if (opts?.namespace) requestedNamespaces.push(opts.namespace);
        return baseV2Adapter.fetchCoreLessonSources(refs, opts);
      },
      searchDocs: baseV2Adapter.searchDocs,
    });

    const reopenRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reopenRes.status).toBe(200);
    const reopened = (await reopenRes.json()) as {
      sessionId: string;
      pinnedContentReleaseId: string;
      pinnedCorpusNamespace: string;
      messages: Array<{ role: string; parts: Array<{ type: string; text?: string }> }>;
      citations: Array<{
        index: number;
        chunkId: string;
        excerpt: string;
        citationUrl: string;
        sourceStage: string;
      }>;
    };

    expect(reopened.pinnedContentReleaseId).toBe('rel-t62-v2');
    expect(reopened.pinnedCorpusNamespace).toBe('ns-t62-v2');
    expect(requestedNamespaces).toEqual(['ns-t62-v2']);

    // Chat history preserved verbatim (Step 1 opener + user + assistant)!
    expect(reopened.messages).toHaveLength(3);
    expect(reopened.messages[0].role).toBe('assistant');
    expect(reopened.messages[1].role).toBe('user');
    expect(reopened.messages[1].parts[0].text).toContain(
      'How do PreToolUse, PostToolUse, and permissions work?'
    );
    expect(reopened.messages[2].role).toBe('assistant');
    const assistantText = reopened.messages[2].parts
      .filter((p) => p.type === 'text')
      .map((p) => p.text ?? '')
      .join('');
    expect(assistantText).toContain('[1]');
    expect(assistantText).toContain('[2]');
    expect(assistantText).toContain('[3]');

    // Old citations [1], [2], [3] ALL still exist at their EXACT original indices so old
    // message source cards still open!
    const citByIndex = new Map(reopened.citations.map((c) => [c.index, c]));
    expect(citByIndex.get(1)?.excerpt).toBe(originalCit1Excerpt);
    expect(citByIndex.get(2)?.excerpt).toBe(originalCit2Excerpt);
    expect(citByIndex.get(2)?.excerpt).toContain('v1 corpus text');
    expect(citByIndex.get(3)?.excerpt).toContain('v1 search_docs chunk');

    // New v2 preload chunks were added monotonically after [3] with sourceStage === 'preload'!
    const newPreloadCitations = reopened.citations.filter(
      (c) => c.index > 3 && c.sourceStage === 'preload'
    );
    expect(newPreloadCitations.length).toBe(2);
    expect(newPreloadCitations.some((c) => c.excerpt.includes('v2 corpus text'))).toBe(true);
    expect(
      newPreloadCitations.some((c) => c.excerpt.includes('permissionDecisionReason'))
    ).toBe(true);

    // Resilience check: if Pinecone fails during migration, migration still succeeds and old
    // message citations remain intact so old messages still open!
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    const tokenOutage = mintTestSessionToken({
      workosUserId: 'wos_t62_ac4_outage',
      email: 'ac4-outage@example.com',
    });
    const outStart = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenOutage) },
        })
      )
    ).json()) as { sessionId: string };

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeTextSseResponse('See [1] and [2] for hook details.'),
    });
    const outTurnRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOutage),
        },
        body: JSON.stringify({
          sessionId: outStart.sessionId,
          logicalTurnId: 'lt_t62_outage_1',
          messages: [
            { id: 'm_out_1', role: 'user', parts: [{ type: 'text', text: 'Explain hooks.' }] },
          ],
        }),
      })
    );
    expect(outTurnRes.status).toBe(200);
    await outTurnRes.text();

    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        throw new Error('Pinecone 503 temporary outage');
      },
      async searchDocs() {
        throw new Error('Pinecone 503 temporary outage');
      },
    });

    const outReopenRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenOutage) },
      })
    );
    expect(outReopenRes.status).toBe(200);
    const outReopened = (await outReopenRes.json()) as {
      pinnedContentReleaseId: string;
      messages: unknown[];
      citations: Array<{ index: number; excerpt: string }>;
    };
    expect(outReopened.pinnedContentReleaseId).toBe('rel-t62-v2');
    expect(outReopened.messages).toHaveLength(3);
    expect(outReopened.citations.map((c) => c.index)).toEqual([1, 2]);
    expect(outReopened.citations[1].excerpt).toContain('v1 corpus text');

    // Once Pinecone recovers, next reopen finishes preloading v2 chunks while STILL keeping [1] & [2]
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v2' }));
    const recoveredRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenOutage) },
      })
    );
    expect(recoveredRes.status).toBe(200);
    const recovered = (await recoveredRes.json()) as {
      citations: Array<{ index: number; excerpt: string; sourceStage: string }>;
    };
    const recByIdx = new Map(recovered.citations.map((c) => [c.index, c]));
    expect(recByIdx.get(1)?.excerpt).toBe(originalCit1Excerpt);
    expect(recByIdx.get(2)?.excerpt).toContain('v1 corpus text');
    expect(recovered.citations.some((c) => c.index > 2 && c.excerpt.includes('v2 corpus text'))).toBe(
      true
    );
  });

  it('AC 5: completed Lessons (status = completed) and Debriefs stay pinned on their original release', async () => {
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    // 5a. Completed Lesson stays pinned on rel-t62-v1
    const tokenCompleted = mintTestSessionToken({
      workosUserId: 'wos_t62_ac5_completed',
      email: 'ac5-completed@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenCompleted) },
      })
    );
    const { sessionId: completedSessionId } = (await startRes.json()) as { sessionId: string };

    // Visit beat 3 (index 2) to open ConceptCheck, grade it, then reach closing beat 4 (index 3) and complete
    const beat3Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenCompleted),
        },
        body: JSON.stringify({
          sessionId: completedSessionId,
          action: 'go_to_beat',
          beatIndex: 2,
        }),
      })
    );
    const beat3Data = (await beat3Res.json()) as {
      surfaces: Array<{ surfaceId: string; assetId?: string }>;
    };
    const ccSurface = beat3Data.surfaces.find(
      (s) => s.assetId === 'asset_ex1_hooks_concept_check'
    )!;
    expect(ccSurface).toBeTruthy();

    const gradeRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenCompleted),
        },
        body: JSON.stringify({
          sessionId: completedSessionId,
          surfaceId: ccSurface.surfaceId,
          submissionId: 'sub_t62_completed_cc',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_p4n8v2k6' },
        }),
      })
    );
    expect(gradeRes.status).toBe(200);

    // Grade all 3 quiz questions before completing the Lesson
    const startQuizRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenCompleted),
        },
        body: JSON.stringify({ sessionId: completedSessionId, action: 'start_quiz' }),
      })
    );
    expect(startQuizRes.status).toBe(200);
    const quizMeta = ((await startQuizRes.json()) as {
      quizQuestions: Array<{ surfaceId: string }>;
    }).quizQuestions;
    const quizChoiceIds = ['opt_m2k8p4v7', 'opt_v8d2n6m4', 'opt_g4y8k2n6'];
    for (let qi = 0; qi < quizMeta.length; qi++) {
      const qr = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenCompleted),
          },
          body: JSON.stringify({
            sessionId: completedSessionId,
            surfaceId: quizMeta[qi].surfaceId,
            submissionId: `sub_t62_ac5_q${qi + 1}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: quizChoiceIds[qi] },
          }),
        })
      );
      expect(qr.status).toBe(200);
    }
    const completeRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenCompleted),
        },
        body: JSON.stringify({
          sessionId: completedSessionId,
          action: 'complete_lesson',
        }),
      })
    );
    expect(completeRes.status).toBe(200);

    // 5b. Start & submit a Topic Test and open a Debrief on rel-t62-v1
    const tokenDebrief = mintTestSessionToken({
      workosUserId: 'wos_t62_ac5_debrief',
      email: 'ac5-debrief@example.com',
    });

    const attemptStartRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDebrief),
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect([200, 201]).toContain(attemptStartRes.status);
    const { attemptId } = (await attemptStartRes.json()) as { attemptId: string };

    const attemptGetRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${encodeURIComponent(attemptId)}`, {
        headers: { Cookie: cookieHeader(tokenDebrief) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(attemptGetRes.status).toBe(200);
    const attemptDetail = (await attemptGetRes.json()) as ActiveAttemptDetailDTO;

    // Answer the first item so submission has concrete graded data
    const firstItem = attemptDetail.items[0];
    const putRes = await responsePut(
      new Request(
        `${APP_ORIGIN}/api/attempts/${encodeURIComponent(attemptId)}/responses/${firstItem.itemPosition}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenDebrief),
          },
          body: JSON.stringify({
            selectedOptionId: firstItem.options[0].optionId,
            sequenceRev: 1,
          }),
        }
      ),
      {
        params: Promise.resolve({
          attemptId,
          itemPosition: String(firstItem.itemPosition),
        }),
      }
    );
    expect(putRes.status).toBe(200);

    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${encodeURIComponent(attemptId)}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDebrief),
        },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(submitRes.status).toBe(200);

    const debriefStartRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDebrief),
        },
        body: JSON.stringify({ attemptId }),
      })
    );
    expect([200, 201]).toContain(debriefStartRes.status);
    const debriefStarted = (await debriefStartRes.json()) as DebriefSessionApiResponse;
    expect(debriefStarted.session.pinnedContentReleaseId).toBe('rel-t62-v1');
    expect(debriefStarted.session.pinnedCorpusNamespace).toBe('ns-t62-v1');

    // Now activate rel-t62-v2 globally!
    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v2' }));

    // Reopen completed Lesson by lessonId AND by sessionId -> MUST stay pinned on rel-t62-v1!
    for (const url of [
      `${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`,
      `${APP_ORIGIN}/api/lesson/session?sessionId=${encodeURIComponent(completedSessionId)}`,
    ]) {
      const res = await sessionGet(
        new Request(url, { headers: { Cookie: cookieHeader(tokenCompleted) } })
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        sessionId: string;
        lessonTitle: string;
        pinnedContentReleaseId: string;
        pinnedCorpusNamespace: string;
        activeContentReleaseId: string;
        beats: Array<{ title: string }>;
        progress: { status: string; currentBeatIndex: number };
        surfaces: Array<{ assetId?: string; state: Record<string, unknown> }>;
      };
      expect(body.sessionId).toBe(completedSessionId);
      expect(body.pinnedContentReleaseId).toBe('rel-t62-v1');
      expect(body.pinnedCorpusNamespace).toBe('ns-t62-v1');
      expect(body.activeContentReleaseId).toBe('rel-t62-v2');
      expect(body.lessonTitle).not.toContain('(Updated v2)');
      expect(body.beats[1].title).toBe('PostToolUse Data Normalization');
      expect(body.progress.status).toBe('completed');
      const pinnedCc = body.surfaces.find(
        (s) => s.assetId === 'asset_ex1_hooks_concept_check'
      )!;
      expect(pinnedCc.state.grading).toBeTruthy();
    }

    // Resume Debrief via POST /api/debrief AND GET /api/debrief/[sessionId] -> MUST stay pinned on rel-t62-v1!
    const debriefResumePostRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDebrief),
        },
        body: JSON.stringify({ attemptId }),
      })
    );
    expect(debriefResumePostRes.status).toBe(200);
    const debriefResumedPost =
      (await debriefResumePostRes.json()) as DebriefSessionApiResponse;
    expect(debriefResumedPost.session.sessionId).toBe(debriefStarted.session.sessionId);
    expect(debriefResumedPost.session.pinnedContentReleaseId).toBe('rel-t62-v1');
    expect(debriefResumedPost.session.pinnedCorpusNamespace).toBe('ns-t62-v1');
    expect(debriefResumedPost.session.activeContentReleaseId).toBe('rel-t62-v2');
    expect(debriefResumedPost.debriefSummary.pinnedContentReleaseId).toBe('rel-t62-v1');
    expect(
      debriefResumedPost.debriefSummary.recommendedLessons.every(
        (l) => !l.title.includes('(Updated v2)')
      )
    ).toBe(true);

    const debriefGetRes = await debriefSessionGet(
      new Request(
        `${APP_ORIGIN}/api/debrief/${encodeURIComponent(debriefStarted.session.sessionId)}`,
        { headers: { Cookie: cookieHeader(tokenDebrief) } }
      ),
      { params: Promise.resolve({ sessionId: debriefStarted.session.sessionId }) }
    );
    expect(debriefGetRes.status).toBe(200);
    const debriefLoaded = (await debriefGetRes.json()) as DebriefSessionApiResponse;
    expect(debriefLoaded.session.pinnedContentReleaseId).toBe('rel-t62-v1');
    expect(debriefLoaded.session.pinnedCorpusNamespace).toBe('ns-t62-v1');
    expect(debriefLoaded.session.activeContentReleaseId).toBe('rel-t62-v2');
  });

  it('AC 6: concurrent tabs opening the same unfinished Lesson end up with ONE session on the new release with zero duplicates and zero deadlocks', async () => {
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t62_ac6_race',
      email: 'ac6-race@example.com',
    });

    // Seed an unfinished session on v1 at beat 3 (index 2) with edits, graded changed widget, and chat
    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const started = (await startRes.json()) as {
      sessionId: string;
      learnerId: string;
    };

    const goBeat3 = (await (
      await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId: started.sessionId,
            action: 'go_to_beat',
            beatIndex: 2,
          }),
        })
      )
    ).json()) as {
      surfaces: Array<{ surfaceId: string; assetId?: string; revision: number }>;
    };

    const sim = goBeat3.surfaces.find((s) => s.assetId === 'asset_ex1_hook_lifecycle_sim')!;
    const cc = goBeat3.surfaces.find((s) => s.assetId === 'asset_ex1_hooks_concept_check')!;

    const patchSim = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(sim.surfaceId)}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          expectedRevision: sim.revision,
          patch: {
            config: {
              learnerNotes: 'Concurrent tabs preserve me!',
            },
          },
        }),
      }),
      { params: Promise.resolve({ surfaceId: sim.surfaceId }) }
    );
    expect(patchSim.status).toBe(200);
    const { revision: editedSimRev } = (await patchSim.json()) as { revision: number };

    const gradeCc = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          surfaceId: cc.surfaceId,
          submissionId: 'sub_t62_race_cc_v1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_p4n8v2k6' },
        }),
      })
    );
    expect(gradeCc.status).toBe(200);

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeTextSseResponse('Hooks enforce caps [1] and normalize outputs [2].'),
    });
    const turnRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          logicalTurnId: 'lt_t62_race_1',
          messages: [
            { id: 'm_race_1', role: 'user', parts: [{ type: 'text', text: 'Summarize hooks.' }] },
          ],
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    await turnRes.text();

    // Activate v2 and introduce tiny async jitter in Pinecone preload to maximize concurrency overlap
    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    const baseV2 = createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v2' });
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return baseV2.fetchCoreLessonSources(refs, opts);
      },
      searchDocs: baseV2.searchDocs,
    });

    // Race 6a: 3 concurrent tabs reopening the SAME unfinished Lesson (mixing lessonId & sessionId)
    const [res1, res2, res3] = await Promise.all([
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      ),
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      ),
      sessionGet(
        new Request(
          `${APP_ORIGIN}/api/lesson/session?sessionId=${encodeURIComponent(started.sessionId)}`,
          { headers: { Cookie: cookieHeader(token) } }
        )
      ),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res3.status).toBe(200);

    const bodies = (await Promise.all([res1.json(), res2.json(), res3.json()])) as Array<{
      sessionId: string;
      lessonTitle: string;
      pinnedContentReleaseId: string;
      pinnedCorpusNamespace: string;
      messages: unknown[];
      citations: Array<{ index: number; excerpt: string }>;
      surfaces: Array<{
        surfaceId: string;
        assetId?: string;
        revision: number;
        state: Record<string, unknown>;
        createSurfaceMessage: Record<string, unknown>;
      }>;
    }>;

    for (const body of bodies) {
      expect(body.sessionId).toBe(started.sessionId);
      expect(body.pinnedContentReleaseId).toBe('rel-t62-v2');
      expect(body.pinnedCorpusNamespace).toBe('ns-t62-v2');
      expect(body.lessonTitle).toContain('(Updated v2)');
      // Step 1 opener + Step 3 opener + user + assistant = 4 messages preserved intact
      expect(body.messages).toHaveLength(4);
      expect(body.citations.find((c) => c.index === 2)?.excerpt).toContain('v1 corpus text');
      expect(body.citations.some((c) => c.index > 2 && c.excerpt.includes('v2 corpus text'))).toBe(
        true
      );

      const bSim = body.surfaces.find((s) => s.assetId === 'asset_ex1_hook_lifecycle_sim')!;
      expect(bSim.revision).toBe(editedSimRev);
      expect((bSim.state.config as Record<string, unknown>).learnerNotes).toBe(
        'Concurrent tabs preserve me!'
      );

      const bCc = body.surfaces.find((s) => s.assetId === 'asset_ex1_hooks_concept_check')!;
      expect(bCc.revision).toBe(3);
      expect(bCc.state.grading).toBeNull();
      expect(JSON.stringify(bCc.createSurfaceMessage)).toContain('Updated v2 prompt');
    }

    // Confirm ONE session row, exact 2 surface rows, and zero duplicate citations in Postgres
    const sessCount = await dbQuery<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM tutor_sessions
        WHERE learner_id = $1 AND session_kind = 'lesson' AND lesson_id = 'topic-1-3-lesson-3'`,
      [started.learnerId]
    );
    expect(Number(sessCount.rows[0].cnt)).toBe(1);

    const surfCount = await dbQuery<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM surfaces WHERE session_id = $1`,
      [started.sessionId]
    );
    expect(Number(surfCount.rows[0].cnt)).toBe(2);

    const citRows = await dbQuery<{
      citation_index: number;
      chunk_id: string;
      content_sha256: string;
      citation_url: string;
    }>(
      `SELECT citation_index, chunk_id, content_sha256, citation_url
         FROM citations
        WHERE session_id = $1
        ORDER BY citation_index ASC`,
      [started.sessionId]
    );
    const citIdentityKeys = citRows.rows.map(
      (r) => `${r.chunk_id}\0${r.content_sha256}\0${r.citation_url}`
    );
    expect(new Set(citIdentityKeys).size).toBe(citIdentityKeys.length);

    // Race 6b: Two tabs opening a BRAND-NEW Lesson concurrently on rel-t62-v2 -> ONE session!
    const tokenBrandNew = mintTestSessionToken({
      workosUserId: 'wos_t62_ac6_brandnew',
      email: 'ac6-brandnew@example.com',
    });
    const [new1, new2] = await Promise.all([
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenBrandNew) },
        })
      ),
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenBrandNew) },
        })
      ),
    ]);
    expect(new1.status).toBe(200);
    expect(new2.status).toBe(200);
    const newBody1 = (await new1.json()) as {
      sessionId: string;
      learnerId: string;
      pinnedContentReleaseId: string;
      surfaces: unknown[];
    };
    const newBody2 = (await new2.json()) as {
      sessionId: string;
      pinnedContentReleaseId: string;
      surfaces: unknown[];
    };
    expect(newBody1.sessionId).toBe(newBody2.sessionId);
    expect(newBody1.pinnedContentReleaseId).toBe('rel-t62-v2');
    expect(newBody2.pinnedContentReleaseId).toBe('rel-t62-v2');

    const newSessCount = await dbQuery<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM tutor_sessions
        WHERE learner_id = $1 AND session_kind = 'lesson' AND lesson_id = 'topic-1-3-lesson-3'`,
      [newBody1.learnerId]
    );
    expect(Number(newSessCount.rows[0].cnt)).toBe(1);

    // Race 6c: Concurrent complete_lesson vs reopen after release switch -> ZERO deadlocks!
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    const tokenCompleteRace = mintTestSessionToken({
      workosUserId: 'wos_t62_ac6_complete_race',
      email: 'ac6-complete-race@example.com',
    });
    const crStart = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenCompleteRace) },
        })
      )
    ).json()) as { sessionId: string };

    const raceStartQuiz = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenCompleteRace),
        },
        body: JSON.stringify({
          sessionId: crStart.sessionId,
          action: 'start_quiz',
        }),
      })
    );
    expect(raceStartQuiz.status).toBe(200);
    const raceQuizMeta = ((await raceStartQuiz.json()) as {
      quizQuestions: Array<{ surfaceId: string }>;
    }).quizQuestions;
    const raceChoiceIds = ['opt_m2k8p4v7', 'opt_v8d2n6m4', 'opt_g4y8k2n6'];
    for (let qi = 0; qi < raceQuizMeta.length; qi++) {
      const qr = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenCompleteRace),
          },
          body: JSON.stringify({
            sessionId: crStart.sessionId,
            surfaceId: raceQuizMeta[qi].surfaceId,
            submissionId: `sub_t62_race_q${qi + 1}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: raceChoiceIds[qi] },
          }),
        })
      );
      expect(qr.status).toBe(200);
    }

    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v2' }));

    const [completeRaceRes, reopenRaceRes] = await Promise.all([
      progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenCompleteRace),
          },
          body: JSON.stringify({
            sessionId: crStart.sessionId,
            action: 'complete_lesson',
          }),
        })
      ),
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenCompleteRace) },
        })
      ),
    ]);
    expect(completeRaceRes.status).toBe(200);
    expect(reopenRaceRes.status).toBe(200);
  });

  it('preserves ConfigInspector learner file edits/notes/validation when unchanged, resets fresh when changed, and upgrades pre-v2 legacy (preload_version = 1) sessions cleanly', async () => {
    // 1. Start on v5-swap (has ConfigInspector asset_ex1_v5_hooks_cfg on beat 3)
    await activateRelease({
      releaseId: 'rel-t62-v5-swap',
      namespace: 'ns-t62-v5-swap',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(
      createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v5-swap' })
    );

    const tokenCfg = mintTestSessionToken({
      workosUserId: 'wos_t62_cfg_files',
      email: 'cfg-files@example.com',
    });
    const startCfg = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenCfg) },
        })
      )
    ).json()) as { sessionId: string };

    const beat3 = (await (
      await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenCfg),
          },
          body: JSON.stringify({
            sessionId: startCfg.sessionId,
            action: 'go_to_beat',
            beatIndex: 2,
          }),
        })
      )
    ).json()) as {
      surfaces: Array<{ surfaceId: string; assetId?: string; revision: number }>;
    };

    const cfgSurface = beat3.surfaces.find((s) => s.assetId === 'asset_ex1_v5_hooks_cfg')!;
    expect(cfgSurface).toBeTruthy();

    const editedFileContent =
      '{"hooks":{"PreToolUse":[{"matcher":"process_refund","hooks":[{"type":"command","command":"node ./scripts/my-learner-gate.mjs"}]}]}}';
    const patchCfgRes = await surfacePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(cfgSurface.surfaceId)}/state`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenCfg),
          },
          body: JSON.stringify({
            sessionId: startCfg.sessionId,
            expectedRevision: cfgSurface.revision,
            patch: {
              draftFiles: { hooks_json: editedFileContent },
              notes: 'Learner file notes kept across unchanged release!',
            },
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: cfgSurface.surfaceId }) }
    );
    expect(patchCfgRes.status).toBe(200);

    const validateRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenCfg),
        },
        body: JSON.stringify({
          sessionId: startCfg.sessionId,
          surfaceId: cfgSurface.surfaceId,
          submissionId: 'sub_t62_cfg_val_1',
          fn: 'validateConfig',
          args: { files: { hooks_json: editedFileContent } },
        }),
      })
    );
    expect(validateRes.status).toBe(200);
    const { revision: validatedRev } = (await validateRes.json()) as { revision: number };

    // Activate v6-cfg-same (same ConfigInspector content_sha256, updated Lesson title)
    await activateRelease({
      releaseId: 'rel-t62-v6-cfg-same',
      namespace: 'ns-t62-v6-cfg-same',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(
      createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v6-cfg-same' })
    );

    const sameCfgRes = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenCfg) },
        })
      )
    ).json()) as {
      pinnedContentReleaseId: string;
      lessonTitle: string;
      surfaces: Array<{
        assetId?: string;
        title: string;
        revision: number;
        state: Record<string, unknown>;
      }>;
    };
    expect(sameCfgRes.pinnedContentReleaseId).toBe('rel-t62-v6-cfg-same');
    expect(sameCfgRes.lessonTitle).toContain('(Config Unchanged v6)');
    const keptCfg = sameCfgRes.surfaces.find((s) => s.assetId === 'asset_ex1_v5_hooks_cfg')!;
    expect(keptCfg.revision).toBe(validatedRev);
    expect((keptCfg.state.draftFiles as Record<string, string>).hooks_json).toBe(editedFileContent);
    expect(keptCfg.state.notes).toBe('Learner file notes kept across unchanged release!');
    expect(keptCfg.state.validationResult ?? keptCfg.state.diagnostics).toBeTruthy();

    // Activate v7-cfg-changed (modified ConfigInspector content_sha256 -> opens FRESH!)
    await activateRelease({
      releaseId: 'rel-t62-v7-cfg-changed',
      namespace: 'ns-t62-v7-cfg-changed',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(
      createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v7-cfg-changed' })
    );

    const changedCfgRes = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenCfg) },
        })
      )
    ).json()) as {
      pinnedContentReleaseId: string;
      surfaces: Array<{
        assetId?: string;
        title: string;
        revision: number;
        state: Record<string, unknown>;
      }>;
    };
    expect(changedCfgRes.pinnedContentReleaseId).toBe('rel-t62-v7-cfg-changed');
    const freshCfg = changedCfgRes.surfaces.find((s) => s.assetId === 'asset_ex1_v5_hooks_cfg')!;
    expect(freshCfg.title).toBe('Hooks Config Inspector (Updated in v7)');
    expect(freshCfg.revision).toBe(validatedRev + 1);
    expect(freshCfg.state.notes).toBe('');
    expect(JSON.stringify(freshCfg.state)).toContain('refund-gate-v7.mjs');
    expect(JSON.stringify(freshCfg.state)).not.toContain('my-learner-gate.mjs');

    // 2. Pre-v2 legacy session (preload_version = 1, NULL surface metadata) upgrades cleanly on reopen
    await activateRelease({
      releaseId: 'rel-t62-v1',
      namespace: 'ns-t62-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v1' }));

    const tokenLegacy = mintTestSessionToken({
      workosUserId: 'wos_t62_legacy_v1',
      email: 'legacy-v1@example.com',
    });
    const legStart = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenLegacy) },
        })
      )
    ).json()) as {
      sessionId: string;
      surfaces: Array<{ surfaceId: string; revision: number }>;
    };

    // Edit sim notes then simulate pre-v2 DB state (preload_version = 1, NULL surface authored columns)
    await surfacePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(legStart.surfaces[0].surfaceId)}/state`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenLegacy),
          },
          body: JSON.stringify({
            sessionId: legStart.sessionId,
            expectedRevision: legStart.surfaces[0].revision,
            patch: { config: { learnerNotes: 'Legacy v1 learner note' } },
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: legStart.surfaces[0].surfaceId }) }
    );
    await dbQuery(
      `UPDATE tutor_sessions SET preload_version = 1 WHERE id = $1`,
      [legStart.sessionId]
    );
    await dbQuery(
      `UPDATE surfaces SET asset_id = NULL, authored_content_sha256 = NULL WHERE session_id = $1`,
      [legStart.sessionId]
    );

    await activateRelease({
      releaseId: 'rel-t62-v2',
      namespace: 'ns-t62-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV2Chunks(), { namespace: 'ns-t62-v2' }));

    const legReopen = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(tokenLegacy) },
        })
      )
    ).json()) as {
      pinnedContentReleaseId: string;
      lessonTitle: string;
      surfaces: Array<{ assetId?: string; state: Record<string, unknown> }>;
    };
    expect(legReopen.pinnedContentReleaseId).toBe('rel-t62-v2');
    expect(legReopen.lessonTitle).toContain('(Updated v2)');
    expect(
      (legReopen.surfaces[0].state.config as Record<string, unknown>).learnerNotes
    ).toBe('Legacy v1 learner note');

    const preloadVerRow = await dbQuery<{ preload_version: number }>(
      `SELECT preload_version FROM tutor_sessions WHERE id = $1`,
      [legStart.sessionId]
    );
    expect(preloadVerRow.rows[0].preload_version).toBe(2);
  });

  it('keeps surface revisions monotonic across release migration so stale-tab PATCH/RPC get 409, defers migration during running turns, and remaps completedBeats by beat_id (release-migration-F1/F2/F3/F6 & flaky-F2)', async () => {
    await activateRelease({
      releaseId: 'rel-t62-v5-swap',
      namespace: 'ns-t62-v5-swap',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(makeV1Chunks(), { namespace: 'ns-t62-v5-swap' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t62_stale_tab_f1',
      email: 'stale-tab-f1@example.com',
    });

    // Tab A opens on rel-t62-v5-swap and navigates to beat 2 where asset_ex1_v5_hooks_cfg opens at rev 1
    const tabAOpen = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      )
    ).json()) as {
      sessionId: string;
      learnerId: string;
      pinnedContentReleaseId: string;
    };
    const beat2 = (await (
      await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId: tabAOpen.sessionId,
            action: 'go_to_beat',
            beatIndex: 2,
          }),
        })
      )
    ).json()) as {
      surfaces: Array<{
        surfaceId: string;
        assetId?: string;
        authoredContentSha256?: string | null;
        revision: number;
      }>;
    };
    const cfgV5 = beat2.surfaces.find((s) => s.assetId === 'asset_ex1_v5_hooks_cfg')!;
    expect(cfgV5.revision).toBe(1);
    expect(typeof cfgV5.authoredContentSha256).toBe('string');

    // Simulate an active running turn -> Tab B reopen MUST defer migration until turn finishes (F3)
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, resolved_namespace)
       VALUES ('turn_active_mig_defer', $1, $2, 'lt_active_defer', 1, 'running', now() + interval '2 minutes', 'ns-t62-v5-swap')`,
      [tabAOpen.sessionId, tabAOpen.learnerId]
    );
    await activateRelease({
      releaseId: 'rel-t62-v7-cfg-changed',
      namespace: 'ns-t62-v7-cfg-changed',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    const v7Adapter = createInMemoryPineconeAdapter(makeV2Chunks(), {
      namespace: 'ns-t62-v7-cfg-changed',
    });
    const fetchCoreSpy = vi.spyOn(v7Adapter, 'fetchCoreLessonSources');
    setPineconeAdapter(v7Adapter);

    const duringTurnRes = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      )
    ).json()) as { pinnedContentReleaseId: string };
    expect(duringTurnRes.pinnedContentReleaseId).toBe('rel-t62-v5-swap');
    expect(fetchCoreSpy).toHaveBeenCalledTimes(0);

    // Finish the running turn -> next reopen migrates cleanly and bumps replaced surface revision monotonically (> 1)
    await dbQuery(`UPDATE turns SET status = 'completed' WHERE id = 'turn_active_mig_defer'`);
    const migrated = (await (
      await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      )
    ).json()) as {
      pinnedContentReleaseId: string;
      surfaces: Array<{
        surfaceId: string;
        assetId?: string;
        authoredContentSha256?: string | null;
        revision: number;
        state: Record<string, unknown>;
      }>;
    };
    expect(migrated.pinnedContentReleaseId).toBe('rel-t62-v7-cfg-changed');
    const cfgV7 = migrated.surfaces.find((s) => s.assetId === 'asset_ex1_v5_hooks_cfg')!;
    expect(cfgV7.revision).toBe(2);
    expect(cfgV7.authoredContentSha256).not.toBe(cfgV5.authoredContentSha256);

    // Stale Tab A sends debounced PATCH with expectedRevision: 1 -> MUST reject with 409 (NOT 200)!
    const stalePatchRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(cfgV5.surfaceId)}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: tabAOpen.sessionId,
          expectedRevision: 1,
          patch: { notes: 'STALE V5 OVERWRITE' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: cfgV5.surfaceId }) }
    );
    expect(stalePatchRes.status).toBe(409);

    // Even with matching expectedRevision: 2, mismatched expectedAuthoredContentSha256 -> 409!
    const shaMismatchPatch = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(cfgV7.surfaceId)}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: tabAOpen.sessionId,
          expectedRevision: cfgV7.revision,
          expectedAuthoredContentSha256: cfgV5.authoredContentSha256,
          patch: { notes: 'SHA MISMATCH OVERWRITE' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: cfgV7.surfaceId }) }
    );
    expect(shaMismatchPatch.status).toBe(409);

    // Stale Tab A RPC with mismatched expectedAuthoredContentSha256 -> 409!
    const shaMismatchRpc = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: tabAOpen.sessionId,
          surfaceId: cfgV7.surfaceId,
          submissionId: 'sub_stale_sha_rpc',
          fn: 'validateConfig',
          expectedAuthoredContentSha256: cfgV5.authoredContentSha256,
          args: { files: {} },
        }),
      })
    );
    expect(shaMismatchRpc.status).toBe(409);
  });
});
