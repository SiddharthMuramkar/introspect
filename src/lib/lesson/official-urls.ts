export const EXAM_GUIDE_V1_2_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf' as const;

export const CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL = EXAM_GUIDE_V1_2_PDF_URL;

export const CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161298/Claude_Certified_Architect_-_Foundations_Exam_Guide_v1.2.pdf' as const;

export const CCDV_F_EXAM_GUIDE_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161303/Claude_Certified_Developer_-_Foundations_Exam_Guide_Updated_Dec_7.pdf' as const;

export const CCAR_P_EXAM_GUIDE_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161304/Claude_Certified_Architect_-_Professional_Exam_Guide_Updated_Dec_7.pdf' as const;

export const CCDV_P_EXAM_GUIDE_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161300/Claude_Certified_Developer-Professional_Exam_Guide.pdf' as const;

/**
 * Test-only synthetic `demo-f` Exam Guide PDF URL (#211).
 * Accepted in Part 1 ONLY under #210's test gate (`NODE_ENV === 'test'` or
 * `INTROSPECT_TEST_ADAPTERS === '1'`; strictly rejected in production and Vercel preview).
 */
export const DEMO_F_EXAM_GUIDE_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/9000000001/Claude_Certified_Demo_-_Foundations_Exam_Guide_v1.0.pdf' as const;

export type OfficialGuideExamCode = 'ccar-f' | 'ccdv-f' | 'ccar-p' | 'ccdv-p' | 'demo-f';

export const PRODUCTION_EXAM_GUIDE_PDF_URLS: Readonly<
  Record<Exclude<OfficialGuideExamCode, 'demo-f'>, readonly string[]>
> = {
  'ccar-f': [CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL, CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL],
  'ccdv-f': [CCDV_F_EXAM_GUIDE_PDF_URL],
  'ccar-p': [CCAR_P_EXAM_GUIDE_PDF_URL],
  'ccdv-p': [CCDV_P_EXAM_GUIDE_PDF_URL],
} as const;

export const EXAM_GUIDE_PDF_URLS_BY_EXAM: Readonly<
  Record<OfficialGuideExamCode, readonly string[]>
> = {
  ...PRODUCTION_EXAM_GUIDE_PDF_URLS,
  'demo-f': [DEMO_F_EXAM_GUIDE_PDF_URL],
} as const;

const GUIDE_OWNER_BY_EXACT_URL: ReadonlyMap<string, OfficialGuideExamCode> = new Map(
  (
    Object.entries(EXAM_GUIDE_PDF_URLS_BY_EXAM) as Array<[OfficialGuideExamCode, readonly string[]]>
  ).flatMap(([examCode, urls]) => urls.map((url) => [url, examCode] as const))
);

export interface GuideUrlGateEnv {
  NODE_ENV?: string;
  VERCEL_ENV?: string;
  INTROSPECT_TEST_ADAPTERS?: string;
}

/**
 * Widened test gate matching #210/#211: active ONLY when
 * `(NODE_ENV === 'test' || INTROSPECT_TEST_ADAPTERS === '1')` and NEVER when
 * `NODE_ENV === 'production'` or `VERCEL_ENV` is `'production'` or `'preview'`.
 */
export function isTestGuideUrlGateEnabled(env?: GuideUrlGateEnv): boolean {
  const nodeEnv =
    env !== undefined
      ? env.NODE_ENV
      : typeof process !== 'undefined'
        ? process.env.NODE_ENV
        : undefined;
  const vercelEnv =
    env !== undefined
      ? env.VERCEL_ENV
      : typeof process !== 'undefined'
        ? process.env.VERCEL_ENV
        : undefined;
  const testAdapters =
    env !== undefined
      ? env.INTROSPECT_TEST_ADAPTERS
      : typeof process !== 'undefined'
        ? process.env.INTROSPECT_TEST_ADAPTERS
        : undefined;

  if (nodeEnv === 'production' || vercelEnv === 'production' || vercelEnv === 'preview') {
    return false;
  }
  return nodeEnv === 'test' || testAdapters === '1';
}

