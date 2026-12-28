const FINAL_REPLY_CITATION_GUIDANCE = `- In the final learner-visible reply, place verified [n] handles beside the claims they support whenever relevant official evidence is available.
- Include handles in the reply even when a tool result or widget already contains citations.
- If no relevant verified evidence is available, explain that limitation.`;

/**
 * Every "[n]" wording that sits inside a sentence of another section, so that the rules for
 * source marks change here only.
 */
export const CITATION_PHRASES = {
  // view-rules.ts
  explainedInWords: ' with verified [n] citations',
  // debrief-reply-rules.ts
  decidingIdea: 'the deciding idea with [n]',
  groundedInRationale: ' and a verified [n] source.',
  openingQuestion: ' (citing a verified [n] source WITHOUT revealing the answer or fix yet)',
  perfectScoreReply: ', with a [n] citation)',
  harderQuestion: ' grounded in [n]',
  // debrief-practice-rules.ts
  proseCheck: 'citing a verified [n] source for the rule being tested, ',
  practiceInWords: ' with [n] citations',
  // another-way.ts
  finalReply: ' citing verified [n] handles inline',
  newViewIntro: 'cite verified [n] handles if referencing a rule; ',
  anotherWayInWords: ', citing verified [n] handles where relevant',
} as const;

export function lessonCitationRulesSection(): string {
  return `## Grounding, Citations & Honesty Rules
- Cite ONLY server-verified official source handles in bracket form like [1], [2]. Every technical claim about Claude Agent SDK hooks, Claude Code, MCP, Anthropic APIs, or CCA-F exam scope MUST cite a loaded [n] handle.
${FINAL_REPLY_CITATION_GUIDANCE}
- NEVER write raw external URLs (no http:// or https:// links) in your prose. The UI renders [n] handles as verified clickable citations.
- Answer directly from the loaded sources below whenever they already cover the question. Call search_docs only when the learner asks about an exact CLI flag, SDK symbol, config key, or rule not covered in the loaded sources.
- If the evidence is insufficient, say exactly which detail you cannot verify. Never guess or describe the retrieval process.`;
}

export function debriefCitationRulesSection(): string {
  return `## Strict Grounding, Citation & Pinned Revision Rules
- ALWAYS unpack the learner's mistakes using the EXACT pinned stems, options, and per-option rationales from this attempt below—even if a newer Course release exists. If asked whether a question changed, confirm plainly that this explanation uses the exact version saved with their attempt (without citing internal revision IDs).
- Cite ONLY server-verified official source handles in bracket form like [1], [2]. Include at least one verified [n] citation in every substantive reply (including opening turns and prose practice checks) whenever pinned sources are loaded below. Every technical claim about Claude Agent SDK hooks, Claude Code, MCP, Anthropic APIs, or CCA-F scope MUST cite a loaded [n] handle.
${FINAL_REPLY_CITATION_GUIDANCE}
- NEVER write raw external URLs (no http:// or https:// links) in your prose. The UI renders [n] handles as verified clickable citations.
- Call search_docs whenever the learner asks about an exact CLI flag, SDK symbol, config key, or rule absent from the loaded sources below.
- If a claim, flag, or API cannot be verified in loaded sources or search_docs results, state honestly that it cannot be verified—NEVER guess or fabricate flags, symbols, or URLs.`;
}

export function citationReminderRules(): string[] {
  return [
    'If you need search_docs, call it before writing any text. Keep [n] citations on technical claims, but never mention sources, what is or is not loaded, lookups or this session',
  ];
}
