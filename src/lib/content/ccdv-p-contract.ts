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
