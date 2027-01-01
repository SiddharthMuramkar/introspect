import { CCAR_P_EXAM_GUIDE_PDF_URL } from '../lesson/official-urls';
import type { CuratedDocEntry } from '../pinecone/corpus-manifest';
import type {
  ExamContractTaskStatement,
  ExamGoldenRetrievalQuery,
  RegisteredExamContract,
  RegisteredExamContractDomain,
} from './exam-contracts';
import { buildTopicSources, type TopicSourceBlock } from './topic-source-blocks';

/**
 * Architect – Professional contract for `('ccar-p', '1.1')` (#256).
 *
 * SERVER-ONLY MODULE, like `exam-contracts.ts`, which registers it. `learner_label` lines live here
 * only, never in the public `syllabus.yaml`.
 */

const GUIDE_DOC_SLUG = 'exam-guide/ccar-p-v1.1';

const EXAM_DOMAINS: readonly RegisteredExamContractDomain[] = [
  {
    domainId: 'ccarp-d1',
    code: 'D1',
    title: 'Solution Design and Architecture',
    weightPercent: 18,
    barLabel: 'Design',
    plainLabel: 'Choosing the right design',
    shortLabel: 'Design',
    plainLine: 'Choosing the right design',
    displayOrder: 1,
    plannedTopicCount: 2,
  },
  {
    domainId: 'ccarp-d2',
    code: 'D2',
    title: 'Claude Models, Prompting, and Context Engineering',
    weightPercent: 13,
    barLabel: 'Models',
    plainLabel: 'Choosing a model and what to send it',
    shortLabel: 'Models',
    plainLine: 'Choosing a model and what to send it',
    displayOrder: 2,
    plannedTopicCount: 1,
  },
  {
    domainId: 'ccarp-d3',
    code: 'D3',
    title: 'Integration',
    weightPercent: 21,
    barLabel: 'Connect',
    plainLabel: 'Connecting Claude to your systems',
    shortLabel: 'Connect',
    plainLine: 'Connecting Claude to your systems',
    displayOrder: 3,
    plannedTopicCount: 2,
  },
  {
    domainId: 'ccarp-d4',
    code: 'D4',
    title: 'Evaluation, Testing, and Optimization',
    weightPercent: 17,
    barLabel: 'Testing',
    plainLabel: 'Testing, fixing and speeding up an app',
    shortLabel: 'Testing',
    plainLine: 'Testing, fixing and speeding up an app',
    displayOrder: 4,
    plannedTopicCount: 2,
  },
  {
    domainId: 'ccarp-d5',
    code: 'D5',
    title: 'Governance, Safety, and Risk Management',
    weightPercent: 16,
    barLabel: 'Safety',
    plainLabel: 'Keeping it safe, fair and within the rules',
    shortLabel: 'Safety',
    plainLine: 'Keeping it safe, fair and within the rules',
    displayOrder: 5,
    plannedTopicCount: 2,
  },
  {
    domainId: 'ccarp-d6',
    code: 'D6',
    title: 'Stakeholder Communication and Lifecycle Management',
    weightPercent: 7,
    barLabel: 'Handover',
    plainLabel: 'Explaining a design and handing it over',
    shortLabel: 'Handover',
    plainLine: 'Explaining a design and handing it over',
    displayOrder: 6,
    plannedTopicCount: 1,
  },
  {
    domainId: 'ccarp-d7',
    code: 'D7',
    title: 'Developer Productivity and Operational Enablement',
    weightPercent: 8,
    barLabel: 'Teams',
    plainLabel: 'Claude Code for many teams',
    shortLabel: 'Teams',
    plainLine: 'Claude Code for many teams',
    displayOrder: 7,
    plannedTopicCount: 1,
  },
];

