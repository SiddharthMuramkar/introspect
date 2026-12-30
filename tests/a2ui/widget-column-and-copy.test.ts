import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import yaml from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';

const capturedDynamicSurfaceProps = vi.hoisted(
  () =>
    [] as Array<{
      surfaceId: string;
      surfaceTitle: string;
      hideHeader?: boolean;
      simulateRenderError?: boolean;
    }>
);

vi.mock('@/components/a2ui/DynamicA2uiSurface', () => ({
  DynamicA2uiSurface: ({
    surface,
    hideHeader,
    simulateRenderError,
  }: {
    surface: { surfaceId: string; title: string };
    hideHeader?: boolean;
    simulateRenderError?: boolean;
  }) => {
    capturedDynamicSurfaceProps.push({
      surfaceId: surface.surfaceId,
      surfaceTitle: surface.title,
      hideHeader,
      simulateRenderError,
    });
    return React.createElement('div', {
      'data-mock-surface-id': surface.surfaceId,
      'data-mock-hide-header': hideHeader ? 'true' : 'false',
    });
  },
}));

import { A2uiSurfaceHostView } from '@/components/a2ui/A2uiSurfaceHost';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { SurfaceErrorBoundary } from '@/components/a2ui/SurfaceErrorBoundary';
import { LessonQuizPanel } from '@/components/lesson/LessonQuizPanel';
import type { LessonQuizQuestionMetaDTO, PersistedSurfaceDTO } from '@/lib/contracts';
import {
  ArchitectureDiagramView,
  buildArchitectureAskTutorPrompt,
} from '@/components/a2ui/widgets/ArchitectureDiagram';
import { ConceptCheckView } from '@/components/a2ui/widgets/ConceptCheck';
import {
  buildConfigAskTutorPrompt,
  ConfigInspectorView,
} from '@/components/a2ui/widgets/ConfigInspector';
import { DebriefSummaryView } from '@/components/a2ui/widgets/DebriefSummary';
import {
  buildScenarioDiscussTradeoffsPrompt,
  ScenarioWalkthroughView,
} from '@/components/a2ui/widgets/ScenarioWalkthrough';
import { SimulationLabView } from '@/components/a2ui/widgets/SimulationLab';
import {
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileDebriefSummarySurface,
  compileScenarioWalkthroughSurface,
  compileSimulationLabSurface,
} from '@/lib/a2ui/server-compiler';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import {
  DEBRIEF_SERVER_BUILT_NOTICE,
  DEBRIEF_UNGRADED_DRILLS_NOTE,
  type DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const VIEW_BY_COMPONENT: Record<string, React.ComponentType<{ context: ComponentContext }>> = {
  SimulationLab: SimulationLabView,
  ConceptCheck: ConceptCheckView,
  ConfigInspector: ConfigInspectorView,
  ArchitectureDiagram: ArchitectureDiagramView,
  ScenarioWalkthrough: ScenarioWalkthroughView,
  DebriefSummary: DebriefSummaryView,
};

function renderCompiledSurfaceHtml(
  compiled: {
    surfaceId: string;
    createSurfaceMessage: Record<string, unknown>;
  },
  options?: { hideHeader?: boolean; hideInlineSources?: boolean }
): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(compiled.surfaceId);
    expect(model, `Surface ${compiled.surfaceId} failed to load into MessageProcessor`).toBeDefined();
    const ctx = new ComponentContext(model!, 'root');
    const componentName = ctx.componentModel.type;
    const View = VIEW_BY_COMPONENT[componentName];
    expect(View, `Unknown widget component type: ${componentName}`).toBeDefined();

    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
            ...(options?.hideHeader !== undefined ? { hideHeader: options.hideHeader } : {}),
            ...(options?.hideInlineSources !== undefined
              ? { hideInlineSources: options.hideInlineSources }
              : {}),
          },
        },
        React.createElement(View, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

function stripTagsToVisibleText(html: string): string {
  return html
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function countPrimaryButtons(html: string): number {
  const matches = html.match(/<button\b[^>]*class="[^"]*\bbtn-primary\b[^"]*"/g);
  return matches ? matches.length : 0;
}

function makeInternalSurface(params: {
  surfaceId: string;
  widgetKind: ProductionSurfaceRowInternal['widgetKind'];
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  state: Record<string, unknown>;
  serverSecrets?: Record<string, unknown> | null;
}): ProductionSurfaceRowInternal {
  return {
    sessionId: 'sess_test',
    surfaceId: params.surfaceId,
    widgetKind: params.widgetKind,
    placement: 'stage',
    title: params.title,
    publicSnapshot: params.createSurfaceMessage,
    state: params.state,
    serverSecrets: params.serverSecrets ?? null,
    revision: 1,
    isActiveStageTab: true,
    displayOrder: 0,
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
  };
}

function assertNoBannedText(label: string, html: string): void {
  const visibleText = stripTagsToVisibleText(html);
  const rules = checkLearnerStringForBannedTerms({
    text: visibleText,
    followedByInterpolation: false,
  });
  expect(
    rules,
    `${label} rendered banned learner text (${rules.join(', ')}): ${visibleText}`
  ).toEqual([]);
}

describe('Ticket #64 — Every Interactive Widget fits the column and speaks to learners', () => {
  it('SimulationLab renders config-only lab for hook_lifecycle ("Check rules") and declarative stepper ("What happens next?" / "Run event") for agentic_loop, with 1 main button and clean learner copy', () => {
    const compiledHook = compileSimulationLabSurface({
      surfaceId: 'sim_hook_copy',
      archetype: 'hook_lifecycle',
      title: 'Support Agent Refund Guardrails',
    });

    const hookHtml = renderCompiledSurfaceHtml(compiledHook);
    const hookText = stripTagsToVisibleText(hookHtml);

    assertNoBannedText('SimulationLab hook_lifecycle (initial)', hookHtml);
    expect(hookText).toContain('Configure hook policy rules');
    expect(hookText).toContain('Check rules');
    expect(hookText).toContain('Notes');
    expect(hookHtml).not.toContain('data-testid="simulation-machine-panel"');
    expect(hookText).not.toContain('What happens next?');
    expect(hookText).not.toContain('Evaluate hook rules ($0)');
    expect(hookHtml).not.toContain('data-testid="simulation-archetype-badge"');
    expect(hookHtml).not.toContain('data-testid="deterministic-zero-cost-badge"');
    expect(countPrimaryButtons(hookHtml)).toBe(1);

    // Running hook_lifecycle config evaluation via real RPC handler keeps copy clean & 1 primary button
    const hookRpcOut = executeDeterministicRpcHandler({
      fn: 'stepSimulation',
      submissionId: 'sub_sim_hook_copy_1',
      surface: makeInternalSurface({
        surfaceId: compiledHook.surfaceId,
        widgetKind: 'simulation_lab',
        title: compiledHook.title,
        createSurfaceMessage: compiledHook.createSurfaceMessage,
        state: compiledHook.state,
      }),
      args: {
        action: 'run_config',
        config: {
          requireIdentityGate: true,
          postToolUseNormalize: true,
          refundThresholdUsd: 500,
          preToolUseAction: 'deny_and_escalate',
          handoffFields: {
            customerId: true,
            rootCause: true,
            refundAmount: true,
            recommendedAction: true,
          },
          learnerNotes: '',
        },
      },
    });
    expect((hookRpcOut.result as { passed?: boolean }).passed).toBe(true);
    const hookEvaluatedHtml = renderCompiledSurfaceHtml({
      surfaceId: compiledHook.surfaceId,
      createSurfaceMessage: hookRpcOut.nextCreateSurfaceMessage,
    });
    assertNoBannedText('SimulationLab hook_lifecycle (evaluated)', hookEvaluatedHtml);
    expect(countPrimaryButtons(hookEvaluatedHtml)).toBe(1);

    // Declarative step-through archetype (agentic_loop) uses plain labels: "What happens next?", "Run event", "Notes"
    const compiledLoop = compileSimulationLabSurface({
      surfaceId: 'sim_loop_copy',
      archetype: 'agentic_loop',
      title: 'Agentic Loop Stop-Reason Explorer',
    });
    const loopHtml = renderCompiledSurfaceHtml(compiledLoop);
    const loopText = stripTagsToVisibleText(loopHtml);

    assertNoBannedText('SimulationLab agentic_loop (initial)', loopHtml);
    expect(loopText).toContain('What happens next?');
    expect(loopText).toContain('Run event');
    expect(loopHtml).toMatch(/data-testid="sim-step-button"[^>]*>Run event<\/button>/);
    expect(loopText).toContain('Notes');
    expect(loopText).not.toContain('Step simulation');
    expect(loopText).not.toContain('Next transition event');
    expect(loopText).not.toContain('Your lab notes');
    expect(loopHtml).not.toContain('data-testid="simulation-archetype-badge"');
    expect(loopHtml).not.toContain('data-testid="deterministic-zero-cost-badge"');
    expect(countPrimaryButtons(loopHtml)).toBe(1);

    const loopRpcOut = executeDeterministicRpcHandler({
      fn: 'stepSimulation',
      submissionId: 'sub_sim_loop_copy_1',
      surface: makeInternalSurface({
        surfaceId: compiledLoop.surfaceId,
        widgetKind: 'simulation_lab',
        title: compiledLoop.title,
        createSurfaceMessage: compiledLoop.createSurfaceMessage,
        state: compiledLoop.state,
      }),
      args: { action: 'step', event: 'send_user_request' },
    });
    const steppedHtml = renderCompiledSurfaceHtml({
      surfaceId: compiledLoop.surfaceId,
      createSurfaceMessage: loopRpcOut.nextCreateSurfaceMessage,
    });
    assertNoBannedText('SimulationLab agentic_loop (after step)', steppedHtml);
    expect(countPrimaryButtons(steppedHtml)).toBe(1);
  });

  it('ConceptCheck shows "Check answer" and "Doesn\'t count towards your score", removes $0/Mastery jargon, and has 1 main button', () => {
    const compiled = compileConceptCheckSurface({
      surfaceId: 'cc_copy',
      checkId: 'chk_copy',
      checkKind: 'single_choice',
      prompt: 'Which field tells the loop whether to call a tool or finish?',
      examDomain: 'D1',
      taskStatement: '1.1',
      codeSnippet: 'if (response.stop_reason === "tool_use") { /* run tools */ }',
      options: [
        { id: 'opt_alpha1', label: 'response.stop_reason', detail: 'HIDDEN_PRE_SUBMIT_DETAIL_ALPHA' },
        { id: 'opt_beta22', label: 'response.usage.output_tokens', detail: 'HIDDEN_PRE_SUBMIT_DETAIL_BETA' },
      ],
      answerKey: 'opt_alpha1',
      rationale: 'Inspecting stop_reason tells your code when Claude expects tool results versus finishing.',
      citationIndices: [],
    });

    const html = renderCompiledSurfaceHtml(compiled);
    const text = stripTagsToVisibleText(html);

    assertNoBannedText('ConceptCheck (unanswered)', html);
    expect(text).toContain('Quick check');
    expect(text).toContain("Doesn't count towards your score");
    expect(text).toContain('Check answer');
    expect(text).not.toContain('HIDDEN_PRE_SUBMIT_DETAIL_ALPHA');
    expect(text).not.toContain('HIDDEN_PRE_SUBMIT_DETAIL_BETA');
    expect(text).not.toContain('Excluded from Mastery');
    expect(text).not.toContain('Check answer ($0)');
    expect(countPrimaryButtons(html)).toBe(1);

    // Grading still works identically via RPC and remains clean
    const rpcOut = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      submissionId: 'sub_cc_copy_1',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        widgetKind: 'concept_check',
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: { selectedOptionId: 'opt_alpha1' },
    });
    const gradedHtml = renderCompiledSurfaceHtml({
      surfaceId: compiled.surfaceId,
      createSurfaceMessage: rpcOut.nextCreateSurfaceMessage,
    });
    const gradedText = stripTagsToVisibleText(gradedHtml);
    assertNoBannedText('ConceptCheck (graded)', gradedHtml);
    expect(gradedText).toContain('Correct.');
    expect(gradedText).toContain('Exam objective 1.1');
    expect(gradedText).not.toContain('Task Statement 1.1');
    expect(gradedText).not.toContain('Excluded from Mastery');
  });

  it('ConfigInspector shows "Check my work", removes $0/deterministic badges, wraps file tabs (no horizontal scroll), and has 1 main button', () => {
    const compiled = compileConfigInspectorSurface({
      surfaceId: 'cfg_copy',
      title: 'MCP Server Configuration',
      subtitle: 'Keep API keys out of committed config files.',
      configFormat: 'mcp_json',
      tabs: [
        {
          id: 'mcp',
          label: '.mcp.json',
          path: '.mcp.json',
          format: 'mcp_json',
          language: 'json',
          content: JSON.stringify(
            { mcpServers: { billing: { command: 'npx', env: { API_KEY: 'sk-ant-hardcoded-123456' } } } },
            null,
            2
          ),
          referenceContent: JSON.stringify(
            { mcpServers: { billing: { command: 'npx', env: { API_KEY: '${API_KEY}' } } } },
            null,
            2
          ),
        },
        {
          id: 'hooks',
          label: '.claude/hooks.json',
          path: '.claude/hooks.json',
          format: 'hooks_json',
          language: 'json',
          content: JSON.stringify({
            hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo ok' }] }] },
          }),
        },
        {
          id: 'claude',
          label: 'CLAUDE.md',
          path: 'CLAUDE.md',
          format: 'claude_md',
          language: 'markdown',
          content: '# Project Memory\nKeep rules concise.',
        },
      ],
    });

    const html = renderCompiledSurfaceHtml(compiled);
    const text = stripTagsToVisibleText(html);

    assertNoBannedText('ConfigInspector (initial)', html);
    expect(text).toContain('Check my work');
    expect(text).not.toContain('Validate config');
    expect(html).not.toContain('data-testid="config-inspector-zero-cost-badge"');
    expect(countPrimaryButtons(html)).toBe(1);

    // File tab bar wraps cleanly instead of scrolling sideways
    const tabListMatch = html.match(/data-testid="config-inspector-file-tabs"[^>]*class="([^"]+)"/);
    expect(tabListMatch?.[1]).toContain('flex-wrap');
    expect(tabListMatch?.[1]).not.toContain('overflow-x-auto');

    // Reference solutions stay strictly in serverSecrets, never in public state/HTML
    expect(compiled.state.referenceFiles).toBeUndefined();
    expect(compiled.serverSecrets?.referenceFiles?.mcp).toContain('${API_KEY}');
    expect(html).not.toContain('${API_KEY}');

    // Run real validateConfig RPC (including HOOKS_NON_DETERMINISTIC_PRETOOL!) and verify zero banned text rendered
    const rpcOut = executeDeterministicRpcHandler({
      fn: 'validateConfig',
      submissionId: 'sub_cfg_copy_1',
      surface: makeInternalSurface({
        surfaceId: compiled.surfaceId,
        widgetKind: 'config_inspector',
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      }),
      args: {
        files: {
          mcp: JSON.stringify({ mcpServers: { billing: { command: 'npx', env: { API_KEY: 'sk-ant-hardcoded-123456' } } } }),
          hooks: JSON.stringify({
            hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo ok' }] }] },
          }),
        },
      },
    });
    const validatedHtml = renderCompiledSurfaceHtml({
      surfaceId: compiled.surfaceId,
      createSurfaceMessage: rpcOut.nextCreateSurfaceMessage,
    });
    assertNoBannedText('ConfigInspector (with diagnostics)', validatedHtml);
    expect(validatedHtml).toContain('data-code="HOOKS_NON_DETERMINISTIC_PRETOOL"');
    expect((rpcOut.result as { referenceDiff?: unknown[] }).referenceDiff?.length).toBeGreaterThan(0);
  });

  it('ScenarioWalkthrough shows "Choose", removes $0/deterministic badge and "Stage" label, and has 1 main button', () => {
    const compiled = compileScenarioWalkthroughSurface({
      surfaceId: 'scn_copy',
      title: 'Refund Approval Policy',
      stages: [
        {
          stageId: 'step_1',
          title: 'Over-limit refund',
          prompt: 'A customer asks for a $640 refund, above the $500 limit.',
          choices: [
            {
              choiceId: 'block_and_escalate',
              label: 'Block the refund in a PreToolUse hook and hand off to a person',
              consequence: 'The payout is stopped before it runs.',
              riskLevel: 'low',
              nextStageId: null,
            },
            {
              choiceId: 'prompt_only',
              label: 'Remind the model in the system prompt',
              consequence: 'The model may still approve the over-limit refund.',
              riskLevel: 'high',
              nextStageId: null,
            },
          ],
        },
      ],
    });

    const html = renderCompiledSurfaceHtml(compiled);
    const text = stripTagsToVisibleText(html);

    assertNoBannedText('ScenarioWalkthrough', html);
    expect(compiled.state.stages).toBeUndefined();
    expect(compiled.state.currentStage).toBeDefined();
    expect(compiled.serverSecrets.stages).toHaveLength(1);
    expect(html).not.toContain('The payout is stopped before it runs.');
    expect(text).toContain('Choose');
    expect(text).not.toContain('Commit choice');
    expect(text).not.toMatch(/\bStage 1 of 1\b/);
    expect(countPrimaryButtons(html)).toBe(1);
  });

  it('ArchitectureDiagram renders real 6-box dag_lr & sequence flows top-to-bottom, marks back-edges visibly distinct, removes layout/$0 badges, and has ONE "Ask about this" main button', () => {
    type ArchInput = Parameters<typeof compileArchitectureDiagramSurface>[0];
    const loopYaml: {
      title: string;
      subtitle: string;
      layout: 'dag_lr' | 'dag_tb' | 'sequence';
      nodes: NonNullable<ArchInput['nodes']>;
      edges: NonNullable<ArchInput['edges']>;
    } = {
      title: 'Model-Driven Agentic Loop Control Flow',
      subtitle: 'How stop_reason drives tool runs, clean endings, and cut-off replies',
      layout: 'dag_tb',
      nodes: [
        {
          id: 'user_goal',
          label: 'User Request',
          role: 'user',
          detail: 'Initial task prompt appended to messages history.',
        },
        {
          id: 'loop_harness',
          label: 'Agentic Loop Harness',
          role: 'agent',
          detail: 'Your program managing message history, tool definitions, and the safety round cap.',
        },
        {
          id: 'claude_model',
          label: 'Claude (Messages API)',
          role: 'agent',
          detail: 'Reads message history and tools, then replies with stop_reason and content blocks.',
        },
        {
          id: 'stop_router',
          label: 'stop_reason Evaluator',
          role: 'policy',
          detail: 'Code branch checking response.stop_reason: tool_use, end_turn, or max_tokens.',
        },
        {
          id: 'tool_runner',
          label: 'Tool Executor',
          role: 'tool',
          detail: 'Runs requested tools and bundles matched results for the next user turn.',
        },
        {
          id: 'final_output',
          label: 'Final Response',
          role: 'user',
          detail: 'Returned to the user only when stop_reason is end_turn.',
        },
        {
          id: 'truncation_guard',
          label: 'Truncation Handler',
          role: 'agent',
          detail: 'Handles cut-off max_tokens replies without running a cut-off tool request.',
        },
      ],
      edges: [
        { from: 'user_goal', to: 'loop_harness', label: 'Append user prompt', kind: 'data' },
        { from: 'loop_harness', to: 'claude_model', label: 'Send messages + tools', kind: 'data' },
        { from: 'claude_model', to: 'stop_router', label: 'Return stop_reason + blocks', kind: 'data' },
        { from: 'stop_router', to: 'tool_runner', label: "stop_reason === 'tool_use'", kind: 'data' },
        { from: 'tool_runner', to: 'loop_harness', label: 'Append tool_result(tool_use_id)', kind: 'data' },
        { from: 'stop_router', to: 'final_output', label: "stop_reason === 'end_turn'", kind: 'data' },
        { from: 'stop_router', to: 'truncation_guard', label: "stop_reason === 'max_tokens'", kind: 'data' },
      ],
    };

    const compiledDag = compileArchitectureDiagramSurface({
      surfaceId: 'arch_loop_6box',
      title: loopYaml.title,
      subtitle: loopYaml.subtitle,
      layout: loopYaml.layout,
      nodes: loopYaml.nodes,
      edges: loopYaml.edges,
    });

    const dagHtml = renderCompiledSurfaceHtml(compiledDag);
    const dagText = stripTagsToVisibleText(dagHtml);

    // No layout or $0 badges
    expect(dagHtml).not.toContain('data-testid="architecture-layout"');
    expect(dagText).not.toContain('DAG');
    expect(dagText).not.toContain('Read-only');
    expect(dagText).not.toContain('$0');

    // No horizontal scroll wrapper
    expect(dagHtml).not.toContain('overflow-x-auto');
    expect(dagHtml).not.toContain('min-w-max');

    // Reads top-to-bottom as one connected flow with all 6 boxes present
    expect(dagHtml).toContain('data-flow-direction="top-to-bottom"');
    for (const node of loopYaml.nodes) {
      expect(dagHtml).toContain(`data-testid="arch-node-${node.id}"`);
    }

    // Forward edges and back-edges are both selectable, with direction identified for learners
    expect(dagHtml).toContain('data-edge-direction="forward"');
    expect(dagHtml).toContain('data-edge-direction="back"');
    expect(dagHtml).toMatch(/<button[^>]+data-edge-direction="back"/);
    expect(dagText).toContain('Returns to');

    // Nothing is selected yet: one line of help, no inspector, and no filled button competing with Next step
    expect(dagHtml).not.toContain('data-testid="ask-tutor-node-');
    expect(dagHtml).not.toContain('data-testid="ask-tutor-edge-');
    expect(dagHtml).not.toContain('data-testid="architecture-inspector"');
    expect(dagHtml).not.toContain('data-testid="architecture-ask-about-selected"');
    expect(dagText).toContain('Press any box or arrow to see what it does.');
    expect(countPrimaryButtons(dagHtml)).toBe(0);

    // Also verify sequence layout (inline fixture: no Lesson uses `layout: sequence` today)
    const seqYaml: typeof loopYaml = {
      title: 'Check before a replacement ships',
      subtitle: 'A hook blocks the call until the customer is verified',
      layout: 'sequence',
      nodes: [
        { id: 'customer', label: 'Customer', role: 'user', detail: 'Asks for a replacement.' },
        { id: 'agent', label: 'Claims agent', role: 'agent', detail: 'Calls the tools.' },
        { id: 'gate', label: 'Hook', role: 'hook', detail: 'Looks for a passed check.' },
        { id: 'verify', label: 'verify_serial_owner', role: 'tool', detail: 'Confirms the owner.' },
        { id: 'specialist', label: 'Specialist', role: 'human', detail: 'Decides costly claims.' },
      ],
      edges: [
        { from: 'customer', to: 'agent', label: 'Ask for a replacement', kind: 'data' },
        { from: 'agent', to: 'gate', label: 'Try ship_replacement', kind: 'data' },
        { from: 'gate', to: 'agent', label: 'Verify the owner first', kind: 'deny' },
        { from: 'agent', to: 'verify', label: 'Check serial SN-8841', kind: 'allow' },
        { from: 'agent', to: 'specialist', label: 'Pass on a costly claim', kind: 'escalate' },
      ],
    };
    const compiledSeq = compileArchitectureDiagramSurface({
      surfaceId: 'arch_seq_gate',
      title: seqYaml.title,
      subtitle: seqYaml.subtitle,
      layout: seqYaml.layout,
      nodes: seqYaml.nodes,
      edges: seqYaml.edges,
    });
    const seqHtml = renderCompiledSurfaceHtml(compiledSeq);
    assertNoBannedText('ArchitectureDiagram (sequence)', seqHtml);
    expect(seqHtml).toContain('data-flow-direction="top-to-bottom"');
    expect(seqHtml).toContain('data-edge-direction="forward"');
    expect(seqHtml).toContain('data-edge-direction="back"');
    expect(stripTagsToVisibleText(seqHtml)).toContain('returns earlier');
    expect(seqHtml).not.toContain('data-testid="ask-tutor-node-');
    expect(seqHtml).not.toContain('data-testid="ask-tutor-edge-');
    expect(seqHtml).not.toContain('data-testid="architecture-ask-about-selected"');
    expect(stripTagsToVisibleText(seqHtml)).toContain('Press any box or step to see what it does.');
    expect(countPrimaryButtons(seqHtml)).toBe(0);
  });

  it('DebriefSummary (with MockTriagePanel) has zero banned strings ($0, TS 1., deterministic, archetype)', () => {
    const summaryDto: DebriefSummaryDTO = {
      attemptId: 'att_copy_1',
      formId: 'mock-1',
      formKind: 'mock_exam',
      formTitle: 'Mock Exam 1',
      topicId: null,
      topicTitle: null,
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      submittedAt: '2026-12-25T00:00:00Z',
      gradedAt: '2026-12-25T00:00:00Z',
      overallScore: {
        accuracyPct: 75,
        correctCount: 45,
        totalItems: 60,
        missedCount: 15,
        unansweredCount: 0,
        flaggedCount: 2,
        elapsedSeconds: 3600,
        isPerfectScore: false,
      },
      masteryDelta: {
        appliesToMastery: false,
        topic: null,
        examDomain: null,
      },
      topicBreakdown: [],
      taskStatementBreakdown: [
        {
          taskStatementId: '1.1',
          topicId: 'topic-1-1',
          domainId: 'd1',
          title: 'Design and implement agentic loops',
          correct: 2,
          total: 4,
          accuracyPct: 50,
          belowThreshold: true,
        },
      ],
      itemChips: [
        {
          itemPosition: 0,
          questionNumber: 1,
          itemId: 'item_1',
          primaryTaskStatementId: '1.1',
          selectedDisplayLetter: 'B',
          correctDisplayLetter: 'A',
          isCorrect: false,
          isUnanswered: false,
          flagged: true,
          stemPreview: 'Which field signals tool execution?',
          scenarioId: 'sc_1',
          scenarioNumber: 1,
        },
      ],
      recommendedLessons: [],
      resultsUrl: '/attempts/att_copy_1/results',
      topicUrl: null,
      ungradedDrillsNote: DEBRIEF_UNGRADED_DRILLS_NOTE,
      serverBuiltNotice: DEBRIEF_SERVER_BUILT_NOTICE,
      mockSummary: {
        stableFormId: 'mock-1',
        attemptKind: 'first_attempt',
        isFirstAttempt: true,
        isPractice: false,
        autoSubmittedOnExpiry: false,
        domainBreakdown: [],
        scenarioBreakdown: [
          {
            scenarioId: 'sc_1',
            scenarioNumber: 1,
            title: 'Customer Support Refund Agent',
            archetype: 'A1',
            correct: 10,
            total: 15,
            missed: 5,
            accuracyPct: 66.7,
          },
        ],
        reviewSuggestionsRaised: [
          {
            taskStatementId: '1.1',
            title: 'Design and implement agentic loops',
            topicId: 'topic-1-1',
            topicTitle: 'Agentic Loops',
            topicHref: '/topics/topic-1-1',
            domainId: 'd1',
            correct: 2,
            total: 4,
            accuracyPct: 50,
            action: 'raised',
          },
        ],
        reviewSuggestionsCleared: [],
        topGapCluster: {
          label: 'D1 · Exam objective 1.1',
          summary: '2 missed questions concentrated in Exam objective 1.1 (2/4 missed, 50%).',
          primaryDomainId: 'd1',
          primaryDomainCode: 'D1',
          primaryDomainTitle: 'Agentic Architecture & Orchestration',
          missedInCluster: 2,
          totalInCluster: 4,
          taskStatements: [
            {
              taskStatementId: '1.1',
              title: 'Design and implement agentic loops',
              domainId: 'd1',
              domainCode: 'D1',
              topicId: 'topic-1-1',
              topicHref: '/topics/topic-1-1',
              correct: 2,
              total: 4,
              missed: 2,
              accuracyPct: 50,
            },
          ],
          itemPositions: [0],
        },
        preloadedItemPositions: [0],
        lazyLoadAvailableCount: 59,
      },
    };

    const compiled = compileDebriefSummarySurface(summaryDto);
    const html = renderCompiledSurfaceHtml(compiled);
    const text = stripTagsToVisibleText(html);

    assertNoBannedText('DebriefSummary', html);
    expect(text).toContain('Back to results');
    expect(text).not.toContain('Back to $0 Results');
    expect(text).not.toMatch(/\bTS 1\.1\b/);
    expect(text).not.toContain('A1');
    // Keeps DebriefWorkspace single primary CTA invariant intact (0 .btn-primary inside DebriefSummary)
    expect(countPrimaryButtons(html)).toBe(0);
  });
});

