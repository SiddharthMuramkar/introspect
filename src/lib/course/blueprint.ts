import { EXAM_DOMAIN_PLAIN_LINES, type ExamDomainId } from '@/lib/course/learner-copy';

export interface CanonicalExamDomainBlueprint {
  domainId: ExamDomainId;
  code: 'D1' | 'D2' | 'D3' | 'D4' | 'D5';
  title: string;
  plainLine: string;
  weightPercent: number;
  displayOrder: number;
  taskStatementRange: string;
  plannedTopicCount: number;
  mockItemTarget: number;
  v12Additions: readonly string[];
}

export type CanonicalExamDomain = CanonicalExamDomainBlueprint;

export interface CanonicalMockExamBlueprint {
  formId: string;
  stableFormId: string;
  title: string;
  timeLimitSeconds: number;
  scenarioCount: number;
  itemCount: number;
  displayOrder: number;
  description: string;
}

export interface CanonicalExamTopicBlueprint {
  topicId: string;
  domainId: ExamDomainId;
  title: string;
  displayOrder: number;
}

export interface CourseExclusionItem {
  id: string;
  category: 'exam_guide_sec17' | 'app_v1_scope';
  title: string;
  reference: string;
  summary: string;
}

export const CCAR_F_EXAM_FORMAT = {
  examName: 'Claude Certified Architect – Foundations',
  examCode: 'CCAR-F',
  examReferenceCode: 'CCAR-F',
  examGuideVersion: '1.2',
  scoredQuestions: 60,
  scenariosPerExam: 4,
  totalScenarioArchetypes: 6,
  questionsPerScenario: 15,
  timeLimitMinutes: 120,
  seatTimeMinutes: 135,
  feeUsd: 125,
  validityMonths: 12,
  totalDomains: 5,
  totalTaskStatements: 30,
  totalTopics: 19,
  totalLessons: 38,
  totalTopicTests: 22,
  totalMockExams: 4,
  anthropicScaledPassingScore: '720/1000',
  introspectMasteryPercent: 80,
  introspectNeedsReviewPercent: 65,
} as const;

export const CANONICAL_EXAM_DOMAINS: readonly CanonicalExamDomainBlueprint[] = [
  {
    domainId: 'd1',
    code: 'D1',
    title: 'Agentic Architecture & Orchestration',
    plainLine: EXAM_DOMAIN_PLAIN_LINES.d1,
    weightPercent: 27,
    displayOrder: 1,
    taskStatementRange: '1.1–1.7',
    plannedTopicCount: 4,
    mockItemTarget: 16,
    v12Additions: [],
  },
  {
    domainId: 'd2',
    code: 'D2',
    title: 'Tool Design & MCP Integration',
    plainLine: EXAM_DOMAIN_PLAIN_LINES.d2,
    weightPercent: 18,
    displayOrder: 2,
    taskStatementRange: '2.1–2.5',
    plannedTopicCount: 4,
    mockItemTarget: 11,
    v12Additions: [],
  },
  {
    domainId: 'd3',
    code: 'D3',
    title: 'Claude Code Configuration & Workflows',
    plainLine: EXAM_DOMAIN_PLAIN_LINES.d3,
    weightPercent: 20,
    displayOrder: 3,
    taskStatementRange: '3.1–3.6',
    plannedTopicCount: 4,
    mockItemTarget: 12,
    v12Additions: ['3.1', '3.6'],
  },
  {
    domainId: 'd4',
    code: 'D4',
    title: 'Prompt Engineering & Structured Output',
    plainLine: EXAM_DOMAIN_PLAIN_LINES.d4,
    weightPercent: 20,
    displayOrder: 4,
    taskStatementRange: '4.1–4.6',
    plannedTopicCount: 4,
    mockItemTarget: 12,
    v12Additions: [],
  },
  {
    domainId: 'd5',
    code: 'D5',
    title: 'Context Management & Reliability',
    plainLine: EXAM_DOMAIN_PLAIN_LINES.d5,
    weightPercent: 15,
    displayOrder: 5,
    taskStatementRange: '5.1–5.6',
    plannedTopicCount: 3,
    mockItemTarget: 9,
    v12Additions: ['5.1'],
  },
] as const;

