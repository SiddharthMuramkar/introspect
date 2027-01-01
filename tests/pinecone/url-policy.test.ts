import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CCAR_F_EXAM_WORD_PATTERNS,
  getDefaultCcarFContract,
  getExamContract,
} from '@/lib/content/exam-contracts';
import { UnknownExamCodeError } from '@/lib/content/exam-registry';
import {
  CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL,
  CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS,
  CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL,
  CCAR_P_EXAM_GUIDE_PDF_URL,
  CCDV_F_EXAM_GUIDE_PDF_URL,
  CCDV_P_EXAM_GUIDE_PDF_URL,
  DEMO_F_DEFAULT_POLICY_MANIFEST,
  DEMO_F_EXAM_GUIDE_PDF_URL,
  POLICY_APPROVED_EXTERNAL_PAGES,
  buildCanonicalUrlForManifestRef,
  evaluateIndexedCorpusUrl,
  evaluateReferenceUrl,
  isAllowedIndexedCorpusUrl,
  isAllowedReferenceUrl,
  type PolicyManifestEntry,
} from '@/lib/content/exam-url-policy';
import { EXAM_WORD_PATTERNS } from '@/lib/content/qa/exam-words';
import {
  APPROVED_EXTERNAL_SOURCES,
  AUTHORED_CONTENT_FORBIDDEN_RULE,
  CCAR_P_LINK_ONLY_SOURCES,
  EXACT_OFFICIAL_PAGES,
  EXAM_GUIDE_V1_2_PDF_URL,
  OUT_OF_SCOPE_SUBTREE_RULES,
  detectOutOfScopeSubtree,
  getExternalSourceAttribution,
  isAllowedOfficialHostUrl,
  isAllowedOfficialUrl,
  isTestGuideUrlGateEnabled,
} from '@/lib/lesson/official-urls';
import {
  CURATED_CORPUS_MANIFEST,
  OFFICIAL_LLMS_TXT_MANIFESTS,
  PRODUCT_AREAS,
  SOURCE_PORTALS,
  isApprovedCitationUrl,
  validateCorpusManifest,
  type CuratedDocEntry,
} from '@/lib/pinecone/corpus-manifest';
import officialDocsBaseline from '../baselines/ccar-f-sources/official-docs.baseline.json';
import {
  verifyOfficialDocsAgainstBaseline,
  verifyOfficialDocsBaselineManifestIntegrity,
  type OfficialDocsBaselineManifest,
} from '../baselines/ccar-f-sources/verifier';

const REPO_ROOT = process.cwd();

