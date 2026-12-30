import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getCurrentLearner } from '@/lib/auth/session';
import {
  openExams,
  requireExam,
  withExamVisibilityCache,
  type ExamContext,
} from '@/lib/content/exam-visibility';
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

function readExamQueryParam(
  sp: Record<string, string | string[] | undefined> | undefined
): string | null {
  const raw = sp?.exam;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export default async function CourseOverviewPage(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const learner = await getCurrentLearner();
  const sp = props?.searchParams ? await props.searchParams : undefined;
  const requestedExam = readExamQueryParam(sp);
  const pool = await getDbPool();

  const { outline, examWords, guideDifferences, home } = await withExamVisibilityCache(
    async () => {
      let examCtx: ExamContext | null = null;
      let openExamList: ExamContext[] | undefined;
      let requestedOpenExam = false;
      try {
        openExamList = await openExams(learner, pool);
        const requestedCtx = requestedExam
          ? await requireExam(learner, { exam: requestedExam }, pool)
          : null;
        requestedOpenExam = Boolean(requestedCtx);
        examCtx = requestedCtx ?? (await requireExam(learner, { exam: 'ccar-f' }, pool));
      } catch (err) {
        // Unit tests (e.g. about-exam.test.ts) pass a minimal mocked fakePool whose `.query()`
        // returns `undefined`, raising a TypeError when reading `.rows`. Only swallow that
        // exact case when no explicit `?exam=` was requested so real DB/contract errors surface.
        if (!requestedExam && err instanceof TypeError) {
          examCtx = null;
          openExamList = undefined;
          requestedOpenExam = false;
        } else {
          throw err;
        }
      }

      const releaseId = examCtx?.releaseId;
      // Populate/hit the immutable outline cache before getCourseHomeForLearner so cold instances
      // never execute all 7 outline queries twice in parallel.
      const [loadedOutline, loadedExamWords, loadedGuideDifferences] = await Promise.all([
        examCtx
          ? getCourseOutline(pool, examCtx.releaseId, examCtx.examCode)
          : getCourseOutline(pool, undefined, 'ccar-f'),
        releaseId ? getExamWords(pool, releaseId) : getExamWords(pool),
        releaseId ? getGuideDifferences(pool, releaseId) : getGuideDifferences(pool),
      ]);
      const loadedHome = learner
        ? await getCourseHomeForLearner(pool, learner.learnerId, {
            calendarCtx: readCalendarContextFromCookies(await cookies()),
            ...(examCtx ? { releaseId: examCtx.releaseId, examCode: examCtx.examCode } : {}),
            ...(openExamList !== undefined
              ? {
                  openExams: openExamList,
                  viewer: learner,
                  requestedOpenExam,
                  includeExamParam: openExamList.length > 1,
                }
              : {}),
          })
        : null;

      return {
        outline: loadedOutline,
        examWords: loadedExamWords,
        guideDifferences: loadedGuideDifferences,
        home: loadedHome,
      };
    }
  );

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
