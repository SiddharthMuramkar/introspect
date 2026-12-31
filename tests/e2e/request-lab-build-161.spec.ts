import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { readLessonAssetIds } from '../helpers/lesson-assets';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_161_RELEASE_PREFIX = 'rel-e2e-161-build-v1';
const E2E_161_NAMESPACE = 'ns-e2e-161-build-v1';

const CLOSING_SENTENCE =
  'Every tool request gets a result, even a failed or canceled one, and all results go together in the next message, before any new text.';

const STEP_3_SOURCE_CHUNKS = [
  {
    id: 'agent-sdk/agent-loop#overview#000',
    chunkText:
      'An agentic loop sends messages and tool schemas to Claude until stop_reason is end_turn.',
    headingPath: 'Agent SDK > The Agent Loop',
    sectionKey: 'agent-sdk/agent-loop#overview',
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
    docVersion: '2026-12-23',
  },
  {
    id: 'platform/handling-stop-reasons#values#000',
    chunkText:
      'Check stop_reason programmatically: tool_use runs tools, end_turn finishes, and max_tokens indicates truncation.',
    headingPath: 'Messages API > Handling Stop Reasons',
    sectionKey: 'platform/handling-stop-reasons#values',
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values',
    docVersion: '2026-12-23',
  },
  {
    id: 'platform/handle-tool-calls#tool-results#000',
    chunkText:
      'Return one tool_result block matching each tool_use_id in the next user message, before any new text.',
    headingPath: 'Messages API > Handle Tool Calls and Errors',
    sectionKey: 'platform/handle-tool-calls#tool-results',
    docSlug: 'platform/handle-tool-calls',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    citationUrl:
      'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#tool-results',
    docVersion: '2026-12-23',
  },
  {
    id: 'agent-sdk/overview#architecture#000',
    chunkText: 'The Claude Agent SDK provides a built-in loop around Claude and local tools.',
    headingPath: 'Agent SDK > Overview',
    sectionKey: 'agent-sdk/overview#architecture',
    docSlug: 'agent-sdk/overview',
    docTitle: 'Claude Agent SDK — Overview',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/overview#architecture',
    docVersion: '2026-12-23',
  },
  {
    id: 'anthropic-research/building-effective-agents#loop#000',
    chunkText:
      'Effective agents maintain clean tool-result feedback loops and clear stopping conditions.',
    headingPath: 'Anthropic Research > Building Effective Agents',
    sectionKey: 'anthropic-research/building-effective-agents#loop',
    docSlug: 'anthropic-research/building-effective-agents',
    docTitle: 'Anthropic Research — Building Effective Agents',
    citationUrl: 'https://www.anthropic.com/engineering/building-effective-agents',
    docVersion: '2026-12-23',
  },
];

async function createLesson111Fixture(): Promise<{
  dir: string;
  manifestHash: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-161-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  const syllabusPath = path.join(dir, 'syllabus.yaml');
  const syllabus = parseYaml(await fs.readFile(syllabusPath, 'utf8')) as {
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
  };
  syllabus.task_statements.unshift({
    task_statement_id: '1.1',
    domain_id: 'd1',
    title: 'Design and implement agentic loops for autonomous task execution',
    description: 'Model-driven tool loops branching on stop_reason.',
    exam_guide_version: '1.2',
    is_v1_2_addition: false,
    display_order: 1,
  });
  syllabus.topics.unshift({
    topic_id: 'topic-1-1',
    domain_id: 'd1',
    title: 'Topic 1.1: Agentic Loop Architecture',
    learner_title: 'How agent loops work',
    summary: 'How Claude asks for tools and decides when to stop.',
    task_statement_ids: ['1.1'],
    display_order: 1,
  });
  await fs.writeFile(syllabusPath, stringifyYaml(syllabus), 'utf8');

  // Subset fixture omits topic-1-1-lesson-2 (which owns the agentic_loop simulator).
  const lesson111Raw = parseYaml(
    await fs.readFile(
      path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-1.yaml'),
      'utf8'
    )
  ) as Record<string, unknown>;
  if (Array.isArray(lesson111Raw.teaching_beats)) {
    for (const beat of lesson111Raw.teaching_beats as Array<Record<string, unknown>>) {
      delete beat.another_way_simulators;
    }
  }
  await fs.writeFile(
    path.join(dir, 'lessons/topic-1-1-lesson-1.yaml'),
    stringifyYaml(lesson111Raw),
    'utf8'
  );
  const assetIds = readLessonAssetIds('domain-1/topic-1-1-lesson-1.yaml');
  for (const assetId of assetIds) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1', `${assetId}.yaml`),
      path.join(dir, 'assets', `${assetId}.yaml`)
    );
  }

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    lessons: string[];
    widget_assets: string[];
  };
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml');
  manifest.widget_assets.unshift(...assetIds.map((id) => `assets/${id}.yaml`));
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const lesson111 = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1')!;
  const hash111 = computeLessonBundleSha256(
    lesson111.lesson as unknown as Record<string, unknown>,
    lesson111.assets.map((a) => a.asset)
  );

  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };
  approvals.approvals.push({
    target_type: 'lesson',
    target_id: 'topic-1-1-lesson-1',
    content_sha256: hash111,
    approved_by: 'e2e-161@introspect.test',
    approved_at: '2026-12-28T00:00:00Z',
    adjudications: [],
  });
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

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

