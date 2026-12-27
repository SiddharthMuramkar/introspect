'use client';

import React, { useMemo } from 'react';
import type { CitationRecord } from '@/lib/contracts';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { tokenizeInline, type InlineToken } from '@/lib/text/inline-tokens';
import { SOURCE_CARD_ID } from './SourceCard';

export interface CitationTextProps {
  text: string;
  citations: CitationRecord[];
  onOpenCitation: (index: number, pill: HTMLElement) => void;
  /** Compact 15px scale for Tutor & Debrief sidebar threads so replies match user bubble scale. */
  compact?: boolean;
}

type BlockNode =
  | { kind: 'code'; content: string }
  | { kind: 'hr' }
  | { kind: 'heading'; level: number; content: string }
  | { kind: 'blockquote'; content: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'p'; content: string };

const RE_HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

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

    // Horizontal rule (---, ***, ___)
    if (RE_HR.test(line)) {
      blocks.push({ kind: 'hr' });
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
      !RE_HR.test(lines[i]) &&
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
 * - Supports `inline code`, **bold**, *italic*, balanced prose "quoted phrases", and server-verified [n] citation pills ONLY.
 * - Markdown links [label](url) render strictly as plain untrusted text (never clickable <a> tags).
 * - Raw HTML tags (<script>, <img>, etc.) and bare URLs render strictly as escaped literal text.
 */
function renderInlineTokens(
  tokens: InlineToken[],
  verifiedCitationsByIndex: Map<number, CitationRecord>,
  onOpenCitation: (index: number, pill: HTMLElement) => void,
  keyPrefix: string
): React.ReactNode[] {
  return tokens.map((token, partIdx) => {
    switch (token.kind) {
      case 'text':
        return token.value;
      case 'code':
        return <code key={`${keyPrefix}-c-${partIdx}`}>{token.value}</code>;
      case 'bold':
        return (
          <strong key={`${keyPrefix}-b-${partIdx}`}>
            {renderInlineTokens(
              token.children,
              verifiedCitationsByIndex,
              onOpenCitation,
              `${keyPrefix}-bi-${partIdx}`
            )}
          </strong>
        );
      case 'italic':
        return (
          <em key={`${keyPrefix}-i-${partIdx}`}>
            {renderInlineTokens(
              token.children,
              verifiedCitationsByIndex,
              onOpenCitation,
              `${keyPrefix}-em-${partIdx}`
            )}
          </em>
        );
      case 'quote':
        return (
          <span key={`${keyPrefix}-q-${partIdx}`} className="prose-quote">
            &quot;
            {renderInlineTokens(
              token.children,
              verifiedCitationsByIndex,
              onOpenCitation,
              `${keyPrefix}-qi-${partIdx}`
            )}
            &quot;
          </span>
        );
      case 'link':
        // Defensive fallback: links are neutralized by tokenizeInline(linkMode: 'neutralize').
        return (
          <React.Fragment key={`${keyPrefix}-l-${partIdx}`}>
            {renderInlineTokens(
              token.children,
              verifiedCitationsByIndex,
              onOpenCitation,
              `${keyPrefix}-li-${partIdx}`
            )}
          </React.Fragment>
        );
      case 'citation': {
        const cit = verifiedCitationsByIndex.get(token.index);
        if (cit) {
          return (
            <button
              key={`${keyPrefix}-cit-${partIdx}`}
              type="button"
              className="citation-pill"
              popoverTarget={SOURCE_CARD_ID}
              data-citation-index={token.index}
              aria-label={`Source ${token.index}: ${cit.docTitle}`}
              onClick={(e) => onOpenCitation(token.index, e.currentTarget)}
            >
              {token.index}
            </button>
          );
        }
        // Unverified citation number renders as inert plain text
        return token.raw;
      }
    }
  });
}

type TokenizedBlockNode =
  | { kind: 'code'; content: string }
  | { kind: 'hr' }
  | { kind: 'heading'; level: number; tokens: InlineToken[] }
  | { kind: 'blockquote'; tokens: InlineToken[] }
  | { kind: 'ul'; items: InlineToken[][] }
  | { kind: 'ol'; items: InlineToken[][] }
  | { kind: 'p'; tokens: InlineToken[] };

function tokenizeUntrustedInline(text: string): InlineToken[] {
  return tokenizeInline(text, {
    quoteMode: 'prose',
    linkMode: 'neutralize',
    citations: true,
  });
}

function tokenizeBlocks(raw: string): TokenizedBlockNode[] {
  return parseBlocks(raw).map((block): TokenizedBlockNode => {
    switch (block.kind) {
      case 'code':
      case 'hr':
        return block;
      case 'heading':
        return {
          kind: 'heading',
          level: block.level,
          tokens: tokenizeUntrustedInline(block.content),
        };
      case 'blockquote':
        return {
          kind: 'blockquote',
          tokens: tokenizeUntrustedInline(block.content),
        };
      case 'ul':
        return {
          kind: 'ul',
          items: block.items.map(tokenizeUntrustedInline),
        };
      case 'ol':
        return {
          kind: 'ol',
          items: block.items.map(tokenizeUntrustedInline),
        };
      case 'p':
        return {
          kind: 'p',
          tokens: tokenizeUntrustedInline(block.content),
        };
    }
  });
}

function CitationTextImpl({
  text,
  citations,
  onOpenCitation,
  compact = false,
}: CitationTextProps) {
  const verifiedCitationsByIndex = useMemo(() => {
    const map = new Map<number, CitationRecord>();
    for (const c of citations) {
      if (isAllowedOfficialUrl(c.citationUrl)) {
        map.set(c.index, c);
      }
    }
    return map;
  }, [citations]);

  const tokenizedBlocks = useMemo(() => tokenizeBlocks(text), [text]);

  const renderedBlocks = useMemo(
    () =>
      tokenizedBlocks.map((block, idx) => {
        const key = `blk-${idx}`;
        if (block.kind === 'code') {
          return (
            <pre key={key}>
              <code>{block.content}</code>
            </pre>
          );
        }
        if (block.kind === 'hr') {
          return <hr key={key} />;
        }
        if (block.kind === 'heading') {
          const children = renderInlineTokens(
            block.tokens,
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
              {renderInlineTokens(block.tokens, verifiedCitationsByIndex, onOpenCitation, key)}
            </blockquote>
          );
        }
        if (block.kind === 'ul') {
          return (
            <ul key={key}>
              {block.items.map((itemTokens, j) => (
                <li key={`${key}-li-${j}`}>
                  {renderInlineTokens(
                    itemTokens,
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
              {block.items.map((itemTokens, j) => (
                <li key={`${key}-oli-${j}`}>
                  {renderInlineTokens(
                    itemTokens,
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
            {renderInlineTokens(block.tokens, verifiedCitationsByIndex, onOpenCitation, key)}
          </p>
        );
      }),
    [tokenizedBlocks, verifiedCitationsByIndex, onOpenCitation]
  );

  return (
    <div className={compact ? 'prose-tutor prose-tutor-compact' : 'prose-tutor'}>
      {renderedBlocks}
    </div>
  );
}

export const CitationText = React.memo(CitationTextImpl);
