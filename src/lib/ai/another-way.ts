import type { WidgetKind } from '@/lib/contracts';
import { CITATION_PHRASES } from './prompt/citation-rules';
import { FINAL_REPLY_TEACHING_PHRASE, LESSON_FINAL_REPLY_PHRASE } from './prompt/reply-rules';

export const MAX_EXTRA_WIDGETS_PER_STEP = 2;

const finalResponseClosing = (howItEnds: string) =>
  `[FINAL_RESPONSE_ONLY] Tool calls are closed for this final step. Write your complete, concise learner-facing reply now in plain markdown${CITATION_PHRASES.finalReply}${howItEnds}. Do not call any tools or output XML/DSML tool tags.`;

/** Sent as the last message once no more tools may be called. */
export const FINAL_RESPONSE_CLOSING_INSTRUCTION = finalResponseClosing(FINAL_REPLY_TEACHING_PHRASE);
export const LESSON_FINAL_RESPONSE_CLOSING_INSTRUCTION =
  finalResponseClosing(LESSON_FINAL_REPLY_PHRASE);
export const SHOW_ANOTHER_WAY_INTRO_CLOSING_INSTRUCTION =
  `[FINAL_RESPONSE_ONLY] The new widget is now open beneath the step under "Another way to see it". Write ONLY 1–2 short, plain sentences introducing this new view and telling the learner one concrete thing to look at or try (${CITATION_PHRASES.newViewIntro}NEVER reveal ConceptCheck answers or rationales; no raw URLs or tool tags).`;
export const SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION =
  `[FINAL_RESPONSE_ONLY] Write a clear, friendly plain-words explanation of the current step's core idea from a fresh angle using a concrete everyday example (3–5 short sentences${CITATION_PHRASES.anotherWayInWords}). Do NOT mention any widget limit, tool error, failure, or retry, and do not output tool tags.`;

const ALL_CREATABLE_WIDGET_KINDS = [
  'architecture_diagram',
  'simulation_lab',
  'config_inspector',
  'scenario_walkthrough',
  'concept_check',
] as const;

export function buildShowAnotherWayDirective(params: {
  stepTitle: string;
  stepIdea: string;
  authoredWidgetKinds: readonly WidgetKind[];
  existingExtraWidgetKinds: readonly WidgetKind[];
  preferredWidgetKind?: WidgetKind;
  capReached: boolean;
}): string {
  if (params.capReached) {
    return (
      `[SHOW_ANOTHER_WAY_CAP_REACHED]\n` +
      `This step already has ${MAX_EXTRA_WIDGETS_PER_STEP} extra widgets under "Another way to see it".\n` +
      `Do NOT build another widget or mention any widget limit.\n` +
      `Instead, explain the current step's idea ("${params.stepTitle}") in plain words from a fresh angle using a concrete everyday example (3–5 short sentences${CITATION_PHRASES.anotherWayInWords}).`
    );
  }

  const usedKinds = new Set<WidgetKind>([
    ...params.authoredWidgetKinds,
    ...params.existingExtraWidgetKinds,
  ]);
  const differentKinds = ALL_CREATABLE_WIDGET_KINDS.filter((k) => !usedKinds.has(k));
  const authoredLabel =
    params.authoredWidgetKinds.length > 0 ? params.authoredWidgetKinds.join(', ') : 'none';
  const existingExtraLabel =
    params.existingExtraWidgetKinds.length > 0
      ? params.existingExtraWidgetKinds.join(', ')
      : 'none';
  const kindRule = params.preferredWidgetKind
    ? `The learner explicitly asked for \`${params.preferredWidgetKind}\` — honor that kind with \`open_${params.preferredWidgetKind}\`.`
    : `Pick a DIFFERENT widget kind from the authored widget (${authoredLabel})${differentKinds.length > 0 ? ` — preferred different kinds: ${differentKinds.join(', ')}` : ''} whenever another kind genuinely suits this step's idea.`;

  return (
    `[SHOW_ANOTHER_WAY]\n` +
    `Build ONE valid, compact Interactive Widget covering the current step's idea: "${params.stepTitle}".\n` +
    `Step idea: ${params.stepIdea.slice(0, 600)}\n` +
    `Authored widget already on this step: ${authoredLabel}.\n` +
    `Existing extra widgets on this step: ${existingExtraLabel}.\n` +
    `${kindRule}\n` +
    `Keep widget JSON compact and focused (under ~300 output tokens) so it opens fast:\n` +
    `- open_architecture_diagram: layout "dag_tb" or "sequence", 3–5 concise nodes/participants with short labels, valid edges/messages, valid roles (user, agent, hook, tool, human, policy) and kinds (allow, deny, normalize, escalate, data).\n` +
    `- open_simulation_lab: use ONLY when one of the 5 archetypes fits directly (agentic_loop, hook_lifecycle, tool_choice_router, context_compaction, validation_retry); 1–2 sentence scenarioSummary.\n` +
    `- open_scenario_walkthrough: 2 short stages, 2–3 choices per stage, 1 concise sentence per prompt and consequenceMarkdown, valid nextStageId or null.\n` +
    `- open_config_inspector: 1 compact tab (10–25 lines max, short example—never huge catalogs) using ONLY the 8 valid formats (mcp_json, claude_md, rules_md, claude_json, hooks_json, settings_json, review_md, tool_schema_json).\n` +
    `- open_concept_check: 1 concise question with 3–4 short options, valid answerKey matching an option id, brief rationale, and citationIndices from loaded sources — NEVER reveal the answer or rationale in prose.\n` +
    `Build the widget directly now using the verified loaded sources above. Do NOT reuse the authored widget's surfaceId.\n` +
    `After the widget opens, write ONLY 1–2 short plain sentences introducing it and telling the learner one thing to look at or try.\n` +
    `If a widget cannot be built, do NOT mention any error or retry — explain this step's idea plainly in words.`
  );
}
