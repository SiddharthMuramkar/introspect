import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopNav } from '@/components/chrome/TopNav';
import { toTopNavExamOptions } from '@/components/chrome/top-nav-exam-options';
import {
  resolvePageExam,
  validateRegisteredExamParam,
} from '@/lib/auth/chosen-exam';
import { getCurrentLearner } from '@/lib/auth/session';
import { openExams, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import {
  courseHomeHref,
  shouldShowExamParam,
  signedOutSignInRedirectHref,
} from '@/lib/course/exam-urls';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { buildSignedInMultiExamPageMetadata } from '@/lib/course/page-metadata';
import {
  listTutorSessionCitations,
  listTutorSessionMessages,
} from '@/lib/db/tutor-sessions';
import { readCalendarContextFromCookies } from '@/lib/recall/calendar';
import { getOrCreateDailyRecallSession } from '@/lib/recall/service';
import {
  RECALL_DAILY_SESSION_CONFLICT_MESSAGE,
  isRecallDailySessionConflictError,
} from '@/lib/recall/types';
import type { StoredMessageStatus } from '@/lib/contracts';
import { RecallQuestionsWorkspace } from '@/components/recall/RecallQuestionsWorkspace';

export const dynamic = 'force-dynamic';

export async function generateMetadata(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  return buildSignedInMultiExamPageMetadata({
    baseTitle: 'Questions from earlier lessons',
    searchParams: props?.searchParams,
  });
}

function readExamQueryParam(
  sp: Record<string, string | string[] | undefined> | undefined
): string | null {
  const raw = sp?.exam;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export default async function RecallQuestionsPage(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [learner, sp] = await Promise.all([
    getCurrentLearner(),
    props?.searchParams ? props.searchParams : Promise.resolve(undefined),
  ]);
  const requestedExam = readExamQueryParam(sp);

  if (!learner) {
    const registeredExam = validateRegisteredExamParam(requestedExam);
    redirect(
      signedOutSignInRedirectHref({
        pathname: '/questions',
        registeredExam,
      })
    );
  }

  const cookieStore = await cookies();
  const calendarCtx = readCalendarContextFromCookies(cookieStore);
  const pool = await getDbPool();

  const resolved = await withExamVisibilityCache(async () => {
    const openExamList = await openExams(learner, pool);
    const pageExam = resolvePageExam({
      viewer: learner,
      openCourses: openExamList,
      queryExam: requestedExam,
    });
    const examCtx = pageExam?.exam ?? null;
    const resolvedExamCode = examCtx?.examCode ?? 'ccar-f';
    const showExamParam =
      pageExam?.showExamParam ?? shouldShowExamParam(openExamList.length);
    const openCourseOptions = toTopNavExamOptions(openExamList);
    const courseHref = courseHomeHref({
      exam: resolvedExamCode,
      showExamParam,
    });

    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      return { kind: 'redirect' as const, courseHref };
    }

    try {
      const session = await getOrCreateDailyRecallSession({
        learnerId: learner.learnerId,
        examId: resolvedExamCode,
        calendarCtx,
        ...(examCtx
          ? {
              examContext: {
                examCode: examCtx.examCode,
                releaseId: examCtx.releaseId,
                namespace: examCtx.namespace,
              },
            }
          : {}),
        openExams: openExamList,
        viewer: learner,
      });
      if (!session) {
        return { kind: 'redirect' as const, courseHref };
      }
      return {
        kind: 'session' as const,
        session,
        examId: resolvedExamCode,
        showExamParam,
        openCourseOptions,
        courseHref,
      };
    } catch (err) {
      if (isRecallDailySessionConflictError(err)) {
        return {
          kind: 'conflict' as const,
          examId: resolvedExamCode,
          showExamParam,
          openCourseOptions,
          courseHref,
        };
      }
      throw err;
    }
  });

  if (resolved.kind === 'redirect') {
    redirect(resolved.courseHref);
  }

  if (resolved.kind === 'conflict') {
    return (
      <div className="flex min-h-dvh flex-col bg-canvas text-ink">
        <TopNav
          learnerEmail={learner.email}
          examCode={resolved.examId}
          showExamParam={resolved.showExamParam}
          openExams={resolved.openCourseOptions}
        />
        <main
          id="main-content"
          tabIndex={-1}
          className="page flex-1 py-8 sm:py-12 focus:outline-none"
        >
          <section
            aria-labelledby="recall-conflict-heading"
            data-testid="recall-daily-session-conflict"
            className="panel mx-auto max-w-2xl p-6 sm:p-8"
          >
            <h1
              id="recall-conflict-heading"
              className="font-display text-display text-balance text-ink"
            >
              Questions from earlier lessons
            </h1>
            <p className="mt-3 text-body text-ink-muted">
              {RECALL_DAILY_SESSION_CONFLICT_MESSAGE}
            </p>
            <div className="mt-6">
              <Link
                href={resolved.courseHref}
                data-testid="recall-conflict-back-to-course"
                className="btn-secondary"
              >
                Back to course
              </Link>
            </div>
          </section>
        </main>
      </div>
    );
  }

  const { session, examId, showExamParam, openCourseOptions, courseHref } = resolved;

  const [messages, citations] = await Promise.all([
    listTutorSessionMessages(session.sessionId),
    listTutorSessionCitations(session.sessionId),
  ]);

  const initialMessageSeqs: Record<string, number> = {};
  const initialMessageStatuses: Record<string, StoredMessageStatus> = {};
  for (const row of messages) {
    initialMessageSeqs[row.message.id] = row.seq;
    if (row.messageStatus) {
      initialMessageStatuses[row.message.id] = row.messageStatus;
    }
  }

  return (
    <RecallQuestionsWorkspace
      initialSession={session}
      initialMessages={messages.map((row) => row.message)}
      initialMessageSeqs={initialMessageSeqs}
      initialMessageStatuses={initialMessageStatuses}
      initialCitations={citations}
      learnerEmail={learner.email}
      examId={examId}
      showExamParam={showExamParam}
      openExams={openCourseOptions}
      courseHref={courseHref}
    />
  );
}
