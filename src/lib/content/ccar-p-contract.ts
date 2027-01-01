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
    docs: [
      // Who does each part
      { docSlug: 'platform/claude-prompting-best-practices', taskStatements: ['ccarp-delegation-between-claude-and-humans'] },
      { docSlug: 'platform/managed-agents-secure-deployment', taskStatements: ['ccarp-delegation-between-claude-and-humans'] },
      {
        docSlug: 'anthropic-legal/aup',
        taskStatements: ['ccarp-delegation-between-claude-and-humans'],
        page: {
          docTitle: 'Anthropic — Usage Policy',
          sourceUrl: 'https://www.anthropic.com/legal/aup',
          canonicalUrl: 'https://www.anthropic.com/legal/aup',
          sourcePortal: 'anthropic_articles',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/trustworthy-agents',
        taskStatements: ['ccarp-delegation-between-claude-and-humans'],
        page: {
          docTitle: 'Anthropic Research — Trustworthy Agents in Practice',
          sourceUrl: 'https://www.anthropic.com/research/trustworthy-agents',
          canonicalUrl: 'https://www.anthropic.com/research/trustworthy-agents',
          sourcePortal: 'anthropic_research',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/measuring-agent-autonomy',
        taskStatements: ['ccarp-delegation-between-claude-and-humans'],
        page: {
          docTitle: 'Anthropic Research — Measuring AI Agent Autonomy in Practice',
          sourceUrl: 'https://www.anthropic.com/research/measuring-agent-autonomy',
          canonicalUrl: 'https://www.anthropic.com/research/measuring-agent-autonomy',
          sourcePortal: 'anthropic_research',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      // Which pattern, and who holds the line
      {
        docSlug: 'anthropic-research/building-effective-agents',
        taskStatements: [
          'ccarp-delegation-between-claude-and-humans',
          'ccarp-architectural-pattern-selection',
          'ccarp-orchestrator-and-subagent-decomposition',
        ],
      },
      {
        docSlug: 'claude-code/workflows',
        taskStatements: [
          'ccarp-architectural-pattern-selection',
          'ccarp-orchestrator-and-subagent-decomposition',
        ],
      },
      { docSlug: 'claude-code/features-overview', taskStatements: ['ccarp-architectural-pattern-selection'] },
      { docSlug: 'claude-code/skills', taskStatements: ['ccarp-architectural-pattern-selection'] },
      { docSlug: 'agent-sdk/permissions', taskStatements: ['ccarp-architectural-pattern-selection'] },
      { docSlug: 'agent-sdk/hooks', taskStatements: ['ccarp-architectural-pattern-selection'] },
      { docSlug: 'platform/managed-agents-secure-deployment-monitoring', taskStatements: ['ccarp-architectural-pattern-selection'] },
      {
        docSlug: 'anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop',
        taskStatements: ['ccarp-architectural-pattern-selection'],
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
        docSlug: 'anthropic-articles/skills-explained',
        taskStatements: ['ccarp-architectural-pattern-selection'],
        page: {
          docTitle: 'Anthropic — Skills Explained',
          sourceUrl: 'https://claude.com/resources/articles/skills-explained',
          canonicalUrl: 'https://claude.com/resources/articles/skills-explained',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/agent-skills-enterprise',
        taskStatements: ['ccarp-architectural-pattern-selection'],
        page: {
          docTitle: 'Claude API — Agent Skills for Enterprise',
          sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/enterprise.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/enterprise',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/agent-skills-best-practices',
        taskStatements: ['ccarp-architectural-pattern-selection'],
        page: {
          docTitle: 'Claude API — Agent Skills Best Practices',
          sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      { docSlug: 'platform/agent-skills-overview', taskStatements: ['ccarp-architectural-pattern-selection'] },
      // A team of agents
      { docSlug: 'anthropic-research/multi-agent-research-system', taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'] },
      { docSlug: 'agent-sdk/subagents', taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'] },
      {
        docSlug: 'agent-sdk/observability',
        taskStatements: [
          'ccarp-architectural-pattern-selection',
          'ccarp-orchestrator-and-subagent-decomposition',
        ],
      },
      { docSlug: 'claude-code/sub-agents', taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'] },
      { docSlug: 'anthropic-articles/effective-context-engineering', taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'] },
      { docSlug: 'platform/managed-agents-multiagent-orchestration', taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'] },
      {
        docSlug: 'anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them',
        taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'],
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
        taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'],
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
        docSlug: 'claude-code/agent-teams',
        taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'],
        page: {
          docTitle: 'Claude Code — Agent Teams',
          sourceUrl: 'https://code.claude.com/docs/en/agent-teams.md',
          canonicalUrl: 'https://code.claude.com/docs/en/agent-teams',
          sourcePortal: 'code_docs',
          productArea: 'claude-code',
          kind: 'markdown',
        },
      },
    ],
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
      {
        id: 'ccarp_t1_q01_reversible_or_ask_first',
        query: 'When should Claude consider the reversibility of an action and ask the user first?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['platform/claude-prompting-best-practices'],
        expectedTerm: 'reversibility',
        taskStatements: ['ccarp-delegation-between-claude-and-humans'],
      },
      {
        id: 'ccarp_t1_q02_qualified_person_reviews',
        query: 'Who must review a high-risk AI recommendation before it is used for a decision about a person?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['anthropic-legal/aup'],
        expectedTerm: 'qualified person',
        taskStatements: ['ccarp-delegation-between-claude-and-humans'],
      },
      {
        id: 'ccarp_t1_q03_approval_prompts_tuned_out',
        query: 'Why do people tune out repeated approval prompts, and what does Plan Mode show instead?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['anthropic-research/trustworthy-agents'],
        expectedTerm: 'Plan Mode',
        taskStatements: ['ccarp-delegation-between-claude-and-humans'],
      },
      {
        id: 'ccarp_t1_q04_irreversible_actions_share',
        query: 'What share of agent actions appears to be irreversible, such as an email to a customer?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['anthropic-research/measuring-agent-autonomy'],
        expectedTerm: 'irreversible',
        taskStatements: ['ccarp-delegation-between-claude-and-humans'],
      },
      {
        id: 'ccarp_t1_q05_fold_subagents_into_one_loop',
        query: 'When does a single agent with skills do better than one subagent for each team?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['anthropic-articles/building-agents-when-to-fold-subagents-into-your-main-agent-loop'],
        expectedTerm: 'skills',
        taskStatements: ['ccarp-architectural-pattern-selection'],
      },
      {
        id: 'ccarp_t1_q06_skill_or_subagent',
        query: 'How does a Skill compare with a prompt, a Project, MCP and a subagent?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['anthropic-articles/skills-explained'],
        expectedTerm: 'Skills',
        taskStatements: ['ccarp-architectural-pattern-selection'],
      },
      {
        id: 'ccarp_t1_q07_pin_skill_version',
        query: 'What changes in production when a request leaves out the Skill version?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['platform/agent-skills-enterprise'],
        expectedTerm: 'version',
        taskStatements: ['ccarp-architectural-pattern-selection'],
      },
      {
        id: 'ccarp_t1_q08_freedom_inside_a_skill',
        query: 'How much freedom should a Skill leave to Claude when a task is fragile?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['platform/agent-skills-best-practices'],
        expectedTerm: 'freedom',
        taskStatements: ['ccarp-architectural-pattern-selection'],
      },
      {
        id: 'ccarp_t1_q09_split_by_context',
        query: 'Should I split multi-agent work by context or by type of work?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['anthropic-articles/building-multi-agent-systems-when-and-how-to-use-them'],
        expectedTerm: 'context',
        taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'],
      },
      {
        id: 'ccarp_t1_q10_orchestrator_subagent_fit',
        query: 'When does the orchestrator-subagent coordination pattern fit?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['anthropic-articles/multi-agent-coordination-patterns'],
        expectedTerm: 'orchestrator',
        taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'],
      },
      {
        id: 'ccarp_t1_q11_teammates_same_file',
        query: 'What happens when two teammates in an agent team edit the same file?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['claude-code/agent-teams'],
        expectedTerm: 'same file',
        taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'],
      },
      {
        id: 'ccarp_t1_q12_limit_subagent_spend',
        query: 'How do I cap subagent depth, concurrency and spend in the Agent SDK?',
        category: 'ccarp_who_does_what',
        expectedDocSlugs: ['agent-sdk/subagents'],
        expectedTerm: 'CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH',
        taskStatements: ['ccarp-orchestrator-and-subagent-decomposition'],
      },
    ],
  },
  // END Topic 1: ccarp-who-does-what

  // BEGIN Topic 2: ccarp-stop-misuse (#258)
  {
    topicId: 'ccarp-stop-misuse',
    docs: [
      {
        docSlug: 'platform/mitigate-jailbreaks',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment',
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
          'ccarp-human-in-the-loop-checkpoints',
        ],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment-risks',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'platform/web-fetch-tool',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'platform/prompting-claude-sonnet-5-6',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'platform/handle-tool-calls',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'platform/refusals-and-fallback',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'platform/mid-conversation-system-messages',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'platform/mcp-connector',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'agent-sdk/secure-deployment',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-prompt-injection-surface-and-controls'],
      },
      {
        docSlug: 'claude-code/hooks',
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-human-in-the-loop-checkpoints',
        ],
      },
      { docSlug: 'claude-code/sandboxing', taskStatements: ['ccarp-guardrail-placement'] },
      { docSlug: 'claude-code/sandbox-environments', taskStatements: ['ccarp-guardrail-placement'] },
      { docSlug: 'claude-code/permissions', taskStatements: ['ccarp-guardrail-placement'] },
      { docSlug: 'platform/bash-tool', taskStatements: ['ccarp-guardrail-placement'] },
      {
        docSlug: 'platform/reduce-prompt-leak',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      { docSlug: 'platform/errors', taskStatements: ['ccarp-prompt-injection-surface-and-controls'] },
      {
        docSlug: 'agent-sdk/permissions',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-human-in-the-loop-checkpoints'],
      },
      {
        docSlug: 'agent-sdk/hooks',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-human-in-the-loop-checkpoints'],
      },
      { docSlug: 'agent-sdk/user-input', taskStatements: ['ccarp-human-in-the-loop-checkpoints'] },
      {
        docSlug: 'claude-code/permission-modes',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        docSlug: 'platform/claude-prompting-best-practices',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        docSlug: 'anthropic-research/building-effective-agents',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-human-in-the-loop-checkpoints'],
      },
      {
        docSlug: 'anthropic-research/how-we-contain-claude',
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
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
        docSlug: 'anthropic-research/trustworthy-agents',
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
        ],
        page: {
          docTitle: 'Anthropic Research — Trustworthy Agents in Practice',
          sourceUrl: 'https://www.anthropic.com/research/trustworthy-agents',
          canonicalUrl: 'https://www.anthropic.com/research/trustworthy-agents',
          sourcePortal: 'anthropic_research',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/claude-code-auto-mode',
        taskStatements: ['ccarp-guardrail-placement'],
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
        docSlug: 'anthropic-research/constitutional-classifiers',
        taskStatements: ['ccarp-guardrail-placement'],
        page: {
          docTitle: 'Anthropic Research — Constitutional Classifiers',
          sourceUrl: 'https://www.anthropic.com/research/constitutional-classifiers',
          canonicalUrl: 'https://www.anthropic.com/research/constitutional-classifiers',
          sourcePortal: 'anthropic_research',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'help-center/api-safeguards-tools',
        taskStatements: ['ccarp-guardrail-placement'],
        page: {
          docTitle: 'Claude Help Center — API Safeguards Tools',
          sourceUrl: 'https://support.claude.com/en/articles/9199617-api-safeguards-tools',
          canonicalUrl: 'https://support.claude.com/en/articles/9199617-api-safeguards-tools',
          sourcePortal: 'anthropic_articles',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/managed-agents-async-tools-safety',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
        page: {
          docTitle: 'Claude Managed Agents — Async Tools Safety',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/async-tools-safety.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/async-tools-safety',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-research/measuring-agent-autonomy',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
        page: {
          docTitle: 'Anthropic Research — Measuring AI Agent Autonomy in Practice',
          sourceUrl: 'https://www.anthropic.com/research/measuring-agent-autonomy',
          canonicalUrl: 'https://www.anthropic.com/research/measuring-agent-autonomy',
          sourcePortal: 'anthropic_research',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-news/our-framework-for-developing-safe-and-trustworthy-agents',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
        page: {
          docTitle: 'Anthropic News — Our Framework for Developing Safe and Trustworthy Agents',
          sourceUrl:
            'https://www.anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents',
          canonicalUrl:
            'https://www.anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents',
          sourcePortal: 'anthropic_articles',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-articles/ciso-guide-to-agentic-ai',
        taskStatements: ['ccarp-assess-and-rank-risks'],
        page: {
          docTitle: "Anthropic — A CISO's Guide to Agentic AI",
          sourceUrl: 'https://claude.com/resources/articles/ciso-guide-to-agentic-ai',
          canonicalUrl: 'https://claude.com/resources/articles/ciso-guide-to-agentic-ai',
          sourcePortal: 'anthropic_articles',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
    ],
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
      {
        id: 'ccarp_q02_screen_before_claude',
        query: 'How do I screen a message with a small model before the main model reads it?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/mitigate-jailbreaks'],
        expectedSectionKeys: [
          'platform/mitigate-jailbreaks#jailbreaks-and-direct-prompt-injection',
        ],
        expectedTerm: 'pre-screen',
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_order_in_tool_result',
        query: 'How do I stop a hidden order inside a tool result from being followed?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/mitigate-jailbreaks'],
        expectedSectionKeys: ['platform/mitigate-jailbreaks#indirect-prompt-injection'],
        expectedTerm: 'tool_result',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        id: 'ccarp_q02_model_is_no_control',
        query: 'Is model behavior a security control against prompt injection?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment-risks'],
        expectedSectionKeys: ['platform/managed-agents-secure-deployment-risks#why-this-matters'],
        expectedTerm: 'security control',
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
        ],
      },
      {
        id: 'ccarp_q02_untrusted_and_powerful',
        query: 'How do I split reading untrusted input from acting with powerful tools?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment'],
        expectedSectionKeys: [
          'platform/managed-agents-secure-deployment#keep-untrusted-input-away-from-powerful-tools',
        ],
        expectedTerm: 'Split reading from acting',
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
        ],
      },
      {
        id: 'ccarp_q02_money_needs_person',
        query: 'Which permission policy makes a person approve a payment tool call?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment'],
        expectedSectionKeys: ['platform/managed-agents-secure-deployment#approve-risky-actions'],
        expectedTerm: 'always_ask',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_fetch_allowed_sites',
        query: 'How do I limit which sites the web fetch tool may open?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/web-fetch-tool'],
        expectedSectionKeys: ['platform/web-fetch-tool#domain-filtering'],
        expectedTerm: 'allowed_domains',
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
        ],
      },
      {
        id: 'ccarp_q02_reinforce_rules',
        query: 'How do I make Claude Sonnet 5.6 hold on to a system prompt rule?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/prompting-claude-sonnet-5-6'],
        expectedSectionKeys: ['platform/prompting-claude-sonnet-5-6#reinforce-system-prompt-rules'],
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        id: 'ccarp_q02_return_tool_result',
        query: 'How does my code return the result of a client tool?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/handle-tool-calls'],
        expectedSectionKeys: ['platform/handle-tool-calls#handling-results-from-client-tools'],
        expectedTerm: 'tool_result',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        id: 'ccarp_q02_refusal_reply',
        query: 'What does my app receive when Claude declines a request?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/refusals-and-fallback'],
        expectedSectionKeys: ['platform/refusals-and-fallback#what-youll-see'],
        expectedTerm: 'refusal',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        id: 'ccarp_q02_own_order_after_result',
        query: 'Where do I put the words of the user after a tool result on Claude Sonnet 5.5?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/mid-conversation-system-messages'],
        expectedSectionKeys: [
          'platform/mid-conversation-system-messages#relay-user-input-on-claude-sonnet-55-and-claude-haiku-55',
        ],
        expectedTerm: 'text',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        id: 'ccarp_q02_mcp_allowlist',
        query: 'How do I turn on only some tools of an MCP server?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/mcp-connector'],
        expectedSectionKeys: ['platform/mcp-connector#mixed-allowlist-with-per-tool-configuration'],
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
        ],
      },
      {
        id: 'ccarp_q02_keys_outside_agent',
        query: 'How does a proxy keep credentials away from the agent?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['agent-sdk/secure-deployment'],
        expectedSectionKeys: ['agent-sdk/secure-deployment#the-proxy-pattern'],
        expectedTerm: 'proxy',
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
        ],
      },
      {
        id: 'ccarp_q02_hook_fails_open',
        query: 'What happens to the tool call when a hook crashes?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['claude-code/hooks'],
        expectedSectionKeys: ['claude-code/hooks#block-the-action-when-a-hook-fails'],
        expectedTerm: 'onFailure',
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_defer_call',
        query: 'How can a hook hold a tool call until somebody answers later?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['claude-code/hooks'],
        expectedSectionKeys: ['claude-code/hooks#defer-a-tool-call-for-later'],
        expectedTerm: 'defer',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_bash_sandbox_scope',
        query: 'Which commands does the Bash sandbox cover?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['claude-code/sandboxing'],
        expectedSectionKeys: ['claude-code/sandboxing#commands-that-bash-sandboxing-covers'],
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_pick_sandbox',
        query: 'Which sandbox should I choose for an agent that runs unattended?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['claude-code/sandbox-environments'],
        expectedSectionKeys: ['claude-code/sandbox-environments#choose-an-approach'],
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_deny_rule_wins',
        query: 'Does a deny rule win over a hook that allows the call?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['claude-code/permissions'],
        expectedSectionKeys: ['claude-code/permissions#precedence-among-rules-hooks-and-mods'],
        expectedTerm: 'deny',
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_bash_tool_safety',
        query: 'How do I keep the bash tool from running dangerous commands?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/bash-tool'],
        expectedSectionKeys: ['platform/bash-tool#security'],
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_prompt_leak',
        query: 'How do I lower the chance that my system prompt leaks?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/reduce-prompt-leak'],
        expectedSectionKeys: ['platform/reduce-prompt-leak#strategies-to-reduce-prompt-leak'],
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        id: 'ccarp_q02_error_status',
        query: 'Which HTTP status does an invalid request return?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/errors'],
        expectedSectionKeys: ['platform/errors#http-errors'],
        expectedTerm: 'invalid_request_error',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        id: 'ccarp_q02_permission_order',
        query: 'In which order does the Agent SDK check hooks, rules and the permission mode?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['agent-sdk/permissions'],
        expectedSectionKeys: ['agent-sdk/permissions#how-permissions-are-evaluated'],
        expectedTerm: 'canUseTool',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_callback_fails',
        query: 'How do I block the action when an Agent SDK hook callback fails?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['agent-sdk/hooks'],
        expectedSectionKeys: ['agent-sdk/hooks#block-the-action-when-a-callback-fails'],
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_approval_callback',
        query: 'How does my app ask a person to approve a tool call?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['agent-sdk/user-input'],
        expectedSectionKeys: ['agent-sdk/user-input#handle-tool-approval-requests'],
        expectedTerm: 'canUseTool',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_auto_mode_limits',
        query: 'Can auto mode replace a review of sensitive operations?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['claude-code/permission-modes'],
        expectedSectionKeys: [
          'claude-code/permission-modes#eliminate-permission-prompts-with-auto-mode',
        ],
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_ask_before_irreversible',
        query: 'Which actions should Claude confirm because they are hard to reverse?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/claude-prompting-best-practices'],
        expectedSectionKeys: [
          'platform/claude-prompting-best-practices#balancing-autonomy-and-safety',
        ],
        expectedTerm: 'reversibility',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_agent_pauses',
        query: 'When should an agent pause for human feedback?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['anthropic-research/building-effective-agents'],
        expectedSectionKeys: ['anthropic-research/building-effective-agents#agents'],
        expectedTerm: 'checkpoints',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_risk_types',
        query: 'Which three types of risk do agents bring?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['anthropic-research/how-we-contain-claude'],
        expectedSectionKeys: [
          'anthropic-research/how-we-contain-claude#three-types-of-risk-three-components-of-defense',
        ],
        expectedTerm: 'User misuse',
        taskStatements: ['ccarp-guardrail-placement', 'ccarp-assess-and-rank-risks'],
      },
      {
        id: 'ccarp_q02_trusted_tool_output',
        query: 'Is the output of a trusted tool safe to read?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['anthropic-research/how-we-contain-claude'],
        expectedSectionKeys: [
          'anthropic-research/how-we-contain-claude#trusting-what-the-agent-reads',
        ],
        expectedTerm: 'attack surface',
        taskStatements: ['ccarp-prompt-injection-surface-and-controls'],
      },
      {
        id: 'ccarp_q02_defense_layers',
        query: 'Why is one line of defense against prompt injection not enough?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['anthropic-research/trustworthy-agents'],
        expectedSectionKeys: ['anthropic-research/trustworthy-agents#defending-against-attacks'],
        taskStatements: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
        ],
      },
      {
        id: 'ccarp_q02_classifier_misses',
        query: 'How many dangerous actions does the auto mode classifier miss?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['anthropic-research/claude-code-auto-mode'],
        expectedSectionKeys: ['anthropic-research/claude-code-auto-mode#results'],
        expectedTerm: '17%',
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_harmless_refused',
        query: 'How many more harmless requests do constitutional classifiers refuse?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['anthropic-research/constitutional-classifiers'],
        expectedSectionKeys: [
          'anthropic-research/constitutional-classifiers#results-from-automated-evaluations',
        ],
        expectedTerm: '0.38%',
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_suspend_abusers',
        query: 'What can I do about users who repeatedly break the usage rules?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['help-center/api-safeguards-tools'],
        expectedSectionKeys: ['help-center/api-safeguards-tools#overview'],
        expectedTerm: 'throttle',
        taskStatements: ['ccarp-guardrail-placement'],
      },
      {
        id: 'ccarp_q02_approval_one_call',
        query: 'Does one waiting approval stop the other work of the agent?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/managed-agents-async-tools-safety'],
        expectedSectionKeys: ['platform/managed-agents-async-tools-safety#approvals-hold-one-call'],
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_approval_on_action',
        query: 'Where do I put the approval if a custom tool only asks a person?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['platform/managed-agents-async-tools-safety'],
        expectedSectionKeys: [
          'platform/managed-agents-async-tools-safety#put-an-approval-on-the-action-itself',
        ],
        expectedTerm: 'always_ask',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_irreversible_share',
        query: 'What share of agent actions appears to be irreversible?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['anthropic-research/measuring-agent-autonomy'],
        expectedSectionKeys: [
          'anthropic-research/measuring-agent-autonomy#tool-use-clusters-with-high-risk-or-autonomy',
        ],
        expectedTerm: '0.8%',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_human_control',
        query: 'Before which decisions should people keep control of an agent?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: [
          'anthropic-news/our-framework-for-developing-safe-and-trustworthy-agents',
        ],
        expectedSectionKeys: [
          'anthropic-news/our-framework-for-developing-safe-and-trustworthy-agents#keeping-humans-in-control-while-enabling-agent-autonomy',
        ],
        expectedTerm: 'high-stakes',
        taskStatements: ['ccarp-human-in-the-loop-checkpoints'],
      },
      {
        id: 'ccarp_q02_assess_agent_risk',
        query: 'Which questions help me assess the risk of an agent?',
        category: 'ccarp_stop_misuse',
        expectedDocSlugs: ['anthropic-articles/ciso-guide-to-agentic-ai'],
        expectedSectionKeys: [
          'anthropic-articles/ciso-guide-to-agentic-ai#four-questions-to-assess-agentic-ai-risk',
        ],
        expectedTerm: 'blast radius',
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
    ],
  },
  // END Topic 2: ccarp-stop-misuse

  // BEGIN Topic 3: ccarp-test-before-launch (#259)
  {
    topicId: 'ccarp-test-before-launch',
    docs: [
      // Shared Lesson ccdvf-measure-your-app. Most of these pages serve the new Lessons too.
      {
        docSlug: 'platform/develop-tests',
        taskStatements: [
          'ccarp-evaluation-coverage-gaps',
          'ccarp-deriving-evaluations-from-business-processes',
          'ccarp-llm-as-judge-design-and-bias',
        ],
      },
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: [
          'ccarp-evaluation-coverage-gaps',
          'ccarp-deriving-evaluations-from-business-processes',
          'ccarp-llm-as-judge-design-and-bias',
          'ccarp-experimental-design-for-configuration-comparison',
        ],
      },
      {
        docSlug: 'claude-code/eval-builder',
        taskStatements: [
          'ccarp-evaluation-coverage-gaps',
          'ccarp-deriving-evaluations-from-business-processes',
          'ccarp-experimental-design-for-configuration-comparison',
        ],
      },
      {
        docSlug: 'anthropic-research/statistical-approach-to-model-evals',
        taskStatements: [
          'ccarp-deriving-evaluations-from-business-processes',
          'ccarp-experimental-design-for-configuration-comparison',
        ],
      },
      {
        docSlug: 'claude-code/plugin-evals',
        taskStatements: [
          'ccarp-evaluation-coverage-gaps',
          'ccarp-llm-as-judge-design-and-bias',
          'ccarp-experimental-design-for-configuration-comparison',
        ],
      },
      {
        docSlug: 'anthropic-research/multi-agent-research-system',
        taskStatements: ['ccarp-llm-as-judge-design-and-bias'],
      },
      // ccarp-test-what-matters
      {
        docSlug: 'platform/customer-support-chat',
        taskStatements: ['ccarp-deriving-evaluations-from-business-processes'],
      },
      {
        docSlug: 'platform/reduce-latency',
        taskStatements: ['ccarp-evaluation-coverage-gaps'],
      },
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: [
          'ccarp-evaluation-coverage-gaps',
          'ccarp-deriving-evaluations-from-business-processes',
          'ccarp-experimental-design-for-configuration-comparison',
          'ccarp-model-tier-selection',
        ],
      },
      {
        docSlug: 'anthropic-articles/the-anatomy-of-effective-commerce-agents',
        taskStatements: [
          'ccarp-evaluation-coverage-gaps',
          'ccarp-deriving-evaluations-from-business-processes',
          'ccarp-experimental-design-for-configuration-comparison',
        ],
        page: {
          docTitle: 'Anthropic — The Anatomy of Effective Commerce Agents',
          sourceUrl: 'https://claude.com/resources/articles/the-anatomy-of-effective-commerce-agents',
          canonicalUrl: 'https://claude.com/resources/articles/the-anatomy-of-effective-commerce-agents',
          sourcePortal: 'anthropic_articles',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/a-postmortem-of-three-recent-issues',
        taskStatements: ['ccarp-evaluation-coverage-gaps'],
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
        taskStatements: ['ccarp-evaluation-coverage-gaps'],
        page: {
          docTitle: 'Anthropic Research — An Update on Claude Code Quality Reports',
          sourceUrl: 'https://www.anthropic.com/research/april-23-postmortem',
          canonicalUrl: 'https://www.anthropic.com/research/april-23-postmortem',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/ticket-routing',
        taskStatements: ['ccarp-deriving-evaluations-from-business-processes'],
        page: {
          docTitle: 'Claude API — Ticket Routing',
          sourceUrl: 'https://platform.claude.com/docs/en/about-claude/use-case-guides/ticket-routing.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/use-case-guides/ticket-routing',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      // ccarp-check-the-judge
      {
        docSlug: 'platform/model-ids-and-versions',
        taskStatements: ['ccarp-llm-as-judge-design-and-bias'],
      },
      {
        docSlug: 'anthropic-research/building-strong-safety-evaluations',
        taskStatements: [
          'ccarp-evaluation-coverage-gaps',
          'ccarp-llm-as-judge-design-and-bias',
          'ccarp-experimental-design-for-configuration-comparison',
        ],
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
        taskStatements: ['ccarp-llm-as-judge-design-and-bias'],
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
        taskStatements: ['ccarp-llm-as-judge-design-and-bias'],
        page: {
          docTitle: 'Anthropic Alignment — Bloom: Automated Behavioral Evaluations',
          sourceUrl: 'https://alignment.anthropic.com/2025/bloom-auto-evals/',
          canonicalUrl: 'https://alignment.anthropic.com/2025/bloom-auto-evals/',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      // ccarp-compare-two-versions
      {
        docSlug: 'platform/choosing-a-model',
        taskStatements: [
          'ccarp-experimental-design-for-configuration-comparison',
          'ccarp-model-tier-selection',
        ],
      },
      {
        docSlug: 'platform/glossary',
        taskStatements: ['ccarp-experimental-design-for-configuration-comparison'],
      },
      {
        docSlug: 'platform/batch-processing',
        taskStatements: ['ccarp-experimental-design-for-configuration-comparison'],
      },
      {
        docSlug: 'anthropic-research/infrastructure-noise',
        taskStatements: ['ccarp-experimental-design-for-configuration-comparison'],
        page: {
          docTitle: 'Anthropic Research — Infrastructure Noise in Agentic Coding Evals',
          sourceUrl: 'https://www.anthropic.com/research/infrastructure-noise',
          canonicalUrl: 'https://www.anthropic.com/research/infrastructure-noise',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
    ],
    goldenQueries: [
      {
        id: 'ccarp_q03_human_labels_check_judge',
        query: 'How do human labels check the quality of an automatic judge?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['anthropic-alignment/bloom-auto-evals'],
        expectedSectionKeys: ['anthropic-alignment/bloom-auto-evals#judge-trust-and-calibration'],
        expectedTerm: 'human',
        taskStatements: ['ccarp-llm-as-judge-design-and-bias'],
      },
      {
        id: 'ccarp_t3_q01_suite_for_the_change',
        query: 'Which eval cases run when a team changes a skill, a tool or the shared prompt?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['anthropic-articles/the-anatomy-of-effective-commerce-agents'],
        expectedTerm: 'full eval suite',
        taskStatements: ['ccarp-deriving-evaluations-from-business-processes'],
      },
      {
        id: 'ccarp_t3_q02_sensitive_evaluations',
        query: 'Which evaluations can differentiate between working and broken implementations?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['anthropic-research/a-postmortem-of-three-recent-issues'],
        expectedTerm: 'more sensitive evaluations',
        taskStatements: ['ccarp-evaluation-coverage-gaps'],
      },
      {
        id: 'ccarp_t3_q03_missed_prompt_regression',
        query: 'How did a system prompt change to reduce verbosity pass weeks of internal testing?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['anthropic-research/april-23-postmortem'],
        expectedTerm: 'broader set of evaluations',
        taskStatements: ['ccarp-evaluation-coverage-gaps'],
      },
      {
        id: 'ccarp_t3_q04_routing_success_criteria',
        query: 'Which success criteria fit ticket routing, such as routing accuracy and rerouting rate?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['platform/ticket-routing'],
        expectedTerm: 'rerouting rate',
        taskStatements: ['ccarp-deriving-evaluations-from-business-processes'],
      },
      {
        id: 'ccarp_t3_q05_grader_favors_long_answers',
        query: 'Do model graders favor longer responses, the first option and their own outputs?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['anthropic-research/building-strong-safety-evaluations'],
        expectedTerm: 'longer responses',
        taskStatements: ['ccarp-llm-as-judge-design-and-bias'],
      },
      {
        id: 'ccarp_t3_q06_vague_criteria',
        query: 'Why do vague rubric criteria produce noisy evaluations by the grader?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['platform/managed-agents-define-outcomes'],
        expectedTerm: 'vague criteria',
        taskStatements: ['ccarp-llm-as-judge-design-and-bias'],
      },
      {
        id: 'ccarp_t3_q07_eval_hardware',
        query: 'How much can the resource configuration alone move the score of an agentic coding eval?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['anthropic-research/infrastructure-noise'],
        expectedTerm: 'resource configuration',
        taskStatements: ['ccarp-experimental-design-for-configuration-comparison'],
      },
      {
        id: 'ccarp_t3_q08_identical_runs',
        query: 'How do I see how much scores vary between identical runs before I change a rule?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['claude-code/eval-builder'],
        expectedTerm: 'identical runs',
        taskStatements: ['ccarp-experimental-design-for-configuration-comparison'],
      },
      {
        id: 'ccarp_t3_q09_paired_differences',
        query: 'Why compare two models with a paired-differences test on the same questions?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['anthropic-research/statistical-approach-to-model-evals'],
        expectedTerm: 'paired-differences',
        taskStatements: ['ccarp-experimental-design-for-configuration-comparison'],
      },
      {
        id: 'ccarp_t3_q10_fixed_model_id',
        query: 'Does a model ID stay the same snapshot, and what does an alias point to?',
        category: 'ccarp_test_before_launch',
        expectedDocSlugs: ['platform/model-ids-and-versions'],
        expectedTerm: 'snapshot',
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
    docs: [
      // Where Claude runs: the cloud services, their data rules and the agent runtimes.
      {
        docSlug: 'platform/claude-platform-on-aws',
        taskStatements: [
          'ccarp-deployment-surface-and-agent-runtime-selection',
          'ccarp-architectural-controls-for-compliance-obligations',
        ],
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
        docSlug: 'platform/data-residency',
        taskStatements: [
          'ccarp-deployment-surface-and-agent-runtime-selection',
          'ccarp-architectural-controls-for-compliance-obligations',
        ],
        page: {
          docTitle: 'Claude API — Data Residency',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/data-residency.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/data-residency',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/api-and-data-retention',
        taskStatements: [
          'ccarp-deployment-surface-and-agent-runtime-selection',
          'ccarp-architectural-controls-for-compliance-obligations',
        ],
      },
      {
        docSlug: 'platform/claude-in-amazon-bedrock',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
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
        docSlug: 'platform/managed-agents-amazon-bedrock',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
        page: {
          docTitle: 'Claude Managed Agents — Amazon Bedrock',
          sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/amazon-bedrock.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/amazon-bedrock',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-models-on-google-cloud-overview',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
        page: {
          docTitle: 'Claude API — Claude Models on Google Cloud',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/overview.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/overview',
          sourcePortal: 'platform_docs',
          productArea: 'cloud-platforms',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-models-on-google-cloud-google-managed',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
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
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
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
        docSlug: 'platform/managed-agents-overview',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        docSlug: 'platform/managed-agents-choosing-an-environment',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        docSlug: 'platform/managed-agents-migration',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        docSlug: 'platform/how-tool-use-works',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        docSlug: 'agent-sdk/overview',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        docSlug: 'agent-sdk/sessions',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        docSlug: 'agent-sdk/session-storage',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        docSlug: 'agent-sdk/secure-deployment',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        docSlug: 'agent-sdk/hosting',
        taskStatements: [
          'ccarp-end-to-end-architecture-evaluation',
          'ccarp-deployment-surface-and-agent-runtime-selection',
        ],
      },
      {
        docSlug: 'platform/batch-processing',
        taskStatements: [
          'ccarp-value-based-architectural-decisions',
          'ccarp-deployment-surface-and-agent-runtime-selection',
        ],
      },
      {
        docSlug: 'platform/pricing',
        taskStatements: [
          'ccarp-value-based-architectural-decisions',
          'ccarp-deployment-surface-and-agent-runtime-selection',
        ],
      },
      // What gives way first: limits, trust and parts that can be changed one by one.
      {
        docSlug: 'platform/rate-limits',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        docSlug: 'platform/errors',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment-risks',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        docSlug: 'mcp/security-best-practices',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        docSlug: 'anthropic-research/managed-agents',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
        page: {
          docTitle: 'Anthropic Research — Scaling Managed Agents',
          sourceUrl: 'https://www.anthropic.com/research/managed-agents',
          canonicalUrl: 'https://www.anthropic.com/research/managed-agents',
          sourcePortal: 'anthropic_research',
          productArea: 'anthropic-api',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        docSlug: 'anthropic-research/building-effective-agents',
        taskStatements: [
          'ccarp-end-to-end-architecture-evaluation',
          'ccarp-value-based-architectural-decisions',
        ],
      },
      {
        docSlug: 'anthropic-research/multi-agent-research-system',
        taskStatements: [
          'ccarp-end-to-end-architecture-evaluation',
          'ccarp-value-based-architectural-decisions',
        ],
      },
      // What pays off: goals with a number, ceilings and the cost of a finished case.
      {
        docSlug: 'anthropic-articles/how-anthropics-engineers-turn-ideas-into-ai-agents',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
        page: {
          docTitle: "Anthropic — How Anthropic's Engineers Turn Ideas into AI Agents",
          sourceUrl:
            'https://claude.com/resources/articles/how-anthropics-engineers-turn-ideas-into-ai-agents',
          canonicalUrl:
            'https://claude.com/resources/articles/how-anthropics-engineers-turn-ideas-into-ai-agents',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/ticket-routing',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
        page: {
          docTitle: 'Claude API — Ticket Routing',
          sourceUrl:
            'https://platform.claude.com/docs/en/about-claude/use-case-guides/ticket-routing.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/about-claude/use-case-guides/ticket-routing',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/customer-support-chat',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
      {
        docSlug: 'platform/develop-tests',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
      {
        docSlug: 'platform/choosing-a-model',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
    ],
    goldenQueries: [
      {
        id: 'ccarp_q07_where_claude_runs',
        query: 'Which constraints decide where Claude can run?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['exam-guide/ccar-p-v1.1'],
        expectedTerm: 'Deployment Surface and Agent Runtime Selection',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        id: 'ccarp_q07_sole_data_processor',
        query: 'Which AWS service fits when AWS must be the sole data processor?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/claude-platform-on-aws'],
        expectedSectionKeys: [
          'platform/claude-platform-on-aws#claude-platform-on-aws-versus-amazon-bedrock',
        ],
        expectedTerm: 'sole data processor',
        taskStatements: [
          'ccarp-deployment-surface-and-agent-runtime-selection',
          'ccarp-architectural-controls-for-compliance-obligations',
        ],
      },
      {
        id: 'ccarp_q07_us_only_inference',
        query: 'How do I keep model inference in the US with inference_geo?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/data-residency'],
        expectedSectionKeys: ['platform/data-residency#inference-geo'],
        expectedTerm: 'inference_geo',
        taskStatements: [
          'ccarp-deployment-surface-and-agent-runtime-selection',
          'ccarp-architectural-controls-for-compliance-obligations',
        ],
      },
      {
        id: 'ccarp_q07_zero_data_retention',
        query: 'What does a zero data retention arrangement cover?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/api-and-data-retention'],
        expectedTerm: 'retention',
        taskStatements: [
          'ccarp-deployment-surface-and-agent-runtime-selection',
          'ccarp-architectural-controls-for-compliance-obligations',
        ],
      },
      {
        id: 'ccarp_q07_bedrock_missing_features',
        query: 'Which Claude features are not supported on Amazon Bedrock?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/claude-in-amazon-bedrock'],
        expectedSectionKeys: ['platform/claude-in-amazon-bedrock#features-not-supported'],
        expectedTerm: 'Message Batches',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        id: 'ccarp_q07_agents_on_bedrock',
        query: 'Where can the sandbox of a Managed Agents session on Amazon Bedrock run?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/managed-agents-amazon-bedrock'],
        expectedSectionKeys: ['platform/managed-agents-amazon-bedrock#choose-the-sessions-sandbox'],
        expectedTerm: 'sandbox',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        id: 'ccarp_q07_two_google_offerings',
        query: 'Who operates each of the two ways to use Claude on Google Cloud?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/claude-models-on-google-cloud-overview'],
        expectedTerm: 'Anthropic managed',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        id: 'ccarp_q07_google_regional_endpoints',
        query:
          'How do global, multi-region and regional endpoints differ for Claude on Google Cloud?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/claude-models-on-google-cloud-google-managed'],
        expectedSectionKeys: [
          'platform/claude-models-on-google-cloud-google-managed#global-multi-region-and-regional-endpoints',
        ],
        expectedTerm: 'multi-region',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        id: 'ccarp_q07_foundry_hosting_options',
        query: 'What are the hosting options for Claude in Microsoft Foundry?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/claude-in-microsoft-foundry'],
        expectedSectionKeys: ['platform/claude-in-microsoft-foundry#hosting-options'],
        expectedTerm: 'Hosted on Azure',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        id: 'ccarp_q07_who_runs_the_agent',
        query:
          'How do the Agent SDK, the Client SDK and Managed Agents differ in who runs the agent?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['agent-sdk/overview'],
        expectedSectionKeys: ['agent-sdk/overview#compare-the-agent-sdk-to-other-claude-tools'],
        expectedTerm: 'who runs the agent',
        taskStatements: ['ccarp-deployment-surface-and-agent-runtime-selection'],
      },
      {
        id: 'ccarp_q07_batch_time_limit',
        query: 'How long can a message batch take before it expires?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/batch-processing'],
        expectedTerm: '24 hours',
        taskStatements: [
          'ccarp-value-based-architectural-decisions',
          'ccarp-deployment-surface-and-agent-runtime-selection',
        ],
      },
      {
        id: 'ccarp_q07_load_in_tokens',
        query: 'Which input tokens count toward the input tokens per minute limit?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/rate-limits'],
        expectedSectionKeys: ['platform/rate-limits#cache-aware-itpm'],
        expectedTerm: 'ITPM',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        id: 'ccarp_q07_untrusted_input',
        query: 'How do I keep untrusted input away from powerful tools?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment'],
        expectedSectionKeys: [
          'platform/managed-agents-secure-deployment#keep-untrusted-input-away-from-powerful-tools',
        ],
        expectedTerm: 'untrusted input',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        id: 'ccarp_q07_token_passthrough',
        query: 'Why must an MCP server not accept a token that was issued for another service?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['mcp/security-best-practices'],
        expectedTerm: 'token passthrough',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        id: 'ccarp_q07_swap_one_part',
        query:
          'How did Managed Agents decouple the harness from the sandbox so each can fail or be replaced?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['anthropic-research/managed-agents'],
        expectedSectionKeys: [
          'anthropic-research/managed-agents#decouple-the-brain-from-the-hands',
        ],
        expectedTerm: 'replaced independently',
        taskStatements: ['ccarp-end-to-end-architecture-evaluation'],
      },
      {
        id: 'ccarp_q07_value_baseline',
        query: 'Which baseline metrics should we record before we build an agent?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['anthropic-articles/how-anthropics-engineers-turn-ideas-into-ai-agents'],
        expectedSectionKeys: [
          'anthropic-articles/how-anthropics-engineers-turn-ideas-into-ai-agents#02-discover-the-use-case',
        ],
        expectedTerm: 'baseline metrics',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
      {
        id: 'ccarp_q07_routing_success_criteria',
        query: 'Which success criteria fit a ticket routing system?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/ticket-routing'],
        expectedSectionKeys: ['platform/ticket-routing#establish-success-criteria'],
        expectedTerm: 'routing accuracy',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
      {
        id: 'ccarp_q07_support_success_criteria',
        query: 'Which success criteria fit a customer support chat?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/customer-support-chat'],
        expectedSectionKeys: ['platform/customer-support-chat#establish-success-criteria'],
        expectedTerm: 'deflection',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
      {
        id: 'ccarp_q07_measurable_criteria',
        query: 'How do I turn a vague wish into measurable success criteria?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/develop-tests'],
        expectedSectionKeys: ['platform/develop-tests#define-your-success-criteria'],
        expectedTerm: 'Measurable',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
      {
        id: 'ccarp_q07_cost_per_completed_task',
        query: 'Why compare models on cost per completed task and not per token?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
        expectedSectionKeys: [
          'platform/optimizing-for-cost-and-intelligence#compare-models-on-cost-per-task',
        ],
        expectedTerm: 'completed task',
        taskStatements: ['ccarp-value-based-architectural-decisions'],
      },
      {
        id: 'ccarp_q07_simplest_design',
        query: 'When does an agent pay for its extra latency and cost?',
        category: 'ccarp_whole_design',
        expectedDocSlugs: ['anthropic-research/building-effective-agents'],
        expectedSectionKeys: [
          'anthropic-research/building-effective-agents#when-and-when-not-to-use-agents',
        ],
        expectedTerm: 'latency and cost',
        taskStatements: [
          'ccarp-end-to-end-architecture-evaluation',
          'ccarp-value-based-architectural-decisions',
        ],
      },
    ],
  },
  // END Topic 7: ccarp-whole-design

  // BEGIN Topic 8: ccarp-fix-a-live-app (#268)
  {
    topicId: 'ccarp-fix-a-live-app',
    docs: [
      {
        docSlug: 'anthropic-research/building-effective-agents',
        taskStatements: ['ccarp-relieving-the-binding-performance-constraint'],
      },
      {
        docSlug: 'platform/cookbook-latency-optimization',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-cost-and-latency-optimization',
        ],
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
      {
        docSlug: 'platform/reduce-latency',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/optimizing-for-cost-and-intelligence',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-root-cause-isolation-from-logs-and-traces',
          'ccarp-cost-and-latency-optimization',
          'ccarp-model-version-migration',
        ],
      },
      {
        docSlug: 'platform/choosing-a-model',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-root-cause-isolation-from-logs-and-traces',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/effort',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-root-cause-isolation-from-logs-and-traces',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/prompt-caching-overview',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/parallel-tool-use',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-cost-and-latency-optimization',
        ],
      },
      {
        docSlug: 'platform/usage-cost-analytics-api',
        taskStatements: ['ccarp-cost-and-latency-optimization'],
      },
      {
        docSlug: 'anthropic-research/contextual-retrieval',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-root-cause-isolation-from-logs-and-traces',
        ],
      },
      {
        docSlug: 'platform/cookbook-retrieval-augmented-generation-guide',
        taskStatements: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-root-cause-isolation-from-logs-and-traces',
        ],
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
        docSlug: 'platform/opentelemetry',
        taskStatements: [
          'ccarp-root-cause-isolation-from-logs-and-traces',
          'ccarp-cost-and-latency-optimization',
        ],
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
        docSlug: 'agent-sdk/observability',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'agent-sdk/subagents',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'platform/troubleshooting-tool-use',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'platform/handle-tool-calls',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'platform/reduce-hallucinations',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'anthropic-research/writing-tools-for-agents',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        docSlug: 'platform/claude-prompting-best-practices',
        taskStatements: [
          'ccarp-root-cause-isolation-from-logs-and-traces',
          'ccarp-model-version-migration',
        ],
      },
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: [
          'ccarp-root-cause-isolation-from-logs-and-traces',
          'ccarp-model-version-migration',
        ],
      },
      { docSlug: 'platform/model-deprecations', taskStatements: ['ccarp-model-version-migration'] },
      {
        docSlug: 'platform/model-ids-and-versions',
        taskStatements: ['ccarp-model-version-migration'],
      },
      {
        docSlug: 'platform/prompting-claude-opus-5-6',
        taskStatements: ['ccarp-model-version-migration'],
        page: {
          docTitle: 'Claude API — Prompting Claude Opus 5.6',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/opus-5-6-migration-guide',
        taskStatements: ['ccarp-model-version-migration'],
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
        docSlug: 'platform/haiku-5-5-migration-guide',
        taskStatements: ['ccarp-model-version-migration'],
        page: {
          docTitle: 'Claude API — Claude Haiku 5.5 Migration Guide',
          sourceUrl: 'https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
    ],
    goldenQueries: [
      {
        id: 'ccarp_q08_before_model_migration',
        query: 'What should the operator check before migrating a model?',
        category: 'ccarp_fix_a_live_app',
        expectedDocSlugs: ['exam-guide/ccar-p-v1.1'],
        expectedTerm: 'Model Version Migration',
        taskStatements: ['ccarp-model-version-migration'],
      },
      {
        id: 'ccarp_q08_measure_latency',
        query: 'How do I measure the time to first token and the output tokens per second?',
        category: 'ccarp_fix_a_live_app',
        expectedDocSlugs: ['platform/cookbook-latency-optimization', 'platform/reduce-latency'],
        expectedSectionKeys: [
          'platform/cookbook-latency-optimization#measuring-latency',
          'platform/reduce-latency#how-to-measure-latency',
        ],
        expectedTerm: 'first token',
        taskStatements: [
          'ccarp-cost-and-latency-optimization',
          'ccarp-relieving-the-binding-performance-constraint',
        ],
      },
      {
        id: 'ccarp_q08_trace_content',
        query: 'Which content mode puts model prompts and responses into the exported trace?',
        category: 'ccarp_fix_a_live_app',
        expectedDocSlugs: ['platform/opentelemetry'],
        expectedSectionKeys: ['platform/opentelemetry#content-modes'],
        expectedTerm: 'Full content',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        id: 'ccarp_q08_search_and_answer_apart',
        query: 'Should I evaluate the retrieval system and the end to end system separately?',
        category: 'ccarp_fix_a_live_app',
        expectedDocSlugs: ['platform/cookbook-retrieval-augmented-generation-guide'],
        expectedSectionKeys: [
          'platform/cookbook-retrieval-augmented-generation-guide#eval-setup',
        ],
        expectedTerm: 'end to end',
        taskStatements: ['ccarp-root-cause-isolation-from-logs-and-traces'],
      },
      {
        id: 'ccarp_q08_forced_tool_use',
        query: 'Why does forced tool use return a 400 error on Claude Opus 5.6?',
        category: 'ccarp_fix_a_live_app',
        expectedDocSlugs: ['platform/opus-5-6-migration-guide'],
        expectedSectionKeys: [
          'platform/opus-5-6-migration-guide#forced-tool-use-is-not-supported',
        ],
        expectedTerm: 'tool_choice',
        taskStatements: ['ccarp-model-version-migration'],
      },
      {
        id: 'ccarp_q08_recount_tokens',
        query: 'Why does the same text have more tokens on Claude Haiku 5.5 than on Claude Haiku 4.5?',
        category: 'ccarp_fix_a_live_app',
        expectedDocSlugs: ['platform/haiku-5-5-migration-guide'],
        expectedSectionKeys: ['platform/haiku-5-5-migration-guide#recount-tokens'],
        expectedTerm: 'tokenizer',
        taskStatements: ['ccarp-model-version-migration'],
      },
      {
        id: 'ccarp_q08_keep_prompts',
        query: 'Should I keep the prompts I run on Claude Opus 5.5 when I move to Claude Opus 5.6?',
        category: 'ccarp_fix_a_live_app',
        expectedDocSlugs: ['platform/prompting-claude-opus-5-6'],
        taskStatements: ['ccarp-model-version-migration'],
      },
    ],
  },
  // END Topic 8: ccarp-fix-a-live-app

  // BEGIN Topic 9: ccarp-rules-and-risks (#269)
  {
    topicId: 'ccarp-rules-and-risks',
    docs: [
      {
        docSlug: 'platform/api-and-data-retention',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        docSlug: 'platform/batch-processing',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        docSlug: 'platform/data-residency',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
        page: {
          docTitle: 'Claude API — Data Residency',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/data-residency.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/data-residency',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/compliance-integration-patterns',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
        page: {
          docTitle: 'Claude API — Design Your Compliance Integration',
          sourceUrl:
            'https://platform.claude.com/docs/en/manage-claude/compliance-integration-patterns.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/manage-claude/compliance-integration-patterns',
          sourcePortal: 'platform_docs',
          productArea: 'security-governance',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/compliance-faq',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
        page: {
          docTitle: 'Claude API — Compliance API FAQ',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/compliance-faq.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/compliance-faq',
          sourcePortal: 'platform_docs',
          productArea: 'security-governance',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/claude-platform-on-aws',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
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
        docSlug: 'platform/claude-in-amazon-bedrock',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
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
        docSlug: 'agent-sdk/hosting',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        docSlug: 'claude-code/hooks',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        docSlug: 'anthropic-research/code-execution-with-mcp',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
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
        docSlug: 'platform/workspaces',
        taskStatements: [
          'ccarp-assess-and-rank-risks',
          'ccarp-architectural-controls-for-compliance-obligations',
        ],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment-risks',
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
      {
        docSlug: 'platform/managed-agents-secure-deployment',
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
      { docSlug: 'platform/errors', taskStatements: ['ccarp-assess-and-rank-risks'] },
      { docSlug: 'platform/rate-limits', taskStatements: ['ccarp-assess-and-rank-risks'] },
      { docSlug: 'platform/model-deprecations', taskStatements: ['ccarp-assess-and-rank-risks'] },
      {
        docSlug: 'platform/mcp-connector',
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
        ],
      },
      {
        docSlug: 'platform/agent-skills-overview',
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
        ],
      },
      {
        docSlug: 'platform/agent-skills-enterprise',
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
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
        docSlug: 'mcp/local-server-security',
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
        ],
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
        docSlug: 'mcp/specification',
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
        ],
        page: {
          docTitle: 'MCP Specification (2026-07-28) — Overview',
          sourceUrl: 'https://modelcontextprotocol.io/specification/2026-07-28.md',
          canonicalUrl: 'https://modelcontextprotocol.io/specification/2026-07-28',
          sourcePortal: 'mcp_spec',
          productArea: 'mcp',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-research/how-we-contain-claude',
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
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
        docSlug: 'anthropic-articles/ciso-guide-to-agentic-ai',
        taskStatements: ['ccarp-assess-and-rank-risks'],
        page: {
          docTitle: "Anthropic — A CISO's Guide to Agentic AI",
          sourceUrl: 'https://claude.com/resources/articles/ciso-guide-to-agentic-ai',
          canonicalUrl: 'https://claude.com/resources/articles/ciso-guide-to-agentic-ai',
          sourcePortal: 'anthropic_articles',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-legal/aup',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
        page: {
          docTitle: 'Anthropic — Usage Policy',
          sourceUrl: 'https://www.anthropic.com/legal/aup',
          canonicalUrl: 'https://www.anthropic.com/legal/aup',
          sourcePortal: 'anthropic_articles',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/claude-prompting-best-practices',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
      },
      {
        docSlug: 'platform/ticket-routing',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
        page: {
          docTitle: 'Claude API — Ticket Routing',
          sourceUrl:
            'https://platform.claude.com/docs/en/about-claude/use-case-guides/ticket-routing.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/about-claude/use-case-guides/ticket-routing',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/multilingual-support',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
        page: {
          docTitle: 'Claude API — Multilingual Support',
          sourceUrl:
            'https://platform.claude.com/docs/en/build-with-claude/multilingual-support.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/build-with-claude/multilingual-support',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
      },
      {
        docSlug:
          'anthropic-research/evaluating-and-mitigating-discrimination-in-language-model-decisions',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
        page: {
          docTitle:
            'Anthropic Research — Evaluating and Mitigating Discrimination in Language Model Decisions',
          sourceUrl:
            'https://www.anthropic.com/research/evaluating-and-mitigating-discrimination-in-language-model-decisions',
          canonicalUrl:
            'https://www.anthropic.com/research/evaluating-and-mitigating-discrimination-in-language-model-decisions',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/political-even-handedness',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
        page: {
          docTitle: 'Anthropic Research — Measuring Political Bias in Claude',
          sourceUrl: 'https://www.anthropic.com/research/political-even-handedness',
          canonicalUrl: 'https://www.anthropic.com/research/political-even-handedness',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'anthropic-research/evaluating-ai-systems',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
        page: {
          docTitle: 'Anthropic Research — Challenges in Evaluating AI Systems',
          sourceUrl: 'https://www.anthropic.com/research/evaluating-ai-systems',
          canonicalUrl: 'https://www.anthropic.com/research/evaluating-ai-systems',
          sourcePortal: 'anthropic_research',
          productArea: 'evals-observability',
          kind: 'html_article',
        },
      },
    ],
    goldenQueries: [
      {
        id: 'ccarp_q09_rank_a_risk',
        query: 'How do you rank a risk before changing guardrails?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['exam-guide/ccar-p-v1.1'],
        expectedTerm: 'Risk Assessment and Ranking',
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
      {
        id: 'ccarp_q09_runs_and_rests',
        query: 'What is the difference between inference geo and workspace geo?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/data-residency'],
        expectedTerm: 'inference_geo',
        expectedSectionKeys: [
          'platform/data-residency#inference-geo',
          'platform/data-residency#workspace-geo',
        ],
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        id: 'ccarp_q09_zero_retention_gaps',
        query: 'Which features are not eligible for a zero data retention arrangement?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/api-and-data-retention'],
        expectedTerm: 'ZDR',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        id: 'ccarp_q09_keep_own_record',
        query:
          'Why must an app keep its own record of API key workloads next to the Compliance API?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/compliance-integration-patterns', 'platform/compliance-faq'],
        expectedTerm: 'Compliance API',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        id: 'ccarp_q09_who_operates_the_stack',
        query: 'Who operates the stack and processes inference data on AWS?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/claude-platform-on-aws'],
        expectedTerm: 'Bedrock',
        expectedSectionKeys: [
          'platform/claude-platform-on-aws#claude-platform-on-aws-versus-amazon-bedrock',
        ],
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        id: 'ccarp_q09_bedrock_data_handling',
        query: 'Who governs data handling for Claude in Amazon Bedrock?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/claude-in-amazon-bedrock'],
        expectedTerm: 'Amazon Bedrock',
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        id: 'ccarp_q09_personal_data_placeholders',
        query: 'How can an MCP client tokenize personal data before it reaches the model?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['anthropic-research/code-execution-with-mcp'],
        expectedTerm: 'tokenize',
        expectedSectionKeys: [
          'anthropic-research/code-execution-with-mcp#privacy-preserving-operations',
        ],
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        id: 'ccarp_q09_tenants_in_one_container',
        query: 'How do you isolate tenants that share one container?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['agent-sdk/hosting'],
        expectedTerm: 'tenant',
        expectedSectionKeys: ['agent-sdk/hosting#multi-tenant-isolation'],
        taskStatements: ['ccarp-architectural-controls-for-compliance-obligations'],
      },
      {
        id: 'ccarp_q09_shared_limit',
        query: 'Which limits still apply when workspace limits add up to more?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/workspaces', 'platform/rate-limits'],
        expectedTerm: 'limits',
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
      {
        id: 'ccarp_q09_spend_cap',
        query: 'What happens to requests when an organization reaches its monthly spend cap?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/rate-limits'],
        expectedTerm: '429',
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
      {
        id: 'ccarp_q09_three_risk_types',
        query: 'What are the three types of security risk for an agent?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['anthropic-research/how-we-contain-claude'],
        expectedTerm: 'External attackers',
        expectedSectionKeys: [
          'anthropic-research/how-we-contain-claude#three-types-of-risk-three-components-of-defense',
        ],
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
      {
        id: 'ccarp_q09_blast_radius',
        query: 'Which four questions assess the risk of an agent and its blast radius?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['anthropic-articles/ciso-guide-to-agentic-ai'],
        expectedTerm: 'blast radius',
        taskStatements: ['ccarp-assess-and-rank-risks'],
      },
      {
        id: 'ccarp_q09_vet_a_skill',
        query: 'What do you check before you deploy a Skill from a third party?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/agent-skills-enterprise'],
        expectedTerm: 'Skill',
        expectedSectionKeys: ['platform/agent-skills-enterprise#review-checklist'],
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
        ],
      },
      {
        id: 'ccarp_q09_pin_a_local_server',
        query: 'Why pin the version of a local MCP server before you install it?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['mcp/local-server-security'],
        expectedTerm: 'Pin the version',
        expectedSectionKeys: ['mcp/local-server-security#check-provenance-before-you-install'],
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
        ],
      },
      {
        id: 'ccarp_q09_untrusted_tool_text',
        query: 'Which tool descriptions does the MCP specification call untrusted?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['mcp/specification'],
        expectedTerm: 'untrusted',
        taskStatements: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
        ],
      },
      {
        id: 'ccarp_q09_high_risk_recommendation',
        query: 'Which high-risk AI recommendations need a qualified person to review them?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['anthropic-legal/aup'],
        expectedTerm: 'qualified person',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
      },
      {
        id: 'ccarp_q09_routing_across_languages',
        query: 'How much may ticket routing accuracy drop across different languages?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/ticket-routing'],
        expectedTerm: 'languages',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
      },
      {
        id: 'ccarp_q09_scores_by_language',
        query: 'How do scores in other languages compare with the English score of the same model?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['platform/multilingual-support'],
        expectedTerm: 'English',
        expectedSectionKeys: ['platform/multilingual-support#performance-data'],
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
      },
      {
        id: 'ccarp_q09_vary_the_person',
        query: 'How do you vary demographic information in a prompt to measure discrimination?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: [
          'anthropic-research/evaluating-and-mitigating-discrimination-in-language-model-decisions',
        ],
        expectedTerm: 'demographic information',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
      },
      {
        id: 'ccarp_q09_paired_prompts',
        query: 'How do paired prompts show that a model treats two sides differently?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['anthropic-research/political-even-handedness'],
        expectedTerm: 'Paired Prompts',
        expectedSectionKeys: ['anthropic-research/political-even-handedness#method'],
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
      },
      {
        id: 'ccarp_q09_score_that_misleads',
        query: 'Why can a bias score of 0 mislead you about a model?',
        category: 'ccarp_rules_and_risks',
        expectedDocSlugs: ['anthropic-research/evaluating-ai-systems'],
        expectedTerm: 'bias score',
        taskStatements: ['ccarp-bias-source-identification-and-mitigation'],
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
    docs: [
      // What a promise may say: ccarp-promise-what-holds
      {
        docSlug: 'platform/develop-tests',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-operational-handoff-completeness',
        ],
      },
      {
        docSlug: 'platform/batch-processing',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        docSlug: 'platform/reduce-latency',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        docSlug: 'agent-sdk/hooks',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        docSlug: 'platform/structured-outputs',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        docSlug: 'platform/reduce-hallucinations',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
        ],
      },
      {
        docSlug: 'platform/glossary',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
        ],
      },
      {
        docSlug: 'platform/service-tiers',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
        page: {
          docTitle: 'Claude API — Service Tiers',
          sourceUrl: 'https://platform.claude.com/docs/en/api/service-tiers.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/api/service-tiers',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'platform/rate-limits',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        docSlug: 'anthropic-legal/commercial-terms',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
        page: {
          docTitle: 'Anthropic — Commercial Terms of Service',
          sourceUrl: 'https://www.anthropic.com/legal/commercial-terms',
          canonicalUrl: 'https://www.anthropic.com/legal/commercial-terms',
          sourcePortal: 'anthropic_articles',
          productArea: 'security-governance',
          kind: 'html_article',
        },
      },
      {
        docSlug: 'platform/api-and-data-retention',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        docSlug: 'platform/data-residency',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
        ],
        page: {
          docTitle: 'Claude API — Data Residency',
          sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/data-residency.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/data-residency',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
      {
        docSlug: 'anthropic-articles/how-anthropics-engineers-turn-ideas-into-ai-agents',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
          'ccarp-operational-handoff-completeness',
        ],
        page: {
          docTitle: "Anthropic — How Anthropic's Engineers Turn Ideas into AI Agents",
          sourceUrl:
            'https://claude.com/resources/articles/how-anthropics-engineers-turn-ideas-into-ai-agents',
          canonicalUrl:
            'https://claude.com/resources/articles/how-anthropics-engineers-turn-ideas-into-ai-agents',
          sourcePortal: 'anthropic_articles',
          productArea: 'agent-sdk',
          kind: 'html_article',
        },
      },
      // What a decision record may say: ccarp-write-a-decision-record
      {
        docSlug: 'anthropic-research/building-effective-agents',
        taskStatements: ['ccarp-architecture-decision-records'],
      },
      {
        docSlug: 'anthropic-research/claude-code-auto-mode',
        taskStatements: ['ccarp-architecture-decision-records'],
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
        docSlug: 'platform/thinking-configuration',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
        ],
      },
      {
        docSlug: 'platform/claude-in-amazon-bedrock',
        taskStatements: ['ccarp-architecture-decision-records'],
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
        docSlug: 'platform/web-fetch-tool',
        taskStatements: ['ccarp-architecture-decision-records'],
      },
      {
        docSlug: 'claude-code/best-practices',
        taskStatements: [
          'ccarp-architecture-decision-records',
          'ccarp-operational-handoff-completeness',
        ],
      },
      // What the next team needs: ccarp-hand-over-a-live-app
      {
        docSlug: 'platform/model-ids-and-versions',
        taskStatements: ['ccarp-operational-handoff-completeness'],
      },
      {
        docSlug: 'platform/model-deprecations',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-operational-handoff-completeness',
        ],
      },
      { docSlug: 'platform/api-keys', taskStatements: ['ccarp-operational-handoff-completeness'] },
      {
        docSlug: 'platform/managed-agents-secure-deployment',
        taskStatements: ['ccarp-operational-handoff-completeness'],
      },
      { docSlug: 'platform/errors', taskStatements: ['ccarp-operational-handoff-completeness'] },
      {
        docSlug: 'platform/skills-guide',
        taskStatements: ['ccarp-operational-handoff-completeness'],
        page: {
          docTitle: 'Claude API — Use Agent Skills with the API',
          sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/skills-guide.md',
          canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/skills-guide',
          sourcePortal: 'platform_docs',
          productArea: 'anthropic-api',
          kind: 'markdown',
        },
      },
    ],
    goldenQueries: [
      {
        id: 'ccarp_q11_unsupportable_sla',
        query: 'What makes a support agreement about AI behavior unsupportable?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['exam-guide/ccar-p-v1.1'],
        expectedTerm: 'Unsupportable Commitments in Requirements and SLAs',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_measurable_criteria',
        query: 'How do I turn a vague goal into measurable success criteria with a target?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/develop-tests'],
        expectedSectionKeys: ['platform/develop-tests#define-your-success-criteria'],
        expectedTerm: 'success criteria',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-operational-handoff-completeness',
        ],
      },
      {
        id: 'ccarp_q11_batch_finish_time',
        query: 'When does a message batch finish, and what happens to requests after 24 hours?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/batch-processing'],
        expectedSectionKeys: ['platform/batch-processing#batch-limitations'],
        expectedTerm: '24 hours',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_first_token_or_full_reply',
        query: 'Is time to first token the same measure as the latency of the full reply?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/reduce-latency'],
        expectedSectionKeys: ['platform/reduce-latency#how-to-measure-latency'],
        expectedTerm: 'time to first token',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_hook_blocks_action',
        query: 'Which hook can block a tool call before it runs?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['agent-sdk/hooks'],
        expectedSectionKeys: ['agent-sdk/hooks#available-hooks'],
        expectedTerm: 'PreToolUse',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_schema_valid_reply',
        query: 'Which setting makes every reply match a JSON schema?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/structured-outputs'],
        expectedSectionKeys: ['platform/structured-outputs#how-structured-outputs-work'],
        expectedTerm: 'schema',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_no_zero_hallucinations',
        query: 'Do the techniques against hallucinations remove them entirely?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/reduce-hallucinations'],
        expectedSectionKeys: [
          'platform/reduce-hallucinations#basic-hallucination-minimization-strategies',
        ],
        expectedTerm: 'entirely',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
        ],
      },
      {
        id: 'ccarp_q11_temperature_not_repeatable',
        query: 'Does temperature 0 make the results fully deterministic?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/glossary'],
        expectedSectionKeys: ['platform/glossary#temperature'],
        expectedTerm: 'deterministic',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
        ],
      },
      {
        id: 'ccarp_q11_standard_tier_availability',
        query: 'Which availability does the standard service tier offer?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/service-tiers'],
        expectedSectionKeys: ['platform/service-tiers#overview'],
        expectedTerm: 'best-effort availability',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_rate_limit_is_a_maximum',
        query: 'Are rate limits guaranteed minimums or the maximum allowed usage?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/rate-limits'],
        expectedSectionKeys: ['platform/rate-limits#about-rate-limits'],
        expectedTerm: 'maximum allowed usage',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_services_as_available',
        query: 'Do the commercial terms promise that the services are uninterrupted or accurate?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['anthropic-legal/commercial-terms'],
        expectedSectionKeys: [
          'anthropic-legal/commercial-terms#l-warranties-and-limits-on-liability',
        ],
        expectedTerm: 'AS AVAILABLE',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_flagged_data_kept',
        query: 'Is flagged data kept even under a zero data retention arrangement?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/api-and-data-retention'],
        expectedSectionKeys: ['platform/api-and-data-retention#other-features'],
        expectedTerm: 'flagged',
        taskStatements: ['ccarp-unsupportable-commitments-in-requirements-and-slas'],
      },
      {
        id: 'ccarp_q11_inference_geo_values',
        query: 'Which inference_geo values control where a request is processed?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/data-residency'],
        expectedSectionKeys: ['platform/data-residency#inference-geo'],
        expectedTerm: 'inference_geo',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
        ],
      },
      {
        id: 'ccarp_q11_owner_and_runbooks',
        query: 'Who keeps the runbooks and the rollback procedure of a live agent current?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['anthropic-articles/how-anthropics-engineers-turn-ideas-into-ai-agents'],
        expectedSectionKeys: [
          'anthropic-articles/how-anthropics-engineers-turn-ideas-into-ai-agents#13-maintain-the-agent',
        ],
        expectedTerm: 'runbooks',
        taskStatements: ['ccarp-operational-handoff-completeness'],
      },
      {
        id: 'ccarp_q11_agents_trade_cost',
        query: 'What do agentic systems trade for better task performance?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['anthropic-research/building-effective-agents'],
        expectedSectionKeys: [
          'anthropic-research/building-effective-agents#when-and-when-not-to-use-agents',
        ],
        expectedTerm: 'latency and cost',
        taskStatements: ['ccarp-architecture-decision-records'],
      },
      {
        id: 'ccarp_q11_residual_risk_rate',
        query: 'Which false-negative rate leaves residual risk in auto mode?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['anthropic-research/claude-code-auto-mode'],
        expectedSectionKeys: ['anthropic-research/claude-code-auto-mode#results'],
        expectedTerm: 'false-negative rate',
        taskStatements: ['ccarp-architecture-decision-records'],
      },
      {
        id: 'ccarp_q11_sampling_values_by_model',
        query: 'Which temperature values do Claude 4.7 and later models accept?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/thinking-configuration'],
        expectedSectionKeys: ['platform/thinking-configuration#sampling-parameters'],
        expectedTerm: 'temperature',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
        ],
      },
      {
        id: 'ccarp_q11_bedrock_regional_endpoint',
        query: 'Which Amazon Bedrock endpoint type is meant for data residency, and what does it cost more?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/claude-in-amazon-bedrock'],
        expectedSectionKeys: ['platform/claude-in-amazon-bedrock#regions'],
        expectedTerm: 'data-residency',
        taskStatements: ['ccarp-architecture-decision-records'],
      },
      {
        id: 'ccarp_q11_fetch_url_leak',
        query: 'How can a fetched URL leak data from the conversation?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/web-fetch-tool'],
        expectedSectionKeys: ['platform/web-fetch-tool#overview'],
        expectedTerm: 'exfiltration',
        taskStatements: ['ccarp-architecture-decision-records'],
      },
      {
        id: 'ccarp_q11_evidence_not_claim',
        query: 'Why ask Claude for evidence that a check passed and not only for its word?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['claude-code/best-practices'],
        expectedSectionKeys: ['claude-code/best-practices#give-claude-a-check-to-run'],
        expectedTerm: 'evidence',
        taskStatements: [
          'ccarp-architecture-decision-records',
          'ccarp-operational-handoff-completeness',
        ],
      },
      {
        id: 'ccarp_q11_pinned_model_id',
        query: 'Is a model ID without a date a pinned snapshot?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/model-ids-and-versions'],
        expectedSectionKeys: ['platform/model-ids-and-versions#dateless-ids-are-pinned-snapshots'],
        expectedTerm: 'pinned',
        taskStatements: ['ccarp-operational-handoff-completeness'],
      },
      {
        id: 'ccarp_q11_retirement_notice',
        query: 'How much notice does Anthropic give before a model retires?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/model-deprecations'],
        expectedSectionKeys: ['platform/model-deprecations#notifications'],
        expectedTerm: '60 days',
        taskStatements: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-operational-handoff-completeness',
        ],
      },
      {
        id: 'ccarp_q11_key_of_a_leaver',
        query: 'What happens to a personal API key when its owner leaves the organization?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/api-keys'],
        expectedSectionKeys: ['platform/api-keys#key-types'],
        expectedTerm: 'service account',
        taskStatements: ['ccarp-operational-handoff-completeness'],
      },
      {
        id: 'ccarp_q11_stop_a_session',
        query: 'How do I interrupt a running session and limit what an agent can spend?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/managed-agents-secure-deployment'],
        expectedSectionKeys: [
          'platform/managed-agents-secure-deployment#set-limits-and-a-way-to-stop',
        ],
        expectedTerm: 'interrupt',
        taskStatements: ['ccarp-operational-handoff-completeness'],
      },
      {
        id: 'ccarp_q11_overloaded_or_rate_limited',
        query: 'Which HTTP errors mean a rate limit or an overloaded API?',
        category: 'ccarp_explain_and_hand_over',
        expectedDocSlugs: ['platform/errors'],
        expectedSectionKeys: ['platform/errors#http-errors'],
        expectedTerm: 'overloaded_error',
        taskStatements: ['ccarp-operational-handoff-completeness'],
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
