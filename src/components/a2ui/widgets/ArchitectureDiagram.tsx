'use client';

import { useMemo, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { ArrowDown, ArrowRight, MessageSquare, Undo2 } from 'lucide-react';
import type { ArchitectureLayout } from '@/lib/contracts';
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
} from './shared';

interface FlowNode {
  id: string;
  label: string;
  role: string;
  detail: string;
}

interface FlowEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  kind: string;
  detail: string;
}

const ROLE_NAMES: Record<string, string> = {
  user: 'User',
  customer: 'User',
  agent: 'Agent',
  subagent: 'Subagent',
  hook: 'Hook',
  tool: 'Tool',
  human: 'Human reviewer',
  policy: 'Policy',
  output: 'Output',
  artifact: 'Artifact',
  service: 'Service',
  pipeline: 'Pipeline',
  session: 'Session',
};

const OUTCOMES: Record<string, { word: string; said: RegExp; className: string }> = {
  allow: { word: 'Allowed', said: /allow/i, className: 'text-ok' },
  deny: { word: 'Denied', said: /den(y|ied|ies)|block/i, className: 'text-bad' },
  normalize: { word: 'Normalized', said: /normaliz/i, className: 'text-accent' },
  escalate: { word: 'Escalated', said: /escalat/i, className: 'text-warn' },
};

function readNode(raw: unknown, index: number): FlowNode {
  const n: Record<string, unknown> = isRecord(raw) ? raw : { label: String(raw) };
  const id = typeof n.id === 'string' ? n.id : `node_${index}`;
  const role = typeof n.kind === 'string' ? n.kind : typeof n.role === 'string' ? n.role : '';
  return {
    id,
    label: String(n.label ?? n.title ?? id),
    role: ROLE_NAMES[role.toLowerCase()] ?? role,
    detail:
      typeof n.detail === 'string'
        ? n.detail
        : typeof n.description === 'string'
          ? n.description
          : '',
  };
}

function readEdge(raw: unknown, index: number): FlowEdge {
  const e: Record<string, unknown> = isRecord(raw) ? raw : {};
  const from = String(e.from ?? '?');
  const to = String(e.to ?? '?');
  return {
    id: typeof e.id === 'string' && e.id ? e.id : `edge_${index}_${from}_${to}`,
    from,
    to,
    label: String(e.label ?? e.condition ?? ''),
    kind: String(e.kind ?? 'data'),
    detail: typeof e.detail === 'string' ? e.detail : '',
  };
}

export function orderFlow(ids: string[], edges: { from: string; to: string }[]): number[] {
  const leadsTo = (from: number, to: number) =>
    from !== to && edges.some((e) => e.from === ids[from] && e.to === ids[to]);

  const placed: number[] = [];
  let waiting = ids.map((_, i) => i);
  while (waiting.length > 0) {
    const next =
      waiting.find((i) => !waiting.some((j) => leadsTo(j, i))) ??
      waiting.find((i) => placed.some((j) => leadsTo(j, i))) ??
      waiting[0];
    placed.push(next);
    waiting = waiting.filter((i) => i !== next);
  }
  return placed;
}

