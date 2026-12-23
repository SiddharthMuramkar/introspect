'use client';

import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { ArrowRight, Undo2 } from 'lucide-react';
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
  from: string;
  to: string;
  label: string;
  kind: string;
}

const ROLE_NAMES: Record<string, string> = {
  user: 'Person',
  customer: 'Person',
  agent: 'Agent',
  hook: 'Hook',
  tool: 'Tool',
  human: 'Human reviewer',
  policy: 'Policy',
};

/** Outcomes a learner has to tell apart. `said` skips the word when the label already contains it. */
const OUTCOMES: Record<string, { word: string; said: RegExp; className: string }> = {
  allow: { word: 'Allowed', said: /allow/i, className: 'text-ok' },
  deny: { word: 'Denied', said: /den(y|ied|ies)|block/i, className: 'text-bad' },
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

function readEdge(raw: unknown): FlowEdge {
  const e: Record<string, unknown> = isRecord(raw) ? raw : {};
  return {
    from: String(e.from ?? '?'),
    to: String(e.to ?? '?'),
    label: String(e.label ?? e.condition ?? ''),
    kind: String(e.kind ?? ''),
  };
}

/**
 * Reading order, as positions in `ids`: every node comes after the ones that lead to it, and the
 * tutor's order decides between equals. Inside a loop no node is free, so the loop is entered at
 * the first node something already placed leads to.
 */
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

function EdgeLabel({ edge }: { edge: FlowEdge }) {
  const outcome = OUTCOMES[edge.kind];
  if (!outcome) {
    return edge.label ? (
      <span className="text-ink-faint">
        <InlineText text={edge.label} />
      </span>
    ) : null;
  }
  // The colour repeats what the words say, so it is never the only signal.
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
  const surfaceId = context.dataContext.surface?.id ?? 'architecture_diagram_surface';
  const statePath = resolveStatePath(props.statePath, '/architectureDiagram');

  const diagState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Multi-Tool Hook & Escalation Architecture');
  const subtitle = resolveTextProp(context, props.subtitle, '');

  const nodes = Array.isArray(diagState?.nodes) ? diagState.nodes.map(readNode) : [];
  const edges = Array.isArray(diagState?.edges) ? diagState.edges.map(readEdge) : [];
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

  const flow = orderFlow(
    nodes.map((n) => n.id),
    edges,
  ).map((i) => nodes[i]);
  const nodeOf = (id: string) => flow.find((n) => n.id === id);
  const looseEdges = edges.filter((e) => !nodeOf(e.from));

  const handleExplain = () => {
    callbacks.onTriggerCheckpoint({
      name: 'discuss_architecture_checkpoint',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: makeSubmissionId('arch_chk'),
      context: { title },
    });
  };

  return (
    <div className="space-y-6">
      <div className="max-w-[68ch] break-words">
        <h3 className="text-lead leading-snug font-medium">{title}</h3>
        {subtitle && (
          <p className="mt-1 text-ui text-ink-muted">
            <InlineText text={subtitle} />
          </p>
        )}
        {summary && (
          <p className="mt-3 text-ui text-ink-muted">
            <InlineText text={summary} />
          </p>
        )}
      </div>

      <TutorNote state={diagState} />

      {flow.length > 0 && (
        <ol className="panel p-5 text-ui">
          {flow.map((node, position) => {
            // Two nodes can share an id by mistake. The first one owns the connections.
            const outgoing = nodeOf(node.id) === node ? edges.filter((e) => e.from === node.id) : [];
            const isLast = position === flow.length - 1;
            return (
              <li key={position} className={`relative pl-7 ${isLast ? '' : 'pb-6'}`}>
                {!isLast && (
                  <span
                    aria-hidden="true"
                    className="absolute top-3 -bottom-3 left-[5px] w-px bg-ink-faint/50"
                  />
                )}
                <span
                  aria-hidden="true"
                  className={`absolute top-1.5 left-0 size-[11px] rounded-full border-2 ${
                    node.role === 'Hook'
                      ? 'border-accent bg-accent'
                      : 'border-ink-faint bg-surface'
                  }`}
                />
                <div className="min-w-0 break-words">
                  <p>
                    <span className="font-medium">
                      <InlineText text={node.label} />
                    </span>
                    {node.role && node.role.toLowerCase() !== node.label.toLowerCase() && (
                      <span className="ml-2.5 text-note text-ink-faint">{node.role}</span>
                    )}
                  </p>
                  {node.detail && (
                    <p className="mt-0.5 max-w-[68ch] text-ink-muted">
                      <InlineText text={node.detail} />
                    </p>
                  )}
                  {outgoing.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {outgoing.map((edge, i) => {
                        const target = nodeOf(edge.to);
                        const goesBack = target !== undefined && flow.indexOf(target) <= position;
                        const Arrow = goesBack ? Undo2 : ArrowRight;
                        return (
                          <li key={i} className="flex items-start gap-2">
                            <Arrow
                              aria-hidden="true"
                              className="mt-[0.2rem] size-4 shrink-0 text-ink-faint"
                            />
                            <span className="min-w-0">
                              {goesBack ? 'Back to ' : <span className="sr-only">Goes to </span>}
                              <span className="mr-2.5">
                                <InlineText text={target?.label ?? edge.to} />
                              </span>{' '}
                              <EdgeLabel edge={edge} />
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {looseEdges.length > 0 && (
        <ul className="space-y-1 text-ui break-words">
          {looseEdges.map((edge, i) => (
            <li key={i}>
              {edge.from} <span className="text-ink-faint">to</span>{' '}
              <span className="mr-2.5">{nodeOf(edge.to)?.label ?? edge.to}</span>{' '}
              <EdgeLabel edge={edge} />
            </li>
          ))}
        </ul>
      )}

      {steps.length > 0 && (
        <ol className="max-w-[68ch] list-decimal space-y-3 pl-6 text-ui break-words marker:text-ink-faint">
          {steps.map((step, idx) => {
            const s: Record<string, unknown> = isRecord(step) ? step : { detail: String(step) };
            const heading = s.title ?? s.label;
            return (
              <li key={idx} className="pl-1">
                {heading !== undefined && heading !== null && (
                  <span className="mr-2.5 font-medium">
                    <InlineText text={String(heading)} />
                  </span>
                )}
                {typeof s.hook === 'string' && (
                  <span className="text-note text-ink-faint">{s.hook}</span>
                )}
                {typeof s.detail === 'string' && (
                  <p className="text-ink-muted">
                    <InlineText text={s.detail} />
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {flow.length === 0 && looseEdges.length === 0 && steps.length === 0 && (
        <p className="text-ui text-ink-muted">
          There’s no flow to show here yet. Ask the tutor to map it out.
        </p>
      )}

      <button
        type="button"
        disabled={callbacks.isTutorStreaming}
        onClick={handleExplain}
        className="btn-secondary"
      >
        Explain this flow
      </button>

      <Sources indices={diagState?.citations} />
    </div>
  );
}
