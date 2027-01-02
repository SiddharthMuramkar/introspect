import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { activateRelease, publishRelease } from '../../src/lib/content/release-cli';
import {
  LOOK_LOCK_FIXED_NOW_ISO,
  LOOK_LOCK_FROZEN_SAMPLES_REL_DIR,
  LOOK_LOCK_SCREENSHOT_NAMES,
  type LookLockViewportId,
} from '../../src/lib/look-lock/manifest';
import {
  LOOK_LOCK_NAMESPACE,
  captureElement,
  captureFullPage,
  captureLessonWhole,
  captureUnclippedWidget,
  captureViewportPage,
  configureVisualAdapters,
  freezeBrowserClock,
  measureLessonLayoutGeometry,
  measurePageWidth,
  measureResolvedSharedClasses,
  resolveCaptureDir,
  resolveLookLockReleaseId,
  resolveVisualDbUrl,
  runRegisteredFrozenSamples,
  seedLookLockCourse,
  seedLookLockDemoFCourse,
  signInVisualLearner,
} from './helpers';
import { captureFrozenLabs } from './frozen-labs';

const STEP_1_FIXED_CONFIG_JSON = `{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "^mcp__orchard__dispatch_shipment$",
        "hooks": [
          {
            "type": "command",
            "command": "node scripts/check-crate-limit.mjs"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "^mcp__orchard__read_crate_scale$",
        "hooks": [
          {
            "type": "command",
            "command": ""
          }
        ]
      }
    ]
  }
}
`;

const PARTIALLY_EDITED_CONFIG_JSON = `{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": ".*",
        "hooks": [
          {
            "type": "command",
            "command": "node scripts/check-crate-limit.mjs"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "^mcp__orchard__read_crate_scale$",
        "hooks": [
          {
            "type": "command",
            "command": ""
          }
        ]
      }
    ]
  }
}
`;

const REFERENCE_CONFIG_JSON = `{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "^mcp__orchard__dispatch_shipment$",
        "hooks": [
          {
            "type": "command",
            "command": "node scripts/check-crate-limit.mjs"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "^mcp__orchard__read_crate_scale$",
        "hooks": [
          {
            "type": "command",
            "command": "node scripts/clean-scale-weight.mjs"
          }
        ]
      }
    ]
  }
}
`;

const COMPARE_LINE_CONFIG_JSON = `{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "^mcp__orchard__dispatch_shipment$",
        "hooks": [
          {
            "type": "command",
            "command": "jq -e '.tool_input.crate_weight_kg <= 500'"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "^mcp__orchard__read_crate_scale$",
        "hooks": [
          {
            "type": "command",
            "command": "node scripts/clean-scale-weight.mjs"
          }
        ]
      }
    ]
  }
}
`;

const TUTOR_RICH_REPLY = [
  'Follow these three steps when separating Birchwood Bakery tools [1]:',
  '',
  '1. Name the exact inputs and returned fields on `find_recipe` and `check_pantry`.',
  '2. Add a one-line boundary telling Claude when not to call the neighboring tool.',
  '3. Return `is_error: true` with the expected SKU format so the loop recovers cleanly [2].',
  '',
  '```json',
  '{',
  '  "is_error": true,',
  '  "code": "UNKNOWN_SKU",',
  '  "expected_pattern": "FLR-###"',
  '}',
  '```',
].join('\n');

const TUTOR_TABLE_REPLY = [
  'Here is how the two Birchwood Bakery tools divide the work [1]:',
  '',
  '| Tool | Use it for | Returns |',
  '| --- | --- | --- |',
  '| `find_recipe` | Look up ingredients by dish name | Ingredient list and prep time |',
  '| `check_pantry` | Count bags on hand by SKU | Stock count or `is_error: true` |',
  '',
  '1. Name the boundary right in each description.',
  '',
  '```json',
  '{',
  '  "is_error": true,',
  '  "expected_pattern": "FLR-###"',
  '}',
  '```',
  '',
  '2. Keep error fields clear so the next turn recovers cleanly.',
].join('\n');

const ANOTHER_WAY_TOOL_CALL = {
  id: 'call_ll_another_way_1',
  name: 'open_architecture_diagram',
  args: {
    title: 'Tool Boundary & Error Flow',
    subtitle: 'How clear tool descriptions and structured errors steer the next turn',
    layout: 'dag_tb',
    nodes: [
      { id: 'baker_ask', label: 'Baker Request', role: 'user', detail: 'Asks for flour stock count.' },
      { id: 'tool_picker', label: 'Tool Choice', role: 'agent', detail: 'Reads distinct tool descriptions.' },
      { id: 'pantry_tool', label: 'check_pantry', role: 'tool', detail: 'Returns count or is_error: true.' },
      { id: 'clean_reply', label: 'Clear Answer', role: 'user', detail: 'Reports stock or asks for valid SKU.' },
    ],
    edges: [
      { from: 'baker_ask', to: 'tool_picker', label: 'Prompt + schemas', kind: 'data' },
      { from: 'tool_picker', to: 'pantry_tool', label: 'Matched boundary', kind: 'allow' },
      { from: 'pantry_tool', to: 'clean_reply', label: 'tool_result', kind: 'data' },
    ],
  },
};

async function openLessonQuiz(page: Page): Promise<void> {
  const takeQuiz = page.getByTestId('take-quiz-button');
  const nextStep = page.getByTestId('step-next-button');
  for (let i = 0; i < 6; i += 1) {
    if (await takeQuiz.isVisible()) {
      await page.waitForTimeout(550);
      await takeQuiz.click();
      await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible({ timeout: 15_000 });
      return;
    }
    const prevTitle = (await page.getByTestId('step-title').textContent()) ?? '';
    await page.waitForTimeout(550);
    await nextStep.click();
    await expect
      .poll(async () => {
        if (await takeQuiz.isVisible()) return 'ready';
        const cur = (await page.getByTestId('step-title').textContent()) ?? '';
        return cur !== prevTitle ? 'advanced' : 'waiting';
      })
      .not.toBe('waiting');
  }
  await page.waitForTimeout(550);
  await takeQuiz.click();
  await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible({ timeout: 15_000 });
}

async function answerQuizQuestion(
  page: Page,
  optionIndex: number,
  options?: { isLast?: boolean; captureAfterAnswer?: () => Promise<void> }
): Promise<void> {
  const card = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
  await expect(card).toBeVisible({ timeout: 15_000 });
  const optButtons = card.locator('[data-testid^="concept-check-option-"]');
  await optButtons.nth(optionIndex).click();
  await card.getByTestId('concept-check-submit').click();
  await expect(card.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });

  if (options?.captureAfterAnswer) {
    await options.captureAfterAnswer();
  }

  await page.waitForTimeout(550);
  if (options?.isLast) {
    await page.getByTestId('quiz-finish-button').click();
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible({ timeout: 15_000 });
  } else {
    await page.getByTestId('quiz-next-button').click();
  }
}

