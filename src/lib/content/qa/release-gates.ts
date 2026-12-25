import type { PoolClient } from 'pg';
import {
  computeLessonBundleSha256,
  computeReleaseManifestHash,
  computeWidgetAssetSha256,
} from '@/lib/content/hash';
import {
  computeScenarioContentSha256,
  type LoadedContentRelease,
  type LoadedLessonBundle,
} from '@/lib/content/loader';
import {
  CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS,
  type AdjudicationRecordDocument,
  type BlindSolveRecordDocument,
  type ContentApprovalDocument,
  type LessonDocument,
  type MockExamItemDocument,
  type MockScenarioDocument,
  type ResolvedMockExamDocument,
  type SourceRefInput,
  type SyllabusDocument,
  type TopicTestDocument,
  type TopicTestItemDocument,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import {
  DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
  fetchCoreLessonSources,
  getListedDocumentSlugs,
  getSourceRefDocSlug,
  searchDocs,
  selectPreloadChunks,
  type RetrievedChunk,
  type SourceRef,
} from '@/lib/pinecone/client';
import { detectOutOfScopeSubtree } from '@/lib/pinecone/corpus-manifest';
import { runRetrievalEval } from '@/lib/pinecone/eval';
import type { GoldenRetrievalQuery } from '@/lib/pinecone/golden-queries';
import { getPineconeAdapter, type PineconeTestAdapter } from '@/lib/testing/adapters';
import {
  CANONICAL_EXAM_GUIDE_SAMPLE_COUNT,
  computeSampleFingerprintsReleaseBinding,
  validateCanonicalSampleFingerprints,
  type SampleQuestionFingerprint,
} from './fingerprints';
import type { QaFinding, ReleaseGatesReport } from './types';
import { runDraftPrQaOnLoadedRelease } from './validator';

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

export interface PersistedSampleFingerprintsBinding {
  checkedCount: number;
  digestSha256: string | null;
  boundManifestHash: string | null;
  bindingSha256: string | null;
}

export interface EvaluateReleaseGatesOptions {
  loaded: LoadedContentRelease;
  namespace: string;
  releaseProfile: 'full_course' | 'fixture_slice';
  publicDir?: string;
  privateDir?: string;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  /** Persisted immutable 12-fingerprint release binding metadata (from Postgres on `activate`). */
  persistedSampleFingerprints?: PersistedSampleFingerprintsBinding;
  /** Any persisted items missing server-only `item_keys` rows (detected from Postgres on `activate`). */
  missingItemKeys?: ReadonlyArray<string>;
  pineconeAdapter?: PineconeTestAdapter;
  goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
  enforceLatencyGate?: boolean;
}

function evaluateGate0PrivatePrerequisites(
  loaded: LoadedContentRelease,
  options: {
    sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
    persistedSampleFingerprints?: PersistedSampleFingerprintsBinding;
    missingItemKeys?: ReadonlyArray<string>;
  }
): { blockers: QaFinding[]; sampleFingerprintsChecked: number } {
  const blockers: QaFinding[] = [];

  // 1. Private graded bank completeness (Topic Tests + Mock Exams + server-only item_keys)
  if (loaded.topicTests.length === 0 || loaded.mockExams.length === 0) {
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

  // 2. Canonical 12 distinct Exam Guide v1.2 sample fingerprints + immutable release binding
  const provided = options.sampleFingerprints;
  const persisted = options.persistedSampleFingerprints;
  let checkedCount = 0;

  if (provided !== undefined) {
    const check = validateCanonicalSampleFingerprints(provided);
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
            'Provided 12-sample fingerprints digest does not match the immutable release binding persisted at publish time',
        });
      }
    }
  } else if (persisted) {
    checkedCount = persisted.checkedCount;
    if (
      persisted.checkedCount < CANONICAL_EXAM_GUIDE_SAMPLE_COUNT ||
      !persisted.digestSha256 ||
      !/^[a-f0-9]{64}$/.test(persisted.digestSha256)
    ) {
      blockers.push({
        code: 'GATE0_MISSING_SAMPLE_FINGERPRINTS',
        severity: 'blocker',
        category: 'private_prerequisites',
        targetType: 'course',
        targetId: loaded.syllabus.course_id,
        message: `Persisted release lacks verified ${CANONICAL_EXAM_GUIDE_SAMPLE_COUNT}-fingerprint canonical Exam Guide v1.2 check (recorded count=${persisted.checkedCount})`,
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
            'Persisted 12-sample fingerprints release binding digest does not match immutable release manifest_hash',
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
      message: `Full-course release requires ${CANONICAL_EXAM_GUIDE_SAMPLE_COUNT} distinct canonical Exam Guide v1.2 sample fingerprints`,
    });
  }

  return { blockers, sampleFingerprintsChecked: checkedCount };
}

