import { expect, test, type Page } from '@playwright/test';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
} from '../mocks/mock-fixture';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';
const NAMESPACE = 'ns-e2e-t159-card-v1';

async function post(page: Page, path: string, data: Record<string, unknown>): Promise<void> {
  const res = await page.request.post(path, {
    headers: { origin: new URL(page.url()).origin },
    data,
  });
  expect(res.ok()).toBe(true);
}

test.describe('Ticket #159 — the card in Go over your mistakes', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Desktop verification covers laptop sizes');
  });

  test('card and reply agree, half-typed text stays, and the source row holds what is cited', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const releaseId = `rel-e2e-t159-card-${Date.now()}`;
    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId,
      namespace: NAMESPACE,
      activate: true,
    });
    const answerKeys = await loadReleaseAnswerKeys(TEST_DB_URL, releaseId);
    await page.setViewportSize({ width: 1512, height: 850 });
    await page.goto('/sign-in');
    const learner = `wos_t159_card_${Date.now()}`;
    await post(page, '/auth/test-session', {
      workosUserId: learner,
      email: `${learner}@example.com`,
    });
    await post(page, '/api/tutor/test-adapter', {
      reset: true,
      namespace: NAMESPACE,
      quotaOverride: { maxStartsPerMinute: 60, maxLogicalTurnsPer24h: 100 },
      chunks: [
        {
          id: 'agent-sdk/hooks#order#000',
          chunkText: 'PreToolUse hooks run before a tool call and PostToolUse hooks run after it.',
          headingPath: 'Hooks > Order of hooks {#order-of-hooks}',
          sectionKey: 'agent-sdk/hooks#order',
          docSlug: 'agent-sdk/hooks',
          docTitle: 'Claude Agent SDK — Hooks',
          citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks',
        },
      ],
      replies: [
        { matchUserText: 'tell me about question 9', content: 'Question 9 was left blank.' },
        {
          matchUserText: 'and question 7',
          content: 'In question 7 the order matters for hooks around a tool call [1].',
          delayMs: 1_500,
        },
        { matchUserText: 'what is a hook', content: 'A hook is code that runs at a fixed point.' },
        { matchUserText: 'the next one please', content: "Let's look at question 8. What did you miss?" },
      ],
    });

    // Every question is blank, except question 3 (which gets a guaranteed wrong pick so it stays in the missed-question chips).
    await page.goto('/mocks/mock-exam-1');
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
    const q3WrongLetter = await page.evaluate(
      async ({ id, keys }) => {
        const res = await fetch(`/api/attempts/${id}`, {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!res.ok) throw new Error(`attempt fetch failed: ${res.status}`);
        const detail = (await res.json()) as {
          items: Array<{
            itemPosition: number;
            itemId: string;
            options: Array<{ displayLetter: 'A' | 'B' | 'C' | 'D'; optionId: string }>;
          }>;
        };
        const q3 = detail.items.find((item) => item.itemPosition === 2);
        if (!q3) throw new Error('missing itemPosition 2');
        const correctOptionId = keys[q3.itemId];
        const wrong = q3.options.find((opt) => opt.optionId !== correctOptionId);
        if (!wrong) throw new Error('missing wrong option for itemPosition 2');
        return wrong.displayLetter;
      },
      {
        id: attemptId,
        keys: Object.fromEntries(
          [...answerKeys.entries()].map(([itemId, meta]) => [itemId, meta.correctOptionId])
        ),
      }
    );
    await page.getByTestId('nav-item-2').click();
    await page.getByTestId(`option-${q3WrongLetter}`).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/results$/, { timeout: 15_000 });
    await page.goto(`/attempts/${attemptId}/debrief`);
    await expect(page.getByTestId('debrief-summary-widget')).toBeVisible({ timeout: 20_000 });

    const card = page.getByTestId('debrief-focused-item-card');
    const picks = page.getByTestId('debrief-focused-item-picks');
    const composer = page.locator('#debrief-tutor-composer');
    const sources = page.getByTestId('debrief-citations-bar');
    const replies = page.getByTestId('message-assistant');
    const ask = async (text: string) => {
      await composer.fill(text);
      await page.getByTestId('tutor-send-button').click();
    };

    // Without a card, none opens by itself, and nothing is cited yet.
    await ask('tell me about question 9');
    await expect(replies.last()).toContainText('left blank', { timeout: 15_000 });
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0);
    await expect(card).toHaveCount(0);
    await expect(sources).toHaveCount(0);

    // The card says what both options say.
    await page.getByTestId('debrief-chip-item-2').click();
    await expect(card).toContainText('Question 3');
    await expect(picks).toHaveText(
      new RegExp(`Your pick: ${q3WrongLetter}\\. \\S[^]*Correct: [A-D]\\. \\S`)
    );

    // The Learner names question 7 and keeps typing while the reply comes.
    await ask('and question 7');
    await composer.fill('my half-typed next');
    await expect(card).toContainText('Question 7', { timeout: 15_000 });
    await expect(replies.last()).toContainText('the order matters');
    await expect(composer).toHaveValue('my half-typed next');
    await expect(picks).toHaveText(/^Your pick: Blank\s*Correct: [A-D]\. \S/);
    await expect(sources.getByRole('button')).toHaveText(['1']);
    const label = await sources.getByRole('button').getAttribute('aria-label');
    expect(label).toMatch(/^Source 1: \w/);
    expect(label).not.toMatch(/[{}#]/);
    await sources.getByRole('button').click();
    await expect(page.locator('#source-card')).toBeVisible();
    await expect(page.locator('#source-card')).not.toContainText('{#');
    await page.keyboard.press('Escape');

    // A reply about no single question leaves the card. The Tutor's next mistake moves it.
    await ask('what is a hook');
    await expect(replies.last()).toContainText('at a fixed point', { timeout: 15_000 });
    await expect(card).toContainText('Question 7');
    await ask('the next one please');
    await expect(card).toContainText('Question 8', { timeout: 15_000 });

    await page.reload();
    await expect(card).toContainText('Question 8', { timeout: 15_000 });
    await page.getByTestId('clear-focused-item').click();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('debrief-summary-widget')).toBeVisible({ timeout: 15_000 });
    await expect(card).toHaveCount(0);
  });
});
