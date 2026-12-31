import { expect, test } from '@playwright/test';
import { seedMultiDomainCourseRelease } from '../course/seed-fixtures';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t85-about-exam-v1';
const E2E_NAMESPACE = 'ns-e2e-t85-about-exam-v1';

test.describe('Issue #85 — About the exam (/course/overview) visitor & signed-in experience', () => {
  test.beforeAll(async () => {
    await seedMultiDomainCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      activate: true,
    });
  });

  test('opens /course/overview for visitors without redirect, stays short when folded, expands all 5 details, and starts Lesson 1.1.1 without sign-in', async ({
    page,
  }) => {
    await page.goto('/course/overview');
    await expect(page).toHaveURL(/\/course\/overview$/);

    // Slim header: VisitorHeader with About the exam active + Sign in, zero Sign out / Course / Mock exams
    const header = page.locator('header').first();
    await expect(header).toBeVisible();
    await expect(header.getByRole('link', { name: 'About the exam' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    await expect(header.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/sign-in');
    await expect(header).not.toContainText(/Sign out|Mock exams|Create a free account/i);

    // Zero horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);

    // Height budget with all 5 <details> closed when synthetic fixture has no exam_words / guide_differences (#224): <= 1.5 screens at 1280x800, <= 2.5 at 390x844
    const details = page.locator('details');
    await expect(details).toHaveCount(5);
    for (let i = 0; i < 5; i += 1) {
      await expect(details.nth(i)).toHaveJSProperty('open', false);
    }

    const metrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }));
    const maxScreens = metrics.viewportWidth >= 1024 ? 1.5 : 2.5;
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.viewportHeight * maxScreens);

    // Four Q&As visible immediately without opening any <details>
    const qa = page.getByTestId('overview-exam-qa');
    await expect(qa).toBeVisible();
    await expect(qa).toContainText("What's in it?");
    await expect(qa).toContainText('60 multiple-choice questions across four scenarios');
    await expect(qa).toContainText('How long is it?');
    await expect(qa).toContainText('120 minutes');
    await expect(qa).toContainText('What score passes?');
    await expect(qa).toContainText('720 out of 1000');
    await expect(qa).toContainText('Who can take it?');
    await expect(qa).toContainText('Claude Partner Network');

    // Exactly ONE .btn-primary ("Try the first lesson" -> /lessons/topic-1-1-lesson-1)
    const primaryCta = page.locator('.btn-primary');
    await expect(primaryCta).toHaveCount(1);
    await expect(primaryCta).toBeVisible();
    await expect(primaryCta).toHaveText('Try the first lesson');
    await expect(primaryCta).toHaveAttribute('href', '/lessons/topic-1-1-lesson-1');

    // Zero links leading visitors to sign-in walls (/course, /topics/*, /mocks, /attempts/*)
    const internalHrefs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a[href]'))
        .map((a) => a.getAttribute('href') ?? '')
        .filter((href) => href.startsWith('/'))
    );
    for (const href of internalHrefs) {
      expect(['/', '/course/overview', '/sign-in', '/lessons/topic-1-1-lesson-1']).toContain(href);
    }

    // Open each of the 5 <details> sections and verify key facts
    await page.getByText('The five areas and how much each counts').click();
    await expect(page.getByTestId('overview-domain-weight-d1')).toHaveText('27% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d5')).toHaveText('15% of the exam');

    await page.getByText('All 30 exam objectives').click();
    await expect(page.getByTestId('overview-section-objectives')).toContainText('Exam objective 1.1');

    await page.getByText("What isn't on the exam").click();
    await expect(page.getByTestId('overview-exclusions')).toContainText('Amazon Bedrock');
    await expect(page.getByTestId('overview-exclusions')).not.toContainText('§');

    await page.getByText('How we score your practice').click();
    await expect(page.getByTestId('overview-scoring-vs-mastery')).toContainText('720/1000');
    await expect(page.getByTestId('overview-scoring-vs-mastery')).toContainText('80%');

    await page.getByText('Booking, fees and retakes').click();
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText('$125 USD');
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText('48 hours');
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText('14 days');
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText('Credly');

    // Page-wide copy hygiene
    const bodyText = (await page.locator('body').textContent()) ?? '';
    expect((bodyText.match(/CCAR-F v1\.2/gi) ?? []).length).toBe(1);
    expect(bodyText).not.toContain('§');
    expect(bodyText).not.toMatch(/\bCPN\b/);
    expect(bodyText).not.toMatch(/\bCourse Home\b/i);
    expect(bodyText).not.toMatch(/introspect/i);

    // Visitor CTA opens Lesson 1.1.1 directly without a sign-in redirect
    await primaryCta.click();
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1$/);
    await expect(page.locator('h1')).toBeVisible();
  });

  test('keeps /course and /topics/topic-1-1 gated behind sign-in for visitors and exposes /course/overview in robots.txt and sitemap.xml', async ({
    request,
  }) => {
    const courseRes = await request.get('/course', { maxRedirects: 0 });
    expect([302, 303, 307]).toContain(courseRes.status());
    expect(decodeURIComponent(courseRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/course'
    );

    const topicRes = await request.get('/topics/topic-1-1', { maxRedirects: 0 });
    expect([302, 303, 307]).toContain(topicRes.status());
    expect(decodeURIComponent(topicRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/topics/topic-1-1'
    );

    const robotsRes = await request.get('/robots.txt');
    expect(robotsRes.status()).toBe(200);
    const robotsText = await robotsRes.text();
    expect(robotsText).toMatch(/Allow:\s*\/course\/overview\b/i);
    expect(robotsText).toMatch(/Disallow:\s*\/course(?:\r?\n|$)/i);
    expect(robotsText).toMatch(/Disallow:\s*\/topics\//i);

    const sitemapRes = await request.get('/sitemap.xml');
    expect(sitemapRes.status()).toBe(200);
    const sitemapText = await sitemapRes.text();
    expect(sitemapText).toContain('/course/overview</loc>');
  });

  test('shows TopNav and the learner next-step primary CTA when signed in', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_e2e_about_${testInfo.project.name}_${Date.now()}`;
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

    await page.goto('/course/overview');
    await expect(page).toHaveURL(/\/course\/overview$/);

    const header = page.locator('header').first();
    await expect(header.getByRole('button', { name: 'Account' })).toBeVisible();
    await expect(header.getByRole('link', { name: 'Sign in' })).toHaveCount(0);

    const primaryCta = page.locator('.btn-primary');
    await expect(primaryCta).toHaveCount(1);
    await expect(primaryCta).toBeVisible();
    await expect(primaryCta).not.toHaveText('Try the first lesson');
  });
});
