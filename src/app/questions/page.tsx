import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  listTutorSessionCitations,
  listTutorSessionMessages,
} from '@/lib/db/tutor-sessions';
import { readCalendarContextFromCookies } from '@/lib/recall/calendar';
import { getOrCreateDailyRecallSession } from '@/lib/recall/service';
import type { StoredMessageStatus } from '@/lib/contracts';
import { RecallQuestionsWorkspace } from '@/components/recall/RecallQuestionsWorkspace';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Questions from earlier lessons',
};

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
  const learner = await getCurrentLearner();
  if (!learner) {
    redirect('/sign-in?returnTo=%2Fquestions');
  }

  const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
  if (!lockCheck.ok) {
    redirect('/course');
  }

  const sp = props?.searchParams ? await props.searchParams : undefined;
  const requestedExam = readExamQueryParam(sp);
  const cookieStore = await cookies();
  const calendarCtx = readCalendarContextFromCookies(cookieStore);
  const pool = await getDbPool();
  const session = await withExamVisibilityCache(async () => {
    const requestedCtx = requestedExam
      ? await requireExam(learner, { exam: requestedExam }, pool)
      : null;
    const examCtx = requestedCtx ?? (await requireExam(learner, { exam: 'ccar-f' }, pool));
    return getOrCreateDailyRecallSession({
      learnerId: learner.learnerId,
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
      viewer: learner,
    });
  });
  if (!session) {
    redirect('/course');
  }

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
    />
  );
}
