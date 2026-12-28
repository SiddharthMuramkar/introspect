import type { CitationRecord } from '@/lib/contracts';
import { tokenizeInline, type InlineToken } from '@/lib/text/inline-tokens';

const CODE_BLOCK_RE = /^\s*(```|~~~)[\s\S]*?(?:^\s*\1|$(?![\s\S]))/gm;

function collectNumbers(tokens: readonly InlineToken[], into: Set<number>): void {
  for (const token of tokens) {
    if (token.kind === 'citation') into.add(token.index);
    else if ('children' in token) collectNumbers(token.children, into);
  }
}

/** The sources that the replies mark with a number, lowest number first. */
export function citedSources(
  replies: readonly string[],
  sources: readonly CitationRecord[]
): CitationRecord[] {
  const cited = new Set<number>();
  for (const reply of replies) {
    collectNumbers(
      tokenizeInline(reply.replace(CODE_BLOCK_RE, ''), {
        quoteMode: 'prose',
        linkMode: 'neutralize',
        citations: true,
      }),
      cited
    );
  }
  return sources.filter((s) => cited.has(s.index)).sort((a, b) => a.index - b.index);
}
