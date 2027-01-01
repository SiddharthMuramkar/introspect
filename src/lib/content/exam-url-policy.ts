import {
  defaultGuideVersionForExam,
  getExamContract,
  hasExamContract,
  type ExamContract,
  type ExamExcludedUrlSubtreeRule,
} from './exam-contracts';
import { normalizeExamCode, type ExamCode } from './exam-registry';
import {
  APPROVED_EXTERNAL_SOURCES,
  AUTHORED_CONTENT_FORBIDDEN_RULE,
  CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL,
  CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL,
  CCAR_P_LINK_ONLY_SOURCES,
  CCAR_P_EXAM_GUIDE_PDF_URL,
  CCDV_F_EXAM_GUIDE_PDF_URL,
  CCDV_P_EXAM_GUIDE_PDF_URL,
  DEMO_F_EXAM_GUIDE_PDF_URL,
  EXAM_GUIDE_PDF_URLS_BY_EXAM,
  PRODUCTION_EXAM_GUIDE_PDF_URLS,
  getExactOfficialPage,
  isHelpCenterArticleUrl,
  isTestGuideUrlGateEnabled,
  type ExternalSourceAttribution,
  type GuideUrlGateEnv,
  type OutOfScopeSubtreeRule,
} from '@/lib/lesson/official-urls';

/**
 * Server-only Part 2 per-exam URL policy (amends ADR-0002, #211).
 *
 * Separates two distinct server-side policies on top of the client-safe Part 1 outer allowlist:
 * 1. **Indexed-corpus rule** (`isAllowedIndexedCorpusUrl`): accepts ONLY the exam's own guide PDF
 *    URL(s) and non-`linkOnly` entries on its `corpusManifest`; rejects `linkOnly: true` pages
 *    (Google SRE, Azure), unmanifested external/Anthropic/MCP pages, and all other exams' guides.
 * 2. **Reference-link rule** (`isAllowedReferenceUrl`): applies Part 1 minus the exam's contract
 *    off-limits subtree exclusions and all other exams' guide PDFs; for `ccar-f`, explicitly
 *    rejects all approved outside pages and all five previously-leaking platform URLs while
 *    keeping untouched non-manifest Anthropic/MCP links valid so #203 hashes stay unchanged.
 *
 * SERVER-ONLY MODULE: Do NOT import from any `'use client'` file or `official-urls.ts`.
 * Never uses Next.js's `server-only` package so `tsx`-executed CLI scripts run cleanly.
 */

export {
  CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL,
  CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL,
  CCAR_P_EXAM_GUIDE_PDF_URL,
  CCDV_F_EXAM_GUIDE_PDF_URL,
  CCDV_P_EXAM_GUIDE_PDF_URL,
  DEMO_F_EXAM_GUIDE_PDF_URL,
  EXAM_GUIDE_PDF_URLS_BY_EXAM,
  PRODUCTION_EXAM_GUIDE_PDF_URLS,
  isTestGuideUrlGateEnabled,
};

export type ApprovedExternalPageEntry = ExternalSourceAttribution;

/**
 * Exact approved third-party pages (never whole third-party hosts), re-exported from
 * Part 1's single-source-of-truth client-safe attribution registry (`official-urls.ts`).
 */
export const POLICY_APPROVED_EXTERNAL_PAGES: readonly ApprovedExternalPageEntry[] = [
  ...APPROVED_EXTERNAL_SOURCES,
  ...CCAR_P_LINK_ONLY_SOURCES,
];

const GUIDE_OWNER_BY_EXACT_URL: ReadonlyMap<string, ExamCode> = new Map(
  (Object.entries(EXAM_GUIDE_PDF_URLS_BY_EXAM) as Array<[ExamCode, readonly string[]]>).flatMap(
    ([examCode, urls]) => urls.map((url) => [url, examCode] as const)
  )
);

const CCAR_P_LINK_ONLY_URLS: ReadonlySet<string> = new Set(
  CCAR_P_LINK_ONLY_SOURCES.map((entry) => entry.url)
);

/**
 * The Exams that may link to `CCAR_P_LINK_ONLY_SOURCES` (#255). Developer – Professional is here only
 * because it shares two Lessons of Architect – Professional, and the copies keep their links.
 */
