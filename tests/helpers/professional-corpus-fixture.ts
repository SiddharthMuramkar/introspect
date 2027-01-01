import {
  defaultGuideVersionForExam,
  getExamContract,
  type RegisteredExamContract,
} from '@/lib/content/exam-contracts';
import { loadContentRelease } from '@/lib/content/loader';
import type { ChunkDocument } from '@/lib/pinecone/chunker';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { ingestCorpus } from '@/lib/pinecone/ingest';
import { createInMemoryPineconeAdapter } from '@/lib/testing/adapters';

/**
 * Made-up guide and page text for the Professional exams (#256, #275). Nothing here needs an edit when
 * a Topic lands: the page text follows from the exam contract, its golden queries and the section
 * anchors that the Course's Lessons and widgets cite.
 */
export type ProfessionalExamCode = 'ccar-p' | 'ccdv-p';

interface GuideLayout {
  /** The same namespace as in the Course's `release-manifest.yaml`. */
  readonly namespace: string;
  /** Where section 5 starts. Section 4 is on page 3 of both guides. */
  readonly outlinePage: number;
  readonly firstSkillPage: number;
  /** The first skill on each later page of the real guide, because guide anchors hold page numbers. */
  readonly laterPagesStartWith: readonly string[];
  readonly samplesPage: number;
  readonly scoringPage: number;
}

const GUIDE_LAYOUTS: Readonly<Record<ProfessionalExamCode, GuideLayout>> = {
  'ccar-p': {
    namespace: 'ccar-p-knowledge-v1-1',
    outlinePage: 4,
    firstSkillPage: 4,
    laterPagesStartWith: [
      'ccarp-end-to-end-architecture-evaluation',
      'ccarp-prompting-technique-selection',
      'ccarp-instrumentation-and-monitoring-gaps',
      'ccarp-llm-as-judge-design-and-bias',
      'ccarp-assess-and-rank-risks',
      'ccarp-packaging-and-distributing-claude-code-workflows',
    ],
    samplesPage: 11,
    scoringPage: 13,
  },
  'ccdv-p': {
    namespace: 'ccdv-p-knowledge-v1-0',
    outlinePage: 3,
    firstSkillPage: 4,
    laterPagesStartWith: [
      'ccdvp-context-and-memory-architecture',
      'ccdvp-telemetry-and-instrumentation',
      'ccdvp-llm-as-judge-engineering',
      'ccdvp-identity-secrets-and-audit-at-scale',
    ],
    samplesPage: 9,
    scoringPage: 11,
  },
};

export function professionalContract(examCode: ProfessionalExamCode): RegisteredExamContract {
  return getExamContract(examCode, defaultGuideVersionForExam(examCode)!);
}

export function professionalNamespace(examCode: ProfessionalExamCode): string {
  return GUIDE_LAYOUTS[examCode].namespace;
}

/** One line per page, exactly as `pdftotext -layout` prints it. */
const RUNNING_HEADER =
  'Claude Certification Program                                                    Exam guide';

/**
 * Synthetic page-separated (`\f`) layout text with sections `1.` through `15.`.
 * Every `DROPPED` line belongs to a section that must never reach the index.
 */
export function buildProfessionalGuideLayoutText(contract: RegisteredExamContract): string {
  const layout = GUIDE_LAYOUTS[contract.examCode as ProfessionalExamCode];
  const pages: string[][] = Array.from({ length: layout.scoringPage }, () => []);
  pages[0].push(
    '1. About This Certification',
    'DROPPED about.',
    '2. Purpose and Value of the Credential',
    'DROPPED purpose.'
  );
  pages[2].push(
    '3. Intended Audience',
    'DROPPED audience.',
    '4. Exam Details at a Glance',
    'Number of items         70, of which 60 are scored and 10 are unscored items',
    'Time limit              120 minutes'
  );
  pages[layout.outlinePage - 1].push(
    '5. Exam Content Outline (Blueprint)',
    'The blueprint lists the areas and their weights.'
  );
  let page = layout.firstSkillPage;
  for (const [i, domain] of contract.examDomains.entries()) {
    const skills = contract.taskStatements.filter((ts) => ts.domainId === domain.domainId);
    if (layout.laterPagesStartWith.includes(skills[0].taskStatementId)) page += 1;
    pages[page - 1].push(
      `Domain ${i + 1}: ${domain.title} (${domain.weightPercent}%)`,
      '',
      `Intro prose for area ${i + 1}.`,
      ''
    );
    for (const [s, skill] of skills.entries()) {
      if (s > 0 && layout.laterPagesStartWith.includes(skill.taskStatementId)) page += 1;
      const asked = contract.goldenRetrievalQueries
        .filter((q) => q.expectedTerm === skill.title)
        .map((q) => `Made-up answer: ${q.query}`);
      pages[page - 1].push(
        skill.title,
        '',
        `Made-up detail for ${skill.learner_label}.`,
        ...asked,
        ''
      );
    }
  }
  pages[page - 1].push('6. How to Prepare', 'Practice with small projects of your own.');
  pages[layout.samplesPage - 1].push(
    '7. Sample Questions',
    'DROPPED samples intro.',
    ...[1, 2, 3].flatMap((n) => [
      `Sample ${n} · Domain ${n} — ${contract.examDomains[n - 1].title}`,
      `DROPPED sample ${n}.`,
    ]),
    'Answer key and rationale',
    ...[1, 2, 3].map((n) => `Sample ${n}: B. DROPPED rationale ${n}.`)
  );
  pages[layout.scoringPage - 1].push(
    '8. How the Exam Is Scored',
    'The passing score is 720 on a scale of 100 to 1,000. Unscored items do not count toward the score.',
    '9. Registration and Scheduling',
    'DROPPED registration.'
  );
  pages.push(
    ['10. Exam Policies', 'DROPPED policies.', '11. Exam-Day Experience and Rules of Conduct', 'DROPPED day.'],
    ['12. Confidentiality and Non-Disclosure', 'DROPPED secrets.', '13. Credential Maintenance and Recertification', 'DROPPED renewal.'],
    ['14. Candidate Support, Appeals, and Privacy', 'DROPPED support.', '15. Document Control', 'DROPPED control.']
  );
  return pages.map((lines) => [...lines, '', RUNNING_HEADER].join('\n')).join('\n\f');
}

