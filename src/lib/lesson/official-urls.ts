export const EXAM_GUIDE_V1_2_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf' as const;

export interface OutOfScopeSubtreeRule {
  ruleId: string;
  description: string;
  pattern: RegExp;
}

/**
 * §17 Out-of-Scope documentation subtrees and authored-content paths strictly excluded
 * from Pinecone ingestion and verified citation URLs (ADR-0002).
 * Kept zero-import so client components and server validators share one canonical policy.
 */
export const OUT_OF_SCOPE_SUBTREE_RULES: ReadonlyArray<OutOfScopeSubtreeRule> = [
  {
    ruleId: 'sec17_third_party_cloud_providers',
    description: 'Third-party cloud deployment providers (Bedrock, Vertex AI, Microsoft Foundry, Azure)',
    pattern:
      /(?:^|\/)(?:amazon-bedrock|aws-bedrock|bedrock|google-vertex(?:-ai)?|vertex-ai|microsoft-foundry|azure(?:-ai)?|third-party)(?:\/|\.md|$)/i,
  },
  {
    ruleId: 'sec17_voice_and_audio',
    description: 'Voice dictation and audio modality docs',
    pattern: /(?:^|\/)(?:voice|voice-dictation|voice-mode|audio)(?:\/|\.md|$)/i,
  },
  {
    ruleId: 'sec17_admin_enterprise_iam_sso_billing',
    description: 'Enterprise admin, SSO/SAML/SCIM, IAM, OAuth, analytics, pricing, billing, rate limits',
    pattern:
      /(?:^|\/)(?:iam|sso|saml|scim|enterprise(?:-[a-z0-9-]+)?|admin(?:-[a-z0-9-]+)?|analytics|billing|pricing|rate-limits|costs|usage-and-cost|oauth|authorization|zero-data-retention)(?:\/|\.md|$)/i,
  },
  {
    ruleId: 'sec17_non_ccaf_exams',
    description: 'CCAR-P / Practitioner or non-CCA-F certification materials',
    pattern: /(?:^|\/|[-_])(?:ccar-p|practitioner)(?:\/|\.md|[-_]|$)/i,
  },
  {
    ruleId: 'sec17_streaming_and_sse',
    description: 'Streaming / SSE transport APIs',
    pattern: /(?:^|\/)(?:streaming|messages-streaming|sse)(?:\/|\.md|$)/i,
  },
  {
    ruleId: 'sec17_vision_multimodal_computer_use',
    description: 'Vision, multimodal image/PDF upload APIs, and computer use',
    pattern:
      /(?:^|\/)(?:vision|computer-use(?:-tool)?|pdf-support|files-api|multimodal)(?:\/|\.md|$)/i,
  },
  {
    ruleId: 'sec17_embeddings_and_finetuning',
    description: 'Embeddings, vector databases, and fine-tuning',
    pattern:
      /(?:^|\/)(?:embeddings|fine-tuning|finetuning|vector-database|vector-databases)(?:\/|\.md|$)/i,
  },
  {
    ruleId: 'sec17_remote_mcp_hosting',
    description: 'Remote MCP server hosting / deployment infrastructure',
    pattern: /(?:^|\/)(?:mcp-hosting|remote-mcp-hosting|hosting-mcp)(?:\/|\.md|$)/i,
  },
  {
    ruleId: 'authored_content_forbidden',
    description: 'App-authored Lessons, Topic Tests, Mock Exams, and answer keys belong exclusively in Neon',
    pattern:
      /(?:^|\/)(?:content\/|lessons\/|topic-tests\/|mock-exams\/|approvals|item_keys|answer_keys)(?:\/|\.yaml|\.json|$)/i,
  },
];

export interface SubtreeCheckResult {
  excluded: boolean;
  ruleId?: string;
  reason?: string;
}

