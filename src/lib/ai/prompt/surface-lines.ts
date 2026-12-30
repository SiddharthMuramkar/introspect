import { FINISHED_EXAMPLE_TAB_ID } from '@/lib/a2ui/finished-example';
import {
  CONFIG_INSPECTOR_CCAF_RULE_PHRASE,
  projectSurfaceSummaryTextForSharedLesson,
} from '@/lib/a2ui/shared-lesson-projection';
import type { SurfaceProjection } from '@/lib/contracts';
import { summarizeLabForTutor } from '@/lib/labs/engine';
import { isLabWidgetKind } from '@/lib/labs/kinds';
import { escapeClosingTag, sanitizeSurfaceIdForPrompt } from './text-safety';

const HAS_EXAM_OBJECTIVE_RE = /exam\s+objectives?\s+\d+\.\d+/i;

function sanitizeNonHomeSummaryString(text: string): string {
  if (
    !HAS_EXAM_OBJECTIVE_RE.test(text) &&
    !text.includes(CONFIG_INSPECTOR_CCAF_RULE_PHRASE)
  ) {
    return text;
  }
  return projectSurfaceSummaryTextForSharedLesson(text);
}

function sanitizeNonHomeValue(
  value: unknown,
  widgetKind: SurfaceProjection['widgetKind'],
  key?: string
): unknown {
  if (typeof value === 'string') {
    if (widgetKind === 'concept_check' && key === 'taskStatement') {
      return '';
    }
    return sanitizeNonHomeSummaryString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNonHomeValue(item, widgetKind));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeNonHomeValue(v, widgetKind, k);
    }
    return out;
  }
  return value;
}

/**
 * Pure, non-mutating projection sanitizer for `<widget_state>` summaries outside a Lesson's
 * Home Course (#212). Reuses #207's shared-lesson text sanitizer to strip all
 * `Exam objective(s) ...` forms (leading prefixes, parentheticals, dash suffixes) across
 * `scenarioSummary`, `trace[].detail`, `failedChecks`, `policyViolations`, `steps[].detail`,
 * `summary`, and ConfigInspector Home-exam prompts without mutating `surfaces.state_json`.
 */
export function sanitizeSurfaceSummaryForNonHome(
  summary: Record<string, unknown>,
  widgetKind: SurfaceProjection['widgetKind']
): Record<string, unknown> {
  return sanitizeNonHomeValue(summary, widgetKind) as Record<string, unknown>;
}

export function indexToDisplayLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

/** New widgets start with an empty id list, so an empty list falls back to the single id. */
export function readOptionIds(many: unknown, one: unknown): string[] {
  const ids = Array.isArray(many) ? many.filter((id): id is string => typeof id === 'string') : [];
  if (ids.length > 0) return ids;
  return typeof one === 'string' && one ? [one] : [];
}

/** Longest consequence text kept per walkthrough outcome; tried in order until the summary fits. */
const OUTCOME_TEXT_BUDGETS = [120, 80, 40, 0] as const;

/** Longest learner file content kept per config tab when a Finished example is present. */
const CONFIG_FILE_CONTENT_BUDGETS = [900, 400, 150, 0] as const;

function hasConfigFinishedExample(raw: Record<string, unknown>): boolean {
  return Boolean(
    raw.finishedExample &&
      typeof raw.finishedExample === 'object' &&
      !Array.isArray(raw.finishedExample)
  );
}

