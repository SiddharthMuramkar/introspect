import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { buildNeonOutagePayload, isNeonOutageError } from '@/lib/limits/degradation';
import { getLearnerTutorUsage } from '@/lib/limits/spend';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

/** The signed-in Learner's Tutor messages of the last 24 hours, for the count beside "Tutor". */
export async function GET(request: Request) {
  try {
    const learner = await requireLearner(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return NextResponse.json(await getLearnerTutorUsage(learner.learnerId), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(buildNeonOutagePayload({ operation: 'read' }), {
        status: 503,
        headers: { 'Retry-After': '15' },
      });
    }
    console.error(
      '[api/tutor/usage] GET error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json({ error: 'Failed to load Tutor usage' }, { status: 500 });
  }
}
