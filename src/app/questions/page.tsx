import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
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

export default async function RecallQuestionsPage() {
  const learner = await getCurrentLearner();
  if (!learner) {
    redirect('/sign-in?returnTo=%2Fquestions');
  }

  const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
  if (!lockCheck.ok) {
    redirect('/course');
  }

  const cookieStore = await cookies();
  const calendarCtx = readCalendarContextFromCookies(cookieStore);
  const session = await getOrCreateDailyRecallSession({
    learnerId: learner.learnerId,
    calendarCtx,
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
