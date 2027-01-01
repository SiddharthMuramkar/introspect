import {
  getExamContract,
  hasExamContract,
  type ExamContract,
} from '../content/exam-contracts';
import { examOfId, normalizeExamCode } from '../content/exam-registry';
import {
  evaluateIndexedCorpusUrl,
  evaluateReferenceUrl,
  isAllowedReferenceUrl,
} from '../content/exam-url-policy';
import {
  EXAM_GUIDE_V1_2_PDF_URL,
  OUT_OF_SCOPE_SUBTREE_RULES,
  detectOutOfScopeSubtree,
  isAllowedOfficialHostUrl,
  type GuideUrlGateEnv,
  type SubtreeCheckResult,
} from '../lesson/official-urls';

export {
  EXAM_GUIDE_V1_2_PDF_URL,
  OUT_OF_SCOPE_SUBTREE_RULES,
  detectOutOfScopeSubtree,
  isAllowedOfficialHostUrl,
  type SubtreeCheckResult,
};

export const SOURCE_PORTALS = [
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
] as const;

export type SourcePortal = (typeof SOURCE_PORTALS)[number];

export type ScopeStatus = 'core' | 'in_scope' | 'conceptual_only' | 'out_of_scope_rule';

export const PRODUCT_AREAS = [
  'agent-sdk',
  'claude-code',
  'anthropic-api',
  'mcp',
  'exam-guide',
  'security-governance',
  'reliability-resilience',
  'cloud-platforms',
  'evals-observability',
] as const;

export type ProductArea = (typeof PRODUCT_AREAS)[number];

export interface CuratedDocEntry {
  docSlug: string;
  docTitle: string;
  sourceUrl: string;
  canonicalUrl: string;
  sourcePortal: SourcePortal;
  examDomains: string[];
  taskStatements: string[];
  productArea: ProductArea;
  scopeStatus: ScopeStatus;
  kind: 'markdown' | 'html_article' | 'exam_guide_pdf';
  /** If true, only ingest overview / non-implementation conceptual sections */
  overviewOnly?: boolean;
  /** Optional license label mirrored from Part 1 attribution registry for approved external docs */
  license?: string;
  /** Optional attribution credit mirrored from Part 1 attribution registry for approved external docs */
  credit?: string;
  /** Optional license URL mirrored from Part 1 attribution registry for approved external docs */
  licenseUrl?: string;
  /** When true, page is reference/link-only and must be refused for excerpt ingestion */
  linkOnly?: boolean;
}

export interface OfficialLlmsTxtManifest {
  portal: 'code_docs' | 'platform_docs' | 'mcp_spec';
  url: string;
  description: string;
}

export const DOC_VERSION = '2026-12-23';
export const EXAM_GUIDE_VERSION = '1.2';

export const OFFICIAL_LLMS_TXT_MANIFESTS: ReadonlyArray<OfficialLlmsTxtManifest> = [
  {
    portal: 'code_docs',
    url: 'https://code.claude.com/docs/llms.txt',
    description: 'Claude Code & Claude Agent SDK official documentation manifest',
  },
  {
    portal: 'platform_docs',
    url: 'https://platform.claude.com/docs/llms.txt',
    description: 'Claude Platform & Messages API official documentation manifest',
  },
  {
    portal: 'mcp_spec',
    url: 'https://modelcontextprotocol.io/llms.txt',
    description: 'Model Context Protocol official specification manifest',
  },
];

/**
 * Full curated CCA-F v1.2 official corpus manifest covering:
 * - All 5 Exam Domains (d1–d5)
 * - All 30 Task Statements (1.1–5.6) in dedicated official docs
 * - Official Claude Code, Claude Platform, MCP, Anthropic Research, and Exam Guide v1.2 sources
 * - Explicit scope_status ('core', 'conceptual_only')
 * - Zero Exam Guide §9 sample questions and zero §17 out-of-scope doc subtrees.
 */
