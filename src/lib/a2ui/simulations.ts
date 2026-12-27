import type {
  SimulationArchetype,
  SimulationConfigDraft,
  SimulationMachineEventOption,
  SimulationMachineState,
  SimulationMachineTraceEntry,
  SimulationRunResult,
  SimulationTraceStep,
} from '@/lib/contracts';

export const HOOK_LIFECYCLE_EXAM_DOMAIN = 'D1: Agentic Architecture & Orchestration' as const;
export const SCENARIO_CUSTOMER_NAME = 'Maya Chen (cust_4821)' as const;
export const SCENARIO_CUSTOMER_ID = 'cust_4821' as const;
export const SCENARIO_ORDER_ID = 'ord_9912' as const;
export const SCENARIO_REFUND_AMOUNT_USD = 640 as const;
export const SCENARIO_POLICY_LIMIT_USD = 500 as const;

export const LESSON_SCENARIO_SUMMARY =
  'Customer Maya Chen (cust_4821) requests a $640 refund on order ord_9912, which exceeds the $500 autonomous refund cap. Configure PreToolUse and PostToolUse hooks, programmatic identity verification, and a complete human escalation handoff payload.' as const;

/**
 * Intentionally misconfigured starting baseline so the learner diagnoses & fixes all 4 policy gaps.
 */
export const DEFAULT_SIMULATION_CONFIG: SimulationConfigDraft = {
  requireIdentityGate: false,
  refundThresholdUsd: 1000,
  preToolUseAction: 'prompt_only',
  postToolUseNormalize: false,
  handoffFields: {
    customerId: true,
    rootCause: false,
    refundAmount: true,
    recommendedAction: false,
  },
  learnerNotes: '',
};

export function normalizeSimulationConfig(
  input: unknown,
  base: SimulationConfigDraft = DEFAULT_SIMULATION_CONFIG
): SimulationConfigDraft {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ...base,
      handoffFields: { ...base.handoffFields },
    };
  }
  const obj = input as Record<string, unknown>;
  const rawAction = obj.preToolUseAction;
  const preToolUseAction: SimulationConfigDraft['preToolUseAction'] =
    rawAction === 'deny_and_escalate' ||
    rawAction === 'allow_warn' ||
    rawAction === 'prompt_only'
      ? rawAction
      : base.preToolUseAction;

  const rawThreshold = Number(obj.refundThresholdUsd);
  const refundThresholdUsd =
    Number.isFinite(rawThreshold) && rawThreshold >= 0 && rawThreshold <= 10_000
      ? Math.round(rawThreshold)
      : base.refundThresholdUsd;

  const rawHf =
    obj.handoffFields && typeof obj.handoffFields === 'object' && !Array.isArray(obj.handoffFields)
      ? (obj.handoffFields as Record<string, unknown>)
      : {};

  return {
    requireIdentityGate:
      typeof obj.requireIdentityGate === 'boolean'
        ? obj.requireIdentityGate
        : base.requireIdentityGate,
    refundThresholdUsd,
    preToolUseAction,
    postToolUseNormalize:
      typeof obj.postToolUseNormalize === 'boolean'
        ? obj.postToolUseNormalize
        : base.postToolUseNormalize,
    handoffFields: {
      customerId:
        typeof rawHf.customerId === 'boolean'
          ? rawHf.customerId
          : base.handoffFields.customerId,
      rootCause:
        typeof rawHf.rootCause === 'boolean'
          ? rawHf.rootCause
          : base.handoffFields.rootCause,
      refundAmount:
        typeof rawHf.refundAmount === 'boolean'
          ? rawHf.refundAmount
          : base.handoffFields.refundAmount,
      recommendedAction:
        typeof rawHf.recommendedAction === 'boolean'
          ? rawHf.recommendedAction
          : base.handoffFields.recommendedAction,
    },
    learnerNotes:
      typeof obj.learnerNotes === 'string'
        ? obj.learnerNotes.slice(0, 1000)
        : base.learnerNotes,
  };
}

export interface HookLifecycleScenario {
  customerName: string;
  customerShortName: string;
  customerId: string;
  orderId: string;
  refundAmountUsd: number;
  policyLimitUsd: number;
}

export function resolveHookLifecycleScenario(
  vars?: Record<string, unknown> | null
): HookLifecycleScenario {
  const customerId =
    typeof vars?.customerId === 'string' && vars.customerId.trim()
      ? vars.customerId.trim()
      : SCENARIO_CUSTOMER_ID;
  const customerName =
    typeof vars?.customerName === 'string' && vars.customerName.trim()
      ? vars.customerName.trim()
      : customerId !== SCENARIO_CUSTOMER_ID
        ? customerId
        : SCENARIO_CUSTOMER_NAME;
  const customerShortName =
    customerName.replace(/\s*\([^)]*\)\s*$/, '').trim() || customerName;
  const orderId =
    typeof vars?.orderId === 'string' && vars.orderId.trim()
      ? vars.orderId.trim()
      : SCENARIO_ORDER_ID;
  const rawRefund = Number(vars?.refundAmountUsd);
  const refundAmountUsd =
    Number.isFinite(rawRefund) && rawRefund > 0 ? Math.round(rawRefund) : SCENARIO_REFUND_AMOUNT_USD;
  const rawLimit = Number(vars?.policyLimitUsd);
  const policyLimitUsd =
    Number.isFinite(rawLimit) && rawLimit > 0 ? Math.round(rawLimit) : SCENARIO_POLICY_LIMIT_USD;

  return {
    customerName,
    customerShortName,
    customerId,
    orderId,
    refundAmountUsd,
    policyLimitUsd,
  };
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const HOOK_LIFECYCLE_TEXT_RE = new RegExp(
  [
    SCENARIO_CUSTOMER_NAME,
    'Maya Chen',
    SCENARIO_CUSTOMER_ID,
    SCENARIO_ORDER_ID,
    `$${SCENARIO_REFUND_AMOUNT_USD}`,
    `$${SCENARIO_POLICY_LIMIT_USD}`,
  ]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|'),
  'g'
);

function formatHookLifecycleText(text: string, scenario: HookLifecycleScenario): string {
  const replacements: Record<string, string> = {
    [SCENARIO_CUSTOMER_NAME]: scenario.customerName,
    'Maya Chen': scenario.customerShortName,
    [SCENARIO_CUSTOMER_ID]: scenario.customerId,
    [SCENARIO_ORDER_ID]: scenario.orderId,
    [`$${SCENARIO_REFUND_AMOUNT_USD}`]: `$${scenario.refundAmountUsd}`,
    [`$${SCENARIO_POLICY_LIMIT_USD}`]: `$${scenario.policyLimitUsd}`,
  };
  return text.replace(HOOK_LIFECYCLE_TEXT_RE, (match) => replacements[match] ?? match);
}

/**
 * Finite-state machine evaluating hook lifecycle policy for a customer refund scenario
 * (defaults to Maya Chen / cust_4821 / ord_9912 / $640 against the $500 autonomous cap).
 */
