import {
  deduplicateLessonGuideDifferences,
  type LessonFact,
  type LessonGuideDifference,
} from '@/lib/content/lesson-facts';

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

/**
 * Additional Exam Guide vs. Today's Docs differences taught by this Lesson (#187),
 * deduplicated against `checked_facts` so the Tutor always knows both sides without
 * repeating notes already included above. '' when none remain after deduplication.
 */
export function lessonGuideDifferencesBlock(
  differences: readonly LessonGuideDifference[],
  facts: readonly LessonFact[] = [],
  options?: { guideVersion?: string } | string
): string {
  const uniqueDiffs = deduplicateLessonGuideDifferences(differences, facts);
  if (uniqueDiffs.length === 0) return '';
  const rawVersion = typeof options === 'string' ? options : options?.guideVersion;
  const guideVersion = rawVersion?.trim().replace(/^v/i, '') || '1.2';
  const lines = uniqueDiffs.map(
    ({ situation, examGuideSays, todaySays }) =>
      `- ${oneLine(situation)} — Exam guide: ${oneLine(examGuideSays)} Today: ${oneLine(todaySays)}`
  );
  return `

## Exam Guide vs. Today's Docs for This Lesson
Private notes comparing exam guide v${guideVersion} with today's official docs. When the learner's question touches one, clearly state BOTH what the exam guide says (for the exam) and what today's docs say (for work), in plain words. Otherwise leave it out. Never mention this list, and never use it to give away the answer to an open Concept Check, exercise or quiz question.
${lines.join('\n')}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
