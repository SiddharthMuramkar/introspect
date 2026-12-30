import { computeCanonicalSha256 } from '@/lib/content/hash';
import { CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS } from '@/lib/content/schemas';
import type { ChunkDocument } from '@/lib/pinecone/chunker';
import type { CuratedDocEntry } from '@/lib/pinecone/corpus-manifest';

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export const OFFICIAL_DOC_PINNED_FIELDS = [
  'docSlug',
  'docTitle',
  'sourceUrl',
  'canonicalUrl',
  'sourcePortal',
  'examDomains',
  'taskStatements',
  'productArea',
  'scopeStatus',
  'kind',
  'overviewOnly',
] as const;

export const EXPECTED_OFFICIAL_DOCS_COUNT = 47 as const;
export const EXPECTED_EXAM_GUIDE_SECTION_COUNT = 42 as const;
export const EXPECTED_EXAM_GUIDE_TASK_STATEMENT_COUNT = 30 as const;
export const EXPECTED_EXAM_GUIDE_SURROUNDING_SECTION_COUNT = 12 as const;
export const EXPECTED_EXAM_GUIDE_PAGE_COUNT = 41 as const;
export const EXCLUDED_SAMPLE_PAGE_MIN = 28 as const;
export const EXCLUDED_SAMPLE_PAGE_MAX = 38 as const;

export interface CanonicalOfficialDocEntry {
  docSlug: string;
  docTitle: string;
  sourceUrl: string;
  canonicalUrl: string;
  sourcePortal: CuratedDocEntry['sourcePortal'];
  examDomains: CuratedDocEntry['examDomains'];
  taskStatements: string[];
  productArea: CuratedDocEntry['productArea'];
  scopeStatus: CuratedDocEntry['scopeStatus'];
  kind: CuratedDocEntry['kind'];
  overviewOnly: boolean;
}

export interface OfficialDocBaselineEntry {
  docSlug: string;
  sha256: string;
}

export interface OfficialDocsBaselineManifest {
  schemaVersion: 1;
  examCode: 'ccar-f';
  examGuideVersion: '1.2';
  entryCount: number;
  fieldsPinned: ReadonlyArray<string>;
  combinedSha256: string;
  entries: ReadonlyArray<OfficialDocBaselineEntry>;
}

export interface ExamGuideSectionDescriptor {
  page: number;
  scope_status: 'core' | 'out_of_scope_rule';
  section_key: string;
  heading: string;
}

export interface ExamGuideBaselineSection extends ExamGuideSectionDescriptor {
  sha256: string;
}

export interface ExamGuideBaselineManifest {
  schemaVersion: 1;
  examCode: 'ccar-f';
  examGuideDocSlug: 'exam-guide/ccar-f-v1.2';
  examGuideVersion: '1.2';
  sectionCount: number;
  taskStatementSectionCount: number;
  surroundingSectionCount: number;
  excludedSampleSectionPages: {
    startPage: number;
    endPage: number;
    excludedHeadings: ReadonlyArray<string>;
  };
  combinedSha256: string;
  sections: ReadonlyArray<ExamGuideBaselineSection>;
}

export interface ExamGuideFixturePage {
  page: number;
  lines: ReadonlyArray<string>;
}

export interface ExamGuideStructureFixture {
  schemaVersion: 1;
  examCode: 'ccar-f';
  examGuideDocSlug: 'exam-guide/ccar-f-v1.2';
  examGuideVersion: '1.2';
  pageCount: number;
  excludedSampleSentinels: ReadonlyArray<string>;
  pages: ReadonlyArray<ExamGuideFixturePage>;
}

/**
 * Projects a curated official documentation entry onto its complete 11 pinned fields
 * (normalizing the optional overviewOnly boolean flag so omitted and false share one
 * canonical boolean value while true remains distinct).
 */