/**
 * Every `<doc slug>#<anchor>` that the Course's own files and Shared Lesson copies cite, as a
 * `ref_value` or as a plain string in a Step's `pinned_source_refs` or the `sources` of a checked fact.
 */
async function citedSectionKeys(examCode: ProfessionalExamCode): Promise<string[]> {
  const loaded = await loadContentRelease({
    dir: `content/courses/${examCode}`,
    requireApprovals: false,
  });
  const text = JSON.stringify(loaded.lessons);
  return [...text.matchAll(/"([a-z0-9-]+\/[a-z0-9.-]+#[^"\s]+)"/g)].map((m) => m[1]);
}

function buildDocMarkdown(
  contract: RegisteredExamContract,
  docSlug: string,
  citedKeys: readonly string[]
): string {
  const textByAnchor = new Map<string, string[]>();
  const add = (anchor: string, line?: string) => {
    const lines = textByAnchor.get(anchor) ?? [];
    if (line) lines.push(line);
    textByAnchor.set(anchor, lines);
  };
  for (const key of citedKeys) {
    if (key.startsWith(`${docSlug}#`)) add(key.slice(docSlug.length + 1));
  }
  for (const q of contract.goldenRetrievalQueries) {
    if (!q.expectedDocSlugs.includes(docSlug)) continue;
    const answer = `Made-up answer: ${q.query} ${q.expectedTerm ?? ''}`;
    const anchors = (q.expectedSectionKeys ?? [])
      .filter((key) => key.startsWith(`${docSlug}#`))
      .map((key) => key.slice(docSlug.length + 1));
    for (const anchor of anchors.length > 0 ? anchors : ['golden-answers']) add(anchor, answer);
  }
  if (textByAnchor.size === 0) add('overview-of-the-page');
  // The chunker joins a section under about 100 tokens to its neighbor, so every section gets padding.
  return [...textByAnchor]
    .map(([anchor, lines]) => {
      const heading = anchor.replaceAll('-', ' ');
      const padding = `Made-up text for the section "${heading}" of ${docSlug}. `.repeat(12);
      return `## ${heading} {#${anchor}}\n\n${lines.join('\n\n')}\n\n${padding}\n`;
    })
    .join('\n');
}

/**
 * Runs the real ingest path over the guide and every page of the contract with a fixture fetcher and
 * a capturing transport, so nothing touches the network or Pinecone.
 */
export async function buildProfessionalFixtureChunks(
  examCode: ProfessionalExamCode,
  contract: RegisteredExamContract = professionalContract(examCode)
): Promise<{ documents: ChunkDocument[]; chunks: RetrievedChunk[] }> {
  const citedKeys = await citedSectionKeys(examCode);
  const documents: ChunkDocument[] = [];
  await ingestCorpus({
    examCode,
    contract,
    namespace: professionalNamespace(examCode),
    fetcher: {
      fetchExamGuidePdfText: async () => buildProfessionalGuideLayoutText(contract),
      fetchMarkdown: async (entry) => buildDocMarkdown(contract, entry.docSlug, citedKeys),
    },
    transport: {
      upsertDocuments: async (batch) => {
        documents.push(...batch);
        return { upsertedCount: batch.length };
      },
    },
  });
  const chunks = documents.map((doc) => ({
    id: doc._id,
    score: null,
    chunkText: doc.chunk_text,
    headingPath: doc.heading_path,
    sectionKey: doc.section_key,
    docSlug: doc.doc_slug,
    sourcePortal: doc.source_portal,
    examDomains: doc.exam_domains,
    taskStatements: doc.task_statements,
    productArea: doc.product_area,
    scopeStatus: doc.scope_status,
    symbols: doc.symbols,
    citationUrl: doc.citation_url,
    docTitle: doc.doc_title,
    docVersion: doc.doc_version,
    chunkIndex: doc.chunk_index,
    chunkCount: doc.chunk_count,
    ...(doc.pdf_page ? { pdfPage: doc.pdf_page } : {}),
  }));
  return { documents, chunks };
}

/** An offline search index that holds `chunks` in the exam's own namespace and nothing elsewhere. */
export function professionalSearchDeps(
  examCode: ProfessionalExamCode,
  chunks: RetrievedChunk[]
) {
  const adapter = createInMemoryPineconeAdapter([], {
    chunksByNamespace: { [professionalNamespace(examCode)]: chunks },
  });
  return {
    adapter,
    searchFn: (params: Parameters<typeof adapter.searchDocs>[0]) => adapter.searchDocs(params),
    fetchRefsFn: (
      refs: Parameters<typeof adapter.fetchCoreLessonSources>[0],
      opts?: Parameters<typeof adapter.fetchCoreLessonSources>[1]
    ) => adapter.fetchCoreLessonSources(refs, opts),
  };
}
