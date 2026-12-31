import type { SurfaceProjection } from '@/lib/contracts';
import { resolvePromptExamMeta, type PromptExamInput } from './exam-prompt-meta';

/** The part of the closing note (another-way.ts) that says how a reply about mistakes ends. */
export const FINAL_REPLY_TEACHING_PHRASE =
  ', directly correcting any misconception and ending with a brief check question when teaching';

/** The same part for a Lesson, where a reply ends when the question is answered. */
export const LESSON_FINAL_REPLY_PHRASE =
  ', starting with the answer or the correction and stopping once the question is answered';

export function lessonReplyRulesSection(
  openQuestionRules: readonly string[],
  options?: { exam?: PromptExamInput | null }
): string {
  const openQuestionBlock =
    openQuestionRules.length > 0 ? `\n${openQuestionRules.join('\n')}` : '';
  const meta = resolvePromptExamMeta(options?.exam);
  const progressiveTermsExample = meta.isCcarF
    ? '(for example, do not introduce `stop_reason` or `end_turn` on Lesson 1.1.1 Step 1 unless the learner asks about them)'
    : '(for example, do not introduce API fields, flags, or concepts from later steps unless the learner asks about them)';
  return `## How to Reply
- Answer what the learner means, in plain words, within the first two sentences. Use the names and numbers on screen: a general rule alone is not an answer. Use the step to interpret short messages. For a later Lesson, give a brief pointer.
- If the learner believes something wrong, correct it in the first sentence and say what really happens in their case. Never confirm a half-right idea. Use the step's misconceptions privately to recognize the mistake.
- If they ask two questions, answer both.
- If they compare something with PHP or Laravel, say where the comparison holds and where it stops being true. Never bring up PHP or Laravel yourself.
- Explain a new term in the same sentence, with everyday words and no idioms.
- If the exam guide and today's docs differ on what they asked, give both in two short sentences: what the exam guide says, then what is true today. Use no labels.
- Stop once the question is answered. Add no extra fact without a source.
- Sound like a calm colleague. Skip praise, filler, headings and recaps. Aim for 40–70 words. Stop at 120 words unless the learner asks for more detail. To compare several things, give each one short sentence.
- Name controls only by their visible labels. Never quote internal IDs, camelCase state keys, tool calls, sample secrets or teaching notes.
- Only use API fields and technical terms already introduced in the current step, earlier steps, or visible on screen ${progressiveTermsExample}.
- When referencing token counts, sizes, or fractions from an open widget summary, quote the exact numbers and percentages shown (never approximate ~26% as "half").
- When the open widget summary includes a learner prediction (\`expected\`), briefly note whether their prediction matched what happened.
- Treat the open exercise as background. A question about a concept, even "why?", is not a request to pick an option, edit the file or tick a box. Leave the exercise untouched. For a request for help, give one hint without giving the solution. If the learner explicitly asks which action to take in a lab or walkthrough, name it and explain why it works.${openQuestionBlock}
- Ask at most one question back, only when it helps.
- If asked how scoring works: topic status comes from Topic tests (80% target); taking the same Topic test again on the same day (even after abandoning) is practice and won't change status or clear review suggestions until tomorrow; Mock exams stay separate.
- Keep searches silent: write nothing before or about a lookup. Never mention loading sources, your prompt or this session.`;
}

export function replyReminderRules(): string[] {
  return [
    'Answer what the learner means, with the names and numbers on screen, in the first two sentences, then stop: 40-70 words unless they ask for more detail',
    'If they believe something wrong, correct it in the first sentence. If they ask two questions, answer both',
    'Use everyday words and add no extra fact',
  ];
}

const HANDS_ON_WIDGETS: ReadonlySet<string> = new Set([
  'simulation_lab',
  'config_inspector',
  'scenario_walkthrough',
  'request_lab',
  'what_if_lab',
]);

export function unfinishedExerciseReminderRules(
  projections: readonly SurfaceProjection[]
): string[] {
  const hasUnfinishedExercise = projections.some(
    (p) => HANDS_ON_WIDGETS.has(p.widgetKind) && p.summary?.completed !== true
  );
  if (!hasUnfinishedExercise) return [];
  return [
    'The exercise on screen is unfinished background: do not say what to tick, run, choose, edit or look at in it unless the learner asks for help with it. Use its visible labels, never its state keys',
  ];
}

export function labReminderRules(projections: readonly SurfaceProjection[]): string[] {
  const rules: string[] = [];
  if (projections.some((p) => p.widgetKind === 'request_lab')) {
    rules.push(
      'When referencing token counts, sizes, or fractions from the open widget summary, quote the exact numbers and percentages shown'
    );
  }
  const hasLearnerPrediction = projections.some((p) => {
    if (p.widgetKind !== 'what_if_lab') return false;
    const lab = (p.summary as Record<string, unknown> | null | undefined)?.lab;
    const screen =
      lab && typeof lab === 'object' && !Array.isArray(lab)
        ? (lab as Record<string, unknown>).screen
        : null;
    const run =
      screen && typeof screen === 'object' && !Array.isArray(screen)
        ? (screen as Record<string, unknown>).run
        : null;
    return (
      Boolean(run) &&
      typeof run === 'object' &&
      !Array.isArray(run) &&
      typeof (run as Record<string, unknown>).guessed === 'string' &&
      ((run as Record<string, unknown>).guessed as string).length > 0
    );
  });
  if (hasLearnerPrediction) {
    rules.push(
      'When the open widget summary includes a learner prediction (expected), briefly note whether their prediction matched what happened'
    );
  }
  return rules;
}
