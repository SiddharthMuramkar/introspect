import { POST as rpcPost } from '../../src/app/api/a2ui/rpc/route';
import { POST as assessmentStartPost } from '../../src/app/api/assessments/[formId]/start/route';
import { PUT as responsePut } from '../../src/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '../../src/app/api/attempts/[attemptId]/submit/route';
import { GET as debriefSessionGet } from '../../src/app/api/debrief/[sessionId]/route';
import { POST as debriefPost } from '../../src/app/api/debrief/route';
import { POST as progressPost } from '../../src/app/api/lesson/progress/route';
import { GET as lessonSessionGet } from '../../src/app/api/lesson/session/route';
import { POST as tutorPost } from '../../src/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '../../src/lib/ai/lithosai';
import type { ExamCode } from '../../src/lib/content/exam-registry';
import type { SessionStateResponse } from '../../src/lib/contracts';
import type { DebriefSessionApiResponse } from '../../src/lib/debrief';
import {
  TEST_SESSION_COOKIE_NAME,
  mintTestSessionToken,
  setLithosAdapter,
} from '../../src/lib/testing/adapters';
import { parseExamOption } from './exam-cli';

export const EXAM_TUTOR_TEST_ORIGIN = 'http://127.0.0.1:3259';

/** One model step: its text, then its tool calls. */
export interface ExamScriptedStep {
  text?: string | string[];
  tool?: { name: string; args: Record<string, unknown> };
}

function sse(chunks: Array<Record<string, unknown>>): Response {
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

function stepResponse(step: ExamScriptedStep, index: number): Response {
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

export interface ExamTutorTurnResult {
  status: number;
  chunks: Array<Record<string, unknown>>;
  text: string;
  context: string;
  system: string;
  sentToModel: string;
}

export interface CreateExamTutorLearnerOptions {
  exam?: string;
}

/**
 * Exam-aware signed-in Learner calling the real Next.js route handlers.
 * Passes `?exam=<code>` on Lesson session GETs and `exam: <code>` on Lesson-scoped
 * mutations (`POST /api/tutor`, `POST /api/lesson/progress`, `POST /api/a2ui/rpc`)
 * so Shared Lessons never silently run under Architect Foundations.
 */
export function createExamTutorLearner(
  name: string,
  options: CreateExamTutorLearnerOptions = {}
) {
  const exam: ExamCode = parseExamOption(options.exam);
  const token = mintTestSessionToken({
    workosUserId: `wos_${name}`,
    email: `${name}@example.com`,
  });
  const headers = {
    Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
    Origin: EXAM_TUTOR_TEST_ORIGIN,
    'Content-Type': 'application/json',
  };
  const request = (reqPath: string, method: string, body?: unknown) =>
    new Request(`${EXAM_TUTOR_TEST_ORIGIN}${reqPath}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const json = async <T>(res: Response): Promise<T> => {
    if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  };
  const debriefSessionIds = new Set<string>();
  let seq = 0;

  /** Sends one message with whatever model is set up. */
  async function send(sessionId: string, text: string, extra: Record<string, unknown> = {}) {
    seq += 1;
    const startedAt = performance.now();
    const isDebrief = debriefSessionIds.has(sessionId);
    const body: Record<string, unknown> = {
      sessionId,
      logicalTurnId: `lt_${name}_${seq}`,
      messages: [{ id: `usr_${name}_${seq}`, role: 'user', parts: [{ type: 'text', text }] }],
      ...(!isDebrief && extra.exam === undefined ? { exam } : {}),
      ...extra,
    };
    const res = await tutorPost(request('/api/tutor', 'POST', body));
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
    exam,
    send,
    async openLesson(lessonId: string): Promise<SessionStateResponse> {
      const params = new URLSearchParams({ lessonId, exam });
      return json(await lessonSessionGet(request(`/api/lesson/session?${params.toString()}`, 'GET')));
    },
    async progress(sessionId: string, action: string, extra: Record<string, unknown> = {}) {
      return json<Record<string, unknown>>(
        await progressPost(
          request('/api/lesson/progress', 'POST', {
            sessionId,
            action,
            exam,
            ...extra,
          })
        )
      );
    },
    async answerCheck(sessionId: string, surfaceId: string, args: Record<string, unknown>) {
      seq += 1;
      const isDebrief = debriefSessionIds.has(sessionId);
      return json<{ result: Record<string, unknown> }>(
        await rpcPost(
          request('/api/a2ui/rpc', 'POST', {
            sessionId,
            surfaceId,
            submissionId: `sub_${name}_${seq}`,
            fn: 'checkConceptAnswer',
            args,
            ...(!isDebrief ? { exam } : {}),
          })
        )
      );
    },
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
      const data = await json<DebriefSessionApiResponse>(
        await debriefPost(request('/api/debrief', 'POST', { attemptId }))
      );
      const sess = data.session as { id?: string; sessionId?: string } | undefined;
      if (sess?.id) debriefSessionIds.add(sess.id);
      if (sess?.sessionId) debriefSessionIds.add(sess.sessionId);
      return data;
    },
    async reloadDebrief(sessionId: string, focusItem?: number): Promise<DebriefSessionApiResponse> {
      debriefSessionIds.add(sessionId);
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
      steps: ExamScriptedStep[] = [{ text: 'Let us think about the idea.' }],
      extra: Record<string, unknown> = {}
    ): Promise<ExamTutorTurnResult> {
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

export type ExamTutorLearner = ReturnType<typeof createExamTutorLearner>;
