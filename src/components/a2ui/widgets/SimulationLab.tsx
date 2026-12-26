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
  Sparkles,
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
import {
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
  antipattern_violation: 'Policy violation',
  completed: 'Completed',
  request_received: 'Request received',
  identity_verified: 'Identity verified',
  order_normalized: 'Order normalized',
  order_unnormalized: 'Order unnormalized',
  refund_denied: 'Refund blocked',
  policy_violation: 'Policy violation',
  escalated_safely: 'Escalated safely',
  router_ready: 'Router ready',
  routed_auto: 'Routed (auto)',
  routed_any: 'Routed (any)',
  routed_forced: 'Routed (forced tool)',
  router_violation: 'Routing violation',
  healthy_window: 'Healthy window',
  threshold_exceeded: 'Ceiling exceeded',
  compacted_cleanly: 'Compacted cleanly',
  cache_busted: 'Prefix cache missed',
  facts_lost: 'Facts lost',
  history_overwritten: 'History overwritten',
  schema_ready: 'Schema ready',
  validating: 'Validating',
  retrying_once: 'Retrying once',
  semantic_violation: 'Total mismatch',
  semantic_retrying_once: 'Repairing total (retry 1)',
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
    containerClass: 'border-line bg-canvas/70',
    pillClass: 'border-line bg-raised text-ink-muted',
    verdictClass: 'text-ink-muted',
    Icon: CircleDot,
  },
  running: {
    label: 'In progress',
    containerClass: 'border-role-user/35 bg-role-user/[0.07]',
    pillClass: 'border-role-user/35 bg-role-user/15 text-role-user',
    verdictClass: 'text-ink',
    Icon: Play,
  },
  passed: {
    label: 'Completed safely',
    containerClass: 'border-ok/40 bg-ok/[0.08]',
    pillClass: 'border-ok/40 bg-ok/15 text-ok',
    verdictClass: 'text-ok',
    Icon: CheckCircle2,
  },
  violation: {
    label: 'Policy violation',
    containerClass: 'border-bad/45 bg-bad/[0.09]',
    pillClass: 'border-bad/45 bg-bad/15 text-bad',
    verdictClass: 'text-bad',
    Icon: ShieldAlert,
  },
} as const;

type ShownEventKind = Exclude<SimulationMachineEventOption['kind'], 'fault'>;

const EVENT_KIND_STYLES: Record<
  ShownEventKind,
  {
    label: string;
    railClass: string;
    surfaceClass: string;
    selectedClass: string;
    iconClass: string;
    Icon: typeof Play;
  }
