import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { AuthenticatedLearner } from '@/lib/auth/session';
import { getTrustedAppOrigin, parseCookieHeader } from '@/lib/auth/security';
import { dbQuery } from '@/lib/db/pool';
import { buildNeonOutagePayload } from '@/lib/limits/degradation';
import { getServerClock } from '@/lib/testing/adapters';

const COOKIE_NAME = 'introspect_assessment_outage';
const MAX_AGE = 24 * 60 * 60;
type AttemptOperation = 'read' | 'save' | 'submit';
type Receipt = { id: string; operation: AttemptOperation; observedAt: number };

function cookiePath(attemptId: string): string {
  return '/api/attempts/' + encodeURIComponent(attemptId);
}

function sign(secret: string, workosUserId: string, attemptId: string, encoded: string): Buffer {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['introspect-assessment-outage-v1', workosUserId, attemptId, encoded]))
    .digest();
}

function readReceipt(
  request: Request, workosUserId: string, attemptId: string, secret: string
): Receipt | null {
  const value = parseCookieHeader(request.headers.get('cookie'), COOKIE_NAME);
  if (!value || value.length > 512) return null;
  const parts = value.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const supplied = Buffer.from(signature, 'base64url');
  const expected = sign(secret, workosUserId, attemptId, encoded);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;

  try {
    const receipt = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Receipt;
    const now = getServerClock().nowMs();
    if (
      !/^inc_neon_[0-9a-f-]{36}$/.test(receipt.id) ||
      (receipt.operation !== 'read' && receipt.operation !== 'save' && receipt.operation !== 'submit') ||
      !Number.isSafeInteger(receipt.observedAt) ||
      receipt.observedAt > now ||
      now - receipt.observedAt >= MAX_AGE * 1000
    ) return null;
    return receipt;
  } catch {
    return null;
  }
}

function setReceiptCookie(response: NextResponse, request: Request, attemptId: string, value: string, maxAge: number) {
  response.cookies.set(COOKIE_NAME, value, {
    path: cookiePath(attemptId),
    maxAge,
    httpOnly: true,
    sameSite: 'lax',
    secure: getTrustedAppOrigin(request).startsWith('https://'),
  });
}

export function assessmentNeonOutage(
  request: Request,
  attemptId: string,
  workosUserId: string | undefined,
  operation: 'ownership_check' | 'mutation' | 'read',
  interruptedOperation: AttemptOperation
): NextResponse {
  const response = NextResponse.json(
    buildNeonOutagePayload({ operation }),
    { status: 503, headers: { 'Retry-After': '15', 'Cache-Control': 'no-store' } }
  );
  const secret = process.env.WORKOS_COOKIE_PASSWORD;
  if (
    !secret || !workosUserId || !attemptId || attemptId.length > 120 ||
    readReceipt(request, workosUserId, attemptId, secret)
  ) return response;

  const receipt: Receipt = {
    id: 'inc_neon_' + randomUUID(),
    operation: interruptedOperation,
    observedAt: getServerClock().nowMs(),
  };
  const encoded = Buffer.from(JSON.stringify(receipt)).toString('base64url');
  const cookie = encoded + '.' + sign(secret, workosUserId, attemptId, encoded).toString('base64url');
  setReceiptCookie(response, request, attemptId, cookie, MAX_AGE);
  return response;
}

export async function recoverAssessmentOutage(
  request: Request, attemptId: string, learner: AuthenticatedLearner
): Promise<(response: NextResponse) => NextResponse> {
  const secret = process.env.WORKOS_COOKIE_PASSWORD;
  const receipt = secret && readReceipt(request, learner.workosUserId, attemptId, secret);
  if (!receipt) return (response) => response;

  // The receipt proves an observed request failure. Postgres verifies ownership
  // and the historical in-progress window before recording the incident.
  await dbQuery(
    `INSERT INTO assessment_incidents (
       id, attempt_id, learner_id, incident_kind, original_expires_at, notes, created_at
     )
     SELECT $1, id, learner_id, 'mock_exam_dependency_outage', expires_at, $5, $4
       FROM attempts
      WHERE id = $2 AND learner_id = $3 AND form_kind = 'mock_exam'
        AND started_at <= $4 AND $4 < expires_at
        AND (submitted_at IS NULL OR $4 < submitted_at)
        AND (abandoned_at IS NULL OR $4 < abandoned_at)
     ON CONFLICT (id) DO NOTHING`,
    [receipt.id, attemptId, learner.learnerId, new Date(receipt.observedAt),
      receipt.operation + '_error:neon_unavailable']
  );
  return (response) => {
    setReceiptCookie(response, request, attemptId, '', 0);
    return response;
  };
}
