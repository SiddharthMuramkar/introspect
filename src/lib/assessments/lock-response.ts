import type { ActiveAssessmentAttemptSummary } from './types';

export function extractAssessmentLockFrom403(
  body: Record<string, unknown> | null
): ActiveAssessmentAttemptSummary | null {
  if (!body || body.error !== 'assessment_lock_active') return null;
  if (typeof body.attemptId !== 'string' || typeof body.resumeUrl !== 'string') return null;
  return {
    attemptId: body.attemptId,
    formId: typeof body.formId === 'string' ? body.formId : '',
    formKind: body.formKind === 'mock_exam' ? 'mock_exam' : 'topic_test',
    topicId: typeof body.topicId === 'string' ? body.topicId : null,
    title: typeof body.title === 'string' ? body.title : 'Active assessment',
    resumeUrl: body.resumeUrl,
    startedAt: new Date().toISOString(),
    expiresAt: null,
    remainingSeconds: null,
  };
}
