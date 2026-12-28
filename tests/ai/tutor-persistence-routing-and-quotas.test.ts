import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as sessionGet, POST as sessionPost } from '@/app/api/lesson/session/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { SessionStateResponse } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3276';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE = { releaseId: 'rel-t146-http-v1', namespace: 'ns-t146-http-v1' };

const CHUNK: RetrievedChunk = {
  id: 'agent-sdk/hooks#pretooluse#000',
  score: 0.92,
  chunkText: 'PreToolUse hooks inspect arguments and return permissionDecision: "deny" before tool execution.',
  headingPath: 'Claude Agent SDK Hooks > PreToolUse',
  sectionKey: 'agent-sdk/hooks#pretooluse',
  docSlug: 'agent-sdk/hooks',
  sourcePortal: 'code_docs',
  examDomains: ['d1'],
  taskStatements: ['1.5'],
  productArea: 'agent-sdk',
  scopeStatus: 'core',
  symbols: ['PreToolUse', 'permissionDecision'],
  citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#pretooluse',
  docTitle: 'Claude Agent SDK — Hooks',
  docVersion: '2026-12-23',
  chunkIndex: 0,
  chunkCount: 1,
};

function sseChunk(delta: Record<string, unknown>, finishReason: string | null = null, usage?: Record<string, unknown>) {
  return `data: ${JSON.stringify({
    id: 'chatcmpl_146',
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  })}\n\n`;
}

