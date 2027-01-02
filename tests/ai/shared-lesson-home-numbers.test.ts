import { describe, expect, it } from 'vitest';
import { lessonIdentitySection, lessonStepsSection } from '@/lib/ai/prompt/lesson-outline';
import { getExamContract } from '@/lib/content/exam-contracts';
import { loadContentRelease } from '@/lib/content/loader';
import type { PublicLessonDTO } from '@/lib/content/projections';
import { parseTeachingBeats } from '@/lib/lesson/session-service';

/**
 * A Shared Lesson keeps its Home title and numbers ("Topic 5.1 · Lesson 2: …", "Lesson 1.4.2").
 * Those places don't exist in another Course, so the Tutor there must never be told about them.
 */
const HOME_NUMBER = /\b(?:Topic|Lesson|Task Statement)\s+\d\.\d(?:\.\d)?/;

describe('the Developer Foundations Tutor and Architect Foundations Lesson numbers', () => {
  it('names every Shared Lesson the way the Learner sees it', async () => {
    const exam = getExamContract('ccdv-f', '1.1');
    const release = await loadContentRelease({
      dir: 'content/courses/ccdv-f',
      requireApprovals: false,
      publicOnly: true,
    });
    const shared = release.lessons.filter((bundle) => bundle.sharedCopy);
    expect(shared.length).toBeGreaterThan(0);

    const found = shared.flatMap((bundle) => {
      const lesson = bundle.sharedCopy!.effectiveLesson;
      const dto = {
        lessonId: lesson.lesson_id,
        contentReleaseId: 'rel_test',
        title: lesson.title,
        learnerTitle: lesson.learner_title ?? null,
        blueprint: lesson as unknown as Record<string, unknown>,
        homeExamId: bundle.sharedCopy!.homeExamId,
        courseFitJson: bundle.sharedCopy!.courseFit as unknown as Record<string, unknown>,
      } as unknown as PublicLessonDTO;
      const prompt = [
        lessonIdentitySection(dto, { exam }),
        lessonStepsSection(parseTeachingBeats(dto.blueprint)),
      ].join('\n');
      expect(prompt).toContain(`during "${lesson.learner_title}"`);
      const match = HOME_NUMBER.exec(prompt);
      return match ? [`${lesson.lesson_id}: …${prompt.slice(Math.max(0, match.index - 60), match.index + 60)}…`] : [];
    });
    expect(found).toEqual([]);
  });
});