export interface ExternalSourceAttribution {
  readonly url: string;
  readonly license: string;
  readonly credit: string;
  readonly licenseUrl?: string;
  readonly linkOnly: boolean;
  readonly isPdf?: boolean;
}

/**
 * Exact approved third-party reference pages and their public attribution metadata (#211).
 * Kept strictly zero-import in this shared module so `SourceCard` (client) and Part 2
 * server-only URL policy share one canonical exact-URL registry without browser bundle
 * leaks or database migrations. NEVER uses host or path wildcards.
 */
export const APPROVED_EXTERNAL_SOURCES: readonly ExternalSourceAttribution[] = [
  {
    url: 'https://genai.owasp.org/llm-top-10/',
    license: 'CC BY-SA 4.0',
    credit: 'OWASP GenAI Security Project',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    linkOnly: false,
  },
  {
    url: 'https://www.nist.gov/itl/ai-risk-management-framework',
    license: 'Public information',
    credit: 'National Institute of Standards and Technology (NIST)',
    licenseUrl: 'https://www.nist.gov/open/license',
    linkOnly: false,
  },
  {
    url: 'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf',
    license: 'Public information',
    credit: 'National Institute of Standards and Technology (NIST)',
    licenseUrl: 'https://www.nist.gov/open/license',
    linkOnly: false,
    isPdf: true,
  },
  {
    url: 'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf',
    license: 'Public information',
    credit: 'National Institute of Standards and Technology (NIST)',
    licenseUrl: 'https://www.nist.gov/open/license',
    linkOnly: false,
    isPdf: true,
  },
  {
    url: 'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html',
    license: 'CC BY-SA 4.0 (docs) / MIT-0 (code)',
    credit: 'Amazon Web Services',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    linkOnly: false,
  },
  {
    url: 'https://sre.google/sre-book/being-on-call/',
    license: 'CC BY-NC-ND 4.0',
    credit: 'Google SRE',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://sre.google/sre-book/effective-troubleshooting/',
    license: 'CC BY-NC-ND 4.0',
    credit: 'Google SRE',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://sre.google/sre-book/handling-overload/',
    license: 'CC BY-NC-ND 4.0',
    credit: 'Google SRE',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://sre.google/sre-book/monitoring-distributed-systems/',
    license: 'CC BY-NC-ND 4.0',
    credit: 'Google SRE',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://sre.google/sre-book/postmortem-culture/',
    license: 'CC BY-NC-ND 4.0',
    credit: 'Google SRE',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://sre.google/sre-book/service-level-objectives/',
    license: 'CC BY-NC-ND 4.0',
    credit: 'Google SRE',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://sre.google/workbook/alerting-on-slos/',
    license: 'CC BY-NC-ND 4.0',
    credit: 'Google SRE',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://sre.google/workbook/incident-response/',
    license: 'CC BY-NC-ND 4.0',
    credit: 'Google SRE',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
    license: 'Microsoft Learn Terms of Use',
    credit: 'Microsoft Learn',
    licenseUrl: 'https://learn.microsoft.com/en-us/legal/termsofuse',
    linkOnly: true,
  },
] as const;

/**
 * Link-only pages that Architect – Professional Lessons may name (#256): Anthropic Academy, Anthropic
 * engineering posts and other pages whose text may not be excerpted. Exact URLs, never whole sites.
 * A Topic ticket edits its own spot only. Two Topics that need one page write the same entry twice.
 */
