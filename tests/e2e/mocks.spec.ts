import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
} from '../mocks/mock-fixture';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t35-mocks-v1';
const E2E_NAMESPACE = 'ns-e2e-t35-mocks-v1';

async function setAttemptExpiresRelativeSeconds(
  attemptId: string,
  offsetSeconds: number
): Promise<void> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    await pool.query(
      `UPDATE attempts
          SET expires_at = now() + ($2::double precision * interval '1 second')
        WHERE id = $1`,
      [attemptId, offsetSeconds]
    );
  } finally {
    await pool.end();
  }
}

async function assertCleanNoOverflowAndSinglePrimary(
  page: Page,
  options?: { expectTopNav?: boolean }
): Promise<void> {
  const viewportWidth = page.viewportSize()?.width ?? 1280;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(viewportWidth + 1);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('.btn-primary')).toHaveCount(1);
  await expect(page.locator('aside')).toHaveCount(0);
  await expect(page.locator('select')).toHaveCount(0);

  if (options?.expectTopNav === false) {
    await expect(page.locator('nav[aria-label="Primary"]')).toHaveCount(0);
  } else if (options?.expectTopNav === true) {
    await expect(page.locator('nav[aria-label="Primary"]')).toHaveCount(1);
    await expect(
      page.locator('footer a[href="mailto:support@introclaude.online"]')
    ).toBeVisible();
  }
}

