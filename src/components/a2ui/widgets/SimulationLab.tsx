'use client';

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CircleDot,
  GitBranch,
  Play,
  RotateCcw,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import type {
  SimulationArchetype,
  SimulationConfigDraft,
  SimulationMachineEventOption,
  SimulationMachineState,
  SimulationRunResult,
  SimulationTraceStep,
} from '@/lib/contracts';
import { resolveActiveSimulationMachine } from '@/lib/a2ui/simulations';
import {
  LESSON_NO_ANSWER_MESSAGE,
  focusElementAfterAction,
  normalizeLessonActionError,
} from '@/lib/a2ui/step-resilience';
import {
  ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS,
  getOutcomeMeta,
  InlineText,
  isRecord,
  makeSubmissionId,
  resolveStatePath,
  resolveTextProp,
  Sources,
  TutorNote,
  useDataModelSlice,
  useWidgetCallbacks,
  WidgetError,
} from './shared';

const DEFAULT_SIMULATION_DRAFT: SimulationConfigDraft = {
  requireIdentityGate: false,
  refundThresholdUsd: 500,
  preToolUseAction: 'allow_warn',
  postToolUseNormalize: false,
  handoffFields: {
    customerId: true,
    rootCause: false,
    refundAmount: true,
    recommendedAction: false,
  },
  learnerNotes: '',
};

const VARIABLE_LABELS: Record<string, string> = {
  antiPatternDetected: 'Anti-pattern detected',
  forcedToolName: 'Forced tool',
  promptTokens: 'Prompt size',
  budgetTokens: 'Context ceiling',
  truncatedToolCall: 'Truncated tool call',
  consecutiveToolErrors: 'Consecutive tool errors',
  maxToolRetries: 'Tool retry limit',
  handedOff: 'Handed off',
  feedbackSent: 'Repair feedback',
  sourceContradiction: 'Source contradiction',
  summaryBefore: 'Summary before compaction',
  summaryAfter: 'Summary after compaction',
};

const STATE_ID_LABELS: Record<string, string> = {
  idle: 'Idle',
  awaiting_model: 'Awaiting model',
  tool_use_requested: 'Tool requested',
  tool_error_reported: 'Tool error reported',
  repeated_tool_error: 'Repeated tool failure',
  truncated_tool_use: 'Reply cut off (max_tokens)',
  truncated_tool_violation: 'Unsafe truncated call',
  escalated_to_human: 'Handed off to human',
  max_iterations_reached: 'Max iterations reached',
  antipattern_violation: 'Stopped at the word DONE',
  completed: 'Completed',
  request_received: 'Request received',
  identity_verified: 'Identity verified',
  order_normalized: 'Order normalized',
  order_unnormalized: 'Order unnormalized',
  refund_denied: 'Refund blocked',
  policy_violation: 'Policy violation',
  escalated_safely: 'Escalated safely',
  escalated_with_unnormalized_data: 'Escalated (normalization skipped)',
  router_ready: 'Router ready',
  routed_auto: 'Routed (auto)',
  routed_any: 'Routed (any)',
  routed_forced: 'Routed (forced tool)',
  router_violation: 'Request refused by the API',
  healthy_window: 'Healthy window',
  healthy_window_filled: 'Healthy window',
  threshold_exceeded: 'Ceiling exceeded',
  compacted_cleanly: 'Compacted cleanly',
  compacted_early: 'Compacted cleanly',
  compacted_late: 'Compacted cleanly',
  cache_busted: 'Prefix cache missed',
  facts_lost: 'Facts lost',
  history_overwritten: 'History overwritten',
  schema_ready: 'Schema ready',
  validating: 'Validating',
  retrying_once: 'Retrying once',
  semantic_violation: 'Total mismatch',
  semantic_retrying_once: 'Repairing total (retry 1)',
  misread_total_mismatch: 'Total mismatch',
  misread_retrying_once: 'Repairing total (retry 1)',
  waived_fee_mismatch: 'Total mismatch',
  waived_fee_retrying_once: 'Repairing total (retry 1)',
  escalated_too_early: 'Escalated too early',
  waived_fee_saved: 'Waived fee saved',
  repair_wasted: 'Repair wasted',
  fallback_emitted: 'Human review quarantine',
  accepted: 'Accepted',
};

function formatVariableLabel(key: string): string {
  const mapped = VARIABLE_LABELS[key];
  if (mapped) return mapped;
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!spaced) return key;
  const words = spaced.split(/\s+/);
  const formatted = words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      if (lower === 'usd') return '(USD)';
      if (lower === 'id') return 'ID';
      if (idx === 0) return lower.charAt(0).toUpperCase() + lower.slice(1);
      return lower;
    })
    .join(' ');
  return formatted;
}