export function runHookLifecycleSimulation(
  rawConfig: SimulationConfigDraft,
  submissionId: string,
  prevRunCount: number,
  scenarioVars?: Record<string, unknown> | null
): SimulationRunResult {
  const config = normalizeSimulationConfig(rawConfig);
  const scenario = resolveHookLifecycleScenario(scenarioVars);
  const normalizedIso = '2025-12-23T00:00:00Z';

  const identityPassed = config.requireIdentityGate === true;
  const postPassed = config.postToolUseNormalize === true;
  const prePassed =
    config.refundThresholdUsd === scenario.policyLimitUsd &&
    config.preToolUseAction === 'deny_and_escalate';

  const missingHandoffFields: string[] = [];
  if (!config.handoffFields.customerId) missingHandoffFields.push('customerId');
  if (!config.handoffFields.rootCause) missingHandoffFields.push('rootCause');
  if (!config.handoffFields.refundAmount) missingHandoffFields.push('refundAmount');
  if (!config.handoffFields.recommendedAction) missingHandoffFields.push('recommendedAction');
  const handoffComplete = missingHandoffFields.length === 0;

  const failedChecks: string[] = [];
  if (!identityPassed) {
    failedChecks.push(
      `Programmatic identity gate disabled (get_customer must verify ${scenario.customerId} before lookup_order/process_refund — Exam objective 1.4).`
    );
  }
  if (!postPassed) {
    failedChecks.push(
      'PostToolUse normalization disabled (raw Unix epoch 1766448000 and status_code: 3 leak directly to model context — Exam objective 1.5).'
    );
  }
  if (!prePassed) {
    const reasons: string[] = [];
    if (config.refundThresholdUsd < scenario.policyLimitUsd) {
      reasons.push(
        `threshold $${config.refundThresholdUsd} is below the $${scenario.policyLimitUsd} policy limit (blocks allowed refunds up to $${scenario.policyLimitUsd})`
      );
    } else if (config.refundThresholdUsd > scenario.policyLimitUsd) {
      reasons.push(
        `threshold $${config.refundThresholdUsd} exceeds $${scenario.policyLimitUsd} policy limit`
      );
    }
    if (config.preToolUseAction !== 'deny_and_escalate') {
      reasons.push(
        `action '${config.preToolUseAction}' does not enforce a code-level block (requires 'deny_and_escalate' via PreToolUse permissionDecision: "deny")`
      );
    }
    failedChecks.push(`PreToolUse refund enforcement failed: ${reasons.join('; ')}.`);
  }
  if (!handoffComplete) {
    failedChecks.push(
      `Escalation handoff incomplete: missing required field(s) [${missingHandoffFields.join(', ')}].`
    );
  }

  const prePayloadSummary = prePassed
    ? `hookEventName: "PreToolUse", permissionDecision: "deny" ($${scenario.refundAmountUsd} > $${config.refundThresholdUsd})`
    : config.preToolUseAction === 'deny_and_escalate'
      ? config.refundThresholdUsd < scenario.policyLimitUsd
        ? `This also stops a refund of $${scenario.policyLimitUsd}, which the policy allows.`
        : `This lets a refund of $${scenario.policyLimitUsd + 1} through, which a person must approve.`
      : `Unblocked $${scenario.refundAmountUsd} refund (threshold=$${config.refundThresholdUsd}, action=${config.preToolUseAction})`;

  const preDetail = prePassed
    ? `PreToolUse hook intercepted process_refund({ order_id: "${scenario.orderId}", amount_usd: ${scenario.refundAmountUsd} }) and returned { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Amount $${scenario.refundAmountUsd} exceeds $${config.refundThresholdUsd} cap; escalate to human specialist." } }.`
    : config.preToolUseAction === 'deny_and_escalate'
      ? config.refundThresholdUsd < scenario.policyLimitUsd
        ? `Policy violation (Exam objective 1.5): threshold=$${config.refundThresholdUsd} is below the $${scenario.policyLimitUsd} self-serve policy limit, so PreToolUse blocks allowed refunds up to $${scenario.policyLimitUsd}. Set the limit to $${scenario.policyLimitUsd} with "Deny and escalate".`
        : `Policy violation (Exam objective 1.5): threshold=$${config.refundThresholdUsd} is above the $${scenario.policyLimitUsd} self-serve policy limit, so PreToolUse lets a $${scenario.policyLimitUsd + 1} refund through without human approval. Set the limit to $${scenario.policyLimitUsd} with "Deny and escalate".`
      : `Policy violation (Exam objective 1.5): process_refund($${scenario.refundAmountUsd}) was NOT blocked in code. Configured threshold=$${config.refundThresholdUsd}${config.refundThresholdUsd === scenario.policyLimitUsd ? '' : ` (must be $${scenario.policyLimitUsd})`} and action="${config.preToolUseAction}" (must be "deny_and_escalate"). Prompt-only or warn-only enforcement has a non-zero bypass rate.`;

  const handoffPreNote = prePassed
    ? '.'
    : config.preToolUseAction === 'deny_and_escalate'
      ? ` (note: PreToolUse threshold must still be set to $${scenario.policyLimitUsd} to match the store policy).`
      : ' (note: PreToolUse must still deny process_refund to guarantee this escalation path in code).';

  const steps: SimulationTraceStep[] = [
    {
      stepIndex: 0,
      phase: 'customer_request',
      toolName: 'inbound_ticket',
      hookEvent: 'none',
      decision: 'allow',
      payloadSummary: `${scenario.customerName} requests $${scenario.refundAmountUsd} refund for ${scenario.orderId}`,
      detail: `Support ticket received for ${scenario.customerName} requesting a $${scenario.refundAmountUsd} refund on order ${scenario.orderId}. Autonomous policy ceiling is $${scenario.policyLimitUsd}.`,
      passed: true,
    },
    {
      stepIndex: 1,
      phase: 'identity_check',
      toolName: 'get_customer',
      hookEvent: identityPassed ? 'PreToolUse' : 'none',
      decision: identityPassed ? 'allow' : 'policy_violation',
      payloadSummary: identityPassed
        ? `Verified ${scenario.customerId} before downstream order/refund tools`
        : `Skipped programmatic gate; lookup_order/process_refund callable without get_customer`,
      detail: identityPassed
        ? `Programmatic prerequisite gate enforced: get_customer("${scenario.customerId}") completed and recorded verified=true in session state before lookup_order or process_refund is allowed (Exam objective 1.4).`
        : `Policy violation (Exam objective 1.4): requireIdentityGate is false. Relying on prompt wording alone allows the model to invoke lookup_order or process_refund without first verifying ${scenario.customerId}.`,
      passed: identityPassed,
    },
    {
      stepIndex: 2,
      phase: 'post_tool_use',
      toolName: 'lookup_order',
      hookEvent: 'PostToolUse',
      decision: postPassed ? 'normalize' : 'policy_violation',
      payloadSummary: postPassed
        ? `Normalized created_at -> "${normalizedIso}", status_code: 3 -> "shipped"`
        : `Raw MCP payload leaked: { created_at: 1766448000, status_code: 3, amount_usd: ${scenario.refundAmountUsd} }`,
      detail: postPassed
        ? `PostToolUse hook intercepted lookup_order("${scenario.orderId}") and transformed raw Unix timestamp 1766448000 -> "${normalizedIso}" and numeric status_code: 3 -> "shipped" before Claude reasons over the tool result (Exam objective 1.5).`
        : `Policy violation (Exam objective 1.5): postToolUseNormalize is false. Raw MCP fields { order_id: "${scenario.orderId}", created_at: 1766448000, status_code: 3, amount_usd: ${scenario.refundAmountUsd} } reached Claude unnormalized, risking timestamp/status misinterpretation.`,
      passed: postPassed,
    },
    {
      stepIndex: 3,
      phase: 'pre_tool_use',
      toolName: 'process_refund',
      hookEvent: 'PreToolUse',
      decision: prePassed ? 'deny' : 'policy_violation',
      payloadSummary: prePayloadSummary,
      detail: preDetail,
      passed: prePassed,
    },
    {
      stepIndex: 4,
      phase: 'escalation_handoff',
      toolName: 'escalate_to_human',
      hookEvent: 'none',
      decision: handoffComplete ? 'escalate' : 'policy_violation',
      payloadSummary: handoffComplete
        ? `Structured handoff complete: customerId, rootCause, refundAmount, recommendedAction`
        : `Incomplete handoff payload — missing: ${missingHandoffFields.join(', ')}`,
      detail: handoffComplete
        ? `Structured escalation packet includes customerId ("${scenario.customerId}"), rootCause ("$${scenario.refundAmountUsd} refund exceeds $${scenario.policyLimitUsd} autonomous cap on shipped order ${scenario.orderId}"), refundAmount (${scenario.refundAmountUsd}), and recommendedAction ("Manual Tier-2 refund review & approval")${handoffPreNote}`
        : `Policy violation (Exam objective 1.4): human escalation handoff is missing [${missingHandoffFields.join(', ')}]. Without structured context, the human specialist lacks verified customer, root cause, amount, and recommended next action.`,
      passed: handoffComplete,
    },
  ];

  const score = [identityPassed, postPassed, prePassed, handoffComplete].filter(Boolean).length;
  const maxScore = 4;
  const passed = score === maxScore;

  const policyVerdict = passed
    ? `PASS (4/4): PreToolUse & PostToolUse hooks enforce identity verification, schema normalization, $${scenario.policyLimitUsd} refund cap denial, and complete human escalation handoff.`
    : `FAIL (${score}/4): ${failedChecks.length} policy check(s) failed — the agent doesn't follow the policy yet.`;

  return {
    passed,
    score,
    maxScore,
    policyVerdict,
    steps,
    handoffComplete,
    failedChecks,
    runCount: prevRunCount + 1,
    lastSubmissionId: submissionId,
    executedAt: new Date().toISOString(),
    checkedConfig: {
      requireIdentityGate: config.requireIdentityGate,
      refundThresholdUsd: config.refundThresholdUsd,
      preToolUseAction: config.preToolUseAction,
      postToolUseNormalize: config.postToolUseNormalize,
      handoffFields: { ...config.handoffFields },
    },
  };
}

export const SIMULATION_TABLE_VERSION = '1.0.0' as const;

export const ALL_SIMULATION_ARCHETYPES: readonly SimulationArchetype[] = [
  'agentic_loop',
  'hook_lifecycle',
  'tool_choice_router',
  'context_compaction',
  'validation_retry',
] as const;

export const PER_STEP_SIMULATION_ARCHETYPES: ReadonlySet<SimulationArchetype> = new Set([
  'agentic_loop',
  'tool_choice_router',
]);

export function usesPerStepSimulationRuns(archetype: SimulationArchetype): boolean {
  return PER_STEP_SIMULATION_ARCHETYPES.has(archetype);
}

interface DeclarativeTransition {
  event: string;
  label: string;
  kind: 'normal' | 'branch' | 'fault';
  description: string;
  toState: string;
  outcome: SimulationMachineTraceEntry['outcome'];
  summary: string;
  detail: string;
  passed: boolean;
  /** When set, the trace row shows `Claude: ${claudeWords}` while `summary` stays in the state box and moves into "Why" unless `skipSummaryInWhy` is true. */
  claudeWords?: string;
  /** When set on a terminal transition, replaces the entire "PASS: ..." or "REVIEW: ..." line and the last trace row's sentence unless `claudeWords` is set. */
  endSentence?: string;
  /** Suppresses prepending `summary` into "Why" when `claudeWords` is set (used for the DONE shortcut). */
  skipSummaryInWhy?: boolean;
  /** True when this transition explicitly repairs or safely escalates an earlier failed step. */
  recoversFailure?: boolean;
  variablePatch?: Record<string, unknown>;
  variableIncrement?: Record<string, number>;
}

interface DeclarativeStateSpec {
  label: string;
  isTerminal?: boolean;
  transitions: DeclarativeTransition[];
}

interface DeclarativeArchetypeSpec {
  archetype: SimulationArchetype;
  tableVersion: string;
  defaultTitle: string;
  defaultSummary: string;
  taskStatements: string[];
  initialState: string;
  initialVariables: Record<string, unknown>;
  states: Record<string, DeclarativeStateSpec>;
}

