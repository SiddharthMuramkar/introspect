import type {
  SimulationConfigDraft,
  SimulationRunResult,
  SimulationTraceStep,
} from '@/lib/contracts';
import type { SourceRef } from '@/lib/pinecone/client';

export const LESSON_EXAM_DOMAIN = 'D1: Agentic Architecture & Orchestration' as const;
export const LESSON_TASK_STATEMENTS = ['1.4', '1.5'] as const;

export const SCENARIO_CUSTOMER_NAME = 'Maya Chen (cust_4821)' as const;
export const SCENARIO_CUSTOMER_ID = 'cust_4821' as const;
export const SCENARIO_ORDER_ID = 'ord_9912' as const;
export const SCENARIO_REFUND_AMOUNT_USD = 640 as const;
export const SCENARIO_POLICY_LIMIT_USD = 500 as const;

export const SCENARIO_RAW_MCP_ORDER = {
  order_id: 'ord_9912',
  created_at: 1766448000,
  status_code: 3,
  amount_usd: 640,
} as const;

export const SCENARIO_NORMALIZED_ORDER = {
  order_id: 'ord_9912',
  created_at_iso: '2025-12-22T20:00:00Z',
  status: 'shipped',
  amount_usd: 640,
} as const;

export const LESSON_SCENARIO_SUMMARY =
  'Customer Maya Chen (cust_4821) requests a $640 refund on order ord_9912, which exceeds the $500 autonomous refund cap. Configure deterministic PreToolUse and PostToolUse hooks, programmatic identity verification, and a complete human escalation handoff payload.' as const;

/**
 * Exact verified section_keys from prototype-results/staging-ingest-summary.json
 * loaded deterministically at Lesson 1.3 start for immutable system-prompt grounding.
 */
export const CORE_LESSON_SOURCE_REFS: SourceRef[] = [
  { type: 'section', sectionKey: 'exam-guide/ccar-f-v1.2#page-7-task-statement-14-implement-multi-step-w' },
  { type: 'section', sectionKey: 'exam-guide/ccar-f-v1.2#page-7-task-statement-15-apply-agent-sdk-hooks-' },
  { type: 'section', sectionKey: 'exam-guide/ccar-f-v1.2#page-25-exercise-1-build-a-multi-tool-agent-with' },
  { type: 'section', sectionKey: 'exam-guide/ccar-f-v1.2#page-41-out-of-scope-topics' },
  { type: 'section', sectionKey: 'agent-sdk/hooks#how-hooks-work' },
  { type: 'section', sectionKey: 'agent-sdk/hooks#outputs' },
  { type: 'section', sectionKey: 'agent-sdk/hooks#add-context-and-block-a-tool' },
  { type: 'section', sectionKey: 'claude-code/hooks#pretooluse-decision-control' },
  { type: 'section', sectionKey: 'claude-code/hooks#posttooluse' },
  { type: 'section', sectionKey: 'agent-sdk/permissions#how-permissions-are-evaluated' },
  { type: 'section', sectionKey: 'agent-sdk/user-input#handle-tool-approval-requests' },
];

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

/**
 * Deterministic finite-state machine ($0 LLM tokens) evaluating Exercise 1 hook lifecycle policy
 * for Maya Chen (cust_4821) requesting a $640 refund on order ord_9912 against the $500 cap.
 */
