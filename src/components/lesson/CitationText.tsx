'use client';

import React, { useMemo } from 'react';
import type { CitationRecord } from '@/lib/contracts';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { markKey } from '@/lib/lesson/source-words';
import { tokenizeInline, type InlineToken } from '@/lib/text/inline-tokens';
import { SOURCE_CARD_ID } from './SourceCard';

export interface CitationTextProps {
  text: string;
  citations: CitationRecord[];
  /** `excerpt` is given for a mark whose card starts at its own fact. */
  onOpenCitation: (index: number, pill: HTMLElement, excerpt?: string) => void;
  /** Compact 15px scale for Tutor & Debrief sidebar threads so replies match user bubble scale. */
  compact?: boolean;
}

interface OrderedListItemNode {
  rawNumber: number;
  displayNumber: number;
  content: string;
}

type BlockNode =
  | { kind: 'code'; content: string }
  | { kind: 'hr' }
  | { kind: 'heading'; level: number; content: string }
  | { kind: 'blockquote'; content: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: OrderedListItemNode[]; allOnes: boolean }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'p'; content: string };

const RE_HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const RE_OL_ITEM = /^\s*(\d+)\.\s+(.*)$/;
const RE_TABLE_SEP_CELL = /^:?-{1,}:?$/;
const RE_PARTIAL_TABLE_SEP_WITH_PIPE = /^\s*\|[\s:|-]*$/;
const RE_PARTIAL_TABLE_SEP_NO_LEADING_PIPE = /^\s*:?-{2,}:?\s*\|[\s:|-]*$/;

function hasUnescapedPipeOutsideCode(line: string): boolean {
  let inCode = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '`') {
      inCode = !inCode;
      continue;
    }
    if (!inCode && ch === '\\' && line[i + 1] === '|') {
      i += 1;
      continue;
    }
    if (!inCode && ch === '|') {
      return true;
    }
  }
  return false;
}

function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (!inCode && ch === '\\' && line[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (!inCode && ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());

  const trimmed = line.trim();
  if (trimmed.startsWith('|') && cells.length > 0 && cells[0] === '') {
    cells.shift();
  }
  const endsWithUnescapedPipe =
    trimmed.endsWith('|') && !/(?:^|[^\\])(?:\\\\)*\\\|$/.test(trimmed);
  if (endsWithUnescapedPipe && cells.length > 0 && cells[cells.length - 1] === '') {
    cells.pop();
  }
  return cells;
}

function isTableHeaderCandidate(line: string): string[] | null {
  if (!hasUnescapedPipeOutsideCode(line)) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const trimmed = line.trim();
  const hasOuterPipes = trimmed.startsWith('|') && trimmed.endsWith('|');
  if (cells.length < 2 && !hasOuterPipes) return null;
  if (!cells.some((c) => c.length > 0)) return null;
  return cells;
}

function isTableSeparatorLine(
  line: string,
  headerLine: string,
  headerColCount: number,
  isLastLine: boolean
): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return false;

  // Complete separator line (contains at least one dash per cell)
  if (hasUnescapedPipeOutsideCode(line)) {
    const cells = splitTableRow(line);
    if (
      cells.length > 0 &&
      (cells.length >= 2 || cells.length === headerColCount) &&
      cells.every((c) => RE_TABLE_SEP_CELL.test(c))
    ) {
      return true;
    }
  }

  // Streaming partial second line: hide raw pipes/dashes as soon as the separator line starts arriving
  if (isLastLine && trimmed.includes('-')) {
    if (headerLine.trim().startsWith('|') && RE_PARTIAL_TABLE_SEP_WITH_PIPE.test(line)) {
      return true;
    }
    if (RE_PARTIAL_TABLE_SEP_NO_LEADING_PIPE.test(line)) {
      return true;
    }
  }

  return false;
}

function isTableStartAt(lines: string[], index: number): string[] | null {
  if (index + 1 >= lines.length) return null;
  const headers = isTableHeaderCandidate(lines[index]);
  if (!headers) return null;
  const isLastLine = index + 1 === lines.length - 1;
  if (!isTableSeparatorLine(lines[index + 1], lines[index], headers.length, isLastLine)) {
    return null;
  }
  return headers;
}

function normalizeTableRowCells(cells: string[], columnCount: number): string[] {
  const out = cells.slice(0, columnCount);
  while (out.length < columnCount) {
    out.push('');
  }
  return out;
}

