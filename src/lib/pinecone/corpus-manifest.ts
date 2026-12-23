export type SourcePortal =
  | 'exam_guide'
  | 'code_docs'
  | 'platform_docs'
  | 'mcp_spec'
  | 'anthropic_research';

export type ScopeStatus = 'in_scope' | 'conceptual_only' | 'out_of_scope_rule';

export type ProductArea =
  | 'agent-sdk'
  | 'claude-code'
  | 'anthropic-api'
  | 'mcp'
  | 'exam-guide';

export interface CuratedDocEntry {
  docSlug: string;
  docTitle: string;
  sourceUrl: string;
  canonicalUrl: string;
  sourcePortal: SourcePortal;
  examDomains: Array<'d1' | 'd2' | 'd3' | 'd4' | 'd5'>;
  taskStatements: string[];
  productArea: ProductArea;
  scopeStatus: ScopeStatus;
  kind: 'markdown' | 'exam_guide_pdf';
  /** If true, only ingest overview / non-implementation conceptual sections */
  overviewOnly?: boolean;
}

export const EXAM_GUIDE_V1_2_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf';

export const DOC_VERSION = '2026-12-23';
export const EXAM_GUIDE_VERSION = '1.2';

/**
 * Curated 27-source multi-domain official staging slice for Issue #12:
 * - Covers ALL 5 Exam Domains (d1–d5)
 * - Includes ALL Topic 1.3 · Lesson 3 sources (hooks, agent-loop, permissions, user-input)
 * - Includes Exam Guide v1.2 §4–§8 & §17 (explicitly excluding §9 12 public sample items)
 * - Every answerable query in the 28-query golden retrieval eval maps to a source in this slice.
 */
export const STAGING_CORPUS_MANIFEST: CuratedDocEntry[] = [
  // === Exam Guide v1.2 PDF (§4–§8 & §17 only; §9 sample items excluded) ===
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
    scopeStatus: 'in_scope',
    kind: 'exam_guide_pdf',
  },

  // === Domain 1 (including ALL Topic 1.3 · Lesson 3 core sources) ===
  {
    docSlug: 'agent-sdk/hooks',
    docTitle: 'Claude Agent SDK — Hooks',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.4', '1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/subagents',
    docTitle: 'Claude Agent SDK — Subagents',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/subagents.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/subagents',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.2', '1.3', '1.6'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
    kind: 'markdown',
  },

  // === Domain 2: Tool Design & MCP Integration ===
  {
    docSlug: 'platform/how-tool-use-works',
    docTitle: 'Claude API — How to Implement Tool Use',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
    sourcePortal: 'platform_docs',
    examDomains: ['d2'],
    taskStatements: ['2.1', '2.3'],
    productArea: 'anthropic-api',
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
    kind: 'markdown',
  },

  // === Domain 3: Claude Code Configuration & Workflows ===
  {
    docSlug: 'claude-code/memory',
    docTitle: 'Claude Code — Memory, CLAUDE.md, and Path Rules',
    sourceUrl: 'https://code.claude.com/docs/en/memory.md',
    canonicalUrl: 'https://code.claude.com/docs/en/memory',
    sourcePortal: 'code_docs',
    examDomains: ['d3'],
    taskStatements: ['3.1', '3.3'],
    productArea: 'claude-code',
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/code-review-customize',
    docTitle: 'Claude Code — Customize Code Review (REVIEW.md)',
    sourceUrl: 'https://code.claude.com/docs/en/code-review-customize.md',
    canonicalUrl: 'https://code.claude.com/docs/en/code-review-customize',
    sourcePortal: 'code_docs',
    examDomains: ['d3'],
    taskStatements: ['3.6'],
    productArea: 'claude-code',
    scopeStatus: 'in_scope',
    kind: 'markdown',
  },

  // === Domain 4: Prompt Engineering & Structured Output ===
  {
    docSlug: 'platform/structured-outputs',
    docTitle: 'Claude API — Structured Outputs',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs',
    sourcePortal: 'platform_docs',
    examDomains: ['d4'],
    taskStatements: ['4.3', '4.4'],
    productArea: 'anthropic-api',
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/reduce-hallucinations',
    docTitle: 'Claude API — Reduce Hallucinations & Grounding',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations',
    sourcePortal: 'platform_docs',
    examDomains: ['d4', 'd5'],
    taskStatements: ['4.2', '4.3', '5.6'],
    productArea: 'anthropic-api',
    scopeStatus: 'in_scope',
    kind: 'markdown',
  },

  // === Domain 5: Context Management & Reliability ===
  {
    docSlug: 'platform/compaction',
    docTitle: 'Claude API — Context Compaction',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction',
    sourcePortal: 'platform_docs',
    examDomains: ['d5'],
    taskStatements: ['5.1', '5.4'],
    productArea: 'anthropic-api',
    scopeStatus: 'in_scope',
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
    scopeStatus: 'in_scope',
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
];

/**
 * Approved official citation domain allowlist locked in Issue #10.
 * Server resolves [n] handles strictly against this allowlist and strips any unverified URLs.
 */
export function isApprovedCitationUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname;

    if (host === 'code.claude.com') return true;
    if (host === 'platform.claude.com') return true;
    if (host === 'modelcontextprotocol.io') return true;
    if (host === 'www.anthropic.com' && path.startsWith('/research/')) return true;
    if (host === 'claude.com' && path.startsWith('/resources/articles/')) return true;
    if (
      rawUrl.startsWith(EXAM_GUIDE_V1_2_PDF_URL) &&
      (parsed.hash === '' || /^#page=\d+$/.test(parsed.hash))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
