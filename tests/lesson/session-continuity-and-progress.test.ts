import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeDbPools } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { publishRelease, activateRelease } from '@/lib/content/release-cli';
import { loadContentRelease } from '@/lib/content/loader';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeFixtureChunks(): RetrievedChunk[] {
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
        'PostToolUse hooks inspect and normalize raw tool outputs before Claude reasons over them.',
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
    // Non-allowlisted URL MUST be rejected/stripped during preload!
    {
      id: 'agent-sdk/hooks#how-hooks-work#000',
      score: null,
      chunkText: 'Malicious unverified blog post claiming fake flags.',
      headingPath: 'Fake Blog > Hooks',
      sectionKey: 'agent-sdk/hooks#how-hooks-work',
      docSlug: 'agent-sdk/hooks',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.5'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: [],
      citationUrl: 'https://evil-unverified.example.com/hooks',
      docTitle: 'Unverified Blog',
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];
}

describe('Lesson session pinned continuity, official URL filtering, progress & isolation (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let v2TmpDir: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t28_sess');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });

    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t28-v1',
      namespace: 'ns-t28-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t28-v1',
      namespace: 'ns-t28-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Build a v2 fixture release with modified lesson title to prove pinned continuity
    v2TmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t28-v2-'));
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
      rawLesson.replace('Hooks & Escalation"', 'Hooks & Escalation (Release V2)"'),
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

    await publishRelease({
      dir: v2TmpDir,
      releaseId: 'rel-t28-v2',
      namespace: 'ns-t28-v2',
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
    await fs.rm(v2TmpDir, { recursive: true, force: true });
    await db.drop();
  });

  it('starts a Lesson on active release, preloads allowlisted official sources only, and moves an unfinished Lesson to a newly activated release across devices', async () => {
    const requestedNamespaces: string[] = [];
    const baseAdapter = createInMemoryPineconeAdapter(makeFixtureChunks(), {
      namespace: 'ns-t28-v1',
    });
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        if (opts?.namespace) requestedNamespaces.push(opts.namespace);
        return baseAdapter.fetchCoreLessonSources(refs, opts);
      },
      searchDocs: baseAdapter.searchDocs,
    });

    const tokenA = mintTestSessionToken({
      workosUserId: 'wos_t28_pin_alpha',
      email: 'alpha@example.com',
      sessionId: 'sess_auth_a1',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenA) },
      })
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as Record<string, unknown>;

    expect(started.lessonId).toBe('topic-1-3-lesson-3');
    expect(started.pinnedContentReleaseId).toBe('rel-t28-v1');
    expect(started.pinnedCorpusNamespace).toBe('ns-t28-v1');
    expect(String(started.lessonTitle)).not.toContain('(Release V2)');
    expect(requestedNamespaces).toEqual(['ns-t28-v1']);

    // Official allowlist enforcement: only the 2 allowlisted chunks become citations [1..2]
    const citations = started.citations as Array<{
      index: number;
      citationUrl: string;
      corpusVersion: string;
      contentSha256: string;
    }>;
    expect(citations).toHaveLength(2);
    expect(citations.map((c) => c.index)).toEqual([1, 2]);
    expect(citations.every((c) => c.citationUrl.startsWith('https://code.claude.com/'))).toBe(true);
    expect(citations.every((c) => c.contentSha256.length === 64)).toBe(true);
    expect(citations.every((c) => c.corpusVersion.length > 0)).toBe(true);

    // Lesson progress initialized to in_progress at beat 0 of 4
    const progress = started.progress as {
      status: string;
      currentBeatIndex: number;
      totalBeats: number;
      completedBeats: number[];
      skippedBeats: unknown[];
      followups: unknown[];
    };
    expect(progress.status).toBe('in_progress');
    expect(progress.currentBeatIndex).toBe(0);
    expect(progress.totalBeats).toBe(4);

    // Activate v2 release globally
    await activateRelease({
      releaseId: 'rel-t28-v2',
      namespace: 'ns-t28-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Learner A resumes unfinished Lesson from a second device -> moves to active rel-t28-v2
    // while keeping the same sessionId and step (ADR-0005 v2, #62)!
    const tokenADevice2 = mintTestSessionToken({
      workosUserId: 'wos_t28_pin_alpha',
      email: 'alpha@example.com',
      sessionId: 'sess_auth_a2',
    });
    const resumeRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenADevice2) },
      })
    );
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as Record<string, unknown>;
    expect(resumed.sessionId).toBe(started.sessionId);
    expect(resumed.pinnedContentReleaseId).toBe('rel-t28-v2');
    expect(resumed.pinnedCorpusNamespace).toBe('ns-t28-v2');
    expect(String(resumed.lessonTitle)).toContain('(Release V2)');
    expect((resumed.citations as unknown[]).length).toBe(2);

    // Meanwhile, Learner B starting the SAME Lesson AFTER release switch pins to rel-t28-v2!
    const tokenB = mintTestSessionToken({
      workosUserId: 'wos_t28_pin_beta',
      email: 'beta@example.com',
      sessionId: 'sess_auth_b1',
    });
    const startBRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenB) },
      })
    );
    expect(startBRes.status).toBe(200);
    const startedB = (await startBRes.json()) as Record<string, unknown>;
    expect(startedB.sessionId).not.toBe(started.sessionId);
    expect(startedB.pinnedContentReleaseId).toBe('rel-t28-v2');
    expect(startedB.pinnedCorpusNamespace).toBe('ns-t28-v2');
    expect(String(startedB.lessonTitle)).toContain('(Release V2)');

    // Cross-learner isolation: Learner B cannot read Learner A's session
    const crossReadRes = await sessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?sessionId=${encodeURIComponent(String(started.sessionId))}`,
        {
          headers: { Cookie: cookieHeader(tokenB) },
        }
      )
    );
    expect([403, 404]).toContain(crossReadRes.status);
  });

  it('tracks step navigation, requires quiz completion before finishing, rejects removed skip/follow-up actions, and isolates progress mutations', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(makeFixtureChunks()));

    const tokenOwner = mintTestSessionToken({
      workosUserId: 'wos_t28_prog_owner',
      email: 'owner@example.com',
    });
    const tokenOther = mintTestSessionToken({
      workosUserId: 'wos_t28_prog_other',
      email: 'other@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenOwner) },
      })
    );
    expect(startRes.status).toBe(200);
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    // Cross-learner isolation on POST /api/lesson/progress
    const otherProgressRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOther),
        },
        body: JSON.stringify({ sessionId, action: 'advance_beat' }),
      })
    );
    expect([403, 404]).toContain(otherProgressRes.status);

    // Premature completion before grading all 3 quiz questions MUST be rejected!
    const earlyComplete = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOwner),
        },
        body: JSON.stringify({ sessionId, action: 'complete_lesson' }),
      })
    );
    expect(earlyComplete.status).toBe(400);
    const earlyErr = (await earlyComplete.json()) as { code?: string };
    expect(earlyErr.code).toBe('QUIZ_INCOMPLETE');

    // Removed legacy actions skip_beat and add_followup MUST be rejected with 400
    for (const removedAction of [
      { sessionId, action: 'skip_beat', reason: 'removed' },
      { sessionId, action: 'add_followup', note: 'removed' },
    ]) {
      const removedRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenOwner),
          },
          body: JSON.stringify(removedAction),
        })
      );
      expect(removedRes.status).toBe(400);
    }

    // Beat 0 -> advance via advance_beat
    const adv0 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOwner),
        },
        body: JSON.stringify({ sessionId, action: 'advance_beat' }),
      })
    );
    expect(adv0.status).toBe(200);
    const p1 = ((await adv0.json()) as { progress: Record<string, unknown> }).progress;
    expect(p1.currentBeatIndex).toBe(1);
    expect(p1.completedBeats).toEqual([0]);
    expect(p1.status).toBe('in_progress');

    // Free step navigation forward/back via go_to_beat
    const jump2 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOwner),
        },
        body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: 2 }),
      })
    );
    expect(jump2.status).toBe(200);
    const p2 = ((await jump2.json()) as { progress: Record<string, unknown> }).progress;
    expect(p2.currentBeatIndex).toBe(2);

    // Advance beat 2 -> beat 3 (closing beat); still requires quiz completion
    const adv2 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOwner),
        },
        body: JSON.stringify({ sessionId, action: 'advance_beat' }),
      })
    );
    expect(adv2.status).toBe(200);
    const p3 = ((await adv2.json()) as { progress: Record<string, unknown> }).progress;
    expect(p3.currentBeatIndex).toBe(3);
    expect(p3.status).toBe('in_progress');

    const earlyComplete2 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOwner),
        },
        body: JSON.stringify({ sessionId, action: 'complete_lesson' }),
      })
    );
    expect(earlyComplete2.status).toBe(400);
    expect(((await earlyComplete2.json()) as { code?: string }).code).toBe('QUIZ_INCOMPLETE');

    // Open & complete all 3 quiz questions -> complete_lesson succeeds!
    const startQuiz = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOwner),
        },
        body: JSON.stringify({ sessionId, action: 'start_quiz' }),
      })
    );
    expect(startQuiz.status).toBe(200);
    const quizQuestions = ((await startQuiz.json()) as {
      quizQuestions: Array<{ surfaceId: string }>;
    }).quizQuestions;
    const quizOptions = ['opt_m2k8p4v7', 'opt_v8d2n6m4', 'opt_g4y8k2n6'];
    for (let qi = 0; qi < quizQuestions.length; qi++) {
      const rpcRes = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenOwner),
          },
          body: JSON.stringify({
            sessionId,
            surfaceId: quizQuestions[qi].surfaceId,
            submissionId: `sub_cont_q${qi + 1}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: quizOptions[qi] },
          }),
        })
      );
      expect(rpcRes.status).toBe(200);
    }

    const completeRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenOwner),
        },
        body: JSON.stringify({ sessionId, action: 'complete_lesson' }),
      })
    );
    expect(completeRes.status).toBe(200);
    const doneProg = ((await completeRes.json()) as { progress: Record<string, unknown> }).progress;
    expect(doneProg.status).toBe('completed');
    expect(doneProg.completedAt).toBeTruthy();
    expect(doneProg.completedBeats).toEqual([0, 2, 3]);

    // Reloading session restores exact progress
    const reloadRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenOwner) },
      })
    );
    expect(reloadRes.status).toBe(200);
    const reloaded = (await reloadRes.json()) as { progress: Record<string, unknown> };
    expect(reloaded.progress.status).toBe('completed');
    expect(reloaded.progress.completedBeats).toEqual([0, 2, 3]);
  });
});