describe('Ticket #87 — hideHeader hides authored step widget titles/subtitles without leaks while keeping default titles for Debriefs and Tutor widgets', () => {
  const HIDDEN_TITLE = 'SECRET_STEP_WIDGET_TITLE_87';
  const HIDDEN_SUBTITLE = 'SECRET_STEP_WIDGET_SUBTITLE_87';

  afterEach(() => {
    capturedDynamicSurfaceProps.length = 0;
  });

  it('ArchitectureDiagram hides title/subtitle with scanner-safe region labels and strips hidden title from Ask-Tutor prompts', () => {
    const compiledFlow = compileArchitectureDiagramSurface({
      surfaceId: 'arch_hide_flow',
      title: HIDDEN_TITLE,
      subtitle: HIDDEN_SUBTITLE,
      layout: 'dag_lr',
      nodes: [
        { id: 'n1', label: 'Coordinator', role: 'agent', detail: 'Dispatches work.' },
        { id: 'n2', label: 'Subagent', role: 'subagent', detail: 'Runs subtask.' },
      ],
      edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'Brief', kind: 'data' }],
    });

    const hiddenFlowHtml = renderCompiledSurfaceHtml(compiledFlow, { hideHeader: true });
    assertNoBannedText('ArchitectureDiagram flow (hideHeader=true)', hiddenFlowHtml);
    expect(hiddenFlowHtml).not.toContain('<h3');
    expect(hiddenFlowHtml).not.toContain(HIDDEN_TITLE);
    expect(hiddenFlowHtml).not.toContain(HIDDEN_SUBTITLE);
    expect(hiddenFlowHtml).toContain('role="region"');
    expect(hiddenFlowHtml).toContain('aria-label="Flow diagram"');

    // Default (hideHeader omitted) keeps title and subtitle
    const visibleFlowHtml = renderCompiledSurfaceHtml(compiledFlow);
    expect(visibleFlowHtml).toContain(`<h3`);
    expect(visibleFlowHtml).toContain(HIDDEN_TITLE);
    expect(visibleFlowHtml).toContain(HIDDEN_SUBTITLE);

    const compiledSeq = compileArchitectureDiagramSurface({
      surfaceId: 'arch_hide_seq',
      title: HIDDEN_TITLE,
      subtitle: HIDDEN_SUBTITLE,
      layout: 'sequence',
      participants: [
        { id: 'p1', label: 'Caller', role: 'user' },
        { id: 'p2', label: 'Hook', role: 'hook' },
      ],
      messages: [{ id: 'm1', from: 'p1', to: 'p2', label: 'Check refund', kind: 'data' }],
    });
    const hiddenSeqHtml = renderCompiledSurfaceHtml(compiledSeq, { hideHeader: true });
    assertNoBannedText('ArchitectureDiagram sequence (hideHeader=true)', hiddenSeqHtml);
    expect(hiddenSeqHtml).not.toContain('<h3');
    expect(hiddenSeqHtml).not.toContain(HIDDEN_TITLE);
    expect(hiddenSeqHtml).not.toContain(HIDDEN_SUBTITLE);
    expect(hiddenSeqHtml).toContain('role="region"');
    expect(hiddenSeqHtml).toContain('aria-label="Sequence diagram"');

    // Prompt builders omit `In "${title}", ` when hideHeader is true and keep it when false
    const nodePromptHidden = buildArchitectureAskTutorPrompt({
      kind: 'node',
      title: HIDDEN_TITLE,
      hideHeader: true,
      label: 'Coordinator',
      role: 'Agent',
    });
    expect(nodePromptHidden).toBe(
      'Explain the role of Coordinator (Agent) and how it fits into this flow.'
    );
    expect(nodePromptHidden).not.toContain(HIDDEN_TITLE);

    const nodePromptVisible = buildArchitectureAskTutorPrompt({
      kind: 'node',
      title: HIDDEN_TITLE,
      hideHeader: false,
      label: 'Coordinator',
      role: 'Agent',
    });
    expect(nodePromptVisible).toContain(`In "${HIDDEN_TITLE}", explain the role of Coordinator`);

    const msgPromptHidden = buildArchitectureAskTutorPrompt({
      kind: 'message',
      title: HIDDEN_TITLE,
      hideHeader: true,
      fromLabel: 'Coordinator',
      toLabel: 'Subagent',
      label: 'Brief',
    });
    expect(msgPromptHidden).toBe(
      'Explain the step from Coordinator to Subagent ("Brief") and why it happens here.'
    );
    expect(msgPromptHidden).not.toContain(HIDDEN_TITLE);

    const msgPromptVisible = buildArchitectureAskTutorPrompt({
      kind: 'message',
      title: HIDDEN_TITLE,
      hideHeader: false,
      fromLabel: 'Coordinator',
      toLabel: 'Subagent',
      label: 'Brief',
    });
    expect(msgPromptVisible).toContain(`In "${HIDDEN_TITLE}", explain the step from Coordinator`);
  });

  it('ConfigInspector hides title/subtitle, strips title from tablist aria-label & Ask-Tutor prompts, and adds Configuration files region', () => {
    const compiled = compileConfigInspectorSurface({
      surfaceId: 'cfg_hide',
      title: HIDDEN_TITLE,
      subtitle: HIDDEN_SUBTITLE,
      configFormat: 'mcp_json',
      tabs: [
        {
          id: 'mcp',
          label: '.mcp.json',
          path: '.mcp.json',
          format: 'mcp_json',
          language: 'json',
          content: '{"mcpServers":{}}',
        },
      ],
    });

    const hiddenHtml = renderCompiledSurfaceHtml(compiled, { hideHeader: true });
    assertNoBannedText('ConfigInspector (hideHeader=true)', hiddenHtml);
    expect(hiddenHtml).not.toContain('<h3');
    expect(hiddenHtml).not.toContain(HIDDEN_TITLE);
    expect(hiddenHtml).not.toContain(HIDDEN_SUBTITLE);
    expect(hiddenHtml).toContain('role="region"');
    expect(hiddenHtml).toContain('aria-label="Configuration files"');
    expect(hiddenHtml).toMatch(/role="tablist"[^>]*aria-label="Configuration files"/);

    // Default keeps title, subtitle, and titled tablist label
    const visibleHtml = renderCompiledSurfaceHtml(compiled);
    expect(visibleHtml).toContain(HIDDEN_TITLE);
    expect(visibleHtml).toContain(HIDDEN_SUBTITLE);
    expect(visibleHtml).toContain(`aria-label="${HIDDEN_TITLE} configuration files"`);

    const filePromptHidden = buildConfigAskTutorPrompt({
      title: HIDDEN_TITLE,
      hideHeader: true,
      targetFile: '.mcp.json',
      formatLabel: '.mcp.json',
      diagnosticCount: 2,
    });
    expect(filePromptHidden).toMatch(/^Review \.mcp\.json/);
    expect(filePromptHidden).not.toContain(HIDDEN_TITLE);

    const diagPromptHidden = buildConfigAskTutorPrompt({
      title: HIDDEN_TITLE,
      hideHeader: true,
      targetFile: '.mcp.json',
      formatLabel: '.mcp.json',
      diagnosticCount: 1,
      diag: {
        severity: 'error',
        code: 'MCP_JSON_HARDCODED_SECRET',
        filePath: '.mcp.json',
        line: 5,
        message: 'Hardcoded secret',
      },
    });
    expect(diagPromptHidden).toMatch(/^Help me fix error MCP_JSON_HARDCODED_SECRET/);
    expect(diagPromptHidden).not.toContain(HIDDEN_TITLE);

    const diagPromptVisible = buildConfigAskTutorPrompt({
      title: HIDDEN_TITLE,
      hideHeader: false,
      targetFile: '.mcp.json',
      formatLabel: '.mcp.json',
      diagnosticCount: 1,
      diag: {
        severity: 'error',
        code: 'MCP_JSON_HARDCODED_SECRET',
        filePath: '.mcp.json',
        line: 5,
        message: 'Hardcoded secret',
      },
    });
    expect(diagPromptVisible).toContain(`In "${HIDDEN_TITLE}", help me fix`);
  });

  it('ScenarioWalkthrough hides title/subtitle, keeps scenario-stage-progress visible, adds Scenario walkthrough region, and strips title from trade-offs prompts', () => {
    const compiled = compileScenarioWalkthroughSurface({
      surfaceId: 'scn_hide',
      title: HIDDEN_TITLE,
      subtitle: HIDDEN_SUBTITLE,
      stages: [
        {
          stageId: 's1',
          title: 'Decision 1',
          prompt: 'Pick a guardrail.',
          choices: [
            {
              choiceId: 'c1',
              label: 'Use PreToolUse hook',
              consequence: 'Refund blocked.',
              riskLevel: 'low',
              nextStageId: null,
            },
            {
              choiceId: 'c2',
              label: 'Add prompt reminder',
              consequence: 'Refund still ran.',
              riskLevel: 'high',
              nextStageId: null,
            },
          ],
        },
      ],
    });

    const hiddenHtml = renderCompiledSurfaceHtml(compiled, { hideHeader: true });
    assertNoBannedText('ScenarioWalkthrough (hideHeader=true)', hiddenHtml);
    expect(hiddenHtml).not.toContain('<h3');
    expect(hiddenHtml).not.toContain(HIDDEN_TITLE);
    expect(hiddenHtml).not.toContain(HIDDEN_SUBTITLE);
    expect(hiddenHtml).toContain('data-testid="scenario-stage-progress"');
    expect(hiddenHtml).toContain('Decision 1 of 1');
    expect(hiddenHtml).toContain('role="region"');
    expect(hiddenHtml).toContain('aria-label="Scenario walkthrough"');

    // Default keeps title & subtitle
    const visibleHtml = renderCompiledSurfaceHtml(compiled);
    expect(visibleHtml).toContain(HIDDEN_TITLE);
    expect(visibleHtml).toContain(HIDDEN_SUBTITLE);

    const activePromptHidden = buildScenarioDiscussTradeoffsPrompt({
      title: HIDDEN_TITLE,
      hideHeader: true,
      currentStageTitle: 'Decision 1',
    });
    expect(activePromptHidden).toBe(
      'Help me evaluate the trade-offs of the available options in Decision 1.'
    );
    expect(activePromptHidden).not.toContain(HIDDEN_TITLE);

    const historyPromptHidden = buildScenarioDiscussTradeoffsPrompt({
      title: HIDDEN_TITLE,
      hideHeader: true,
      latest: {
        choiceLabel: 'Use PreToolUse hook',
        stageTitle: 'Decision 1',
        consequence: 'Refund blocked.',
      },
    });
    expect(historyPromptHidden).toMatch(/^Let's discuss the architectural trade-offs/);
    expect(historyPromptHidden).not.toContain(HIDDEN_TITLE);

    const historyPromptVisible = buildScenarioDiscussTradeoffsPrompt({
      title: HIDDEN_TITLE,
      hideHeader: false,
      latest: {
        choiceLabel: 'Use PreToolUse hook',
        stageTitle: 'Decision 1',
        consequence: 'Refund blocked.',
      },
    });
    expect(historyPromptVisible).toContain(`In "${HIDDEN_TITLE}", let's discuss`);
  });

  it('SimulationLab hides title while keeping scenarioSummary visible, adds Simulation region, and labels the step button "Run event"', () => {
    const SUMMARY_BRIEF = 'Step through Messages API stop_reason transitions safely.';
    const compiled = compileSimulationLabSurface({
      surfaceId: 'sim_hide',
      archetype: 'agentic_loop',
      title: HIDDEN_TITLE,
      scenarioSummary: SUMMARY_BRIEF,
    });

    const hiddenHtml = renderCompiledSurfaceHtml(compiled, { hideHeader: true });
    assertNoBannedText('SimulationLab (hideHeader=true)', hiddenHtml);
    expect(hiddenHtml).not.toContain('<h3');
    expect(hiddenHtml).not.toContain(HIDDEN_TITLE);
    expect(hiddenHtml).toContain(SUMMARY_BRIEF);
    expect(hiddenHtml).toContain('role="region"');
    expect(hiddenHtml).toContain('aria-label="Simulation"');
    expect(hiddenHtml).toMatch(/data-testid="sim-step-button"[^>]*>Run event<\/button>/);

    // Default keeps title & scenarioSummary
    const visibleHtml = renderCompiledSurfaceHtml(compiled);
    expect(visibleHtml).toContain('<h3');
    expect(visibleHtml).toContain(HIDDEN_TITLE);
    expect(visibleHtml).toContain(SUMMARY_BRIEF);
  });

  it('A2uiSurfaceHost hides surfaceTitle in SurfaceErrorFallback & SurfaceErrorBoundary and wraps WidgetCallbacksContext with hideHeader: true while inheriting parent callbacks', () => {
    const parentCallbacks = {
      onDraftChange: () => {},
      onRunSimulation: () => {},
      onSubmitConceptCheck: () => {},
      onTriggerCheckpoint: () => {},
      isTutorStreaming: false,
      hideInlineSources: true,
      citations: [
        {
          index: 1,
          chunkId: 'c1',
          docSlug: 'agent-sdk/hooks',
          sectionKey: 'agent-sdk/hooks#outputs',
          docTitle: 'SHOULD_STAY_HIDDEN_VIA_PARENT_CALLBACK',
          headingPath: 'Hooks',
          citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
          scopeStatus: 'in_scope' as const,
          excerpt: 'Hook excerpt.',
          sourceStage: 'preload' as const,
        },
      ],
    };

    // 1. SurfaceErrorFallback with hideHeader={true} omits surfaceTitle
    const errorHiddenHtml = renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        { value: parentCallbacks },
        React.createElement(A2uiSurfaceHostView, {
          surfaceId: 'stage_err_hide',
          surfaceTitle: HIDDEN_TITLE,
          hideHeader: true,
          surfaceError: 'Processor error',
          surfaceModel: undefined,
          reloadEpoch: 0,
          simulateRenderError: false,
          onReload: () => {},
        })
      )
    );
    expect(errorHiddenHtml).toContain('data-testid="surface-error-fallback"');
    expect(errorHiddenHtml).toContain('This activity couldn&#x27;t load.');
    expect(errorHiddenHtml).not.toContain(HIDDEN_TITLE);

    // 2. SurfaceErrorFallback with hideHeader={false} keeps surfaceTitle
    const errorVisibleHtml = renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        { value: parentCallbacks },
        React.createElement(A2uiSurfaceHostView, {
          surfaceId: 'stage_err_show',
          surfaceTitle: HIDDEN_TITLE,
          hideHeader: false,
          surfaceError: 'Processor error',
          surfaceModel: undefined,
          reloadEpoch: 0,
          simulateRenderError: false,
          onReload: () => {},
        })
      )
    );
    expect(errorVisibleHtml).toContain(`${HIDDEN_TITLE} couldn&#x27;t load.`);

    // 3. SurfaceErrorBoundary receives surfaceTitle={undefined} when hideHeader={true}, and A2uiSurface receives wrapped WidgetCallbacksContext inheriting hideInlineSources
    const compiled = compileSimulationLabSurface({
      surfaceId: 'stage_host_hide',
      archetype: 'agentic_loop',
      title: HIDDEN_TITLE,
      scenarioSummary: 'Brief visible in host.',
      citations: [1],
    });
    const processor = new MessageProcessor<ComponentApi>(
      [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
      () => {},
      { version: '1.0', reportErrorsOnly: true }
    );
    try {
      processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
      const model = processor.getSurface(compiled.surfaceId)!;

      const hostHiddenHtml = renderToStaticMarkup(
        React.createElement(
          WidgetCallbacksContext.Provider,
          { value: parentCallbacks },
          React.createElement(A2uiSurfaceHostView, {
            surfaceId: compiled.surfaceId,
            surfaceTitle: HIDDEN_TITLE,
            hideHeader: true,
            surfaceError: null,
            surfaceModel: model as Parameters<typeof A2uiSurfaceHostView>[0]['surfaceModel'],
            reloadEpoch: 0,
            simulateRenderError: false,
            onReload: () => {},
            renderSurface: (m) =>
              React.createElement(SimulationLabView, {
                context: new ComponentContext(m, 'root'),
              }),
          })
        )
      );
      expect(hostHiddenHtml).not.toContain('<h3');
      expect(hostHiddenHtml).not.toContain(HIDDEN_TITLE);
      expect(hostHiddenHtml).toContain('Brief visible in host.');
      expect(hostHiddenHtml).toContain('aria-label="Simulation"');
      // Parent callback `hideInlineSources: true` must still be inherited!
      expect(hostHiddenHtml).not.toContain('SHOULD_STAY_HIDDEN_VIA_PARENT_CALLBACK');

      // Verify hideHeader={false} keeps widget title and renders SurfaceErrorBoundary with surfaceTitle
      const hostVisibleHtml = renderToStaticMarkup(
        React.createElement(
          WidgetCallbacksContext.Provider,
          { value: parentCallbacks },
          React.createElement(A2uiSurfaceHostView, {
            surfaceId: compiled.surfaceId,
            surfaceTitle: HIDDEN_TITLE,
            hideHeader: false,
            surfaceError: null,
            surfaceModel: model as Parameters<typeof A2uiSurfaceHostView>[0]['surfaceModel'],
            reloadEpoch: 0,
            simulateRenderError: false,
            onReload: () => {},
            renderSurface: (m) =>
              React.createElement(SimulationLabView, {
                context: new ComponentContext(m, 'root'),
              }),
          })
        )
      );
      expect(hostVisibleHtml).toContain('<h3');
      expect(hostVisibleHtml).toContain(HIDDEN_TITLE);

      // Direct check of SurfaceErrorBoundary fallback when surfaceTitle is undefined (what A2uiSurfaceHost passes when hideHeader={true})
      const boundary = new SurfaceErrorBoundary({
        surfaceId: compiled.surfaceId,
        surfaceTitle: undefined,
        resetKey: 'k',
        onReload: () => {},
        children: null,
      });
      boundary.state = SurfaceErrorBoundary.getDerivedStateFromError(new Error('Render crash'));
      const boundaryFallbackHtml = renderToStaticMarkup(
        boundary.render() as React.ReactElement
      );
      expect(boundaryFallbackHtml).toContain('This activity couldn&#x27;t load.');
      expect(boundaryFallbackHtml).not.toContain(HIDDEN_TITLE);
    } finally {
      processor.dispose();
    }
  });

  it('ConceptCheckView gives concept-check-card an accessible name ("Quick check") without leaking hidden author surface.title', () => {
    const compiled = compileConceptCheckSurface({
      surfaceId: 'cc_a11y_87',
      checkId: 'chk_a11y_87',
      checkKind: 'single_choice',
      prompt: 'What happens when stop_reason is max_tokens?',
      examDomain: 'D1',
      taskStatement: '1.1',
      options: [
        { id: 'a', label: 'The reply hit the output limit.' },
        { id: 'b', label: 'A tool call succeeded.' },
      ],
      answerKey: 'a',
      rationale: 'max_tokens signals truncation at the output token budget.',
      citationIndices: [],
    });
    const secretQuizTitle = 'Quiz 1: Handling max_tokens';
    const compiledWithHiddenTitle = {
      ...compiled,
      title: secretQuizTitle,
    };

    const hiddenHtml = renderCompiledSurfaceHtml(compiledWithHiddenTitle, { hideHeader: true });
    assertNoBannedText('ConceptCheck (hideHeader=true)', hiddenHtml);
    expect(hiddenHtml).toMatch(
      /<form[^>]*aria-label="Quick check"[^>]*data-testid="concept-check-card"|<form[^>]*data-testid="concept-check-card"[^>]*aria-label="Quick check"/
    );
    expect(hiddenHtml).not.toContain(secretQuizTitle);
    expect(hiddenHtml).not.toContain(compiled.title);

    const defaultHtml = renderCompiledSurfaceHtml(compiledWithHiddenTitle);
    expect(defaultHtml).toMatch(
      /<form[^>]*aria-label="Quick check"[^>]*data-testid="concept-check-card"|<form[^>]*data-testid="concept-check-card"[^>]*aria-label="Quick check"/
    );
    expect(defaultHtml).not.toContain(secretQuizTitle);
  });

  it('LessonQuizPanel passes hideHeader to DynamicA2uiSurface so quiz error fallbacks render "This activity couldn\'t load." without leaking surface.title', () => {
    const secretQuizTitle = 'Quiz 1: Handling max_tokens';
    const quizQuestions: LessonQuizQuestionMetaDTO[] = [
      {
        questionIndex: 0,
        assetId: 'asset_quiz_1',
        surfaceId: 'inline_quiz_1',
        coversBeatId: 'beat_1',
        coversBeatIndex: 0,
        coversStepTitle: 'An agent is a loop',
      },
    ];
    const quizSurface: PersistedSurfaceDTO = {
      surfaceId: 'inline_quiz_1',
      placement: 'inline',
      widgetKind: 'concept_check',
      catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
      title: secretQuizTitle,
      revision: 1,
      state: {},
      createSurfaceMessage: {
        version: '1.0',
        createSurface: {
          surfaceId: 'inline_quiz_1',
          catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
          components: [],
          dataModel: {},
        },
      },
    };

    renderToStaticMarkup(
      React.createElement(LessonQuizPanel, {
        quizQuestions,
        questionIndex: 0,
        surfaces: [quizSurface],
        retakeEpoch: 0,
        busy: false,
        widgetErrors: [],
        faultedSurfaceIds: { inline_quiz_1: true },
        onSelectQuestion: () => {},
        onGoToStep: () => {},
        onRetryLoad: () => {},
        onContinueInChat: () => {},
        renderConflictBanner: () => null,
      })
    );

    expect(capturedDynamicSurfaceProps).toEqual([
      {
        surfaceId: 'inline_quiz_1',
        surfaceTitle: secretQuizTitle,
        hideHeader: true,
        simulateRenderError: true,
      },
    ]);

    const captured = capturedDynamicSurfaceProps[0];
    const fallbackHtml = renderToStaticMarkup(
      React.createElement(A2uiSurfaceHostView, {
        surfaceId: captured.surfaceId,
        surfaceTitle: captured.surfaceTitle,
        hideHeader: captured.hideHeader,
        surfaceError: 'Quiz render crash',
        surfaceModel: undefined,
        reloadEpoch: 0,
        simulateRenderError: Boolean(captured.simulateRenderError),
        onReload: () => {},
      })
    );
    expect(fallbackHtml).toContain('data-testid="surface-error-fallback"');
    expect(fallbackHtml).toContain('This activity couldn&#x27;t load.');
    expect(fallbackHtml).not.toContain(secretQuizTitle);
  });
});