function hasValidAdjudication(
  approval: ContentApprovalDocument | undefined,
  category: AdjudicationRecordDocument['category']
): boolean {
  if (!approval) return false;
  return approval.adjudications.some((adj) => {
    if (adj.category !== category) return false;
    const hasReviewer = Boolean(adj.reviewer?.trim());
    const hasTimestamp = Boolean((adj.adjudicated_at ?? adj.reviewed_at)?.trim());
    const hasResolution = Boolean((adj.resolution ?? adj.status)?.trim());
    const hasRationale = Boolean((adj.rationale ?? adj.notes)?.trim());
    return hasReviewer && hasTimestamp && hasResolution && hasRationale;
  });
}

function evaluateGate1InventoryAndSplits(loaded: LoadedContentRelease): QaFinding[] {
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

    // Exact 16 / 11 / 12 / 12 / 9 Exam Domain split
    const domainCounts: Record<string, number> = { d1: 0, d2: 0, d3: 0, d4: 0, d5: 0 };
    const tsInMock = new Set<string>();
    for (const item of mockItems) {
      const d = `d${item.primary_task_statement_id.split('.')[0]}`;
      if (d in domainCounts) domainCounts[d] += 1;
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
  requireScenarioApprovals: boolean
): QaFinding[] {
  const blockers: QaFinding[] = [];
  const approvalByKey = new Map(
    loaded.approvals.map((a) => [`${a.target_type}:${a.target_id}`, a])
  );

  // 1. Exact-revision content_sha256 approval for every Lesson (+ ALL referenced widget assets!)
  for (const lessonBundle of loaded.lessons) {
    const computedBundleHash = computeLessonBundleSha256(
      lessonBundle.lesson as Record<string, unknown>,
      lessonBundle.assets.map((a) => a.asset)
    );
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

  // 2. Exact-revision content_sha256 approval for every Item (Topic Test + Mock Exam)
  const itemById = new Map<string, TopicTestItemDocument | MockExamItemDocument>();
  for (const tt of loaded.topicTests) {
    for (const item of tt.items) itemById.set(item.item_id, item);
  }
  for (const mock of loaded.mockExams) {
    for (const scen of mock.scenarios) {
      for (const item of scen.items) itemById.set(item.item_id, item);
    }
  }

  for (const [itemId, expectedHash] of loaded.itemHashes) {
    const key = `item:${itemId}`;
    const approval = approvalByKey.get(key);
    if (!approval) {
      blockers.push({
        code: 'GATE2_MISSING_APPROVAL',
        severity: 'blocker',
        category: 'approvals',
        targetType: 'item',
        targetId: itemId,
        message: `Missing exact-revision content_sha256 approval for ${key} (expected ${expectedHash})`,
      });
    } else if (approval.content_sha256 !== expectedHash) {
      blockers.push({
        code: 'GATE2_APPROVAL_HASH_MISMATCH',
        severity: 'blocker',
        category: 'approvals',
        targetType: 'item',
        targetId: itemId,
        message: `Stale Item approval for ${key}: approval=${approval.content_sha256}, computed=${expectedHash}`,
      });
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

  // 4. Required written human adjudications:
  // 4a. Near-duplicate pairs
  for (const pair of adjudicationFlags.nearDuplicates) {
    const okA = hasValidAdjudication(approvalByKey.get(`item:${pair.itemA}`), 'near_duplicate');
    const okB = hasValidAdjudication(approvalByKey.get(`item:${pair.itemB}`), 'near_duplicate');
    if (!okA && !okB) {
      blockers.push({
        code: 'GATE2_MISSING_NEAR_DUPLICATE_ADJUDICATION',
        severity: 'blocker',
        category: 'adjudication',
        targetType: 'item',
        targetId: pair.itemA,
        message: `Near-duplicate pair ("${pair.itemA}", "${pair.itemB}", Jaccard=${pair.similarity}) lacks written human near_duplicate adjudication`,
        detail: { ...pair },
      });
    }
  }

  // 4b. §17 scope boundary flags
  const checkedSec17Targets = new Set<string>();
  for (const flag of adjudicationFlags.section17BoundaryFlags) {
    const key = `${flag.targetType}:${flag.targetId}`;
    if (checkedSec17Targets.has(key)) continue;
    checkedSec17Targets.add(key);

    const approval =
      approvalByKey.get(key) ??
      (flag.targetType === 'lesson_asset'
        ? loaded.lessons
            .filter((l) => l.assets.some((a) => a.asset.asset_id === flag.targetId))
            .map((l) => approvalByKey.get(`lesson:${l.lesson.lesson_id}`))
            .find(Boolean)
        : undefined);

    if (!hasValidAdjudication(approval, 'section_17_scope')) {
      blockers.push({
        code: 'GATE2_MISSING_SECTION_17_ADJUDICATION',
        severity: 'blocker',
        category: 'adjudication',
        targetType: flag.targetType,
        targetId: flag.targetId,
        message: `§17 scope boundary flag on ${key} (${flag.field}) lacks written human section_17_scope adjudication`,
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
    if (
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
        message: `Key-free blind-solve disagreement on item "${itemId}" lacks written human blind_solve_disagreement adjudication`,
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
          message: `equivalent_refresh slot_id carry-forward on item "${itemId}" lacks written human equivalent_refresh adjudication record`,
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
}

function collectAllReleaseSourceRefs(loaded: LoadedContentRelease): OwnedSourceRef[] {
  const out: OwnedSourceRef[] = [];

  for (const bundle of loaded.lessons) {
    for (const ref of bundle.lesson.core_source_refs) {
      out.push({ ownerType: 'lesson', ownerId: bundle.lesson.lesson_id, ref });
    }
    for (const loadedAsset of bundle.assets) {
      for (const ref of loadedAsset.asset.source_refs) {
        out.push({ ownerType: 'lesson_asset', ownerId: loadedAsset.asset.asset_id, ref });
      }
      if (loadedAsset.asset.widget_kind === 'concept_check') {
        for (const ref of loadedAsset.asset.server_only.grading_source_refs) {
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

async function evaluateGate3PineconeAnchorsAndEval(
  loaded: LoadedContentRelease,
  namespace: string,
  options: {
    pineconeAdapter?: PineconeTestAdapter;
    goldenQueries?: ReadonlyArray<GoldenRetrievalQuery>;
    enforceLatencyGate?: boolean;
  }
): Promise<{
  blockers: QaFinding[];
  checkedSourceRefs: number;
  unresolvedRefs: number;
  checkedLessonsPreload: number;
  lessonPreloadGaps: number;
  retrievalEvalReport?: ReleaseGatesReport['retrievalEvalReport'];
  retrievalEvalSummary?: ReleaseGatesReport['gates']['pineconeAnchorsAndEval']['retrievalEval'];
}> {
  const blockers: QaFinding[] = [];
  const adapter = options.pineconeAdapter ?? getPineconeAdapter();

  const fetchRefsFn = adapter
    ? (
        refs: SourceRef[],
        opts?: { namespace?: string; maxChunks?: number; taskStatementIds?: ReadonlyArray<string> }
      ) => adapter.fetchCoreLessonSources(refs, opts)
    : (
        refs: SourceRef[],
        opts?: { namespace?: string; maxChunks?: number; taskStatementIds?: ReadonlyArray<string> }
      ) => fetchCoreLessonSources(refs, opts);

  const searchFn = adapter
    ? (params: Parameters<typeof searchDocs>[0]) => adapter.searchDocs(params)
    : (params: Parameters<typeof searchDocs>[0]) => searchDocs(params);

  const ownedRefs = collectAllReleaseSourceRefs(loaded);

  // Deduplicate unique Pinecone SourceRefs
  const uniqueRefMap = new Map<string, SourceRef>();
  for (const entry of ownedRefs) {
    const key = `${entry.ref.ref_type}:${entry.ref.ref_value}`;
    if (!uniqueRefMap.has(key)) {
      uniqueRefMap.set(
        key,
        entry.ref.ref_type === 'section_key'
          ? { type: 'section', sectionKey: entry.ref.ref_value }
          : { type: 'page', docSlug: entry.ref.ref_value }
      );
    }
  }
  const uniqueSourceRefs = [...uniqueRefMap.values()];

  // Batch references while keeping every matching chunk for resolution and scope checks.
  const chunksBySectionKey = new Map<string, RetrievedChunk[]>();
  const chunksByDocSlug = new Map<string, RetrievedChunk[]>();
  const allFetchedChunksById = new Map<string, RetrievedChunk>();

  try {
    const BATCH_SIZE = 40;
    for (let i = 0; i < uniqueSourceRefs.length; i += BATCH_SIZE) {
      const batch = uniqueSourceRefs.slice(i, i + BATCH_SIZE);
      const res = await fetchRefsFn(batch, {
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
      checkedLessonsPreload: loaded.lessons.length,
      lessonPreloadGaps: loaded.lessons.length,
    };
  }

  let unresolvedRefs = 0;
  const reportedUnresolvedKeys = new Set<string>();
  const reportedScopeViolations = new Set<string>();

  for (const entry of ownedRefs) {
    const { ownerType, ownerId, ref } = entry;
    const matchedChunks =
      ref.ref_type === 'section_key'
        ? chunksBySectionKey.get(ref.ref_value) ?? []
        : chunksByDocSlug.get(ref.ref_value) ?? [];

    const subtreeCheck = detectOutOfScopeSubtree(ref.ref_value, ref.ref_value);
    if (subtreeCheck.excluded) {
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
    // or on implementation-syntax items
    if (matchedChunks.some((c) => c.scopeStatus === 'conceptual_only')) {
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

  // Verify every Lesson's bounded preload (max 16 passages) covers EVERY document it lists
  // against the candidate/active corpus using the shared round-robin selection function.
  const validPreloadCandidates = Array.from(allFetchedChunksById.values()).filter((chunk) =>
    isAllowedOfficialUrl(chunk.citationUrl)
  );
  let lessonPreloadGaps = 0;

  for (const bundle of loaded.lessons) {
    const lessonRefs: SourceRef[] = [];
    const seenLessonRefKeys = new Set<string>();
    for (const ref of bundle.lesson.core_source_refs) {
      const key = `${ref.ref_type}:${ref.ref_value}`;
      if (seenLessonRefKeys.has(key)) continue;
      seenLessonRefKeys.add(key);
      lessonRefs.push(
        ref.ref_type === 'section_key'
          ? { type: 'section', sectionKey: ref.ref_value }
          : { type: 'page', docSlug: ref.ref_value }
      );
    }

    const listedDocs = getListedDocumentSlugs(lessonRefs);
    const preloaded = selectPreloadChunks(validPreloadCandidates, lessonRefs, {
      maxChunks: DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
      taskStatementIds: bundle.lesson.task_statement_ids,
    });
    const coveredDocs = new Set(
      preloaded.map(
        (chunk) =>
          chunk.docSlug || getSourceRefDocSlug({ type: 'section', sectionKey: chunk.sectionKey })
      )
    );
    const missingDocs = listedDocs.filter((docSlug) => !coveredDocs.has(docSlug));
    if (missingDocs.length > 0) {
      lessonPreloadGaps += 1;
      blockers.push({
        code: 'GATE3_LESSON_PRELOAD_MISSING_DOCUMENT',
        severity: 'blocker',
        category: 'pinecone_anchors',
        targetType: 'lesson',
        targetId: bundle.lesson.lesson_id,
        message: `Lesson "${bundle.lesson.lesson_id}" preloaded passages (max ${DEFAULT_LESSON_PRELOAD_MAX_CHUNKS}) are missing listed document(s): [${missingDocs.join(', ')}] in namespace "${namespace}"`,
        detail: {
          missingDocuments: missingDocs,
          listedDocuments: listedDocs,
          preloadedCount: preloaded.length,
        },
      });
    }
  }

  // Run full Golden Retrieval Evaluation against the candidate namespace
  let retrievalEvalReport: ReleaseGatesReport['retrievalEvalReport'];
  let retrievalEvalSummary: ReleaseGatesReport['gates']['pineconeAnchorsAndEval']['retrievalEval'];
  try {
    retrievalEvalReport = await runRetrievalEval({
      namespace,
      modes: ['rrf2'],
      queries: options.goldenQueries,
      requiredAnchors: uniqueSourceRefs,
      enforceLatencyGate: options.enforceLatencyGate ?? true,
      warmupCount: 1,
      searchFn: (params) => searchFn({ ...params, namespace }),
      fetchRefsFn: (refs, fetchOpts) =>
        fetchRefsFn(refs, { ...fetchOpts, namespace: fetchOpts?.namespace ?? namespace }),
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

  return {
    blockers,
    checkedSourceRefs: uniqueSourceRefs.length,
    unresolvedRefs,
    checkedLessonsPreload: loaded.lessons.length,
    lessonPreloadGaps,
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

  // Step 0: Deterministic Draft PR QA checks (A2UI, 4-RPC dry-runs, §17, duplicates, sample fingerprints)
  const draftQa = runDraftPrQaOnLoadedRelease(loaded, {
    publicDir: options.publicDir,
    privateDir: options.privateDir,
    sampleFingerprints: options.sampleFingerprints,
  });

  if (releaseProfile === 'fixture_slice') {
    const gate2FixtureBlockers = evaluateGate2ApprovalsAndAdjudications(
      loaded,
      draftQa.adjudicationFlags,
      false
    );
    const allBlockers = [...draftQa.blockers, ...gate2FixtureBlockers];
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
          passed: true,
          blockerCount: 0,
          checkedSourceRefs: 0,
          unresolvedRefs: 0,
        },
      },
      blockers: allBlockers,
      warnings: draftQa.warnings,
    };
  }

  // Full-course release profile: enforce Gate 0 + Draft PR + ALL THREE hard gates unconditionally!
  const gate0 = evaluateGate0PrivatePrerequisites(loaded, {
    sampleFingerprints: options.sampleFingerprints,
    persistedSampleFingerprints: options.persistedSampleFingerprints,
    missingItemKeys: options.missingItemKeys,
  });
  const gate1Blockers = evaluateGate1InventoryAndSplits(loaded);
  const gate2Blockers = evaluateGate2ApprovalsAndAdjudications(
    loaded,
    draftQa.adjudicationFlags,
    true
  );
  const gate3 = await evaluateGate3PineconeAnchorsAndEval(loaded, namespace, {
    pineconeAdapter: options.pineconeAdapter,
    goldenQueries: options.goldenQueries,
    enforceLatencyGate: options.enforceLatencyGate,
  });

  const allBlockers = [
    ...gate0.blockers,
    ...draftQa.blockers,
    ...gate1Blockers,
    ...gate2Blockers,
    ...gate3.blockers,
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
        checkedLessonsPreload: gate3.checkedLessonsPreload,
        lessonPreloadGaps: gate3.lessonPreloadGaps,
        ...(gate3.retrievalEvalSummary ? { retrievalEval: gate3.retrievalEvalSummary } : {}),
      },
    },
    blockers: allBlockers,
    warnings: draftQa.warnings,
    ...(gate3.retrievalEvalReport ? { retrievalEvalReport: gate3.retrievalEvalReport } : {}),
  };
}

/**
 * Reconstructs a full LoadedContentRelease from persisted Postgres rows for `releaseId`
 * so `activateRelease` enforces ALL Release-Blocking Gates (inventory, splits, recomputed
 * Lesson+asset/Scenario/Item approvals, adjudications, Pinecone anchors & golden eval)
 * without requiring local YAML files on disk.
 */
export async function loadPersistedReleaseForGates(
  client: PoolClient,
  releaseId: string
): Promise<{
  loaded: LoadedContentRelease;
  syllabusScope: 'full' | 'subset';
  missingItemKeys: string[];
  persistedSampleFingerprints: PersistedSampleFingerprintsBinding;
}> {
  const relRes = await client.query<{
    id: string;
    manifest_hash: string;
    version_label: string;
    manifest_json: Record<string, unknown>;
  }>(`SELECT id, manifest_hash, version_label, manifest_json FROM content_releases WHERE id = $1`, [
    releaseId,
  ]);
  const relRow = relRes.rows[0];
  if (!relRow) {
    throw new Error(`Content release "${releaseId}" not found in content_releases`);
  }

  const courseRes = await client.query<{
    course_id: string;
    title: string;
    exam_code: string;
    exam_guide_version: string;
    summary: string;
    out_of_scope_rules_json: SyllabusDocument['out_of_scope_rules'];
    metadata_json: Record<string, unknown>;
  }>(`SELECT * FROM courses WHERE content_release_id = $1 LIMIT 1`, [releaseId]);
  const courseRow = courseRes.rows[0];
  if (!courseRow) {
    throw new Error(`No course record found for release "${releaseId}"`);
  }

  const syllabusScope: 'full' | 'subset' =
    courseRow.metadata_json?.syllabus_scope === 'subset' ? 'subset' : 'full';

  const domainsRes = await client.query<{
    domain_id: string;
    title: string;
    weight_percent: number;
    display_order: number;
  }>(
    `SELECT domain_id, title, weight_percent, display_order FROM exam_domains WHERE content_release_id = $1 ORDER BY display_order ASC`,
    [releaseId]
  );
  const tsRes = await client.query<{
    task_statement_id: string;
    domain_id: string;
    title: string;
    description: string;
    exam_guide_version: string;
    is_v1_2_addition: boolean;
    display_order: number;
  }>(
    `SELECT task_statement_id, domain_id, title, description, exam_guide_version, is_v1_2_addition, display_order
       FROM task_statements WHERE content_release_id = $1 ORDER BY display_order ASC`,
    [releaseId]
  );
  const topicsRes = await client.query<{
    topic_id: string;
    domain_id: string;
    title: string;
    summary: string;
    display_order: number;
  }>(
    `SELECT topic_id, domain_id, title, summary, display_order FROM topics WHERE content_release_id = $1 ORDER BY display_order ASC`,
    [releaseId]
  );
  const topicTsRes = await client.query<{ topic_id: string; task_statement_id: string }>(
    `SELECT topic_id, task_statement_id FROM topic_task_statements WHERE content_release_id = $1 ORDER BY display_order ASC`,
    [releaseId]
  );
  const lessonsRes = await client.query<{
    lesson_id: string;
    blueprint_json: LessonDocument;
    content_sha256: string;
  }>(
    `SELECT lesson_id, blueprint_json, content_sha256 FROM lessons WHERE content_release_id = $1 ORDER BY display_order ASC, lesson_id ASC`,
    [releaseId]
  );
  const assetsRes = await client.query<{
    asset_id: string;
    lesson_id: string;
    asset_json: WidgetAssetDocument;
    content_sha256: string;
  }>(
    `SELECT asset_id, lesson_id, asset_json, content_sha256 FROM lesson_assets WHERE content_release_id = $1 ORDER BY display_order ASC, asset_id ASC`,
    [releaseId]
  );
  const sourceRefsRes = await client.query<{
    owner_type: string;
    owner_id: string;
    ref_type: 'section_key' | 'doc_slug';
    ref_value: string;
    scope_constraint: 'standard' | 'conceptual_only';
  }>(
    `SELECT owner_type, owner_id, ref_type, ref_value, scope_constraint
       FROM source_refs WHERE content_release_id = $1 ORDER BY display_order ASC`,
    [releaseId]
  );
  const formsRes = await client.query<{
    form_id: string;
    stable_form_id: string;
    form_kind: 'topic_test' | 'mock_exam';
    form_role: 'end_of_topic' | 'mid_topic' | 'mock';
    topic_id: string | null;
    title: string;
    slug: string;
    time_limit_seconds: number | null;
    display_order: number;
    description: string;
  }>(
    `SELECT form_id, stable_form_id, form_kind, form_role, topic_id, title, slug, time_limit_seconds, display_order, description
       FROM assessment_forms WHERE content_release_id = $1 ORDER BY display_order ASC, form_id ASC`,
    [releaseId]
  );
  const scenariosRes = await client.query<{
    scenario_id: string;
    form_id: string;
    archetype: MockScenarioDocument['archetype'];
    title: string;
    body_markdown: string;
    artifacts_json: MockScenarioDocument['artifacts'];
    display_order: number;
  }>(
    `SELECT scenario_id, form_id, archetype, title, body_markdown, artifacts_json, display_order
       FROM scenarios WHERE content_release_id = $1 ORDER BY display_order ASC, scenario_id ASC`,
    [releaseId]
  );
  const formItemsRes = await client.query<{
    form_id: string;
    scenario_id: string | null;
    item_id: string;
    display_order: number;
  }>(
    `SELECT form_id, scenario_id, item_id, display_order FROM form_items WHERE content_release_id = $1 ORDER BY display_order ASC`,
    [releaseId]
  );
  const itemsRes = await client.query<{
    item_id: string;
    content_version: number;
    content_sha256: string;
    item_kind: 'topic_test' | 'mock_exam';
    slot_id: string | null;
    supersedes_item_id: string | null;
    supersedes_reason: 'equivalent_refresh' | 'objective_changed' | 'invalid_key' | null;
    supersedes_confirmed_by: string | null;
    supersedes_confirmed_at: Date | null;
    primary_task_statement_id: string;
    secondary_task_statement_ids: string[];
    difficulty: TopicTestItemDocument['difficulty'];
    stem_markdown: string;
    source_refs_json: SourceRefInput[];
    status: 'active' | 'retired';
  }>(`SELECT * FROM items WHERE content_release_id = $1`, [releaseId]);
  const optionsRes = await client.query<{
    item_id: string;
    option_id: string;
    text_markdown: string;
    distractor_flaw_type: TopicTestItemDocument['options'][number]['distractor_flaw_type'];
    display_order: number;
  }>(
    `SELECT item_id, option_id, text_markdown, distractor_flaw_type, display_order
       FROM item_options WHERE content_release_id = $1 ORDER BY display_order ASC`,
    [releaseId]
  );
  const keysRes = await client.query<{
    item_id: string;
    correct_option_id: string;
    per_option_rationales_json: Record<string, string>;
    explanation_summary: string;
    grading_source_refs_json: SourceRefInput[];
  }>(`SELECT * FROM item_keys WHERE content_release_id = $1`, [releaseId]);
  const approvalsRes = await client.query<{
    target_type: ContentApprovalDocument['target_type'];
    target_id: string;
    content_sha256: string;
    approved_by: string;
    approved_at: Date;
    adjudications_json: AdjudicationRecordDocument[];
  }>(`SELECT * FROM content_approvals WHERE content_release_id = $1`, [releaseId]);

  const tsByTopic = new Map<string, string[]>();
  for (const row of topicTsRes.rows) {
    const list = tsByTopic.get(row.topic_id) ?? [];
    list.push(row.task_statement_id);
    tsByTopic.set(row.topic_id, list);
  }

  const syllabus: SyllabusDocument = {
    syllabus_scope: syllabusScope,
    course_id: courseRow.course_id,
    title: courseRow.title,
    exam_code: courseRow.exam_code,
    exam_guide_version: courseRow.exam_guide_version,
    summary: courseRow.summary,
    exam_domains: domainsRes.rows,
    task_statements: tsRes.rows,
    topics: topicsRes.rows.map((t) => ({
      ...t,
      task_statement_ids: tsByTopic.get(t.topic_id) ?? [],
    })),
    out_of_scope_rules: courseRow.out_of_scope_rules_json ?? [],
  };

  // Group assets by lesson & recompute exact bundle SHA-256
  const assetsByLesson = new Map<string, LoadedLessonBundle['assets']>();
  for (const row of assetsRes.rows) {
    const list = assetsByLesson.get(row.lesson_id) ?? [];
    list.push({
      asset: row.asset_json,
      contentSha256: computeWidgetAssetSha256(row.asset_json as Record<string, unknown>),
      sourcePath: `db:lesson_assets/${row.asset_id}`,
    });
    assetsByLesson.set(row.lesson_id, list);
  }

  const qaMeta = (relRow.manifest_json?.qa_metadata ?? {}) as {
    blind_solve_reviews?: BlindSolveRecordDocument[];
    sample_fingerprints_checked?: number;
    sample_fingerprints_digest_sha256?: string;
    sample_fingerprints_bound_manifest_hash?: string;
    sample_fingerprints_binding_sha256?: string;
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
  };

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

  const lessons: LoadedLessonBundle[] = lessonsRes.rows.map((row) => {
    const lessonAssets = assetsByLesson.get(row.lesson_id) ?? [];
    // Note: keep stored row.content_sha256 so Gate 2 detects any mismatch between stored hash, recomputed hash, and approval hash!
    return {
      lesson: row.blueprint_json,
      assets: lessonAssets,
      contentSha256: row.content_sha256,
      sourcePath: `db:lessons/${row.lesson_id}`,
    };
  });

  // Group options, keys, and source_refs
  const optionsByItem = new Map<string, TopicTestItemDocument['options']>();
  for (const opt of optionsRes.rows) {
    const list = optionsByItem.get(opt.item_id) ?? [];
    list.push({
      option_id: opt.option_id,
      text_markdown: opt.text_markdown,
      distractor_flaw_type: opt.distractor_flaw_type,
    });
    optionsByItem.set(opt.item_id, list);
  }

  const keyByItem = new Map(keysRes.rows.map((k) => [k.item_id, k]));
  const itemRowById = new Map(itemsRes.rows.map((i) => [i.item_id, i]));
  const itemHashes = new Map(itemsRes.rows.map((i) => [i.item_id, i.content_sha256]));
  const missingItemKeys: string[] = [];

  const buildItemDoc = (itemId: string): TopicTestItemDocument | MockExamItemDocument => {
    const row = itemRowById.get(itemId)!;
    const keyRow = keyByItem.get(itemId);
    const opts = optionsByItem.get(itemId) ?? [];
    if (!keyRow) {
      missingItemKeys.push(itemId);
    }
    const boundaryNote = qaMeta.section_17_boundary_notes?.items?.[itemId];
    return {
      item_id: row.item_id,
      content_version: row.content_version,
      ...(row.supersedes_item_id && row.supersedes_reason
        ? {
            supersedes: {
              item_id: row.supersedes_item_id,
              reason: row.supersedes_reason,
              ...(row.supersedes_confirmed_by ? { confirmed_by: row.supersedes_confirmed_by } : {}),
              ...(row.supersedes_confirmed_at
                ? { confirmed_at: row.supersedes_confirmed_at.toISOString() }
                : {}),
            },
          }
        : {}),
      primary_task_statement_id: row.primary_task_statement_id,
      secondary_task_statement_ids: row.secondary_task_statement_ids ?? [],
      difficulty: row.difficulty,
      stem_markdown: row.stem_markdown,
      source_refs: row.source_refs_json ?? [],
      status: row.status,
      ...(boundaryNote ? { section_17_boundary_note: boundaryNote } : {}),
      slot_id: row.slot_id ?? undefined,
      options: opts,
      answer_key: keyRow
        ? {
            correct_option_id: keyRow.correct_option_id,
            per_option_rationales: keyRow.per_option_rationales_json,
            explanation_summary: keyRow.explanation_summary,
            grading_source_refs: keyRow.grading_source_refs_json,
          }
        : {
            correct_option_id: opts[0]?.option_id ?? 'opt_missingkey',
            per_option_rationales: {},
            explanation_summary: 'Missing server-only item_keys record.',
            grading_source_refs: [],
          },
    } as TopicTestItemDocument | MockExamItemDocument;
  };

  const scenarioRefsById = new Map<string, SourceRefInput[]>();
  for (const r of sourceRefsRes.rows) {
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

  const formItemsByForm = new Map<string, typeof formItemsRes.rows>();
  for (const fi of formItemsRes.rows) {
    const list = formItemsByForm.get(fi.form_id) ?? [];
    list.push(fi);
    formItemsByForm.set(fi.form_id, list);
  }

  const scenariosByForm = new Map<string, typeof scenariosRes.rows>();
  for (const s of scenariosRes.rows) {
    const list = scenariosByForm.get(s.form_id) ?? [];
    list.push(s);
    scenariosByForm.set(s.form_id, list);
  }

  const topicTests: TopicTestDocument[] = [];
  const mockExams: ResolvedMockExamDocument[] = [];
  const scenarioHashes = new Map<string, string>();

  for (const form of formsRes.rows) {
    const fis = formItemsByForm.get(form.form_id) ?? [];
    if (form.form_kind === 'topic_test' && form.topic_id) {
      topicTests.push({
        form_id: form.form_id,
        stable_form_id: form.stable_form_id,
        form_kind: 'topic_test',
        form_role: form.form_role as 'end_of_topic' | 'mid_topic',
        topic_id: form.topic_id,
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

  const approvals: ContentApprovalDocument[] = approvalsRes.rows.map((a) => {
    const key = `${a.target_type}:${a.target_id}`;
    const blindMeta = qaMeta.approval_blind_solve?.[key];
    return {
      target_type: a.target_type,
      target_id: a.target_id,
      content_sha256: a.content_sha256,
      approved_by: a.approved_by,
      approved_at: a.approved_at.toISOString(),
      ...(blindMeta?.blind_solve_status ? { blind_solve_status: blindMeta.blind_solve_status } : {}),
      ...(blindMeta?.blind_solver ? { blind_solver: blindMeta.blind_solver } : {}),
      ...(blindMeta?.blind_solved_at ? { blind_solved_at: blindMeta.blind_solved_at } : {}),
      ...(blindMeta?.blind_solve_selected_option_id
        ? { blind_solve_selected_option_id: blindMeta.blind_solve_selected_option_id }
        : {}),
      adjudications: a.adjudications_json ?? [],
    };
  });

  const loaded: LoadedContentRelease = {
    manifest: {
      schema_version: 1,
      version_label: relRow.version_label,
      pinecone_namespace: String(relRow.manifest_json?.pinecone_namespace ?? ''),
      syllabus: String(relRow.manifest_json?.syllabus ?? 'syllabus.yaml'),
      lessons: Array.isArray(relRow.manifest_json?.lessons)
        ? (relRow.manifest_json.lessons as string[])
        : [],
      widget_assets: Array.isArray(relRow.manifest_json?.widget_assets)
        ? (relRow.manifest_json.widget_assets as string[])
        : [],
      topic_tests: Array.isArray(relRow.manifest_json?.topic_tests)
        ? (relRow.manifest_json.topic_tests as string[])
        : [],
      mock_exams: Array.isArray(relRow.manifest_json?.mock_exams)
        ? (relRow.manifest_json.mock_exams as string[])
        : [],
      approvals: String(relRow.manifest_json?.approvals ?? 'approvals.yaml'),
    },
    manifestHash:
      relRow.manifest_hash ||
      computeReleaseManifestHash({
        version_label: relRow.version_label,
        syllabus,
        lessons: lessons.map((l) => ({
          lesson_id: l.lesson.lesson_id,
          content_sha256: l.contentSha256,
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
      }),
    syllabus,
    lessons,
    topicTests,
    mockExams,
    approvals,
    blindSolveReviews: qaMeta.blind_solve_reviews ?? [],
    itemHashes,
    scenarioHashes,
  };

  return { loaded, syllabusScope, missingItemKeys, persistedSampleFingerprints };
}
