import crypto from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { createUIMessageStreamResponse, type UIMessageChunk } from 'ai';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getProductionSubmission,
  linkSubmissionToLogicalTurn,
} from '@/lib/a2ui/surface-store';
import { sanitizeMessageForPersistence } from '@/lib/ai/compaction';
import {
  LITHOSAI_TOOL_CHOICE,
  createTutorTurnRuntimeContext,
  getInterruptedTutorAttemptUsage,
  getTutorAttemptUsageByResponse,
  getVerifiedTutorAttemptUsage,
  resolveTutorTurnPolicy,
  runWithTutorTurnContext,
  type TutorTurnKind,
  type TutorTurnRuntimeContext,
} from '@/lib/ai/lithosai';
import {
  attachActiveTurnSettledPromise,
  registerActiveTurnAbort,
  runProductionTutorTurn,
  unregisterActiveTurnAbort,
} from '@/lib/ai/tutor-turn-engine';
import { resolveGuestLessonEligibility } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { resolveAttemptResultsVisibilityOptions } from '@/lib/assessments/grading';
import { examOfId, type ExamCode } from '@/lib/content/exam-registry';
import {
  activeReleaseForExam,
  openExams,
  openExamsForLesson,
  requireExam,
  withExamVisibilityCache,
  type ExamContext,
} from '@/lib/content/exam-visibility';
import {
  getReleasePairMetadata,
  type ActiveReleasePairDTO,
} from '@/lib/content/projections';
import type { DataTurnStatusPayload, TutorRequestBody } from '@/lib/contracts';
import { buildRequestAssessmentLockPayload } from '@/lib/assessments/lock-error-context';
import {
  assertNoActiveAssessmentLock,
} from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  admitTutorTurn,
  finalizeTutorTurnFenced,
  getTutorSessionForLearner,
} from '@/lib/db/tutor-sessions';
import { touchLessonWorkedForExam } from '@/lib/lesson/progress';
import {
  buildNeonOutagePayload,
  buildTutorDegradationPayload,
  isNeonOutageError,
  quotaReasonToDegradationMode,
} from '@/lib/limits/degradation';
import {
  computeTutorTurnCostMicrousd,
  computeTutorTurnReservation,
} from '@/lib/limits/pricing';
import {
  quotaRejectionToHttpStatus,
  resolveTutorQuotaConfig,
  type TutorQuotaMode,
} from '@/lib/limits/quotas';
import {
  getLearnerTutorUsage,
  raiseTutorReservation,
  reserveTutorAttemptBudget,
  settleSpendReservation,
} from '@/lib/limits/spend';
import { tutorUsageHeaders } from '@/lib/limits/tutor-usage';
import {
  evaluateDependencyOutageAlert,
  evaluateTutorFailureRateAlert,
  getActiveTrafficPause,
} from '@/lib/telemetry/alerts';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';
import {
  normalizeRedactedErrorClass,
  sanitizeIncomingTraceId,
} from '@/lib/telemetry/redaction';
import { getServerClock, isTestAdaptersEnabled } from '@/lib/testing/adapters';
import {
  MAX_USER_MESSAGE_CHARS,
  MAX_USER_MESSAGE_JSON_BYTES,
  MAX_USER_MESSAGE_UTF8_BYTES,
  TUTOR_MESSAGE_TOO_LONG_MESSAGE,
} from '@/lib/tutor/message-limits';

export const dynamic = 'force-dynamic';
export const maxDuration = 150;

const MAX_TUTOR_REQUEST_BODY_BYTES = 65_536;
/** Longest the end of a Tutor stream waits for its spend reservation to settle. */
const SETTLE_STREAM_WAIT_MS = 3_000;
const MAX_SERIALIZED_CONTEXT_BYTES = 8_192;
const USER_MESSAGE_TOO_LONG_ISSUE_CODE = 'USER_MESSAGE_TOO_LONG' as const;
const SAFE_CLIENT_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;
const SAFE_SURFACE_ID_RE = /^[A-Za-z_][A-Za-z0-9_]{0,79}$/;

function isWithinUtf8JsonBytes(value: unknown, maxBytes: number): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8') <= maxBytes;
  } catch {
    return false;
  }
}

function isPgUniqueViolation(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      (err as { code?: unknown }).code === '23505'
  );
}

const UserMessageSchema = z
  .object({
    id: z.string().max(120).optional(),
    role: z.literal('user'),
    parts: z
      .array(z.record(z.string(), z.unknown()))
      .max(20)
      .refine((parts) => isWithinUtf8JsonBytes(parts, 32_768), {
        message: USER_MESSAGE_TOO_LONG_ISSUE_CODE,
      }),
  })
  .transform((msg) => {
    // Strip any non-text parts (forged tool-*, dynamic-tool, reasoning, data-a2ui, etc.)
    // at the HTTP boundary so client-forged parts can NEVER enter turn execution or Neon.
    const textParts: Array<{ type: 'text'; text: string }> = [];
    for (const p of msg.parts) {
      if (p.type === 'text' && typeof p.text === 'string') {
        textParts.push({ type: 'text', text: p.text });
      }
    }
    return {
      ...msg,
      parts: textParts,
    };
  })
  .superRefine((msg, ctx) => {
    if (msg.parts.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'User message must contain at least one text part',
      });
      return;
    }
    let totalChars = 0;
    let totalUtf8Bytes = 0;
    let totalJsonBytes = 0;
    for (const part of msg.parts) {
      totalChars += part.text.length;
      totalUtf8Bytes += Buffer.byteLength(part.text, 'utf8');
      totalJsonBytes += Buffer.byteLength(JSON.stringify(part.text), 'utf8');
    }
    if (
      totalChars > MAX_USER_MESSAGE_CHARS ||
      totalUtf8Bytes > MAX_USER_MESSAGE_UTF8_BYTES ||
      totalJsonBytes > MAX_USER_MESSAGE_JSON_BYTES
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: USER_MESSAGE_TOO_LONG_ISSUE_CODE,
      });
    }
  });

const AssistantMessageSchema = z.object({
  id: z.string().max(120).optional(),
  role: z.literal('assistant'),
  parts: z
    .array(z.record(z.string(), z.unknown()))
    .max(20)
    .refine((parts) => isWithinUtf8JsonBytes(parts, 32_768), 'Assistant message parts exceed limit'),
});

const IncomingMessageSchema = z.discriminatedUnion('role', [
  UserMessageSchema,
  AssistantMessageSchema,
]);

const WidgetActionEventSchema = z.object({
  name: z.string().min(1).max(120),
  surfaceId: z.string().trim().regex(SAFE_SURFACE_ID_RE),
  sourceComponentId: z.string().min(1).max(80),
  submissionId: z.string().trim().regex(SAFE_CLIENT_ID_RE),
  context: z
    .record(z.string(), z.unknown())
    .refine(
      (v) => isWithinUtf8JsonBytes(v, MAX_SERIALIZED_CONTEXT_BYTES),
      'widgetEvent.context exceeds maximum size'
    ),
});

const SurfaceProjectionSchema = z.object({
  surfaceId: z.string().trim().regex(SAFE_SURFACE_ID_RE),
  widgetKind: z.enum([
    'config_inspector',
    'architecture_diagram',
    'simulation_lab',
    'scenario_walkthrough',
    'concept_check',
    'request_lab',
    'what_if_lab',
    'debrief_summary',
  ]),
  placement: z.enum(['stage', 'inline']),
  revision: z.number().int().min(1),
  summary: z
    .record(z.string(), z.unknown())
    .refine(
      (v) => isWithinUtf8JsonBytes(v, MAX_SERIALIZED_CONTEXT_BYTES),
      'surfaceProjection.summary exceeds maximum size'
    ),
});

/**
 * Zod strips unknown properties (including any client reasoningEffort/reasoning_effort/
 * thinking/modelVariant keys) so Tutor inference remains governed strictly by the
 * server-side turn-kind table (ADR-0009).
 */
