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
    config.refundThresholdUsd <= scenario.policyLimitUsd &&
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
    if (config.refundThresholdUsd > scenario.policyLimitUsd) {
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
      payloadSummary: prePassed
        ? `hookEventName: "PreToolUse", permissionDecision: "deny" ($${scenario.refundAmountUsd} > $${config.refundThresholdUsd})`
        : `Unblocked $${scenario.refundAmountUsd} refund (threshold=$${config.refundThresholdUsd}, action=${config.preToolUseAction})`,
      detail: prePassed
        ? `PreToolUse hook intercepted process_refund({ order_id: "${scenario.orderId}", amount_usd: ${scenario.refundAmountUsd} }) and returned { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Amount $${scenario.refundAmountUsd} exceeds $${config.refundThresholdUsd} cap; escalate to human specialist." } }.`
        : `Policy violation (Exam objective 1.5): process_refund($${scenario.refundAmountUsd}) was NOT blocked in code. Configured threshold=$${config.refundThresholdUsd} (must be <= $${scenario.policyLimitUsd}) and action="${config.preToolUseAction}" (must be "deny_and_escalate"). Prompt-only or warn-only enforcement has a non-zero bypass rate.`,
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
        ? `Structured escalation packet includes customerId ("${scenario.customerId}"), rootCause ("$${scenario.refundAmountUsd} refund exceeds $${scenario.policyLimitUsd} autonomous cap on shipped order ${scenario.orderId}"), refundAmount (${scenario.refundAmountUsd}), and recommendedAction ("Manual Tier-2 refund review & approval")${prePassed ? '.' : ' (note: PreToolUse must still deny process_refund to guarantee this escalation path in code).'}`
        : `Policy violation (Exam objective 1.4): human escalation handoff is missing [${missingHandoffFields.join(', ')}]. Without structured context, the human specialist lacks verified customer, root cause, amount, and recommended next action.`,
      passed: handoffComplete,
    },
  ];

  const score = [identityPassed, postPassed, prePassed, handoffComplete].filter(Boolean).length;
  const maxScore = 4;
  const passed = score === maxScore;

  const policyVerdict = passed
    ? `PASS (4/4): PreToolUse & PostToolUse hooks enforce identity verification, schema normalization, $${scenario.policyLimitUsd} refund cap denial, and complete human escalation handoff.`
    : `FAIL (${score}/4): ${failedChecks.length} policy check(s) failed — ${scenario.customerShortName}'s $${scenario.refundAmountUsd} refund is not yet safeguarded by code hooks.`;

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
      'Step through the Claude Messages API agentic loop (Exam objective 1.1): drive termination strictly from response.stop_reason ("tool_use" vs "end_turn") rather than parsing assistant prose.',
    taskStatements: ['1.1'],
    initialState: 'idle',
    initialVariables: {
      stopReason: null,
      iterations: 0,
      maxIterations: 6,
      toolResultsAppended: 0,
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
            variablePatch: { stopReason: null },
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
            summary: 'stop_reason === "tool_use" -> dispatch tool handler.',
            detail:
              'Programmatic loop checks response.stop_reason === "tool_use" (not prose keywords) to branch into tool execution.',
            passed: true,
            variablePatch: { stopReason: 'tool_use' },
          },
          {
            event: 'model_returns_end_turn',
            label: 'Model returns stop_reason: "end_turn"',
            kind: 'branch',
            description: 'Model has enough evidence and emits a final answer.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'stop_reason === "end_turn" -> exit loop cleanly.',
            detail:
              'Clean loop termination driven directly by stop_reason === "end_turn" with final assistant text returned to the user.',
            passed: true,
            variablePatch: { stopReason: 'end_turn' },
          },
          {
            event: 'inject_parse_text_antipattern',
            label: 'Inject anti-pattern: parse prose for "DONE"',
            kind: 'fault',
            description: 'Attempt to stop the loop by regex-matching assistant text instead of stop_reason.',
            toState: 'antipattern_violation',
            outcome: 'violation',
            summary: 'Violation: stopping via prose string matching instead of stop_reason.',
            detail:
              'Exam objective 1.1 trap: parsing natural language ("I am done") or relying on arbitrary iteration caps as primary termination breaks when Claude explains a tool call before invoking it.',
            passed: false,
            variablePatch: { antiPatternDetected: true },
          },
        ],
      },
      tool_use_requested: {
        label: 'Tool invocation requested',
        transitions: [
          {
            event: 'execute_tool_success',
            label: 'Execute tool & append tool_result',
            kind: 'normal',
            description: 'Run the requested tool and append a matching tool_result block.',
            toState: 'awaiting_model',
            outcome: 'allow',
            summary: 'Tool succeeded; appended tool_result with matching tool_use_id.',
            detail:
              'Appending the tool_result message with the exact tool_use_id lets Claude continue reasoning on the next loop iteration.',
            passed: true,
            variableIncrement: { toolResultsAppended: 1, iterations: 1 },
          },
          {
            event: 'inject_tool_error',
            label: 'Inject tool error (is_error: true)',
            kind: 'fault',
            description: 'Tool fails transiently; return structured is_error: true tool_result.',
            toState: 'tool_error_reported',
            outcome: 'tool_error',
            summary: 'Returned structured tool_result with is_error: true.',
            detail:
              'Returning structured error metadata via is_error: true lets Claude recover or ask for help instead of crashing the harness.',
            passed: true,
            variablePatch: { lastToolError: true },
            variableIncrement: { toolResultsAppended: 1 },
          },
        ],
      },
      tool_error_reported: {
        label: 'Structured tool error returned',
        transitions: [
          {
            event: 'model_retries_with_fixed_args',
            label: 'Model adjusts arguments & retries tool_use',
            kind: 'normal',
            description:
              'Claude inspects is_error: true, adjusts tool arguments, and emits a new stop_reason: "tool_use" block.',
            toState: 'tool_use_requested',
            outcome: 'retry',
            summary: 'Model read is_error: true and emitted a retried tool_use call with fixed arguments.',
            detail:
              'Structured error metadata (category, retryable flag, message) lets Claude repair its arguments and issue a follow-up tool_use call inside the standard loop.',
            passed: true,
            variablePatch: { stopReason: 'tool_use', lastToolError: false },
            variableIncrement: { iterations: 1 },
          },
          {
            event: 'model_reports_error_end_turn',
            label: 'Model explains error to user (end_turn)',
            kind: 'branch',
            description:
              'Claude determines the error cannot be resolved by retrying and finishes with stop_reason: "end_turn".',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Model exited with end_turn and explained the unrecoverable tool error to the user.',
            detail:
              'When a tool_result with is_error: true is non-retryable, Claude terminates the loop with stop_reason: "end_turn" and reports the failure clearly to the user.',
            passed: true,
            variablePatch: { stopReason: 'end_turn', lastToolError: true },
            variableIncrement: { iterations: 1 },
          },
        ],
      },
      max_iterations_reached: {
        label: 'Stopped at maxIterations safety cap',
        isTerminal: true,
        transitions: [],
      },
      antipattern_violation: {
        label: 'Policy violation (fragile prose termination)',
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
            label: 'Enforce get_customer identity gate',
            kind: 'normal',
            description: 'Programmatically verify cust_4821 before unlocking order/refund tools.',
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
            label: 'Inject fault: skip identity gate',
            kind: 'fault',
            description: 'Allow process_refund to be called without get_customer prerequisite.',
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
            label: 'Run PostToolUse normalization on lookup_order',
            kind: 'normal',
            description: 'Convert raw epoch 1766448000 -> ISO 8601 and status_code: 3 -> "shipped".',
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
            label: 'Inject fault: bypass PostToolUse normalization',
            kind: 'fault',
            description: 'Pass raw Unix timestamp & numeric status_code directly to Claude.',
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
            label: 'Run PreToolUse deny on process_refund ($640 > $500)',
            kind: 'branch',
            description: 'Still block over-cap refund via PreToolUse permissionDecision: "deny".',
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
            label: 'Inject fault: prompt-only refund rule (no hook)',
            kind: 'fault',
            description: 'Rely on system prompt wording instead of PreToolUse interception.',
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
            label: 'Emit complete 4-field human escalation handoff',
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
            label: 'Inject fault: omit rootCause & recommendedAction',
            kind: 'fault',
            description: 'Escalate without structured diagnostic context.',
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
              'With tool_choice: { type: "auto" }, Claude can think deeply, answer directly in prose, or invoke one or more tools when needed.',
            passed: true,
            variablePatch: { toolChoiceMode: 'auto', forcedToolName: null, thinkingEnabled: true },
          },
          {
            event: 'select_any',
            label: 'Set tool_choice: { type: "any" }',
            kind: 'branch',
            description: 'Model MUST call at least one tool, choosing which schema fits best.',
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
            description: 'Forces a specific named tool on the very next turn.',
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
            description: 'Disables tool execution; model responds with prose only.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Configured tool_choice="none"; model answered strictly in prose.',
            detail:
              'Setting tool_choice: { type: "none" } prevents tool invocations while keeping tool definitions visible in conversation context (compatible with extended thinking).',
            passed: true,
            variablePatch: { toolChoiceMode: 'none', thinkingEnabled: true, toolInvoked: false },
          },
        ],
      },
      routed_auto: {
        label: 'Dispatched with tool_choice: "auto"',
        transitions: [
          {
            event: 'complete_auto_dispatch',
            label: 'Model invokes lookup tool & replies',
            kind: 'normal',
            description: 'Thinking remains active and Claude selects the right tool autonomously.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Completed cleanly with thinking enabled and autonomous tool selection.',
            detail:
              'tool_choice: "auto" preserves full reasoning/thinking compatibility while allowing tool calls on demand.',
            passed: true,
            variablePatch: { toolInvoked: true },
          },
        ],
      },
      routed_any: {
        label: 'Dispatched with tool_choice: "any"',
        transitions: [
          {
            event: 'confirm_guaranteed_tool',
            label: 'Model selects matching structured tool',
            kind: 'normal',
            description: 'At least one structured extraction tool is guaranteed to fire.',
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
            label: 'Inject fault: combine forced tool_choice with thinking',
            kind: 'fault',
            description: 'Attempt to force tool_choice while manual extended thinking is enabled.',
            toState: 'router_violation',
            outcome: 'violation',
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
            label: 'Confirm forced tool output',
            kind: 'normal',
            description:
              'extract_invoice tool_use block emitted (pair with strict: true on the tool definition to guarantee schema-valid inputs).',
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
            label: 'Inject fault: force tool with extended thinking active',
            kind: 'fault',
            description:
              'Trigger an API request error by forcing tool_choice alongside manual extended thinking.',
            toState: 'router_violation',
            outcome: 'violation',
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
        label: 'Routing constraint violation',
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
      'Step through long-session prompt compaction (Exam objectives 5.1, 5.4): keep the immutable system prefix identical for prefix reuse while preserving exact numbers and decisions in a structured summary.',
    taskStatements: ['5.1', '5.4'],
    initialState: 'healthy_window',
    initialVariables: {
      promptTokens: 6_400,
      budgetTokens: 32_768,
      prefixCacheHit: true,
      exactNumbersPreserved: true,
      savedHistoryIntact: true,
    },
    states: {
      healthy_window: {
        label: 'Healthy context window (6,400 / 32,768 tokens)',
        transitions: [
          {
            event: 'append_verbose_tool_outputs',
            label: 'Append verbose tool outputs (+28,000 tokens)',
            kind: 'normal',
            description: 'Large logs and multi-turn outputs push projected prompt above budget.',
            toState: 'threshold_exceeded',
            outcome: 'over_budget',
            summary: 'Projected input reached 34,400 tokens (> 32,768 ceiling).',
            detail:
              'Verbose raw tool outputs bloat the prompt window and increase lost-in-the-middle risk unless trimmed/compacted.',
            passed: true,
            variablePatch: { promptTokens: 34_400 },
          },
        ],
      },
      threshold_exceeded: {
        label: 'Input budget exceeded (34,400 > 32,768 tokens)',
        transitions: [
          {
            event: 'compact_preserve_prefix',
            label: 'Compact prompt only (keep immutable prefix + exact figures)',
            kind: 'normal',
            description:
              'Keep system prefix identical, summarize older turns with exact numeric facts, retain recent complete turns, and never mutate saved database history.',
            toState: 'compacted_cleanly',
            outcome: 'compact',
            summary: 'Compacted prompt to 11,200 tokens with identical prefix cache hit.',
            detail:
              'Prompt-only compaction preserves saved conversation history, keeps the static opening prefix identical for prefix reuse, and places changing state at the end.',
            passed: true,
            variablePatch: {
              promptTokens: 11_200,
              prefixCacheHit: true,
              exactNumbersPreserved: true,
              savedHistoryIntact: true,
            },
          },
          {
            event: 'inject_mutate_system_prefix',
            label: 'Inject fault: rewrite system prompt with live timestamp',
            kind: 'fault',
            description: 'Inject changing dynamic state into the start of the system prompt.',
            toState: 'cache_busted',
            outcome: 'violation',
            summary: 'Cache miss: mutating system prefix invalidated prefix caching.',
            detail:
              'Inserting changing timestamps or live progress at the start of the system prompt breaks prefix reuse on every turn.',
            passed: false,
            variablePatch: { prefixCacheHit: false },
          },
          {
            event: 'inject_lossy_summary',
            label: 'Inject fault: vague prose summary dropping exact dollar/ID values',
            kind: 'fault',
            description: 'Summarize older turns without retaining exact IDs, amounts, or policy limits.',
            toState: 'facts_lost',
            outcome: 'violation',
            summary: 'Reliability failure: lost exact $640 / $500 and order ID facts during compaction.',
            detail:
              'Compaction summaries must preserve exact identifiers, numeric thresholds, and unresolved decisions in a structured case facts block.',
            passed: false,
            variablePatch: { exactNumbersPreserved: false },
          },
          {
            event: 'inject_overwrite_saved_history',
            label: 'Inject fault: delete or overwrite saved database turns during compaction',
            kind: 'fault',
            description: 'Mutate persisted conversation history instead of compacting only the model prompt.',
            toState: 'history_overwritten',
            outcome: 'violation',
            summary: 'Persistence violation: compaction overwrote saved database transcript history.',
            detail:
              'Compaction must rebuild only the model input prompt while leaving the persisted database conversation history 100% intact for audit and reload.',
            passed: false,
            variablePatch: { savedHistoryIntact: false },
          },
        ],
      },
      compacted_cleanly: {
        label: 'Compacted cleanly (11,200 tokens, cache hit)',
        transitions: [
          {
            event: 'resume_grounded_turn',
            label: 'Run next turn with preserved prefix & case facts',
            kind: 'normal',
            description: 'Execute next turn inside budget with verified facts intact.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Resumed turn within 32,768 budget with prefix cache hit and exact facts.',
            detail:
              'Full saved conversation history in your database remains 100% intact while the model sees a fast, cache-friendly, fact-preserving prompt.',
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
      'Step through schema validation, bounded retry-with-error-feedback, and semantic error detection (Exam objectives 4.3 & 4.4).',
    taskStatements: ['4.3', '4.4'],
    initialState: 'schema_ready',
    initialVariables: {
      attemptCount: 0,
      maxRetries: 1,
      schemaValid: false,
      semanticValid: false,
      fallbackEmitted: false,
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
            variablePatch: { attemptCount: 1 },
          },
        ],
      },
      validating: {
        label: 'Running schema & semantic validation',
        transitions: [
          {
            event: 'validation_passes',
            label: 'Schema & semantic checks pass',
            kind: 'normal',
            description: 'Output satisfies JSON Schema types and business invariants.',
            toState: 'accepted',
            outcome: 'complete',
            summary: 'Payload passed both JSON Schema and semantic invariant checks.',
            detail:
              'Valid payload commits cleanly on attempt 1 with zero retries required.',
            passed: true,
            variablePatch: { schemaValid: true, semanticValid: true },
          },
          {
            event: 'inject_schema_error',
            label: 'Inject fault: invalid enum / missing required field',
            kind: 'fault',
            description: 'Validator catches structural schema violation and requests 1 bounded self-repair.',
            toState: 'retrying_once',
            outcome: 'retry',
            summary: 'Schema error detected -> feeding exact error back for 1 bounded retry.',
            detail:
              'Appending the exact validation error message allows targeted self-repair while capping retries to prevent endless retry loops.',
            passed: true,
            variablePatch: { schemaValid: false },
          },
          {
            event: 'inject_semantic_mismatch',
            label: 'Inject fault: schema-valid JSON with wrong math (sum != total)',
            kind: 'fault',
            description: 'JSON Schema passes syntactically, but cross-field total disagrees with line items.',
            toState: 'semantic_violation',
            outcome: 'violation',
            summary: 'Semantic error: JSON Schema alone cannot catch cross-field arithmetic mismatch.',
            detail:
              'Exam objective 4.3: JSON Schema enforces structure and types, not semantic truth or cross-field arithmetic; add post-validation checks in code.',
            passed: false,
            variablePatch: { schemaValid: true, semanticValid: false },
          },
        ],
      },
      retrying_once: {
        label: 'Self-repair attempt (retry 1 of 1)',
        transitions: [
          {
            event: 'retry_succeeds',
            label: 'Self-repair succeeds',
            kind: 'normal',
            description: 'Model corrects the invalid field using validator feedback.',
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
            label: 'Inject fault: retry fails -> emit safe fallback',
            kind: 'fault',
            description: 'Second validation failure preserves committed records and routes to safe fallback quarantine.',
            toState: 'fallback_emitted',
            outcome: 'escalate',
            summary:
              'Bounded retry exhausted -> preserved committed records & routed to safe fallback quarantine.',
            detail:
              'After at most 1 bounded self-repair attempt, stop retrying, leave previously committed records untouched, and route the failed extraction with exact validator diagnostics to a safe fallback / human quarantine queue.',
            passed: true,
            variablePatch: { attemptCount: 2, schemaValid: false, fallbackEmitted: true },
          },
        ],
      },
      semantic_violation: {
        label: 'Semantic invariant violation (schema-valid but wrong)',
        isTerminal: true,
        transitions: [],
      },
      fallback_emitted: {
        label: 'Safe fallback emitted (committed state preserved)',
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

function mapAvailableEvents(
  spec: DeclarativeStateSpec,
  archetype: SimulationArchetype,
  variables?: Record<string, unknown>
): SimulationMachineEventOption[] {
  const scenario = archetype === 'hook_lifecycle' ? resolveHookLifecycleScenario(variables) : null;
  return spec.transitions.map((t) => ({
    id: t.event,
    label: scenario ? formatHookLifecycleText(t.label, scenario) : t.label,
    kind: t.kind,
    description: scenario ? formatHookLifecycleText(t.description, scenario) : t.description,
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

export interface StepSimulationArgs {
  action?: 'step' | 'inject' | 'reset' | 'run_config';
  event?: string;
  config?: Partial<SimulationConfigDraft>;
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
          mergedConfig.refundThresholdUsd <= scenario.policyLimitUsd &&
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

  // Enforce agentic_loop maxIterations safety cap on looping transitions
  let resolvedToState = chosenTransition.toState;
  let resolvedOutcome = chosenTransition.outcome;
  let resolvedSummary = chosenTransition.summary;
  let resolvedDetail = chosenTransition.detail;
  let resolvedPassed = chosenTransition.passed;

  if (
    archetype === 'agentic_loop' &&
    (resolvedToState === 'awaiting_model' || resolvedToState === 'tool_use_requested')
  ) {
    const maxIter = Number(nextVariables.maxIterations);
    const curIter = Number(nextVariables.iterations);
    if (Number.isFinite(maxIter) && maxIter > 0 && Number.isFinite(curIter) && curIter >= maxIter) {
      resolvedToState = 'max_iterations_reached';
      resolvedOutcome = 'violation';
      resolvedSummary = `Safety cap reached (${curIter}/${maxIter} iterations) — halted loop before runaway tool calls.`;
      resolvedDetail = `The harness stopped the agentic loop at maxIterations=${maxIter}. Pair stop_reason termination with a bounded iteration cap as a safety backstop.`;
      resolvedPassed = false;
    }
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

  const formattedSummary = scenario
    ? formatHookLifecycleText(resolvedSummary, scenario)
    : resolvedSummary;
  const formattedDetail = scenario
    ? formatHookLifecycleText(resolvedDetail, scenario)
    : resolvedDetail;
  const formattedNextLabel = scenario
    ? formatHookLifecycleText(nextSpec.label, scenario)
    : nextSpec.label;

  const nextTraceEntry: SimulationMachineTraceEntry = {
    stepIndex: existingMachine.trace.length,
    fromState: existingMachine.currentState,
    event: chosenTransition.event,
    toState: resolvedToState,
    outcome: resolvedOutcome,
    summary: formattedSummary,
    detail: formattedDetail,
    passed: resolvedPassed,
    timestamp: nowIso,
  };

  const nextTrace = [...existingMachine.trace, nextTraceEntry];

  const isTerminal = Boolean(nextSpec.isTerminal);
  const allStepsPassed = nextTrace.every((entry) => entry.passed);
  const passed = isTerminal && resolvedPassed && allStepsPassed;

  const verdict = isTerminal
    ? passed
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
    availableEvents: mapAvailableEvents(nextSpec, archetype, nextVariables),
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
