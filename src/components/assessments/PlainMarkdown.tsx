import React from 'react';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { tokenizeInline, type InlineToken } from '@/lib/text/inline-tokens';

function renderInlineTokens(
  tokens: InlineToken[],
  keyPrefix: string,
  allowLinks: boolean
): React.ReactNode[] {
  return tokens.map((token, partIdx) => {
    switch (token.kind) {
      case 'text':
        return token.value;
      case 'code':
        return (
          <code key={`${keyPrefix}-c-${partIdx}`} className="prose-code break-words">
            {token.value}
          </code>
        );
      case 'bold':
        return (
          <strong key={`${keyPrefix}-b-${partIdx}`} className="font-semibold text-ink">
            {renderInlineTokens(token.children, `${keyPrefix}-bi-${partIdx}`, allowLinks)}
          </strong>
        );
      case 'italic':
        return (
          <em key={`${keyPrefix}-i-${partIdx}`}>
            {renderInlineTokens(token.children, `${keyPrefix}-em-${partIdx}`, allowLinks)}
          </em>
        );
      case 'quote':
        return (
          <span key={`${keyPrefix}-q-${partIdx}`} className="prose-quote">
            &quot;{renderInlineTokens(token.children, `${keyPrefix}-qi-${partIdx}`, allowLinks)}&quot;
          </span>
        );
      case 'link': {
        const children = renderInlineTokens(
          token.children,
          `${keyPrefix}-ai-${partIdx}`,
          allowLinks
        );
        if (!allowLinks || !isAllowedOfficialUrl(token.href)) {
          return <React.Fragment key={`${keyPrefix}-a-${partIdx}`}>{children}</React.Fragment>;
        }
        return (
          <a
            key={`${keyPrefix}-a-${partIdx}`}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-[0.2em] hover:text-accent-hover"
          >
            {children}
          </a>
        );
      }
      case 'citation':
        return token.raw;
    }
  });
}

function renderInlineMarkdown(
  text: string,
  keyPrefix: string,
  allowLinks: boolean
): React.ReactNode[] {
  const tokens = tokenizeInline(text, {
    quoteMode: 'multiword_prose',
    linkMode: allowLinks ? 'http' : 'neutralize',
    isAllowedUrl: allowLinks ? isAllowedOfficialUrl : undefined,
  });
  return renderInlineTokens(tokens, keyPrefix, allowLinks);
}

interface BulletItem {
  text: string;
  children: string[];
}

/** Leading spaces, with a tab counted as four. */
function indentOf(line: string): number {
  return (line.match(/^\s*/)?.[0] ?? '').replace(/\t/g, '    ').length;
}

type PlainBlock =
  | { kind: 'code'; content: string }
  | { kind: 'hr' }
  | { kind: 'heading'; level: number; content: string }
  | { kind: 'blockquote'; content: string }
  | { kind: 'ul'; items: BulletItem[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'p'; content: string };

const RE_HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

function parsePlainBlocks(raw: string): PlainBlock[] {
  const blocks: PlainBlock[] = [];
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'code', content: codeLines.join('\n').trimEnd() });
      continue;
    }

    if (line.trim().length === 0) {
      i += 1;
      continue;
    }

    if (RE_HR.test(line)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^\s*(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1].length,
        content: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', content: quoteLines.join('\n').trim() });
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: BulletItem[] = [];
      const baseIndent = indentOf(line);
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const text = lines[i].replace(/^\s*[-*]\s+/, '').trim();
        const parent = items[items.length - 1];
        if (parent && indentOf(lines[i]) >= baseIndent + 2) parent.children.push(text);
        else items.push({ text, children: [] });
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, '').trim());
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim().length > 0 &&
      !/^\s*```/.test(lines[i]) &&
      !RE_HR.test(lines[i]) &&
      !/^\s*#{1,4}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ kind: 'p', content: paraLines.join(' ') });
  }

  return blocks;
}

export interface PlainMarkdownProps {
  text: string;
  className?: string;
  /**
   * Controls whether official allowlisted documentation links render as clickable anchors.
   * Defaults to `true`. Pass `false` in unassisted exam runners to disable all external links.
   */
  allowLinks?: boolean;
  /**
   * Base HTML heading level for `#`/`##` blocks so rendered markdown respects the
   * surrounding document outline (e.g. `2` under a question `<h1>`, `3` under an `<h2>`).
   */
  headingBaseLevel?: 2 | 3 | 4;
}

