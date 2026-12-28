import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { buildLessonImmutableSystemPrompt } from '@/lib/ai/compaction';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { getPublicLesson } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { CitationRecord } from '@/lib/contracts';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { computeChunkSha256, makeSafeExcerpt } from '@/lib/lesson/citations';
import { parseTeachingBeats } from '@/lib/lesson/session-service';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const REAL_CONTENT_DIR = path.resolve(process.cwd(), 'content');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeTopic21CorpusChunks(): RetrievedChunk[] {
  const makeChunk = (
    docSlug: string,
    sectionAnchor: string,
    chunkIndex: number,
    chunkCount: number,
    taskStatements: string[],
    canonicalBase: string,
    docTitle: string,
    body: string
  ): RetrievedChunk => {
    const sectionKey = `${docSlug}#${sectionAnchor}`;
    return {
      id: `${sectionKey}#${String(chunkIndex).padStart(3, '0')}`,
      score: null,
      chunkText: body,
      headingPath: `${docTitle} > ${sectionAnchor}`,
      sectionKey,
      docSlug,
      sourcePortal: docSlug.startsWith('mcp/') ? 'mcp_spec' : 'platform_docs',
      examDomains: ['d2'],
      taskStatements,
      productArea: docSlug.startsWith('mcp/') ? 'mcp' : 'anthropic-api',
      scopeStatus: 'core',
      symbols: [],
      citationUrl: `${canonicalBase}#${sectionAnchor}`,
      docTitle,
      docVersion: '2026-12-23',
      chunkIndex,
      chunkCount,
    };
  };

  const mcpBase = 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools';
  const defineBase = 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools';
  const howBase = 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works';

  return [
    // 16 alphabetically-early MCP chunks tagged only with 2.2 (NOT Lesson 2.1)
    ...Array.from({ length: 16 }, (_, idx) =>
      makeChunk(
        'mcp/spec-server-tools',
        'a-protocol-messages',
        idx,
        16,
        ['2.2'],
        mcpBase,
        'MCP Specification — Server Tools',
        `MCP Server Tools protocol message details chunk ${idx} using inputSchema and isError.`
      )
    ),
    // 4 MCP chunks tagged with Lesson Task Statement 2.1 (alphabetically later section!)
    ...Array.from({ length: 4 }, (_, idx) =>
      makeChunk(
        'mcp/spec-server-tools',
        'z-tool-definitions',
        idx,
        4,
        ['2.1', '2.2'],
        mcpBase,
        'MCP Specification — Server Tools',
        `MCP Server Tools tool definition schema contract chunk ${idx}.`
      )
    ),
    // 2 define-tools chunks tagged only with 2.3 (alphabetically earlier section!)
    ...Array.from({ length: 2 }, (_, idx) =>
      makeChunk(
        'platform/define-tools',
        'a-general-notes',
        idx,
        2,
        ['2.3'],
        defineBase,
        'Claude Platform — Define Tools',
        `General tool notes chunk ${idx} for tool_choice.`
      )
    ),
    // 6 define-tools chunks tagged with Lesson Task Statement 2.1
    ...Array.from({ length: 6 }, (_, idx) =>
      makeChunk(
        'platform/define-tools',
        'z-input-schema',
        idx,
        6,
        ['2.1'],
        defineBase,
        'Claude Platform — Define Tools',
        `Messages API tool definitions require input_schema with strict JSON Schema properties chunk ${idx}.`
      )
    ),
    // 1 how-tool-use-works chunk tagged only with 2.3
    makeChunk(
      'platform/how-tool-use-works',
      'a-advanced-routing',
      0,
      1,
      ['2.3'],
      howBase,
      'Claude Platform — How Tool Use Works',
      'Advanced tool_choice routing chunk 0.'
    ),
    // 6 how-tool-use-works chunks tagged with Lesson Task Statement 2.1
    ...Array.from({ length: 6 }, (_, idx) =>
      makeChunk(
        'platform/how-tool-use-works',
        'b-tool-use-lifecycle',
        idx,
        6,
        ['2.1'],
        howBase,
        'Claude Platform — How Tool Use Works',
        `How tool use works across tool_use and tool_result turns chunk ${idx}.`
      )
    ),
  ];
}