function isBlockStarter(lines: string[], idx: number): boolean {
  const line = lines[idx];
  return (
    /^\s*```/.test(line) ||
    RE_HR.test(line) ||
    /^#{1,4}\s+/.test(line) ||
    /^\s*>\s?/.test(line) ||
    /^\s*[-*]\s+/.test(line) ||
    RE_OL_ITEM.test(line) ||
    isTableStartAt(lines, idx) !== null
  );
}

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

    // GFM pipe table (including streaming once the separator line begins arriving)
    const tableHeaders = isTableStartAt(lines, i);
    if (tableHeaders) {
      i += 2; // consume header + separator
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i];
        if (rowLine.trim().length === 0) break;
        if (
          /^\s*```/.test(rowLine) ||
          RE_HR.test(rowLine) ||
          /^#{1,4}\s+/.test(rowLine) ||
          /^\s*>\s?/.test(rowLine) ||
          /^\s*[-*]\s+/.test(rowLine) ||
          RE_OL_ITEM.test(rowLine)
        ) {
          break;
        }
        if (!hasUnescapedPipeOutsideCode(rowLine)) break;

        // Suppress a bare trailing pipe line (e.g. "|" arriving before the first cell while streaming)
        const trimmedRow = rowLine.trim();
        if (i === lines.length - 1 && /^\|[\s|]*$/.test(trimmedRow)) {
          i += 1;
          break;
        }
        rows.push(normalizeTableRowCells(splitTableRow(rowLine), tableHeaders.length));
        i += 1;
      }
      blocks.push({ kind: 'table', headers: tableHeaders, rows });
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

    // Ordered list (also merges loose items separated only by blank lines)
    if (RE_OL_ITEM.test(line)) {
      const rawItems: Array<{ rawNumber: number; content: string }> = [];
      while (i < lines.length) {
        const olMatch = lines[i].match(RE_OL_ITEM);
        if (olMatch) {
          const parsedNum = Number.parseInt(olMatch[1], 10);
          rawItems.push({
            rawNumber: Number.isFinite(parsedNum) ? parsedNum : 1,
            content: olMatch[2].trim(),
          });
          i += 1;
          continue;
        }
        // Look ahead past blank lines: if another ordered list item immediately follows,
        // keep it in the same list instead of restarting numbering.
        if (lines[i].trim().length === 0) {
          let lookahead = i;
          while (lookahead < lines.length && lines[lookahead].trim().length === 0) {
            lookahead += 1;
          }
          if (lookahead < lines.length && RE_OL_ITEM.test(lines[lookahead])) {
            i = lookahead;
            continue;
          }
        }
        break;
      }

      const items: OrderedListItemNode[] = [];
      let allOnes = true;
      for (let k = 0; k < rawItems.length; k += 1) {
        const entry = rawItems[k];
        if (entry.rawNumber !== 1) allOnes = false;
        let displayNumber: number;
        if (k === 0) {
          displayNumber = entry.rawNumber;
        } else {
          const prev = items[k - 1];
          const prevRaw = rawItems[k - 1].rawNumber;
          if (entry.rawNumber === 1 || entry.rawNumber === prevRaw) {
            displayNumber = prev.displayNumber + 1;
          } else {
            displayNumber = entry.rawNumber;
          }
        }
        items.push({
          rawNumber: entry.rawNumber,
          displayNumber,
          content: entry.content,
        });
      }

      blocks.push({ kind: 'ol', items, allOnes });
      continue;
    }

    // Paragraph: collect contiguous plain lines
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim().length > 0 &&
      !isBlockStarter(lines, i)
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: 'p', content: paraLines.join('\n') });
  }

  // Second pass: if the Tutor wrote "1." for items separated by intervening code/text blocks,
  // continue counting up across those blocks while leaving text and code at their exact position/width.
  let activeRepeatedOneListLastDisplay: number | null = null;
  for (const block of blocks) {
    if (block.kind === 'heading' || block.kind === 'hr') {
      activeRepeatedOneListLastDisplay = null;
      continue;
    }
    if (block.kind === 'p') {
      // A paragraph ending in ":" introduces a fresh list rather than continuing a repeated-"1." list.
      if (block.content.trim().endsWith(':')) {
        activeRepeatedOneListLastDisplay = null;
      }
      continue;
    }
    if (block.kind === 'ol') {
      if (block.allOnes && activeRepeatedOneListLastDisplay !== null) {
        let nextNum = activeRepeatedOneListLastDisplay + 1;
        for (const item of block.items) {
          item.displayNumber = nextNum;
          nextNum += 1;
        }
        activeRepeatedOneListLastDisplay = block.items[block.items.length - 1]?.displayNumber ?? null;
      } else if (block.allOnes) {
        activeRepeatedOneListLastDisplay = block.items[block.items.length - 1]?.displayNumber ?? null;
      } else {
        activeRepeatedOneListLastDisplay = null;
      }
    }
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
  onOpenCitation: CitationTextProps['onOpenCitation'],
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
              onClick={(e) =>
                onOpenCitation(
                  token.index,
                  e.currentTarget,
                  cit.markExcerpts?.find((m) => m.mark === token.mark)?.excerpt
                )
              }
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

interface TokenizedOrderedListItem {
  displayNumber: number;
  tokens: InlineToken[];
}

type TokenizedBlockNode =
  | { kind: 'code'; content: string }
  | { kind: 'hr' }
  | { kind: 'heading'; level: number; tokens: InlineToken[] }
  | { kind: 'blockquote'; tokens: InlineToken[] }
  | { kind: 'ul'; items: InlineToken[][] }
  | { kind: 'ol'; items: TokenizedOrderedListItem[] }
  | { kind: 'table'; headers: InlineToken[][]; rows: InlineToken[][][] }
  | { kind: 'p'; tokens: InlineToken[] };

function tokenizeUntrustedInline(text: string): InlineToken[] {
  return tokenizeInline(text, {
    quoteMode: 'multiword_prose',
    linkMode: 'neutralize',
    citations: true,
  });
}

/** Gives every mark its name, from the text in front of it. */
function nameMarks(blocks: TokenizedBlockNode[]): TokenizedBlockNode[] {
  let shown = '';
  const walk = (tokens: InlineToken[]) => {
    for (const token of tokens) {
      if (token.kind === 'citation') {
        token.mark = markKey(shown);
        shown += token.raw;
      } else if (token.kind === 'text' || token.kind === 'code') {
        shown += token.value;
      } else {
        walk(token.children);
      }
    }
  };
  const walkLine = (tokens: InlineToken[]) => {
    shown += '\n';
    walk(tokens);
  };
  for (const block of blocks) {
    if (block.kind === 'code') shown += `\n${block.content}\n`;
    else if (block.kind === 'ul') block.items.forEach(walkLine);
    else if (block.kind === 'ol') block.items.forEach((item) => walkLine(item.tokens));
    else if (block.kind === 'table') [block.headers, ...block.rows].flat().forEach(walkLine);
    else if (block.kind !== 'hr') walkLine(block.tokens);
  }
  return blocks;
}

function tokenizeBlocks(raw: string): TokenizedBlockNode[] {
  const blocks = parseBlocks(raw).map((block): TokenizedBlockNode => {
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
          items: block.items.map((item) => ({
            displayNumber: item.displayNumber,
            tokens: tokenizeUntrustedInline(item.content),
          })),
        };
      case 'table':
        return {
          kind: 'table',
          headers: block.headers.map(tokenizeUntrustedInline),
          rows: block.rows.map((row) => row.map(tokenizeUntrustedInline)),
        };
      case 'p':
        return {
          kind: 'p',
          tokens: tokenizeUntrustedInline(block.content),
        };
    }
  });
  return nameMarks(blocks);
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
            <blockquote key={key} className="whitespace-pre-line">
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
          const startNumber = block.items[0]?.displayNumber ?? 1;
          return (
            <ol key={key} start={startNumber !== 1 ? startNumber : undefined}>
              {block.items.map((item, j) => {
                const expectedNumber =
                  j === 0 ? startNumber : block.items[j - 1].displayNumber + 1;
                return (
                  <li
                    key={`${key}-oli-${j}`}
                    value={item.displayNumber !== expectedNumber ? item.displayNumber : undefined}
                  >
                    {renderInlineTokens(
                      item.tokens,
                      verifiedCitationsByIndex,
                      onOpenCitation,
                      `${key}-oli-${j}`
                    )}
                  </li>
                );
              })}
            </ol>
          );
        }
        if (block.kind === 'table') {
          return (
            <div
              key={key}
              role="region"
              aria-label="Data table"
              tabIndex={0}
              className="prose-table-wrap"
            >
              <table>
                <thead>
                  <tr>
                    {block.headers.map((headerTokens, colIdx) => (
                      <th key={`${key}-th-${colIdx}`}>
                        {renderInlineTokens(
                          headerTokens,
                          verifiedCitationsByIndex,
                          onOpenCitation,
                          `${key}-th-${colIdx}`
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                {block.rows.length > 0 && (
                  <tbody>
                    {block.rows.map((row, rowIdx) => (
                      <tr key={`${key}-tr-${rowIdx}`}>
                        {row.map((cellTokens, colIdx) => (
                          <td key={`${key}-td-${rowIdx}-${colIdx}`}>
                            {renderInlineTokens(
                              cellTokens,
                              verifiedCitationsByIndex,
                              onOpenCitation,
                              `${key}-td-${rowIdx}-${colIdx}`
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                )}
              </table>
            </div>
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
