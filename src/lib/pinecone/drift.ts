import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  PRODUCTION_EXAM_CODES,
  UnknownExamCodeError,
  getExamRegistryEntry,
  normalizeExamCode,
  type ExamCode,
  type ProductionExamCode,
} from '@/lib/content/exam-registry';
import { listActiveReleasesForDrift } from '@/lib/content/exam-visibility';
import type { DbQueryable } from '@/lib/content/projections';
import { GuideDifferencesDocumentSchema } from '@/lib/content/schemas';

export const DEFAULT_GUIDE_DIFFERENCES_PATH = path.resolve(
  process.cwd(),
  'content/guide-differences.yaml'
);

export const DEFAULT_DRIFT_BASELINES_PATH = path.resolve(
  process.cwd(),
  'src/lib/pinecone/drift-baselines.json'
);

export const OFFICIAL_CERTIFICATIONS_PAGE_URL =
  'https://anthropic-partners.skilljar.com/page/partner-certifications';

export const STALE_EXAM_GUIDE_HOST_FRAGMENT = 'everpath-course-content.s3';

export const DEFAULT_CERTIFICATION_PAGE_TIMEOUT_MS = 25_000;

export const TRACKED_CERTIFICATION_GUIDES: ReadonlyArray<{
  readonly exam: ProductionExamCode;
  readonly normalizedRowName: string;
  readonly shortName: string;
}> = [
  {
    exam: 'ccar-f',
    normalizedRowName: 'architect - foundations',
    shortName: 'Architect – Foundations',
  },
  {
    exam: 'ccdv-f',
    normalizedRowName: 'developer - foundations',
    shortName: 'Developer – Foundations',
  },
  {
    exam: 'ccar-p',
    normalizedRowName: 'architect - professional',
    shortName: 'Architect – Professional',
  },
  {
    exam: 'ccdv-p',
    normalizedRowName: 'developer - professional',
    shortName: 'Developer – Professional',
  },
] as const;

const CANONICAL_EXAM_ORDER: ReadonlyArray<ExamCode> = [
  ...PRODUCTION_EXAM_CODES,
  'demo-f',
];

const ExamCodeSchema = z.string().min(1).transform((raw, ctx) => {
  try {
    return normalizeExamCode(raw);
  } catch (err) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: err instanceof Error ? err.message : `Unknown exam code "${raw}"`,
    });
    return z.NEVER;
  }
});

const LlmsTxtBaselineSchema = z.object({
  portal: z.string().min(1),
  url: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  trackedUrls: z.array(z.string().url()).default([]),
});

const OfficialUrlBaselineSchema = z.object({
  docSlug: z.string().min(1),
  sourceUrl: z.string().url(),
  canonicalUrl: z.string().url(),
  sourcePortal: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  exams: z.array(ExamCodeSchema).min(1).optional(),
});

const ExamGuidePdfBaselineSchema = z.object({
  docSlug: z.string().min(1),
  url: z.string().url(),
  etag: z.string().nullable(),
  lastModified: z.string().nullable(),
  contentLength: z.number().int().nonnegative().nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
});

const ExamGuidePdfBaselineEntrySchema = ExamGuidePdfBaselineSchema.extend({
  exam: ExamCodeSchema,
});

export type OfficialUrlBaseline = z.infer<typeof OfficialUrlBaselineSchema>;
export type ExamGuidePdfBaseline = z.infer<typeof ExamGuidePdfBaselineSchema>;
export type ExamGuidePdfBaselineEntry = z.infer<typeof ExamGuidePdfBaselineEntrySchema>;

export const DriftBaselineConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    baselineVersion: z.string().min(1),
    capturedAt: z.string().min(1),
    llmsTxtManifests: z.array(LlmsTxtBaselineSchema).min(1),
    officialUrls: z.array(OfficialUrlBaselineSchema).min(1),
    examGuidePdf: ExamGuidePdfBaselineSchema,
    examGuidePdfs: z.array(ExamGuidePdfBaselineEntrySchema).min(1).optional(),
  })
  .superRefine((cfg, ctx) => {
    if (!cfg.examGuidePdfs) return;
    const seen = new Set<string>();
    for (let i = 0; i < cfg.examGuidePdfs.length; i++) {
      const entry = cfg.examGuidePdfs[i];
      if (seen.has(entry.exam)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['examGuidePdfs', i, 'exam'],
          message: `Duplicate examGuidePdfs entry for exam "${entry.exam}"`,
        });
      }
      seen.add(entry.exam);

      if (entry.exam === 'ccar-f') {
        const legacy = cfg.examGuidePdf;
        if (
          entry.docSlug !== legacy.docSlug ||
          entry.url !== legacy.url ||
          entry.etag !== legacy.etag ||
          entry.lastModified !== legacy.lastModified ||
          entry.contentLength !== legacy.contentLength ||
          (entry.sha256 ?? null) !== (legacy.sha256 ?? null)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['examGuidePdfs', i],
            message:
              'examGuidePdfs entry for "ccar-f" must exactly match the legacy examGuidePdf baseline entry',
          });
        }
      }
    }
  });

export type DriftBaselineConfig = z.infer<typeof DriftBaselineConfigSchema>;

export interface CertificationPageFetchResult {
  status: number;
  html: string;
  url?: string;
  error?: string | null;
}

export interface DriftHttpFetcher {
  fetchText(url: string): Promise<{ status: number; body: string }>;
  checkPdf(url: string): Promise<{
    status: number;
    etag: string | null;
    lastModified: string | null;
    contentLength: number | null;
    sha256?: string | null;
  }>;
  fetchCertificationPage?(url: string): Promise<CertificationPageFetchResult>;
}

export interface DriftIssuePayload {
  title: string;
  body: string;
  labels: string[];
}

export type DriftIssueCreator = (
  payload: DriftIssuePayload
) => Promise<{ url: string; number?: number }>;

export interface ExamDocSlugRef {
  exam: ExamCode;
  docSlug: string;
}

export interface ParsedCertificationGuideLink {
  exam: ProductionExamCode;
  rowName: string;
  url: string;
  isStale: boolean;
}

export interface CertificationPageParseResult {
  tableFound: boolean;
  examGuideColumnIndex: number | null;
  guides: Partial<Record<ProductionExamCode, ParsedCertificationGuideLink>>;
  missingExams: ProductionExamCode[];
  staleExams: ProductionExamCode[];
  ignoredRows: string[];
  error: string | null;
}

export interface LlmsTxtDriftItem {
  portal: string;
  url: string;
  driftKind: 'llms_txt_changed' | 'http_error';
  httpStatus: number;
  expectedSha256: string;
  actualSha256: string | null;
  removedTrackedUrls: string[];
  addedUrls: string[];
  impactedDocSlugs: string[];
  exams?: ExamCode[];
  impactedRefs?: ExamDocSlugRef[];
}

export interface OfficialUrlDriftItem {
  docSlug: string;
  sourceUrl: string;
  canonicalUrl: string;
  sourcePortal: string;
  driftKind: 'content_sha256_changed' | 'http_error';
  httpStatus: number;
  expectedSha256: string;
  actualSha256: string | null;
  exams?: ExamCode[];
}

export type ExamGuidePdfChangedField =
  | 'url'
  | 'etag'
  | 'lastModified'
  | 'contentLength'
  | 'sha256'
  | 'httpStatus'
  | 'certificationPage';

export interface ExamGuidePdfDriftItem {
  exam?: ExamCode;
  docSlug: string;
  url: string;
  baselineUrl?: string;
  liveUrl?: string | null;
  driftKind:
    | 'exam_guide_pdf_changed'
    | 'missing_row'
    | 'stale_link'
    | 'page_error'
    | 'http_error';
  httpStatus: number;
  changedFields: ExamGuidePdfChangedField[];
  errorDetail?: string | null;
  baseline: {
    etag: string | null;
    lastModified: string | null;
    contentLength: number | null;
    sha256: string | null;
  };
  current: {
    etag: string | null;
    lastModified: string | null;
    contentLength: number | null;
    sha256: string | null;
  };
}

export interface ImpactedLessonRef {
  examCode?: ExamCode;
  contentReleaseId?: string;
  lessonId: string;
  topicId: string;
  title: string;
  slug: string;
  matchedRefs: string[];
  viaAssets: Array<{
    assetId: string;
    title: string;
    widgetKind: string;
    matchedRefs: string[];
  }>;
}

export interface ImpactedTopicTestRef {
  examCode?: ExamCode;
  contentReleaseId?: string;
  formId: string;
  stableFormId: string;
  topicId: string;
  title: string;
  slug: string;
  impactedItems: Array<{
    itemId: string;
    slotId: string | null;
    primaryTaskStatementId: string;
    matchedRefs: string[];
  }>;
}

export interface ImpactedMockExamRef {
  examCode?: ExamCode;
  contentReleaseId?: string;
  formId: string;
  stableFormId: string;
  title: string;
  slug: string;
  impactedScenarios: Array<{
    scenarioId: string;
    title: string;
    matchedRefs: string[];
  }>;
  impactedItems: Array<{
    itemId: string;
    scenarioId: string | null;
    primaryTaskStatementId: string;
    matchedRefs: string[];
  }>;
}

export interface ImpactedGuideDifferenceRef {
  examCode?: ExamCode;
  contentReleaseId?: string;
  diffId: string;
  situation: string;
  examObjective: string;
  docSlug: string;
  docUrl: string;
  lessonId: string;
  beatId: string;
  stepNumber: number;
}

export interface DriftReleaseSummary {
  examCode: ExamCode;
  contentReleaseId: string;
  pineconeNamespace: string | null;
  visibility?: 'live' | 'hidden';
}

export interface DriftMonitorReport {
  checkedAt: string;
  baselineVersion: string;
  examFilter?: ExamCode | null;
  activeRelease: {
    contentReleaseId: string;
    pineconeNamespace: string | null;
    examCode?: ExamCode;
  } | null;
  activeReleases?: DriftReleaseSummary[];
  affectedExams?: ExamCode[];
  hasDrift: boolean;
  driftedDocSlugs: string[];
  llmsTxtDrifts: LlmsTxtDriftItem[];
  urlDrifts: OfficialUrlDriftItem[];
  examGuidePdfDrift: ExamGuidePdfDriftItem | null;
  examGuidePdfDrifts?: ExamGuidePdfDriftItem[];
  certificationPageError?: string | null;
  impacted: {
    lessons: ImpactedLessonRef[];
    topicTests: ImpactedTopicTestRef[];
    mockExams: ImpactedMockExamRef[];
    guideDifferences: ImpactedGuideDifferenceRef[];
  };
  issuePayload: DriftIssuePayload | null;
  createdIssue: { url: string; number?: number } | null;
}

function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function tryNormalizeExamCode(raw: string): ExamCode | null {
  try {
    return normalizeExamCode(raw);
  } catch (err) {
    if (err instanceof UnknownExamCodeError) {
      return null;
    }
    throw err;
  }
}

function sortExamCodes(exams: Iterable<ExamCode>): ExamCode[] {
  const unique = new Set<ExamCode>();
  for (const exam of exams) unique.add(exam);
  return Array.from(unique).sort((a, b) => {
    const ia = CANONICAL_EXAM_ORDER.indexOf(a);
    const ib = CANONICAL_EXAM_ORDER.indexOf(b);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
}

function formatExamShortName(exam: ExamCode): string {
  try {
    return getExamRegistryEntry(exam).shortName;
  } catch {
    return exam;
  }
}

function formatExamTag(exam: ExamCode): string {
  return `\`${exam}\` (${formatExamShortName(exam)})`;
}

/**
 * Resolves the Exam tags on an `officialUrls` entry, defaulting legacy untagged entries to `['ccar-f']`.
 */
export function resolveOfficialUrlExams(entry: { exams?: readonly string[] }): ExamCode[] {
  if (!entry.exams || entry.exams.length === 0) {
    return ['ccar-f'];
  }
  return sortExamCodes(entry.exams.map((code) => normalizeExamCode(code)));
}

/**
 * Resolves the configured exam-guide baselines. Legacy baseline files containing only
 * `examGuidePdf` automatically synthesize the single `ccar-f` entry without error.
 */
export function resolveExamGuideBaselines(
  config: DriftBaselineConfig
): ExamGuidePdfBaselineEntry[] {
  if (config.examGuidePdfs && config.examGuidePdfs.length > 0) {
    return config.examGuidePdfs.map((entry) => ({
      ...entry,
      exam: normalizeExamCode(entry.exam),
    }));
  }
  return [
    {
      exam: 'ccar-f',
      ...config.examGuidePdf,
    },
  ];
}

/**
 * Builds an official-URL -> `(exam, docSlug)` map that preserves EVERY Exam's docSlug
 * when two Exams share the same official URL under different document entries.
 */
export function buildUrlToExamDocSlugsMap(
  officialUrls: ReadonlyArray<OfficialUrlBaseline>
): Map<string, ExamDocSlugRef[]> {
  const map = new Map<string, ExamDocSlugRef[]>();

  const addRef = (url: string, exam: ExamCode, docSlug: string) => {
    let list = map.get(url);
    if (!list) {
      list = [];
      map.set(url, list);
    }
    if (!list.some((item) => item.exam === exam && item.docSlug === docSlug)) {
      list.push({ exam, docSlug });
    }
  };

  for (const entry of officialUrls) {
    const exams = resolveOfficialUrlExams(entry);
    for (const exam of exams) {
      addRef(entry.sourceUrl, exam, entry.docSlug);
      addRef(entry.canonicalUrl, exam, entry.docSlug);
    }
  }

  return map;
}

/**
 * Extracts all https:// URLs mentioned in an official llms.txt manifest.
 */
export function extractUrlsFromLlmsTxt(body: string): Set<string> {
  const urls = new Set<string>();
  const regex = /https:\/\/[^\s)\]>,"']+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const cleaned = match[0].replace(/[.,;]+$/, '');
    urls.add(cleaned);
  }
  return urls;
}

