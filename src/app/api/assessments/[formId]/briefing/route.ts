import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getAssessmentBriefing } from '@/lib/assessments/service';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ formId: string }> }
) {
  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { formId } = await context.params;
  if (!formId || formId.length > 120) {
    return NextResponse.json({ error: 'Invalid formId' }, { status: 400 });
  }

  try {
    const briefing = await getAssessmentBriefing(learner.learnerId, formId);
    if (!briefing) {
      return NextResponse.json({ error: 'Assessment form not found' }, { status: 404 });
    }
    assertNoSecretFields(briefing, 'GET /api/assessments/[formId]/briefing');
    return NextResponse.json(briefing, { status: 200 });
  } catch (err) {
    console.error('[api/assessments/[formId]/briefing] GET error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load assessment briefing' },
      { status: 500 }
    );
  }
}
