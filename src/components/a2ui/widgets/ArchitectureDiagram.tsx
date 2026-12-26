'use client';

import { useMemo, useState, type ReactNode } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  BookOpen,
  Cpu,
  FileText,
  GitBranch,
  MessageSquare,
  Plug,
  Repeat,
  ShieldCheck,
  Undo2,
  User,
  UserCheck,
  Webhook,
  Wrench,
} from 'lucide-react';
import type { ArchitectureLayout } from '@/lib/contracts';
import {
  getEdgeKindMeta,
  InlineText,
  isRecord,
  makeSubmissionId,
  normalizeWidgetRole,
  resolveStatePath,
  resolveTextProp,
  Sources,
  TutorNote,
  useDataModelSlice,
  useWidgetCallbacks,
  WIDGET_ROLE_META,
  type WidgetRoleKey,
} from './shared';

type DiagramRoleKey = WidgetRoleKey | 'mcp_host' | 'mcp_client' | 'mcp_resource' | 'mcp_prompt';

interface DiagramRoleVisual {
  key: DiagramRoleKey;
  label: string;
  badgeClass: string;
  className: string;
  dotClass: string;
  textClass: string;
  railClass: string;
  icon: typeof User;
}

interface FlowNode {
  id: string;
  label: string;
  role: string;
  rawRole?: string;
  roleKey?: WidgetRoleKey;
  displayRoleKey?: DiagramRoleKey;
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

const DIAGRAM_ROLE_VISUAL: Record<DiagramRoleKey, DiagramRoleVisual> = {
  user: {
    ...WIDGET_ROLE_META.user,
    railClass: 'before:bg-role-user',
    icon: User,
  },
  agent: {
    ...WIDGET_ROLE_META.agent,
    railClass: 'before:bg-role-agent',
    icon: Cpu,
  },
  policy: {
    ...WIDGET_ROLE_META.policy,
    railClass: 'before:bg-role-policy',
    icon: ShieldCheck,
  },
  tool: {
    ...WIDGET_ROLE_META.tool,
    railClass: 'before:bg-role-tool',
    icon: Wrench,
  },
  hook: {
    ...WIDGET_ROLE_META.hook,
    railClass: 'before:bg-role-hook',
    icon: Webhook,
  },
  human: {
    ...WIDGET_ROLE_META.human,
    railClass: 'before:bg-role-human',
    icon: UserCheck,
  },
  mcp_host: {
    key: 'mcp_host',
    label: 'Host',
    badgeClass: WIDGET_ROLE_META.agent.badgeClass,
    className: WIDGET_ROLE_META.agent.className,
    dotClass: WIDGET_ROLE_META.agent.dotClass,
    textClass: WIDGET_ROLE_META.agent.textClass,
    railClass: 'before:bg-role-agent',
    icon: Cpu,
  },
  mcp_client: {
    key: 'mcp_client',
    label: 'Client',
    badgeClass: WIDGET_ROLE_META.user.badgeClass,
    className: WIDGET_ROLE_META.user.className,
    dotClass: WIDGET_ROLE_META.user.dotClass,
    textClass: WIDGET_ROLE_META.user.textClass,
    railClass: 'before:bg-role-user',
    icon: Plug,
  },
  mcp_resource: {
    key: 'mcp_resource',
    label: 'Resource',
    badgeClass: WIDGET_ROLE_META.policy.badgeClass,
    className: WIDGET_ROLE_META.policy.className,
    dotClass: WIDGET_ROLE_META.policy.dotClass,
    textClass: WIDGET_ROLE_META.policy.textClass,
    railClass: 'before:bg-role-policy',
    icon: BookOpen,
  },
  mcp_prompt: {
    key: 'mcp_prompt',
    label: 'Prompt',
    badgeClass: WIDGET_ROLE_META.human.badgeClass,
    className: WIDGET_ROLE_META.human.className,
    dotClass: WIDGET_ROLE_META.human.dotClass,
    textClass: WIDGET_ROLE_META.human.textClass,
    railClass: 'before:bg-role-human',
    icon: FileText,
  },
};

const NON_DATA_EDGE_KINDS = new Set(['allow', 'deny', 'escalate', 'normalize']);

const ERROR_CUE_REGEX = /\bstatus\s*=\s*['"]?error['"]?|\b(?:failed|outage|503|403|timeout)\b/i;

const OUTCOMES: Record<string, { word: string; said: RegExp; className: string }> = {
  allow: { word: 'Allowed', said: /allow/i, className: 'text-ok' },
  deny: { word: 'Denied', said: /den(y|ied|ies)|block/i, className: 'text-bad' },
  normalize: { word: 'Normalized', said: /normaliz/i, className: 'text-role-tool' },
  escalate: { word: 'Escalated', said: /escalat/i, className: 'text-warn' },
};

function hasErrorCue(text: string): boolean {
  return Boolean(text && ERROR_CUE_REGEX.test(text));
}

function isErrorDataEdge(edge: Pick<FlowEdge, 'kind' | 'label'>): boolean {
  return edge.kind.trim().toLowerCase() === 'data' && hasErrorCue(edge.label);
}

function getBaseNodeRoleKey(node: Pick<FlowNode, 'rawRole' | 'role' | 'roleKey'>): WidgetRoleKey {
  if (node.roleKey) return node.roleKey;
  const candidate = node.rawRole || node.role;
  if (candidate.trim().toLowerCase() === 'customer') return 'user';
  return normalizeWidgetRole(candidate);
}

function resolveSemanticNodeRole(
  node: FlowNode,
  isMcpDiagram: boolean
): { displayRoleKey: DiagramRoleKey; role: string } {
  const idAndLabel = `${node.id} ${node.label}`;

  if (
    /\bmcp[\s_-]*resource\b/i.test(idAndLabel) ||
    /\bresources\/(?:list|read|templates|subscribe)\b/i.test(node.label) ||
    (isMcpDiagram && /\bresources?\b/i.test(idAndLabel) && !/\btools?\b/i.test(idAndLabel))
  ) {
    return { displayRoleKey: 'mcp_resource', role: 'Resource' };
  }

  if (
    /\bmcp[\s_-]*prompt\b/i.test(idAndLabel) ||
    /\bprompts\/(?:list|get)\b/i.test(node.label) ||
    (isMcpDiagram && /\bprompts?\b/i.test(idAndLabel) && !/\btools?\b/i.test(idAndLabel))
  ) {
    return { displayRoleKey: 'mcp_prompt', role: 'Prompt' };
  }

  if (
    /\bmcp[\s_-]*client\b/i.test(idAndLabel) ||
    (isMcpDiagram && /\bclient\b/i.test(idAndLabel) && !/\bhost\b/i.test(idAndLabel))
  ) {
    return { displayRoleKey: 'mcp_client', role: 'Client' };
  }

  if (
    /\bmcp[\s_-]*host\b/i.test(idAndLabel) ||
    (isMcpDiagram && /\bhost\b/i.test(idAndLabel))
  ) {
    return { displayRoleKey: 'mcp_host', role: 'Host' };
  }

  if (
    /\bmcp[\s_-]*tool\b/i.test(idAndLabel) ||
    /\btools\/(?:list|call)\b/i.test(node.label)
  ) {
    return { displayRoleKey: 'tool', role: 'Tool' };
  }

  return {
    displayRoleKey: getBaseNodeRoleKey(node),
    role: node.role,
  };
}

function getNodeVisual(node: FlowNode): DiagramRoleVisual {
  const key = node.displayRoleKey ?? getBaseNodeRoleKey(node);
  return DIAGRAM_ROLE_VISUAL[key];
}

function readNode(raw: unknown, index: number): FlowNode {
  const n: Record<string, unknown> = isRecord(raw) ? raw : { label: String(raw) };
  const id = typeof n.id === 'string' ? n.id : `node_${index}`;
  const rawRole =
    typeof n.kind === 'string' ? n.kind : typeof n.role === 'string' ? n.role : '';
  const role = ROLE_NAMES[rawRole.toLowerCase()] ?? rawRole;
  const roleKey: WidgetRoleKey =
    rawRole.trim().toLowerCase() === 'customer'
      ? 'user'
      : normalizeWidgetRole(rawRole || role);
  return {
    id,
    label: String(n.label ?? n.title ?? id),
    role,
    rawRole,
    roleKey,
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

function formatConciseRoleBadge(role: string): string {
  const trimmed = role.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase() === 'human reviewer') return 'Reviewer';
  return trimmed;
}

function layerGridClass(count: number): string {
  if (count <= 1) return 'grid grid-cols-1';
  if (count === 2) return 'grid grid-cols-1 gap-2.5 @md:grid-cols-2 @md:gap-3';
  if (count === 3) return 'grid grid-cols-1 gap-2.5 @md:grid-cols-2 @md:gap-3 @lg:grid-cols-3';
  return 'grid grid-cols-1 gap-2.5 @md:grid-cols-2 @md:gap-3 @xl:grid-cols-4';
}

function formatCssOffset(pct: number, gapRem: number): string {
  const pctStr = `${Number(pct.toFixed(4))}%`;
  if (Math.abs(gapRem) < 0.0001) return pctStr;
  const remStr = `${Number(Math.abs(gapRem).toFixed(4))}rem`;
  return gapRem > 0 ? `calc(${pctStr} + ${remStr})` : `calc(${pctStr} - ${remStr})`;
}

function getColumnCenterOffset(colIdx: number, colCount: number): { pct: number; gapRem: number } {
  if (colCount <= 1) return { pct: 50, gapRem: 0 };
  return {
    pct: ((colIdx + 0.5) / colCount) * 100,
    gapRem: ((colIdx - (colCount - 1) / 2) / colCount) * 0.75,
  };
}

function singleRowConnectorBreakpoints(maxCols: number): {
  fullRowClass: string;
  tabletWrapClass: string | null;
} {
  if (maxCols <= 2) {
    return { fullRowClass: 'hidden @md:block', tabletWrapClass: null };
  }
  if (maxCols === 3) {
    return { fullRowClass: 'hidden @lg:block', tabletWrapClass: 'hidden @md:flex @lg:hidden' };
  }
  return { fullRowClass: 'hidden @xl:block', tabletWrapClass: 'hidden @md:flex @xl:hidden' };
}

function getForwardEdgePillStyle(
  kind: string,
  label = ''
): { pillClass: string; iconClass: string; isError: boolean } {
  const normalized = kind.trim().toLowerCase();
  if (
    normalized === 'allow' ||
    normalized === 'deny' ||
    normalized === 'escalate' ||
    normalized === 'normalize'
  ) {
    const meta = getEdgeKindMeta(normalized);
    return {
      pillClass: `${meta.badgeClass} hover:brightness-110`,
      iconClass: meta.className,
      isError: normalized === 'deny',
    };
  }
  if (hasErrorCue(label)) {
    return {
      pillClass: 'border-bad/55 bg-bad/[0.1] text-bad hover:border-bad/80',
      iconClass: 'text-bad',
      isError: true,
    };
  }
  return {
    pillClass: 'border-[#334055] bg-canvas/90 text-ink-body hover:border-role-user/55 hover:text-ink',
    iconClass: 'text-ink-muted',
    isError: false,
  };
}

function getBackEdgeStyle(kind: string): {
  surfaceClass: string;
  accentClass: string;
} {
  const normalized = kind.trim().toLowerCase();
  if (normalized === 'deny') {
    return {
      surfaceClass: 'border-bad/60 bg-bad/[0.08] text-bad hover:border-bad',
      accentClass: 'text-bad',
    };
  }
  if (normalized === 'escalate') {
    return {
      surfaceClass: 'border-warn/60 bg-warn/[0.08] text-warn hover:border-warn',
      accentClass: 'text-warn',
    };
  }
  return {
    surfaceClass: 'border-accent/65 bg-accent/[0.08] text-accent hover:border-accent',
    accentClass: 'text-accent',
  };
}

function getSequenceMessageSurfaceClass(
  kind: string,
  label = ''
): {
  surfaceClass: string;
  arrowClass: string;
} {
  const normalized = kind.trim().toLowerCase();
  if (normalized === 'allow') {
    return {
      surfaceClass: 'border-ok/40 bg-ok/[0.06] hover:border-ok/65',
      arrowClass: 'text-ok',
    };
  }
  if (normalized === 'deny') {
    return {
      surfaceClass: 'border-bad/45 bg-bad/[0.07] hover:border-bad/70',
      arrowClass: 'text-bad',
    };
  }
  if (normalized === 'escalate') {
    return {
      surfaceClass: 'border-warn/45 bg-warn/[0.07] hover:border-warn/70',
      arrowClass: 'text-warn',
    };
  }
  if (normalized === 'normalize') {
    return {
      surfaceClass: 'border-role-tool/45 bg-role-tool/[0.06] hover:border-role-tool/70',
      arrowClass: 'text-role-tool',
    };
  }
  if (hasErrorCue(label)) {
    return {
      surfaceClass: 'border-bad/55 bg-bad/[0.08] hover:border-bad/80',
      arrowClass: 'text-bad',
    };
  }
  return {
    surfaceClass: 'border-line bg-canvas hover:border-role-user/45',
    arrowClass: 'text-role-user/80',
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
  const backEdgesByTarget = new Map<
    string,
    Array<{ from: string; fromDepth: number; edgeIdx: number }>
  >();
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
        if (backEdgePairs.has(`${e.from}->${e.to}`)) return;
        const fromD = depthById.get(e.from);
        const toD = depthById.get(e.to);
        if (fromD === undefined || toD === undefined) return;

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
      <span className={hasErrorCue(edge.label) ? 'text-bad' : 'text-ink-body'}>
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

  const rawNodes = useMemo(
    () =>
      Array.isArray(diagState?.nodes)
        ? diagState.nodes.map(readNode)
        : Array.isArray(diagState?.participants)
          ? diagState.participants.map(readNode)
          : [],
    [diagState?.nodes, diagState?.participants]
  );

  const rawParticipants = useMemo(
    () =>
      Array.isArray(diagState?.participants)
        ? diagState.participants.map(readNode)
        : rawNodes,
    [diagState?.participants, rawNodes]
  );

  const isMcpDiagram = useMemo(
    () =>
      [...rawNodes, ...rawParticipants].some((n) => /\bmcp\b/i.test(`${n.id} ${n.label}`)),
    [rawNodes, rawParticipants]
  );

  const nodes = useMemo(
    () =>
      rawNodes.map((n) => {
        const resolved = resolveSemanticNodeRole(n, isMcpDiagram);
        return { ...n, role: resolved.role, displayRoleKey: resolved.displayRoleKey };
      }),
    [rawNodes, isMcpDiagram]
  );

  const participants = useMemo(
    () =>
      rawParticipants.map((n) => {
        const resolved = resolveSemanticNodeRole(n, isMcpDiagram);
        return { ...n, role: resolved.role, displayRoleKey: resolved.displayRoleKey };
      }),
    [rawParticipants, isMcpDiagram]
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

  const sequenceMessages = useMemo(
    () =>
      Array.isArray(diagState?.messages)
        ? diagState.messages.map(readEdge)
        : edges,
    [diagState?.messages, edges]
  );

  const activeTraceNodeIds = useMemo(() => {
    const ids = new Set<string>();
    if (Array.isArray(diagState?.activeTraceNodeIds)) {
      for (const id of diagState.activeTraceNodeIds) ids.add(String(id));
    }
    if (Array.isArray(diagState?.highlightedNodeIds)) {
      for (const id of diagState.highlightedNodeIds) ids.add(String(id));
    }
    if (typeof diagState?.activeNodeId === 'string' && diagState.activeNodeId) {
      ids.add(diagState.activeNodeId);
    }
    return ids;
  }, [diagState?.activeTraceNodeIds, diagState?.highlightedNodeIds, diagState?.activeNodeId]);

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

  const loopEntryNodeIds = useMemo(() => {
    const targets = new Set<string>();
    for (const e of edges) {
      const srcLayer = layerIndexById.get(e.from);
      const dstLayer = layerIndexById.get(e.to);
      if (srcLayer !== undefined && dstLayer !== undefined && dstLayer <= srcLayer) {
        targets.add(e.to);
      }
    }
    return targets;
  }, [edges, layerIndexById]);

  const participantIndexById = useMemo(() => {
    const map = new Map<string, number>();
    participants.forEach((p, idx) => map.set(p.id, idx));
    return map;
  }, [participants]);

  // Compute compact role legend strictly from nodes/participants actually present in THIS diagram.
  const presentRoleKeys = useMemo(() => {
    const source = layout === 'sequence' ? participants : nodes;
    const seen = new Set<DiagramRoleKey>();
    const ordered: DiagramRoleKey[] = [];
    for (const item of source) {
      const rk = getNodeVisual(item).key;
      if (!seen.has(rk)) {
        seen.add(rk);
        ordered.push(rk);
      }
    }
    return ordered;
  }, [layout, participants, nodes]);

  // Compute dynamic edge legend strictly from non-data edge kinds, error states, and back-edges in THIS diagram.
  const { presentEdgeKinds, hasBackEdge, hasErrorState } = useMemo(() => {
    const activeNodes = layout === 'sequence' ? participants : nodes;
    const activeEdges = layout === 'sequence' ? sequenceMessages : edges;
    const seen = new Set<string>();
    const kinds: string[] = [];
    let back = false;
    let errorState = activeNodes.some((n) => hasErrorCue(n.label));

    for (const edge of activeEdges) {
      const kindLower = edge.kind.trim().toLowerCase();
      if (NON_DATA_EDGE_KINDS.has(kindLower) && !seen.has(kindLower)) {
        seen.add(kindLower);
        kinds.push(kindLower);
      }
      if (!errorState && isErrorDataEdge(edge)) {
        errorState = true;
      }
      if (!back) {
        if (layout === 'sequence') {
          const fromIdx = participantIndexById.get(edge.from) ?? -1;
          const toIdx = participantIndexById.get(edge.to) ?? -1;
          if (fromIdx >= 0 && toIdx >= 0 && toIdx <= fromIdx) back = true;
        } else {
          const srcLayer = layerIndexById.get(edge.from);
          const dstLayer = layerIndexById.get(edge.to);
          if (srcLayer !== undefined && dstLayer !== undefined && dstLayer <= srcLayer) {
            back = true;
          }
        }
      }
    }
    return { presentEdgeKinds: kinds, hasBackEdge: back, hasErrorState: errorState };
  }, [layout, participants, nodes, sequenceMessages, edges, participantIndexById, layerIndexById]);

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

  const renderTopLegendBar = (cueText: string) => (
    <div
      data-testid="architecture-role-legend"
      className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line/70 pb-2"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1" aria-label="Diagram legend">
        {presentRoleKeys.map((rk) => {
          const roleMeta = DIAGRAM_ROLE_VISUAL[rk];
          const legendLabel = formatConciseRoleBadge(roleMeta.label);
          return (
            <span
              key={rk}
              className="inline-flex items-center gap-1.5 text-xs leading-tight font-medium whitespace-nowrap text-ink-muted"
            >
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${roleMeta.dotClass}`}
              />
              {legendLabel}
            </span>
          );
        })}
        {(presentEdgeKinds.length > 0 || hasBackEdge || hasErrorState) && (
          <>
            <span aria-hidden="true" className="h-3 w-px bg-line" />
            {presentEdgeKinds.map((kind) => {
              const edgeMeta = getEdgeKindMeta(kind);
              return (
                <span
                  key={`edge-kind-${kind}`}
                  className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap ${edgeMeta.badgeClass}`}
                >
                  <ArrowRight aria-hidden="true" className="size-2.5 shrink-0" />
                  {edgeMeta.label}
                </span>
              );
            })}
            {hasErrorState && (
              <span className="inline-flex items-center gap-1 rounded-full border border-bad/55 bg-bad/[0.1] px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap text-bad">
                <AlertTriangle aria-hidden="true" className="size-2.5 shrink-0" />
                Error
              </span>
            )}
            {hasBackEdge && (
              <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-accent/60 bg-accent/[0.08] px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap text-accent">
                <Undo2 aria-hidden="true" className="size-2.5 shrink-0" />
                {layout === 'sequence' ? 'Return' : 'Loop back'}
              </span>
            )}
          </>
        )}
      </div>
      <span className="text-xs leading-tight text-ink-faint">{cueText}</span>
    </div>
  );

  const selectedNodeVisual = selectedNode ? getNodeVisual(selectedNode) : null;
  const SelectedNodeRoleIcon = selectedNodeVisual ? selectedNodeVisual.icon : null;
  const selectedNodeHasError = selectedNode ? hasErrorCue(selectedNode.label) : false;
  const selectedMessageKindMeta = selectedMessage
    ? getEdgeKindMeta(selectedMessage.kind)
    : null;
  const selectedMessageIsErrorData = selectedMessage ? isErrorDataEdge(selectedMessage) : false;

  return (
    <div
      className="@container min-w-0 space-y-3"
      data-testid="architecture-diagram-widget"
      data-layout={layout}
      {...(hideHeader ? { role: 'region', 'aria-label': regionLabel } : {})}
    >
      {!hideHeader && (
        <div className="min-w-0 space-y-1">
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
          className="panel min-w-0 p-3 sm:p-3.5"
          data-testid="architecture-sequence-view"
          data-flow-direction="top-to-bottom"
        >
          {renderTopLegendBar('Select to inspect')}

          <div className="mb-3 grid grid-cols-2 gap-2 border-b border-line/80 pb-3 @md:flex @md:flex-wrap">
            {participants.map((p) => {
              const isTraceActive = activeTraceNodeIds.has(p.id);
              const isSelected = selectedElementId === p.id;
              const isErrorNode = hasErrorCue(p.label);
              const roleStyle = getNodeVisual(p);
              const RoleIcon = roleStyle.icon;
              const conciseRole = formatConciseRoleBadge(p.role);

              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={isSelected}
                  data-testid={`arch-node-${p.id}`}
                  data-selected={isSelected ? 'true' : 'false'}
                  data-trace-active={isTraceActive ? 'true' : 'false'}
                  data-error-state={isErrorNode ? 'true' : undefined}
                  onClick={() => setClickedElementId(p.id)}
                  className={`relative min-w-0 overflow-hidden rounded-lg border px-2.5 py-2 text-left text-ui transition-colors before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:content-[''] @md:flex-1 @md:basis-32 ${
                    isErrorNode ? 'before:bg-bad' : roleStyle.railClass
                  } ${
                    isSelected
                      ? 'border-accent/75 bg-raised ring-1 ring-accent/55 shadow-[0_0_0_1px_rgb(252_224_177/0.2)]'
                      : isErrorNode
                        ? `border-bad/55 bg-bad/[0.07] hover:border-bad/80${isTraceActive ? ' ring-1 ring-role-agent/75' : ''}`
                        : isTraceActive
                          ? `border-role-agent/55 ${roleStyle.className} ring-1 ring-role-agent/75`
                          : `border-line ${roleStyle.className} hover:border-ink-faint/70`
                  }`}
                >
                  {(conciseRole || isTraceActive || isErrorNode) && (
                    <span className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
                      <span className="flex flex-wrap items-center gap-1">
                        {conciseRole && (
                          <span
                            className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap ${roleStyle.badgeClass}`}
                          >
                            {conciseRole}
                          </span>
                        )}
                        {isErrorNode && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-bad/55 bg-bad/[0.12] px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap text-bad">
                            <AlertTriangle aria-hidden="true" className="size-2.5 shrink-0" />
                            Error
                          </span>
                        )}
                      </span>
                      {isTraceActive && (
                        <span className="inline-flex shrink-0 items-center rounded-md border border-role-agent/40 bg-role-agent/15 px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap text-role-agent">
                          Tutor focus
                        </span>
                      )}
                    </span>
                  )}
                  <span className="flex items-start gap-1.5">
                    <RoleIcon
                      aria-hidden="true"
                      className={`mt-0.5 size-3.5 shrink-0 ${isErrorNode ? 'text-bad' : roleStyle.textClass}`}
                    />
                    <span className="min-w-0 flex-1 leading-snug font-medium break-words text-ink">
                      <InlineText text={p.label} />
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <ol className="space-y-0">
            {sequenceMessages.map((msg, idx) => {
              const fromNode = nodeById.get(msg.from);
              const toNode = nodeById.get(msg.to);
              const fromRoleStyle = fromNode ? getNodeVisual(fromNode) : null;
              const toRoleStyle = toNode ? getNodeVisual(toNode) : null;
              const fromIdx = participantIndexById.get(msg.from) ?? -1;
              const toIdx = participantIndexById.get(msg.to) ?? -1;
              const isBackEdge = fromIdx >= 0 && toIdx >= 0 && toIdx <= fromIdx;
              const isTraceActive = activeTraceEdgeIds.has(msg.id);
              const isSelected = selectedElementId === msg.id;
              const kindLower = msg.kind.trim().toLowerCase();
              const isErrData = isErrorDataEdge(msg);
              const edgeMeta = getEdgeKindMeta(kindLower);
              const backStyle = getBackEdgeStyle(kindLower);
              const seqSurface = getSequenceMessageSurfaceClass(kindLower, msg.label);

              return (
                <li key={msg.id} className="min-w-0">
                  {idx > 0 && (
                    <div className="flex justify-start pl-4" aria-hidden="true">
                      <span className="block h-2.5 w-px bg-ink-faint/40" />
                    </div>
                  )}
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    data-testid={`arch-message-${msg.id}`}
                    data-edge-direction={isBackEdge ? 'back' : 'forward'}
                    data-selected={isSelected ? 'true' : 'false'}
                    data-trace-active={isTraceActive ? 'true' : 'false'}
                    data-error-state={isErrData ? 'true' : undefined}
                    onClick={() => setClickedElementId(msg.id)}
                    className={`flex w-full min-w-0 items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-ui transition-colors sm:px-3 ${
                      isBackEdge
                        ? isSelected
                          ? 'border-dashed border-accent bg-raised ring-1 ring-accent/65'
                          : isTraceActive
                            ? `border-dashed ${backStyle.surfaceClass} ring-1 ring-role-agent/75`
                            : `border-dashed ${backStyle.surfaceClass}`
                        : isSelected
                          ? 'border-accent/80 bg-raised ring-1 ring-accent/60'
                          : isTraceActive
                            ? `${seqSurface.surfaceClass} ring-1 ring-role-agent/75`
                            : seqSurface.surfaceClass
                    }`}
                  >
                    <span className="mt-0.5 flex shrink-0 items-center gap-1 text-xs text-ink-faint tabular-nums">
                      {isBackEdge ? (
                        <Undo2
                          aria-hidden="true"
                          className={`size-3.5 ${backStyle.accentClass}`}
                        />
                      ) : (
                        <ArrowDown
                          aria-hidden="true"
                          className={`size-3.5 ${seqSurface.arrowClass}`}
                        />
                      )}
                      {idx + 1}.
                    </span>
                    <span className="min-w-0 flex-1 space-y-1 break-words">
                      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 leading-snug">
                        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                          {fromRoleStyle && (
                            <span
                              aria-hidden="true"
                              className={`size-1.5 shrink-0 rounded-full ${fromRoleStyle.dotClass}`}
                            />
                          )}
                          <InlineText text={fromNode?.label ?? msg.from} />
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                          <ArrowRight
                            aria-hidden="true"
                            className={`size-3.5 shrink-0 ${
                              isBackEdge ? backStyle.accentClass : seqSurface.arrowClass
                            }`}
                          />
                          {toRoleStyle && (
                            <span
                              aria-hidden="true"
                              className={`size-1.5 shrink-0 rounded-full ${toRoleStyle.dotClass}`}
                            />
                          )}
                          <InlineText text={toNode?.label ?? msg.to} />
                        </span>
                        {kindLower !== 'data' && (
                          <span
                            className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap ${edgeMeta.badgeClass}`}
                          >
                            {edgeMeta.label}
                          </span>
                        )}
                        {isErrData && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-bad/55 bg-bad/[0.12] px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap text-bad">
                            <AlertTriangle aria-hidden="true" className="size-2.5 shrink-0" />
                            Error
                          </span>
                        )}
                        {isBackEdge && (
                          <span className={`text-xs font-medium whitespace-nowrap ${backStyle.accentClass}`}>
                            (returns earlier)
                          </span>
                        )}
                      </span>
                      <span className="block text-xs leading-snug">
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
          className="panel min-w-0 p-3 sm:p-3.5"
          data-testid="architecture-flow-view"
          data-flow-direction="top-to-bottom"
        >
          {renderTopLegendBar('Select to inspect')}

          <div className="flex min-w-0 flex-col">
            {dagLayers.map((layer, layerIdx) => {
              const nextLayer = dagLayers[layerIdx + 1];
              const nextLayerIds = new Set((nextLayer ?? []).map((n) => n.id));
              const currentLayerIds = new Set(layer.map((n) => n.id));

              // Direct edges between consecutive layers
              const directLayerEdges = nextLayer
                ? edges.filter((e) => currentLayerIds.has(e.from) && nextLayerIds.has(e.to))
                : [];
              const inlineSingleConnector =
                layer.length === 1 && nextLayer?.length === 1 && directLayerEdges.length === 1
                  ? directLayerEdges[0]
                  : null;

              const inlineEdgeStyle = inlineSingleConnector
                ? getForwardEdgePillStyle(inlineSingleConnector.kind, inlineSingleConnector.label)
                : null;

              const prevLayer = dagLayers[layerIdx - 1];
              const incomingForwardByNode = new Map<string, FlowEdge[]>();
              let layerHasIncomingForward = false;
              let layerHasBackEdges = false;

              for (const n of layer) {
                const incoming = edges.filter((e) => {
                  if (e.to !== n.id) return false;
                  const srcLayer = layerIndexById.get(e.from);
                  if (srcLayer === undefined || srcLayer >= layerIdx) return false;
                  // Skip showing duplicate pill if already rendered as the single 1->1 spine connector above
                  if (
                    layer.length === 1 &&
                    prevLayer?.length === 1 &&
                    srcLayer === layerIdx - 1 &&
                    edges.filter((x) => x.from === prevLayer[0].id && x.to === n.id).length === 1
                  ) {
                    return false;
                  }
                  return true;
                });
                incomingForwardByNode.set(n.id, incoming);
                if (incoming.length > 0) layerHasIncomingForward = true;

                if (
                  !layerHasBackEdges &&
                  edges.some((e) => {
                    if (e.from !== n.id) return false;
                    const targetLayer = layerIndexById.get(e.to);
                    return targetLayer !== undefined && targetLayer <= layerIdx;
                  })
                ) {
                  layerHasBackEdges = true;
                }
              }

              const isMultiColumnLayer = layer.length > 1;
              const layerIncomingEdges = isMultiColumnLayer
                ? layer.flatMap((n) => incomingForwardByNode.get(n.id) ?? [])
                : [];
              const uniqueLayerParentIds = Array.from(
                new Set(layerIncomingEdges.map((e) => e.from))
              );
              const singleLayerParent =
                uniqueLayerParentIds.length === 1
                  ? nodeById.get(uniqueLayerParentIds[0]) ?? null
                  : null;

              // Pre-compute inter-layer connector metadata when there is a following layer
              let interLayerConnector: ReactNode = null;
              if (layerIdx < dagLayers.length - 1 && nextLayer) {
                if (directLayerEdges.length === 0) {
                  const nextLayerSkipEdges = edges.filter((e) => {
                    if (!nextLayerIds.has(e.to)) return false;
                    const srcLayer = layerIndexById.get(e.from);
                    return srcLayer !== undefined && srcLayer < layerIdx;
                  });
                  const skipHubIds = Array.from(new Set(nextLayerSkipEdges.map((e) => e.from)));
                  const singleContinuationHub =
                    skipHubIds.length === 1 ? nodeById.get(skipHubIds[0]) ?? null : null;
                  const returnedToHubFromCurrentLayer = Boolean(
                    singleContinuationHub &&
                      edges.some(
                        (e) => currentLayerIds.has(e.from) && e.to === singleContinuationHub.id
                      )
                  );
                  interLayerConnector = (
                    <div
                      aria-hidden="true"
                      data-connector-kind="hub-continuation"
                      className="my-2 flex items-center gap-2.5"
                    >
                      <span className="h-px min-w-4 flex-1 border-t border-dashed border-line/80" />
                      {singleContinuationHub && (
                        <span className="min-w-0 text-center text-xs leading-tight font-medium break-words text-ink-faint">
                          {returnedToHubFromCurrentLayer ? 'After return to ' : 'Continued from '}
                          <InlineText text={singleContinuationHub.label} />
                        </span>
                      )}
                      <span className="h-px min-w-4 flex-1 border-t border-dashed border-line/80" />
                    </div>
                  );
                } else if (inlineSingleConnector && inlineEdgeStyle) {
                  const inlineErr = isErrorDataEdge(inlineSingleConnector);
                  interLayerConnector = (
                    <div className="flex flex-col items-center" data-connector-kind="inline-single">
                      <span aria-hidden="true" className="block h-1.5 w-px bg-ink-faint/45" />
                      <button
                        type="button"
                        aria-pressed={selectedElementId === inlineSingleConnector.id}
                        data-testid={`arch-edge-${inlineSingleConnector.id}`}
                        data-edge-direction="forward"
                        data-trace-active={
                          activeTraceEdgeIds.has(inlineSingleConnector.id) ? 'true' : 'false'
                        }
                        data-error-state={inlineErr ? 'true' : undefined}
                        onClick={() => setClickedElementId(inlineSingleConnector.id)}
                        className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-center text-xs leading-snug font-medium transition-colors ${
                          selectedElementId === inlineSingleConnector.id
                            ? 'border-accent/80 bg-raised ring-1 ring-accent/65'
                            : activeTraceEdgeIds.has(inlineSingleConnector.id)
                              ? `${inlineEdgeStyle.pillClass} ring-1 ring-role-agent/75`
                              : inlineEdgeStyle.pillClass
                        }`}
                      >
                        <span className="min-w-0 break-words">
                          <EdgeLabel edge={inlineSingleConnector} />
                        </span>
                      </button>
                      <div aria-hidden="true" className="flex flex-col items-center">
                        <span className="block h-1.5 w-px bg-ink-faint/45" />
                        <ArrowDown className={`-mt-1 size-3.5 ${inlineEdgeStyle.iconClass}`} />
                      </div>
                    </div>
                  );
                } else if (layer.length > 1 || nextLayer.length > 1) {
                  const activeSourceCols = layer
                    .map((n, idx) => (directLayerEdges.some((e) => e.from === n.id) ? idx : -1))
                    .filter((idx) => idx >= 0);
                  const activeTargetCols = nextLayer
                    .map((n, idx) => (directLayerEdges.some((e) => e.to === n.id) ? idx : -1))
                    .filter((idx) => idx >= 0);

                  const isAlignedParallelColumns =
                    layer.length > 1 &&
                    nextLayer.length === layer.length &&
                    directLayerEdges.every(
                      (e) =>
                        layer.findIndex((n) => n.id === e.from) ===
                        nextLayer.findIndex((n) => n.id === e.to)
                    );

                  const maxCols = Math.max(layer.length, nextLayer.length);
                  const { fullRowClass, tabletWrapClass } = singleRowConnectorBreakpoints(maxCols);

                  if (isAlignedParallelColumns) {
                    interLayerConnector = (
                      <div
                        aria-hidden="true"
                        data-connector-kind="parallel-columns"
                        data-source-columns={activeSourceCols.join(',')}
                        data-target-columns={activeTargetCols.join(',')}
                        className="w-full"
                      >
                        <div className={fullRowClass}>
                          <div className="relative h-3 w-full">
                            {activeSourceCols.map((colIdx) => {
                              const pt = getColumnCenterOffset(colIdx, layer.length);
                              return (
                                <span
                                  key={`pcol-${colIdx}`}
                                  style={{ left: formatCssOffset(pt.pct, pt.gapRem) }}
                                  className="absolute top-0 bottom-0 w-px -translate-x-1/2 bg-ink-faint/45"
                                />
                              );
                            })}
                          </div>
                        </div>
                        {tabletWrapClass && (
                          <div className={`${tabletWrapClass} justify-center`}>
                            <span className="block h-2.5 w-px bg-ink-faint/45" />
                          </div>
                        )}
                        <div className="flex justify-start pl-[1px] @md:hidden">
                          <span className="block h-2 w-0.5 bg-line/70" />
                        </div>
                      </div>
                    );
                  } else {
                    const sourceOffsets = activeSourceCols.map((colIdx) =>
                      getColumnCenterOffset(colIdx, layer.length)
                    );
                    const targetOffsets = activeTargetCols.map((colIdx) =>
                      getColumnCenterOffset(colIdx, nextLayer.length)
                    );
                    const allPoints = [...sourceOffsets, ...targetOffsets];
                    const sortedPoints = [...allPoints].sort(
                      (a, b) => a.pct - b.pct || a.gapRem - b.gapRem
                    );
                    const minPt = sortedPoints[0];
                    const maxPt = sortedPoints[sortedPoints.length - 1];
                    const needsHorizontalBus =
                      minPt !== undefined &&
                      maxPt !== undefined &&
                      (Math.abs(maxPt.pct - minPt.pct) > 0.01 ||
                        Math.abs(maxPt.gapRem - minPt.gapRem) > 0.001);
                    const connectorKind =
                      layer.length === 1 && nextLayer.length > 1
                        ? 'fan-out'
                        : layer.length > 1 && nextLayer.length === 1
                          ? 'merge'
                          : 'bus';

                    interLayerConnector = (
                      <div
                        aria-hidden="true"
                        data-connector-kind={connectorKind}
                        data-source-columns={activeSourceCols.join(',')}
                        data-target-columns={activeTargetCols.join(',')}
                        className="w-full"
                      >
                        <div className={fullRowClass}>
                          <div className="relative h-2 w-full">
                            {sourceOffsets.map((pt, idx) => (
                              <span
                                key={`src-stem-${activeSourceCols[idx]}`}
                                style={{ left: formatCssOffset(pt.pct, pt.gapRem) }}
                                className="absolute top-0 bottom-0 w-px -translate-x-1/2 bg-ink-faint/45"
                              />
                            ))}
                          </div>
                          {needsHorizontalBus && minPt && maxPt && (
                            <div className="relative h-px w-full">
                              <span
                                style={{
                                  left: formatCssOffset(minPt.pct, minPt.gapRem),
                                  width: formatCssOffset(
                                    maxPt.pct - minPt.pct,
                                    maxPt.gapRem - minPt.gapRem
                                  ),
                                }}
                                className="absolute top-0 h-px bg-ink-faint/45"
                              />
                            </div>
                          )}
                          <div className="relative h-2 w-full">
                            {targetOffsets.map((pt, idx) => (
                              <span
                                key={`dst-stem-${activeTargetCols[idx]}`}
                                style={{ left: formatCssOffset(pt.pct, pt.gapRem) }}
                                className="absolute top-0 bottom-0 w-px -translate-x-1/2 bg-ink-faint/45"
                              />
                            ))}
                          </div>
                          {nextLayer.length === 1 && (
                            <div className="flex justify-center">
                              <ArrowDown className="-mt-1 size-3.5 text-ink-muted" />
                            </div>
                          )}
                        </div>

                        {tabletWrapClass && (
                          <div className={`${tabletWrapClass} flex-col items-center`}>
                            <span className="block h-2 w-px bg-ink-faint/45" />
                            {nextLayer.length === 1 && (
                              <ArrowDown className="-mt-1 size-3.5 text-ink-muted" />
                            )}
                          </div>
                        )}

                        {nextLayer.length > 1 ? (
                          <div className="flex justify-start pl-[1px] @md:hidden">
                            <span className="block h-2 w-0.5 bg-line/70" />
                          </div>
                        ) : (
                          <div className="flex flex-col items-center @md:hidden">
                            <span className="block h-2 w-px bg-ink-faint/45" />
                            <ArrowDown className="-mt-1 size-3.5 text-ink-muted" />
                          </div>
                        )}
                      </div>
                    );
                  }
                } else {
                  interLayerConnector = (
                    <div
                      aria-hidden="true"
                      data-connector-kind="direct"
                      className="flex flex-col items-center"
                    >
                      <span className="block h-2 w-px bg-ink-faint/45" />
                      <ArrowDown className="-mt-1 size-3.5 text-ink-muted" />
                    </div>
                  );
                }
              }

              return (
                <div key={layerIdx} className="min-w-0">
                  {/* Mobile parallel-branch group header so stacked sibling cards never read like a sequential pipeline */}
                  {isMultiColumnLayer && (
                    <div
                      data-testid={`arch-parallel-group-header-${layerIdx}`}
                      className="mb-1.5 flex items-center gap-1.5 text-xs leading-snug font-medium text-ink-faint @md:hidden"
                    >
                      <GitBranch aria-hidden="true" className="size-3 shrink-0 text-accent/75" />
                      <span className="min-w-0 break-words">
                        {singleLayerParent ? (
                          <>
                            {layer.length} parallel paths from{' '}
                            <InlineText text={singleLayerParent.label} />
                          </>
                        ) : (
                          <>Parallel paths ({layer.length})</>
                        )}
                      </span>
                    </div>
                  )}

                  <div
                    className={`${layerGridClass(layer.length)} ${
                      isMultiColumnLayer
                        ? 'border-l-2 border-line/70 pl-3 @md:border-l-0 @md:pl-0'
                        : ''
                    }`}
                  >
                    {layer.map((node) => {
                      const isTraceActive = activeTraceNodeIds.has(node.id);
                      const isSelected = selectedElementId === node.id;
                      const isLoopEntry = loopEntryNodeIds.has(node.id);
                      const isErrorNode = hasErrorCue(node.label);
                      const roleStyle = getNodeVisual(node);
                      const RoleIcon = roleStyle.icon;
                      const conciseRole = formatConciseRoleBadge(node.role);
                      const incomingForward = incomingForwardByNode.get(node.id) ?? [];

                      // Outgoing back-edges going back to an earlier (or same) layer
                      const backEdges = edges.filter((e) => {
                        if (e.from !== node.id) return false;
                        const targetLayer = layerIndexById.get(e.to);
                        return targetLayer !== undefined && targetLayer <= layerIdx;
                      });

                      return (
                        <div key={node.id} className="relative flex h-full min-w-0 flex-col">
                          {/* Subtle mobile horizontal branch tick connecting left trunk rail to each stacked sibling */}
                          {isMultiColumnLayer && (
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute -left-3 h-[2px] w-3 bg-line/70 @md:hidden ${
                                incomingForward.length > 0 ? 'top-[0.6875rem]' : 'top-4'
                              }`}
                            />
                          )}

                          {/* Incoming branch/skip forward connector pill(s) */}
                          {(isMultiColumnLayer ? layerHasIncomingForward : incomingForward.length > 0) && (
                            <div
                              className={
                                isMultiColumnLayer
                                  ? 'mb-1.5 flex flex-col items-start gap-1 @md:mb-0 @md:min-h-[2.375rem] @md:items-center @md:justify-end @md:pb-1'
                                  : 'mb-1.5 flex flex-col items-center gap-1'
                              }
                            >
                              {incomingForward.map((edge) => {
                                const srcLayer = layerIndexById.get(edge.from) ?? 0;
                                const isMultiSource =
                                  dagLayers[srcLayer] && dagLayers[srcLayer].length > 1;
                                const isSkip = srcLayer < layerIdx - 1;
                                const fromLabel = nodeById.get(edge.from)?.label ?? edge.from;
                                const edgeSelected = selectedElementId === edge.id;
                                const edgeTraceActive = activeTraceEdgeIds.has(edge.id);
                                const edgeErrData = isErrorDataEdge(edge);
                                const edgeStyle = getForwardEdgePillStyle(edge.kind, edge.label);
                                return (
                                  <div
                                    key={edge.id}
                                    className={`flex max-w-full flex-col ${
                                      isMultiColumnLayer
                                        ? 'items-start @md:items-center'
                                        : 'items-center'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      aria-pressed={edgeSelected}
                                      data-testid={`arch-edge-${edge.id}`}
                                      data-edge-direction="forward"
                                      data-trace-active={edgeTraceActive ? 'true' : 'false'}
                                      data-error-state={edgeErrData ? 'true' : undefined}
                                      onClick={() => setClickedElementId(edge.id)}
                                      className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-left text-xs leading-snug font-medium transition-colors ${
                                        edgeSelected
                                          ? 'border-accent/80 bg-raised ring-1 ring-accent/65'
                                          : edgeTraceActive
                                            ? `${edgeStyle.pillClass} ring-1 ring-role-agent/75`
                                            : edgeStyle.pillClass
                                      }`}
                                    >
                                      <ArrowRight
                                        aria-hidden="true"
                                        className={`size-3 shrink-0 ${edgeStyle.iconClass} ${
                                          isMultiColumnLayer ? '@md:hidden' : 'hidden'
                                        }`}
                                      />
                                      <span className="min-w-0 break-words @md:text-center">
                                        {(isMultiSource || isSkip) && (
                                          <span
                                            className={
                                              edgeStyle.isError ? 'text-bad/80' : 'text-ink-faint'
                                            }
                                          >
                                            From <InlineText text={fromLabel} />:{' '}
                                          </span>
                                        )}
                                        <EdgeLabel edge={edge} />
                                      </span>
                                    </button>
                                    <ArrowDown
                                      aria-hidden="true"
                                      className={`mt-0.5 size-3 shrink-0 ${edgeStyle.iconClass} ${
                                        isMultiColumnLayer ? 'hidden @md:block' : 'block'
                                      }`}
                                    />
                                  </div>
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
                            data-error-state={isErrorNode ? 'true' : undefined}
                            onClick={() => setClickedElementId(node.id)}
                            className={`relative w-full min-w-0 overflow-hidden rounded-lg border px-3 py-2 text-left text-ui transition-colors before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:content-[''] ${
                              isErrorNode ? 'before:bg-bad' : roleStyle.railClass
                            } ${isMultiColumnLayer && !layerHasBackEdges ? 'flex-1' : ''} ${
                              isSelected
                                ? 'border-accent/75 bg-raised ring-1 ring-accent/55 shadow-[0_0_0_1px_rgb(252_224_177/0.2)]'
                                : isErrorNode
                                  ? `border-bad/55 bg-bad/[0.07] hover:border-bad/80${isTraceActive ? ' ring-1 ring-role-agent/75' : ''}`
                                  : isTraceActive
                                    ? `border-role-agent/55 ${roleStyle.className} ring-1 ring-role-agent/75`
                                    : `border-line ${roleStyle.className} hover:border-ink-faint/70`
                            }`}
                          >
                            <div
                              className={
                                isMultiColumnLayer
                                  ? 'flex items-center justify-between gap-2 @md:flex-col @md:items-start @md:gap-1.5'
                                  : 'flex items-center justify-between gap-2'
                              }
                            >
                              <span
                                className={`inline-flex min-w-0 items-start gap-2 ${
                                  isMultiColumnLayer ? '@md:order-2' : ''
                                }`}
                              >
                                <RoleIcon
                                  aria-hidden="true"
                                  className={`mt-0.5 size-4 shrink-0 ${
                                    isErrorNode ? 'text-bad' : roleStyle.textClass
                                  }`}
                                />
                                <span className="min-w-0 leading-snug font-medium break-words text-ink">
                                  <InlineText text={node.label} />
                                </span>
                              </span>
                              {(conciseRole || isTraceActive || isLoopEntry || isErrorNode) && (
                                <span
                                  className={`flex shrink-0 flex-wrap items-center gap-1 ${
                                    isMultiColumnLayer ? '@md:order-1 @md:w-full' : ''
                                  }`}
                                >
                                  {isLoopEntry && (
                                    <span
                                      title="Loop entry point"
                                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed border-accent/55 bg-accent/[0.08] px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap text-accent"
                                    >
                                      <Repeat aria-hidden="true" className="size-2.5 shrink-0" />
                                      Loop entry
                                    </span>
                                  )}
                                  {conciseRole && (
                                    <span
                                      className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap ${roleStyle.badgeClass}`}
                                    >
                                      {conciseRole}
                                    </span>
                                  )}
                                  {isErrorNode && (
                                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-bad/55 bg-bad/[0.12] px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap text-bad">
                                      <AlertTriangle aria-hidden="true" className="size-2.5 shrink-0" />
                                      Error
                                    </span>
                                  )}
                                  {isTraceActive && (
                                    <span className="inline-flex shrink-0 items-center rounded-md border border-role-agent/40 bg-role-agent/15 px-1.5 py-0.5 text-xs leading-none font-medium whitespace-nowrap text-role-agent">
                                      Tutor focus
                                    </span>
                                  )}
                                </span>
                              )}
                            </div>
                          </button>

                          {/* Back-edges going back to an earlier box — visibly distinct dashed return style */}
                          {backEdges.length > 0 && (
                            <div className="mt-1.5 space-y-1.5">
                              {backEdges.map((edge) => {
                                const targetLabel = nodeById.get(edge.to)?.label ?? edge.to;
                                const edgeSelected = selectedElementId === edge.id;
                                const edgeTraceActive = activeTraceEdgeIds.has(edge.id);
                                const backStyle = getBackEdgeStyle(edge.kind);
                                return (
                                  <button
                                    key={edge.id}
                                    type="button"
                                    aria-pressed={edgeSelected}
                                    data-testid={`arch-edge-${edge.id}`}
                                    data-edge-direction="back"
                                    data-trace-active={edgeTraceActive ? 'true' : 'false'}
                                    onClick={() => setClickedElementId(edge.id)}
                                    className={`flex w-full min-w-0 items-start gap-2 rounded-md border border-dashed px-2.5 py-1.5 text-left text-xs leading-snug transition-colors ${
                                      edgeSelected
                                        ? 'border-accent bg-raised ring-1 ring-accent/65'
                                        : edgeTraceActive
                                          ? `${backStyle.surfaceClass} ring-1 ring-role-agent/75`
                                          : backStyle.surfaceClass
                                    }`}
                                  >
                                    <Undo2
                                      aria-hidden="true"
                                      className={`mt-0.5 size-3.5 shrink-0 ${backStyle.accentClass}`}
                                    />
                                    <span className="min-w-0 flex-1 break-words">
                                      <span className={`font-semibold ${backStyle.accentClass}`}>
                                        Returns to <InlineText text={targetLabel} />
                                      </span>
                                      {edge.label && (
                                        <span className="mt-0.5 block text-ink-body">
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

                  {/* Connected vertical downward flow spine / branch distributor / hub continuation */}
                  {interLayerConnector}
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
          className="panel min-w-0 p-3 text-ui sm:px-4 sm:py-3 @md:flex @md:items-center @md:justify-between @md:gap-4"
        >
          {selectedNode && selectedNodeVisual && SelectedNodeRoleIcon ? (
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-ink-faint">Selected</span>
                {selectedNode.role && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs leading-none font-medium ${selectedNodeVisual.badgeClass}`}
                  >
                    <SelectedNodeRoleIcon
                      aria-hidden="true"
                      className={`size-3 shrink-0 ${selectedNodeVisual.textClass}`}
                    />
                    {selectedNode.role}
                  </span>
                )}
                {selectedNodeHasError && (
                  <span className="inline-flex items-center gap-1 rounded-md border border-bad/55 bg-bad/[0.12] px-1.5 py-0.5 text-xs leading-none font-medium text-bad">
                    <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
                    Error
                  </span>
                )}
                {activeTraceNodeIds.has(selectedNode.id) && (
                  <span className="inline-flex items-center rounded-md border border-role-agent/40 bg-role-agent/15 px-1.5 py-0.5 text-xs leading-none font-medium text-role-agent">
                    Tutor focus
                  </span>
                )}
              </div>
              <p className="leading-snug font-semibold break-words text-ink">
                <InlineText text={selectedNode.label} />
              </p>
              {selectedNode.detail && (
                <p className="text-ui leading-snug break-words text-ink-muted">
                  <InlineText text={selectedNode.detail} />
                </p>
              )}
            </div>
          ) : selectedMessage && selectedMessageKindMeta ? (
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-ink-faint">Selected step</span>
                {selectedMessage.kind.trim().toLowerCase() !== 'data' ? (
                  <span
                    className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-xs leading-none font-medium ${selectedMessageKindMeta.badgeClass}`}
                  >
                    {selectedMessageKindMeta.label}
                  </span>
                ) : selectedMessageIsErrorData ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-bad/55 bg-bad/[0.12] px-1.5 py-0.5 text-xs leading-none font-medium text-bad">
                    <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
                    Error
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-md border border-role-user/30 bg-role-user/10 px-1.5 py-0.5 text-xs leading-none font-medium text-role-user">
                    Flow
                  </span>
                )}
              </div>
              <p className="leading-snug font-semibold break-words text-ink">
                <InlineText
                  text={nodeById.get(selectedMessage.from)?.label ?? selectedMessage.from}
                />{' '}
                →{' '}
                <InlineText text={nodeById.get(selectedMessage.to)?.label ?? selectedMessage.to} />
              </p>
              <p className="text-ui leading-snug break-words text-ink-muted">
                <EdgeLabel edge={selectedMessage} />
              </p>
              {selectedMessage.detail && (
                <p className="text-note leading-snug break-words text-ink-muted">
                  <InlineText text={selectedMessage.detail} />
                </p>
              )}
            </div>
          ) : null}

          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 @md:mt-0 @md:shrink-0 @md:flex-col @md:items-end">
            <button
              type="button"
              disabled={callbacks.isTutorStreaming}
              onClick={askTutorAboutSelected}
              data-testid="architecture-ask-about-selected"
              className="btn-primary !min-h-10 inline-flex items-center gap-2 whitespace-nowrap"
            >
              <MessageSquare aria-hidden="true" className="size-4" />
              Ask about this
            </button>
            <span className="text-xs text-ink-faint @md:hidden">
              {layout === 'sequence'
                ? 'Select any participant or step above.'
                : 'Select any box or arrow above.'}
            </span>
          </div>
        </div>
      )}

      <Sources indices={diagState?.citations} />
    </div>
  );
}
