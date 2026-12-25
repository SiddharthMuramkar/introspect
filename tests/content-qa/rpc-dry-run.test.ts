import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import type { ConfigValidationResult, SimulationMachineState } from '@/lib/contracts';

// Real RPC engine behind a spy, so tests can read what each dry-run RPC returned.
vi.mock('@/lib/a2ui/rpc-handlers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/a2ui/rpc-handlers')>();
  return {
    ...actual,
    executeDeterministicRpcHandler: vi.fn(actual.executeDeterministicRpcHandler),
  };
});

const rpcSpy = vi.mocked(executeDeterministicRpcHandler);

function rpcResultFor<T>(submissionPrefix: string): T {
  const callIndex = rpcSpy.mock.calls.findIndex(([params]) =>
    params.submissionId.startsWith(submissionPrefix)
  );
  const outcome = rpcSpy.mock.results[callIndex];
  if (outcome?.type !== 'return') {
    throw new Error(`No completed dry-run RPC with submissionId prefix "${submissionPrefix}"`);
  }
  return outcome.value.result as unknown as T;
}

const sourceRefs: WidgetAssetDocument['source_refs'] = [
  { ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' },
];

function hookLab(params: {
  policyLimitUsd: number;
  refundThresholdUsd: number;
}): WidgetAssetDocument {
  return {
    asset_id: 'asset_sim_authored_policy',
    lesson_id: 'lesson_1',
    widget_kind: 'simulation_lab',
    title: 'Authored Policy Limit Lab',
    archetype: 'hook_lifecycle',
    task_statement_ids: ['1.5'],
    source_refs: sourceRefs,
    scenario_summary: 'Set the hook threshold to match the authored refund policy limit.',
    initial_state: {
      currentState: 'request_received',
      policyLimitUsd: params.policyLimitUsd,
      refundAmountUsd: 950,
      customerName: 'Priya Raman (cust_2204)',
      nested: { ignored: true },
      config: { requireIdentityGate: false },
    },
    expected_passing_config: {
      requireIdentityGate: true,
      refundThresholdUsd: params.refundThresholdUsd,
      preToolUseAction: 'deny_and_escalate',
      postToolUseNormalize: true,
      handoffFields: {
        customerId: true,
        rootCause: true,
        refundAmount: true,
        recommendedAction: true,
      },
      learnerNotes: '',
    },
  };
}

describe('widget QA dry-run matches the surface a Learner gets', () => {
  beforeEach(() => {
    rpcSpy.mockClear();
  });

  it('commits every stage on the path through a branching ScenarioWalkthrough', () => {
    const res = runWidgetAssetQaDryRun({
      asset_id: 'asset_walk_two_stage',
      lesson_id: 'lesson_1',
      widget_kind: 'scenario_walkthrough',
      title: 'Two Stage Walkthrough',
      task_statement_ids: ['1.4'],
      source_refs: sourceRefs,
      stages: [
        {
          stage_id: 'stage_1',
          prompt_markdown: 'Choose how to block over-cap refunds.',
          choices: [
            { choice_id: 'c_hook', label: 'PreToolUse deny', consequence_markdown: 'Blocked.', next_stage_id: 'stage_2' },
            { choice_id: 'c_prompt', label: 'Prompt only', consequence_markdown: 'Still risky.', next_stage_id: 'stage_2' },
          ],
        },
        {
          stage_id: 'stage_2',
          prompt_markdown: 'Choose the escalation payload format.',
          choices: [
            { choice_id: 'c_struct', label: 'Structured handoff', consequence_markdown: 'Fast.', next_stage_id: null },
            { choice_id: 'c_raw', label: 'Raw transcript', consequence_markdown: 'Slow.', next_stage_id: null },
          ],
        },
      ],
    });

    expect(res.errors).toEqual([]);
    expect(res.rpcExecuted).toEqual([
      'commitScenarioStage:stage_1:c_hook',
      'commitScenarioStage:stage_2:c_struct',
    ]);
  });

  it('compares ConfigInspector files with the server-only reference solution', () => {
    const starter = JSON.stringify({ mcpServers: {} }, null, 2);
    const reference = JSON.stringify(
      { mcpServers: { orders: { command: 'node', args: ['server.js'] } } },
      null,
      2
    );
    const res = runWidgetAssetQaDryRun({
      asset_id: 'asset_cfg_reference',
      lesson_id: 'lesson_1',
      widget_kind: 'config_inspector',
      title: 'Reference Comparison',
      task_statement_ids: ['2.4'],
      source_refs: sourceRefs,
      config_format: 'json',
      tabs: [
        { id: 'mcp', label: '.mcp.json', file_kind: 'mcp_json', language: 'json', content: starter },
      ],
      validation_rules: [],
      reference_solution: { mcp: reference },
    });
    expect(res.errors).toEqual([]);

    const starterDiff = rpcResultFor<ConfigValidationResult>('qa_cfg_starter_').referenceDiff;
    expect(starterDiff.map((d) => [d.fileId, d.hasChanges])).toEqual([['mcp', true]]);
    const referenceDiff = rpcResultFor<ConfigValidationResult>('qa_cfg_ref_').referenceDiff;
    expect(referenceDiff.map((d) => [d.fileId, d.hasChanges])).toEqual([['mcp', false]]);
  });

  it('grades expected_passing_config against the authored policy limit, not the default one', () => {
    // The default limit is $500: these two verdicts flip if authored variables are dropped.
    const tooLoose = runWidgetAssetQaDryRun(
      hookLab({ policyLimitUsd: 200, refundThresholdUsd: 500 })
    );
    expect(tooLoose.ok).toBe(false);
    expect(tooLoose.errors.join('; ')).toMatch(/expected_passing_config failed/);

    const matching = runWidgetAssetQaDryRun(
      hookLab({ policyLimitUsd: 800, refundThresholdUsd: 800 })
    );
    expect(matching.errors).toEqual([]);
  });

  it('keeps authored simulation variables after reset, without config, currentState or nested values', () => {
    runWidgetAssetQaDryRun(hookLab({ policyLimitUsd: 800, refundThresholdUsd: 800 }));

    const { variables } = rpcResultFor<SimulationMachineState>('qa_sim_reset_');
    expect(variables).toMatchObject({
      policyLimitUsd: 800,
      refundAmountUsd: 950,
      customerName: 'Priya Raman (cust_2204)',
    });
    for (const key of ['config', 'currentState', 'nested']) {
      expect(variables).not.toHaveProperty(key);
    }
  });
});
