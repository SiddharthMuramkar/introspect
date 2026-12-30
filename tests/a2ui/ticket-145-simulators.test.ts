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
import { describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { SimulationLabView } from '@/components/a2ui/widgets/SimulationLab';
import type { WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import {
  ALL_SIMULATION_ARCHETYPES,
  DEFAULT_SIMULATION_CONFIG,
  SIMULATION_ARCHETYPE_TABLES,
  createInitialSimulationMachineState,
  executeDeclarativeSimulationStep,
  reconcileSavedSimulationMachine,
  resolveActiveSimulationMachine,
  runHookLifecycleSimulation,
} from '@/lib/a2ui/simulations';
import {
  applyLearnerDraftMerge,
  compileSimulationLabSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import type { SimulationArchetype, SimulationConfigDraft, SimulationMachineState } from '@/lib/contracts';

const NOW_ISO = '2026-12-27T12:00:00.000Z';

function stepSeq(
  archetype: SimulationArchetype,
  events: string[],
  initialVariables?: Record<string, unknown>
): SimulationMachineState {
  let machine = createInitialSimulationMachineState(
    archetype,
    initialVariables ? { variables: initialVariables } : undefined
  );
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    machine = executeDeclarativeSimulationStep({
      archetype,
      currentMachine: machine,
      initialVariables: initialVariables ?? null,
      args: { action: event.startsWith('inject_') ? 'inject' : 'step', event },
      submissionId: `sub_145_${archetype}_${i}`,
      nowIso: NOW_ISO,
    }).machine;
  }
  return machine;
}

describe('Ticket #145 — Seam 1: Simulator engine accuracy across all five archetypes', () => {
  it('removes "violation" from every visible text outside 1.3.3 and renames the two states', () => {
    const nonHookArchetypes: SimulationArchetype[] = [
      'agentic_loop',
      'tool_choice_router',
      'context_compaction',
      'validation_retry',
    ];

    for (const arch of nonHookArchetypes) {
      const table = SIMULATION_ARCHETYPE_TABLES[arch];
      expect(table.defaultTitle).not.toMatch(/violation/i);
      expect(table.defaultSummary).not.toMatch(/violation/i);
      for (const [stateId, spec] of Object.entries(table.states)) {
        expect(spec.label, `${arch}.${stateId}.label`).not.toMatch(/violation/i);
        for (const tr of spec.transitions) {
          expect(tr.outcome, `${arch}.${stateId}.${tr.event}.outcome`).not.toBe('violation');
          expect(tr.label, `${arch}.${stateId}.${tr.event}.label`).not.toMatch(/violation/i);
          expect(tr.description, `${arch}.${stateId}.${tr.event}.description`).not.toMatch(/violation/i);
          expect(tr.summary, `${arch}.${stateId}.${tr.event}.summary`).not.toMatch(/violation/i);
          expect(tr.detail, `${arch}.${stateId}.${tr.event}.detail`).not.toMatch(/violation/i);
        }
      }
    }

    expect(SIMULATION_ARCHETYPE_TABLES.agentic_loop.states.antipattern_violation.label).toBe(
      'Stopped at the word DONE'
    );
    expect(SIMULATION_ARCHETYPE_TABLES.tool_choice_router.states.router_violation.label).toBe(
      'Request refused by the API'
    );
  });

  it('strips the giveaway endings from the five named choices', () => {
    const loopLabels = Object.values(SIMULATION_ARCHETYPE_TABLES.agentic_loop.states).flatMap((s) =>
      s.transitions.map((t) => t.label)
    );
    expect(loopLabels).toContain('Model explains error to user');
    expect(loopLabels).toContain('Stop retrying and explain the failure');
    expect(loopLabels).not.toContain('Model explains error to user (end_turn)');
    expect(loopLabels).not.toContain('Stop retrying and explain the failure (end_turn)');

    const valLabels = Object.values(SIMULATION_ARCHETYPE_TABLES.validation_retry.states).flatMap((s) =>
      s.transitions.map((t) => t.label)
    );
    expect(valLabels).toContain('Retry 1 still fails schema');
    expect(valLabels).toContain('Totals still disagree after retry 1');
    expect(valLabels).toContain('Route to a person');
    expect(valLabels).not.toContain('Retry 1 still fails schema -> route to quarantine');
    expect(valLabels).not.toContain('Totals still disagree after retry 1 -> route to a person');
    expect(valLabels).not.toContain('Route to a person (source contradicts itself)');
  });

  describe('1.1.2 agentic_loop', () => {
    it('changes stopReason ONLY when Claude replies, preserving tool_use or max_tokens on handoff and safety limit', () => {
      // Handoff after repeated tool errors leaves stopReason as tool_use (never end_turn)
      const handedOff = stepSeq('agentic_loop', [
        'send_user_request',
        'model_returns_tool_use',
        'inject_tool_error',
        'model_retries_with_fixed_args',
        'inject_tool_error',
        'escalate_repeated_tool_error',
      ]);
      expect(handedOff.currentState).toBe('escalated_to_human');
      expect(handedOff.passed).toBe(true);
      expect(handedOff.variables.stopReason).toBe('tool_use');
      expect(handedOff.variables.handedOff).toBe(true);

      // Safety limit after tool_use rounds leaves stopReason as tool_use and uses outcome 'safety_limit'
      const safetyFromTool = stepSeq(
        'agentic_loop',
        [
          'send_user_request', // iter 1
          'model_returns_tool_use',
          'execute_tool_success', // iter 2
          'model_returns_tool_use',
          'execute_tool_success', // iter 3
          'model_returns_tool_use',
          'execute_tool_success', // iter 4 >= maxIterations(4)
        ],
        { maxIterations: 4 }
      );
      expect(safetyFromTool.currentState).toBe('max_iterations_reached');
      expect(safetyFromTool.isTerminal).toBe(true);
      expect(safetyFromTool.passed).toBe(false);
      expect(safetyFromTool.variables.stopReason).toBe('tool_use');
      expect(safetyFromTool.trace.at(-1)?.outcome).toBe('safety_limit');

      // Safety limit after max_tokens cut-off + retry leaves stopReason as max_tokens!
      const safetyFromMaxTokens = stepSeq(
        'agentic_loop',
        [
          'send_user_request', // iter 1
          'model_returns_max_tokens',
          'raise_max_tokens_retry', // iter 2 >= maxIterations(2)
        ],
        { maxIterations: 2 }
      );
      expect(safetyFromMaxTokens.currentState).toBe('max_iterations_reached');
      expect(safetyFromMaxTokens.variables.stopReason).toBe('max_tokens');
      expect(safetyFromMaxTokens.trace.at(-1)?.outcome).toBe('safety_limit');

      // Same for ask_again_without_running
      const safetyFromAskAgain = stepSeq(
        'agentic_loop',
        [
          'send_user_request', // iter 1
          'model_returns_max_tokens',
          'ask_again_without_running', // iter 2 >= maxIterations(2)
        ],
        { maxIterations: 2 }
      );
      expect(safetyFromAskAgain.currentState).toBe('max_iterations_reached');
      expect(safetyFromAskAgain.variables.stopReason).toBe('max_tokens');
      expect(safetyFromAskAgain.trace.at(-1)?.outcome).toBe('safety_limit');
    });

    it('shows exact Claude reply words in the trace, keeps state box sentence and moves it into Why (except DONE)', () => {
      // tool_use
      const mTool = stepSeq('agentic_loop', ['send_user_request', 'model_returns_tool_use']);
      expect(mTool.trace.at(-1)?.summary).toBe('Claude: Let me look up the next item.');
      expect(mTool.verdict).toBe('Step 2: stop_reason === "tool_use" -> dispatch tool handler.');
      expect(mTool.trace.at(-1)?.detail).toContain('stop_reason === "tool_use" -> dispatch tool handler.');

      // max_tokens
      const mMax = stepSeq('agentic_loop', ['send_user_request', 'model_returns_max_tokens']);
      expect(mMax.trace.at(-1)?.summary).toBe('Claude: Let me look up all items at once.');
      expect(mMax.verdict).toBe('Step 2: stop_reason === "max_tokens" -> reply cut off mid-tool-call.');
      expect(mMax.trace.at(-1)?.detail).toContain('stop_reason === "max_tokens" -> reply cut off mid-tool-call.');

      // end_turn
      const mEnd = stepSeq('agentic_loop', ['send_user_request', 'model_returns_end_turn']);
      expect(mEnd.trace.at(-1)?.summary).toBe("Claude: That's all I need. Here is my answer.");
      expect(mEnd.verdict).toContain('PASS:');
      expect(mEnd.trace.at(-1)?.detail).toContain('stop_reason === "end_turn" -> exit loop cleanly.');

      // Tries again after an error
      const mRetry = stepSeq('agentic_loop', [
        'send_user_request',
        'model_returns_tool_use',
        'inject_tool_error',
        'model_retries_with_fixed_args',
      ]);
      expect(mRetry.trace.at(-1)?.summary).toBe("Claude: That lookup failed. I'll try other inputs.");
      expect(mRetry.verdict).toContain('Model read is_error: true');
      expect(mRetry.trace.at(-1)?.detail).toContain('Model read is_error: true');

      // Explains failure (single error)
      const mExplain1 = stepSeq('agentic_loop', [
        'send_user_request',
        'model_returns_tool_use',
        'inject_tool_error',
        'model_reports_error_end_turn',
      ]);
      expect(mExplain1.trace.at(-1)?.summary).toBe("Claude: The lookup isn't working, so I can't finish.");
      expect(mExplain1.trace.at(-1)?.detail).toContain('Model exited with end_turn');

      // Explains failure (repeated error)
      const mExplain2 = stepSeq('agentic_loop', [
        'send_user_request',
        'model_returns_tool_use',
        'inject_tool_error',
        'model_retries_with_fixed_args',
        'inject_tool_error',
        'stop_after_repeated_errors',
      ]);
      expect(mExplain2.trace.at(-1)?.summary).toBe("Claude: The lookup isn't working, so I can't finish.");
      expect(mExplain2.trace.at(-1)?.detail).toContain('Stopped retrying after repeated tool failures');

      // DONE shortcut with tool_use
      const mDone = stepSeq('agentic_loop', ['send_user_request', 'inject_parse_text_antipattern']);
      expect(mDone.currentState).toBe('antipattern_violation');
      expect(mDone.currentStateLabel).toBe('Stopped at the word DONE');
      expect(mDone.variables.stopReason).toBe('tool_use');
      expect(mDone.trace.at(-1)?.outcome).toBe('bad_result');
      expect(mDone.trace.at(-1)?.summary).toBe("Claude: Aisle 3 is DONE. Now I'll check aisle 4.");
      expect(mDone.verdict).toBe(
        'The program stopped at the word DONE, although Claude had asked for a tool.'
      );
      expect(mDone.trace.at(-1)?.detail).not.toMatch(/violation/i);
    });
  });

  describe('2.1.2 tool_choice_router', () => {
    it('keeps thinking off until switched on, adds manual thinking choice to auto, and uses api_error on forced conflict', () => {
      const auto = stepSeq('tool_choice_router', ['select_auto']);
      expect(auto.variables.thinkingEnabled).toBe(false);
      expect(auto.availableEvents.map((e) => e.label)).toContain(
        'Enable manual extended thinking with tool_choice: "auto"'
      );

      const autoThinking = stepSeq('tool_choice_router', ['select_auto', 'enable_thinking_auto']);
      expect(autoThinking.isTerminal).toBe(true);
      expect(autoThinking.passed).toBe(true);
      expect(autoThinking.variables.thinkingEnabled).toBe(true);
      expect(autoThinking.variables.toolInvoked).toBe(true);
      expect(autoThinking.verdict).toBe(
        'The request went through. Claude thought first, then chose a tool.'
      );
      expect(autoThinking.trace.at(-1)?.summary).toBe(
        'The request went through. Claude thought first, then chose a tool.'
      );

      const autoNoThinking = stepSeq('tool_choice_router', ['select_auto', 'complete_auto_dispatch']);
      expect(autoNoThinking.passed).toBe(true);
      expect(autoNoThinking.variables.thinkingEnabled).toBe(false);

      const none = stepSeq('tool_choice_router', ['select_none']);
      expect(none.passed).toBe(true);
      expect(none.variables.thinkingEnabled).toBe(false);

      const anyConflict = stepSeq('tool_choice_router', ['select_any', 'inject_thinking_conflict']);
      expect(anyConflict.isTerminal).toBe(true);
      expect(anyConflict.passed).toBe(false);
      expect(anyConflict.currentStateLabel).toBe('Request refused by the API');
      expect(anyConflict.trace.at(-1)?.outcome).toBe('api_error');
      expect(anyConflict.verdict).not.toMatch(/violation/i);

      const forcedConflict = stepSeq('tool_choice_router', [
        'select_forced_tool',
        'inject_thinking_conflict',
      ]);
      expect(forcedConflict.currentStateLabel).toBe('Request refused by the API');
      expect(forcedConflict.trace.at(-1)?.outcome).toBe('api_error');
    });
  });

  describe('1.3.3 hook_lifecycle', () => {
    const basePassConfig: SimulationConfigDraft = {
      requireIdentityGate: true,
      refundThresholdUsd: 500,
      preToolUseAction: 'deny_and_escalate',
      postToolUseNormalize: true,
      handoffFields: {
        customerId: true,
        rootCause: true,
        refundAmount: true,
        recommendedAction: true,
      },
      learnerNotes: '',
    };

    const kestrelVars = {
      customerName: 'Devon Alvarez (cust_7319)',
      customerId: 'cust_7319',
      orderId: 'ord_4481',
      refundAmountUsd: 680,
      policyLimitUsd: 500,
    };

    it('passes ONLY at $500 and fails $0, $50, $400, $5000 with exact sentences and updated failed verdict', () => {
      const pass = runHookLifecycleSimulation(basePassConfig, 'sub_500', 0, kestrelVars);
      expect(pass.passed).toBe(true);
      expect(pass.score).toBe(4);
      expect(pass.checkedConfig).toEqual({
        requireIdentityGate: true,
        refundThresholdUsd: 500,
        preToolUseAction: 'deny_and_escalate',
        postToolUseNormalize: true,
        handoffFields: basePassConfig.handoffFields,
      });

      for (const limit of [0, 50, 400]) {
        const res = runHookLifecycleSimulation(
          { ...basePassConfig, refundThresholdUsd: limit },
          `sub_${limit}`,
          0,
          kestrelVars
        );
        expect(res.passed, `$${limit} must fail`).toBe(false);
        expect(res.score, `$${limit} score`).toBe(3);
        const preStep = res.steps.find((s) => s.phase === 'pre_tool_use')!;
        expect(preStep.passed).toBe(false);
        expect(preStep.payloadSummary).toBe(
          'This also stops a refund of $500, which the policy allows.'
        );
        expect(preStep.detail).not.toMatch(/was NOT blocked/i);
        expect(res.policyVerdict).toContain("— the agent doesn't follow the policy yet");
      }

      for (const limit of [501, 1000, 5000]) {
        const res = runHookLifecycleSimulation(
          { ...basePassConfig, refundThresholdUsd: limit },
          `sub_${limit}`,
          0,
          kestrelVars
        );
        expect(res.passed, `$${limit} must fail`).toBe(false);
        expect(res.score, `$${limit} score`).toBe(3);
        const preStep = res.steps.find((s) => s.phase === 'pre_tool_use')!;
        expect(preStep.passed).toBe(false);
        expect(preStep.payloadSummary).toBe(
          'This lets a refund of $501 through, which a person must approve.'
        );
        expect(res.policyVerdict).toContain("— the agent doesn't follow the policy yet");
      }

      // Prompt-only or warn-only also uses the new failed verdict
      const starterFail = runHookLifecycleSimulation(
        DEFAULT_SIMULATION_CONFIG,
        'sub_starter',
        0,
        kestrelVars
      );
      expect(starterFail.passed).toBe(false);
      expect(starterFail.policyVerdict).toContain("— the agent doesn't follow the policy yet");
    });
  });

  describe('4.2.3 validation_retry', () => {
    const vars = {
      companyName: 'Helios Freight Logistics',
      manifestId: 'mfst_7419',
      maxRetries: 1,
      declaredTotalUsd: 18450,
      computedLineSumUsd: 17950,
    };

    it('splits the line-sum choice into two with exact 2x2 outcomes, check_error outcome, and sourceContradiction ONLY on the fee', () => {
      const validating = stepSeq('validation_retry', ['generate_candidate'], vars);
      const misreadChoice = validating.availableEvents.find(
        (e) => e.label === 'Claude reads $700 where the manifest prints $1,200'
      );
      const feeChoice = validating.availableEvents.find(
        (e) => e.label === 'Claude leaves out the $500 storage fee stamped waived'
      );
      expect(misreadChoice).toBeDefined();
      expect(feeChoice).toBeDefined();
      expect(feeChoice?.description).toBe(
        'A stamp says the fee is waived. The printed total still includes it.'
      );

      // Branch 1: Misread $700 -> check_error (In progress), sourceContradiction=false
      const misreadCatch = stepSeq(
        'validation_retry',
        ['generate_candidate', misreadChoice!.id],
        vars
      );
      expect(misreadCatch.isTerminal).toBe(false);
      expect(misreadCatch.trace.at(-1)?.outcome).toBe('check_error');
      expect(misreadCatch.variables.sourceContradiction).toBe(false);

      // 1a. Misread -> One repair -> reconciles -> PASS
      const misreadFixed = stepSeq(
        'validation_retry',
        [
          'generate_candidate',
          misreadChoice!.id,
          'repair_semantic_with_difference',
          'semantic_repair_succeeds',
        ],
        vars
      );
      expect(misreadFixed.isTerminal).toBe(true);
      expect(misreadFixed.passed).toBe(true);
      expect(misreadFixed.variables.sourceContradiction).toBe(false);

      // 1b. Misread -> One repair -> still disagrees -> PASS (escalate) with sourceContradiction=false
      const misreadFailedRepair = stepSeq(
        'validation_retry',
        [
          'generate_candidate',
          misreadChoice!.id,
          'repair_semantic_with_difference',
          'semantic_repair_fails_escalate',
        ],
        vars
      );
      expect(misreadFailedRepair.isTerminal).toBe(true);
      expect(misreadFailedRepair.passed).toBe(true);
      expect(misreadFailedRepair.variables.sourceContradiction).toBe(false);
      expect(misreadFailedRepair.trace.at(-1)?.summary).not.toMatch(/contradict/i);
      expect(misreadFailedRepair.trace.at(-1)?.detail).not.toMatch(/contradict/i);

      // 1c. Misread -> A person at once -> Escalated (passed: false), exact end sentence, sourceContradiction=false
      const misreadEarlyPerson = stepSeq(
        'validation_retry',
        ['generate_candidate', misreadChoice!.id, 'escalate_to_person'],
        vars
      );
      expect(misreadEarlyPerson.isTerminal).toBe(true);
      expect(misreadEarlyPerson.passed).toBe(false);
      expect(misreadEarlyPerson.trace.at(-1)?.outcome).toBe('escalate');
      expect(misreadEarlyPerson.variables.sourceContradiction).toBe(false);
      expect(misreadEarlyPerson.verdict).toBe('A person had to fix what one repair could fix.');
      expect(misreadEarlyPerson.trace.at(-1)?.summary).toBe(
        'A person had to fix what one repair could fix.'
      );

      // Branch 2: Waived $500 fee -> check_error (In progress), sourceContradiction=true
      const feeCatch = stepSeq('validation_retry', ['generate_candidate', feeChoice!.id], vars);
      expect(feeCatch.isTerminal).toBe(false);
      expect(feeCatch.trace.at(-1)?.outcome).toBe('check_error');
      expect(feeCatch.variables.sourceContradiction).toBe(true);

      // 2a. Waived fee -> A person at once -> PASS, sourceContradiction=true
      const feePerson = stepSeq(
        'validation_retry',
        ['generate_candidate', feeChoice!.id, 'escalate_contradictory_source'],
        vars
      );
      expect(feePerson.isTerminal).toBe(true);
      expect(feePerson.passed).toBe(true);
      expect(feePerson.variables.sourceContradiction).toBe(true);

      // 2b. Waived fee -> One repair -> Totals match -> Bad result, exact sentence, semanticValid=false!
      const feeSavedBad = stepSeq(
        'validation_retry',
        [
          'generate_candidate',
          feeChoice!.id,
          'repair_semantic_with_difference',
          'semantic_repair_succeeds',
        ],
        vars
      );
      expect(feeSavedBad.isTerminal).toBe(true);
      expect(feeSavedBad.passed).toBe(false);
      expect(feeSavedBad.trace.at(-1)?.outcome).toBe('bad_result');
      expect(feeSavedBad.variables.sourceContradiction).toBe(true);
      expect(feeSavedBad.variables.semanticValid).toBe(false);
      expect(feeSavedBad.variables.computedLineSumUsd).toBe(18450);
      expect(feeSavedBad.verdict).toBe('Saved a fee the document waives.');
      expect(feeSavedBad.trace.at(-1)?.summary).toBe('Saved a fee the document waives.');

      // 2c. Waived fee -> One repair -> Totals still differ -> Escalated (passed: false), exact sentence
      const feeWasted = stepSeq(
        'validation_retry',
        [
          'generate_candidate',
          feeChoice!.id,
          'repair_semantic_with_difference',
          'semantic_repair_fails_escalate',
        ],
        vars
      );
      expect(feeWasted.isTerminal).toBe(true);
      expect(feeWasted.passed).toBe(false);
      expect(feeWasted.trace.at(-1)?.outcome).toBe('escalate');
      expect(feeWasted.variables.sourceContradiction).toBe(true);
      expect(feeWasted.verdict).toBe('One repair was wasted.');
      expect(feeWasted.trace.at(-1)?.summary).toBe('One repair was wasted.');
    });
  });

  describe('5.1.2 context_compaction', () => {
    it('adds 16,500 tokens first (22,900 / 32,768 = 70%, still Healthy context window), then offers 4 compaction choices beside +11,500 append, and ends with exact early/late sentences', () => {
      const afterFirst = stepSeq('context_compaction', ['append_verbose_tool_outputs']);
      expect(afterFirst.variables.promptTokens).toBe(22_900);
      expect(afterFirst.currentStateLabel).toContain('Healthy context window');
      expect(afterFirst.availableEvents).toHaveLength(5);
      expect(afterFirst.availableEvents.map((e) => e.id)).toContain('append_verbose_tool_outputs');
      expect(afterFirst.availableEvents.map((e) => e.id)).toContain('compact_preserve_prefix');

      // Early compaction passes with exact sentence
      const earlyDone = stepSeq('context_compaction', [
        'append_verbose_tool_outputs',
        'compact_preserve_prefix',
        'resume_grounded_turn',
      ]);
      expect(earlyDone.isTerminal).toBe(true);
      expect(earlyDone.passed).toBe(true);
      expect(earlyDone.verdict).toBe('Compacted in time. The chat stayed below its ceiling.');
      expect(earlyDone.trace.at(-1)?.summary).toBe(
        'Compacted in time. The chat stayed below its ceiling.'
      );

      // Second append adds 11,500 -> 34,400 (over ceiling)
      const over = stepSeq('context_compaction', [
        'append_verbose_tool_outputs',
        'append_verbose_tool_outputs',
      ]);
      expect(over.variables.promptTokens).toBe(34_400);
      expect(over.currentState).toBe('threshold_exceeded');
      expect(over.trace.at(-1)?.outcome).toBe('over_budget');
      expect(over.availableEvents).toHaveLength(4);

      // Late compaction passes with exact sentence
      const lateDone = stepSeq('context_compaction', [
        'append_verbose_tool_outputs',
        'append_verbose_tool_outputs',
        'compact_preserve_prefix',
        'resume_grounded_turn',
      ]);
      expect(lateDone.isTerminal).toBe(true);
      expect(lateDone.passed).toBe(true);
      expect(lateDone.verdict).toBe(
        'Compacted too late for one request. The chat was already over its ceiling.'
      );
      expect(lateDone.trace.at(-1)?.summary).toBe(
        'Compacted too late for one request. The chat was already over its ceiling.'
      );

      // Bad compaction endings use outcome 'bad_result' (not 'violation')
      for (const badEv of [
        'inject_mutate_system_prefix',
        'inject_lossy_summary',
        'inject_overwrite_saved_history',
      ]) {
        const badEarly = stepSeq('context_compaction', ['append_verbose_tool_outputs', badEv]);
        expect(badEarly.isTerminal).toBe(true);
        expect(badEarly.passed).toBe(false);
        expect(badEarly.trace.at(-1)?.outcome).toBe('bad_result');
        expect(badEarly.verdict).not.toMatch(/violation/i);
      }
    });
  });

  describe('Pre-change saved run reconciliation', () => {
    it('keeps valid saved runs and resets incompatible pre-change runs cleanly to a fresh start', () => {
      // Valid saved 1.1.2 run in awaiting_model -> kept with current availableEvents
      const validSaved = stepSeq('agentic_loop', ['send_user_request']);
      const reconciledValid = reconcileSavedSimulationMachine('agentic_loop', validSaved);
      expect(reconciledValid.currentState).toBe('awaiting_model');
      expect(reconciledValid.stepCount).toBe(1);

      // Incompatible pre-change 4.2.3 run sitting in old 'semantic_violation' -> fresh start
      const staleVal: SimulationMachineState = {
        ...createInitialSimulationMachineState('validation_retry'),
        currentState: 'semantic_violation',
        currentStateLabel: 'Total mismatch',
        stepCount: 2,
        trace: [
          {
            stepIndex: 0,
            fromState: 'schema_ready',
            event: 'generate_candidate',
            toState: 'validating',
            outcome: 'allow',
            summary: 'ok',
            detail: 'ok',
            passed: true,
            timestamp: NOW_ISO,
          },
          {
            stepIndex: 1,
            fromState: 'validating',
            event: 'inject_semantic_mismatch',
            toState: 'semantic_violation',
            outcome: 'violation',
            summary: 'old',
            detail: 'old',
            passed: false,
            timestamp: NOW_ISO,
          },
        ],
      };
      const reconciledStaleVal = reconcileSavedSimulationMachine('validation_retry', staleVal);
      expect(reconciledStaleVal.currentState).toBe('schema_ready');
      expect(reconciledStaleVal.stepCount).toBe(0);
      expect(reconciledStaleVal.trace).toEqual([]);

      // Incompatible pre-change 2.1.2 run where select_auto had thinkingEnabled: true -> fresh start
      const staleRouter: SimulationMachineState = {
        ...createInitialSimulationMachineState('tool_choice_router'),
        currentState: 'routed_auto',
        stepCount: 1,
        variables: {
          toolChoiceMode: 'auto',
          forcedToolName: null,
          thinkingEnabled: true,
          toolInvoked: false,
        },
        trace: [
          {
            stepIndex: 0,
            fromState: 'router_ready',
            event: 'select_auto',
            toState: 'routed_auto',
            outcome: 'allow',
            summary: 'old',
            detail: 'old',
            passed: true,
            timestamp: NOW_ISO,
          },
        ],
      };
      const reconciledStaleRouter = reconcileSavedSimulationMachine(
        'tool_choice_router',
        staleRouter
      );
      expect(reconciledStaleRouter.currentState).toBe('router_ready');
      expect(reconciledStaleRouter.stepCount).toBe(0);

      // Incompatible pre-change 5.1.2 run that jumped healthy_window -> threshold_exceeded -> fresh start
      const staleCompact: SimulationMachineState = {
        ...createInitialSimulationMachineState('context_compaction'),
        currentState: 'threshold_exceeded',
        stepCount: 1,
        trace: [
          {
            stepIndex: 0,
            fromState: 'healthy_window',
            event: 'append_verbose_tool_outputs',
            toState: 'threshold_exceeded',
            outcome: 'over_budget',
            summary: 'old',
            detail: 'old',
            passed: true,
            timestamp: NOW_ISO,
          },
        ],
      };
      const reconciledStaleCompact = reconcileSavedSimulationMachine(
        'context_compaction',
        staleCompact
      );
      expect(reconciledStaleCompact.currentState).toBe('healthy_window');
      expect(reconciledStaleCompact.stepCount).toBe(0);

      // Incompatible pre-change 1.1.2 run with old 'violation' outcome on DONE -> fresh start
      const staleLoopDone: SimulationMachineState = {
        ...createInitialSimulationMachineState('agentic_loop'),
        currentState: 'antipattern_violation',
        isTerminal: true,
        stepCount: 2,
        trace: [
          {
            stepIndex: 0,
            fromState: 'idle',
            event: 'send_user_request',
            toState: 'awaiting_model',
            outcome: 'allow',
            summary: 'ok',
            detail: 'ok',
            passed: true,
            timestamp: NOW_ISO,
          },
          {
            stepIndex: 1,
            fromState: 'awaiting_model',
            event: 'inject_parse_text_antipattern',
            toState: 'antipattern_violation',
            outcome: 'violation',
            summary: 'Violation: old',
            detail: 'old',
            passed: false,
            timestamp: NOW_ISO,
          },
        ],
      };
      const reconciledStaleLoop = reconcileSavedSimulationMachine('agentic_loop', staleLoopDone);
      expect(reconciledStaleLoop.currentState).toBe('idle');
      expect(reconciledStaleLoop.stepCount).toBe(0);

      // Confirm ALL 5 archetypes reconcile cleanly from null
      for (const arch of ALL_SIMULATION_ARCHETYPES) {
        const fresh = reconcileSavedSimulationMachine(arch, null);
        expect(fresh.currentState).toBe(SIMULATION_ARCHETYPE_TABLES[arch].initialState);
      }
    });
  });
});

function makeSurfaceRow(compiled: {
  surfaceId: string;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  state: Record<string, unknown>;
}): ProductionSurfaceRowInternal {
  return {
    sessionId: 'sess_145',
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: 'simulation_lab',
    title: compiled.title,
    publicSnapshot: compiled.createSurfaceMessage,
    state: compiled.state,
    revision: 1,
    isActiveStageTab: true,
    displayOrder: 0,
    serverSecrets: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };
}

describe('Ticket #145 — Seam 2: Per-Step independent runs, shared Notes, legacy saved runs & 1.3.3 checkedConfig persistence', () => {
  it('1.1.2 and 2.1.2 keep separate runs per Step while sharing Notes, and a finished run leaves the next Step fresh and persists on return', () => {
    const compiled = compileSimulationLabSurface({
      surfaceId: 'asset_d2_t1_l2_tool_choice_sim',
      useStagePrefix: true,
      archetype: 'tool_choice_router',
      notes: 'Shared note from Step 2',
    });
    let surface = makeSurfaceRow(compiled);

    // Step 2 finishes a run (select_none)
    const step2Out = executeDeterministicRpcHandler({
      surface,
      fn: 'stepSimulation',
      submissionId: 'sub_s2_1',
      args: {
        action: 'step',
        event: 'select_none',
        beatId: 'beat_2_tool_choice_modes',
        firstBeatId: 'beat_2_tool_choice_modes',
      },
    });
    surface = {
      ...surface,
      publicSnapshot: step2Out.nextCreateSurfaceMessage,
      state: step2Out.nextState,
      revision: surface.revision + 1,
    };

    // Step 2 has finished run
    const s2Machine = resolveActiveSimulationMachine({
      archetype: 'tool_choice_router',
      state: surface.state,
      beatId: 'beat_2_tool_choice_modes',
      firstBeatId: 'beat_2_tool_choice_modes',
    });
    expect(s2Machine.isTerminal).toBe(true);
    expect(s2Machine.passed).toBe(true);
    expect(s2Machine.stepCount).toBe(1);

    // Step 4 starts fresh!
    const s4Before = resolveActiveSimulationMachine({
      archetype: 'tool_choice_router',
      state: surface.state,
      beatId: 'beat_4_thinking_compatibility',
      firstBeatId: 'beat_2_tool_choice_modes',
    });
    expect(s4Before.currentState).toBe('router_ready');
    expect(s4Before.stepCount).toBe(0);
    expect(s4Before.isTerminal).toBe(false);

    // Step 4 runs its own trace (select_forced_tool -> inject_thinking_conflict)
    const step4a = executeDeterministicRpcHandler({
      surface,
      fn: 'stepSimulation',
      submissionId: 'sub_s4_1',
      args: {
        action: 'step',
        event: 'select_forced_tool',
        beatId: 'beat_4_thinking_compatibility',
        firstBeatId: 'beat_2_tool_choice_modes',
      },
    });
    surface = {
      ...surface,
      publicSnapshot: step4a.nextCreateSurfaceMessage,
      state: step4a.nextState,
      revision: surface.revision + 1,
    };
    const step4b = executeDeterministicRpcHandler({
      surface,
      fn: 'stepSimulation',
      submissionId: 'sub_s4_2',
      args: {
        action: 'inject',
        event: 'inject_thinking_conflict',
        beatId: 'beat_4_thinking_compatibility',
        firstBeatId: 'beat_2_tool_choice_modes',
      },
    });
    surface = {
      ...surface,
      publicSnapshot: step4b.nextCreateSurfaceMessage,
      state: step4b.nextState,
      revision: surface.revision + 1,
    };

    // Returning to Step 2 still has Step 2's finished run; Step 4 has its API error run; Notes stay shared
    const s2After = resolveActiveSimulationMachine({
      archetype: 'tool_choice_router',
      state: surface.state,
      beatId: 'beat_2_tool_choice_modes',
      firstBeatId: 'beat_2_tool_choice_modes',
    });
    expect(s2After.currentState).toBe('completed');
    expect(s2After.passed).toBe(true);

    const s4After = resolveActiveSimulationMachine({
      archetype: 'tool_choice_router',
      state: surface.state,
      beatId: 'beat_4_thinking_compatibility',
      firstBeatId: 'beat_2_tool_choice_modes',
    });
    expect(s4After.currentState).toBe('router_violation');
    expect(s4After.passed).toBe(false);
    expect(surface.state.notes).toBe('Shared note from Step 2');
  });

  it('opens a pre-change saved run in the first Step (keeping Notes if it no longer fits) and leaves later Steps fresh', () => {
    // Legacy surface saved before #145: top-level `machine`, NO `machinesByBeat`, plus learner Notes
    const validPreChangeMachine = stepSeq('agentic_loop', [
      'send_user_request',
      'model_returns_tool_use',
    ]);
    const legacyValid = compileSimulationLabSurface({
      surfaceId: 'asset_d1_t1_l2_loop_sim',
      useStagePrefix: true,
      archetype: 'agentic_loop',
      machine: validPreChangeMachine,
      notes: 'Keep these learner notes',
    });

    // Opens cleanly in Step 1 (first Step)
    const firstStepMachine = resolveActiveSimulationMachine({
      archetype: 'agentic_loop',
      state: legacyValid.state,
      beatId: 'beat_1_dispatch_tool_use',
      firstBeatId: 'beat_1_dispatch_tool_use',
    });
    expect(firstStepMachine.currentState).toBe('tool_use_requested');
    expect(firstStepMachine.stepCount).toBe(2);

    // Step 3 starts fresh while Notes remain shared
    const thirdStepMachine = resolveActiveSimulationMachine({
      archetype: 'agentic_loop',
      state: legacyValid.state,
      beatId: 'beat_3_clean_end_turn',
      firstBeatId: 'beat_1_dispatch_tool_use',
    });
    expect(thirdStepMachine.currentState).toBe('idle');
    expect(thirdStepMachine.stepCount).toBe(0);

    // Stepping in Step 3 preserves the legacy Step 1 run under beat_1!
    const afterStep3 = executeDeterministicRpcHandler({
      surface: makeSurfaceRow(legacyValid),
      fn: 'stepSimulation',
      submissionId: 'sub_leg_s3',
      args: {
        action: 'step',
        event: 'send_user_request',
        beatId: 'beat_3_clean_end_turn',
        firstBeatId: 'beat_1_dispatch_tool_use',
      },
    });
    const backToStep1 = resolveActiveSimulationMachine({
      archetype: 'agentic_loop',
      state: afterStep3.nextState,
      beatId: 'beat_1_dispatch_tool_use',
      firstBeatId: 'beat_1_dispatch_tool_use',
    });
    expect(backToStep1.currentState).toBe('tool_use_requested');
    expect(afterStep3.nextState.notes).toBe('Keep these learner notes');

    // Incompatible pre-change 4.2.3 run opens as a fresh start with Notes kept, and stepping succeeds without error
    const staleValMachine: SimulationMachineState = {
      ...createInitialSimulationMachineState('validation_retry'),
      currentState: 'semantic_violation',
      stepCount: 2,
      trace: [
        {
          stepIndex: 0,
          fromState: 'schema_ready',
          event: 'generate_candidate',
          toState: 'validating',
          outcome: 'allow',
          summary: 'ok',
          detail: 'ok',
          passed: true,
          timestamp: NOW_ISO,
        },
        {
          stepIndex: 1,
          fromState: 'validating',
          event: 'inject_semantic_mismatch',
          toState: 'semantic_violation',
          outcome: 'violation',
          summary: 'old',
          detail: 'old',
          passed: false,
          timestamp: NOW_ISO,
        },
      ],
    };
    const legacyStale = compileSimulationLabSurface({
      surfaceId: 'asset_d4_t2_l3_ex3_validation_sim',
      useStagePrefix: true,
      archetype: 'validation_retry',
      machine: staleValMachine,
      notes: 'My Helios notes',
    });
    const staleStep = executeDeterministicRpcHandler({
      surface: makeSurfaceRow(legacyStale),
      fn: 'stepSimulation',
      submissionId: 'sub_leg_val_1',
      args: { action: 'step', event: 'generate_candidate' },
    });
    expect((staleStep.result as SimulationMachineState).currentState).toBe('validating');
    expect(staleStep.nextState.notes).toBe('My Helios notes');
  });

  it('1.3.3 keeps one shared setup across Steps and persists checkedConfig separately from subsequent config draft edits', () => {
    const compiled = compileSimulationLabSurface({
      surfaceId: 'asset_d1_t3_l3_ex1_hook_lab',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
      config: DEFAULT_SIMULATION_CONFIG,
    });
    let surface = makeSurfaceRow(compiled);

    const passConfig: SimulationConfigDraft = {
      requireIdentityGate: true,
      refundThresholdUsd: 500,
      preToolUseAction: 'deny_and_escalate',
      postToolUseNormalize: true,
      handoffFields: {
        customerId: true,
        rootCause: true,
        refundAmount: true,
        recommendedAction: true,
      },
      learnerNotes: 'Notes on Step 4',
    };

    const checked = executeDeterministicRpcHandler({
      surface,
      fn: 'stepSimulation',
      submissionId: 'sub_hook_pass',
      args: {
        action: 'run_config',
        config: passConfig,
        beatId: 'beat_4_kestrel_tier2_handoff',
        firstBeatId: 'beat_1_kestrel_prereq_gate',
      },
    });
    surface = {
      ...surface,
      publicSnapshot: checked.nextCreateSurfaceMessage,
      state: checked.nextState,
    };

    // Editing config draft afterward updates state.config but preserves lastRun.checkedConfig (for reload persistence!)
    const editedSnapshot = applyLearnerDraftMerge(surface.publicSnapshot, {
      config: { refundThresholdUsd: 400 },
    });
    const editedState = extractSurfaceState(editedSnapshot);
    expect((editedState.config as SimulationConfigDraft).refundThresholdUsd).toBe(400);
    expect(
      (editedState.lastRun as { checkedConfig?: { refundThresholdUsd: number } }).checkedConfig
        ?.refundThresholdUsd
    ).toBe(500);
    // 1.3.3 must NOT create machinesByBeat
    expect(editedState.machinesByBeat).toBeUndefined();
  });
});

function renderSimHtml(
  createSurfaceMessage: Record<string, unknown>,
  callbackOverrides?: Partial<WidgetCallbacksValue>
): string {
  const cs = createSurfaceMessage.createSurface as Record<string, unknown>;
  const surfaceId = String(cs.surfaceId);
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(surfaceId);
    expect(model).toBeDefined();
    const ctx = new ComponentContext(model!, 'root');
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onStepSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
            ...callbackOverrides,
          },
        },
        React.createElement(SimulationLabView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

function visibleText(html: string): string {
  return html.replace(/<svg[\s\S]*?<\/svg>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

describe('Ticket #145 — Seam 3: SimulationLabView tags, colours, legends, no pre-selection & 1.3.3 Check again box', () => {
  it('renders safety stop and new Escalated with amber warning triangle and ZERO red classes anywhere', () => {
    // 1.1.2 safety stop
    const safetyMachine = stepSeq(
      'agentic_loop',
      [
        'send_user_request',
        'model_returns_tool_use',
        'execute_tool_success',
        'model_returns_tool_use',
        'execute_tool_success',
      ],
      { maxIterations: 3 }
    );
    const safetyHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_safety',
        archetype: 'agentic_loop',
        machine: safetyMachine,
      }).createSurfaceMessage
    );
    expect(safetyHtml).toContain('Stopped by the safety limit');
    expect(safetyHtml).toContain('too many rounds');
    expect(safetyHtml).not.toMatch(/text-bad|bg-bad|border-bad/);
    expect(safetyHtml).not.toMatch(/violation/i);

    // 4.2.3 misread $700 -> A person at once (new Escalated in state box)
    const earlyEsc = stepSeq('validation_retry', [
      'generate_candidate',
      'inject_misread_charge',
      'escalate_to_person',
    ]);
    const earlyEscHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_early_esc',
        archetype: 'validation_retry',
        machine: earlyEsc,
      }).createSurfaceMessage
    );
    expect(earlyEscHtml).toContain('Escalated');
    expect(earlyEscHtml).toContain('A person had to fix what one repair could fix.');
    expect(earlyEscHtml).toContain('handed to human');
    expect(earlyEscHtml).not.toMatch(/text-bad|bg-bad|border-bad/);
    expect(earlyEscHtml).not.toMatch(/violation/i);
  });

  it('renders API error, Bad result, and 4.2.3 In progress + Error reported (found by a check) with exact legends and zero violation outside 1.3.3', () => {
    // 2.1.2 API error
    const apiErr = stepSeq('tool_choice_router', ['select_any', 'inject_thinking_conflict']);
    const apiErrHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_api_err',
        archetype: 'tool_choice_router',
        machine: apiErr,
      }).createSurfaceMessage
    );
    expect(apiErrHtml).toContain('API error');
    expect(apiErrHtml).toContain('request refused');
    expect(apiErrHtml).toContain('Request refused by the API');
    expect(visibleText(apiErrHtml)).not.toMatch(/violation/i);

    // 1.1.2 DONE shortcut -> Bad result, Claude normal text (no prose-quote around Claude's words!)
    const doneBad = stepSeq('agentic_loop', ['send_user_request', 'inject_parse_text_antipattern']);
    const doneHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_done',
        archetype: 'agentic_loop',
        machine: doneBad,
      }).createSurfaceMessage
    );
    expect(doneHtml).toContain('Bad result');
    expect(doneHtml).toContain('the run ended badly');
    expect(doneHtml).toContain('Stopped at the word DONE');
    expect(doneHtml).toContain('The program stopped at the word DONE, although Claude had asked for a tool.');
    expect(doneHtml).toContain(
      '<p class="mt-1 text-ink-muted wrap-anywhere">Claude: Aisle 3 is DONE. Now I&#x27;ll check aisle 4.</p>'
    );
    expect(visibleText(doneHtml)).not.toMatch(/violation/i);

    // 4.2.3 wrong total check -> state box "In progress", trace row "Error reported" with legend "found by a check", ZERO red
    const mismatch = stepSeq('validation_retry', ['generate_candidate', 'inject_misread_charge']);
    const mismatchHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_mismatch',
        archetype: 'validation_retry',
        machine: mismatch,
      }).createSurfaceMessage
    );
    expect(mismatchHtml).toContain('In progress');
    expect(mismatchHtml).toContain('Error reported');
    expect(mismatchHtml).toContain('found by a check');
    expect(mismatchHtml).not.toMatch(/text-bad|bg-bad|border-bad/);
    expect(visibleText(mismatchHtml)).not.toMatch(/violation/i);

    // 4.2.3 new Escalated ends (escalated_too_early & repair_wasted) -> warning triangle, ZERO red anywhere!
    const tooEarly = stepSeq('validation_retry', [
      'generate_candidate',
      'inject_misread_charge',
      'escalate_to_person',
    ]);
    const tooEarlyHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_too_early',
        archetype: 'validation_retry',
        machine: tooEarly,
      }).createSurfaceMessage
    );
    expect(tooEarlyHtml).toContain('Escalated');
    expect(tooEarlyHtml).toContain('A person had to fix what one repair could fix.');
    expect(tooEarlyHtml).not.toMatch(/text-bad|bg-bad|border-bad/);

    const repairWasted = stepSeq('validation_retry', [
      'generate_candidate',
      'inject_waived_fee',
      'repair_semantic_with_difference',
      'semantic_repair_fails_escalate',
    ]);
    const repairWastedHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_repair_wasted',
        archetype: 'validation_retry',
        machine: repairWasted,
      }).createSurfaceMessage
    );
    expect(repairWastedHtml).toContain('Escalated');
    expect(repairWastedHtml).toContain('One repair was wasted.');
    expect(repairWastedHtml).not.toMatch(/text-bad|bg-bad|border-bad/);
    expect(visibleText(repairWastedHtml)).not.toMatch(/violation/i);
  });

  it('pre-selects a single choice, leaves >= 2 choices unselected with Run event disabled', () => {
    // 1 choice (idle) -> checked & Run event enabled
    const oneChoiceHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_one',
        archetype: 'agentic_loop',
      }).createSurfaceMessage
    );
    expect(oneChoiceHtml).toMatch(/<input[^>]*type="radio"[^>]*checked=""/);
    expect(oneChoiceHtml).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="sim-step-button"/);

    // 4 choices (awaiting_model) -> NO radio checked & Run event disabled!
    const multiChoiceHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_multi',
        archetype: 'agentic_loop',
        machine: stepSeq('agentic_loop', ['send_user_request']),
      }).createSurfaceMessage
    );
    expect(multiChoiceHtml).not.toMatch(/<input[^>]*type="radio"[^>]*checked=""/);
    expect(multiChoiceHtml).toMatch(/<button[^>]*disabled=""[^>]*data-testid="sim-step-button"/);
  });

  it('1.3.3 turns result box into neutral "Check again" without score tag when setup changes, ignores Notes, keeps trace rows, and restores result on undo', () => {
    const passConfig: SimulationConfigDraft = {
      requireIdentityGate: true,
      refundThresholdUsd: 500,
      preToolUseAction: 'deny_and_escalate',
      postToolUseNormalize: true,
      handoffFields: {
        customerId: true,
        rootCause: true,
        refundAmount: true,
        recommendedAction: true,
      },
      learnerNotes: '',
    };
    const lastRun = runHookLifecycleSimulation(passConfig, 'sub_145_hook_pass', 0);

    // Unchanged setup (even with Notes edited!) -> green PASS + score badge
    const withNotes = compileSimulationLabSurface({
      surfaceId: 'sim_145_hook_notes',
      archetype: 'hook_lifecycle',
      config: { ...passConfig, learnerNotes: 'My note does not count' },
      lastRun,
    });
    const notesHtml = renderSimHtml(withNotes.createSurfaceMessage);
    expect(notesHtml).toContain('PASS (4/4)');
    expect(notesHtml).toContain('data-testid="simulation-score-badge"');
    expect(notesHtml).toContain('4/4 checks passed');

    // Changed setup (limit changed to 400) -> neutral Ready box, "Check again", NO score tag, 5 trace rows stay!
    const changed = compileSimulationLabSurface({
      surfaceId: 'sim_145_hook_changed',
      archetype: 'hook_lifecycle',
      config: { ...passConfig, refundThresholdUsd: 400 },
      lastRun,
    });
    const changedHtml = renderSimHtml(changed.createSurfaceMessage);
    expect(changedHtml).toContain('data-testid="simulation-verdict"');
    expect(changedHtml).toContain('>Check again<');
    expect(changedHtml).not.toContain('PASS (4/4)');
    expect(changedHtml).not.toContain('data-testid="simulation-score-badge"');
    expect(changedHtml).toMatch(
      /role="status"[^>]*aria-live="polite"[^>]*>[^]*?data-testid="simulation-verdict"[^>]*>Check again<[^]*?<\/div>/
    );
    expect(changedHtml).toContain('aria-label="Hook evaluation trace"');
    expect(changedHtml).toContain('Refund over the limit');

    // Legacy pre-#145 false PASS saved with $50 (no checkedConfig) must also show "Check again", never green PASS
    const legacyFalsePass = {
      ...lastRun,
      checkedConfig: undefined,
      steps: lastRun.steps.map((s) =>
        s.phase === 'pre_tool_use'
          ? { ...s, payloadSummary: 'hookEventName: "PreToolUse", permissionDecision: "deny" ($680 > $50)' }
          : s
      ),
    };
    const legacySurface = compileSimulationLabSurface({
      surfaceId: 'sim_145_hook_legacy_50',
      archetype: 'hook_lifecycle',
      config: { ...passConfig, refundThresholdUsd: 50 },
      lastRun: legacyFalsePass,
    });
    const legacyHtml = renderSimHtml(legacySurface.createSurfaceMessage);
    expect(legacyHtml).toContain('>Check again<');
    expect(legacyHtml).not.toContain('PASS (4/4)');
    expect(legacyHtml).not.toContain('data-testid="simulation-score-badge"');
  });

  it('renders separate runs per Step in SimulationLabView via activeBeatId while sharing Notes', () => {
    const compiled = compileSimulationLabSurface({
      surfaceId: 'asset_d1_t1_l2_loop_sim',
      useStagePrefix: true,
      archetype: 'agentic_loop',
      notes: 'Shared notes across steps',
    });
    const stepped = executeDeterministicRpcHandler({
      surface: makeSurfaceRow(compiled),
      fn: 'stepSimulation',
      submissionId: 'sub_ui_beat1',
      args: {
        action: 'step',
        event: 'send_user_request',
        beatId: 'beat_1_dispatch_tool_use',
        firstBeatId: 'beat_1_dispatch_tool_use',
      },
    });

    const step1Html = renderSimHtml(stepped.nextCreateSurfaceMessage, {
      activeBeatId: 'beat_1_dispatch_tool_use',
      firstBeatIdBySurfaceId: { [compiled.surfaceId]: 'beat_1_dispatch_tool_use' },
    });
    expect(step1Html).toContain('Steps: 1');
    expect(step1Html).toContain('Awaiting model response');
    expect(step1Html).toContain('Shared notes across steps');

    const step3Html = renderSimHtml(stepped.nextCreateSurfaceMessage, {
      activeBeatId: 'beat_3_clean_end_turn',
      firstBeatIdBySurfaceId: { [compiled.surfaceId]: 'beat_1_dispatch_tool_use' },
    });
    expect(step3Html).toContain('Steps: 0');
    expect(step3Html).toContain('Idle (awaiting user prompt)');
    expect(step3Html).toContain('Shared notes across steps');
  });

  it('fresh-reader accuracy fixes: unnormalized hook escalation, retry legend gloss, 5.1.2 ceiling wording, and 1.1.2 ask_again discard + safety stop', () => {
    // 1. hook_lifecycle step-by-step after bypassed PostToolUse never claims "(all checks passed)"
    const unnormEsc = stepSeq('hook_lifecycle', [
      'verify_customer_identity',
      'inject_bypass_post_tool_use',
      'enforce_pretooluse_deny',
      'emit_structured_handoff',
    ]);
    expect(unnormEsc.isTerminal).toBe(true);
    expect(unnormEsc.passed).toBe(false);
    expect(unnormEsc.currentState).toBe('escalated_with_unnormalized_data');
    expect(unnormEsc.currentStateLabel).not.toMatch(/all checks passed/i);
    expect(unnormEsc.verdict).not.toMatch(/all checks passed/i);
    expect(unnormEsc.verdict).toMatch(/PostToolUse normalization was skipped/i);
    expect(unnormEsc.trace.at(-1)?.outcome).toBe('escalate');
    expect(unnormEsc.trace.at(-1)?.passed).toBe(false);
    // Saved run reconciles cleanly without resetting
    const reconciledUnnorm = reconcileSavedSimulationMachine('hook_lifecycle', unnormEsc);
    expect(reconciledUnnorm.currentState).toBe('escalated_with_unnormalized_data');

    // 2. Retry trace legend gloss says "retry attempted", not "recovered & retried"
    const retrying = stepSeq('validation_retry', [
      'generate_candidate',
      'inject_waived_fee',
      'repair_semantic_with_difference',
    ]);
    const retryHtml = renderSimHtml(
      compileSimulationLabSurface({
        surfaceId: 'sim_145_retry_gloss',
        archetype: 'validation_retry',
        machine: retrying,
      }).createSurfaceMessage
    );
    expect(retryHtml).toContain('retry attempted');
    expect(retryHtml).not.toContain('recovered &amp; retried');

    // 3. 5.1.2 second append wording says "Input reached" (not "Projected input")
    const overCeiling = stepSeq('context_compaction', [
      'append_verbose_tool_outputs',
      'append_verbose_tool_outputs',
    ]);
    expect(overCeiling.trace.at(-1)?.summary).toBe('Input reached 34,400 tokens (> 32,768 ceiling).');

    // 4. 1.1.2 ask_again_without_running explicitly discards the partial tool_use block and preserves max_tokens at safety stop
    const askAgain = stepSeq('agentic_loop', [
      'send_user_request',
      'model_returns_max_tokens',
      'ask_again_without_running',
    ]);
    expect(askAgain.trace.at(-1)?.summary).toMatch(/discard/i);
    expect(askAgain.trace.at(-1)?.detail).toMatch(/discard/i);
    const askAgainCap = stepSeq('agentic_loop', [
      'send_user_request',
      'model_returns_max_tokens',
      'ask_again_without_running',
      'model_returns_max_tokens',
      'ask_again_without_running',
      'model_returns_max_tokens',
      'ask_again_without_running',
      'model_returns_max_tokens',
      'ask_again_without_running',
      'model_returns_max_tokens',
      'ask_again_without_running',
    ]);
    expect(askAgainCap.currentState).toBe('max_iterations_reached');
    expect(askAgainCap.variables.stopReason).toBe('max_tokens');
    expect(askAgainCap.trace.at(-1)?.outcome).toBe('safety_limit');
  });
});
