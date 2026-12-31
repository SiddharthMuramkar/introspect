import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

import { textContrast } from './helpers/text-contrast';
import { expectWidgetTextReflow } from './helpers/widget-reflow';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_164_RELEASE_PREFIX = 'rel-e2e-164-change-a-fact';
const E2E_164_NAMESPACE = 'ns-e2e-164-change-a-fact';
const STEP_3_URL = '/lessons/topic-2-2-lesson-1?step=3';

async function createPublicLessonsFixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-164-'));

  const syllabus = parseYaml(
    await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as Record<string, unknown>;
  await fs.writeFile(
    path.join(dir, 'syllabus.yaml'),
    stringifyYaml({ ...syllabus, syllabus_scope: 'subset' }),
    'utf8'
  );
  await fs.cp(path.join(PUBLIC_CONTENT_DIR, 'lessons'), path.join(dir, 'lessons'), {
    recursive: true,
  });
  await fs.cp(path.join(PUBLIC_CONTENT_DIR, 'assets'), path.join(dir, 'assets'), {
    recursive: true,
  });
  await fs.cp(path.join(MILESTONE_1_DIR, 'topic-tests'), path.join(dir, 'topic-tests'), {
    recursive: true,
  });
  await fs.cp(path.join(MILESTONE_1_DIR, 'mock-exams'), path.join(dir, 'mock-exams'), {
    recursive: true,
  });

  const prodManifest = parseYaml(
    await fs.readFile(path.join(PUBLIC_CONTENT_DIR, 'release-manifest.yaml'), 'utf8')
  ) as {
    version_label: string;
    corpus_version?: string;
    lessons: string[];
    widget_assets: string[];
  };

  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: `${prodManifest.version_label}-e2e-164`,
      pinecone_namespace: E2E_164_NAMESPACE,
      corpus_version: prodManifest.corpus_version ?? '2026-12-28',
      syllabus: 'syllabus.yaml',
      lessons: prodManifest.lessons,
      widget_assets: prodManifest.widget_assets,
      topic_tests: ['topic-tests/tt-1-3-end.yaml'],
      mock_exams: ['mock-exams/mock-1-fixture/manifest.yaml'],
      approvals: 'approvals.yaml',
    }),
    'utf8'
  );
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const m1Approvals = parseYaml(
    await fs.readFile(path.join(MILESTONE_1_DIR, 'approvals.yaml'), 'utf8')
  ) as { approvals: Array<Record<string, unknown>> };

  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({
      schema_version: 1,
      approvals: [
        ...loaded.lessons.map((bundle) => ({
          target_type: 'lesson',
          target_id: bundle.lesson.lesson_id,
          content_sha256: computeLessonBundleSha256(
            bundle.lesson as unknown as Record<string, unknown>,
            bundle.assets.map((a) => a.asset)
          ),
          approved_by: 'e2e-164@introspect.test',
          approved_at: '2026-12-28T00:00:00Z',
          adjudications: [],
        })),
        ...m1Approvals.approvals.filter((a) => a.target_type !== 'lesson'),
      ],
    }),
    'utf8'
  );

  return {
    dir,
    manifestHash: loaded.manifestHash,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

async function authenticateLearner(page: Page, workosUserId: string): Promise<void> {
  await page.goto('/');
  const status = await page.evaluate(async (uid) => {
    const res = await fetch('/auth/test-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
    });
    return res.status;
  }, workosUserId);
  expect(status).toBe(200);
}

async function openStep3(page: Page): Promise<Locator> {
  await page.goto(STEP_3_URL);
  const widget = page.getByTestId('what-if-lab-widget');
  await expect(widget).toBeVisible({ timeout: 20_000 });
  return widget;
}

async function waitForLabIdle(widget: Locator): Promise<void> {
  await expect(widget).not.toHaveAttribute('data-lab-busy', 'true', { timeout: 10_000 });
}

async function waitTwoFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
}