function buildConfigInspectorWithFinishedExampleSummary(
  raw: Record<string, unknown>,
  fileContentChars: number
): Record<string, unknown> {
  const activeTab =
    typeof raw.activeFileId === 'string' && raw.activeFileId
      ? raw.activeFileId
      : typeof raw.activeTab === 'string' && raw.activeTab
        ? raw.activeTab
        : typeof raw.activeFile === 'string'
          ? raw.activeFile
          : '';
  const rawTabs = Array.isArray(raw.tabs)
    ? raw.tabs.filter(
        (t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && !Array.isArray(t))
      )
    : [];
  const activeLearnerTab = rawTabs.find((t) => t.id === activeTab);
  const openTab =
    activeTab === FINISHED_EXAMPLE_TAB_ID
      ? 'Finished example'
      : typeof activeLearnerTab?.label === 'string' && activeLearnerTab.label
        ? activeLearnerTab.label
        : activeTab;

  const fe = raw.finishedExample as Record<string, unknown>;
  const finishedExample: Record<string, unknown> = {
    ...(typeof fe.companyLine === 'string' ? { companyLine: fe.companyLine } : {}),
    ...(typeof fe.filePath === 'string'
      ? { filePath: fe.filePath }
      : typeof fe.path === 'string'
        ? { filePath: fe.path }
        : {}),
    ...(typeof fe.fileKind === 'string' ? { fileKind: fe.fileKind } : {}),
    ...(typeof fe.content === 'string' ? { content: fe.content } : {}),
    ...(Array.isArray(fe.annotations)
      ? {
          annotations: fe.annotations
            .filter(
              (a): a is Record<string, unknown> =>
                Boolean(a && typeof a === 'object' && !Array.isArray(a))
            )
            .map((a) => ({ line: a.line, note: a.note })),
        }
      : {}),
  };

  const draftFiles =
    raw.draftFiles && typeof raw.draftFiles === 'object' && !Array.isArray(raw.draftFiles)
      ? (raw.draftFiles as Record<string, unknown>)
      : {};
  const baseFiles =
    raw.files && typeof raw.files === 'object' && !Array.isArray(raw.files)
      ? (raw.files as Record<string, unknown>)
      : {};

  const learnerFiles = rawTabs.map((t) => {
    const id = typeof t.id === 'string' ? t.id : '';
    const filePath =
      typeof t.filePath === 'string'
        ? t.filePath
        : typeof t.path === 'string'
          ? t.path
          : typeof t.label === 'string'
            ? t.label
            : id;
    const starter =
      typeof baseFiles[id] === 'string'
        ? (baseFiles[id] as string)
        : typeof t.content === 'string'
          ? t.content
          : '';
    const current = typeof draftFiles[id] === 'string' ? (draftFiles[id] as string) : starter;
    const edited = current !== starter;
    const clippedContent =
      fileContentChars > 0
        ? current.length > fileContentChars
          ? `${current.slice(0, fileContentChars - 1).trimEnd()}…`
          : current
        : undefined;
    return {
      id,
      filePath,
      ...(edited ? { edited: true } : {}),
      ...(clippedContent !== undefined ? { content: clippedContent } : {}),
    };
  });

  const out: Record<string, unknown> = {
    openTab,
    activeTab,
    ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
    finishedExample,
    files: learnerFiles,
  };
  if (typeof raw.notes === 'string' && raw.notes.trim()) {
    out.notes = raw.notes;
  }
  if (Array.isArray(raw.diagnostics) && raw.diagnostics.length > 0) {
    out.diagnostics = raw.diagnostics;
  }
  if (raw.lastValidation && typeof raw.lastValidation === 'object' && !Array.isArray(raw.lastValidation)) {
    const lv = raw.lastValidation as Record<string, unknown>;
    out.lastValidation = {
      ...(typeof lv.valid === 'boolean' ? { valid: lv.valid } : {}),
      ...(typeof lv.summary === 'string' ? { summary: lv.summary } : {}),
      ...(raw.validationStale === true ? { stale: true } : {}),
    };
  }
  for (const key of ['tutorAnnotation', 'explanationNote', 'hint'] as const) {
    if (typeof raw[key] === 'string' && (raw[key] as string).trim()) {
      out[key] = raw[key];
    }
  }
  return out;
}

/** Walkthrough fields replaced by `decisions`, or of no use to the Tutor. */
const OMITTED_WALKTHROUGH_KEYS = new Set([
  'stages',
  'history',
  'committedHistory',
  'choiceOutcomes',
  'sessionId',
  'submissionId',
  'committedAt',
]);

function shortenOutcomeText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string' || maxChars <= 0) return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

