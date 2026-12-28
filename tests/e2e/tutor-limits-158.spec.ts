import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { seedLookLockCourse, LOOK_LOCK_NAMESPACE, VISUAL_SAMPLE_CHUNKS } from '../visual/helpers';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const LESSON = '/lessons/topic-2-1-lesson-1';
const GUEST_LESSON = '/lessons/topic-1-1-lesson-1';
const STILL_WORKS =
  'Interactive activities, topic tests, mock exams, saved work, and your results remain available.';

/** 6:00 PM on Dec 28 in India. */
const NOW = '2026-12-28T12:30:00.000Z';

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('#158: Tutor limits say what is left and when to come back', () => {
  // The first test also waits for the pages to compile
  test.describe.configure({ timeout: 120_000 });

  let pool: Pool;
  let seq = 0;

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DB_URL });
    await seedLookLockCourse(TEST_DB_URL);
  });

  test.afterEach(async ({ page }) => {
    await configure(page, { reset: true, fixedNowIso: null, quotaOverride: null });
  });

  test.afterAll(async () => {
    await pool.end();
  });

  async function configure(page: Page, config: Record<string, unknown>): Promise<void> {
    const status = await page.evaluate(
      async (body) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        return res.status;
      },
      { namespace: LOOK_LOCK_NAMESPACE, ...config }
    );
    expect(status).toBe(200);
  }

  /** Signs in, or signs in again: a session ends an hour after the server clock it started with. */
  async function signIn(page: Page, workosUserId: string): Promise<string> {
    return page.evaluate(async (uid) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
      });
      return ((await res.json()) as { learnerId: string }).learnerId;
    }, workosUserId);
  }

  async function startLearner(page: Page, project: string, override?: object) {
    seq += 1;
    await page.clock.install({ time: new Date(NOW) });
    await page.goto('/');
    await configure(page, {
      reset: true,
      chunks: VISUAL_SAMPLE_CHUNKS,
      fixedNowIso: NOW,
      quotaOverride: override ?? null,
      replies: [{ content: 'Here is the answer.' }],
    });
    const workosUserId = `wos_e2e_t158_${project}_${seq}_${Date.now()}`;
    const learnerId = await signIn(page, workosUserId);
    return {
      learnerId,
      /** Both clocks move to `iso`, and the Learner is still signed in. */
      moveClocksTo: async (iso: string) => {
        await configure(page, { fixedNowIso: iso });
        await signIn(page, workosUserId);
        const browserNow = await page.evaluate(() => Date.now());
        await page.clock.fastForward(Math.max(0, Date.parse(iso) - browserNow));
      },
    };
  }

  async function seedMessages(
    learnerId: string,
    count: number,
    createdAt: string,
    options: { tokens?: number; costMicrousd?: number } = {}
  ): Promise<void> {
    seq += 1;
    await pool.query(
      `INSERT INTO spend_reservations (
         id, learner_id, turn_id, logical_turn_id, mode, attempt_number,
         reserved_completion_tokens, actual_completion_tokens,
         reserved_cost_microusd, actual_cost_microusd, status, created_at, settled_at
       )
       SELECT $1 || i, $2, $1 || 't' || i, $1 || 'l' || i, 'lesson', 1, $4, $4, $5, $5, 'settled', $3, $3
         FROM generate_series(1, $6::int) AS i`,
      [
        `e2e158_${Date.now()}_${seq}_`,
        learnerId,
        createdAt,
        options.tokens ?? 10,
        options.costMicrousd ?? 10,
        count,
      ]
    );
  }

  async function openTutor(page: Page, isMobile: boolean): Promise<void> {
    await expect(page.getByTestId('step-indicator')).toBeVisible({ timeout: 60_000 });
    if (!isMobile || (await page.getByTestId('tutor-sheet').isVisible())) return;
    await page.getByTestId('open-tutor-sheet-button').click();
    await expect(page.getByTestId('tutor-sheet')).toBeVisible();
  }

  const composer = (page: Page) => page.locator('#lesson-tutor-composer');
  const left = (page: Page) => page.getByTestId('tutor-messages-left');
  const notice = (page: Page) => page.getByTestId('degradation-notice');

  async function ask(page: Page, text: string): Promise<void> {
    await composer(page).fill(text);
    await page.getByTestId('tutor-send-button').click();
  }

  async function askAndGetAnswer(page: Page, text: string): Promise<void> {
    const usersBefore = await page.getByTestId('message-user').count();
    const repliesBefore = await page.getByTestId('message-assistant').count();
    await ask(page, text);
    await expect(page.getByTestId('message-user')).toHaveCount(usersBefore + 1);
    await expect(page.getByTestId('message-assistant')).toHaveCount(repliesBefore + 1, {
      timeout: 15_000,
    });
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0);
    await expect(composer(page)).toHaveValue('');
  }

  async function sendExistingAndGetAnswer(page: Page, expectedUserCount?: number): Promise<void> {
    const repliesBefore = await page.getByTestId('message-assistant').count();
    await page.getByTestId('tutor-send-button').click();
    if (expectedUserCount !== undefined) {
      await expect(page.getByTestId('message-user')).toHaveCount(expectedUserCount);
    }
    await expect(page.getByTestId('message-assistant')).toHaveCount(repliesBefore + 1, {
      timeout: 15_000,
    });
    await expect(page.getByTestId('message-assistant').last()).toContainText('Here is the answer.');
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0);
    await expect(composer(page)).toHaveValue('');
  }

  async function expectNotice(page: Page, title: string, text: string): Promise<void> {
    await expect(notice(page)).toHaveCount(1);
    await expect(page.getByTestId('degradation-notice-title')).toHaveText(title);
    await expect(page.getByTestId('degradation-notice-body')).toHaveText(text);
    expect(await notice(page).innerText()).not.toMatch(/quota|rolling|token/i);
    await expect(notice(page)).toHaveAttribute('role', 'status');
  }

  test('counts down from ten, stops at the 100th message, and starts again at the time in the notice', async ({
    page,
    context,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learner = await startLearner(page, testInfo.project.name);
    await seedMessages(learner.learnerId, 1, '2026-12-27T16:09:30.000Z');
    await seedMessages(learner.learnerId, 88, '2026-12-28T10:00:00.000Z');

    await page.goto(LESSON);
    await openTutor(page, isMobile);
    await expect(left(page)).toHaveCount(0);

    await askAndGetAnswer(page, 'Question 90');
    await expect(left(page)).toHaveText('10 of 100 left');

    const secondTab = await context.newPage();
    await secondTab.clock.install({ time: new Date(NOW) });
    await secondTab.goto(LESSON);
    await openTutor(secondTab, isMobile);
    await expect(left(secondTab)).toHaveText('10 of 100 left');

    await seedMessages(learner.learnerId, 8, '2026-12-28T11:00:00.000Z');
    await page.reload();
    await openTutor(page, isMobile);
    await expect(left(page)).toHaveText('2 of 100 left');

    // The other tab is right after its next message
    await askAndGetAnswer(secondTab, 'Question 99');
    await expect(left(secondTab)).toHaveText('1 of 100 left');
    await secondTab.close();

    await page.reload();
    await openTutor(page, isMobile);
    await askAndGetAnswer(page, 'Question 100');
    await expect(left(page)).toHaveText('0 of 100 left');

    await learner.moveClocksTo('2026-12-28T12:32:00.000Z');
    await ask(page, 'Question 101');
    const words = `You've used today's 100 Tutor messages. You can ask again at 9:40 PM. ${STILL_WORKS}`;
    await expectNotice(page, 'Tutor usage limit reached', words);
    await expect(composer(page)).toHaveValue('Question 101');
    await expect(left(page)).toHaveText('0 of 100 left');

    // Nothing is switched off, and using it shows the notice again
    await page.getByTestId('degradation-notice-dismiss').click();
    await expect(notice(page)).toHaveCount(0);
    await page.getByTestId('show-another-way-button').click();
    await expectNotice(page, 'Tutor usage limit reached', words);

    await page.reload();
    await openTutor(page, isMobile);
    await expect(composer(page)).toHaveValue('Question 101');
    await expect(left(page)).toHaveText('0 of 100 left');

    await learner.moveClocksTo('2026-12-28T16:10:00.000Z');
    await expect(left(page)).toHaveText('1 of 100 left');
    await sendExistingAndGetAnswer(page);
    await expect(page.getByTestId('message-user').last()).toContainText('Question 101');
    await expect(left(page)).toHaveText('0 of 100 left');
  });

  test('the count is right again at the time a message comes back, also on a page opened before the first message', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learner = await startLearner(page, testInfo.project.name);
    await page.goto(LESSON);
    await openTutor(page, isMobile);
    await seedMessages(learner.learnerId, 90, '2026-12-27T16:09:30.000Z');
    await askAndGetAnswer(page, 'Question 91');
    await expect(left(page)).toHaveText('9 of 100 left');

    await learner.moveClocksTo('2026-12-28T16:10:00.000Z');
    await expect(left(page)).toHaveCount(0);
  });

  test('six quick messages get a short wait that counts down, is spoken once, and closes', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learner = await startLearner(page, testInfo.project.name);
    await page.goto(LESSON);
    await openTutor(page, isMobile);
    for (let i = 1; i <= 5; i += 1) await askAndGetAnswer(page, `Quick question ${i}`);

    await configure(page, { fixedNowIso: '2026-12-28T12:30:36.000Z' });
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    await ask(page, 'Quick question 6');
    await expectNotice(
      page,
      'Short wait',
      "You've asked 5 times in one minute. You can ask again in 24 seconds."
    );
    await expect(composer(page)).toHaveValue('Quick question 6');

    const spoken = await notice(page).ariaSnapshot();
    expect(spoken.match(/You can ask again/g)).toHaveLength(1);
    await page.clock.runFor(10_000);
    await expect(page.getByTestId('degradation-notice-body')).toHaveText(
      "You've asked 5 times in one minute. You can ask again in 14 seconds."
    );
    expect(await notice(page).ariaSnapshot()).toBe(spoken);

    await page.clock.runFor(13_000);
    await expect(page.getByTestId('degradation-notice-body')).toContainText('in 1 second.');
    await page.clock.runFor(1_000);
    await expect(notice(page)).toHaveCount(0);

    await learner.moveClocksTo('2026-12-28T12:31:00.000Z');
    await page.clock.resume();
    await sendExistingAndGetAnswer(page, 6);
  });

  for (const limit of [
    {
      name: 'long replies',
      seed: { count: 5, at: '2026-12-28T04:10:00.000Z', tokens: 50_000 },
      title: 'Tutor usage limit reached',
      text: `You've had many long Tutor replies today. You can ask again tomorrow at 9:40 AM. ${STILL_WORKS}`,
      worksAt: '2026-12-29T04:10:00.000Z',
    },
    {
      name: 'the shared cap of the day',
      override: { aggregateDailyCapMicrousd: 1_000_000 },
      seed: { count: 1, at: '2026-12-28T11:00:00.000Z', costMicrousd: 1_000_000 },
      title: 'Live Tutor temporarily paused',
      text: `The Tutor has reached today's limit for everyone. It's back tomorrow at 5:30 AM. ${STILL_WORKS}`,
      worksAt: '2026-12-29T00:00:00.000Z',
    },
    {
      name: 'the shared cap of the month',
      override: { aggregateMonthlyCapMicrousd: 1_000_000 },
      seed: { count: 1, at: '2026-12-28T11:00:00.000Z', costMicrousd: 1_000_000 },
      title: 'Live Tutor temporarily paused',
      text: `The Tutor has reached this month's limit for everyone. It's back on Jan 1 at 5:30 AM. ${STILL_WORKS}`,
      worksAt: '2027-01-01T00:00:00.000Z',
    },
  ]) {
    test(`keeps the question and names a time that works: ${limit.name}`, async ({
      page,
    }, testInfo) => {
      const isMobile = testInfo.project.name.includes('mobile');
      await pool.query('DELETE FROM spend_reservations');
      const learner = await startLearner(page, testInfo.project.name, limit.override);
      await seedMessages(learner.learnerId, limit.seed.count, limit.seed.at, limit.seed);

      await page.goto(LESSON);
      await openTutor(page, isMobile);
      await ask(page, 'My question');
      await expectNotice(page, limit.title, limit.text);
      await expect(composer(page)).toHaveValue('My question');
      await expect(left(page)).toHaveCount(0);

      await learner.moveClocksTo(limit.worksAt);
      await page.reload();
      await openTutor(page, isMobile);
      await expect(composer(page)).toHaveValue('My question');
      await sendExistingAndGetAnswer(page, 1);
      await expect(notice(page)).toHaveCount(0);
    });
  }

  for (const account of ['new', 'existing'] as const) {
    test(`a guest's typed text is there again in ${account === 'new' ? 'a new account' : 'an account that already has this Lesson'}, and activities stop asking after five messages`, async ({
      page,
    }, testInfo) => {
      const isMobile = testInfo.project.name.includes('mobile');
      const accountId = `wos_e2e_t158_guest_${account}_${testInfo.project.name}_${Date.now()}`;
      await page.goto('/');
      await configure(page, {
        reset: true,
        chunks: VISUAL_SAMPLE_CHUNKS,
        fixedNowIso: null,
        quotaOverride: { maxStartsPerMinute: 50 },
        replies: [
          { matchUserText: 'Guest question 5', content: 'The last free answer.', delayMs: 2_500 },
          ...[1, 2, 3, 4].map((i) => ({
            matchUserText: `Guest question ${i}`,
            content: `Answer ${i}.`,
          })),
        ],
      });
      if (account === 'existing') {
        await signIn(page, accountId);
        await page.goto(GUEST_LESSON);
        await expect(page.getByTestId('step-indicator')).toBeVisible({ timeout: 20_000 });
        await page.context().clearCookies();
        await page.evaluate(() => localStorage.clear());
      }

      await page.goto(GUEST_LESSON);
      await openTutor(page, isMobile);
      await expect(page.getByTestId('guest-tutor-remaining')).toHaveText('5 of 5 free left');
      for (let i = 1; i <= 4; i += 1) await askAndGetAnswer(page, `Guest question ${i}`);
      await ask(page, 'Guest question 5');
      await composer(page).fill('And who checks the ferry slot?');
      await expect(page.getByTestId('guest-tutor-limit-prompt')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('message-assistant').last()).toContainText(
        'The last free answer.'
      );
      await expect(page.getByTestId('guest-tutor-remaining')).toHaveText('0 of 5 free left');
      await expect(left(page)).toHaveCount(0);

      if (isMobile) await page.getByTestId('tutor-sheet-close').click();
      await page.getByTestId('arch-node-stop_gate').click();
      const askAboutThis = page.getByTestId('architecture-ask-about-selected');
      await expect(askAboutThis).toBeDisabled();
      await askAboutThis.click({ force: true });
      if (isMobile) await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
      await expect(notice(page)).toHaveCount(0);

      await page.goto(`${GUEST_LESSON}?view=quiz&question=1`);
      await page.locator('[data-testid^="concept-check-option-"]').first().click();
      await page.getByTestId('concept-check-submit').click();
      await expect(page.getByRole('button', { name: 'Discuss with tutor' })).toBeDisabled();

      await signIn(page, accountId);
      await page.goto(GUEST_LESSON);
      await expect(page.getByTestId('guest-lesson-header')).toHaveCount(0);
      await expect(page.locator('main')).toBeVisible();
      if (isMobile) await page.getByTestId('open-tutor-sheet-button').click();
      await expect(composer(page)).toHaveValue('And who checks the ferry slot?');
    });
  }
});
