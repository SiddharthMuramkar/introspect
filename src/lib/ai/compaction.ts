import crypto from 'node:crypto';
import type { UIMessage } from 'ai';
import {
  hasServerOnlyToolInput,
  isForbiddenSecretKey,
  redactSecretsDeep,
  scrubSecretText,
  stripServerOnlyToolInput,
} from '@/lib/a2ui/redaction';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import type { LessonFact, LessonGuideDifference } from '@/lib/content/lesson-facts';
import type { PublicLessonDTO } from '@/lib/content/projections';
import type {
  CitationRecord,
  CompactionSummary,
  LessonProgressDTO,
  LessonViewMode,
  SurfaceProjection,
  TeachingBeatDTO,
} from '@/lib/contracts';
import type {
  DebriefFocusedScenarioDTO,
  DebriefPreloadedItemDTO,
  DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { questionFocusPart } from '@/lib/debrief/card-focus';
import type { StoredMessageRow } from '@/lib/db/tutor-sessions';
import type { OutOfScopeRuleSummary } from '@/lib/lesson/session-service';
import { isStepOpenerMessage } from '@/lib/lesson/step-openers';
import { getServerClock } from '@/lib/testing/adapters';
import { TUTOR_MAX_INPUT_TOKENS } from './lithosai';
import {
  citationReminderRules,
  debriefCitationRulesSection,
  lessonCitationRulesSection,
} from './prompt/citation-rules';
import {
  debriefIdentitySection,
  debriefTriageSection,
  examObjectiveBreakdownSection,
  focusedQuestionLines,
  mockExamLoadersBlock,
  mockExamSummaryBlock,
  pinnedQuestionsSection,
} from './prompt/debrief-attempt';
import { debriefPracticeRulesSection } from './prompt/debrief-practice-rules';
import { debriefReplyRulesSection } from './prompt/debrief-reply-rules';
import {
  resolvePromptExamMeta,
  type PromptExamInput,
  type SkillTitlesLookup,
} from './prompt/exam-prompt-meta';
import { firstTryLines } from './prompt/first-try-block';
import { lessonFactsBlock, lessonGuideDifferencesBlock } from './prompt/lesson-facts-block';
import {
  lessonIdentitySection,
  lessonStepsSection,
  lessonWidgetAssetsSection,
} from './prompt/lesson-outline';
import { misconceptionRulesSection } from './prompt/misconception-rules';
import {
  lessonOpenQuestionReplyRules,
  lessonOpenQuestionViewRules,
  openQuestionReminderRules,
} from './prompt/open-question-rules';
import { questionOnScreenLines } from './prompt/question-on-screen-block';
import {
  labReminderRules,
  lessonReplyRulesSection,
  replyReminderRules,
  unfinishedExerciseReminderRules,
} from './prompt/reply-rules';
import { debriefLookupAndScopeSection, lessonLookupAndScopeSection } from './prompt/scope-rules';
import {
  QUESTION_SOURCES_LABEL,
  officialSourcesSection,
  searchCitationLines,
  stepSourcesLines,
} from './prompt/sources-block';
import { formatSurfaceProjectionLine } from './prompt/surface-lines';
import {
  escapeClosingTag,
  sanitizeSummarySnippet,
  sanitizeSurfaceIdForPrompt,
  wrapUntrustedLearnerTextForPrompt,
} from './prompt/text-safety';
import { trustBoundarySection } from './prompt/trust-boundary';
import { lessonViewRulesSection } from './prompt/view-rules';
import type { QuestionOnScreen } from './question-on-screen';
import type { NumberedStepSource } from './turn-sources';

export {
  sanitizeUntrustedLearnerTextForPrompt,
  wrapUntrustedLearnerTextForPrompt,
} from './prompt/text-safety';

const FORBIDDEN_REASONING_KEYS = new Set([
  'reasoning',
  'reasoning_content',
  'reasoningtext',
  'thinking',
]);

const RESERVED_USER_MESSAGE_ID_PREFIXES = [
  'step_opener_',
  'compaction_summary_',
  'debrief_compaction_',
] as const;

function sliceSurrogateSafe(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return '';
  if (text.length <= maxUnits) return text;
  let end = maxUnits;
  const code = text.charCodeAt(end - 1);
  // Strip trailing lone high surrogate (0xD800..0xDBFF)
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

function trimMessageTextToTokenBudget(
  msg: UIMessage,
  availableTokens: number
): UIMessage {
  const suffix = '... [trimmed to input budget]';
  const lastText = extractPlainTextFromMessage(msg);
  if (!lastText) return msg;

  const makeCandidate = (prefixLen: number): UIMessage => ({
    ...msg,
    parts: [
      {
        type: 'text',
        text:
          prefixLen >= lastText.length
            ? lastText
            : `${sliceSurrogateSafe(lastText, prefixLen)}${suffix}`,
      },
    ],
  });

  if (estimateMessageTokens(makeCandidate(lastText.length)) <= availableTokens) {
    return msg;
  }

  let lo = 0;
  let hi = lastText.length;
  let best = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const cand = makeCandidate(mid);
    if (estimateMessageTokens(cand) <= availableTokens) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return makeCandidate(best);
}

export function stripSecretsAndReasoningDeep<T>(
  value: T,
  knownSecretLiterals: readonly string[] = []
): T {
  const walk = (node: unknown): unknown => {
    if (node === null || node === undefined) return node;
    if (typeof node === 'string') {
      return scrubSecretText(node, knownSecretLiterals);
    }
    if (typeof node !== 'object') return node;
    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (FORBIDDEN_REASONING_KEYS.has(lower) || isForbiddenSecretKey(k)) continue;
      out[k] = walk(v);
    }
    return out;
  };
  return walk(value) as T;
}

/**
 * Sanitizes a single UIMessage for TEXT persistence in Neon `messages.message_text`:
 * - Strips ALL raw reasoning parts/fields (`reasoning`, `reasoning_content`, `thinking`, `reasoningText`)
 * - Strips ALL unpaired/incomplete tool calls
 * - Strips ALL secret grading fields (`answerKey`, `rationale`, `correctOptionId`, `flawType`, `serverSecrets`, etc.)
 * - Scrubs secret text patterns & known secret literals from text/error parts
 */
export function sanitizeMessageForPersistence(
  msg: UIMessage,
  knownSecretLiterals: readonly string[] = []
): UIMessage | null {
  if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) return null;
  const rawParts = Array.isArray(msg.parts) ? msg.parts : [];
  const cleanParts: UIMessage['parts'] = [];

  for (const part of rawParts) {
    if (!part || typeof part !== 'object') continue;
    const p = part as Record<string, unknown>;
    const type = typeof p.type === 'string' ? p.type : '';

    // NEVER persist raw reasoning or transient status/telemetry parts
    if (
      type === 'reasoning' ||
      type.startsWith('reasoning-') ||
      type === 'data-telemetry' ||
      type === 'data-citation' ||
      type === 'data-turn-status'
    ) {
      continue;
    }

    // Role 'user' messages may ONLY persist plain text parts (never client-forged tool/data parts)
    if (msg.role === 'user') {
      if (type === 'text' && typeof p.text === 'string' && p.text.length > 0) {
        const cleanText = scrubSecretText(p.text, knownSecretLiterals);
        if (cleanText.length > 0) {
          cleanParts.push({ type: 'text', text: cleanText });
        }
      }
      continue;
    }

    // Only keep completed tool calls; drop any unpaired/pending tool invocations
    if (type.startsWith('tool-') || type === 'dynamic-tool') {
      const state = p.state;
      if (state === 'output-available' || state === 'output-error' || state === 'output-denied') {
        const toolName =
          type === 'dynamic-tool' ? String(p.toolName ?? '') : type.slice('tool-'.length);
        const visiblePart: Record<string, unknown> = { ...p };
        if (hasServerOnlyToolInput(toolName)) {
          delete visiblePart.rawInput;
          if ('input' in p) visiblePart.input = stripServerOnlyToolInput(toolName, p.input);
          if ('errorText' in p) visiblePart.errorText = 'Tool call failed.';
        }
        const sanitizedToolPart = stripSecretsAndReasoningDeep(visiblePart, knownSecretLiterals);
        cleanParts.push(sanitizedToolPart as unknown as UIMessage['parts'][number]);
      }
      continue;
    }

    if (type === 'text') {
      if (typeof p.text === 'string' && p.text.length > 0) {
        const cleanText = scrubSecretText(p.text, knownSecretLiterals);
        if (cleanText.length > 0) {
          cleanParts.push({ type: 'text', text: cleanText });
        }
      }
      continue;
    }

    if (type === 'data-a2ui' || type === 'data-widget-fallback') {
      const redactedPart = redactSecretsDeep(
        stripSecretsAndReasoningDeep(part, knownSecretLiterals),
        { scrubStrings: true, knownSecretLiterals }
      );
      cleanParts.push(redactedPart);
      continue;
    }

    if (type === 'data-question-focus') cleanParts.push(...questionFocusPart(p.data));

    if (type === 'data-new-view' && p.data && typeof p.data === 'object' && !Array.isArray(p.data)) {
      const d = p.data as Record<string, unknown>;
      if (typeof d.surfaceId === 'string' && d.surfaceId.trim().length > 0) {
        cleanParts.push({
          type: 'data-new-view',
          data: {
            surfaceId: d.surfaceId.trim(),
            beatIndex:
              typeof d.beatIndex === 'number' && Number.isInteger(d.beatIndex) && d.beatIndex >= 0
                ? d.beatIndex
                : 0,
            beatId: typeof d.beatId === 'string' && d.beatId.trim().length > 0 ? d.beatId.trim() : null,
          },
        } as unknown as UIMessage['parts'][number]);
      }
    }
  }

  if (cleanParts.length === 0) return null;
  const rawId = typeof msg.id === 'string' ? msg.id.trim() : '';
  const safeId =
    msg.role === 'user' &&
    (!rawId || RESERVED_USER_MESSAGE_ID_PREFIXES.some((prefix) => rawId.startsWith(prefix)))
      ? `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
      : rawId || `msg_${Date.now().toString(36)}`;
  return {
    id: safeId,
    role: msg.role,
    parts: cleanParts,
  };
}

export function extractPlainTextFromMessage(msg: UIMessage): string {
  if (!Array.isArray(msg.parts)) return '';
  return msg.parts
    .filter((p): p is Extract<typeof p, { type: 'text' }> => p?.type === 'text')
    .map((p) => p.text)
    .join('\n')
    .trim();
}

/**
 * Deterministic token count heuristic (~4 chars/token + small structural overhead)
 * used for 32,768-token prompt budget projection and compaction triggers.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 4);
}

export function estimateMessageTokens(msg: UIMessage): number {
  return estimateModelInputTokens(msg.parts ?? []) + 12;
}

/** Budget the serialized provider payload, including punctuation and UTF-8 text. */
export function estimateModelInputTokens(value: unknown): number {
  return Math.ceil(Buffer.byteLength(JSON.stringify(value), 'utf8') / 3);
}

/**
 * Builds the BYTE-IDENTICAL immutable initial system prompt prefix for a pinned Lesson.
 * Contains ONLY static Tutor pedagogy, pinned Lesson blueprint/beats, §17 rules,
 * and preloaded core official citations [1..k] sorted by citation_index ASC.
 *
 * NEVER includes dynamic beat progress, live turn state, or dynamic search_docs results
 * so LithosAI 256-token auto prefix caching hits every turn (including after compaction).
 */
export function buildLessonImmutableSystemPrompt(params: {
  lesson: PublicLessonDTO;
  beats: TeachingBeatDTO[];
  preloadedCitations: CitationRecord[];
  outOfScopeRules: OutOfScopeRuleSummary[];
  facts?: readonly LessonFact[];
  guideDifferences?: readonly LessonGuideDifference[];
  examGuideVersion?: string;
  sources?: Parameters<typeof officialSourcesSection>[1];
  exam?: PromptExamInput | null;
  skillTitlesById?: SkillTitlesLookup | null;
  sharedChatExamName?: string | null;
}): string {
  const misconceptions = misconceptionRulesSection({ exam: params.exam });
  const facts = lessonFactsBlock(params.facts ?? []);
  const guideDiffs = lessonGuideDifferencesBlock(
    params.guideDifferences ?? [],
    params.facts ?? [],
    params.examGuideVersion
  );
  const middleRaw = `${misconceptions}${facts}${guideDiffs}`;
  const middleBlock = misconceptions
    ? `\n\n${middleRaw}`
    : middleRaw
      ? `\n\n${middleRaw.replace(/^\n+/, '')}`
      : '';
  const sourcesOptions =
    params.exam !== undefined || params.sources
      ? {
          ...params.sources,
          ...(params.sources?.exam === undefined && params.exam !== undefined
            ? { exam: params.exam }
            : {}),
        }
      : undefined;

  return `${lessonIdentitySection(params.lesson, {
    exam: params.exam,
    skillTitlesById: params.skillTitlesById,
    sharedChatExamName: params.sharedChatExamName,
  })}

${trustBoundarySection()}

${lessonStepsSection(params.beats)}

${lessonWidgetAssetsSection(params.lesson)}

${lessonReplyRulesSection(lessonOpenQuestionReplyRules(), { exam: params.exam })}

${lessonCitationRulesSection()}

${lessonViewRulesSection(lessonOpenQuestionViewRules())}

${lessonLookupAndScopeSection(params.outOfScopeRules, { exam: params.exam })}${middleBlock}

${officialSourcesSection(params.preloadedCitations, sourcesOptions)}`;
}

/** Sits right after the learner's message, where the model follows it more reliably than the long system prompt. */
function buildReplyReminder(
  projections: readonly SurfaceProjection[],
  focus?: {
    lessonView: LessonViewMode;
    activeQuizSurfaceId?: string | null;
    triggeredWidgetEvent?: { name: string; surfaceId: string } | null;
  }
): string {
  const rules = [
    ...replyReminderRules(),
    ...citationReminderRules(),
    ...openQuestionReminderRules(projections),
    ...unfinishedExerciseReminderRules(projections),
    ...labReminderRules(projections),
  ];
  const isDiscussCheck = focus?.triggeredWidgetEvent?.name.trim() === 'discuss_concept_check';
  const rawFocusCheckSurfaceId =
    isDiscussCheck && focus?.triggeredWidgetEvent?.surfaceId.trim()
      ? focus.triggeredWidgetEvent.surfaceId.trim()
      : focus?.lessonView === 'quiz' && focus.activeQuizSurfaceId?.trim()
        ? focus.activeQuizSurfaceId.trim()
        : null;
  if (rawFocusCheckSurfaceId) {
    const safeFocusCheckSurfaceId = sanitizeSurfaceIdForPrompt(rawFocusCheckSurfaceId);
    const checkKindLabel = focus?.lessonView === 'quiz' ? 'quiz check' : 'check';
    const focusedProjection = projections.find((p) => p.surfaceId === rawFocusCheckSurfaceId);
    const focusedGrading = (
      focusedProjection?.summary as Record<string, unknown> | null | undefined
    )?.grading;
    const isFocusedGraded = Boolean(
      focusedGrading && typeof focusedGrading === 'object' && !Array.isArray(focusedGrading)
    );
    rules.push(
      isFocusedGraded
        ? `The learner is currently viewing the graded Concept Check at surface_id=${safeFocusCheckSurfaceId} (listed first in surface_projections); address that exact check and its graded result directly without asking which ${checkKindLabel} they mean, while keeping any other unanswered check hidden`
        : `The learner is currently viewing the Concept Check at surface_id=${safeFocusCheckSurfaceId} (listed first in surface_projections); address that exact check directly without asking which ${checkKindLabel} they mean, while still respecting the unanswered-check anti-spoiler rule since it has no grading`
    );
  }
  return `reply_rules: ${rules.join('. ')}.`;
}

const PAREN_CITATION_GROUP_RE =
  /[ \t]*\([ \t]*(?:(?:see|sources?|docs?)[ \t]*:?[ \t]*)?\[\d{1,3}\](?:[ \t]*(?:[,;&–-][ \t]*)?(?:(?:and|or)[ \t]+)?\[\d{1,3}\])*[ \t]*\)/gi;
const INLINE_CITATION_GROUP_RE =
  /[ \t]*\[\d{1,3}\](?:[ \t]*(?:[,;&–-][ \t]*)?(?:(?:and|or)[ \t]+)?\[\d{1,3}\])*/gi;

/**
 * Strips `[n]` citation handles (including parenthetical `(see [1], [2])` groups) from
 * earlier other-exam Assistant text in model input ONLY (never mutates stored Neon rows).
 */
export function stripCitationMarkersForMixedExam(text: string): string {
  const stripped = text
    .replace(PAREN_CITATION_GROUP_RE, '')
    .replace(INLINE_CITATION_GROUP_RE, '');
  return stripped
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

function resolveRowExamCode(row: StoredMessageRow): ExamCode | null {
  // Turnless rows (including step_opener_*) never have a turn exam_id and NEVER trigger mixed-exam mode.
  if (row.turnId === null || (row.role === 'assistant' && isStepOpenerMessage(row.message))) {
    return null;
  }
  if (typeof row.turnExamId === 'string' && row.turnExamId.trim().length > 0) {
    return normalizeExamCode(row.turnExamId);
  }
  // Pre-#208 turn-bearing rows without an explicit exam_id default to 'ccar-f'.
  return 'ccar-f';
}

/**
 * Returns true iff ANY committed turn-bearing message in `committedMessages` was produced under
 * a different exam than `activeExam`. Turnless `step_opener_*` rows NEVER trigger mixed-exam mode.
 */
export function detectMixedExamChat(
  committedMessages: readonly StoredMessageRow[],
  activeExam?: PromptExamInput | null
): boolean {
  const activeExamCode = resolvePromptExamMeta(activeExam).examCode;
  for (const row of committedMessages) {
    const rowExam = resolveRowExamCode(row);
    if (rowExam !== null && rowExam !== activeExamCode) {
      return true;
    }
  }
  return false;
}

function transformOtherExamAssistantForModelInput(
  row: StoredMessageRow,
  otherExamCode: ExamCode
): UIMessage {
  const otherExamName = resolvePromptExamMeta({ examCode: otherExamCode }).fullName;
  const plainText = extractPlainTextFromMessage(row.message);
  const cleaned = stripCitationMarkersForMixedExam(plainText);
  const taggedText = cleaned
    ? `[Earlier reply for ${otherExamName}] ${cleaned}`
    : `[Earlier reply for ${otherExamName}]`;
  return {
    id: row.message.id,
    role: 'assistant',
    parts: [{ type: 'text', text: taggedText }],
  };
}

function buildDynamicContextTail(params: {
  beats: TeachingBeatDTO[];
  progress: LessonProgressDTO;
  lessonView?: LessonViewMode;
  quizQuestionIndex?: number;
  activeQuizSurfaceId?: string | null;
  triggeredWidgetEvent?: { name: string; surfaceId: string } | null;
  dynamicCitations: CitationRecord[];
  stepSources?: readonly NumberedStepSource[];
  questionOnScreen?: QuestionOnScreen | null;
  surfaceProjections?: SurfaceProjection[];
  previousReplyStopped?: boolean;
  exam?: PromptExamInput | null;
  sanitizeNonHome?: boolean;
  mixedExamActiveLine?: string | null;
}): string {
  const currentBeat = params.beats[params.progress.currentBeatIndex] ?? params.beats[0];
  const lessonView = params.lessonView ?? 'step';
  const activeQuizSurfaceId =
    lessonView === 'quiz' &&
    typeof params.activeQuizSurfaceId === 'string' &&
    params.activeQuizSurfaceId.trim()
      ? params.activeQuizSurfaceId.trim()
      : null;
  const triggeredWidgetEvent =
    params.triggeredWidgetEvent &&
    typeof params.triggeredWidgetEvent.name === 'string' &&
    params.triggeredWidgetEvent.name.trim() &&
    typeof params.triggeredWidgetEvent.surfaceId === 'string' &&
    params.triggeredWidgetEvent.surfaceId.trim()
      ? {
          name: params.triggeredWidgetEvent.name,
          surfaceId: params.triggeredWidgetEvent.surfaceId.trim(),
        }
      : null;
  const safeTriggeredActionName = triggeredWidgetEvent
    ? escapeClosingTag(
        escapeClosingTag(sanitizeSummarySnippet(triggeredWidgetEvent.name), 'learner_message'),
        'widget_state'
      ) || 'widget_action'
    : null;
  const lines: string[] = [
    '[LIVE_LESSON_CONTEXT]',
    `lesson_status: ${params.progress.status}`,
    `lesson_view: ${lessonView}`,
    ...(lessonView === 'quiz' && typeof params.quizQuestionIndex === 'number'
      ? [`quiz_question_index: ${params.quizQuestionIndex}`]
      : []),
    ...(activeQuizSurfaceId && typeof params.quizQuestionIndex === 'number'
      ? [`quiz_question_number: ${params.quizQuestionIndex + 1}`]
      : []),
    ...(activeQuizSurfaceId
      ? [`active_quiz_surface_id: ${sanitizeSurfaceIdForPrompt(activeQuizSurfaceId)}`]
      : []),
    ...(triggeredWidgetEvent && safeTriggeredActionName
      ? [
          `triggered_widget_action: ${safeTriggeredActionName} on surface_id=${sanitizeSurfaceIdForPrompt(triggeredWidgetEvent.surfaceId)}`,
        ]
      : []),
    `current_beat: ${params.progress.currentBeatIndex + 1}/${params.progress.totalBeats} (${currentBeat?.beatId ?? 'beat_1'}: ${currentBeat?.title ?? ''})`,
    `completed_beats: [${params.progress.completedBeats.join(', ')}]`,
  ];

  if (lessonView === 'step' && currentBeat?.examTraps?.length) {
    lines.push(`Possible misconceptions for this step: ${JSON.stringify(currentBeat.examTraps)}`);
  }

  if (currentBeat?.learner) {
    lines.push('current_step_learner_text:');
    if (currentBeat.learner.title) {
      lines.push(`  title: ${currentBeat.learner.title}`);
    }
    if (currentBeat.learner.explain) {
      lines.push(`  explain: ${currentBeat.learner.explain}`);
    }
    if (currentBeat.learner.tryIt) {
      lines.push(`  try_it: ${currentBeat.learner.tryIt}`);
    }
    if (currentBeat.learner.opener) {
      lines.push(`  opener: ${currentBeat.learner.opener}`);
    }
  }

  lines.push(...questionOnScreenLines(params.questionOnScreen ?? null, { exam: params.exam }));

  if (params.surfaceProjections && params.surfaceProjections.length > 0) {
    lines.push('surface_projections:');
    const focusedSurfaceId = triggeredWidgetEvent?.surfaceId ?? activeQuizSurfaceId ?? null;
    const orderedForView =
      lessonView === 'quiz' || focusedSurfaceId
        ? [...params.surfaceProjections].sort((a, b) => {
            if (focusedSurfaceId) {
              const focusDiff =
                Number(b.surfaceId === focusedSurfaceId) -
                Number(a.surfaceId === focusedSurfaceId);
              if (focusDiff !== 0) return focusDiff;
            }
            if (lessonView === 'quiz') {
              return (
                Number(b.widgetKind === 'concept_check') -
                Number(a.widgetKind === 'concept_check')
              );
            }
            return 0;
          })
        : params.surfaceProjections;
    const shown = orderedForView.slice(0, 12);
    lines.push(
      ...shown.map((p) =>
        formatSurfaceProjectionLine(p, 1200, { sanitizeNonHome: params.sanitizeNonHome })
      )
    );
    lines.push(...firstTryLines(shown));
  }

  lines.push(...stepSourcesLines(params.stepSources ?? []));
  lines.push(...searchCitationLines(params.dynamicCitations));

  if (params.mixedExamActiveLine) {
    lines.push(params.mixedExamActiveLine);
  }

  if (params.previousReplyStopped) {
    lines.push(
      'previous_reply_stopped: true (Your immediately preceding reply was stopped mid-way by the learner. If they ask you to carry on or continue, pick up from where that reply ended without repeating what you already said.)'
    );
  }

  lines.push(
    buildReplyReminder(params.surfaceProjections ?? [], {
      lessonView,
      activeQuizSurfaceId,
      triggeredWidgetEvent,
    })
  );

  return lines.join('\n');
}

function attachTailToLatestUserMessage(
  messages: UIMessage[],
  tail: string,
  syntheticSummaryMessages?: ReadonlySet<UIMessage>
): UIMessage[] {
  const cloned = messages.map((m) => ({
    ...m,
    parts: Array.isArray(m.parts)
      ? m.parts.map((p) => {
          if (
            m.role === 'user' &&
            !syntheticSummaryMessages?.has(m) &&
            p &&
            typeof p === 'object' &&
            (p as { type?: unknown }).type === 'text' &&
            typeof (p as { text?: unknown }).text === 'string'
          ) {
            return { ...p, text: wrapUntrustedLearnerTextForPrompt((p as { text: string }).text) };
          }
          return { ...p };
        })
      : [],
  }));

  for (let i = cloned.length - 1; i >= 0; i--) {
    if (cloned[i].role === 'user') {
      cloned[i].parts.push({ type: 'text', text: `\n\n${tail}` });
      return cloned;
    }
  }

  cloned.push({
    id: `live_ctx_${Date.now().toString(36)}`,
    role: 'user',
    parts: [{ type: 'text', text: tail }],
  });
  return cloned;
}

function summarizeDroppedMessages(params: {
  dropped: StoredMessageRow[];
  existingSummary: CompactionSummary | null;
  beats: TeachingBeatDTO[];
  progress: LessonProgressDTO;
  mixedExam?: boolean;
  activeExamCode?: ExamCode;
}): CompactionSummary {
  const { dropped, existingSummary, beats, progress, mixedExam = false, activeExamCode } = params;
  const nowIso = getServerClock().now().toISOString();

  const learnerGoals: string[] = [
    ...(existingSummary?.learnerGoals ?? [])
      .map(sanitizeSummarySnippet)
      .filter(Boolean),
  ];
  const misconceptions: string[] = [
    ...(existingSummary?.misconceptions ?? [])
      .map(sanitizeSummarySnippet)
      .filter(Boolean),
  ];
  const coveredConcepts = new Set<string>(existingSummary?.coveredConcepts ?? []);

  for (const beatIdx of progress.completedBeats) {
    const b = beats[beatIdx];
    if (b) coveredConcepts.add(`${b.beatId}: ${b.title}`);
  }

  for (const row of dropped) {
    if (row.role === 'assistant' && isStepOpenerMessage(row.message)) {
      continue;
    }
    // In mixed-exam mode, keep learner turns and current-exam Assistant turns while omitting
    // other-exam Assistant turns so prior-exam advice/claims never enter the active-exam recap.
    if (mixedExam && row.role === 'assistant' && activeExamCode) {
      const rowExam = resolveRowExamCode(row);
      if (rowExam === null || rowExam !== activeExamCode) {
        continue;
      }
    }
    const snippet = sanitizeSummarySnippet(extractPlainTextFromMessage(row.message));
    if (!snippet) continue;
    if (row.role === 'user') {
      if (!learnerGoals.includes(snippet)) {
        learnerGoals.push(snippet);
      }
    } else if (
      /misconception|actually|instead|not quite|careful|deterministic|out of scope/i.test(snippet) &&
      !misconceptions.includes(snippet)
    ) {
      misconceptions.push(snippet);
    }
  }

  const currentBeat = beats[progress.currentBeatIndex] ?? beats[0];
  const nextMove = currentBeat
    ? `Continue Beat ${currentBeat.beatIndex + 1}/${progress.totalBeats} (${currentBeat.title}): ${currentBeat.checkGoal}`
    : 'Continue guiding the learner through the Lesson.';

  const maxDroppedSeq = dropped.reduce(
    (max, row) => Math.max(max, row.seq),
    existingSummary?.compactedUpToSeq ?? 0
  );

  return {
    version: (existingSummary?.version ?? 0) + 1,
    compactedUpToSeq: maxDroppedSeq,
    learnerGoals: learnerGoals.slice(-6),
    misconceptions: misconceptions.slice(-6),
    coveredConcepts: [...coveredConcepts].slice(0, 10),
    nextMove,
    beatProgress: {
      currentBeatIndex: progress.currentBeatIndex,
      totalBeats: progress.totalBeats,
      completedBeats: [...progress.completedBeats],
    },
    updatedAt: nowIso,
  };
}

function formatCompactionSummaryBlock(summary: CompactionSummary): string {
  const parts: string[] = [
    `[COMPACTION_SUMMARY v${summary.version} | compacted_up_to_seq=${summary.compactedUpToSeq}]`,
    `Beat Progress: beat ${summary.beatProgress.currentBeatIndex + 1}/${summary.beatProgress.totalBeats}, completed=[${summary.beatProgress.completedBeats.join(',')}]`,
  ];
  if (summary.learnerGoals.length > 0) {
    parts.push(`Learner Goals & Questions:\n- ${summary.learnerGoals.join('\n- ')}`);
  }
  if (summary.misconceptions.length > 0) {
    parts.push(`Noted Misconceptions & Clarifications:\n- ${summary.misconceptions.join('\n- ')}`);
  }
  if (summary.coveredConcepts.length > 0) {
    parts.push(`Covered Beats/Concepts: ${summary.coveredConcepts.join('; ')}`);
  }
  parts.push(`Next Move: ${summary.nextMove}`);
  return parts.join('\n');
}

/**
 * The prompt with the short source excerpts from before #154. How many old messages are kept is
 * decided by this size, so that longer sources never push a message out.
 */
export interface ShortSources {
  immutableSystemPrompt: string;
  dynamicCitations: CitationRecord[];
}

export interface CompactedPromptResult {
  /** Byte-identical immutable initial system prompt (NEVER modified by compaction). */
  immutableSystemPrompt: string;
  /** Prompt messages ready for convertToModelMessages (with dynamic tail ONLY at latest user turn). */
  promptMessages: UIMessage[];
  compacted: boolean;
  updatedSummary: CompactionSummary | null;
  projectedInputTokens: number;
  /** True when committed turn-bearing messages include at least one other-exam turn (#212). */
  mixedExam?: boolean;
}

/**
 * Projects input token count and compacts ONLY the model prompt (NEVER Neon history)
 * when projected tokens exceed `maxInputTokens` (default 32,768).
 */
export function buildCompactedPromptContext(params: {
  immutableSystemPrompt: string;
  shortSources?: ShortSources;
  committedMessages: StoredMessageRow[];
  pendingUserMessage: UIMessage | null;
  existingSummary: CompactionSummary | null;
  beats: TeachingBeatDTO[];
  progress: LessonProgressDTO;
  lessonView?: LessonViewMode;
  quizQuestionIndex?: number;
  activeQuizSurfaceId?: string | null;
  triggeredWidgetEvent?: { name: string; surfaceId: string } | null;
  dynamicCitations: CitationRecord[];
  stepSources?: readonly NumberedStepSource[];
  questionOnScreen?: QuestionOnScreen | null;
  surfaceProjections?: SurfaceProjection[];
  previousReplyStopped?: boolean;
  maxInputTokens?: number;
  exam?: PromptExamInput | null;
  sanitizeNonHome?: boolean;
}): CompactedPromptResult {
  const maxInputTokens = params.maxInputTokens ?? TUTOR_MAX_INPUT_TOKENS;
  const activeMeta = resolvePromptExamMeta(params.exam);
  const isMixedExam = detectMixedExamChat(params.committedMessages, params.exam);
  // In mixed-exam mode, NEVER read or write stored `compaction_summary_json` (#212).
  const effectiveExistingSummary = isMixedExam ? null : params.existingSummary;
  const mixedExamActiveLine = isMixedExam
    ? `active_exam: ${activeMeta.fullName} (${activeMeta.blueprintLabel})`
    : null;

  const projectRowForModelInput = (row: StoredMessageRow): UIMessage => {
    if (!isMixedExam || row.role !== 'assistant') {
      return row.message;
    }
    const rowExam = resolveRowExamCode(row);
    if (rowExam !== null && rowExam !== activeMeta.examCode) {
      return transformOtherExamAssistantForModelInput(row, rowExam);
    }
    return row.message;
  };

  const systemTokens = estimateTokens(
    params.shortSources?.immutableSystemPrompt ?? params.immutableSystemPrompt
  );
  const tailParams = {
    beats: params.beats,
    progress: params.progress,
    lessonView: params.lessonView,
    quizQuestionIndex: params.quizQuestionIndex,
    activeQuizSurfaceId: params.activeQuizSurfaceId,
    triggeredWidgetEvent: params.triggeredWidgetEvent,
    questionOnScreen: params.questionOnScreen,
    surfaceProjections: params.surfaceProjections,
    previousReplyStopped: params.previousReplyStopped,
    exam: params.exam,
    sanitizeNonHome: params.sanitizeNonHome,
    mixedExamActiveLine,
  };
  const dynamicTail = buildDynamicContextTail({
    ...tailParams,
    dynamicCitations: params.dynamicCitations,
    stepSources: params.stepSources,
  });
  const countedTail = params.shortSources
    ? buildDynamicContextTail({
        ...tailParams,
        dynamicCitations: params.shortSources.dynamicCitations,
      })
    : dynamicTail;
  const tailTokens = estimateModelInputTokens(countedTail) + 16;

  // Exclude synthetic authored step openers (assistant-only!) from model turn history so
  // leading or consecutive assistant openers never break provider role alternation or prefix caching;
  // the current step's authored opener is already supplied in [LIVE_LESSON_CONTEXT].
  const modelHistoryRows = params.committedMessages.filter(
    (r) => !(r.role === 'assistant' && isStepOpenerMessage(r.message))
  );

  // Build full uncompacted message list (model input only — never mutates stored rows)
  const fullMessages: UIMessage[] = modelHistoryRows.map(projectRowForModelInput);
  if (params.pendingUserMessage) {
    fullMessages.push(params.pendingUserMessage);
  }

  const fullHistoryTokens = fullMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  const fullProjected = systemTokens + fullHistoryTokens + tailTokens;

  if (fullProjected <= maxInputTokens) {
    return {
      immutableSystemPrompt: params.immutableSystemPrompt,
      promptMessages: attachTailToLatestUserMessage(fullMessages, dynamicTail),
      compacted: false,
      updatedSummary: null,
      projectedInputTokens: fullProjected,
      ...(isMixedExam ? { mixedExam: true } : {}),
    };
  }

  let activeUserMessage: UIMessage | null = params.pendingUserMessage;
  let historyRows = [...modelHistoryRows];
  if (!activeUserMessage && historyRows.length > 0 && historyRows[historyRows.length - 1].role === 'user') {
    activeUserMessage = historyRows[historyRows.length - 1].message;
    historyRows = historyRows.slice(0, -1);
  }

  const completePairs: StoredMessageRow[][] = [];
  let idx = 0;
  while (idx < historyRows.length) {
    const curr = historyRows[idx];
    const next = historyRows[idx + 1];
    if (curr.role === 'user' && next && next.role === 'assistant') {
      completePairs.push([curr, next]);
      idx += 2;
    } else {
      completePairs.push([curr]);
      idx += 1;
    }
  }

  const candidateKeepCounts = [2, 1, 0];
  let chosenSummary: CompactionSummary | null = null;
  let chosenSummaryMsg: UIMessage | null = null;
  let chosenMessages: UIMessage[] = [];
  let chosenTokens = fullProjected;

  for (const keepPairs of candidateKeepCounts) {
    const splitAt = Math.max(0, completePairs.length - keepPairs);
    const droppedRows = completePairs.slice(0, splitAt).flat();
    const keptRows = completePairs.slice(splitAt).flat();

    const summary = summarizeDroppedMessages({
      dropped: droppedRows.length > 0 ? droppedRows : historyRows,
      existingSummary: effectiveExistingSummary,
      beats: params.beats,
      progress: params.progress,
      mixedExam: isMixedExam,
      activeExamCode: activeMeta.examCode,
    });

    const summaryMsg: UIMessage = {
      id: `compaction_summary_v${summary.version}`,
      role: 'user',
      parts: [{ type: 'text', text: formatCompactionSummaryBlock(summary) }],
    };

    const candidateList: UIMessage[] = [
      summaryMsg,
      ...keptRows.map(projectRowForModelInput),
      ...(activeUserMessage ? [activeUserMessage] : []),
    ];

    const candidateTokens =
      systemTokens +
      candidateList.reduce((sum, m) => sum + estimateMessageTokens(m), 0) +
      tailTokens;

    chosenSummary = summary;
    chosenSummaryMsg = summaryMsg;
    chosenMessages = candidateList;
    chosenTokens = candidateTokens;

    if (candidateTokens <= maxInputTokens) {
      break;
    }
  }

  if (chosenTokens > maxInputTokens && chosenMessages.length > 0) {
    const availableForLast = Math.max(
      256,
      maxInputTokens -
        systemTokens -
        tailTokens -
        chosenMessages
          .slice(0, -1)
          .reduce((sum, m) => sum + estimateMessageTokens(m), 0) -
        32
    );
    const last = chosenMessages[chosenMessages.length - 1];
    const trimmedLast = trimMessageTextToTokenBudget(last, availableForLast);
    if (last === chosenSummaryMsg) {
      chosenSummaryMsg = trimmedLast;
    }
    chosenMessages[chosenMessages.length - 1] = trimmedLast;
    chosenTokens =
      systemTokens +
      chosenMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0) +
      tailTokens;
  }

  const syntheticSummaries = chosenSummaryMsg ? new Set<UIMessage>([chosenSummaryMsg]) : undefined;
  return {
    immutableSystemPrompt: params.immutableSystemPrompt,
    promptMessages: attachTailToLatestUserMessage(chosenMessages, dynamicTail, syntheticSummaries),
    compacted: true,
    // Mixed-exam mode rebuilds recaps strictly in memory and NEVER writes compaction_summary_json.
    updatedSummary: isMixedExam ? null : chosenSummary,
    projectedInputTokens: chosenTokens,
    ...(isMixedExam ? { mixedExam: true } : {}),
  };
}

// ============================================================================
// Debrief Immutable System Prompt & Prompt-Only Compaction (ADR-0003, ADR-0006)
// ============================================================================

/**
 * Builds the BYTE-IDENTICAL immutable initial system prompt prefix for a pinned
 * Topic Test (or Mock Exam) Debrief session.
 * Contains ONLY immutable frozen attempt outcomes, preloaded missed/flagged items with
 * exact pinned revisions & rationales, §17 boundary rules, Drill tool rules,
 * and preloaded official citations `[1..k]` sorted by `citation_index ASC`.
 *
 * NEVER includes dynamic focus selection, live surface projections, or dynamic `search_docs`
 * citations so LithosAI 256-token auto prefix caching hits on every Debrief turn.
 */
export function buildDebriefImmutableSystemPrompt(params: {
  debriefSummary: DebriefSummaryDTO;
  preloadedItems: DebriefPreloadedItemDTO[];
  triageSummaryLines: string[];
  preloadedCitations: CitationRecord[];
  sources?: Parameters<typeof officialSourcesSection>[1];
  outOfScopeRules: OutOfScopeRuleSummary[];
  exam?: PromptExamInput | null;
  skillTitlesById?: SkillTitlesLookup | null;
  timeLimitMinutes?: number | null;
  hasScenarios?: boolean;
}): string {
  const { debriefSummary, preloadedItems } = params;
  const hasMultipleResponseQuestions =
    debriefSummary.itemChips.some(
      (chip) => typeof chip.pickCount === 'number' && chip.pickCount > 1
    ) ||
    preloadedItems.some(
      (item) => typeof item.pickCount === 'number' && item.pickCount > 1
    );
  const debriefPromptOptions = {
    ...(params.exam !== undefined ? { exam: params.exam } : {}),
    ...(params.skillTitlesById !== undefined ? { skillTitlesById: params.skillTitlesById } : {}),
    ...(params.timeLimitMinutes !== undefined ? { timeLimitMinutes: params.timeLimitMinutes } : {}),
    ...(params.hasScenarios !== undefined ? { hasScenarios: params.hasScenarios } : {}),
  };
  const debriefReplyRulesOptions = {
    ...debriefPromptOptions,
    ...(hasMultipleResponseQuestions ? { hasMultipleResponseQuestions: true } : {}),
  };
  const sourcesOptions =
    params.exam !== undefined || params.sources
      ? {
          ...params.sources,
          ...(params.sources?.exam === undefined && params.exam !== undefined
            ? { exam: params.exam }
            : {}),
        }
      : undefined;

  return `${debriefIdentitySection(debriefSummary, debriefPromptOptions)}
${mockExamSummaryBlock(debriefSummary, debriefPromptOptions)}

${trustBoundarySection()}

${debriefReplyRulesSection(debriefSummary.formKind === 'mock_exam', debriefReplyRulesOptions)}

${examObjectiveBreakdownSection(debriefSummary, debriefPromptOptions)}

${debriefTriageSection(params.triageSummaryLines)}
${mockExamLoadersBlock(debriefSummary, preloadedItems, debriefPromptOptions)}

${debriefCitationRulesSection()}

${debriefPracticeRulesSection({ exam: params.exam })}

${debriefLookupAndScopeSection(params.outOfScopeRules, { exam: params.exam })}

${pinnedQuestionsSection(preloadedItems, debriefPromptOptions)}

${officialSourcesSection(params.preloadedCitations, sourcesOptions)}`;
}

function buildDebriefDynamicContextTail(params: {
  debriefSummary: DebriefSummaryDTO;
  preloadedItems: DebriefPreloadedItemDTO[];
  focusedItem: DebriefPreloadedItemDTO | null;
  focusedScenario?: DebriefFocusedScenarioDTO | null;
  dynamicCitations: CitationRecord[];
  questionSources?: NumberedStepSource[];
  questionOnScreen?: QuestionOnScreen | null;
  surfaceProjections?: SurfaceProjection[];
  previousReplyStopped?: boolean;
  exam?: PromptExamInput | null;
  skillTitlesById?: SkillTitlesLookup | null;
  hasScenarios?: boolean;
}): string {
  const lines: string[] = [
    '[LIVE_DEBRIEF_CONTEXT]',
    `attempt_id: ${params.debriefSummary.attemptId}`,
    `overall_score: ${params.debriefSummary.overallScore.accuracyPct}% (${params.debriefSummary.overallScore.correctCount}/${params.debriefSummary.overallScore.totalItems})`,
  ];

  lines.push(
    ...focusedQuestionLines({
      preloadedItems: params.preloadedItems,
      focusedItem: params.focusedItem,
      focusedScenario: params.focusedScenario,
      exam: params.exam,
      skillTitlesById: params.skillTitlesById,
      hasScenarios: params.hasScenarios,
    })
  );
  lines.push(...questionOnScreenLines(params.questionOnScreen ?? null, { exam: params.exam }));

  if (params.surfaceProjections && params.surfaceProjections.length > 0) {
    lines.push('surface_projections:');
    for (const p of params.surfaceProjections.slice(0, 6)) {
      lines.push(formatSurfaceProjectionLine(p, 400));
    }
  }

  lines.push(...searchCitationLines(params.dynamicCitations));
  lines.push(...stepSourcesLines(params.questionSources ?? [], QUESTION_SOURCES_LABEL));

  if (params.previousReplyStopped) {
    lines.push(
      'previous_reply_stopped: true (Your immediately preceding reply was stopped mid-way by the learner. If they ask you to carry on or continue, pick up from where that reply ended without repeating what you already said.)'
    );
  }

  return lines.join('\n');
}

function summarizeDroppedDebriefMessages(params: {
  dropped: StoredMessageRow[];
  existingSummary: CompactionSummary | null;
  debriefSummary: DebriefSummaryDTO;
}): CompactionSummary {
  const { dropped, existingSummary, debriefSummary } = params;
  const nowIso = getServerClock().now().toISOString();

  const learnerGoals: string[] = [
    ...(existingSummary?.learnerGoals ?? [])
      .map(sanitizeSummarySnippet)
      .filter(Boolean),
  ];
  const misconceptions: string[] = [
    ...(existingSummary?.misconceptions ?? [])
      .map(sanitizeSummarySnippet)
      .filter(Boolean),
  ];
  const coveredConcepts = new Set<string>(existingSummary?.coveredConcepts ?? []);

  for (const row of dropped) {
    const snippet = sanitizeSummarySnippet(extractPlainTextFromMessage(row.message));
    if (!snippet) continue;
    if (row.role === 'user') {
      if (!learnerGoals.includes(snippet)) learnerGoals.push(snippet);
    } else if (
      /misconception|incorrect|distractor|actually|instead|deterministic|out of scope/i.test(snippet) &&
      !misconceptions.includes(snippet)
    ) {
      misconceptions.push(snippet);
    }
    const qMatches = snippet.match(/\bQuestion\s+\d+\b/gi) ?? [];
    for (const m of qMatches) {
      if (coveredConcepts.size < 10) coveredConcepts.add(m);
    }
  }

  const maxDroppedSeq = dropped.reduce(
    (max, row) => Math.max(max, row.seq),
    existingSummary?.compactedUpToSeq ?? 0
  );

  return {
    version: (existingSummary?.version ?? 0) + 1,
    compactedUpToSeq: maxDroppedSeq,
    learnerGoals: learnerGoals.slice(-6),
    misconceptions: misconceptions.slice(-6),
    coveredConcepts: [...coveredConcepts].slice(0, 10),
    nextMove: `Continue unpacking missed/flagged items from ${debriefSummary.formTitle} and offering targeted extra practice.`,
    beatProgress: {
      currentBeatIndex: 0,
      totalBeats: Math.max(1, debriefSummary.overallScore.totalItems),
      completedBeats: [],
    },
    updatedAt: nowIso,
  };
}

/**
 * Projects input token count for a Debrief turn and compacts ONLY the model prompt
 * (NEVER Neon `messages`) when projected tokens exceed `maxInputTokens` (32,768).
 */
export function buildDebriefCompactedPromptContext(params: {
  immutableSystemPrompt: string;
  committedMessages: StoredMessageRow[];
  pendingUserMessage: UIMessage | null;
  existingSummary: CompactionSummary | null;
  debriefSummary: DebriefSummaryDTO;
  preloadedItems: DebriefPreloadedItemDTO[];
  focusedItem: DebriefPreloadedItemDTO | null;
  focusedScenario?: DebriefFocusedScenarioDTO | null;
  dynamicCitations: CitationRecord[];
  /** Of the focused question, when the Debrief didn't start with them. */
  questionSources?: NumberedStepSource[];
  shortSources?: ShortSources;
  questionOnScreen?: QuestionOnScreen | null;
  surfaceProjections?: SurfaceProjection[];
  previousReplyStopped?: boolean;
  maxInputTokens?: number;
  exam?: PromptExamInput | null;
  skillTitlesById?: SkillTitlesLookup | null;
  hasScenarios?: boolean;
}): CompactedPromptResult {
  const maxInputTokens = params.maxInputTokens ?? TUTOR_MAX_INPUT_TOKENS;
  const short = params.shortSources;
  const systemTokens = estimateTokens(short?.immutableSystemPrompt ?? params.immutableSystemPrompt);
  const dynamicTail = buildDebriefDynamicContextTail(params);
  const tailTokens =
    estimateModelInputTokens(
      short
        ? buildDebriefDynamicContextTail({
            ...params,
            dynamicCitations: short.dynamicCitations,
            questionSources: [],
          })
        : dynamicTail
    ) + 16;

  const fullMessages: UIMessage[] = params.committedMessages.map((r) => r.message);
  if (params.pendingUserMessage) {
    fullMessages.push(params.pendingUserMessage);
  }

  const fullHistoryTokens = fullMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  const fullProjected = systemTokens + fullHistoryTokens + tailTokens;

  if (fullProjected <= maxInputTokens) {
    return {
      immutableSystemPrompt: params.immutableSystemPrompt,
      promptMessages: attachTailToLatestUserMessage(fullMessages, dynamicTail),
      compacted: false,
      updatedSummary: null,
      projectedInputTokens: fullProjected,
    };
  }

  let activeUserMessage: UIMessage | null = params.pendingUserMessage;
  let historyRows = [...params.committedMessages];
  if (
    !activeUserMessage &&
    historyRows.length > 0 &&
    historyRows[historyRows.length - 1].role === 'user'
  ) {
    activeUserMessage = historyRows[historyRows.length - 1].message;
    historyRows = historyRows.slice(0, -1);
  }

  const completePairs: StoredMessageRow[][] = [];
  let idx = 0;
  while (idx < historyRows.length) {
    const curr = historyRows[idx];
    const next = historyRows[idx + 1];
    if (curr.role === 'user' && next && next.role === 'assistant') {
      completePairs.push([curr, next]);
      idx += 2;
    } else {
      completePairs.push([curr]);
      idx += 1;
    }
  }

  const candidateKeepCounts = [2, 1, 0];
  let chosenSummary: CompactionSummary | null = null;
  let chosenSummaryMsg: UIMessage | null = null;
  let chosenMessages: UIMessage[] = [];
  let chosenTokens = fullProjected;

  for (const keepPairs of candidateKeepCounts) {
    const splitAt = Math.max(0, completePairs.length - keepPairs);
    const droppedRows = completePairs.slice(0, splitAt).flat();
    const keptRows = completePairs.slice(splitAt).flat();

    const summary = summarizeDroppedDebriefMessages({
      dropped: droppedRows.length > 0 ? droppedRows : historyRows,
      existingSummary: params.existingSummary,
      debriefSummary: params.debriefSummary,
    });

    const summaryMsg: UIMessage = {
      id: `debrief_compaction_v${summary.version}`,
      role: 'user',
      parts: [{ type: 'text', text: formatCompactionSummaryBlock(summary) }],
    };

    const candidateList: UIMessage[] = [
      summaryMsg,
      ...keptRows.map((r) => r.message),
      ...(activeUserMessage ? [activeUserMessage] : []),
    ];

    const candidateTokens =
      systemTokens +
      candidateList.reduce((sum, m) => sum + estimateMessageTokens(m), 0) +
      tailTokens;

    chosenSummary = summary;
    chosenSummaryMsg = summaryMsg;
    chosenMessages = candidateList;
    chosenTokens = candidateTokens;

    if (candidateTokens <= maxInputTokens) {
      break;
    }
  }

  if (chosenTokens > maxInputTokens && chosenMessages.length > 0) {
    const availableForLast = Math.max(
      256,
      maxInputTokens -
        systemTokens -
        tailTokens -
        chosenMessages
          .slice(0, -1)
          .reduce((sum, m) => sum + estimateMessageTokens(m), 0) -
        32
    );
    const last = chosenMessages[chosenMessages.length - 1];
    const trimmedLast = trimMessageTextToTokenBudget(last, availableForLast);
    if (last === chosenSummaryMsg) {
      chosenSummaryMsg = trimmedLast;
    }
    chosenMessages[chosenMessages.length - 1] = trimmedLast;
    chosenTokens =
      systemTokens +
      chosenMessages.reduce((sum, m) => sum + estimateMessageTokens(m), 0) +
      tailTokens;
  }

  const syntheticSummaries = chosenSummaryMsg ? new Set<UIMessage>([chosenSummaryMsg]) : undefined;
  return {
    immutableSystemPrompt: params.immutableSystemPrompt,
    promptMessages: attachTailToLatestUserMessage(chosenMessages, dynamicTail, syntheticSummaries),
    compacted: true,
    updatedSummary: chosenSummary,
    projectedInputTokens: chosenTokens,
  };
}
