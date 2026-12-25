import type { AuthenticatedLearner } from '@/lib/auth/session';
import { redactSecretsDeep } from '@/lib/a2ui/redaction';
import { listProductionSurfaces } from '@/lib/a2ui/surface-store';
import {
  getActiveReleasePair,
  getPublicLesson,
  getReleaseOutOfScopeRules,
  type ActiveReleasePairDTO,
  type DbQueryable,
  type PublicLessonDTO,
} from '@/lib/content/projections';
import type {
  CitationRecord,
  LessonPhase,
  LessonProgressDTO,
  PersistedSurfaceDTO,
  SessionStateResponse,
  StepWidgetLoadErrorDTO,
  TeachingBeatDTO,
  TurnSummaryDTO,
} from '@/lib/contracts';
import { getDbPool } from '@/lib/db/pool';
import {
  CURRENT_LESSON_PRELOAD_VERSION,
  applyLessonProgressMutation,
  createOrGetPinnedLessonSession,
  findLessonSessionByLearnerAndLesson,
  getLatestIncompleteTurnForSession,
  getLessonProgress,
  getRunningTurnForSession,
  getTutorSessionForLearner,
  listTutorSessionCitations,
  listTutorSessionMessages,
  markTutorSessionPreloaded,
  refreshTutorSessionPreloadCitations,
  type LessonProgressAction,
  type StoredMessageRow,
  type TutorSessionRow,
} from '@/lib/db/tutor-sessions';
import {
  DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
  type SourceRef,
} from '@/lib/pinecone/client';
import { fetchLessonSources } from '@/lib/testing/adapters';
import {
  appendStepOpenerMessage,
  ensureInitialStepOpenerMessage,
} from './step-openers';
import { ensureStepWidgetsOpened } from './step-widgets';

export interface OutOfScopeRuleSummary {
  ruleId: string;
  title: string;
  sectionRef: string;
  description: string;
  redirectConcept: string;
  keywords: string[];
}

export interface LoadedTutorSessionContext {
  session: TutorSessionRow;
  lesson: PublicLessonDTO;
  beats: TeachingBeatDTO[];
  progress: LessonProgressDTO;
  messages: StoredMessageRow[];
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  activeReleasePair: ActiveReleasePairDTO | null;
  outOfScopeRules: OutOfScopeRuleSummary[];
  runningTurn: TurnSummaryDTO | null;
  latestIncompleteTurn: TurnSummaryDTO | null;
  widgetErrors: StepWidgetLoadErrorDTO[];
  preloadPineconeMs?: number;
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
  dbOverride?: DbQueryable
): Promise<OutOfScopeRuleSummary[]> {
  const db = dbOverride ?? (await getDbPool());
  return getReleaseOutOfScopeRules(db, releaseId);
}

function lessonNeedsPreload(session: TutorSessionRow): boolean {
  return !session.preloadedAt || session.preloadVersion < CURRENT_LESSON_PRELOAD_VERSION;
}

export async function ensureTutorSessionPreloaded(
  session: TutorSessionRow,
  lesson: PublicLessonDTO,
  corpusVersionHint?: string | null
): Promise<number | undefined> {
  if (!lessonNeedsPreload(session)) return undefined;

  const sourceRefs = mapPublicSourceRefsToPinecone(lesson);
  if (sourceRefs.length === 0) {
    await markTutorSessionPreloaded(session.id, CURRENT_LESSON_PRELOAD_VERSION);
    return 0;
  }

  const taskStatementIds = Array.isArray(lesson.blueprint.task_statement_ids)
    ? lesson.blueprint.task_statement_ids.map(String)
    : [];

  try {
    const preloadRes = await fetchLessonSources(sourceRefs, {
      namespace: session.pinnedCorpusNamespace,
      maxChunks: DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
      taskStatementIds,
    });
    await refreshTutorSessionPreloadCitations({
      sessionId: session.id,
      chunks: preloadRes.chunks,
      defaultCorpusVersion: corpusVersionHint || session.pinnedCorpusNamespace,
      targetPreloadVersion: CURRENT_LESSON_PRELOAD_VERSION,
    });
    return preloadRes.pineconeMs;
  } catch (err) {
    console.warn(
      '[lesson/session-service] preload fetch failed (degrading honestly):',
      err instanceof Error ? err.message : String(err)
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
      skippedBeats: [],
      followups: [],
      completedAt: null,
      updatedAt: params.session.updatedAt,
    }
  );
}

