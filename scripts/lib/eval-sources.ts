import fs from 'node:fs/promises';
import type { RegisteredExamContract } from '../../src/lib/content/exam-contracts';
import type { ExamCode } from '../../src/lib/content/exam-registry';
import type { ChunkDocument } from '../../src/lib/pinecone/chunker';
import type { PineconeSearchTransport, RetrievedChunk, SourceRef } from '../../src/lib/pinecone/client';
import { sha256, writeJsonAtomic } from './eval-run';
import { parseExamOption, resolveRegisteredExamContract } from './exam-cli';

/**
 * Official docs saved to a file, so a live Tutor run gets real source passages without a Pinecone
 * key, and the before and after runs read exactly the same ones. The app's own chunker and passage
 * selection run on it.
 */
export interface DocsSnapshot {
  schemaVersion: 1;
  /** Exam code whose official corpus manifest was snapshotted (omitted in legacy snapshots = `'ccar-f'`). */
  exam?: ExamCode;
  fetchedAt: string;
  chunks: ChunkDocument[];
  /** Listed documents that could not be saved, with the reason. */
  missing: Array<{ docSlug: string; reason: string }>;
}

/** The public docs are fetched under a generic client name. */
const plainFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, headers: { 'User-Agent': 'docs-snapshot/1.0' } });

export interface SnapshotDocsOptions {
  exam?: string;
  contract?: RegisteredExamContract;
}

export async function snapshotDocs(
  docSlugs: readonly string[],
  outPath: string,
  fetchImpl: typeof fetch = plainFetch,
  options: SnapshotDocsOptions = {}
): Promise<DocsSnapshot> {
  const examCode = parseExamOption(options.exam ?? options.contract?.examCode);
  const contract = options.contract ?? resolveRegisteredExamContract(examCode);
  const [
    {
      buildUnnumberedExamGuideSpecFromContract,
      chunkExamGuidePdfText,
      chunkMarkdownDocument,
      chunkUnnumberedExamGuidePdfText,
    },
    { CURATED_CORPUS_MANIFEST },
    { createHttpCorpusFetcher },
  ] = await Promise.all([
    import('../../src/lib/pinecone/chunker'),
    import('../../src/lib/pinecone/corpus-manifest'),
    import('../../src/lib/pinecone/ingest'),
  ]);
  const manifest =
    contract?.corpusManifest ?? (examCode === 'ccar-f' ? CURATED_CORPUS_MANIFEST : null);
  if (!manifest || manifest.length === 0) {
    throw new Error(`No official corpus manifest is registered for exam "${examCode}".`);
  }

  const chunkOpts = {
    examCode,
    guideVersion: contract?.guideVersion,
    examGuideVersion: contract?.guideVersion,
    contract: contract ?? undefined,
    manifest,
  };
  const fetcher = createHttpCorpusFetcher(fetchImpl);
  const snapshot: DocsSnapshot = {
    schemaVersion: 1,
    exam: examCode,
    fetchedAt: new Date().toISOString(),
    chunks: [],
    missing: [],
  };
  for (const docSlug of [...new Set(docSlugs)].sort()) {
    try {
      const entry = manifest.find((e) => e.docSlug === docSlug);
      if (!entry) throw new Error(`Not in the official docs manifest for exam "${examCode}".`);
      if (entry.linkOnly === true) {
        throw new Error('Marked linkOnly: true and cannot be snapshotted.');
      }
      if (entry.kind === 'exam_guide_pdf') {
        const pdfText = await fetcher.fetchExamGuidePdfText(entry);
        if (examCode === 'ccar-f') {
          snapshot.chunks.push(...chunkExamGuidePdfText(entry, pdfText, chunkOpts));
        } else {
          if (!contract) {
            throw new Error(
              `Cannot cut unnumbered Exam Guide PDF "${docSlug}" for exam "${examCode}" without a registered ExamContract.`
            );
          }
          snapshot.chunks.push(
            ...chunkUnnumberedExamGuidePdfText(entry, pdfText, {
              ...chunkOpts,
              guideSpec: buildUnnumberedExamGuideSpecFromContract(contract),
            })
          );
        }
      } else {
        snapshot.chunks.push(
          ...chunkMarkdownDocument(entry, await fetcher.fetchMarkdown(entry), chunkOpts)
        );
      }
    } catch (err) {
      snapshot.missing.push({ docSlug, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  await writeJsonAtomic(outPath, snapshot);
  return snapshot;
}

export async function readDocsSnapshot(
  filePath: string
): Promise<{ snapshot: DocsSnapshot; id: string }> {
  const snapshot = JSON.parse(await fs.readFile(filePath, 'utf8')) as DocsSnapshot;
  if (snapshot.schemaVersion !== 1 || !Array.isArray(snapshot.chunks) || snapshot.chunks.length === 0) {
    throw new Error(`${filePath} is not a docs snapshot. Make one with --snapshot-sources.`);
  }
  return { snapshot, id: `docs-snapshot:${sha256(snapshot.chunks).slice(0, 12)}` };
}

/** Picks a Lesson's passages with the same code the app runs on Pinecone's answer. */
export async function selectSnapshotSources(
  snapshot: DocsSnapshot,
  refs: SourceRef[],
  taskStatementIds: readonly string[],
  options: { exam?: string } = {}
): Promise<RetrievedChunk[]> {
  const snapshotExam = parseExamOption(snapshot.exam);
  const requestedExam = options.exam ? parseExamOption(options.exam) : snapshotExam;
  if (snapshotExam !== requestedExam) {
    throw new Error(
      `Docs snapshot is for exam "${snapshotExam}", not "${requestedExam}". Make a snapshot for "${requestedExam}" with --exam ${requestedExam} --snapshot-sources.`
    );
  }
  const { DEFAULT_LESSON_PRELOAD_MAX_CHUNKS, fetchCoreLessonSources } = await import(
    '../../src/lib/pinecone/client'
  );
  const transport: PineconeSearchTransport = {
    search: async () => {
      throw new Error('A docs snapshot cannot be searched.');
    },
    fetch: async ({ filter }) => {
      const [[field, clause]] = Object.entries(filter as Record<string, { $in: string[] }>);
      const documents = Object.fromEntries(
        snapshot.chunks
          .filter((c) => clause.$in.includes(String((c as unknown as Record<string, unknown>)[field])))
          .map((c) => [c._id, c as unknown as Record<string, unknown>])
      );
      return { documents, namespace: 'docs-snapshot' };
    },
  };
  const { chunks } = await fetchCoreLessonSources(refs, {
    maxChunks: DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
    taskStatementIds,
    transport,
    ruTracking: { enabled: false },
    namespace: 'docs-snapshot',
    examCode: requestedExam,
  });
  return chunks;
}
