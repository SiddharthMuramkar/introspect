import fs from 'node:fs/promises';
import path from 'node:path';
import { makeInlineSurfaceId, makeStageSurfaceId } from '@/lib/a2ui/surface-ids';
import {
  getExamContract,
  hasExamContract,
  resolveHomeGuideMetadata,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import {
  buildCanonicalUrlForManifestRef,
  evaluateIndexedCorpusUrl,
  evaluateReferenceUrl,
} from '@/lib/content/exam-url-policy';
import {
  ContentValidationError,
  assertPathStrictlyContained,
  assertRelativePathHasNoEscape,
  loadContentRelease,
  type LoadedContentRelease,
} from '@/lib/content/loader';
import {
  applySharedLessonSentences,
  isGuideSectionKey,
  scanCopiedLessonExamMentions,
  validateSharedLessonExamAnswerCoverage,
} from '@/lib/content/shared-lessons';
import {
  getMockExamItems,
  hasValidAdjudication,
  validateMultipleResponseItemStructure,
  validateOpaqueOptionId,
  validateWidgetSurfaceKeyLength,
  type MockExamItemDocument,
  type SourceRefInput,
  type TopicTestItemDocument,
} from '@/lib/content/schemas';
import { findSimulatorListProblems } from '@/lib/ai/another-way-simulators';
import { listAuthoredTutorRefs } from '@/lib/content/authored-tutor-refs';
import { collectLabTexts } from '@/lib/labs/lab-schemas';
import { detectOutOfScopeSubtree } from '@/lib/lesson/official-urls';
import {
  CURATED_CORPUS_MANIFEST,
  type CuratedDocEntry,
} from '@/lib/pinecone/corpus-manifest';
import {
  detectDuplicateAndSampleMatches,
  getDefaultSampleFingerprintRelPaths,
  inferGuideLabelFromFingerprintPath,
  loadSampleFingerprintsFileWithMetadata,
  validateCanonicalSampleFingerprints,
  type FingerprintCandidateItem,
  type SampleFingerprintScanSet,
  type SampleQuestionFingerprint,
} from './fingerprints';
import {
  EXAM_WORD_PATTERNS,
  evaluateLessonExamWords,
  type ExamWordTextSlice,
} from './exam-words';
import { runConfigRulesQaCheck } from './config-rules-check';
import { runLessonFactsCheck } from './lesson-facts-check';
import {
  buildTeachingStepGateModeMapForRelease,
  resolveReleaseGateMode,
  type QaGateMode,
} from './gate-config';
import { evaluateReleaseGuessingChecks } from './guessing-check';
import { runWidgetAssetQaDryRun } from './rpc-dry-run';
import {
  scanSection17Exclusions,
  type Section17ScanInput,
} from './section17-scanner';
import { runTeachingStepCheck } from './teaching-step-check';
import type {
  DraftPrQaReport,
  DraftPrQaSummary,
  QaFinding,
  Section17BoundaryFlag,
} from './types';

export const EDITORIAL_OPTION_LENGTH_MAX_RATIO = 1.6 as const;
export const EDITORIAL_NEGATIVE_STEM_MAX_RATIO = 0.05 as const; // 5%
export const EDITORIAL_MIN_ITEMS_PER_TASK_STATEMENT = 4 as const;
export const EDITORIAL_MOCK_DIFFICULTY_TARGETS = {
  foundational: 0.2,
  applied: 0.5,
  architectural: 0.3,
} as const;
export const EDITORIAL_MOCK_DIFFICULTY_TOLERANCE = 0.08 as const; // +/- 8 percentage points

const NEGATIVE_STEM_UPPERCASE_RE = /\b(?:NOT|EXCEPT|LEAST|FALSE)\b/;
const NEGATIVE_STEM_PHRASE_RE =
  /\b(?:which\b[^?.!]*\b(?:not|except|least|false)|all of the following[^?.!]*except|least likely|least effective|least appropriate|is false|are false)\b/i;
const SIMULATION_LAB_STALE_NEXT_RE = /\bclick\s+["'“”‘`]?next\b(?!\s+step\b)/i;

export interface ValidateContentReleaseOptions {
  publicDir: string;
  privateDir?: string;
  /** Optional direct override for a Home exam's public folder (`--home-public-dir`). */
  homePublicDir?: string;
  /** Optional override for the directory holding sibling exam folders (`--courses-dir`). */
  coursesDir?: string;
  /** Optional expected exam code/alias (`--exam`). Normalized via registry; syllabus mismatch fails validation. */
  exam?: string;
  /** Optional test-only exam contract override DI (e.g., Scenario-enabled `demo-f` contract). */
  examContractOverride?: ExamContract;
  fingerprintsFile?: string;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  /** Additional cross-guide sample fingerprint sets injected for scanning (never alters own-exam exact count or binding digest). */
  additionalSampleFingerprintSets?: ReadonlyArray<SampleFingerprintScanSet>;
  nearDuplicateThreshold?: number;
  /**
   * When true (`validate --release-mode`), requires a registered Exam contract and the
   * exact contract sample-fingerprint count (`12` for `ccar-f`, `3` for `demo-f`, etc.)
   * in addition to all Draft PR deterministic checks.
   */
  releaseMode?: boolean;
  /**
   * When true (`validate --public-only`), validates ONLY the public Course tree
   * (syllabus, lessons, widget assets, RPC dry-runs, §17 scanner) without requiring
   * private graded banks, approvals, or sample fingerprints. Forbidden with `releaseMode`.
   */
  publicOnly?: boolean;
  /**
   * Optional per-set gate overrides (`'warning' | 'blocker'`) for blind guessing checks.
   * Defaults to `GUESSING_CHECK_MODE` for `ccar-f` or manifest/syllabus-driven maps otherwise.
   */
  guessingGateOverrides?: Readonly<Record<string, QaGateMode>>;
  /**
   * Optional explicit guessing gate mode map (for tests exercising partial mode maps).
   */
  guessingGateModeMap?: Readonly<Record<string, QaGateMode>>;
  /**
   * Optional per-form overrides (`'warning' | 'blocker'`) for graded items without
   * `teaching_steps`. Defaults to `TEACHING_STEP_CHECK_MODE` for `ccar-f` or manifest-driven maps otherwise.
   */
  teachingStepGateOverrides?: Readonly<Record<string, QaGateMode>>;
  /**
   * Optional explicit teaching-step gate mode map (for tests exercising partial mode maps).
   */
  teachingStepGateModeMap?: Readonly<Record<string, QaGateMode>>;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const stat = await fs.stat(p);
    return stat.isFile();
  } catch {
    return false;
  }
}

function classifyLoaderIssue(issue: string): QaFinding {
  const lower = issue.toLowerCase();
  if (lower.includes('no registered exam contract')) {
    return {
      code: 'GATE0_UNREGISTERED_EXAM_CONTRACT',
      severity: 'blocker',
      category: 'private_prerequisites',
      message: issue,
    };
  }
  if (
    lower.includes('requires scenarios (scenariosenabled=true)') ||
    lower.includes('requires flat items (scenariosenabled=false)')
  ) {
    return {
      code: 'MOCK_EXAM_SHAPE_MISMATCH',
      severity: 'blocker',
      category: 'schema',
      message: issue,
    };
  }
  if (lower.includes('allowsmultipleresponse')) {
    return {
      code: 'MULTIPLE_RESPONSE_NOT_ALLOWED_BY_CONTRACT',
      severity: 'blocker',
      category: 'schema',
      message: issue,
    };
  }
  if (lower.includes('time_limit_seconds=')) {
    return {
      code: 'MOCK_EXAM_TIME_LIMIT_MISMATCH',
      severity: 'blocker',
      category: 'schema',
      message: issue,
    };
  }
  if (lower.includes('shared_lesson_exam_answers key') && lower.includes('does not match any exam_answer')) {
    return {
      code: 'SHARED_LESSON_EXAM_ANSWER_UNKNOWN_KEY',
      severity: 'blocker',
      category: 'structural_integrity',
      message: issue,
    };
  }
  if (lower.includes('shared_lesson_exam_answers key') && lower.includes('not an active topic test item')) {
    return {
      code: 'SHARED_LESSON_EXAM_ANSWER_INVALID_ITEM',
      severity: 'blocker',
      category: 'structural_integrity',
      message: issue,
    };
  }
  if (
    lower.includes('home_says') ||
    lower.includes('sentences entry') ||
    lower.includes('field became empty after applying leave_out')
  ) {
    return {
      code: 'SHARED_LESSON_REPLACEMENT_ERROR',
      severity: 'blocker',
      category: 'structural_integrity',
      message: issue,
    };
  }
  if (lower.includes('learner_label')) {
    return {
      code: 'MISSING_TASK_STATEMENT_LEARNER_LABEL',
      severity: 'blocker',
      category: 'structural_integrity',
      message: issue,
    };
  }
  if (lower.includes('option_id') || lower.includes('opaque')) {
    return {
      code: 'NON_OPAQUE_OPTION_ID',
      severity: 'blocker',
      category: 'structural_integrity',
      message: issue,
    };
  }
  if (lower.includes('duplicate')) {
    return {
      code: 'DUPLICATE_IMMUTABLE_ID',
      severity: 'blocker',
      category: 'structural_integrity',
      message: issue,
    };
  }
  if (lower.includes('primary_task_statement_id') || lower.includes('task_statement_id')) {
    return {
      code: 'TASK_STATEMENT_MISALIGNMENT',
      severity: 'blocker',
      category: 'structural_integrity',
      message: issue,
    };
  }
  if (lower.includes('slot_id')) {
    return {
      code: 'INVALID_SLOT_ID',
      severity: 'blocker',
      category: 'structural_integrity',
      message: issue,
    };
  }
  return {
    code: 'SCHEMA_VALIDATION_ERROR',
    severity: 'blocker',
    category: 'schema',
    message: issue,
  };
}

function computeMedian(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function normalizeDifficultyBucket(
  raw: string
): 'foundational' | 'applied' | 'architectural' {
  if (raw === 'easy' || raw === 'foundational') return 'foundational';
  if (raw === 'hard' || raw === 'architectural') return 'architectural';
  return 'applied';
}

function countWordsForTwinCap(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function countLinesForTwinCap(code: string): number {
  const trimmed = code.replace(/\r?\n$/, '');
  if (!trimmed) return 0;
  return trimmed.split(/\r?\n/).length;
}

const TWIN_MAX_PROMPT_WORDS = 82;
const TWIN_MAX_CODE_LINES = 11;
const TWIN_MAX_OPTION_WORDS = 26;
const TWIN_MAX_RATIONALE_WORDS = 53;
const TWIN_MAX_SUMMARY_WORDS = 62;

export const GUIDE_DIFFERENCES_READING_WPM = 120 as const;
export const GUIDE_DIFFERENCES_MAX_READING_MINUTES = 10 as const;
export const GUIDE_DIFFERENCES_MAX_WORDS =
  GUIDE_DIFFERENCES_READING_WPM * GUIDE_DIFFERENCES_MAX_READING_MINUTES;
export const EXAM_WORD_MAX_PLAIN_SENTENCE_WORDS = 25 as const;

// Boilerplate intro shown at the top of "Where the exam guide and today's docs differ" (~32 words).
const GUIDE_DIFFERENCES_INTRO_WORD_ALLOWANCE = 32;

function countQaWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function normalizeExamWordSortKey(word: string): string {
  return word.replace(/^[^a-zA-Z0-9]+/, '').toLowerCase();
}

/**
 * Deterministic QA checks for Spec 5 #187 (`guide_differences` + `question_differences`)
 * and #188 (`exam_words`).
 */
export function runGuideDifferencesAndExamWordsQaCheck(
  loaded: Pick<
    LoadedContentRelease,
    'syllabus' | 'lessons' | 'topicTests' | 'mockExams' | 'guideDifferences' | 'examWords' | 'questionDifferences'
  >,
  options?: {
    contract?: ExamContract | null;
    examContractOverride?: ExamContract;
  }
): QaFinding[] {
  const findings: QaFinding[] = [];
  const lessonById = new Map(
    loaded.lessons.map((b) => [b.lesson.lesson_id, b.sharedCopy?.effectiveLesson ?? b.lesson])
  );
  const domainIdSet = new Set(loaded.syllabus.exam_domains.map((d) => d.domain_id));
  const tsById = new Map(
    loaded.syllabus.task_statements.map((ts) => [ts.task_statement_id, ts])
  );

  let examCode: ExamCode | null = null;
  try {
    examCode = normalizeExamCode(loaded.syllabus.exam_code);
  } catch (err) {
    findings.push({
      code: 'UNKNOWN_EXAM_CODE',
      severity: 'blocker',
      category: 'schema',
      targetType: 'syllabus',
      targetId: loaded.syllabus.course_id,
      message:
        err instanceof Error
          ? err.message
          : `Unknown syllabus exam_code "${loaded.syllabus.exam_code}"`,
    });
  }
  const guideVersion = loaded.syllabus.exam_guide_version.trim();
  const contract: ExamContract | null =
    options?.contract !== undefined
      ? options.contract
      : examCode &&
          options?.examContractOverride &&
          options.examContractOverride.examCode === examCode &&
          options.examContractOverride.guideVersion === guideVersion
        ? options.examContractOverride
        : examCode && hasExamContract(examCode, guideVersion)
          ? getExamContract(examCode, guideVersion)
          : null;

  const guideDifferences = loaded.guideDifferences ?? [];
  const examWords = loaded.examWords ?? [];
  const questionDifferences = loaded.questionDifferences ?? {};

  // 1. Guide differences (#187)
  if (guideDifferences.length > 0) {
    const seenDiffIds = new Set<string>();
    let totalWords = GUIDE_DIFFERENCES_INTRO_WORD_ALLOWANCE;

    for (const diff of guideDifferences) {
      if (seenDiffIds.has(diff.id)) {
        findings.push({
          code: 'GUIDE_DIFFERENCE_DUPLICATE_ID',
          severity: 'blocker',
          category: 'guide_differences',
          targetType: 'guide_differences',
          targetId: diff.id,
          message: `Duplicate guide difference id "${diff.id}"`,
        });
      }
      seenDiffIds.add(diff.id);

      totalWords +=
        countQaWords(diff.situation) +
        countQaWords(diff.exam_guide_says) +
        countQaWords(diff.today_says);

      if (!domainIdSet.has(diff.domain_id)) {
        findings.push({
          code: 'GUIDE_DIFFERENCE_UNKNOWN_DOMAIN',
          severity: 'blocker',
          category: 'guide_differences',
          targetType: 'guide_differences',
          targetId: diff.id,
          message: `Guide difference "${diff.id}" declares unknown domain_id "${diff.domain_id}" not in this syllabus`,
        });
      }

      const objectiveTs = tsById.get(diff.exam_objective);
      if (!objectiveTs) {
        findings.push({
          code: 'GUIDE_DIFFERENCE_UNKNOWN_OBJECTIVE',
          severity: 'blocker',
          category: 'guide_differences',
          targetType: 'guide_differences',
          targetId: diff.id,
          message: `Guide difference "${diff.id}" references unknown exam_objective "${diff.exam_objective}"`,
        });
      } else if (diff.domain_id !== objectiveTs.domain_id) {
        findings.push({
          code: 'GUIDE_DIFFERENCE_DOMAIN_MISMATCH',
          severity: 'blocker',
          category: 'guide_differences',
          targetType: 'guide_differences',
          targetId: diff.id,
          message: `Guide difference "${diff.id}" declares domain_id "${diff.domain_id}" but exam_objective "${diff.exam_objective}" belongs to "${objectiveTs.domain_id}"`,
        });
      }

      const lesson = lessonById.get(diff.lesson_id);
      if (!lesson) {
        findings.push({
          code: 'GUIDE_DIFFERENCE_UNKNOWN_LESSON',
          severity: 'blocker',
          category: 'guide_differences',
          targetType: 'guide_differences',
          targetId: diff.id,
          message: `Guide difference "${diff.id}" references unknown lesson_id "${diff.lesson_id}"`,
        });
      } else {
        const beatIdx = lesson.teaching_beats.findIndex((b) => b.beat_id === diff.beat_id);
        if (beatIdx < 0) {
          findings.push({
            code: 'GUIDE_DIFFERENCE_UNKNOWN_BEAT',
            severity: 'blocker',
            category: 'guide_differences',
            targetType: 'guide_differences',
            targetId: diff.id,
            message: `Guide difference "${diff.id}" references unknown beat_id "${diff.beat_id}" in Lesson "${diff.lesson_id}"`,
          });
        } else if (beatIdx + 1 !== diff.step_number) {
          findings.push({
            code: 'GUIDE_DIFFERENCE_STEP_MISMATCH',
            severity: 'blocker',
            category: 'guide_differences',
            targetType: 'guide_differences',
            targetId: diff.id,
            message: `Guide difference "${diff.id}" declares step_number ${diff.step_number} for "${diff.beat_id}" in Lesson "${diff.lesson_id}", but beat is Step ${beatIdx + 1}`,
          });
        }
      }

      if (examCode) {
        const urlCheck = evaluateReferenceUrl(diff.doc_url, examCode, {
          guideVersion,
          contract,
          docSlug: diff.doc_slug,
        });
        if (!urlCheck.allowed) {
          findings.push({
            code: 'GUIDE_DIFFERENCE_UNOFFICIAL_URL',
            severity: 'blocker',
            category: 'guide_differences',
            targetType: 'guide_differences',
            targetId: diff.id,
            message: `Guide difference "${diff.id}" doc_url "${diff.doc_url}" is not an allowed official docs URL: ${urlCheck.reason ?? 'disallowed reference URL'}`,
            detail: {
              docUrl: diff.doc_url,
              ...(urlCheck.ruleId ? { ruleId: urlCheck.ruleId } : {}),
              ...(urlCheck.reason ? { reason: urlCheck.reason } : {}),
            },
          });
        }
      }
    }

    if (totalWords > GUIDE_DIFFERENCES_MAX_WORDS) {
      findings.push({
        code: 'GUIDE_DIFFERENCES_READING_TIME_EXCEEDED',
        severity: 'blocker',
        category: 'guide_differences',
        targetType: 'guide_differences',
        targetId: 'guide-differences',
        message: `Guide differences list has ${totalWords} words (${(totalWords / GUIDE_DIFFERENCES_READING_WPM).toFixed(1)} min at ${GUIDE_DIFFERENCES_READING_WPM} wpm), exceeding the ${GUIDE_DIFFERENCES_MAX_READING_MINUTES}-minute (${GUIDE_DIFFERENCES_MAX_WORDS}-word) budget`,
        detail: { totalWords, maxWords: GUIDE_DIFFERENCES_MAX_WORDS },
      });
    }
  }

  // 2. Exam words (#188)
  if (examWords.length > 0) {
    const seenWordIds = new Set<string>();
    for (let i = 0; i < examWords.length; i++) {
      const entry = examWords[i];
      if (seenWordIds.has(entry.id)) {
        findings.push({
          code: 'EXAM_WORD_DUPLICATE_ID',
          severity: 'blocker',
          category: 'exam_words',
          targetType: 'exam_words',
          targetId: entry.id,
          message: `Duplicate exam word id "${entry.id}"`,
        });
      }
      seenWordIds.add(entry.id);

      const plainWords = countQaWords(entry.plain_sentence);
      if (plainWords > EXAM_WORD_MAX_PLAIN_SENTENCE_WORDS) {
        findings.push({
          code: 'EXAM_WORD_PLAIN_SENTENCE_TOO_LONG',
          severity: 'blocker',
          category: 'exam_words',
          targetType: 'exam_words',
          targetId: entry.id,
          message: `Exam word "${entry.word}" (${entry.id}) plain_sentence has ${plainWords} words (max ${EXAM_WORD_MAX_PLAIN_SENTENCE_WORDS})`,
          detail: { wordCount: plainWords, maxWords: EXAM_WORD_MAX_PLAIN_SENTENCE_WORDS },
        });
      }

      if (i > 0) {
        const prev = examWords[i - 1];
        const prevKey = normalizeExamWordSortKey(prev.word);
        const curKey = normalizeExamWordSortKey(entry.word);
        if (prevKey.localeCompare(curKey, 'en') > 0) {
          findings.push({
            code: 'EXAM_WORD_OUT_OF_ALPHABETICAL_ORDER',
            severity: 'blocker',
            category: 'exam_words',
            targetType: 'exam_words',
            targetId: entry.id,
            message: `Exam word "${entry.word}" is out of alphabetical order after "${prev.word}" (ignoring case and leading punctuation)`,
          });
        }
      }

      const lesson = lessonById.get(entry.lesson_id);
      if (!lesson) {
        findings.push({
          code: 'EXAM_WORD_UNKNOWN_LESSON',
          severity: 'blocker',
          category: 'exam_words',
          targetType: 'exam_words',
          targetId: entry.id,
          message: `Exam word "${entry.id}" references unknown lesson_id "${entry.lesson_id}"`,
        });
      } else {
        const beatIdx = lesson.teaching_beats.findIndex((b) => b.beat_id === entry.beat_id);
        if (beatIdx < 0) {
          findings.push({
            code: 'EXAM_WORD_UNKNOWN_BEAT',
            severity: 'blocker',
            category: 'exam_words',
            targetType: 'exam_words',
            targetId: entry.id,
            message: `Exam word "${entry.id}" references unknown beat_id "${entry.beat_id}" in Lesson "${entry.lesson_id}"`,
          });
        } else if (beatIdx + 1 !== entry.step_number) {
          findings.push({
            code: 'EXAM_WORD_STEP_MISMATCH',
            severity: 'blocker',
            category: 'exam_words',
            targetType: 'exam_words',
            targetId: entry.id,
            message: `Exam word "${entry.id}" declares step_number ${entry.step_number} for "${entry.beat_id}" in Lesson "${entry.lesson_id}", but beat is Step ${beatIdx + 1}`,
          });
        }
      }

      if (examCode) {
        const urlCheck = evaluateReferenceUrl(entry.doc_url, examCode, {
          guideVersion,
          contract,
        });
        if (!urlCheck.allowed) {
          findings.push({
            code: 'EXAM_WORD_UNOFFICIAL_URL',
            severity: 'blocker',
            category: 'exam_words',
            targetType: 'exam_words',
            targetId: entry.id,
            message: `Exam word "${entry.id}" doc_url "${entry.doc_url}" is not an allowed official docs URL: ${urlCheck.reason ?? 'disallowed reference URL'}`,
            detail: {
              docUrl: entry.doc_url,
              ...(urlCheck.ruleId ? { ruleId: urlCheck.ruleId } : {}),
              ...(urlCheck.reason ? { reason: urlCheck.reason } : {}),
            },
          });
        }
      }
    }
  }

  // 3. Server-only question_differences mapping (#187)
  const qDiffEntries = Object.entries(questionDifferences);
  if (qDiffEntries.length > 0) {
    const diffIds = new Set(guideDifferences.map((d) => d.id));
    const knownItemIds = new Set<string>();
    for (const tt of loaded.topicTests) {
      for (const item of tt.items) knownItemIds.add(item.item_id);
    }
    for (const mock of loaded.mockExams) {
      for (const item of getMockExamItems(mock)) {
        knownItemIds.add(item.item_id);
      }
    }

    for (const [itemId, diffId] of qDiffEntries) {
      if (!diffIds.has(diffId)) {
        findings.push({
          code: 'QUESTION_DIFFERENCE_UNKNOWN_DIFF',
          severity: 'blocker',
          category: 'guide_differences',
          targetType: 'item',
          targetId: itemId,
          message: `Question "${itemId}" references unknown guide difference "${diffId}"`,
        });
      }
      if (knownItemIds.size > 0 && !knownItemIds.has(itemId)) {
        findings.push({
          code: 'QUESTION_DIFFERENCE_UNKNOWN_ITEM',
          severity: 'blocker',
          category: 'guide_differences',
          targetType: 'item',
          targetId: itemId,
          message: `Question difference mapping references unknown graded item "${itemId}"`,
        });
      }
    }
  }

  return findings;
}

export function isNegativeStem(stem: string): boolean {
  return NEGATIVE_STEM_UPPERCASE_RE.test(stem) || NEGATIVE_STEM_PHRASE_RE.test(stem);
}

/**
 * Runs all deterministic Draft PR QA checks on an already-loaded ContentRelease
 * without requiring independent reviewer approvals yet. Reused by both `validate` CLI and `publish` release gates.
 */
export function runDraftPrQaOnLoadedRelease(
  loaded: LoadedContentRelease,
  options?: {
    publicDir?: string;
    privateDir?: string;
    sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
    /** Human-readable guide label for `sampleFingerprints` (own exam's file). */
    ownSampleGuideLabel?: string;
    /**
     * Additional cross-guide sample fingerprint sets scanned against graded items and
     * Concept Checks (sibling `fingerprints/exam-guide-*-samples` files under `--private-dir`
     * plus injected test sets). Excluded from own-exam exact-count validation; counted in
     * `DraftPrQaSummary.sampleFingerprintsChecked`.
     */
    additionalSampleFingerprintSets?: ReadonlyArray<SampleFingerprintScanSet>;
    nearDuplicateThreshold?: number;
    releaseMode?: boolean;
    publicOnly?: boolean;
    guessingGateOverrides?: Readonly<Record<string, QaGateMode>>;
    guessingGateModeMap?: Readonly<Record<string, QaGateMode>>;
    teachingStepGateOverrides?: Readonly<Record<string, QaGateMode>>;
    teachingStepGateModeMap?: Readonly<Record<string, QaGateMode>>;
    /**
     * When true, forms and Lesson sets missing from `./gate-config` fail closed to `'blocker'`.
     * Defaults to `releaseMode`; publish and activation set it without `releaseMode` because
     * they check sample fingerprints in their own Gate 0.
     */
    strictGateModes?: boolean;
    /** Activation only: the release predates the guessing, teaching-step and config-rule checks, so they warn. */
    publishedBeforeChecks?: boolean;
    /** Optional test-only exam contract override DI. */
    examContractOverride?: ExamContract;
  }
): DraftPrQaReport {
  const blockers: QaFinding[] = [];
  const warnings: QaFinding[] = [];
  const section17BoundaryFlags: Section17BoundaryFlag[] = [];
  const sampleFingerprints = options?.sampleFingerprints ?? [];
  const additionalSampleFingerprintSets = options?.additionalSampleFingerprintSets ?? [];
  const strictGateModes = options?.strictGateModes ?? options?.releaseMode ?? false;

  let examCode: ExamCode | null = null;
  try {
    examCode = normalizeExamCode(loaded.syllabus.exam_code);
  } catch (err) {
    blockers.push({
      code: 'UNKNOWN_EXAM_CODE',
      severity: 'blocker',
      category: 'schema',
      targetType: 'syllabus',
      targetId: loaded.syllabus.course_id,
      message:
        err instanceof Error
          ? err.message
          : `Unknown syllabus exam_code "${loaded.syllabus.exam_code}"`,
    });
  }
  const isCcarF = examCode === 'ccar-f';
  const guideVersion = loaded.syllabus.exam_guide_version.trim();
  const contract: ExamContract | null =
    examCode &&
    options?.examContractOverride &&
    options.examContractOverride.examCode === examCode &&
    options.examContractOverride.guideVersion === guideVersion
      ? options.examContractOverride
      : examCode && hasExamContract(examCode, guideVersion)
        ? getExamContract(examCode, guideVersion)
        : null;

  const ownGuideLabel =
    options?.ownSampleGuideLabel ??
    (examCode === 'ccar-f' || !examCode
      ? 'Exam Guide v1.2'
      : inferGuideLabelFromFingerprintPath(`exam-guide-${examCode}-samples.yaml`));

  if (options?.releaseMode) {
    if (!contract) {
      if (examCode) {
        blockers.push({
          code: 'GATE0_UNREGISTERED_EXAM_CONTRACT',
          severity: 'blocker',
          category: 'private_prerequisites',
          targetType: 'course',
          targetId: loaded.syllabus.course_id,
          message: `No registered Exam contract for (${examCode}, ${guideVersion}); release-mode validation requires a registered Exam contract`,
        });
      }
    } else {
      const requiredCount = contract.sampleFingerprintCount;
      const label =
        examCode === 'ccar-f'
          ? 'Exam Guide v1.2'
          : `${examCode} Exam Guide v${guideVersion}`;
      const fpCheck = validateCanonicalSampleFingerprints(sampleFingerprints, {
        requiredCount,
        label,
      });
      if (!fpCheck.ok) {
        for (const errMsg of fpCheck.errors) {
          blockers.push({
            code: 'GATE0_MISSING_SAMPLE_FINGERPRINTS',
            severity: 'blocker',
            category: 'private_prerequisites',
            targetType: 'course',
            targetId: loaded.syllabus.course_id,
            message: errMsg,
          });
        }
      }
    }
  }

  // Non-Architect Task Statements must carry a non-empty single-line `learner_label`
  // populated from the #204 Exam contract (falling back to syllabus or persisted DB column).
  if (examCode && examCode !== 'ccar-f') {
    const contractLabels = new Map(
      (contract?.taskStatements ?? []).map((ts) => [ts.taskStatementId, ts.learner_label] as const)
    );
    for (const ts of loaded.syllabus.task_statements) {
      const resolvedLabel =
        contractLabels.get(ts.task_statement_id)?.trim() ||
        ts.learner_label?.trim() ||
        loaded.taskStatementLearnerLabels?.[ts.task_statement_id]?.trim() ||
        '';
      if (!resolvedLabel) {
        blockers.push({
          code: 'MISSING_TASK_STATEMENT_LEARNER_LABEL',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'syllabus',
          targetId: ts.task_statement_id,
          message: `Non-Architect Task Statement "${ts.task_statement_id}" is missing required non-empty learner_label (checked Exam contract and syllabus)`,
        });
      }
    }
  }

  const domainIdSet = new Set(
    loaded.syllabus.exam_domains.map((d) => d.domain_id.trim()).filter(Boolean)
  );
  for (const topic of loaded.syllabus.topics) {
    const topicDomain = topic.domain_id?.trim();
    if (!topicDomain || !domainIdSet.has(topicDomain)) {
      blockers.push({
        code: 'UNKNOWN_TOPIC_EXAM_DOMAIN',
        severity: 'blocker',
        category: 'structural_integrity',
        targetType: 'syllabus',
        targetId: topic.topic_id,
        message: `Topic "${topic.topic_id}" declares missing or unknown domain_id "${topic.domain_id ?? ''}"`,
      });
    }
  }

  // Defense-in-depth contract checks for loaded Mock Exams (and non-public-only graded banks)
  if (!options?.publicOnly && (loaded.mockExams.length > 0 || loaded.topicTests.length > 0)) {
    if (!contract && examCode && !options?.releaseMode) {
      blockers.push({
        code: 'GATE0_UNREGISTERED_EXAM_CONTRACT',
        severity: 'blocker',
        category: 'private_prerequisites',
        targetType: 'course',
        targetId: loaded.syllabus.course_id,
        message: `No registered Exam contract for (${examCode}, ${guideVersion}); non-public-only graded content requires a registered Exam contract`,
      });
    }
  }
  if (contract && loaded.mockExams.length > 0) {
    const expectedSeconds = contract.mockShape.timeLimitMinutes * 60;
    for (const mock of loaded.mockExams) {
      if (contract.mockShape.scenariosEnabled) {
        if (!mock.scenarios || mock.items !== undefined) {
          blockers.push({
            code: 'MOCK_EXAM_SHAPE_MISMATCH',
            severity: 'blocker',
            category: 'schema',
            targetType: 'mock_exam',
            targetId: mock.form_id,
            message: `Mock Exam "${mock.form_id}" declares flat items, but Exam contract (${contract.examCode}, ${contract.guideVersion}) requires Scenarios (scenariosEnabled=true)`,
          });
        }
      } else if (mock.scenarios !== undefined || !mock.items) {
        blockers.push({
          code: 'MOCK_EXAM_SHAPE_MISMATCH',
          severity: 'blocker',
          category: 'schema',
          targetType: 'mock_exam',
          targetId: mock.form_id,
          message: `Mock Exam "${mock.form_id}" declares scenarios, but Exam contract (${contract.examCode}, ${contract.guideVersion}) requires flat items (scenariosEnabled=false)`,
        });
      }
      if (mock.time_limit_seconds !== expectedSeconds) {
        blockers.push({
          code: 'MOCK_EXAM_TIME_LIMIT_MISMATCH',
          severity: 'blocker',
          category: 'schema',
          targetType: 'mock_exam',
          targetId: mock.form_id,
          message: `Mock Exam "${mock.form_id}" declares time_limit_seconds=${mock.time_limit_seconds}, but Exam contract (${contract.examCode}, ${contract.guideVersion}) requires ${expectedSeconds} seconds (${contract.mockShape.timeLimitMinutes} minutes)`,
        });
      }
    }
  }

  const topicById = new Map(loaded.syllabus.topics.map((t) => [t.topic_id, t]));
  const tsById = new Map(
    loaded.syllabus.task_statements.map((ts) => [ts.task_statement_id, ts])
  );
  const approvalByKey = new Map(
    loaded.approvals.map((a) => [`${a.target_type}:${a.target_id}`, a])
  );

  // Collect ALL persisted graded items (active + retired) and active-only subset
  const allGradedItems: Array<{
    item: TopicTestItemDocument | MockExamItemDocument;
    bank: 'topic_test' | 'mock_exam';
    formId: string;
    topicId?: string;
  }> = [];

  for (const tt of loaded.topicTests) {
    for (const item of tt.items) {
      allGradedItems.push({
        item,
        bank: 'topic_test',
        formId: tt.form_id,
        topicId: tt.topic_id,
      });
    }
  }
  for (const mock of loaded.mockExams) {
    for (const item of getMockExamItems(mock)) {
      allGradedItems.push({
        item,
        bank: 'mock_exam',
        formId: mock.form_id,
      });
    }
  }

  const activeGradedItems = allGradedItems.filter((entry) => entry.item.status === 'active');

  // ============================================================================
  // 1. Structural & ID Integrity (defense-in-depth on top of Zod loader)
  // ============================================================================
  for (const entry of allGradedItems) {
    const { item } = entry;
    const isMultipleResponse =
      item.pick_count !== undefined || item.answer_key.correct_option_ids !== undefined;
    if (isMultipleResponse && contract?.mockShape.allowsMultipleResponse !== true) {
      blockers.push({
        code: 'MULTIPLE_RESPONSE_NOT_ALLOWED_BY_CONTRACT',
        severity: 'blocker',
        category: 'schema',
        targetType: 'item',
        targetId: item.item_id,
        message: `Item "${item.item_id}" uses multiple-response fields, but Exam contract (${examCode ?? loaded.syllabus.exam_code}, ${guideVersion}) does not allow multiple-response questions (allowsMultipleResponse=${contract ? String(contract.mockShape.allowsMultipleResponse) : 'unregistered'})`,
      });
    }

    for (const mrIssue of validateMultipleResponseItemStructure(item)) {
      blockers.push({
        code: 'INVALID_MULTIPLE_RESPONSE_ITEM',
        severity: 'blocker',
        category: 'schema',
        targetType: 'item',
        targetId: item.item_id,
        message: `Item "${item.item_id}": ${mrIssue.message}`,
      });
    }

    if (isMultipleResponse) {
      const correctSet = new Set(
        item.answer_key.correct_option_ids ?? [item.answer_key.correct_option_id]
      );
      for (const opt of item.options) {
        const isCorrect = correctSet.has(opt.option_id);
        const hasFlaw =
          opt.distractor_flaw_type !== null && opt.distractor_flaw_type !== undefined;
        if (isCorrect && hasFlaw) {
          blockers.push({
            code: 'INVALID_MULTIPLE_RESPONSE_ITEM',
            severity: 'blocker',
            category: 'schema',
            targetType: 'item',
            targetId: item.item_id,
            message: `Item "${item.item_id}": Correct option "${opt.option_id}" must have distractor_flaw_type: null`,
          });
        } else if (!isCorrect && !hasFlaw) {
          blockers.push({
            code: 'INVALID_MULTIPLE_RESPONSE_ITEM',
            severity: 'blocker',
            category: 'schema',
            targetType: 'item',
            targetId: item.item_id,
            message: `Item "${item.item_id}": Wrong option "${opt.option_id}" must declare one of the 6 canonical distractor_flaw_type tags`,
          });
        }
      }
    }
  }

  for (const entry of activeGradedItems) {
    const { item } = entry;
    for (const opt of item.options) {
      const opaqueErr = validateOpaqueOptionId(opt.option_id);
      if (opaqueErr) {
        blockers.push({
          code: 'NON_OPAQUE_OPTION_ID',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'item',
          targetId: item.item_id,
          message: `Item "${item.item_id}" has non-opaque option_id "${opt.option_id}": ${opaqueErr}`,
        });
      }
    }

    const ts = tsById.get(item.primary_task_statement_id);
    if (!ts) {
      blockers.push({
        code: 'TASK_STATEMENT_MISALIGNMENT',
        severity: 'blocker',
        category: 'structural_integrity',
        targetType: 'item',
        targetId: item.item_id,
        message: `Item "${item.item_id}" references unknown primary_task_statement_id "${item.primary_task_statement_id}"`,
      });
    } else if (entry.topicId) {
      const topic = topicById.get(entry.topicId);
      if (topic && !topic.task_statement_ids.includes(item.primary_task_statement_id)) {
        blockers.push({
          code: 'TASK_STATEMENT_MISALIGNMENT',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'item',
          targetId: item.item_id,
          message: `Topic Test item "${item.item_id}" primary_task_statement_id "${item.primary_task_statement_id}" does not belong to Topic "${entry.topicId}"`,
        });
      }
    }
  }

  // ============================================================================
  // 1b. Lesson v2 Teaching Step & Quiz structural integrity (defense-in-depth for both YAML & DB loads)
  // ============================================================================
  const allReleaseAssets = loaded.lessons.flatMap((bundle) =>
    bundle.assets.map((loadedAsset) => loadedAsset.asset)
  );
  const outOfScopeRuleIdSet = new Set(loaded.syllabus.out_of_scope_rules.map((r) => r.rule_id));

  for (const bundle of loaded.lessons) {
    if (bundle.sharedCopy) {
      const applied =
        bundle.sharedCopy.appliedResult ??
        applySharedLessonSentences(bundle.lesson, bundle.sharedCopy.entry.sentences, {
          mode: 'strict',
        });
      for (const errMsg of applied.errors) {
        blockers.push({
          code: 'SHARED_LESSON_REPLACEMENT_ERROR',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'shared_lesson',
          targetId: bundle.lesson.lesson_id,
          message: errMsg,
        });
      }
      for (const guardrail of bundle.sharedCopy.entry.out_of_scope_guardrails ?? []) {
        if (!outOfScopeRuleIdSet.has(guardrail.rule_id)) {
          blockers.push({
            code: 'SHARED_LESSON_UNKNOWN_GUARDRAIL_RULE',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'shared_lesson',
            targetId: bundle.lesson.lesson_id,
            message: `Shared Lesson "${bundle.lesson.lesson_id}" guardrail references unknown out_of_scope_rule "${guardrail.rule_id}"`,
          });
        }
      }
      const mentionViolations = scanCopiedLessonExamMentions(applied);
      for (const v of mentionViolations) {
        blockers.push({
          code: 'SHARED_LESSON_UNADDRESSED_EXAM_MENTION',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'shared_lesson',
          targetId: bundle.lesson.lesson_id,
          message: `Copied Shared Lesson "${bundle.lesson.lesson_id}" (${v.target}) has unaddressed ${v.category} "${v.matchedText}" (pattern=${v.patternId})`,
          detail: {
            target: v.target,
            category: v.category,
            patternId: v.patternId,
          },
        });
      }
    }

    const lesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
    const beatIds = new Set(lesson.teaching_beats.map((b) => b.beat_id));
    const stepAssetIds = new Set(lesson.teaching_beats.flatMap((b) => b.asset_ids));
    const assetById = new Map(bundle.assets.map((a) => [a.asset.asset_id, a.asset]));

    for (const problem of findSimulatorListProblems(lesson.teaching_beats, allReleaseAssets)) {
      blockers.push({
        code: 'INVALID_ANOTHER_WAY_SIMULATOR',
        severity: 'blocker',
        category: 'structural_integrity',
        targetType: 'lesson',
        targetId: lesson.lesson_id,
        message: `Lesson "${lesson.lesson_id}": ${problem.message}`,
        detail: { beatId: problem.beatId },
      });
    }

    const seenStepConceptCheckIds = new Set<string>();
    for (const beat of lesson.teaching_beats) {
      const learner = beat.learner;
      const hasValidLearner =
        Boolean(learner) &&
        typeof learner.title === 'string' &&
        learner.title.trim().length > 0 &&
        learner.title.trim().length <= 60 &&
        typeof learner.explain === 'string' &&
        learner.explain.trim().length > 0 &&
        typeof learner.try_it === 'string' &&
        learner.try_it.trim().length > 0 &&
        typeof learner.opener === 'string' &&
        learner.opener.trim().length > 0 &&
        Array.isArray(learner.starters) &&
        learner.starters.length === 3 &&
        learner.starters.every((s) => typeof s === 'string' && s.trim().length > 0);
      if (!hasValidLearner) {
        blockers.push({
          code: 'MISSING_LEARNER_TEXT',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson',
          targetId: lesson.lesson_id,
          message: `Lesson "${lesson.lesson_id}" step "${beat.beat_id}" is missing required learner text (title <= 60 chars, explain, try_it, opener, and 3 starters)`,
        });
      }

      if (!Array.isArray(beat.asset_ids) || beat.asset_ids.length !== 1) {
        blockers.push({
          code: 'INVALID_STEP_WIDGET_COUNT',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson',
          targetId: lesson.lesson_id,
          message: `Lesson "${lesson.lesson_id}" step "${beat.beat_id}" must show exactly 1 widget (found ${beat.asset_ids?.length ?? 0})`,
        });
      }

      for (const aid of beat.asset_ids ?? []) {
        const asset = assetById.get(aid);
        if (asset?.widget_kind === 'concept_check') {
          if (seenStepConceptCheckIds.has(aid)) {
            blockers.push({
              code: 'REPEATED_STEP_CONCEPT_CHECK',
              severity: 'blocker',
              category: 'structural_integrity',
              targetType: 'lesson_asset',
              targetId: aid,
              message: `ConceptCheck widget "${aid}" is repeated across steps in Lesson "${lesson.lesson_id}" (each Concept Check may appear in one step only)`,
            });
          }
          seenStepConceptCheckIds.add(aid);
        }
      }

      const referencesSimulationLab = (beat.asset_ids ?? []).some(
        (aid) => assetById.get(aid)?.widget_kind === 'simulation_lab'
      );
      if (referencesSimulationLab && learner) {
        const simCopyFields: Array<['learner.try_it' | 'learner.opener', unknown]> = [
          ['learner.try_it', learner.try_it],
          ['learner.opener', learner.opener],
        ];
        for (const [field, text] of simCopyFields) {
          if (typeof text === 'string' && SIMULATION_LAB_STALE_NEXT_RE.test(text)) {
            blockers.push({
              code: 'SIMULATION_LAB_STALE_NEXT_COPY',
              severity: 'blocker',
              category: 'structural_integrity',
              targetType: 'lesson',
              targetId: lesson.lesson_id,
              message: `Lesson "${lesson.lesson_id}" teaching beat "${beat.beat_id}" (${field}) tells learners to "click Next" on a simulation_lab Interactive Widget; use the on-screen control label (e.g., "click Run event") instead`,
              detail: { beatId: beat.beat_id, field },
            });
          }
        }
      }
    }

    for (const loadedAsset of bundle.assets) {
      if (
        loadedAsset.asset.widget_kind === 'concept_check' &&
        loadedAsset.asset.covers_beat_id &&
        !beatIds.has(loadedAsset.asset.covers_beat_id)
      ) {
        blockers.push({
          code: 'INVALID_LESSON_QUIZ',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: loadedAsset.asset.asset_id,
          message: `ConceptCheck "${loadedAsset.asset.asset_id}" declares unknown covers_beat_id "${loadedAsset.asset.covers_beat_id}" for Lesson "${lesson.lesson_id}"`,
        });
      }

      if (loadedAsset.asset.widget_kind === 'scenario_walkthrough') {
        const referencingBeats = new Set(
          lesson.teaching_beats
            .filter((b) => b.asset_ids.includes(loadedAsset.asset.asset_id))
            .map((b) => b.beat_id)
        );
        for (const st of loadedAsset.asset.stages) {
          if (st.beat_id && !referencingBeats.has(st.beat_id)) {
            blockers.push({
              code: 'INVALID_WALKTHROUGH_BEAT_MAPPING',
              severity: 'blocker',
              category: 'structural_integrity',
              targetType: 'lesson_asset',
              targetId: loadedAsset.asset.asset_id,
              message: `ScenarioWalkthrough "${loadedAsset.asset.asset_id}" stage "${st.stage_id}" declares beat_id "${st.beat_id}" which does not reference this walkthrough in Lesson "${lesson.lesson_id}"`,
            });
          } else if (referencingBeats.size > 1 && !st.beat_id) {
            blockers.push({
              code: 'INVALID_WALKTHROUGH_BEAT_MAPPING',
              severity: 'blocker',
              category: 'structural_integrity',
              targetType: 'lesson_asset',
              targetId: loadedAsset.asset.asset_id,
              message: `ScenarioWalkthrough "${loadedAsset.asset.asset_id}" spans ${referencingBeats.size} Steps in Lesson "${lesson.lesson_id}" but stage "${st.stage_id}" is missing beat_id`,
            });
          }
        }
      }
    }

    if (!Array.isArray(lesson.quiz_asset_ids) || lesson.quiz_asset_ids.length !== 3) {
      blockers.push({
        code: 'INVALID_LESSON_QUIZ',
        severity: 'blocker',
        category: 'structural_integrity',
        targetType: 'lesson',
        targetId: lesson.lesson_id,
        message: `Lesson "${lesson.lesson_id}" quiz_asset_ids must contain exactly 3 Concept Checks (found ${lesson.quiz_asset_ids?.length ?? 0})`,
      });
    } else {
      const seenQuizIds = new Set<string>();
      for (const qid of lesson.quiz_asset_ids) {
        if (seenQuizIds.has(qid)) {
          blockers.push({
            code: 'INVALID_LESSON_QUIZ',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson',
            targetId: lesson.lesson_id,
            message: `Lesson "${lesson.lesson_id}" has duplicate quiz asset_id "${qid}"`,
          });
          continue;
        }
        seenQuizIds.add(qid);
        if (stepAssetIds.has(qid)) {
          blockers.push({
            code: 'INVALID_LESSON_QUIZ',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson',
            targetId: lesson.lesson_id,
            message: `Lesson "${lesson.lesson_id}" quiz asset "${qid}" must not also appear in a teaching beat`,
          });
        }
        const asset = assetById.get(qid);
        if (!asset) {
          blockers.push({
            code: 'INVALID_LESSON_QUIZ',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson',
            targetId: lesson.lesson_id,
            message: `Lesson "${lesson.lesson_id}" quiz_asset_ids references missing asset "${qid}"`,
          });
        } else if (asset.widget_kind !== 'concept_check') {
          blockers.push({
            code: 'INVALID_LESSON_QUIZ',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson_asset',
            targetId: qid,
            message: `Lesson "${lesson.lesson_id}" quiz asset "${qid}" must have widget_kind "concept_check" (found "${asset.widget_kind}")`,
          });
        } else if (!asset.covers_beat_id) {
          blockers.push({
            code: 'INVALID_LESSON_QUIZ',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson_asset',
            targetId: qid,
            message: `Quiz ConceptCheck "${qid}" for Lesson "${lesson.lesson_id}" must declare covers_beat_id`,
          });
        } else if (!beatIds.has(asset.covers_beat_id)) {
          blockers.push({
            code: 'INVALID_LESSON_QUIZ',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson_asset',
            targetId: qid,
            message: `Quiz ConceptCheck "${qid}" declares unknown covers_beat_id "${asset.covers_beat_id}" for Lesson "${lesson.lesson_id}"`,
          });
        }
      }
    }

    // 1b-twins. Quiz twin ConceptChecks (#184 / #185) structural & length caps
    const quizIdSet = new Set(Array.isArray(lesson.quiz_asset_ids) ? lesson.quiz_asset_ids : []);
    const seenTwinParents = new Set<string>();
    for (const loadedAsset of bundle.assets) {
      const asset = loadedAsset.asset;
      if (asset.widget_kind !== 'concept_check' || !asset.twin_of_asset_id) continue;
      const twinId = asset.asset_id;
      const parentId = asset.twin_of_asset_id;

      if (seenTwinParents.has(parentId)) {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Multiple twin ConceptChecks reference parent quiz "${parentId}" in Lesson "${lesson.lesson_id}"`,
        });
      }
      seenTwinParents.add(parentId);

      if (lesson.widget_asset_ids.includes(twinId) || quizIdSet.has(twinId) || stepAssetIds.has(twinId)) {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" must not appear in widget_asset_ids, quiz_asset_ids, or teaching beats for Lesson "${lesson.lesson_id}"`,
        });
      }

      const parentAsset = assetById.get(parentId);
      if (!quizIdSet.has(parentId) || !parentAsset || parentAsset.widget_kind !== 'concept_check') {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" declares twin_of_asset_id "${parentId}" which is not a quiz question in Lesson "${lesson.lesson_id}"`,
        });
      } else if (!asset.covers_beat_id || !beatIds.has(asset.covers_beat_id)) {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" must declare a valid covers_beat_id in Lesson "${lesson.lesson_id}"`,
        });
      } else if (parentAsset.covers_beat_id && asset.covers_beat_id !== parentAsset.covers_beat_id) {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" covers_beat_id "${asset.covers_beat_id}" does not match parent quiz "${parentId}" covers_beat_id "${parentAsset.covers_beat_id}"`,
        });
      }

      if (asset.check_kind !== 'single_choice') {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" must use check_kind "single_choice" (found "${asset.check_kind}")`,
        });
      }
      if (asset.options.length !== 4) {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" must have exactly 4 options (found ${asset.options.length})`,
        });
      }
      if (asset.server_only.correct_option_ids.length !== 1) {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" must have exactly 1 correct_option_id (found ${asset.server_only.correct_option_ids.length})`,
        });
      }

      const promptWords = countWordsForTwinCap(asset.prompt_markdown);
      if (promptWords > TWIN_MAX_PROMPT_WORDS) {
        blockers.push({
          code: 'QUIZ_TWIN_LENGTH_EXCEEDED',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" prompt has ${promptWords} words (max ${TWIN_MAX_PROMPT_WORDS})`,
        });
      }
      if (asset.code_snippet) {
        const codeLines = countLinesForTwinCap(asset.code_snippet);
        if (codeLines > TWIN_MAX_CODE_LINES) {
          blockers.push({
            code: 'QUIZ_TWIN_LENGTH_EXCEEDED',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson_asset',
            targetId: twinId,
            message: `Twin ConceptCheck "${twinId}" code_snippet has ${codeLines} lines (max ${TWIN_MAX_CODE_LINES})`,
          });
        }
      }
      for (const opt of asset.options) {
        const optWords = countWordsForTwinCap(opt.label);
        if (optWords > TWIN_MAX_OPTION_WORDS) {
          blockers.push({
            code: 'QUIZ_TWIN_LENGTH_EXCEEDED',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson_asset',
            targetId: twinId,
            message: `Twin ConceptCheck "${twinId}" option "${opt.option_id}" has ${optWords} words (max ${TWIN_MAX_OPTION_WORDS})`,
          });
        }
        const rationale = asset.server_only.per_option_rationales[opt.option_id] ?? '';
        const ratWords = countWordsForTwinCap(rationale);
        if (ratWords === 0) {
          blockers.push({
            code: 'INVALID_QUIZ_TWIN',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson_asset',
            targetId: twinId,
            message: `Twin ConceptCheck "${twinId}" option "${opt.option_id}" is missing a non-empty rationale`,
          });
        } else if (ratWords > TWIN_MAX_RATIONALE_WORDS) {
          blockers.push({
            code: 'QUIZ_TWIN_LENGTH_EXCEEDED',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'lesson_asset',
            targetId: twinId,
            message: `Twin ConceptCheck "${twinId}" rationale for "${opt.option_id}" has ${ratWords} words (max ${TWIN_MAX_RATIONALE_WORDS})`,
          });
        }
      }
      const summaryWords = countWordsForTwinCap(asset.server_only.explanation_summary);
      if (summaryWords === 0) {
        blockers.push({
          code: 'INVALID_QUIZ_TWIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" is missing a non-empty explanation_summary`,
        });
      } else if (summaryWords > TWIN_MAX_SUMMARY_WORDS) {
        blockers.push({
          code: 'QUIZ_TWIN_LENGTH_EXCEEDED',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: twinId,
          message: `Twin ConceptCheck "${twinId}" explanation_summary has ${summaryWords} words (max ${TWIN_MAX_SUMMARY_WORDS})`,
        });
      }
    }

    // 1c. Lesson exam-word rule (#104): exam words allowed at most once per Lesson,
    // strictly next to a plain-English explanation.
    const learnerSlices: ExamWordTextSlice[] = [];
    if (lesson.learner_title) {
      learnerSlices.push({ field: 'learner_title', text: lesson.learner_title });
    }
    for (let i = 0; i < lesson.teaching_beats.length; i++) {
      const beat = lesson.teaching_beats[i];
      if (!beat.learner) continue;
      const prefix = `teaching_beats[${beat.beat_id}].learner`;
      learnerSlices.push(
        { field: `${prefix}.title`, text: beat.learner.title },
        { field: `${prefix}.explain`, text: beat.learner.explain },
        { field: `${prefix}.try_it`, text: beat.learner.try_it },
        { field: `${prefix}.opener`, text: beat.learner.opener }
      );
      if (Array.isArray(beat.learner.starters)) {
        for (let s = 0; s < beat.learner.starters.length; s++) {
          learnerSlices.push({
            field: `${prefix}.starters[${s}]`,
            text: beat.learner.starters[s],
          });
        }
      }
    }
    const examWordPatterns =
      contract?.examWordPatterns ?? (isCcarF ? EXAM_WORD_PATTERNS : []);
    const examWordEval = evaluateLessonExamWords(learnerSlices, {
      patterns: examWordPatterns,
    });
    for (const v of examWordEval.violations) {
      blockers.push({
        code: 'LESSON_EXAM_WORD_VIOLATION',
        severity: 'blocker',
        category: 'exam_words',
        targetType: 'lesson',
        targetId: lesson.lesson_id,
        message: `Lesson "${lesson.lesson_id}": ${v.message}`,
        detail: {
          word: v.word,
          reason: v.reason,
          count: v.count,
          field: v.field,
        },
      });
    }
  }

  // ============================================================================
  // 2. Production A2UI Compilation (RendererState.commit) & All 4 RPC Dry-Runs
  // ============================================================================
  let widgetDryRunsExecuted = 0;
  const totalWidgetAssets = loaded.lessons.reduce((sum, l) => sum + l.assets.length, 0);
  const stageSurfaceKeyOwner = new Map<string, string>();
  const inlineSurfaceKeyOwner = new Map<string, string>();

  for (const bundle of loaded.lessons) {
    const effectiveLesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
    const topic = topicById.get(effectiveLesson.topic_id);

    for (const loadedAsset of bundle.assets) {
      const assetId = loadedAsset.asset.asset_id;
      const surfaceKeyLenErr = validateWidgetSurfaceKeyLength(assetId);
      if (surfaceKeyLenErr) {
        blockers.push({
          code: 'WIDGET_SURFACE_KEY_TOO_LONG',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: assetId,
          message: surfaceKeyLenErr,
        });
      }
      const stageKey = makeStageSurfaceId(assetId);
      const prevStageOwner = stageSurfaceKeyOwner.get(stageKey);
      if (prevStageOwner && prevStageOwner !== assetId) {
        blockers.push({
          code: 'WIDGET_SURFACE_KEY_COLLISION',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: assetId,
          message: `Widget surface key collision: "${assetId}" and "${prevStageOwner}" both map to stage key "${stageKey}"`,
        });
      } else {
        stageSurfaceKeyOwner.set(stageKey, assetId);
      }
      const inlineKey = makeInlineSurfaceId(assetId);
      const prevInlineOwner = inlineSurfaceKeyOwner.get(inlineKey);
      if (prevInlineOwner && prevInlineOwner !== assetId) {
        blockers.push({
          code: 'WIDGET_SURFACE_KEY_COLLISION',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: assetId,
          message: `Widget surface key collision: "${assetId}" and "${prevInlineOwner}" both map to inline key "${inlineKey}"`,
        });
      } else {
        inlineSurfaceKeyOwner.set(inlineKey, assetId);
      }

      const primaryTsId = bundle.sharedCopy
        ? bundle.sharedCopy.entry.skills[0]
        : loadedAsset.asset.task_statement_ids[0];
      const examDomain = (
        (primaryTsId ? tsById.get(primaryTsId)?.domain_id : undefined) ?? topic?.domain_id
      )?.trim();
      if (!examDomain || !domainIdSet.has(examDomain)) {
        blockers.push({
          code: 'UNKNOWN_ASSET_EXAM_DOMAIN',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'lesson_asset',
          targetId: assetId,
          message: `Cannot resolve examDomain for widget asset "${assetId}" (topic_id="${effectiveLesson.topic_id}", primary task_statement_id="${primaryTsId ?? ''}")`,
        });
        continue;
      }

      widgetDryRunsExecuted += 1;
      const dryRun = runWidgetAssetQaDryRun(loadedAsset.asset, examDomain);
      if (!dryRun.ok) {
        for (const errMsg of dryRun.errors) {
          const isSecretError = /security violation|secret|leak/i.test(errMsg);
          const isCompilerError = /a2ui|uax|renderer|compile|codeSnippet|component/i.test(errMsg);
          blockers.push({
            code: isSecretError
              ? 'CONCEPT_CHECK_SECRET_LEAK'
              : isCompilerError
                ? 'A2UI_COMPILATION_FAILED'
                : 'WIDGET_RPC_DRY_RUN_FAILED',
            severity: 'blocker',
            category: isSecretError
              ? 'secret_stripping'
              : isCompilerError
                ? 'a2ui_compilation'
                : 'rpc_dry_run',
            targetType: 'lesson_asset',
            targetId: loadedAsset.asset.asset_id,
            message: errMsg,
            detail: {
              lessonId: bundle.lesson.lesson_id,
              widgetKind: loadedAsset.asset.widget_kind,
              rpcExecuted: dryRun.rpcExecuted,
            },
          });
        }
      }
    }
  }

  // ============================================================================
  // 3. Explicit §17 Exclusion Scanner (Lessons, Assets, Scenarios, Items + source_refs)
  // ============================================================================
  const sec17Inputs: Section17ScanInput[] = [];
  const boundaryNoteTargets = new Set<string>();
  const copiedLessonIdSet = new Set(
    loaded.lessons.filter((b) => Boolean(b.sharedCopy)).map((b) => b.lesson.lesson_id)
  );
  const copyAllowedDocSlugs: ReadonlySet<string> | null = contract
    ? new Set([...contract.allowedDocSlugs, contract.guide.docSlug])
    : isCcarF
      ? new Set(CURATED_CORPUS_MANIFEST.map((e) => e.docSlug))
      : null;

  const excludedUrlSubtreeRules =
    contract?.offLimitsPolicy.excludedUrlSubtreeRules ?? [];

  const checkOutOfScopeSourceRefs = (
    targetType: 'lesson' | 'lesson_asset' | 'scenario' | 'item',
    targetId: string,
    field: string,
    refs: ReadonlyArray<SourceRefInput>,
    copyOpts?: {
      lessonId: string;
      homeGuideDocSlug: string;
    }
  ) => {
    for (const ref of refs) {
      if (copyOpts && isGuideSectionKey(ref.ref_value, copyOpts.homeGuideDocSlug)) {
        continue;
      }
      const docSlug = ref.ref_value.split('#')[0];
      if (copyOpts && copyAllowedDocSlugs && !copyAllowedDocSlugs.has(docSlug)) {
        blockers.push({
          code: 'DISALLOWED_COPY_SOURCE_REF',
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'shared_lesson',
          targetId: copyOpts.lessonId,
          message: `Copied Shared Lesson "${copyOpts.lessonId}" (${targetType}:${targetId} ${field}) cites doc "${docSlug}", which is not in this exam's allowed documentation set`,
          detail: { field, docSlug, refValue: ref.ref_value },
        });
      }
      const subtree = detectOutOfScopeSubtree(ref.ref_value, docSlug, {
        examScopedRules: excludedUrlSubtreeRules,
      });
      if (subtree.excluded) {
        blockers.push({
          code: 'SECTION_17_EXCLUSION_VIOLATION',
          severity: 'blocker',
          category: 'section_17',
          targetType,
          targetId,
          message: `Excluded source_ref subtree on ${targetType}:${targetId} (${field}, rule=${subtree.ruleId ?? 'sec17_excluded_subtree'}): ${subtree.reason ?? 'out-of-scope documentation subtree'}`,
          detail: { ruleId: subtree.ruleId ?? 'sec17_excluded_subtree', field },
        });
      }
    }
  };

  for (const bundle of loaded.lessons) {
    const isCopy = Boolean(bundle.sharedCopy);
    const lesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
    const homeGuide = bundle.sharedCopy
      ? resolveHomeGuideMetadata(
          bundle.sharedCopy.homeExamId,
          undefined,
          options?.examContractOverride
        )
      : null;
    const copyRefOpts =
      isCopy && homeGuide
        ? { lessonId: lesson.lesson_id, homeGuideDocSlug: homeGuide.docSlug }
        : undefined;

    if (!isCopy && lesson.section_17_boundary_note) {
      boundaryNoteTargets.add(`lesson:${lesson.lesson_id}`);
    }
    checkOutOfScopeSourceRefs(
      'lesson',
      lesson.lesson_id,
      'core_source_refs',
      lesson.core_source_refs,
      copyRefOpts
    );
    for (const { field, ref } of listAuthoredTutorRefs(lesson)) {
      if (field !== 'excluded_source_refs') {
        checkOutOfScopeSourceRefs('lesson', lesson.lesson_id, field, [ref], copyRefOpts);
      }
    }
    for (const fact of lesson.checked_facts ?? []) {
      if (copyRefOpts && copyAllowedDocSlugs) {
        for (const src of fact.sources) {
          if (isGuideSectionKey(src, copyRefOpts.homeGuideDocSlug)) continue;
          const docSlug = src.split('#')[0];
          if (!copyAllowedDocSlugs.has(docSlug)) {
            blockers.push({
              code: 'DISALLOWED_COPY_SOURCE_REF',
              severity: 'blocker',
              category: 'structural_integrity',
              targetType: 'shared_lesson',
              targetId: lesson.lesson_id,
              message: `Copied Shared Lesson "${lesson.lesson_id}" checked_facts.${fact.id} cites doc "${docSlug}", which is not in this exam's allowed documentation set`,
              detail: { field: `checked_facts.${fact.id}.sources`, docSlug, refValue: src },
            });
          }
        }
      }
      if (fact.official_url && examCode) {
        const refCheck = evaluateReferenceUrl(fact.official_url, examCode, {
          guideVersion,
          contract,
        });
        if (!refCheck.allowed) {
          const isSubtreeExclusion = Boolean(refCheck.ruleId);
          blockers.push({
            code: isSubtreeExclusion
              ? 'SECTION_17_EXCLUSION_VIOLATION'
              : 'LESSON_FACTS_DISALLOWED_URL',
            severity: 'blocker',
            category: isSubtreeExclusion ? 'section_17' : 'structural_integrity',
            targetType: 'lesson',
            targetId: lesson.lesson_id,
            message: isSubtreeExclusion
              ? `Excluded checked_facts official_url on lesson:${lesson.lesson_id} (checked_facts.${fact.id}.official_url, rule=${refCheck.ruleId}): ${refCheck.reason ?? 'out-of-scope documentation subtree'}`
              : `Disallowed checked_facts official_url on lesson:${lesson.lesson_id} (checked_facts.${fact.id}.official_url): ${refCheck.reason ?? 'disallowed reference URL'}`,
            detail: {
              field: `checked_facts.${fact.id}.official_url`,
              officialUrl: fact.official_url,
              ...(refCheck.ruleId ? { ruleId: refCheck.ruleId } : {}),
              ...(refCheck.reason ? { reason: refCheck.reason } : {}),
            },
          });
        }
      }
      if (isCopy) {
        sec17Inputs.push(
          {
            targetType: 'lesson',
            targetId: lesson.lesson_id,
            field: `checked_facts.${fact.id}.wrong_belief`,
            text: fact.wrong_belief,
          },
          {
            targetType: 'lesson',
            targetId: lesson.lesson_id,
            field: `checked_facts.${fact.id}.fact`,
            text: fact.fact,
          }
        );
      }
    }
    sec17Inputs.push(
      { targetType: 'lesson', targetId: lesson.lesson_id, field: 'title', text: lesson.title },
      ...(lesson.learner_title
        ? [{ targetType: 'lesson' as const, targetId: lesson.lesson_id, field: 'learner_title', text: lesson.learner_title }]
        : []),
      { targetType: 'lesson', targetId: lesson.lesson_id, field: 'learning_goal', text: lesson.learning_goal },
      // Exclude copied Lessons' Home `lesson.summary` (#207)
      ...(!isCopy
        ? [{ targetType: 'lesson' as const, targetId: lesson.lesson_id, field: 'summary', text: lesson.summary }]
        : [])
    );
    for (let i = 0; i < lesson.teaching_beats.length; i++) {
      const beat = lesson.teaching_beats[i];
      sec17Inputs.push(
        { targetType: 'lesson', targetId: lesson.lesson_id, field: `teaching_beats[${i}].title`, text: beat.title },
        { targetType: 'lesson', targetId: lesson.lesson_id, field: `teaching_beats[${i}].target_concept`, text: beat.target_concept },
        { targetType: 'lesson', targetId: lesson.lesson_id, field: `teaching_beats[${i}].check_goal`, text: beat.check_goal }
      );
      for (let t = 0; t < beat.exam_traps.length; t++) {
        sec17Inputs.push({
          targetType: 'lesson',
          targetId: lesson.lesson_id,
          field: `teaching_beats[${i}].exam_traps[${t}]`,
          text: beat.exam_traps[t],
        });
      }
      if (beat.learner) {
        sec17Inputs.push(
          { targetType: 'lesson', targetId: lesson.lesson_id, field: `teaching_beats[${i}].learner.title`, text: beat.learner.title },
          { targetType: 'lesson', targetId: lesson.lesson_id, field: `teaching_beats[${i}].learner.explain`, text: beat.learner.explain },
          { targetType: 'lesson', targetId: lesson.lesson_id, field: `teaching_beats[${i}].learner.try_it`, text: beat.learner.try_it },
          { targetType: 'lesson', targetId: lesson.lesson_id, field: `teaching_beats[${i}].learner.opener`, text: beat.learner.opener }
        );
        if (Array.isArray(beat.learner.starters)) {
          for (let s = 0; s < beat.learner.starters.length; s++) {
            sec17Inputs.push({
              targetType: 'lesson',
              targetId: lesson.lesson_id,
              field: `teaching_beats[${i}].learner.starters[${s}]`,
              text: beat.learner.starters[s],
            });
          }
        }
      }
    }

    for (const loadedAsset of bundle.assets) {
      const asset = loadedAsset.asset;
      if (!isCopy && asset.section_17_boundary_note) {
        boundaryNoteTargets.add(`lesson_asset:${asset.asset_id}`);
      }
      checkOutOfScopeSourceRefs(
        'lesson_asset',
        asset.asset_id,
        'source_refs',
        asset.source_refs,
        copyRefOpts
      );
      sec17Inputs.push({
        targetType: 'lesson_asset',
        targetId: asset.asset_id,
        field: 'title',
        text: asset.title,
      });
      const isExcludedCopyLabTutorNotes =
        isCopy && (asset.widget_kind === 'request_lab' || asset.widget_kind === 'what_if_lab');
      if (asset.tutor_notes && !isExcludedCopyLabTutorNotes) {
        sec17Inputs.push({
          targetType: 'lesson_asset',
          targetId: asset.asset_id,
          field: 'tutor_notes',
          text: asset.tutor_notes,
        });
      }
      if (asset.widget_kind === 'simulation_lab') {
        sec17Inputs.push({
          targetType: 'lesson_asset',
          targetId: asset.asset_id,
          field: 'scenario_summary',
          text: asset.scenario_summary,
        });
      } else if (asset.widget_kind === 'concept_check') {
        checkOutOfScopeSourceRefs(
          'lesson_asset',
          asset.asset_id,
          'server_only.grading_source_refs',
          asset.server_only.grading_source_refs,
          copyRefOpts
        );
        sec17Inputs.push(
          { targetType: 'lesson_asset', targetId: asset.asset_id, field: 'prompt_markdown', text: asset.prompt_markdown },
          ...(asset.code_snippet
            ? [{ targetType: 'lesson_asset' as const, targetId: asset.asset_id, field: 'code_snippet', text: asset.code_snippet }]
            : []),
          { targetType: 'lesson_asset', targetId: asset.asset_id, field: 'server_only.explanation_summary', text: asset.server_only.explanation_summary }
        );
        for (const opt of asset.options) {
          sec17Inputs.push({
            targetType: 'lesson_asset',
            targetId: asset.asset_id,
            field: `options.${opt.option_id}`,
            text: `${opt.label} ${opt.detail ?? ''}`,
          });
        }
        for (const [oid, rat] of Object.entries(asset.server_only.per_option_rationales)) {
          sec17Inputs.push({
            targetType: 'lesson_asset',
            targetId: asset.asset_id,
            field: `server_only.per_option_rationales.${oid}`,
            text: rat,
          });
        }
      } else if (asset.widget_kind === 'scenario_walkthrough') {
        if (asset.subtitle) {
          sec17Inputs.push({
            targetType: 'lesson_asset',
            targetId: asset.asset_id,
            field: 'subtitle',
            text: asset.subtitle,
          });
        }
        for (const st of asset.stages) {
          if (st.title) {
            sec17Inputs.push({
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: `stages.${st.stage_id}.title`,
              text: st.title,
            });
          }
          sec17Inputs.push({
            targetType: 'lesson_asset',
            targetId: asset.asset_id,
            field: `stages.${st.stage_id}.prompt_markdown`,
            text: st.prompt_markdown,
          });
          if (st.context_note) {
            sec17Inputs.push({
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: `stages.${st.stage_id}.context_note`,
              text: st.context_note,
            });
          }
          for (const ch of st.choices) {
            sec17Inputs.push({
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: `stages.${st.stage_id}.choices.${ch.choice_id}`,
              text: `${ch.label} ${ch.consequence_markdown}`,
            });
            if (ch.summary) {
              sec17Inputs.push({
                targetType: 'lesson_asset',
                targetId: asset.asset_id,
                field: `stages.${st.stage_id}.choices.${ch.choice_id}.summary`,
                text: ch.summary,
              });
            }
            if (ch.tradeoff_note) {
              sec17Inputs.push({
                targetType: 'lesson_asset',
                targetId: asset.asset_id,
                field: `stages.${st.stage_id}.choices.${ch.choice_id}.tradeoff_note`,
                text: ch.tradeoff_note,
              });
            }
          }
        }
      } else if (asset.widget_kind === 'config_inspector') {
        if (asset.subtitle) {
          sec17Inputs.push({
            targetType: 'lesson_asset',
            targetId: asset.asset_id,
            field: 'subtitle',
            text: asset.subtitle,
          });
        }
        for (const tab of asset.tabs) {
          sec17Inputs.push(
            {
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: `tabs.${tab.id}.label`,
              text: tab.label,
            },
            {
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: `tabs.${tab.id}.content`,
              text: `${tab.content} ${tab.summary ?? ''}`,
            }
          );
          if (tab.reference_content) {
            sec17Inputs.push({
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: `tabs.${tab.id}.reference_content`,
              text: tab.reference_content,
            });
          }
        }
        if (asset.reference_solution) {
          for (const [tabId, refContent] of Object.entries(asset.reference_solution)) {
            sec17Inputs.push({
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: `reference_solution.${tabId}`,
              text: refContent,
            });
          }
        }
        if (asset.finished_example) {
          sec17Inputs.push(
            {
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: 'finished_example.company_line',
              text: asset.finished_example.company_line,
            },
            {
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: 'finished_example.path',
              text: asset.finished_example.path,
            },
            {
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: 'finished_example.content',
              text: asset.finished_example.content,
            }
          );
          for (let a = 0; a < asset.finished_example.annotations.length; a++) {
            sec17Inputs.push({
              targetType: 'lesson_asset',
              targetId: asset.asset_id,
              field: `finished_example.annotations.${a}.note`,
              text: asset.finished_example.annotations[a].note,
            });
          }
        }
      } else if (asset.widget_kind === 'architecture_diagram') {
        if (asset.subtitle) {
          sec17Inputs.push({
            targetType: 'lesson_asset',
            targetId: asset.asset_id,
            field: 'subtitle',
            text: asset.subtitle,
          });
        }
        for (const node of asset.nodes) {
          sec17Inputs.push({
            targetType: 'lesson_asset',
            targetId: asset.asset_id,
            field: `nodes.${node.id}`,
            text: `${node.label} ${node.detail ?? ''}`,
          });
        }
        for (let e = 0; e < asset.edges.length; e++) {
          sec17Inputs.push({
            targetType: 'lesson_asset',
            targetId: asset.asset_id,
            field: `edges[${e}].label`,
            text: asset.edges[e].label,
          });
        }
      } else if (asset.widget_kind === 'request_lab' || asset.widget_kind === 'what_if_lab') {
        for (const { field, text } of collectLabTexts(asset.lab)) {
          sec17Inputs.push({ targetType: 'lesson_asset', targetId: asset.asset_id, field, text });
        }
      }
    }
  }

  for (const mock of loaded.mockExams) {
    for (const scen of mock.scenarios ?? []) {
      if (scen.section_17_boundary_note) {
        boundaryNoteTargets.add(`scenario:${scen.scenario_id}`);
      }
      checkOutOfScopeSourceRefs('scenario', scen.scenario_id, 'source_refs', scen.source_refs);
      sec17Inputs.push(
        { targetType: 'scenario', targetId: scen.scenario_id, field: 'title', text: scen.title },
        { targetType: 'scenario', targetId: scen.scenario_id, field: 'body_markdown', text: scen.body_markdown }
      );
      for (const art of scen.artifacts) {
        sec17Inputs.push({
          targetType: 'scenario',
          targetId: scen.scenario_id,
          field: `artifacts.${art.artifact_id}`,
          text: `${art.title} ${art.content}`,
        });
      }
    }
  }

  // Scan ALL persisted graded items (active + retired) for §17 exclusions and out-of-scope source_refs
  for (const { item } of allGradedItems) {
    if (item.section_17_boundary_note) {
      boundaryNoteTargets.add(`item:${item.item_id}`);
    }
    checkOutOfScopeSourceRefs('item', item.item_id, 'source_refs', item.source_refs);
    checkOutOfScopeSourceRefs(
      'item',
      item.item_id,
      'answer_key.grading_source_refs',
      item.answer_key.grading_source_refs
    );
    sec17Inputs.push({
      targetType: 'item',
      targetId: item.item_id,
      field: 'stem_markdown',
      text: item.stem_markdown,
    });
    for (const opt of item.options) {
      sec17Inputs.push({
        targetType: 'item',
        targetId: item.item_id,
        field: `options.${opt.option_id}`,
        text: opt.text_markdown,
      });
    }
    sec17Inputs.push({
      targetType: 'item',
      targetId: item.item_id,
      field: 'answer_key.explanation_summary',
      text: item.answer_key.explanation_summary,
    });
    for (const [oid, rat] of Object.entries(item.answer_key.per_option_rationales)) {
      sec17Inputs.push({
        targetType: 'item',
        targetId: item.item_id,
        field: `answer_key.per_option_rationales.${oid}`,
        text: rat,
      });
    }
  }

  const sec17Matches = scanSection17Exclusions(
    sec17Inputs,
    loaded.syllabus.out_of_scope_rules,
    { contract }
  );
  for (const v of sec17Matches) {
    const key = `${v.targetType}:${v.targetId}`;
    const hasBoundaryNote = boundaryNoteTargets.has(key);
    const directApproval =
      v.targetType === 'lesson' && copiedLessonIdSet.has(v.targetId)
        ? approvalByKey.get(`shared_lesson:${v.targetId}`)
        : approvalByKey.get(key);
    const parentLessonApproval =
      !directApproval && v.targetType === 'lesson_asset'
        ? loaded.lessons
            .filter((l) => l.assets.some((a) => a.asset.asset_id === v.targetId))
            .map((l) =>
              approvalByKey.get(
                l.sharedCopy
                  ? `shared_lesson:${l.lesson.lesson_id}`
                  : `lesson:${l.lesson.lesson_id}`
              )
            )
            .find(Boolean)
        : undefined;
    const hasSection17Adjudication = directApproval
      ? hasValidAdjudication(directApproval, 'section_17_scope', {
          ruleId: v.ruleId,
          requireRuleId: true,
          rejectUnrelatedTargetId: v.targetId,
        })
      : hasValidAdjudication(parentLessonApproval, 'section_17_scope', {
          relatedTargetId: v.targetId,
          requireRelatedTargetId: true,
          ruleId: v.ruleId,
          requireRuleId: true,
        });

    if (
      v.ruleId !== 'authored_content_forbidden' &&
      (hasBoundaryNote || hasSection17Adjudication)
    ) {
      section17BoundaryFlags.push({
        targetType: v.targetType,
        targetId: v.targetId,
        ruleId: v.ruleId,
        field: v.field,
        matchedText: '[redacted]',
      });
      if (!hasSection17Adjudication) {
        warnings.push({
          code: 'SECTION_17_BOUNDARY_REQUIRES_ADJUDICATION',
          severity: 'warning',
          category: 'section_17',
          targetType: v.targetType,
          targetId: v.targetId,
          message: `§17 boundary note detected on ${key} (${v.field}, rule=${v.ruleId}); requires written independent reviewer section_17_scope adjudication before publish`,
          detail: { ruleId: v.ruleId, field: v.field },
        });
      }
    } else {
      blockers.push({
        code: 'SECTION_17_EXCLUSION_VIOLATION',
        severity: 'blocker',
        category: 'section_17',
        targetType: v.targetType,
        targetId: v.targetId,
        message: `Unflagged §17 out-of-scope violation on ${key} (${v.field}, rule=${v.ruleId}): ${v.reason}`,
        detail: { ruleId: v.ruleId, field: v.field },
      });
    }
  }

  // Also record explicit section_17_boundary_note targets even if they didn't hit a regex keyword
  for (const key of boundaryNoteTargets) {
    const [targetType, targetId] = key.split(':') as ['lesson' | 'lesson_asset' | 'scenario' | 'item', string];
    if (!section17BoundaryFlags.some((f) => f.targetType === targetType && f.targetId === targetId)) {
      section17BoundaryFlags.push({
        targetType,
        targetId,
        ruleId: 'explicit_boundary_note',
        field: 'section_17_boundary_note',
        matchedText: 'section_17_boundary_note',
      });
    }
  }

  // ============================================================================
  // 4. Exact Duplicate, Duplicate Options, Exam Guide v1.2 Sample Fingerprints & Near-Duplicates
  // ============================================================================
  const fpCandidates: FingerprintCandidateItem[] = allGradedItems.map((entry) => ({
    itemId: entry.item.item_id,
    bank: entry.bank,
    stem: entry.item.stem_markdown,
    options: entry.item.options.map((o) => o.text_markdown),
    ...(entry.item.status === 'retired' ? { retired: true } : {}),
  }));

  for (const bundle of loaded.lessons) {
    for (const loadedAsset of bundle.assets) {
      if (loadedAsset.asset.widget_kind === 'concept_check') {
        fpCandidates.push({
          itemId: loadedAsset.asset.asset_id,
          bank: 'concept_check',
          stem: loadedAsset.asset.prompt_markdown,
          options: loadedAsset.asset.options.map((o) => o.label),
        });
      }
    }
  }

  const scanSets: SampleFingerprintScanSet[] = [
    ...(sampleFingerprints.length > 0
      ? [{ guideLabel: ownGuideLabel, fingerprints: sampleFingerprints }]
      : []),
    ...additionalSampleFingerprintSets,
  ];
  const combinedSampleFingerprintsChecked = scanSets.reduce(
    (sum, set) => sum + set.fingerprints.length,
    0
  );

  const dupScan = detectDuplicateAndSampleMatches(fpCandidates, {
    sampleFingerprintSets: scanSets,
    nearDuplicateThreshold: options?.nearDuplicateThreshold,
  });

  for (const dup of dupScan.exactDuplicates) {
    blockers.push({
      code: 'EXACT_DUPLICATE_ITEM',
      severity: 'blocker',
      category: 'duplicate',
      targetType: 'item',
      targetId: dup.itemIds[0],
      message: `Exact duplicate stem detected across items [${dup.itemIds.join(', ')}] (sha256=${dup.fingerprint.slice(0, 12)}…)`,
      detail: { itemIds: dup.itemIds, banks: dup.banks, fingerprint: dup.fingerprint },
    });
  }

  for (const dupOpt of dupScan.duplicateOptions) {
    blockers.push({
      code: 'DUPLICATE_OPTION_TEXT',
      severity: 'blocker',
      category: 'duplicate',
      targetType: 'item',
      targetId: dupOpt.itemId,
      message: `Item "${dupOpt.itemId}" contains duplicate normalized option text`,
    });
  }

  for (const sm of dupScan.sampleMatches) {
    const guideLabel = sm.guideLabel || ownGuideLabel;
    blockers.push({
      code:
        sm.matchKind === 'exact_sha256'
          ? 'EXAM_GUIDE_SAMPLE_MATCH'
          : 'EXAM_GUIDE_SAMPLE_SHINGLE_MATCH',
      severity: 'blocker',
      category: 'exam_guide_sample',
      targetType: 'item',
      targetId: sm.itemId,
      message: `Item "${sm.itemId}" matched excluded ${guideLabel} sample question "${sm.sampleId}" (${sm.matchKind}${
        sm.jaccard !== undefined ? `, jaccard=${sm.jaccard}, containment=${sm.containment}` : ''
      })`,
      detail: { ...sm, guideLabel },
    });
  }

  for (const nd of dupScan.nearDuplicates) {
    warnings.push({
      code: 'NEAR_DUPLICATE_ITEM',
      severity: 'warning',
      category: 'editorial',
      targetType: 'item',
      targetId: nd.itemA,
      message: `Near-duplicate stems between "${nd.itemA}" and "${nd.itemB}" (Jaccard=${nd.similarity}); requires independent reviewer adjudication before publish`,
      detail: { itemA: nd.itemA, itemB: nd.itemB, similarity: nd.similarity },
    });
  }

  // ============================================================================
  // 5. Non-Blocking Editorial Warnings
  // ============================================================================
  // 5a. Option length balance (> 1.6x median option length)
  for (const { item } of activeGradedItems) {
    const lengths = item.options.map((o) => o.text_markdown.trim().length);
    const median = computeMedian(lengths);
    const maxLen = Math.max(...lengths);
    if (median > 0 && maxLen > EDITORIAL_OPTION_LENGTH_MAX_RATIO * median) {
      const ratio = Number((maxLen / median).toFixed(2));
      warnings.push({
        code: 'EDITORIAL_OPTION_LENGTH_IMBALANCE',
        severity: 'warning',
        category: 'editorial',
        targetType: 'item',
        targetId: item.item_id,
        message: `Option length imbalance on "${item.item_id}": longest option (${maxLen} chars) is ${ratio}x the median (${median} chars), exceeding ${EDITORIAL_OPTION_LENGTH_MAX_RATIO}x target`,
        detail: { maxLen, median, ratio },
      });
    }
  }

  // 5b. Negative stem ratio (> 5% of items)
  if (activeGradedItems.length > 0) {
    const negativeItems = activeGradedItems
      .filter(({ item }) => isNegativeStem(item.stem_markdown))
      .map(({ item }) => item.item_id);
    const negRatio = negativeItems.length / activeGradedItems.length;
    if (negRatio > EDITORIAL_NEGATIVE_STEM_MAX_RATIO) {
      warnings.push({
        code: 'EDITORIAL_NEGATIVE_STEM_RATIO',
        severity: 'warning',
        category: 'editorial',
        targetType: 'course',
        targetId: loaded.syllabus.course_id,
        message: `Negative stem ratio ${(negRatio * 100).toFixed(1)}% (${negativeItems.length}/${activeGradedItems.length}) exceeds ${(EDITORIAL_NEGATIVE_STEM_MAX_RATIO * 100).toFixed(0)}% editorial target`,
        detail: { count: negativeItems.length, total: activeGradedItems.length, ratio: Number(negRatio.toFixed(4)), itemIds: negativeItems.slice(0, 20) },
      });
    }
  }

  // 5c. Mock Exam difficulty distribution (~20% foundational, ~50% applied, ~30% architectural)
  for (const mock of loaded.mockExams) {
    const mockActiveItems = getMockExamItems(mock).filter((i) => i.status === 'active');
    if (mockActiveItems.length >= 10 || loaded.syllabus.syllabus_scope === 'full') {
      const counts = { foundational: 0, applied: 0, architectural: 0 };
      for (const item of mockActiveItems) {
        counts[normalizeDifficultyBucket(item.difficulty)] += 1;
      }
      const total = mockActiveItems.length || 1;
      const pcts = {
        foundational: counts.foundational / total,
        applied: counts.applied / total,
        architectural: counts.architectural / total,
      };
      const deviations: string[] = [];
      for (const bucket of ['foundational', 'applied', 'architectural'] as const) {
        const target = EDITORIAL_MOCK_DIFFICULTY_TARGETS[bucket];
        if (Math.abs(pcts[bucket] - target) > EDITORIAL_MOCK_DIFFICULTY_TOLERANCE) {
          deviations.push(
            `${bucket}=${(pcts[bucket] * 100).toFixed(1)}% (target ${(target * 100).toFixed(0)}%)`
          );
        }
      }
      if (deviations.length > 0) {
        warnings.push({
          code: 'EDITORIAL_MOCK_DIFFICULTY_SKEW',
          severity: 'warning',
          category: 'editorial',
          targetType: 'mock_exam',
          targetId: mock.form_id,
          message: `Mock Exam "${mock.form_id}" difficulty distribution deviates from ~20/50/30% target: ${deviations.join(', ')}`,
          detail: { total: mockActiveItems.length, counts, percentages: pcts },
        });
      }
    }
  }

  // 5d. Task Statement depth (< 4 authored items per Task Statement)
  const itemCountByTs = new Map<string, number>();
  for (const ts of loaded.syllabus.task_statements) {
    itemCountByTs.set(ts.task_statement_id, 0);
  }
  for (const { item } of activeGradedItems) {
    itemCountByTs.set(
      item.primary_task_statement_id,
      (itemCountByTs.get(item.primary_task_statement_id) ?? 0) + 1
    );
  }
  if (!options?.publicOnly) {
    for (const [tsId, count] of itemCountByTs) {
      if (count < EDITORIAL_MIN_ITEMS_PER_TASK_STATEMENT) {
        warnings.push({
          code: 'EDITORIAL_TASK_STATEMENT_DEPTH',
          severity: 'warning',
          category: 'editorial',
          targetType: 'syllabus',
          targetId: tsId,
          message: `Task Statement "${tsId}" has only ${count} active item(s) across the bank (editorial target >= ${EDITORIAL_MIN_ITEMS_PER_TASK_STATEMENT})`,
          detail: { taskStatementId: tsId, itemCount: count, minimumTarget: EDITORIAL_MIN_ITEMS_PER_TASK_STATEMENT },
        });
      }
    }
  }

  // ============================================================================
  // 6. Blind Guessing Checks (Topic Tests, Mock Exams, Lesson Sets & Bank Totals)
  // ============================================================================
  const guessingResult = evaluateReleaseGuessingChecks(loaded, {
    releaseMode: strictGateModes,
    gateModeOverrides: options?.guessingGateOverrides,
    gateModeMap: options?.guessingGateModeMap,
    publishedBeforeChecks: options?.publishedBeforeChecks,
    includeLocalItemDetails: Boolean(options?.privateDir),
    contract,
  });
  blockers.push(...guessingResult.blockers);
  warnings.push(...guessingResult.warnings);

  // ============================================================================
  // 7. Graded-Source Release Gate, Teaching-Step Links, Config Exercise Rules & Checked Facts
  // ============================================================================
  // Graded-source release gate (#211): runs across full_course, hidden_course, and
  // fixture_slice (skipped under --public-only where private banks are absent), independent
  // of Pinecone. Every active Topic Test and Mock Exam `answer_key.grading_source_refs` entry
  // must resolve via the exam's non-linkOnly corpusManifest under Part 2 Indexed-corpus rules.
  if (!options?.publicOnly && examCode) {
    const gradedCorpusManifest: ReadonlyArray<CuratedDocEntry> | null =
      contract?.corpusManifest ?? (isCcarF ? CURATED_CORPUS_MANIFEST : null);
    const gradedManifestBySlug = new Map(
      (gradedCorpusManifest ?? []).map((entry) => [entry.docSlug, entry] as const)
    );
    const activeGradedItems: Array<TopicTestItemDocument | MockExamItemDocument> = [
      ...loaded.topicTests.flatMap((tt) => tt.items.filter((i) => i.status === 'active')),
      ...loaded.mockExams.flatMap((m) =>
        getMockExamItems(m).filter((i) => i.status === 'active')
      ),
    ];
    for (const item of activeGradedItems) {
      for (const ref of item.answer_key.grading_source_refs) {
        const rawVal = ref.ref_value.trim();
        const hashIdx = rawVal.indexOf('#');
        const docSlug = hashIdx >= 0 ? rawVal.slice(0, hashIdx) : rawVal;
        const anchor = hashIdx >= 0 ? rawVal.slice(hashIdx + 1) : null;

        let reason: string | null = null;
        let resolvedUrl: string | undefined;

        if (!gradedCorpusManifest) {
          reason = `No corpusManifest registered for exam "${examCode}" (guide v${guideVersion})`;
        } else {
          const entry = gradedManifestBySlug.get(docSlug);
          if (!entry) {
            reason = `docSlug "${docSlug}" is not listed on exam "${examCode}" corpusManifest`;
          } else if (entry.linkOnly === true) {
            reason = `Manifest entry "${docSlug}" is marked linkOnly: true and cannot back graded items`;
          } else {
            resolvedUrl = buildCanonicalUrlForManifestRef(entry, anchor);
            const urlCheck = evaluateIndexedCorpusUrl(resolvedUrl, examCode, {
              guideVersion,
              contract,
              manifest: gradedCorpusManifest,
              docSlug,
            });
            if (!urlCheck.allowed) {
              reason =
                urlCheck.reason ??
                `Resolved URL "${resolvedUrl}" rejected by Part 2 Indexed-corpus rule for exam "${examCode}"`;
            }
          }
        }

        if (reason) {
          blockers.push({
            code: 'GRADED_SOURCE_REF_DISALLOWED',
            severity: 'blocker',
            category: 'structural_integrity',
            targetType: 'item',
            targetId: item.item_id,
            message: `Active graded item "${item.item_id}" grading_source_refs entry "${rawVal}" is disallowed: ${reason}`,
            detail: {
              ref_value: rawVal,
              docSlug,
              ...(resolvedUrl ? { resolvedUrl } : {}),
              reason,
            },
          });
        }
      }
    }
  }

  const factsAllowedDocSlugs = contract?.corpusManifest
    ? new Set([...contract.corpusManifest.map((entry) => entry.docSlug), contract.guide.docSlug])
    : contract
      ? new Set([...contract.allowedDocSlugs, contract.guide.docSlug])
      : undefined;

  const sharedExamAnswerFindings: QaFinding[] =
    !options?.publicOnly && loaded.sharedLessons && loaded.sharedLessons.length > 0
      ? validateSharedLessonExamAnswerCoverage({
          sharedLessons: loaded.sharedLessons,
          entryToItems: loaded.sharedLessonExamAnswers,
          activeTopicTestItemIds: new Set(
            loaded.topicTests.flatMap((tt) =>
              tt.items.filter((i) => i.status === 'active').map((i) => i.item_id)
            )
          ),
          uncoveredSeverity: strictGateModes ? 'blocker' : 'warning',
        }).map((issue) => ({
          code: issue.code,
          severity: issue.severity,
          category: 'structural_integrity' as const,
          targetType: 'shared_lesson' as const,
          targetId: issue.lessonId,
          message: issue.message,
          detail: { entryKey: issue.entryKey },
        }))
      : [];

  const isContractlessFallback =
    !isCcarF && contract === null && !options?.releaseMode && !strictGateModes;
  const teachingStepBaseMap =
    options?.teachingStepGateModeMap ??
    buildTeachingStepGateModeMapForRelease(loaded, {
      isCcarF,
      defaultMode: isContractlessFallback ? 'warning' : 'blocker',
    });
  const failClosedOnMissingNonCcarFKey = !isCcarF && !isContractlessFallback;

  const linkAndRuleFindings = [
    ...runTeachingStepCheck(loaded, {
      modeByFormId: Object.fromEntries(
        [...loaded.topicTests, ...loaded.mockExams].map(({ form_id }) => [
          form_id,
          resolveReleaseGateMode(teachingStepBaseMap, form_id, {
            syllabusScope: loaded.syllabus.syllabus_scope,
            releaseMode: strictGateModes,
            overrides: options?.teachingStepGateOverrides,
            publishedBeforeChecks: options?.publishedBeforeChecks,
            failClosedOnMissingKey: failClosedOnMissingNonCcarFKey,
          }),
        ])
      ),
    }),
    ...runConfigRulesQaCheck(loaded, { publishedBeforeChecks: options?.publishedBeforeChecks }),
    ...runLessonFactsCheck(loaded, {
      releaseMode: strictGateModes,
      isActivation: options?.publishedBeforeChecks !== undefined,
      allowedDocSlugs: factsAllowedDocSlugs,
      corpusManifest: contract?.corpusManifest,
    }),
    ...runGuideDifferencesAndExamWordsQaCheck(loaded, {
      contract,
      examContractOverride: options?.examContractOverride,
    }),
    ...sharedExamAnswerFindings,
  ];
  for (const finding of linkAndRuleFindings) {
    (finding.severity === 'blocker' ? blockers : warnings).push(finding);
  }

  const topicTestItemsCount = loaded.topicTests.reduce(
    (sum, tt) => sum + tt.items.filter((i) => i.status === 'active').length,
    0
  );
  const mockExamItemsCount = loaded.mockExams.reduce(
    (sum, m) => sum + getMockExamItems(m).filter((i) => i.status === 'active').length,
    0
  );

  const mockDomainSplits: Record<string, Record<string, number>> = {};
  const orderedDomainIds = [...loaded.syllabus.exam_domains]
    .sort((a, b) => a.display_order - b.display_order)
    .map((d) => d.domain_id);
  for (const mock of loaded.mockExams) {
    const split: Record<string, number> = {};
    for (const domainId of orderedDomainIds) {
      split[domainId] = 0;
    }
    for (const item of getMockExamItems(mock)) {
      if (item.status !== 'active') continue;
      const domainId = tsById.get(item.primary_task_statement_id)?.domain_id;
      if (domainId) {
        split[domainId] = (split[domainId] ?? 0) + 1;
      }
    }
    mockDomainSplits[mock.form_id] = split;
  }

  const summary: DraftPrQaSummary = {
    syllabusScope: loaded.syllabus.syllabus_scope,
    examDomains: loaded.syllabus.exam_domains.length,
    taskStatements: loaded.syllabus.task_statements.length,
    topics: loaded.syllabus.topics.length,
    lessons: loaded.lessons.length,
    widgetAssets: totalWidgetAssets,
    topicTests: loaded.topicTests.length,
    topicTestItems: topicTestItemsCount,
    mockExams: loaded.mockExams.length,
    scenarios: loaded.mockExams.reduce((sum, m) => sum + (m.scenarios?.length ?? 0), 0),
    mockExamItems: mockExamItemsCount,
    totalItems: topicTestItemsCount + mockExamItemsCount,
    widgetDryRunsExecuted,
    sampleFingerprintsChecked: combinedSampleFingerprintsChecked,
    blockerCount: blockers.length,
    warningCount: warnings.length,
    manifestHash: loaded.manifestHash,
    mockDomainSplits,
  };

  return {
    ok: blockers.length === 0,
    evaluatedAt: new Date().toISOString(),
    publicDir: options?.publicDir ?? '',
    ...(options?.privateDir ? { privateDir: options.privateDir } : {}),
    summary,
    blockers,
    warnings,
    adjudicationFlags: {
      nearDuplicates: dupScan.nearDuplicates,
      section17BoundaryFlags,
    },
    guessingCheck: guessingResult.report,
  };
}