/** One compact entry per committed decision: stage, chosen letter, and what each letter led to. */
function buildCommittedDecisions(
  raw: Record<string, unknown>,
  outcomeTextChars: number
): Array<Record<string, unknown>> {
  const history =
    Array.isArray(raw.history) && raw.history.length > 0
      ? raw.history
      : Array.isArray(raw.committedHistory)
        ? raw.committedHistory
        : [];
  return history
    .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object' && !Array.isArray(e))
    .map((entry) => {
      const stage = typeof entry.stageTitle === 'string' ? entry.stageTitle : entry.stageId;
      const outcomes = (Array.isArray(entry.choiceOutcomes) ? entry.choiceOutcomes : []).filter(
        (o): o is Record<string, unknown> => Boolean(o) && typeof o === 'object' && !Array.isArray(o)
      );
      if (outcomes.length === 0) {
        // Saved before every option's outcome was shown: only the Learner's own choice is known.
        const led = shortenOutcomeText(entry.consequence, outcomeTextChars);
        return { stage, chosen: entry.choiceLabel, ...(led ? { led_to: led } : {}) };
      }
      const lettered = outcomes.map((o, idx) => ({
        letter: typeof o.displayLetter === 'string' ? o.displayLetter : indexToDisplayLetter(idx),
        isChosen: o.isSelected === true || o.choiceId === entry.choiceId,
        text: shortenOutcomeText(o.consequence, outcomeTextChars),
      }));
      return {
        stage,
        chosenLetter: lettered.find((o) => o.isChosen)?.letter,
        outcomes: Object.fromEntries(lettered.map((o) => [o.letter, o.text])),
      };
    });
}

function buildPromptSurfaceSummary(
  projection: SurfaceProjection,
  outcomeTextChars: number
): Record<string, unknown> {
  const raw =
    projection.summary && typeof projection.summary === 'object' && !Array.isArray(projection.summary)
      ? projection.summary
      : {};

  if (projection.widgetKind === 'concept_check') {
    const rawOptions = Array.isArray(raw.options) ? raw.options : [];
    const onScreenOptions: Array<{ letter: string; id: string; label: string }> = [];
    const letterByOptionId = new Map<string, string>();
    for (let i = 0; i < rawOptions.length; i++) {
      const opt = rawOptions[i];
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue;
      const o = opt as Record<string, unknown>;
      if (typeof o.id !== 'string' || typeof o.label !== 'string') continue;
      const letter = indexToDisplayLetter(onScreenOptions.length);
      onScreenOptions.push({ letter, id: o.id, label: o.label });
      letterByOptionId.set(o.id, letter);
    }

    const selectedIds = readOptionIds(raw.selectedOptionIds, raw.selectedOptionId);
    const selectedLetters = selectedIds
      .map((id) => letterByOptionId.get(id))
      .filter((letter): letter is string => Boolean(letter));

    const out: Record<string, unknown> = {};
    if (onScreenOptions.length > 0) {
      out.onScreenOptions = onScreenOptions;
    }
    if (selectedLetters.length > 0) {
      out.selectedLetters = selectedLetters;
    }

    const grading =
      raw.grading && typeof raw.grading === 'object' && !Array.isArray(raw.grading)
        ? (raw.grading as Record<string, unknown>)
        : null;
    if (grading && typeof grading.isCorrect === 'boolean') {
      const correctIds = readOptionIds(grading.correctOptionIds, grading.correctOptionId);
      const correctLetters = correctIds
        .map((id) => letterByOptionId.get(id))
        .filter((letter): letter is string => Boolean(letter));
      if (correctLetters.length > 0) {
        out.correctLetters = correctLetters;
      }
    }

    for (const [k, v] of Object.entries(raw)) {
      if (k === 'options' && onScreenOptions.length > 0) continue;
      out[k] = v;
    }
    return out;
  }

  if (projection.widgetKind === 'scenario_walkthrough') {
    const currentStage =
      raw.currentStage && typeof raw.currentStage === 'object' && !Array.isArray(raw.currentStage)
        ? (raw.currentStage as Record<string, unknown>)
        : null;
    const legacyStages = Array.isArray(raw.stages) ? raw.stages : [];
    const currentStageId = typeof raw.currentStageId === 'string' ? raw.currentStageId : '';
    // A finished walkthrough has no choices left on screen.
    const activeStage =
      raw.completed === true
        ? null
        : (currentStage ??
          (legacyStages.find(
            (s) =>
              s &&
              typeof s === 'object' &&
              !Array.isArray(s) &&
              ((s as Record<string, unknown>).stageId === currentStageId ||
                (s as Record<string, unknown>).stage_id === currentStageId)
          ) as Record<string, unknown> | undefined) ??
          (legacyStages[0] && typeof legacyStages[0] === 'object' && !Array.isArray(legacyStages[0])
            ? (legacyStages[0] as Record<string, unknown>)
            : null));

    const rawChoices = Array.isArray(activeStage?.choices) ? activeStage.choices : [];
    const onScreenChoices: Array<{ letter: string; choiceId: string; label: string }> = [];
    const letterByChoiceId = new Map<string, string>();
    for (let i = 0; i < rawChoices.length; i++) {
      const choice = rawChoices[i];
      if (!choice || typeof choice !== 'object' || Array.isArray(choice)) continue;
      const c = choice as Record<string, unknown>;
      const choiceId =
        typeof c.choiceId === 'string'
          ? c.choiceId
          : typeof c.choice_id === 'string'
            ? c.choice_id
            : '';
      const label = typeof c.label === 'string' ? c.label : '';
      if (!choiceId || !label) continue;
      const letter = indexToDisplayLetter(onScreenChoices.length);
      onScreenChoices.push({ letter, choiceId, label });
      letterByChoiceId.set(choiceId, letter);
    }

    const selectedChoiceId =
      typeof raw.selectedChoiceId === 'string' ? raw.selectedChoiceId : null;
    const selectedLetter = selectedChoiceId ? letterByChoiceId.get(selectedChoiceId) : undefined;

    const out: Record<string, unknown> = {};
    if (onScreenChoices.length > 0) {
      out.onScreenChoices = onScreenChoices;
    }
    if (selectedLetter) {
      out.selectedLetter = selectedLetter;
    }
    if (raw.completed === true) {
      out.completed = true;
    }
    const decisions = buildCommittedDecisions(raw, outcomeTextChars);
    if (decisions.length > 0) {
      out.decisions = decisions;
    }
    for (const [k, v] of Object.entries(raw)) {
      if (OMITTED_WALKTHROUGH_KEYS.has(k)) continue;
      if (k === 'currentStage') {
        if (!activeStage) continue;
        out.currentStage = {
          ...(typeof activeStage.stageId === 'string' ? { stageId: activeStage.stageId } : {}),
          ...(typeof activeStage.title === 'string' ? { title: activeStage.title } : {}),
          ...(typeof activeStage.prompt === 'string' ? { prompt: activeStage.prompt } : {}),
          ...(typeof activeStage.contextNote === 'string'
            ? { contextNote: activeStage.contextNote }
            : {}),
        };
        continue;
      }
      out[k] = v;
    }
    return out;
  }

  if (isLabWidgetKind(projection.widgetKind)) {
    return summarizeLabForTutor(projection.widgetKind, raw);
  }

  if (projection.widgetKind === 'config_inspector' && hasConfigFinishedExample(raw)) {
    return buildConfigInspectorWithFinishedExampleSummary(raw, outcomeTextChars);
  }

  return raw;
}

