import { CCDV_P_EXAM_GUIDE_PDF_URL } from '../lesson/official-urls';
import type { CuratedDocEntry } from '../pinecone/corpus-manifest';
import type {
  ExamContractTaskStatement,
  ExamGoldenRetrievalQuery,
  RegisteredExamContract,
  RegisteredExamContractDomain,
} from './exam-contracts';
import { buildTopicSources, type TopicSourceBlock } from './topic-source-blocks';

/**
 * Developer – Professional contract for `('ccdv-p', '1.0')` (#275).
 *
 * SERVER-ONLY MODULE, like `exam-contracts.ts`, which registers it. `learner_label` lines live here
 * only, never in the public `syllabus.yaml`.
 */

const GUIDE_DOC_SLUG = 'exam-guide/ccdv-p-v1.0';

const EXAM_DOMAINS: readonly RegisteredExamContractDomain[] = [
  {
    domainId: 'ccdvp-d1',
    code: 'D1',
    title: 'Advanced Agent Architecture and Orchestration',
    weightPercent: 17,
    barLabel: 'Agents',
    plainLabel: 'Running agents, and teams of agents',
    shortLabel: 'Agents',
    plainLine: 'Running agents, and teams of agents',
    displayOrder: 1,
    plannedTopicCount: 2,
  },
  {
    domainId: 'ccdvp-d2',
    code: 'D2',
    title: 'Production Integration, Reliability, and Knowledge Grounding',
    weightPercent: 20,
    barLabel: 'Live app',
    plainLabel: 'Keeping a live app up and its answers sourced',
    shortLabel: 'Live app',
    plainLine: 'Keeping a live app up and its answers sourced',
    displayOrder: 2,
    plannedTopicCount: 2,
  },
  {
    domainId: 'ccdvp-d3',
    code: 'D3',
    title: 'Observability and Production Monitoring',
    weightPercent: 12,
    barLabel: 'Watching',
    plainLabel: 'Seeing what a live app does',
    shortLabel: 'Watching',
    plainLine: 'Seeing what a live app does',
    displayOrder: 3,
    plannedTopicCount: 1,
  },
  {
    domainId: 'ccdvp-d4',
    code: 'D4',
    title: 'Advanced Debugging and Incident Response',
    weightPercent: 10,
    barLabel: 'Incidents',
    plainLabel: 'Finding the cause and ending an incident',
    shortLabel: 'Incidents',
    plainLine: 'Finding the cause and ending an incident',
    displayOrder: 4,
    plannedTopicCount: 1,
  },
  {
    domainId: 'ccdvp-d5',
    code: 'D5',
    title: 'Evaluation Engineering and Quality Assurance',
    weightPercent: 12,
    barLabel: 'Testing',
    plainLabel: 'Proving that answers are good',
    shortLabel: 'Testing',
    plainLine: 'Proving that answers are good',
    displayOrder: 5,
    plannedTopicCount: 1,
  },
  {
    domainId: 'ccdvp-d6',
    code: 'D6',
    title: 'Cost and Latency Optimization at Scale',
    weightPercent: 8,
    barLabel: 'Cost',
    plainLabel: 'Paying less and waiting less, for many customers',
    shortLabel: 'Cost',
    plainLine: 'Paying less and waiting less, for many customers',
    displayOrder: 6,
    plannedTopicCount: 1,
  },
  {
    domainId: 'ccdvp-d7',
    code: 'D7',
    title: 'Runtime Guardrails and Production Security',
    weightPercent: 11,
    barLabel: 'Security',
    plainLabel: 'Defending a live agent',
    shortLabel: 'Security',
    plainLine: 'Defending a live agent',
    displayOrder: 7,
    plannedTopicCount: 1,
  },
  {
    domainId: 'ccdvp-d8',
    code: 'D8',
    title: 'Agent Fleet Operations for Software Delivery',
    weightPercent: 10,
    barLabel: 'Fleets',
    plainLabel: 'Many coding agents in one company',
    shortLabel: 'Fleets',
    plainLine: 'Many coding agents in one company',
    displayOrder: 8,
    plannedTopicCount: 2,
  },
];

