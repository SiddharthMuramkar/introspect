import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifySameOrigin } from '@/lib/auth/security';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  createInMemoryPineconeAdapter,
  isTestAdaptersEnabled,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

const ScriptedReplySchema = z.object({
  matchUserText: z.string().optional(),
  content: z.string(),
  reasoning: z.string().optional(),
  finishReason: z.enum(['stop', 'length']).default('stop'),
  delayMs: z.number().int().min(0).max(15_000).default(0),
});

const ChunkSchema = z.object({
  id: z.string().min(1),
  chunkText: z.string().min(1),
  headingPath: z.string().min(1),
  sectionKey: z.string().min(1),
  docSlug: z.string().min(1),
  docTitle: z.string().min(1),
  citationUrl: z.string().min(1),
  docVersion: z.string().default('2026-12-23'),
});

const ConfigureAdapterSchema = z.object({
  reset: z.boolean().optional(),
  namespace: z.string().default('ns-e2e-v1'),
  chunks: z.array(ChunkSchema).optional(),
  replies: z.array(ScriptedReplySchema).optional(),
});

function buildScriptedSse(reply: z.infer<typeof ScriptedReplySchema>): string {
  const parts: Array<Record<string, unknown>> = [];
  if (reply.reasoning) {
    parts.push({
      id: 'chatcmpl_e2e',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', reasoning_content: reply.reasoning },
          finish_reason: null,
        },
      ],
    });
  }
  if (reply.content.length > 0) {
    parts.push({
      id: 'chatcmpl_e2e',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: reply.content },
          finish_reason: null,
        },
      ],
    });
  }
  parts.push({
    id: 'chatcmpl_e2e',
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
    choices: [{ index: 0, delta: {}, finish_reason: reply.finishReason }],
    usage: {
      prompt_tokens: 220,
      completion_tokens: reply.finishReason === 'length' ? 32_768 : 48,
      total_tokens: reply.finishReason === 'length' ? 32_988 : 268,
      prompt_tokens_details: { cached_tokens: 128 },
    },
  });
  return parts.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n';
}

/**
 * Non-production test-only endpoint allowing Playwright E2E tests to register
 * deterministic Pinecone & LithosAI edge adapters inside the running Next.js
 * test server without calling external providers. Strictly returns 404 in production.
 */
export async function POST(request: Request) {
  if (!isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const originCheck = verifySameOrigin(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = ConfigureAdapterSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid test adapter configuration', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { reset, namespace, chunks, replies } = parsed.data;
  if (reset) {
    resetAllTestAdapters();
  }

  if (chunks) {
    const normalized: RetrievedChunk[] = chunks.map((c) => ({
      id: c.id,
      score: null,
      chunkText: c.chunkText,
      headingPath: c.headingPath,
      sectionKey: c.sectionKey,
      docSlug: c.docSlug,
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.4', '1.5'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: ['PreToolUse', 'PostToolUse'],
      citationUrl: c.citationUrl,
      docTitle: c.docTitle,
      docVersion: c.docVersion,
      chunkIndex: 0,
      chunkCount: 1,
    }));
    setPineconeAdapter(createInMemoryPineconeAdapter(normalized, { namespace }));
  }

  if (replies && replies.length > 0) {
    const remaining = [...replies];
    setLithosAdapter({
      apiKey: 'e2e-test-lithos-key',
      baseUrl: 'https://lithosai.e2e.test/v1',
      fetch: async (_input, init) => {
        let lastUserText = '';
        try {
          const parsedBody = JSON.parse(String(init?.body ?? '{}')) as {
            messages?: Array<{ role?: string; content?: unknown }>;
          };
          const userMsgs = (parsedBody.messages ?? []).filter((m) => m.role === 'user');
          const last = userMsgs[userMsgs.length - 1];
          lastUserText =
            typeof last?.content === 'string'
              ? last.content
              : JSON.stringify(last?.content ?? '');
        } catch {
          // ignore
        }

        let matchIdx = remaining.findIndex(
          (r) => r.matchUserText && lastUserText.includes(r.matchUserText)
        );
        if (matchIdx === -1) {
          matchIdx = remaining.findIndex((r) => !r.matchUserText);
        }
        const reply =
          matchIdx >= 0
            ? remaining.splice(matchIdx, 1)[0]
            : replies[replies.length - 1];

        if (reply.delayMs > 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, reply.delayMs);
            const sig = init?.signal;
            if (sig) {
              if (sig.aborted) {
                clearTimeout(timer);
                reject(new DOMException('Aborted', 'AbortError'));
                return;
              }
              sig.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  reject(new DOMException('Aborted', 'AbortError'));
                },
                { once: true }
              );
            }
          });
        }
        return new Response(buildScriptedSse(reply), {
          status: 200,
          headers: {
            'content-type': 'text/event-stream',
            traceresponse: '00-e2e00000000000000000000000000001-0000000000000001-01',
          },
        });
      },
    });
  }

  return NextResponse.json({ ok: true });
}
