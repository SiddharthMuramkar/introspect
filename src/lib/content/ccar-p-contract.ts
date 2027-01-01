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
    docs: [
      // Pages that a Foundations exam already describes
      {
        docSlug: 'claude-code/features-overview',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        docSlug: 'claude-code/sub-agents',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
      },
      {
        docSlug: 'claude-code/hooks',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
      },
      {
        docSlug: 'claude-code/memory',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        docSlug: 'claude-code/skills',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        docSlug: 'claude-code/plugins-overview',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        docSlug: 'claude-code/plugins-create',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        docSlug: 'claude-code/plugins-components',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        docSlug: 'claude-code/plugins-publish',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        docSlug: 'claude-code/plugins-install',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        docSlug: 'agent-sdk/permissions',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        docSlug: 'agent-sdk/claude-code-features',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        docSlug: 'agent-sdk/agent-loop',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        docSlug: 'agent-sdk/hooks',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        docSlug: 'claude-code/hooks-guide',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        docSlug: 'platform/tool-runner',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        docSlug: 'platform/handle-tool-calls',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        docSlug: 'claude-code/permission-modes',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
      },
      {
        docSlug: 'claude-code/permissions',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        docSlug: 'claude-code/headless',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
      },
      {
        docSlug: 'claude-code/best-practices',
        taskStatements: [
          'ccarp-agent-sdk-and-claude-code-configuration',
          'ccarp-accountability-for-ai-generated-code',
        ],
      },
      // Claude Code pages that no other exam uses yet
      {
        docSlug: 'claude-code/plugins-security',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
        page: {
          docTitle: 'Claude Code — Plugin Security and Trust',
          sourceUrl: 'https://code.claude.com/docs/en/plugins/security.md',
          canonicalUrl: 'https://code.claude.com/docs/en/plugins/security',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/plugins-org',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
        page: {
          docTitle: 'Claude Code — Manage Plugins for Your Organization',
          sourceUrl: 'https://code.claude.com/docs/en/plugins/org.md',
          canonicalUrl: 'https://code.claude.com/docs/en/plugins/org',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/admin-setup',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
        page: {
          docTitle: 'Claude Code — Set Up Claude Code for Your Organization',
          sourceUrl: 'https://code.claude.com/docs/en/admin-setup.md',
          canonicalUrl: 'https://code.claude.com/docs/en/admin-setup',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/settings-reference',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
        page: {
          docTitle: 'Claude Code — All Settings',
          sourceUrl: 'https://code.claude.com/docs/en/settings-reference.md',
          canonicalUrl: 'https://code.claude.com/docs/en/settings-reference',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/plugins-host-marketplace',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
        page: {
          docTitle: 'Claude Code — Host and Maintain a Marketplace',
          sourceUrl: 'https://code.claude.com/docs/en/plugins/host-marketplace.md',
          canonicalUrl: 'https://code.claude.com/docs/en/plugins/host-marketplace',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/managed-settings',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
        page: {
          docTitle: 'Claude Code — Deploy Managed Settings',
          sourceUrl: 'https://code.claude.com/docs/en/managed-settings.md',
          canonicalUrl: 'https://code.claude.com/docs/en/managed-settings',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/code-review',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
        page: {
          docTitle: 'Claude Code — Code Review',
          sourceUrl: 'https://code.claude.com/docs/en/code-review.md',
          canonicalUrl: 'https://code.claude.com/docs/en/code-review',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/claude-approvals',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
        page: {
          docTitle: 'Claude Code — Claude Approvals',
          sourceUrl: 'https://code.claude.com/docs/en/approvals.md',
          canonicalUrl: 'https://code.claude.com/docs/en/approvals',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/approvals-github-rules',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
        page: {
          docTitle: 'Claude Code — Claude Approvals and Your GitHub Rules',
          sourceUrl: 'https://code.claude.com/docs/en/approvals-github-rules.md',
          canonicalUrl: 'https://code.claude.com/docs/en/approvals-github-rules',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/pr-steward-setup',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
        page: {
          docTitle: 'Claude Code — Set Up PR Steward',
          sourceUrl: 'https://code.claude.com/docs/en/pr-steward-setup.md',
          canonicalUrl: 'https://code.claude.com/docs/en/pr-steward-setup',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/security',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
        page: {
          docTitle: 'Claude Code — Security',
          sourceUrl: 'https://code.claude.com/docs/en/security.md',
          canonicalUrl: 'https://code.claude.com/docs/en/security',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      // Anthropic articles for ccarp-keep-code-owned
      {
        docSlug: 'claude-dev/our-prs-doubled-every-45-days',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
        page: {
          docTitle: 'Claude.dev — Our PRs Doubled Every 45 Days',
          sourceUrl: 'https://claude.dev/blog/our-prs-doubled-every-45-days.md',
          canonicalUrl: 'https://claude.dev/blog/our-prs-doubled-every-45-days/',
          sourcePortal: 'anthropic_articles',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-dev/champion-kit',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
        page: {
          docTitle: 'Claude.dev — Champion Kit',
          sourceUrl: 'https://claude.dev/champion-kit.md',
          canonicalUrl: 'https://claude.dev/champion-kit/',
          sourcePortal: 'anthropic_articles',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
        page: {
          docTitle: 'Claude — The Path to an AI-Native SDLC',
          sourceUrl:
            'https://claude.com/resources/articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start',
          canonicalUrl:
            'https://claude.com/resources/articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start',
          sourcePortal: 'anthropic_articles',
          productArea: 'claude-code',
          kind: 'html_article',
        },
      },
    ],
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
      {
        id: 'ccarp_q10_unattended_denied_tools',
        query: 'Which permission mode denies every tool call that would otherwise ask me?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/permission-modes'],
        expectedSectionKeys: [
          'claude-code/permission-modes#deny-tool-calls-that-need-approval-with-dontask-mode',
        ],
        expectedTerm: 'dontAsk',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        id: 'ccarp_q10_subagent_mode_ignored',
        query: 'When does Claude Code ignore the permissionMode that a subagent sets for itself?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/sub-agents'],
        expectedSectionKeys: ['claude-code/sub-agents#permission-modes'],
        expectedTerm: 'permissionMode',
        taskStatements: ['ccarp-agent-sdk-and-claude-code-configuration'],
      },
      {
        id: 'ccarp_q10_plugin_outside_sandbox',
        query: 'Which code of a plugin runs outside the sandbox and the permission rules?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/plugins-security'],
        expectedSectionKeys: ['claude-code/plugins-security#understand-what-a-plugin-can-do'],
        expectedTerm: 'sandbox',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
      },
      {
        id: 'ccarp_q10_plugin_seed_directory',
        query: 'How does a seed directory give containers and CI runners their plugins at startup?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/plugins-org'],
        expectedSectionKeys: ['claude-code/plugins-org#seed-containers-and-ci'],
        expectedTerm: 'CLAUDE_CODE_PLUGIN_SEED_DIR',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
      },
      {
        id: 'ccarp_q10_admin_control_surfaces',
        query:
          'Which Claude Code controls can an administrator decide to enforce, and with which keys?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/admin-setup'],
        expectedSectionKeys: ['claude-code/admin-setup#decide-what-to-enforce'],
        expectedTerm: 'allowManagedPermissionRulesOnly',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
      },
      {
        id: 'ccarp_q10_managed_rules_only',
        query:
          'What happens to allow rules in project files when allowManagedPermissionRulesOnly is true?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/settings-reference'],
        expectedSectionKeys: ['claude-code/settings-reference#allowmanagedpermissionrulesonly'],
        expectedTerm: 'allowManagedPermissionRulesOnly',
        taskStatements: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
        ],
      },
      {
        id: 'ccarp_q10_release_channels',
        query: 'How do I run stable and latest release channels for one plugin?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/plugins-host-marketplace'],
        expectedSectionKeys: ['claude-code/plugins-host-marketplace#run-release-channels'],
        expectedTerm: 'stable-tools',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        id: 'ccarp_q10_managed_source_order',
        query:
          'Which source wins when remote settings and an MDM profile both deliver managed settings?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/managed-settings'],
        expectedSectionKeys: [
          'claude-code/managed-settings#how-claude-code-combines-managed-sources',
        ],
        expectedTerm: 'first-wins',
        taskStatements: ['ccarp-packaging-and-distributing-claude-code-workflows'],
      },
      {
        id: 'ccarp_q10_code_review_no_block',
        query: 'Does an automatic Code Review approve or block a pull request by itself?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/code-review'],
        expectedTerm: 'approve',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
      },
      {
        id: 'ccarp_q10_approvals_author_seat',
        query: 'Can the author fill the only seat in a Claude Approvals policy?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/claude-approvals'],
        expectedSectionKeys: ['claude-code/claude-approvals#merges-without-human-review'],
        expectedTerm: 'seats',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
      },
      {
        id: 'ccarp_q10_non_author_approval',
        query:
          'How do I require approval from one person other than the authors of a pull request?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/approvals-github-rules'],
        expectedSectionKeys: [
          'claude-code/approvals-github-rules#ask-for-a-person-who-isnt-an-author',
        ],
        expectedTerm: '!pr/authors',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
      },
      {
        id: 'ccarp_q10_new_approval_after_push',
        query:
          'Which branch rule asks for a new approval after a push, before I turn on PR Steward?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/pr-steward-setup'],
        expectedSectionKeys: ['claude-code/pr-steward-setup#require-reviews-with-branch-rules'],
        expectedTerm: 'stale approvals',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
      },
      {
        id: 'ccarp_q10_user_reviews_code',
        query: 'Who is responsible for reviewing proposed code and commands for safety?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-code/security'],
        // The page's short "User responsibility" part is stored with the section before it.
        expectedSectionKeys: ['claude-code/security#built-in-protections'],
        expectedTerm: 'responsible',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
      },
      {
        id: 'ccarp_q10_stamped_changes',
        query:
          'What happens when teams stamp changes for each other because pull requests pile up?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-dev/our-prs-doubled-every-45-days'],
        expectedTerm: 'stamp',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
      },
      {
        id: 'ccarp_q10_owner_explains_diff',
        query:
          "What should a champion ask when reviewers are drowning in pull requests that authors can't explain?",
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: ['claude-dev/champion-kit'],
        expectedTerm: 'ownership',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
      },
      {
        id: 'ccarp_q10_risk_levels',
        query: 'How do I sort recent changes into exploration, routine and critical?',
        category: 'ccarp_claude_code_for_teams',
        expectedDocSlugs: [
          'anthropic-articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start',
        ],
        expectedTerm: 'routine',
        taskStatements: ['ccarp-accountability-for-ai-generated-code'],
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