async function createTopic21ReleaseDir(): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t59-release-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  // Copy real topic-2-1-lesson-1 and all of its authored widget & quiz assets from content/
  const { parse: parseYaml } = await import('yaml');
  const realLessonPath = path.join(REAL_CONTENT_DIR, 'lessons/domain-2/topic-2-1-lesson-1.yaml');
  const realLesson = parseYaml(await fs.readFile(realLessonPath, 'utf8')) as {
    widget_asset_ids?: string[];
    quiz_asset_ids?: string[];
  };
  await fs.copyFile(realLessonPath, path.join(dir, 'lessons/topic-2-1-lesson-1.yaml'));
  const copiedAssetIds = [
    ...(realLesson.widget_asset_ids ?? []),
    ...(realLesson.quiz_asset_ids ?? []),
  ];
  for (const assetId of copiedAssetIds) {
    await fs.copyFile(
      path.join(REAL_CONTENT_DIR, `assets/domain-2/${assetId}.yaml`),
      path.join(dir, `assets/${assetId}.yaml`)
    );
  }

  // Add Domain 2 / Task Statement 2.1 / Topic 2.1 to fixture syllabus
  const syllabusPath = path.join(dir, 'syllabus.yaml');
  const syllabus = parseYaml(await fs.readFile(syllabusPath, 'utf8')) as {
    exam_domains: Array<Record<string, unknown>>;
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
  };
  syllabus.exam_domains.push({
    domain_id: 'd2',
    title: 'Tool Design & MCP Integration',
    weight_percent: 18,
    display_order: 2,
  });
  syllabus.task_statements.push({
    task_statement_id: '2.1',
    domain_id: 'd2',
    title: 'Design unambiguous tool interfaces and JSON schemas',
    description: 'Author clear tool descriptions and strict input_schema definitions.',
    exam_guide_version: '1.2',
    is_v1_2_addition: false,
    display_order: 21,
  });
  syllabus.topics.push({
    topic_id: 'topic-2-1',
    domain_id: 'd2',
    title: 'Tool Definitions & Clear Descriptions',
    summary: 'Designing clear Messages API tool schemas and boundaries.',
    task_statement_ids: ['2.1'],
    display_order: 21, // after every fixture topic: the manifest hash follows display_order
  });
  await fs.writeFile(syllabusPath, stringifyYaml(syllabus), 'utf8');

  // Register topic-2-1-lesson-1 and its assets in release-manifest.yaml
  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    version_label: string;
    lessons: string[];
    widget_assets: string[];
  };
  manifest.version_label = 't59-topic-2-1-fixture-v1';
  manifest.lessons.push('lessons/topic-2-1-lesson-1.yaml');
  manifest.widget_assets.push(...copiedAssetIds.map((assetId) => `assets/${assetId}.yaml`));
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  // Compute exact-revision approval hash for topic-2-1-lesson-1 + its 2 assets
  const loadedPre = await loadContentRelease({ dir, requireApprovals: false });
  const t21Bundle = loadedPre.lessons.find((b) => b.lesson.lesson_id === 'topic-2-1-lesson-1')!;
  const t21Hash = computeLessonBundleSha256(
    t21Bundle.lesson as Record<string, unknown>,
    t21Bundle.assets.map((a) => a.asset)
  );
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    schema_version: 1;
    approvals: Array<Record<string, unknown>>;
  };
  approvals.approvals.push({
    target_type: 'lesson',
    target_id: 'topic-2-1-lesson-1',
    content_sha256: t21Hash,
    approved_by: 'test-reviewer@introspect.test',
    approved_at: '2026-12-23T12:00:00Z',
    adjudications: [],
  });
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