test.describe('Ticket #35 — Timed Mock Exams, 120m Timer/Expiry, Separate Scoring & Review Suggestions (Desktop & 390px Mobile)', () => {
  test.beforeAll(async () => {
    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      activate: true,
    });
  });

  test('redirects signed-out visitors from /mocks and /mocks/mock-exam-1 to /sign-in with returnTo', async ({
    request,
  }) => {
    const idxRes = await request.get('/mocks', { maxRedirects: 0 });
    expect([302, 303, 307]).toContain(idxRes.status());
    expect(decodeURIComponent(idxRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/mocks'
    );

    const bRes = await request.get('/mocks/mock-exam-1', { maxRedirects: 0 });
    expect([302, 303, 307]).toContain(bRes.status());
    expect(decodeURIComponent(bRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/mocks/mock-exam-1'
    );
  });

  test('keeps Mock briefing rules readable and readiness operable across display preferences', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_mock_briefing_${testInfo.project.name}_${Date.now()}`;
    await page.goto('/');
    const authStatus = await page.evaluate(async (workosUserId) => {
      const response = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId, email: `${workosUserId}@example.com` }),
      });
      return response.status;
    }, learnerKey);
    expect(authStatus).toBe(200);
    await page.goto('/mocks/mock-exam-2');

    const policy = page.getByTestId('mock-briefing-policy');
    await expect(policy).toHaveCSS('border-top-width', '1px');
    await expect(policy).toHaveCSS('border-inline-start-width', '0px');
    await expect(policy).toHaveCSS('border-bottom-width', '1px');
    await expect(policy).toHaveCSS('background-color', /^rgb\(/);
    await expect(policy).toHaveCSS('backdrop-filter', 'none');
    await expect(policy).toContainText('Without the Tutor');

    const readiness = page.getByTestId('mock-readiness-warning');
    const summary = page.getByTestId('mock-readiness-summary');
    const reviewLink = page.getByTestId('readiness-gap-link-d1');
    const minimumSize = testInfo.project.name === 'mobile-390' ? 44 : 40;
    await expect(readiness).not.toHaveAttribute('open');
    await expect(summary.getByRole('heading')).toHaveCount(0);
    expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(minimumSize);
    await summary.press('Enter');
    await expect(reviewLink).toBeVisible();
    expect((await reviewLink.boundingBox())!.height).toBeGreaterThanOrEqual(minimumSize);
    await summary.press('Space');
    await expect(reviewLink).toBeHidden();

    const disclosureContrast = await summary.evaluate((element) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!;
      function luminance(color: string) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const pixels = context.getImageData(0, 0, 1, 1).data;
        return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
          const channel = pixels[index] / 255;
          return sum + weight * (channel <= 0.04045
            ? channel / 12.92
            : ((channel + 0.055) / 1.055) ** 2.4);
        }, 0);
      }
      const background = luminance(getComputedStyle(element.closest('main')!.parentElement!).backgroundColor);
      const style = getComputedStyle(element);
      return {
        text: (luminance(style.color) + 0.05) / (background + 0.05),
        focus: (luminance(style.outlineColor) + 0.05) / (background + 0.05),
      };
    });
    expect(disclosureContrast.text).toBeGreaterThanOrEqual(4.5);
    expect(disclosureContrast.focus).toBeGreaterThanOrEqual(3);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    });
    await expect(page.getByRole('banner')).toHaveCSS('backdrop-filter', 'none');
    await expect(policy).toHaveCSS('background-color', /^rgb\(/);
    await cdp.detach();
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await summary.press('Enter');
    await expect(summary).toHaveCSS('outline-style', 'solid');
    await expect(reviewLink).toBeVisible();
    await expect(page.getByTestId('start-mock-button')).toBeEnabled();

    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
      document.documentElement.style.letterSpacing = '0.12em';
      document.documentElement.style.wordSpacing = '0.16em';
    });
    expect(await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    })).toBeLessThanOrEqual(1);
  });

  test('completes full Mock Exam lifecycle: /mocks index, Mock 2 readiness warning + Start anyway, Mock 1 cold baseline (no warning), 5:7 desktop split / scroll-preserving mobile Scenario|Question tabs, Scenario-grouped Navigator, Hide timer auto-expanding at <= 5:00, expiry auto-submit -> $0 Results -> Course Home & Topic Detail review flags & Practice retake label', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobileProject = testInfo.project.name === 'mobile-390';
    const learnerKey = `wos_e2e_t35_${testInfo.project.name}_${Date.now()}`;
    const answerKeys = await loadReleaseAnswerKeys(TEST_DB_URL, E2E_RELEASE_ID);

    // 1. Authenticate brand-new test learner
    await page.goto('/');
    const authRes = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workosUserId,
          email: `${workosUserId}@example.com`,
        }),
      });
      return { status: res.status };
    }, learnerKey);
    expect(authRes.status).toBe(200);

    // 2. Browse /mocks index (Issue #84: compact 1-screen layout with 4 plain rows)
    await page.goto('/mocks');
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: true });
    await expect(page.getByTestId('mock-exams-index-view')).toBeVisible();
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 1');
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveAttribute(
      'href',
      '/mocks/mock-exam-1'
    );
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveText(
      'Nothing starts until you press Start.'
    );
    await expect(page.getByTestId('mock-exams-index-view')).toContainText(
      'Four full-length practice exams. Each is 60 questions in 120 minutes, without the Tutor.'
    );
    await expect(page.getByTestId('mocks-index-open-flags')).toHaveCount(0);
    await expect(page.getByTestId('mocks-index-active-banner')).toHaveCount(0);
    for (const [idx, id] of ['mock-exam-1', 'mock-exam-2', 'mock-exam-3', 'mock-exam-4'].entries()) {
      const row = page.getByTestId(`mock-index-card-${id}`);
      await expect(row).toBeVisible();
      await expect(row).toContainText(`Mock exam ${idx + 1}`);
      await expect(page.getByTestId(`mock-index-open-${id}`)).toHaveText('Open');
      // Issue #95: untaken row is a single real <a> link with accessible name "Open mock exam N"
      const rowAnchors = row.locator('a');
      await expect(rowAnchors).toHaveCount(1);
      await expect(rowAnchors).toHaveAttribute('href', `/mocks/${id}`);
      await expect(rowAnchors).toHaveCSS('cursor', 'pointer');
      await expect(
        row.getByRole('link', { name: `Open mock exam ${idx + 1}`, exact: true })
      ).toHaveCount(1);
    }
    const mockList = page.getByRole('region', { name: 'Mock exams list' });
    const rows = mockList.getByRole('listitem');
    await expect(rows).toHaveCount(4);
    const firstRow = (await rows.nth(0).boundingBox())!;
    const secondRow = (await rows.nth(1).boundingBox())!;
    expect(Math.abs(secondRow.y - (firstRow.y + firstRow.height))).toBeLessThanOrEqual(1);
    const rowLink = rows.nth(0).getByRole('link');
    await rowLink.focus();
    await expect(rowLink).toHaveCSS('outline-style', 'solid');
    const indexText = await page.getByTestId('mock-exams-index-view').innerText();
    expect(indexText).not.toContain('Optional cold baseline');
    expect(indexText).not.toContain('Retakes labeled Practice');
    expect(indexText).not.toContain('Open briefing');
    expect(indexText).not.toContain('0 / 4');
    if (!isMobileProject) {
      const mainBox = await page.locator('main#main-content').boundingBox();
      expect(mainBox).not.toBeNull();
      expect(mainBox!.y + mainBox!.height).toBeLessThanOrEqual(800);
    }

    // 3. Click the horizontal & vertical center of untaken Mock Exam 2 row -> opens briefing without starting a timer (Issue #95)
    const mock2Row = page.getByTestId('mock-index-card-mock-exam-2');
    await mock2Row.scrollIntoViewIfNeeded();
    const mock2Box = await mock2Row.boundingBox();
    expect(mock2Box).not.toBeNull();
    await page.mouse.click(
      mock2Box!.x + mock2Box!.width / 2,
      mock2Box!.y + mock2Box!.height / 2
    );
    await expect(page).toHaveURL(/\/mocks\/mock-exam-2$/);
    await expect(page.getByTestId('mock-briefing-view')).toBeVisible();
    await expect(page.getByTestId('mock-timer-display')).toHaveCount(0);
    await expect(page.getByTestId('mock-exam-runner')).toHaveCount(0);
    await expect(page.getByTestId('attempt-active-gate')).toHaveCount(0);
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: true });
    await expect(page.getByTestId('start-mock-button')).toHaveText('Start Mock exam 2');
    await expect(page.getByTestId('mock-start-anyway-button')).toHaveCount(0);
    await expect(page.getByTestId('mock-readiness-warning')).toBeVisible();
    await expect(page.getByTestId('mock-readiness-summary')).toContainText('Readiness note:');
    await page.getByTestId('mock-readiness-summary').click();
    await expect(page.getByTestId('readiness-gap-link-d1')).toHaveAttribute('href', '/topics/topic-1-1');
    await expect(page.getByTestId('mock-briefing-history')).toHaveCount(0);
    await expect(page.getByTestId('mock-briefing-view')).not.toContainText('Financial Disputes');

    // 4. Open Mock Exam 1 briefing -> NO readiness warning (cold baseline!), hidden empty history, start Mock Exam 1
    await page.goto('/mocks/mock-exam-1');
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: true });
    await expect(page.getByTestId('mock-readiness-warning')).toHaveCount(0);
    await expect(page.getByTestId('mock-cold-baseline-note')).toBeVisible();
    await expect(page.getByTestId('mock-briefing-history')).toHaveCount(0);
    await expect(page.getByTestId('mock-briefing-view')).not.toContainText(
      'Customer Support Automation'
    );
    await page.getByTestId('start-mock-button').click();

    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 15_000 });
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible();
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: false });

    // Load public attempt items (zero keys) to select deterministic right/wrong picks
    const attemptPayload = await page.evaluate(async (id) => {
      const r = await fetch(`/api/attempts/${id}`, { cache: 'no-store' });
      return (await r.json()) as {
        questionCount: number;
        items: Array<{
          itemPosition: number;
          itemId: string;
          scenarioId: string | null;
          options: Array<{ displayLetter: 'A' | 'B' | 'C' | 'D'; optionId: string }>;
        }>;
      };
    }, attemptId);
    expect(attemptPayload.questionCount).toBe(60);

    // 5. Verify 5:7 desktop split vs scroll-preserving mobile Scenario | Question tabs
    if (!isMobileProject) {
      const scenarioBox = await page.getByTestId('mock-scenario-pane').boundingBox();
      const questionBox = await page.getByTestId('mock-question-pane').boundingBox();
      expect(scenarioBox).not.toBeNull();
      expect(questionBox).not.toBeNull();
      // Side-by-side layout: scenario sits left of question in ~5:7 proportions
      expect(scenarioBox!.x).toBeLessThan(questionBox!.x);
      expect(scenarioBox!.width).toBeLessThan(questionBox!.width);
      const ratio = scenarioBox!.width / (scenarioBox!.width + questionBox!.width);
      expect(ratio).toBeGreaterThan(0.35);
      expect(ratio).toBeLessThan(0.48);
    } else {
      await expect(page.getByTestId('mock-mobile-tabs')).toBeVisible();
      // Switch to Scenario tab, scroll deep inside Scenario 1 brief
      await page.getByTestId('mock-mobile-tab-scenario').click();
      await expect(page.getByTestId('mock-scenario-pane')).toBeVisible();
      const scrolledTo = await page.getByTestId('mock-scenario-pane').evaluate((el) => {
        el.scrollTop = 260;
        return el.scrollTop;
      });
      expect(scrolledTo).toBeGreaterThanOrEqual(150);

      // Switch to Question tab, advance to Question 2 (still Scenario 1), then back to Scenario tab
      await page.getByTestId('mock-mobile-tab-question').click();
      await expect(page.getByTestId('mock-question-pane')).toBeVisible();
      await page.getByTestId('next-question-button').click();
      await expect(page.getByTestId('question-counter')).toContainText('Question 2 of 60');

      await page.getByTestId('mock-mobile-tab-scenario').click();
      const restoredScroll = await page.getByTestId('mock-scenario-pane').evaluate(
        (el) => el.scrollTop
      );
      expect(restoredScroll).toBeGreaterThanOrEqual(150);

      // Return to Question tab & Q1 for answering
      await page.getByTestId('mock-mobile-tab-question').click();
      await page.getByTestId('prev-question-button').click();
    }

    // 6. Verify Scenario-grouped Question Navigator (4 Scenarios, All/Unanswered/Flagged)
    for (const sId of ['mock1_s1', 'mock1_s2', 'mock1_s3', 'mock1_s4']) {
      await expect(page.getByTestId(`nav-scenario-group-${sId}`)).toBeVisible();
    }

    // Answer Q1, Q2, Q3 right; Q4 wrong + flagged -> 3/60 correct, 1 flagged, 56 blank
    for (let pos = 0; pos < 4; pos += 1) {
      const item = attemptPayload.items[pos];
      const key = answerKeys.get(item.itemId)!;
      const targetOpt =
        pos < 3
          ? item.options.find((o) => o.optionId === key.correctOptionId)!
          : item.options.find((o) => o.optionId !== key.correctOptionId)!;

      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(`option-${targetOpt.displayLetter}`).click();
      if (pos === 3) {
        await page.getByTestId('flag-toggle-button').click();
        await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');
      }
      // Wait for server response save confirmation via API check on Q4
      if (pos === 3) {
        await expect
          .poll(async () => {
            const cur = await page.evaluate(async (id) => {
              const r = await fetch(`/api/attempts/${id}`, { cache: 'no-store' });
              return (await r.json()) as { answeredCount: number; flaggedCount: number };
            }, attemptId);
            return `${cur.answeredCount}:${cur.flaggedCount}`;
          })
          .toBe('4:1');
      }
    }

    // Test Navigator filters: Flagged (1) and Unanswered (56)
    await page.getByTestId('nav-filter-flagged').click();
    await expect(page.locator('[data-testid^="nav-item-"]')).toHaveCount(1);
    await expect(page.getByTestId('nav-item-3')).toBeVisible();

    await page.getByTestId('nav-filter-unanswered').click();
    await expect(page.locator('[data-testid^="nav-item-"]')).toHaveCount(56);
    await page.getByTestId('nav-filter-all').click();
    await expect(page.locator('[data-testid^="nav-item-"]')).toHaveCount(60);

    // 7. Hide timer toggle -> advance server deadline to 4m45s -> focus sync -> AUTO-EXPANDS at <= 5:00!
    await page.getByTestId('mock-timer-toggle').click();
    await expect(page.getByTestId('mock-timer-hidden-indicator')).toBeVisible();
    await expect(page.getByTestId('mock-timer-display')).toHaveCount(0);

    await setAttemptExpiresRelativeSeconds(attemptId, 285); // 4:45 remaining (<= 5:00)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    await expect(page.getByTestId('mock-timer-display')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('mock-timer-display')).toHaveAttribute(
      'data-timer-state',
      'urgent'
    );
    await expect(page.getByTestId('mock-timer-display')).toContainText(/^0:04:/);
    await expect(page.getByTestId('mock-timer-toggle')).toBeDisabled();

    // 8. Expire attempt on server -> focus sync -> auto-finalizes & redirects to $0 Mock Results!
    await setAttemptExpiresRelativeSeconds(attemptId, -2);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 15_000,
    });
    await expect(page.getByTestId('mock-exam-results-view')).toBeVisible();
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: true });

    // 9. Verify $0 Mock Exam Results content
    await expect(page.getByTestId('mock-results-attempt-kind-badge')).toHaveText('First attempt');
    await expect(page.getByTestId('results-deterministic-badge')).toHaveCount(0);
    await expect(page.getByTestId('mock-results-expiry-notice')).toBeVisible();
    await expect(page.getByTestId('results-accuracy-pct')).toHaveText('5%');
    await expect(page.getByTestId('results-correct-summary')).toHaveText('3 / 60 correct');
    await expect(page.getByTestId('results-unanswered-note')).toContainText('56 blank (incorrect)');

    // All 5 Exam Domains in per-Domain % breakdown
    for (const dId of ['d1', 'd2', 'd3', 'd4', 'd5']) {
      await expect(page.getByTestId(`domain-breakdown-${dId}`)).toBeVisible();
    }

    // Raised Task Statement review suggestions shown
    await expect(page.getByTestId('mock-results-raised-flags')).toBeVisible();
    await expect(page.getByTestId('raised-flag-1.1')).toBeVisible();

    // Scenario filter + Flagged filter + pinned rationales & verified official link
    await page.getByTestId('results-scenario-mock1_s1').click();
    await page.getByTestId('results-filter-all').click();
    await expect(page.locator('[data-testid^="results-item-"][data-result]')).toHaveCount(15);

    await page.getByTestId('results-filter-flagged').click();
    await expect(page.locator('[data-testid^="results-item-"][data-result]')).toHaveCount(1);
    await expect(page.getByTestId('results-item-3')).toBeVisible();
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      await expect(page.getByTestId(`option-rationale-3-${letter}`)).toBeVisible();
    }
    const sourceLink = page.locator('[data-testid="results-source-link-3"]').first();
    await expect(sourceLink).toBeVisible();
    expect(await sourceLink.getAttribute('href')).toMatch(/^https:\/\//);

    // 10. Navigate to Course Home -> verify raised review flags, Priority 3, untouched Mastery, & single Mock exams row!
    await page.getByTestId('results-course-home-link').click();
    await expect(page).toHaveURL(/\/course$/);
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: true });

    await expect(page.getByTestId('course-home-primary-action')).toHaveAttribute(
      'data-priority-kind',
      'review_suggestion'
    );
    // Closed/open Domain 1 summary shows "Review suggested" while Mastery remains not_started!
    await expect(page.getByTestId('exam-domain-status-d1')).toHaveText('Review suggested');
    await expect(page.getByTestId('exam-domain-status-d1')).toHaveAttribute(
      'data-mastery-band',
      'not_started'
    );
    await expect(page.getByTestId('course-home-all-mocks-link')).toHaveAttribute('href', '/mocks');

    // Open Domain 1 row first if another Domain's review suggestion opened instead (Issue #82 AC #8)
    const d1Open = await page
      .getByTestId('exam-domain-d1')
      .evaluate((el) => (el as HTMLDetailsElement).open);
    if (!d1Open) {
      await page.getByTestId('exam-domain-summary-d1').click();
      await expect(page.getByTestId('exam-domain-d1')).toHaveJSProperty('open', true);
    }
    await expect(page.getByTestId('topic-review-flag-topic-1-1')).toBeVisible();

    // 11. Navigate to Topic 1.1 detail -> verify open Mock Exam review suggestion appears!
    await page.getByTestId('topic-link-topic-1-1').click();
    await expect(page).toHaveURL(/\/topics\/topic-1-1$/);
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: true });
    await expect(page.getByTestId('topic-review-suggestions')).toBeVisible();
    await expect(page.getByTestId('topic-review-flag-row-1.1')).toBeVisible();

    // 12. Return to /mocks index -> main CTA advances to Mock exam 2, Mock 1 shows score/results/area disclosure, closed "What to review"
    await page.goto('/mocks');
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: true });
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 2');
    await expect(page.getByTestId('mock-index-first-score-mock-exam-1')).toHaveText('5%');
    await expect(page.getByTestId('mock-index-first-results-mock-exam-1')).toHaveAttribute(
      'href',
      `/attempts/${attemptId}/results`
    );
    await expect(page.getByTestId('mock-index-practice-count-mock-exam-1')).toHaveCount(0);
    await expect(page.getByTestId('mock-index-area-scores-mock-exam-1')).not.toHaveAttribute(
      'open',
      ''
    );
    // Issue #95: taken Mock 1 keeps separate title/Results/Open links, while untaken Mock 2 stays a single full-row link
    await expect(page.getByTestId('mock-index-card-mock-exam-1').locator('a')).toHaveCount(3);
    await expect(page.getByTestId('mock-index-card-mock-exam-2').locator('a')).toHaveCount(1);
    await expect(
      page
        .getByTestId('mock-index-card-mock-exam-2')
        .getByRole('link', { name: 'Open mock exam 2', exact: true })
    ).toHaveCount(1);
    const reviewDetails = page.getByTestId('mocks-index-open-flags');
    await expect(reviewDetails).toBeVisible();
    await expect(reviewDetails).not.toHaveAttribute('open', '');
    await reviewDetails.locator('summary').click();
    const topic11Links = reviewDetails.locator('a[href="/topics/topic-1-1"]');
    expect(await topic11Links.count()).toBeGreaterThanOrEqual(1);
    await expect(topic11Links.first()).toBeVisible();

    // 13. Open Mock Exam 1 briefing -> verify Practice retake label & attempt history now visible
    await page.getByTestId('mock-index-open-mock-exam-1').click();
    await expect(page).toHaveURL(/\/mocks\/mock-exam-1$/);
    await assertCleanNoOverflowAndSinglePrimary(page, { expectTopNav: true });
    await expect(page.getByTestId('mock-practice-badge')).toHaveText('Practice');
    await expect(page.getByTestId('mock-practice-notice')).toContainText('5% (3/60)');
    await expect(page.getByTestId('mock-readiness-warning')).toHaveCount(0);
    await expect(page.getByTestId('mock-briefing-history')).toBeVisible();
    await expect(page.getByTestId('start-mock-button')).toHaveText('Start Practice retake');
  });
});