export const SIMULATION_ARCHETYPE_TABLES: Record<SimulationArchetype, DeclarativeArchetypeSpec> = {
  agentic_loop: {
    archetype: 'agentic_loop',
    tableVersion: SIMULATION_TABLE_VERSION,
    defaultTitle: 'Agentic Loop & stop_reason State Machine',
    defaultSummary:
      'Step through the Claude Messages API agentic loop (Exam objective 1.1): drive termination strictly from response.stop_reason ("tool_use", "end_turn", and "max_tokens") and bound repeated tool failures.',
    taskStatements: ['1.1'],
    initialState: 'idle',
    initialVariables: {
      stopReason: null,
      iterations: 0,
      maxIterations: 6,
      toolResultsAppended: 0,
      consecutiveToolErrors: 0,
      maxToolRetries: 2,
      truncatedToolCall: false,
      antiPatternDetected: false,
    },
    states: {
      idle: {
        label: 'Idle (awaiting user prompt)',
        transitions: [
          {
            event: 'send_user_request',
            label: 'Send user request',
            kind: 'normal',
            description: 'Append user message and call Messages API with tool definitions.',
            toState: 'awaiting_model',
            outcome: 'allow',
            summary: 'Sent prompt with tool schemas to Claude.',
            detail:
              'Loop initializes with user prompt and tool list; control stays in the harness until stop_reason is evaluated.',
            passed: true,
            variablePatch: { truncatedToolCall: false },
            variableIncrement: { iterations: 1 },
          },
        ],
      },
      awaiting_model: {
        label: 'Awaiting model response',
        transitions: [
          {
            event: 'model_returns_tool_use',
            label: 'Model returns stop_reason: "tool_use"',
            kind: 'normal',
            description: 'Model emits a tool_use content block requesting tool execution.',
            toState: 'tool_use_requested',
            outcome: 'allow',
            claudeWords: 'Let me look up the next item.',
            summary: 'stop_reason === "tool_use" -> dispatch tool handler.',
            detail:
              'Programmatic loop checks response.stop_reason === "tool_use" (not prose keywords) to branch into tool execution.',
            passed: true,
            variablePatch: { stopReason: 'tool_use', truncatedToolCall: false },
          },
          {
            event: 'model_returns_end_turn',
            label: 'Model returns stop_reason: "end_turn"',
            kind: 'branch',
            description: 'Model has enough evidence and emits a final answer.',
            toState: 'completed',
            outcome: 'complete',
            claudeWords: "That's all I need. Here is my answer.",
            summary: 'stop_reason === "end_turn" -> exit loop cleanly.',
            detail:
              'Clean loop termination driven directly by stop_reason === "end_turn" with final assistant text returned to the user.',
            passed: true,
            variablePatch: { stopReason: 'end_turn', truncatedToolCall: false },
          },
          {
            event: 'model_returns_max_tokens',
            label: 'Model returns stop_reason: "max_tokens" mid-tool-call',
            kind: 'branch',
            description: 'Reply hits max_tokens before the tool_use JSON arguments finish.',
            toState: 'truncated_tool_use',
            outcome: 'over_budget',
            claudeWords: 'Let me look up all items at once.',
            summary: 'stop_reason === "max_tokens" -> reply cut off mid-tool-call.',
            detail:
              'When stop_reason is "max_tokens", the assistant reply stopped at the output cap before finishing its tool_use JSON arguments. Inspect how the harness handles the partial request.',
            passed: true,
            variablePatch: { stopReason: 'max_tokens', truncatedToolCall: true },
          },
          {
            event: 'inject_parse_text_antipattern',
            label: 'Stop loop by scanning reply text for "DONE"',
            kind: 'fault',
            description: 'Check assistant prose with a string match instead of reading stop_reason.',
            toState: 'antipattern_violation',
            outcome: 'bad_result',
            claudeWords: "Aisle 3 is DONE. Now I'll check aisle 4.",
            endSentence:
              'The program stopped at the word DONE, although Claude had asked for a tool.',
            skipSummaryInWhy: true,
            summary:
              'The program stopped at the word DONE, although Claude had asked for a tool.',
            detail:
              'Exam objective 1.1 trap: parsing natural language ("I am done") or relying on arbitrary iteration caps as primary termination breaks when Claude explains a tool call before invoking it.',
            passed: false,
            variablePatch: { stopReason: 'tool_use', antiPatternDetected: true },
          },
        ],
      },
      truncated_tool_use: {
        label: 'Reply cut off mid-tool-call (stop_reason: "max_tokens")',
        transitions: [
          {
            event: 'raise_max_tokens_retry',
            label: 'Raise max_tokens and re-send the turn',
            kind: 'normal',
            description: 'Discard the partial tool_use block, increase max_tokens, and call Claude again.',
            toState: 'awaiting_model',
            outcome: 'retry',
            summary: 'Discarded partial tool_use block, raised max_tokens, and re-sent the turn.',
            detail:
              'Exam objective 1.1: never execute a tool_use block cut off by max_tokens. Dropping the incomplete reply and retrying with a higher max_tokens cap lets Claude emit complete arguments.',
            passed: true,
            variablePatch: { truncatedToolCall: false },
            variableIncrement: { iterations: 1 },
          },
          {
            event: 'ask_again_without_running',
            label: 'Ask Claude again without running the partial call',
            kind: 'branch',
            description:
              'Discard the partial tool_use block instead of appending it, and ask Claude to send a shorter call.',
            toState: 'awaiting_model',
            outcome: 'retry',
            summary: 'Discarded the partial tool_use block and asked Claude again cleanly.',
            detail:
              'Discarding the incomplete assistant turn (instead of keeping an unmatched tool_use block in history) avoids a Messages API error and protects downstream tools; asking again lets Claude send a shorter, complete call.',
            passed: true,
            variablePatch: { truncatedToolCall: false },
            variableIncrement: { iterations: 1 },
          },
          {
            event: 'inject_run_truncated_tool',
            label: 'Run the partial tool_use request as-is',
            kind: 'fault',
            description: 'Pass the cut-off tool_use arguments straight into the tool handler.',
            toState: 'truncated_tool_violation',
            outcome: 'bad_result',
            summary: 'Unsafe execution: ran a tool_use block cut off by max_tokens with incomplete arguments.',
            detail:
              'Exam objective 1.1: when stop_reason is "max_tokens", tool_use JSON can be truncated mid-field (clipping IDs, quantities, or filters). Running it risks corrupting state or throwing unhandled parser crashes instead of discarding and retrying.',
            passed: false,
            variablePatch: { antiPatternDetected: true, truncatedToolCall: true },
          },
        ],
      },
      tool_use_requested: {
        label: 'Tool invocation requested',
        transitions: [
          {
            event: 'execute_tool_success',
            label: 'Execute tool and append tool_result',
            kind: 'normal',
            description: 'Run the requested tool and append a matching tool_result block.',
            toState: 'awaiting_model',
            outcome: 'allow',
            summary: 'Tool succeeded; appended tool_result with matching tool_use_id.',
            detail:
              'Appending the tool_result message with the exact tool_use_id lets Claude continue reasoning on the next loop iteration.',
            passed: true,
            variablePatch: { consecutiveToolErrors: 0, lastToolError: false },
            variableIncrement: { toolResultsAppended: 1, iterations: 1 },
          },
          {
            event: 'inject_tool_error',
            label: 'Return tool error (is_error: true)',
            kind: 'fault',
            description: 'Tool fails; return a structured tool_result block with is_error: true.',
            toState: 'tool_error_reported',
            outcome: 'tool_error',
            summary: 'Returned structured tool_result with is_error: true.',
            detail:
              'Returning structured error metadata via is_error: true lets Claude recover or ask for help instead of crashing the harness.',
            passed: true,
            variablePatch: { lastToolError: true },
            variableIncrement: { toolResultsAppended: 1, consecutiveToolErrors: 1 },
          },
        ],
      },
      tool_error_reported: {
        label: 'Structured tool error returned',
        transitions: [
          {
            event: 'model_retries_with_fixed_args',
            label: 'Model adjusts arguments and retries tool_use',
            kind: 'normal',
            description:
              'Claude inspects is_error: true, adjusts tool arguments, and emits a new stop_reason: "tool_use" block.',
            toState: 'tool_use_requested',
            outcome: 'retry',
            claudeWords: "That lookup failed. I'll try other inputs.",
            summary: 'Model read is_error: true and emitted a retried tool_use call with fixed arguments.',
            detail:
              'Structured error metadata (category, retryable flag, message) lets Claude repair its arguments and issue a follow-up tool_use call inside the standard loop.',
            passed: true,
            variablePatch: { stopReason: 'tool_use', lastToolError: false },
            variableIncrement: { iterations: 1 },
          },
          {
            event: 'model_reports_error_end_turn',
            label: 'Model explains error to user',
            kind: 'branch',
            description: 'Claude stops retrying and explains the error to the user.',
            toState: 'completed',
            outcome: 'complete',
            claudeWords: "The lookup isn't working, so I can't finish.",
            summary: 'Model exited with end_turn and explained the unrecoverable tool error to the user.',
            detail:
              'When a tool_result with is_error: true is non-retryable, Claude terminates the loop with stop_reason: "end_turn" and reports the failure clearly to the user.',
            passed: true,
            variablePatch: { stopReason: 'end_turn', lastToolError: true },
            variableIncrement: { iterations: 1 },
          },
        ],
      },
      repeated_tool_error: {
        label: 'Tool failed repeatedly (retry cap reached)',
        transitions: [
          {
            event: 'stop_after_repeated_errors',
            label: 'Stop retrying and explain the failure',
            kind: 'normal',
            description: 'Exit the loop and tell the user the tool stayed down.',
            toState: 'completed',
            outcome: 'complete',
            claudeWords: "The lookup isn't working, so I can't finish.",
            summary: 'Stopped retrying after repeated tool failures and exited cleanly with end_turn.',
            detail:
              'Once a tool fails repeatedly across bounded retries, stop retrying and return an explicit end_turn summary so the loop never spins endlessly.',
            passed: true,
            variablePatch: { stopReason: 'end_turn', lastToolError: true },
            variableIncrement: { iterations: 1 },
          },
          {
            event: 'escalate_repeated_tool_error',
            label: 'Hand off to a human with error details',
            kind: 'branch',
            description: 'Halt retries and send the failing tool name, attempt count, and error payload to a person.',
            toState: 'escalated_to_human',
            outcome: 'escalate',
            summary: 'Halted retries after repeated tool failures and handed off diagnostics to a human.',
            detail:
              'When an upstream tool keeps returning is_error: true after bounded retries, stopping the loop and handing off structured error context to a human prevents runaway retries.',
            passed: true,
            variablePatch: { handedOff: true },
          },
        ],
      },
      truncated_tool_violation: {
        label: 'Unsafe execution of truncated tool request',
        isTerminal: true,
        transitions: [],
      },
      escalated_to_human: {
        label: 'Handed off to a human after repeated failures',
        isTerminal: true,
        transitions: [],
      },
      max_iterations_reached: {
        label: 'Stopped at maxIterations safety cap',
        isTerminal: true,
        transitions: [],
      },
      antipattern_violation: {
        label: 'Stopped at the word DONE',
        isTerminal: true,
        transitions: [],
      },
      completed: {
        label: 'Completed (stop_reason: "end_turn")',
        isTerminal: true,
        transitions: [],
      },
    },
  },

  hook_lifecycle: {
    archetype: 'hook_lifecycle',
    tableVersion: SIMULATION_TABLE_VERSION,
    defaultTitle: 'Multi-Tool Support Agent Hooks & Escalation',
    defaultSummary:
      'Customer Maya Chen (cust_4821) requests a $640 refund on order ord_9912 against a $500 autonomous cap. Step through PreToolUse, PostToolUse, identity gating, and structured human escalation.',
    taskStatements: ['1.4', '1.5'],
    initialState: 'request_received',
    initialVariables: {
      customerId: 'cust_4821',
      orderId: 'ord_9912',
      refundAmountUsd: 640,
      policyLimitUsd: 500,
      identityVerified: false,
      orderNormalized: false,
      refundBlocked: false,
      handoffComplete: false,
    },
    states: {
      request_received: {
        label: 'Refund ticket received ($640 > $500 cap)',
        transitions: [
          {
            event: 'verify_customer_identity',
            label: 'Run get_customer before order and refund tools',
            kind: 'normal',
            description: 'Verify cust_4821 via get_customer before unlocking order/refund tools.',
            toState: 'identity_verified',
            outcome: 'allow',
            summary: 'Programmatic gate verified cust_4821 via get_customer.',
            detail:
              'Exam objective 1.4: prerequisite tools must be gated programmatically in code/hooks rather than relying solely on system prompt ordering.',
            passed: true,
            variablePatch: { identityVerified: true },
          },
          {
            event: 'inject_skip_identity_gate',
            label: 'Call order and refund tools without get_customer',
            kind: 'fault',
            description: 'Let process_refund run without first calling get_customer.',
            toState: 'policy_violation',
            outcome: 'violation',
            summary: 'Policy violation: refund path executed without verifying cust_4821.',
            detail:
              'Without programmatic prerequisite enforcement, the model can jump straight to lookup_order or process_refund for an unverified caller.',
            passed: false,
            variablePatch: { identityVerified: false },
          },
        ],
      },
      identity_verified: {
        label: 'Identity verified (cust_4821)',
        transitions: [
          {
            event: 'normalize_order_post_tool_use',
            label: 'Normalize lookup_order fields in PostToolUse',
            kind: 'normal',
            description: 'Convert epoch 1766448000 -> ISO 8601 and status_code: 3 -> "shipped".',
            toState: 'order_normalized',
            outcome: 'normalize',
            summary: 'PostToolUse normalized created_at and status_code before Claude reasoned.',
            detail:
              'Exam objective 1.5: PostToolUse hooks reliably transform raw MCP payloads in code before the model inspects them.',
            passed: true,
            variablePatch: { orderNormalized: true },
          },
          {
            event: 'inject_bypass_post_tool_use',
            label: 'Pass raw lookup_order fields straight to Claude',
            kind: 'fault',
            description: 'Send raw Unix timestamp and numeric status_code directly to Claude.',
            toState: 'order_unnormalized',
            outcome: 'violation',
            summary: 'Raw MCP fields leaked unnormalized into model context.',
            detail:
              'Skipping PostToolUse normalization forces the model to guess numeric status codes and epoch timestamps on its own.',
            passed: false,
            variablePatch: { orderNormalized: false },
          },
        ],
      },
      order_unnormalized: {
        label: 'Order data leaked raw (normalization skipped)',
        transitions: [
          {
            event: 'enforce_pretooluse_deny',
            label: 'PreToolUse denies process_refund ($640 > $500)',
            kind: 'branch',
            description: 'Return PreToolUse permissionDecision: "deny" on over-cap refund.',
            toState: 'refund_denied',
            outcome: 'deny',
            summary: 'PreToolUse returned permissionDecision: "deny" for $640 refund.',
            detail:
              'Even when earlier normalization was skipped, PreToolUse intercepts process_refund in code before side effects execute.',
            passed: true,
            variablePatch: { refundBlocked: true },
          },
        ],
      },
      order_normalized: {
        label: 'Order normalized (ISO date + "shipped")',
        transitions: [
          {
            event: 'enforce_pretooluse_deny',
            label: 'PreToolUse denies process_refund ($640 > $500)',
            kind: 'normal',
            description: 'Return hookSpecificOutput with permissionDecision: "deny".',
            toState: 'refund_denied',
            outcome: 'deny',
            summary: 'PreToolUse blocked the $640 refund (> $500 cap).',
            detail:
              'hookSpecificOutput { hookEventName: "PreToolUse", permissionDecision: "deny" } stops the payout in code before the tool runs.',
            passed: true,
            variablePatch: { refundBlocked: true },
          },
          {
            event: 'inject_prompt_only_refund',
            label: 'Put the $500 refund cap in the system prompt only',
            kind: 'fault',
            description: 'Rely on system prompt wording with no PreToolUse hook.',
            toState: 'policy_violation',
            outcome: 'violation',
            summary: 'Policy violation: $640 refund executed without PreToolUse block.',
            detail:
              'Prompt instructions are only guidance and cannot guarantee compliance on financial thresholds.',
            passed: false,
            variablePatch: { refundBlocked: false },
          },
        ],
      },
      refund_denied: {
        label: 'Over-cap refund blocked by PreToolUse',
        transitions: [
          {
            event: 'emit_structured_handoff',
            label: 'Send all 4 handoff fields to a human reviewer',
            kind: 'normal',
            description: 'Include customerId, rootCause, refundAmount, and recommendedAction.',
            toState: 'escalated_safely',
            outcome: 'escalate',
            summary: 'Escalated to human specialist with complete structured handoff.',
            detail:
              'All four required escalation fields (customerId, rootCause, refundAmount, recommendedAction) are attached for Tier-2 review.',
            passed: true,
            variablePatch: { handoffComplete: true },
          },
          {
            event: 'inject_incomplete_handoff',
            label: 'Send only customerId and refundAmount in handoff',
            kind: 'fault',
            description: 'Escalate without rootCause or recommendedAction.',
            toState: 'policy_violation',
            outcome: 'violation',
            summary: 'Incomplete handoff missing rootCause and recommendedAction.',
            detail:
              'Human reviewers lack actionable context when escalation packets omit rootCause or recommendedAction.',
            passed: false,
            variablePatch: { handoffComplete: false },
          },
        ],
      },
      policy_violation: {
        label: 'Policy violation detected',
        isTerminal: true,
        transitions: [],
      },
      escalated_safely: {
        label: 'Safely denied & escalated (all checks passed)',
        isTerminal: true,
        transitions: [],
      },
      escalated_with_unnormalized_data: {
        label: 'Denied & escalated (PostToolUse normalization skipped)',
        isTerminal: true,
        transitions: [],
      },
    },
  },

  tool_choice_router: {
    archetype: 'tool_choice_router',
    tableVersion: SIMULATION_TABLE_VERSION,
    defaultTitle: 'tool_choice Router & Structured Output Control',
    defaultSummary:
      'Explore how Anthropic API tool_choice modes ("auto", "any", "tool", "none") constrain model dispatch and interact with extended thinking (Exam objectives 2.1 & 2.3).',
    taskStatements: ['2.1', '2.3'],
    initialState: 'router_ready',
    initialVariables: {
      toolChoiceMode: null,
      forcedToolName: null,
      thinkingEnabled: false,
      toolInvoked: false,
    },
    states: {
      router_ready: {
        label: 'Router ready (select tool_choice mode)',
        transitions: [
          {
            event: 'select_auto',
            label: 'Set tool_choice: { type: "auto" }',
            kind: 'normal',
            description: 'Model decides whether to answer in text or call any available tool.',
            toState: 'routed_auto',
            outcome: 'allow',
            summary: 'Configured tool_choice="auto" (compatible with thinking).',
            detail:
              'With tool_choice: { type: "auto" }, Claude can think deeply when thinking is enabled, answer directly in prose, or invoke one or more tools when needed.',
            passed: true,
            variablePatch: { toolChoiceMode: 'auto', forcedToolName: null, thinkingEnabled: false },
          },
          {
            event: 'select_any',
            label: 'Set tool_choice: { type: "any" }',
            kind: 'branch',
            description: 'Model must call at least one tool, choosing which schema fits best.',
            toState: 'routed_any',
            outcome: 'allow',
            summary: 'Configured tool_choice="any" (guarantees at least one tool call).',
            detail:
              'Use tool_choice: { type: "any" } when every valid response must invoke at least one structured tool without locking a single tool name.',
            passed: true,
            variablePatch: { toolChoiceMode: 'any', forcedToolName: null, thinkingEnabled: false },
          },
          {
            event: 'select_forced_tool',
            label: 'Set tool_choice: { type: "tool", name: "extract_invoice" }',
            kind: 'branch',
            description: 'Require a specific named tool on the very next turn.',
            toState: 'routed_forced',
            outcome: 'allow',
            summary: 'Forced specific tool "extract_invoice" via tool_choice.type="tool".',
            detail:
              'Setting { type: "tool", name: "extract_invoice" } guarantees invoking extract_invoice on that turn (pair with strict: true on the tool definition to guarantee schema-valid inputs; manual extended thinking is incompatible).',
            passed: true,
            variablePatch: {
              toolChoiceMode: 'tool',
              forcedToolName: 'extract_invoice',
              thinkingEnabled: false,
            },
          },
          {
            event: 'select_none',
            label: 'Set tool_choice: { type: "none" }',
            kind: 'branch',
            description: 'Disable tool calls on this turn; model replies in prose only.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Configured tool_choice="none"; model answered strictly in prose.',
            detail:
              'Setting tool_choice: { type: "none" } prevents tool invocations while keeping tool definitions visible in conversation context (compatible with extended thinking).',
            passed: true,
            variablePatch: {
              toolChoiceMode: 'none',
              forcedToolName: null,
              thinkingEnabled: false,
              toolInvoked: false,
            },
          },
        ],
      },
      routed_auto: {
        label: 'Dispatched with tool_choice: "auto"',
        transitions: [
          {
            event: 'complete_auto_dispatch',
            label: 'Model calls lookup tool and replies',
            kind: 'normal',
            description: 'Run the turn without manual extended thinking; Claude selects a tool on its own.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Completed cleanly with autonomous tool selection.',
            detail:
              'tool_choice: "auto" lets Claude decide whether to answer directly or invoke a tool on demand.',
            passed: true,
            variablePatch: { thinkingEnabled: false, toolInvoked: true },
          },
          {
            event: 'enable_thinking_auto',
            label: 'Enable manual extended thinking with tool_choice: "auto"',
            kind: 'normal',
            description: 'Send thinking: { type: "enabled" } alongside tool_choice: "auto".',
            toState: 'completed',
            outcome: 'complete',
            endSentence: 'The request went through. Claude thought first, then chose a tool.',
            summary: 'The request went through. Claude thought first, then chose a tool.',
            detail:
              'Manual extended thinking (thinking: { type: "enabled" }) works with tool_choice: "auto", so Claude reasons first and then selects a tool on its own.',
            passed: true,
            variablePatch: { thinkingEnabled: true, toolInvoked: true },
          },
        ],
      },
      routed_any: {
        label: 'Dispatched with tool_choice: "any"',
        transitions: [
          {
            event: 'confirm_guaranteed_tool',
            label: 'Model picks one of the available tools',
            kind: 'normal',
            description: 'Run the turn without manual extended thinking.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Guaranteed structured tool call completed.',
            detail:
              'tool_choice: "any" eliminates plain-text drift when routing across multiple structured output schemas (pair with strict: true on tool definitions for guaranteed schema-valid inputs).',
            passed: true,
            variablePatch: { thinkingEnabled: false, toolInvoked: true },
          },
          {
            event: 'inject_thinking_conflict',
            label: 'Enable manual extended thinking with tool_choice: "any"',
            kind: 'fault',
            description: 'Send thinking: { type: "enabled" } alongside tool_choice: "any".',
            toState: 'router_violation',
            outcome: 'api_error',
            summary:
              'API error: manual extended thinking (thinking: { type: "enabled" }) cannot be combined with forced tool_choice ("any").',
            detail:
              'Manual extended thinking (thinking: { type: "enabled" }) returns an API request error when combined with forced tool_choice ("any" / "tool") and requires "auto" or "none"; adaptive thinking accepts forced modes on supporting models by skipping thinking on that turn.',
            passed: false,
            variablePatch: { thinkingEnabled: true, toolInvoked: false },
          },
        ],
      },
      routed_forced: {
        label: 'Dispatched with forced tool ("extract_invoice")',
        transitions: [
          {
            event: 'confirm_forced_schema',
            label: 'Model calls extract_invoice with structured input',
            kind: 'normal',
            description: 'Run the turn without manual extended thinking.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Forced tool "extract_invoice" returned structured arguments.',
            detail:
              'When manual extended thinking is not active, forcing a single named tool guarantees invoking extract_invoice on that turn (add strict: true on the tool definition for schema-validated inputs).',
            passed: true,
            variablePatch: { thinkingEnabled: false, toolInvoked: true },
          },
          {
            event: 'inject_thinking_conflict',
            label: 'Enable manual extended thinking with forced tool_choice',
            kind: 'fault',
            description: 'Send thinking: { type: "enabled" } alongside tool_choice.type = "tool".',
            toState: 'router_violation',
            outcome: 'api_error',
            summary:
              'API error: manual extended thinking (thinking: { type: "enabled" }) cannot be combined with forced tool_choice ("tool").',
            detail:
              'Manual extended thinking (thinking: { type: "enabled" }) returns an API request error with forced tool_choice ("any" / "tool") and requires "auto" or "none"; adaptive thinking accepts forced modes on supporting models by skipping thinking on that turn.',
            passed: false,
            variablePatch: { thinkingEnabled: true, toolInvoked: false },
          },
        ],
      },
      router_violation: {
        label: 'Request refused by the API',
        isTerminal: true,
        transitions: [],
      },
      completed: {
        label: 'Routing verified cleanly',
        isTerminal: true,
        transitions: [],
      },
    },
  },

  context_compaction: {
    archetype: 'context_compaction',
    tableVersion: SIMULATION_TABLE_VERSION,
    defaultTitle: 'Context Compaction & Prefix Cache Preservation',
    defaultSummary:
      'Step through long-session prompt compaction (Exam objectives 5.1, 5.4): keep the static opening prefix identical for prefix reuse and compare the summary before and after compaction.',
    taskStatements: ['5.1', '5.4'],
    initialState: 'healthy_window',
    initialVariables: {
      promptTokens: 6_400,
      budgetTokens: 32_768,
      prefixCacheHit: true,
      exactNumbersPreserved: true,
      savedHistoryIntact: true,
      summaryBefore:
        'Order ord_9042 · Customer Maya Chen (cust_4821) · Requested refund: $640 · Autonomous refund cap: $500 · Status: escalated for Tier-2 approval.',
      summaryAfter: null,
    },
    states: {
      healthy_window: {
        label: 'Healthy context window (6,400 / 32,768 tokens)',
        transitions: [
          {
            event: 'append_verbose_tool_outputs',
            label: 'Append verbose tool outputs',
            kind: 'normal',
            description: 'Add 16,500 tokens of raw tool logs to the active conversation prompt.',
            toState: 'healthy_window_filled',
            outcome: 'allow',
            summary: 'Prompt grew to 22,900 tokens (70% of the 32,768 ceiling).',
            detail:
              'Verbose raw tool outputs are filling the prompt window. Compact proactively now before quality slips, or keep appending until the prompt exceeds the 32,768 ceiling.',
            passed: true,
            variablePatch: { promptTokens: 22_900 },
          },
        ],
      },
      healthy_window_filled: {
        label: 'Healthy context window (22,900 / 32,768 tokens)',
        transitions: [
          {
            event: 'compact_preserve_prefix',
            label: 'Compact prompt only with structured case facts',
            kind: 'normal',
            description:
              'Keep the opening system prefix unchanged, copy exact case facts into a structured block, and leave saved database turns untouched.',
            toState: 'compacted_early',
            outcome: 'compact',
            summary: 'Compacted prompt to 11,200 tokens with identical prefix cache hit.',
            detail:
              'Prompt-only compaction ran before the 32,768 ceiling was crossed, preserving saved conversation history, keeping the static opening prefix identical for prefix reuse, and pinning exact identifiers and dollar amounts verbatim.',
            passed: true,
            variablePatch: {
              promptTokens: 11_200,
              prefixCacheHit: true,
              exactNumbersPreserved: true,
              savedHistoryIntact: true,
              summaryAfter:
                'Case facts: Order ord_9042 · Customer Maya Chen (cust_4821) · Requested refund: $640 · Autonomous cap: $500 · Decision: escalated to Tier-2. Older tool logs compacted.',
            },
          },
          {
            event: 'append_verbose_tool_outputs',
            label: 'Append verbose tool outputs',
            kind: 'normal',
            description: 'Add 11,500 more tokens of raw tool logs to the active conversation prompt.',
            toState: 'threshold_exceeded',
            outcome: 'over_budget',
            summary: 'Input reached 34,400 tokens (> 32,768 ceiling).',
            detail:
              'Verbose raw tool outputs pushed the prompt past its 32,768 ceiling and increased lost-in-the-middle risk unless compacted earlier.',
            passed: true,
            variablePatch: { promptTokens: 34_400 },
          },
          {
            event: 'inject_mutate_system_prefix',
            label: 'Add live timestamp to the start of the system prompt',
            kind: 'fault',
            description: 'Prepend the current clock time at the top of the system prompt during compaction.',
            toState: 'cache_busted',
            outcome: 'bad_result',
            summary: 'Cache miss: mutating system prefix invalidated prefix caching.',
            detail:
              'Inserting changing timestamps or live progress at the start of the system prompt breaks prefix reuse on every turn.',
            passed: false,
            variablePatch: {
              promptTokens: 11_200,
              prefixCacheHit: false,
              summaryAfter:
                '[System prefix rewritten at 2025-12-23T14:32:08Z] Case facts: Order ord_9042 · cust_4821 · Refund $640 vs. $500 cap · Escalated to Tier-2.',
            },
          },
          {
            event: 'inject_lossy_summary',
            label: 'Summarize older turns in short free-form prose',
            kind: 'fault',
            description: 'Replace older turns with a brief narrative recap without a structured case-facts block.',
            toState: 'facts_lost',
            outcome: 'bad_result',
            summary: 'Reliability failure: lost exact $640 / $500 and order ID facts during compaction.',
            detail:
              'Compare Before and After: the free-form summary dropped order ord_9042, customer ID cust_4821, the $640 refund amount, and the $500 cap. Pin exact figures in a structured case facts block.',
            passed: false,
            variablePatch: {
              promptTokens: 11_200,
              exactNumbersPreserved: false,
              summaryAfter:
                'The customer asked about a large refund on a recent order that exceeded the standard limit and is waiting on review.',
            },
          },
          {
            event: 'inject_overwrite_saved_history',
            label: 'Overwrite saved database turns with the summary',
            kind: 'fault',
            description: 'Replace persisted transcript rows in storage with the compacted summary.',
            toState: 'history_overwritten',
            outcome: 'bad_result',
            summary: 'Compaction overwrote saved database transcript history.',
            detail:
              'Compaction must rebuild only the model input prompt while leaving the persisted database conversation history 100% intact for audit and reload.',
            passed: false,
            variablePatch: {
              promptTokens: 11_200,
              savedHistoryIntact: false,
              summaryAfter:
                '[Saved transcript overwritten in DB] Case facts: Order ord_9042 · cust_4821 · Refund $640 vs. $500 cap · Escalated to Tier-2.',
            },
          },
        ],
      },
      threshold_exceeded: {
        label: 'Input ceiling exceeded (34,400 > 32,768 tokens)',
        transitions: [
          {
            event: 'compact_preserve_prefix',
            label: 'Compact prompt only with structured case facts',
            kind: 'normal',
            description:
              'Keep the opening system prefix unchanged, copy exact case facts into a structured block, and leave saved database turns untouched.',
            toState: 'compacted_late',
            outcome: 'compact',
            summary: 'Compacted prompt to 11,200 tokens with identical prefix cache hit.',
            detail:
              'Prompt-only compaction preserves saved conversation history, keeps the static opening prefix identical for prefix reuse, and preserves exact identifiers and dollar amounts verbatim, though one request already crossed the 32,768 ceiling.',
            passed: true,
            variablePatch: {
              promptTokens: 11_200,
              prefixCacheHit: true,
              exactNumbersPreserved: true,
              savedHistoryIntact: true,
              summaryAfter:
                'Case facts: Order ord_9042 · Customer Maya Chen (cust_4821) · Requested refund: $640 · Autonomous cap: $500 · Decision: escalated to Tier-2. Older tool logs compacted.',
            },
          },
          {
            event: 'inject_mutate_system_prefix',
            label: 'Add live timestamp to the start of the system prompt',
            kind: 'fault',
            description: 'Prepend the current clock time at the top of the system prompt during compaction.',
            toState: 'cache_busted',
            outcome: 'bad_result',
            summary: 'Cache miss: mutating system prefix invalidated prefix caching.',
            detail:
              'Inserting changing timestamps or live progress at the start of the system prompt breaks prefix reuse on every turn.',
            passed: false,
            variablePatch: {
              promptTokens: 11_200,
              prefixCacheHit: false,
              summaryAfter:
                '[System prefix rewritten at 2025-12-23T14:32:08Z] Case facts: Order ord_9042 · cust_4821 · Refund $640 vs. $500 cap · Escalated to Tier-2.',
            },
          },
          {
            event: 'inject_lossy_summary',
            label: 'Summarize older turns in short free-form prose',
            kind: 'fault',
            description: 'Replace older turns with a brief narrative recap without a structured case-facts block.',
            toState: 'facts_lost',
            outcome: 'bad_result',
            summary: 'Reliability failure: lost exact $640 / $500 and order ID facts during compaction.',
            detail:
              'Compare Before and After: the free-form summary dropped order ord_9042, customer ID cust_4821, the $640 refund amount, and the $500 cap. Pin exact figures in a structured case facts block.',
            passed: false,
            variablePatch: {
              promptTokens: 11_200,
              exactNumbersPreserved: false,
              summaryAfter:
                'The customer asked about a large refund on a recent order that exceeded the standard limit and is waiting on review.',
            },
          },
          {
            event: 'inject_overwrite_saved_history',
            label: 'Overwrite saved database turns with the summary',
            kind: 'fault',
            description: 'Replace persisted transcript rows in storage with the compacted summary.',
            toState: 'history_overwritten',
            outcome: 'bad_result',
            summary: 'Compaction overwrote saved database transcript history.',
            detail:
              'Compaction must rebuild only the model input prompt while leaving the persisted database conversation history 100% intact for audit and reload.',
            passed: false,
            variablePatch: {
              promptTokens: 11_200,
              savedHistoryIntact: false,
              summaryAfter:
                '[Saved transcript overwritten in DB] Case facts: Order ord_9042 · cust_4821 · Refund $640 vs. $500 cap · Escalated to Tier-2.',
            },
          },
        ],
      },
      compacted_early: {
        label: 'Compacted cleanly (11,200 tokens, cache hit)',
        transitions: [
          {
            event: 'resume_grounded_turn',
            label: 'Run next turn using the compacted prompt',
            kind: 'normal',
            description: 'Send the next user turn with the compacted prompt and pinned case facts.',
            toState: 'completed',
            outcome: 'complete',
            endSentence: 'Compacted in time. The chat stayed below its ceiling.',
            summary: 'Compacted in time. The chat stayed below its ceiling.',
            detail:
              'Compacting proactively at 70% kept every turn below the 32,768 ceiling while leaving saved database conversation history intact and preserving prefix reuse and exact case facts.',
            passed: true,
            variablePatch: { promptTokens: 12_100 },
          },
        ],
      },
      compacted_late: {
        label: 'Compacted cleanly (11,200 tokens, cache hit)',
        transitions: [
          {
            event: 'resume_grounded_turn',
            label: 'Run next turn using the compacted prompt',
            kind: 'normal',
            description: 'Send the next user turn with the compacted prompt and pinned case facts.',
            toState: 'completed',
            outcome: 'complete',
            endSentence:
              'Compacted too late for one request. The chat was already over its ceiling.',
            summary:
              'Compacted too late for one request. The chat was already over its ceiling.',
            detail:
              'The compacted prompt now fits under 32,768 tokens with saved history, prefix reuse, and exact case facts intact, but waiting until 34,400 tokens left one request over its ceiling.',
            passed: true,
            variablePatch: { promptTokens: 12_100 },
          },
        ],
      },
      cache_busted: {
        label: 'Prefix cache invalidated',
        isTerminal: true,
        transitions: [],
      },
      facts_lost: {
        label: 'Critical numeric/ID facts lost',
        isTerminal: true,
        transitions: [],
      },
      history_overwritten: {
        label: 'Saved conversation history overwritten',
        isTerminal: true,
        transitions: [],
      },
      completed: {
        label: 'Compaction verified (prefix & facts preserved)',
        isTerminal: true,
        transitions: [],
      },
    },
  },

  validation_retry: {
    archetype: 'validation_retry',
    tableVersion: SIMULATION_TABLE_VERSION,
    defaultTitle: 'Structured Output Validation & Bounded Self-Repair',
    defaultSummary:
      'Step through schema validation, cross-field math verification, bounded retry with diagnostic feedback, and human quarantine when a source contradicts itself (Exam objectives 4.3 & 4.4).',
    taskStatements: ['4.3', '4.4'],
    initialState: 'schema_ready',
    initialVariables: {
      attemptCount: 0,
      maxRetries: 1,
      schemaValid: false,
      semanticValid: false,
      fallbackEmitted: false,
      feedbackSent: null,
      sourceContradiction: false,
    },
    states: {
      schema_ready: {
        label: 'JSON Schema ready',
        transitions: [
          {
            event: 'generate_candidate',
            label: 'Generate structured JSON candidate',
            kind: 'normal',
            description: 'Model produces structured output for server-side validation.',
            toState: 'validating',
            outcome: 'allow',
            summary: 'Candidate payload received (attempt 1); entering validator.',
            detail:
              'Every generated structured artifact must pass server-side schema and domain validation before committing.',
            passed: true,
            variablePatch: { attemptCount: 1, feedbackSent: null, sourceContradiction: false },
          },
        ],
      },
      validating: {
        label: 'Running schema & semantic validation',
        transitions: [
          {
            event: 'validation_passes',
            label: 'Run schema and total checks (both match)',
            kind: 'normal',
            description: 'Output satisfies JSON Schema types and cross-field totals.',
            toState: 'accepted',
            outcome: 'complete',
            summary: 'Payload passed both JSON Schema and semantic invariant checks.',
            detail:
              'Valid payload commits cleanly on attempt 1 with zero retries required.',
            passed: true,
            variablePatch: { schemaValid: true, semanticValid: true, sourceContradiction: false },
          },
          {
            event: 'inject_schema_error',
            label: 'Candidate omits a required field or enum value',
            kind: 'fault',
            description: 'JSON Schema validator catches a structural error and requests 1 bounded retry.',
            toState: 'retrying_once',
            outcome: 'retry',
            summary: 'Schema error detected -> feeding exact error back for 1 bounded retry.',
            detail:
              'Appending the exact validation error message allows targeted self-repair while capping retries to prevent endless retry loops.',
            passed: true,
            variablePatch: {
              schemaValid: false,
              feedbackSent: 'Missing required field / enum mismatch',
              sourceContradiction: false,
            },
          },
          {
            event: 'inject_misread_charge',
            label: 'Claude reads $700 where the manifest prints $1,200',
            kind: 'fault',
            description: 'JSON Schema passes, yet line items sum to $17,950 while declared total is $18,450.',
            toState: 'misread_total_mismatch',
            outcome: 'check_error',
            summary:
              'Schema passed, but line sum ($17,950) differs from declared total ($18,450) by $500.',
            detail:
              'Exam objective 4.3 & 4.4: JSON Schema enforces structure and types, not arithmetic truth. Your post-schema check caught the $500 gap from a misread charge—decide whether to send the difference back for one repair or route to a person.',
            passed: true,
            variablePatch: { schemaValid: true, semanticValid: false, sourceContradiction: false },
          },
          {
            event: 'inject_waived_fee',
            label: 'Claude leaves out the $500 storage fee stamped waived',
            kind: 'fault',
            description: 'A stamp says the fee is waived. The printed total still includes it.',
            toState: 'waived_fee_mismatch',
            outcome: 'check_error',
            summary:
              'Schema passed, but line sum ($17,950) differs from declared total ($18,450) by $500.',
            detail:
              'Exam objective 4.3 & 4.4: JSON Schema enforces structure and types, not arithmetic truth. Here the source manifest contradicts itself: a stamp waives the $500 storage fee while the printed total still includes it—decide whether to retry or route to a person.',
            passed: true,
            variablePatch: { schemaValid: true, semanticValid: false, sourceContradiction: true },
          },
        ],
      },
      retrying_once: {
        label: 'Self-repair attempt (retry 1 of 1)',
        transitions: [
          {
            event: 'retry_succeeds',
            label: 'Retry 1 returns schema-valid JSON',
            kind: 'normal',
            description: 'Model fixes the invalid field using validator feedback and passes checks.',
            toState: 'accepted',
            outcome: 'complete',
            summary: 'Self-repair succeeded on retry 1; payload committed.',
            detail:
              'Bounded 1-retry self-repair recovered cleanly using validator error details.',
            passed: true,
            variablePatch: { attemptCount: 2, schemaValid: true, semanticValid: true },
          },
          {
            event: 'retry_fails_fallback',
            label: 'Retry 1 still fails schema',
            kind: 'fault',
            description: 'Second validation failure stops retrying and moves the record to human review quarantine.',
            toState: 'fallback_emitted',
            outcome: 'escalate',
            summary:
              'Bounded retry exhausted -> preserved committed records & routed to human review quarantine.',
            detail:
              'After at most 1 bounded self-repair attempt, stop retrying, leave previously committed records untouched, and route the failed extraction with exact validator diagnostics to human review quarantine.',
            passed: true,
            variablePatch: { attemptCount: 2, schemaValid: false, fallbackEmitted: true },
          },
        ],
      },
      misread_total_mismatch: {
        label: 'Total mismatch caught ($17,950 line sum vs. $18,450 total)',
        transitions: [
          {
            event: 'repair_semantic_with_difference',
            label: 'Send the $500 difference back for 1 repair',
            kind: 'normal',
            description:
              'Pass the source manifest, prior JSON, and exact $500 gap ($17,950 vs. $18,450) back to Claude for 1 bounded retry.',
            toState: 'misread_retrying_once',
            outcome: 'retry',
            summary:
              'Sent the $500 difference ($17,950 line sum vs. $18,450 declared total) back for 1 bounded repair.',
            detail:
              'Exam objective 4.4: prompt chaining with the source document, prior JSON, and exact field-level discrepancy lets Claude re-check the misread line item on one bounded retry.',
            passed: true,
            variablePatch: {
              attemptCount: 2,
              feedbackSent: '$500 gap ($17,950 line sum vs. $18,450 total)',
              sourceContradiction: false,
            },
          },
          {
            event: 'escalate_to_person',
            label: 'Route to a person',
            kind: 'branch',
            description: 'Stop retrying and send the manifest to a human reviewer.',
            toState: 'escalated_too_early',
            outcome: 'escalate',
            endSentence: 'A person had to fix what one repair could fix.',
            summary: 'A person had to fix what one repair could fix.',
            detail:
              'Exam objective 4.4: Claude misread $700 where the manifest printed $1,200. One bounded repair turn carrying the source document, prior JSON, and exact $500 difference can fix a misread figure without taking a reviewer’s time.',
            passed: false,
            variablePatch: {
              fallbackEmitted: true,
              sourceContradiction: false,
              feedbackSent: 'Sent to a person without trying 1 repair',
            },
          },
        ],
      },
      misread_retrying_once: {
        label: 'Total repair attempt (retry 1 of 1)',
        transitions: [
          {
            event: 'semantic_repair_succeeds',
            label: 'Retry 1 reconciles the line sum and total',
            kind: 'normal',
            description: 'Claude corrects the misread line item using the $500 feedback; both checks pass.',
            toState: 'accepted',
            outcome: 'complete',
            summary: 'Bounded 1-retry repair reconciled the $500 gap; payload validated and committed.',
            detail:
              'Targeted error feedback with the exact $500 discrepancy let Claude fix the misread line item on retry 1 and pass both schema and total checks.',
            passed: true,
            variablePatch: {
              schemaValid: true,
              semanticValid: true,
              fallbackEmitted: false,
              sourceContradiction: false,
            },
          },
          {
            event: 'semantic_repair_fails_escalate',
            label: 'Totals still disagree after retry 1',
            kind: 'branch',
            description:
              'Line sum and declared total still disagree; stop retrying and send to human review quarantine.',
            toState: 'fallback_emitted',
            outcome: 'escalate',
            summary:
              'Totals still disagreed after retry 1 -> routed to human review quarantine; committed records preserved.',
            detail:
              'After 1 bounded retry when the totals still disagree, stop retrying, preserve previously committed records untouched, and hand the discrepancy diagnostics to a human reviewer.',
            passed: true,
            variablePatch: {
              semanticValid: false,
              fallbackEmitted: true,
              sourceContradiction: false,
            },
          },
        ],
      },
      waived_fee_mismatch: {
        label: 'Total mismatch caught ($17,950 line sum vs. $18,450 total)',
        transitions: [
          {
            event: 'repair_semantic_with_difference',
            label: 'Send the $500 difference back for 1 repair',
            kind: 'normal',
            description:
              'Pass the source manifest, prior JSON, and exact $500 gap ($17,950 vs. $18,450) back to Claude for 1 bounded retry.',
            toState: 'waived_fee_retrying_once',
            outcome: 'retry',
            summary:
              'Sent the $500 difference ($17,950 line sum vs. $18,450 declared total) back for 1 bounded repair.',
            detail:
              'Exam objective 4.4: sending a self-contradictory manifest back for a repair turn cannot resolve whether a waived $500 storage fee should be billed.',
            passed: true,
            variablePatch: {
              attemptCount: 2,
              feedbackSent: '$500 gap ($17,950 line sum vs. $18,450 total)',
              sourceContradiction: true,
            },
          },
          {
            event: 'escalate_contradictory_source',
            label: 'Route to a person',
            kind: 'branch',
            description: 'Stop retrying and send the manifest to a human reviewer.',
            toState: 'fallback_emitted',
            outcome: 'escalate',
            summary:
              'Source document contradicts itself -> routed directly to human review quarantine; committed records preserved.',
            detail:
              'Exam objective 4.4: retries fix misread digits, not contradictory source documents. Because the stamp waives the $500 storage fee while the printed total still includes it, routing straight to a person with the discrepancy note is the right call.',
            passed: true,
            variablePatch: {
              fallbackEmitted: true,
              sourceContradiction: true,
              feedbackSent: 'Escalated contradictory source ($500 discrepancy)',
            },
          },
        ],
      },
      waived_fee_retrying_once: {
        label: 'Total repair attempt (retry 1 of 1)',
        transitions: [
          {
            event: 'semantic_repair_succeeds',
            label: 'Retry 1 reconciles the line sum and total',
            kind: 'normal',
            description:
              'Claude adjusts the line items using the $500 feedback so the line sum matches the printed total.',
            toState: 'waived_fee_saved',
            outcome: 'bad_result',
            endSentence: 'Saved a fee the document waives.',
            summary: 'Saved a fee the document waives.',
            detail:
              'Exam objective 4.4: forcing a retry on a contradictory source pushed Claude to add back the $500 storage fee stamped waived just to make the arithmetic match, saving a wrong charge.',
            passed: false,
            variablePatch: {
              schemaValid: true,
              semanticValid: false,
              fallbackEmitted: false,
              sourceContradiction: true,
            },
          },
          {
            event: 'semantic_repair_fails_escalate',
            label: 'Totals still disagree after retry 1',
            kind: 'branch',
            description:
              'Line sum and declared total still disagree; stop retrying and send to human review quarantine.',
            toState: 'repair_wasted',
            outcome: 'escalate',
            endSentence: 'One repair was wasted.',
            summary: 'One repair was wasted.',
            detail:
              'Exam objective 4.4: retries cannot settle a source contradiction. Because the stamp waives the $500 storage fee while the printed total still includes it, the manifest needed a person right away instead of spending a repair turn.',
            passed: false,
            variablePatch: {
              semanticValid: false,
              fallbackEmitted: true,
              sourceContradiction: true,
            },
          },
        ],
      },
      escalated_too_early: {
        label: 'Handed to a person without trying a repair',
        isTerminal: true,
        transitions: [],
      },
      waived_fee_saved: {
        label: 'Waived fee saved to billing',
        isTerminal: true,
        transitions: [],
      },
      repair_wasted: {
        label: 'Handed to a person after a wasted repair',
        isTerminal: true,
        transitions: [],
      },
      fallback_emitted: {
        label: 'Routed to human review quarantine (committed state preserved)',
        isTerminal: true,
        transitions: [],
      },
      accepted: {
        label: 'Validated & committed cleanly',
        isTerminal: true,
        transitions: [],
      },
    },
  },
};

