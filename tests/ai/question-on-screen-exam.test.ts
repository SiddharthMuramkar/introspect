import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { publishRelease } from '@/lib/content/release-cli';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { UnregisteredEvalSetError, resolveActiveReleaseRowForExam } from '../../scripts/lib/exam-cli';
import { EXAM_TUTOR_TEST_ORIGIN, createExamTutorLearner } from '../../scripts/lib/exam-tutor-turns';
import { runCases } from '../../scripts/question-on-screen/run';
import { createIsolatedTestDatabase } from '../helpers/pg-test-db';

const CLI = [
  path.resolve('node_modules/tsx/dist/cli.mjs'),
  path.resolve('scripts/eval-question-on-screen.ts'),
];
const DEMO_F_DIR = path.resolve(process.cwd(), 'content/fixtures/demo-f');

function runCli(args: string[]) {
  return spawnSync(process.execPath, [...CLI, ...args], {
    encoding: 'utf8',
    env: { NODE_ENV: 'test', PATH: process.env.PATH },
  });
}

describe('scripts/eval-question-on-screen --exam support (#222)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('fails loudly with UnregisteredEvalSetError for non-ccar-f on CLI and runCases, and preserves ccar-f --list', async () => {
    for (const exam of ['ccdv-f', 'demo-f']) {
      const res = runCli(['--exam', exam, '--list']);
      expect(res.status).toBe(1);
      expect(res.stderr).toMatch(/No registered question-on-screen evaluation set for exam/i);
    }

    const unknown = runCli(['--exam', 'not-an-exam', '--list']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/unknown exam/i);

    const afList = runCli(['--exam', 'ccar-f', '--list']);
    expect(afList.status).toBe(0);
    const listed = JSON.parse(afList.stdout) as { quizTalks: unknown[]; tries: unknown[] };
    expect(listed.quizTalks.length).toBeGreaterThan(0);
    expect(listed.tries.length).toBeGreaterThan(0);

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'qos-exam-unreg-'));
    tempDirs.push(tmp);
    const unusedOut = path.join(tmp, 'should-not-exist');

    await expect(
      runCases(
        {
          exam: 'demo-f',
          out: unusedOut,
          namespace: 'demo-f-knowledge-test-v1',
          privateDir: 'unused',
        },
        createInMemoryPineconeAdapter([], { namespace: 'demo-f-knowledge-test-v1' })
      )
    ).rejects.toThrow(UnregisteredEvalSetError);

    // Did not create output dir or spin up DB.
    await expect(fs.stat(unusedOut)).rejects.toThrow();
  }, 60_000);

  it('runs createExamTutorLearner with exam=demo-f against a Shared Lesson without falling back to ccar-f', async () => {
    const db = await createIsolatedTestDatabase('qos_exam_learner');
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
      APP_ORIGIN: process.env.APP_ORIGIN,
    };
    try {
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;
      process.env.APP_ORIGIN = EXAM_TUTOR_TEST_ORIGIN;
      await runMigrations({ connectionString: db.connectionString });

      const releaseId = 'rel-qos-demof';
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
              id: 'platform/handling-stop-reasons#overview#000',
              score: 0.95,
              sectionKey: 'platform/handling-stop-reasons#overview',
              docSlug: 'platform/handling-stop-reasons',
              headingPath: 'Handling stop reasons',
              docTitle: 'Handling stop reasons',
              chunkText: 'Branch on stop_reason values including tool_use, end_turn, and max_tokens.',
              sourcePortal: 'platform',
              examDomains: ['demof-d3'],
              taskStatements: ['demof-ts-3'],
              productArea: 'anthropic-api',
              scopeStatus: 'in_scope',
              symbols: ['stop_reason', 'max_tokens'],
              citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
              docVersion: '1',
              chunkIndex: 0,
              chunkCount: 1,
            },
          ],
          { namespace }
        )
      );

      const learner = createExamTutorLearner('qos_demof_learner', { exam: 'demo-f' });
      const opened = await learner.openLesson('topic-1-1-lesson-1');
      await learner.progress(opened.sessionId, 'go_to_beat', { beatIndex: 1 });

      const turn = await learner.ask(
        opened.sessionId,
        'How should the library lending loop handle max_tokens?',
        [{ text: 'Check stop_reason for max_tokens and handle the truncated response safely.' }],
        { beatIndex: 1, beatId: opened.beats?.[1]?.beatId, lessonView: 'step' }
      );

      expect(turn.status).toBe(200);
      expect(turn.system).toContain('Demo – Foundations');
      expect(turn.system).not.toContain('Claude Certified Architect');
      // Shared Lesson sentence adaptation for demo-f is active in context.
      expect(turn.context).toContain('lending-service loops');
    } finally {
      resetAllTestAdapters();
      await closeDbPools();
      Object.assign(process.env, prevEnv);
      await db.drop();
    }
  }, 60_000);
});
