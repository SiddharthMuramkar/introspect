import type { SourcePassagePart } from '@/lib/content/step-sources';
import type { CitationRecord } from '@/lib/contracts';
import type { NumberedStepSource, TurnSources } from './turn-sources';

/** At most 6,000 tokens of official text in one message, counted as four characters each. */
export const MAX_SOURCE_CHARS = 6_000 * 4;

export interface SourceBudget {
  /** The sources that fit right now, without what searches found in this turn. */
  current(): { prefixCitations: CitationRecord[]; stepSources: NumberedStepSource[] };
  /**
   * Makes room for passages that a search found, in the given order. Returns the text to send for
   * each number that fits: no text for parts that the message already has.
   */
  admit(
    found: ReadonlyArray<{ index: number; parts: readonly SourcePassagePart[] }>
  ): Map<number, SourcePassagePart[]>;
}

interface Entry {
  index: number;
  parts: readonly SourcePassagePart[];
  chars: number;
  /** Never left out: a pin, the exam guide, the question on screen, or found again by a search. */
  stays: boolean;
}

const charsOf = (parts: readonly SourcePassagePart[]) =>
  parts.reduce((sum, part) => sum + part.text.length, 0);

/**
 * Decides which passages one message carries. Nothing is cut: when it is too much, whole sources go,
 * the least close first.
 */
export function createSourceBudget(sources: TurnSources): SourceBudget {
  const entries: Entry[] = [
    ...sources.prefixCitations.map((citation) => {
      const parts = sources.hasFullPrefix ? (sources.passages.get(citation.index) ?? []) : [];
      return {
        index: citation.index,
        parts,
        chars: parts.length > 0 ? charsOf(parts) : citation.excerpt.length,
        stays: !sources.hasFullPrefix || sources.focusedIndices.has(citation.index),
      };
    }),
    ...sources.stepSources.map(({ index, source }) => ({
      index,
      parts: source.parts,
      chars: charsOf(source.parts),
      stays: source.origin !== 'docs',
    })),
  ];
  const found = new Map<number, SourcePassagePart[]>();
  let foundChars = 0;

  const fitting = (): Entry[] => {
    let total = foundChars + entries.reduce((sum, entry) => sum + entry.chars, 0);
    const left = new Set<Entry>();
    for (let i = entries.length - 1; i >= 0 && total > MAX_SOURCE_CHARS; i -= 1) {
      if (entries[i].stays) continue;
      left.add(entries[i]);
      total -= entries[i].chars;
    }
    return entries.filter((entry) => !left.has(entry));
  };

  return {
    current() {
      const indices = new Set(fitting().map((entry) => entry.index));
      return {
        prefixCitations: sources.prefixCitations.filter((c) => indices.has(c.index)),
        stepSources: sources.stepSources.filter((s) => indices.has(s.index)),
      };
    },
    admit(candidates) {
      const admitted = new Map<number, SourcePassagePart[]>();
      for (const { index, parts } of candidates) {
        const entry = fitting().find((e) => e.index === index);
        const present = new Set(
          [...(entry?.parts ?? []), ...(found.get(index) ?? [])].map((part) => part.chunkId)
        );
        const missing = parts.filter((part) => !present.has(part.chunkId));
        const fixed = entries.reduce(
          (sum, e) => sum + (e.stays || e === entry ? e.chars : 0),
          foundChars + charsOf(missing)
        );
        if (fixed > MAX_SOURCE_CHARS) continue;
        if (entry) entry.stays = true;
        found.set(index, [...(found.get(index) ?? []), ...missing]);
        foundChars += charsOf(missing);
        admitted.set(index, [...(admitted.get(index) ?? []), ...missing]);
      }
      return admitted;
    },
  };
}