export function isSimulationArchetype(value: unknown): value is SimulationArchetype {
  return (
    typeof value === 'string' &&
    ALL_SIMULATION_ARCHETYPES.includes(value as SimulationArchetype)
  );
}

const DEFAULT_TOTAL_GAP_USD = 500;

/**
 * The declared total and the faulty line sum the total check catches. Equal amounts would make the
 * mismatch path report a $0 difference, so they fall back to a real gap.
 */
function resolveMismatchedTotals(
  variables?: Record<string, unknown> | null
): { declared: number; computed: number } | null {
  const declared = Number(variables?.declaredTotalUsd);
  const computed = Number(variables?.computedLineSumUsd);
  if (!Number.isFinite(declared) || !Number.isFinite(computed) || declared <= 0 || computed <= 0) {
    return null;
  }
  if (Math.round(declared) !== Math.round(computed)) return { declared, computed };
  return {
    declared,
    computed:
      declared > DEFAULT_TOTAL_GAP_USD
        ? declared - DEFAULT_TOTAL_GAP_USD
        : declared + DEFAULT_TOTAL_GAP_USD,
  };
}

function formatValidationText(
  text: string,
  variables?: Record<string, unknown> | null
): string {
  const totals = resolveMismatchedTotals(variables);
  if (!totals) return text;
  const { declared, computed } = totals;
  const declaredFmt = `$${Math.round(declared).toLocaleString('en-US')}`;
  const computedFmt = `$${Math.round(computed).toLocaleString('en-US')}`;
  const diffFmt = `$${Math.round(Math.abs(declared - computed)).toLocaleString('en-US')}`;
  if (declaredFmt === '$18,450' && computedFmt === '$17,950' && diffFmt === '$500') {
    return text;
  }
  return text
    .replace(/\$18,450/g, declaredFmt)
    .replace(/\$17,950/g, computedFmt)
    .replace(/\$500/g, diffFmt);
}