async function configureTutorAdapter(page: Page): Promise<void> {
  const status = await page.evaluate(
    async ({ namespace, chunks }) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          chunks,
          replies: [
            {
              matchUserText: 'Explain this error from the API.',
              delayMs: 20,
              content:
                'The API expects a matching `tool_result` block right after Claude asked for `call_101` [3].',
              finishReason: 'stop',
            },
            {
              matchUserText: 'Explain this reply from Claude.',
              delayMs: 20,
              content:
                'Claude replied using only the canceled result because the new user text was not sent [3].',
              finishReason: 'stop',
            },
          ],
        }),
      });
      return res.status;
    },
    { namespace: E2E_161_NAMESPACE, chunks: STEP_3_SOURCE_CHUNKS }
  );
  expect(status).toBe(200);
}

async function openStep3(page: Page): Promise<Locator> {
  await page.goto('/lessons/topic-1-1-lesson-1?step=3');
  await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4', { timeout: 20_000 });
  const widget = page.getByTestId('request-lab-widget');
  await expect(widget).toBeVisible({ timeout: 20_000 });
  return widget;
}

async function pressSend(widget: Locator): Promise<void> {
  const button = widget.getByTestId('lab-act-button');
  await expect(button).toBeEnabled({ timeout: 10_000 });
  const reply = widget
    .page()
    .waitForResponse((res) => new URL(res.url()).pathname === '/api/a2ui/rpc' && res.ok(), {
      timeout: 15_000,
    });
  await button.click();
  await reply;
  await expect(widget).not.toHaveAttribute('data-lab-busy', 'true', { timeout: 10_000 });
  // Let the 500 ms same-action cooldown (#145) expire while the draft overlay is empty.
  await widget.page().waitForTimeout(550);
}

async function pressReset(widget: Locator): Promise<void> {
  const button = widget.getByTestId('lab-reset-button');
  await expect(button).toBeEnabled({ timeout: 10_000 });
  const reply = widget
    .page()
    .waitForResponse((res) => new URL(res.url()).pathname === '/api/a2ui/rpc' && res.ok(), {
      timeout: 15_000,
    });
  await button.click();
  await reply;
  await expect(widget).not.toHaveAttribute('data-lab-busy', 'true', { timeout: 10_000 });
}

async function selectedPartIds(widget: Locator): Promise<string[]> {
  return widget
    .getByTestId('lab-program-sends')
    .locator('[data-testid^="lab-part-"]')
    .evaluateAll((els) =>
      els
        .map((el) => el.getAttribute('data-testid') ?? '')
        .filter(
          (id) =>
            !id.startsWith('lab-part-message-') &&
            id !== 'lab-part-next-message' &&
            id !== 'lab-part-next-message-open' &&
            id !== 'lab-part-next-message-close'
        )
        .map((id) => id.replace(/^lab-part-/, ''))
    );
}

async function assertCardsAndResultVisibleTogether(
  page: Page,
  widget: Locator,
  resultTestId: 'lab-feedback' | 'lab-claude-replies'
): Promise<void> {
  const pane = page.getByTestId('lesson-teaching-pane');
  const cards = widget.locator('fieldset');
  const result = widget.getByTestId(resultTestId);
  await expect(cards).toBeVisible();
  await expect(result).toBeVisible();
  await expect
    .poll(
      async () => {
        const [paneBox, cardsBox, resultBox] = await Promise.all([
          pane.boundingBox(),
          cards.boundingBox(),
          result.boundingBox(),
        ]);
        if (!paneBox || !cardsBox || !resultBox) return false;
        const paneTop = paneBox.y - 2;
        const paneBottom = paneBox.y + paneBox.height + 2;
        return (
          cardsBox.y >= paneTop &&
          cardsBox.y + cardsBox.height <= paneBottom &&
          resultBox.y >= paneTop &&
          resultBox.y + resultBox.height <= paneBottom
        );
      },
      { timeout: 5_000 }
    )
    .toBe(true);
}

function extractTutorPrompt(postData: Record<string, unknown> | null): string {
  const messages = Array.isArray(postData?.messages)
    ? (postData.messages as Array<Record<string, unknown>>)
    : [];
  const msg = messages[0];
  if (!msg) return '';
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.parts)) {
    return (msg.parts as Array<{ text?: string }>).map((p) => p.text ?? '').join('');
  }
  return '';
}

