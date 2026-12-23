'use client';

import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import {
  createBinderlessComponentImplementation,
  type ReactComponentImplementation,
} from '@a2ui/react';
import {
  Catalog,
  type ComponentApi,
  type ComponentContext,
  type FunctionImplementation,
} from '@a2ui/web_core/v1_0';
import {
  ArchitectureDiagramApi,
  CCAF_CATALOG_ID,
  ConceptCheckApi,
  ConfigInspectorApi,
  SimulationLabApi,
} from '@/lib/a2ui/ccaf-catalog-shared';
import type {
  CitationRecord,
  ConceptCheckGradingResult,
  ConceptCheckOption,
  SimulationConfigDraft,
  SimulationRunResult,
  SimulationTraceStep,
  WidgetActionEvent,
} from '@/lib/contracts';

export interface WidgetCallbacksValue {
  onDraftChange: (surfaceId: string, draftPatch: Record<string, unknown>) => void;
  onRunSimulation: (surfaceId: string, config: SimulationConfigDraft) => Promise<void> | void;
  onSubmitConceptCheck: (surfaceId: string, selectedOptionId: string) => Promise<void> | void;
  onTriggerCheckpoint: (event: WidgetActionEvent) => void;
  isTutorStreaming: boolean;
  citations?: CitationRecord[];
  onOpenCitation?: (index: number) => void;
  dirtyDraftOverlay?: Record<string, Record<string, unknown>>;
}

const noopCallbacks: WidgetCallbacksValue = {
  onDraftChange: () => {},
  onRunSimulation: () => {},
  onSubmitConceptCheck: () => {},
  onTriggerCheckpoint: () => {},
  isTutorStreaming: false,
};

export const WidgetCallbacksContext = createContext<WidgetCallbacksValue>(noopCallbacks);

