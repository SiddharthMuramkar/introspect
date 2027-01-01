import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { CheckedFactSchema, type CheckedFactDocument } from '@/lib/content/schemas';
import {
  resolveCourseSweepPaths,
  resolveSweepCourses,
} from '../helpers/course-registry';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const FIXTURE = path.resolve('content/fixtures/milestone-1');
const LESSON_ID = 'topic-1-3-lesson-3';

const facts: CheckedFactDocument[] = [
  {
    id: 'exit_one_does_not_block',
    wrong_belief: 'Exit code 1 stops the refund.',
    fact: 'Exit code 1 lets the refund go ahead; only exit code 2 blocks it.',
    sources: ['claude-code/hooks#exit-code-output'],
    steps: ['beat_1'],
  },
  {
    id: 'api_keeps_nothing',
    wrong_belief: 'The API remembers the chat.',
    fact: 'The Messages API keeps nothing between requests.',
    sources: [],
    official_url: 'https://platform.claude.com/docs/en/build-with-claude/working-with-messages',
    steps: ['beat_1'],
  },
];

describe('the checked facts of a Lesson in the Tutor', () => {
  let db: IsolatedTestDatabase;
  let factsDir: string;
  const saved = ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'APP_ORIGIN'].map(
    (name) => [name, process.env[name]] as const
  );

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('lesson_facts');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });
    await release('without-facts', FIXTURE);

    factsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-lesson-facts-'));
    await fs.cp(FIXTURE, factsDir, { recursive: true });
    await edit('release-manifest.yaml', (manifest) => {
      manifest.version_label = 'with-facts';
    });
    await edit(`lessons/${LESSON_ID}.yaml`, (lesson) => {
      const [step] = lesson.teaching_beats as Array<{ beat_id: string }>;
      lesson.checked_facts = facts.map((fact) => ({ ...fact, steps: [step.beat_id] }));
    });
    const { lessons } = await loadContentRelease({ dir: factsDir, requireApprovals: false });
    await edit('approvals.yaml', (ledger) => {
      for (const approval of ledger.approvals as Array<Record<string, unknown>>) {
        if (approval.target_id !== LESSON_ID) continue;
        approval.content_sha256 = computeLessonBundleSha256(
          lessons[0].lesson as Record<string, unknown>,
          lessons[0].assets.map((a) => a.asset)
        );
      }
    });
    await release('with-facts', factsDir);
  });

  afterEach(() => resetAllTestAdapters());

  afterAll(async () => {
    await closeDbPools();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await fs.rm(factsDir, { recursive: true, force: true });
    await db.drop();
  });

  async function edit(file: string, change: (doc: Record<string, unknown>) => void) {
    const target = path.join(factsDir, file);
    const doc = parseYaml(await fs.readFile(target, 'utf8')) as Record<string, unknown>;
    change(doc);
    await fs.writeFile(target, stringifyYaml(doc), 'utf8');
  }

  async function release(id: string, dir: string) {
    const pair = { releaseId: id, namespace: `ns-${id}`, databaseUrl: db.connectionString };
    await publishRelease({ ...pair, dir });
  }

  const activate = (id: string) =>
    activateRelease({ releaseId: id, namespace: `ns-${id}`, databaseUrl: db.connectionString });

  function learner(name: string) {
    const headers = {
      Origin: APP_ORIGIN,
      Cookie: `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({ workosUserId: `wos_facts_${name}` })}`,
    };
    return {
      async open() {
        const res = await sessionGet(
          new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${LESSON_ID}`, { headers })
        );
        expect(res.status).toBe(200);
        return (await res.json()) as {
          sessionId: string;
          learnerId: string;
          pinnedContentReleaseId: string;
        };
      },
      /** Sends one message. Returns what the model was told and what the browser received. */
      async ask(sessionId: string) {
        let system = '';
        setPineconeAdapter(createInMemoryPineconeAdapter([]));
        setLithosAdapter({
          apiKey: 'test-lithos-key',
          baseUrl: 'https://lithosai.test/v1',
          fetch: async (_url, init) => {
            const body = JSON.parse(String(init?.body)) as {
              messages: Array<{ role: string; content: string }>;
            };
            system = body.messages.find((m) => m.role === 'system')?.content ?? '';
            return textReply('No, the refund still goes ahead.');
          },
        });
        const res = await tutorPost(
          new Request(`${APP_ORIGIN}/api/tutor`, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId,
              logicalTurnId: `lt_${sessionId}`,
              messages: [
                { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'exit 1 stop it too?' }] },
              ],
            }),
          })
        );
        expect(res.status).toBe(200);
        const stream = await res.text();
        expect(stream).toContain('"status":"completed"');
        return { system, stream };
      },
    };
  }

  it('leaves the Tutor as it was when the active release has no facts', async () => {
    await activate('without-facts');
    const maya = learner('none');
    const { system } = await maya.ask((await maya.open()).sessionId);
    expect(system).toContain('## How to Reply');
    expect(system).not.toContain('Checked Facts');
  });

  it('gives the Tutor the facts of the active release, and never the browser', async () => {
    await activate('with-facts');
    const maya = learner('active');
    const session = await maya.open();
    const { system, stream } = await maya.ask(session.sessionId);
    for (const { wrong_belief, fact } of facts) {
      expect(system).toContain(wrong_belief);
      expect(system).toContain(fact);
    }
    for (const sent of [JSON.stringify(session), JSON.stringify(await maya.open()), stream]) {
      expect(sent).not.toContain('checked_facts');
      for (const { wrong_belief, fact } of facts) {
        expect(sent).not.toContain(wrong_belief);
        expect(sent).not.toContain(fact);
      }
    }
  });

  it('gives a finished Lesson the facts of the active release, although it stays on its own', async () => {
    await activate('without-facts');
    const maya = learner('finished');
    const { sessionId, learnerId } = await maya.open();
    await dbQuery(
      `UPDATE lesson_progress SET status = 'completed', completed_at = now()
        WHERE learner_id = $1 AND lesson_id = $2`,
      [learnerId, LESSON_ID]
    );
    await activate('with-facts');

    const { system } = await maya.ask(sessionId);
    expect(system).toContain(facts[0].fact);
    expect((await maya.open()).pinnedContentReleaseId).toBe('without-facts');
  });
  it('verifies authored checked_facts across all registered courses parse cleanly and point to real Lesson Steps (#210)', async () => {
    const courses = resolveSweepCourses();
    expect(courses.length).toBeGreaterThan(0);

    for (const course of courses) {
      const paths = resolveCourseSweepPaths(course);
      const loaded = await loadContentRelease({
        dir: paths.contentDir,
        publicOnly: true,
        requireApprovals: false,
      });
      expect(loaded.lessons, `${course.examCode} lesson count`).toHaveLength(
        course.expectedLessonCount + course.expectedSharedLessonCount
      );

      for (const { lesson } of loaded.lessons) {
        const authoredFacts = lesson.checked_facts ?? [];
        if (course.examCode === 'demo-f') {
          expect(authoredFacts, `${course.examCode}:${lesson.lesson_id}`).toHaveLength(3);
        }
        const beatIds = new Set(lesson.teaching_beats.map((b) => b.beat_id));
        const seenFactIds = new Set<string>();
        for (const entry of authoredFacts) {
          expect(
            CheckedFactSchema.safeParse(entry).success,
            `${course.examCode}:${lesson.lesson_id}:${entry.id}`
          ).toBe(true);
          expect(seenFactIds.has(entry.id)).toBe(false);
          seenFactIds.add(entry.id);
          for (const stepId of entry.steps) {
            expect(
              beatIds.has(stepId),
              `${course.examCode}:${lesson.lesson_id}:${entry.id} -> ${stepId}`
            ).toBe(true);
          }
        }
      }
    }
  });
});

function textReply(content: string): Response {
  const chunk = (delta: object, finish_reason: string | null) => ({
    id: 'chatcmpl_1',
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
    choices: [{ index: 0, delta, finish_reason }],
  });
  const chunks = [
    chunk({ role: 'assistant', content }, null),
    {
      ...chunk({}, 'stop'),
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  );
}
