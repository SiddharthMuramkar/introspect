'use client';

import React, { useMemo } from 'react';
import type { CitationRecord } from '@/lib/contracts';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { SOURCE_CARD_ID } from './SourceCard';

export interface CitationTextProps {
  text: string;
  citations: CitationRecord[];
  onOpenCitation: (index: number, pill: HTMLElement) => void;
}

type BlockNode =
  | { kind: 'code'; content: string }
  | { kind: 'heading'; level: number; content: string }
  | { kind: 'blockquote'; content: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'p'; content: string };

/**
 * Lightweight, 100% untrusted-text block parser (ZERO dangerouslySetInnerHTML,
 * ZERO raw HTML interpretation, ZERO raw clickable arbitrary URLs).
 */
function parseBlocks(raw: string): BlockNode[] {
  const blocks: BlockNode[] = [];
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push({ kind: 'code', content: codeLines.join('\n') });
      continue;
    }

    // Blank line
    if (line.trim().length === 0) {
      i += 1;
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1].length,
        content: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', content: quoteLines.join('\n') });
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, '').trim());
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, '').trim());
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    // Paragraph: collect contiguous plain lines
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim().length > 0 &&
      !/^\s*```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: 'p', content: paraLines.join('\n') });
  }

  return blocks;
}

/**
 * Renders inline untrusted text safely as React children:
 * - Supports `inline code`, **bold**, and server-verified [n] citation pills ONLY.
 * - Markdown links [label](url) render strictly as plain untrusted text (never clickable <a> tags).
 * - Raw HTML tags (<script>, <img>, etc.) and bare URLs render strictly as escaped literal text.
 */
function renderInlineUntrusted(
  text: string,
  verifiedCitationsByIndex: Map<number, CitationRecord>,
  onOpenCitation: (index: number, pill: HTMLElement) => void,
  keyPrefix: string
): React.ReactNode[] {
  // Neutralize markdown links [label](url) to plain untrusted label text before tokenization
  const neutralized = text.replace(/\[([^\]]+)\]\(\s*[^)\s][^)]*\)/g, '$1');

  const nodes: React.ReactNode[] = [];
  // Match inline code (`...`), bounded bold (**...**) or italic (*...*) that may wrap inline code spans
  // (including `*` inside backticks) while preserving un-backticked globs/math/wildcards, or citation handle ([12])
  const tokenRegex =
    /(`[^`]+`|(?<![/*A-Za-z0-9])\*\*(?:`[^`]+`|[^\s*/`)\]}])(?:(?:`[^`]+`|[^*\n`])*?(?:`[^`]+`|[^\s*/`]))?\*\*(?![/*A-Za-z0-9])|(?<![/*A-Za-z0-9.])\*(?:`[^`]+`|[^\s*/`)\]}.,;:"'!?])(?:(?:`[^`]+`|[^*\n`])*?(?:`[^`]+`|[^\s*/`(\[{]))?\*(?![/*A-Za-z0-9])|\[(\d{1,3})\])/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRegex.exec(neutralized)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(neutralized.slice(lastIdx, match.index));
    }
    const token = match[0];
    const citNumStr = match[2];

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(<code key={`${keyPrefix}-c-${partIdx}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 5) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${partIdx}`}>
          {renderInlineUntrusted(
            token.slice(2, -2),
            verifiedCitationsByIndex,
            onOpenCitation,
            `${keyPrefix}-bi-${partIdx}`
          )}
        </strong>
      );
    } else if (
      token.startsWith('*') &&
      token.endsWith('*') &&
      !token.startsWith('**') &&
      token.length >= 3
    ) {
      nodes.push(
        <em key={`${keyPrefix}-i-${partIdx}`}>
          {renderInlineUntrusted(
            token.slice(1, -1),
            verifiedCitationsByIndex,
            onOpenCitation,
            `${keyPrefix}-em-${partIdx}`
          )}
        </em>
      );
    } else if (citNumStr) {
      const citIndex = Number(citNumStr);
      const cit = verifiedCitationsByIndex.get(citIndex);
      if (cit) {
        nodes.push(
          <button
            key={`${keyPrefix}-cit-${partIdx}`}
            type="button"
            className="citation-pill"
            popoverTarget={SOURCE_CARD_ID}
            data-citation-index={citIndex}
            aria-label={`Source ${citIndex}: ${cit.docTitle}`}
            onClick={(e) => onOpenCitation(citIndex, e.currentTarget)}
          >
            {citIndex}
          </button>
        );
      } else {
        // Unverified citation number renders as inert plain text
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }

    lastIdx = match.index + token.length;
    partIdx += 1;
  }

  if (lastIdx < neutralized.length) {
    nodes.push(neutralized.slice(lastIdx));
  }

  return nodes;
}

export function CitationText({ text, citations, onOpenCitation }: CitationTextProps) {
  const verifiedCitationsByIndex = useMemo(() => {
    const map = new Map<number, CitationRecord>();
    for (const c of citations) {
      if (isAllowedOfficialUrl(c.citationUrl)) {
        map.set(c.index, c);
      }
    }
    return map;
  }, [citations]);

  const blocks = useMemo(() => parseBlocks(text), [text]);

  return (
    <div className="prose-tutor">
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        if (block.kind === 'code') {
          return (
            <pre key={key}>
              <code>{block.content}</code>
            </pre>
          );
        }
        if (block.kind === 'heading') {
          const children = renderInlineUntrusted(
            block.content,
            verifiedCitationsByIndex,
            onOpenCitation,
            key
          );
          if (block.level <= 2) return <h3 key={key}>{children}</h3>;
          return <h4 key={key}>{children}</h4>;
        }
        if (block.kind === 'blockquote') {
          return (
            <blockquote key={key}>
              {renderInlineUntrusted(block.content, verifiedCitationsByIndex, onOpenCitation, key)}
            </blockquote>
          );
        }
        if (block.kind === 'ul') {
          return (
            <ul key={key}>
              {block.items.map((item, j) => (
                <li key={`${key}-li-${j}`}>
                  {renderInlineUntrusted(
                    item,
                    verifiedCitationsByIndex,
                    onOpenCitation,
                    `${key}-li-${j}`
                  )}
                </li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ol') {
          return (
            <ol key={key}>
              {block.items.map((item, j) => (
                <li key={`${key}-oli-${j}`}>
                  {renderInlineUntrusted(
                    item,
                    verifiedCitationsByIndex,
                    onOpenCitation,
                    `${key}-oli-${j}`
                  )}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={key}>
            {renderInlineUntrusted(block.content, verifiedCitationsByIndex, onOpenCitation, key)}
          </p>
        );
      })}
    </div>
  );
}
