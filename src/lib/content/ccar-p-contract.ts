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