const TASK_STATEMENTS: readonly ExamContractTaskStatement[] = [
  {
    taskStatementId: 'ccdvp-multi-agent-orchestration',
    domainId: 'ccdvp-d1',
    title: 'Multi-Agent Orchestration',
    learner_label: 'Run a team of agents and find the hand-off that failed',
    displayOrder: 1,
  },
  {
    taskStatementId: 'ccdvp-durable-execution-and-state-management',
    domainId: 'ccdvp-d1',
    title: 'Durable Execution and State Management',
    learner_label: 'Let an agent go on after a crash, a pause or a new model',
    displayOrder: 2,
  },
  {
    taskStatementId: 'ccdvp-architecture-selection-at-scale',
    domainId: 'ccdvp-d1',
    title: 'Architecture Selection at Scale',
    learner_label: 'Use your own numbers to choose the next design',
    displayOrder: 3,
  },
  {
    taskStatementId: 'ccdvp-context-and-memory-architecture',
    domainId: 'ccdvp-d1',
    title: 'Context and Memory Architecture',
    learner_label: 'Keep a long run small without losing facts or money',
    displayOrder: 4,
  },
  {
    taskStatementId: 'ccdvp-reliability-engineering-for-claude-services',
    domainId: 'ccdvp-d2',
    title: 'Reliability Engineering for Claude Services',
    learner_label: 'Keep the app working when Claude or a service is down',
    displayOrder: 5,
  },
  {
    taskStatementId: 'ccdvp-scale-and-throughput-management',
    domainId: 'ccdvp-d2',
    title: 'Scale and Throughput Management',
    learner_label: 'Find the full limit, and share limits between customers',
    displayOrder: 6,
  },
  {
    taskStatementId: 'ccdvp-production-mcp-and-change-management',
    domainId: 'ccdvp-d2',
    title: 'Production MCP and Change Management',
    learner_label: 'Change a live tool, prompt or model and be able to go back',
    displayOrder: 7,
  },
  {
    taskStatementId: 'ccdvp-retrieval-and-knowledge-grounding-at-scale',
    domainId: 'ccdvp-d2',
    title: 'Retrieval and Knowledge Grounding at Scale',
    learner_label: 'Search many documents and show how far an answer can be trusted',
    displayOrder: 8,
  },
  {
    taskStatementId: 'ccdvp-telemetry-and-instrumentation',
    domainId: 'ccdvp-d3',
    title: 'Telemetry and Instrumentation',
    learner_label: 'Record a run so that it can be explained',
    displayOrder: 9,
  },
  {
    taskStatementId: 'ccdvp-production-monitoring-and-alerting',
    domainId: 'ccdvp-d3',
    title: 'Production Monitoring and Alerting',
    learner_label: 'Set goals and alerts for what users feel',
    displayOrder: 10,
  },
  {
    taskStatementId: 'ccdvp-trace-analysis-at-scale',
    domainId: 'ccdvp-d3',
    title: 'Trace Analysis at Scale',
    learner_label: 'Find the pattern behind many runs',
    displayOrder: 11,
  },
  {
    taskStatementId: 'ccdvp-complex-failure-diagnosis',
    domainId: 'ccdvp-d4',
    title: 'Complex Failure Diagnosis',
    learner_label: 'Find the first step that went wrong',
    displayOrder: 12,
  },
  {
    taskStatementId: 'ccdvp-incident-response-and-learning-loops',
    domainId: 'ccdvp-d4',
    title: 'Incident Response and Learning Loops',
    learner_label: 'Cut the harm of an incident and learn from it',
    displayOrder: 13,
  },
  {
    taskStatementId: 'ccdvp-evaluation-system-design',
    domainId: 'ccdvp-d5',
    title: 'Evaluation System Design',
    learner_label: 'Decide what a new version must pass',
    displayOrder: 14,
  },
  {
    taskStatementId: 'ccdvp-llm-as-judge-engineering',
    domainId: 'ccdvp-d5',
    title: 'LLM-as-Judge Engineering',
    learner_label: 'Test the judge before you trust it',
    displayOrder: 15,
  },
  {
    taskStatementId: 'ccdvp-online-quality-measurement',
    domainId: 'ccdvp-d5',
    title: 'Online Quality Measurement',
    learner_label: 'Measure if live answers are good and get better',
    displayOrder: 16,
  },
  {
    taskStatementId: 'ccdvp-cost-architecture-at-scale',
    domainId: 'ccdvp-d6',
    title: 'Cost Architecture at Scale',
    learner_label: 'Forecast the bill and choose what lowers it',
    displayOrder: 17,
  },
  {
    taskStatementId: 'ccdvp-latency-engineering',
    domainId: 'ccdvp-d6',
    title: 'Latency Engineering',
    learner_label: 'Make the wait shorter where people feel it',
    displayOrder: 18,
  },
  {
    taskStatementId: 'ccdvp-runtime-guardrail-systems',
    domainId: 'ccdvp-d7',
    title: 'Runtime Guardrail Systems',
    learner_label: 'Choose guards that fit the harm',
    displayOrder: 19,
  },
  {
    taskStatementId: 'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
    domainId: 'ccdvp-d7',
    title: 'Threat Defense and Adversarial Testing for Agentic Systems',
    learner_label: 'Attack your own agent and close the ways in',
    displayOrder: 20,
  },
  {
    taskStatementId: 'ccdvp-identity-secrets-and-audit-at-scale',
    domainId: 'ccdvp-d7',
    title: 'Identity, Secrets, and Audit at Scale',
    learner_label: 'Give each agent an identity, few rights and a record',
    displayOrder: 21,
  },
  {
    taskStatementId: 'ccdvp-parallel-agent-orchestration-for-engineering-work',
    domainId: 'ccdvp-d8',
    title: 'Parallel Agent Orchestration for Engineering Work',
    learner_label: 'Split a big change over many coding agents',
    displayOrder: 22,
  },
  {
    taskStatementId: 'ccdvp-verification-and-ai-code-review-operations',
    domainId: 'ccdvp-d8',
    title: 'Verification and AI Code Review Operations',
    learner_label: 'Let an AI reviewer check changes, and test the reviewer',
    displayOrder: 23,
  },
  {
    taskStatementId: 'ccdvp-unattended-and-event-driven-agent-operations',
    domainId: 'ccdvp-d8',
    title: 'Unattended and Event-Driven Agent Operations',
    learner_label: 'Leave an agent alone and plan who is called',
    displayOrder: 24,
  },
  {
    taskStatementId: 'ccdvp-organization-wide-coding-agent-configuration',
    domainId: 'ccdvp-d8',
    title: 'Organization-Wide Coding Agent Configuration',
    learner_label: 'Set rules and shared tools for every developer',
    displayOrder: 25,
  },
];