/**
 * Starts or resumes the learner's single current Lesson session pinned to its
 * starting (content_release_id, pinecone_namespace).
 */
export async function startOrResumeLessonSession(params: {
  learnerId: string;
  lessonId?: string;
  sessionId?: string;
  existingSession?: TutorSessionRow;
  activeReleasePair?: ActiveReleasePairDTO | null;
  forTutorTurn?: boolean;
}): Promise<StartOrResumeResult> {
  const pool = await getDbPool();
  const forTutorTurn = Boolean(params.forTutorTurn);
  let activePair: ActiveReleasePairDTO | null = params.activeReleasePair ?? null;

  let session: TutorSessionRow | null = null;
  let lesson: PublicLessonDTO | null = null;
  let preloadPineconeMs: number | undefined;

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
        existingProgress,
        runningTurn,
        latestIncompleteTurn,
        outOfScopeRules,
        resolvedActivePair,
      ] = await Promise.all([
        getPublicLesson(pool, session.lessonId, session.pinnedContentReleaseId),
        listTutorSessionMessages(session.id),
        listProductionSurfaces(session.id),
        listTutorSessionCitations(session.id),
        getLessonProgress(params.learnerId, session.lessonId),
        forTutorTurn ? Promise.resolve(null) : getRunningTurnForSession(session.id),
        forTutorTurn ? Promise.resolve(null) : getLatestIncompleteTurnForSession(session.id),
        loadOutOfScopeRulesForRelease(session.pinnedContentReleaseId, pool),
        params.activeReleasePair !== undefined
          ? Promise.resolve(params.activeReleasePair)
          : getActiveReleasePair(pool),
      ]);

      if (!fetchedLesson) {
        return {
          ok: false,
          code: 'LESSON_NOT_FOUND',
          error: 'Pinned lesson blueprint not found',
        };
      }

      const beats = parseTeachingBeats(fetchedLesson.blueprint);
      const progress = buildLessonProgress({
        learnerId: params.learnerId,
        lessonId: fetchedLesson.lessonId,
        session,
        totalBeats: beats.length,
        existingProgress,
      });

      const currentBeat = beats[progress.currentBeatIndex] ?? beats[0];
      const lessonTaskStatementIds = Array.isArray(fetchedLesson.blueprint.task_statement_ids)
        ? fetchedLesson.blueprint.task_statement_ids.map(String)
        : [];
      const [opened, seededMessages] = forTutorTurn
        ? [
            { surfaces, widgetErrors: [] as StepWidgetLoadErrorDTO[], openedCount: 0 },
            messages,
          ]
        : await Promise.all([
            ensureStepWidgetsOpened({
              sessionId: session.id,
              learnerId: params.learnerId,
              lessonId: fetchedLesson.lessonId,
              pinnedContentReleaseId: session.pinnedContentReleaseId,
              beat: currentBeat,
              existingSurfaces: surfaces,
              citations,
              lessonTaskStatementIds,
              pool,
            }),
            ensureInitialStepOpenerMessage({
              sessionId: session.id,
              beat: currentBeat,
              existingMessages: messages,
            }),
          ]);

      return {
        ok: true,
        context: {
          session,
          lesson: fetchedLesson,
          beats,
          progress,
          messages: seededMessages,
          surfaces: opened.surfaces,
          citations,
          activeReleasePair: resolvedActivePair,
          outOfScopeRules,
          runningTurn,
          latestIncompleteTurn,
          widgetErrors: opened.widgetErrors,
          preloadPineconeMs: undefined,
        },
      };
    }

    lesson = await getPublicLesson(pool, session.lessonId, session.pinnedContentReleaseId);
    if (!lesson) {
      return { ok: false, code: 'LESSON_NOT_FOUND', error: 'Pinned lesson blueprint not found' };
    }
    preloadPineconeMs = await ensureTutorSessionPreloaded(session, lesson);
  } else {
    const targetLessonId = params.lessonId?.trim();
    if (!targetLessonId) {
      return { ok: false, code: 'LESSON_NOT_FOUND', error: 'lessonId is required' };
    }

    // 1. Resume existing pinned session FIRST (even across Course release switches!)
    session = await findLessonSessionByLearnerAndLesson(params.learnerId, targetLessonId);
    if (session) {
      if (!lessonNeedsPreload(session)) {
        const [
          fetchedLesson,
          messages,
          surfaces,
          citations,
          existingProgress,
          runningTurn,
          latestIncompleteTurn,
          outOfScopeRules,
          resolvedActivePair,
        ] = await Promise.all([
          getPublicLesson(pool, targetLessonId, session.pinnedContentReleaseId),
          listTutorSessionMessages(session.id),
          listProductionSurfaces(session.id),
          listTutorSessionCitations(session.id),
          getLessonProgress(params.learnerId, targetLessonId),
          forTutorTurn ? Promise.resolve(null) : getRunningTurnForSession(session.id),
          forTutorTurn ? Promise.resolve(null) : getLatestIncompleteTurnForSession(session.id),
          loadOutOfScopeRulesForRelease(session.pinnedContentReleaseId, pool),
          params.activeReleasePair !== undefined
            ? Promise.resolve(params.activeReleasePair)
            : getActiveReleasePair(pool),
        ]);

        if (!fetchedLesson) {
          return {
            ok: false,
            code: 'LESSON_NOT_FOUND',
            error: `Pinned lesson "${targetLessonId}" not found in release "${session.pinnedContentReleaseId}"`,
          };
        }

        const beats = parseTeachingBeats(fetchedLesson.blueprint);
        const progress = buildLessonProgress({
          learnerId: params.learnerId,
          lessonId: fetchedLesson.lessonId,
          session,
          totalBeats: beats.length,
          existingProgress,
        });

        const currentBeat = beats[progress.currentBeatIndex] ?? beats[0];
        const lessonTaskStatementIds = Array.isArray(fetchedLesson.blueprint.task_statement_ids)
          ? fetchedLesson.blueprint.task_statement_ids.map(String)
          : [];
        const [opened, seededMessages] = forTutorTurn
          ? [
              { surfaces, widgetErrors: [] as StepWidgetLoadErrorDTO[], openedCount: 0 },
              messages,
            ]
          : await Promise.all([
              ensureStepWidgetsOpened({
                sessionId: session.id,
                learnerId: params.learnerId,
                lessonId: fetchedLesson.lessonId,
                pinnedContentReleaseId: session.pinnedContentReleaseId,
                beat: currentBeat,
                existingSurfaces: surfaces,
                citations,
                lessonTaskStatementIds,
                pool,
              }),
              ensureInitialStepOpenerMessage({
                sessionId: session.id,
                beat: currentBeat,
                existingMessages: messages,
              }),
            ]);

        return {
          ok: true,
          context: {
            session,
            lesson: fetchedLesson,
            beats,
            progress,
            messages: seededMessages,
            surfaces: opened.surfaces,
            citations,
            activeReleasePair: resolvedActivePair,
            outOfScopeRules,
            runningTurn,
            latestIncompleteTurn,
            widgetErrors: opened.widgetErrors,
            preloadPineconeMs: undefined,
          },
        };
      }

      lesson = await getPublicLesson(pool, targetLessonId, session.pinnedContentReleaseId);
      if (!lesson) {
        return {
          ok: false,
          code: 'LESSON_NOT_FOUND',
          error: `Pinned lesson "${targetLessonId}" not found in release "${session.pinnedContentReleaseId}"`,
        };
      }
      preloadPineconeMs = await ensureTutorSessionPreloaded(session, lesson);
    } else {
      // 2. Create a new session pinned to Neon's active (content_release_id, pinecone_namespace)
      activePair =
        params.activeReleasePair !== undefined
          ? params.activeReleasePair
          : await getActiveReleasePair(pool);
      if (!activePair) {
        return {
          ok: false,
          code: 'NO_ACTIVE_RELEASE',
          error: 'No active content release is published.',
        };
      }
      lesson = await getPublicLesson(pool, targetLessonId, activePair.contentReleaseId);
      if (!lesson) {
        return {
          ok: false,
          code: 'LESSON_NOT_FOUND',
          error: `Lesson "${targetLessonId}" was not found in active release "${activePair.contentReleaseId}".`,
        };
      }

      const beats = parseTeachingBeats(lesson.blueprint);
      const created = await createOrGetPinnedLessonSession({
        learnerId: params.learnerId,
        lessonId: targetLessonId,
        pinnedContentReleaseId: activePair.contentReleaseId,
        pinnedCorpusNamespace: activePair.pineconeNamespace,
        totalBeats: beats.length,
      });
      session = created.session;

      // Re-fetch pinned lesson if a concurrent request pinned an earlier release
      if (session.pinnedContentReleaseId !== activePair.contentReleaseId) {
        lesson =
          (await getPublicLesson(pool, targetLessonId, session.pinnedContentReleaseId)) ?? lesson;
      }

      preloadPineconeMs = await ensureTutorSessionPreloaded(
        session,
        lesson,
        activePair.corpusVersion
      );
    }
  }

  const beats = parseTeachingBeats(lesson.blueprint);
  const [
    messages,
    surfaces,
    citations,
    existingProgress,
    runningTurn,
    latestIncompleteTurn,
    outOfScopeRules,
    resolvedActivePair,
  ] = await Promise.all([
    listTutorSessionMessages(session.id),
    listProductionSurfaces(session.id),
    listTutorSessionCitations(session.id),
    getLessonProgress(params.learnerId, lesson.lessonId),
    forTutorTurn ? Promise.resolve(null) : getRunningTurnForSession(session.id),
    forTutorTurn ? Promise.resolve(null) : getLatestIncompleteTurnForSession(session.id),
    loadOutOfScopeRulesForRelease(session.pinnedContentReleaseId, pool),
    activePair !== null || params.activeReleasePair !== undefined
      ? Promise.resolve(activePair)
      : getActiveReleasePair(pool),
  ]);

  const progress = buildLessonProgress({
    learnerId: params.learnerId,
    lessonId: lesson.lessonId,
    session,
    totalBeats: beats.length,
    existingProgress,
  });

  const currentBeat = beats[progress.currentBeatIndex] ?? beats[0];
  const lessonTaskStatementIds = Array.isArray(lesson.blueprint.task_statement_ids)
    ? lesson.blueprint.task_statement_ids.map(String)
    : [];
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
          lessonId: lesson.lessonId,
          pinnedContentReleaseId: session.pinnedContentReleaseId,
          beat: currentBeat,
          existingSurfaces: surfaces,
          citations: preloadFresh ? citations : [],
          lessonTaskStatementIds,
          pool,
        }),
        ensureInitialStepOpenerMessage({
          sessionId: session.id,
          beat: currentBeat,
          existingMessages: messages,
        }),
      ]);

  return {
    ok: true,
    context: {
      session,
      lesson,
      beats,
      progress,
      messages: seededMessages,
      surfaces: opened.surfaces,
      citations,
      activeReleasePair: resolvedActivePair,
      outOfScopeRules,
      runningTurn,
      latestIncompleteTurn,
      widgetErrors: opened.widgetErrors,
      preloadPineconeMs,
    },
  };
}

