/**
 * React-free logic behind the Debrief workspace: request bodies, which drafts survive a reload or a
 * conflict, and whether a Tutor message was saved.
 */
import type { UIMessage } from 'ai';
import type {
  DataQuestionFocusPayload,
  PersistedSurfaceDTO,
  RpcRequest,
  SurfaceStatePatchRequest,
  TutorRequestBody,
  WidgetActionEvent,
} from '@/lib/contracts';
import {
  buildSurfaceProjections,
  extractClientSurfaceState,
} from '@/lib/a2ui/client-surface-utils';
import {
  formatDisplayLettersProse,
  normalizePickCount,
  resolveItemLetters,
} from '@/lib/assessments/multi-response';
import { formatScenarioHeading } from '@/lib/assessments/scenario-labels';
import type { DisplayLetter } from '@/lib/assessments/types';
import {
  formatTaskStatementHeadingLabel,
  isArchitectFoundationsExam,
} from '@/lib/course/learner-copy';
import type {
  DebriefPreloadedItemDTO,
  DebriefSummaryDTO,
  DebriefSummaryItemChipDTO,
} from '@/lib/debrief/types';
import type { SavedDebriefFocus } from '@/lib/tutor/composer-storage';
import { decideStoredDraft, type StoredSurfaceDraft } from '@/lib/a2ui/draft-sync';

export const FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE =
  'Based on the questions and explanations from this attempt, plus official sources. Extra practice here never changes your progress or review suggestions.' as const;

function formatMultiResponsePickedPhrase(
  selectedLetters: readonly DisplayLetter[],
  pickCount: 2 | 3,
  zeroText: 'leaving it unanswered' | 'leaving it blank'
): string {
  const count = selectedLetters.length;
  if (count === 0) return zeroText;
  const prose = formatDisplayLettersProse(selectedLetters);
  if (count >= pickCount) {
    return `options ${prose}`;
  }
  const noun = count === 1 ? 'option' : 'options';
  return `picking only ${noun} ${prose} (${count} of ${pickCount})`;
}

export function buildFocusedPrompt(
  item: DebriefPreloadedItemDTO,
  options?: {
    examId?: string | null;
    fallbackSkillTitle?: string | null;
    hideScenario?: boolean;
  }
): string {
  const scenarioPart =
    !options?.hideScenario && item.scenarioNumber ? ` in Scenario ${item.scenarioNumber}` : '';
  const skillLabel = formatTaskStatementHeadingLabel({
    examId: options?.examId,
    taskStatementId: item.primaryTaskStatementId,
    title: item.primaryTaskStatementTitle ?? options?.fallbackSkillTitle,
  });
  if (!item.isCorrect) {
    const { selectedLetters, correctLetters } = resolveItemLetters(item);
    const explicitPickCount = normalizePickCount(item.pickCount);
    const effectivePickCount: 2 | 3 | null =
      explicitPickCount ??
      (correctLetters.length === 2 || correctLetters.length === 3
        ? (correctLetters.length as 2 | 3)
        : null);
    const pickText =
      effectivePickCount !== null
        ? formatMultiResponsePickedPhrase(
            selectedLetters,
            effectivePickCount,
            'leaving it unanswered'
          )
        : (selectedLetters[0] ?? item.selectedDisplayLetter)
          ? `option ${selectedLetters[0] ?? item.selectedDisplayLetter}`
          : 'leaving it unanswered';
    return `Walk me through Question ${item.questionNumber}${scenarioPart} (${skillLabel}): why did ${pickText} miss the official rule, and can we do some extra practice?`;
  }
  return `Walk me through Question ${item.questionNumber}${scenarioPart} (${skillLabel}) to confirm my reasoning and offer extra practice if useful.`;
}