test.describe('Ticket #164 — What-if Lab, change a fact (Lesson 2.2.1 Step 3)', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createPublicLessonsFixture();
    fixtureCleanup = fixture.cleanup;
    const releaseId = `${E2E_164_RELEASE_PREFIX}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_164_NAMESPACE,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-164',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_164_NAMESPACE,
      actor: 'e2e-164',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('1. full mouse walkthrough across find, all 4 rounds, free play, and Reset', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_164_mouse_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep3(page);

    // No outer .panel wrapper (avoids nested panels), no Quick check header, never show internal form/kind names
    await expect(widget).not.toHaveClass(/\bpanel\b/);
    await expect(widget).not.toContainText('Quick check');
    await expect(widget).not.toContainText("Doesn't count towards your score");
    await expect(widget.locator('h3')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('What-if Lab');
    await expect(page.locator('body')).not.toContainText('Request Lab');

    // "Next step" works at any time, including before interacting
    await expect(page.getByTestId('step-next-button')).toBeEnabled();

    // Opening state ("find")
    await expect(widget.getByTestId('lab-goal')).toHaveText('Click the sentence that decides.');
    const sentenceGroup = widget.locator('[role="radiogroup"][aria-label="Case sentences"]');
    await expect(sentenceGroup.locator('[data-testid^="lab-card-"]')).toHaveCount(5);
    await expect(widget.getByTestId('lab-card-reader')).toContainText(
      'A reader asks for books about owls.'
    );
    await expect(widget.getByTestId('lab-card-action')).toContainText(
      'Claude searches the catalogue.'
    );
    await expect(widget.getByTestId('lab-card-search')).toContainText(
      'The search stopped early.'
    );
    await expect(widget.getByTestId('lab-card-found')).toContainText('It found no book.');
    await expect(widget.getByTestId('lab-card-reply_size')).toContainText(
      'One reply holds 50 books.'
    );

    const answerA = widget.getByTestId('lab-card-answer-retry');
    const answerB = widget.getByTestId('lab-card-answer-empty');
    const answerC = widget.getByTestId('lab-card-answer-full');
    const answerD = widget.getByTestId('lab-card-answer-part');
    await expect(answerA).toHaveAttribute('data-result', 'right');
    await expect(answerA).toContainText('Best answer now');
    await expect(answerB).not.toHaveAttribute('data-result', /.+/);
    await expect(answerC).not.toHaveAttribute('data-result', /.+/);
    await expect(answerD).not.toHaveAttribute('data-result', /.+/);
    for (const ans of [answerA, answerB, answerC, answerD]) {
      await expect(ans.locator('input[type="radio"]')).toBeDisabled();
    }

    await expectWidgetTextReflow(widget);

    await expect(widget.getByText('Read only during this step')).toBeVisible();
    expect(await textContrast(answerB.getByText('A success with an empty list'))).toBeGreaterThanOrEqual(4.5);

    await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-summary')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);
    await expect(widget.getByTestId('lab-next-button')).toBeDisabled();
    await expect(widget.getByTestId('lab-reset-button')).toBeEnabled();

    // Phase 1 ("find"): wrong sentence -> wrong feedback, Ask about this appears, Next stays disabled
    await widget.getByTestId('lab-card-reader').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
    await expect(widget.getByTestId('lab-feedback')).toContainText('Not quite.');
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();
    await expect(widget.getByTestId('lab-next-button')).toBeDisabled();

    // Phase 1 ("find"): deciding sentence -> right feedback, A stays Best answer now, Next enabled
    await widget.getByTestId('lab-card-search').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-feedback')).toContainText('Correct.');
    await expect(answerA).toHaveAttribute('data-result', 'right');
    await expect(answerA).toContainText('Best answer now');
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();
    await expect(sentenceGroup.locator('input:not(:disabled)')).toHaveCount(0);

    // R0 ("switch" -> B): plain non-facts + 3 switchable fact groups
    await widget.getByTestId('lab-next-button').click();
    await expect(widget.getByTestId('lab-goal')).toContainText('B becomes the best answer');
    await expect(widget.getByTestId('lab-card-reader')).toHaveCount(0);
    await expect(widget.getByTestId('lab-card-action')).toHaveCount(0);
    await expect(widget).toContainText('A reader asks for books about owls.');
    await expect(widget).toContainText('Claude searches the catalogue.');
    const factGroups = widget.locator('[role="radiogroup"][aria-label^="Fact: "]');
    await expect(factGroups).toHaveCount(3);
    await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);
    await expect(widget.getByTestId('lab-next-button')).toBeDisabled();

    // R0 wrong switch -> manual revert clears lab-feedback
    await widget.getByTestId('lab-card-found-other').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
    await expect(answerA).toContainText('Best answer now');
    await widget.getByTestId('lab-card-found-start').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);
    await expect(widget.getByTestId('lab-card-found-start').locator('input')).toBeChecked();

    // R0 auto-revert: wrong switch found -> other, then reply_size -> other auto-reverts found
    await widget.getByTestId('lab-card-found-other').click();
    await expect(widget.getByTestId('lab-card-found-other').locator('input')).toBeChecked();
    await widget.getByTestId('lab-card-reply_size-other').click();
    await expect(widget.getByTestId('lab-card-found-start').locator('input')).toBeChecked();
    await expect(widget.getByTestId('lab-card-reply_size-other').locator('input')).toBeChecked();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');

    // R0 solve (search -> other): auto-reverts reply_size -> start, moves Best answer now to B
    await widget.getByTestId('lab-card-search-other').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-feedback')).toContainText('Correct.');
    await expect(widget.getByTestId('lab-card-reply_size-start').locator('input')).toBeChecked();
    await expect(answerB).toHaveAttribute('data-result', 'right');
    await expect(answerB).toContainText('Best answer now');
    await expect(answerA).not.toHaveAttribute('data-result', /.+/);
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();

    // R1 ("trick", B stays best): widget flips reply_size to 200 books, hides tag, enables answers
    await widget.getByTestId('lab-next-button').click();
    await expect(widget.getByTestId('lab-goal')).toHaveText(
      'One reply now holds 200 books. Which answer is best now?'
    );
    await expect(widget.getByTestId('lab-card-reply_size-other').locator('input')).toBeChecked();
    await expect(factGroups.locator('input:not(:disabled)')).toHaveCount(0);
    await expect(widget.getByText('Locked for this question')).toBeVisible();
    const lockedFact = widget.getByTestId('lab-card-reply_size-start');
    expect(await textContrast(lockedFact.getByText('One reply holds 50 books.'))).toBeGreaterThanOrEqual(4.5);
    await expect(widget.locator('[data-result="right"]')).toHaveCount(0);
    for (const ans of [answerA, answerB, answerC, answerD]) {
      await expect(ans.locator('input[type="radio"]')).toBeEnabled();
    }
    await expect(widget.getByTestId('lab-next-button')).toBeDisabled();

    // Wrong pick C -> "Your selection" + wrong feedback while B regains "Best answer now", answers lock, Next enables
    await answerC.click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
    await expect(widget.getByTestId('lab-feedback')).toContainText('Not quite.');
    await expect(answerC).toHaveAttribute('data-result', 'wrong');
    await expect(answerC).toContainText('Your selection');
    await expect(answerB).toHaveAttribute('data-result', 'right');
    await expect(answerB).toContainText('Best answer now');
    for (const ans of [answerA, answerB, answerC, answerD]) {
      await expect(ans.locator('input[type="radio"]')).toBeDisabled();
    }
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();

    // R2 ("switch" -> C): solve found -> other
    await widget.getByTestId('lab-next-button').click();
    await expect(widget.getByTestId('lab-goal')).toContainText('C becomes the best answer');
    await expect(answerB).toContainText('Best answer now');
    await expect(answerC).not.toContainText('Your selection');
    await widget.getByTestId('lab-card-found-other').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
    await expect(answerC).toHaveAttribute('data-result', 'right');
    await expect(answerC).toContainText('Best answer now');
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();

    // R3 ("switch" -> D, last round): solve reply_size -> start immediately enters "free"
    await widget.getByTestId('lab-next-button').click();
    await expect(widget.getByTestId('lab-goal')).toContainText('D becomes the best answer');
    await widget.getByTestId('lab-card-reply_size-start').click();

    await expect(widget.getByTestId('lab-goal')).toHaveText('Now switch any fact you like.');
    await expect(widget.getByTestId('lab-next-button')).toHaveCount(0);
    await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);
    const resultBox = widget.getByTestId('lab-result');
    await expect(resultBox).toBeVisible();
    await expect(resultBox).toHaveAttribute('data-tone', 'neutral');
    await expect(resultBox).not.toContainText('Correct.');
    await expect(resultBox).not.toContainText('Not quite.');
    await expect(answerD).toHaveAttribute('data-result', 'right');
    await expect(answerD).toContainText('Best answer now');

    const summary = widget.getByTestId('lab-summary');
    await expect(summary).toBeVisible();
    await expect(summary.locator('li')).toHaveCount(4);
    await expect(summary).toContainText('A:');
    await expect(summary).toContainText('B:');
    await expect(summary).toContainText('C:');
    await expect(summary).toContainText('D:');

    // Free play: switching facts updates neutral lab-result and moves Best answer now freely
    const resultBeforeFreeSwitch = (await resultBox.innerText()).trim();
    await widget.getByTestId('lab-card-search-start').click();
    await expect(answerA).toHaveAttribute('data-result', 'right');
    await expect(answerA).toContainText('Best answer now');
    await expect(resultBox).toHaveAttribute('data-tone', 'neutral');
    await expect(resultBox).not.toHaveText(resultBeforeFreeSwitch);

    await widget.getByTestId('lab-card-search-other').click();
    await expect(answerD).toHaveAttribute('data-result', 'right');
    await widget.getByTestId('lab-card-found-start').click();
    await expect(answerB).toHaveAttribute('data-result', 'right');

    // "Next step" remains enabled throughout
    await expect(page.getByTestId('step-next-button')).toBeEnabled();

    // Reset returns to opening "find" state and hides lab-summary and lab-ask-button
    await widget.getByTestId('lab-reset-button').click();
    await expect(widget.getByTestId('lab-goal')).toHaveText('Click the sentence that decides.');
    await expect(widget.getByTestId('lab-summary')).toHaveCount(0);
    await expect(widget.getByTestId('lab-result')).toHaveCount(0);
    await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);
    await expect(widget.getByTestId('lab-next-button')).toBeVisible();
    await expect(widget.getByTestId('lab-next-button')).toBeDisabled();
    await expect(answerA).toHaveAttribute('data-result', 'right');
    await expect(answerA).toContainText('Best answer now');
    await expect(page.getByTestId('step-next-button')).toBeEnabled();
  });

  test('2. keyboard-only walkthrough: arrows move focus without POST, Space chooses, announcements and focus stay intact', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_164_kbd_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep3(page);

    let rpcPostCount = 0;
    const onRequest = (req: { method: () => string; url: () => string }) => {
      if (req.method() === 'POST' && req.url().includes('/api/a2ui/rpc')) {
        rpcPostCount += 1;
      }
    };
    page.on('request', onRequest);

    try {
      const announcement = widget.getByTestId('lab-announcement');

      // Focus sentence radiogroup and move with ArrowDown twice -> ZERO RPC POSTs!
      await widget.getByTestId('lab-card-reader').locator('input').focus();
      await page.keyboard.press('ArrowDown');
      await expect(widget.getByTestId('lab-card-action').locator('input')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(widget.getByTestId('lab-card-search').locator('input')).toBeFocused();
      await page.waitForTimeout(150);
      expect(rpcPostCount).toBe(0);
      await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);

      // Press Space to choose deciding sentence -> RPC fires, reply announced, focus moves to Next question
      await page.keyboard.press('Space');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right', {
        timeout: 10_000,
      });
      expect(rpcPostCount).toBe(1);
      const findReplyBody = (await widget.getByTestId('lab-feedback').innerText())
        .replace(/^Correct\.\s*/, '')
        .trim();
      await expect
        .poll(async () => ((await announcement.textContent()) ?? '').replace(/`/g, ''))
        .toContain(findReplyBody);
      await expect(announcement).toContainText('Correct.');
      await expect(widget.getByTestId('lab-next-button')).toBeFocused({ timeout: 5_000 });

      // Press Enter on Next question -> enters R0, focuses first enabled fact radio
      await page.keyboard.press('Enter');
      await expect(widget.getByTestId('lab-goal')).toContainText('B becomes the best answer', {
        timeout: 10_000,
      });
      await expect(widget.getByTestId('lab-card-search-start').locator('input')).toBeFocused({
        timeout: 5_000,
      });

      // ArrowRight inside fact radiogroup moves focus WITHOUT firing an RPC POST
      const countBeforeArrowRight = rpcPostCount;
      await page.keyboard.press('ArrowRight');
      await expect(widget.getByTestId('lab-card-search-other').locator('input')).toBeFocused();
      await page.waitForTimeout(150);
      expect(rpcPostCount).toBe(countBeforeArrowRight);

      // Press Space to switch fact -> solves R0, announces reply + "Best answer now", focuses Next question
      await page.keyboard.press('Space');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right', {
        timeout: 10_000,
      });
      const r0ReplyBody = (await widget.getByTestId('lab-feedback').innerText())
        .replace(/^Correct\.\s*/, '')
        .trim();
      await expect
        .poll(async () => ((await announcement.textContent()) ?? '').replace(/`/g, ''))
        .toContain(r0ReplyBody);
      await expect(announcement).toContainText('Correct.');
      await expect(announcement).toContainText('Best answer now: B, A success with an empty list');
      await expect(widget.getByTestId('lab-next-button')).toBeFocused({ timeout: 5_000 });

      // Advance to R1 ("trick") via Space -> focuses first enabled answer radio (A)
      await page.keyboard.press('Space');
      await expect(widget.getByTestId('lab-goal')).toHaveText(
        'One reply now holds 200 books. Which answer is best now?',
        { timeout: 10_000 }
      );
      await expect(widget.getByTestId('lab-card-answer-retry').locator('input')).toBeFocused({
        timeout: 5_000,
      });

      // ArrowDown moves to B without firing an RPC POST; Space picks B (right pick in trick!)
      const countBeforeAnswerArrow = rpcPostCount;
      await page.keyboard.press('ArrowDown');
      await expect(widget.getByTestId('lab-card-answer-empty').locator('input')).toBeFocused();
      await page.waitForTimeout(150);
      expect(rpcPostCount).toBe(countBeforeAnswerArrow);

      await page.keyboard.press('Space');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right', {
        timeout: 10_000,
      });
      await expect(widget).not.toContainText('Your selection');
      const r1ReplyBody = (await widget.getByTestId('lab-feedback').innerText())
        .replace(/^Correct\.\s*/, '')
        .trim();
      await expect
        .poll(async () => ((await announcement.textContent()) ?? '').replace(/`/g, ''))
        .toContain(r1ReplyBody);
      await expect(announcement).toContainText('Correct.');
      await expect(announcement).toContainText('Best answer now: B, A success with an empty list');
      await expect(widget.getByTestId('lab-next-button')).toBeFocused({ timeout: 5_000 });

      // Reset via keyboard -> returns focus inside widget onto first sentence radio
      await widget.getByTestId('lab-reset-button').focus();
      await page.keyboard.press('Enter');
      await expect(widget.getByTestId('lab-goal')).toHaveText('Click the sentence that decides.', {
        timeout: 10_000,
      });
      await expect(announcement).toContainText('Started again.');
      await expect(widget.getByTestId('lab-card-reader').locator('input')).toBeFocused({
        timeout: 5_000,
      });
    } finally {
      page.off('request', onRequest);
    }
  });

  test('3. reload persistence across find solved, R0 wrong switch, R1 pre-pick & post-pick, free play, and Reset', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await authenticateLearner(page, `wos_164_reload_${testInfo.project.name}_${Date.now()}`);
    let widget = await openStep3(page);

    // 1. find solved survives reload
    await widget.getByTestId('lab-card-search').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();
    await page.reload();
    widget = page.getByTestId('what-if-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();

    // 2. R0 wrong switch survives reload
    await widget.getByTestId('lab-next-button').click();
    await expect(widget.getByTestId('lab-goal')).toContainText('B becomes the best answer');
    await widget.getByTestId('lab-card-found-other').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-goal')).toContainText('B becomes the best answer');
    await expect(widget.getByTestId('lab-card-found-other').locator('input')).toBeChecked();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');

    // 3. R1 trick pre-pick survives reload
    await widget.getByTestId('lab-card-search-other').click();
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();
    await widget.getByTestId('lab-next-button').click();
    await expect(widget.getByTestId('lab-goal')).toHaveText(
      'One reply now holds 200 books. Which answer is best now?'
    );
    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-goal')).toHaveText(
      'One reply now holds 200 books. Which answer is best now?'
    );
    await expect(widget.locator('[data-result="right"]')).toHaveCount(0);
    await expect(widget.getByTestId('lab-card-answer-empty').locator('input')).toBeEnabled();

    // 4. R1 trick post-pick survives reload
    await widget.getByTestId('lab-card-answer-empty').click();
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();
    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
    await expect(widget.getByTestId('lab-card-answer-empty')).toHaveAttribute(
      'data-result',
      'right'
    );
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();

    // 5. free play with summary survives reload
    await widget.getByTestId('lab-next-button').click();
    await expect(widget.getByTestId('lab-goal')).toContainText('C becomes the best answer');
    await widget.getByTestId('lab-card-found-other').click();
    await expect(widget.getByTestId('lab-next-button')).toBeEnabled();
    await widget.getByTestId('lab-next-button').click();
    await expect(widget.getByTestId('lab-goal')).toContainText('D becomes the best answer');
    await widget.getByTestId('lab-card-reply_size-start').click();
    await expect(widget.getByTestId('lab-summary')).toBeVisible();
    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-goal')).toHaveText('Now switch any fact you like.');
    await expect(widget.getByTestId('lab-summary')).toBeVisible();
    await expect(widget.getByTestId('lab-summary').locator('li')).toHaveCount(4);
    await expect(widget.getByTestId('lab-result')).toHaveAttribute('data-tone', 'neutral');
    await expect(widget.getByTestId('lab-next-button')).toHaveCount(0);

    // 6. post-Reset survives reload
    await widget.getByTestId('lab-reset-button').click();
    await expect(widget.getByTestId('lab-goal')).toHaveText('Click the sentence that decides.');
    await page.reload();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-goal')).toHaveText('Click the sentence that decides.');
    await expect(widget.getByTestId('lab-summary')).toHaveCount(0);
    await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);
    await expect(widget.getByTestId('lab-next-button')).toBeDisabled();
  });

  test('4. two tabs: stale tab receives 409, shows refresh message, syncs to R0, and keeps focus inside widget', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_164_tabs_${testInfo.project.name}_${Date.now()}`);

    const widgetA = await openStep3(page);
    const tabB = await page.context().newPage();
    try {
      const widgetB = await openStep3(tabB);

      // tabA solves "find" and moves to R0
      await widgetA.getByTestId('lab-card-search').click();
      await expect(widgetA.getByTestId('lab-next-button')).toBeEnabled();
      await widgetA.getByTestId('lab-next-button').click();
      await expect(widgetA.getByTestId('lab-goal')).toContainText('B becomes the best answer');

      // tabB is still on stale "find" (actionCount 0): focus a sentence and press Space -> 409
      const conflictResponsePromise = tabB.waitForResponse(
        (res) => res.request().method() === 'POST' && res.url().includes('/api/a2ui/rpc'),
        { timeout: 10_000 }
      );
      await widgetB.getByTestId('lab-card-found').locator('input').focus();
      await tabB.keyboard.press('Space');

      const conflictResponse = await conflictResponsePromise;
      expect(conflictResponse.status()).toBe(409);

      // Shows conflict message and auto-syncs to R0 (3 fact radiogroups)
      await expect(widgetB.getByTestId('lab-error')).toContainText(
        'You changed this in another tab. This is the newest version.'
      );
      await expect(widgetB.getByTestId('lab-goal')).toContainText('B becomes the best answer', {
        timeout: 10_000,
      });
      await expect(widgetB.locator('[role="radiogroup"][aria-label^="Fact: "]')).toHaveCount(3);

      // Focus stays inside the widget and NEVER drops to BODY
      await expect
        .poll(
          () =>
            tabB.evaluate(() => {
              const active = document.activeElement;
              const root = document.querySelector('[data-testid="what-if-lab-widget"]');
              return Boolean(active && active.tagName !== 'BODY' && root?.contains(active));
            }),
          { timeout: 5_000 }
        )
        .toBe(true);

      // Subsequent action in synced tabB succeeds cleanly
      await widgetB.getByTestId('lab-card-search-other').click();
      await expect(widgetB.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right', {
        timeout: 10_000,
      });
      await expect(widgetB.getByTestId('lab-card-answer-empty')).toContainText('Best answer now');
    } finally {
      await tabB.close();
    }
  });

  test('5. lost request and lost reply recover cleanly without duplicate mutation (#151)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_164_resilience_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep3(page);

    let rpcMode: 'pass' | 'drop_request' | 'drop_reply' = 'drop_request';
    let rpcCount = 0;
    const rpcHandler = async (route: Route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      rpcCount += 1;
      if (rpcMode === 'drop_request') {
        rpcMode = 'pass';
        await route.abort('failed');
        return;
      }
      if (rpcMode === 'drop_reply') {
        rpcMode = 'pass';
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    };
    await page.route('**/api/a2ui/rpc', rpcHandler);

    try {
      // 1. Lost request: error shown, state unchanged, retry succeeds
      await widget.getByTestId('lab-card-search').click();
      const errBox = widget.getByTestId('lab-error');
      await expect(errBox).toContainText('No answer from the server. Press the button again.');
      await expect(errBox).not.toContainText('Details');
      await expect(errBox).not.toContainText(/Failed to fetch|Load failed|NetworkError/i);
      await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);
      await expect(widget.getByTestId('lab-next-button')).toBeDisabled();

      // Retry after route passes -> applies cleanly
      await widget.getByTestId('lab-card-search').click();
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right', {
        timeout: 10_000,
      });
      await expect(errBox).toHaveCount(0);
      await expect(widget.getByTestId('lab-next-button')).toBeEnabled();

      // 2. Lost reply: server applies "next" -> client misses reply -> pressing again refreshes WITHOUT a second POST
      const rpcCountBeforeDropReply = rpcCount;
      rpcMode = 'drop_reply';
      await widget.getByTestId('lab-next-button').click();
      await expect(errBox).toContainText('No answer from the server. Press the button again.');
      expect(rpcCount).toBe(rpcCountBeforeDropReply + 1);

      await page.waitForTimeout(550);
      await widget.getByTestId('lab-next-button').click();
      await expect(widget.getByTestId('lab-goal')).toContainText('B becomes the best answer', {
        timeout: 10_000,
      });
      await expect(widget.locator('[role="radiogroup"][aria-label^="Fact: "]')).toHaveCount(3);
      await expect(errBox).toHaveCount(0);
      expect(rpcCount).toBe(rpcCountBeforeDropReply + 1);
    } finally {
      await page.unroute('**/api/a2ui/rpc', rpcHandler);
    }
  });

  test('6. rapid double-click fires only one RPC and never skips a round (#145)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_164_dblclick_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep3(page);

    // Solve "find" so Next question is enabled
    await widget.getByTestId('lab-card-search').click();
    const nextBtn = widget.getByTestId('lab-next-button');
    await expect(nextBtn).toBeEnabled();

    let rpcPostCount = 0;
    const onRequest = (req: { method: () => string; url: () => string }) => {
      if (req.method() === 'POST' && req.url().includes('/api/a2ui/rpc')) {
        rpcPostCount += 1;
      }
    };
    page.on('request', onRequest);

    try {
      await nextBtn.scrollIntoViewIfNeeded();
      const nextBox = await nextBtn.boundingBox();
      expect(nextBox).not.toBeNull();
      await page.mouse.click(nextBox!.x + nextBox!.width / 2, nextBox!.y + nextBox!.height / 2);
      await page.waitForTimeout(80);
      await page.mouse.click(nextBox!.x + nextBox!.width / 2, nextBox!.y + nextBox!.height / 2);

      await expect(widget.getByTestId('lab-goal')).toContainText('B becomes the best answer', {
        timeout: 10_000,
      });
      await page.waitForTimeout(600);
      expect(rpcPostCount).toBe(1);
      await expect(widget.locator('[role="radiogroup"][aria-label^="Fact: "]')).toHaveCount(3);

      // Also verify rapid double-click on Reset (stays enabled after finishing) fires only 1 POST
      rpcPostCount = 0;
      const resetBtn = widget.getByTestId('lab-reset-button');
      await resetBtn.scrollIntoViewIfNeeded();
      const resetBox = await resetBtn.boundingBox();
      expect(resetBox).not.toBeNull();
      await page.mouse.click(
        resetBox!.x + resetBox!.width / 2,
        resetBox!.y + resetBox!.height / 2
      );
      await page.waitForTimeout(80);
      await page.mouse.click(
        resetBox!.x + resetBox!.width / 2,
        resetBox!.y + resetBox!.height / 2
      );

      await expect(widget.getByTestId('lab-goal')).toHaveText('Click the sentence that decides.', {
        timeout: 10_000,
      });
      await page.waitForTimeout(600);
      expect(rpcPostCount).toBe(1);
    } finally {
      page.off('request', onRequest);
    }
  });

  test('7. widget stays <= 1,140 px in every state and facts + Best answer now stay visible together at 1512x850 and 1728x990 @desktop-only', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const viewports = [
      { width: 1512, height: 850 },
      { width: 1728, height: 990 },
    ] as const;

    for (const viewport of viewports) {
      const vpLabel = `${viewport.width}x${viewport.height}`;
      await page.setViewportSize(viewport);
      await authenticateLearner(page, `wos_164_heights_${viewport.width}_${Date.now()}`);
      const widget = await openStep3(page);

      // Revealing feedback can scroll a different card under the previous click. Use the keyboard
      // to reach each state without triggering the same-spot guard exercised by the mouse test.
      const chooseCard = async (id: string) => {
        const option = widget.getByTestId(`lab-card-${id}`).getByRole('radio');
        await expect(option).toBeEnabled();
        await option.press('Space');
      };

      const assertHeight = async (stateLabel: string) => {
        await waitForLabIdle(widget);
        await waitTwoFrames(page);
        const box = await widget.boundingBox();
        expect(box, `${vpLabel} ${stateLabel} boundingBox`).not.toBeNull();
        expect(box!.height, `${vpLabel} ${stateLabel} height`).toBeLessThanOrEqual(1140);
      };

      const assertFactsAndBestVisibleTogether = async (stateLabel: string) => {
        await waitForLabIdle(widget);
        await waitTwoFrames(page);
        await expect
          .poll(
            () =>
              page.evaluate(() => {
                const pane = document.querySelector('[data-testid="lesson-teaching-pane"]');
                const root = document.querySelector('[data-testid="what-if-lab-widget"]');
                if (!pane || !root) return 'missing pane or widget';

                const paneRect = pane.getBoundingClientRect();
                const visTop = Math.max(0, paneRect.top);
                const visBottom = Math.min(window.innerHeight, paneRect.bottom);

                const facts = [
                  ...root.querySelectorAll('[role="radiogroup"][aria-label^="Fact: "]'),
                ];
                const best = root.querySelector('[data-result="right"]');
                if (facts.length !== 3) {
                  return `expected 3 fact groups, found ${facts.length}`;
                }
                if (!best || !best.textContent?.includes('Best answer now')) {
                  return 'missing Best answer now card';
                }

                const factRects = facts.map((el) => el.getBoundingClientRect());
                const bestRect = best.getBoundingClientRect();
                const minTop = Math.min(...factRects.map((r) => r.top), bestRect.top);
                const maxBottom = Math.max(...factRects.map((r) => r.bottom), bestRect.bottom);
                if (minTop >= visTop - 1 && maxBottom <= visBottom + 1) {
                  return 'ok';
                }
                return `bounds [${Math.round(minTop)}, ${Math.round(maxBottom)}] outside visible pane [${Math.round(visTop)}, ${Math.round(visBottom)}]`;
              }),
            { timeout: 2_000, message: `${vpLabel} ${stateLabel}` }
          )
          .toBe('ok');
      };

      // Phase 1: find open, find wrong, find solved
      await assertHeight('find open');

      await chooseCard('reader');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
      await assertHeight('find wrong');

      await chooseCard('search');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
      await assertHeight('find solved');

      // R0: open, wrong switch, solved switch
      await widget.getByTestId('lab-next-button').click();
      await expect(widget.getByTestId('lab-goal')).toContainText('B becomes the best answer');
      await assertHeight('R0 open');

      await chooseCard('found-other');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
      await assertHeight('R0 wrong');
      await assertFactsAndBestVisibleTogether('R0 wrong');

      await chooseCard('search-other');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
      await assertHeight('R0 solved');
      await assertFactsAndBestVisibleTogether('R0 solved');

      // R1: trick open, trick wrong pick
      await widget.getByTestId('lab-next-button').click();
      await expect(widget.getByTestId('lab-goal')).toHaveText(
        'One reply now holds 200 books. Which answer is best now?'
      );
      await assertHeight('R1 trick open');

      await chooseCard('answer-full');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
      await assertHeight('R1 trick wrong pick');

      // R2: open, wrong switch, solved switch
      await widget.getByTestId('lab-next-button').click();
      await expect(widget.getByTestId('lab-goal')).toContainText('C becomes the best answer');
      await assertHeight('R2 open');

      await chooseCard('search-start');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'wrong');
      await assertHeight('R2 wrong');
      await assertFactsAndBestVisibleTogether('R2 wrong');

      await chooseCard('found-other');
      await expect(widget.getByTestId('lab-feedback')).toHaveAttribute('data-tone', 'right');
      await assertHeight('R2 solved');
      await assertFactsAndBestVisibleTogether('R2 solved');

      // R3: open, solved switch -> immediately enters free play with summary
      await widget.getByTestId('lab-next-button').click();
      await expect(widget.getByTestId('lab-goal')).toContainText('D becomes the best answer');
      await assertHeight('R3 open');

      await chooseCard('reply_size-start');
      await expect(widget.getByTestId('lab-summary')).toBeVisible();
      await assertHeight('free with summary (D best)');
      await assertFactsAndBestVisibleTogether('free with summary (D best)');

      // Free play switches back to A and back to D stay visible together and bounded
      await chooseCard('search-start');
      await expect(widget.getByTestId('lab-card-answer-retry')).toHaveAttribute(
        'data-result',
        'right'
      );
      await assertHeight('free (A best)');
      await assertFactsAndBestVisibleTogether('free (A best)');

      await chooseCard('search-other');
      await expect(widget.getByTestId('lab-card-answer-part')).toHaveAttribute(
        'data-result',
        'right'
      );
      await assertHeight('free (D best again)');
      await assertFactsAndBestVisibleTogether('free (D best again)');
    }
  });
});
