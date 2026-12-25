import { expect, test, type Page } from '@playwright/test';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
} from '../mocks/mock-fixture';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t36-mock-debrief-v1';
const E2E_NAMESPACE = 'ns-e2e-t36-mock-debrief-v1';

async function assertCleanChromeAndNoOverflow(
  page: Page,
  options?: { expectSinglePrimary?: boolean }
): Promise<void> {
  const viewportWidth = page.viewportSize()?.width ?? 1280;
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(viewportWidth + 1);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('aside')).toHaveCount(0);
  await expect(page.locator('select')).toHaveCount(0);
  if (options?.expectSinglePrimary) {
    await expect(page.locator('.btn-primary')).toHaveCount(1);
  }
}

test.describe('Ticket #36 — Mock Exam Debrief Triage, Per-Item Q58 Jump, Lazy Loaders & Ungraded Drills Invariant (Desktop & 390px Mobile)', () => {
  test.beforeAll(async () => {
    await seedFullMockExamCourseRelease({
      connectionString: TEST_DB_URL,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      activate: true,
    });
  });

  test('completes 60-item Mock Exam -> $0 Results -> Ask Tutor in Debrief on Q58 (Scenario 4) -> server-built DebriefSummary triage -> lazy load_attempt_item + load_scenario_misses + ungraded ConceptCheck Drill -> Resume Debrief -> unchanged Mastery & open review flags', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name === 'mobile-390';
    const learnerKey = `wos_e2e_t36_${testInfo.project.name}_${Date.now()}`;
    const answerKeys = await loadReleaseAnswerKeys(TEST_DB_URL, E2E_RELEASE_ID);

    // 1. Authenticate brand-new test learner & configure deterministic Pinecone + LithosAI adapters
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
              id: 'agent-sdk/agent-loop#stop-reasons#000',
              chunkText:
                'Inspect stop_reason explicitly (tool_use vs end_turn) to terminate the agentic loop deterministically.',
              headingPath: 'Claude Agent SDK > Agent Loop > Stop Reasons',
              sectionKey: 'agent-sdk/agent-loop#stop-reasons',
              docSlug: 'agent-sdk/agent-loop',
              docTitle: 'Claude Agent SDK — Agent Loop',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#stop-reasons',
              docVersion: '2026-12-23',
            },
            {
              id: 'agent-sdk/sessions#compaction#000',
              chunkText:
                'Persist structured scratchpad summaries before compaction so verified identifiers and open constraints survive long sessions.',
              headingPath: 'Claude Agent SDK > Sessions > Compaction',
              sectionKey: 'agent-sdk/sessions#compaction',
              docSlug: 'agent-sdk/sessions',
              docTitle: 'Claude Agent SDK — Sessions',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/sessions#compaction',
              docVersion: '2026-12-23',
            },
          ],
          replies: [
            {
              matchUserText: 'Question 58',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_e2e_load_q58',
                      name: 'load_attempt_item',
                      args: { questionNumber: 58 },
                    },
                    {
                      id: 'call_e2e_load_s4',
                      name: 'load_scenario_misses',
                      args: { scenarioNumber: 4 },
                    },
                  ],
                },
                {
                  toolCalls: [
                    {
                      id: 'call_e2e_mock_drill_1',
                      name: 'open_concept_check',
                      args: {
                        checkId: 'mock_e2e_drill_compaction_1',
                        checkKind: 'single_choice',
                        prompt:
                          'Ungraded Remedial Drill (TS 5.1): How should long sessions preserve critical identifiers across compaction boundaries?',
                        examDomain: 'Domain 5: Context Management & Reliability',
                        taskStatement: '5.1',
                        options: [
                          {
                            id: 'A',
                            label: 'Write structured scratchpad summaries before compaction',
                          },
                          {
                            id: 'B',
                            label: 'Replay raw multi-megabyte transcripts into every turn',
                          },
                          {
                            id: 'C',
                            label: 'Rely on the model remembering dropped messages verbatim',
                          },
                          {
                            id: 'D',
                            label: 'Disable compaction and allow context overflow errors',
                          },
                        ],
                        answerKey: 'A',
                        rationale:
                          'Structured scratchpad summaries written before compaction preserve verified identifiers without bloating token budgets.',
                        citationIndices: [1],
                      },
                    },
                  ],
                },
                {
                  content:
                    'Loaded Question 58 and Scenario 4 misses from your pinned attempt: structured pre-compaction summaries preserve critical identifiers cleanly [1]. Complete this ungraded remedial Drill below — it is excluded from Mastery and review-suggestion clearing.',
                },
              ],
            },
          ],
        }),
      });
      return { status: res.status };
    }, E2E_NAMESPACE);
    expect(adapterRes.status).toBe(200);

    // 2. Start and submit a 60-item Mock Exam 1 attempt via API (Q1..Q3 right, Q4 & Q58 wrong+flagged, rest blank -> 3/60)
    const attemptId = await page.evaluate(async (keysEntries) => {
      const keys = new Map(keysEntries);
      const startRes = await fetch('/api/assessments/mock-exam-1/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      });
      if (!startRes.ok) throw new Error(`start failed: ${startRes.status}`);
      const { attemptId: id } = (await startRes.json()) as { attemptId: string };

      const detailRes = await fetch(`/api/attempts/${id}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      const detail = (await detailRes.json()) as {
        items: Array<{
          itemPosition: number;
          itemId: string;
          options: Array<{ optionId: string }>;
        }>;
      };

      const saveItem = async (pos: number, wantCorrect: boolean, flagged: boolean) => {
        const item = detail.items[pos];
        const correctId = keys.get(item.itemId)!;
        const pick = wantCorrect
          ? correctId
          : item.options.find((o) => o.optionId !== correctId)!.optionId;
        const r = await fetch(`/api/attempts/${id}/responses/${pos}`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ selectedOptionId: pick, flagged, sequenceRev: 1 }),
        });
        if (!r.ok) throw new Error(`save pos ${pos} failed: ${r.status}`);
      };

      await saveItem(0, true, false);
      await saveItem(1, true, false);
      await saveItem(2, true, false);
      await saveItem(3, false, true);
      await saveItem(57, false, true); // Question 58 (Scenario 4, outside top D1 cluster!)

      const submitRes = await fetch(`/api/attempts/${id}/submit`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (!submitRes.ok) throw new Error(`submit failed: ${submitRes.status}`);
      return id;
    }, [...answerKeys.entries()].map(([k, v]) => [k, v.correctOptionId] as const));

    // 3. Visit $0 Mock Exam Results -> verify single .btn-primary, opt-in Debrief CTA & click Q58 "Ask Tutor in Debrief"!
    await page.goto(`/attempts/${attemptId}/results`);
    await expect(page.getByTestId('mock-exam-results-view')).toBeVisible();
    await assertCleanChromeAndNoOverflow(page, { expectSinglePrimary: true });
    await expect(page.getByTestId('results-open-debrief-cta')).toContainText(
      'Go over your mistakes'
    );

    // Filter to Scenario 4 -> Flagged -> jump to Question 58 (pos 57)!
    await page.getByTestId('results-scenario-mock1_s4').click();
    await page.getByTestId('results-filter-flagged').click();
    await expect(page.getByTestId('results-item-57')).toBeVisible();
    await page.getByTestId('ask-tutor-debrief-57').click();

    // 4. Land on /attempts/[attemptId]/debrief?focusItem=57
    await expect(page).toHaveURL(
      new RegExp(`/attempts/${attemptId}/debrief\\?focusItem=57$`),
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('debrief-workspace')).toHaveAttribute(
      'data-session-id',
      /^dsess_/,
      { timeout: 15_000 }
    );
    await assertCleanChromeAndNoOverflow(page, { expectSinglePrimary: true });

    const debriefSessionId = await page
      .getByTestId('debrief-workspace')
      .getAttribute('data-session-id');
    expect(debriefSessionId).toMatch(/^dsess_/);

    // Explicit ungraded Drills note covering BOTH Mastery and review-suggestion clearing
    await expect(page.getByTestId('debrief-workspace-ungraded-note')).toContainText(
      'Extra practice — does not change your progress or review suggestions'
    );

    // Focused Question 58 card with pinned rationale, Scenario 4 context, and official source links!
    await expect(page.getByTestId('debrief-focused-item-card')).toBeVisible();
    await expect(page.getByTestId('debrief-focused-item-card')).toContainText('Question 58');
    await expect(page.getByTestId('debrief-focused-item-card')).toContainText('Scenario 4');
    await expect(page.getByTestId('debrief-focused-item-rationale')).toContainText('Scenario 4');
    await expect(page.getByTestId('debrief-focused-scenario-context')).toContainText('Scenario 4');
    await expect(page.getByTestId('debrief-focused-item-sources')).toBeVisible();
    await expect(page.locator('#debrief-tutor-composer')).toHaveValue(/Question 58/);

    // 5. Inspect server-built DebriefSummary in Stage (desktop right pane / mobile Stage tab)
    if (isMobile) {
      await expect(page.getByTestId('mobile-pane-switcher')).toBeVisible();
      await page.getByTestId('mobile-tab-stage').click();
    }
    await expect(page.getByTestId('debrief-summary-widget')).toBeVisible();
    await expect(page.getByTestId('debrief-summary-server-built')).toContainText(
      'Go over your mistakes'
    );
    await expect(page.getByTestId('debrief-ungraded-drills-note')).toContainText(
      'Extra practice — does not change your progress or review suggestions'
    );
    await expect(page.getByTestId('debrief-mock-attempt-kind')).toHaveText('First attempt');
    await expect(page.getByTestId('debrief-mock-context-budget-badge')).toContainText(
      '6 preloaded · 54 on demand'
    );
    await expect(page.getByTestId('debrief-mock-top-gap-cluster')).toBeVisible();
    for (const dId of ['d1', 'd2', 'd3', 'd4', 'd5']) {
      await expect(page.getByTestId(`debrief-domain-breakdown-${dId}`)).toBeVisible();
    }
    for (const sId of ['mock1_s1', 'mock1_s2', 'mock1_s3', 'mock1_s4']) {
      await expect(page.getByTestId(`debrief-scenario-row-${sId}`)).toBeVisible();
    }
    await expect(page.getByTestId('debrief-raised-flag-1.1')).toBeVisible();
    await expect(page.getByTestId('debrief-recommended-lessons')).toBeVisible();

    // 6. Send focused Question 58 turn -> executes load_attempt_item + load_scenario_misses + open_concept_check!
    if (isMobile) {
      await page.getByTestId('mobile-tab-tutor').click();
    }
    await page.getByTestId('tutor-send-button').click();

    await expect(page.getByTestId('message-assistant')).toContainText(
      'Loaded Question 58 and Scenario 4 misses',
      { timeout: 15_000 }
    );

    // Click verified [1] citation pill -> popover opens cleanly
    const citPill = page
      .getByTestId('message-assistant')
      .locator('button.citation-pill[data-citation-index="1"]');
    await expect(citPill).toBeVisible();
    await citPill.click();
    await expect(page.locator('#source-card')).toBeVisible();
    await page.keyboard.press('Escape');

    // 7. Complete the ungraded inline ConceptCheck remedial Drill via $0 RPC!
    const ccCard = page.getByTestId('concept-check-card');
    await expect(ccCard).toBeVisible();
    await expect(page.getByTestId('concept-check-ungraded-badge')).toContainText(
      "Doesn't count towards your score"
    );
    await expect(ccCard).not.toContainText('preserve verified identifiers without bloating');

    await page.getByTestId('concept-check-option-A').click();
    await page.getByTestId('concept-check-submit').click();
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Correct.', {
      timeout: 10_000,
    });
    await expect(page.getByTestId('concept-check-feedback')).toContainText(
      "Practice only — doesn't count towards your score."
    );

    // 8. Return to $0 Mock Exam Results -> CTA says "Resume Debrief" -> click resumes EXACT SAME Debrief!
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
      debriefSessionId!,
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('concept-check-feedback')).toContainText('Correct.');

    // 9. Visit Course Home (/course) -> verify Mastery is UNCHANGED (not_started) AND review flags remain OPEN!
    await page.goto('/course');
    await assertCleanChromeAndNoOverflow(page, { expectSinglePrimary: true });
    await expect(page.getByTestId('exam-domain-status-d1')).toHaveAttribute(
      'data-mastery-band',
      'not_started'
    );
    await expect(page.getByTestId('exam-domain-status-d1')).toHaveText('Review suggested');
    const d1Open = await page
      .getByTestId('exam-domain-d1')
      .evaluate((el) => (el as HTMLDetailsElement).open);
    if (!d1Open) {
      await page.getByTestId('exam-domain-summary-d1').click();
      await expect(page.getByTestId('exam-domain-d1')).toHaveJSProperty('open', true);
    }
    await expect(page.getByTestId('topic-review-flag-topic-1-1')).toBeVisible();
  });
});