/**
 * XSS-safe plain text + inline/fenced code, headings, blockquotes, emphasis, quoted examples,
 * allowlisted official HTTPS links (optional), and list renderer for unassisted assessment
 * stems, options, results, and debrief cards. Zero external runtime dependencies.
 */
function PlainMarkdownImpl({
  text,
  className = '',
  allowLinks = true,
  headingBaseLevel = 3,
}: PlainMarkdownProps) {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;

  const blocks = parsePlainBlocks(normalized);

  return (
    <div className={`space-y-2.5 break-words ${className}`}>
      {blocks.map((block, blockIdx) => {
        const key = `pm-${blockIdx}`;
        if (block.kind === 'code') {
          return (
            <pre key={key} tabIndex={0} className="code-block">
              <code>{block.content}</code>
            </pre>
          );
        }
        if (block.kind === 'hr') {
          return <hr key={key} className="my-3 border-t border-line" />;
        }
        if (block.kind === 'heading') {
          const children = renderInlineMarkdown(block.content, key, allowLinks);
          const resolvedLevel = Math.min(
            5,
            headingBaseLevel + (block.level <= 2 ? 0 : block.level === 3 ? 1 : 2)
          ) as 2 | 3 | 4 | 5;
          const headingClass =
            block.level <= 2
              ? 'pt-1 text-body font-semibold leading-snug text-ink'
              : 'pt-0.5 text-ui font-semibold leading-snug text-ink';
          if (resolvedLevel === 2) {
            return (
              <h2 key={key} className={headingClass}>
                {children}
              </h2>
            );
          }
          if (resolvedLevel === 3) {
            return (
              <h3 key={key} className={headingClass}>
                {children}
              </h3>
            );
          }
          if (resolvedLevel === 4) {
            return (
              <h4 key={key} className={headingClass}>
                {children}
              </h4>
            );
          }
          return (
            <h5 key={key} className={headingClass}>
              {children}
            </h5>
          );
        }
        if (block.kind === 'blockquote') {
          return (
            <blockquote
              key={key}
              className="rounded-r-lg border-l-2 border-line-strong bg-raised px-4 py-2.5 text-ink-muted"
            >
              {renderInlineMarkdown(block.content, key, allowLinks)}
            </blockquote>
          );
        }
        if (block.kind === 'ul') {
          return (
            <ul key={key} className="list-disc space-y-1.5 pl-5 marker:text-ink-faint">
              {block.items.map((item, j) => (
                <li key={`${key}-li-${j}`}>
                  {renderInlineMarkdown(item.text, `${key}-li-${j}`, allowLinks)}
                  {item.children.length > 0 && (
                    <ul className="mt-1.5 list-[circle] space-y-1.5 pl-5 marker:text-ink-faint">
                      {item.children.map((child, k) => (
                        <li key={`${key}-li-${j}-${k}`}>
                          {renderInlineMarkdown(child, `${key}-li-${j}-${k}`, allowLinks)}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ol') {
          return (
            <ol key={key} className="list-decimal space-y-1.5 pl-5 marker:text-ink-faint">
              {block.items.map((item, j) => (
                <li key={`${key}-oli-${j}`}>
                  {renderInlineMarkdown(item, `${key}-oli-${j}`, allowLinks)}
                </li>
              ))}
            </ol>
          );
        }
        return <p key={key}>{renderInlineMarkdown(block.content, key, allowLinks)}</p>;
      })}
    </div>
  );
}

export const PlainMarkdown = React.memo(PlainMarkdownImpl);
