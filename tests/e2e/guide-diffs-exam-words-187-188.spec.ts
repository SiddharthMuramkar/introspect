import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { loadContentRelease } from '../../src/lib/content/loader';
import { activateRelease, publishRelease } from '../../src/lib/content/release-cli';
import { LOOK_LOCK_FIXED_NOW_ISO } from '../../src/lib/look-lock/manifest';
import { VISUAL_SAMPLE_CHUNKS } from '../visual/helpers';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-187-188-v1';
const E2E_NAMESPACE = 'ns-e2e-187-188-v1';
const LOOK_LOCK_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');

const EXPECTED_DIFF_EXAM_GUIDE = 'Continue on tool_use and stop on end_turn.';
const EXPECTED_DIFF_TODAY =
  "Today's docs list nine stop_reason values including max_tokens, pause_turn, and refusal, so a loop needs paths for the others.";

async function signInLearner(page: Page, workosUserId: string): Promise<{ learnerId: string }> {
  await page.goto('/');
  return page.evaluate(async (uid) => {
    const res = await fetch('/auth/test-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workosUserId: uid,
        email: `${uid}@example.com`,
      }),
    });
    if (!res.ok) {
      throw new Error(`test-session failed: ${res.status}`);
    }
    return (await res.json()) as { learnerId: string };
  }, workosUserId);
}

async function configureTestAdapters(page: Page): Promise<void> {
  const origin = page.url().startsWith('http')
    ? new URL(page.url()).origin
    : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;

  const res = await page.request.post('/api/tutor/test-adapter', {
    headers: {
      'content-type': 'application/json',
      origin,
    },
    data: {
      reset: true,
      namespace: E2E_NAMESPACE,
      chunks: VISUAL_SAMPLE_CHUNKS,
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
      replies: [
        {
          content: 'Check stop_reason carefully before dispatching any tool [1].',
          finishReason: 'stop',
        },
      ],
    },
  });
  if (!res.ok()) {
    throw new Error(`test-adapter failed: ${res.status()} ${await res.text()}`);
  }
}