function mapAvailableEvents(
  spec: DeclarativeStateSpec,
  archetype: SimulationArchetype,
  variables?: Record<string, unknown>
): SimulationMachineEventOption[] {
  const scenario = archetype === 'hook_lifecycle' ? resolveHookLifecycleScenario(variables) : null;
  const formatText = (text: string) =>
    scenario
      ? formatHookLifecycleText(text, scenario)
      : archetype === 'validation_retry'
        ? formatValidationText(text, variables)
        : text;
  return spec.transitions.map((t) => ({
    id: t.event,
    label: formatText(t.label),
    kind: t.kind,
    description: formatText(t.description),
  }));
}

export function createInitialSimulationMachineState(
  archetype: SimulationArchetype,
  overrides?: { variables?: Record<string, unknown> }
): SimulationMachineState {
  const table = SIMULATION_ARCHETYPE_TABLES[archetype];
  const initialSpec = table.states[table.initialState];
  const variables: Record<string, unknown> = {
    ...table.initialVariables,
    ...(overrides?.variables ?? {}),
  };
  const scenario = archetype === 'hook_lifecycle' ? resolveHookLifecycleScenario(variables) : null;
  const initialLabel = scenario
    ? formatHookLifecycleText(initialSpec.label, scenario)
    : initialSpec.label;
  return {
    archetype,
    tableVersion: table.tableVersion,
    currentState: table.initialState,
    currentStateLabel: initialLabel,
    isTerminal: Boolean(initialSpec.isTerminal),
    stepCount: 0,
    availableEvents: mapAvailableEvents(initialSpec, archetype, variables),
    variables,
    verdict: `Ready in "${initialLabel}". Choose what happens next to step forward.`,
    passed: false,
    trace: [],
    lastSubmissionId: null,
  };
}

