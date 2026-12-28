import type { SourcePassagePart } from '@/lib/content/step-sources';
import type { CitationRecord } from '@/lib/contracts';
import type { CitationPassages, NumberedStepSource, TurnSources } from './turn-sources';

/** At most 6,000 tokens of official text in one message, counted as four characters each. */
export const MAX_SOURCE_CHARS = 6_000 * 4;

/** Passages of one number, in the order that says which are closest. */
export interface FoundPassages {
  index: number;
  parts: readonly SourcePassagePart[];
}

/** The passages that a search or a loader found, by their number. */
export function foundPassages(
  resolved: ReadonlyArray<{ chunk: { id: string }; citation: CitationRecord }>,
  passages: CitationPassages
): FoundPassages[] {
  const found = new Map<number, SourcePassagePart[]>();
  for (const { chunk, citation } of resolved) {
    const part = passages.get(citation.index)?.find((stored) => stored.chunkId === chunk.id);
    if (part) found.set(citation.index, [...(found.get(citation.index) ?? []), part]);
  }
  return [...found].map(([index, parts]) => ({ index, parts }));
}

/** The sources that fit right now, without what was found in this turn. */
export interface FittingSources {
  prefixCitations: CitationRecord[];
  /** What is left of each number of `prefixCitations`. */
  prefixPassages: CitationPassages;
  stepSources: NumberedStepSource[];
}

export interface SourceBudget {
  current(): FittingSources;
  /**
   * Makes room for passages found in this turn, in the given order. Returns the text to send for
   * each number that fits: no text for parts that the message already has.
   */
  admit(found: readonly FoundPassages[]): Map<number, SourcePassagePart[]>;
}


/** What stays or goes together. */
interface Entry {
  index: number;
  parts: readonly SourcePassagePart[];
  chars: number;
  /** When it is too much. */
  goes: 'first' | 'later' | 'never';
}

const charsOf = (parts: readonly SourcePassagePart[]) =>
  parts.reduce((sum, part) => sum + part.text.length, 0);

/** Sources that only give their excerpt. Those were always in every message. */
function shortEntries(citations: readonly CitationRecord[]): Entry[] {
  return citations.map((c) => ({
    index: c.index,
    parts: [],
    chars: c.excerpt.length,
    goes: 'never',
  }));
}

/**
 * The passages of a Debrief, one by one. Every section keeps its first passage the longest, so that
 * a long section doesn't take the room of another question's.
 */
function debriefEntries(sources: TurnSources): Entry[] {
  const numbers = [
    ...sources.prefixCitations.map((c) => c.index),
    ...sources.stepSources.map((s) => s.index),
  ];
  return numbers
    .flatMap((index) =>
      (sources.passages.get(index) ?? []).map((part, position) => ({ index, part, position }))
    )
    .sort((a, b) => a.position - b.position)
    .map(({ index, part }) => ({
      index,
      parts: [part],
      chars: part.text.length,
      goes: sources.focusedIndices.has(index) ? 'later' : 'first',
    }));
}

function stepEntries(sources: TurnSources): Entry[] {
  return sources.stepSources.map(({ index, source }) => ({
    index,
    parts: source.parts,
    chars: charsOf(source.parts),
    goes: source.origin === 'docs' ? 'first' : 'never',
  }));
}

/**
 * Decides which passages one message carries. Nothing is cut: when it is too much, whole passages
 * go, the least close first.
 */
export function createSourceBudget(sources: TurnSources): SourceBudget {
  const entries = sources.hasFullPrefix
    ? [
        ...shortEntries(sources.prefixCitations.filter((c) => !sources.passages.has(c.index))),
        ...debriefEntries(sources),
      ]
    : [...shortEntries(sources.prefixCitations), ...stepEntries(sources)];
  const found = new Map<number, SourcePassagePart[]>();
  let foundChars = 0;

  const fitting = (): Entry[] => {
    let total = foundChars + entries.reduce((sum, entry) => sum + entry.chars, 0);
    const left = new Set<Entry>();
    for (const turn of ['first', 'later'] as const) {
      for (let i = entries.length - 1; i >= 0 && total > MAX_SOURCE_CHARS; i -= 1) {
        if (entries[i].goes !== turn) continue;
        left.add(entries[i]);
        total -= entries[i].chars;
      }
    }
    return entries.filter((entry) => !left.has(entry));
  };

  return {
    current() {
      const kept = fitting();
      const indices = new Set(kept.map((entry) => entry.index));
      const passages = new Map<number, SourcePassagePart[]>();
      for (const { index, parts } of kept) {
        if (parts.length > 0) passages.set(index, [...(passages.get(index) ?? []), ...parts]);
      }
      return {
        prefixCitations: sources.prefixCitations.filter((c) => indices.has(c.index)),
        prefixPassages: sources.hasFullPrefix ? passages : sources.passages,
        stepSources: sources.stepSources.flatMap(({ index, source }) => {
          const parts = passages.get(index);
          return parts ? [{ index, source: { ...source, parts } }] : [];
        }),
      };
    },
    admit(candidates) {
      const admitted = new Map<number, SourcePassagePart[]>();
      for (const { index, parts } of candidates) {
        const ids = new Set(parts.map((part) => part.chunkId));
        const holding = fitting().filter((entry) =>
          entry.parts.some((part) => entry.index === index && ids.has(part.chunkId))
        );
        const present = new Set(
          [...holding.flatMap((entry) => entry.parts), ...(found.get(index) ?? [])].map(
            (part) => part.chunkId
          )
        );
        const missing = parts.filter((part) => !present.has(part.chunkId));
        const fixed = entries.reduce(
          (sum, e) => sum + (e.goes === 'never' || holding.includes(e) ? e.chars : 0),
          foundChars + charsOf(missing)
        );
        if (fixed > MAX_SOURCE_CHARS) continue;
        for (const entry of holding) entry.goes = 'never';
        found.set(index, [...(found.get(index) ?? []), ...missing]);
        foundChars += charsOf(missing);
        admitted.set(index, [...(admitted.get(index) ?? []), ...missing]);
      }
      return admitted;
    },
  };
}