const TASK_STATEMENTS: readonly ExamContractTaskStatement[] = [
  {
    taskStatementId: 'ccarp-delegation-between-claude-and-humans',
    domainId: 'ccarp-d1',
    title: 'Task Delegation Between Claude and Humans',
    learner_label: 'Decide which parts Claude handles, which need a person and who answers',
    displayOrder: 1,
  },
  {
    taskStatementId: 'ccarp-end-to-end-architecture-evaluation',
    domainId: 'ccarp-d1',
    title: 'End-to-End Architecture Evaluation',
    learner_label: 'Check a whole design for scale, upkeep and access, and find what breaks first',
    displayOrder: 2,
  },
  {
    taskStatementId: 'ccarp-architectural-pattern-selection',
    domainId: 'ccarp-d1',
    title: 'Architectural Pattern Selection',
    learner_label: 'Choose between one call, fixed steps, an agent and a shared Skill',
    displayOrder: 3,
  },
  {
    taskStatementId: 'ccarp-orchestrator-and-subagent-decomposition',
    domainId: 'ccarp-d1',
    title: 'Orchestrator and Subagent Decomposition',
    learner_label: 'Split work across a lead agent and helpers so you can trace and recover',
    displayOrder: 4,
  },
  {
    taskStatementId: 'ccarp-value-based-architectural-decisions',
    domainId: 'ccarp-d1',
    title: 'Value-Based Architectural Decisions',
    learner_label: 'Pick the design that pays off within your cost and speed limits',
    displayOrder: 5,
  },
  {
    taskStatementId: 'ccarp-deployment-surface-and-agent-runtime-selection',
    domainId: 'ccarp-d1',
    title: 'Deployment Surface and Agent Runtime Selection',
    learner_label: 'Choose which cloud and runtime run Claude under your data and ops rules',
    displayOrder: 6,
  },
  {
    taskStatementId: 'ccarp-model-tier-selection',
    domainId: 'ccarp-d2',
    title: 'Model Tier Selection',
    learner_label: 'Choose the cheapest model that meets every speed, quality and data rule',
    displayOrder: 7,
  },
  {
    taskStatementId: 'ccarp-system-prompt-diagnosis-and-revision',
    domainId: 'ccarp-d2',
    title: 'System Prompt Diagnosis and Revision',
    learner_label: 'Find what is missing in a system prompt and tighten it without breaking good cases',
    displayOrder: 8,
  },
  {
    taskStatementId: 'ccarp-prompting-technique-selection',
    domainId: 'ccarp-d2',
    title: 'Prompting Technique Selection',
    learner_label: 'Match the prompting method to the failure without wasting tokens',
    displayOrder: 9,
  },
  {
    taskStatementId: 'ccarp-context-composition-and-token-economics',
    domainId: 'ccarp-d2',
    title: 'Context Composition and Token Economics',
    learner_label: "Measure where tokens and cache spend go, and trim what doesn't help",
    displayOrder: 10,
  },
  {
    taskStatementId: 'ccarp-cache-breakpoints-and-reusable-packaging',
    domainId: 'ccarp-d2',
    title: 'Cache Breakpoints and Reusable Packaging',
    learner_label: 'Put stable text first, place cache marks and reuse shared Skills',
    displayOrder: 11,
  },
  {
    taskStatementId: 'ccarp-reasoning-effort-and-context-lifecycle',
    domainId: 'ccarp-d2',
    title: 'Reasoning Effort and Context Lifecycle',
    learner_label: 'Tune thinking effort and keep long agent runs sharp without filling up',
    displayOrder: 12,
  },
  {
    taskStatementId: 'ccarp-least-privilege-tool-configuration',
    domainId: 'ccarp-d3',
    title: 'Least-Privilege Tool Configuration',
    learner_label: 'Give an agent only the tools its job needs and keep the tool list small',
    displayOrder: 13,
  },
  {
    taskStatementId: 'ccarp-authentication-and-authorization-posture',
    domainId: 'ccarp-d3',
    title: 'Authentication and Authorization Posture',
    learner_label: 'Check who is calling at every hop and keep keys and rights tightly scoped',
    displayOrder: 14,
  },
  {
    taskStatementId: 'ccarp-relieving-the-binding-performance-constraint',
    domainId: 'ccarp-d3',
    title: 'Relieving the Binding Performance Constraint',
    learner_label: 'Fix the quality or speed limit holding the app back without hurting the other',
    displayOrder: 15,
  },
  {
    taskStatementId: 'ccarp-instrumentation-and-monitoring-gaps',
    domainId: 'ccarp-d3',
    title: 'Instrumentation and Monitoring Gaps',
    learner_label: "Add traces, logs and checks so silent failures don't go unnoticed",
    displayOrder: 16,
  },
  {
    taskStatementId: 'ccarp-retrieval-architecture-selection',
    domainId: 'ccarp-d3',
    title: 'Retrieval Architecture Selection',
    learner_label: 'Choose between full context, a search index and agent search, and handle misses',
    displayOrder: 17,
  },
  {
    taskStatementId: 'ccarp-connection-mechanism-selection',
    domainId: 'ccarp-d3',
    title: 'Connection Mechanism Selection',
    learner_label: 'Choose between MCP, direct API or CLI calls and agent handoffs',
    displayOrder: 18,
  },
  {
    taskStatementId: 'ccarp-progressive-discovery-vs-monolithic-context-loading',
    domainId: 'ccarp-d3',
    title: 'Progressive Discovery vs. Monolithic Context Loading',
    learner_label: 'Decide when to send a short list first and when to load everything up front',
    displayOrder: 19,
  },
  {
    taskStatementId: 'ccarp-production-reliability-controls',
    domainId: 'ccarp-d3',
    title: 'Production Reliability Controls',
    learner_label: 'Handle rate limits, retries, timeouts and outages without doing work twice',
    displayOrder: 20,
  },
  {
    taskStatementId: 'ccarp-evaluation-coverage-gaps',
    domainId: 'ccarp-d4',
    title: 'Evaluation Coverage Gaps',
    learner_label: 'Spot which quality, speed, cost or safety check a test suite missed',
    displayOrder: 21,
  },
  {
    taskStatementId: 'ccarp-deriving-evaluations-from-business-processes',
    domainId: 'ccarp-d4',
    title: 'Deriving Evaluations from Business Processes',
    learner_label: 'Turn real business failure costs into clear pass marks before you ship',
    displayOrder: 22,
  },
  {
    taskStatementId: 'ccarp-llm-as-judge-design-and-bias',
    domainId: 'ccarp-d4',
    title: 'LLM-as-Judge Design and Bias',
    learner_label: 'Test a model grader against human labels and fix bias or drift',
    displayOrder: 23,
  },
  {
    taskStatementId: 'ccarp-experimental-design-for-configuration-comparison',
    domainId: 'ccarp-d4',
    title: 'Experimental Design for Configuration Comparison',
    learner_label: 'Compare two prompts or models fairly within your sample and cost budget',
    displayOrder: 24,
  },
  {
    taskStatementId: 'ccarp-root-cause-isolation-from-logs-and-traces',
    domainId: 'ccarp-d4',
    title: 'Root-Cause Isolation from Logs and Traces',
    learner_label: 'Trace a broken answer back to the prompt, search, tool or model that caused it',
    displayOrder: 25,
  },
  {
    taskStatementId: 'ccarp-cost-and-latency-optimization',
    domainId: 'ccarp-d4',
    title: 'Cost and Latency Optimization',
    learner_label: 'Find what drives the bill or wait time and cut it without losing quality',
    displayOrder: 26,
  },
  {
    taskStatementId: 'ccarp-model-version-migration',
    domainId: 'ccarp-d4',
    title: 'Model Version Migration',
    learner_label: 'Plan a move to a newer model using retirement dates and regression checks',
    displayOrder: 27,
  },
  {
    taskStatementId: 'ccarp-guardrail-placement',
    domainId: 'ccarp-d5',
    title: 'Guardrail Placement',
    learner_label: 'Put each safeguard where misuse must pass without blocking honest users',
    displayOrder: 28,
  },
  {
    taskStatementId: 'ccarp-prompt-injection-surface-and-controls',
    domainId: 'ccarp-d5',
    title: 'Prompt Injection Surface and Controls',
    learner_label: 'Stop untrusted documents, tool outputs or Skills from giving Claude orders',
    displayOrder: 29,
  },
  {
    taskStatementId: 'ccarp-assess-and-rank-risks',
    domainId: 'ccarp-d5',
    title: 'Risk Assessment and Ranking',
    learner_label: 'List how a system can fail or be abused and rank the biggest risks first',
    displayOrder: 30,
  },
  {
    taskStatementId: 'ccarp-human-in-the-loop-checkpoints',
    domainId: 'ccarp-d5',
    title: 'Human-in-the-Loop Checkpoints',
    learner_label: "Pause for a person before actions that can't be undone without stalling routine work",
    displayOrder: 31,
  },
  {
    taskStatementId: 'ccarp-architectural-controls-for-compliance-obligations',
    domainId: 'ccarp-d5',
    title: 'Architectural Controls for Compliance Obligations',
    learner_label: 'Match data residency, retention, privacy and audit rules to real technical controls',
    displayOrder: 32,
  },
  {
    taskStatementId: 'ccarp-bias-source-identification-and-mitigation',
    domainId: 'ccarp-d5',
    title: 'Bias Source Identification and Mitigation',
    learner_label: 'Find whether unequal answers come from the data, the prompt or the test, and fix it',
    displayOrder: 33,
  },
  {
    taskStatementId: 'ccarp-unsupportable-commitments-in-requirements-and-slas',
    domainId: 'ccarp-d6',
    title: 'Unsupportable Commitments in Requirements and SLAs',
    learner_label: 'Spot promises a Claude design cannot keep and change the promise or the design',
    displayOrder: 34,
  },
  {
    taskStatementId: 'ccarp-architecture-decision-records',
    domainId: 'ccarp-d6',
    title: 'Architecture Decision Records',
    learner_label: 'Write down why you picked a design, what you rejected and what risk remains',
    displayOrder: 35,
  },
  {
    taskStatementId: 'ccarp-operational-handoff-completeness',
    domainId: 'ccarp-d6',
    title: 'Operational Handoff Completeness',
    learner_label: 'Hand over the assumptions, dependencies and runbook a team needs to run the app',
    displayOrder: 36,
  },
  {
    taskStatementId: 'ccarp-packaging-and-distributing-claude-code-workflows',
    domainId: 'ccarp-d7',
    title: 'Packaging and Distributing Claude Code Workflows',
    learner_label: "Package a team's Claude Code setup, roll it out and lock the rules centrally",
    displayOrder: 37,
  },
  {
    taskStatementId: 'ccarp-agent-sdk-and-claude-code-configuration',
    domainId: 'ccarp-d7',
    title: 'Agent SDK and Claude Code Configuration',
    learner_label: 'Pick permission modes, hooks and helper limits so unattended runs stay safe',
    displayOrder: 38,
  },
  {
    taskStatementId: 'ccarp-accountability-for-ai-generated-code',
    domainId: 'ccarp-d7',
    title: 'Accountability for AI-Generated Code',
    learner_label: 'Set code-review rules that keep a person responsible for AI-written changes',
    displayOrder: 39,
  },
];