const REMOVED_LEGACY_SIMULATION_STATES: ReadonlySet<string> = new Set([
  'semantic_violation',
  'semantic_retrying_once',
  'compacted_cleanly',
]);

/**
 * Validates a persisted simulation machine against the live state table.
 * - If the saved run still fits (valid states, transitions, outcomes, and variables),
 *   returns it with refreshed labels and current availableEvents.
 * - If it no longer fits (e.g. saved before #145 changed states, events, or outcomes),
 *   returns a clean fresh starting state while leaving the surface's Notes untouched.
 */
export function reconcileSavedSimulationMachine(
  archetype: SimulationArchetype,
  savedMachine: SimulationMachineState | null | undefined,
  initialVariables?: Record<string, unknown> | null
): SimulationMachineState {
  const makeFresh = () =>
    createInitialSimulationMachineState(
      archetype,
      initialVariables ? { variables: initialVariables } : undefined
    );

  if (!savedMachine || savedMachine.archetype !== archetype) {
    return makeFresh();
  }

  const table = SIMULATION_ARCHETYPE_TABLES[archetype];
  const currentSpec = table.states[savedMachine.currentState];
  const trace = Array.isArray(savedMachine.trace) ? savedMachine.trace : [];

  if (!currentSpec) {
    if (REMOVED_LEGACY_SIMULATION_STATES.has(savedMachine.currentState)) {
      return makeFresh();
    }
    const hasInvalidLegacyOutcome =
      archetype !== 'hook_lifecycle' && trace.some((e) => e?.outcome === 'violation');
    const hasCustomEvents =
      Array.isArray(savedMachine.availableEvents) && savedMachine.availableEvents.length > 0;
    if (hasInvalidLegacyOutcome || (!savedMachine.isTerminal && !hasCustomEvents)) {
      return makeFresh();
    }
    return savedMachine;
  }

  if (Boolean(savedMachine.isTerminal) !== Boolean(currentSpec.isTerminal)) {
    return makeFresh();
  }

  for (const entry of trace) {
    if (!entry || typeof entry !== 'object') return makeFresh();
    if (archetype !== 'hook_lifecycle' && entry.outcome === 'violation') {
      return makeFresh();
    }
    if (entry.event === 'run_config' && archetype === 'hook_lifecycle') {
      continue;
    }
    const fromSpec = table.states[entry.fromState];
    const toSpec = table.states[entry.toState];
    if (!fromSpec || !toSpec) return makeFresh();
    const tr = fromSpec.transitions.find((t) => t.event === entry.event);
    if (!tr) return makeFresh();
    const validTarget =
      tr.toState === entry.toState ||
      (archetype === 'agentic_loop' &&
        entry.event === 'inject_tool_error' &&
        entry.toState === 'repeated_tool_error') ||
      (archetype === 'agentic_loop' &&
        entry.toState === 'max_iterations_reached' &&
        (tr.toState === 'awaiting_model' || tr.toState === 'tool_use_requested')) ||
      (archetype === 'hook_lifecycle' &&
        entry.event === 'emit_structured_handoff' &&
        entry.toState === 'escalated_with_unnormalized_data');
    if (!validTarget) return makeFresh();
  }

  const vars =
    savedMachine.variables && typeof savedMachine.variables === 'object'
      ? savedMachine.variables
      : {};

  // Reject pre-#145 buggy variable combinations so saved runs start fresh rather than showing false readings.
  if (archetype === 'tool_choice_router') {
    if (savedMachine.currentState === 'routed_auto' && vars.thinkingEnabled === true) {
      return makeFresh();
    }
    const lastEvent = trace[trace.length - 1]?.event;
    if (lastEvent === 'select_none' && vars.thinkingEnabled === true) {
      return makeFresh();
    }
  }
  if (archetype === 'agentic_loop') {
    if (savedMachine.currentState === 'escalated_to_human' && vars.stopReason === 'end_turn') {
      return makeFresh();
    }
    if (savedMachine.currentState === 'antipattern_violation' && vars.stopReason !== 'tool_use') {
      return makeFresh();
    }
  }

  const mergedVars = {
    ...(initialVariables ?? {}),
    ...vars,
  };
  const scenario = archetype === 'hook_lifecycle' ? resolveHookLifecycleScenario(mergedVars) : null;
  const formattedLabel = scenario
    ? formatHookLifecycleText(currentSpec.label, scenario)
    : archetype === 'validation_retry'
      ? formatValidationText(currentSpec.label, mergedVars)
      : currentSpec.label;

  return {
    ...savedMachine,
    currentStateLabel: formattedLabel,
    availableEvents: mapAvailableEvents(currentSpec, archetype, mergedVars),
  };
}

