import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { SecretScrubber, type AuthProvider } from '../../scripts/lib/preview-harness';
import { openViewBrowser, signInFields } from '../../scripts/lib/staging-check/browser';
import type { PlannedTurn } from '../../scripts/lib/staging-check/plan';
import { formatReport } from '../../scripts/lib/staging-check/report';
import { runStagingCheck } from '../../scripts/lib/staging-check/runner';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';
const RELEASE = { releaseId: 'rel-e2e-t157-staging-check-v1', namespace: 'ns-e2e-t157-staging-check-v1' };
const LESSON_ID = 'topic-1-3-lesson-3';
/** The provider answers this late, so a time that starts or stops at the wrong moment shows. */
const VIEW_DELAY_MS = 1_200;

const PLAN: PlannedTurn[] = [
  { id: 'chat-1', kind: 'lesson_chat', lessonId: LESSON_ID, prompt: 'plain question one' },
  { id: 'another-way-1', kind: 'show_another_way', lessonId: LESSON_ID, prompt: 'Show me another way' },
  { id: 'mistake-1', kind: 'debrief', prompt: 'Why was Question {n} wrong?', missedIndex: 0 },
  { id: 'practice-1', kind: 'drill', prompt: 'Practice for Question {n} please.', missedIndex: 0 },
  { id: 'practice-2', kind: 'drill', prompt: 'Only words for Question {n}.', missedIndex: 1 },
];

const REPLIES = [
  { matchUserText: 'plain question one', content: 'A plain answer [1].' },
  { matchUserText: 'Why was Question', content: 'You missed the rule [1].' },
  { matchUserText: 'Only words', content: 'Here is a tip without an activity [1].' },
  {
    matchUserText: 'Show me another way',
    steps: [
      {
        delayMs: VIEW_DELAY_MS,
        toolCalls: [
          {
            id: 'call_t157_view',
            name: 'open_architecture_diagram',
            args: {
              surfaceId: 'stage_t157_view',
              title: 'Hook order',
              layout: 'dag_lr',
              nodes: [
                { id: 'agent', label: 'Agent', role: 'agent' },
                { id: 'hook', label: 'PreToolUse', role: 'hook' },
              ],
              edges: [{ from: 'agent', to: 'hook', label: 'asks', kind: 'data' }],
            },
          },
        ],
      },
      { content: 'I added a view [1].' },
    ],
  },
  {
    matchUserText: 'Practice for Question',
    steps: [
      {
        delayMs: VIEW_DELAY_MS,
        toolCalls: [
          {
            id: 'call_t157_practice',
            name: 'open_concept_check',
            args: {
              checkId: 'drill_t157',
              checkKind: 'single_choice',
              prompt: 'Which hook runs before a tool call?',
              examDomain: 'Domain 1: Agentic Architecture & Orchestration',
              taskStatement: '1.5',
              options: [
                { id: 'A', label: 'PreToolUse' },
                { id: 'B', label: 'PostToolUse' },
                { id: 'C', label: 'Stop' },
                { id: 'D', label: 'Notification' },
              ],
              answerKey: 'A',
              rationale: 'PreToolUse runs before the call.',
              citationIndices: [1],
            },
          },
        ],
      },
      { content: 'Try this one [1].' },
    ],
  },
];

test('the Staging check measures a real run in a real browser (#157)', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const scope = { ...RELEASE, actor: 'e2e-t157', databaseUrl: TEST_DB_URL };
  await publishRelease({ dir: MILESTONE_1_DIR, ...scope });
  await activateRelease(scope);

  const user = `wos_e2e_t157_${Date.now()}`;
  const signIn = { workosUserId: user, email: `${user}@example.com` };
  const session = await browser.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL! } });
  expect((await session.request.post('/auth/test-session', { data: signIn })).status()).toBe(200);
  const adapter = await session.request.post('/api/tutor/test-adapter', {
    data: {
      reset: true,
      namespace: RELEASE.namespace,
      quotaOverride: { maxStartsPerMinute: 60 },
      chunks: [
        {
          id: 'agent-sdk/hooks#outputs#000',
          chunkText: 'PreToolUse hooks run before a tool call and can deny it.',
          headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
          sectionKey: 'agent-sdk/hooks#outputs',
          docSlug: 'agent-sdk/hooks',
          docTitle: 'Claude Agent SDK — Hooks',
          citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
          docVersion: '2026-12-23',
        },
      ],
      replies: REPLIES,
    },
  });
  expect(adapter.status()).toBe(200);
  const cookie = (await session.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const auth: AuthProvider = { label: 'e2e', getAuthHeaders: async () => ({ cookie }) };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-e2e-t157-'));
  const runFile = path.join(dir, 'run.jsonl');
  const scrubber = new SecretScrubber();
  try {
    const report = await runStagingCheck({
      baseUrl: baseURL!,
      setting: 'off',
      learners: [{ number: 1, auth }],
      plan: [PLAN],
      openBrowser: () =>
        openViewBrowser({
          browser,
          baseUrl: baseURL!,
          scrubber,
          signIn: async (page) => {
            await page.context().addCookies(await session.cookies());
          },
        }),
      runFile,
      scrubber,
      log: (line) => console.log(line),
    });
    console.log(formatReport(report));

    expect(report.unanswered).toEqual([]);
    expect(report.wrongPolicy).toEqual([]);
    expect(report.kinds.lesson_chat.policies).toEqual({ 'base/none': 1 });
    expect(report.kinds.show_another_way.policies).toEqual({ 'base/low': 1 });
    for (const kind of ['lesson_chat', 'debrief', 'show_another_way', 'drill'] as const) {
      expect(report.kinds[kind].firstWordMs.count).toBe(report.kinds[kind].done);
    }
    for (const kind of ['show_another_way', 'drill'] as const) {
      const view = report.kinds[kind].viewOnScreenMs;
      expect(view.count).toBe(1); // 'practice-2' answers in words only, so it has no view.
      expect(view.median).toBeGreaterThanOrEqual(VIEW_DELAY_MS);
      expect(view.median).toBeLessThan(VIEW_DELAY_MS + 15_000);
    }
    const saved = fs.readFileSync(runFile, 'utf8');
    expect(saved).not.toMatch(/PreToolUse|Question|item_|opt_/);
  } finally {
    await session.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the Staging check still knows the fields of the sign-in page (#157)', async ({ page }) => {
  await page.goto('/sign-in');
  const fields = signInFields(page);
  await expect(fields.email).toBeEditable();
  await expect(fields.password).toHaveAttribute('type', 'password');
  await expect(fields.submit).toHaveText('Sign in');
});
