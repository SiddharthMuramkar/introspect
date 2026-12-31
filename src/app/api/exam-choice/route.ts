import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  CHOSEN_EXAM_COOKIE_NAME,
  chosenExamCookieOptions,
  saveChosenExamChoice,
} from '@/lib/auth/chosen-exam';
import { getTrustedAppOrigin, verifyCookieCsrf } from '@/lib/auth/security';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { withExamVisibilityCache } from '@/lib/content/exam-visibility';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const ExamChoiceBodySchema = z
  .object({
    exam: z.string().trim().min(1).max(64),
    source: z.enum(['home', 'account_menu']),
  })
  .strict();

function withPrivateNoStoreHeaders(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store, max-age=0');
  response.headers.set('Vary', 'Cookie, Authorization');
  return response;
}

export async function POST(request: Request) {
  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return withPrivateNoStoreHeaders(
      NextResponse.json(
        { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
        { status: 403 }
      )
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return withPrivateNoStoreHeaders(
      NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    );
  }

  const parsed = ExamChoiceBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return withPrivateNoStoreHeaders(
      NextResponse.json(
        { error: 'Invalid exam choice payload', details: parsed.error.flatten() },
        { status: 400 }
      )
    );
  }

  try {
    const viewer = await resolveAuthenticatedLearner(request);
    const result = await withExamVisibilityCache(() =>
      saveChosenExamChoice({
        viewer,
        exam: parsed.data.exam,
        source: parsed.data.source,
        options: { request },
      })
    );

    if (!result.ok) {
      return withPrivateNoStoreHeaders(
        NextResponse.json({ error: result.error }, { status: result.status })
      );
    }

    const response = withPrivateNoStoreHeaders(
      NextResponse.json({
        ok: true,
        exam: result.exam,
        redirectTo: result.redirectTo,
      })
    );

    if (result.setCookie) {
      const origin = getTrustedAppOrigin(request);
      response.cookies.set(
        CHOSEN_EXAM_COOKIE_NAME,
        result.exam,
        chosenExamCookieOptions(origin)
      );
    }

    return response;
  } catch (err) {
    if (isNeonOutageError(err)) {
      return withPrivateNoStoreHeaders(
        NextResponse.json(
          buildNeonOutagePayload({ operation: 'mutation' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        )
      );
    }
    console.error(
      '[api/exam-choice] POST error:',
      normalizeRedactedErrorClass(err)
    );
    return withPrivateNoStoreHeaders(
      NextResponse.json({ error: 'Failed to save exam choice' }, { status: 500 })
    );
  }
}