const SIBLING_SAMPLE_FINGERPRINTS_FILE_RE = /^exam-guide-.+-samples\.(?:yaml|yml|json)$/i;

export interface ResolvedSampleFingerprintBundle {
  /** Only this exam's own sample fingerprints (exact-count validation, release binding, Postgres, Gate 0). */
  ownFingerprints: SampleQuestionFingerprint[];
  /** Human-readable guide label for the own-exam sample set. */
  ownGuideLabel: string;
  /** Resolved realpath of the own-exam file if loaded from disk. */
  ownFileRealPath?: string;
  /** Additional cross-guide sets (siblings under `--private-dir/fingerprints/exam-guide-*-samples.*` + injected test sets). */
  siblingSets: SampleFingerprintScanSet[];
}

function defaultGuideLabelForExam(examCode: ExamCode): string {
  return examCode === 'ccar-f'
    ? 'Exam Guide v1.2'
    : inferGuideLabelFromFingerprintPath(`exam-guide-${examCode}-samples.yaml`);
}

/**
 * Resolves BOTH:
 * 1. The current exam's own sample-question fingerprints (priority: `--fingerprints-file` >
 *    injected `sampleFingerprints` > `manifest.fingerprints` > auto-discovered
 *    `getDefaultSampleFingerprintRelPaths(examCode)`), used exclusively for exact-count
 *    validation, immutable release binding digests, Postgres `sample_fingerprints_checked`,
 *    and Gate 0 `sampleFingerprintsChecked`.
 * 2. All sibling `fingerprints/exam-guide-*-samples.{yaml,yml,json}` files strictly inside
 *    `--private-dir` under `assertPathStrictlyContained` (schema-validated without enforcing
 *    the current exam's exact contract count) plus any injected `additionalSampleFingerprintSets`,
 *    used for cross-guide scanning of graded items and Concept Checks.
 */
