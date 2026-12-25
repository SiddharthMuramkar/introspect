import React from 'react';

function renderInlineCode(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((segment, index) => {
    if (segment.startsWith('`') && segment.endsWith('`') && segment.length >= 2) {
      return (
        <code
          key={index}
          className="rounded bg-raised px-1.5 py-0.5 font-mono text-[0.9em] text-ink break-words"
        >
          {segment.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={index}>{segment}</React.Fragment>;
  });
}

export interface PlainMarkdownProps {
  text: string;
  className?: string;
}

/**
 * Deterministic, XSS-safe plain text + inline/fenced code renderer for
 * unassisted Topic Test stems and options. Zero A2UI runtime dependencies.
 */
function PlainMarkdownImpl({ text, className = '' }: PlainMarkdownProps) {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;

  const blocks = normalized.split(/(```[\s\S]*?```)/g).filter((b) => b.trim().length > 0);

  return (
    <div className={`space-y-3 break-words ${className}`}>
      {blocks.map((block, blockIdx) => {
        if (block.startsWith('```') && block.endsWith('```')) {
          const inner = block.slice(3, -3).replace(/^[a-zA-Z0-9_-]+\n/, '');
          return (
            <pre key={blockIdx} tabIndex={0} className="code-block">
              <code>{inner.trimEnd()}</code>
            </pre>
          );
        }

        const paragraphs = block
          .split(/\n{2,}/)
          .map((p) => p.replace(/\n/g, ' ').trim())
          .filter(Boolean);

        return paragraphs.map((paragraph, pIdx) => (
          <p key={`${blockIdx}-${pIdx}`}>{renderInlineCode(paragraph)}</p>
        ));
      })}
    </div>
  );
}

export const PlainMarkdown = React.memo(PlainMarkdownImpl);
