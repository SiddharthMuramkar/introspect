import type { PoolClient } from 'pg';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import {
  getExamContract,
  hasExamContract,
  listRegisteredGuideDocSlugs,
  resolveHomeGuideMetadata,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import { isAllowedIndexedCorpusUrl } from '@/lib/content/exam-url-policy';
import {
  computeItemContentSha256,
  computeLessonBundleSha256,
  computeReleaseManifestHash,
  computeWidgetAssetSha256,
} from '@/lib/content/hash';
import {
  buildLoadedSharedLessonCopy,
  computeScenarioContentSha256,
  type LoadedContentRelease,
  type LoadedLessonBundle,
} from '@/lib/content/loader';
import {
  computeSharedLessonApprovalSha256,
  isGuideSectionKey,
  normalizeSharedLessonExamAnswersMap,
  reconstructSharedLessonEntryFromRow,
  validateSharedLessonExamAnswerCoverage,
  type NormalizedSharedLessonEntry,
} from '@/lib/content/shared-lessons';
import { assertNoSecretFields } from '@/lib/content/projections';
import {
  CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS,
  hasValidAdjudication,
  type AdjudicationRecordDocument,
  type BlindSolveRecordDocument,
  type ContentApprovalDocument,
  type ExamWordEntryDocument,
  type GuideDifferenceEntryDocument,
  type LessonDocument,
  type MockExamItemDocument,
  type MockScenarioDocument,
  type ResolvedMockExamDocument,
  type SourceRefInput,
  type SyllabusDocument,
  type TeachingStepRef,
  type TopicTestDocument,
  type TopicTestItemDocument,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import { listAuthoredTutorRefs, type AuthoredTutorRef } from '@/lib/content/authored-tutor-refs';
import {
  EXAM_GUIDE_DOC_SLUG,
  MAX_SOURCE_CHARACTERS,
  selectStepSources,
  summarizeStepSources,
  type StepSourceIndex,
  type StepSourceSummary,
} from '@/lib/content/step-sources';
import {
  fetchCoreLessonSources,
  resolvePineconeNamespace,
  searchDocs,
  selectPreloadChunks,
  type PineconeSearchTransport,
  type RetrievedChunk,
  type SourceRef,
} from '@/lib/pinecone/client';
import { detectOutOfScopeSubtree } from '@/lib/pinecone/corpus-manifest';
import { runRetrievalEval } from '@/lib/pinecone/eval';
import type { GoldenRetrievalQuery } from '@/lib/pinecone/golden-queries';
import { getPineconeAdapter, type PineconeTestAdapter } from '@/lib/testing/adapters';
import {
  computeSampleFingerprintsReleaseBinding,
  validateCanonicalSampleFingerprints,
  type SampleFingerprintScanSet,
  type SampleQuestionFingerprint,
} from './fingerprints';
import type { QaFinding, ReleaseGatesReport, ReleaseProfile } from './types';
import { runDraftPrQaOnLoadedRelease } from './validator';

export function resolveExamContractForRelease(
  loaded: LoadedContentRelease,
  examContractOverride?: ExamContract
): { examCode: ExamCode; guideVersion: string; contract: ExamContract | null } {
  const examCode = normalizeExamCode(loaded.syllabus.exam_code);
  const guideVersion = loaded.syllabus.exam_guide_version.trim();
  if (
    examContractOverride &&
    examContractOverride.examCode === examCode &&
    examContractOverride.guideVersion === guideVersion
  ) {
    return { examCode, guideVersion, contract: examContractOverride };
  }
  if (hasExamContract(examCode, guideVersion)) {
    return { examCode, guideVersion, contract: getExamContract(examCode, guideVersion) };
  }
  return { examCode, guideVersion, contract: null };
}

export function resolveGuideDocSlugForRelease(
  loaded: LoadedContentRelease,
  examContractOverride?: ExamContract
): string {
  try {
    const { examCode, guideVersion, contract } = resolveExamContractForRelease(
      loaded,
      examContractOverride
    );
    if (contract) return contract.guide.docSlug;
    if (examCode === 'ccar-f') return EXAM_GUIDE_DOC_SLUG;
    return `exam-guide/${examCode}-v${guideVersion}`;
  } catch {
    return EXAM_GUIDE_DOC_SLUG;
  }
}

export function getSampleFingerprintRequirementsForRelease(
  loaded: LoadedContentRelease,
  examContractOverride?: ExamContract
): { requiredCount: number | null; label: string; hasContract: boolean } {
  try {
    const { examCode, guideVersion, contract } = resolveExamContractForRelease(
      loaded,
      examContractOverride
    );
    const label =
      examCode === 'ccar-f'
        ? 'Exam Guide v1.2'
        : `${examCode} Exam Guide v${guideVersion}`;
    if (!contract) {
      return { requiredCount: null, label, hasContract: false };
    }
    return {
      requiredCount: contract.sampleFingerprintCount,
      label,
      hasContract: true,
    };
  } catch {
    return {
      requiredCount: null,
      label: `${loaded.syllabus.exam_code} Exam Guide v${loaded.syllabus.exam_guide_version}`,
      hasContract: false,
    };
  }
}

export const FULL_COURSE_INVENTORY_CONTRACT = {
  examDomains: 5,
  domainWeights: {
    d1: 27,
    d2: 18,
    d3: 20,
    d4: 20,
    d5: 15,
  } as Record<string, number>,
  topics: 19,
  lessons: 38,
  topicTests: 22,
  topicTestItems: 162,
  requiredMidEndSplitTopicIds: ['topic-1-2', 'topic-3-1', 'topic-4-2'] as const,
  mockExams: 4,
  scenariosPerMock: 4,
  itemsPerScenario: 15,
  mockExamItemsTotal: 240,
  mockDomainSplit: {
    d1: 16,
    d2: 11,
    d3: 12,
    d4: 12,
    d5: 9,
  } as Record<string, number>,
  requiredV12AdditionsPerMock: ['3.1', '3.6', '5.1'] as const,
} as const;

const CONCEPTUAL_IMPLEMENTATION_SYNTAX_RE =
  /\b(?:cache_control|cache_creation_input_tokens|cache_read_input_tokens|anthropic-beta\s*:\s*prompt-caching|type\s*:\s*["']ephemeral["'])\b/i;

export class ReleaseGateError extends Error {
  readonly report: ReleaseGatesReport;

  constructor(report: ReleaseGatesReport) {
    const summaryLines = report.blockers
      .slice(0, 15)
      .map((b) => `- [${b.code}]${b.targetId ? ` (${b.targetType}:${b.targetId})` : ''}: ${b.message}`);
    const extra =
      report.blockers.length > 15 ? `\n... and ${report.blockers.length - 15} more blocker(s)` : '';
    super(
      `Release gates failed (${report.blockers.length} blocker(s)) for namespace "${report.namespace}":\n${summaryLines.join('\n')}${extra}`
    );
    this.name = 'ReleaseGateError';
    this.report = report;
  }
}

export interface ItemHashFidelity {
  slot_id_explicit_null?: boolean;
  supersedes_confirmed_at_raw?: string;
  omitted_flaw_option_ids?: string[];
  teaching_steps_present?: boolean;
}

export interface PersistedSampleFingerprintsBinding {
  checkedCount: number;
  digestSha256: string | null;
  boundManifestHash: string | null;
  bindingSha256: string | null;
}

export interface EvaluateReleaseGatesOptions {
  loaded: LoadedContentRelease;
  namespace: string;
  releaseProfile: ReleaseProfile;
  publicDir?: string;
  privateDir?: string;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  /** Human-readable guide label for `sampleFingerprints` (own exam's file). */
  ownSampleGuideLabel?: string;
  /**
   * Additional cross-guide sample fingerprint sets scanned in Draft PR QA (e.g., sibling
   * `fingerprints/exam-guide-*-samples` files under `--private-dir` or injected test sets).
   * Never mixed into Gate 0 exact-count validation or release binding digests.
   */
  additionalSampleFingerprintSets?: ReadonlyArray<SampleFingerprintScanSet>;
  /**
   * True when `--fingerprints-file` or explicit sample fingerprints were supplied by the caller
   * (used by `hidden_course` Gate 0 to enforce fingerprints even on a Lesson-only course).
   */
  fingerprintsExplicitlySupplied?: boolean;
  /** Optional test-only exam contract override DI (e.g., Scenario-enabled `demo-f` contract). */
  examContractOverride?: ExamContract;
  /** Optional additional blockers injected by caller hooks (e.g., #207 Shared Lesson open check). */
  extraBlockers?: ReadonlyArray<QaFinding>;
  /** Persisted immutable canonical fingerprint release binding metadata (from Postgres on `activate`/`open-course`). */
  persistedSampleFingerprints?: PersistedSampleFingerprintsBinding;
  /** Any persisted items missing server-only `item_keys` rows (detected from Postgres on `activate`). */
  missingItemKeys?: ReadonlyArray<string>;
  /** Detected mismatch between stored `content_releases.manifest_hash` and DB-recomputed manifest hash. */
  manifestHashMismatch?: { stored: string; recomputed: string } | null;
  /**
   * Narrow canonical hash candidates for legacy pre-0016 persisted items whose
   * `items.hash_fidelity_json` is NULL. Post-0016 rows and YAML releases NEVER
   * appear in this map and always use strict single-hash verification.
   */
  legacyPre0016ItemHashCandidates?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Legacy pre-0016 superseded items with `supersedes_notes IS NULL` (diagnostic hint only). */
  legacyPre0016SupersededWithoutNotesItemIds?: ReadonlySet<string>;
  /**
   * True when the persisted release was published before the guessing (#104), teaching-step (#110)
   * and config-rule (#107) checks could block. They then warn, so going back to that release is
   * never blocked by them.
   */
  publishedBeforeContentChecks?: boolean;
  pineconeAdapter?: PineconeTestAdapter;
  pineconeSearchTransport?: PineconeSearchTransport;
  goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
  enforceLatencyGate?: boolean;
  /**
   * The sources of every Step, to check that each has what it needs. Publishing chooses them here
   * and stores them later. Activation reads the stored ones, or returns null for a release from
   * before they existed. Left out, a full Course chooses them and a small fixture has none.
   */
  stepSources?: (index: StepSourceIndex) => Promise<StepSourceSummary[] | null>;
  /** Optional server-side URL allowlist predicate for Gate 3 & `selectStepSources` (#207). */
  isAllowedUrl?: (url: string, docSlug: string) => boolean;
  /** Optional server-side allowed doc slugs override for Gate 3 & `selectStepSources` (#207). */
  allowedDocSlugs?: ReadonlySet<string>;
  /** Optional server-side registered guide docSlugs override for Gate 3 & `checkStepSources` (#207). */
  registeredGuideDocSlugs?: ReadonlySet<string>;
}

function evaluateGate0PrivatePrerequisites(
  loaded: LoadedContentRelease,
  options: {
    releaseProfile: 'full_course' | 'hidden_course';
    sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
    persistedSampleFingerprints?: PersistedSampleFingerprintsBinding;
    missingItemKeys?: ReadonlyArray<string>;
    fingerprintsExplicitlySupplied?: boolean;
    hasContract: boolean;
    requiredFingerprintCount: number | null;
    fingerprintLabel: string;
  }
): { blockers: QaFinding[]; sampleFingerprintsChecked: number } {
  const blockers: QaFinding[] = [];
  const { releaseProfile, hasContract, requiredFingerprintCount, fingerprintLabel } = options;

  // 1. Private graded bank completeness (Topic Tests + Mock Exams + server-only item_keys)
  // In `hidden_course`, relax non-empty Topic-Test / Mock-Exam requirement when graded forms
  // are not yet authored; ALWAYS fail closed on missing server-only `item_keys`.
  if (
    releaseProfile === 'full_course' &&
    (loaded.topicTests.length === 0 || loaded.mockExams.length === 0)
  ) {
    blockers.push({
      code: 'GATE0_MISSING_PRIVATE_GRADED_BANK',
      severity: 'blocker',
      category: 'private_prerequisites',
      targetType: 'course',
      targetId: loaded.syllabus.course_id,
      message: `Full-course release requires private graded bank (Topic Tests=${loaded.topicTests.length}, Mock Exams=${loaded.mockExams.length})`,
    });
  }

  const missingKeys = options.missingItemKeys ?? [];
  if (missingKeys.length > 0) {
    blockers.push({
      code: 'GATE0_MISSING_PRIVATE_GRADED_BANK',
      severity: 'blocker',
      category: 'private_prerequisites',
      targetType: 'course',
      targetId: loaded.syllabus.course_id,
      message: `Persisted release is missing server-only item_keys for ${missingKeys.length} graded item(s)`,
    });
  }

  // 2. Canonical sample fingerprints + immutable release binding
  // Enforced unconditionally in `full_course`, and in `hidden_course` whenever graded items exist
  // or `--fingerprints-file` / explicit fingerprints / persisted binding is supplied.
  const provided = options.sampleFingerprints;
  const persisted = options.persistedSampleFingerprints;
  const hasGradedItems =
    loaded.topicTests.some((tt) => tt.items.length > 0) ||
    loaded.mockExams.some((m) => m.scenarios.some((s) => s.items.length > 0)) ||
    loaded.itemHashes.size > 0;
  const hasPersistedFingerprints = Boolean(
    persisted &&
      (persisted.checkedCount > 0 ||
        persisted.digestSha256 !== null ||
        persisted.bindingSha256 !== null)
  );
  const hasProvidedFingerprints = provided !== undefined && provided.length > 0;
  const shouldCheckFingerprints =
    releaseProfile === 'full_course' ||
    hasGradedItems ||
    Boolean(options.fingerprintsExplicitlySupplied) ||
    hasProvidedFingerprints ||
    hasPersistedFingerprints;

  if (!shouldCheckFingerprints) {
    return { blockers, sampleFingerprintsChecked: 0 };
  }

  if (!hasContract || requiredFingerprintCount === null) {
    blockers.push({
      code: 'GATE0_UNREGISTERED_EXAM_CONTRACT',
      severity: 'blocker',
      category: 'private_prerequisites',
      targetType: 'course',
      targetId: loaded.syllabus.course_id,
      message: `No registered Exam contract for (${loaded.syllabus.exam_code}, ${loaded.syllabus.exam_guide_version}); Gate 0 requires a registered Exam contract`,
    });
    return {
      blockers,
      sampleFingerprintsChecked: provided?.length ?? persisted?.checkedCount ?? 0,
    };
  }

  let checkedCount = 0;

  if (provided !== undefined) {
    const check = validateCanonicalSampleFingerprints(provided, {
      requiredCount: requiredFingerprintCount,
      label: fingerprintLabel,
    });
    checkedCount = check.distinctCount;
    if (!check.ok) {
      for (const errMsg of check.errors) {
        blockers.push({
          code: 'GATE0_MISSING_SAMPLE_FINGERPRINTS',
          severity: 'blocker',
          category: 'private_prerequisites',
          targetType: 'course',
          targetId: loaded.syllabus.course_id,
          message: errMsg,
        });
      }
    } else if (persisted && check.digestSha256) {
      // When activating with an explicit --fingerprints-file, verify it matches the immutable release binding!
      const expectedBinding = computeSampleFingerprintsReleaseBinding(
        loaded.manifestHash,
        check.digestSha256,
        check.distinctCount
      );
      if (
        persisted.digestSha256 !== check.digestSha256 ||
        persisted.boundManifestHash !== loaded.manifestHash ||
        persisted.bindingSha256 !== expectedBinding
      ) {
        blockers.push({
          code: 'GATE0_SAMPLE_FINGERPRINTS_BINDING_MISMATCH',
          severity: 'blocker',
          category: 'private_prerequisites',
          targetType: 'course',
          targetId: loaded.syllabus.course_id,
          message:
            `Provided ${requiredFingerprintCount}-sample fingerprints digest does not match the immutable release binding persisted at publish time`,
        });
      }
    }
  } else if (persisted) {
    checkedCount = persisted.checkedCount;
    if (
      persisted.checkedCount !== requiredFingerprintCount ||
      !persisted.digestSha256 ||
      !/^[a-f0-9]{64}$/.test(persisted.digestSha256)
    ) {
      blockers.push({
        code: 'GATE0_MISSING_SAMPLE_FINGERPRINTS',
        severity: 'blocker',
        category: 'private_prerequisites',
        targetType: 'course',
        targetId: loaded.syllabus.course_id,
        message: `Persisted release lacks verified exact ${requiredFingerprintCount}-fingerprint canonical ${fingerprintLabel} check (recorded count=${persisted.checkedCount})`,
      });
    } else {
      const expectedBinding = computeSampleFingerprintsReleaseBinding(
        loaded.manifestHash,
        persisted.digestSha256,
        persisted.checkedCount
      );
      if (
        persisted.boundManifestHash !== loaded.manifestHash ||
        persisted.bindingSha256 !== expectedBinding
      ) {
        blockers.push({
          code: 'GATE0_SAMPLE_FINGERPRINTS_BINDING_MISMATCH',
          severity: 'blocker',
          category: 'private_prerequisites',
          targetType: 'course',
          targetId: loaded.syllabus.course_id,
          message:
            `Persisted ${requiredFingerprintCount}-sample fingerprints release binding digest does not match immutable release manifest_hash`,
        });
      }
    }
  } else {
    blockers.push({
      code: 'GATE0_MISSING_SAMPLE_FINGERPRINTS',
      severity: 'blocker',
      category: 'private_prerequisites',
      targetType: 'course',
      targetId: loaded.syllabus.course_id,
      message: `Full-course release requires exactly ${requiredFingerprintCount} distinct canonical ${fingerprintLabel} sample fingerprints`,
    });
  }

  return { blockers, sampleFingerprintsChecked: checkedCount };
}

function evaluateGate1FromExamContract(
  loaded: LoadedContentRelease,
  contract: ExamContract
): QaFinding[] {
  const blockers: QaFinding[] = [];

  if (!contract.mockShape.scenariosEnabled) {
    blockers.push({
      code: 'GATE1_UNSUPPORTED_FLAT_MOCK_CONTRACT',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      targetId: loaded.syllabus.course_id,
      message: `Exam contract (${contract.examCode}, ${contract.guideVersion}) uses flat Mock Exams (scenariosEnabled=false), which are not yet supported for full_course / open-course before #213`,
    });
    return blockers;
  }

  if (loaded.syllabus.syllabus_scope !== 'full') {
    blockers.push({
      code: 'GATE1_SUBSET_SYLLABUS_FORBIDDEN',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      targetId: loaded.syllabus.course_id,
      message: `Full-course release requires syllabus_scope: "full", got "${loaded.syllabus.syllabus_scope}"`,
    });
  }

  // Exam Domains & exact weights
  if (loaded.syllabus.exam_domains.length !== contract.inventory.examDomains) {
    blockers.push({
      code: 'GATE1_DOMAIN_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      message: `Expected exactly ${contract.inventory.examDomains} Exam Domains, got ${loaded.syllabus.exam_domains.length}`,
    });
  }
  for (const domain of contract.examDomains) {
    const found = loaded.syllabus.exam_domains.find((d) => d.domain_id === domain.domainId);
    if (!found) {
      blockers.push({
        code: 'GATE1_MISSING_DOMAIN',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'syllabus',
        targetId: domain.domainId,
        message: `Missing required Exam Domain "${domain.domainId}" (weight ${domain.weightPercent}%)`,
      });
    } else if (found.weight_percent !== domain.weightPercent) {
      blockers.push({
        code: 'GATE1_DOMAIN_WEIGHT_MISMATCH',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'syllabus',
        targetId: domain.domainId,
        message: `Exam Domain "${domain.domainId}" weight must be ${domain.weightPercent}%, got ${found.weight_percent}%`,
      });
    }
  }

  // Topics & Lessons
  if (loaded.syllabus.topics.length !== contract.inventory.topics) {
    blockers.push({
      code: 'GATE1_TOPIC_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      message: `Expected exactly ${contract.inventory.topics} Topics, got ${loaded.syllabus.topics.length}`,
    });
  }
  if (loaded.lessons.length !== contract.inventory.lessons) {
    blockers.push({
      code: 'GATE1_LESSON_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${contract.inventory.lessons} Lessons, got ${loaded.lessons.length}`,
    });
  }

  // Topic Tests & active items
  if (loaded.topicTests.length !== contract.inventory.topicTests) {
    blockers.push({
      code: 'GATE1_TOPIC_TEST_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${contract.inventory.topicTests} Topic Tests, got ${loaded.topicTests.length}`,
    });
  }
  const activeTopicTestItems = loaded.topicTests.flatMap((tt) =>
    tt.items.filter((i) => i.status === 'active')
  );
  if (activeTopicTestItems.length !== contract.inventory.topicTestItems) {
    blockers.push({
      code: 'GATE1_TOPIC_TEST_ITEM_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${contract.inventory.topicTestItems} active Topic Test items, got ${activeTopicTestItems.length}`,
    });
  }

  for (const splitTopicId of contract.inventory.requiredMidEndSplitTopicIds) {
    const testsForTopic = loaded.topicTests.filter((tt) => tt.topic_id === splitTopicId);
    const hasMid = testsForTopic.some((tt) => tt.form_role === 'mid_topic');
    const hasEnd = testsForTopic.some((tt) => tt.form_role === 'end_of_topic');
    if (!hasMid || !hasEnd) {
      blockers.push({
        code: 'GATE1_MISSING_MID_END_TOPIC_TEST_SPLIT',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'topic_test',
        targetId: splitTopicId,
        message: `Topic "${splitTopicId}" requires both mid_topic and end_of_topic Topic Tests (hasMid=${hasMid}, hasEnd=${hasEnd})`,
      });
    }
  }

  const lessonCountByTopic = new Map<string, number>();
  for (const bundle of loaded.lessons) {
    const effectiveTopicId = bundle.sharedCopy?.entry.topic_id ?? bundle.lesson.topic_id;
    lessonCountByTopic.set(
      effectiveTopicId,
      (lessonCountByTopic.get(effectiveTopicId) ?? 0) + 1
    );
  }
  const endTestCountByTopic = new Map<string, number>();
  const allowedSplitTopics = new Set<string>(contract.inventory.requiredMidEndSplitTopicIds);
  for (const tt of loaded.topicTests) {
    if (tt.form_role === 'end_of_topic') {
      endTestCountByTopic.set(tt.topic_id, (endTestCountByTopic.get(tt.topic_id) ?? 0) + 1);
    } else if (tt.form_role === 'mid_topic' && !allowedSplitTopics.has(tt.topic_id)) {
      blockers.push({
        code: 'GATE1_UNEXPECTED_MID_TOPIC_TEST',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'topic_test',
        targetId: tt.form_id,
        message: `Topic Test "${tt.form_id}" declares form_role="mid_topic" on Topic "${tt.topic_id}", which is not in requiredMidEndSplitTopicIds`,
      });
    }
  }
  for (const topic of loaded.syllabus.topics) {
    if ((lessonCountByTopic.get(topic.topic_id) ?? 0) < 1) {
      blockers.push({
        code: 'GATE1_TOPIC_MISSING_LESSON',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'course',
        targetId: topic.topic_id,
        message: `Topic "${topic.topic_id}" has 0 Lessons (every Topic requires >= 1 Lesson)`,
      });
    }
    if ((endTestCountByTopic.get(topic.topic_id) ?? 0) < 1) {
      blockers.push({
        code: 'GATE1_TOPIC_MISSING_END_TEST',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'topic_test',
        targetId: topic.topic_id,
        message: `Topic "${topic.topic_id}" has 0 end_of_topic Topic Tests (every Topic requires >= 1 end_of_topic Topic Test)`,
      });
    }
  }

  // Scenario-enabled Mock Exams
  if (loaded.mockExams.length !== contract.mockShape.mockExams) {
    blockers.push({
      code: 'GATE1_MOCK_EXAM_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${contract.mockShape.mockExams} Mock Exams, got ${loaded.mockExams.length}`,
    });
  }

  // Map Task Statement IDs to domain IDs via syllabus.task_statements (works for all exams!)
  const domainByTsId = new Map(
    loaded.syllabus.task_statements.map((ts) => [ts.task_statement_id, ts.domain_id] as const)
  );
  const allMockActiveItems: MockExamItemDocument[] = [];
  for (const mock of loaded.mockExams) {
    if (
      contract.mockShape.scenariosPerMock !== null &&
      mock.scenarios.length !== contract.mockShape.scenariosPerMock
    ) {
      blockers.push({
        code: 'GATE1_MOCK_SCENARIO_COUNT_MISMATCH',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'mock_exam',
        targetId: mock.form_id,
        message: `Mock Exam "${mock.form_id}" must have exactly ${contract.mockShape.scenariosPerMock} Scenarios, got ${mock.scenarios.length}`,
      });
    }

    const mockItems: MockExamItemDocument[] = [];
    for (const scen of mock.scenarios) {
      const scenActive = scen.items.filter((i) => i.status === 'active');
      if (
        contract.mockShape.itemsPerScenario !== null &&
        scenActive.length !== contract.mockShape.itemsPerScenario
      ) {
        blockers.push({
          code: 'GATE1_SCENARIO_ITEM_COUNT_MISMATCH',
          severity: 'blocker',
          category: 'release_inventory',
          targetType: 'scenario',
          targetId: scen.scenario_id,
          message: `Scenario "${scen.scenario_id}" in Mock Exam "${mock.form_id}" must have exactly ${contract.mockShape.itemsPerScenario} active items, got ${scenActive.length}`,
        });
      }
      mockItems.push(...scenActive);
    }
    allMockActiveItems.push(...mockItems);

    const domainCounts: Record<string, number> = {};
    for (const domainId of Object.keys(contract.mockShape.domainSplit)) {
      domainCounts[domainId] = 0;
    }
    const tsInMock = new Set<string>();
    for (const item of mockItems) {
      const d = domainByTsId.get(item.primary_task_statement_id);
      if (d && d in domainCounts) {
        domainCounts[d] += 1;
      }
      tsInMock.add(item.primary_task_statement_id);
    }

    const splitMismatches: string[] = [];
    for (const [d, expected] of Object.entries(contract.mockShape.domainSplit)) {
      if (domainCounts[d] !== expected) {
        splitMismatches.push(`${d}=${domainCounts[d]} (expected ${expected})`);
      }
    }
    if (splitMismatches.length > 0) {
      blockers.push({
        code: 'GATE1_MOCK_DOMAIN_SPLIT_MISMATCH',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'mock_exam',
        targetId: mock.form_id,
        message: `Mock Exam "${mock.form_id}" fails exact domain allocation: ${splitMismatches.join(', ')}`,
        detail: { actual: domainCounts, expected: contract.mockShape.domainSplit },
      });
    }

    for (const reqTs of contract.mockShape.requiredTaskStatementsPerMock) {
      if (!tsInMock.has(reqTs)) {
        blockers.push({
          code:
            contract.examCode === 'ccar-f'
              ? 'GATE1_MISSING_V1_2_MOCK_COVERAGE'
              : 'GATE1_MISSING_REQUIRED_MOCK_TASK_STATEMENT',
          severity: 'blocker',
          category: 'release_inventory',
          targetType: 'mock_exam',
          targetId: mock.form_id,
          message: `Mock Exam "${mock.form_id}" is missing required Task Statement "${reqTs}"`,
          detail: { missingTaskStatement: reqTs },
        });
      }
    }
  }

  if (allMockActiveItems.length !== contract.mockShape.totalMockItems) {
    blockers.push({
      code: 'GATE1_MOCK_EXAM_ITEM_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${contract.mockShape.totalMockItems} active Mock Exam items total, got ${allMockActiveItems.length}`,
    });
  }

  // Canonical Task Statements covered across the bank AND across Mock Exams
  const bankCoveredTs = new Set<string>();
  const mockCoveredTs = new Set<string>();
  for (const item of activeTopicTestItems) {
    bankCoveredTs.add(item.primary_task_statement_id);
  }
  for (const item of allMockActiveItems) {
    bankCoveredTs.add(item.primary_task_statement_id);
    mockCoveredTs.add(item.primary_task_statement_id);
  }

  const canonicalTsIds = contract.taskStatements.map((ts) => ts.taskStatementId);
  const missingFromBank = canonicalTsIds.filter((ts) => !bankCoveredTs.has(ts));
  if (missingFromBank.length > 0) {
    blockers.push({
      code: 'GATE1_MISSING_TASK_STATEMENT_COVERAGE',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      message: `Missing ${contract.blueprintLabel} Task Statement coverage across assessment bank (${canonicalTsIds.length - missingFromBank.length}/${canonicalTsIds.length}): [${missingFromBank.join(', ')}]`,
      detail: { missingTaskStatements: missingFromBank },
    });
  }

  const missingFromMocks = canonicalTsIds.filter((ts) => !mockCoveredTs.has(ts));
  if (missingFromMocks.length > 0) {
    blockers.push({
      code: 'GATE1_MISSING_MOCK_TASK_STATEMENT_COVERAGE',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Missing ${contract.blueprintLabel} Task Statement coverage across Mock Exams (${canonicalTsIds.length - missingFromMocks.length}/${canonicalTsIds.length}): [${missingFromMocks.join(', ')}]`,
      detail: { missingTaskStatements: missingFromMocks },
    });
  }

  return blockers;
}

function evaluateGate1InventoryAndSplits(
  loaded: LoadedContentRelease,
  options?: { examContractOverride?: ExamContract }
): QaFinding[] {
  let resolved: ReturnType<typeof resolveExamContractForRelease>;
  try {
    resolved = resolveExamContractForRelease(loaded, options?.examContractOverride);
  } catch (err) {
    return [
      {
        code: 'GATE1_UNREGISTERED_EXAM_CONTRACT',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'syllabus',
        targetId: loaded.syllabus.course_id,
        message: err instanceof Error ? err.message : String(err),
      },
    ];
  }

  // Keep Architect Foundations' existing Gate 1 constants path untouched unless an override is injected
  if (resolved.examCode !== 'ccar-f' || options?.examContractOverride) {
    if (!resolved.contract) {
      return [
        {
          code: 'GATE1_UNREGISTERED_EXAM_CONTRACT',
          severity: 'blocker',
          category: 'release_inventory',
          targetType: 'syllabus',
          targetId: loaded.syllabus.course_id,
          message: `No registered Exam Contract found for (${resolved.examCode}, ${resolved.guideVersion})`,
        },
      ];
    }
    return evaluateGate1FromExamContract(loaded, resolved.contract);
  }

  const blockers: QaFinding[] = [];
  const C = FULL_COURSE_INVENTORY_CONTRACT;

  if (loaded.syllabus.syllabus_scope !== 'full') {
    blockers.push({
      code: 'GATE1_SUBSET_SYLLABUS_FORBIDDEN',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      targetId: loaded.syllabus.course_id,
      message: `Full-course release requires syllabus_scope: "full", got "${loaded.syllabus.syllabus_scope}"`,
    });
  }

  // Exam Domains (5 domains, exact 27/18/20/20/15 weights)
  if (loaded.syllabus.exam_domains.length !== C.examDomains) {
    blockers.push({
      code: 'GATE1_DOMAIN_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      message: `Expected exactly ${C.examDomains} Exam Domains, got ${loaded.syllabus.exam_domains.length}`,
    });
  }
  for (const [domainId, expectedWeight] of Object.entries(C.domainWeights)) {
    const found = loaded.syllabus.exam_domains.find((d) => d.domain_id === domainId);
    if (!found) {
      blockers.push({
        code: 'GATE1_MISSING_DOMAIN',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'syllabus',
        targetId: domainId,
        message: `Missing required Exam Domain "${domainId}" (weight ${expectedWeight}%)`,
      });
    } else if (found.weight_percent !== expectedWeight) {
      blockers.push({
        code: 'GATE1_DOMAIN_WEIGHT_MISMATCH',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'syllabus',
        targetId: domainId,
        message: `Exam Domain "${domainId}" weight must be ${expectedWeight}%, got ${found.weight_percent}%`,
      });
    }
  }

  // Topics (19)
  if (loaded.syllabus.topics.length !== C.topics) {
    blockers.push({
      code: 'GATE1_TOPIC_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      message: `Expected exactly ${C.topics} Topics, got ${loaded.syllabus.topics.length}`,
    });
  }

  // Lessons (38)
  if (loaded.lessons.length !== C.lessons) {
    blockers.push({
      code: 'GATE1_LESSON_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${C.lessons} Lessons, got ${loaded.lessons.length}`,
    });
  }

  // Topic Tests (22 forms totaling 162 active items, with Mid/End splits on 1.2, 3.1, 4.2)
  if (loaded.topicTests.length !== C.topicTests) {
    blockers.push({
      code: 'GATE1_TOPIC_TEST_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${C.topicTests} Topic Tests, got ${loaded.topicTests.length}`,
    });
  }
  const activeTopicTestItems = loaded.topicTests.flatMap((tt) =>
    tt.items.filter((i) => i.status === 'active')
  );
  if (activeTopicTestItems.length !== C.topicTestItems) {
    blockers.push({
      code: 'GATE1_TOPIC_TEST_ITEM_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${C.topicTestItems} active Topic Test items, got ${activeTopicTestItems.length}`,
    });
  }

  for (const splitTopicId of C.requiredMidEndSplitTopicIds) {
    const testsForTopic = loaded.topicTests.filter((tt) => tt.topic_id === splitTopicId);
    const hasMid = testsForTopic.some((tt) => tt.form_role === 'mid_topic');
    const hasEnd = testsForTopic.some((tt) => tt.form_role === 'end_of_topic');
    if (!hasMid || !hasEnd) {
      blockers.push({
        code: 'GATE1_MISSING_MID_END_TOPIC_TEST_SPLIT',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'topic_test',
        targetId: splitTopicId,
        message: `Topic "${splitTopicId}" requires both mid_topic and end_of_topic Topic Tests (hasMid=${hasMid}, hasEnd=${hasEnd})`,
      });
    }
  }

  // Every Topic must have >= 1 Lesson and >= 1 end_of_topic Topic Test, and only allowed split Topics may hold mid_topic tests
  const lessonCountByTopic = new Map<string, number>();
  for (const bundle of loaded.lessons) {
    const effectiveTopicId = bundle.sharedCopy?.entry.topic_id ?? bundle.lesson.topic_id;
    lessonCountByTopic.set(
      effectiveTopicId,
      (lessonCountByTopic.get(effectiveTopicId) ?? 0) + 1
    );
  }
  const endTestCountByTopic = new Map<string, number>();
  const allowedSplitTopics = new Set<string>(C.requiredMidEndSplitTopicIds);
  for (const tt of loaded.topicTests) {
    if (tt.form_role === 'end_of_topic') {
      endTestCountByTopic.set(tt.topic_id, (endTestCountByTopic.get(tt.topic_id) ?? 0) + 1);
    } else if (tt.form_role === 'mid_topic' && !allowedSplitTopics.has(tt.topic_id)) {
      blockers.push({
        code: 'GATE1_UNEXPECTED_MID_TOPIC_TEST',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'topic_test',
        targetId: tt.form_id,
        message: `Topic Test "${tt.form_id}" declares form_role="mid_topic" on Topic "${tt.topic_id}", which is not in requiredMidEndSplitTopicIds`,
      });
    }
  }
  for (const topic of loaded.syllabus.topics) {
    if ((lessonCountByTopic.get(topic.topic_id) ?? 0) < 1) {
      blockers.push({
        code: 'GATE1_TOPIC_MISSING_LESSON',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'course',
        targetId: topic.topic_id,
        message: `Topic "${topic.topic_id}" has 0 Lessons (every Topic requires >= 1 Lesson)`,
      });
    }
    if ((endTestCountByTopic.get(topic.topic_id) ?? 0) < 1) {
      blockers.push({
        code: 'GATE1_TOPIC_MISSING_END_TEST',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'topic_test',
        targetId: topic.topic_id,
        message: `Topic "${topic.topic_id}" has 0 end_of_topic Topic Tests (every Topic requires >= 1 end_of_topic Topic Test)`,
      });
    }
  }

  // Mock Exams (4 forms totaling 240 active items: 4 x 15-item Scenarios, exact 16/11/12/12/9 split, v1.2 3.1/3.6/5.1 in EVERY form)
  if (loaded.mockExams.length !== C.mockExams) {
    blockers.push({
      code: 'GATE1_MOCK_EXAM_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${C.mockExams} Mock Exams, got ${loaded.mockExams.length}`,
    });
  }

  const allMockActiveItems: MockExamItemDocument[] = [];
  for (const mock of loaded.mockExams) {
    if (mock.scenarios.length !== C.scenariosPerMock) {
      blockers.push({
        code: 'GATE1_MOCK_SCENARIO_COUNT_MISMATCH',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'mock_exam',
        targetId: mock.form_id,
        message: `Mock Exam "${mock.form_id}" must have exactly ${C.scenariosPerMock} Scenarios, got ${mock.scenarios.length}`,
      });
    }

    const mockItems: MockExamItemDocument[] = [];
    for (const scen of mock.scenarios) {
      const scenActive = scen.items.filter((i) => i.status === 'active');
      if (scenActive.length !== C.itemsPerScenario) {
        blockers.push({
          code: 'GATE1_SCENARIO_ITEM_COUNT_MISMATCH',
          severity: 'blocker',
          category: 'release_inventory',
          targetType: 'scenario',
          targetId: scen.scenario_id,
          message: `Scenario "${scen.scenario_id}" in Mock Exam "${mock.form_id}" must have exactly ${C.itemsPerScenario} active items, got ${scenActive.length}`,
        });
      }
      mockItems.push(...scenActive);
    }
    allMockActiveItems.push(...mockItems);

    // Exact 16 / 11 / 12 / 12 / 9 Exam Domain split derived from syllabus task_statements
    const domainByTsId = new Map(
      loaded.syllabus.task_statements.map((ts) => [ts.task_statement_id, ts.domain_id])
    );
    const domainCounts: Record<string, number> = { d1: 0, d2: 0, d3: 0, d4: 0, d5: 0 };
    const tsInMock = new Set<string>();
    for (const item of mockItems) {
      const d = domainByTsId.get(item.primary_task_statement_id);
      if (d && d in domainCounts) domainCounts[d] += 1;
      tsInMock.add(item.primary_task_statement_id);
    }

    const splitMismatches: string[] = [];
    for (const [d, expected] of Object.entries(C.mockDomainSplit)) {
      if (domainCounts[d] !== expected) {
        splitMismatches.push(`${d}=${domainCounts[d]} (expected ${expected})`);
      }
    }
    if (splitMismatches.length > 0) {
      blockers.push({
        code: 'GATE1_MOCK_DOMAIN_SPLIT_MISMATCH',
        severity: 'blocker',
        category: 'release_inventory',
        targetType: 'mock_exam',
        targetId: mock.form_id,
        message: `Mock Exam "${mock.form_id}" fails exact 16/11/12/12/9 domain allocation: ${splitMismatches.join(', ')}`,
        detail: { actual: domainCounts, expected: C.mockDomainSplit },
      });
    }

    // v1.2 additions (3.1, 3.6, 5.1) MUST be covered in EVERY Mock Exam
    for (const v12Ts of C.requiredV12AdditionsPerMock) {
      if (!tsInMock.has(v12Ts)) {
        blockers.push({
          code: 'GATE1_MISSING_V1_2_MOCK_COVERAGE',
          severity: 'blocker',
          category: 'release_inventory',
          targetType: 'mock_exam',
          targetId: mock.form_id,
          message: `Mock Exam "${mock.form_id}" is missing required v1.2 addition Task Statement "${v12Ts}"`,
          detail: { missingTaskStatement: v12Ts },
        });
      }
    }
  }

  if (allMockActiveItems.length !== C.mockExamItemsTotal) {
    blockers.push({
      code: 'GATE1_MOCK_EXAM_ITEM_COUNT_MISMATCH',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Expected exactly ${C.mockExamItemsTotal} active Mock Exam items total, got ${allMockActiveItems.length}`,
    });
  }

  // 30 / 30 CCA-F v1.2 Task Statements covered across the bank AND across the 4 Mock Exams
  const bankCoveredTs = new Set<string>();
  const mockCoveredTs = new Set<string>();
  for (const item of activeTopicTestItems) {
    bankCoveredTs.add(item.primary_task_statement_id);
  }
  for (const item of allMockActiveItems) {
    bankCoveredTs.add(item.primary_task_statement_id);
    mockCoveredTs.add(item.primary_task_statement_id);
  }

  const missingFromBank = CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS.filter(
    (ts) => !bankCoveredTs.has(ts)
  );
  if (missingFromBank.length > 0) {
    blockers.push({
      code: 'GATE1_MISSING_TASK_STATEMENT_COVERAGE',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'syllabus',
      message: `Missing CCA-F v1.2 Task Statement coverage across assessment bank (${30 - missingFromBank.length}/30): [${missingFromBank.join(', ')}]`,
      detail: { missingTaskStatements: missingFromBank },
    });
  }

  const missingFromMocks = CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS.filter(
    (ts) => !mockCoveredTs.has(ts)
  );
  if (missingFromMocks.length > 0) {
    blockers.push({
      code: 'GATE1_MISSING_MOCK_TASK_STATEMENT_COVERAGE',
      severity: 'blocker',
      category: 'release_inventory',
      targetType: 'course',
      message: `Missing CCA-F v1.2 Task Statement coverage across the 4 Mock Exams (${30 - missingFromMocks.length}/30): [${missingFromMocks.join(', ')}]`,
      detail: { missingTaskStatements: missingFromMocks },
    });
  }

  return blockers;
}

function evaluateGate2ApprovalsAndAdjudications(
  loaded: LoadedContentRelease,
  adjudicationFlags: {
    nearDuplicates: Array<{ itemA: string; itemB: string; similarity: number }>;
    section17BoundaryFlags: Array<{
      targetType: 'lesson' | 'lesson_asset' | 'scenario' | 'item';
      targetId: string;
      ruleId: string;
      field: string;
      matchedText: string;
    }>;
  },
  requireScenarioApprovals: boolean,
  gate2Opts?: {
    missingItemKeys?: ReadonlyArray<string>;
    manifestHashMismatch?: { stored: string; recomputed: string } | null;
    legacyPre0016ItemHashCandidates?: ReadonlyMap<string, ReadonlySet<string>>;
    legacyPre0016SupersededWithoutNotesItemIds?: ReadonlySet<string>;
  }
): QaFinding[] {
  const blockers: QaFinding[] = [];
  const approvalByKey = new Map(
    loaded.approvals.map((a) => [`${a.target_type}:${a.target_id}`, a])
  );

  // 0. Persisted release manifest_hash integrity & missing server-only item_keys (BOTH profiles!)
  if (gate2Opts?.manifestHashMismatch) {
    blockers.push({
      code: 'GATE2_RELEASE_MANIFEST_HASH_MISMATCH',
      severity: 'blocker',
      category: 'approvals',
      targetType: 'course',
      targetId: loaded.syllabus.course_id,
      message: `Persisted release manifest_hash (${gate2Opts.manifestHashMismatch.stored}) does not match DB-recomputed manifest_hash (${gate2Opts.manifestHashMismatch.recomputed})`,
    });
  }

  const missingItemKeysSet = new Set(gate2Opts?.missingItemKeys ?? []);
  for (const missingItemId of missingItemKeysSet) {
    blockers.push({
      code: 'GATE2_MISSING_ITEM_KEY',
      severity: 'blocker',
      category: 'private_prerequisites',
      targetType: 'item',
      targetId: missingItemId,
      message: `Persisted graded item "${missingItemId}" is missing server-only item_keys row`,
    });
  }

  // 1. Exact-revision content_sha256 approval for every Lesson (+ ALL referenced widget assets!)
  //    For copied Shared Lessons (`sharedCopy` / `home_exam_id IS NOT NULL`), require ONLY
  //    `shared_lesson:<lesson_id>` hashed over the entry (skipping `lesson:<lesson_id>`) while
  //    still verifying the stored Home bundle hash matches `blueprint_json` + `lesson_assets`.
  for (const lessonBundle of loaded.lessons) {
    const computedBundleHash = computeLessonBundleSha256(
      lessonBundle.lesson as Record<string, unknown>,
      lessonBundle.assets.map((a) => a.asset)
    );
    if (lessonBundle.sharedCopy) {
      const expectedSharedHash = computeSharedLessonApprovalSha256(lessonBundle.sharedCopy.entry);
      const key = `shared_lesson:${lessonBundle.lesson.lesson_id}`;
      const approval = approvalByKey.get(key);
      if (!approval) {
        blockers.push({
          code: 'GATE2_MISSING_APPROVAL',
          severity: 'blocker',
          category: 'approvals',
          targetType: 'shared_lesson',
          targetId: lessonBundle.lesson.lesson_id,
          message: `Missing exact-revision content_sha256 approval for ${key} (expected ${expectedSharedHash})`,
        });
      } else if (approval.content_sha256 !== expectedSharedHash) {
        blockers.push({
          code: 'GATE2_APPROVAL_HASH_MISMATCH',
          severity: 'blocker',
          category: 'approvals',
          targetType: 'shared_lesson',
          targetId: lessonBundle.lesson.lesson_id,
          message: `Stale Shared Lesson approval for ${key}: approval=${approval.content_sha256}, computed=${expectedSharedHash}`,
        });
      }
      if (lessonBundle.contentSha256 !== computedBundleHash) {
        blockers.push({
          code: 'GATE2_APPROVAL_HASH_MISMATCH',
          severity: 'blocker',
          category: 'approvals',
          targetType: 'shared_lesson',
          targetId: lessonBundle.lesson.lesson_id,
          message: `Stored Home bundle hash mismatch for copied Lesson "${lessonBundle.lesson.lesson_id}": stored=${lessonBundle.contentSha256}, computed=${computedBundleHash}`,
        });
      }
      continue;
    }

    const key = `lesson:${lessonBundle.lesson.lesson_id}`;
    const approval = approvalByKey.get(key);
    if (!approval) {
      blockers.push({
        code: 'GATE2_MISSING_APPROVAL',
        severity: 'blocker',
        category: 'approvals',
        targetType: 'lesson',
        targetId: lessonBundle.lesson.lesson_id,
        message: `Missing exact-revision content_sha256 approval for ${key} (expected ${computedBundleHash})`,
      });
    } else if (
      approval.content_sha256 !== computedBundleHash ||
      lessonBundle.contentSha256 !== computedBundleHash
    ) {
      blockers.push({
        code: 'GATE2_APPROVAL_HASH_MISMATCH',
        severity: 'blocker',
        category: 'approvals',
        targetType: 'lesson',
        targetId: lessonBundle.lesson.lesson_id,
        message: `Stale Lesson/widget-asset approval for ${key}: approval=${approval.content_sha256}, computed=${computedBundleHash}`,
      });
    }
  }

  // 2. Exact-revision content_sha256 approval for every Item (recomputed from live item + options + item_keys!)
  const itemById = new Map<string, TopicTestItemDocument | MockExamItemDocument>();
  for (const tt of loaded.topicTests) {
    for (const item of tt.items) itemById.set(item.item_id, item);
  }
  for (const mock of loaded.mockExams) {
    for (const scen of mock.scenarios) {
      for (const item of scen.items) itemById.set(item.item_id, item);
    }
  }

  const recomputedItemHashes = new Map<string, string>();
  for (const [itemId, item] of itemById) {
    recomputedItemHashes.set(itemId, computeItemContentSha256(item as Record<string, unknown>));
  }

  const allItemIds = new Set<string>([...itemById.keys(), ...loaded.itemHashes.keys()]);
  for (const itemId of allItemIds) {
    if (missingItemKeysSet.has(itemId)) {
      continue; // already reported via GATE2_MISSING_ITEM_KEY
    }
    const recomputedHash = recomputedItemHashes.get(itemId);
    const storedHash = loaded.itemHashes.get(itemId);
    const key = `item:${itemId}`;
    const approval = approvalByKey.get(key);

    if (!recomputedHash) {
      blockers.push({
        code: 'GATE2_APPROVAL_HASH_MISMATCH',
        severity: 'blocker',
        category: 'approvals',
        targetType: 'item',
        targetId: itemId,
        message: `Orphan item "${itemId}" in items table is not linked to any assessment form`,
      });
      continue;
    }

    if (!approval) {
      blockers.push({
        code: 'GATE2_MISSING_APPROVAL',
        severity: 'blocker',
        category: 'approvals',
        targetType: 'item',
        targetId: itemId,
        message: `Missing exact-revision content_sha256 approval for ${key} (expected ${recomputedHash})`,
      });
    } else {
      const legacyCandidates = gate2Opts?.legacyPre0016ItemHashCandidates?.get(itemId);
      // Strict single-hash check for all YAML releases and post-0016 DB rows (`hash_fidelity_json !== null`).
      // For legacy pre-0016 DB rows (`hash_fidelity_json === null`), accept ONLY the narrow pre-0016
      // representation variants computed from live DB rows while requiring approval === stored hash.
      const hashVerified = legacyCandidates
        ? legacyCandidates.has(approval.content_sha256) &&
          (storedHash === undefined || storedHash === approval.content_sha256)
        : approval.content_sha256 === recomputedHash &&
          (storedHash === undefined || storedHash === recomputedHash);

      if (!hashVerified) {
        const legacyNotesHint =
          gate2Opts?.legacyPre0016SupersededWithoutNotesItemIds?.has(itemId) &&
          storedHash === approval.content_sha256
            ? ' (legacy pre-0016 superseded item has supersedes_notes=NULL; if original YAML included supersedes.notes, backfill items.supersedes_notes or re-publish under migration 0016)'
            : '';
        blockers.push({
          code: 'GATE2_APPROVAL_HASH_MISMATCH',
          severity: 'blocker',
          category: 'approvals',
          targetType: 'item',
          targetId: itemId,
          message: `Stale or tampered Item approval for ${key}: approval=${approval.content_sha256}, stored=${storedHash ?? 'none'}, computed=${recomputedHash}${legacyNotesHint}`,
        });
      }
    }
  }

  // 3. Exact-revision content_sha256 approval for every Scenario (required in full_course mode)
  if (requireScenarioApprovals) {
    for (const [scenarioId, expectedHash] of loaded.scenarioHashes) {
      const key = `scenario:${scenarioId}`;
      const approval = approvalByKey.get(key);
      if (!approval) {
        blockers.push({
          code: 'GATE2_MISSING_APPROVAL',
          severity: 'blocker',
          category: 'approvals',
          targetType: 'scenario',
          targetId: scenarioId,
          message: `Missing exact-revision content_sha256 approval for ${key} (expected ${expectedHash})`,
        });
      } else if (approval.content_sha256 !== expectedHash) {
        blockers.push({
          code: 'GATE2_APPROVAL_HASH_MISMATCH',
          severity: 'blocker',
          category: 'approvals',
          targetType: 'scenario',
          targetId: scenarioId,
          message: `Stale Scenario approval for ${key}: approval=${approval.content_sha256}, computed=${expectedHash}`,
        });
      }
    }
  }

  // 4. Required written independent reviewer adjudications:
  // 4a. Near-duplicate pairs (must explicitly bind related_target_id to the other item in the pair!)
  for (const pair of adjudicationFlags.nearDuplicates) {
    const okA = hasValidAdjudication(approvalByKey.get(`item:${pair.itemA}`), 'near_duplicate', {
      relatedTargetId: pair.itemB,
      requireRelatedTargetId: true,
    });
    const okB = hasValidAdjudication(approvalByKey.get(`item:${pair.itemB}`), 'near_duplicate', {
      relatedTargetId: pair.itemA,
      requireRelatedTargetId: true,
    });
    if (!okA && !okB) {
      blockers.push({
        code: 'GATE2_MISSING_NEAR_DUPLICATE_ADJUDICATION',
        severity: 'blocker',
        category: 'adjudication',
        targetType: 'item',
        targetId: pair.itemA,
        message: `Near-duplicate pair ("${pair.itemA}", "${pair.itemB}", Jaccard=${pair.similarity}) lacks written independent reviewer near_duplicate adjudication with matching related_target_id`,
        detail: { ...pair },
      });
    }
  }

  // 4b. §17 scope boundary flags (scoped per target AND per ruleId; copied Lessons & copied
  //     lesson_assets check `shared_lesson:<lesson_id>`, with related_target_id on lesson_asset)
  const copiedLessonIdSet = new Set(
    loaded.lessons.filter((l) => Boolean(l.sharedCopy)).map((l) => l.lesson.lesson_id)
  );
  const checkedSec17Targets = new Set<string>();
  for (const flag of adjudicationFlags.section17BoundaryFlags) {
    const key = `${flag.targetType}:${flag.targetId}`;
    const dedupKey = `${key}:${flag.ruleId}`;
    if (checkedSec17Targets.has(dedupKey)) continue;
    checkedSec17Targets.add(dedupKey);

    const isConcreteRule = Boolean(flag.ruleId && flag.ruleId !== 'explicit_boundary_note');
    const directApproval =
      flag.targetType === 'lesson' && copiedLessonIdSet.has(flag.targetId)
        ? approvalByKey.get(`shared_lesson:${flag.targetId}`)
        : approvalByKey.get(key);
    const parentLessonApproval =
      !directApproval && flag.targetType === 'lesson_asset'
        ? loaded.lessons
            .filter((l) => l.assets.some((a) => a.asset.asset_id === flag.targetId))
            .map((l) =>
              approvalByKey.get(
                l.sharedCopy
                  ? `shared_lesson:${l.lesson.lesson_id}`
                  : `lesson:${l.lesson.lesson_id}`
              )
            )
            .find(Boolean)
        : undefined;

    const ok = directApproval
      ? hasValidAdjudication(directApproval, 'section_17_scope', {
          ruleId: flag.ruleId,
          requireRuleId: isConcreteRule,
          rejectUnrelatedTargetId: flag.targetId,
        })
      : hasValidAdjudication(parentLessonApproval, 'section_17_scope', {
          relatedTargetId: flag.targetId,
          requireRelatedTargetId: true,
          ruleId: flag.ruleId,
          requireRuleId: isConcreteRule,
        });

    if (!ok) {
      blockers.push({
        code: 'GATE2_MISSING_SECTION_17_ADJUDICATION',
        severity: 'blocker',
        category: 'adjudication',
        targetType: flag.targetType,
        targetId: flag.targetId,
        message: `§17 scope boundary flag on ${key} (${flag.field}, rule=${flag.ruleId}) lacks matching written independent reviewer section_17_scope adjudication`,
        detail: { ...flag },
      });
    }
  }

  // 4c. Key-free blind-solve completeness (full_course) & disagreement adjudication
  const blindSolveReviewedItemIds = new Set<string>();
  const blindDisagreementItemIds = new Set<string>();
  for (const approval of loaded.approvals) {
    if (approval.target_type !== 'item') continue;
    const item = itemById.get(approval.target_id);
    if (
      (approval.blind_solve_status === 'agreed' ||
        approval.blind_solve_status === 'disagreement') &&
      Boolean(approval.blind_solve_selected_option_id)
    ) {
      blindSolveReviewedItemIds.add(approval.target_id);
    }
    const answerDisagrees =
      Boolean(approval.blind_solve_selected_option_id) &&
      Boolean(item) &&
      approval.blind_solve_selected_option_id !== item!.answer_key.correct_option_id;
    if (approval.blind_solve_status === 'disagreement' || answerDisagrees) {
      blindDisagreementItemIds.add(approval.target_id);
    }
  }
  for (const review of loaded.blindSolveReviews) {
    const expectedHash =
      recomputedItemHashes.get(review.item_id) ?? loaded.itemHashes.get(review.item_id);
    const storedHash = loaded.itemHashes.get(review.item_id);
    const legacyCandidates = gate2Opts?.legacyPre0016ItemHashCandidates?.get(review.item_id);
    const hasHash = review.content_sha256 !== undefined;
    const hashMatches =
      hasHash &&
      (legacyCandidates
        ? legacyCandidates.has(review.content_sha256!) &&
          (storedHash === undefined || storedHash === review.content_sha256)
        : Boolean(expectedHash) && review.content_sha256 === expectedHash);

    if (hasHash && !hashMatches) {
      blockers.push({
        code: 'GATE2_STALE_BLIND_SOLVE_REVIEW',
        severity: 'blocker',
        category: 'adjudication',
        targetType: 'item',
        targetId: review.item_id,
        message: `Blind-solve review on item "${review.item_id}" has stale content_sha256 (${review.content_sha256} != ${expectedHash ?? 'missing'})`,
      });
    } else if (!hasHash && requireScenarioApprovals) {
      blockers.push({
        code: 'GATE2_STALE_BLIND_SOLVE_REVIEW',
        severity: 'blocker',
        category: 'adjudication',
        targetType: 'item',
        targetId: review.item_id,
        message: `Blind-solve review on item "${review.item_id}" is missing exact-revision content_sha256 required for full_course releases`,
      });
    }

    if (
      hashMatches &&
      (review.blind_solve_status === 'agreed' ||
        review.blind_solve_status === 'disagreement') &&
      Boolean(review.selected_option_id)
    ) {
      blindSolveReviewedItemIds.add(review.item_id);
    }
    const item = itemById.get(review.item_id);
    const answerDisagrees =
      Boolean(item) && review.selected_option_id !== item!.answer_key.correct_option_id;
    if (review.blind_solve_status === 'disagreement' || answerDisagrees) {
      blindDisagreementItemIds.add(review.item_id);
    }
  }

  if (requireScenarioApprovals) {
    for (const [itemId, item] of itemById) {
      if (item.status !== 'active') continue;
      if (!blindSolveReviewedItemIds.has(itemId)) {
        blockers.push({
          code: 'GATE2_MISSING_BLIND_SOLVE_REVIEW',
          severity: 'blocker',
          category: 'adjudication',
          targetType: 'item',
          targetId: itemId,
          message: `Active graded item "${itemId}" lacks a completed key-free blind-solve review record`,
        });
      }
    }
  }

  for (const itemId of blindDisagreementItemIds) {
    const approval = approvalByKey.get(`item:${itemId}`);
    if (!hasValidAdjudication(approval, 'blind_solve_disagreement')) {
      blockers.push({
        code: 'GATE2_MISSING_BLIND_SOLVE_ADJUDICATION',
        severity: 'blocker',
        category: 'adjudication',
        targetType: 'item',
        targetId: itemId,
        message: `Key-free blind-solve disagreement on item "${itemId}" lacks written independent reviewer blind_solve_disagreement adjudication`,
      });
    }
  }

  // 4d. equivalent_refresh slot_id carry-forward replacements
  for (const [itemId, item] of itemById) {
    if (item.supersedes?.reason === 'equivalent_refresh') {
      if (!item.supersedes.confirmed_by || !item.supersedes.confirmed_at) {
        blockers.push({
          code: 'GATE2_MISSING_EQUIVALENT_REFRESH_CONFIRMATION',
          severity: 'blocker',
          category: 'adjudication',
          targetType: 'item',
          targetId: itemId,
          message: `equivalent_refresh replacement on item "${itemId}" requires supersedes.confirmed_by and supersedes.confirmed_at`,
        });
      }
      const approval = approvalByKey.get(`item:${itemId}`);
      if (!hasValidAdjudication(approval, 'equivalent_refresh')) {
        blockers.push({
          code: 'GATE2_MISSING_EQUIVALENT_REFRESH_ADJUDICATION',
          severity: 'blocker',
          category: 'adjudication',
          targetType: 'item',
          targetId: itemId,
          message: `equivalent_refresh slot_id carry-forward on item "${itemId}" lacks written independent reviewer equivalent_refresh adjudication record`,
        });
      }
    }
  }

  return blockers;
}

interface OwnedSourceRef {
  ownerType: 'lesson' | 'lesson_asset' | 'scenario' | 'item';
  ownerId: string;
  ref: SourceRefInput;
  itemTextForConceptualCheck?: string;
  /** Set for a passage named for the Tutor. */
  tutorField?: AuthoredTutorRef['field'];
}

function collectAllReleaseSourceRefs(
  loaded: LoadedContentRelease,
  examContractOverride?: ExamContract
): OwnedSourceRef[] {
  const out: OwnedSourceRef[] = [];

  for (const bundle of loaded.lessons) {
    const lesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
    const homeGuide = bundle.sharedCopy
      ? resolveHomeGuideMetadata(bundle.sharedCopy.homeExamId, undefined, examContractOverride)
      : null;
    const isHomeGuideRef = (ref: SourceRefInput): boolean =>
      Boolean(homeGuide && isGuideSectionKey(ref.ref_value, homeGuide.docSlug));

    for (const ref of lesson.core_source_refs) {
      if (isHomeGuideRef(ref)) continue;
      out.push({ ownerType: 'lesson', ownerId: lesson.lesson_id, ref });
    }
    for (const { field, ref } of listAuthoredTutorRefs(lesson)) {
      if (isHomeGuideRef(ref)) continue;
      out.push({ ownerType: 'lesson', ownerId: lesson.lesson_id, ref, tutorField: field });
    }
    for (const loadedAsset of bundle.assets) {
      for (const ref of loadedAsset.asset.source_refs) {
        if (isHomeGuideRef(ref)) continue;
        out.push({ ownerType: 'lesson_asset', ownerId: loadedAsset.asset.asset_id, ref });
      }
      if (loadedAsset.asset.widget_kind === 'concept_check') {
        for (const ref of loadedAsset.asset.server_only.grading_source_refs) {
          if (isHomeGuideRef(ref)) continue;
          out.push({ ownerType: 'lesson_asset', ownerId: loadedAsset.asset.asset_id, ref });
        }
      }
    }
  }

  for (const tt of loaded.topicTests) {
    for (const item of tt.items) {
      const itemText = `${item.stem_markdown} ${item.options.map((o) => o.text_markdown).join(' ')}`;
      for (const ref of [...item.source_refs, ...item.answer_key.grading_source_refs]) {
        out.push({
          ownerType: 'item',
          ownerId: item.item_id,
          ref,
          itemTextForConceptualCheck: itemText,
        });
      }
    }
  }

  for (const mock of loaded.mockExams) {
    for (const scen of mock.scenarios) {
      for (const ref of scen.source_refs) {
        out.push({ ownerType: 'scenario', ownerId: scen.scenario_id, ref });
      }
      for (const item of scen.items) {
        const itemText = `${item.stem_markdown} ${item.options.map((o) => o.text_markdown).join(' ')}`;
        for (const ref of [...item.source_refs, ...item.answer_key.grading_source_refs]) {
          out.push({
            ownerType: 'item',
            ownerId: item.item_id,
            ref,
            itemTextForConceptualCheck: itemText,
          });
        }
      }
    }
  }

  return out;
}

interface ReleaseIndexOptions {
  pineconeAdapter?: PineconeTestAdapter;
  pineconeSearchTransport?: PineconeSearchTransport;
  examCode?: ExamCode;
  guideVersion?: string;
  contract?: ExamContract | null;
}

/** Reads the document index for the gates: a test's own one, or the real one without counting its use. */
function openReleaseIndex(options: ReleaseIndexOptions): PineconeTestAdapter {
  const adapter = options.pineconeSearchTransport
    ? null
    : (options.pineconeAdapter ?? getPineconeAdapter());
  if (adapter) return adapter;
  const deps = {
    ...(options.pineconeSearchTransport ? { transport: options.pineconeSearchTransport } : {}),
    ruTracking: { enabled: false },
  };
  return {
    fetchCoreLessonSources: (refs, opts) =>
      fetchCoreLessonSources(refs, {
        ...opts,
        ...deps,
        ...(options.examCode ? { examCode: options.examCode } : {}),
        ...(options.guideVersion ? { guideVersion: options.guideVersion } : {}),
        ...(options.contract ? { contract: options.contract } : {}),
      }),
    searchDocs: (params) =>
      searchDocs(
        {
          ...params,
          ...(options.examCode ? { examCode: params.examCode ?? options.examCode } : {}),
          ...(options.guideVersion
            ? { guideVersion: params.guideVersion ?? options.guideVersion }
            : {}),
          ...(options.contract ? { contract: params.contract ?? options.contract } : {}),
        },
        deps
      ),
  };
}

/** Every Step needs a passage from the docs and one from the exam guide, and room for its pins. */
export async function checkStepSources(
  loaded: LoadedContentRelease,
  namespace: string,
  index: StepSourceIndex,
  readStepSources: NonNullable<EvaluateReleaseGatesOptions['stepSources']>,
  guideDocSlug: string = EXAM_GUIDE_DOC_SLUG,
  registeredGuideDocSlugs?: ReadonlySet<string>
): Promise<{ blockers: QaFinding[]; checkedSteps: number; stepSourceGaps: number }> {
  let sources: StepSourceSummary[] | null;
  try {
    sources = await readStepSources(index);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      blockers: [
        {
          code: 'GATE3_STEP_SOURCES_FAILED',
          severity: 'blocker',
          category: 'pinecone_anchors',
          targetType: 'pinecone',
          targetId: namespace,
          message: `Could not get the sources of the Steps from namespace "${namespace}": ${message}`,
        },
      ],
      checkedSteps: 0,
      stepSourceGaps: 0,
    };
  }
  if (!sources) return { blockers: [], checkedSteps: 0, stepSourceGaps: 0 };

  const allGuideSlugs = new Set<string>(registeredGuideDocSlugs ?? listRegisteredGuideDocSlugs());
  allGuideSlugs.add(guideDocSlug);
  allGuideSlugs.add(EXAM_GUIDE_DOC_SLUG);

  const blockers: QaFinding[] = [];
  let checkedSteps = 0;
  let stepSourceGaps = 0;
  for (const { lesson } of loaded.lessons) {
    for (const { beat_id: beatId } of lesson.teaching_beats) {
      checkedSteps += 1;
      const ofStep = sources.filter((s) => s.lessonId === lesson.lesson_id && s.beatId === beatId);
      const block = (code: string, problem: string) =>
        blockers.push({
          code,
          severity: 'blocker',
          category: 'pinecone_anchors',
          targetType: 'lesson',
          targetId: lesson.lesson_id,
          message: `Step "${beatId}" of Lesson "${lesson.lesson_id}" ${problem} (namespace "${namespace}")`,
          detail: { beatId },
        });

      const missing = [
        ...(ofStep.some((s) => !allGuideSlugs.has(s.docSlug)) ? [] : ['no passage from the docs']),
        ...(ofStep.some((s) => s.docSlug === guideDocSlug) ? [] : ['no passage from the exam guide']),
      ];
      if (missing.length > 0) {
        stepSourceGaps += 1;
        block('GATE3_STEP_WITHOUT_SOURCES', `has ${missing.join(' and ')}`);
      }
      // The Tutor never leaves these out, so they must fit in one message together.
      const fixed = ofStep.filter((s) => s.origin !== 'docs').reduce((sum, s) => sum + s.characters, 0);
      if (fixed > MAX_SOURCE_CHARACTERS) {
        block(
          'GATE3_STEP_PINS_TOO_LONG',
          `pins too much text: with the exam guide it has ${fixed} characters, and at most ${MAX_SOURCE_CHARACTERS} fit`
        );
      }
    }
  }
  return { blockers, checkedSteps, stepSourceGaps };
}

async function evaluateGate3PineconeAnchorsAndEval(
  loaded: LoadedContentRelease,
  namespace: string,
  options: ReleaseIndexOptions & {
    goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
    enforceLatencyGate?: boolean;
    stepSources?: EvaluateReleaseGatesOptions['stepSources'];
    examCode?: ExamCode;
    guideDocSlug?: string;
    examContractOverride?: ExamContract;
    contract?: ExamContract | null;
    isAllowedUrl?: (url: string, docSlug: string) => boolean;
    allowedDocSlugs?: ReadonlySet<string>;
    registeredGuideDocSlugs?: ReadonlySet<string>;
  }
): Promise<{
  blockers: QaFinding[];
  checkedSourceRefs: number;
  unresolvedRefs: number;
  checkedSteps: number;
  stepSourceGaps: number;
  retrievalEvalReport?: ReleaseGatesReport['retrievalEvalReport'];
  retrievalEvalSummary?: ReleaseGatesReport['gates']['pineconeAnchorsAndEval']['retrievalEval'];
}> {
  const blockers: QaFinding[] = [];
  const examCode = options.examCode ?? 'ccar-f';
  const resolvedNamespace = resolvePineconeNamespace(namespace, examCode);
  const effectiveContract = options.contract ?? options.examContractOverride ?? null;
  const guideVersion = loaded.syllabus.exam_guide_version;
  const index = openReleaseIndex({
    ...options,
    examCode,
    guideVersion,
    contract: effectiveContract,
  });
  const guideDocSlug =
    options.guideDocSlug ?? effectiveContract?.guide.docSlug ?? EXAM_GUIDE_DOC_SLUG;
  const effectiveRegisteredGuides =
    options.registeredGuideDocSlugs ?? listRegisteredGuideDocSlugs(effectiveContract ?? undefined);
  const effectiveAllowedDocSlugs =
    options.allowedDocSlugs ??
    (examCode !== 'ccar-f' && effectiveContract
      ? new Set([...effectiveContract.allowedDocSlugs, effectiveContract.guide.docSlug])
      : undefined);
  const effectiveIsAllowedUrl: (url: string, docSlug: string) => boolean =
    options.isAllowedUrl ??
    ((url: string, docSlug: string) =>
      isAllowedIndexedCorpusUrl(url, examCode, {
        guideVersion,
        contract: effectiveContract,
        manifest: effectiveContract?.corpusManifest,
        docSlug,
      }));

  const ownedRefs = collectAllReleaseSourceRefs(loaded, options.examContractOverride);

  // Deduplicate unique Pinecone SourceRefs (all owned refs for existence checks,
  // and non-excluded refs for citable anchor URL validation in retrieval eval).
  const uniqueRefMap = new Map<string, SourceRef>();
  const requiredAnchorMap = new Map<string, SourceRef>();
  for (const entry of ownedRefs) {
    const key = `${entry.ref.ref_type}:${entry.ref.ref_value}`;
    const sourceRef: SourceRef =
      entry.ref.ref_type === 'section_key'
        ? { type: 'section', sectionKey: entry.ref.ref_value }
        : { type: 'page', docSlug: entry.ref.ref_value };
    if (!uniqueRefMap.has(key)) {
      uniqueRefMap.set(key, sourceRef);
    }
    if (entry.tutorField !== 'excluded_source_refs' && !requiredAnchorMap.has(key)) {
      requiredAnchorMap.set(key, sourceRef);
    }
  }
  const uniqueSourceRefs = [...uniqueRefMap.values()];
  const requiredAnchorRefs = [...requiredAnchorMap.values()];

  // Batch references while keeping every matching chunk for resolution and scope checks.
  const chunksBySectionKey = new Map<string, RetrievedChunk[]>();
  const chunksByDocSlug = new Map<string, RetrievedChunk[]>();
  const allFetchedChunksById = new Map<string, RetrievedChunk>();

  try {
    const BATCH_SIZE = 40;
    for (let i = 0; i < uniqueSourceRefs.length; i += BATCH_SIZE) {
      const batch = uniqueSourceRefs.slice(i, i + BATCH_SIZE);
      const res = await index.fetchCoreLessonSources(batch, {
        namespace,
        maxChunks: Number.POSITIVE_INFINITY,
      });
      for (const chunk of res.chunks) {
        if (!allFetchedChunksById.has(chunk.id)) {
          allFetchedChunksById.set(chunk.id, chunk);
        }
        if (chunk.sectionKey) {
          const list = chunksBySectionKey.get(chunk.sectionKey) ?? [];
          list.push(chunk);
          chunksBySectionKey.set(chunk.sectionKey, list);
        }
        if (chunk.docSlug) {
          const list = chunksByDocSlug.get(chunk.docSlug) ?? [];
          list.push(chunk);
          chunksByDocSlug.set(chunk.docSlug, list);
        }
      }
    }
  } catch (err) {
    blockers.push({
      code: 'GATE3_PINECONE_CONNECTION_FAILED',
      severity: 'blocker',
      category: 'pinecone_anchors',
      targetType: 'pinecone',
      targetId: namespace,
      message: `Failed querying candidate Pinecone namespace "${namespace}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
    return {
      blockers,
      checkedSourceRefs: uniqueSourceRefs.length,
      unresolvedRefs: uniqueSourceRefs.length,
      checkedSteps: 0,
      stepSourceGaps: 0,
    };
  }

  let unresolvedRefs = 0;
  const reportedUnresolvedKeys = new Set<string>();
  const reportedScopeViolations = new Set<string>();

  for (const entry of ownedRefs) {
    const { ownerType, ownerId, ref, tutorField } = entry;
    const matchedChunks =
      ref.ref_type === 'section_key'
        ? chunksBySectionKey.get(ref.ref_value) ?? []
        : chunksByDocSlug.get(ref.ref_value) ?? [];

    const docSlug = ref.ref_value.split('#')[0];
    if (
      effectiveAllowedDocSlugs &&
      tutorField !== 'excluded_source_refs' &&
      !effectiveAllowedDocSlugs.has(docSlug)
    ) {
      const dedupKey = `disallowed_doc:${ownerType}:${ownerId}:${ref.ref_value}`;
      if (!reportedScopeViolations.has(dedupKey)) {
        reportedScopeViolations.add(dedupKey);
        blockers.push({
          code: 'GATE3_DISALLOWED_SOURCE_REF',
          severity: 'blocker',
          category: 'pinecone_anchors',
          targetType: ownerType,
          targetId: ownerId,
          message: `Source ref "${ref.ref_value}" on ${ownerType}:${ownerId} targets doc "${docSlug}" outside this exam's allowed documentation set`,
        });
      }
    }
    const excludedUrlSubtreeRules =
      options.contract?.offLimitsPolicy.excludedUrlSubtreeRules ?? [];
    const subtreeCheck = detectOutOfScopeSubtree(ref.ref_value, docSlug, {
      examScopedRules: excludedUrlSubtreeRules,
    });
    if (subtreeCheck.excluded && tutorField !== 'excluded_source_refs') {
      const dedupKey = `oos_subtree:${ownerType}:${ownerId}:${ref.ref_value}`;
      if (!reportedScopeViolations.has(dedupKey)) {
        reportedScopeViolations.add(dedupKey);
        blockers.push({
          code: 'GATE3_OUT_OF_SCOPE_SOURCE_REF',
          severity: 'blocker',
          category: 'pinecone_anchors',
          targetType: ownerType,
          targetId: ownerId,
          message: `Source ref "${ref.ref_value}" on ${ownerType}:${ownerId} targets excluded §17 subtree: ${subtreeCheck.reason}`,
        });
      }
    }

    if (matchedChunks.length === 0) {
      const dedupKey = `unresolved:${ownerType}:${ownerId}:${ref.ref_type}:${ref.ref_value}`;
      if (!reportedUnresolvedKeys.has(dedupKey)) {
        reportedUnresolvedKeys.add(dedupKey);
        unresolvedRefs += 1;
        blockers.push({
          code: 'GATE3_UNRESOLVED_SOURCE_REF',
          severity: 'blocker',
          category: 'pinecone_anchors',
          targetType: ownerType,
          targetId: ownerId,
          message: `Official ${ref.ref_type} "${ref.ref_value}" on ${ownerType}:${ownerId} resolved 0 chunks in candidate Pinecone namespace "${namespace}"`,
        });
      }
      continue;
    }
    // Any passage may be left out of a Step.
    if (tutorField === 'excluded_source_refs') continue;

    if (matchedChunks.some((c) => !effectiveIsAllowedUrl(c.citationUrl, c.docSlug))) {
      const dedupKey = `disallowed_url:${ownerType}:${ownerId}:${ref.ref_value}`;
      if (!reportedScopeViolations.has(dedupKey)) {
        reportedScopeViolations.add(dedupKey);
        blockers.push({
          code: 'GATE3_DISALLOWED_SOURCE_REF',
          severity: 'blocker',
          category: 'pinecone_anchors',
          targetType: ownerType,
          targetId: ownerId,
          message: `Source ref "${ref.ref_value}" on ${ownerType}:${ownerId} resolved to a citation URL rejected by this exam's URL policy`,
        });
      }
    }

    // Hard-block any source_ref resolving to scope_status === 'out_of_scope_rule'
    if (matchedChunks.some((c) => c.scopeStatus === 'out_of_scope_rule')) {
      const dedupKey = `oos_chunk:${ownerType}:${ownerId}:${ref.ref_value}`;
      if (!reportedScopeViolations.has(dedupKey)) {
        reportedScopeViolations.add(dedupKey);
        blockers.push({
          code: 'GATE3_OUT_OF_SCOPE_SOURCE_REF',
          severity: 'blocker',
          category: 'pinecone_anchors',
          targetType: ownerType,
          targetId: ownerId,
          message: `Source ref "${ref.ref_value}" on ${ownerType}:${ownerId} resolved to scope_status="out_of_scope_rule" chunk(s) in namespace "${namespace}"`,
        });
      }
    }

    // Hard-block conceptual_only chunks used without scope_constraint === 'conceptual_only'
    // or on implementation-syntax items. A passage named for the Tutor can't declare it: the Tutor
    // gets the passage's own scope with its text.
    if (!tutorField && matchedChunks.some((c) => c.scopeStatus === 'conceptual_only')) {
      if (ref.scope_constraint !== 'conceptual_only') {
        const dedupKey = `conceptual_constraint:${ownerType}:${ownerId}:${ref.ref_value}`;
        if (!reportedScopeViolations.has(dedupKey)) {
          reportedScopeViolations.add(dedupKey);
          blockers.push({
            code: 'GATE3_CONCEPTUAL_ONLY_VIOLATION',
            severity: 'blocker',
            category: 'pinecone_anchors',
            targetType: ownerType,
            targetId: ownerId,
            message: `Source ref "${ref.ref_value}" on ${ownerType}:${ownerId} resolves to scope_status="conceptual_only" but declares scope_constraint="${ref.scope_constraint}" (must be "conceptual_only")`,
          });
        }
      } else if (
        ownerType === 'item' &&
        entry.itemTextForConceptualCheck &&
        CONCEPTUAL_IMPLEMENTATION_SYNTAX_RE.test(entry.itemTextForConceptualCheck)
      ) {
        const dedupKey = `conceptual_impl:${ownerType}:${ownerId}:${ref.ref_value}`;
        if (!reportedScopeViolations.has(dedupKey)) {
          reportedScopeViolations.add(dedupKey);
          blockers.push({
            code: 'GATE3_CONCEPTUAL_ONLY_VIOLATION',
            severity: 'blocker',
            category: 'pinecone_anchors',
            targetType: ownerType,
            targetId: ownerId,
            message: `Item "${ownerId}" tests implementation-specific syntax against conceptual_only source "${ref.ref_value}"`,
          });
        }
      }
    }
  }

  // Run full Golden Retrieval Evaluation against the candidate namespace,
  // reusing already-fetched anchor chunks in memory so Gate 3 never downloads the corpus twice.
  const cachedAnchorChunks = Array.from(allFetchedChunksById.values());
  let retrievalEvalReport: ReleaseGatesReport['retrievalEvalReport'];
  let retrievalEvalSummary: ReleaseGatesReport['gates']['pineconeAnchorsAndEval']['retrievalEval'];
  try {
    const effectiveQueries =
      options.goldenQueries ??
      (effectiveContract && effectiveContract.goldenRetrievalQueries.length > 0
        ? effectiveContract.goldenRetrievalQueries
        : undefined);
    retrievalEvalReport = await runRetrievalEval({
      namespace: resolvedNamespace,
      examCode,
      guideVersion,
      contract: effectiveContract ?? undefined,
      manifest: effectiveContract?.corpusManifest,
      modes: ['rrf2'],
      queries: effectiveQueries,
      requiredAnchors: requiredAnchorRefs,
      enforceLatencyGate: options.enforceLatencyGate ?? true,
      warmupCount: 1,
      searchFn: (params) =>
        index.searchDocs({ ...params, namespace: resolvedNamespace, examCode }),
      fetchRefsFn: async (refs, fetchOpts) => ({
        chunks: selectPreloadChunks(cachedAnchorChunks, refs, {
          maxChunks: fetchOpts?.maxChunks ?? Number.POSITIVE_INFINITY,
        }),
        pineconeMs: 0,
        resolvedNamespace,
      }),
      isAllowedUrl: effectiveIsAllowedUrl,
    });

    const primaryMode = retrievalEvalReport.modes[0];
    if (primaryMode) {
      retrievalEvalSummary = {
        gatePassed: primaryMode.gate.passed,
        recallAt5: primaryMode.recallAt5,
        mrrAt5: primaryMode.mrrAt5,
        anchorRegressions: primaryMode.anchorRegressions.length,
        p95Ms: primaryMode.totalP95Ms,
      };

      if (!primaryMode.gate.passed) {
        for (const failure of primaryMode.gate.failures) {
          blockers.push({
            code: 'GATE3_GOLDEN_RETRIEVAL_EVAL_FAILED',
            severity: 'blocker',
            category: 'retrieval_eval',
            targetType: 'pinecone',
            targetId: namespace,
            message: `Golden retrieval eval failed for namespace "${namespace}": ${failure}`,
            detail: {
              recallAt5: primaryMode.recallAt5,
              mrrAt5: primaryMode.mrrAt5,
              anchorRegressions: primaryMode.anchorRegressions,
              totalP95Ms: primaryMode.totalP95Ms,
            },
          });
        }
      }
    }
  } catch (err) {
    blockers.push({
      code: 'GATE3_GOLDEN_RETRIEVAL_EVAL_FAILED',
      severity: 'blocker',
      category: 'retrieval_eval',
      targetType: 'pinecone',
      targetId: namespace,
      message: `Golden retrieval eval threw an error for namespace "${namespace}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }

  // After the eval: a search that fails it explains Steps without sources.
  const effectiveSkillsByLessonId = new Map<string, readonly string[]>();
  for (const bundle of loaded.lessons) {
    if (bundle.sharedCopy) {
      effectiveSkillsByLessonId.set(bundle.lesson.lesson_id, bundle.sharedCopy.entry.skills);
    }
  }
  const stepCheck = await checkStepSources(
    loaded,
    resolvedNamespace,
    index,
    options.stepSources ??
      (async () =>
        summarizeStepSources(
          await selectStepSources(
            loaded.lessons.map((l) => l.sharedCopy?.effectiveLesson ?? l.lesson),
            resolvedNamespace,
            index,
            {
              examCode,
              guideVersion,
              contract: effectiveContract ?? undefined,
              guideDocSlug,
              registeredGuideDocSlugs: effectiveRegisteredGuides,
              allowedDocSlugs: effectiveAllowedDocSlugs,
              isAllowedUrl: effectiveIsAllowedUrl,
              effectiveSkillsByLessonId,
              useNumberedGuideHeadings: examCode === 'ccar-f',
            }
          )
        )),
    guideDocSlug,
    effectiveRegisteredGuides
  );
  blockers.push(...stepCheck.blockers);

  return {
    blockers,
    checkedSourceRefs: uniqueSourceRefs.length,
    unresolvedRefs,
    checkedSteps: stepCheck.checkedSteps,
    stepSourceGaps: stepCheck.stepSourceGaps,
    retrievalEvalReport,
    retrievalEvalSummary,
  };
}

/**
 * Evaluates ALL Draft PR + Release-Blocking Publish/Activation Gates against a
 * LoadedContentRelease (from YAML or reconstructed from persisted Postgres rows)
 * and a candidate Pinecone namespace.
 */
export async function evaluateReleaseGates(
  options: EvaluateReleaseGatesOptions
): Promise<ReleaseGatesReport> {
  const { loaded, namespace, releaseProfile } = options;
  let resolvedContract: ExamContract | null = null;
  let examCode: ExamCode = 'ccar-f';
  try {
    const resolved = resolveExamContractForRelease(loaded, options.examContractOverride);
    examCode = resolved.examCode;
    resolvedContract = resolved.contract;
  } catch {
    examCode = 'ccar-f';
  }
  const guideDocSlug = resolveGuideDocSlugForRelease(loaded, options.examContractOverride);
  const registeredGuideDocSlugs =
    options.registeredGuideDocSlugs ??
    listRegisteredGuideDocSlugs(resolvedContract ?? options.examContractOverride);
  const {
    requiredCount: requiredFingerprintCount,
    label: fingerprintLabel,
    hasContract: hasFingerprintContract,
  } = getSampleFingerprintRequirementsForRelease(loaded, options.examContractOverride);

  // Step 0: Deterministic Draft PR QA checks (A2UI, 4-RPC dry-runs, §17, duplicates, sample fingerprints)
  const draftQa = runDraftPrQaOnLoadedRelease(loaded, {
    publicDir: options.publicDir,
    privateDir: options.privateDir,
    sampleFingerprints: options.sampleFingerprints,
    ownSampleGuideLabel: options.ownSampleGuideLabel,
    additionalSampleFingerprintSets: options.additionalSampleFingerprintSets,
    strictGateModes: releaseProfile === 'full_course',
    publishedBeforeChecks: options.publishedBeforeContentChecks,
    examContractOverride: options.examContractOverride,
  });
  // Item-level detail stays in the local `validate` diagnostics; gate reports carry scores only.
  const guessingCheck = draftQa.guessingCheck && {
    ...draftQa.guessingCheck,
    localItemDetails: undefined,
  };

  if (releaseProfile === 'fixture_slice') {
    const gate2FixtureBlockers = evaluateGate2ApprovalsAndAdjudications(
      loaded,
      draftQa.adjudicationFlags,
      false,
      {
        missingItemKeys: options.missingItemKeys,
        manifestHashMismatch: options.manifestHashMismatch,
        legacyPre0016ItemHashCandidates: options.legacyPre0016ItemHashCandidates,
        legacyPre0016SupersededWithoutNotesItemIds:
          options.legacyPre0016SupersededWithoutNotesItemIds,
      }
    );
    const stepCheck = options.stepSources
      ? await checkStepSources(
          loaded,
          namespace,
          openReleaseIndex({
            ...options,
            examCode,
            guideVersion: loaded.syllabus.exam_guide_version,
            contract: resolvedContract,
          }),
          options.stepSources,
          guideDocSlug,
          registeredGuideDocSlugs
        )
      : null;
    const allBlockers = [
      ...draftQa.blockers,
      ...gate2FixtureBlockers,
      ...(stepCheck?.blockers ?? []),
      ...(options.extraBlockers ?? []),
    ];
    return {
      ok: allBlockers.length === 0,
      evaluatedAt: new Date().toISOString(),
      releaseProfile,
      namespace,
      gates: {
        draftPrQa: {
          passed: draftQa.blockers.length === 0,
          blockerCount: draftQa.blockers.length,
          warningCount: draftQa.warnings.length,
        },
        inventoryAndSplits: { passed: true, blockerCount: 0 },
        approvalsAndAdjudications: {
          passed: gate2FixtureBlockers.length === 0,
          blockerCount: gate2FixtureBlockers.length,
        },
        pineconeAnchorsAndEval: {
          passed: !stepCheck?.blockers.length,
          blockerCount: stepCheck?.blockers.length ?? 0,
          checkedSourceRefs: 0,
          unresolvedRefs: 0,
          ...(stepCheck && {
            checkedSteps: stepCheck.checkedSteps,
            stepSourceGaps: stepCheck.stepSourceGaps,
          }),
        },
      },
      blockers: allBlockers,
      warnings: draftQa.warnings,
      guessingCheck,
    };
  }

  // `hidden_course` & `full_course`:
  // - `hidden_course` skips Gate 1, uses `strictGateModes: false` & `requireScenarioApprovals: false`,
  //   relaxes Gate 0 non-empty Topic-Test/Mock bank when not authored yet, and keeps full Gate 3.
  // - `full_course` enforces Gate 0 + Draft PR + ALL THREE hard gates unconditionally.
  const gate0 = evaluateGate0PrivatePrerequisites(loaded, {
    releaseProfile,
    sampleFingerprints: options.sampleFingerprints,
    persistedSampleFingerprints: options.persistedSampleFingerprints,
    missingItemKeys: options.missingItemKeys,
    fingerprintsExplicitlySupplied: options.fingerprintsExplicitlySupplied,
    hasContract: hasFingerprintContract,
    requiredFingerprintCount,
    fingerprintLabel,
  });
  const gate1Blockers =
    releaseProfile === 'full_course'
      ? evaluateGate1InventoryAndSplits(loaded, {
          examContractOverride: options.examContractOverride,
        })
      : [];
  const gate2Blockers = evaluateGate2ApprovalsAndAdjudications(
    loaded,
    draftQa.adjudicationFlags,
    releaseProfile === 'full_course',
    {
      missingItemKeys: options.missingItemKeys,
      manifestHashMismatch: options.manifestHashMismatch,
      legacyPre0016ItemHashCandidates: options.legacyPre0016ItemHashCandidates,
      legacyPre0016SupersededWithoutNotesItemIds:
        options.legacyPre0016SupersededWithoutNotesItemIds,
    }
  );
  const gate3 = await evaluateGate3PineconeAnchorsAndEval(loaded, namespace, {
    pineconeAdapter: options.pineconeAdapter,
    pineconeSearchTransport: options.pineconeSearchTransport,
    goldenQueries: options.goldenQueries,
    enforceLatencyGate: options.enforceLatencyGate,
    stepSources: options.stepSources,
    examCode,
    guideDocSlug,
    examContractOverride: options.examContractOverride,
    contract: resolvedContract,
    isAllowedUrl: options.isAllowedUrl,
    allowedDocSlugs: options.allowedDocSlugs,
    registeredGuideDocSlugs,
  });

  const allBlockers = [
    ...gate0.blockers,
    ...draftQa.blockers,
    ...gate1Blockers,
    ...gate2Blockers,
    ...gate3.blockers,
    ...(options.extraBlockers ?? []),
  ];

  return {
    ok: allBlockers.length === 0,
    evaluatedAt: new Date().toISOString(),
    releaseProfile,
    namespace,
    gates: {
      privatePrerequisites: {
        passed: gate0.blockers.length === 0,
        blockerCount: gate0.blockers.length,
        sampleFingerprintsChecked: gate0.sampleFingerprintsChecked,
      },
      draftPrQa: {
        passed: draftQa.blockers.length === 0,
        blockerCount: draftQa.blockers.length,
        warningCount: draftQa.warnings.length,
      },
      inventoryAndSplits: {
        passed: gate1Blockers.length === 0,
        blockerCount: gate1Blockers.length,
      },
      approvalsAndAdjudications: {
        passed: gate2Blockers.length === 0,
        blockerCount: gate2Blockers.length,
      },
      pineconeAnchorsAndEval: {
        passed: gate3.blockers.length === 0,
        blockerCount: gate3.blockers.length,
        checkedSourceRefs: gate3.checkedSourceRefs,
        unresolvedRefs: gate3.unresolvedRefs,
        checkedSteps: gate3.checkedSteps,
        stepSourceGaps: gate3.stepSourceGaps,
        ...(gate3.retrievalEvalSummary ? { retrievalEval: gate3.retrievalEvalSummary } : {}),
      },
    },
    blockers: allBlockers,
    warnings: draftQa.warnings,
    guessingCheck,
    ...(gate3.retrievalEvalReport ? { retrievalEvalReport: gate3.retrievalEvalReport } : {}),
  };
}

export interface SafeAggregateOpenGaps {
  readyToOpen: boolean;
  blockerCount: number;
  blockerCountsByCode: Record<string, number>;
  blockerCountsByCategory: Record<string, number>;
}

/**
 * DB-only safe-aggregate open-course gap check for `status` on hidden active releases
 * (`singleton_id <> 1 AND live_since IS NULL`).
 * Runs zero disk reads and zero Pinecone calls; covers Gate 0, Gate 1, Gate 2, and stored
 * `lesson_step_sources` via `checkStepSources` using the contract's `guideDocSlug`.
 * Emits safe-aggregate gap codes (`STATUS_UNREGISTERED_EXAM_CONTRACT` /
 * `STATUS_UNSUPPORTED_FLAT_MOCK_CONTRACT`) instead of throwing when a hidden active release
 * has no registered or Scenario-enabled contract yet.
 */
export async function evaluateDbOnlyOpenGaps(options: {
  loaded: LoadedContentRelease;
  namespace: string;
  persistedSampleFingerprints: PersistedSampleFingerprintsBinding;
  missingItemKeys: ReadonlyArray<string>;
  manifestHashMismatch: { stored: string; recomputed: string } | null;
  legacyPre0016ItemHashCandidates: ReadonlyMap<string, ReadonlySet<string>>;
  legacyPre0016SupersededWithoutNotesItemIds: ReadonlySet<string>;
  storedStepSources: ReadonlyArray<StepSourceSummary>;
  examContractOverride?: ExamContract;
}): Promise<SafeAggregateOpenGaps> {
  const { loaded, namespace } = options;

  let resolved: ReturnType<typeof resolveExamContractForRelease>;
  try {
    resolved = resolveExamContractForRelease(loaded, options.examContractOverride);
  } catch {
    return {
      readyToOpen: false,
      blockerCount: 1,
      blockerCountsByCode: { STATUS_UNREGISTERED_EXAM_CONTRACT: 1 },
      blockerCountsByCategory: { release_inventory: 1 },
    };
  }

  if (!resolved.contract) {
    return {
      readyToOpen: false,
      blockerCount: 1,
      blockerCountsByCode: { STATUS_UNREGISTERED_EXAM_CONTRACT: 1 },
      blockerCountsByCategory: { release_inventory: 1 },
    };
  }

  if (!resolved.contract.mockShape.scenariosEnabled) {
    return {
      readyToOpen: false,
      blockerCount: 1,
      blockerCountsByCode: { STATUS_UNSUPPORTED_FLAT_MOCK_CONTRACT: 1 },
      blockerCountsByCategory: { release_inventory: 1 },
    };
  }

  const contract = resolved.contract;
  const fingerprintLabel =
    resolved.examCode === 'ccar-f'
      ? 'Exam Guide v1.2'
      : `${resolved.examCode} Exam Guide v${resolved.guideVersion}`;

  const draftQa = runDraftPrQaOnLoadedRelease(loaded, {
    strictGateModes: false,
    examContractOverride: contract,
  });

  const gate0 = evaluateGate0PrivatePrerequisites(loaded, {
    releaseProfile: 'full_course',
    persistedSampleFingerprints: options.persistedSampleFingerprints,
    missingItemKeys: options.missingItemKeys,
    hasContract: true,
    requiredFingerprintCount: contract.sampleFingerprintCount,
    fingerprintLabel,
  });

  const gate1Blockers = evaluateGate1InventoryAndSplits(loaded, {
    examContractOverride: contract,
  });

  const gate2Blockers = evaluateGate2ApprovalsAndAdjudications(
    loaded,
    draftQa.adjudicationFlags,
    true,
    {
      missingItemKeys: options.missingItemKeys,
      manifestHashMismatch: options.manifestHashMismatch,
      legacyPre0016ItemHashCandidates: options.legacyPre0016ItemHashCandidates,
      legacyPre0016SupersededWithoutNotesItemIds:
        options.legacyPre0016SupersededWithoutNotesItemIds,
    }
  );

  // DB-only Step sources check using stored lesson_step_sources rows (zero Pinecone calls!)
  const noopIndex: StepSourceIndex = {
    searchDocs: async () => {
      throw new Error('DB-only status gap check must never call Pinecone searchDocs');
    },
    fetchCoreLessonSources: async () => {
      throw new Error('DB-only status gap check must never call Pinecone fetchCoreLessonSources');
    },
  };
  const stepCheck = await checkStepSources(
    loaded,
    namespace,
    noopIndex,
    async () => [...options.storedStepSources],
    contract.guide.docSlug,
    listRegisteredGuideDocSlugs(contract)
  );

  // DB-only Shared Lesson `exam_answer: true` coverage check (blocks under open-course without `--private-dir`)
  const sharedExamAnswerBlockers: QaFinding[] =
    loaded.sharedLessons && loaded.sharedLessons.length > 0
      ? validateSharedLessonExamAnswerCoverage({
          sharedLessons: loaded.sharedLessons,
          entryToItems: loaded.sharedLessonExamAnswers,
          activeTopicTestItemIds: new Set(
            loaded.topicTests.flatMap((tt) =>
              tt.items.filter((i) => i.status === 'active').map((i) => i.item_id)
            )
          ),
          uncoveredSeverity: 'blocker',
        }).map((issue) => ({
          code: issue.code,
          severity: 'blocker' as const,
          category: 'structural_integrity' as const,
          targetType: 'shared_lesson' as const,
          targetId: issue.lessonId,
          message: issue.message,
          detail: { entryKey: issue.entryKey },
        }))
      : [];

  const blockers = [
    ...gate0.blockers,
    ...gate1Blockers,
    ...gate2Blockers,
    ...stepCheck.blockers,
    ...sharedExamAnswerBlockers,
  ];
  const blockerCountsByCode: Record<string, number> = {};
  const blockerCountsByCategory: Record<string, number> = {};
  for (const b of blockers) {
    blockerCountsByCode[b.code] = (blockerCountsByCode[b.code] ?? 0) + 1;
    blockerCountsByCategory[b.category] = (blockerCountsByCategory[b.category] ?? 0) + 1;
  }

  const safe: SafeAggregateOpenGaps = {
    readyToOpen: blockers.length === 0,
    blockerCount: blockers.length,
    blockerCountsByCode,
    blockerCountsByCategory,
  };
  assertNoSecretFields(safe, 'evaluateDbOnlyOpenGaps');
  assertZeroSecretsSerialized(safe, 'evaluateDbOnlyOpenGaps');
  return safe;
}

function normalizeTimestamptzDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function resolveRawOrNormalizedIso(
  dbValue: Date | string,
  rawCandidate: string | undefined
): string {
  const dbDate = normalizeTimestamptzDate(dbValue);
  if (
    typeof rawCandidate === 'string' &&
    rawCandidate.trim().length > 0 &&
    Number.isFinite(Date.parse(rawCandidate)) &&
    Date.parse(rawCandidate) === dbDate.getTime()
  ) {
    return rawCandidate;
  }
  return dbDate.toISOString();
}

/**
 * Reconstructs a full LoadedContentRelease from persisted Postgres rows for `releaseId`
 * in 2 round-trips (using single-client `json_agg` subqueries) so `activateRelease`
 * enforces ALL Release-Blocking Gates (inventory, splits, recomputed Lesson+asset/Scenario/Item
 * approvals, adjudications, manifest_hash integrity, Pinecone anchors & golden eval)
 * without requiring local YAML files on disk.
 */
export async function loadPersistedReleaseForGates(
  client: PoolClient,
  releaseId: string
): Promise<{
  examId: ExamCode;
  loaded: LoadedContentRelease;
  syllabusScope: 'full' | 'subset';
  missingItemKeys: string[];
  persistedSampleFingerprints: PersistedSampleFingerprintsBinding;
  manifestHashMismatch: { stored: string; recomputed: string } | null;
  legacyPre0016ItemHashCandidates: Map<string, Set<string>>;
  legacyPre0016SupersededWithoutNotesItemIds: Set<string>;
  publishedBeforeContentChecks: boolean;
  publishedWithStepSources: boolean;
}> {
  // Query 1: Release control + Course metadata
  const headerRes = await client.query<{
    id: string;
    exam_id: string;
    manifest_hash: string;
    version_label: string;
    manifest_json: Record<string, unknown>;
    course_id: string | null;
    course_title: string | null;
    exam_code: string | null;
    exam_guide_version: string | null;
    course_summary: string | null;
    out_of_scope_rules_json: SyllabusDocument['out_of_scope_rules'] | null;
    metadata_json: Record<string, unknown> | null;
    has_spec5_tables: boolean;
  }>(
    `SELECT r.id,
            r.exam_id,
            r.manifest_hash,
            r.version_label,
            r.manifest_json,
            c.course_id,
            c.title AS course_title,
            c.exam_code,
            c.exam_guide_version,
            c.summary AS course_summary,
            c.out_of_scope_rules_json,
            c.metadata_json,
            (to_regclass('public.guide_differences') IS NOT NULL
              AND to_regclass('public.exam_words') IS NOT NULL
              AND to_regclass('public.item_guide_differences') IS NOT NULL) AS has_spec5_tables
       FROM content_releases r
       LEFT JOIN courses c ON c.content_release_id = r.id
      WHERE r.id = $1
      LIMIT 1`,
    [releaseId]
  );
  const headerRow = headerRes.rows[0];
  if (!headerRow) {
    throw new Error(`Content release "${releaseId}" not found in content_releases`);
  }
  if (!headerRow.course_id) {
    throw new Error(`No course record found for release "${releaseId}"`);
  }

  const examId = normalizeExamCode(headerRow.exam_id);
  const metadataJson = headerRow.metadata_json ?? {};
  const syllabusScope: 'full' | 'subset' =
    metadataJson.syllabus_scope === 'subset' ? 'subset' : 'full';
  const topicLearnerTitles = (
    metadataJson.topic_learner_titles &&
    typeof metadataJson.topic_learner_titles === 'object' &&
    !Array.isArray(metadataJson.topic_learner_titles)
      ? metadataJson.topic_learner_titles
      : {}
  ) as Record<string, string>;
  const topicStudyOrder =
    Array.isArray(metadataJson.topic_study_order) &&
    metadataJson.topic_study_order.length > 0 &&
    metadataJson.topic_study_order.every((id) => typeof id === 'string' && id.trim().length > 0)
      ? (metadataJson.topic_study_order as string[])
      : undefined;

  // Query 2: Fetch all 14 child tables in ONE single-client json_agg round-trip,
  // strictly preserving every original ORDER BY clause.
  type ChildBundleRow = {
    exam_domains: Array<{
      domain_id: string;
      title: string;
      weight_percent: number;
      display_order: number;
    }>;
    task_statements: Array<{
      task_statement_id: string;
      domain_id: string;
      title: string;
      description: string;
      exam_guide_version: string;
      is_v1_2_addition: boolean;
      display_order: number;
    }>;
    topics: Array<{
      topic_id: string;
      domain_id: string;
      title: string;
      summary: string;
      display_order: number;
    }>;
    topic_task_statements: Array<{ topic_id: string; task_statement_id: string }>;
    lessons: Array<{
      lesson_id: string;
      topic_id: string;
      display_order: number;
      blueprint_json: LessonDocument;
      content_sha256: string;
      home_exam_id: string | null;
      course_fit_json: unknown;
    }>;
    task_statement_learner_labels?: Array<{
      task_statement_id: string;
      learner_label: string | null;
    }>;
    lesson_assets: Array<{
      asset_id: string;
      lesson_id: string;
      asset_json: WidgetAssetDocument;
      content_sha256: string;
    }>;
    source_refs: Array<{
      owner_type: string;
      owner_id: string;
      ref_type: 'section_key' | 'doc_slug';
      ref_value: string;
      scope_constraint: 'standard' | 'conceptual_only';
    }>;
    assessment_forms: Array<{
      form_id: string;
      stable_form_id: string;
      form_kind: 'topic_test' | 'mock_exam';
      form_role: 'end_of_topic' | 'mid_topic' | 'mock';
      topic_id: string | null;
      after_lesson_id: string | null;
      title: string;
      slug: string;
      time_limit_seconds: number | null;
      display_order: number;
      description: string;
    }>;
    scenarios: Array<{
      scenario_id: string;
      form_id: string;
      archetype: MockScenarioDocument['archetype'];
      title: string;
      body_markdown: string;
      artifacts_json: MockScenarioDocument['artifacts'];
      display_order: number;
    }>;
    form_items: Array<{
      form_id: string;
      scenario_id: string | null;
      item_id: string;
      display_order: number;
    }>;
    items: Array<{
      item_id: string;
      content_version: number;
      content_sha256: string;
      item_kind: 'topic_test' | 'mock_exam';
      slot_id: string | null;
      supersedes_item_id: string | null;
      supersedes_reason: 'equivalent_refresh' | 'objective_changed' | 'invalid_key' | null;
      supersedes_confirmed_by: string | null;
      supersedes_confirmed_at: Date | string | null;
      supersedes_notes: string | null;
      primary_task_statement_id: string;
      secondary_task_statement_ids: string[];
      difficulty: TopicTestItemDocument['difficulty'];
      stem_markdown: string;
      source_refs_json: SourceRefInput[];
      teaching_steps_json: TeachingStepRef[] | null;
      status: 'active' | 'retired';
      hash_fidelity_json: ItemHashFidelity | null;
    }>;
    item_options: Array<{
      item_id: string;
      option_id: string;
      text_markdown: string;
      distractor_flaw_type: TopicTestItemDocument['options'][number]['distractor_flaw_type'];
      display_order: number;
    }>;
    item_keys: Array<{
      item_id: string;
      correct_option_id: string;
      per_option_rationales_json: Record<string, string>;
      explanation_summary: string;
      grading_source_refs_json: SourceRefInput[];
    }>;
    content_approvals: Array<{
      target_type: ContentApprovalDocument['target_type'];
      target_id: string;
      content_sha256: string;
      approved_by: string;
      approved_at: Date | string;
      adjudications_json: AdjudicationRecordDocument[];
    }>;
    guide_differences?: Array<{
      diff_id: string;
      domain_id: string;
      exam_objective: string;
      situation: string;
      exam_guide_says: string;
      today_says: string;
      lesson_id: string;
      lesson_title: string;
      beat_id: string;
      step_number: number;
      doc_title: string;
      doc_url: string;
      doc_slug: string;
      checked_date: string;
    }>;
    exam_words?: Array<{
      word_id: string;
      word: string;
      plain_sentence: string;
      web_dev_comparison: string | null;
      lesson_id: string;
      lesson_title: string;
      beat_id: string;
      step_number: number;
      doc_url: string;
    }>;
    item_guide_differences?: Array<{
      item_id: string;
      diff_id: string;
    }>;
  };

  const spec5BundleSelectSql = headerRow.has_spec5_tables
    ? `,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC, t.diff_id ASC)
           FROM (
             SELECT diff_id, domain_id, exam_objective,
                    situation, exam_guide_says, today_says,
                    lesson_id, lesson_title, beat_id, step_number,
                    doc_title, doc_url, doc_slug,
                    to_char(checked_date, 'YYYY-MM-DD') AS checked_date,
                    display_order
               FROM guide_differences
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS guide_differences,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC, t.word_id ASC)
           FROM (
             SELECT word_id, word, plain_sentence, web_dev_comparison,
                    lesson_id, lesson_title, beat_id, step_number, doc_url,
                    display_order
               FROM exam_words
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS exam_words,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.item_id ASC)
           FROM (
             SELECT item_id, diff_id
               FROM item_guide_differences
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS item_guide_differences`
    : '';

  const bundleRes = await client.query<ChildBundleRow>(
    `SELECT
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC)
           FROM (
             SELECT domain_id, title, weight_percent, display_order
               FROM exam_domains
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS exam_domains,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC, t.task_statement_id ASC)
           FROM (
             SELECT task_statement_id, domain_id, title, description, exam_guide_version, is_v1_2_addition, display_order
               FROM task_statements
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS task_statements,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC)
           FROM (
             SELECT topic_id, domain_id, title, summary, display_order
               FROM topics
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS topics,
       COALESCE((
         SELECT json_agg(json_build_object('topic_id', t.topic_id, 'task_statement_id', t.task_statement_id) ORDER BY t.display_order ASC)
           FROM (
             SELECT topic_id, task_statement_id, display_order
               FROM topic_task_statements
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS topic_task_statements,
       COALESCE((
         SELECT json_agg(
           json_build_object(
             'task_statement_id', t.task_statement_id,
             'learner_label', t.learner_label
           ) ORDER BY t.display_order ASC, t.task_statement_id ASC
         )
           FROM (
             SELECT task_statement_id,
                    to_jsonb(ts) ->> 'learner_label' AS learner_label,
                    display_order
               FROM task_statements ts
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS task_statement_learner_labels,
       COALESCE((
         SELECT json_agg(
           json_build_object(
             'lesson_id', t.lesson_id,
             'topic_id', t.topic_id,
             'display_order', t.display_order,
             'blueprint_json', t.blueprint_json,
             'content_sha256', t.content_sha256,
             'home_exam_id', t.home_exam_id,
             'course_fit_json', t.course_fit_json
           ) ORDER BY t.display_order ASC, t.lesson_id ASC
         )
           FROM (
             SELECT lesson_id,
                    topic_id,
                    display_order,
                    blueprint_json,
                    content_sha256,
                    to_jsonb(l) ->> 'home_exam_id' AS home_exam_id,
                    to_jsonb(l) -> 'course_fit_json' AS course_fit_json
               FROM lessons l
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS lessons,
       COALESCE((
         SELECT json_agg(json_build_object('asset_id', t.asset_id, 'lesson_id', t.lesson_id, 'asset_json', t.asset_json, 'content_sha256', t.content_sha256) ORDER BY t.display_order ASC, t.asset_id ASC)
           FROM (
             SELECT asset_id, lesson_id, asset_json, content_sha256, display_order
               FROM lesson_assets
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS lesson_assets,
       COALESCE((
         SELECT json_agg(json_build_object('owner_type', t.owner_type, 'owner_id', t.owner_id, 'ref_type', t.ref_type, 'ref_value', t.ref_value, 'scope_constraint', t.scope_constraint) ORDER BY t.display_order ASC)
           FROM (
             SELECT owner_type, owner_id, ref_type, ref_value, scope_constraint, display_order
               FROM source_refs
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS source_refs,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC, t.form_id ASC)
           FROM (
             SELECT form_id, stable_form_id, form_kind, form_role, topic_id, after_lesson_id, title, slug, time_limit_seconds, display_order, description
               FROM assessment_forms
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS assessment_forms,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC, t.scenario_id ASC)
           FROM (
             SELECT scenario_id, form_id, archetype, title, body_markdown, artifacts_json, display_order
               FROM scenarios
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS scenarios,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC)
           FROM (
             SELECT form_id, scenario_id, item_id, display_order
               FROM form_items
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS form_items,
       COALESCE((
         SELECT json_agg(row_to_json(t))
           FROM (
             SELECT item_id, content_version, content_sha256, item_kind, slot_id,
                    supersedes_item_id, supersedes_reason, supersedes_confirmed_by,
                    supersedes_confirmed_at, supersedes_notes,
                    primary_task_statement_id, secondary_task_statement_ids,
                    difficulty, stem_markdown, source_refs_json, teaching_steps_json,
                    status, hash_fidelity_json
               FROM items
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS items,
       COALESCE((
         SELECT json_agg(row_to_json(t) ORDER BY t.display_order ASC)
           FROM (
             SELECT item_id, option_id, text_markdown, distractor_flaw_type, display_order
               FROM item_options
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS item_options,
       COALESCE((
         SELECT json_agg(row_to_json(t))
           FROM (
             SELECT item_id, correct_option_id, per_option_rationales_json,
                    explanation_summary, grading_source_refs_json
               FROM item_keys
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS item_keys,
       COALESCE((
         SELECT json_agg(row_to_json(t))
           FROM (
             SELECT target_type, target_id, content_sha256, approved_by, approved_at, adjudications_json
               FROM content_approvals
              WHERE content_release_id = $1
           ) t
       ), '[]'::json) AS content_approvals${spec5BundleSelectSql}`,
    [releaseId]
  );

  const bundle = bundleRes.rows[0];
  const domainsRows = bundle.exam_domains ?? [];
  const tsRows = bundle.task_statements ?? [];
  const topicsRows = bundle.topics ?? [];
  const topicTsRows = bundle.topic_task_statements ?? [];
  const lessonsRows = bundle.lessons ?? [];
  const assetsRows = bundle.lesson_assets ?? [];
  const sourceRefsRows = bundle.source_refs ?? [];
  const formsRows = bundle.assessment_forms ?? [];
  const scenariosRows = bundle.scenarios ?? [];
  const formItemsRows = bundle.form_items ?? [];
  const itemsRows = bundle.items ?? [];
  const optionsRows = bundle.item_options ?? [];
  const keysRows = bundle.item_keys ?? [];
  const approvalsRows = bundle.content_approvals ?? [];

  const tsByTopic = new Map<string, string[]>();
  for (const row of topicTsRows) {
    const list = tsByTopic.get(row.topic_id) ?? [];
    list.push(row.task_statement_id);
    tsByTopic.set(row.topic_id, list);
  }

  const syllabus: SyllabusDocument = {
    syllabus_scope: syllabusScope,
    course_id: headerRow.course_id,
    title: headerRow.course_title ?? '',
    exam_code: headerRow.exam_code ?? '',
    exam_guide_version: headerRow.exam_guide_version ?? '',
    summary: headerRow.course_summary ?? '',
    exam_domains: domainsRows,
    task_statements: tsRows,
    topics: topicsRows.map((t) => ({
      ...t,
      ...(typeof topicLearnerTitles[t.topic_id] === 'string' && topicLearnerTitles[t.topic_id]
        ? { learner_title: topicLearnerTitles[t.topic_id] }
        : {}),
      task_statement_ids: tsByTopic.get(t.topic_id) ?? [],
    })),
    ...(topicStudyOrder ? { topic_study_order: topicStudyOrder } : {}),
    out_of_scope_rules: headerRow.out_of_scope_rules_json ?? [],
  };

  // Group assets by lesson & recompute exact bundle SHA-256
  const assetsByLesson = new Map<string, LoadedLessonBundle['assets']>();
  for (const row of assetsRows) {
    const list = assetsByLesson.get(row.lesson_id) ?? [];
    list.push({
      asset: row.asset_json,
      contentSha256: computeWidgetAssetSha256(row.asset_json as Record<string, unknown>),
      sourcePath: `db:lesson_assets/${row.asset_id}`,
    });
    assetsByLesson.set(row.lesson_id, list);
  }

  const rawQaMeta = headerRow.manifest_json?.qa_metadata;
  const qaMeta = (
    rawQaMeta && typeof rawQaMeta === 'object' && !Array.isArray(rawQaMeta) ? rawQaMeta : {}
  ) as {
    canonical_manifest_check_v1?: boolean;
    content_checks_v1?: boolean;
    step_sources_v1?: boolean;
    blind_solve_reviews?: BlindSolveRecordDocument[];
    sample_fingerprints_checked?: number;
    sample_fingerprints_digest_sha256?: string;
    sample_fingerprints_bound_manifest_hash?: string;
    sample_fingerprints_binding_sha256?: string;
    approval_approved_at_raw?: Record<string, string>;
    approval_blind_solve?: Record<
      string,
      {
        blind_solve_status?: ContentApprovalDocument['blind_solve_status'];
        blind_solver?: string;
        blind_solved_at?: string;
        blind_solve_selected_option_id?: string;
      }
    >;
    section_17_boundary_notes?: {
      scenarios?: Record<string, string>;
      items?: Record<string, string>;
    };
    shared_lesson_exam_answers?: Record<string, string[]>;
  };

  const taskStatementLearnerLabels: Record<string, string> = {};
  for (const row of bundle.task_statement_learner_labels ?? []) {
    if (typeof row.learner_label === 'string' && row.learner_label.trim().length > 0) {
      taskStatementLearnerLabels[row.task_statement_id] = row.learner_label.trim();
    }
  }

  let persistedSharedLessonExamAnswers: Record<string, string[]> | undefined;
  if (
    qaMeta.shared_lesson_exam_answers &&
    typeof qaMeta.shared_lesson_exam_answers === 'object' &&
    !Array.isArray(qaMeta.shared_lesson_exam_answers)
  ) {
    const rawMap: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(qaMeta.shared_lesson_exam_answers)) {
      if (Array.isArray(v)) {
        rawMap[k] = v.filter((id): id is string => typeof id === 'string');
      }
    }
    persistedSharedLessonExamAnswers = normalizeSharedLessonExamAnswersMap(rawMap);
  }

  const persistedSampleFingerprints: PersistedSampleFingerprintsBinding = {
    checkedCount:
      typeof qaMeta.sample_fingerprints_checked === 'number'
        ? qaMeta.sample_fingerprints_checked
        : 0,
    digestSha256:
      typeof qaMeta.sample_fingerprints_digest_sha256 === 'string'
        ? qaMeta.sample_fingerprints_digest_sha256
        : null,
    boundManifestHash:
      typeof qaMeta.sample_fingerprints_bound_manifest_hash === 'string'
        ? qaMeta.sample_fingerprints_bound_manifest_hash
        : null,
    bindingSha256:
      typeof qaMeta.sample_fingerprints_binding_sha256 === 'string'
        ? qaMeta.sample_fingerprints_binding_sha256
        : null,
  };

  const reconstructedSharedLessons: NormalizedSharedLessonEntry[] = [];
  const lessons: LoadedLessonBundle[] = lessonsRows.map((row) => {
    const lessonAssets = assetsByLesson.get(row.lesson_id) ?? [];
    if (row.home_exam_id) {
      const homeExamId = normalizeExamCode(row.home_exam_id);
      const entry = reconstructSharedLessonEntryFromRow({
        lesson_id: row.lesson_id,
        topic_id: row.topic_id,
        display_order: Number(row.display_order),
        course_fit_json: row.course_fit_json,
      });
      const homeGuide = resolveHomeGuideMetadata(homeExamId);
      const built = buildLoadedSharedLessonCopy({
        homeExamId,
        homeLesson: row.blueprint_json,
        entry,
        homeGuide,
      });
      reconstructedSharedLessons.push(built.sharedCopy.entry);
      return {
        lesson: row.blueprint_json,
        assets: lessonAssets,
        contentSha256: row.content_sha256,
        sourcePath: `db:lessons/${row.lesson_id}`,
        sharedCopy: built.sharedCopy,
      };
    }
    // Note: keep stored row.content_sha256 so Gate 2 detects any mismatch between stored hash, recomputed hash, and approval hash!
    return {
      lesson: row.blueprint_json,
      assets: lessonAssets,
      contentSha256: row.content_sha256,
      sourcePath: `db:lessons/${row.lesson_id}`,
    };
  });
  reconstructedSharedLessons.sort((a, b) =>
    a.lesson_id < b.lesson_id ? -1 : a.lesson_id > b.lesson_id ? 1 : 0
  );

  // Group options, keys, and source_refs
  const rawOptionsByItem = new Map<string, ChildBundleRow['item_options']>();
  for (const opt of optionsRows) {
    const list = rawOptionsByItem.get(opt.item_id) ?? [];
    list.push(opt);
    rawOptionsByItem.set(opt.item_id, list);
  }

  const keyByItem = new Map(keysRows.map((k) => [k.item_id, k]));
  const itemRowById = new Map(itemsRows.map((i) => [i.item_id, i]));
  const itemHashes = new Map(itemsRows.map((i) => [i.item_id, i.content_sha256]));
  const missingItemKeys: string[] = [];
  const legacyPre0016ItemHashCandidates = new Map<string, Set<string>>();
  const legacyPre0016SupersededWithoutNotesItemIds = new Set<string>();

  const buildItemDoc = (itemId: string): TopicTestItemDocument | MockExamItemDocument => {
    const row = itemRowById.get(itemId)!;
    const keyRow = keyByItem.get(itemId);
    const rawOpts = rawOptionsByItem.get(itemId) ?? [];
    const fidelity = row.hash_fidelity_json ?? null;

    if (!keyRow) {
      missingItemKeys.push(itemId);
    }

    const boundaryNote = qaMeta.section_17_boundary_notes?.items?.[itemId];
    const answerKey = keyRow
      ? {
          correct_option_id: keyRow.correct_option_id,
          per_option_rationales: keyRow.per_option_rationales_json,
          explanation_summary: keyRow.explanation_summary,
          grading_source_refs: keyRow.grading_source_refs_json,
        }
      : {
          correct_option_id: rawOpts[0]?.option_id ?? 'opt_missingkey',
          per_option_rationales: {},
          explanation_summary: 'Missing server-only item_keys record.',
          grading_source_refs: [],
        };

    // The column is NOT NULL, so anything but `[]` was authored or tampered with. Pass it through
    // as is, even when it is not an array, so Gate 2 sees a hash mismatch instead of nothing.
    const rawTeachingSteps = row.teaching_steps_json;
    const hasTeachingSteps = !Array.isArray(rawTeachingSteps) || rawTeachingSteps.length > 0;

    const assembleItemDoc = (opts: {
      slotIdMode: 'value' | 'null' | 'omitted';
      omitFlawOptionIds: ReadonlySet<string>;
      supersedesConfirmedAt: string | undefined;
      includeTeachingSteps: boolean;
    }): TopicTestItemDocument | MockExamItemDocument =>
      ({
        item_id: row.item_id,
        content_version: row.content_version,
        ...(row.supersedes_item_id && row.supersedes_reason
          ? {
              supersedes: {
                item_id: row.supersedes_item_id,
                reason: row.supersedes_reason,
                ...(row.supersedes_confirmed_by
                  ? { confirmed_by: row.supersedes_confirmed_by }
                  : {}),
                ...(opts.supersedesConfirmedAt
                  ? { confirmed_at: opts.supersedesConfirmedAt }
                  : {}),
                ...(row.supersedes_notes !== null && row.supersedes_notes !== undefined
                  ? { notes: row.supersedes_notes }
                  : {}),
              },
            }
          : {}),
        primary_task_statement_id: row.primary_task_statement_id,
        secondary_task_statement_ids: row.secondary_task_statement_ids ?? [],
        difficulty: row.difficulty,
        stem_markdown: row.stem_markdown,
        source_refs: row.source_refs_json ?? [],
        ...(opts.includeTeachingSteps ? { teaching_steps: rawTeachingSteps } : {}),
        status: row.status,
        ...(boundaryNote ? { section_17_boundary_note: boundaryNote } : {}),
        ...(opts.slotIdMode === 'value'
          ? { slot_id: row.slot_id }
          : opts.slotIdMode === 'null'
            ? { slot_id: null }
            : {}),
        options: rawOpts.map((opt) => ({
          option_id: opt.option_id,
          text_markdown: opt.text_markdown,
          ...(opt.distractor_flaw_type !== null && opt.distractor_flaw_type !== undefined
            ? { distractor_flaw_type: opt.distractor_flaw_type }
            : opts.omitFlawOptionIds.has(opt.option_id)
              ? {}
              : { distractor_flaw_type: null }),
        })),
        answer_key: answerKey,
      }) as TopicTestItemDocument | MockExamItemDocument;

    // Post-0016 rows (`hash_fidelity_json !== null`): exact single canonical reconstruction & strict single-hash verification
    if (fidelity !== null) {
      const omittedFlawSet = new Set(fidelity.omitted_flaw_option_ids ?? []);
      const supersedesConfirmedAt =
        row.supersedes_confirmed_at !== null && row.supersedes_confirmed_at !== undefined
          ? resolveRawOrNormalizedIso(
              row.supersedes_confirmed_at,
              fidelity.supersedes_confirmed_at_raw
            )
          : undefined;
      return assembleItemDoc({
        slotIdMode:
          row.slot_id !== null && row.slot_id !== undefined
            ? 'value'
            : fidelity.slot_id_explicit_null === true
              ? 'null'
              : 'omitted',
        omitFlawOptionIds: omittedFlawSet,
        supersedesConfirmedAt,
        includeTeachingSteps:
          fidelity.teaching_steps_present === true || hasTeachingSteps,
      });
    }

    // Legacy pre-0016 rows (`hash_fidelity_json === null`): enumerate ONLY the narrow pre-0016
    // lossless representation variants so existing Production releases pass Gate 2 without
    // weakening live DB tamper detection on stem, options, distractor flaws, keys, or explanations.
    const slotModes: Array<'value' | 'null' | 'omitted'> =
      row.slot_id !== null && row.slot_id !== undefined ? ['value'] : ['omitted', 'null'];

    const correctOptWithNullFlaw = keyRow
      ? rawOpts.find(
          (o) =>
            o.option_id === keyRow.correct_option_id &&
            (o.distractor_flaw_type === null || o.distractor_flaw_type === undefined)
        )
      : undefined;
    const flawOptionSets: Array<ReadonlySet<string>> = correctOptWithNullFlaw
      ? [new Set<string>(), new Set<string>([correctOptWithNullFlaw.option_id])]
      : [new Set<string>()];

    let confirmedAtVariants: Array<string | undefined> = [undefined];
    if (
      row.supersedes_item_id &&
      row.supersedes_reason &&
      row.supersedes_confirmed_at !== null &&
      row.supersedes_confirmed_at !== undefined
    ) {
      const iso = normalizeTimestamptzDate(row.supersedes_confirmed_at).toISOString();
      confirmedAtVariants = iso.endsWith('.000Z') ? [iso, `${iso.slice(0, -5)}Z`] : [iso];
    }

    if (row.supersedes_item_id && row.supersedes_reason && row.supersedes_notes === null) {
      legacyPre0016SupersededWithoutNotesItemIds.add(itemId);
    }

    const candidateHashes = new Set<string>();
    let matchedDoc: TopicTestItemDocument | MockExamItemDocument | null = null;
    let defaultDoc: TopicTestItemDocument | MockExamItemDocument | null = null;

    for (const slotIdMode of slotModes) {
      for (const omitFlawOptionIds of flawOptionSets) {
        for (const supersedesConfirmedAt of confirmedAtVariants) {
          const candidateDoc = assembleItemDoc({
            slotIdMode,
            omitFlawOptionIds,
            supersedesConfirmedAt,
            includeTeachingSteps: hasTeachingSteps,
          });
          const candidateHash = computeItemContentSha256(candidateDoc as Record<string, unknown>);
          candidateHashes.add(candidateHash);
          if (!defaultDoc) {
            defaultDoc = candidateDoc;
          }
          if (!matchedDoc && candidateHash === row.content_sha256) {
            matchedDoc = candidateDoc;
          }
        }
      }
    }

    legacyPre0016ItemHashCandidates.set(itemId, candidateHashes);
    return matchedDoc ?? defaultDoc!;
  };

  const scenarioRefsById = new Map<string, SourceRefInput[]>();
  for (const r of sourceRefsRows) {
    if (r.owner_type === 'scenario') {
      const list = scenarioRefsById.get(r.owner_id) ?? [];
      list.push({
        ref_type: r.ref_type,
        ref_value: r.ref_value,
        scope_constraint: r.scope_constraint,
      });
      scenarioRefsById.set(r.owner_id, list);
    }
  }

  const formItemsByForm = new Map<string, ChildBundleRow['form_items']>();
  for (const fi of formItemsRows) {
    const list = formItemsByForm.get(fi.form_id) ?? [];
    list.push(fi);
    formItemsByForm.set(fi.form_id, list);
  }

  const scenariosByForm = new Map<string, ChildBundleRow['scenarios']>();
  for (const s of scenariosRows) {
    const list = scenariosByForm.get(s.form_id) ?? [];
    list.push(s);
    scenariosByForm.set(s.form_id, list);
  }

  const topicTests: TopicTestDocument[] = [];
  const mockExams: ResolvedMockExamDocument[] = [];
  const scenarioHashes = new Map<string, string>();

  for (const form of formsRows) {
    const fis = formItemsByForm.get(form.form_id) ?? [];
    if (form.form_kind === 'topic_test' && form.topic_id) {
      topicTests.push({
        form_id: form.form_id,
        stable_form_id: form.stable_form_id,
        form_kind: 'topic_test',
        form_role: form.form_role as 'end_of_topic' | 'mid_topic',
        topic_id: form.topic_id,
        ...(form.after_lesson_id ? { after_lesson_id: form.after_lesson_id } : {}),
        title: form.title,
        slug: form.slug,
        display_order: form.display_order,
        description: form.description,
        items: fis.map((fi) => buildItemDoc(fi.item_id) as TopicTestItemDocument),
      });
    } else if (form.form_kind === 'mock_exam') {
      const formScens = scenariosByForm.get(form.form_id) ?? [];
      const resolvedScenarios: MockScenarioDocument[] = formScens.map((s) => {
        const scenItems = fis
          .filter((fi) => fi.scenario_id === s.scenario_id)
          .map((fi) => buildItemDoc(fi.item_id) as MockExamItemDocument);
        const boundaryNote = qaMeta.section_17_boundary_notes?.scenarios?.[s.scenario_id];
        const doc: MockScenarioDocument = {
          scenario_id: s.scenario_id,
          archetype: s.archetype,
          title: s.title,
          body_markdown: s.body_markdown,
          artifacts: s.artifacts_json ?? [],
          source_refs: scenarioRefsById.get(s.scenario_id) ?? [],
          display_order: s.display_order,
          ...(boundaryNote ? { section_17_boundary_note: boundaryNote } : {}),
          items: scenItems,
        };
        scenarioHashes.set(s.scenario_id, computeScenarioContentSha256(doc));
        return doc;
      });
      mockExams.push({
        form_id: form.form_id,
        stable_form_id: form.stable_form_id,
        form_kind: 'mock_exam',
        form_role: 'mock',
        title: form.title,
        slug: form.slug,
        time_limit_seconds: 7200,
        display_order: form.display_order,
        description: form.description,
        scenarios: resolvedScenarios,
      });
    }
  }

  const approvals: ContentApprovalDocument[] = approvalsRows.map((a) => {
    const key = `${a.target_type}:${a.target_id}`;
    const blindMeta = qaMeta.approval_blind_solve?.[key];
    return {
      target_type: a.target_type,
      target_id: a.target_id,
      content_sha256: a.content_sha256,
      approved_by: a.approved_by,
      approved_at: resolveRawOrNormalizedIso(a.approved_at, qaMeta.approval_approved_at_raw?.[key]),
      ...(blindMeta?.blind_solve_status ? { blind_solve_status: blindMeta.blind_solve_status } : {}),
      ...(blindMeta?.blind_solver ? { blind_solver: blindMeta.blind_solver } : {}),
      ...(blindMeta?.blind_solved_at ? { blind_solved_at: blindMeta.blind_solved_at } : {}),
      ...(blindMeta?.blind_solve_selected_option_id
        ? { blind_solve_selected_option_id: blindMeta.blind_solve_selected_option_id }
        : {}),
      adjudications: a.adjudications_json ?? [],
    };
  });

  const blindSolveReviews = qaMeta.blind_solve_reviews ?? [];

  // Optional Spec 5 #187/#188 tables loaded inside Query 2 above (safe on pre-0032 databases).
  const guideDifferences: GuideDifferenceEntryDocument[] = (bundle.guide_differences ?? []).map(
    (r) => ({
      id: r.diff_id,
      domain_id: r.domain_id,
      exam_objective: r.exam_objective,
      situation: r.situation,
      exam_guide_says: r.exam_guide_says,
      today_says: r.today_says,
      lesson_id: r.lesson_id,
      lesson_title: r.lesson_title,
      beat_id: r.beat_id,
      step_number: Number(r.step_number),
      doc_title: r.doc_title,
      doc_url: r.doc_url,
      doc_slug: r.doc_slug,
      checked_date: r.checked_date,
    })
  );
  const examWords: ExamWordEntryDocument[] = (bundle.exam_words ?? []).map((r) => ({
    id: r.word_id,
    word: r.word,
    plain_sentence: r.plain_sentence,
    ...(r.web_dev_comparison ? { web_dev_comparison: r.web_dev_comparison } : {}),
    lesson_id: r.lesson_id,
    lesson_title: r.lesson_title,
    beat_id: r.beat_id,
    step_number: Number(r.step_number),
    doc_url: r.doc_url,
  }));
  const questionDifferences: Record<string, string> = Object.fromEntries(
    (bundle.item_guide_differences ?? []).map((r) => [r.item_id, r.diff_id])
  );

  // Recompute canonical release manifest_hash from live DB rows (using live recomputed Lesson bundle hashes)
  const recomputedManifestHash = computeReleaseManifestHash({
    version_label: headerRow.version_label,
    syllabus,
    lessons: lessons.map((l) => ({
      lesson_id: l.lesson.lesson_id,
      content_sha256: computeLessonBundleSha256(
        l.lesson as Record<string, unknown>,
        l.assets.map((a) => a.asset)
      ),
      lesson: l.lesson,
      assets: l.assets.map((a) => ({
        asset_id: a.asset.asset_id,
        content_sha256: a.contentSha256,
        asset: a.asset,
      })),
    })),
    topic_tests: topicTests.map((tt) => ({ form_id: tt.form_id, data: tt })),
    mock_exams: mockExams.map((me) => ({ form_id: me.form_id, data: me })),
    approvals: approvals.map((a) => ({
      target_type: a.target_type,
      target_id: a.target_id,
      data: a,
    })),
    blind_solve_reviews: blindSolveReviews,
    ...(guideDifferences.length > 0
      ? {
          guide_differences: guideDifferences.map((d, idx) => ({
            diff_id: d.id,
            domain_id: d.domain_id,
            exam_objective: d.exam_objective,
            situation: d.situation,
            exam_guide_says: d.exam_guide_says,
            today_says: d.today_says,
            lesson_id: d.lesson_id,
            lesson_title: d.lesson_title,
            beat_id: d.beat_id,
            step_number: d.step_number,
            doc_title: d.doc_title,
            doc_url: d.doc_url,
            doc_slug: d.doc_slug,
            checked_date: d.checked_date,
            display_order: idx,
          })),
        }
      : {}),
    ...(examWords.length > 0
      ? {
          exam_words: examWords.map((w, idx) => ({
            word_id: w.id,
            word: w.word,
            plain_sentence: w.plain_sentence,
            web_dev_comparison: w.web_dev_comparison ?? null,
            lesson_id: w.lesson_id,
            lesson_title: w.lesson_title,
            beat_id: w.beat_id,
            step_number: w.step_number,
            doc_url: w.doc_url,
            display_order: idx,
          })),
        }
      : {}),
    ...(Object.keys(questionDifferences).length > 0
      ? {
          question_differences: Object.entries(questionDifferences).map(([item_id, diff_id]) => ({
            item_id,
            diff_id,
          })),
        }
      : {}),
    ...(reconstructedSharedLessons.length > 0
      ? { shared_lessons: reconstructedSharedLessons }
      : {}),
    ...(persistedSharedLessonExamAnswers &&
    Object.keys(persistedSharedLessonExamAnswers).length > 0
      ? { shared_lesson_exam_answers: persistedSharedLessonExamAnswers }
      : {}),
  });

  const hasCanonicalManifestFidelity =
    qaMeta.canonical_manifest_check_v1 === true ||
    qaMeta.approval_approved_at_raw !== undefined ||
    itemsRows.some((i) => i.hash_fidelity_json !== null);

  let manifestHashMismatch: { stored: string; recomputed: string } | null = null;
  if (!headerRow.manifest_hash || !/^[a-f0-9]{64}$/.test(headerRow.manifest_hash)) {
    manifestHashMismatch = {
      stored: headerRow.manifest_hash ?? '',
      recomputed: recomputedManifestHash,
    };
  } else if (hasCanonicalManifestFidelity && recomputedManifestHash !== headerRow.manifest_hash) {
    manifestHashMismatch = {
      stored: headerRow.manifest_hash,
      recomputed: recomputedManifestHash,
    };
  }

  const loaded: LoadedContentRelease = {
    manifest: {
      schema_version: 1,
      version_label: headerRow.version_label,
      pinecone_namespace: String(headerRow.manifest_json?.pinecone_namespace ?? ''),
      syllabus: String(headerRow.manifest_json?.syllabus ?? 'syllabus.yaml'),
      lessons: Array.isArray(headerRow.manifest_json?.lessons)
        ? (headerRow.manifest_json.lessons as string[])
        : [],
      widget_assets: Array.isArray(headerRow.manifest_json?.widget_assets)
        ? (headerRow.manifest_json.widget_assets as string[])
        : [],
      topic_tests: Array.isArray(headerRow.manifest_json?.topic_tests)
        ? (headerRow.manifest_json.topic_tests as string[])
        : [],
      mock_exams: Array.isArray(headerRow.manifest_json?.mock_exams)
        ? (headerRow.manifest_json.mock_exams as string[])
        : [],
      approvals: String(headerRow.manifest_json?.approvals ?? 'approvals.yaml'),
      ...(typeof headerRow.manifest_json?.guide_differences === 'string'
        ? { guide_differences: headerRow.manifest_json.guide_differences }
        : {}),
      ...(typeof headerRow.manifest_json?.exam_words === 'string'
        ? { exam_words: headerRow.manifest_json.exam_words }
        : {}),
      ...(typeof headerRow.manifest_json?.question_differences === 'string'
        ? { question_differences: headerRow.manifest_json.question_differences }
        : {}),
      ...(typeof headerRow.manifest_json?.shared_lessons === 'string'
        ? { shared_lessons: headerRow.manifest_json.shared_lessons }
        : {}),
      ...(typeof headerRow.manifest_json?.shared_lesson_exam_answers === 'string'
        ? { shared_lesson_exam_answers: headerRow.manifest_json.shared_lesson_exam_answers }
        : {}),
    },
    manifestHash: headerRow.manifest_hash || recomputedManifestHash,
    syllabus,
    lessons,
    topicTests,
    mockExams,
    approvals,
    blindSolveReviews,
    itemHashes,
    scenarioHashes,
    guideDifferences,
    examWords,
    questionDifferences,
    ...(reconstructedSharedLessons.length > 0
      ? { sharedLessons: reconstructedSharedLessons }
      : {}),
    ...(persistedSharedLessonExamAnswers
      ? { sharedLessonExamAnswers: persistedSharedLessonExamAnswers }
      : {}),
    ...(Object.keys(taskStatementLearnerLabels).length > 0
      ? { taskStatementLearnerLabels }
      : {}),
  };

  return {
    examId,
    loaded,
    syllabusScope,
    missingItemKeys,
    persistedSampleFingerprints,
    manifestHashMismatch,
    legacyPre0016ItemHashCandidates,
    legacyPre0016SupersededWithoutNotesItemIds,
    publishedBeforeContentChecks: qaMeta.content_checks_v1 !== true,
    publishedWithStepSources: qaMeta.step_sources_v1 === true,
  };
}
