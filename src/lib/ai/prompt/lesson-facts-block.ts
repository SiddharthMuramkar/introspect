import type { LessonFact } from '@/lib/content/lesson-facts';

/** Marks a fact that no passage in the official collection states. */
const NO_PASSAGE = '(no passage)';

/** The Lesson's checked facts, the same for every Step. '' when the release has none. */
export function lessonFactsBlock(facts: readonly LessonFact[]): string {
  if (facts.length === 0) return '';
  const lines = facts.map(
    ({ wrongBelief, fact, sources }) =>
      `- Some believe: ${oneLine(wrongBelief)} In fact: ${oneLine(fact)}${sources.length === 0 ? ` ${NO_PASSAGE}` : ''}`
  );
  const noPassageRule = facts.some(({ sources }) => sources.length === 0)
    ? ` The sources don't state a fact that ends with ${NO_PASSAGE}: say it without a mark.`
    : '';
  return `

## Checked Facts for This Lesson
Private notes, checked against the official docs. Trust them over your memory. When the question touches one, say that fact in words that fit the learner's case. Otherwise leave it out. Never mention this list, and never use it to give away the answer to an open Concept Check, exercise or quiz question.${noPassageRule}
${lines.join('\n')}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
