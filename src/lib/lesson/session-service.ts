import crypto from 'node:crypto';
import type { AuthenticatedLearner } from '@/lib/auth/session';
import { getActiveFixRoundForLearner } from '@/lib/assessments/fix-rounds';
import { loadSharedLessonIdsForExam } from '@/lib/assessments/grading';
import type { ActiveFixRoundDTO } from '@/lib/assessments/types';
import { redactSecretsDeep } from '@/lib/a2ui/redaction';
import { extractSurfaceState } from '@/lib/a2ui/server-compiler';
import {
  buildAddressExamCitationPolicy,
  filterAllowedCitationsForAddressExam,
  isCitationAllowedForAddressExam,
  projectSurfacesForSharedLesson,
  type AddressExamCitationPolicy,
} from '@/lib/a2ui/shared-lesson-projection';
import {
  ReleaseChangedError,
  backfillSurfaceAuthoredMetadataInTx,
  clearConfigInspectorValidationInTx,
  deleteProductionSurfaceInTx,
  ensureActiveStageTabInTx,
  insertFreshSurfaceInTx,
  listProductionSurfaces,
  listProductionSurfacesInternalInTx,
  refreshAuthoredSurfaceInTx,
  type ProductionSurfaceRowInternal,
} from '@/lib/a2ui/surface-store';
import { listRegisteredExamContracts } from '@/lib/content/exam-contracts';
import {
  examOfId,
  normalizeExamCode,
  type ExamCode,
} from '@/lib/content/exam-registry';
import {
  activeReleaseForExam,
  createExamVisibilityCache,
  type ExamContext,
} from '@/lib/content/exam-visibility';
import {
  getActiveReleasePair,
  getPublicLesson,
  getReleaseOutOfScopeRules,
  getReleasePairMetadata,
  type ActiveReleasePairDTO,
  type DbQueryable,
  type PublicLessonDTO,
} from '@/lib/content/projections';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import {
  CourseFitJsonSchema,
  applySentencesToRuntimeBeats,
} from '@/lib/content/shared-lessons';
import { getStepSources, type StepSource } from '@/lib/content/step-sources';
import type {
  CitationRecord,
  LessonNextStepDTO,
  LessonPhase,
  LessonProgressDTO,
  LessonQuizQuestionMetaDTO,
  LessonViewMode,
  PersistedSurfaceDTO,
  SessionStateResponse,
  StepWidgetLoadErrorDTO,
  StoredMessageStatus,
  TeachingBeatDTO,
  TurnSummaryDTO,
} from '@/lib/contracts';
import {
  courseHomeHref,
  lessonHref,
  shouldShowExamParam,
  topicTestBriefingHref,
} from '@/lib/course/exam-urls';
import { getActiveAssessmentAttempt } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  CURRENT_LESSON_PRELOAD_VERSION,
  applyLessonProgressMutation,
  buildMessageStatusMaps,
  createOrGetPinnedLessonSession,
  findLessonSessionByLearnerAndLesson,
  getLessonProgress,
  getLessonProgressRecord,
  getRunningTurnForSession,
  getSessionUnfinishedTurns,
  getTutorSessionForLearner,
  listTutorSessionCitations,
  listTutorSessionCitationsInTx,
  listTutorSessionMessages,
  markTutorSessionPreloaded,
  migrateUnfinishedLessonSession,
  refreshTutorSessionPreloadCitations,
  refreshTutorSessionPreloadCitationsInTx,
  type LessonProgressAction,
  type StoredMessageRow,
  type TutorSessionRow,
} from '@/lib/db/tutor-sessions';
import { isNeonOutageError } from '@/lib/limits/degradation';
import type { TutorUsage } from '@/lib/limits/tutor-usage';
import {
  DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
  fetchCoreLessonSources,
  type RetrievedChunk,
  type SourceRef,
} from '@/lib/pinecone/client';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import {
  fetchLessonSources,
  getPineconeAdapter,
  getServerClock,
} from '@/lib/testing/adapters';
import { makeSafeExcerpt } from './citations';
import {
  canRetainSharedLessonSurfaceState,
  restoreSharedLessonSurfaceState,
} from './shared-lesson-surface-migration';
import {
  needsLessonOpenWorkStamp,
  stampLessonOpenWorkedForExam,
} from './progress';
import {
  createDbReleaseHasLessonChecker,
  resolveSharedLessonContentRelease,
} from './release-resolution';
import {
  appendStepOpenerMessageInTx,
  ensureInitialStepOpenerMessage,
} from './step-openers';
import {
  buildLessonQuizQuestionsMeta,
  compileQuizSurfacesForRetake,
  ensureQuizSurfacesOpened,
  extractLessonQuizAssetIds,
  replaceQuizSurfacesInTx,
} from './quiz';
import {
  STEP_WIDGET_LOAD_ERROR_MESSAGE,
  canonicalSurfaceIdForAuthoredAsset,
  compileAuthoredWidgetAsset,
  ensureStepWidgetsOpened,
  loadLessonAssetsForRelease,
  resolveAssetCitationIndices,
  resolveTaskStatementDomainLookupForLesson,
  type RawLessonAssetRow,
  type TaskStatementDomainLookup,
} from './step-widgets';

export interface OutOfScopeRuleSummary {
  ruleId: string;
  title: string;
  sectionRef: string;
  description: string;
  redirectConcept: string;
  keywords: string[];
}

export interface SharedLessonProjectionContext {
  addressExamCode: ExamCode;
  homeExamCode: ExamCode;
  policy: AddressExamCitationPolicy;
}

export interface LoadedTutorSessionContext {
  session: TutorSessionRow;
  lesson: PublicLessonDTO;
  beats: TeachingBeatDTO[];
  progress: LessonProgressDTO;
  messages: StoredMessageRow[];
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  /**
   * Decoupled address-exam Step sources (`lesson_step_sources`, with allowed preload fallback),
   * populated ONLY for non-home Shared Lesson copies (`addressExamId !== homeExamId`).
   */
  stepSources?: CitationRecord[];
  /** Present ONLY for non-home Shared Lesson copies so response projection strips Home-only data. */
  sharedLessonProjection?: SharedLessonProjectionContext;
  activeReleasePair: ActiveReleasePairDTO | null;
  outOfScopeRules: OutOfScopeRuleSummary[];
  runningTurn: TurnSummaryDTO | null;
  latestIncompleteTurn: TurnSummaryDTO | null;
  unfinishedTurns: TurnSummaryDTO[];
  widgetErrors: StepWidgetLoadErrorDTO[];
  quizQuestions: LessonQuizQuestionMetaDTO[];
  nextStep: LessonNextStepDTO | null;
  activeFixRound?: ActiveFixRoundDTO | null;
  preloadPineconeMs?: number;
  preloadPending?: boolean;
}

export function parseTeachingBeats(blueprint: Record<string, unknown>): TeachingBeatDTO[] {
  const rawBeats = Array.isArray(blueprint.teaching_beats) ? blueprint.teaching_beats : [];
  if (rawBeats.length === 0) {
    return [
      {
        beatIndex: 0,
        beatId: 'beat_1_core',
        title: 'Core Lesson Concept',
        targetConcept:
          typeof blueprint.learning_goal === 'string'
            ? blueprint.learning_goal
            : 'Master the Lesson objective.',
        examTraps: [],
        checkGoal: 'Demonstrate understanding of the core concept.',
        assetIds: [],
      },
    ];
  }

  return rawBeats.map((raw, idx) => {
    const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const rawLearner =
      obj.learner && typeof obj.learner === 'object' && !Array.isArray(obj.learner)
        ? (obj.learner as Record<string, unknown>)
        : null;
    const learnerTitle = typeof rawLearner?.title === 'string' ? rawLearner.title.trim() : '';
    const learnerExplain = typeof rawLearner?.explain === 'string' ? rawLearner.explain.trim() : '';
    const learnerTryIt =
      typeof rawLearner?.try_it === 'string'
        ? rawLearner.try_it.trim()
        : typeof rawLearner?.tryIt === 'string'
          ? rawLearner.tryIt.trim()
          : '';
    const learnerOpener = typeof rawLearner?.opener === 'string' ? rawLearner.opener.trim() : '';
    const learnerStarters = Array.isArray(rawLearner?.starters)
      ? rawLearner.starters.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const hasLearnerText = Boolean(learnerTitle || learnerExplain || learnerTryIt || learnerOpener);

    return {
      beatIndex: idx,
      beatId: typeof obj.beat_id === 'string' && obj.beat_id ? obj.beat_id : `beat_${idx + 1}`,
      title: typeof obj.title === 'string' && obj.title ? obj.title : `Beat ${idx + 1}`,
      targetConcept: typeof obj.target_concept === 'string' ? obj.target_concept : '',
      examTraps: Array.isArray(obj.exam_traps) ? obj.exam_traps.map(String) : [],
      checkGoal: typeof obj.check_goal === 'string' ? obj.check_goal : '',
      assetIds: Array.isArray(obj.asset_ids) ? obj.asset_ids.map(String) : [],
      ...(hasLearnerText
        ? {
            learner: {
              title: learnerTitle,
              explain: learnerExplain,
              tryIt: learnerTryIt,
              opener: learnerOpener,
              starters: learnerStarters,
            },
          }
        : {}),
    };
  });
}

function mapPublicSourceRefsToPinecone(lesson: PublicLessonDTO): SourceRef[] {
  const refs: SourceRef[] = [];
  const seen = new Set<string>();
  for (const r of lesson.sourceRefs) {
    const key = `${r.refType}:${r.refValue}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (r.refType === 'section_key') {
      refs.push({ type: 'section', sectionKey: r.refValue });
    } else if (r.refType === 'doc_slug') {
      refs.push({ type: 'page', docSlug: r.refValue });
    }
  }
  return refs;
}

function derivePhaseFromProgress(progress: LessonProgressDTO): LessonPhase {
  if (progress.status === 'completed') return 'complete';
  if (progress.currentBeatIndex === 0 && progress.completedBeats.length === 0) return 'intro';
  if (progress.currentBeatIndex >= progress.totalBeats - 1) return 'debrief';
  if (progress.currentBeatIndex >= 2) return 'concept_check';
  return 'simulation';
}

async function loadOutOfScopeRulesForRelease(
  releaseId: string,
  dbOverride?: DbQueryable,
  examCode?: ExamCode
): Promise<OutOfScopeRuleSummary[]> {
  const db = dbOverride ?? (await getDbPool());
  return getReleaseOutOfScopeRules(db, releaseId, examCode);
}

function inferExamCodeForRelease(
  releaseId: string,
  lessonId: string,
  addressExam?: ExamContext,
  openExams?: readonly ExamContext[]
): ExamCode | undefined {
  if (addressExam && addressExam.releaseId === releaseId) {
    return addressExam.examCode;
  }
  const matchedOpen = openExams?.find((exam) => exam.releaseId === releaseId);
  if (matchedOpen) {
    return matchedOpen.examCode;
  }
  const homeExam = examOfId(lessonId);
  if (!addressExam || addressExam.examCode === homeExam) {
    return homeExam;
  }
  return undefined;
}

async function resolvePreloadExamCode(params: {
  pool: DbQueryable;
  releaseId: string;
  lessonId: string;
  addressExam?: ExamContext;
  openExams?: readonly ExamContext[];
}): Promise<ExamCode> {
  const inferred = inferExamCodeForRelease(
    params.releaseId,
    params.lessonId,
    params.addressExam,
    params.openExams
  );
  if (inferred) return inferred;
  return resolveExamCodeForRelease(
    params.pool,
    params.releaseId,
    params.addressExam?.examCode ?? examOfId(params.lessonId)
  );
}

async function fetchPreloadLessonSources(
  refs: SourceRef[],
  options: {
    namespace?: string;
    maxChunks?: number;
    taskStatementIds?: ReadonlyArray<string>;
    examCode?: ExamCode;
  }
): Promise<{
  chunks: RetrievedChunk[];
  pineconeMs: number;
  resolvedNamespace: string;
  ruUnitsConsumed?: number;
}> {
  const adapter = getPineconeAdapter();
  if (adapter) {
    return adapter.fetchCoreLessonSources(
      refs,
      options as Parameters<typeof fetchLessonSources>[1]
    );
  }
  return fetchCoreLessonSources(refs, options);
}

function extractTaskStatementIdsFromBlueprint(
  blueprint: Record<string, unknown>
): string[] {
  return Array.isArray(blueprint.task_statement_ids)
    ? blueprint.task_statement_ids.map(String)
    : [];
}

function buildFallbackReleasePair(
  contentReleaseId: string,
  pineconeNamespace: string
): ActiveReleasePairDTO {
  return {
    contentReleaseId,
    pineconeNamespace,
    corpusVersion: null,
    versionLabel: contentReleaseId,
    manifestHash: '',
    activatedBy: null,
    activatedAt: new Date(0).toISOString(),
  };
}

function mapStepSourceToCitationRecord(
  source: StepSource,
  index: number
): CitationRecord {
  const closestPart =
    source.parts.find((p) => p.chunkId === source.closestChunkId) ?? source.parts[0];
  return {
    index,
    chunkId: source.closestChunkId,
    ...(closestPart?.contentSha256 ? { contentSha256: closestPart.contentSha256 } : {}),
    docSlug: source.docSlug,
    sectionKey: source.sectionKey,
    docTitle: source.docTitle,
    headingPath: source.headingPath,
    citationUrl: source.citationUrl,
    scopeStatus: source.scopeStatus,
    excerpt: closestPart ? makeSafeExcerpt(closestPart.text) : '',
    corpusVersion: source.corpusVersion,
    sourceStage: 'step_source',
  };
}

async function loadAddressExamStepSources(params: {
  pool: DbQueryable;
  addressReleaseId: string;
  addressNamespace: string;
  lessonId: string;
  beatId: string;
  policy: AddressExamCitationPolicy;
  sessionCitations: readonly CitationRecord[];
}): Promise<CitationRecord[]> {
  const stored = await getStepSources(params.pool, {
    contentReleaseId: params.addressReleaseId,
    pineconeNamespace: params.addressNamespace,
    lessonId: params.lessonId,
    beatId: params.beatId,
  });

  if (stored.length > 0) {
    const mapped = stored
      .map((src, idx) => mapStepSourceToCitationRecord(src, idx + 1))
      .filter((rec) => isCitationAllowedForAddressExam(rec, params.policy));
    if (mapped.length > 0) {
      return mapped;
    }
  }

  return filterAllowedCitationsForAddressExam(
    params.sessionCitations.filter((c) => c.sourceStage === 'preload'),
    params.policy
  );
}

async function resolveExamCodeForRelease(
  pool: DbQueryable,
  releaseId: string,
  fallback: ExamCode
): Promise<ExamCode> {
  const res = await pool.query<{ exam_id: string }>(
    `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
    [releaseId]
  );
  const raw = res.rows[0]?.exam_id;
  if (!raw) return fallback;
  try {
    return normalizeExamCode(raw);
  } catch {
    return fallback;
  }
}

