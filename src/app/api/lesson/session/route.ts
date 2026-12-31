import { NextResponse } from 'next/server';
import {
  createGuestLearnerWithIpLimit,
  getGuestTutorUsage,
  resolveGuestLearner,
  resolveGuestLessonEligibility,
} from '@/lib/auth/guest';
import { hasBearerAuth, verifySameOrigin } from '@/lib/auth/security';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { resolveTutorQuotaConfig } from '@/lib/limits/quotas';
import {
  openExams,
  requireExam,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import { getReleasePairMetadata } from '@/lib/content/projections';
import { getDbPool } from '@/lib/db/pool';
import { getTutorSessionForLearner } from '@/lib/db/tutor-sessions';
import {
  buildProductionSessionStateResponse,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { getLearnerTutorUsage } from '@/lib/limits/spend';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

function hasAnyBearerAuthHeader(request: Request): boolean {
  if (hasBearerAuth(request)) return true;
  const rawAuth = request.headers.get('authorization')?.trim();
  return Boolean(rawAuth && /^Bearer(?:\s|$)/i.test(rawAuth));
}

async function handleLessonSession(
  request: Request,
  options: { allowGuestMint: boolean; methodLabel: 'GET' | 'POST' }
) {
  try {
    const url = new URL(request.url);
    let requestedSessionId = url.searchParams.get('sessionId')?.trim() || null;
    let requestedLessonId = url.searchParams.get('lessonId')?.trim() || null;
    let requestedExam = url.searchParams.get('exam')?.trim() || null;
    const requestedBeatId = url.searchParams.get('beatId')?.trim() || null;
    const rawFrom = url.searchParams.get('from')?.trim();
    const fromQuestions = rawFrom === 'questions';
    const fromLookup = rawFrom === 'lookup';
    const rawBeatIndex = url.searchParams.get('beatIndex')?.trim() || null;
    const parsedBeatIndex =
      rawBeatIndex !== null && /^\d+$/.test(rawBeatIndex) ? Number(rawBeatIndex) : null;
    const requestedBeatIndex =
      parsedBeatIndex !== null && Number.isInteger(parsedBeatIndex) && parsedBeatIndex <= 50
        ? parsedBeatIndex
        : null;

    if (options.methodLabel === 'POST' && (!requestedSessionId || !requestedExam)) {
      try {
        const text = await request.text();
        if (text.trim().length > 0) {
          const parsed = JSON.parse(text) as {
            sessionId?: unknown;
            lessonId?: unknown;
            exam?: unknown;
          };
          if (!requestedSessionId && typeof parsed?.sessionId === 'string' && parsed.sessionId.trim()) {
            requestedSessionId = parsed.sessionId.trim();
          }
          if (!requestedLessonId && typeof parsed?.lessonId === 'string' && parsed.lessonId.trim()) {
            requestedLessonId = parsed.lessonId.trim();
          }
          if (!requestedExam && typeof parsed?.exam === 'string' && parsed.exam.trim()) {
            requestedExam = parsed.exam.trim();
          }
        }
      } catch {
        // Ignore malformed optional body when query params are used
      }
    }

    return await withExamVisibilityCache(async () => {
      let learner = await resolveAuthenticatedLearner(request);
      let newlyMintedGuestCookie: string | null = null;
      const pool = await getDbPool();
      let precheckedGuestEligibility: Extract<
        Awaited<ReturnType<typeof resolveGuestLessonEligibility>>,
        { eligible: true }
      > | null = null;

      if (!learner) {
        if (hasAnyBearerAuthHeader(request)) {
          return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (requestedSessionId) {
          learner = await resolveGuestLearner(request, pool);
          if (!learner) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
          }
        } else {
          if (!requestedLessonId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
          }
          // Validate visitor-live first-Lesson eligibility BEFORE any guest DB insert,
          // IP bucket increment, or cookie mint (#220).
          const eligibility = await resolveGuestLessonEligibility({
            lessonId: requestedLessonId,
            requestedExam,
            db: pool,
            options: { request },
          });
          if (!eligibility.eligible) {
            if (eligibility.reason === 'NO_ACTIVE_RELEASE') {
              return NextResponse.json(
                { error: 'No active published content release.', code: 'NO_ACTIVE_RELEASE' },
                { status: 503 }
              );
            }
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
          }
          precheckedGuestEligibility = eligibility;

          learner = await resolveGuestLearner(request, pool);
          if (!learner) {
            if (!options.allowGuestMint) {
              return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
            }
            const created = await createGuestLearnerWithIpLimit({ request, pool });
            if (!created.ok) {
              return NextResponse.json(
                {
                  error:
                    'Too many guest sessions were started from this network today. Create a free account or sign in to continue.',
                  code: 'GUEST_IP_LIMIT_REACHED',
                  retryAfterSeconds: created.retryAfterSeconds,
                },
                {
                  status: 429,
                  headers: {
                    'Retry-After': String(created.retryAfterSeconds),
                    'Cache-Control': 'no-store',
                  },
                }
              );
            }
            learner = created.learner;
            newlyMintedGuestCookie = created.setCookieHeader;
          }
        }
      }

      const withGuestCookie = (res: NextResponse) => {
        if (newlyMintedGuestCookie) {
          res.headers.append('Set-Cookie', newlyMintedGuestCookie);
          res.headers.set('Cache-Control', 'no-store');
        }
        return res;
      };

      const { learnerId, isGuest } = learner;
      const loadUsage = async () =>
        isGuest
          ? {
              guest: await getGuestTutorUsage(learnerId, {
                pool,
                limit: resolveTutorQuotaConfig().guestMaxMessages,
              }),
            }
          : { tutor: await getLearnerTutorUsage(learnerId, { pool }) };

      // 1. Direct lookup by sessionId
      if (requestedSessionId) {
        const prodSession = await getTutorSessionForLearner(
          requestedSessionId,
          learner.learnerId
        );
        if (!prodSession || prodSession.sessionKind !== 'lesson' || !prodSession.lessonId) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }

        let availableOpenExams: Awaited<ReturnType<typeof openExams>>;
        let examCtx: Awaited<ReturnType<typeof requireExam>>;
        if (learner.isGuest) {
          const eligibility = await resolveGuestLessonEligibility({
            lessonId: prodSession.lessonId,
            requestedExam,
            db: pool,
            options: { request },
          });
          if (!eligibility.eligible) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
          }
          availableOpenExams = [...eligibility.openExams];
          examCtx = eligibility.exam;
        } else {
          [availableOpenExams, examCtx] = await Promise.all([
            openExams(learner, pool, { request }),
            requireExam(
              learner,
              { lessonId: prodSession.lessonId, exam: requestedExam },
              pool,
              { request }
            ),
          ]);
        }
        if (!examCtx) {
          return NextResponse.json(
            { error: 'This lesson is not in the current course.', code: 'LESSON_NOT_FOUND' },
            { status: 404 }
          );
        }
        const activePair = await getReleasePairMetadata(
          pool,
          examCtx.releaseId,
          examCtx.namespace
        );

        const [res, usage] = await Promise.all([
          startOrResumeLessonSession({
            learnerId: learner.learnerId,
            sessionId: requestedSessionId,
            existingSession: prodSession,
            activeReleasePair: activePair,
            addressExam: examCtx,
            openExams: availableOpenExams,
            ensureBeatId: requestedBeatId,
            ensureBeatIndex: requestedBeatIndex,
            fromQuestions,
            fromLookup,
          }),
          loadUsage(),
        ]);
        if (!res.ok) {
          return NextResponse.json({ error: res.error, code: res.code }, { status: 404 });
        }
        return withGuestCookie(
          NextResponse.json(buildProductionSessionStateResponse(res.context, learner, usage))
        );
      }

      // 2. Require an explicit lessonId when sessionId is omitted (no legacy prototype fallback)
      if (!requestedLessonId) {
        return NextResponse.json(
          { error: 'lessonId or sessionId query parameter is required', code: 'MISSING_LESSON_ID' },
          { status: 400 }
        );
      }

      const targetLessonId = requestedLessonId;

      // 3. Open published release holding lessonId -> production Lesson session flow
      let availableOpenExams: Awaited<ReturnType<typeof openExams>>;
      let examCtx: Awaited<ReturnType<typeof requireExam>>;
      if (learner.isGuest) {
        const eligibility =
          precheckedGuestEligibility ??
          (await resolveGuestLessonEligibility({
            lessonId: targetLessonId,
            requestedExam,
            db: pool,
            options: { request },
          }));
        if (!eligibility.eligible) {
          if (eligibility.reason === 'NO_ACTIVE_RELEASE') {
            return withGuestCookie(
              NextResponse.json(
                { error: 'No active published content release.', code: 'NO_ACTIVE_RELEASE' },
                { status: 503 }
              )
            );
          }
          return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        availableOpenExams = [...eligibility.openExams];
        examCtx = eligibility.exam;
      } else {
        availableOpenExams = await openExams(learner, pool, { request });
        if (availableOpenExams.length === 0) {
          return withGuestCookie(
            NextResponse.json(
              { error: 'No active published content release.', code: 'NO_ACTIVE_RELEASE' },
              { status: 503 }
            )
          );
        }

        examCtx = await requireExam(
          learner,
          { lessonId: targetLessonId, exam: requestedExam },
          pool,
          { request }
        );
        if (!examCtx) {
          return withGuestCookie(
            NextResponse.json(
              { error: 'This lesson is not in the current course.', code: 'LESSON_NOT_FOUND' },
              { status: 404 }
            )
          );
        }
      }

      const activePair = await getReleasePairMetadata(
        pool,
        examCtx.releaseId,
        examCtx.namespace
      );
      if (!activePair) {
        return withGuestCookie(
          NextResponse.json(
            { error: 'No active published content release.', code: 'NO_ACTIVE_RELEASE' },
            { status: 503 }
          )
        );
      }

      const [res, usage] = await Promise.all([
        startOrResumeLessonSession({
          learnerId: learner.learnerId,
          lessonId: targetLessonId,
          activeReleasePair: activePair,
          addressExam: examCtx,
          openExams: availableOpenExams,
          ensureBeatId: requestedBeatId,
          ensureBeatIndex: requestedBeatIndex,
          fromQuestions,
          fromLookup,
        }),
        loadUsage(),
      ]);
      if (!res.ok) {
        const status = res.code === 'NO_ACTIVE_RELEASE' ? 503 : 404;
        return withGuestCookie(
          NextResponse.json({ error: res.error, code: res.code }, { status })
        );
      }
      return withGuestCookie(
        NextResponse.json(buildProductionSessionStateResponse(res.context, learner, usage))
      );
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: options.allowGuestMint ? 'mutation' : 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      `[api/lesson/session] ${options.methodLabel} error:`,
      normalizeRedactedErrorClass(err)
    );
    return NextResponse.json(
      { error: 'Failed to load lesson session' },
      { status: 500 }
    );
  }
}

/**
 * Strictly read-only for unauthenticated callers: requires either a signed-in session
 * or an already-minted verified guest cookie (`401` otherwise). Never mints guest rows on GET.
 */
export async function GET(request: Request) {
  return handleLessonSession(request, { allowGuestMint: false, methodLabel: 'GET' });
}

/**
 * Same-origin protected Lesson session bootstrap (`POST /api/lesson/session`):
 * mints a new guest learner + HttpOnly cookie for `topic-1-1-lesson-1` (when unauthenticated
 * and no guest cookie exists) or resumes an existing guest/signed-in session.
 */
export async function POST(request: Request) {
  const originCheck = verifySameOrigin(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }
  return handleLessonSession(request, { allowGuestMint: true, methodLabel: 'POST' });
}
