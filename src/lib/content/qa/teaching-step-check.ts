import type { LoadedContentRelease } from '@/lib/content/loader';
import type { MockExamItemDocument, TopicTestItemDocument } from '@/lib/content/schemas';
import type { QaFinding, QaFindingSeverity } from './types';

export const TEACHING_STEP_ISSUE_CODES = {
  MISSING: 'MISSING_TEACHING_STEPS',
  UNKNOWN_LESSON: 'TEACHING_STEP_UNKNOWN_LESSON',
  UNKNOWN_BEAT: 'TEACHING_STEP_UNKNOWN_BEAT',
  TASK_STATEMENT_MISMATCH: 'TEACHING_STEP_TASK_STATEMENT_MISMATCH',
  DUPLICATE: 'TEACHING_STEP_DUPLICATE',
  MALFORMED: 'TEACHING_STEPS_MALFORMED',
} as const;

export type TeachingStepMode = 'warning' | 'blocker';

export interface TeachingStepCheckOptions {
  /**
   * Per-form severity override for missing/empty `teaching_steps` on active graded items,
   * keyed by `form_id` (falling back to `stable_form_id` if different).
   * Forms omitted from this map default to `defaultModeForMissingForm` (`'warning'`) unless
   * `releaseMode` is true.
   */
  modeByFormId?: Record<string, TeachingStepMode>;
  /**
   * Fallback mode when a form is omitted from `modeByFormId` and `releaseMode` is false.
   * Defaults to `'warning'` for `ccar-f` and direct callers; callers validating non-Architect
   * full-syllabus releases may set `'blocker'` so partial maps fail closed.
   */
  defaultModeForMissingForm?: TeachingStepMode;
  /**
   * When true, missing/empty `teaching_steps` on any active graded item is a `'blocker'`
   * regardless of `modeByFormId`.
   */
  releaseMode?: boolean;
}

export type TeachingStepCheckInput = Pick<
  LoadedContentRelease,
  'lessons' | 'topicTests' | 'mockExams'
>;

/**
 * Validates `teaching_steps` links on every active Topic Test and Mock Exam item:
 * - Missing/empty `teaching_steps`: `'blocker'` if `releaseMode || modeByFormId?.[formId] === 'blocker'`, else `'warning'`.
 * - `teaching_steps` that is not a list (possible only in persisted rows): always `'blocker'`.
 * - The same `(lesson_id, beat_id)` listed twice: always `'blocker'`, reported once per repeat.
 * - Unknown `lesson_id` or `beat_id` (not present in `loaded.lessons`): always `'blocker'`.
 * - Referenced Lesson does not cover the item's `primary_task_statement_id`: always `'blocker'`.
 *
 * Safe-aggregate friendly: messages and details contain ONLY `form_id`, `item_id`,
 * `lesson_id`, `beat_id`, and `primary_task_statement_id` — never item wording, options,
 * answer keys, or rationales.
 */