export function buildDebriefItemChipPrompt(
  chip: DebriefSummaryItemChipDTO,
  options?: {
    examId?: string | null;
    fallbackSkillTitle?: string | null;
    hasMockScenarios?: boolean;
  }
): string {
  const scenarioPrefix =
    options?.hasMockScenarios && chip.scenarioNumber ? ` in Scenario ${chip.scenarioNumber}` : '';
  const skillLabel = formatTaskStatementHeadingLabel({
    examId: options?.examId,
    taskStatementId: chip.primaryTaskStatementId,
    title: chip.primaryTaskStatementTitle ?? options?.fallbackSkillTitle,
  });
  if (chip.isCorrect) {
    return `Walk me through Question ${chip.questionNumber}${scenarioPrefix} (${skillLabel}) to double-check my reasoning and try extra practice if helpful.`;
  }
  const { selectedLetters, correctLetters } = resolveItemLetters(chip);
  const explicitPickCount = normalizePickCount(chip.pickCount);
  const effectivePickCount: 2 | 3 | null =
    explicitPickCount ??
    (correctLetters.length === 2 || correctLetters.length === 3
      ? (correctLetters.length as 2 | 3)
      : null);
  if (effectivePickCount !== null) {
    const pickText = formatMultiResponsePickedPhrase(
      selectedLetters,
      effectivePickCount,
      'leaving it blank'
    );
    const correctProse = formatDisplayLettersProse(correctLetters) || chip.correctDisplayLetter;
    const rightClause =
      correctLetters.length > 1
        ? `options ${correctProse} are right.`
        : `option ${correctProse} is right.`;
    return `Walk me through Question ${chip.questionNumber}${scenarioPrefix} (${skillLabel}): explain why ${pickText} missed the rule and why ${rightClause}`;
  }
  const singleSelectedLetter = selectedLetters[0] ?? chip.selectedDisplayLetter;
  const singleCorrectLetter = correctLetters[0] ?? chip.correctDisplayLetter;
  return `Walk me through Question ${chip.questionNumber}${scenarioPrefix} (${skillLabel}): explain why ${singleSelectedLetter ? `option ${singleSelectedLetter}` : 'leaving it blank'} missed the rule and why option ${singleCorrectLetter} is right.`;
}

export function isFlatMockDebriefSummary(
  debriefSummary: DebriefSummaryDTO | null | undefined
): boolean {
  return Boolean(
    debriefSummary &&
      debriefSummary.formKind === 'mock_exam' &&
      (debriefSummary.mockSummary?.scenarioBreakdown.length ?? 0) === 0
  );
}

export function resolveDebriefWorkspaceHeaderNote(
  debriefSummary: DebriefSummaryDTO | null | undefined
): string {
  if (isFlatMockDebriefSummary(debriefSummary)) {
    return FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE;
  }
  return debriefSummary?.ungradedDrillsNote ?? 'Extra practice';
}

export function buildDebriefStarterPrompts(params: {
  focusedItem: DebriefPreloadedItemDTO | null;
  debriefSummary: DebriefSummaryDTO | null;
  examId?: string | null;
}): string[] {
  const { focusedItem, debriefSummary } = params;
  const effectiveExamId = debriefSummary?.examId ?? params.examId ?? null;
  const isAfExam = isArchitectFoundationsExam(effectiveExamId);
  const isMockExamDebrief = debriefSummary?.formKind === 'mock_exam';
  const hasMockScenarios = Boolean(
    isMockExamDebrief && (debriefSummary?.mockSummary?.scenarioBreakdown.length ?? 0) > 0
  );

  if (focusedItem) {
    const fallbackSkillTitle =
      debriefSummary?.taskStatementBreakdown.find(
        (row) => row.taskStatementId === focusedItem.primaryTaskStatementId
      )?.title ?? null;
    const focusedSkillLabel = formatTaskStatementHeadingLabel({
      examId: effectiveExamId,
      taskStatementId: focusedItem.primaryTaskStatementId,
      title: focusedItem.primaryTaskStatementTitle ?? fallbackSkillTitle,
    });
    return [
      `Walk me through why the right answer works on Question ${focusedItem.questionNumber}.`,
      `What rule should I remember for ${focusedSkillLabel}?`,
      `Give me a similar practice question for Question ${focusedItem.questionNumber}.`,
    ];
  }
  if (debriefSummary?.overallScore.isPerfectScore) {
    return [
      'What rule should I remember for edge cases here?',
      'Give me a similar practice question to stretch my understanding.',
    ];
  }
  if (isMockExamDebrief) {
    const firstWeakScenario = hasMockScenarios
      ? debriefSummary?.mockSummary?.scenarioBreakdown.find((sc) => sc.missed > 0)
      : undefined;
    const scenarioPrompt = firstWeakScenario
      ? `Walk me through what I missed in ${formatScenarioHeading(firstWeakScenario.scenarioNumber, firstWeakScenario.title)}.`
      : 'Walk me through why the right answers work on my missed questions.';
    return [
      'Walk me through my biggest area to review first.',
      scenarioPrompt,
      isAfExam
        ? 'Give me a similar practice question on my weakest exam objective.'
        : 'Give me a similar practice question on my weakest exam skill.',
    ];
  }
  const topicSubject = debriefSummary?.topicTitle;
  return [
    'Walk me through why the right answer works on my missed questions.',
    topicSubject
      ? `What rules should I remember for ${topicSubject}?`
      : 'What rule should I remember for this?',
    'Give me a similar practice question on what I missed.',
  ];
}

