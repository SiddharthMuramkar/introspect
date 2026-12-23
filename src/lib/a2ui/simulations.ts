import type {
  SimulationArchetype,
  SimulationConfigDraft,
  SimulationMachineEventOption,
  SimulationMachineState,
  SimulationMachineTraceEntry,
  SimulationRunResult,
} from '@/lib/contracts';
import {
  DEFAULT_SIMULATION_CONFIG,
  normalizeSimulationConfig,
  runHookLifecycleSimulation,
} from '@/lib/lesson/lesson-1-3-blueprint';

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
      'Step through the Claude Messages API agentic loop (Task Statement 1.1): drive termination strictly from response.stop_reason ("tool_use" vs "end_turn") rather than parsing assistant prose.',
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
            variablePatch: { iterations: 1, stopReason: null },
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
              'Clean loop termination driven directly by stop_reason === "end_turn" with final assistant text returned to the learner.',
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
              'Exam trap (TS 1.1): parsing natural language ("I am done") or relying on arbitrary iteration caps as primary termination breaks when Claude explains a tool call before invoking it.',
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
            variablePatch: { toolResultsAppended: 1, iterations: 2 },
          },
          {
            event: 'inject_tool_error',
            label: 'Inject tool error (is_error: true)',
            kind: 'fault',
            description: 'Tool fails transiently; return structured is_error: true tool_result.',
            toState: 'tool_error_reported',
            outcome: 'retry',
            summary: 'Returned structured tool_result with is_error: true.',
            detail:
              'Returning structured error metadata via is_error: true lets Claude recover or ask for help instead of crashing the harness.',
            passed: true,
            variablePatch: { lastToolError: true },
          },
        ],
      },
      tool_error_reported: {
        label: 'Structured tool error returned',
        transitions: [
          {
            event: 'model_recovers_after_error',
            label: 'Model adjusts arguments & finishes',
            kind: 'normal',
            description: 'Claude inspects is_error: true, adapts, and returns stop_reason: "end_turn".',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Recovered from structured tool error and finished with end_turn.',
            detail:
              'Structured error payloads (category, retryable flag, message) allow safe recovery inside the standard agentic loop.',
            passed: true,
            variablePatch: { stopReason: 'end_turn', lastToolError: false },
          },
        ],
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
    defaultTitle: 'Ex 1 Lab: Multi-Tool Support Agent Hooks & Escalation',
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
              'Task Statement 1.4: prerequisite tools must be gated programmatically in code/hooks rather than relying solely on system prompt ordering.',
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
              'Task Statement 1.5: PostToolUse hooks deterministically transform raw MCP payloads before the model inspects them.',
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
              'Skipping PostToolUse normalization forces the model to guess numeric status codes and epoch timestamps probabilistically.',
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
              'Even when earlier normalization was skipped, PreToolUse deterministically intercepts process_refund before side effects execute.',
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
            summary: 'PreToolUse deterministically denied $640 refund (> $500 cap).',
            detail:
              'hookSpecificOutput { hookEventName: "PreToolUse", permissionDecision: "deny" } prevents the financial side effect deterministically.',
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
              'Prompt instructions are probabilistic and cannot guarantee compliance on financial thresholds.',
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
      'Explore how Anthropic API tool_choice modes ("auto", "any", "tool", "none") constrain model dispatch and interact with extended thinking (Task Statements 2.1 & 2.3).',
    taskStatements: ['2.1', '2.3'],
    initialState: 'router_ready',
    initialVariables: {
      toolChoiceMode: null,
      forcedToolName: null,
      thinkingEnabled: true,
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
            variablePatch: { toolChoiceMode: 'auto', forcedToolName: null },
          },
          {
            event: 'select_any',
            label: 'Set tool_choice: { type: "any" }',
            kind: 'branch',
            description: 'Model MUST call at least one tool, choosing which schema fits best.',
            toState: 'routed_any',
            outcome: 'allow',
            summary: 'Configured tool_choice="any" (guarantees a tool call).',
            detail:
              'Use tool_choice: { type: "any" } when every valid response must invoke one of several structured tools without locking a single tool name.',
            passed: true,
            variablePatch: { toolChoiceMode: 'any', forcedToolName: null },
          },
          {
            event: 'select_forced_tool',
            label: 'Set tool_choice: { type: "tool", name: "extract_invoice" }',
            kind: 'branch',
            description: 'Forces a specific named tool schema on the very next turn.',
            toState: 'routed_forced',
            outcome: 'allow',
            summary: 'Forced specific tool "extract_invoice" via tool_choice.type="tool".',
            detail:
              'Forcing a specific tool guarantees schema adherence for that step, but note extended thinking compatibility constraints.',
            passed: true,
            variablePatch: { toolChoiceMode: 'tool', forcedToolName: 'extract_invoice' },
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
              'Setting tool_choice: { type: "none" } prevents tool invocations while keeping tool definitions visible in conversation context.',
            passed: true,
            variablePatch: { toolChoiceMode: 'none', toolInvoked: false },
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
            description: 'Exactly one structured extraction tool is guaranteed to fire.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Guaranteed structured tool call completed.',
            detail:
              'tool_choice: "any" eliminates plain-text drift when routing across multiple structured output schemas.',
            passed: true,
            variablePatch: { toolInvoked: true },
          },
          {
            event: 'inject_thinking_conflict',
            label: 'Inject fault: combine forced tool_choice with thinking',
            kind: 'fault',
            description: 'Attempt to force tool_choice while requiring extended thinking.',
            toState: 'router_violation',
            outcome: 'violation',
            summary: 'Constraint violation: forced tool_choice suppresses or conflicts with thinking.',
            detail:
              'Forced tool_choice ("any" / "tool") conflicts with extended thinking modes; keep tool_choice: "auto" when thinking is required.',
            passed: false,
            variablePatch: { thinkingEnabled: false },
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
            description: 'extract_invoice tool_use block emitted with strict schema.',
            toState: 'completed',
            outcome: 'complete',
            summary: 'Forced tool "extract_invoice" returned structured arguments.',
            detail:
              'When extended thinking is not active, forcing a single named tool guarantees a single-step structured extraction call.',
            passed: true,
            variablePatch: { toolInvoked: true },
          },
          {
            event: 'inject_thinking_conflict',
            label: 'Inject fault: force tool with extended thinking active',
            kind: 'fault',
            description: 'Trigger API conflict by forcing tool_choice alongside thinking.',
            toState: 'router_violation',
            outcome: 'violation',
            summary: 'Constraint violation: forced tool_choice incompatible with thinking.',
            detail:
              'Extended thinking requires tool_choice: "auto" (or "none"); forcing a specific tool rejects or suppresses thinking.',
            passed: false,
            variablePatch: { thinkingEnabled: false },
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
      'Step through long-session prompt compaction (Task Statements 5.1, 5.2, 5.4): keep the immutable system prefix byte-identical for cache hits while preserving exact numbers and decisions in a structured summary.',
    taskStatements: ['5.1', '5.2', '5.4'],
    initialState: 'healthy_window',
    initialVariables: {
      promptTokens: 6_400,
      budgetTokens: 32_768,
      prefixCacheHit: true,
      exactNumbersPreserved: true,
      neonHistoryIntact: true,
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
            outcome: 'compact',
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
              'Keep system prefix byte-identical, summarize older turns with exact numeric facts, retain recent complete turns, and never mutate Neon history.',
            toState: 'compacted_cleanly',
            outcome: 'compact',
            summary: 'Compacted prompt to 11,200 tokens with byte-identical prefix cache hit.',
            detail:
              'Prompt-only compaction preserves Neon history, keeps the static system + preloaded source prefix byte-identical for prefix caching, and places dynamic state at the tail.',
            passed: true,
            variablePatch: {
              promptTokens: 11_200,
              prefixCacheHit: true,
              exactNumbersPreserved: true,
              neonHistoryIntact: true,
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
              'Inserting timestamps or live progress inside the initial system prefix busts 256-token auto prefix caching on every turn.',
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
              'Task Statement 5.1/5.2: compaction summaries must preserve exact identifiers, numeric thresholds, and unresolved decisions (case facts block).',
            passed: false,
            variablePatch: { exactNumbersPreserved: false },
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
              'Learner conversation history in Neon remains 100% intact while the model sees a fast, cache-friendly, fact-preserving prompt.',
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
      'Step through schema validation, bounded retry-with-error-feedback, and semantic error detection (Task Statements 4.3 & 4.4).',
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
              'Every generated structured artifact must pass deterministic server-side schema and domain validation before committing.',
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
              'Appending the exact validation error message allows targeted self-repair while capping retries to prevent infinite token burn.',
            passed: true,
            variablePatch: { schemaValid: false },
          },
          {
            event: 'inject_semantic_mismatch',
            label: 'Inject fault: schema-valid JSON with wrong math (sum != total)',
            kind: 'branch',
            description: 'JSON Schema passes syntactically, but cross-field total disagrees with line items.',
            toState: 'semantic_violation',
            outcome: 'violation',
            summary: 'Semantic error: JSON Schema alone cannot catch cross-field arithmetic mismatch.',
            detail:
              'Exam concept (TS 4.3): JSON Schema enforces structure/types, NOT semantic truth or cross-field arithmetic; add deterministic post-validation checks.',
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
              'Bounded 1-retry self-repair recovered cleanly using deterministic validator error details.',
            passed: true,
            variablePatch: { attemptCount: 2, schemaValid: true, semanticValid: true },
          },
          {
            event: 'retry_fails_fallback',
            label: 'Inject fault: retry fails -> emit safe fallback',
            kind: 'fault',
            description: 'Second validation failure preserves committed state and emits fallback.',
            toState: 'fallback_emitted',
            outcome: 'escalate',
            summary: 'Bounded retry exhausted -> preserved drafts & emitted safe fallback.',
            detail:
              'After at most 1 self-repair attempt, fail safely without corrupting committed surfaces/drafts and fall back to grounded prose.',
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

function mapAvailableEvents(spec: DeclarativeStateSpec): SimulationMachineEventOption[] {
  return spec.transitions.map((t) => ({
    id: t.event,
    label: t.label,
    kind: t.kind,
    description: t.description,
  }));
}

export function createInitialSimulationMachineState(
  archetype: SimulationArchetype,
  overrides?: { variables?: Record<string, unknown> }
): SimulationMachineState {
  const table = SIMULATION_ARCHETYPE_TABLES[archetype];
  const initialSpec = table.states[table.initialState];
  return {
    archetype,
    tableVersion: table.tableVersion,
    currentState: table.initialState,
    currentStateLabel: initialSpec.label,
    isTerminal: Boolean(initialSpec.isTerminal),
    stepCount: 0,
    availableEvents: mapAvailableEvents(initialSpec),
    variables: {
      ...table.initialVariables,
      ...(overrides?.variables ?? {}),
    },
    verdict: `Ready in "${initialSpec.label}". Choose an event or step forward ($0 deterministic).`,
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
 * - action === 'reset': resets state machine back to initial state with empty trace
 * - action === 'run_config' (or legacy hook_lifecycle call with config & no event): evaluates 4-check hook config
 * - action === 'step' | 'inject' (default): advances declaratively using explicit `event` or first normal transition
 */
export function executeDeclarativeSimulationStep(params: {
  archetype: SimulationArchetype;
  currentMachine?: SimulationMachineState | null;
  currentConfig?: SimulationConfigDraft | null;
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
      : createInitialSimulationMachineState(archetype);

  // 1. Reset action
  if (args.action === 'reset') {
    const resetMachine = createInitialSimulationMachineState(archetype);
    resetMachine.lastSubmissionId = submissionId;
    resetMachine.verdict = `Reset "${archetype}" state machine to initial state (${resetMachine.currentStateLabel}).`;
    return {
      machine: resetMachine,
      lastRun: archetype === 'hook_lifecycle' ? null : params.currentLastRun ?? null,
      ...(params.currentConfig ? { config: params.currentConfig } : {}),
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
    const prevRunCount = params.currentLastRun?.runCount ?? 0;
    const runResult = runHookLifecycleSimulation(mergedConfig, submissionId, prevRunCount);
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
          mergedConfig.refundThresholdUsd <= 500 &&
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
              : 'All 4 deterministic hook and escalation checks passed.',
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

  const nextSpec = table.states[chosenTransition.toState];
  if (!nextSpec) {
    throw new Error(
      `Broken state table transition target "${chosenTransition.toState}" in "${archetype}"`
    );
  }

  const nextTraceEntry: SimulationMachineTraceEntry = {
    stepIndex: existingMachine.trace.length,
    fromState: existingMachine.currentState,
    event: chosenTransition.event,
    toState: chosenTransition.toState,
    outcome: chosenTransition.outcome,
    summary: chosenTransition.summary,
    detail: chosenTransition.detail,
    passed: chosenTransition.passed,
    timestamp: nowIso,
  };

  const nextTrace = [...existingMachine.trace, nextTraceEntry];
  const nextVariables = {
    ...existingMachine.variables,
    ...(chosenTransition.variablePatch ?? {}),
  };

  const isTerminal = Boolean(nextSpec.isTerminal);
  const allStepsPassed = nextTrace.every((entry) => entry.passed);
  const passed = isTerminal && chosenTransition.passed && allStepsPassed;

  const verdict = isTerminal
    ? passed
      ? `PASS: Reached "${nextSpec.label}" cleanly across ${nextTrace.length} deterministic step(s).`
      : `REVIEW: Stopped in "${nextSpec.label}" — ${chosenTransition.summary}`
    : `Step ${nextTrace.length}: ${chosenTransition.summary}`;

  const nextMachine: SimulationMachineState = {
    archetype,
    tableVersion: table.tableVersion,
    currentState: chosenTransition.toState,
    currentStateLabel: nextSpec.label,
    isTerminal,
    stepCount: existingMachine.stepCount + 1,
    availableEvents: mapAvailableEvents(nextSpec),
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
