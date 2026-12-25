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
import { describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ArchitectureDiagramView } from '@/components/a2ui/widgets/ArchitectureDiagram';
import { ConceptCheckView } from '@/components/a2ui/widgets/ConceptCheck';
import { ConfigInspectorView } from '@/components/a2ui/widgets/ConfigInspector';
import { DebriefSummaryView } from '@/components/a2ui/widgets/DebriefSummary';
import { ScenarioWalkthroughView } from '@/components/a2ui/widgets/ScenarioWalkthrough';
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

function renderCompiledSurfaceHtml(compiled: {
  surfaceId: string;
  createSurfaceMessage: Record<string, unknown>;
}): string {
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
  it('SimulationLab renders config-only lab for hook_lifecycle ("Check rules") and declarative stepper ("What happens next?" / "Next") for agentic_loop, with 1 main button and clean learner copy', () => {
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

    // Declarative step-through archetype (agentic_loop) uses plain labels: "What happens next?", "Next", "Notes"
    const compiledLoop = compileSimulationLabSurface({
      surfaceId: 'sim_loop_copy',
      archetype: 'agentic_loop',
      title: 'Agentic Loop Stop-Reason Explorer',
    });
    const loopHtml = renderCompiledSurfaceHtml(compiledLoop);
    const loopText = stripTagsToVisibleText(loopHtml);

    assertNoBannedText('SimulationLab agentic_loop (initial)', loopHtml);
    expect(loopText).toContain('What happens next?');
    expect(loopText).toContain('Next');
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
    const loopYaml = yaml.parse(
      fs.readFileSync(
        path.join(REPO_ROOT, 'content/assets/domain-1/asset_d1_t1_l1_loop_arch.yaml'),
        'utf8'
      )
    ) as {
      title: string;
      subtitle: string;
      layout: 'dag_lr' | 'dag_tb' | 'sequence';
      nodes: NonNullable<ArchInput['nodes']>;
      edges: NonNullable<ArchInput['edges']>;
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

    // Forward edges and back-edges are both represented and visibly distinct
    expect(dagHtml).toContain('data-edge-direction="forward"');
    expect(dagHtml).toContain('data-edge-direction="back"');
    expect(dagHtml).toMatch(/border-dashed/);

    // ONE "Ask about this" main button for the selected box — NOT one on every box!
    expect(dagHtml).not.toContain('data-testid="ask-tutor-node-');
    expect(dagHtml).not.toContain('data-testid="ask-tutor-edge-');
    const askButtons = dagHtml.match(/data-testid="architecture-ask-about-selected"/g) ?? [];
    expect(askButtons).toHaveLength(1);
    expect(dagText).toContain('Ask about this');
    expect(countPrimaryButtons(dagHtml)).toBe(1);

    // Also verify sequence layout (asset_d1_t3_l1_gate_arch.yaml)
    const seqYaml = yaml.parse(
      fs.readFileSync(
        path.join(REPO_ROOT, 'content/assets/domain-1/asset_d1_t3_l1_gate_arch.yaml'),
        'utf8'
      )
    ) as typeof loopYaml;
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
    expect(seqHtml).not.toContain('data-testid="ask-tutor-node-');
    expect(seqHtml).not.toContain('data-testid="ask-tutor-edge-');
    expect((seqHtml.match(/data-testid="architecture-ask-about-selected"/g) ?? []).length).toBe(1);
    expect(countPrimaryButtons(seqHtml)).toBe(1);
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
