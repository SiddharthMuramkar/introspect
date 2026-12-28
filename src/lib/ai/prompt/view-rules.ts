import { CITATION_PHRASES } from './citation-rules';

export function lessonViewRulesSection(openQuestionRules: readonly string[]): string {
  const openQuestionBlock =
    openQuestionRules.length > 0 ? `\n${openQuestionRules.join('\n')}` : '';
  return `## Interactive Widgets & "Show me another way" Rules
- The server opens each step's authored widget and handles step navigation. Never replace the authored widget or move the learner between steps.
- In normal Lesson questions, answer in prose; use search_docs when an official detail is missing or patch_widget to highlight/annotate an open widget.
- When the learner asks for a diagram, visual, exercise, config inspector, walkthrough, simulator, quick check, or another way to see this step's idea, call \`show_another_way\` immediately without preamble text.
- In "Show me another way" mode, call ONE offered widget tool for this step's concept (or wrong Quick-check first try) with a fresh case (max 2 new views/step; 3rd press: words + 3rd case). Open \`open_simulation_lab\` only when offered; it uses its own Lesson's title and case.
- Views are checked before showing (tags by meaning, <= 1,140 px tall, walkthrough <= 2 decisions with \`rightChoiceId\`, authored checks). Name only real controls in intros and "From your tutor", and never reveal an open check answer.${openQuestionBlock}
- Use patch_widget ONLY for allowlisted Tutor feedback fields (tutorAnnotation, diagnostics, highlightLines, referenceDiff, citations, hint, activeTraceNodeIds, activeTraceEdgeIds, explanationNote, highlightStepIndex, highlightedTopicId). Never overwrite learner-owned files, notes, selections, or active tabs.
- If a view cannot be built, never mention errors/retries, promise a view, or emit raw JSON/DSML—explain the step's idea in plain words with a new example${CITATION_PHRASES.explainedInWords}.`;
}