export const CCAR_P_LINK_ONLY_SOURCES: readonly (ExternalSourceAttribution & {
  readonly linkOnly: true;
})[] = [
  // BEGIN Topic 1: ccarp-who-does-what (#257)
  {
    url: 'https://academy.claude.com/courses/ai-fluency-framework-foundations/project-planning-and-delegation',
    license: 'CC BY-NC-SA 4.0',
    credit: 'Rick Dakan, Joseph Feller, and Anthropic',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://academy.claude.com/courses/ai-fluency-framework-foundations/a-closer-look-at-delegation',
    license: 'CC BY-NC-SA 4.0',
    credit: 'Rick Dakan, Joseph Feller, and Anthropic',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://academy.claude.com/courses/ai-fluency-framework-foundations/the-4d-framework',
    license: 'CC BY-NC-SA 4.0',
    credit: 'Rick Dakan, Joseph Feller, and Anthropic',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    linkOnly: true,
  },
  {
    url: 'https://academy.claude.com/courses/building-effective-human-agent-teams/what-a-strong-team-looks-like',
    license: '© 2026 Anthropic PBC',
    credit: 'Claude Academy',
    linkOnly: true,
  },
  // END Topic 1: ccarp-who-does-what

  // BEGIN Topic 2: ccarp-stop-misuse (#258)
  // END Topic 2: ccarp-stop-misuse

  // BEGIN Topic 3: ccarp-test-before-launch (#259)
  {
    url: 'https://scikit-learn.org/stable/modules/generated/sklearn.metrics.cohen_kappa_score.html',
    license: 'BSD 3-Clause License',
    credit: 'scikit-learn developers',
    licenseUrl: 'https://github.com/scikit-learn/scikit-learn/blob/main/COPYING',
    linkOnly: true,
  },
  // END Topic 3: ccarp-test-before-launch

  // BEGIN Topic 4: ccarp-model-and-request (#260)
  // END Topic 4: ccarp-model-and-request

  // BEGIN Topic 5: ccarp-connections (#261)
  // END Topic 5: ccarp-connections

  // BEGIN Topic 6: ccarp-search-and-uptime (#262)
  {
    url: 'https://academy.claude.com/courses/give-claude-the-right-context/pass-retrieved-passages-as-search-results',
    license: '© Anthropic PBC',
    credit: 'Claude Academy',
    linkOnly: true,
  },
  // END Topic 6: ccarp-search-and-uptime

  // BEGIN Topic 7: ccarp-whole-design (#267)
  // END Topic 7: ccarp-whole-design

  // BEGIN Topic 8: ccarp-fix-a-live-app (#268)
  // END Topic 8: ccarp-fix-a-live-app

  // BEGIN Topic 9: ccarp-rules-and-risks (#269)
  // END Topic 9: ccarp-rules-and-risks

  // BEGIN Topic 10: ccarp-claude-code-for-teams (#270)
  {
    url: 'https://academy.claude.com/courses/ai-fluency-framework-foundations/a-closer-look-at-diligence',
    license: 'All rights reserved',
    credit: 'Anthropic Academy',
    linkOnly: true,
  },
  // END Topic 10: ccarp-claude-code-for-teams

  // BEGIN Topic 11: ccarp-explain-and-hand-over (#271)
  {
    url: 'https://academy.claude.com/courses/deploying-claude-enterprise-with-confidence/five-decisions-and-the-frame',
    license: '© Anthropic PBC',
    credit: 'Claude Academy',
    linkOnly: true,
  },
  {
    url: 'https://academy.claude.com/courses/deploying-claude-enterprise-with-confidence/how-the-decisions-connect',
    license: '© Anthropic PBC',
    credit: 'Claude Academy',
    linkOnly: true,
  },
  {
    url: 'https://academy.claude.com/courses/ai-native-sdlc-playbook/requirements-and-design',
    license: '© Anthropic PBC',
    credit: 'Claude Academy',
    linkOnly: true,
  },
  // END Topic 11: ccarp-explain-and-hand-over
];

const APPROVED_EXTERNAL_BY_URL: ReadonlyMap<string, ExternalSourceAttribution> = new Map(
  [...APPROVED_EXTERNAL_SOURCES, ...CCAR_P_LINK_ONLY_SOURCES].map((entry) => [entry.url, entry])
);

export interface ExactOfficialPage {
  readonly url: string;
  /** The Markdown version that the corpus fetches, for a site that the host rules refuse as a whole. */
  readonly sourceUrl?: string;
  /** The Exams that may use the page. Every other Exam refuses it. */
  readonly examCodes: readonly OfficialGuideExamCode[];
}

/**
 * Single pages on Anthropic's own sites that the host and path rules refuse (#256, #275), each with the
 * Exams that may use it. Never a whole site: the page next to one of these stays refused.
 */
