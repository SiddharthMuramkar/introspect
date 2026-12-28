import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';

const LESSONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../content/lessons');

const LessonFileSchema = z.object({
  title: z.string(),
  learner_title: z.string().optional(),
  teaching_beats: z.array(
    z.object({
      title: z.string(),
      target_concept: z.string(),
      learner: z
        .object({ title: z.string(), explain: z.string(), try_it: z.string().optional() })
        .optional(),
    })
  ),
});

const lessonFiles = new Map<string, string>();
const steps = new Map<string, string>();

/** The Step as the Learner sees it, plus the idea it teaches, as plain text for the grader. */
export function describeStep(lessonId: string, step: number): string {
  const key = `${lessonId}:${step}`;
  const known = steps.get(key);
  if (known) return known;
  if (!lessonFiles.size) {
    for (const file of readdirSync(LESSONS_DIR, { recursive: true, encoding: 'utf8' })) {
      if (file.endsWith('.yaml')) lessonFiles.set(path.basename(file, '.yaml'), path.join(LESSONS_DIR, file));
    }
  }
  const file = lessonFiles.get(lessonId);
  if (!file) throw new Error(`There is no Lesson ${lessonId}.`);
  const lesson = LessonFileSchema.parse(parse(readFileSync(file, 'utf8')));
  const beat = lesson.teaching_beats[step - 1];
  if (!beat) throw new Error(`Lesson ${lessonId} has no Step ${step}.`);
  const text = [
    `Lesson: ${lesson.learner_title ?? lesson.title}`,
    `Step ${step} of ${lesson.teaching_beats.length}: ${beat.learner?.title ?? beat.title}`,
    `Idea of this Step: ${beat.target_concept.trim()}`,
    ...(beat.learner ? [`Text on the page:\n${beat.learner.explain.trim()}`] : []),
    ...(beat.learner?.try_it ? [`Exercise on the page: ${beat.learner.try_it.trim()}`] : []),
  ].join('\n\n');
  steps.set(key, text);
  return text;
}
