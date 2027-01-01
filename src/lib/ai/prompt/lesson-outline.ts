import { PRODUCT_NAME } from '@/lib/brand';
import type { PublicLessonDTO } from '@/lib/content/projections';
import { CourseFitJsonSchema } from '@/lib/content/shared-lessons';
import type { TeachingBeatDTO } from '@/lib/contracts';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import {
  formatExamDomainsLine,
  formatExamHeaderLine,
  formatSharedChatExamNamingSentence,
  resolveOfficialSkillNames,
  resolvePromptExamMeta,
  type PromptExamInput,
  type SkillTitlesLookup,
} from './exam-prompt-meta';

export interface LessonIdentityPromptOptions {
  exam?: PromptExamInput | null;
  skillTitlesById?: SkillTitlesLookup | null;
  sharedChatExamName?: string | null;
}

export function lessonIdentitySection(
  lesson: PublicLessonDTO,
  options?: LessonIdentityPromptOptions
): string {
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
  const effectiveSkillIds = parsedFit?.success
    ? parsedFit.data.skills
    : Array.isArray(blueprint.task_statement_ids)
      ? blueprint.task_statement_ids.map(String)
      : [];
  const sharedChatExamName =
    typeof options?.sharedChatExamName === 'string' && options.sharedChatExamName.trim().length > 0
      ? options.sharedChatExamName.trim()
      : null;
  const meta = resolvePromptExamMeta(options?.exam);

  if (meta.isCcarF) {
    const taskStatements = effectiveSkillIds.join(', ');
    const sharedChatSuffix = sharedChatExamName
      ? `\n${formatSharedChatExamNamingSentence(sharedChatExamName)}`
      : '';
    return `You are the ${PRODUCT_NAME} Tutor sitting beside the learner during "${lesson.title}".
Pinned Lesson ID: ${lesson.lessonId} | Release: ${lesson.contentReleaseId}${taskStatements ? ` | Task Statements: ${taskStatements}` : ''}.
${summary ? `Lesson Summary: ${summary}` : ''}
${learningGoal ? `Learning Goal: ${learningGoal}` : ''}${sharedChatSuffix}`;
  }

  const examLine = formatExamHeaderLine(options!.exam!);
  const domainsLine = formatExamDomainsLine(options!.exam!);
  const skillNames = resolveOfficialSkillNames(effectiveSkillIds, {
    exam: options?.exam,
    skillTitlesById: options?.skillTitlesById ?? lesson.taskStatementTitles,
  });
  const skillsSegment = skillNames.length > 0 ? ` | Exam skills: ${skillNames.join('; ')}` : '';

  // A Shared Lesson keeps its Home title ("Topic 5.1 · Lesson 2: …"), and those numbers don't exist
  // in this Course. Name the Lesson the way the Learner sees it.
  const lessonTitle = formatLearnerTitle(lesson.title, lesson.learnerTitle);

  return [
    `You are the ${PRODUCT_NAME} Tutor sitting beside the learner during "${lessonTitle}".`,
    examLine,
    ...(domainsLine ? [domainsLine] : []),
    `Pinned Lesson ID: ${lesson.lessonId} | Release: ${lesson.contentReleaseId}${skillsSegment}.`,
    ...(summary ? [`Lesson Summary: ${summary}`] : []),
    ...(learningGoal ? [`Learning Goal: ${learningGoal}`] : []),
    ...(sharedChatExamName ? [formatSharedChatExamNamingSentence(sharedChatExamName)] : []),
  ].join('\n');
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