const GUIDE_DOC: CuratedDocEntry = {
  docSlug: GUIDE_DOC_SLUG,
  docTitle: 'Claude Certified Architect – Professional Exam Guide (v1.1)',
  sourceUrl: CCAR_P_EXAM_GUIDE_PDF_URL,
  canonicalUrl: CCAR_P_EXAM_GUIDE_PDF_URL,
  sourcePortal: 'exam_guide',
  examDomains: EXAM_DOMAINS.map((d) => d.domainId),
  taskStatements: TASK_STATEMENTS.map((ts) => ts.taskStatementId),
  productArea: 'exam-guide',
  scopeStatus: 'core',
  kind: 'exam_guide_pdf',
};

/** Runs at every stage, so the search check has a query before the first Topic lands. */
const GUIDE_QUERIES: readonly ExamGoldenRetrievalQuery[] = [
  {
    id: 'ccarp_q00_guide_scoring',
    query: 'What is the passing score of the Architect – Professional exam, and do unscored items count?',
    category: 'ccarp_guide',
    expectedDocSlugs: [GUIDE_DOC_SLUG],
    expectedTerm: '720',
  },
];

/**
 * The pages and golden queries of each Topic, in study order. A Topic ticket edits its own block only.
 *
 * - A page that Foundations or another Topic describes already:
 *   `{ docSlug: 'claude-code/headless', taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'] }`.
 * - A new page also needs `page`, with its title, both URLs, portal, product area and kind.
 * - List each page that a Step, widget or question of the Topic cites, Shared Lessons included.
 * - The golden queries run as soon as `docs` has an entry. Each needs an expected page in `docs`.
 */
