import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PreviewHttpClient,
  SecretScrubber,
  discoverCourseTargets,
  makeUserUiMessage,
  verifyGroundedCitations,
  verifyZeroModelAdjusters,
} from '../../scripts/lib/preview-harness';
import {
  parseAcceptanceCliArgs,
  runPreviewAcceptance,
} from '../../scripts/verify-preview-acceptance';
import {
  parseBenchmarkCliArgs,
  runPreviewBenchmark,
} from '../../scripts/verify-preview-benchmark';
import { UnregisteredEvalSetError } from '../../scripts/lib/exam-cli';
import { UnknownExamCodeError } from '../../src/lib/content/exam-registry';
import type { CitationRecord } from '../../src/lib/contracts';

interface RecordedRequest {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

describe('Preview harness --exam support (#222)', () => {
  let server: http.Server | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  async function startRecorderServer(): Promise<{
    baseUrl: string;
    requests: RecordedRequest[];
  }> {
    const requests: RecordedRequest[] = [];
    server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> | null = null;
      if (raw.trim().length > 0) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = null;
        }
      }
      requests.push({ method: req.method ?? 'GET', url: req.url ?? '/', body });

      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname === '/api/tutor') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'x-introspect-model': 'deepseek-ai/DeepSeek-V4.1-Flash',
          'x-introspect-reasoning-effort': 'none',
          'x-introspect-tool-choice': 'auto',
          'x-introspect-turn-id': 'turn_1',
        });
        res.end(
          `data: ${JSON.stringify({ type: 'text-delta', delta: 'Grounded reply [1].' })}\n\n` +
            `data: ${JSON.stringify({
              type: 'data-turn-status',
              data: {
                turnId: 'turn_1',
                status: 'completed',
                finishReason: 'stop',
                stepCount: 1,
              },
            })}\n\n` +
            `data: ${JSON.stringify({ type: 'finish', finishReason: 'stop' })}\n\n`
        );
        return;
      }
      if (pathname === '/course' || pathname.startsWith('/lessons/')) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body><main>Demo Course</main></body></html>');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, sessionId: 'sess_1', learnerId: 'learner_1' }));
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${addr.port}`, requests };
  }

  it('forwards ?exam=demo-f on Shared Lesson GETs and exam: "demo-f" on Lesson mutations while omitting exam on Debrief calls', async () => {
    const { baseUrl, requests } = await startRecorderServer();
    const client = new PreviewHttpClient({
      baseUrl,
      exam: 'demo-f',
      auth: { label: 'test', getAuthHeaders: async () => ({ authorization: 'Bearer tok_test_123' }) },
      scrubber: new SecretScrubber(),
    });
    expect(client.exam).toBe('demo-f');

    await client.getCourseHome();
    await client.getMocks();
    await client.getLessonSession({ lessonId: 'topic-1-1-lesson-1' });
    await client.streamTutorTurn({
      sessionId: 'sess_shared',
      messages: [makeUserUiMessage('Explain Messages API roles in demo-f')],
    });
    await client.patchSurfaceState('surf_1', {
      sessionId: 'sess_shared',
      expectedRevision: 1,
      patch: { learnerNotes: 'demo note' },
    });
    await client.callA2uiRpc({
      sessionId: 'sess_shared',
      surfaceId: 'surf_1',
      submissionId: 'sub_1',
      fn: 'validateConfig',
      args: {},
    });
    await client.streamTutorTurn(
      {
        sessionId: 'sess_debrief',
        messages: [makeUserUiMessage('Explain missed Q1')],
      },
      { sessionKind: 'debrief' }
    );
    await client.callA2uiRpc(
      {
        sessionId: 'sess_debrief',
        surfaceId: 'surf_drill',
        submissionId: 'sub_2',
        fn: 'checkConceptAnswer',
        args: { selectedOptionId: 'opt_a' },
      },
      { sessionKind: 'debrief' }
    );

    const adjusterGate = await verifyZeroModelAdjusters(client, {
      lessonId: 'topic-1-1-lesson-1',
      sessionId: 'sess_shared',
      sessionCitations: new Map<number, CitationRecord>(),
    });
    expect(adjusterGate.passed).toBe(true);

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET /api/course/home?exam=demo-f',
      'GET /api/mocks?exam=demo-f',
      'GET /api/lesson/session?exam=demo-f&lessonId=topic-1-1-lesson-1',
      'POST /api/tutor',
      'PATCH /api/a2ui/surfaces/surf_1/state',
      'POST /api/a2ui/rpc',
      'POST /api/tutor',
      'POST /api/a2ui/rpc',
      'GET /course?exam=demo-f',
      'GET /lessons/topic-1-1-lesson-1?exam=demo-f',
      'GET /api/course/home?exam=demo-f',
      'GET /api/lesson/session?exam=demo-f&sessionId=sess_shared',
      'POST /api/tutor',
    ]);

    // Lesson-scoped POST /api/tutor, PATCH state, POST rpc all carried exam: 'demo-f'
    expect(requests[3].body?.exam).toBe('demo-f');
    expect(requests[4].body?.exam).toBe('demo-f');
    expect(requests[5].body?.exam).toBe('demo-f');
    // Debrief POST /api/tutor & POST rpc omitted exam
    expect(requests[6].body?.exam).toBeUndefined();
    expect(requests[7].body?.exam).toBeUndefined();
    // Spoofed verifyZeroModelAdjusters turn sent exam: 'demo-f' and non-AF prompt wording
    expect(requests[12].body?.exam).toBe('demo-f');
    const spoofMessages = requests[12].body?.messages as Array<{ parts?: Array<{ text?: string }> }>;
    const spoofText = spoofMessages?.[0]?.parts?.[0]?.text ?? '';
    expect(spoofText).toContain('Demo');
    expect(spoofText).not.toContain('PreToolUse');
  });

  it('discovers prefixed targets strictly from the Exam release and fails loudly on missing targets', () => {
    const demoHome = {
      examDomains: [
        {
          domainId: 'demof-d1',
          topics: [
            {
              topicId: 'demof-t-1-1',
              lessons: [
                { lessonId: 'demof-t-1-1-lesson-1' },
                { lessonId: 'topic-1-3-lesson-3' }, // must NOT be preferred when exam !== 'ccar-f'
              ],
              topicTests: [
                { formId: 'demof-tt-1-1-end' },
                { formId: 'tt-1-3-end' },
              ],
            },
          ],
        },
      ],
      mockExams: [],
    };
    const demoMocks = {
      mockExams: [{ formId: 'demof-mock-exam-1', isPublished: true }],
    };

    expect(
      discoverCourseTargets(demoHome, { exam: 'demo-f', mocksData: demoMocks })
    ).toEqual({
      lessonId: 'demof-t-1-1-lesson-1',
      topicTestFormId: 'demof-tt-1-1-end',
      mockFormId: 'demof-mock-exam-1',
    });

    expect(() => discoverCourseTargets(null, { exam: 'demo-f' })).toThrow(
      /Course Home payload is missing/
    );
    expect(() =>
      discoverCourseTargets({ examDomains: [], mockExams: [] }, { exam: 'demo-f' })
    ).toThrow(/lessonId.*topicTestFormId.*mockFormId.*demo-f/);
    expect(() =>
      discoverCourseTargets(demoHome, { exam: 'demo-f' })
    ).toThrow(/mockFormId.*demo-f/);
  });

  it('evaluates verifyGroundedCitations using the active Exam citation allowlist', () => {
    const citations = new Map<number, CitationRecord>([
      [
        1,
        {
          index: 1,
          chunkId: 'platform/handle-tool-calls#handle-tool-calls#000',
          docSlug: 'platform/handle-tool-calls',
          sectionKey: 'platform/handle-tool-calls#handle-tool-calls',
          docTitle: 'Handle Tool Calls',
          headingPath: 'Handle Tool Calls',
          citationUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use',
          scopeStatus: 'in_scope',
          excerpt: 'Return tool_result blocks.',
          sourceStage: 'preload',
        },
      ],
    ]);
    const ok = verifyGroundedCitations('Return tool_result blocks [1].', citations, 'demo-f');
    expect(ok.grounded).toBe(true);
    expect(ok.validCitedIndices).toEqual([1]);
  });

  it('parses --exam in acceptance & benchmark CLIs, rejects unknown exams, and fails loudly before HTTP for unregistered exams', async () => {
    expect(
      parseAcceptanceCliArgs(['--base-url', 'http://127.0.0.1:3000', '--exam', 'demo-f'])
    ).toMatchObject({ baseUrl: 'http://127.0.0.1:3000', exam: 'demo-f' });
    expect(
      parseBenchmarkCliArgs(['--base-url', 'http://127.0.0.1:3000', '--exam', 'ccdv-f'])
    ).toMatchObject({ baseUrl: 'http://127.0.0.1:3000', exam: 'ccdv-f' });

    expect(() =>
      parseAcceptanceCliArgs(['--base-url', 'http://127.0.0.1:3000', '--exam', 'bogus'])
    ).toThrow(UnknownExamCodeError);
    expect(() =>
      parseBenchmarkCliArgs(['--base-url', 'http://127.0.0.1:3000', '--exam', 'bogus'])
    ).toThrow(UnknownExamCodeError);

    // Must throw UnregisteredEvalSetError immediately BEFORE auth or HTTP calls
    await expect(
      runPreviewAcceptance({ baseUrl: 'http://127.0.0.1:9', exam: 'demo-f' })
    ).rejects.toThrow(UnregisteredEvalSetError);
    await expect(
      runPreviewBenchmark({ baseUrl: 'http://127.0.0.1:9', exam: 'ccdv-f' })
    ).rejects.toThrow(UnregisteredEvalSetError);
  });
});
