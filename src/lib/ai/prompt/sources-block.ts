import type { CitationPassages, NumberedStepSource } from '@/lib/ai/turn-sources';
import type { CitationRecord } from '@/lib/contracts';
import { makeSafeExcerpt } from '@/lib/lesson/citations';
import { resolvePromptExamMeta, type PromptExamInput } from './exam-prompt-meta';
import { escapeClosingTag } from './text-safety';

const RECENT_SEARCH_CITATIONS = 24;

/** One source with its number. `text` is the whole passage, or the short excerpt of older content. */
function officialSource(
  index: number,
  source: { docTitle: string; headingPath: string; docSlug: string },
  version: string,
  text: string
): string {
  return `<official_source index="${index}">\n[${index}] ${source.docTitle} — ${source.headingPath} (${source.docSlug}, version=${version})\n${escapeClosingTag(text, 'official_source')}\n</official_source>`;
}

export function joinPassage(parts: ReadonlyArray<{ text: string }>): string {
  return parts.map((part) => part.text).join('\n\n');
}

/** As many passages as a session loads when it is opened. */
const MAX_SHORT_EXCERPTS = 16;

/**
 * The start of each passage. A number that stands for several parts of a section gives the start of
 * each, up to the number of passages that a session is opened with.
 */
function shortTexts(
  citations: readonly CitationRecord[],
  passages: CitationPassages | undefined
): string[] {
  let left = MAX_SHORT_EXCERPTS - citations.length;
  return citations.map((c) => {
    const others = (passages?.get(c.index) ?? [])
      .filter((part) => part.chunkId !== c.chunkId)
      .slice(0, Math.max(0, left));
    left -= others.length;
    return [c.excerpt, ...others.map((part) => makeSafeExcerpt(part.text))].join('\n\n');
  });
}

/** Sources in the part of the prompt that is the same for every Step. */
export function officialSourcesSection(
  citations: readonly CitationRecord[],
  options: {
    passages?: CitationPassages;
    /** Give the full text of `passages` instead of the start of each. */
    inFull?: boolean;
    /** The sources come at the end of each message instead. */
    inEachMessage?: boolean;
    /** Optional active exam context (`ccar-f` default keeps `CCA-F` heading byte-identical). */
    exam?: PromptExamInput | null;
  } = {}
): string {
  const { passages } = options;
  const meta = resolvePromptExamMeta(options.exam);
  const preloadOnly = citations
    .filter((c) => c.sourceStage === 'preload')
    .sort((a, b) => a.index - b.index);

  let sourcesBlock =
    '(No preloaded official sources loaded; call search_docs before citing technical claims.)';
  if (options.inEachMessage) {
    sourcesBlock =
      'The sources of the step on screen come with the latest learner message, in full, under step_sources.';
  } else if (preloadOnly.length > 0) {
    const short = shortTexts(preloadOnly, passages);
    sourcesBlock = preloadOnly
      .map((c, i) => {
        const parts = options.inFull ? passages?.get(c.index) : undefined;
        return officialSource(
          c.index,
          c,
          c.corpusVersion ?? 'pinned',
          parts ? joinPassage(parts) : short[i]
        );
      })
      .join('\n\n');
  }

  return `## Preloaded Official ${meta.uppercaseCode} Sources (Immutable Prefix)
${sourcesBlock}`;
}

/** A passage that a search found in this turn, when it isn't sent as a tool result. */
export function searchedSource(handle: string, heading: string, passage: string): string {
  return `<official_source index="${handle.slice(1, -1)}">\n${handle} ${heading}\n${escapeClosingTag(passage, 'official_source')}\n</official_source>`;
}

/** Heading of the sources that belong to the question the Learner looks at in a Debrief. */
export const QUESTION_SOURCES_LABEL = 'question_sources';

/** Sources at the end of the prompt: those of the Step, or of the question the Learner looks at. */
export function stepSourcesLines(
  sources: readonly NumberedStepSource[],
  label = 'step_sources'
): string[] {
  if (sources.length === 0) return [];
  return [
    `${label}:`,
    ...sources.map(({ index, source }) =>
      officialSource(index, source, source.corpusVersion, joinPassage(source.parts))
    ),
  ];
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