export const CCAR_P_TOPIC_SOURCE_BLOCKS: readonly TopicSourceBlock[] = [
  // BEGIN Topic 1: ccarp-who-does-what (#257)
  {
    topicId: 'ccarp-who-does-what',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q01_audit_fixed_workflows',
        query: 'When do fixed workflows make decisions easier to audit?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['anthropic-research/building-effective-agents'],
        expectedSectionKeys: [
          'anthropic-research/building-effective-agents#what-are-agents',
          'anthropic-research/building-effective-agents#when-and-when-not-to-use-agents',
        ],
        expectedTerm: 'workflow',
        taskStatements: ['ccarp-architectural-pattern-selection'],
      },
    ],
  },
  // END Topic 1: ccarp-who-does-what

  // BEGIN Topic 2: ccarp-stop-misuse (#258)
  {
    topicId: 'ccarp-stop-misuse',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q02_block_risky_action',
        query: 'Which controls can block a risky model-suggested action?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment', 'agent-sdk/secure-deployment'],
        expectedSectionKeys: [
          'platform/managed-agents-secure-deployment#approve-risky-actions',
          'agent-sdk/secure-deployment#built-in-security-features',
        ],
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-human-in-the-loop-checkpoints'],
      },
    ],
  },
  // END Topic 2: ccarp-stop-misuse

  // BEGIN Topic 3: ccarp-test-before-launch (#259)
  {
    topicId: 'ccarp-test-before-launch',
    // The golden query needs `anthropic-research/bloom` in `docs`. It is new, so give it a `page`:
    // https://www.anthropic.com/research/bloom, an `html_article` of `anthropic_research`.
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q03_human_labels_check_judge',
        query: 'How do human labels check the quality of an automatic judge?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['anthropic-research/bloom'],
        expectedSectionKeys: ['anthropic-research/bloom#validation-and-trust'],
        expectedTerm: 'human',
        taskStatements: ['ccarp-llm-as-judge-design-and-bias'],
      },
    ],
  },
  // END Topic 3: ccarp-test-before-launch

  // BEGIN Topic 4: ccarp-model-and-request (#260)
  {
    topicId: 'ccarp-model-and-request',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q04_stable_prefix_cache',
        query: 'When can a stable request prefix be read from cache?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/prompt-caching-overview'],
        expectedSectionKeys: ['platform/prompt-caching-overview#how-prompt-caching-works'],
        expectedTerm: 'cache',
        taskStatements: ['ccarp-cache-breakpoints-and-reusable-packaging'],
      },
    ],
  },
  // END Topic 4: ccarp-model-and-request

  // BEGIN Topic 5: ccarp-connections (#261)
  {
    topicId: 'ccarp-connections',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q05_token_audience',
        query: 'How do an MCP server’s access decisions use token audience?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['mcp/authorization'],
        expectedSectionKeys: [
          'mcp/authorization#common-pitfalls-and-how-to-avoid-them',
          'mcp/authorization#choosing-an-authorization-server',
        ],
        expectedTerm: 'audience',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
    ],
  },
  // END Topic 5: ccarp-connections

  // BEGIN Topic 6: ccarp-search-and-uptime (#262)
  {
    topicId: 'ccarp-search-and-uptime',
    docs: [
      // Shared Lesson ccdvf-answer-from-documents
      {
        docSlug: 'platform/reduce-hallucinations',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'platform/claude-prompting-best-practices',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'platform/citations',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'platform/search-results',
        taskStatements: [
          'ccarp-retrieval-architecture-selection',
          'ccarp-root-cause-isolation-from-logs-and-traces',
        ],
      },
      {
        docSlug: 'platform/handle-tool-calls',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
      },
      {
        docSlug: 'platform/glossary',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
      },
      {
        docSlug: 'platform/customer-support-chat',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
      },
      // ccarp-pick-a-way-to-search
      {
        docSlug: 'anthropic-research/contextual-retrieval',
        taskStatements: [
          'ccarp-retrieval-architecture-selection',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
        ],
      },
      {
        docSlug: 'anthropic-articles/effective-context-engineering',
        taskStatements: [
          'ccarp-retrieval-architecture-selection',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
        ],
      },
      {
        docSlug: 'platform/cookbook-contextual-embeddings-guide',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
        page: {
          docTitle: 'Claude Cookbook — Enhancing RAG with Contextual Retrieval',
          sourceUrl:
            'https://platform.claude.com/cookbook/capabilities-contextual-embeddings-guide',
          canonicalUrl:
            'https://platform.claude.com/cookbook/capabilities-contextual-embeddings-guide',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/cookbook-retrieval-augmented-generation-guide',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
        page: {
          docTitle: 'Claude Cookbook — Retrieval Augmented Generation',
          sourceUrl:
            'https://platform.claude.com/cookbook/capabilities-retrieval-augmented-generation-guide',
          canonicalUrl:
            'https://platform.claude.com/cookbook/capabilities-retrieval-augmented-generation-guide',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/context-windows',
        taskStatements: [
          'ccarp-retrieval-architecture-selection',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
        ],
      },
      {
        docSlug: 'platform/prompt-caching-overview',
        taskStatements: [
          'ccarp-retrieval-architecture-selection',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
        ],
      },
      {
        docSlug: 'platform/tool-search-tool',
        taskStatements: ['ccarp-progressive-discovery-vs-monolithic-context-loading'],
      },
      {
        docSlug: 'platform/manage-tool-context',
        taskStatements: ['ccarp-progressive-discovery-vs-monolithic-context-loading'],
      },
      {
        docSlug: 'agent-sdk/tool-search',
        taskStatements: ['ccarp-progressive-discovery-vs-monolithic-context-loading'],
        page: {
          docTitle: 'Claude Agent SDK — Tool Search',
          sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/tool-search.md',
          canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/tool-search',
          sourcePortal: 'code_docs',
          productArea: 'agent-sdk',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'mcp/client-best-practices',
        taskStatements: ['ccarp-progressive-discovery-vs-monolithic-context-loading'],
        page: {
          docTitle: 'MCP — Client Best Practices',
          sourceUrl:
            'https://modelcontextprotocol.io/docs/2026-07-28/develop/clients/client-best-practices.md',
          canonicalUrl:
            'https://modelcontextprotocol.io/docs/2026-07-28/develop/clients/client-best-practices',
          sourcePortal: 'mcp_spec',
          productArea: 'mcp',
          kind: 'markdown',
        },
      },
      // Shared Lesson ccdvf-handle-api-errors
      {
        docSlug: 'platform/errors',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        docSlug: 'platform/rate-limits',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        docSlug: 'platform/server-side-fallback',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        docSlug: 'platform/refusals-and-fallback',
        taskStatements: [
          'ccarp-instrumentation-and-monitoring-gaps',
          'ccarp-production-reliability-controls',
        ],
      },
      {
        docSlug: 'platform/refusals-and-fallback-troubleshooting',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        docSlug: 'platform/files',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        docSlug: 'platform/troubleshooting-tool-use',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        docSlug: 'claude-code/model-config',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      // ccarp-stop-retries-piling-up
      {
        docSlug: 'platform/batch-processing',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        docSlug: 'claude-code/errors',
        taskStatements: ['ccarp-production-reliability-controls'],
        page: {
          docTitle: 'Claude Code — Error Reference',
          sourceUrl: 'https://code.claude.com/docs/en/errors.md',
          canonicalUrl: 'https://code.claude.com/docs/en/errors',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'mcp/spec-server-tools',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        docSlug: 'agent-sdk/custom-tools',
        taskStatements: ['ccarp-production-reliability-controls'],
        page: {
          docTitle: 'Claude Agent SDK — Custom Tools',
          sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/custom-tools.md',
          canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/custom-tools',
          sourcePortal: 'code_docs',
          productArea: 'agent-sdk',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/go-sdk',
        taskStatements: ['ccarp-production-reliability-controls'],
        page: {
          docTitle: 'Claude API — Go SDK',
          sourceUrl: 'https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/go.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/go',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/managed-agents-webhooks',
        taskStatements: ['ccarp-production-reliability-controls'],
        page: {
          docTitle: 'Claude Managed Agents — Subscribe to Webhooks',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/webhooks.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/webhooks',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-code-routines-fire',
        taskStatements: ['ccarp-production-reliability-controls'],
        page: {
          docTitle: 'Claude API — Trigger a Claude Code Routine',
          sourceUrl: 'https://platform.claude.com/docs/en/api/claude-code/routines-fire.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/api/claude-code/routines-fire',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      // ccarp-notice-a-hidden-failure
      {
        docSlug: 'agent-sdk/observability',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        docSlug: 'platform/opentelemetry',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
        page: {
          docTitle: 'Claude API — OpenTelemetry Tracing',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/opentelemetry.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/opentelemetry',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/opentelemetry-spans',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
        page: {
          docTitle: 'Claude API — OpenTelemetry Span Reference',
          sourceUrl: 'https://platform.claude.com/docs/en/api/opentelemetry/spans.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/api/opentelemetry/spans',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/handling-stop-reasons',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        docSlug: 'claude-code/monitoring-usage',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
        page: {
          docTitle: 'Claude Code — Monitoring Usage',
          sourceUrl: 'https://code.claude.com/docs/en/monitoring-usage.md',
          canonicalUrl: 'https://code.claude.com/docs/en/monitoring-usage',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/cookbook-observability-opentelemetry-tracing',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
        page: {
          docTitle: 'Claude Cookbook — Trace Claude with OpenTelemetry',
          sourceUrl: 'https://platform.claude.com/cookbook/observability-opentelemetry-tracing',
          canonicalUrl: 'https://platform.claude.com/cookbook/observability-opentelemetry-tracing',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        docSlug: 'platform/managed-agents-session-threads',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
        page: {
          docTitle: 'Claude Managed Agents — Session Threads',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/session-threads.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/session-threads',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'agent-sdk/subagents',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
    ],
    goldenQueries: [
      {
        id: 'ccarp_q06_rate_limit_reached',
        query: 'What should a client do when it reaches a rate limit?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/rate-limits'],
        expectedSectionKeys: ['platform/rate-limits#response-headers'],
        expectedTerm: 'retry-after',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        id: 'ccarp_t6_q01_embeddings_and_bm25',
        query: 'Why pair a meaning search with an exact-word search for product codes?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['anthropic-research/contextual-retrieval'],
        expectedSectionKeys: ['anthropic-research/contextual-retrieval#a-primer-on-rag-scaling-to-larger-knowledge-bases'],
        expectedTerm: 'BM25',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
      },
      {
        id: 'ccarp_t6_q02_chunk_context',
        query: 'How do I add context to each chunk before I build the index?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['anthropic-research/contextual-retrieval'],
        expectedSectionKeys: ['anthropic-research/contextual-retrieval#implementing-contextual-retrieval'],
        expectedTerm: 'prepended',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
      },
      {
        id: 'ccarp_t6_q03_rerank_candidates',
        query: 'How do I rerank a wide set of search results?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['anthropic-research/contextual-retrieval'],
        expectedSectionKeys: ['anthropic-research/contextual-retrieval#further-boosting-performance-with-reranking'],
        expectedTerm: 'reranking model',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
      },
      {
        id: 'ccarp_t6_q04_contextual_embeddings_numbers',
        query: 'Which retrieval change brought the largest gain in the worked example?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/cookbook-contextual-embeddings-guide'],
        expectedTerm: 'Contextual Embeddings',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
      },
      {
        id: 'ccarp_t6_q05_rag_rerank_fallback',
        query: 'What does the RAG example do when reranking returns no valid results?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/cookbook-retrieval-augmented-generation-guide'],
        expectedTerm: 'fallback mechanisms',
        taskStatements: ['ccarp-retrieval-architecture-selection'],
      },
      {
        id: 'ccarp_t6_q06_just_in_time_search',
        query: 'When should an agent look up data itself instead of getting it up front?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['anthropic-articles/effective-context-engineering'],
        expectedSectionKeys: ['anthropic-articles/effective-context-engineering#context-retrieval-and-agentic-search'],
        expectedTerm: 'just in time',
        taskStatements: ['ccarp-retrieval-architecture-selection', 'ccarp-progressive-discovery-vs-monolithic-context-loading'],
      },
      {
        id: 'ccarp_t6_q07_context_window_size',
        query: 'How many tokens fit in the context window of most models?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/context-windows'],
        expectedSectionKeys: ['platform/context-windows#context-window-sizes-by-model'],
        expectedTerm: '1M-token',
        taskStatements: ['ccarp-retrieval-architecture-selection', 'ccarp-progressive-discovery-vs-monolithic-context-loading'],
      },
      {
        id: 'ccarp_t6_q08_tool_search_default',
        query: 'When is loading every tool up front faster than tool search?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['agent-sdk/tool-search'],
        expectedSectionKeys: ['agent-sdk/tool-search#how-tool-search-works'],
        expectedTerm: 'round-trip',
        taskStatements: ['ccarp-progressive-discovery-vs-monolithic-context-loading'],
      },
      {
        id: 'ccarp_t6_q09_progressive_tools',
        query: 'When should an MCP client load tool definitions on demand?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['mcp/client-best-practices'],
        expectedSectionKeys: ['mcp/client-best-practices#when-to-use-progressive-discovery'],
        expectedTerm: 'progressive discovery',
        taskStatements: ['ccarp-progressive-discovery-vs-monolithic-context-loading'],
      },
      {
        id: 'ccarp_t6_q10_claude_code_retries',
        query: 'How often does Claude Code retry a temporary failure?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['claude-code/errors'],
        expectedSectionKeys: ['claude-code/errors#automatic-retries'],
        expectedTerm: 'exponential backoff',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        id: 'ccarp_t6_q11_create_call_retry',
        query: 'When is it safe to retry a call that creates something?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/go-sdk'],
        expectedSectionKeys: ['platform/go-sdk#retries-for-create-methods'],
        expectedTerm: '429',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        id: 'ccarp_t6_q12_webhook_retries',
        query: 'How are failed webhook deliveries retried?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/managed-agents-webhooks'],
        expectedSectionKeys: ['platform/managed-agents-webhooks#delivery-behavior'],
        expectedTerm: 'jitter',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        id: 'ccarp_t6_q13_routine_no_key',
        query: 'What happens when a caller retries the request that fires a routine?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/claude-code-routines-fire'],
        expectedTerm: 'idempotency key',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        id: 'ccarp_t6_q14_idempotent_hint',
        query: 'What does idempotentHint tell about a tool?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['agent-sdk/custom-tools'],
        expectedSectionKeys: ['agent-sdk/custom-tools#add-tool-annotations'],
        expectedTerm: 'idempotentHint',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        id: 'ccarp_t6_q15_fallback_after_refusal',
        query: 'Does server-side fallback run after an overload?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/server-side-fallback'],
        expectedSectionKeys: ['platform/server-side-fallback#what-server-side-fallback-does'],
        expectedTerm: 'overload',
        taskStatements: ['ccarp-production-reliability-controls'],
      },
      {
        id: 'ccarp_t6_q16_trace_across_agents',
        query: 'How do the spans of a subagent join the trace of my app?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['agent-sdk/observability'],
        expectedSectionKeys: [
          'agent-sdk/observability#read-agent-traces',
          'agent-sdk/observability#link-traces-to-your-application',
        ],
        expectedTerm: 'span',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        id: 'ccarp_t6_q17_trace_and_span',
        query: 'What is the difference between a trace and a span?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/opentelemetry'],
        expectedSectionKeys: ['platform/opentelemetry#overview'],
        expectedTerm: 'span',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        id: 'ccarp_t6_q18_span_status',
        query: 'Which span status means that a step failed?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/opentelemetry-spans'],
        expectedSectionKeys: ['platform/opentelemetry-spans#span-status'],
        expectedTerm: 'ERROR',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        id: 'ccarp_t6_q19_refusal_event',
        query: 'Which event records a refusal that came back as a successful response?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['claude-code/monitoring-usage'],
        expectedSectionKeys: ['claude-code/monitoring-usage#api-refusal-event'],
        expectedTerm: 'api_refusal',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        id: 'ccarp_t6_q20_alert_on_cut_off',
        query: 'Which span attribute shows that replies are cut off?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/cookbook-observability-opentelemetry-tracing'],
        expectedTerm: 'max_tokens',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        id: 'ccarp_t6_q21_session_thread_view',
        query: 'Where do I see the full activity of a subagent in a session?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['platform/managed-agents-session-threads'],
        expectedSectionKeys: ['platform/managed-agents-session-threads#primary-thread-and-session-threads'],
        expectedTerm: 'condensed',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
      {
        id: 'ccarp_t6_q22_live_answer_checks',
        query: 'Which ways of watching a live agent show wrong answers?',
        category: 'ccarp_search_and_uptime',
        expectedDocSlugs: ['anthropic-research/demystifying-evals-for-ai-agents'],
        expectedSectionKeys: ['anthropic-research/demystifying-evals-for-ai-agents#how-evals-fit-with-other-methods-for-a-holistic-understanding-of-agents'],
        expectedTerm: 'Production monitoring',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
    ],
  },
  // END Topic 6: ccarp-search-and-uptime

  // BEGIN Topic 7: ccarp-whole-design (#267)
  {
    topicId: 'ccarp-whole-design',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q07_where_claude_runs',
        query: 'Which constraints decide where Claude can run?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['exam-guide/ccar-p-v1.1'],
        expectedTerm: 'Deployment Surface and Agent Runtime Selection',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
    ],
  },
  // END Topic 7: ccarp-whole-design

  // BEGIN Topic 8: ccarp-fix-a-live-app (#268)
  {
    topicId: 'ccarp-fix-a-live-app',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q08_before_model_migration',
        query: 'What should the operator check before migrating a model?',
        category: 'ccarp_fix_a_live_app',
        expectedDocSlugs: ['exam-guide/ccar-p-v1.1'],
        expectedTerm: 'Model Version Migration',
        taskStatements: ['ccarp-model-version-migration'],
      },
    ],
  },
  // END Topic 8: ccarp-fix-a-live-app

  // BEGIN Topic 9: ccarp-rules-and-risks (#269)
  {
    topicId: 'ccarp-rules-and-risks',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q09_rank_a_risk',
        query: 'How do you rank a risk before changing guardrails?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['exam-guide/ccar-p-v1.1'],
        expectedTerm: 'Risk Assessment and Ranking',
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
    ],
  },
  // END Topic 9: ccarp-rules-and-risks

  // BEGIN Topic 10: ccarp-claude-code-for-teams (#270)
  {
    topicId: 'ccarp-claude-code-for-teams',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q10_unattended_settings',
        query: 'Which settings still apply to an unattended run?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/headless'],
        expectedSectionKeys: ['claude-code/headless#turn-off-permission-prompts-in-unattended-runs'],
        expectedTerm: 'permission',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
    ],
  },
  // END Topic 10: ccarp-claude-code-for-teams

  // BEGIN Topic 11: ccarp-explain-and-hand-over (#271)
  {
    topicId: 'ccarp-explain-and-hand-over',
    docs: [],
    goldenQueries: [
      {
        id: 'ccarp_q11_unsupportable_sla',
        query: 'What makes a support agreement about AI behavior unsupportable?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['exam-guide/ccar-p-v1.1'],
        expectedTerm: 'Unsupportable Commitments in Requirements and SLAs',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
    ],
  },
  // END Topic 11: ccarp-explain-and-hand-over
];

const MOCK_1_DOMAIN_SPLIT = {
  'ccarp-d1': 13,
  'ccarp-d2': 9,
  'ccarp-d3': 15,
  'ccarp-d4': 12,
  'ccarp-d5': 11,
  'ccarp-d6': 5,
  'ccarp-d7': 5,
} as const;

/**
 * `knownPages` are the Foundations manifests. They come in as an argument, because
 * `exam-contracts.ts` imports this module and not the other way round.
 */
export function buildCcarPContract(knownPages: readonly CuratedDocEntry[]): RegisteredExamContract {
  const { corpusManifest, goldenRetrievalQueries } = buildTopicSources({
    guide: GUIDE_DOC,
    taskStatements: TASK_STATEMENTS,
    guideQueries: GUIDE_QUERIES,
    blocks: CCAR_P_TOPIC_SOURCE_BLOCKS,
    knownPages,
  });
  return {
    examCode: 'ccar-p',
    guideVersion: '1.1',
    aliases: ['CCAR-P', 'ccar-p-v1.1'],
    idPrefix: 'ccarp-',
    widgetPrefix: 'ccarp_',
    liveRowId: 3,
    fullName: 'Claude Certified Architect – Professional',
    shortName: 'Architect – Professional',
    blueprintLabel: 'CCAR-P v1.1',
    homeDescription:
      'Choose, defend and check a whole design. Starts where Architect – Foundations ends.',
    courseSummary: 'Interactive preparation course covering all seven exam areas.',
    prerequisiteExamCode: 'ccar-f',
    guestLessonId: 'ccarp-who-does-each-part',
    guide: {
      version: '1.1',
      url: CCAR_P_EXAM_GUIDE_PDF_URL,
      docSlug: GUIDE_DOC_SLUG,
      checkedDate: '2027-01-01',
    },
    examDomains: EXAM_DOMAINS,
    taskStatements: TASK_STATEMENTS,
    inventory: {
      examDomains: 7,
      taskStatements: 39,
      topics: 11,
      lessons: 45,
      topicTests: 11,
      topicTestItems: 92,
      requiredMidEndSplitTopicIds: [],
    },
    mockShape: {
      mockExams: 2,
      questionsPerMock: 70,
      scoredQuestionsPerMock: 60,
      timeLimitMinutes: 120,
      passMark: 720,
      maxScaledScore: 1000,
      scenariosEnabled: false,
      scenariosPerMock: null,
      itemsPerScenario: null,
      totalMockItems: 140,
      domainSplit: MOCK_1_DOMAIN_SPLIT,
      domainSplitByFormId: {
        'ccarp-mock-1': MOCK_1_DOMAIN_SPLIT,
        'ccarp-mock-2': {
          'ccarp-d1': 12,
          'ccarp-d2': 9,
          'ccarp-d3': 15,
          'ccarp-d4': 12,
          'ccarp-d5': 11,
          'ccarp-d6': 5,
          'ccarp-d7': 6,
        },
      },
      minMockItemsPerTaskStatement: 3,
      allowsMultipleResponse: false,
      requiredTaskStatementsPerMock: [],
    },
    plannedMocks: [],
    coldBaselineFormIds: [],
    feeUsd: 175,
    verifiedLanguages: [],
    unscoredQuestions: 10,
    overviewExclusions: [],
    cognitiveMix: {
      foundational: 0.2,
      applied: 0.5,
      architectural: 0.3,
    },
    minGradedItemsPerTaskStatement: 4,
    guessingCap: {
      kind: 'rate_based',
      singleAnswerFormMaxRate: 0.3,
      singleAnswerFormRounding: 'ceil',
      singleAnswerBankMaxRate: 0.3,
      multipleResponseCap: null,
    },
    offLimitsPolicy: {
      requireNonEmptySyllabusOutOfScopeRules: false,
      showsNotOnExamSection: false,
      contentScannerPatterns: [],
      excludedUrlSubtreeRules: [],
      aboutExamExclusions: [],
    },
    allowedDocSlugs: corpusManifest.map((doc) => doc.docSlug),
    corpusManifest,
    topicSources: CCAR_P_TOPIC_SOURCE_BLOCKS.map(({ topicId, docs }) => ({
      topicId,
      docSlugs: docs.map((doc) => doc.docSlug),
    })),
    examWordPatterns: [],
    teachesApiBilling: true,
    sampleFingerprintCount: 3,
    goldenRetrievalQueries,
    testOnly: false,
  };
}