export const EXACT_OFFICIAL_PAGES: readonly ExactOfficialPage[] = [
  {
    url: 'https://alignment.anthropic.com/2025/bloom-auto-evals/',
    examCodes: ['ccar-p', 'ccdv-p'],
  },
  {
    url: 'https://claude.com/docs/connectors/building',
    sourceUrl: 'https://claude.com/docs/connectors/building.md',
    examCodes: ['ccdv-p'],
  },
  {
    url: 'https://claude.com/docs/connectors/building/authentication',
    sourceUrl: 'https://claude.com/docs/connectors/building/authentication.md',
    examCodes: ['ccdv-p'],
  },
  {
    url: 'https://claude.dev/blog/our-prs-doubled-every-45-days/',
    sourceUrl: 'https://claude.dev/blog/our-prs-doubled-every-45-days.md',
    examCodes: ['ccar-p', 'ccdv-p'],
  },
  {
    url: 'https://claude.dev/blog/unhobbling-agent-harnesses/',
    sourceUrl: 'https://claude.dev/blog/unhobbling-agent-harnesses.md',
    examCodes: ['ccdv-p'],
  },
  {
    url: 'https://claude.dev/champion-kit/',
    sourceUrl: 'https://claude.dev/champion-kit.md',
    examCodes: ['ccar-p'],
  },
  // On an allowed host, but its last word is one that `AUTHORED_CONTENT_FORBIDDEN_RULE` refuses.
  {
    url: 'https://code.claude.com/docs/en/approvals',
    examCodes: ['ccar-p'],
  },
  {
    url: 'https://www.anthropic.com/legal/aup',
    examCodes: ['ccar-p'],
  },
  {
    url: 'https://www.anthropic.com/legal/commercial-terms',
    examCodes: ['ccar-p'],
  },
  {
    url: 'https://www.anthropic.com/news/challenges-in-red-teaming-ai-systems',
    examCodes: ['ccdv-p'],
  },
  {
    url: 'https://www.anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents',
    examCodes: ['ccar-p'],
  },
];

const EXACT_OFFICIAL_PAGE_BY_URL: ReadonlyMap<string, ExactOfficialPage> = new Map(
  EXACT_OFFICIAL_PAGES.flatMap((page) =>
    [page.url, page.sourceUrl ?? page.url].map((url) => [url, page] as const)
  )
);

export interface OutOfScopeSubtreeRule {
  ruleId: string;
  description: string;
  pattern: RegExp;
}

export const AUTHORED_CONTENT_FORBIDDEN_RULE: OutOfScopeSubtreeRule = {
  ruleId: 'authored_content_forbidden',
  description:
    'App-authored Lessons, Topic Tests, Mock Exams, and answer keys belong exclusively in Neon',
  pattern:
    /(?:^|\/)(?:content|lessons|topic-tests|mock-exams|approvals|item_keys|answer_keys)(?:\/|\.ya?ml|\.json|$)/i,
};

/**
 * Part 1 site-wide excluded URL-subtree rules (amends ADR-0002, #211).
 * Exam-specific off-limits subtrees (such as `ccar-f` §17) live exclusively in server-only
 * Exam contracts (`exam-contracts.ts`) and Part 2 (`exam-url-policy.ts`); Part 1 enforces
 * site-wide `authored_content_forbidden` unconditionally.
 * Kept zero-import so client components and server validators share one canonical policy.
 */
export const OUT_OF_SCOPE_SUBTREE_RULES: ReadonlyArray<OutOfScopeSubtreeRule> = [
  AUTHORED_CONTENT_FORBIDDEN_RULE,
];

export interface SubtreeCheckResult {
  excluded: boolean;
  ruleId?: string;
  reason?: string;
}

export interface OutOfScopeSubtreeCheckOptions {
  /**
   * When `false`, ignores any supplied `examScopedRules`/`rules` and enforces ONLY
   * site-wide `authored_content_forbidden`.
   */
  includeExamScopedRules?: boolean;
  /**
   * Optional contract-provided exam-scoped URL-subtree rules enforced alongside site-wide
   * `authored_content_forbidden`.
   */
  examScopedRules?: ReadonlyArray<OutOfScopeSubtreeRule>;
  /**
   * Alias for `examScopedRules`.
   */
  rules?: ReadonlyArray<OutOfScopeSubtreeRule>;
  /**
   * Optional env override for deterministic testing of the `demo-f` guide URL gate.
   */
  env?: GuideUrlGateEnv;
}

