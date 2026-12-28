import type { CitationRecord } from '@/lib/contracts';

const ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

/** Headings are stored as they are in the document, with its markup. */
function plainWords(text: string): string {
  const withoutMarkup = text
    .replace(/\s*\{#[^}]*\}?/g, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\[([^\]]*)\]\([^)]*\)?/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/`/g, '')
    .replace(/\\([^\w\s])|\\(?=_)/g, '$1')
    .replace(/&(?:lt|gt|amp|quot|#39|nbsp);/g, (entity) => ENTITIES[entity])
    .replace(/\s+/g, ' ')
    .trim();
  // An address such as "agent-sdk/agent-loop" or "page-7-task": lower case, joined by hyphens.
  if (!/^[a-z0-9]+(?:[-/][a-z0-9]+)+$/.test(withoutMarkup)) return withoutMarkup;
  const words = withoutMarkup.split('/').at(-1)!.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface SourceName {
  page: string;
  /** The headings that lead to the section, or null when the source is the page itself. */
  section: string | null;
  /** The page and its innermost heading. */
  label: string;
}

/** Names a source in words the Learner can read. */
export function sourceName(source: Pick<CitationRecord, 'docTitle' | 'headingPath'>): SourceName {
  const page = plainWords(source.docTitle);
  const headings = (source.headingPath ?? '').split(' > ').map(plainWords).filter(Boolean);
  if (headings[0] === page) headings.shift();
  const innermost = headings.at(-1);
  return {
    page,
    section: headings.length > 0 ? headings.join(' > ') : null,
    label: innermost ? `${page}: ${innermost}` : page,
  };
}