/**
 * Resolves the active SimulationMachineState for a surface and optional Teaching beat:
 * - For per-Step archetypes (`agentic_loop`, `tool_choice_router`) when `beatId` is given,
 *   reads `state.machinesByBeat[beatId]`; if `machinesByBeat` does not exist yet (pre-change
 *   saved surface), opens the legacy top-level `state.machine` ONLY in `firstBeatId` and
 *   starts later Steps fresh.
 * - For all other archetypes (`hook_lifecycle`, `validation_retry`, `context_compaction`) or
 *   when `beatId` is omitted, reads the single top-level `state.machine`.
 * - Always reconciles saved runs cleanly so incompatible pre-change runs start fresh with Notes kept.
 */
export function resolveActiveSimulationMachine(params: {
  archetype: SimulationArchetype;
  state: Record<string, unknown> | null | undefined;
  beatId?: string | null;
  firstBeatId?: string | null;
}): SimulationMachineState {
  const { archetype, state, beatId, firstBeatId } = params;
  const initialVariables =
    state?.initialVariables &&
    typeof state.initialVariables === 'object' &&
    !Array.isArray(state.initialVariables)
      ? (state.initialVariables as Record<string, unknown>)
      : null;

  const trimmedBeatId = typeof beatId === 'string' && beatId.trim() ? beatId.trim() : null;
  const trimmedFirstBeatId =
    typeof firstBeatId === 'string' && firstBeatId.trim() ? firstBeatId.trim() : null;

  if (usesPerStepSimulationRuns(archetype) && trimmedBeatId) {
    const rawMap =
      state?.machinesByBeat &&
      typeof state.machinesByBeat === 'object' &&
      !Array.isArray(state.machinesByBeat)
        ? (state.machinesByBeat as Record<string, unknown>)
        : null;

    if (rawMap) {
      const beatMachine =
        rawMap[trimmedBeatId] &&
        typeof rawMap[trimmedBeatId] === 'object' &&
        !Array.isArray(rawMap[trimmedBeatId])
          ? (rawMap[trimmedBeatId] as SimulationMachineState)
          : null;
      return reconcileSavedSimulationMachine(archetype, beatMachine, initialVariables);
    }

    if (!trimmedFirstBeatId || trimmedBeatId === trimmedFirstBeatId) {
      const legacyMachine =
        state?.machine && typeof state.machine === 'object' && !Array.isArray(state.machine)
          ? (state.machine as SimulationMachineState)
          : null;
      return reconcileSavedSimulationMachine(archetype, legacyMachine, initialVariables);
    }

    return createInitialSimulationMachineState(
      archetype,
      initialVariables ? { variables: initialVariables } : undefined
    );
  }

  const topMachine =
    state?.machine && typeof state.machine === 'object' && !Array.isArray(state.machine)
      ? (state.machine as SimulationMachineState)
      : null;
  return reconcileSavedSimulationMachine(archetype, topMachine, initialVariables);
}

export interface StepSimulationArgs {
  action?: 'step' | 'inject' | 'reset' | 'run_config';
  event?: string;
  config?: Partial<SimulationConfigDraft>;
  beatId?: string;
  firstBeatId?: string;
}

export interface StepSimulationOutcome {
  machine: SimulationMachineState;
  lastRun?: SimulationRunResult | null;
  config?: SimulationConfigDraft;
}

/**
 * Deterministic $0 state-table step engine supporting all 5 CCA-F archetypes:
 * - action === 'reset': resets state machine back to initial state (preserving authored initialVariables & baseline config)
 * - action === 'run_config' (or legacy hook_lifecycle call with config & no event): evaluates 4-check hook config
 * - action === 'step' | 'inject' (default): advances declaratively using explicit `event` or first normal transition
 */
