import { expect, test, type Page } from '@playwright/test';
import { seedMultiDomainCourseRelease, upsertTestLessonProgress } from '../course/seed-fixtures';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_COURSE_RELEASE_ID = 'rel-e2e-t29-course-v1';
const E2E_COURSE_NAMESPACE = 'ns-e2e-t29-course-v1';

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface ContrastViolation {
  tag: string;
  text: string;
  ratio: number;
  required: number;
  fg: string;
  bg: string;
  fontSizePx: number;
}

async function auditPageChromeLayoutAndContrast(page: Page): Promise<void> {
  // 1. Dark canvas token
  const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bodyBg).toBe('rgb(12, 15, 20)');

  // 2. Slim h-14 (56px) TopNav
  const header = page.locator('header').first();
  await expect(header).toBeVisible();
  const headerBox = await header.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(Math.round(headerBox!.height)).toBe(56);

  // 3. Exactly ONE display <h1> in Hanken Grotesk & ONE filled .btn-primary
  const h1 = page.locator('h1');
  await expect(h1).toHaveCount(1);
  await expect(h1).toBeVisible();
  const h1Font = await h1.evaluate((el) => getComputedStyle(el).fontFamily);
  expect(h1Font.toLowerCase()).toContain('hanken grotesk');

  const primaryButtons = page.locator('.btn-primary');
  await expect(primaryButtons).toHaveCount(1);
  await expect(primaryButtons.first()).toBeVisible();

  // 4. ZERO persistent desktop sidebar, ZERO mobile bottom tab bar, ZERO model/effort toggles
  await expect(page.locator('aside')).toHaveCount(0);
  await expect(page.locator('select')).toHaveCount(0);
  await expect(page.getByText(/Think before answering/i)).toHaveCount(0);

  const hasBottomTabBar = await page.evaluate(() => {
    const navs = Array.from(document.querySelectorAll('nav, [role="tablist"]'));
    return navs.some((el) => {
      const st = getComputedStyle(el);
      return st.position === 'fixed' && st.bottom === '0px';
    });
  });
  expect(hasBottomTabBar).toBe(false);

  // 5. Zero horizontal overflow on both desktop (1280px) and mobile (390px) & visible SiteFooter
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await expect(
    page.locator('footer a[href="mailto:support@introclaude.online"]')
  ).toBeVisible();

  // 6. Programmatic WCAG AA contrast audit across all visible text nodes
  //    (>= 4.5:1 for normal text, >= 3.0:1 for large text)
  const audit = await page.evaluate(() => {
    function parseRgba(input: string): Rgba {
      const m = input.match(
        /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i
      );
      if (!m) return { r: 0, g: 0, b: 0, a: 0 };
      return {
        r: Number(m[1]),
        g: Number(m[2]),
        b: Number(m[3]),
        a: m[4] === undefined ? 1 : Number(m[4]),
      };
    }

    function effectiveBg(el: Element | null): Rgba {
      let curr: Element | null = el;
      while (curr) {
        const bg = parseRgba(getComputedStyle(curr).backgroundColor);
        if (bg.a > 0.05) return bg;
        curr = curr.parentElement;
      }
      return parseRgba(getComputedStyle(document.body).backgroundColor);
    }

    function luminance({ r, g, b }: Rgba): number {
      const channels = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    }

    function contrast(fg: Rgba, bg: Rgba): number {
      const l1 = luminance(fg);
      const l2 = luminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }

    const candidates = Array.from(
      document.querySelectorAll('header *, main *')
    ).filter((el) => {
      if (el.getAttribute('aria-hidden') === 'true') return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const directText = Array.from(el.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent?.trim() ?? '')
        .join(' ')
        .trim();
      return directText.length > 0;
    });

    const violations: ContrastViolation[] = [];
    for (const el of candidates) {
      const st = getComputedStyle(el);
      const fg = parseRgba(st.color);
      const bg = effectiveBg(el);
      const ratio = contrast(fg, bg);
      const fontSizePx = Number.parseFloat(st.fontSize) || 16;
      const fontWeight = Number.parseInt(st.fontWeight, 10) || 400;
      const isLarge = fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
      const required = isLarge ? 3.0 : 4.5;

      if (ratio < required) {
        violations.push({
          tag: el.tagName,
          text: (el.textContent ?? '').trim().slice(0, 60),
          ratio: Number(ratio.toFixed(2)),
          required,
          fg: st.color,
          bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`,
          fontSizePx,
        });
      }
    }

    return { checkedCount: candidates.length, violations };
  });

  expect(audit.checkedCount).toBeGreaterThan(10);
  expect(audit.violations).toEqual([]);
}

async function assertKeyboardFocusVisible(page: Page): Promise<void> {
  // Tab through the page (skipping Next.js dev-mode <nextjs-portal> shadow host if hit)
  // and verify two distinct app controls receive a visible >=2px keyboard focus ring.
  const focusedControls: Array<{
    tag: string;
    hrefOrText: string;
    outlineStyle: string;
    outlineWidth: number;
  }> = [];

  for (let step = 0; step < 8 && focusedControls.length < 2; step += 1) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el.tagName === 'BODY' || el.tagName === 'NEXTJS-PORTAL') {
        return null;
      }
      if (!el.closest('header, main')) {
        return null;
      }
      const style = getComputedStyle(el);
      return {
        tag: el.tagName,
        hrefOrText:
          el.getAttribute('href') || (el.textContent ?? '').trim().slice(0, 40),
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      };
    });
    if (info) {
      focusedControls.push(info);
    }
  }

  expect(focusedControls.length).toBeGreaterThanOrEqual(2);
  for (const ctrl of focusedControls) {
    expect(['A', 'BUTTON']).toContain(ctrl.tag);
    expect(ctrl.outlineStyle).not.toBe('none');
    expect(ctrl.outlineWidth).toBeGreaterThanOrEqual(2);
  }
}

test.describe('Ticket #29 — Course Home, Course Overview & Topic Detail (Desktop & 390px Mobile)', () => {
  test.beforeAll(async () => {
    await seedMultiDomainCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_COURSE_RELEASE_ID,
      namespace: E2E_COURSE_NAMESPACE,
      activate: true,
    });
  });

  test('redirects signed-out visitors from /course to /sign-in with returnTo', async ({ request }) => {
    const courseRes = await request.get('/course', { maxRedirects: 0 });
    expect([302, 303, 307]).toContain(courseRes.status());
    expect(courseRes.headers()['location'] ?? '').toContain('/sign-in?returnTo=%2Fcourse');
  });

  test('redirects signed-out visitors from /course/overview and /topics/[topicId] to /sign-in with returnTo', async ({
    request,
  }) => {
    const overviewRes = await request.get('/course/overview', { maxRedirects: 0 });
    expect([302, 303, 307]).toContain(overviewRes.status());
    expect(decodeURIComponent(overviewRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/course/overview'
    );

    const topicRes = await request.get('/topics/topic-1-2', { maxRedirects: 0 });
    expect([302, 303, 307]).toContain(topicRes.status());
    expect(decodeURIComponent(topicRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/topics/topic-1-2'
    );
  });

  test('renders Course Home (5 domains, live progress prioritization), non-graded Course Overview, and Topic Detail (Mid/End split tests) with WCAG AA contrast & keyboard focus', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_e2e_course_${testInfo.project.name}_${Date.now()}`;

    await page.goto('/');

    // Authenticate brand-new test learner via non-production test-session endpoint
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
      return { status: res.status, body: (await res.json()) as { ok: boolean; learnerId: string } };
    }, learnerKey);
    expect(authRes.status).toBe(200);
    const learnerId = authRes.body.learnerId;

    // 1. Course Home (/course) — brand-new learner state
    await page.goto('/course');
    await auditPageChromeLayoutAndContrast(page);
    await assertKeyboardFocusVisible(page);

    const primaryCta = page.getByTestId('primary-action-cta');
    await expect(primaryCta).toHaveAttribute('href', '/lessons/topic-1-1-lesson-1');
    await expect(primaryCta).toHaveText('Start lesson');
    await expect(page.getByTestId('course-home-primary-label')).toHaveText('Start here');
    await expect(page.locator('#course-home-headline')).toHaveText('Agentic Loop Architecture');
    await expect(page.getByTestId('course-home-primary-description')).toHaveText(
      'Lesson 1 of 9 · Agentic Loops & Stop Reasons'
    );

    // Zero quiet secondary action links under the hero button (Issue #81)
    await expect(page.locator('[data-testid^="secondary-action-"]')).toHaveCount(0);

    // Course Home shows plain list of Topics and direct Lessons, with Exam Domain plain lines
    // above official names and zero banned v1 strings or "Course Home" / "Mock Exam N" / "(Mid · End)"
    const courseHomeText = (await page.locator('body').textContent()) ?? '';
    expect(courseHomeText).not.toContain('Course Home');
    expect(courseHomeText).not.toContain('Task Statements 1.1–1.7');
    expect(courseHomeText).not.toContain('Topic Test slots covered');
    expect(courseHomeText).not.toContain('Every Topic, Lesson, and Topic Test is unlocked');
    expect(courseHomeText).not.toContain('(Mid · End)');
    expect(courseHomeText).not.toContain('Mock Exam 1');
    expect(courseHomeText).not.toContain('Customer Support Automation');
    expect(courseHomeText).not.toMatch(/\bD[1-5]\b/);
    expect((courseHomeText.match(/CCAR-F v1\.2/gi) ?? []).length).toBeLessThanOrEqual(1);

    await expect(page.getByTestId('exam-domain-plain-line-d1')).toHaveText(
      'How agents work, alone and in teams'
    );
    await expect(page.getByTestId('exam-domain-official-title-d1')).toHaveText(
      'Agentic Architecture & Orchestration'
    );
    await expect(page.getByTestId('mock-exam-link-mock-exam-1')).toContainText('Mock exam 1');

    await expect(page.getByTestId('course-lesson-link-topic-1-1-lesson-1')).toHaveText(
      'Agentic Loop Architecture'
    );
    await expect(page.getByTestId('topic-lesson-count-topic-1-2')).toHaveText('0 / 2 lessons');

    // 2. Navigate to non-graded "About the exam" (/course/overview)
    await page.goto('/course/overview');
    await expect(page).toHaveURL(/\/course\/overview$/);
    await auditPageChromeLayoutAndContrast(page);
    await assertKeyboardFocusVisible(page);

    const overviewText = (await page.locator('body').textContent()) ?? '';
    expect((overviewText.match(/CCAR-F v1\.2/gi) ?? []).length).toBeLessThanOrEqual(1);
    expect(overviewText).not.toMatch(/\bD[1-5]\b/);

    await expect(page.getByTestId('course-overview-hero')).toContainText(/About the exam/i);
    await expect(page.getByTestId('course-overview-hero')).toContainText(/Not graded/i);
    await expect(page.getByTestId('overview-exam-format')).toContainText('60 questions');
    await expect(page.getByTestId('overview-exam-format')).toContainText('120 minutes');
    await expect(page.getByTestId('overview-domain-weight-d1')).toHaveText('27% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d2')).toHaveText('18% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d3')).toHaveText('20% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d4')).toHaveText('20% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d5')).toHaveText('15% of the exam');
    await expect(page.getByTestId('overview-exam-format')).toContainText('Exam objective 1.1');

    await expect(page.getByTestId('overview-scoring-vs-mastery')).toContainText('720/1000');
    await expect(page.getByTestId('overview-scoring-vs-mastery')).toContainText('80%');
    await expect(page.getByTestId('overview-scoring-vs-mastery')).toContainText(
      /separate from Anthropic’s confidential scaled passing score/i
    );

    await expect(page.getByTestId('overview-cpn-pearson')).toContainText(/Claude Partner Network/i);
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText(/Pearson VUE/i);
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText(/non-refundable/i);

    await expect(page.getByTestId('overview-section-17-exclusions')).toContainText(/§17/);
    await expect(page.getByTestId('overview-section-17-exclusions')).toContainText(/Bedrock/i);
    await expect(page.getByTestId('overview-section-17-exclusions')).toContainText(/Vertex AI/i);
    await expect(page.getByTestId('overview-section-17-exclusions')).toContainText(/CCAR-P/);
    await expect(page.getByTestId('overview-section-17-exclusions')).toContainText(/SSO/i);

    // 3. Seed live learner lesson_progress -> verify Course Home updates primary action & counts
    await upsertTestLessonProgress({
      connectionString: TEST_DB_URL,
      learnerId,
      lessonId: 'topic-1-1-lesson-1',
      status: 'completed',
      updatedAtIso: '2026-12-23T10:00:00.000Z',
    });
    await upsertTestLessonProgress({
      connectionString: TEST_DB_URL,
      learnerId,
      lessonId: 'topic-1-2-lesson-1',
      status: 'completed',
      updatedAtIso: '2026-12-23T10:15:00.000Z',
    });
    await upsertTestLessonProgress({
      connectionString: TEST_DB_URL,
      learnerId,
      lessonId: 'topic-1-2-lesson-2',
      status: 'in_progress',
      updatedAtIso: '2026-12-23T10:30:00.000Z',
    });
    await upsertTestLessonProgress({
      connectionString: TEST_DB_URL,
      learnerId,
      lessonId: 'topic-3-1-lesson-2',
      status: 'in_progress',
      updatedAtIso: '2026-12-23T10:50:00.000Z',
    });

    await page.goto('/course');
    await auditPageChromeLayoutAndContrast(page);

    // Most recently updated in_progress Lesson is topic-3-1-lesson-2 (short verb CTA + Lesson X of N)
    await expect(page.getByTestId('course-home-primary-label')).toHaveText('Continue');
    await expect(page.locator('#course-home-headline')).toHaveText(
      'Path-Scoped Rules & Settings Inspection'
    );
    await expect(page.getByTestId('course-home-primary-description')).toHaveText(
      'Lesson 6 of 9 · CLAUDE.md Hierarchy, Settings & Path Rules'
    );
    await expect(page.getByTestId('primary-action-cta')).toHaveAttribute(
      'href',
      '/lessons/topic-3-1-lesson-2'
    );
    await expect(page.getByTestId('primary-action-cta')).toHaveText('Continue lesson');
    await expect(page.getByTestId('topic-lesson-count-topic-1-1')).toHaveText('1 / 1 lesson');
    await expect(page.getByTestId('topic-lesson-count-topic-1-2')).toHaveText('1 / 2 lessons');
    await expect(page.getByTestId('topic-in-progress-topic-1-2')).toContainText('1 in progress');

    // 4. Open Topic 1.2 detail -> verify live statuses + unlocked Mid/End split Topic Tests
    await page.getByTestId('topic-link-topic-1-2').click();
    await expect(page).toHaveURL(/\/topics\/topic-1-2$/);
    await auditPageChromeLayoutAndContrast(page);
    await assertKeyboardFocusVisible(page);

    await expect(page.getByTestId('topic-lesson-status-topic-1-2-lesson-1')).toHaveText('Completed');
    await expect(page.getByTestId('topic-lesson-status-topic-1-2-lesson-2')).toHaveText(
      'In progress'
    );
    await expect(page.getByTestId('topic-lesson-link-topic-1-2-lesson-1')).toHaveAttribute(
      'href',
      '/lessons/topic-1-2-lesson-1'
    );
    await expect(page.getByTestId('topic-lesson-link-topic-1-2-lesson-2')).toHaveAttribute(
      'href',
      '/lessons/topic-1-2-lesson-2'
    );

    await expect(page.getByTestId('topic-test-split-badge-tt-1-2-mid')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-split-badge-tt-1-2-end')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-tt-1-2-mid')).toContainText('Topic test 1 of 2');
    await expect(page.getByTestId('topic-test-tt-1-2-end')).toContainText('Topic test 2 of 2');
    await expect(page.getByTestId('topic-test-link-tt-1-2-mid')).toHaveAttribute(
      'href',
      '/topics/topic-1-2/tests/tt-1-2-mid'
    );
    await expect(page.getByTestId('topic-test-link-tt-1-2-end')).toHaveAttribute(
      'href',
      '/topics/topic-1-2/tests/tt-1-2-end'
    );

    // 5. Verify numbered two-test Topics render cleanly on Topic 3.1 and Topic 4.2 without Mid/End badges
    await page.goto('/topics/topic-3-1');
    await auditPageChromeLayoutAndContrast(page);
    await expect(page.getByTestId('topic-lesson-status-topic-3-1-lesson-1')).toHaveText(
      'Not started'
    );
    await expect(page.getByTestId('topic-lesson-status-topic-3-1-lesson-2')).toHaveText(
      'In progress'
    );
    await expect(page.getByTestId('topic-test-split-badge-tt-3-1-mid')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-split-badge-tt-3-1-end')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-tt-3-1-mid')).toContainText('Topic test 1 of 2');
    await expect(page.getByTestId('topic-test-tt-3-1-end')).toContainText('Topic test 2 of 2');

    await page.goto('/topics/topic-4-2');
    await auditPageChromeLayoutAndContrast(page);
    await expect(page.getByTestId('topic-lesson-status-topic-4-2-lesson-1')).toHaveText(
      'Not started'
    );
    await expect(page.getByTestId('topic-test-split-badge-tt-4-2-mid')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-split-badge-tt-4-2-end')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-tt-4-2-mid')).toContainText('Topic test 1 of 2');
    await expect(page.getByTestId('topic-test-tt-4-2-end')).toContainText('Topic test 2 of 2');
    await expect(page.getByTestId('topic-test-link-tt-4-2-mid')).toHaveAttribute(
      'href',
      '/topics/topic-4-2/tests/tt-4-2-mid'
    );
    await expect(page.getByTestId('topic-test-link-tt-4-2-end')).toHaveAttribute(
      'href',
      '/topics/topic-4-2/tests/tt-4-2-end'
    );
  });
});
