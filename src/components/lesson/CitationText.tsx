'use client';

import { useMemo, type MouseEvent } from 'react';
import { marked } from 'marked';
import type { CitationRecord } from '@/lib/contracts';
import { SOURCE_CARD_ID } from './SourceCard';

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

/** Turns [n] in prose into a pill. Code, tags and numbers without a matching source stay as written. */
function injectCitationPills(html: string, citations: CitationRecord[]): string {
  const titles = new Map(citations.map((c) => [c.index, c.docTitle]));
  const parts = html.split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>|<[^>]+>)/gi);
  return parts
    .map((segment) => {
      if (!segment || segment.startsWith('<')) return segment;
      return segment.replace(/\[(\d+)\]/g, (written, num: string) => {
        const title = titles.get(Number(num));
        if (title === undefined) return written;
        return `<button type="button" class="citation-pill" popovertarget="${SOURCE_CARD_ID}" data-citation-index="${num}" aria-label="Source ${num}: ${escapeHtml(title)}">${num}</button>`;
      });
    })
    .join('');
}

export interface CitationTextProps {
  text: string;
  citations: CitationRecord[];
  onOpenCitation: (index: number, pill: HTMLElement) => void;
}

export function CitationText({ text, citations, onOpenCitation }: CitationTextProps) {
  const html = useMemo(() => {
    const safeRenderer = new marked.Renderer();
    safeRenderer.html = ({ text: htmlText }) => escapeHtml(htmlText);
    const rawHtml = marked.parse(text, {
      async: false,
      gfm: true,
      breaks: true,
      renderer: safeRenderer,
    }) as string;

    return injectCitationPills(sanitizeHtml(rawHtml), citations);
  }, [text, citations]);

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    const pill = (e.target as HTMLElement).closest<HTMLElement>('button[data-citation-index]');
    if (pill) onOpenCitation(Number(pill.dataset.citationIndex), pill);
  };

  return (
    <div
      className="prose-tutor"
      onClick={handleClick}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