export function useWidgetCallbacks(): WidgetCallbacksValue {
  return useContext(WidgetCallbacksContext);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveTextProp(context: ComponentContext, value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  try {
    const resolved = context.dataContext.resolveDynamicValue<unknown>(value);
    if (typeof resolved === 'string') return resolved;
    if (typeof resolved === 'number' || typeof resolved === 'boolean') return String(resolved);
  } catch {
    // Fall back to literal if expression fails
  }
  return typeof value === 'string' ? value : fallback;
}

function useDataModelSlice<T>(context: ComponentContext, statePath: string): T | undefined {
  const dataModel = context.dataContext.dataModel;
  const [slice, setSlice] = useState<T | undefined>(() => {
    try {
      return dataModel.get<T>(statePath);
    } catch {
      return undefined;
    }
  });

  useEffect(() => {
    try {
      setSlice(dataModel.get<T>(statePath));
    } catch {
      setSlice(undefined);
    }
    const sub = dataModel.subscribe<T>(statePath, (next) => {
      setSlice(next);
    });
    return () => {
      sub.unsubscribe();
    };
  }, [dataModel, statePath]);

  return slice;
}

function makeSubmissionId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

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

function SimulationLabView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'simulation_surface';
  const statePath =
    typeof props.statePath === 'string' && props.statePath.startsWith('/')
      ? props.statePath
      : '/simulation';

  const simState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId];
  const draft = useMemo(() => extractSimulationDraft(simState, overlay), [simState, overlay]);

  const [isRunningRpc, setIsRunningRpc] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);

  const title = resolveTextProp(context, props.title, 'Hook Lifecycle Simulation Lab');
  const scenarioSummary = resolveTextProp(
    context,
    props.scenarioSummary,
    'Customer Maya Chen (cust_4821) requests a $640 refund on order ord_9912 against a $500 policy limit.',
  );
  const customerName = resolveTextProp(context, props.customerName, 'Maya Chen (cust_4821)');
  const orderId = resolveTextProp(context, props.orderId, 'ord_9912');
  const refundAmountUsd = typeof props.refundAmountUsd === 'number' ? props.refundAmountUsd : 640;
  const policyLimitUsd = typeof props.policyLimitUsd === 'number' ? props.policyLimitUsd : 500;

  const rawPayload = isRecord(simState?.rawPayload)
    ? simState.rawPayload
    : { created_at: 1766448000, status_code: 3 };

  const runResult = (simState?.lastRun ??
    simState?.lastResult ??
    simState?.result ??
    simState?.runResult ??
    simState?.simulationResult) as SimulationRunResult | undefined;

  const tutorAnnotation =
    typeof simState?.tutorAnnotation === 'string' ? simState.tutorAnnotation : null;
  const diagnostics = Array.isArray(simState?.diagnostics) ? simState.diagnostics : [];
  const highlightStepIndex =
    typeof simState?.highlightStepIndex === 'number' ? simState.highlightStepIndex : null;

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
    setRpcError(null);
    setIsRunningRpc(true);
    try {
      await callbacks.onRunSimulation(surfaceId, draft);
    } catch (err) {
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
    <div className="space-y-4 text-slate-100">
      {/* Header & Scenario Banner */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-[11px] font-mono font-medium text-indigo-300 border border-indigo-500/30">
                hook_lifecycle
              </span>
              <span className="text-[11px] font-mono text-slate-400">TS 1.4 – 1.5</span>
            </div>
            <h3 className="mt-1.5 text-base font-semibold text-white">{title}</h3>
          </div>
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-mono text-amber-300">
            ${refundAmountUsd} request vs ${policyLimitUsd} limit
          </div>
        </div>

        <p className="mt-2 text-xs leading-relaxed text-slate-300">{scenarioSummary}</p>

        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Customer</div>
            <div className="mt-0.5 text-xs font-mono text-slate-200">{customerName}</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">Order</div>
            <div className="mt-0.5 text-xs font-mono text-slate-200">{orderId}</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/75 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">
              Raw MCP Payload
            </div>
            <div className="mt-0.5 truncate text-xs font-mono text-cyan-300">
              {JSON.stringify(rawPayload)}
            </div>
          </div>
        </div>
      </div>

      {/* Tutor Annotation & Diagnostics (allowlisted patch_widget output) */}
      {(tutorAnnotation || diagnostics.length > 0) && (
        <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/35 p-3.5">
          <div className="text-xs font-semibold uppercase tracking-wide text-indigo-300">
            Tutor Feedback
          </div>
          {tutorAnnotation && (
            <p className="mt-1 text-xs leading-relaxed text-indigo-100">{tutorAnnotation}</p>
          )}
          {diagnostics.length > 0 && (
            <ul className="mt-2 space-y-1">
              {diagnostics.map((diag, idx) => {
                const text =
                  typeof diag === 'string'
                    ? diag
                    : isRecord(diag)
                      ? String(diag.message ?? diag.title ?? JSON.stringify(diag))
                      : String(diag);
                return (
                  <li
                    key={idx}
                    className="flex items-start gap-2 rounded-md border border-indigo-500/20 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <span className="mt-0.5 font-mono text-[10px] text-indigo-400">#{idx + 1}</span>
                    <span>{text}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* Hook & Escalation Configuration Controls */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Hook Policy &amp; Escalation Controls
          </h4>
          <span className="text-[11px] text-slate-500">Autosaved to session</span>
        </div>

        {/* Toggle 1: Identity Prerequisite Gate */}
        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-slate-800 bg-slate-950/60 p-3 transition hover:border-slate-700">
          <div>
            <div className="text-xs font-medium text-slate-100">
              Enforce <code className="font-mono text-indigo-300">get_customer</code> identity
              prerequisite gate
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              Blocks <code className="font-mono">process_refund</code> if verified customer identity
              has not been resolved first.
            </div>
          </div>
          <input
            type="checkbox"
            checked={draft.requireIdentityGate}
            onChange={(e) => applyDraftUpdate({ requireIdentityGate: e.target.checked })}
            className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
          />
        </label>

        {/* Refund Ceiling + PreToolUse Enforcement */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <div className="flex items-center justify-between">
              <label
                htmlFor={`${surfaceId}-threshold`}
                className="text-xs font-medium text-slate-100"
              >
                PreToolUse Refund Ceiling (USD)
              </label>
              <span className="font-mono text-xs font-semibold text-indigo-300">
                ${draft.refundThresholdUsd}
              </span>
            </div>
            <input
              id={`${surfaceId}-threshold`}
              type="range"
              min={100}
              max={1500}
              step={25}
              value={draft.refundThresholdUsd}
              onChange={(e) => applyDraftUpdate({ refundThresholdUsd: Number(e.target.value) })}
              className="mt-2.5 w-full accent-indigo-500"
            />
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500">Range: $100 – $1,500</span>
              <input
                type="number"
                min={50}
                max={2000}
                step={25}
                value={draft.refundThresholdUsd}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    applyDraftUpdate({ refundThresholdUsd: Math.max(0, Math.min(5000, n)) });
                  }
                }}
                className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-right font-mono text-xs text-slate-100"
              />
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
            <label
              htmlFor={`${surfaceId}-action`}
              className="block text-xs font-medium text-slate-100"
            >
              PreToolUse Enforcement Mode
            </label>
            <select
              id={`${surfaceId}-action`}
              value={draft.preToolUseAction}
              onChange={(e) =>
                applyDraftUpdate({
                  preToolUseAction: e.target.value as SimulationConfigDraft['preToolUseAction'],
                })
              }
              className="mt-2 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              <option value="deny_and_escalate">deny_and_escalate (permissionDecision: deny)</option>
              <option value="allow_warn">allow_warn (log warning, allow)</option>
              <option value="prompt_only">prompt_only (rely on system prompt)</option>
            </select>
            <p className="mt-1.5 text-[11px] text-slate-400">
              Deterministic <code className="font-mono">permissionDecision: &quot;deny&quot;</code>{' '}
              prevents unauthorized refunds at runtime.
            </p>
          </div>
        </div>

        {/* Toggle 2: PostToolUse Payload Normalizer */}
        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-slate-800 bg-slate-950/60 p-3 transition hover:border-slate-700">
          <div>
            <div className="text-xs font-medium text-slate-100">
              <code className="font-mono text-cyan-300">PostToolUse</code> payload normalizer
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              Converts <code className="font-mono">created_at: 1766448000</code> to ISO 8601 &amp;
              maps <code className="font-mono">status_code: 3</code> to human-readable status.
            </div>
          </div>
          <input
            type="checkbox"
            checked={draft.postToolUseNormalize}
            onChange={(e) => applyDraftUpdate({ postToolUseNormalize: e.target.checked })}
            className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-cyan-500 focus:ring-cyan-500"
          />
        </label>

        {/* Escalation Handoff Schema Checkboxes */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="text-xs font-medium text-slate-100">
            Escalation Handoff Schema Fields
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                ['customerId', 'customerId'],
                ['rootCause', 'rootCause'],
                ['refundAmount', 'refundAmount'],
                ['recommendedAction', 'recommendedAction'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs font-mono text-slate-200 hover:border-slate-700"
              >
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
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 text-indigo-500"
                />
                <span className="truncate">{label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Learner Notes */}
        <div>
          <label
            htmlFor={`${surfaceId}-notes`}
            className="block text-xs font-medium text-slate-200"
          >
            Learner Notes (persisted across Tutor patches &amp; reload)
          </label>
          <textarea
            id={`${surfaceId}-notes`}
            data-testid="learner-notes"
            rows={2}
            value={draft.learnerNotes}
            onChange={(e) => applyDraftUpdate({ learnerNotes: e.target.value })}
            placeholder="Record why PreToolUse hooks beat prompt-only guardrails or note escalation fields..."
            className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        {rpcError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
            {rpcError}
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            onClick={handleRunSimulation}
            disabled={isRunningRpc}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isRunningRpc ? 'Running RPC...' : 'Run Simulation ($0 RPC)'}
          </button>

          <button
            type="button"
            onClick={handleReviewCheckpoint}
            disabled={callbacks.isTutorStreaming}
            title={
              callbacks.isTutorStreaming
                ? 'Wait for the current Tutor turn to finish'
                : 'Send current configuration & trace to Tutor'
            }
            className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/50 bg-indigo-600/20 px-4 py-2 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-600/35 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {callbacks.isTutorStreaming ? 'Tutor Streaming...' : 'Ask Tutor to Review Lab'}
          </button>
        </div>
      </div>

      {/* Simulation Trace Timeline */}
      {runResult && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  runResult.passed
                    ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border border-amber-500/40 bg-amber-500/15 text-amber-300'
                }`}
              >
                {runResult.passed ? 'PASSED' : 'NEEDS ADJUSTMENT'} · {runResult.score}/
                {runResult.maxScore}
              </span>
              <span className="text-xs font-mono text-slate-300">{runResult.policyVerdict}</span>
            </div>
            <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400">
              <span>Run #{runResult.runCount}</span>
              <span>·</span>
              <span>Handoff: {runResult.handoffComplete ? 'Complete' : 'Incomplete'}</span>
            </div>
          </div>

          {runResult.failedChecks.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {runResult.failedChecks.map((check) => (
                <span
                  key={check}
                  className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] font-mono text-rose-300"
                >
                  {check}
                </span>
              ))}
            </div>
          )}

          <div className="space-y-2">
            {runResult.steps.map((step: SimulationTraceStep) => {
              const isHighlighted = highlightStepIndex === step.stepIndex;
              return (
                <div
                  key={step.stepIndex}
                  className={`rounded-lg border p-3 transition ${
                    isHighlighted
                      ? 'border-indigo-400 bg-indigo-950/40 ring-1 ring-indigo-400/60'
                      : step.passed
                        ? 'border-slate-800 bg-slate-950/70'
                        : 'border-rose-500/30 bg-rose-950/20'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-slate-500">
                        Step {step.stepIndex}
                      </span>
                      <span className="text-xs font-semibold text-slate-100">{step.phase}</span>
                      <code className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-cyan-300">
                        {step.toolName}
                      </code>
                      {step.hookEvent !== 'none' && (
                        <span className="rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300">
                          {step.hookEvent}
                        </span>
                      )}
                      {isHighlighted && (
                        <span className="rounded bg-indigo-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          Tutor Focus
                        </span>
                      )}
                    </div>
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-mono font-medium ${
                        step.passed
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {step.decision}
                    </span>
                  </div>
                  <div className="mt-1.5 font-mono text-[11px] text-slate-300">
                    {step.payloadSummary}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">{step.detail}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function ConceptCheckView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'concept_check_surface';
  const statePath =
    typeof props.statePath === 'string' && props.statePath.startsWith('/')
      ? props.statePath
      : '/conceptCheck';

  const ccState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const checkId = typeof props.checkId === 'string' ? props.checkId : 'concept_check';
  const prompt = resolveTextProp(context, props.prompt, 'Concept Check');
  const examDomain = typeof props.examDomain === 'string' ? props.examDomain : 'D1';
  const taskStatement = typeof props.taskStatement === 'string' ? props.taskStatement : 'TS 1.4';

  const options: ConceptCheckOption[] = Array.isArray(ccState?.options)
    ? ccState.options.filter(
        (o): o is ConceptCheckOption =>
          isRecord(o) && typeof o.id === 'string' && typeof o.label === 'string',
      )
    : [];

  const grading = (ccState?.grading ?? ccState?.result ?? ccState?.lastResult) as
    | ConceptCheckGradingResult
    | undefined;

  const overlaySelected = callbacks.dirtyDraftOverlay?.[surfaceId]?.selectedOptionId;
  const [selectedOptionId, setSelectedOptionId] = useState<string>(() => {
    if (typeof overlaySelected === 'string') return overlaySelected;
    if (typeof ccState?.selectedOptionId === 'string') return ccState.selectedOptionId;
    if (grading?.selectedOptionId) return grading.selectedOptionId;
    return '';
  });

  useEffect(() => {
    if (typeof overlaySelected === 'string') {
      setSelectedOptionId(overlaySelected);
    } else if (typeof ccState?.selectedOptionId === 'string') {
      setSelectedOptionId(ccState.selectedOptionId);
    } else if (grading?.selectedOptionId) {
      setSelectedOptionId(grading.selectedOptionId);
    }
  }, [overlaySelected, ccState?.selectedOptionId, grading?.selectedOptionId]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);

  const handleSelectOption = (optionId: string) => {
    setSelectedOptionId(optionId);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionId`, optionId);
    callbacks.onDraftChange(surfaceId, { selectedOptionId: optionId });
  };

  const handleSubmit = async () => {
    if (!selectedOptionId) return;
    setRpcError(null);
    setIsSubmitting(true);
    try {
      await callbacks.onSubmitConceptCheck(surfaceId, selectedOptionId);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Concept check RPC failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDiscuss = () => {
    callbacks.onTriggerCheckpoint({
      name: 'discuss_concept_check',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: makeSubmissionId('cc_chk'),
      context: {
        checkId,
        prompt,
        selectedOptionId,
        isCorrect: grading?.isCorrect ?? null,
      },
    });
  };

  return (
    <div className="my-2 rounded-xl border border-slate-700/80 bg-slate-900/95 p-4 text-slate-100 shadow-lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-[11px] font-semibold text-indigo-300 border border-indigo-500/30">
          Concept Check (Ungraded)
        </span>
        <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-400">
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">{examDomain}</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
            {taskStatement}
          </span>
        </div>
      </div>

      <p className="mt-2.5 text-sm font-medium leading-snug text-white">{prompt}</p>

      <div className="mt-3 space-y-2">
        {options.map((opt) => {
          const isSelected = selectedOptionId === opt.id;
          const isCorrectChoice = grading && grading.correctOptionId === opt.id;
          const isWrongSelected = grading && isSelected && !grading.isCorrect;

          let borderClass = 'border-slate-800 bg-slate-950/70 hover:border-slate-600';
          if (isCorrectChoice) {
            borderClass = 'border-emerald-500/60 bg-emerald-950/30';
          } else if (isWrongSelected) {
            borderClass = 'border-rose-500/60 bg-rose-950/30';
          } else if (isSelected) {
            borderClass = 'border-indigo-500 bg-indigo-950/30';
          }

          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleSelectOption(opt.id)}
              className={`w-full rounded-lg border px-3 py-2.5 text-left transition ${borderClass}`}
            >
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-600 bg-slate-900 font-mono text-xs font-semibold text-slate-200">
                  {opt.id}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-slate-100">{opt.label}</div>
                  {opt.detail && (
                    <div className="mt-0.5 text-[11px] text-slate-400">{opt.detail}</div>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {rpcError && (
        <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
          {rpcError}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!selectedOptionId || isSubmitting}
          className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSubmitting ? 'Checking...' : 'Check Answer ($0 RPC)'}
        </button>

        {grading && (
          <button
            type="button"
            onClick={handleDiscuss}
            disabled={callbacks.isTutorStreaming}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {callbacks.isTutorStreaming ? 'Tutor Streaming...' : 'Discuss with Tutor'}
          </button>
        )}
      </div>

      {grading && (
        <div
          className={`mt-3 rounded-lg border p-3 ${
            grading.isCorrect
              ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-100'
              : 'border-amber-500/40 bg-amber-950/25 text-amber-100'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">
              {grading.isCorrect
                ? 'Correct'
                : `Not quite — expected option ${grading.correctOptionId}`}
            </span>
            {grading.citationIndices?.length > 0 && (
              <div className="flex items-center gap-1">
                {grading.citationIndices.map((idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => callbacks.onOpenCitation?.(idx)}
                    className="citation-pill"
                  >
                    [{idx}]
                  </button>
                ))}
              </div>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-200">{grading.rationale}</p>
        </div>
      )}
    </div>
  );
}

function ConfigInspectorView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'config_inspector_surface';
  const statePath =
    typeof props.statePath === 'string' && props.statePath.startsWith('/')
      ? props.statePath
      : '/configInspector';

  const cfgState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Hook Configuration Inspector');
  const subtitle = resolveTextProp(context, props.subtitle, '');
  const configFormat = typeof props.configFormat === 'string' ? props.configFormat : 'json';

  const [copied, setCopied] = useState(false);

  const tabs = Array.isArray(cfgState?.tabs)
    ? cfgState.tabs.filter(
        (t): t is Record<string, unknown> =>
          isRecord(t) && typeof t.id === 'string' && typeof t.content === 'string',
      )
    : [];

  const overlayActiveTab = callbacks.dirtyDraftOverlay?.[surfaceId]?.activeTab;
  const initialTabId =
    typeof overlayActiveTab === 'string'
      ? overlayActiveTab
      : typeof cfgState?.activeTab === 'string'
        ? cfgState.activeTab
        : tabs[0]
          ? String(tabs[0].id)
          : '';
  const [selectedTabId, setSelectedTabId] = useState<string>(initialTabId);

  useEffect(() => {
    if (initialTabId && !tabs.some((t) => String(t.id) === selectedTabId)) {
      setSelectedTabId(initialTabId);
    }
  }, [initialTabId, selectedTabId, tabs]);

  const activeTabObj =
    tabs.find((t) => String(t.id) === selectedTabId) ?? tabs[0] ?? null;

  const activeLanguage =
    activeTabObj && typeof activeTabObj.language === 'string'
      ? activeTabObj.language
      : configFormat;
  const activeSummary =
    activeTabObj && typeof activeTabObj.summary === 'string'
      ? activeTabObj.summary
      : null;

  const rawCode = activeTabObj
    ? activeTabObj.content
    : (cfgState?.code ?? cfgState?.content ?? cfgState?.config ?? cfgState?.spec);
  const formattedCode =
    typeof rawCode === 'string'
      ? rawCode
      : rawCode !== undefined
        ? JSON.stringify(rawCode, null, 2)
        : JSON.stringify(cfgState ?? {}, null, 2);

  const handleSelectTab = (tabId: string) => {
    setSelectedTabId(tabId);
    context.dataContext.dataModel.set(`${statePath}/activeTab`, tabId);
    callbacks.onDraftChange(surfaceId, { activeTab: tabId });
  };

  const annotations = Array.isArray(cfgState?.annotations)
    ? cfgState.annotations
    : Array.isArray(cfgState?.highlights)
      ? cfgState.highlights
      : Array.isArray(cfgState?.sections)
        ? cfgState.sections
        : [];

  const filePath =
    typeof cfgState?.filePath === 'string'
      ? cfgState.filePath
      : typeof cfgState?.filename === 'string'
        ? cfgState.filename
        : null;

  const tutorAnnotation =
    typeof cfgState?.tutorAnnotation === 'string' ? cfgState.tutorAnnotation : null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formattedCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  return (
    <div className="space-y-4 text-slate-100">
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-mono uppercase text-cyan-300">
                {activeLanguage}
              </span>
              {filePath && <span className="font-mono text-xs text-slate-400">{filePath}</span>}
            </div>
            <h3 className="mt-1.5 text-base font-semibold text-white">{title}</h3>
            {subtitle && <p className="mt-1 text-xs text-slate-400">{subtitle}</p>}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              disabled={callbacks.isTutorStreaming}
              onClick={() =>
                callbacks.onTriggerCheckpoint({
                  name: 'inspect_config_checkpoint',
                  surfaceId,
                  sourceComponentId: context.componentModel.id,
                  submissionId: makeSubmissionId('cfg_chk'),
                  context: { title, filePath },
                })
              }
              className="rounded-md border border-indigo-500/40 bg-indigo-600/20 px-2.5 py-1 text-xs text-indigo-200 hover:bg-indigo-600/35 disabled:opacity-45"
            >
              Ask Tutor
            </button>
          </div>
        </div>

        {tutorAnnotation && (
          <div className="mt-3 rounded-lg border border-indigo-500/35 bg-indigo-950/35 px-3 py-2 text-xs text-indigo-100">
            {tutorAnnotation}
          </div>
        )}

        {tabs.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5 border-b border-slate-800 pb-2">
            {tabs.map((tab) => {
              const id = String(tab.id);
              const label = typeof tab.label === 'string' ? tab.label : id;
              const isActive = activeTabObj && String(activeTabObj.id) === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => handleSelectTab(id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    isActive
                      ? 'border border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                      : 'border border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        {activeSummary && (
          <p className="mt-2.5 text-xs leading-relaxed text-slate-300">{activeSummary}</p>
        )}

        <pre className="mt-3 max-h-[420px] overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3.5 font-mono text-xs leading-relaxed text-slate-200">
          <code>{formattedCode}</code>
        </pre>

        {annotations.length > 0 && (
          <div className="mt-3 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Verified Annotations
            </div>
            {annotations.map((item, idx) => {
              const obj = isRecord(item) ? item : { note: String(item) };
              const heading = String(obj.label ?? obj.title ?? obj.path ?? `Item ${idx + 1}`);
              const body = String(obj.description ?? obj.note ?? '');
              return (
                <div
                  key={idx}
                  className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2"
                >
                  <div className="font-mono text-xs font-semibold text-indigo-300">{heading}</div>
                  {body && <div className="mt-0.5 text-xs text-slate-300">{body}</div>}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function ArchitectureDiagramView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'architecture_diagram_surface';
  const statePath =
    typeof props.statePath === 'string' && props.statePath.startsWith('/')
      ? props.statePath
      : '/architectureDiagram';

  const diagState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Multi-Tool Hook & Escalation Architecture');
  const subtitle = resolveTextProp(context, props.subtitle, '');

  const nodes = Array.isArray(diagState?.nodes) ? diagState.nodes : [];
  const edges = Array.isArray(diagState?.edges) ? diagState.edges : [];
  const steps = Array.isArray(diagState?.steps)
    ? diagState.steps
    : Array.isArray(diagState?.flow)
      ? diagState.flow
      : [];
  const summary =
    typeof diagState?.summary === 'string'
      ? diagState.summary
      : typeof diagState?.description === 'string'
        ? diagState.description
        : null;
  const tutorAnnotation =
    typeof diagState?.tutorAnnotation === 'string' ? diagState.tutorAnnotation : null;

  return (
    <div className="space-y-4 text-slate-100">
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-mono text-emerald-300">
              architecture_diagram
            </span>
            <h3 className="mt-1.5 text-base font-semibold text-white">{title}</h3>
            {subtitle && <p className="mt-1 text-xs text-slate-400">{subtitle}</p>}
          </div>

          <button
            type="button"
            disabled={callbacks.isTutorStreaming}
            onClick={() =>
              callbacks.onTriggerCheckpoint({
                name: 'discuss_architecture_checkpoint',
                surfaceId,
                sourceComponentId: context.componentModel.id,
                submissionId: makeSubmissionId('arch_chk'),
                context: { title },
              })
            }
            className="rounded-md border border-indigo-500/40 bg-indigo-600/20 px-2.5 py-1 text-xs text-indigo-200 hover:bg-indigo-600/35 disabled:opacity-45"
          >
            Discuss Flow
          </button>
        </div>

        {tutorAnnotation && (
          <div className="mt-3 rounded-lg border border-indigo-500/35 bg-indigo-950/35 px-3 py-2 text-xs text-indigo-100">
            {tutorAnnotation}
          </div>
        )}

        {summary && <p className="mt-3 text-xs leading-relaxed text-slate-300">{summary}</p>}

        {nodes.length > 0 && (
          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {nodes.map((node, idx) => {
              const n = isRecord(node) ? node : { label: String(node) };
              const id = typeof n.id === 'string' ? n.id : `node_${idx}`;
              const label = String(n.label ?? n.title ?? id);
              const kind = typeof n.kind === 'string' ? n.kind : typeof n.role === 'string' ? n.role : null;
              const desc =
                typeof n.detail === 'string'
                  ? n.detail
                  : typeof n.description === 'string'
                    ? n.description
                    : null;
              return (
                <div
                  key={id}
                  className="rounded-lg border border-slate-800 bg-slate-950/80 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">{label}</span>
                    {kind && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                        {kind}
                      </span>
                    )}
                  </div>
                  {desc && <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{desc}</p>}
                </div>
              );
            })}
          </div>
        )}

        {edges.length > 0 && (
          <div className="mt-3 space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Control &amp; Hook Transitions
            </div>
            {edges.map((edge, idx) => {
              const e = isRecord(edge) ? edge : {};
              return (
                <div
                  key={idx}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-slate-800 bg-slate-950/60 px-3 py-1.5 text-xs"
                >
                  <span className="font-mono text-slate-200">{String(e.from ?? '?')}</span>
                  <span className="text-indigo-400">-&gt;</span>
                  <span className="font-mono text-slate-200">{String(e.to ?? '?')}</span>
                  {(Boolean(e.label) || Boolean(e.condition)) && (
                    <span className="ml-auto rounded bg-indigo-500/15 px-2 py-0.5 font-mono text-[11px] text-indigo-300">
                      {String(e.label ?? e.condition)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {steps.length > 0 && (
          <div className="mt-3 space-y-2">
            {steps.map((step, idx) => {
              const s = isRecord(step) ? step : { detail: String(step) };
              return (
                <div
                  key={idx}
                  className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3"
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 font-mono text-[11px] font-semibold text-indigo-300">
                    {idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-100">
                        {String(s.title ?? s.label ?? `Step ${idx + 1}`)}
                      </span>
                      {typeof s.hook === 'string' && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                          {s.hook}
                        </span>
                      )}
                    </div>
                    {typeof s.detail === 'string' && (
                      <p className="mt-0.5 text-xs text-slate-400">{s.detail}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

const SimulationLabImpl = createBinderlessComponentImplementation(
  SimulationLabApi,
  ({ context }) => <SimulationLabView context={context} />,
);

const ConceptCheckImpl = createBinderlessComponentImplementation(
  ConceptCheckApi,
  ({ context }) => <ConceptCheckView context={context} />,
);

const ConfigInspectorImpl = createBinderlessComponentImplementation(
  ConfigInspectorApi,
  ({ context }) => <ConfigInspectorView context={context} />,
);

const ArchitectureDiagramImpl = createBinderlessComponentImplementation(
  ArchitectureDiagramApi,
  ({ context }) => <ArchitectureDiagramView context={context} />,
);

export const CCAF_REACT_COMPONENTS: ReactComponentImplementation[] = [
  SimulationLabImpl,
  ConceptCheckImpl,
  ConfigInspectorImpl,
  ArchitectureDiagramImpl,
];

let cachedReactCatalog: Catalog<ComponentApi, FunctionImplementation> | null = null;

export function getCcafReactCatalog(): Catalog<ComponentApi, FunctionImplementation> {
  if (!cachedReactCatalog) {
    cachedReactCatalog = new Catalog<ComponentApi, FunctionImplementation>(
      CCAF_CATALOG_ID,
      '1.0',
      CCAF_REACT_COMPONENTS,
      [],
    );
  }
  return cachedReactCatalog;
}