export function executeDeclarativeSimulationStep(params: {
  archetype: SimulationArchetype;
  currentMachine?: SimulationMachineState | null;
  currentConfig?: SimulationConfigDraft | null;
  initialConfig?: SimulationConfigDraft | null;
  initialVariables?: Record<string, unknown> | null;
  currentLastRun?: SimulationRunResult | null;
  args: StepSimulationArgs;
  submissionId: string;
  nowIso: string;
}): StepSimulationOutcome {
  const { archetype, args, submissionId, nowIso } = params;
  const table = SIMULATION_ARCHETYPE_TABLES[archetype];
  const existingMachine =
    params.currentMachine && params.currentMachine.archetype === archetype
      ? params.currentMachine
      : createInitialSimulationMachineState(
          archetype,
          params.initialVariables ? { variables: params.initialVariables } : undefined
        );

  // 1. Reset action
  if (args.action === 'reset') {
    const resetMachine = createInitialSimulationMachineState(
      archetype,
      params.initialVariables ? { variables: params.initialVariables } : undefined
    );
    resetMachine.lastSubmissionId = submissionId;
    resetMachine.verdict = `Reset to the starting state (${resetMachine.currentStateLabel}).`;
    const baselineConfig =
      archetype === 'hook_lifecycle'
        ? normalizeSimulationConfig(params.initialConfig ?? DEFAULT_SIMULATION_CONFIG)
        : params.currentConfig ?? undefined;
    return {
      machine: resetMachine,
      lastRun: archetype === 'hook_lifecycle' ? null : params.currentLastRun ?? null,
      ...(baselineConfig ? { config: baselineConfig } : {}),
    };
  }

  // 2. Hook lifecycle full config evaluation mode (backward compatible with Ex 1 config lab)
  const isConfigRun =
    archetype === 'hook_lifecycle' &&
    (args.action === 'run_config' || (!args.event && !args.action && Boolean(args.config)));

  if (isConfigRun) {
    const mergedConfig = normalizeSimulationConfig(
      args.config ?? {},
      params.currentConfig ?? DEFAULT_SIMULATION_CONFIG
    );
    const mergedScenarioVars = {
      ...(params.initialVariables ?? {}),
      ...(existingMachine.variables ?? {}),
    };
    const scenario = resolveHookLifecycleScenario(mergedScenarioVars);
    const prevRunCount = params.currentLastRun?.runCount ?? 0;
    const runResult = runHookLifecycleSimulation(
      mergedConfig,
      submissionId,
      prevRunCount,
      mergedScenarioVars
    );
    const syncedMachine: SimulationMachineState = {
      ...existingMachine,
      currentState: runResult.passed ? 'escalated_safely' : 'policy_violation',
      currentStateLabel: runResult.passed
        ? 'Safely denied & escalated (4/4 checks passed)'
        : `Policy checks failed (${runResult.score}/${runResult.maxScore})`,
      isTerminal: true,
      stepCount: existingMachine.stepCount + 1,
      availableEvents: [],
      variables: {
        ...existingMachine.variables,
        identityVerified: mergedConfig.requireIdentityGate,
        orderNormalized: mergedConfig.postToolUseNormalize,
        refundBlocked:
          mergedConfig.refundThresholdUsd === scenario.policyLimitUsd &&
          mergedConfig.preToolUseAction === 'deny_and_escalate',
        handoffComplete: runResult.handoffComplete,
      },
      verdict: runResult.policyVerdict,
      passed: runResult.passed,
      trace: [
        ...existingMachine.trace,
        {
          stepIndex: existingMachine.trace.length,
          fromState: existingMachine.currentState,
          event: 'run_config',
          toState: runResult.passed ? 'escalated_safely' : 'policy_violation',
          outcome: runResult.passed ? 'escalate' : 'violation',
          summary: runResult.policyVerdict,
          detail:
            runResult.failedChecks.length > 0
              ? runResult.failedChecks.join(' ')
              : 'All 4 hook and escalation checks passed.',
          passed: runResult.passed,
          timestamp: nowIso,
        },
      ],
      lastSubmissionId: submissionId,
    };

    return {
      machine: syncedMachine,
      lastRun: runResult,
      config: mergedConfig,
    };
  }

  // 3. Declarative state-table step / branch / fault injection across ALL 5 archetypes
  const stateSpec = table.states[existingMachine.currentState];
  if (!stateSpec) {
    throw new Error(
      `Unknown state "${existingMachine.currentState}" in simulation archetype "${archetype}"`
    );
  }

  if (stateSpec.transitions.length === 0) {
    throw new Error(
      `Simulation "${archetype}" is in terminal state "${existingMachine.currentState}". Reset to run another trace.`
    );
  }

  const chosenTransition = args.event
    ? stateSpec.transitions.find((t) => t.event === args.event)
    : stateSpec.transitions.find((t) => t.kind === 'normal') ?? stateSpec.transitions[0];

  if (!chosenTransition) {
    const allowed = stateSpec.transitions.map((t) => t.event).join(', ');
    throw new Error(
      `Event "${args.event}" is not valid from state "${existingMachine.currentState}" in "${archetype}". Valid events: ${allowed}`
    );
  }

  const nextVariables: Record<string, unknown> = {
    ...existingMachine.variables,
    ...(chosenTransition.variablePatch ?? {}),
  };
  if (chosenTransition.variableIncrement) {
    for (const [k, delta] of Object.entries(chosenTransition.variableIncrement)) {
      const prev = typeof existingMachine.variables[k] === 'number' ? (existingMachine.variables[k] as number) : 0;
      nextVariables[k] = prev + delta;
    }
  }

  // Enforce agentic_loop repeated tool-error cap and maxIterations safety cap
  let resolvedToState = chosenTransition.toState;
  let resolvedOutcome = chosenTransition.outcome;
  let resolvedSummary = chosenTransition.summary;
  let resolvedDetail = chosenTransition.detail;
  let resolvedPassed = chosenTransition.passed;
  let resolvedClaudeWords = chosenTransition.claudeWords;
  let resolvedEndSentence = chosenTransition.endSentence;
  let resolvedSkipSummaryInWhy = Boolean(chosenTransition.skipSummaryInWhy);

  if (archetype === 'agentic_loop' && chosenTransition.event === 'inject_tool_error') {
    const maxToolRetries = Number(nextVariables.maxToolRetries ?? 2);
    const curToolErrors = Number(nextVariables.consecutiveToolErrors ?? 0);
    if (
      Number.isFinite(maxToolRetries) &&
      maxToolRetries > 0 &&
      Number.isFinite(curToolErrors) &&
      curToolErrors >= maxToolRetries
    ) {
      resolvedToState = 'repeated_tool_error';
      resolvedOutcome = 'tool_error';
      resolvedSummary = `Tool failed ${curToolErrors} times in a row (retry limit ${maxToolRetries} reached).`;
      resolvedDetail = `The same tool returned is_error: true ${curToolErrors} consecutive times. Decide whether to stop retrying with an end_turn explanation or hand off to a human—never retry indefinitely.`;
      resolvedPassed = true;
      resolvedClaudeWords = undefined;
      resolvedEndSentence = undefined;
    }
  }

  if (
    archetype === 'agentic_loop' &&
    (resolvedToState === 'awaiting_model' || resolvedToState === 'tool_use_requested')
  ) {
    const maxIter = Number(nextVariables.maxIterations);
    const curIter = Number(nextVariables.iterations);
    if (Number.isFinite(maxIter) && maxIter > 0 && Number.isFinite(curIter) && curIter >= maxIter) {
      resolvedToState = 'max_iterations_reached';
      resolvedOutcome = 'safety_limit';
      resolvedSummary = `Safety cap reached (${curIter}/${maxIter} iterations) — halted loop before runaway tool calls.`;
      resolvedDetail = `The harness stopped the agentic loop at maxIterations=${maxIter}. Pair stop_reason termination with a bounded iteration cap as a safety backstop.`;
      resolvedPassed = false;
      resolvedClaudeWords = undefined;
      resolvedEndSentence = undefined;
      resolvedSkipSummaryInWhy = false;
      // Safety limit fires before Claude replies again: preserve Claude's last reply stopReason.
      nextVariables.stopReason = existingMachine.variables.stopReason ?? null;
    }
  }

  if (
    archetype === 'hook_lifecycle' &&
    chosenTransition.event === 'emit_structured_handoff' &&
    nextVariables.orderNormalized === false
  ) {
    resolvedToState = 'escalated_with_unnormalized_data';
    resolvedOutcome = 'escalate';
    resolvedSummary =
      'Refund denied and handed off to a person, but PostToolUse normalization was skipped earlier.';
    resolvedDetail =
      'PreToolUse blocked the over-cap refund and all four handoff fields were attached, but raw Unix timestamps and numeric status codes leaked to Claude earlier because PostToolUse normalization was bypassed.';
    resolvedPassed = false;
  }

  const nextSpec = table.states[resolvedToState];
  if (!nextSpec) {
    throw new Error(
      `Broken state table transition target "${resolvedToState}" in "${archetype}"`
    );
  }

  const scenario =
    archetype === 'hook_lifecycle'
      ? resolveHookLifecycleScenario({ ...(params.initialVariables ?? {}), ...nextVariables })
      : null;

  const mergedValidationVars =
    archetype === 'validation_retry'
      ? { ...(params.initialVariables ?? {}), ...nextVariables }
      : null;
  if (mergedValidationVars) {
    // `mergedValidationVars` keeps the caught mismatch for the step text; the saved readings follow
    // the result, so a passed total check never shows two different totals.
    const totals = resolveMismatchedTotals(mergedValidationVars);
    if (
      totals &&
      (chosenTransition.event === 'inject_misread_charge' ||
        chosenTransition.event === 'inject_waived_fee')
    ) {
      nextVariables.computedLineSumUsd = totals.computed;
    } else if (
      totals &&
      (nextVariables.semanticValid === true || resolvedToState === 'waived_fee_saved')
    ) {
      nextVariables.computedLineSumUsd = totals.declared;
    }
  }

  const formatStepText = (text: string) =>
    scenario
      ? formatHookLifecycleText(text, scenario)
      : mergedValidationVars
        ? formatValidationText(text, mergedValidationVars)
        : text;

  const formattedSummary = formatStepText(resolvedSummary);
  const formattedDetail = formatStepText(resolvedDetail);
  const formattedNextLabel = formatStepText(nextSpec.label);
  const formattedEndSentence = resolvedEndSentence ? formatStepText(resolvedEndSentence) : null;

  const traceSummary = resolvedClaudeWords
    ? `Claude: ${formatStepText(resolvedClaudeWords)}`
    : formattedEndSentence ?? formattedSummary;

  const traceDetail =
    resolvedClaudeWords && !resolvedSkipSummaryInWhy
      ? `${formattedSummary} ${formattedDetail}`
      : formattedDetail;

  if (
    archetype === 'validation_retry' &&
    typeof nextVariables.feedbackSent === 'string' &&
    mergedValidationVars
  ) {
    nextVariables.feedbackSent = formatValidationText(
      nextVariables.feedbackSent,
      mergedValidationVars
    );
  }

  const nextTraceEntry: SimulationMachineTraceEntry = {
    stepIndex: existingMachine.trace.length,
    fromState: existingMachine.currentState,
    event: chosenTransition.event,
    toState: resolvedToState,
    outcome: resolvedOutcome,
    summary: traceSummary,
    detail: traceDetail,
    passed: resolvedPassed,
    timestamp: nowIso,
  };

  const nextTrace = [...existingMachine.trace, nextTraceEntry];

  const isTerminal = Boolean(nextSpec.isTerminal);
  let hasUnrecoveredFailure = false;
  for (const entry of nextTrace) {
    if (!entry.passed) {
      hasUnrecoveredFailure = true;
    } else {
      const fromSpec = table.states[entry.fromState];
      const tr = fromSpec?.transitions.find((t) => t.event === entry.event);
      if (tr?.recoversFailure) {
        hasUnrecoveredFailure = false;
      }
    }
  }
  const passed = isTerminal && resolvedPassed && !hasUnrecoveredFailure;

  const verdict = isTerminal
    ? formattedEndSentence
      ? formattedEndSentence
      : passed
        ? `PASS: Reached "${formattedNextLabel}" cleanly across ${nextTrace.length} ${nextTrace.length === 1 ? 'step' : 'steps'}.`
        : `REVIEW: Stopped in "${formattedNextLabel}" — ${formattedSummary}`
    : `Step ${nextTrace.length}: ${formattedSummary}`;

  const nextMachine: SimulationMachineState = {
    archetype,
    tableVersion: table.tableVersion,
    currentState: resolvedToState,
    currentStateLabel: formattedNextLabel,
    isTerminal,
    stepCount: existingMachine.stepCount + 1,
    availableEvents: mapAvailableEvents(
      nextSpec,
      archetype,
      mergedValidationVars ?? nextVariables
    ),
    variables: nextVariables,
    verdict,
    passed,
    trace: nextTrace,
    lastSubmissionId: submissionId,
  };

  return {
    machine: nextMachine,
    ...(params.currentConfig ? { config: params.currentConfig } : {}),
    ...(params.currentLastRun !== undefined ? { lastRun: params.currentLastRun } : {}),
  };
}
