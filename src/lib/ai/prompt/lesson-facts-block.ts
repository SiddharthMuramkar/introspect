import type { LessonFact } from '@/lib/content/lesson-facts';

/**
 * The Lesson's checked facts, placed after the misconceptions and before the sources.
 * #156 writes the text, starting with a blank line and its heading; there are no facts yet.
 */
export function lessonFactsBlock(_facts: readonly LessonFact[]): string {
  return '';
}
