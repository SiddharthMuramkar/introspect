'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import type {
  CitationRecord,
  PersistedSurfaceDTO,
  TelemetryEntry,
} from '@/lib/contracts';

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

function Metric({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-ink-faint">{name}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

function TurnDetails({ entry }: { entry: TelemetryEntry }) {
  return (
    <details>
      <summary className="py-2.5 marker:text-ink-faint">
        <span className="inline-grid w-[calc(100%-1.5rem)] grid-cols-[minmax(0,1fr)_auto] gap-x-4 align-top">
          <span className="break-words">{entry.eventType}</span>
          <span className="tabular-nums">{fmtMs(entry.totalMs ?? entry.rpcMs)}</span>
          <span className="col-span-2 text-note break-words text-ink-faint">
            {entry.modelId ?? 'rpc'}
          </span>
        </span>
      </summary>
      <dl className="grid grid-cols-1 gap-x-10 gap-y-1 pb-4 pl-5 text-note sm:grid-cols-2">
        <Metric name="First content">{fmtMs(entry.ttfcMs)}</Metric>
        <Metric name="First prose">{fmtMs(entry.ttfpMs)}</Metric>
        <Metric name="Total">{fmtMs(entry.totalMs)}</Metric>
        <Metric name="Server overhead">{fmtMs(entry.serverOverheadMs)}</Metric>
        <Metric name="Pinecone">{fmtMs(entry.pineconeMs)}</Metric>
        <Metric name="RPC">{fmtMs(entry.rpcMs)}</Metric>
        <Metric name="Tokens in">{entry.promptTokens ?? '—'}</Metric>
        <Metric name="Tokens out">{entry.completionTokens ?? '—'}</Metric>
        <Metric name="Tokens cached">
          {entry.cachedTokens ?? '—'} ({fmtRatio(entry.prefixCacheRatio)})
        </Metric>
        {entry.widgetValid !== null && entry.widgetValid !== undefined && (
          <Metric name="Widget valid">
            <span className={entry.widgetValid ? 'text-ok' : 'text-bad'}>
              {entry.widgetValid ? 'Yes' : 'No'}
            </span>
          </Metric>
        )}
        {entry.widgetRetried && (
          <Metric name="Widget retried">
            <span className="text-warn">Yes</span>
          </Metric>
        )}
        {entry.fallbackUsed && (
          <Metric name="Fell back to chat">
            <span className="text-bad">Yes</span>
          </Metric>
        )}
        {entry.traceresponse && (
          <div className="flex gap-3 sm:col-span-2">
            <dt className="text-ink-faint">Trace</dt>
            <dd className="min-w-0 font-mono break-all">{entry.traceresponse}</dd>
          </div>
        )}
      </dl>
    </details>
  );
}

/** Read-only diagnostics drawer (zero model or reasoning-effort controls). */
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
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open === open) return;
    if (open) {
      document.activeElement?.closest<HTMLElement>('[popover]')?.hidePopover();
      dialog.showModal();
    } else {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      onClose={onClose}
      aria-labelledby="diagnostics-title"
      className="side-panel"
    >
      {open && (
        <>
          <div className="sticky top-0 flex items-center justify-between gap-5 border-b border-line bg-canvas px-5 py-3">
            <h1 id="diagnostics-title" className="text-lead font-medium">
              Diagnostics
            </h1>
            <form method="dialog">
              <button type="submit" className="btn-quiet">
                Close
              </button>
            </form>
          </div>

          <div className="space-y-10 px-5 py-6 text-ui">
            <section aria-labelledby="diagnostics-fault-section">
              <h2 id="diagnostics-fault-section" className="font-medium">
                Widget resilience
              </h2>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                <div className="max-w-[19rem]">
                  <label htmlFor="diagnostics-fault">Break the next widget</label>
                  <p id="diagnostics-fault-help" className="text-note text-ink-faint">
                    For testing. The server rejects it, so you can check that the lesson recovers.
                  </p>
                </div>
                <select
                  id="diagnostics-fault"
                  aria-describedby="diagnostics-fault-help"
                  value={injectWidgetFault ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    onChangeInjectWidgetFault(
                      v === 'retry_then_succeed' || v === 'force_fallback' ? v : null,
                    );
                  }}
                  className="field"
                >
                  <option value="">Off</option>
                  <option value="retry_then_succeed">Once, then recover</option>
                  <option value="force_fallback">Every time</option>
                </select>
              </div>
            </section>

            <section aria-labelledby="diagnostics-widgets">
              <h2 id="diagnostics-widgets" className="font-medium">
                Open widgets
              </h2>
              {surfaces.length === 0 ? (
                <p className="mt-2 text-ink-faint">None yet.</p>
              ) : (
                <div
                  role="region"
                  aria-labelledby="diagnostics-widgets"
                  tabIndex={0}
                  className="mt-2 overflow-x-auto"
                >
                  <table className="w-full text-left text-note whitespace-nowrap">
                    <thead className="text-ink-faint">
                      <tr>
                        <th scope="col" className="py-1.5 pr-5 font-normal">
                          ID
                        </th>
                        <th scope="col" className="py-1.5 pr-5 font-normal">
                          Place
                        </th>
                        <th scope="col" className="py-1.5 pr-5 font-normal">
                          Kind
                        </th>
                        <th scope="col" className="py-1.5 text-right font-normal">
                          Revision
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line border-t border-line">
                      {surfaces.map((s) => (
                        <tr key={s.surfaceId}>
                          <td className="py-2 pr-5 font-mono">{s.surfaceId}</td>
                          <td className="py-2 pr-5">{s.placement}</td>
                          <td className="py-2 pr-5">{s.widgetKind}</td>
                          <td className="py-2 text-right tabular-nums">{s.revision}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section aria-labelledby="diagnostics-sources">
              <h2 id="diagnostics-sources" className="font-medium">
                Sources
              </h2>
              {citations.length === 0 ? (
                <p className="mt-2 text-ink-faint">None yet.</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {citations.map((c) => (
                    <li key={`${c.index}-${c.chunkId}`} className="flex gap-3">
                      <span className="w-6 shrink-0 text-right text-ink-faint tabular-nums">
                        {c.index}
                      </span>
                      <div className="min-w-0 break-words">
                        <p>{c.docTitle}</p>
                        <p className="text-note text-ink-faint">{c.headingPath}</p>
                        <p className="text-note text-ink-faint">
                          {c.scopeStatus}, from {c.sourceStage}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="diagnostics-turns">
              <h2 id="diagnostics-turns" className="font-medium">
                Turns and calls
              </h2>
              {telemetry.length === 0 ? (
                <p className="mt-2 text-ink-faint">None yet.</p>
              ) : (
                <ul className="mt-2 divide-y divide-line border-y border-line">
                  {telemetry
                    .map((entry, i) => (
                      <li key={entry.id ?? `${entry.eventType}-${i}`}>
                        <TurnDetails entry={entry} />
                      </li>
                    ))
                    .reverse()}
                </ul>
              )}
            </section>

            <p className="text-note break-words text-ink-faint">
              Session <span className="font-mono break-all">{sessionId}</span>, region {region}
              {preloadPineconeMs !== undefined
                ? `, sources loaded in ${fmtMs(preloadPineconeMs)}`
                : ''}
            </p>
          </div>
        </>
      )}
    </dialog>
  );
}
