/**
 * Shared pure ordering helper for a Topic's Lessons and Topic Tests.
 *
 * Mid-topic tests that declare `afterLessonId` sit immediately after that Lesson
 * in the Topic's sequence. Tests without `afterLessonId` (or whose `afterLessonId`
 * does not match a Lesson in the Topic) sit after all Lessons in their given order.
 */

export interface OrderableTopicLesson {
  lessonId: string;
}

export interface OrderableTopicTest {
  formId: string;
  afterLessonId?: string | null;
}

export type InterleavedTopicEntry<
  TLesson extends OrderableTopicLesson,
  TTest extends OrderableTopicTest,
> =
  | {
      kind: 'lesson';
      lesson: TLesson;
    }
  | {
      kind: 'topic_test';
      test: TTest;
      isAnchored: boolean;
      isFirstTrailingTest: boolean;
    };

export function buildTopicContentSequence<
  TLesson extends OrderableTopicLesson,
  TTest extends OrderableTopicTest,
>(
  lessons: readonly TLesson[],
  topicTests: readonly TTest[]
): InterleavedTopicEntry<TLesson, TTest>[] {
  const lessonIdSet = new Set(lessons.map((l) => l.lessonId));
  const testsByAfterLessonId = new Map<string, TTest[]>();
  const trailingTests: TTest[] = [];

  for (const test of topicTests) {
    const anchor = typeof test.afterLessonId === 'string' ? test.afterLessonId.trim() : '';
    if (anchor && lessonIdSet.has(anchor)) {
      const list = testsByAfterLessonId.get(anchor) ?? [];
      list.push(test);
      testsByAfterLessonId.set(anchor, list);
    } else {
      trailingTests.push(test);
    }
  }

  const sequence: InterleavedTopicEntry<TLesson, TTest>[] = [];

  for (const lesson of lessons) {
    sequence.push({ kind: 'lesson', lesson });
    const anchored = testsByAfterLessonId.get(lesson.lessonId);
    if (anchored) {
      for (const test of anchored) {
        sequence.push({
          kind: 'topic_test',
          test,
          isAnchored: true,
          isFirstTrailingTest: false,
        });
      }
    }
  }

  for (let i = 0; i < trailingTests.length; i++) {
    sequence.push({
      kind: 'topic_test',
      test: trailingTests[i],
      isAnchored: false,
      isFirstTrailingTest: i === 0,
    });
  }

  return sequence;
}
