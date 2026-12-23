'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import { BookOpen, ExternalLink, X } from 'lucide-react';
import type { CitationRecord } from '@/lib/contracts';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHtml(html: string): string {
  return html
    .replace(
      /<\s*(script|iframe|object|embed|style|svg|math|form|input|textarea|button|select|option|link|meta|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
      '',
    )
    .replace(
      /<\s*(script|iframe|object|embed|style|svg|math|form|input|textarea|button|select|option|link|meta|base)\b[^>]*\/?>/gi,
      '',
    )
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\shref\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, ' href="#"');
}

function injectCitationButtons(html: string): string {
  // Split out <pre>...</pre>, <code>...</code>, and HTML tags so we only replace [n] in prose text
  const parts = html.split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>|<[^>]+>)/gi);
  return parts
    .map((segment) => {
      if (!segment || segment.startsWith('<')) return segment;
      return segment.replace(/\[(\d+)\]/g, (_match, num: string) => {
        return `<button type="button" class="citation-pill" data-citation-index="${num}" aria-label="View citation ${num}">[${num}]</button>`;
      });
    })
    .join('');
}

function isSafeExternalUrl(url: string): boolean {
  return url.startsWith('https://') || url.startsWith('http://');
}

export interface CitationTextProps {
  text: string;
  citations: CitationRecord[];
  activeCitationIndex?: number | null;
  onActiveCitationChange?: (index: number | null) => void;
}

export function CitationText({
  text,
  citations,
  activeCitationIndex,
  onActiveCitationChange,
}: CitationTextProps) {
  const [localActiveIndex, setLocalActiveIndex] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const selectedIndex =
    activeCitationIndex !== undefined ? activeCitationIndex : localActiveIndex;

  const setSelectedIndex = (next: number | null) => {
    if (onActiveCitationChange) {
      onActiveCitationChange(next);
    } else {
      setLocalActiveIndex(next);
    }
  };

  const renderedHtml = useMemo(() => {
    const safeRenderer = new marked.Renderer();
    safeRenderer.html = ({ text: htmlText }) => escapeHtml(htmlText);
    const rawHtml = marked.parse(text, {
      async: false,
      gfm: true,
      breaks: true,
      renderer: safeRenderer,
    }) as string;

    const clean = sanitizeHtml(rawHtml);
    return injectCitationButtons(clean);
  }, [text]);

  const citationMap = useMemo(() => {
    const map = new Map<number, CitationRecord>();
    for (const c of citations) {
      map.set(c.index, c);
    }
    return map;
  }, [citations]);

  useEffect(() => {
    if (selectedIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedIndex(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedIndex]);

  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest<HTMLButtonElement>('button[data-citation-index]');
    if (!btn) return;
    const idx = Number(btn.dataset.citationIndex);
    if (!Number.isFinite(idx)) return;
    setSelectedIndex(selectedIndex === idx ? null : idx);
  };

  const activeCitation = selectedIndex !== null ? citationMap.get(selectedIndex) : undefined;

  return (
    <div ref={containerRef} className="relative">
      <div
        className="prose-tutor"
        onClick={handleContainerClick}
        dangerouslySetInnerHTML={{ __html: renderedHtml }}
      />

      {selectedIndex !== null && (
        <div
          role="dialog"
          aria-label={`Citation ${selectedIndex}`}
          className="mt-2.5 rounded-xl border border-indigo-500/40 bg-slate-950/95 p-3.5 text-xs shadow-xl shadow-black/50"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded bg-indigo-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-300">
                <BookOpen className="h-3 w-3" />[{selectedIndex}]
              </span>
              {activeCitation ? (
                <>
                  <span className="font-semibold text-slate-100">{activeCitation.docTitle}</span>
                  <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                    {activeCitation.scopeStatus}
                  </span>
                </>
              ) : (
                <span className="text-slate-400">Citation metadata unavailable</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSelectedIndex(null)}
              aria-label="Close citation"
              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeCitation && (
            <>
              <div className="mt-1 font-mono text-[11px] text-slate-400">
                {activeCitation.headingPath}
              </div>
              <p className="mt-2 rounded-lg border border-slate-800 bg-slate-900/80 p-2.5 leading-relaxed text-slate-300">
                {activeCitation.excerpt}
              </p>
              {isSafeExternalUrl(activeCitation.citationUrl) && (
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                    Source: {activeCitation.sourceStage}
                  </span>
                  <a
                    href={activeCitation.citationUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-indigo-300 hover:text-indigo-200 hover:underline"
                  >
                    Open official docs
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