describe('Part 1 client-safe shared official allowlist & attribution registry (src/lib/lesson/official-urls.ts)', () => {
  it('has ZERO runtime or type imports (preserving #204 client import-graph guard)', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'src/lib/lesson/official-urls.ts'), 'utf8');
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toMatch(/['"]server-only['"]/);
    expect(OUT_OF_SCOPE_SUBTREE_RULES).toEqual([AUTHORED_CONTENT_FORBIDDEN_RULE]);
  });

  it('accepts all five real exam-guide PDF URLs with optional 1-indexed #page=N and rejects bad anchors/queries', () => {
    const fiveRealGuides = [
      CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL,
      CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL,
      CCDV_F_EXAM_GUIDE_PDF_URL,
      CCAR_P_EXAM_GUIDE_PDF_URL,
      CCDV_P_EXAM_GUIDE_PDF_URL,
    ];
    expect(CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL).toBe(EXAM_GUIDE_V1_2_PDF_URL);

    for (const url of fiveRealGuides) {
      expect(isAllowedOfficialHostUrl(url), url).toBe(true);
      expect(isAllowedOfficialUrl(url), url).toBe(true);
      expect(isAllowedOfficialUrl(`${url}#page=1`), `${url}#page=1`).toBe(true);
      expect(isAllowedOfficialUrl(`${url}#page=27`), `${url}#page=27`).toBe(true);
      expect(getExternalSourceAttribution(url), `no external credit on guide ${url}`).toBeNull();

      for (const bad of [`${url}#page=0`, `${url}#page=-1`, `${url}#overview`, `${url}?download=1`]) {
        expect(isAllowedOfficialHostUrl(bad), bad).toBe(false);
        expect(isAllowedOfficialUrl(bad), bad).toBe(false);
      }
    }
  });

  it('gates test-only demo-f guide PDF URL strictly behind #210 test gate (rejected in production/preview)', () => {
    expect(
      isAllowedOfficialUrl(DEMO_F_EXAM_GUIDE_PDF_URL, { env: { NODE_ENV: 'test' } })
    ).toBe(true);
    expect(
      isAllowedOfficialUrl(`${DEMO_F_EXAM_GUIDE_PDF_URL}#page=4`, {
        env: { NODE_ENV: 'development', INTROSPECT_TEST_ADAPTERS: '1' },
      })
    ).toBe(true);

    const rejectedEnvs = [
      { NODE_ENV: 'production' },
      { NODE_ENV: 'production', INTROSPECT_TEST_ADAPTERS: '1' },
      { NODE_ENV: 'test', VERCEL_ENV: 'production', INTROSPECT_TEST_ADAPTERS: '1' },
      { NODE_ENV: 'test', VERCEL_ENV: 'preview', INTROSPECT_TEST_ADAPTERS: '1' },
      { NODE_ENV: 'development', VERCEL_ENV: 'preview', INTROSPECT_TEST_ADAPTERS: '1' },
      { NODE_ENV: 'development' },
      {},
    ];
    for (const env of rejectedEnvs) {
      expect(isTestGuideUrlGateEnabled(env), JSON.stringify(env)).toBe(false);
      expect(isAllowedOfficialHostUrl(DEMO_F_EXAM_GUIDE_PDF_URL, { env }), JSON.stringify(env)).toBe(
        false
      );
      expect(isAllowedOfficialUrl(DEMO_F_EXAM_GUIDE_PDF_URL, { env }), JSON.stringify(env)).toBe(
        false
      );
    }
  });

  it('accepts Anthropic/MCP streaming, vision, rate limits, pricing, embeddings, Bedrock, and OAuth in Part 1 while still honoring optional exam-scoped rules and site-wide authored_content_forbidden', () => {
    const allowedInPart1 = [
      'https://platform.claude.com/docs/en/build-with-claude/streaming',
      'https://platform.claude.com/docs/en/build-with-claude/vision',
      'https://platform.claude.com/docs/en/api/rate-limits',
      'https://platform.claude.com/docs/en/about-claude/pricing',
      'https://platform.claude.com/docs/en/build-with-claude/embeddings',
      'https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock',
      'https://platform.claude.com/docs/en/manage-claude/oauth-apps',
      'https://modelcontextprotocol.io/docs/concepts/tools',
      'https://www.anthropic.com/research/building-effective-agents',
      'https://claude.com/resources/articles/example-article',
    ];
    for (const url of allowedInPart1) {
      expect(isAllowedOfficialUrl(url), url).toBe(true);
      expect(getExternalSourceAttribution(url), `no external credit on ${url}`).toBeNull();
    }

    // Optional contract examScopedRules / rules parameter still works when passed explicitly
    const ccarfRules = getDefaultCcarFContract().offLimitsPolicy.excludedUrlSubtreeRules;
    expect(
      detectOutOfScopeSubtree(
        'https://platform.claude.com/docs/en/build-with-claude/streaming',
        undefined,
        { examScopedRules: ccarfRules }
      ).excluded
    ).toBe(true);
    expect(
      isAllowedOfficialUrl('https://platform.claude.com/docs/en/build-with-claude/streaming', {
        rules: ccarfRules,
      })
    ).toBe(false);
    expect(
      isAllowedOfficialUrl('https://platform.claude.com/docs/en/build-with-claude/streaming', {
        rules: ccarfRules,
        includeExamScopedRules: false,
      })
    ).toBe(true);

    // Site-wide authored_content_forbidden is ALWAYS enforced regardless of options
    for (const forbidden of [
      'https://code.claude.com/docs/en/lessons/topic-1-1.yaml',
      'https://code.claude.com/docs/en/topic-tests/tt-1.yaml',
      'https://code.claude.com/docs/en/mock-exams/mock-1.yaml',
      'https://code.claude.com/docs/en/answer_keys/mock-1.yaml',
      'https://code.claude.com/docs/en/approvals/approvals.yaml',
    ]) {
      expect(isAllowedOfficialUrl(forbidden), forbidden).toBe(false);
      expect(isAllowedOfficialUrl(forbidden, { includeExamScopedRules: false }), forbidden).toBe(
        false
      );
      expect(detectOutOfScopeSubtree(forbidden, undefined, { rules: [] }).ruleId).toBe(
        'authored_content_forbidden'
      );
    }
  });

  it('accepts all 14 exact approved outside pages with exact attribution metadata (stripping #...) and rejects unapproved pages with zero wildcards', () => {
    expect(APPROVED_EXTERNAL_SOURCES).toHaveLength(14);
    expect(APPROVED_EXTERNAL_SOURCES.filter((s) => !s.linkOnly)).toHaveLength(5);
    expect(APPROVED_EXTERNAL_SOURCES.filter((s) => s.linkOnly)).toHaveLength(9);

    for (const entry of APPROVED_EXTERNAL_SOURCES) {
      expect(isAllowedOfficialUrl(entry.url), entry.url).toBe(true);
      expect(getExternalSourceAttribution(entry.url)).toEqual(entry);

      const anchored = entry.isPdf ? `${entry.url}#page=12` : `${entry.url}#section-1`;
      expect(isAllowedOfficialUrl(anchored), anchored).toBe(true);
      expect(getExternalSourceAttribution(anchored)).toEqual(entry);
    }

    // Link-only pages of Architect – Professional (#256). Each Topic adds its own, so there is no total.
    for (const entry of CCAR_P_LINK_ONLY_SOURCES) {
      expect(entry.linkOnly, entry.url).toBe(true);
      expect(isAllowedOfficialUrl(entry.url), entry.url).toBe(true);
      // Two Topics may list one page, but then with the same words and license.
      expect(getExternalSourceAttribution(entry.url), entry.url).toEqual(entry);
      expect(isAllowedReferenceUrl(entry.url, 'ccar-p'), entry.url).toBe(true);
      // Two Lessons of this Course are shared with Developer – Professional and keep their links.
      expect(isAllowedReferenceUrl(entry.url, 'ccdv-p'), entry.url).toBe(true);
      for (const other of ['ccar-f', 'ccdv-f', 'demo-f']) {
        expect(isAllowedReferenceUrl(entry.url, other), `${other} ${entry.url}`).toBe(false);
      }
      expect(
        APPROVED_EXTERNAL_SOURCES.some((known) => known.url === entry.url),
        `${entry.url} is approved already`
      ).toBe(false);
    }

    // NIST PDFs reject non-page anchors and query params
    for (const badPdf of [
      'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf#page=0',
      'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf#intro',
      'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf?dl=1',
    ]) {
      expect(isAllowedOfficialUrl(badPdf), badPdf).toBe(false);
      expect(getExternalSourceAttribution(badPdf), badPdf).toBeNull();
    }

    // Zero host or path wildcards on third-party sites
    for (const unapproved of [
      'https://genai.owasp.org/',
      'https://genai.owasp.org/llm-top-10/llm01/',
      'https://www.nist.gov/itl/ai-risk-management-framework/other',
      'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.999-1.pdf',
      'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/retry.html',
      'https://sre.google/sre-book/table-of-contents/',
      'https://sre.google/sre-book/unlisted-chapter/',
      'https://sre.google/workbook/unlisted-chapter/',
      'https://learn.microsoft.com/en-us/azure/architecture/patterns/retry',
      'http://genai.owasp.org/llm-top-10/',
      'https://user:pass@genai.owasp.org/llm-top-10/',
      'https://genai.owasp.org:8443/llm-top-10/',
      'https://genai.owasp.org/llm-top-10/?utm=1',
      'https://evil-untrusted.example/docs',
    ]) {
      expect(isAllowedOfficialUrl(unapproved), `Part 1 rejects ${unapproved}`).toBe(false);
      expect(getExternalSourceAttribution(unapproved), `null attribution for ${unapproved}`).toBeNull();
    }
  });
});

