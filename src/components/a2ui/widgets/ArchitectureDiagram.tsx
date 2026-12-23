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
  hook: 'Hook',
  tool: 'Tool',
  human: 'Human reviewer',
  policy: 'Policy',
};

const LAYOUT_LABELS: Record<ArchitectureLayout, string> = {
  dag_lr: 'DAG (Left → Right)',
  dag_tb: 'DAG (Top → Bottom)',
  sequence: 'Sequence diagram',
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

function computeDagLayers(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[][] {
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
      <span className="text-ink-faint">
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

export function ArchitectureDiagramView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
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
        : 'dag_lr';
  const layout: ArchitectureLayout =
    rawLayout === 'dag_tb' || rawLayout === 'sequence' || rawLayout === 'dag_lr'
      ? rawLayout
      : 'dag_lr';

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

  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);

  const nodeById = useMemo(() => {
    const map = new Map<string, FlowNode>();
    for (const n of nodes) map.set(n.id, n);
    for (const p of participants) map.set(p.id, p);
    return map;
  }, [nodes, participants]);

  const dagLayers = useMemo(() => computeDagLayers(nodes, edges), [nodes, edges]);

  const selectedNode = selectedElementId ? nodeById.get(selectedElementId) ?? null : null;
  const selectedMessage = selectedElementId
    ? sequenceMessages.find((m) => m.id === selectedElementId) ??
      edges.find((e) => e.id === selectedElementId) ??
      null
    : null;

  const askTutorAboutElement = (params: {
    elementType: 'node' | 'participant' | 'message';
    elementId: string;
    elementLabel: string;
    role?: string;
  }) => {
    const prompt = `In "${title}" (${layout}), explain the role of ${params.elementLabel}${params.role ? ` (${params.role})` : ''} and how it enforces CCA-F architecture guarantees.`;
    const eventContext = {
      surfaceId,
      title,
      layout,
      elementType: params.elementType,
      elementId: params.elementId,
      elementLabel: params.elementLabel,
    };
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

  return (
    <div className="space-y-6" data-testid="architecture-diagram-widget">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="architecture-layout"
            data-layout={layout}
            className="rounded-full border border-line bg-raised px-2.5 py-0.5 text-note font-medium text-accent"
          >
            {LAYOUT_LABELS[layout]}
          </span>
          <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-note text-ink-faint">
            Read-only · Local inspect ($0)
          </span>
        </div>
        <h3 className="text-lead leading-snug font-medium text-ink">{title}</h3>
        {subtitle && (
          <p className="max-w-[68ch] text-ui text-ink-muted">
            <InlineText text={subtitle} />
          </p>
        )}
      </div>

      <TutorNote state={diagState} />

      {/* Layout 1: Sequence Diagram */}
      {layout === 'sequence' && participants.length > 0 && (
        <div className="panel space-y-4 p-4 sm:p-5" data-testid="architecture-sequence-view">
          <div className="flex flex-wrap gap-2 border-b border-line pb-3">
            {participants.map((p) => {
              const isTraceActive = activeTraceNodeIds.has(p.id);
              const isSelected = selectedElementId === p.id;
              return (
                <div
                  key={p.id}
                  data-testid={`arch-node-${p.id}`}
                  data-trace-active={isTraceActive ? 'true' : 'false'}
                  className={`flex min-w-0 flex-1 basis-32 flex-col gap-1.5 rounded-lg border px-3 py-2 text-ui ${
                    isTraceActive
                      ? 'border-accent bg-raised'
                      : isSelected
                        ? 'border-ink-muted bg-raised'
                        : 'border-line bg-canvas'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedElementId(p.id)}
                    className="text-left"
                  >
                    <span className="block font-medium text-ink">{p.label}</span>
                    {p.role && <span className="text-note text-ink-faint">{p.role}</span>}
                  </button>
                  <button
                    type="button"
                    disabled={callbacks.isTutorStreaming}
                    onClick={() =>
                      askTutorAboutElement({
                        elementType: 'participant',
                        elementId: p.id,
                        elementLabel: p.label,
                        role: p.role,
                      })
                    }
                    data-testid={`ask-tutor-node-${p.id}`}
                    className="btn-quiet inline-flex w-fit items-center gap-1 py-0.5 text-note text-accent"
                  >
                    <MessageSquare aria-hidden="true" className="size-3.5" />
                    Ask Tutor
                  </button>
                </div>
              );
            })}
          </div>

          <ol className="divide-y divide-line">
            {sequenceMessages.map((msg, idx) => {
              const fromNode = nodeById.get(msg.from);
              const toNode = nodeById.get(msg.to);
              const isTraceActive = activeTraceEdgeIds.has(msg.id);
              return (
                <li
                  key={msg.id}
                  data-testid={`arch-message-${msg.id}`}
                  data-trace-active={isTraceActive ? 'true' : 'false'}
                  className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3 text-ui ${
                    isTraceActive ? 'border-l-2 border-accent pl-3' : ''
                  }`}
                >
                  <span className="font-mono text-note text-ink-faint">{idx + 1}.</span>
                  <button
                    type="button"
                    onClick={() => setSelectedElementId(msg.id)}
                    className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-left"
                  >
                    <span className="font-medium text-ink">{fromNode?.label ?? msg.from}</span>
                    <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-ink-faint" />
                    <span className="font-medium text-ink">{toNode?.label ?? msg.to}</span>
                    <span className="ml-1">
                      <EdgeLabel edge={msg} />
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={callbacks.isTutorStreaming}
                    onClick={() =>
                      askTutorAboutElement({
                        elementType: 'message',
                        elementId: msg.id,
                        elementLabel: `${fromNode?.label ?? msg.from} -> ${toNode?.label ?? msg.to}: ${msg.label}`,
                      })
                    }
                    data-testid={`ask-tutor-edge-${msg.id}`}
                    className="btn-quiet shrink-0 text-note text-accent"
                  >
                    Ask Tutor
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* Layout 2: DAG Left-to-Right */}
      {layout === 'dag_lr' && dagLayers.length > 0 && (
        <div
          className="panel overflow-x-auto p-4 sm:p-5"
          data-testid="architecture-dag-lr-view"
        >
          <div className="flex min-w-max items-start gap-4">
            {dagLayers.map((layer, layerIdx) => (
              <div key={layerIdx} className="flex items-center gap-4">
                <div className="flex w-52 flex-col gap-3">
                  {layer.map((node) => {
                    const outgoing = edges.filter((e) => e.from === node.id);
                    const isTraceActive = activeTraceNodeIds.has(node.id);
                    const isSelected = selectedElementId === node.id;
                    return (
                      <div
                        key={node.id}
                        data-testid={`arch-node-${node.id}`}
                        data-trace-active={isTraceActive ? 'true' : 'false'}
                        className={`rounded-lg border p-3 text-ui ${
                          isTraceActive
                            ? 'border-accent bg-raised'
                            : isSelected
                              ? 'border-ink-muted bg-raised'
                              : 'border-line bg-canvas'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedElementId(node.id)}
                          className="w-full text-left"
                        >
                          <p className="font-medium text-ink">
                            <InlineText text={node.label} />
                          </p>
                          {node.role && (
                            <p className="text-note text-ink-faint">{node.role}</p>
                          )}
                          {isTraceActive && (
                            <p className="mt-1 text-note font-medium text-accent">Active in trace</p>
                          )}
                        </button>
                        {outgoing.length > 0 && (
                          <ul className="mt-2 space-y-1 border-t border-line pt-2 text-note">
                            {outgoing.map((edge) => (
                              <li
                                key={edge.id}
                                data-trace-active={activeTraceEdgeIds.has(edge.id) ? 'true' : 'false'}
                                className="flex items-start gap-1.5"
                              >
                                <ArrowRight
                                  aria-hidden="true"
                                  className="mt-0.5 size-3.5 shrink-0 text-ink-faint"
                                />
                                <span className="min-w-0 break-words">
                                  {nodeById.get(edge.to)?.label ?? edge.to}: <EdgeLabel edge={edge} />
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                        <button
                          type="button"
                          disabled={callbacks.isTutorStreaming}
                          onClick={() =>
                            askTutorAboutElement({
                              elementType: 'node',
                              elementId: node.id,
                              elementLabel: node.label,
                              role: node.role,
                            })
                          }
                          data-testid={`ask-tutor-node-${node.id}`}
                          className="btn-quiet mt-2 inline-flex items-center gap-1 py-0.5 text-note text-accent"
                        >
                          <MessageSquare aria-hidden="true" className="size-3.5" />
                          Ask Tutor
                        </button>
                      </div>
                    );
                  })}
                </div>
                {layerIdx < dagLayers.length - 1 && (
                  <ArrowRight aria-hidden="true" className="size-5 shrink-0 text-ink-faint" />
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Layout 3: DAG Top-to-Bottom */}
      {layout === 'dag_tb' && dagLayers.length > 0 && (
        <div className="panel space-y-4 p-4 sm:p-5" data-testid="architecture-dag-tb-view">
          {dagLayers.map((layer, layerIdx) => (
            <div key={layerIdx} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {layer.map((node) => {
                  const outgoing = edges.filter((e) => e.from === node.id);
                  const isTraceActive = activeTraceNodeIds.has(node.id);
                  const isSelected = selectedElementId === node.id;
                  return (
                    <div
                      key={node.id}
                      data-testid={`arch-node-${node.id}`}
                      data-trace-active={isTraceActive ? 'true' : 'false'}
                      className={`rounded-lg border p-3.5 text-ui ${
                        isTraceActive
                          ? 'border-accent bg-raised'
                          : isSelected
                            ? 'border-ink-muted bg-raised'
                            : 'border-line bg-canvas'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setSelectedElementId(node.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="font-medium text-ink">
                            <InlineText text={node.label} />
                          </p>
                          {node.role && <p className="text-note text-ink-faint">{node.role}</p>}
                          {node.detail && (
                            <p className="mt-1 text-note text-ink-muted">
                              <InlineText text={node.detail} />
                            </p>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={callbacks.isTutorStreaming}
                          onClick={() =>
                            askTutorAboutElement({
                              elementType: 'node',
                              elementId: node.id,
                              elementLabel: node.label,
                              role: node.role,
                            })
                          }
                          data-testid={`ask-tutor-node-${node.id}`}
                          className="btn-quiet shrink-0 text-note text-accent"
                        >
                          Ask Tutor
                        </button>
                      </div>
                      {outgoing.length > 0 && (
                        <ul className="mt-2 space-y-1 border-t border-line pt-2 text-note">
                          {outgoing.map((edge) => {
                            const targetLayer = dagLayers.findIndex((l) =>
                              l.some((n) => n.id === edge.to)
                            );
                            const goesBack = targetLayer >= 0 && targetLayer <= layerIdx;
                            const Icon = goesBack ? Undo2 : ArrowRight;
                            return (
                              <li key={edge.id} className="flex items-start gap-1.5">
                                <Icon
                                  aria-hidden="true"
                                  className="mt-0.5 size-3.5 shrink-0 text-ink-faint"
                                />
                                <span>
                                  {nodeById.get(edge.to)?.label ?? edge.to}: <EdgeLabel edge={edge} />
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
              {layerIdx < dagLayers.length - 1 && (
                <div className="flex justify-center">
                  <ArrowDown aria-hidden="true" className="size-4 text-ink-faint" />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Local Element Inspector ($0 tokens) */}
      {(selectedNode || selectedMessage) && (
        <div
          data-testid="architecture-inspector"
          className="panel space-y-2 p-4 text-ui"
        >
          {selectedNode ? (
            <>
              <p className="text-note text-ink-faint">Selected element · {selectedNode.role}</p>
              <p className="font-medium text-ink">{selectedNode.label}</p>
              {selectedNode.detail && (
                <p className="text-ink-muted">
                  <InlineText text={selectedNode.detail} />
                </p>
              )}
            </>
          ) : selectedMessage ? (
            <>
              <p className="text-note text-ink-faint">Selected transition</p>
              <p className="font-medium text-ink">
                {nodeById.get(selectedMessage.from)?.label ?? selectedMessage.from} →{' '}
                {nodeById.get(selectedMessage.to)?.label ?? selectedMessage.to}
              </p>
              <p className="text-ink-muted">
                <EdgeLabel edge={selectedMessage} />
              </p>
              {selectedMessage.detail && (
                <p className="text-note text-ink-muted">{selectedMessage.detail}</p>
              )}
            </>
          ) : null}
        </div>
      )}

      <Sources indices={diagState?.citations} />
    </div>
  );
}