export function normalizeOfficialDocEntry(entry: CuratedDocEntry): CanonicalOfficialDocEntry {
  return {
    docSlug: entry.docSlug,
    docTitle: entry.docTitle,
    sourceUrl: entry.sourceUrl,
    canonicalUrl: entry.canonicalUrl,
    sourcePortal: entry.sourcePortal,
    examDomains: [...entry.examDomains],
    taskStatements: [...entry.taskStatements],
    productArea: entry.productArea,
    scopeStatus: entry.scopeStatus,
    kind: entry.kind,
    overviewOnly: Boolean(entry.overviewOnly),
  };
}

export function computeOfficialDocEntrySha256(entry: CuratedDocEntry): string {
  return computeCanonicalSha256(normalizeOfficialDocEntry(entry));
}

export function computeOfficialDocsCombinedSha256(
  entries: ReadonlyArray<OfficialDocBaselineEntry>
): string {
  return computeCanonicalSha256(
    entries.map((entry) => ({
      docSlug: entry.docSlug,
      sha256: entry.sha256,
    }))
  );
}

export function computeExamGuideSectionSha256(section: ExamGuideSectionDescriptor): string {
  return computeCanonicalSha256({
    page: section.page,
    scope_status: section.scope_status,
    section_key: section.section_key,
    heading: section.heading,
  });
}

export function computeExamGuideCombinedSha256(
  sections: ReadonlyArray<ExamGuideSectionDescriptor>
): string {
  return computeCanonicalSha256(
    sections.map((section) => ({
      page: section.page,
      scope_status: section.scope_status,
      section_key: section.section_key,
      heading: section.heading,
      sha256: computeExamGuideSectionSha256(section),
    }))
  );
}

export function assembleExamGuideFixturePdfText(fixture: ExamGuideStructureFixture): string {
  if (fixture.schemaVersion !== 1) {
    throw new Error(`Unsupported fixture schemaVersion: ${String(fixture.schemaVersion)}`);
  }
  if (fixture.pageCount !== EXPECTED_EXAM_GUIDE_PAGE_COUNT) {
    throw new Error(
      `Expected Exam Guide v1.2 fixture pageCount=${EXPECTED_EXAM_GUIDE_PAGE_COUNT}, got ${fixture.pageCount}`
    );
  }
  if (fixture.pages.length !== fixture.pageCount) {
    throw new Error(
      `Fixture pageCount (${fixture.pageCount}) does not match pages.length (${fixture.pages.length})`
    );
  }

  const assembledPages: string[] = [];
  for (let idx = 0; idx < fixture.pages.length; idx++) {
    const expectedPage = idx + 1;
    const pageObj = fixture.pages[idx];
    if (pageObj.page !== expectedPage) {
      throw new Error(
        `Fixture page numbering drift at index ${idx}: expected page ${expectedPage}, got ${pageObj.page}`
      );
    }
    assembledPages.push(pageObj.lines.join('\n'));
  }

  return assembledPages.join('\f');
}

