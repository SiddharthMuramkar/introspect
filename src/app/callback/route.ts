import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { handleAuth } from '@workos-inc/authkit-nextjs';
import { getTrustedAppOrigin, sanitizeReturnTo } from '@/lib/auth/security';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import {
  buildNeonOutagePayload,
  evaluateWorkOsWithDegradation,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { evaluateDependencyOutageAlert } from '@/lib/telemetry/alerts';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const startedAt = performance.now();
  const requestId = `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const traceId =
    request.headers.get('x-trace-id')?.trim() ||
    request.headers.get('traceparent')?.trim() ||
    `trace_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

  const origin = getTrustedAppOrigin(request);
  const safeReturnTo = sanitizeReturnTo(request.nextUrl.searchParams.get('returnTo'), '/');

  // Test-only deterministic callback seam (never active in production)
  if (isTestAdaptersEnabled() && request.nextUrl.searchParams.has('test_code')) {
    return NextResponse.redirect(`${origin}${safeReturnTo}`, { status: 302 });
  }

  const handler = handleAuth({
    returnPathname: safeReturnTo,
    baseURL: origin,
    onSuccess: async ({ user }) => {
      await upsertLearnerByWorkOsUserId(user.id, user.email ?? null);
    },
  });

  let response: Response;
  try {
    const resolved = await evaluateWorkOsWithDegradation<Response>({
      flow: 'sign_in',
      callWorkOsProvider: async () => await handler(request),
    });

    if (!resolved.allowed) {
      await Promise.all([
        recordOperationalTelemetry({
          requestId,
          traceId,
          learnerId: null,
          mode: 'auth',
          provider: 'workos',
          providerStatus: 'unavailable',
          httpStatus: 503,
          latencyMs: Math.round(performance.now() - startedAt),
          redactedErrorClass: 'auth_provider_unavailable',
          retryCount: 0,
        }).catch(() => {}),
        evaluateDependencyOutageAlert({ provider: 'workos' }).catch(() => {}),
      ]);
      return NextResponse.json(resolved.payload, {
        status: resolved.status,
        headers: {
          'Retry-After': String(resolved.payload.retryAfterSeconds),
          'X-Introspect-Request-Id': requestId,
        },
      });
    }

    response = resolved.session;
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  // Defense-in-depth: ensure any Location redirect stays on the trusted app origin
  const location = response.headers.get('location');
  if (location) {
    try {
      const parsed = new URL(location, origin);
      if (parsed.origin !== origin) {
        const clamped = NextResponse.redirect(`${origin}/`, { status: 302 });
        for (const setCookie of response.headers.getSetCookie()) {
          clamped.headers.append('Set-Cookie', setCookie);
        }
        return clamped;
      }
    } catch {
      return NextResponse.redirect(`${origin}/`, { status: 302 });
    }
  }

  return response;
}