interface AppliedSharedLessonOverlay {
  isCopy: boolean;
  lesson: PublicLessonDTO;
  beats: TeachingBeatDTO[];
  nextStep: LessonNextStepDTO | null;
  outOfScopeRules: OutOfScopeRuleSummary[];
  homeExamId: ExamCode;
  addressExamId: ExamCode;
  homeTaskStatementIds: string[];
  homeTaskStatementToDomain: TaskStatementDomainLookup | undefined;
  projection?: SharedLessonProjectionContext;
}

async function rewriteLessonNextStepHref(params: {
  pool: DbQueryable;
  nextStep: LessonNextStepDTO | null;
  topicId: string;
  addressExamId: ExamCode;
  openExams?: readonly ExamContext[];
}): Promise<LessonNextStepDTO | null> {
  const { nextStep } = params;
  if (!nextStep) return null;
  const showExamParam = shouldShowExamParam(params.openExams?.length ?? 0);
  if (nextStep.kind === 'course_home') {
    return {
      ...nextStep,
      href: courseHomeHref({ exam: params.addressExamId, showExamParam }),
    };
  }
  if (nextStep.kind === 'topic_test' && nextStep.formId) {
    return {
      ...nextStep,
      href: topicTestBriefingHref(params.topicId, nextStep.formId),
    };
  }
  if (nextStep.kind === 'next_lesson' && nextStep.lessonId) {
    let isSharedLesson = false;
    if (showExamParam && params.openExams && params.openExams.length >= 2) {
      if (examOfId(nextStep.lessonId) !== params.addressExamId) {
        isSharedLesson = true;
      } else {
        const sharedIds = await loadSharedLessonIdsForExam(
          params.pool,
          params.addressExamId,
          params.openExams
        );
        isSharedLesson = sharedIds.has(nextStep.lessonId);
      }
    }
    return {
      ...nextStep,
      href: lessonHref(nextStep.lessonId, {
        exam: params.addressExamId,
        showExamParam,
        isSharedLesson,
      }),
    };
  }
  return nextStep;
}

async function applySharedLessonAddressOverlay(params: {
  pool: DbQueryable;
  contentLesson: PublicLessonDTO;
  addressExam?: ExamContext;
  activeReleasePair: ActiveReleasePairDTO | null;
  openExams?: readonly ExamContext[];
  contentOutOfScopeRules: OutOfScopeRuleSummary[];
}): Promise<AppliedSharedLessonOverlay> {
  const { contentLesson, addressExam, activeReleasePair, openExams } = params;
  const homeExamId = examOfId(contentLesson.lessonId);
  const homeTaskStatementIds = extractTaskStatementIdsFromBlueprint(contentLesson.blueprint);
  const homeTaskStatementToDomain = await resolveTaskStatementDomainLookupForLesson({
    lessonId: contentLesson.lessonId,
    pinnedContentReleaseId: contentLesson.contentReleaseId,
    pool: params.pool,
    openExams,
  });

  const addressReleaseId =
    addressExam?.releaseId ?? activeReleasePair?.contentReleaseId ?? null;
  const explicitlySameExam = Boolean(addressExam && addressExam.examCode === homeExamId);

  let addressLesson: PublicLessonDTO | null = null;
  if (!explicitlySameExam) {
    if (addressReleaseId && addressReleaseId !== contentLesson.contentReleaseId) {
      addressLesson = await getPublicLesson(
        params.pool,
        contentLesson.lessonId,
        addressReleaseId
      );
    } else if (contentLesson.homeExamId) {
      addressLesson = contentLesson;
    }
  }

  const isCopy = Boolean(
    (addressExam && addressExam.examCode !== homeExamId) || addressLesson?.homeExamId
  );

  if (!isCopy) {
    const resolvedAddressExamId = addressExam?.examCode ?? homeExamId;
    const rewrittenNextStep = await rewriteLessonNextStepHref({
      pool: params.pool,
      nextStep: contentLesson.nextStep ?? null,
      topicId: contentLesson.topicId,
      addressExamId: resolvedAddressExamId,
      openExams,
    });
    return {
      isCopy: false,
      lesson:
        rewrittenNextStep === (contentLesson.nextStep ?? null)
          ? contentLesson
          : { ...contentLesson, nextStep: rewrittenNextStep },
      beats: parseTeachingBeats(contentLesson.blueprint),
      nextStep: rewrittenNextStep,
      outOfScopeRules: params.contentOutOfScopeRules,
      homeExamId,
      addressExamId: resolvedAddressExamId,
      homeTaskStatementIds,
      homeTaskStatementToDomain,
    };
  }

  const effectiveAddressReleaseId =
    addressLesson?.contentReleaseId ?? addressReleaseId ?? contentLesson.contentReleaseId;
  const addressExamId =
    addressExam?.examCode ??
    (await resolveExamCodeForRelease(params.pool, effectiveAddressReleaseId, homeExamId));

  const parsedFit = addressLesson?.courseFitJson
    ? CourseFitJsonSchema.safeParse(addressLesson.courseFitJson)
    : null;
  const courseFit = parsedFit?.success ? parsedFit.data : null;

  const effectiveBlueprint: Record<string, unknown> = {
    ...contentLesson.blueprint,
    ...(courseFit ? { task_statement_ids: [...courseFit.skills] } : {}),
  };
  delete effectiveBlueprint.summary;

  const effectiveLesson: PublicLessonDTO = {
    ...contentLesson,
    ...(addressLesson
      ? {
          topicId: addressLesson.topicId,
          ...(addressLesson.topicTitle ? { topicTitle: addressLesson.topicTitle } : {}),
          ...(addressLesson.taskStatementTitles
            ? { taskStatementTitles: addressLesson.taskStatementTitles }
            : {}),
          ...(addressLesson.lessonPositionInTopic !== undefined
            ? { lessonPositionInTopic: addressLesson.lessonPositionInTopic }
            : {}),
          ...(addressLesson.topicLessonCount !== undefined
            ? { topicLessonCount: addressLesson.topicLessonCount }
            : {}),
          displayOrder: addressLesson.displayOrder,
          nextStep: addressLesson.nextStep ?? null,
          homeExamId: addressLesson.homeExamId ?? homeExamId,
          courseFitJson: addressLesson.courseFitJson,
        }
      : {
          homeExamId,
        }),
    blueprint: effectiveBlueprint,
  };

  const baseBeats = parseTeachingBeats(contentLesson.blueprint);
  const appliedBeats =
    courseFit && courseFit.sentences.length > 0
      ? applySentencesToRuntimeBeats(
          contentLesson.lessonId,
          baseBeats,
          courseFit.sentences,
          {
            onWarning: (message) => {
              console.warn('[lesson/session-service] shared-lesson sentence fallback:', message);
            },
          }
        ).beats
      : baseBeats;

  const effectiveOutOfScopeRules =
    effectiveAddressReleaseId !== contentLesson.contentReleaseId || addressExamId !== homeExamId
      ? await loadOutOfScopeRulesForRelease(
          effectiveAddressReleaseId,
          params.pool,
          addressExamId
        )
      : params.contentOutOfScopeRules;

  const addressContract =
    addressExam?.contract ??
    openExams?.find((e) => e.examCode === addressExamId)?.contract ??
    listRegisteredExamContracts().find((c) => c.examCode === addressExamId);

  const policy = buildAddressExamCitationPolicy({
    addressExamCode: addressExamId,
    homeExamCode: homeExamId,
    addressContract,
    homeContract: openExams?.find((e) => e.examCode === homeExamId)?.contract,
  });

  const rewrittenNextStep = await rewriteLessonNextStepHref({
    pool: params.pool,
    nextStep: effectiveLesson.nextStep ?? null,
    topicId: effectiveLesson.topicId,
    addressExamId,
    openExams,
  });

  return {
    isCopy: true,
    lesson:
      rewrittenNextStep === (effectiveLesson.nextStep ?? null)
        ? effectiveLesson
        : { ...effectiveLesson, nextStep: rewrittenNextStep },
    beats: appliedBeats,
    nextStep: rewrittenNextStep,
    outOfScopeRules: effectiveOutOfScopeRules,
    homeExamId,
    addressExamId,
    homeTaskStatementIds,
    homeTaskStatementToDomain,
    projection: {
      addressExamCode: addressExamId,
      homeExamCode: homeExamId,
      policy,
    },
  };
}

async function resolveMigrationTargetPair(params: {
  pool: DbQueryable;
  session: TutorSessionRow;
  progress: LessonProgressDTO | null;
  runningTurn: TurnSummaryDTO | null;
  activePair: ActiveReleasePairDTO | null;
  addressExam?: ExamContext;
  openExams?: readonly ExamContext[];
}): Promise<ActiveReleasePairDTO | null> {
  const { session, progress, runningTurn, activePair, addressExam, openExams } = params;
  if (session.sessionKind !== 'lesson' || !session.lessonId) return null;
  if (progress?.status === 'completed') return null;
  if (runningTurn) return null;

  if (addressExam) {
    const homeExamId = examOfId(session.lessonId);
    // Non-copy fast path: Home IS addressExam (already verified by requireExam to hold lessonId).
    if (addressExam.examCode === homeExamId) {
      if (
        addressExam.releaseId === session.pinnedContentReleaseId &&
        addressExam.namespace === session.pinnedCorpusNamespace
      ) {
        return null;
      }
      if (
        activePair &&
        activePair.contentReleaseId === addressExam.releaseId &&
        activePair.pineconeNamespace === addressExam.namespace
      ) {
        return activePair;
      }
      return (
        (await getReleasePairMetadata(
          params.pool,
          addressExam.releaseId,
          addressExam.namespace
        )) ?? buildFallbackReleasePair(addressExam.releaseId, addressExam.namespace)
      );
    }

    const openExamsList = openExams ?? [addressExam];
    const knownPresent = new Set<string>([
      `${addressExam.releaseId}\0${session.lessonId}`,
    ]);
    const resolution = await resolveSharedLessonContentRelease({
      lessonId: session.lessonId,
      addressExam,
      openExams: openExamsList,
      existingSession: session,
      progressStatus: progress?.status ?? null,
      releaseHasLesson: createDbReleaseHasLessonChecker(params.pool, knownPresent),
    });
    if (!resolution.shouldMigrate) {
      return null;
    }
    if (
      activePair &&
      activePair.contentReleaseId === resolution.contentReleaseId &&
      activePair.pineconeNamespace === resolution.corpusNamespace
    ) {
      return activePair;
    }
    return (
      (await getReleasePairMetadata(
        params.pool,
        resolution.contentReleaseId,
        resolution.corpusNamespace
      )) ??
      buildFallbackReleasePair(resolution.contentReleaseId, resolution.corpusNamespace)
    );
  }

  return shouldAttemptReleaseMigration(session, activePair, progress, runningTurn)
    ? activePair
    : null;
}

function lessonNeedsPreload(session: TutorSessionRow): boolean {
  return !session.preloadedAt || session.preloadVersion < CURRENT_LESSON_PRELOAD_VERSION;
}

