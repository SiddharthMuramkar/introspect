import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { getSignInUrl, getSignUpUrl } from '@workos-inc/authkit-nextjs';
import { getTrustedAppOrigin, sanitizeReturnTo } from '@/lib/auth/security';
import { evaluateWorkOsWithDegradation } from '@/lib/limits/degradation';
import { evaluateDependencyOutageAlert } from '@/lib/telemetry/alerts';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';
import { getWorkOsTestAdapter } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const startedAt = performance.now();
  const requestId = `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const traceId =
    request.headers.get('x-trace-id')?.trim() ||
    request.headers.get('traceparent')?.trim() ||
    `trace_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

  const url = new URL(request.url);
  const safeReturnTo = sanitizeReturnTo(url.searchParams.get('returnTo'), '/');
  const mode = url.searchParams.get('mode') === 'sign-up' ? 'sign-up' : 'sign-in';
  const origin = getTrustedAppOrigin(request);
  const redirectUri = `${origin}/callback`;

  const resolved = await evaluateWorkOsWithDegradation<string>({
    flow: 'sign_in',
    callWorkOsProvider: async () => {
      const testAdapter = getWorkOsTestAdapter();
      if (testAdapter?.getSignInUrl) {
        return await testAdapter.getSignInUrl({
          redirectUri,
          returnTo: safeReturnTo,
          mode,
        });
      }
      const getUrl = mode === 'sign-up' ? getSignUpUrl : getSignInUrl;
      return await getUrl({
        redirectUri,
        returnTo: safeReturnTo,
      });
    },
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

  return NextResponse.redirect(resolved.session);
}
