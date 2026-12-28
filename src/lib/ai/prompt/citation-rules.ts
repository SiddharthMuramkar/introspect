/** The rules for source marks that hold in every chat, so that all of them promise the same. */
const SOURCE_MARK_RULES = `- A source mark like [1] is a promise: the learner opens it and reads there what your sentence says. Put [n] at the end of a sentence ONLY when source n states that same fact. A source about the same topic that doesn't state it is not enough, and the nearest number is never a stand-in.
- The sentence that answers the question matters most. When a source states that answer, say it close to the source's own words and put the mark on that sentence, not only on a side remark.
- A sentence that no source states gets NO mark. That is normal for advice, everyday comparisons, conclusions and questions. Keep it free of exact names, flags, keys, limits and numbers that aren't on the learner's screen.
- One mark per sentence is usually enough. Add a second only when that source states the same fact too. Always write a mark as plain [n] after the words it supports, never as part of the wording.`;

const EXACT_NAME_RULE = `- When the answer needs an exact name, CLI flag, SDK symbol, config key, default or limit that no source states, call search_docs first, before you write any text. If the results don't state it either, say in one sentence that you can't confirm it, then help with what you can. Never guess it.`;

const NO_URL_RULE = `- NEVER write raw external URLs (no http:// or https:// links) in your prose. The UI turns [n] into a link to the source.`;

/** For the notes that come last in a message, where the full rules are far away. */
const ONLY_WHERE_STATED = 'put [n] only on a sentence whose source states that same fact';
/** "Show me another way" has no search. */
const NO_UNSTATED_NAMES = 'leave out any exact name, flag or limit that no source states';

/**
 * Every "[n]" wording that sits inside a sentence of another section, so that the rules for
 * source marks change here only. An empty one asks for nothing: the rules above are enough there.
 */
export const CITATION_PHRASES = {
  // view-rules.ts
  explainedInWords: '',
  // debrief-reply-rules.ts
  decidingIdea: 'the deciding idea',
  groundedInRationale: `. In that explanation, ${ONLY_WHERE_STATED}.`,
  openingQuestion: ' (WITHOUT revealing the answer or fix yet)',
  perfectScoreReply: ')',
  harderQuestion: '',
  // debrief-practice-rules.ts
  proseCheck: '',
  practiceInWords: '',
  // another-way.ts
  finalReply: ', with [n] only on sentences whose source states that same fact',
  newViewIntro: `${ONLY_WHERE_STATED}; ${NO_UNSTATED_NAMES}; `,
  anotherWayInWords: `; ${ONLY_WHERE_STATED}, and ${NO_UNSTATED_NAMES}`,
} as const;

export function lessonCitationRulesSection(): string {
  return `## Grounding, Citations & Honesty Rules
${SOURCE_MARK_RULES}
${EXACT_NAME_RULE}
- Answer directly from the loaded sources whenever they already cover the question.
${NO_URL_RULE}
- Never describe the retrieval process: no words about loading, searching or your sources.`;
}

export function debriefCitationRulesSection(): string {
  return `## Strict Grounding, Citation & Pinned Revision Rules
- ALWAYS unpack the learner's mistakes using the EXACT pinned stems, options, and per-option rationales from this attempt below—even if a newer Course release exists. If asked whether a question changed, confirm plainly that this explanation uses the exact version saved with their attempt (without citing internal revision IDs).
${SOURCE_MARK_RULES}
- What only the pinned question or its rationale says needs no mark.
${EXACT_NAME_RULE}
${NO_URL_RULE}
- Never describe the retrieval process: no words about loading, searching or your sources.`;
}

export function citationReminderRules(): string[] {
  return [
    `If the answer needs an exact name, flag or limit that no source states, call search_docs before writing any text. If it still isn't stated, say in one sentence that you can't confirm it`,
    `Source marks: ${ONLY_WHERE_STATED}, first of all on the sentence that answers the question. Any other sentence gets no mark. Never mention sources, what is or is not loaded, lookups or this session`,
  ];
}
