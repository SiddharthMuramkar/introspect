import { CCAR_P_EXAM_GUIDE_PDF_URL, CCDV_P_EXAM_GUIDE_PDF_URL } from '@/lib/lesson/official-urls';
import type { ProfessionalExamCode } from './professional-corpus-fixture';

/** What the specs of both Professional exams fix, word for word. */
export interface ProfessionalExamSpec {
  readonly examCode: ProfessionalExamCode;
  readonly guideVersion: string;
  readonly aliases: readonly string[];
  readonly idPrefix: string;
  readonly widgetPrefix: string;
  readonly liveRowId: number;
  readonly shortName: string;
  readonly homeDescription: string;
  readonly prerequisiteExamCode: string;
  readonly guestLessonId: string;
  readonly guideUrl: string;
  readonly lessons: number;
  readonly topicTestItems: number;
  readonly multipleResponseCap: { averageLuckMultiplier: number; rounding: string } | null;
  /** ID, official title, weight, bar label, plain label, questions in Mock Exam 1 and in Mock Exam 2. */
  readonly domains: ReadonlyArray<
    readonly [string, string, number, string, string, number, number]
  >;
  /** ID, Exam Domain, official title, plain label. */
  readonly skills: ReadonlyArray<readonly [string, string, string, string]>;
  /** In study order. */
  readonly topics: ReadonlyArray<{
    readonly id: string;
    readonly ticket: number;
    readonly domainId: string;
    readonly title: string;
    readonly skills: readonly string[];
  }>;
}

