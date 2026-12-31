import path from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import { Pool } from 'pg';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { textContrast } from './helpers/text-contrast';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t34-debrief-v1';
const E2E_NAMESPACE = 'ns-e2e-t34-debrief-v1';

async function loadCorrectOptionByItemId(releaseId: string): Promise<Map<string, string>> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    const res = await pool.query<{ item_id: string; correct_option_id: string }>(
      `SELECT item_id, correct_option_id FROM item_keys WHERE content_release_id = $1`,
      [releaseId]
    );
    return new Map(res.rows.map((r) => [r.item_id, r.correct_option_id]));
  } finally {
    await pool.end();
  }
}

async function assertCleanChromeAndNoOverflow(page: Page): Promise<void> {
  const viewportWidth = page.viewportSize()?.width ?? 1280;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(viewportWidth + 1);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('aside')).toHaveCount(0);
  await expect(page.locator('select')).toHaveCount(0);
}

test.describe('Ticket #34 — Full Milestone 2 Vertical Slice: Course Home -> Topic -> Lesson + Widget -> Topic Test -> $0 Results -> Resumable Debrief & Ungraded Drill -> Mastery (Desktop & 390px Mobile)', () => {
  test.beforeAll(async () => {
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t34',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t34',
      databaseUrl: TEST_DB_URL,
    });
  });

  test('redirects signed-out visitors from /attempts/[attemptId]/debrief to /sign-in with internal returnTo', async ({
    request,
  }) => {
    const res = await request.get('/attempts/att_sample_123/debrief?focusItem=2', {
      maxRedirects: 0,
    });
    expect([302, 303, 307]).toContain(res.status());
    const location = res.headers()['location'] ?? '';
    expect(location).toContain('/sign-in?returnTo=');
    expect(decodeURIComponent(location)).toContain('/attempts/att_sample_123/debrief?focusItem=2');
  });

  test('completes full Milestone 2 vertical slice with server-built DebriefSummary, Ask Tutor in Debrief jump, grounded Tutor Debrief turn + ungraded ConceptCheck Drill RPC, Lesson link preservation, Debrief resume, and unchanged Mastery', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name === 'mobile-390';
    const learnerKey = `wos_e2e_t34_${testInfo.project.name}_${Date.now()}`;
    const correctOptionByItemId = await loadCorrectOptionByItemId(E2E_RELEASE_ID);

    // 1. Authenticate test learner & register deterministic Pinecone + LithosAI adapters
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

    const adapterRes = await page.evaluate(async (namespace) => {
      const res = await fetch('/api/tutor/test-adapter', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reset: true,
          namespace,
          chunks: [
            {
              id: 'agent-sdk/hooks#add-context-and-block-a-tool#000',
              chunkText:
                'PreToolUse hooks return permissionDecision: "deny" inside hookSpecificOutput to deterministically block disallowed refunds before execution.',
              headingPath: 'Claude Agent SDK Hooks > Add Context and Block a Tool',
              sectionKey: 'agent-sdk/hooks#add-context-and-block-a-tool',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Claude Agent SDK — Hooks',
              citationUrl:
                'https://code.claude.com/docs/en/agent-sdk/hooks#add-context-and-block-a-tool',
              docVersion: '2026-12-23',
            },
            {
              id: 'agent-sdk/hooks#outputs#000',
              chunkText:
                'PreToolUse hooks enforce policy ceilings deterministically without relying on prompt instructions.',
              headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
              sectionKey: 'agent-sdk/hooks#outputs',
              docSlug: 'agent-sdk/hooks',
              docTitle: 'Claude Agent SDK — Hooks',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              docVersion: '2026-12-23',
            },
          ],
          replies: [
            // Lesson turn: typed diagram request triggers show_another_way -> opens ArchitectureDiagram
            {
              matchUserText: 'Open the hook lifecycle architecture diagram',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_lesson_saw_1',
                      name: 'show_another_way',
                      args: {
                        preferredWidgetKind: 'architecture_diagram',
                        learnerGoal: 'Open the hook lifecycle architecture diagram widget.',
                      },
                    },
                  ],
                },
                {
                  toolCalls: [
                    {
                      id: 'call_lesson_arch_1',
                      name: 'open_architecture_diagram',
                      args: {
                        surfaceId: 'stage_e2e_lesson_arch',
                        title: 'Hook Enforcement Architecture',
                        layout: 'dag_lr',
                        nodes: [
                          { id: 'agent', label: 'Support Agent', role: 'agent' },
                          { id: 'hook', label: 'PreToolUse Hook', role: 'hook' },
                          { id: 'refund', label: 'process_refund', role: 'tool' },
                        ],
                        edges: [
                          { from: 'agent', to: 'hook', label: 'check cap', kind: 'data' },
                          { from: 'hook', to: 'refund', label: 'deny > $500', kind: 'deny' },
                        ],
                      },
                    },
                  ],
                },
                {
                  content:
                    'Opened the PreToolUse enforcement diagram on the Stage [1].',
                },
              ],
            },
            // Debrief turn: explains Question 3 using pinned rationale & emits ungraded ConceptCheck Drill!
            {
              matchUserText: 'Question 3',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_debrief_drill_1',
                      name: 'open_concept_check',
                      args: {
                        checkId: 'drill_e2e_pretooluse_1',
                        checkKind: 'single_choice',
                        prompt:
                          'Remedial Drill: Which hook deterministically blocks a disallowed tool call before it executes?',
                        examDomain: 'Domain 1: Agentic Architecture & Orchestration',
                        taskStatement: '1.5',
                        options: [
                          { id: 'A', label: 'PreToolUse returning permissionDecision: "deny"' },
                          { id: 'B', label: 'PostToolUse logging an error afterward' },
                          { id: 'C', label: 'Repeating the rule in the system prompt' },
                          { id: 'D', label: 'Adding a markdown comment in CLAUDE.md' },
                        ],
                        answerKey: 'A',
                        rationale:
                          'PreToolUse intercepts the tool call before execution and deterministically denies disallowed actions.',
                        citationIndices: [1],
                      },
                    },
                  ],
                },
                {
                  content:
                    'On Question 3, compare what each setup does before the refund goes out to enforce policy ceilings and block disallowed refunds [1]. Try this ungraded remedial drill below (excluded from Mastery).',
                },
              ],
            },
          ],
        }),
      });
      return { status: res.status };
    }, E2E_NAMESPACE);
    expect(adapterRes.status).toBe(200);

    // 2. Course Home -> Topic 1.3 -> Lesson 1.3.3 + Interactive Stage Widget
    await page.goto('/course');
    await assertCleanChromeAndNoOverflow(page);
    await page.goto('/topics/topic-1-3');
    await assertCleanChromeAndNoOverflow(page);
    await page.getByTestId('topic-lesson-link-topic-1-3-lesson-3').click();
    await expect(page).toHaveURL(/\/lessons\/topic-1-3-lesson-3$/);

    if (isMobile) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await page
      .locator('#lesson-tutor-composer')
      .fill('Open the hook lifecycle architecture diagram widget.');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Opened the PreToolUse enforcement diagram',
      { timeout: 15_000 }
    );
    if (isMobile) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }
    await expect(page.getByTestId('lesson-surface-stage_e2e_lesson_arch')).toBeVisible();

    // 3. Topic 1.3 -> Unassisted Topic Test (2 right, 2 wrong w/ Q3 flagged, 2 blank -> 33.3% Needs Review)
    await page.goto('/topics/topic-1-3/tests/tt-1-3-end');
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/);
    const attemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

    const attemptPayload = await page.evaluate(async (id) => {
      const r = await fetch(`/api/attempts/${id}`, { cache: 'no-store' });
      return (await r.json()) as {
        items: Array<{
          itemPosition: number;
          itemId: string;
          options: Array<{ displayLetter: 'A' | 'B' | 'C' | 'D'; optionId: string }>;
        }>;
      };
    }, attemptId);
    expect(attemptPayload.items).toHaveLength(6);

    for (let pos = 0; pos < 4; pos += 1) {
      const item = attemptPayload.items[pos];
      const correctOptId = correctOptionByItemId.get(item.itemId)!;
      const targetOpt =
        pos < 2
          ? item.options.find((o) => o.optionId === correctOptId)!
          : item.options.find((o) => o.optionId !== correctOptId)!;

      await page.getByTestId(`nav-item-${pos}`).click();
      await page.getByTestId(`option-${targetOpt.displayLetter}`).click();
      if (pos === 2) {
        await page.getByTestId('flag-toggle-button').click();
      }
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    }

    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();

    // 4. Deterministic $0 Results -> verify opt-in Debrief CTA & click per-item "Ask Tutor in Debrief" on Q3 (pos 2)
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/results$`), {
      timeout: 15_000,
    });
    await assertCleanChromeAndNoOverflow(page);
    await expect(page.locator('.btn-primary')).toHaveCount(1);
    await expect(page.getByTestId('results-open-debrief-cta')).toContainText(
      'Go over your mistakes'
    );

    await page.getByTestId('ask-tutor-debrief-2').click();

    // 5. Land on /attempts/[attemptId]/debrief?focusItem=2
    await expect(page).toHaveURL(
      new RegExp(`/attempts/${attemptId}/debrief\\?focusItem=2$`),
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('debrief-workspace')).toBeVisible();
    await expect(page.getByTestId('debrief-workspace')).toHaveAttribute(
      'data-session-id',
      /^dsess_/,
      { timeout: 15_000 }
    );
    await assertCleanChromeAndNoOverflow(page);

    const initialDebriefSessionId = await page
      .getByTestId('debrief-workspace')
      .getAttribute('data-session-id');
    expect(initialDebriefSessionId).toMatch(/^dsess_/);

    // Focused Question 3 card & pre-filled composer are ready!
    await expect(page.getByTestId('debrief-focused-item-card')).toBeVisible();
    await expect(page.getByTestId('debrief-focused-item-card')).toContainText('Question 3');
    await expect(page.locator('#debrief-tutor-composer')).toHaveValue(/Question 3/);

    // Verify server-built DebriefSummary anchored in Stage!
    if (isMobile) {
      await expect(page.getByTestId('mobile-pane-switcher')).toBeVisible();
      await page.getByTestId('mobile-tab-stage').click();
    }
    const summaryWidget = page.getByTestId('debrief-summary-widget');
    await expect(summaryWidget).toBeVisible();
    if (isMobile) {
      await expect(page.getByTestId('debrief-summary-title')).toBeVisible();
      await expect(page.getByTestId('debrief-ungraded-drills-note')).toBeVisible();
    } else {
      const title = await page.getByRole('heading', { level: 1 }).innerText();
      await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(1);
      await expect(summaryWidget.getByRole('heading', { name: 'Summary', exact: true })).toBeVisible();
      await expect(page.getByTestId('debrief-ungraded-drills-note')).toBeHidden();
    }
    const backToResults = page.getByTestId('debrief-summary-results-link');
    await expect(backToResults).toHaveText('Back to results');
    const backTarget = (await backToResults.boundingBox())!;
    expect(backTarget.width).toBeGreaterThanOrEqual(isMobile ? 44 : 40);
    expect(backTarget.height).toBeGreaterThanOrEqual(isMobile ? 44 : 40);
    // Verify DebriefSummary fits 700px column & 390px viewport with zero horizontal scroll
    const summaryOverflow = await summaryWidget.evaluate((el) => {
      const prevMax = (el as HTMLElement).style.maxWidth;
      if (window.innerWidth >= 1024) {
        (el as HTMLElement).style.maxWidth = '700px';
      }
      const diff = el.scrollWidth - el.clientWidth;
      (el as HTMLElement).style.maxWidth = prevMax;
      return diff;
    });
    expect(summaryOverflow).toBeLessThanOrEqual(1);
    await expect(page.getByTestId('debrief-summary-server-built')).toContainText(
      'Go over your mistakes'
    );
    await expect(page.getByTestId('debrief-ungraded-drills-note')).toContainText(
      'Extra practice — does not change your progress'
    );
    await expect(page.getByTestId('debrief-summary-accuracy')).toHaveText('33.3%');
    await expect(page.getByTestId('debrief-summary-correct-count')).toHaveText('2 / 6 correct');
    await expect(page.getByTestId('debrief-chip-item-2')).toBeVisible();
    await expect(
      page.getByTestId('debrief-recommended-lesson-topic-1-3-lesson-3')
    ).toBeVisible();

    // On phones the off-screen Tutor pane cannot be reached; arrow keys switch panes
    const tutorPane = page.getByTestId('workspace-tutor-pane');
    if (isMobile) {
      await expect(tutorPane).toHaveAttribute('inert', '');
      await expect(page.locator('#debrief-tutor-composer')).toBeHidden();
      await page.getByTestId('mobile-tab-stage').press('ArrowLeft');
      await expect(page.getByTestId('mobile-tab-tutor')).toBeFocused();
      await expect(page.getByTestId('workspace-stage-pane')).toHaveAttribute('inert', '');
    }
    await expect(tutorPane).not.toHaveAttribute('inert', '');

    const focusedQuestion = page.getByTestId('debrief-focused-item-card');
    const collapse = focusedQuestion.getByRole('button', { name: 'Collapse focused question' });
    if (isMobile) {
      for (const button of [collapse, focusedQuestion.getByRole('button', { name: 'Clear focused question' })]) {
        const bounds = await button.boundingBox();
        expect(bounds!.height).toBeGreaterThanOrEqual(44);
        expect(bounds!.width).toBeGreaterThanOrEqual(44);
      }
    }
    const details = focusedQuestion.getByRole('region', { name: 'Focused Question 3' });
    await expect(details).toBeVisible();
    const hasMoreQuestionText = await details.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    const scrollCue = focusedQuestion.getByText('Scroll for more');
    if (hasMoreQuestionText) await expect(scrollCue).toBeVisible();
    await details.focus();
    await details.press('End');
    await expect(scrollCue).toBeHidden();
    await expect(collapse).toBeInViewport();
    await collapse.press('Enter');
    const expand = focusedQuestion.getByRole('button', { name: 'Expand focused question' });
    await expect(expand).toHaveAttribute('aria-expanded', 'false');
    await expect(details).toBeHidden();
    await expand.press('Enter');
    await expect(collapse).toHaveAttribute('aria-expanded', 'true');

    // A lost connection, truncated stream, or early stop keeps the question with "Try again" (#146)
    const composer = page.locator('#debrief-tutor-composer');
    const focusedPrompt = await composer.inputValue();
    const failures = [
      (route: Route) => route.abort('connectionreset'),
      (route: Route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: 'data: {"type":"text-delta","id":"t","delta":"Half a rep"}\n\n',
        }),
      (route: Route) => route.fulfill({ status: 204 }),
      (route: Route) =>
        route.fulfill({ status: 409, json: { error: 'Stopped.', code: 'TURN_FENCED' } }),
    ];
    for (const [index, fail] of failures.entries()) {
      await page.route('**/api/tutor', fail, { times: 1 });
      if (index === 0) {
        await page.getByTestId('tutor-send-button').click();
      } else {
        await page.getByTestId('tutor-try-again-button').click();
      }
      await expect(
        page.getByText(
          index < 3 ? 'The connection was interrupted.' : 'Stopped before the reply began.'
        )
      ).toBeVisible();
      await expect(page.getByTestId('tutor-try-again-button')).toBeVisible();
      await expect(page.getByTestId('message-user')).toHaveCount(1);
      await expect(page.getByTestId('message-user')).toContainText(focusedPrompt);
      if (index === 1) {
        await expect(page.getByTestId('message-assistant')).toContainText('Half a rep');
      }
    }

    // Retry the focused Question 3 turn -> replaces cut-off state with one question and one full reply
    await page.getByTestId('tutor-try-again-button').click();

    await expect(page.getByTestId('message-assistant')).toContainText(
      'compare what each setup does before the refund goes out',
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('message-user')).toHaveCount(1);

    // Verify clickable [1] official citation popover
    const citPill = page
      .getByTestId('message-assistant')
      .locator('button.citation-pill[data-citation-index="1"]');
    const verifiedPill = page.getByTestId('debrief-citations-bar').getByRole('button', { name: /^Source 1:/ });
    for (const pill of [citPill, verifiedPill]) {
      await expect(pill).toBeVisible();
      const target = (await pill.boundingBox())!;
      const minimum = isMobile ? 44 : 24;
      expect(target.width).toBeGreaterThanOrEqual(minimum);
      expect(target.height).toBeGreaterThanOrEqual(minimum);
      expect(await textContrast(pill)).toBeGreaterThanOrEqual(4.5);
    }

    const sourceCard = page.locator('#source-card');
    await citPill.click();
    await expect(sourceCard).toBeVisible();
    await expect(sourceCard).toContainText('Claude Agent SDK — Hooks');
    await page.keyboard.press('Escape');
    await expect(sourceCard).toBeHidden();

    await verifiedPill.focus();
    await expect(verifiedPill).toHaveCSS('outline-style', 'solid');
    await verifiedPill.press('Enter');
    await expect(sourceCard).toBeVisible();
    await expect(sourceCard.getByRole('link', { name: 'Read official docs' })).toHaveAttribute(
      'href', /^https:\/\/code\.claude\.com\//
    );
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
    });
    await expect(sourceCard).toHaveCSS('backdrop-filter', 'none');
    await expect(sourceCard).toHaveCSS('background-color', /^rgb\(/);
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    await cdp.detach();
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await expect(sourceCard).toHaveCSS('backdrop-filter', 'none');
    await expect(sourceCard).toHaveCSS('box-shadow', 'none');
    await page.keyboard.press('Escape');
    await expect(sourceCard).toBeHidden();
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
    await verifiedPill.click();
    await expect(sourceCard).toBeVisible();
    await page.mouse.click(2, 70);
    await expect(sourceCard).toBeHidden();

    // 6. Complete the ungraded inline ConceptCheck remedial Drill via $0 RPC!
    const ccCard = page.getByTestId('concept-check-card');
    await expect(ccCard).toBeVisible();
    await expect(page.getByTestId('concept-check-ungraded-badge')).toContainText(
      "Doesn't count towards your score"
    );
    // Secret rationale must NOT be present before submit
    await expect(ccCard).not.toContainText('intercepts the tool call before execution');

    await page.getByTestId('concept-check-option-A').click();
    const rpcRequest = page.waitForRequest('**/api/a2ui/rpc');
    await page.getByTestId('concept-check-submit').click();
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Correct.', {
      timeout: 10_000,
    });
    expect((await rpcRequest).postDataJSON()).toMatchObject({
      expectedContentReleaseId: E2E_RELEASE_ID,
    });
    await expect(page.getByTestId('concept-check-feedback')).toContainText(
      "Practice only — doesn't count towards your score."
    );

    // 7. Click recommended Lesson link inside DebriefSummary -> navigates cleanly while preserving Debrief!
    if (isMobile) {
      await page.getByTestId('mobile-tab-stage').click();
    }
    await page.getByTestId('debrief-recommended-lesson-topic-1-3-lesson-3').click();
    await expect(page).toHaveURL(/\/lessons\/topic-1-3-lesson-3$/);

    // 8. Return to $0 Results -> verify CTA says "Resume Debrief" & resumes EXACT SAME Debrief!
    await page.goto(`/attempts/${attemptId}/results`);
    await expect(page.getByTestId('results-open-debrief-cta')).toContainText(
      'Continue going over mistakes',
      {
        timeout: 10_000,
      }
    );
    await page.getByTestId('results-open-debrief-cta').click();
    await expect(page).toHaveURL(new RegExp(`/attempts/${attemptId}/debrief$`));

    await expect(page.getByTestId('debrief-workspace')).toHaveAttribute(
      'data-session-id',
      initialDebriefSessionId!,
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('message-assistant')).toContainText(
      'compare what each setup does before the refund goes out'
    );
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Correct.');

    // 9. Navigate to Course (/course) -> Mastery reflects ONLY the Topic Test (33.3% Needs review) and NOT the passed Drill!
    await page.goto('/course');
    await assertCleanChromeAndNoOverflow(page);
    await expect(page.getByTestId('topic-mastery-topic-1-3')).toHaveAttribute(
      'data-mastery-band',
      'needs_review'
    );
    await expect(page.getByTestId('topic-mastery-topic-1-3')).toHaveText('Needs review');
    await expect(page.getByTestId('topic-test-status-tt-1-3-end')).toContainText('33.3%');

    // Verify Topic Detail (/topics/topic-1-3) shows Mastery label, score, and Debrief resume link
    await page.goto('/topics/topic-1-3');
    await assertCleanChromeAndNoOverflow(page);
    await expect(page.getByTestId('topic-detail-mastery')).toHaveAttribute(
      'data-mastery-band',
      'needs_review'
    );
    await expect(page.getByTestId('topic-detail-mastery')).toHaveText('Needs review');
    await expect(page.getByTestId(`topic-past-attempt-debrief-${attemptId}`)).toHaveText(
      'Continue going over mistakes'
    );
  });
});