const CCAR_P_LINK_ONLY_EXAMS: ReadonlySet<ExamCode> = new Set<ExamCode>(['ccar-p', 'ccdv-p']);

const APPROVED_EXTERNAL_BY_URL: ReadonlyMap<string, ApprovedExternalPageEntry> = new Map(
  POLICY_APPROVED_EXTERNAL_PAGES.map((entry) => [entry.url, entry])
);

/**
 * Five previously-leaking platform URLs explicitly forbidden for `ccar-f` under BOTH
 * Indexed-corpus and Reference-link Part 2 rules (#211).
 */
export const CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS = [
  'https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock',
  'https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry',
  'https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud',
  'https://platform.claude.com/docs/en/manage-claude/oauth-apps',
  'https://platform.claude.com/docs/en/build-with-claude/api-and-data-retention',
] as const;

const CCAR_F_FORBIDDEN_PLATFORM_PATHS: readonly string[] =
  CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS.map((u) => new URL(u).pathname.toLowerCase());

/**
 * Minimal structural doc entry accepted by Part 2 URL policy checks (compatible with
 * `CuratedDocEntry` and lightweight synthetic test manifests).
 */
export interface PolicyManifestEntry {
  readonly docSlug: string;
  readonly docTitle?: string;
  readonly sourceUrl: string;
  readonly canonicalUrl: string;
  readonly kind: 'markdown' | 'html_article' | 'exam_guide_pdf';
  readonly linkOnly?: boolean;
}

/**
 * Concrete 7-entry manifest for test-only `('demo-f', '1.0')` (#211 Comment 1 §6).
 * Matches `getExamContract('demo-f', '1.0').corpusManifest`.
 */
export const DEMO_F_DEFAULT_POLICY_MANIFEST: readonly PolicyManifestEntry[] = [
  {
    docSlug: 'exam-guide/demo-f-v1.0',
    docTitle: 'Claude Certified Demo – Foundations Exam Guide (v1.0)',
    sourceUrl: DEMO_F_EXAM_GUIDE_PDF_URL,
    canonicalUrl: DEMO_F_EXAM_GUIDE_PDF_URL,
    kind: 'exam_guide_pdf',
  },
  {
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/overview',
    docTitle: 'Claude Agent SDK — Overview',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/overview.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/overview',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/building-effective-agents',
    docTitle: 'Anthropic Research — Building Effective Agents',
    sourceUrl: 'https://www.anthropic.com/research/building-effective-agents',
    canonicalUrl: 'https://www.anthropic.com/research/building-effective-agents',
    kind: 'html_article',
  },
  {
    docSlug: 'platform/handle-tool-calls',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/how-tool-use-works',
    docTitle: 'Claude API — How to Implement Tool Use',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
    kind: 'markdown',
  },
] as const;

const MAX_PERCENT_DECODE_PASSES = 4;
const UNSAFE_DECODED_PATH_CHAR_RE = /[\s\p{Cc}\\?#]/u;
const PDF_PAGE_HASH_RE = /^#page=[1-9]\d*$/;
const SAFE_HASH_RE = /^#[^\s\p{Cc}]+$/u;

function decodePercentEncoding(input: string): { decoded: string; complete: boolean } {
  let decoded = input;
  try {
    for (let pass = 0; pass < MAX_PERCENT_DECODE_PASSES; pass += 1) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) return { decoded, complete: true };
      decoded = next;
    }
  } catch {
    return { decoded, complete: false };
  }
  return { decoded, complete: !decoded.includes('%') };
}

/**
 * Widened test-adapter gate matching #210/#211: active only when
 * `(NODE_ENV === 'test' || INTROSPECT_TEST_ADAPTERS === '1')` and NEVER in production/preview.
 */
export function isDemoGuideUrlGateEnabled(env?: GuideUrlGateEnv): boolean {
  return isTestGuideUrlGateEnabled(env);
}

function parseStrictHttpsUrl(rawUrl: string | null | undefined): {
  parsed: URL;
  baseUrl: string;
  decodedPath: string;
} | null {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port) return null;

  const { decoded, complete } = decodePercentEncoding(parsed.pathname);
  if (!complete || UNSAFE_DECODED_PATH_CHAR_RE.test(decoded)) {
    return null;
  }

  return {
    parsed,
    baseUrl: `${parsed.origin}${parsed.pathname}`,
    decodedPath: decoded,
  };
}

