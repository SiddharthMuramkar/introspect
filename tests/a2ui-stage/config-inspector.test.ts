import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import type { CitationRecord } from '@/lib/contracts';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { isValidUax31Identifier } from '@/lib/a2ui/ccaf-catalog-shared';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import { threeWayMergeDraftState } from '@/lib/a2ui/draft-sync';
import {
  compileConfigInspectorSurface,
  validateA2uiMessages,
} from '@/lib/a2ui/server-compiler';
import type { ConfigValidationResult } from '@/lib/contracts';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function buildSse(chunks: Array<Record<string, unknown>>): Response {
  const body =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function makeToolCallSse(
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>
): Response {
  return buildSse([
    {
      id: 'chatcmpl_t31_cfg',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: calls.map((c, idx) => ({
              index: idx,
              id: c.id,
              type: 'function',
              function: {
                name: c.name,
                arguments: JSON.stringify(c.args),
              },
            })),
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl_t31_cfg',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 210, completion_tokens: 90, total_tokens: 300 },
    },
  ]);
}

function makeTextSse(content: string): Response {
  return buildSse([
    {
      id: 'chatcmpl_t31_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_t31_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 200, completion_tokens: 45, total_tokens: 245 },
    },
  ]);
}

const CHUNKS: RetrievedChunk[] = [
  {
    id: 'claude-code/hooks#pretooluse-decision-control#000',
    score: null,
    chunkText: 'Configure a PreToolUse matcher to run a guard for matching tools before execution.',
    headingPath: 'Claude Code Hooks > PreToolUse Decision Control',
    sectionKey: 'claude-code/hooks#pretooluse-decision-control',
    docSlug: 'claude-code/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'claude-code',
    scopeStatus: 'in_scope',
    symbols: ['PreToolUse', 'matcher'],
    citationUrl: 'https://code.claude.com/docs/en/hooks#pretooluse-decision-control',
    docTitle: 'Claude Code — Hooks Reference',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

describe('ConfigInspector: 7-format deterministic validator, reference diff, real-Postgres RPCs, 409 draft merge & strict patch_widget allowlist', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t31_cfg');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t31-cfg-v1',
      namespace: 'ns-t31-cfg-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t31-cfg-v1',
      namespace: 'ns-t31-cfg-v1',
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
    await db.drop();
  });

  it('deterministically validates all 7 CCA-F formats with line-indexed diagnostics and exact line-by-line reference diff hunks', () => {
    const brokenResult = validateConfigFiles({
      files: [
        {
          fileId: 'claude_md',
          path: 'CLAUDE.md',
          format: 'claude_md',
          content: [
            '# Project Instructions',
            'Always write clean code and follow best practices.',
            '@/etc/passwd',
            'Always run pnpm test before committing.',
            'Never run pnpm test in this repository.',
          ].join('\n'),
          referenceContent: [
            '# Project Instructions',
            '## Verification',
            '- Run `pnpm typecheck` and `pnpm test` before committing.',
            '@docs/architecture.md',
          ].join('\n'),
        },
        {
          fileId: 'rules_md',
          path: '.claude/rules/api.md',
          format: 'rules_md',
          content: [
            '---',
            'paths:',
            '  - "**/*"',
            '  - "src/[unclosed"',
            '---',
          ].join('\n'),
        },
        {
          fileId: 'mcp_json',
          path: '.mcp.json',
          format: 'mcp_json',
          content: JSON.stringify(
            {
              mcpServers: {
                billing: {
                  command: 'npx',
                  args: ['-y', '@acme/billing-mcp'],
                  env: {
                    BILLING_API_KEY: 'sk-ant-live-hardcoded-secret-1234567890',
                  },
                },
                broken: {
                  args: ['--stdio'],
                },
              },
            },
            null,
            2
          ),
        },
        {
          fileId: 'settings_json',
          path: '.claude/settings.json',
          format: 'settings_json',
          content: JSON.stringify(
            {
              permissions: {
                defaultMode: 'bypassPermissions',
                allow: ['Bash(*)', 'Read(src/**)'],
                deny: ['Read(src/**)'],
              },
            },
            null,
            2
          ),
        },
        {
          fileId: 'hooks_json',
          path: '.claude/hooks.json',
          format: 'hooks_json',
          content: JSON.stringify(
            {
              hooks: {
                BeforeToolUse: [
                  {
                    matcher: '[invalid-regex',
                    hooks: [{ type: 'command' }],
                  },
                ],
                PreToolUse: [
                  {
                    matcher: '.*',
                    hooks: [{ type: 'command', command: 'echo logging only' }],
                  },
                ],
              },
            },
            null,
            2
          ),
        },
        {
          fileId: 'review_md',
          path: 'REVIEW.md',
          format: 'review_md',
          content: [
            '# Code Review Guidelines',
            'Always comment on formatting and whitespace style nits.',
          ].join('\n'),
        },
        {
          fileId: 'tool_schema_json',
          path: 'tools/refund.schema.json',
          format: 'tool_schema_json',
          content: JSON.stringify(
            {
              name: 'process refund!',
              description: 'Short',
              input_schema: {
                type: 'array',
                properties: {
                  order_id: { type: 'string' },
                },
                required: ['order_id', 'missing_field'],
              },
            },
            null,
            2
          ),
        },
      ],
      nowIso: '2026-12-23T12:00:00.000Z',
    });

    expect(brokenResult.valid).toBe(false);
    expect(brokenResult.checkedAt).toBe('2026-12-23T12:00:00.000Z');
    expect(brokenResult.summary.length).toBeGreaterThan(10);

    // Every diagnostic must have valid 1-based line number & format
    for (const d of brokenResult.diagnostics) {
      expect(d.line).toBeGreaterThanOrEqual(1);
      expect(['error', 'warning', 'info']).toContain(d.severity);
      expect(d.code.length).toBeGreaterThan(2);
    }

    // 1. claude_md diagnostics: absolute @import, vague rule, contradiction
    const claudeDiags = brokenResult.diagnostics.filter((d) => d.fileId === 'claude_md');
    expect(claudeDiags.some((d) => d.severity === 'error' && d.line === 3)).toBe(true);
    expect(claudeDiags.some((d) => d.severity === 'warning' && d.line === 2)).toBe(true);
    expect(claudeDiags.some((d) => d.code === 'CLAUDE_MD_CONTRADICTORY_RULES')).toBe(true);

    // 2. rules_md diagnostics: overly broad glob, malformed glob, missing body
    const rulesDiags = brokenResult.diagnostics.filter((d) => d.fileId === 'rules_md');
    expect(rulesDiags.some((d) => d.code === 'RULES_MD_OVERLY_BROAD_GLOB' && d.line === 3)).toBe(true);
    expect(rulesDiags.some((d) => d.code === 'RULES_MD_MALFORMED_GLOB' && d.line === 4)).toBe(true);
    expect(rulesDiags.some((d) => d.code === 'RULES_MD_MISSING_BODY')).toBe(true);

    // 3. mcp_json diagnostics: hardcoded secret + missing command/url
    const mcpDiags = brokenResult.diagnostics.filter((d) => d.fileId === 'mcp_json');
    expect(mcpDiags.some((d) => d.code === 'MCP_JSON_HARDCODED_SECRET' && d.severity === 'error')).toBe(true);
    expect(mcpDiags.some((d) => d.code === 'MCP_JSON_MISSING_TRANSPORT' && d.severity === 'error')).toBe(true);

    // 4. settings_json / claude_json diagnostics: bypassPermissions + Bash(*) + allow/deny overlap
    const settingsDiags = brokenResult.diagnostics.filter((d) => d.fileId === 'settings_json');
    expect(settingsDiags.some((d) => d.code === 'SETTINGS_DANGEROUS_WILDCARD_ALLOW')).toBe(true);
    expect(settingsDiags.some((d) => d.code === 'SETTINGS_UNGUARDED_BYPASS_MODE')).toBe(true);
    expect(settingsDiags.some((d) => d.code === 'SETTINGS_ALLOW_DENY_OVERLAP')).toBe(true);

    // 5. hooks_json diagnostics: invalid lifecycle event, invalid matcher regex, missing command, non-deterministic PreToolUse
    const hooksDiags = brokenResult.diagnostics.filter((d) => d.fileId === 'hooks_json');
    expect(hooksDiags.some((d) => d.code === 'HOOKS_INVALID_EVENT_NAME')).toBe(true);
    expect(hooksDiags.some((d) => d.code === 'HOOKS_INVALID_MATCHER_REGEX')).toBe(true);
    expect(hooksDiags.some((d) => d.code === 'HOOKS_MISSING_COMMAND_OR_TYPE')).toBe(true);
    expect(hooksDiags.some((d) => d.code === 'HOOKS_NON_DETERMINISTIC_PRETOOL')).toBe(true);

    // 6. review_md diagnostics: missing severity criteria, missing scope, missing false-positive guardrails
    const reviewDiags = brokenResult.diagnostics.filter((d) => d.fileId === 'review_md');
    expect(reviewDiags.some((d) => d.code === 'REVIEW_MD_MISSING_SEVERITY_CRITERIA')).toBe(true);
    expect(reviewDiags.some((d) => d.code === 'REVIEW_MD_MISSING_SCOPE_BOUNDARIES')).toBe(true);
    expect(reviewDiags.some((d) => d.code === 'REVIEW_MD_MISSING_FALSE_POSITIVE_GUARDRAILS')).toBe(true);

    // 7. tool_schema_json diagnostics: bad name, sparse description, non-object input_schema, required not in properties, missing param description
    const schemaDiags = brokenResult.diagnostics.filter((d) => d.fileId === 'tool_schema_json');
    expect(schemaDiags.some((d) => d.code === 'TOOL_SCHEMA_INVALID_NAME')).toBe(true);
    expect(schemaDiags.some((d) => d.code === 'TOOL_SCHEMA_INVALID_INPUT_SCHEMA_TYPE')).toBe(true);
    expect(schemaDiags.some((d) => d.code === 'TOOL_SCHEMA_REQUIRED_NOT_IN_PROPERTIES')).toBe(true);
    expect(schemaDiags.some((d) => d.code === 'TOOL_SCHEMA_MISSING_PROP_DESCRIPTION')).toBe(true);

    // Reference diff hunks verified for claude_md
    expect(brokenResult.referenceDiff).toHaveLength(1);
    const diff = brokenResult.referenceDiff[0];
    expect(diff.fileId).toBe('claude_md');
    expect(diff.hasChanges).toBe(true);
    expect(diff.hunks.some((h) => h.type === 'equal' && h.line === '# Project Instructions')).toBe(true);
    expect(diff.hunks.some((h) => h.type === 'removed' && h.line === '@/etc/passwd')).toBe(true);
    expect(diff.hunks.some((h) => h.type === 'added' && h.line === '@docs/architecture.md')).toBe(true);

    // Now verify clean, CCA-F compliant configs across ALL 7 formats (including claude_json) pass with valid: true!
    const cleanResult = validateConfigFiles({
      files: [
        {
          fileId: 'claude_md',
          path: 'CLAUDE.md',
          format: 'claude_md',
          content: [
            '# Introspect Project Memory',
            '## Commands',
            '- Run `pnpm typecheck` and `pnpm test` before opening a PR.',
            '## Architecture',
            '@docs/architecture.md',
          ].join('\n'),
          referenceContent: [
            '# Introspect Project Memory',
            '## Commands',
            '- Run `pnpm typecheck` and `pnpm test` before opening a PR.',
            '## Architecture',
            '@docs/architecture.md',
          ].join('\n'),
        },
        {
          fileId: 'rules_md',
          path: '.claude/rules/api.md',
          format: 'rules_md',
          content: [
            '---',
            'paths:',
            '  - "src/app/api/**/*.ts"',
            '---',
            'Validate all incoming request payloads with Zod before querying PostgreSQL.',
          ].join('\n'),
        },
        {
          fileId: 'mcp_json',
          path: '.mcp.json',
          format: 'mcp_json',
          content: JSON.stringify(
            {
              mcpServers: {
                billing: {
                  type: 'stdio',
                  command: 'npx',
                  args: ['-y', '@acme/billing-mcp'],
                  env: {
                    BILLING_API_KEY: '${BILLING_API_KEY}',
                  },
                },
              },
            },
            null,
            2
          ),
        },
        {
          fileId: 'claude_json',
          path: '~/.claude.json',
          format: 'claude_json',
          content: JSON.stringify(
            {
              permissions: {
                allow: ['Bash(pnpm test*)', 'Read(src/**)'],
                deny: ['Bash(rm -rf*)'],
                ask: ['Bash(git push*)'],
              },
            },
            null,
            2
          ),
        },
        {
          fileId: 'hooks_json',
          path: '.claude/hooks.json',
          format: 'hooks_json',
          content: JSON.stringify(
            {
              hooks: {
                PreToolUse: [
                  {
                    matcher: '^process_refund$',
                    hooks: [
                      {
                        type: 'command',
                        command: 'node scripts/hooks/check-refund-cap.js',
                      },
                    ],
                  },
                ],
                PostToolUse: [
                  {
                    matcher: '^get_order$',
                    hooks: [
                      {
                        type: 'command',
                        command: 'node scripts/hooks/normalize-order.js',
                      },
                    ],
                  },
                ],
              },
            },
            null,
            2
          ),
        },
        {
          fileId: 'review_md',
          path: 'REVIEW.md',
          format: 'review_md',
          content: [
            '# Code Review Policy',
            '## Blocking vs Advisory Severity',
            '- Blocking (P0/Critical): security flaws, auth bypasses, data loss.',
            '- Advisory (Suggestion): clarity improvements.',
            '## Scope Boundaries',
            '- In scope: `src/**` and `migrations/**`. Out of scope: generated lockfiles.',
            '## False-Positive Guardrails',
            '- Only report high-confidence bugs backed by evidence; do not flag formatting or linter-enforced style.',
          ].join('\n'),
        },
        {
          fileId: 'tool_schema_json',
          path: 'tools/refund.schema.json',
          format: 'tool_schema_json',
          content: JSON.stringify(
            {
              name: 'process_refund',
              description:
                'Issue a customer refund for a verified order under the $500 policy threshold.',
              input_schema: {
                type: 'object',
                properties: {
                  order_id: {
                    type: 'string',
                    description: 'Unique order identifier returned by get_order.',
                  },
                  amount_usd: {
                    type: 'number',
                    description: 'Refund amount in USD, must be positive and <= 500.',
                  },
                },
                required: ['order_id', 'amount_usd'],
              },
            },
            null,
            2
          ),
        },
      ],
    });

    expect(cleanResult.valid).toBe(true);
    expect(cleanResult.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(cleanResult.referenceDiff[0].hasChanges).toBe(false);
    expect(cleanResult.referenceDiff[0].addedCount).toBe(0);
    expect(cleanResult.referenceDiff[0].removedCount).toBe(0);
  });

  it('reports exact line/column on JSON syntax errors, token bloat on oversized CLAUDE.md, unclosed YAML frontmatter, and supports map-based Content QA CLI dry-runs', () => {
    const bloatedClaude = [
      '# Bloated Project Memory',
      ...Array.from({ length: 260 }, (_, i) => `- Concrete rule #${i + 1}: run \`pnpm check-${i + 1}\` everywhere in this repository.`),
    ].join('\n');

    const mapDryRun = validateConfigFiles({
      files: {
        claude: bloatedClaude,
        rules: '---\npaths:\n  - "src/**/*.ts"\nMissing closing fence',
        mcp: '{\n  "mcpServers": {\n    "bad": }\n  }\n}',
      },
      tabs: [
        { id: 'claude', label: 'CLAUDE.md', fileKind: 'claude_md' },
        { id: 'rules', label: '.claude/rules/unclosed.md', fileKind: 'rules_md' },
        { id: 'mcp', label: '.mcp.json', fileKind: 'mcp_json' },
      ],
      referenceFiles: {
        mcp: '{\n  "mcpServers": {}\n}',
      },
      nowIso: '2026-12-23T12:30:00.000Z',
    });

    expect(mapDryRun.valid).toBe(false);
    expect(mapDryRun.diagnostics.some((d) => d.fileId === 'claude' && d.code === 'CLAUDE_MD_TOKEN_BLOAT')).toBe(true);
    expect(mapDryRun.diagnostics.some((d) => d.fileId === 'rules' && d.code === 'RULES_MD_UNCLOSED_FRONTMATTER')).toBe(true);
    const jsonErr = mapDryRun.diagnostics.find((d) => d.fileId === 'mcp' && d.code === 'MCP_JSON_SYNTAX_ERROR');
    expect(jsonErr).toBeDefined();
    expect(jsonErr!.line).toBeGreaterThanOrEqual(2);
    expect(jsonErr!.column).toBeGreaterThanOrEqual(1);
    expect(mapDryRun.referenceDiff).toHaveLength(1);
    expect(mapDryRun.referenceDiff[0].fileId).toBe('mcp');
    expect(mapDryRun.referenceDiff[0].hasChanges).toBe(true);
  });

  it('opens multi-file 7-format ConfigInspector through open_config_inspector + RendererState.commit, runs real-Postgres validateConfig RPC with idempotency & 409 mismatch, supports 409 draft merge/conflict, and strictly enforces patch_widget allowlist', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t31-cfg-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t31_cfg_e2e',
      email: 'cfg-e2e@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId, citations } = (await sessRes.json()) as { sessionId: string; citations: CitationRecord[] };
    expect(citations).toMatchObject([{
      index: 1, sourceStage: 'preload', citationUrl: CHUNKS[0].citationUrl,
    }]);

    // Verify compiler directly produces UAX #31 stage_ ID & passes RendererState.commit
    const directCompiled = compileConfigInspectorSurface({
      surfaceId: 'cfg-direct-7',
      useStagePrefix: true,
      title: 'Direct 7-format check',
      configFormat: 'claude_json',
      tabs: [
        {
          id: 'claude_json',
          label: '~/.claude.json',
          fileKind: 'claude_json',
          language: 'json',
          content: '{"permissions":{"allow":["Read(src/**)"]}}',
          referenceContent: '{"permissions":{"allow":["Read(src/**)"],"deny":["Bash(rm -rf*)"]}}',
        },
      ],
    });
    expect(directCompiled.surfaceId).toBe('stage_cfg_direct_7');
    expect(isValidUax31Identifier(directCompiled.surfaceId)).toBe(true);
    expect(() => validateA2uiMessages([directCompiled.createSurfaceMessage])).not.toThrow();

    // 1. Open multi-file ConfigInspector via Tutor `open_config_inspector` tool
    let stepOpen = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        if (stepOpen++ > 0) return makeTextSse('Opened your multi-file ConfigInspector on Stage.');
        const { tools } = JSON.parse(String(init?.body ?? '{}')) as {
          tools: Array<{ function: { name: string } }>;
        };
        expect(tools.map((tool) => tool.function.name)).toContain('open_config_inspector');
        return makeToolCallSse([
              {
                id: 'c_open_cfg_multi',
                name: 'open_config_inspector',
                args: {
                  surfaceId: 'cfg-multi-ccaf',
                  title: 'CCA-F Config Lab',
                  subtitle: 'Fix hardcoded secrets and rules globs before validating.',
                  configFormat: 'mcp_json',
                  tabs: [
                    {
                      id: 'mcp',
                      label: '.mcp.json',
                      path: '.mcp.json',
                      fileKind: 'mcp_json',
                      language: 'json',
                      content: JSON.stringify(
                        {
                          mcpServers: {
                            refunds: {
                              command: 'npx',
                              args: ['-y', '@acme/refunds'],
                              env: { API_TOKEN: 'sk-ant-raw-secret-token-999' },
                            },
                          },
                        },
                        null,
                        2
                      ),
                      referenceContent: JSON.stringify(
                        {
                          mcpServers: {
                            refunds: {
                              command: 'npx',
                              args: ['-y', '@acme/refunds'],
                              env: { API_TOKEN: '${API_TOKEN}' },
                            },
                          },
                        },
                        null,
                        2
                      ),
                    },
                    {
                      id: 'rules',
                      label: '.claude/rules/hooks.md',
                      path: '.claude/rules/hooks.md',
                      fileKind: 'rules_md',
                      language: 'markdown',
                      content: '---\npaths:\n  - "src/hooks/**/*.ts"\n---\nUse PreToolUse deny hooks for spending caps.',
                    },
                  ],
                  activeFileId: 'mcp',
                  citations: [999, 1, 1],
                },
              },
            ]);
      },
    });

    const openRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_t31_open_cfg',
          showAnotherWay: true,
          messages: [
            {
              id: 'u_open_cfg',
              role: 'user',
              parts: [{ type: 'text', text: 'Open the config inspector widget.' }],
            },
          ],
        }),
      })
    );
    expect(openRes.status).toBe(200);
    const openStream = await openRes.text();
    expect(openStream).toContain('"widgetKind":"config_inspector"');
    expect(openStream).toContain('Opened your multi-file ConfigInspector on Stage.');
    expect(openStream).toContain('Configuration exercise sources [1]');
    expect(openStream).not.toContain('Configuration exercise sources [999]');
    const resumed = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${sessionId}`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(resumed.status).toBe(200);
    const resumedBody = await resumed.json();
    expect(JSON.stringify(resumedBody.messages)).toContain('Configuration exercise sources [1]');

    // 2. Run deterministic $0 `validateConfig` RPC against broken .mcp.json -> returns error + referenceDiff!
    const val1Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_cfg_multi_ccaf',
          submissionId: 'sub_cfg_val_1',
          fn: 'validateConfig',
          args: { activeFileId: 'mcp' },
        }),
      })
    );
    expect(val1Res.status).toBe(200);
    const val1Body = (await val1Res.json()) as {
      idempotentReplay: boolean;
      revision: number;
      result: ConfigValidationResult;
    };
    expect(val1Body.idempotentReplay).toBe(false);
    expect(val1Body.revision).toBe(2);
    expect(val1Body.result.valid).toBe(false);
    expect(
      val1Body.result.diagnostics.some(
        (d) => d.fileId === 'mcp' && d.code === 'MCP_JSON_HARDCODED_SECRET' && d.line > 1
      )
    ).toBe(true);
    expect(val1Body.result.referenceDiff).toHaveLength(1);
    expect(val1Body.result.referenceDiff[0].hasChanges).toBe(true);

    // 3. Exact idempotent replay -> idempotentReplay: true, ZERO revision bump (stays 2)
    const replayRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_cfg_multi_ccaf',
          submissionId: 'sub_cfg_val_1',
          fn: 'validateConfig',
          args: { activeFileId: 'mcp' },
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { idempotentReplay: boolean; revision: number };
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.revision).toBe(2);

    // 4. Mismatched payload reuse with same submissionId -> 409 submission_payload_mismatch!
    const mismatchRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_cfg_multi_ccaf',
          submissionId: 'sub_cfg_val_1',
          fn: 'validateConfig',
          args: { activeFileId: 'rules' },
        }),
      })
    );
    expect(mismatchRes.status).toBe(409);
    expect((await mismatchRes.json()).error).toBe('submission_payload_mismatch');

    // 5. Multi-file draft edits through PATCH + 409 disjoint auto-merge vs same-field conflict
    const fixedMcpContent = JSON.stringify(
      {
        mcpServers: {
          refunds: {
            command: 'npx',
            args: ['-y', '@acme/refunds'],
            env: { API_TOKEN: '${API_TOKEN}' },
          },
        },
      },
      null,
      2
    );

    const beforeDraftRow = await dbQuery<{ state_json: string }>(
      `SELECT state_json FROM surfaces WHERE session_id = $1 AND surface_id = 'stage_cfg_multi_ccaf'`,
      [sessionId]
    );
    const baseRev2State = JSON.parse(beforeDraftRow.rows[0].state_json) as Record<string, unknown>;
    expect(baseRev2State.citations).toEqual([1]);

    // Device B edits `rules` file & switches activeFileId -> rev 3
    const devB = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_cfg_multi_ccaf/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 2,
          patch: {
            activeFileId: 'rules',
            draftFiles: {
              rules: '---\npaths:\n  - "src/hooks/**/*.ts"\n---\nEnforce PreToolUse deny for > $500.',
            },
          },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_cfg_multi_ccaf' }) }
    );
    expect(devB.status).toBe(200);

    // Device A (stale rev 2) edits DISJOINT file `mcp` -> gets 409, auto-merges cleanly!
    const devAStale = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_cfg_multi_ccaf/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 2,
          patch: { draftFiles: { mcp: fixedMcpContent } },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_cfg_multi_ccaf' }) }
    );
    expect(devAStale.status).toBe(409);
    const conflict409 = (await devAStale.json()) as {
      currentRevision: number;
      currentState: Record<string, unknown>;
    };
    expect(conflict409.currentRevision).toBe(3);

    const devALocal = structuredClone(baseRev2State);
    (devALocal.draftFiles as Record<string, string>).mcp = fixedMcpContent;
    const disjointMerge = threeWayMergeDraftState({
      baseState: baseRev2State,
      localState: devALocal,
      serverState: conflict409.currentState,
    });
    expect(disjointMerge.hasConflicts).toBe(false);

    // Resubmit merged patch at rev 3 -> rev 4 with BOTH files preserved!
    const mergedRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_cfg_multi_ccaf/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 3,
          patch: disjointMerge.mergedPatch,
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_cfg_multi_ccaf' }) }
    );
    expect(mergedRes.status).toBe(200);
    const mergedState = ((await mergedRes.json()) as { state: Record<string, unknown> }).state;
    expect((mergedState.draftFiles as Record<string, string>).mcp).toBe(fixedMcpContent);
    expect((mergedState.draftFiles as Record<string, string>).rules).toContain('Enforce PreToolUse deny');
    expect(mergedState.activeFileId).toBe('rules');

    // Same-field conflict on `draftFiles.mcp` detects conflict without dropping local edit
    const sameFieldA = structuredClone(mergedState);
    (sameFieldA.draftFiles as Record<string, string>).mcp = '{"mcpServers":{"local":{}}}';
    const sameFieldB = structuredClone(mergedState);
    (sameFieldB.draftFiles as Record<string, string>).mcp = '{"mcpServers":{"server":{}}}';
    const sameMerge = threeWayMergeDraftState({
      baseState: mergedState,
      localState: sameFieldA,
      serverState: sameFieldB,
    });
    expect(sameMerge.hasConflicts).toBe(true);
    expect(sameMerge.conflicts.some((c) => c.path === 'draftFiles.mcp')).toBe(true);
    expect((sameMerge.mergedState.draftFiles as Record<string, string>).mcp).toBe(
      '{"mcpServers":{"local":{}}}'
    );

    // Re-validate now that .mcp.json uses ${API_TOKEN} -> valid: true and referenceDiff hasChanges: false!
    const val2Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_cfg_multi_ccaf',
          submissionId: 'sub_cfg_val_2',
          fn: 'validateConfig',
          args: { activeFileId: 'mcp' },
        }),
      })
    );
    expect(val2Res.status).toBe(200);
    const val2Body = (await val2Res.json()) as { result: ConfigValidationResult };
    expect(val2Body.result.valid).toBe(true);
    expect(val2Body.result.referenceDiff[0].hasChanges).toBe(false);

    // 6. Strict `patch_widget` allowlist: sending `files`, `draftFiles`, `activeTab`, `activeFileId` MUST NEVER alter learner edits or active tab!
    let stepPatch = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        stepPatch++ === 0
          ? makeToolCallSse([
              {
                id: 'c_patch_cfg_mixed',
                name: 'patch_widget',
                args: {
                  surfaceId: 'stage_cfg_multi_ccaf',
                  tutorAnnotation: 'Great fix using `${API_TOKEN}` expansion [1].',
                  hint: 'Keep secrets out of versioned .mcp.json files.',
                  highlightLines: { mcp: [7] },
                  citations: [1],
                  // Forbidden learner-owned fields — MUST BE IGNORED!
                  files: { mcp: 'WIPED_FILES' },
                  draftFiles: { mcp: 'WIPED_DRAFT_FILES' },
                  activeTab: 'mcp',
                  activeFileId: 'mcp',
                  notes: 'WIPED_NOTES',
                  selectedChoiceId: 'hijack',
                },
              },
            ])
          : makeTextSse('Annotated your ConfigInspector without touching your files [1].'),
    });

    const patchTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_t31_patch_cfg',
          messages: [
            {
              id: 'u_patch_cfg',
              role: 'user',
              parts: [{ type: 'text', text: 'Please annotate my config inspector.' }],
            },
          ],
        }),
      })
    );
    expect(patchTurn.status).toBe(200);
    await patchTurn.text();

    const finalRow = await dbQuery<{ state_json: string }>(
      `SELECT state_json FROM surfaces WHERE session_id = $1 AND surface_id = 'stage_cfg_multi_ccaf'`,
      [sessionId]
    );
    const finalState = JSON.parse(finalRow.rows[0].state_json) as Record<string, unknown>;
    expect(finalState.tutorAnnotation).toBe('Great fix using `${API_TOKEN}` expansion [1].');
    expect(finalState.hint).toBe('Keep secrets out of versioned .mcp.json files.');
    expect(finalState.highlightLines).toEqual({ mcp: [7] });
    // Learner-owned edits & active tab are 100% untouched!
    expect((finalState.draftFiles as Record<string, string>).mcp).toBe(fixedMcpContent);
    expect(finalState.activeFileId).toBe('rules');
    expect(finalState.activeTab).toBe('rules');
    expect(finalState.notes).toBe('');
  });
});
