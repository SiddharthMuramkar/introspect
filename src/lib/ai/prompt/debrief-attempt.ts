import { sortDisplayLetters } from '@/lib/assessments/multi-response';
import { PRODUCT_NAME } from '@/lib/brand';
import { formatExamObjectiveLabel } from '@/lib/course/learner-copy';
import type {
  DebriefFocusedScenarioDTO,
  DebriefPreloadedItemDTO,
  DebriefSummaryDTO,
} from '@/lib/debrief/types';
import {
  formatExamDomainsLine,
  resolveOfficialSkillTitle,
  resolvePromptExamMeta,
  type PromptExamInput,
  type SkillTitlesLookup,
} from './exam-prompt-meta';

export interface DebriefPromptOptions {
  exam?: PromptExamInput | null;
  skillTitlesById?: SkillTitlesLookup | null;
  timeLimitMinutes?: number | null;
  hasScenarios?: boolean;
}

function positiveMinutes(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.round(value);
}

function isCleanOfficialSkillTitle(title: string | null | undefined, rawId: string): boolean {
  if (typeof title !== 'string') return false;
  const trimmed = title.trim();
  if (!trimmed) return false;
  if (trimmed === rawId.trim()) return false;
  if (/^Exam\s+objectives?\b/i.test(trimmed)) return false;
  return true;
}

function resolveNonCcarFSkillTitle(
  skillId: string,
  explicitTitle: string | null | undefined,
  options?: Pick<DebriefPromptOptions, 'exam' | 'skillTitlesById'>
): string | null {
  const fromLookup = resolveOfficialSkillTitle(skillId, {
    exam: options?.exam,
    skillTitlesById: options?.skillTitlesById,
  });
  if (options?.skillTitlesById && fromLookup) {
    return fromLookup;
  }
  if (isCleanOfficialSkillTitle(explicitTitle, skillId)) {
    return explicitTitle!.trim();
  }
  return fromLookup;
}

function resolveDebriefSkillLabel(
  skillId: string,
  explicitTitle: string | null | undefined,
  options?: Pick<DebriefPromptOptions, 'exam' | 'skillTitlesById'>
): string {
  return resolveNonCcarFSkillTitle(skillId, explicitTitle, options) ?? 'Exam skill';
}

export function formatPinnedDebriefItemBlock(
  item: DebriefPreloadedItemDTO,
  options?: DebriefPromptOptions
): string {
  const meta = resolvePromptExamMeta(options?.exam);
  const includeScenario = options?.hasScenarios !== false;

  const statusTag = item.isCorrect
    ? item.flagged
      ? 'Correct (Flagged)'
      : 'Correct'
    : item.isUnanswered
      ? item.flagged
        ? 'Unanswered / Incorrect (Flagged)'
        : 'Unanswered / Incorrect'
      : item.flagged
        ? 'Missed (Flagged)'
        : 'Missed';

  const optionsLines = item.options
    .map((opt) => {
      const markers: string[] = [];
      if (opt.isCorrect) markers.push('CORRECT');
      if (opt.isSelected) markers.push('LEARNER PICK');
      const markerSuffix = markers.length > 0 ? ` [${markers.join(', ')}]` : '';
      const rationaleLine = opt.rationale
        ? `\n    Pinned rationale: ${opt.rationale}`
        : '';
      return `  ${opt.displayLetter}. ${opt.textMarkdown}${markerSuffix}${rationaleLine}`;
    })
    .join('\n');

  const scenarioSuffix =
    includeScenario && item.scenarioNumber
      ? `, Scenario ${item.scenarioNumber}${item.scenarioTitle ? ` — ${item.scenarioTitle}` : ''}`
      : '';

  const skillHeading = meta.isCcarF
    ? formatExamObjectiveLabel(item.primaryTaskStatementId)
    : resolveDebriefSkillLabel(
        item.primaryTaskStatementId,
        item.primaryTaskStatementTitle,
        options
      );

  const pickCount =
    typeof item.pickCount === 'number' && item.pickCount > 1 ? item.pickCount : null;
  let pickAndAnswerLine: string;
  if (pickCount !== null) {
    const selectedLetters = sortDisplayLetters(
      Array.isArray(item.selectedDisplayLetters) && item.selectedDisplayLetters.length > 0
        ? item.selectedDisplayLetters
        : item.options.filter((opt) => opt.isSelected).map((opt) => opt.displayLetter)
    );
    const correctLetters = sortDisplayLetters(
      Array.isArray(item.correctDisplayLetters) && item.correctDisplayLetters.length > 0
        ? item.correctDisplayLetters
        : item.options.filter((opt) => opt.isCorrect).map((opt) => opt.displayLetter)
    );
    const learnerPickText =
      selectedLetters.length === 0
        ? 'Unanswered'
        : selectedLetters.length < pickCount
          ? `${selectedLetters.join(', ')} (${selectedLetters.length} of ${pickCount} picked, incomplete)`
          : selectedLetters.join(', ');
    const correctAnswerText =
      correctLetters.length > 0 ? correctLetters.join(', ') : item.correctDisplayLetter;
    pickAndAnswerLine = `Required picks: ${pickCount} | Learner picks: ${learnerPickText} | Correct answers: ${correctAnswerText}`;
  } else {
    pickAndAnswerLine = `Learner pick: ${item.selectedDisplayLetter ?? 'Unanswered (left blank)'} | Correct answer: ${item.correctDisplayLetter}`;
  }

  return [
    `### Question ${item.questionNumber} (${skillHeading}${scenarioSuffix}) — ${statusTag}`,
    `Stem: ${item.stemMarkdown}`,
    pickAndAnswerLine,
    `Options & Pinned Rationales:\n${optionsLines}`,
    `Pinned Explanation Summary: ${item.explanationSummary}`,
    ...sourceAndStepLines(item),
  ].join('\n');
}