const GUIDE_DOC: CuratedDocEntry = {
  docSlug: GUIDE_DOC_SLUG,
  docTitle: 'Claude Certified Developer – Professional Exam Guide (v1.0)',
  sourceUrl: CCDV_P_EXAM_GUIDE_PDF_URL,
  canonicalUrl: CCDV_P_EXAM_GUIDE_PDF_URL,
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
    id: 'ccdvp_q00_guide_scoring',
    query: 'What is the passing score of the Developer – Professional exam, and do unscored items count?',
    category: 'ccdvp_guide',
    expectedDocSlugs: [GUIDE_DOC_SLUG],
    expectedTerm: '720',
  },
];

/**
 * The pages and golden queries of each Topic, in study order. A Topic ticket edits its own block only.
 *
 * - A page that Foundations or another Topic describes already:
 *   `{ docSlug: 'claude-code/headless', taskStatements: ['ccdvp-durable-execution-and-state-management'] }`.
 * - A new page also needs `page`, with its title, both URLs, portal, product area and kind.
 * - List each page that a Step, widget or question of the Topic cites, Shared Lessons included.
 * - The golden queries run as soon as `docs` has an entry. Each needs an expected page in `docs`.
 * - Each Topic needs at least two golden queries. The first one is the ticket's own row.
 */