export function verifyOfficialDocsBaselineManifestIntegrity(
  baseline: OfficialDocsBaselineManifest
): void {
  const errors: string[] = [];

  if (baseline.schemaVersion !== 1) {
    errors.push(`Expected schemaVersion 1, got ${String(baseline.schemaVersion)}`);
  }
  if (baseline.examCode !== 'ccar-f') {
    errors.push(`Expected examCode "ccar-f", got "${String(baseline.examCode)}"`);
  }
  if (baseline.examGuideVersion !== '1.2') {
    errors.push(`Expected examGuideVersion "1.2", got "${String(baseline.examGuideVersion)}"`);
  }
  if (baseline.entryCount !== EXPECTED_OFFICIAL_DOCS_COUNT) {
    errors.push(
      `Expected entryCount ${EXPECTED_OFFICIAL_DOCS_COUNT}, got ${String(baseline.entryCount)}`
    );
  }
  if (baseline.entries.length !== EXPECTED_OFFICIAL_DOCS_COUNT) {
    errors.push(
      `Expected ${EXPECTED_OFFICIAL_DOCS_COUNT} baseline entries, got ${baseline.entries.length}`
    );
  }

  const expectedFields = [...OFFICIAL_DOC_PINNED_FIELDS];
  if (
    baseline.fieldsPinned.length !== expectedFields.length ||
    baseline.fieldsPinned.some((field, idx) => field !== expectedFields[idx])
  ) {
    errors.push(
      `fieldsPinned mismatch: expected [${expectedFields.join(', ')}], got [${baseline.fieldsPinned.join(', ')}]`
    );
  }

  const seenSlugs = new Set<string>();
  for (const entry of baseline.entries) {
    if (!entry.docSlug || !entry.docSlug.trim()) {
      errors.push('Baseline manifest contains an empty docSlug');
      continue;
    }
    if (seenSlugs.has(entry.docSlug)) {
      errors.push(`Duplicate docSlug "${entry.docSlug}" in official docs baseline manifest`);
    }
    seenSlugs.add(entry.docSlug);
    if (!SHA256_HEX_RE.test(entry.sha256)) {
      errors.push(`Invalid SHA-256 hex digest for "${entry.docSlug}": "${entry.sha256}"`);
    }
  }

  if (!SHA256_HEX_RE.test(baseline.combinedSha256)) {
    errors.push(`Invalid combinedSha256 hex digest: "${baseline.combinedSha256}"`);
  } else {
    const recomputed = computeOfficialDocsCombinedSha256(baseline.entries);
    if (baseline.combinedSha256 !== recomputed) {
      errors.push(
        `Official docs baseline combinedSha256 integrity mismatch: recorded ${baseline.combinedSha256}, computed ${recomputed}`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Official docs baseline manifest integrity check failed:\n- ${errors.join('\n- ')}`
    );
  }
}

export function verifyOfficialDocsAgainstBaseline(
  actualManifest: ReadonlyArray<CuratedDocEntry>,
  baseline: OfficialDocsBaselineManifest
): void {
  const errors: string[] = [];

  const baselineBySlug = new Map<string, OfficialDocBaselineEntry>();
  for (const entry of baseline.entries) {
    baselineBySlug.set(entry.docSlug, entry);
  }

  const actualBySlug = new Map<string, CuratedDocEntry>();
  const actualDigests: OfficialDocBaselineEntry[] = [];

  for (const entry of actualManifest) {
    const sha256 = computeOfficialDocEntrySha256(entry);
    actualDigests.push({ docSlug: entry.docSlug, sha256 });

    if (actualBySlug.has(entry.docSlug)) {
      errors.push(`Duplicate curated official doc slug "${entry.docSlug}"`);
      continue;
    }
    actualBySlug.set(entry.docSlug, entry);
  }

  for (const expected of baseline.entries) {
    if (!actualBySlug.has(expected.docSlug)) {
      errors.push(`Missing curated official doc slug "${expected.docSlug}"`);
    }
  }

  for (const actual of actualManifest) {
    if (!baselineBySlug.has(actual.docSlug)) {
      errors.push(`Unexpected added curated official doc slug "${actual.docSlug}"`);
    }
  }

  const minLen = Math.min(actualManifest.length, baseline.entries.length);
  for (let i = 0; i < minLen; i++) {
    const expectedSlug = baseline.entries[i].docSlug;
    const actualSlug = actualManifest[i].docSlug;
    if (expectedSlug !== actualSlug) {
      errors.push(
        `Curated official doc order drift at index ${i}: expected "${expectedSlug}", actual "${actualSlug}"`
      );
    }
  }

  for (const actual of actualManifest) {
    const expected = baselineBySlug.get(actual.docSlug);
    if (!expected) continue;
    const actualSha = computeOfficialDocEntrySha256(actual);
    if (actualSha !== expected.sha256) {
      errors.push(
        `Drifted curated official doc entry "${actual.docSlug}": expected sha256=${expected.sha256}, actual sha256=${actualSha}`
      );
    }
  }

  const actualCombinedSha = computeOfficialDocsCombinedSha256(actualDigests);
  if (actualCombinedSha !== baseline.combinedSha256) {
    errors.push(
      `Combined official docs manifest digest mismatch: expected ${baseline.combinedSha256}, actual ${actualCombinedSha}`
    );
  }

  if (errors.length > 0) {
    throw new Error(
      `Architect Foundations official docs baseline drift detected (${errors.length} issue(s)):\n- ${errors.join('\n- ')}`
    );
  }
}

export function verifyExamGuideBaselineManifestIntegrity(
  baseline: ExamGuideBaselineManifest
): void {
  const errors: string[] = [];

  if (baseline.schemaVersion !== 1) {
    errors.push(`Expected schemaVersion 1, got ${String(baseline.schemaVersion)}`);
  }
  if (baseline.examCode !== 'ccar-f') {
    errors.push(`Expected examCode "ccar-f", got "${String(baseline.examCode)}"`);
  }
  if (baseline.examGuideDocSlug !== 'exam-guide/ccar-f-v1.2') {
    errors.push(
      `Expected examGuideDocSlug "exam-guide/ccar-f-v1.2", got "${String(baseline.examGuideDocSlug)}"`
    );
  }
  if (baseline.examGuideVersion !== '1.2') {
    errors.push(`Expected examGuideVersion "1.2", got "${String(baseline.examGuideVersion)}"`);
  }
  if (baseline.sectionCount !== EXPECTED_EXAM_GUIDE_SECTION_COUNT) {
    errors.push(
      `Expected sectionCount ${EXPECTED_EXAM_GUIDE_SECTION_COUNT}, got ${String(baseline.sectionCount)}`
    );
  }
  if (baseline.sections.length !== EXPECTED_EXAM_GUIDE_SECTION_COUNT) {
    errors.push(
      `Expected ${EXPECTED_EXAM_GUIDE_SECTION_COUNT} baseline sections, got ${baseline.sections.length}`
    );
  }
  if (baseline.taskStatementSectionCount !== EXPECTED_EXAM_GUIDE_TASK_STATEMENT_COUNT) {
    errors.push(
      `Expected taskStatementSectionCount ${EXPECTED_EXAM_GUIDE_TASK_STATEMENT_COUNT}, got ${String(baseline.taskStatementSectionCount)}`
    );
  }
  if (baseline.surroundingSectionCount !== EXPECTED_EXAM_GUIDE_SURROUNDING_SECTION_COUNT) {
    errors.push(
      `Expected surroundingSectionCount ${EXPECTED_EXAM_GUIDE_SURROUNDING_SECTION_COUNT}, got ${String(baseline.surroundingSectionCount)}`
    );
  }

  if (
    baseline.excludedSampleSectionPages.startPage !== EXCLUDED_SAMPLE_PAGE_MIN ||
    baseline.excludedSampleSectionPages.endPage !== EXCLUDED_SAMPLE_PAGE_MAX
  ) {
    errors.push(
      `Expected excludedSampleSectionPages ${EXCLUDED_SAMPLE_PAGE_MIN}..${EXCLUDED_SAMPLE_PAGE_MAX}, got ${baseline.excludedSampleSectionPages.startPage}..${baseline.excludedSampleSectionPages.endPage}`
    );
  }

  const seenKeys = new Set<string>();
  const seenTaskStatements = new Set<string>();
  let surroundingCount = 0;

  for (const sec of baseline.sections) {
    if (seenKeys.has(sec.section_key)) {
      errors.push(`Duplicate section_key "${sec.section_key}" in Exam Guide baseline manifest`);
    }
    seenKeys.add(sec.section_key);

    if (!sec.section_key.startsWith(`${baseline.examGuideDocSlug}#page-${sec.page}-`)) {
      errors.push(
        `Section key "${sec.section_key}" does not match page ${sec.page} prefix`
      );
    }

    if (sec.scope_status !== 'core' && sec.scope_status !== 'out_of_scope_rule') {
      errors.push(
        `Unexpected scope_status "${String(sec.scope_status)}" on "${sec.section_key}"`
      );
    }

    const tsMatch = sec.heading.match(/^Task Statement (\d\.\d):/);
    if (tsMatch) {
      seenTaskStatements.add(tsMatch[1]);
    } else {
      surroundingCount++;
    }

    if (!SHA256_HEX_RE.test(sec.sha256)) {
      errors.push(`Invalid SHA-256 hex digest for "${sec.section_key}": "${sec.sha256}"`);
    } else {
      const recomputed = computeExamGuideSectionSha256(sec);
      if (sec.sha256 !== recomputed) {
        errors.push(
          `Section digest integrity mismatch for "${sec.section_key}": recorded ${sec.sha256}, computed ${recomputed}`
        );
      }
    }
  }

  for (const ts of CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS) {
    if (!seenTaskStatements.has(ts)) {
      errors.push(`Exam Guide baseline missing Task Statement ${ts}`);
    }
  }
  if (seenTaskStatements.size !== EXPECTED_EXAM_GUIDE_TASK_STATEMENT_COUNT) {
    errors.push(
      `Expected ${EXPECTED_EXAM_GUIDE_TASK_STATEMENT_COUNT} Task Statement sections, found ${seenTaskStatements.size}`
    );
  }
  if (surroundingCount !== EXPECTED_EXAM_GUIDE_SURROUNDING_SECTION_COUNT) {
    errors.push(
      `Expected ${EXPECTED_EXAM_GUIDE_SURROUNDING_SECTION_COUNT} surrounding sections, found ${surroundingCount}`
    );
  }

  if (!SHA256_HEX_RE.test(baseline.combinedSha256)) {
    errors.push(`Invalid combinedSha256 hex digest: "${baseline.combinedSha256}"`);
  } else {
    const recomputedCombined = computeExamGuideCombinedSha256(baseline.sections);
    if (baseline.combinedSha256 !== recomputedCombined) {
      errors.push(
        `Exam Guide baseline combinedSha256 integrity mismatch: recorded ${baseline.combinedSha256}, computed ${recomputedCombined}`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Exam Guide v1.2 baseline manifest integrity check failed:\n- ${errors.join('\n- ')}`
    );
  }
}

export function verifyExamGuideChunksAgainstBaseline(
  chunks: ReadonlyArray<ChunkDocument>,
  baseline: ExamGuideBaselineManifest,
  examGuideEntry: CuratedDocEntry,
  options?: { excludedSentinels?: ReadonlyArray<string> }
): void {
  const errors: string[] = [];
  const headingPrefix = `${examGuideEntry.docTitle} > `;
  const excludedStart = baseline.excludedSampleSectionPages.startPage;
  const excludedEnd = baseline.excludedSampleSectionPages.endPage;
  const excludedSentinels = options?.excludedSentinels ?? [];

  const actualSections: ExamGuideSectionDescriptor[] = [];
  const seenKeys = new Map<string, ExamGuideSectionDescriptor>();

  for (const chunk of chunks) {
    // 1. Zero sample-question / answer-key chunks from sections 9 & 10 (pages 28..38)
    if (
      chunk.pdf_page !== undefined &&
      chunk.pdf_page >= excludedStart &&
      chunk.pdf_page <= excludedEnd
    ) {
      errors.push(
        `Leaked chunk from excluded sample-question page range (${excludedStart}..${excludedEnd}): section_key="${chunk.section_key}", pdf_page=${chunk.pdf_page}`
      );
    }
    if (
      /(?:^|\b)(?:9\.\s*sample\s+questions|10\.\s*sample\s+question\s+answer\s+key)|sample-questions?|answer-key/i.test(
        `${chunk.section_key}\n${chunk.heading_path}`
      )
    ) {
      errors.push(
        `Leaked section 9/10 sample question or answer key chunk: section_key="${chunk.section_key}", heading_path="${chunk.heading_path}"`
      );
    }
    for (const sentinel of excludedSentinels) {
      if (chunk.chunk_text.includes(sentinel)) {
        errors.push(
          `Leaked excluded sample-section content sentinel "${sentinel}" inside chunk "${chunk.section_key}"`
        );
      }
    }

    if (chunk.doc_slug !== baseline.examGuideDocSlug) {
      errors.push(
        `Unexpected doc_slug "${chunk.doc_slug}" on section_key "${chunk.section_key}"`
      );
    }
    if (chunk.pdf_page === undefined) {
      errors.push(`Missing pdf_page on emitted chunk for section_key "${chunk.section_key}"`);
      continue;
    }

    const expectedCitationUrl = `${examGuideEntry.canonicalUrl}#page=${chunk.pdf_page}`;
    if (chunk.citation_url !== expectedCitationUrl) {
      errors.push(
        `Drifted citation_url for "${chunk.section_key}": expected "${expectedCitationUrl}", actual "${chunk.citation_url}"`
      );
    }

    const heading = chunk.heading_path.startsWith(headingPrefix)
      ? chunk.heading_path.slice(headingPrefix.length)
      : chunk.heading_path;

    if (chunk.scope_status !== 'core' && chunk.scope_status !== 'out_of_scope_rule') {
      errors.push(
        `Unexpected scope_status "${chunk.scope_status}" on "${chunk.section_key}"`
      );
      continue;
    }

    const descriptor: ExamGuideSectionDescriptor = {
      page: chunk.pdf_page,
      scope_status: chunk.scope_status,
      section_key: chunk.section_key,
      heading,
    };

    const prev = actualSections[actualSections.length - 1];
    if (prev && prev.section_key === descriptor.section_key) {
      if (
        prev.page !== descriptor.page ||
        prev.scope_status !== descriptor.scope_status ||
        prev.heading !== descriptor.heading
      ) {
        errors.push(
          `Inconsistent multi-chunk metadata within section_key "${descriptor.section_key}"`
        );
      }
      continue;
    }

    if (seenKeys.has(descriptor.section_key)) {
      errors.push(`Duplicate non-contiguous Exam Guide section_key "${descriptor.section_key}"`);
      continue;
    }
    seenKeys.set(descriptor.section_key, descriptor);
    actualSections.push(descriptor);
  }

  const baselineByKey = new Map<string, ExamGuideBaselineSection>();
  for (const sec of baseline.sections) {
    baselineByKey.set(sec.section_key, sec);
  }

  for (const expected of baseline.sections) {
    if (!seenKeys.has(expected.section_key)) {
      errors.push(`Missing Exam Guide v1.2 section_key "${expected.section_key}"`);
    }
  }

  for (const actual of actualSections) {
    if (!baselineByKey.has(actual.section_key)) {
      errors.push(`Unexpected Exam Guide v1.2 section_key "${actual.section_key}"`);
    }
  }

  const minLen = Math.min(actualSections.length, baseline.sections.length);
  for (let i = 0; i < minLen; i++) {
    const expectedKey = baseline.sections[i].section_key;
    const actualKey = actualSections[i].section_key;
    if (expectedKey !== actualKey) {
      errors.push(
        `Exam Guide v1.2 section_key order drift at index ${i}: expected "${expectedKey}", actual "${actualKey}"`
      );
    }
  }

  for (const actual of actualSections) {
    const expected = baselineByKey.get(actual.section_key);
    if (!expected) continue;

    if (actual.scope_status !== expected.scope_status) {
      errors.push(
        `Drifted scope_status for "${actual.section_key}": expected "${expected.scope_status}", actual "${actual.scope_status}"`
      );
    }
    if (actual.page !== expected.page) {
      errors.push(
        `Drifted pdf_page for "${actual.section_key}": expected ${expected.page}, actual ${actual.page}`
      );
    }
    if (actual.heading !== expected.heading) {
      errors.push(
        `Drifted heading for "${actual.section_key}": expected "${expected.heading}", actual "${actual.heading}"`
      );
    }

    const actualSha = computeExamGuideSectionSha256(actual);
    if (actualSha !== expected.sha256) {
      errors.push(
        `Drifted section digest for "${actual.section_key}": expected sha256=${expected.sha256}, actual sha256=${actualSha}`
      );
    }
  }

  const actualCombinedSha = computeExamGuideCombinedSha256(actualSections);
  if (actualCombinedSha !== baseline.combinedSha256) {
    errors.push(
      `Combined Exam Guide v1.2 manifest digest mismatch: expected ${baseline.combinedSha256}, actual ${actualCombinedSha}`
    );
  }

  if (errors.length > 0) {
    throw new Error(
      `Architect Foundations Exam Guide v1.2 baseline drift detected (${errors.length} issue(s)):\n- ${errors.join('\n- ')}`
    );
  }
}