const TutorRequestSchema = z.object({
  sessionId: z.string().trim().regex(SAFE_CLIENT_ID_RE),
  messages: z.array(IncomingMessageSchema).max(50).default([]),
  logicalTurnId: z.string().trim().regex(SAFE_CLIENT_ID_RE).optional(),
  retry: z.boolean().optional(),
  showAnotherWay: z.boolean().optional(),
  beatIndex: z.number().int().min(0).max(50).optional(),
  beatId: z.string().trim().regex(SAFE_CLIENT_ID_RE).optional(),
  lessonView: z.enum(['step', 'quiz']).optional(),
  quizQuestionIndex: z.number().int().min(0).max(20).optional(),
  submissionId: z.string().trim().regex(SAFE_CLIENT_ID_RE).optional(),
  widgetEvent: WidgetActionEventSchema.optional(),
  focusItemPosition: z.number().int().min(0).max(500).optional(),
  surfaceProjections: z.array(SurfaceProjectionSchema).max(12).optional(),
  injectWidgetFault: z.enum(['retry_then_succeed', 'force_fallback']).optional(),
  exam: z.string().trim().min(1).max(64).optional(),
});

function isMissingTableError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      (err as { code?: unknown }).code === '42P01'
  );
}

function buildDegradationJsonResponse(
  status: 429 | 503,
  payload: ReturnType<typeof buildTutorDegradationPayload>,
  extraHeaders?: Record<string, string>
) {
  const headers: Record<string, string> = {
    ...(extraHeaders ?? {}),
  };
  if (payload.retryAfterSeconds !== null && payload.retryAfterSeconds > 0) {
    headers['Retry-After'] = String(payload.retryAfterSeconds);
  }
  return NextResponse.json(payload, { status, headers });
}

function isPreOutputControlChunk(chunk: UIMessageChunk): boolean {
  const type = (chunk as { type?: string }).type ?? '';
  return type === 'start' || type === 'start-step' || type === 'finish-step';
}

function isErrorChunk(chunk: UIMessageChunk): boolean {
  return (chunk as { type?: string }).type === 'error';
}

function isFirstVisibleWordChunk(chunk: UIMessageChunk): boolean {
  if (chunk.type !== 'text-delta') return false;
  return typeof chunk.delta === 'string' && /\S/.test(chunk.delta);
}

function extractTurnStatusChunk(chunk: UIMessageChunk): DataTurnStatusPayload | null {
  const raw = chunk as { type?: string; data?: unknown };
  if (raw.type !== 'data-turn-status' || !raw.data || typeof raw.data !== 'object') {
    return null;
  }
  return raw.data as DataTurnStatusPayload;
}

async function safeRecordTelemetry(
  params: Parameters<typeof recordOperationalTelemetry>[0]
): Promise<void> {
  try {
    await recordOperationalTelemetry(params);
  } catch (err) {
    if (!isMissingTableError(err)) {
      // Never leak telemetry storage errors into learner streams
      console.warn(
        '[api/tutor] telemetry write skipped:',
        normalizeRedactedErrorClass(err)
      );
    }
  }
}