export function formatSurfaceProjectionLine(
  projection: SurfaceProjection,
  maxChars: number,
  options?: { sanitizeNonHome?: boolean }
): string {
  const safeId = sanitizeSurfaceIdForPrompt(projection.surfaceId);
  const rawSummary =
    projection.summary && typeof projection.summary === 'object' && !Array.isArray(projection.summary)
      ? projection.summary
      : {};
  const isConfigWithExample =
    projection.widgetKind === 'config_inspector' && hasConfigFinishedExample(rawSummary);
  // Letters must survive the cut. A walkthrough also carries its past decisions, a lab its request,
  // and a config exercise with a finished example carries its open tab, example file, and annotations.
  const limit = isConfigWithExample
    ? Math.max(maxChars, 4000)
    : projection.widgetKind === 'scenario_walkthrough' || isLabWidgetKind(projection.widgetKind)
      ? Math.max(maxChars, 3200)
      : projection.widgetKind === 'concept_check'
        ? Math.max(maxChars, 1600)
        : maxChars;
  const budgets = isConfigWithExample ? CONFIG_FILE_CONTENT_BUDGETS : OUTCOME_TEXT_BUDGETS;
  let serialized = '';
  for (const budget of budgets) {
    const built = buildPromptSurfaceSummary(projection, budget);
    const finalSummary = options?.sanitizeNonHome
      ? sanitizeSurfaceSummaryForNonHome(built, projection.widgetKind)
      : built;
    serialized = JSON.stringify(finalSummary);
    if (
      (projection.widgetKind !== 'scenario_walkthrough' && !isConfigWithExample) ||
      serialized.length <= limit
    ) {
      break;
    }
  }
  const safeSummary = escapeClosingTag(serialized.slice(0, limit), 'widget_state');
  return `- <widget_state surface_id="${safeId}" widget_kind="${projection.widgetKind}" rev="${projection.revision}">${safeSummary}</widget_state>`;
}
