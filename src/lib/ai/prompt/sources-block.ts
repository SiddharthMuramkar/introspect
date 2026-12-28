import type { NumberedStepSource } from '@/lib/ai/turn-sources';
import type { CitationRecord } from '@/lib/contracts';
import { escapeClosingTag } from './text-safety';

const RECENT_SEARCH_CITATIONS = 24;

/** Sources in the part of the prompt that is the same for every Step. */
export function officialSourcesSection(citations: readonly CitationRecord[]): string {
  const preloadOnly = citations
    .filter((c) => c.sourceStage === 'preload')
    .sort((a, b) => a.index - b.index);

  const sourcesBlock =
    preloadOnly.length > 0
      ? preloadOnly
          .map(
            (c) =>
              `<official_source index="${c.index}">\n[${c.index}] ${c.docTitle} — ${c.headingPath} (${c.docSlug}, version=${c.corpusVersion ?? 'pinned'})\n${escapeClosingTag(c.excerpt, 'official_source')}\n</official_source>`
          )
          .join('\n\n')
      : '(No preloaded official sources loaded; call search_docs before citing technical claims.)';

  return `## Preloaded Official CCA-F Sources (Immutable Prefix)
${sourcesBlock}`;
}

/** The Step's own sources, at the end of the prompt. #154 writes the text; there are none yet. */
export function stepSourcesLines(_sources: readonly NumberedStepSource[]): string[] {
  return [];
}

export function searchCitationLines(citations: readonly CitationRecord[]): string[] {
  if (citations.length === 0) return [];
  return [
    'dynamic_search_docs_citations:',
    ...citations
      .slice(-RECENT_SEARCH_CITATIONS)
      .map(
        (c) =>
          `- [${c.index}] ${c.docTitle} — ${c.headingPath} (${c.docSlug}, version=${c.corpusVersion ?? 'active'})`
      ),
  ];
}