type DraftOverlay = Record<string, Record<string, unknown>>;

/** The saved surface that a draft's edits were made against. */
export interface DraftBase {
  revision: number;
  state: Record<string, unknown>;
  /** `undefined` means unknown, which skips the server's changed-content check. */
  authoredContentSha256?: string | null;
}

export function draftBaseFromSurface(surface: PersistedSurfaceDTO): DraftBase {
  return {
    revision: surface.revision,
    state: extractClientSurfaceState(surface),
    authoredContentSha256: surface.authoredContentSha256,
  };
}

export function buildDebriefTutorBody(params: {
  sessionId: string;
  logicalTurnId: string;
  retry: boolean;
  submissionId?: string;
  widgetEvent?: WidgetActionEvent;
  userMessage: UIMessage | null;
  surfaces: PersistedSurfaceDTO[];
  dirtyDraftOverlay: DraftOverlay;
  focusItemPosition: number | null;
}): TutorRequestBody {
  const projections = buildSurfaceProjections(params.surfaces, params.dirtyDraftOverlay);
  return {
    sessionId: params.sessionId,
    logicalTurnId: params.logicalTurnId,
    retry: params.retry,
    ...(params.submissionId ? { submissionId: params.submissionId } : {}),
    ...(params.widgetEvent ? { widgetEvent: params.widgetEvent } : {}),
    ...(params.focusItemPosition !== null
      ? { focusItemPosition: params.focusItemPosition }
      : {}),
    ...(projections.length > 0 ? { surfaceProjections: projections } : {}),
    messages: params.userMessage ? [params.userMessage] : [],
  };
}

/** The last reply on the page. */
export function lastReplyId(messages: readonly UIMessage[]): string | null {
  return messages.findLast((m) => m.role === 'assistant')?.id ?? null;
}

/**
 * The question the card belongs on when the last reply moved it while this page was away. Null when
 * there is nothing to catch up on, or when the Learner chose this question after that reply.
 */
export function missedCardMove(params: {
  saved: SavedDebriefFocus | undefined;
  cardPosition: number | null;
  messages: readonly UIMessage[];
}): number | null {
  const { saved, cardPosition, messages } = params;
  if (!saved || cardPosition === null || saved.itemPosition !== cardPosition) return null;
  if (saved.afterMessageId === undefined) return null;
  const reply = messages.findLast((m) => m.role === 'assistant');
  if (!reply || reply.id === saved.afterMessageId) return null;
  for (const part of reply.parts) {
    if (part.type !== 'data-question-focus') continue;
    const move = part.data as DataQuestionFocusPayload;
    return move.from === cardPosition ? move.to : null;
  }
  return null;
}

/**
 * The message for a widget's "discuss" button. The submission id stays inside `widgetEvent`: sent at
 * the top level it links the submission to one turn, and a second click is rejected.
 */
export function buildCheckpointMessage(event: WidgetActionEvent): {
  text: string;
  extra: { submissionId?: string; widgetEvent: WidgetActionEvent };
} {
  return {
    text:
      typeof event.context.prompt === 'string'
        ? event.context.prompt
        : `Review my practice submission on ${event.surfaceId} (${event.name}).`,
    extra: { widgetEvent: event },
  };
}

