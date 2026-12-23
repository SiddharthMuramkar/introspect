'use client';

import React from 'react';
import { Activity, BookMarked, Bug, Layers, X } from 'lucide-react';
import type { CitationRecord, PersistedSurfaceDTO, TelemetryEntry } from '@/lib/contracts';

export interface TelemetryDrawerProps {
  open: boolean;
  onClose: () => void;
  sessionId: string;
  region: string;
  preloadPineconeMs?: number;
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  telemetry: TelemetryEntry[];
  injectWidgetFault: 'retry_then_succeed' | 'force_fallback' | null;
  onChangeInjectWidgetFault: (
    next: 'retry_then_succeed' | 'force_fallback' | null,
  ) => void;
}

function fmtMs(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${Math.round(val)}ms`;
}

function fmtRatio(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${Math.round(val * 100)}%`;
}

export function TelemetryDrawer({
  open,
  onClose,
  sessionId,
  region,
  preloadPineconeMs,
  surfaces,
  citations,
  telemetry,
  injectWidgetFault,
  onChangeInjectWidgetFault,
}: TelemetryDrawerProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs">
      <div
        className="flex h-full w-full max-w-xl flex-col border-l border-slate-800 bg-slate-950 text-slate-100 shadow-2xl"
        role="dialog"
        aria-label="Prototype Telemetry & A2UI Inspector"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Activity className="h-4 w-4 text-indigo-400" />
              Telemetry &amp; A2UI Inspector
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-400">
              session={sessionId.slice(0, 12)} · region={region}
              {preloadPineconeMs !== undefined ? ` · preload=${fmtMs(preloadPineconeMs)}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close telemetry drawer"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
          {/* Fault Injection Debug Toggle */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-slate-200">
                <Bug className="h-3.5 w-3.5 text-amber-400" />
                Widget Fault Injection (Test Only)
              </div>
              <select
                value={injectWidgetFault ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  onChangeInjectWidgetFault(
                    v === 'retry_then_succeed' || v === 'force_fallback' ? v : null,
                  );
                }}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-200"
              >
                <option value="">None (normal)</option>
                <option value="retry_then_succeed">retry_then_succeed</option>
                <option value="force_fallback">force_fallback</option>
              </select>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Injects server-side A2UI validation failure on the next Tutor turn to verify
              auto-repair and non-destructive fallback.
            </p>
          </section>

          {/* Active Surfaces */}
          <section>
            <div className="mb-2 flex items-center gap-2 font-semibold uppercase tracking-wider text-slate-400">
              <Layers className="h-3.5 w-3.5 text-indigo-400" />
              Active A2UI Surfaces ({surfaces.length})
            </div>
            {surfaces.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-slate-500">
                No surfaces registered yet.
              </div>
            ) : (
              <div className="overflow-hidden rounded-lg border border-slate-800">
                <table className="w-full text-left font-mono text-[11px]">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="px-3 py-2">Surface ID</th>
                      <th className="px-3 py-2">Placement</th>
                      <th className="px-3 py-2">Widget</th>
                      <th className="px-3 py-2 text-right">Rev</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 bg-slate-950">
                    {surfaces.map((s) => (
                      <tr key={s.surfaceId}>
                        <td className="px-3 py-2 text-slate-200">{s.surfaceId}</td>
                        <td className="px-3 py-2 text-cyan-300">{s.placement}</td>
                        <td className="px-3 py-2 text-indigo-300">{s.widgetKind}</td>
                        <td className="px-3 py-2 text-right text-slate-300">{s.revision}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Citations Index */}
          <section>
            <div className="mb-2 flex items-center gap-2 font-semibold uppercase tracking-wider text-slate-400">
              <BookMarked className="h-3.5 w-3.5 text-emerald-400" />
              Citation Index ({citations.length})
            </div>
            {citations.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-slate-500">
                No citations loaded yet.
              </div>
            ) : (
              <div className="space-y-1.5">
                {citations.map((c) => (
                  <div
                    key={`${c.index}-${c.chunkId}`}
                    className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-indigo-300">
                          [{c.index}]
                        </span>
                        <span className="font-medium text-slate-200">{c.docTitle}</span>
                      </div>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                        {c.scopeStatus} · {c.sourceStage}
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400">
                      {c.headingPath}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Per-turn Latency & Token Metrics */}
          <section>
            <div className="mb-2 font-semibold uppercase tracking-wider text-slate-400">
              Turn &amp; RPC Metrics ({telemetry.length})
            </div>
            {telemetry.length === 0 ? (
              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-slate-500">
                No telemetry events recorded yet.
              </div>
            ) : (
              <div className="space-y-2">
                {[...telemetry].reverse().map((entry, idx) => (
                  <div
                    key={entry.id ?? `${entry.eventType}-${idx}`}
                    className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 font-mono text-[11px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-indigo-300">{entry.eventType}</span>
                      <span className="text-slate-400">
                        {entry.modelId ?? 'rpc'}
                        {entry.reasoningEffort ? ` (${entry.reasoningEffort})` : ''}
                      </span>
                    </div>

                    <div className="mt-2 grid grid-cols-3 gap-2 text-[10px] text-slate-300">
                      <div>TTFC: {fmtMs(entry.ttfcMs)}</div>
                      <div>TTFP: {fmtMs(entry.ttfpMs)}</div>
                      <div>Total: {fmtMs(entry.totalMs)}</div>
                      <div>Overhead: {fmtMs(entry.serverOverheadMs)}</div>
                      <div>Pinecone: {fmtMs(entry.pineconeMs)}</div>
                      <div>RPC: {fmtMs(entry.rpcMs)}</div>
                      <div>In tok: {entry.promptTokens ?? '—'}</div>
                      <div>Out tok: {entry.completionTokens ?? '—'}</div>
                      <div>
                        Cached: {entry.cachedTokens ?? '—'} ({fmtRatio(entry.prefixCacheRatio)})
                      </div>
                    </div>

                    {(entry.widgetValid !== undefined ||
                      entry.widgetRetried ||
                      entry.fallbackUsed ||
                      entry.traceresponse) && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-800 pt-1.5 text-[10px] text-slate-400">
                        {entry.widgetValid !== null && entry.widgetValid !== undefined && (
                          <span
                            className={
                              entry.widgetValid ? 'text-emerald-300' : 'text-rose-300'
                            }
                          >
                            widgetValid={String(entry.widgetValid)}
                          </span>
                        )}
                        {entry.widgetRetried && (
                          <span className="text-amber-300">retried=true</span>
                        )}
                        {entry.fallbackUsed && (
                          <span className="text-rose-300">fallback=true</span>
                        )}
                        {entry.traceresponse && (
                          <span className="truncate text-slate-500">
                            trace={entry.traceresponse}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
