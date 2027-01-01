import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { getExamContract } from '@/lib/content/exam-contracts';
import { CCDV_F_EXAM_GUIDE_PDF_URL } from '@/lib/lesson/official-urls';
import type { ChunkDocument } from '@/lib/pinecone/chunker';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { runEvalRetrievalCli, runRetrievalEval } from '@/lib/pinecone/eval';
import { createInMemoryPineconeAdapter } from '@/lib/testing/adapters';
import { CCDV_F_NAMESPACE, buildCcdvFFixtureChunks } from '../helpers/ccdv-f-corpus-fixture';

const contract = getExamContract('ccdv-f', '1.1');

describe('Developer Foundations v1.1 guide cutter and golden queries (#232)', () => {
  let documents: ChunkDocument[];
  let chunks: RetrievedChunk[];
  let guide: ChunkDocument[];

  beforeAll(async () => {
    ({ documents, chunks } = await buildCcdvFFixtureChunks());
    guide = documents.filter((d) => d.doc_slug === contract.guide.docSlug);
  });

  it('drops the running header and sections 1-3, 7 and 9-15', () => {
    const text = guide.map((d) => `${d.heading_path}\n${d.chunk_text}`).join('\n');
    expect(text).not.toContain('DROPPED');
    expect(text).not.toMatch(/Claude Certification Program|Exam guide$/m);
    expect(text).not.toMatch(/Sample [123]|Sample Questions|Answer key/);
    expect(guide.every((d) => d.exam_guide_version === '1.1')).toBe(true);
    expect(guide.every((d) => d.citation_url === `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=${d.pdf_page}`)).toBe(
      true
    );
  });

  it('tags sections 4, 5, 6 and 8 with all 8 Exam Domains and no Task Statement', () => {
    for (const title of [
      '4. Exam Details at a Glance',
      '5. Exam Content Outline (Blueprint)',
      '6. How to Prepare',
      '8. How the Exam Is Scored',
    ]) {
      const section = guide.filter((d) => d.heading_path.endsWith(`> ${title}`));
      expect(section.length, title).toBeGreaterThan(0);
      for (const doc of section) {
        expect(doc.exam_domains).toEqual(contract.examDomains.map((d) => d.domainId));
        expect(doc.task_statements).toEqual([]);
      }
    }
  });

  it('tags the intro of all 8 areas and all 24 skills', () => {
    contract.examDomains.forEach((domain, i) => {
      const intro = guide.filter((d) => d.chunk_text.includes(`Intro prose for area ${i + 1}.`));
      expect(intro, domain.domainId).toHaveLength(1);
      expect(intro[0].exam_domains).toEqual([domain.domainId]);
      expect(intro[0].task_statements).toEqual([]);
    });
    expect(contract.taskStatements).toHaveLength(24);
    for (const ts of contract.taskStatements) {
      const skill = guide.filter((d) => d.task_statements.includes(ts.taskStatementId));
      expect(skill, ts.taskStatementId).toHaveLength(1);
      expect(skill[0].exam_domains).toEqual([ts.domainId]);
      expect(skill[0].task_statements).toEqual([ts.taskStatementId]);
      expect(skill[0].heading_path.endsWith(`> ${ts.title}`)).toBe(true);
    }
  });

  it('cuts every guide section that a Lesson or widget cites', () => {
    // In the real PDF an area has no text of its own, so its heading gives no section to cite.
    const keys = new Set(guide.map((d) => d.section_key).filter((key) => !/-domain-\d-/.test(key)));
    const root = path.resolve('content/courses/ccdv-f');
    const cited = fs
      .readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.yaml'))
      .flatMap((file) =>
        [
          ...fs
            .readFileSync(path.join(root, file), 'utf8')
            .matchAll(/exam-guide\/ccdv-f-v1\.1#[a-z0-9-]+/g),
        ].map(([key]) => ({ file, key }))
      );
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.filter(({ key }) => !keys.has(key))).toEqual([]);
  });

  it('passes the 242 golden queries offline over all 176 docs in its own namespace', async () => {
    const manifest = parseYaml(
      fs.readFileSync(path.resolve('content/courses/ccdv-f/release-manifest.yaml'), 'utf8')
    ) as { pinecone_namespace: string };
    expect(manifest.pinecone_namespace).toBe(CCDV_F_NAMESPACE);
    expect([...new Set(chunks.map((c) => c.docSlug))].sort()).toEqual(
      [...contract.allowedDocSlugs].sort()
    );

    const adapter = createInMemoryPineconeAdapter([], {
      chunksByNamespace: { [CCDV_F_NAMESPACE]: chunks },
    });
    const deps = {
      searchFn: (params: Parameters<typeof adapter.searchDocs>[0]) => adapter.searchDocs(params),
      fetchRefsFn: (
        refs: Parameters<typeof adapter.fetchCoreLessonSources>[0],
        opts?: Parameters<typeof adapter.fetchCoreLessonSources>[1]
      ) => adapter.fetchCoreLessonSources(refs, opts),
    };
    const report = await runRetrievalEval({
      namespace: CCDV_F_NAMESPACE,
      examCode: 'ccdv-f',
      requiredAnchors: contract.allowedDocSlugs.map((docSlug) => ({ type: 'page', docSlug })),
      ...deps,
    });
    expect(report.queryCount).toBe(242);
    expect(report.modes[0].anchorRegressions).toEqual([]);
    for (const q of report.modes[0].perQuery) {
      expect(q.hitAt5, q.id).toBe(true);
      expect(q.termMatched, q.id).toBe(true);
    }
    expect(report.gatePassed).toBe(true);

    const cli = await runEvalRetrievalCli(
      ['--exam', 'ccdv-f', '--namespace', CCDV_F_NAMESPACE, '--modes', 'rrf2'],
      deps
    );
    expect(cli.exitCode).toBe(0);
  });
});
