import { inferConfigFileFormat } from '@/lib/a2ui/config-inspector';
import type { ConceptCheckKind } from '@/lib/contracts';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import {
  scanSection17Exclusions,
  type ScanSection17Options,
  type SyllabusOutOfScopeRuleLike,
} from '@/lib/content/qa/section17-scanner';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { NewView, TutorNoteTexts, ViewProblem } from './view-checks';
import { drawnParts } from './view-diagram-checks';

export interface NewConfigTab {
  id: string;
  label: string;
  path?: string;
  fileKind?: string;
  format?: string;
  language?: string;
  content: string;
  referenceContent?: string;
  summary?: string;
}

export interface NewConfigExercise extends TutorNoteTexts {
  title: string;
  subtitle?: string;
  configFormat?: string;
  tabs: NewConfigTab[];
  referenceFiles?: Record<string, string>;
}

export interface NewConceptCheck {
  checkKind?: ConceptCheckKind;
  prompt: string;
  codeSnippet?: string;
  codeLanguage?: string;
  options: Array<{ id: string; label: string }>;
  answerKey?: string;
  correctOptionIds?: string[];
  rationale: string;
  perOptionRationales?: Record<string, string>;
}

/** Fields that an authored widget has and the Tutor doesn't write. No check reads their values. */
const AUTHORED_ONLY_FIELDS = {
  asset_id: 'new_view',
  lesson_id: 'new_view',
  task_statement_ids: ['1.1'],
  source_refs: [{ ref_type: 'doc_slug', ref_value: 'new_view' }],
};

/** Authored option ids are opaque. The Tutor's "a" and "b" stand for these while the check runs. */
const stableOptionId = (index: number) => `opt_newview${'abcdefghij'[index]}`;

export function rightOptionIds(input: NewConceptCheck): string[] {
  return input.correctOptionIds?.length
    ? input.correctOptionIds
    : input.answerKey
      ? [input.answerKey]
      : [];
}

/** The content each file has once the exercise is solved. */
export function solvedFiles(input: NewConfigExercise): Record<string, string> {
  return {
    ...input.referenceFiles,
    ...Object.fromEntries(
      input.tabs.flatMap((tab) =>
        typeof tab.referenceContent === 'string' ? [[tab.id, tab.referenceContent]] : []
      )
    ),
  };
}

const orUndefined = (text: string | null | undefined) => text?.trim() || undefined;

/** The view in the shape of an authored widget file. */
function asAuthoredAsset(view: NewView): Record<string, unknown> {
  switch (view.kind) {
    case 'scenario_walkthrough':
      return {
        ...AUTHORED_ONLY_FIELDS,
        widget_kind: view.kind,
        title: view.input.title,
        subtitle: orUndefined(view.input.subtitle),
        stages: view.input.stages.map((stage) => ({
          stage_id: stage.stageId,
          title: orUndefined(stage.title),
          prompt_markdown: stage.promptMarkdown ?? stage.prompt,
          context_note: orUndefined(stage.contextNote),
          choices: stage.choices.map((choice) => ({
            choice_id: choice.choiceId,
            label: choice.label,
            summary: orUndefined(choice.summary),
            consequence_markdown: choice.consequenceMarkdown ?? choice.consequence,
            tradeoff_note: orUndefined(choice.tradeoffNote),
            next_stage_id: orUndefined(choice.nextStageId),
          })),
        })),
      };
    case 'architecture_diagram': {
      const { boxes, arrows } = drawnParts(view.input);
      return {
        ...AUTHORED_ONLY_FIELDS,
        widget_kind: view.kind,
        title: view.input.title,
        subtitle: orUndefined(view.input.subtitle),
        layout: view.input.layout,
        nodes: boxes.map(({ id, label, role, detail }) => ({
          id,
          label,
          role,
          detail: orUndefined(detail),
        })),
        edges: arrows.map(({ from, to, label, kind }) => ({ from, to, label, kind })),
      };
    }
    case 'config_inspector':
      return {
        ...AUTHORED_ONLY_FIELDS,
        widget_kind: view.kind,
        title: view.input.title,
        subtitle: orUndefined(view.input.subtitle),
        config_format: ['json', 'markdown', 'yaml'].includes(view.input.configFormat ?? '')
          ? view.input.configFormat
          : undefined,
        tabs: view.input.tabs.map((tab) => {
          const fileKind = inferConfigFileFormat({
            format: tab.format,
            fileKind: tab.fileKind,
            path: tab.path,
            label: tab.label,
            fileId: tab.id,
          });
          return {
            id: tab.id,
            label: tab.label,
            file_kind: fileKind,
            path: orUndefined(tab.path),
            language: tab.language ?? (fileKind.endsWith('_md') ? 'markdown' : 'json'),
            content: tab.content,
            reference_content: tab.referenceContent,
            summary: orUndefined(tab.summary),
          };
        }),
        reference_solution: view.input.referenceFiles,
      };
    case 'concept_check': {
      const { input } = view;
      const stableIds = new Map(input.options.map((option, i) => [option.id, stableOptionId(i)]));
      const stable = (id: string) => stableIds.get(id) ?? 'opt_newviewz';
      return {
        ...AUTHORED_ONLY_FIELDS,
        widget_kind: view.kind,
        title: 'New check',
        check_id: 'new_view',
        check_kind: input.checkKind ?? 'single_choice',
        prompt_markdown: input.prompt,
        code_snippet: orUndefined(input.codeSnippet),
        code_language: orUndefined(input.codeLanguage),
        options: input.options.map((option) => ({
          option_id: stable(option.id),
          label: option.label,
        })),
        server_only: {
          correct_option_ids: rightOptionIds(input).map(stable),
          per_option_rationales: Object.fromEntries(
            Object.entries(input.perOptionRationales ?? {}).map(([id, why]) => [stable(id), why])
          ),
          explanation_summary: input.rationale,
          grading_source_refs: AUTHORED_ONLY_FIELDS.source_refs,
        },
      };
    }
  }
}