function isAnthropicOrMcpHostPath(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;
  if (host === 'code.claude.com') return true;
  if (host === 'platform.claude.com') return true;
  if (host === 'modelcontextprotocol.io') return true;
  if (
    host === 'www.anthropic.com' &&
    (pathname === '/research' || pathname.startsWith('/research/'))
  ) {
    return true;
  }
  if (
    host === 'claude.com' &&
    (pathname === '/resources/articles' || pathname.startsWith('/resources/articles/'))
  ) {
    return true;
  }
  return isHelpCenterArticleUrl(parsed);
}

function matchesAnySubtreeRule(
  rawUrl: string,
  pathname: string,
  decodedPath: string,
  rules: ReadonlyArray<
    Pick<OutOfScopeSubtreeRule | ExamExcludedUrlSubtreeRule, 'ruleId' | 'pattern'>
  >,
  docSlug?: string
): { excluded: boolean; ruleId?: string } {
  const decodedSlug = docSlug ? decodePercentEncoding(docSlug).decoded : undefined;
  for (const rule of rules) {
    if (rule.pattern.test(pathname) || rule.pattern.test(decodedPath)) {
      return { excluded: true, ruleId: rule.ruleId };
    }
    if (
      (docSlug && rule.pattern.test(docSlug)) ||
      (decodedSlug && rule.pattern.test(decodedSlug))
    ) {
      return { excluded: true, ruleId: rule.ruleId };
    }
    if (rule.ruleId === 'authored_content_forbidden' && rule.pattern.test(rawUrl)) {
      return { excluded: true, ruleId: rule.ruleId };
    }
  }
  return { excluded: false };
}

function isAuthoredContentSlug(docSlug: string): boolean {
  return [docSlug, decodePercentEncoding(docSlug).decoded].some((slug) =>
    AUTHORED_CONTENT_FORBIDDEN_RULE.pattern.test(slug)
  );
}

function isCcarFExplicitlyForbiddenPlatformPath(parsed: URL, decodedPath: string): boolean {
  if (parsed.hostname.toLowerCase() !== 'platform.claude.com') return false;
  const normalize = (p: string) =>
    p.toLowerCase().replace(/\/+$/, '').replace(/\.md$/, '');
  const rawNorm = normalize(parsed.pathname);
  const decodedNorm = normalize(decodedPath);
  for (const forbidden of CCAR_F_FORBIDDEN_PLATFORM_PATHS) {
    if (
      rawNorm === forbidden ||
      rawNorm.startsWith(`${forbidden}/`) ||
      decodedNorm === forbidden ||
      decodedNorm.startsWith(`${forbidden}/`)
    ) {
      return true;
    }
  }
  return false;
}

export type PolicyExamContractLike = Pick<
  ExamContract,
  'examCode' | 'guideVersion' | 'offLimitsPolicy'
> & {
  readonly corpusManifest?: ReadonlyArray<PolicyManifestEntry>;
};

function resolveOptionalContract(
  examCode: ExamCode,
  options?: {
    guideVersion?: string;
    contract?: PolicyExamContractLike | null;
  }
): PolicyExamContractLike | null {
  if (options?.contract) {
    return options.contract;
  }
  const version = options?.guideVersion?.trim() || defaultGuideVersionForExam(examCode);
  if (!version) return null;
  if (!hasExamContract(examCode, version)) return null;
  return getExamContract(examCode, version);
}

function resolvePolicyManifestForExam(
  examCode: ExamCode,
  options?: {
    guideVersion?: string;
    contract?: PolicyExamContractLike | null;
    manifest?: ReadonlyArray<PolicyManifestEntry>;
  }
): ReadonlyArray<PolicyManifestEntry> | null {
  if (options?.manifest !== undefined) {
    return options.manifest;
  }
  const contract = resolveOptionalContract(examCode, options);
  if (contract?.corpusManifest) {
    return contract.corpusManifest;
  }
  if (examCode === 'demo-f') {
    return DEMO_F_DEFAULT_POLICY_MANIFEST;
  }
  return null;
}

