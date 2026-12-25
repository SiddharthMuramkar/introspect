import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { pruneExpiredGuestLearners } from '@/lib/auth/guest';
import { pruneExpiredTelemetry } from '@/lib/telemetry/logger';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get('Authorization');
  if (!secret || secret.length < 32 || !authorization ||
      !timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  }

  try {
    const [telemetryResult, guestResult] = await Promise.all([
      pruneExpiredTelemetry(),
      pruneExpiredGuestLearners(),
    ]);
    return NextResponse.json(
      {
        ...telemetryResult,
        ...guestResult,
      },
      { headers }
    );
  } catch (err) {
    console.error('[api/cron/prune-telemetry]', normalizeRedactedErrorClass(err));
    return NextResponse.json({ error: 'Service unavailable' }, { status: 503, headers });
  }
}
