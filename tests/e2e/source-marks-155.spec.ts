import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { markKey } from '@/lib/lesson/source-words';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';
const RELEASE_ID = 'rel-e2e-t155-marks';
const NAMESPACE = 'ns-e2e-t155-marks';

const PAGE_START =
  'Hooks are functions that run at fixed points of a session. This section lists every field a hook can return, and each field works for the events named next to it.';
const DENY =
  'Set permissionDecision to "deny" and the tool call is cancelled before it runs. Claude gets the reason as an error message.';
const REPLACE =
  'After the tool ran, updatedToolOutput replaces the output that Claude reads. The original output stays in your own logs.';
const FILLER = 'Fields that a hook leaves out keep their usual value. '.repeat(6).trim();
const PASSAGE = `${PAGE_START} ${FILLER} ${DENY} ${FILLER} ${REPLACE}`;

const FIRST_PARAGRAPH = 'A hook can cancel the tool call before it runs, with `permissionDecision` set to deny ';
const REPLY = `${FIRST_PARAGRAPH}[1].\n\nAfter the tool ran, \`updatedToolOutput\` replaces the output that Claude reads [1].`;
const MARKS = [
  { mark: markKey(FIRST_PARAGRAPH), excerpt: DENY },
  { mark: markKey(REPLY.slice(0, REPLY.lastIndexOf('['))), excerpt: REPLACE },
];

async function openedText(page: Page, nth: number): Promise<string> {
  const pill = page
    .getByTestId('message-assistant')
    .last()
    .locator('button.citation-pill[data-citation-index="1"]')
    .nth(nth);
  await pill.click();
  const excerpt = page.locator('#source-card').getByTestId('source-card-excerpt');
  await expect(excerpt).toBeVisible();
  return (await excerpt.textContent())!.trim();
}

test.describe('Source marks open at the fact (#155)', () => {
  test.beforeAll(async () => {
    const release = {
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 'e2e-t155',
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice' as const,
    };
    await publishRelease({
      dir: path.resolve(process.cwd(), 'content/fixtures/milestone-1'),
      requireApprovals: true,
      ...release,
    });
    await activateRelease(release);
  });

  for (const viewport of [
    { width: 1512, height: 850 },
    { width: 1728, height: 990 },
  ]) {
    test(`two marks with one number open at their own facts at ${viewport.width}x${viewport.height}`, async ({
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name.includes('mobile'), 'Laptop sizes');
      await page.setViewportSize(viewport);
      const learner = `wos_t155_${viewport.width}_${Date.now()}`;
      await page.goto('/');
      const statuses = await page.evaluate(
        async ({ uid, namespace, text, reply }) => {
          const post = (url: string, body: unknown) =>
            fetch(url, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }).then((res) => res.status);
          return [
            await post('/auth/test-session', { workosUserId: uid, email: `${uid}@example.com` }),
            await post('/api/tutor/test-adapter', {
              reset: true,
              namespace,
              chunks: [
                {
                  id: 'agent-sdk/hooks#outputs#000',
                  chunkText: text,
                  headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
                  sectionKey: 'agent-sdk/hooks#outputs',
                  docSlug: 'agent-sdk/hooks',
                  docTitle: 'Claude Agent SDK — Hooks',
                  citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
                  docVersion: '2026-12-23',
                },
              ],
              replies: [{ matchUserText: 'What can a hook do?', content: reply, finishReason: 'stop' }],
            }),
          ];
        },
        { uid: learner, namespace: NAMESPACE, text: PASSAGE, reply: REPLY }
      );
      expect(statuses).toEqual([200, 200]);

      await page.goto('/lessons/topic-1-3-lesson-3');
      await page.locator('#lesson-tutor-composer').fill('What can a hook do?');
      await page.getByTestId('tutor-send-button').click();
      await expect(
        page.getByTestId('message-assistant').last().locator('button.citation-pill')
      ).toHaveCount(2);
      await expect(page.getByTestId('tutor-send-button')).toBeVisible();

      // The page shows what is saved for each mark. The Tutor route saves it when it knows the full passage.
      const pool = new Pool({ connectionString: TEST_DB_URL });
      try {
        for (const { mark, excerpt } of MARKS) {
          await pool.query(
            `INSERT INTO citation_mark_excerpts (session_id, citation_index, mark, excerpt)
             SELECT s.id, 1, $2, $3
               FROM tutor_sessions s JOIN learners l ON l.id = s.learner_id
              WHERE l.workos_user_id = $1
             ON CONFLICT DO NOTHING`,
            [learner, mark, excerpt]
          );
        }
      } finally {
        await pool.end();
      }
      await page.reload();
      await expect(
        page.getByTestId('message-assistant').last().locator('button.citation-pill')
      ).toHaveCount(2);

      expect(await openedText(page, 0)).toMatch(/^Set permissionDecision to "deny"/);
      await page.screenshot({ path: testInfo.outputPath(`first-mark-${viewport.width}.png`) });
      await page.keyboard.press('Escape');
      expect(await openedText(page, 1)).toMatch(/^After the tool ran, updatedToolOutput/);
      await page.screenshot({ path: testInfo.outputPath(`second-mark-${viewport.width}.png`) });
      await page.keyboard.press('Escape');

      // Opened from anywhere else, the card shows its usual text.
      await page.locator('[data-testid="lesson-source-link"][data-citation-index="1"]').first().click();
      await expect(page.locator('#source-card').getByTestId('source-card-excerpt')).toHaveText(
        /^Hooks are functions/
      );
    });
  }
});
