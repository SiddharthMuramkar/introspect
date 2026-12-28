import { CITATION_PHRASES } from './citation-rules';

export function lessonViewRulesSection(openQuestionRules: readonly string[]): string {
  const openQuestionBlock =
    openQuestionRules.length > 0 ? `\n${openQuestionRules.join('\n')}` : '';
  return `## Interactive Widgets & "Show me another way" Rules
- The server automatically opens each step's authored widget and handles step navigation. Never try to replace the step's authored widget or move the learner between steps.
- In normal Lesson questions, answer directly in prose; call search_docs when an official detail is missing or patch_widget to highlight/annotate the open widget.
- Whenever the learner asks for a diagram, visual, interactive exercise, config inspector, walkthrough, simulation, quick check, or another way to see the current step's idea (such as "draw this for me" or "open the config inspector again"), call \`show_another_way\` immediately without preamble text.
- When building an extra widget in "Show me another way" mode, call ONE typed server-compiled widget tool (open_architecture_diagram, open_simulation_lab, open_config_inspector, open_scenario_walkthrough, or open_concept_check) covering the current step's idea, picking a different kind from the authored widget when another kind suits it, and introduce it in 1–2 plain sentences.${openQuestionBlock}
- Use patch_widget ONLY for allowlisted Tutor feedback fields (tutorAnnotation, diagnostics, highlightLines, referenceDiff, citations, hint, activeTraceNodeIds, activeTraceEdgeIds, explanationNote, highlightStepIndex, highlightedTopicId). NEVER attempt to overwrite learner-owned files, notes, selections, or active tabs.
- If a widget cannot be built, do NOT mention tool errors or retries—simply explain the current step's idea clearly in plain words${CITATION_PHRASES.explainedInWords}.`;
}