const MAX_PERCENT_DECODE_PASSES = 4;
const PDF_PAGE_HASH_RE = /^#page=[1-9]\d*$/;
const SAFE_HASH_RE = /^#[^\s\p{Cc}]+$/u;

/**
 * Percent-decodes repeatedly to neutralize single- and multi-encoded bypasses.
 * `complete` is false when a malformed escape or too many encoding layers stop the decoding
 * early, in which case `decoded` may still hide an excluded path segment.
 */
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
 * Characters no official docs path uses once decoded. Next to an excluded segment they would
 * act as delimiters the subtree rules do not know, as in `bedrock%20` or `x%5Cbedrock`.
 */
const UNSAFE_DECODED_PATH_CHAR_RE = /[\s\p{Cc}\\?#]/u;

/**
 * Looks up external attribution metadata for an exact approved third-party URL after
 * stripping any `#...` fragment. Returns `null` for Anthropic, MCP, exam-guide, or
 * unapproved URLs so `SourceCard` renders zero extra UI on Architect Foundations cards.
 */
export function getExternalSourceAttribution(
  rawUrl: string | null | undefined
): ExternalSourceAttribution | null {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port) return null;
    if (parsed.search !== '') return null;

    const baseUrl = `${parsed.origin}${parsed.pathname}`;
    const entry = APPROVED_EXTERNAL_BY_URL.get(baseUrl) ?? null;
    if (!entry) return null;

    if (entry.isPdf) {
      if (parsed.hash !== '' && !PDF_PAGE_HASH_RE.test(parsed.hash)) return null;
    } else if (parsed.hash !== '' && !SAFE_HASH_RE.test(parsed.hash)) {
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

/**
 * Checks whether a URL path or docSlug targets site-wide `authored_content_forbidden` or
 * any caller-supplied exam-scoped excluded documentation subtrees.
 */
export function detectOutOfScopeSubtree(
  rawUrl: string,
  docSlug?: string,
  options?: OutOfScopeSubtreeCheckOptions
): SubtreeCheckResult {
  const includeExamScopedRules = options?.includeExamScopedRules ?? true;
  const suppliedRules = options?.examScopedRules ?? options?.rules ?? [];
  const activeRules: ReadonlyArray<OutOfScopeSubtreeRule> = !includeExamScopedRules
    ? OUT_OF_SCOPE_SUBTREE_RULES
    : [
        ...suppliedRules.filter((r) => r.ruleId !== 'authored_content_forbidden'),
        AUTHORED_CONTENT_FORBIDDEN_RULE,
      ];

  let pathToInspect = rawUrl;
  try {
    const parsed = new URL(rawUrl.trim());
    pathToInspect = parsed.pathname;
  } catch {
    pathToInspect = rawUrl;
  }

  const decodedPath = decodePercentEncoding(pathToInspect).decoded;
  const decodedSlug = docSlug ? decodePercentEncoding(docSlug).decoded : undefined;

  for (const rule of activeRules) {
    if (
      rule.pattern.test(pathToInspect) ||
      rule.pattern.test(decodedPath) ||
      (rule.ruleId === 'authored_content_forbidden' && rule.pattern.test(rawUrl))
    ) {
      return {
        excluded: true,
        ruleId: rule.ruleId,
        reason: `URL "${rawUrl}" matches excluded subtree rule "${rule.ruleId}": ${rule.description}`,
      };
    }
    if (
      (docSlug && rule.pattern.test(docSlug)) ||
      (decodedSlug && rule.pattern.test(decodedSlug))
    ) {
      return {
        excluded: true,
        ruleId: rule.ruleId,
        reason: `docSlug "${docSlug}" matches excluded subtree rule "${rule.ruleId}": ${rule.description}`,
      };
    }
  }
  return { excluded: false };
}

/** True for an English Claude Help Center article (`https://support.claude.com/en/articles/...`). */
export function isHelpCenterArticleUrl(parsed: URL): boolean {
  return (
    parsed.hostname.toLowerCase() === 'support.claude.com' &&
    parsed.pathname.startsWith('/en/articles/')
  );
}

/** The entry in `EXACT_OFFICIAL_PAGES` for this address. An anchor may follow it, a query may not. */
export function getExactOfficialPage(parsed: URL): ExactOfficialPage | null {
  if (parsed.search !== '') return null;
  return EXACT_OFFICIAL_PAGE_BY_URL.get(`${parsed.origin}${parsed.pathname}`) ?? null;
}

/**
 * Part 1 host/path/exact-URL gate:
 * - Official Anthropic & MCP hosts/paths (`code.claude.com`, `platform.claude.com`,
 *   `modelcontextprotocol.io`, `www.anthropic.com/research(/...)`,
 *   `claude.com/resources/articles(/...)`, and Help Center articles under
 *   `support.claude.com/en/articles/`, which Part 2 refuses for `ccar-f`)
 * - All five exact Anthropic exam-guide PDF URLs (`#page=[1-9]\d*` only, no query params)
 *   plus test-only `demo-f`'s guide PDF URL strictly under #210's test gate
 * - Exact approved third-party reference pages in `APPROVED_EXTERNAL_SOURCES` (never host wildcards)
 * - Single Anthropic pages in `EXACT_OFFICIAL_PAGES`, for any Exam: Part 2 checks which Exam may use one
 */
export function isAllowedOfficialHostUrl(
  rawUrl: string | null | undefined,
  options?: { env?: GuideUrlGateEnv }
): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return false;
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port) return false;

    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;
    const baseUrl = `${parsed.origin}${pathname}`;

    // 1. Exact Exam Guide PDF URLs (5 production + test-gated demo-f)
    const guideOwner = GUIDE_OWNER_BY_EXACT_URL.get(baseUrl) ?? null;
    if (guideOwner !== null) {
      if (guideOwner === 'demo-f' && !isTestGuideUrlGateEnabled(options?.env)) {
        return false;
      }
      return (
        parsed.search === '' &&
        (parsed.hash === '' || PDF_PAGE_HASH_RE.test(parsed.hash))
      );
    }

    // 2. Exact approved outside pages (never whole third-party hosts)
    const externalEntry = APPROVED_EXTERNAL_BY_URL.get(baseUrl) ?? null;
    if (externalEntry !== null) {
      if (parsed.search !== '') return false;
      if (externalEntry.isPdf) {
        return parsed.hash === '' || PDF_PAGE_HASH_RE.test(parsed.hash);
      }
      return parsed.hash === '' || SAFE_HASH_RE.test(parsed.hash);
    }

    // 3. Official Anthropic & MCP hosts/paths
    if (parsed.hash !== '' && !SAFE_HASH_RE.test(parsed.hash)) {
      return false;
    }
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
    return isHelpCenterArticleUrl(parsed) || getExactOfficialPage(parsed) !== null;
  } catch {
    return false;
  }
}

