/** Why an entry is there. A pinned exam guide passage is `pinned`; its `docSlug` tells it apart. */
export type StepSourceOrigin = 'docs' | 'exam_guide' | 'pinned';

/** One stored part of an official section, uncut. Also the shape inside `citations.passage_parts`. */
export interface SourcePassagePart {
  chunkId: string;
  chunkIndex: number;
  contentSha256: string;
  citationUrl: string;
  text: string;
}

/** One source of a Step: a section of the official collection with the parts the Tutor gets. */
export interface StepSource {
  /** Reading order from 1: pinned, then docs closest first, then exam guide. */
  rank: number;
  origin: StepSourceOrigin;
  sectionKey: string;
  docSlug: string;
  docTitle: string;
  headingPath: string;
  citationUrl: string;
  scopeStatus: string;
  corpusVersion: string;
  /** The part closest to the Step, which the source card shows. */
  closestChunkId: string;
  parts: SourcePassagePart[];
}
