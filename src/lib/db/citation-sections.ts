import type { SourcePassagePart, StepSource } from '@/lib/content/step-sources';
import type { CitationRecord } from '@/lib/contracts';
import { computeChunkSha256, makeSafeExcerpt } from '@/lib/lesson/citations';
import type { RetrievedChunk } from '@/lib/pinecone/client';

/** A row of `citations` with the server-only columns. */
export interface CitationRow {
  record: CitationRecord;
  /** Full text in document order. NULL on rows from before migration 0024. */
  parts: SourcePassagePart[] | null;
  /**
   * The section this number stands for. At most one row of a conversation holds a section: when its
   * text changes in a newer collection, the new number takes it over and the old row gets NULL.
   */
  sectionIdentity: string | null;
}

/** A section that needs one number in a conversation. */
export interface CitedSection {
  sectionKey: string;
  docSlug: string;
  docTitle: string;
  headingPath: string;
  corpusVersion: string;
  /** The part that the source card shows. */
  shownChunkId: string;
  parts: SourcePassagePart[];
}

export interface SectionNumbers {
  /** Every row of the conversation after numbering, by number. */
  rows: CitationRow[];
  /** The rows that must be written, those that give up a section first. */
  changed: CitationRow[];
  /** The number of each section, in the order the sections were given. */
  indices: number[];
}

/** Groups search results by section, in the order of each section's first result. */
export function groupChunksBySection(
  chunks: readonly RetrievedChunk[],
  defaultCorpusVersion: string
): CitedSection[] {
  const sections = new Map<string, CitedSection>();
  for (const chunk of chunks) {
    let section = sections.get(chunk.sectionKey);
    if (!section) {
      section = {
        sectionKey: chunk.sectionKey,
        docSlug: chunk.docSlug,
        docTitle: chunk.docTitle,
        headingPath: chunk.headingPath,
        corpusVersion: chunk.docVersion?.trim() || defaultCorpusVersion || 'unknown',
        shownChunkId: chunk.id,
        parts: [],
      };
      sections.set(chunk.sectionKey, section);
    }
    if (section.parts.some((part) => part.chunkId === chunk.id)) continue;
    section.parts.push({
      chunkId: chunk.id,
      chunkIndex: chunk.chunkIndex,
      contentSha256: computeChunkSha256(chunk.chunkText),
      citationUrl: chunk.citationUrl,
      text: chunk.chunkText,
    });
  }
  for (const section of sections.values()) {
    section.parts.sort((a, b) => a.chunkIndex - b.chunkIndex);
  }
  return [...sections.values()];
}

export function sectionOfStepSource(source: StepSource): CitedSection {
  return {
    sectionKey: source.sectionKey,
    docSlug: source.docSlug,
    docTitle: source.docTitle,
    headingPath: source.headingPath,
    corpusVersion: source.corpusVersion,
    shownChunkId: source.closestChunkId,
    parts: source.parts,
  };
}

function comparePart(row: CitationRow, part: SourcePassagePart): 'same' | 'different' | 'absent' {
  const held = row.parts?.find((p) => p.chunkId === part.chunkId);
  if (held) {
    return held.text === part.text && held.citationUrl === part.citationUrl ? 'same' : 'different';
  }
  if (row.record.chunkId !== part.chunkId) return 'absent';
  return row.record.contentSha256 === computeChunkSha256(part.text) &&
    row.record.citationUrl === part.citationUrl
    ? 'same'
    : 'different';
}

/** Whether the number can stand for the section without changing what it already stood for. */
function canHold(row: CitationRow, section: CitedSection): boolean {
  const parts = section.parts.map((part) => comparePart(row, part));
  if (parts.includes('different')) return false;
  return (
    parts.includes('same') ||
    (row.sectionIdentity === section.sectionKey &&
      row.record.corpusVersion === section.corpusVersion)
  );
}

function shownFields(section: CitedSection) {
  const shown =
    section.parts.find((part) => part.chunkId === section.shownChunkId) ?? section.parts[0];
  return {
    chunkId: shown.chunkId,
    contentSha256: computeChunkSha256(shown.text),
    citationUrl: shown.citationUrl,
    excerpt: makeSafeExcerpt(shown.text),
  };
}

/**
 * Gives each section one number: the one it already has in the conversation, otherwise the next
 * free one. A number never changes its text, and it keeps the passage it shows unless it is in
 * `movable`.
 */
export function numberSections(
  existing: readonly CitationRow[],
  sections: readonly CitedSection[],
  options: {
    stage: CitationRecord['sourceStage'];
    /** Stages that change to `stage` when the section comes up again. */
    restage: ReadonlyArray<CitationRecord['sourceStage']>;
    movable?: (index: number) => boolean;
  }
): SectionNumbers {
  const rows = [...existing];
  const released = new Set<number>();
  const written = new Set<number>();
  let nextIndex = Math.max(0, ...rows.map((row) => row.record.index)) + 1;

  const indices = sections.map((section) => {
    const owner = rows.findIndex((row) => row.sectionIdentity === section.sectionKey);
    const position =
      owner >= 0 && canHold(rows[owner], section)
        ? owner
        : rows.findIndex((row) => canHold(row, section));

    if (owner >= 0 && owner !== position) {
      rows[owner] = { ...rows[owner], sectionIdentity: null };
      released.add(rows[owner].record.index);
    }

    if (position < 0) {
      const index = nextIndex++;
      rows.push({
        record: {
          index,
          docSlug: section.docSlug,
          sectionKey: section.sectionKey,
          docTitle: section.docTitle,
          headingPath: section.headingPath,
          scopeStatus: 'in_scope',
          corpusVersion: section.corpusVersion,
          sourceStage: options.stage,
          ...shownFields(section),
        },
        parts: [...section.parts].sort((a, b) => a.chunkIndex - b.chunkIndex),
        sectionIdentity: section.sectionKey,
      });
      written.add(index);
      return index;
    }

    const row = rows[position];
    const { index } = row.record;
    const held = row.parts ?? [];
    const missing = section.parts.filter(
      (part) => !held.some((heldPart) => heldPart.chunkId === part.chunkId)
    );
    const restaged =
      row.record.sourceStage !== options.stage && options.restage.includes(row.record.sourceStage);
    const moved = row.record.chunkId !== section.shownChunkId && Boolean(options.movable?.(index));
    if (missing.length > 0 || restaged || moved || row.sectionIdentity !== section.sectionKey) {
      rows[position] = {
        record: {
          ...row.record,
          ...(restaged ? { sourceStage: options.stage } : {}),
          ...(moved ? shownFields(section) : {}),
        },
        parts: [...held, ...missing].sort((a, b) => a.chunkIndex - b.chunkIndex),
        sectionIdentity: section.sectionKey,
      };
      written.add(index);
    }
    return index;
  });

  const byIndex = new Map(rows.map((row) => [row.record.index, row]));
  return {
    rows,
    changed: [...new Set([...released, ...written])].map((index) => byIndex.get(index)!),
    indices,
  };
}
