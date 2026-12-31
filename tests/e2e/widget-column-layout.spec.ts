import { expect, test, type Locator, type Page } from '@playwright/test';
import { contrastRatio } from './helpers/text-contrast';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { TOKENS_AS_COST_RE } from '../helpers/price-tokens';
import { createMilestone1WithSimulators } from './helpers/milestone1-simulators';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const E2E_RELEASE_ID = 'rel-e2e-t64-column-v1';
const E2E_NAMESPACE = 'ns-e2e-t64-column-v1';

/**
 * Verifies that NO element inside `widget` scrolls sideways EXCEPT code blocks
 * (`pre`, `textarea`, or elements inside `[data-code-block="true"]` / `.code-block`),
 * and that the widget itself fits inside its column without horizontal overflow.
 */
async function assertNoSidewaysScrollOutsideCodeBlocks(
  widget: Locator,
  label: string
): Promise<void> {
  const offenders = await widget.evaluate((root) => {
    const rootRect = root.getBoundingClientRect();
    const problems: string[] = [];

    if (root.scrollWidth > root.clientWidth + 1) {
      problems.push(
        `root <${root.tagName.toLowerCase()}> scrollWidth=${root.scrollWidth} > clientWidth=${root.clientWidth}`
      );
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.nextNode() as HTMLElement | null;
    while (node) {
      const isCodeBlock = Boolean(
        node.closest('pre, textarea, .code-block, [data-code-block="true"]')
      );
      if (!isCodeBlock) {
        const style = window.getComputedStyle(node);
        const isOverflowingBox =
          node.clientWidth > 0 &&
          node.scrollWidth > node.clientWidth + 2 &&
          (style.overflowX === 'auto' || style.overflowX === 'scroll');
        if (isOverflowingBox) {
          problems.push(
            `scrollable <${node.tagName.toLowerCase()} data-testid="${node.getAttribute('data-testid') ?? ''}"> scrollWidth=${node.scrollWidth} > clientWidth=${node.clientWidth} (overflowX=${style.overflowX})`
          );
        }
        const rect = node.getBoundingClientRect();
        if (rect.width > 0 && rect.right > rootRect.right + 2) {
          problems.push(
            `clipped <${node.tagName.toLowerCase()} data-testid="${node.getAttribute('data-testid') ?? ''}"> right=${Math.round(rect.right)} > root.right=${Math.round(rootRect.right)}`
          );
        }
      }
      node = walker.nextNode() as HTMLElement | null;
    }

    return problems;
  });

  expect(offenders, `${label} had sideways scroll / overflow outside code blocks`).toEqual([]);
}

async function assertWidgetPresentation(widget: Locator, minTarget: number) {
  const { problems, samples } = await widget.evaluate((root, minTarget) => {
    const problems: string[] = [];
    const samples: { label: string; foreground: number[]; background: number[] }[] = [];
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const clear = () => context.clearRect(0, 0, 1, 1);
    const draw = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data;
    };
    const describe = (element: Element) =>
      element.getAttribute('data-testid') ?? element.textContent?.trim().slice(0, 60) ?? element.tagName;
    const visible = (element: Element) =>
      element.getBoundingClientRect().height > 0 &&
      !element.closest('.sr-only, [aria-hidden="true"]');

    for (const target of root.querySelectorAll('button, summary, label:has(> input)')) {
      if (!visible(target)) continue;
      const rect = target.getBoundingClientRect();
      if (rect.height < minTarget || rect.width < minTarget) {
        problems.push(`${describe(target)} target is ${rect.width} × ${rect.height}`);
      }
    }

    for (const element of [root, ...root.querySelectorAll('*')]) {
      if (!visible(element) || element.namespaceURI !== root.namespaceURI) continue;
      const style = getComputedStyle(element);
      if (style.backdropFilter !== 'none' || Number(style.opacity) < 1) {
        problems.push(`${describe(element)} has backdrop blur or reduced opacity`);
      }
      if (![...element.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim())) {
        continue;
      }
      const backgrounds: string[] = [];
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        const background = getComputedStyle(ancestor).backgroundColor;
        clear();
        const alpha = draw(background)[3];
        if (alpha === 0) continue;
        backgrounds.unshift(background);
        if (alpha === 255) break;
      }
      clear();
      let background = new Uint8ClampedArray(4);
      for (const layer of backgrounds) background = draw(layer);
      samples.push({
        label: describe(element),
        foreground: Array.from(draw(style.color)),
        background: Array.from(background),
      });
    }
    return { problems, samples };
  }, minTarget);
  for (const { label, foreground, background } of samples) {
    const contrast = contrastRatio(foreground, background);
    if (background[3] !== 255 || contrast < 4.5) {
      problems.push(`${label} text contrast is ${contrast.toFixed(2)}:1`);
    }
  }
  expect(problems).toEqual([]);

  const spacing = await widget.page().addStyleTag({ content: `
    html { font-size: 200%; }
    .teaching-widget * {
      line-height: 1.5 !important;
      letter-spacing: 0.12em !important;
      word-spacing: 0.16em !important;
    }
    .teaching-widget p { margin-bottom: 2em !important; }
  ` });
  try {
    await assertNoSidewaysScrollOutsideCodeBlocks(widget, 'Teaching widget at 200% text size with adjusted spacing');
  } finally {
    await spacing.evaluate((style) => {
      style.parentNode?.removeChild(style);
    });
  }
}

