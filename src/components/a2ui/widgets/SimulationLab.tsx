'use client';

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { Check, RotateCcw, X } from 'lucide-react';
import type {
  SimulationArchetype,
  SimulationConfigDraft,
  SimulationMachineState,
  SimulationRunResult,
  SimulationTraceStep,
} from '@/lib/contracts';
import {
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
  return <code className="font-mono wrap-anywhere">{children}</code>;
}

const REFUND_ACTIONS: {
  value: SimulationConfigDraft['preToolUseAction'];
  label: string;
  effect: ReactNode;
}[] = [
  {
    value: 'deny_and_escalate',
    label: 'Deny and escalate',
    effect: (
      <>
        A <Code>PreToolUse</Code> hook blocks it and a person decides.
      </>
    ),
  },
  {
    value: 'allow_warn',
    label: 'Allow with warning',
    effect: 'It goes through and a warning is logged.',
  },
  {
    value: 'prompt_only',
    label: 'Prompt only',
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
  effect,
  checked,
  onSelect,
  className,
}: {
  type?: 'checkbox' | 'radio';
  name?: string;
  label: string;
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
      <span className="min-w-0">
        <span id={`${id}-label`} className="font-medium">
          {label}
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

function TraceStep({ step, isPointedAt }: { step: SimulationTraceStep; isPointedAt: boolean }) {
  const isRequest = step.phase === 'customer_request';
  const title = STEP_TITLES[step.phase] ?? step.phase;
  let outcome: string | null = null;
  if (!step.passed) {
    outcome = step.phase === 'escalation_handoff' ? 'Incomplete' : 'Not enforced';
  } else if (step.hookEvent !== 'none') {
    outcome = `${step.hookEvent}: ${step.decision}`;
  }

  return (
    <li className="relative flex gap-3 px-5 py-4 text-ui">
      {isPointedAt && (
        <span aria-hidden="true" className="absolute inset-y-3 left-0 w-0.5 rounded-full bg-accent" />
      )}
      <span aria-hidden="true" className="mt-px grid size-5 shrink-0 place-items-center">
        {isRequest ? (
          <span className="size-2 rounded-full bg-ink-faint" />
        ) : step.passed ? (
          <Check className="size-5 text-ok" />
        ) : (
          <X className="size-5 text-bad" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2.5">
          <span className="font-medium">
            {!isRequest && <span className="sr-only">{step.passed ? 'Passed: ' : 'Failed: '}</span>}
            {title}
          </span>
          <span className="text-ink-muted">
            <Code>{step.toolName}</Code>
          </span>
          {outcome && <span className="text-note text-ink-faint @md:ml-auto">{outcome}</span>}
        </p>
        <p className="mt-0.5 text-ink-muted wrap-anywhere">{step.payloadSummary}</p>
        {isPointedAt && (
          <p className="mt-1.5 text-note text-accent">Your tutor is pointing at this step.</p>
        )}
        {!isRequest && (
          <details className="mt-1.5">
            <summary className="w-fit text-ink-faint hover:text-ink">
              Why<span className="sr-only">: {title}</span>
            </summary>
            <p className="mt-1 max-w-[70ch] text-ink-muted wrap-anywhere">{step.detail}</p>
          </details>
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

  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [isStepping, setIsStepping] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const traceRef = useRef<HTMLOListElement>(null);

  const availableEvents = machine?.availableEvents ?? [];
  useEffect(() => {
    if (availableEvents.length === 0) {
      setSelectedEventId('');
      return;
    }
    if (!availableEvents.some((ev) => ev.id === selectedEventId)) {
      const defaultEv = availableEvents.find((ev) => ev.kind === 'normal') ?? availableEvents[0];
      setSelectedEventId(defaultEv.id);
    }
  }, [availableEvents, selectedEventId]);

  const runResult = (simState?.lastRun ??
    simState?.lastResult ??
    simState?.result) as SimulationRunResult | undefined;

  const highlightStepIndex =
    typeof simState?.highlightStepIndex === 'number' ? simState.highlightStepIndex : null;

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
      const chosen = availableEvents.find((e) => e.id === selectedEventId);
      const action = chosen?.kind === 'fault' ? 'inject' : 'step';
      if (callbacks.onStepSimulation) {
        await callbacks.onStepSimulation(surfaceId, {
          action,
          ...(selectedEventId ? { event: selectedEventId } : {}),
        });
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

  const variableEntries = machine?.variables ? Object.entries(machine.variables) : [];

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
            <h3 className="text-lead leading-snug font-medium break-words text-ink">{title}</h3>
          )}
          {scenarioSummary && (
            <p className="max-w-[65ch] text-ui text-ink-muted wrap-anywhere">{scenarioSummary}</p>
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
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className="text-note text-ink-faint">Current state</p>
              <p
                data-testid="simulation-current-state"
                data-state-id={machine.currentState}
                className="text-body font-medium text-ink"
              >
                {machine.currentStateLabel}
              </p>
            </div>
            <p className="text-note text-ink-faint tabular-nums" data-testid="simulation-step-count">
              Steps: {machine.stepCount}
            </p>
          </div>

          <p
            role="status"
            data-testid="simulation-verdict"
            className={`text-ui ${
              machine.isTerminal ? (machine.passed ? 'text-ok' : 'text-warn') : 'text-ink-muted'
            }`}
          >
            {machine.verdict}
          </p>

          {variableEntries.length > 0 && (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 border-t border-line pt-3 @md:grid-cols-3">
              {variableEntries.map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="truncate font-mono text-note text-ink-faint">{k}</dt>
                  <dd className="truncate font-mono text-ui text-ink">
                    {v === null || v === undefined ? '—' : String(v)}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {availableEvents.length > 0 && (
            <fieldset className="min-w-0 space-y-2 border-t border-line pt-4">
              <legend className="text-ui font-medium text-ink">What happens next?</legend>
              <div className="grid gap-2">
                {availableEvents.map((ev) => (
                  <label
                    key={ev.id}
                    className="choice min-w-0"
                    data-testid={`sim-event-${ev.id}`}
                  >
                    <input
                      type="radio"
                      name={eventGroupName}
                      value={ev.id}
                      checked={selectedEventId === ev.id}
                      onChange={() => setSelectedEventId(ev.id)}
                    />
                    <span className="min-w-0 flex-1 text-ui">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium break-words text-ink">{ev.label}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-note ${
                            ev.kind === 'fault'
                              ? 'bg-raised text-bad'
                              : ev.kind === 'branch'
                                ? 'bg-raised text-warn'
                                : 'bg-raised text-ok'
                          }`}
                        >
                          {ev.kind === 'fault' ? 'Fault' : ev.kind === 'branch' ? 'Branch' : 'Next step'}
                        </span>
                      </span>
                      <span className="mt-0.5 block text-note text-ink-muted wrap-anywhere">
                        {ev.description}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="action-row pt-1">
            <button
              type="button"
              onClick={() => void handleStepMachine()}
              disabled={isStepping || machine.isTerminal || availableEvents.length === 0}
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
        </section>
      )}

      {/* Declarative Trace Timeline (hidden when hook_lifecycle config lab renders Hook evaluation trace) */}
      {machine && !hasConfigControls && machine.trace.length > 0 && (
        <section aria-label="Simulation trace timeline" className="space-y-2">
          <h4 className="text-ui font-medium text-ink">Trace timeline</h4>
          <ol
            ref={traceRef}
            data-testid="simulation-trace-timeline"
            className="panel divide-y divide-line"
          >
            {machine.trace.map((entry) => {
              const isHighlighted = highlightStepIndex === entry.stepIndex;
              return (
                <li
                  key={`${entry.stepIndex}-${entry.event}`}
                  data-testid={`sim-trace-step-${entry.stepIndex}`}
                  className="relative flex gap-3 px-5 py-4 text-ui"
                >
                  {isHighlighted && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-3 left-0 w-0.5 rounded-full bg-accent"
                    />
                  )}
                  <span aria-hidden="true" className="mt-px grid size-5 shrink-0 place-items-center">
                    {entry.passed ? (
                      <Check className="size-5 text-ok" />
                    ) : (
                      <X className="size-5 text-bad" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-note text-ink-faint tabular-nums">
                        #{entry.stepIndex + 1}
                      </span>
                      <span className="font-medium text-ink">
                        <Code>{entry.fromState}</Code> → <Code>{entry.toState}</Code>
                      </span>
                      <span className="text-note text-accent">{entry.outcome}</span>
                    </p>
                    <p className="mt-1 text-ink-muted wrap-anywhere">
                      <InlineText text={entry.summary} />
                    </p>
                    <details className="mt-1">
                      <summary className="w-fit text-note text-ink-faint hover:text-ink">
                        Details
                      </summary>
                      <p className="mt-1 text-note text-ink-muted wrap-anywhere">{entry.detail}</p>
                    </details>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* Exercise 1 Hook Lifecycle Policy Rules (hook_lifecycle archetype with config) */}
      {hasConfigControls && (
        <section aria-label="Hook policy rules" className="space-y-3">
          <h4 className="text-body font-medium text-ink">Configure hook policy rules</h4>
          <div className="panel divide-y divide-line text-ui">
            <Rule
              label="Verify the customer first"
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
              label="Clean up order data (PostToolUse)"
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
                {REFUND_ACTIONS.map(({ value, label, effect }) => (
                  <Rule
                    key={value}
                    type="radio"
                    name={`${surfaceId}-action`}
                    label={label}
                    effect={effect}
                    checked={draft.preToolUseAction === value}
                    onSelect={() => applyDraftUpdate({ preToolUseAction: value })}
                    className="choice"
                  />
                ))}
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
            <p
              role="status"
              data-testid="simulation-verdict"
              className={`text-ui ${runResult.passed ? 'text-ok' : 'text-warn'}`}
            >
              {runResult.policyVerdict}
            </p>
          )}

          {runResult && (
            <ol className="panel divide-y divide-line" aria-label="Hook evaluation trace">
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
