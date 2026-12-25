import type { Metadata } from 'next';
import { getCurrentLearner } from '@/lib/auth/session';
import { getCourseOutline } from '@/lib/content/projections';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { getDbPool } from '@/lib/db/pool';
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

  const [outline, home] = learner
    ? await Promise.all([
        getCourseOutline(pool),
        getCourseHomeForLearner(pool, learner.learnerId),
      ])
    : [await getCourseOutline(pool), null];

  const domainObjectives: Record<string, CourseOverviewObjective[]> = {};
  const domainTopics: Record<string, CourseOverviewTopic[]> = {};
  for (const domain of outline?.examDomains ?? []) {
    domainObjectives[domain.domainId] = domain.taskStatements.map((ts) => ({
      taskStatementId: ts.taskStatementId,
      title: ts.title,
    }));
    domainTopics[domain.domainId] = domain.topics.map((topic) => ({
      topicId: topic.topicId,
      title: formatLearnerTitle(topic.title, topic.learnerTitle),
      href: `/topics/${encodeURIComponent(topic.topicId)}`,
    }));
  }

  return (
    <CourseOverviewView
      isAuthenticated={Boolean(learner)}
      learnerEmail={learner?.email ?? null}
      primaryAction={
        home
          ? {
              href: home.primaryAction.ctaHref,
              ctaLabel: home.primaryAction.ctaLabel,
            }
          : null
      }
      domainObjectives={Object.keys(domainObjectives).length > 0 ? domainObjectives : undefined}
      domainTopics={Object.keys(domainTopics).length > 0 ? domainTopics : undefined}
    />
  );
}