> = {
  normal: {
    label: 'Step',
    railClass: 'before:bg-role-tool',
    surfaceClass: 'hover:bg-raised/60',
    selectedClass:
      'border-accent/70 bg-raised',
    iconClass: 'text-role-tool',
    Icon: Play,
  },
  branch: {
    label: 'Branch',
    railClass: 'before:bg-role-agent',
    surfaceClass: 'hover:bg-raised/60',
    selectedClass:
      'border-accent/70 bg-raised',
    iconClass: 'text-role-agent',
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
  /anti.?pattern|violation|error|loop.?exceeded|failed|stale|overflow|truncated|contradiction/i;
const POSITIVE_BOOLEAN_KEYS =
  /complete|passed|safe|valid|verified|resolved|succeeded|normalized|preserved|intact|cache.?hit|refund.?blocked|fallback.?emitted|handed.?off/i;

function getBooleanBadgeClass(key: string, value: boolean): string {
  if (NEGATIVE_BOOLEAN_KEYS.test(key)) {
    return value
      ? 'border-bad/35 bg-bad/15 text-bad'
      : 'border-line bg-raised text-ink-muted';
  }
  if (POSITIVE_BOOLEAN_KEYS.test(key)) {
    return value
      ? 'border-ok/35 bg-ok/15 text-ok'
      : 'border-line bg-raised text-ink-muted';
  }
  return value
    ? 'border-line bg-raised text-ink'
    : 'border-line bg-raised/60 text-ink-muted';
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
  retry: 'recovered & retried',
  tool_error: 'tool failed; model can recover',
  over_budget: 'prompt above input limit',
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
  if (trace.some((entry) => entry.event === 'inject_semantic_mismatch')) return variables;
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
  railClass: string;
  effect: ReactNode;
}[] = [
  {
    value: 'deny_and_escalate',
    label: 'Deny and escalate',
    badgeText: 'Enforced',
    badgeClass: 'border-line text-ink-muted',
    railClass: 'before:bg-line',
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
    badgeClass: 'border-line text-ink-muted',
    railClass: 'before:bg-line',
    effect: 'It goes through and a warning is logged.',
  },
  {
    value: 'prompt_only',
    label: 'Prompt only',
    badgeText: 'Prompt only',
    badgeClass: 'border-line text-ink-muted',
    railClass: 'before:bg-line',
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
  onSelect: (checked: boolean) => void;
  className: string;
}) {
  const id = useId();
  return (
    <label className={className}>
      <input
        type={type}
        name={name}
        checked={checked}
        onChange={(e) => onSelect(e.target.checked)}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-effect`}
        className="mt-0.5"
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span id={`${id}-label`} className="font-medium text-ink">
            {label}
          </span>
          {badgeText && badgeClass && (
            <span
              className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-note font-medium ${badgeClass}`}
            >
              {badgeText}
            </span>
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
  onCommit,
}: {
  id: string;
  value: number;
  onCommit: (limit: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={typed ?? String(value)}
      onChange={(e) => {
        const next = e.target.value.replace(/[^\d.]/g, '');
        setTyped(next);
        const amount = Number(next);
        if (next !== '' && Number.isFinite(amount)) {
          onCommit(Math.round(Math.max(0, Math.min(5000, amount))));
        }
      }}
      onBlur={() => setTyped(null)}
      className="field w-24 tabular-nums"
    />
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
      <summary className="w-fit text-note text-ink-faint hover:text-ink">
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

  const rowBorderClass = isRequest ? 'border-l-role-user' : outcomeMeta.borderClass;
  const badgeClass = isRequest
    ? 'border-role-user/35 bg-role-user/15 text-role-user'
    : outcomeMeta.badgeClass;
  const badgeLabel = isRequest ? 'Received' : outcomeMeta.label;
  const rowTintClass = isPointedAt
    ? 'bg-accent/[0.06]'
    : isViolation
      ? 'bg-bad/[0.04]'
      : '';

  return (
    <li
      className={`relative flex gap-3 border-l-[3px] px-4 py-4 text-ui sm:px-5 ${rowBorderClass} ${rowTintClass}`}
    >
      <span aria-hidden="true" className="mt-0.5 grid size-5 shrink-0 place-items-center">
        {isRequest ? (
          <span className="size-2.5 rounded-full bg-role-user" />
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
              <span className="inline-flex items-center rounded-full border border-role-hook/40 bg-role-hook/15 px-2 py-0.5 font-mono text-note font-medium text-role-hook">
                PreToolUse
              </span>
            )}
            {step.hookEvent === 'PostToolUse' && (
              <span className="inline-flex items-center rounded-full border border-role-tool/40 bg-role-tool/15 px-2 py-0.5 font-mono text-note font-medium text-role-tool">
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
          <p className="mt-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/12 px-2.5 py-0.5 text-note font-medium text-accent">
              <Sparkles aria-hidden="true" className="size-3 shrink-0" />
              Your tutor is pointing at this step
            </span>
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

export function SimulationLabView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const hideHeader = Boolean(callbacks.hideHeader);
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'stage_simulation_lab';
  const statePath = resolveStatePath(props.statePath, '/simulation');

  const simState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId];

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

  const machine = isRecord(simState?.machine)
    ? (simState.machine as unknown as SimulationMachineState)
    : null;
  const hasConfigControls = archetype === 'hook_lifecycle' && isRecord(simState?.config);
  const draft = useMemo(() => extractSimulationDraft(simState, overlay), [simState, overlay]);

  const [pickedEventId, setPickedEventId] = useState<string>('');
  const [isStepping, setIsStepping] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const traceRef = useRef<HTMLOListElement>(null);

  const machineEvents = machine?.availableEvents;
  const availableEvents = useMemo(
    () => orderSimulationChoices(machineEvents ?? []),
    [machineEvents]
  );
  // The first listed choice starts selected, whatever its type.
  const selectedEventId = availableEvents.some((ev) => ev.id === pickedEventId)
    ? pickedEventId
    : (availableEvents[0]?.id ?? '');

  const runResult = (simState?.lastRun ??
    simState?.lastResult ??
    simState?.result) as SimulationRunResult | undefined;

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

  const handleStepMachine = async () => {
    if (isStepping || !machine || machine.isTerminal) return;
    setRpcError(null);
    setIsStepping(true);
    try {
      if (callbacks.onStepSimulation) {
        await callbacks.onStepSimulation(surfaceId, {
          action: 'step',
          ...(selectedEventId ? { event: selectedEventId } : {}),
        });
        setPickedEventId('');
      }
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Simulation step failed');
    } finally {
      setIsStepping(false);
    }
  };

  const handleResetMachine = async () => {
    if (isStepping) return;
    setRpcError(null);
    setIsStepping(true);
    try {
      if (callbacks.onStepSimulation) {
        await callbacks.onStepSimulation(surfaceId, { action: 'reset' });
      }
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Simulation reset failed');
    } finally {
      setIsStepping(false);
    }
  };

  const handleRunHookConfig = async () => {
    if (isStepping) return;
    setRpcError(null);
    setIsStepping(true);
    try {
      if (callbacks.onStepSimulation) {
        await callbacks.onStepSimulation(surfaceId, {
          action: 'run_config',
          config: draft,
        });
      } else {
        await callbacks.onRunSimulation(surfaceId, draft);
      }
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Simulation RPC failed');
    } finally {
      setIsStepping(false);
    }
  };

  const handleReviewCheckpoint = () => {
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
    const seenLabels = new Set<string>();
    const ordered: string[] = [];
    for (const entry of entries) {
      const k = entry.outcome.trim().toLowerCase();
      const label = getOutcomeMeta(k).label;
      if (!seenLabels.has(label)) {
        seenLabels.add(label);
        ordered.push(k);
      }
    }
    return ordered;
  }, [machine?.trace]);

  const latestMachineEntry = machine?.trace?.[machine.trace.length - 1];
  const isMachineViolation = Boolean(
    machine &&
      ((machine.isTerminal && !machine.passed) ||
        latestMachineEntry?.outcome === 'violation' ||
        /violation|antipattern/i.test(machine.currentState))
  );
  const machinePhaseKey: keyof typeof MACHINE_PHASE_STYLES = !machine
    ? 'ready'
    : isMachineViolation
      ? 'violation'
      : machine.isTerminal && machine.passed
        ? 'passed'
        : machine.stepCount === 0
          ? 'ready'
          : 'running';
  const machinePhaseStyle = MACHINE_PHASE_STYLES[machinePhaseKey];
  const MachinePhaseIcon = machinePhaseStyle.Icon;

  return (
    <div
      className="@container flex min-w-0 flex-col gap-6"
      data-testid="simulation-lab-widget"
      {...(hideHeader ? { role: 'region', 'aria-label': 'Simulation' } : {})}
    >
      {/* Header */}
      {(!hideHeader || scenarioSummary) && (
        <div className="min-w-0 space-y-2">
          {!hideHeader && (
            <h3 className="text-lead leading-snug font-medium break-words text-ink">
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
          aria-label="Simulation controls"
          data-testid="simulation-machine-panel"
          className="panel min-w-0 space-y-4 p-4 sm:p-5"
        >
          {/* Semantic State Header & Verdict Banner */}
          <div className={`rounded-lg border p-3.5 ${machinePhaseStyle.containerClass}`}>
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
              className={`mt-2.5 border-t border-line/50 pt-2.5 text-ui font-medium break-words ${machinePhaseStyle.verdictClass}`}
            >
              <InlineText text={machine.verdict} />
            </p>
          </div>

          {/* Smart State Variables Grid */}
          {displayVariables.length > 0 && (
            <dl className="grid grid-cols-1 gap-2 @sm:grid-cols-2 @md:grid-cols-3">
              {displayVariables.map((item) => {
                if (item.kind === 'meter') {
                  const pct = Math.round((item.value / item.cap) * 100);
                  const fillWidth = Math.min(100, Math.max(0, pct));
                  const barTone =
                    pct >= 100
                      ? {
                          fillClass: 'bg-bad',
                          pillClass: 'border-bad/35 bg-bad/15 text-bad',
                        }
                      : pct >= 75
                        ? {
                            fillClass: 'bg-warn',
                            pillClass: 'border-warn/35 bg-warn/15 text-warn',
                          }
                        : {
                            fillClass: 'bg-role-tool',
                            pillClass: 'border-line bg-raised text-ink-muted',
                          };

                  return (
                    <div
                      key={item.key}
                      className="min-w-0 rounded-lg border border-line/80 bg-canvas/70 px-3 py-2 @sm:col-span-2"
                    >
                      <dt className="text-note text-ink-faint">{item.label}</dt>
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
                          aria-valuenow={item.value}
                          aria-valuemin={0}
                          aria-valuemax={item.cap}
                          className="h-1.5 w-full overflow-hidden rounded-full bg-raised"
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
                    className="min-w-0 rounded-lg border border-line/80 bg-canvas/70 px-3 py-2"
                  >
                    <dt className="truncate text-note text-ink-faint">{item.label}</dt>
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
                        <span
                          title={strVal}
                          className="block truncate font-mono text-code-ink"
                        >
                          {strVal}
                        </span>
                      ) : (
                        <span
                          title={strVal}
                          className="block text-note leading-snug break-words text-ink"
                        >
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
              className="grid grid-cols-1 gap-2.5 border-t border-line/70 pt-3 @md:grid-cols-2"
            >
              <div
                data-testid="simulation-summary-before"
                className="min-w-0 rounded-lg border border-line/80 bg-canvas/70 px-3 py-2.5"
              >
                <p className="text-note font-medium text-ink-faint">Before compaction</p>
                <p className="mt-1 text-ui leading-snug text-ink wrap-anywhere">
                  <InlineText text={summaryBefore ?? '—'} />
                </p>
              </div>
              <div
                data-testid="simulation-summary-after"
                className={`min-w-0 rounded-lg border px-3 py-2.5 ${
                  summaryAfter === null
                    ? 'border-line/80 bg-canvas/50'
                    : exactNumbersLost
                      ? 'border-bad/45 bg-bad/[0.06]'
                      : 'border-ok/35 bg-ok/[0.05]'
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

          {/* Semantic Event Cards */}
          {availableEvents.length > 0 && (
            <fieldset className="min-w-0 space-y-2.5 border-t border-line pt-4">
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
                      className={`choice relative min-w-0 overflow-hidden transition-colors before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:content-[''] ${kindStyle.railClass} ${
                        isSelected ? kindStyle.selectedClass : kindStyle.surfaceClass
                      }`}
                      data-testid={`sim-event-${ev.id}`}
                      data-event-kind={eventKind}
                    >
                      <input
                        type="radio"
                        name={eventGroupName}
                        value={ev.id}
                        checked={isSelected}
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
                            className={`inline-flex shrink-0 items-center gap-1 text-note font-medium ${kindStyle.iconClass}`}
                          >
                            <KindIcon
                              aria-hidden="true"
                              className={`size-3 shrink-0 ${kindStyle.iconClass}`}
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
                type="button"
                onClick={() => void handleResetMachine()}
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
                type="button"
                onClick={() => void handleStepMachine()}
                disabled={isStepping || availableEvents.length === 0}
                data-testid="sim-step-button"
                className="btn-primary"
              >
                {isStepping ? 'Running…' : 'Run event'}
              </button>
              <button
                type="button"
                onClick={() => void handleResetMachine()}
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
            <h4 className="text-ui font-medium text-ink">Trace timeline</h4>
            {presentTraceOutcomes.length > 0 && (
              <div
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
            ref={traceRef}
            data-testid="simulation-trace-timeline"
            className="panel divide-y divide-line overflow-hidden"
          >
            {machine.trace.map((entry) => {
              const isHighlighted = highlightStepIndex === entry.stepIndex;
              const outcomeMeta = getOutcomeMeta(entry.outcome);
              const isViolationEntry = !entry.passed || entry.outcome === 'violation';
              const fromLabel = humanizeStateId(entry.fromState);
              const toLabel = humanizeStateId(entry.toState);

              return (
                <li
                  key={`${entry.stepIndex}-${entry.event}`}
                  data-testid={`sim-trace-step-${entry.stepIndex}`}
                  className={`relative flex gap-3 border-l-[3px] px-4 py-4 text-ui sm:px-5 ${outcomeMeta.borderClass} ${
                    isHighlighted
                      ? 'bg-accent/[0.06]'
                      : isViolationEntry
                        ? 'bg-bad/[0.04]'
                        : ''
                  }`}
                >
                  <span aria-hidden="true" className="mt-0.5 grid size-5 shrink-0 place-items-center">
                    {!entry.passed ? (
                      <X className="size-5 text-bad" />
                    ) : entry.outcome === 'tool_error' || entry.outcome === 'over_budget' ? (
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
                      <p className="mt-2">
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/12 px-2.5 py-0.5 text-note font-medium text-accent">
                          <Sparkles aria-hidden="true" className="size-3 shrink-0" />
                          Your tutor is pointing at this step
                        </span>
                      </p>
                    )}
                    <TraceDetailDisclosure
                      defaultOpen={isViolationEntry}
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
        <section aria-label="Hook policy rules" className="space-y-3">
          <h4 className="text-body font-medium text-ink">Configure hook policy rules</h4>
          <div className="panel divide-y divide-line text-ui">
            <Rule
              label="Verify the customer first"
              badgeText="PreToolUse"
              badgeClass="border-role-hook/40 bg-role-hook/15 font-mono text-role-hook"
              effect={
                <>
                  Blocks <Code>lookup_order</Code> and <Code>process_refund</Code> until{' '}
                  <Code>get_customer</Code> has run.
                </>
              }
              checked={draft.requireIdentityGate}
              onSelect={(checked) => applyDraftUpdate({ requireIdentityGate: checked })}
              className="flex cursor-pointer items-start gap-3 px-5 py-4"
            />
            <Rule
              label="Clean up order data"
              badgeText="PostToolUse"
              badgeClass="border-role-tool/40 bg-role-tool/15 font-mono text-role-tool"
              effect={
                <>
                  Normalizes raw <Code>created_at: 1766448000</Code> and <Code>status_code: 3</Code>{' '}
                  before Claude reasons.
                </>
              }
              checked={draft.postToolUseNormalize}
              onSelect={(checked) => applyDraftUpdate({ postToolUseNormalize: checked })}
              className="flex cursor-pointer items-start gap-3 px-5 py-4"
            />
            <div className="px-5 py-4">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 font-medium">
                <label htmlFor={`${surfaceId}-threshold`}>When a refund is over $</label>
                <RefundLimitField
                  id={`${surfaceId}-threshold`}
                  value={draft.refundThresholdUsd}
                  onCommit={(limit) => applyDraftUpdate({ refundThresholdUsd: limit })}
                />
              </div>
              <div
                role="radiogroup"
                aria-label={`When a refund is over ${usd(draft.refundThresholdUsd)}`}
                className="mt-3 grid gap-2 @2xl:grid-cols-3"
              >
                {REFUND_ACTIONS.map(
                  ({ value, label, badgeText, badgeClass, railClass, effect }) => {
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
                        onSelect={() => applyDraftUpdate({ preToolUseAction: value })}
                        className={`choice relative overflow-hidden before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:content-[''] ${railClass} ${
                          isChecked
                            ? 'border-accent/70'
                            : ''
                        }`}
                      />
                    );
                  }
                )}
              </div>
            </div>
            <div className="px-5 py-4">
              <fieldset>
                <legend className="font-medium">Send with the handoff</legend>
                <div className="mt-2.5 flex flex-wrap gap-x-7 gap-y-3">
                  {HANDOFF_FIELDS.map(([key, label]) => (
                    <label key={key} className="flex cursor-pointer items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={draft.handoffFields[key]}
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
              type="button"
              onClick={() => void handleRunHookConfig()}
              disabled={isStepping}
              data-testid="sim-run-config-button"
              className="btn-primary"
            >
              {isStepping ? 'Checking…' : 'Check rules'}
            </button>
            <button
              type="button"
              onClick={() => void handleResetMachine()}
              disabled={isStepping}
              data-testid="sim-reset-button"
              className="btn-quiet inline-flex items-center gap-1.5"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              Reset
            </button>
          </div>

          {runResult && (
            <div
              className={`flex flex-wrap items-start gap-3 rounded-lg border px-4 py-3 text-ui ${
                runResult.passed
                  ? 'border-ok/40 bg-ok/[0.08]'
                  : 'border-bad/45 bg-bad/[0.09]'
              }`}
            >
              {runResult.passed ? (
                <CheckCircle2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ok" />
              ) : (
                <XCircle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-bad" />
              )}
              <p
                role="status"
                data-testid="simulation-verdict"
                className={`min-w-0 flex-1 font-medium break-words ${
                  runResult.passed ? 'text-ok' : 'text-bad'
                }`}
              >
                <InlineText text={runResult.policyVerdict} />
              </p>
              <span
                data-testid="simulation-score-badge"
                className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-note font-semibold tabular-nums ${
                  runResult.passed
                    ? 'border-ok/40 bg-ok/15 text-ok'
                    : 'border-bad/45 bg-bad/15 text-bad'
                }`}
              >
                {runResult.score}/{runResult.maxScore} checks passed
              </span>
            </div>
          )}

          {runResult && (
            <ol
              className="panel divide-y divide-line overflow-hidden"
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
        <WidgetError detail={rpcError}>
          The simulation step did not finish. Your rules and notes are still saved.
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
          type="button"
          onClick={handleReviewCheckpoint}
          disabled={callbacks.isTutorStreaming}
          data-testid="sim-review-with-tutor"
          className="btn-quiet mt-2"
        >
          Review with tutor
        </button>
      </div>

      <Sources indices={simState?.citations} />
    </div>
  );
}
