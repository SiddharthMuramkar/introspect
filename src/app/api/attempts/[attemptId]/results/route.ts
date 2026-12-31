import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { buildMockFixRoundSummaryForAttempt, buildTopicTestFixRoundSummaryForAttempt } from '@/lib/assessments/fix-rounds';
import {
  getAttemptResultsForLearner,
  resolveAttemptResultsVisibilityOptions,
} from '@/lib/assessments/grading';
import { withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { ensureOverdueAttemptsFinalized } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ attemptId: string }> }
) {
  let learner: Awaited<ReturnType<typeof requireLearner>>;
  try {
    learner = await requireLearner(request);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/attempts/[attemptId]/results] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Unable to load assessment results.' },
      { status: 500 }
    );
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { attemptId } = await context.params;
  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
  }

  try {
    return await withExamVisibilityCache(async () => {
      // Run lazy Mock Exam expiry before reading results so overdue attempts resolve to 200 immediately
      await ensureOverdueAttemptsFinalized(learner.learnerId);

      const pool = await getDbPool();
      const vis = await resolveAttemptResultsVisibilityOptions(pool, learner, attemptId, {
        request,
      });
      if (!vis) {
        return NextResponse.json(
          { error: 'attempt_not_found', message: 'Attempt not found.' },
          { status: 404 }
        );
      }

      const outcome = await getAttemptResultsForLearner(learner.learnerId, attemptId, pool, {
        activeReleaseId: vis.activeReleaseId,
        isCourseOpen: vis.isCourseOpen,
        openLessonIds: vis.openLessonIds,
      });
      if (!outcome.ok) {
        return NextResponse.json(
          { error: outcome.error, message: outcome.message },
          { status: outcome.status }
        );
      }

      if (outcome.results.formKind === 'mock_exam') {
        const mockMeta = await getMockResultMetadataForAttempt(
          pool,
          learner.learnerId,
          attemptId,
          outcome.results.pinnedContentReleaseId,
          outcome.results.formId
        );
        const fixRoundSummary = await buildMockFixRoundSummaryForAttempt(pool, {
          learnerId: learner.learnerId,
          results: outcome.results,
          mockMeta,
          targetReleaseId: vis.activeReleaseId,
          isCourseOpen: vis.isCourseOpen,
          examId: vis.resolution.exam.examCode,
          includeExamParam: vis.includeExamParam,
        });
        return NextResponse.json(
          {
            ...outcome.results,
            mockMeta,
            fixRoundSummary,
          },
          { status: 200 }
        );
      }

      const fixRoundSummary = await buildTopicTestFixRoundSummaryForAttempt(pool, {
        learnerId: learner.learnerId,
        results: outcome.results,
        targetReleaseId: vis.activeReleaseId,
        isCourseOpen: vis.isCourseOpen,
        examId: vis.resolution.exam.examCode,
        includeExamParam: vis.includeExamParam,
      });
      return NextResponse.json(
        {
          ...outcome.results,
          fixRoundSummary,
        },
        { status: 200 }
      );
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/attempts/[attemptId]/results] GET error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Unable to load assessment results.' },
      { status: 500 }
    );
  }
}
