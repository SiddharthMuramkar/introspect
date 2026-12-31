import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { parse as parseYaml } from 'yaml';
import { createUnpooledPool } from '@/lib/db/pool';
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
  // 1. Adaptive Apple Paper Light / Obsidian Slate Dark canvas token
  const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(['rgb(245, 245, 247)', 'rgb(15, 17, 21)']).toContain(bodyBg);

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

  test('keeps /course/overview public for visitors while redirecting /topics/[topicId] to /sign-in with returnTo', async ({
    request,
  }) => {
    const overviewRes = await request.get('/course/overview', { maxRedirects: 0 });
    expect(overviewRes.status()).toBe(200);

    const topicRes = await request.get('/topics/topic-1-2', { maxRedirects: 0 });
    expect([302, 303, 307]).toContain(topicRes.status());
    expect(decodeURIComponent(topicRes.headers()['location'] ?? '')).toContain(
      '/sign-in?returnTo=/topics/topic-1-2'
    );
  });

  test('renders Course Home (5 folded rows, live progress prioritization, zero-network toggle), About the exam, and Topic Detail (Mid/End split tests) with WCAG AA contrast & keyboard focus', async ({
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

    // 1. Course Home (/course) — brand-new learner state with folded Exam Domain rows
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

    // "Your course" header shows total lesson count with always-visible 0% progress bar track
    await expect(page.locator('#exam-domains-heading')).toHaveText('Your course');
    await expect(page.getByTestId('course-lesson-totals')).toHaveText('9 lessons');
    await expect(page.getByTestId('course-progress-bar')).toBeVisible();
    await expect(page.getByTestId('course-progress-bar')).toHaveAttribute('aria-valuenow', '0');
    await expect(page.getByTestId('course-progress-bar')).toHaveAttribute('aria-valuemax', '9');

    // Five native <details> rows: ONLY Domain 1 starts open; Domains 2..5 start closed
    await expect(page.getByTestId('exam-domain-d1')).toHaveJSProperty('open', true);
    for (const closedDomainId of ['d2', 'd3', 'd4', 'd5']) {
      await expect(page.getByTestId(`exam-domain-${closedDomainId}`)).toHaveJSProperty(
        'open',
        false
      );
    }

    // Closed row status counts + plain line above official title
    await expect(page.getByTestId('exam-domain-plain-line-d1')).toHaveText(
      'How agents work, alone and in teams'
    );
    await expect(page.getByTestId('exam-domain-official-title-d1')).toHaveText(
      'Agentic Architecture & Orchestration'
    );
    await expect(page.getByTestId('exam-domain-status-d1')).toHaveText('3 lessons');
    await expect(page.getByTestId('exam-domain-status-d2')).toHaveText('1 lesson');

    // Visible link count in <main> for the 9-lesson multi-domain fixture:
    // 1 hero CTA + 2 D1 topics + 3 D1 lessons + 3 D1 topic tests + 1 Mock exams row = 10
    await expect(page.locator('main a:visible')).toHaveCount(10);

    // Height budget: <= 2.5 screens at 1280x800, <= 3 screens at 390x844
    const initialMetrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }));
    const maxScreens = initialMetrics.viewportWidth >= 1024 ? 2.5 : 3;
    expect(initialMetrics.scrollHeight).toBeLessThanOrEqual(
      initialMetrics.viewportHeight * maxScreens
    );

    // Next lesson highlighted and marked "Next"; single Mock exams row below (no 4 cards)
    await expect(page.getByTestId('course-lesson-link-topic-1-1-lesson-1')).toContainText(
      'Agentic Loop Architecture'
    );
    await expect(page.getByTestId('lesson-status-topic-1-1-lesson-1')).toHaveText('Next');
    await expect(page.getByTestId('course-home-all-mocks-link')).toHaveAttribute('href', '/mocks');
    await expect(page.getByTestId('course-home-all-mocks-link')).toContainText(
      "Four full-length practice exams, for when you've done the lessons"
    );
    await expect(page.locator('[data-testid^="mock-exam-link-"]')).toHaveCount(0);

    // Opening a closed Exam Domain row makes ZERO network requests
    const toggleRequests: string[] = [];
    const onRequest = (req: { url: () => string }) => toggleRequests.push(req.url());
    page.on('request', onRequest);
    await expect(page.getByTestId('topic-link-topic-2-1')).toBeHidden();
    await page.getByTestId('exam-domain-summary-d2').click();
    await expect(page.getByTestId('exam-domain-d2')).toHaveJSProperty('open', true);
    await expect(page.getByTestId('topic-link-topic-2-1')).toBeVisible();
    await page.getByTestId('exam-domain-summary-d2').click();
    await expect(page.getByTestId('exam-domain-d2')).toHaveJSProperty('open', false);
    page.off('request', onRequest);
    expect(toggleRequests).toEqual([]);

    // Copy hygiene: zero "Not started", zero banned v1 terms, zero "Course Home"
    const courseHomeText = (await page.locator('body').textContent()) ?? '';
    expect(courseHomeText).not.toContain('Course Home');
    expect(courseHomeText).not.toMatch(/not started/i);
    expect(courseHomeText).not.toContain('Task Statements 1.1–1.7');
    expect(courseHomeText).not.toContain('Topic Test slots covered');
    expect(courseHomeText).not.toContain('Every Topic, Lesson, and Topic Test is unlocked');
    expect(courseHomeText).not.toContain('(Mid · End)');
    expect(courseHomeText).not.toContain('Mock Exam 1');
    expect(courseHomeText).not.toContain('Customer Support Automation');
    expect(courseHomeText).not.toMatch(/\bD[1-5]\b/);
    expect((courseHomeText.match(/CCAR-F v1\.2/gi) ?? []).length).toBeLessThanOrEqual(1);

    // 2. Navigate to "About the exam" (/course/overview — Issue #85 folded Q&A + 7 details incl. #187/#188)
    await page.goto('/course/overview');
    await expect(page).toHaveURL(/\/course\/overview$/);
    await auditPageChromeLayoutAndContrast(page);
    await assertKeyboardFocusVisible(page);

    const overviewText = (await page.locator('body').textContent()) ?? '';
    expect((overviewText.match(/CCAR-F v1\.2/gi) ?? []).length).toBeLessThanOrEqual(1);
    expect(overviewText).not.toMatch(/\bD[1-5]\b/);
    expect(overviewText).not.toContain('§');

    await expect(page.getByTestId('course-overview-hero')).toContainText(/About the exam/i);
    await expect(page.getByTestId('overview-exam-qa')).toContainText('60 multiple-choice questions');
    await expect(page.getByTestId('overview-exam-qa')).toContainText('120 minutes');
    await expect(page.getByTestId('overview-exam-qa')).toContainText('720 out of 1000');

    // 5 closed <details> when synthetic seed omits exam_words & guide_differences (#224)
    const overviewDetails = page.locator('main details');
    await expect(overviewDetails).toHaveCount(5);
    for (let i = 0; i < 5; i += 1) {
      await expect(overviewDetails.nth(i)).toHaveJSProperty('open', false);
    }

    await page.getByText('The five areas and how much each counts').click();
    await expect(page.getByTestId('overview-domain-weight-d1')).toHaveText('27% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d2')).toHaveText('18% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d3')).toHaveText('20% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d4')).toHaveText('20% of the exam');
    await expect(page.getByTestId('overview-domain-weight-d5')).toHaveText('15% of the exam');

    await page.getByText('All 30 exam objectives').click();
    await expect(page.getByTestId('overview-section-objectives')).toContainText('Exam objective 1.1');

    await page.getByText("What isn't on the exam").click();
    await expect(page.getByTestId('overview-exclusions')).toContainText(/Bedrock/i);
    await expect(page.getByTestId('overview-exclusions')).toContainText(/Vertex AI/i);
    await expect(page.getByTestId('overview-exclusions')).toContainText(/CCAR-P/);

    await page.getByText('How we score your practice').click();
    await expect(page.getByTestId('overview-scoring-vs-mastery')).toContainText('720/1000');
    await expect(page.getByTestId('overview-scoring-vs-mastery')).toContainText('80%');

    await page.getByText('Booking, fees and retakes').click();
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText(/Claude Partner Network/i);
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText(/Pearson VUE/i);
    await expect(page.getByTestId('overview-cpn-pearson')).toContainText(/automatic refund/i);

    // 3. Seed live learner lesson_progress -> verify Course Home opens ONLY Domain 3 & updates progress bar + counts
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

    // Most recently updated in_progress Lesson is topic-3-1-lesson-2 -> ONLY Domain 3 opens!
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

    await expect(page.getByTestId('course-lesson-totals')).toHaveText('2 of 9 lessons done');
    await expect(page.getByTestId('course-progress-bar')).toBeVisible();
    await expect(page.getByTestId('course-progress-bar')).toHaveAttribute('aria-valuenow', '2');
    await expect(page.getByTestId('course-progress-bar')).toHaveAttribute('aria-valuemax', '9');

    await expect(page.getByTestId('exam-domain-d3')).toHaveJSProperty('open', true);
    for (const closedDomainId of ['d1', 'd2', 'd4', 'd5']) {
      await expect(page.getByTestId(`exam-domain-${closedDomainId}`)).toHaveJSProperty(
        'open',
        false
      );
    }
    await expect(page.getByTestId('exam-domain-status-d1')).toHaveText('2 of 3 done');
    await expect(page.getByTestId('lesson-status-topic-3-1-lesson-2')).toHaveText(
      'Next · In progress'
    );

    // 4. Open closed Domain 1 row first (AC #8), then open Topic 1.2 detail
    await expect(page.getByTestId('topic-link-topic-1-2')).toBeHidden();
    await page.getByTestId('exam-domain-summary-d1').click();
    await expect(page.getByTestId('exam-domain-d1')).toHaveJSProperty('open', true);
    await expect(page.getByTestId('topic-link-topic-1-2')).toBeVisible();
    await expect(page.getByTestId('lesson-status-topic-1-1-lesson-1')).toContainText('Completed');
    await expect(page.getByTestId('lesson-status-topic-1-2-lesson-2')).toHaveText('In progress');

    await page.getByTestId('topic-link-topic-1-2').click();
    await expect(page).toHaveURL(/\/topics\/topic-1-2$/);
    await auditPageChromeLayoutAndContrast(page);
    await assertKeyboardFocusVisible(page);

    await expect(page.getByTestId('topic-detail-summary')).toHaveText('1 of 2 lessons done');
    await expect(page.getByTestId('topic-primary-cta')).toHaveText('Continue lesson');
    await expect(page.getByTestId('topic-primary-cta')).toHaveAttribute(
      'href',
      '/lessons/topic-1-2-lesson-2'
    );
    await expect(page.getByTestId('lesson-status-topic-1-2-lesson-1')).toContainText('Completed');
    await expect(page.getByTestId('lesson-status-topic-1-2-lesson-2')).toHaveText(
      'Next · In progress'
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
    await expect(page.getByTestId('topic-content-test-tt-1-2-mid')).toContainText(
      'Topic test 1 of 2'
    );
    await expect(page.getByTestId('topic-content-test-tt-1-2-end')).toContainText(
      'Topic test 2 of 2'
    );
    await expect(page.getByTestId('topic-test-link-tt-1-2-mid')).toHaveAttribute(
      'href',
      '/topics/topic-1-2/tests/tt-1-2-mid'
    );
    await expect(page.getByTestId('topic-test-link-tt-1-2-end')).toHaveAttribute(
      'href',
      '/topics/topic-1-2/tests/tt-1-2-end'
    );
    await expect(page.getByTestId('topic-past-attempts-section')).toHaveCount(0);
    await expect(page.getByTestId('topic-exam-expects')).toHaveJSProperty('open', false);
    await page.getByTestId('topic-exam-expects-summary').click();
    await expect(page.getByTestId('topic-exam-expects')).toHaveJSProperty('open', true);
    await expect(page.getByTestId('topic-exam-expects')).toContainText(
      'Orchestrate multi-agent systems with coordinator-subagent patterns'
    );

    // 5. Verify numbered two-test Topics render cleanly on Topic 3.1 and Topic 4.2 without Mid/End badges or "Not started"
    await page.goto('/topics/topic-3-1');
    await auditPageChromeLayoutAndContrast(page);
    await expect(page.getByTestId('topic-primary-cta')).toHaveText('Continue lesson');
    await expect(page.getByTestId('lesson-status-topic-3-1-lesson-1')).toHaveCount(0);
    await expect(page.getByTestId('lesson-status-topic-3-1-lesson-2')).toHaveText(
      'Next · In progress'
    );
    await expect(page.getByTestId('topic-test-split-badge-tt-3-1-mid')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-split-badge-tt-3-1-end')).toHaveCount(0);
    await expect(page.getByTestId('topic-content-test-tt-3-1-mid')).toContainText(
      'Topic test 1 of 2'
    );
    await expect(page.getByTestId('topic-content-test-tt-3-1-end')).toContainText(
      'Topic test 2 of 2'
    );

    await page.goto('/topics/topic-4-2');
    await auditPageChromeLayoutAndContrast(page);
    await expect(page.getByTestId('topic-detail-summary')).toHaveText('2 lessons and 2 tests');
    await expect(page.getByTestId('topic-primary-cta')).toHaveText('Start lesson');
    await expect(page.getByTestId('lesson-status-topic-4-2-lesson-1')).toHaveText('Next');
    await expect(page.getByTestId('lesson-status-topic-4-2-lesson-2')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-split-badge-tt-4-2-mid')).toHaveCount(0);
    await expect(page.getByTestId('topic-test-split-badge-tt-4-2-end')).toHaveCount(0);
    await expect(page.getByTestId('topic-content-test-tt-4-2-mid')).toContainText(
      'Topic test 1 of 2'
    );
    await expect(page.getByTestId('topic-content-test-tt-4-2-end')).toContainText(
      'Topic test 2 of 2'
    );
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

async function seedFull38LessonCourseShape(releaseId: string, namespace: string): Promise<void> {
  const contentDir = path.resolve(process.cwd(), 'content');
  const syllabus = parseYaml(fs.readFileSync(path.join(contentDir, 'syllabus.yaml'), 'utf8')) as {
    exam_domains: Array<{
      domain_id: string;
      title: string;
      weight_percent: number;
      display_order: number;
    }>;
    task_statements: Array<{
      task_statement_id: string;
      domain_id: string;
      title: string;
      description: string;
      is_v1_2_addition: boolean;
      display_order: number;
    }>;
    topics: Array<{
      topic_id: string;
      domain_id: string;
      title: string;
      learner_title?: string;
      summary: string;
      task_statement_ids: string[];
      display_order: number;
    }>;
  };
  const manifest = parseYaml(
    fs.readFileSync(path.join(contentDir, 'release-manifest.yaml'), 'utf8')
  ) as { lessons: string[]; topic_tests: string[] };

  const sha = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
  const pool = await createUnpooledPool(TEST_DB_URL);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existing = await client.query<{ id: string }>(
      `SELECT id FROM content_releases WHERE id = $1`,
      [releaseId]
    );

    if (existing.rows.length === 0) {
      await client.query(
        `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
         VALUES ($1, $2, 'v1.2-e2e-full38-course', 'published', '{}'::jsonb, 'e2e-t82')`,
        [releaseId, sha(`e2e-t82:${releaseId}`)]
      );
      await client.query(
        `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
         VALUES ($1, $2, '2026-12-25')
         ON CONFLICT (content_release_id, pinecone_namespace) DO NOTHING`,
        [releaseId, namespace]
      );

      const topicLearnerTitles: Record<string, string> = {};
      for (const topic of syllabus.topics) {
        if (topic.learner_title) {
          topicLearnerTitles[topic.topic_id] = topic.learner_title;
        }
      }

      await client.query(
        `INSERT INTO courses (
           content_release_id, course_id, title, exam_code, exam_guide_version, summary,
           out_of_scope_rules_json, metadata_json
         ) VALUES ($1, 'ccar-f-v1.2', 'Claude Certified Architect – Foundations (CCAR-F v1.2)',
                   'CCA-F', '1.2', 'Full 38-lesson course.', '[]'::jsonb, $2::jsonb)`,
        [releaseId, JSON.stringify({ topic_learner_titles: topicLearnerTitles })]
      );

      for (const d of syllabus.exam_domains) {
        await client.query(
          `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
           VALUES ($1, $2, 'ccar-f-v1.2', $3, $4, $5)`,
          [releaseId, d.domain_id, d.title, d.weight_percent, d.display_order]
        );
      }

      for (const ts of syllabus.task_statements) {
        await client.query(
          `INSERT INTO task_statements (
             content_release_id, task_statement_id, domain_id, title, description,
             exam_guide_version, is_v1_2_addition, display_order
           ) VALUES ($1, $2, $3, $4, $5, '1.2', $6, $7)`,
          [
            releaseId,
            ts.task_statement_id,
            ts.domain_id,
            ts.title,
            ts.description,
            Boolean(ts.is_v1_2_addition),
            ts.display_order,
          ]
        );
      }

      for (const t of syllabus.topics) {
        await client.query(
          `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [releaseId, t.topic_id, t.domain_id, t.title, t.summary, t.display_order]
        );
        for (let i = 0; i < t.task_statement_ids.length; i += 1) {
          await client.query(
            `INSERT INTO topic_task_statements (content_release_id, topic_id, task_statement_id, display_order)
             VALUES ($1, $2, $3, $4)`,
            [releaseId, t.topic_id, t.task_statement_ids[i], i + 1]
          );
        }
      }

      for (const relPath of manifest.lessons) {
        const lesson = parseYaml(fs.readFileSync(path.join(contentDir, relPath), 'utf8')) as {
          lesson_id: string;
          topic_id: string;
          title: string;
          learner_title?: string;
          slug?: string;
          display_order?: number;
          is_lab?: boolean;
        };
        const blueprint = {
          lesson_id: lesson.lesson_id,
          topic_id: lesson.topic_id,
          title: lesson.title,
          learner_title: lesson.learner_title ?? null,
        };
        await client.query(
          `INSERT INTO lessons (
             content_release_id, lesson_id, topic_id, title, slug,
             display_order, is_lab, blueprint_json, content_sha256
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
          [
            releaseId,
            lesson.lesson_id,
            lesson.topic_id,
            lesson.title,
            lesson.slug ?? lesson.lesson_id,
            lesson.display_order ?? 1,
            Boolean(lesson.is_lab),
            JSON.stringify(blueprint),
            sha(JSON.stringify(blueprint)),
          ]
        );
      }

      for (const rawEntry of manifest.topic_tests) {
        const formId = path.basename(rawEntry, '.yaml');
        const m = /^tt-(\d+)-(\d+)-(mid|end)$/.exec(formId);
        if (!m) continue;
        const topicId = `topic-${m[1]}-${m[2]}`;
        const formRole = m[3] === 'mid' ? 'mid_topic' : 'end_of_topic';
        await client.query(
          `INSERT INTO assessment_forms (
             content_release_id, form_id, form_kind, stable_form_id, topic_id,
             title, slug, time_limit_seconds, display_order, form_role, description
           ) VALUES ($1, $2, 'topic_test', $2, $3, $2, $2, NULL, $4, $5, '')`,
          [releaseId, formId, topicId, formRole === 'mid_topic' ? 1 : 2, formRole]
        );
      }
    }

    await client.query(
      `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, activated_by, activated_at)
       VALUES (1, $1, $2, 'e2e-t82', now())
       ON CONFLICT (singleton_id) DO UPDATE
         SET content_release_id = EXCLUDED.content_release_id,
             pinecone_namespace = EXCLUDED.pinecone_namespace,
             activated_by = EXCLUDED.activated_by,
             activated_at = now()`,
      [releaseId, namespace]
    );
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

test.describe('Issue #82 — Full 38-lesson / 22-topic-test release folded Course page budget & 21 visible links', () => {
  const FULL38_COURSE_RELEASE_ID = 'rel-e2e-t82-full38-course-v1';
  const FULL38_COURSE_NAMESPACE = 'ns-e2e-t82-full38-course-v1';

  test.beforeAll(async () => {
    await seedFull38LessonCourseShape(FULL38_COURSE_RELEASE_ID, FULL38_COURSE_NAMESPACE);
  });

  test('opens on the full 38-lesson / 22-test release with 21 visible links in <main>, <= 2.5 screens desktop / <= 3 screens mobile, and zero network requests on row toggle', async ({
    page,
  }, testInfo) => {
    const learnerKey = `wos_e2e_t82_full38_${testInfo.project.name}_${Date.now()}`;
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

    await page.goto('/course');
    await auditPageChromeLayoutAndContrast(page);

    // 1. Only Domain 1 open; Domains 2..5 closed
    await expect(page.getByTestId('exam-domain-d1')).toHaveJSProperty('open', true);
    for (const dId of ['d2', 'd3', 'd4', 'd5']) {
      await expect(page.getByTestId(`exam-domain-${dId}`)).toHaveJSProperty('open', false);
    }

    // 2. "Your course" + "38 lessons", always-visible 0% progress bar track, zero "Not started"
    await expect(page.getByTestId('course-lesson-totals')).toHaveText('38 lessons');
    await expect(page.getByTestId('course-progress-bar')).toBeVisible();
    await expect(page.getByTestId('course-progress-bar')).toHaveAttribute('aria-valuenow', '0');
    await expect(page.getByTestId('course-progress-bar')).toHaveAttribute('aria-valuemax', '38');
    const bodyText = (await page.locator('body').textContent()) ?? '';
    expect(bodyText).not.toMatch(/not started/i);

    // 3. Issue #82 AC #2: EXACTLY 21 visible links inside <main>
    //    1 hero CTA + 4 D1 Topics + 10 D1 Lessons + 5 D1 Topic Tests + 1 Mock exams row = 21
    await expect(page.locator('main a:visible')).toHaveCount(21);

    // 4. Issue #82 AC #1: Height <= 2.5 screens at 1280x800 (<= 2000px) & <= 3 screens at 390x844 (<= 2532px)
    const metrics = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }));
    const maxScreens = metrics.viewportWidth >= 1024 ? 2.5 : 3;
    expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.viewportHeight * maxScreens);

    // 5. Issue #82 AC #4: Toggling closed rows makes ZERO network requests
    const toggleRequests: string[] = [];
    const onRequest = (req: { url: () => string }) => toggleRequests.push(req.url());
    page.on('request', onRequest);
    await page.getByTestId('exam-domain-summary-d2').click();
    await expect(page.getByTestId('exam-domain-d2')).toHaveJSProperty('open', true);
    await expect(page.getByTestId('topic-link-topic-2-1')).toBeVisible();
    await page.getByTestId('exam-domain-summary-d2').click();
    await expect(page.getByTestId('exam-domain-d2')).toHaveJSProperty('open', false);
    page.off('request', onRequest);
    expect(toggleRequests).toEqual([]);

    // 6. Issue #83 AC #1: New learner on a 3-lesson, 2-test Topic (/topics/topic-1-2) fits in <= 1 screen at 1280x800 (excluding footer)
    await page.getByTestId('topic-link-topic-1-2').click();
    await expect(page).toHaveURL(/\/topics\/topic-1-2$/);
    await auditPageChromeLayoutAndContrast(page);

    await expect(page.getByTestId('topic-detail-summary')).toHaveText('3 lessons and 2 tests');
    await expect(page.getByTestId('topic-primary-cta')).toHaveText('Start lesson');
    await expect(page.getByTestId('topic-primary-cta')).toHaveAttribute(
      'href',
      '/lessons/topic-1-2-lesson-1'
    );
    await expect(page.getByTestId('lesson-status-topic-1-2-lesson-1')).toHaveText('Next');
    await expect(page.getByTestId('topic-past-attempts-section')).toHaveCount(0);
    await expect(page.getByTestId('topic-exam-expects')).toHaveJSProperty('open', false);

    const topicMainText = (await page.locator('main').textContent()) ?? '';
    expect(topicMainText).not.toMatch(/not started/i);
    expect(topicMainText).not.toContain('AgentDefinition');
    expect(topicMainText).not.toContain('About the exam');

    const topicMetrics = await page.evaluate(() => {
      const main = document.querySelector('main');
      const mainBottom = main
        ? Math.ceil(main.getBoundingClientRect().bottom + window.scrollY)
        : Number.POSITIVE_INFINITY;
      return {
        mainBottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    });
    if (topicMetrics.viewportWidth >= 1024) {
      expect(topicMetrics.mainBottom).toBeLessThanOrEqual(topicMetrics.viewportHeight);
    }

    // Unknown Topic still renders not-found page (404)
    const missingTopicRes = await page.goto('/topics/topic-does-not-exist');
    expect(missingTopicRes?.status()).toBe(404);
  });
});
