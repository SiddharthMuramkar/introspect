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

export interface CourseExclusionItem {
  id: string;
  category: 'exam_guide_sec17' | 'app_v1_scope';
  title: string;
  reference: string;
  summary: string;
}

export const CCAR_F_EXAM_FORMAT = {
  examName: 'Claude Certified Architect – Foundations',
  examCode: 'CCA-F',
  examReferenceCode: 'CCAR-F',
  examGuideVersion: '1.2',
  scoredQuestions: 60,
  scenariosPerExam: 4,
  totalScenarioArchetypes: 6,
  questionsPerScenario: 15,
  timeLimitMinutes: 120,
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

export function getTopicTestSplitLabel(
  formRole: 'mid_topic' | 'end_of_topic',
  totalTestsInTopic: number
): 'Mid' | 'End' | null {
  if (formRole === 'mid_topic') return 'Mid';
  if (formRole === 'end_of_topic' && totalTestsInTopic > 1) return 'End';
  return null;
}

export const CCAR_F_SECTION_17_EXCLUSIONS: readonly CourseExclusionItem[] = [
  {
    id: 'sec17_third_party_cloud_hosts',
    category: 'exam_guide_sec17',
    title: 'Third-party cloud hosts (Amazon Bedrock, Google Vertex AI, Microsoft Foundry)',
    reference: 'Exam guide §17',
    summary:
      'Cloud-provider IAM, VPC networking, region quotas, and deployment configuration for Bedrock, Vertex AI, and Microsoft Foundry / Azure are excluded from the exam.',
  },
  {
    id: 'sec17_enterprise_admin_sso_oauth',
    category: 'exam_guide_sec17',
    title: 'Enterprise administration, SSO/SAML/SCIM & OAuth server implementation',
    reference: 'Exam guide §17',
    summary:
      'Organization RBAC, SAML/SSO, SCIM directory sync, OAuth server flows, and billing or rate-limit arithmetic are out of scope for both the exam and this course.',
  },
  {
    id: 'sec17_voice_vision_computer_use',
    category: 'exam_guide_sec17',
    title: 'Voice features, vision/multimodal uploads & GUI computer use',
    reference: 'Exam guide §17',
    summary:
      'Voice dictation/real-time audio tutoring, image or PDF pixel vision pipelines, Files API multimodal uploads, and GUI computer-use coordinates are excluded.',
  },
  {
    id: 'sec17_streaming_embeddings_finetuning_mcp_hosting',
    category: 'exam_guide_sec17',
    title: 'Streaming/SSE protocols, embeddings, vector databases, fine-tuning & remote MCP hosting',
    reference: 'Exam guide §17',
    summary:
      'Low-level Messages API SSE chunk framing, custom embedding models, vector database tuning, model fine-tuning, and production remote MCP server hosting infrastructure are excluded.',
  },
  {
    id: 'scope_ccar_p_and_non_v1',
    category: 'app_v1_scope',
    title: 'CCAR-P certification, billing/subscriptions & live container sandboxes',
    reference: 'Out of scope',
    summary:
      'Claude Certified Architect – Professional (CCAR-P), paid subscriptions, live CLI/container execution sandboxes, and invasive webcam proctoring are excluded from this course.',
  },
] as const;

export const CPN_AND_PEARSON_VUE_LOGISTICS = {
  cpnEligibility: {
    heading: 'Claude Partner Network (CPN) eligibility',
    details:
      'Official CCAR-F exam access and certification vouchers are governed by Anthropic’s Claude Partner Network (CPN) eligibility program for participating partner engineers and architects. Verify your organization’s active CPN standing and voucher eligibility before scheduling.',
  },
  pearsonVueDelivery: {
    heading: 'Pearson VUE delivery options',
    details:
      'Anthropic administers the 120-minute CCAR-F exam through Pearson VUE via either online proctoring (OnVUE, requiring a private workspace, webcam, microphone, and pre-exam system test) or an authorized in-person Pearson VUE test center. Valid government-issued photo ID is required at check-in.',
  },
  registrationAndRetakes: {
    heading: 'Registration, fees & retake basics',
    details:
      'Exam registration fees are non-refundable once an appointment is taken, missed, or canceled inside Pearson VUE’s cutoff window. If you do not pass, retake attempts require observing Anthropic’s retake waiting period and paying a separate registration fee per sitting.',
  },
} as const;