export async function resolveSampleFingerprintBundle(options: {
  publicDir: string;
  privateDir?: string;
  examCode?: ExamCode;
  fingerprintsFile?: string;
  manifestFingerprints?: string;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
  additionalSampleFingerprintSets?: ReadonlyArray<SampleFingerprintScanSet>;
}): Promise<ResolvedSampleFingerprintBundle> {
  const examCode: ExamCode = options.examCode ?? 'ccar-f';
  const ownFingerprints: SampleQuestionFingerprint[] = [...(options.sampleFingerprints ?? [])];
  let ownGuideLabel = defaultGuideLabelForExam(examCode);
  let ownFileRealPath: string | undefined;
  let ownWasOverridden = false;

  const loadStrictlyContainedFile = async (
    allowedRoots: string[],
    rawTarget: string,
    label: string,
    required: boolean
  ): Promise<boolean> => {
    assertRelativePathHasNoEscape(rawTarget, label);
    const resolvedTarget = path.resolve(rawTarget);
    if (!(await fileExists(resolvedTarget))) {
      if (required) {
        throw new ContentValidationError(`Sample fingerprints file not found: ${resolvedTarget}`);
      }
      return false;
    }

    let lastContainmentError: unknown = null;
    for (const root of allowedRoots) {
      try {
        const realRoot = await fs.realpath(path.resolve(root));
        const realTarget = await fs.realpath(resolvedTarget);
        const rel = path.relative(realRoot, realTarget);
        if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
          const loaded = await loadSampleFingerprintsFileWithMetadata(realTarget);
          ownFingerprints.push(...loaded.fingerprints);
          ownGuideLabel = loaded.guideLabel;
          ownFileRealPath = realTarget;
          return true;
        }
      } catch (err) {
        lastContainmentError = err;
      }
    }

    throw new ContentValidationError(
      `Path containment violation for ${label}: "${rawTarget}" resolves outside allowed content root(s)${
        lastContainmentError instanceof Error ? ` (${lastContainmentError.message})` : ''
      }`
    );
  };

  if (options.fingerprintsFile) {
    ownWasOverridden = true;
    const cliRoots = options.privateDir
      ? [options.privateDir, options.publicDir]
      : [options.publicDir, process.cwd()];
    await loadStrictlyContainedFile(cliRoots, options.fingerprintsFile, '--fingerprints-file', true);
  } else if (options.sampleFingerprints !== undefined) {
    ownWasOverridden = true;
  } else if (options.manifestFingerprints) {
    ownWasOverridden = true;
    const rel = options.manifestFingerprints;
    if (rel.startsWith('private:')) {
      if (!options.privateDir) {
        throw new ContentValidationError(
          `Manifest references private fingerprints "${rel}" but no --private-dir was provided`
        );
      }
      const stripped = rel.slice('private:'.length);
      const contained = await assertPathStrictlyContained(
        options.privateDir,
        stripped,
        'manifest.fingerprints'
      );
      const loaded = await loadSampleFingerprintsFileWithMetadata(contained);
      ownFingerprints.push(...loaded.fingerprints);
      ownGuideLabel = loaded.guideLabel;
      ownFileRealPath = contained;
    } else if (options.privateDir && (await fileExists(path.resolve(options.privateDir, rel)))) {
      const contained = await assertPathStrictlyContained(
        options.privateDir,
        rel,
        'manifest.fingerprints'
      );
      const loaded = await loadSampleFingerprintsFileWithMetadata(contained);
      ownFingerprints.push(...loaded.fingerprints);
      ownGuideLabel = loaded.guideLabel;
      ownFileRealPath = contained;
    } else {
      const contained = await assertPathStrictlyContained(
        options.publicDir,
        rel,
        'manifest.fingerprints'
      );
      const loaded = await loadSampleFingerprintsFileWithMetadata(contained);
      ownFingerprints.push(...loaded.fingerprints);
      ownGuideLabel = loaded.guideLabel;
      ownFileRealPath = contained;
    }
  } else if (options.privateDir) {
    // Auto-discover standard private fingerprints path if present (strictly contained in privateDir)
    for (const relName of getDefaultSampleFingerprintRelPaths(examCode)) {
      const candidate = path.resolve(options.privateDir, relName);
      if (await fileExists(candidate)) {
        const contained = await assertPathStrictlyContained(
          options.privateDir,
          relName,
          relName
        );
        const loaded = await loadSampleFingerprintsFileWithMetadata(contained);
        ownFingerprints.push(...loaded.fingerprints);
        ownGuideLabel = loaded.guideLabel;
        ownFileRealPath = contained;
        break;
      }
    }
  }

  // Discover all sibling `fingerprints/exam-guide-*-samples.{yaml,yml,json}` strictly inside `--private-dir`
  const siblingSets: SampleFingerprintScanSet[] = [];
  if (options.privateDir) {
    const fingerprintsDir = path.resolve(options.privateDir, 'fingerprints');
    let fpDirExists = false;
    try {
      await fs.lstat(fingerprintsDir);
      fpDirExists = true;
    } catch {
      fpDirExists = false;
    }

    if (fpDirExists) {
      const containedFpDir = await assertPathStrictlyContained(
        options.privateDir,
        'fingerprints',
        'fingerprints'
      );
      const fpDirStat = await fs.stat(containedFpDir);
      if (fpDirStat.isDirectory()) {
        const entries = (await fs.readdir(containedFpDir))
          .filter((name) => SIBLING_SAMPLE_FINGERPRINTS_FILE_RE.test(name))
          .sort((a, b) => a.localeCompare(b));

        const ownDefaultStem =
          examCode === 'ccar-f'
            ? 'exam-guide-v1.2-samples'
            : `exam-guide-${examCode}-samples`;

        for (const fileName of entries) {
          const relPath = path.join('fingerprints', fileName);
          // ALWAYS enforce strict containment first so symlink escapes fail closed.
          const realCandidate = await assertPathStrictlyContained(
            options.privateDir,
            relPath,
            relPath
          );
          const candidateStat = await fs.stat(realCandidate);
          if (!candidateStat.isFile()) continue;
          if (ownFileRealPath && realCandidate === ownFileRealPath) continue;
          const candidateStem = fileName.replace(/\.(?:yaml|yml|json)$/i, '');
          if (
            ownWasOverridden &&
            candidateStem.toLowerCase() === ownDefaultStem.toLowerCase()
          ) {
            continue;
          }
          // Schema-validate sibling file WITHOUT checking against the current exam's exact contract count.
          const loadedSibling = await loadSampleFingerprintsFileWithMetadata(realCandidate);
          siblingSets.push({
            guideLabel: loadedSibling.guideLabel,
            fingerprints: loadedSibling.fingerprints,
            filePath: realCandidate,
          });
        }
      }
    }
  }

  if (options.additionalSampleFingerprintSets) {
    siblingSets.push(...options.additionalSampleFingerprintSets);
  }

  return {
    ownFingerprints,
    ownGuideLabel,
    ...(ownFileRealPath ? { ownFileRealPath } : {}),
    siblingSets,
  };
}

