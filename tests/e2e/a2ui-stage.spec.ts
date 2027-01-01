import { expect, test } from '@playwright/test';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { createMilestone1WithSimulators } from './helpers/milestone1-simulators';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-stage-t31-v1';
const E2E_NAMESPACE = 'ns-e2e-stage-t31-v1';

test.describe('Ticket #31 Stage Widgets: ConfigInspector & ScenarioWalkthrough (Desktop 1280px + Mobile 390px)', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createMilestone1WithSimulators({
      beatSimulators: { beat_1_identity_gate: ['agentic_loop'] },
      includeAgenticLoopAsset: true,
    });
    fixtureCleanup = fixture.cleanup;
    await publishRelease({
      dir: fixture.dir,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t31',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t31',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('opens ConfigInspector (multi-file tabs) & ScenarioWalkthrough, preserves edits/active file/scroll across tab switches, mobile toggles & reloads, validates at $0 with line diagnostics & reference diff, preserves drafts under patch_widget, and commits branching ScenarioWalkthrough decisions with Tutor trade-off discussion', async ({
    page,
  }, testInfo) => {
    const isMobileProject = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_t31_${testInfo.project.name}_${Date.now()}`;

    const initialMcpContent = JSON.stringify(
      {
        mcpServers: {
          billing: {
            command: 'npx',
            args: ['-y', '@acme/billing-mcp'],
            env: {
              BILLING_API_KEY: 'sk-ant-hardcoded-key-do-not-ship',
            },
          },
        },
      },
      null,
      2
    );

    const referenceMcpContent = JSON.stringify(
      {
        mcpServers: {
          billing: {
            command: 'npx',
            args: ['-y', '@acme/billing-mcp'],
            env: {
              BILLING_API_KEY: '${BILLING_API_KEY}',
            },
          },
        },
      },
      null,
      2
    );

    const longRulesContent = [
      '---',
      'paths:',
      '  - "src/hooks/**/*.ts"',
      '---',
      '# Hook Rules',
      ...Array.from(
        { length: 28 },
        (_, i) => `- Rule ${i + 1}: Keep deterministic PreToolUse checks pure and fast.`
      ),
    ].join('\n');

    await page.goto('/');

    // 1. Authenticate test learner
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

    // 2. Register scripted LithosAI + Pinecone test adapter for ConfigInspector + ScenarioWalkthrough
    const adapterRes = await page.evaluate(
      async ({ namespace, initialMcp, referenceMcp, longRules }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reset: true,
            namespace,
            chunks: [
              {
                id: 'claude-code/mcp#env-expansion#000',
                chunkText:
                  'Use ${ENV_VAR} expansion inside .mcp.json instead of hardcoding credentials so team MCP configs can be committed safely.',
                headingPath: 'Claude Code MCP > Environment Variable Expansion',
                sectionKey: 'claude-code/mcp#env-expansion',
                docSlug: 'claude-code/mcp',
                docTitle: 'Claude Code — MCP Configuration',
                citationUrl: 'https://code.claude.com/docs/en/mcp#env-expansion',
                docVersion: '2026-12-23',
              },
            ],
            replies: [
              // Turn 1: Typed request triggers show_another_way -> opens multi-file ConfigInspector + multi-stage branching ScenarioWalkthrough
              {
                matchUserText: 'Open my Stage widgets',
                steps: [
                  {
                    toolCalls: [
                      {
                        id: 'call_saw_t31',
                        name: 'show_another_way',
                        args: { learnerGoal: 'Open my Stage widgets now' },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    toolCalls: [
                      {
                        id: 'call_cfg_e2e',
                        name: 'open_config_inspector',
                        args: {
                          surfaceId: 'cfg_ccaf_e2e',
                          title: 'CCA-F Config Lab',
                          subtitle: 'Audit .mcp.json secrets, rules globs, and CLAUDE.md memory.',
                          configFormat: 'mcp_json',
                          tabs: [
                            {
                              id: 'mcp',
                              label: '.mcp.json',
                              path: '.mcp.json',
                              fileKind: 'mcp_json',
                              language: 'json',
                              content: initialMcp,
                              referenceContent: referenceMcp,
                              summary: 'Shared project MCP server definition.',
                            },
                            {
                              id: 'rules',
                              label: '.claude/rules/hooks.md',
                              path: '.claude/rules/hooks.md',
                              fileKind: 'rules_md',
                              language: 'markdown',
                              content: longRules,
                              summary: 'Path-scoped Claude Code rules.',
                            },
                            {
                              id: 'claude_md',
                              label: 'CLAUDE.md',
                              path: 'CLAUDE.md',
                              fileKind: 'claude_md',
                              language: 'markdown',
                              content:
                                '# Project Memory\n## Commands\n- Run `pnpm test` before merging.',
                              summary: 'Repository-level project memory.',
                            },
                          ],
                          activeFileId: 'mcp',
                          citations: [1],
                        },
                      },
                      {
                        id: 'call_scn_e2e',
                        name: 'open_scenario_walkthrough',
                        args: {
                          surfaceId: 'scn_refund_e2e',
                          scenarioId: 'refund_branch_e2e',
                          title: 'Enterprise Refund Escalation',
                          subtitle: 'Commit architectural decisions and inspect consequences.',
                          stages: [
                            {
                              stageId: 'stage_gate',
                              title: 'Stage 1: Over-Cap Enforcement',
                              prompt:
                                'A customer requests a $640 refund, above the $500 limit. Choose your guardrail.',
                              contextNote: 'Compliance requires zero unauthorized payouts.',
                              rightChoiceId: 'pre_tool_deny',
                              choices: [
                                {
                                  choiceId: 'pre_tool_deny',
                                  label: 'PreToolUse hook returning permissionDecision: "deny"',
                                  summary: 'Blocks process_refund deterministically before payout.',
                                  nextStageId: 'stage_handoff',
                                  consequence:
                                    'Payout blocked cleanly before execution with full audit log.',
                                  tradeoffNote:
                                    'Adds deterministic harness code that must stay synchronized with policy.',
                                  riskLevel: 'low',
                                },
                                {
                                  choiceId: 'prompt_reminder',
                                  label: 'System prompt reminder only',
                                  summary: 'Relies on model compliance without hooks.',
                                  nextStageId: 'stage_handoff',
                                  consequence:
                                    'Probabilistic enforcement risks an unauthorized $640 payout.',
                                  tradeoffNote:
                                    'Fast to write, unacceptable for financial policy boundaries.',
                                  riskLevel: 'high',
                                },
                              ],
                            },
                            {
                              stageId: 'stage_handoff',
                              title: 'Stage 2: Human Escalation Handoff',
                              prompt: 'How should the blocked refund escalate to support?',
                              rightChoiceId: 'structured_brief',
                              choices: [
                                {
                                  choiceId: 'structured_brief',
                                  label: 'Structured escalation brief (customerId, orderId, amount, reason)',
                                  summary: 'Provides verified identifiers for immediate approval.',
                                  nextStageId: null,
                                  consequence:
                                    'Human reviewer approves cleanly with complete context.',
                                  tradeoffNote:
                                    'Requires typed schema validation on escalation tool outputs.',
                                  riskLevel: 'low',
                                },
                                {
                                  choiceId: 'unstructured_ping',
                                  label: 'Free-text ping without order ID',
                                  summary: 'Sends a vague alert to support.',
                                  nextStageId: null,
                                  consequence:
                                    'Support agent must manually search billing logs.',
                                  riskLevel: 'medium',
                                },
                              ],
                            },
                          ],
                          citations: [1],
                        },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    content:
                      'Opened your ConfigInspector and Enterprise Refund Escalation ScenarioWalkthrough on Stage [1].',
                    finishReason: 'stop',
                  },
                ],
              },
              // Turn 2: Triggered by ConfigInspector "Ask Tutor" button -> calls patch_widget with
              // allowlisted feedback PLUS forbidden overwrite attempts (files/draftFiles/activeFileId)!
              {
                matchUserText: 'CCA-F Config Lab',
                steps: [
                  {
                    toolCalls: [
                      {
                        id: 'call_patch_cfg_e2e',
                        name: 'patch_widget',
                        args: {
                          surfaceId: 'stage_cfg_ccaf_e2e',
                          tutorAnnotation:
                            'Replace hardcoded API credentials in .mcp.json with `${BILLING_API_KEY}` [1].',
                          hint: 'Environment variable expansion keeps committed .mcp.json files secret-free.',
                          citations: [1],
                          // Forbidden learner fields — MUST NEVER alter learner edits or active tab!
                          files: { mcp: 'OVERWRITTEN_BY_TUTOR' },
                          draftFiles: { mcp: 'OVERWRITTEN_BY_TUTOR', rules: 'WIPED' },
                          activeTab: 'claude_md',
                          activeFileId: 'claude_md',
                        },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    content:
                      'I added a targeted hint on your ConfigInspector while keeping your edits and active tab untouched [1].',
                    finishReason: 'stop',
                  },
                ],
              },
              // Turn 3: Triggered by ScenarioWalkthrough "Discuss trade-offs with Tutor"
              {
                matchUserText: 'Enterprise Refund Escalation',
                content:
                  'Choosing a deterministic PreToolUse hook trades a small amount of harness code for guaranteed zero over-cap payouts [1].',
                finishReason: 'stop',
              },
            ],
          }),
        });
        return { status: res.status };
      },
      {
        namespace: E2E_NAMESPACE,
        initialMcp: initialMcpContent,
        referenceMcp: referenceMcpContent,
        longRules: longRulesContent,
      }
    );
    expect(adapterRes.status).toBe(200);

    // 3. Open Lesson & trigger Tutor to open both widgets (open mobile sheet first on 390px)
    await page.goto('/lessons/topic-1-3-lesson-3');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      "Lab: stop a refund your agent shouldn't make"
    );

    if (isMobileProject) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await page.locator('#lesson-tutor-composer').fill('Open my Stage widgets now');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Opened your ConfigInspector',
      { timeout: 10_000 }
    );
    if (isMobileProject) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // 4. Both widgets render inline in the Lesson column with zero Stage tab bar!
    const cfgPanel = page.getByTestId('lesson-surface-stage_cfg_ccaf_e2e');
    const scnPanelEarly = page.getByTestId('lesson-surface-stage_scn_refund_e2e');
    await expect(cfgPanel.getByTestId('config-inspector-widget')).toBeVisible();
    await expect(scnPanelEarly.getByTestId('scenario-walkthrough-widget')).toBeVisible();

    // 5. Run Check my work BEFORE fixing -> line diagnostics + Reference diff appear!
    await expect(cfgPanel.getByTestId('config-inspector-validate-btn')).toContainText(
      'Check my work'
    );
    await cfgPanel.getByTestId('config-inspector-validate-btn').click();
    await expect(cfgPanel.getByTestId('config-inspector-diagnostics')).toBeVisible({
      timeout: 5_000,
    });
    await expect(cfgPanel.getByTestId('config-diagnostic-0')).toHaveAttribute(
      'data-code',
      'MCP_JSON_HARDCODED_SECRET'
    );

    // Toggle Reference diff panel and verify added/removed hunks render!
    await cfgPanel.getByTestId('config-inspector-diff-toggle').click();
    const diffPanel = cfgPanel.getByTestId('config-inspector-reference-diff');
    await expect(diffPanel).toBeVisible();
    await expect(diffPanel).toContainText('${BILLING_API_KEY}');

    // 6. Edit .mcp.json in the code editor, switch to `.claude/rules/hooks.md`, edit & scroll!
    const editedMcp = initialMcpContent.replace(
      'sk-ant-hardcoded-key-do-not-ship',
      'sk-ant-still-editing-draft-777'
    );
    const cfgDraftSaved = page.waitForResponse((r) => {
      if (
        !r.url().includes('/api/a2ui/surfaces/stage_cfg_ccaf_e2e/state') ||
        r.request().method() !== 'PATCH' ||
        r.status() !== 200
      ) {
        return false;
      }
      try {
        const body = r.request().postDataJSON() as { patch?: { activeFileId?: string } } | null;
        return body?.patch?.activeFileId === 'rules';
      } catch {
        return false;
      }
    });
    const editor = cfgPanel.getByTestId('config-inspector-editor');
    await editor.fill(editedMcp);

    // Switch to `rules` file tab & scroll editor down
    await cfgPanel.getByTestId('config-file-tab-rules').click();
    await expect(cfgPanel.getByTestId('config-file-tab-rules')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(editor).toHaveAttribute('data-active-file-id', 'rules');
    await editor.evaluate((el) => {
      el.scrollTop = 180;
      el.dispatchEvent(new Event('scroll'));
    });
    const savedEditorScroll = await editor.evaluate((el) => el.scrollTop);
    expect(savedEditorScroll).toBeGreaterThan(50);

    // Wait for debounced PATCH to persist both draftFiles.mcp and activeFileId='rules'
    await cfgDraftSaved;

    // Select an unsaved draft choice in ScenarioWalkthrough BEFORE reload to verify draft persistence across reload!
    const scnDraftSaved = page.waitForResponse(
      (r) =>
        r.url().includes('/api/a2ui/surfaces/stage_scn_refund_e2e/state') &&
        r.request().method() === 'PATCH' &&
        r.status() === 200
    );
    await scnPanelEarly.getByTestId('scenario-choice-pre_tool_deny').click();
    await scnDraftSaved;
    if (isMobileProject) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // Verify active file tab AND editor scroll survived mobile sheet toggle!
    await expect(cfgPanel.getByTestId('config-file-tab-rules')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    const scrollAfterSwitch = await editor.evaluate((el) => el.scrollTop);
    expect(scrollAfterSwitch).toBeGreaterThanOrEqual(Math.min(100, savedEditorScroll - 15));

    // 7. Full page reload -> verify edited `.mcp.json`, active file tab `rules`, AND editor scroll persist!
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      "Lab: stop a refund your agent shouldn't make"
    );
    await expect(cfgPanel.getByTestId('config-file-tab-rules')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    const scrollAfterReload = await cfgPanel
      .getByTestId('config-inspector-editor')
      .evaluate((el) => el.scrollTop);
    expect(scrollAfterReload).toBeGreaterThanOrEqual(Math.min(100, savedEditorScroll - 15));

    // Confirm edited `.mcp.json` draft is intact!
    await cfgPanel.getByTestId('config-file-tab-mcp').click();
    await expect(cfgPanel.getByTestId('config-inspector-editor')).toHaveValue(editedMcp);

    // Switch back to `rules` tab and wait for PATCH so activeFileId='rules' is committed before patch_widget test
    const rulesTabSaved = page.waitForResponse((r) => {
      if (
        !r.url().includes('/api/a2ui/surfaces/stage_cfg_ccaf_e2e/state') ||
        r.request().method() !== 'PATCH' ||
        r.status() !== 200
      ) {
        return false;
      }
      try {
        const body = r.request().postDataJSON() as { patch?: { activeFileId?: string } } | null;
        return body?.patch?.activeFileId === 'rules';
      } catch {
        return false;
      }
    });
    await cfgPanel.getByTestId('config-file-tab-rules').click();
    await rulesTabSaved;

    // 8. Click targeted "Ask Tutor about this file" -> Tutor calls patch_widget with feedback + forbidden overwrites!
    await cfgPanel.getByTestId('config-inspector-ask-tutor').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'keeping your edits and active tab untouched',
      { timeout: 10_000 }
    );

    if (isMobileProject) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // Verify Tutor feedback rendered cleanly via patch_widget!
    await expect(cfgPanel.getByTestId('tutor-widget-note')).toContainText(
      'Replace hardcoded API credentials'
    );
    await expect(cfgPanel.getByTestId('tutor-widget-note')).toContainText(
      'Environment variable expansion'
    );
    // PROVE active file tab stayed `rules` (NOT claude_md) and learner-edited `.mcp.json` stayed untouched!
    await expect(cfgPanel.getByTestId('config-file-tab-rules')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await cfgPanel.getByTestId('config-file-tab-mcp').click();
    await expect(cfgPanel.getByTestId('config-inspector-editor')).toHaveValue(editedMcp);

    // 9. Interact with ScenarioWalkthrough inline, commit branching choices, verify history & Discuss trade-offs!
    const scnPanel = page.getByTestId('lesson-surface-stage_scn_refund_e2e');
    await expect(scnPanel.getByTestId('scenario-walkthrough-widget')).toBeVisible();
    await expect(scnPanel.getByTestId('scenario-active-stage')).toContainText(
      'Stage 1: Over-Cap Enforcement'
    );

    // Verify unsaved ScenarioWalkthrough choice draft persisted across reload, then Choose!
    await expect(scnPanel.getByTestId('scenario-commit-choice')).toHaveText('Choose');
    await expect(
      scnPanel.getByTestId('scenario-choice-pre_tool_deny').locator('input[type="radio"]')
    ).toBeChecked();
    await scnPanel.getByTestId('scenario-commit-choice').click();

    await expect(scnPanel.getByTestId('scenario-latest-outcome')).toBeVisible({
      timeout: 5_000,
    });
    await expect(scnPanel.getByTestId('scenario-latest-outcome')).toContainText(
      'Payout blocked cleanly before execution'
    );
    await expect(scnPanel.getByTestId('scenario-latest-tradeoff-note')).toContainText(
      'Adds deterministic harness code'
    );
    await expect(scnPanel.getByTestId('scenario-latest-risk-badge')).toHaveAttribute(
      'data-risk-level',
      'low'
    );
    // Zero other made decisions yet -> timeline section stays hidden
    await expect(scnPanel.getByTestId('scenario-decision-history')).toHaveCount(0);
    await expect(scnPanel.getByTestId('scenario-active-stage')).toContainText(
      'Stage 2: Human Escalation Handoff'
    );

    // Commit terminal Stage 2 choice -> Stage 2 outcome stays at top, walkthrough completes, Stage 1 is a closed row!
    await scnPanel.getByTestId('scenario-choice-structured_brief').click();
    await scnPanel.getByTestId('scenario-commit-choice').click();
    await expect(scnPanel.getByTestId('scenario-completed-banner')).toBeVisible({
      timeout: 5_000,
    });
    await expect(scnPanel.getByTestId('scenario-latest-outcome')).toContainText(
      'Human reviewer approves cleanly'
    );
    await expect(scnPanel.getByTestId('scenario-decision-history')).toBeVisible({
      timeout: 5_000,
    });
    await expect(scnPanel.getByTestId('scenario-history-entry-0')).toContainText(
      'Stage 1: Over-Cap Enforcement'
    );

    // Click "Discuss trade-offs with Tutor" immediately after "Choose" completes the walkthrough (#151)
    await scnPanel.getByTestId('scenario-discuss-tradeoffs').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'deterministic PreToolUse hook trades a small amount of harness code',
      { timeout: 10_000 }
    );

    // Double-clicking "Start over" on the completed walkthrough still guards against accidental choice selection (#151)
    if (isMobileProject) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toBeHidden();
    }
    const resetBtn = scnPanel.getByTestId('scenario-reset-walkthrough');
    await resetBtn.scrollIntoViewIfNeeded();
    const resetBox = await resetBtn.boundingBox();
    expect(resetBox).not.toBeNull();
    await page.mouse.click(resetBox!.x + resetBox!.width / 2, resetBox!.y + resetBox!.height / 2);
    await page.waitForTimeout(120);
    await page.mouse.click(resetBox!.x + resetBox!.width / 2, resetBox!.y + resetBox!.height / 2);
    await expect(scnPanel.getByTestId('scenario-completed-banner')).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(scnPanel.locator('input[type="radio"]:checked')).toHaveCount(0);

    // 10. Verify zero horizontal overflow on both desktop (1280px) and mobile (390px)!
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('Issue #100: SimulationLab omits choice-type legend on single-choice and multi-choice states, labels each choice with an accessible Step/Branch type that never marks a fault, and preserves Run event, Reset, readings, Why, timeline, Notes, and Review with tutor (Desktop 1280px + Mobile 390px)', async ({
    page,
  }, testInfo) => {
    const isMobileProject = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_i100_${testInfo.project.name}_${Date.now()}`;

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
              id: 'agent-sdk/loop#stop-reason#000',
              chunkText:
                'Drive the Messages API agentic loop from response.stop_reason ("tool_use" vs "end_turn") rather than parsing assistant prose.',
              headingPath: 'Agent SDK > Agentic Loop Termination',
              sectionKey: 'agent-sdk/loop#stop-reason',
              docSlug: 'agent-sdk/loop',
              docTitle: 'Agent SDK — Agentic Loop',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/loop#stop-reason',
              docVersion: '2026-12-23',
            },
          ],
          replies: [
            {
              matchUserText: 'Open my agentic loop simulator',
              steps: [
                {
                  toolCalls: [
                    {
                      id: 'call_saw_i100',
                      name: 'show_another_way',
                      args: { learnerGoal: 'Open my agentic loop simulator' },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  toolCalls: [
                    {
                      id: 'call_sim_i100',
                      name: 'open_simulation_lab',
                      args: {
                        surfaceId: 'sim_loop_choices_e2e',
                        archetype: 'agentic_loop',
                        title: 'Agentic Loop Choice Lab',
                        scenarioSummary:
                          'Step through Messages API stop_reason transitions and fault injections.',
                      },
                    },
                  ],
                  finishReason: 'tool_calls',
                },
                {
                  content: 'Opened your Agentic Loop Choice Lab below [1].',
                  finishReason: 'stop',
                },
              ],
            },
            {
              matchUserText: 'review_simulation_checkpoint',
              content:
                'Your simulator notes look solid — driving termination from stop_reason avoids fragile prose parsing [1].',
              finishReason: 'stop',
            },
          ],
        }),
      });
      return { status: res.status };
    }, E2E_NAMESPACE);
    expect(adapterRes.status).toBe(200);

    await page.goto('/lessons/topic-1-3-lesson-3');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      "Lab: stop a refund your agent shouldn't make"
    );

    if (isMobileProject) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await page.locator('#lesson-tutor-composer').fill('Open my agentic loop simulator');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Opened your Agentic Loop Choice Lab below',
      { timeout: 10_000 }
    );
    if (isMobileProject) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    const simPanel = page.getByTestId('lesson-surface-stage_sim_loop_choices_e2e');
    await expect(simPanel.getByTestId('simulation-lab-widget')).toBeVisible();

    // 1. Single-choice state (`idle`): zero legend, "Step" appears once inside the choice label, accessible radio name includes type
    await expect(simPanel.getByTestId('simulation-current-state')).toHaveAttribute(
      'data-state-id',
      'idle'
    );
    await expect(simPanel.getByTestId('simulation-event-legend')).toHaveCount(0);
    await expect(simPanel.locator('[aria-label="Event types"]')).toHaveCount(0);
    await expect(simPanel.locator('dl')).toContainText('Loop iterations');
    await expect(simPanel.getByRole('progressbar', { name: 'Loop iterations' })).toHaveAttribute(
      'aria-valuenow',
      '0'
    );

    const idleFieldsetText = await simPanel.locator('fieldset').innerText();
    expect(idleFieldsetText.match(/\bStep\b/g) ?? []).toHaveLength(1);

    const idleChoice = simPanel.getByTestId('sim-event-send_user_request');
    await expect(idleChoice).toHaveAttribute('data-event-kind', 'normal');
    await expect(idleChoice.getByTestId('sim-event-kind-send_user_request')).toHaveText('Step');
    await expect(
      idleChoice.getByTestId('sim-event-kind-send_user_request').locator('svg[aria-hidden="true"]')
    ).toHaveCount(1);

    const idleRadio = simPanel.getByRole('radio', { name: /Send user request\s+Step/i });
    await expect(idleRadio).toBeVisible();
    await expect(idleRadio).toBeChecked();
    await expect(idleRadio).toHaveAccessibleName('Send user request Step');
    await expect(idleRadio).toHaveAccessibleDescription(
      'Append user message and call Messages API with tool definitions.'
    );
    await expect(simPanel.getByTestId('sim-step-button')).toHaveText('Run event');
    await expect(simPanel.getByTestId('sim-reset-button')).toBeDisabled();

    // 2. Step into multi-choice state (`awaiting_model`): zero legend, all 4 choices carry Step / Branch + accessible names, and the fault reads as a Step (#108)
    await simPanel.getByTestId('sim-step-button').click();
    await expect(simPanel.getByTestId('simulation-current-state')).toHaveAttribute(
      'data-state-id',
      'awaiting_model'
    );
    await expect(simPanel.getByTestId('simulation-step-count')).toContainText('Steps: 1');
    await expect(simPanel.getByTestId('simulation-event-legend')).toHaveCount(0);
    await expect(simPanel.locator('[aria-label="Event types"]')).toHaveCount(0);
    await expect(simPanel.getByRole('progressbar', { name: 'Loop iterations' })).toHaveAttribute(
      'aria-valuenow',
      '1'
    );

    const expectedMultiChoices: Array<{
      id: string;
      kind: 'normal' | 'branch';
      typeLabel: 'Step' | 'Branch';
      accessibleName: string;
    }> = [
      {
        id: 'model_returns_tool_use',
        kind: 'normal',
        typeLabel: 'Step',
        accessibleName: 'Model returns stop_reason: "tool_use" Step',
      },
      {
        id: 'model_returns_end_turn',
        kind: 'branch',
        typeLabel: 'Branch',
        accessibleName: 'Model returns stop_reason: "end_turn" Branch',
      },
      {
        id: 'model_returns_max_tokens',
        kind: 'branch',
        typeLabel: 'Branch',
        accessibleName: 'Model returns stop_reason: "max_tokens" mid-tool-call Branch',
      },
      {
        id: 'inject_parse_text_antipattern',
        kind: 'normal',
        typeLabel: 'Step',
        accessibleName: 'Stop loop by scanning reply text for "DONE" Step',
      },
    ];

    await expect(simPanel.getByRole('radio')).toHaveCount(expectedMultiChoices.length);
    for (const choice of expectedMultiChoices) {
      const choiceLabel = simPanel.getByTestId(`sim-event-${choice.id}`);
      await expect(choiceLabel).toHaveAttribute('data-event-kind', choice.kind);
      const kindBadge = choiceLabel.getByTestId(`sim-event-kind-${choice.id}`);
      await expect(kindBadge).toHaveText(choice.typeLabel);
      await expect(kindBadge.locator('svg[aria-hidden="true"]')).toHaveCount(1);

      const radio = choiceLabel.locator('input[type="radio"]');
      await expect(radio).toHaveAccessibleName(choice.accessibleName);
    }

    // Multi-choice states start with NO event selected and Run event disabled (#145)
    await expect(simPanel.locator('input[type="radio"]:checked')).toHaveCount(0);
    await expect(simPanel.getByTestId('sim-step-button')).toBeDisabled();
    await expect(simPanel.locator('fieldset')).not.toContainText('Fault');

    // 3. Timeline & "Why" disclosure remain intact
    await expect(simPanel.getByTestId('simulation-trace-timeline')).toBeVisible();
    const firstTraceStep = simPanel.getByTestId('sim-trace-step-0');
    await expect(firstTraceStep).toBeVisible();
    const whyDetails = firstTraceStep.locator('details');
    await firstTraceStep.locator('summary').click();
    await expect(whyDetails).toHaveAttribute('open', '');
    await expect(whyDetails).toContainText('Loop initializes with user prompt and tool list');

    // 4. Selecting Branch choice + Run event reaches terminal state, and Reset returns cleanly to idle
    await simPanel.getByTestId('sim-event-model_returns_end_turn').click();
    await expect(
      simPanel.getByTestId('sim-event-model_returns_end_turn').locator('input[type="radio"]')
    ).toBeChecked();
    await expect(simPanel.getByTestId('sim-step-button')).toBeEnabled();
    await page.waitForTimeout(550);
    await simPanel.getByTestId('sim-step-button').click();
    await expect(simPanel.getByTestId('simulation-current-state')).toHaveAttribute(
      'data-state-id',
      'completed'
    );
    await expect(simPanel.getByTestId('sim-terminal-cue')).toBeVisible();
    await expect(simPanel.getByTestId('simulation-event-legend')).toHaveCount(0);

    await simPanel.getByTestId('sim-reset-button').click();
    await expect(simPanel.getByTestId('simulation-current-state')).toHaveAttribute(
      'data-state-id',
      'idle'
    );
    await expect(simPanel.getByTestId('simulation-step-count')).toContainText('Steps: 0');
    await expect(simPanel.getByTestId('simulation-event-legend')).toHaveCount(0);

    // 5. Notes & Review with tutor remain unchanged and functional
    await simPanel.getByTestId('learner-notes-toggle').click();
    const notesSaved = page.waitForResponse(
      (r) =>
        r.url().includes('/api/a2ui/surfaces/stage_sim_loop_choices_e2e/state') &&
        r.request().method() === 'PATCH' &&
        r.status() === 200
    );
    const notesBox = simPanel.getByTestId('learner-notes');
    await notesBox.fill('Verified per-choice Step and Branch labels without legend');
    await notesSaved;
    await expect(notesBox).toHaveValue(
      'Verified per-choice Step and Branch labels without legend'
    );

    await simPanel.getByTestId('sim-review-with-tutor').click();
    if (isMobileProject) {
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'driving termination from stop_reason avoids fragile prose parsing',
      { timeout: 10_000 }
    );
    if (isMobileProject) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // 6. Zero horizontal overflow on both desktop (1280px) and mobile (390px)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
