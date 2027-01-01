import { loadContentRelease } from '@/lib/content/loader';
import type { LessonDocument, WidgetAssetDocument } from '@/lib/content/schemas';
import {
  CCAR_F_COURSE_SWEEP_ENTRY,
  resolveCourseSweepPaths,
  resolveSweepCourses,
  type CourseSweepEntry,
} from './course-registry';

type Asset<K extends WidgetAssetDocument['widget_kind']> = Extract<
  WidgetAssetDocument,
  { widget_kind: K }
>;

export interface LoadedPublicCourseInputs {
  course: CourseSweepEntry;
  lessons: LessonDocument[];
  assets: WidgetAssetDocument[];
}

/** Every public Lesson and Interactive Widget for one registered Course. A Shared Lesson is this Course's copy. */
export async function loadPublicCourse(
  course: CourseSweepEntry = CCAR_F_COURSE_SWEEP_ENTRY
): Promise<{
  lessons: LessonDocument[];
  assets: WidgetAssetDocument[];
}> {
  const { contentDir } = resolveCourseSweepPaths(course);
  const release = await loadContentRelease({
    dir: contentDir,
    publicOnly: true,
    requireApprovals: false,
  });
  return {
    lessons: release.lessons.map((bundle) => bundle.sharedCopy?.effectiveLesson ?? bundle.lesson),
    assets: release.lessons.flatMap((bundle) => bundle.assets.map(({ asset }) => asset)),
  };
}

/** Every public Lesson and Interactive Widget across all registered Courses (respecting EXAM_CODE). */
export async function loadPublicCourses(options?: {
  examCode?: string | null;
}): Promise<LoadedPublicCourseInputs[]> {
  const courses = resolveSweepCourses({ examCode: options?.examCode });
  const results: LoadedPublicCourseInputs[] = [];
  for (const course of courses) {
    const loaded = await loadPublicCourse(course);
    results.push({ course, ...loaded });
  }
  return results;
}

export function assetsOfKind<K extends WidgetAssetDocument['widget_kind']>(
  assets: readonly WidgetAssetDocument[],
  kind: K
): Asset<K>[] {
  return assets.filter((asset): asset is Asset<K> => asset.widget_kind === kind);
}

/**
 * An authored walkthrough as the Tutor would send it. In every authored decision exactly one choice
 * is tagged low risk, and it is the one that does the job, so that is the right one.
 */
export function walkthroughAsTutorInput(asset: Asset<'scenario_walkthrough'>) {
  return {
    title: asset.title,
    subtitle: asset.subtitle,
    stages: asset.stages.map((stage) => ({
      stageId: stage.stage_id,
      title: stage.title,
      promptMarkdown: stage.prompt_markdown,
      contextNote: stage.context_note,
      rightChoiceId: stage.choices.find((c) => c.risk_level === 'low')!.choice_id,
      choices: stage.choices.map((choice) => ({
        choiceId: choice.choice_id,
        label: choice.label,
        summary: choice.summary,
        consequenceMarkdown: choice.consequence_markdown,
        tradeoffNote: choice.tradeoff_note,
        riskLevel: choice.risk_level as string | undefined,
        nextStageId: choice.next_stage_id,
      })),
    })),
  };
}

export function diagramAsTutorInput(asset: Asset<'architecture_diagram'>) {
  return {
    title: asset.title,
    subtitle: asset.subtitle,
    layout: asset.layout,
    nodes: asset.nodes.map((node) => ({ ...node, role: node.role as string })),
    edges: asset.edges.map((edge) => ({ ...edge, kind: edge.kind as string })),
  };
}

export function configAsTutorInput(asset: Asset<'config_inspector'>) {
  return {
    title: asset.title,
    subtitle: asset.subtitle,
    configFormat: asset.config_format,
    tabs: asset.tabs.map((tab) => ({
      id: tab.id,
      label: tab.label,
      path: tab.path,
      fileKind: tab.file_kind,
      language: tab.language,
      content: tab.content,
      referenceContent: tab.reference_content,
      summary: tab.summary,
    })),
    referenceFiles: asset.reference_solution,
  };
}

export function conceptCheckAsTutorInput(asset: Asset<'concept_check'>) {
  return {
    checkId: asset.check_id,
    checkKind: asset.check_kind,
    prompt: asset.prompt_markdown,
    codeSnippet: asset.code_snippet,
    codeLanguage: asset.code_language,
    options: asset.options.map((option) => ({ id: option.option_id, label: option.label })),
    correctOptionIds: asset.server_only.correct_option_ids,
    rationale: asset.server_only.explanation_summary,
    perOptionRationales: asset.server_only.per_option_rationales,
  };
}