export interface ExamUrlPolicyOptions {
  /** Guide version for contract lookup (defaults to the exam's registered contract). */
  guideVersion?: string;
  /** Optional explicit contract override (used by validateCorpusManifest and synthetic exam tests). */
  contract?: PolicyExamContractLike | null;
  /** Optional synthetic/override manifest (used by tests and validateCorpusManifest). */
  manifest?: ReadonlyArray<PolicyManifestEntry>;
  /** Optional docSlug being validated alongside the URL (for subtree / authored-content checks). */
  docSlug?: string;
  /** Optional env override for deterministic testing of the demo-f test-adapter gate. */
  env?: GuideUrlGateEnv;
}

export interface ExamUrlPolicyResult {
  allowed: boolean;
  reason?: string;
  ruleId?: string;
}

function checkPart1OuterGate(
  rawUrl: string | null | undefined,
  examCode: ExamCode,
  env?: GuideUrlGateEnv
):
  | {
      ok: true;
      parsed: URL;
      baseUrl: string;
      decodedPath: string;
      guideOwner: ExamCode | null;
      externalEntry: ApprovedExternalPageEntry | null;
    }
  | { ok: false; reason: string; ruleId?: string } {
  const parsedInfo = parseStrictHttpsUrl(rawUrl);
  if (!parsedInfo) {
    return {
      ok: false,
      reason: 'URL is empty, malformed, non-HTTPS, or has unsafe percent-encoding',
    };
  }
  const { parsed, baseUrl, decodedPath } = parsedInfo;

  // Single Anthropic pages that only the listed exams may use
  const isExactPageOfExam = getExactOfficialPage(parsed)?.examCodes.includes(examCode) ?? false;

  // Site-wide authored_content_forbidden applies everywhere, except to an exact page of this exam
  const authoredCheck = matchesAnySubtreeRule(rawUrl!, parsed.pathname, decodedPath, [
    AUTHORED_CONTENT_FORBIDDEN_RULE,
  ]);
  if (authoredCheck.excluded && !isExactPageOfExam) {
    return {
      ok: false,
      ruleId: authoredCheck.ruleId,
      reason: 'URL targets forbidden app-authored content path',
    };
  }

  // 1. Exact exam-guide PDF URLs (5 production + test-gated demo-f)
  const guideOwner = GUIDE_OWNER_BY_EXACT_URL.get(baseUrl) ?? null;
  if (guideOwner !== null) {
    if (guideOwner === 'demo-f' && !isTestGuideUrlGateEnabled(env)) {
      return {
        ok: false,
        reason: 'Test-only demo-f guide URL is disallowed outside test environments',
      };
    }
    if (parsed.search !== '') {
      return { ok: false, reason: 'Exam guide PDF URLs must not include query parameters' };
    }
    if (parsed.hash !== '' && !PDF_PAGE_HASH_RE.test(parsed.hash)) {
      return { ok: false, reason: 'Exam guide PDF URLs accept only 1-indexed #page=N anchors' };
    }
    return { ok: true, parsed, baseUrl, decodedPath, guideOwner, externalEntry: null };
  }

  // 2. Exact approved outside pages (never whole third-party hosts)
  const externalEntry = APPROVED_EXTERNAL_BY_URL.get(baseUrl) ?? null;
  if (externalEntry !== null) {
    if (parsed.search !== '') {
      return { ok: false, reason: 'Approved external URLs must not include query parameters' };
    }
    if (externalEntry.isPdf) {
      if (parsed.hash !== '' && !PDF_PAGE_HASH_RE.test(parsed.hash)) {
        return {
          ok: false,
          reason: 'Approved external PDF URLs accept only 1-indexed #page=N anchors',
        };
      }
    } else if (parsed.hash !== '' && !SAFE_HASH_RE.test(parsed.hash)) {
      return { ok: false, reason: 'URL fragment contains unsafe characters' };
    }
    return { ok: true, parsed, baseUrl, decodedPath, guideOwner: null, externalEntry };
  }

  // 3. Official Anthropic / MCP hosts and paths, and this exam's exact pages
  if (isExactPageOfExam || isAnthropicOrMcpHostPath(parsed)) {
    if (parsed.hash !== '' && !SAFE_HASH_RE.test(parsed.hash)) {
      return { ok: false, reason: 'URL fragment contains unsafe characters' };
    }
    return { ok: true, parsed, baseUrl, decodedPath, guideOwner: null, externalEntry: null };
  }

  return {
    ok: false,
    reason: `URL "${rawUrl}" is not on the approved official or external allowlist`,
  };
}