export function buildSurfacePatchBody(params: {
  sessionId: string;
  expectedRevision: number;
  base: DraftBase;
  patch: Record<string, unknown>;
  activeStageTab?: boolean;
}): SurfaceStatePatchRequest {
  return {
    sessionId: params.sessionId,
    expectedRevision: params.expectedRevision,
    ...(params.base.authoredContentSha256 !== undefined
      ? { expectedAuthoredContentSha256: params.base.authoredContentSha256 }
      : {}),
    patch: params.patch,
    baseState: params.base.state,
    ...(params.activeStageTab !== undefined ? { activeStageTab: params.activeStageTab } : {}),
  };
}

export function buildSurfaceRpcBody(params: {
  sessionId: string;
  contentReleaseId: string;
  surface: PersistedSurfaceDTO | undefined;
  request: Omit<RpcRequest, 'sessionId'>;
}) {
  const sha = params.surface?.authoredContentSha256;
  return {
    sessionId: params.sessionId,
    ...params.request,
    ...(sha !== undefined ? { expectedAuthoredContentSha256: sha } : {}),
    ...(params.contentReleaseId ? { expectedContentReleaseId: params.contentReleaseId } : {}),
  };
}

/**
 * Which drafts to keep when the server's surfaces are loaded. A draft in memory is newer than its
 * stored copy, so it wins. `drop` lists drafts to delete from memory and storage.
 */
export function planDraftRestore(params: {
  surfaces: PersistedSurfaceDTO[];
  overlay: DraftOverlay;
  bases: Record<string, DraftBase>;
  readStored: (surfaceId: string) => StoredSurfaceDraft | null;
}): { overlay: DraftOverlay; bases: Record<string, DraftBase>; drop: string[] } {
  const overlay: DraftOverlay = {};
  const bases: Record<string, DraftBase> = {};
  const drop: string[] = [];

  for (const surface of params.surfaces) {
    const id = surface.surfaceId;
    const serverBase = draftBaseFromSurface(surface);
    const stored = params.readStored(id);
    const memoryPatch = params.overlay[id];
    const draftBase: DraftBase =
      memoryPatch && params.bases[id]
        ? params.bases[id]
        : stored
          ? {
              revision: stored.baseRevision,
              state:
                Object.keys(stored.baseState).length > 0 ? stored.baseState : serverBase.state,
              authoredContentSha256: stored.authoredContentSha256,
            }
          : serverBase;
    const patch = memoryPatch ?? stored?.patch;
    const draft = patch
      ? {
          patch,
          dirty: memoryPatch ? true : Boolean(stored?.dirty),
          authoredContentSha256: draftBase.authoredContentSha256,
        }
      : null;

    if (draft && decideStoredDraft(draft, serverBase) === 'restore') {
      overlay[id] = draft.patch;
      bases[id] = draftBase;
    } else {
      bases[id] = serverBase;
      if (draft) drop.push(id);
    }
  }
  return { overlay, bases, drop };
}

/**
 * Whether a widget action that succeeded also saved the draft. Answering a quick check or choosing
 * a scenario option uses the draft up. Other actions save only part of it, so keep whatever the
 * server does not have. An edit made while the action was running is always kept.
 */
export function shouldClearDraftAfterRpc(params: {
  usesUpDraft: boolean;
  draftChangedSinceStart: boolean;
  patch: Record<string, unknown> | undefined;
  serverState: Record<string, unknown>;
}): boolean {
  if (!params.patch || params.draftChangedSinceStart) return false;
  if (params.usesUpDraft) return true;
  return (
    decideStoredDraft({ patch: params.patch, dirty: true }, { state: params.serverState }) ===
    'adopt-server'
  );
}

function plainText(message: UIMessage): string {
  return (message.parts ?? [])
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n')
    .trim();
}

/** Whether the refetched conversation holds the message just sent, not an older identical one. */
export function wasMessageSaved(
  serverMessages: UIMessage[],
  idsBeforeSend: ReadonlySet<string>,
  text: string
): boolean {
  return serverMessages.some(
    (m) => m.role === 'user' && !idsBeforeSend.has(m.id) && plainText(m) === text.trim()
  );
}
