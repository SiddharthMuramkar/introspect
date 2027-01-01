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
    docs: [
      {
        docSlug: 'platform/opentelemetry',
        taskStatements: [
          'ccdvp-telemetry-and-instrumentation',
          'ccdvp-production-monitoring-and-alerting',
          'ccdvp-trace-analysis-at-scale',
        ],
        page: {
          docTitle: 'Claude API — OpenTelemetry Tracing',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/opentelemetry.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/opentelemetry',
          sourcePortal: 'platform_docs',
          productArea: 'evals-observability',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/opentelemetry-api',
        taskStatements: ['ccdvp-telemetry-and-instrumentation', 'ccdvp-trace-analysis-at-scale'],
        page: {
          docTitle: 'Claude API — Set Up OpenTelemetry with the Claude API',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/opentelemetry/api.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/opentelemetry/api',
          sourcePortal: 'platform_docs',
          productArea: 'evals-observability',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'agent-sdk/observability',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        docSlug: 'claude-code/monitoring-usage',
        taskStatements: [
          'ccdvp-telemetry-and-instrumentation',
          'ccdvp-production-monitoring-and-alerting',
          'ccdvp-trace-analysis-at-scale',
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
        docSlug: 'claude-code/hooks',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        docSlug: 'platform/messages-create',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        docSlug: 'platform/cache-diagnostics',
        taskStatements: ['ccdvp-telemetry-and-instrumentation', 'ccdvp-cost-architecture-at-scale'],
        page: {
          docTitle: 'Claude API — Cache Diagnostics',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'agent-sdk/cost-tracking',
        taskStatements: ['ccdvp-telemetry-and-instrumentation', 'ccdvp-cost-architecture-at-scale'],
        page: {
          docTitle: 'Claude Agent SDK — Track Cost and Usage',
          sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/cost-tracking.md',
          canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/cost-tracking',
          sourcePortal: 'code_docs',
          productArea: 'agent-sdk',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/citations',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        docSlug: 'platform/reduce-hallucinations',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        docSlug: 'platform/thinking',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        docSlug: 'platform/thinking-configuration',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        docSlug: 'platform/thinking-blocks',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
        page: {
          docTitle: 'Claude API — Thinking Blocks',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/blocks.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/blocks',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/api-and-data-retention',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        docSlug: 'platform/refusals-and-fallback',
        taskStatements: [
          'ccdvp-telemetry-and-instrumentation',
          'ccdvp-production-monitoring-and-alerting',
        ],
      },
      {
        docSlug: 'platform/handling-stop-reasons',
        taskStatements: [
          'ccdvp-telemetry-and-instrumentation',
          'ccdvp-production-monitoring-and-alerting',
        ],
      },
      {
        docSlug: 'platform/develop-tests',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        docSlug: 'platform/usage-cost-analytics-api',
        taskStatements: [
          'ccdvp-telemetry-and-instrumentation',
          'ccdvp-production-monitoring-and-alerting',
          'ccdvp-cost-architecture-at-scale',
        ],
      },
      {
        docSlug: 'platform/rate-limits',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        docSlug: 'platform/workspaces',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        docSlug: 'platform/spend-limits-api',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
        page: {
          docTitle: 'Claude API — Spend Limits API',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/spend-limits-api.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/spend-limits-api',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/api-keys',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        docSlug: 'platform/model-ids-and-versions',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        docSlug: 'anthropic-research/a-postmortem-of-three-recent-issues',
        taskStatements: [
          'ccdvp-production-monitoring-and-alerting',
          'ccdvp-trace-analysis-at-scale',
        ],
        page: {
          docTitle: 'Anthropic Research — A Postmortem of Three Recent Issues',
          sourceUrl: 'https://www.anthropic.com/research/a-postmortem-of-three-recent-issues',
          canonicalUrl: 'https://www.anthropic.com/research/a-postmortem-of-three-recent-issues',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/april-23-postmortem',
        taskStatements: [
          'ccdvp-production-monitoring-and-alerting',
          'ccdvp-trace-analysis-at-scale',
        ],
        page: {
          docTitle: 'Anthropic Research — An Update on Recent Claude Code Quality Reports',
          sourceUrl: 'https://www.anthropic.com/research/april-23-postmortem',
          canonicalUrl: 'https://www.anthropic.com/research/april-23-postmortem',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/clio',
        taskStatements: ['ccdvp-trace-analysis-at-scale'],
        page: {
          docTitle: 'Anthropic Research — Clio: Privacy-Preserving Insights into AI Use',
          sourceUrl: 'https://www.anthropic.com/research/clio',
          canonicalUrl: 'https://www.anthropic.com/research/clio',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: [
          'ccdvp-production-monitoring-and-alerting',
          'ccdvp-trace-analysis-at-scale',
        ],
      },
    ],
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
      {
        id: 'ccdvp_q01_trace_context_for_mcp',
        query: 'How does the trace context of a run reach an MCP server?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/opentelemetry-api'],
        expectedSectionKeys: ['platform/opentelemetry-api#trace-context-for-mcp-servers'],
        expectedTerm: 'traceparent',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        id: 'ccdvp_q01_count_tokens_once',
        query: 'Which spans do I sum so that I count no token twice?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/opentelemetry'],
        expectedSectionKeys: ['platform/opentelemetry#counting-tokens'],
        expectedTerm: 'anthropic.model_request',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        id: 'ccdvp_q01_content_modes',
        query: 'Which content mode leaves prompts and responses out of the exported spans?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/opentelemetry'],
        expectedSectionKeys: ['platform/opentelemetry#content-modes'],
        expectedTerm: 'Metadata only',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        id: 'ccdvp_q01_cache_miss_reason',
        query: 'Which cache miss reason says that the tools changed since the last request?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/cache-diagnostics'],
        expectedSectionKeys: ['platform/cache-diagnostics#cache-miss-reason-types'],
        expectedTerm: 'tools_changed',
        taskStatements: ['ccdvp-telemetry-and-instrumentation', 'ccdvp-cost-architecture-at-scale'],
      },
      {
        id: 'ccdvp_q01_parallel_tool_usage',
        query:
          'How do I count the usage of parallel tool calls with the same message ID only once?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['agent-sdk/cost-tracking'],
        expectedSectionKeys: ['agent-sdk/cost-tracking#track-per-step-usage'],
        expectedTerm: 'parallel',
        taskStatements: ['ccdvp-telemetry-and-instrumentation', 'ccdvp-cost-architecture-at-scale'],
      },
      {
        id: 'ccdvp_q01_zero_data_retention',
        query: 'Which features does zero data retention not cover?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/api-and-data-retention'],
        expectedSectionKeys: ['platform/api-and-data-retention#what-legacy-zdr-does-not-cover'],
        expectedTerm: 'ZDR',
        taskStatements: ['ccdvp-telemetry-and-instrumentation'],
      },
      {
        id: 'ccdvp_q01_refusals_in_error_rates',
        query: 'Do error rates include refusals with the HTTP status 200?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/refusals-and-fallback'],
        expectedTerm: 'Error rates',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        id: 'ccdvp_q01_unusual_token_use',
        query: 'Which alert tells me about unusual token consumption of a user?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['claude-code/monitoring-usage'],
        expectedSectionKeys: ['claude-code/monitoring-usage#alerting-and-segmentation'],
        expectedTerm: 'token consumption',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        id: 'ccdvp_q01_usage_of_one_key',
        query: 'How do I group token usage by API key?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/usage-cost-analytics-api'],
        expectedSectionKeys: ['platform/usage-cost-analytics-api#usage-endpoint'],
        expectedTerm: 'api_key_id',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        id: 'ccdvp_q01_own_spend_limit',
        query: 'Which error comes back when a workspace reaches its own spend limit?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/rate-limits'],
        expectedSectionKeys: ['platform/rate-limits#setting-your-own-spend-limit'],
        expectedTerm: 'spend limit',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        id: 'ccdvp_q01_same_model_id',
        query: 'Do the weights of a model change while its model ID stays the same?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['platform/model-ids-and-versions'],
        expectedSectionKeys: [
          'platform/model-ids-and-versions#model-weights-versus-serving-infrastructure',
        ],
        expectedTerm: 'weights',
        taskStatements: ['ccdvp-production-monitoring-and-alerting'],
      },
      {
        id: 'ccdvp_q01_quiet_decline',
        query: 'Which caching change made answers worse because it dropped earlier reasoning?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['anthropic-research/april-23-postmortem'],
        expectedSectionKeys: [
          'anthropic-research/april-23-postmortem#a-caching-optimization-that-dropped-prior-reasoning',
        ],
        expectedTerm: 'reasoning',
        taskStatements: [
          'ccdvp-production-monitoring-and-alerting',
          'ccdvp-trace-analysis-at-scale',
        ],
      },
      {
        id: 'ccdvp_q01_share_of_requests',
        query: 'What share of requests went to the wrong servers in the worst hour?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['anthropic-research/a-postmortem-of-three-recent-issues'],
        expectedSectionKeys: [
          'anthropic-research/a-postmortem-of-three-recent-issues#1-context-window-routing-error',
        ],
        expectedTerm: '16%',
        taskStatements: ['ccdvp-trace-analysis-at-scale'],
      },
      {
        id: 'ccdvp_q01_pattern_across_chats',
        query:
          'How do many conversations together show a pattern that no single conversation shows?',
        category: 'ccdvp_monitoring',
        expectedDocSlugs: ['anthropic-research/clio'],
        expectedSectionKeys: [
          'anthropic-research/clio#identifying-and-blocking-coordinated-misuse',
        ],
        expectedTerm: 'pattern',
        taskStatements: ['ccdvp-trace-analysis-at-scale'],
      },
    ],
  },
  // END Topic 1: ccdvp-monitoring

  // BEGIN Topic 2: ccdvp-evaluation (#277)
  {
    topicId: 'ccdvp-evaluation',
    docs: [
      // Both new Lessons. Most of these pages serve the two Shared Lessons too.
      {
        docSlug: 'platform/develop-tests',
        taskStatements: [
          'ccdvp-evaluation-system-design',
          'ccdvp-llm-as-judge-engineering',
          'ccdvp-online-quality-measurement',
        ],
      },
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: [
          'ccdvp-evaluation-system-design',
          'ccdvp-llm-as-judge-engineering',
          'ccdvp-online-quality-measurement',
        ],
      },
      {
        docSlug: 'anthropic-research/statistical-approach-to-model-evals',
        taskStatements: ['ccdvp-evaluation-system-design', 'ccdvp-online-quality-measurement'],
      },
      {
        docSlug: 'anthropic-research/multi-agent-research-system',
        taskStatements: ['ccdvp-evaluation-system-design', 'ccdvp-online-quality-measurement'],
      },
      // ccdvp-write-the-release-rule
      {
        docSlug: 'claude-code/plugin-evals',
        taskStatements: ['ccdvp-evaluation-system-design', 'ccdvp-llm-as-judge-engineering'],
      },
      {
        docSlug: 'platform/choosing-a-model',
        taskStatements: ['ccdvp-evaluation-system-design'],
      },
      {
        docSlug: 'anthropic-research/april-23-postmortem',
        taskStatements: ['ccdvp-evaluation-system-design'],
        page: {
          docTitle: 'Anthropic Research — An Update on Recent Claude Code Quality Reports',
          sourceUrl: 'https://www.anthropic.com/research/april-23-postmortem',
          canonicalUrl: 'https://www.anthropic.com/research/april-23-postmortem',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/cookbook-misc-building-evals',
        taskStatements: ['ccdvp-evaluation-system-design'],
        page: {
          docTitle: 'Claude Cookbook — Building Evals',
          sourceUrl: 'https://platform.claude.com/cookbook/misc-building-evals',
          canonicalUrl: 'https://platform.claude.com/cookbook/misc-building-evals',
          sourcePortal: 'platform_docs',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/eval-awareness-browsecomp',
        taskStatements: ['ccdvp-evaluation-system-design'],
        page: {
          docTitle: 'Anthropic Research — Eval Awareness in Claude Opus 4.6’s BrowseComp Performance',
          sourceUrl: 'https://www.anthropic.com/research/eval-awareness-browsecomp',
          canonicalUrl: 'https://www.anthropic.com/research/eval-awareness-browsecomp',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      // Shared Lesson topic-5-3-lesson-1
      {
        docSlug: 'platform/reduce-hallucinations',
        taskStatements: ['ccdvp-online-quality-measurement', 'ccdvp-runtime-guardrail-systems'],
      },
      {
        docSlug: 'anthropic-research/building-effective-agents',
        taskStatements: ['ccdvp-online-quality-measurement', 'ccdvp-runtime-guardrail-systems'],
      },
      // Shared Lesson ccarp-check-the-judge
      {
        docSlug: 'platform/model-ids-and-versions',
        taskStatements: ['ccdvp-llm-as-judge-engineering'],
      },
      {
        docSlug: 'anthropic-research/building-strong-safety-evaluations',
        taskStatements: ['ccdvp-evaluation-system-design', 'ccdvp-llm-as-judge-engineering'],
        page: {
          docTitle: 'Anthropic Research — Building Strong Safety Evaluations',
          sourceUrl: 'https://www.anthropic.com/research/building-strong-safety-evaluations',
          canonicalUrl: 'https://www.anthropic.com/research/building-strong-safety-evaluations',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/managed-agents-define-outcomes',
        taskStatements: ['ccdvp-llm-as-judge-engineering'],
        page: {
          docTitle: 'Claude Managed Agents — Define Outcomes',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/define-outcomes.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/define-outcomes',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-alignment/bloom-auto-evals',
        taskStatements: ['ccdvp-llm-as-judge-engineering'],
        page: {
          docTitle: 'Anthropic Alignment — Bloom: Automated Behavioral Evaluations',
          sourceUrl: 'https://alignment.anthropic.com/2025/bloom-auto-evals/',
          canonicalUrl: 'https://alignment.anthropic.com/2025/bloom-auto-evals/',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      // ccdvp-measure-live-quality
      {
        docSlug: 'anthropic-research/a-postmortem-of-three-recent-issues',
        taskStatements: ['ccdvp-online-quality-measurement'],
        page: {
          docTitle: 'Anthropic Research — A Postmortem of Three Recent Issues',
          sourceUrl: 'https://www.anthropic.com/research/a-postmortem-of-three-recent-issues',
          canonicalUrl: 'https://www.anthropic.com/research/a-postmortem-of-three-recent-issues',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: ['ccdvp-online-quality-measurement'],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment-monitoring',
        taskStatements: ['ccdvp-online-quality-measurement'],
      },
      {
        docSlug: 'platform/customer-support-chat',
        taskStatements: ['ccdvp-online-quality-measurement'],
      },
      {
        docSlug: 'platform/legal-summarization',
        taskStatements: ['ccdvp-online-quality-measurement'],
        page: {
          docTitle: 'Claude API — Legal Summarization',
          sourceUrl: 'https://platform.claude.com/docs/en/about-claude/use-case-guides/legal-summarization.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/use-case-guides/legal-summarization',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/cache-diagnostics',
        taskStatements: ['ccdvp-online-quality-measurement'],
        page: {
          docTitle: 'Claude API — Cache Diagnostics',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
    ],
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
      {
        id: 'ccdvp_t2_q01_live_quality_methods',
        query: 'When does A/B testing fit better than production monitoring or user feedback?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['anthropic-research/demystifying-evals-for-ai-agents'],
        expectedSectionKeys: [
          'anthropic-research/demystifying-evals-for-ai-agents#an-overview-of-approaches-for-understanding-ai-agent-performance',
          'anthropic-research/demystifying-evals-for-ai-agents#how-evals-fit-with-other-methods-for-a-holistic-understanding-of-agents',
        ],
        expectedTerm: 'A/B testing',
        taskStatements: ['ccdvp-online-quality-measurement'],
      },
      {
        id: 'ccdvp_t2_q02_graduate_to_regression_suite',
        query: 'When can a hard eval case graduate to the regression suite?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['anthropic-research/demystifying-evals-for-ai-agents'],
        expectedSectionKeys: [
          'anthropic-research/demystifying-evals-for-ai-agents#capability-vs-regression-evals',
        ],
        expectedTerm: 'regression suite',
        taskStatements: ['ccdvp-evaluation-system-design'],
      },
      {
        id: 'ccdvp_t2_q03_missed_prompt_regression',
        query: 'How did a system prompt change pass weeks of internal testing and still lower quality?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['anthropic-research/april-23-postmortem'],
        expectedSectionKeys: [
          'anthropic-research/april-23-postmortem#a-system-prompt-change-to-reduce-verbosity',
        ],
        expectedTerm: 'broader set of evaluations',
        taskStatements: ['ccdvp-evaluation-system-design'],
      },
      {
        id: 'ccdvp_t2_q04_parts_of_an_eval',
        query: 'Which parts does an eval have besides the input prompt and the output?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['platform/cookbook-misc-building-evals'],
        expectedTerm: 'golden answer',
        taskStatements: ['ccdvp-evaluation-system-design'],
      },
      {
        id: 'ccdvp_t2_q05_leaked_answers',
        query: 'How do benchmark answers leak onto the public web and contaminate an eval?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['anthropic-research/eval-awareness-browsecomp'],
        expectedTerm: 'contamination',
        taskStatements: ['ccdvp-evaluation-system-design'],
      },
      {
        id: 'ccdvp_t2_q06_saturated_tasks',
        query: 'What are saturated eval tasks still useful for?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['anthropic-research/building-strong-safety-evaluations'],
        expectedSectionKeys: [
          'anthropic-research/building-strong-safety-evaluations#dont-make-it-too-easy-or-too-hard-for-models-to-pass',
        ],
        expectedTerm: 'saturated',
        taskStatements: ['ccdvp-evaluation-system-design'],
      },
      {
        id: 'ccdvp_t2_q07_vague_criteria',
        query: 'Why do vague rubric criteria produce noisy evaluations by the grader?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['platform/managed-agents-define-outcomes'],
        expectedSectionKeys: ['platform/managed-agents-define-outcomes#create-a-rubric'],
        expectedTerm: 'vague criteria',
        taskStatements: ['ccdvp-llm-as-judge-engineering'],
      },
      {
        id: 'ccdvp_t2_q08_judge_against_human_labels',
        query: 'How well do the scores of a judge model agree with human labels?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['anthropic-alignment/bloom-auto-evals'],
        expectedSectionKeys: ['anthropic-alignment/bloom-auto-evals#judge-trust-and-calibration'],
        expectedTerm: 'human',
        taskStatements: ['ccdvp-llm-as-judge-engineering'],
      },
      {
        id: 'ccdvp_t2_q09_evaluate_live_systems',
        query: 'Why run quality evaluations continuously on production systems?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['anthropic-research/a-postmortem-of-three-recent-issues'],
        expectedSectionKeys: [
          'anthropic-research/a-postmortem-of-three-recent-issues#what-were-changing',
        ],
        expectedTerm: 'production systems',
        taskStatements: ['ccdvp-online-quality-measurement'],
      },
      {
        id: 'ccdvp_t2_q10_no_single_right_answer',
        query: 'How do I evaluate summaries when there are no clear-cut, objective metrics?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['platform/legal-summarization'],
        expectedSectionKeys: ['platform/legal-summarization#establish-success-criteria'],
        expectedTerm: 'objective metrics',
        taskStatements: ['ccdvp-online-quality-measurement'],
      },
      {
        id: 'ccdvp_t2_q11_cache_reads_stopped',
        query: 'How do I find out why cache reads dropped to zero after a release?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['platform/cache-diagnostics'],
        expectedTerm: 'previous_message_id',
        taskStatements: ['ccdvp-online-quality-measurement'],
      },
      {
        id: 'ccdvp_t2_q12_enough_questions',
        query: 'How many questions does an eval need to detect a small difference between two versions?',
        category: 'ccdvp_evaluation',
        expectedDocSlugs: ['anthropic-research/statistical-approach-to-model-evals'],
        expectedSectionKeys: [
          'anthropic-research/statistical-approach-to-model-evals#recommendation-5-use-power-analysis',
        ],
        expectedTerm: 'power analysis',
        taskStatements: ['ccdvp-online-quality-measurement'],
      },
    ],
  },
  // END Topic 2: ccdvp-evaluation

  // BEGIN Topic 3: ccdvp-reliability (#278)
  {
    topicId: 'ccdvp-reliability',
    docs: [
      // What failed, and when to stop calling: ccdvp-stop-calling-a-dead-service
      {
        docSlug: 'platform/errors',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
        ],
      },
      {
        docSlug: 'platform/handling-stop-reasons',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-scale-and-throughput-management',
          'ccdvp-runtime-guardrail-systems',
        ],
      },
      {
        docSlug: 'platform/refusals-and-fallback',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-scale-and-throughput-management',
          'ccdvp-runtime-guardrail-systems',
        ],
      },
      {
        docSlug: 'platform/refusals-and-fallback-responses',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-scale-and-throughput-management',
          'ccdvp-runtime-guardrail-systems',
        ],
        page: {
          docTitle: 'Claude API — Refusal Responses',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/responses.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/responses',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/handle-streaming-refusals',
        taskStatements: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-runtime-guardrail-systems',
        ],
      },
      {
        docSlug: 'platform/refusals-and-fallback-troubleshooting',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
        ],
      },
      {
        docSlug: 'aws/circuit-breaker',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
        page: {
          docTitle: 'AWS Prescriptive Guidance — Circuit Breaker Pattern',
          sourceUrl:
            'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html',
          canonicalUrl:
            'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html',
          sourcePortal: 'aws_docs',
          productArea: 'reliability-resilience',
          kind: 'html_article',
          license: 'CC BY-SA 4.0 (docs) / MIT-0 (code)',
          credit: 'Amazon Web Services',
          licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        },
      },
      // Where else a call can go: ccdvp-pick-a-fallback
      {
        docSlug: 'platform/server-side-fallback',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        docSlug: 'platform/refusals-and-fallback-fallback-models',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
        page: {
          docTitle: 'Claude API — Permitted Fallback Models',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/fallback-models.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/fallback-models',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/client-side-fallback',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
        page: {
          docTitle: 'Claude API — Client-Side Fallback',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/client-side-fallback.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/client-side-fallback',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/model-config',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        docSlug: 'platform/claude-in-amazon-bedrock',
        taskStatements: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-production-mcp-and-change-management',
        ],
        page: {
          docTitle: 'Claude API — Claude in Amazon Bedrock',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock',
          sourcePortal: 'platform_docs',
          productArea: 'cloud-platforms',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-platform-on-aws',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
        page: {
          docTitle: 'Claude API — Claude Platform on AWS',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws',
          sourcePortal: 'platform_docs',
          productArea: 'cloud-platforms',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-models-on-google-cloud-google-managed',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
        page: {
          docTitle: 'Claude API — Claude Models on Google Cloud (Google Managed)',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed',
          sourcePortal: 'platform_docs',
          productArea: 'cloud-platforms',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-in-microsoft-foundry',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
        page: {
          docTitle: 'Claude API — Claude in Microsoft Foundry',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry',
          sourcePortal: 'platform_docs',
          productArea: 'cloud-platforms',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/opus-5-6-migration-guide',
        taskStatements: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-production-mcp-and-change-management',
        ],
        page: {
          docTitle: 'Claude API — Claude Opus 5.6 Migration Guide',
          sourceUrl: 'https://platform.claude.com/docs/en/models/opus-5-6/migration-guide.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/models/opus-5-6/migration-guide',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/claude-apps-gateway-config',
        taskStatements: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-production-mcp-and-change-management',
        ],
        page: {
          docTitle: 'Claude Code — Claude Apps Gateway Configuration',
          sourceUrl: 'https://code.claude.com/docs/en/claude-apps-gateway-config.md',
          canonicalUrl: 'https://code.claude.com/docs/en/claude-apps-gateway-config',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/llm-gateway-protocol',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
        page: {
          docTitle: 'Claude Code — Gateway Compatibility Guide',
          sourceUrl: 'https://code.claude.com/docs/en/llm-gateway-protocol.md',
          canonicalUrl: 'https://code.claude.com/docs/en/llm-gateway-protocol',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      // Which limit is full: ccdvp-find-the-full-limit
      {
        docSlug: 'platform/rate-limits',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-scale-and-throughput-management',
        ],
      },
      {
        docSlug: 'platform/batch-processing',
        taskStatements: ['ccdvp-scale-and-throughput-management'],
      },
    ],
    goldenQueries: [
      {
        id: 'ccdvp_q03_stop_retrying',
        query: 'When should an app stop retrying a degraded downstream service?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['aws/circuit-breaker'],
        expectedSectionKeys: [
          'aws/circuit-breaker#circuit-breaker-motivation',
          'aws/circuit-breaker#circuit-breaker-applicability',
        ],
        expectedTerm: 'circuit breaker',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        id: 'ccdvp_q03_sdk_retries',
        query: 'Which failed requests do the SDKs retry, and how long do they wait?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/errors'],
        expectedSectionKeys: ['platform/errors#retries'],
        expectedTerm: 'retry-after',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
        ],
      },
      {
        id: 'ccdvp_q03_window_full',
        query: 'What should my app do when Claude stops because the context window is full?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/handling-stop-reasons'],
        expectedSectionKeys: ['platform/handling-stop-reasons#modelcontextwindowexceeded'],
        expectedTerm: 'context window',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
        ],
      },
      {
        id: 'ccdvp_q03_refusal_not_caught',
        query: "Why don't error handlers and automatic retries catch a refusal?",
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/refusals-and-fallback'],
        expectedSectionKeys: ['platform/refusals-and-fallback#what-refusals-and-fallback-do'],
        expectedTerm: 'automatic retries',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-runtime-guardrail-systems',
        ],
      },
      {
        id: 'ccdvp_q03_refusal_category',
        query: 'Which field of a refused response names the policy area?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/refusals-and-fallback-responses'],
        expectedSectionKeys: ['platform/refusals-and-fallback-responses#stop-details'],
        expectedTerm: 'category',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-runtime-guardrail-systems',
        ],
      },
      {
        id: 'ccdvp_q03_refused_stream',
        query: 'What do I do with the partial output when a stream ends in a refusal?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/handle-streaming-refusals'],
        expectedSectionKeys: ['platform/handle-streaming-refusals#what-to-do'],
        expectedTerm: 'partial',
        taskStatements: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-runtime-guardrail-systems',
        ],
      },
      {
        id: 'ccdvp_q03_refusal_despite_fallback',
        query: 'Why did a refusal come back although fallback is set up?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/refusals-and-fallback-troubleshooting'],
        expectedSectionKeys: [
          'platform/refusals-and-fallback-troubleshooting#fallback-is-set-up-and-a-refusal-still-came-back',
        ],
        expectedTerm: 'refusal',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
        ],
      },
      {
        id: 'ccdvp_q03_overload_has_no_fallback',
        query: 'Does the fallbacks field switch models after an overload or a rate limit?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/server-side-fallback'],
        expectedSectionKeys: ['platform/server-side-fallback#what-server-side-fallback-does'],
        expectedTerm: 'overload',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        id: 'ccdvp_q03_permitted_fallback_models',
        query: 'Which models may I name as fallback for a requested model?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/refusals-and-fallback-fallback-models'],
        expectedSectionKeys: [
          'platform/refusals-and-fallback-fallback-models#permitted-fallback-models',
        ],
        expectedTerm: 'fallback',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        id: 'ccdvp_q03_fallback_in_the_sdk',
        query: 'What does the SDK middleware send to the next model after a refusal?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/client-side-fallback'],
        expectedSectionKeys: ['platform/client-side-fallback#what-client-side-fallback-does'],
        expectedTerm: 'middleware',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        id: 'ccdvp_q03_claude_code_chain',
        query: 'When does Claude Code switch to a model of its own fallback chain?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['claude-code/model-config'],
        expectedSectionKeys: ['claude-code/model-config#fallback-model-chains'],
        expectedTerm: 'overloaded',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        id: 'ccdvp_q03_bedrock_gaps',
        query: 'Which features of the Claude API are missing in Amazon Bedrock?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/claude-in-amazon-bedrock'],
        expectedSectionKeys: ['platform/claude-in-amazon-bedrock#features-not-supported'],
        expectedTerm: 'MCP connector',
        taskStatements: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-production-mcp-and-change-management',
        ],
      },
      {
        id: 'ccdvp_q03_claude_platform_on_aws_gaps',
        query: 'Which capabilities are not available on Claude Platform on AWS?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/claude-platform-on-aws'],
        expectedSectionKeys: ['platform/claude-platform-on-aws#features-not-supported'],
        expectedTerm: 'Fast mode',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        id: 'ccdvp_q03_any_region_endpoint',
        query: 'Which Google Cloud endpoint type sends a request to any region with free capacity?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/claude-models-on-google-cloud-google-managed'],
        expectedSectionKeys: [
          'platform/claude-models-on-google-cloud-google-managed#global-multi-region-and-regional-endpoints',
        ],
        expectedTerm: 'data residency',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        id: 'ccdvp_q03_foundry_on_azure_gaps',
        query: 'Which features are missing in Microsoft Foundry when the model is hosted on Azure?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/claude-in-microsoft-foundry'],
        expectedSectionKeys: [
          'platform/claude-in-microsoft-foundry#additional-features-not-supported-when-hosted-on-azure',
        ],
        expectedTerm: 'Files API',
        taskStatements: ['ccdvp-reliability-engineering-for-claude-services'],
      },
      {
        id: 'ccdvp_q03_model_id_per_platform',
        query: 'Which model ID does each cloud platform expect for Claude Opus 5.6?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/opus-5-6-migration-guide'],
        expectedSectionKeys: ['platform/opus-5-6-migration-guide#update-the-model-id'],
        expectedTerm: 'claude-opus-5-6',
        taskStatements: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-production-mcp-and-change-management',
        ],
      },
      {
        id: 'ccdvp_q03_gateway_failover',
        query: 'On which responses does the gateway fail over to the next upstream?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['claude-code/claude-apps-gateway-config'],
        expectedSectionKeys: ['claude-code/claude-apps-gateway-config#upstreams'],
        expectedTerm: 'fails over',
        taskStatements: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-production-mcp-and-change-management',
        ],
      },
      {
        id: 'ccdvp_q03_gateway_drops_cache_marks',
        query: 'What happens when a gateway strips the cache_control markers?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['claude-code/llm-gateway-protocol'],
        expectedSectionKeys: ['claude-code/llm-gateway-protocol#beta-header-and-body-field-pairs'],
        expectedTerm: 'uncached input',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q03_full_limit',
        query: 'Which per-minute limits can return a 429, and which one is full?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/rate-limits'],
        expectedSectionKeys: ['platform/rate-limits#rate-limits'],
        expectedTerm: 'OTPM',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-scale-and-throughput-management',
        ],
      },
      {
        id: 'ccdvp_q03_ramp_limit',
        query:
          'Why do requests fail with a 429 after a sharp increase while I am under my rate limits?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/rate-limits'],
        expectedSectionKeys: ['platform/rate-limits#ramp-limits'],
        expectedTerm: 'ramp limit',
        taskStatements: ['ccdvp-scale-and-throughput-management'],
      },
      {
        id: 'ccdvp_q03_expired_batch_rows',
        query: 'What happens to batch requests that are not finished after 24 hours?',
        category: 'ccdvp_reliability',
        expectedDocSlugs: ['platform/batch-processing'],
        expectedSectionKeys: ['platform/batch-processing#batch-limitations'],
        expectedTerm: '24 hours',
        taskStatements: ['ccdvp-scale-and-throughput-management'],
      },
    ],
  },
  // END Topic 3: ccdvp-reliability

  // BEGIN Topic 4: ccdvp-releases-and-search (#279)
  {
    topicId: 'ccdvp-releases-and-search',
    docs: [
      // One release and the way back: ccdvp-release-and-roll-back
      {
        docSlug: 'platform/mcp-connector',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        docSlug: 'claude-docs/connectors-building',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
        page: {
          docTitle: 'Claude Connectors — Build an MCP Server',
          sourceUrl: 'https://claude.com/docs/connectors/building.md',
          canonicalUrl: 'https://claude.com/docs/connectors/building',
          sourcePortal: 'platform_docs',
          productArea: 'mcp',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-docs/connectors-building-authentication',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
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
        docSlug: 'mcp/streamable-http',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        docSlug: 'mcp/authorization',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        docSlug: 'platform/model-ids-and-versions',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        docSlug: 'platform/model-deprecations',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        docSlug: 'platform/managed-agents-agent-setup',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        docSlug: 'platform/managed-agents-sessions',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        docSlug: 'platform/cookbook-managed-agents-prompt-versioning-and-rollback',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
        page: {
          docTitle: 'Claude Cookbook — Prompt Versioning and Rollback',
          sourceUrl:
            'https://platform.claude.com/cookbook/managed-agents-cma-prompt-versioning-and-rollback',
          canonicalUrl:
            'https://platform.claude.com/cookbook/managed-agents-cma-prompt-versioning-and-rollback',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        docSlug: 'platform/preserved-thinking-prefix-checks',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      // From the question to the right passage: ccdvp-find-the-lost-passage
      {
        docSlug: 'anthropic-articles/effective-context-engineering',
        taskStatements: [
          'ccdvp-retrieval-and-knowledge-grounding-at-scale',
          'ccdvp-context-and-memory-architecture',
        ],
      },
      {
        docSlug: 'anthropic-articles/building-agents-with-the-claude-agent-sdk',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
        page: {
          docTitle: 'Anthropic — Building Agents with the Claude Agent SDK',
          sourceUrl:
            'https://claude.com/resources/articles/building-agents-with-the-claude-agent-sdk',
          canonicalUrl:
            'https://claude.com/resources/articles/building-agents-with-the-claude-agent-sdk',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/contextual-retrieval',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        docSlug: 'platform/embeddings',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
        page: {
          docTitle: 'Claude API — Embeddings',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/embeddings.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/embeddings',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/cookbook-contextual-embeddings-guide',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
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
      // Sources, limits and signs of trust: ccdvp-show-how-sure-you-are and topic-5-3-lesson-2
      {
        docSlug: 'platform/citations',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        docSlug: 'platform/search-results',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        docSlug: 'platform/reduce-hallucinations',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        docSlug: 'platform/cookbook-retrieval-augmented-generation-guide',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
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
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        docSlug: 'platform/compaction',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        docSlug: 'anthropic-research/multi-agent-research-system',
        taskStatements: [
          'ccdvp-production-mcp-and-change-management',
          'ccdvp-retrieval-and-knowledge-grounding-at-scale',
          'ccdvp-multi-agent-orchestration',
        ],
      },
    ],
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
      {
        id: 'ccdvp_q04_last_version_that_worked',
        query: 'How do I go back to the last version of my prompt that worked?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/cookbook-managed-agents-prompt-versioning-and-rollback'],
        expectedTerm: 'version',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_pin_sessions_to_a_version',
        query: 'How do I keep some sessions on the old agent version while others get the new one?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/managed-agents-sessions'],
        expectedSectionKeys: ['platform/managed-agents-sessions#creating-a-session'],
        expectedTerm: 'version',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_new_version_on_update',
        query: 'When does a change to my agent create a new version?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/managed-agents-agent-setup'],
        expectedSectionKeys: [
          'platform/managed-agents-agent-setup#update-an-agent',
          'platform/managed-agents-agent-setup#update-semantics',
        ],
        expectedTerm: 'version',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_connector_token_refresh',
        query: 'Who refreshes the access token when I use the MCP connector in the Messages API?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/mcp-connector'],
        expectedSectionKeys: ['platform/mcp-connector#api-support'],
        expectedTerm: 'authorization_token',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_apps_refresh_tokens',
        query: 'When does Claude refresh the access token for my connector?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['claude-docs/connectors-building-authentication'],
        expectedSectionKeys: ['claude-docs/connectors-building-authentication#token-refresh'],
        expectedTerm: 'refresh',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_where_the_server_runs',
        query: 'Where does a remote MCP server for Claude run?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['claude-docs/connectors-building'],
        expectedSectionKeys: ['claude-docs/connectors-building#choose-where-the-server-runs'],
        expectedTerm: 'remote server',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_origin_header',
        query: 'What must a Streamable HTTP server do with a wrong Origin header?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['mcp/streamable-http'],
        expectedSectionKeys: ['mcp/streamable-http#security-endpoint'],
        expectedTerm: 'Origin',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_host_header',
        query: 'How do I set which Host headers my MCP server accepts?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['mcp/authorization'],
        expectedSectionKeys: ['mcp/authorization#deploying-beyond-localhost'],
        expectedTerm: 'host',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_fixed_model_id',
        query: 'Does a model ID without a date change to a newer model later?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/model-ids-and-versions'],
        expectedSectionKeys: ['platform/model-ids-and-versions#dateless-ids-are-pinned-snapshots'],
        expectedTerm: 'snapshot',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_model_retires',
        query: 'What happens to my requests when a model is retired?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/model-deprecations'],
        expectedSectionKeys: ['platform/model-deprecations#migrating-to-replacements'],
        expectedTerm: 'retire',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_test_before_cutover',
        query: 'How do I test a cheaper model on live traffic before I switch?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
        expectedSectionKeys: [
          'platform/optimizing-for-cost-and-intelligence#measure-on-your-own-workload',
        ],
        expectedTerm: 'traffic',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_change_tools_in_open_chat',
        query: 'Why does a request fail after I change the tools in an open conversation?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/preserved-thinking-prefix-checks'],
        expectedSectionKeys: [
          'platform/preserved-thinking-prefix-checks#if-your-code-changes-the-system-prompt-tools-or-history',
        ],
        expectedTerm: 'prefix check',
        taskStatements: ['ccdvp-production-mcp-and-change-management'],
      },
      {
        id: 'ccdvp_q04_agentic_or_semantic_search',
        query: 'Should I start with agentic search or semantic search?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['anthropic-articles/building-agents-with-the-claude-agent-sdk'],
        expectedSectionKeys: [
          'anthropic-articles/building-agents-with-the-claude-agent-sdk#semantic-search',
          'anthropic-articles/building-agents-with-the-claude-agent-sdk#agentic-search-and-the-file-system',
        ],
        expectedTerm: 'semantic search',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        id: 'ccdvp_q04_load_when_needed',
        query: 'How does an agent load data only when it needs it?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['anthropic-articles/effective-context-engineering'],
        expectedSectionKeys: [
          'anthropic-articles/effective-context-engineering#context-retrieval-and-agentic-search',
        ],
        expectedTerm: 'just in time',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        id: 'ccdvp_q04_exact_code_not_found',
        query: 'Why does a search by meaning miss an exact error code?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['anthropic-research/contextual-retrieval'],
        expectedSectionKeys: [
          'anthropic-research/contextual-retrieval#a-primer-on-rag-scaling-to-larger-knowledge-bases',
        ],
        expectedTerm: 'BM25',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        id: 'ccdvp_q04_embedding_model',
        query: 'Which embedding model can I use with Claude?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/embeddings'],
        expectedSectionKeys: ['platform/embeddings#how-to-get-embeddings-with-anthropic'],
        expectedTerm: 'Voyage',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        id: 'ccdvp_q04_measure_found_passages',
        query: 'How do I measure how often the right chunk is among the top results?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/cookbook-contextual-embeddings-guide'],
        expectedTerm: 'Pass@',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        id: 'ccdvp_q04_search_finds_nothing',
        query: 'What should my search tool return when it finds nothing?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/search-results'],
        expectedSectionKeys: ['platform/search-results#general-best-practices'],
        expectedTerm: 'No results found',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        id: 'ccdvp_q04_say_i_dont_know',
        query: 'How do I let Claude say that it does not know?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/reduce-hallucinations'],
        expectedSectionKeys: [
          'platform/reduce-hallucinations#basic-hallucination-minimization-strategies',
        ],
        expectedTerm: 'uncertainty',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        id: 'ccdvp_q04_precision_of_retrieval',
        query: 'How do I measure the precision and recall of my search apart from the answer?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['platform/cookbook-retrieval-augmented-generation-guide'],
        expectedTerm: 'precision',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
      {
        id: 'ccdvp_q04_claims_with_a_source',
        query: 'How do I check that each claim is supported by a source that was found?',
        category: 'ccdvp_releases_and_search',
        expectedDocSlugs: ['anthropic-research/demystifying-evals-for-ai-agents'],
        expectedSectionKeys: [
          'anthropic-research/demystifying-evals-for-ai-agents#evaluating-research-agents',
        ],
        expectedTerm: 'groundedness',
        taskStatements: ['ccdvp-retrieval-and-knowledge-grounding-at-scale'],
      },
    ],
  },
  // END Topic 4: ccdvp-releases-and-search

  // BEGIN Topic 5: ccdvp-agent-teams (#280)
  {
    topicId: 'ccdvp-agent-teams',
    docs: [
      // Choose who holds the plan
      {
        docSlug: 'anthropic-articles/multi-agent-coordination-patterns',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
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
        docSlug: 'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
        page: {
          docTitle: 'Anthropic — Building Multi-Agent Systems: When and How to Use Them',
          sourceUrl: 'https://claude.com/resources/articles/building-multi-agent-systems-when-and-how-to-use-them',
          canonicalUrl: 'https://claude.com/resources/articles/building-multi-agent-systems-when-and-how-to-use-them',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/multi-agent-research-system',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      { docSlug: 'agent-sdk/subagents', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'claude-code/workflows', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'claude-code/sub-agents', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      {
        docSlug: 'claude-code/agent-teams',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
        page: {
          docTitle: 'Claude Code — Agent Teams',
          sourceUrl: 'https://code.claude.com/docs/en/agent-teams.md',
          canonicalUrl: 'https://code.claude.com/docs/en/agent-teams',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/managed-agents-multiagent-orchestration',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      // Shared Lessons 5.2.2 and ccarp-check-a-team-of-agents. Lesson 5.2.2 cites the last four.
      { docSlug: 'agent-sdk/observability', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'agent-sdk/sessions', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'claude-code/best-practices', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'platform/handle-tool-calls', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'mcp/spec-server-tools', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      // Hold a worker's risky call
      {
        docSlug: 'platform/managed-agents-session-threads',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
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
        docSlug: 'platform/managed-agents-permission-policies',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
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
        docSlug: 'platform/managed-agents-async-tools-safety',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
        page: {
          docTitle: 'Claude Managed Agents — Use Async Tools Safely',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/async-tools-safety.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/async-tools-safety',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      { docSlug: 'claude-code/hooks', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'claude-code/permission-modes', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'agent-sdk/user-input', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      { docSlug: 'agent-sdk/permissions', taskStatements: ['ccdvp-multi-agent-orchestration'] },
      // Let your numbers decide
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
      {
        docSlug: 'anthropic-research/building-effective-agents',
        taskStatements: [
          'ccdvp-multi-agent-orchestration',
          'ccdvp-architecture-selection-at-scale',
        ],
      },
      {
        docSlug: 'anthropic-research/harness-design-long-running-apps',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
        page: {
          docTitle: 'Anthropic Research — Harness Design for Long-Running Application Development',
          sourceUrl: 'https://www.anthropic.com/research/harness-design-long-running-apps',
          canonicalUrl: 'https://www.anthropic.com/research/harness-design-long-running-apps',
          sourcePortal: 'anthropic_research',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'claude-dev/unhobbling-agent-harnesses',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
        page: {
          docTitle: 'Claude.dev — Unhobbling Agent Harnesses',
          sourceUrl: 'https://claude.dev/blog/unhobbling-agent-harnesses.md',
          canonicalUrl: 'https://claude.dev/blog/unhobbling-agent-harnesses/',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
        page: {
          docTitle: 'Anthropic — Building Agents: When to Fold Subagents into Your Main Agent Loop',
          sourceUrl: 'https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop',
          canonicalUrl: 'https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-articles/common-workflow-patterns-for-ai-agents-and-when-to-use-them',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
        page: {
          docTitle: 'Anthropic — Common Agentic Design Patterns for AI Agent Workflows',
          sourceUrl: 'https://claude.com/resources/articles/common-workflow-patterns-for-ai-agents-and-when-to-use-them',
          canonicalUrl: 'https://claude.com/resources/articles/common-workflow-patterns-for-ai-agents-and-when-to-use-them',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      { docSlug: 'agent-sdk/overview', taskStatements: ['ccdvp-architecture-selection-at-scale'] },
      { docSlug: 'agent-sdk/hosting', taskStatements: ['ccdvp-architecture-selection-at-scale'] },
      {
        docSlug: 'platform/managed-agents-overview',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
    ],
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
      {
        id: 'ccdvp_agent_teams_q01_one_agent_or_a_team',
        query: 'When does a team of agents pay, and when is one agent the better choice?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them'],
        expectedTerm: 'context',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      {
        id: 'ccdvp_agent_teams_q02_supervisor_or_shared_findings',
        query: 'Should a supervisor hand out the jobs, or should the agents share their findings directly?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['anthropic-articles/multi-agent-coordination-patterns'],
        expectedTerm: 'orchestrator',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      {
        id: 'ccdvp_agent_teams_q03_agents_that_write_to_each_other',
        query: 'Can the agents in a Claude Code team write to each other and share a task list?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['claude-code/agent-teams'],
        expectedTerm: 'task list',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      {
        id: 'ccdvp_agent_teams_q04_answer_a_worker_thread',
        query: 'Which session thread does a permission request from a worker come from, and where do I send the answer?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['platform/managed-agents-session-threads'],
        expectedTerm: 'session_thread_id',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      {
        id: 'ccdvp_agent_teams_q05_always_ask_policy',
        query: 'Which permission policy makes a tool call wait until a person allows it?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['platform/managed-agents-permission-policies'],
        expectedTerm: 'always_ask',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      {
        id: 'ccdvp_agent_teams_q06_approval_on_the_action',
        query: 'Why put the approval on the action itself and not on a separate tool that asks for approval?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['platform/managed-agents-async-tools-safety'],
        expectedTerm: 'approval',
        taskStatements: ['ccdvp-multi-agent-orchestration'],
      },
      {
        id: 'ccdvp_agent_teams_q07_success_on_every_run',
        query: 'How do I measure whether an agent succeeds on every run and not just once?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['anthropic-research/demystifying-evals-for-ai-agents'],
        expectedTerm: 'pass^k',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
      {
        id: 'ccdvp_agent_teams_q08_take_out_a_harness_part',
        query: 'Which part of a harness for a long-running application is still needed after a model upgrade?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['anthropic-research/harness-design-long-running-apps'],
        expectedTerm: 'load-bearing',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
      {
        id: 'ccdvp_agent_teams_q09_rules_for_an_older_model',
        query: 'Which review steps and process rules in an agent harness hold a newer model back?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['claude-dev/unhobbling-agent-harnesses'],
        expectedTerm: 'verification',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
      {
        id: 'ccdvp_agent_teams_q10_fold_subagents_back',
        query: 'When should I fold subagents back into the main agent loop?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop'],
        expectedTerm: 'skills',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
      {
        id: 'ccdvp_agent_teams_q11_workflow_pattern_for_the_job',
        query: 'When does a sequential, a parallel or an evaluator-optimizer workflow fit the job?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['anthropic-articles/common-workflow-patterns-for-ai-agents-and-when-to-use-them'],
        expectedTerm: 'sequential',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
      {
        id: 'ccdvp_agent_teams_q12_framework_or_direct_api',
        query: 'Should I use an agent framework or call the LLM API directly?',
        category: 'ccdvp_agent_teams',
        expectedDocSlugs: ['anthropic-research/building-effective-agents'],
        expectedTerm: 'framework',
        taskStatements: ['ccdvp-architecture-selection-at-scale'],
      },
    ],
  },
  // END Topic 5: ccdvp-agent-teams

  // BEGIN Topic 6: ccdvp-long-runs (#281)
  {
    topicId: 'ccdvp-long-runs',
    docs: [
      // What outlives a restart: ccdvp-survive-a-restart
      {
        docSlug: 'agent-sdk/sessions',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        docSlug: 'agent-sdk/hosting',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        docSlug: 'anthropic-research/effective-harnesses-for-long-running-agents',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        docSlug: 'anthropic-research/multi-agent-research-system',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        docSlug: 'platform/claude-prompting-best-practices',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        docSlug: 'claude-code/desktop-scheduled-tasks',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
        page: {
          docTitle: 'Claude Code — Desktop Scheduled Tasks',
          sourceUrl: 'https://code.claude.com/docs/en/desktop-scheduled-tasks.md',
          canonicalUrl: 'https://code.claude.com/docs/en/desktop-scheduled-tasks',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/preserved-thinking-prefix-checks',
        taskStatements: [
          'ccdvp-durable-execution-and-state-management',
          'ccdvp-context-and-memory-architecture',
        ],
      },
      {
        docSlug: 'mcp/spec-server-tools',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        docSlug: 'platform/managed-agents-migration',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        docSlug: 'platform/model-deprecations',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      // What a long run carries: ccdvp-keep-a-long-run-small
      {
        docSlug: 'platform/memory-tool',
        taskStatements: [
          'ccdvp-durable-execution-and-state-management',
          'ccdvp-context-and-memory-architecture',
        ],
      },
      {
        docSlug: 'platform/managed-agents-memory',
        taskStatements: [
          'ccdvp-durable-execution-and-state-management',
          'ccdvp-context-and-memory-architecture',
        ],
      },
      {
        docSlug: 'platform/manage-tool-context',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        docSlug: 'platform/context-editing',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      { docSlug: 'platform/compaction', taskStatements: ['ccdvp-context-and-memory-architecture'] },
      {
        docSlug: 'platform/compaction-on-demand',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        docSlug: 'platform/compaction-keep-recent-turns',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
        page: {
          docTitle: 'Claude API — Compaction That Keeps Recent Turns',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/compaction-keep-recent-turns.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/compaction-keep-recent-turns',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/mid-conversation-system-messages',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        docSlug: 'platform/tool-search-tool',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        docSlug: 'platform/prompt-caching-overview',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
    ],
    goldenQueries: [
      {
        id: 'ccdvp_q06_continue_a_session',
        query: 'How does an agent continue a session that was paused or interrupted?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['agent-sdk/sessions'],
        expectedSectionKeys: [
          'agent-sdk/sessions#continue-resume-and-fork',
          'agent-sdk/sessions#resume-by-id',
        ],
        expectedTerm: 'resume',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_disk_after_a_restart',
        query: 'What does an agent lose when its container restarts?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['agent-sdk/hosting'],
        expectedSectionKeys: [
          'agent-sdk/hosting#state-that-lives-on-local-disk',
          'agent-sdk/hosting#session-and-state-persistence',
        ],
        expectedTerm: 'SessionStore',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_progress_file_and_commit',
        query: 'What should a long-running agent leave behind at the end of each session?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['anthropic-research/effective-harnesses-for-long-running-agents'],
        expectedSectionKeys: [
          'anthropic-research/effective-harnesses-for-long-running-agents#incremental-progress',
        ],
        expectedTerm: 'progress',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_resume_after_an_error',
        query: 'How can a multi-agent system resume from where an error occurred?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['anthropic-research/multi-agent-research-system'],
        expectedSectionKeys: [
          'anthropic-research/multi-agent-research-system#production-reliability-and-engineering-challenges',
        ],
        expectedTerm: 'checkpoints',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_structured_state',
        query: 'Which format suits state data such as test results?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/claude-prompting-best-practices'],
        expectedSectionKeys: [
          'platform/claude-prompting-best-practices#state-management-best-practices',
        ],
        expectedTerm: 'structured formats',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_missed_runs',
        query: 'What happens to scheduled runs that were missed while the computer was asleep?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['claude-code/desktop-scheduled-tasks'],
        expectedSectionKeys: ['claude-code/desktop-scheduled-tasks#missed-runs'],
        expectedTerm: 'catch-up',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_changed_system_prompt',
        query:
          'What happens when the system prompt changes and earlier thinking blocks are sent back?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/preserved-thinking-prefix-checks'],
        expectedSectionKeys: [
          'platform/preserved-thinking-prefix-checks#what-each-model-does-when-the-prefix-check-fails',
        ],
        expectedTerm: '400',
        taskStatements: [
          'ccdvp-durable-execution-and-state-management',
          'ccdvp-context-and-memory-architecture',
        ],
      },
      {
        id: 'ccdvp_q06_untrusted_annotations',
        query: 'May a client trust the annotations of a tool from an unknown MCP server?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['mcp/spec-server-tools'],
        expectedSectionKeys: ['mcp/spec-server-tools#tool'],
        expectedTerm: 'untrusted',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_session_on_a_retired_model',
        query: 'What happens to a Managed Agents session when its model is retired?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/managed-agents-migration'],
        expectedSectionKeys: ['platform/managed-agents-migration#when-a-model-is-retired'],
        expectedTerm: 'retired',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_requests_to_retired_models',
        query: 'Do requests to a retired model still work?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/model-deprecations'],
        expectedSectionKeys: ['platform/model-deprecations#overview'],
        expectedTerm: 'fail',
        taskStatements: ['ccdvp-durable-execution-and-state-management'],
      },
      {
        id: 'ccdvp_q06_notes_for_the_next_session',
        query: 'How does the memory tool carry a project over several sessions?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/memory-tool'],
        expectedSectionKeys: [
          'platform/memory-tool#how-the-pattern-works',
          'platform/memory-tool#key-principle',
        ],
        expectedTerm: 'progress',
        taskStatements: [
          'ccdvp-durable-execution-and-state-management',
          'ccdvp-context-and-memory-architecture',
        ],
      },
      {
        id: 'ccdvp_q06_read_only_store',
        query: 'When should an agent get a memory store that it cannot change?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/managed-agents-memory'],
        expectedSectionKeys: ['platform/managed-agents-memory#attach-a-memory-store-to-a-session'],
        expectedTerm: 'read_only',
        taskStatements: [
          'ccdvp-durable-execution-and-state-management',
          'ccdvp-context-and-memory-architecture',
        ],
      },
      {
        id: 'ccdvp_q06_large_intermediate_results',
        query: 'What keeps large intermediate tool results out of the context window?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/manage-tool-context'],
        expectedSectionKeys: ['platform/manage-tool-context#programmatic-tool-calling'],
        expectedTerm: 'programmatic tool calling',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        id: 'ccdvp_q06_clear_old_tool_results',
        query: 'Which strategy clears old tool results and keeps the conversation?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/context-editing'],
        expectedSectionKeys: ['platform/context-editing#tool-result-clearing'],
        expectedTerm: 'tool result',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        id: 'ccdvp_q06_choose_how_to_compact',
        query: 'How do I choose between compaction at a token threshold and on demand?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/compaction'],
        expectedSectionKeys: ['platform/compaction#choose-how-to-compact'],
        expectedTerm: 'threshold',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        id: 'ccdvp_q06_rules_after_a_summary',
        query: 'Which instructions stop applying after an on-demand summary?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/compaction-on-demand'],
        expectedSectionKeys: [
          'platform/compaction-on-demand#limits-and-interactions-with-other-features',
        ],
        expectedTerm: 'stop applying',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        id: 'ccdvp_q06_keep_recent_turns',
        query: 'How do I keep the most recent turns when I compact a conversation?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/compaction-keep-recent-turns'],
        expectedSectionKeys: [
          'platform/compaction-keep-recent-turns#choose-which-turns-to-keep',
          'platform/compaction-keep-recent-turns#compact-the-older-turns-and-send-the-rest-after-the-block',
        ],
        expectedTerm: 'recent',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        id: 'ccdvp_q06_new_rule_keeps_the_cache',
        query: 'How do I add an instruction in the middle of a conversation and keep the cache?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/mid-conversation-system-messages'],
        expectedSectionKeys: [
          'platform/mid-conversation-system-messages#when-to-use-a-mid-conversation-system-message',
          'platform/mid-conversation-system-messages#combining-with-prompt-caching',
        ],
        expectedTerm: 'cache',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        id: 'ccdvp_q06_deferred_tools',
        query: 'Which tools should stay loaded when the others are deferred?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/tool-search-tool'],
        expectedSectionKeys: ['platform/tool-search-tool#deferred-tool-loading'],
        expectedTerm: 'non-deferred',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        id: 'ccdvp_q06_tool_change_breaks_cache',
        query: 'Which change makes the whole prompt cache invalid?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/prompt-caching-overview'],
        expectedSectionKeys: ['platform/prompt-caching-overview#what-invalidates-the-cache'],
        expectedTerm: 'tool definitions',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
      {
        id: 'ccdvp_q06_levers_on_a_short_run',
        query: 'Does context editing save money on a short run?',
        category: 'ccdvp_long_runs',
        expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
        expectedSectionKeys: [
          'platform/optimizing-for-cost-and-intelligence#manage-the-context-lifecycle',
        ],
        expectedTerm: 'context editing',
        taskStatements: ['ccdvp-context-and-memory-architecture'],
      },
    ],
  },
  // END Topic 6: ccdvp-long-runs

  // BEGIN Topic 7: ccdvp-incidents (#286)
  {
    topicId: 'ccdvp-incidents',
    // The two Google SRE pages and status.claude.com are link-only, so they don't stand here.
    docs: [
      // ccdvp-find-the-first-wrong-step
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-incident-response-and-learning-loops',
        ],
      },
      {
        docSlug: 'platform/refusals-and-fallback',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-incident-response-and-learning-loops',
        ],
      },
      {
        docSlug: 'anthropic-research/multi-agent-research-system',
        taskStatements: ['ccdvp-complex-failure-diagnosis'],
      },
      {
        docSlug: 'platform/managed-agents-session-observability',
        taskStatements: ['ccdvp-complex-failure-diagnosis'],
      },
      {
        docSlug: 'platform/refusals-and-fallback-troubleshooting',
        taskStatements: ['ccdvp-complex-failure-diagnosis'],
      },
      {
        docSlug: 'platform/managed-agents-session-threads',
        taskStatements: ['ccdvp-complex-failure-diagnosis'],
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
        docSlug: 'anthropic-research/a-postmortem-of-three-recent-issues',
        taskStatements: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-incident-response-and-learning-loops',
        ],
        page: {
          docTitle: 'Anthropic Research — A Postmortem of Three Recent Issues',
          sourceUrl: 'https://www.anthropic.com/research/a-postmortem-of-three-recent-issues',
          canonicalUrl: 'https://www.anthropic.com/research/a-postmortem-of-three-recent-issues',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      { docSlug: 'platform/troubleshooting-tool-use', taskStatements: ['ccdvp-complex-failure-diagnosis'] },
      {
        docSlug: 'platform/opentelemetry',
        taskStatements: ['ccdvp-complex-failure-diagnosis'],
        page: {
          docTitle: 'Claude API — OpenTelemetry Tracing',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/opentelemetry.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/opentelemetry',
          sourcePortal: 'platform_docs',
          productArea: 'evals-observability',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/refusals-and-fallback-responses',
        taskStatements: ['ccdvp-complex-failure-diagnosis'],
        page: {
          docTitle: 'Claude API — Refusal Responses',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/responses.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/reference/responses',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      // A helper's spans nest under the span of the call that started it.
      { docSlug: 'agent-sdk/observability', taskStatements: ['ccdvp-complex-failure-diagnosis'] },
      // ccdvp-contain-and-roll-back
      { docSlug: 'platform/errors', taskStatements: ['ccdvp-incident-response-and-learning-loops'] },
      { docSlug: 'claude-code/model-config', taskStatements: ['ccdvp-incident-response-and-learning-loops'] },
      {
        docSlug: 'anthropic-research/april-23-postmortem',
        taskStatements: ['ccdvp-incident-response-and-learning-loops'],
        page: {
          docTitle: 'Anthropic Research — An Update on Recent Claude Code Quality Reports',
          sourceUrl: 'https://www.anthropic.com/research/april-23-postmortem',
          canonicalUrl: 'https://www.anthropic.com/research/april-23-postmortem',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      { docSlug: 'platform/rate-limits', taskStatements: ['ccdvp-incident-response-and-learning-loops'] },
      {
        docSlug: 'platform/server-side-fallback',
        taskStatements: ['ccdvp-incident-response-and-learning-loops'],
      },
      // Serving changes under one model ID, which no rollback of your own can undo.
      { docSlug: 'platform/model-ids-and-versions', taskStatements: ['ccdvp-incident-response-and-learning-loops'] },
      // The first golden query expects this page.
      {
        docSlug: 'platform/model-deprecations',
        taskStatements: ['ccdvp-incident-response-and-learning-loops'],
      },
    ],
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
      {
        id: 'ccdvp_incidents_first_wrong_step',
        query: 'Why is every later turn of a long conversation declined, and how do I fix it?',
        category: 'ccdvp_incidents',
        expectedDocSlugs: ['platform/refusals-and-fallback-troubleshooting', 'platform/refusals-and-fallback-responses'],
        expectedSectionKeys: [
          'platform/refusals-and-fallback-troubleshooting#a-benign-request-was-declined',
          'platform/refusals-and-fallback-responses#continuing-after-a-refusal',
        ],
        expectedTerm: 'declined',
        taskStatements: ['ccdvp-complex-failure-diagnosis'],
      },
      {
        id: 'ccdvp_incidents_failure_into_test',
        query: 'How do I turn a real failure into a regression test that also covers cases where the behavior should not occur?',
        category: 'ccdvp_incidents',
        expectedDocSlugs: ['anthropic-research/demystifying-evals-for-ai-agents'],
        expectedSectionKeys: [
          'anthropic-research/demystifying-evals-for-ai-agents#collect-tasks-for-the-initial-eval-dataset',
          'anthropic-research/demystifying-evals-for-ai-agents#capability-vs-regression-evals',
        ],
        expectedTerm: 'regression',
        taskStatements: ['ccdvp-incident-response-and-learning-loops'],
      },
    ],
  },
  // END Topic 7: ccdvp-incidents

  // BEGIN Topic 8: ccdvp-cost-and-speed (#287)
  {
    topicId: 'ccdvp-cost-and-speed',
    docs: [
      { docSlug: 'platform/pricing', taskStatements: ['ccdvp-cost-architecture-at-scale'] },
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: ['ccdvp-cost-architecture-at-scale', 'ccdvp-latency-engineering'],
      },
      {
        docSlug: 'platform/usage-cost-analytics-api',
        taskStatements: [
          'ccdvp-scale-and-throughput-management',
          'ccdvp-cost-architecture-at-scale',
        ],
      },
      {
        docSlug: 'platform/token-counting',
        taskStatements: ['ccdvp-cost-architecture-at-scale'],
        page: {
          docTitle: 'Claude API — Token Counting',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/token-counting.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/token-counting',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-research/building-effective-agents',
        taskStatements: ['ccdvp-cost-architecture-at-scale'],
      },
      {
        docSlug: 'platform/prompt-caching-overview',
        taskStatements: ['ccdvp-cost-architecture-at-scale', 'ccdvp-latency-engineering'],
      },
      {
        docSlug: 'platform/cache-diagnostics',
        taskStatements: ['ccdvp-cost-architecture-at-scale', 'ccdvp-latency-engineering'],
        page: {
          docTitle: 'Claude API — Cache Diagnostics',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/cache-diagnostics',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/batch-processing',
        taskStatements: [
          'ccdvp-scale-and-throughput-management',
          'ccdvp-cost-architecture-at-scale',
        ],
      },
      {
        docSlug: 'platform/rate-limits',
        taskStatements: [
          'ccdvp-scale-and-throughput-management',
          'ccdvp-cost-architecture-at-scale',
        ],
      },
      {
        docSlug: 'platform/workspaces',
        taskStatements: [
          'ccdvp-scale-and-throughput-management',
          'ccdvp-cost-architecture-at-scale',
        ],
      },
      {
        docSlug: 'platform/rate-limits-api',
        taskStatements: ['ccdvp-scale-and-throughput-management'],
        page: {
          docTitle: 'Claude API — Rate Limits API',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/rate-limits-api.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/rate-limits-api',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-platform-on-aws',
        taskStatements: ['ccdvp-scale-and-throughput-management'],
        page: {
          docTitle: 'Claude API — Claude Platform on AWS',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-platform-on-aws',
          sourcePortal: 'platform_docs',
          productArea: 'cloud-platforms',
          kind: 'markdown',
        },
      },
      { docSlug: 'agent-sdk/hosting', taskStatements: ['ccdvp-scale-and-throughput-management'] },
      {
        docSlug: 'platform/cookbook-latency-optimization',
        taskStatements: ['ccdvp-latency-engineering'],
        page: {
          docTitle: 'Claude Cookbook — Latency Optimization on the Claude API',
          sourceUrl:
            'https://platform.claude.com/cookbook/latency-optimization-latency-optimization',
          canonicalUrl:
            'https://platform.claude.com/cookbook/latency-optimization-latency-optimization',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      { docSlug: 'platform/reduce-latency', taskStatements: ['ccdvp-latency-engineering'] },
      { docSlug: 'platform/glossary', taskStatements: ['ccdvp-latency-engineering'] },
      { docSlug: 'platform/streaming', taskStatements: ['ccdvp-latency-engineering'] },
      { docSlug: 'platform/thinking', taskStatements: ['ccdvp-latency-engineering'] },
      {
        docSlug: 'platform/effort',
        taskStatements: ['ccdvp-cost-architecture-at-scale', 'ccdvp-latency-engineering'],
      },
      { docSlug: 'platform/parallel-tool-use', taskStatements: ['ccdvp-latency-engineering'] },
      { docSlug: 'agent-sdk/agent-loop', taskStatements: ['ccdvp-latency-engineering'] },
      { docSlug: 'agent-sdk/observability', taskStatements: ['ccdvp-latency-engineering'] },
      {
        docSlug: 'claude-code/monitoring-usage',
        taskStatements: ['ccdvp-latency-engineering'],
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
      {
        id: 'ccdvp_q08_price_a_task',
        query: 'How do I price a task from the token counts in the usage of each response?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
        expectedSectionKeys: [
          'platform/optimizing-for-cost-and-intelligence#measure-on-your-own-workload',
        ],
        expectedTerm: 'usage',
        taskStatements: ['ccdvp-cost-architecture-at-scale'],
      },
      {
        id: 'ccdvp_q08_recount_for_new_model',
        query: 'Why does the same text count more tokens on a newer Claude model?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/token-counting'],
        expectedSectionKeys: ['platform/token-counting#supported-models'],
        expectedTerm: 'tokenizer',
        taskStatements: ['ccdvp-cost-architecture-at-scale'],
      },
      {
        id: 'ccdvp_q08_cheap_try_first',
        query: 'When should I run tasks at low effort and re-run only the failures at high effort?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
        expectedSectionKeys: [
          'platform/optimizing-for-cost-and-intelligence#re-run-failures-at-higher-effort',
        ],
        expectedTerm: 're-run',
        taskStatements: ['ccdvp-cost-architecture-at-scale'],
      },
      {
        id: 'ccdvp_q08_cache_miss_reason',
        query: 'Which cache miss reason tells me that the system prompt changed?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/cache-diagnostics'],
        expectedSectionKeys: ['platform/cache-diagnostics#cache-miss-reason-types'],
        expectedTerm: 'system_changed',
        taskStatements: ['ccdvp-cost-architecture-at-scale'],
      },
      {
        id: 'ccdvp_q08_batch_cache_hits',
        query: 'Are cache hits certain for the requests in a Message Batch?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/batch-processing'],
        expectedSectionKeys: [
          'platform/batch-processing#using-prompt-caching-with-message-batches',
        ],
        expectedTerm: 'best-effort',
        taskStatements: ['ccdvp-cost-architecture-at-scale'],
      },
      {
        id: 'ccdvp_q08_workspace_below_organization',
        query: 'Can a workspace limit be higher than the limits of my organization?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/workspaces', 'platform/rate-limits'],
        expectedSectionKeys: [
          'platform/workspaces#setting-workspace-limits',
          'platform/rate-limits#setting-lower-limits-for-workspaces',
        ],
        expectedTerm: 'workspace',
        taskStatements: ['ccdvp-scale-and-throughput-management'],
      },
      {
        id: 'ccdvp_q08_set_limits_from_code',
        query: 'How do I set the rate limits of a workspace with an API request?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/rate-limits-api'],
        expectedSectionKeys: ['platform/rate-limits-api#set-workspace-rate-limits'],
        expectedTerm: 'override',
        taskStatements: ['ccdvp-scale-and-throughput-management'],
      },
      {
        id: 'ccdvp_q08_limits_on_aws',
        query: 'How do I request higher rate limits on Claude Platform on AWS?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/claude-platform-on-aws'],
        expectedSectionKeys: ['platform/claude-platform-on-aws#rate-limits-and-quotas'],
        expectedTerm: 'Request higher limits',
        taskStatements: ['ccdvp-scale-and-throughput-management'],
      },
      {
        id: 'ccdvp_q08_how_late_is_usage_data',
        query: 'How many hours can it take until usage and cost data is complete?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/usage-cost-analytics-api'],
        expectedSectionKeys: ['platform/usage-cost-analytics-api#data-freshness'],
        expectedTerm: '24 hours',
        taskStatements: ['ccdvp-cost-architecture-at-scale'],
      },
      {
        id: 'ccdvp_q08_measure_the_wait',
        query: 'What is the difference between time to first token and time to last token?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/cookbook-latency-optimization'],
        expectedSectionKeys: ['platform/cookbook-latency-optimization#measuring-latency'],
        expectedTerm: 'TTFT',
        taskStatements: ['ccdvp-latency-engineering'],
      },
      {
        id: 'ccdvp_q08_run_calls_side_by_side',
        query:
          'Can I run the tool calls of one reply at the same time, and how do I return the results?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/parallel-tool-use'],
        expectedSectionKeys: ['platform/parallel-tool-use#execution-semantics'],
        expectedTerm: 'tool_result',
        taskStatements: ['ccdvp-latency-engineering'],
      },
      {
        id: 'ccdvp_q08_effort_keeps_cache',
        query: 'How can I change the effort in a conversation and keep the prompt cache?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['platform/effort', 'platform/prompt-caching-overview'],
        expectedSectionKeys: [
          'platform/effort#change-effort-mid-conversation',
          'platform/prompt-caching-overview#what-invalidates-the-cache',
        ],
        expectedTerm: 'effort',
        taskStatements: ['ccdvp-latency-engineering'],
      },
      {
        id: 'ccdvp_q08_request_duration_event',
        query: 'Which fields of a Claude Code API request event show how long the request took?',
        category: 'ccdvp_cost_and_speed',
        expectedDocSlugs: ['claude-code/monitoring-usage'],
        expectedSectionKeys: ['claude-code/monitoring-usage#api-request-event'],
        expectedTerm: 'duration_ms',
        taskStatements: ['ccdvp-latency-engineering'],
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
    docs: [
      // Pages that a Foundations exam already describes
      {
        docSlug: 'agent-sdk/subagents',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        docSlug: 'claude-code/workflows',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        docSlug: 'claude-code/best-practices',
        taskStatements: [
          'ccdvp-parallel-agent-orchestration-for-engineering-work',
          'ccdvp-verification-and-ai-code-review-operations',
        ],
      },
      {
        docSlug: 'claude-code/eval-builder',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        docSlug: 'claude-code/code-review-customize',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        docSlug: 'claude-code/github-actions',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        docSlug: 'claude-code/headless',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      // New pages
      {
        docSlug: 'claude-code/agents',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
        page: {
          docTitle: 'Claude Code — Run Agents in Parallel',
          sourceUrl: 'https://code.claude.com/docs/en/agents.md',
          canonicalUrl: 'https://code.claude.com/docs/en/agents',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/worktrees',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
        page: {
          docTitle: 'Claude Code — Run Parallel Sessions with Worktrees',
          sourceUrl: 'https://code.claude.com/docs/en/worktrees.md',
          canonicalUrl: 'https://code.claude.com/docs/en/worktrees',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/claude-projects',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
        page: {
          docTitle: 'Claude Code — Let Claude Coordinate Ongoing Work with Projects',
          sourceUrl: 'https://code.claude.com/docs/en/claude-projects.md',
          canonicalUrl: 'https://code.claude.com/docs/en/claude-projects',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/agent-teams',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
        page: {
          docTitle: 'Claude Code — Agent Teams',
          sourceUrl: 'https://code.claude.com/docs/en/agent-teams.md',
          canonicalUrl: 'https://code.claude.com/docs/en/agent-teams',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/monitoring-usage',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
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
        docSlug: 'claude-code/approvals-setup',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
        page: {
          docTitle: 'Claude Code — Set Up Claude Approvals',
          sourceUrl: 'https://code.claude.com/docs/en/approvals-setup.md',
          canonicalUrl: 'https://code.claude.com/docs/en/approvals-setup',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/code-review',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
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
        docSlug: 'claude-code/code-review-pull-requests',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
        page: {
          docTitle: 'Claude Code — Read and Request Reviews on a Pull Request',
          sourceUrl: 'https://code.claude.com/docs/en/code-review-pull-requests.md',
          canonicalUrl: 'https://code.claude.com/docs/en/code-review-pull-requests',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/approvals-github-rules',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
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
        docSlug: 'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
        page: {
          docTitle: 'Anthropic — Building Multi-Agent Systems: When and How to Use Them',
          sourceUrl: 'https://claude.com/resources/articles/building-multi-agent-systems-when-and-how-to-use-them',
          canonicalUrl: 'https://claude.com/resources/articles/building-multi-agent-systems-when-and-how-to-use-them',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-articles/multi-agent-coordination-patterns',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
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
        docSlug: 'anthropic-research/building-c-compiler',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
        page: {
          docTitle: 'Anthropic Research — Building a C Compiler with a Team of Parallel Claudes',
          sourceUrl: 'https://www.anthropic.com/research/building-c-compiler',
          canonicalUrl: 'https://www.anthropic.com/research/building-c-compiler',
          sourcePortal: 'anthropic_research',
          productArea: 'claude-code',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
        page: {
          docTitle: 'Claude — The Path to an AI-Native SDLC',
          sourceUrl: 'https://claude.com/resources/articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start',
          canonicalUrl: 'https://claude.com/resources/articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start',
          sourcePortal: 'anthropic_articles',
          productArea: 'claude-code',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-articles/how-anthropic-secures-its-ai-native-software-development-lifecycle',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
        page: {
          docTitle: 'Anthropic — How Anthropic Secures Its AI-Native Software Development Lifecycle',
          sourceUrl: 'https://claude.com/resources/articles/how-anthropic-secures-its-ai-native-software-development-lifecycle',
          canonicalUrl: 'https://claude.com/resources/articles/how-anthropic-secures-its-ai-native-software-development-lifecycle',
          sourcePortal: 'anthropic_articles',
          productArea: 'claude-code',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-articles/code-review',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
        page: {
          docTitle: 'Anthropic — Bringing Code Review to Claude Code',
          sourceUrl: 'https://claude.com/resources/articles/code-review',
          canonicalUrl: 'https://claude.com/resources/articles/code-review',
          sourcePortal: 'anthropic_articles',
          productArea: 'claude-code',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'claude-dev/our-prs-doubled-every-45-days',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
        page: {
          docTitle: 'Claude.dev — Our PRs Doubled Every 45 Days',
          sourceUrl: 'https://claude.dev/blog/our-prs-doubled-every-45-days.md',
          canonicalUrl: 'https://claude.dev/blog/our-prs-doubled-every-45-days/',
          sourcePortal: 'anthropic_articles',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
    ],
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
      {
        id: 'ccdvp_t10_q01_same_files',
        query: 'Which way of running agents in parallel fits when their tasks touch the same files?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/agents'],
        expectedSectionKeys: ['claude-code/agents#choose-an-approach'],
        expectedTerm: 'worktrees',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q02_missing_env_file',
        query: 'Why is my .env file missing in a new worktree, and how do I copy it in?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/worktrees'],
        expectedSectionKeys: ['claude-code/worktrees#copy-gitignored-files-into-worktrees'],
        expectedTerm: '.worktreeinclude',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q03_worktree_base',
        query: 'Which branch does a new Claude Code worktree start from?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/worktrees'],
        expectedSectionKeys: ['claude-code/worktrees#choose-the-base-branch'],
        expectedTerm: 'baseRef',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q04_one_big_task',
        query: 'How do many parallel agents stop fixing the same bug and overwriting each other?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['anthropic-research/building-c-compiler'],
        expectedSectionKeys: ['anthropic-research/building-c-compiler#make-parallelism-easy'],
        expectedTerm: 'parallel',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q05_split_by_context',
        query: 'Should I divide work between agents by type of work or by the context each piece needs?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: [
          'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them',
        ],
        expectedSectionKeys: [
          'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them#context-centric-decomposition',
        ],
        expectedTerm: 'context',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q06_coordination_pattern',
        query: 'When do agent teams work better than an orchestrator with subagents?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['anthropic-articles/multi-agent-coordination-patterns'],
        expectedSectionKeys: [
          'anthropic-articles/multi-agent-coordination-patterns#orchestrator-subagent-vs-agent-teams',
        ],
        expectedTerm: 'orchestrator',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q07_team_size',
        query: 'How many teammates should an agent team in Claude Code have?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/agent-teams'],
        expectedSectionKeys: ['claude-code/agent-teams#choose-an-appropriate-team-size'],
        expectedTerm: 'teammates',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q08_project_threads',
        query: 'When is a Claude project the right way to coordinate ongoing coding work?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/claude-projects'],
        expectedSectionKeys: [
          'claude-code/claude-projects#when-to-use-a-project',
          'claude-code/claude-projects#when-something-else-fits-better',
          'claude-code/claude-projects#what-you-can-do-with-a-project',
        ],
        expectedTerm: 'project',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q09_which_subagent_acted',
        query: 'How can I see in telemetry which subagent made a request?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/monitoring-usage'],
        expectedTerm: 'agent_id',
        taskStatements: ['ccdvp-parallel-agent-orchestration-for-engineering-work'],
      },
      {
        id: 'ccdvp_t10_q10_review_bottleneck',
        query: 'Why does code review become the bottleneck when engineers write more code with Claude?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['anthropic-articles/code-review'],
        expectedSectionKeys: ['anthropic-articles/code-review#managing-the-review-bottleneck'],
        expectedTerm: 'review',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        id: 'ccdvp_t10_q11_shadow_mode',
        query: 'How do I let a new AI reviewer assess live changes without acting on them?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: [
          'anthropic-articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start',
        ],
        expectedSectionKeys: [
          'anthropic-articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start#run-the-change',
          'anthropic-articles/the-path-to-an-ai-native-sdlc-where-and-how-to-start#prepare-for-the-new-process',
        ],
        expectedTerm: 'shadow',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        id: 'ccdvp_t10_q12_observe_mode',
        query: 'How do I see what a Claude Approvals policy would decide before it is enforced?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/approvals-setup'],
        expectedSectionKeys: [
          'claude-code/approvals-setup#turn-on-approvals-in-observe-mode',
          'claude-code/approvals-setup#switch-from-observe-mode-to-enforcement',
        ],
        expectedTerm: 'observe',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        id: 'ccdvp_t10_q13_real_bugs_not_comments',
        query: 'What did Anthropic measure its code reviewer against instead of human review comments?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-dev/our-prs-doubled-every-45-days'],
        expectedSectionKeys: [
          'claude-dev/our-prs-doubled-every-45-days#identifying-safe-changes-by-looking-at-outcomes',
          'claude-dev/our-prs-doubled-every-45-days#getting-code-review-to-where-green-means-something',
        ],
        expectedTerm: 'incidents',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        id: 'ccdvp_t10_q14_person_not_author',
        query: 'How do I make sure that the person who approves a pull request is not its author?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/approvals-github-rules'],
        expectedSectionKeys: [
          'claude-code/approvals-github-rules#ask-for-a-person-who-isnt-an-author',
        ],
        expectedTerm: 'author',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        id: 'ccdvp_t10_q15_count_in_a_script',
        query: 'How does a CI script read the number of important findings from a code review?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/code-review-pull-requests'],
        expectedSectionKeys: [
          'claude-code/code-review-pull-requests#read-the-result-from-a-script',
          'claude-code/code-review-pull-requests#check-run-output',
        ],
        expectedTerm: 'normal',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        id: 'ccdvp_t10_q16_risk_tiers',
        query: 'How does Anthropic decide which changes need a human reviewer and which an AI may approve?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: [
          'anthropic-articles/how-anthropic-secures-its-ai-native-software-development-lifecycle',
        ],
        expectedSectionKeys: [
          'anthropic-articles/how-anthropic-secures-its-ai-native-software-development-lifecycle#test-ci',
          'anthropic-articles/how-anthropic-secures-its-ai-native-software-development-lifecycle#code',
        ],
        expectedTerm: 'risk',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
      {
        id: 'ccdvp_t10_q17_reviewer_scores',
        query: 'How do I measure how many real bugs a code review finds and how much noise it makes?',
        category: 'ccdvp_coding_fleets',
        expectedDocSlugs: ['claude-code/eval-builder'],
        expectedSectionKeys: [
          'claude-code/eval-builder#read-eval-scores',
          'claude-code/eval-builder#build-a-test-set',
          'claude-code/eval-builder#run-an-eval',
        ],
        expectedTerm: 'recall',
        taskStatements: ['ccdvp-verification-and-ai-code-review-operations'],
      },
    ],
  },
  // END Topic 10: ccdvp-coding-fleets

  // BEGIN Topic 11: ccdvp-unattended-and-company (#290)
  {
    topicId: 'ccdvp-unattended-and-company',
    docs: [
      // Work that nobody watches: ccdvp-leave-a-run-alone
      {
        docSlug: 'claude-code/scheduled-tasks',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
        page: {
          docTitle: 'Claude Code — Run Prompts on a Schedule',
          sourceUrl: 'https://code.claude.com/docs/en/scheduled-tasks.md',
          canonicalUrl: 'https://code.claude.com/docs/en/scheduled-tasks',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/routines',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
        page: {
          docTitle: 'Claude Code — Cloud Scheduled Tasks (Routines)',
          sourceUrl: 'https://code.claude.com/docs/en/routines.md',
          canonicalUrl: 'https://code.claude.com/docs/en/routines',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-code-routines-fire',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
        page: {
          docTitle: 'Claude API — Trigger a Claude Code Routine',
          sourceUrl: 'https://platform.claude.com/docs/en/api/claude-code/routines-fire.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/api/claude-code/routines-fire',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/goal',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
        page: {
          docTitle: 'Claude Code — Keep Claude Working Toward a Goal',
          sourceUrl: 'https://code.claude.com/docs/en/goal.md',
          canonicalUrl: 'https://code.claude.com/docs/en/goal',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/best-practices',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        docSlug: 'claude-code/hooks',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        docSlug: 'claude-code/permission-modes',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        docSlug: 'claude-code/headless',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        docSlug: 'platform/managed-agents-define-outcomes',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
        page: {
          docTitle: 'Claude Managed Agents — Define Outcomes',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/define-outcomes.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/define-outcomes',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/managed-agents-events-and-streaming',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
        page: {
          docTitle: 'Claude Managed Agents — Session Events and Streaming',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/events-and-streaming.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/events-and-streaming',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      // Rules for every developer: ccdvp-set-rules-for-the-company
      {
        docSlug: 'claude-code/admin-setup',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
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
        docSlug: 'claude-code/managed-settings',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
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
        docSlug: 'claude-code/server-managed-settings',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
        page: {
          docTitle: 'Claude Code — Configure Server-Managed Settings',
          sourceUrl: 'https://code.claude.com/docs/en/server-managed-settings.md',
          canonicalUrl: 'https://code.claude.com/docs/en/server-managed-settings',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/settings',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        docSlug: 'claude-code/managed-mcp',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
        page: {
          docTitle: 'Claude Code — Control MCP Server Access for Your Organization',
          sourceUrl: 'https://code.claude.com/docs/en/managed-mcp.md',
          canonicalUrl: 'https://code.claude.com/docs/en/managed-mcp',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/gateways',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
        page: {
          docTitle: 'Claude Code — Run Claude Code Through a Gateway',
          sourceUrl: 'https://code.claude.com/docs/en/gateways.md',
          canonicalUrl: 'https://code.claude.com/docs/en/gateways',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/claude-apps-gateway',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
        page: {
          docTitle: 'Claude Code — Claude Apps Gateway',
          sourceUrl: 'https://code.claude.com/docs/en/claude-apps-gateway.md',
          canonicalUrl: 'https://code.claude.com/docs/en/claude-apps-gateway',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/monitoring-usage',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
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
        docSlug: 'platform/agent-skills-enterprise',
        taskStatements: [
          'ccdvp-organization-wide-coding-agent-configuration',
          'ccdvp-architecture-selection-at-scale',
        ],
        page: {
          docTitle: 'Claude API — Agent Skills for Enterprise',
          sourceUrl:
            'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/enterprise.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/enterprise',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'claude-code/plugins-security',
        taskStatements: [
          'ccdvp-organization-wide-coding-agent-configuration',
          'ccdvp-architecture-selection-at-scale',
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
          'ccdvp-organization-wide-coding-agent-configuration',
          'ccdvp-architecture-selection-at-scale',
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
        docSlug:
          'anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop',
        taskStatements: [
          'ccdvp-organization-wide-coding-agent-configuration',
          'ccdvp-architecture-selection-at-scale',
        ],
        page: {
          docTitle: 'Anthropic — Building Agents: When to Fold Subagents into Your Main Agent Loop',
          sourceUrl:
            'https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop',
          canonicalUrl:
            'https://claude.com/resources/articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
    ],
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
      {
        id: 'ccdvp_q11_pick_a_scheduler',
        query: 'Which way to schedule Claude Code keeps working when my computer is off?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/scheduled-tasks'],
        expectedSectionKeys: ['claude-code/scheduled-tasks#compare-scheduling-options'],
        expectedTerm: 'machine',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_cloud_task_triggers',
        query: 'What can start a cloud scheduled task: a schedule, an API call or a GitHub event?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/routines'],
        expectedSectionKeys: [
          'claude-code/routines#configure-triggers',
          'claude-code/routines#add-an-api-trigger',
          'claude-code/routines#add-a-github-trigger',
        ],
        expectedTerm: 'trigger',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_repeated_webhook',
        query:
          'What happens when a webhook calls the routine endpoint a second time for the same event?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['platform/claude-code-routines-fire'],
        expectedSectionKeys: ['platform/claude-code-routines-fire#authentication'],
        expectedTerm: 'no idempotency key',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_provable_goal',
        query: 'How do I write a goal condition that Claude can prove, and bound how long it runs?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/goal'],
        expectedSectionKeys: ['claude-code/goal#write-an-effective-condition'],
        expectedTerm: 'One measurable end state',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_before_running_alone',
        query: 'What should I settle before I let Claude Code run without me?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/best-practices'],
        expectedSectionKeys: ['claude-code/best-practices#let-claude-run-without-you'],
        expectedTerm: '--max-turns',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_turn_ends_on_api_error',
        query: 'Which hook fires when a turn ends because of an API error?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/hooks'],
        expectedSectionKeys: [
          'claude-code/hooks#hook-lifecycle',
          'claude-code/hooks#stopfailure-input',
        ],
        expectedTerm: 'StopFailure',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_deny_what_would_ask',
        query: 'Which permission mode denies every tool call that would ask for approval?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/permission-modes'],
        expectedSectionKeys: [
          'claude-code/permission-modes#available-modes',
          'claude-code/permission-modes#common-setups',
        ],
        expectedTerm: 'dontAsk',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_trust_the_result_field',
        query: 'Which field of the JSON output says that the run ended in an error?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/headless'],
        expectedSectionKeys: ['claude-code/headless#get-structured-output'],
        expectedTerm: 'is_error',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_outcome_not_reached',
        query: 'What does an outcome evaluation return when the agent runs out of iterations?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['platform/managed-agents-define-outcomes'],
        expectedSectionKeys: ['platform/managed-agents-define-outcomes#outcome-evaluation-end'],
        expectedTerm: 'max_iterations_reached',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_why_session_is_idle',
        query: 'How can I tell that an idle session is waiting for an answer from me?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['platform/managed-agents-events-and-streaming'],
        expectedSectionKeys: [
          'platform/managed-agents-events-and-streaming#respond-when-the-session-goes-idle',
        ],
        expectedTerm: 'requires_action',
        taskStatements: ['ccdvp-unattended-and-event-driven-agent-operations'],
      },
      {
        id: 'ccdvp_q11_how_rules_reach_devices',
        query: 'How do company settings reach each developer machine?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/admin-setup'],
        expectedSectionKeys: ['claude-code/admin-setup#decide-how-settings-reach-devices'],
        expectedTerm: 'server-managed settings',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        id: 'ccdvp_q11_limits_of_managed_settings',
        query: 'What can a developer still change when the company deploys managed settings?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/managed-settings'],
        expectedSectionKeys: ['claude-code/managed-settings#what-a-developer-can-change'],
        expectedTerm: 'Local admin rights',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        id: 'ccdvp_q11_start_without_company_settings',
        query: 'How do I stop Claude Code from starting when it cannot fetch the company settings?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/server-managed-settings'],
        expectedSectionKeys: ['claude-code/server-managed-settings#enforce-fail-closed-startup'],
        expectedTerm: 'forceRemoteSettingsRefresh',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        id: 'ccdvp_q11_see_which_policy_applies',
        query: 'How does a developer see which managed source applies on this machine?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/settings'],
        expectedSectionKeys: ['claude-code/settings#check-what-your-organization-enforces'],
        expectedTerm: '/status',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        id: 'ccdvp_q11_server_name_is_a_label',
        query: 'Why is a server name in the MCP allowlist not a security control?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/managed-mcp'],
        expectedSectionKeys: ['claude-code/managed-mcp#how-servername-entries-match'],
        expectedTerm: 'not a security control',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        id: 'ccdvp_q11_who_holds_the_credential',
        query: 'Who holds the provider credential when Claude Code runs through a gateway?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/gateways'],
        expectedSectionKeys: [
          'claude-code/gateways#how-a-gateway-works',
          'claude-code/gateways#run-claude-code-through-a-gateway',
        ],
        expectedTerm: 'credential',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        id: 'ccdvp_q11_pipeline_behind_gateway',
        query: 'Can a CI job sign in to the Claude apps gateway?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/claude-apps-gateway'],
        expectedSectionKeys: ['claude-code/claude-apps-gateway#ci-pipelines-and-remote-machines'],
        expectedTerm: 'browser device flow',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        id: 'ccdvp_q11_prompts_in_telemetry',
        query: 'Does Claude Code telemetry contain the text of user prompts by default?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/monitoring-usage'],
        expectedSectionKeys: [
          'claude-code/monitoring-usage#common-configuration-variables',
          'claude-code/monitoring-usage#security-and-privacy',
        ],
        expectedTerm: 'OTEL_LOG_USER_PROMPTS',
        taskStatements: ['ccdvp-organization-wide-coding-agent-configuration'],
      },
      {
        id: 'ccdvp_q11_skill_review_before_sharing',
        query: 'What must a Skill pass before the whole company may use it?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['platform/agent-skills-enterprise'],
        expectedSectionKeys: [
          'platform/agent-skills-enterprise#skill-lifecycle-management',
          'platform/agent-skills-enterprise#review-checklist',
        ],
        expectedTerm: 'separation of duties',
        taskStatements: [
          'ccdvp-organization-wide-coding-agent-configuration',
          'ccdvp-architecture-selection-at-scale',
        ],
      },
      {
        id: 'ccdvp_q11_plugin_runs_as_you',
        query: 'What can a plugin do on my machine after I install it?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/plugins-security'],
        expectedSectionKeys: [
          'claude-code/plugins-security#plugin-security-and-trust',
          'claude-code/plugins-security#review-a-plugin-before-you-install',
        ],
        expectedTerm: 'arbitrary code',
        taskStatements: [
          'ccdvp-organization-wide-coding-agent-configuration',
          'ccdvp-architecture-selection-at-scale',
        ],
      },
      {
        id: 'ccdvp_q11_allowed_marketplaces',
        query: 'Which managed key limits the marketplaces that plugins may come from?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: ['claude-code/plugins-org'],
        expectedSectionKeys: [
          'claude-code/plugins-org#restrict-what-users-can-install',
          'claude-code/plugins-org#control-matrix',
        ],
        expectedTerm: 'strictKnownMarketplaces',
        taskStatements: [
          'ccdvp-organization-wide-coding-agent-configuration',
          'ccdvp-architecture-selection-at-scale',
        ],
      },
      {
        id: 'ccdvp_q11_one_owner_per_skill',
        query: 'Who should own the evals when several teams add Skills to one agent?',
        category: 'ccdvp_unattended_and_company',
        expectedDocSlugs: [
          'anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop',
        ],
        expectedSectionKeys: [
          'anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop#task-completion-evals',
        ],
        expectedTerm: 'central team',
        taskStatements: [
          'ccdvp-organization-wide-coding-agent-configuration',
          'ccdvp-architecture-selection-at-scale',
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