/**
 * Resolves the current exam's own Exam Guide sample fingerprints (backwards-compatible wrapper
 * around `resolveSampleFingerprintBundle`).
 */
export async function resolveSampleFingerprints(options: {
  publicDir: string;
  privateDir?: string;
  examCode?: ExamCode;
  fingerprintsFile?: string;
  manifestFingerprints?: string;
  sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
}): Promise<SampleQuestionFingerprint[]> {
  const bundle = await resolveSampleFingerprintBundle(options);
  return bundle.ownFingerprints;
}

/**
 * Full Draft PR deterministic QA entry point (`pnpm content:cli validate`).
 * Runs fast without requiring independent reviewer approvals yet; catches schema/YAML/loader issues
 * cleanly into structured `blockers` so callers receive actionable JSON & Markdown reports.
 */
export async function validateContentRelease(
  options: ValidateContentReleaseOptions
): Promise<DraftPrQaReport> {
  let publicDir = options.publicDir;
  let privateDir = options.privateDir;

  if (options.publicOnly && options.releaseMode) {
    throw new ContentValidationError(
      '--public-only cannot be combined with --release-mode'
    );
  }
  if (options.publicOnly && options.privateDir) {
    throw new ContentValidationError(
      '--public-only cannot be combined with --private-dir'
    );
  }

  const expectedExam: ExamCode | undefined =
    options.exam !== undefined ? normalizeExamCode(options.exam) : undefined;

  let loaded: LoadedContentRelease;
  try {
    assertRelativePathHasNoEscape(options.publicDir, '--public-dir');
    if (options.privateDir) {
      assertRelativePathHasNoEscape(options.privateDir, '--private-dir');
    }
    if (options.homePublicDir) {
      assertRelativePathHasNoEscape(options.homePublicDir, '--home-public-dir');
    }
    if (options.coursesDir) {
      assertRelativePathHasNoEscape(options.coursesDir, '--courses-dir');
    }
    publicDir = path.resolve(options.publicDir);
    privateDir = options.privateDir ? path.resolve(options.privateDir) : undefined;
    loaded = await loadContentRelease({
      dir: publicDir,
      privateDir,
      homePublicDir: options.homePublicDir,
      coursesDir: options.coursesDir,
      requireApprovals: false,
      publicOnly: options.publicOnly,
      examContractOverride: options.examContractOverride,
    });
  } catch (err) {
    const blockers: QaFinding[] = [];
    if (err instanceof ContentValidationError) {
      if (err.issues.length > 0) {
        for (const issue of err.issues) {
          blockers.push(classifyLoaderIssue(issue));
        }
      } else {
        blockers.push(classifyLoaderIssue(err.message));
      }
    } else {
      blockers.push({
        code: 'SCHEMA_VALIDATION_ERROR',
        severity: 'blocker',
        category: 'schema',
        message: err instanceof Error ? err.message : String(err),
      });
    }

    return {
      ok: false,
      evaluatedAt: new Date().toISOString(),
      publicDir,
      ...(privateDir ? { privateDir } : {}),
      summary: {
        syllabusScope: 'unknown',
        examDomains: 0,
        taskStatements: 0,
        topics: 0,
        lessons: 0,
        widgetAssets: 0,
        topicTests: 0,
        topicTestItems: 0,
        mockExams: 0,
        scenarios: 0,
        mockExamItems: 0,
        totalItems: 0,
        widgetDryRunsExecuted: 0,
        sampleFingerprintsChecked: options.sampleFingerprints?.length ?? 0,
        blockerCount: blockers.length,
        warningCount: 0,
      },
      blockers,
      warnings: [],
      adjudicationFlags: {
        nearDuplicates: [],
        section17BoundaryFlags: [],
      },
    };
  }

  let loadedExamCode: ExamCode | null = null;
  try {
    loadedExamCode = normalizeExamCode(loaded.syllabus.exam_code);
  } catch {
    loadedExamCode = null;
  }

  if (expectedExam && loadedExamCode !== expectedExam) {
    const mismatchMsg = loadedExamCode
      ? `Syllabus exam_code "${loaded.syllabus.exam_code}" (normalized "${loadedExamCode}") does not match requested --exam "${expectedExam}"`
      : `Syllabus exam_code "${loaded.syllabus.exam_code}" is not a registered exam matching requested --exam "${expectedExam}"`;
    return {
      ok: false,
      evaluatedAt: new Date().toISOString(),
      publicDir,
      ...(privateDir ? { privateDir } : {}),
      summary: {
        syllabusScope: loaded.syllabus.syllabus_scope,
        examDomains: loaded.syllabus.exam_domains.length,
        taskStatements: loaded.syllabus.task_statements.length,
        topics: loaded.syllabus.topics.length,
        lessons: loaded.lessons.length,
        widgetAssets: loaded.lessons.reduce((sum, l) => sum + l.assets.length, 0),
        topicTests: loaded.topicTests.length,
        topicTestItems: loaded.topicTests.reduce((sum, t) => sum + t.items.length, 0),
        mockExams: loaded.mockExams.length,
        scenarios: loaded.mockExams.reduce((sum, m) => sum + (m.scenarios?.length ?? 0), 0),
        mockExamItems: loaded.mockExams.reduce((sum, m) => sum + getMockExamItems(m).length, 0),
        totalItems: loaded.itemHashes.size,
        widgetDryRunsExecuted: 0,
        sampleFingerprintsChecked: 0,
        blockerCount: 1,
        warningCount: 0,
      },
      blockers: [
        {
          code: 'EXAM_CODE_MISMATCH',
          severity: 'blocker',
          category: 'schema',
          targetType: 'syllabus',
          targetId: loaded.syllabus.course_id,
          message: mismatchMsg,
        },
      ],
      warnings: [],
      adjudicationFlags: {
        nearDuplicates: [],
        section17BoundaryFlags: [],
      },
    };
  }

  let sampleFingerprints: SampleQuestionFingerprint[] = [];
  let ownSampleGuideLabel: string | undefined;
  let additionalSampleFingerprintSets: SampleFingerprintScanSet[] = [];
  if (!options.publicOnly) {
    try {
      const fpBundle = await resolveSampleFingerprintBundle({
        publicDir,
        privateDir,
        examCode: expectedExam ?? loadedExamCode ?? 'ccar-f',
        fingerprintsFile: options.fingerprintsFile,
        manifestFingerprints: loaded.manifest.fingerprints,
        sampleFingerprints: options.sampleFingerprints,
        additionalSampleFingerprintSets: options.additionalSampleFingerprintSets,
      });
      sampleFingerprints = fpBundle.ownFingerprints;
      ownSampleGuideLabel = fpBundle.ownGuideLabel;
      additionalSampleFingerprintSets = fpBundle.siblingSets;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        evaluatedAt: new Date().toISOString(),
        publicDir,
        ...(privateDir ? { privateDir } : {}),
        summary: {
          syllabusScope: loaded.syllabus.syllabus_scope,
          examDomains: loaded.syllabus.exam_domains.length,
          taskStatements: loaded.syllabus.task_statements.length,
          topics: loaded.syllabus.topics.length,
          lessons: loaded.lessons.length,
          widgetAssets: loaded.lessons.reduce((sum, l) => sum + l.assets.length, 0),
          topicTests: loaded.topicTests.length,
          topicTestItems: loaded.topicTests.reduce((sum, t) => sum + t.items.length, 0),
          mockExams: loaded.mockExams.length,
          scenarios: loaded.mockExams.reduce((sum, m) => sum + (m.scenarios?.length ?? 0), 0),
          mockExamItems: loaded.mockExams.reduce(
            (sum, m) => sum + getMockExamItems(m).length,
            0
          ),
          totalItems: loaded.itemHashes.size,
          widgetDryRunsExecuted: 0,
          sampleFingerprintsChecked: 0,
          blockerCount: 1,
          warningCount: 0,
        },
        blockers: [
          {
            code: 'FINGERPRINTS_LOAD_ERROR',
            severity: 'blocker',
            category: 'exam_guide_sample',
            message: msg,
          },
        ],
        warnings: [],
        adjudicationFlags: {
          nearDuplicates: [],
          section17BoundaryFlags: [],
        },
      };
    }
  } else if (options.additionalSampleFingerprintSets) {
    additionalSampleFingerprintSets = [...options.additionalSampleFingerprintSets];
  }

  return runDraftPrQaOnLoadedRelease(loaded, {
    publicDir,
    privateDir,
    sampleFingerprints,
    ownSampleGuideLabel,
    additionalSampleFingerprintSets,
    nearDuplicateThreshold: options.nearDuplicateThreshold,
    releaseMode: options.releaseMode,
    publicOnly: options.publicOnly,
    guessingGateOverrides: options.guessingGateOverrides,
    guessingGateModeMap: options.guessingGateModeMap,
    teachingStepGateOverrides: options.teachingStepGateOverrides,
    teachingStepGateModeMap: options.teachingStepGateModeMap,
    examContractOverride: options.examContractOverride,
  });
}