// ============================================================================
// Certification Page HTML Parsing & Headless Chromium Hydration (#222)
// ============================================================================

const NON_ENGLISH_SCRIPT_RE =
  /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/;
const NON_ENGLISH_LANGUAGE_TOKEN_RE =
  /\b(?:japanese|ja|français|french|deutsch|german|español|spanish|português|portuguese|korean|chinese)\b/i;

export function normalizeCertificationRowText(raw: string): string {
  return raw
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212-]+/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function isStaleExamGuideUrl(rawUrl: string): boolean {
  return rawUrl.toLowerCase().includes(STALE_EXAM_GUIDE_HOST_FRAGMENT);
}

function isNonEnglishLangAttribute(langValue: string | undefined): boolean {
  if (!langValue) return false;
  const trimmed = langValue.trim().toLowerCase();
  if (!trimmed) return false;
  return trimmed !== 'en' && !trimmed.startsWith('en-');
}

export function matchTrackedCertificationExam(
  rawRowTitle: string,
  langAttribute?: string
): ProductionExamCode | null {
  if (isNonEnglishLangAttribute(langAttribute)) return null;
  if (NON_ENGLISH_SCRIPT_RE.test(rawRowTitle)) return null;
  if (NON_ENGLISH_LANGUAGE_TOKEN_RE.test(rawRowTitle)) return null;

  const normalized = normalizeCertificationRowText(rawRowTitle);
  if (!normalized || normalized.includes('associate')) return null;

  for (const target of TRACKED_CERTIFICATION_GUIDES) {
    if (
      normalized === target.normalizedRowName ||
      normalized === `claude certified ${target.normalizedRowName}` ||
      normalized.endsWith(` ${target.normalizedRowName}`) ||
      normalized.startsWith(`${target.normalizedRowName} (`) ||
      normalized.startsWith(`claude certified ${target.normalizedRowName} (`)
    ) {
      return target.exam;
    }
  }
  return null;
}

interface MiniHtmlNode {
  kind: 'element' | 'text';
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: MiniHtmlNode[];
}

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;/gi, '\u2013')
    .replace(/&mdash;/gi, '\u2014')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    });
}

function parseHtmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe =
    /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

function parseHtmlTree(html: string): MiniHtmlNode {
  const root: MiniHtmlNode = {
    kind: 'element',
    tag: '#root',
    attrs: {},
    text: '',
    children: [],
  };
  const stack: MiniHtmlNode[] = [root];
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      const trailing = html.slice(i);
      if (trailing) {
        stack[stack.length - 1].children.push({
          kind: 'text',
          tag: '#text',
          attrs: {},
          text: decodeHtmlEntities(trailing),
          children: [],
        });
      }
      break;
    }

    if (lt > i) {
      stack[stack.length - 1].children.push({
        kind: 'text',
        tag: '#text',
        attrs: {},
        text: decodeHtmlEntities(html.slice(i, lt)),
        children: [],
      });
    }

    // Comment <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Doctype / declaration <! ... >
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag </tag>
    if (html[lt + 1] === '/') {
      const end = html.indexOf('>', lt + 2);
      if (end === -1) break;
      const closeTag = html.slice(lt + 2, end).trim().toLowerCase();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].tag === closeTag) {
          stack.length = s;
          break;
        }
      }
      i = end + 1;
      continue;
    }

    // Opening tag <tag ...>
    let pos = lt + 1;
    let quote: '"' | "'" | null = null;
    while (pos < len) {
      const ch = html[pos];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      pos++;
    }
    if (pos >= len) break;

    const rawTagInner = html.slice(lt + 1, pos).trim();
    const selfClosing = rawTagInner.endsWith('/');
    const cleanedInner = selfClosing ? rawTagInner.slice(0, -1).trim() : rawTagInner;
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(cleanedInner);
    if (!tagMatch) {
      i = pos + 1;
      continue;
    }

    const tag = tagMatch[1].toLowerCase();
    const attrsRaw = cleanedInner.slice(tagMatch[0].length);
    const attrs = parseHtmlAttributes(attrsRaw);
    const node: MiniHtmlNode = {
      kind: 'element',
      tag,
      attrs,
      text: '',
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    i = pos + 1;

    // Skip raw text inside <script> and <style>
    if ((tag === 'script' || tag === 'style') && !selfClosing) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'gi');
      closeRe.lastIndex = i;
      const closeMatch = closeRe.exec(html);
      i = closeMatch ? closeRe.lastIndex : len;
      continue;
    }

    if (!selfClosing && !VOID_HTML_TAGS.has(tag)) {
      stack.push(node);
    }
  }

  return root;
}

function getElementChildren(node: MiniHtmlNode): MiniHtmlNode[] {
  return node.children.filter((c) => c.kind === 'element');
}

function hasHtmlClass(node: MiniHtmlNode, className: string): boolean {
  const cls = node.attrs.class;
  if (!cls) return false;
  return cls.split(/\s+/).includes(className);
}

function getNodeText(node: MiniHtmlNode): string {
  if (node.kind === 'text') return node.text;
  return node.children.map(getNodeText).join('');
}

function findFirstNode(
  node: MiniHtmlNode,
  predicate: (n: MiniHtmlNode) => boolean
): MiniHtmlNode | null {
  if (node.kind === 'element' && predicate(node)) return node;
  for (const child of node.children) {
    if (child.kind === 'element') {
      const found = findFirstNode(child, predicate);
      if (found) return found;
    }
  }
  return null;
}

function findAllNodes(
  node: MiniHtmlNode,
  predicate: (n: MiniHtmlNode) => boolean,
  out: MiniHtmlNode[] = []
): MiniHtmlNode[] {
  if (node.kind === 'element' && predicate(node)) out.push(node);
  for (const child of node.children) {
    if (child.kind === 'element') {
      findAllNodes(child, predicate, out);
    }
  }
  return out;
}

/**
 * anthropic.com articles are Next.js pages whose script data is split at different points on each
 * request, so their raw HTML differs even when nothing changed. Hash the article's visible text.
 */
function hashOfficialPage(sourcePortal: string, body: string): string {
  if (sourcePortal === 'anthropic_research') {
    const article = findFirstNode(parseHtmlTree(body), (n) => n.tag === 'article');
    if (article) return sha256Hex(getNodeText(article).replace(/\s+/g, ' ').trim());
  }
  return sha256Hex(body);
}

function resolveAnchorHref(node: MiniHtmlNode, baseUrl: string): string | null {
  const anchor =
    node.tag === 'a' && node.attrs.href
      ? node
      : findFirstNode(node, (n) => n.tag === 'a' && Boolean(n.attrs.href));
  const rawHref = anchor?.attrs.href?.trim();
  if (!rawHref) return null;
  try {
    return new URL(rawHref, baseUrl).toString();
  } catch {
    return rawHref;
  }
}

function extractFallbackExamGuideHref(row: MiniHtmlNode, baseUrl: string): string | null {
  const anchors = findAllNodes(row, (n) => n.tag === 'a' && Boolean(n.attrs.href));
  for (const a of anchors) {
    const label = getNodeText(a).replace(/\s+/g, ' ').trim().toLowerCase();
    if (label === 'exam guide' || a.attrs['data-track'] === 'exam_guide_home') {
      return resolveAnchorHref(a, baseUrl);
    }
  }
  return null;
}

/**
 * Parses Anthropic's rendered `#sj-cert-table` certification table (supporting both
 * Skilljar's `.sj-table-header` / `.sj-table-row` div-grid DOM and standard `<table>`
 * markup) and extracts the four tracked English Exam Guide PDF links while ignoring
 * untracked rows (such as Associate – Foundations and non-English/Japanese rows)
 * and flagging stale `everpath-course-content.s3` links.
 */
export function parseExamGuideLinksFromCertificationHtml(
  html: string,
  baseUrl: string = OFFICIAL_CERTIFICATIONS_PAGE_URL
): CertificationPageParseResult {
  const root = parseHtmlTree(html);
  const tableNode = findFirstNode(root, (n) => n.attrs.id === 'sj-cert-table');
  if (!tableNode) {
    return {
      tableFound: false,
      examGuideColumnIndex: null,
      guides: {},
      missingExams: [...PRODUCTION_EXAM_CODES],
      staleExams: [],
      ignoredRows: [],
      error: 'Certification table #sj-cert-table was not found in rendered HTML.',
    };
  }

  let examGuideColumnIndex: number | null = null;
  const guides: Partial<Record<ProductionExamCode, ParsedCertificationGuideLink>> = {};
  const ignoredRows: string[] = [];

  const sjHeader = findFirstNode(tableNode, (n) => hasHtmlClass(n, 'sj-table-header'));
  const sjRows = findAllNodes(tableNode, (n) => hasHtmlClass(n, 'sj-table-row'));

  if (sjHeader || sjRows.length > 0) {
    if (sjHeader) {
      const headerCols = getElementChildren(sjHeader);
      for (let idx = 0; idx < headerCols.length; idx++) {
        const text = getNodeText(headerCols[idx]).replace(/\s+/g, ' ').trim().toLowerCase();
        if (text === 'exam guide') {
          examGuideColumnIndex = idx;
          break;
        }
      }
    }

    for (const row of sjRows) {
      const rowLang = row.attrs.lang ?? row.attrs['data-lang'];
      const nameNode =
        findFirstNode(row, (n) => hasHtmlClass(n, 'sj-cert-name')) ??
        getElementChildren(row)[0];
      const rawName = (nameNode ? getNodeText(nameNode) : getNodeText(row))
        .replace(/\s+/g, ' ')
        .trim();

      const matchedExam = matchTrackedCertificationExam(rawName, rowLang);
      if (!matchedExam) {
        if (rawName) ignoredRows.push(rawName);
        continue;
      }

      const cells = getElementChildren(row);
      let resolvedUrl: string | null = null;
      if (examGuideColumnIndex !== null && cells[examGuideColumnIndex]) {
        resolvedUrl = resolveAnchorHref(cells[examGuideColumnIndex], baseUrl);
      }
      if (!resolvedUrl) {
        resolvedUrl = extractFallbackExamGuideHref(row, baseUrl);
      }
      if (!resolvedUrl) {
        continue;
      }

      if (!guides[matchedExam]) {
        guides[matchedExam] = {
          exam: matchedExam,
          rowName: rawName,
          url: resolvedUrl,
          isStale: isStaleExamGuideUrl(resolvedUrl),
        };
      }
    }
  } else {
    // Standard HTML <table> fallback (<tr> / <th> / <td>)
    const trNodes = findAllNodes(tableNode, (n) => n.tag === 'tr');
    for (const tr of trNodes) {
      const thCells = getElementChildren(tr).filter((c) => c.tag === 'th');
      if (thCells.length > 0 && examGuideColumnIndex === null) {
        for (let idx = 0; idx < thCells.length; idx++) {
          const text = getNodeText(thCells[idx]).replace(/\s+/g, ' ').trim().toLowerCase();
          if (text === 'exam guide') {
            examGuideColumnIndex = idx;
            break;
          }
        }
        continue;
      }

      const cells = getElementChildren(tr).filter((c) => c.tag === 'td' || c.tag === 'th');
      if (cells.length === 0) continue;

      const rowLang = tr.attrs.lang ?? tr.attrs['data-lang'];
      const nameNode =
        findFirstNode(tr, (n) => hasHtmlClass(n, 'sj-cert-name')) ?? cells[0];
      const rawName = getNodeText(nameNode).replace(/\s+/g, ' ').trim();
      const matchedExam = matchTrackedCertificationExam(rawName, rowLang);
      if (!matchedExam) {
        if (rawName) ignoredRows.push(rawName);
        continue;
      }

      let resolvedUrl: string | null = null;
      if (examGuideColumnIndex !== null && cells[examGuideColumnIndex]) {
        resolvedUrl = resolveAnchorHref(cells[examGuideColumnIndex], baseUrl);
      }
      if (!resolvedUrl) {
        resolvedUrl = extractFallbackExamGuideHref(tr, baseUrl);
      }
      if (!resolvedUrl) {
        continue;
      }

      if (!guides[matchedExam]) {
        guides[matchedExam] = {
          exam: matchedExam,
          rowName: rawName,
          url: resolvedUrl,
          isStale: isStaleExamGuideUrl(resolvedUrl),
        };
      }
    }
  }

  const missingExams = PRODUCTION_EXAM_CODES.filter((exam) => !guides[exam]);
  const staleExams = PRODUCTION_EXAM_CODES.filter((exam) => guides[exam]?.isStale);

  const errorParts: string[] = [];
  if (missingExams.length > 0) {
    errorParts.push(`missing tracked English row(s): ${missingExams.join(', ')}`);
  }
  if (staleExams.length > 0) {
    errorParts.push(
      `stale ${STALE_EXAM_GUIDE_HOST_FRAGMENT} link(s): ${staleExams.join(', ')}`
    );
  }

  return {
    tableFound: true,
    examGuideColumnIndex,
    guides,
    missingExams,
    staleExams,
    ignoredRows,
    error: errorParts.length > 0 ? `#sj-cert-table hydration incomplete: ${errorParts.join('; ')}` : null,
  };
}

