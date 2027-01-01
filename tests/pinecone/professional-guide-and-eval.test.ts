import { beforeAll, describe, expect, it } from 'vitest';
import { getExamContract } from '@/lib/content/exam-contracts';
import type { ChunkDocument } from '@/lib/pinecone/chunker';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { runEvalRetrievalCli, runRetrievalEval } from '@/lib/pinecone/eval';
import {
  buildProfessionalFixtureChunks,
  professionalNamespace,
  professionalSearchDeps,
} from '../helpers/professional-corpus-fixture';
import { PROFESSIONAL_EXAM_SPECS } from '../helpers/professional-exam-specs';

describe.each(PROFESSIONAL_EXAM_SPECS)(
  '$shortName guide cutter and golden queries (#256, #275)',
  (spec) => {
    const { examCode } = spec;
    const contract = getExamContract(examCode, spec.guideVersion);
    const namespace = professionalNamespace(examCode);
    let documents: ChunkDocument[];
    let chunks: RetrievedChunk[];
    let guide: ChunkDocument[];

    beforeAll(async () => {
      ({ documents, chunks } = await buildProfessionalFixtureChunks(examCode));
      guide = documents.filter((d) => d.doc_slug === contract.guide.docSlug);
    });

    it('drops the running header and sections 1-3, 7 and 9-15', () => {
      const text = guide.map((d) => `${d.heading_path}\n${d.chunk_text}`).join('\n');
      expect(text).not.toContain('DROPPED');
      expect(text).not.toMatch(/Claude Certification Program|Exam guide$/m);
      expect(text).not.toMatch(/Sample [123]|Sample Questions|Answer key/);
      for (const d of guide) {
        expect(d.exam_guide_version).toBe(spec.guideVersion);
        expect(d.citation_url).toBe(`${spec.guideUrl}#page=${d.pdf_page}`);
      }
    });

    it('tags sections 4, 5, 6 and 8 with every Exam Domain and no Task Statement', () => {
      for (const title of [
        '4. Exam Details at a Glance',
        '5. Exam Content Outline (Blueprint)',
        '6. How to Prepare',
        '8. How the Exam Is Scored',
      ]) {
        const section = guide.filter((d) => d.heading_path.endsWith(`> ${title}`));
        expect(section.length, title).toBeGreaterThan(0);
        for (const doc of section) {
          expect(doc.exam_domains).toEqual(spec.domains.map(([id]) => id));
          expect(doc.task_statements).toEqual([]);
        }
      }
    });

    it('tags the intro of every area and each skill once', () => {
      spec.domains.forEach(([domainId], i) => {
        const intro = guide.filter((d) => d.chunk_text.includes(`Intro prose for area ${i + 1}.`));
        expect(intro, domainId).toHaveLength(1);
        expect(intro[0].exam_domains).toEqual([domainId]);
        expect(intro[0].task_statements).toEqual([]);
      });
      for (const [id, domainId, title] of spec.skills) {
        const skill = guide.filter((d) => d.task_statements.includes(id));
        expect(skill, id).toHaveLength(1);
        expect(skill[0].exam_domains).toEqual([domainId]);
        expect(skill[0].task_statements).toEqual([id]);
        expect(skill[0].heading_path.endsWith(`> ${title}`)).toBe(true);
      }
    });

    it('keeps a golden query for each finished Topic that its own pages can answer', () => {
      for (const [i, { topicId, docSlugs }] of contract.topicSources!.entries()) {
        const queries = contract.goldenRetrievalQueries.filter(
          (q) => q.category === topicId.replaceAll('-', '_')
        );
        // The Developer – Professional spec wants two queries per Topic, the other one wants one.
        const wanted = examCode === 'ccdv-p' ? 2 : 1;
        const where = `Topic ${i + 1}: ${topicId}`;
        if (docSlugs.length === 0) expect(queries, where).toEqual([]);
        else expect(queries.length, where).toBeGreaterThanOrEqual(wanted);
      }
      for (const q of contract.goldenRetrievalQueries) {
        expect(
          q.expectedDocSlugs.some((slug) => contract.allowedDocSlugs.includes(slug)),
          q.id
        ).toBe(true);
      }
    });

    it('passes every golden query offline over all its pages in its own namespace', async () => {
      expect([...new Set(chunks.map((c) => c.docSlug))].sort()).toEqual(
        [...contract.allowedDocSlugs].sort()
      );
      const deps = professionalSearchDeps(examCode, chunks);
      const report = await runRetrievalEval({
        namespace,
        examCode,
        requiredAnchors: contract.allowedDocSlugs.map((docSlug) => ({ type: 'page', docSlug })),
        searchFn: deps.searchFn,
        fetchRefsFn: deps.fetchRefsFn,
      });
      expect(report.queryCount).toBe(contract.goldenRetrievalQueries.length);
      expect(report.queryCount).toBeGreaterThan(0);
      expect(report.modes[0].anchorRegressions).toEqual([]);
      for (const q of report.modes[0].perQuery) {
        expect(q.hitAt5, q.id).toBe(true);
        expect(q.termMatched, q.id).toBe(true);
      }
      expect(report.gatePassed).toBe(true);

      const cli = await runEvalRetrievalCli(
        ['--exam', examCode, '--namespace', namespace, '--modes', 'rrf2'],
        { searchFn: deps.searchFn, fetchRefsFn: deps.fetchRefsFn }
      );
      expect(cli.exitCode).toBe(0);
    });

    it('fails closed without its own namespace and finds nothing in the one of another exam', async () => {
      const { searchFn, fetchRefsFn } = professionalSearchDeps(examCode, chunks);
      await expect(
        runRetrievalEval({ examCode, searchFn, fetchRefsFn })
      ).rejects.toThrow(/namespace/i);
      const foreign = await runRetrievalEval({
        namespace: 'ccar-f-knowledge-v1-2',
        examCode,
        searchFn,
        fetchRefsFn,
      });
      expect(foreign.gatePassed).toBe(false);
      expect(foreign.modes[0].perQuery.some((q) => q.hitAt5)).toBe(false);
    });
  }
);
