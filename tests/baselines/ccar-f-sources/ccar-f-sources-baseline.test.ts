import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS } from '@/lib/content/schemas';
import { chunkExamGuidePdfText, type ChunkDocument } from '@/lib/pinecone/chunker';
import {
  CURATED_CORPUS_MANIFEST,
  validateCorpusManifest,
  type CuratedDocEntry,
} from '@/lib/pinecone/corpus-manifest';
import {
  EXCLUDED_SAMPLE_PAGE_MAX,
  EXCLUDED_SAMPLE_PAGE_MIN,
  EXPECTED_EXAM_GUIDE_PAGE_COUNT,
  EXPECTED_EXAM_GUIDE_SECTION_COUNT,
  EXPECTED_EXAM_GUIDE_SURROUNDING_SECTION_COUNT,
  EXPECTED_EXAM_GUIDE_TASK_STATEMENT_COUNT,
  EXPECTED_OFFICIAL_DOCS_COUNT,
  OFFICIAL_DOC_PINNED_FIELDS,
  assembleExamGuideFixturePdfText,
  computeOfficialDocEntrySha256,
  computeOfficialDocsCombinedSha256,
  verifyExamGuideBaselineManifestIntegrity,
  verifyExamGuideChunksAgainstBaseline,
  verifyOfficialDocsAgainstBaseline,
  verifyOfficialDocsBaselineManifestIntegrity,
  type ExamGuideBaselineManifest,
  type ExamGuideStructureFixture,
  type OfficialDocsBaselineManifest,
} from './verifier';

const BASELINE_DIR = __dirname;
const REPO_ROOT = path.resolve(BASELINE_DIR, '../../..');

function readJsonReadOnly<T>(filename: string): T {
  const fullPath = path.join(BASELINE_DIR, filename);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as T;
}

function cloneManifest(manifest: ReadonlyArray<CuratedDocEntry>): CuratedDocEntry[] {
  return manifest.map((entry) => ({
    ...entry,
    examDomains: [...entry.examDomains],
    taskStatements: [...entry.taskStatements],
  }));
}

function collectYamlFiles(rootDir: string): string[] {
  const files: string[] = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        stack.push(fullPath);
      } else if (dirent.isFile() && /\.ya?ml$/i.test(dirent.name)) {
        files.push(fullPath);
      }
    }
  }
  return files.sort();
}

function expectFailureContaining(fn: () => void, expectedFragments: ReadonlyArray<string>): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  const message = (caught as Error).message;
  for (const fragment of expectedFragments) {
    expect(message).toContain(fragment);
  }
}

