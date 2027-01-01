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
    docs: [
      // ccarp-pick-the-connection
      {
        docSlug: 'platform/managed-agents-multiagent-orchestration',
        taskStatements: [
          'ccarp-authentication-and-authorization-posture',
          'ccarp-connection-mechanism-selection',
        ],
      },
      {
        docSlug: 'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them',
        taskStatements: ['ccarp-connection-mechanism-selection'],
        page: {
          docTitle: 'Anthropic — Building Multi-Agent Systems: When and How to Use Them',
          sourceUrl:
            'https://claude.com/resources/articles/building-multi-agent-systems-when-and-how-to-use-them',
          canonicalUrl:
            'https://claude.com/resources/articles/building-multi-agent-systems-when-and-how-to-use-them',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-articles/multi-agent-coordination-patterns',
        taskStatements: ['ccarp-connection-mechanism-selection'],
        page: {
          docTitle: 'Anthropic — Multi-Agent Coordination Patterns',
          sourceUrl: 'https://claude.com/resources/articles/multi-agent-coordination-patterns',
          canonicalUrl: 'https://claude.com/resources/articles/multi-agent-coordination-patterns',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-articles/building-agents-that-reach-production-systems-with-mcp',
        taskStatements: ['ccarp-connection-mechanism-selection'],
        page: {
          docTitle: 'Anthropic — Building Agents That Reach Production Systems with MCP',
          sourceUrl:
            'https://claude.com/resources/articles/building-agents-that-reach-production-systems-with-mcp',
          canonicalUrl:
            'https://claude.com/resources/articles/building-agents-that-reach-production-systems-with-mcp',
          sourcePortal: 'anthropic_articles',
          productArea: 'mcp',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'mcp/spec-basic',
        taskStatements: ['ccarp-connection-mechanism-selection'],
        page: {
          docTitle: 'MCP Specification (2026-07-28) — Overview',
          sourceUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/basic.md',
          canonicalUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/basic',
          sourcePortal: 'mcp_spec',
          productArea: 'mcp',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'mcp/spec-server-tools',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        docSlug: 'platform/bash-tool',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        docSlug: 'platform/how-tool-use-works',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        docSlug: 'claude-code/costs',
        taskStatements: [
          'ccarp-least-privilege-tool-configuration',
          'ccarp-connection-mechanism-selection',
        ],
        page: {
          docTitle: 'Claude Code — Manage Costs Effectively',
          sourceUrl: 'https://code.claude.com/docs/en/costs.md',
          canonicalUrl: 'https://code.claude.com/docs/en/costs',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-research/advanced-tool-use',
        taskStatements: ['ccarp-connection-mechanism-selection'],
        page: {
          docTitle:
            'Anthropic Research — Introducing Advanced Tool Use on the Claude Developer Platform',
          sourceUrl: 'https://www.anthropic.com/research/advanced-tool-use',
          canonicalUrl: 'https://www.anthropic.com/research/advanced-tool-use',
          sourcePortal: 'anthropic_research',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      // ccarp-trim-an-agents-tools
      {
        docSlug: 'claude-code/sub-agents',
        taskStatements: ['ccarp-least-privilege-tool-configuration'],
      },
      {
        docSlug: 'agent-sdk/subagents',
        taskStatements: ['ccarp-least-privilege-tool-configuration'],
      },
      {
        docSlug: 'platform/mcp-connector',
        taskStatements: ['ccarp-least-privilege-tool-configuration'],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment',
        taskStatements: [
          'ccarp-least-privilege-tool-configuration',
          'ccarp-authentication-and-authorization-posture',
        ],
      },
      {
        docSlug: 'anthropic-articles/effective-context-engineering',
        taskStatements: ['ccarp-least-privilege-tool-configuration'],
      },
      {
        docSlug: 'platform/tool-search-tool',
        taskStatements: [
          'ccarp-least-privilege-tool-configuration',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
        ],
      },
      {
        docSlug: 'platform/manage-tool-context',
        taskStatements: [
          'ccarp-least-privilege-tool-configuration',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
        ],
      },
      {
        docSlug: 'mcp/client-best-practices',
        taskStatements: [
          'ccarp-least-privilege-tool-configuration',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
        ],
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
      // ccarp-check-who-is-asking
      {
        docSlug: 'agent-sdk/hosting',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'agent-sdk/permissions',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'agent-sdk/secure-deployment',
        taskStatements: [
          'ccarp-least-privilege-tool-configuration',
          'ccarp-authentication-and-authorization-posture',
          'ccarp-connection-mechanism-selection',
        ],
      },
      {
        docSlug: 'mcp/security-best-practices',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'mcp/spec-authorization',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
        page: {
          docTitle: 'MCP Specification (2026-07-28) — Authorization',
          sourceUrl:
            'https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization.md',
          canonicalUrl:
            'https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization',
          sourcePortal: 'mcp_spec',
          productArea: 'mcp',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/managed-agents-vaults',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
        page: {
          docTitle: 'Claude API — Vaults',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/vaults.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/vaults',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/workload-identity-federation',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
        page: {
          docTitle: 'Claude API — Workload Identity Federation',
          sourceUrl:
            'https://platform.claude.com/docs/en/manage-claude/workload-identity-federation.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/manage-claude/workload-identity-federation',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      // Shared Lesson ccdvf-keep-keys-safe
      {
        docSlug: 'platform/authentication',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'platform/api-keys',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'platform/get-api-key',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'platform/admin-api-keys',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'platform/workspaces',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'platform/typescript-sdk',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'platform/usage-cost-api',
        taskStatements: [
          'ccarp-authentication-and-authorization-posture',
          'ccarp-instrumentation-and-monitoring-gaps',
        ],
      },
      {
        docSlug: 'help-center/api-key-best-practices',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        docSlug: 'help-center/compromised-api-key',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      // The logs and traces that show a misused key
      {
        docSlug: 'claude-code/monitoring-usage',
        taskStatements: [
          'ccarp-authentication-and-authorization-posture',
          'ccarp-instrumentation-and-monitoring-gaps',
        ],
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
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
    ],
    goldenQueries: [
      {
        id: 'ccarp_q05_token_audience',
        query: 'How do an MCP server’s access decisions use token audience?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['mcp/spec-authorization'],
        expectedSectionKeys: ['mcp/spec-authorization#token-handling'],
        expectedTerm: 'audience',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        id: 'ccarp_t05_q01_api_cli_or_mcp',
        query: 'When should an agent use direct API calls, a command-line tool or an MCP server?',
        category: 'ccarp_connections',
        expectedDocSlugs: [
          'anthropic-articles/building-agents-that-reach-production-systems-with-mcp',
        ],
        expectedSectionKeys: [
          'anthropic-articles/building-agents-that-reach-production-systems-with-mcp#direct-api-calls',
          'anthropic-articles/building-agents-that-reach-production-systems-with-mcp#command-line-interface-cli',
          'anthropic-articles/building-agents-that-reach-production-systems-with-mcp#model-context-protocol-mcp',
        ],
        expectedTerm: 'MCP',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        id: 'ccarp_t05_q02_hand_over_whole_job',
        query: 'How does one agent hand work to another agent in a multiagent session?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['platform/managed-agents-multiagent-orchestration'],
        expectedSectionKeys: [
          'platform/managed-agents-multiagent-orchestration#hand-work-to-other-agents',
          'platform/managed-agents-multiagent-orchestration#what-to-delegate',
          'platform/managed-agents-multiagent-orchestration#how-it-works',
        ],
        expectedTerm: 'agent',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        id: 'ccarp_t05_q03_when_multi_agent',
        query: 'When is a multi-agent system worth its extra cost over a single agent?',
        category: 'ccarp_connections',
        expectedDocSlugs: [
          'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them',
        ],
        expectedSectionKeys: [
          'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them#when-should-you-use-a-multi-agent-system',
          'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them#the-case-for-starting-with-a-single-agent',
          'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them#choosing-between-single-agent-and-multi-agent-systems',
        ],
        expectedTerm: 'multi-agent',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        id: 'ccarp_t05_q04_orchestrator_subagent',
        query: 'Where does the orchestrator-subagent pattern work well?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['anthropic-articles/multi-agent-coordination-patterns'],
        expectedTerm: 'orchestrator',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        id: 'ccarp_t05_q05_mcp_stateless',
        query: 'May an MCP server rely on information from an earlier request?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['mcp/spec-basic'],
        expectedSectionKeys: ['mcp/spec-basic#statelessness'],
        expectedTerm: 'stateless',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        id: 'ccarp_t05_q06_mcp_tool_listing_cost',
        query: 'How can I reduce the context that MCP servers use in Claude Code?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['claude-code/costs'],
        expectedSectionKeys: ['claude-code/costs#reduce-mcp-server-overhead'],
        expectedTerm: 'MCP',
        taskStatements: [
          'ccarp-connection-mechanism-selection',
          'ccarp-least-privilege-tool-configuration',
        ],
      },
      {
        id: 'ccarp_t05_q07_fewer_round_trips',
        query: 'How does programmatic tool calling avoid an inference pass for each tool call?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['anthropic-research/advanced-tool-use'],
        expectedTerm: 'inference',
        taskStatements: ['ccarp-connection-mechanism-selection'],
      },
      {
        id: 'ccarp_t05_q08_client_tool_discovery',
        query: 'When should an MCP client switch to progressive tool discovery?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['mcp/client-best-practices'],
        expectedSectionKeys: [
          'mcp/client-best-practices#when-to-use-progressive-discovery',
          'mcp/client-best-practices#progressive-tool-discovery',
        ],
        expectedTerm: 'context',
        taskStatements: [
          'ccarp-least-privilege-tool-configuration',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
        ],
      },
      {
        id: 'ccarp_t05_q09_smallest_tool_set',
        query: 'How do I give a managed agent the smallest tool set for its job?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment'],
        expectedSectionKeys: [
          'platform/managed-agents-secure-deployment#give-the-agent-the-smallest-tool-set',
        ],
        expectedTerm: 'tool',
        taskStatements: ['ccarp-least-privilege-tool-configuration'],
      },
      {
        id: 'ccarp_t05_q10_vault_credentials',
        query: 'How does a managed agent session use the credentials in a vault?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['platform/managed-agents-vaults'],
        expectedSectionKeys: [
          'platform/managed-agents-vaults#overview',
          'platform/managed-agents-vaults#reference-the-vault-at-session-creation',
          'platform/managed-agents-vaults#add-a-credential',
        ],
        expectedTerm: 'vault',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        id: 'ccarp_t05_q11_leftover_api_key',
        query:
          'Which credential wins when ANTHROPIC_API_KEY is set next to workload identity federation?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['platform/workload-identity-federation'],
        expectedSectionKeys: ['platform/workload-identity-federation#credential-precedence'],
        expectedTerm: 'ANTHROPIC_API_KEY',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        id: 'ccarp_t05_q12_token_passthrough',
        query: 'Why is token passthrough forbidden for MCP servers?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['mcp/security-best-practices'],
        expectedSectionKeys: ['mcp/security-best-practices#token-passthrough'],
        expectedTerm: 'token',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        id: 'ccarp_t05_q13_proxy_holds_key',
        query: 'How does a proxy keep credentials outside the agent?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['agent-sdk/secure-deployment'],
        expectedSectionKeys: ['agent-sdk/secure-deployment#the-proxy-pattern'],
        expectedTerm: 'proxy',
        taskStatements: ['ccarp-authentication-and-authorization-posture'],
      },
      {
        id: 'ccarp_t05_q14_claude_code_events',
        query: 'Which metrics and events does Claude Code export with OpenTelemetry?',
        category: 'ccarp_connections',
        expectedDocSlugs: ['claude-code/monitoring-usage'],
        expectedTerm: 'OpenTelemetry',
        taskStatements: ['ccarp-instrumentation-and-monitoring-gaps'],
      },
    ],
  },
  // END Topic 5: ccarp-connections

  // BEGIN Topic 6: ccarp-search-and-uptime (#262)
  {
    topicId: 'ccarp-search-and-uptime',
    docs: [],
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
