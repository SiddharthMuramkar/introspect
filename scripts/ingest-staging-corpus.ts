import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STAGING_CORPUS_MANIFEST,
  type CuratedDocEntry,
} from '../src/lib/pinecone/corpus-manifest';
import {
  chunkExamGuidePdfText,
  chunkMarkdownDocument,
  type ChunkDocument,
} from '../src/lib/pinecone/chunker';
import {
  DEFAULT_STAGING_WRITE_NAMESPACE,
  getKnowledgeIndex,
} from '../src/lib/pinecone/client';

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    // Project .env takes precedence over any global shell Pinecone key
    process.env[key] = val;
  }
}

async function fetchDocChunks(entry: CuratedDocEntry): Promise<ChunkDocument[]> {
  const res = await fetch(entry.sourceUrl, {
    headers: { 'User-Agent': 'Introspect-CCA-F-StagingIngest/1.0' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${entry.sourceUrl}`);
  }

  if (entry.kind === 'exam_guide_pdf') {
    const buf = Buffer.from(await res.arrayBuffer());
    const tmpPdf = path.join(os.tmpdir(), 'ccar-f-exam-guide-v1.2.pdf');
    fs.writeFileSync(tmpPdf, buf);
    const pdfText = execFileSync('pdftotext', ['-layout', tmpPdf, '-'], {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    });
    fs.unlinkSync(tmpPdf);
    return chunkExamGuidePdfText(entry, pdfText);
  }

  const md = await res.text();
  return chunkMarkdownDocument(entry, md);
}

async function main() {
  loadDotEnv();
  const writeNamespace =
    process.env.PINECONE_WRITE_NAMESPACE || DEFAULT_STAGING_WRITE_NAMESPACE;
  const reset = process.argv.includes('--reset');

  console.log(
    `Ingesting ${STAGING_CORPUS_MANIFEST.length} curated official pages into ${writeNamespace}...`
  );

  const index = getKnowledgeIndex(writeNamespace);

  if (reset) {
    console.log(`Resetting namespace ${writeNamespace}...`);
    try {
      await index.documents.delete({ deleteAll: true });
    } catch (err) {
      console.warn('Reset delete warning (may already be empty):', err);
    }
  }

  const allChunks: ChunkDocument[] = [];
  const docSummary: Array<{
    docSlug: string;
    chunks: number;
    sectionKeys: string[];
    scopeStatuses: string[];
  }> = [];

  for (const entry of STAGING_CORPUS_MANIFEST) {
    const chunks = await fetchDocChunks(entry);
    allChunks.push(...chunks);
    const sectionKeys = Array.from(new Set(chunks.map((c) => c.section_key)));
    const scopeStatuses = Array.from(new Set(chunks.map((c) => c.scope_status)));
    docSummary.push({
      docSlug: entry.docSlug,
      chunks: chunks.length,
      sectionKeys,
      scopeStatuses,
    });
    console.log(
      `  [ok] ${entry.docSlug}: ${chunks.length} chunks across ${sectionKeys.length} sections (${scopeStatuses.join(',')})`
    );
  }

  // Upsert in batches of 40 documents (respects integrated embedding payload limits)
  const BATCH_SIZE = 40;
  let totalUpserted = 0;
  let totalEmbedTokens = 0;

  for (let i = 0; i < allChunks.length; i += BATCH_SIZE) {
    const batch = allChunks.slice(i, i + BATCH_SIZE);
    const res = await index.documents.upsert({
      documents: batch as unknown as Array<{ _id: string; [key: string]: unknown }>,
    });
    totalUpserted += res.upsertedCount ?? batch.length;
    totalEmbedTokens += res.usage?.embedTotalTokens ?? 0;
    console.log(
      `  upserted batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(allChunks.length / BATCH_SIZE)}: ${batch.length} docs (cum=${totalUpserted})`
    );
  }

  // Verify zero sample-question leakage from Exam Guide §9
  const sampleLeakCheck = allChunks.filter((c) =>
    /sample question \d+|correct answer:\s*[A-D]\b/i.test(c.chunk_text)
  );
  if (sampleLeakCheck.length > 0) {
    console.warn(
      `WARNING: Found ${sampleLeakCheck.length} chunks mentioning sample question text:`,
      sampleLeakCheck.map((c) => c._id)
    );
  } else {
    console.log('Verified: 0 Exam Guide §9 sample question chunks present.');
  }

  const outDir = path.resolve(process.cwd(), 'prototype-results');
  fs.mkdirSync(outDir, { recursive: true });
  const summaryPath = path.join(outDir, 'staging-ingest-summary.json');
  fs.writeFileSync(
    summaryPath,
    JSON.stringify(
      {
        ingestedAt: new Date().toISOString(),
        writeNamespace,
        pageCount: STAGING_CORPUS_MANIFEST.length,
        totalChunks: allChunks.length,
        totalUpserted,
        totalEmbedTokens,
        docs: docSummary,
      },
      null,
      2
    )
  );
  console.log(`\nDone! Upserted ${totalUpserted} chunks (${totalEmbedTokens} embed tokens). Summary: ${summaryPath}`);
}

main().catch((err) => {
  console.error('Ingestion failed:', err);
  process.exit(1);
});