describe('Help Center articles (support.claude.com, #232)', () => {
  const article = 'https://support.claude.com/en/articles/12345678-made-up-article';
  const bad = [
    'http://support.claude.com/en/articles/12345678-made-up-article',
    'https://user:pass@support.claude.com/en/articles/12345678-made-up-article',
    'https://support.claude.com:8443/en/articles/12345678-made-up-article',
    'https://support.claude.com/en/collections/12345678-made-up-collection',
    'https://support.claude.com/fr/articles/12345678-made-up-article',
    'https://support.claude.com.example.com/en/articles/12345678-made-up-article',
    'https://support.claude.com/en/articles/%2e%2e/collections/1',
    'https://support.claude.com/en/articles/%E0%A4%A',
    'https://support.claude.com/en/articles/topic-tests/tt-1.yaml',
  ];

  it('accepts only HTTPS English articles in the shared allowlist', () => {
    expect(isAllowedOfficialUrl(article)).toBe(true);
    expect(isAllowedOfficialUrl(`${article}#a-heading`)).toBe(true);
    for (const url of bad) expect(isAllowedOfficialUrl(url), url).toBe(false);
  });

  it('accepts them as reference links on every exam except ccar-f, which stays at its 47 docs', () => {
    for (const exam of ['ccdv-f', 'ccar-p', 'ccdv-p', 'demo-f']) {
      expect(isAllowedReferenceUrl(article, exam), exam).toBe(true);
      for (const url of bad) expect(isAllowedReferenceUrl(url, exam), `${exam} ${url}`).toBe(false);
      // Indexing still needs an entry in the exam's own corpus manifest
      expect(isAllowedIndexedCorpusUrl(article, exam), exam).toBe(false);
    }
    expect(evaluateReferenceUrl(article, 'ccar-f')).toMatchObject({ allowed: false });
    expect(evaluateIndexedCorpusUrl(article, 'ccar-f')).toMatchObject({ allowed: false });
    expect(getDefaultCcarFContract().corpusManifest).toHaveLength(47);
  });
});

describe('Exact pages on Anthropic sites (#256, #275)', () => {
  const exams = ['ccar-f', 'ccdv-f', 'ccar-p', 'ccdv-p', 'demo-f'];
  // url, the exams that may use it, its Markdown version, and pages next to it
  const pages: Array<[string, string[], string | null, string[]]> = [
    [
      'https://alignment.anthropic.com/2025/bloom-auto-evals/',
      ['ccar-p', 'ccdv-p'],
      null,
      [
        'https://alignment.anthropic.com/',
        'https://alignment.anthropic.com/2025/',
        'https://alignment.anthropic.com/2025/another-post/',
        'https://alignment.anthropic.com/2025/bloom-auto-evals',
      ],
    ],
    [
      'https://claude.com/docs/connectors/building',
      ['ccdv-p'],
      'https://claude.com/docs/connectors/building.md',
      [
        'https://claude.com/docs',
        'https://claude.com/docs/connectors',
        'https://claude.com/docs/connectors/building/index',
        'https://claude.com/docs/connectors/building/submission',
      ],
    ],
    [
      'https://claude.com/docs/connectors/building/authentication',
      ['ccdv-p'],
      'https://claude.com/docs/connectors/building/authentication.md',
      ['https://claude.com/docs/connectors/building/testing'],
    ],
    [
      'https://claude.dev/blog/our-prs-doubled-every-45-days/',
      ['ccar-p', 'ccdv-p'],
      'https://claude.dev/blog/our-prs-doubled-every-45-days.md',
      [
        'https://claude.dev/',
        'https://claude.dev/blog/',
        'https://claude.dev/blog/another-post/',
        'https://claude.dev/blog/our-prs-doubled-every-45-days',
      ],
    ],
    [
      'https://claude.dev/blog/unhobbling-agent-harnesses/',
      ['ccdv-p'],
      'https://claude.dev/blog/unhobbling-agent-harnesses.md',
      ['https://claude.dev/blog/another-post.md'],
    ],
    [
      'https://claude.dev/champion-kit/',
      ['ccar-p'],
      'https://claude.dev/champion-kit.md',
      ['https://claude.dev/another-kit/', 'https://claude.dev/champion-kit'],
    ],
    [
      'https://code.claude.com/docs/en/approvals',
      ['ccar-p'],
      null,
      [
        'https://code.claude.com/docs/en/approvals/',
        'https://code.claude.com/docs/en/approvals/approvals.yaml',
        'https://code.claude.com/docs/en/%61pprovals',
        'https://code.claude.com/docs/fr/approvals',
        'https://platform.claude.com/docs/en/approvals',
      ],
    ],
    [
      'https://www.anthropic.com/legal/aup',
      ['ccar-p'],
      null,
      ['https://www.anthropic.com/legal', 'https://www.anthropic.com/legal/privacy'],
    ],
    [
      'https://www.anthropic.com/legal/commercial-terms',
      ['ccar-p'],
      null,
      ['https://www.anthropic.com/legal/consumer-terms'],
    ],
    [
      'https://www.anthropic.com/news/challenges-in-red-teaming-ai-systems',
      ['ccdv-p'],
      null,
      ['https://www.anthropic.com/news', 'https://www.anthropic.com/news/another-post'],
    ],
    [
      'https://www.anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents',
      ['ccar-p'],
      null,
      ['https://anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents'],
    ],
  ];
  const listed = (url: string, sourceUrl: string | null): PolicyManifestEntry[] => [
    { docSlug: 'made-up/page', sourceUrl: sourceUrl ?? url, canonicalUrl: url, kind: 'markdown' },
  ];

  it('covers every page on the list', () => {
    expect(EXACT_OFFICIAL_PAGES.map((page) => page.url)).toEqual(pages.map(([url]) => url));
  });

  it.each(pages)('accepts %s for %j only', (url, examCodes, sourceUrl) => {
    const manifest = listed(url, sourceUrl);
    const fetched = sourceUrl ?? url;
    for (const address of [url, `${url}#a-heading`, fetched]) {
      expect(isAllowedOfficialUrl(address), address).toBe(true);
    }
    expect(getExternalSourceAttribution(url), 'no license line on an Anthropic page').toBeNull();
    for (const exam of exams) {
      const allowed = examCodes.includes(exam);
      const options = { manifest, docSlug: 'made-up/page' };
      for (const address of [url, `${url}#a-heading`, fetched]) {
        expect(isAllowedReferenceUrl(address, exam), `${exam} link ${address}`).toBe(allowed);
        expect(isAllowedIndexedCorpusUrl(address, exam, options), `${exam} index ${address}`).toBe(
          allowed
        );
      }
      // Being on the list doesn't index a page. That takes an entry in the exam's own manifest.
      expect(isAllowedIndexedCorpusUrl(url, exam, { manifest: [] }), exam).toBe(false);
    }
  });

  it.each(pages)('still refuses the pages next to %s', (url, _examCodes, _sourceUrl, neighbours) => {
    const bad = [
      ...neighbours,
      `${url.replace(/\/$/, '')}/one-more`,
      `${url}?utm=1`,
      url.replace('https:', 'http:'),
      url.replace('https://', 'https://user:pass@'),
      url.replace(/^(https:\/\/[^/]+)/, '$1:8443'),
      url.replace(/^(https:\/\/[^/]+)/, '$1.example.com'),
    ];
    for (const address of bad) {
      expect(isAllowedOfficialUrl(address), address).toBe(false);
      for (const exam of exams) {
        expect(isAllowedReferenceUrl(address, exam), `${exam} link ${address}`).toBe(false);
        expect(
          isAllowedIndexedCorpusUrl(address, exam, { manifest: listed(address, null) }),
          `${exam} index ${address}`
        ).toBe(false);
      }
    }
  });

  it('keeps the authored-content rule for slugs and for exam-scoped rules', () => {
    const url = 'https://code.claude.com/docs/en/approvals';
    const manifest = [{ ...listed(url, null)[0], docSlug: 'claude-code/approvals' }];
    expect(
      evaluateIndexedCorpusUrl(url, 'ccar-p', { manifest, docSlug: 'claude-code/approvals' })
    ).toMatchObject({ allowed: false, ruleId: 'authored_content_forbidden' });
    expect(evaluateReferenceUrl(url, 'ccdv-p')).toMatchObject({
      allowed: false,
      ruleId: 'authored_content_forbidden',
    });
    expect(
      isAllowedOfficialUrl(url, {
        rules: [{ ruleId: 'made_up', description: 'Made up', pattern: /\/docs\/en\/approvals$/ }],
      })
    ).toBe(false);
  });
});

