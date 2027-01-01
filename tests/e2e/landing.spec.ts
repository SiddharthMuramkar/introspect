import { expect, test } from '@playwright/test';
import { seedMultiDomainCourseRelease } from '../course/seed-fixtures';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t86-landing-v1';
const E2E_NAMESPACE = 'ns-e2e-t86-landing-v1';

test.describe('Issue #86 — Home page (/) product preview, layout budget, zero-network Tutor preview & guest entry', () => {
  test.beforeAll(async () => {
    await seedMultiDomainCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      activate: true,
    });
  });

  test('fits above the fold, stays within page height budget, answers Tutor preview questions with zero network requests, and opens Lesson 1.1.1 without an account', async ({
    page,
  }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);

    // Header: VisitorHeader (Logo + About the exam + Sign in; no Sign out, no jump links, no Create a free account)
    const header = page.locator('header').first();
    await expect(header).toBeVisible();
    await expect(header.getByRole('link', { name: 'About the exam' })).toHaveAttribute(
      'href',
      '/course/overview'
    );
    await expect(header.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/sign-in');
    await expect(header).not.toContainText(/Sign out|How it works|Exam areas|Create a free account/i);
    await expect(page.getByRole('link', { name: 'Create a free account' })).toHaveCount(0);

    // Verbatim top copy & single primary CTA
    const h1 = page.locator('h1');
    await expect(h1).toHaveCount(1);
    await expect(h1).toHaveText('Get ready for the Claude Certified Architect exam');
    const heroSubline = page.locator('h1 + p');
    await expect(heroSubline).toBeVisible();
    await expect(heroSubline).toHaveText(
      "Short lessons with an AI Tutor beside you. Read a little, try it, and ask about anything that isn't clear. No experience with Claude is needed."
    );

    const primaryCta = page.locator('.btn-primary');
    await expect(primaryCta).toHaveCount(1);
    await expect(primaryCta).toHaveText('Try the first lesson');
    await expect(primaryCta).toHaveAttribute('href', '/lessons/topic-1-1-lesson-1');
    await expect(page.getByText('Free. No account needed for the first lesson.')).toBeVisible();

    // Above-the-fold visibility:
    // - 1280x800: headline + button + top of preview visible above the fold
    // - 390x844: headline + button visible above the fold
    const viewport = page.viewportSize()!;
    const h1Box = await h1.boundingBox();
    const ctaBox = await primaryCta.boundingBox();
    const preview = page.getByTestId('landing-lesson-preview');
    const previewBox = await preview.boundingBox();
    expect(h1Box).not.toBeNull();
    expect(ctaBox).not.toBeNull();
    expect(previewBox).not.toBeNull();

    expect(h1Box!.y).toBeGreaterThanOrEqual(0);
    expect(h1Box!.y + h1Box!.height).toBeLessThanOrEqual(viewport.height);
    expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(viewport.height);
    if (viewport.width >= 1024) {
      expect(previewBox!.y).toBeLessThan(viewport.height - 100);
    }

    // Height budget & zero horizontal overflow:
    // <= 2.5 screens at 1280x800 (2,000 px) and <= 3.5 screens at 390x844 (2,954 px)
    const metrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }));
    expect(metrics.scrollWidth - metrics.viewportWidth).toBeLessThanOrEqual(1);
    const maxScreens = metrics.viewportWidth >= 1024 ? 2.5 : 3.5;
    const maxScrollHeight = metrics.viewportHeight * maxScreens;
    expect(metrics.scrollHeight).toBeLessThanOrEqual(maxScrollHeight);
    if (viewport.width >= 1024) {
      const heroLineCount = await heroSubline.evaluate((el) => {
        const { height } = el.getBoundingClientRect();
        const lineHeight = parseFloat(window.getComputedStyle(el).lineHeight);
        return Math.round(height / lineHeight);
      });
      expect(heroLineCount).toBe(2);
      expect(metrics.scrollHeight).toBeLessThanOrEqual(1925);
    }

    // Preview content & honest caption
    await expect(preview).toContainText('How an agent knows when to stop');
    await expect(preview).toContainText('An agent is a loop');
    await expect(preview).toContainText('Claude asks');
    await expect(preview).toContainText('your code runs it');
    await expect(preview).toContainText('Claude reads the result');
    await expect(page.getByTestId('landing-preview-caption')).toHaveText(
      'A taste of Lesson 1, with example answers. In the lesson, the Tutor answers whatever you ask.'
    );

    // Live region exists before clicking
    const tutorResponse = page.getByTestId('landing-preview-tutor-response');
    await expect(tutorResponse).toHaveAttribute('aria-live', 'polite');

    const q1Button = page.getByTestId('landing-preview-question-harness');
    const q2Button = page.getByTestId('landing-preview-question-example');
    if (viewport.width >= 1024) {
      for (const questionButton of [q1Button, q2Button]) {
        const labelMetrics = await questionButton
          .locator('span')
          .first()
          .evaluate((el) => ({
            height: el.getBoundingClientRect().height,
            lineHeight: parseFloat(window.getComputedStyle(el).lineHeight),
          }));
        expect(labelMetrics.lineHeight).toBeGreaterThan(0);
        expect(labelMetrics.height).toBeLessThanOrEqual(labelMetrics.lineHeight * 1.4);
      }
    }
    await q1Button.scrollIntoViewIfNeeded();
    await page.waitForLoadState('networkidle');

    // Clicking both Tutor preview questions triggers ZERO network requests
    const previewRequests: string[] = [];
    const onRequest = (req: { url: () => string; resourceType: () => string }) => {
      previewRequests.push(`${req.resourceType()}:${req.url()}`);
    };
    page.on('request', onRequest);

    try {
      await q1Button.click();
      await expect(q1Button).toHaveAttribute('aria-pressed', 'true');
      await expect(q2Button).toHaveAttribute('aria-pressed', 'false');
      await expect(tutorResponse).toContainText('What does the harness do?');
      await expect(tutorResponse).toContainText(
        "It's the program around Claude. Claude asks for a tool, the harness runs it and hands back the result."
      );
      const q1Metrics = await page.evaluate(() => ({
        scrollHeight: document.documentElement.scrollHeight,
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
      }));
      expect(q1Metrics.scrollWidth - q1Metrics.viewportWidth).toBeLessThanOrEqual(1);
      expect(q1Metrics.scrollHeight).toBeLessThanOrEqual(maxScrollHeight);
      const q1PreviewBox = await preview.boundingBox();
      expect(q1PreviewBox).not.toBeNull();
      if (viewport.width >= 1024) {
        expect(q1PreviewBox!.height).toBeLessThanOrEqual(560);
      }

      await q2Button.click();
      await expect(q1Button).toHaveAttribute('aria-pressed', 'false');
      await expect(q2Button).toHaveAttribute('aria-pressed', 'true');
      await expect(tutorResponse).toContainText('Show me a real example');
      await expect(tutorResponse).toContainText(
        'A customer wants a refund. Claude asks for the order, your code looks it up, and Claude sees it was already refunded. So it skips the refund and replies.'
      );
      const q2Metrics = await page.evaluate(() => ({
        scrollHeight: document.documentElement.scrollHeight,
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
      }));
      expect(q2Metrics.scrollWidth - q2Metrics.viewportWidth).toBeLessThanOrEqual(1);
      expect(q2Metrics.scrollHeight).toBeLessThanOrEqual(maxScrollHeight);
      const q2PreviewBox = await preview.boundingBox();
      expect(q2PreviewBox).not.toBeNull();
      if (viewport.width >= 1024) {
        expect(q2PreviewBox!.height).toBeLessThanOrEqual(560);

        // Keyboard activation keeps focus on the button with zero network requests
        await q1Button.focus();
        await expect(q1Button).toBeFocused();
        await page.keyboard.press('Space');
        await expect(q1Button).toHaveAttribute('aria-pressed', 'true');
        await expect(q2Button).toHaveAttribute('aria-pressed', 'false');
        await expect(q1Button).toBeFocused();
        await expect(tutorResponse).toContainText('What does the harness do?');

        await q2Button.focus();
        await expect(q2Button).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(q1Button).toHaveAttribute('aria-pressed', 'false');
        await expect(q2Button).toHaveAttribute('aria-pressed', 'true');
        await expect(q2Button).toBeFocused();
        await expect(tutorResponse).toContainText('Show me a real example');

        await q1Button.focus();
        await expect(q1Button).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(q1Button).toHaveAttribute('aria-pressed', 'true');
        await expect(q2Button).toHaveAttribute('aria-pressed', 'false');
        await expect(q1Button).toBeFocused();
      }
    } finally {
      page.off('request', onRequest);
    }
    expect(previewRequests).toEqual([]);

    // Copy hygiene across full page: CCAR-F v1.2 exactly once, domain weights surfaced cleanly, zero objective ranges
    const bodyText = (await page.locator('body').innerText()) ?? '';
    expect((bodyText.match(/CCAR-F v1\.2/gi) ?? []).length).toBe(1);
    expect(bodyText).not.toContain("You don't need any background in agents.");
    expect(bodyText).toContain('% of the exam');
    expect(bodyText).not.toContain('Exam objectives');
    expect(bodyText).not.toMatch(/introspect/i);

    // Clicking "Try the first lesson" lands directly on Lesson 1.1.1 without an account
    await Promise.all([
      page.waitForURL(/\/lessons\/topic-1-1-lesson-1$/),
      primaryCta.click(),
    ]);
    await expect(page.locator('h1')).toBeVisible();
  });

  test('lays out the preview flow and landing facts directly on their reading surfaces', async ({ page }) => {
    await page.goto('/');
    const transparent = 'rgba(0, 0, 0, 0)';
    const loop = page.getByTestId('landing-preview-loop');
    await expect(loop).toHaveCSS('background-color', transparent);
    await expect(loop.getByRole('listitem')).toHaveCount(3);
    await expect(loop.getByText('Loops back round until Claude finishes')).toBeVisible();

    const steps = page.getByRole('region', { name: 'How it works' }).getByRole('listitem');
    await expect(steps).toHaveCount(3);
    for (const step of await steps.all()) {
      await expect(step).toHaveCSS('background-color', transparent);
    }

    await page.getByTestId('landing-preview-question-example').click();
    const answer = page.getByTestId('landing-preview-tutor-answer');
    await expect(answer).toBeVisible();
    await expect(answer).toHaveCSS('background-color', transparent);
    await expect(answer.getByRole('list', { name: 'Sources' })).toContainText(
      'Building effective agents'
    );
  });

  test('renders TopNav and Go to Course CTA when signed in', async ({ page }, testInfo) => {
    const learnerKey = `wos_e2e_landing_${testInfo.project.name}_${Date.now()}`;
    await page.goto('/');
    const status = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId, email: `${workosUserId}@example.com` }),
      });
      return res.status;
    }, learnerKey);
    expect(status).toBe(200);

    await page.goto('/');
    await expect(page.locator('header').getByRole('button', { name: 'Account' })).toBeVisible();
    await expect(page.locator('header').getByRole('link', { name: 'Sign in' })).toHaveCount(0);

    const primaryCta = page.locator('.btn-primary');
    await expect(primaryCta).toHaveCount(1);
    await expect(primaryCta).toHaveText('Go to Course');
    await expect(primaryCta).toHaveAttribute('href', '/course');
  });
});
