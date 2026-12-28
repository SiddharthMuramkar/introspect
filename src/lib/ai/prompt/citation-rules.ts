/** The rules for source marks that hold in every chat, so that all of them promise the same. */
const SOURCE_MARK_RULES = `- A source mark like [1] is a promise: the learner opens it and reads there what your sentence says. End a sentence with [n] ONLY when source n states that same fact. A source about the same topic is not enough.
- Place inline citation brackets immediately before punctuation with a single leading space and no trailing space before the period or surrounding em-dashes (for example, \`...exists [2].\`, never \`...exists [2] .\` or \`— [2] —\`).
- When a source states the answer to the question, say it close to the source's words and put the mark on that sentence, not just on a side remark.
- A sentence that no source states gets NO mark. Keep it free of exact names, flags, limits and numbers that aren't on screen.`;

const EXACT_NAME_RULE = `- When the answer needs an exact name, flag, config key, default or limit that no source states, call search_docs first. If the results don't state it either, say in one sentence that you can't confirm it. Never guess.`;

const NO_URL_RULE = `- NEVER write raw URLs (http:// or https://).`;

const NO_PROCESS_RULE = `- Never mention loading, searching or your sources.`;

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
- Answer from the loaded sources when they cover the question.
${NO_URL_RULE}
${NO_PROCESS_RULE}`;
}

export function debriefCitationRulesSection(): string {
  return `## Strict Grounding, Citation & Pinned Revision Rules
- ALWAYS unpack the learner's mistakes using the EXACT pinned stems, options, and per-option rationales from this attempt below—even if a newer Course release exists. If asked whether a question changed, confirm plainly that this explanation uses the exact version saved with their attempt (without citing internal revision IDs).
${SOURCE_MARK_RULES}
- What only the pinned question or its rationale says needs no mark.
${EXACT_NAME_RULE}
${NO_URL_RULE}
${NO_PROCESS_RULE}`;
}

export function citationReminderRules(): string[] {
  return [
    `If the answer needs an exact name, flag or limit that no source states, call search_docs before writing any text; if nothing states it, say in one sentence that you can't confirm it`,
    `Put [n] only on a sentence whose source states that same fact, above all on the one that answers. Never mention sources, what is or is not loaded, lookups or this session`,
  ];
}