export function buildProductionSessionStateResponse(
  context: LoadedTutorSessionContext,
  learner: AuthenticatedLearner
): SessionStateResponse {
  const { session, lesson, beats, progress, messages, surfaces, citations, activeReleasePair } =
    context;
  const blueprint = lesson.blueprint;

  // Defense-in-depth redaction across session resume / replay payload
  const safeMessages = messages.map((m) =>
    redactSecretsDeep(m.message, { scrubStrings: true })
  );
  const safeSurfaces = surfaces.map((s) =>
    redactSecretsDeep(s, {
      allowGradedFeedbackSlice: s.widgetKind === 'concept_check',
    })
  );

  return {
    sessionId: session.id,
    lessonId: lesson.lessonId,
    lessonTitle: lesson.title,
    lessonLearnerTitle: lesson.learnerTitle ?? null,
    learnerId: learner.learnerId,
    workosUserId: learner.workosUserId,
    userEmail: learner.email,
    phase: derivePhaseFromProgress(progress),
    activeTurnId: context.runningTurn?.id ?? null,
    messages: safeMessages,
    surfaces: safeSurfaces,
    citations,
    telemetry: [],
    ...(context.preloadPineconeMs !== undefined
      ? { preloadPineconeMs: context.preloadPineconeMs }
      : {}),
    region: process.env.VERCEL_REGION || 'local',
    pinnedContentReleaseId: session.pinnedContentReleaseId,
    pinnedCorpusNamespace: session.pinnedCorpusNamespace,
    activeContentReleaseId: activeReleasePair?.contentReleaseId ?? null,
    activeCorpusNamespace: activeReleasePair?.pineconeNamespace ?? null,
    lessonSummary: typeof blueprint.summary === 'string' ? blueprint.summary : '',
    learningGoal: typeof blueprint.learning_goal === 'string' ? blueprint.learning_goal : '',
    taskStatementIds: Array.isArray(blueprint.task_statement_ids)
      ? blueprint.task_statement_ids.map(String)
      : [],
    beats,
    progress,
    compactionVersion: session.compactionVersion,
    latestIncompleteTurn: context.latestIncompleteTurn,
    runningTurn: context.runningTurn,
    ...(context.widgetErrors.length > 0 ? { widgetErrors: context.widgetErrors } : {}),
  };
}