export const CANONICAL_MOCK_EXAMS: readonly CanonicalMockExamBlueprint[] = [
  {
    formId: 'mock-exam-1',
    stableFormId: 'mock-exam-1',
    title: 'Mock exam 1',
    timeLimitSeconds: 7200,
    scenarioCount: 4,
    itemCount: 60,
    displayOrder: 1,
    description:
      'Optional baseline or full-length timed mock exam across 4 enterprise scenarios.',
  },
  {
    formId: 'mock-exam-2',
    stableFormId: 'mock-exam-2',
    title: 'Mock exam 2',
    timeLimitSeconds: 7200,
    scenarioCount: 4,
    itemCount: 60,
    displayOrder: 2,
    description: 'Original 60-question, 120-minute mock exam without the Tutor across 4 enterprise scenarios.',
  },
  {
    formId: 'mock-exam-3',
    stableFormId: 'mock-exam-3',
    title: 'Mock exam 3',
    timeLimitSeconds: 7200,
    scenarioCount: 4,
    itemCount: 60,
    displayOrder: 3,
    description: 'Original 60-question, 120-minute mock exam without the Tutor covering all 5 exam areas.',
  },
  {
    formId: 'mock-exam-4',
    stableFormId: 'mock-exam-4',
    title: 'Mock exam 4',
    timeLimitSeconds: 7200,
    scenarioCount: 4,
    itemCount: 60,
    displayOrder: 4,
    description: 'Final full-length mock exam without the Tutor covering all 30 exam objectives.',
  },
] as const;

export const CANONICAL_EXAM_TOPICS: readonly CanonicalExamTopicBlueprint[] = [
  { topicId: 'topic-1-1', domainId: 'd1', title: 'How agents loop', displayOrder: 1 },
  { topicId: 'topic-1-2', domainId: 'd1', title: 'Teams of agents', displayOrder: 2 },
  { topicId: 'topic-1-3', domainId: 'd1', title: "Rules an agent can't skip", displayOrder: 3 },
  {
    topicId: 'topic-1-4',
    domainId: 'd1',
    title: 'Splitting up work and picking it up later',
    displayOrder: 4,
  },
  { topicId: 'topic-2-1', domainId: 'd2', title: 'Designing tools', displayOrder: 5 },
  { topicId: 'topic-2-2', domainId: 'd2', title: 'Tool errors', displayOrder: 6 },
  { topicId: 'topic-2-3', domainId: 'd2', title: 'Connecting MCP servers', displayOrder: 7 },
  {
    topicId: 'topic-2-4',
    domainId: 'd2',
    title: "Claude Code's built-in tools",
    displayOrder: 8,
  },
  {
    topicId: 'topic-3-1',
    domainId: 'd3',
    title: 'CLAUDE.md, rules and settings',
    displayOrder: 9,
  },
  { topicId: 'topic-3-2', domainId: 'd3', title: 'Slash commands and skills', displayOrder: 10 },
  { topicId: 'topic-3-3', domainId: 'd3', title: 'Planning and refining', displayOrder: 11 },
  { topicId: 'topic-3-4', domainId: 'd3', title: 'Claude Code in CI', displayOrder: 12 },
  {
    topicId: 'topic-4-1',
    domainId: 'd4',
    title: 'Clear instructions and examples',
    displayOrder: 13,
  },
  { topicId: 'topic-4-2', domainId: 'd4', title: 'Reliable structured output', displayOrder: 14 },
  { topicId: 'topic-4-3', domainId: 'd4', title: 'Batch processing', displayOrder: 15 },
  { topicId: 'topic-4-4', domainId: 'd4', title: 'Independent review', displayOrder: 16 },
  { topicId: 'topic-5-1', domainId: 'd5', title: 'Managing context', displayOrder: 17 },
  {
    topicId: 'topic-5-2',
    domainId: 'd5',
    title: 'Asking for help and handling failure',
    displayOrder: 18,
  },
  { topicId: 'topic-5-3', domainId: 'd5', title: 'Confidence and sources', displayOrder: 19 },
] as const;

