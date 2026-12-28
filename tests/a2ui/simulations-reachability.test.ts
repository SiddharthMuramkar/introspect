import fs from 'node:fs';
import path from 'node:path';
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
import { parse as parseYaml } from 'yaml';
import {
  ALL_SIMULATION_ARCHETYPES,
  DEFAULT_SIMULATION_CONFIG,
  SIMULATION_ARCHETYPE_TABLES,
  createInitialSimulationMachineState,
  executeDeclarativeSimulationStep,
} from '@/lib/a2ui/simulations';
import { compileSimulationLabSurface } from '@/lib/a2ui/server-compiler';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { SimulationLabView } from '@/components/a2ui/widgets/SimulationLab';
import { OUTCOME_META } from '@/components/a2ui/widgets/shared';
import type { SimulationArchetype, SimulationMachineState } from '@/lib/contracts';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const NOW_ISO = '2026-12-26T09:20:00.000Z';

function renderSimSurfaceHtml(createSurfaceMessage: Record<string, unknown>): string {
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
    expect(model, `Surface ${surfaceId} failed to load into MessageProcessor`).toBeDefined();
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
          },
        },
        React.createElement(SimulationLabView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

function stepMachine(
  archetype: SimulationArchetype,
  machine: SimulationMachineState,
  event: string,
  seq: number,
  initialVariables?: Record<string, unknown>
): SimulationMachineState {
  const out = executeDeclarativeSimulationStep({
    archetype,
    currentMachine: machine,
    initialVariables: initialVariables ?? null,
    args: { action: event.startsWith('inject_') ? 'inject' : 'step', event },
    submissionId: `sub_reach_${archetype}_${seq}`,
    nowIso: NOW_ISO,
  });
  return out.machine;
}

/**
 * BFS over the real executeDeclarativeSimulationStep engine from a starting machine state
 * to find a finite sequence of events reaching a passing terminal state (`isTerminal && passed`).
 */
function findPassingPathFromMachine(
  archetype: SimulationArchetype,
  startMachine: SimulationMachineState,
  initialVariables?: Record<string, unknown>,
  maxDepth = 12
): string[] | null {
  if (startMachine.isTerminal && startMachine.passed) return [];
  if (startMachine.isTerminal && !startMachine.passed) return null;

  const queue: Array<{ machine: SimulationMachineState; events: string[] }> = [
    { machine: startMachine, events: [] },
  ];
  const visited = new Set<string>();
  const stateKey = (m: SimulationMachineState) =>
    `${m.currentState}|err=${String(m.variables.consecutiveToolErrors ?? 0)}|iter=${String(m.variables.iterations ?? 0)}`;
  visited.add(stateKey(startMachine));

  let seq = 0;
  while (queue.length > 0) {
    const { machine, events } = queue.shift()!;
    if (events.length >= maxDepth) continue;

    for (const ev of machine.availableEvents) {
      seq += 1;
      const next = stepMachine(archetype, machine, ev.id, seq, initialVariables);
      const nextEvents = [...events, ev.id];
      if (next.isTerminal && next.passed) {
        return nextEvents;
      }
      if (!next.isTerminal) {
        const key = stateKey(next);
        if (!visited.has(key)) {
          visited.add(key);
          queue.push({ machine: next, events: nextEvents });
        }
      }
    }
  }
  return null;
}

/**
 * Exhaustively explores reachable states of an archetype via the live step engine
 * (capturing both static transitions and dynamic guards such as repeated_tool_error and max_iterations_reached).
 */
function discoverReachableMachines(
  archetype: SimulationArchetype,
  initialVariables?: Record<string, unknown>,
  maxStates = 600
): Map<string, SimulationMachineState> {
  const initial = createInitialSimulationMachineState(
    archetype,
    initialVariables ? { variables: initialVariables } : undefined
  );
  const discoveredByStateId = new Map<string, SimulationMachineState>([
    [initial.currentState, initial],
  ]);

  const queue: SimulationMachineState[] = [initial];
  const visitedSnapshots = new Set<string>();
  const snapKey = (m: SimulationMachineState) =>
    `${m.currentState}|err=${String(m.variables.consecutiveToolErrors ?? 0)}|iter=${String(m.variables.iterations ?? 0)}|unnorm=${String(m.variables.orderNormalized ?? '')}`;
  visitedSnapshots.add(snapKey(initial));

  let seq = 0;
  while (queue.length > 0 && visitedSnapshots.size < maxStates) {
    const curr = queue.shift()!;
    if (curr.isTerminal) continue;

    for (const ev of curr.availableEvents) {
      seq += 1;
      const next = stepMachine(archetype, curr, ev.id, seq, initialVariables);
      if (!discoveredByStateId.has(next.currentState)) {
        discoveredByStateId.set(next.currentState, next);
      }
      const key = snapKey(next);
      if (!visitedSnapshots.has(key)) {
        visitedSnapshots.add(key);
        queue.push(next);
      }
    }
  }

  return discoveredByStateId;
}

describe('Spec #101 / Issue #108 — Exhaustive simulation reachability, failures, neutral labels & UI guards', () => {
  it('proves EVERY state of EVERY archetype is reachable and can reach a passing terminal end (directly or via Reset)', () => {
    for (const archetype of ALL_SIMULATION_ARCHETYPES) {
      const table = SIMULATION_ARCHETYPE_TABLES[archetype];
      const declaredStateIds = Object.keys(table.states);

      // 1. Static structural integrity of every state & transition
      for (const [stateId, spec] of Object.entries(table.states)) {
        if (spec.isTerminal) {
          expect(
            spec.transitions,
            `${archetype}.${stateId} is terminal and must have 0 outgoing transitions`
          ).toHaveLength(0);
        } else {
          expect(
            spec.transitions.length,
            `${archetype}.${stateId} is non-terminal and must have >= 1 transition`
          ).toBeGreaterThan(0);
        }
        for (const tr of spec.transitions) {
          expect(
            tr.toState in table.states,
            `${archetype}.${stateId} -> ${tr.event} targets unknown state "${tr.toState}"`
          ).toBe(true);
          expect(
            tr.outcome in OUTCOME_META,
            `${archetype}.${stateId} -> ${tr.event} has unmapped outcome "${tr.outcome}"`
          ).toBe(true);
        }
      }

      // 2. Every declared state in the table is reachable via the real step engine
      const reachableMap = discoverReachableMachines(archetype);
      for (const stateId of declaredStateIds) {
        expect(
          reachableMap.has(stateId),
          `${archetype}: declared state "${stateId}" is unreachable via executeDeclarativeSimulationStep`
        ).toBe(true);
      }

      // 3. From EVERY reachable state, prove a good terminal end can be reached directly or via Reset
      for (const [stateId, snapshot] of reachableMap.entries()) {
        const directPath = findPassingPathFromMachine(archetype, snapshot);

        if (directPath !== null) {
          // Verify direct path executes cleanly to a passing terminal state
          let cur = snapshot;
          for (let i = 0; i < directPath.length; i++) {
            cur = stepMachine(archetype, cur, directPath[i], i + 1);
          }
          expect(cur.isTerminal, `${archetype} from ${stateId}: expected terminal`).toBe(true);
          expect(cur.passed, `${archetype} from ${stateId}: expected passed=true`).toBe(true);
        } else {
          // States whose earlier step is an unrecovered fault (e.g., terminal violation or hook_lifecycle order_unnormalized)
          // must cleanly recover to a passing terminal state via Reset.
          const resetOutcome = executeDeclarativeSimulationStep({
            archetype,
            currentMachine: snapshot,
            args: { action: 'reset' },
            submissionId: `sub_reset_${archetype}_${stateId}`,
            nowIso: NOW_ISO,
          });
          expect(resetOutcome.machine.currentState).toBe(table.initialState);
          expect(resetOutcome.machine.stepCount).toBe(0);
          expect(resetOutcome.machine.isTerminal).toBe(false);

          const postResetPath = findPassingPathFromMachine(archetype, resetOutcome.machine);
          expect(
            postResetPath,
            `${archetype} from ${stateId} after Reset must reach a passing terminal state`
          ).not.toBeNull();
        }
      }

      // 4. Every non-terminal state (except intentional unrecoverable branches like hook_lifecycle order_unnormalized
      // or validation_retry waived_fee_retrying_once where a repair was already wasted on a contradictory source)
      // must reach a passing terminal state directly WITHOUT even needing Reset!
      for (const [stateId, snapshot] of reachableMap.entries()) {
        if (snapshot.isTerminal) continue;
        if (archetype === 'hook_lifecycle' && stateId === 'order_unnormalized') continue;
        if (archetype === 'validation_retry' && stateId === 'waived_fee_retrying_once') continue;
        const directPath = findPassingPathFromMachine(archetype, snapshot);
        expect(
          directPath,
          `${archetype}: non-terminal state "${stateId}" must reach a passing terminal state directly`
        ).not.toBeNull();
      }
    }
  });

  it('agentic_loop: max_tokens mid-tool-call blocks unsafe execution and recovers via raise_max_tokens or asking again', () => {
    const start = createInitialSimulationMachineState('agentic_loop');
    const s1 = stepMachine('agentic_loop', start, 'send_user_request', 1);
    const sMax = stepMachine('agentic_loop', s1, 'model_returns_max_tokens', 2);

    expect(sMax.currentState).toBe('truncated_tool_use');
    expect(sMax.variables.stopReason).toBe('max_tokens');
    expect(sMax.variables.truncatedToolCall).toBe(true);
    expect(sMax.isTerminal).toBe(false);

    // Unsafe path: running the partial tool_use block explains why it is unsafe
    const unsafe = stepMachine('agentic_loop', sMax, 'inject_run_truncated_tool', 3);
    expect(unsafe.currentState).toBe('truncated_tool_violation');
    expect(unsafe.isTerminal).toBe(true);
    expect(unsafe.passed).toBe(false);
    expect(unsafe.trace.at(-1)?.outcome).toBe('bad_result');
    expect(unsafe.trace.at(-1)?.detail.toLowerCase()).toContain('max_tokens');

    // Recovery 1: raising max_tokens and re-sending recovers cleanly
    const r1 = stepMachine('agentic_loop', sMax, 'raise_max_tokens_retry', 4);
    expect(r1.currentState).toBe('awaiting_model');
    expect(r1.variables.truncatedToolCall).toBe(false);
    const r1Done = stepMachine('agentic_loop', r1, 'model_returns_end_turn', 5);
    expect(r1Done.currentState).toBe('completed');
    expect(r1Done.isTerminal).toBe(true);
    expect(r1Done.passed).toBe(true);

    // Recovery 2: asking Claude again without running the partial call recovers cleanly
    const r2 = stepMachine('agentic_loop', sMax, 'ask_again_without_running', 6);
    expect(r2.currentState).toBe('awaiting_model');
    expect(r2.variables.truncatedToolCall).toBe(false);
    const r2Done = stepMachine('agentic_loop', r2, 'model_returns_end_turn', 7);
    expect(r2Done.currentState).toBe('completed');
    expect(r2Done.isTerminal).toBe(true);
    expect(r2Done.passed).toBe(true);
  });

  it('agentic_loop: repeated tool failure hits retry cap and ends with stop or handover (never an endless loop)', () => {
    const start = createInitialSimulationMachineState('agentic_loop');
    const s1 = stepMachine('agentic_loop', start, 'send_user_request', 1);
    const s2 = stepMachine('agentic_loop', s1, 'model_returns_tool_use', 2);

    // 1st failure -> tool_error_reported
    const err1 = stepMachine('agentic_loop', s2, 'inject_tool_error', 3);
    expect(err1.currentState).toBe('tool_error_reported');
    expect(err1.variables.consecutiveToolErrors).toBe(1);

    // Retry -> tool_use_requested (consecutiveToolErrors preserved)
    const retry1 = stepMachine('agentic_loop', err1, 'model_retries_with_fixed_args', 4);
    expect(retry1.currentState).toBe('tool_use_requested');
    expect(retry1.variables.consecutiveToolErrors).toBe(1);

    // 2nd consecutive failure -> repeated_tool_error (cannot loop back to retrying!)
    const err2 = stepMachine('agentic_loop', retry1, 'inject_tool_error', 5);
    expect(err2.currentState).toBe('repeated_tool_error');
    expect(err2.variables.consecutiveToolErrors).toBe(2);
    expect(err2.isTerminal).toBe(false);
    const repeatedEventIds = err2.availableEvents.map((e) => e.id);
    expect(repeatedEventIds).toEqual([
      'stop_after_repeated_errors',
      'escalate_repeated_tool_error',
    ]);
    expect(repeatedEventIds).not.toContain('model_retries_with_fixed_args');

    // Choice 1: stop with end_turn
    const stopped = stepMachine('agentic_loop', err2, 'stop_after_repeated_errors', 6);
    expect(stopped.currentState).toBe('completed');
    expect(stopped.isTerminal).toBe(true);
    expect(stopped.passed).toBe(true);

    // Choice 2: hand off to a human
    const handedOff = stepMachine('agentic_loop', err2, 'escalate_repeated_tool_error', 7);
    expect(handedOff.currentState).toBe('escalated_to_human');
    expect(handedOff.isTerminal).toBe(true);
    expect(handedOff.passed).toBe(true);
    expect(handedOff.variables.handedOff).toBe(true);
  });

  it('validation_retry: misread charge repairs once (passing or escalating) while waived fee goes straight to a person', () => {
    const initialVars = {
      companyName: 'Helios Freight Logistics',
      manifestId: 'mfst_7419',
      maxRetries: 1,
      declaredTotalUsd: 18450,
      computedLineSumUsd: 17950,
    };
    const start = createInitialSimulationMachineState('validation_retry', {
      variables: initialVars,
    });
    const validating = stepMachine('validation_retry', start, 'generate_candidate', 1, initialVars);

    // Misread $700 branch
    const misread = stepMachine(
      'validation_retry',
      validating,
      'inject_misread_charge',
      2,
      initialVars
    );
    expect(misread.currentState).toBe('misread_total_mismatch');
    expect(misread.isTerminal).toBe(false);
    expect(misread.trace.at(-1)?.outcome).toBe('check_error');
    expect(misread.trace.at(-1)?.passed).toBe(true);
    expect(misread.availableEvents.map((e) => e.id)).toEqual([
      'repair_semantic_with_difference',
      'escalate_to_person',
    ]);

    // Path A: repair once with the $500 difference -> passes!
    const repairing = stepMachine(
      'validation_retry',
      misread,
      'repair_semantic_with_difference',
      3,
      initialVars
    );
    expect(repairing.currentState).toBe('misread_retrying_once');
    expect(String(repairing.variables.feedbackSent)).toContain('$500');
    const repaired = stepMachine(
      'validation_retry',
      repairing,
      'semantic_repair_succeeds',
      4,
      initialVars
    );
    expect(repaired.currentState).toBe('accepted');
    expect(repaired.isTerminal).toBe(true);
    expect(repaired.passed).toBe(true);
    expect(repaired.variables.semanticValid).toBe(true);

    // Path B: repair once -> totals still disagree -> routed to a person (passes, NOT sourceContradiction)
    const repairEsc = stepMachine(
      'validation_retry',
      repairing,
      'semantic_repair_fails_escalate',
      5,
      initialVars
    );
    expect(repairEsc.currentState).toBe('fallback_emitted');
    expect(repairEsc.isTerminal).toBe(true);
    expect(repairEsc.passed).toBe(true);
    expect(repairEsc.variables.fallbackEmitted).toBe(true);
    expect(repairEsc.variables.sourceContradiction).toBe(false);

    // Path C: waived fee (source contradicts itself) -> goes straight to a person!
    const feeMismatch = stepMachine(
      'validation_retry',
      validating,
      'inject_waived_fee',
      6,
      initialVars
    );
    expect(feeMismatch.currentState).toBe('waived_fee_mismatch');
    expect(feeMismatch.variables.sourceContradiction).toBe(true);
    const directEsc = stepMachine(
      'validation_retry',
      feeMismatch,
      'escalate_contradictory_source',
      7,
      initialVars
    );
    expect(directEsc.currentState).toBe('fallback_emitted');
    expect(directEsc.isTerminal).toBe(true);
    expect(directEsc.passed).toBe(true);
    expect(directEsc.variables.sourceContradiction).toBe(true);

    // Dynamic numbers formatting check for Tutor-built validation_retry simulations
    const customVars = { declaredTotalUsd: 5200, computedLineSumUsd: 4900 };
    const cStart = createInitialSimulationMachineState('validation_retry', {
      variables: customVars,
    });
    const cVal = stepMachine('validation_retry', cStart, 'generate_candidate', 10, customVars);
    const cMis = stepMachine('validation_retry', cVal, 'inject_misread_charge', 11, customVars);
    expect(cMis.currentStateLabel).toContain('$4,900');
    expect(cMis.currentStateLabel).toContain('$5,200');
    expect(cMis.availableEvents[0].label).toContain('$300');
  });

  it('validation_retry: shown totals always agree with the result of the total check', () => {
    const vars = { declaredTotalUsd: 18450, computedLineSumUsd: 17950 };
    const html = (machine: SimulationMachineState) =>
      renderSimSurfaceHtml(
        compileSimulationLabSurface({
          surfaceId: 'sim_totals',
          archetype: 'validation_retry',
          machine,
        }).createSurfaceMessage
      );
    const run = (events: string[], initial: Record<string, unknown> = vars) =>
      events.reduce(
        (machine, event, i) => stepMachine('validation_retry', machine, event, i, initial),
        createInitialSimulationMachineState('validation_retry', { variables: initial })
      );
    const LINE_SUM = 'Computed line sum (USD)';
    /** The amount in the readings panel under one label. */
    const reading = (markup: string, label: string) =>
      markup.split(`>${label}</dt>`)[1]?.split('</dd>')[0].replace(/<[^>]*>/g, '');

    // Before the total check runs, no line sum is shown.
    expect(html(run([]))).not.toContain(LINE_SUM);
    expect(html(run(['generate_candidate', 'inject_schema_error']))).not.toContain(LINE_SUM);

    const mismatch = run(['generate_candidate', 'inject_misread_charge']);
    expect(mismatch.variables.computedLineSumUsd).toBe(17950);
    expect(reading(html(mismatch), LINE_SUM)).toContain('17,950');

    for (const events of [
      ['generate_candidate', 'validation_passes'],
      ['generate_candidate', 'inject_schema_error', 'retry_succeeds'],
      [
        'generate_candidate',
        'inject_misread_charge',
        'repair_semantic_with_difference',
        'semantic_repair_succeeds',
      ],
    ]) {
      const accepted = run(events);
      expect(accepted.currentState).toBe('accepted');
      expect(accepted.variables.computedLineSumUsd).toBe(18450);
      // Runs saved before this fix kept the faulty sum after passing.
      const saved = { ...accepted, variables: { ...accepted.variables, ...vars } };
      expect(reading(html(saved), LINE_SUM)).toContain('18,450');
    }

    const repaired = run([
      'generate_candidate',
      'inject_misread_charge',
      'repair_semantic_with_difference',
      'semantic_repair_succeeds',
    ]);
    expect(repaired.trace.at(-1)?.summary).toContain('$500');

    // Equal totals still give the mismatch path a real difference.
    const equal = run(['generate_candidate', 'inject_misread_charge'], {
      declaredTotalUsd: 5200,
      computedLineSumUsd: 5200,
    });
    expect(equal.trace.at(-1)?.summary).toContain('by $500');
    expect(equal.variables.computedLineSumUsd).toBe(4700);
  });

  it('explains max_tokens as an output limit and an oversized prompt as an input limit', () => {
    const legend = (archetype: SimulationArchetype, events: string[]) =>
      renderSimSurfaceHtml(
        compileSimulationLabSurface({
          surfaceId: 'sim_gloss',
          archetype,
          machine: events.reduce(
            (machine, event, i) => stepMachine(archetype, machine, event, i),
            createInitialSimulationMachineState(archetype)
          ),
        }).createSurfaceMessage
      );
    const cutOff = legend('agentic_loop', ['send_user_request', 'model_returns_max_tokens']);
    expect(cutOff).toContain('reply hit its max_tokens output limit');
    expect(cutOff).not.toContain('prompt above input limit');
    const tooLong = legend('context_compaction', [
      'append_verbose_tool_outputs',
      'append_verbose_tool_outputs',
    ]);
    expect(tooLong).toContain('prompt above input limit');
    expect(tooLong).not.toContain('max_tokens output limit');
  });

  it('context_compaction: shows before and after summary text so Learner can spot exact missing figures after careless compaction', () => {
    const compiled = compileSimulationLabSurface({
      surfaceId: 'sim_compaction_ui',
      archetype: 'context_compaction',
    });

    const initHtml = renderSimSurfaceHtml(compiled.createSurfaceMessage);
    expect(initHtml).toContain('data-testid="simulation-summary-comparison"');
    expect(initHtml).toContain('Before compaction');
    expect(initHtml).toContain('After compaction');
    expect(initHtml).toContain('ord_9042');
    expect(initHtml).toContain('$640');
    expect(initHtml).toContain('$500');

    // Step to threshold_exceeded -> run inject_lossy_summary
    const initMachine = compiled.state.machine as SimulationMachineState;
    const overBudget = stepMachine('context_compaction', initMachine, 'append_verbose_tool_outputs', 1);
    const lossy = stepMachine('context_compaction', overBudget, 'inject_lossy_summary', 2);

    const beforeText = String(lossy.variables.summaryBefore);
    const afterText = String(lossy.variables.summaryAfter);
    expect(beforeText).toContain('ord_9042');
    expect(beforeText).toContain('cust_4821');
    expect(beforeText).toContain('$640');
    expect(beforeText).toContain('$500');
    expect(afterText).not.toContain('ord_9042');
    expect(afterText).not.toContain('cust_4821');
    expect(afterText).not.toContain('$640');
    expect(afterText).not.toContain('$500');

    const lossySurface = compileSimulationLabSurface({
      surfaceId: 'sim_compaction_lossy',
      archetype: 'context_compaction',
      machine: lossy,
    });
    const lossyHtml = renderSimSurfaceHtml(lossySurface.createSurfaceMessage);
    expect(lossyHtml).toContain('data-testid="simulation-summary-before"');
    expect(lossyHtml).toContain('data-testid="simulation-summary-after"');
    expect(lossyHtml).toContain(afterText);

    // Clean compaction preserves all exact figures verbatim in summaryAfter
    const clean = stepMachine('context_compaction', overBudget, 'compact_preserve_prefix', 3);
    const cleanAfter = String(clean.variables.summaryAfter);
    expect(cleanAfter).toContain('ord_9042');
    expect(cleanAfter).toContain('cust_4821');
    expect(cleanAfter).toContain('$640');
    expect(cleanAfter).toContain('$500');
  });

  it('enforces neutral labels, descriptions, badges and accessible names across ALL 5 archetypes (no spoiler words) and preserves every legacy event ID', () => {
    const spoilerPatterns: Array<{ name: string; re: RegExp }> = [
      { name: 'Inject fault', re: /\binject\s+fault\b/i },
      { name: 'Inject anti-pattern', re: /\binject\s+anti-?pattern\b/i },
      { name: 'vague', re: /\bvague\b/i },
      { name: 'dropping', re: /\bdropping\b/i },
      { name: 'wrong math', re: /\bwrong\s+math\b/i },
      { name: 'safe fallback', re: /\bsafe\s+fallback\b/i },
      { name: 'good/bad verdict', re: /\b(?:good|bad|unsafe|violation|succeeds)\b/i },
    ];

    const allEventIdsByArchetype: Record<SimulationArchetype, Set<string>> = {
      agentic_loop: new Set(),
      hook_lifecycle: new Set(),
      tool_choice_router: new Set(),
      context_compaction: new Set(),
      validation_retry: new Set(),
    };

    for (const archetype of ALL_SIMULATION_ARCHETYPES) {
      const table = SIMULATION_ARCHETYPE_TABLES[archetype];
      for (const [stateId, spec] of Object.entries(table.states)) {
        for (const tr of spec.transitions) {
          allEventIdsByArchetype[archetype].add(tr.event);
          for (const pat of spoilerPatterns) {
            for (const text of [tr.label, tr.description]) {
              expect(
                pat.re.test(text),
                `${archetype}.${stateId} event "${tr.event}" text "${text}" leaks outcome via "${pat.name}"`
              ).toBe(false);
            }
          }
        }
      }

      // On screen, in every state: each choice's accessible name is its label plus "Step" or
      // "Branch", and a fault carries the badge of an ordinary step
      for (const [stateId, machine] of discoverReachableMachines(archetype)) {
        if (machine.isTerminal) continue;
        const html = renderSimSurfaceHtml(
          compileSimulationLabSurface({
            surfaceId: `sim_neutral_${archetype}_${stateId}`,
            archetype,
            machine,
          }).createSurfaceMessage
        );
        // The refund lab shows its rules form instead of choices
        if (archetype === 'hook_lifecycle') {
          expect(html).not.toContain('data-event-kind');
          continue;
        }
        const textOf = (id: string) =>
          html
            .match(new RegExp(`<span id="${id}"[^>]*>([\\s\\S]*?)</span>(?=<span|</span>)`))![1]
            .replace(/<[^>]+>/g, '')
            .replace(/&quot;/g, '"')
            .replace(/&gt;/g, '>')
            .replace(/&#x27;/g, "'")
            .replace(/&amp;/g, '&');
        const names = [...html.matchAll(/aria-labelledby="([^" ]+-label) ([^" ]+-kind)"/g)].map(
          ([, labelId, kindId]) => `${textOf(labelId)} ${textOf(kindId)}`
        );
        expect(names.sort(), `${archetype}.${stateId}`).toEqual(
          machine.availableEvents
            .map((ev) => `${ev.label} ${ev.kind === 'branch' ? 'Branch' : 'Step'}`)
            .sort()
        );
      }
    }

    // Backwards compatibility: every pre-#108 event ID still exists
    const legacyEvents: Record<SimulationArchetype, string[]> = {
      agentic_loop: [
        'send_user_request',
        'model_returns_tool_use',
        'model_returns_end_turn',
        'inject_parse_text_antipattern',
        'execute_tool_success',
        'inject_tool_error',
        'model_retries_with_fixed_args',
        'model_reports_error_end_turn',
      ],
      hook_lifecycle: [
        'verify_customer_identity',
        'inject_skip_identity_gate',
        'normalize_order_post_tool_use',
        'inject_bypass_post_tool_use',
        'enforce_pretooluse_deny',
        'inject_prompt_only_refund',
        'emit_structured_handoff',
        'inject_incomplete_handoff',
      ],
      tool_choice_router: [
        'select_auto',
        'select_any',
        'select_forced_tool',
        'select_none',
        'complete_auto_dispatch',
        'confirm_guaranteed_tool',
        'confirm_forced_schema',
        'inject_thinking_conflict',
      ],
      context_compaction: [
        'append_verbose_tool_outputs',
        'compact_preserve_prefix',
        'inject_mutate_system_prefix',
        'inject_lossy_summary',
        'inject_overwrite_saved_history',
        'resume_grounded_turn',
      ],
      validation_retry: [
        'generate_candidate',
        'validation_passes',
        'inject_schema_error',
        'inject_misread_charge',
        'inject_waived_fee',
        'retry_succeeds',
        'retry_fails_fallback',
      ],
    };

    for (const archetype of ALL_SIMULATION_ARCHETYPES) {
      for (const evId of legacyEvents[archetype]) {
        expect(
          allEventIdsByArchetype[archetype].has(evId),
          `Legacy event "${evId}" missing from ${archetype}`
        ).toBe(true);
      }
    }
  });

  it('hides refund-lab "Enforced" / "Warning only" / "Prompt only" badges until Check rules, then reveals them and hides again on Reset', () => {
    const compiled = compileSimulationLabSurface({
      surfaceId: 'sim_refund_badges',
      archetype: 'hook_lifecycle',
      config: DEFAULT_SIMULATION_CONFIG,
    });

    // 1. Before Check rules: NO enforcement badges on the 3 refund radio cards
    const beforeHtml = renderSimSurfaceHtml(compiled.createSurfaceMessage);
    expect(beforeHtml).not.toContain('>Enforced<');
    expect(beforeHtml).not.toContain('>Warning only<');
    // Note: "Prompt only" appears as the radio option's label text, NOT as a rounded-full pill badge
    expect(beforeHtml).not.toMatch(/rounded-full[^>]*>Prompt only<\/span>/);
    expect(beforeHtml).not.toMatch(/rounded-full[^>]*>Enforced<\/span>/);
    expect(beforeHtml).not.toMatch(/rounded-full[^>]*>Warning only<\/span>/);

    // 2. After Check rules: badges appear
    const checked = executeDeclarativeSimulationStep({
      archetype: 'hook_lifecycle',
      currentMachine: compiled.state.machine as SimulationMachineState,
      currentConfig: DEFAULT_SIMULATION_CONFIG,
      args: { action: 'run_config', config: DEFAULT_SIMULATION_CONFIG },
      submissionId: 'sub_refund_check_1',
      nowIso: NOW_ISO,
    });
    const afterSurface = compileSimulationLabSurface({
      surfaceId: 'sim_refund_badges',
      archetype: 'hook_lifecycle',
      config: checked.config,
      machine: checked.machine,
      lastRun: checked.lastRun,
    });
    const afterHtml = renderSimSurfaceHtml(afterSurface.createSurfaceMessage);
    expect(afterHtml).toMatch(/rounded-full[^>]*>Enforced<\/span>/);
    expect(afterHtml).toMatch(/rounded-full[^>]*>Warning only<\/span>/);
    expect(afterHtml).toMatch(/rounded-full[^>]*>Prompt only<\/span>/);

    // 3. After Reset: lastRun is null and badges hide again
    const reset = executeDeclarativeSimulationStep({
      archetype: 'hook_lifecycle',
      currentMachine: checked.machine,
      currentConfig: checked.config,
      initialConfig: DEFAULT_SIMULATION_CONFIG,
      currentLastRun: checked.lastRun,
      args: { action: 'reset' },
      submissionId: 'sub_refund_reset_1',
      nowIso: NOW_ISO,
    });
    expect(reset.lastRun).toBeNull();
    const resetSurface = compileSimulationLabSurface({
      surfaceId: 'sim_refund_badges',
      archetype: 'hook_lifecycle',
      config: reset.config,
      machine: reset.machine,
      lastRun: reset.lastRun,
    });
    const resetHtml = renderSimSurfaceHtml(resetSurface.createSurfaceMessage);
    expect(resetHtml).not.toMatch(/rounded-full[^>]*>Enforced<\/span>/);
    expect(resetHtml).not.toMatch(/rounded-full[^>]*>Warning only<\/span>/);
    expect(resetHtml).not.toMatch(/rounded-full[^>]*>Prompt only<\/span>/);
  });

  it('keeps #100 choice-type header row removed and keeps Lessons 1.1.2, 2.1.2, 4.2.3, and 5.1.2 synced with on-screen simulator labels (#93)', () => {
    // 1. Verify #100: no separate type-label legend row sits above simulator choices
    for (const archetype of ['agentic_loop', 'tool_choice_router', 'context_compaction', 'validation_retry'] as const) {
      const compiled = compileSimulationLabSurface({
        surfaceId: `sim_nolegend_${archetype}`,
        archetype,
      });
      const html = renderSimSurfaceHtml(compiled.createSurfaceMessage);
      expect(html).not.toContain('data-testid="simulation-choice-legend"');
      expect(html).toContain('What happens next?');
      expect(html).toContain('Run event');
    }

    // 2. Verify Lessons 1.1.2, 2.1.2, 4.2.3, 5.1.2 match on-screen labels & pass #93 rules
    const lessonChecks: Array<{
      file: string;
      archetype: SimulationArchetype;
      requiredPhrasesInLesson: string[];
      requiredLiveLabels?: string[];
    }> = [
      {
        file: 'content/lessons/domain-1/topic-1-1-lesson-2.yaml',
        archetype: 'agentic_loop',
        // Step 1 uses the simulator with open-ended prediction copy; Steps 3 & 4 now use What-if Labs (#173).
        requiredPhrasesInLesson: [],
        requiredLiveLabels: [
          'Send user request',
          'Model returns stop_reason: "tool_use"',
          'Execute tool and append tool_result',
          'Model returns stop_reason: "end_turn"',
          'Return tool error (is_error: true)',
          'Model adjusts arguments and retries tool_use',
          'Stop retrying and explain the failure',
          'Hand off to a human with error details',
          'Stop loop by scanning reply text for "DONE"',
          'Model returns stop_reason: "max_tokens" mid-tool-call',
          'Run the partial tool_use request as-is',
          'Raise max_tokens and re-send the turn',
        ],
      },
      {
        file: 'content/lessons/domain-2/topic-2-1-lesson-2.yaml',
        archetype: 'tool_choice_router',
        requiredPhrasesInLesson: [
          'Set tool_choice: { type: "any" }',
          'Set tool_choice: { type: "tool", name: "extract_invoice" }',
          'Enable manual extended thinking with forced tool_choice',
          'Set tool_choice: { type: "auto" }',
        ],
      },
      {
        file: 'content/lessons/domain-4/topic-4-2-lesson-3.yaml',
        archetype: 'validation_retry',
        // Spec 4 (#179) replaced Steps 3 & 4 with What-if and Request Labs; keep live table label coverage for "Show me another way".
        requiredPhrasesInLesson: [],
        requiredLiveLabels: [
          'Generate structured JSON candidate',
          'Claude reads $700 where the manifest prints $1,200',
          'Claude leaves out the $500 storage fee stamped waived',
          'Send the $500 difference back for 1 repair',
          'Route to a person',
          'Candidate omits a required field or enum value',
          'Retry 1 still fails schema',
        ],
      },
      {
        file: 'content/lessons/domain-5/topic-5-1-lesson-2.yaml',
        archetype: 'context_compaction',
        requiredPhrasesInLesson: [
          'Append verbose tool outputs',
          'Summarize older turns in short free-form prose',
          'Add live timestamp to the start of the system prompt',
          'Compact prompt only with structured case facts',
        ],
      },
    ];

    const forbiddenRawNames = [
      'promptTokens',
      'budgetTokens',
      'exactNumbersPreserved',
      'prefixCacheHit',
      'savedHistoryIntact',
      'awaiting_model',
    ];

    for (const check of lessonChecks) {
      const raw = fs.readFileSync(path.join(REPO_ROOT, check.file), 'utf8');
      const doc = parseYaml(raw) as {
        teaching_beats: Array<{
          beat_id: string;
          asset_ids: string[];
          learner: { try_it: string; opener: string; starters: string[] };
        }>;
      };

      const simBeats = doc.teaching_beats.filter((b) =>
        b.asset_ids.some((id) => id.includes('_sim') || id.includes('_lab'))
      );
      expect(simBeats.length).toBeGreaterThan(0);

      const combinedLearnerText = simBeats
        .map((b) => [b.learner.try_it, b.learner.opener, ...(b.learner.starters ?? [])].join('\n'))
        .join('\n');

      // #93 check: no "click Next" or "expand Details" or raw internal variable names
      expect(combinedLearnerText).not.toMatch(/\bclick\s+Next\b/i);
      expect(combinedLearnerText).not.toMatch(/\bexpand\s+Details\b/i);
      for (const rawName of forbiddenRawNames) {
        expect(
          combinedLearnerText,
          `${check.file} simulator copy must not expose raw field "${rawName}"`
        ).not.toContain(rawName);
      }

      // Every event label named in the lesson must exist verbatim in SIMULATION_ARCHETYPE_TABLES
      const table = SIMULATION_ARCHETYPE_TABLES[check.archetype];
      const liveLabels = new Set(
        Object.values(table.states).flatMap((s) => s.transitions.map((t) => t.label))
      );
      for (const label of check.requiredLiveLabels ?? []) {
        expect(
          liveLabels.has(label),
          `${check.archetype} table missing live label "${label}" that ${check.file} relies on`
        ).toBe(true);
      }
      for (const phrase of check.requiredPhrasesInLesson) {
        expect(
          liveLabels.has(phrase),
          `${check.archetype} table missing live label "${phrase}" referenced by ${check.file}`
        ).toBe(true);
        expect(
          combinedLearnerText,
          `${check.file} should reference live label "${phrase}"`
        ).toContain(phrase);
      }
    }
  });

  it('preserves backwards compatibility for legacy saved runs, learner notes, and Tutor-built simulations', () => {
    // 1. Legacy saved agentic_loop state (from pre-#108 DB snapshot missing new variables)
    const legacyLoopMachine: SimulationMachineState = {
      archetype: 'agentic_loop',
      tableVersion: '1.0.0',
      currentState: 'tool_use_requested',
      currentStateLabel: 'Tool invocation requested',
      isTerminal: false,
      stepCount: 2,
      availableEvents: [
        {
          id: 'execute_tool_success',
          label: 'Execute tool & append tool_result',
          kind: 'normal',
          description: 'Legacy description',
        },
        {
          id: 'inject_tool_error',
          label: 'Inject tool error (is_error: true)',
          kind: 'fault',
          description: 'Legacy description',
        },
      ],
      variables: {
        stopReason: 'tool_use',
        iterations: 1,
        maxIterations: 6,
        toolResultsAppended: 0,
        antiPatternDetected: false,
      },
      verdict: 'Step 2: legacy verdict',
      passed: false,
      trace: [],
      lastSubmissionId: 'sub_legacy_loop',
    };

    // Steps forward cleanly even without consecutiveToolErrors/maxToolRetries
    const afterLegacyErr1 = stepMachine('agentic_loop', legacyLoopMachine, 'inject_tool_error', 1);
    expect(afterLegacyErr1.currentState).toBe('tool_error_reported');
    expect(afterLegacyErr1.variables.consecutiveToolErrors).toBe(1);

    // 2. Legacy saved context_compaction state (without summaryBefore / summaryAfter) renders & resets cleanly
    const legacyCompactionMachine: SimulationMachineState = {
      archetype: 'context_compaction',
      tableVersion: '1.0.0',
      currentState: 'threshold_exceeded',
      currentStateLabel: 'Input budget exceeded (34,400 > 32,768 tokens)',
      isTerminal: false,
      stepCount: 1,
      availableEvents: [],
      variables: {
        promptTokens: 34_400,
        budgetTokens: 32_768,
        prefixCacheHit: true,
        exactNumbersPreserved: true,
        savedHistoryIntact: true,
      },
      verdict: 'Step 1: legacy',
      passed: false,
      trace: [],
      lastSubmissionId: 'sub_legacy_comp',
    };
    const legacySurface = compileSimulationLabSurface({
      surfaceId: 'sim_legacy_comp',
      archetype: 'context_compaction',
      machine: legacyCompactionMachine,
      notes: 'Preserved learner notes from earlier session',
    });
    const legacyHtml = renderSimSurfaceHtml(legacySurface.createSurfaceMessage);
    expect(legacyHtml).toContain('Preserved learner notes from earlier session');
    expect(legacyHtml).not.toContain('data-testid="simulation-summary-comparison"');

    const resetLegacy = executeDeclarativeSimulationStep({
      archetype: 'context_compaction',
      currentMachine: legacyCompactionMachine,
      args: { action: 'reset' },
      submissionId: 'sub_legacy_comp_reset',
      nowIso: NOW_ISO,
    });
    expect(typeof resetLegacy.machine.variables.summaryBefore).toBe('string');
    expect(resetLegacy.machine.variables.summaryAfter).toBeNull();

    // 3. Tutor-built simulations compile cleanly for all 5 archetypes
    for (const archetype of ALL_SIMULATION_ARCHETYPES) {
      const tutorSurface = compileSimulationLabSurface({
        surfaceId: `tutor_sim_${archetype}`,
        useStagePrefix: true,
        archetype,
        title: `Tutor custom ${archetype}`,
        scenarioSummary: 'Custom tutor walkthrough scenario.',
        notes: 'Saved tutor lab note',
      });
      const html = renderSimSurfaceHtml(tutorSurface.createSurfaceMessage);
      expect(html).toContain('Saved tutor lab note');
    }
  });
});