export const CCDV_P_TOPIC_SOURCE_BLOCKS: readonly TopicSourceBlock[] = [
  // BEGIN Topic 1: ccdvp-monitoring (#276)
  {
    topicId: 'ccdvp-monitoring',
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q01_link_a_trace',
        query: 'How do I link one trace across a tool call and a worker?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['agent-sdk/observability', 'platform/managed-agents-session-observability'],
        expectedSectionKeys: [
          'agent-sdk/observability#link-traces-to-your-application',
          'agent-sdk/observability#read-agent-traces',
        ],
        expectedTerm: 'trace',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
    ],
  },
  // END Topic 1: ccdvp-monitoring

  // BEGIN Topic 2: ccdvp-evaluation (#277)
  {
    topicId: 'ccdvp-evaluation',
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q02_threshold_before_scores',
        query: 'Why set the pass threshold before anybody reads the quality scores?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['platform/develop-tests'],
        expectedSectionKeys: [
          'platform/develop-tests#define-your-success-criteria',
          'platform/develop-tests#common-success-criteria',
        ],
        expectedTerm: 'criteria',
        taskStatements: ['ccdvp-evaluation-system-design'],
      },
    ],
  },
  // END Topic 2: ccdvp-evaluation

  // BEGIN Topic 3: ccdvp-reliability (#278)
  {
    topicId: 'ccdvp-reliability',
    // The golden query needs `external/aws-circuit-breaker` in `docs`. It is new, so give it a `page`: an
    // `html_article` of `aws_docs` with the license, credit and license URL from `APPROVED_EXTERNAL_SOURCES`.
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q03_stop_retrying',
        query: 'When should an app stop retrying a degraded downstream service?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['external/aws-circuit-breaker'],
        expectedSectionKeys: [
          'external/aws-circuit-breaker#circuit-breaker-motivation',
          'external/aws-circuit-breaker#circuit-breaker-applicability',
        ],
        expectedTerm: 'circuit breaker',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
    ],
  },
  // END Topic 3: ccdvp-reliability

  // BEGIN Topic 4: ccdvp-releases-and-search (#279)
  {
    topicId: 'ccdvp-releases-and-search',
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q04_missing_citation',
        query: 'Why is a citation missing from an answer about my documents?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/citations'],
        expectedSectionKeys: [
          'platform/citations#citable-versus-non-citable-content',
          'platform/citations#how-citations-work',
        ],
        expectedTerm: 'citation',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
    ],
  },
  // END Topic 4: ccdvp-releases-and-search

  // BEGIN Topic 5: ccdvp-agent-teams (#280)
  {
    topicId: 'ccdvp-agent-teams',
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q05_compare_worker_failures',
        query: 'How do I compare the failures of agent workers that share one run?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: [
          'agent-sdk/subagents',
          'agent-sdk/observability',
          'platform/managed-agents-multiagent-orchestration',
        ],
        expectedSectionKeys: [
          'agent-sdk/subagents#detect-subagent-invocation',
          'agent-sdk/subagents#subagent-reports',
          'agent-sdk/observability#read-agent-traces',
          'platform/managed-agents-multiagent-orchestration#threads',
        ],
        expectedTerm: 'subagent',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
    ],
  },
  // END Topic 5: ccdvp-agent-teams

  // BEGIN Topic 6: ccdvp-long-runs (#281)
  {
    topicId: 'ccdvp-long-runs',
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q06_continue_a_session',
        query: 'How does an agent continue a session that was paused or interrupted?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['agent-sdk/sessions'],
        expectedSectionKeys: ['agent-sdk/sessions#continue-resume-and-fork', 'agent-sdk/sessions#resume-by-id'],
        expectedTerm: 'resume',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
    ],
  },
  // END Topic 6: ccdvp-long-runs

  // BEGIN Topic 7: ccdvp-incidents (#286)
  {
    topicId: 'ccdvp-incidents',
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q07_contain_a_regression',
        query: 'How do I contain a regression after moving to a newer model?',
        category: 'ccdvp_incidents',
        expectedDocSlugs: ['platform/model-deprecations'],
        expectedSectionKeys: ['platform/model-deprecations#migrating-to-replacements'],
        expectedTerm: 'model',
        taskStatements: ['ccdvp-incident-response-and-learning-loops'],
      },
    ],
  },
  // END Topic 7: ccdvp-incidents

  // BEGIN Topic 8: ccdvp-cost-and-speed (#287)
  {
    topicId: 'ccdvp-cost-and-speed',
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q08_first_token_or_reply_cost',
        query: 'How do I measure time to first token apart from the cost of the complete reply?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/reduce-latency', 'platform/streaming', 'platform/pricing'],
        expectedSectionKeys: [
          'platform/reduce-latency#how-to-measure-latency',
          'platform/streaming#event-types',
          'platform/pricing#model-pricing',
        ],
        expectedTerm: 'token',
        taskStatements: ['ccdvp-latency-engineering', 'ccdvp-cost-architecture-at-scale'],
      },
    ],
  },
  // END Topic 8: ccdvp-cost-and-speed

  // BEGIN Topic 9: ccdvp-security (#288)
  {
    topicId: 'ccdvp-security',
    docs: [
      // Filters, approvals, hooks, sandboxes and permissions: ccdvp-choose-the-guards
      {
        docSlug: 'platform/customer-support-chat',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        docSlug: 'platform/content-moderation',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
        page: {
          docTitle: 'Claude API — Content Moderation',
          sourceUrl:
            'https://platform.claude.com/docs/en/about-claude/use-case-guides/content-moderation.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/about-claude/use-case-guides/content-moderation',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/managed-agents-permission-policies',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-identity-secrets-and-audit-at-scale',
        ],
        page: {
          docTitle: 'Claude Managed Agents — Permission Policies',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/permission-policies.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/permission-policies',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/hooks',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        docSlug: 'agent-sdk/hooks',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-identity-secrets-and-audit-at-scale',
        ],
      },
      {
        docSlug: 'agent-sdk/permissions',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        docSlug: 'claude-code/permission-modes',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-identity-secrets-and-audit-at-scale',
        ],
      },
      {
        docSlug: 'claude-code/sandboxing',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        docSlug: 'anthropic-research/how-we-contain-claude',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
        ],
        page: {
          docTitle: 'Anthropic Research — How We Contain Claude Across Products',
          sourceUrl: 'https://www.anthropic.com/research/how-we-contain-claude',
          canonicalUrl: 'https://www.anthropic.com/research/how-we-contain-claude',
          sourcePortal: 'anthropic_research',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/claude-code-auto-mode',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
        page: {
          docTitle: 'Anthropic Research — How We Built Claude Code Auto Mode',
          sourceUrl: 'https://www.anthropic.com/research/claude-code-auto-mode',
          canonicalUrl: 'https://www.anthropic.com/research/claude-code-auto-mode',
          sourcePortal: 'anthropic_research',
          productArea: 'claude-code',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/code-execution-with-mcp',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
        page: {
          docTitle: 'Anthropic Research — Code Execution with MCP',
          sourceUrl: 'https://www.anthropic.com/research/code-execution-with-mcp',
          canonicalUrl: 'https://www.anthropic.com/research/code-execution-with-mcp',
          sourcePortal: 'anthropic_research',
          productArea: 'mcp',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/inference-hooks-configuration',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
        page: {
          docTitle: 'Claude Platform — Inference Hooks Configuration',
          sourceUrl:
            'https://platform.claude.com/docs/en/manage-claude/inference-hooks-configuration.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/manage-claude/inference-hooks-configuration',
          sourcePortal: 'platform_docs',
          productArea: 'security-governance',
          kind: 'markdown',
        },
      },
      // Ways in, ways out, MCP servers and test attacks: ccdvp-attack-your-own-agent
      {
        docSlug: 'platform/mitigate-jailbreaks',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
        ],
      },
      {
        docSlug: 'agent-sdk/secure-deployment',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
          'ccdvp-identity-secrets-and-audit-at-scale',
        ],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
          'ccdvp-identity-secrets-and-audit-at-scale',
        ],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment-risks',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
        ],
      },
      {
        docSlug: 'platform/mcp-connector',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        docSlug: 'mcp/security-best-practices',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        docSlug: 'mcp/local-server-security',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
        page: {
          docTitle: 'MCP — Local Server Security',
          sourceUrl:
            'https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security.md',
          canonicalUrl:
            'https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security',
          sourcePortal: 'mcp_spec',
          productArea: 'mcp',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/mcp',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        docSlug: 'claude-code/permissions',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        docSlug: 'claude-code/headless',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        docSlug: 'owasp/llm-top-10',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
        page: {
          docTitle: 'OWASP — Top 10 for LLMs and Gen AI Apps (2025)',
          sourceUrl: 'https://genai.owasp.org/llm-top-10/',
          canonicalUrl: 'https://genai.owasp.org/llm-top-10/',
          sourcePortal: 'owasp',
          productArea: 'security-governance',
          kind: 'html_article',
          license: 'CC BY-SA 4.0',
          credit: 'OWASP GenAI Security Project',
          licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        },
      },
      {
        docSlug: 'anthropic-news/challenges-in-red-teaming-ai-systems',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
        page: {
          docTitle: 'Anthropic — Challenges in Red Teaming AI Systems',
          sourceUrl: 'https://www.anthropic.com/news/challenges-in-red-teaming-ai-systems',
          canonicalUrl: 'https://www.anthropic.com/news/challenges-in-red-teaming-ai-systems',
          sourcePortal: 'anthropic_articles',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      // Service accounts, short-lived passes, keys and records: ccdvp-give-agents-an-identity
      {
        docSlug: 'platform/workload-identity-federation',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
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
      {
        docSlug: 'platform/wif-reference',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
        page: {
          docTitle: 'Claude API — WIF Reference',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/wif-reference.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/wif-reference',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/api-keys',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        docSlug: 'platform/usage-cost-analytics-api',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        docSlug: 'claude-docs/connectors-building-authentication',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
        page: {
          docTitle: 'Claude Connectors — Authentication',
          sourceUrl: 'https://claude.com/docs/connectors/building/authentication.md',
          canonicalUrl: 'https://claude.com/docs/connectors/building/authentication',
          sourcePortal: 'platform_docs',
          productArea: 'mcp',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'agent-sdk/hosting',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        docSlug: 'claude-code/monitoring-usage',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
        page: {
          docTitle: 'Claude Code — Monitoring Usage',
          sourceUrl: 'https://code.claude.com/docs/en/monitoring-usage.md',
          canonicalUrl: 'https://code.claude.com/docs/en/monitoring-usage',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
    ],
    goldenQueries: [
      {
        id: 'ccdvp_q09_tool_input_untrusted',
        query: 'How does an app keep tool input on the untrusted side of a boundary?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/mitigate-jailbreaks', 'owasp/llm-top-10'],
        expectedSectionKeys: ['platform/mitigate-jailbreaks#indirect-prompt-injection'],
        expectedTerm: 'injection',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_guard_for_words',
        query: 'Which guard fits a harm that stays in the reply and never reaches a tool?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/customer-support-chat'],
        expectedSectionKeys: [
          'platform/customer-support-chat#strengthen-input-and-output-guardrails',
        ],
        expectedTerm: 'guardrails',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_comment_categories',
        query: 'How does Claude check a comment against unsafe categories before people read it?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/content-moderation'],
        expectedSectionKeys: ['platform/content-moderation#build-a-strong-prompt'],
        expectedTerm: 'violation',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_each_call_waits',
        query: 'Which permission policy makes each tool call wait for approval?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/managed-agents-permission-policies'],
        expectedSectionKeys: [
          'platform/managed-agents-permission-policies#permission-policy-types',
        ],
        expectedTerm: 'always_ask',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_replace_tool_output',
        query: 'Which hook field replaces a tool result before Claude reads it?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['claude-code/hooks'],
        expectedSectionKeys: ['claude-code/hooks#posttooluse-decision-control'],
        expectedTerm: 'updatedToolOutput',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_guard_callback_fails',
        query: 'What happens to the tool call when a hook callback throws an error?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['agent-sdk/hooks'],
        expectedSectionKeys: ['agent-sdk/hooks#block-the-action-when-a-callback-fails'],
        expectedTerm: 'onFailure',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_permission_order',
        query: 'Do ask rules still apply in bypassPermissions mode?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['agent-sdk/permissions'],
        expectedSectionKeys: ['agent-sdk/permissions#how-permissions-are-evaluated'],
        expectedTerm: 'ask rule',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_no_mode_approves',
        query: 'Which tool calls does no permission mode approve by itself?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['claude-code/permission-modes'],
        expectedSectionKeys: ['claude-code/permission-modes#actions-no-mode-auto-approves'],
        expectedTerm: 'ask rule',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-identity-secrets-and-audit-at-scale',
        ],
      },
      {
        id: 'ccdvp_q09_outside_the_sandbox',
        query: 'Which tools and programs run outside the Bash sandbox?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['claude-code/sandboxing'],
        expectedSectionKeys: [
          'claude-code/sandboxing#tools-and-programs-that-run-outside-the-sandbox',
        ],
        expectedTerm: 'MCP server',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_false_negative_rate',
        query: 'Which false positive and false negative rates did the auto mode classifier reach?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['anthropic-research/claude-code-auto-mode'],
        expectedSectionKeys: ['anthropic-research/claude-code-auto-mode#results'],
        expectedTerm: 'false-negative',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_placeholder_and_back',
        query: 'How does a placeholder such as [PHONE_1] become the real value again?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['anthropic-research/code-execution-with-mcp'],
        expectedSectionKeys: [
          'anthropic-research/code-execution-with-mcp#privacy-preserving-operations',
        ],
        expectedTerm: 'untokenized',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_shadow_mode',
        query: 'How do I see the verdicts of a guard in shadow mode without blocking anyone?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/inference-hooks-configuration'],
        expectedSectionKeys: ['platform/inference-hooks-configuration#shadow-mode'],
        expectedTerm: 'shadow mode',
        taskStatements: ['ccdvp-runtime-guardrail-systems'],
      },
      {
        id: 'ccdvp_q09_allowed_site_leak',
        query: 'How can private data leave through a site that the allowlist permits?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['anthropic-research/how-we-contain-claude'],
        expectedSectionKeys: [
          'anthropic-research/how-we-contain-claude#risk-we-missed-exfiltration-through-an-approved-domain',
        ],
        expectedTerm: 'allowlist',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
        ],
      },
      {
        id: 'ccdvp_q09_sandbox_limits',
        query: 'What can the sandbox of a managed agent not stop?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment-risks'],
        expectedSectionKeys: [
          'platform/managed-agents-secure-deployment-risks#what-the-sandbox-can-and-cannot-do',
        ],
        expectedTerm: 'sandbox',
        taskStatements: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
        ],
      },
      {
        id: 'ccdvp_q09_untrusted_and_powerful',
        query: 'Which tools must an agent not hold when it reads untrusted input?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment'],
        expectedSectionKeys: [
          'platform/managed-agents-secure-deployment#keep-untrusted-input-away-from-powerful-tools',
        ],
        expectedTerm: 'untrusted input',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_pin_tool_list',
        query: 'How do I pin the tool list of an MCP server?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/mcp-connector'],
        expectedSectionKeys: ['platform/mcp-connector#pin-an-mcp-servers-tool-list-beta'],
        expectedTerm: 'pin',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_changed_tool_definition',
        query: 'Can a tool description carry an order, or change after I approved the server?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['mcp/local-server-security'],
        expectedSectionKeys: [
          'mcp/local-server-security#treat-tool-definitions-as-untrusted-input',
        ],
        expectedTerm: 'tool definitions',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_token_from_environment',
        query: 'How does a project .mcp.json read a token from an environment variable?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['claude-code/mcp'],
        expectedSectionKeys: ['claude-code/mcp#environment-variable-expansion-in-mcpjson'],
        expectedTerm: 'environment variable',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_allow_one_mcp_tool',
        query: 'How do permission rules allow or deny a single MCP tool?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['claude-code/permissions'],
        expectedSectionKeys: ['claude-code/permissions#mcp'],
        expectedTerm: 'mcp__',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_headless_skips_approval',
        query: 'Does claude -p ask before it connects the MCP servers of a project?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['claude-code/headless'],
        expectedSectionKeys: ['claude-code/headless#start-faster-with-bare-mode'],
        expectedTerm: '.mcp.json',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_local_server_compromise',
        query: 'How can a local MCP server harm the computer on which it runs?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['mcp/security-best-practices'],
        expectedSectionKeys: ['mcp/security-best-practices#attack-description-3'],
        expectedTerm: 'local MCP server',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_owasp_numbers',
        query: 'Which risks stand in the OWASP Top 10 for LLM applications?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['owasp/llm-top-10'],
        expectedSectionKeys: [
          'owasp/llm-top-10#2025-top-10-risk-mitigations-for-llms-and-gen-ai-apps',
        ],
        expectedTerm: 'Prompt Injection',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_red_team_to_test',
        query: 'How does a red team exercise become a test that runs again and again?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['anthropic-news/challenges-in-red-teaming-ai-systems'],
        expectedSectionKeys: [
          'anthropic-news/challenges-in-red-teaming-ai-systems#how-do-we-go-from-qualitative-red-teaming-to-quantitative-evaluations',
        ],
        expectedTerm: 'red teaming',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
      },
      {
        id: 'ccdvp_q09_agent_service_account',
        query: 'Which identity does an agent get when it does not act as a person?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/workload-identity-federation'],
        expectedSectionKeys: ['platform/workload-identity-federation#service-accounts'],
        expectedTerm: 'service account',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        id: 'ccdvp_q09_leftover_key_wins',
        query: 'Which credential wins when an API key and federation are both set?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/workload-identity-federation', 'platform/wif-reference'],
        expectedSectionKeys: [
          'platform/workload-identity-federation#credential-precedence',
          'platform/wif-reference#credential-precedence',
        ],
        expectedTerm: 'ANTHROPIC_API_KEY',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        id: 'ccdvp_q09_exchange_refused',
        query: 'What does a refused token exchange return?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/wif-reference'],
        expectedSectionKeys: ['platform/wif-reference#token-exchange-errors'],
        expectedTerm: '401',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        id: 'ccdvp_q09_key_of_a_leaver',
        query: 'Which API key stops when a person leaves the organization?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/api-keys'],
        expectedSectionKeys: ['platform/api-keys#key-types'],
        expectedTerm: 'service account',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        id: 'ccdvp_q09_key_added_by_proxy',
        query: 'How does a proxy add a key without showing it to the agent?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['agent-sdk/secure-deployment'],
        expectedSectionKeys: ['agent-sdk/secure-deployment#the-proxy-pattern'],
        expectedTerm: 'proxy',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        id: 'ccdvp_q09_tool_keys_at_hosting',
        query: 'Where do the keys for outbound tools belong when I host an agent?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['agent-sdk/hosting'],
        expectedSectionKeys: ['agent-sdk/hosting#auth-and-secrets'],
        expectedTerm: 'credential',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        id: 'ccdvp_q09_connector_static_key',
        query: 'Can a connector send a static key in a request header?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['claude-docs/connectors-building-authentication'],
        expectedSectionKeys: [
          'claude-docs/connectors-building-authentication#static-credentials-in-request-headers',
        ],
        expectedTerm: 'header',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
      {
        id: 'ccdvp_q09_who_allowed_the_call',
        query: 'Which event records whether a tool call was allowed or refused, and by whom?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['claude-code/monitoring-usage'],
        expectedSectionKeys: ['claude-code/monitoring-usage#map-security-questions-to-events'],
        expectedTerm: 'tool_decision',
        taskStatements: ['ccdvp-identity-secrets-and-audit-at-scale'],
      },
    ],
  },
  // END Topic 9: ccdvp-security

  // BEGIN Topic 10: ccdvp-coding-fleets (#289)
  {
    topicId: 'ccdvp-coding-fleets',
    // The golden query needs `claude-code/code-review` in `docs`. It is new, so give it a `page`:
    // https://code.claude.com/docs/en/code-review.
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q10_review_or_merge_rule',
        query: 'How does an independent code review differ from a rule that blocks a merge?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/code-review'],
        expectedSectionKeys: [
          'claude-code/code-review#how-reviews-work',
          'claude-code/code-review#compare-ways-to-get-a-review',
        ],
        expectedTerm: 'review',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
    ],
  },
  // END Topic 10: ccdvp-coding-fleets

  // BEGIN Topic 11: ccdvp-unattended-and-company (#290)
  {
    topicId: 'ccdvp-unattended-and-company',
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q11_managed_unattended',
        query: 'Which managed settings still bind an unattended run that cannot ask for permission?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/permissions', 'claude-code/headless', 'claude-code/settings'],
        expectedSectionKeys: [
          'claude-code/permissions#managed-settings',
          'claude-code/headless#turn-off-permission-prompts-in-unattended-runs',
          'claude-code/settings#check-what-your-organization-enforces',
        ],
        expectedTerm: 'managed',
        taskStatements: [
          'ccdvp-unattended-and-event-driven-agent-operations',
          'ccdvp-organization-wide-coding-agent-configuration',
        ],
      },
    ],
  },
  // END Topic 11: ccdvp-unattended-and-company
];