describe('Part 2 server-only per-exam URL policy (src/lib/content/exam-url-policy.ts)', () => {
  it('never imports Next.js "server-only" so tsx CLI scripts run cleanly', () => {
    const source = fs.readFileSync(
      path.join(REPO_ROOT, 'src/lib/content/exam-url-policy.ts'),
      'utf8'
    );
    expect(source).not.toMatch(/['"]server-only['"]/);
  });

  describe('ccar-f Indexed-corpus and Reference-link rules', () => {
    it('keeps legacy 1796944047 in manifest entry 0 and accepts both ccar-f guide URLs with #page=N', () => {
      expect(CURATED_CORPUS_MANIFEST[0].docSlug).toBe('exam-guide/ccar-f-v1.2');
      expect(CURATED_CORPUS_MANIFEST[0].canonicalUrl).toBe(CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL);

      for (const guideUrl of [
        CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL,
        `${CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL}#page=1`,
        `${CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL}#page=27`,
        CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL,
        `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#page=12`,
      ]) {
        expect(isAllowedIndexedCorpusUrl(guideUrl, 'ccar-f'), guideUrl).toBe(true);
        expect(isAllowedReferenceUrl(guideUrl, 'ccar-f'), guideUrl).toBe(true);
        expect(isApprovedCitationUrl(guideUrl), `isApprovedCitationUrl ${guideUrl}`).toBe(true);
      }

      // Invalid PDF anchors and query strings are rejected
      for (const badGuide of [
        `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#page=0`,
        `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#page=-3`,
        `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}#overview`,
        `${CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL}?download=1`,
      ]) {
        expect(isAllowedIndexedCorpusUrl(badGuide, 'ccar-f'), badGuide).toBe(false);
        expect(isAllowedReferenceUrl(badGuide, 'ccar-f'), badGuide).toBe(false);
      }
    });

    it('accepts all 47 ccar-f curated manifest docs (canonical + sourceUrl) under Indexed-corpus rule', () => {
      expect(CURATED_CORPUS_MANIFEST).toHaveLength(47);
      for (const entry of CURATED_CORPUS_MANIFEST) {
        expect(
          isAllowedIndexedCorpusUrl(entry.canonicalUrl, 'ccar-f'),
          `canonicalUrl ${entry.docSlug}`
        ).toBe(true);
        expect(
          isAllowedIndexedCorpusUrl(entry.sourceUrl, 'ccar-f'),
          `sourceUrl ${entry.docSlug}`
        ).toBe(true);
      }
      // Anchored canonical URLs are allowed; anchored .md sourceUrls are rejected
      expect(
        isAllowedIndexedCorpusUrl('https://code.claude.com/docs/en/agent-sdk/hooks#pretooluse', 'CCA-F')
      ).toBe(true);
      expect(
        isAllowedIndexedCorpusUrl('https://code.claude.com/docs/en/agent-sdk/hooks.md#pretooluse', 'ccar-f')
      ).toBe(false);
    });

    it('locks ccar-f Indexed-corpus to 47 docs while Reference-link keeps untouched non-manifest Anthropic/MCP links valid', () => {
      const nonManifestAnthropicUrls = [
        'https://platform.claude.com/docs/en/build-with-claude/working-with-messages',
        'https://code.claude.com/docs/en/overview',
        'https://modelcontextprotocol.io/docs/concepts/tools',
      ];
      for (const url of nonManifestAnthropicUrls) {
        expect(isAllowedIndexedCorpusUrl(url, 'ccar-f'), `indexed ${url}`).toBe(false);
        expect(isAllowedReferenceUrl(url, 'ccar-f'), `reference ${url}`).toBe(true);
        expect(isApprovedCitationUrl(url, 'ccar-f'), `approvedCitation ${url}`).toBe(true);
      }
    });

    it('rejects all five previously-leaking platform URLs under BOTH ccar-f Part 2 rules', () => {
      expect(CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS).toHaveLength(5);
      for (const leakingUrl of CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS) {
        for (const variant of [
          leakingUrl,
          `${leakingUrl}.md`,
          `${leakingUrl}#overview`,
          `${leakingUrl}/`,
          `${leakingUrl}/setup`,
        ]) {
          expect(isAllowedIndexedCorpusUrl(variant, 'ccar-f'), `indexed ${variant}`).toBe(false);
          expect(isAllowedReferenceUrl(variant, 'ccar-f'), `reference ${variant}`).toBe(false);
          expect(isApprovedCitationUrl(variant, 'ccar-f'), `approvedCitation ${variant}`).toBe(
            false
          );
        }
      }
    });

    it('rejects all 14 approved outside pages and all other exams guide PDFs on ccar-f', () => {
      for (const ext of POLICY_APPROVED_EXTERNAL_PAGES) {
        expect(isAllowedIndexedCorpusUrl(ext.url, 'ccar-f'), `indexed ${ext.url}`).toBe(false);
        expect(isAllowedReferenceUrl(ext.url, 'ccar-f'), `reference ${ext.url}`).toBe(false);
        expect(isApprovedCitationUrl(ext.url, 'ccar-f'), `approvedCitation ${ext.url}`).toBe(false);
      }

      for (const otherGuide of [
        CCDV_F_EXAM_GUIDE_PDF_URL,
        CCAR_P_EXAM_GUIDE_PDF_URL,
        CCDV_P_EXAM_GUIDE_PDF_URL,
        DEMO_F_EXAM_GUIDE_PDF_URL,
      ]) {
        expect(isAllowedIndexedCorpusUrl(otherGuide, 'ccar-f'), `indexed ${otherGuide}`).toBe(false);
        expect(isAllowedReferenceUrl(otherGuide, 'ccar-f'), `reference ${otherGuide}`).toBe(false);
      }
    });

    it('still rejects ccar-f §17 excluded subtrees and percent-encoded bypass attempts', () => {
      for (const blocked of [
        'https://platform.claude.com/docs/en/build-with-claude/streaming',
        'https://platform.claude.com/docs/en/build-with-claude/vision',
        'https://platform.claude.com/docs/en/api/rate-limits',
        'https://platform.claude.com/docs/en/build-with-claude/embeddings',
        'https://platform.claude.com/docs/en/build-with-claude/%73%74%72%65%61%6d%69%6e%67',
        'https://platform.claude.com/docs/en/build-with-claude/bedrock%20',
        'https://code.claude.com/docs/en/lessons/topic-1-1.yaml',
        'https://code.claude.com/docs/en/answer_keys/mock-1.yaml',
      ]) {
        expect(isAllowedIndexedCorpusUrl(blocked, 'ccar-f'), `indexed ${blocked}`).toBe(false);
        expect(isAllowedReferenceUrl(blocked, 'ccar-f'), `reference ${blocked}`).toBe(false);
      }
    });
  });

  describe('non-ccar-f exams (demo-f, ccdv-f, ccar-p, ccdv-p)', () => {
    it('accepts demo-f own guide and 7-entry manifest under Indexed-corpus, rejecting ccar-f guide, claude-code/hooks, and unmanifested pages', () => {
      expect(DEMO_F_DEFAULT_POLICY_MANIFEST).toHaveLength(7);
      for (const entry of DEMO_F_DEFAULT_POLICY_MANIFEST) {
        expect(
          isAllowedIndexedCorpusUrl(entry.canonicalUrl, 'demo-f'),
          `demo-f indexed ${entry.docSlug}`
        ).toBe(true);
        expect(
          isAllowedReferenceUrl(entry.canonicalUrl, 'demo-f'),
          `demo-f reference ${entry.docSlug}`
        ).toBe(true);
      }
      expect(isAllowedIndexedCorpusUrl(`${DEMO_F_EXAM_GUIDE_PDF_URL}#page=5`, 'DEMO-F')).toBe(true);

      // Rejects other exams' guide PDFs and non-manifest ccar-f docs
      for (const disallowedIndexed of [
        CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL,
        CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL,
        CCDV_F_EXAM_GUIDE_PDF_URL,
        CCAR_P_EXAM_GUIDE_PDF_URL,
        CCDV_P_EXAM_GUIDE_PDF_URL,
        'https://code.claude.com/docs/en/hooks',
        'https://genai.owasp.org/llm-top-10/',
        'https://sre.google/sre-book/handling-overload/',
        'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
      ]) {
        expect(
          isAllowedIndexedCorpusUrl(disallowedIndexed, 'demo-f'),
          `demo-f indexed rejects ${disallowedIndexed}`
        ).toBe(false);
      }
    });

    it('accepts Anthropic/MCP docs (including streaming, vision, rate limits, Bedrock, OAuth) and all 14 approved external pages under Reference-link for non-ccar-f exams', () => {
      const allowedRefs = [
        'https://platform.claude.com/docs/en/build-with-claude/streaming',
        'https://platform.claude.com/docs/en/build-with-claude/vision',
        'https://platform.claude.com/docs/en/api/rate-limits',
        'https://platform.claude.com/docs/en/about-claude/pricing',
        'https://platform.claude.com/docs/en/build-with-claude/embeddings',
        ...CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS,
        ...APPROVED_EXTERNAL_SOURCES.map((p) => p.url),
      ];

      for (const exam of ['demo-f', 'ccdv-f', 'ccar-p', 'ccdv-p'] as const) {
        for (const url of allowedRefs) {
          expect(isAllowedReferenceUrl(url, exam), `${exam} ref allows ${url}`).toBe(true);
        }
      }

      // Unapproved third-party pages and authored_content_forbidden remain rejected
      for (const bad of [
        'https://sre.google/sre-book/unlisted-chapter/',
        'https://genai.owasp.org/other-page/',
        'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/retry.html',
        'https://learn.microsoft.com/en-us/azure/architecture/patterns/retry',
        'https://www.nist.gov/other-page',
        'https://example.com/docs',
        'https://code.claude.com/docs/en/topic-tests/tt-1.yaml',
      ]) {
        expect(isAllowedReferenceUrl(bad, 'demo-f'), `demo-f ref rejects ${bad}`).toBe(false);
        expect(isAllowedReferenceUrl(bad, 'ccdv-f'), `ccdv-f ref rejects ${bad}`).toBe(false);
      }
    });

    it('isolates guide PDFs strictly per exam under both rules and gates demo-f guide URL off in production/preview', () => {
      const guidesByExam = [
        ['ccdv-f', CCDV_F_EXAM_GUIDE_PDF_URL],
        ['ccar-p', CCAR_P_EXAM_GUIDE_PDF_URL],
        ['ccdv-p', CCDV_P_EXAM_GUIDE_PDF_URL],
        ['demo-f', DEMO_F_EXAM_GUIDE_PDF_URL],
      ] as const;

      for (const [owner, ownUrl] of guidesByExam) {
        expect(isAllowedIndexedCorpusUrl(`${ownUrl}#page=4`, owner)).toBe(true);
        expect(isAllowedReferenceUrl(`${ownUrl}#page=4`, owner)).toBe(true);
        for (const [other, otherUrl] of guidesByExam) {
          if (other === owner) continue;
          expect(isAllowedIndexedCorpusUrl(otherUrl, owner), `${owner} indexed rejects ${other}`).toBe(
            false
          );
          expect(isAllowedReferenceUrl(otherUrl, owner), `${owner} ref rejects ${other}`).toBe(
            false
          );
        }
        expect(isAllowedIndexedCorpusUrl(CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL, owner)).toBe(false);
        expect(isAllowedIndexedCorpusUrl(CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL, owner)).toBe(false);
        expect(isAllowedReferenceUrl(CCAR_F_LEGACY_EXAM_GUIDE_PDF_URL, owner)).toBe(false);
        expect(isAllowedReferenceUrl(CCAR_F_CURRENT_EXAM_GUIDE_PDF_URL, owner)).toBe(false);
      }

      // demo-f guide URL is rejected when production or preview env is active
      expect(
        isAllowedReferenceUrl(DEMO_F_EXAM_GUIDE_PDF_URL, 'demo-f', {
          env: { NODE_ENV: 'production', INTROSPECT_TEST_ADAPTERS: '1' },
        })
      ).toBe(false);
      expect(
        isAllowedReferenceUrl(DEMO_F_EXAM_GUIDE_PDF_URL, 'demo-f', {
          env: { NODE_ENV: 'development', VERCEL_ENV: 'preview', INTROSPECT_TEST_ADAPTERS: '1' },
        })
      ).toBe(false);
      expect(
        isAllowedReferenceUrl(DEMO_F_EXAM_GUIDE_PDF_URL, 'demo-f', {
          env: { NODE_ENV: 'development', INTROSPECT_TEST_ADAPTERS: '1' },
        })
      ).toBe(true);
    });

    it('handles synthetic manifest with indexable external docs vs linkOnly: true entries accurately', () => {
      const syntheticManifest: PolicyManifestEntry[] = [
        {
          docSlug: 'exam-guide/ccdv-f-v1.1',
          sourceUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
          canonicalUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
          kind: 'exam_guide_pdf',
        },
        {
          docSlug: 'external/owasp-llm-top-10',
          sourceUrl: 'https://genai.owasp.org/llm-top-10/',
          canonicalUrl: 'https://genai.owasp.org/llm-top-10/',
          kind: 'html_article',
        },
        {
          docSlug: 'external/aws-circuit-breaker',
          sourceUrl:
            'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html',
          canonicalUrl:
            'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html',
          kind: 'html_article',
        },
        {
          docSlug: 'external/google-sre-overload',
          sourceUrl: 'https://sre.google/sre-book/handling-overload/',
          canonicalUrl: 'https://sre.google/sre-book/handling-overload/',
          kind: 'html_article',
          linkOnly: true,
        },
        {
          docSlug: 'external/azure-circuit-breaker',
          sourceUrl: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
          canonicalUrl: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
          kind: 'html_article',
          linkOnly: true,
        },
      ];

      expect(
        isAllowedIndexedCorpusUrl('https://genai.owasp.org/llm-top-10/', 'ccdv-f', {
          manifest: syntheticManifest,
        })
      ).toBe(true);
      expect(
        isAllowedIndexedCorpusUrl(
          'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html#pattern',
          'ccdv-f',
          { manifest: syntheticManifest }
        )
      ).toBe(true);

      // Unmanifested indexable NIST page fails Indexed-corpus, passes Reference-link
      expect(
        isAllowedIndexedCorpusUrl(
          'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf#page=10',
          'ccdv-f',
          { manifest: syntheticManifest }
        )
      ).toBe(false);
      expect(
        isAllowedReferenceUrl(
          'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf#page=10',
          'ccdv-f'
        )
      ).toBe(true);

      // linkOnly: true pages ALWAYS fail Indexed-corpus even when present on manifest
      expect(
        evaluateIndexedCorpusUrl('https://sre.google/sre-book/handling-overload/', 'ccdv-f', {
          manifest: syntheticManifest,
        }).allowed
      ).toBe(false);
      expect(
        evaluateIndexedCorpusUrl(
          'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
          'ccdv-f',
          { manifest: syntheticManifest }
        ).allowed
      ).toBe(false);
      // Even if a buggy manifest omits linkOnly: true for a Google SRE page, defense-in-depth still refuses it
      expect(
        isAllowedIndexedCorpusUrl('https://sre.google/sre-book/being-on-call/', 'ccdv-f', {
          manifest: [
            {
              docSlug: 'external/google-sre-oncall',
              sourceUrl: 'https://sre.google/sre-book/being-on-call/',
              canonicalUrl: 'https://sre.google/sre-book/being-on-call/',
              kind: 'html_article',
            },
          ],
        })
      ).toBe(false);
    });

    it('fails closed on unknown exam codes and builds canonical source-ref URLs deterministically', () => {
      expect(() =>
        isAllowedIndexedCorpusUrl('https://code.claude.com/docs/en/hooks', 'unknown-exam')
      ).toThrow(UnknownExamCodeError);
      expect(() => evaluateReferenceUrl('https://code.claude.com/docs/en/hooks', '')).toThrow(
        UnknownExamCodeError
      );

      expect(
        buildCanonicalUrlForManifestRef(
          { canonicalUrl: DEMO_F_EXAM_GUIDE_PDF_URL, kind: 'exam_guide_pdf' },
          'page-7-domain-3-tool-definitions'
        )
      ).toBe(`${DEMO_F_EXAM_GUIDE_PDF_URL}#page=7`);
      expect(
        buildCanonicalUrlForManifestRef(
          { canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop', kind: 'markdown' },
          'stop-reasons'
        )
      ).toBe('https://code.claude.com/docs/en/agent-sdk/agent-loop#stop-reasons');
    });
  });
});

describe('Widened manifest unions, contract corpusManifest + examWordPatterns, validateCorpusManifest, & #203 baseline', () => {
  it('widens SourcePortal (11), ProductArea (9), and narrows OfficialLlmsTxtManifest.portal', () => {
    expect(SOURCE_PORTALS).toEqual([
      'exam_guide',
      'code_docs',
      'platform_docs',
      'mcp_spec',
      'anthropic_research',
      'anthropic_articles',
      'owasp',
      'nist',
      'aws_docs',
      'google_sre',
      'azure_docs',
    ]);
    expect(PRODUCT_AREAS).toEqual([
      'agent-sdk',
      'claude-code',
      'anthropic-api',
      'mcp',
      'exam-guide',
      'security-governance',
      'reliability-resilience',
      'cloud-platforms',
      'evals-observability',
    ]);
    expect(OFFICIAL_LLMS_TXT_MANIFESTS.map((m) => m.portal)).toEqual([
      'code_docs',
      'platform_docs',
      'mcp_spec',
    ]);
  });

  it("binds ('ccar-f', '1.2') corpusManifest verbatim to 47-entry CURATED_CORPUS_MANIFEST (with optional external fields omitted), preserves #203 baseline hashes, and wires its 5 examWordPatterns", () => {
    const ccarf = getDefaultCcarFContract();
    expect(ccarf.corpusManifest).toBe(CURATED_CORPUS_MANIFEST);
    expect(ccarf.corpusManifest).toHaveLength(47);
    expect(ccarf.corpusManifest.map((e) => e.docSlug)).toEqual(ccarf.allowedDocSlugs);

    for (const entry of ccarf.corpusManifest) {
      expect('license' in entry, `${entry.docSlug} omits license`).toBe(false);
      expect('credit' in entry, `${entry.docSlug} omits credit`).toBe(false);
      expect('licenseUrl' in entry, `${entry.docSlug} omits licenseUrl`).toBe(false);
      expect('linkOnly' in entry, `${entry.docSlug} omits linkOnly`).toBe(false);
    }

    // #203 11-field baseline hash stays byte-for-byte unchanged
    const baseline = officialDocsBaseline as OfficialDocsBaselineManifest;
    expect(() => verifyOfficialDocsBaselineManifestIntegrity(baseline)).not.toThrow();
    expect(() => verifyOfficialDocsAgainstBaseline(ccarf.corpusManifest, baseline)).not.toThrow();

    // examWordPatterns match Architect Foundations' 5 canonical patterns
    expect(ccarf.examWordPatterns).toBe(CCAR_F_EXAM_WORD_PATTERNS);
    expect(ccarf.examWordPatterns).toHaveLength(5);
    expect(
      ccarf.examWordPatterns.map((p) => ({
        word: p.word,
        source: p.pattern.source,
        flags: p.pattern.flags,
      }))
    ).toEqual(
      EXAM_WORD_PATTERNS.map((p) => ({
        word: p.word,
        source: p.pattern.source,
        flags: p.pattern.flags,
      }))
    );
  });

  it("gives ('demo-f', '1.0') its exact 7-entry corpusManifest, test guide URL, reconciled allowedDocSlugs, and empty examWordPatterns", () => {
    const demo = getExamContract('demo-f', '1.0');
    expect(demo.guide.docSlug).toBe('exam-guide/demo-f-v1.0');
    expect(demo.guide.url).toBe(DEMO_F_EXAM_GUIDE_PDF_URL);
    expect(demo.examWordPatterns).toEqual([]);
    expect(demo.corpusManifest).toHaveLength(7);
    expect(demo.allowedDocSlugs).toEqual(demo.corpusManifest.map((e) => e.docSlug));
    expect(demo.allowedDocSlugs).not.toContain('exam-guide/ccar-f-v1.2');
    expect(demo.allowedDocSlugs).not.toContain('claude-code/hooks');

    expect(
      demo.corpusManifest.map((e) => ({
        docSlug: e.docSlug,
        kind: e.kind,
        sourcePortal: e.sourcePortal,
        productArea: e.productArea,
        examDomains: e.examDomains,
        taskStatements: e.taskStatements,
        scopeStatus: e.scopeStatus,
      }))
    ).toEqual([
      {
        docSlug: 'exam-guide/demo-f-v1.0',
        kind: 'exam_guide_pdf',
        sourcePortal: 'exam_guide',
        productArea: 'exam-guide',
        examDomains: [
          'demof-d1',
          'demof-d2',
          'demof-d3',
          'demof-d4',
          'demof-d5',
          'demof-d6',
          'demof-d7',
          'demof-d8',
        ],
        taskStatements: [
          'demof-ts-1',
          'demof-ts-2',
          'demof-ts-3',
          'demof-ts-4',
          'demof-ts-5',
          'demof-ts-6',
          'demof-ts-7',
          'demof-ts-8',
        ],
        scopeStatus: 'core',
      },
      {
        docSlug: 'agent-sdk/agent-loop',
        kind: 'markdown',
        sourcePortal: 'code_docs',
        productArea: 'agent-sdk',
        examDomains: ['demof-d3'],
        taskStatements: ['demof-ts-3'],
        scopeStatus: 'core',
      },
      {
        docSlug: 'agent-sdk/overview',
        kind: 'markdown',
        sourcePortal: 'code_docs',
        productArea: 'agent-sdk',
        examDomains: ['demof-d3'],
        taskStatements: ['demof-ts-3'],
        scopeStatus: 'core',
      },
      {
        docSlug: 'anthropic-research/building-effective-agents',
        kind: 'html_article',
        sourcePortal: 'anthropic_research',
        productArea: 'agent-sdk',
        examDomains: ['demof-d3'],
        taskStatements: ['demof-ts-3'],
        scopeStatus: 'core',
      },
      {
        docSlug: 'platform/handle-tool-calls',
        kind: 'markdown',
        sourcePortal: 'platform_docs',
        productArea: 'anthropic-api',
        examDomains: ['demof-d1'],
        taskStatements: ['demof-ts-1'],
        scopeStatus: 'core',
      },
      {
        docSlug: 'platform/handling-stop-reasons',
        kind: 'markdown',
        sourcePortal: 'platform_docs',
        productArea: 'anthropic-api',
        examDomains: ['demof-d1', 'demof-d3'],
        taskStatements: ['demof-ts-1', 'demof-ts-3'],
        scopeStatus: 'core',
      },
      {
        docSlug: 'platform/how-tool-use-works',
        kind: 'markdown',
        sourcePortal: 'platform_docs',
        productArea: 'anthropic-api',
        examDomains: ['demof-d2'],
        taskStatements: ['demof-ts-2'],
        scopeStatus: 'core',
      },
    ]);
  });

  it('validates ccar-f, demo-f, and synthetic multi-exam manifests via validateCorpusManifest', () => {
    // 1. Default ccar-f manifest passes
    expect(validateCorpusManifest(CURATED_CORPUS_MANIFEST)).toEqual({ valid: true, errors: [] });

    // 2. demo-f 7-entry manifest passes with examCode: 'demo-f'
    const demo = getExamContract('demo-f', '1.0');
    expect(validateCorpusManifest(demo.corpusManifest, { examCode: 'demo-f' })).toEqual({
      valid: true,
      errors: [],
    });

    // 3. Synthetic ccdv-f manifest with widened portals/areas & linkOnly: true Google SRE/Azure passes
    const validCcdvFManifest: CuratedDocEntry[] = [
      {
        docSlug: 'exam-guide/ccdv-f-v1.1',
        docTitle: 'Developer Foundations Exam Guide (v1.1)',
        sourceUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
        canonicalUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
        sourcePortal: 'exam_guide',
        examDomains: ['ccdvf-d1', 'ccdvf-d7'],
        taskStatements: ['ccdvf-ts-1'],
        productArea: 'exam-guide',
        scopeStatus: 'core',
        kind: 'exam_guide_pdf',
      },
      {
        docSlug: 'external/owasp-llm-top-10',
        docTitle: 'OWASP Top 10 for LLM Applications',
        sourceUrl: 'https://genai.owasp.org/llm-top-10/',
        canonicalUrl: 'https://genai.owasp.org/llm-top-10/',
        sourcePortal: 'owasp',
        examDomains: ['ccdvf-d6'],
        taskStatements: ['ccdvf-ts-6'],
        productArea: 'security-governance',
        scopeStatus: 'core',
        kind: 'html_article',
        license: 'CC BY-SA 4.0',
        credit: 'OWASP GenAI Security Project',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      },
      {
        docSlug: 'external/google-sre-overload',
        docTitle: 'Google SRE — Handling Overload',
        sourceUrl: 'https://sre.google/sre-book/handling-overload/',
        canonicalUrl: 'https://sre.google/sre-book/handling-overload/',
        sourcePortal: 'google_sre',
        examDomains: ['ccdvf-d7'],
        taskStatements: ['ccdvf-ts-7'],
        productArea: 'reliability-resilience',
        scopeStatus: 'core',
        kind: 'html_article',
        license: 'CC BY-NC-ND 4.0',
        credit: 'Google SRE',
        licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
        linkOnly: true,
      },
      {
        docSlug: 'external/azure-circuit-breaker',
        docTitle: 'Microsoft Azure — Circuit Breaker Pattern',
        sourceUrl: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
        canonicalUrl:
          'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
        sourcePortal: 'azure_docs',
        examDomains: ['ccdvf-d7'],
        taskStatements: ['ccdvf-ts-7'],
        productArea: 'cloud-platforms',
        scopeStatus: 'core',
        kind: 'html_article',
        license: 'Microsoft Learn Terms of Use',
        credit: 'Microsoft Learn',
        licenseUrl: 'https://learn.microsoft.com/en-us/legal/termsofuse',
        linkOnly: true,
      },
    ];
    expect(validateCorpusManifest(validCcdvFManifest, 'ccdv-f')).toEqual({
      valid: true,
      errors: [],
    });

    // 4. Rejects omitting linkOnly: true on Google SRE, cross-exam domain IDs, and ccar-f external/leaking URLs
    const missingLinkOnly = validateCorpusManifest(
      [
        {
          ...validCcdvFManifest[2],
          linkOnly: undefined,
        },
      ],
      'ccdv-f'
    );
    expect(missingLinkOnly.valid).toBe(false);
    expect(missingLinkOnly.errors.some((e) => e.includes('link-only'))).toBe(true);

    const wrongDomainForDemo = validateCorpusManifest(
      [
        {
          ...demo.corpusManifest[1],
          examDomains: ['d1'],
        },
      ],
      'demo-f'
    );
    expect(wrongDomainForDemo.valid).toBe(false);
    expect(wrongDomainForDemo.errors.some((e) => e.includes('invalid examDomains'))).toBe(true);

    const ccarfWithExternal = validateCorpusManifest(
      [
        {
          ...validCcdvFManifest[1],
          examDomains: ['d1'],
          taskStatements: ['1.1'],
        },
      ],
      'ccar-f'
    );
    expect(ccarfWithExternal.valid).toBe(false);

    const ccarfWithLeaking = validateCorpusManifest(
      [
        {
          docSlug: 'platform/claude-in-amazon-bedrock',
          docTitle: 'Claude on Amazon Bedrock',
          sourceUrl: `${CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS[0]}.md`,
          canonicalUrl: CCAR_F_EXPLICITLY_FORBIDDEN_PLATFORM_URLS[0],
          sourcePortal: 'platform_docs',
          examDomains: ['d1'],
          taskStatements: ['1.1'],
          productArea: 'cloud-platforms',
          scopeStatus: 'core',
          kind: 'markdown',
        },
      ],
      'ccar-f'
    );
    expect(ccarfWithLeaking.valid).toBe(false);
  });
});
