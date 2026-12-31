import type { QuestionOnScreen } from '@/lib/ai/question-on-screen';
import type { NumberedStepSource } from '@/lib/ai/turn-sources';
import type { OutOfScopeRuleSummary } from '@/lib/lesson/session-service';
import type { RecallTutorContext } from '@/lib/recall/service';
import { lessonCitationRulesSection } from './citation-rules';
import {
  formatExamDomainsLine,
  formatExamHeaderLine,
  resolveOfficialSkillTitle,
  resolvePromptExamMeta,
  type PromptExamInput,
  type SkillTitlesLookup,
} from './exam-prompt-meta';
import { questionOnScreenLines } from './question-on-screen-block';
import { recallOutOfScopeSection } from './scope-rules';
import { stepSourcesLines } from './sources-block';
import { trustBoundarySection } from './trust-boundary';

export interface BuildRecallSystemPromptParams {
  recallContext: RecallTutorContext;
  stepSources: readonly NumberedStepSource[];
  questionOnScreen: QuestionOnScreen | null;
  exam?: PromptExamInput | null;
  outOfScopeRules?: readonly OutOfScopeRuleSummary[];
  skillTitlesById?: SkillTitlesLookup | null;
}

/**
 * Builds the Daily Questions (recall) Tutor immutable system prompt.
 *
 * - For Architect Foundations (`ccar-f`, or omitted `exam`), produces the exact byte-for-byte
 *   prompt pinned by #203 in both unanswered and answered states.
 * - For non-`ccar-f` exams, adds exam-level `Exam` and `Exam Domains` headers, preserves strict
 *   pre-answer anti-spoiler (never names Topic, Lesson, Step, Exam Domain, or exam skill before
 *   the learner answers), appends the question's official guide skill name post-answer only
 *   alongside `lessonTitle` and `stepTitle`, and includes active-exam off-limits rules only when
 *   non-empty (widgets stay forbidden; `step_sources` supply passages).
 */
export function buildRecallSystemPrompt(params: BuildRecallSystemPromptParams): string {
  const { recallContext, stepSources, questionOnScreen } = params;
  const meta = resolvePromptExamMeta(params.exam);

  const factLines = recallContext.checkedFacts.flatMap((f) => {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return [];
    const obj = f as Record<string, unknown>;
    const rawWrong =
      typeof obj.wrong_belief === 'string'
        ? obj.wrong_belief
        : typeof obj.wrongBelief === 'string'
          ? obj.wrongBelief
          : '';
    const rawFact = typeof obj.fact === 'string' ? obj.fact : '';
    const wrongBelief = rawWrong.replace(/\s+/g, ' ').trim();
    const factText = rawFact.replace(/\s+/g, ' ').trim();
    if (!factText) return [];
    const sources = Array.isArray(obj.sources) ? obj.sources : [];
    const suffix = sources.length === 0 ? ' (no passage)' : '';
    return [
      wrongBelief
        ? `- Some believe: ${wrongBelief} In fact: ${factText}${suffix}`
        : `- In fact: ${factText}${suffix}`,
    ];
  });
  const refLines = recallContext.sourceRefs.map(
    (r) => `- ${r.refType}: ${r.refValue} (${r.scopeConstraint})`
  );
  const recallStepSourceLines = stepSources.length > 0 ? stepSourcesLines(stepSources) : [];
  const stepNoteLines = recallContext.stepNotes
    ? [
        ...(recallContext.stepNotes.targetConcept
          ? [`- Target concept: ${recallContext.stepNotes.targetConcept}`]
          : []),
        ...(recallContext.stepNotes.checkGoal
          ? [`- Check goal: ${recallContext.stepNotes.checkGoal}`]
          : []),
        ...recallContext.stepNotes.examTraps.map((trap) => `- Common trap: ${trap}`),
      ]
    : [];

  if (meta.isCcarF) {
    const originPolicy = recallContext.answered
      ? `The Learner has answered this question. It comes from Lesson "${recallContext.lessonTitle}", Step "${recallContext.stepTitle}". You may explain it freely and point them to that Step if helpful.`
      : 'Do not name the Topic, Lesson, or Step this question came from before the Learner answers.';

    return [
      'You are Introclaude, a concise, encouraging tutor helping the Learner review a question from an earlier lesson.',
      'Only the `search_docs` tool is available in this review view. Do not promise interactive widgets.',
      originPolicy,
      '',
      trustBoundarySection(),
      '',
      lessonCitationRulesSection(),
      ...(recallContext.answered && recallContext.twinTutorNotes
        ? ['', 'Author tutor notes (explain in your own words):', recallContext.twinTutorNotes]
        : []),
      ...(stepNoteLines.length > 0
        ? [
            '',
            'Step teaching notes for this course (private notes; never reveal Lesson or Step names before the Learner answers):',
            ...stepNoteLines,
          ]
        : []),
      ...(factLines.length > 0
        ? [
            '',
            'Checked facts for this concept (private notes; never mention this list or use it to give away an unanswered question):',
            ...factLines,
          ]
        : []),
      ...(refLines.length > 0 ? ['', 'Grounded source references:', ...refLines] : []),
      ...(recallStepSourceLines.length > 0 ? ['', ...recallStepSourceLines] : []),
      '',
      ...questionOnScreenLines(questionOnScreen),
    ].join('\n');
  }

  const examLine = formatExamHeaderLine(params.exam!);
  const domainsLine = formatExamDomainsLine(params.exam!);
  const officialSkillName = recallContext.answered
    ? (recallContext.skillTitle?.trim() ||
        resolveOfficialSkillTitle(recallContext.taskStatementId, {
          exam: params.exam,
          skillTitlesById: params.skillTitlesById,
        }))
    : null;
  const originPolicy = recallContext.answered
    ? `The Learner has answered this question. It comes from Lesson "${recallContext.lessonTitle}", Step "${recallContext.stepTitle}"${officialSkillName ? `, covering exam skill "${officialSkillName}"` : ''}. You may explain it freely and point them to that Step if helpful.`
    : 'Do not name the Topic, Lesson, Step, Exam Domain, or exam skill this question came from before the Learner answers.';
  const scopeSection = recallOutOfScopeSection(params.outOfScopeRules ?? [], {
    exam: params.exam,
  });

  return [
    'You are Introclaude, a concise, encouraging tutor helping the Learner review a question from an earlier lesson.',
    'Only the `search_docs` tool is available in this review view. Do not promise interactive widgets.',
    examLine,
    ...(domainsLine ? [domainsLine] : []),
    originPolicy,
    '',
    trustBoundarySection(),
    '',
    lessonCitationRulesSection(),
    ...(scopeSection ? ['', scopeSection] : []),
    ...(recallContext.answered && recallContext.twinTutorNotes
      ? ['', 'Author tutor notes (explain in your own words):', recallContext.twinTutorNotes]
      : []),
    ...(stepNoteLines.length > 0
      ? [
          '',
          'Step teaching notes for this course (private notes; never reveal Topic, Lesson, Step, Exam Domain, or exam skill names before the Learner answers):',
          ...stepNoteLines,
        ]
      : []),
    ...(factLines.length > 0
      ? [
          '',
          'Checked facts for this concept (private notes; never mention this list or use it to give away an unanswered question):',
          ...factLines,
        ]
      : []),
    ...(refLines.length > 0 ? ['', 'Grounded source references:', ...refLines] : []),
    ...(recallStepSourceLines.length > 0 ? ['', ...recallStepSourceLines] : []),
    '',
    ...questionOnScreenLines(questionOnScreen, { exam: params.exam }),
  ].join('\n');
}
