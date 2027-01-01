import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  SWEEP_REPO_ROOT,
  readCourseManifestFileList,
  resolveCourseSweepPaths,
  resolveSweepCourses,
  walkCourseYamlFiles,
} from '../helpers/course-registry';
import { resolveCourseCopyRules, scanLessonYamlForBannedTerms } from '../helpers/learner-copy-scanner';

interface RawLessonYaml {
  lesson_id: string;
  learner_title?: string;
  widget_asset_ids?: string[];
  teaching_beats?: Array<{
    beat_id: string;
    asset_ids?: string[];
    learner?: {
      title?: string;
      explain?: string;
      starters?: string[];
    };
  }>;
}

function countWordsIncludingCode(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

describe('General Step-text & widget rules across all registered courses (#210)', () => {
  it('enforces 4 Steps, 60–120 words including code, 3 starters, 1 Interactive Widget/Step, learner titles, and 0 banned terms across every Lesson of every registered course (without skipping topic-1-1-lesson-1)', () => {
    const courses = resolveSweepCourses();
    expect(courses.length).toBeGreaterThan(0);

    for (const course of courses) {
      const paths = resolveCourseSweepPaths(course);
      const manifest = readCourseManifestFileList(course);
      const lessonFilesOnDisk = walkCourseYamlFiles(paths.lessonsDir);

      expect(manifest.lessons, `${course.examCode} manifest lessons count`).toHaveLength(
        course.expectedLessonCount
      );
      expect(lessonFilesOnDisk, `${course.examCode} disk lessons count`).toHaveLength(
        course.expectedLessonCount
      );

      const assetIdsOnDisk = new Set<string>();
      for (const assetFile of walkCourseYamlFiles(paths.assetsDir)) {
        const parsed = parseYaml(fs.readFileSync(assetFile, 'utf8')) as {
          asset_id?: unknown;
        } | null;
        if (typeof parsed?.asset_id === 'string' && parsed.asset_id.trim()) {
          assetIdsOnDisk.add(parsed.asset_id.trim());
        }
      }

      let totalSteps = 0;
      const checkedLessonIds = new Set<string>();

      for (const relLessonPath of manifest.lessons) {
        const absLessonPath = path.join(paths.contentDir, relLessonPath);
        const rawYaml = fs.readFileSync(absLessonPath, 'utf8');
        const repoRelPath = path.relative(SWEEP_REPO_ROOT, absLessonPath).replace(/\\/g, '/');
        const lesson = parseYaml(rawYaml) as RawLessonYaml;

        checkedLessonIds.add(lesson.lesson_id);

        expect(
          typeof lesson.learner_title === 'string' && lesson.learner_title.trim().length > 0,
          `${course.examCode}:${lesson.lesson_id} missing learner_title`
        ).toBe(true);

        const beats = lesson.teaching_beats ?? [];
        expect(beats, `${course.examCode}:${lesson.lesson_id} must have 4 Steps`).toHaveLength(4);
        totalSteps += beats.length;

        const lessonWidgetSet = new Set(lesson.widget_asset_ids ?? []);

        for (const beat of beats) {
          const stepLabel = `${course.examCode}:${lesson.lesson_id}/${beat.beat_id}`;

          // Learner Step title present
          expect(
            typeof beat.learner?.title === 'string' && beat.learner.title.trim().length > 0,
            `${stepLabel} missing learner.title`
          ).toBe(true);

          // 60–120 words including code
          const explain = beat.learner?.explain ?? '';
          const wordCount = countWordsIncludingCode(explain);
          expect(
            wordCount,
            `${stepLabel} learner.explain word count (${wordCount}) must be >= 60`
          ).toBeGreaterThanOrEqual(60);
          expect(
            wordCount,
            `${stepLabel} learner.explain word count (${wordCount}) must be <= 120`
          ).toBeLessThanOrEqual(120);

          // Exactly 3 starters
          const starters = beat.learner?.starters ?? [];
          expect(starters, `${stepLabel} must have 3 starters`).toHaveLength(3);
          for (const starter of starters) {
            expect(
              typeof starter === 'string' && starter.trim().length > 0,
              `${stepLabel} empty starter`
            ).toBe(true);
          }

          // Exactly 1 Interactive Widget per Step, resolvable on disk and in widget_asset_ids
          const stepAssetIds = beat.asset_ids ?? [];
          expect(stepAssetIds, `${stepLabel} must have 1 Interactive Widget`).toHaveLength(1);
          const widgetId = stepAssetIds[0];
          expect(
            assetIdsOnDisk.has(widgetId),
            `${stepLabel} widget ${widgetId} missing on disk`
          ).toBe(true);
          expect(
            lessonWidgetSet.has(widgetId),
            `${stepLabel} widget ${widgetId} missing from widget_asset_ids`
          ).toBe(true);
        }

        // Banned terms scanner (#104 exam-word rule, #202 API-economics rule), with the exam words
        // and the token policy that the course's own exam contract sets
        const scan = scanLessonYamlForBannedTerms(
          repoRelPath,
          rawYaml,
          resolveCourseCopyRules(course)
        );
        expect(
          scan.violations,
          `${course.examCode}:${lesson.lesson_id} banned-term violations`
        ).toEqual([]);
      }

      expect(totalSteps, `${course.examCode} total Step count`).toBe(course.expectedStepCount);
      if (course.examCode === 'ccar-f') {
        expect(checkedLessonIds.has('topic-1-1-lesson-1')).toBe(true);
        expect(checkedLessonIds.size).toBe(38);
      } else if (course.examCode === 'demo-f') {
        expect(checkedLessonIds.has('demof-core-requests-lesson-1')).toBe(true);
      }
    }
  });
});