async function assertNoBannedVisibleText(widget: Locator, label: string): Promise<void> {
  const text = await widget.innerText();
  expect(text, `${label} leaked $0`).not.toMatch(/(?<!\w)\$0(?![\d,])/);
  expect(text, `${label} leaked deterministic`).not.toMatch(/deterministic/i);
  expect(text, `${label} leaked DAG`).not.toMatch(/\bDAG\b/);
  expect(text, `${label} leaked TS 1.x`).not.toMatch(/\bTS\s+[1-5]\./);
  expect(text, `${label} leaked archetype`).not.toMatch(/\barchetype\b/i);
  expect(text, `${label} leaked widget version`).not.toMatch(/\bv\d+\.\d+\.\d+\b/i);
  expect(text, `${label} leaked tokens as cost`).not.toMatch(TOKENS_AS_COST_RE);
}

async function constrainStageColumnForDesktop700px(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) return;
  await page.evaluate(() => {
    const lessonCol = document.querySelector(
      '[data-testid="lesson-teaching-pane"] > div'
    ) as HTMLElement | null;
    if (lessonCol) {
      lessonCol.style.maxWidth = '700px';
    }
  });
}

test.describe('Ticket #64 — Widget 700px Column & 390px Mobile Layout, Top-to-Bottom 6-Box Flow & Single Main Button', () => {
  let fixtureCleanup: (() => Promise<void>) | null = null;

  test.beforeAll(async () => {
    const fixture = await createMilestone1WithSimulators({
      beatSimulators: { beat_3_pre_tool_denial: ['hook_lifecycle'] },
      cleanHookLabSummary: true,
    });
    fixtureCleanup = fixture.cleanup;
    await publishRelease({
      dir: fixture.dir,
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t64',
      databaseUrl: TEST_DB_URL,
    });
    await activateRelease({
      releaseId: E2E_RELEASE_ID,
      namespace: E2E_NAMESPACE,
      actor: 'e2e-t64',
      databaseUrl: TEST_DB_URL,
    });
  });

  test.afterAll(async () => {
    if (fixtureCleanup) await fixtureCleanup();
  });

  test('every Lesson widget fits 700px column & 390px viewport with no sideways scroll (except code blocks), 6-box diagram flows top-to-bottom with distinct back-edges and 1 "Ask about this" button, and every widget has 1 main button', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    const learnerKey = `wos_e2e_t64_${testInfo.project.name}_${Date.now()}`;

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

    const wideCodeLine =
      'const result = await client.messages.create({ model: "claude-sonnet-4-6", max_tokens: 4096, tools: billingTools, messages: conversationHistory });';

    const adapterRes = await page.evaluate(
      async ({ namespace, wideCode }) => {
        const res = await fetch('/api/tutor/test-adapter', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reset: true,
            namespace,
            chunks: [
              {
                id: 'agent-sdk/agent-loop#stop-reason#000',
                chunkText:
                  'Inspect response.stop_reason to decide whether to run tool_use blocks or finish on end_turn.',
                headingPath: 'Agent SDK > Agentic Loop',
                sectionKey: 'agent-sdk/agent-loop#stop-reason',
                docSlug: 'agent-sdk/agent-loop',
                docTitle: 'Claude Agent SDK — Agent Loop',
                citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
                docVersion: '2026-12-23',
              },
            ],
            replies: [
              // Step 1: authored SimulationLab is already open; Show me another way opens 6-box ArchitectureDiagram + wide-code ConceptCheck (2 extra widgets)
              {
                matchUserText: 'Open diagram and check widgets',
                steps: [
                  {
                    toolCalls: [
                      {
                        id: 'call_t64_saw_1',
                        name: 'show_another_way',
                        args: { reason: 'Show a flow diagram and a quick check for this step' },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    toolCalls: [
                      {
                        id: 'call_t64_arch',
                        name: 'open_architecture_diagram',
                        args: {
                          surfaceId: 'arch_6box_t64',
                          title: 'Model-Driven Agentic Loop Control Flow',
                          subtitle: 'How stop_reason governs tool dispatch, clean completion, and truncation guards',
                          layout: 'dag_lr',
                          nodes: [
                            { id: 'user_goal', label: 'User Request', role: 'user', detail: 'Initial task prompt appended to messages history.' },
                            { id: 'loop_harness', label: 'Agentic Loop Harness', role: 'agent', detail: 'Sends messages and tool schemas on each loop pass.' },
                            { id: 'stop_router', label: 'stop_reason Evaluator', role: 'policy', detail: 'Branches on tool_use, end_turn, or max_tokens.' },
                            { id: 'tool_runner', label: 'Tool Executor', role: 'tool', detail: 'Runs all tool_use blocks and returns matched tool_result blocks.' },
                            { id: 'final_output', label: 'Final Response', role: 'human', detail: 'Delivered only when stop_reason is end_turn.' },
                            { id: 'truncation_guard', label: 'Truncation Handler', role: 'policy', detail: 'Handles max_tokens cleanly.' },
                          ],
                          edges: [
                            { id: 'e_user_loop', from: 'user_goal', to: 'loop_harness', label: 'Append user prompt', kind: 'data' },
                            { id: 'e_loop_router', from: 'loop_harness', to: 'stop_router', label: 'Inspect response.stop_reason', kind: 'data' },
                            { id: 'e_router_tool', from: 'stop_router', to: 'tool_runner', label: "stop_reason === 'tool_use'", kind: 'allow' },
                            { id: 'e_tool_loop_back', from: 'tool_runner', to: 'loop_harness', label: 'Append tool_result(tool_use_id)', kind: 'normalize' },
                            { id: 'e_router_final', from: 'stop_router', to: 'final_output', label: "stop_reason === 'end_turn'", kind: 'allow' },
                            { id: 'e_router_trunc', from: 'stop_router', to: 'truncation_guard', label: "stop_reason === 'max_tokens'", kind: 'escalate' },
                          ],
                        },
                      },
                      {
                        id: 'call_t64_cc',
                        name: 'open_concept_check',
                        args: {
                          surfaceId: 'cc_code_t64',
                          checkId: 'chk_code_t64',
                          checkKind: 'spot_the_bug',
                          prompt: 'Which field tells the loop whether Claude wants a tool call?',
                          examDomain: 'D1',
                          taskStatement: '1.1',
                          codeSnippet: wideCode,
                          options: [
                            { id: 'A', label: 'result.stop_reason' },
                            { id: 'B', label: 'result.content[0].text.includes("DONE")' },
                          ],
                          answerKey: 'A',
                          rationale: 'Checking stop_reason tells your code reliably when tools are needed [1].',
                          perOptionRationales: {
                            A: 'Checking result.stop_reason tells your harness reliably whether Claude wants a tool call.',
                            B: 'Scanning reply text for DONE is brittle and misses tool_use blocks.',
                          },
                          citationIndices: [1],
                        },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    content: 'Opened the diagram and quick check below [1].',
                    finishReason: 'stop',
                  },
                ],
              },
              {
                matchUserText: 'Tool Executor',
                content:
                  'Tool Executor runs every requested tool call and sends back a tool_result with the matching tool_use_id [1].',
                finishReason: 'stop',
              },
              // Step 2: Show me another way opens 4-tab ConfigInspector + ScenarioWalkthrough (2 extra widgets)
              {
                matchUserText: 'Open config and walkthrough widgets',
                steps: [
                  {
                    toolCalls: [
                      {
                        id: 'call_t64_saw_2',
                        name: 'show_another_way',
                        args: { reason: 'Show config files and an escalation walkthrough for this step' },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    toolCalls: [
                      {
                        id: 'call_t64_cfg',
                        name: 'open_config_inspector',
                        args: {
                          surfaceId: 'cfg_multi_t64',
                          title: 'Multi-File Project Config',
                          subtitle: 'Audit four config files without scrolling the tab bar sideways.',
                          configFormat: 'mcp_json',
                          tabs: [
                            {
                              id: 'mcp',
                              label: '.mcp.json',
                              path: '.mcp.json',
                              fileKind: 'mcp_json',
                              language: 'json',
                              content: JSON.stringify(
                                {
                                  mcpServers: {
                                    billing_service_production_endpoint: {
                                      command: 'npx',
                                      args: ['-y', '@acme/very-long-package-name-for-billing-mcp-server-integration'],
                                      env: { BILLING_API_KEY: 'sk-ant-hardcoded-key-12345' },
                                    },
                                  },
                                },
                                null,
                                2
                              ),
                              referenceContent: JSON.stringify(
                                {
                                  mcpServers: {
                                    billing_service_production_endpoint: {
                                      command: 'npx',
                                      args: ['-y', '@acme/very-long-package-name-for-billing-mcp-server-integration'],
                                      env: { BILLING_API_KEY: '${BILLING_API_KEY}' },
                                    },
                                  },
                                },
                                null,
                                2
                              ),
                            },
                            { id: 'hooks', label: '.claude/hooks.json', path: '.claude/hooks.json', fileKind: 'hooks_json', language: 'json', content: '{"hooks":{}}' },
                            { id: 'rules', label: '.claude/rules/payments.md', path: '.claude/rules/payments.md', fileKind: 'rules_md', language: 'markdown', content: '---\npaths:\n  - "src/payments/**"\n---\n# Payment Rules' },
                            { id: 'claude_md', label: 'CLAUDE.md', path: 'CLAUDE.md', fileKind: 'claude_md', language: 'markdown', content: '# Project Memory\nRun tests before merging.' },
                          ],
                          activeFileId: 'mcp',
                        },
                      },
                      {
                        id: 'call_t64_scn',
                        name: 'open_scenario_walkthrough',
                        args: {
                          surfaceId: 'scn_walk_t64',
                          scenarioId: 'refund_t64',
                          title: 'Refund Escalation Walkthrough',
                          stages: [
                            {
                              stageId: 'd1',
                              title: 'Over-limit refund request',
                              prompt: 'Customer asks for a $640 refund above the $500 autonomous cap.',
                              rightChoiceId: 'use_hook',
                              choices: [
                                {
                                  choiceId: 'use_hook',
                                  label: 'Block with a PreToolUse hook and escalate to a human reviewer',
                                  consequence: 'The payout is stopped before running.',
                                  riskLevel: 'low',
                                  nextStageId: null,
                                },
                                {
                                  choiceId: 'prompt_note',
                                  label: 'Add a reminder sentence in the system prompt',
                                  consequence: 'The model may still call process_refund.',
                                  riskLevel: 'high',
                                  nextStageId: null,
                                },
                              ],
                            },
                          ],
                        },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    content: 'Opened the config inspector and walkthrough below [1].',
                    finishReason: 'stop',
                  },
                ],
              },
              // Step 3: Show me another way opens SimulationLab (1 extra widget)
              {
                matchUserText: 'Open simulation lab widget',
                steps: [
                  {
                    toolCalls: [
                      {
                        id: 'call_t64_saw_3',
                        name: 'show_another_way',
                        args: { reason: 'Show a simulation lab for refund guardrails' },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    toolCalls: [
                      {
                        id: 'call_t64_sim',
                        name: 'open_simulation_lab',
                        args: {
                          surfaceId: 'sim_hook_t64',
                          archetype: 'hook_lifecycle',
                          title: 'Support Agent Refund Guardrails',
                        },
                      },
                    ],
                    finishReason: 'tool_calls',
                  },
                  {
                    content: 'Opened the refund guardrails simulation below [1].',
                    finishReason: 'stop',
                  },
                ],
              },
            ],
          }),
        });
        return { status: res.status };
      },
      { namespace: E2E_NAMESPACE, wideCode: wideCodeLine }
    );
    expect(adapterRes.status).toBe(200);

    await page.goto('/lessons/topic-1-3-lesson-3');
    if (isMobile) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await page.locator('#lesson-tutor-composer').fill('Open diagram and check widgets');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Opened the diagram and quick check below',
      { timeout: 10_000 }
    );
    if (isMobile) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    await constrainStageColumnForDesktop700px(page, isMobile);

    // Authored step widget hides its built-in header (#87), and the persistent bottom bar never overlaps the teaching pane
    const authoredSimSurface = page.getByTestId('lesson-surface-stage_asset_ex1_hook_lifecycle_sim');
    await expect(authoredSimSurface.locator('h3')).toHaveCount(0);
    const barLayout = await page.evaluate(() => {
      const pane = document.querySelector('[data-testid="lesson-teaching-pane"]');
      const bar = document.querySelector('[data-testid="lesson-bottom-bar"]');
      if (!pane || !bar) return null;
      return {
        paneBottom: pane.getBoundingClientRect().bottom,
        barTop: bar.getBoundingClientRect().top,
        barBottom: bar.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
      };
    });
    expect(barLayout).not.toBeNull();
    expect(barLayout!.barTop).toBeGreaterThanOrEqual(barLayout!.paneBottom - 1);
    expect(barLayout!.barBottom).toBeLessThanOrEqual(barLayout!.viewportHeight + 1);

    // 1. Check ConceptCheck (with wide code block)
    const ccCard = page
      .getByTestId('lesson-surface-inline_cc_code_t64')
      .getByTestId('concept-check-card');
    await expect(ccCard).toBeVisible();
    await assertWidgetPresentation(ccCard, isMobile ? 44 : 40);
    await expect(ccCard.locator('.btn-primary')).toHaveCount(1);
    await expect(ccCard.getByTestId('concept-check-submit')).toHaveText('Check answer');
    await expect(ccCard.getByTestId('concept-check-ungraded-badge')).toContainText(
      "Doesn't count towards your score"
    );
    await assertNoSidewaysScrollOutsideCodeBlocks(ccCard, 'ConceptCheck');
    await assertNoBannedVisibleText(ccCard, 'ConceptCheck');

    // 2. Check 6-box ArchitectureDiagram (dag_lr rendered top-to-bottom as ONE connected flow!)
    const archWidget = page
      .getByTestId('lesson-surface-stage_arch_6box_t64')
      .getByTestId('architecture-diagram-widget');
    await expect(archWidget).toBeVisible();
    await assertWidgetPresentation(archWidget, isMobile ? 44 : 40);
    // Tutor-opened extra widgets keep their built-in title header (#87)
    await expect(archWidget.locator('h3')).toContainText('Model-Driven Agentic Loop Control Flow');

    await assertNoSidewaysScrollOutsideCodeBlocks(archWidget, 'ArchitectureDiagram (6-box)');
    await assertNoBannedVisibleText(archWidget, 'ArchitectureDiagram (6-box)');
    await expect(archWidget.locator('.btn-primary')).toHaveCount(0);
    await expect(archWidget.getByTestId('architecture-inspector')).toHaveCount(0);
    await expect(archWidget.getByTestId('architecture-inspect-hint')).toBeVisible();
    await expect(archWidget.locator('[data-testid^="ask-tutor-node-"]')).toHaveCount(0);
    await expect(archWidget.locator('[data-testid^="ask-tutor-edge-"]')).toHaveCount(0);

    // Verify top-to-bottom vertical flow across layers (y increases layer by layer)
    const layerPositions = await archWidget.evaluate((root) => {
      const box = (id: string) =>
        root.querySelector(`[data-testid="arch-node-${id}"]`)!.getBoundingClientRect();
      return {
        userGoalY: box('user_goal').y,
        loopHarnessY: box('loop_harness').y,
        stopRouterY: box('stop_router').y,
        toolRunnerY: box('tool_runner').y,
        finalOutputY: box('final_output').y,
        truncationGuardY: box('truncation_guard').y,
      };
    });
    expect(layerPositions.userGoalY).toBeLessThan(layerPositions.loopHarnessY);
    expect(layerPositions.loopHarnessY).toBeLessThan(layerPositions.stopRouterY);
    expect(layerPositions.stopRouterY).toBeLessThan(layerPositions.toolRunnerY);
    expect(layerPositions.stopRouterY).toBeLessThan(layerPositions.finalOutputY);
    expect(layerPositions.stopRouterY).toBeLessThan(layerPositions.truncationGuardY);

    // Verify back-edge is visibly different (dashed border vs solid forward edge)
    const edgeStyles = await archWidget.evaluate((root) => {
      const forward = root.querySelector('[data-edge-direction="forward"]') as HTMLElement;
      const back = root.querySelector('[data-edge-direction="back"]') as HTMLElement;
      return {
        forwardBorder: window.getComputedStyle(forward).borderTopStyle,
        backBorder: window.getComputedStyle(back).borderTopStyle,
        backText: back.innerText,
      };
    });
    expect(edgeStyles.forwardBorder).toBe('solid');
    expect(edgeStyles.backBorder).toBe('dashed');
    expect(edgeStyles.backText).toContain('Returns to Agentic Loop Harness');

    // Select a box (Tool Executor), read what it does, and press the one "Ask about this" button
    const diagramRequests: string[] = [];
    const trackDiagramRequest = (request: { resourceType(): string; url(): string }) => {
      if (['fetch', 'xhr'].includes(request.resourceType())) diagramRequests.push(request.url());
    };
    page.on('request', trackDiagramRequest);
    const toolNode = archWidget.getByTestId('arch-node-tool_runner');
    await toolNode.focus();
    await toolNode.press('Enter');
    await expect(toolNode).toBeFocused();
    await expect(archWidget.getByTestId('architecture-inspector')).toContainText('Tool Executor');
    await expect(archWidget.getByTestId('architecture-inspector-live')).toContainText('Tool Executor');
    expect(diagramRequests).toEqual([]);
    page.off('request', trackDiagramRequest);
    await assertWidgetPresentation(archWidget, isMobile ? 44 : 40);
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await expect(toolNode).toHaveCSS('outline-style', 'solid');
    await expect(archWidget.locator('[data-edge-direction="back"]').first()).toHaveCSS('border-top-style', 'dashed');
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
    await expect(archWidget.getByTestId('architecture-ask-about-selected')).toHaveText(
      'Ask about this'
    );
    await archWidget.getByTestId('architecture-ask-about-selected').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Tool Executor runs every requested tool call',
      { timeout: 10_000 }
    );

    // Move to Step 2 and open ConfigInspector + ScenarioWalkthrough via Show me another way
    if (isMobile) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4');
    if (isMobile) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await page.locator('#lesson-tutor-composer').fill('Open config and walkthrough widgets');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Opened the config inspector and walkthrough below',
      { timeout: 10_000 }
    );
    if (isMobile) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }

    // 3. Check ConfigInspector (4 file tabs + wide JSON + reference diff!)
    const cfgWidget = page
      .getByTestId('lesson-surface-stage_cfg_multi_t64')
      .getByTestId('config-inspector-widget');
    await expect(cfgWidget).toBeVisible();
    await expect(cfgWidget.locator('.btn-primary')).toHaveCount(1);
    await expect(cfgWidget.getByTestId('config-inspector-validate-btn')).toContainText(
      'Check my work'
    );
    await cfgWidget.getByTestId('config-inspector-validate-btn').click();
    await expect(cfgWidget.getByTestId('config-inspector-diagnostics')).toBeVisible({
      timeout: 5_000,
    });
    await cfgWidget.getByTestId('config-inspector-diff-toggle').click();
    await expect(cfgWidget.getByTestId('config-inspector-reference-diff')).toBeVisible();
    await assertNoSidewaysScrollOutsideCodeBlocks(cfgWidget, 'ConfigInspector');
    await assertNoBannedVisibleText(cfgWidget, 'ConfigInspector');

    // 5. Check ScenarioWalkthrough
    const scnWidget = page
      .getByTestId('lesson-surface-stage_scn_walk_t64')
      .getByTestId('scenario-walkthrough-widget');
    await expect(scnWidget).toBeVisible();
    await assertWidgetPresentation(scnWidget, isMobile ? 44 : 40);
    await expect(scnWidget.locator('.btn-primary')).toHaveCount(1);
    await expect(scnWidget.getByTestId('scenario-commit-choice')).toHaveText('Choose');
    await assertNoSidewaysScrollOutsideCodeBlocks(scnWidget, 'ScenarioWalkthrough');
    await assertNoBannedVisibleText(scnWidget, 'ScenarioWalkthrough');

    // Move to Step 3 and open SimulationLab via Show me another way
    await page.waitForTimeout(550);
    await page.getByTestId('step-next-button').click();
    await expect(page.getByTestId('step-indicator')).toHaveText('Step 3 of 4');
    if (isMobile) {
      await page.getByTestId('open-tutor-sheet-button').click();
      await expect(page.getByTestId('tutor-sheet')).toBeVisible();
    }
    await page.locator('#lesson-tutor-composer').fill('Open simulation lab widget');
    await page.getByTestId('tutor-send-button').click();
    await expect(page.getByTestId('message-assistant').last()).toContainText(
      'Opened the refund guardrails simulation below',
      { timeout: 10_000 }
    );
    if (isMobile) {
      await page.getByTestId('tutor-sheet-close').click();
      await expect(page.getByTestId('tutor-sheet')).toHaveCount(0);
    }
    const simWidget = page
      .getByTestId('lesson-surface-stage_sim_hook_t64')
      .getByTestId('simulation-lab-widget');
    await expect(simWidget).toBeVisible();
    await assertWidgetPresentation(simWidget, isMobile ? 44 : 40);
    await expect(simWidget.locator('.btn-primary')).toHaveCount(1);
    // Hook labs show only the rule settings, so their one main button checks the rules.
    await expect(simWidget.getByTestId('sim-run-config-button')).toHaveText('Check rules');
    await expect(simWidget.getByTestId('sim-step-button')).toHaveCount(0);
    await assertNoSidewaysScrollOutsideCodeBlocks(simWidget, 'SimulationLab');
    await assertNoBannedVisibleText(simWidget, 'SimulationLab');

    // Page-level zero horizontal overflow check
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);
  });
});