function sourceAndStepLines(item: DebriefPreloadedItemDTO): string[] {
  const refsLine =
    item.sourceRefs.length > 0
      ? `Verified Official Refs: ${item.sourceRefs.map((r) => `${r.label} (${r.refValue})`).join('; ')}`
      : 'Verified Official Refs: (none recorded)';

  const teachingStepsLine =
    item.teachingSteps && item.teachingSteps.length > 0
      ? `Teaching Lesson Steps: ${item.teachingSteps.map((s) => `${s.lessonTitle} — Step ${s.stepNumber}: ${s.stepTitle} (${s.href})`).join('; ')}`
      : null;

  return [refsLine, ...(teachingStepsLine ? [teachingStepsLine] : [])];
}

export function debriefIdentitySection(
  debriefSummary: DebriefSummaryDTO,
  options?: DebriefPromptOptions
): string {
  const meta = resolvePromptExamMeta(options?.exam);
  const score = debriefSummary.overallScore;
  const isMockExam = debriefSummary.formKind === 'mock_exam';
  const answeredMissedCount = Math.max(0, score.missedCount - score.unansweredCount);
  const missedBreakdown =
    score.unansweredCount > 0
      ? `${score.missedCount} total missed (${answeredMissedCount} answered wrong, ${score.unansweredCount} unanswered)`
      : `${score.missedCount} total missed, 0 unanswered`;

  const topicPracticeNote =
    !isMockExam && debriefSummary.isPractice
      ? ' — same-day practice run; does not change topic status or clear review suggestions'
      : '';

  if (meta.isCcarF) {
    return `You are the ${PRODUCT_NAME} CCA-F AI Tutor conducting a post-submission Assessment Debrief for "${debriefSummary.formTitle}" (${isMockExam ? 'Mock exam' : 'Topic test'}${topicPracticeNote}).
Overall Score: ${score.accuracyPct}% (${score.correctCount}/${score.totalItems} correct, ${missedBreakdown}, ${score.flaggedCount} flagged).`;
  }

  const domainsLine = !isMockExam && options?.exam ? formatExamDomainsLine(options.exam) : '';
  return [
    `You are the ${PRODUCT_NAME} ${meta.fullName} (${meta.blueprintLabel}) AI Tutor conducting a post-submission Assessment Debrief for "${debriefSummary.formTitle}" (${isMockExam ? 'Mock exam' : 'Topic test'}${topicPracticeNote}).`,
    ...(domainsLine ? [domainsLine] : []),
    `Overall Score: ${score.accuracyPct}% (${score.correctCount}/${score.totalItems} correct, ${missedBreakdown}, ${score.flaggedCount} flagged).`,
  ].join('\n');
}

