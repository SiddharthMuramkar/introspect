'use client';

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { Check, X } from 'lucide-react';
import type {
  SimulationConfigDraft,
  SimulationRunResult,
  SimulationTraceStep,
} from '@/lib/contracts';
import {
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
  overlay?: Record<string, unknown>,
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

  const rawHandoff = isRecord(merged.handoffFields) ? merged.handoffFields : {};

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
    learnerNotes:
      typeof merged.learnerNotes === 'string'
        ? merged.learnerNotes
        : DEFAULT_SIMULATION_DRAFT.learnerNotes,
  };
}

/** Notes are not a rule, so editing them does not make a result out of date. */
function sameRules(a: SimulationConfigDraft, b: SimulationConfigDraft): boolean {
  return (
    JSON.stringify({ ...a, learnerNotes: '' }) === JSON.stringify({ ...b, learnerNotes: '' })
  );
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

/** Named after what is being checked, so a tick never reads as "the refund went through". */
const STEP_TITLES: Record<SimulationTraceStep['phase'], string> = {
  customer_request: 'Refund request',
  identity_check: 'Customer check',
  post_tool_use: 'Order data',
  pre_tool_use: 'Refund over the limit',
  escalation_handoff: 'Handoff to a person',
};

function describeOutcome(run: SimulationRunResult, refund: string): string {
  if (run.passed) {
    return `The ${refund} refund was blocked and handed to a person with everything they need.`;
  }
  const refundStep = run.steps.find((step) => step.phase === 'pre_tool_use');
  if (!refundStep) return '';
  return refundStep.passed
    ? `The ${refund} refund was blocked.`
    : `Nothing stopped the ${refund} refund.`;
}

/** A checkbox or radio with a line on what it does. The whole row is the target. */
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

/** Holds what is being typed apart from the saved limit, so the field can be empty for a moment. */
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
  // The request only sets the scene. Nothing is checked, so it has no pass or fail and no "why".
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
        <span
          aria-hidden="true"
          className="absolute inset-y-3 left-0 w-0.5 rounded-full bg-accent"
        />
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
          {outcome && (
            <span className="text-note text-ink-faint @md:ml-auto">{outcome}</span>
          )}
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
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'simulation_surface';
  const statePath = resolveStatePath(props.statePath, '/simulation');

  const simState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId];
  const draft = useMemo(() => extractSimulationDraft(simState, overlay), [simState, overlay]);

  const [isRunningRpc, setIsRunningRpc] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);
  // The rules behind the result on screen.
  const [rulesUsed, setRulesUsed] = useState(draft);
  // Without a run, the notes field shows only for notes that already existed.
  const [hadNotes] = useState(draft.learnerNotes !== '');
  const traceRef = useRef<HTMLOListElement>(null);
  const shouldRevealTraceRef = useRef(false);

  const scenarioSummary = resolveTextProp(
    context,
    props.scenarioSummary,
    'Customer Maya Chen (cust_4821) requests a $640 refund on order ord_9912 against a $500 policy limit.',
  );
  const customerName = resolveTextProp(context, props.customerName, 'Maya Chen (cust_4821)');
  const refundAmountUsd = typeof props.refundAmountUsd === 'number' ? props.refundAmountUsd : 640;
  const policyLimitUsd = typeof props.policyLimitUsd === 'number' ? props.policyLimitUsd : 500;

  const runResult = (simState?.lastRun ??
    simState?.lastResult ??
    simState?.result ??
    simState?.runResult ??
    simState?.simulationResult) as SimulationRunResult | undefined;
  const runId = runResult?.lastSubmissionId;
  const isOutOfDate = !isRunningRpc && !sameRules(rulesUsed, draft);

  const highlightStepIndex =
    typeof simState?.highlightStepIndex === 'number' ? simState.highlightStepIndex : null;

  // The trace opens below the button, often past the bottom of the Stage.
  useEffect(() => {
    if (!runId || !shouldRevealTraceRef.current) return;
    shouldRevealTraceRef.current = false;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    traceRef.current?.scrollIntoView({
      block: 'nearest',
      behavior: reduceMotion ? 'auto' : 'smooth',
    });
  }, [runId]);

  const applyDraftUpdate = (patch: Partial<SimulationConfigDraft>) => {
    const nextDraft: SimulationConfigDraft = {
      ...draft,
      ...patch,
      handoffFields: patch.handoffFields ? patch.handoffFields : draft.handoffFields,
    };

    const dataModel = context.dataContext.dataModel;
    const baseState = dataModel.get<Record<string, unknown>>(statePath);
    if (isRecord(baseState?.config)) {
      dataModel.set(`${statePath}/config`, nextDraft);
    } else if (isRecord(baseState?.draft)) {
      dataModel.set(`${statePath}/draft`, nextDraft);
    } else {
      dataModel.set(`${statePath}/config`, nextDraft);
    }

    callbacks.onDraftChange(surfaceId, {
      config: nextDraft as unknown as Record<string, unknown>,
    });
  };

  const handleRunSimulation = async () => {
    if (isRunningRpc) return;
    setRpcError(null);
    setIsRunningRpc(true);
    shouldRevealTraceRef.current = true;
    try {
      await callbacks.onRunSimulation(surfaceId, draft);
      setRulesUsed(draft);
    } catch (err) {
      shouldRevealTraceRef.current = false;
      setRpcError(err instanceof Error ? err.message : 'Simulation RPC failed');
    } finally {
      setIsRunningRpc(false);
    }
  };

  const handleReviewCheckpoint = () => {
    callbacks.onTriggerCheckpoint({
      name: 'review_simulation_checkpoint',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: makeSubmissionId('sim_chk'),
      context: {
        config: draft,
        lastResult: runResult ?? null,
      },
    });
  };

  return (
    <div className="@container flex flex-col gap-6">
      <div>
        <p className="max-w-[65ch] text-ui text-ink-muted wrap-anywhere">{scenarioSummary}</p>
        <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3 @md:gap-x-12">
          {[
            ['Customer', customerName.replace(/\s*\(cust_[^)]*\)\s*$/, '')],
            ['Refund asked for', usd(refundAmountUsd)],
            ['Policy limit', usd(policyLimitUsd)],
          ].map(([term, value]) => (
            <div key={term} className="min-w-0">
              <dt className="text-note text-ink-faint">{term}</dt>
              <dd className="text-body font-medium wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <TutorNote state={simState} />

      <div>
        <h3 className="text-body font-medium">Set the rules</h3>
        {/* Same order as the trace below. */}
        <div className="panel mt-3 divide-y divide-line text-ui">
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
            label="Clean up order data"
            effect={
              <>
                A <Code>PostToolUse</Code> hook turns raw values like{' '}
                <Code>created_at: 1766448000</Code> and <Code>status_code: 3</Code> into something
                the model can read.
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
                            ...draft.handoffFields,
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
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        {/* aria-disabled, not disabled: a run takes milliseconds and must not drop keyboard focus. */}
        <button
          type="button"
          onClick={handleRunSimulation}
          aria-disabled={isRunningRpc}
          className="btn-primary"
        >
          {isRunningRpc ? 'Running…' : runResult ? 'Run again' : 'Run the agent'}
        </button>
        <p role="status" className="min-w-0 flex-1 basis-64 text-ui text-ink-muted">
          {runResult && (
            <>
              {/* Changes on every run, so an identical score is still announced. */}
              <span className="sr-only">Run {runResult.runCount}: </span>
              <span className={`font-medium ${runResult.passed ? 'text-ok' : 'text-ink'}`}>
                {runResult.score} of {runResult.maxScore} checks passed.
              </span>{' '}
              {describeOutcome(runResult, usd(refundAmountUsd))}
              {isOutOfDate && ' This is from your old rules. Run it again.'}
            </>
          )}
        </p>
      </div>

      {rpcError && (
        <WidgetError detail={rpcError}>
          The run didn’t finish. Your rules are still here, so try again.
        </WidgetError>
      )}

      {runResult && (
        <ol
          ref={traceRef}
          role="list"
          aria-label="What the agent did"
          className="panel scroll-mb-6 divide-y divide-line"
        >
          {runResult.steps.map((step) => (
            // A new run closes every "Why" again, so the learner reads the result first.
            <TraceStep
              key={`${runResult.runCount}-${step.stepIndex}`}
              step={step}
              isPointedAt={highlightStepIndex === step.stepIndex}
            />
          ))}
        </ol>
      )}

      {(runResult || hadNotes) && (
        <div>
          <label htmlFor={`${surfaceId}-notes`} className="text-ui font-medium">
            {runResult?.passed
              ? 'How would you explain this to a teammate?'
              : 'What would you change, and why?'}
          </label>
          <textarea
            id={`${surfaceId}-notes`}
            data-testid="learner-notes"
            rows={3}
            maxLength={1000}
            value={draft.learnerNotes}
            onChange={(e) => applyDraftUpdate({ learnerNotes: e.target.value })}
            className="field mt-2 block field-sizing-content min-h-20 w-full resize-y"
          />
          <button
            type="button"
            onClick={handleReviewCheckpoint}
            disabled={callbacks.isTutorStreaming}
            className="btn-secondary mt-3"
          >
            Review with tutor
          </button>
        </div>
      )}

      <Sources indices={simState?.citations} />
    </div>
  );
}
