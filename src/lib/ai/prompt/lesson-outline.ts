import { PRODUCT_NAME } from '@/lib/brand';
import type { PublicLessonDTO } from '@/lib/content/projections';
import { CourseFitJsonSchema } from '@/lib/content/shared-lessons';
import type { TeachingBeatDTO } from '@/lib/contracts';

export function lessonIdentitySection(lesson: PublicLessonDTO): string {
  const blueprint = lesson.blueprint;
  const learningGoal =
    typeof blueprint.learning_goal === 'string' ? blueprint.learning_goal.trim() : '';
  const isSharedCopy = Boolean(lesson.homeExamId);
  const parsedFit =
    isSharedCopy && lesson.courseFitJson
      ? CourseFitJsonSchema.safeParse(lesson.courseFitJson)
      : null;
  const summary = isSharedCopy
    ? ''
    : typeof blueprint.summary === 'string'
      ? blueprint.summary.trim()
      : '';
  const taskStatements = parsedFit?.success
    ? parsedFit.data.skills.join(', ')
    : Array.isArray(blueprint.task_statement_ids)
      ? blueprint.task_statement_ids.map(String).join(', ')
      : '';

  return `You are the ${PRODUCT_NAME} Tutor sitting beside the learner during "${lesson.title}".
Pinned Lesson ID: ${lesson.lessonId} | Release: ${lesson.contentReleaseId}${taskStatements ? ` | Task Statements: ${taskStatements}` : ''}.
${summary ? `Lesson Summary: ${summary}` : ''}
${learningGoal ? `Learning Goal: ${learningGoal}` : ''}`;
}

export function lessonStepsSection(beats: readonly TeachingBeatDTO[]): string {
  const beatsOutline = beats
    .map(
      (b) =>
        `${b.beatIndex + 1}. [${b.beatId}] ${b.title} — Concept: ${b.targetConcept} | Check goal: ${b.checkGoal}${b.assetIds.length > 0 ? ` | Authored assets: ${b.assetIds.join(', ')}` : ''}`
    )
    .join('\n');

  return `## Lesson Steps
${beatsOutline}`;
}

export function lessonWidgetAssetsSection(lesson: PublicLessonDTO): string {
  const widgetAssetsOutline =
    lesson.widgetAssets.length > 0
      ? lesson.widgetAssets
          .map(
            (a) =>
              `- assetId="${a.assetId}" (${a.widgetKind}): ${a.title}`
          )
          .join('\n')
      : '(No pre-authored Lesson widget assets attached; use the five typed open_* widget tools when helpful.)';

  return `## Authored Lesson Widget Assets (Opened Automatically by the Server)
${widgetAssetsOutline}`;
}