describe('Architect Foundations official docs manifest baseline (#203)', () => {
  const baseline = readJsonReadOnly<OfficialDocsBaselineManifest>('official-docs.baseline.json');

  it('has valid committed baseline manifest integrity across all 47 entries and 11 pinned fields', () => {
    expect(() => verifyOfficialDocsBaselineManifestIntegrity(baseline)).not.toThrow();
    expect(baseline.entryCount).toBe(EXPECTED_OFFICIAL_DOCS_COUNT);
    expect(baseline.entries).toHaveLength(EXPECTED_OFFICIAL_DOCS_COUNT);
    expect(baseline.fieldsPinned).toEqual([...OFFICIAL_DOC_PINNED_FIELDS]);
  });

  it('matches live CURATED_CORPUS_MANIFEST strictly across all 47 ordered slugs, 11-field digests, and combined digest', () => {
    expect(CURATED_CORPUS_MANIFEST).toHaveLength(EXPECTED_OFFICIAL_DOCS_COUNT);
    expect(validateCorpusManifest(CURATED_CORPUS_MANIFEST)).toEqual({ valid: true, errors: [] });

    expect(() => verifyOfficialDocsAgainstBaseline(CURATED_CORPUS_MANIFEST, baseline)).not.toThrow();

    expect(CURATED_CORPUS_MANIFEST.map((e) => e.docSlug)).toEqual(
      baseline.entries.map((e) => e.docSlug)
    );

    const recomputedCombined = computeOfficialDocsCombinedSha256(
      CURATED_CORPUS_MANIFEST.map((e) => ({
        docSlug: e.docSlug,
        sha256: computeOfficialDocEntrySha256(e),
      }))
    );
    expect(recomputedCombined).toBe(baseline.combinedSha256);
  });

  it('fails reporting the exact drifted slug on any edit to any of the 11 pinned fields', () => {
    const fieldMutations: Array<{
      label: string;
      slug: string;
      extraExpected?: string[];
      mutate: (entry: CuratedDocEntry) => void;
    }> = [
      {
        label: 'docSlug',
        slug: 'agent-sdk/sessions',
        extraExpected: ['agent-sdk/sessions-drifted'],
        mutate: (entry) => {
          entry.docSlug = 'agent-sdk/sessions-drifted';
        },
      },
      {
        label: 'docTitle',
        slug: 'agent-sdk/hooks',
        mutate: (entry) => {
          entry.docTitle = `${entry.docTitle} (edited)`;
        },
      },
      {
        label: 'sourceUrl',
        slug: 'platform/structured-outputs',
        mutate: (entry) => {
          entry.sourceUrl = `${entry.sourceUrl}?v=2`;
        },
      },
      {
        label: 'canonicalUrl',
        slug: 'claude-code/memory',
        mutate: (entry) => {
          entry.canonicalUrl = `${entry.canonicalUrl}-v2`;
        },
      },
      {
        label: 'sourcePortal',
        slug: 'mcp/spec-server-tools',
        mutate: (entry) => {
          entry.sourcePortal = 'code_docs';
        },
      },
      {
        label: 'examDomains value',
        slug: 'claude-code/hooks',
        mutate: (entry) => {
          entry.examDomains = ['d1', 'd3', 'd5'];
        },
      },
      {
        label: 'examDomains order',
        slug: 'claude-code/hooks',
        mutate: (entry) => {
          entry.examDomains = ['d3', 'd1'];
        },
      },
      {
        label: 'taskStatements value',
        slug: 'agent-sdk/subagents',
        mutate: (entry) => {
          entry.taskStatements = ['1.2', '1.3', '1.6'];
        },
      },
      {
        label: 'taskStatements order',
        slug: 'agent-sdk/subagents',
        mutate: (entry) => {
          entry.taskStatements = ['5.3', '1.6', '1.3', '1.2'];
        },
      },
      {
        label: 'productArea',
        slug: 'claude-code/mcp',
        mutate: (entry) => {
          entry.productArea = 'claude-code';
        },
      },
      {
        label: 'scopeStatus',
        slug: 'platform/compaction',
        mutate: (entry) => {
          entry.scopeStatus = 'conceptual_only';
        },
      },
      {
        label: 'kind',
        slug: 'anthropic-research/building-effective-agents',
        mutate: (entry) => {
          entry.kind = 'markdown';
        },
      },
      {
        label: 'overviewOnly true -> false',
        slug: 'platform/prompt-caching-overview',
        mutate: (entry) => {
          entry.overviewOnly = false;
        },
      },
      {
        label: 'overviewOnly true -> omitted',
        slug: 'platform/prompt-caching-overview',
        mutate: (entry) => {
          delete entry.overviewOnly;
        },
      },
      {
        label: 'overviewOnly omitted -> true',
        slug: 'agent-sdk/hooks',
        mutate: (entry) => {
          entry.overviewOnly = true;
        },
      },
    ];

    for (const testCase of fieldMutations) {
      const mutated = cloneManifest(CURATED_CORPUS_MANIFEST);
      const target = mutated.find((e) => e.docSlug === testCase.slug);
      expect(target, `Expected manifest to contain ${testCase.slug} for ${testCase.label}`).toBeDefined();
      testCase.mutate(target!);

      expectFailureContaining(
        () => verifyOfficialDocsAgainstBaseline(mutated, baseline),
        [testCase.slug, ...(testCase.extraExpected ?? [])]
      );
    }
  });

  it('fails reporting the exact slug on entry removal, addition, duplication, or reordering', () => {
    // Removal
    const removedSlug = 'claude-code/skills';
    const withRemoval = cloneManifest(CURATED_CORPUS_MANIFEST).filter(
      (entry) => entry.docSlug !== removedSlug
    );
    expectFailureContaining(() => verifyOfficialDocsAgainstBaseline(withRemoval, baseline), [
      'Missing',
      removedSlug,
    ]);

    // Addition
    const addedSlug = 'agent-sdk/unexpected-new-guide';
    const withAddition = [
      ...cloneManifest(CURATED_CORPUS_MANIFEST),
      {
        ...cloneManifest(CURATED_CORPUS_MANIFEST)[1],
        docSlug: addedSlug,
      },
    ];
    expectFailureContaining(() => verifyOfficialDocsAgainstBaseline(withAddition, baseline), [
      'Unexpected',
      addedSlug,
    ]);

    // Duplication
    const dupSlug = 'agent-sdk/hooks';
    const withDup = [
      ...cloneManifest(CURATED_CORPUS_MANIFEST),
      { ...cloneManifest(CURATED_CORPUS_MANIFEST).find((e) => e.docSlug === dupSlug)! },
    ];
    expectFailureContaining(() => verifyOfficialDocsAgainstBaseline(withDup, baseline), [
      'Duplicate',
      dupSlug,
    ]);

    // Reordering
    const reordered = cloneManifest(CURATED_CORPUS_MANIFEST);
    const firstSlug = reordered[1].docSlug;
    const secondSlug = reordered[2].docSlug;
    [reordered[1], reordered[2]] = [reordered[2], reordered[1]];
    expectFailureContaining(() => verifyOfficialDocsAgainstBaseline(reordered, baseline), [
      'order drift',
      firstSlug,
      secondSlug,
    ]);
  });

  it('fails manifest integrity verification when combinedSha256 is tampered', () => {
    const tampered: OfficialDocsBaselineManifest = {
      ...baseline,
      combinedSha256: '0'.repeat(64),
    };
    expectFailureContaining(() => verifyOfficialDocsBaselineManifestIntegrity(tampered), [
      'combinedSha256',
    ]);
  });
});

