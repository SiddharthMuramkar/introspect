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
    // `external/owasp-llm-top-10` is new, so give it a `page`: an `html_article` of `owasp` with the license,
    // credit and license URL from `APPROVED_EXTERNAL_SOURCES`.
    docs: [],
    goldenQueries: [
      {
        id: 'ccdvp_q09_tool_input_untrusted',
        query: 'How does an app keep tool input on the untrusted side of a boundary?',
        category: 'ccdvp_security',
        expectedDocSlugs: ['platform/mitigate-jailbreaks', 'external/owasp-llm-top-10'],
        expectedSectionKeys: ['platform/mitigate-jailbreaks#indirect-prompt-injection'],
        expectedTerm: 'injection',
        taskStatements: ['ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems'],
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
