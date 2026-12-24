import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import type { WorkOsOutagePayload } from '@/lib/limits/degradation';
import { evaluateDependencyOutageAlert } from '@/lib/telemetry/alerts';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';

/** Records telemetry and alerting for a WorkOS outage, and returns its request ID. */
export async function recordWorkOsOutage(request: Request, startedAt: number): Promise<string> {
  const requestId = `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const traceId =
    request.headers.get('x-trace-id')?.trim() ||
    request.headers.get('traceparent')?.trim() ||
    `trace_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

  await recordOperationalTelemetry({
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
  }).catch(() => {});
  await evaluateDependencyOutageAlert({ provider: 'workos' }).catch(() => {});
  return requestId;
}

export async function respondToWorkOsOutage(
  request: Request,
  startedAt: number,
  payload: WorkOsOutagePayload
): Promise<NextResponse<WorkOsOutagePayload>> {
  const requestId = await recordWorkOsOutage(request, startedAt);
  return NextResponse.json(payload, {
    status: 503,
    headers: {
      'Cache-Control': 'no-store',
      'Retry-After': String(payload.retryAfterSeconds),
      'X-Introspect-Request-Id': requestId,
    },
  });
}