export async function applyLessonProgressActionForLearner(params: {
  sessionId: string;
  learnerId: string;
  mutation: LessonProgressAction;
  fencedTurn?: { turnId: string; expectedGeneration: number };
}) {
  const pool = await getDbPool();
  const session = await getTutorSessionForLearner(params.sessionId, params.learnerId);
  if (!session || session.sessionKind !== 'lesson' || !session.lessonId) {
    return {
      ok: false as const,
      code: 'SESSION_NOT_FOUND' as const,
      error: 'Session not found',
    };
  }

  const lesson = await getPublicLesson(pool, session.lessonId, session.pinnedContentReleaseId);
  if (!lesson) {
    return {
      ok: false as const,
      code: 'SESSION_NOT_FOUND' as const,
      error: 'Pinned lesson not found',
    };
  }

  const beats = parseTeachingBeats(lesson.blueprint);
  const res = await applyLessonProgressMutation({
    sessionId: session.id,
    learnerId: params.learnerId,
    beats,
    mutation: params.mutation,
    fencedTurn: params.fencedTurn,
  });

  if (!res.ok) {
    return res;
  }

  const shouldEnsureStepWidgets =
    params.mutation.action === 'advance_beat' ||
    params.mutation.action === 'skip_beat' ||
    params.mutation.action === 'go_to_beat';

  if (!shouldEnsureStepWidgets) {
    return {
      ok: true as const,
      progress: res.progress,
      surfaces: undefined as PersistedSurfaceDTO[] | undefined,
      messages: undefined as SessionStateResponse['messages'] | undefined,
      widgetErrors: [] as StepWidgetLoadErrorDTO[],
    };
  }

  const nextBeat = beats[res.progress.currentBeatIndex] ?? beats[0];
  const stepChanged = res.progress.currentBeatIndex !== session.currentBeatIndex;
  const [existingSurfaces, citations, updatedMessages] = await Promise.all([
    listProductionSurfaces(session.id),
    listTutorSessionCitations(session.id),
    stepChanged
      ? appendStepOpenerMessage({ sessionId: session.id, beat: nextBeat })
      : listTutorSessionMessages(session.id),
  ]);
  const lessonTaskStatementIds = Array.isArray(lesson.blueprint.task_statement_ids)
    ? lesson.blueprint.task_statement_ids.map(String)
    : [];

  const opened = await ensureStepWidgetsOpened({
    sessionId: session.id,
    learnerId: params.learnerId,
    lessonId: lesson.lessonId,
    pinnedContentReleaseId: session.pinnedContentReleaseId,
    beat: nextBeat,
    existingSurfaces,
    citations,
    lessonTaskStatementIds,
    pool,
  });

  return {
    ok: true as const,
    progress: res.progress,
    surfaces: opened.surfaces,
    messages: updatedMessages.map((m) =>
      redactSecretsDeep(m.message, { scrubStrings: true })
    ),
    widgetErrors: opened.widgetErrors,
  };
}