export function computeDagLayers(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[][] {
  if (nodes.length === 0) return [];
  const orderedIndices = orderFlow(
    nodes.map((n) => n.id),
    edges
  );
  const depthById = new Map<string, number>();
  for (const idx of orderedIndices) {
    const node = nodes[idx];
    const incoming = edges.filter((e) => e.to === node.id && e.from !== node.id);
    let depth = 0;
    for (const e of incoming) {
      const parentDepth = depthById.get(e.from);
      if (parentDepth !== undefined) {
        depth = Math.max(depth, parentDepth + 1);
      }
    }
    depthById.set(node.id, depth);
  }

  // Post-loop synthesis / output depth adjustment:
  // If a hub node receives back-edge(s) from deeper workers BEFORE a forward edge to a
  // downstream node that does NOT return to that hub, place the downstream node below
  // the returning workers so outputs don't collide in the same peer layer as workers.
  const backEdgesByTarget = new Map<string, Array<{ from: string; fromDepth: number; edgeIdx: number }>>();
  const backEdgePairs = new Set<string>();
  edges.forEach((e, edgeIdx) => {
    if (e.from === e.to) return;
    const fromD = depthById.get(e.from);
    const toD = depthById.get(e.to);
    if (fromD !== undefined && toD !== undefined && fromD >= toD) {
      backEdgePairs.add(`${e.from}->${e.to}`);
      const list = backEdgesByTarget.get(e.to) ?? [];
      list.push({ from: e.from, fromDepth: fromD, edgeIdx });
      backEdgesByTarget.set(e.to, list);
    }
  });

  if (backEdgesByTarget.size > 0) {
    let changed = true;
    let passes = 0;
    while (changed && passes < nodes.length + 2) {
      changed = false;
      passes += 1;
      edges.forEach((e, edgeIdx) => {
        if (e.from === e.to) return;
        const fromD = depthById.get(e.from);
        const toD = depthById.get(e.to);
        if (fromD === undefined || toD === undefined || fromD >= toD) return;

        let minNextDepth = fromD + 1;
        const hubReturns = backEdgesByTarget.get(e.from);
        if (hubReturns && !backEdgePairs.has(`${e.to}->${e.from}`)) {
          for (const ret of hubReturns) {
            if (ret.edgeIdx < edgeIdx) {
              const currentRetDepth = depthById.get(ret.from) ?? ret.fromDepth;
              minNextDepth = Math.max(minNextDepth, currentRetDepth + 1);
            }
          }
        }
        if (minNextDepth > toD) {
          depthById.set(e.to, minNextDepth);
          changed = true;
        }
      });
    }
  }

  const layers: FlowNode[][] = [];
  for (const idx of orderedIndices) {
    const node = nodes[idx];
    const d = depthById.get(node.id) ?? 0;
    if (!layers[d]) layers[d] = [];
    layers[d].push(node);
  }
  return layers.filter((layer) => layer.length > 0);
}

function EdgeLabel({ edge }: { edge: FlowEdge }) {
  const outcome = OUTCOMES[edge.kind];
  if (!outcome) {
    return edge.label ? (
      <span className="text-ink-muted">
        <InlineText text={edge.label} />
      </span>
    ) : null;
  }
  const text = !edge.label
    ? outcome.word
    : outcome.said.test(edge.label)
      ? edge.label
      : `${outcome.word}: ${edge.label}`;
  return (
    <span className={outcome.className}>
      <InlineText text={text} />
    </span>
  );
}

export function buildArchitectureAskTutorPrompt(
  params:
    | {
        kind: 'node';
        title: string;
        hideHeader: boolean;
        label: string;
        role?: string;
      }
    | {
        kind: 'message';
        title: string;
        hideHeader: boolean;
        fromLabel: string;
        toLabel: string;
        label?: string;
      }
): string {
  if (params.kind === 'node') {
    const suffix = `the role of ${params.label}${params.role ? ` (${params.role})` : ''} and how it fits into this flow.`;
    return params.hideHeader ? `Explain ${suffix}` : `In "${params.title}", explain ${suffix}`;
  }
  const suffix = `the step from ${params.fromLabel} to ${params.toLabel}${params.label ? ` ("${params.label}")` : ''} and why it happens here.`;
  return params.hideHeader ? `Explain ${suffix}` : `In "${params.title}", explain ${suffix}`;
}

export function ArchitectureDiagramView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const hideHeader = Boolean(callbacks.hideHeader);
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'stage_architecture_diagram';
  const statePath = resolveStatePath(props.statePath, '/architectureDiagram');

  const diagState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Architecture Diagram');
  const subtitle = resolveTextProp(context, props.subtitle, '');

  const rawLayout =
    typeof diagState?.layout === 'string'
      ? diagState.layout
      : typeof props.layout === 'string'
        ? props.layout
        : 'dag_tb';
  const layout: ArchitectureLayout =
    rawLayout === 'dag_tb' || rawLayout === 'sequence' || rawLayout === 'dag_lr'
      ? rawLayout
      : 'dag_tb';

  const nodes = useMemo(
    () =>
      Array.isArray(diagState?.nodes)
        ? diagState.nodes.map(readNode)
        : Array.isArray(diagState?.participants)
          ? diagState.participants.map(readNode)
          : [],
    [diagState?.nodes, diagState?.participants]
  );

  const edges = useMemo(
    () =>
      Array.isArray(diagState?.edges)
        ? diagState.edges.map(readEdge)
        : Array.isArray(diagState?.messages)
          ? diagState.messages.map(readEdge)
          : [],
    [diagState?.edges, diagState?.messages]
  );

  const participants = useMemo(
    () =>
      Array.isArray(diagState?.participants)
        ? diagState.participants.map(readNode)
        : nodes,
    [diagState?.participants, nodes]
  );

  const sequenceMessages = useMemo(
    () =>
      Array.isArray(diagState?.messages)
        ? diagState.messages.map(readEdge)
        : edges,
    [diagState?.messages, edges]
  );

  const activeTraceNodeIds = useMemo(
    () =>
      new Set<string>(
        Array.isArray(diagState?.activeTraceNodeIds)
          ? diagState.activeTraceNodeIds.map(String)
          : []
      ),
    [diagState?.activeTraceNodeIds]
  );

  const activeTraceEdgeIds = useMemo(
    () =>
      new Set<string>(
        Array.isArray(diagState?.activeTraceEdgeIds)
          ? diagState.activeTraceEdgeIds.map(String)
          : []
      ),
    [diagState?.activeTraceEdgeIds]
  );

  const [clickedElementId, setClickedElementId] = useState<string | null>(null);

  const nodeById = useMemo(() => {
    const map = new Map<string, FlowNode>();
    for (const n of nodes) map.set(n.id, n);
    for (const p of participants) map.set(p.id, p);
    return map;
  }, [nodes, participants]);

  const dagLayers = useMemo(() => computeDagLayers(nodes, edges), [nodes, edges]);

  const layerIndexById = useMemo(() => {
    const map = new Map<string, number>();
    dagLayers.forEach((layer, idx) => {
      for (const n of layer) map.set(n.id, idx);
    });
    return map;
  }, [dagLayers]);

  const participantIndexById = useMemo(() => {
    const map = new Map<string, number>();
    participants.forEach((p, idx) => map.set(p.id, idx));
    return map;
  }, [participants]);

  // Default to the first active trace node or first box so the single "Ask about this" action is ready immediately.
  const defaultElementId = useMemo(() => {
    const sourceList = layout === 'sequence' ? participants : dagLayers[0] ?? nodes;
    for (const n of nodes) {
      if (activeTraceNodeIds.has(n.id)) return n.id;
    }
    return sourceList[0]?.id ?? nodes[0]?.id ?? null;
  }, [layout, participants, dagLayers, nodes, activeTraceNodeIds]);

  const selectedElementId = useMemo(() => {
    if (clickedElementId) {
      if (
        nodeById.has(clickedElementId) ||
        edges.some((e) => e.id === clickedElementId) ||
        sequenceMessages.some((m) => m.id === clickedElementId)
      ) {
        return clickedElementId;
      }
    }
    return defaultElementId;
  }, [clickedElementId, nodeById, edges, sequenceMessages, defaultElementId]);

  const selectedNode = selectedElementId ? nodeById.get(selectedElementId) ?? null : null;
  const selectedMessage = selectedElementId
    ? sequenceMessages.find((m) => m.id === selectedElementId) ??
      edges.find((e) => e.id === selectedElementId) ??
      null
    : null;

  const dispatchAskTutor = (prompt: string, eventContext: Record<string, unknown>) => {
    if (callbacks.onAskTutorAboutElement) {
      callbacks.onAskTutorAboutElement(prompt, eventContext);
      return;
    }
    callbacks.onTriggerCheckpoint({
      name: 'ask_tutor_diagram_element',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: makeSubmissionId('arch_ask'),
      context: { ...eventContext, prompt },
    });
  };

  const askTutorAboutSelected = () => {
    if (callbacks.isTutorStreaming) return;
    if (selectedNode) {
      const prompt = buildArchitectureAskTutorPrompt({
        kind: 'node',
        title,
        hideHeader,
        label: selectedNode.label,
        role: selectedNode.role,
      });
      dispatchAskTutor(prompt, {
        surfaceId,
        title,
        elementType: layout === 'sequence' ? 'participant' : 'node',
        elementId: selectedNode.id,
        elementLabel: selectedNode.label,
      });
      return;
    }

    if (selectedMessage) {
      const fromLabel = nodeById.get(selectedMessage.from)?.label ?? selectedMessage.from;
      const toLabel = nodeById.get(selectedMessage.to)?.label ?? selectedMessage.to;
      const elementLabel = `${fromLabel} -> ${toLabel}${selectedMessage.label ? `: ${selectedMessage.label}` : ''}`;
      const prompt = buildArchitectureAskTutorPrompt({
        kind: 'message',
        title,
        hideHeader,
        fromLabel,
        toLabel,
        label: selectedMessage.label,
      });
      dispatchAskTutor(prompt, {
        surfaceId,
        title,
        elementType: 'message',
        elementId: selectedMessage.id,
        elementLabel,
      });
    }
  };

  const regionLabel =
    layout === 'sequence'
      ? 'Sequence diagram'
      : layout === 'dag_tb' || layout === 'dag_lr'
        ? 'Flow diagram'
        : 'Diagram';

  return (
    <div
      className="@container min-w-0 space-y-5"
      data-testid="architecture-diagram-widget"
      data-layout={layout}
      {...(hideHeader ? { role: 'region', 'aria-label': regionLabel } : {})}
    >
      {!hideHeader && (
        <div className="min-w-0 space-y-1.5">
          <h3 className="text-lead leading-snug font-medium break-words text-ink">{title}</h3>
          {subtitle && (
            <p className="max-w-[68ch] text-ui break-words text-ink-muted">
              <InlineText text={subtitle} />
            </p>
          )}
        </div>
      )}

      <TutorNote state={diagState} />

      {/* Sequence layout: participants wrap at top, steps read top-to-bottom as one connected flow */}
      {layout === 'sequence' && participants.length > 0 && (
        <div
          className="panel min-w-0 space-y-4 p-4 sm:p-5"
          data-testid="architecture-sequence-view"
          data-flow-direction="top-to-bottom"
        >
          <div className="flex flex-wrap gap-2 border-b border-line pb-3">
            {participants.map((p) => {
              const isTraceActive = activeTraceNodeIds.has(p.id);
              const isSelected = selectedElementId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={isSelected}
                  data-testid={`arch-node-${p.id}`}
                  data-selected={isSelected ? 'true' : 'false'}
                  data-trace-active={isTraceActive ? 'true' : 'false'}
                  onClick={() => setClickedElementId(p.id)}
                  className={`min-w-0 flex-1 basis-28 rounded-lg border px-3 py-2 text-left text-ui transition-colors ${
                    isSelected
                      ? 'border-accent bg-raised'
                      : isTraceActive
                        ? 'border-accent/60 bg-raised'
                        : 'border-line bg-canvas hover:border-ink-faint'
                  }`}
                >
                  <span className="block font-medium break-words text-ink">
                    <InlineText text={p.label} />
                  </span>
                  {p.role && <span className="block text-note text-ink-faint">{p.role}</span>}
                </button>
              );
            })}
          </div>

          <ol className="space-y-0">
            {sequenceMessages.map((msg, idx) => {
              const fromNode = nodeById.get(msg.from);
              const toNode = nodeById.get(msg.to);
              const fromIdx = participantIndexById.get(msg.from) ?? -1;
              const toIdx = participantIndexById.get(msg.to) ?? -1;
              const isBackEdge = fromIdx >= 0 && toIdx >= 0 && toIdx <= fromIdx;
              const isTraceActive = activeTraceEdgeIds.has(msg.id);
              const isSelected = selectedElementId === msg.id;

              return (
                <li key={msg.id} className="min-w-0">
                  {idx > 0 && (
                    <div className="flex justify-start pl-5" aria-hidden="true">
                      <span className="block h-3 w-px bg-line" />
                    </div>
                  )}
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    data-testid={`arch-message-${msg.id}`}
                    data-edge-direction={isBackEdge ? 'back' : 'forward'}
                    data-selected={isSelected ? 'true' : 'false'}
                    data-trace-active={isTraceActive ? 'true' : 'false'}
                    onClick={() => setClickedElementId(msg.id)}
                    className={`flex w-full min-w-0 items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left text-ui transition-colors ${
                      isBackEdge
                        ? isSelected
                          ? 'border-dashed border-accent bg-raised'
                          : 'border-dashed border-accent/65 bg-raised/70 hover:border-accent'
                        : isSelected
                          ? 'border-accent bg-raised'
                          : isTraceActive
                            ? 'border-accent/60 bg-raised'
                            : 'border-line bg-canvas hover:border-ink-faint'
                    }`}
                  >
                    <span className="mt-0.5 flex shrink-0 items-center gap-1 text-note text-ink-faint tabular-nums">
                      {isBackEdge ? (
                        <Undo2 aria-hidden="true" className="size-3.5 text-accent" />
                      ) : (
                        <ArrowDown aria-hidden="true" className="size-3.5 text-ink-faint" />
                      )}
                      {idx + 1}.
                    </span>
                    <span className="min-w-0 flex-1 space-y-0.5 break-words">
                      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span className="font-medium text-ink">
                          <InlineText text={fromNode?.label ?? msg.from} />
                        </span>
                        <ArrowRight
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-ink-faint"
                        />
                        <span className="font-medium text-ink">
                          <InlineText text={toNode?.label ?? msg.to} />
                        </span>
                        {isBackEdge && (
                          <span className="text-note font-medium text-accent">
                            (returns earlier)
                          </span>
                        )}
                      </span>
                      <span className="block text-note">
                        <EdgeLabel edge={msg} />
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* Flow diagram (all dag_lr & dag_tb): reads top-to-bottom as one connected flow */}
      {layout !== 'sequence' && dagLayers.length > 0 && (
        <div
          className="panel min-w-0 p-4 sm:p-5"
          data-testid="architecture-flow-view"
          data-flow-direction="top-to-bottom"
        >
          <div className="flex min-w-0 flex-col">
            {dagLayers.map((layer, layerIdx) => {
              const nextLayer = dagLayers[layerIdx + 1];
              const nextLayerIds = new Set((nextLayer ?? []).map((n) => n.id));
              const currentLayerIds = new Set(layer.map((n) => n.id));

              // Direct 1->1 single edge between consecutive 1-node layers renders right on the central vertical connector
              const directLayerEdges = nextLayer
                ? edges.filter((e) => currentLayerIds.has(e.from) && nextLayerIds.has(e.to))
                : [];
              const inlineSingleConnector =
                layer.length === 1 && nextLayer?.length === 1 && directLayerEdges.length === 1
                  ? directLayerEdges[0]
                  : null;

              return (
                <div key={layerIdx} className="min-w-0">
                  <div
                    className={
                      layer.length === 1
                        ? 'grid grid-cols-1'
                        : 'grid grid-cols-1 gap-3 @md:grid-cols-2'
                    }
                  >
                    {layer.map((node) => {
                      const isTraceActive = activeTraceNodeIds.has(node.id);
                      const isSelected = selectedElementId === node.id;

                      // Incoming forward edges from earlier layers (shown on box when branching or skipping layers)
                      const incomingForward = edges.filter((e) => {
                        if (e.to !== node.id) return false;
                        const srcLayer = layerIndexById.get(e.from);
                        if (srcLayer === undefined || srcLayer >= layerIdx) return false;
                        // Skip showing duplicate pill if already rendered as the single 1->1 spine connector above
                        const prevLayer = dagLayers[layerIdx - 1];
                        if (
                          layer.length === 1 &&
                          prevLayer?.length === 1 &&
                          srcLayer === layerIdx - 1 &&
                          edges.filter(
                            (x) => x.from === prevLayer[0].id && x.to === node.id
                          ).length === 1
                        ) {
                          return false;
                        }
                        return true;
                      });

                      // Outgoing back-edges going back to an earlier (or same) layer
                      const backEdges = edges.filter((e) => {
                        if (e.from !== node.id) return false;
                        const targetLayer = layerIndexById.get(e.to);
                        return targetLayer !== undefined && targetLayer <= layerIdx;
                      });

                      return (
                        <div key={node.id} className="flex min-w-0 flex-col">
                          {/* Incoming branch/skip forward connector pill(s) */}
                          {incomingForward.length > 0 && (
                            <div className="mb-1.5 flex flex-col items-start gap-1 pl-2">
                              {incomingForward.map((edge) => {
                                const srcLayer = layerIndexById.get(edge.from) ?? 0;
                                const isMultiSource =
                                  dagLayers[srcLayer] && dagLayers[srcLayer].length > 1;
                                const isSkip = srcLayer < layerIdx - 1;
                                const fromLabel = nodeById.get(edge.from)?.label ?? edge.from;
                                const edgeSelected = selectedElementId === edge.id;
                                return (
                                  <button
                                    key={edge.id}
                                    type="button"
                                    aria-pressed={edgeSelected}
                                    data-testid={`arch-edge-${edge.id}`}
                                    data-edge-direction="forward"
                                    data-trace-active={
                                      activeTraceEdgeIds.has(edge.id) ? 'true' : 'false'
                                    }
                                    onClick={() => setClickedElementId(edge.id)}
                                    className={`inline-flex max-w-full items-start gap-1.5 rounded-md border px-2 py-1 text-left text-note transition-colors ${
                                      edgeSelected
                                        ? 'border-accent bg-raised'
                                        : activeTraceEdgeIds.has(edge.id)
                                          ? 'border-accent/60 bg-raised'
                                          : 'border-line bg-surface hover:border-ink-faint'
                                    }`}
                                  >
                                    <ArrowDown
                                      aria-hidden="true"
                                      className="mt-0.5 size-3.5 shrink-0 text-ink-faint"
                                    />
                                    <span className="min-w-0 break-words">
                                      {(isMultiSource || isSkip) && (
                                        <span className="text-ink-faint">
                                          From <InlineText text={fromLabel} />:{' '}
                                        </span>
                                      )}
                                      <EdgeLabel edge={edge} />
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* Selectable Diagram Box (zero per-box "Ask Tutor" button) */}
                          <button
                            type="button"
                            aria-pressed={isSelected}
                            data-testid={`arch-node-${node.id}`}
                            data-selected={isSelected ? 'true' : 'false'}
                            data-trace-active={isTraceActive ? 'true' : 'false'}
                            onClick={() => setClickedElementId(node.id)}
                            className={`w-full min-w-0 rounded-lg border p-3.5 text-left text-ui transition-colors ${
                              isSelected
                                ? 'border-accent bg-raised'
                                : isTraceActive
                                  ? 'border-accent/60 bg-raised'
                                  : 'border-line bg-canvas hover:border-ink-faint'
                            }`}
                          >
                            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                              <span className="font-medium break-words text-ink">
                                <InlineText text={node.label} />
                              </span>
                              {node.role && (
                                <span className="text-note text-ink-faint">{node.role}</span>
                              )}
                            </div>
                            {isTraceActive && (
                              <span className="mt-1 block text-note font-medium text-accent">
                                Highlighted in trace
                              </span>
                            )}
                          </button>

                          {/* Back-edges going back to an earlier box — visibly distinct dashed return style */}
                          {backEdges.length > 0 && (
                            <div className="mt-2 space-y-1.5">
                              {backEdges.map((edge) => {
                                const targetLabel = nodeById.get(edge.to)?.label ?? edge.to;
                                const edgeSelected = selectedElementId === edge.id;
                                return (
                                  <button
                                    key={edge.id}
                                    type="button"
                                    aria-pressed={edgeSelected}
                                    data-testid={`arch-edge-${edge.id}`}
                                    data-edge-direction="back"
                                    data-trace-active={
                                      activeTraceEdgeIds.has(edge.id) ? 'true' : 'false'
                                    }
                                    onClick={() => setClickedElementId(edge.id)}
                                    className={`flex w-full min-w-0 items-start gap-2 rounded-md border border-dashed px-2.5 py-2 text-left text-note transition-colors ${
                                      edgeSelected
                                        ? 'border-accent bg-raised'
                                        : 'border-accent/65 bg-raised/70 hover:border-accent'
                                    }`}
                                  >
                                    <Undo2
                                      aria-hidden="true"
                                      className="mt-0.5 size-3.5 shrink-0 text-accent"
                                    />
                                    <span className="min-w-0 flex-1 break-words">
                                      <span className="font-medium text-accent">
                                        Returns to <InlineText text={targetLabel} />
                                      </span>
                                      {edge.label && (
                                        <span className="block text-ink-muted">
                                          <EdgeLabel edge={edge} />
                                        </span>
                                      )}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Connected vertical downward flow spine to next layer */}
                  {layerIdx < dagLayers.length - 1 && (
                    <div className="flex flex-col items-center py-1">
                      <span aria-hidden="true" className="block h-3 w-px bg-line" />
                      {inlineSingleConnector ? (
                        <button
                          type="button"
                          aria-pressed={selectedElementId === inlineSingleConnector.id}
                          data-testid={`arch-edge-${inlineSingleConnector.id}`}
                          data-edge-direction="forward"
                          data-trace-active={
                            activeTraceEdgeIds.has(inlineSingleConnector.id) ? 'true' : 'false'
                          }
                          onClick={() => setClickedElementId(inlineSingleConnector.id)}
                          className={`inline-flex max-w-full items-center gap-1.5 rounded-md border px-2.5 py-1 text-left text-note transition-colors ${
                            selectedElementId === inlineSingleConnector.id
                              ? 'border-accent bg-raised'
                              : activeTraceEdgeIds.has(inlineSingleConnector.id)
                                ? 'border-accent/60 bg-raised'
                                : 'border-line bg-surface hover:border-ink-faint'
                          }`}
                        >
                          <ArrowDown
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-ink-faint"
                          />
                          <span className="min-w-0 break-words">
                            <EdgeLabel edge={inlineSingleConnector} />
                          </span>
                        </button>
                      ) : (
                        <ArrowDown aria-hidden="true" className="size-4 text-ink-faint" />
                      )}
                      <span aria-hidden="true" className="block h-3 w-px bg-line" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Single Selected-Element Inspector + ONE "Ask about this" Main Button */}
      {(selectedNode || selectedMessage) && (
        <div
          data-testid="architecture-inspector"
          className="panel min-w-0 space-y-3 p-4 text-ui"
        >
          {selectedNode ? (
            <div className="min-w-0 space-y-1">
              <p className="text-note text-ink-faint">
                Selected{selectedNode.role ? ` · ${selectedNode.role}` : ''}
              </p>
              <p className="font-medium break-words text-ink">
                <InlineText text={selectedNode.label} />
              </p>
              {selectedNode.detail && (
                <p className="break-words text-ink-muted">
                  <InlineText text={selectedNode.detail} />
                </p>
              )}
            </div>
          ) : selectedMessage ? (
            <div className="min-w-0 space-y-1">
              <p className="text-note text-ink-faint">Selected step</p>
              <p className="font-medium break-words text-ink">
                <InlineText text={nodeById.get(selectedMessage.from)?.label ?? selectedMessage.from} />{' '}
                →{' '}
                <InlineText text={nodeById.get(selectedMessage.to)?.label ?? selectedMessage.to} />
              </p>
              <p className="break-words text-ink-muted">
                <EdgeLabel edge={selectedMessage} />
              </p>
              {selectedMessage.detail && (
                <p className="text-note break-words text-ink-muted">
                  <InlineText text={selectedMessage.detail} />
                </p>
              )}
            </div>
          ) : null}

          <div className="action-row pt-1">
            <button
              type="button"
              disabled={callbacks.isTutorStreaming}
              onClick={askTutorAboutSelected}
              data-testid="architecture-ask-about-selected"
              className="btn-primary inline-flex items-center gap-2"
            >
              <MessageSquare aria-hidden="true" className="size-4" />
              Ask about this
            </button>
            <span className="text-note text-ink-faint">Select any box above to inspect it.</span>
          </div>
        </div>
      )}

      <Sources indices={diagState?.citations} />
    </div>
  );
}