async function seedSpec5Release(): Promise<void> {
  // Build a temporary copy of the look-lock fixture through the real YAML -> publishRelease ->
  // activateRelease pipeline (preserving exact manifest_hash & requireApprovals: true) with:
  // 1) One older checked_date (2026-04-09 vs 2026-06-15) to verify oldest-date display.
  // 2) Topic Test item `item_ll_tt_01_v1` linked alongside Mock Exam item `item_ll_m2s1_01_v1`
  //    so BOTH Topic Test and Mock Exam results are verified end-to-end.
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-187-188-'));
  try {
    await fs.cp(LOOK_LOCK_DIR, tmpDir, { recursive: true });

    const diffsPath = path.join(tmpDir, 'guide-differences.yaml');
    const diffsRaw = await fs.readFile(diffsPath, 'utf8');
    const updatedDiffs = diffsRaw.replace(
      /(id:\s*diff_ll_02_tool_boundary_split[\s\S]*?checked_date:\s*)"2026-06-15"/,
      '$1"2026-04-09"'
    );
    if (updatedDiffs === diffsRaw) {
      throw new Error('Failed to patch checked_date on diff_ll_02_tool_boundary_split');
    }
    await fs.writeFile(diffsPath, updatedDiffs, 'utf8');

    const qDiffsPath = path.join(tmpDir, 'question-differences.yaml');
    const qDiffsRaw = await fs.readFile(qDiffsPath, 'utf8');
    const updatedQDiffs = `${qDiffsRaw.trimEnd()}\n  item_ll_tt_01_v1: diff_ll_01_stop_reason_values\n`;
    await fs.writeFile(qDiffsPath, updatedQDiffs, 'utf8');

    const loaded = await loadContentRelease({ dir: tmpDir, requireApprovals: true });
    const releaseId = `${E2E_RELEASE_ID}-${loaded.manifestHash.slice(0, 10)}`;

    await publishRelease({
      dir: tmpDir,
      releaseId,
      namespace: E2E_NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      requireApprovals: true,
      actor: 'e2e-187-188',
    });

    await activateRelease({
      releaseId,
      namespace: E2E_NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      actor: 'e2e-187-188',
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

test.describe('Issues #187 & #188 — Exam words lookup and Exam guide vs. today’s docs differences', () => {
  test.beforeAll(async () => {
    await seedSpec5Release();
  });

  test.afterEach(async ({ page }) => {
    const origin = page.url().startsWith('http')
      ? new URL(page.url()).origin
      : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
    await page.request.post('/api/tutor/test-adapter', {
      headers: { 'content-type': 'application/json', origin },
      data: { reset: true, fixedNowIso: null, deterministicShuffle: false },
    });
  });

  test('renders both rows closed in exact order on /course/overview, enforces visitor gating with zero /sign-in traps, and opens Exam words & Guide differences cleanly', async ({
    page,
  }) => {
    await page.goto('/');
    await configureTestAdapters(page);

    await page.goto('/course/overview');
    await expect(page.getByTestId('course-overview-hero')).toBeVisible();

    // All 7 top-level <details> rows start closed, with "Exam words" directly above
    // "Where the exam guide and today's docs differ".
    const topLevelSectionIds = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLDetailsElement>('details[data-testid^="overview-section-"]')
      ).map((el) => ({
        testId: el.getAttribute('data-testid'),
        open: el.open,
        summary: el.querySelector('summary')?.textContent?.trim() ?? '',
      }))
    );

    expect(topLevelSectionIds).toHaveLength(7);
    for (const sec of topLevelSectionIds) {
      expect(sec.open, `Expected ${sec.testId} to start closed`).toBe(false);
    }
    const wordsIdx = topLevelSectionIds.findIndex((s) => s.testId === 'overview-section-words');
    const diffsIdx = topLevelSectionIds.findIndex(
      (s) => s.testId === 'overview-section-differences'
    );
    expect(wordsIdx).toBeGreaterThan(-1);
    expect(diffsIdx).toBe(wordsIdx + 1);
    expect(topLevelSectionIds[wordsIdx]?.summary).toBe('Exam words');
    expect(topLevelSectionIds[diffsIdx]?.summary).toBe(
      "Where the exam guide and today's docs differ"
    );

    // --- Open "Exam words" (#188) as a visitor ---
    const wordsSection = page.getByTestId('overview-section-words');
    await wordsSection.locator('summary').click();
    await expect(wordsSection).toHaveJSProperty('open', true);

    const wordsContainer = page.getByTestId('overview-exam-words');
    await expect(wordsContainer).toBeVisible();

    // Zero <code> tags inside Exam words (plain text only)
    await expect(wordsContainer.locator('code')).toHaveCount(0);

    // Entries are alphabetized and every entry is searchable in DOM text when open
    const wordInspection = await wordsContainer.evaluate((root) => {
      const items = Array.from(root.querySelectorAll('li'));
      return items.map((li) => {
        const word = li.querySelector('div > span:first-child')?.textContent?.trim() ?? '';
        const anchor = li.querySelector('a');
        return {
          word,
          fullText: li.textContent?.trim() ?? '',
          href: anchor?.getAttribute('href') ?? null,
        };
      });
    });

    const renderedWords = wordInspection.map((w) => w.word);
    expect(renderedWords).toEqual([
      'Agentic loop',
      'end_turn',
      'is_error',
      'PostToolUse',
      'PreToolUse',
      'stop_reason',
    ]);
    const sortedWords = [...renderedWords].sort((a, b) =>
      a.localeCompare(b, 'en', { sensitivity: 'base' })
    );
    expect(renderedWords).toEqual(sortedWords);

    // Visitor gating: ONLY topic-1-1-lesson-1 entries are links (with ?beat=...&from=lookup);
    // all other Lessons render plain text with ZERO /sign-in traps.
    const visitorLinkedWords = wordInspection.filter((w) => w.href !== null);
    const visitorPlainWords = wordInspection.filter((w) => w.href === null);
    expect(visitorLinkedWords.map((w) => w.word)).toEqual([
      'Agentic loop',
      'end_turn',
      'stop_reason',
    ]);
    for (const linked of visitorLinkedWords) {
      expect(linked.href).toMatch(/^\/lessons\/topic-1-1-lesson-1\?beat=.+&from=lookup$/);
    }
    expect(visitorPlainWords.map((w) => w.word)).toEqual(['is_error', 'PostToolUse', 'PreToolUse']);
    await expect(wordsContainer.locator('a[href*="/sign-in"]')).toHaveCount(0);

    // Visitor can click a Lesson 1.1.1 lookup link directly without being bounced to /sign-in
    const guestWordLink = wordsContainer.locator(
      'a[href="/lessons/topic-1-1-lesson-1?beat=beat_2_stop_checks&from=lookup"]'
    ).first();
    const minimumTargetHeight = page.viewportSize()!.width < 640 ? 44 : 40;
    expect((await guestWordLink.boundingBox())!.height).toBeGreaterThanOrEqual(minimumTargetHeight);
    await guestWordLink.click();
    await expect(page).toHaveURL(
      /\/lessons\/topic-1-1-lesson-1\?beat=beat_2_stop_checks&from=lookup$/,
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('step-title')).toHaveText(
      'Know when the dispatch loop should stop',
      { timeout: 15_000 }
    );

    // Browser Back returns to /course/overview with "Exam words" reopened
    await page.goBack();
    await expect(page).toHaveURL(/\/course\/overview$/, { timeout: 15_000 });
    await expect(page.getByTestId('overview-section-words')).toHaveJSProperty('open', true);

    // Close Exam words, then open "Where the exam guide and today's docs differ" (#187)
    await page.getByTestId('overview-section-words').locator('summary').click();
    await expect(page.getByTestId('overview-section-words')).toHaveJSProperty('open', false);

    const diffsSection = page.getByTestId('overview-section-differences');
    await diffsSection.locator(':scope > summary').click();
    await expect(diffsSection).toHaveJSProperty('open', true);

    const diffsContainer = page.getByTestId('overview-guide-differences');
    await expect(diffsContainer).toBeVisible();
    await expect(diffsContainer.locator('code')).toHaveCount(0);

    // Intro paragraph displays the oldest checked_date across all entries (2026-04-09 -> April 9, 2026)
    await expect(diffsContainer).toContainText('last checked on April 9, 2026.');

    // Grouped under Exam Domain headings; domains with 0 entries (d4, d5) are omitted
    await expect(page.getByTestId('guide-diff-domain-d1')).toBeVisible();
    await expect(page.getByTestId('guide-diff-domain-d2')).toBeVisible();
    await expect(page.getByTestId('guide-diff-domain-d3')).toBeVisible();
    await expect(page.getByTestId('guide-diff-domain-d4')).toHaveCount(0);
    await expect(page.getByTestId('guide-diff-domain-d5')).toHaveCount(0);

    // All inner difference entries start closed
    const diffItems = diffsContainer.locator('details[data-testid^="guide-diff-item-"]');
    await expect(diffItems).toHaveCount(3);
    for (let i = 0; i < 3; i += 1) {
      await expect(diffItems.nth(i)).toHaveJSProperty('open', false);
    }

    // Open entry 1 (topic-1-1-lesson-1): visitor gets Lesson Step link + official doc link (target=_blank)
    const entry1 = page.getByTestId('guide-diff-item-diff_ll_01_stop_reason_values');
    const firstDifferenceSummary = entry1.locator('summary');
    expect((await firstDifferenceSummary.boundingBox())!.height).toBeGreaterThanOrEqual(
      minimumTargetHeight
    );
    await firstDifferenceSummary.focus();
    await page.keyboard.press('Enter');
    await expect(entry1).toHaveJSProperty('open', true);
    await expect(entry1).toContainText(`Exam guide: ${EXPECTED_DIFF_EXAM_GUIDE}`);
    await expect(entry1).toContainText(`Today: ${EXPECTED_DIFF_TODAY}`);
    const entry1LessonLink = entry1.locator('a[data-overview-lookup-link="differences"]');
    await expect(entry1LessonLink).toHaveAttribute(
      'href',
      '/lessons/topic-1-1-lesson-1?beat=beat_2_stop_checks&from=lookup'
    );
    const entry1DocLink = entry1.locator('a[target="_blank"]');
    await expect(entry1DocLink).toHaveAttribute(
      'href',
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons'
    );
    await expect(entry1DocLink).toHaveAttribute('rel', /noopener/);

    // Open entry 2 (topic-2-1-lesson-1): visitor gets plain text Lesson label (NO /sign-in trap) + external doc link
    const entry2 = page.getByTestId('guide-diff-item-diff_ll_02_tool_boundary_split');
    await entry2.locator('summary').click();
    await expect(entry2).toHaveJSProperty('open', true);
    await expect(entry2).toContainText('Exam guide:');
    await expect(entry2).toContainText('Today:');
    await expect(entry2).toContainText('Learn it in Write clear tool instructions, Step 1');
    await expect(entry2.locator('a[data-overview-lookup-link="differences"]')).toHaveCount(0);
    await expect(entry2.locator('a[target="_blank"]')).toHaveAttribute(
      'href',
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use'
    );
    await expect(diffsContainer.locator('a[href*="/sign-in"]')).toHaveCount(0);
  });

  test('from=lookup visits from both lists do not mutate Lesson progress or Course home, and Browser Back restores the open row, entry, and scroll position', async ({
    page,
  }, testInfo) => {
    const uid = `wos_e2e_187_188_lookup_${testInfo.project.name}_${Date.now()}`;
    const { learnerId } = await signInLearner(page, uid);
    await configureTestAdapters(page);

    const completedAt = '2026-06-14T10:00:00.000Z';
    const inProgressAt = '2026-06-14T11:00:00.000Z';
    const pool = new Pool({ connectionString: TEST_DB_URL });

    try {
      // Seed three distinct Lesson states:
      // - topic-1-1-lesson-1: completed at beat 1
      // - topic-2-1-lesson-1: in_progress at beat 0 (Step 1)
      // - topic-3-1-lesson-1: not_started (no row)
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, completed_at, updated_at, last_worked_at
         )
         VALUES
           ($1, 'topic-1-1-lesson-1', 'completed', 1, 2, '[0,1]', $2, $2, $2),
           ($1, 'topic-2-1-lesson-1', 'in_progress', 0, 2, '[]', NULL, $3, $3)`,
        [learnerId, completedAt, inProgressAt]
      );

      // Snapshot Course home top block BEFORE any lookup visits
      await page.goto('/course');
      const primaryBlock = page.getByTestId('course-home-primary-action');
      await expect(primaryBlock).toBeVisible({ timeout: 15_000 });
      const beforeCourseHomeText = (await primaryBlock.textContent())?.trim() ?? '';
      const beforePrimaryCtaHref = await page
        .getByTestId('primary-action-cta')
        .getAttribute('href');

      const readProgressRows = async () => {
        const res = await pool.query<{
          lesson_id: string;
          status: string;
          current_beat_index: number;
          last_worked_at: Date | null;
        }>(
          `SELECT lesson_id, status, current_beat_index, last_worked_at
             FROM lesson_progress
            WHERE learner_id = $1
            ORDER BY lesson_id`,
          [learnerId]
        );
        return res.rows;
      };

      // Go to /course/overview as signed-in learner
      await page.goto('/course/overview');
      await expect(page.getByTestId('course-overview-hero')).toBeVisible();

      // --- 1. Lookup from "Exam words" into an in_progress Lesson (different Step: Step 2) ---
      await page.getByTestId('overview-section-words').locator('summary').click();
      await expect(page.getByTestId('overview-exam-words')).toBeVisible();

      // Signed-in learner gets links for ALL 6 exam words
      await expect(
        page.getByTestId('overview-exam-words').locator('a[data-overview-lookup-link="words"]')
      ).toHaveCount(6);

      const inProgressWordLink = page
        .getByTestId('overview-exam-words')
        .locator('a[href="/lessons/topic-2-1-lesson-1?beat=beat_2_tool_errors&from=lookup"]');
      await inProgressWordLink.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(100);
      const wordsBeforeScrollY = await page.evaluate(() => window.scrollY);
      expect(wordsBeforeScrollY).toBeGreaterThan(0);

      await inProgressWordLink.click();
      await expect(page).toHaveURL(
        /\/lessons\/topic-2-1-lesson-1\?beat=beat_2_tool_errors&from=lookup$/,
        { timeout: 15_000 }
      );
      await expect(page.getByTestId('step-title')).toHaveText(
        'Tell the agent how to recover from a miss',
        { timeout: 20_000 }
      );
      await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });

      // Wait briefly to confirm no background write mutates progress
      await page.waitForTimeout(400);
      let rows = await readProgressRows();
      expect(rows.map((r) => ({ id: r.lesson_id, status: r.status, beat: r.current_beat_index }))).toEqual([
        { id: 'topic-1-1-lesson-1', status: 'completed', beat: 1 },
        { id: 'topic-2-1-lesson-1', status: 'in_progress', beat: 0 },
      ]);
      expect(rows.find((r) => r.lesson_id === 'topic-2-1-lesson-1')?.last_worked_at?.toISOString()).toBe(
        inProgressAt
      );

      // Browser Back returns to /course/overview with "Exam words" open and scroll restored
      await page.goBack();
      await expect(page).toHaveURL(/\/course\/overview$/, { timeout: 15_000 });
      await expect(page.getByTestId('overview-section-words')).toHaveJSProperty('open', true);
      await expect
        .poll(
          async () => {
            const y = await page.evaluate(() => window.scrollY);
            return Math.abs(y - wordsBeforeScrollY);
          },
          { timeout: 5_000 }
        )
        .toBeLessThanOrEqual(40);

      // --- 2. Lookup from "Exam words" into a not_started Lesson (topic-3-1-lesson-1, Step 2) ---
      const notStartedWordLink = page
        .getByTestId('overview-exam-words')
        .locator('a[href="/lessons/topic-3-1-lesson-1?beat=beat_2_add_post_hook&from=lookup"]');
      await notStartedWordLink.click();
      await expect(page).toHaveURL(
        /\/lessons\/topic-3-1-lesson-1\?beat=beat_2_add_post_hook&from=lookup$/,
        { timeout: 15_000 }
      );
      await expect(page.getByTestId('step-title')).toHaveText(
        'Add the PostToolUse cleanup command',
        { timeout: 20_000 }
      );
      await page.waitForTimeout(400);

      rows = await readProgressRows();
      const notStartedRow1 = rows.find((r) => r.lesson_id === 'topic-3-1-lesson-1');
      if (notStartedRow1) {
        expect(notStartedRow1.status).toBe('not_started');
        expect(notStartedRow1.current_beat_index).toBe(0);
        expect(notStartedRow1.last_worked_at).toBeNull();
      }

      await page.goBack();
      await expect(page).toHaveURL(/\/course\/overview$/, { timeout: 15_000 });
      await expect(page.getByTestId('overview-section-words')).toHaveJSProperty('open', true);

      // --- 3. Lookup from "Where the exam guide and today's docs differ" into not_started Lesson ---
      await page.getByTestId('overview-section-words').locator(':scope > summary').click();
      await page.getByTestId('overview-section-differences').locator(':scope > summary').click();
      const diff3 = page.getByTestId('guide-diff-item-diff_ll_03_hook_failure_behavior');
      await diff3.locator(':scope > summary').click();
      await expect(diff3).toHaveJSProperty('open', true);

      const diff3Link = diff3.locator('a[data-overview-lookup-link="differences"]');
      await expect(diff3Link).toHaveAttribute(
        'href',
        '/lessons/topic-3-1-lesson-1?beat=beat_1_fix_hook_event&from=lookup'
      );
      await diff3Link.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(100);
      const diffBeforeScrollY = await page.evaluate(() => window.scrollY);
      expect(diffBeforeScrollY).toBeGreaterThan(0);

      await diff3Link.click();
      await expect(page).toHaveURL(
        /\/lessons\/topic-3-1-lesson-1\?beat=beat_1_fix_hook_event&from=lookup$/,
        { timeout: 15_000 }
      );
      await expect(page.getByTestId('step-title')).toHaveText(
        'Fix the PreToolUse event and matcher',
        { timeout: 20_000 }
      );
      await page.waitForTimeout(400);

      rows = await readProgressRows();
      const notStartedRow2 = rows.find((r) => r.lesson_id === 'topic-3-1-lesson-1');
      if (notStartedRow2) {
        expect(notStartedRow2.status).toBe('not_started');
        expect(notStartedRow2.current_beat_index).toBe(0);
        expect(notStartedRow2.last_worked_at).toBeNull();
      }

      // Browser Back reopens BOTH the outer differences row AND the exact entry + restores scroll
      await page.goBack();
      await expect(page).toHaveURL(/\/course\/overview$/, { timeout: 15_000 });
      await expect(page.getByTestId('overview-section-differences')).toHaveJSProperty('open', true);
      await expect(
        page.getByTestId('guide-diff-item-diff_ll_03_hook_failure_behavior')
      ).toHaveJSProperty('open', true);
      await expect(
        page.getByTestId('guide-diff-item-diff_ll_01_stop_reason_values')
      ).toHaveJSProperty('open', false);
      await expect
        .poll(
          async () => {
            const y = await page.evaluate(() => window.scrollY);
            return Math.abs(y - diffBeforeScrollY);
          },
          { timeout: 5_000 }
        )
        .toBeLessThanOrEqual(40);

      // --- 4. Lookup from Guide differences into a completed Lesson (topic-1-1-lesson-1, Step 2) ---
      const diff1 = page.getByTestId('guide-diff-item-diff_ll_01_stop_reason_values');
      await diff1.locator('summary').click();
      await diff1.locator('a[data-overview-lookup-link="differences"]').click();
      await expect(page).toHaveURL(
        /\/lessons\/topic-1-1-lesson-1\?beat=beat_2_stop_checks&from=lookup$/,
        { timeout: 15_000 }
      );
      await expect(page.getByTestId('step-title')).toHaveText(
        'Know when the dispatch loop should stop',
        { timeout: 20_000 }
      );
      await page.waitForTimeout(400);

      rows = await readProgressRows();
      const nonNotStartedRows = rows.filter((r) => r.lesson_id !== 'topic-3-1-lesson-1');
      expect(
        nonNotStartedRows.map((r) => ({ id: r.lesson_id, status: r.status, beat: r.current_beat_index }))
      ).toEqual([
        { id: 'topic-1-1-lesson-1', status: 'completed', beat: 1 },
        { id: 'topic-2-1-lesson-1', status: 'in_progress', beat: 0 },
      ]);
      const notStartedRow3 = rows.find((r) => r.lesson_id === 'topic-3-1-lesson-1');
      if (notStartedRow3) {
        expect(notStartedRow3.status).toBe('not_started');
        expect(notStartedRow3.current_beat_index).toBe(0);
        expect(notStartedRow3.last_worked_at).toBeNull();
      }
      expect(rows.find((r) => r.lesson_id === 'topic-1-1-lesson-1')?.last_worked_at?.toISOString()).toBe(
        completedAt
      );

      // --- 5. Course home top block is completely unchanged after all lookup visits ---
      await page.goto('/course');
      await expect(primaryBlock).toBeVisible({ timeout: 15_000 });
      expect((await primaryBlock.textContent())?.trim() ?? '').toBe(beforeCourseHomeText);
      expect(await page.getByTestId('primary-action-cta').getAttribute('href')).toBe(
        beforePrimaryCtaHref
      );
    } finally {
      await pool.end();
    }
  });

  test('displays Exam guide: and Today: in Summary box for both right and wrong answers on Topic Test and Mock Exam results, and never on Go over your mistakes', async ({
    page,
  }, testInfo) => {
    const suffix = `${testInfo.project.name}_${Date.now()}`;

    // =========================================================================
    // A. Learner 1 — RIGHT answers on linked Q1 for BOTH Topic Test and Mock Exam
    // =========================================================================
    await signInLearner(page, `wos_e2e_187_right_${suffix}`);
    await configureTestAdapters(page);

    // 1. Topic Test (tt-1-1-end): answer all 5 right (option-A under deterministicShuffle)
    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });

    for (let pos = 0; pos < 5; pos += 1) {
      if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId('option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/attempts\/.+\/results$/, { timeout: 15_000 });

    const ttRightDiff = page.getByTestId('results-item-guide-diff-0');
    await expect(ttRightDiff).toBeVisible({ timeout: 15_000 });
    await expect(ttRightDiff).toContainText(`Exam guide: ${EXPECTED_DIFF_EXAM_GUIDE}`);
    await expect(ttRightDiff).toContainText(`Today: ${EXPECTED_DIFF_TODAY}`);
    // Unlinked questions 2..5 never display a guide difference
    await expect(page.locator('[data-testid^="results-item-guide-diff-"]')).toHaveCount(1);

    // 2. Mock Exam (mock-exam-2): answer all 4 right
    await page.goto('/mocks/mock-exam-2');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });

    for (let pos = 0; pos < 4; pos += 1) {
      if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId('option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/attempts\/.+\/results$/, { timeout: 15_000 });

    const mockRightDiff = page.getByTestId('results-item-guide-diff-0');
    await expect(mockRightDiff).toBeVisible({ timeout: 15_000 });
    await expect(mockRightDiff).toContainText(`Exam guide: ${EXPECTED_DIFF_EXAM_GUIDE}`);
    await expect(mockRightDiff).toContainText(`Today: ${EXPECTED_DIFF_TODAY}`);
    await expect(page.locator('[data-testid^="results-item-guide-diff-"]')).toHaveCount(1);

    // =========================================================================
    // B. Learner 2 — WRONG answer on linked Q1 for BOTH Topic Test and Mock Exam
    //    + verify "Go over your mistakes" (Debrief) NEVER renders the two lines
    // =========================================================================
    await signInLearner(page, `wos_e2e_187_wrong_${suffix}`);
    await configureTestAdapters(page);

    // 1. Topic Test (tt-1-1-end): miss Q1, get Q2-Q5 right
    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    const ttWrongAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    for (let pos = 0; pos < 5; pos += 1) {
      if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos === 0 ? 'option-B' : 'option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${ttWrongAttemptId}/results$`), {
      timeout: 15_000,
    });

    const ttWrongDiff = page.getByTestId('results-item-guide-diff-0');
    await expect(ttWrongDiff).toBeVisible({ timeout: 15_000 });
    await expect(ttWrongDiff).toContainText(`Exam guide: ${EXPECTED_DIFF_EXAM_GUIDE}`);
    await expect(ttWrongDiff).toContainText(`Today: ${EXPECTED_DIFF_TODAY}`);

    // "Go over your mistakes" (Debrief) for Topic Test must NEVER show Exam guide: / Today:
    await page.goto(`/attempts/${ttWrongAttemptId}/debrief?focusItem=0`);
    await expect(page.getByTestId('debrief-workspace')).toHaveAttribute(
      'data-session-id',
      /^dsess_/,
      { timeout: 20_000 }
    );
    await expect(page.getByTestId('debrief-focused-item-card')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid^="results-item-guide-diff-"]')).toHaveCount(0);
    await expect(page.getByTestId('debrief-workspace')).not.toContainText(EXPECTED_DIFF_TODAY);
    await expect(page.getByTestId('debrief-workspace')).not.toContainText(
      `Exam guide: ${EXPECTED_DIFF_EXAM_GUIDE}`
    );

    // 2. Mock Exam (mock-exam-2): miss Q1, get Q2-Q4 right
    await page.goto('/mocks/mock-exam-2');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    const mockWrongAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    for (let pos = 0; pos < 4; pos += 1) {
      if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos === 0 ? 'option-B' : 'option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${mockWrongAttemptId}/results$`), {
      timeout: 15_000,
    });

    const mockWrongDiff = page.getByTestId('results-item-guide-diff-0');
    await expect(mockWrongDiff).toBeVisible({ timeout: 15_000 });
    await expect(mockWrongDiff).toContainText(`Exam guide: ${EXPECTED_DIFF_EXAM_GUIDE}`);
    await expect(mockWrongDiff).toContainText(`Today: ${EXPECTED_DIFF_TODAY}`);

    // "Go over your mistakes" (Debrief) for Mock Exam must NEVER show Exam guide: / Today:
    await page.goto(`/attempts/${mockWrongAttemptId}/debrief?focusItem=0`);
    await expect(page.getByTestId('debrief-workspace')).toHaveAttribute(
      'data-session-id',
      /^dsess_/,
      { timeout: 20_000 }
    );
    await expect(page.getByTestId('debrief-focused-item-card')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid^="results-item-guide-diff-"]')).toHaveCount(0);
    await expect(page.getByTestId('debrief-workspace')).not.toContainText(EXPECTED_DIFF_TODAY);
    await expect(page.getByTestId('debrief-workspace')).not.toContainText(
      `Exam guide: ${EXPECTED_DIFF_EXAM_GUIDE}`
    );
  });
});
