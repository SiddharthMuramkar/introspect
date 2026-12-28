import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as debriefSessionGet } from '@/app/api/debrief/[sessionId]/route';
import { POST as debriefPost } from '@/app/api/debrief/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as lessonSessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import type { SessionStateResponse } from '@/lib/contracts';
import type { DebriefSessionApiResponse } from '@/lib/debrief';
import {
  TEST_SESSION_COOKIE_NAME,
  mintTestSessionToken,
  setLithosAdapter,
} from '@/lib/testing/adapters';

export const TUTOR_TEST_ORIGIN = 'http://127.0.0.1:3259';

/** One model step: its text, then its tool calls. */
export interface ScriptedStep {
  text?: string | string[];
  tool?: { name: string; args: Record<string, unknown> };
}

function sse(chunks: Array<Record<string, unknown>>): Response {
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

function stepResponse(step: ScriptedStep, index: number): Response {
  const base = {
    id: `chatcmpl_scripted_${index}`,
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
  };
  const deltas: Array<Record<string, unknown>> = [];
  for (const content of [step.text ?? []].flat()) deltas.push({ role: 'assistant', content });
  if (step.tool) {
    deltas.push({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: `call_${index}`,
          type: 'function',
          function: { name: step.tool.name, arguments: JSON.stringify(step.tool.args) },
        },
      ],
    });
  }
  return sse([
    ...deltas.map((delta) => ({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })),
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: step.tool ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 },
    },
  ]);
}

export interface TutorTurnResult {
  status: number;
  chunks: Array<Record<string, unknown>>;
  /** What the Learner read. */
  text: string;
  /** The last Learner message of the first model call, with the live context. */
  context: string;
  system: string;
  /** Everything the model was sent, all steps. */
  sentToModel: string;
}

/** A signed-in Learner who talks to the real routes. The model is scripted, one entry per step. */
export function createTutorLearner(name: string) {
  const token = mintTestSessionToken({
    workosUserId: `wos_${name}`,
    email: `${name}@example.com`,
  });
  const headers = {
    Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
    Origin: TUTOR_TEST_ORIGIN,
    'Content-Type': 'application/json',
  };
  const request = (path: string, method: string, body?: unknown) =>
    new Request(`${TUTOR_TEST_ORIGIN}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const json = async <T>(res: Response): Promise<T> => {
    if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  };
  let seq = 0;

  /** Sends one message with whatever model is set up. */
  async function send(sessionId: string, text: string, extra: Record<string, unknown> = {}) {
    seq += 1;
    const startedAt = performance.now();
    const res = await tutorPost(
      request('/api/tutor', 'POST', {
        sessionId,
        logicalTurnId: `lt_${name}_${seq}`,
        messages: [{ id: `usr_${name}_${seq}`, role: 'user', parts: [{ type: 'text', text }] }],
        ...extra,
      })
    );
    const chunks: Array<Record<string, unknown>> = [];
    let firstWordMs: number | null = null;
    let rest = '';
    const decoder = new TextDecoder();
    const reader = res.body?.getReader();
    for (;;) {
      const next = await reader?.read();
      if (!next || next.done) break;
      const lines = (rest + decoder.decode(next.value, { stream: true })).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: {')) continue;
        const chunk = JSON.parse(line.slice(6)) as Record<string, unknown>;
        chunks.push(chunk);
        if (firstWordMs === null && chunk.type === 'text-delta' && /\S/.test(String(chunk.delta))) {
          firstWordMs = Math.round(performance.now() - startedAt);
        }
      }
    }
    const read = chunks
      .filter((c) => c.type === 'text-delta')
      .map((c) => String(c.delta))
      .join('');
    return { status: res.status, chunks, text: read, firstWordMs };
  }

  return {
    send,
    async openLesson(lessonId: string): Promise<SessionStateResponse> {
      return json(
        await lessonSessionGet(request(`/api/lesson/session?lessonId=${lessonId}`, 'GET'))
      );
    },
    async progress(sessionId: string, action: string, extra: Record<string, unknown> = {}) {
      return json<Record<string, unknown>>(
        await progressPost(request('/api/lesson/progress', 'POST', { sessionId, action, ...extra }))
      );
    },
    async answerCheck(sessionId: string, surfaceId: string, args: Record<string, unknown>) {
      seq += 1;
      return json<{ result: Record<string, unknown> }>(
        await rpcPost(
          request('/api/a2ui/rpc', 'POST', {
            sessionId,
            surfaceId,
            submissionId: `sub_${name}_${seq}`,
            fn: 'checkConceptAnswer',
            args,
          })
        )
      );
    },
    /** Takes a test. `picks` maps a question position to an option id; the rest stay blank. */
    async takeTest(formId: string, picks: Record<number, string>): Promise<string> {
      const { attemptId } = await json<{ attemptId: string }>(
        await assessmentStartPost(
          request(`/api/assessments/${formId}/start`, 'POST', { action: 'start' }),
          { params: Promise.resolve({ formId }) }
        )
      );
      for (const [itemPosition, selectedOptionId] of Object.entries(picks)) {
        await json(
          await responsePut(
            request(`/api/attempts/${attemptId}/responses/${itemPosition}`, 'PUT', {
              selectedOptionId,
              flagged: false,
              sequenceRev: 1,
            }),
            { params: Promise.resolve({ attemptId, itemPosition }) }
          )
        );
      }
      await json(
        await attemptSubmitPost(request(`/api/attempts/${attemptId}/submit`, 'POST'), {
          params: Promise.resolve({ attemptId }),
        })
      );
      return attemptId;
    },
    async openDebrief(attemptId: string): Promise<DebriefSessionApiResponse> {
      return json(await debriefPost(request('/api/debrief', 'POST', { attemptId })));
    },
    async reloadDebrief(sessionId: string, focusItem?: number): Promise<DebriefSessionApiResponse> {
      const query = focusItem === undefined ? '' : `?focusItem=${focusItem}`;
      return json(
        await debriefSessionGet(request(`/api/debrief/${sessionId}${query}`, 'GET'), {
          params: Promise.resolve({ sessionId }),
        })
      );
    },
    async ask(
      sessionId: string,
      text: string,
      steps: ScriptedStep[] = [{ text: 'Let us think about the idea.' }],
      extra: Record<string, unknown> = {}
    ): Promise<TutorTurnResult> {
      const sent: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
      setLithosAdapter({
        apiKey: 'test-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async (_input, init) => {
          sent.push(JSON.parse(String(init?.body ?? '{}')));
          return stepResponse(steps[Math.min(sent.length, steps.length) - 1], sent.length);
        },
      });
      const { status, chunks, text: read } = await send(sessionId, text, extra);
      const messages = sent[0]?.messages ?? [];
      const asText = (content: unknown) =>
        typeof content === 'string'
          ? content
          : ((content ?? []) as Array<{ text?: string }>).map((p) => p.text ?? '').join('\n');
      return {
        status,
        chunks,
        text: read,
        context: asText(messages.findLast((m) => m.role === 'user')?.content),
        system: asText(messages.find((m) => m.role === 'system')?.content),
        sentToModel: JSON.stringify(sent),
      };
    },
  };
}

export type TutorLearner = ReturnType<typeof createTutorLearner>;