/**
 * Loads Anthropic's partner certifications page in headless Chromium, waits until
 * `#sj-cert-table` hydrates with all four tracked English rows and non-stale
 * (`!everpath-course-content.s3`) `'Exam guide'` links, and returns the rendered HTML.
 * Always closes the browser cleanly in `finally`.
 */
export async function fetchCertificationPageWithPlaywright(
  url: string = OFFICIAL_CERTIFICATIONS_PAGE_URL,
  options?: { timeoutMs?: number }
): Promise<CertificationPageFetchResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_CERTIFICATION_PAGE_TIMEOUT_MS;
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      userAgent: 'Introspect-MultiExam-DriftMonitor/2.0',
    });
    // tsx wraps named functions in a helper that exists only in Node, so the page needs a stand-in.
    await context.addInitScript('globalThis.__name ??= (fn) => fn');
    const page = await context.newPage();

    let status = 0;
    try {
      const response = await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: timeoutMs,
      });
      status = response?.status() ?? 0;
    } catch (err) {
      return {
        status: 0,
        html: '',
        url,
        error: `Failed to load certification page ${url}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (status < 200 || status >= 300) {
      const html = await page.content().catch(() => '');
      return {
        status,
        html,
        url: page.url(),
        error: `Certification page returned HTTP ${status}`,
      };
    }

    try {
      await page.waitForFunction(
        ({
          trackedNames,
          staleHost,
        }: {
          trackedNames: string[];
          staleHost: string;
        }) => {
          const table = document.querySelector('#sj-cert-table');
          if (!table) return false;

          const nonEnglishRe =
            /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/;
          const nonEnglishTokenRe =
            /\b(?:japanese|ja|français|french|deutsch|german|español|spanish|português|portuguese|korean|chinese)\b/i;

          const normText = (raw: string) =>
            raw
              .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212-]+/g, ' - ')
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();

          const isNonEnglishLang = (el: Element) => {
            const lang = (
              el.getAttribute('lang') ||
              el.getAttribute('data-lang') ||
              ''
            )
              .trim()
              .toLowerCase();
            return Boolean(lang && lang !== 'en' && !lang.startsWith('en-'));
          };

          const matchTarget = (raw: string, el: Element): string | null => {
            if (isNonEnglishLang(el)) return null;
            if (nonEnglishRe.test(raw) || nonEnglishTokenRe.test(raw)) return null;
            const norm = normText(raw);
            if (!norm || norm.includes('associate')) return null;
            for (const target of trackedNames) {
              if (
                norm === target ||
                norm === `claude certified ${target}` ||
                norm.endsWith(` ${target}`) ||
                norm.startsWith(`${target} (`) ||
                norm.startsWith(`claude certified ${target} (`)
              ) {
                return target;
              }
            }
            return null;
          };

          const findGuideHref = (row: Element, colIdx: number): string | null => {
            const cells = Array.from(row.children);
            const cell = colIdx >= 0 ? cells[colIdx] : null;
            if (cell) {
              const a =
                cell.tagName === 'A'
                  ? (cell as HTMLAnchorElement)
                  : (cell.querySelector('a[href]') as HTMLAnchorElement | null);
              if (a?.getAttribute('href')) return a.href;
            }
            const anchors = Array.from(row.querySelectorAll('a[href]')) as HTMLAnchorElement[];
            for (const a of anchors) {
              const txt = (a.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
              if (txt === 'exam guide' || a.getAttribute('data-track') === 'exam_guide_home') {
                return a.href;
              }
            }
            return null;
          };

          const matched = new Map<string, string>();
          const sjHeader = table.querySelector('.sj-table-header');
          const sjRows = Array.from(table.querySelectorAll('.sj-table-row'));

          if (sjHeader || sjRows.length > 0) {
            let colIdx = -1;
            if (sjHeader) {
              const cols = Array.from(sjHeader.children);
              colIdx = cols.findIndex(
                (c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === 'exam guide'
              );
            }
            for (const row of sjRows) {
              const nameEl = row.querySelector('.sj-cert-name') ?? row.children[0];
              const rawName = (nameEl?.textContent ?? '').replace(/\s+/g, ' ').trim();
              const key = matchTarget(rawName, row);
              if (!key) continue;
              const href = findGuideHref(row, colIdx);
              if (href && !matched.has(key)) {
                matched.set(key, href);
              }
            }
          } else {
            const trs = Array.from(table.querySelectorAll('tr'));
            let colIdx = -1;
            for (const tr of trs) {
              const ths = Array.from(tr.children).filter((c) => c.tagName === 'TH');
              if (ths.length > 0 && colIdx === -1) {
                colIdx = ths.findIndex(
                  (c) =>
                    (c.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === 'exam guide'
                );
                continue;
              }
              const nameEl = tr.querySelector('.sj-cert-name') ?? tr.children[0];
              const rawName = (nameEl?.textContent ?? '').replace(/\s+/g, ' ').trim();
              const key = matchTarget(rawName, tr);
              if (!key) continue;
              const href = findGuideHref(tr, colIdx);
              if (href && !matched.has(key)) {
                matched.set(key, href);
              }
            }
          }

          if (matched.size < trackedNames.length) return false;
          for (const target of trackedNames) {
            const href = matched.get(target);
            if (!href || href.toLowerCase().includes(staleHost)) {
              return false;
            }
          }
          return true;
        },
        {
          trackedNames: TRACKED_CERTIFICATION_GUIDES.map((g) => g.normalizedRowName),
          staleHost: STALE_EXAM_GUIDE_HOST_FRAGMENT,
        },
        { timeout: timeoutMs }
      );
    } catch (err) {
      const html = await page.content().catch(() => '');
      const parsed = parseExamGuideLinksFromCertificationHtml(html, page.url());
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      return {
        status,
        html,
        url: page.url(),
        error: timedOut
          ? (parsed.error ??
            `Timed out after ${timeoutMs}ms waiting for #sj-cert-table hydration on ${url}`)
          : `Could not check #sj-cert-table on ${url}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const html = await page.content();
    return {
      status,
      html,
      url: page.url(),
      error: null,
    };
  } finally {
    await browser.close();
  }
}

export async function loadDriftBaselines(
  filePath: string = DEFAULT_DRIFT_BASELINES_PATH
): Promise<DriftBaselineConfig> {
  const raw = await fs.readFile(filePath, 'utf8');
  return DriftBaselineConfigSchema.parse(JSON.parse(raw));
}

export function createHttpDriftFetcher(
  fetchImpl: typeof fetch = fetch,
  options?: {
    hashPdfBody?: boolean;
    certificationPageTimeoutMs?: number;
    fetchCertificationPage?: (url: string) => Promise<CertificationPageFetchResult>;
  }
): DriftHttpFetcher {
  return {
    async fetchText(url) {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'Introspect-MultiExam-DriftMonitor/2.0' },
      });
      const body = res.ok ? await res.text() : '';
      return { status: res.status, body };
    },
    async checkPdf(url) {
      const headRes = await fetchImpl(url, {
        method: options?.hashPdfBody ? 'GET' : 'HEAD',
        headers: { 'User-Agent': 'Introspect-MultiExam-DriftMonitor/2.0' },
      });
      const etag = headRes.headers.get('etag');
      const lastModified = headRes.headers.get('last-modified');
      const rawLen = headRes.headers.get('content-length');
      const contentLength =
        rawLen !== null && /^\d+$/.test(rawLen.trim()) ? Number(rawLen.trim()) : null;

      let sha256: string | null = null;
      if (options?.hashPdfBody && headRes.ok) {
        const buf = Buffer.from(await headRes.arrayBuffer());
        sha256 = sha256Hex(buf);
      }

      return {
        status: headRes.status,
        etag,
        lastModified,
        contentLength,
        sha256,
      };
    },
    async fetchCertificationPage(url) {
      if (options?.fetchCertificationPage) {
        return options.fetchCertificationPage(url);
      }
      return fetchCertificationPageWithPlaywright(url, {
        timeoutMs: options?.certificationPageTimeoutMs,
      });
    },
  };
}

/**
 * Default GitHub issue creator invoking `gh issue create` via stdin body-file.
 */
export const createGithubIssueViaGhCli: DriftIssueCreator = async (payload) => {
  const args = [
    'issue',
    'create',
    '--title',
    payload.title,
    '--body-file',
    '-',
  ];
  for (const label of payload.labels) {
    args.push('--label', label);
  }

  return new Promise((resolve, reject) => {
    const child = execFile(
      'gh',
      args,
      { maxBuffer: 5 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`gh issue create failed: ${stderr || err.message}`));
          return;
        }
        const url = stdout.trim().split('\n').pop()?.trim() ?? '';
        const numMatch = url.match(/\/issues\/(\d+)$/);
        resolve({
          url,
          number: numMatch ? Number(numMatch[1]) : undefined,
        });
      }
    );
    child.stdin?.end(payload.body, 'utf8');
  });
};

function normalizeComparableDocsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const hashIdx = trimmed.indexOf('#');
  const withoutHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
  return withoutHash
    .replace(/\.md$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

async function loadGuideDifferencesForDrift(
  db: DbQueryable | undefined,
  contentReleaseId: string | null,
  guideDifferencesPath?: string,
  examCode?: ExamCode
): Promise<ImpactedGuideDifferenceRef[]> {
  if (!guideDifferencesPath && db && contentReleaseId) {
    try {
      const res = await db.query<{
        diff_id: string;
        situation: string;
        exam_objective: string;
        doc_slug: string;
        doc_url: string;
        lesson_id: string;
        beat_id: string;
        step_number: number;
      }>(
        `SELECT diff_id, situation, exam_objective, doc_slug, doc_url, lesson_id, beat_id, step_number
           FROM guide_differences
          WHERE content_release_id = $1
          ORDER BY display_order ASC, diff_id ASC`,
        [contentReleaseId]
      );
      if (res.rows.length > 0) {
        return res.rows.map((row) => ({
          ...(examCode ? { examCode } : {}),
          contentReleaseId,
          diffId: row.diff_id,
          situation: row.situation,
          examObjective: row.exam_objective,
          docSlug: row.doc_slug,
          docUrl: row.doc_url,
          lessonId: row.lesson_id,
          beatId: row.beat_id,
          stepNumber: Number(row.step_number),
        }));
      }
    } catch (err) {
      if ((err as { code?: string }).code !== '42P01') {
        throw err;
      }
    }
  }

  // Only fall back to Architect Foundations' local content/guide-differences.yaml when an explicit
  // path was passed or when inspecting ccar-f (never attach AF differences to another Exam).
  if (!guideDifferencesPath && examCode && examCode !== 'ccar-f') {
    return [];
  }

  const targetPath = guideDifferencesPath ?? DEFAULT_GUIDE_DIFFERENCES_PATH;
  try {
    const raw = await fs.readFile(targetPath, 'utf8');
    const parsed = GuideDifferencesDocumentSchema.parse(parseYaml(raw));
    const fallbackExam: ExamCode = examCode ?? 'ccar-f';
    return parsed.differences.map((entry) => ({
      examCode: fallbackExam,
      ...(contentReleaseId ? { contentReleaseId } : {}),
      diffId: entry.id,
      situation: entry.situation,
      examObjective: entry.exam_objective,
      docSlug: entry.doc_slug,
      docUrl: entry.doc_url,
      lessonId: entry.lesson_id,
      beatId: entry.beat_id,
      stepNumber: entry.step_number,
    }));
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') {
      return [];
    }
    throw err;
  }
}

function matchImpactedGuideDifferences(
  entries: readonly ImpactedGuideDifferenceRef[],
  driftedDocSlugs: ReadonlySet<string>,
  urlDrifts: readonly OfficialUrlDriftItem[] = []
): ImpactedGuideDifferenceRef[] {
  if (entries.length === 0 || (driftedDocSlugs.size === 0 && urlDrifts.length === 0)) {
    return [];
  }
  const driftedUrls = new Set<string>();
  for (const u of urlDrifts) {
    driftedUrls.add(normalizeComparableDocsUrl(u.canonicalUrl));
    driftedUrls.add(normalizeComparableDocsUrl(u.sourceUrl));
  }
  return entries.filter(
    (entry) =>
      driftedDocSlugs.has(entry.docSlug) ||
      driftedUrls.has(normalizeComparableDocsUrl(entry.docUrl))
  );
}

function refMatchesDriftedSlugs(
  refType: string,
  refValue: string,
  driftedDocSlugs: ReadonlySet<string>
): boolean {
  if (refType === 'doc_slug') {
    return driftedDocSlugs.has(refValue);
  }
  const hashIdx = refValue.indexOf('#');
  const slug = hashIdx === -1 ? refValue : refValue.slice(0, hashIdx);
  return driftedDocSlugs.has(slug);
}

export interface LookupImpactedContentOptions {
  /**
   * When `true`, the Scenario-source query selects ONLY `(content_release_id, scenario_id,
   * form_id, display_order)` — NEVER `scenarios.title` — and emits a neutral internal label
   * (`Scenario <display_order>`). Private dry-runs (`false`) retain authored Scenario titles.
   */
  publicSafeOnly?: boolean;
  /** Optional known Exam code for labeling returned items. */
  examCode?: ExamCode;
  /** Optional explicit guide-differences YAML override. */
  guideDifferencesPath?: string;
  /** Optional URL drifts used when matching guide differences by URL. */
  urlDrifts?: readonly OfficialUrlDriftItem[];
}

/**
 * Queries real Postgres (`0003_content_releases.sql`) for the active (or specified) release
 * and maps every drifted official doc_slug to ALL referencing Lessons (including widget assets),
 * Topic Tests, and Mock Exams (including Scenarios and flat-mock items).
 *
 * Strictly selects ONLY public identifiers and source_ref strings — NEVER answer keys,
 * correct_option_id, option IDs, or rationales. Under `publicSafeOnly: true`, the Scenario
 * query selects only `(content_release_id, scenario_id, form_id, display_order)` and never
 * reads `scenarios.title`.
 */
export async function lookupImpactedContentInPostgres(
  db: DbQueryable,
  driftedDocSlugs: ReadonlySet<string>,
  releaseIdOverride?: string,
  options?: LookupImpactedContentOptions
): Promise<{
  activeRelease: {
    contentReleaseId: string;
    pineconeNamespace: string | null;
    examCode?: ExamCode;
  } | null;
  impacted: DriftMonitorReport['impacted'];
}> {
  const publicSafeOnly = Boolean(options?.publicSafeOnly);
  let contentReleaseId: string | null = null;
  let pineconeNamespace: string | null = null;
  let resolvedExamCode: ExamCode | undefined = options?.examCode;

  if (releaseIdOverride) {
    const res = await db.query<{ id: string; exam_id: string | null }>(
      `SELECT id, exam_id FROM content_releases WHERE id = $1`,
      [releaseIdOverride]
    );
    const row = res.rows[0];
    contentReleaseId = row?.id ?? null;
    if (row?.exam_id && !resolvedExamCode) {
      resolvedExamCode = tryNormalizeExamCode(row.exam_id) ?? undefined;
    }
    if (contentReleaseId) {
      const pairRes = await db.query<{ pinecone_namespace: string }>(
        `SELECT pinecone_namespace FROM release_pairs WHERE content_release_id = $1 LIMIT 1`,
        [contentReleaseId]
      );
      pineconeNamespace = pairRes.rows[0]?.pinecone_namespace ?? null;
    }
  } else {
    const activeRows = await listActiveReleasesForDrift(db, {
      liveOnly: publicSafeOnly,
      examCode: resolvedExamCode ?? 'ccar-f',
    });
    const active = activeRows[0];
    contentReleaseId = active?.releaseId ?? null;
    pineconeNamespace = active?.namespace ?? null;
    if (active && !resolvedExamCode) {
      resolvedExamCode = active.examCode;
    }
  }

  const emptyImpact: DriftMonitorReport['impacted'] = {
    lessons: [],
    topicTests: [],
    mockExams: [],
    guideDifferences: [],
  };

  if (!contentReleaseId) {
    return { activeRelease: null, impacted: emptyImpact };
  }

  const activeRelease = {
    contentReleaseId,
    pineconeNamespace,
    ...(resolvedExamCode ? { examCode: resolvedExamCode } : {}),
  };
  if (driftedDocSlugs.size === 0) {
    return { activeRelease, impacted: emptyImpact };
  }

  // 1. Lessons (direct source_refs + via lesson_assets source_refs)
  // 2. Scenarios: under publicSafeOnly, select ONLY (content_release_id, scenario_id, form_id, display_order)
  //    — NEVER `scenarios.title`. Private dry-runs retain `s.title`.
  const scenarioPromise: Promise<
    Array<{
      form_id: string;
      stable_form_id: string;
      form_title: string;
      form_slug: string;
      scenario_id: string;
      scenario_label: string;
      ref_type: string;
      ref_value: string;
    }>
  > = publicSafeOnly
    ? db
        .query<{
          form_id: string;
          stable_form_id: string;
          form_title: string;
          form_slug: string;
          scenario_id: string;
          scenario_display_order: number | string;
          ref_type: string;
          ref_value: string;
        }>(
          `SELECT af.form_id, af.stable_form_id, af.title AS form_title, af.slug AS form_slug,
                  s.scenario_id, s.display_order AS scenario_display_order, sr.ref_type, sr.ref_value
             FROM source_refs sr
             JOIN scenarios s
               ON s.content_release_id = sr.content_release_id
              AND s.scenario_id = sr.owner_id
             JOIN assessment_forms af
               ON af.content_release_id = s.content_release_id
              AND af.form_id = s.form_id
            WHERE sr.content_release_id = $1
              AND sr.owner_type = 'scenario'
              AND af.form_kind = 'mock_exam'
            ORDER BY af.display_order ASC, s.display_order ASC, sr.display_order ASC`,
          [contentReleaseId]
        )
        .then((res) =>
          res.rows.map((row) => ({
            form_id: row.form_id,
            stable_form_id: row.stable_form_id,
            form_title: row.form_title,
            form_slug: row.form_slug,
            scenario_id: row.scenario_id,
            scenario_label: `Scenario ${Number(row.scenario_display_order)}`,
            ref_type: row.ref_type,
            ref_value: row.ref_value,
          }))
        )
    : db
        .query<{
          form_id: string;
          stable_form_id: string;
          form_title: string;
          form_slug: string;
          scenario_id: string;
          scenario_title: string;
          ref_type: string;
          ref_value: string;
        }>(
          `SELECT af.form_id, af.stable_form_id, af.title AS form_title, af.slug AS form_slug,
                  s.scenario_id, s.title AS scenario_title, sr.ref_type, sr.ref_value
             FROM source_refs sr
             JOIN scenarios s
               ON s.content_release_id = sr.content_release_id
              AND s.scenario_id = sr.owner_id
             JOIN assessment_forms af
               ON af.content_release_id = s.content_release_id
              AND af.form_id = s.form_id
            WHERE sr.content_release_id = $1
              AND sr.owner_type = 'scenario'
              AND af.form_kind = 'mock_exam'
            ORDER BY af.display_order ASC, s.display_order ASC, sr.display_order ASC`,
          [contentReleaseId]
        )
        .then((res) =>
          res.rows.map((row) => ({
            form_id: row.form_id,
            stable_form_id: row.stable_form_id,
            form_title: row.form_title,
            form_slug: row.form_slug,
            scenario_id: row.scenario_id,
            scenario_label: row.scenario_title,
            ref_type: row.ref_type,
            ref_value: row.ref_value,
          }))
        );

  const [lessonDirectRes, lessonAssetRes, scenarioRows, itemRefsRes] = await Promise.all([
    db.query<{
      lesson_id: string;
      topic_id: string;
      title: string;
      slug: string;
      ref_type: string;
      ref_value: string;
    }>(
      `SELECT l.lesson_id, l.topic_id, l.title, l.slug, sr.ref_type, sr.ref_value
         FROM source_refs sr
         JOIN lessons l
           ON l.content_release_id = sr.content_release_id
          AND l.lesson_id = sr.owner_id
        WHERE sr.content_release_id = $1
          AND sr.owner_type = 'lesson'
        ORDER BY l.display_order ASC, l.lesson_id ASC, sr.display_order ASC`,
      [contentReleaseId]
    ),
    db.query<{
      lesson_id: string;
      topic_id: string;
      lesson_title: string;
      lesson_slug: string;
      asset_id: string;
      asset_title: string;
      widget_kind: string;
      ref_type: string;
      ref_value: string;
    }>(
      `SELECT l.lesson_id, l.topic_id, l.title AS lesson_title, l.slug AS lesson_slug,
              la.asset_id, la.title AS asset_title, la.widget_kind, sr.ref_type, sr.ref_value
         FROM source_refs sr
         JOIN lesson_assets la
           ON la.content_release_id = sr.content_release_id
          AND la.asset_id = sr.owner_id
         JOIN lessons l
           ON l.content_release_id = la.content_release_id
          AND l.lesson_id = la.lesson_id
        WHERE sr.content_release_id = $1
          AND sr.owner_type = 'lesson_asset'
        ORDER BY l.lesson_id ASC, la.display_order ASC, sr.display_order ASC`,
      [contentReleaseId]
    ),
    scenarioPromise,
    // Collect ALL official source references attached to active assessment items from:
    // (a) source_refs (owner_type = 'item'),
    // (b) items.source_refs_json,
    // (c) item_keys.grading_source_refs_json (ONLY ref_type & ref_value — NEVER keys or rationales!).
    db.query<{
      form_id: string;
      stable_form_id: string;
      form_kind: 'topic_test' | 'mock_exam';
      topic_id: string | null;
      form_title: string;
      form_slug: string;
      scenario_id: string | null;
      item_id: string;
      slot_id: string | null;
      primary_task_statement_id: string;
      ref_type: string;
      ref_value: string;
    }>(
      `WITH item_all_refs AS (
         SELECT sr.content_release_id, sr.owner_id AS item_id, sr.ref_type, sr.ref_value
           FROM source_refs sr
          WHERE sr.content_release_id = $1
            AND sr.owner_type = 'item'
         UNION ALL
         SELECT i.content_release_id, i.item_id,
                elem->>'ref_type' AS ref_type,
                elem->>'ref_value' AS ref_value
           FROM items i,
                LATERAL jsonb_array_elements(COALESCE(i.source_refs_json, '[]'::jsonb)) elem
          WHERE i.content_release_id = $1
         UNION ALL
         SELECT ik.content_release_id, ik.item_id,
                elem->>'ref_type' AS ref_type,
                elem->>'ref_value' AS ref_value
           FROM item_keys ik,
                LATERAL jsonb_array_elements(COALESCE(ik.grading_source_refs_json, '[]'::jsonb)) elem
          WHERE ik.content_release_id = $1
       )
       SELECT DISTINCT
              af.form_id,
              af.stable_form_id,
              af.form_kind,
              af.topic_id,
              af.title AS form_title,
              af.slug AS form_slug,
              fi.scenario_id,
              i.item_id,
              i.slot_id,
              i.primary_task_statement_id,
              r.ref_type,
              r.ref_value
         FROM item_all_refs r
         JOIN items i
           ON i.content_release_id = r.content_release_id
          AND i.item_id = r.item_id
         JOIN form_items fi
           ON fi.content_release_id = i.content_release_id
          AND fi.item_id = i.item_id
         JOIN assessment_forms af
           ON af.content_release_id = fi.content_release_id
          AND af.form_id = fi.form_id
        WHERE i.status = 'active'
          AND r.ref_type IS NOT NULL
          AND r.ref_value IS NOT NULL
        ORDER BY af.form_id ASC, i.item_id ASC, r.ref_value ASC`,
      [contentReleaseId]
    ),
  ]);

  // Aggregate Lessons
  const lessonsMap = new Map<
    string,
    {
      lessonId: string;
      topicId: string;
      title: string;
      slug: string;
      matchedRefs: Set<string>;
      assets: Map<
        string,
        { assetId: string; title: string; widgetKind: string; matchedRefs: Set<string> }
      >;
    }
  >();

  for (const row of lessonDirectRes.rows) {
    if (!refMatchesDriftedSlugs(row.ref_type, row.ref_value, driftedDocSlugs)) continue;
    let entry = lessonsMap.get(row.lesson_id);
    if (!entry) {
      entry = {
        lessonId: row.lesson_id,
        topicId: row.topic_id,
        title: row.title,
        slug: row.slug,
        matchedRefs: new Set(),
        assets: new Map(),
      };
      lessonsMap.set(row.lesson_id, entry);
    }
    entry.matchedRefs.add(row.ref_value);
  }

  for (const row of lessonAssetRes.rows) {
    if (!refMatchesDriftedSlugs(row.ref_type, row.ref_value, driftedDocSlugs)) continue;
    let entry = lessonsMap.get(row.lesson_id);
    if (!entry) {
      entry = {
        lessonId: row.lesson_id,
        topicId: row.topic_id,
        title: row.lesson_title,
        slug: row.lesson_slug,
        matchedRefs: new Set(),
        assets: new Map(),
      };
      lessonsMap.set(row.lesson_id, entry);
    }
    entry.matchedRefs.add(row.ref_value);
    let asset = entry.assets.get(row.asset_id);
    if (!asset) {
      asset = {
        assetId: row.asset_id,
        title: row.asset_title,
        widgetKind: row.widget_kind,
        matchedRefs: new Set(),
      };
      entry.assets.set(row.asset_id, asset);
    }
    asset.matchedRefs.add(row.ref_value);
  }

  // Aggregate Topic Tests & Mock Exams
  const topicTestsMap = new Map<
    string,
    {
      formId: string;
      stableFormId: string;
      topicId: string;
      title: string;
      slug: string;
      items: Map<
        string,
        {
          itemId: string;
          slotId: string | null;
          primaryTaskStatementId: string;
          matchedRefs: Set<string>;
        }
      >;
    }
  >();

  const mockExamsMap = new Map<
    string,
    {
      formId: string;
      stableFormId: string;
      title: string;
      slug: string;
      scenarios: Map<string, { scenarioId: string; title: string; matchedRefs: Set<string> }>;
      items: Map<
        string,
        {
          itemId: string;
          scenarioId: string | null;
          primaryTaskStatementId: string;
          matchedRefs: Set<string>;
        }
      >;
    }
  >();

  for (const row of scenarioRows) {
    if (!refMatchesDriftedSlugs(row.ref_type, row.ref_value, driftedDocSlugs)) continue;
    let mock = mockExamsMap.get(row.form_id);
    if (!mock) {
      mock = {
        formId: row.form_id,
        stableFormId: row.stable_form_id,
        title: row.form_title,
        slug: row.form_slug,
        scenarios: new Map(),
        items: new Map(),
      };
      mockExamsMap.set(row.form_id, mock);
    }
    let sc = mock.scenarios.get(row.scenario_id);
    if (!sc) {
      sc = { scenarioId: row.scenario_id, title: row.scenario_label, matchedRefs: new Set() };
      mock.scenarios.set(row.scenario_id, sc);
    }
    sc.matchedRefs.add(row.ref_value);
  }

  for (const row of itemRefsRes.rows) {
    if (!refMatchesDriftedSlugs(row.ref_type, row.ref_value, driftedDocSlugs)) continue;
    if (row.form_kind === 'topic_test') {
      let tt = topicTestsMap.get(row.form_id);
      if (!tt) {
        tt = {
          formId: row.form_id,
          stableFormId: row.stable_form_id,
          topicId: row.topic_id ?? '',
          title: row.form_title,
          slug: row.form_slug,
          items: new Map(),
        };
        topicTestsMap.set(row.form_id, tt);
      }
      let item = tt.items.get(row.item_id);
      if (!item) {
        item = {
          itemId: row.item_id,
          slotId: row.slot_id,
          primaryTaskStatementId: row.primary_task_statement_id,
          matchedRefs: new Set(),
        };
        tt.items.set(row.item_id, item);
      }
      item.matchedRefs.add(row.ref_value);
    } else {
      let mock = mockExamsMap.get(row.form_id);
      if (!mock) {
        mock = {
          formId: row.form_id,
          stableFormId: row.stable_form_id,
          title: row.form_title,
          slug: row.form_slug,
          scenarios: new Map(),
          items: new Map(),
        };
        mockExamsMap.set(row.form_id, mock);
      }
      let item = mock.items.get(row.item_id);
      if (!item) {
        item = {
          itemId: row.item_id,
          scenarioId: row.scenario_id,
          primaryTaskStatementId: row.primary_task_statement_id,
          matchedRefs: new Set(),
        };
        mock.items.set(row.item_id, item);
      }
      item.matchedRefs.add(row.ref_value);
    }
  }

  const releaseGuideDiffs = await loadGuideDifferencesForDrift(
    db,
    contentReleaseId,
    options?.guideDifferencesPath,
    resolvedExamCode
  );
  const urlDriftsForRelease = resolvedExamCode
    ? (options?.urlDrifts ?? []).filter((u) => {
        const exams = u.exams && u.exams.length > 0 ? u.exams : ['ccar-f'];
        return exams.includes(resolvedExamCode!);
      })
    : (options?.urlDrifts ?? []);

  return {
    activeRelease,
    impacted: {
      lessons: Array.from(lessonsMap.values()).map((l) => ({
        ...(resolvedExamCode ? { examCode: resolvedExamCode } : {}),
        contentReleaseId,
        lessonId: l.lessonId,
        topicId: l.topicId,
        title: l.title,
        slug: l.slug,
        matchedRefs: Array.from(l.matchedRefs).sort(),
        viaAssets: Array.from(l.assets.values()).map((a) => ({
          assetId: a.assetId,
          title: a.title,
          widgetKind: a.widgetKind,
          matchedRefs: Array.from(a.matchedRefs).sort(),
        })),
      })),
      topicTests: Array.from(topicTestsMap.values()).map((t) => ({
        ...(resolvedExamCode ? { examCode: resolvedExamCode } : {}),
        contentReleaseId,
        formId: t.formId,
        stableFormId: t.stableFormId,
        topicId: t.topicId,
        title: t.title,
        slug: t.slug,
        impactedItems: Array.from(t.items.values()).map((i) => ({
          itemId: i.itemId,
          slotId: i.slotId,
          primaryTaskStatementId: i.primaryTaskStatementId,
          matchedRefs: Array.from(i.matchedRefs).sort(),
        })),
      })),
      mockExams: Array.from(mockExamsMap.values()).map((m) => ({
        ...(resolvedExamCode ? { examCode: resolvedExamCode } : {}),
        contentReleaseId,
        formId: m.formId,
        stableFormId: m.stableFormId,
        title: m.title,
        slug: m.slug,
        impactedScenarios: Array.from(m.scenarios.values()).map((s) => ({
          scenarioId: s.scenarioId,
          title: s.title,
          matchedRefs: Array.from(s.matchedRefs).sort(),
        })),
        impactedItems: Array.from(m.items.values()).map((i) => ({
          itemId: i.itemId,
          scenarioId: i.scenarioId,
          primaryTaskStatementId: i.primaryTaskStatementId,
          matchedRefs: Array.from(i.matchedRefs).sort(),
        })),
      })),
      guideDifferences: matchImpactedGuideDifferences(
        releaseGuideDiffs,
        driftedDocSlugs,
        urlDriftsForRelease
      ),
    },
  };
}

function collectAffectedExamsForReport(report: DriftMonitorReport): ExamCode[] {
  const exams = new Set<ExamCode>();
  if (report.affectedExams) {
    for (const exam of report.affectedExams) exams.add(exam);
  }
  for (const d of report.llmsTxtDrifts) {
    for (const exam of d.exams ?? []) exams.add(exam);
  }
  for (const u of report.urlDrifts) {
    for (const exam of u.exams ?? []) exams.add(exam);
  }
  const guideDrifts =
    report.examGuidePdfDrifts ?? (report.examGuidePdfDrift ? [report.examGuidePdfDrift] : []);
  for (const g of guideDrifts) {
    if (g.exam) exams.add(g.exam);
  }
  for (const l of report.impacted.lessons) {
    if (l.examCode) exams.add(l.examCode);
  }
  for (const t of report.impacted.topicTests) {
    if (t.examCode) exams.add(t.examCode);
  }
  for (const m of report.impacted.mockExams) {
    if (m.examCode) exams.add(m.examCode);
  }
  for (const gd of report.impacted.guideDifferences) {
    if (gd.examCode) exams.add(gd.examCode);
  }
  if (exams.size === 0) {
    if (report.examFilter) exams.add(report.examFilter);
    else if (report.activeRelease?.examCode) exams.add(report.activeRelease.examCode);
    else if (report.activeReleases) {
      for (const r of report.activeReleases) exams.add(r.examCode);
    }
  }
  return sortExamCodes(exams);
}

/**
 * Formats a structured, secret-free GitHub errata issue listing all drifted official
 * sources, affected Exam(s), and every impacted Lesson, Topic Test, Mock Exam, and
 * Guide Difference.
 */
export function formatDriftErrataIssue(
  report: DriftMonitorReport,
  publicSafeOnly = false
): DriftIssuePayload {
  const dateTag = report.checkedAt.slice(0, 10);
  const guideDrifts =
    report.examGuidePdfDrifts ?? (report.examGuidePdfDrift ? [report.examGuidePdfDrift] : []);
  const affectedExams = collectAffectedExamsForReport(report);

  const totalSources =
    report.llmsTxtDrifts.length +
    report.urlDrifts.length +
    guideDrifts.length +
    (report.certificationPageError && guideDrifts.length === 0 ? 1 : 0);

  const examTitleSuffix =
    affectedExams.length > 0 ? ` [${affectedExams.join(', ')}]` : '';
  const title = `[Corpus Drift] Upstream official documentation changes detected (${dateTag})${examTitleSuffix} — ${totalSources} source(s) impacted`;

  const lines: string[] = [
    '## Weekly Official-Source Drift Report',
    '',
    `- **Checked At:** ${report.checkedAt}`,
    `- **Baseline Version:** \`${report.baselineVersion}\``,
    `- **Exam Scope:** ${
      report.examFilter
        ? formatExamTag(report.examFilter)
        : 'All tracked exams (`ccar-f`, `ccdv-f`, `ccar-p`, `ccdv-p`)'
    }`,
    `- **Affected Exam(s):** ${
      affectedExams.length > 0
        ? affectedExams.map((e) => formatExamTag(e)).join(', ')
        : '_none_'
    }`,
  ];

  const activeReleases = report.activeReleases;
  if (activeReleases && activeReleases.length > 1) {
    lines.push(
      `- **Active Content Releases (${activeReleases.length}):** ${activeReleases
        .map(
          (r) =>
            `\`${r.examCode}\` -> \`${r.contentReleaseId}\` (namespace ${
              r.pineconeNamespace ? `\`${r.pineconeNamespace}\`` : '_none_'
            }${!publicSafeOnly && r.visibility ? `, ${r.visibility}` : ''})`
        )
        .join('; ')}`
    );
  } else {
    const primary = activeReleases?.[0] ?? report.activeRelease;
    const examNote = primary?.examCode ? ` (${formatExamTag(primary.examCode)})` : '';
    lines.push(
      `- **Active Content Release:** ${primary ? `\`${primary.contentReleaseId}\`${examNote}` : '_none_'}`
    );
    lines.push(
      `- **Active Pinecone Namespace:** ${primary?.pineconeNamespace ? `\`${primary.pineconeNamespace}\`` : '_none_'}`
    );
  }

  lines.push(
    `- **Drifted Official Doc Slugs (${report.driftedDocSlugs.length}):** ${
      report.driftedDocSlugs.length > 0
        ? report.driftedDocSlugs.map((s) => `\`${s}\``).join(', ')
        : '_none_'
    }`,
    `- **Impacted Course Content:** ${report.impacted.lessons.length} Lesson(s), ${report.impacted.topicTests.length} Topic Test(s), ${report.impacted.mockExams.length} Mock Exam(s), ${report.impacted.guideDifferences.length} Guide Difference(s)`,
    '',
    '## 1. Drifted Official References',
    ''
  );

  if (report.certificationPageError) {
    lines.push('### Certification Page / `#sj-cert-table` Hydration Error', '');
    lines.push(`- **Page:** ${OFFICIAL_CERTIFICATIONS_PAGE_URL}`);
    lines.push(`- **Error:** ${report.certificationPageError}`);
    lines.push('');
  }

  if (report.llmsTxtDrifts.length > 0) {
    lines.push('### `llms.txt` Manifest Changes', '');
    for (const d of report.llmsTxtDrifts) {
      const examsNote =
        d.exams && d.exams.length > 0 ? ` — Exams: ${d.exams.map((e) => `\`${e}\``).join(', ')}` : '';
      lines.push(
        `- **${d.portal}** (${d.url})${examsNote} — \`${d.driftKind}\` (HTTP ${d.httpStatus}, baseline \`${d.expectedSha256.slice(0, 12)}\` -> current \`${d.actualSha256 ? d.actualSha256.slice(0, 12) : 'n/a'}\`)`
      );
      if (d.removedTrackedUrls.length > 0) {
        lines.push(`  - Removed tracked URLs: ${d.removedTrackedUrls.join(', ')}`);
      }
      if (d.impactedRefs && d.impactedRefs.length > 0) {
        lines.push(
          `  - Impacted Exam doc slugs: ${d.impactedRefs
            .map((r) => `\`${r.exam}\`: \`${r.docSlug}\``)
            .join(', ')}`
        );
      }
      if (d.addedUrls.length > 0) {
        lines.push(
          `  - Added URLs (${d.addedUrls.length}): ${d.addedUrls.slice(0, 10).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  if (report.urlDrifts.length > 0) {
    lines.push('### Official Documentation URL Hash Changes', '');
    lines.push(
      '| Exam(s) | Doc Slug | Portal | Drift Kind | HTTP | Baseline SHA-256 | Current SHA-256 |'
    );
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const u of report.urlDrifts) {
      const examCell =
        u.exams && u.exams.length > 0
          ? u.exams.map((e) => `\`${e}\``).join(', ')
          : '`ccar-f`';
      lines.push(
        `| ${examCell} | \`${u.docSlug}\` | \`${u.sourcePortal}\` | \`${u.driftKind}\` | ${u.httpStatus} | \`${u.expectedSha256.slice(0, 12)}\` | \`${u.actualSha256 ? u.actualSha256.slice(0, 12) : 'n/a'}\` |`
      );
    }
    lines.push('');
  }

  if (guideDrifts.length > 0) {
    lines.push('### Exam Guide PDF Change Detection', '');
    for (const pdf of guideDrifts) {
      const examCode = pdf.exam ?? 'ccar-f';
      const baselineUrl = pdf.baselineUrl ?? pdf.url;
      const liveUrl =
        pdf.liveUrl !== undefined
          ? pdf.liveUrl
          : pdf.driftKind === 'missing_row' || pdf.driftKind === 'page_error'
            ? null
            : pdf.url;
      lines.push(`#### ${formatExamTag(examCode)} — \`${pdf.docSlug}\``, '');
      lines.push(`- **Exam:** ${formatExamTag(examCode)}`);
      lines.push(`- **Doc Slug:** \`${pdf.docSlug}\``);
      lines.push(`- **Drift Kind:** \`${pdf.driftKind}\``);
      lines.push(`- **Baseline URL:** ${baselineUrl}`);
      lines.push(`- **Live URL:** ${liveUrl ?? '_missing / unavailable_'}`);
      lines.push(`- **HTTP Status:** ${pdf.httpStatus}`);
      lines.push(`- **Changed Fields:** ${pdf.changedFields.map((f) => `\`${f}\``).join(', ')}`);
      if (pdf.errorDetail) {
        lines.push(`- **Detail:** ${pdf.errorDetail}`);
      }
      lines.push(
        `- **ETag:** \`${pdf.baseline.etag ?? 'null'}\` -> \`${pdf.current.etag ?? 'null'}\``
      );
      lines.push(
        `- **Last-Modified:** \`${pdf.baseline.lastModified ?? 'null'}\` -> \`${pdf.current.lastModified ?? 'null'}\``
      );
      lines.push(
        `- **Content-Length:** \`${pdf.baseline.contentLength ?? 'null'}\` -> \`${pdf.current.contentLength ?? 'null'}\``
      );
      lines.push(
        `- **SHA-256:** \`${pdf.baseline.sha256 ? pdf.baseline.sha256.slice(0, 12) : 'null'}\` -> \`${pdf.current.sha256 ? pdf.current.sha256.slice(0, 12) : 'null'}\``
      );
      lines.push('');
    }
  }

  lines.push('## 2. Impacted Lessons', '');
  if (report.impacted.lessons.length === 0) {
    lines.push('_No active Lessons reference the drifted official sources._', '');
  } else {
    for (const lesson of report.impacted.lessons) {
      const examPrefix = lesson.examCode ? `[${formatExamTag(lesson.examCode)}] ` : '';
      lines.push(
        `- ${examPrefix}**${lesson.title}** (\`${lesson.lessonId}\`, Topic \`${lesson.topicId}\`)`
      );
      lines.push(`  - Referenced anchors: ${lesson.matchedRefs.map((r) => `\`${r}\``).join(', ')}`);
      for (const asset of lesson.viaAssets) {
        lines.push(
          `  - Widget asset \`${asset.assetId}\` (${asset.widgetKind}: ${asset.title}): ${asset.matchedRefs.map((r) => `\`${r}\``).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  lines.push('## 3. Impacted Topic Tests', '');
  if (report.impacted.topicTests.length === 0) {
    lines.push('_No active Topic Tests reference the drifted official sources._', '');
  } else {
    for (const tt of report.impacted.topicTests) {
      const examPrefix = tt.examCode ? `[${formatExamTag(tt.examCode)}] ` : '';
      lines.push(`- ${examPrefix}**${tt.title}** (\`${tt.formId}\`, Topic \`${tt.topicId}\`)`);
      if (publicSafeOnly) {
        lines.push(`  - Affected items ${tt.impactedItems.length}`);
        continue;
      }
      for (const item of tt.impactedItems) {
        lines.push(
          `  - Item \`${item.itemId}\` (slot \`${item.slotId ?? 'n/a'}\`, TS \`${item.primaryTaskStatementId}\`): ${item.matchedRefs.map((r) => `\`${r}\``).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  lines.push('## 4. Impacted Mock Exams', '');
  if (report.impacted.mockExams.length === 0) {
    lines.push('_No active Mock Exams reference the drifted official sources._', '');
  } else {
    for (const mock of report.impacted.mockExams) {
      const examPrefix = mock.examCode ? `[${formatExamTag(mock.examCode)}] ` : '';
      lines.push(`- ${examPrefix}**${mock.title}** (\`${mock.formId}\`)`);
      if (publicSafeOnly) {
        lines.push(
          `  - Affected scenarios ${mock.impactedScenarios.length}, affected items ${mock.impactedItems.length}`
        );
        continue;
      }
      for (const sc of mock.impactedScenarios) {
        lines.push(
          `  - Scenario \`${sc.scenarioId}\` (${sc.title}): ${sc.matchedRefs.map((r) => `\`${r}\``).join(', ')}`
        );
      }
      for (const item of mock.impactedItems) {
        lines.push(
          `  - Item \`${item.itemId}\` (scenario \`${item.scenarioId ?? 'n/a'}\`, TS \`${item.primaryTaskStatementId}\`): ${item.matchedRefs.map((r) => `\`${r}\``).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  lines.push("## 5. Impacted Exam Guide vs. Today's Docs Differences", '');
  if (report.impacted.guideDifferences.length === 0) {
    lines.push("_No Exam Guide vs. Today's Docs entries link to the drifted official sources._", '');
  } else {
    for (const diff of report.impacted.guideDifferences) {
      const examPrefix = diff.examCode ? `[${formatExamTag(diff.examCode)}] ` : '';
      lines.push(
        `- ${examPrefix}**${diff.situation}** (\`${diff.diffId}\`, objective \`${diff.examObjective}\`, \`${diff.docSlug}\`)`
      );
      lines.push(
        `  - Lesson \`${diff.lessonId}\`, Step ${diff.stepNumber} (\`${diff.beatId}\`) · ${diff.docUrl}`
      );
    }
    lines.push('');
  }

  const checklistExams = affectedExams.length > 0 ? affectedExams : (['ccar-f'] as ExamCode[]);
  lines.push('## 6. Operator Errata Checklist', '');
  for (const exam of checklistExams) {
    lines.push(
      `- [ ] (\`${exam}\`) Re-ingest drifted official sources into a candidate versioned Pinecone namespace via \`pnpm exec tsx scripts/corpus-ingest.ts --exam ${exam} --namespace <candidate-namespace>\`.`
    );
    lines.push(
      `- [ ] (\`${exam}\`) Run \`pnpm exec tsx scripts/eval-retrieval.ts --exam ${exam} --namespace <candidate-namespace>\` and confirm \`Recall@5 >= 90%\`, \`MRR@5 >= 0.75\`, 0 anchor regressions, and warm p95 within budget.`
    );
    lines.push(
      `- [ ] (\`${exam}\`) Publish and atomically activate the paired release with \`pnpm content:cli publish --exam ${exam} ...\` and \`pnpm content:cli activate --exam ${exam} ...\`.`
    );
  }
  lines.push(
    '- [ ] Review and update impacted Lessons, Topic Tests, and Mock Exams in content YAML + exact-revision `approvals.yaml`.',
    '- [ ] Review and update impacted entries in `content/guide-differences.yaml` (and refresh `checked_date`).',
    '- [ ] Update `src/lib/pinecone/drift-baselines.json` with the new verified baselines.',
    ''
  );

  return {
    title,
    body: lines.join('\n'),
    labels: ['corpus-drift', 'errata'],
  };
}

export interface RunDriftMonitorOptions {
  baselines?: DriftBaselineConfig;
  baselinesPath?: string;
  guideDifferencesPath?: string;
  certificationPageUrl?: string;
  db?: DbQueryable;
  exam?: string;
  releaseId?: string;
  fetcher?: DriftHttpFetcher;
  createIssue?: boolean;
  publicSafeOnly?: boolean;
  issueCreator?: DriftIssueCreator;
}

/**
 * Compares Anthropic's rendered certification page (all four exam guides), official
 * `llms.txt` manifests, and referenced official URL SHA-256 hashes against stored
 * baselines, joins drifted sources to real Postgres Lessons / Topic Tests / Mock Exams
 * / Guide Differences per eligible Exam release, and optionally emits a GitHub errata issue.
 */
export async function runDriftMonitor(
  options: RunDriftMonitorOptions = {}
): Promise<DriftMonitorReport> {
  if (options.exam && options.releaseId) {
    throw new Error('Cannot combine --exam and --release-id; pass one or the other.');
  }

  const examFilter: ExamCode | null = options.exam
    ? normalizeExamCode(options.exam)
    : null;
  const isPublicMode = Boolean(options.publicSafeOnly || options.createIssue);
  // The weekly job's log is public, so a hidden Course must read the same as one with no release.
  const noLiveReleaseMessage = `The public drift monitor requires a live active release for ${
    options.releaseId ? `release "${options.releaseId}"` : `exam "${examFilter}"`
  }.`;

  const baselines =
    options.baselines ?? (await loadDriftBaselines(options.baselinesPath));
  const fetcher = options.fetcher ?? createHttpDriftFetcher();
  const certificationPageUrl =
    options.certificationPageUrl ?? OFFICIAL_CERTIFICATIONS_PAGE_URL;

  // Validate database target releases upfront so hidden targets fail fast before any network calls!
  const targetReleases: DriftReleaseSummary[] = [];
  if (options.db) {
    if (options.releaseId) {
      const relRes = await options.db.query<{ id: string; exam_id: string }>(
        `SELECT id, exam_id FROM content_releases WHERE id = $1`,
        [options.releaseId]
      );
      const relRow = relRes.rows[0];
      if (!relRow) {
        if (options.publicSafeOnly) {
          throw new Error(noLiveReleaseMessage);
        }
      } else {
        const releaseExam = normalizeExamCode(relRow.exam_id);
        const liveRows = await listActiveReleasesForDrift(options.db, {
          liveOnly: true,
          examCode: releaseExam,
        });
        const isLiveTarget =
          releaseExam === 'ccar-f' ||
          liveRows.some((row) => row.releaseId === relRow.id);
        if (isPublicMode && !isLiveTarget) {
          throw new Error(
            options.publicSafeOnly
              ? noLiveReleaseMessage
              : `Refusing issue-creating drift monitor against hidden release "${options.releaseId}" (exam "${releaseExam}" is not live).`
          );
        }
        const pairRes = await options.db.query<{ pinecone_namespace: string }>(
          `SELECT pinecone_namespace FROM release_pairs WHERE content_release_id = $1 LIMIT 1`,
          [relRow.id]
        );
        targetReleases.push({
          examCode: releaseExam,
          contentReleaseId: relRow.id,
          pineconeNamespace: pairRes.rows[0]?.pinecone_namespace ?? null,
          visibility: isLiveTarget ? 'live' : 'hidden',
        });
      }
    } else if (examFilter) {
      const eligible = await listActiveReleasesForDrift(options.db, {
        liveOnly: isPublicMode,
        examCode: examFilter,
      });
      if (isPublicMode && eligible.length === 0) {
        const allForExam = await listActiveReleasesForDrift(options.db, {
          liveOnly: false,
          examCode: examFilter,
        });
        if (allForExam.length > 0) {
          throw new Error(
            options.publicSafeOnly
              ? noLiveReleaseMessage
              : `Refusing issue-creating drift monitor against hidden exam "${examFilter}" (course is not live).`
          );
        }
        if (options.publicSafeOnly) {
          throw new Error(noLiveReleaseMessage);
        }
      }
      for (const row of eligible) {
        targetReleases.push({
          examCode: row.examCode,
          contentReleaseId: row.releaseId,
          pineconeNamespace: row.namespace,
          visibility: row.visibility,
        });
      }
    } else {
      const eligible = await listActiveReleasesForDrift(options.db, {
        liveOnly: isPublicMode,
      });
      if (options.publicSafeOnly && eligible.length === 0) {
        throw new Error(
          'The public drift monitor requires an active release in its read-only database.'
        );
      }
      for (const row of eligible) {
        targetReleases.push({
          examCode: row.examCode,
          contentReleaseId: row.releaseId,
          pineconeNamespace: row.namespace,
          visibility: row.visibility,
        });
      }
    }
  }

  // Scope officialUrls, llmsTxtManifests, and examGuidePdfs to --exam when specified
  const scopedOfficialUrls = examFilter
    ? baselines.officialUrls.filter((entry) =>
        resolveOfficialUrlExams(entry).includes(examFilter)
      )
    : baselines.officialUrls;

  const scopedOfficialUrlSet = new Set<string>();
  for (const entry of scopedOfficialUrls) {
    scopedOfficialUrlSet.add(entry.sourceUrl);
    scopedOfficialUrlSet.add(entry.canonicalUrl);
  }

  const scopedManifests = examFilter
    ? baselines.llmsTxtManifests
        .map((m) => ({
          ...m,
          trackedUrls: m.trackedUrls.filter((u) => scopedOfficialUrlSet.has(u)),
        }))
        .filter((m) => m.trackedUrls.length > 0)
    : baselines.llmsTxtManifests;

  const allGuideBaselines = resolveExamGuideBaselines(baselines);
  const targetGuideBaselines = examFilter
    ? allGuideBaselines.filter((entry) => entry.exam === examFilter)
    : allGuideBaselines;

  const urlToExamDocSlugs = buildUrlToExamDocSlugsMap(scopedOfficialUrls);
  const textFetchCache = new Map<string, { status: number; body: string }>();
  const fetchTextCached = async (url: string): Promise<{ status: number; body: string }> => {
    const cached = textFetchCache.get(url);
    if (cached) return cached;
    const res = await fetcher.fetchText(url);
    textFetchCache.set(url, res);
    return res;
  };

  const driftedDocSlugs = new Set<string>();
  const affectedExamsSet = new Set<ExamCode>();
  const llmsTxtDrifts: LlmsTxtDriftItem[] = [];
  const urlDrifts: OfficialUrlDriftItem[] = [];
  const examGuidePdfDrifts: ExamGuidePdfDriftItem[] = [];
  let certificationPageError: string | null = null;

  const collectRefsForUrls = (urls: readonly string[]): ExamDocSlugRef[] => {
    const refs: ExamDocSlugRef[] = [];
    for (const u of urls) {
      for (const ref of urlToExamDocSlugs.get(u) ?? []) {
        if (!refs.some((r) => r.exam === ref.exam && r.docSlug === ref.docSlug)) {
          refs.push(ref);
        }
      }
    }
    return refs;
  };

  // 1. Check official llms.txt manifests
  for (const manifest of scopedManifests) {
    const res = await fetchTextCached(manifest.url);
    if (res.status < 200 || res.status >= 300) {
      const impactedRefs = collectRefsForUrls(manifest.trackedUrls);
      const impactedSlugs = Array.from(new Set(impactedRefs.map((r) => r.docSlug)));
      const exams = sortExamCodes(impactedRefs.map((r) => r.exam));
      for (const s of impactedSlugs) driftedDocSlugs.add(s);
      for (const e of exams) affectedExamsSet.add(e);
      llmsTxtDrifts.push({
        portal: manifest.portal,
        url: manifest.url,
        driftKind: 'http_error',
        httpStatus: res.status,
        expectedSha256: manifest.sha256,
        actualSha256: null,
        removedTrackedUrls: [...manifest.trackedUrls],
        addedUrls: [],
        impactedDocSlugs: impactedSlugs,
        ...(exams.length > 0 ? { exams } : {}),
        ...(impactedRefs.length > 0 ? { impactedRefs } : {}),
      });
      continue;
    }

    const actualHash = sha256Hex(res.body);
    const liveUrls = extractUrlsFromLlmsTxt(res.body);
    const trackedSet = new Set(manifest.trackedUrls);
    const removedTrackedUrls = manifest.trackedUrls.filter((u) => !liveUrls.has(u));
    const addedUrls = Array.from(liveUrls).filter((u) => !trackedSet.has(u)).sort();

    if (actualHash !== manifest.sha256 || removedTrackedUrls.length > 0) {
      const impactedRefs = collectRefsForUrls(removedTrackedUrls);
      const manifestRefs = collectRefsForUrls(manifest.trackedUrls);
      const impactedSlugs = Array.from(new Set(impactedRefs.map((r) => r.docSlug)));
      const exams = sortExamCodes(
        (impactedRefs.length > 0 ? impactedRefs : manifestRefs).map((r) => r.exam)
      );
      for (const s of impactedSlugs) driftedDocSlugs.add(s);
      for (const e of exams) affectedExamsSet.add(e);

      llmsTxtDrifts.push({
        portal: manifest.portal,
        url: manifest.url,
        driftKind: 'llms_txt_changed',
        httpStatus: res.status,
        expectedSha256: manifest.sha256,
        actualSha256: actualHash,
        removedTrackedUrls,
        addedUrls,
        impactedDocSlugs: impactedSlugs,
        ...(exams.length > 0 ? { exams } : {}),
        ...(impactedRefs.length > 0 ? { impactedRefs } : {}),
      });
    }
  }

  // 2. Check referenced official URLs (SHA-256), preserving every (exam, docSlug) pair
  for (const entry of scopedOfficialUrls) {
    const exams = examFilter
      ? [examFilter]
      : resolveOfficialUrlExams(entry);
    const res = await fetchTextCached(entry.sourceUrl);
    if (res.status < 200 || res.status >= 300) {
      driftedDocSlugs.add(entry.docSlug);
      for (const e of exams) affectedExamsSet.add(e);
      urlDrifts.push({
        docSlug: entry.docSlug,
        sourceUrl: entry.sourceUrl,
        canonicalUrl: entry.canonicalUrl,
        sourcePortal: entry.sourcePortal,
        driftKind: 'http_error',
        httpStatus: res.status,
        expectedSha256: entry.sha256,
        actualSha256: null,
        exams,
      });
      continue;
    }

    const actualHash = hashOfficialPage(entry.sourcePortal, res.body);
    if (actualHash !== entry.sha256) {
      driftedDocSlugs.add(entry.docSlug);
      for (const e of exams) affectedExamsSet.add(e);
      urlDrifts.push({
        docSlug: entry.docSlug,
        sourceUrl: entry.sourceUrl,
        canonicalUrl: entry.canonicalUrl,
        sourcePortal: entry.sourcePortal,
        driftKind: 'content_sha256_changed',
        httpStatus: res.status,
        expectedSha256: entry.sha256,
        actualSha256: actualHash,
        exams,
      });
    }
  }

  // 3. Check Exam Guide PDFs (via rendered #sj-cert-table when fetchCertificationPage is provided,
  //    or directly via baseline URL(s) for legacy offline test fetchers)
  const checkSinglePdfAgainstBaseline = async (
    guide: ExamGuidePdfBaselineEntry,
    liveUrl: string
  ) => {
    const urlMoved = liveUrl !== guide.url;
    const pdfRes = await fetcher.checkPdf(liveUrl);

    if (pdfRes.status < 200 || pdfRes.status >= 300) {
      const changedFields: ExamGuidePdfChangedField[] = urlMoved
        ? ['url', 'httpStatus']
        : ['httpStatus'];
      driftedDocSlugs.add(guide.docSlug);
      affectedExamsSet.add(guide.exam);
      examGuidePdfDrifts.push({
        exam: guide.exam,
        docSlug: guide.docSlug,
        url: liveUrl,
        baselineUrl: guide.url,
        liveUrl,
        driftKind: 'http_error',
        httpStatus: pdfRes.status,
        changedFields,
        baseline: {
          etag: guide.etag,
          lastModified: guide.lastModified,
          contentLength: guide.contentLength,
          sha256: guide.sha256 ?? null,
        },
        current: {
          etag: pdfRes.etag,
          lastModified: pdfRes.lastModified,
          contentLength: pdfRes.contentLength,
          sha256: pdfRes.sha256 ?? null,
        },
      });
      return;
    }

    const changedFields: ExamGuidePdfChangedField[] = [];
    if (urlMoved) {
      changedFields.push('url');
    }
    if (guide.etag !== null && pdfRes.etag !== null && guide.etag !== pdfRes.etag) {
      changedFields.push('etag');
    }
    if (
      guide.lastModified !== null &&
      pdfRes.lastModified !== null &&
      guide.lastModified !== pdfRes.lastModified
    ) {
      changedFields.push('lastModified');
    }
    if (
      guide.contentLength !== null &&
      pdfRes.contentLength !== null &&
      guide.contentLength !== pdfRes.contentLength
    ) {
      changedFields.push('contentLength');
    }
    if (guide.sha256 && pdfRes.sha256 && guide.sha256 !== pdfRes.sha256) {
      changedFields.push('sha256');
    }

    if (changedFields.length > 0) {
      driftedDocSlugs.add(guide.docSlug);
      affectedExamsSet.add(guide.exam);
      examGuidePdfDrifts.push({
        exam: guide.exam,
        docSlug: guide.docSlug,
        url: liveUrl,
        baselineUrl: guide.url,
        liveUrl,
        driftKind: 'exam_guide_pdf_changed',
        httpStatus: pdfRes.status,
        changedFields,
        baseline: {
          etag: guide.etag,
          lastModified: guide.lastModified,
          contentLength: guide.contentLength,
          sha256: guide.sha256 ?? null,
        },
        current: {
          etag: pdfRes.etag,
          lastModified: pdfRes.lastModified,
          contentLength: pdfRes.contentLength,
          sha256: pdfRes.sha256 ?? null,
        },
      });
    }
  };

  if (targetGuideBaselines.length > 0) {
    if (fetcher.fetchCertificationPage) {
      const pageRes = await fetcher.fetchCertificationPage(certificationPageUrl);
      const isHttpOk = pageRes.status >= 200 && pageRes.status < 300;
      const parsed = pageRes.html
        ? parseExamGuideLinksFromCertificationHtml(
            pageRes.html,
            pageRes.url ?? certificationPageUrl
          )
        : null;

      if (!isHttpOk || !parsed || !parsed.tableFound) {
        const errMsg =
          pageRes.error ??
          parsed?.error ??
          `Certification page returned HTTP ${pageRes.status}`;
        certificationPageError = errMsg;
        for (const guide of targetGuideBaselines) {
          driftedDocSlugs.add(guide.docSlug);
          affectedExamsSet.add(guide.exam);
          examGuidePdfDrifts.push({
            exam: guide.exam,
            docSlug: guide.docSlug,
            url: guide.url,
            baselineUrl: guide.url,
            liveUrl: null,
            driftKind: 'page_error',
            httpStatus: pageRes.status,
            changedFields: isHttpOk
              ? ['certificationPage']
              : ['certificationPage', 'httpStatus'],
            errorDetail: errMsg,
            baseline: {
              etag: guide.etag,
              lastModified: guide.lastModified,
              contentLength: guide.contentLength,
              sha256: guide.sha256 ?? null,
            },
            current: {
              etag: null,
              lastModified: null,
              contentLength: null,
              sha256: null,
            },
          });
        }
      } else {
        if (pageRes.error) {
          certificationPageError = pageRes.error;
        }
        for (const guide of targetGuideBaselines) {
          const liveEntry = parsed.guides[guide.exam as ProductionExamCode];
          if (!liveEntry) {
            const detail = `Missing tracked English row for ${guide.exam} in #sj-cert-table`;
            driftedDocSlugs.add(guide.docSlug);
            affectedExamsSet.add(guide.exam);
            examGuidePdfDrifts.push({
              exam: guide.exam,
              docSlug: guide.docSlug,
              url: guide.url,
              baselineUrl: guide.url,
              liveUrl: null,
              driftKind: 'missing_row',
              httpStatus: pageRes.status,
              changedFields: ['certificationPage'],
              errorDetail: detail,
              baseline: {
                etag: guide.etag,
                lastModified: guide.lastModified,
                contentLength: guide.contentLength,
                sha256: guide.sha256 ?? null,
              },
              current: {
                etag: null,
                lastModified: null,
                contentLength: null,
                sha256: null,
              },
            });
            continue;
          }

          if (liveEntry.isStale) {
            const detail = `Stale ${STALE_EXAM_GUIDE_HOST_FRAGMENT} link for ${guide.exam} (#sj-cert-table hydration incomplete)`;
            driftedDocSlugs.add(guide.docSlug);
            affectedExamsSet.add(guide.exam);
            examGuidePdfDrifts.push({
              exam: guide.exam,
              docSlug: guide.docSlug,
              url: liveEntry.url,
              baselineUrl: guide.url,
              liveUrl: liveEntry.url,
              driftKind: 'stale_link',
              httpStatus: pageRes.status,
              changedFields: ['certificationPage', 'url'],
              errorDetail: detail,
              baseline: {
                etag: guide.etag,
                lastModified: guide.lastModified,
                contentLength: guide.contentLength,
                sha256: guide.sha256 ?? null,
              },
              current: {
                etag: null,
                lastModified: null,
                contentLength: null,
                sha256: null,
              },
            });
            continue;
          }

          await checkSinglePdfAgainstBaseline(guide, liveEntry.url);
        }
      }
    } else {
      for (const guide of targetGuideBaselines) {
        await checkSinglePdfAgainstBaseline(guide, guide.url);
      }
    }
  }

  const examGuidePdfDrift =
    examGuidePdfDrifts.find((d) => d.exam === 'ccar-f') ?? examGuidePdfDrifts[0] ?? null;

  const hasDrift =
    llmsTxtDrifts.length > 0 ||
    urlDrifts.length > 0 ||
    examGuidePdfDrifts.length > 0 ||
    certificationPageError !== null;

  // 4. Query Postgres across every eligible active release to map drifted official refs
  const aggregatedImpact: DriftMonitorReport['impacted'] = {
    lessons: [],
    topicTests: [],
    mockExams: [],
    guideDifferences: [],
  };

  if (options.db && targetReleases.length > 0 && hasDrift) {
    for (const rel of targetReleases) {
      const pgImpact = await lookupImpactedContentInPostgres(
        options.db,
        driftedDocSlugs,
        rel.contentReleaseId,
        {
          publicSafeOnly: isPublicMode,
          examCode: rel.examCode,
          guideDifferencesPath: options.guideDifferencesPath,
          urlDrifts,
        }
      );
      aggregatedImpact.lessons.push(...pgImpact.impacted.lessons);
      aggregatedImpact.topicTests.push(...pgImpact.impacted.topicTests);
      aggregatedImpact.mockExams.push(...pgImpact.impacted.mockExams);
      aggregatedImpact.guideDifferences.push(...pgImpact.impacted.guideDifferences);

      if (
        pgImpact.impacted.lessons.length > 0 ||
        pgImpact.impacted.topicTests.length > 0 ||
        pgImpact.impacted.mockExams.length > 0 ||
        pgImpact.impacted.guideDifferences.length > 0
      ) {
        affectedExamsSet.add(rel.examCode);
      }
    }
  } else if (!options.db && hasDrift) {
    // Offline fallback without DB (used by unit tests passing guideDifferencesPath directly)
    const fallbackExam: ExamCode | undefined = examFilter ?? 'ccar-f';
    const allGuideDifferences = await loadGuideDifferencesForDrift(
      undefined,
      null,
      options.guideDifferencesPath,
      fallbackExam
    );
    const matched = matchImpactedGuideDifferences(
      allGuideDifferences,
      driftedDocSlugs,
      urlDrifts
    );
    aggregatedImpact.guideDifferences.push(...matched);
    for (const gd of matched) {
      if (gd.examCode) affectedExamsSet.add(gd.examCode);
    }
  }

  const primaryRelease =
    targetReleases.find((r) => r.examCode === 'ccar-f') ?? targetReleases[0] ?? null;

  const activeRelease = primaryRelease
    ? {
        contentReleaseId: primaryRelease.contentReleaseId,
        pineconeNamespace: primaryRelease.pineconeNamespace,
        examCode: primaryRelease.examCode,
      }
    : null;

  const effectiveExamFilter =
    examFilter ?? (options.releaseId && primaryRelease ? primaryRelease.examCode : null);

  const affectedExams = sortExamCodes(affectedExamsSet);

  const report: DriftMonitorReport = {
    checkedAt: new Date().toISOString(),
    baselineVersion: baselines.baselineVersion,
    examFilter: effectiveExamFilter,
    activeRelease,
    activeReleases: targetReleases,
    affectedExams,
    hasDrift,
    driftedDocSlugs: Array.from(driftedDocSlugs).sort(),
    llmsTxtDrifts,
    urlDrifts,
    examGuidePdfDrift,
    examGuidePdfDrifts,
    certificationPageError,
    impacted: aggregatedImpact,
    issuePayload: null,
    createdIssue: null,
  };

  if (hasDrift) {
    const issuePayload = formatDriftErrataIssue(report, isPublicMode);
    report.issuePayload = issuePayload;

    if (options.createIssue) {
      const creator = options.issueCreator ?? createGithubIssueViaGhCli;
      report.createdIssue = await creator(issuePayload);
    }
  }

  return report;
}

export interface RunDriftMonitorCliDeps {
  fetcher?: DriftHttpFetcher;
  issueCreator?: DriftIssueCreator;
  db?: DbQueryable;
}

/**
 * CLI runner for `scripts/drift-monitor.ts`.
 * Defaults to dry-run (`createIssue: false`); pass `--create-issue` to open a GitHub errata issue.
 */
export async function runDriftMonitorCli(
  argv: ReadonlyArray<string>,
  deps?: RunDriftMonitorCliDeps
): Promise<{ exitCode: number; report: DriftMonitorReport; markdown: string }> {
  let baselinesPath: string = DEFAULT_DRIFT_BASELINES_PATH;
  let exam: string | undefined;
  let releaseId: string | undefined;
  let databaseUrl: string | undefined =
    process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL;
  let createIssue = false;
  let publicSafeOnly = false;
  let failOnDrift = false;
  let outJsonPath: string | undefined;
  let outMdPath: string | undefined;

  const takeValue = (flag: string, idx: number): string => {
    const next = argv[idx];
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`Missing value for flag ${flag}`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--baselines') {
      baselinesPath = path.resolve(process.cwd(), takeValue('--baselines', ++i));
    } else if (arg.startsWith('--baselines=')) {
      baselinesPath = path.resolve(process.cwd(), arg.slice('--baselines='.length));
    } else if (arg === '--exam') {
      exam = takeValue('--exam', ++i);
    } else if (arg.startsWith('--exam=')) {
      exam = arg.slice('--exam='.length);
    } else if (arg === '--release-id') {
      releaseId = takeValue('--release-id', ++i);
    } else if (arg.startsWith('--release-id=')) {
      releaseId = arg.slice('--release-id='.length);
    } else if (arg === '--database-url') {
      databaseUrl = takeValue('--database-url', ++i);
    } else if (arg.startsWith('--database-url=')) {
      databaseUrl = arg.slice('--database-url='.length);
    } else if (arg === '--create-issue') {
      createIssue = true;
    } else if (arg === '--public-safe-only') {
      publicSafeOnly = true;
    } else if (arg === '--fail-on-drift') {
      failOnDrift = true;
    } else if (arg === '--out-json') {
      outJsonPath = takeValue('--out-json', ++i);
    } else if (arg.startsWith('--out-json=')) {
      outJsonPath = arg.slice('--out-json='.length);
    } else if (arg === '--out-md') {
      outMdPath = takeValue('--out-md', ++i);
    } else if (arg.startsWith('--out-md=')) {
      outMdPath = arg.slice('--out-md='.length);
    } else if (arg === '--help' || arg === '-h') {
      throw new Error(
        'Usage: tsx scripts/drift-monitor.ts [--baselines <path>] [--exam <code>] [--release-id <id>] [--database-url <url>] [--create-issue] [--public-safe-only] [--fail-on-drift] [--out-json <path>] [--out-md <path>]'
      );
    } else {
      throw new Error(`Unknown flag "${arg}"`);
    }
  }

  if (exam && releaseId) {
    throw new Error('Cannot combine --exam and --release-id; pass one or the other.');
  }
  if (exam) {
    normalizeExamCode(exam);
  }
  if (publicSafeOnly && outJsonPath) {
    throw new Error('The public drift monitor emits only a Markdown report.');
  }
  if (publicSafeOnly && !deps?.db && !databaseUrl) {
    throw new Error('The public drift monitor requires a read-only database connection.');
  }

  let ownPool: Pool | null = null;
  let db: DbQueryable | undefined = deps?.db;
  if (!db && databaseUrl) {
    ownPool = new Pool({ connectionString: databaseUrl });
    db = ownPool;
  }

  try {
    const report = await runDriftMonitor({
      baselinesPath,
      exam,
      releaseId,
      db,
      fetcher: deps?.fetcher,
      createIssue,
      publicSafeOnly,
      issueCreator: deps?.issueCreator,
    });

    const activeReleaseSummary =
      report.activeReleases && report.activeReleases.length > 0
        ? report.activeReleases
            .map((r) => `\`${r.examCode}\` -> \`${r.contentReleaseId}\``)
            .join(', ')
        : '_none_';

    const markdown =
      report.issuePayload?.body ??
      [
        '## Weekly Official-Source Drift Report',
        '',
        `- **Checked At:** ${report.checkedAt}`,
        `- **Baseline Version:** \`${report.baselineVersion}\``,
        `- **Exam Scope:** ${
          report.examFilter
            ? formatExamTag(report.examFilter)
            : 'All tracked exams (`ccar-f`, `ccdv-f`, `ccar-p`, `ccdv-p`)'
        }`,
        `- **Active Content Release(s):** ${activeReleaseSummary}`,
        '- **Status:** No upstream drift detected.',
        '',
      ].join('\n');

    if (outJsonPath) {
      const resolved = path.resolve(process.cwd(), outJsonPath);
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      await fs.writeFile(resolved, JSON.stringify(report, null, 2), 'utf8');
    }
    if (outMdPath) {
      const resolved = path.resolve(process.cwd(), outMdPath);
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      await fs.writeFile(resolved, markdown, 'utf8');
    }

    return {
      exitCode: failOnDrift && report.hasDrift ? 1 : 0,
      report,
      markdown,
    };
  } finally {
    if (ownPool) {
      await ownPool.end();
    }
  }
}