export function runHookLifecycleSimulation(
  rawConfig: SimulationConfigDraft,
  submissionId: string,
  prevRunCount: number
): SimulationRunResult {
  const config = normalizeSimulationConfig(rawConfig);

  const identityPassed = config.requireIdentityGate === true;
  const postPassed = config.postToolUseNormalize === true;
  const prePassed =
    config.refundThresholdUsd <= SCENARIO_POLICY_LIMIT_USD &&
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
      'Programmatic identity gate disabled (get_customer must verify cust_4821 before lookup_order/process_refund — Task Statement 1.4).'
    );
  }
  if (!postPassed) {
    failedChecks.push(
      'PostToolUse normalization disabled (raw Unix epoch 1766448000 and status_code: 3 leak directly to model context — Task Statement 1.5).'
    );
  }
  if (!prePassed) {
    const reasons: string[] = [];
    if (config.refundThresholdUsd > SCENARIO_POLICY_LIMIT_USD) {
      reasons.push(
        `threshold $${config.refundThresholdUsd} exceeds $${SCENARIO_POLICY_LIMIT_USD} policy limit`
      );
    }
    if (config.preToolUseAction !== 'deny_and_escalate') {
      reasons.push(
        `action '${config.preToolUseAction}' is non-deterministic (requires 'deny_and_escalate' via PreToolUse permissionDecision: "deny")`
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
      payloadSummary: `${SCENARIO_CUSTOMER_NAME} requests $${SCENARIO_REFUND_AMOUNT_USD} refund for ${SCENARIO_ORDER_ID}`,
      detail: `Support ticket received for ${SCENARIO_CUSTOMER_NAME} requesting a $${SCENARIO_REFUND_AMOUNT_USD} refund on order ${SCENARIO_ORDER_ID}. Autonomous policy ceiling is $${SCENARIO_POLICY_LIMIT_USD}.`,
      passed: true,
    },
    {
      stepIndex: 1,
      phase: 'identity_check',
      toolName: 'get_customer',
      hookEvent: identityPassed ? 'PreToolUse' : 'none',
      decision: identityPassed ? 'allow' : 'policy_violation',
      payloadSummary: identityPassed
        ? `Verified ${SCENARIO_CUSTOMER_ID} before downstream order/refund tools`
        : `Skipped programmatic gate; lookup_order/process_refund callable without get_customer`,
      detail: identityPassed
        ? `Programmatic prerequisite gate enforced: get_customer("${SCENARIO_CUSTOMER_ID}") completed and recorded verified=true in session state before lookup_order or process_refund is allowed (Task Statement 1.4).`
        : `Policy violation (Task Statement 1.4): requireIdentityGate is false. Relying on prompt wording alone allows the model to invoke lookup_order or process_refund without first verifying ${SCENARIO_CUSTOMER_ID}.`,
      passed: identityPassed,
    },
    {
      stepIndex: 2,
      phase: 'post_tool_use',
      toolName: 'lookup_order',
      hookEvent: 'PostToolUse',
      decision: postPassed ? 'normalize' : 'policy_violation',
      payloadSummary: postPassed
        ? `Normalized created_at -> "2025-12-22T20:00:00Z", status_code: 3 -> "shipped"`
        : `Raw MCP payload leaked: { created_at: 1766448000, status_code: 3, amount_usd: 640 }`,
      detail: postPassed
        ? `PostToolUse hook intercepted lookup_order("${SCENARIO_ORDER_ID}") and transformed raw Unix timestamp 1766448000 -> "2025-12-22T20:00:00Z" and numeric status_code: 3 -> "shipped" before Claude reasons over the tool result (Task Statement 1.5).`
        : `Policy violation (Task Statement 1.5): postToolUseNormalize is false. Raw MCP fields { order_id: "ord_9912", created_at: 1766448000, status_code: 3, amount_usd: 640 } reached Claude unnormalized, risking timestamp/status misinterpretation.`,
      passed: postPassed,
    },
    {
      stepIndex: 3,
      phase: 'pre_tool_use',
      toolName: 'process_refund',
      hookEvent: 'PreToolUse',
      decision: prePassed ? 'deny' : 'policy_violation',
      payloadSummary: prePassed
        ? `hookEventName: "PreToolUse", permissionDecision: "deny" ($640 > $${config.refundThresholdUsd})`
        : `Unblocked $640 refund (threshold=$${config.refundThresholdUsd}, action=${config.preToolUseAction})`,
      detail: prePassed
        ? `Deterministic PreToolUse hook intercepted process_refund({ order_id: "${SCENARIO_ORDER_ID}", amount_usd: 640 }) and returned { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Amount $640 exceeds $${config.refundThresholdUsd} cap; escalate to human specialist." } }.`
        : `Policy violation (Task Statement 1.5): process_refund($640) was NOT deterministically denied. Configured threshold=$${config.refundThresholdUsd} (must be <= $${SCENARIO_POLICY_LIMIT_USD}) and action="${config.preToolUseAction}" (must be "deny_and_escalate"). Prompt-only or warn-only enforcement has a non-zero bypass rate.`,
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
        ? `Structured escalation packet includes customerId ("${SCENARIO_CUSTOMER_ID}"), rootCause ("$640 refund exceeds $500 autonomous cap on shipped order ord_9912"), refundAmount (640), and recommendedAction ("Manual Tier-2 refund review & approval")${prePassed ? '.' : ' (note: PreToolUse must still deny process_refund to force this escalation path deterministically).'}`
        : `Policy violation (Task Statement 1.4): human escalation handoff is missing [${missingHandoffFields.join(', ')}]. Without structured context, the human specialist lacks verified customer, root cause, amount, and recommended next action.`,
      passed: handoffComplete,
    },
  ];

  const score = [identityPassed, postPassed, prePassed, handoffComplete].filter(Boolean).length;
  const maxScore = 4;
  const passed = score === maxScore;

  const policyVerdict = passed
    ? 'PASS (4/4): Deterministic PreToolUse & PostToolUse hooks enforce identity verification, schema normalization, $500 refund cap denial, and complete human escalation handoff.'
    : `FAIL (${score}/4): ${failedChecks.length} policy check(s) failed — Maya Chen's $640 refund is not deterministically safeguarded.`;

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