export async function POST(request: Request) {
  const requestStartMs = performance.now();
  const requestId = `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const traceId = sanitizeIncomingTraceId(request);

  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
      { status: 403 }
    );
  }

  let learner: Awaited<ReturnType<typeof resolveLearnerOrGuest>>;
  try {
    learner = await resolveLearnerOrGuest(request);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Enforce hard request body byte cap (64 KB) before JSON parsing while strictly preserving
  // HTTP status precedence: 503 pause -> 403 assessment lock -> 413/400 invalid body -> 404.
  let rawBody: unknown;
  let payloadTooLarge = false;
  let jsonParseError = false;
  const declaredContentLength = Number(request.headers.get('content-length'));
  if (
    Number.isFinite(declaredContentLength) &&
    declaredContentLength > MAX_TUTOR_REQUEST_BODY_BYTES
  ) {
    payloadTooLarge = true;
  } else {
    try {
      if (Object.prototype.hasOwnProperty.call(request, 'json')) {
        rawBody = await request.json();
        if (Buffer.byteLength(JSON.stringify(rawBody), 'utf8') > MAX_TUTOR_REQUEST_BODY_BYTES) {
          payloadTooLarge = true;
          rawBody = undefined;
        }
      } else if (request.body) {
        const bodyReader = request.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await bodyReader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            totalBytes += value.byteLength;
            if (totalBytes > MAX_TUTOR_REQUEST_BODY_BYTES) {
              payloadTooLarge = true;
              await bodyReader.cancel('Request body exceeds 64 KB cap').catch(() => {});
              break;
            }
            chunks.push(value);
          }
        } finally {
          bodyReader.releaseLock();
        }
        if (!payloadTooLarge) {
          const rawText = Buffer.concat(chunks, totalBytes).toString('utf8');
          rawBody = JSON.parse(rawText);
        }
      } else {
        const rawText = await request.text();
        if (Buffer.byteLength(rawText, 'utf8') > MAX_TUTOR_REQUEST_BODY_BYTES) {
          payloadTooLarge = true;
        } else {
          rawBody = JSON.parse(rawText);
        }
      }
    } catch {
      jsonParseError = true;
    }
  }
  const parsed = payloadTooLarge || jsonParseError ? null : TutorRequestSchema.safeParse(rawBody);
  const candidateSessionId = parsed?.success ? parsed.data.sessionId : null;

  let pool: Awaited<ReturnType<typeof getDbPool>>;
  try {
    pool = await getDbPool();
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  // Run independent pre-admission checks in ONE parallel Postgres wave (1 RTT instead of 3 serial RTTs)
  const [pauseResult, lockResult, prodSessionResult] =
    await Promise.allSettled([
      getActiveTrafficPause(pool, 'tutor'),
      assertNoActiveAssessmentLock(learner.learnerId),
      candidateSessionId
        ? getTutorSessionForLearner(candidateSessionId, learner.learnerId)
        : Promise.resolve(null),
    ]);

  // 0. Check confirmed answer-disclosure traffic-pause circuit breaker FIRST (fail closed on missing tables!)
  if (pauseResult.status === 'rejected') {
    const err = pauseResult.reason;
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  } else if (pauseResult.value.paused) {
    await safeRecordTelemetry({
      requestId,
      traceId,
      learnerId: learner.learnerId,
      mode: 'lesson',
      provider: 'introspect_limits',
      providerStatus: 'paused_traffic',
      httpStatus: 503,
      latencyMs: Math.round(performance.now() - requestStartMs),
      redactedErrorClass: 'answer_disclosure_paused',
      retryCount: 0,
      lockOutcome: 'circuit_breaker_paused',
    });
    return buildDegradationJsonResponse(
      503,
      buildTutorDegradationPayload({
        degradationMode: 'answer_disclosure_paused',
        code: 'ANSWER_DISCLOSURE_PAUSED',
        retryAfterSeconds: 60,
      }),
      { 'X-Introspect-Request-Id': requestId }
    );
  }

  // Enforce global unassisted assessment lock across all Tutor requests (ADR-0001, ADR-0005)
  if (lockResult.status === 'rejected') {
    const err = lockResult.reason;
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  const lockCheck = lockResult.value;
  if (!lockCheck.ok) {
    const rawRecord =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as Record<string, unknown>)
        : null;
    const explicitExamForLock = parsed?.success
      ? (parsed.data.exam ?? null)
      : typeof rawRecord?.exam === 'string' && rawRecord.exam.trim().length > 0
        ? rawRecord.exam.trim()
        : null;
    const sessionIdForLock =
      candidateSessionId ??
      (typeof rawRecord?.sessionId === 'string' && rawRecord.sessionId.trim().length > 0
        ? rawRecord.sessionId.trim()
        : null);
    try {
      const lockPayload = await buildRequestAssessmentLockPayload({
        learner,
        request,
        activeAttempt: lockCheck.activeAttempt,
        explicitExam: explicitExamForLock,
        sessionId: sessionIdForLock,
        db: pool,
      });
      return NextResponse.json(lockPayload, { status: 403 });
    } catch (err) {
      if (isNeonOutageError(err)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'ownership_check' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      throw err;
    }
  }

  if (payloadTooLarge) {
    return NextResponse.json(
      { error: 'Tutor request payload exceeds maximum allowed size (64 KB)', code: 'PAYLOAD_TOO_LARGE' },
      { status: 413 }
    );
  }

  if (jsonParseError) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!parsed || !parsed.success) {
    const isMessageTooLong = Boolean(
      parsed?.error.issues.some((issue) => issue.message === USER_MESSAGE_TOO_LONG_ISSUE_CODE)
    );
    if (isMessageTooLong) {
      return NextResponse.json(
        {
          error: TUTOR_MESSAGE_TOO_LONG_MESSAGE,
          code: 'MESSAGE_TOO_LONG',
        },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { error: 'Invalid tutor request payload', details: parsed?.error.flatten() },
      { status: 400 }
    );
  }

  const requestedExam =
    parsed.data.exam ?? (new URL(request.url).searchParams.get('exam')?.trim() || null);
  const parsedBody = parsed.data as TutorRequestBody;
  const body: TutorRequestBody = isTestAdaptersEnabled()
    ? parsedBody
    : { ...parsedBody, injectWidgetFault: undefined };

  // 1. Production pinned `tutor_sessions` path (ADR-0004, ADR-0005, ADR-0006)
  if (prodSessionResult.status === 'rejected') {
    const err = prodSessionResult.reason;
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }
  const prodSession = prodSessionResult.value;

  if (
    learner.isGuest &&
    (!prodSession || prodSession.sessionKind !== 'lesson' || !prodSession.lessonId)
  ) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  if (prodSession) {
    const mode: TutorQuotaMode =
      prodSession.sessionKind === 'debrief' ? 'debrief' : 'lesson';

    // Enforce exam visibility by session_kind BEFORE turn admission, progress writes, or spend reservation.
    let activePair: ActiveReleasePairDTO | null = null;
    let resolvedExamCode: ExamCode | undefined;
    let resolvedExamContext: ExamContext | undefined;
    let resolvedOpenExams: ExamContext[] | undefined;
    let resolvedSharedLessonOpenCourseCount = 0;
    let resolvedIsCourseOpen: boolean | undefined;
    let resolvedOpenLessonIds: ReadonlySet<string> | null | undefined;
    try {
      const visibilityRes = await withExamVisibilityCache(async () => {
        if (prodSession.sessionKind === 'lesson') {
          if (!prodSession.lessonId) return null;
          if (learner.isGuest) {
            const [eligibility, lessonOpenCourses] = await Promise.all([
              resolveGuestLessonEligibility({
                lessonId: prodSession.lessonId,
                requestedExam,
                db: pool,
                options: { request },
              }),
              openExamsForLesson(null, prodSession.lessonId, pool, { request }),
            ]);
            if (!eligibility.eligible) return null;
            const pair = await getReleasePairMetadata(
              pool,
              eligibility.exam.releaseId,
              eligibility.exam.namespace
            );
            return {
              activePair: pair,
              examCode: eligibility.exam.examCode,
              examContext: eligibility.exam,
              openExams: [...eligibility.openExams],
              sharedLessonOpenCourseCount: lessonOpenCourses.openCourses.length,
              isCourseOpen: true,
              openLessonIds: null as ReadonlySet<string> | null,
            };
          }
          const [examCtx, lessonOpenCourses, allOpenExams] = await Promise.all([
            requireExam(
              learner,
              { lessonId: prodSession.lessonId, exam: requestedExam },
              pool,
              { request }
            ),
            openExamsForLesson(learner, prodSession.lessonId, pool, { request }),
            openExams(learner, pool, { request }),
          ]);
          if (!examCtx) return null;
          const pair = await getReleasePairMetadata(
            pool,
            examCtx.releaseId,
            examCtx.namespace
          );
          return {
            activePair: pair,
            examCode: examCtx.examCode,
            examContext: examCtx,
            openExams: allOpenExams,
            sharedLessonOpenCourseCount: lessonOpenCourses.openCourses.length,
            isCourseOpen: true,
            openLessonIds: null as ReadonlySet<string> | null,
          };
        }

        if (prodSession.sessionKind === 'debrief') {
          if (!prodSession.attemptId) return null;
          const vis = await resolveAttemptResultsVisibilityOptions(
            pool,
            learner,
            prodSession.attemptId,
            { request }
          );
          if (!vis) return null;
          const sameExamActive = await activeReleaseForExam(
            vis.resolution.exam.examCode,
            pool,
            { request }
          );
          const pair = sameExamActive
            ? await getReleasePairMetadata(
                pool,
                sameExamActive.releaseId,
                sameExamActive.namespace
              )
            : await getReleasePairMetadata(
                pool,
                vis.resolution.exam.releaseId,
                vis.resolution.exam.namespace
              );
          return {
            activePair: pair,
            examCode: vis.resolution.exam.examCode,
            examContext: vis.resolution.exam,
            openExams: undefined as ExamContext[] | undefined,
            sharedLessonOpenCourseCount: 0,
            isCourseOpen: vis.isCourseOpen,
            openLessonIds: vis.openLessonIds,
          };
        }

        if (prodSession.sessionKind === 'recall') {
          const relRes = await pool.query<{ exam_id: string }>(
            `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
            [prodSession.pinnedContentReleaseId]
          );
          const recallExamId = relRes.rows[0]?.exam_id ?? null;
          const examCtx = recallExamId
            ? await requireExam(learner, { exam: recallExamId }, pool, { request })
            : null;
          if (!examCtx) return null;
          if (requestedExam !== null) {
            const bodyExam = await requireExam(
              learner,
              { exam: requestedExam },
              pool,
              { request }
            );
            if (!bodyExam || bodyExam.examCode !== examCtx.examCode) {
              return null;
            }
          }
          const pair = await getReleasePairMetadata(
            pool,
            examCtx.releaseId,
            examCtx.namespace
          );
          return {
            activePair: pair,
            examCode: examCtx.examCode,
            examContext: examCtx,
            openExams: undefined as ExamContext[] | undefined,
            sharedLessonOpenCourseCount: 0,
            isCourseOpen: true,
            openLessonIds: null as ReadonlySet<string> | null,
          };
        }

        return null;
      });

      if (!visibilityRes) {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }
      activePair = visibilityRes.activePair;
      resolvedExamCode = visibilityRes.examCode;
      resolvedExamContext = visibilityRes.examContext;
      resolvedOpenExams = visibilityRes.openExams;
      resolvedSharedLessonOpenCourseCount = visibilityRes.sharedLessonOpenCourseCount;
      resolvedIsCourseOpen = visibilityRes.isCourseOpen;
      resolvedOpenLessonIds = visibilityRes.openLessonIds;
    } catch (err) {
      if (isNeonOutageError(err)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'read' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      throw err;
    }
    const resolvedNamespace =
      activePair?.pineconeNamespace ?? prodSession.pinnedCorpusNamespace;

    let logicalTurnId =
      body.logicalTurnId ||
      (body.submissionId
        ? `lt_sub_${body.submissionId}`
        : `lt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`);

    // Read-only submission <-> logical_turn_id preflight BEFORE admission/quota so a 403/409/429/503
    // rejection NEVER permanently binds `submissions.logical_turn_id` before turn execution!
    if (body.submissionId) {
      try {
        const existingSub = await getProductionSubmission(prodSession.id, body.submissionId);
        if (existingSub?.logicalTurnId) {
          if (body.logicalTurnId && body.logicalTurnId !== existingSub.logicalTurnId) {
            return NextResponse.json(
              {
                error: 'Submission is already linked to a different logical Tutor turn.',
                code: 'SUBMISSION_ALREADY_LINKED',
                existingLogicalTurnId: existingSub.logicalTurnId,
              },
              { status: 409 }
            );
          }
          logicalTurnId = existingSub.logicalTurnId;
        } else {
          const dupTurnRes = await pool.query<{ submission_id: string }>(
            `SELECT submission_id
               FROM submissions
              WHERE session_id = $1 AND logical_turn_id = $2
              LIMIT 1`,
            [prodSession.id, logicalTurnId]
          );
          if (
            dupTurnRes.rows.length > 0 &&
            dupTurnRes.rows[0].submission_id !== body.submissionId
          ) {
            return NextResponse.json(
              {
                error: 'Logical turn ID is already linked to another submission.',
                code: 'LOGICAL_TURN_ALREADY_LINKED',
              },
              { status: 409 }
            );
          }
        }
      } catch (err) {
        if (isNeonOutageError(err)) {
          return NextResponse.json(
            buildNeonOutagePayload({ operation: 'read' }),
            { status: 503, headers: { 'Retry-After': '15' } }
          );
        }
        throw err;
      }
    }

    let initialUserMessageJson: string | null = null;
    if (Array.isArray(body.messages)) {
      for (let i = body.messages.length - 1; i >= 0; i--) {
        const candidate = body.messages[i];
        if (candidate && candidate.role === 'user') {
          const sanitized = sanitizeMessageForPersistence(candidate);
          if (sanitized) {
            initialUserMessageJson = JSON.stringify({
              ...sanitized,
              id: `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
            });
          }
          break;
        }
      }
    }

    let admission: Awaited<ReturnType<typeof admitTutorTurn>>;
    try {
      admission = await admitTutorTurn({
        sessionId: prodSession.id,
        learnerId: learner.learnerId,
        logicalTurnId,
        resolvedNamespace,
        examId: resolvedExamCode ?? null,
        submissionId: body.submissionId ?? null,
        showAnotherWay: Boolean(body.showAnotherWay),
        userMessageJson: initialUserMessageJson,
        allowIncompleteRetry: Boolean(body.retry),
        beatIndex: body.beatIndex ?? null,
        beatId: body.beatId ?? null,
        lessonView: body.lessonView ?? null,
      });
    } catch (err) {
      if (isNeonOutageError(err)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'mutation' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      throw err;
    }

    if (!admission.admitted) {
      if (admission.reason === 'ASSESSMENT_LOCK_ACTIVE') {
        await safeRecordTelemetry({
          requestId,
          traceId,
          learnerId: learner.learnerId,
          mode,
          provider: 'introspect_limits',
          providerStatus: 'locked',
          httpStatus: 403,
          latencyMs: Math.round(performance.now() - requestStartMs),
          redactedErrorClass: 'assessment_lock_active',
          retryCount: 0,
          lockOutcome: 'assessment_lock_active',
        });
        try {
          const lockPayload = await buildRequestAssessmentLockPayload({
            learner,
            request,
            activeAttempt: admission.activeAttempt,
            explicitExam: requestedExam,
            sessionId: prodSession.id,
            knownTargetExamCode: resolvedExamCode ?? null,
            knownOpenCourseCount: resolvedOpenExams?.length ?? null,
            db: pool,
          });
          return NextResponse.json(lockPayload, { status: 403 });
        } catch (err) {
          if (isNeonOutageError(err)) {
            return NextResponse.json(
              buildNeonOutagePayload({ operation: 'ownership_check' }),
              { status: 503, headers: { 'Retry-After': '15' } }
            );
          }
          throw err;
        }
      }
      if (admission.reason === 'LOGICAL_TURN_ALREADY_COMPLETED') {
        return NextResponse.json(
          {
            ok: true,
            idempotentReplay: true,
            code: admission.reason,
            turn: admission.existingTurn,
          },
          { status: 200 }
        );
      }
      if (admission.reason === 'LOGICAL_TURN_ALREADY_USED') {
        await safeRecordTelemetry({
          requestId,
          traceId,
          learnerId: learner.learnerId,
          mode,
          provider: 'introspect_limits',
          providerStatus: 'locked',
          httpStatus: 409,
          latencyMs: Math.round(performance.now() - requestStartMs),
          redactedErrorClass: 'logical_turn_already_used',
          retryCount: 0,
          lockOutcome: 'logical_turn_already_used',
        });
        return NextResponse.json(
          {
            error: 'This logical turn ID has already been used and cannot be reused.',
            code: 'LOGICAL_TURN_ALREADY_USED',
            existingTurnId: admission.existingTurn.id,
          },
          { status: 409 }
        );
      }
      await safeRecordTelemetry({
        requestId,
        traceId,
        learnerId: learner.learnerId,
        mode,
        provider: 'introspect_limits',
        providerStatus: 'locked',
        httpStatus: 409,
        latencyMs: Math.round(performance.now() - requestStartMs),
        redactedErrorClass: 'turn_lock_conflict',
        retryCount: 0,
        lockOutcome: 'turn_lock_conflict',
      });
      return NextResponse.json(
        {
          error: 'A tutor turn is already in progress for this learner.',
          code: 'TURN_LOCK_CONFLICT',
          runningTurnId: admission.existingTurn.id,
        },
        { status: 409 }
      );
    }

    const turn = admission.turn;

    // Register turnAbort IMMEDIATELY after admitTutorTurn so /api/tutor/stop and
    // stop_tutor_and_start can abort this turn even before budget reservation or preloading!
    const turnAbort = new AbortController();
    registerActiveTurnAbort(turn.id, turnAbort, prodSession.id);

    // Another request may have moved the session to a new release or step before this turn was
    // admitted. A running turn blocks release migration, so this read stays true for the turn.
    let turnSession: Awaited<ReturnType<typeof getTutorSessionForLearner>> = null;
    let turnSessionError: unknown = null;
    try {
      turnSession = await getTutorSessionForLearner(prodSession.id, learner.learnerId);
    } catch (err) {
      turnSessionError = err;
    }
    if (!turnSession) {
      unregisterActiveTurnAbort(turn.id);
      await finalizeTutorTurnFenced({
        turnId: turn.id,
        sessionId: prodSession.id,
        learnerId: learner.learnerId,
        logicalTurnId: turn.logicalTurnId,
        expectedGeneration: turn.generation,
        status: 'failed',
        finishReason: 'session_load_failed',
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        userMessageText: null,
        assistantMessageText: null,
      }).catch(() => {});
      if (isNeonOutageError(turnSessionError)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'read' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      if (turnSessionError) throw turnSessionError;
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    // Bump exam-scoped Lesson recency (and promote not_started -> in_progress) on non-guest lesson Tutor turns (#184/#188/#208).
    if (
      prodSession.sessionKind === 'lesson' &&
      prodSession.lessonId &&
      !learner.isGuest
    ) {
      const pool = await getDbPool();
      await touchLessonWorkedForExam(pool, {
        learnerId: learner.learnerId,
        lessonId: prodSession.lessonId,
        examCode: resolvedExamCode ?? examOfId(prodSession.lessonId),
        now: getServerClock().now(),
      });
    }

    const effectiveLessonView =
      turnSession.sessionKind === 'lesson'
        ? (body.lessonView ?? turn.lessonView ?? turnSession.lessonView ?? 'step')
        : 'step';
    const isLessonStepView =
      turnSession.sessionKind === 'lesson' && effectiveLessonView === 'step';
    const inheritedShowAnotherWay =
      'showAnotherWay' in turn &&
      Boolean((turn as { showAnotherWay?: unknown }).showAnotherWay);
    const effectiveShowAnotherWay =
      isLessonStepView && Boolean(body.showAnotherWay || inheritedShowAnotherWay);
    const turnKind: TutorTurnKind =
      prodSession.sessionKind === 'debrief'
        ? 'debrief'
        : effectiveShowAnotherWay
          ? 'show_another_way'
          : 'lesson_chat';
    const effectiveRequestBody: TutorRequestBody = {
      ...body,
      showAnotherWay: effectiveShowAnotherWay || undefined,
    };

    // 2. Atomic rolling quota & pre-spend cash/token reservation BEFORE provider attempt
    //    (fail closed on missing tables; verify turn fencing & assessment lock inside the lock!)
    let activeReservationId: string | null = null;
    let usageHeaders: Record<string, string> = {};
    try {
      const budgetRes = await reserveTutorAttemptBudget({
        learnerId: learner.learnerId,
        mode,
        sessionId: prodSession.id,
        turnId: turn.id,
        expectedTurnGeneration: turn.generation,
        logicalTurnId: turn.logicalTurnId,
        attemptNumber: 1,
        isRetryAttempt: false,
        ...computeTutorTurnReservation(resolveTutorTurnPolicy(turnKind)),
        pool,
      });

      if (!budgetRes.allowed) {
        unregisterActiveTurnAbort(turn.id);
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId: prodSession.id,
          learnerId: learner.learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: budgetRes.reason.toLowerCase(),
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        }).catch(() => {});

        const httpStatus = quotaRejectionToHttpStatus(budgetRes.reason);
        await safeRecordTelemetry({
          requestId,
          traceId,
          learnerId: learner.learnerId,
          mode,
          provider: 'introspect_limits',
          providerStatus:
            budgetRes.reason === 'ASSESSMENT_LOCK_ACTIVE' || budgetRes.reason === 'TURN_FENCED'
              ? 'locked'
              : 'quota_rejected',
          httpStatus,
          latencyMs: Math.round(performance.now() - requestStartMs),
          redactedErrorClass: budgetRes.reason.toLowerCase(),
          retryCount: 0,
          lockOutcome: budgetRes.reason.toLowerCase(),
        });

        if (budgetRes.reason === 'ASSESSMENT_LOCK_ACTIVE' && budgetRes.activeAttempt) {
          const lockPayload = await buildRequestAssessmentLockPayload({
            learner,
            request,
            activeAttempt: budgetRes.activeAttempt,
            explicitExam: requestedExam,
            sessionId: prodSession.id,
            knownTargetExamCode: resolvedExamCode ?? null,
            knownOpenCourseCount: resolvedOpenExams?.length ?? null,
            db: pool,
          });
          return NextResponse.json(lockPayload, { status: 403 });
        }

        if (budgetRes.reason === 'TURN_FENCED') {
          return NextResponse.json(
            {
              error: budgetRes.message,
              code: 'TURN_FENCED',
            },
            { status: 409 }
          );
        }

        if (budgetRes.reason === 'IN_FLIGHT_TURN_EXCEEDED') {
          return NextResponse.json(
            {
              error: 'A tutor turn is already in progress for this learner.',
              code: 'TURN_LOCK_CONFLICT',
            },
            { status: 409 }
          );
        }

        return buildDegradationJsonResponse(
          httpStatus === 503 ? 503 : 429,
          buildTutorDegradationPayload({
            degradationMode: quotaReasonToDegradationMode(budgetRes.reason),
            code: budgetRes.reason,
            retryAfterSeconds: budgetRes.retryAfterSeconds,
            retryAt: budgetRes.retryAt,
            message: budgetRes.message,
          }),
          {
            'X-Introspect-Request-Id': requestId,
            ...tutorUsageHeaders(
              learner.isGuest
                ? null
                : await getLearnerTutorUsage(learner.learnerId, { pool }).catch(() => null)
            ),
          }
        );
      }

      activeReservationId = budgetRes.reservation.id;
      usageHeaders = tutorUsageHeaders(
        learner.isGuest
          ? null
          : {
              used: budgetRes.snapshot.learnerLogicalTurnsIn24h,
              limit: resolveTutorQuotaConfig().maxLogicalTurnsPer24h,
              nextChangeInSeconds: null,
            }
      );
    } catch (err) {
      unregisterActiveTurnAbort(turn.id);
      await finalizeTutorTurnFenced({
        turnId: turn.id,
        sessionId: prodSession.id,
        learnerId: learner.learnerId,
        logicalTurnId: turn.logicalTurnId,
        expectedGeneration: turn.generation,
        status: 'failed',
        finishReason: 'reservation_error',
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        userMessageText: null,
        assistantMessageText: null,
      }).catch(() => {});

      if (isNeonOutageError(err)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'mutation' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      throw err;
    }

    // If explicitly stopped in-process during budget reservation, release immediately without calling LithosAI.
    // Client browser disconnects (reloads/navigation) do NOT abort the turn — it finishes in the background (#146).
    if (turnAbort.signal.aborted) {
      unregisterActiveTurnAbort(turn.id);
      if (activeReservationId) {
        await settleSpendReservation({
          reservationId: activeReservationId,
          outcome: { status: 'released' },
          pool,
        }).catch(() => {});
      }
      await finalizeTutorTurnFenced({
        turnId: turn.id,
        sessionId: prodSession.id,
        learnerId: learner.learnerId,
        logicalTurnId: turn.logicalTurnId,
        expectedGeneration: turn.generation,
        status: 'stopped',
        finishReason: 'stopped',
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        userMessageText: null,
        assistantMessageText: null,
      }).catch(() => {});
      return NextResponse.json(
        { error: 'This Tutor turn was stopped before execution.', code: 'TURN_FENCED' },
        { status: 409 }
      );
    }

    // Commit 1-to-1 submission <-> logical_turn_id link ONLY AFTER admission + budget succeeded!
    if (body.submissionId) {
      let linkConflict: {
        reason: 'SUBMISSION_ALREADY_LINKED' | 'LOGICAL_TURN_ALREADY_LINKED';
        existingLogicalTurnId?: string;
      } | null = null;
      try {
        const linkRes = await linkSubmissionToLogicalTurn({
          sessionId: prodSession.id,
          submissionId: body.submissionId,
          logicalTurnId: turn.logicalTurnId,
        });
        if (!linkRes.ok) {
          linkConflict = {
            reason: linkRes.reason,
            existingLogicalTurnId: linkRes.existingLogicalTurnId,
          };
        }
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          linkConflict = { reason: 'LOGICAL_TURN_ALREADY_LINKED' };
        } else {
          unregisterActiveTurnAbort(turn.id);
          if (activeReservationId) {
            await settleSpendReservation({
              reservationId: activeReservationId,
              outcome: { status: 'released' },
              pool,
            }).catch(() => {});
          }
          await finalizeTutorTurnFenced({
            turnId: turn.id,
            sessionId: prodSession.id,
            learnerId: learner.learnerId,
            logicalTurnId: turn.logicalTurnId,
            expectedGeneration: turn.generation,
            status: 'failed',
            finishReason: 'submission_link_error',
            inputTokens: null,
            completionTokens: null,
            cachedTokens: null,
            userMessageText: null,
            assistantMessageText: null,
          }).catch(() => {});
          if (isNeonOutageError(err)) {
            return NextResponse.json(
              buildNeonOutagePayload({ operation: 'mutation' }),
              { status: 503, headers: { 'Retry-After': '15' } }
            );
          }
          throw err;
        }
      }

      if (linkConflict) {
        unregisterActiveTurnAbort(turn.id);
        if (activeReservationId) {
          await settleSpendReservation({
            reservationId: activeReservationId,
            outcome: { status: 'released' },
            pool,
          }).catch(() => {});
        }
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId: prodSession.id,
          learnerId: learner.learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: 'submission_link_conflict',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        }).catch(() => {});
        return NextResponse.json(
          {
            error:
              linkConflict.reason === 'SUBMISSION_ALREADY_LINKED'
                ? 'Submission is already linked to another logical Tutor turn.'
                : 'Logical turn ID is already linked to another submission.',
            code: linkConflict.reason,
            ...(linkConflict.existingLogicalTurnId
              ? { existingLogicalTurnId: linkConflict.existingLogicalTurnId }
              : {}),
          },
          { status: 409 }
        );
      }
    }

    // 3. Prepare per-turn runtime context with atomic pre-output retry budget reservation
    const turnCtx: TutorTurnRuntimeContext = createTutorTurnRuntimeContext({
      requestId,
      traceId,
      startedAtMs: getServerClock().nowMs(),
      reserveRetryBudget: async (retryInfo) => {
        if (!activeReservationId) {
          return { allowed: false, reason: 'NO_ACTIVE_RESERVATION' };
        }
        const prevOutcome =
          retryInfo.errorClass === 'http_429' || retryInfo.errorClass === 'http_5xx'
            ? 'released'
            : 'ceiling_retained';
        const nextBudget = await reserveTutorAttemptBudget({
          learnerId: learner.learnerId,
          mode,
          sessionId: prodSession.id,
          turnId: turn.id,
          expectedTurnGeneration: turn.generation,
          logicalTurnId: turn.logicalTurnId,
          attemptNumber: retryInfo.attemptNumber,
          isRetryAttempt: true,
          releasePreviousReservationId: activeReservationId,
          previousReservationOutcome: prevOutcome,
          ...computeTutorTurnReservation(
            resolveTutorTurnPolicy(turnCtx.effectiveTurnKind ?? turnKind)
          ),
          pool,
        });
        if (!nextBudget.allowed) {
          return { allowed: false, reason: nextBudget.reason };
        }
        activeReservationId = nextBudget.reservation.id;
        return { allowed: true, reservationId: nextBudget.reservation.id };
      },
      raiseReservation: async (nextTurnKind) => {
        if (!activeReservationId) return false;
        const raised = await raiseTutorReservation({
          reservationId: activeReservationId,
          learnerId: learner.learnerId,
          ...computeTutorTurnReservation(resolveTutorTurnPolicy(nextTurnKind)),
          pool,
        });
        return raised.allowed;
      },
    });

    let settledAndLogged = false;
    let observedTurnStatus: DataTurnStatusPayload | null = null;
    let observedErrorChunk = false;
    let openedActivity = false;
    let firstVisibleWordPerfMs: number | null = null;

    const observeVisibleWord = (chunk: UIMessageChunk) => {
      if (firstVisibleWordPerfMs === null && isFirstVisibleWordChunk(chunk)) {
        firstVisibleWordPerfMs = performance.now();
      }
    };

    const classifyFinalStreamTelemetry = (): {
      providerStatus: string;
      httpStatus: number | null;
      errorClass: string | null;
      abortedBeforeSend?: boolean;
    } => {
      if (turnCtx.deadlineExceeded) {
        return {
          providerStatus: 'timeout',
          httpStatus: 504,
          errorClass: 'upstream_timeout',
        };
      }
      if (observedErrorChunk || turnCtx.providerFailure || turnCtx.streamFailure) {
        return {
          providerStatus: 'error',
          httpStatus:
            turnCtx.providerFailure?.httpStatus ??
            turnCtx.streamFailure?.httpStatus ??
            turnCtx.lastHttpStatus ??
            503,
          errorClass:
            turnCtx.providerFailure?.errorClass ??
            turnCtx.streamFailure?.errorClass ??
            turnCtx.lastErrorClass ??
            'runtime_error',
        };
      }
      if (observedTurnStatus?.status === 'incomplete_empty') {
        return {
          providerStatus: 'incomplete_empty',
          httpStatus: turnCtx.lastHttpStatus ?? 200,
          errorClass: turnCtx.lastErrorClass,
        };
      }
      if (
        observedTurnStatus?.status === 'completed' ||
        observedTurnStatus?.status === 'incomplete_length'
      ) {
        return {
          providerStatus: 'ok',
          httpStatus: turnCtx.lastHttpStatus ?? 200,
          errorClass: null,
        };
      }
      if (
        !turnAbort.signal.aborted &&
        turnCtx.lastHttpStatus !== null &&
        turnCtx.lastHttpStatus >= 400
      ) {
        return {
          providerStatus: 'error',
          httpStatus: turnCtx.lastHttpStatus,
          errorClass: turnCtx.lastErrorClass ?? `http_${turnCtx.lastHttpStatus}`,
        };
      }
      return {
        providerStatus: 'stopped',
        httpStatus: turnCtx.lastHttpStatus ?? 200,
        errorClass: null,
        abortedBeforeSend: !turnCtx.currentAttemptDispatched,
      };
    };

    const settleReservationWithRetry = async (
      reservationId: string,
      outcome: Parameters<typeof settleSpendReservation>[0]['outcome']
    ) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await settleSpendReservation({ reservationId, outcome, pool });
          return;
        } catch {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 50));
          }
        }
      }
    };

    // A stalled database must not hold the learner's stream open. Settlement keeps running in the
    // background, and the orphan reconcile covers a reservation that never settles.
    const settleReservationBounded = async (
      ...args: Parameters<typeof settleReservationWithRetry>
    ) => {
      const settling = settleReservationWithRetry(...args);
      if (process.env.VERCEL) waitUntil(settling);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SETTLE_STREAM_WAIT_MS);
      });
      await Promise.race([settling, timedOut]);
      clearTimeout(timer);
    };

    let resolveTurnSettled!: () => void;
    const turnSettledPromise = new Promise<void>((resolve) => {
      resolveTurnSettled = resolve;
    });
    attachActiveTurnSettledPromise(turn.id, turnSettledPromise);

    const settleAndLogOnce = async (finalState: {
      providerStatus: string;
      httpStatus: number | null;
      errorClass: string | null;
      abortedBeforeSend?: boolean;
      lockOutcome?: string;
    }) => {
      if (settledAndLogged) return;
      settledAndLogged = true;

      try {
        const hasVisibleWord = firstVisibleWordPerfMs !== null || turnCtx.hasVisibleWord;
        const verifiedUsage = getVerifiedTutorAttemptUsage(turnCtx);
        const isCompletedTurn =
          observedTurnStatus?.status === 'completed' ||
          observedTurnStatus?.status === 'incomplete_length' ||
          observedTurnStatus?.status === 'incomplete_empty';
        const isPreDispatchOrHttpError =
          finalState.abortedBeforeSend ||
          !turnCtx.currentAttemptDispatched ||
          (!turnCtx.usage.receivedSuccessfulResponse &&
            turnCtx.lastHttpStatus !== null &&
            turnCtx.lastHttpStatus >= 400);
        const isInterrupted =
          !isCompletedTurn &&
          !isPreDispatchOrHttpError &&
          (!turnCtx.providerFailure || turnCtx.usage.receivedSuccessfulResponse) &&
          (finalState.providerStatus === 'stopped' ||
            finalState.providerStatus === 'timeout' ||
            turnCtx.deadlineExceeded ||
            turnAbort.signal.aborted ||
            turnCtx.usage.receivedSuccessfulResponse);

        const usage = isPreDispatchOrHttpError
          ? null
          : verifiedUsage ?? (isInterrupted ? getInterruptedTutorAttemptUsage(turnCtx) : null);
        const inputTokens = usage?.inputTokens ?? null;
        const completionTokens = usage?.completionTokens ?? null;
        const cachedTokens = usage?.cachedTokens ?? null;
        const costMicrousd = usage
          ? computeTutorTurnCostMicrousd(getTutorAttemptUsageByResponse(turnCtx))
          : null;

        if (activeReservationId) {
          if (isPreDispatchOrHttpError) {
            await settleReservationBounded(activeReservationId, { status: 'released' });
          } else if (usage && costMicrousd !== null) {
            await settleReservationBounded(activeReservationId, {
              status: 'settled',
              actualCompletionTokens: usage.completionTokens,
              actualCostMicrousd: costMicrousd,
              countsForGuestLimit: hasVisibleWord,
            });
          } else {
            // Provider/stream terminated with UNKNOWN usage -> retain full reservation ceiling!
            await settleReservationBounded(activeReservationId, {
              status: 'ceiling_retained',
              countsForGuestLimit: hasVisibleWord,
            });
          }
        }

        const latencyMs = Math.max(0, Math.round(performance.now() - requestStartMs));
        const ttftMs =
          firstVisibleWordPerfMs !== null
            ? Math.min(latencyMs, Math.max(0, Math.round(firstVisibleWordPerfMs - requestStartMs)))
            : observedTurnStatus?.ttftMs !== undefined && observedTurnStatus.ttftMs !== null
              ? Math.min(latencyMs, Math.max(0, Math.round(observedTurnStatus.ttftMs)))
              : null;

        const recordAndEvaluateAlerts = async () => {
          await safeRecordTelemetry({
            requestId,
            traceId: turnCtx.lastTraceresponse || traceId,
            learnerId: learner.learnerId,
            // A Debrief turn counts as extra practice once it has opened an activity.
            mode: mode === 'debrief' && openedActivity ? 'drill' : mode,
            provider: 'lithosai',
            providerStatus: finalState.providerStatus,
            httpStatus: finalState.httpStatus ?? turnCtx.lastHttpStatus,
            ttftMs,
            latencyMs,
            inputTokens,
            completionTokens,
            cachedTokens,
            costMicrousd,
            redactedErrorClass: finalState.errorClass ?? turnCtx.lastErrorClass,
            retryCount: turnCtx.retriesAttempted,
            lockOutcome: finalState.lockOutcome ?? 'admitted',
          });

          await Promise.all([
            evaluateTutorFailureRateAlert({ pool }).catch(() => {}),
            finalState.providerStatus === 'error' ||
            finalState.providerStatus === 'unavailable' ||
            finalState.providerStatus === 'timeout'
              ? evaluateDependencyOutageAlert({ provider: 'lithosai', pool }).catch(() => {})
              : Promise.resolve(),
          ]);
        };

        // On Vercel production/preview, offload non-blocking telemetry & alert queries off the
        // SSE stream-close critical path via `waitUntil`; locally & in Vitest await deterministically.
        if (process.env.VERCEL) {
          waitUntil(recordAndEvaluateAlerts());
        } else {
          await recordAndEvaluateAlerts();
        }
      } finally {
        resolveTurnSettled();
      }
    };

    let reader: ReadableStreamDefaultReader<UIMessageChunk> | null = null;
    const peekAbortWaiter: { detach: (() => void) | null } = { detach: null };

    try {
      // Do NOT bind abortSignal to request.signal: reloads/navigations detach the HTTP stream
      // while the server finishes & persists the reply in the background (#146).
      const rawStream = await runWithTutorTurnContext(turnCtx, () =>
        runProductionTutorTurn({
          sessionId: prodSession.id,
          learnerId: learner.learnerId,
          turn,
          turnKind,
          requestBody: effectiveRequestBody,
          turnAbort,
          requestStartMs,
          existingSession: turnSession,
          activeReleasePair: activePair,
          examCode: resolvedExamCode,
          examContext: resolvedExamContext,
          openExams: resolvedOpenExams,
          sharedLessonOpenCourseCount: resolvedSharedLessonOpenCourseCount,
          isCourseOpen: resolvedIsCourseOpen,
          openLessonIds: resolvedOpenLessonIds,
        })
      );

      // Peek pre-output control chunks so an upstream LithosAI outage before first public
      // output returns a clean HTTP 503 degradation JSON instead of a 200 broken stream.
      // If the browser disconnects during thinking/peeking, detach and drain in the background.
      reader = rawStream.getReader();
      const bufferedChunks: UIMessageChunk[] = [];
      let streamDone = false;
      let clientDetachedDuringPeek = false;
      let pendingPeekRead: Promise<ReadableStreamReadResult<UIMessageChunk>> | null = null;

      const observeStreamChunk = (chunk: UIMessageChunk, markPublicOutput: boolean) => {
        observeVisibleWord(chunk);
        openedActivity ||= chunk.type === 'data-a2ui';
        const statusChunk = extractTurnStatusChunk(chunk);
        if (statusChunk) {
          observedTurnStatus = statusChunk;
        }
        if (isErrorChunk(chunk)) {
          observedErrorChunk = true;
        }
        if (
          markPublicOutput &&
          ((chunk as { type?: string }).type === 'text-delta' ||
            (chunk as { type?: string }).type === 'data-a2ui')
        ) {
          turnCtx.hasPublicOutput = true;
        }
      };

      const requestAbortPromise: Promise<'client_aborted'> = request.signal.aborted
        ? Promise.resolve('client_aborted')
        : new Promise<'client_aborted'>((resolve) => {
            const onAbort = () => resolve('client_aborted');
            request.signal.addEventListener('abort', onAbort, { once: true });
            peekAbortWaiter.detach = () => request.signal.removeEventListener('abort', onAbort);
          });

      while (true) {
        pendingPeekRead = reader.read();
        const raced = await Promise.race([
          pendingPeekRead.then((res) => ({ kind: 'read' as const, res })),
          requestAbortPromise.then(() => ({ kind: 'client_aborted' as const })),
        ]);
        if (raced.kind === 'client_aborted') {
          clientDetachedDuringPeek = true;
          break;
        }
        pendingPeekRead = null;
        const { done, value } = raced.res;
        if (done) {
          streamDone = true;
          break;
        }
        observeStreamChunk(value, false);
        if (
          isErrorChunk(value) &&
          (turnCtx.providerFailure || turnCtx.deadlineExceeded) &&
          !turnCtx.hasPublicOutput
        ) {
          peekAbortWaiter.detach?.();
          peekAbortWaiter.detach = null;
          const isTimeout = turnCtx.deadlineExceeded;
          const failureClass = isTimeout
            ? 'upstream_timeout'
            : turnCtx.providerFailure!.errorClass;
          await finalizeTutorTurnFenced({
            turnId: turn.id,
            sessionId: prodSession.id,
            learnerId: learner.learnerId,
            logicalTurnId: turn.logicalTurnId,
            expectedGeneration: turn.generation,
            status: 'failed',
            finishReason: isTimeout ? 'deadline_exceeded' : failureClass,
            inputTokens: null,
            completionTokens: null,
            cachedTokens: null,
            userMessageText: null,
            assistantMessageText: null,
          }).catch(() => {});
          await reader.cancel().catch(() => {});

          await settleAndLogOnce({
            providerStatus: isTimeout ? 'timeout' : 'unavailable',
            httpStatus: isTimeout ? 504 : (turnCtx.providerFailure?.httpStatus ?? 503),
            errorClass: failureClass,
          });

          return buildDegradationJsonResponse(
            503,
            buildTutorDegradationPayload({
              degradationMode: 'lithosai_unavailable',
              code: 'LITHOSAI_UNAVAILABLE',
              retryAfterSeconds: turnCtx.providerFailure?.retryAfterSeconds ?? 15,
            }),
            {
              'X-Introspect-Request-Id': requestId,
              'X-Introspect-Turn-Id': turn.id,
            }
          );
        }

        bufferedChunks.push(value);
        if (!isPreOutputControlChunk(value)) {
          break;
        }
      }

      peekAbortWaiter.detach?.();
      peekAbortWaiter.detach = null;

      // Client disconnected during pre-output thinking/peeking: keep draining in the background
      // so the reply finishes & saves cleanly unless explicitly stopped (#146).
      if (clientDetachedDuringPeek) {
        const activeReader = reader;
        const firstPending = pendingPeekRead;
        const detachedDrainPromise = (async () => {
          try {
            let nextResult = firstPending ? await firstPending : await activeReader.read();
            while (!nextResult.done) {
              observeStreamChunk(nextResult.value, true);
              nextResult = await activeReader.read();
            }
            await settleAndLogOnce(classifyFinalStreamTelemetry());
          } catch (err) {
            await settleAndLogOnce({
              providerStatus: turnCtx.deadlineExceeded ? 'timeout' : 'error',
              httpStatus: turnCtx.deadlineExceeded ? 504 : (turnCtx.lastHttpStatus ?? 503),
              errorClass: turnCtx.deadlineExceeded
                ? 'upstream_timeout'
                : normalizeRedactedErrorClass(err),
            });
          }
        })();
        if (process.env.VERCEL) {
          waitUntil(detachedDrainPromise);
        } else {
          void detachedDrainPromise;
        }
        // Allow already-ended or fast-finishing streams to settle before returning 204.
        await Promise.race([
          detachedDrainPromise.catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 500)),
        ]);
        return new Response(null, { status: 204 });
      }

      if (streamDone && (turnCtx.providerFailure || turnCtx.deadlineExceeded) && !turnCtx.hasPublicOutput) {
        const isTimeout = turnCtx.deadlineExceeded;
        const failureClass = isTimeout
          ? 'upstream_timeout'
          : turnCtx.providerFailure!.errorClass;
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId: prodSession.id,
          learnerId: learner.learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: isTimeout ? 'deadline_exceeded' : failureClass,
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        }).catch(() => {});
        await settleAndLogOnce({
          providerStatus: isTimeout ? 'timeout' : 'unavailable',
          httpStatus: isTimeout ? 504 : (turnCtx.providerFailure?.httpStatus ?? 503),
          errorClass: failureClass,
        });
        return buildDegradationJsonResponse(
          503,
          buildTutorDegradationPayload({
            degradationMode: 'lithosai_unavailable',
            code: 'LITHOSAI_UNAVAILABLE',
            retryAfterSeconds: turnCtx.providerFailure?.retryAfterSeconds ?? 15,
          }),
          {
            'X-Introspect-Request-Id': requestId,
            'X-Introspect-Turn-Id': turn.id,
          }
        );
      }

      // If the upstream stream already finished during the peek loop, settle synchronously
      // BEFORE returning the ReadableStream so backpressure/unread streams cannot drop settlement!
      let wrappedStream: ReadableStream<UIMessageChunk>;
      if (streamDone) {
        await settleAndLogOnce(classifyFinalStreamTelemetry());
        let bufferIdx = 0;
        wrappedStream = new ReadableStream<UIMessageChunk>({
          pull(controller) {
            if (bufferIdx < bufferedChunks.length) {
              controller.enqueue(bufferedChunks[bufferIdx++]);
            }
            if (bufferIdx >= bufferedChunks.length) {
              controller.close();
            }
          },
        });
      } else {
        // Detached background pump: forwards chunks while client is connected and keeps draining
        // to completion & DB commit if the browser reloads, navigates away, or closes the tab (#146).
        const activeReader = reader;
        const pendingForClient: UIMessageChunk[] = [...bufferedChunks];
        const clientSink: {
          controller: ReadableStreamDefaultController<UIMessageChunk> | null;
        } = { controller: null };
        let clientDisconnected = request.signal.aborted;
        let pumpDone = false;
        let pumpError: unknown = null;

        const onClientDisconnect = () => {
          clientDisconnected = true;
          clientSink.controller = null;
          pendingForClient.length = 0;
        };
        if (!clientDisconnected) {
          request.signal.addEventListener('abort', onClientDisconnect, { once: true });
        }

        const deliverChunkToClient = (chunk: UIMessageChunk) => {
          if (clientDisconnected) return;
          if (clientSink.controller) {
            try {
              clientSink.controller.enqueue(chunk);
            } catch {
              clientDisconnected = true;
              clientSink.controller = null;
            }
          } else {
            pendingForClient.push(chunk);
          }
        };

        const pumpPromise = (async () => {
          try {
            while (true) {
              const { done, value } = await activeReader.read();
              if (done) {
                streamDone = true;
                break;
              }
              observeStreamChunk(value, true);
              deliverChunkToClient(value);
            }
            await settleAndLogOnce(classifyFinalStreamTelemetry());
          } catch (err) {
            pumpError = err;
            await settleAndLogOnce({
              providerStatus: turnCtx.deadlineExceeded ? 'timeout' : 'error',
              httpStatus: turnCtx.deadlineExceeded ? 504 : (turnCtx.lastHttpStatus ?? 503),
              errorClass: turnCtx.deadlineExceeded
                ? 'upstream_timeout'
                : normalizeRedactedErrorClass(err),
            });
          } finally {
            pumpDone = true;
            request.signal.removeEventListener('abort', onClientDisconnect);
            const activeCtrl = clientSink.controller;
            if (!clientDisconnected && activeCtrl) {
              try {
                if (pumpError) {
                  activeCtrl.error(pumpError);
                } else {
                  activeCtrl.close();
                }
              } catch {
                // Already closed
              } finally {
                clientSink.controller = null;
              }
            }
          }
        })();

        if (process.env.VERCEL) {
          waitUntil(pumpPromise);
        } else {
          void pumpPromise;
        }

        wrappedStream = new ReadableStream<UIMessageChunk>({
          start(controller) {
            if (clientDisconnected) {
              try {
                controller.close();
              } catch {
                // ignore
              }
              return;
            }
            while (pendingForClient.length > 0) {
              controller.enqueue(pendingForClient.shift()!);
            }
            if (pumpDone) {
              if (pumpError) {
                controller.error(pumpError);
              } else {
                controller.close();
              }
              return;
            }
            clientSink.controller = controller;
          },
          cancel() {
            clientDisconnected = true;
            clientSink.controller = null;
            pendingForClient.length = 0;
            request.signal.removeEventListener('abort', onClientDisconnect);
          },
        });
      }

      // Measure real non-model server preparation up to the first outbound provider
      // dispatch so pre-output stream peeking (for clean 503 outage responses) does
      // not count upstream LithosAI network/reasoning wait or retry backoff (#39/#49).
      const serverOverheadEndMs =
        turnCtx.firstProviderDispatchPerfMs ?? performance.now();
      const serverOverheadMs = Math.max(
        0,
        Math.round(serverOverheadEndMs - requestStartMs)
      );

      const effectivePolicy = resolveTutorTurnPolicy(turnCtx.effectiveTurnKind ?? turnKind);

      return createUIMessageStreamResponse({
        stream: wrappedStream,
        headers: {
          'X-Introspect-Request-Id': requestId,
          'X-Introspect-Turn-Id': turn.id,
          'X-Introspect-Logical-Turn-Id': turn.logicalTurnId,
          'X-Introspect-Turn-Generation': String(turn.generation),
          ...(turnCtx.anchorSeq !== null
            ? { 'X-Introspect-Anchor-Seq': String(turnCtx.anchorSeq) }
            : {}),
          'X-Introspect-Model': effectivePolicy.modelId,
          'X-Introspect-Reasoning-Effort': effectivePolicy.reasoningEffort,
          'X-Introspect-Tool-Choice': LITHOSAI_TOOL_CHOICE,
          'X-Introspect-Server-Overhead-Ms': String(serverOverheadMs),
          'X-Introspect-Region': process.env.VERCEL_REGION || 'local',
          ...usageHeaders,
        },
      });
    } catch (err) {
      peekAbortWaiter.detach?.();
      peekAbortWaiter.detach = null;
      if (!turnAbort.signal.aborted) {
        turnAbort.abort();
      }
      unregisterActiveTurnAbort(turn.id);
      console.error(
        '[api/tutor] production turn setup error:',
        normalizeRedactedErrorClass(err)
      );
      const isTimeout = turnCtx.deadlineExceeded;
      const failureClass = isTimeout
        ? 'deadline_exceeded'
        : (turnCtx.providerFailure?.errorClass ?? 'setup_error');
      await finalizeTutorTurnFenced({
        turnId: turn.id,
        sessionId: prodSession.id,
        learnerId: learner.learnerId,
        logicalTurnId: turn.logicalTurnId,
        expectedGeneration: turn.generation,
        status: 'failed',
        finishReason: failureClass,
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        userMessageText: null,
        assistantMessageText: null,
      }).catch(() => {});
      if (reader) {
        await reader.cancel('Tutor route error').catch(() => {});
      }

      await settleAndLogOnce({
        providerStatus: turnCtx.deadlineExceeded ? 'timeout' : 'error',
        httpStatus: turnCtx.deadlineExceeded ? 504 : (turnCtx.providerFailure?.httpStatus ?? 503),
        errorClass: turnCtx.deadlineExceeded
          ? 'upstream_timeout'
          : normalizeRedactedErrorClass(err),
        abortedBeforeSend: !turnCtx.currentAttemptDispatched,
      });

      if (isNeonOutageError(err)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'mutation' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }

      if (turnCtx.providerFailure || turnCtx.deadlineExceeded) {
        return buildDegradationJsonResponse(
          503,
          buildTutorDegradationPayload({
            degradationMode: 'lithosai_unavailable',
            code: 'LITHOSAI_UNAVAILABLE',
            retryAfterSeconds: turnCtx.providerFailure?.retryAfterSeconds ?? 15,
          }),
          { 'X-Introspect-Request-Id': requestId }
        );
      }

      return NextResponse.json(
        { error: 'Failed to start tutor turn' },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({ error: 'Session not found' }, { status: 404 });
}
