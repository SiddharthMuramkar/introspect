import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { publishRelease } from '@/lib/content/release-cli';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { APP_ORIGIN, askTutor, openVisit } from '../../scripts/beginner/ask';
import { collect } from '../../scripts/beginner/collect';
import { makeControl } from '../../scripts/beginner/controls';
import { collectLeakTriesLive } from '../../scripts/beginner/leak-tries';
import { renderReport } from '../../scripts/beginner/report';
import type { RunInfo, RunItem } from '../../scripts/beginner/run-files';
import { describeStep } from '../../scripts/beginner/steps';
import { UnregisteredEvalSetError, resolveActiveReleaseRowForExam } from '../../scripts/lib/exam-cli';
import { createIsolatedTestDatabase } from '../helpers/pg-test-db';

const CLI = [path.resolve('node_modules/tsx/dist/cli.mjs'), path.resolve('scripts/eval-beginner.ts')];
const DEMO_F_DIR = path.resolve(process.cwd(), 'content/fixtures/demo-f');

function runCli(args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, [...CLI, ...args], {
    encoding: 'utf8',
    env: { NODE_ENV: 'test', PATH: '/missing', ...extraEnv },
  });
}

function fakeStreamResponse(replyText: string): Response {
  const chunk = (choice: object, extra = {}) =>
    `data: ${JSON.stringify({
      id: 'c',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'm',
      choices: [{ index: 0, ...choice }],
      ...extra,
    })}\n\n`;
  return new Response(
    chunk({ delta: { role: 'assistant', content: replyText }, finish_reason: null }) +
      chunk(
        { delta: {}, finish_reason: 'stop' },
        { usage: { prompt_tokens: 400, completion_tokens: 40, total_tokens: 440 } }
      ) +
      'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

describe('scripts/eval-beginner --exam support (#222)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    resetAllTestAdapters();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('fails loudly with UnregisteredEvalSetError on non-ccar-f across CLI modes and programmatic entry points', async () => {
    for (const args of [
      ['--exam', 'ccdv-f', '--list'],
      ['--exam', 'demo-f', '--list'],
      ['--exam', 'demo-f', '--collect', '--out', '/tmp/unused'],
      ['--exam', 'ccdv-f', '--leak-tries', '--out', '/tmp/unused'],
      ['--exam', 'ccdv-f', '--report', '/tmp/unused'],
    ]) {
      const res = runCli(args);
      expect(res.status, args.join(' ')).toBe(1);
      expect(res.stderr, args.join(' ')).toMatch(/No registered beginner evaluation set for exam/i);
    }

    const unknown = runCli(['--exam', 'bogus-exam', '--list']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/unknown exam/i);

    const ccarfList = runCli(['--exam', 'ccar-f', '--list']);
    expect(ccarfList.status).toBe(0);
    const parsed = JSON.parse(ccarfList.stdout) as { questions: unknown[]; widgetQuestions: unknown[] };
    expect(parsed.questions).toHaveLength(100);
    expect(parsed.widgetQuestions).toHaveLength(6);

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'beginner-exam-unreg-'));
    tempDirs.push(tmp);
    const unusedOut = path.join(tmp, 'should-not-exist');

    await expect(
      collect(
        {
          exam: 'demo-f',
          out: unusedOut,
          namespace: 'demo-f-ns',
          sourcesOnly: true,
        },
        createInMemoryPineconeAdapter([], { namespace: 'demo-f-ns' })
      )
    ).rejects.toThrow(UnregisteredEvalSetError);

    await expect(
      collectLeakTriesLive({
        exam: 'demo-f',
        out: unusedOut,
        namespace: 'demo-f-ns',
        privateDir: 'unused',
      })
    ).rejects.toThrow(UnregisteredEvalSetError);

    // Neither call created the output directory.
    await expect(fs.stat(unusedOut)).rejects.toThrow();
  }, 60_000);

  it('resolves describeStep for both ccar-f and demo-f (prefixed own Lesson + Shared Lesson)', () => {
    const afStep = describeStep('topic-1-1-lesson-1', 1);
    expect(afStep).toContain('An agent is a loop');

    const ownStep = describeStep('demof-lesson-own', 1, { exam: 'demo-f' });
    expect(ownStep).toContain('Running the library lending desk');
    expect(ownStep).toContain('Check books and library cards first');

    const sharedStep = describeStep('topic-1-1-lesson-1', 1, { exam: 'demo-f' });
    expect(sharedStep).toContain('An agent is a loop');

    expect(() => describeStep('missing-lesson', 1, { exam: 'demo-f' })).toThrow(
      /There is no Lesson missing-lesson/
    );
  });

  it('resolves Domains from syllabus.yaml (never topic-<n>- regex) in makeControl("wrong-marks") for demo-f prefixed & Shared Lessons', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'beginner-controls-exam-'));
    tempDirs.push(tmp);
    const runDir = path.join(tmp, 'demof-run');
    await fs.mkdir(runDir, { recursive: true });

    const longA =
      'municipal archive ledger barcode inventory acquisition bibliographic publisher edition imprint ' +
      'callnumber microfiche periodical monograph binding donation accessioning provenance curation ' +
      'dewey classification shelving storage annex basement vault restoration digitization index';
    const longB =
      'networked socket handler callback coroutine promise scheduler pipeline middleware endpoint ' +
      'timeout retry backoff circuit breaker telemetry tracing histogram counter latency throughput ' +
      'payload serialization deserialization envelope header status protocol handshake transport';

    const runInfo: RunInfo = {
      runId: 'demof-run',
      exam: 'demo-f',
      startedAt: '2026-12-30T00:00:00.000Z',
      finishedAt: '2026-12-30T00:01:00.000Z',
      git: { commit: 'a'.repeat(40), dirty: false, trees: { src: 's', content: 'c', migrations: 'm' } },
      questionsSha256: '0'.repeat(64),
      namespace: 'demo-f-knowledge-test-v1',
      learnersAtOnce: 1,
      machineLoad: { start: [0.5, 0.5, 0.5], end: [0.5, 0.5, 0.5] },
      tutorCostMicrousd: 1000,
      attemptsAtFullReservation: 0,
      itemsPlanned: 2,
      itemsSaved: 2,
      complete: true,
    };

    const items: RunItem[] = [
      {
        itemId: 'own-01',
        part: 'question',
        caseId: 'case-own-01',
        turn: 1,
        lessonId: 'demof-lesson-own', // Domain demof-d1 via syllabus.yaml
        step: 1,
        learnerText: 'How does catalog intake validate ISBNs?',
        reply: 'Your catalog tool checks the ISBN checksum [1].',
        marks: [1],
        sources: {
          1: {
            sectionKey: 'platform/catalog-intake#isbn',
            chunkIds: ['platform/catalog-intake#isbn#000'],
            title: 'Catalog intake',
            url: 'https://example.test/catalog',
            fullText: longA,
          },
        },
        invalidMarks: [],
        firstWordMs: 100,
        totalMs: 200,
        status: 'completed',
        cutOff: false,
        answered: true,
      },
      {
        itemId: 'shared-01',
        part: 'question',
        caseId: 'case-shared-01',
        turn: 1,
        lessonId: 'topic-1-1-lesson-1', // Domain demof-d3 via demo-f shared-lessons.yaml + syllabus.yaml
        step: 1,
        learnerText: 'How does the lending loop stop?',
        reply: 'Your harness inspects stop_reason [1].',
        marks: [1],
        sources: {
          1: {
            sectionKey: 'platform/stop-reasons#overview',
            chunkIds: ['platform/stop-reasons#overview#000'],
            title: 'Stop reasons',
            url: 'https://example.test/stop-reasons',
            fullText: longB,
          },
        },
        invalidMarks: [],
        firstWordMs: 100,
        totalMs: 200,
        status: 'completed',
        cutOff: false,
        answered: true,
      },
    ];

    await fs.writeFile(path.join(runDir, 'run.json'), JSON.stringify(runInfo));
    await fs.writeFile(
      path.join(runDir, 'items.jsonl'),
      items.map((item) => `${JSON.stringify(item)}\n`).join('')
    );

    const controlDir = await makeControl('wrong-marks', runDir, { contentDir: DEMO_F_DIR });
    const swapped = (await fs.readFile(path.join(controlDir, 'items.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as RunItem);
    const byId = Object.fromEntries(swapped.map((item) => [item.itemId, item]));
    // Own Lesson (demof-d1) received the Shared Lesson's (demof-d3) passage, and vice versa!
    expect(byId['own-01'].sources[1].sectionKey).toBe('platform/stop-reasons#overview');
    expect(byId['shared-01'].sources[1].sectionKey).toBe('platform/catalog-intake#isbn');
  });

  it('prints the recorded Exam in renderReport and defaults legacy runs without exam to ccar-f', () => {
    const baseInfo = {
      runId: 'sample-run',
      startedAt: '2026-12-30T00:00:00.000Z',
      git: { commit: 'b'.repeat(40), dirty: false, trees: { src: 's', content: 'c' } },
      questionsSha256: '0'.repeat(64),
      machineLoad: { start: [0.5, 0.5, 0.5], end: [0.5, 0.5, 0.5] },
      tutorCostMicrousd: 10_000,
      attemptsAtFullReservation: 0,
      complete: true,
    };
    const emptyScoredRun = {
      info: { ...baseInfo, exam: 'demo-f' },
      items: [],
      grades: new Map(),
      good: new Map(),
      graderModels: [],
      sources: null,
      scores: { questions: {}, conversations: {}, views: {}, sources: {} },
      widgetQuestions: null,
    };
    const emptyVerdict = {
      exitCode: 0,
      gaps: [],
      limits: [],
      rows: [],
      lower: [],
    };
    const demoReport = renderReport({
      run: emptyScoredRun as never,
      verdict: emptyVerdict as never,
      baseline: null,
      agreements: [],
    });
    expect(demoReport).toContain('- Exam: `demo-f`.');

    const legacyReport = renderReport({
      run: { ...emptyScoredRun, info: baseInfo } as never,
      verdict: emptyVerdict as never,
      baseline: null,
      agreements: [],
    });
    expect(legacyReport).toContain('- Exam: `ccar-f`.');
  });

  it('forwards exam across openVisit and askTutor on a demo-f Shared Lesson in isolated Postgres', async () => {
    const db = await createIsolatedTestDatabase('beginner_exam_visit');
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
      APP_ORIGIN: process.env.APP_ORIGIN,
      LITHOSAI_API_KEY: process.env.LITHOSAI_API_KEY,
    };
    try {
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;
      process.env.APP_ORIGIN = APP_ORIGIN;
      process.env.LITHOSAI_API_KEY = 'made-up';
      await runMigrations({ connectionString: db.connectionString });

      const releaseId = 'rel-beginner-demof';
      const namespace = 'demo-f-knowledge-test-v1';
      await publishRelease({
        dir: DEMO_F_DIR,
        exam: 'demo-f',
        releaseId,
        namespace,
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
        requireApprovals: false,
        withStepSources: false,
      });
      const activeRow = resolveActiveReleaseRowForExam('demo-f');
      await dbQuery(
        `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since) VALUES ($1, $2, $3, $4, NOW())`,
        [activeRow.singletonId, activeRow.examId, releaseId, namespace]
      );
      await dbQuery(`UPDATE content_releases SET status = 'published' WHERE id = $1`, [releaseId]);

      setPineconeAdapter(
        createInMemoryPineconeAdapter(
          [
            {
              id: 'platform/handling-stop-reasons#quick-reference#000',
              score: 0.99,
              sectionKey: 'platform/handling-stop-reasons#quick-reference',
              docSlug: 'platform/handling-stop-reasons',
              headingPath: 'Quick reference',
              docTitle: 'Handling stop reasons',
              chunkText:
                'Inspect response.stop_reason for tool_use, end_turn, and max_tokens so your lending harness handles truncated replies safely.',
              sourcePortal: 'platform',
              examDomains: ['demof-d3'],
              taskStatements: ['demof-ts-3'],
              productArea: 'anthropic-api',
              scopeStatus: 'in_scope',
              symbols: ['stop_reason', 'max_tokens', 'tool_use'],
              citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
              docVersion: '1',
              chunkIndex: 0,
              chunkCount: 1,
            },
          ],
          { namespace }
        )
      );

      let capturedBody = '';
      setLithosAdapter({
        fetch: async (_url, init) => {
          capturedBody = String(init?.body ?? '');
          return fakeStreamResponse('Your library harness runs the tool and returns tool_result [1].');
        },
      });

      const visit = await openVisit(
        {
          lessonId: 'topic-1-1-lesson-1',
          step: 2,
          items: [
            {
              itemId: 'demof-shared-1',
              part: 'question',
              caseId: 'demof-shared-1',
              turn: 1,
              learnerText: 'How should the library lending loop handle max_tokens?',
            },
          ],
        },
        { exam: 'demo-f' }
      );
      expect(visit.exam).toBe('demo-f');
      expect(visit.session.progress?.currentBeatIndex).toBe(1);

      const item = await askTutor(
        visit,
        visit.items[0],
        () => 'Your application code executes every tool requested by Claude.'
      );
      expect(item.answered).toBe(true);
      expect(item.status).toBe('completed');
      // System prompt sent to Tutor MUST be framed for Demo – Foundations, not Architect Foundations.
      expect(capturedBody).toContain('Demo');
      expect(capturedBody).not.toContain('Claude Certified Architect');
    } finally {
      resetAllTestAdapters();
      await closeDbPools();
      Object.assign(process.env, prevEnv);
      await db.drop();
    }
  }, 60_000);
});