describe('Architect Foundations Exam Guide v1.2 section keys baseline (#203)', () => {
  const baseline = readJsonReadOnly<ExamGuideBaselineManifest>('exam-guide-v1.2.baseline.json');
  const fixture = readJsonReadOnly<ExamGuideStructureFixture>(
    'exam-guide-v1.2.structure.fixture.json'
  );
  const examGuideEntry = CURATED_CORPUS_MANIFEST.find(
    (entry) => entry.docSlug === 'exam-guide/ccar-f-v1.2'
  )!;

  it('has valid committed baseline manifest integrity across all 42 unique keys (30 Task Statements + 12 surrounding sections)', () => {
    expect(examGuideEntry).toBeDefined();
    expect(() => verifyExamGuideBaselineManifestIntegrity(baseline)).not.toThrow();

    expect(baseline.sectionCount).toBe(EXPECTED_EXAM_GUIDE_SECTION_COUNT);
    expect(baseline.sections).toHaveLength(EXPECTED_EXAM_GUIDE_SECTION_COUNT);
    expect(baseline.taskStatementSectionCount).toBe(EXPECTED_EXAM_GUIDE_TASK_STATEMENT_COUNT);
    expect(baseline.surroundingSectionCount).toBe(EXPECTED_EXAM_GUIDE_SURROUNDING_SECTION_COUNT);

    const coreSections = baseline.sections.filter((s) => s.scope_status === 'core');
    const outOfScopeSections = baseline.sections.filter(
      (s) => s.scope_status === 'out_of_scope_rule'
    );
    expect(coreSections).toHaveLength(40);
    expect(outOfScopeSections.map((s) => s.section_key)).toEqual([
      'exam-guide/ccar-f-v1.2#page-39-appendix',
      'exam-guide/ccar-f-v1.2#page-41-out-of-scope-topics',
    ]);

    const taskStatements = baseline.sections
      .map((s) => s.heading.match(/^Task Statement (\d\.\d):/)?.[1])
      .filter((ts): ts is string => ts !== undefined);
    expect(taskStatements).toEqual([...CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS]);
  });

  it('runs chunkExamGuidePdfText on the offline fixture and emits exact ordered 42 section keys, exact scope_status, and zero §9/§10 sample chunks', () => {
    expect(fixture.pageCount).toBe(EXPECTED_EXAM_GUIDE_PAGE_COUNT);
    expect(fixture.pages).toHaveLength(EXPECTED_EXAM_GUIDE_PAGE_COUNT);

    // Confirm synthetic §9 and §10 pages exist strictly between pages 28 and 38 in the fixture
    const samplePagesText = fixture.pages
      .filter((p) => p.page >= EXCLUDED_SAMPLE_PAGE_MIN && p.page <= EXCLUDED_SAMPLE_PAGE_MAX)
      .map((p) => p.lines.join('\n'))
      .join('\n');
    expect(samplePagesText).toContain('9. Sample Questions');
    expect(samplePagesText).toContain('10. Sample Question Answer Key');
    expect(fixture.excludedSampleSentinels.length).toBeGreaterThanOrEqual(2);

    const rawPdfText = assembleExamGuideFixturePdfText(fixture);
    const firstChunks = chunkExamGuidePdfText(examGuideEntry, rawPdfText);
    const secondChunks = chunkExamGuidePdfText(examGuideEntry, rawPdfText);

    // Byte-identical deterministic cutter output
    expect(firstChunks).toEqual(secondChunks);
    expect(firstChunks).toHaveLength(EXPECTED_EXAM_GUIDE_SECTION_COUNT);

    // Zero chunks emitted from pages 28..38 or sections 9 and 10
    const leakedByPage = firstChunks.filter(
      (chunk) =>
        chunk.pdf_page !== undefined &&
        chunk.pdf_page >= EXCLUDED_SAMPLE_PAGE_MIN &&
        chunk.pdf_page <= EXCLUDED_SAMPLE_PAGE_MAX
    );
    expect(leakedByPage).toEqual([]);
    for (const sentinel of fixture.excludedSampleSentinels) {
      expect(firstChunks.some((c) => c.chunk_text.includes(sentinel))).toBe(false);
    }

    // Exact strict verification against baseline manifest
    expect(() =>
      verifyExamGuideChunksAgainstBaseline(firstChunks, baseline, examGuideEntry, {
        excludedSentinels: fixture.excludedSampleSentinels,
      })
    ).not.toThrow();

    expect(firstChunks.map((c) => c.section_key)).toEqual(
      baseline.sections.map((s) => s.section_key)
    );
    expect(firstChunks.map((c) => c.scope_status)).toEqual(
      baseline.sections.map((s) => s.scope_status)
    );
    expect(firstChunks.map((c) => c.pdf_page)).toEqual(baseline.sections.map((s) => s.page));
  });

  it('spans all 33 unique Exam Guide v1.2 section keys cited across public Architect Foundations Lessons and Interactive Widget assets', () => {
    const citedKeys = new Set<string>();
    const keyRe = /exam-guide\/ccar-f-v1\.2#[a-z0-9-]+/g;

    for (const relDir of ['content/lessons', 'content/assets']) {
      for (const filePath of collectYamlFiles(path.join(REPO_ROOT, relDir))) {
        const text = fs.readFileSync(filePath, 'utf8');
        for (const match of text.matchAll(keyRe)) {
          citedKeys.add(match[0]);
        }
      }
    }

    expect(citedKeys.size).toBe(33);
    const baselineKeySet = new Set(baseline.sections.map((s) => s.section_key));
    for (const citedKey of [...citedKeys].sort()) {
      expect(
        baselineKeySet.has(citedKey),
        `Cited guide section_key "${citedKey}" is missing from the 42-key Exam Guide v1.2 baseline`
      ).toBe(true);
    }
  });

  it('fails reporting the exact drifted section_key on section key, scope_status, page, heading, order, removal, addition, or §9/§10 leak', () => {
    const baseChunks = chunkExamGuidePdfText(
      examGuideEntry,
      assembleExamGuideFixturePdfText(fixture)
    );
    const cloneChunks = (): ChunkDocument[] => baseChunks.map((c) => ({ ...c }));

    // 1. Mutate one emitted section_key directly
    const mutatedKeyChunks = cloneChunks();
    const origKey = 'exam-guide/ccar-f-v1.2#page-7-task-statement-15-apply-agent-sdk-hooks-';
    const driftedKey = 'exam-guide/ccar-f-v1.2#page-7-task-statement-15-drifted-key';
    const keyTarget = mutatedKeyChunks.find((c) => c.section_key === origKey)!;
    keyTarget.section_key = driftedKey;
    expectFailureContaining(
      () => verifyExamGuideChunksAgainstBaseline(mutatedKeyChunks, baseline, examGuideEntry),
      [origKey, driftedKey]
    );

    // 2. Mutate scope_status: out_of_scope_rule -> core
    const mutatedOutOfScopeChunks = cloneChunks();
    const outScopeKey = 'exam-guide/ccar-f-v1.2#page-41-out-of-scope-topics';
    mutatedOutOfScopeChunks.find((c) => c.section_key === outScopeKey)!.scope_status = 'core';
    expectFailureContaining(
      () => verifyExamGuideChunksAgainstBaseline(mutatedOutOfScopeChunks, baseline, examGuideEntry),
      ['scope_status', outScopeKey]
    );

    // 3. Mutate scope_status: core -> out_of_scope_rule
    const mutatedCoreChunks = cloneChunks();
    const coreKey = 'exam-guide/ccar-f-v1.2#page-5-task-statement-11-design-and-implement-a';
    mutatedCoreChunks.find((c) => c.section_key === coreKey)!.scope_status = 'out_of_scope_rule';
    expectFailureContaining(
      () => verifyExamGuideChunksAgainstBaseline(mutatedCoreChunks, baseline, examGuideEntry),
      ['scope_status', coreKey]
    );

    // 4. Mutate pdf_page + citation_url
    const mutatedPageChunks = cloneChunks();
    const pageKey = 'exam-guide/ccar-f-v1.2#page-25-exercise-1-build-a-multi-tool-agent-with';
    const pageTarget = mutatedPageChunks.find((c) => c.section_key === pageKey)!;
    pageTarget.pdf_page = 26;
    pageTarget.citation_url = `${examGuideEntry.canonicalUrl}#page=26`;
    expectFailureContaining(
      () => verifyExamGuideChunksAgainstBaseline(mutatedPageChunks, baseline, examGuideEntry),
      ['pdf_page', pageKey]
    );

    // 5. Mutate heading_path
    const mutatedHeadingChunks = cloneChunks();
    const headingKey = 'exam-guide/ccar-f-v1.2#page-3-exam-scenarios';
    mutatedHeadingChunks.find((c) => c.section_key === headingKey)!.heading_path =
      `${examGuideEntry.docTitle} > 5. Exam Scenarios (Changed)`;
    expectFailureContaining(
      () => verifyExamGuideChunksAgainstBaseline(mutatedHeadingChunks, baseline, examGuideEntry),
      ['heading', headingKey]
    );

    // 6. Remove one section
    const removedKey = 'exam-guide/ccar-f-v1.2#page-24-how-to-prepare';
    const withRemoval = cloneChunks().filter((c) => c.section_key !== removedKey);
    expectFailureContaining(
      () => verifyExamGuideChunksAgainstBaseline(withRemoval, baseline, examGuideEntry),
      ['Missing', removedKey]
    );

    // 7. Reorder two adjacent sections
    const reordered = cloneChunks();
    const swapA = reordered[4].section_key;
    const swapB = reordered[5].section_key;
    [reordered[4], reordered[5]] = [reordered[5], reordered[4]];
    expectFailureContaining(
      () => verifyExamGuideChunksAgainstBaseline(reordered, baseline, examGuideEntry),
      ['order drift', swapA, swapB]
    );

    // 8. End-to-end fixture heading edit flows through chunkExamGuidePdfText and fails naming the exact key
    const mutatedFixture: ExamGuideStructureFixture = {
      ...fixture,
      pages: fixture.pages.map((p) =>
        p.page === 11
          ? {
              ...p,
              lines: p.lines.map((line) =>
                line.startsWith('Task Statement 2.4:')
                  ? 'Task Statement 2.4: Integrate external MCP gateways into Claude workflows'
                  : line
              ),
            }
          : p
      ),
    };
    const endToEndChunks = chunkExamGuidePdfText(
      examGuideEntry,
      assembleExamGuideFixturePdfText(mutatedFixture)
    );
    expectFailureContaining(
      () => verifyExamGuideChunksAgainstBaseline(endToEndChunks, baseline, examGuideEntry),
      [
        'exam-guide/ccar-f-v1.2#page-11-task-statement-24-integrate-mcp-servers-',
        'exam-guide/ccar-f-v1.2#page-11-task-statement-24-integrate-external-mcp',
      ]
    );

    // 9. Leaked chunk from section 9 (page 28)
    const withSection9Leak = [
      ...cloneChunks(),
      {
        ...cloneChunks()[0],
        _id: 'exam-guide/ccar-f-v1.2#page-28-sample-questions#000',
        section_key: 'exam-guide/ccar-f-v1.2#page-28-sample-questions',
        section_anchor: 'page-28-sample-questions',
        heading_path: `${examGuideEntry.docTitle} > 9. Sample Questions`,
        pdf_page: 28,
        citation_url: `${examGuideEntry.canonicalUrl}#page=28`,
        chunk_text: `[${examGuideEntry.docTitle} > 9. Sample Questions]\n\nSYNTHETIC_SECTION_9_SAMPLE_SENTINEL_PAGE_28`,
      },
    ];
    expectFailureContaining(
      () =>
        verifyExamGuideChunksAgainstBaseline(withSection9Leak, baseline, examGuideEntry, {
          excludedSentinels: fixture.excludedSampleSentinels,
        }),
      [
        'exam-guide/ccar-f-v1.2#page-28-sample-questions',
        'SYNTHETIC_SECTION_9_SAMPLE_SENTINEL_PAGE_28',
      ]
    );

    // 10. Leaked chunk from section 10 (page 35)
    const withSection10Leak = [
      ...cloneChunks(),
      {
        ...cloneChunks()[0],
        _id: 'exam-guide/ccar-f-v1.2#page-35-sample-question-answer-key#000',
        section_key: 'exam-guide/ccar-f-v1.2#page-35-sample-question-answer-key',
        section_anchor: 'page-35-sample-question-answer-key',
        heading_path: `${examGuideEntry.docTitle} > 10. Sample Question Answer Key`,
        pdf_page: 35,
        citation_url: `${examGuideEntry.canonicalUrl}#page=35`,
        chunk_text: `[${examGuideEntry.docTitle} > 10. Sample Question Answer Key]\n\nSYNTHETIC_SECTION_10_ANSWER_KEY_SENTINEL_PAGE_35`,
      },
    ];
    expectFailureContaining(
      () =>
        verifyExamGuideChunksAgainstBaseline(withSection10Leak, baseline, examGuideEntry, {
          excludedSentinels: fixture.excludedSampleSentinels,
        }),
      [
        'exam-guide/ccar-f-v1.2#page-35-sample-question-answer-key',
        'SYNTHETIC_SECTION_10_ANSWER_KEY_SENTINEL_PAGE_35',
      ]
    );
  });

  it('fails baseline integrity verification when combinedSha256 or a section sha256 is tampered', () => {
    const tamperedCombined: ExamGuideBaselineManifest = {
      ...baseline,
      combinedSha256: 'f'.repeat(64),
    };
    expectFailureContaining(() => verifyExamGuideBaselineManifestIntegrity(tamperedCombined), [
      'combinedSha256',
    ]);

    const tamperedSectionKey = 'exam-guide/ccar-f-v1.2#page-39-appendix';
    const tamperedSection: ExamGuideBaselineManifest = {
      ...baseline,
      sections: baseline.sections.map((s) =>
        s.section_key === tamperedSectionKey ? { ...s, sha256: 'a'.repeat(64) } : s
      ),
    };
    expectFailureContaining(() => verifyExamGuideBaselineManifestIntegrity(tamperedSection), [
      tamperedSectionKey,
    ]);
  });
});