export const CCAR_F_SECTION_17_EXCLUSIONS: readonly CourseExclusionItem[] = [
  {
    id: 'sec17_third_party_cloud_hosts',
    category: 'exam_guide_sec17',
    title: 'Third-party cloud hosts (Amazon Bedrock, Google Vertex AI, Microsoft Foundry)',
    reference: 'Not on the exam',
    summary:
      'Cloud-provider IAM, VPC networking, region quotas, and deployment configuration for Amazon Bedrock, Google Vertex AI, and Microsoft Foundry / Azure are excluded from the exam.',
  },
  {
    id: 'sec17_api_auth_billing_admin',
    category: 'exam_guide_sec17',
    title: 'API auth, billing, quotas, rate limits & enterprise admin (SSO/SAML/SCIM, OAuth)',
    reference: 'Not on the exam',
    summary:
      'Claude API authentication, API key rotation, account management, billing, API pricing calculations, rate limiting, quotas, organization RBAC, SSO/SAML/SCIM directory sync, and OAuth server implementation are out of scope.',
  },
  {
    id: 'sec17_model_internals_training_benchmarks',
    category: 'exam_guide_sec17',
    title: 'Model internals, fine-tuning, safety training & benchmarking',
    reference: 'Not on the exam',
    summary:
      "Fine-tuning and custom model training, Claude's internal architecture, training process, model weights, Constitutional AI, RLHF, safety training methodologies, and performance benchmarking or model comparison metrics are excluded.",
  },
  {
    id: 'sec17_voice_vision_computer_use',
    category: 'exam_guide_sec17',
    title: 'Vision/image analysis, GUI computer use & voice features',
    reference: 'Not on the exam',
    summary:
      'Computer use (GUI computer use coordinates), vision and image analysis pipelines, Files API multimodal uploads, and voice features or real-time audio are excluded.',
  },
  {
    id: 'sec17_streaming_caching_tokens_embeddings',
    category: 'exam_guide_sec17',
    title: 'Streaming/SSE, prompt caching internals, tokenization, embeddings & vector databases',
    reference: 'Not on the exam',
    summary:
      'Streaming API / SSE chunk framing, prompt caching implementation details (beyond knowing it exists), token counting algorithms or tokenization specifics, embedding models, and vector databases are excluded.',
  },
  {
    id: 'sec17_frameworks_and_mcp_hosting',
    category: 'exam_guide_sec17',
    title: 'Language/framework implementation details & deploying/hosting MCP servers',
    reference: 'Not on the exam',
    summary:
      'Detailed implementation of specific programming languages or frameworks (beyond tool and schema configuration) and deploying or hosting MCP servers in production are excluded.',
  },
  {
    id: 'scope_ccar_p_and_non_v1',
    category: 'app_v1_scope',
    title: 'CCAR-P certification, billing/subscriptions & live container sandboxes',
    reference: 'Not in this course',
    summary:
      'Claude Certified Architect – Professional (CCAR-P), paid subscriptions, live CLI/container execution sandboxes, and invasive webcam proctoring are excluded from this course.',
  },
] as const;

export const CPN_AND_PEARSON_VUE_LOGISTICS = {
  cpnEligibility: {
    heading: 'Claude Partner Network eligibility',
    details:
      'Exam registration is open to people who work at an organization in the Claude Partner Network, using a work email on a recognized partner domain. Personal email addresses do not work; unrecognized partner domains take 7–10 business days via partner-support@anthropic.com. Candidates must be 18 or older with valid government-issued photo ID. Anyone can take this course, and non-partners can also study on public Claude Academy.',
  },
  registrationAndSso: {
    heading: 'Registration and Partner Academy SSO',
    details:
      'Effective November 12, 2026, sign in to Anthropic Partner Academy with your company email, choose Register, confirm your exam profile name (it must match your government-issued photo ID and can be edited once per year), and continue via SSO directly into Pearson VUE—no separate Pearson VUE username or password is needed—to schedule and pay at Pearson checkout.',
  },
  feesAndDiscounts: {
    heading: 'Exam fee and partner discounts',
    details:
      'Claude Certified Architect – Foundations costs $125 USD before partner-tier discounts. Select, Preferred, and Global Premier tiers receive 50% off (Global Premier receives 100% off through December 31, 2026). Registered and Certified tiers pay full price.',
  },
  pearsonVueDelivery: {
    heading: 'Pearson VUE delivery, score and validity',
    details:
      'Anthropic delivers the exam through Pearson VUE via either online proctoring (OnVUE, requiring a private workspace, webcam, microphone, and pre-exam system test) or an authorized in-person test center. It has 60 multiple-choice questions across 4 scenarios in 120 minutes (plan about 135 minutes total seat time). Scores use a 100–1,000 scale with 720 out of 1000 to pass. Passing issues a Credly digital badge valid for 12 months. The exam is available in English and Japanese only. It is closed book: no notes, documentation, translation tools, or AI assistants are allowed. If English is your second language, you can request a time extension through Pearson VUE before scheduling (processing takes 3 to 5 business days; extra time cannot be added to an already-scheduled exam).',
  },
  registrationAndRetakes: {
    heading: 'Rescheduling, cancellations and retakes',
    details:
      'You can reschedule or cancel an in-person test center appointment up to 48 hours before it starts, or an online proctored (OnVUE) appointment up to 1 hour before it starts. Canceling on time starts an automatic refund (7–10 business days); late changes, late cancellations, or no-shows forfeit the exam fee. Retake waiting periods are 14 days after the 1st failed attempt, 30 days after the 2nd, and 90 days after the 3rd, with a maximum of 4 attempts in any rolling 12-month period and a separate exam fee per attempt.',
  },
} as const;

export const ANTHROPIC_LOGISTICS_CHECKED_ON = 'December 27, 2026' as const;

export const ANTHROPIC_CERTIFICATION_LINKS = [
  {
    label: 'Eligibility',
    href: 'https://anthropic-partners.skilljar.com/page/certification-eligibility',
  },
  {
    label: 'Certification FAQ',
    href: 'https://anthropic-partners.skilljar.com/page/faq-certifications',
  },
  {
    label: 'Pearson VUE',
    href: 'https://www.pearsonvue.com/anthropic',
  },
] as const;
