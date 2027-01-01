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
    docs: [
      // ccdvf-effort-and-limits and ccdvf-choose-a-model (Shared Lessons)
      {
        docSlug: 'platform/thinking',
        taskStatements: [
          'ccarp-prompting-technique-selection',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      {
        docSlug: 'platform/thinking-adaptive',
        taskStatements: [
          'ccarp-prompting-technique-selection',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      {
        docSlug: 'platform/thinking-configuration',
        taskStatements: [
          'ccarp-prompting-technique-selection',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      {
        docSlug: 'platform/thinking-context-and-caching',
        taskStatements: [
          'ccarp-cache-breakpoints-and-reusable-packaging',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      {
        docSlug: 'platform/thinking-troubleshooting',
        taskStatements: [
          'ccarp-prompting-technique-selection',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      {
        docSlug: 'platform/thinking-comparing-effort-levels',
        taskStatements: ['ccarp-model-tier-selection', 'ccarp-reasoning-effort-and-context-lifecycle'],
      },
      {
        docSlug: 'platform/effort',
        taskStatements: ['ccarp-model-tier-selection', 'ccarp-reasoning-effort-and-context-lifecycle'],
      },
      {
        docSlug: 'platform/handling-stop-reasons',
        taskStatements: [
          'ccarp-prompting-technique-selection',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      {
        docSlug: 'platform/glossary',
        taskStatements: [
          'ccarp-model-tier-selection',
          'ccarp-prompting-technique-selection',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      { docSlug: 'platform/models-overview', taskStatements: ['ccarp-model-tier-selection'] },
      { docSlug: 'platform/choosing-a-model', taskStatements: ['ccarp-model-tier-selection'] },
      { docSlug: 'platform/reduce-latency', taskStatements: ['ccarp-model-tier-selection'] },
      { docSlug: 'platform/develop-tests', taskStatements: ['ccarp-model-tier-selection'] },
      { docSlug: 'platform/api-and-data-retention', taskStatements: ['ccarp-model-tier-selection'] },
      { docSlug: 'platform/batch-processing', taskStatements: ['ccarp-model-tier-selection'] },
      {
        docSlug: 'platform/pricing',
        taskStatements: [
          'ccarp-model-tier-selection',
          'ccarp-prompting-technique-selection',
          'ccarp-context-composition-and-token-economics',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: [
          'ccarp-model-tier-selection',
          'ccarp-context-composition-and-token-economics',
          'ccarp-cache-breakpoints-and-reusable-packaging',
          'ccarp-reasoning-effort-and-context-lifecycle',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      // ccarp-fix-what-fails
      {
        docSlug: 'platform/claude-prompting-best-practices',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision', 'ccarp-prompting-technique-selection'],
      },
      {
        docSlug: 'anthropic-articles/effective-context-engineering',
        taskStatements: [
          'ccarp-system-prompt-diagnosis-and-revision',
          'ccarp-prompting-technique-selection',
          'ccarp-context-composition-and-token-economics',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      { docSlug: 'claude-code/memory', taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'] },
      {
        docSlug: 'platform/prompting-claude-sonnet-5-6',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'],
      },
      {
        docSlug: 'platform/prompting-claude-opus-4-8',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'],
        page: {
          docTitle: 'Claude API — Prompting Claude Opus 4.8',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-4-8.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-4-8',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/prompting-claude-opus-5',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'],
        page: {
          docTitle: 'Claude API — Prompting Claude Opus 5',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/prompting-claude-fable-5-2',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'],
        page: {
          docTitle: 'Claude API — Prompting Claude Fable 5.2',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-articles/best-practices-for-prompt-engineering',
        taskStatements: ['ccarp-prompting-technique-selection'],
        page: {
          docTitle: 'Anthropic — Best Practices for Prompt Engineering',
          sourceUrl: 'https://claude.com/resources/articles/best-practices-for-prompt-engineering',
          canonicalUrl: 'https://claude.com/resources/articles/best-practices-for-prompt-engineering',
          sourcePortal: 'anthropic_articles',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      { docSlug: 'platform/increase-consistency', taskStatements: ['ccarp-prompting-technique-selection'] },
      { docSlug: 'platform/structured-outputs', taskStatements: ['ccarp-prompting-technique-selection'] },
      {
        docSlug: 'platform/structured-outputs-troubleshooting',
        taskStatements: ['ccarp-prompting-technique-selection'],
      },
      {
        docSlug: 'platform/define-tools',
        taskStatements: [
          'ccarp-prompting-technique-selection',
          'ccarp-context-composition-and-token-economics',
        ],
      },
      {
        docSlug: 'platform/thinking-pricing',
        taskStatements: ['ccarp-prompting-technique-selection'],
        page: {
          docTitle: 'Claude API — Thinking Pricing',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/pricing.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/pricing',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/thinking-faq',
        taskStatements: ['ccarp-prompting-technique-selection'],
        page: {
          docTitle: 'Claude API — Thinking FAQ',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/faq.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/faq',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      // ccdvf-place-cache-marks (Shared Lesson) and ccarp-cut-what-costs-most
      {
        docSlug: 'platform/prompt-caching-overview',
        taskStatements: [
          'ccarp-context-composition-and-token-economics',
          'ccarp-cache-breakpoints-and-reusable-packaging',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/tool-use-with-prompt-caching',
        taskStatements: [
          'ccarp-context-composition-and-token-economics',
          'ccarp-cache-breakpoints-and-reusable-packaging',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/context-windows',
        taskStatements: [
          'ccarp-context-composition-and-token-economics',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      {
        docSlug: 'platform/manage-tool-context',
        taskStatements: ['ccarp-context-composition-and-token-economics'],
      },
      {
        docSlug: 'platform/token-counting',
        taskStatements: ['ccarp-context-composition-and-token-economics'],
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
        docSlug: 'platform/usage-cost-analytics-api',
        taskStatements: [
          'ccarp-context-composition-and-token-economics',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/agent-skills-overview',
        taskStatements: ['ccarp-cache-breakpoints-and-reusable-packaging'],
      },
      {
        docSlug: 'platform/agent-skills-best-practices',
        taskStatements: ['ccarp-cache-breakpoints-and-reusable-packaging'],
        page: {
          docTitle: 'Claude API — Agent Skills Best Practices',
          sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/skills-guide',
        taskStatements: ['ccarp-cache-breakpoints-and-reusable-packaging'],
        page: {
          docTitle: 'Claude API — Use Agent Skills with the API',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/skills-guide.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/skills-guide',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      // ccarp-keep-a-long-run-sharp
      {
        docSlug: 'platform/effort-per-message',
        taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'],
        page: {
          docTitle: 'Claude API — Per-Message Effort',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/effort-per-message.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/effort-per-message',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/context-editing',
        taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'],
      },
      { docSlug: 'platform/memory-tool', taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'] },
      { docSlug: 'platform/compaction', taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'] },
      {
        docSlug: 'platform/compaction-on-demand',
        taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'],
      },
      {
        docSlug: 'platform/compaction-background',
        taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'],
        page: {
          docTitle: 'Claude API — Compaction in the Background',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction-background.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction-background',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
    ],
    goldenQueries: [
      {
        id: 'ccarp_q04_stable_prefix_cache',
        query: 'When can a stable request prefix be read from cache?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/prompt-caching-overview'],
        expectedSectionKeys: [
          'platform/prompt-caching-overview#how-prompt-caching-works',
          'platform/prompt-caching-overview#how-automatic-prefix-checking-works',
        ],
        expectedTerm: 'cache',
        taskStatements: ['ccarp-cache-breakpoints-and-reusable-packaging'],
      },
      {
        id: 'ccarp_t4_q01_right_altitude',
        query: 'What is the right altitude for a system prompt, between brittle logic and vague guidance?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['anthropic-articles/effective-context-engineering'],
        expectedSectionKeys: ['anthropic-articles/effective-context-engineering#the-anatomy-of-effective-context'],
        expectedTerm: 'altitude',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'],
      },
      {
        id: 'ccarp_t4_q02_literal_instructions',
        query: 'Does Claude Opus 4.8 generalize an instruction from one item to another, or follow it literally?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/prompting-claude-opus-4-8'],
        expectedSectionKeys: ['platform/prompting-claude-opus-4-8#more-literal-instruction-following'],
        expectedTerm: 'literal',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'],
      },
      {
        id: 'ccarp_t4_q03_narrow_task_scope',
        query: 'How do I constrain the scope of a narrow task so that Claude Opus 5 adds no steps that weren’t requested?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/prompting-claude-opus-5'],
        expectedSectionKeys: ['platform/prompting-claude-opus-5#task-scope-and-over-verification'],
        expectedTerm: 'scope',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'],
      },
      {
        id: 'ccarp_t4_q04_progress_updates',
        query: 'Which system prompt sentence makes Claude Fable 5.2 give a one-line update every few tool calls?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/prompting-claude-fable-5-2'],
        expectedSectionKeys: ['platform/prompting-claude-fable-5-2#update-system-prompt-instructions'],
        expectedTerm: 'one-line update',
        taskStatements: ['ccarp-system-prompt-diagnosis-and-revision'],
      },
      {
        id: 'ccarp_t4_q05_few_shot_examples',
        query: 'How many few-shot examples steer tone, format and structure best?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/claude-prompting-best-practices'],
        expectedSectionKeys: ['platform/claude-prompting-best-practices#use-examples-effectively'],
        expectedTerm: 'few-shot',
        taskStatements: ['ccarp-prompting-technique-selection'],
      },
      {
        id: 'ccarp_t4_q06_which_technique',
        query: 'Which prompt engineering technique fits a given need, such as examples, chain of thought or prompt chaining?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['anthropic-articles/best-practices-for-prompt-engineering'],
        expectedSectionKeys: ['anthropic-articles/best-practices-for-prompt-engineering#choosing-the-right-techniques'],
        expectedTerm: 'chain of thought',
        taskStatements: ['ccarp-prompting-technique-selection'],
      },
      {
        id: 'ccarp_t4_q07_reasoning_without_thinking',
        query: 'When thinking is off, how do I ask Claude to reason first and put its final answer in tags?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/claude-prompting-best-practices'],
        expectedSectionKeys: ['platform/claude-prompting-best-practices#prompt-for-better-reasoning'],
        expectedTerm: 'chain-of-thought',
        taskStatements: ['ccarp-prompting-technique-selection'],
      },
      {
        id: 'ccarp_t4_q08_thinking_tokens_billed',
        query: 'How are thinking tokens counted in output_tokens and billed?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/thinking-pricing'],
        expectedSectionKeys: ['platform/thinking-pricing#how-usage-is-counted'],
        expectedTerm: 'thinking_tokens',
        taskStatements: ['ccarp-prompting-technique-selection'],
      },
      {
        id: 'ccarp_t4_q09_hidden_thinking_cost',
        query: 'Does hiding thinking make a response cheaper or faster?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/thinking-faq'],
        expectedSectionKeys: ['platform/thinking-faq#does-hiding-thinking-make-a-response-cheaper-or-faster'],
        expectedTerm: 'cheaper',
        taskStatements: ['ccarp-prompting-technique-selection'],
      },
      {
        id: 'ccarp_t4_q10_forced_tool_400',
        query: 'Which models return a 400 error when tool_choice forces a tool?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/define-tools'],
        expectedSectionKeys: ['platform/define-tools#forcing-tool-use'],
        expectedTerm: '400',
        taskStatements: ['ccarp-prompting-technique-selection'],
      },
      {
        id: 'ccarp_t4_q11_count_tokens_first',
        query: 'How do I count the tokens of a message before I send it, and is the count an estimate?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/token-counting'],
        expectedSectionKeys: ['platform/token-counting#how-to-count-message-tokens'],
        expectedTerm: 'estimate',
        taskStatements: ['ccarp-context-composition-and-token-economics'],
      },
      {
        id: 'ccarp_t4_q12_four_context_approaches',
        query: 'Which approach reduces tool definitions, tool results or token cost in a long conversation?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/manage-tool-context'],
        expectedSectionKeys: ['platform/manage-tool-context#the-four-approaches'],
        expectedTerm: 'tool search',
        taskStatements: ['ccarp-context-composition-and-token-economics'],
      },
      {
        id: 'ccarp_t4_q13_one_hour_lifetime',
        query: 'When should I use the 1-hour cache instead of the 5-minute cache?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/prompt-caching-overview'],
        expectedSectionKeys: ['platform/prompt-caching-overview#when-to-use-the-1-hour-cache'],
        expectedTerm: '5 minutes',
        taskStatements: ['ccarp-cache-breakpoints-and-reusable-packaging', 'ccarp-cost-and-latency-optimization'],
      },
      {
        id: 'ccarp_t4_q14_skills_list_cache',
        query: 'Why does changing the Skills list in a container break the prompt cache?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/skills-guide'],
        expectedSectionKeys: ['platform/skills-guide#prompt-caching-considerations'],
        expectedTerm: 'Skills list',
        taskStatements: ['ccarp-cache-breakpoints-and-reusable-packaging'],
      },
      {
        id: 'ccarp_t4_q15_concise_skill',
        query: 'Why should a SKILL.md be concise, and what does each token compete with?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/agent-skills-best-practices'],
        expectedSectionKeys: ['platform/agent-skills-best-practices#concise-is-key'],
        expectedTerm: 'token',
        taskStatements: ['ccarp-cache-breakpoints-and-reusable-packaging'],
      },
      {
        id: 'ccarp_t4_q16_cost_per_completed_task',
        query: 'Why compare models on cost per completed task and not per token?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
        expectedSectionKeys: ['platform/optimizing-for-cost-and-intelligence#compare-models-on-cost-per-task'],
        expectedTerm: 'cost per completed task',
        taskStatements: ['ccarp-model-tier-selection', 'ccarp-cost-and-latency-optimization'],
      },
      {
        id: 'ccarp_t4_q17_effort_per_message',
        query: 'How do I change the effort level partway through a conversation and keep the prompt cache?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/effort-per-message'],
        expectedSectionKeys: [
          'platform/effort-per-message#change-the-effort-level',
          'platform/effort-per-message#per-message-or-top-level-effort',
        ],
        expectedTerm: 'effort',
        taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'],
      },
      {
        id: 'ccarp_t4_q18_clearing_breaks_cache',
        query: 'What does clearing tool results do to the cached prompt prefix, and what is clear_at_least for?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/context-editing'],
        expectedSectionKeys: ['platform/context-editing#context-editing-and-prompt-caching'],
        expectedTerm: 'clear_at_least',
        taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'],
      },
      {
        id: 'ccarp_t4_q19_background_swap',
        query: 'How do I swap in a compaction block when the conversation kept going while the summary was written?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/compaction-background'],
        expectedSectionKeys: ['platform/compaction-background#how-the-swap-works-while-work-continues'],
        expectedTerm: 'swap',
        taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'],
      },
      {
        id: 'ccarp_t4_q20_memory_directory',
        query: 'Where does the memory tool keep files, and who runs its file operations?',
        category: 'ccarp_model_and_request',
        expectedDocSlugs: ['platform/memory-tool'],
        expectedSectionKeys: ['platform/memory-tool#how-it-works'],
        expectedTerm: '/memories',
        taskStatements: ['ccarp-reasoning-effort-and-context-lifecycle'],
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
