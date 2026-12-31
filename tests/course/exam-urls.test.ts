import { describe, expect, it } from 'vitest';
import {
  addressWithoutLinkedStepHref,
  attemptCourseBackHref,
  attemptDebriefHref,
  attemptHref,
  attemptMocksBackHref,
  attemptResultsHref,
  attemptReturnHref,
  courseHomeHref,
  courseOverviewHref,
  createExamUrlContext,
  firstMockOrCourseHref,
  googleSignInHref,
  homeHref,
  lessonHref,
  lessonReturnToHref,
  mockBriefingHref,
  mocksIndexHref,
  questionsHref,
  rebuildStoredStepHref,
  shouldCarryLessonExamParam,
  shouldShowExamParam,
  signedOutSignInRedirectHref,
  signedOutTargetHref,
  signInHref,
  signUpHref,
  teachingStepHref,
  topicHref,
  topicTestBriefingHref,
  verifyEmailHref,
  visitorHeaderHrefs,
} from '@/lib/course/exam-urls';

describe('Central exam-aware URL builder (src/lib/course/exam-urls.ts, #220)', () => {
  describe('shouldShowExamParam & createExamUrlContext', () => {
    it('returns false for 0 or 1 open courses and true strictly for 2+ open courses', () => {
      expect(shouldShowExamParam(0)).toBe(false);
      expect(shouldShowExamParam(1)).toBe(false);
      expect(shouldShowExamParam(2)).toBe(true);
      expect(shouldShowExamParam(4)).toBe(true);

      expect(createExamUrlContext('ccar-f', 1)).toEqual({
        exam: 'ccar-f',
        showExamParam: false,
      });
      expect(createExamUrlContext('demo-f', 2)).toEqual({
        exam: 'demo-f',
        showExamParam: true,
      });
    });
  });

  describe('multi-exam routes (/course, /course/overview, /mocks, /questions)', () => {
    it('emits bare URLs when showExamParam is false (even for non-default exam codes)', () => {
      const ctx = { exam: 'demo-f' as const, showExamParam: false };
      expect(courseHomeHref(ctx)).toBe('/course');
      expect(courseOverviewHref(ctx)).toBe('/course/overview');
      expect(mocksIndexHref(ctx)).toBe('/mocks');
      expect(questionsHref(ctx)).toBe('/questions');
      expect(firstMockOrCourseHref({ ...ctx, firstMockFormId: null })).toBe('/course');
    });

    it('appends ?exam=<code> when showExamParam is true', () => {
      const af = { exam: 'ccar-f' as const, showExamParam: true };
      expect(courseHomeHref(af)).toBe('/course?exam=ccar-f');
      expect(courseOverviewHref(af)).toBe('/course/overview?exam=ccar-f');
      expect(mocksIndexHref(af)).toBe('/mocks?exam=ccar-f');
      expect(questionsHref(af)).toBe('/questions?exam=ccar-f');

      const demo = { exam: 'demo-f' as const, showExamParam: true };
      expect(courseHomeHref(demo)).toBe('/course?exam=demo-f');
      expect(courseOverviewHref(demo)).toBe('/course/overview?exam=demo-f');
      expect(mocksIndexHref(demo)).toBe('/mocks?exam=demo-f');
      expect(questionsHref(demo)).toBe('/questions?exam=demo-f');
      expect(firstMockOrCourseHref({ ...demo, firstMockFormId: null })).toBe('/course?exam=demo-f');
      expect(firstMockOrCourseHref({ ...demo, firstMockFormId: 'demof-mock-1' })).toBe(
        '/mocks/demof-mock-1'
      );
    });
  });

  describe('routes that always omit ?exam=', () => {
    it('never emits ?exam= on home, topics, topic test briefings, mock briefings, or attempt routes', () => {
      expect(homeHref()).toBe('/');
      expect(topicHref('demof-topic-1')).toBe('/topics/demof-topic-1');
      expect(topicTestBriefingHref('demof-topic-1', 'demof-tt-1')).toBe(
        '/topics/demof-topic-1/tests/demof-tt-1'
      );
      expect(mockBriefingHref('demof-mock-1')).toBe('/mocks/demof-mock-1');
      expect(attemptHref('att_123')).toBe('/attempts/att_123');
      expect(attemptResultsHref('att_123')).toBe('/attempts/att_123/results');
      expect(attemptDebriefHref('att_123')).toBe('/attempts/att_123/debrief');
      expect(verifyEmailHref()).toBe('/verify-email');
    });
  });

  describe('lesson routes, shared lessons, visitor first-lesson links & lookup flags', () => {
    it('omits ?exam= when showExamParam is false even for shared lessons and visitor first lessons', () => {
      expect(
        shouldCarryLessonExamParam({
          showExamParam: false,
          isSharedLesson: true,
          isVisitorFirstLesson: true,
          isCourseOpen: true,
        })
      ).toBe(false);

      expect(
        lessonHref('topic-1-1-lesson-1', {
          exam: 'demo-f',
          showExamParam: false,
          isSharedLesson: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1');

      expect(
        lessonHref('topic-1-1-lesson-1', {
          exam: 'ccar-f',
          showExamParam: false,
          isVisitorFirstLesson: true,
          beatId: 'beat_2',
          from: 'lookup',
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_2&from=lookup');
    });

    it('carries ?exam= on shared lessons when showExamParam is true and course is open', () => {
      expect(
        lessonHref('topic-1-1-lesson-1', {
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f');

      expect(
        lessonHref('topic-1-1-lesson-1', {
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
          beatId: 'beat_2',
          from: 'lookup',
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f&beat=beat_2&from=lookup');
    });

    it('omits ?exam= on non-shared course-owned lessons when not a visitor first-lesson link', () => {
      expect(
        lessonHref('demof-lesson-1', {
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: false,
          isVisitorFirstLesson: false,
        })
      ).toBe('/lessons/demof-lesson-1');

      expect(
        lessonHref('ccarp-who-does-each-part', {
          exam: 'ccar-p',
          showExamParam: true,
          isSharedLesson: false,
          beatId: 'beat_1',
          from: 'questions',
        })
      ).toBe('/lessons/ccarp-who-does-each-part?beat=beat_1&from=questions');
    });

    it('keeps ?exam= on visitor first-lesson links when showExamParam is true, even for a course-owned lesson, preserving lookup flags', () => {
      expect(
        lessonHref('ccarp-who-does-each-part', {
          exam: 'ccar-p',
          showExamParam: true,
          isSharedLesson: false,
          isVisitorFirstLesson: true,
        })
      ).toBe('/lessons/ccarp-who-does-each-part?exam=ccar-p');

      expect(
        lessonHref('ccarp-who-does-each-part', {
          exam: 'ccar-p',
          showExamParam: true,
          isSharedLesson: false,
          isVisitorFirstLesson: true,
          beatId: 'beat_3',
          from: 'lookup',
        })
      ).toBe('/lessons/ccarp-who-does-each-part?exam=ccar-p&beat=beat_3&from=lookup');
    });

    it('omits ?exam= on shared lesson links from closed-course attempts', () => {
      expect(
        lessonHref('topic-1-1-lesson-1', {
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
          isCourseOpen: false,
          beatId: 'beat_1',
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_1');
    });
  });

  describe('teachingStepHref, rebuildStoredStepHref, and lessonReturnToHref', () => {
    it('builds Results/Debrief step links with ?exam= only for open shared lessons when 2+ courses are open', () => {
      expect(
        teachingStepHref({
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_2',
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
          isCourseOpen: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f&beat=beat_2');

      expect(
        teachingStepHref({
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_2',
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
          isCourseOpen: false,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_2');

      expect(
        teachingStepHref({
          lessonId: 'demof-lesson-2',
          beatId: 'beat_1',
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: false,
          isCourseOpen: true,
        })
      ).toBe('/lessons/demof-lesson-2?beat=beat_1');

      expect(
        teachingStepHref({
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_2',
          exam: 'ccar-f',
          showExamParam: false,
          isSharedLesson: true,
          isCourseOpen: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_2');
    });

    it('rebuilds stored Fix Round and Daily Questions links ignoring legacy href and defaulting missing exam_id to ccar-f', () => {
      // Fix Round step rebuild for demo-f shared lesson with 2+ open courses
      expect(
        rebuildStoredStepHref({
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_3',
          rowExamId: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f&beat=beat_3');

      // Legacy Fix Round row with null exam_id defaults to ccar-f
      expect(
        rebuildStoredStepHref({
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_3',
          rowExamId: null,
          showExamParam: true,
          isSharedLesson: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=ccar-f&beat=beat_3');

      // Daily Questions rebuild keeps from=questions and exam for shared lessons
      expect(
        rebuildStoredStepHref({
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_1',
          rowExamId: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
          from: 'questions',
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f&beat=beat_1&from=questions');

      // Daily Questions rebuild omits ?exam= when only 1 course is open
      expect(
        rebuildStoredStepHref({
          lessonId: 'topic-1-1-lesson-1',
          beatId: 'beat_1',
          rowExamId: null,
          showExamParam: false,
          isSharedLesson: true,
          from: 'questions',
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_1&from=questions');
    });

    it('builds lesson returnTo preserving view/question or beat/step plus exam when carried', () => {
      expect(
        lessonReturnToHref('topic-1-1-lesson-1', {
          initialBeatId: 'beat_2',
          initialStepNumber: 2,
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f&beat=beat_2&step=2');

      expect(
        lessonReturnToHref('topic-1-1-lesson-1', {
          initialBeatId: 'beat_2',
          initialStepNumber: 2,
          initialView: 'quiz',
          initialQuizQuestionNumber: 2,
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f&view=quiz&question=2');

      expect(
        lessonReturnToHref('ccarp-who-does-each-part', {
          initialBeatId: null,
          initialStepNumber: null,
          initialView: 'complete',
          exam: 'ccar-p',
          showExamParam: true,
          isSharedLesson: false,
          isVisitorFirstLesson: true,
        })
      ).toBe('/lessons/ccarp-who-does-each-part?exam=ccar-p&view=complete');

      expect(
        lessonReturnToHref('demof-lesson-2', {
          initialBeatId: 'beat_1',
          initialStepNumber: 1,
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: false,
        })
      ).toBe('/lessons/demof-lesson-2?beat=beat_1&step=1');
    });
  });

  describe('attempt back links (open vs closed course)', () => {
    it('carries ?exam= on /course and /mocks back links when open and 2+ courses open, and omits when closed or 1 course open', () => {
      expect(
        attemptCourseBackHref({ exam: 'demo-f', showExamParam: true, isCourseOpen: true })
      ).toBe('/course?exam=demo-f');
      expect(
        attemptMocksBackHref({ exam: 'demo-f', showExamParam: true, isCourseOpen: true })
      ).toBe('/mocks?exam=demo-f');

      expect(
        attemptCourseBackHref({ exam: 'demo-f', showExamParam: true, isCourseOpen: false })
      ).toBe('/course');
      expect(
        attemptMocksBackHref({ exam: 'demo-f', showExamParam: true, isCourseOpen: false })
      ).toBe('/mocks');

      expect(
        attemptCourseBackHref({ exam: 'ccar-f', showExamParam: false, isCourseOpen: true })
      ).toBe('/course');
      expect(
        attemptMocksBackHref({ exam: 'ccar-f', showExamParam: false, isCourseOpen: true })
      ).toBe('/mocks');
    });

    it('builds attemptReturnHref omitting ?exam= on briefings and closed-course fallbacks', () => {
      expect(
        attemptReturnHref({
          formKind: 'topic_test',
          formId: 'demof-tt-1',
          topicId: 'demof-topic-1',
          exam: 'demo-f',
          showExamParam: true,
          isCourseOpen: true,
        })
      ).toBe('/topics/demof-topic-1/tests/demof-tt-1');

      expect(
        attemptReturnHref({
          formKind: 'mock_exam',
          formId: 'demof-mock-1',
          topicId: null,
          exam: 'demo-f',
          showExamParam: true,
          isCourseOpen: true,
        })
      ).toBe('/mocks/demof-mock-1');

      expect(
        attemptReturnHref({
          formKind: 'mock_exam',
          formId: 'demof-mock-1',
          topicId: null,
          exam: 'demo-f',
          showExamParam: true,
          isCourseOpen: false,
        })
      ).toBe('/course');

      expect(
        attemptReturnHref({
          formKind: 'topic_test',
          formId: 'demof-tt-1',
          topicId: null,
          exam: 'demo-f',
          showExamParam: true,
          isCourseOpen: true,
        })
      ).toBe('/course?exam=demo-f');
    });
  });

  describe('auth links & signed-out redirects with registered exam forwarding', () => {
    it('encodes target path and ?exam= inside returnTo for sign-in, sign-up, and google links', () => {
      expect(signInHref()).toBe('/sign-in');
      expect(signUpHref()).toBe('/sign-up');
      expect(googleSignInHref()).toBe('/sign-in/google');

      const target = courseHomeHref({ exam: 'demo-f', showExamParam: true });
      expect(signInHref(target)).toBe('/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f');
      expect(signUpHref(target)).toBe('/sign-up?returnTo=%2Fcourse%3Fexam%3Ddemo-f');
      expect(googleSignInHref(target)).toBe('/sign-in/google?returnTo=%2Fcourse%3Fexam%3Ddemo-f');
      expect(signInHref(target, { error: 'service_unavailable' })).toBe(
        '/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f&error=service_unavailable'
      );
    });

    it('builds signed-out redirect returnTo preserving registered exam codes (even hidden) and omitting when absent/null', () => {
      expect(
        signedOutTargetHref({ pathname: '/course', registeredExam: 'demo-f' })
      ).toBe('/course?exam=demo-f');
      expect(
        signedOutSignInRedirectHref({ pathname: '/course', registeredExam: 'demo-f' })
      ).toBe('/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f');

      expect(
        signedOutSignInRedirectHref({ pathname: '/mocks', registeredExam: null })
      ).toBe('/sign-in?returnTo=%2Fmocks');

      expect(
        signedOutSignInRedirectHref({ pathname: '/questions', registeredExam: 'ccdv-f' })
      ).toBe('/sign-in?returnTo=%2Fquestions%3Fexam%3Dccdv-f');

      expect(
        signedOutSignInRedirectHref({
          pathname: '/lessons/topic-1-1-lesson-2',
          registeredExam: 'demo-f',
          extraParams: { beat: 'beat_2', step: '2' },
        })
      ).toBe(
        '/sign-in?returnTo=%2Flessons%2Ftopic-1-1-lesson-2%3Fexam%3Ddemo-f%26beat%3Dbeat_2%26step%3D2'
      );

      expect(
        signedOutSignInRedirectHref({
          pathname: '/lessons/topic-1-1-lesson-2',
          registeredExam: null,
          extraParams: { beat: 'beat_2' },
        })
      ).toBe('/sign-in?returnTo=%2Flessons%2Ftopic-1-1-lesson-2%3Fbeat%3Dbeat_2');
    });
  });

  describe('visitorHeaderHrefs rule', () => {
    it('emits bare /course/overview and /sign-in when showExamParam is false', () => {
      expect(
        visitorHeaderHrefs({
          currentPath: '/course/overview',
          openExam: 'ccar-f',
          showExamParam: false,
        })
      ).toEqual({
        overviewHref: '/course/overview',
        signInHref: '/sign-in',
      });

      expect(
        visitorHeaderHrefs({
          currentPath: '/',
          openExam: 'demo-f',
          showExamParam: false,
        })
      ).toEqual({
        overviewHref: '/course/overview',
        signInHref: '/sign-in',
      });
    });

    it('emits bare /course/overview and /sign-in on / when no open introspect-exam cookie exists even with 2+ courses open', () => {
      expect(
        visitorHeaderHrefs({
          currentPath: '/',
          openExam: null,
          showExamParam: true,
        })
      ).toEqual({
        overviewHref: '/course/overview',
        signInHref: '/sign-in',
      });
    });

    it('emits /course/overview?exam=<code> and /sign-in?returnTo=%2Fcourse%3Fexam%3D<code> on /course/overview and on / with open cookie when showExamParam is true', () => {
      expect(
        visitorHeaderHrefs({
          currentPath: '/course/overview',
          openExam: 'demo-f',
          showExamParam: true,
        })
      ).toEqual({
        overviewHref: '/course/overview?exam=demo-f',
        signInHref: '/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f',
      });

      expect(
        visitorHeaderHrefs({
          currentPath: '/',
          openExam: 'demo-f',
          showExamParam: true,
        })
      ).toEqual({
        overviewHref: '/course/overview?exam=demo-f',
        signInHref: '/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f',
      });
    });

    it('emits bare links on non-home/non-overview visitor headers', () => {
      expect(
        visitorHeaderHrefs({
          currentPath: undefined,
          openExam: 'demo-f',
          showExamParam: true,
        })
      ).toEqual({
        overviewHref: '/course/overview',
        signInHref: '/sign-in',
      });
    });
  });

  describe('addressWithoutLinkedStepHref deep-link cleanup', () => {
    it('strips beat, step, view, question, and from while preserving exam and hash', () => {
      expect(
        addressWithoutLinkedStepHref('topic-1-1-lesson-1', {
          pathname: '/lessons/topic-1-1-lesson-1',
          search: '?exam=demo-f&beat=beat_2&step=2&view=quiz&question=1&from=questions',
          hash: '#top',
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f#top');

      expect(
        addressWithoutLinkedStepHref('topic-1-1-lesson-1', {
          pathname: '/lessons/topic-1-1-lesson-1',
          search: '?beat=beat_2&from=lookup',
          hash: '',
        })
      ).toBe('/lessons/topic-1-1-lesson-1');
    });

    it('returns null when no deep-link params exist or pathname does not match lessonId', () => {
      expect(
        addressWithoutLinkedStepHref('topic-1-1-lesson-1', {
          pathname: '/lessons/topic-1-1-lesson-1',
          search: '?exam=demo-f',
          hash: '',
        })
      ).toBeNull();

      expect(
        addressWithoutLinkedStepHref('topic-1-1-lesson-1', {
          pathname: '/lessons/other-lesson',
          search: '?exam=demo-f&beat=beat_1',
          hash: '',
        })
      ).toBeNull();
    });
  });
});