test.describe('Ticket #161 — Request Lab "build" form (Lesson 1.1.1 Step 3)', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createLesson111Fixture();
    fixtureCleanup = fixture.cleanup;
    const releaseId = `${E2E_161_RELEASE_PREFIX}-${fixture.manifestHash.slice(0, 10)}`;
    await publishRelease({
      dir: fixture.dir,
      releaseId,
      namespace: E2E_161_NAMESPACE,
      actor: 'e2e-161',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId,
      namespace: E2E_161_NAMESPACE,
      actor: 'e2e-161',
      databaseUrl: TEST_DB_URL,
    });
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query('DELETE FROM guest_ip_creations');
    } finally {
      await pool.end();
    }
  });

  test.afterAll(async () => {
    if (fixtureCleanup) {
      await fixtureCleanup();
    }
  });

  test('S1: opening state as guest and signed-in learner shows 3 options, disabled Send, enabled Reset, 3 sources, no brand name, and no giveaways', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await page.goto('/');
    await configureTutorAdapter(page);

    const assertOpeningState = async (widget: Locator) => {
      await expect(widget.getByTestId('lab-goal')).toHaveText("Move the traveler's trip to Sunday.");

      const sends = widget.getByTestId('lab-program-sends');
      await expect(sends).toBeVisible();
      await expect(sends).toContainText('Saturday');
      await expect(sends).toContainText('call_101');
      await expect(sends).toContainText('"content": []');

      const fieldset = widget.locator('fieldset');
      await expect(fieldset.locator('legend')).toHaveText('What goes into the next message?');
      for (const id of ['result_101', 'result_100', 'new_text']) {
        const option = widget.getByTestId(`lab-option-${id}`);
        await expect(option).toBeVisible();
        await expect(option.locator('input[type="checkbox"]')).not.toBeChecked();
      }

      await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
      await expect(widget.getByTestId('lab-act-button')).toHaveText('Send to Claude');
      await expect(widget.getByTestId('lab-reset-button')).toBeVisible();
      await expect(widget.getByTestId('lab-reset-button')).toBeEnabled();
      await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);
      await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
      await expect(widget.getByTestId('lab-ask-button')).toHaveCount(0);

      // No message-count small line, no internal lab brand names anywhere on page
      await expect(widget).not.toContainText(/\b\d+\s+messages?\b/i);
      const bodyText = (await page.locator('body').textContent()) ?? '';
      expect(bodyText).not.toMatch(/Request\s+Lab|What-?if\s+Lab/i);

      // Step 3's 3 official sources appear directly below the widget
      const sources = page.getByTestId('lesson-sources');
      await expect(sources).toBeVisible();
      const sourceLinks = sources.getByTestId('lesson-source-link');
      await expect(sourceLinks).toHaveCount(3);
      const slugs = await sourceLinks.evaluateAll((els) =>
        els.map((el) => el.getAttribute('data-doc-slug'))
      );
      expect(slugs).toEqual([
        'agent-sdk/agent-loop',
        'platform/handling-stop-reasons',
        'platform/handle-tool-calls',
      ]);

      // Pre-Send Step 3 copy contains no giveaways
      const stepCopy = [
        (await page.getByTestId('step-explanation').textContent()) ?? '',
        (await page.getByTestId('step-try-it').textContent()) ?? '',
      ].join('\n');
      expect(stepCopy).not.toMatch(/\beven\s+a\s+(?:failed\s+or\s+)?canceled\b/i);
      expect(stepCopy).not.toMatch(
        /\b(?:tool_result|results?)\b[^.?!]{0,40}\b(?:before|ahead\s+of)\b[^.?!]{0,40}\btext\b/i
      );
    };

    // Guest opening state
    const guestWidget = await openStep3(page);
    await expect(page.getByTestId('guest-lesson-header')).toBeVisible();
    await assertOpeningState(guestWidget);

    // Signed-in opening state (fresh authenticated session)
    await page.context().clearCookies();
    await authenticateLearner(page, `wos_161_s1_${testInfo.project.name}_${Date.now()}`);
    await configureTutorAdapter(page);
    const signedInWidget = await openStep3(page);
    await assertOpeningState(signedInWidget);
  });

  test('S2: full mouse journey across Error A, Error B positions, partial reply, Round 2 recovery, both winning orders, and Reset', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_161_s2_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep3(page);

    // 1. Wrong order: [new_text, result_101]
    await widget.getByTestId('lab-option-new_text').click();
    await widget.getByTestId('lab-option-result_101').click();
    expect(await selectedPartIds(widget)).toEqual(['new_text', 'result_101']);

    const partNewText = widget.getByTestId('lab-part-new_text');
    const part101 = widget.getByTestId('lab-part-result_101');
    await expect(partNewText.getByTestId('lab-move-up')).toBeDisabled();
    await expect(partNewText.getByTestId('lab-move-down')).toBeEnabled();
    await expect(part101.getByTestId('lab-move-up')).toBeEnabled();
    await expect(part101.getByTestId('lab-move-down')).toBeDisabled();

    // 2. Send -> Error A naming call_101
    await pressSend(widget);
    const feedback = widget.getByTestId('lab-feedback');
    await expect(feedback).toHaveAttribute('data-tone', 'wrong');
    await expect(feedback).toContainText('The API refuses');
    await expect(feedback).toContainText(
      'tool_use ids were found without tool_result blocks immediately after: call_101'
    );
    await expect(feedback.locator('code.prose-code')).toContainText(['tool_use', 'tool_result']);
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();

    if (!isMobile) {
      await assertCardsAndResultVisibleTogether(page, widget, 'lab-feedback');
    }

    // 3. Dynamic {position:result_100}: index 2 then moved Up to index 1
    await widget.getByTestId('lab-option-result_100').click();
    expect(await selectedPartIds(widget)).toEqual(['new_text', 'result_101', 'result_100']);
    await pressSend(widget);
    await expect(feedback).toContainText('messages.2.content.2:');
    await expect(feedback).toContainText('unexpected tool_use_id');
    await expect(feedback).toContainText('call_100');

    await widget.getByTestId('lab-part-result_100').getByTestId('lab-move-up').click();
    expect(await selectedPartIds(widget)).toEqual(['new_text', 'result_100', 'result_101']);
    await pressSend(widget);
    await expect(feedback).toContainText('messages.2.content.1:');
    await expect(feedback).toContainText('call_100');

    // 4. Uncheck result_100 and new_text -> [result_101] alone gives partial reply without Sunday
    await widget.getByTestId('lab-option-result_100').click();
    await widget.getByTestId('lab-option-new_text').click();
    expect(await selectedPartIds(widget)).toEqual(['result_101']);
    await pressSend(widget);

    const replies = widget.getByTestId('lab-claude-replies');
    await expect(replies).toBeVisible();
    await expect(replies).toContainText('Example reply');
    const replyCodeText = (await replies.locator('code').allTextContents()).join(' ');
    expect(replyCodeText).not.toMatch(/sunday/i);
    await expect(widget).toContainText(/sunday/i);
    await expect(widget.getByTestId('lab-ask-button')).toBeVisible();

    // 5. Fix without Reset: tick new_text -> [result_101, new_text] advances to Round 2
    await widget.getByTestId('lab-option-new_text').click();
    expect(await selectedPartIds(widget)).toEqual(['result_101', 'new_text']);
    await pressSend(widget);

    const sends = widget.getByTestId('lab-program-sends');
    await expect(sends).toContainText('call_102');
    await expect(sends).toContainText('call_103');
    await expect(sends).toContainText('"content": []');
    await expect(widget.getByTestId('lab-option-result_102')).toBeVisible();
    await expect(widget.getByTestId('lab-option-result_103')).toBeVisible();
    await expect(
      widget.getByTestId('lab-option-result_102').locator('input[type="checkbox"]')
    ).not.toBeChecked();
    await expect(
      widget.getByTestId('lab-option-result_103').locator('input[type="checkbox"]')
    ).not.toBeChecked();
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();

    // 6. Round 2 single-piece error: [result_102] alone names missing call_103
    await widget.getByTestId('lab-option-result_102').click();
    await pressSend(widget);
    await expect(feedback).toContainText('The API refuses');
    await expect(feedback).toContainText('call_103');

    // 7. Round 2 completion without Reset: add result_103 -> [result_102, result_103] finishes
    await widget.getByTestId('lab-option-result_103').click();
    expect(await selectedPartIds(widget)).toEqual(['result_102', 'result_103']);
    await pressSend(widget);
    await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
    await expect(widget).toContainText(CLOSING_SENTENCE);

    // Controls disabled when finished; Reset stays enabled
    await expect(
      widget.getByTestId('lab-option-result_102').locator('input[type="checkbox"]')
    ).toBeDisabled();
    await expect(
      widget.getByTestId('lab-option-result_103').locator('input[type="checkbox"]')
    ).toBeDisabled();
    await expect(widget.getByTestId('lab-part-result_102').getByTestId('lab-move-down')).toBeDisabled();
    await expect(widget.getByTestId('lab-part-result_103').getByTestId('lab-move-up')).toBeDisabled();
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(widget.getByTestId('lab-reset-button')).toBeEnabled();

    // 8. Reset -> Round 1 -> replay Round 2 in reversed order [result_103, result_102]
    await pressReset(widget);
    await expect(widget.getByTestId('lab-option-result_101')).toBeVisible();
    await expect(widget.getByTestId('lab-claude-replies')).toHaveCount(0);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();

    await widget.getByTestId('lab-option-result_101').click();
    await widget.getByTestId('lab-option-new_text').click();
    await pressSend(widget);

    await widget.getByTestId('lab-option-result_103').click();
    await widget.getByTestId('lab-option-result_102').click();
    expect(await selectedPartIds(widget)).toEqual(['result_103', 'result_102']);
    await pressSend(widget);
    await expect(widget).toContainText(CLOSING_SENTENCE);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
  });

  test('S3: "Ask about this" sends exact error and reply prompts to Tutor and preserves button focus', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_161_s3_${testInfo.project.name}_${Date.now()}`);
    await configureTutorAdapter(page);
    const widget = await openStep3(page);

    const tutorPrompts: string[] = [];
    const recordTutorReq = (req: { method: () => string; url: () => string; postDataJSON: () => unknown }) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/tutor') {
        const body = req.postDataJSON() as Record<string, unknown> | null;
        tutorPrompts.push(extractTutorPrompt(body));
      }
    };
    page.on('request', recordTutorReq);

    try {
      // 1. Trigger API error -> click "Ask about this"
      await widget.getByTestId('lab-option-new_text').click();
      await pressSend(widget);
      await expect(widget.getByTestId('lab-feedback')).toBeVisible();

      const askBtn = widget.getByTestId('lab-ask-button');
      await expect(askBtn).toBeVisible();
      const firstReply = page.waitForResponse(
        (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/tutor',
        { timeout: 15_000 }
      );
      await askBtn.click();
      await firstReply;
      expect(tutorPrompts[0]).toBe('Explain this error from the API.');

      if (isMobile) {
        await expect(page.getByTestId('tutor-sheet')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('message-assistant').last()).toContainText('call_101', {
          timeout: 15_000,
        });
        await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
        await page.getByTestId('tutor-sheet-close').click();
        await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
      } else {
        await expect(askBtn).toBeFocused();
        await expect(page.getByTestId('message-assistant').last()).toContainText('call_101', {
          timeout: 15_000,
        });
        await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
        await expect(askBtn).toBeFocused();
      }

      // 2. Trigger Claude reply ([result_101]) -> click "Ask about this"
      await widget.getByTestId('lab-option-new_text').click();
      await widget.getByTestId('lab-option-result_101').click();
      await pressSend(widget);
      await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();

      const secondReply = page.waitForResponse(
        (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/tutor',
        { timeout: 15_000 }
      );
      await askBtn.click();
      await secondReply;
      expect(tutorPrompts[1]).toBe('Explain this reply from Claude.');

      if (isMobile) {
        await expect(page.getByTestId('tutor-sheet')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('message-assistant').last()).toContainText(
          'canceled result',
          { timeout: 15_000 }
        );
        await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
        await page.getByTestId('tutor-sheet-close').click();
      } else {
        await expect(askBtn).toBeFocused();
        await expect(page.getByTestId('message-assistant').last()).toContainText(
          'canceled result',
          { timeout: 15_000 }
        );
        await expect(page.getByTestId('tutor-stop-button')).toHaveCount(0, { timeout: 10_000 });
        await expect(askBtn).toBeFocused();
      }
    } finally {
      page.off('request', recordTutorReq);
    }
  });

  test('S4: keyboard-only add/remove/reorder, live announcements, MoveButtons boundary focus, and afterAction focus targets', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_161_s4_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep3(page);
    const live = widget.getByTestId('lab-announcement');

    // Add new_text and result_101 via Space
    const cbNewText = widget.getByTestId('lab-option-new_text').locator('input[type="checkbox"]');
    const cb101 = widget.getByTestId('lab-option-result_101').locator('input[type="checkbox"]');

    await cbNewText.focus();
    await page.keyboard.press('Space');
    await expect(cbNewText).toBeChecked();
    await expect(live).toContainText("Added The traveler's text: Make it Sunday instead in position 1 of 1.");

    await cb101.focus();
    await page.keyboard.press('Space');
    await expect(cb101).toBeChecked();
    await expect(live).toContainText('Added Result for call_101, marked as an error in position 2 of 2.');

    // Move result_101 Up to top (index 0) via Enter -> focus shifts to lab-move-down (never BODY)
    const part101 = widget.getByTestId('lab-part-result_101');
    const moveUp101 = part101.getByTestId('lab-move-up');
    const moveDown101 = part101.getByTestId('lab-move-down');

    await moveUp101.focus();
    await page.keyboard.press('Enter');
    expect(await selectedPartIds(widget)).toEqual(['result_101', 'new_text']);
    await expect(live).toContainText('Moved Result for call_101, marked as an error up to position 1 of 2.');
    await expect(moveUp101).toBeDisabled();
    await expect(moveDown101).toBeFocused();

    // Move result_101 Down to bottom (index 1) via Enter -> focus shifts to lab-move-up (never BODY)
    await page.keyboard.press('Enter');
    expect(await selectedPartIds(widget)).toEqual(['new_text', 'result_101']);
    await expect(live).toContainText('Moved Result for call_101, marked as an error down to position 2 of 2.');
    await expect(moveDown101).toBeDisabled();
    await expect(moveUp101).toBeFocused();

    // Remove new_text via Space -> announced; re-add via Space so order is [result_101, new_text]
    await cbNewText.focus();
    await page.keyboard.press('Space');
    await expect(cbNewText).not.toBeChecked();
    await expect(live).toContainText("Removed The traveler's text: Make it Sunday instead. 1 piece left.");

    await page.keyboard.press('Space');
    expect(await selectedPartIds(widget)).toEqual(['result_101', 'new_text']);

    // Send via Enter -> advances to Round 2, announces reply, focuses first Round 2 checkbox
    const actBtn = widget.getByTestId('lab-act-button');
    await actBtn.focus();
    const r1Reply = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/a2ui/rpc' && res.ok(),
      { timeout: 15_000 }
    );
    await page.keyboard.press('Enter');
    await r1Reply;
    await expect(widget.getByTestId('lab-option-result_102')).toBeVisible({ timeout: 10_000 });
    await expect(live).toContainText('Claude replied and started the next round.');
    await expect(
      widget.getByTestId('lab-option-result_102').locator('input[type="checkbox"]')
    ).toBeFocused({ timeout: 5_000 });

    // Select both Round 2 checkboxes via Space and Send via Enter -> focuses Reset button
    const cb102 = widget.getByTestId('lab-option-result_102').locator('input[type="checkbox"]');
    await page.keyboard.press('Space');
    await expect(cb102).toBeChecked();
    const cb103 = widget.getByTestId('lab-option-result_103').locator('input[type="checkbox"]');
    await cb103.focus();
    await page.keyboard.press('Space');
    await expect(cb103).toBeChecked();

    await page.waitForTimeout(550);
    await actBtn.focus();
    const r2Reply = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/a2ui/rpc' && res.ok(),
      { timeout: 15_000 }
    );
    await page.keyboard.press('Enter');
    await r2Reply;
    await expect(live).toContainText(CLOSING_SENTENCE, { timeout: 10_000 });
    const resetBtn = widget.getByTestId('lab-reset-button');
    await expect(resetBtn).toBeFocused({ timeout: 5_000 });

    // Press Enter on Reset -> announces reset and focuses first Round 1 checkbox
    const resetReply = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/a2ui/rpc' && res.ok(),
      { timeout: 15_000 }
    );
    await page.keyboard.press('Enter');
    await resetReply;
    await expect(live).toContainText('Reset to the start.', { timeout: 10_000 });
    await expect(
      widget.getByTestId('lab-option-new_text').locator('input[type="checkbox"]')
    ).toBeFocused({ timeout: 5_000 });
  });

  test('S5: reload preserves pieces, order, draft edits, and results across Round 1 and Round 2', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await authenticateLearner(page, `wos_161_s5_${testInfo.project.name}_${Date.now()}`);
    let widget = await openStep3(page);

    // 1. After Round 1 error
    await widget.getByTestId('lab-option-new_text').click();
    await widget.getByTestId('lab-option-result_101').click();
    await pressSend(widget);
    await expect(widget.getByTestId('lab-feedback')).toContainText('call_101');

    await page.reload();
    widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    expect(await selectedPartIds(widget)).toEqual(['new_text', 'result_101']);
    await expect(widget.getByTestId('lab-feedback')).toContainText('The API refuses');
    await expect(widget.getByTestId('lab-feedback')).toContainText('call_101');

    // 2. After Round 1 draft edit once PATCH 200 completes
    const draftPatch = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        res.url().includes('/api/a2ui/surfaces/') &&
        res.status() === 200,
      { timeout: 10_000 }
    );
    await widget.getByTestId('lab-option-new_text').click();
    await draftPatch;

    await page.reload();
    widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    expect(await selectedPartIds(widget)).toEqual(['result_101']);
    await expect(
      widget.getByTestId('lab-option-result_101').locator('input[type="checkbox"]')
    ).toBeChecked();
    await expect(
      widget.getByTestId('lab-option-new_text').locator('input[type="checkbox"]')
    ).not.toBeChecked();

    // 3. After Round 2 error
    await widget.getByTestId('lab-option-new_text').click();
    await pressSend(widget);
    await expect(widget.getByTestId('lab-option-result_103')).toBeVisible({ timeout: 10_000 });
    await widget.getByTestId('lab-option-result_103').click();
    await pressSend(widget);
    await expect(widget.getByTestId('lab-feedback')).toContainText('call_102');

    await page.reload();
    widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget.getByTestId('lab-option-result_103')).toBeVisible();
    expect(await selectedPartIds(widget)).toEqual(['result_103']);
    await expect(widget.getByTestId('lab-feedback')).toContainText('call_102');

    // 4. After Round 2 finished
    await widget.getByTestId('lab-option-result_102').click();
    expect(await selectedPartIds(widget)).toEqual(['result_103', 'result_102']);
    await pressSend(widget);
    await expect(widget).toContainText(CLOSING_SENTENCE);

    await page.reload();
    widget = page.getByTestId('request-lab-widget');
    await expect(widget).toBeVisible({ timeout: 20_000 });
    expect(await selectedPartIds(widget)).toEqual(['result_103', 'result_102']);
    await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
    await expect(widget).toContainText(CLOSING_SENTENCE);
    await expect(widget.getByTestId('lab-act-button')).toBeDisabled();
    await expect(
      widget.getByTestId('lab-option-result_102').locator('input[type="checkbox"]')
    ).toBeDisabled();
    await expect(
      widget.getByTestId('lab-option-result_103').locator('input[type="checkbox"]')
    ).toBeDisabled();
  });

  test('S6: two tabs — 409 conflict shows message, syncs to Round 2, and preserves keyboard focus inside widget', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_161_s6_${testInfo.project.name}_${Date.now()}`);
    const widgetA = await openStep3(page);

    const pageB = await context.newPage();
    try {
      const widgetB = await openStep3(pageB);

      // Tab B advances server from Round 1 to Round 2 (actionCount 0 -> 1)
      await widgetB.getByTestId('lab-option-result_101').click();
      await widgetB.getByTestId('lab-option-new_text').click();
      await pressSend(widgetB);
      await expect(widgetB.getByTestId('lab-option-result_102')).toBeVisible({ timeout: 10_000 });

      // Tab A (stale at Round 1, actionCount = 0) picks new_text and immediately sends via Enter
      await widgetA.getByTestId('lab-option-new_text').click();
      const actBtnA = widgetA.getByTestId('lab-act-button');
      await actBtnA.focus();
      const conflictRes = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/api/a2ui/rpc' && res.status() === 409,
        { timeout: 15_000 }
      );
      await page.keyboard.press('Enter');
      await conflictRes;

      // Tab A shows the conflict notice, syncs to Round 2, and moves focus onto an enabled lab control
      await expect(widgetA.getByTestId('lab-error')).toContainText(
        'You changed this in another tab. This is the newest version.',
        { timeout: 10_000 }
      );
      await expect(widgetA.getByTestId('lab-option-result_102')).toBeVisible({ timeout: 10_000 });
      await expect(widgetA.getByTestId('lab-option-result_103')).toBeVisible({ timeout: 10_000 });

      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const active = document.activeElement as HTMLElement | null;
              const root = document.querySelector('[data-testid="request-lab-widget"]');
              return Boolean(
                active &&
                  active.tagName !== 'BODY' &&
                  root?.contains(active) &&
                  !active.matches(':disabled')
              );
            }),
          { timeout: 5_000 }
        )
        .toBe(true);
    } finally {
      await pageB.close();
    }
  });

  test('S7: lost request and lost reply recover without reload or duplicate RPC (#151)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_161_s7_${testInfo.project.name}_${Date.now()}`);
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
      // 1. Lost request: first POST aborted before reaching server
      const draftSave1 = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.ok(),
        { timeout: 10_000 }
      );
      await widget.getByTestId('lab-option-new_text').click();
      await draftSave1;
      await widget.getByTestId('lab-act-button').click();

      const labError = widget.getByTestId('lab-error');
      await expect(labError).toContainText('No answer from the server. Press the button again.', {
        timeout: 10_000,
      });
      await expect(labError).not.toContainText('Details');
      await expect(labError).not.toContainText(/Failed to fetch|Load failed|NetworkError/i);
      await expect(
        widget.getByTestId('lab-option-new_text').locator('input[type="checkbox"]')
      ).toBeChecked();
      await expect(widget.getByTestId('lab-feedback')).toHaveCount(0);

      // Retry succeeds and shows Error A naming call_101
      await page.waitForTimeout(550);
      await pressSend(widget);
      await expect(widget.getByTestId('lab-feedback')).toContainText('call_101');

      // 2. Lost reply: server commits Round 2, client response drops
      const draftSave2 = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          res.url().includes('/api/a2ui/surfaces/') &&
          res.ok(),
        { timeout: 10_000 }
      );
      await widget.getByTestId('lab-option-new_text').click();
      await widget.getByTestId('lab-option-result_101').click();
      await widget.getByTestId('lab-option-new_text').click();
      expect(await selectedPartIds(widget)).toEqual(['result_101', 'new_text']);
      await draftSave2;

      await page.waitForTimeout(550);
      const countBeforeLostReply = rpcCount;
      rpcMode = 'drop_reply';
      await widget.getByTestId('lab-act-button').click();

      await expect(labError).toContainText('No answer from the server. Press the button again.', {
        timeout: 10_000,
      });
      expect(rpcCount).toBe(countBeforeLostReply + 1);

      // Press Send again -> refreshes surface first and reveals Round 2 with ZERO duplicate POST
      await page.waitForTimeout(550);
      await widget.getByTestId('lab-act-button').click();
      await expect(widget.getByTestId('lab-option-result_102')).toBeVisible({ timeout: 10_000 });
      await expect(widget.getByTestId('lab-option-result_103')).toBeVisible({ timeout: 10_000 });
      expect(rpcCount).toBe(countBeforeLostReply + 1);
    } finally {
      await page.unroute('**/api/a2ui/rpc', rpcHandler);
    }
  });

  test('S8: double-click within 500 ms sends only one RPC request (#145)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await authenticateLearner(page, `wos_161_s8_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep3(page);

    let rpcCount = 0;
    const countRpc = (req: { method: () => string; url: () => string }) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/a2ui/rpc') {
        rpcCount += 1;
      }
    };
    page.on('request', countRpc);

    try {
      await widget.getByTestId('lab-option-new_text').click();
      const actBtn = widget.getByTestId('lab-act-button');
      await expect(actBtn).toBeEnabled();

      await actBtn.dblclick();
      await expect(widget.getByTestId('lab-feedback')).toContainText('call_101', {
        timeout: 10_000,
      });
      await page.waitForTimeout(200);
      expect(rpcCount).toBe(1);

      // Wait >500ms, switch to [result_101, new_text], click twice 100 ms apart -> only 1 more POST
      await page.waitForTimeout(600);
      await widget.getByTestId('lab-option-new_text').click();
      await widget.getByTestId('lab-option-result_101').click();
      await widget.getByTestId('lab-option-new_text').click();
      await expect(actBtn).toBeEnabled();

      await actBtn.scrollIntoViewIfNeeded();
      const box = await actBtn.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.waitForTimeout(100);
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

      await expect(widget.getByTestId('lab-option-result_102')).toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(200);
      expect(rpcCount).toBe(2);
    } finally {
      page.off('request', countRpc);
    }
  });

  test('S9: height stays <= 1,140 px across all states, cards and result are visible together at both laptop sizes, and zero horizontal overflow on desktop & mobile', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name.includes('mobile');
    await authenticateLearner(page, `wos_161_s9_${testInfo.project.name}_${Date.now()}`);
    const widget = await openStep3(page);

    const assertNoHorizontalOverflow = async (label: string) => {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(overflow, `horizontal overflow in ${label}`).toBeLessThanOrEqual(1);
    };

    if (isMobile) {
      await assertNoHorizontalOverflow('mobile open');
      await widget.getByTestId('lab-option-new_text').click();
      await pressSend(widget);
      await assertNoHorizontalOverflow('mobile round 1 error');

      await widget.getByTestId('lab-option-new_text').click();
      await widget.getByTestId('lab-option-result_101').click();
      await widget.getByTestId('lab-option-new_text').click();
      await pressSend(widget);
      await assertNoHorizontalOverflow('mobile round 2 open');

      await widget.getByTestId('lab-option-result_102').click();
      await widget.getByTestId('lab-option-result_103').click();
      await pressSend(widget);
      await expect(widget).toContainText(CLOSING_SENTENCE);
      await assertNoHorizontalOverflow('mobile finished');
      return;
    }

    const assertHeightWithinCap = async (label: string) => {
      const box = await widget.boundingBox();
      expect(box, `boundingBox in ${label}`).not.toBeNull();
      expect(Math.ceil(box!.height), `widget height in ${label}`).toBeLessThanOrEqual(1140);
      await assertNoHorizontalOverflow(label);
    };

    for (const viewport of [
      { width: 1512, height: 850 },
      { width: 1728, height: 990 },
    ]) {
      const vpTag = `${viewport.width}x${viewport.height}`;
      await page.setViewportSize(viewport);
      await pressReset(widget);

      // 1. Round 1 open (0 pieces)
      await assertHeightWithinCap(`${vpTag} round 1 open`);

      // 2. Round 1 with all 3 pieces ticked
      await widget.getByTestId('lab-option-result_101').click();
      await widget.getByTestId('lab-option-result_100').click();
      await widget.getByTestId('lab-option-new_text').click();
      await assertHeightWithinCap(`${vpTag} round 1 3 pieces`);

      // 3. Round 1 after Error B (call_100)
      await pressSend(widget);
      await expect(widget.getByTestId('lab-feedback')).toContainText('call_100');
      await assertHeightWithinCap(`${vpTag} round 1 Error B`);
      await assertCardsAndResultVisibleTogether(page, widget, 'lab-feedback');

      // 4. Round 1 after Error A ([new_text, result_101])
      await widget.getByTestId('lab-option-result_100').click();
      await widget.getByTestId('lab-part-new_text').getByTestId('lab-move-up').click();
      await pressSend(widget);
      await expect(widget.getByTestId('lab-feedback')).toContainText('call_101');
      await assertHeightWithinCap(`${vpTag} round 1 Error A`);
      await assertCardsAndResultVisibleTogether(page, widget, 'lab-feedback');

      // 5. Round 1 after partial reply ([result_101])
      await widget.getByTestId('lab-option-new_text').click();
      await pressSend(widget);
      await expect(widget.getByTestId('lab-claude-replies')).toBeVisible();
      await assertHeightWithinCap(`${vpTag} round 1 partial reply`);
      await assertCardsAndResultVisibleTogether(page, widget, 'lab-claude-replies');

      // 6. Round 2 open (after [result_101, new_text])
      await widget.getByTestId('lab-option-new_text').click();
      await pressSend(widget);
      await expect(widget.getByTestId('lab-option-result_102')).toBeVisible();
      await assertHeightWithinCap(`${vpTag} round 2 open`);
      await assertCardsAndResultVisibleTogether(page, widget, 'lab-claude-replies');

      // 7. Round 2 error ([result_102])
      await widget.getByTestId('lab-option-result_102').click();
      await pressSend(widget);
      await expect(widget.getByTestId('lab-feedback')).toContainText('call_103');
      await assertHeightWithinCap(`${vpTag} round 2 error`);
      await assertCardsAndResultVisibleTogether(page, widget, 'lab-feedback');

      // 8. Round 2 finished ([result_102, result_103])
      await widget.getByTestId('lab-option-result_103').click();
      await pressSend(widget);
      await expect(widget).toContainText(CLOSING_SENTENCE);
      await assertHeightWithinCap(`${vpTag} round 2 finished`);
      await assertCardsAndResultVisibleTogether(page, widget, 'lab-claude-replies');
    }
  });
});
