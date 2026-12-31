import { stripExamObjectiveText } from '@/lib/a2ui/shared-lesson-projection';
import { normalizeExamCode } from '@/lib/content/exam-registry';
import type { SimulationArchetype, WidgetKind } from '@/lib/contracts';
import { CITATION_PHRASES } from './prompt/citation-rules';
import type { WrongFirstTrySummary } from './prompt/first-try-block';
import { FINAL_REPLY_TEACHING_PHRASE, LESSON_FINAL_REPLY_PHRASE } from './prompt/reply-rules';
import { controlLines, type FinishedView } from './view-controls';
import { tagMeaningLines } from './view-tags';

export const MAX_EXTRA_WIDGETS_PER_STEP = 2;

export interface OpenableSimulatorSummary {
  archetype: SimulationArchetype;
  title: string;
  scenarioSummary: string;
}

const finalResponseClosing = (howItEnds: string) =>
  `[FINAL_RESPONSE_ONLY] Tool calls are closed for this final step. Write your complete, concise learner-facing reply now in plain markdown${CITATION_PHRASES.finalReply}${howItEnds}. Do not call any tools or output XML/DSML tool tags.`;

/** Sent as the last message once no more tools may be called. */
export const FINAL_RESPONSE_CLOSING_INSTRUCTION = finalResponseClosing(FINAL_REPLY_TEACHING_PHRASE);
export const LESSON_FINAL_RESPONSE_CLOSING_INSTRUCTION =
  finalResponseClosing(LESSON_FINAL_REPLY_PHRASE);
export const SHOW_ANOTHER_WAY_INTRO_CLOSING_INSTRUCTION =
  `[FINAL_RESPONSE_ONLY] The new view is now open beneath the step under "Another way to see it". Write ONLY 1–2 short, plain sentences from the finished view telling the learner one concrete thing to do, naming ONLY controls that exist in this view (${CITATION_PHRASES.newViewIntro}NEVER reveal the answer to any open check on the page, including a question inside this view; no raw URLs or tool tags).`;
export const SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION =
  `[FINAL_RESPONSE_ONLY] Write a clear, friendly plain-words explanation of the current step's core idea from a fresh angle using a new concrete everyday example (3–5 short sentences${CITATION_PHRASES.anotherWayInWords}). Do NOT promise or refer to a view, diagram, walkthrough, or widget that did not open, do NOT mention any limit, error, failure, or retry, and do not output raw JSON or tool tags.`;

/** Closing note for introducing a finished new view with its exact title and real controls (#167). */
export function buildNewViewIntroClosingInstruction(view: FinishedView): string {
  return `${SHOW_ANOTHER_WAY_INTRO_CLOSING_INSTRUCTION}\nFinished view on screen:\n${controlLines(view).map((line) => `- ${line}`).join('\n')}`;
}

const ALL_CREATABLE_WIDGET_KINDS = [
  'architecture_diagram',
  'simulation_lab',
  'config_inspector',
  'scenario_walkthrough',
  'concept_check',
] as const;

function wrongFirstTryDirectiveLines(wrong: WrongFirstTrySummary | null | undefined): string[] {
  if (!wrong) return [];
  const picked = wrong.pickedLabels.length > 0 ? wrong.pickedLabels.join('; ') : '(recorded)';
  return [
    `Learner's wrong first try on this step's Quick check:`,
    ...(wrong.prompt ? [`- Question: ${wrong.prompt}`] : []),
    `- First answer picked: ${picked}`,
    ...(wrong.feedback ? [`- First-try feedback shown: ${wrong.feedback}`] : []),
    wrong.stillOpen
      ? `- Build this around clearing up that specific mistake. The Quick check is still open on the page — NEVER give away its answer in the new view, its "From your tutor" note, or your introduction.`
      : `- Build this around clearing up that specific mistake.`,
  ];
}

/**
 * Exam-aware tool description for `open_simulation_lab` (#212):
 * keeps the exact `all 5 CCA-F archetypes` wording for `ccar-f` (preserving #203 token counts)
 * and drops `all 5 CCA-F archetypes` outside `ccar-f` while keeping all widget archetype names intact.
 */