/**
 * Part 1 client- and server-safe shared official & approved-external URL allowlist
 * (amends ADR-0002, #211).
 * Enforces the Part 1 host/path/exact-URL allowlist, fail-closed percent-encoding checks,
 * site-wide `authored_content_forbidden`, and any caller-supplied exam-scoped subtree rules.
 * Exam-specific off-limits rules and per-exam manifest/guide isolation live in Part 2
 * (`src/lib/content/exam-url-policy.ts`).
 */
export function isAllowedOfficialUrl(
  rawUrl: string | null | undefined,
  options?: OutOfScopeSubtreeCheckOptions
): boolean {
  if (typeof rawUrl !== 'string' || !isAllowedOfficialHostUrl(rawUrl, options)) return false;
  const parsed = new URL(rawUrl.trim());
  const { decoded, complete } = decodePercentEncoding(parsed.pathname);
  if (!complete || UNSAFE_DECODED_PATH_CHAR_RE.test(decoded)) return false;
  const { excluded, ruleId } = detectOutOfScopeSubtree(rawUrl, undefined, options);
  // An exact page is known to be official, whatever its address looks like.
  const isKnownOfficial =
    ruleId === AUTHORED_CONTENT_FORBIDDEN_RULE.ruleId && getExactOfficialPage(parsed) !== null;
  return !excluded || isKnownOfficial;
}