/**
 * Evaluates Part 2 **Indexed-corpus rule** for `examCode`:
 * - Accepts ONLY the exam's own guide PDF URL(s) and non-`linkOnly` entries on its `corpusManifest`.
 * - Rejects `linkOnly: true` pages (Google SRE, Azure), unmanifested external pages,
 *   unmanifested Anthropic/MCP pages, all other exams' guide PDFs, contract off-limits subtrees,
 *   and `ccar-f`'s five explicitly-forbidden platform URLs.
 *
 * Throws `UnknownExamCodeError` on unknown `examCode` (never falls back to `ccar-f`).
 */
export function evaluateIndexedCorpusUrl(
  rawUrl: string | null | undefined,
  examCode: string,
  options?: ExamUrlPolicyOptions
): ExamUrlPolicyResult {
  const normalizedExam = normalizeExamCode(examCode);

  const part1 = checkPart1OuterGate(rawUrl, normalizedExam, options?.env);
  if (!part1.ok) {
    return { allowed: false, reason: part1.reason, ruleId: part1.ruleId };
  }

  if (options?.docSlug && isAuthoredContentSlug(options.docSlug)) {
    return {
      allowed: false,
      ruleId: AUTHORED_CONTENT_FORBIDDEN_RULE.ruleId,
      reason: `docSlug "${options.docSlug}" targets forbidden authored content path`,
    };
  }

  const contract = resolveOptionalContract(normalizedExam, options);

  // Guide PDF isolation: reject other exams' guide PDFs immediately
  if (part1.guideOwner !== null) {
    if (part1.guideOwner !== normalizedExam) {
      return {
        allowed: false,
        reason: `Exam guide PDF belongs to "${part1.guideOwner}", not "${normalizedExam}"`,
      };
    }
    if (options?.docSlug && contract && contract.offLimitsPolicy.excludedUrlSubtreeRules.length > 0) {
      const slugSubtree = matchesAnySubtreeRule(
        rawUrl!,
        part1.parsed.pathname,
        part1.decodedPath,
        contract.offLimitsPolicy.excludedUrlSubtreeRules,
        options.docSlug
      );
      if (slugSubtree.excluded) {
        return {
          allowed: false,
          ruleId: slugSubtree.ruleId,
          reason: `docSlug "${options.docSlug}" matches excluded subtree rule "${slugSubtree.ruleId}" for exam "${normalizedExam}"`,
        };
      }
    }
    // Own guide PDF is allowed unless explicitly marked linkOnly: true on the active manifest
    const manifest = resolvePolicyManifestForExam(normalizedExam, options);
    const matchedGuideEntry = manifest?.find(
      (entry) => entry.canonicalUrl === part1.baseUrl || entry.sourceUrl === part1.baseUrl
    );
    if (matchedGuideEntry?.linkOnly === true) {
      return {
        allowed: false,
        reason: `Manifest entry "${matchedGuideEntry.docSlug}" is marked linkOnly: true and cannot be indexed`,
      };
    }
    return { allowed: true };
  }

  // Link-only approved external pages (Google SRE, Azure) are ALWAYS refused for excerpt ingestion
  if (part1.externalEntry?.linkOnly) {
    return {
      allowed: false,
      reason: `External page "${part1.baseUrl}" is link-only and cannot be indexed`,
    };
  }

  // ccar-f explicitly rejects ALL approved external pages and all 5 leaking platform URLs
  if (normalizedExam === 'ccar-f') {
    if (part1.externalEntry !== null) {
      return {
        allowed: false,
        reason: `External page "${part1.baseUrl}" is disallowed for ccar-f`,
      };
    }
    if (isHelpCenterArticleUrl(part1.parsed)) {
      return {
        allowed: false,
        reason: `Help Center article "${part1.baseUrl}" is disallowed for ccar-f`,
      };
    }
    if (isCcarFExplicitlyForbiddenPlatformPath(part1.parsed, part1.decodedPath)) {
      return {
        allowed: false,
        reason: `Platform URL "${part1.baseUrl}" is explicitly out of scope for ccar-f`,
      };
    }
  }

  // Enforce contract off-limits subtree exclusions when a contract exists
  if (contract && contract.offLimitsPolicy.excludedUrlSubtreeRules.length > 0) {
    const subtree = matchesAnySubtreeRule(
      rawUrl!,
      part1.parsed.pathname,
      part1.decodedPath,
      contract.offLimitsPolicy.excludedUrlSubtreeRules,
      options?.docSlug
    );
    if (subtree.excluded) {
      return {
        allowed: false,
        ruleId: subtree.ruleId,
        reason: `URL matches excluded subtree rule "${subtree.ruleId}" for exam "${normalizedExam}"`,
      };
    }
  }

  // Require an exact match against a non-linkOnly entry on this exam's corpusManifest
  const manifest = resolvePolicyManifestForExam(normalizedExam, options);
  if (!manifest || manifest.length === 0) {
    return {
      allowed: false,
      reason: `No corpusManifest registered for exam "${normalizedExam}"`,
    };
  }

  if (part1.parsed.search !== '') {
    return {
      allowed: false,
      reason: 'Indexed corpus URLs must not include query parameters',
    };
  }

  const matchedEntry = manifest.find(
    (entry) => entry.canonicalUrl === part1.baseUrl || entry.sourceUrl === part1.baseUrl
  );
  if (!matchedEntry) {
    return {
      allowed: false,
      reason: `URL "${part1.baseUrl}" is not listed on exam "${normalizedExam}" corpusManifest`,
    };
  }
  if (matchedEntry.linkOnly === true) {
    return {
      allowed: false,
      reason: `Manifest entry "${matchedEntry.docSlug}" is marked linkOnly: true and cannot be indexed`,
    };
  }

  // Reject hash on raw .md sourceUrl when it differs from canonicalUrl (sourceUrl is fetch-only)
  if (
    matchedEntry.sourceUrl !== matchedEntry.canonicalUrl &&
    part1.baseUrl === matchedEntry.sourceUrl &&
    part1.parsed.hash !== ''
  ) {
    return {
      allowed: false,
      reason: 'Fragment anchors are valid only on canonicalUrl, not markdown sourceUrl',
    };
  }

  return { allowed: true };
}

