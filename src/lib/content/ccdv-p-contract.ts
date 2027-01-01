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