/** Problems that `view-checks.ts` already reports in words that say how to fix them. */
function isReportedElsewhere(kind: NewView['kind'], path: readonly PropertyKey[]): boolean {
  return kind === 'architecture_diagram' && (path[0] === 'edges' || path.at(-1) === 'role');
}

/** Uses the words the Tutor wrote instead of the ids and field names of authored files. */
function inTutorWords(view: NewView, message: string): string {
  let text = message.replaceAll(' "new_view"', '');
  if (view.kind === 'concept_check') {
    view.input.options.forEach((option, i) => {
      text = text.replaceAll(stableOptionId(i), option.label);
    });
  }
  return text;
}

/** Runs the structure check and the dry run that every authored widget passes before publishing. */
export function checkLikeAuthoredWidget(view: NewView): ViewProblem[] {
  const problem = (message: string): ViewProblem => ({
    code: 'authored_check_failed',
    message: inTutorWords(view, message),
  });
  const parsed = WidgetAssetSchema.safeParse(asAuthoredAsset(view));
  if (!parsed.success) {
    return parsed.error.issues
      .filter((issue) => !isReportedElsewhere(view.kind, issue.path))
      .map((issue) => problem(`${issue.path.join('.')}: ${issue.message}`));
  }
  const problems = runWidgetAssetQaDryRun(parsed.data).errors.map(problem);

  if (view.kind === 'config_inspector') {
    const solved = Object.entries(solvedFiles(view.input));
    const opening = new Map(view.input.tabs.map((tab) => [tab.id, tab.content.trim()]));
    if (solved.length > 0 && solved.every(([id, content]) => opening.get(id) === content.trim())) {
      problems.push({
        code: 'nothing_to_fix',
        message:
          'The files already match their reference when the exercise opens. Leave something for the Learner to fix.',
      });
    }
  }
  return problems;
}

/** Every text in the view, with the place it stands in. */
function textsOf(value: unknown, field = ''): Array<{ field: string; text: string }> {
  if (typeof value === 'string') return [{ field, text: value }];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) =>
    textsOf(item, field ? `${field}.${key}` : key)
  );
}

/** Checks one or more text segments against the active exam contract and syllabus off-limits rules (#212). */
export function checkTextScope(
  segments: ReadonlyArray<{ field: string; text: string; targetId?: string }>,
  syllabusRules: readonly SyllabusOutOfScopeRuleLike[] = [],
  scanOptions?: ScanSection17Options
): ViewProblem[] {
  const found = scanSection17Exclusions(
    segments.map(({ field, text, targetId }) => ({
      targetType: 'lesson_asset',
      targetId: targetId ?? 'new_view',
      field,
      text,
    })),
    syllabusRules,
    scanOptions
  );
  return [...new Set(found.map((violation) => violation.matchedText))].map((matched) => ({
    code: 'out_of_scope',
    message: `"${matched}" isn't part of this exam. Use a case without it.`,
  }));
}

/** Subjects that the exam guide leaves out may not appear anywhere in a new view. */
export function checkScope(
  view: NewView,
  syllabusRules: readonly SyllabusOutOfScopeRuleLike[] = [],
  scanOptions?: ScanSection17Options
): ViewProblem[] {
  return checkTextScope(textsOf(view.input), syllabusRules, scanOptions);
}