/** Starts with a line break when there is a mock exam summary, otherwise empty. */
export function mockExamSummaryBlock(
  debriefSummary: DebriefSummaryDTO,
  options?: DebriefPromptOptions
): string {
  const isMockExam = debriefSummary.formKind === 'mock_exam';
  const mockSummary = debriefSummary.mockSummary ?? null;
  if (!isMockExam || !mockSummary) {
    return '';
  }

  const meta = resolvePromptExamMeta(options?.exam);
  const useLegacyCcarFLayout =
    meta.isCcarF &&
    options?.hasScenarios !== false &&
    options?.timeLimitMinutes === undefined &&
    mockSummary.timeLimitMinutes === undefined;

  const domainLines = mockSummary.domainBreakdown
    .map(
      (d) =>
        `- ${d.code} (${d.weightPercent}%): ${d.title} — ${d.correct}/${d.total} (${d.accuracyPct}%)${d.belowThreshold ? ' [BELOW 80%]' : ''}`
    )
    .join('\n');
  const scenarioLines = mockSummary.scenarioBreakdown
    .map(
      (sc) =>
        `- Scenario ${sc.scenarioNumber} [internal ref: ${sc.scenarioId}]: ${sc.title} — ${sc.correct}/${sc.total} correct (${sc.missed} missed)`
    )
    .join('\n');
  const clusterLine = mockSummary.topGapCluster
    ? `${mockSummary.topGapCluster.label}: ${mockSummary.topGapCluster.summary} (Preloaded questions: ${mockSummary.preloadedItemPositions.map((p) => `Q${p + 1}`).join(', ')})`
    : 'None (perfect score — zero missed questions).';

  if (useLegacyCcarFLayout) {
    const reviewLine = mockSummary.isPractice
      ? 'Practice retake — does not replace the first Mock exam score or raise/clear review suggestions.'
      : mockSummary.reviewSuggestionsRaised.length > 0
        ? `Review suggestions raised (<80%): ${mockSummary.reviewSuggestionsRaised
            .map(
              (ev) =>
                `${formatExamObjectiveLabel(ev.taskStatementId)} (${ev.correct}/${ev.total}, ${ev.accuracyPct}%)`
            )
            .join('; ')}`
        : 'All exam objectives achieved >=80% — zero review suggestions raised.';

    return `
## Mock Exam Triage Summary
Attempt Kind: ${mockSummary.isFirstAttempt ? 'First attempt' : 'Practice retake'}${mockSummary.autoSubmittedOnExpiry ? ' (Auto-submitted on 120-minute timer expiry)' : ''}
Top Recurring Gap Cluster: ${clusterLine}
Review Suggestions: ${reviewLine}

### 5-Exam Domain Breakdown
${domainLines || '(No domain breakdown recorded.)'}

### 4-Scenario Breakdown
${scenarioLines || '(No scenario breakdown recorded.)'}`;
  }

  const timeLimitMinutes =
    positiveMinutes(options?.timeLimitMinutes) ??
    positiveMinutes(mockSummary.timeLimitMinutes) ??
    meta.contract?.mockShape.timeLimitMinutes ??
    120;
  const domainCount =
    mockSummary.domainBreakdown.length || meta.contract?.examDomains.length || 5;
  const hasScenarios =
    options?.hasScenarios !== undefined
      ? options.hasScenarios
      : mockSummary.scenarioBreakdown.length > 0;
  const scenarioCount = mockSummary.scenarioBreakdown.length || 4;

  const reviewLine = mockSummary.isPractice
    ? 'Practice retake — does not replace the first Mock exam score or raise/clear review suggestions.'
    : mockSummary.reviewSuggestionsRaised.length > 0
      ? `Review suggestions raised (<80%): ${mockSummary.reviewSuggestionsRaised
          .map((ev) => {
            const label = meta.isCcarF
              ? formatExamObjectiveLabel(ev.taskStatementId)
              : resolveDebriefSkillLabel(ev.taskStatementId, ev.title, options);
            return `${label} (${ev.correct}/${ev.total}, ${ev.accuracyPct}%)`;
          })
          .join('; ')}`
      : meta.isCcarF
        ? 'All exam objectives achieved >=80% — zero review suggestions raised.'
        : 'All exam skills achieved >=80% — zero review suggestions raised.';

  const scenarioSection = hasScenarios
    ? `

### ${scenarioCount}-Scenario Breakdown
${scenarioLines || '(No scenario breakdown recorded.)'}`
    : '';

  return `
## Mock Exam Triage Summary
Attempt Kind: ${mockSummary.isFirstAttempt ? 'First attempt' : 'Practice retake'}${mockSummary.autoSubmittedOnExpiry ? ` (Auto-submitted on ${timeLimitMinutes}-minute timer expiry)` : ''}
Top Recurring Gap Cluster: ${clusterLine}
Review Suggestions: ${reviewLine}

### ${domainCount}-Exam Domain Breakdown
${domainLines || '(No domain breakdown recorded.)'}${scenarioSection}`;
}

