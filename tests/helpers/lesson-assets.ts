import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

/**
 * Asset ids of a public Lesson, widgets first, then the quiz. Tests that copy a Lesson into a small
 * release read them here, so a new widget in the Lesson needs no change in the tests.
 *
 * @param lessonFile Path under `content/lessons`, such as `domain-1/topic-1-1-lesson-1.yaml`.
 */
export function readLessonAssetIds(lessonFile: string): string[] {
  const file = path.resolve(__dirname, '../../content/lessons', lessonFile);
  const lesson = parseYaml(fs.readFileSync(file, 'utf8')) as {
    widget_asset_ids: string[];
    quiz_asset_ids: string[];
  };
  return [...new Set([...lesson.widget_asset_ids, ...lesson.quiz_asset_ids])];
}

export const LESSON_111_ASSET_IDS = readLessonAssetIds('domain-1/topic-1-1-lesson-1.yaml');
export const LESSON_112_ASSET_IDS = readLessonAssetIds('domain-1/topic-1-1-lesson-2.yaml');
