import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getCurrentLearner } from '@/lib/auth/session';
import { getCourseOutline, getExamWords, getGuideDifferences } from '@/lib/content/projections';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { getDbPool } from '@/lib/db/pool';
import { readCalendarContextFromCookies } from '@/lib/recall/calendar';
import {
  CourseOverviewView,
  type CourseOverviewObjective,
  type CourseOverviewTopic,
} from '@/components/course/CourseOverviewView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'About the exam',
  description:
    'Format, passing score, domain weights, all 30 exam objectives, eligibility, fees, and booking details for the Claude Certified Architect – Foundations exam.',
};

export default async function CourseOverviewPage() {
  const learner = await getCurrentLearner();
  const pool = await getDbPool();

  // Populate/hit the immutable outline cache before getCourseHomeForLearner so cold instances
  // never execute all 7 outline queries twice in parallel.
  const [outline, examWords, guideDifferences] = await Promise.all([
    getCourseOutline(pool),
    getExamWords(pool),
    getGuideDifferences(pool),
  ]);
  const home = learner
    ? await getCourseHomeForLearner(pool, learner.learnerId, {
        calendarCtx: readCalendarContextFromCookies(await cookies()),
      })
    : null;

  const domainObjectives: Record<string, CourseOverviewObjective[]> = {};
  const domainTopics: Record<string, CourseOverviewTopic[]> = {};
  let lessonCount = 0;
  let topicTestCount = 0;
  for (const domain of outline?.examDomains ?? []) {
    domainObjectives[domain.domainId] = domain.taskStatements.map((ts) => ({
      taskStatementId: ts.taskStatementId,
      title: ts.title,
    }));
    domainTopics[domain.domainId] = domain.topics.map((topic) => {
      lessonCount += topic.lessons.length;
      topicTestCount += topic.topicTests.length;
      return {
        topicId: topic.topicId,
        title: formatLearnerTitle(topic.title, topic.learnerTitle),
        href: `/topics/${encodeURIComponent(topic.topicId)}`,
      };
    });
  }
  const mockCount = outline?.mockExams.length ?? 0;

  return (
    <CourseOverviewView
      isAuthenticated={Boolean(learner)}
      learnerEmail={learner?.email ?? null}
      primaryAction={
        home
          ? {
              href: home.primaryAction.ctaHref,
              ctaLabel: home.primaryAction.ctaLabel,
              headline: home.primaryAction.headline,
            }
          : null
      }
      domainObjectives={Object.keys(domainObjectives).length > 0 ? domainObjectives : undefined}
      domainTopics={Object.keys(domainTopics).length > 0 ? domainTopics : undefined}
      courseCounts={{
        lessons: lessonCount,
        topicTests: topicTestCount,
        mockExams: mockCount,
      }}
      examWords={examWords}
      guideDifferences={guideDifferences}
    />
  );
}