export function isAllowedIndexedCorpusUrl(
  rawUrl: string | null | undefined,
  examCode: string,
  options?: ExamUrlPolicyOptions
): boolean {
  return evaluateIndexedCorpusUrl(rawUrl, examCode, options).allowed;
}

/**
 * Evaluates Part 2 **Reference-link rule** for `examCode`:
 * - Applies Part 1 minus the exam's contract off-limits subtree exclusions (empty when
 *   validating a registered production exam without a contract yet under `--public-only`)
 *   and minus all other exams' guide PDFs.
 * - Accepts allowed Anthropic/MCP docs (including non-manifest pages) and approved outside
 *   pages (both indexable and `linkOnly: true`) on non-`ccar-f` exams.
 * - For `ccar-f`, explicitly rejects ALL approved outside pages, Help Center articles and all five previously-leaking
 *   platform URLs alongside contract off-limits subtrees and other exams' guides, while keeping
 *   untouched non-manifest Anthropic/MCP links valid so #203 hashes stay unchanged.
 *
 * Throws `UnknownExamCodeError` on unknown `examCode` (never falls back to `ccar-f`).
 */
export function evaluateReferenceUrl(
  rawUrl: string | null | undefined,
  examCode: string,
  options?: ExamUrlPolicyOptions
): ExamUrlPolicyResult {
  const normalizedExam = normalizeExamCode(examCode);

  const part1 = checkPart1OuterGate(rawUrl, normalizedExam, options?.env);
  if (!part1.ok) {
    return { allowed: false, reason: part1.reason, ruleId: part1.ruleId };
  }

  if (options?.docSlug && isAuthoredContentSlug(options.docSlug)) {
    return {
      allowed: false,
      ruleId: AUTHORED_CONTENT_FORBIDDEN_RULE.ruleId,
      reason: `docSlug "${options.docSlug}" targets forbidden authored content path`,
    };
  }

  const contract = resolveOptionalContract(normalizedExam, options);

  // Guide PDF isolation: reject any other exam's guide PDF
  if (part1.guideOwner !== null) {
    if (part1.guideOwner !== normalizedExam) {
      return {
        allowed: false,
        reason: `Exam guide PDF belongs to "${part1.guideOwner}", not "${normalizedExam}"`,
      };
    }
    if (options?.docSlug && contract && contract.offLimitsPolicy.excludedUrlSubtreeRules.length > 0) {
      const slugSubtree = matchesAnySubtreeRule(
        rawUrl!,
        part1.parsed.pathname,
        part1.decodedPath,
        contract.offLimitsPolicy.excludedUrlSubtreeRules,
        options.docSlug
      );
      if (slugSubtree.excluded) {
        return {
          allowed: false,
          ruleId: slugSubtree.ruleId,
          reason: `docSlug "${options.docSlug}" matches excluded subtree rule "${slugSubtree.ruleId}" for exam "${normalizedExam}"`,
        };
      }
    }
    return { allowed: true };
  }

  if (
    part1.externalEntry !== null &&
    CCAR_P_LINK_ONLY_URLS.has(part1.externalEntry.url) &&
    !CCAR_P_LINK_ONLY_EXAMS.has(normalizedExam)
  ) {
    return {
      allowed: false,
      reason: `Link-only page "${part1.baseUrl}" belongs to Architect – Professional, not "${normalizedExam}"`,
    };
  }

  // ccar-f tightening: reject all approved external pages and all 5 leaking platform URLs
  if (normalizedExam === 'ccar-f') {
    if (part1.externalEntry !== null) {
      return {
        allowed: false,
        reason: `External page "${part1.baseUrl}" is disallowed for ccar-f`,
      };
    }
    if (isHelpCenterArticleUrl(part1.parsed)) {
      return {
        allowed: false,
        reason: `Help Center article "${part1.baseUrl}" is disallowed for ccar-f`,
      };
    }
    if (isCcarFExplicitlyForbiddenPlatformPath(part1.parsed, part1.decodedPath)) {
      return {
        allowed: false,
        reason: `Platform URL "${part1.baseUrl}" is explicitly out of scope for ccar-f`,
      };
    }
  }

  // Contract off-limits subtree exclusions (empty for empty contracts or unregistered production exams)
  if (contract && contract.offLimitsPolicy.excludedUrlSubtreeRules.length > 0) {
    const subtree = matchesAnySubtreeRule(
      rawUrl!,
      part1.parsed.pathname,
      part1.decodedPath,
      contract.offLimitsPolicy.excludedUrlSubtreeRules,
      options?.docSlug
    );
    if (subtree.excluded) {
      return {
        allowed: false,
        ruleId: subtree.ruleId,
        reason: `URL matches excluded subtree rule "${subtree.ruleId}" for exam "${normalizedExam}"`,
      };
    }
  }

  return { allowed: true };
}

export function isAllowedReferenceUrl(
  rawUrl: string | null | undefined,
  examCode: string,
  options?: ExamUrlPolicyOptions
): boolean {
  return evaluateReferenceUrl(rawUrl, examCode, options).allowed;
}

/**
 * Resolves a manifest entry + optional section/page anchor (`ref_value` suffix after `#`)
 * to its canonical verified URL. Shared by `resolveVerifiedGradingSourceRefs` and the
 * `GRADED_SOURCE_REF_DISALLOWED` release gate so URL construction never drifts.
 */
export function buildCanonicalUrlForManifestRef(
  entry: Pick<PolicyManifestEntry, 'canonicalUrl' | 'kind'>,
  anchor: string | null | undefined
): string {
  const cleanAnchor = anchor?.trim() || null;
  if (entry.kind === 'exam_guide_pdf') {
    const pageMatch = cleanAnchor?.match(/^page[-=]([1-9]\d*)(?:$|[-_])/i);
    if (pageMatch) {
      return `${entry.canonicalUrl}#page=${pageMatch[1]}`;
    }
    return entry.canonicalUrl;
  }
  if (cleanAnchor) {
    return `${entry.canonicalUrl}#${cleanAnchor}`;
  }
  return entry.canonicalUrl;
}
