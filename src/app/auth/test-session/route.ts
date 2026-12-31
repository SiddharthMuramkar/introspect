import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  applyInitialChosenExamOnSignIn,
  readChosenExamCookie,
} from '@/lib/auth/chosen-exam';
import {
  buildClearedGuestCookieHeader,
  readGuestCookiePayload,
  transferGuestProgressToLearner,
} from '@/lib/auth/guest';
import { authReturnTo } from '@/lib/auth/request-context';
import { getTrustedAppOrigin, verifySameOrigin } from '@/lib/auth/security';
import { stopTransferredGuestTurns } from '@/lib/auth/stop-transferred-turns';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import {
  TEST_SESSION_COOKIE_NAME,
  isTestAdaptersEnabled,
  mintTestSessionToken,
  verifyTestSessionToken,
} from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

const TestSessionSchema = z.object({
  workosUserId: z.string().min(1).max(128),
  email: z.string().email().nullable().optional(),
  sessionId: z.string().min(1).max(128).optional(),
  returnTo: z.string().max(1024).optional(),
});

/**
 * Non-production test-only endpoint for Playwright & HTTP integration harnesses
 * to mint a revocable signed test session cookie without bypassing Postgres
 * learner ownership checks. Strictly returns 404 in production.
 */
export async function POST(request: Request) {
  if (!isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const originCheck = verifySameOrigin(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = TestSessionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid test session payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { workosUserId, email = null, sessionId, returnTo } = parsed.data;
  const safeReturnTo = returnTo !== undefined ? authReturnTo(returnTo) : null;
  const learner = await upsertLearnerByWorkOsUserId(workosUserId, email);
  const [guestCookie, cookieExam] = await Promise.all([
    readGuestCookiePayload(request).catch(() => null),
    readChosenExamCookie(request).catch(() => null),
  ]);
  await applyInitialChosenExamOnSignIn({
    learner,
    cookieExam,
    returnTo: safeReturnTo,
    options: { request },
  });
  let transferOutcome: string | null = null;
  if (guestCookie) {
    const transfer = await transferGuestProgressToLearner({
      guestLearnerId: guestCookie.guestLearnerId,
      targetLearnerId: learner.id,
    });
    transferOutcome = transfer.outcome;
    await stopTransferredGuestTurns(transfer.stoppedTurnIds);
  }
  const token = mintTestSessionToken({
    workosUserId: learner.workosUserId,
    email: learner.email,
    sessionId,
  });
  const decoded = verifyTestSessionToken(token);
  const isSecure = getTrustedAppOrigin(request).startsWith('https://');

  const response = NextResponse.json({
    ok: true,
    learnerId: learner.id,
    workosUserId: learner.workosUserId,
    email: learner.email,
    sessionId: decoded?.sessionId ?? null,
    ...(transferOutcome ? { guestTransferOutcome: transferOutcome } : {}),
  });

  response.cookies.set(TEST_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecure,
    path: '/',
    maxAge: 60 * 60,
  });

  if (guestCookie) {
    response.headers.append(
      'Set-Cookie',
      buildClearedGuestCookieHeader({ secure: isSecure })
    );
  }

  return response;
}