describe('Lesson multi-document preload & stale session citation refresh (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let fixtureRelease: { dir: string; cleanup: () => Promise<void> };
  const corpusChunks = makeTopic21CorpusChunks();
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t59_preload');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    pool = new Pool({ connectionString: db.connectionString });

    fixtureRelease = await createTopic21ReleaseDir();
    await publishRelease({
      dir: fixtureRelease.dir,
      releaseId: 'rel-t59-v1',
      namespace: 'ns-t59-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });
    await activateRelease({
      releaseId: 'rel-t59-v1',
      namespace: 'ns-t59-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    await pool.end();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await fixtureRelease.cleanup();
    await db.drop();
  });

  async function preloadedPassagesPerDoc(sessionId: string): Promise<Record<string, number>> {
    const res = await pool.query<{ doc_slug: string; passages: number }>(
      `SELECT doc_slug, SUM(jsonb_array_length(passage_parts))::int AS passages
         FROM citations
        WHERE session_id = $1 AND source_stage = 'preload'
        GROUP BY doc_slug`,
      [sessionId]
    );
    return Object.fromEntries(res.rows.map((row) => [row.doc_slug, row.passages]));
  }

  it('preloads topic-2-1-lesson-1 with passages from define-tools, how-tool-use-works, and MCP server tools in listed round-robin order with Task Statement 2.1 priority', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(corpusChunks, { namespace: 'ns-t59-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t59_fresh',
      email: 'fresh@example.com',
    });

    const res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-2-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessionId: string; citations: CitationRecord[] };

    // 16 passages of 4 sections: every section has one number.
    expect(body.citations.map((c) => c.sectionKey)).toEqual([
      'platform/define-tools#z-input-schema',
      'platform/how-tool-use-works#b-tool-use-lifecycle',
      'mcp/spec-server-tools#z-tool-definitions',
      'mcp/spec-server-tools#a-protocol-messages',
    ]);
    expect(body.citations.every((c) => c.sourceStage === 'preload')).toBe(true);

    // First round follows Lesson's listed order and prioritizes Task Statement 2.1 chunks
    expect(body.citations.slice(0, 3).map((c) => c.chunkId)).toEqual([
      'platform/define-tools#z-input-schema#000',
      'platform/how-tool-use-works#b-tool-use-lifecycle#000',
      'mcp/spec-server-tools#z-tool-definitions#000',
    ]);

    expect(await preloadedPassagesPerDoc(body.sessionId)).toEqual({
      'platform/define-tools': 6,
      'platform/how-tool-use-works': 5,
      'mcp/spec-server-tools': 5,
    });
  });

  it('refreshes a legacy session that saved all 16 passages from one document while preserving old message and widget citations so they still open', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_t59_legacy_with_msgs',
      'legacy-msgs@example.com'
    );
    const sessionId = 'tsess_legacy_wrong_preload_01';

    // Seed a pre-#59 session in Postgres: preloaded_at is set, preload_version defaults to 1,
    // and all 16 preload citations came exclusively from mcp/spec-server-tools!
    await pool.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id,
         pinned_content_release_id, pinned_corpus_namespace,
         current_beat_index, compaction_version, preloaded_at
       ) VALUES ($1, $2, 'lesson', 'topic-2-1-lesson-1', 'rel-t59-v1', 'ns-t59-v1', 1, 0, now())`,
      [sessionId, learner.id]
    );
    await pool.query(
      `INSERT INTO lesson_progress (
         learner_id, lesson_id, status, current_beat_index, total_beats,
         completed_beats_json, skipped_beats_json, followups_json
       ) VALUES ($1, 'topic-2-1-lesson-1', 'in_progress', 1, 4, '[0]', '[]', '[]')`,
      [learner.id]
    );

    // Insert the 16 old wrong preload citations [1..16] (all MCP protocol messages #000..#015)
    const oldMcpChunks = corpusChunks.filter(
      (c) => c.docSlug === 'mcp/spec-server-tools' && c.sectionKey.endsWith('#a-protocol-messages')
    );
    expect(oldMcpChunks).toHaveLength(16);

    for (let i = 0; i < oldMcpChunks.length; i++) {
      const c = oldMcpChunks[i];
      await pool.query(
        `INSERT INTO citations (
           session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
           doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'preload')`,
        [
          sessionId,
          i + 1,
          c.id,
          computeChunkSha256(c.chunkText),
          c.docSlug,
          c.sectionKey,
          c.docTitle,
          c.headingPath,
          c.citationUrl,
          makeSafeExcerpt(c.chunkText),
          c.docVersion,
        ]
      );
    }

    // Add [17] historical search_docs citation from another doc AND [18] search_docs citation
    // that happens to overlap with the new right preload (define-tools#z-input-schema#000)
    await pool.query(
      `INSERT INTO citations (
         session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
         doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage
       ) VALUES (
         $1, 17, 'platform/handling-stop-reasons#stop-reason#000', $2,
         'platform/handling-stop-reasons', 'platform/handling-stop-reasons#stop-reason',
         'Claude Platform — Handling Stop Reasons', 'Stop Reasons > stop_reason',
         'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#stop-reason',
         'stop_reason indicates tool_use when Claude wants to invoke a tool.',
         '2026-12-23', 'search_docs'
       )`,
      [
        sessionId,
        computeChunkSha256('stop_reason indicates tool_use when Claude wants to invoke a tool.'),
      ]
    );

    const overlappingDefineChunk = corpusChunks.find(
      (c) => c.id === 'platform/define-tools#z-input-schema#000'
    )!;
    await pool.query(
      `INSERT INTO citations (
         session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
         doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage
       ) VALUES ($1, 18, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'search_docs')`,
      [
        sessionId,
        overlappingDefineChunk.id,
        computeChunkSha256(overlappingDefineChunk.chunkText),
        overlappingDefineChunk.docSlug,
        overlappingDefineChunk.sectionKey,
        overlappingDefineChunk.docTitle,
        overlappingDefineChunk.headingPath,
        overlappingDefineChunk.citationUrl,
        makeSafeExcerpt(overlappingDefineChunk.chunkText),
        overlappingDefineChunk.docVersion,
      ]
    );

    // Seed old conversation citing [1], [14] (dropped wrong MCP chunk!), [17], and [18]
    const oldAssistantMsg = {
      id: 'msg_old_asst_1',
      role: 'assistant',
      parts: [
        {
          type: 'text',
          text: 'MCP tools use inputSchema [1] and isError [14], while Messages API uses stop_reason [17] and input_schema [18].',
        },
      ],
    };
    await pool.query(
      `INSERT INTO messages (session_id, seq, role, message_text)
       VALUES ($1, 1, 'user', $2), ($1, 2, 'assistant', $3)`,
      [
        sessionId,
        JSON.stringify({
          id: 'msg_old_user_1',
          role: 'user',
          parts: [{ type: 'text', text: 'How do tool schemas differ?' }],
        }),
        JSON.stringify(oldAssistantMsg),
      ]
    );

    // Seed an old widget surface referencing citation [12]
    await pool.query(
      `INSERT INTO surfaces (
         session_id, surface_id, placement, widget_kind, title,
         public_snapshot_json, state_json, revision, is_active_stage_tab, display_order
       ) VALUES ($1, 'surf_old_cfg', 'stage', 'config_inspector', 'Tool Schema Inspector', $2, $3, 1, true, 1)`,
      [
        sessionId,
        JSON.stringify({ citations: [12] }),
        JSON.stringify({ citations: [12] }),
      ]
    );

    // Configure spy-wrapped Pinecone adapter to count preload fetches
    const baseAdapter = createInMemoryPineconeAdapter(corpusChunks, { namespace: 'ns-t59-v1' });
    const fetchSpy = vi.fn(baseAdapter.fetchCoreLessonSources);
    setPineconeAdapter({
      fetchCoreLessonSources: fetchSpy,
      searchDocs: baseAdapter.searchDocs,
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t59_legacy_with_msgs',
      email: 'legacy-msgs@example.com',
    });

    // Reopen session -> MUST refresh preload to cover all 3 listed documents!
    const reopenRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-2-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reopenRes.status).toBe(200);
    const reopened = (await reopenRes.json()) as {
      sessionId: string;
      citations: CitationRecord[];
      messages: Array<{ id: string }>;
    };
    expect(reopened.sessionId).toBe(sessionId);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Active preload passages MUST now have all 3 listed documents (exact 16 passages: 6/5/5)
    const preloadCitations = reopened.citations.filter((c) => c.sourceStage === 'preload');
    expect(await preloadedPassagesPerDoc(sessionId)).toEqual({
      'platform/define-tools': 6,
      'platform/how-tool-use-works': 5,
      'mcp/spec-server-tools': 5,
    });

    // Tutor's system prompt receives passages from ALL 3 documents and excludes dropped uncited MCP chunks
    const publicLesson = (await getPublicLesson(pool, 'topic-2-1-lesson-1', 'rel-t59-v1'))!;
    const systemPrompt = buildLessonImmutableSystemPrompt({
      lesson: publicLesson,
      beats: parseTeachingBeats(publicLesson.blueprint),
      preloadedCitations: reopened.citations,
      outOfScopeRules: [],
    });
    expect(systemPrompt).toContain('platform/define-tools');
    expect(systemPrompt).toContain('platform/how-tool-use-works');
    expect(systemPrompt).toContain('mcp/spec-server-tools');
    expect(systemPrompt).not.toContain('protocol message details chunk 5');

    // EVERY citation referenced by old messages ([1], [14], [17], [18]) and old widget ([12])
    // MUST still exist at its exact original index with its exact original chunk & URL so it still opens!
    const byIndex = new Map(reopened.citations.map((c) => [c.index, c]));

    expect(byIndex.get(1)).toMatchObject({
      index: 1,
      chunkId: 'mcp/spec-server-tools#a-protocol-messages#000',
      sourceStage: 'preload',
      citationUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools#a-protocol-messages',
    });
    expect(byIndex.get(12)).toMatchObject({
      index: 12,
      chunkId: 'mcp/spec-server-tools#a-protocol-messages#011',
      sourceStage: 'search_docs',
      citationUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools#a-protocol-messages',
    });
    expect(byIndex.get(14)).toMatchObject({
      index: 14,
      chunkId: 'mcp/spec-server-tools#a-protocol-messages#013',
      sourceStage: 'search_docs',
      citationUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools#a-protocol-messages',
    });
    expect(byIndex.get(17)).toMatchObject({
      index: 17,
      chunkId: 'platform/handling-stop-reasons#stop-reason#000',
      sourceStage: 'search_docs',
    });
    // [18] overlapped with new preload -> kept at exact index 18 (old message still opens it!)
    // and promoted to sourceStage='preload' without duplicating it!
    expect(byIndex.get(18)).toMatchObject({
      index: 18,
      chunkId: 'platform/define-tools#z-input-schema#000',
      sourceStage: 'preload',
    });
    expect(
      reopened.citations.filter((c) => c.chunkId === 'platform/define-tools#z-input-schema#000')
    ).toHaveLength(1);

    // Unreferenced wrong MCP chunks (e.g. [6], [15], [16]) were pruned cleanly,
    // and newly added preload chunks received strictly monotonic indices > 18
    expect(byIndex.has(6)).toBe(false);
    expect(byIndex.has(15)).toBe(false);
    expect(byIndex.has(16)).toBe(false);
    const newlyInserted = preloadCitations.filter((c) => c.index !== 1 && c.index !== 18);
    expect(newlyInserted.every((c) => c.index > 18)).toBe(true);

    // Reopening a second time MUST NOT re-fetch from Pinecone (idempotent!)
    fetchSpy.mockClear();
    const reopenAgainRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-2-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reopenAgainRes.status).toBe(200);
    const reopenedAgain = (await reopenAgainRes.json()) as { citations: CitationRecord[] };
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(reopenedAgain.citations).toEqual(reopened.citations);
  });

  it('replaces wrong saved preload citations cleanly from [1] when a legacy session has no messages or surfaces yet, and retries honestly after a temporary Pinecone failure', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_t59_legacy_empty',
      'legacy-empty@example.com'
    );
    const sessionId = 'tsess_legacy_empty_01';

    await pool.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id,
         pinned_content_release_id, pinned_corpus_namespace,
         current_beat_index, compaction_version, preloaded_at
       ) VALUES ($1, $2, 'lesson', 'topic-2-1-lesson-1', 'rel-t59-v1', 'ns-t59-v1', 0, 0, now())`,
      [sessionId, learner.id]
    );

    const oldMcpChunks = corpusChunks
      .filter((c) => c.docSlug === 'mcp/spec-server-tools' && c.sectionKey.endsWith('#a-protocol-messages'))
      .slice(0, 16);
    for (let i = 0; i < oldMcpChunks.length; i++) {
      const c = oldMcpChunks[i];
      await pool.query(
        `INSERT INTO citations (
           session_id, citation_index, chunk_id, content_sha256, doc_slug, section_key,
           doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'preload')`,
        [
          sessionId,
          i + 1,
          c.id,
          computeChunkSha256(c.chunkText),
          c.docSlug,
          c.sectionKey,
          c.docTitle,
          c.headingPath,
          c.citationUrl,
          makeSafeExcerpt(c.chunkText),
          c.docVersion,
        ]
      );
    }

    const token = mintTestSessionToken({
      workosUserId: 'wos_t59_legacy_empty',
      email: 'legacy-empty@example.com',
    });

    // 1. Temporary Pinecone outage during reopen: degrades honestly, keeps existing citations, does NOT mark refreshed
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        throw new Error('Pinecone temporarily unavailable');
      },
      async searchDocs() {
        throw new Error('Pinecone temporarily unavailable');
      },
    });
    const degradedRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-2-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(degradedRes.status).toBe(200);
    const degradedBody = (await degradedRes.json()) as { citations: CitationRecord[] };
    expect(degradedBody.citations).toHaveLength(16);
    expect(degradedBody.citations.every((c) => c.docSlug === 'mcp/spec-server-tools')).toBe(true);

    // 2. Once Pinecone recovers, next reopen refreshes cleanly from [1] covering all 3 documents!
    setPineconeAdapter(createInMemoryPineconeAdapter(corpusChunks, { namespace: 'ns-t59-v1' }));
    const recoveredRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-2-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(recoveredRes.status).toBe(200);
    const recoveredBody = (await recoveredRes.json()) as { citations: CitationRecord[] };
    expect(recoveredBody.citations.map((c) => c.index)).toEqual([1, 2, 3, 4]);
    expect(recoveredBody.citations.slice(0, 3).map((c) => c.docSlug)).toEqual([
      'platform/define-tools',
      'platform/how-tool-use-works',
      'mcp/spec-server-tools',
    ]);
  });
});