const MOCK_1_DOMAIN_SPLIT = {
  'ccdvp-d1': 12,
  'ccdvp-d2': 14,
  'ccdvp-d3': 8,
  'ccdvp-d4': 7,
  'ccdvp-d5': 9,
  'ccdvp-d6': 5,
  'ccdvp-d7': 8,
  'ccdvp-d8': 7,
} as const;

/**
 * `knownPages` are the Foundations manifests. They come in as an argument, because
 * `exam-contracts.ts` imports this module and not the other way round.
 */
export function buildCcdvPContract(knownPages: readonly CuratedDocEntry[]): RegisteredExamContract {
  const { corpusManifest, goldenRetrievalQueries } = buildTopicSources({
    guide: GUIDE_DOC,
    taskStatements: TASK_STATEMENTS,
    guideQueries: GUIDE_QUERIES,
    blocks: CCDV_P_TOPIC_SOURCE_BLOCKS,
    knownPages,
  });
  return {
    examCode: 'ccdv-p',
    guideVersion: '1.0',
    aliases: ['CCDV-P', 'ccdv-p-v1.0'],
    idPrefix: 'ccdvp-',
    widgetPrefix: 'ccdvp_',
    liveRowId: 4,
    fullName: 'Claude Certified Developer – Professional',
    shortName: 'Developer – Professional',
    blueprintLabel: 'CCDV-P v1.0',
    homeDescription:
      'Run Claude in production. Starts where Developer – Foundations ends.',
    courseSummary: 'Interactive preparation course covering all eight exam areas.',
    prerequisiteExamCode: 'ccdv-f',
    guestLessonId: 'ccdvp-record-a-run',
    guide: {
      version: '1.0',
      url: CCDV_P_EXAM_GUIDE_PDF_URL,
      docSlug: GUIDE_DOC_SLUG,
      checkedDate: '2027-01-01',
    },
    examDomains: EXAM_DOMAINS,
    taskStatements: TASK_STATEMENTS,
    inventory: {
      examDomains: 8,
      taskStatements: 25,
      topics: 11,
      lessons: 35,
      topicTests: 11,
      topicTestItems: 100,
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
        'ccdvp-mock-1': MOCK_1_DOMAIN_SPLIT,
        'ccdvp-mock-2': {
          'ccdvp-d1': 12,
          'ccdvp-d2': 14,
          'ccdvp-d3': 9,
          'ccdvp-d4': 7,
          'ccdvp-d5': 8,
          'ccdvp-d6': 6,
          'ccdvp-d7': 7,
          'ccdvp-d8': 7,
        },
      },
      minMockItemsPerTaskStatement: 3,
      allowsMultipleResponse: true,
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
      multipleResponseCap: { averageLuckMultiplier: 1.2, rounding: 'ceil' },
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
    topicSources: CCDV_P_TOPIC_SOURCE_BLOCKS.map(({ topicId, docs }) => ({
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