export async function ensureTutorSessionPreloaded(
  session: TutorSessionRow,
  lesson: PublicLessonDTO,
  corpusVersionHint?: string | null,
  options?: { preserveUpdatedAt?: boolean; examCode?: ExamCode }
): Promise<number | undefined> {
  if (!lessonNeedsPreload(session)) return undefined;

  const sourceRefs = mapPublicSourceRefsToPinecone(lesson);
  if (sourceRefs.length === 0) {
    await markTutorSessionPreloaded(session.id, CURRENT_LESSON_PRELOAD_VERSION, options);
    return 0;
  }

  const taskStatementIds = Array.isArray(lesson.blueprint.task_statement_ids)
    ? lesson.blueprint.task_statement_ids.map(String)
    : [];
  const preloadExamCode =
    options?.examCode ?? (lesson.lessonId ? examOfId(lesson.lessonId) : 'ccar-f');

  try {
    const preloadRes = await fetchPreloadLessonSources(sourceRefs, {
      namespace: session.pinnedCorpusNamespace,
      maxChunks: DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
      taskStatementIds,
      examCode: preloadExamCode,
    });
    await refreshTutorSessionPreloadCitations({
      sessionId: session.id,
      chunks: preloadRes.chunks,
      defaultCorpusVersion: corpusVersionHint || session.pinnedCorpusNamespace,
      targetPreloadVersion: CURRENT_LESSON_PRELOAD_VERSION,
      preserveUpdatedAt: options?.preserveUpdatedAt,
    });
    return preloadRes.pineconeMs;
  } catch (err) {
    console.warn(
      '[lesson/session-service] preload fetch failed (degrading honestly):',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return undefined;
  }
}

export type StartOrResumeResult =
  | { ok: true; context: LoadedTutorSessionContext }
  | {
      ok: false;
      code: 'NO_ACTIVE_RELEASE' | 'SESSION_NOT_FOUND' | 'LESSON_NOT_FOUND';
      error: string;
    };

function buildLessonProgress(params: {
  learnerId: string;
  lessonId: string;
  session: TutorSessionRow;
  totalBeats: number;
  existingProgress: LessonProgressDTO | null;
}): LessonProgressDTO {
  return (
    params.existingProgress ?? {
      learnerId: params.learnerId,
      lessonId: params.lessonId,
      status: 'in_progress',
      currentBeatIndex: params.session.currentBeatIndex,
      totalBeats: params.totalBeats,
      completedBeats: [],
      completedAt: null,
      updatedAt: params.session.updatedAt,
    }
  );
}

function shouldAttemptReleaseMigration(
  session: TutorSessionRow,
  activePair: ActiveReleasePairDTO | null,
  progress: LessonProgressDTO | null,
  runningTurn: TurnSummaryDTO | null
): activePair is ActiveReleasePairDTO {
  if (session.sessionKind !== 'lesson' || !session.lessonId) return false;
  if (progress?.status === 'completed') return false;
  if (runningTurn) return false;
  if (!activePair) return false;
  return (
    activePair.contentReleaseId !== session.pinnedContentReleaseId ||
    activePair.pineconeNamespace !== session.pinnedCorpusNamespace
  );
}

/**
 * Remaps `lesson_progress.completed_beats_json` indices by stable `beatId` across
 * release migrations (dropping removed beats, deduplicating, and sorting ascending).
 * Falls back to clamping against `newBeats.length` only when `oldBeats` is unavailable.
 */
export function resolveMigratedCompletedBeats(
  completedBeats: ReadonlyArray<number>,
  oldBeats: ReadonlyArray<TeachingBeatDTO> | null,
  newBeats: ReadonlyArray<TeachingBeatDTO>
): number[] {
  if (newBeats.length === 0) return [];
  if (!oldBeats) {
    return [
      ...new Set(
        completedBeats.filter(
          (idx) => Number.isInteger(idx) && idx >= 0 && idx < newBeats.length
        )
      ),
    ].sort((a, b) => a - b);
  }

  const newIndexByBeatId = new Map<string, number>();
  for (let i = 0; i < newBeats.length; i += 1) {
    if (!newIndexByBeatId.has(newBeats[i].beatId)) {
      newIndexByBeatId.set(newBeats[i].beatId, i);
    }
  }

  const remapped = new Set<number>();
  for (const oldIdx of completedBeats) {
    if (!Number.isInteger(oldIdx) || oldIdx < 0 || oldIdx >= oldBeats.length) {
      continue;
    }
    const oldBeat = oldBeats[oldIdx];
    const mappedIdx = oldBeat ? newIndexByBeatId.get(oldBeat.beatId) : undefined;
    if (mappedIdx !== undefined) {
      remapped.add(mappedIdx);
    }
  }

  return [...remapped].sort((a, b) => a - b);
}

/**
 * Resolves the target 0-based Teaching beat index when migrating an unfinished Lesson
 * from `oldBeats` to `newBeats`:
 * - Matches exact `beatId` if still present in `newBeats` (stays on the same step even
 *   when earlier steps were inserted or removed).
 * - If the step no longer exists (out of range, or explicitly removed while later beats
 *   shifted left), returns the nearest earlier surviving step.
 * - If `beatId` was rewritten in-place at the same index, stays at that index.
 */
export function resolveMigratedBeatIndex(
  currentBeatIndex: number,
  oldBeats: ReadonlyArray<TeachingBeatDTO> | null,
  newBeats: ReadonlyArray<TeachingBeatDTO>
): number {
  if (newBeats.length === 0) return 0;
  const clamped = Math.max(0, Math.min(currentBeatIndex, newBeats.length - 1));
  if (!oldBeats || currentBeatIndex < 0 || currentBeatIndex >= oldBeats.length) {
    return clamped;
  }

  const oldBeat = oldBeats[currentBeatIndex];
  const exactIdx = newBeats.findIndex((b) => b.beatId === oldBeat.beatId);
  if (exactIdx >= 0) {
    return exactIdx;
  }

  if (currentBeatIndex >= newBeats.length) {
    return newBeats.length - 1;
  }

  const occupantOldIdx = oldBeats.findIndex(
    (b) => b.beatId === newBeats[currentBeatIndex].beatId
  );
  if (occupantOldIdx > currentBeatIndex) {
    for (let i = currentBeatIndex - 1; i >= 0; i--) {
      const earlierIdx = newBeats.findIndex((b) => b.beatId === oldBeats[i].beatId);
      if (earlierIdx >= 0) return earlierIdx;
    }
    return Math.max(0, currentBeatIndex - 1);
  }

  return currentBeatIndex;
}

function collectLessonReferencedAssetIds(
  blueprint: Record<string, unknown>,
  beats: ReadonlyArray<TeachingBeatDTO>
): Set<string> {
  const ids = new Set<string>();
  for (const beat of beats) {
    for (const rawId of beat.assetIds) {
      const id = rawId.trim();
      if (id) ids.add(id);
    }
  }
  if (Array.isArray(blueprint.quiz_asset_ids)) {
    for (const rawId of blueprint.quiz_asset_ids) {
      const id = String(rawId).trim();
      if (id) ids.add(id);
    }
  }
  return ids;
}

function resolveAuthoredAssetIdForSurface(
  surface: ProductionSurfaceRowInternal,
  oldAssetsById: ReadonlyMap<string, RawLessonAssetRow>,
  newAssetsById: ReadonlyMap<string, RawLessonAssetRow>
): string | null {
  if (surface.assetId && surface.assetId.trim().length > 0) {
    return surface.assetId.trim();
  }
  for (const asset of oldAssetsById.values()) {
    if (
      canonicalSurfaceIdForAuthoredAsset(asset.asset_id, asset.widget_kind) ===
      surface.surfaceId
    ) {
      return asset.asset_id;
    }
  }
  for (const asset of newAssetsById.values()) {
    if (
      canonicalSurfaceIdForAuthoredAsset(asset.asset_id, asset.widget_kind) ===
      surface.surfaceId
    ) {
      return asset.asset_id;
    }
  }
  return null;
}

async function migrateAndLoadUnfinishedLessonContext(params: {
  session: TutorSessionRow;
  oldLesson: PublicLessonDTO | null;
  targetContentPair: ActiveReleasePairDTO;
  addressReleasePair: ActiveReleasePairDTO | null;
  addressExam?: ExamContext;
  openExams?: readonly ExamContext[];
  learnerId: string;
  pool: Awaited<ReturnType<typeof getDbPool>>;
  ensureBeatId?: string | null;
  ensureBeatIndex?: number | null;
  fromQuestions?: boolean;
  fromLookup?: boolean;
}): Promise<LoadedTutorSessionContext | null> {
  const { session, targetContentPair: activePair, learnerId, pool } = params;
  const lessonId = session.lessonId;
  if (!lessonId) return null;

  const newLesson = await getPublicLesson(pool, lessonId, activePair.contentReleaseId);
  if (!newLesson) {
    return null;
  }

  const oldBeats = params.oldLesson ? parseTeachingBeats(params.oldLesson.blueprint) : null;
  const newBeats = parseTeachingBeats(newLesson.blueprint);
  const newQuizAssetIdSet = new Set(extractLessonQuizAssetIds(newLesson.blueprint));
  const newReferencedAssetIds = collectLessonReferencedAssetIds(newLesson.blueprint, newBeats);
  const newTaskStatementIds = extractTaskStatementIdsFromBlueprint(newLesson.blueprint);
  const homeTaskStatementToDomain = await resolveTaskStatementDomainLookupForLesson({
    lessonId,
    pinnedContentReleaseId: activePair.contentReleaseId,
    pool,
    openExams: params.openExams,
  });

  // Load authored asset rows and fetch new-release Pinecone preload chunks OUTSIDE the DB lock
  // (ADR-0005: never hold Postgres locks across network/Pinecone calls).
  const newSourceRefs = mapPublicSourceRefsToPinecone(newLesson);
  const migrationPreloadExamCode = await resolvePreloadExamCode({
    pool,
    releaseId: activePair.contentReleaseId,
    lessonId,
    addressExam: params.addressExam,
    openExams: params.openExams,
  });
  const preloadPromise: Promise<{ chunks: RetrievedChunk[]; pineconeMs: number } | null> =
    newSourceRefs.length === 0
      ? Promise.resolve({ chunks: [], pineconeMs: 0 })
      : fetchPreloadLessonSources(newSourceRefs, {
          namespace: activePair.pineconeNamespace,
          maxChunks: DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
          taskStatementIds: newTaskStatementIds,
          examCode: migrationPreloadExamCode,
        })
          .then((res) => ({ chunks: res.chunks, pineconeMs: res.pineconeMs }))
          .catch((err) => {
            console.warn(
              '[lesson/session-service] migration preload fetch failed (degrading honestly):',
              normalizeRedactedErrorClass(err) ?? 'unknown_error'
            );
            return null;
          });

  const sameRelease = session.pinnedContentReleaseId === activePair.contentReleaseId;
  const [newAssetsById, fetchedOldAssetsById, fetchedPreload] = await Promise.all([
    loadLessonAssetsForRelease(pool, activePair.contentReleaseId, lessonId),
    sameRelease
      ? Promise.resolve(null)
      : loadLessonAssetsForRelease(pool, session.pinnedContentReleaseId, lessonId),
    preloadPromise,
  ]);
  const oldAssetsById = fetchedOldAssetsById ?? newAssetsById;

  const migrationWidgetErrors: StepWidgetLoadErrorDTO[] = [];
  const deferredTelemetryErrors: Array<{
    assetId: string;
    beatIndex: number;
    errorClass: string;
    latencyMs: number;
  }> = [];

  const migrated = await migrateUnfinishedLessonSession({
    sessionId: session.id,
    learnerId,
    targetContentReleaseId: activePair.contentReleaseId,
    targetCorpusNamespace: activePair.pineconeNamespace,
    newTotalBeats: newBeats.length,
    examCode: params.addressExam?.examCode ?? examOfId(lessonId),
    skipWorkBump: Boolean(params.fromQuestions || params.fromLookup),
    resolveBeatIndex: (currentIdx) => resolveMigratedBeatIndex(currentIdx, oldBeats, newBeats),
    resolveCompletedBeats: (completed) =>
      resolveMigratedCompletedBeats(completed, oldBeats, newBeats),
    markPreloadPending: fetchedPreload === null,
    onMigratedInTx: async (client, txState) => {
      const existingSurfaces = await listProductionSurfacesInternalInTx(
        client,
        txState.session.id
      );

      const changedToReopen: Array<{
        assetRow: RawLessonAssetRow;
        displayOrder: number;
        wasActiveStageTab: boolean;
        previousRevision: number;
        retainedSurface?: ProductionSurfaceRowInternal;
      }> = [];

      for (const surface of existingSurfaces) {
        const authoredAssetId = resolveAuthoredAssetIdForSurface(
          surface,
          oldAssetsById,
          newAssetsById
        );
        if (!authoredAssetId) {
          // Dynamic / Tutor-created widget: preserve untouched across release migration
          continue;
        }

        const newAssetRow = newAssetsById.get(authoredAssetId);
        if (!newAssetRow || !newReferencedAssetIds.has(authoredAssetId)) {
          // Widget removed from the new Lesson: clean up surface (and stale submissions)
          await deleteProductionSurfaceInTx(client, txState.session.id, surface.surfaceId);
          continue;
        }

        const priorSha =
          surface.authoredContentSha256 ??
          oldAssetsById.get(authoredAssetId)?.content_sha256 ??
          null;

        if (priorSha !== null && priorSha === newAssetRow.content_sha256) {
          // Unchanged authored widget: keep ALL learner edits/files/notes/selections/results!
          if (
            surface.assetId !== authoredAssetId ||
            surface.authoredContentSha256 !== newAssetRow.content_sha256
          ) {
            await backfillSurfaceAuthoredMetadataInTx(client, {
              sessionId: txState.session.id,
              surfaceId: surface.surfaceId,
              assetId: authoredAssetId,
              authoredContentSha256: newAssetRow.content_sha256,
            });
          }
          continue;
        }

        const retainState = canRetainSharedLessonSurfaceState(
          surface,
          oldAssetsById.get(authoredAssetId),
          newAssetRow
        );
        // Unreviewed authored changes continue to reset the surface and its stale receipts.
        if (!retainState) {
          await deleteProductionSurfaceInTx(client, txState.session.id, surface.surfaceId);
        }
        changedToReopen.push({
          assetRow: newAssetRow,
          displayOrder: surface.displayOrder,
          wasActiveStageTab: surface.isActiveStageTab,
          previousRevision: surface.revision,
          ...(retainState ? { retainedSurface: surface } : {}),
        });
      }

      // Refresh preload citations for the new release while strictly preserving ALL citations
      // referenced by historical chat messages, search_docs, and kept surfaces (#59, #62).
      const txCitations =
        fetchedPreload !== null
          ? (
              await refreshTutorSessionPreloadCitationsInTx(client, {
                sessionId: txState.session.id,
                chunks: fetchedPreload.chunks,
                defaultCorpusVersion: activePair.corpusVersion || activePair.pineconeNamespace,
                targetPreloadVersion: CURRENT_LESSON_PRELOAD_VERSION,
                forceRefresh: true,
                skipLock: true,
              })
            ).allCitations
          : await listTutorSessionCitationsInTx(client, txState.session.id);

      const insertedSurfaceIds = new Set<string>();
      for (const item of changedToReopen) {
        const buildStartMs = performance.now();
        try {
          const parsed = WidgetAssetSchema.safeParse(item.assetRow.asset_json);
          if (!parsed.success) {
            const invalidErr = new Error(
              `Lesson widget asset "${item.assetRow.asset_id}" failed schema validation`
            ) as Error & { errorClass?: string };
            invalidErr.errorClass = 'widget_schema_invalid';
            throw invalidErr;
          }

          const asset = parsed.data;
          const citationIndices = resolveAssetCitationIndices(asset, txCitations);
          const compiled = compileAuthoredWidgetAsset({
            asset,
            sessionId: txState.session.id,
            citationIndices,
            fallbackTaskStatement: newTaskStatementIds[0],
            taskStatementToDomain: homeTaskStatementToDomain,
            maxAttempts: newQuizAssetIdSet.has(asset.asset_id) ? 1 : 2,
            openingBeatId: newBeats[txState.migratedBeatIndex]?.beatId,
          });

          if (insertedSurfaceIds.has(compiled.surfaceId)) continue;
          insertedSurfaceIds.add(compiled.surfaceId);

          if (item.retainedSurface) {
            if (item.retainedSurface.surfaceId !== compiled.surfaceId) {
              throw new Error('Compatible authored migration changed the surface identity');
            }
            const snapshot = restoreSharedLessonSurfaceState(
              item.retainedSurface,
              {
                ...item.retainedSurface,
                publicSnapshot: compiled.createSurfaceMessage,
                state: compiled.state,
                serverSecrets: compiled.serverSecrets,
              },
              asset,
              txState.now
            );
            await refreshAuthoredSurfaceInTx(client, item.retainedSurface, {
              createSurfaceMessage: snapshot,
              state: extractSurfaceState(snapshot),
              serverSecrets: compiled.serverSecrets,
              assetId: asset.asset_id,
              authoredContentSha256: item.assetRow.content_sha256,
              now: txState.now,
            });
            continue;
          }

          await insertFreshSurfaceInTx(client, {
            sessionId: txState.session.id,
            surfaceId: compiled.surfaceId,
            placement: compiled.placement,
            widgetKind: compiled.widgetKind,
            title: compiled.title,
            createSurfaceMessage: compiled.createSurfaceMessage,
            state: compiled.state,
            serverSecrets: compiled.serverSecrets,
            displayOrder: item.displayOrder,
            isActiveStageTab: compiled.placement === 'stage' && item.wasActiveStageTab,
            assetId: asset.asset_id,
            authoredContentSha256: item.assetRow.content_sha256,
            initialRevision: item.previousRevision + 1,
            now: txState.now,
          });
        } catch (err) {
          if (item.retainedSurface || isNeonOutageError(err)) {
            throw err;
          }
          const errorClass = normalizeRedactedErrorClass(err) ?? 'widget_build_error';
          console.error('[lesson/session-service] failed to rebuild migrated widget:', {
            sessionId: txState.session.id,
            lessonId,
            releaseId: activePair.contentReleaseId,
            beatIndex: txState.migratedBeatIndex,
            assetId: item.assetRow.asset_id,
            errorClass,
          });
          deferredTelemetryErrors.push({
            assetId: item.assetRow.asset_id,
            beatIndex: txState.migratedBeatIndex,
            errorClass,
            latencyMs: Math.round(performance.now() - buildStartMs),
          });
          migrationWidgetErrors.push({
            assetId: item.assetRow.asset_id,
            beatIndex: txState.migratedBeatIndex,
            message: STEP_WIDGET_LOAD_ERROR_MESSAGE,
          });
        }
      }

      const targetBeat = newBeats[txState.migratedBeatIndex] ?? newBeats[0];
      await ensureActiveStageTabInTx(client, {
        sessionId: txState.session.id,
        preferredAssetIds: targetBeat?.assetIds ?? [],
        preferCurrentBeat: txState.migratedBeatIndex !== txState.previousBeatIndex,
      });
    },
  });

  if (deferredTelemetryErrors.length > 0) {
    await Promise.all(
      deferredTelemetryErrors.map((entry) =>
        recordOperationalTelemetry({
          requestId: `mig_widget_${session.id}_${crypto.randomUUID().slice(0, 8)}`,
          traceId: session.id,
          learnerId,
          mode: 'lesson',
          provider: 'widget_compiler',
          providerStatus: 'build_failed',
          latencyMs: entry.latencyMs,
          redactedErrorClass: entry.errorClass,
        }).catch(() => {})
      )
    );
  }

  if (migrated.outcome === 'not_found' || !migrated.session) {
    return null;
  }

  const finalSession = migrated.session;
  const contentLesson =
    finalSession.pinnedContentReleaseId === activePair.contentReleaseId
      ? newLesson
      : finalSession.pinnedContentReleaseId === params.oldLesson?.contentReleaseId
        ? params.oldLesson
        : ((await getPublicLesson(pool, lessonId, finalSession.pinnedContentReleaseId)) ??
          newLesson);

  const [
    messages,
    surfaces,
    citations,
    existingProgress,
    runningTurn,
    unfinishedState,
    contentOutOfScopeRules,
    activeFixRound,
  ] = await Promise.all([
    listTutorSessionMessages(finalSession.id),
    listProductionSurfaces(finalSession.id),
    listTutorSessionCitations(finalSession.id),
    migrated.progress
      ? Promise.resolve(migrated.progress)
      : getLessonProgress(learnerId, contentLesson.lessonId),
    getRunningTurnForSession(finalSession.id),
    getSessionUnfinishedTurns(finalSession.id),
    loadOutOfScopeRulesForRelease(
      finalSession.pinnedContentReleaseId,
      pool,
      inferExamCodeForRelease(
        finalSession.pinnedContentReleaseId,
        lessonId,
        params.addressExam,
        params.openExams
      )
    ),
    getActiveFixRoundForLearner(
      pool,
      learnerId,
      params.addressExam?.examCode ?? examOfId(lessonId),
      { includeExamParam: shouldShowExamParam(params.openExams?.length ?? 0) }
    ),
  ]);
  const { latestIncompleteTurn, unfinishedTurns } = unfinishedState;

  const effectiveActivePair = params.addressReleasePair ?? activePair;
  const overlay = await applySharedLessonAddressOverlay({
    pool,
    contentLesson,
    addressExam: params.addressExam,
    activeReleasePair: effectiveActivePair,
    openExams: params.openExams,
    contentOutOfScopeRules,
  });

  const progress = buildLessonProgress({
    learnerId,
    lessonId: overlay.lesson.lessonId,
    session: finalSession,
    totalBeats: overlay.beats.length,
    existingProgress,
  });

  const currentBeat = overlay.beats[progress.currentBeatIndex] ?? overlay.beats[0];
  const quizQuestions = buildLessonQuizQuestionsMeta(overlay.lesson, overlay.beats);
  const quizAssetIds = quizQuestions.map((q) => q.assetId);

  const [opened, seededMessages] = await Promise.all([
    ensureStepWidgetsOpened({
      sessionId: finalSession.id,
      learnerId,
      lessonId: overlay.lesson.lessonId,
      pinnedContentReleaseId: finalSession.pinnedContentReleaseId,
      beat: currentBeat,
      existingSurfaces: surfaces,
      citations,
      lessonTaskStatementIds: overlay.homeTaskStatementIds,
      taskStatementToDomain: overlay.homeTaskStatementToDomain,
      pool,
    }),
    ensureInitialStepOpenerMessage({
      sessionId: finalSession.id,
      beat: currentBeat,
      existingMessages: messages,
    }),
  ]);
  const nextStep = overlay.nextStep;

  let finalSurfaces = opened.surfaces;
  const widgetErrors = [...migrationWidgetErrors];
  for (const err of opened.widgetErrors) {
    if (!widgetErrors.some((w) => w.assetId === err.assetId)) {
      widgetErrors.push(err);
    }
  }

  const ensuredRequested = await maybeEnsureRequestedBeatWidgets({
    ensureBeatId: params.ensureBeatId,
    ensureBeatIndex: params.ensureBeatIndex,
    currentBeat,
    beats: overlay.beats,
    session: finalSession,
    learnerId,
    lessonId: overlay.lesson.lessonId,
    existingSurfaces: finalSurfaces,
    citations,
    lessonTaskStatementIds: overlay.homeTaskStatementIds,
    taskStatementToDomain: overlay.homeTaskStatementToDomain,
    pool,
  });
  finalSurfaces = ensuredRequested.surfaces;
  for (const err of ensuredRequested.widgetErrors) {
    if (!widgetErrors.some((w) => w.assetId === err.assetId)) {
      widgetErrors.push(err);
    }
  }

  if (finalSession.lessonView === 'quiz' && quizAssetIds.length > 0) {
    const openedQuiz = await ensureQuizSurfacesOpened({
      sessionId: finalSession.id,
      learnerId,
      lessonId: overlay.lesson.lessonId,
      pinnedContentReleaseId: finalSession.pinnedContentReleaseId,
      quizAssetIds,
      existingSurfaces: finalSurfaces,
      citations,
      lessonTaskStatementIds: overlay.homeTaskStatementIds,
      taskStatementToDomain: overlay.homeTaskStatementToDomain,
      pool,
    });
    finalSurfaces = openedQuiz.surfaces;
    for (const err of openedQuiz.widgetErrors) {
      if (!widgetErrors.some((w) => w.assetId === err.assetId)) {
        widgetErrors.push(err);
      }
    }
  }

  const stepSources =
    overlay.isCopy && overlay.projection && currentBeat
      ? await loadAddressExamStepSources({
          pool,
          addressReleaseId:
            params.addressExam?.releaseId ?? effectiveActivePair.contentReleaseId,
          addressNamespace:
            params.addressExam?.namespace ?? effectiveActivePair.pineconeNamespace,
          lessonId: overlay.lesson.lessonId,
          beatId: currentBeat.beatId,
          policy: overlay.projection.policy,
          sessionCitations: citations,
        })
      : undefined;

  return {
    session: finalSession,
    lesson: overlay.lesson,
    beats: overlay.beats,
    progress,
    messages: seededMessages,
    surfaces: finalSurfaces,
    citations,
    ...(stepSources !== undefined ? { stepSources } : {}),
    ...(overlay.projection ? { sharedLessonProjection: overlay.projection } : {}),
    activeReleasePair: effectiveActivePair,
    outOfScopeRules: overlay.outOfScopeRules,
    runningTurn,
    latestIncompleteTurn,
    unfinishedTurns,
    widgetErrors,
    quizQuestions,
    nextStep,
    activeFixRound,
    preloadPineconeMs:
      migrated.outcome === 'migrated' ? fetchedPreload?.pineconeMs : undefined,
  };
}

interface StartOrResumeLessonSessionParams {
  learnerId: string;
  lessonId?: string;
  sessionId?: string;
  existingSession?: TutorSessionRow;
  activeReleasePair?: ActiveReleasePairDTO | null;
  /** Verified address exam resolved by `requireExam(viewer, { lessonId, exam })` (#207). */
  addressExam?: ExamContext;
  /** Open exams for `viewer` from `openExams(viewer)` (#207). */
  openExams?: readonly ExamContext[];
  forTutorTurn?: boolean;
  deferPreload?: boolean;
  /** Optional on-screen beat to ensure authored widgets are opened for (e.g. post-test tab focus). */
  ensureBeatId?: string | null;
  ensureBeatIndex?: number | null;
  /** When true (opened from `/questions` refresher link), do not mark Lesson worked on today. */
  fromQuestions?: boolean;
  /** When true (opened from About the exam lookup link), do not alter Lesson status, beat, or last_worked_at. */
  fromLookup?: boolean;
}

async function maybeEnsureRequestedBeatWidgets(params: {
  ensureBeatId?: string | null;
  ensureBeatIndex?: number | null;
  currentBeat: TeachingBeatDTO | undefined;
  beats: TeachingBeatDTO[];
  session: TutorSessionRow;
  learnerId: string;
  lessonId: string;
  existingSurfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  lessonTaskStatementIds: string[];
  taskStatementToDomain?: TaskStatementDomainLookup;
  pool: Awaited<ReturnType<typeof getDbPool>>;
}): Promise<{
  surfaces: PersistedSurfaceDTO[];
  widgetErrors: StepWidgetLoadErrorDTO[];
  requestedBeat?: TeachingBeatDTO;
}> {
  const hasExplicitBeat =
    (typeof params.ensureBeatId === 'string' && params.ensureBeatId.trim().length > 0) ||
    (typeof params.ensureBeatIndex === 'number' && Number.isInteger(params.ensureBeatIndex));
  if (!hasExplicitBeat || params.beats.length === 0) {
    return { surfaces: params.existingSurfaces, widgetErrors: [] };
  }

  let requestedBeat: TeachingBeatDTO | undefined;
  if (params.ensureBeatId) {
    requestedBeat = params.beats.find((b) => b.beatId === params.ensureBeatId);
  }
  if (
    !requestedBeat &&
    typeof params.ensureBeatIndex === 'number' &&
    params.ensureBeatIndex >= 0 &&
    params.ensureBeatIndex < params.beats.length
  ) {
    requestedBeat = params.beats[params.ensureBeatIndex];
  }
  if (!requestedBeat || requestedBeat.beatId === params.currentBeat?.beatId) {
    return { surfaces: params.existingSurfaces, widgetErrors: [], requestedBeat };
  }

  // Only open authored widgets for an explicit non-current on-screen Step when no assessment is open.
  const activeLock = await getActiveAssessmentAttempt(params.learnerId);
  if (activeLock) {
    return { surfaces: params.existingSurfaces, widgetErrors: [], requestedBeat };
  }

  const opened = await ensureStepWidgetsOpened({
    sessionId: params.session.id,
    learnerId: params.learnerId,
    lessonId: params.lessonId,
    pinnedContentReleaseId: params.session.pinnedContentReleaseId,
    beat: requestedBeat,
    existingSurfaces: params.existingSurfaces,
    citations: params.citations,
    lessonTaskStatementIds: params.lessonTaskStatementIds,
    taskStatementToDomain: params.taskStatementToDomain,
    pool: params.pool,
  });
  return { surfaces: opened.surfaces, widgetErrors: opened.widgetErrors, requestedBeat };
}

/**
 * Refreshes caller-supplied `addressExam` and `openExams` release snapshots via
 * `exam-visibility.ts` after a concurrent `ReleaseChangedError`, preventing retry loads from
 * comparing fresh V2 sessions against stale pre-race V1 `ExamContext` snapshots and migrating
 * backwards.
 */
async function refreshExamContextsAfterReleaseChange(
  pool: DbQueryable,
  addressExam: ExamContext | undefined,
  openExamsList: readonly ExamContext[] | undefined
): Promise<{
  addressExam: ExamContext | undefined;
  openExams: readonly ExamContext[] | undefined;
}> {
  if (!addressExam && (!openExamsList || openExamsList.length === 0)) {
    return { addressExam, openExams: openExamsList };
  }
  const examCodes = new Set<ExamCode>();
  if (addressExam) examCodes.add(addressExam.examCode);
  for (const ctx of openExamsList ?? []) {
    examCodes.add(ctx.examCode);
  }
  const freshCache = createExamVisibilityCache();
  const byExamId = new Map<ExamCode, { releaseId: string; namespace: string }>();
  for (const examCode of examCodes) {
    const active = await activeReleaseForExam(examCode, pool, { cache: freshCache });
    if (active) {
      byExamId.set(examCode, { releaseId: active.releaseId, namespace: active.namespace });
    }
  }
  const refreshCtx = (ctx: ExamContext): ExamContext => {
    const fresh = byExamId.get(ctx.examCode);
    if (!fresh) return ctx;
    return {
      ...ctx,
      releaseId: fresh.releaseId,
      namespace: fresh.namespace,
    };
  };
  return {
    addressExam: addressExam ? refreshCtx(addressExam) : undefined,
    openExams: openExamsList ? openExamsList.map(refreshCtx) : undefined,
  };
}

/**
 * Starts or resumes the learner's single current Lesson session.
 * Unfinished Lessons move to the active (content_release_id, pinecone_namespace) on reopen
 * (ADR-0005 v2, #62); completed Lessons stay pinned to their original release.
 *
 * Retries once when another request moves the session to a new release while this one is
 * opening quiz surfaces. The retry drops the caller's `existingSession` and `activeReleasePair`
 * snapshots and refreshes `addressExam` / `openExams` from `active_release`: all predate the
 * move, so reusing them would load (or migrate back to) the old release.
 */
export async function startOrResumeLessonSession(
  params: StartOrResumeLessonSessionParams
): Promise<StartOrResumeResult> {
  try {
    return await loadLessonSession(params);
  } catch (err) {
    if (!(err instanceof ReleaseChangedError)) throw err;
    const pool = await getDbPool();
    const refreshed = await refreshExamContextsAfterReleaseChange(
      pool,
      params.addressExam,
      params.openExams
    );
    return loadLessonSession({
      ...params,
      existingSession: undefined,
      activeReleasePair: undefined,
      addressExam: refreshed.addressExam,
      openExams: refreshed.openExams,
    });
  }
}

async function loadLessonSession(
  params: StartOrResumeLessonSessionParams
): Promise<StartOrResumeResult> {
  const pool = await getDbPool();
  const forTutorTurn = Boolean(params.forTutorTurn);
  const deferPreload = Boolean(params.deferPreload) && !forTutorTurn;
  let activePair: ActiveReleasePairDTO | null = params.activeReleasePair ?? null;

  let session: TutorSessionRow | null = null;
  let lesson: PublicLessonDTO | null = null;
  let preloadPineconeMs: number | undefined;
  let preloadPending = false;

  if (params.sessionId) {
    session =
      params.existingSession &&
      params.existingSession.id === params.sessionId &&
      params.existingSession.learnerId === params.learnerId
        ? params.existingSession
        : await getTutorSessionForLearner(params.sessionId, params.learnerId);
    if (!session || session.sessionKind !== 'lesson' || !session.lessonId) {
      return { ok: false, code: 'SESSION_NOT_FOUND', error: 'Session not found' };
    }

    // Warm path: session is already preloaded at the current preload version, so fetch lesson +
    // all session reads in ONE Promise.all without calling ensureTutorSessionPreloaded.
    if (!lessonNeedsPreload(session)) {
      const [
        fetchedLesson,
        messages,
        surfaces,
        citations,
        existingProgressRecord,
        runningTurn,
        unfinishedState,
        outOfScopeRules,
        resolvedActivePair,
        activeFixRound,
      ] = await Promise.all([
        getPublicLesson(pool, session.lessonId, session.pinnedContentReleaseId),
        listTutorSessionMessages(session.id),
        listProductionSurfaces(session.id),
        listTutorSessionCitations(session.id),
        getLessonProgressRecord(params.learnerId, session.lessonId),
        forTutorTurn ? Promise.resolve(null) : getRunningTurnForSession(session.id),
        forTutorTurn
          ? Promise.resolve({ latestIncompleteTurn: null, unfinishedTurns: [] as TurnSummaryDTO[] })
          : getSessionUnfinishedTurns(session.id),
        loadOutOfScopeRulesForRelease(
          session.pinnedContentReleaseId,
          pool,
          inferExamCodeForRelease(
            session.pinnedContentReleaseId,
            session.lessonId,
            params.addressExam,
            params.openExams
          )
        ),
        params.activeReleasePair !== undefined
          ? Promise.resolve(params.activeReleasePair)
          : getActiveReleasePair(pool),
        forTutorTurn
          ? Promise.resolve(null)
          : getActiveFixRoundForLearner(
              pool,
              params.learnerId,
              params.addressExam?.examCode ?? examOfId(session.lessonId),
              { includeExamParam: (params.openExams?.length ?? 0) > 1 }
            ),
      ]);
      const existingProgress = existingProgressRecord?.progress ?? null;
      const { latestIncompleteTurn, unfinishedTurns } = unfinishedState;

      const migrationTarget = forTutorTurn
        ? null
        : await resolveMigrationTargetPair({
            pool,
            session,
            progress: existingProgress,
            runningTurn,
            activePair: resolvedActivePair,
            addressExam: params.addressExam,
            openExams: params.openExams,
          });
      if (migrationTarget) {
        const migratedContext = await migrateAndLoadUnfinishedLessonContext({
          session,
          oldLesson: fetchedLesson,
          targetContentPair: migrationTarget,
          addressReleasePair: resolvedActivePair,
          addressExam: params.addressExam,
          openExams: params.openExams,
          learnerId: params.learnerId,
          pool,
          ensureBeatId: params.ensureBeatId,
          ensureBeatIndex: params.ensureBeatIndex,
          fromQuestions: params.fromQuestions,
          fromLookup: params.fromLookup,
        });
        if (migratedContext) {
          return { ok: true, context: migratedContext };
        }
      }

      if (!fetchedLesson) {
        return {
          ok: false,
          code: 'LESSON_NOT_FOUND',
          error: 'Pinned lesson blueprint not found',
        };
      }

      const overlay = await applySharedLessonAddressOverlay({
        pool,
        contentLesson: fetchedLesson,
        addressExam: params.addressExam,
        activeReleasePair: resolvedActivePair,
        openExams: params.openExams,
        contentOutOfScopeRules: outOfScopeRules,
      });

      const progress = buildLessonProgress({
        learnerId: params.learnerId,
        lessonId: overlay.lesson.lessonId,
        session,
        totalBeats: overlay.beats.length,
        existingProgress,
      });
      const openExamCode = params.addressExam?.examCode ?? examOfId(overlay.lesson.lessonId);
      if (
        !forTutorTurn &&
        !params.fromQuestions &&
        !params.fromLookup &&
        (!existingProgressRecord ||
          needsLessonOpenWorkStamp({
            status: progress.status,
            lastWorkedAt: existingProgressRecord.lastWorkedAt,
            workedByExam: existingProgressRecord.workedByExam,
            examCode: openExamCode,
          }))
      ) {
        await stampLessonOpenWorkedForExam(pool, {
          learnerId: params.learnerId,
          lessonId: overlay.lesson.lessonId,
          examCode: openExamCode,
          now: getServerClock().now(),
          totalBeats: overlay.beats.length,
          currentBeatIndex: progress.currentBeatIndex,
          rowExists: Boolean(existingProgressRecord),
        });
        if (progress.status === 'not_started') {
          progress.status = 'in_progress';
        }
      }

      const currentBeat = overlay.beats[progress.currentBeatIndex] ?? overlay.beats[0];
      const quizQuestions = buildLessonQuizQuestionsMeta(overlay.lesson, overlay.beats);
      const quizAssetIds = quizQuestions.map((q) => q.assetId);
      const [opened, seededMessages] = forTutorTurn
        ? [
            { surfaces, widgetErrors: [] as StepWidgetLoadErrorDTO[], openedCount: 0 },
            messages,
          ]
        : await Promise.all([
            ensureStepWidgetsOpened({
              sessionId: session.id,
              learnerId: params.learnerId,
              lessonId: overlay.lesson.lessonId,
              pinnedContentReleaseId: session.pinnedContentReleaseId,
              beat: currentBeat,
              existingSurfaces: surfaces,
              citations,
              lessonTaskStatementIds: overlay.homeTaskStatementIds,
              taskStatementToDomain: overlay.homeTaskStatementToDomain,
              pool,
            }),
            params.fromLookup
              ? Promise.resolve(messages)
              : ensureInitialStepOpenerMessage({
                  sessionId: session.id,
                  beat: currentBeat,
                  existingMessages: messages,
                }),
          ]);
      const nextStep = overlay.nextStep;

      let finalSurfaces = opened.surfaces;
      const widgetErrors = [...opened.widgetErrors];
      let beatForStepSources = currentBeat;
      if (!forTutorTurn) {
        const ensuredRequested = await maybeEnsureRequestedBeatWidgets({
          ensureBeatId: params.ensureBeatId,
          ensureBeatIndex: params.ensureBeatIndex,
          currentBeat,
          beats: overlay.beats,
          session,
          learnerId: params.learnerId,
          lessonId: overlay.lesson.lessonId,
          existingSurfaces: finalSurfaces,
          citations,
          lessonTaskStatementIds: overlay.homeTaskStatementIds,
          taskStatementToDomain: overlay.homeTaskStatementToDomain,
          pool,
        });
        finalSurfaces = ensuredRequested.surfaces;
        widgetErrors.push(...ensuredRequested.widgetErrors);
        if (params.fromLookup && ensuredRequested.requestedBeat) {
          beatForStepSources = ensuredRequested.requestedBeat;
        }
      }
      if (!forTutorTurn && session.lessonView === 'quiz' && quizAssetIds.length > 0) {
        const openedQuiz = await ensureQuizSurfacesOpened({
          sessionId: session.id,
          learnerId: params.learnerId,
          lessonId: overlay.lesson.lessonId,
          pinnedContentReleaseId: session.pinnedContentReleaseId,
          quizAssetIds,
          existingSurfaces: finalSurfaces,
          citations,
          lessonTaskStatementIds: overlay.homeTaskStatementIds,
          taskStatementToDomain: overlay.homeTaskStatementToDomain,
          pool,
        });
        finalSurfaces = openedQuiz.surfaces;
        widgetErrors.push(...openedQuiz.widgetErrors);
      }

      const stepSources =
        !forTutorTurn &&
        overlay.isCopy &&
        overlay.projection &&
        beatForStepSources &&
        (params.addressExam || resolvedActivePair)
          ? await loadAddressExamStepSources({
              pool,
              addressReleaseId:
                params.addressExam?.releaseId ?? resolvedActivePair!.contentReleaseId,
              addressNamespace:
                params.addressExam?.namespace ?? resolvedActivePair!.pineconeNamespace,
              lessonId: overlay.lesson.lessonId,
              beatId: beatForStepSources.beatId,
              policy: overlay.projection.policy,
              sessionCitations: citations,
            })
          : undefined;

      return {
        ok: true,
        context: {
          session,
          lesson: overlay.lesson,
          beats: overlay.beats,
          progress,
          messages: seededMessages,
          surfaces: finalSurfaces,
          citations,
          ...(stepSources !== undefined ? { stepSources } : {}),
          ...(overlay.projection ? { sharedLessonProjection: overlay.projection } : {}),
          activeReleasePair: resolvedActivePair,
          outOfScopeRules: overlay.outOfScopeRules,
          runningTurn,
          latestIncompleteTurn,
          unfinishedTurns,
          widgetErrors,
          quizQuestions,
          nextStep,
          activeFixRound,
          preloadPineconeMs: undefined,
        },
      };
    }

    if (!forTutorTurn) {
      const [resolvedActivePair, existingProgress, oldLesson, runningTurn] = await Promise.all([
        params.activeReleasePair !== undefined
          ? Promise.resolve(params.activeReleasePair)
          : getActiveReleasePair(pool),
        getLessonProgress(params.learnerId, session.lessonId),
        getPublicLesson(pool, session.lessonId, session.pinnedContentReleaseId),
        getRunningTurnForSession(session.id),
      ]);
      activePair = resolvedActivePair;
      const migrationTarget = params.fromLookup
        ? null
        : await resolveMigrationTargetPair({
            pool,
            session,
            progress: existingProgress,
            runningTurn,
            activePair: resolvedActivePair,
            addressExam: params.addressExam,
            openExams: params.openExams,
          });
      if (migrationTarget) {
        const migratedContext = await migrateAndLoadUnfinishedLessonContext({
          session,
          oldLesson,
          targetContentPair: migrationTarget,
          addressReleasePair: resolvedActivePair,
          addressExam: params.addressExam,
          openExams: params.openExams,
          learnerId: params.learnerId,
          pool,
          ensureBeatId: params.ensureBeatId,
          ensureBeatIndex: params.ensureBeatIndex,
          fromQuestions: params.fromQuestions,
          fromLookup: params.fromLookup,
        });
        if (migratedContext) {
          return { ok: true, context: migratedContext };
        }
      }
      lesson = oldLesson;
    } else {
      lesson = await getPublicLesson(pool, session.lessonId, session.pinnedContentReleaseId);
    }

    if (!lesson) {
      return { ok: false, code: 'LESSON_NOT_FOUND', error: 'Pinned lesson blueprint not found' };
    }
    if (deferPreload) {
      preloadPending = true;
    } else {
      const preloadExamCode = await resolvePreloadExamCode({
        pool,
        releaseId: session.pinnedContentReleaseId,
        lessonId: lesson.lessonId,
        addressExam: params.addressExam,
        openExams: params.openExams,
      });
      preloadPineconeMs = await ensureTutorSessionPreloaded(session, lesson, undefined, {
        preserveUpdatedAt: Boolean(params.fromLookup),
        examCode: preloadExamCode,
      });
    }
  } else {
    const targetLessonId = params.lessonId?.trim();
    if (!targetLessonId) {
      return { ok: false, code: 'LESSON_NOT_FOUND', error: 'lessonId is required' };
    }

    // 1. Resume existing Lesson session (migrating unfinished Lessons to the active release)
    session = await findLessonSessionByLearnerAndLesson(params.learnerId, targetLessonId);
    if (session) {
      if (!lessonNeedsPreload(session)) {
        const [
          fetchedLesson,
          messages,
          surfaces,
          citations,
          existingProgressRecord,
          runningTurn,
          unfinishedState,
          outOfScopeRules,
          resolvedActivePair,
          activeFixRound,
        ] = await Promise.all([
          getPublicLesson(pool, targetLessonId, session.pinnedContentReleaseId),
          listTutorSessionMessages(session.id),
          listProductionSurfaces(session.id),
          listTutorSessionCitations(session.id),
          getLessonProgressRecord(params.learnerId, targetLessonId),
          forTutorTurn ? Promise.resolve(null) : getRunningTurnForSession(session.id),
          forTutorTurn
            ? Promise.resolve({ latestIncompleteTurn: null, unfinishedTurns: [] as TurnSummaryDTO[] })
            : getSessionUnfinishedTurns(session.id),
          loadOutOfScopeRulesForRelease(
            session.pinnedContentReleaseId,
            pool,
            inferExamCodeForRelease(
              session.pinnedContentReleaseId,
              targetLessonId,
              params.addressExam,
              params.openExams
            )
          ),
          params.activeReleasePair !== undefined
            ? Promise.resolve(params.activeReleasePair)
            : getActiveReleasePair(pool),
          forTutorTurn
            ? Promise.resolve(null)
            : getActiveFixRoundForLearner(
                pool,
                params.learnerId,
                params.addressExam?.examCode ?? examOfId(targetLessonId),
                { includeExamParam: (params.openExams?.length ?? 0) > 1 }
              ),
        ]);
        const existingProgress = existingProgressRecord?.progress ?? null;
        const { latestIncompleteTurn, unfinishedTurns } = unfinishedState;

        const migrationTarget =
          forTutorTurn || params.fromLookup
            ? null
            : await resolveMigrationTargetPair({
                pool,
                session,
                progress: existingProgress,
                runningTurn,
                activePair: resolvedActivePair,
                addressExam: params.addressExam,
                openExams: params.openExams,
              });
        if (migrationTarget) {
          const migratedContext = await migrateAndLoadUnfinishedLessonContext({
            session,
            oldLesson: fetchedLesson,
            targetContentPair: migrationTarget,
            addressReleasePair: resolvedActivePair,
            addressExam: params.addressExam,
            openExams: params.openExams,
            learnerId: params.learnerId,
            pool,
            ensureBeatId: params.ensureBeatId,
            ensureBeatIndex: params.ensureBeatIndex,
            fromQuestions: params.fromQuestions,
            fromLookup: params.fromLookup,
          });
          if (migratedContext) {
            return { ok: true, context: migratedContext };
          }
        }

        if (!fetchedLesson) {
          return {
            ok: false,
            code: 'LESSON_NOT_FOUND',
            error: `Pinned lesson "${targetLessonId}" not found in release "${session.pinnedContentReleaseId}"`,
          };
        }

        const overlay = await applySharedLessonAddressOverlay({
          pool,
          contentLesson: fetchedLesson,
          addressExam: params.addressExam,
          activeReleasePair: resolvedActivePair,
          openExams: params.openExams,
          contentOutOfScopeRules: outOfScopeRules,
        });

        const progress = buildLessonProgress({
          learnerId: params.learnerId,
          lessonId: overlay.lesson.lessonId,
          session,
          totalBeats: overlay.beats.length,
          existingProgress,
        });
        const openExamCode = params.addressExam?.examCode ?? examOfId(overlay.lesson.lessonId);
        if (
          !forTutorTurn &&
          !params.fromQuestions &&
          !params.fromLookup &&
          (!existingProgressRecord ||
            needsLessonOpenWorkStamp({
              status: progress.status,
              lastWorkedAt: existingProgressRecord.lastWorkedAt,
              workedByExam: existingProgressRecord.workedByExam,
              examCode: openExamCode,
            }))
        ) {
          await stampLessonOpenWorkedForExam(pool, {
            learnerId: params.learnerId,
            lessonId: overlay.lesson.lessonId,
            examCode: openExamCode,
            now: getServerClock().now(),
            totalBeats: overlay.beats.length,
            currentBeatIndex: progress.currentBeatIndex,
            rowExists: Boolean(existingProgressRecord),
          });
          if (progress.status === 'not_started') {
            progress.status = 'in_progress';
          }
        }

        const currentBeat = overlay.beats[progress.currentBeatIndex] ?? overlay.beats[0];
        const quizQuestions = buildLessonQuizQuestionsMeta(overlay.lesson, overlay.beats);
        const quizAssetIds = quizQuestions.map((q) => q.assetId);
        const [opened, seededMessages] = forTutorTurn
          ? [
              { surfaces, widgetErrors: [] as StepWidgetLoadErrorDTO[], openedCount: 0 },
              messages,
            ]
          : await Promise.all([
              ensureStepWidgetsOpened({
                sessionId: session.id,
                learnerId: params.learnerId,
                lessonId: overlay.lesson.lessonId,
                pinnedContentReleaseId: session.pinnedContentReleaseId,
                beat: currentBeat,
                existingSurfaces: surfaces,
                citations,
                lessonTaskStatementIds: overlay.homeTaskStatementIds,
                taskStatementToDomain: overlay.homeTaskStatementToDomain,
                pool,
              }),
              params.fromLookup
                ? Promise.resolve(messages)
                : ensureInitialStepOpenerMessage({
                    sessionId: session.id,
                    beat: currentBeat,
                    existingMessages: messages,
                  }),
            ]);
        const nextStep = overlay.nextStep;

        let finalSurfaces = opened.surfaces;
        const widgetErrors = [...opened.widgetErrors];
        let beatForStepSources = currentBeat;
        if (!forTutorTurn) {
          const ensuredRequested = await maybeEnsureRequestedBeatWidgets({
            ensureBeatId: params.ensureBeatId,
            ensureBeatIndex: params.ensureBeatIndex,
            currentBeat,
            beats: overlay.beats,
            session,
            learnerId: params.learnerId,
            lessonId: overlay.lesson.lessonId,
            existingSurfaces: finalSurfaces,
            citations,
            lessonTaskStatementIds: overlay.homeTaskStatementIds,
            taskStatementToDomain: overlay.homeTaskStatementToDomain,
            pool,
          });
          finalSurfaces = ensuredRequested.surfaces;
          widgetErrors.push(...ensuredRequested.widgetErrors);
          if (params.fromLookup && ensuredRequested.requestedBeat) {
            beatForStepSources = ensuredRequested.requestedBeat;
          }
        }
        if (!forTutorTurn && session.lessonView === 'quiz' && quizAssetIds.length > 0) {
          const openedQuiz = await ensureQuizSurfacesOpened({
            sessionId: session.id,
            learnerId: params.learnerId,
            lessonId: overlay.lesson.lessonId,
            pinnedContentReleaseId: session.pinnedContentReleaseId,
            quizAssetIds,
            existingSurfaces: finalSurfaces,
            citations,
            lessonTaskStatementIds: overlay.homeTaskStatementIds,
            taskStatementToDomain: overlay.homeTaskStatementToDomain,
            pool,
          });
          finalSurfaces = openedQuiz.surfaces;
          widgetErrors.push(...openedQuiz.widgetErrors);
        }

        const stepSources =
          !forTutorTurn &&
          overlay.isCopy &&
          overlay.projection &&
          beatForStepSources &&
          (params.addressExam || resolvedActivePair)
            ? await loadAddressExamStepSources({
                pool,
                addressReleaseId:
                  params.addressExam?.releaseId ?? resolvedActivePair!.contentReleaseId,
                addressNamespace:
                  params.addressExam?.namespace ?? resolvedActivePair!.pineconeNamespace,
                lessonId: overlay.lesson.lessonId,
                beatId: beatForStepSources.beatId,
                policy: overlay.projection.policy,
                sessionCitations: citations,
              })
            : undefined;

        return {
          ok: true,
          context: {
            session,
            lesson: overlay.lesson,
            beats: overlay.beats,
            progress,
            messages: seededMessages,
            surfaces: finalSurfaces,
            citations,
            ...(stepSources !== undefined ? { stepSources } : {}),
            ...(overlay.projection ? { sharedLessonProjection: overlay.projection } : {}),
            activeReleasePair: resolvedActivePair,
            outOfScopeRules: overlay.outOfScopeRules,
            runningTurn,
            latestIncompleteTurn,
            unfinishedTurns,
            widgetErrors,
            quizQuestions,
            nextStep,
            activeFixRound,
            preloadPineconeMs: undefined,
          },
        };
      }

      if (!forTutorTurn) {
        const [resolvedActivePair, existingProgress, oldLesson, runningTurn] = await Promise.all([
          params.activeReleasePair !== undefined
            ? Promise.resolve(params.activeReleasePair)
            : getActiveReleasePair(pool),
          getLessonProgress(params.learnerId, targetLessonId),
          getPublicLesson(pool, targetLessonId, session.pinnedContentReleaseId),
          getRunningTurnForSession(session.id),
        ]);
        activePair = resolvedActivePair;
        const migrationTarget = params.fromLookup
          ? null
          : await resolveMigrationTargetPair({
              pool,
              session,
              progress: existingProgress,
              runningTurn,
              activePair: resolvedActivePair,
              addressExam: params.addressExam,
              openExams: params.openExams,
            });
        if (migrationTarget) {
          const migratedContext = await migrateAndLoadUnfinishedLessonContext({
            session,
            oldLesson,
            targetContentPair: migrationTarget,
            addressReleasePair: resolvedActivePair,
            addressExam: params.addressExam,
            openExams: params.openExams,
            learnerId: params.learnerId,
            pool,
            ensureBeatId: params.ensureBeatId,
            ensureBeatIndex: params.ensureBeatIndex,
            fromQuestions: params.fromQuestions,
            fromLookup: params.fromLookup,
          });
          if (migratedContext) {
            return { ok: true, context: migratedContext };
          }
        }
        lesson = oldLesson;
      } else {
        lesson = await getPublicLesson(pool, targetLessonId, session.pinnedContentReleaseId);
      }

      if (!lesson) {
        return {
          ok: false,
          code: 'LESSON_NOT_FOUND',
          error: 'This lesson is not in the current course.',
        };
      }
      if (deferPreload) {
        preloadPending = true;
      } else {
        const preloadExamCode = await resolvePreloadExamCode({
          pool,
          releaseId: session.pinnedContentReleaseId,
          lessonId: lesson.lessonId,
          addressExam: params.addressExam,
          openExams: params.openExams,
        });
        preloadPineconeMs = await ensureTutorSessionPreloaded(session, lesson, undefined, {
          preserveUpdatedAt: Boolean(params.fromLookup),
          examCode: preloadExamCode,
        });
      }
    } else {
      // 2. Create a new session pinned to the resolved content release (Home's open release
      //    for Shared Lessons when open & containing lessonId, else address exam's live release)
      activePair =
        params.activeReleasePair !== undefined
          ? params.activeReleasePair
          : params.addressExam
            ? await getReleasePairMetadata(
                pool,
                params.addressExam.releaseId,
                params.addressExam.namespace
              )
            : await getActiveReleasePair(pool);
      if (!activePair) {
        return {
          ok: false,
          code: 'NO_ACTIVE_RELEASE',
          error: 'No active content release is published.',
        };
      }

      let initialContentReleaseId = activePair.contentReleaseId;
      let initialCorpusNamespace = activePair.pineconeNamespace;
      let initialCorpusVersion: string | null = activePair.corpusVersion;

      if (params.addressExam && params.addressExam.examCode !== examOfId(targetLessonId)) {
        const openExamsList = params.openExams ?? [params.addressExam];
        const knownPresent = new Set<string>([
          `${params.addressExam.releaseId}\0${targetLessonId}`,
        ]);
        const resolution = await resolveSharedLessonContentRelease({
          lessonId: targetLessonId,
          addressExam: params.addressExam,
          openExams: openExamsList,
          existingSession: null,
          progressStatus: null,
          releaseHasLesson: createDbReleaseHasLessonChecker(pool, knownPresent),
        });
        initialContentReleaseId = resolution.contentReleaseId;
        initialCorpusNamespace = resolution.corpusNamespace;
        if (initialContentReleaseId !== activePair.contentReleaseId) {
          const contentPairMeta = await getReleasePairMetadata(
            pool,
            initialContentReleaseId,
            initialCorpusNamespace
          );
          initialCorpusVersion = contentPairMeta?.corpusVersion ?? null;
        }
      }

      lesson = await getPublicLesson(pool, targetLessonId, initialContentReleaseId);
      if (!lesson) {
        return {
          ok: false,
          code: 'LESSON_NOT_FOUND',
          error: 'This lesson is not in the current course.',
        };
      }

      const beats = parseTeachingBeats(lesson.blueprint);
      const created = await createOrGetPinnedLessonSession({
        learnerId: params.learnerId,
        lessonId: targetLessonId,
        pinnedContentReleaseId: initialContentReleaseId,
        pinnedCorpusNamespace: initialCorpusNamespace,
        totalBeats: beats.length,
        examCode: params.addressExam?.examCode ?? examOfId(targetLessonId),
        fromQuestions: params.fromQuestions,
        fromLookup: params.fromLookup,
      });
      session = created.session;

      // If a concurrent request had just created or held an earlier-release unfinished session,
      // migrate it to the resolved content release instead of falling back to the stale release.
      const runningTurn =
        forTutorTurn || created.isNew ? null : await getRunningTurnForSession(session.id);
      const migrationTarget =
        forTutorTurn || params.fromLookup
          ? null
          : await resolveMigrationTargetPair({
              pool,
              session,
              progress: created.progress,
              runningTurn,
              activePair,
              addressExam: params.addressExam,
              openExams: params.openExams,
            });
      if (migrationTarget) {
        const oldLesson = await getPublicLesson(
          pool,
          targetLessonId,
          session.pinnedContentReleaseId
        );
        const migratedContext = await migrateAndLoadUnfinishedLessonContext({
          session,
          oldLesson,
          targetContentPair: migrationTarget,
          addressReleasePair: activePair,
          addressExam: params.addressExam,
          openExams: params.openExams,
          learnerId: params.learnerId,
          pool,
          ensureBeatId: params.ensureBeatId,
          ensureBeatIndex: params.ensureBeatIndex,
          fromQuestions: params.fromQuestions,
          fromLookup: params.fromLookup,
        });
        if (migratedContext) {
          return { ok: true, context: migratedContext };
        }
      }

      // Re-fetch pinned lesson if a concurrent request held a completed earlier release
      if (session.pinnedContentReleaseId !== initialContentReleaseId) {
        lesson =
          (await getPublicLesson(pool, targetLessonId, session.pinnedContentReleaseId)) ?? lesson;
      }

      if (deferPreload && lessonNeedsPreload(session)) {
        preloadPending = true;
      } else {
        const preloadExamCode = await resolvePreloadExamCode({
          pool,
          releaseId: session.pinnedContentReleaseId,
          lessonId: lesson.lessonId,
          addressExam: params.addressExam,
          openExams: params.openExams,
        });
        preloadPineconeMs = await ensureTutorSessionPreloaded(
          session,
          lesson,
          initialCorpusVersion,
          {
            preserveUpdatedAt: Boolean(params.fromLookup),
            examCode: preloadExamCode,
          }
        );
      }
    }
  }

  const [
    messages,
    surfaces,
    citations,
    existingProgressRecord,
    runningTurn,
    unfinishedState,
    outOfScopeRules,
    resolvedActivePair,
    activeFixRound,
  ] = await Promise.all([
    listTutorSessionMessages(session.id),
    listProductionSurfaces(session.id),
    listTutorSessionCitations(session.id),
    getLessonProgressRecord(params.learnerId, lesson.lessonId),
    forTutorTurn ? Promise.resolve(null) : getRunningTurnForSession(session.id),
    forTutorTurn
      ? Promise.resolve({ latestIncompleteTurn: null, unfinishedTurns: [] as TurnSummaryDTO[] })
      : getSessionUnfinishedTurns(session.id),
    loadOutOfScopeRulesForRelease(
      session.pinnedContentReleaseId,
      pool,
      inferExamCodeForRelease(
        session.pinnedContentReleaseId,
        lesson.lessonId,
        params.addressExam,
        params.openExams
      )
    ),
    activePair !== null || params.activeReleasePair !== undefined
      ? Promise.resolve(activePair)
      : getActiveReleasePair(pool),
    forTutorTurn
      ? Promise.resolve(null)
      : getActiveFixRoundForLearner(
          pool,
          params.learnerId,
          params.addressExam?.examCode ?? examOfId(lesson.lessonId),
          { includeExamParam: shouldShowExamParam(params.openExams?.length ?? 0) }
        ),
  ]);
  const existingProgress = existingProgressRecord?.progress ?? null;
  const { latestIncompleteTurn, unfinishedTurns } = unfinishedState;

  const overlay = await applySharedLessonAddressOverlay({
    pool,
    contentLesson: lesson,
    addressExam: params.addressExam,
    activeReleasePair: resolvedActivePair,
    openExams: params.openExams,
    contentOutOfScopeRules: outOfScopeRules,
  });

  const progress = buildLessonProgress({
    learnerId: params.learnerId,
    lessonId: overlay.lesson.lessonId,
    session,
    totalBeats: overlay.beats.length,
    existingProgress,
  });
  const openExamCode = params.addressExam?.examCode ?? examOfId(overlay.lesson.lessonId);
  if (
    !forTutorTurn &&
    !params.fromQuestions &&
    !params.fromLookup &&
    (!existingProgressRecord ||
      needsLessonOpenWorkStamp({
        status: progress.status,
        lastWorkedAt: existingProgressRecord.lastWorkedAt,
        workedByExam: existingProgressRecord.workedByExam,
        examCode: openExamCode,
      }))
  ) {
    await stampLessonOpenWorkedForExam(pool, {
      learnerId: params.learnerId,
      lessonId: overlay.lesson.lessonId,
      examCode: openExamCode,
      now: getServerClock().now(),
      totalBeats: overlay.beats.length,
      currentBeatIndex: progress.currentBeatIndex,
      rowExists: Boolean(existingProgressRecord),
    });
    if (progress.status === 'not_started') {
      progress.status = 'in_progress';
    }
  }

  const currentBeat = overlay.beats[progress.currentBeatIndex] ?? overlay.beats[0];
  const quizQuestions = buildLessonQuizQuestionsMeta(overlay.lesson, overlay.beats);
  const quizAssetIds = quizQuestions.map((q) => q.assetId);
  const preloadFresh = !lessonNeedsPreload(session) || preloadPineconeMs !== undefined;
  const [opened, seededMessages] = forTutorTurn
    ? [
        { surfaces, widgetErrors: [] as StepWidgetLoadErrorDTO[], openedCount: 0 },
        messages,
      ]
    : await Promise.all([
        ensureStepWidgetsOpened({
          sessionId: session.id,
          learnerId: params.learnerId,
          lessonId: overlay.lesson.lessonId,
          pinnedContentReleaseId: session.pinnedContentReleaseId,
          beat: currentBeat,
          existingSurfaces: surfaces,
          citations: preloadFresh ? citations : [],
          lessonTaskStatementIds: overlay.homeTaskStatementIds,
          taskStatementToDomain: overlay.homeTaskStatementToDomain,
          pool,
        }),
        params.fromLookup
          ? Promise.resolve(messages)
          : ensureInitialStepOpenerMessage({
              sessionId: session.id,
              beat: currentBeat,
              existingMessages: messages,
            }),
      ]);
  const nextStep = overlay.nextStep;

  let finalSurfaces = opened.surfaces;
  const widgetErrors = [...opened.widgetErrors];
  let beatForStepSources = currentBeat;
  if (!forTutorTurn) {
    const ensuredRequested = await maybeEnsureRequestedBeatWidgets({
      ensureBeatId: params.ensureBeatId,
      ensureBeatIndex: params.ensureBeatIndex,
      currentBeat,
      beats: overlay.beats,
      session,
      learnerId: params.learnerId,
      lessonId: overlay.lesson.lessonId,
      existingSurfaces: finalSurfaces,
      citations: preloadFresh ? citations : [],
      lessonTaskStatementIds: overlay.homeTaskStatementIds,
      taskStatementToDomain: overlay.homeTaskStatementToDomain,
      pool,
    });
    finalSurfaces = ensuredRequested.surfaces;
    widgetErrors.push(...ensuredRequested.widgetErrors);
    if (params.fromLookup && ensuredRequested.requestedBeat) {
      beatForStepSources = ensuredRequested.requestedBeat;
    }
  }
  if (!forTutorTurn && session.lessonView === 'quiz' && quizAssetIds.length > 0) {
    const openedQuiz = await ensureQuizSurfacesOpened({
      sessionId: session.id,
      learnerId: params.learnerId,
      lessonId: overlay.lesson.lessonId,
      pinnedContentReleaseId: session.pinnedContentReleaseId,
      quizAssetIds,
      existingSurfaces: finalSurfaces,
      citations: preloadFresh ? citations : [],
      lessonTaskStatementIds: overlay.homeTaskStatementIds,
      taskStatementToDomain: overlay.homeTaskStatementToDomain,
      pool,
    });
    finalSurfaces = openedQuiz.surfaces;
    widgetErrors.push(...openedQuiz.widgetErrors);
  }

  const stepSources =
    !forTutorTurn &&
    overlay.isCopy &&
    overlay.projection &&
    beatForStepSources &&
    (params.addressExam || resolvedActivePair)
      ? await loadAddressExamStepSources({
          pool,
          addressReleaseId:
            params.addressExam?.releaseId ?? resolvedActivePair!.contentReleaseId,
          addressNamespace:
            params.addressExam?.namespace ?? resolvedActivePair!.pineconeNamespace,
          lessonId: overlay.lesson.lessonId,
          beatId: beatForStepSources.beatId,
          policy: overlay.projection.policy,
          sessionCitations: citations,
        })
      : undefined;

  return {
    ok: true,
    context: {
      session,
      lesson: overlay.lesson,
      beats: overlay.beats,
      progress,
      messages: seededMessages,
      surfaces: finalSurfaces,
      citations,
      ...(stepSources !== undefined ? { stepSources } : {}),
      ...(overlay.projection ? { sharedLessonProjection: overlay.projection } : {}),
      activeReleasePair: resolvedActivePair,
      outOfScopeRules: overlay.outOfScopeRules,
      runningTurn,
      latestIncompleteTurn,
      unfinishedTurns,
      widgetErrors,
      quizQuestions,
      nextStep,
      activeFixRound,
      preloadPineconeMs,
      ...(preloadPending ? { preloadPending: true } : {}),
    },
  };
}

/**
 * Checks whether `lessonId` resolves in the active release (or in an existing pinned session for
 * `learnerId`) so `/lessons/[lessonId]` can answer HTTP 404 before rendering the workspace.
 * Returns `true` when no release is published yet so infrastructure errors aren't misreported as 404.
 */
export async function doesLessonExistForLearner(
  pool: DbQueryable,
  params: { lessonId: string; learnerId: string | null; releaseId?: string }
): Promise<boolean> {
  if (params.releaseId) {
    const lesson = await getPublicLesson(pool, params.lessonId, params.releaseId);
    return Boolean(lesson);
  }

  const activePair = await getActiveReleasePair(pool);
  if (!activePair) return true;

  const activeLesson = await getPublicLesson(pool, params.lessonId, activePair.contentReleaseId);
  if (activeLesson) return true;

  if (params.learnerId) {
    const existingSession = await findLessonSessionByLearnerAndLesson(
      params.learnerId,
      params.lessonId
    );
    if (existingSession) {
      const pinnedLesson = await getPublicLesson(
        pool,
        params.lessonId,
        existingSession.pinnedContentReleaseId
      );
      if (pinnedLesson) return true;
    }
  }

  return false;
}

export function buildProductionSessionStateResponse(
  context: LoadedTutorSessionContext,
  learner: AuthenticatedLearner,
  usage: { guest?: { used: number; limit: number }; tutor?: TutorUsage } = {}
): SessionStateResponse {
  const { session, lesson, beats, progress, messages, surfaces, citations, activeReleasePair } =
    context;
  const blueprint = lesson.blueprint;

  // Defense-in-depth redaction across session resume / replay payload
  const safeMessages = messages.map((m) =>
    redactSecretsDeep(m.message, { scrubStrings: true })
  );
  const { messageSeqs, messageStatuses } = buildMessageStatusMaps(messages);
  const redactedSurfaces = surfaces.map((s) =>
    redactSecretsDeep(s, {
      allowGradedFeedbackSlice: s.widgetKind === 'concept_check',
    })
  );
  const safeSurfaces = context.sharedLessonProjection
    ? projectSurfacesForSharedLesson(redactedSurfaces, {
        policy: context.sharedLessonProjection.policy,
        sessionCitations: citations,
      })
    : redactedSurfaces;

  const effectiveLessonView: LessonViewMode =
    session.lessonView === 'quiz' && context.quizQuestions.length === 0
      ? 'step'
      : session.lessonView;
  const effectiveQuizQuestionIndex =
    context.quizQuestions.length > 0
      ? Math.max(0, Math.min(session.quizQuestionIndex, context.quizQuestions.length - 1))
      : 0;

  return {
    sessionId: session.id,
    lessonId: lesson.lessonId,
    lessonTitle: lesson.title,
    lessonLearnerTitle: lesson.learnerTitle ?? null,
    topicId: lesson.topicId,
    ...(lesson.topicTitle ? { topicTitle: lesson.topicTitle } : {}),
    ...(lesson.lessonPositionInTopic !== undefined
      ? { lessonPositionInTopic: lesson.lessonPositionInTopic }
      : {}),
    ...(lesson.topicLessonCount !== undefined
      ? { topicLessonCount: lesson.topicLessonCount }
      : {}),
    learnerId: learner.learnerId,
    workosUserId: learner.workosUserId,
    userEmail: learner.email,
    ...(learner.isGuest ? { isGuest: true } : {}),
    ...(learner.isGuest && usage.guest
      ? {
          guestTutorMessagesUsed: usage.guest.used,
          guestTutorMessageLimit: usage.guest.limit,
        }
      : {}),
    ...(usage.tutor ? { tutorUsage: usage.tutor } : {}),
    phase: derivePhaseFromProgress(progress),
    activeTurnId: context.runningTurn?.id ?? null,
    messages: safeMessages,
    surfaces: safeSurfaces,
    citations,
    ...(context.sharedLessonProjection
      ? { stepSources: context.stepSources ?? [] }
      : {}),
    ...(context.preloadPineconeMs !== undefined
      ? { preloadPineconeMs: context.preloadPineconeMs }
      : {}),
    ...(context.preloadPending ? { preloadPending: true } : {}),
    region: process.env.VERCEL_REGION || 'local',
    pinnedContentReleaseId: session.pinnedContentReleaseId,
    pinnedCorpusNamespace: session.pinnedCorpusNamespace,
    activeContentReleaseId: activeReleasePair?.contentReleaseId ?? null,
    activeCorpusNamespace: activeReleasePair?.pineconeNamespace ?? null,
    lessonSummary: context.sharedLessonProjection
      ? ''
      : typeof blueprint.summary === 'string'
        ? blueprint.summary
        : '',
    learningGoal: typeof blueprint.learning_goal === 'string' ? blueprint.learning_goal : '',
    taskStatementIds: Array.isArray(blueprint.task_statement_ids)
      ? blueprint.task_statement_ids.map(String)
      : [],
    beats,
    progress,
    compactionVersion: session.compactionVersion,
    latestIncompleteTurn: context.latestIncompleteTurn,
    runningTurn: context.runningTurn,
    ...(context.unfinishedTurns.length > 0 ? { unfinishedTurns: context.unfinishedTurns } : {}),
    ...(Object.keys(messageSeqs).length > 0 ? { messageSeqs } : {}),
    ...(Object.keys(messageStatuses).length > 0 ? { messageStatuses } : {}),
    ...(context.widgetErrors.length > 0 ? { widgetErrors: context.widgetErrors } : {}),
    lessonView: effectiveLessonView,
    quizQuestionIndex: effectiveQuizQuestionIndex,
    quizQuestions: context.quizQuestions,
    nextStep: context.nextStep,
    activeFixRound: learner.isGuest ? null : (context.activeFixRound ?? null),
  };
}

export async function applyLessonProgressActionForLearner(params: {
  sessionId: string;
  learnerId: string;
  mutation: LessonProgressAction;
  addressExam?: ExamContext;
  openExams?: readonly ExamContext[];
  fencedTurn?: { turnId: string; expectedGeneration: number };
  calendarCtx?: import('@/lib/recall/calendar').ClientCalendarContext | null;
  isGuest?: boolean;
  fromQuestions?: boolean;
}) {
  const pool = await getDbPool();

  // Step & Quiz navigation MUST NOT stop an in-flight Tutor reply (#146):
  // the reply finishes in the background and commits at its reserved anchor_seq above the new Step opener.

  const redactAndProjectSurfaces = (
    list: PersistedSurfaceDTO[],
    projection: SharedLessonProjectionContext | undefined,
    sessionCitations?: readonly CitationRecord[]
  ) => {
    const redacted = list.map((s) =>
      redactSecretsDeep(s, {
        allowGradedFeedbackSlice: s.widgetKind === 'concept_check',
      })
    );
    return projection
      ? projectSurfacesForSharedLesson(redacted, {
          policy: projection.policy,
          sessionCitations,
        })
      : redacted;
  };

  // Retry once on concurrent release migration (`RELEASE_CHANGED` / `ReleaseChangedError`)
  // so mutations and newly opened surfaces always execute against the session's live release.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const session = await getTutorSessionForLearner(params.sessionId, params.learnerId);
    if (!session || session.sessionKind !== 'lesson' || !session.lessonId) {
      return {
        ok: false as const,
        code: 'SESSION_NOT_FOUND' as const,
        error: 'Session not found',
      };
    }

    const contentLesson = await getPublicLesson(
      pool,
      session.lessonId,
      session.pinnedContentReleaseId
    );
    if (!contentLesson) {
      return {
        ok: false as const,
        code: 'SESSION_NOT_FOUND' as const,
        error: 'Pinned lesson not found',
      };
    }

    const overlay = await applySharedLessonAddressOverlay({
      pool,
      contentLesson,
      addressExam: params.addressExam,
      activeReleasePair: null,
      openExams: params.openExams,
      contentOutOfScopeRules: [],
    });
    const lesson = overlay.lesson;
    const beats = overlay.beats;
    const quizAssetIds = extractLessonQuizAssetIds(lesson.blueprint);
    const quizQuestions = buildLessonQuizQuestionsMeta(lesson, beats);
    const quizSurfaceIds = quizQuestions.map((q) => q.surfaceId);
    const lessonTaskStatementIds = overlay.homeTaskStatementIds;

    // Pre-compile quiz retake surfaces outside any DB lock so partial compilation failures
    // abort non-destructively without touching existing graded surfaces or session state.
    let compiledRetake:
      | Awaited<ReturnType<typeof compileQuizSurfacesForRetake>>
      | null = null;
    let cachedCitationsForRetake: CitationRecord[] | undefined;
    if (params.mutation.action === 'retake_quiz' && quizAssetIds.length > 0) {
      cachedCitationsForRetake = await listTutorSessionCitations(session.id);
      compiledRetake = await compileQuizSurfacesForRetake({
        sessionId: session.id,
        lessonId: lesson.lessonId,
        pinnedContentReleaseId: session.pinnedContentReleaseId,
        quizAssetIds,
        citations: cachedCitationsForRetake,
        lessonTaskStatementIds,
        taskStatementToDomain: overlay.homeTaskStatementToDomain,
        pool,
      });

      if (compiledRetake.aborted) {
        const [existingSurfaces, existingProgress] = await Promise.all([
          listProductionSurfaces(session.id),
          getLessonProgress(params.learnerId, lesson.lessonId),
        ]);
        const progress = buildLessonProgress({
          learnerId: params.learnerId,
          lessonId: lesson.lessonId,
          session,
          totalBeats: beats.length,
          existingProgress,
        });
        return {
          ok: true as const,
          progress,
          lessonView: session.lessonView,
          quizQuestionIndex: session.quizQuestionIndex,
          pinnedContentReleaseId: session.pinnedContentReleaseId,
          quizQuestions,
          nextStep: overlay.nextStep,
          surfaces: redactAndProjectSurfaces(
            existingSurfaces,
            overlay.projection,
            cachedCitationsForRetake
          ),
          stepSources: undefined as CitationRecord[] | undefined,
          messages: undefined as SessionStateResponse['messages'] | undefined,
          widgetErrors: compiledRetake.widgetErrors,
        };
      }
    }

    const res = await applyLessonProgressMutation({
      sessionId: session.id,
      learnerId: params.learnerId,
      beats,
      mutation: params.mutation,
      examCode: params.addressExam?.examCode ?? examOfId(lesson.lessonId),
      quizCount: quizAssetIds.length,
      quizSurfaceIds,
      quizQuestions,
      expectedPinnedContentReleaseId: session.pinnedContentReleaseId,
      fencedTurn: params.fencedTurn,
      calendarCtx: params.calendarCtx ?? null,
      skipRecall: Boolean(params.isGuest),
      fromQuestions: Boolean(params.fromQuestions),
      onLockedBeforeCommit:
        params.mutation.action === 'retake_quiz' && compiledRetake
          ? async (client, txState) => {
              await replaceQuizSurfacesInTx(client, {
                sessionId: session.id,
                quizAssetIds,
                compiledItems: compiledRetake.compiledItems,
                now: txState.now,
              });
            }
          : params.mutation.action === 'advance_beat' || params.mutation.action === 'go_to_beat'
            ? async (client, txState) => {
                if (txState.nextBeatIndex !== txState.previousBeatIndex) {
                  await appendStepOpenerMessageInTx(client, {
                    sessionId: session.id,
                    beat: beats[txState.nextBeatIndex] ?? beats[0],
                    now: txState.now,
                  });
                  const firstBeatIndexByAssetId: Record<string, number> = {};
                  for (const beat of beats) {
                    for (const assetId of beat.assetIds) {
                      if (!(assetId in firstBeatIndexByAssetId)) {
                        firstBeatIndexByAssetId[assetId] = beat.beatIndex;
                      }
                    }
                  }
                  await clearConfigInspectorValidationInTx(client, {
                    sessionId: session.id,
                    now: txState.now,
                    nextBeatIndex: txState.nextBeatIndex,
                    firstBeatIndexByAssetId,
                  });
                }
              }
            : undefined,
    });

    if (!res.ok) {
      if (res.code === 'RELEASE_CHANGED' && attempt === 0) {
        continue;
      }
      return res;
    }

    if (params.mutation.action === 'start_quiz') {
      try {
        const [existingSurfaces, citations] = await Promise.all([
          listProductionSurfaces(session.id),
          listTutorSessionCitations(session.id),
        ]);
        const openedQuiz = await ensureQuizSurfacesOpened({
          sessionId: session.id,
          learnerId: params.learnerId,
          lessonId: lesson.lessonId,
          pinnedContentReleaseId: res.pinnedContentReleaseId,
          quizAssetIds,
          existingSurfaces,
          citations,
          lessonTaskStatementIds,
          taskStatementToDomain: overlay.homeTaskStatementToDomain,
          pool,
        });
        return {
          ok: true as const,
          progress: res.progress,
          lessonView: res.lessonView,
          quizQuestionIndex: res.quizQuestionIndex,
          pinnedContentReleaseId: res.pinnedContentReleaseId,
          quizQuestions,
          nextStep: overlay.nextStep,
          surfaces: redactAndProjectSurfaces(
            openedQuiz.surfaces,
            overlay.projection,
            citations
          ),
          stepSources: undefined as CitationRecord[] | undefined,
          messages: undefined as SessionStateResponse['messages'] | undefined,
          widgetErrors: openedQuiz.widgetErrors,
        };
      } catch (err) {
        if (err instanceof ReleaseChangedError && attempt === 0) {
          continue;
        }
        throw err;
      }
    }

    if (params.mutation.action === 'retake_quiz') {
      const [updatedSurfaces, retakeCitations] = await Promise.all([
        listProductionSurfaces(session.id),
        overlay.projection
          ? cachedCitationsForRetake
            ? Promise.resolve(cachedCitationsForRetake)
            : listTutorSessionCitations(session.id)
          : Promise.resolve(undefined),
      ]);
      return {
        ok: true as const,
        progress: res.progress,
        lessonView: res.lessonView,
        quizQuestionIndex: res.quizQuestionIndex,
        pinnedContentReleaseId: res.pinnedContentReleaseId,
        quizQuestions,
        nextStep: overlay.nextStep,
        surfaces: redactAndProjectSurfaces(
          updatedSurfaces,
          overlay.projection,
          retakeCitations
        ),
        stepSources: undefined as CitationRecord[] | undefined,
        messages: undefined as SessionStateResponse['messages'] | undefined,
        widgetErrors: compiledRetake?.widgetErrors ?? ([] as StepWidgetLoadErrorDTO[]),
      };
    }

    if (
      params.mutation.action === 'go_to_quiz_question' ||
      params.mutation.action === 'complete_lesson'
    ) {
      return {
        ok: true as const,
        progress: res.progress,
        lessonView: res.lessonView,
        quizQuestionIndex: res.quizQuestionIndex,
        pinnedContentReleaseId: res.pinnedContentReleaseId,
        quizQuestions,
        nextStep: overlay.nextStep,
        surfaces: undefined as PersistedSurfaceDTO[] | undefined,
        stepSources: undefined as CitationRecord[] | undefined,
        messages: undefined as SessionStateResponse['messages'] | undefined,
        widgetErrors: [] as StepWidgetLoadErrorDTO[],
      };
    }

    // `advance_beat` / `go_to_beat`: step opener was appended atomically inside
    // `applyLessonProgressMutation`; load surfaces/messages and ensure step widgets are open.
    const nextBeat = beats[res.progress.currentBeatIndex] ?? beats[0];
    const [existingSurfaces, citations, updatedMessages] = await Promise.all([
      listProductionSurfaces(session.id),
      listTutorSessionCitations(session.id),
      listTutorSessionMessages(session.id),
    ]);

    let opened: Awaited<ReturnType<typeof ensureStepWidgetsOpened>>;
    try {
      opened = await ensureStepWidgetsOpened({
        sessionId: session.id,
        learnerId: params.learnerId,
        lessonId: lesson.lessonId,
        pinnedContentReleaseId: res.pinnedContentReleaseId,
        beat: nextBeat,
        existingSurfaces,
        citations,
        lessonTaskStatementIds,
        taskStatementToDomain: overlay.homeTaskStatementToDomain,
        pool,
      });
    } catch (err) {
      if (!(err instanceof ReleaseChangedError)) throw err;
      // The step change is already saved, and applying `advance_beat` again would skip a step.
      // Refresh active-release exam snapshots and load the session where it now stands on the new release.
      const refreshed = await refreshExamContextsAfterReleaseChange(
        pool,
        params.addressExam,
        params.openExams
      );
      const reloaded = await startOrResumeLessonSession({
        learnerId: params.learnerId,
        sessionId: session.id,
        ...(refreshed.addressExam ? { addressExam: refreshed.addressExam } : {}),
        ...(refreshed.openExams ? { openExams: refreshed.openExams } : {}),
      });
      if (!reloaded.ok) {
        return { ok: false as const, code: 'SESSION_NOT_FOUND' as const, error: reloaded.error };
      }
      const { context } = reloaded;
      const reloadedMaps = buildMessageStatusMaps(context.messages);
      return {
        ok: true as const,
        progress: context.progress,
        lessonView: context.session.lessonView,
        quizQuestionIndex: context.session.quizQuestionIndex,
        pinnedContentReleaseId: context.session.pinnedContentReleaseId,
        quizQuestions: context.quizQuestions,
        nextStep: undefined as LessonNextStepDTO | undefined,
        surfaces: redactAndProjectSurfaces(
          context.surfaces,
          context.sharedLessonProjection,
          context.citations
        ),
        stepSources: context.sharedLessonProjection
          ? (context.stepSources ?? [])
          : undefined,
        messages: context.messages.map((m) =>
          redactSecretsDeep(m.message, { scrubStrings: true })
        ),
        messageSeqs: reloadedMaps.messageSeqs,
        messageStatuses: reloadedMaps.messageStatuses,
        widgetErrors: context.widgetErrors ?? ([] as StepWidgetLoadErrorDTO[]),
      };
    }

    const nextStepSources =
      overlay.isCopy && overlay.projection && nextBeat && params.addressExam
        ? await loadAddressExamStepSources({
            pool,
            addressReleaseId: params.addressExam.releaseId,
            addressNamespace: params.addressExam.namespace,
            lessonId: lesson.lessonId,
            beatId: nextBeat.beatId,
            policy: overlay.projection.policy,
            sessionCitations: citations,
          })
        : undefined;

    const updatedMaps = buildMessageStatusMaps(updatedMessages);
    return {
      ok: true as const,
      progress: res.progress,
      lessonView: res.lessonView,
      quizQuestionIndex: res.quizQuestionIndex,
      pinnedContentReleaseId: res.pinnedContentReleaseId,
      quizQuestions,
      nextStep: undefined as LessonNextStepDTO | undefined,
      surfaces: redactAndProjectSurfaces(opened.surfaces, overlay.projection, citations),
      ...(nextStepSources !== undefined ? { stepSources: nextStepSources } : {}),
      messages: updatedMessages.map((m) =>
        redactSecretsDeep(m.message, { scrubStrings: true })
      ),
      messageSeqs: updatedMaps.messageSeqs,
      messageStatuses: updatedMaps.messageStatuses,
      widgetErrors: opened.widgetErrors,
    };
  }

  return {
    ok: false as const,
    code: 'RELEASE_CHANGED' as const,
    error: 'Lesson content release changed concurrently',
  };
}