export function runTeachingStepCheck(
  loaded: TeachingStepCheckInput,
  options?: TeachingStepCheckOptions
): QaFinding[] {
  const findings: QaFinding[] = [];

  const lessonIndex = new Map<
    string,
    {
      beatIds: Set<string>;
      taskStatementIds: Set<string>;
    }
  >();

  for (const bundle of loaded.lessons) {
    const effectiveLesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
    lessonIndex.set(bundle.lesson.lesson_id, {
      beatIds: new Set(effectiveLesson.teaching_beats.map((b) => b.beat_id)),
      taskStatementIds: new Set(effectiveLesson.task_statement_ids),
    });
  }

  const activeItems: Array<{
    formId: string;
    stableFormId?: string;
    item: TopicTestItemDocument | MockExamItemDocument;
  }> = [];

  for (const tt of loaded.topicTests) {
    for (const item of tt.items) {
      if (item.status === 'active') {
        activeItems.push({
          formId: tt.form_id,
          stableFormId: tt.stable_form_id,
          item,
        });
      }
    }
  }

  for (const mock of loaded.mockExams) {
    for (const scenario of mock.scenarios) {
      for (const item of scenario.items) {
        if (item.status === 'active') {
          activeItems.push({
            formId: mock.form_id,
            stableFormId: mock.stable_form_id,
            item,
          });
        }
      }
    }
  }

  for (const { formId, stableFormId, item } of activeItems) {
    const steps = item.teaching_steps;
    const primaryTs = item.primary_task_statement_id;

    if (steps !== undefined && !Array.isArray(steps)) {
      findings.push({
        code: TEACHING_STEP_ISSUE_CODES.MALFORMED,
        severity: 'blocker',
        category: 'structural_integrity',
        targetType: 'item',
        targetId: item.item_id,
        message: `Item "${item.item_id}" in form "${formId}" has teaching_steps that is not a list`,
        detail: { form_id: formId, item_id: item.item_id },
      });
      continue;
    }

    if (!steps || steps.length === 0) {
      const modeMap = options?.modeByFormId;
      const formMode =
        modeMap && Object.prototype.hasOwnProperty.call(modeMap, formId)
          ? modeMap[formId]
          : modeMap &&
              stableFormId &&
              Object.prototype.hasOwnProperty.call(modeMap, stableFormId)
            ? modeMap[stableFormId]
            : (options?.defaultModeForMissingForm ?? 'warning');
      const severity: QaFindingSeverity =
        options?.releaseMode || formMode === 'blocker' ? 'blocker' : 'warning';

      findings.push({
        code: TEACHING_STEP_ISSUE_CODES.MISSING,
        severity,
        category: 'structural_integrity',
        targetType: 'item',
        targetId: item.item_id,
        message: `Item "${item.item_id}" in form "${formId}" (primary_task_statement_id="${primaryTs}") is missing teaching_steps`,
        detail: {
          form_id: formId,
          item_id: item.item_id,
          primary_task_statement_id: primaryTs,
        },
      });
      continue;
    }

    const seenSteps = new Set<string>();
    for (const step of steps) {
      const stepKey = JSON.stringify([step.lesson_id, step.beat_id]);
      if (seenSteps.has(stepKey)) {
        findings.push({
          code: TEACHING_STEP_ISSUE_CODES.DUPLICATE,
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'item',
          targetId: item.item_id,
          message: `Item "${item.item_id}" in form "${formId}" lists teaching step "${step.beat_id}" in lesson "${step.lesson_id}" more than once`,
          detail: {
            form_id: formId,
            item_id: item.item_id,
            lesson_id: step.lesson_id,
            beat_id: step.beat_id,
          },
        });
        continue;
      }
      seenSteps.add(stepKey);

      const lessonMeta = lessonIndex.get(step.lesson_id);
      if (!lessonMeta) {
        findings.push({
          code: TEACHING_STEP_ISSUE_CODES.UNKNOWN_LESSON,
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'item',
          targetId: item.item_id,
          message: `Item "${item.item_id}" in form "${formId}" references unknown lesson_id "${step.lesson_id}" (beat_id="${step.beat_id}", primary_task_statement_id="${primaryTs}")`,
          detail: {
            form_id: formId,
            item_id: item.item_id,
            lesson_id: step.lesson_id,
            beat_id: step.beat_id,
            primary_task_statement_id: primaryTs,
          },
        });
        continue;
      }

      if (!lessonMeta.beatIds.has(step.beat_id)) {
        findings.push({
          code: TEACHING_STEP_ISSUE_CODES.UNKNOWN_BEAT,
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'item',
          targetId: item.item_id,
          message: `Item "${item.item_id}" in form "${formId}" references unknown beat_id "${step.beat_id}" in lesson "${step.lesson_id}" (primary_task_statement_id="${primaryTs}")`,
          detail: {
            form_id: formId,
            item_id: item.item_id,
            lesson_id: step.lesson_id,
            beat_id: step.beat_id,
            primary_task_statement_id: primaryTs,
          },
        });
      }

      if (!lessonMeta.taskStatementIds.has(primaryTs)) {
        findings.push({
          code: TEACHING_STEP_ISSUE_CODES.TASK_STATEMENT_MISMATCH,
          severity: 'blocker',
          category: 'structural_integrity',
          targetType: 'item',
          targetId: item.item_id,
          message: `Item "${item.item_id}" in form "${formId}" references lesson "${step.lesson_id}" (beat_id="${step.beat_id}") which does not cover primary_task_statement_id "${primaryTs}"`,
          detail: {
            form_id: formId,
            item_id: item.item_id,
            lesson_id: step.lesson_id,
            beat_id: step.beat_id,
            primary_task_statement_id: primaryTs,
          },
        });
      }
    }
  }

  return findings;
}