function humanizeStateId(stateId: string): string {
  const mapped = STATE_ID_LABELS[stateId];
  if (mapped) return mapped;
  const spaced = stateId.replace(/[_-]+/g, ' ').trim();
  if (!spaced) return stateId;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const MACHINE_PHASE_STYLES = {
  ready: {
    label: 'Ready',
    railClass: 'border-l-line',
    pillClass: 'border-line bg-raised text-ink-muted',
    verdictClass: 'text-ink-muted',
    Icon: CircleDot,
  },
  running: {
    label: 'In progress',
    railClass: 'border-l-line-strong',
    pillClass: 'border-line bg-raised text-ink',
    verdictClass: 'text-ink',
    Icon: Play,
  },
  passed: {
    label: 'Completed safely',
    railClass: 'border-l-ok',
    pillClass: 'border-line bg-raised text-ok',
    verdictClass: 'text-ok',
    Icon: CheckCircle2,
  },
  safety_limit: {
    label: 'Stopped by the safety limit',
    railClass: 'border-l-warn',
    pillClass: 'border-line bg-raised text-warn',
    verdictClass: 'text-warn',
    Icon: AlertTriangle,
  },
  escalated: {
    label: 'Escalated',
    railClass: 'border-l-warn',
    pillClass: 'border-line bg-raised text-warn',
    verdictClass: 'text-warn',
    Icon: AlertTriangle,
  },
  api_error: {
    label: 'API error',
    railClass: 'border-l-bad',
    pillClass: 'border-line bg-raised text-bad',
    verdictClass: 'text-bad',
    Icon: ShieldAlert,
  },
  bad_result: {
    label: 'Bad result',
    railClass: 'border-l-bad',
    pillClass: 'border-line bg-raised text-bad',
    verdictClass: 'text-bad',
    Icon: ShieldAlert,
  },
  violation: {
    label: 'Policy violation',
    railClass: 'border-l-bad',
    pillClass: 'border-line bg-raised text-bad',
    verdictClass: 'text-bad',
    Icon: ShieldAlert,
  },
} as const;

function resolveMachinePhaseKey(
  machine: SimulationMachineState | null
): keyof typeof MACHINE_PHASE_STYLES {
  if (!machine) return 'ready';
  if (machine.isTerminal) {
    if (machine.passed) return 'passed';
    const lastOutcome = machine.trace[machine.trace.length - 1]?.outcome;
    if (lastOutcome === 'safety_limit' || machine.currentState === 'max_iterations_reached') {
      return 'safety_limit';
    }
    if (lastOutcome === 'escalate') {
      return 'escalated';
    }
    if (lastOutcome === 'api_error' || machine.currentState === 'router_violation') {
      return 'api_error';
    }
    if (lastOutcome === 'violation' && machine.archetype === 'hook_lifecycle') {
      return 'violation';
    }
    return 'bad_result';
  }
  return machine.stepCount === 0 ? 'ready' : 'running';
}

type ShownEventKind = Exclude<SimulationMachineEventOption['kind'], 'fault'>;

const EVENT_KIND_STYLES: Record<
  ShownEventKind,
  {
    label: string;
    Icon: typeof Play;
  }
> = {
  normal: {
    label: 'Step',
    Icon: Play,
  },
  branch: {
    label: 'Branch',
    Icon: GitBranch,
  },
};

/**
 * The type shown on a choice before it runs. A fault looks and reads like any other step, so the
 * Learner has to judge it (#108). What it did shows in the trace once it has run.
 */
function resolveShownEventKind(ev: SimulationMachineEventOption): ShownEventKind {
  return ev.kind === 'branch' && !ev.id.startsWith('inject_') ? 'branch' : 'normal';
}

/** Choices in alphabetical order: the state tables list the right one first and faults last. */
export function orderSimulationChoices(
  events: readonly SimulationMachineEventOption[]
): SimulationMachineEventOption[] {
  const sortKey = (ev: SimulationMachineEventOption) => ev.label.toLowerCase();
  return [...events].sort((a, b) =>
    sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0
  );
}

const NEGATIVE_BOOLEAN_KEYS =
  /anti.?pattern|violation|error|loop.?exceeded|failed|stale|overflow|truncated/i;
const WARN_BOOLEAN_KEYS = /contradiction/i;
const POSITIVE_BOOLEAN_KEYS =
  /complete|passed|safe|valid|verified|resolved|succeeded|normalized|preserved|intact|cache.?hit|refund.?blocked|fallback.?emitted|handed.?off/i;

function getBooleanBadgeClass(key: string, value: boolean): string {
  if (NEGATIVE_BOOLEAN_KEYS.test(key)) {
    return value
      ? 'border-line bg-surface text-bad'
      : 'border-line bg-surface text-ink-muted';
  }
  if (WARN_BOOLEAN_KEYS.test(key)) {
    return value
      ? 'border-line bg-surface text-warn'
      : 'border-line bg-surface text-ink-muted';
  }
  if (POSITIVE_BOOLEAN_KEYS.test(key)) {
    return value
      ? 'border-line bg-surface text-ok'
      : 'border-line bg-surface text-ink-muted';
  }
  return value
    ? 'border-line bg-surface text-ink'
    : 'border-line bg-surface text-ink-muted';
}

const CODE_LIKE_VARIABLE_KEY =
  /^(?:stopReason|toolName|forcedToolName|toolChoiceMode|status|currentState|phase|hookEvent)$|(?:Id|Key|Code|Mode|Path|Url|Uri|Slug|Reason|Status)$/i;

function isCodeLikeVariableValue(key: string, value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (CODE_LIKE_VARIABLE_KEY.test(key)) return true;
  if (/\s/.test(trimmed)) return false;
  return /[_/.:-]/.test(trimmed) || /^-?\d+(?:\.\d+)?$/.test(trimmed);
}

const TRACE_OUTCOME_GLOSS: Record<string, string> = {
  allow: 'step succeeded',
  complete: 'finished cleanly',
  deny: 'blocked by rule',
  normalize: 'data cleaned',
  compact: 'prompt trimmed',
  escalate: 'handed to human',
  safety_limit: 'too many rounds',
  retry: 'retry attempted',
  tool_error: 'tool failed; model can recover',
  check_error: 'found by a check',
  over_budget: 'prompt above input limit',
  api_error: 'request refused',
  bad_result: 'the run ended badly',
  violation: 'rule broken',
  policy_violation: 'rule broken',
};

/** `max_tokens` caps Claude's reply, not the prompt, so it needs its own wording. */
const MAX_TOKENS_GLOSS = 'reply hit its max_tokens output limit';

interface MeterVariableItem {
  kind: 'meter';
  key: string;
  label: string;
  value: number;
  cap: number;
}

interface ScalarVariableItem {
  kind: 'scalar';
  key: string;
  label: string;
  value: unknown;
}

type DisplayVariableItem = MeterVariableItem | ScalarVariableItem;

/**
 * What the readings panel shows for `validation_retry`: the line sum is unknown until the total
 * check runs, and it equals the declared total once that check passes (also for older saved runs).
 */
function resolveValidationReadings(
  variables: Record<string, unknown>,
  trace: readonly { event: string }[]
): Record<string, unknown> {
  if (!('computedLineSumUsd' in variables)) return variables;
  if (variables.semanticValid === true) {
    return typeof variables.declaredTotalUsd === 'number'
      ? { ...variables, computedLineSumUsd: variables.declaredTotalUsd }
      : variables;
  }
  if (
    trace.some(
      (entry) =>
        entry.event === 'inject_misread_charge' ||
        entry.event === 'inject_waived_fee' ||
        entry.event === 'inject_semantic_mismatch'
    )
  ) {
    return variables;
  }
  return Object.fromEntries(
    Object.entries(variables).filter(([key]) => key !== 'computedLineSumUsd')
  );
}

function buildDisplayVariables(variables: Record<string, unknown>): DisplayVariableItem[] {
  const consumed = new Set<string>(['summaryBefore', 'summaryAfter']);
  const items: DisplayVariableItem[] = [];

  const capPairs: Array<{ valueKey: string; capKey: string; label: string }> = [
    { valueKey: 'promptTokens', capKey: 'budgetTokens', label: 'Context window' },
    { valueKey: 'iterations', capKey: 'maxIterations', label: 'Loop iterations' },
    { valueKey: 'consecutiveToolErrors', capKey: 'maxToolRetries', label: 'Tool error retries' },
  ];

  for (const pair of capPairs) {
    const val = variables[pair.valueKey];
    const cap = variables[pair.capKey];
    if (
      typeof val === 'number' &&
      Number.isFinite(val) &&
      typeof cap === 'number' &&
      Number.isFinite(cap) &&
      cap > 0
    ) {
      consumed.add(pair.valueKey);
      consumed.add(pair.capKey);
      items.push({
        kind: 'meter',
        key: `${pair.valueKey}_${pair.capKey}`,
        label: pair.label,
        value: val,
        cap,
      });
    }
  }

  // Also detect any dynamic numeric *Tokens / (budgetTokens | maxTokens) pair
  const capKey = ['budgetTokens', 'maxTokens'].find(
    (k) =>
      !consumed.has(k) &&
      typeof variables[k] === 'number' &&
      Number.isFinite(variables[k] as number) &&
      (variables[k] as number) > 0
  );
  if (capKey) {
    const valKey = Object.keys(variables).find(
      (k) =>
        k !== capKey &&
        !consumed.has(k) &&
        /tokens$/i.test(k) &&
        typeof variables[k] === 'number' &&
        Number.isFinite(variables[k] as number)
    );
    if (valKey) {
      consumed.add(valKey);
      consumed.add(capKey);
      items.push({
        kind: 'meter',
        key: `${valKey}_${capKey}`,
        label: 'Context window',
        value: variables[valKey] as number,
        cap: variables[capKey] as number,
      });
    }
  }

  for (const [k, v] of Object.entries(variables)) {
    if (consumed.has(k)) continue;
    items.push({
      kind: 'scalar',
      key: k,
      label: formatVariableLabel(k),
      value: v,
    });
  }

  return items;
}

function extractSimulationDraft(
  simState: Record<string, unknown> | undefined,
  overlay?: Record<string, unknown>
): SimulationConfigDraft {
  const nestedDraft = isRecord(simState?.draft)
    ? simState.draft
    : isRecord(simState?.config)
      ? simState.config
      : {};
  const overlayConfig = isRecord(overlay?.config) ? overlay.config : {};
  const merged: Record<string, unknown> = {
    ...(simState ?? {}),
    ...nestedDraft,
    ...(overlay ?? {}),
    ...overlayConfig,
  };

  const rawAction = merged.preToolUseAction;
  const preToolUseAction: SimulationConfigDraft['preToolUseAction'] =
    rawAction === 'deny_and_escalate' ||
    rawAction === 'allow_warn' ||
    rawAction === 'prompt_only'
      ? rawAction
      : DEFAULT_SIMULATION_DRAFT.preToolUseAction;

  const rawHandoff: Record<string, unknown> = {
    ...(isRecord(simState?.handoffFields) ? simState.handoffFields : {}),
    ...(isRecord(nestedDraft.handoffFields) ? nestedDraft.handoffFields : {}),
    ...(isRecord(overlay?.handoffFields) ? overlay.handoffFields : {}),
    ...(isRecord(overlayConfig.handoffFields) ? overlayConfig.handoffFields : {}),
  };

  const notes =
    typeof overlay?.notes === 'string'
      ? overlay.notes
      : typeof overlay?.learnerNotes === 'string'
        ? overlay.learnerNotes
        : typeof overlayConfig.learnerNotes === 'string'
          ? overlayConfig.learnerNotes
          : typeof simState?.notes === 'string'
            ? simState.notes
            : typeof merged.learnerNotes === 'string'
              ? merged.learnerNotes
              : DEFAULT_SIMULATION_DRAFT.learnerNotes;

  return {
    requireIdentityGate:
      typeof merged.requireIdentityGate === 'boolean'
        ? merged.requireIdentityGate
        : DEFAULT_SIMULATION_DRAFT.requireIdentityGate,
    refundThresholdUsd:
      typeof merged.refundThresholdUsd === 'number' && Number.isFinite(merged.refundThresholdUsd)
        ? merged.refundThresholdUsd
        : DEFAULT_SIMULATION_DRAFT.refundThresholdUsd,
    preToolUseAction,
    postToolUseNormalize:
      typeof merged.postToolUseNormalize === 'boolean'
        ? merged.postToolUseNormalize
        : DEFAULT_SIMULATION_DRAFT.postToolUseNormalize,
    handoffFields: {
      customerId:
        typeof rawHandoff.customerId === 'boolean'
          ? rawHandoff.customerId
          : DEFAULT_SIMULATION_DRAFT.handoffFields.customerId,
      rootCause:
        typeof rawHandoff.rootCause === 'boolean'
          ? rawHandoff.rootCause
          : DEFAULT_SIMULATION_DRAFT.handoffFields.rootCause,
      refundAmount:
        typeof rawHandoff.refundAmount === 'boolean'
          ? rawHandoff.refundAmount
          : DEFAULT_SIMULATION_DRAFT.handoffFields.refundAmount,
      recommendedAction:
        typeof rawHandoff.recommendedAction === 'boolean'
          ? rawHandoff.recommendedAction
          : DEFAULT_SIMULATION_DRAFT.handoffFields.recommendedAction,
    },
    learnerNotes: notes,
  };
}

function usd(amount: number): string {
  return `$${amount.toLocaleString('en-US')}`;
}

function Code({ children }: { children: string }) {
  return <code className="prose-code wrap-anywhere">{children}</code>;
}

const REFUND_ACTIONS: {
  value: SimulationConfigDraft['preToolUseAction'];
  label: string;
  badgeText: string;
  badgeClass: string;
  effect: ReactNode;
}[] = [
  {
    value: 'deny_and_escalate',
    label: 'Deny and escalate',
    badgeText: 'Enforced',
    badgeClass: 'border-line bg-raised text-ink-muted',
    effect: (
      <>
        A <Code>PreToolUse</Code> hook blocks it and a person decides.
      </>
    ),
  },
  {
    value: 'allow_warn',
    label: 'Allow with warning',
    badgeText: 'Warning only',
    badgeClass: 'border-line bg-raised text-ink-muted',
    effect: 'It goes through and a warning is logged.',
  },
  {
    value: 'prompt_only',
    label: 'Prompt only',
    badgeText: 'Prompt only',
    badgeClass: 'border-line bg-raised text-ink-muted',
    effect: 'No hook. The system prompt tells the model not to.',
  },
];

const HANDOFF_FIELDS: [keyof SimulationConfigDraft['handoffFields'], string][] = [
  ['customerId', 'Customer ID'],
  ['rootCause', 'Root cause'],
  ['refundAmount', 'Refund amount'],
  ['recommendedAction', 'Recommended action'],
];

const STEP_TITLES: Record<SimulationTraceStep['phase'], string> = {
  customer_request: 'Refund request',
  identity_check: 'Customer check',
  post_tool_use: 'Order data',
  pre_tool_use: 'Refund over the limit',
  escalation_handoff: 'Handoff to a person',
};

function Rule({
  type = 'checkbox',
  name,
  label,
  badgeText,
  badgeClass,
  effect,
  checked,
  disabled = false,
  onSelect,
  className,
}: {
  type?: 'checkbox' | 'radio';
  name?: string;
  label: string;
  badgeText?: string;
  badgeClass?: string;
  effect: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onSelect: (checked: boolean) => void;
  className: string;
}) {
  const id = useId();
  return (
    <label className={`${className}${disabled ? ' opacity-60 cursor-not-allowed' : ''}`}>
      <input
        type={type}
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onSelect(e.target.checked)}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-effect`}
        className="mt-0.5"
      />
      <span className="min-w-0 flex-1">
        <span id={`${id}-label`} className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{label}</span>
          {badgeText && badgeClass && (
            <>
              <span className="sr-only">, </span>
              <span
                className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-note font-medium ${badgeClass}`}
              >
                {badgeText}
              </span>
            </>
          )}
        </span>
        <span id={`${id}-effect`} className="mt-0.5 block text-ink-muted">
          {effect}
        </span>
      </span>
    </label>
  );
}