export interface OutOfScopeSubtreeCheckOptions {
  /**
   * When `false`, skips exam-scoped `ccar-f` §17 URL-subtree rules and enforces ONLY
   * site-wide rules (`authored_content_forbidden`).
   * Defaults to `true` so existing callers and direct tests keep `ccar-f` strictness unchanged.
   */
  includeExamScopedRules?: boolean;
  /**
   * Optional contract-provided exam-scoped URL-subtree rules. When supplied (including `[]`),
   * replaces the default `ccar-f` exam-scoped rules while keeping site-wide
   * `authored_content_forbidden` unconditionally active.
   */
  examScopedRules?: ReadonlyArray<OutOfScopeSubtreeRule>;
}

function isExactExamGuidePdfUrl(parsed: URL): boolean {
  return (
    `${parsed.origin}${parsed.pathname}` === EXAM_GUIDE_V1_2_PDF_URL &&
    parsed.search === ''
  );
}

const MAX_PERCENT_DECODE_PASSES = 4;

/**
 * Percent-decodes repeatedly to neutralize single- and multi-encoded §17 bypasses.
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
 * Checks whether a URL path or docSlug targets an excluded §17 documentation subtree
 * or app-authored Lesson/Assessment content path.
 */
export function detectOutOfScopeSubtree(
  rawUrl: string,
  docSlug?: string,
  options?: OutOfScopeSubtreeCheckOptions
): SubtreeCheckResult {
  const includeExamScopedRules = options?.includeExamScopedRules ?? true;
  const siteWideRules = OUT_OF_SCOPE_SUBTREE_RULES.filter(
    (r) => r.ruleId === 'authored_content_forbidden'
  );
  const activeRules: ReadonlyArray<OutOfScopeSubtreeRule> = !includeExamScopedRules
    ? siteWideRules
    : options?.examScopedRules !== undefined
      ? [
          ...options.examScopedRules.filter((r) => r.ruleId !== 'authored_content_forbidden'),
          ...siteWideRules,
        ]
      : OUT_OF_SCOPE_SUBTREE_RULES;
  let pathToInspect = rawUrl;
  try {
    const parsed = new URL(rawUrl.trim());
    // Exam Guide PDF itself is explicitly curated (§4-§8 & §17 rules only, never §9 sample questions)
    if (isExactExamGuidePdfUrl(parsed)) {
      return { excluded: false };
    }
    pathToInspect = parsed.pathname;
  } catch {
    pathToInspect = rawUrl;
  }

  const decodedPath = decodePercentEncoding(pathToInspect).decoded;
  const decodedSlug = docSlug ? decodePercentEncoding(docSlug).decoded : undefined;

  for (const rule of activeRules) {
    if (rule.pattern.test(pathToInspect) || rule.pattern.test(decodedPath)) {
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

/**
 * Checks whether a URL belongs to one of the approved official Anthropic / MCP hosts/paths
 * or the exact Exam Guide v1.2 PDF anchor URL (1-indexed `#page=[1-9]\d*` only).
 */
export function isAllowedOfficialHostUrl(rawUrl: string | null | undefined): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return false;
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port) return false;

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
    if (
      isExactExamGuidePdfUrl(parsed) &&
      (parsed.hash === '' || /^#page=[1-9]\d*$/.test(parsed.hash))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Client- and server-safe strict official CCA-F citation URL allowlist (ADR-0002 & Issue #28).
 * Enforces BOTH the strict official host/path/PDF allowlist AND exclusion of all §17
 * out-of-scope doc subtrees and authored-content paths. Fails closed: a path that cannot be
 * fully percent-decoded, or that decodes to unexpected delimiters, is never allowed, because
 * the subtree rules cannot inspect it reliably.
 */
export function isAllowedOfficialUrl(
  rawUrl: string | null | undefined,
  options?: OutOfScopeSubtreeCheckOptions
): boolean {
  if (typeof rawUrl !== 'string' || !isAllowedOfficialHostUrl(rawUrl)) return false;
  const { decoded, complete } = decodePercentEncoding(new URL(rawUrl.trim()).pathname);
  if (!complete || UNSAFE_DECODED_PATH_CHAR_RE.test(decoded)) return false;
  return !detectOutOfScopeSubtree(rawUrl, undefined, options).excluded;
}