test.describe('Look-lock visual capture suite', () => {
  test(`captures all ${LOOK_LOCK_SCREENSHOT_NAMES.length} canonical screenshots and runtime design geometry`, async ({
    page,
    browser,
  }, testInfo) => {
    const viewportId = testInfo.project.name as LookLockViewportId;
    const captureDir = resolveCaptureDir();
    const dbUrl = resolveVisualDbUrl();

    await seedLookLockCourse(dbUrl);
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    // Boot sessionless request to configure server adapters (fixed clock + deterministic shuffle)
    await page.goto('/');
    await configureVisualAdapters(page, {
      reset: true,
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });

    // =========================================================================
    // 1. Visitor pages (7) — signed out, fullPage: true
    // =========================================================================
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const resolvedSharedClasses = await measureResolvedSharedClasses(page);
    await captureFullPage(page, captureDir, viewportId, 'landing');

    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'sign-in');

    await page.goto('/sign-up');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('form')).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'sign-up');

    await page.goto('/reset-password?token=sample-reset-token');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('form')).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'reset-password');

    await page.goto('/forgot-password');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'forgot-password');

    await page.goto('/verify-email');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'verify-email');

    await page.goto('/this-page-does-not-exist');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'page-not-found');

    // =========================================================================
    // 2. Course pages (5) — signed in, fullPage: true
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_new_${viewportId}`,
      email: 'visual-learner@example.com',
    });

    await page.goto('/course');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const pageMetrics = await measurePageWidth(page);
    await captureFullPage(page, captureDir, viewportId, 'course-new');

    await page.goto('/course/overview');
    await expect(page.getByTestId('course-overview-hero')).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'about-exam');

    for (const sectionId of [
      'overview-section-areas',
      'overview-section-objectives',
      'overview-section-exclusions',
      'overview-section-scoring',
      'overview-section-logistics',
    ]) {
      const details = page.getByTestId(sectionId);
      const isOpen = await details.evaluate((el) => (el as HTMLDetailsElement).open);
      if (!isOpen) {
        await details.locator('summary').click();
      }
    }
    // Keep "Exam words", "Where the exam guide and today's docs differ", and every inner
    // guide-difference entry closed in `about-exam-open` (#187, #188).
    await expect(page.getByTestId('overview-section-words')).toHaveJSProperty('open', false);
    await expect(page.getByTestId('overview-section-differences')).toHaveJSProperty('open', false);
    const diffEntryDetails = page.locator('[data-testid^="guide-diff-item-"]');
    const diffEntryCount = await diffEntryDetails.count();
    expect(diffEntryCount).toBeGreaterThan(0);
    for (let i = 0; i < diffEntryCount; i += 1) {
      await expect(diffEntryDetails.nth(i)).toHaveJSProperty('open', false);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await captureFullPage(page, captureDir, viewportId, 'about-exam-open');

    // `about-exam-words` (#188): ONLY "Exam words" open (all other top-level rows closed)
    await page.goto('/course/overview');
    await expect(page.getByTestId('course-overview-hero')).toBeVisible();
    await page.getByTestId('overview-section-words').locator(':scope > summary').click();
    await expect(page.getByTestId('overview-section-words')).toHaveJSProperty('open', true);
    await expect(page.getByTestId('overview-exam-words')).toBeVisible();
    for (const closedId of [
      'overview-section-areas',
      'overview-section-objectives',
      'overview-section-exclusions',
      'overview-section-scoring',
      'overview-section-logistics',
      'overview-section-differences',
    ]) {
      await expect(page.getByTestId(closedId)).toHaveJSProperty('open', false);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await captureFullPage(page, captureDir, viewportId, 'about-exam-words');

    // `about-exam-differences` (#187): ONLY "Where the exam guide and today's docs differ" open,
    // with its first entry open and all other entries & top-level rows closed
    await page.goto('/course/overview');
    await expect(page.getByTestId('course-overview-hero')).toBeVisible();
    await page.getByTestId('overview-section-differences').locator(':scope > summary').click();
    await expect(page.getByTestId('overview-section-differences')).toHaveJSProperty('open', true);
    const firstDiffEntry = page.getByTestId('guide-diff-item-diff_ll_01_stop_reason_values');
    await firstDiffEntry.locator(':scope > summary').click();
    await expect(firstDiffEntry).toHaveJSProperty('open', true);
    await expect(firstDiffEntry).toContainText('Exam guide:');
    await expect(firstDiffEntry).toContainText('Today:');
    for (const closedId of [
      'overview-section-areas',
      'overview-section-objectives',
      'overview-section-exclusions',
      'overview-section-scoring',
      'overview-section-logistics',
      'overview-section-words',
    ]) {
      await expect(page.getByTestId(closedId)).toHaveJSProperty('open', false);
    }
    const allDiffEntries = page.locator('[data-testid^="guide-diff-item-"]');
    for (let i = 1; i < (await allDiffEntries.count()); i += 1) {
      await expect(allDiffEntries.nth(i)).toHaveJSProperty('open', false);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await captureFullPage(page, captureDir, viewportId, 'about-exam-differences');

    // Part-way learner: completes Lesson 1.1.1 with 1 of 3 quiz right (for #152)
    // and Lesson 3.1.1 with 3 of 3 quiz right, with NO Topic score in 65%-79%.
    await signInVisualLearner(page, {
      workosUserId: `visual_partway_${viewportId}`,
      email: 'visual-partway@example.com',
    });

    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('architecture-diagram-widget')).toBeVisible({ timeout: 20_000 });
    await openLessonQuiz(page);
    await answerQuizQuestion(page, 0); // right
    await answerQuizQuestion(page, 1); // wrong
    await answerQuizQuestion(page, 1, { isLast: true }); // wrong -> 1 of 3 right!

    await page.goto('/lessons/topic-3-1-lesson-1');
    await expect(page.getByTestId('config-inspector-widget')).toBeVisible({ timeout: 20_000 });
    await openLessonQuiz(page);
    await answerQuizQuestion(page, 0);
    await answerQuizQuestion(page, 0);
    await answerQuizQuestion(page, 0, { isLast: true }); // 3 of 3 right

    await page.goto('/course');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'course-part-way');

    await page.goto('/topics/topic-1-1');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'topic');

    // =========================================================================
    // 3. Lesson page (6) + Quick check (3) + Tutor panel (3 signed-in) + New view (1)
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_lesson_${viewportId}`,
      email: 'visual-lesson@example.com',
    });

    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
      replies: [
        {
          matchUserText: 'separate the two bakery tools',
          content: TUTOR_RICH_REPLY,
          finishReason: 'stop',
        },
        {
          matchUserText: 'Show me another way',
          steps: [
            {
              toolCalls: [ANOTHER_WAY_TOOL_CALL],
              finishReason: 'tool_calls',
            },
            {
              content:
                'Here is a flow view showing how clear tool boundaries and `is_error: true` steer the next turn [1].',
              finishReason: 'stop',
            },
          ],
        },
      ],
    });

    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('lesson-sources')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('message-assistant').first()).toBeVisible({ timeout: 10_000 });

    const lessonLayout = await measureLessonLayoutGeometry(page);

    // `lesson` (visible viewport) & `lesson-whole` (heading through sources)
    await captureViewportPage(page, captureDir, viewportId, 'lesson');
    await captureLessonWhole(page, captureDir, viewportId, 'lesson-whole');

    // `tutor-start` (Tutor panel before sending any message)
    await captureElement(
      page,
      page.getByTestId('workspace-tutor-pane'),
      captureDir,
      viewportId,
      'tutor-start'
    );

    // Quick check states: unanswered -> wrong -> right
    await captureUnclippedWidget(
      page,
      '[data-testid="step-widget-region"] [data-testid="concept-check-card"]',
      captureDir,
      viewportId,
      'quick-check'
    );

    const stepCheck = page.getByTestId('step-widget-region').getByTestId('concept-check-card');
    await stepCheck.locator('[data-testid^="concept-check-option-"]').nth(1).click();
    await stepCheck.getByTestId('concept-check-submit').click();
    await expect(stepCheck.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });
    await captureUnclippedWidget(
      page,
      '[data-testid="step-widget-region"] [data-testid="concept-check-card"]',
      captureDir,
      viewportId,
      'quick-check-wrong'
    );

    await stepCheck.locator('[data-testid^="concept-check-option-"]').nth(0).click();
    await stepCheck.getByTestId('concept-check-submit').click();
    await expect(
      stepCheck.locator('[data-testid^="concept-check-option-"]').nth(0)
    ).toHaveAttribute('data-result', 'right', { timeout: 10_000 });
    await captureUnclippedWidget(
      page,
      '[data-testid="step-widget-region"] [data-testid="concept-check-card"]',
      captureDir,
      viewportId,
      'quick-check-right'
    );

    // `tutor-reply` (ordered list, code, two citation marks [1], [2])
    await page.locator('#lesson-tutor-composer').fill('How should I separate the two bakery tools?');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').nth(1)).toContainText('UNKNOWN_SKU', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    await captureElement(
      page,
      page.getByTestId('workspace-tutor-pane'),
      captureDir,
      viewportId,
      'tutor-reply'
    );

    // `tutor-source-open` (visible Lesson page with source card popover open)
    await page
      .getByTestId('message-assistant')
      .nth(1)
      .locator('.citation-pill')
      .first()
      .click();
    await expect(page.locator('#source-card')).toBeVisible({ timeout: 10_000 });
    await captureViewportPage(page, captureDir, viewportId, 'tutor-source-open');

    // Close source card before opening "Show me another way"
    await page.keyboard.press('Escape');
    await expect(page.locator('#source-card')).toBeHidden({ timeout: 5_000 });

    // `another-way` (area under the Step after "Show me another way")
    await page.getByTestId('show-another-way-button').click();
    await expect(page.getByTestId('extra-widgets-region')).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByTestId('extra-widgets-region').getByTestId('architecture-diagram-widget')
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    await captureUnclippedWidget(
      page,
      '[data-testid="extra-widgets-region"]',
      captureDir,
      viewportId,
      'another-way'
    );

    // Isolate Lesson Quiz / End captures on a fresh learner so prior Tutor turns
    // (e.g. "Show me another way") do not leak into the Tutor sidebar.
    await signInVisualLearner(page, {
      workosUserId: `visual_lesson_quiz_${viewportId}`,
      email: 'visual-lesson-quiz@example.com',
    });
    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('message-assistant').first()).toBeVisible({ timeout: 10_000 });

    // Lesson Quiz: `lesson-quiz`, `lesson-quiz-answered`, `lesson-end`, `lesson-end-missed`
    await openLessonQuiz(page);
    await captureViewportPage(page, captureDir, viewportId, 'lesson-quiz');

    await answerQuizQuestion(page, 0, {
      captureAfterAnswer: async () => {
        await captureViewportPage(page, captureDir, viewportId, 'lesson-quiz-answered');
      },
    });
    await answerQuizQuestion(page, 0);
    await answerQuizQuestion(page, 0, { isLast: true });
    await captureViewportPage(page, captureDir, viewportId, 'lesson-end');

    // Retake quiz and miss 2 of 3 for `lesson-end-missed`
    await page.getByTestId('lesson-quiz-retake-button').click();
    await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible({ timeout: 15_000 });
    await answerQuizQuestion(page, 0); // right
    await answerQuizQuestion(page, 1); // wrong
    await answerQuizQuestion(page, 1, { isLast: true }); // wrong
    await captureViewportPage(page, captureDir, viewportId, 'lesson-end-missed');

    // =========================================================================
    // 4. Tutor limit states (7)
    // =========================================================================
    // 4a. `tutor-guest-limit`: isolated guest browser context with 5 used guest messages
    const guestContext = await browser.newContext({
      viewport: page.viewportSize()!,
      deviceScaleFactor: 1,
      locale: 'en-US',
      timezoneId: 'UTC',
      reducedMotion: 'reduce',
      colorScheme: 'dark',
    });
    try {
      const guestPage = await guestContext.newPage();
      await freezeBrowserClock(guestPage, LOOK_LOCK_FIXED_NOW_ISO);
      await guestPage.goto('/lessons/topic-1-1-lesson-1');
      await expect(guestPage.getByTestId('guest-lesson-header')).toBeVisible({ timeout: 20_000 });
      await expect(guestPage.getByTestId('guest-tutor-remaining')).toBeVisible({ timeout: 15_000 });

      // Seed 5 settled guest turns directly for this guest learner so "0 of 5 free left" shows
      const pool = new Pool({ connectionString: dbUrl });
      try {
        const guestRes = await pool.query<{ id: string }>(
          `SELECT id FROM learners WHERE is_guest = TRUE ORDER BY created_at DESC LIMIT 1`
        );
        const guestId = guestRes.rows[0]?.id;
        if (!guestId) throw new Error('Expected guest learner row to exist');
        for (let i = 1; i <= 5; i += 1) {
          await pool.query(
            `INSERT INTO spend_reservations (
               id, learner_id, turn_id, logical_turn_id, mode, attempt_number,
               reserved_completion_tokens, actual_completion_tokens,
               reserved_cost_microusd, actual_cost_microusd, status, is_guest, created_at, settled_at
             ) VALUES ($1, $2, $3, $4, 'lesson', 1, 1000, 120, 1000, 120, 'settled', TRUE, $5, $5)`,
            [
              `resv_ll_guest_${viewportId}_${i}`,
              guestId,
              `turn_ll_guest_${viewportId}_${i}`,
              `lturn_ll_guest_${viewportId}_${i}`,
              LOOK_LOCK_FIXED_NOW_ISO,
            ]
          );
        }
      } finally {
        await pool.end();
      }

      await guestPage.reload();
      await expect(guestPage.getByTestId('guest-tutor-limit-prompt')).toBeVisible({
        timeout: 15_000,
      });
      await captureElement(
        guestPage,
        guestPage.getByTestId('workspace-tutor-pane'),
        captureDir,
        viewportId,
        'tutor-guest-limit'
      );

      // `diagram-guest-limit`: "Ask about this" is off once the free messages are used
      await guestPage.getByTestId('arch-node-stop_gate').click();
      await expect(guestPage.getByTestId('architecture-ask-about-selected')).toBeDisabled();
      await captureUnclippedWidget(
        guestPage,
        '[data-testid="architecture-diagram-widget"]',
        captureDir,
        viewportId,
        'diagram-guest-limit'
      );
    } finally {
      await guestContext.close();
    }

    // 4b. Signed-in limits: reuse one Pool and two page loads so no count leaks into another picture
    const limitPool = new Pool({ connectionString: dbUrl });
    const limitLearnerIds: string[] = [];
    try {
      const seedUsage = async (
        learnerId: string,
        prefix: string,
        used: { count: number; at: string; tokens?: number }
      ) => {
        await limitPool.query(`DELETE FROM spend_reservations WHERE learner_id = $1`, [learnerId]);
        if (used.count <= 0) return;
        await limitPool.query(
          `INSERT INTO spend_reservations (
             id, learner_id, turn_id, logical_turn_id, mode, attempt_number,
             reserved_completion_tokens, actual_completion_tokens,
             reserved_cost_microusd, actual_cost_microusd, status, is_guest, created_at, settled_at
           )
           SELECT 'resv_ll_' || $1 || i, $2, 'turn_ll_' || $1 || i, 'lturn_ll_' || $1 || i, 'lesson', 1,
                  $3, $3, 120, 120, 'settled', FALSE, $4, $4
             FROM generate_series(1, $5::int) AS i`,
          [`${prefix}_${viewportId}_`, learnerId, used.tokens ?? 120, used.at, used.count]
        );
      };
      const askAndCaptureNotice = async (
        name: string,
        expectedTitle: string,
        expectedText: string,
        beforeCapture?: () => Promise<void>
      ) => {
        const box = page.locator('#lesson-tutor-composer');
        if ((await box.inputValue()) !== 'Can you summarize tool descriptions?') {
          await box.fill('Can you summarize tool descriptions?');
        }
        await page.getByTestId('tutor-send-button').click();
        await expect(page.getByTestId('degradation-notice-title')).toHaveText(expectedTitle, {
          timeout: 15_000,
        });
        await expect(page.getByTestId('degradation-notice-body')).toContainText(expectedText, {
          timeout: 15_000,
        });
        if (beforeCapture) await beforeCapture();
        await captureViewportPage(page, captureDir, viewportId, name);
      };

      const { learnerId: limitLearnerId } = await signInVisualLearner(page, {
        workosUserId: `visual_limit_${viewportId}`,
        email: 'visual-limit@example.com',
      });
      limitLearnerIds.push(limitLearnerId);
      await seedUsage(limitLearnerId, 'few_left', { count: 90, at: '2026-06-14T21:40:00.000Z' });
      await page.goto('/lessons/topic-2-1-lesson-1');
      await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('tutor-messages-left')).toHaveText('10 of 100 left');
      await captureElement(
        page,
        page.getByTestId('workspace-tutor-pane'),
        captureDir,
        viewportId,
        'tutor-few-left'
      );

      await seedUsage(limitLearnerId, 'limit', { count: 100, at: '2026-06-14T21:40:00.000Z' });
      await askAndCaptureNotice(
        'tutor-limit',
        'Tutor usage limit reached',
        "You've used today's 100 Tutor messages.",
        async () => {
          await expect(page.getByTestId('tutor-messages-left')).toHaveText('0 of 100 left');
        }
      );

      const { learnerId: noticeLearnerId } = await signInVisualLearner(page, {
        workosUserId: `visual_notices_${viewportId}`,
        email: 'visual-limit@example.com',
      });
      limitLearnerIds.push(noticeLearnerId);
      await seedUsage(noticeLearnerId, 'wait', { count: 5, at: '2026-06-15T13:59:24.000Z' });
      await page.goto('/lessons/topic-2-1-lesson-1');
      await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('tutor-messages-left')).toHaveCount(0);
      await askAndCaptureNotice(
        'tutor-wait-a-minute',
        'Short wait',
        "You've asked 5 times in one minute."
      );

      await seedUsage(noticeLearnerId, 'long_replies', {
        count: 5,
        at: '2026-06-15T09:40:00.000Z',
        tokens: 50_000,
      });
      await askAndCaptureNotice(
        'tutor-long-replies',
        'Tutor usage limit reached',
        "You've had many long Tutor replies today."
      );

      await seedUsage(noticeLearnerId, 'shared_limit', { count: 0, at: LOOK_LOCK_FIXED_NOW_ISO });
      await configureVisualAdapters(page, { quotaOverride: { aggregateDailyCapMicrousd: 0 } });
      try {
        await askAndCaptureNotice(
          'tutor-shared-limit',
          'Live Tutor temporarily paused',
          "The Tutor has reached today's limit for everyone."
        );
      } finally {
        await configureVisualAdapters(page, { quotaOverride: null });
      }
    } finally {
      if (limitLearnerIds.length > 0) {
        await limitPool.query(`DELETE FROM spend_reservations WHERE learner_id = ANY($1::uuid[])`, [
          limitLearnerIds,
        ]);
      }
      await limitPool.end();
    }

    // =========================================================================
    // 5. Widget states: Walkthrough (6), Simulator (4), Config (6), Diagram (2)
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_widgets_${viewportId}`,
      email: 'visual-widgets@example.com',
    });

    // 5a. Scenario Walkthrough (6)
    await page.goto('/lessons/topic-4-1-lesson-1');
    const walkthrough = page.getByTestId('scenario-walkthrough-widget');
    await expect(walkthrough).toBeVisible({ timeout: 20_000 });
    await captureUnclippedWidget(
      page,
      '[data-testid="scenario-walkthrough-widget"]',
      captureDir,
      viewportId,
      'walkthrough'
    );

    await walkthrough.getByTestId('scenario-choice-choice_explicit_rubric').click();
    await walkthrough.getByTestId('scenario-commit-choice').click();
    await expect(walkthrough.getByTestId('scenario-latest-outcome')).toBeVisible({
      timeout: 15_000,
    });
    await captureUnclippedWidget(
      page,
      '[data-testid="scenario-walkthrough-widget"]',
      captureDir,
      viewportId,
      'walkthrough-outcome'
    );

    await walkthrough.getByTestId('scenario-latest-other-options-toggle').click();
    await expect(walkthrough.getByTestId('scenario-latest-other-options')).toHaveAttribute(
      'open',
      ''
    );
    await captureUnclippedWidget(
      page,
      '[data-testid="scenario-walkthrough-widget"]',
      captureDir,
      viewportId,
      'walkthrough-others-open'
    );

    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 2', { timeout: 10_000 });
    await expect(walkthrough.getByTestId('scenario-active-stage')).toBeVisible({ timeout: 10_000 });
    await expect(walkthrough.getByTestId('scenario-latest-outcome')).toHaveCount(0);
    await expect(walkthrough.getByTestId('scenario-decision-history')).toBeVisible({
      timeout: 10_000,
    });
    await captureUnclippedWidget(
      page,
      '[data-testid="scenario-walkthrough-widget"]',
      captureDir,
      viewportId,
      'walkthrough-next-step'
    );

    await walkthrough.getByTestId('scenario-choice-choice_typed_schema').click();
    await walkthrough.getByTestId('scenario-commit-choice').click();
    await expect(walkthrough.getByTestId('scenario-completed-banner')).toBeVisible({
      timeout: 15_000,
    });
    await expect(walkthrough.getByTestId('scenario-latest-outcome')).toBeVisible({
      timeout: 15_000,
    });
    await captureUnclippedWidget(
      page,
      '[data-testid="scenario-walkthrough-widget"]',
      captureDir,
      viewportId,
      'walkthrough-complete'
    );

    await walkthrough.getByTestId('scenario-history-toggle-0').click();
    await expect(walkthrough.getByTestId('scenario-history-details-0')).toHaveAttribute('open', '');
    await captureUnclippedWidget(
      page,
      '[data-testid="scenario-walkthrough-widget"]',
      captureDir,
      viewportId,
      'walkthrough-row-open'
    );

    // 5b. Simulator (5 on agentic_loop; 2 more on isolated frozen hook_lifecycle sample in Section 8)
    await page.goto('/lessons/topic-5-1-lesson-1');
    const simulator = page.getByTestId('simulation-lab-widget');
    await expect(simulator).toBeVisible({ timeout: 20_000 });
    await captureUnclippedWidget(
      page,
      '[data-testid="simulation-lab-widget"]',
      captureDir,
      viewportId,
      'simulator'
    );

    const runSimEvent = async (eventId: string | null, expectedStepCount: number) => {
      if (eventId) {
        await simulator.getByTestId(`sim-event-${eventId}`).click();
      }
      await expect(simulator.getByTestId('sim-step-button')).toBeEnabled({ timeout: 5_000 });
      await page.waitForTimeout(520);
      await simulator.getByTestId('sim-step-button').click();
      await expect(simulator.getByTestId('simulation-step-count')).toContainText(
        `Steps: ${expectedStepCount}`,
        { timeout: 10_000 }
      );
    };

    await runSimEvent('send_user_request', 1);
    await captureUnclippedWidget(
      page,
      '[data-testid="simulation-lab-widget"]',
      captureDir,
      viewportId,
      'simulator-running'
    );

    await runSimEvent('model_returns_end_turn', 2);
    await expect(simulator.getByTestId('simulation-verdict')).toContainText(/completed/i, {
      timeout: 10_000,
    });
    await captureUnclippedWidget(
      page,
      '[data-testid="simulation-lab-widget"]',
      captureDir,
      viewportId,
      'simulator-pass'
    );

    await simulator.getByTestId('sim-reset-button').click();
    await expect(simulator.getByTestId('sim-event-send_user_request')).toBeVisible({
      timeout: 10_000,
    });
    await runSimEvent('send_user_request', 1);
    await expect(simulator.getByTestId('sim-event-inject_parse_text_antipattern')).toBeVisible({
      timeout: 10_000,
    });
    await runSimEvent('inject_parse_text_antipattern', 2);
    await expect(simulator.getByTestId('simulation-verdict')).toContainText(
      /The program stopped at the word DONE/i,
      {
        timeout: 10_000,
      }
    );
    await captureUnclippedWidget(
      page,
      '[data-testid="simulation-lab-widget"]',
      captureDir,
      viewportId,
      'simulator-violation'
    );

    // `simulator-safety-stop`: hit maxIterations (6) via normal tool rounds
    await simulator.getByTestId('sim-reset-button').click();
    await expect(simulator.getByTestId('sim-event-send_user_request')).toBeVisible({
      timeout: 10_000,
    });
    await runSimEvent('send_user_request', 1); // iter 1
    let simStep = 1;
    for (let round = 0; round < 5; round += 1) {
      simStep += 1;
      await runSimEvent('model_returns_tool_use', simStep);
      simStep += 1;
      await runSimEvent('execute_tool_success', simStep); // round 5 hits iter 6 -> safety limit
    }
    await expect(simulator.getByTestId('simulation-current-state')).toHaveAttribute(
      'data-state-id',
      'max_iterations_reached',
      { timeout: 10_000 }
    );
    await expect(simulator.getByTestId('simulation-verdict')).toContainText(/Safety cap reached/i, {
      timeout: 10_000,
    });
    await captureUnclippedWidget(
      page,
      '[data-testid="simulation-lab-widget"]',
      captureDir,
      viewportId,
      'simulator-safety-stop'
    );

    // 5c. Config inspector (8: Finished example + 7 learner-file states)
    await page.goto('/lessons/topic-3-1-lesson-1');
    const configWidget = page.getByTestId('config-inspector-widget');
    await expect(configWidget).toBeVisible({ timeout: 20_000 });
    await expect(configWidget.getByTestId('config-finished-example-panel')).toBeVisible({
      timeout: 10_000,
    });
    const exampleInitialHeight = await configWidget.evaluate((el) =>
      Math.ceil(el.getBoundingClientRect().height)
    );
    expect(
      exampleInitialHeight,
      `Finished example initial height (${exampleInitialHeight}px) must be <= 800px`
    ).toBeLessThanOrEqual(800);

    const exampleLine5 = configWidget.getByTestId('config-finished-example-line-5');
    await exampleLine5.click();
    await expect(exampleLine5).toHaveAttribute('data-selected', 'true');
    await expect(exampleLine5).toHaveAttribute('aria-current', 'true');
    const exampleMessage = configWidget.getByTestId('config-finished-example-message');
    await expect(exampleMessage).toContainText('mcp__books__issue_store_credit');

    const exampleClickedHeight = await configWidget.evaluate((el) =>
      Math.ceil(el.getBoundingClientRect().height)
    );
    expect(
      exampleClickedHeight,
      `Finished example clicked height (${exampleClickedHeight}px) must be <= 800px`
    ).toBeLessThanOrEqual(800);

    // Ensure clicked line and message box sentence are visible together at 1512x850 (and 1728x990)
    await exampleMessage.scrollIntoViewIfNeeded();
    const examplePairGeometry = await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="lesson-teaching-pane"]');
      const line = document.querySelector('[data-testid="config-finished-example-line-5"]');
      const msg = document.querySelector('[data-testid="config-finished-example-message"]');
      if (!pane || !line || !msg) return null;
      const paneRect = pane.getBoundingClientRect();
      const lineRect = line.getBoundingClientRect();
      const msgRect = msg.getBoundingClientRect();
      return {
        viewportHeight: window.innerHeight,
        paneTop: paneRect.top,
        paneBottom: paneRect.bottom,
        lineTop: lineRect.top,
        lineBottom: lineRect.bottom,
        msgTop: msgRect.top,
        msgBottom: msgRect.bottom,
      };
    });
    expect(examplePairGeometry).not.toBeNull();
    expect(examplePairGeometry!.lineTop).toBeGreaterThanOrEqual(examplePairGeometry!.paneTop - 1);
    expect(examplePairGeometry!.msgBottom).toBeLessThanOrEqual(
      Math.min(examplePairGeometry!.paneBottom, examplePairGeometry!.viewportHeight) + 1
    );

    await captureUnclippedWidget(
      page,
      '[data-testid="config-inspector-widget"]',
      captureDir,
      viewportId,
      'config-example'
    );

    // Switch to the Learner's file tab and wait for tab-switch PATCH before capturing learner states
    const learnerTabPatch = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        res.url().includes('/api/a2ui/surfaces/') &&
        res.status() === 200,
      { timeout: 10_000 }
    );
    await configWidget.getByTestId('config-file-tab-orchard_hooks').click();
    await expect(configWidget.getByTestId('config-inspector-editor')).toBeVisible({
      timeout: 10_000,
    });
    await learnerTabPatch;

    await captureUnclippedWidget(
      page,
      '[data-testid="config-inspector-widget"]',
      captureDir,
      viewportId,
      'config'
    );

    await configWidget.getByTestId('config-inspector-validate-btn').click();
    await expect(configWidget.getByTestId('config-inspector-diagnostics')).toBeVisible({
      timeout: 10_000,
    });
    await captureUnclippedWidget(
      page,
      '[data-testid="config-inspector-widget"]',
      captureDir,
      viewportId,
      'config-errors'
    );

    await configWidget.getByTestId('config-inspector-diff-toggle').click();
    await expect(configWidget.getByTestId('config-inspector-reference-diff')).toBeVisible({
      timeout: 10_000,
    });
    await captureUnclippedWidget(
      page,
      '[data-testid="config-inspector-widget"]',
      captureDir,
      viewportId,
      'config-compare'
    );

    await configWidget.getByTestId('config-inspector-diff-toggle').click();
    await expect(configWidget.getByTestId('config-inspector-reference-diff')).toBeHidden({
      timeout: 5_000,
    });

    // Helper: fill editor and wait for the debounced draft PATCH to settle so no 409 merge notice races with capture
    const configEditor = configWidget.getByTestId('config-inspector-editor');
    const fillConfigAndSettle = async (text: string, scrollMode: 'top' | 'bottom') => {
      const patchSettled = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.status() === 200,
        { timeout: 10_000 }
      );
      await configEditor.fill(text);
      await patchSettled;
      await configEditor.evaluate((el, mode) => {
        el.scrollTop = mode === 'top' ? 0 : el.scrollHeight;
        el.dispatchEvent(new Event('scroll'));
      }, scrollMode);
      await configEditor.blur();
    };

    // After any edit, result box stays in place with "Check again" in note grey and cleared line marks
    await fillConfigAndSettle(PARTIALLY_EDITED_CONFIG_JSON, 'top');
    await expect(configWidget.getByTestId('config-validation-summary')).toHaveText('Check again', {
      timeout: 5_000,
    });
    await captureUnclippedWidget(
      page,
      '[data-testid="config-inspector-widget"]',
      captureDir,
      viewportId,
      'config-check-again'
    );

    // Step 1 done with Step 2 still left, and the other-Step disclosure line OPEN
    await fillConfigAndSettle(STEP_1_FIXED_CONFIG_JSON, 'bottom');
    await configWidget.getByTestId('config-inspector-validate-btn').click();
    await expect(configWidget.getByTestId('config-validation-summary')).toHaveClass(/text-ok/, {
      timeout: 10_000,
    });
    await expect(configWidget.getByTestId('config-other-steps-summary')).toBeVisible({
      timeout: 5_000,
    });
    await configWidget.getByTestId('config-other-steps-summary').click();
    await expect(configWidget.getByTestId('config-other-steps-list')).toBeVisible({
      timeout: 5_000,
    });
    await configWidget.getByTestId('config-other-steps-summary').blur();
    await captureUnclippedWidget(
      page,
      '[data-testid="config-inspector-widget"]',
      captureDir,
      viewportId,
      'config-step-done'
    );

    await fillConfigAndSettle(REFERENCE_CONFIG_JSON, 'bottom');
    await configWidget.getByTestId('config-inspector-validate-btn').click();
    await expect(configWidget.getByTestId('config-validation-summary')).toHaveText('Step 1 done.', {
      timeout: 10_000,
    });
    await configWidget.getByTestId('config-inspector-validate-btn').blur();
    await captureUnclippedWidget(
      page,
      '[data-testid="config-inspector-widget"]',
      captureDir,
      viewportId,
      'config-pass'
    );

    // Yellow "1 line to compare" result when a command cannot be judged (#144)
    await fillConfigAndSettle(COMPARE_LINE_CONFIG_JSON, 'top');
    await configWidget.getByTestId('config-inspector-validate-btn').click();
    await expect(configWidget.getByTestId('config-validation-summary')).toHaveText(
      '1 line to compare',
      { timeout: 10_000 }
    );
    await expect(configWidget.getByTestId('config-validation-summary')).toHaveClass(/text-warn/);
    await configWidget.getByTestId('config-inspector-validate-btn').blur();
    await captureUnclippedWidget(
      page,
      '[data-testid="config-inspector-widget"]',
      captureDir,
      viewportId,
      'config-compare-line'
    );

    // 5d. Diagram (2)
    await page.goto('/lessons/topic-1-1-lesson-1');
    const diagram = page.getByTestId('architecture-diagram-widget');
    await expect(diagram).toBeVisible({ timeout: 20_000 });
    await captureUnclippedWidget(
      page,
      '[data-testid="architecture-diagram-widget"]',
      captureDir,
      viewportId,
      'diagram'
    );

    await diagram.getByTestId('arch-node-stop_gate').click();
    await expect(diagram.getByTestId('architecture-inspector')).toBeVisible({ timeout: 10_000 });
    await captureUnclippedWidget(
      page,
      '[data-testid="architecture-diagram-widget"]',
      captureDir,
      viewportId,
      'diagram-part-open'
    );

    // =========================================================================
    // 6. Topic Test (5) + Going over mistakes / Debrief (2)
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_test_pass_${viewportId}`,
      email: 'visual-pass@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
    await captureFullPage(page, captureDir, viewportId, 'test-start');

    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    // Option A is always the authored first (correct) option under deterministicShuffle
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    await captureFullPage(page, captureDir, viewportId, 'test-question');

    for (let pos = 1; pos < 5; pos += 1) {
      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId('option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }

    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    await captureFullPage(page, captureDir, viewportId, 'test-review');

    const ttSubmitIso = '2026-06-15T14:04:15.000Z';
    await configureVisualAdapters(page, {
      fixedNowIso: ttSubmitIso,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, ttSubmitIso);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/attempts\/.+\/results$/, { timeout: 15_000 });
    await expect(page.locator('[data-testid^="results-item-guide-diff-"]')).toHaveCount(0);
    await captureFullPage(page, captureDir, viewportId, 'test-results-pass');

    // Same-day practice Topic Test run (#148): test-results-practice (all right), test-start-practice, topic-practice
    const ttPracticeStartIso = '2026-06-15T14:10:00.000Z';
    await configureVisualAdapters(page, {
      fixedNowIso: ttPracticeStartIso,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, ttPracticeStartIso);

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('topic-test-practice-notice')).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    for (let pos = 0; pos < 5; pos += 1) {
      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId('option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }

    const ttPracticeSubmitIso = '2026-06-15T14:14:15.000Z';
    await configureVisualAdapters(page, {
      fixedNowIso: ttPracticeSubmitIso,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, ttPracticeSubmitIso);
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/attempts\/.+\/results$/, { timeout: 15_000 });
    await expect(page.getByTestId('results-practice-badge')).toBeVisible({ timeout: 10_000 });
    await captureFullPage(page, captureDir, viewportId, 'test-results-practice');

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('topic-test-practice-notice')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-testid^="briefing-practice-tag-"]')).toHaveCount(1);
    await captureFullPage(page, captureDir, viewportId, 'test-start-practice');

    await page.goto('/topics/topic-1-1');
    await expect(page.getByTestId('topic-past-attempts-section')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid^="topic-practice-tag-"]')).toHaveCount(1);
    await captureFullPage(page, captureDir, viewportId, 'topic-practice');

    // Failing Topic Test (2/5 = 40%, Needs review — NOT 65%-79%) -> Debrief (2)
    await signInVisualLearner(page, {
      workosUserId: `visual_test_fail_${viewportId}`,
      email: 'visual-fail@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    const failAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    for (let pos = 0; pos < 5; pos += 1) {
      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos < 2 ? 'option-A' : 'option-B').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }

    await configureVisualAdapters(page, {
      fixedNowIso: ttSubmitIso,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, ttSubmitIso);
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${failAttemptId}/results$`), {
      timeout: 15_000,
    });
    await captureFullPage(page, captureDir, viewportId, 'test-results-fail');

    await page.goto(`/attempts/${failAttemptId}/debrief`);
    await expect(page.getByTestId('debrief-workspace')).toHaveAttribute('data-session-id', /^dsess_/, {
      timeout: 15_000,
    });
    await expect(page.getByTestId('debrief-summary-widget')).toBeVisible({ timeout: 15_000 });
    await captureViewportPage(page, captureDir, viewportId, 'debrief');

    await page.goto(`/attempts/${failAttemptId}/debrief?focusItem=2`);
    await expect(page.getByTestId('debrief-focused-item-card')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('debrief-summary-widget')).toBeVisible({ timeout: 15_000 });
    await captureViewportPage(page, captureDir, viewportId, 'debrief-question');

    // `debrief-cited` (#159): the source row holds only the two sources that the reply cites
    await configureVisualAdapters(page, {
      fixedNowIso: ttSubmitIso,
      deterministicShuffle: true,
      replies: [
        {
          content:
            'The check has to run before the tool does [1].\n\nA record written afterwards cannot stop the call any more [2].',
          finishReason: 'stop',
        },
      ],
    });
    await page.locator('#debrief-tutor-composer').fill('Why does the order matter here?');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText('any more', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    await expect(
      page.getByRole('region', { name: 'Verified official sources' }).getByRole('button')
    ).toHaveCount(2);
    await captureViewportPage(page, captureDir, viewportId, 'debrief-cited');

    // =========================================================================
    // 7. Mock Exam (6) — fullPage: true
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_mock_${viewportId}`,
      email: 'visual-mock@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/mocks');
    await expect(page.getByTestId('mock-exams-index-view')).toBeVisible({ timeout: 15_000 });
    await captureFullPage(page, captureDir, viewportId, 'mocks');

    await page.goto('/mocks/mock-exam-1');
    await expect(page.getByTestId('mock-briefing-view')).toBeVisible({ timeout: 15_000 });
    await captureFullPage(page, captureDir, viewportId, 'mock-start');

    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('mock-timer-display')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    await captureFullPage(page, captureDir, viewportId, 'mock-question');

    for (let pos = 1; pos < 4; pos += 1) {
      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos < 3 ? 'option-A' : 'option-B').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }

    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    await captureFullPage(page, captureDir, viewportId, 'mock-review');

    const mockSubmitIso = '2026-06-15T14:12:30.000Z';
    await configureVisualAdapters(page, {
      fixedNowIso: mockSubmitIso,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, mockSubmitIso);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/attempts\/.+\/results$/, { timeout: 15_000 });
    await expect(page.getByTestId('mock-exam-results-view')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid^="results-item-guide-diff-"]')).toHaveCount(0);
    await captureFullPage(page, captureDir, viewportId, 'mock-results');

    // `mocks-new-scenarios` (#189): Mock Exam 1 submitted, two scenarios still new
    await page.goto('/mocks');
    await expect(page.getByTestId('mock-exams-index-view')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Open mock exam 2');
    await expect(page.getByTestId('mocks-index-nothing-starts-note')).toHaveText(
      "Nothing starts until you press Start. Mock exam 2 has 2 scenarios you haven't practiced yet."
    );
    await expect(page.getByTestId('mock-index-scenarios-mock-exam-2')).toHaveText(
      'Customer support · Code generation · Claude Code in CI (new for you) · Data extraction (new for you)'
    );
    await captureFullPage(page, captureDir, viewportId, 'mocks-new-scenarios');

    // =========================================================================
    // 7b. Ticket #149 new states (3): `test-start-running`, `mock-start-running`, `mock-question-waiting`
    // Isolated learners after all 56 baseline captures so existing PNGs remain untouched.
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_test_running_${viewportId}`,
      email: 'visual-test-running@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    await page.goBack();
    await expect(page.getByTestId('attempt-active-gate')).toContainText(
      'This topic test is running.',
      { timeout: 15_000 }
    );
    await captureFullPage(page, captureDir, viewportId, 'test-start-running');

    await signInVisualLearner(page, {
      workosUserId: `visual_mock_running_${viewportId}`,
      email: 'visual-mock-running@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/mocks/mock-exam-1');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

    // Advance 48 minutes -> exact "Mock exam 1 is running. 1h 12m left."
    const mockRunningIso = '2026-06-15T14:48:00.000Z';
    await configureVisualAdapters(page, {
      fixedNowIso: mockRunningIso,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, mockRunningIso);

    await page.goBack();
    await expect(page.getByTestId('attempt-active-gate')).toContainText(
      'Mock exam 1 is running. 1h 12m left.',
      { timeout: 15_000 }
    );
    await captureFullPage(page, captureDir, viewportId, 'mock-start-running');

    // Hold GET /api/attempts/* while resuming so options/flag are off and clock shows "-:--:--"
    const waitingHoldResolvers: Array<() => void> = [];
    let holdWaiting = true;
    await page.route('**/api/attempts/*', async (route) => {
      if (route.request().method() === 'GET' && holdWaiting) {
        await new Promise<void>((resolve) => {
          waitingHoldResolvers.push(resolve);
        });
      }
      await route.continue().catch(() => {});
    });

    await page.getByTestId('gate-resume-attempt').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('mock-timer-display')).toHaveText('-:--:--', { timeout: 10_000 });
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeChecked();
    await expect(page.getByTestId('option-A').locator('input[type="radio"]')).toBeDisabled();
    await expect(page.getByTestId('flag-toggle-button')).toBeDisabled();
    await captureFullPage(page, captureDir, viewportId, 'mock-question-waiting');

    holdWaiting = false;
    while (waitingHoldResolvers.length > 0) {
      waitingHoldResolvers.shift()?.();
    }
    await page.unroute('**/api/attempts/*');

    // =========================================================================
    // 7c. Ticket #150 new states (11): isolated learners after all 59 baseline
    // captures so existing PNGs remain untouched.
    // =========================================================================
    const visualOrigin = new URL(page.url()).origin;

    // 7c.1 mock-start-no-reply
    await signInVisualLearner(page, {
      workosUserId: `visual_150_mock_start_${viewportId}`,
      email: 'visual-150-start@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/mocks/mock-exam-1');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.route('**/api/assessments/mock-exam-1/start', async (route) => {
      await route.abort('failed');
    });
    await page.route('**/api/assessments/gate-status', async (route) => {
      await route.abort('failed');
    });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-briefing-error')).toHaveText(
      "We can't reach the server. Your test may be running. Checking again…",
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('start-mock-button')).toBeDisabled();
    await captureFullPage(page, captureDir, viewportId, 'mock-start-no-reply');
    await page.unroute('**/api/assessments/mock-exam-1/start');
    await page.unroute('**/api/assessments/gate-status');

    // 7c.2 mock-not-saved, mock-offline, mock-submit-blocked, mock-time-up-offline, mock-results-blank
    await signInVisualLearner(page, {
      workosUserId: `visual_150_mock_offline_${viewportId}`,
      email: 'visual-150-mock-offline@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/mocks/mock-exam-1');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    const mockOfflineAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Save Q1 online as Option A so it has an earlier server-saved answer
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

    // Fail Q2 save while online -> "Not saved yet. Trying again." in header (clock shifts left)
    await page.route('**/api/attempts/*/responses/*', async (route) => {
      await route.abort('failed');
    });
    await page.getByTestId('nav-item-1').click();
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Not saved yet. Trying again.', {
      timeout: 10_000,
    });
    await captureFullPage(page, captureDir, viewportId, 'mock-not-saved');

    // Go offline, answer Q3 and Q4 -> 3 answers waiting in yellow bar (no status in header)
    await page.context().setOffline(true);
    await page.getByTestId('nav-item-2').click();
    await page.getByTestId('option-A').click();
    await page.getByTestId('nav-item-3').click();
    await page.getByTestId('option-B').click();
    await expect(page.getByTestId('mock-offline-bar')).toBeVisible();
    await expect(page.getByTestId('save-status')).toHaveText(
      "You're offline. 3 answers are waiting on this device."
    );
    await captureFullPage(page, captureDir, viewportId, 'mock-offline');

    // Also change Q1 from earlier Option A to Option B offline, then try Submit -> blocked guard right above Submit
    await page.getByTestId('nav-item-0').click();
    await page.getByTestId('option-B').click();
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page.getByTestId('pre-submit-flush-guard')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('pre-submit-flush-guard')).toContainText(
      "Questions 3 and 4 aren't saved yet. If you submit now, they count as blank. For question 1, your earlier answer counts. Question 2 may not be saved yet. If you submit now, it may count as blank, or your earlier answer may count."
    );
    await page.evaluate(async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      window.scrollTo(0, 0);
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    });
    await captureFullPage(page, captureDir, viewportId, 'mock-submit-blocked');

    // Return to Q1 while offline and advance browser clock past 120m -> red time-up bar with unsaved answers
    await page.getByTestId('back-to-questions-button').click();
    await expect(page.getByTestId('active-question-panel')).toBeVisible({ timeout: 10_000 });
    const mockExpiredIso = '2026-06-15T16:00:05.000Z';
    await freezeBrowserClock(page, mockExpiredIso);
    await expect(page.getByTestId('mock-expiry-lock-banner')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('mock-expiry-lock-banner')).toContainText(
      "Time's up. Questions 3 and 4 weren't saved in time and count as blank. For question 1, your earlier answer counts. Question 2 may not have been saved in time. It may count as blank, or your earlier answer may count. Your results open when you're online."
    );
    await captureFullPage(page, captureDir, viewportId, 'mock-time-up-offline');

    // Come back online with server clock past 120m (refresh test-session cookie for +2h clock) ->
    // results open with repeated sentence inside yellow expiry box
    let holdPostExpiry = true;
    await page.route('**/api/attempts/*', async (route) => {
      if (holdPostExpiry) {
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.unroute('**/api/attempts/*/responses/*');
    await page.context().setOffline(false);
    await configureVisualAdapters(page, {
      fixedNowIso: mockExpiredIso,
      deterministicShuffle: true,
    });
    await signInVisualLearner(page, {
      workosUserId: `visual_150_mock_offline_${viewportId}`,
      email: 'visual-150-mock-offline@example.com',
    });
    holdPostExpiry = false;
    await page.unroute('**/api/attempts/*');
    await page.getByTestId('expiry-retry-button').click().catch(() => {});
    await expect(page).toHaveURL(new RegExp(`/attempts/${mockOfflineAttemptId}/results$`), {
      timeout: 15_000,
    });
    await expect(page.getByTestId('mock-results-unsaved-note')).toHaveText(
      "Questions 2 to 4 weren't saved in time and count as blank. For question 1, your earlier answer counts.",
      { timeout: 10_000 }
    );
    await captureFullPage(page, captureDir, viewportId, 'mock-results-blank');

    // 7c.3 mock-submit-no-reply & mock-ended-elsewhere
    await signInVisualLearner(page, {
      workosUserId: `visual_150_mock_submit_nr_${viewportId}`,
      email: 'visual-150-mock-submit@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/mocks/mock-exam-1');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    const mockNrAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });

    await page.route('**/api/attempts/*/submit', async (route) => {
      await route.abort('failed');
    });
    await page.route('**/api/attempts/*', async (route) => {
      if (route.request().method() === 'GET') {
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.getByTestId('confirm-submit-button').click();
    await expect(page.getByTestId('submit-error')).toHaveText(
      'Your test may not be submitted yet. Check your connection and try again.',
      { timeout: 10_000 }
    );
    await page.evaluate(async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      window.scrollTo(0, 0);
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    });
    await captureFullPage(page, captureDir, viewportId, 'mock-submit-no-reply');
    await page.unroute('**/api/attempts/*/submit');
    await page.unroute('**/api/attempts/*');

    // Return to Q1, submit attempt from server (simulating another tab/computer), focus -> mock-ended-elsewhere
    await page.getByTestId('back-to-questions-button').click();
    await expect(page.getByTestId('active-question-panel')).toBeVisible({ timeout: 10_000 });
    const submitElsewhereRes = await page.request.post(
      `/api/attempts/${encodeURIComponent(mockNrAttemptId)}/submit`,
      { headers: { origin: visualOrigin } }
    );
    expect(submitElsewhereRes.status()).toBe(200);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByTestId('ended-elsewhere-banner')).toContainText(
      'You submitted this test in another tab or on another computer.',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('mock-timer-display')).toHaveText('-:--:--');
    await captureFullPage(page, captureDir, viewportId, 'mock-ended-elsewhere');

    // 7c.4 test-offline, test-submit-blocked, test-ended-elsewhere
    await signInVisualLearner(page, {
      workosUserId: `visual_150_test_${viewportId}`,
      email: 'visual-150-test@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    const tt150AttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    await page.getByTestId('option-A').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

    await page.context().setOffline(true);
    for (const pos of [1, 2, 3]) {
      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId('option-A').click();
    }
    await expect(page.getByTestId('save-status')).toHaveText(
      "You're offline. 3 answers are waiting on this device."
    );
    await captureFullPage(page, captureDir, viewportId, 'test-offline');

    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page.getByTestId('pre-submit-flush-guard')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('pre-submit-flush-guard')).toContainText(
      "Questions 2 to 4 aren't saved yet. If you submit now, they count as blank."
    );
    await page.evaluate(async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      window.scrollTo(0, 0);
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    });
    await captureFullPage(page, captureDir, viewportId, 'test-submit-blocked');

    await page.getByTestId('review-back-button').click();
    await expect(page.getByTestId('active-question-panel')).toBeVisible({ timeout: 10_000 });
    await page.context().setOffline(false);
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

    const abandonElsewhereRes = await page.request.post(
      `/api/attempts/${encodeURIComponent(tt150AttemptId)}/abandon`,
      {
        headers: { origin: visualOrigin, 'content-type': 'application/json' },
        data: { confirmed: true },
      }
    );
    expect(abandonElsewhereRes.status()).toBe(200);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByTestId('ended-elsewhere-banner')).toContainText(
      'You left this test in another tab or on another computer.',
      { timeout: 10_000 }
    );
    await captureFullPage(page, captureDir, viewportId, 'test-ended-elsewhere');

    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    // =========================================================================
    // 7c. Ticket #146 new states (3): `tutor-stopped`, `tutor-stopped-early`, `tutor-interrupted`
    // =========================================================================
    // `tutor-stopped`: stopped after partial text arrives
    await signInVisualLearner(page, {
      workosUserId: `visual_stopped_${viewportId}`,
      email: 'visual-stopped@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
      replies: [
        {
          matchUserText: 'Why keep tool descriptions distinct?',
          streamChunks: [
            {
              content:
                'Clear tool descriptions stop Claude from guessing between overlapping tools [1].',
              delayMs: 0,
            },
            { content: ' NEVER_SHOWN_TAIL', delayMs: 12_000 },
          ],
        },
      ],
    });
    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await page.locator('#lesson-tutor-composer').fill('Why keep tool descriptions distinct?');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant-streaming')).toContainText(
      'Clear tool descriptions stop Claude from guessing between overlapping tools',
      { timeout: 15_000 }
    );
    await page.waitForTimeout(550);
    await page.getByTestId('tutor-stop-button').click();
    await expect(page.getByTestId('tutor-status-notice')).toHaveText('Stopped', {
      timeout: 10_000,
    });
    await expect(page.getByTestId('tutor-send-button')).toBeVisible();
    await captureElement(
      page,
      page.getByTestId('workspace-tutor-pane'),
      captureDir,
      viewportId,
      'tutor-stopped'
    );

    // `tutor-stopped-early`: stopped before first visible word
    await signInVisualLearner(page, {
      workosUserId: `visual_stopped_early_${viewportId}`,
      email: 'visual-stopped-early@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
      replies: [
        {
          matchUserText: 'Why keep tool descriptions distinct?',
          reasoning: 'Silent reasoning before visible output',
          content: 'NEVER_SHOWN_EARLY',
          delayMs: 12_000,
        },
      ],
    });
    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await page.locator('#lesson-tutor-composer').fill('Why keep tool descriptions distinct?');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('tutor-stop-button')).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(550);
    await page.getByTestId('tutor-stop-button').click();
    await expect(page.getByTestId('tutor-status-notice')).toHaveText(
      'Stopped before the reply began.',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('tutor-try-again-button')).toBeVisible();
    await captureElement(
      page,
      page.getByTestId('workspace-tutor-pane'),
      captureDir,
      viewportId,
      'tutor-stopped-early'
    );

    // `tutor-interrupted`: connection drops mid-reply -> partial text + error box + Try again
    await signInVisualLearner(page, {
      workosUserId: `visual_interrupted_${viewportId}`,
      email: 'visual-interrupted@example.com',
    });
    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await page.route(
      '**/api/tutor',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: 'data: {"type":"text-delta","id":"t","delta":"Clear tool descriptions stop Claude from guessing between"}\n\n',
        }),
      { times: 1 }
    );
    await page.locator('#lesson-tutor-composer').fill('Why keep tool descriptions distinct?');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('tutor-turn-error')).toContainText(
      'The connection was interrupted.',
      { timeout: 10_000 }
    );
    await expect(page.getByTestId('tutor-try-again-button')).toBeVisible();
    await captureElement(
      page,
      page.getByTestId('workspace-tutor-pane'),
      captureDir,
      viewportId,
      'tutor-interrupted'
    );

    // =========================================================================
    // 7d. Ticket #152 new states (5): `lesson-quiz-done`, `course-test-failed`,
    // `topic-test-failed`, `mock-start-readiness`, `mock-start-readiness-open`
    // =========================================================================
    // `lesson-quiz-done`: Step 2 (last step of sample Lesson 2.1.1) after a finished quiz
    await signInVisualLearner(page, {
      workosUserId: `visual_quiz_done_${viewportId}`,
      email: 'visual-quiz-done@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);
    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await openLessonQuiz(page);
    await answerQuizQuestion(page, 0);
    await answerQuizQuestion(page, 0);
    await answerQuizQuestion(page, 0, { isLast: true });
    await page.getByTestId('step-indicator').click();
    await page.getByTestId('step-menu-item-1').click();
    await expect(page.getByTestId('take-quiz-button')).toHaveText('See your quiz result', {
      timeout: 15_000,
    });
    await captureViewportPage(page, captureDir, viewportId, 'lesson-quiz-done');

    // `course-test-failed` & `topic-test-failed`: all Lessons of Topic 1.1 finished + Topic Test 1.1 failed (40%)
    await signInVisualLearner(page, {
      workosUserId: `visual_tt_failed_${viewportId}`,
      email: 'visual-tt-failed@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);
    await page.goto('/lessons/topic-1-1-lesson-1');
    await expect(page.getByTestId('architecture-diagram-widget')).toBeVisible({ timeout: 20_000 });
    await openLessonQuiz(page);
    await answerQuizQuestion(page, 0);
    await answerQuizQuestion(page, 0);
    await answerQuizQuestion(page, 0, { isLast: true });

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    for (let pos = 0; pos < 5; pos += 1) {
      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos < 2 ? 'option-A' : 'option-B').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await configureVisualAdapters(page, {
      fixedNowIso: ttSubmitIso,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, ttSubmitIso);
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/attempts\/.+\/results$/, { timeout: 15_000 });

    await page.goto('/course');
    await expect(page.getByTestId('primary-action-cta')).toContainText('Review Step:', {
      timeout: 15_000,
    });
    await captureFullPage(page, captureDir, viewportId, 'course-test-failed');

    await page.goto('/topics/topic-1-1');
    await expect(page.getByTestId('topic-primary-cta')).toContainText('Review Step:', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('topic-secondary-retake-cta')).toHaveText('Retake topic test');
    await captureFullPage(page, captureDir, viewportId, 'topic-test-failed');

    // `mock-start-readiness` & `mock-start-readiness-open`: Mock exam 2 of the sample Course with readiness note
    await signInVisualLearner(page, {
      workosUserId: `visual_mock_readiness_${viewportId}`,
      email: 'visual-mock-readiness@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);
    await page.goto('/mocks/mock-exam-2');
    await expect(page.getByTestId('start-mock-button')).toHaveText('Start Mock exam 2', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('mock-readiness-warning')).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'mock-start-readiness');

    await page.getByTestId('mock-readiness-summary').click();
    await expect(page.getByTestId('mock-readiness-gaps-list')).toBeVisible();
    await captureFullPage(page, captureDir, viewportId, 'mock-start-readiness-open');

    // =========================================================================
    // 7e. Ticket #147 new states (2): `tutor-table`, `tutor-new-view-link`
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_table_${viewportId}`,
      email: 'visual-table@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
      replies: [
        {
          matchUserText: 'Compare the two bakery tools in a table',
          content: TUTOR_TABLE_REPLY,
          finishReason: 'stop',
        },
      ],
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);
    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await page.locator('#lesson-tutor-composer').fill('Compare the two bakery tools in a table.');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').nth(1).locator('table')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    await captureElement(
      page,
      page.getByTestId('workspace-tutor-pane'),
      captureDir,
      viewportId,
      'tutor-table'
    );

    await signInVisualLearner(page, {
      workosUserId: `visual_new_view_link_${viewportId}`,
      email: 'visual-new-view-link@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
      replies: [
        {
          matchUserText: 'Show me another way',
          steps: [
            {
              toolCalls: [ANOTHER_WAY_TOOL_CALL],
              finishReason: 'tool_calls',
            },
            {
              content:
                'Here is a flow view showing how clear tool boundaries and `is_error: true` steer the next turn [1].',
              finishReason: 'stop',
            },
          ],
        },
      ],
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);
    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('show-another-way-button').click();
    await expect(page.getByTestId('extra-widgets-region')).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByTestId('extra-widgets-region').getByTestId('architecture-diagram-widget')
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('tutor-go-to-new-view')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
    await captureElement(
      page,
      page.getByTestId('workspace-tutor-pane'),
      captureDir,
      viewportId,
      'tutor-new-view-link'
    );

    // =========================================================================
    // 7f. Ticket #151 new states (5): `lesson-signed-out`, `lesson-not-found`,
    // `config-conflict`, `simulator-no-answer`, `quick-check-no-answer`
    // =========================================================================
    // `lesson-signed-out` (after Next step while signed out)
    await signInVisualLearner(page, {
      workosUserId: `visual_151_signed_out_${viewportId}`,
      email: 'visual-lesson@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);
    await page.goto('/lessons/topic-2-1-lesson-1');
    await expect(page.getByTestId('concept-check-card')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('lesson-sources')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('message-assistant').first()).toBeVisible({ timeout: 10_000 });
    const progress401Route = async (route: import('@playwright/test').Route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Unauthorized' }),
        });
        return;
      }
      await route.continue();
    };
    await page.route('**/api/lesson/progress', progress401Route);
    try {
      await page.getByTestId('step-next-button').click();
      await expect(page.getByTestId('step-navigation-error')).toContainText(
        "You're signed out. Sign in to go on.",
        { timeout: 10_000 }
      );
      await captureViewportPage(page, captureDir, viewportId, 'lesson-signed-out');
    } finally {
      await page.unroute('**/api/lesson/progress', progress401Route);
    }

    // `lesson-not-found` (mistyped Lesson URL -> HTTP 404)
    const missingLessonRes = await page.goto('/lessons/not-a-real-lesson');
    expect(missingLessonRes?.status()).toBe(404);
    await expect(page.getByTestId('lesson-not-found')).toBeVisible({ timeout: 10_000 });
    await captureFullPage(page, captureDir, viewportId, 'lesson-not-found');

    // `config-conflict` (conflict box + config exercise)
    const conflictUid = `visual_151_conflict_${viewportId}`;
    await signInVisualLearner(page, {
      workosUserId: conflictUid,
      email: 'visual-widgets@example.com',
    });
    await page.goto('/lessons/topic-3-1-lesson-1');
    const conflictConfigWidget = page.getByTestId('config-inspector-widget');
    await expect(conflictConfigWidget).toBeVisible({ timeout: 20_000 });
    await expect(conflictConfigWidget.getByTestId('config-finished-example-panel')).toBeVisible({
      timeout: 10_000,
    });
    const conflictTabPatch = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        res.url().includes('/api/a2ui/surfaces/') &&
        res.status() === 200,
      { timeout: 10_000 }
    );
    await conflictConfigWidget.getByTestId('config-file-tab-orchard_hooks').click();
    await expect(conflictConfigWidget.getByTestId('config-inspector-editor')).toBeVisible({
      timeout: 10_000,
    });
    await conflictTabPatch;

    const otherTabContext = await browser.newContext({
      viewport: page.viewportSize()!,
      deviceScaleFactor: 1,
      locale: 'en-US',
      timezoneId: 'UTC',
      reducedMotion: 'reduce',
      colorScheme: 'dark',
    });
    try {
      const otherTabPage = await otherTabContext.newPage();
      await freezeBrowserClock(otherTabPage, LOOK_LOCK_FIXED_NOW_ISO);
      await signInVisualLearner(otherTabPage, {
        workosUserId: conflictUid,
        email: 'visual-widgets@example.com',
      });
      await otherTabPage.goto('/lessons/topic-3-1-lesson-1');
      const otherEditor = otherTabPage.getByTestId('config-inspector-editor');
      await expect(otherEditor).toBeVisible({ timeout: 20_000 });
      const otherPatch = otherTabPage.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.status() === 200,
        { timeout: 10_000 }
      );
      await otherEditor.fill(STEP_1_FIXED_CONFIG_JSON);
      await otherPatch;
    } finally {
      await otherTabContext.close();
    }

    const conflictEditor = conflictConfigWidget.getByTestId('config-inspector-editor');
    await conflictEditor.fill(PARTIALLY_EDITED_CONFIG_JSON);
    await expect(page.getByTestId('draft-conflict-banner')).toBeVisible({ timeout: 10_000 });
    await conflictEditor.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    });
    await conflictEditor.blur();
    await captureUnclippedWidget(
      page,
      '[data-testid="step-widget-region"]',
      captureDir,
      viewportId,
      'config-conflict'
    );

    // `simulator-no-answer` (after Run event gets no answer)
    await signInVisualLearner(page, {
      workosUserId: `visual_151_sim_${viewportId}`,
      email: 'visual-widgets@example.com',
    });
    await page.goto('/lessons/topic-5-1-lesson-1');
    const noAnswerSim = page.getByTestId('simulation-lab-widget');
    await expect(noAnswerSim).toBeVisible({ timeout: 20_000 });
    const abortRpcRoute = async (route: import('@playwright/test').Route) => {
      if (route.request().method() === 'POST') {
        await route.abort('failed');
        return;
      }
      await route.continue();
    };
    await page.route('**/api/a2ui/rpc', abortRpcRoute);
    try {
      await noAnswerSim.getByTestId('sim-step-button').click();
      await expect(noAnswerSim.locator('[role="alert"]').last()).toContainText(
        'No answer from the server. Press the button again.',
        { timeout: 10_000 }
      );
      await captureUnclippedWidget(
        page,
        '[data-testid="simulation-lab-widget"]',
        captureDir,
        viewportId,
        'simulator-no-answer'
      );
    } finally {
      await page.unroute('**/api/a2ui/rpc', abortRpcRoute);
    }

    // `quick-check-no-answer` (while Quick check is checking again)
    await signInVisualLearner(page, {
      workosUserId: `visual_151_qc_${viewportId}`,
      email: 'visual-lesson@example.com',
    });
    await page.goto('/lessons/topic-2-1-lesson-1');
    const noAnswerQc = page.getByTestId('step-widget-region').getByTestId('concept-check-card');
    await expect(noAnswerQc).toBeVisible({ timeout: 20_000 });
    const abortSessionGetRoute = async (route: import('@playwright/test').Route) => {
      if (route.request().method() === 'GET') {
        await route.abort('failed');
        return;
      }
      await route.continue();
    };
    await page.route('**/api/a2ui/rpc', abortRpcRoute);
    await page.route('**/api/lesson/session*', abortSessionGetRoute);
    try {
      await noAnswerQc.locator('[data-testid^="concept-check-option-"]').first().click();
      await noAnswerQc.getByTestId('concept-check-submit').click();
      await expect(noAnswerQc.getByTestId('concept-check-checking-again')).toContainText(
        "We don't know yet if your answer arrived. Checking again.",
        { timeout: 10_000 }
      );
      await captureUnclippedWidget(
        page,
        '[data-testid="step-widget-region"] [data-testid="concept-check-card"]',
        captureDir,
        viewportId,
        'quick-check-no-answer'
      );
    } finally {
      await page.unroute('**/api/a2ui/rpc', abortRpcRoute);
      await page.unroute('**/api/lesson/session*', abortSessionGetRoute);
    }

    // =========================================================================
    // 7d. Ticket #165 new states (5): isolated learners on main sample release
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_165_mock_round_${viewportId}`,
      email: 'visual-165-mock-round@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/mocks/mock-exam-1');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    const mock165AttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Q1 (d1) right; Q2 (d2 18%), Q3 (d3 20%), Q4 (d4 20%) wrong -> greedy order: d3 -> d4 -> d2
    for (let pos = 0; pos < 4; pos += 1) {
      if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos === 0 ? 'option-A' : 'option-B').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    await configureVisualAdapters(page, {
      fixedNowIso: '2026-06-15T14:12:30.000Z',
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, '2026-06-15T14:12:30.000Z');
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${mock165AttemptId}/results$`), {
      timeout: 15_000,
    });
    await expect(page.getByTestId('mock-results-fix-summary')).toHaveText(
      'These 3 steps are behind 3 of your 3 mistakes.',
      { timeout: 15_000 }
    );

    // 1. mock-results-all-objectives
    await page.getByTestId('mock-results-toggle-all-objectives').click();
    await expect(page.getByTestId('mock-results-toggle-all-objectives')).toHaveText(
      'Hide all objectives'
    );
    await expect(page.getByTestId('mock-results-all-objectives-list')).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await captureFullPage(page, captureDir, viewportId, 'mock-results-all-objectives');

    // 2. lesson-next-fix
    await page.getByTestId('mock-results-fix-round-cta').click();
    await expect(page).toHaveURL(/\/lessons\/topic-3-1-lesson-1/, { timeout: 20_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 2 of 3', {
      timeout: 20_000,
    });
    await expect(page.getByTestId('step-title')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('config-inspector-widget')).toBeVisible({ timeout: 20_000 });
    await captureViewportPage(page, captureDir, viewportId, 'lesson-next-fix');

    // 3. course-next-fix
    await page.getByTestId('step-next-fix-button').click();
    await expect(page).toHaveURL(/\/lessons\/topic-4-1-lesson-1/, { timeout: 20_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 3 of 3', {
      timeout: 20_000,
    });
    await page.goto('/course');
    await expect(page.getByTestId('course-stop-fix-round')).toHaveText('Stop this round', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('course-home-primary-action')).toContainText('Fix 2 of 3');
    await expect(page.getByTestId('course-home-primary-action')).toContainText('Go on');
    await captureFullPage(page, captureDir, viewportId, 'course-next-fix');

    // 4. mock-results-round-done
    await page.getByTestId('primary-action-cta').click();
    await expect(page).toHaveURL(/\/lessons\/topic-4-1-lesson-1/, { timeout: 20_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Next fix: 3 of 3', {
      timeout: 20_000,
    });
    await page.getByTestId('step-next-fix-button').click();
    await expect(page).toHaveURL(/\/lessons\/topic-2-1-lesson-1/, { timeout: 20_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Back to your results', {
      timeout: 20_000,
    });
    await page.getByTestId('step-next-fix-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${mock165AttemptId}/results$`), {
      timeout: 20_000,
    });
    await expect(page.getByTestId('mock-results-fix-summary')).toHaveText('3 of 3 steps reviewed', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('mock-results-fix-round-cta')).toHaveText('Open mock exam 2');
    await captureFullPage(page, captureDir, viewportId, 'mock-results-round-done');

    // 5. test-results-round-done
    await signInVisualLearner(page, {
      workosUserId: `visual_165_test_round_${viewportId}`,
      email: 'visual-165-test-round@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
    await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-assessment-button').click();
    await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
    const tt165AttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    for (let pos = 0; pos < 5; pos += 1) {
      if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos < 2 ? 'option-A' : 'option-B').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await configureVisualAdapters(page, {
      fixedNowIso: '2026-06-15T14:04:15.000Z',
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, '2026-06-15T14:04:15.000Z');
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${tt165AttemptId}/results$`), {
      timeout: 15_000,
    });
    await expect(page.getByTestId('results-review-first-step-cta')).toBeVisible({
      timeout: 15_000,
    });
    await page.getByTestId('results-review-first-step-cta').click();
    await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1/, { timeout: 20_000 });
    await expect(page.getByTestId('step-next-fix-button')).toHaveText('Back to your results', {
      timeout: 20_000,
    });
    await page.getByTestId('step-next-fix-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${tt165AttemptId}/results$`), {
      timeout: 20_000,
    });
    await expect(page.getByTestId('attempt-results-view')).toContainText('1 of 1 step reviewed.', {
      timeout: 15_000,
    });
    await captureFullPage(page, captureDir, viewportId, 'test-results-round-done');

    // =========================================================================
    // 7e. Ticket #187 new state (1): `test-results-difference`
    // Isolated learner submitting mock-exam-2 whose Q1 (`item_ll_m2s1_01_v1`) is the
    // single question linked in `question-differences.yaml` and appears in no other picture.
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_187_diff_${viewportId}`,
      email: 'visual-187-diff@example.com',
    });
    await configureVisualAdapters(page, {
      fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    await page.goto('/mocks/mock-exam-2');
    await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('start-mock-button').click();
    await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
    const diffAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    // Miss Q1 (linked to diff_ll_01_stop_reason_values) and pass Q2-Q4 so the default
    // Missed (1) filter focuses directly on Q1 with its Summary box showing Exam guide: & Today:.
    for (let pos = 0; pos < 4; pos += 1) {
      if (pos > 0) await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(pos === 0 ? 'option-B' : 'option-A').click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
    }
    await page.getByTestId('review-submit-button').click();
    await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
    const diffSubmitIso = '2026-06-15T14:12:30.000Z';
    await configureVisualAdapters(page, {
      fixedNowIso: diffSubmitIso,
      deterministicShuffle: true,
    });
    await freezeBrowserClock(page, diffSubmitIso);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${diffAttemptId}/results$`), {
      timeout: 15_000,
    });
    const diffSummaryBlock = page.getByTestId('results-item-guide-diff-0');
    await expect(diffSummaryBlock).toBeVisible({ timeout: 15_000 });
    await expect(diffSummaryBlock).toContainText('Exam guide:');
    await expect(diffSummaryBlock).toContainText('Today:');
    await captureFullPage(page, captureDir, viewportId, 'test-results-difference');

    // =========================================================================
    // 8. Frozen widget samples (isolated release, never on Course/Topic!)
    // =========================================================================
    await signInVisualLearner(page, {
      workosUserId: `visual_frozen_rules_${viewportId}`,
      email: 'visual-frozen-rules@example.com',
    });
    const rulesFixtureDir = path.resolve(
      process.cwd(),
      LOOK_LOCK_FROZEN_SAMPLES_REL_DIR,
      'simulator-rules'
    );
    await publishRelease({
      dir: rulesFixtureDir,
      releaseId: 'rel-look-lock-frozen-simulator-rules-v1',
      namespace: LOOK_LOCK_NAMESPACE,
      databaseUrl: dbUrl,
      releaseProfile: 'fixture_slice',
      requireApprovals: false,
      actor: 'look-lock-frozen-sample',
    });
    await activateRelease({
      releaseId: 'rel-look-lock-frozen-simulator-rules-v1',
      namespace: LOOK_LOCK_NAMESPACE,
      databaseUrl: dbUrl,
      releaseProfile: 'fixture_slice',
      actor: 'look-lock-frozen-sample',
    });
    try {
      await page.goto('/lessons/topic-1-3-lesson-1');
      const rulesSim = page.getByTestId('simulation-lab-widget');
      await expect(rulesSim).toBeVisible({ timeout: 20_000 });

      await rulesSim.getByLabel('Verify the customer first').check();
      await rulesSim.getByLabel('Clean up order data').check();
      await rulesSim.getByRole('textbox', { name: 'When a refund is over $' }).fill('500');
      await rulesSim.getByLabel('Deny and escalate').check();
      await rulesSim.getByLabel('Root cause').check();
      await rulesSim.getByLabel('Recommended action').check();
      await rulesSim.getByTestId('sim-run-config-button').click();

      await expect(rulesSim.getByTestId('simulation-score-badge')).toContainText(
        '4/4 checks passed',
        { timeout: 10_000 }
      );
      await expect(rulesSim.getByTestId('simulation-verdict')).toContainText(/PASS \(4\/4\)/, {
        timeout: 10_000,
      });
      await captureUnclippedWidget(
        page,
        '[data-testid="simulation-lab-widget"]',
        captureDir,
        viewportId,
        'simulator-rules-pass'
      );

      // Change one rule after passing -> neutral "Check again" without score tag; rows stay
      await rulesSim.getByRole('textbox', { name: 'When a refund is over $' }).fill('400');
      await expect(rulesSim.getByTestId('simulation-verdict')).toHaveText('Check again', {
        timeout: 10_000,
      });
      await expect(rulesSim.getByTestId('simulation-score-badge')).toHaveCount(0);
      await captureUnclippedWidget(
        page,
        '[data-testid="simulation-lab-widget"]',
        captureDir,
        viewportId,
        'simulator-rules-changed'
      );
    } finally {
      const mainReleaseId = await resolveLookLockReleaseId();
      await activateRelease({
        releaseId: mainReleaseId,
        namespace: LOOK_LOCK_NAMESPACE,
        databaseUrl: dbUrl,
        releaseProfile: 'fixture_slice',
        actor: 'look-lock-visual-suite',
      });
    }

    await captureFrozenLabs({ page, dbUrl, captureDir, viewportId });

    await runRegisteredFrozenSamples({
      page,
      dbUrl,
      captureDir,
      viewportId,
    });

    // =========================================================================
    // Daily Recall Questions (#184): course-questions, questions, questions-answered, questions-end
    // =========================================================================
    const recallDay1Iso = '2026-06-15T14:00:00.000Z';
    const recallDay2Iso = '2026-06-16T14:00:00.000Z';
    try {
      await configureVisualAdapters(page, { reset: true, fixedNowIso: recallDay2Iso });
      await freezeBrowserClock(page, recallDay2Iso);

      const { learnerId: recallLearnerId } = await signInVisualLearner(page, {
        workosUserId: `visual_184_recall_${viewportId}`,
        email: 'recall-visual@introspect.test',
      });
      const recallOrigin = page.url().startsWith('http')
        ? new URL(page.url()).origin
        : `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3241}`;
      await page.context().addCookies([
        {
          name: 'introspect_tz',
          value: 'UTC',
          url: recallOrigin,
        },
      ]);

      const recallPool = new Pool({ connectionString: dbUrl });
      try {
        // Match course-part-way progress on Day 1 so Domain 1 stays open and Next tag stays intact.
        await recallPool.query(
          `INSERT INTO lesson_progress (
             learner_id, lesson_id, status, current_beat_index, total_beats,
             completed_beats_json, completed_at, updated_at, last_worked_at,
             last_quiz_correct_count, last_quiz_total_count, last_quiz_missed_beats_json
           )
           VALUES
             ($1, 'topic-1-1-lesson-1', 'completed', 1, 2, '[0,1]', $2, $2, $2, 1, 3, '[0,1]'),
             ($1, 'topic-3-1-lesson-1', 'completed', 1, 2, '[0,1]', $2, $2, $2, 3, 3, '[]')
           ON CONFLICT (learner_id, lesson_id) DO UPDATE
              SET status = EXCLUDED.status,
                  current_beat_index = EXCLUDED.current_beat_index,
                  total_beats = EXCLUDED.total_beats,
                  completed_beats_json = EXCLUDED.completed_beats_json,
                  completed_at = EXCLUDED.completed_at,
                  updated_at = EXCLUDED.updated_at,
                  last_worked_at = EXCLUDED.last_worked_at,
                  last_quiz_correct_count = EXCLUDED.last_quiz_correct_count,
                  last_quiz_total_count = EXCLUDED.last_quiz_total_count,
                  last_quiz_missed_beats_json = EXCLUDED.last_quiz_missed_beats_json`,
          [recallLearnerId, recallDay1Iso]
        );
        await recallPool.query(
          `INSERT INTO recall_items (
             id, learner_id, target_key, lesson_id, beat_id, preferred_quiz_asset_id,
             source_kind, stage, due_local_date, queued_at, created_at, updated_at
           )
           VALUES
             ($1, $2, 'topic-1-1-lesson-1::beat_1_route_flow::asset_ll_d1_quiz_1', 'topic-1-1-lesson-1', 'beat_1_route_flow', 'asset_ll_d1_quiz_1', 'missed', 'pending_first', '2026-06-16', '2026-06-15T14:00:00.000Z', '2026-06-15T14:00:00.000Z', '2026-06-15T14:00:00.000Z'),
             ($3, $2, 'topic-1-1-lesson-1::beat_2_stop_checks::asset_ll_d1_quiz_3', 'topic-1-1-lesson-1', 'beat_2_stop_checks', 'asset_ll_d1_quiz_3', 'missed', 'pending_first', '2026-06-16', '2026-06-15T14:01:00.000Z', '2026-06-15T14:01:00.000Z', '2026-06-15T14:01:00.000Z'),
             ($4, $2, 'topic-2-1-lesson-1::beat_1_tool_boundary::asset_ll_d2_quiz_1', 'topic-2-1-lesson-1', 'beat_1_tool_boundary', 'asset_ll_d2_quiz_1', 'missed', 'pending_first', '2026-06-16', '2026-06-15T14:02:00.000Z', '2026-06-15T14:02:00.000Z', '2026-06-15T14:02:00.000Z')`,
          [
            `ri_ll_184_1_${viewportId}`,
            recallLearnerId,
            `ri_ll_184_2_${viewportId}`,
            `ri_ll_184_3_${viewportId}`,
          ]
        );
      } finally {
        await recallPool.end();
      }

      await page.goto('/course');
      const primaryBlock = page.getByTestId('course-home-primary-action');
      await expect(primaryBlock).toBeVisible({ timeout: 15_000 });
      await expect(primaryBlock).toContainText('Worth another look');
      await expect(primaryBlock).toContainText('3 questions from earlier lessons');
      await expect(primaryBlock).toContainText('The same ideas in new cases');
      await expect(page.getByTestId('primary-action-cta')).toHaveText('Answer 3 questions');
      await expect(page.getByTestId('course-skip-recall-today')).toHaveText('Skip today');
      await captureFullPage(page, captureDir, viewportId, 'course-questions');

      await page.getByTestId('primary-action-cta').click();
      await page.waitForURL('**/questions', { timeout: 15_000 });
      await expect(page.getByTestId('questions-header-title')).toHaveText(
        'Questions from earlier lessons'
      );
      await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 1 of 3');
      await expect(page.getByTestId('quiz-back-to-course-link')).toHaveText('Back to course');
      await expect(
        page.getByTestId('workspace-tutor-pane').locator('[data-testid^="message-"]')
      ).toHaveCount(0);
      const q1Card = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
      await expect(q1Card).toBeVisible({ timeout: 20_000 });
      await captureViewportPage(page, captureDir, viewportId, 'questions');

      // Answer Q1 wrongly to capture the refresher box
      await q1Card
        .locator('[data-testid^="concept-check-option-"]')
        .filter({ hasText: 'looking up route now' })
        .click();
      await q1Card.getByTestId('concept-check-submit').click();
      await expect(page.getByTestId('quiz-missed-step-callout')).toContainText(
        'Need a quick refresher? This question is from',
        { timeout: 10_000 }
      );
      await expect(page.getByTestId('quiz-missed-step-link')).toHaveText('Open the step');
      await captureViewportPage(page, captureDir, viewportId, 'questions-answered');

      // Q2 right
      await page.getByTestId('quiz-next-button').click();
      const q2Card = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
      await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 2 of 3');
      await expect(q2Card).toBeVisible({ timeout: 15_000 });
      await q2Card
        .locator('[data-testid^="concept-check-option-"]')
        .filter({ hasText: /end_turn.*no pending tool call/i })
        .click();
      await q2Card.getByTestId('concept-check-submit').click();
      await expect(q2Card.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });

      // Q3 right
      await page.getByTestId('quiz-next-button').click();
      const q3Card = page.getByTestId('lesson-quiz-panel').getByTestId('concept-check-card');
      await expect(page.getByTestId('quiz-progress-indicator')).toContainText('Question 3 of 3');
      await expect(q3Card).toBeVisible({ timeout: 15_000 });
      await q3Card
        .locator('[data-testid^="concept-check-option-"]')
        .filter({ hasText: /clear boundary/i })
        .click();
      await q3Card.getByTestId('concept-check-submit').click();
      await expect(q3Card.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });

      await page.getByTestId('quiz-finish-button').click();
      await expect(page.getByTestId('lesson-end-screen')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('lesson-end-screen')).toContainText('Done for today');
      await expect(page.getByTestId('lesson-quiz-score')).toHaveText('You got 2 out of 3');
      await expect(page.getByTestId('lesson-end-screen')).toContainText(
        'The one you missed comes back tomorrow.'
      );
      await expect(page.getByTestId('lesson-end-next-cta')).toHaveText('Back to course');
      await expect(page.getByTestId('end-missed-step-link-0')).toHaveText('Open the step');
      await captureViewportPage(page, captureDir, viewportId, 'questions-end');
    } finally {
      await configureVisualAdapters(page, { fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO });
      await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);
    }

    // Save runtime design snapshot (resolved shared classes + layout widths for this viewport)
    await fs.mkdir(captureDir, { recursive: true });
    await fs.writeFile(
      path.join(captureDir, `runtime-design-${viewportId}.json`),
      JSON.stringify(
        {
          viewportId,
          resolvedSharedClasses,
          layoutGeometry: {
            ...pageMetrics,
            ...lessonLayout,
          },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

    // =========================================================================
    // Phase 2 (#223): Two-course Home & #account-menu switcher using frozen demo-f
    // =========================================================================
    await configureVisualAdapters(page, { reset: true, fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO });
    await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

    const phase2Pool = new Pool({ connectionString: dbUrl });
    try {
      const demoFLoaded = await seedLookLockDemoFCourse(dbUrl);

      // 1. Unauthenticated visitor on `/` with no `introspect-exam` cookie
      await page.context().clearCookies();
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Get ready for your Claude certification exam'
      );
      await expect(page.locator('#domains-heading')).toHaveText('Pick your exam');
      await expect(page.getByTestId('home-exam-link-ccar-f')).toContainText(
        'Claude Certified Architect – Foundations'
      );
      await expect(page.getByTestId('home-exam-link-demo-f')).toContainText(
        'Claude Certified Demo – Foundations'
      );
      await expect(page.getByRole('link', { name: 'Pick your exam' })).toHaveAttribute(
        'href',
        '#domains-heading'
      );
      await captureFullPage(page, captureDir, viewportId, 'landing-two-courses');

      // 2. Signed in as Phase 1's `visual_new_${viewportId}` learner account
      await signInVisualLearner(page, {
        workosUserId: `visual_new_${viewportId}`,
        email: 'visual-learner@example.com',
      });
      await phase2Pool.query(
        `UPDATE learners
            SET chosen_exam_id = NULL
          WHERE workos_user_id = $1`,
        [`visual_new_${viewportId}`]
      );
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Get ready for your Claude certification exam'
      );
      await expect(
        page.getByText("You're on Architect – Foundations. Pick another one to switch.")
      ).toBeVisible();
      await captureFullPage(page, captureDir, viewportId, 'landing-signed-in-two-courses');

      // 3. Same signed-in account on `/` with `#account-menu` open
      await page.getByRole('button', { name: 'Account menu' }).click();
      const accountMenu = page.getByTestId('account-menu');
      await expect(accountMenu).toBeVisible();
      const examGroup = accountMenu.getByRole('group', { name: 'Your exam' });
      await expect(examGroup).toBeVisible();
      await expect(
        examGroup.getByRole('button', { name: 'Architect – Foundations' })
      ).toHaveAttribute('aria-current', 'true');
      await expect(
        examGroup.getByRole('button', { name: 'Demo – Foundations' })
      ).not.toHaveAttribute('aria-current', 'true');
      await captureViewportPage(page, captureDir, viewportId, 'account-menu-two-courses');

      // 4. `course-two-courses` (#224): returning part-way learner on AF Course with 2 open Courses
      await signInVisualLearner(page, {
        workosUserId: `visual_partway_${viewportId}`,
        email: 'visual-partway@example.com',
      });
      await phase2Pool.query(
        `UPDATE learners
            SET chosen_exam_id = 'ccar-f'
          WHERE workos_user_id = $1`,
        [`visual_partway_${viewportId}`]
      );
      await page.goto('/course?exam=ccar-f');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('#exam-domains-heading')).toHaveText('Architect – Foundations');
      await expect(page.getByTestId('mock-exams-summary')).toContainText('60 questions · 120 min');
      await captureFullPage(page, captureDir, viewportId, 'course-two-courses');

      // 5. `mocks-two-courses` (#224): returning part-way learner on AF Mock Exams (0 mocks taken, accordions closed)
      await page.goto('/mocks?exam=ccar-f');
      await expect(page.getByTestId('mock-exams-index-view')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('mock-exams-index-view')).toContainText(
        'Four full-length practice exams for Architect – Foundations. Each is 60 questions in 120 minutes, without the Tutor.'
      );
      const mockIndexDetails = page.locator('details');
      for (let i = 0; i < (await mockIndexDetails.count()); i += 1) {
        await expect(mockIndexDetails.nth(i)).toHaveJSProperty('open', false);
      }
      await captureFullPage(page, captureDir, viewportId, 'mocks-two-courses');

      // 6. `about-exam-two-courses` (#224): returning part-way learner on AF About the exam (all accordions closed)
      await page.goto('/course/overview?exam=ccar-f');
      await expect(page.getByTestId('course-overview-hero')).toBeVisible({ timeout: 15_000 });
      const overviewDetails = page.locator('details');
      for (let i = 0; i < (await overviewDetails.count()); i += 1) {
        await expect(overviewDetails.nth(i)).toHaveJSProperty('open', false);
      }
      await captureFullPage(page, captureDir, viewportId, 'about-exam-two-courses');

      // 7. `course-eight-areas` (#224): fresh learner on demo-f Course (6-color 8-area bar, demof-d3 open, Topic 1 of 2)
      await signInVisualLearner(page, {
        workosUserId: `visual_new_${viewportId}`,
        email: 'visual-learner@example.com',
      });
      await page.goto('/course?exam=demo-f');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('#exam-domains-heading')).toHaveText('Demo – Foundations');
      await expect(page.getByTestId('course-home-overview-card')).toContainText(
        "What's in Demo – Foundations"
      );
      await expect(page.getByTestId('course-home-overview-card')).toContainText(
        'Full 70-question mock exams'
      );
      await expect(page.getByTestId('exam-domain-demof-d3')).toHaveJSProperty('open', true);
      await expect(page.getByTestId('exam-domain-demof-d3')).toContainText(
        'Topic 1 of 2 · 1 lesson · 1 test'
      );
      for (let d = 1; d <= 8; d += 1) {
        await expect(page.getByTestId(`exam-domain-jump-demof-d${d}`)).toBeVisible();
      }
      await captureFullPage(page, captureDir, viewportId, 'course-eight-areas');

      // 8–12. Flat Mock Exam & eight-area Topic Test results (#225)
      // Two isolated signed-in fixture learners per viewport, reset cleanly before run
      // so `visual_new` and `visual_partway` remain untouched.
      const resolveFormOptionLetters = (
        items: ReadonlyArray<{
          item_id: string;
          status?: string;
          options: ReadonlyArray<{ option_id: string }>;
          answer_key: { correct_option_id?: string | null };
        }>
      ): Array<{ rightLetter: string; firstWrongLetter: string }> => {
        const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
        return items
          .filter((item) => item.status === undefined || item.status === 'active')
          .map((item) => {
            const correctId = item.answer_key.correct_option_id;
            const rightIndex = item.options.findIndex((opt) => opt.option_id === correctId);
            const firstWrongIndex = item.options.findIndex((opt) => opt.option_id !== correctId);
            if (rightIndex < 0 || firstWrongIndex < 0) {
              throw new Error(
                `Could not resolve right/first-wrong option letters for fixture item ${item.item_id}`
              );
            }
            return {
              rightLetter: letters[rightIndex],
              firstWrongLetter: letters[firstWrongIndex],
            };
          });
      };

      const demoFMockForm = demoFLoaded.mockExams.find((form) => form.form_id === 'demof-mock-1');
      const demoFTopicTestForm = demoFLoaded.topicTests.find(
        (form) => form.form_id === 'demof-tt-1'
      );
      if (!demoFMockForm?.items?.length || !demoFTopicTestForm?.items?.length) {
        throw new Error('Missing demof-mock-1 or demof-tt-1 items in content/fixtures/demo-f');
      }
      const demoFMockLetters = resolveFormOptionLetters(demoFMockForm.items);
      const demoFTopicTestLetters = resolveFormOptionLetters(demoFTopicTestForm.items);

      const flatMockWorkosId = `visual_flat_mock_${viewportId}`;
      const eightAreaTestWorkosId = `visual_eight_area_test_${viewportId}`;
      await phase2Pool.query(
        `DELETE FROM learners
          WHERE workos_user_id = ANY($1::text[])`,
        [[flatMockWorkosId, eightAreaTestWorkosId]]
      );

      const phase2SubmitIso = new Date(
        Date.parse(LOOK_LOCK_FIXED_NOW_ISO) + 90_000
      ).toISOString();

      // 8. `mock-start-flat` (#225): fresh flat Mock Learner on /mocks/demof-mock-1, readiness note closed
      await signInVisualLearner(page, {
        workosUserId: flatMockWorkosId,
        email: 'visual-flat-mock@example.com',
      });
      await phase2Pool.query(
        `UPDATE learners
            SET chosen_exam_id = 'demo-f'
          WHERE workos_user_id = $1`,
        [flatMockWorkosId]
      );
      await configureVisualAdapters(page, {
        fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
        deterministicShuffle: true,
      });
      await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

      await page.goto('/mocks/demof-mock-1');
      await expect(page.getByTestId('mock-briefing-view')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
      const flatBriefingDetails = page.locator('details');
      for (let i = 0; i < (await flatBriefingDetails.count()); i += 1) {
        await expect(flatBriefingDetails.nth(i)).toHaveJSProperty('open', false);
      }
      await captureFullPage(page, captureDir, viewportId, 'mock-start-flat');

      // 9. `mock-question-flat` (#225): Q1 right, Q2 first wrong, Q3-8 blank, Q3 flagged, filter All
      await page.getByTestId('start-mock-button').click();
      await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });
      const flatMockAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

      // Q1 right (authored position 0)
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/attempts/${flatMockAttemptId}/responses/0`) &&
            res.status() === 200,
          { timeout: 10_000 }
        ),
        page.getByTestId(`option-${demoFMockLetters[0].rightLetter}`).click(),
      ]);
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

      // Q2 first wrong (authored position 1)
      await page.getByTestId('nav-item-1').click();
      await expect(page.getByTestId('question-counter')).toHaveText('Question 2 of 8');
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/attempts/${flatMockAttemptId}/responses/1`) &&
            res.status() === 200,
          { timeout: 10_000 }
        ),
        page.getByTestId(`option-${demoFMockLetters[1].firstWrongLetter}`).click(),
      ]);
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

      // Q3 blank & flagged (authored position 2), navigator filter All
      await page.getByTestId('nav-item-2').click();
      await expect(page.getByTestId('question-counter')).toHaveText('Question 3 of 8');
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/attempts/${flatMockAttemptId}/responses/2`) &&
            res.status() === 200,
          { timeout: 10_000 }
        ),
        page.getByTestId('flag-toggle-button').click(),
      ]);
      await expect(page.getByTestId('flag-toggle-button')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
      await expect(page.getByTestId('nav-filter-all')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('mock-scenario-pane')).toHaveCount(0);
      await expect(page.getByTestId('mock-mobile-tabs')).toHaveCount(0);
      await captureViewportPage(page, captureDir, viewportId, 'mock-question-flat');

      // 10. `mock-review-flat` (#225): Review view showing all 8 numbered buttons without Scenarios
      await page.getByTestId('review-submit-button').click();
      await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
      for (let pos = 0; pos < 8; pos += 1) {
        await expect(page.getByTestId(`review-jump-${pos}`)).toBeVisible();
      }
      await captureFullPage(page, captureDir, viewportId, 'mock-review-flat');

      // 11. `mock-results-flat` (#225): submit exactly 90s later; Fix Round toggle closed,
      // "Breakdown by exam skill" open, question filters and all other collapsibles at defaults
      await configureVisualAdapters(page, {
        fixedNowIso: phase2SubmitIso,
        deterministicShuffle: true,
      });
      await freezeBrowserClock(page, phase2SubmitIso);
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${flatMockAttemptId}/results$`), {
        timeout: 15_000,
      });
      await expect(page.getByTestId('mock-exam-results-view')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('results-scenario-filter')).toHaveCount(0);
      const fixRoundToggle = page.getByTestId('mock-results-toggle-all-objectives');
      if ((await fixRoundToggle.count()) > 0) {
        await expect(fixRoundToggle).toHaveAttribute('aria-expanded', 'false');
      }
      const skillBreakdownDetails = page.getByTestId('results-breakdown').locator('details').first();
      await skillBreakdownDetails.locator('summary').first().click();
      await expect(skillBreakdownDetails).toHaveJSProperty('open', true);
      await expect(page.getByTestId('results-filter-missed')).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await page.evaluate(async () => {
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        window.scrollTo(0, 0);
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      });
      await captureFullPage(page, captureDir, viewportId, 'mock-results-flat');

      // 12. `test-results-eight-areas` (#225): fresh Topic Test Learner, demof-tt-1,
      // Q1-2 right, Q3-4 first wrong, submitted 90s later -> 50% result, Missed selected
      await signInVisualLearner(page, {
        workosUserId: eightAreaTestWorkosId,
        email: 'visual-eight-area-test@example.com',
      });
      await phase2Pool.query(
        `UPDATE learners
            SET chosen_exam_id = 'demo-f'
          WHERE workos_user_id = $1`,
        [eightAreaTestWorkosId]
      );
      await configureVisualAdapters(page, {
        fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
        deterministicShuffle: true,
      });
      await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

      await page.goto('/topics/demof-topic-alpha/tests/demof-tt-1');
      await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('start-assessment-button').click();
      await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
      const eightAreaAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

      for (let pos = 0; pos < 4; pos += 1) {
        if (pos > 0) {
          await page.getByTestId(`nav-item-${pos}`).click();
        }
        const chosenLetter =
          pos < 2
            ? demoFTopicTestLetters[pos].rightLetter
            : demoFTopicTestLetters[pos].firstWrongLetter;
        await Promise.all([
          page.waitForResponse(
            (res) =>
              res.url().includes(`/api/attempts/${eightAreaAttemptId}/responses/${pos}`) &&
              res.status() === 200,
            { timeout: 10_000 }
          ),
          page.getByTestId(`option-${chosenLetter}`).click(),
        ]);
        await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
      }

      await page.getByTestId('review-submit-button').click();
      await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
      await configureVisualAdapters(page, {
        fixedNowIso: phase2SubmitIso,
        deterministicShuffle: true,
      });
      await freezeBrowserClock(page, phase2SubmitIso);
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${eightAreaAttemptId}/results$`), {
        timeout: 15_000,
      });
      await expect(page.getByTestId('attempt-results-view')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('results-accuracy-pct')).toHaveText('50%');
      await expect(page.getByTestId('results-filter-missed')).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await captureFullPage(page, captureDir, viewportId, 'test-results-eight-areas');

      // 13–14. Multiple-response Topic Test question & results (#226):
      // Fresh isolated fixture Learner on demof-tt-multi, leaving all prior Phase 2 learners untouched.
      const demoFMultiTopicTestForm = demoFLoaded.topicTests.find(
        (form) => form.form_id === 'demof-tt-multi'
      );
      const multiActiveItem = demoFMultiTopicTestForm?.items?.find(
        (item) => item.status === undefined || item.status === 'active'
      );
      if (!multiActiveItem) {
        throw new Error('Missing active item in demof-tt-multi fixture (content/fixtures/demo-f)');
      }
      const multiOptionLetters = ['A', 'B', 'C', 'D'] as const;
      const multiCorrectIds = new Set(
        multiActiveItem.answer_key.correct_option_ids &&
          multiActiveItem.answer_key.correct_option_ids.length > 0
          ? multiActiveItem.answer_key.correct_option_ids
          : multiActiveItem.answer_key.correct_option_id
            ? [multiActiveItem.answer_key.correct_option_id]
            : []
      );
      const multiRightIndices: number[] = [];
      const multiWrongIndices: number[] = [];
      multiActiveItem.options.forEach((opt, idx) => {
        if (multiCorrectIds.has(opt.option_id)) {
          multiRightIndices.push(idx);
        } else {
          multiWrongIndices.push(idx);
        }
      });
      if (multiRightIndices.length < 2 || multiWrongIndices.length < 1) {
        throw new Error(
          `Expected at least 2 right options and 1 wrong option in ${multiActiveItem.item_id}`
        );
      }
      const multiFirstRightLetter = multiOptionLetters[multiRightIndices[0]];
      const multiMissedRightLetter = multiOptionLetters[multiRightIndices[1]];
      const multiFirstWrongLetter = multiOptionLetters[multiWrongIndices[0]];
      const multiPickedLettersSorted = [multiFirstRightLetter, multiFirstWrongLetter].sort();
      const multiCorrectLettersSorted = multiRightIndices
        .map((idx) => multiOptionLetters[idx])
        .sort();

      const multiTestWorkosId = `visual_multi_test_${viewportId}`;
      await phase2Pool.query(
        `DELETE FROM learners
          WHERE workos_user_id = $1`,
        [multiTestWorkosId]
      );

      await signInVisualLearner(page, {
        workosUserId: multiTestWorkosId,
        email: 'visual-multi-test@example.com',
      });
      await phase2Pool.query(
        `UPDATE learners
            SET chosen_exam_id = 'demo-f'
          WHERE workos_user_id = $1`,
        [multiTestWorkosId]
      );
      await configureVisualAdapters(page, {
        fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO,
        deterministicShuffle: true,
      });
      await freezeBrowserClock(page, LOOK_LOCK_FIXED_NOW_ISO);

      await page.goto('/topics/demof-topic-beta/tests/demof-tt-multi');
      await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('start-assessment-button').click();
      await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
      const multiTestAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

      // 13. `test-question-multi` (#226): check 1 right option -> Choose 2 answers., 1 of 2 selected,
      // 1 checked box, 3 unchecked boxes, 0/1 answered in navigator
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/attempts/${multiTestAttemptId}/responses/0`) &&
            res.status() === 200,
          { timeout: 10_000 }
        ),
        page.getByTestId(`option-${multiFirstRightLetter}`).click(),
      ]);
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
      await expect(page.getByTestId('multi-response-instruction')).toHaveText('Choose 2 answers.');
      await expect(page.getByTestId('multi-response-selection-count')).toHaveText(
        '1 of 2 selected'
      );
      await expect(
        page.getByTestId('active-question-panel').locator('input[type="checkbox"]:checked')
      ).toHaveCount(1);
      await expect(
        page.getByTestId('active-question-panel').locator('input[type="checkbox"]:not(:checked)')
      ).toHaveCount(3);
      await expect(page.getByTestId('question-navigator')).toContainText('0/1 answered');
      await captureViewportPage(page, captureDir, viewportId, 'test-question-multi');

      // 14. `test-results-multi` (#226): check 1 wrong option too (1 right + 1 wrong + 1 missed right),
      // advance clock +90s, submit, and capture multi-letter results with check and cross marks
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/attempts/${multiTestAttemptId}/responses/0`) &&
            res.status() === 200,
          { timeout: 10_000 }
        ),
        page.getByTestId(`option-${multiFirstWrongLetter}`).click(),
      ]);
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
      await expect(page.getByTestId('multi-response-selection-count')).toHaveText(
        '2 of 2 selected'
      );
      await expect(page.getByTestId('question-navigator')).toContainText('1/1 answered');

      await page.getByTestId('review-submit-button').click();
      await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
      await configureVisualAdapters(page, {
        fixedNowIso: phase2SubmitIso,
        deterministicShuffle: true,
      });
      await freezeBrowserClock(page, phase2SubmitIso);
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${multiTestAttemptId}/results$`), {
        timeout: 15_000,
      });
      await expect(page.getByTestId('attempt-results-view')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('results-accuracy-pct')).toHaveText('0%');
      await expect(page.getByTestId('results-item-pick-summary-0')).toHaveText(
        `Your answers: ${multiPickedLettersSorted[0]} and ${multiPickedLettersSorted[1]} · Correct answers: ${multiCorrectLettersSorted[0]} and ${multiCorrectLettersSorted[1]}`
      );
      await expect(page.getByTestId(`results-option-0-${multiFirstRightLetter}`)).toHaveAttribute(
        'data-is-selected',
        'true'
      );
      await expect(page.getByTestId(`results-option-0-${multiFirstRightLetter}`)).toHaveAttribute(
        'data-is-correct',
        'true'
      );
      await expect(page.getByTestId(`results-option-0-${multiFirstWrongLetter}`)).toHaveAttribute(
        'data-is-selected',
        'true'
      );
      await expect(page.getByTestId(`results-option-0-${multiFirstWrongLetter}`)).toHaveAttribute(
        'data-is-correct',
        'false'
      );
      await expect(page.getByTestId(`results-option-0-${multiMissedRightLetter}`)).toHaveAttribute(
        'data-is-selected',
        'false'
      );
      await expect(page.getByTestId(`results-option-0-${multiMissedRightLetter}`)).toHaveAttribute(
        'data-is-correct',
        'true'
      );
      await page.evaluate(async () => {
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        window.scrollTo(0, 0);
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      });
      await captureFullPage(page, captureDir, viewportId, 'test-results-multi');
    } finally {
      await phase2Pool.query(`DELETE FROM active_release WHERE singleton_id = 90`).catch(() => {});
      await phase2Pool.end();
    }

    // Verify every canonical screenshot in LOOK_LOCK_SCREENSHOT_NAMES exists for this viewport
    for (const name of LOOK_LOCK_SCREENSHOT_NAMES) {
      const pngPath = path.join(captureDir, viewportId, `${name}.png`);
      const stat = await fs.stat(pngPath);
      expect(stat.size, `Missing or empty screenshot ${viewportId}/${name}.png`).toBeGreaterThan(0);
    }
  });
});