export function examObjectiveBreakdownSection(
  debriefSummary: DebriefSummaryDTO,
  options?: DebriefPromptOptions
): string {
  const meta = resolvePromptExamMeta(options?.exam);

  if (meta.isCcarF) {
    const breakdownLines = debriefSummary.taskStatementBreakdown
      .map(
        (ts) =>
          `- ${formatExamObjectiveLabel(ts.taskStatementId)} (${ts.title}): ${ts.correct}/${ts.total} (${ts.accuracyPct}%)${ts.belowThreshold ? ' [BELOW 80%]' : ''}`
      )
      .join('\n');

    return `## Exam Objective Breakdown
${breakdownLines || '(No exam objective breakdown recorded.)'}`;
  }

  const breakdownLines = debriefSummary.taskStatementBreakdown
    .map(
      (ts) =>
        `- ${resolveDebriefSkillLabel(ts.taskStatementId, ts.title, options)}: ${ts.correct}/${ts.total} (${ts.accuracyPct}%)${ts.belowThreshold ? ' [BELOW 80%]' : ''}`
    )
    .join('\n');

  return `## Exam Skill Breakdown
${breakdownLines || '(No exam skill breakdown recorded.)'}`;
}

export function debriefTriageSection(triageSummaryLines: readonly string[]): string {
  const triageBlock =
    triageSummaryLines.length > 0
      ? triageSummaryLines.map((line) => `- ${line}`).join('\n')
      : '- Review missed, flagged, or requested questions one at a time using the pinned attempt items below.';

  return `## Debrief Triage
${triageBlock}`;
}

/** Starts with a line break for a mock exam, otherwise empty. */
export function mockExamLoadersBlock(
  debriefSummary: DebriefSummaryDTO,
  preloadedItems: readonly DebriefPreloadedItemDTO[],
  options?: DebriefPromptOptions
): string {
  const score = debriefSummary.overallScore;
  const isMockExam = debriefSummary.formKind === 'mock_exam';
  if (!isMockExam) {
    return '';
  }

  const meta = resolvePromptExamMeta(options?.exam);
  const hasScenarios =
    options?.hasScenarios !== undefined
      ? options.hasScenarios
      : meta.isCcarF
        ? true
        : (debriefSummary.mockSummary?.scenarioBreakdown.length ?? 0) > 0;

  if (meta.isCcarF && hasScenarios) {
    return `
## Attempt-Scoped Lazy Loaders (60-Item Mock Exam Context Budget)
- Only compact triage plus the top recurring gap cluster (${preloadedItems.length} of ${score.totalItems} items) are preloaded below so the session stays within the 32,768-token prompt budget.
- Whenever the learner asks about any question NOT preloaded below, silently call \`load_attempt_item\` (pass \`questionNumber\` 1..60) to fetch its exact pinned revision, options, per-option rationales, official sources, and Scenario brief from THIS learner's submitted attempt.
- Whenever the learner asks to inspect misses in another Scenario, silently call \`load_scenario_misses\` (pass \`scenarioNumber\` 1..4) to load that pinned Scenario brief and all missed/flagged items in it.
- NEVER fabricate or guess stems, options, or rationales for questions not yet loaded; call the loader first. NEVER mention loader tool names or internal IDs to the learner.
- These loaders are strictly read-only and scoped to THIS learner's own submitted/expired attempt.`;
  }

  const totalItems =
    score.totalItems > 0
      ? score.totalItems
      : (meta.contract?.mockShape.questionsPerMock ?? 60);
  const scenarioCount = debriefSummary.mockSummary?.scenarioBreakdown.length || 4;

  const itemLoaderDetail = hasScenarios
    ? 'its exact pinned revision, options, per-option rationales, official sources, and Scenario brief'
    : 'its exact pinned revision, options, per-option rationales, and official sources';
  const scenarioLoaderLine = hasScenarios
    ? `\n- Whenever the learner asks to inspect misses in another Scenario, silently call \`load_scenario_misses\` (pass \`scenarioNumber\` 1..${scenarioCount}) to load that pinned Scenario brief and all missed/flagged items in it.`
    : '';

  return `
## Attempt-Scoped Lazy Loaders (${totalItems}-Item Mock Exam Context Budget)
- Only compact triage plus the top recurring gap cluster (${preloadedItems.length} of ${score.totalItems} items) are preloaded below so the session stays within the 32,768-token prompt budget.
- Whenever the learner asks about any question NOT preloaded below, silently call \`load_attempt_item\` (pass \`questionNumber\` 1..${totalItems}) to fetch ${itemLoaderDetail} from THIS learner's submitted attempt.${scenarioLoaderLine}
- NEVER fabricate or guess stems, options, or rationales for questions not yet loaded; call the loader first. NEVER mention loader tool names or internal IDs to the learner.
- These loaders are strictly read-only and scoped to THIS learner's own submitted/expired attempt.`;
}