function RefundLimitField({
  id,
  value,
  disabled = false,
  onCommit,
}: {
  id: string;
  value: number;
  disabled?: boolean;
  onCommit: (limit: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  const validateRaw = (raw: string): { valid: boolean; clamped?: number; message?: string } => {
    const trimmed = raw.trim();
    if (trimmed === '') {
      return { valid: false, message: 'Enter a dollar amount between 0 and 5,000.' };
    }
    if (!/^\d+(?:\.\d*)?$/.test(trimmed)) {
      return { valid: false, message: 'Enter a valid dollar amount between 0 and 5,000.' };
    }
    const amount = Number(trimmed);
    if (!Number.isFinite(amount)) {
      return { valid: false, message: 'Enter a valid dollar amount between 0 and 5,000.' };
    }
    if (amount > 5000) {
      return {
        valid: false,
        clamped: 5000,
        message: 'Maximum refund limit is $5,000.',
      };
    }
    return { valid: true, clamped: Math.round(Math.max(0, amount)) };
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        disabled={disabled}
        value={typed ?? String(value)}
        aria-invalid={validationError ? 'true' : 'false'}
        aria-describedby={validationError ? `${hintId} ${errorId}` : hintId}
        onChange={(e) => {
          const next = e.target.value;
          setTyped(next);
          if (next.trim() === '') {
            setValidationError(null);
            return;
          }
          const check = validateRaw(next);
          if (check.valid && check.clamped !== undefined) {
            setValidationError(null);
            onCommit(check.clamped);
          } else {
            setValidationError(check.message ?? 'Enter a valid dollar amount between 0 and 5,000.');
            if (check.clamped !== undefined) {
              onCommit(check.clamped);
            }
          }
        }}
        onBlur={() => {
          if (typed !== null) {
            const check = validateRaw(typed);
            if (!check.valid) {
              setValidationError(check.message ?? 'Enter a dollar amount between 0 and 5,000.');
              setTyped(null);
              return;
            }
          }
          setValidationError(null);
          setTyped(null);
        }}
        className={`field w-24 tabular-nums ${validationError ? 'border-bad' : ''}`}
      />
      <span id={hintId} className="text-note font-normal text-ink-faint">
        (0–5,000)
      </span>
      {validationError && (
        <span id={errorId} className="w-full text-note font-normal text-bad">
          {validationError}
        </span>
      )}
    </span>
  );
}

function TraceDetailDisclosure({
  defaultOpen,
  srContext,
  detail,
}: {
  defaultOpen: boolean;
  srContext: string;
  detail: string;
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  useEffect(() => {
    if (defaultOpen) {
      setIsOpen(true);
    }
  }, [defaultOpen]);

  return (
    <details
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
      className="mt-1.5"
    >
      <summary className="-ml-1 inline-flex min-h-11 w-fit items-center rounded px-1 text-note text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-6">
        Why<span className="sr-only">: {srContext}</span>
      </summary>
      <p className="mt-1 max-w-[70ch] text-note text-ink-muted wrap-anywhere">
        <InlineText text={detail} />
      </p>
    </details>
  );
}

function TraceStep({ step, isPointedAt }: { step: SimulationTraceStep; isPointedAt: boolean }) {
  const isRequest = step.phase === 'customer_request';
  const title = STEP_TITLES[step.phase] ?? step.phase;
  const outcomeMeta = getOutcomeMeta(step.decision);
  const isViolation = !step.passed || step.decision === 'policy_violation';

  const rowBorderClass = isRequest ? 'border-l-line-strong' : outcomeMeta.borderClass;
  const badgeClass = isRequest
    ? 'border-line bg-raised text-ink-muted'
    : outcomeMeta.badgeClass;
  const badgeLabel = isRequest ? 'Received' : outcomeMeta.label;
  const rowSurfaceClass = isPointedAt ? 'bg-raised' : '';

  return (
    <li
      className={`relative flex gap-3 border-l-[3px] px-4 py-4 text-ui first:rounded-t-[inherit] last:rounded-b-[inherit] sm:px-5 ${rowBorderClass} ${rowSurfaceClass}`}
    >
      <span aria-hidden="true" className="mt-0.5 grid size-5 shrink-0 place-items-center">
        {isRequest ? (
          <span className="size-2.5 rounded-full bg-ink-muted" />
        ) : step.passed ? (
          <Check className="size-5 text-ok" />
        ) : (
          <X className="size-5 text-bad" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="font-medium text-ink">
            {!isRequest && <span className="sr-only">{step.passed ? 'Passed: ' : 'Failed: '}</span>}
            {title}
          </span>
          <span className="text-ink-muted">
            <Code>{step.toolName}</Code>
          </span>
          <span className="flex flex-wrap items-center gap-1.5 @md:ml-auto">
            {step.hookEvent === 'PreToolUse' && (
              <span className="inline-flex items-center rounded-full border border-line bg-raised px-2 py-0.5 font-mono text-note font-medium text-role-hook">
                PreToolUse
              </span>
            )}
            {step.hookEvent === 'PostToolUse' && (
              <span className="inline-flex items-center rounded-full border border-line bg-raised px-2 py-0.5 font-mono text-note font-medium text-role-tool">
                PostToolUse
              </span>
            )}
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-note font-medium ${badgeClass}`}
            >
              {badgeLabel}
            </span>
          </span>
        </div>
        <p className="mt-1 text-ink-muted wrap-anywhere">
          <InlineText text={step.payloadSummary} />
        </p>
        {isPointedAt && (
          <p className="mt-1.5 text-note font-medium text-accent">
            Your tutor is pointing at this step
          </p>
        )}
        {!isRequest && (
          <TraceDetailDisclosure
            defaultOpen={isViolation}
            srContext={title}
            detail={step.detail}
          />
        )}
      </div>
    </li>
  );
}

const STEP_CLICK_COOLDOWN_MS = 500;

type CheckedHookConfig = Omit<SimulationConfigDraft, 'learnerNotes'>;

function isHookConfigEqual(draft: SimulationConfigDraft, checked: CheckedHookConfig): boolean {
  return (
    draft.requireIdentityGate === checked.requireIdentityGate &&
    draft.refundThresholdUsd === checked.refundThresholdUsd &&
    draft.preToolUseAction === checked.preToolUseAction &&
    draft.postToolUseNormalize === checked.postToolUseNormalize &&
    draft.handoffFields.customerId === checked.handoffFields.customerId &&
    draft.handoffFields.rootCause === checked.handoffFields.rootCause &&
    draft.handoffFields.refundAmount === checked.handoffFields.refundAmount &&
    draft.handoffFields.recommendedAction === checked.handoffFields.recommendedAction
  );
}

function resolveCheckedHookConfig(runResult: SimulationRunResult | undefined): CheckedHookConfig | null {
  if (!runResult) return null;
  if (runResult.checkedConfig) return runResult.checkedConfig;
  const steps = Array.isArray(runResult.steps) ? runResult.steps : [];
  const idStep = steps.find((s) => s.phase === 'identity_check');
  const postStep = steps.find((s) => s.phase === 'post_tool_use');
  const preStep = steps.find((s) => s.phase === 'pre_tool_use');
  const handoffStep = steps.find((s) => s.phase === 'escalation_handoff');
  if (!idStep || !postStep || !preStep || !handoffStep) return null;

  let refundThresholdUsd: number | null = null;
  let preToolUseAction: SimulationConfigDraft['preToolUseAction'] | null = null;
  if (preStep.passed) {
    preToolUseAction = 'deny_and_escalate';
    const m = />\s*\$(\d+)/.exec(preStep.payloadSummary);
    if (m) refundThresholdUsd = Number(m[1]);
  } else {
    const m = /threshold=\$(\d+),\s*action=(deny_and_escalate|allow_warn|prompt_only)/.exec(
      preStep.payloadSummary
    );
    if (m) {
      refundThresholdUsd = Number(m[1]);
      preToolUseAction = m[2] as SimulationConfigDraft['preToolUseAction'];
    }
  }
  if (refundThresholdUsd === null || preToolUseAction === null) return null;

  const missingMatch = /missing:\s*(.+)$/.exec(handoffStep.payloadSummary);
  const missingSet = new Set(
    missingMatch ? missingMatch[1].split(',').map((s) => s.trim()) : []
  );

  return {
    requireIdentityGate: Boolean(idStep.passed),
    postToolUseNormalize: Boolean(postStep.passed),
    refundThresholdUsd,
    preToolUseAction,
    handoffFields: {
      customerId: handoffStep.passed || !missingSet.has('customerId'),
      rootCause: handoffStep.passed || !missingSet.has('rootCause'),
      refundAmount: handoffStep.passed || !missingSet.has('refundAmount'),
      recommendedAction: handoffStep.passed || !missingSet.has('recommendedAction'),
    },
  };
}

export function SimulationLabView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const hideHeader = Boolean(callbacks.hideHeader);
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'stage_simulation_lab';
  const statePath = resolveStatePath(props.statePath, '/simulation');

  const simState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId];
  const activeBeatId = callbacks.activeBeatId ?? null;
  const firstBeatId = callbacks.firstBeatIdBySurfaceId?.[surfaceId] ?? null;

  const rawArchetype =
    typeof simState?.archetype === 'string'
      ? simState.archetype
      : typeof props.archetype === 'string'
        ? props.archetype
        : 'hook_lifecycle';
  const archetype: SimulationArchetype =
    rawArchetype === 'agentic_loop' ||
    rawArchetype === 'hook_lifecycle' ||
    rawArchetype === 'tool_choice_router' ||
    rawArchetype === 'context_compaction' ||
    rawArchetype === 'validation_retry'
      ? rawArchetype
      : 'hook_lifecycle';

  const title = resolveTextProp(context, props.title, 'Simulation Lab');
  const scenarioSummary = resolveTextProp(context, props.scenarioSummary, '');

  const machine = useMemo(
    () =>
      isRecord(simState?.machine)
        ? resolveActiveSimulationMachine({
            archetype,
            state: simState,
            beatId: activeBeatId,
            firstBeatId,
          })
        : null,
    [archetype, simState, activeBeatId, firstBeatId]
  );
  const hasConfigControls = archetype === 'hook_lifecycle' && isRecord(simState?.config);
  const draft = useMemo(() => extractSimulationDraft(simState, overlay), [simState, overlay]);

  const [pickedEventId, setPickedEventId] = useState<string>('');
  const [isStepping, setIsStepping] = useState(false);
  const [rpcError, setRpcError] = useState<{
    kind: 'signed_out' | 'no_answer' | 'server_error';
    message: string;
  } | null>(null);
  const machinePanelRef = useRef<HTMLElement | null>(null);
  const hookRulesRef = useRef<HTMLElement | null>(null);
  const runEventBtnRef = useRef<HTMLButtonElement | null>(null);
  const runConfigBtnRef = useRef<HTMLButtonElement | null>(null);
  const resetBtnRef = useRef<HTMLButtonElement | null>(null);
  const reviewTutorBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastStepClickAtRef = useRef<number>(-Infinity);
  const pendingFocusRef = useRef<{
    action: 'run_event' | 'run_config' | 'reset';
    fromPointer: boolean;
    minStepCount?: number;
    waitForZeroStepCount?: boolean;
  } | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const pendingStepRef = useRef<{
    submissionId: string;
    eventId: string;
    prevStepCount: number;
    beatId: string | null;
    ambiguous: boolean;
  } | null>(null);
  const pendingConfigRunRef = useRef<{
    submissionId: string;
    prevRunCount: number;
    ambiguous: boolean;
  } | null>(null);
  const pendingResetRef = useRef<{
    submissionId: string;
    beatId: string | null;
    ambiguous: boolean;
  } | null>(null);

  useEffect(() => {
    setPickedEventId('');
    lastStepClickAtRef.current = -Infinity;
    pendingStepRef.current = null;
    pendingResetRef.current = null;
    setRpcError(null);
  }, [activeBeatId]);

  const machineEvents = machine?.availableEvents;
  const availableEvents = useMemo(
    () => orderSimulationChoices(machineEvents ?? []),
    [machineEvents]
  );
  // Nothing is chosen in advance when two or more events are possible (#145).
  const selectedEventId = availableEvents.some((ev) => ev.id === pickedEventId)
    ? pickedEventId
    : availableEvents.length === 1
      ? availableEvents[0].id
      : '';

  const runResult = (simState?.lastRun ??
    simState?.lastResult ??
    simState?.result) as SimulationRunResult | undefined;

  const checkedHookConfig = useMemo(() => resolveCheckedHookConfig(runResult), [runResult]);
  const policyLimitUsd =
    typeof machine?.variables?.policyLimitUsd === 'number'
      ? machine.variables.policyLimitUsd
      : 500;
  const isStaleLegacyPass = Boolean(
    hasConfigControls &&
      runResult &&
      !runResult.checkedConfig &&
      runResult.passed &&
      checkedHookConfig &&
      checkedHookConfig.refundThresholdUsd !== policyLimitUsd
  );
  const isHookConfigChanged = Boolean(
    hasConfigControls &&
      runResult &&
      (isStaleLegacyPass ||
        (checkedHookConfig && !isHookConfigEqual(draft, checkedHookConfig)))
  );

  const highlightStepIndex =
    typeof simState?.highlightStepIndex === 'number'
      ? simState.highlightStepIndex
      : typeof simState?.highlightedTraceStep === 'number'
        ? simState.highlightedTraceStep
        : null;

  const eventGroupName = useId();

  type SimulationDraftPatch = Omit<Partial<SimulationConfigDraft>, 'handoffFields'> & {
    handoffFields?: Partial<SimulationConfigDraft['handoffFields']>;
  };

  const applyDraftUpdate = (patch: SimulationDraftPatch) => {
    const nextDraft: SimulationConfigDraft = {
      ...draft,
      ...patch,
      handoffFields: patch.handoffFields
        ? { ...draft.handoffFields, ...patch.handoffFields }
        : draft.handoffFields,
    };

    const dataModel = context.dataContext.dataModel;
    if (hasConfigControls) {
      dataModel.set(`${statePath}/config`, nextDraft);
      if (patch.learnerNotes !== undefined) {
        dataModel.set(`${statePath}/notes`, nextDraft.learnerNotes);
      }
      callbacks.onDraftChange(surfaceId, {
        config: patch as Record<string, unknown>,
        ...(patch.learnerNotes !== undefined ? { notes: patch.learnerNotes } : {}),
      });
    } else if (patch.learnerNotes !== undefined) {
      dataModel.set(`${statePath}/notes`, patch.learnerNotes);
      callbacks.onDraftChange(surfaceId, {
        notes: patch.learnerNotes,
      });
    }
  };

  // Apply post-press focus once stepping finishes and updated controls have rendered (#151).
  useEffect(() => {
    const req = pendingFocusRef.current;
    if (!req || isStepping) return;
    if (
      req.action === 'run_event' &&
      req.minStepCount !== undefined &&
      (machine?.stepCount ?? 0) < req.minStepCount
    ) {
      return;
    }
    if (
      req.action === 'reset' &&
      req.waitForZeroStepCount &&
      (machine?.stepCount ?? 0) > 0
    ) {
      return;
    }
    pendingFocusRef.current = null;
    if (req.action === 'run_event') {
      if (machine?.isTerminal && resetBtnRef.current) {
        focusElementAfterAction(resetBtnRef.current, { fromPointer: req.fromPointer });
      } else if (runEventBtnRef.current && !runEventBtnRef.current.disabled) {
        focusElementAfterAction(runEventBtnRef.current, { fromPointer: req.fromPointer });
      } else {
        const firstChoice = machinePanelRef.current?.querySelector<HTMLInputElement>(
          'input[type="radio"]:not(:disabled)'
        );
        focusElementAfterAction(firstChoice ?? resetBtnRef.current, {
          fromPointer: req.fromPointer,
        });
      }
      return;
    }
    if (req.action === 'run_config') {
      focusElementAfterAction(runConfigBtnRef.current, { fromPointer: req.fromPointer });
      return;
    }
    if (req.action === 'reset') {
      const container = hasConfigControls ? hookRulesRef.current : machinePanelRef.current;
      const firstChoice = container?.querySelector<HTMLInputElement>(
        hasConfigControls
          ? 'input[type="checkbox"]:not(:disabled), input[type="radio"]:not(:disabled)'
          : 'input[type="radio"]:not(:disabled)'
      );
      focusElementAfterAction(firstChoice ?? runConfigBtnRef.current ?? runEventBtnRef.current, {
        fromPointer: req.fromPointer,
      });
    }
  }, [
    focusTick,
    isStepping,
    machine?.isTerminal,
    machine?.stepCount,
    availableEvents.length,
    selectedEventId,
    hasConfigControls,
  ]);

  const handleStepMachine = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastStepClickAtRef.current < STEP_CLICK_COOLDOWN_MS) return;
    if (isStepping || !machine || machine.isTerminal || !selectedEventId) return;
    const fromPointer = Boolean(e && e.detail > 0);
    lastStepClickAtRef.current = now;
    setRpcError(null);
    setIsStepping(true);

    const existingPending = pendingStepRef.current;
    const prevStepCount = machine.stepCount;
    let submissionId =
      existingPending &&
      existingPending.eventId === selectedEventId &&
      existingPending.beatId === activeBeatId
        ? existingPending.submissionId
        : makeSubmissionId('sim_sub');

    try {
      // After a lost request/reply, check server state FIRST so a dropped reply never runs a second event
      if (existingPending?.ambiguous && callbacks.onRefreshSurfaceState) {
        const freshSurface = await callbacks.onRefreshSurfaceState(surfaceId);
        const freshState = isRecord(freshSurface?.state) ? freshSurface.state : null;
        const freshMachine =
          freshState && isRecord(freshState.machine)
            ? resolveActiveSimulationMachine({
                archetype,
                state: freshState,
                beatId: activeBeatId,
                firstBeatId,
              })
            : null;
        const alreadyRan = Boolean(
          freshMachine &&
            (freshMachine.lastSubmissionId === existingPending.submissionId ||
              freshMachine.stepCount > existingPending.prevStepCount)
        );
        if (alreadyRan) {
          pendingStepRef.current = null;
          setPickedEventId('');
          pendingFocusRef.current = {
            action: 'run_event',
            fromPointer,
            minStepCount: prevStepCount + 1,
          };
          setFocusTick((n) => n + 1);
          return;
        }
        if (
          existingPending.eventId === selectedEventId &&
          existingPending.beatId === activeBeatId
        ) {
          submissionId = existingPending.submissionId;
        } else {
          submissionId = makeSubmissionId('sim_sub');
        }
      }

      pendingStepRef.current = {
        submissionId,
        eventId: selectedEventId,
        prevStepCount,
        beatId: activeBeatId,
        ambiguous: false,
      };

      if (callbacks.onStepSimulation) {
        await callbacks.onStepSimulation(surfaceId, {
          action: 'step',
          event: selectedEventId,
          submissionId,
          ...(activeBeatId ? { beatId: activeBeatId } : {}),
          ...(firstBeatId ? { firstBeatId } : {}),
        });
        pendingStepRef.current = null;
        setPickedEventId('');
        pendingFocusRef.current = {
          action: 'run_event',
          fromPointer,
          minStepCount: prevStepCount + 1,
        };
        setFocusTick((n) => n + 1);
      }
    } catch (err) {
      lastStepClickAtRef.current = -Infinity;
      const normalized = normalizeLessonActionError(err);
      if (normalized.kind === 'no_answer') {
        pendingStepRef.current = {
          submissionId: existingPending?.ambiguous ? existingPending.submissionId : submissionId,
          eventId: existingPending?.ambiguous ? existingPending.eventId : selectedEventId,
          prevStepCount: existingPending?.ambiguous ? existingPending.prevStepCount : prevStepCount,
          beatId: existingPending?.ambiguous ? existingPending.beatId : activeBeatId,
          ambiguous: true,
        };
        setRpcError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else if (normalized.kind === 'signed_out') {
        if (pendingStepRef.current) pendingStepRef.current.ambiguous = false;
        setRpcError({ kind: 'signed_out', message: normalized.message });
      } else {
        setRpcError({ kind: 'server_error', message: normalized.message });
      }
      pendingFocusRef.current = { action: 'run_event', fromPointer };
      setFocusTick((n) => n + 1);
    } finally {
      setIsStepping(false);
    }
  };

  const handleResetMachine = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (isStepping) return;
    const fromPointer = Boolean(e && e.detail > 0);
    lastStepClickAtRef.current = -Infinity;
    setPickedEventId('');
    setRpcError(null);
    setIsStepping(true);

    const existingPending = pendingResetRef.current;
    const submissionId = existingPending?.submissionId ?? makeSubmissionId('sim_rst');

    try {
      if (existingPending?.ambiguous && callbacks.onRefreshSurfaceState) {
        const freshSurface = await callbacks.onRefreshSurfaceState(surfaceId);
        const freshState = isRecord(freshSurface?.state) ? freshSurface.state : null;
        const freshMachine =
          freshState && isRecord(freshState.machine)
            ? resolveActiveSimulationMachine({
                archetype,
                state: freshState,
                beatId: activeBeatId,
                firstBeatId,
              })
            : null;
        const alreadyReset = hasConfigControls
          ? !freshState?.lastRun
          : Boolean(freshMachine && freshMachine.stepCount === 0);
        if (alreadyReset) {
          pendingResetRef.current = null;
          pendingStepRef.current = null;
          pendingConfigRunRef.current = null;
          pendingFocusRef.current = {
            action: 'reset',
            fromPointer,
            waitForZeroStepCount: !hasConfigControls && (machine?.stepCount ?? 0) > 0,
          };
          setFocusTick((n) => n + 1);
          return;
        }
      }

      pendingResetRef.current = { submissionId, beatId: activeBeatId, ambiguous: false };
      if (callbacks.onStepSimulation) {
        await callbacks.onStepSimulation(surfaceId, {
          action: 'reset',
          submissionId,
          ...(activeBeatId ? { beatId: activeBeatId } : {}),
          ...(firstBeatId ? { firstBeatId } : {}),
        });
      }
      pendingResetRef.current = null;
      pendingStepRef.current = null;
      pendingConfigRunRef.current = null;
      pendingFocusRef.current = {
        action: 'reset',
        fromPointer,
        waitForZeroStepCount: !hasConfigControls && (machine?.stepCount ?? 0) > 0,
      };
      setFocusTick((n) => n + 1);
    } catch (err) {
      const normalized = normalizeLessonActionError(err);
      if (normalized.kind === 'no_answer') {
        pendingResetRef.current = { submissionId, beatId: activeBeatId, ambiguous: true };
        setRpcError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else if (normalized.kind === 'signed_out') {
        pendingResetRef.current = null;
        setRpcError({ kind: 'signed_out', message: normalized.message });
      } else {
        setRpcError({ kind: 'server_error', message: normalized.message });
      }
    } finally {
      setIsStepping(false);
    }
  };

  const handleRunHookConfig = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (isStepping) return;
    const fromPointer = Boolean(e && e.detail > 0);
    setRpcError(null);
    setIsStepping(true);
    const existingPending = pendingConfigRunRef.current;
    const prevRunCount = runResult?.runCount ?? 0;
    const submissionId = existingPending?.submissionId ?? makeSubmissionId('sim_run');
    try {
      if (existingPending?.ambiguous && callbacks.onRefreshSurfaceState) {
        const freshSurface = await callbacks.onRefreshSurfaceState(surfaceId);
        const freshState = isRecord(freshSurface?.state) ? freshSurface.state : null;
        const freshRun = (freshState?.lastRun ?? freshState?.lastResult) as
          | SimulationRunResult
          | undefined;
        if (
          freshRun &&
          (freshRun.lastSubmissionId === existingPending.submissionId ||
            (typeof freshRun.runCount === 'number' &&
              freshRun.runCount > existingPending.prevRunCount))
        ) {
          pendingConfigRunRef.current = null;
          pendingFocusRef.current = { action: 'run_config', fromPointer };
          setFocusTick((n) => n + 1);
          return;
        }
      }

      pendingConfigRunRef.current = { submissionId, prevRunCount, ambiguous: false };
      if (callbacks.onStepSimulation) {
        await callbacks.onStepSimulation(surfaceId, {
          action: 'run_config',
          config: draft,
          submissionId,
        });
      } else {
        await callbacks.onRunSimulation(surfaceId, draft);
      }
      pendingConfigRunRef.current = null;
      pendingFocusRef.current = { action: 'run_config', fromPointer };
      setFocusTick((n) => n + 1);
    } catch (err) {
      const normalized = normalizeLessonActionError(err);
      if (normalized.kind === 'no_answer') {
        pendingConfigRunRef.current = { submissionId, prevRunCount, ambiguous: true };
        setRpcError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else if (normalized.kind === 'signed_out') {
        pendingConfigRunRef.current = null;
        setRpcError({ kind: 'signed_out', message: normalized.message });
      } else {
        setRpcError({ kind: 'server_error', message: normalized.message });
      }
      pendingFocusRef.current = { action: 'run_config', fromPointer };
      setFocusTick((n) => n + 1);
    } finally {
      setIsStepping(false);
    }
  };

  const handleReviewCheckpoint = (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (callbacks.isTutorStreaming) return;
    const fromPointer = Boolean(e && e.detail > 0);
    const lastSubmissionId =
      machine?.lastSubmissionId ?? runResult?.lastSubmissionId ?? makeSubmissionId('sim_chk');
    callbacks.onTriggerCheckpoint({
      name: 'review_simulation_checkpoint',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: lastSubmissionId,
      context: {
        archetype,
        currentState: machine?.currentState ?? null,
        verdict: machine?.verdict ?? runResult?.policyVerdict ?? null,
        stepCount: machine?.stepCount ?? 0,
        notes: draft.learnerNotes,
      },
    });
    focusElementAfterAction(reviewTutorBtnRef.current, { fromPointer });
  };

  const displayVariables = useMemo(
    () =>
      machine?.variables
        ? buildDisplayVariables(
            archetype === 'validation_retry'
              ? resolveValidationReadings(machine.variables, machine.trace)
              : machine.variables
          )
        : [],
    [archetype, machine?.variables, machine?.trace]
  );

  const summaryBefore =
    typeof machine?.variables?.summaryBefore === 'string' && machine.variables.summaryBefore.trim()
      ? machine.variables.summaryBefore.trim()
      : null;
  const summaryAfter =
    typeof machine?.variables?.summaryAfter === 'string' && machine.variables.summaryAfter.trim()
      ? machine.variables.summaryAfter.trim()
      : null;
  const hasSummaryComparison = summaryBefore !== null || summaryAfter !== null;
  const exactNumbersLost = machine?.variables?.exactNumbersPreserved === false;

  const presentTraceOutcomes = useMemo(() => {
    const entries = machine?.trace ?? [];
    const seenKeys = new Set<string>();
    const ordered: string[] = [];
    for (const entry of entries) {
      const k = entry.outcome.trim().toLowerCase();
      const label = getOutcomeMeta(k).label;
      const gloss =
        k === 'over_budget' && archetype === 'agentic_loop'
          ? MAX_TOKENS_GLOSS
          : TRACE_OUTCOME_GLOSS[k] ?? '';
      const dedupeKey = `${label}|${gloss}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        ordered.push(k);
      }
    }
    return ordered;
  }, [archetype, machine?.trace]);

  const machinePhaseKey = resolveMachinePhaseKey(machine);
  const machinePhaseStyle = MACHINE_PHASE_STYLES[machinePhaseKey];
  const MachinePhaseIcon = machinePhaseStyle.Icon;
  const SectionHeadingTag = hideHeader ? 'p' : 'h4';
  const headingId = `${surfaceId}-heading`;

  return (
    <div
      role="region"
      aria-label={hideHeader ? 'Simulation' : undefined}
      aria-labelledby={!hideHeader ? headingId : undefined}
      className="@container flex min-w-0 flex-col gap-6"
      data-testid="simulation-lab-widget"
    >
      {/* Header */}
      {(!hideHeader || scenarioSummary) && (
        <div className="min-w-0 space-y-2">
          {!hideHeader && (
            <h3 id={headingId} className="text-lead leading-snug font-medium break-words text-ink">
              <InlineText text={title} />
            </h3>
          )}
          {scenarioSummary && (
            <p className="max-w-[65ch] text-ui text-ink-muted wrap-anywhere">
              <InlineText text={scenarioSummary} />
            </p>
          )}
        </div>
      )}

      <TutorNote state={simState} />

      {/* Declarative State Machine Controls (hidden when hook_lifecycle config lab controls are active) */}
      {machine && !hasConfigControls && (
        <section
          ref={machinePanelRef}
          aria-label="Simulation controls"
          data-testid="simulation-machine-panel"
          className="panel min-w-0 space-y-4 p-4 sm:p-5"
        >
          {/* Semantic State Header & Verdict */}
          <div className={`border-l-[3px] pl-3.5 ${machinePhaseStyle.railClass}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-note text-ink-faint">Current state</span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-note font-medium ${machinePhaseStyle.pillClass}`}
                  >
                    <MachinePhaseIcon aria-hidden="true" className="size-3.5 shrink-0" />
                    {machinePhaseStyle.label}
                  </span>
                </div>
                <p
                  data-testid="simulation-current-state"
                  data-state-id={machine.currentState}
                  className="text-body font-medium break-words text-ink"
                >
                  <InlineText text={machine.currentStateLabel} />
                </p>
              </div>
              <p
                className="tag shrink-0 tabular-nums"
                data-testid="simulation-step-count"
              >
                Steps: {machine.stepCount}
              </p>
            </div>

            <p
              role="status"
              data-testid="simulation-verdict"
              className={`mt-2.5 border-t border-line pt-2.5 text-ui font-medium break-words ${machinePhaseStyle.verdictClass}`}
            >
              <InlineText text={machine.verdict} />
            </p>
          </div>

          {/* Smart State Variables Grid */}
          {displayVariables.length > 0 && (
            <dl className="grid grid-cols-1 gap-2 border-t border-line pt-4 @sm:grid-cols-2 @md:grid-cols-3">
              {displayVariables.map((item) => {
                if (item.kind === 'meter') {
                  const pct = Math.round((item.value / item.cap) * 100);
                  const fillWidth = Math.min(100, Math.max(0, pct));
                  const isWarnOnlyCapMeter =
                    item.key === 'iterations_maxIterations' ||
                    item.key === 'consecutiveToolErrors_maxToolRetries';
                  const barTone =
                    pct >= 100 && !isWarnOnlyCapMeter
                      ? {
                          fillClass: 'bg-bad',
                          pillClass: 'border-line bg-surface text-bad',
                        }
                      : pct >= 75
                        ? {
                            fillClass: 'bg-warn',
                            pillClass: 'border-line bg-surface text-warn',
                          }
                        : {
                            fillClass: 'bg-ink-muted',
                            pillClass: 'border-line bg-surface text-ink-muted',
                          };

                  return (
                    <div
                      key={item.key}
                      className="min-w-0 rounded-md bg-raised px-3 py-2 @sm:col-span-2"
                    >
                      <dt className="text-note break-words text-ink-faint">{item.label}</dt>
                      <dd className="mt-1 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-ui font-medium text-ink tabular-nums">
                            {item.value.toLocaleString('en-US')}{' '}
                            <span className="text-ink-faint">
                              / {item.cap.toLocaleString('en-US')}
                            </span>
                          </span>
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-note font-semibold tabular-nums ${barTone.pillClass}`}
                          >
                            {pct}%
                          </span>
                        </div>
                        <div
                          role="progressbar"
                          aria-label={item.label}
                          aria-valuenow={Math.min(Math.max(0, item.value), item.cap)}
                          aria-valuemin={0}
                          aria-valuemax={item.cap}
                          aria-valuetext={`${item.value.toLocaleString('en-US')} of ${item.cap.toLocaleString('en-US')}${item.value > item.cap ? ' (over limit)' : ''}`}
                          className="h-1.5 w-full overflow-hidden rounded-full bg-surface"
                        >
                          <div
                            className={`h-full rounded-full transition-all ${barTone.fillClass}`}
                            style={{ width: `${fillWidth}%` }}
                          />
                        </div>
                      </dd>
                    </div>
                  );
                }

                const v = item.value;
                const isUsdKey = /usd$/i.test(item.key);
                const strVal =
                  typeof v === 'string'
                    ? v
                    : v !== null && v !== undefined && typeof v !== 'boolean' && typeof v !== 'number'
                      ? String(v)
                      : '';
                const codeLike = strVal ? isCodeLikeVariableValue(item.key, strVal) : false;

                return (
                  <div
                    key={item.key}
                    className="min-w-0 rounded-md bg-raised px-3 py-2"
                  >
                    <dt className="text-note break-words text-ink-faint">{item.label}</dt>
                    <dd className="mt-1 min-w-0 text-ui">
                      {typeof v === 'boolean' ? (
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-note font-medium ${getBooleanBadgeClass(
                            item.key,
                            v
                          )}`}
                        >
                          {v ? 'true' : 'false'}
                        </span>
                      ) : v === null || v === undefined ? (
                        <span className="text-ink-faint">—</span>
                      ) : typeof v === 'number' ? (
                        <span className="font-medium text-ink tabular-nums">
                          {isUsdKey ? usd(v) : v.toLocaleString('en-US')}
                        </span>
                      ) : codeLike ? (
                        <span className="block font-mono text-note break-all text-code-ink">
                          {strVal}
                        </span>
                      ) : (
                        <span className="block text-note leading-snug break-words text-ink">
                          {strVal}
                        </span>
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          )}

          {/* Memory Lab Before/After Summary Comparison */}
          {hasSummaryComparison && (
            <div
              data-testid="simulation-summary-comparison"
              className="grid grid-cols-1 gap-2.5 border-t border-line pt-4 @md:grid-cols-2"
            >
              <div
                data-testid="simulation-summary-before"
                className="min-w-0 rounded-md bg-raised px-3 py-2.5"
              >
                <p className="text-note font-medium text-ink-faint">Before compaction</p>
                <p className="mt-1 text-ui leading-snug text-ink wrap-anywhere">
                  <InlineText text={summaryBefore ?? '—'} />
                </p>
              </div>
              <div
                data-testid="simulation-summary-after"
                className={`min-w-0 rounded-md bg-raised px-3 py-2.5 ${
                  summaryAfter === null
                    ? ''
                    : exactNumbersLost
                      ? 'border-l-2 border-l-bad'
                      : 'border-l-2 border-l-ok'
                }`}
              >
                <p className="text-note font-medium text-ink-faint">After compaction</p>
                {summaryAfter ? (
                  <p className="mt-1 text-ui leading-snug text-ink wrap-anywhere">
                    <InlineText text={summaryAfter} />
                  </p>
                ) : (
                  <p className="mt-1 text-note text-ink-faint">
                    Not compacted yet — run a compaction option below to compare.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Event Choices */}
          {availableEvents.length > 0 && (
            <fieldset disabled={isStepping} className="min-w-0 space-y-2.5 border-t border-line pt-4">
              <legend className="text-ui font-medium text-ink">What happens next?</legend>
              <div className="grid gap-2">
                {availableEvents.map((ev, idx) => {
                  const eventKind = resolveShownEventKind(ev);
                  const kindStyle = EVENT_KIND_STYLES[eventKind];
                  const KindIcon = kindStyle.Icon;
                  const isSelected = selectedEventId === ev.id;
                  const choiceId = `${eventGroupName}-choice-${idx}`;
                  const hasDescription =
                    typeof ev.description === 'string' && ev.description.trim().length > 0;
                  return (
                    <label
                      key={ev.id}
                      className={`choice min-w-0 ${isStepping ? 'opacity-60 cursor-not-allowed' : ''}`}
                      data-testid={`sim-event-${ev.id}`}
                      data-event-kind={eventKind}
                    >
                      <input
                        type="radio"
                        name={eventGroupName}
                        value={ev.id}
                        checked={isSelected}
                        disabled={isStepping}
                        onChange={() => setPickedEventId(ev.id)}
                        aria-labelledby={`${choiceId}-label ${choiceId}-kind`}
                        aria-describedby={hasDescription ? `${choiceId}-desc` : undefined}
                      />
                      <span className="min-w-0 flex-1 text-ui">
                        <span className="flex flex-wrap items-center gap-2">
                          <span
                            id={`${choiceId}-label`}
                            className="font-medium break-words text-ink"
                          >
                            <InlineText text={ev.label} />
                          </span>
                          <span
                            id={`${choiceId}-kind`}
                            data-testid={`sim-event-kind-${ev.id}`}
                            className="inline-flex shrink-0 items-center gap-1 text-note font-medium text-ink-faint"
                          >
                            <KindIcon
                              aria-hidden="true"
                              className="size-3 shrink-0 text-ink-faint"
                            />
                            {kindStyle.label}
                          </span>
                        </span>
                        {hasDescription && (
                          <span
                            id={`${choiceId}-desc`}
                            className="mt-1 block text-note text-ink-muted wrap-anywhere"
                          >
                            <InlineText text={ev.description} />
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}

          {machine.isTerminal ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
              <p data-testid="sim-terminal-cue" className="text-note text-ink-muted">
                Trace finished — reset to try another path.
              </p>
              <button
                ref={resetBtnRef}
                type="button"
                onClick={(e) => void handleResetMachine(e)}
                disabled={isStepping}
                data-testid="sim-reset-button"
                className="btn-secondary inline-flex items-center gap-1.5"
              >
                <RotateCcw aria-hidden="true" className="size-4" />
                Reset
              </button>
            </div>
          ) : (
            <div className="action-row pt-1">
              <button
                ref={runEventBtnRef}
                type="button"
                onClick={(e) => void handleStepMachine(e)}
                disabled={isStepping || !selectedEventId || availableEvents.length === 0}
                data-testid="sim-step-button"
                className="btn-primary"
              >
                {isStepping ? 'Running…' : 'Run event'}
              </button>
              <button
                ref={resetBtnRef}
                type="button"
                onClick={(e) => void handleResetMachine(e)}
                disabled={isStepping || (machine.stepCount === 0 && machine.trace.length === 0)}
                data-testid="sim-reset-button"
                className="btn-quiet inline-flex items-center gap-1.5"
              >
                <RotateCcw aria-hidden="true" className="size-4" />
                Reset
              </button>
            </div>
          )}
        </section>
      )}

      {/* Declarative Trace Timeline (hidden when hook_lifecycle config lab renders Hook evaluation trace) */}
      {machine && !hasConfigControls && machine.trace.length > 0 && (
        <section aria-label="Simulation trace timeline" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionHeadingTag className="text-ui font-medium text-ink">
              Trace timeline
            </SectionHeadingTag>
            {presentTraceOutcomes.length > 0 && (
              <div
                role="group"
                data-testid="simulation-trace-legend"
                aria-label="Trace outcome legend"
                className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-note text-ink-muted"
              >
                {presentTraceOutcomes.map((outcomeKey) => {
                  const meta = getOutcomeMeta(outcomeKey);
                  const gloss =
                    outcomeKey === 'over_budget' && archetype === 'agentic_loop'
                      ? MAX_TOKENS_GLOSS
                      : TRACE_OUTCOME_GLOSS[outcomeKey];
                  return (
                    <span key={outcomeKey} className="inline-flex items-center gap-1.5">
                      <span
                        className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-note font-medium leading-none ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                      {gloss && <span className="text-ink-faint">{gloss}</span>}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
          <ol
            data-testid="simulation-trace-timeline"
            className="panel divide-y divide-line"
          >
            {machine.trace.map((entry) => {
              const isHighlighted = highlightStepIndex === entry.stepIndex;
              const outcomeMeta = getOutcomeMeta(entry.outcome);
              const isWarnEnd =
                entry.outcome === 'safety_limit' ||
                (!entry.passed && entry.outcome === 'escalate');
              const isBadEnd =
                !isWarnEnd &&
                (!entry.passed ||
                  entry.outcome === 'violation' ||
                  entry.outcome === 'api_error' ||
                  entry.outcome === 'bad_result');
              const fromLabel = humanizeStateId(entry.fromState);
              const toLabel = humanizeStateId(entry.toState);

              return (
                <li
                  key={`${entry.stepIndex}-${entry.event}`}
                  data-testid={`sim-trace-step-${entry.stepIndex}`}
                  className={`relative flex gap-3 border-l-[3px] px-4 py-4 text-ui first:rounded-t-[inherit] last:rounded-b-[inherit] sm:px-5 ${outcomeMeta.borderClass} ${
                    isHighlighted ? 'bg-raised' : ''
                  }`}
                >
                  <span aria-hidden="true" className="mt-0.5 grid size-5 shrink-0 place-items-center">
                    {isWarnEnd ? (
                      <AlertTriangle className="size-4 text-warn" />
                    ) : isBadEnd ? (
                      <X className="size-5 text-bad" />
                    ) : entry.outcome === 'tool_error' ||
                      entry.outcome === 'check_error' ||
                      entry.outcome === 'over_budget' ? (
                      <AlertTriangle className="size-4 text-warn" />
                    ) : entry.outcome === 'retry' ? (
                      <RotateCcw className="size-4 text-warn" />
                    ) : (
                      <Check className="size-5 text-ok" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-note text-ink-faint tabular-nums">
                        #{entry.stepIndex + 1}
                      </span>
                      <span className="font-medium break-words text-ink">
                        {fromLabel}{' '}
                        <span aria-hidden="true" className="text-ink-faint">
                          →
                        </span>{' '}
                        {toLabel}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-note font-medium @md:ml-auto ${outcomeMeta.badgeClass}`}
                      >
                        {outcomeMeta.label}
                      </span>
                    </div>
                    <p className="mt-1 text-ink-muted wrap-anywhere">
                      <InlineText text={entry.summary} />
                    </p>
                    {isHighlighted && (
                      <p className="mt-1.5 text-note font-medium text-accent">
                        Your tutor is pointing at this step
                      </p>
                    )}
                    <TraceDetailDisclosure
                      defaultOpen={isWarnEnd || isBadEnd}
                      srContext={`Step ${entry.stepIndex + 1}: ${fromLabel} to ${toLabel}`}
                      detail={entry.detail}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* Hook Lifecycle Policy Rules (hook_lifecycle with config controls) */}
      {hasConfigControls && (
        <section ref={hookRulesRef} aria-label="Hook policy rules" className="space-y-3">
          <SectionHeadingTag className="text-body font-medium text-ink">
            Configure hook policy rules
          </SectionHeadingTag>
          <div className="panel divide-y divide-line text-ui">
            <Rule
              label="Verify the customer first"
              badgeText="PreToolUse"
              badgeClass="border-line bg-raised font-mono text-role-hook"
              effect={
                <>
                  Blocks <Code>lookup_order</Code> and <Code>process_refund</Code> until{' '}
                  <Code>get_customer</Code> has run.
                </>
              }
              checked={draft.requireIdentityGate}
              disabled={isStepping}
              onSelect={(checked) => applyDraftUpdate({ requireIdentityGate: checked })}
              className="flex cursor-pointer items-start gap-3 px-5 py-4"
            />
            <Rule
              label="Clean up order data"
              badgeText="PostToolUse"
              badgeClass="border-line bg-raised font-mono text-role-tool"
              effect={
                <>
                  Normalizes raw <Code>created_at: 1766448000</Code> and <Code>status_code: 3</Code>{' '}
                  before Claude reasons.
                </>
              }
              checked={draft.postToolUseNormalize}
              disabled={isStepping}
              onSelect={(checked) => applyDraftUpdate({ postToolUseNormalize: checked })}
              className="flex cursor-pointer items-start gap-3 px-5 py-4"
            />
            <div className="px-5 py-4">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 font-medium">
                <label htmlFor={`${surfaceId}-threshold`}>When a refund is over $</label>
                <RefundLimitField
                  id={`${surfaceId}-threshold`}
                  value={draft.refundThresholdUsd}
                  disabled={isStepping}
                  onCommit={(limit) => applyDraftUpdate({ refundThresholdUsd: limit })}
                />
              </div>
              <fieldset
                disabled={isStepping}
                className="mt-3 grid gap-2 @2xl:grid-cols-3"
              >
                <legend className="sr-only">
                  When a refund is over {usd(draft.refundThresholdUsd)}
                </legend>
                {REFUND_ACTIONS.map(({ value, label, badgeText, badgeClass, effect }) => {
                  const isChecked = draft.preToolUseAction === value;
                  return (
                    <Rule
                      key={value}
                      type="radio"
                      name={`${surfaceId}-action`}
                      label={label}
                      badgeText={runResult ? badgeText : undefined}
                      badgeClass={runResult ? badgeClass : undefined}
                      effect={effect}
                      checked={isChecked}
                      disabled={isStepping}
                      onSelect={() => applyDraftUpdate({ preToolUseAction: value })}
                      className="choice"
                    />
                  );
                })}
              </fieldset>
            </div>
            <div className="px-5 py-4">
              <fieldset disabled={isStepping}>
                <legend className="font-medium">Send with the handoff</legend>
                <div className="mt-2.5 flex flex-wrap gap-x-7 gap-y-3">
                  {HANDOFF_FIELDS.map(([key, label]) => (
                    <label
                      key={key}
                      className={`flex items-center gap-2.5 ${
                        isStepping ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={draft.handoffFields[key]}
                        disabled={isStepping}
                        onChange={(e) =>
                          applyDraftUpdate({
                            handoffFields: {
                              [key]: e.target.checked,
                            },
                          })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
          </div>

          <div className="action-row pt-1">
            <button
              ref={runConfigBtnRef}
              type="button"
              onClick={(e) => void handleRunHookConfig(e)}
              disabled={isStepping}
              data-testid="sim-run-config-button"
              className="btn-primary"
            >
              {isStepping ? 'Checking…' : 'Check rules'}
            </button>
            <button
              ref={resetBtnRef}
              type="button"
              onClick={(e) => void handleResetMachine(e)}
              disabled={isStepping}
              data-testid="sim-reset-button"
              className="btn-quiet inline-flex items-center gap-1.5"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              Reset
            </button>
          </div>

          {/* Persistent polite live region mounted before first verdict renders */}
          <div
            role="status"
            aria-live="polite"
            className={
              runResult
                ? `panel flex flex-wrap items-start gap-3 px-4 py-3 text-ui ${
                    isHookConfigChanged
                      ? ''
                      : runResult.passed
                        ? 'border-l-[3px] border-l-ok'
                        : 'border-l-[3px] border-l-bad'
                  }`
                : 'sr-only'
            }
          >
            {runResult && (
              <>
                {isHookConfigChanged ? (
                  <CircleDot aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ink-muted" />
                ) : runResult.passed ? (
                  <CheckCircle2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ok" />
                ) : (
                  <XCircle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-bad" />
                )}
                <p
                  data-testid="simulation-verdict"
                  className={`min-w-0 flex-1 font-medium break-words ${
                    isHookConfigChanged
                      ? 'text-ink-muted'
                      : runResult.passed
                        ? 'text-ok'
                        : 'text-bad'
                  }`}
                >
                  {isHookConfigChanged ? 'Check again' : <InlineText text={runResult.policyVerdict} />}
                </p>
                {!isHookConfigChanged && (
                  <span
                    data-testid="simulation-score-badge"
                    className={`inline-flex shrink-0 items-center rounded-full border border-line bg-raised px-2.5 py-0.5 text-note font-semibold tabular-nums ${
                      runResult.passed ? 'text-ok' : 'text-bad'
                    }`}
                  >
                    {runResult.score}/{runResult.maxScore} checks passed
                  </span>
                )}
              </>
            )}
          </div>

          {runResult && (
            <ol
              className="panel divide-y divide-line"
              aria-label="Hook evaluation trace"
            >
              {runResult.steps.map((step) => (
                <TraceStep
                  key={`${runResult.runCount}-${step.stepIndex}`}
                  step={step}
                  isPointedAt={highlightStepIndex === step.stepIndex}
                />
              ))}
            </ol>
          )}
        </section>
      )}

      {rpcError && (
        <WidgetError signedOut={rpcError.kind === 'signed_out'} testId="sim-rpc-error">
          {rpcError.message}
        </WidgetError>
      )}

      {/* Learner Notes Draft */}
      <div className="min-w-0">
        <label htmlFor={`${surfaceId}-notes`} className="text-ui font-medium text-ink">
          Notes
        </label>
        <textarea
          id={`${surfaceId}-notes`}
          data-testid="learner-notes"
          rows={3}
          maxLength={2000}
          value={draft.learnerNotes}
          onChange={(e) => applyDraftUpdate({ learnerNotes: e.target.value })}
          placeholder="Record your observations, invariants, or questions…"
          className="field mt-2 block min-h-20 w-full resize-y"
        />
        <button
          ref={reviewTutorBtnRef}
          type="button"
          onClick={(e) => handleReviewCheckpoint(e)}
          aria-disabled={callbacks.isTutorStreaming || undefined}
          data-testid="sim-review-with-tutor"
          className={`btn-quiet mt-2 ${ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS}`}
        >
          Review with tutor
        </button>
      </div>

      <Sources indices={simState?.citations} />
    </div>
  );
}