describe('Ticket #146 HTTP integration: stop persistence, detached completion, non-stopping nav, step routing, 20-stop quota, guest fairness & test-stop hiding', () => {
  let db: IsolatedTestDatabase;
  let userSeq = 0;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t146_http');
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('DATABASE_URL_UNPOOLED', db.connectionString);
    vi.stubEnv('APP_ORIGIN', APP_ORIGIN);
    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      ...RELEASE,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({ ...RELEASE, actor: 'test', databaseUrl: db.connectionString });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    await closeDbPools();
    vi.unstubAllEnvs();
    await db.drop();
  });

  async function openLesson(lessonId = 'topic-1-3-lesson-3') {
    userSeq += 1;
    setPineconeAdapter(createInMemoryPineconeAdapter([CHUNK], { namespace: RELEASE.namespace }));
    const workosUserId = `wos_t146_http_${userSeq}`;
    const token = mintTestSessionToken({ workosUserId, email: `${workosUserId}@example.com` });
    const cookie = `${TEST_SESSION_COOKIE_NAME}=${token}`;
    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookie,
    };
    const res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${lessonId}`, {
        headers: { Cookie: cookie },
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as SessionStateResponse;
    return { cookie, headers, session: body };
  }

  it('keeps question + partial sentence on stop, persists across reload, and sends both to the Tutor on "carry on"', async () => {
    const { cookie, headers, session } = await openLesson();
    const enc = new TextEncoder();

    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              enc.encode(
                sseChunk({ role: 'assistant', content: 'PreToolUse runs before any tool executes.' })
              )
            );
            init?.signal?.addEventListener(
              'abort',
              () => {
                try {
                  controller.error(new DOMException('Stopped', 'AbortError'));
                } catch {}
              },
              { once: true }
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const turnRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_stop_keep_1',
          messages: [
            { id: 'u_sk1', role: 'user', parts: [{ type: 'text', text: 'How do PreToolUse hooks work?' }] },
          ],
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    const turnId = turnRes.headers.get('X-Introspect-Turn-Id');
    expect(turnId).toBeTruthy();

    const reader = turnRes.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    while (!seen.includes('PreToolUse runs before')) {
      const { done, value } = await reader.read();
      if (done) break;
      seen += decoder.decode(value, { stream: true });
    }

    const stopRes = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId: session.sessionId, turnId }),
      })
    );
    expect(stopRes.status).toBe(200);
    await reader.cancel().catch(() => {});

    // Reload session -> both question AND partial sentence stay, with stopped status!
    const reloadedRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${session.sessionId}`, {
        headers: { Cookie: cookie },
      })
    );
    const reloaded = (await reloadedRes.json()) as SessionStateResponse;
    const userMsgs = reloaded.messages.filter((m) => m.role === 'user');
    const replyMsgs = reloaded.messages.filter(
      (m) => m.role === 'assistant' && !m.id.startsWith('step_opener_')
    );
    expect(userMsgs).toHaveLength(1);
    expect((userMsgs[0].parts[0] as { text?: string })?.text).toBe('How do PreToolUse hooks work?');
    expect(replyMsgs).toHaveLength(1);
    expect((replyMsgs[0].parts[0] as { text?: string })?.text).toBe(
      'PreToolUse runs before any tool executes.'
    );
    expect(reloaded.messageStatuses?.[replyMsgs[0].id]).toBe('stopped');

    // Send "carry on" -> Tutor receives BOTH original question AND partial sentence!
    let capturedBody = '';
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedBody = String(init?.body ?? '');
        const full =
          sseChunk({ role: 'assistant', content: 'It inspects inputs and returns deny [1].' }) +
          sseChunk({}, 'stop', { prompt_tokens: 200, completion_tokens: 15, total_tokens: 215 }) +
          'data: [DONE]\n\n';
        return new Response(full, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const carryRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_carry_on_2',
          messages: [{ id: 'u_co2', role: 'user', parts: [{ type: 'text', text: 'carry on' }] }],
        }),
      })
    );
    expect(carryRes.status).toBe(200);
    await carryRes.text();
    expect(capturedBody).toContain('How do PreToolUse hooks work?');
    expect(capturedBody).toContain('PreToolUse runs before any tool executes.');
    expect(capturedBody.match(/previous_reply_stopped/g)).toHaveLength(1);
  });

  it('completes a reply in the background after client disconnects mid-stream (reload / close tab)', async () => {
    const { cookie, headers, session } = await openLesson();
    const enc = new TextEncoder();
    let releaseRest!: () => void;
    const gate = new Promise<void>((r) => {
      releaseRest = r;
    });

    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(enc.encode(sseChunk({ role: 'assistant', content: 'Part one. ' })));
            await gate;
            controller.enqueue(enc.encode(sseChunk({ content: 'Part two finished in background [1].' })));
            controller.enqueue(
              enc.encode(
                sseChunk({}, 'stop', { prompt_tokens: 180, completion_tokens: 20, total_tokens: 200 }) +
                  'data: [DONE]\n\n'
              )
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const reqAbort = new AbortController();
    const res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        signal: reqAbort.signal,
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_detached_1',
          messages: [
            { id: 'u_det', role: 'user', parts: [{ type: 'text', text: 'Finish without me' }] },
          ],
        }),
      })
    );
    expect(res.status).toBe(200);

    // Read first chunk then simulate browser tab closing / reloading!
    const reader = res.body!.getReader();
    await reader.read();
    reqAbort.abort(new DOMException('Browser reloaded', 'AbortError'));
    await reader.cancel('Browser reloaded').catch(() => {});

    // Server continues running -> release second half of stream!
    releaseRest();

    await expect
      .poll(
        async () => {
          const check = await sessionGet(
            new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${session.sessionId}`, {
              headers: { Cookie: cookie },
            })
          );
          const data = (await check.json()) as SessionStateResponse;
          return {
            runningTurn: data.runningTurn,
            texts: data.messages.map((m) => (m.parts[0] as { text?: string })?.text),
          };
        },
        { timeout: 5_000 }
      )
      .toMatchObject({
        runningTurn: null,
        texts: expect.arrayContaining([
          'Finish without me',
          'Part one. Part two finished in background [1].',
        ]),
      });

    // Reservation must be closed & settled
    const resv = await dbQuery<{ status: string; actual_completion_tokens: number | null }>(
      `SELECT status, actual_completion_tokens FROM spend_reservations WHERE logical_turn_id = 'lt_detached_1'`
    );
    expect(resv.rows[0]).toEqual({ status: 'settled', actual_completion_tokens: 20 });
  });

  it('does not stop a reply on Next step, places question + reply ABOVE Step 2 opener, and attaches "Show me another way" view to Step 1', async () => {
    const { cookie, headers, session } = await openLesson();
    const beat1 = session.beats![0];
    const enc = new TextEncoder();
    let releaseReply!: () => void;
    const replyGate = new Promise<void>((r) => {
      releaseReply = r;
    });
    let callNum = 0;

    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        callNum += 1;
        if (callNum === 1) {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(
                enc.encode(
                  sseChunk({
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'tc_diag_1',
                        type: 'function',
                        function: {
                          name: 'open_architecture_diagram',
                          arguments: JSON.stringify({
                            title: 'Step 1 hook flow',
                            layout: 'dag_lr',
                            nodes: [
                              { id: 'agent', label: 'Agent', role: 'agent' },
                              { id: 'hook', label: 'PreToolUse', role: 'hook' },
                            ],
                            edges: [{ from: 'agent', to: 'hook', label: 'checks', kind: 'data' }],
                          }),
                        },
                      },
                    ],
                  })
                )
              );
              await replyGate;
              controller.enqueue(
                enc.encode(
                  sseChunk({}, 'tool_calls', { prompt_tokens: 200, completion_tokens: 50, total_tokens: 250 }) +
                    'data: [DONE]\n\n'
                )
              );
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        return new Response(
          sseChunk({ role: 'assistant', content: 'Here is another view for Step 1 [1].' }) +
            sseChunk({}, 'stop', { prompt_tokens: 220, completion_tokens: 15, total_tokens: 235 }) +
            'data: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        );
      },
    });

    const turnPromise = tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_next_step_saw',
          showAnotherWay: true,
          beatId: beat1.beatId,
          beatIndex: 0,
          lessonView: 'step',
          messages: [{ id: 'u_saw', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );

    // Wait until turn is running in DB
    await expect
      .poll(async () => {
        const r = await dbQuery<{ status: string }>(
          `SELECT status FROM turns WHERE logical_turn_id = 'lt_next_step_saw'`
        );
        return r.rows[0]?.status;
      })
      .toBe('running');

    // Immediately press Next step while the reply is still running!
    const navRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: session.sessionId,
          action: 'advance_beat',
          beatIndex: 0,
        }),
      })
    );
    expect(navRes.status).toBe(200);

    // Turn MUST STILL be running (NOT stopped)!
    const turnWhileNav = await dbQuery<{ status: string }>(
      `SELECT status FROM turns WHERE logical_turn_id = 'lt_next_step_saw'`
    );
    expect(turnWhileNav.rows[0]?.status).toBe('running');

    // Release reply and let it finish
    releaseReply();
    const turnRes = await turnPromise;
    expect(turnRes.status).toBe(200);
    await turnRes.text();

    const finalRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${session.sessionId}`, {
        headers: { Cookie: cookie },
      })
    );
    const finalSession = (await finalRes.json()) as SessionStateResponse;

    // Question + reply stand together ABOVE Step 2's opening message!
    const step2OpenerIdx = finalSession.messages.findIndex(
      (m) => m.id.startsWith(`step_opener_${session.beats![1].beatId}`)
    );
    const userIdx = finalSession.messages.findIndex(
      (m) => m.role === 'user' && (m.parts[0] as { text?: string })?.text === 'Show me another way'
    );
    const replyIdx = finalSession.messages.findIndex(
      (m) =>
        m.role === 'assistant' &&
        (m.parts[0] as { text?: string })?.text?.includes('Here is another view for Step 1')
    );
    expect(userIdx).toBeGreaterThan(0);
    expect(replyIdx).toBe(userIdx + 1);
    expect(step2OpenerIdx).toBeGreaterThan(replyIdx);

    // The extra diagram surface belongs to Step 1 (beatIndex 0, beat1.beatId)!
    const extraDiagram = finalSession.surfaces.find(
      (s) => s.widgetKind === 'architecture_diagram' && !s.assetId
    );
    expect(extraDiagram?.beatIndex).toBe(0);
    expect(extraDiagram?.beatId).toBe(beat1.beatId);
  });

  it('routes a question from an older tab on Step 1 about Step 1 even when a newer tab moved the session to Step 3', async () => {
    const { headers, session } = await openLesson();
    const beat1 = session.beats![0];

    // Newer tab moves session to Step 3 (beatIndex 2)
    const moveRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: session.sessionId,
          action: 'go_to_beat',
          beatIndex: 2,
        }),
      })
    );
    expect(moveRes.status).toBe(200);

    // Older tab on Step 1 asks a question with explicit beatId/beatIndex = Step 1
    let capturedPrompt = '';
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedPrompt = String(init?.body ?? '');
        return new Response(
          sseChunk({ role: 'assistant', content: 'Answering about Step 1 [1].' }) +
            sseChunk({}, 'stop', { prompt_tokens: 150, completion_tokens: 12, total_tokens: 162 }) +
            'data: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        );
      },
    });

    const olderTabRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_older_tab_step1',
          beatId: beat1.beatId,
          beatIndex: 0,
          lessonView: 'step',
          messages: [{ id: 'u_s1', role: 'user', parts: [{ type: 'text', text: 'What is this step about?' }] }],
        }),
      })
    );
    expect(olderTabRes.status).toBe(200);
    await olderTabRes.text();

    expect(capturedPrompt).toContain(`current_beat: 1/${session.beats!.length} (${beat1.beatId}`);
  });

  it('allows 20 stopped replies (<= 5/min) without hitting the daily limit, booking exact provider usage or app estimate', async () => {
    const clock = createFixedClock('2026-12-26T08:00:00.000Z');
    setServerClock(clock);
    const { headers, session } = await openLesson();
    const enc = new TextEncoder();

    for (let i = 0; i < 20; i += 1) {
      if (i > 0 && i % 5 === 0) {
        clock.advanceMs(61_000);
      }
      const reportUsage = i < 10;
      const partialText = `Stopped partial reply number ${i}.`;
      const reasoningText = reportUsage ? '' : 'Hidden reasoning text counted in estimate.';

      setLithosAdapter({
        apiKey: 'test-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async (_input, init) => {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              if (reasoningText) {
                controller.enqueue(
                  enc.encode(sseChunk({ role: 'assistant', reasoning_content: reasoningText }))
                );
              }
              controller.enqueue(
                enc.encode(sseChunk({ role: 'assistant', content: partialText }))
              );
              if (reportUsage) {
                controller.enqueue(
                  enc.encode(
                    sseChunk({}, 'stop', {
                      prompt_tokens: 150,
                      completion_tokens: 25,
                      total_tokens: 175,
                    })
                  )
                );
              }
              init?.signal?.addEventListener(
                'abort',
                () => {
                  try {
                    controller.error(new DOMException('Stopped', 'AbortError'));
                  } catch {}
                },
                { once: true }
              );
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
        },
      });

      const logicalTurnId = `lt_20stop_${i}`;
      const res = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            sessionId: session.sessionId,
            logicalTurnId,
            messages: [{ id: `u_20_${i}`, role: 'user', parts: [{ type: 'text', text: `Question ${i}` }] }],
          }),
        })
      );
      expect(res.status, `stop #${i + 1} should not be rate-limited or token-limited`).toBe(200);
      const turnId = res.headers.get('X-Introspect-Turn-Id')!;
      const reader = res.body!.getReader();
      await reader.read();

      const stopRes = await tutorStopPost(
        new Request(`${APP_ORIGIN}/api/tutor/stop`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ sessionId: session.sessionId, turnId }),
        })
      );
      expect(stopRes.status).toBe(200);
      await reader.cancel().catch(() => {});

      const row = await dbQuery<{ status: string; actual_completion_tokens: number | null }>(
        `SELECT status, actual_completion_tokens FROM spend_reservations WHERE logical_turn_id = $1`,
        [logicalTurnId]
      );
      expect(row.rows[0]?.status).toBe('settled');
      if (reportUsage) {
        expect(row.rows[0]?.actual_completion_tokens).toBe(25);
      } else {
        const expectedEst = Math.ceil(
          (Buffer.byteLength(reasoningText, 'utf8') + Buffer.byteLength(partialText, 'utf8')) / 4
        );
        expect(row.rows[0]?.actual_completion_tokens).toBe(expectedEst);
      }
    }
  });

  it('does not charge a guest free message when stopped before the first visible word', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([CHUNK], { namespace: RELEASE.namespace }));
    // Milestone-1 fixture has topic-1-3-lesson-3; insert topic-1-1-lesson-1 alias or test via guest learner on topic-1-1-lesson-1
    // Copy topic-1-3-lesson-3 lesson row as topic-1-1-lesson-1 in test DB so guest endpoint opens cleanly
    await dbQuery(
      `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
       SELECT content_release_id, 'topic-1-1-lesson-1', topic_id, title, 'topic-1-1-lesson-1', 99, is_lab, blueprint_json, content_sha256
         FROM lessons
        WHERE content_release_id = $1 AND lesson_id = 'topic-1-3-lesson-3'
       ON CONFLICT (content_release_id, lesson_id) DO NOTHING`,
      [RELEASE.releaseId]
    );

    const openGuest = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN },
      })
    );
    expect(openGuest.status).toBe(200);
    const setCookie = openGuest.headers.get('set-cookie')!;
    const guestCookie = setCookie.split(';')[0];
    const guestSession = (await openGuest.json()) as SessionStateResponse;
    expect(guestSession.isGuest).toBe(true);
    expect(guestSession.guestTutorMessagesUsed).toBe(0);

    const enc = new TextEncoder();
    let enteredFetch!: () => void;
    const fetchEntered = new Promise<void>((r) => {
      enteredFetch = r;
    });
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        enteredFetch();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            // Only reasoning, ZERO visible words!
            controller.enqueue(
              enc.encode(sseChunk({ role: 'assistant', reasoning_content: 'Still thinking silently...' }))
            );
            init?.signal?.addEventListener(
              'abort',
              () => {
                try {
                  controller.error(new DOMException('Stopped', 'AbortError'));
                } catch {}
              },
              { once: true }
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const p = tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: guestCookie },
        body: JSON.stringify({
          sessionId: guestSession.sessionId,
          logicalTurnId: 'lt_guest_early_stop_1',
          messages: [{ id: 'u_ge1', role: 'user', parts: [{ type: 'text', text: 'Early stop?' }] }],
        }),
      })
    );
    await fetchEntered;
    const stopRes = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: guestCookie },
        body: JSON.stringify({
          sessionId: guestSession.sessionId,
          logicalTurnId: 'lt_guest_early_stop_1',
        }),
      })
    );
    expect(stopRes.status).toBe(200);
    const turnRes = await p;
    await turnRes.text().catch(() => {});

    // Check guest usage -> STILL 0 of 5 used!
    const checkGuest = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${guestSession.sessionId}`, {
        headers: { Cookie: guestCookie },
      })
    );
    const guestAfter = (await checkGuest.json()) as SessionStateResponse;
    expect(guestAfter.guestTutorMessagesUsed).toBe(0);
  });

  it('hides stopped reply text while an active test is open, then reveals it and opens on-screen Step activity after the test ends', async () => {
    const { cookie, headers, session } = await openLesson();
    const enc = new TextEncoder();

    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              enc.encode(
                sseChunk({ role: 'assistant', content: 'HIDDEN_DURING_ACTIVE_TEST_PARTIAL_REPLY' })
              )
            );
            init?.signal?.addEventListener(
              'abort',
              () => {
                try {
                  controller.error(new DOMException('Stopped for test', 'AbortError'));
                } catch {}
              },
              { once: true }
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const turnRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_test_hide_1',
          messages: [{ id: 'u_th1', role: 'user', parts: [{ type: 'text', text: 'Help before test' }] }],
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    const reader = turnRes.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    while (!seen.includes('HIDDEN_DURING_ACTIVE_TEST_PARTIAL_REPLY')) {
      const { done, value } = await reader.read();
      if (done) break;
      seen += decoder.decode(value, { stream: true });
    }

    // Start Topic Test via "Stop reply & start"
    const startTestRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'stop_tutor_and_start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect(startTestRes.status).toBe(201);
    const { attemptId } = (await startTestRes.json()) as { attemptId: string };
    await reader.cancel().catch(() => {});

    // While test is open: stopped reply text MUST NOT be sent to browser!
    const duringTestRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${session.sessionId}`, {
        headers: { Cookie: cookie },
      })
    );
    const duringTestText = await duringTestRes.text();
    expect(duringTestText).not.toContain('HIDDEN_DURING_ACTIVE_TEST_PARTIAL_REPLY');

    // Abandon test -> now stopped reply AND requested on-screen Step activity appear!
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/abandon`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(abandonRes.status).toBe(200);

    const step3Beat = session.beats![2]; // Step 3 has concept check asset
    const afterTestRes = await sessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?sessionId=${session.sessionId}&beatId=${encodeURIComponent(step3Beat.beatId)}`,
        { headers: { Cookie: cookie } }
      )
    );
    const afterTest = (await afterTestRes.json()) as SessionStateResponse;
    expect(JSON.stringify(afterTest.messages)).toContain('HIDDEN_DURING_ACTIVE_TEST_PARTIAL_REPLY');
    // Step 3's authored widget was opened without moving DB currentBeatIndex away from Step 1!
    expect(afterTest.progress?.currentBeatIndex).toBe(0);
    if (step3Beat.assetIds.length > 0) {
      expect(afterTest.surfaces.some((s) => step3Beat.assetIds.includes(s.assetId ?? ''))).toBe(true);
    }
  });
});