export const PROFESSIONAL_EXAM_SPECS: readonly ProfessionalExamSpec[] = [
  {
    examCode: 'ccar-p',
    guideVersion: '1.1',
    aliases: ['CCAR-P', 'ccar-p-v1.1'],
    idPrefix: 'ccarp-',
    widgetPrefix: 'ccarp_',
    liveRowId: 3,
    shortName: 'Architect – Professional',
    homeDescription:
      'Choose, defend and check a whole design. Starts where Architect – Foundations ends.',
    prerequisiteExamCode: 'ccar-f',
    guestLessonId: 'ccarp-who-does-each-part',
    guideUrl: CCAR_P_EXAM_GUIDE_PDF_URL,
    lessons: 45,
    topicTestItems: 92,
    multipleResponseCap: null,
    domains: [
      ['ccarp-d1', 'Solution Design and Architecture', 18, 'Design', 'Choosing the right design', 13, 12],
      ['ccarp-d2', 'Claude Models, Prompting, and Context Engineering', 13, 'Models', 'Choosing a model and what to send it', 9, 9],
      ['ccarp-d3', 'Integration', 21, 'Connect', 'Connecting Claude to your systems', 15, 15],
      ['ccarp-d4', 'Evaluation, Testing, and Optimization', 17, 'Testing', 'Testing, fixing and speeding up an app', 12, 12],
      ['ccarp-d5', 'Governance, Safety, and Risk Management', 16, 'Safety', 'Keeping it safe, fair and within the rules', 11, 11],
      ['ccarp-d6', 'Stakeholder Communication and Lifecycle Management', 7, 'Handover', 'Explaining a design and handing it over', 5, 5],
      ['ccarp-d7', 'Developer Productivity and Operational Enablement', 8, 'Teams', 'Claude Code for many teams', 5, 6],
    ],
    skills: [
      [
        'ccarp-delegation-between-claude-and-humans',
        'ccarp-d1',
        'Task Delegation Between Claude and Humans',
        'Decide which parts Claude handles, which need a person and who answers',
      ],
      [
        'ccarp-end-to-end-architecture-evaluation',
        'ccarp-d1',
        'End-to-End Architecture Evaluation',
        'Check a whole design for scale, upkeep and access, and find what breaks first',
      ],
      [
        'ccarp-architectural-pattern-selection',
        'ccarp-d1',
        'Architectural Pattern Selection',
        'Choose between one call, fixed steps, an agent and a shared Skill',
      ],
      [
        'ccarp-orchestrator-and-subagent-decomposition',
        'ccarp-d1',
        'Orchestrator and Subagent Decomposition',
        'Split work across a lead agent and helpers so you can trace and recover',
      ],
      [
        'ccarp-value-based-architectural-decisions',
        'ccarp-d1',
        'Value-Based Architectural Decisions',
        'Pick the design that pays off within your cost and speed limits',
      ],
      [
        'ccarp-deployment-surface-and-agent-runtime-selection',
        'ccarp-d1',
        'Deployment Surface and Agent Runtime Selection',
        'Choose which cloud and runtime run Claude under your data and ops rules',
      ],
      [
        'ccarp-model-tier-selection',
        'ccarp-d2',
        'Model Tier Selection',
        'Choose the cheapest model that meets every speed, quality and data rule',
      ],
      [
        'ccarp-system-prompt-diagnosis-and-revision',
        'ccarp-d2',
        'System Prompt Diagnosis and Revision',
        'Find what is missing in a system prompt and tighten it without breaking good cases',
      ],
      [
        'ccarp-prompting-technique-selection',
        'ccarp-d2',
        'Prompting Technique Selection',
        'Match the prompting method to the failure without wasting tokens',
      ],
      [
        'ccarp-context-composition-and-token-economics',
        'ccarp-d2',
        'Context Composition and Token Economics',
        "Measure where tokens and cache spend go, and trim what doesn't help",
      ],
      [
        'ccarp-cache-breakpoints-and-reusable-packaging',
        'ccarp-d2',
        'Cache Breakpoints and Reusable Packaging',
        'Put stable text first, place cache marks and reuse shared Skills',
      ],
      [
        'ccarp-reasoning-effort-and-context-lifecycle',
        'ccarp-d2',
        'Reasoning Effort and Context Lifecycle',
        'Tune thinking effort and keep long agent runs sharp without filling up',
      ],
      [
        'ccarp-least-privilege-tool-configuration',
        'ccarp-d3',
        'Least-Privilege Tool Configuration',
        'Give an agent only the tools its job needs and keep the tool list small',
      ],
      [
        'ccarp-authentication-and-authorization-posture',
        'ccarp-d3',
        'Authentication and Authorization Posture',
        'Check who is calling at every hop and keep keys and rights tightly scoped',
      ],
      [
        'ccarp-relieving-the-binding-performance-constraint',
        'ccarp-d3',
        'Relieving the Binding Performance Constraint',
        'Fix the quality or speed limit holding the app back without hurting the other',
      ],
      [
        'ccarp-instrumentation-and-monitoring-gaps',
        'ccarp-d3',
        'Instrumentation and Monitoring Gaps',
        "Add traces, logs and checks so silent failures don't go unnoticed",
      ],
      [
        'ccarp-retrieval-architecture-selection',
        'ccarp-d3',
        'Retrieval Architecture Selection',
        'Choose between full context, a search index and agent search, and handle misses',
      ],
      [
        'ccarp-connection-mechanism-selection',
        'ccarp-d3',
        'Connection Mechanism Selection',
        'Choose between MCP, direct API or CLI calls and agent handoffs',
      ],
      [
        'ccarp-progressive-discovery-vs-monolithic-context-loading',
        'ccarp-d3',
        'Progressive Discovery vs. Monolithic Context Loading',
        'Decide when to send a short list first and when to load everything up front',
      ],
      [
        'ccarp-production-reliability-controls',
        'ccarp-d3',
        'Production Reliability Controls',
        'Handle rate limits, retries, timeouts and outages without doing work twice',
      ],
      [
        'ccarp-evaluation-coverage-gaps',
        'ccarp-d4',
        'Evaluation Coverage Gaps',
        'Spot which quality, speed, cost or safety check a test suite missed',
      ],
      [
        'ccarp-deriving-evaluations-from-business-processes',
        'ccarp-d4',
        'Deriving Evaluations from Business Processes',
        'Turn real business failure costs into clear pass marks before you ship',
      ],
      [
        'ccarp-llm-as-judge-design-and-bias',
        'ccarp-d4',
        'LLM-as-Judge Design and Bias',
        'Test a model grader against human labels and fix bias or drift',
      ],
      [
        'ccarp-experimental-design-for-configuration-comparison',
        'ccarp-d4',
        'Experimental Design for Configuration Comparison',
        'Compare two prompts or models fairly within your sample and cost budget',
      ],
      [
        'ccarp-root-cause-isolation-from-logs-and-traces',
        'ccarp-d4',
        'Root-Cause Isolation from Logs and Traces',
        'Trace a broken answer back to the prompt, search, tool or model that caused it',
      ],
      [
        'ccarp-cost-and-latency-optimization',
        'ccarp-d4',
        'Cost and Latency Optimization',
        'Find what drives the bill or wait time and cut it without losing quality',
      ],
      [
        'ccarp-model-version-migration',
        'ccarp-d4',
        'Model Version Migration',
        'Plan a move to a newer model using retirement dates and regression checks',
      ],
      [
        'ccarp-guardrail-placement',
        'ccarp-d5',
        'Guardrail Placement',
        'Put each safeguard where misuse must pass without blocking honest users',
      ],
      [
        'ccarp-prompt-injection-surface-and-controls',
        'ccarp-d5',
        'Prompt Injection Surface and Controls',
        'Stop untrusted documents, tool outputs or Skills from giving Claude orders',
      ],
      [
        'ccarp-assess-and-rank-risks',
        'ccarp-d5',
        'Risk Assessment and Ranking',
        'List how a system can fail or be abused and rank the biggest risks first',
      ],
      [
        'ccarp-human-in-the-loop-checkpoints',
        'ccarp-d5',
        'Human-in-the-Loop Checkpoints',
        "Pause for a person before actions that can't be undone without stalling routine work",
      ],
      [
        'ccarp-architectural-controls-for-compliance-obligations',
        'ccarp-d5',
        'Architectural Controls for Compliance Obligations',
        'Match data residency, retention, privacy and audit rules to real technical controls',
      ],
      [
        'ccarp-bias-source-identification-and-mitigation',
        'ccarp-d5',
        'Bias Source Identification and Mitigation',
        'Find whether unequal answers come from the data, the prompt or the test, and fix it',
      ],
      [
        'ccarp-unsupportable-commitments-in-requirements-and-slas',
        'ccarp-d6',
        'Unsupportable Commitments in Requirements and SLAs',
        'Spot promises a Claude design cannot keep and change the promise or the design',
      ],
      [
        'ccarp-architecture-decision-records',
        'ccarp-d6',
        'Architecture Decision Records',
        'Write down why you picked a design, what you rejected and what risk remains',
      ],
      [
        'ccarp-operational-handoff-completeness',
        'ccarp-d6',
        'Operational Handoff Completeness',
        'Hand over the assumptions, dependencies and runbook a team needs to run the app',
      ],
      [
        'ccarp-packaging-and-distributing-claude-code-workflows',
        'ccarp-d7',
        'Packaging and Distributing Claude Code Workflows',
        "Package a team's Claude Code setup, roll it out and lock the rules centrally",
      ],
      [
        'ccarp-agent-sdk-and-claude-code-configuration',
        'ccarp-d7',
        'Agent SDK and Claude Code Configuration',
        'Pick permission modes, hooks and helper limits so unattended runs stay safe',
      ],
      [
        'ccarp-accountability-for-ai-generated-code',
        'ccarp-d7',
        'Accountability for AI-Generated Code',
        'Set code-review rules that keep a person responsible for AI-written changes',
      ],
    ],
    topics: [
      {
        id: 'ccarp-who-does-what',
        ticket: 257,
        domainId: 'ccarp-d1',
        title: 'Who does which part',
        skills: [
          'ccarp-delegation-between-claude-and-humans',
          'ccarp-architectural-pattern-selection',
          'ccarp-orchestrator-and-subagent-decomposition',
        ],
      },
      {
        id: 'ccarp-stop-misuse',
        ticket: 258,
        domainId: 'ccarp-d5',
        title: 'Stopping misuse',
        skills: [
          'ccarp-guardrail-placement',
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-human-in-the-loop-checkpoints',
        ],
      },
      {
        id: 'ccarp-test-before-launch',
        ticket: 259,
        domainId: 'ccarp-d4',
        title: 'Testing before launch',
        skills: [
          'ccarp-evaluation-coverage-gaps',
          'ccarp-deriving-evaluations-from-business-processes',
          'ccarp-llm-as-judge-design-and-bias',
          'ccarp-experimental-design-for-configuration-comparison',
        ],
      },
      {
        id: 'ccarp-model-and-request',
        ticket: 260,
        domainId: 'ccarp-d2',
        title: 'Models, prompts and long chats',
        skills: [
          'ccarp-model-tier-selection',
          'ccarp-system-prompt-diagnosis-and-revision',
          'ccarp-prompting-technique-selection',
          'ccarp-context-composition-and-token-economics',
          'ccarp-cache-breakpoints-and-reusable-packaging',
          'ccarp-reasoning-effort-and-context-lifecycle',
        ],
      },
      {
        id: 'ccarp-connections',
        ticket: 261,
        domainId: 'ccarp-d3',
        title: 'Connecting Claude to other systems',
        skills: [
          'ccarp-least-privilege-tool-configuration',
          'ccarp-authentication-and-authorization-posture',
          'ccarp-connection-mechanism-selection',
        ],
      },
      {
        id: 'ccarp-search-and-uptime',
        ticket: 262,
        domainId: 'ccarp-d3',
        title: 'Searching documents and handling failures',
        skills: [
          'ccarp-instrumentation-and-monitoring-gaps',
          'ccarp-retrieval-architecture-selection',
          'ccarp-progressive-discovery-vs-monolithic-context-loading',
          'ccarp-production-reliability-controls',
        ],
      },
      {
        id: 'ccarp-whole-design',
        ticket: 267,
        domainId: 'ccarp-d1',
        title: 'Choosing the whole design',
        skills: [
          'ccarp-end-to-end-architecture-evaluation',
          'ccarp-value-based-architectural-decisions',
          'ccarp-deployment-surface-and-agent-runtime-selection',
        ],
      },
      {
        id: 'ccarp-fix-a-live-app',
        ticket: 268,
        domainId: 'ccarp-d4',
        title: 'Fixing an app that is already live',
        skills: [
          'ccarp-relieving-the-binding-performance-constraint',
          'ccarp-root-cause-isolation-from-logs-and-traces',
          'ccarp-cost-and-latency-optimization',
          'ccarp-model-version-migration',
        ],
      },
      {
        id: 'ccarp-rules-and-risks',
        ticket: 269,
        domainId: 'ccarp-d5',
        title: 'Rules, risks and fairness',
        skills: [
          'ccarp-prompt-injection-surface-and-controls',
          'ccarp-assess-and-rank-risks',
          'ccarp-architectural-controls-for-compliance-obligations',
          'ccarp-bias-source-identification-and-mitigation',
        ],
      },
      {
        id: 'ccarp-claude-code-for-teams',
        ticket: 270,
        domainId: 'ccarp-d7',
        title: 'Sharing Claude Code and letting it run alone',
        skills: [
          'ccarp-packaging-and-distributing-claude-code-workflows',
          'ccarp-agent-sdk-and-claude-code-configuration',
          'ccarp-accountability-for-ai-generated-code',
        ],
      },
      {
        id: 'ccarp-explain-and-hand-over',
        ticket: 271,
        domainId: 'ccarp-d6',
        title: 'Promises, decisions and handover',
        skills: [
          'ccarp-unsupportable-commitments-in-requirements-and-slas',
          'ccarp-architecture-decision-records',
          'ccarp-operational-handoff-completeness',
        ],
      },
    ],
  },
  {
    examCode: 'ccdv-p',
    guideVersion: '1.0',
    aliases: ['CCDV-P', 'ccdv-p-v1.0'],
    idPrefix: 'ccdvp-',
    widgetPrefix: 'ccdvp_',
    liveRowId: 4,
    shortName: 'Developer – Professional',
    homeDescription:
      'Run Claude in production. Starts where Developer – Foundations ends.',
    prerequisiteExamCode: 'ccdv-f',
    guestLessonId: 'ccdvp-record-a-run',
    guideUrl: CCDV_P_EXAM_GUIDE_PDF_URL,
    lessons: 35,
    topicTestItems: 100,
    multipleResponseCap: { averageLuckMultiplier: 1.2, rounding: 'ceil' },
    domains: [
      ['ccdvp-d1', 'Advanced Agent Architecture and Orchestration', 17, 'Agents', 'Running agents, and teams of agents', 12, 12],
      ['ccdvp-d2', 'Production Integration, Reliability, and Knowledge Grounding', 20, 'Live app', 'Keeping a live app up and its answers sourced', 14, 14],
      ['ccdvp-d3', 'Observability and Production Monitoring', 12, 'Watching', 'Seeing what a live app does', 8, 9],
      ['ccdvp-d4', 'Advanced Debugging and Incident Response', 10, 'Incidents', 'Finding the cause and ending an incident', 7, 7],
      ['ccdvp-d5', 'Evaluation Engineering and Quality Assurance', 12, 'Testing', 'Proving that answers are good', 9, 8],
      ['ccdvp-d6', 'Cost and Latency Optimization at Scale', 8, 'Cost', 'Paying less and waiting less, for many customers', 5, 6],
      ['ccdvp-d7', 'Runtime Guardrails and Production Security', 11, 'Security', 'Defending a live agent', 8, 7],
      ['ccdvp-d8', 'Agent Fleet Operations for Software Delivery', 10, 'Fleets', 'Many coding agents in one company', 7, 7],
    ],
    skills: [
      [
        'ccdvp-multi-agent-orchestration',
        'ccdvp-d1',
        'Multi-Agent Orchestration',
        'Run a team of agents and find the hand-off that failed',
      ],
      [
        'ccdvp-durable-execution-and-state-management',
        'ccdvp-d1',
        'Durable Execution and State Management',
        'Let an agent go on after a crash, a pause or a new model',
      ],
      [
        'ccdvp-architecture-selection-at-scale',
        'ccdvp-d1',
        'Architecture Selection at Scale',
        'Use your own numbers to choose the next design',
      ],
      [
        'ccdvp-context-and-memory-architecture',
        'ccdvp-d1',
        'Context and Memory Architecture',
        'Keep a long run small without losing facts or money',
      ],
      [
        'ccdvp-reliability-engineering-for-claude-services',
        'ccdvp-d2',
        'Reliability Engineering for Claude Services',
        'Keep the app working when Claude or a service is down',
      ],
      [
        'ccdvp-scale-and-throughput-management',
        'ccdvp-d2',
        'Scale and Throughput Management',
        'Find the full limit, and share limits between customers',
      ],
      [
        'ccdvp-production-mcp-and-change-management',
        'ccdvp-d2',
        'Production MCP and Change Management',
        'Change a live tool, prompt or model and be able to go back',
      ],
      [
        'ccdvp-retrieval-and-knowledge-grounding-at-scale',
        'ccdvp-d2',
        'Retrieval and Knowledge Grounding at Scale',
        'Search many documents and show how far an answer can be trusted',
      ],
      [
        'ccdvp-telemetry-and-instrumentation',
        'ccdvp-d3',
        'Telemetry and Instrumentation',
        'Record a run so that it can be explained',
      ],
      [
        'ccdvp-production-monitoring-and-alerting',
        'ccdvp-d3',
        'Production Monitoring and Alerting',
        'Set goals and alerts for what users feel',
      ],
      [
        'ccdvp-trace-analysis-at-scale',
        'ccdvp-d3',
        'Trace Analysis at Scale',
        'Find the pattern behind many runs',
      ],
      [
        'ccdvp-complex-failure-diagnosis',
        'ccdvp-d4',
        'Complex Failure Diagnosis',
        'Find the first step that went wrong',
      ],
      [
        'ccdvp-incident-response-and-learning-loops',
        'ccdvp-d4',
        'Incident Response and Learning Loops',
        'Cut the harm of an incident and learn from it',
      ],
      [
        'ccdvp-evaluation-system-design',
        'ccdvp-d5',
        'Evaluation System Design',
        'Decide what a new version must pass',
      ],
      [
        'ccdvp-llm-as-judge-engineering',
        'ccdvp-d5',
        'LLM-as-Judge Engineering',
        'Test the judge before you trust it',
      ],
      [
        'ccdvp-online-quality-measurement',
        'ccdvp-d5',
        'Online Quality Measurement',
        'Measure if live answers are good and get better',
      ],
      [
        'ccdvp-cost-architecture-at-scale',
        'ccdvp-d6',
        'Cost Architecture at Scale',
        'Forecast the bill and choose what lowers it',
      ],
      [
        'ccdvp-latency-engineering',
        'ccdvp-d6',
        'Latency Engineering',
        'Make the wait shorter where people feel it',
      ],
      [
        'ccdvp-runtime-guardrail-systems',
        'ccdvp-d7',
        'Runtime Guardrail Systems',
        'Choose guards that fit the harm',
      ],
      [
        'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
        'ccdvp-d7',
        'Threat Defense and Adversarial Testing for Agentic Systems',
        'Attack your own agent and close the ways in',
      ],
      [
        'ccdvp-identity-secrets-and-audit-at-scale',
        'ccdvp-d7',
        'Identity, Secrets, and Audit at Scale',
        'Give each agent an identity, few rights and a record',
      ],
      [
        'ccdvp-parallel-agent-orchestration-for-engineering-work',
        'ccdvp-d8',
        'Parallel Agent Orchestration for Engineering Work',
        'Split a big change over many coding agents',
      ],
      [
        'ccdvp-verification-and-ai-code-review-operations',
        'ccdvp-d8',
        'Verification and AI Code Review Operations',
        'Let an AI reviewer check changes, and test the reviewer',
      ],
      [
        'ccdvp-unattended-and-event-driven-agent-operations',
        'ccdvp-d8',
        'Unattended and Event-Driven Agent Operations',
        'Leave an agent alone and plan who is called',
      ],
      [
        'ccdvp-organization-wide-coding-agent-configuration',
        'ccdvp-d8',
        'Organization-Wide Coding Agent Configuration',
        'Set rules and shared tools for every developer',
      ],
    ],
    topics: [
      {
        id: 'ccdvp-monitoring',
        ticket: 276,
        domainId: 'ccdvp-d3',
        title: 'Watching a live app',
        skills: [
          'ccdvp-telemetry-and-instrumentation',
          'ccdvp-production-monitoring-and-alerting',
          'ccdvp-trace-analysis-at-scale',
        ],
      },
      {
        id: 'ccdvp-evaluation',
        ticket: 277,
        domainId: 'ccdvp-d5',
        title: 'Proving that answers are good',
        skills: [
          'ccdvp-evaluation-system-design',
          'ccdvp-llm-as-judge-engineering',
          'ccdvp-online-quality-measurement',
        ],
      },
      {
        id: 'ccdvp-reliability',
        ticket: 278,
        domainId: 'ccdvp-d2',
        title: 'Staying up when something breaks',
        skills: [
          'ccdvp-reliability-engineering-for-claude-services',
          'ccdvp-scale-and-throughput-management',
          'ccdvp-production-mcp-and-change-management',
        ],
      },
      {
        id: 'ccdvp-releases-and-search',
        ticket: 279,
        domainId: 'ccdvp-d2',
        title: 'New versions and answers from your documents',
        skills: [
          'ccdvp-production-mcp-and-change-management',
          'ccdvp-retrieval-and-knowledge-grounding-at-scale',
          'ccdvp-evaluation-system-design',
          'ccdvp-online-quality-measurement',
        ],
      },
      {
        id: 'ccdvp-agent-teams',
        ticket: 280,
        domainId: 'ccdvp-d1',
        title: 'Running a team of agents',
        skills: [
          'ccdvp-multi-agent-orchestration',
          'ccdvp-architecture-selection-at-scale',
        ],
      },
      {
        id: 'ccdvp-long-runs',
        ticket: 281,
        domainId: 'ccdvp-d1',
        title: 'Agents that run for days',
        skills: [
          'ccdvp-durable-execution-and-state-management',
          'ccdvp-context-and-memory-architecture',
        ],
      },
      {
        id: 'ccdvp-incidents',
        ticket: 286,
        domainId: 'ccdvp-d4',
        title: 'Finding the cause and ending an incident',
        skills: [
          'ccdvp-complex-failure-diagnosis',
          'ccdvp-incident-response-and-learning-loops',
        ],
      },
      {
        id: 'ccdvp-cost-and-speed',
        ticket: 287,
        domainId: 'ccdvp-d6',
        title: 'Cost and speed for many customers',
        skills: [
          'ccdvp-scale-and-throughput-management',
          'ccdvp-cost-architecture-at-scale',
          'ccdvp-latency-engineering',
        ],
      },
      {
        id: 'ccdvp-security',
        ticket: 288,
        domainId: 'ccdvp-d7',
        title: 'Defending a live agent',
        skills: [
          'ccdvp-runtime-guardrail-systems',
          'ccdvp-threat-defense-and-adversarial-testing-for-agentic-systems',
          'ccdvp-identity-secrets-and-audit-at-scale',
        ],
      },
      {
        id: 'ccdvp-coding-fleets',
        ticket: 289,
        domainId: 'ccdvp-d8',
        title: 'Many coding agents, one codebase',
        skills: [
          'ccdvp-parallel-agent-orchestration-for-engineering-work',
          'ccdvp-verification-and-ai-code-review-operations',
        ],
      },
      {
        id: 'ccdvp-unattended-and-company',
        ticket: 290,
        domainId: 'ccdvp-d8',
        title: 'Agents alone at night, rules for everybody',
        skills: [
          'ccdvp-architecture-selection-at-scale',
          'ccdvp-unattended-and-event-driven-agent-operations',
          'ccdvp-organization-wide-coding-agent-configuration',
        ],
      },
    ],
  },
];
