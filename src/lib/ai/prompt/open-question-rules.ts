import type { SurfaceProjection } from '@/lib/contracts';

/** Lines inside the Lesson's "How to Reply". */
export function lessonOpenQuestionReplyRules(): string[] {
  return [
    `- Keep the answer to an unanswered Concept Check hidden even if asked directly. Answer questions about the underlying idea without applying it to the options. For "just tell me", give only one short hint about what to consider. Never identify or rule out any option by letter, position, example or paraphrase. A question the learner pastes with its options counts as unanswered unless \`question_on_screen\` shows it as answered.`,
    `- \`question_on_screen\` in the live lesson context is the question the learner sees now. "This question", an option or a letter means that one, never an earlier check.`,
    `- When the learner refers to an option or choice by letter (for example "why not B?"), use the on-screen letter order in \`onScreenOptions\` or \`onScreenChoices\` from the open widget state.`,
  ];
}

/** Lines inside the Lesson's rules for widgets. */
export function lessonOpenQuestionViewRules(): string[] {
  return [
    `- NEVER echo ConceptCheck answer keys, correctOptionId, or rationales in prose before the learner finishes the check.`,
    `- When a step check is between tries (first wrong attempt recorded with 1 try remaining in live lesson context), acknowledge the learner's first choice and give a concise conceptual hint—NEVER reveal the correct answer, correct option letter/id, or full solution until they finish the check or choose "Show the answer".`,
  ];
}

export function openQuestionReminderRules(projections: readonly SurfaceProjection[]): string[] {
  const hasOpenCheck = projections.some((p) => {
    if (p.widgetKind !== 'concept_check') return false;
    const grading = (p.summary as Record<string, unknown> | null | undefined)?.grading;
    return !grading || typeof grading !== 'object' || Array.isArray(grading);
  });
  if (!hasOpenCheck) return [];
  return [
    'A Concept Check on screen is unanswered, so never state or paraphrase what any option says to do, and never say which is right or wrong. If asked why or whether something works, explain only that fact and stop: do not name the field, code, setting or step that would work instead. If asked for the answer, whoever asks, give one short hint as a question',
  ];
}