export const CURATED_CORPUS_MANIFEST: CuratedDocEntry[] = [
  // === Exam Guide v1.2 PDF (§3–§8 & §17 only; §9 sample items strictly excluded) ===
  {
    docSlug: 'exam-guide/ccar-f-v1.2',
    docTitle: 'Claude Certified Architect – Foundations Exam Guide (v1.2)',
    sourceUrl: EXAM_GUIDE_V1_2_PDF_URL,
    canonicalUrl: EXAM_GUIDE_V1_2_PDF_URL,
    sourcePortal: 'exam_guide',
    examDomains: ['d1', 'd2', 'd3', 'd4', 'd5'],
    taskStatements: [
      '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7',
      '2.1', '2.2', '2.3', '2.4', '2.5',
      '3.1', '3.2', '3.3', '3.4', '3.5', '3.6',
      '4.1', '4.2', '4.3', '4.4', '4.5', '4.6',
      '5.1', '5.2', '5.3', '5.4', '5.5', '5.6',
    ],
    productArea: 'exam-guide',
    scopeStatus: 'core',
    kind: 'exam_guide_pdf',
  },

  // === Domain 1: Agentic Architecture & Orchestration (1.1–1.7) ===
  {
    docSlug: 'agent-sdk/hooks',
    docTitle: 'Claude Agent SDK — Hooks',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.4', '1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/hooks',
    docTitle: 'Claude Code — Hooks Reference',
    sourceUrl: 'https://code.claude.com/docs/en/hooks.md',
    canonicalUrl: 'https://code.claude.com/docs/en/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1', 'd3'],
    taskStatements: ['1.5', '3.1'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/hooks-guide',
    docTitle: 'Claude Code — Automate Workflows with Hooks',
    sourceUrl: 'https://code.claude.com/docs/en/hooks-guide.md',
    canonicalUrl: 'https://code.claude.com/docs/en/hooks-guide',
    sourcePortal: 'code_docs',
    examDomains: ['d1', 'd3'],
    taskStatements: ['1.5', '3.1'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1', '1.4'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/overview',
    docTitle: 'Claude Agent SDK — Overview',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/overview.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/overview',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1', '1.6', '1.7'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/permissions',
    docTitle: 'Claude Agent SDK — Permissions',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/permissions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/permissions',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.4', '1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/user-input',
    docTitle: 'Claude Agent SDK — Handle Approvals and User Input',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/user-input.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/user-input',
    sourcePortal: 'code_docs',
    examDomains: ['d1', 'd5'],
    taskStatements: ['1.4', '5.2'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/subagents',
    docTitle: 'Claude Agent SDK — Subagents',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/subagents.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/subagents',
    sourcePortal: 'code_docs',
    examDomains: ['d1', 'd5'],
    taskStatements: ['1.2', '1.3', '1.6', '5.3'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/sub-agents',
    docTitle: 'Claude Code — Create Custom Subagents',
    sourceUrl: 'https://code.claude.com/docs/en/sub-agents.md',
    canonicalUrl: 'https://code.claude.com/docs/en/sub-agents',
    sourcePortal: 'code_docs',
    examDomains: ['d1', 'd3'],
    taskStatements: ['1.2', '1.3', '3.2'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/sessions',
    docTitle: 'Claude Agent SDK — Sessions',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/sessions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/sessions',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.3', '1.7'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
    sourcePortal: 'platform_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },

  // === Domain 2: Tool Design & MCP Integration (2.1–2.5) ===
  {
    docSlug: 'platform/how-tool-use-works',
    docTitle: 'Claude API — How to Implement Tool Use',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
    sourcePortal: 'platform_docs',
    examDomains: ['d2'],
    taskStatements: ['2.1', '2.3'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/define-tools',
    docTitle: 'Claude API — Define Tools',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools',
    sourcePortal: 'platform_docs',
    examDomains: ['d2'],
    taskStatements: ['2.1', '2.3'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/handle-tool-calls',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
    sourcePortal: 'platform_docs',
    examDomains: ['d2'],
    taskStatements: ['2.2', '2.3'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/tool-search-tool',
    docTitle: 'Claude API — Tool Search Tool',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool',
    sourcePortal: 'platform_docs',
    examDomains: ['d2'],
    taskStatements: ['2.1', '2.3'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/mcp',
    docTitle: 'Claude Code — Connect to MCP Servers',
    sourceUrl: 'https://code.claude.com/docs/en/mcp.md',
    canonicalUrl: 'https://code.claude.com/docs/en/mcp',
    sourcePortal: 'code_docs',
    examDomains: ['d2'],
    taskStatements: ['2.4'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/mcp',
    docTitle: 'Claude Agent SDK — Connect to MCP Servers',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/mcp.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/mcp',
    sourcePortal: 'code_docs',
    examDomains: ['d2'],
    taskStatements: ['2.4'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/tools-reference',
    docTitle: 'Claude Code — Built-In Tools Reference',
    sourceUrl: 'https://code.claude.com/docs/en/tools-reference.md',
    canonicalUrl: 'https://code.claude.com/docs/en/tools-reference',
    sourcePortal: 'code_docs',
    examDomains: ['d2'],
    taskStatements: ['2.5'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/spec-server-tools',
    docTitle: 'MCP Specification (2026-07-28) — Server Tools',
    sourceUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools.md',
    canonicalUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools',
    sourcePortal: 'mcp_spec',
    examDomains: ['d2'],
    taskStatements: ['2.1', '2.2'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/spec-server-resources',
    docTitle: 'MCP Specification (2026-07-28) — Server Resources',
    sourceUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/resources.md',
    canonicalUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/resources',
    sourcePortal: 'mcp_spec',
    examDomains: ['d2'],
    taskStatements: ['2.4'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/architecture-overview',
    docTitle: 'MCP — Architecture Overview',
    sourceUrl: 'https://modelcontextprotocol.io/docs/learn/architecture.md',
    canonicalUrl: 'https://modelcontextprotocol.io/docs/learn/architecture',
    sourcePortal: 'mcp_spec',
    examDomains: ['d2'],
    taskStatements: ['2.4'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },

  // === Domain 3: Claude Code Configuration & Workflows (3.1–3.6) ===
  {
    docSlug: 'claude-code/memory',
    docTitle: 'Claude Code — Memory, CLAUDE.md, and Path Rules',
    sourceUrl: 'https://code.claude.com/docs/en/memory.md',
    canonicalUrl: 'https://code.claude.com/docs/en/memory',
    sourcePortal: 'code_docs',
    examDomains: ['d3'],
    taskStatements: ['3.1', '3.3'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/settings',
    docTitle: 'Claude Code — Settings & Configuration Precedence',
    sourceUrl: 'https://code.claude.com/docs/en/settings.md',
    canonicalUrl: 'https://code.claude.com/docs/en/settings',
    sourcePortal: 'code_docs',
    examDomains: ['d3'],
    taskStatements: ['3.1'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/permissions',
    docTitle: 'Claude Code — Permissions & Settings Rules',
    sourceUrl: 'https://code.claude.com/docs/en/permissions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/permissions',
    sourcePortal: 'code_docs',
    examDomains: ['d3'],
    taskStatements: ['3.1'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/skills',
    docTitle: 'Claude Code — Extend with Skills',
    sourceUrl: 'https://code.claude.com/docs/en/skills.md',
    canonicalUrl: 'https://code.claude.com/docs/en/skills',
    sourcePortal: 'code_docs',
    examDomains: ['d3'],
    taskStatements: ['3.2'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/common-workflows',
    docTitle: 'Claude Code — Common Workflows (Plan Mode & Iterative Refinement)',
    sourceUrl: 'https://code.claude.com/docs/en/common-workflows.md',
    canonicalUrl: 'https://code.claude.com/docs/en/common-workflows',
    sourcePortal: 'code_docs',
    examDomains: ['d3', 'd5'],
    taskStatements: ['3.4', '3.5', '5.4'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/best-practices',
    docTitle: 'Claude Code — Best Practices for Agentic Coding',
    sourceUrl: 'https://code.claude.com/docs/en/best-practices.md',
    canonicalUrl: 'https://code.claude.com/docs/en/best-practices',
    sourcePortal: 'code_docs',
    examDomains: ['d3', 'd5'],
    taskStatements: ['3.4', '3.5', '5.4'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/headless',
    docTitle: 'Claude Code — Run Programmatically (CI/CD & Headless)',
    sourceUrl: 'https://code.claude.com/docs/en/headless.md',
    canonicalUrl: 'https://code.claude.com/docs/en/headless',
    sourcePortal: 'code_docs',
    examDomains: ['d3'],
    taskStatements: ['3.6'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/code-review-customize',
    docTitle: 'Claude Code — Customize Code Review (REVIEW.md)',
    sourceUrl: 'https://code.claude.com/docs/en/code-review-customize.md',
    canonicalUrl: 'https://code.claude.com/docs/en/code-review-customize',
    sourcePortal: 'code_docs',
    examDomains: ['d3', 'd4'],
    taskStatements: ['3.6', '4.6'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/github-actions',
    docTitle: 'Claude Code — GitHub Actions CI/CD Integration',
    sourceUrl: 'https://code.claude.com/docs/en/github-actions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/github-actions',
    sourcePortal: 'code_docs',
    examDomains: ['d3'],
    taskStatements: ['3.6'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },

  // === Domain 4: Prompt Engineering & Structured Output (4.1–4.6) ===
  {
    docSlug: 'platform/prompt-engineering-be-clear',
    docTitle: 'Claude API — Be Clear, Direct, and Explicit',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct',
    sourcePortal: 'platform_docs',
    examDomains: ['d4'],
    taskStatements: ['4.1'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/prompt-engineering-xml-tags',
    docTitle: 'Claude API — Use XML Tags to Structure Prompts',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/use-xml-tags.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/use-xml-tags',
    sourcePortal: 'platform_docs',
    examDomains: ['d4'],
    taskStatements: ['4.1'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/multishot-prompting',
    docTitle: 'Claude API — Multishot (Few-Shot) Prompting',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/multishot-prompting.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/multishot-prompting',
    sourcePortal: 'platform_docs',
    examDomains: ['d4'],
    taskStatements: ['4.2'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/structured-outputs',
    docTitle: 'Claude API — Structured Outputs',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs',
    sourcePortal: 'platform_docs',
    examDomains: ['d4'],
    taskStatements: ['4.3', '4.4'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/structured-outputs-troubleshooting',
    docTitle: 'Claude API — Structured Outputs Troubleshooting',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/troubleshooting.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/troubleshooting',
    sourcePortal: 'platform_docs',
    examDomains: ['d4'],
    taskStatements: ['4.3'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/chain-prompts',
    docTitle: 'Claude API — Chain Complex Prompts & Multi-Pass Verification',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/chain-prompts.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/chain-prompts',
    sourcePortal: 'platform_docs',
    examDomains: ['d4'],
    taskStatements: ['4.4', '4.6'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/batch-processing',
    docTitle: 'Claude API — Message Batches API',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/batch-processing.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/batch-processing',
    sourcePortal: 'platform_docs',
    examDomains: ['d4'],
    taskStatements: ['4.5'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/reduce-hallucinations',
    docTitle: 'Claude API — Reduce Hallucinations & Grounding',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations',
    sourcePortal: 'platform_docs',
    examDomains: ['d4', 'd5'],
    taskStatements: ['4.2', '4.3', '5.2', '5.5', '5.6'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },

  // === Domain 5: Context Management & Reliability (5.1–5.6) ===
  {
    docSlug: 'platform/compaction',
    docTitle: 'Claude API — Context Compaction',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction',
    sourcePortal: 'platform_docs',
    examDomains: ['d5'],
    taskStatements: ['5.1', '5.4'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/preserved-thinking-prefix-checks',
    docTitle: 'Claude API — Preserved Thinking Prefix Checks',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks',
    sourcePortal: 'platform_docs',
    examDomains: ['d5'],
    taskStatements: ['5.1'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/context-window',
    docTitle: 'Claude Code — Context Window Management',
    sourceUrl: 'https://code.claude.com/docs/en/context-window.md',
    canonicalUrl: 'https://code.claude.com/docs/en/context-window',
    sourcePortal: 'code_docs',
    examDomains: ['d5'],
    taskStatements: ['5.1', '5.4'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/citations',
    docTitle: 'Claude API — Citations & Source Provenance',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/citations.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/citations',
    sourcePortal: 'platform_docs',
    examDomains: ['d5'],
    taskStatements: ['5.6'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/prompt-caching-overview',
    docTitle: 'Claude API — Prompt Caching (Conceptual Overview Only)',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
    sourcePortal: 'platform_docs',
    examDomains: ['d5'],
    taskStatements: ['5.1'],
    productArea: 'anthropic-api',
    scopeStatus: 'conceptual_only',
    kind: 'markdown',
    overviewOnly: true,
  },

  // === Approved Anthropic Engineering Essays & Articles ===
  {
    docSlug: 'anthropic-research/building-effective-agents',
    docTitle: 'Anthropic Research — Building Effective Agents',
    sourceUrl: 'https://www.anthropic.com/research/building-effective-agents',
    canonicalUrl: 'https://www.anthropic.com/research/building-effective-agents',
    sourcePortal: 'anthropic_research',
    examDomains: ['d1', 'd4', 'd5'],
    taskStatements: ['1.1', '1.6', '4.6', '5.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'anthropic-research/multi-agent-research-system',
    docTitle: 'Anthropic Research — How We Built Our Multi-Agent Research System',
    sourceUrl: 'https://www.anthropic.com/research/multi-agent-research-system',
    canonicalUrl: 'https://www.anthropic.com/research/multi-agent-research-system',
    sourcePortal: 'anthropic_research',
    examDomains: ['d1', 'd5'],
    taskStatements: ['1.2', '1.3', '5.3', '5.6'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'anthropic-articles/effective-context-engineering',
    docTitle: 'Anthropic — Effective Context Engineering for AI Agents',
    sourceUrl: 'https://www.anthropic.com/research/effective-context-engineering-for-ai-agents',
    canonicalUrl: 'https://www.anthropic.com/research/effective-context-engineering-for-ai-agents',
    sourcePortal: 'anthropic_research',
    examDomains: ['d5'],
    taskStatements: ['5.1', '5.4', '5.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
];

const STAGING_DOC_SLUGS = new Set([
  'exam-guide/ccar-f-v1.2',
  'agent-sdk/hooks',
  'claude-code/hooks',
  'claude-code/hooks-guide',
  'agent-sdk/agent-loop',
  'agent-sdk/permissions',
  'agent-sdk/user-input',
  'agent-sdk/subagents',
  'agent-sdk/sessions',
  'platform/handling-stop-reasons',
  'platform/how-tool-use-works',
  'platform/define-tools',
  'platform/handle-tool-calls',
  'claude-code/mcp',
  'claude-code/tools-reference',
  'mcp/spec-server-tools',
  'mcp/spec-server-resources',
  'claude-code/memory',
  'claude-code/permissions',
  'claude-code/skills',
  'claude-code/headless',
  'claude-code/code-review-customize',
  'platform/structured-outputs',
  'platform/batch-processing',
  'platform/reduce-hallucinations',
  'platform/compaction',
  'claude-code/context-window',
  'platform/prompt-caching-overview',
]);

/**
 * Compact 28-source staging slice (used by `scripts/corpus-ingest.ts --manifest staging`).
 */
export const STAGING_CORPUS_MANIFEST: CuratedDocEntry[] = CURATED_CORPUS_MANIFEST.filter((e) =>
  STAGING_DOC_SLUGS.has(e.docSlug)
);

/**
 * Approved citation URL check (amends ADR-0002, #211):
 * Delegates to Part 2's per-exam Reference-link rule (defaulting to `'ccar-f'` for
 * legacy callers), enforcing exam-scoped off-limits subtrees, guide isolation, and
 * `ccar-f`'s five explicitly-forbidden platform URLs.
 */
export function isApprovedCitationUrl(rawUrl: string, examCode = 'ccar-f'): boolean {
  return isAllowedReferenceUrl(rawUrl, examCode);
}

export type ManifestValidationContractContext = Pick<
  ExamContract,
  'examCode' | 'guideVersion' | 'examDomains' | 'offLimitsPolicy'
>;

export interface ValidateCorpusManifestOptions {
  /** Canonical exam code or alias (defaults to `'ccar-f'`). */
  examCode?: string;
  /** Optional guide version for contract lookup (defaults to `'1.2'` for `ccar-f`, `'1.1'` for `ccdv-f`, `'1.0'` for `demo-f`). */
  guideVersion?: string;
  /** Optional explicit ExamContract (e.g., synthetic contract for unregistered exams in tests). */
  contract?: ManifestValidationContractContext;
  /** Optional env override for deterministic testing of the `demo-f` test-adapter gate. */
  env?: GuideUrlGateEnv;
}

const VALID_SOURCE_PORTALS: ReadonlySet<string> = new Set(SOURCE_PORTALS);
const VALID_PRODUCT_AREAS: ReadonlySet<string> = new Set(PRODUCT_AREAS);
const VALID_SCOPE_STATUSES: ReadonlySet<string> = new Set<ScopeStatus>([
  'core',
  'in_scope',
  'conceptual_only',
  'out_of_scope_rule',
]);
const VALID_DOC_KINDS: ReadonlySet<string> = new Set<CuratedDocEntry['kind']>([
  'markdown',
  'html_article',
  'exam_guide_pdf',
]);

/**
 * Validates an entire corpus manifest before ingestion against the target exam/contract context
 * (defaulting to `'ccar-f'`):
 * - Checks non-empty unique `docSlug`, widened `SourcePortal` (11) & `ProductArea` (9),
 *   `scopeStatus`, `kind`, and `taskStatements`.
 * - Checks `examDomains` against the contract's domain IDs (or exam-prefixed IDs for an
 *   unregistered production exam without an explicit contract override).
 * - Checks entry URLs against the exam's Part 2 rules:
 *   - non-`linkOnly` entries -> Part 2 **Indexed-corpus rule**
 *   - `linkOnly: true` entries -> Part 2 **Reference-link rule** (while `ingestCorpus`
 *     refuses `linkOnly: true` entries for excerpt ingestion).
 */
export function validateCorpusManifest(
  manifest: ReadonlyArray<CuratedDocEntry>,
  options?: string | ValidateCorpusManifestOptions
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (manifest.length === 0) {
    errors.push('Corpus manifest cannot be empty');
    return { valid: false, errors };
  }

  const normalizedOptions: ValidateCorpusManifestOptions =
    typeof options === 'string' ? { examCode: options } : (options ?? {});
  const resolvedExamCode = normalizeExamCode(
    normalizedOptions.examCode ?? normalizedOptions.contract?.examCode ?? 'ccar-f'
  );
  const defaultGuideVersion =
    resolvedExamCode === 'ccar-f'
      ? '1.2'
      : resolvedExamCode === 'ccdv-f'
        ? '1.1'
        : resolvedExamCode === 'demo-f'
          ? '1.0'
          : undefined;
  const resolvedGuideVersion =
    normalizedOptions.guideVersion?.trim() ||
    normalizedOptions.contract?.guideVersion ||
    defaultGuideVersion;
  const resolvedContract: ManifestValidationContractContext | null =
    normalizedOptions.contract ??
    (resolvedGuideVersion && hasExamContract(resolvedExamCode, resolvedGuideVersion)
      ? getExamContract(resolvedExamCode, resolvedGuideVersion)
      : null);

  const validDomains: ReadonlySet<string> | null = resolvedContract
    ? new Set(resolvedContract.examDomains.map((d) => d.domainId))
    : null;

  const seenSlugs = new Set<string>();

  for (const entry of manifest) {
    if (!entry.docSlug || !entry.docSlug.trim()) {
      errors.push('Manifest entry has empty docSlug');
      continue;
    }
    if (seenSlugs.has(entry.docSlug)) {
      errors.push(`Duplicate docSlug "${entry.docSlug}" in corpus manifest`);
    }
    seenSlugs.add(entry.docSlug);

    if (!VALID_SOURCE_PORTALS.has(entry.sourcePortal)) {
      errors.push(
        `Entry "${entry.docSlug}" has invalid sourcePortal "${String(entry.sourcePortal)}"`
      );
    }
    if (!VALID_PRODUCT_AREAS.has(entry.productArea)) {
      errors.push(
        `Entry "${entry.docSlug}" has invalid productArea "${String(entry.productArea)}"`
      );
    }
    if (!VALID_SCOPE_STATUSES.has(entry.scopeStatus)) {
      errors.push(
        `Entry "${entry.docSlug}" has invalid scopeStatus "${String(entry.scopeStatus)}"`
      );
    }
    if (!VALID_DOC_KINDS.has(entry.kind)) {
      errors.push(`Entry "${entry.docSlug}" has invalid kind "${String(entry.kind)}"`);
    }

    const urlPolicyOptions = {
      guideVersion: resolvedGuideVersion,
      contract: resolvedContract ?? undefined,
      manifest,
      docSlug: entry.docSlug,
      env: normalizedOptions.env,
    };
    const evaluateUrl = entry.linkOnly === true ? evaluateReferenceUrl : evaluateIndexedCorpusUrl;

    const sourceResult = evaluateUrl(entry.sourceUrl, resolvedExamCode, urlPolicyOptions);
    if (!sourceResult.allowed) {
      errors.push(
        `Entry "${entry.docSlug}" has disallowed sourceUrl "${entry.sourceUrl}"${sourceResult.reason ? `: ${sourceResult.reason}` : ''}`
      );
    }
    const canonicalResult = evaluateUrl(entry.canonicalUrl, resolvedExamCode, urlPolicyOptions);
    if (!canonicalResult.allowed) {
      errors.push(
        `Entry "${entry.docSlug}" has disallowed canonicalUrl "${entry.canonicalUrl}"${canonicalResult.reason ? `: ${canonicalResult.reason}` : ''}`
      );
    }

    const hasInvalidDomain =
      entry.examDomains.length === 0 ||
      entry.examDomains.some((d) => {
        if (typeof d !== 'string' || d.trim().length === 0) return true;
        if (validDomains) return !validDomains.has(d);
        try {
          return examOfId(d) !== resolvedExamCode;
        } catch {
          return true;
        }
      });
    if (hasInvalidDomain) {
      errors.push(
        `Entry "${entry.docSlug}" has invalid examDomains for exam "${resolvedExamCode}"`
      );
    }

    if (entry.taskStatements.length === 0) {
      errors.push(`Entry "${entry.docSlug}" must list at least one Task Statement`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