export function pinnedQuestionsSection(
  preloadedItems: readonly DebriefPreloadedItemDTO[],
  options?: DebriefPromptOptions
): string {
  const preloadedItemsBlock =
    preloadedItems.length > 0
      ? preloadedItems.map((item) => formatPinnedDebriefItemBlock(item, options)).join('\n\n')
      : '(All items answered correctly with no missed items preloaded; give a short reply and one harder thing to try.)';

  return `## Pinned Attempt Items & Rationales (Immutable Prefix)
${preloadedItemsBlock}`;
}

/** The question of this turn. `question_on_screen` holds its text, options and explanation. */
export function focusedQuestionLines(params: {
  preloadedItems: readonly DebriefPreloadedItemDTO[];
  focusedItem: DebriefPreloadedItemDTO | null;
  focusedScenario?: DebriefFocusedScenarioDTO | null;
  exam?: PromptExamInput | null;
  skillTitlesById?: SkillTitlesLookup | null;
  hasScenarios?: boolean;
}): string[] {
  const meta = resolvePromptExamMeta(params.exam);
  const includeScenario = params.hasScenarios !== false;
  const lines: string[] = [];
  if (params.focusedItem) {
    const alreadyPreloaded = params.preloadedItems.some(
      (p) => p.itemPosition === params.focusedItem!.itemPosition
    );
    if (meta.isCcarF) {
      lines.push(
        `focused_question: Question ${params.focusedItem.questionNumber} (position=${params.focusedItem.itemPosition}, item_id=${params.focusedItem.itemId}, Task Statement ${params.focusedItem.primaryTaskStatementId})`
      );
    } else {
      const skillTitle = resolveNonCcarFSkillTitle(
        params.focusedItem.primaryTaskStatementId,
        params.focusedItem.primaryTaskStatementTitle,
        { exam: params.exam, skillTitlesById: params.skillTitlesById }
      );
      const skillSuffix = skillTitle ? `, exam skill "${skillTitle}"` : '';
      lines.push(
        `focused_question: Question ${params.focusedItem.questionNumber} (position=${params.focusedItem.itemPosition}, item_id=${params.focusedItem.itemId}${skillSuffix})`
      );
    }
    if (includeScenario && params.focusedScenario) {
      lines.push(
        `focused_scenario: Scenario ${params.focusedScenario.scenarioNumber} (scenarioId=${params.focusedScenario.scenarioId}, ${params.focusedScenario.archetype}) — ${params.focusedScenario.title}`
      );
      if (!alreadyPreloaded) {
        lines.push(
          `focused_scenario_brief_excerpt: ${params.focusedScenario.bodyMarkdown.slice(0, 1400)}`
        );
      }
    }
    if (!alreadyPreloaded) {
      lines.push(...sourceAndStepLines(params.focusedItem));
    }
  }

  return lines;
}