export function buildSimulationLabToolDescription(examCode?: string): string {
  const isCcarF = examCode === undefined || normalizeExamCode(examCode) === 'ccar-f';
  const archetypePhrase = isCcarF
    ? 'across all 5 CCA-F archetypes'
    : 'supporting the available simulation archetypes';
  return `Open a persistent Stage SimulationLab backed by a deterministic $0 declarative state machine ${archetypePhrase} (agentic_loop, hook_lifecycle, tool_choice_router, context_compaction, validation_retry). On a Lesson step it opens with its own Lesson title and case; leave tutorAnnotation blank unless you have a very short 1-sentence note so the view stays within the 1,140 px opening height.`;
}

export function buildShowAnotherWayDirective(params: {
  stepTitle: string;
  stepIdea: string;
  widgetFocus?: string;
  earlierCases?: readonly string[];
  authoredWidgetKinds: readonly WidgetKind[];
  existingExtraWidgetKinds: readonly WidgetKind[];
  preferredWidgetKind?: WidgetKind;
  openableSimulators?: readonly OpenableSimulatorSummary[];
  wrongFirstTry?: WrongFirstTrySummary | null;
  capReached: boolean;
  /** Active exam code; outside `ccar-f` (or when `isHomeCourse === false`), strips Home `Exam objective(s)` from simulator summaries (#212). */
  examCode?: string;
  /** Set `false` for Shared Lessons outside their Home Course to sanitize borrowed simulator summaries (#207, #212). */
  isHomeCourse?: boolean;
}): string {
  const focusLine = params.widgetFocus?.trim()
    ? `Point this step's own widget teaches: ${params.widgetFocus.trim().slice(0, 320)}\n`
    : '';
  const cases = (params.earlierCases ?? []).map((c) => c.trim()).filter(Boolean);
  const casesLine =
    cases.length > 0
      ? `Use a fresh case different from these already shown on this step: ${cases.map((c) => `"${c.slice(0, 140)}"`).join('; ')}.\n`
      : '';
  const wrongTryLines = wrongFirstTryDirectiveLines(params.wrongFirstTry);
  const wrongTryBlock = wrongTryLines.length > 0 ? `${wrongTryLines.join('\n')}\n` : '';

  if (params.capReached) {
    return (
      `[SHOW_ANOTHER_WAY_CAP_REACHED]\n` +
      `This step already has ${MAX_EXTRA_WIDGETS_PER_STEP} extra views under "Another way to see it".\n` +
      `Do NOT build another widget, mention any limit, or promise a view.\n` +
      `Step concept ("${params.stepTitle}"): ${params.stepIdea.slice(0, 600)}\n` +
      focusLine +
      casesLine +
      wrongTryBlock +
      `Explain this step's idea in plain words using a new, third concrete everyday case different from the step and its earlier views (3–5 short sentences${CITATION_PHRASES.anotherWayInWords}).`
    );
  }

  const allowedSims = params.openableSimulators ?? [];
  const simulatorAllowed = allowedSims.length > 0;
  const availableKinds = ALL_CREATABLE_WIDGET_KINDS.filter(
    (kind) => kind !== 'simulation_lab' || simulatorAllowed
  );
  const usedKinds = new Set<WidgetKind>([
    ...params.authoredWidgetKinds,
    ...params.existingExtraWidgetKinds,
  ]);
  const differentKinds = availableKinds.filter((k) => !usedKinds.has(k));
  const authoredLabel =
    params.authoredWidgetKinds.length > 0 ? params.authoredWidgetKinds.join(', ') : 'none';
  const existingExtraLabel =
    params.existingExtraWidgetKinds.length > 0
      ? params.existingExtraWidgetKinds.join(', ')
      : 'none';

  const kindRule =
    params.preferredWidgetKind === 'simulation_lab' && !simulatorAllowed
      ? `The learner asked for a simulator, but no simulator is available for this step because none of the built-in simulators matches this step's idea. Open a different kind that fits this step's idea instead${differentKinds.length > 0 ? ` (preferred: ${differentKinds.join(', ')})` : ''} — never call open_simulation_lab.`
      : params.preferredWidgetKind
        ? `The learner explicitly asked for \`${params.preferredWidgetKind}\` — honor that kind with \`open_${params.preferredWidgetKind}\`.`
        : `Pick a DIFFERENT widget kind from the authored widget (${authoredLabel})${params.existingExtraWidgetKinds.length > 0 ? ` and existing extra views (${existingExtraLabel})` : ''}${differentKinds.length > 0 ? ` — preferred different kinds: ${differentKinds.join(', ')}` : ''} whenever another kind genuinely suits this step's idea.`;

  const shouldSanitizeHomeObjectives =
    params.isHomeCourse === false ||
    (params.examCode !== undefined && normalizeExamCode(params.examCode) !== 'ccar-f');

  const simBullet = simulatorAllowed
    ? `- open_simulation_lab: allowed on this step ONLY for ${allowedSims
        .map((s) => {
          const title = shouldSanitizeHomeObjectives ? stripExamObjectiveText(s.title) : s.title;
          const summary = shouldSanitizeHomeObjectives
            ? stripExamObjectiveText(s.scenarioSummary)
            : s.scenarioSummary;
          return `${s.archetype} ("${title}" — ${summary.slice(0, 140)})`;
        })
        .join('; ')}. It always opens with its own Lesson's title and case; leave tutorAnnotation blank unless you have a very short 1-sentence note so the simulator fits within 1,140 px.\n`
    : '';

  const diagramTagBlock = tagMeaningLines('architecture_diagram')
    .map((line) => `  ${line}`)
    .join('\n');
  const walkthroughTagBlock = tagMeaningLines('scenario_walkthrough')
    .map((line) => `  ${line}`)
    .join('\n');

  return (
    `[SHOW_ANOTHER_WAY]\n` +
    `Build ONE valid, compact Interactive Widget covering the current step's concept: "${params.stepTitle}".\n` +
    `Step concept: ${params.stepIdea.slice(0, 600)}\n` +
    focusLine +
    casesLine +
    wrongTryBlock +
    `Authored widget already on this step: ${authoredLabel}.\n` +
    `Existing extra views on this step: ${existingExtraLabel}.\n` +
    `${kindRule}\n` +
    `Keep the view compact (opening height <= 1,140 px, under ~300 output tokens) and follow every rule:\n` +
    `- open_architecture_diagram: layout "dag_tb" or "sequence", 3–5 concise boxes, arrows from a start to an end with who-sends-what labels.\n` +
    `${diagramTagBlock}\n` +
    simBullet +
    `- open_scenario_walkthrough: at most 2 decisions (stages), 2–3 choices per decision, set rightChoiceId on every decision for server checks (stripped before browser sees it), right choice cannot have a higher risk tag than a wrong choice, name choiceId after what the choice does, 1 concise sentence per prompt and consequenceMarkdown, valid nextStageId or null.\n` +
    `${walkthroughTagBlock}\n` +
    `- open_config_inspector: 1 compact tab (10–25 lines max, unfixed bug in the opening file—never already solved) using ONLY the 8 valid formats (mcp_json, claude_md, rules_md, claude_json, hooks_json, settings_json, review_md, tool_schema_json).\n` +
    `- open_concept_check: 1 concise question with 3–4 short options, valid answerKey matching an option id, brief rationale (>= 10 chars), perOptionRationales for EVERY option (>= 8 chars each), and citationIndices from loaded sources — NEVER reveal the answer or rationale in prose or tutor notes.\n` +
    `Build the widget directly now using the verified loaded sources above. Do NOT reuse the authored widget's surfaceId, and never output raw JSON or XML/DSML tool tags.\n` +
    `After the view opens, write ONLY 1–2 short plain sentences introducing the finished view, naming one concrete thing to do and only controls that exist in it.\n` +
    `If a view cannot be built, do NOT mention any error or retry and do NOT promise a view — explain this step's idea plainly in words with a new example.`
  );
}
