'use client';

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowDown,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type { UIMessage } from 'ai';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataNewViewPayload,
  DataTurnStatusPayload,
  LessonNextStepDTO,
  LessonProgressDTO,
  LessonQuizQuestionMetaDTO,
  LessonViewMode,
  PersistedSurfaceDTO,
  RpcRequest,
  RpcResponse,
  SessionStateResponse,
  SimulationConfigDraft,
  StepWidgetLoadErrorDTO,
  StoredMessageStatus,
  SurfaceStatePatchResponse,
  TeachingBeatDTO,
  TurnSummaryDTO,
  WidgetActionEvent,
} from '@/lib/contracts';
import {
  CCAF_CATALOG_ID,
  makeInlineSurfaceId,
  makeStageSurfaceId,
} from '@/lib/a2ui/ccaf-catalog-shared';
import { buildSurfaceProjections, mergeCitations } from '@/lib/a2ui/client-surface-utils';
import { isBrowserDraftStorageLocked } from '@/lib/auth/client-storage';
import {
  applyNestedDraftPatch,
  clearLocalSurfaceDraft,
  ensureBrowserDraftScopeForLearner,
  flushSurfaceDraftKeepalive,
  readLocalSurfaceDraft,
  writeLocalSurfaceDraft,
  type DraftFieldConflict,
} from '@/lib/a2ui/draft-sync';
import {
  DEFAULT_TUTOR_SILENCE_TIMEOUT_MS,
  TUTOR_REPLY_INTERRUPTED_MESSAGE,
  TutorStreamSilenceError,
  buildOrderedTutorTranscript,
  createSurfaceSaveSerializer,
  describeRequestError,
  extractDegradationNotice as readDegradationNotice,
  getMaxKnownMessageSeq,
  readTutorStream,
  shouldApplyRevision,
  type DegradationNoticeState,
  type LiveStreamingTurnItem,
  type LocalInterruptedTurnState,
} from '@/lib/a2ui/workspace-client';
import {
  BUSY_GREY_DELAY_MS,
  DOUBLE_CLICK_GUARD_MS,
  LESSON_NO_ANSWER_MESSAGE,
  LessonActionError,
  computeLessonPaneScrollTopForKey,
  createDoubleClickGuard,
  normalizeLessonActionError,
  type UnconfirmedDraftSend,
} from '@/lib/a2ui/step-resilience';
import { DraftConflictBanner } from '@/components/a2ui/DraftConflictBanner';
import { DynamicA2uiSurface } from '@/components/a2ui/DynamicA2uiSurface';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/ccaf-catalog-react';
import { InlineText, SignedOutInlineMessage } from '@/components/a2ui/widgets/shared';
import { trapDialogTabKey } from '@/components/assessments/runner-sync';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveFixRoundDTO,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';
import {
  buildLessonReturnTo,
  resolveDeepLinkBeatIndex,
} from '@/lib/assessments/teaching-steps';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import {
  extractStepOpenerBeatId,
  filterVisibleTutorMessages,
} from '@/lib/lesson/visible-tutor-messages';
import { partitionStepSources } from '@/lib/lesson/step-sources';
import { readTutorUsageHeaders } from '@/lib/limits/tutor-usage';
import {
  clearComposerDraft,
  makeLessonComposerDraftKey,
  readComposerDraft,
  writeComposerDraft,
} from '@/lib/tutor/composer-storage';
import {
  TUTOR_MESSAGE_TOO_LONG_MESSAGE,
  isUserMessageWithinLimit,
} from '@/lib/tutor/message-limits';
import {
  computeNextTutorPinnedState,
  computeScrollTopToTopOfTarget,
  measureTutorScrolledNearEnd,
} from '@/lib/tutor/scroll-helpers';
import { Logo } from '@/components/chrome/Logo';
import { TopNav } from '@/components/chrome/TopNav';
import { AssessmentLockBanner } from './AssessmentLockBanner';
import { CitationText } from './CitationText';
import { DegradationNotice } from './DegradationNotice';
import {
  LESSON_BOTTOM_BAR_SHELL_CLASS,
  MOBILE_ASK_TUTOR_BUTTON_CLASS,
  MOBILE_ASK_TUTOR_FULL_WIDTH_BUTTON_CLASS,
  TUTOR_COMPOSER_SHELL_CLASS,
  TUTOR_COMPOSER_TEXTAREA_CLASS,
} from '@/components/lesson/lesson-chrome-styles';
import {
  computeLessonQuizProgress,
  LessonEndScreen,
  LessonQuizNavButtons,
  LessonQuizPanel,
} from './LessonQuizPanel';
import { LessonStepMenu } from './LessonStepMenu';
import { LessonSourcesStrip } from './LessonSourcesStrip';
import {
  addressWithoutLinkedStep,
  draftBaseFromSurface,
  learnerMessageWasSaved,
  reconcileDrafts,
  requestLessonSession,
  requestLinkedStep,
  resolveDraftPatch409,
  resolveStepPrimaryButtonAction,
  selectNewestSurfaces,
  type DraftBase,
  type LinkedStepOutcome,
} from './lesson-workspace-logic';
import { SOURCE_CARD_ID, SourceCard } from './SourceCard';
import {
  hasLearnerAskedOnCurrentStep,
  TutorStartersPanel,
} from './TutorStartersPanel';
import { useTutorUsage } from './useTutorUsage';

// Deduplicate concurrent initial /api/lesson/session calls per lessonId (e.g. React
// StrictMode dev-mode double mount) so a brand-new visitor only mints one guest cookie.
type SessionFetchOutcome = Awaited<ReturnType<typeof requestLessonSession>>;
const inflightInitialSessionFetches = new Map<string, Promise<SessionFetchOutcome>>();

export function fetchLessonSessionOnce(
  lessonId: string,
  isGuest: boolean,
  options?: {
    fromQuestions?: boolean;
    fromLookup?: boolean;
    exam?: string | null;
    ensureBeatId?: string | null;
    ensureBeatIndex?: number | null;
  }
): Promise<SessionFetchOutcome> {
  const examSuffix = options?.exam ? `::exam:${options.exam}` : '';
  const key = options?.fromLookup
    ? `${lessonId}${examSuffix}::lookup::${options.ensureBeatId ?? options.ensureBeatIndex ?? ''}`
    : options?.fromQuestions
      ? `${lessonId}${examSuffix}::fq`
      : `${lessonId}${examSuffix}`;
  const existing = inflightInitialSessionFetches.get(key);
  if (existing) return existing;
  const promise = requestLessonSession(lessonId, isGuest ? 'POST' : 'GET', {
    fromQuestions: options?.fromQuestions,
    fromLookup: options?.fromLookup,
    exam: options?.exam,
    ensureBeatId: options?.ensureBeatId,
    ensureBeatIndex: options?.ensureBeatIndex,
  }).finally(() => {
    inflightInitialSessionFetches.delete(key);
  });
  inflightInitialSessionFetches.set(key, promise);
  return promise;
}

const CONTENT_REPLACED_NOTICE =
  'This activity was updated, so your unsaved changes to the old version were cleared.';

const GUEST_MESSAGE_LIMIT_COPY =
  "You've used all free guest Tutor messages for this lesson. Sign in or create a free account to keep asking the Tutor.";

function formatNextFixButtonLabel(currentIndex: number, totalSteps: number): string {
  return currentIndex >= totalSteps - 1
    ? 'Back to your results'
    : `Next fix: ${currentIndex + 2} of ${totalSteps}`;
}

const MACHINE_CODE_RE = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/;

function isGuestMessageLimitPayload(payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  return (
    payload.code === 'GUEST_MESSAGE_LIMIT_REACHED' ||
    payload.error === 'GUEST_MESSAGE_LIMIT_REACHED' ||
    payload.degradationMode === 'guest_limit_reached'
  );
}

function extractDegradationNotice(payload: unknown): DegradationNoticeState | null {
  const notice = readDegradationNotice(payload);
  if (!notice) return null;
  const text = notice.message?.trim() ?? '';
  return {
    ...notice,
    message:
      notice.mode === 'guest_limit_reached'
        ? GUEST_MESSAGE_LIMIT_COPY
        : text && !MACHINE_CODE_RE.test(text)
          ? text
          : null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOpenerMessage(msg: UIMessage): boolean {
  return typeof msg.id === 'string' && msg.id.startsWith('step_opener_');
}

function makeClientId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function getMessagePlainText(msg: UIMessage): string {
  if (!Array.isArray(msg.parts)) return '';
  return msg.parts
    .filter((p): p is Extract<typeof p, { type: 'text' }> => p?.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

function extractMessageNewView(msg: UIMessage): DataNewViewPayload | null {
  if (!Array.isArray(msg.parts)) return null;
  for (let i = msg.parts.length - 1; i >= 0; i -= 1) {
    const part = msg.parts[i];
    if (!isRecord(part) || part.type !== 'data-new-view' || !isRecord(part.data)) continue;
    const d = part.data;
    if (typeof d.surfaceId === 'string' && d.surfaceId.trim().length > 0) {
      return {
        surfaceId: d.surfaceId.trim(),
        beatIndex:
          typeof d.beatIndex === 'number' && Number.isInteger(d.beatIndex) && d.beatIndex >= 0
            ? d.beatIndex
            : 0,
        beatId: typeof d.beatId === 'string' && d.beatId.trim().length > 0 ? d.beatId.trim() : null,
      };
    }
  }
  return null;
}

function setAtJsonPointer(
  root: Record<string, unknown>,
  pointer: string,
  value: unknown
): Record<string, unknown> {
  if (!pointer || pointer === '/') {
    return isRecord(value) ? { ...value } : { ...root };
  }
  const segments = pointer
    .replace(/^\//, '')
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));

  const cloned: Record<string, unknown> = { ...root };
  let cursor: Record<string, unknown> = cloned;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const next = cursor[seg];
    const copy = isRecord(next) ? { ...next } : {};
    cursor[seg] = copy;
    cursor = copy;
  }
  cursor[segments[segments.length - 1]] = value;
  return cloned;
}

function applyDataA2uiToSurfaces(
  prev: PersistedSurfaceDTO[],
  payload: DataA2uiPayload
): PersistedSurfaceDTO[] {
  const existingIdx = prev.findIndex((s) => s.surfaceId === payload.surfaceId);
  const existing = existingIdx >= 0 ? prev[existingIdx] : undefined;

  const createMsgRaw = payload.messages.find((m) => isRecord(m) && isRecord(m.createSurface));
  let nextCreateSurfaceMessage: Record<string, unknown>;

  if (createMsgRaw) {
    nextCreateSurfaceMessage = createMsgRaw;
  } else if (existing) {
    const existingCs = isRecord(existing.createSurfaceMessage.createSurface)
      ? { ...existing.createSurfaceMessage.createSurface }
      : {
          surfaceId: payload.surfaceId,
          catalogId: existing.catalogId || CCAF_CATALOG_ID,
          components: [],
          dataModel: {},
        };

    let dataModel = isRecord(existingCs.dataModel) ? { ...existingCs.dataModel } : {};
    let components: unknown[] = Array.isArray(existingCs.components)
      ? [...existingCs.components]
      : [];

    for (const msg of payload.messages) {
      if (!isRecord(msg)) continue;
      if (isRecord(msg.updateComponents) && Array.isArray(msg.updateComponents.components)) {
        components = msg.updateComponents.components;
      }
      if (isRecord(msg.updateDataModel)) {
        const p = typeof msg.updateDataModel.path === 'string' ? msg.updateDataModel.path : '/';
        dataModel = setAtJsonPointer(dataModel, p, msg.updateDataModel.value);
      }
    }

    nextCreateSurfaceMessage = {
      version: '1.0',
      createSurface: {
        ...existingCs,
        components,
        dataModel,
      },
    };
  } else {
    nextCreateSurfaceMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: payload.surfaceId,
        catalogId: CCAF_CATALOG_ID,
        components: [],
        dataModel: {},
      },
    };
  }

  const csObj = isRecord(nextCreateSurfaceMessage.createSurface)
    ? nextCreateSurfaceMessage.createSurface
    : undefined;
  const catalogId =
    typeof csObj?.catalogId === 'string'
      ? csObj.catalogId
      : existing?.catalogId ?? CCAF_CATALOG_ID;
  const dataModel = isRecord(csObj?.dataModel) ? csObj.dataModel : {};
  const firstRootKey = Object.keys(dataModel)[0];
  const state =
    firstRootKey && isRecord(dataModel[firstRootKey])
      ? (dataModel[firstRootKey] as Record<string, unknown>)
      : existing?.state ?? {};

  const updatedDto: PersistedSurfaceDTO = {
    surfaceId: payload.surfaceId,
    placement: payload.placement,
    widgetKind: payload.widgetKind,
    catalogId,
    title: payload.title,
    revision: payload.revision,
    isActiveStageTab: payload.placement === 'stage',
    displayOrder: existing?.displayOrder ?? prev.length,
    assetId: existing?.assetId ?? null,
    ...(payload.beatIndex !== undefined
      ? { beatIndex: payload.beatIndex }
      : existing?.beatIndex !== undefined
        ? { beatIndex: existing.beatIndex }
        : {}),
    ...(payload.beatId !== undefined
      ? { beatId: payload.beatId }
      : existing?.beatId !== undefined
        ? { beatId: existing.beatId }
        : {}),
    state,
    createSurfaceMessage: nextCreateSurfaceMessage,
  };

  if (existingIdx >= 0) {
    const next = [...prev];
    next[existingIdx] = updatedDto;
    return next;
  }
  return [...prev, updatedDto];
}

function matchesAuthoredAsset(surface: PersistedSurfaceDTO, assetId: string): boolean {
  return (
    surface.assetId === assetId ||
    surface.surfaceId === makeStageSurfaceId(assetId) ||
    surface.surfaceId === makeInlineSurfaceId(assetId)
  );
}

interface DraftConflictState {
  surfaceId: string;
  currentRevision: number;
  currentState: Record<string, unknown>;
  currentSurface: PersistedSurfaceDTO;
  localPatch: Record<string, unknown>;
  conflicts: DraftFieldConflict[];
}

declare global {
  interface Window {
    __introspectTriggerSurfaceRenderFault?: (surfaceId: string) => void;
    __introspectClearSurfaceRenderFault?: (surfaceId: string) => void;
  }
}

interface ActiveTurn {
  logicalTurnId: string;
  turnId?: string;
  stopRequest?: Promise<unknown>;
  stoppedByLearner?: boolean;
}

export interface LessonWorkspaceHeaderProps {
  topicId: string;
  topicTitle: string;
  lessonPositionInTopic: number | null;
  topicLessonCount: number | null;
  displayLessonTitle: string;
  isGuest: boolean;
  pinnedReleaseId?: string;
  beats: TeachingBeatDTO[];
  totalBeats: number;
  currentBeatIndex: number;
  completedBeats?: number[];
  lessonView: LessonViewMode;
  progressBusy: boolean;
  hasQuiz?: boolean;
  quizDisabled?: boolean;
  onGoToStep: (beatIndex: number) => void;
  onSelectQuiz?: () => void;
}

export function LessonWorkspaceHeader({
  topicId,
  topicTitle,
  lessonPositionInTopic,
  topicLessonCount,
  displayLessonTitle,
  isGuest,
  pinnedReleaseId,
  beats,
  totalBeats,
  currentBeatIndex,
  lessonView,
  progressBusy,
  hasQuiz,
  quizDisabled,
  onGoToStep,
  onSelectQuiz,
}: LessonWorkspaceHeaderProps) {
  const showPositionInTopic =
    topicLessonCount !== null &&
    topicLessonCount > 1 &&
    lessonPositionInTopic !== null &&
    lessonPositionInTopic >= 1;

  return (
    <header
      className="border-b border-line pb-2.5"
      data-release-id={pinnedReleaseId || undefined}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 sm:flex sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-0.5">
        {topicTitle && (
          <p
            data-testid="lesson-topic-context"
            className="order-1 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-note leading-snug text-ink-faint sm:order-none"
          >
            {!isGuest && topicId ? (
              <Link
                href={`/topics/${encodeURIComponent(topicId)}`}
                data-testid="lesson-topic-link"
                className="text-ink-muted underline-offset-4 transition-colors hover:text-ink hover:underline"
              >
                {topicTitle}
              </Link>
            ) : (
              <span data-testid="lesson-topic-name" className="text-ink-muted">
                {topicTitle}
              </span>
            )}
            {showPositionInTopic && (
              <>
                <span aria-hidden="true">·</span>
                <span data-testid="lesson-topic-position" className="tabular-nums">
                  Lesson {lessonPositionInTopic} of {topicLessonCount}
                </span>
              </>
            )}
          </p>
        )}

        {topicTitle && (
          <span aria-hidden="true" className="hidden text-note text-ink-faint sm:inline">
            /
          </span>
        )}

        <h1
          className={`${
            topicTitle ? 'order-3 col-span-2 sm:order-none sm:col-span-1' : 'order-1'
          } min-w-0 text-ui leading-snug font-medium text-ink-muted`}
        >
          {displayLessonTitle}
        </h1>

        <LessonStepMenu
          beats={beats}
          totalBeats={totalBeats}
          currentBeatIndex={currentBeatIndex}
          lessonView={lessonView}
          disabled={progressBusy}
          hasQuiz={hasQuiz}
          quizDisabled={quizDisabled}
          onSelectStep={onGoToStep}
          onSelectQuiz={onSelectQuiz}
          className="order-2 justify-self-end sm:order-none sm:ml-auto"
        />
      </div>
    </header>
  );
}

export interface LessonFixStepAction {
  label: string;
  isLastFix: boolean;
  busy: boolean;
  onAdvance: () => void;
}

export interface LessonPersistentBottomBarProps {
  lessonView: LessonViewMode;
  quizQuestions: LessonQuizQuestionMetaDTO[];
  quizQuestionIndex: number;
  surfaces: PersistedSurfaceDTO[];
  currentBeatIndex: number;
  totalBeats: number;
  progressBusy: boolean;
  progressError: string | null;
  progressSignedOut?: boolean;
  signInHref?: string;
  onPrepareSignIn?: () => void;
  lessonCompleted?: boolean;
  quizRetakeInProgress?: boolean;
  assessmentLocked?: boolean;
  /** Demotes the step advance CTA to secondary while an inline Quick Check primary CTA is active. */
  demotePrimary?: boolean;
  /** Unseen Tutor messages arriving while the mobile sheet is closed. */
  tutorUnreadCount?: number;
  /** True while the Tutor is actively generating a reply. */
  tutorBusy?: boolean;
  fixStepAction?: LessonFixStepAction | null;
  openTutorSheetBtnRef?: React.RefObject<HTMLButtonElement | null>;
  onOpenTutorSheet: () => void;
  onGoToStep: (beatIndex: number) => void;
  onAdvanceStep: (fromBeatIndex: number) => void;
  onStartQuiz: () => void;
  onSelectQuizQuestion: (questionIndex: number) => void;
  onCompleteLesson: () => void;
}

export function LessonPersistentBottomBar({
  lessonView,
  quizQuestions,
  quizQuestionIndex,
  surfaces,
  currentBeatIndex,
  totalBeats,
  progressBusy,
  progressError,
  progressSignedOut = false,
  signInHref = '/sign-in',
  onPrepareSignIn,
  lessonCompleted = false,
  quizRetakeInProgress = false,
  assessmentLocked = false,
  demotePrimary = false,
  tutorUnreadCount = 0,
  tutorBusy = false,
  fixStepAction = null,
  openTutorSheetBtnRef,
  onOpenTutorSheet,
  onGoToStep,
  onAdvanceStep,
  onStartQuiz,
  onSelectQuizQuestion,
  onCompleteLesson,
}: LessonPersistentBottomBarProps) {
  const isQuizView = lessonView === 'quiz' && quizQuestions.length > 0;
  const isCompleteView = lessonView === 'complete';
  const { allGraded: allQuizGraded } = computeLessonQuizProgress(
    quizQuestions,
    quizQuestionIndex,
    surfaces
  );
  const showSeeQuizResult =
    lessonCompleted && !quizRetakeInProgress && quizQuestions.length > 0 && allQuizGraded;
  const bottomBarShellClass = LESSON_BOTTOM_BAR_SHELL_CLASS;

  const errorBanner = progressSignedOut ? (
    <p role="alert" data-testid="step-navigation-error" className="text-note text-bad">
      <SignedOutInlineMessage signInHref={signInHref} onPrepareSignIn={onPrepareSignIn} />
    </p>
  ) : progressError ? (
    <p role="alert" data-testid="step-navigation-error" className="text-note text-bad">
      {progressError}
    </p>
  ) : null;

  const mobileTutorAriaLabel = assessmentLocked
    ? 'Ask the Tutor (paused)'
    : tutorBusy
      ? 'Ask the Tutor (replying)'
      : tutorUnreadCount > 0
        ? `Ask the Tutor (${tutorUnreadCount} new ${tutorUnreadCount === 1 ? 'message' : 'messages'})`
        : undefined;

  const mobileTutorBadge = assessmentLocked ? (
    <span
      data-testid="tutor-mobile-status-badge"
      className="text-note font-medium text-warn"
    >
      · Paused
    </span>
  ) : tutorBusy ? (
    <span
      aria-hidden="true"
      data-testid="tutor-mobile-status-badge"
      className="inline-block h-2 w-2 shrink-0 rounded-full bg-accent"
    />
  ) : tutorUnreadCount > 0 ? (
    <span
      aria-hidden="true"
      data-testid="tutor-mobile-unread-badge"
      className="inline-flex min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-note font-semibold text-canvas tabular-nums"
    >
      {tutorUnreadCount > 9 ? '9+' : tutorUnreadCount}
    </span>
  ) : null;

  const mobileAskTutorButton = (
    <button
      ref={openTutorSheetBtnRef}
      type="button"
      onClick={onOpenTutorSheet}
      aria-label={mobileTutorAriaLabel}
      data-testid="open-tutor-sheet-button"
      className={`${MOBILE_ASK_TUTOR_BUTTON_CLASS} gap-1.5`}
    >
      <span>Ask the Tutor</span>
      {mobileTutorBadge}
    </button>
  );

  if (isQuizView) {
    return (
      <div
        data-testid="lesson-bottom-bar"
        className={bottomBarShellClass}
      >
        <nav
          aria-label="Quiz navigation"
          data-testid="quiz-navigation"
          className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-3 py-2 sm:px-7 sm:py-2.5"
        >
          {errorBanner}
          <LessonQuizNavButtons
            quizQuestions={quizQuestions}
            questionIndex={quizQuestionIndex}
            surfaces={surfaces}
            totalBeats={totalBeats}
            busy={progressBusy}
            onSelectQuestion={onSelectQuizQuestion}
            onGoToStep={onGoToStep}
            onFinishQuiz={onCompleteLesson}
            mobileSlot={mobileAskTutorButton}
          />
        </nav>
      </div>
    );
  }

  if (isCompleteView) {
    return (
      <div
        data-testid="lesson-bottom-bar"
        className={`${bottomBarShellClass} ${progressError || progressSignedOut ? '' : 'lg:hidden'}`}
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-3 py-2 sm:px-7 sm:py-2.5">
          {errorBanner}
          <div className="flex items-center justify-end lg:hidden">
            <button
              ref={openTutorSheetBtnRef}
              type="button"
              onClick={onOpenTutorSheet}
              aria-label={mobileTutorAriaLabel}
              data-testid="open-tutor-sheet-button"
              className={`${MOBILE_ASK_TUTOR_FULL_WIDTH_BUTTON_CLASS} gap-1.5`}
            >
              <span>Ask the Tutor</span>
              {mobileTutorBadge}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const backDisabled = progressBusy || currentBeatIndex <= 0;
  const primaryStepAction = resolveStepPrimaryButtonAction({
    lessonView,
    currentBeatIndex,
    totalBeats,
    fixStepAction,
    hasFinishedQuiz: showSeeQuizResult,
    progressBusy,
    assessmentLocked,
  });
  const primaryStepButtonClassName = demotePrimary
    ? 'btn-secondary gap-1 !px-3.5 whitespace-nowrap sm:!px-5'
    : 'btn-primary gap-1 !px-3.5 whitespace-nowrap sm:!px-5';

  const handlePrimaryStepAction = () => {
    switch (primaryStepAction.kind) {
      case 'fix_round':
        fixStepAction?.onAdvance();
        break;
      case 'see_quiz_result':
        onCompleteLesson();
        break;
      case 'next_step':
        onAdvanceStep(currentBeatIndex);
        break;
      case 'take_quiz':
        onStartQuiz();
        break;
    }
  };

  return (
    <div
      data-testid="lesson-bottom-bar"
      className={bottomBarShellClass}
    >
      <nav
        aria-label="Step navigation"
        data-testid="step-navigation"
        className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-3 py-2 sm:px-7 sm:py-2.5"
      >
        {errorBanner}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 sm:gap-x-3">
          <button
            type="button"
            disabled={backDisabled}
            onClick={() => onGoToStep(currentBeatIndex - 1)}
            data-testid="step-back-button"
            className="btn-secondary gap-1 !px-3 sm:!px-4"
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>Back</span>
          </button>

          <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 sm:gap-3">
            {mobileAskTutorButton}

            <button
              type="button"
              disabled={primaryStepAction.disabled}
              title={
                primaryStepAction.showAssessmentLockHelper
                  ? 'Finish your active assessment to take the quiz'
                  : undefined
              }
              aria-describedby={
                primaryStepAction.showAssessmentLockHelper
                  ? 'take-quiz-lock-helper'
                  : undefined
              }
              onClick={handlePrimaryStepAction}
              data-testid={primaryStepAction.testId}
              data-fix-last={
                primaryStepAction.kind === 'fix_round'
                  ? primaryStepAction.isLastFix
                    ? 'true'
                    : 'false'
                  : undefined
              }
              data-quiz-action={
                primaryStepAction.kind === 'see_quiz_result' ||
                primaryStepAction.kind === 'take_quiz'
                  ? primaryStepAction.quizAction
                  : undefined
              }
              className={primaryStepButtonClassName}
            >
              <span>{primaryStepAction.label}</span>
              <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
            </button>
          </div>
        </div>
        {primaryStepAction.showAssessmentLockHelper && (
          <p
            id="take-quiz-lock-helper"
            data-testid="take-quiz-lock-helper"
            className="text-right text-note text-ink-muted"
          >
            Finish your active assessment to take the quiz
          </p>
        )}
      </nav>
    </div>
  );
}

export interface LessonStepContentProps {
  currentBeat: TeachingBeatDTO | undefined;
  citations: CitationRecord[];
  stepSurfaces: PersistedSurfaceDTO[];
  extraSurfaces: PersistedSurfaceDTO[];
  widgetErrors: StepWidgetLoadErrorDTO[];
  faultedSurfaceIds: Record<string, boolean>;
  namedStepSources: CitationRecord[];
  foldedSources?: CitationRecord[];
  stepKey?: string;
  draftSyncNotice: string | null;
  assessmentLocked?: boolean;
  stepHeadingRef?: React.RefObject<HTMLHeadingElement | null>;
  onOpenCitation: (index: number, pill: HTMLElement) => void;
  onOpenSource?: (source: CitationRecord, pill: HTMLElement) => void;
  onRetryLoad: () => void;
  onContinueInChat: () => void;
  onExtraSurfaceReady?: (surfaceId: string) => void;
  renderConflictBanner: (surfaceId: string) => React.ReactNode;
}

export function LessonStepContent({
  currentBeat,
  citations,
  stepSurfaces,
  extraSurfaces,
  widgetErrors,
  faultedSurfaceIds,
  namedStepSources,
  foldedSources = [],
  stepKey,
  draftSyncNotice,
  assessmentLocked = false,
  stepHeadingRef,
  onOpenCitation,
  onOpenSource,
  onRetryLoad,
  onContinueInChat,
  onExtraSurfaceReady,
  renderConflictBanner,
}: LessonStepContentProps) {
  return (
    <>
      {/* Step Teaching Text */}
      {currentBeat?.learner && (
        <section aria-label="Step explanation" className="space-y-2">
          <h2
            ref={stepHeadingRef}
            tabIndex={-1}
            className="font-display text-display text-balance text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            data-testid="step-title"
          >
            <InlineText text={currentBeat.learner.title} />
          </h2>
          <div data-testid="step-explanation">
            <CitationText
              text={currentBeat.learner.explain}
              citations={citations}
              onOpenCitation={onOpenCitation}
            />
          </div>
          {currentBeat.learner.tryIt && (
            <div
              data-testid="step-try-it"
              className="mt-4 mb-1 flex items-start gap-2.5 border-l-2 border-line-strong py-0.5 pl-3.5 text-ui leading-snug text-ink"
            >
              <p className="min-w-0 leading-snug">
                <span className="font-semibold text-ink">Try it.</span>{' '}
                <InlineText text={currentBeat.learner.tryIt} />
              </p>
            </div>
          )}
        </section>
      )}

      {/* Step Interactive Widget (rendered directly inline, zero Stage tab bar) */}
      <section
        aria-label="Step activity"
        data-testid="step-widget-region"
        className="flex flex-col gap-4"
      >
        {widgetErrors.length > 0 && (
          <div
            role="alert"
            data-testid="step-widget-error"
            className="panel border-bad p-5 text-ui"
          >
            <p className="font-medium text-ink">{widgetErrors[0].message}</p>
            <button
              type="button"
              onClick={onRetryLoad}
              data-testid="step-widget-retry"
              className="btn-secondary mt-3"
            >
              Try again
            </button>
          </div>
        )}

        {assessmentLocked &&
          stepSurfaces.length === 0 &&
          (currentBeat?.assetIds?.length ?? 0) > 0 &&
          widgetErrors.length === 0 && (
            <div
              data-testid="step-widget-locked-note"
              className="rounded-xl border border-line bg-surface px-4 py-3 text-ui text-ink-muted"
            >
              This step&apos;s interactive activity is paused while your active assessment is in
              progress.
            </div>
          )}

        {stepSurfaces.map((surface) => (
          <div
            key={surface.surfaceId}
            data-testid={`lesson-surface-${surface.surfaceId}`}
            data-surface-id={surface.surfaceId}
          >
            {renderConflictBanner(surface.surfaceId)}
            <DynamicA2uiSurface
              surface={surface}
              hideHeader
              simulateRenderError={Boolean(faultedSurfaceIds[surface.surfaceId])}
              onContinueInChat={onContinueInChat}
              onReady={onExtraSurfaceReady}
            />
          </div>
        ))}

        {extraSurfaces.length > 0 && (
          <div
            aria-labelledby="another-way-heading"
            data-testid="extra-widgets-region"
            className="flex flex-col gap-5 border-t border-line pt-5"
          >
            <h3
              id="another-way-heading"
              tabIndex={-1}
              data-testid="another-way-heading"
              className="text-lead font-semibold text-ink focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Another way to see it
            </h3>
            {extraSurfaces.map((surface) => (
              <div
                key={surface.surfaceId}
                id={`lesson-surface-${surface.surfaceId}`}
                tabIndex={-1}
                data-testid={`lesson-surface-${surface.surfaceId}`}
                data-surface-id={surface.surfaceId}
                className="focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {renderConflictBanner(surface.surfaceId)}
                <DynamicA2uiSurface
                  surface={surface}
                  simulateRenderError={Boolean(faultedSurfaceIds[surface.surfaceId])}
                  onContinueInChat={onContinueInChat}
                  onReady={onExtraSurfaceReady}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Named Official Document Sources directly below the widget */}
      <LessonSourcesStrip
        stepKey={
          stepKey ??
          (currentBeat ? `${currentBeat.beatId}:${currentBeat.beatIndex}` : 'step')
        }
        visibleSources={namedStepSources}
        foldedSources={foldedSources}
        onOpenCitation={onOpenCitation}
        onOpenSource={onOpenSource}
      />

      {draftSyncNotice && (
        <p role="status" data-testid="draft-sync-notice" className="text-note text-ok">
          {draftSyncNotice}
        </p>
      )}
    </>
  );
}

export interface ProductionLessonWorkspaceProps {
  lessonId: string;
  learnerEmail: string | null;
  isGuest?: boolean;
  stillWorkingDelayMs?: number;
  initialBeatId?: string | null;
  initialStepNumber?: number | null;
  initialView?: 'quiz' | 'complete' | null;
  initialQuizQuestionNumber?: number | null;
  initialFromQuestions?: boolean;
  initialFromLookup?: boolean;
  initialExam?: string | null;
}

export function ProductionLessonWorkspace({
  lessonId,
  learnerEmail,
  isGuest = false,
  stillWorkingDelayMs = 10_000,
  initialBeatId = null,
  initialStepNumber = null,
  initialView = null,
  initialQuizQuestionNumber = null,
  initialFromQuestions = false,
  initialFromLookup = false,
  initialExam = null,
}: ProductionLessonWorkspaceProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [guestMode, setGuestMode] = useState<boolean>(isGuest);
  const [guestMessagesUsed, setGuestMessagesUsed] = useState<number>(0);
  const [guestMessageLimit, setGuestMessageLimit] = useState<number>(5);
  const { fewLeftText, applyTutorUsage } = useTutorUsage();
  const [sessionId, setSessionId] = useState<string>('');
  const [learnerId, setLearnerId] = useState<string>('');
  const [lessonTitle, setLessonTitle] = useState<string>(lessonId);
  const [lessonLearnerTitle, setLessonLearnerTitle] = useState<string | null>(null);
  const [topicId, setTopicId] = useState<string>('');
  const [topicTitle, setTopicTitle] = useState<string>('');
  const [lessonPositionInTopic, setLessonPositionInTopic] = useState<number | null>(null);
  const [topicLessonCount, setTopicLessonCount] = useState<number | null>(null);
  const [pinnedReleaseId, setPinnedReleaseId] = useState<string>('');
  const [beats, setBeats] = useState<TeachingBeatDTO[]>([]);
  const [progress, setProgress] = useState<LessonProgressDTO | null>(null);
  const [lessonView, setLessonView] = useState<LessonViewMode>('step');
  const [quizQuestionIndex, setQuizQuestionIndex] = useState<number>(0);
  const [quizQuestions, setQuizQuestions] = useState<LessonQuizQuestionMetaDTO[]>([]);
  const [nextStep, setNextStep] = useState<LessonNextStepDTO | null>(null);
  const [activeFixRound, setActiveFixRound] = useState<ActiveFixRoundDTO | null>(null);
  const [fixAdvanceBusy, setFixAdvanceBusy] = useState(false);
  const [quizRetakeEpoch, setQuizRetakeEpoch] = useState<number>(0);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [messageSeqs, setMessageSeqs] = useState<Record<string, number>>({});
  const [messageStatuses, setMessageStatuses] = useState<Record<string, StoredMessageStatus>>({});
  const [unfinishedTurns, setUnfinishedTurns] = useState<TurnSummaryDTO[]>([]);
  const [latestRetryableTurnId, setLatestRetryableTurnId] = useState<string | null>(null);
  const [liveTurn, setLiveTurn] = useState<LiveStreamingTurnItem | null>(null);
  const [localInterruptedTurn, setLocalInterruptedTurn] =
    useState<LocalInterruptedTurnState | null>(null);
  const [retryDismissed, setRetryDismissed] = useState<boolean>(false);
  const visibleMessages = useMemo(
    () => filterVisibleTutorMessages(messages),
    [messages]
  );
  const lastVisibleMessageId = visibleMessages[visibleMessages.length - 1]?.id ?? null;
  const [surfaces, setSurfaces] = useState<PersistedSurfaceDTO[]>([]);
  const [widgetErrors, setWidgetErrors] = useState<StepWidgetLoadErrorDTO[]>([]);
  const [citations, setCitations] = useState<CitationRecord[]>([]);
  const [stepSources, setStepSources] = useState<CitationRecord[] | undefined>(undefined);
  const [incompleteTurn, setIncompleteTurn] = useState<{
    logicalTurnId: string;
    submissionId?: string;
    showAnotherWay?: boolean;
    status: 'incomplete_length' | 'incomplete_empty';
  } | null>(null);

  // A reply the server is still writing that this page did not start (after a reload)
  const [runningTurn, setRunningTurn] = useState<TurnSummaryDTO | null>(null);
  const [runningPollTick, setRunningPollTick] = useState(0);

  // Responsive mobile sheet state (< 1024px) & scroll/unread cues
  const [isDesktop, setIsDesktop] = useState(true);
  const [tutorSheetOpen, setTutorSheetOpen] = useState(false);
  const [lessonHasMoreBelow, setLessonHasMoreBelow] = useState(false);
  const [isTutorScrolledUp, setIsTutorScrolledUp] = useState(false);
  const [hasUnseenTutorBelow, setHasUnseenTutorBelow] = useState(false);
  const [mobileTutorUnreadCount, setMobileTutorUnreadCount] = useState(0);

  // Screen-reader announcement for newly arriving Tutor messages
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  // Optimistic Draft sync state (local edits + 409 merge/conflict UI)
  const [dirtyDraftOverlay, setDirtyDraftOverlay] = useState<
    Record<string, Record<string, unknown>>
  >({});
  const [draftConflicts, setDraftConflicts] = useState<Record<string, DraftConflictState>>({});
  const [draftSyncNotice, setDraftSyncNotice] = useState<string | null>(null);

  // Live streaming & fallback banners
  const [composerInput, setComposerInput] = useState('');
  const [assessmentLock, setAssessmentLock] =
    useState<ActiveAssessmentAttemptSummary | null>(null);
  const [degradationNotice, setDegradationNotice] =
    useState<DegradationNoticeState | null>(null);
  const [checkingLock, setCheckingLock] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [stillWorking, setStillWorking] = useState(false);
  const [streamingAssistantText, setStreamingAssistantText] = useState('');
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [turnSignedOut, setTurnSignedOut] = useState(false);

  // Step navigation busy (greyed only after > 300ms), error & heading focus states
  const [progressBusy, setProgressBusy] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [progressSignedOut, setProgressSignedOut] = useState(false);
  const [focusRequestSeq, setFocusRequestSeq] = useState(0);
  const [viewScrollTriggerSeq, setViewScrollTriggerSeq] = useState(0);

  // Citation popover
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);
  const [activeDirectCitation, setActiveDirectCitation] = useState<CitationRecord | null>(null);
  const [activeCitationExcerpt, setActiveCitationExcerpt] = useState<string | undefined>();

  // Per-surface fault isolation state (supports deterministic E2E testing of SurfaceErrorBoundary)
  const [faultedSurfaceIds, setFaultedSurfaceIds] = useState<Record<string, boolean>>({});

  // Refs for scroll preservation, focus return, timers, and latest state
  const activeAbortRef = useRef<AbortController | null>(null);
  const activeTurnRef = useRef<ActiveTurn | null>(null);
  // Goes up when a step or quiz change is applied, so an older refresh cannot undo it
  const navigationEpochRef = useRef(0);
  const serverBeatIndexRef = useRef<number>(0);
  const wasLockedRef = useRef<boolean>(false);
  const runningPollFailuresRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const stillWorkingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const citationPillRef = useRef<HTMLElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const lessonScrollRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const lastTutorScrollTopRef = useRef<number>(0);
  const isTutorPinnedToBottomRef = useRef<boolean>(true);
  const composerDraftWriteSeqRef = useRef<number>(0);
  const hasRestoredComposerDraftRef = useRef<boolean>(false);
  const programmaticLessonScrollRef = useRef<boolean>(false);
  const programmaticLessonScrollSeqRef = useRef<number>(0);
  const lessonManualScrollSeqRef = useRef<number>(0);
  const pendingAutoViewScrollRef = useRef<{
    logicalTurnId: string;
    originBeatIndex: number;
    originBeatId: string | null;
    cancelled: boolean;
    targetSurfaceId: string | null;
  } | null>(null);
  const pendingManualViewScrollRef = useRef<{
    surfaceId: string;
    targetBeatIndex: number;
  } | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const openTutorSheetBtnRef = useRef<HTMLButtonElement | null>(null);
  const tutorSheetRef = useRef<HTMLDivElement | null>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const quizHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const quizProgressRef = useRef<HTMLParagraphElement | null>(null);
  const endHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingHeadingFocusRef = useRef<boolean>(false);
  const savedLessonScrollTopRef = useRef<number>(0);
  const savedFocusBeforeSheetRef = useRef<HTMLElement | null>(null);
  const hasHydratedRef = useRef<boolean>(false);
  const lastAnnouncedMessageIdRef = useRef<string | null>(null);
  const lastSeenMobileAssistantIdRef = useRef<string | null>(null);
  const prevTutorContentSignatureRef = useRef<string>('');
  const appliedDeepLinkKeyRef = useRef<string | null>(null);
  const linkedStepRequestRef = useRef<Promise<LinkedStepOutcome> | null>(null);
  const lookupModeActiveRef = useRef<boolean>(false);

  // Double-click guards (500ms) & delayed visual busy indicator (>300ms) (#151)
  const bottomBarGuardRef = useRef(createDoubleClickGuard());
  const navInFlightRef = useRef<boolean>(false);
  const fixAdvanceInFlightRef = useRef(false);
  const busyGreyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopGuardRef = useRef(createDoubleClickGuard());
  const sendGuardRef = useRef(createDoubleClickGuard());

  // Also true while the server is still writing a reply that was started before a reload
  const tutorBusy = isStreaming || runningTurn !== null;
  const guestTutorLimitReached = guestMode && guestMessagesUsed >= guestMessageLimit;

  const draftBaseStateRef = useRef<Record<string, DraftBase>>({});
  const draftDebounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const draftRetryTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const draftRetryAttemptsRef = useRef<Record<string, number>>({});
  const draftVersionCounterRef = useRef<Record<string, number>>({});
  const saveSerializerRef = useRef(createSurfaceSaveSerializer());
  const unconfirmedDraftSendsRef = useRef<Record<string, UnconfirmedDraftSend[]>>({});
  const draftConflictsRef = useRef<Record<string, DraftConflictState>>({});
  draftConflictsRef.current = draftConflicts;
  const pendingRetrySurfaceIdsRef = useRef<Set<string>>(new Set());
  const latestState = {
    sessionId,
    learnerId,
    pinnedReleaseId,
    beats,
    progress,
    lessonView,
    quizQuestionIndex,
    messages,
    messageSeqs,
    messageStatuses,
    unfinishedTurns,
    latestRetryableTurnId,
    localInterruptedTurn,
    surfaces,
    widgetErrors,
    dirtyDraftOverlay,
    draftConflicts,
    incompleteTurn,
    runningTurn,
    isDesktop,
    composerInput,
    assessmentLock,
    tutorBusy,
    guestMode,
    guestTutorLimitReached,
  };
  const stateRef = useRef(latestState);
  stateRef.current = latestState;

  // Updates the ref too, so a save that finishes before the next render sees the newest edit
  const replaceDraftOverlay = useCallback((next: Record<string, Record<string, unknown>>) => {
    stateRef.current = { ...stateRef.current, dirtyDraftOverlay: next };
    setDirtyDraftOverlay(next);
  }, []);

  const replaceDraftConflicts = useCallback(
    (
      updater:
        | Record<string, DraftConflictState>
        | ((prev: Record<string, DraftConflictState>) => Record<string, DraftConflictState>)
    ) => {
      setDraftConflicts((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        draftConflictsRef.current = next;
        stateRef.current = { ...stateRef.current, draftConflicts: next };
        return next;
      });
    },
    []
  );

  const cancelDraftSave = useCallback((surfaceId: string): boolean => {
    const timer = draftDebounceTimersRef.current.get(surfaceId);
    let cancelled = false;
    if (timer) {
      clearTimeout(timer);
      draftDebounceTimersRef.current.delete(surfaceId);
      cancelled = true;
    }
    const retryTimer = draftRetryTimersRef.current.get(surfaceId);
    if (retryTimer) {
      clearTimeout(retryTimer);
      draftRetryTimersRef.current.delete(surfaceId);
    }
    return cancelled;
  }, []);

  const clearDraft = useCallback(
    (surfaceId: string) => {
      cancelDraftSave(surfaceId);
      delete unconfirmedDraftSendsRef.current[surfaceId];
      delete draftRetryAttemptsRef.current[surfaceId];
      const { sessionId: sid, learnerId: lid, dirtyDraftOverlay: overlay } = stateRef.current;
      if (overlay[surfaceId]) {
        const next = { ...overlay };
        delete next[surfaceId];
        replaceDraftOverlay(next);
      }
      replaceDraftConflicts((prev) => {
        if (!prev[surfaceId]) return prev;
        const next = { ...prev };
        delete next[surfaceId];
        return next;
      });
      if (lid && sid) clearLocalSurfaceDraft(lid, sid, surfaceId);
    },
    [cancelDraftSave, replaceDraftOverlay, replaceDraftConflicts]
  );

  // Persist all active in-memory edits right before navigating to Sign in so work stays intact
  // even if another tab clicked Sign out and purged browser storage.
  const handlePrepareSignIn = useCallback(() => {
    if (isBrowserDraftStorageLocked()) return;
    const {
      sessionId: sid,
      learnerId: lid,
      guestMode: curGuestMode,
      surfaces: curSurfaces,
      dirtyDraftOverlay: curOverlay,
      composerInput: curComposer,
    } = stateRef.current;
    if (lid) {
      ensureBrowserDraftScopeForLearner(lid, undefined, { isGuest: curGuestMode });
      if (curComposer.length > 0) {
        writeComposerDraft(makeLessonComposerDraftKey(lid, lessonId), curComposer);
      }
      if (sid) {
        for (const [surfaceId, patch] of Object.entries(curOverlay)) {
          if (!patch || Object.keys(patch).length === 0) continue;
          const target = curSurfaces.find((s) => s.surfaceId === surfaceId);
          const baseEntry =
            draftBaseStateRef.current[surfaceId] ??
            (target ? draftBaseFromSurface(target) : { revision: 1, state: {} });
          writeLocalSurfaceDraft({
            learnerId: lid,
            sessionId: sid,
            surfaceId,
            baseRevision: baseEntry.revision,
            baseState: baseEntry.state,
            patch,
            dirty: true,
            updatedAt: new Date().toISOString(),
            authoredContentSha256: baseEntry.authoredContentSha256,
          });
        }
      }
    }
  }, [lessonId]);

  // A save and an answer can finish in any order. Only the newest saved version is shown.
  const isNewestSurface = useCallback((surfaceId: string, revision: number): boolean => {
    const shown = stateRef.current.surfaces.find((s) => s.surfaceId === surfaceId)?.revision;
    const base = draftBaseStateRef.current[surfaceId]?.revision;
    return shouldApplyRevision(shown, revision) && shouldApplyRevision(base, revision);
  }, []);

  // Shows a full set of server surfaces and keeps the unsaved edits that still apply to them
  const applyServerSurfaces = useCallback(
    (
      next: PersistedSurfaceDTO[],
      errors: StepWidgetLoadErrorDTO[],
      scope: { learnerId: string; sessionId: string }
    ) => {
      const guardedNext =
        scope.sessionId === stateRef.current.sessionId
          ? selectNewestSurfaces(stateRef.current.surfaces, next, draftBaseStateRef.current)
          : next;
      const drafts = reconcileDrafts({
        surfaces: guardedNext,
        overlay: stateRef.current.dirtyDraftOverlay,
        bases: draftBaseStateRef.current,
        readStored: (id) => readLocalSurfaceDraft(scope.learnerId, scope.sessionId, id),
        failedSurfaceIds: new Set(
          errors.flatMap((e) => [makeStageSurfaceId(e.assetId), makeInlineSurfaceId(e.assetId)])
        ),
        unconfirmedSendsBySurfaceId: unconfirmedDraftSendsRef.current,
      });
      for (const id of drafts.discarded) {
        clearDraft(id);
        clearLocalSurfaceDraft(scope.learnerId, scope.sessionId, id);
      }
      draftBaseStateRef.current = drafts.bases;
      replaceDraftOverlay(drafts.overlay);
      replaceDraftConflicts((prev) => {
        const merged: Record<string, DraftConflictState> = {};
        for (const [id, existing] of Object.entries(prev)) {
          if (drafts.overlay[id]) {
            merged[id] = existing;
          }
        }
        for (const [id, restored] of Object.entries(drafts.conflicts)) {
          merged[id] = restored;
          cancelDraftSave(id);
        }
        return merged;
      });
      for (const id of Object.keys(drafts.overlay)) {
        if (!drafts.conflicts[id] && !draftConflictsRef.current[id]) {
          pendingRetrySurfaceIdsRef.current.add(id);
        }
      }
      setSurfaces(guardedNext);
      setWidgetErrors(errors);
      if (drafts.contentReplaced) setDraftSyncNotice(CONTENT_REPLACED_NOTICE);
    },
    [cancelDraftSave, clearDraft, replaceDraftOverlay, replaceDraftConflicts]
  );

  // Track 1024px desktop vs mobile breakpoint cleanly
  useLayoutEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => {
      setIsDesktop(mq.matches);
      if (mq.matches) {
        setTutorSheetOpen(false);
      }
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Register non-production fault-isolation hook on window for E2E verification
  useEffect(() => {
    if (typeof window === 'undefined' || process.env.NODE_ENV === 'production') return;
    window.__introspectTriggerSurfaceRenderFault = (targetSurfaceId: string) => {
      setFaultedSurfaceIds((prev) => ({ ...prev, [targetSurfaceId]: true }));
    };
    window.__introspectClearSurfaceRenderFault = (targetSurfaceId: string) => {
      setFaultedSurfaceIds((prev) => {
        const next = { ...prev };
        delete next[targetSurfaceId];
        return next;
      });
    };
    return () => {
      delete window.__introspectTriggerSurfaceRenderFault;
      delete window.__introspectClearSurfaceRenderFault;
    };
  }, []);

  const clearStillWorkingTimer = useCallback(() => {
    if (stillWorkingTimerRef.current) {
      clearTimeout(stillWorkingTimerRef.current);
      stillWorkingTimerRef.current = null;
    }
    setStillWorking(false);
  }, []);

  const scrollTutorToBottom = useCallback(() => {
    chatEndRef.current?.scrollIntoView({ block: 'nearest' });
    if (tutorScrollRef.current) {
      lastTutorScrollTopRef.current = tutorScrollRef.current.scrollTop;
    }
    isTutorPinnedToBottomRef.current = true;
    setIsTutorScrolledUp(false);
    setHasUnseenTutorBelow(false);
  }, []);

  const updateLessonScrollCue = useCallback(() => {
    const pane = lessonScrollRef.current;
    if (!pane) {
      setLessonHasMoreBelow(false);
      return;
    }
    const remaining = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
    setLessonHasMoreBelow(remaining > 20);
  }, []);

  const openTutorSheet = useCallback(() => {
    if (stateRef.current.isDesktop) return;
    savedLessonScrollTopRef.current = lessonScrollRef.current?.scrollTop ?? 0;
    savedFocusBeforeSheetRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMobileTutorUnreadCount(0);
    setTutorSheetOpen(true);
    requestAnimationFrame(() => {
      (composerRef.current ?? tutorSheetRef.current)?.focus({ preventScroll: true });
      if (isTutorPinnedToBottomRef.current) {
        scrollTutorToBottom();
      }
    });
  }, [scrollTutorToBottom]);

  const closeTutorSheet = useCallback(() => {
    setTutorSheetOpen(false);
    const savedScroll = savedLessonScrollTopRef.current;
    const scrollAtClose = lessonScrollRef.current?.scrollTop ?? savedScroll;
    const manualScrollSeqAtClose = lessonManualScrollSeqRef.current;
    const returnFocusEl = savedFocusBeforeSheetRef.current ?? openTutorSheetBtnRef.current;
    requestAnimationFrame(() => {
      const pane = lessonScrollRef.current;
      if (
        pane &&
        lessonManualScrollSeqRef.current === manualScrollSeqAtClose &&
        pane.scrollTop !== savedScroll &&
        (pane.scrollTop === scrollAtClose || (pane.scrollTop === 0 && savedScroll > 0))
      ) {
        const scrollSeq = ++programmaticLessonScrollSeqRef.current;
        programmaticLessonScrollRef.current = true;
        pane.scrollTop = savedScroll;
        requestAnimationFrame(() => {
          if (programmaticLessonScrollSeqRef.current === scrollSeq) {
            programmaticLessonScrollRef.current = false;
          }
        });
      }
      if (returnFocusEl && document.contains(returnFocusEl)) {
        returnFocusEl.focus({ preventScroll: true });
      }
    });
  }, []);

  // Escape closes the mobile Tutor sheet and Tab stays inside it (unless the source card is on top)
  useEffect(() => {
    if (!tutorSheetOpen || isDesktop) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return;
      const card = document.getElementById(SOURCE_CARD_ID);
      if (card?.matches(':popover-open')) return;
      if (e.key === 'Tab') {
        trapDialogTabKey(e, tutorSheetRef.current);
        return;
      }
      e.preventDefault();
      closeTutorSheet();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tutorSheetOpen, isDesktop, closeTutorSheet]);

  const hydrateFromSession = useCallback(
    (data: SessionStateResponse, options?: { preserveLocalView?: boolean }) => {
      if (data.learnerId) {
        ensureBrowserDraftScopeForLearner(data.learnerId, undefined, {
          isGuest: Boolean(data.isGuest),
        });
        if (!hasRestoredComposerDraftRef.current) {
          hasRestoredComposerDraftRef.current = true;
          const savedDraft = readComposerDraft(
            makeLessonComposerDraftKey(data.learnerId, lessonId)
          );
          if (savedDraft && stateRef.current.composerInput.length === 0) {
            setComposerInput(savedDraft);
          }
        }
      }

      setSessionId(data.sessionId);
      setLearnerId(data.learnerId);
      if (typeof data.isGuest === 'boolean') {
        setGuestMode(data.isGuest);
      }
      if (typeof data.guestTutorMessagesUsed === 'number') {
        setGuestMessagesUsed(data.guestTutorMessagesUsed);
      }
      if (typeof data.guestTutorMessageLimit === 'number') {
        setGuestMessageLimit(data.guestTutorMessageLimit);
      }
      applyTutorUsage(data.tutorUsage);
      setLessonTitle(data.lessonTitle);
      setLessonLearnerTitle(data.lessonLearnerTitle ?? null);
      setTopicId(data.topicId ?? '');
      setTopicTitle(data.topicTitle ?? '');
      setLessonPositionInTopic(
        typeof data.lessonPositionInTopic === 'number' ? data.lessonPositionInTopic : null
      );
      setTopicLessonCount(
        typeof data.topicLessonCount === 'number' ? data.topicLessonCount : null
      );
      setPinnedReleaseId(data.pinnedContentReleaseId ?? '');
      setBeats(data.beats ?? []);

      if (data.progress) {
        serverBeatIndexRef.current = data.progress.currentBeatIndex;
      }
      const preserveLocalView = Boolean(options?.preserveLocalView && hasHydratedRef.current);
      if (preserveLocalView) {
        if (data.progress) {
          setProgress((prev) =>
            prev
              ? {
                  ...data.progress!,
                  currentBeatIndex: Math.min(
                    prev.currentBeatIndex,
                    Math.max(0, (data.beats?.length ?? data.progress!.totalBeats) - 1)
                  ),
                }
              : data.progress!
          );
        }
      } else {
        setProgress(data.progress ?? null);
        setLessonView(data.lessonView ?? 'step');
        setQuizQuestionIndex(data.quizQuestionIndex ?? 0);
      }
      setQuizQuestions(data.quizQuestions ?? []);
      setNextStep(data.nextStep ?? null);
      if ('activeFixRound' in data) {
        setActiveFixRound(data.activeFixRound ?? null);
      }

      const hydratedMessages = data.messages ?? [];
      if (!hasHydratedRef.current) {
        hasHydratedRef.current = true;
        const lastAssistant = [...filterVisibleTutorMessages(hydratedMessages)]
          .reverse()
          .find((m) => m.role === 'assistant' && getMessagePlainText(m).trim().length > 0);
        lastAnnouncedMessageIdRef.current = lastAssistant?.id ?? null;
        lastSeenMobileAssistantIdRef.current = lastAssistant?.id ?? null;
      }
      setMessages(hydratedMessages);
      setMessageSeqs(data.messageSeqs ?? {});
      setMessageStatuses(data.messageStatuses ?? {});
      setUnfinishedTurns(data.unfinishedTurns ?? []);
      setCitations(data.citations ?? []);
      setStepSources(data.stepSources);

      applyServerSurfaces(data.surfaces ?? [], data.widgetErrors ?? [], data);
      setRunningTurn(data.runningTurn ?? null);
      if (!data.runningTurn) {
        runningPollFailuresRef.current = 0;
      }

      const inc: TurnSummaryDTO | null | undefined = data.latestIncompleteTurn;
      if (inc && (inc.status === 'incomplete_length' || inc.status === 'incomplete_empty')) {
        setIncompleteTurn({
          logicalTurnId: inc.logicalTurnId,
          submissionId: inc.submissionId ?? undefined,
          showAnotherWay: Boolean(inc.showAnotherWay),
          status: inc.status,
        });
        setLatestRetryableTurnId(null);
      } else if (inc && (inc.status === 'stopped' || inc.status === 'failed')) {
        setIncompleteTurn(null);
        setLatestRetryableTurnId(inc.id);
        setRetryDismissed(false);
      } else {
        setIncompleteTurn(null);
        setLatestRetryableTurnId(null);
      }

      const existingLocal = stateRef.current.localInterruptedTurn;
      if (existingLocal && !activeTurnRef.current) {
        const coveredByServer =
          data.runningTurn?.logicalTurnId === existingLocal.logicalTurnId ||
          (data.unfinishedTurns ?? []).some(
            (t) => t.logicalTurnId === existingLocal.logicalTurnId
          );
        if (coveredByServer) {
          setLocalInterruptedTurn(null);
        }
      }
    },
    [applyServerSurfaces, applyTutorUsage]
  );

  // Announce newly committed visible Tutor messages (replies or step openers) politely to screen readers
  // and update mobile unread badge when the mobile sheet is closed
  useEffect(() => {
    if (!hasHydratedRef.current || visibleMessages.length === 0) return;
    const latestAssistant = [...visibleMessages]
      .reverse()
      .find((m) => m.role === 'assistant' && getMessagePlainText(m).trim().length > 0);
    if (!latestAssistant) return;

    if (latestAssistant.id !== lastAnnouncedMessageIdRef.current) {
      lastAnnouncedMessageIdRef.current = latestAssistant.id;
      const text = getMessagePlainText(latestAssistant).trim();
      if (text) {
        setLiveAnnouncement((prev) => {
          const next = `Tutor: ${text}`;
          return prev === next ? `${next}\u200B` : next;
        });
      }
    }

    if (isDesktop || tutorSheetOpen) {
      lastSeenMobileAssistantIdRef.current = latestAssistant.id;
      setMobileTutorUnreadCount(0);
    } else if (latestAssistant.id !== lastSeenMobileAssistantIdRef.current) {
      lastSeenMobileAssistantIdRef.current = latestAssistant.id;
      setMobileTutorUnreadCount((count) => count + 1);
    }
  }, [visibleMessages, isDesktop, tutorSheetOpen]);

  // Clear mobile unread count whenever the Tutor view becomes visible
  useEffect(() => {
    if (isDesktop || tutorSheetOpen) {
      setMobileTutorUnreadCount(0);
    }
  }, [isDesktop, tutorSheetOpen]);

  const extractAssessmentLockFrom403 = useCallback(
    (body: Record<string, unknown> | null): ActiveAssessmentAttemptSummary | null => {
      if (!body || body.error !== 'assessment_lock_active') return null;
      if (typeof body.attemptId !== 'string' || typeof body.resumeUrl !== 'string') return null;
      return {
        attemptId: body.attemptId,
        formId: typeof body.formId === 'string' ? body.formId : '',
        formKind: body.formKind === 'mock_exam' ? 'mock_exam' : 'topic_test',
        topicId: typeof body.topicId === 'string' ? body.topicId : null,
        title: typeof body.title === 'string' ? body.title : 'Active assessment',
        resumeUrl: body.resumeUrl,
        startedAt: new Date().toISOString(),
        expiresAt: null,
        remainingSeconds: null,
      };
    },
    []
  );

  // Once the linked step is open, or the learner went elsewhere, a reload must not go back to it
  const removeLinkedStepFromAddress = useCallback(() => {
    const next = addressWithoutLinkedStep(lessonId, window.location);
    if (next) window.history.replaceState(window.history.state, '', next);
  }, [lessonId]);

  // Exits transient lookup mode (#187/#188) on the Learner's first real interaction so normal
  // progress persistence resumes cleanly without touching anything while just reading a lookup.
  const exitLookupMode = useCallback(
    (options: { commitCurrentBeat: boolean }) => {
      if (!lookupModeActiveRef.current) return;
      lookupModeActiveRef.current = false;
      removeLinkedStepFromAddress();
      if (!options.commitCurrentBeat) return;
      const { sessionId: sid, assessmentLock: curLock, progress: curProgress } = stateRef.current;
      if (!sid || curLock) return;
      const targetIdx = curProgress?.currentBeatIndex ?? 0;
      void requestLinkedStep(sid, targetIdx, 500, { exam: initialExam }).then((outcome) => {
        if (outcome.kind === 'moved' && outcome.body.progress) {
          serverBeatIndexRef.current = outcome.body.progress.currentBeatIndex;
          setProgress(outcome.body.progress);
          if (Array.isArray(outcome.body.stepSources)) {
            setStepSources(outcome.body.stepSources);
          }
        }
      });
    },
    [initialExam, removeLinkedStepFromAddress]
  );

  /** A silent refresh that fails leaves the Lesson on screen and only shows a notice. */
  const fetchSession = useCallback(
    async (
      silent = false,
      options?: {
        preserveLocalView?: boolean;
        ensureBeatId?: string | null;
        ensureBeatIndex?: number | null;
        timeoutMs?: number;
        suppressRefreshError?: boolean;
      }
    ): Promise<SessionStateResponse | 'failed' | 'superseded'> => {
      const epoch = navigationEpochRef.current;
      let failure = silent
        ? "We couldn't refresh this lesson. You can keep working."
        : "We couldn't open this lesson. Check your connection, then try again.";
      if (!silent) {
        setLoading(true);
        setSessionError(null);
      }
      try {
        const { status, body } = silent
          ? await requestLessonSession(lessonId, 'GET', {
              fromQuestions: initialFromQuestions,
              fromLookup: lookupModeActiveRef.current,
              exam: initialExam,
              ensureBeatId: options?.ensureBeatId,
              ensureBeatIndex: options?.ensureBeatIndex,
              timeoutMs: options?.timeoutMs,
            })
          : await fetchLessonSessionOnce(lessonId, isGuest, {
              fromQuestions: initialFromQuestions,
              fromLookup: initialFromLookup,
              exam: initialExam,
              ensureBeatId: initialFromLookup ? initialBeatId : null,
              ensureBeatIndex:
                initialFromLookup && typeof initialStepNumber === 'number'
                  ? Math.max(0, initialStepNumber - 1)
                  : null,
            });
        if (epoch !== navigationEpochRef.current) return 'superseded';
        if (status === 401) {
          const returnTo = `/lessons/${encodeURIComponent(lessonId)}${window.location.search}`;
          window.location.href = `/sign-in?returnTo=${encodeURIComponent(returnTo)}`;
          return 'failed';
        }
        if (status >= 200 && status < 300 && body) {
          const sessionData = body as SessionStateResponse;
          // Open the step or quiz question named by `?beat=`, `?step=`, or `?view=quiz&question=` once
          const deepLinkKey = `${lessonId}::${initialBeatId ?? ''}::${initialStepNumber ?? ''}::${initialView ?? ''}::${initialQuizQuestionNumber ?? ''}`;
          const preserveLookupView =
            initialFromLookup &&
            lookupModeActiveRef.current &&
            appliedDeepLinkKeyRef.current === deepLinkKey;
          hydrateFromSession(sessionData, {
            preserveLocalView: options?.preserveLocalView ?? (silent || preserveLookupView),
          });
          setRefreshError(null);
          const targetBeatIndex =
            silent || appliedDeepLinkKeyRef.current === deepLinkKey || initialView === 'quiz' || initialView === 'complete'
              ? null
              : resolveDeepLinkBeatIndex(sessionData.beats ?? [], {
                  beatId: initialBeatId,
                  stepNumber: initialStepNumber,
                });
          const wantsQuizDeepLink =
            !silent &&
            appliedDeepLinkKeyRef.current !== deepLinkKey &&
            initialView === 'quiz' &&
            (sessionData.quizQuestions?.length ?? 0) > 0;
          const wantsCompleteDeepLink =
            !silent &&
            appliedDeepLinkKeyRef.current !== deepLinkKey &&
            initialView === 'complete';

          if (wantsQuizDeepLink) {
            const maxQIdx = Math.max(0, (sessionData.quizQuestions?.length ?? 1) - 1);
            const targetQuizIdx =
              typeof initialQuizQuestionNumber === 'number'
                ? Math.max(0, Math.min(maxQIdx, initialQuizQuestionNumber - 1))
                : 0;
            const alreadyOnQuizTarget =
              sessionData.lessonView === 'quiz' &&
              (sessionData.quizQuestionIndex ?? 0) === targetQuizIdx;
            if (!alreadyOnQuizTarget && !stateRef.current.assessmentLock) {
              const res = await fetch('/api/lesson/progress', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  sessionId: sessionData.sessionId,
                  action: 'start_quiz',
                  questionIndex: targetQuizIdx,
                  ...(initialExam ? { exam: initialExam } : {}),
                }),
              }).catch(() => null);
              if (epoch !== navigationEpochRef.current) return 'superseded';
              if (res?.ok) {
                const moved = (await res.json().catch(() => null)) as {
                  progress?: LessonProgressDTO;
                  lessonView?: LessonViewMode;
                  quizQuestionIndex?: number;
                  quizQuestions?: LessonQuizQuestionMetaDTO[];
                  nextStep?: LessonNextStepDTO | null;
                  surfaces?: PersistedSurfaceDTO[];
                  widgetErrors?: StepWidgetLoadErrorDTO[];
                  pinnedContentReleaseId?: string;
                } | null;
                if (moved) {
                  if (moved.progress) {
                    serverBeatIndexRef.current = moved.progress.currentBeatIndex;
                    setProgress(moved.progress);
                  }
                  if (moved.lessonView) setLessonView(moved.lessonView);
                  if (typeof moved.quizQuestionIndex === 'number') {
                    setQuizQuestionIndex(moved.quizQuestionIndex);
                  }
                  if (Array.isArray(moved.quizQuestions)) setQuizQuestions(moved.quizQuestions);
                  if (moved.nextStep !== undefined) setNextStep(moved.nextStep);
                  if (Array.isArray(moved.surfaces)) {
                    applyServerSurfaces(moved.surfaces, moved.widgetErrors ?? [], sessionData);
                  }
                  if (moved.pinnedContentReleaseId) setPinnedReleaseId(moved.pinnedContentReleaseId);
                }
              }
            }
            appliedDeepLinkKeyRef.current = deepLinkKey;
            navigationEpochRef.current += 1;
            removeLinkedStepFromAddress();
          } else if (wantsCompleteDeepLink) {
            appliedDeepLinkKeyRef.current = deepLinkKey;
            removeLinkedStepFromAddress();
          }

          if (initialFromLookup && !silent && appliedDeepLinkKeyRef.current !== deepLinkKey) {
            appliedDeepLinkKeyRef.current = deepLinkKey;
            lookupModeActiveRef.current = true;
            setProgressError(null);
            if (targetBeatIndex !== null) {
              setLessonView('step');
              setProgress((prev) =>
                prev
                  ? { ...prev, currentBeatIndex: targetBeatIndex }
                  : {
                      learnerId: sessionData.learnerId,
                      lessonId,
                      status: 'not_started',
                      currentBeatIndex: targetBeatIndex,
                      totalBeats: Math.max(1, (sessionData.beats ?? []).length),
                      completedBeats: [],
                      completedAt: null,
                      updatedAt: new Date().toISOString(),
                    }
              );
              pendingHeadingFocusRef.current = true;
              setFocusRequestSeq((n) => n + 1);
            }
          } else if (targetBeatIndex !== null) {
            const alreadyOnTarget =
              (sessionData.lessonView ?? 'step') === 'step' &&
              (sessionData.progress?.currentBeatIndex ?? 0) === targetBeatIndex;
            let outcome: LinkedStepOutcome | null = null;
            if (!alreadyOnTarget || !stateRef.current.assessmentLock) {
              if (stateRef.current.assessmentLock) {
                outcome = { kind: 'locked', body: {} };
              } else {
                // Both StrictMode mounts wait for the same request.
                // Also record non-lookup explicit ?beat=/?step= visits when alreadyOnTarget
                // so #190 Priority 6 (< 80% Topic Test review step) clears after a retake.
                linkedStepRequestRef.current ??= requestLinkedStep(
                  sessionData.sessionId,
                  targetBeatIndex,
                  500,
                  { fromQuestions: initialFromQuestions, exam: initialExam }
                ).finally(() => {
                  linkedStepRequestRef.current = null;
                });
                outcome = await linkedStepRequestRef.current;
                if (epoch !== navigationEpochRef.current) return 'superseded';
              }
            }

            if (outcome?.kind === 'failed') {
              // The address keeps the step, so a reload tries again
              setProgressError(
                "We couldn't open the step you followed a link to. Reload the page to try again, or choose the step from the step menu."
              );
              return sessionData;
            }

            appliedDeepLinkKeyRef.current = deepLinkKey;
            navigationEpochRef.current += 1;
            setProgressError(null);
            if (outcome?.kind === 'locked') {
              // The step is readable but not saved, so the address keeps it for a later reload
              const lockInfo = extractAssessmentLockFrom403(outcome.body);
              if (lockInfo) setAssessmentLock(lockInfo);
              setLessonView('step');
              setProgress((prev) =>
                prev
                  ? { ...prev, currentBeatIndex: targetBeatIndex }
                  : {
                      learnerId: sessionData.learnerId,
                      lessonId,
                      status: 'in_progress',
                      currentBeatIndex: targetBeatIndex,
                      totalBeats: Math.max(1, (sessionData.beats ?? []).length),
                      completedBeats: [],
                      completedAt: null,
                      updatedAt: new Date().toISOString(),
                    }
              );
            } else {
              removeLinkedStepFromAddress();
            }
            if (outcome?.kind === 'moved') {
              const { body: moved } = outcome;
              if (moved.progress) {
                serverBeatIndexRef.current = moved.progress.currentBeatIndex;
                setProgress(moved.progress);
              }
              setLessonView(moved.lessonView ?? 'step');
              if (typeof moved.quizQuestionIndex === 'number') {
                setQuizQuestionIndex(moved.quizQuestionIndex);
              }
              if (Array.isArray(moved.messages)) setMessages(moved.messages);
              if (moved.messageSeqs) setMessageSeqs(moved.messageSeqs);
              if (moved.messageStatuses) setMessageStatuses(moved.messageStatuses);
              if (Array.isArray(moved.surfaces)) {
                applyServerSurfaces(moved.surfaces, moved.widgetErrors ?? [], sessionData);
              } else if (moved.widgetErrors !== undefined) {
                setWidgetErrors(moved.widgetErrors);
              }
              if (Array.isArray(moved.stepSources)) {
                setStepSources(moved.stepSources);
              }
              if (moved.pinnedContentReleaseId) setPinnedReleaseId(moved.pinnedContentReleaseId);
            }
            pendingHeadingFocusRef.current = true;
            setFocusRequestSeq((n) => n + 1);
          }

          return sessionData;
        }
        failure = describeRequestError(body, failure, status);
        const notice = silent ? extractDegradationNotice(body) : null;
        if (notice) {
          setDegradationNotice(notice);
          return 'failed';
        }
      } catch {
        // Connection problem: `failure` already says so
      } finally {
        if (!silent) setLoading(false);
      }
      if (silent) {
        if (!options?.suppressRefreshError) setRefreshError(failure);
      } else {
        setSessionError(failure);
      }
      return 'failed';
    },
    [
      lessonId,
      isGuest,
      initialBeatId,
      initialStepNumber,
      initialView,
      initialQuizQuestionNumber,
      initialFromQuestions,
      initialFromLookup,
      initialExam,
      hydrateFromSession,
      applyServerSurfaces,
      extractAssessmentLockFrom403,
      removeLinkedStepFromAddress,
    ]
  );

  const checkAssessmentLockStatus = useCallback(async () => {
    setCheckingLock(true);
    try {
      const res = await fetch('/api/assessments/gate-status', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!res.ok) return;
      const status = (await res.json()) as AssessmentGateStatusDTO;
      const wasLocked = wasLockedRef.current;
      const nextLock = status.activeAttempt ?? null;
      setAssessmentLock(nextLock);
      wasLockedRef.current = Boolean(nextLock);
      // After a test ends, refresh the on-screen Step (revealing any stopped reply + Step activity)
      // without moving the learner to another Step (#146).
      if (wasLocked && !nextLock && stateRef.current.sessionId) {
        const curBeats = stateRef.current.beats;
        const curIdx = stateRef.current.progress?.currentBeatIndex ?? 0;
        const curBeat = curBeats[curIdx] ?? curBeats[0];
        void fetchSession(true, {
          preserveLocalView: true,
          ensureBeatId: curBeat?.beatId ?? null,
          ensureBeatIndex: curIdx,
        });
      }
    } catch {
      // Ignore transient network errors; existing banner/draft stays intact
    } finally {
      setCheckingLock(false);
    }
  }, [fetchSession]);

  useEffect(() => {
    wasLockedRef.current = Boolean(assessmentLock);
  }, [assessmentLock]);

  // After a reload, silence check, or return to the Lesson during a reply, poll every 2.5s
  // until the server finishes it (or fall back to interrupted state if the server stops answering).
  useEffect(() => {
    if (!runningTurn || isStreaming) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const outcome = await fetchSession(true, {
          preserveLocalView: true,
          timeoutMs: 3_500,
          suppressRefreshError: true,
        });
        if (cancelled) return;
        if (typeof outcome === 'object') {
          runningPollFailuresRef.current = 0;
          if (outcome.runningTurn) {
            setRunningPollTick((n) => n + 1);
          } else if (!guestMode) {
            void checkAssessmentLockStatus();
          }
        } else if (outcome === 'superseded') {
          setRunningPollTick((n) => n + 1);
        } else if (outcome === 'failed') {
          runningPollFailuresRef.current += 1;
          if (runningPollFailuresRef.current >= 3) {
            runningPollFailuresRef.current = 0;
            const stalled = stateRef.current.runningTurn;
            setRunningTurn(null);
            if (stalled?.userMessage) {
              setLocalInterruptedTurn({
                logicalTurnId: stalled.logicalTurnId,
                userMessage: stalled.userMessage,
                partialAssistantText: stalled.partialAssistantText ?? '',
                anchorSeq:
                  stalled.anchorSeq ??
                  getMaxKnownMessageSeq(stateRef.current.messages, stateRef.current.messageSeqs) + 1,
                kind: 'interrupted',
                showAnotherWay: Boolean(stalled.showAnotherWay),
                submissionId: stalled.submissionId ?? undefined,
                beatId: stalled.beatId ?? null,
                beatIndex: stalled.beatIndex ?? null,
                lessonView: stalled.lessonView ?? null,
              });
            } else {
              setTurnError(TUTOR_REPLY_INTERRUPTED_MESSAGE);
            }
          } else {
            setRunningPollTick((n) => n + 1);
          }
        }
      })();
    }, 2_500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [runningTurn, runningPollTick, isStreaming, guestMode, fetchSession, checkAssessmentLockStatus]);

  useEffect(() => {
    if (guestMode) return;
    void checkAssessmentLockStatus();

    const onFocus = () => {
      void checkAssessmentLockStatus();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkAssessmentLockStatus();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [guestMode, checkAssessmentLockStatus]);

  useEffect(() => {
    isMountedRef.current = true;
    void fetchSession(false);
    return () => {
      isMountedRef.current = false;
      clearStillWorkingTimer();
      activeAbortRef.current?.abort();
      if (busyGreyTimerRef.current) {
        clearTimeout(busyGreyTimerRef.current);
        busyGreyTimerRef.current = null;
      }
      for (const timer of draftDebounceTimersRef.current.values()) {
        clearTimeout(timer);
      }
      for (const timer of draftRetryTimersRef.current.values()) {
        clearTimeout(timer);
      }
    };
  }, [fetchSession, clearStillWorkingTimer]);

  // Keep latest Tutor message scrolled into view inside the Tutor pane ONLY while pinned to bottom
  useEffect(() => {
    const signature = `${visibleMessages.length}:${lastVisibleMessageId ?? ''}:${streamingAssistantText.length}:${isStreaming ? 1 : 0}`;
    const hasNewContent =
      prevTutorContentSignatureRef.current !== '' &&
      prevTutorContentSignatureRef.current !== signature;
    prevTutorContentSignatureRef.current = signature;

    if (isDesktop || tutorSheetOpen) {
      if (isTutorPinnedToBottomRef.current) {
        scrollTutorToBottom();
      } else if (hasNewContent) {
        setHasUnseenTutorBelow(true);
      }
    }
  }, [
    visibleMessages.length,
    lastVisibleMessageId,
    streamingAssistantText,
    isStreaming,
    turnError,
    isDesktop,
    tutorSheetOpen,
    scrollTutorToBottom,
  ]);

  // Keep the subtle bottom scroll-overflow cue synced with lesson pane content & viewport size
  useEffect(() => {
    if (loading || sessionError) {
      setLessonHasMoreBelow(false);
      return;
    }
    const pane = lessonScrollRef.current;
    if (!pane) return;
    updateLessonScrollCue();
    const contentEl = pane.firstElementChild;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        updateLessonScrollCue();
      });
      observer.observe(pane);
      if (contentEl) {
        observer.observe(contentEl);
      }
    }
    window.addEventListener('resize', updateLessonScrollCue);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateLessonScrollCue);
    };
  }, [
    loading,
    sessionError,
    lessonView,
    progress?.currentBeatIndex,
    quizQuestionIndex,
    surfaces,
    updateLessonScrollCue,
  ]);

  // Auto-grow Tutor composer height so multi-line questions expand cleanly without clipping
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
    }
  }, [composerInput, isDesktop, tutorSheetOpen, guestTutorLimitReached, loading]);

  const scheduleDraftRetryRef = useRef<(surfaceId: string) => void>(() => {});

  // Inner single-attempt PATCH worker; always invoked inside `saveSerializerRef` so one page's
  // saves go out one after another and never self-conflict (not even after a lost reply).
  const sendSurfaceDraftOnce = useCallback(
    async (
      surfaceId: string,
      options?: {
        overrideRevision?: number;
        overridePatch?: Record<string, unknown>;
        activeStageTab?: boolean;
        keepalive?: boolean;
        resolvingConflict?: boolean;
      }
    ): Promise<void> => {
      if (isBrowserDraftStorageLocked()) return;
      if (draftConflictsRef.current[surfaceId] && !options?.resolvingConflict) return;
      const { sessionId: sid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      if (!sid) return;

      const targetSurface = curSurfaces.find((s) => s.surfaceId === surfaceId);
      if (!targetSurface) return;

      const patchToSend = options?.overridePatch ?? curOverlay[surfaceId];
      if (!patchToSend && options?.activeStageTab === undefined) return;

      const baseEntry =
        draftBaseStateRef.current[surfaceId] ?? draftBaseFromSurface(targetSurface);
      const expectedAuthoredContentSha256 = baseEntry.authoredContentSha256 ?? undefined;
      const expectedRevision = options?.overrideRevision ?? baseEntry.revision;
      const versionAtStart = draftVersionCounterRef.current[surfaceId] ?? 0;

      try {
        const res = options?.keepalive
          ? await flushSurfaceDraftKeepalive({
              sessionId: sid,
              surfaceId,
              expectedRevision,
              expectedAuthoredContentSha256,
              patch: patchToSend ?? {},
              baseState: baseEntry.state,
              activeStageTab: options?.activeStageTab,
              exam: initialExam,
            })
          : await fetch(`/api/a2ui/surfaces/${encodeURIComponent(surfaceId)}/state`, {
              method: 'PATCH',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sessionId: sid,
                expectedRevision,
                expectedAuthoredContentSha256,
                patch: patchToSend ?? {},
                baseState: baseEntry.state,
                ...(options?.activeStageTab !== undefined
                  ? { activeStageTab: options.activeStageTab }
                  : {}),
                ...(initialExam ? { exam: initialExam } : {}),
              }),
            });

        if (isBrowserDraftStorageLocked()) {
          cancelDraftSave(surfaceId);
          return;
        }

        if (res.ok) {
          const okBody = (await res.json()) as SurfaceStatePatchResponse;
          delete unconfirmedDraftSendsRef.current[surfaceId];
          delete draftRetryAttemptsRef.current[surfaceId];
          if (isNewestSurface(surfaceId, okBody.revision)) {
            setSurfaces((prev) =>
              prev.map((s) => (s.surfaceId === surfaceId ? okBody.surface : s))
            );
            draftBaseStateRef.current[surfaceId] = {
              ...draftBaseFromSurface(okBody.surface),
              revision: okBody.revision,
              ...(okBody.state ? { state: okBody.state } : {}),
            };
          }
          replaceDraftConflicts((prev) => {
            if (!prev[surfaceId]) return prev;
            const next = { ...prev };
            delete next[surfaceId];
            return next;
          });

          if ((draftVersionCounterRef.current[surfaceId] ?? 0) === versionAtStart) {
            clearDraft(surfaceId);
          } else if (stateRef.current.learnerId) {
            const latestPatch = stateRef.current.dirtyDraftOverlay[surfaceId];
            const nextBase = draftBaseStateRef.current[surfaceId];
            if (latestPatch && nextBase) {
              writeLocalSurfaceDraft({
                learnerId: stateRef.current.learnerId,
                sessionId: sid,
                surfaceId,
                baseRevision: nextBase.revision,
                baseState: nextBase.state,
                patch: latestPatch,
                dirty: true,
                updatedAt: new Date().toISOString(),
                authoredContentSha256: nextBase.authoredContentSha256,
              });
            }
          }
          return;
        }

        if (res.status === 401) {
          // Signed out: keep local draft intact for sign-in return and stop retrying
          handlePrepareSignIn();
          cancelDraftSave(surfaceId);
          return;
        }

        if (res.status === 403) {
          const errBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const lockInfo = extractAssessmentLockFrom403(errBody);
          if (lockInfo) {
            setAssessmentLock(lockInfo);
          }
          return;
        }

        if (res.status === 503 || res.status === 429) {
          const errBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const notice = extractDegradationNotice(errBody);
          if (notice) {
            setDegradationNotice(notice);
          }
          scheduleDraftRetryRef.current(surfaceId);
          return;
        }

        if (res.status === 409) {
          const conflictBody = (await res.json()) as SurfaceStatePatchResponse;
          const server: DraftBase = {
            ...draftBaseFromSurface(conflictBody.surface),
            revision: conflictBody.currentRevision ?? conflictBody.revision,
            ...(conflictBody.currentState ? { state: conflictBody.currentState } : {}),
          };
          // The learner may have typed more while this save was on its way
          const latestPatch =
            options?.resolvingConflict
              ? (stateRef.current.dirtyDraftOverlay[surfaceId] ?? options.overridePatch)
              : stateRef.current.dirtyDraftOverlay[surfaceId];
          const baseNow = draftBaseStateRef.current[surfaceId] ?? baseEntry;
          const outcome = resolveDraftPatch409({
            baseAtStart: baseEntry,
            baseNow,
            server,
            latestPatch,
            resolvingConflict: options?.resolvingConflict,
            unconfirmedSends: unconfirmedDraftSendsRef.current[surfaceId],
          });

          if (outcome.kind === 'stale-ignore') {
            delete unconfirmedDraftSendsRef.current[surfaceId];
            replaceDraftConflicts((prev) => {
              const existing = prev[surfaceId];
              if (!existing || existing.currentRevision > baseNow.revision) return prev;
              const next = { ...prev };
              delete next[surfaceId];
              return next;
            });
            return;
          }
          if (outcome.kind === 'stale-retry') {
            // An answer saved after this conflict is already on screen. Save what is left on top.
            replaceDraftConflicts((prev) => {
              const existing = prev[surfaceId];
              if (!existing || existing.currentRevision > baseNow.revision) return prev;
              const next = { ...prev };
              delete next[surfaceId];
              return next;
            });
            await sendSurfaceDraftOnce(surfaceId);
            return;
          }
          if (outcome.kind === 'adopt-server') {
            // An answer used the edit up while this save was on its way, so don't bring it back
            setSurfaces((prev) =>
              prev.map((s) => (s.surfaceId === surfaceId ? conflictBody.surface : s))
            );
            draftBaseStateRef.current[surfaceId] = server;
            delete unconfirmedDraftSendsRef.current[surfaceId];
            return;
          }

          if (outcome.kind === 'conflict') {
            cancelDraftSave(surfaceId);
            replaceDraftConflicts((prev) => ({
              ...prev,
              [surfaceId]: {
                surfaceId,
                currentRevision: server.revision,
                currentState: server.state,
                currentSurface: conflictBody.surface,
                localPatch: latestPatch!,
                conflicts: outcome.conflicts,
              },
            }));
            return;
          }

          delete unconfirmedDraftSendsRef.current[surfaceId];
          setSurfaces((prev) =>
            prev.map((s) => (s.surfaceId === surfaceId ? conflictBody.surface : s))
          );
          draftBaseStateRef.current[surfaceId] = server;
          if (outcome.kind === 'resend') {
            await sendSurfaceDraftOnce(surfaceId, {
              overrideRevision: server.revision,
              overridePatch: outcome.patch,
              resolvingConflict: options?.resolvingConflict,
            });
            return;
          }
          clearDraft(surfaceId);
          if (outcome.kind === 'content-replaced') setDraftSyncNotice(CONTENT_REPLACED_NOTICE);
          return;
        }

        if (res.status >= 500) {
          scheduleDraftRetryRef.current(surfaceId);
        }
      } catch {
        // Network error / offline / lost reply: remember what THIS tab sent so a subsequent 409
        // recognizing our own commit never triggers a false conflict, and schedule a retry.
        if (patchToSend && Object.keys(patchToSend).length > 0) {
          const prevList = unconfirmedDraftSendsRef.current[surfaceId] ?? [];
          const nextEntry: UnconfirmedDraftSend = {
            baseRevision: expectedRevision,
            patch: patchToSend,
            expectedState: applyNestedDraftPatch(baseEntry.state, patchToSend),
          };
          unconfirmedDraftSendsRef.current[surfaceId] = [...prevList.slice(-4), nextEntry];
        }
        if (!draftConflictsRef.current[surfaceId]) {
          scheduleDraftRetryRef.current(surfaceId);
        }
      }
    },
    [
      cancelDraftSave,
      clearDraft,
      extractAssessmentLockFrom403,
      handlePrepareSignIn,
      initialExam,
      isNewestSurface,
      replaceDraftConflicts,
    ]
  );

  // Optimistic Draft Synchronization (serialized per surface via `saveSerializerRef`)
  const syncSurfaceDraft = useCallback(
    (
      surfaceId: string,
      options?: {
        overrideRevision?: number;
        overridePatch?: Record<string, unknown>;
        activeStageTab?: boolean;
        keepalive?: boolean;
        resolvingConflict?: boolean;
      }
    ): Promise<void> => {
      if (draftConflictsRef.current[surfaceId] && !options?.resolvingConflict) {
        return Promise.resolve();
      }
      const version = options?.resolvingConflict
        ? undefined
        : (draftVersionCounterRef.current[surfaceId] ?? 0);
      return saveSerializerRef.current.request(
        surfaceId,
        () => sendSurfaceDraftOnce(surfaceId, options),
        version
      );
    },
    [sendSurfaceDraftOnce]
  );

  const scheduleDraftRetry = useCallback(
    (surfaceId: string) => {
      if (draftConflictsRef.current[surfaceId]) return;
      if (draftRetryTimersRef.current.has(surfaceId)) return;
      const attempt = draftRetryAttemptsRef.current[surfaceId] ?? 0;
      const delays = [2_000, 4_000, 8_000];
      const delayMs = delays[Math.min(attempt, delays.length - 1)];
      draftRetryAttemptsRef.current[surfaceId] = attempt + 1;
      const timer = setTimeout(() => {
        draftRetryTimersRef.current.delete(surfaceId);
        if (!isMountedRef.current || draftConflictsRef.current[surfaceId]) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          scheduleDraftRetryRef.current(surfaceId);
          return;
        }
        if (stateRef.current.dirtyDraftOverlay[surfaceId]) {
          void syncSurfaceDraft(surfaceId);
        }
      }, delayMs);
      draftRetryTimersRef.current.set(surfaceId, timer);
    },
    [syncSurfaceDraft]
  );
  scheduleDraftRetryRef.current = scheduleDraftRetry;

  const scheduleDraftSave = useCallback(
    (surfaceId: string) => {
      if (draftConflictsRef.current[surfaceId]) return;
      cancelDraftSave(surfaceId);
      const timer = setTimeout(() => {
        draftDebounceTimersRef.current.delete(surfaceId);
        if (draftConflictsRef.current[surfaceId]) return;
        void syncSurfaceDraft(surfaceId);
      }, 450);
      draftDebounceTimersRef.current.set(surfaceId, timer);
    },
    [cancelDraftSave, syncSurfaceDraft]
  );

  // Flush any non-conflicted restored offline drafts after hydration
  useEffect(() => {
    if (pendingRetrySurfaceIdsRef.current.size === 0 || !sessionId) return;
    const ids = [...pendingRetrySurfaceIdsRef.current];
    pendingRetrySurfaceIdsRef.current.clear();
    for (const id of ids) {
      if (!draftConflictsRef.current[id] && stateRef.current.dirtyDraftOverlay[id]) {
        void syncSurfaceDraft(id);
      }
    }
  }, [surfaces, sessionId, syncSurfaceDraft]);

  // Retry failed/offline draft saves immediately when the connection returns (#151)
  useEffect(() => {
    const handleOnline = () => {
      const { sessionId: sid, dirtyDraftOverlay: curOverlay } = stateRef.current;
      if (!sid) return;
      for (const [surfaceId, patch] of Object.entries(curOverlay)) {
        if (!patch || Object.keys(patch).length === 0) continue;
        if (draftConflictsRef.current[surfaceId]) continue;
        cancelDraftSave(surfaceId);
        draftRetryAttemptsRef.current[surfaceId] = 0;
        void syncSurfaceDraft(surfaceId);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [cancelDraftSave, syncSurfaceDraft]);

  // Flush dirty drafts via `fetch(..., { keepalive: true })` on visibilitychange (hidden) & pagehide
  // Skip surfaces with unresolved conflicts or whose current version is already in flight.
  useEffect(() => {
    const flushAllDirty = () => {
      if (isBrowserDraftStorageLocked()) return;
      const { sessionId: sid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      if (!sid) return;
      for (const [surfaceId, patch] of Object.entries(curOverlay)) {
        if (!patch || Object.keys(patch).length === 0) continue;
        if (draftConflictsRef.current[surfaceId]) continue;
        const curVersion = draftVersionCounterRef.current[surfaceId] ?? 0;
        if (saveSerializerRef.current.isSaving(surfaceId, curVersion)) continue;
        const target = curSurfaces.find((s) => s.surfaceId === surfaceId);
        if (!target) continue;
        const base = draftBaseStateRef.current[surfaceId] ?? draftBaseFromSurface(target);
        void flushSurfaceDraftKeepalive({
          sessionId: sid,
          surfaceId,
          expectedRevision: base.revision,
          expectedAuthoredContentSha256: base.authoredContentSha256 ?? undefined,
          patch,
          baseState: base.state,
          exam: initialExam,
        }).catch(() => {});
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushAllDirty();
      }
    };
    const onPageHide = () => {
      flushAllDirty();
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [initialExam]);

  const handleDraftChange = useCallback(
    (surfaceId: string, draftPatch: Record<string, unknown>) => {
      exitLookupMode({ commitCurrentBeat: true });
      const { sessionId: sid, learnerId: lid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      const target = curSurfaces.find((s) => s.surfaceId === surfaceId);
      const baseEntry: DraftBase =
        draftBaseStateRef.current[surfaceId] ??
        (target ? draftBaseFromSurface(target) : { revision: 1, state: {} });
      if (!draftBaseStateRef.current[surfaceId]) {
        draftBaseStateRef.current[surfaceId] = baseEntry;
      }

      const mergedPatch = applyNestedDraftPatch(curOverlay[surfaceId] ?? {}, draftPatch);
      draftVersionCounterRef.current[surfaceId] =
        (draftVersionCounterRef.current[surfaceId] ?? 0) + 1;

      replaceDraftOverlay({ ...curOverlay, [surfaceId]: mergedPatch });
      setDraftSyncNotice(null);

      if (lid && sid) {
        writeLocalSurfaceDraft({
          learnerId: lid,
          sessionId: sid,
          surfaceId,
          baseRevision: baseEntry.revision,
          baseState: baseEntry.state,
          patch: mergedPatch,
          dirty: true,
          updatedAt: new Date().toISOString(),
          authoredContentSha256: baseEntry.authoredContentSha256,
        });
      }

      // During an unresolved real conflict, keep local edits on screen & in localStorage
      // without sending any save until the learner chooses which version to keep (#151).
      if (!draftConflictsRef.current[surfaceId]) {
        scheduleDraftSave(surfaceId);
      }
    },
    [exitLookupMode, replaceDraftOverlay, scheduleDraftSave]
  );

  const handleResolveConflictKeepLocal = useCallback(
    async (surfaceId: string) => {
      const conflict = draftConflictsRef.current[surfaceId];
      if (!conflict) return;
      await syncSurfaceDraft(surfaceId, {
        overrideRevision: conflict.currentRevision,
        overridePatch: stateRef.current.dirtyDraftOverlay[surfaceId] ?? conflict.localPatch,
        resolvingConflict: true,
      });
    },
    [syncSurfaceDraft]
  );

  const handleResolveConflictUseServer = useCallback(
    (surfaceId: string) => {
      const conflict = draftConflictsRef.current[surfaceId];
      if (!conflict) return;
      const revertedSurface: PersistedSurfaceDTO = {
        ...conflict.currentSurface,
        createSurfaceMessage: { ...conflict.currentSurface.createSurfaceMessage },
      };
      setSurfaces((prev) =>
        prev.map((s) => (s.surfaceId === surfaceId ? revertedSurface : s))
      );
      draftBaseStateRef.current[surfaceId] = {
        ...draftBaseFromSurface(revertedSurface),
        revision: conflict.currentRevision,
        state: conflict.currentState,
      };
      clearDraft(surfaceId);
    },
    [clearDraft]
  );

  // Refreshes server state for a specific surface after a lost request/reply without reloading.
  const handleRefreshSurfaceState = useCallback(
    async (surfaceId: string): Promise<PersistedSurfaceDTO | null> => {
      const epoch = navigationEpochRef.current;
      let outcome: { status: number; body: unknown };
      try {
        outcome = await requestLessonSession(lessonId, 'GET', {
          timeoutMs: 8_000,
          exam: initialExam,
        });
      } catch {
        throw new LessonActionError('no_answer');
      }
      if (!isMountedRef.current || epoch !== navigationEpochRef.current) {
        return null;
      }
      if (outcome.status === 401) {
        handlePrepareSignIn();
        throw new LessonActionError('signed_out', undefined, 401);
      }
      if (outcome.status < 200 || outcome.status >= 300 || !outcome.body) {
        throw new LessonActionError('no_answer');
      }
      const sessionData = outcome.body as SessionStateResponse;
      const currentBefore = stateRef.current.surfaces.find((s) => s.surfaceId === surfaceId) ?? null;
      hydrateFromSession(sessionData, { preserveLocalView: true });
      const incoming = (sessionData.surfaces ?? []).find((s) => s.surfaceId === surfaceId) ?? null;
      if (!incoming) return null;
      if (currentBefore) {
        const contentChanged =
          Boolean(currentBefore.authoredContentSha256) &&
          Boolean(incoming.authoredContentSha256) &&
          currentBefore.authoredContentSha256 !== incoming.authoredContentSha256;
        if (!contentChanged && !shouldApplyRevision(currentBefore.revision, incoming.revision)) {
          return currentBefore;
        }
      }
      return incoming;
    },
    [lessonId, initialExam, handlePrepareSignIn, hydrateFromSession]
  );

  // Server-evaluated interactive widget RPC caller (`POST /api/a2ui/rpc`).
  // `usesDraft`: the request carries the learner's unsaved edit, so a success replaces that edit.
  // `skipSurfaceCommit`: dryRun check during a real conflict — evaluates screen text without saving.
  const invokeSurfaceRpc = useCallback(
    async (
      req: Omit<RpcRequest, 'sessionId'>,
      options?: { usesDraft?: boolean; skipSurfaceCommit?: boolean }
    ): Promise<RpcResponse> => {
      const { sessionId: sid, pinnedReleaseId: releaseId, surfaces: curSurfaces } =
        stateRef.current;
      if (!sid) throw new LessonActionError('no_answer');
      if (!options?.skipSurfaceCommit) {
        exitLookupMode({ commitCurrentBeat: true });
      }

      const { surfaceId } = req;
      const authoredSha =
        draftBaseStateRef.current[surfaceId]?.authoredContentSha256 ??
        curSurfaces.find((s) => s.surfaceId === surfaceId)?.authoredContentSha256;
      const versionAtStart = draftVersionCounterRef.current[surfaceId] ?? 0;
      const heldSave =
        options?.usesDraft && !options?.skipSurfaceCommit ? cancelDraftSave(surfaceId) : false;
      let succeeded = false;
      let noAnswer = false;

      try {
        let res: Response;
        try {
          res = await fetch('/api/a2ui/rpc', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: sid,
              ...req,
              ...(authoredSha ? { expectedAuthoredContentSha256: authoredSha } : {}),
              ...(releaseId ? { expectedContentReleaseId: releaseId } : {}),
              ...(initialExam ? { exam: initialExam } : {}),
            }),
          });
        } catch {
          throw new LessonActionError('no_answer');
        }

        if (res.status === 401) {
          handlePrepareSignIn();
          throw new LessonActionError('signed_out', undefined, 401);
        }

        const body = (await res.json().catch(() => null)) as
          | (RpcResponse & { error?: string } & Record<string, unknown>)
          | null;
        if (res.status === 403) {
          const lockInfo = extractAssessmentLockFrom403(body);
          if (lockInfo) setAssessmentLock(lockInfo);
        }
        if (res.status === 503 || res.status === 429) {
          const notice = extractDegradationNotice(body);
          if (notice) setDegradationNotice(notice);
        }
        const staleConflictRefreshed =
          res.status === 409 && body?.error === 'surface_stale_conflict' && Boolean(body.surface);
        if (staleConflictRefreshed && body?.surface) {
          // Show the current activity now, then refresh for the new release and step text
          const current = body.surface;
          applyServerSurfaces(
            stateRef.current.surfaces.map((s) => (s.surfaceId === surfaceId ? current : s)),
            stateRef.current.widgetErrors,
            { learnerId: stateRef.current.learnerId, sessionId: sid }
          );
          void fetchSession(true);
        }
        if (!res.ok || !body?.ok) {
          if (body === null && res.status >= 500) {
            throw new LessonActionError('no_answer');
          }
          throw new LessonActionError(
            'server_error',
            describeRequestError(body, "That didn't go through. Try again.", res.status),
            res.status,
            staleConflictRefreshed ? 'surface_stale_conflict' : undefined
          );
        }

        succeeded = true;
        if (!options?.skipSurfaceCommit) {
          if (isNewestSurface(surfaceId, body.revision)) {
            setSurfaces((prev) => prev.map((s) => (s.surfaceId === surfaceId ? body.surface : s)));
            draftBaseStateRef.current[surfaceId] = {
              ...draftBaseFromSurface(body.surface),
              revision: body.revision,
            };
          }
          if (
            options?.usesDraft &&
            (draftVersionCounterRef.current[surfaceId] ?? 0) === versionAtStart
          ) {
            clearDraft(surfaceId);
          }
        }
        return body;
      } catch (err) {
        if (err instanceof LessonActionError && err.kind === 'no_answer') {
          noAnswer = true;
        }
        throw err;
      } finally {
        if (
          heldSave &&
          !succeeded &&
          !(noAnswer && options?.usesDraft) &&
          !draftConflictsRef.current[surfaceId]
        ) {
          scheduleDraftSave(surfaceId);
        }
      }
    },
    [
      extractAssessmentLockFrom403,
      applyServerSurfaces,
      fetchSession,
      cancelDraftSave,
      clearDraft,
      handlePrepareSignIn,
      initialExam,
      isNewestSurface,
      scheduleDraftSave,
      exitLookupMode,
    ]
  );

  const handleStepSimulation = useCallback(
    async (
      surfaceId: string,
      args: {
        action: 'step' | 'inject' | 'reset' | 'run_config';
        event?: string;
        config?: SimulationConfigDraft;
        beatId?: string;
        firstBeatId?: string;
        submissionId?: string;
      }
    ) => {
      const { submissionId, ...rpcArgs } = args;
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('sim_sub'),
          fn: 'stepSimulation',
          args: rpcArgs as unknown as Record<string, unknown>,
        },
        { usesDraft: args.action === 'run_config' }
      );
    },
    [invokeSurfaceRpc]
  );

  const handleLabAction = useCallback<NonNullable<WidgetCallbacksValue['onLabAction']>>(
    (surfaceId, request) => invokeSurfaceRpc({ surfaceId, ...request }, { usesDraft: true }),
    [invokeSurfaceRpc]
  );

  const handleRunSimulation = useCallback(
    async (surfaceId: string, config: SimulationConfigDraft) => {
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: makeClientId('sim_run'),
          fn: 'stepSimulation',
          args: { action: 'run_config', config },
        },
        { usesDraft: true }
      );
    },
    [invokeSurfaceRpc]
  );

  const handleSubmitConceptCheck = useCallback(
    async (surfaceId: string, selected: string | string[], submissionId?: string) => {
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('cc_sub'),
          fn: 'checkConceptAnswer',
          args: Array.isArray(selected)
            ? { selectedOptionIds: selected }
            : { selectedOptionId: selected },
        },
        { usesDraft: true }
      );
    },
    [invokeSurfaceRpc]
  );

  const handleRevealConceptAnswer = useCallback(
    async (surfaceId: string, submissionId?: string) => {
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('cc_rev'),
          fn: 'checkConceptAnswer',
          args: { action: 'reveal_answer' },
        },
        { usesDraft: true }
      );
    },
    [invokeSurfaceRpc]
  );

  const currentBeatIdRef = useRef<string | null>(null);

  // The server checks these files without saving them. During a real draft conflict, run with
  // `dryRun: true` + `skipSurfaceCommit: true` so nothing in the DB or conflict state changes.
  const handleValidateConfig = useCallback(
    (
      surfaceId: string,
      args: { files: Record<string, string>; activeFileId: string | null; submissionId?: string }
    ) => {
      const { submissionId, ...rpcArgs } = args;
      const inConflict = Boolean(draftConflictsRef.current[surfaceId]);
      return invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('cfg_val'),
          fn: 'validateConfig',
          args: {
            ...rpcArgs,
            ...(currentBeatIdRef.current ? { beatId: currentBeatIdRef.current } : {}),
            ...(inConflict ? { dryRun: true } : {}),
          },
        },
        inConflict ? { skipSurfaceCommit: true } : undefined
      );
    },
    [invokeSurfaceRpc]
  );

  // Reset restores the active file on the server and clears prior check results, marks, and Reference diff.
  // During a real conflict, update only local unsaved text without writing to the server.
  const handleResetConfigFile = useCallback(
    async (
      surfaceId: string,
      args: { files: Record<string, string>; activeFileId: string | null; submissionId?: string }
    ) => {
      if (draftConflictsRef.current[surfaceId]) {
        handleDraftChange(surfaceId, { draftFiles: args.files });
        return null;
      }
      const { submissionId, ...rpcArgs } = args;
      return invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('cfg_rst'),
          fn: 'validateConfig',
          args: { ...rpcArgs, action: 'reset' },
        },
        { usesDraft: true }
      );
    },
    [handleDraftChange, invokeSurfaceRpc]
  );

  const handleCommitScenarioStage = useCallback(
    async (
      surfaceId: string,
      args: { stageId: string; choiceId: string; submissionId?: string }
    ) => {
      const { submissionId, ...rpcArgs } = args;
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('scn_sub'),
          fn: 'commitScenarioStage',
          args: rpcArgs,
        },
        { usesDraft: true }
      );
    },
    [invokeSurfaceRpc]
  );

  const handleResetScenarioWalkthrough = useCallback(
    async (surfaceId: string, submissionId?: string) => {
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: submissionId ?? makeClientId('scn_rst'),
          fn: 'commitScenarioStage',
          args: { action: 'reset' },
        },
        { usesDraft: true }
      );
    },
    [invokeSurfaceRpc]
  );

  const handleOpenCitation = useCallback((index: number, pill: HTMLElement, excerpt?: string) => {
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current !== pill && card?.matches(':popover-open')) {
      card.hidePopover();
    }
    citationPillRef.current = pill;
    setActiveDirectCitation(null);
    setActiveCitationIndex(index);
    setActiveCitationExcerpt(excerpt);
  }, []);

  const handleOpenStepSource = useCallback((source: CitationRecord, pill: HTMLElement) => {
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current !== pill && card?.matches(':popover-open')) {
      card.hidePopover();
    }
    citationPillRef.current = pill;
    setActiveDirectCitation(source);
    setActiveCitationIndex(null);
    setActiveCitationExcerpt(undefined);
  }, []);

  const executeTutorTurn = useCallback(
    async (params: {
      userText?: string;
      /** The learner typed `userText`, so it goes back in the composer if the server refuses it. */
      typed?: boolean;
      logicalTurnId: string;
      retry: boolean;
      existingUserMessage?: UIMessage | null;
      anchorSeq?: number;
      beatId?: string | null;
      beatIndex?: number | null;
      lessonView?: LessonViewMode | null;
      quizQuestionIndex?: number | null;
      showAnotherWay?: boolean;
      submissionId?: string;
      widgetEvent?: WidgetActionEvent;
    }) => {
      if (!sessionId || activeTurnRef.current) return;

      const curState = stateRef.current;
      const curBeatIdx =
        typeof params.beatIndex === 'number'
          ? params.beatIndex
          : (curState.progress?.currentBeatIndex ?? 0);
      const curBeatId = params.beatId ?? curState.beats[curBeatIdx]?.beatId ?? null;
      const curLessonView = params.lessonView ?? curState.lessonView;
      const curQuizIdx =
        typeof params.quizQuestionIndex === 'number'
          ? params.quizQuestionIndex
          : curState.quizQuestionIndex;

      setTurnError(null);
      setTurnSignedOut(false);
      setStatusNotice(null);
      setLocalInterruptedTurn(null);
      setStreamingAssistantText('');
      setIsStreaming(true);
      if (!params.retry) {
        setRetryDismissed(true);
        setIncompleteTurn(null);
      } else {
        setRetryDismissed(false);
        setIncompleteTurn(null);
      }

      clearStillWorkingTimer();
      stillWorkingTimerRef.current = setTimeout(() => {
        setStillWorking(true);
      }, stillWorkingDelayMs);

      const controller = new AbortController();
      activeAbortRef.current = controller;
      const activeTurn: ActiveTurn = {
        logicalTurnId: params.logicalTurnId,
      };
      activeTurnRef.current = activeTurn;

      const { messages: messagesBefore, incompleteTurn: incompleteBefore } = curState;
      const draftSeqAtSend = composerDraftWriteSeqRef.current;

      // Sending a new message re-engages bottom auto-scroll as today (#147)
      isTutorPinnedToBottomRef.current = true;
      setIsTutorScrolledUp(false);
      setHasUnseenTutorBelow(false);
      pendingAutoViewScrollRef.current = {
        logicalTurnId: params.logicalTurnId,
        originBeatIndex: curBeatIdx,
        originBeatId: curBeatId,
        cancelled: false,
        targetSurfaceId: null,
      };

      let anchorSeq =
        typeof params.anchorSeq === 'number' && params.anchorSeq > 0
          ? params.anchorSeq
          : getMaxKnownMessageSeq(curState.messages, curState.messageSeqs) + 1;

      const userMsgForTurn: UIMessage | null =
        params.existingUserMessage ??
        (!params.retry && params.userText
          ? {
              id: makeClientId('usr'),
              role: 'user',
              parts: [{ type: 'text', text: params.userText }],
            }
          : null);
      const userTextForMatch =
        params.userText ??
        (userMsgForTurn ? getMessagePlainText(userMsgForTurn) : undefined);

      setLiveTurn({
        logicalTurnId: params.logicalTurnId,
        userMessage: userMsgForTurn,
        assistantText: '',
        anchorSeq,
        newView: null,
      });

      const projections = buildSurfaceProjections(
        curState.surfaces,
        curState.dirtyDraftOverlay
      );

      let reply = '';
      let createdNewView: DataNewViewPayload | null = null;
      let turnStatus: DataTurnStatusPayload | null = null;
      let saved = false;
      let stopped = false;
      let refused = false;
      let failure: string | null = null;
      let refresh = true;
      let preHeaderSilenceTimer: ReturnType<typeof setTimeout> | null = null;

      const clearTypedDraftIfUnchanged = () => {
        if (
          params.typed &&
          draftSeqAtSend === composerDraftWriteSeqRef.current &&
          stateRef.current.learnerId
        ) {
          clearComposerDraft(makeLessonComposerDraftKey(stateRef.current.learnerId, lessonId));
        }
      };

      try {
        preHeaderSilenceTimer = setTimeout(() => {
          if (!activeTurn.stoppedByLearner) {
            controller.abort('pre_header_silence');
          }
        }, DEFAULT_TUTOR_SILENCE_TIMEOUT_MS);

        const res = await fetch('/api/tutor', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            sessionId,
            logicalTurnId: params.logicalTurnId,
            retry: params.retry,
            beatIndex: curBeatIdx,
            ...(curBeatId ? { beatId: curBeatId } : {}),
            lessonView: curLessonView === 'quiz' ? 'quiz' : 'step',
            quizQuestionIndex: curQuizIdx,
            ...(params.showAnotherWay ? { showAnotherWay: true } : {}),
            ...(params.submissionId ? { submissionId: params.submissionId } : {}),
            ...(params.widgetEvent ? { widgetEvent: params.widgetEvent } : {}),
            ...(projections.length > 0 ? { surfaceProjections: projections } : {}),
            ...(initialExam ? { exam: initialExam } : {}),
            messages: userMsgForTurn ? [userMsgForTurn] : [],
          }),
        });
        if (preHeaderSilenceTimer) {
          clearTimeout(preHeaderSilenceTimer);
          preHeaderSilenceTimer = null;
        }

        const serverTurnId = res.headers.get('X-Introspect-Turn-Id');
        if (serverTurnId) {
          activeTurn.turnId = serverTurnId;
        }
        const serverAnchorHeader = Number(res.headers.get('X-Introspect-Anchor-Seq'));
        if (Number.isInteger(serverAnchorHeader) && serverAnchorHeader > 0) {
          anchorSeq = serverAnchorHeader;
          setLiveTurn((prev) => (prev ? { ...prev, anchorSeq: serverAnchorHeader } : prev));
        }
        applyTutorUsage(readTutorUsageHeaders(res.headers));

        if (res.status === 204) {
          clearTypedDraftIfUnchanged();
          stopped = Boolean(activeTurn.stoppedByLearner);
        } else if (res.status === 401) {
          handlePrepareSignIn();
          setTurnSignedOut(true);
          refused = true;
          refresh = false;
        } else if (!res.ok) {
          const errJson = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const lockInfo = res.status === 403 ? extractAssessmentLockFrom403(errJson) : null;
          const notice =
            res.status === 429 || res.status === 503 ? extractDegradationNotice(errJson) : null;
          if (errJson?.code === 'TURN_FENCED') {
            clearTypedDraftIfUnchanged();
            stopped = true;
          } else if (lockInfo) {
            setAssessmentLock(lockInfo);
            wasLockedRef.current = true;
            refused = true;
            refresh = false;
          } else if (
            isGuestMessageLimitPayload(errJson) ||
            notice?.mode === 'guest_limit_reached'
          ) {
            setGuestMode(true);
            setGuestMessagesUsed((prev) => Math.max(prev, guestMessageLimit));
            setDegradationNotice(null);
            refused = true;
            refresh = false;
          } else if (notice) {
            setDegradationNotice(notice);
            refused = true;
            refresh = false;
          } else if (res.status >= 400 && res.status < 500) {
            failure = describeRequestError(
              errJson,
              "The Tutor couldn't reply. Try again.",
              res.status
            );
            refused = true;
            refresh = false;
          } else {
            failure = describeRequestError(
              errJson,
              TUTOR_REPLY_INTERRUPTED_MESSAGE,
              res.status
            );
          }
        } else {
          clearTypedDraftIfUnchanged();
          setDegradationNotice(null);
          if ((res.headers.get('content-type') ?? '').includes('application/json')) {
            saved = true;
          } else if (res.body) {
            // A widget that can't be built shows only the Tutor's plain explanation (#66)
            const result = await readTutorStream(
              res.body,
              {
                onText: (replySoFar) => {
                  reply = replySoFar;
                  setStreamingAssistantText(replySoFar);
                  setLiveTurn((prev) => (prev ? { ...prev, assistantText: replySoFar } : prev));
                },
                onCitations: (incoming) => setCitations((prev) => mergeCitations(prev, incoming)),
                onSurface: (payload) =>
                  setSurfaces((prev) => applyDataA2uiToSurfaces(prev, payload)),
                onNewView: (payload) => {
                  createdNewView = payload;
                  setLiveTurn((prev) => (prev ? { ...prev, newView: payload } : prev));
                  const guard = pendingAutoViewScrollRef.current;
                  if (guard && guard.logicalTurnId === params.logicalTurnId && !guard.cancelled) {
                    guard.targetSurfaceId = payload.surfaceId;
                    setViewScrollTriggerSeq((n) => n + 1);
                  }
                },
              },
              { silenceTimeoutMs: DEFAULT_TUTOR_SILENCE_TIMEOUT_MS }
            );
            turnStatus = result.turnStatus;
            saved = turnStatus !== null;
            if (result.errorText?.includes('GUEST_MESSAGE_LIMIT_REACHED')) {
              setGuestMode(true);
              setGuestMessagesUsed((prev) => Math.max(prev, guestMessageLimit));
              setDegradationNotice(null);
              failure = null;
              refused = true;
              refresh = false;
            } else {
              failure = result.errorText ?? (saved ? null : TUTOR_REPLY_INTERRUPTED_MESSAGE);
            }
          } else {
            failure = TUTOR_REPLY_INTERRUPTED_MESSAGE;
          }
        }
      } catch (err) {
        if (err instanceof TutorStreamSilenceError) {
          controller.abort('stream_silence');
        }
        failure = TUTOR_REPLY_INTERRUPTED_MESSAGE;
      } finally {
        if (preHeaderSilenceTimer) {
          clearTimeout(preHeaderSilenceTimer);
          preHeaderSilenceTimer = null;
        }
      }

      if (!isMountedRef.current) {
        clearStillWorkingTimer();
        activeAbortRef.current = null;
        activeTurnRef.current = null;
        return;
      }

      try {
        if (activeTurn.stoppedByLearner && !saved) stopped = true;
        await activeTurn.stopRequest;

        if (
          turnStatus &&
          (turnStatus.status === 'incomplete_length' || turnStatus.status === 'incomplete_empty')
        ) {
          setIncompleteTurn({
            logicalTurnId: turnStatus.logicalTurnId,
            submissionId: params.submissionId,
            showAnotherWay: params.showAnotherWay,
            status: turnStatus.status,
          });
        }

        if (refused) {
          if (params.typed && params.userText) {
            setComposerInput((prev) => (prev.trim().length > 0 ? prev : params.userText!));
          }
          if (params.retry && incompleteBefore) {
            setIncompleteTurn(incompleteBefore);
          }
          if (failure) setTurnError(failure);
          return;
        }

        const session = refresh
          ? await fetchSession(true, {
              preserveLocalView: true,
              timeoutMs: saved ? undefined : 3_500,
              suppressRefreshError: stopped,
            })
          : 'failed';

        if (stopped) {
          const serverHasStoppedTurn =
            typeof session === 'object' &&
            ((userTextForMatch &&
              learnerMessageWasSaved(messagesBefore, session.messages ?? [], userTextForMatch)) ||
              (session.unfinishedTurns ?? []).some(
                (t) => t.logicalTurnId === params.logicalTurnId
              ));
          if (!serverHasStoppedTurn) {
            if (userMsgForTurn) {
              setLocalInterruptedTurn({
                logicalTurnId: params.logicalTurnId,
                userMessage: userMsgForTurn,
                partialAssistantText: reply,
                anchorSeq,
                kind: reply.trim().length > 0 ? 'stopped_partial' : 'stopped_early',
                showAnotherWay: params.showAnotherWay,
                submissionId: params.submissionId,
                beatId: curBeatId,
                beatIndex: curBeatIdx,
                lessonView: curLessonView,
                quizQuestionIndex: curQuizIdx,
                widgetEvent: params.widgetEvent,
              });
              setRetryDismissed(false);
            } else {
              setStatusNotice(
                reply.trim().length > 0 ? 'Stopped' : 'Stopped before the reply began.'
              );
            }
          }
          return;
        }

        if (saved) {
          if (session === 'failed') {
            const assistantParts: UIMessage['parts'] = [
              ...(reply ? [{ type: 'text' as const, text: reply }] : []),
              ...(createdNewView
                ? [
                    {
                      type: 'data-new-view',
                      data: createdNewView,
                    } as unknown as UIMessage['parts'][number],
                  ]
                : []),
            ];
            if (userMsgForTurn) {
              setMessages((prev) => [
                ...prev,
                userMsgForTurn,
                ...(assistantParts.length > 0
                  ? [
                      {
                        id: makeClientId('ast'),
                        role: 'assistant' as const,
                        parts: assistantParts,
                      },
                    ]
                  : []),
              ]);
            } else if (assistantParts.length > 0) {
              setMessages((prev) => [
                ...prev,
                {
                  id: makeClientId('ast'),
                  role: 'assistant',
                  parts: assistantParts,
                },
              ]);
            }
          }
          return;
        }

        // Unconfirmed / interrupted / silent stream: check whether an assessment lock stopped it
        if (!guestMode) {
          const serverStillRunning =
            typeof session === 'object' &&
            session.runningTurn?.logicalTurnId === params.logicalTurnId;
          const serverSavedReply =
            typeof session === 'object' &&
            ((userTextForMatch &&
              learnerMessageWasSaved(messagesBefore, session.messages ?? [], userTextForMatch)) ||
              (params.retry && (session.messages ?? []).length > messagesBefore.length));
          if (!serverStillRunning && !serverSavedReply) {
            try {
              const gateRes = await fetch('/api/assessments/gate-status', {
                cache: 'no-store',
                credentials: 'same-origin',
                signal:
                  typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                    ? AbortSignal.timeout(2_500)
                    : undefined,
              });
              if (gateRes.ok) {
                const gateStatus = (await gateRes.json()) as AssessmentGateStatusDTO;
                if (gateStatus.activeAttempt) {
                  setAssessmentLock(gateStatus.activeAttempt);
                  wasLockedRef.current = true;
                  return;
                }
              }
            } catch {
              // Ignore gate check timeout when server itself is unreachable
            }
          }
        }

        if (typeof session === 'object') {
          // 1. Server already finished and committed the turn
          const completedOnServer =
            (userTextForMatch &&
              learnerMessageWasSaved(messagesBefore, session.messages ?? [], userTextForMatch)) ||
            (params.retry && (session.messages ?? []).length > messagesBefore.length);
          if (completedOnServer) {
            return;
          }

          // 2. Server is STILL generating this reply -> keep "Tutor is thinking…" and poll every 2.5s
          if (session.runningTurn?.logicalTurnId === params.logicalTurnId) {
            if (
              reply.length > (session.runningTurn.partialAssistantText?.length ?? 0)
            ) {
              setRunningTurn({
                ...session.runningTurn,
                partialAssistantText: reply,
                hasVisibleOutput: reply.trim().length > 0,
              });
            }
            return;
          }

          // 3. Server recorded an unfinished turn (failed/stopped-early) -> keep any longer local partial text
          const serverUnfinished = (session.unfinishedTurns ?? []).find(
            (t) => t.logicalTurnId === params.logicalTurnId
          );
          if (serverUnfinished) {
            if (reply.length > (serverUnfinished.partialAssistantText?.length ?? 0)) {
              setUnfinishedTurns((prev) =>
                prev.map((t) =>
                  t.id === serverUnfinished.id ? { ...t, partialAssistantText: reply } : t
                )
              );
            }
            return;
          }

          // 4. Server has an incomplete_length / incomplete_empty banner
          if (
            session.latestIncompleteTurn &&
            (session.latestIncompleteTurn.status === 'incomplete_length' ||
              session.latestIncompleteTurn.status === 'incomplete_empty')
          ) {
            return;
          }
        }

        // 5. Turn never started on server, ended without full text, or server didn't answer:
        //    keep question + any partial text received so far with "The connection was interrupted." + "Try again"
        if (params.retry && incompleteBefore) {
          setIncompleteTurn(incompleteBefore);
          if (failure) setTurnError(failure);
        } else if (userMsgForTurn) {
          setLocalInterruptedTurn({
            logicalTurnId: params.logicalTurnId,
            userMessage: userMsgForTurn,
            partialAssistantText: reply,
            anchorSeq,
            kind: 'interrupted',
            showAnotherWay: params.showAnotherWay,
            submissionId: params.submissionId,
            beatId: curBeatId,
            beatIndex: curBeatIdx,
            lessonView: curLessonView,
            quizQuestionIndex: curQuizIdx,
            widgetEvent: params.widgetEvent,
          });
          setRetryDismissed(false);
        } else if (failure) {
          setTurnError(failure);
        }
      } finally {
        clearStillWorkingTimer();
        activeAbortRef.current = null;
        activeTurnRef.current = null;
        setLiveTurn(null);
        setStreamingAssistantText('');
        setIsStreaming(false);
      }
    },
    [
      sessionId,
      guestMode,
      stillWorkingDelayMs,
      guestMessageLimit,
      clearStillWorkingTimer,
      fetchSession,
      handlePrepareSignIn,
      initialExam,
      extractAssessmentLockFrom403,
      applyTutorUsage,
    ]
  );

  const guestReturnTo =
    lessonView === 'complete' && nextStep?.href ? nextStep.href : `/lessons/${lessonId}`;

  const handleComposerChange = useCallback(
    (nextValue: string) => {
      composerDraftWriteSeqRef.current += 1;
      if (pendingAutoViewScrollRef.current) {
        pendingAutoViewScrollRef.current.cancelled = true;
      }
      setComposerInput(nextValue);
      const lid = stateRef.current.learnerId;
      if (lid) {
        writeComposerDraft(makeLessonComposerDraftKey(lid, lessonId), nextValue);
      }
    },
    [lessonId]
  );

  const handleSendMessage = useCallback(
    (overrideText?: string, extra?: { widgetEvent?: WidgetActionEvent }) => {
      if (!overrideText && sendGuardRef.current.isGuarded()) return;
      const {
        composerInput: curInput,
        tutorBusy: curTutorBusy,
        sessionId: curSessionId,
        assessmentLock: curLock,
        guestTutorLimitReached: curGuestLimit,
      } = stateRef.current;
      const trimmed = (overrideText ?? curInput).trim();
      if (!trimmed || curTutorBusy || !curSessionId || curLock || curGuestLimit) return;
      if (activeTurnRef.current) return;
      if (!isUserMessageWithinLimit(trimmed)) {
        isTutorPinnedToBottomRef.current = true;
        setIsTutorScrolledUp(false);
        setHasUnseenTutorBelow(false);
        setTurnSignedOut(false);
        setTurnError(TUTOR_MESSAGE_TOO_LONG_MESSAGE);
        return;
      }
      exitLookupMode({ commitCurrentBeat: true });
      stopGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
      if (!overrideText) setComposerInput('');
      void executeTutorTurn({
        userText: trimmed,
        typed: !overrideText,
        logicalTurnId: makeClientId('lt'),
        retry: false,
        widgetEvent: extra?.widgetEvent,
      });
    },
    [executeTutorTurn, exitLookupMode]
  );

  const handleSelectStarter = useCallback(
    (prompt: string) => {
      handleSendMessage(prompt);
    },
    [handleSendMessage]
  );

  const handleShowAnotherWay = useCallback(() => {
    const {
      tutorBusy: curTutorBusy,
      sessionId: curSessionId,
      assessmentLock: curLock,
      guestTutorLimitReached: curGuestLimit,
    } = stateRef.current;
    if (curTutorBusy || !curSessionId || curLock || curGuestLimit) return;
    void executeTutorTurn({
      userText: 'Show me another way',
      logicalTurnId: makeClientId('lt'),
      retry: false,
      showAnotherWay: true,
    });
  }, [executeTutorTurn]);

  const handleAskTutorAboutElement = useCallback(
    (prompt: string, context: Record<string, unknown>) => {
      const {
        tutorBusy: curTutorBusy,
        sessionId: curSessionId,
        isDesktop: curIsDesktop,
        guestTutorLimitReached: curGuestLimit,
      } = stateRef.current;
      if (curTutorBusy || !curSessionId || curGuestLimit) return;
      if (!curIsDesktop) {
        openTutorSheet();
      }
      const surfaceId =
        typeof context.surfaceId === 'string' ? context.surfaceId : 'lesson_diagram';
      handleSendMessage(prompt, {
        widgetEvent: {
          name: 'ask_tutor_element',
          surfaceId,
          sourceComponentId: 'root',
          submissionId: makeClientId('ask'),
          context,
        },
      });
    },
    [openTutorSheet, handleSendMessage]
  );

  const handleTriggerCheckpoint = useCallback(
    (event: WidgetActionEvent) => {
      const {
        tutorBusy: curTutorBusy,
        sessionId: curSessionId,
        isDesktop: curIsDesktop,
        guestTutorLimitReached: curGuestLimit,
      } = stateRef.current;
      if (curTutorBusy || !curSessionId || curGuestLimit) return;
      if (!curIsDesktop) {
        openTutorSheet();
      }
      const promptText =
        typeof event.context.prompt === 'string'
          ? event.context.prompt
          : `Review my progress on ${event.surfaceId} (${event.name}).`;
      handleSendMessage(promptText, {
        // The id stays inside the event: sending it on its own would make a second click a 409
        widgetEvent: event,
      });
    },
    [openTutorSheet, handleSendMessage]
  );

  const handleContinueInChat = useCallback(() => {
    if (!stateRef.current.isDesktop) openTutorSheet();
  }, [openTutorSheet]);

  /** Stops the reply in progress, if any. Resolves once the server has answered. */
  const stopRunningReply = useCallback(async (): Promise<boolean> => {
    const { sessionId: sid, runningTurn: serverTurn } = stateRef.current;
    const activeTurn = activeTurnRef.current;
    const target =
      activeTurn ??
      (serverTurn && { logicalTurnId: serverTurn.logicalTurnId, turnId: serverTurn.id });
    if (!sid || !target) return false;
    clearStillWorkingTimer();

    if (activeTurn) {
      activeTurn.stoppedByLearner = true;
    }

    const stopRequest = fetch('/api/tutor/stop', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: sid,
        logicalTurnId: target.logicalTurnId,
        turnId: target.turnId,
      }),
    })
      .then((res) => {
        if (res.status === 401) {
          handlePrepareSignIn();
          setTurnSignedOut(true);
        }
      })
      .catch(() => {});
    if (activeTurn) {
      activeTurn.stopRequest = stopRequest;
      activeAbortRef.current?.abort();
    }
    await stopRequest;
    return true;
  }, [clearStillWorkingTimer, handlePrepareSignIn]);

  const handleStopTurn = async () => {
    if (stopGuardRef.current.isGuarded()) return;
    sendGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    const startedHere = activeTurnRef.current !== null;
    // A turn started here finishes its own cleanup in executeTutorTurn
    if (!(await stopRunningReply()) || startedHere) return;
    await fetchSession(true, { preserveLocalView: true });
  };

  const handleRetryIncomplete = () => {
    if (!incompleteTurn || tutorBusy || !sessionId) return;
    void executeTutorTurn({
      logicalTurnId: incompleteTurn.logicalTurnId,
      submissionId: incompleteTurn.submissionId,
      showAnotherWay: incompleteTurn.showAnotherWay,
      retry: true,
    });
  };

  const handleTryAgainTurn = useCallback(
    (turn: TurnSummaryDTO) => {
      if (stateRef.current.tutorBusy || !stateRef.current.sessionId || stateRef.current.assessmentLock) {
        return;
      }
      const promptText = turn.userMessage ? getMessagePlainText(turn.userMessage) : undefined;
      void executeTutorTurn({
        userText: promptText,
        existingUserMessage: turn.userMessage ?? null,
        logicalTurnId: turn.logicalTurnId,
        retry: true,
        anchorSeq: turn.anchorSeq ?? undefined,
        showAnotherWay: Boolean(turn.showAnotherWay),
        submissionId: turn.submissionId ?? undefined,
        beatId: turn.beatId ?? null,
        beatIndex: turn.beatIndex ?? null,
        lessonView: turn.lessonView ?? null,
      });
    },
    [executeTutorTurn]
  );

  const handleTryAgainLocal = useCallback(
    (local: LocalInterruptedTurnState) => {
      if (stateRef.current.tutorBusy || !stateRef.current.sessionId || stateRef.current.assessmentLock) {
        return;
      }
      const promptText = getMessagePlainText(local.userMessage);
      void executeTutorTurn({
        userText: promptText,
        existingUserMessage: local.userMessage,
        logicalTurnId: local.logicalTurnId,
        retry: true,
        anchorSeq: local.anchorSeq,
        showAnotherWay: local.showAnotherWay,
        submissionId: local.submissionId,
        beatId: local.beatId ?? null,
        beatIndex: local.beatIndex ?? null,
        lessonView: local.lessonView ?? null,
        quizQuestionIndex: local.quizQuestionIndex ?? null,
        widgetEvent: local.widgetEvent,
      });
    },
    [executeTutorTurn]
  );

  // Shared part of a successful step or quiz change (never stops a running Tutor reply, #146)
  const applyNavigation = useCallback(
    (
      body: {
        surfaces?: PersistedSurfaceDTO[];
        stepSources?: CitationRecord[];
        widgetErrors?: StepWidgetLoadErrorDTO[];
        pinnedContentReleaseId?: string;
      } | null
    ) => {
      navigationEpochRef.current += 1;
      removeLinkedStepFromAddress();
      const { sessionId: sid, learnerId: lid, pinnedReleaseId: releaseId } = stateRef.current;
      if (Array.isArray(body?.surfaces)) {
        applyServerSurfaces(body.surfaces, body.widgetErrors ?? [], {
          learnerId: lid,
          sessionId: sid,
        });
      } else if (body?.widgetErrors !== undefined) {
        setWidgetErrors(body.widgetErrors);
      }
      if (body && 'stepSources' in body && body.stepSources !== undefined) {
        setStepSources(body.stepSources);
      }
      const nextReleaseId = body?.pinnedContentReleaseId || releaseId;
      setPinnedReleaseId(nextReleaseId);
      if (nextReleaseId !== releaseId) void fetchSession(true, { preserveLocalView: true });
    },
    [applyServerSurfaces, fetchSession, removeLinkedStepFromAddress]
  );

  const applyLocalReadOnlyStep = useCallback(
    (targetBeatIndex: number, options?: { skipHeadingFocus?: boolean }) => {
      if (pendingAutoViewScrollRef.current) {
        pendingAutoViewScrollRef.current.cancelled = true;
      }
      const safeTotal = Math.max(1, beats.length);
      const clamped = Math.max(0, Math.min(targetBeatIndex, safeTotal - 1));
      navigationEpochRef.current += 1;
      setProgressError(null);
      setLessonView('step');
      setProgress((prev) => {
        if (prev) {
          return { ...prev, currentBeatIndex: clamped };
        }
        return {
          learnerId: stateRef.current.learnerId,
          lessonId,
          status: 'in_progress',
          currentBeatIndex: clamped,
          totalBeats: safeTotal,
          completedBeats: [],
          completedAt: null,
          updatedAt: new Date().toISOString(),
        };
      });
      if (!options?.skipHeadingFocus) {
        pendingManualViewScrollRef.current = null;
        pendingHeadingFocusRef.current = true;
        setFocusRequestSeq((n) => n + 1);
      }
    },
    [beats.length, lessonId]
  );

  const beginBottomBarBusy = useCallback((armCooldown = true) => {
    navInFlightRef.current = true;
    if (armCooldown) {
      bottomBarGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    }
    if (busyGreyTimerRef.current) clearTimeout(busyGreyTimerRef.current);
    // Buttons that turn grey today do so only if navigation takes more than 300 ms (#151).
    busyGreyTimerRef.current = setTimeout(() => {
      busyGreyTimerRef.current = null;
      if (navInFlightRef.current && isMountedRef.current) {
        setProgressBusy(true);
      }
    }, BUSY_GREY_DELAY_MS);
  }, []);

  const endBottomBarBusy = useCallback((clearCooldown = false) => {
    navInFlightRef.current = false;
    if (busyGreyTimerRef.current) {
      clearTimeout(busyGreyTimerRef.current);
      busyGreyTimerRef.current = null;
    }
    setProgressBusy(false);
    if (clearCooldown) {
      bottomBarGuardRef.current.clear();
    }
  }, []);

  const runStepNavigationAction = useCallback(
    async (
      payload:
        | { action: 'go_to_beat'; beatIndex: number }
        | { action: 'advance_beat'; beatIndex: number },
      options?: { skipHeadingFocus?: boolean; ignoreCooldown?: boolean; skipArmCooldown?: boolean }
    ) => {
      if (navInFlightRef.current) return;
      if (!options?.ignoreCooldown && bottomBarGuardRef.current.isGuarded()) return;
      const safeTotal = Math.max(1, beats.length);
      if (payload.beatIndex < 0 || payload.beatIndex >= safeTotal) return;
      const targetBeatIndex =
        payload.action === 'advance_beat'
          ? Math.min(safeTotal - 1, payload.beatIndex + 1)
          : payload.beatIndex;
      if (pendingAutoViewScrollRef.current) {
        pendingAutoViewScrollRef.current.cancelled = true;
      }
      if (!options?.skipHeadingFocus) {
        pendingManualViewScrollRef.current = null;
      }
      if (
        payload.action === 'go_to_beat' &&
        lessonView === 'step' &&
        targetBeatIndex === (progress?.currentBeatIndex ?? 0)
      ) {
        if (!options?.skipHeadingFocus) {
          pendingHeadingFocusRef.current = true;
          setFocusRequestSeq((n) => n + 1);
        }
        return;
      }
      // Keep the lesson genuinely readable while an assessment lock is active without firing 403 mutations
      if (stateRef.current.assessmentLock) {
        if (!options?.skipArmCooldown) {
          bottomBarGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
        }
        applyLocalReadOnlyStep(targetBeatIndex, options);
        return;
      }
      if (!sessionId) return;
      exitLookupMode({ commitCurrentBeat: false });
      beginBottomBarBusy(!options?.skipArmCooldown);
      setProgressError(null);
      setProgressSignedOut(false);
      let failed = false;
      try {
        let res: Response;
        try {
          res = await fetch('/api/lesson/progress', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId,
              ...payload,
              ...(initialExam ? { exam: initialExam } : {}),
            }),
          });
        } catch {
          throw new LessonActionError('no_answer');
        }
        if (res.status === 401) {
          handlePrepareSignIn();
          throw new LessonActionError('signed_out', undefined, 401);
        }
        const body = (await res.json().catch(() => null)) as
          | ({
              progress?: LessonProgressDTO;
              lessonView?: LessonViewMode;
              quizQuestionIndex?: number;
              pinnedContentReleaseId?: string;
              surfaces?: PersistedSurfaceDTO[];
              messages?: UIMessage[];
              messageSeqs?: Record<string, number>;
              messageStatuses?: Record<string, StoredMessageStatus>;
              widgetErrors?: StepWidgetLoadErrorDTO[];
              error?: string;
            } & Record<string, unknown>)
          | null;
        if (res.status === 403) {
          const lockInfo = extractAssessmentLockFrom403(body);
          if (lockInfo) {
            setAssessmentLock(lockInfo);
            wasLockedRef.current = true;
            applyLocalReadOnlyStep(targetBeatIndex, options);
            return;
          }
        }
        if (!res.ok) {
          if (body === null && res.status >= 500) {
            throw new LessonActionError('no_answer');
          }
          throw new LessonActionError(
            'server_error',
            describeRequestError(body, "We couldn't change the step. Try again.", res.status),
            res.status
          );
        }
        applyNavigation(body);
        if (body?.progress) {
          serverBeatIndexRef.current = body.progress.currentBeatIndex;
          setProgress(body.progress);
        }
        setLessonView(body?.lessonView ?? 'step');
        if (typeof body?.quizQuestionIndex === 'number') {
          setQuizQuestionIndex(body.quizQuestionIndex);
        }
        if (Array.isArray(body?.messages)) {
          setMessages(body.messages);
        }
        if (body?.messageSeqs) {
          setMessageSeqs(body.messageSeqs);
        }
        if (body?.messageStatuses) {
          setMessageStatuses(body.messageStatuses);
        }
        if (!options?.skipHeadingFocus) {
          pendingHeadingFocusRef.current = true;
          setFocusRequestSeq((n) => n + 1);
        } else {
          setViewScrollTriggerSeq((n) => n + 1);
        }
      } catch (err) {
        failed = true;
        const normalized = normalizeLessonActionError(err);
        if (normalized.kind === 'signed_out') {
          setProgressSignedOut(true);
          setProgressError(null);
        } else {
          setProgressSignedOut(false);
          setProgressError(
            normalized.kind === 'no_answer' ? LESSON_NO_ANSWER_MESSAGE : normalized.message
          );
        }
        if (
          typeof document !== 'undefined' &&
          (!document.activeElement || document.activeElement === document.body)
        ) {
          const fallbackTarget =
            lessonView === 'quiz' && quizQuestions.length > 0
              ? quizProgressRef.current ?? quizHeadingRef.current
              : lessonView === 'complete'
                ? endHeadingRef.current
                : stepHeadingRef.current;
          fallbackTarget?.focus({ preventScroll: true });
        }
      } finally {
        endBottomBarBusy(failed);
      }
    },
    [
      sessionId,
      beats.length,
      lessonView,
      quizQuestions.length,
      progress?.currentBeatIndex,
      beginBottomBarBusy,
      endBottomBarBusy,
      handlePrepareSignIn,
      initialExam,
      applyLocalReadOnlyStep,
      extractAssessmentLockFrom403,
      applyNavigation,
      exitLookupMode,
    ]
  );

  const handleGoToStep = useCallback(
    (targetBeatIndex: number) =>
      runStepNavigationAction({ action: 'go_to_beat', beatIndex: targetBeatIndex }),
    [runStepNavigationAction]
  );

  const handleGoToStepOutsideBar = useCallback(
    (targetBeatIndex: number) =>
      runStepNavigationAction(
        { action: 'go_to_beat', beatIndex: targetBeatIndex },
        { ignoreCooldown: true, skipArmCooldown: true }
      ),
    [runStepNavigationAction]
  );

  const handleAdvanceStep = useCallback(
    (fromBeatIndex: number) => {
      const safeTotal = Math.max(1, beats.length);
      if (fromBeatIndex !== serverBeatIndexRef.current) {
        return runStepNavigationAction({
          action: 'go_to_beat',
          beatIndex: Math.min(safeTotal - 1, fromBeatIndex + 1),
        });
      }
      return runStepNavigationAction({ action: 'advance_beat', beatIndex: fromBeatIndex });
    },
    [beats.length, runStepNavigationAction]
  );

  const handleAdvanceFixStep = useCallback(async () => {
    if (
      !activeFixRound ||
      fixAdvanceInFlightRef.current ||
      bottomBarGuardRef.current.isGuarded() ||
      stateRef.current.assessmentLock
    ) {
      return;
    }

    bottomBarGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    fixAdvanceInFlightRef.current = true;
    setFixAdvanceBusy(true);
    setProgressError(null);
    setProgressSignedOut(false);

    try {
      const res = await fetch(
        `/api/fix-rounds/${encodeURIComponent(activeFixRound.roundId)}/advance`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedStepIndex: activeFixRound.currentIndex }),
        }
      );

      if (!isMountedRef.current) return;

      if (res.status === 401) {
        handlePrepareSignIn();
        setProgressSignedOut(true);
        setProgressError(null);
        fixAdvanceInFlightRef.current = false;
        setFixAdvanceBusy(false);
        bottomBarGuardRef.current.clear();
        return;
      }

      const body = (await res.json().catch(() => null)) as
        | {
            completed?: boolean;
            nextHref?: string;
            nextStep?: ActiveFixRoundDTO['currentStep'] | null;
            fixRound?: ActiveFixRoundDTO | null;
            error?: string;
            message?: string;
          }
        | null;

      if (!isMountedRef.current) return;

      if (res.status === 409 && body?.error === 'ROUND_STOPPED') {
        setActiveFixRound(null);
        fixAdvanceInFlightRef.current = false;
        setFixAdvanceBusy(false);
        return;
      }

      if (!res.ok || !body) {
        setProgressError(
          describeRequestError(
            body,
            "We couldn't move to the next fix step. Try again.",
            res.status
          )
        );
        fixAdvanceInFlightRef.current = false;
        setFixAdvanceBusy(false);
        bottomBarGuardRef.current.clear();
        return;
      }

      if (body.completed) {
        setActiveFixRound(null);
        if (typeof body.nextHref === 'string' && body.nextHref.length > 0) {
          router.push(body.nextHref);
        } else {
          fixAdvanceInFlightRef.current = false;
          setFixAdvanceBusy(false);
        }
        return;
      }

      if (body.nextStep && body.nextStep.lessonId === lessonId) {
        const targetIdx = stateRef.current.beats.findIndex(
          (b) => b.beatId === body.nextStep!.beatId
        );
        setActiveFixRound(body.fixRound ?? null);
        if (targetIdx >= 0) {
          fixAdvanceInFlightRef.current = false;
          setFixAdvanceBusy(false);
          void handleGoToStepOutsideBar(targetIdx);
        } else if (typeof body.nextHref === 'string' && body.nextHref.length > 0) {
          router.push(body.nextHref);
        } else {
          fixAdvanceInFlightRef.current = false;
          setFixAdvanceBusy(false);
        }
        return;
      }

      if (typeof body.nextHref === 'string' && body.nextHref.length > 0) {
        router.push(body.nextHref);
      } else {
        setActiveFixRound(body.fixRound ?? null);
        fixAdvanceInFlightRef.current = false;
        setFixAdvanceBusy(false);
      }
    } catch {
      if (!isMountedRef.current) return;
      setProgressSignedOut(false);
      setProgressError(LESSON_NO_ANSWER_MESSAGE);
      fixAdvanceInFlightRef.current = false;
      setFixAdvanceBusy(false);
      bottomBarGuardRef.current.clear();
    }
  }, [activeFixRound, lessonId, router, handlePrepareSignIn, handleGoToStepOutsideBar]);

  const runQuizProgressAction = useCallback(
    async (
      payload:
        | { action: 'start_quiz'; questionIndex?: number }
        | { action: 'go_to_quiz_question'; questionIndex: number }
        | { action: 'complete_lesson' }
        | { action: 'retake_quiz' },
      options?: { ignoreCooldown?: boolean; skipArmCooldown?: boolean }
    ) => {
      if (
        !sessionId ||
        navInFlightRef.current ||
        (!options?.ignoreCooldown && bottomBarGuardRef.current.isGuarded()) ||
        stateRef.current.assessmentLock
      ) {
        return;
      }
      if (pendingAutoViewScrollRef.current) {
        pendingAutoViewScrollRef.current.cancelled = true;
      }
      pendingManualViewScrollRef.current = null;
      exitLookupMode({ commitCurrentBeat: false });
      beginBottomBarBusy(!options?.skipArmCooldown);
      setProgressError(null);
      setProgressSignedOut(false);

      if (payload.action === 'retake_quiz') {
        for (const { surfaceId } of quizQuestions) {
          clearDraft(surfaceId);
          delete draftBaseStateRef.current[surfaceId];
        }
      }

      let failed = false;
      try {
        let res: Response;
        try {
          res = await fetch('/api/lesson/progress', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId,
              ...payload,
              ...(initialExam ? { exam: initialExam } : {}),
            }),
          });
        } catch {
          throw new LessonActionError('no_answer');
        }
        if (res.status === 401) {
          handlePrepareSignIn();
          throw new LessonActionError('signed_out', undefined, 401);
        }
        const body = (await res.json().catch(() => null)) as
          | ({
              progress?: LessonProgressDTO;
              lessonView?: LessonViewMode;
              quizQuestionIndex?: number;
              pinnedContentReleaseId?: string;
              quizQuestions?: LessonQuizQuestionMetaDTO[];
              nextStep?: LessonNextStepDTO | null;
              surfaces?: PersistedSurfaceDTO[];
              widgetErrors?: StepWidgetLoadErrorDTO[];
              error?: string;
            } & Record<string, unknown>)
          | null;

        if (res.status === 403) {
          const lockInfo = extractAssessmentLockFrom403(body);
          if (lockInfo) {
            setAssessmentLock(lockInfo);
            wasLockedRef.current = true;
            return;
          }
        }
        if (!res.ok) {
          if (body === null && res.status >= 500) {
            throw new LessonActionError('no_answer');
          }
          throw new LessonActionError(
            'server_error',
            describeRequestError(body, "We couldn't update the quiz. Try again.", res.status),
            res.status
          );
        }
        applyNavigation(body);
        if (body?.progress) {
          serverBeatIndexRef.current = body.progress.currentBeatIndex;
          setProgress(body.progress);
        }
        if (body?.lessonView) setLessonView(body.lessonView);
        if (typeof body?.quizQuestionIndex === 'number') {
          setQuizQuestionIndex(body.quizQuestionIndex);
        }
        if (Array.isArray(body?.quizQuestions)) setQuizQuestions(body.quizQuestions);
        if (body?.nextStep !== undefined) setNextStep(body.nextStep);
        if (payload.action === 'retake_quiz') {
          setQuizRetakeEpoch((n) => n + 1);
        }
        pendingHeadingFocusRef.current = true;
        setFocusRequestSeq((n) => n + 1);
      } catch (err) {
        failed = true;
        const normalized = normalizeLessonActionError(err);
        if (normalized.kind === 'signed_out') {
          setProgressSignedOut(true);
          setProgressError(null);
        } else {
          setProgressSignedOut(false);
          setProgressError(
            normalized.kind === 'no_answer' ? LESSON_NO_ANSWER_MESSAGE : normalized.message
          );
        }
      } finally {
        endBottomBarBusy(failed);
      }
    },
    [
      sessionId,
      quizQuestions,
      beginBottomBarBusy,
      endBottomBarBusy,
      handlePrepareSignIn,
      initialExam,
      extractAssessmentLockFrom403,
      applyNavigation,
      clearDraft,
      exitLookupMode,
    ]
  );

  const handleStartQuiz = useCallback(() => {
    void runQuizProgressAction({ action: 'start_quiz' });
  }, [runQuizProgressAction]);

  const handleSelectQuizQuestion = useCallback(
    (index: number) => {
      void runQuizProgressAction({ action: 'go_to_quiz_question', questionIndex: index });
    },
    [runQuizProgressAction]
  );

  const handleCompleteLesson = useCallback(() => {
    void runQuizProgressAction({ action: 'complete_lesson' });
  }, [runQuizProgressAction]);

  const handleRetakeQuiz = useCallback(() => {
    void runQuizProgressAction(
      { action: 'retake_quiz' },
      { ignoreCooldown: true, skipArmCooldown: true }
    );
  }, [runQuizProgressAction]);

  const currentBeatIndex = progress?.currentBeatIndex ?? 0;
  const totalBeats = progress?.totalBeats ?? Math.max(1, beats.length);
  const currentBeat = beats[currentBeatIndex] ?? beats[0];
  const currentBeatId = currentBeat?.beatId ?? null;
  currentBeatIdRef.current = currentBeatId;
  const isCurrentFixStep = Boolean(
    activeFixRound &&
      lessonView === 'step' &&
      currentBeat &&
      activeFixRound.currentStep.lessonId === lessonId &&
      activeFixRound.currentStep.beatId === currentBeat.beatId
  );
  const fixStepAction: LessonFixStepAction | null =
    isCurrentFixStep && activeFixRound
      ? {
          label: formatNextFixButtonLabel(
            activeFixRound.currentIndex,
            activeFixRound.totalSteps
          ),
          isLastFix: activeFixRound.currentIndex >= activeFixRound.totalSteps - 1,
          busy: fixAdvanceBusy,
          onAdvance: () => void handleAdvanceFixStep(),
        }
      : null;
  const beatOrder = useMemo(() => beats.map((b) => b.beatId), [beats]);

  const firstBeatIdBySurfaceId = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const beat of beats) {
      for (const aid of beat.assetIds) {
        const stageId = makeStageSurfaceId(aid);
        if (!(stageId in map)) {
          map[stageId] = beat.beatId;
        }
      }
    }
    return map;
  }, [beats]);

  const currentSignInHref = useMemo(() => {
    const returnTo =
      lessonView === 'quiz'
        ? buildLessonReturnTo(lessonId, {
            initialBeatId: null,
            initialStepNumber: null,
            initialView: 'quiz',
            initialQuizQuestionNumber: quizQuestionIndex + 1,
          })
        : lessonView === 'complete'
          ? buildLessonReturnTo(lessonId, {
              initialBeatId: null,
              initialStepNumber: null,
              initialView: 'complete',
              initialQuizQuestionNumber: null,
            })
          : buildLessonReturnTo(lessonId, {
              initialBeatId: currentBeatId,
              initialStepNumber: currentBeatIndex + 1,
            });
    return `/sign-in?returnTo=${encodeURIComponent(returnTo)}`;
  }, [lessonId, lessonView, quizQuestionIndex, currentBeatId, currentBeatIndex]);

  const widgetCallbacks = useMemo<WidgetCallbacksValue>(
    () => ({
      onDraftChange: handleDraftChange,
      onRunSimulation: handleRunSimulation,
      onStepSimulation: handleStepSimulation,
      onLabAction: handleLabAction,
      onSubmitConceptCheck: handleSubmitConceptCheck,
      onRevealConceptAnswer: handleRevealConceptAnswer,
      onValidateConfig: handleValidateConfig,
      onResetConfigFile: handleResetConfigFile,
      activeBeatId: currentBeatId,
      onCommitScenarioStage: handleCommitScenarioStage,
      onResetScenarioWalkthrough: handleResetScenarioWalkthrough,
      onRefreshSurfaceState: handleRefreshSurfaceState,
      onClearSurfaceDraft: clearDraft,
      signInHref: currentSignInHref,
      onPrepareSignIn: handlePrepareSignIn,
      onAskTutorAboutElement: handleAskTutorAboutElement,
      onTriggerCheckpoint: handleTriggerCheckpoint,
      isTutorStreaming: tutorBusy || guestTutorLimitReached,
      citations,
      onOpenCitation: handleOpenCitation,
      dirtyDraftOverlay,
      hideInlineSources: true,
      isNonHomeSharedLesson: stepSources !== undefined,
      firstBeatIdBySurfaceId,
      beatOrder,
      exam: initialExam,
    }),
    [
      handleDraftChange,
      handleRunSimulation,
      handleStepSimulation,
      handleLabAction,
      handleSubmitConceptCheck,
      handleRevealConceptAnswer,
      handleValidateConfig,
      handleResetConfigFile,
      currentBeatId,
      handleCommitScenarioStage,
      handleResetScenarioWalkthrough,
      handleRefreshSurfaceState,
      clearDraft,
      currentSignInHref,
      handlePrepareSignIn,
      handleAskTutorAboutElement,
      handleTriggerCheckpoint,
      tutorBusy,
      guestTutorLimitReached,
      citations,
      stepSources,
      handleOpenCitation,
      dirtyDraftOverlay,
      firstBeatIdBySurfaceId,
      beatOrder,
      initialExam,
    ]
  );

  const displayLessonTitle = useMemo(
    () => formatLearnerTitle(lessonTitle, lessonLearnerTitle),
    [lessonTitle, lessonLearnerTitle]
  );

  // Move focus to the active step / quiz question counter / end heading and scroll top after navigation (#151)
  useEffect(() => {
    if (!pendingHeadingFocusRef.current) return;
    pendingHeadingFocusRef.current = false;
    if (pendingManualViewScrollRef.current) return;
    if (lessonScrollRef.current) {
      const scrollSeq = ++programmaticLessonScrollSeqRef.current;
      programmaticLessonScrollRef.current = true;
      lessonScrollRef.current.scrollTop = 0;
      requestAnimationFrame(() => {
        if (programmaticLessonScrollSeqRef.current === scrollSeq) {
          programmaticLessonScrollRef.current = false;
        }
      });
    }
    const target =
      lessonView === 'quiz' && quizQuestions.length > 0
        ? quizProgressRef.current ?? quizHeadingRef.current
        : lessonView === 'complete'
          ? endHeadingRef.current
          : stepHeadingRef.current;
    target?.focus({ preventScroll: true });
  }, [focusRequestSeq, lessonView, currentBeatIndex, quizQuestionIndex, quizQuestions.length]);

  // Allow Page Down, Space, arrow keys, Home and End to scroll the Lesson right after page open
  // without moving focus away from document.body (so the first Tab still goes to "Skip to main content"),
  // AND right after activating "Skip to main content" (#151).
  useEffect(() => {
    const focusLessonPane = () => {
      const pane = lessonScrollRef.current;
      if (!pane || pane.closest('[inert]')) return;
      pane.focus({ preventScroll: true });
    };

    const onDocumentClick = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target.closest('a[href="#main-content"]') : null;
      if (target) {
        // Focus the scrollable Lesson pane after activating "Skip to main content" (even on repeat presses)
        requestAnimationFrame(focusLessonPane);
      }
    };

    const onHashChange = () => {
      if (window.location.hash === '#main-content') {
        focusLessonPane();
      }
    };

    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const pane = lessonScrollRef.current;
      if (!pane || pane.closest('[inert]')) return;
      const active = document.activeElement;
      const isScrollableContainerOrHeading =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        active === mainRef.current ||
        active === pane ||
        active === stepHeadingRef.current ||
        active === quizHeadingRef.current ||
        active === quizProgressRef.current ||
        active === endHeadingRef.current;
      if (!isScrollableContainerOrHeading) return;
      const nextTop = computeLessonPaneScrollTopForKey(
        {
          scrollTop: pane.scrollTop,
          scrollHeight: pane.scrollHeight,
          clientHeight: pane.clientHeight,
        },
        e.key,
        e.shiftKey
      );
      if (nextTop === null) return;
      e.preventDefault();
      pane.scrollTop = nextTop;
    };

    document.addEventListener('click', onDocumentClick);
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('keydown', onWindowKeyDown);
    return () => {
      document.removeEventListener('click', onDocumentClick);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('keydown', onWindowKeyDown);
    };
  }, []);

  // Partition persisted surfaces into:
  // 1) Current step's authored widget(s)
  // 2) Extra dynamic Tutor-created widgets (not authored assets of any step or the quiz)
  const { stepSurfaces, extraSurfaces } = useMemo(() => {
    const allAuthoredIds = new Set<string>();
    for (const beat of beats) {
      for (const aid of beat.assetIds) {
        allAuthoredIds.add(aid);
      }
    }
    const quizSurfaceIds = new Set<string>();
    for (const q of quizQuestions) {
      allAuthoredIds.add(q.assetId);
      quizSurfaceIds.add(q.surfaceId);
    }

    const activeStepAssetIds = currentBeat?.assetIds ?? [];
    const matchedStep: PersistedSurfaceDTO[] = [];
    const matchedStepIds = new Set<string>();
    for (const aid of activeStepAssetIds) {
      const found = surfaces.find((s) => matchesAuthoredAsset(s, aid));
      if (found && !matchedStepIds.has(found.surfaceId)) {
        matchedStepIds.add(found.surfaceId);
        matchedStep.push(found);
      }
    }

    const extra: PersistedSurfaceDTO[] = [];
    for (const s of surfaces) {
      if (matchedStepIds.has(s.surfaceId) || quizSurfaceIds.has(s.surfaceId)) continue;
      let belongsToAnyAuthoredBeat = false;
      for (const aid of allAuthoredIds) {
        if (matchesAuthoredAsset(s, aid)) {
          belongsToAnyAuthoredBeat = true;
          break;
        }
      }
      if (!belongsToAnyAuthoredBeat) {
        const belongsToCurrentStep =
          s.beatId != null
            ? s.beatId === currentBeat?.beatId
            : s.beatIndex != null
              ? s.beatIndex === currentBeatIndex
              : true;
        if (belongsToCurrentStep) {
          extra.push(s);
        }
      }
    }

    return { stepSurfaces: matchedStep, extraSurfaces: extra };
  }, [beats, currentBeat, currentBeatIndex, surfaces, quizQuestions]);

  const handleExtraSurfaceReady = useCallback(() => {
    setViewScrollTriggerSeq((n) => n + 1);
  }, []);

  const handleGoToNewView = useCallback(
    (view: DataNewViewPayload) => {
      const curState = stateRef.current;
      let targetBeatIndex: number | null = null;
      if (view.beatId) {
        const idx = curState.beats.findIndex((b) => b.beatId === view.beatId);
        if (idx >= 0) targetBeatIndex = idx;
      }
      if (targetBeatIndex === null && typeof view.beatIndex === 'number' && view.beatIndex >= 0) {
        targetBeatIndex = Math.min(Math.max(0, curState.beats.length - 1), view.beatIndex);
      }
      if (targetBeatIndex === null) {
        const surface = curState.surfaces.find((s) => s.surfaceId === view.surfaceId);
        if (surface?.beatId) {
          const idx = curState.beats.findIndex((b) => b.beatId === surface.beatId);
          if (idx >= 0) targetBeatIndex = idx;
        } else if (typeof surface?.beatIndex === 'number' && surface.beatIndex >= 0) {
          targetBeatIndex = Math.min(Math.max(0, curState.beats.length - 1), surface.beatIndex);
        }
      }
      const resolvedBeatIndex = targetBeatIndex ?? (curState.progress?.currentBeatIndex ?? 0);

      if (!curState.isDesktop) {
        setTutorSheetOpen(false);
      }
      if (pendingAutoViewScrollRef.current) {
        pendingAutoViewScrollRef.current.cancelled = true;
      }
      pendingManualViewScrollRef.current = {
        surfaceId: view.surfaceId,
        targetBeatIndex: resolvedBeatIndex,
      };
      setViewScrollTriggerSeq((n) => n + 1);

      const curBeatIdx = curState.progress?.currentBeatIndex ?? 0;
      if (curState.lessonView !== 'step' || curBeatIdx !== resolvedBeatIndex) {
        void runStepNavigationAction(
          { action: 'go_to_beat', beatIndex: resolvedBeatIndex },
          { skipHeadingFocus: true, ignoreCooldown: true, skipArmCooldown: true }
        );
      }
    },
    [runStepNavigationAction]
  );

  // Scroll the Lesson side to a newly arrived "Show me another way" view (when not cancelled)
  // or to the view targeted by clicking "Go to the new view" (#147).
  useEffect(() => {
    if (lessonView !== 'step') return;
    const manualTarget = pendingManualViewScrollRef.current;
    const autoGuard = pendingAutoViewScrollRef.current;

    let targetSurfaceId: string | null = null;
    let mode: 'manual' | 'auto' | null = null;

    if (manualTarget && manualTarget.targetBeatIndex === currentBeatIndex) {
      targetSurfaceId = manualTarget.surfaceId;
      mode = 'manual';
    } else if (
      autoGuard &&
      !autoGuard.cancelled &&
      autoGuard.targetSurfaceId &&
      autoGuard.originBeatIndex === currentBeatIndex &&
      (isDesktop || !tutorSheetOpen)
    ) {
      targetSurfaceId = autoGuard.targetSurfaceId;
      mode = 'auto';
    }

    if (!targetSurfaceId || !mode) return;
    const extraIdx = extraSurfaces.findIndex((s) => s.surfaceId === targetSurfaceId);
    if (extraIdx < 0) return;

    const requiredSurfaceIds = [
      ...stepSurfaces.map((s) => s.surfaceId),
      ...extraSurfaces.slice(0, extraIdx + 1).map((s) => s.surfaceId),
    ];

    let cancelled = false;
    let rafId: number | null = null;
    let settleTimerId: ReturnType<typeof setTimeout> | null = null;
    let maxWaitTimerId: ReturnType<typeof setTimeout> | null = null;
    let observer: ResizeObserver | null = null;
    let hasFocusedTarget = false;

    const finishPending = () => {
      if (cancelled) return;
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (settleTimerId !== null) clearTimeout(settleTimerId);
      if (maxWaitTimerId !== null) clearTimeout(maxWaitTimerId);
      observer?.disconnect();
      if (mode === 'manual') {
        if (pendingManualViewScrollRef.current?.surfaceId === targetSurfaceId) {
          pendingManualViewScrollRef.current = null;
        }
      } else if (pendingAutoViewScrollRef.current?.targetSurfaceId === targetSurfaceId) {
        pendingAutoViewScrollRef.current.targetSurfaceId = null;
      }
    };

    const isCancelledByLearner = () => {
      if (cancelled) return true;
      if (mode === 'auto') {
        const latestAuto = pendingAutoViewScrollRef.current;
        return !latestAuto || latestAuto.cancelled || latestAuto.targetSurfaceId !== targetSurfaceId;
      }
      return pendingManualViewScrollRef.current?.surfaceId !== targetSurfaceId;
    };

    const applyScrollIfReady = () => {
      if (isCancelledByLearner()) {
        finishPending();
        return;
      }
      const container = lessonScrollRef.current;
      const surfaceEl = document.getElementById(`lesson-surface-${targetSurfaceId}`);
      if (!container || !surfaceEl) return;

      for (const reqId of requiredSurfaceIds) {
        const wrapper = container.querySelector<HTMLElement>(
          `[data-testid="lesson-surface-${reqId}"]`
        );
        if (!wrapper) return;
        const mounted = wrapper.querySelector<HTMLElement>(
          '.a2ui-surface, [data-testid="surface-error-fallback"]'
        );
        if (!mounted || mounted.getBoundingClientRect().height < 24) {
          return;
        }
      }

      const targetEl =
        extraIdx === 0
          ? document.getElementById('another-way-heading') ?? surfaceEl
          : surfaceEl;
      const nextTop = computeScrollTopToTopOfTarget({
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        containerTop: container.getBoundingClientRect().top,
        targetTop: targetEl.getBoundingClientRect().top,
        topPaddingPx: 12,
      });

      const scrollSeq = ++programmaticLessonScrollSeqRef.current;
      programmaticLessonScrollRef.current = true;
      container.scrollTop = nextTop;
      if (!hasFocusedTarget) {
        hasFocusedTarget = true;
        targetEl.focus({ preventScroll: true });
      }
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          if (programmaticLessonScrollSeqRef.current === scrollSeq) {
            programmaticLessonScrollRef.current = false;
          }
        });
      });

      // Keep following brief initial layout expansion (e.g. widgets above finishing first paint),
      // then finish once height is stable for 120ms.
      if (settleTimerId !== null) clearTimeout(settleTimerId);
      settleTimerId = setTimeout(() => {
        finishPending();
      }, 120);
    };

    const scheduleCheck = () => {
      if (cancelled) return;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        applyScrollIfReady();
      });
    };

    scheduleCheck();

    const container = lessonScrollRef.current;
    const contentEl = container?.firstElementChild;
    if (typeof ResizeObserver !== 'undefined' && contentEl) {
      observer = new ResizeObserver(() => {
        if (isCancelledByLearner()) {
          finishPending();
          return;
        }
        scheduleCheck();
      });
      observer.observe(contentEl);
    }

    // Hard safety cap so an unmounted/error surface never leaves an observer running
    maxWaitTimerId = setTimeout(() => {
      finishPending();
    }, 1_500);

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (settleTimerId !== null) clearTimeout(settleTimerId);
      if (maxWaitTimerId !== null) clearTimeout(maxWaitTimerId);
      observer?.disconnect();
    };
  }, [
    viewScrollTriggerSeq,
    lessonView,
    currentBeatIndex,
    stepSurfaces,
    extraSurfaces,
    isDesktop,
    tutorSheetOpen,
  ]);

  // Partition verified official documents into sources cited by the current step's
  // widget(s) and remaining lesson sources tucked behind "N more from this lesson" (#99)
  const { visibleSources: namedStepSources, foldedSources: foldedStepSources } = useMemo(
    () => partitionStepSources(citations, stepSurfaces, stepSources),
    [citations, stepSurfaces, stepSources]
  );

  const stepSourcesKey = `${lessonId}:${currentBeat?.beatId ?? `beat-${currentBeatIndex}`}:${currentBeatIndex}`;

  const stepStarters = currentBeat?.learner?.starters ?? [];
  const hasAskedOnCurrentStep = useMemo(() => {
    if (hasLearnerAskedOnCurrentStep(messages)) return true;
    // Also treat an in-flight, stopped-early, or interrupted question on the current step as asked
    const lastOpenerSeq = (() => {
      let maxOpener = 0;
      for (let i = 0; i < messages.length; i += 1) {
        const m = messages[i];
        if (m.role === 'assistant' && isOpenerMessage(m)) {
          const seq = messageSeqs[m.id] ?? i + 1;
          if (seq > maxOpener) maxOpener = seq;
        }
      }
      return maxOpener;
    })();
    if (liveTurn?.userMessage && liveTurn.anchorSeq > lastOpenerSeq) return true;
    if (runningTurn?.userMessage && (runningTurn.anchorSeq ?? Infinity) > lastOpenerSeq) return true;
    if (
      unfinishedTurns.some(
        (t) => Boolean(t.userMessage) && (t.anchorSeq ?? Infinity) > lastOpenerSeq
      )
    ) {
      return true;
    }
    if (localInterruptedTurn?.userMessage && localInterruptedTurn.anchorSeq > lastOpenerSeq) {
      return true;
    }
    return false;
  }, [messages, messageSeqs, liveTurn, runningTurn, unfinishedTurns, localInterruptedTurn]);

  const activeCitation = useMemo(
    () =>
      activeDirectCitation ??
      citations.find((c) => c.index === activeCitationIndex) ??
      namedStepSources.find((c) => c.index === activeCitationIndex) ??
      foldedStepSources.find((c) => c.index === activeCitationIndex),
    [activeDirectCitation, citations, namedStepSources, foldedStepSources, activeCitationIndex]
  );

  const renderConflictBanner = (surfaceId: string) => {
    if (!draftConflicts[surfaceId]) return null;
    return (
      <DraftConflictBanner
        surfaceId={surfaceId}
        variant="lesson"
        onKeepLocal={() => void handleResolveConflictKeepLocal(surfaceId)}
        onUseOther={() => handleResolveConflictUseServer(surfaceId)}
      />
    );
  };

  const hasUngradedStepCheck = useMemo(() => {
    if (lessonView !== 'step' || Boolean(assessmentLock)) return false;
    return stepSurfaces.some((surface) => {
      if (surface.widgetKind !== 'concept_check') return false;
      const state =
        surface.state && typeof surface.state === 'object' && !Array.isArray(surface.state)
          ? (surface.state as Record<string, unknown>)
          : null;
      const rawGrading = state?.grading ?? state?.result ?? state?.lastResult;
      return !(
        rawGrading &&
        typeof rawGrading === 'object' &&
        typeof (rawGrading as Record<string, unknown>).submissionId === 'string' &&
        typeof (rawGrading as Record<string, unknown>).isCorrect === 'boolean'
      );
    });
  }, [lessonView, assessmentLock, stepSurfaces]);

  const sheetCoversLesson = !isDesktop && tutorSheetOpen;

  // LEFT COLUMN: scrolling Lesson content + persistent bottom navigation bar
  const lessonColumn = (
    <div
      inert={sheetCoversLesson}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div
          ref={lessonScrollRef}
          tabIndex={-1}
          data-testid="lesson-teaching-pane"
          onScroll={() => {
            if (!programmaticLessonScrollRef.current) {
              lessonManualScrollSeqRef.current += 1;
              if (pendingAutoViewScrollRef.current) {
                pendingAutoViewScrollRef.current.cancelled = true;
              }
            }
            updateLessonScrollCue();
          }}
          onWheel={() => {
            if (pendingAutoViewScrollRef.current) {
              pendingAutoViewScrollRef.current.cancelled = true;
            }
            if (pendingManualViewScrollRef.current) {
              pendingManualViewScrollRef.current = null;
            }
          }}
          onTouchMove={() => {
            if (pendingAutoViewScrollRef.current) {
              pendingAutoViewScrollRef.current.cancelled = true;
            }
            if (pendingManualViewScrollRef.current) {
              pendingManualViewScrollRef.current = null;
            }
          }}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain scroll-pb-14 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pt-2.5 pb-14 sm:px-7 sm:pt-3 sm:pb-16">
            <LessonWorkspaceHeader
              topicId={topicId}
              topicTitle={topicTitle}
              lessonPositionInTopic={lessonPositionInTopic}
              topicLessonCount={topicLessonCount}
              displayLessonTitle={displayLessonTitle}
              isGuest={guestMode}
              pinnedReleaseId={pinnedReleaseId}
              beats={beats}
              totalBeats={totalBeats}
              currentBeatIndex={currentBeatIndex}
              lessonView={lessonView}
              progressBusy={progressBusy}
              hasQuiz={quizQuestions.length > 0}
              quizDisabled={Boolean(assessmentLock)}
              onGoToStep={(idx) => void handleGoToStepOutsideBar(idx)}
              onSelectQuiz={quizQuestions.length > 0 ? handleStartQuiz : undefined}
            />

            {lessonView === 'quiz' && quizQuestions.length > 0 ? (
              <LessonQuizPanel
                quizQuestions={quizQuestions}
                questionIndex={quizQuestionIndex}
                surfaces={surfaces}
                retakeEpoch={quizRetakeEpoch}
                busy={progressBusy}
                widgetErrors={widgetErrors}
                faultedSurfaceIds={faultedSurfaceIds}
                headingRef={quizHeadingRef}
                questionProgressRef={quizProgressRef}
                onSelectQuestion={handleSelectQuizQuestion}
                onGoToStep={(beatIndex) => void handleGoToStepOutsideBar(beatIndex)}
                onRetryLoad={() => void fetchSession(true)}
                onContinueInChat={handleContinueInChat}
                renderConflictBanner={renderConflictBanner}
              />
            ) : lessonView === 'complete' ? (
              <LessonEndScreen
                quizQuestions={quizQuestions}
                surfaces={surfaces}
                totalBeats={totalBeats}
                nextStep={nextStep}
                busy={progressBusy}
                isGuest={guestMode}
                headingRef={endHeadingRef}
                onGoToStep={(beatIndex) => void handleGoToStepOutsideBar(beatIndex)}
                onRetakeQuiz={handleRetakeQuiz}
              />
            ) : (
              <LessonStepContent
                currentBeat={currentBeat}
                citations={citations}
                stepSurfaces={stepSurfaces}
                extraSurfaces={extraSurfaces}
                widgetErrors={widgetErrors}
                faultedSurfaceIds={faultedSurfaceIds}
                namedStepSources={namedStepSources}
                foldedSources={foldedStepSources}
                stepKey={stepSourcesKey}
                draftSyncNotice={draftSyncNotice}
                assessmentLocked={Boolean(assessmentLock)}
                stepHeadingRef={stepHeadingRef}
                onOpenCitation={handleOpenCitation}
                onOpenSource={stepSources !== undefined ? handleOpenStepSource : undefined}
                onRetryLoad={() => void fetchSession(true)}
                onContinueInChat={handleContinueInChat}
                onExtraSurfaceReady={handleExtraSurfaceReady}
                renderConflictBanner={renderConflictBanner}
              />
            )}
          </div>
        </div>
        {lessonHasMoreBelow && (
          <div
            aria-hidden="true"
            data-testid="lesson-scroll-cue"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-canvas via-canvas/75 to-transparent"
          />
        )}
      </div>

      {/* Persistent bottom navigation bar (takes its own height; never covers scrolling Lesson text) */}
      <LessonPersistentBottomBar
        lessonView={lessonView}
        quizQuestions={quizQuestions}
        quizQuestionIndex={quizQuestionIndex}
        surfaces={surfaces}
        currentBeatIndex={currentBeatIndex}
        totalBeats={totalBeats}
        progressBusy={progressBusy}
        progressError={progressError}
        progressSignedOut={progressSignedOut}
        signInHref={currentSignInHref}
        onPrepareSignIn={handlePrepareSignIn}
        lessonCompleted={progress?.status === 'completed'}
        quizRetakeInProgress={Boolean(progress?.quizRetakeInProgress)}
        assessmentLocked={Boolean(assessmentLock)}
        demotePrimary={hasUngradedStepCheck}
        tutorUnreadCount={mobileTutorUnreadCount}
        tutorBusy={tutorBusy}
        fixStepAction={fixStepAction}
        openTutorSheetBtnRef={openTutorSheetBtnRef}
        onOpenTutorSheet={openTutorSheet}
        onGoToStep={(beatIndex) => void handleGoToStep(beatIndex)}
        onAdvanceStep={(fromBeatIndex) => void handleAdvanceStep(fromBeatIndex)}
        onStartQuiz={handleStartQuiz}
        onSelectQuizQuestion={handleSelectQuizQuestion}
        onCompleteLesson={handleCompleteLesson}
      />
    </div>
  );

  const canSendTutorMessage = Boolean(
    composerInput.trim() && sessionId && !assessmentLock && !tutorBusy && !guestTutorLimitReached
  );

  const beatById = useMemo(() => {
    const map = new Map<string, { index: number; title: string }>();
    beats.forEach((beat, idx) => {
      map.set(beat.beatId, {
        index: idx,
        title: beat.learner?.title || beat.title || '',
      });
    });
    return map;
  }, [beats]);

  const orderedTranscript = useMemo(
    () =>
      buildOrderedTutorTranscript({
        messages: visibleMessages,
        messageSeqs,
        messageStatuses,
        liveTurn,
        runningTurn: isStreaming ? null : runningTurn,
        unfinishedTurns,
        latestRetryableTurnId,
        localInterruptedTurn,
        retryDismissed,
      }),
    [
      visibleMessages,
      messageSeqs,
      messageStatuses,
      liveTurn,
      isStreaming,
      runningTurn,
      unfinishedTurns,
      latestRetryableTurnId,
      localInterruptedTurn,
      retryDismissed,
    ]
  );

  const renderUserBubble = (text: string) => (
    <div
      data-testid="message-user"
      data-message-kind="user"
      className="flex justify-end"
    >
      <span className="sr-only">You said</span>
      <p className="max-w-[85%] rounded-2xl border border-line-strong bg-raised px-3.5 py-2 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
        {text}
      </p>
    </div>
  );

  const renderNewViewLink = (view: DataNewViewPayload) => (
    <p className="mt-1 text-ui">
      <a
        href={`#lesson-surface-${view.surfaceId}`}
        data-testid="tutor-go-to-new-view"
        data-surface-id={view.surfaceId}
        onClick={(e) => {
          e.preventDefault();
          handleGoToNewView(view);
        }}
        className="font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover"
      >
        Go to the new view
      </a>
    </p>
  );

  const renderStoppedEarly = (canTryAgain: boolean, onTryAgain: () => void) => (
    <div className="flex flex-col items-start gap-2">
      <p
        role="status"
        data-testid="tutor-status-notice"
        className="text-note text-ink-faint"
      >
        Stopped before the reply began.
      </p>
      {canTryAgain && !tutorBusy && (
        <button
          type="button"
          disabled={Boolean(assessmentLock) || tutorBusy}
          onClick={onTryAgain}
          className="btn-secondary"
          data-testid="tutor-try-again-button"
        >
          Try again
        </button>
      )}
    </div>
  );

  const renderInterruptedError = (canTryAgain: boolean, onTryAgain: () => void) =>
    canTryAgain && !tutorBusy ? (
      <div
        role="alert"
        data-testid="tutor-turn-error"
        className="panel border-bad p-4 text-ui text-bad"
      >
        <p>{TUTOR_REPLY_INTERRUPTED_MESSAGE}</p>
        <button
          type="button"
          disabled={Boolean(assessmentLock) || tutorBusy}
          onClick={onTryAgain}
          className="btn-secondary mt-3"
          data-testid="tutor-try-again-button"
        >
          Try again
        </button>
      </div>
    ) : null;

  const renderGuestUpgradeActions = (testIds?: { signUp?: string; signIn?: string }) => (
    <div className="flex flex-wrap items-center gap-3">
      <Link
        href={`/sign-up?returnTo=${encodeURIComponent(guestReturnTo)}`}
        onClick={handlePrepareSignIn}
        data-testid={testIds?.signUp}
        className="btn-primary"
      >
        Create a free account
      </Link>
      <Link
        href={`/sign-in?returnTo=${encodeURIComponent(guestReturnTo)}`}
        onClick={handlePrepareSignIn}
        data-testid={testIds?.signIn}
        className="btn-quiet"
      >
        Sign in
      </Link>
    </div>
  );

  // RIGHT COLUMN (>= 1024px, ~400px) / MODAL SHEET (< 1024px): Tutor
  const shouldRenderTutor = !loading && !sessionError && (isDesktop || tutorSheetOpen);
  const tutorInner = shouldRenderTutor ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-pane">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="text-body font-semibold text-ink">Tutor</h2>
          {assessmentLock && (
            <span
              data-testid="tutor-paused-badge"
              className="tag text-warn"
            >
              Paused
            </span>
          )}
          {guestMode && (
            <span
              data-testid="guest-tutor-remaining"
              className="tag tabular-nums"
            >
              {Math.max(0, guestMessageLimit - guestMessagesUsed)} of {guestMessageLimit} free left
            </span>
          )}
          {!guestMode && fewLeftText && (
            <span
              data-testid="tutor-messages-left"
              className="tag tabular-nums"
            >
              {fewLeftText}
            </span>
          )}
        </div>
        {!isDesktop && (
          <button
            type="button"
            onClick={closeTutorSheet}
            data-testid="tutor-sheet-close"
            className="btn-quiet shrink-0"
          >
            Close
          </button>
        )}
      </div>

      {/* Chat Transcript */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          ref={tutorScrollRef}
          data-testid="tutor-scroll-container"
          style={{ overflowAnchor: 'none' }}
          onScroll={(e) => {
            const container = e.currentTarget;
            const prevScrollTop = lastTutorScrollTopRef.current;
            const nextScrollTop = container.scrollTop;
            lastTutorScrollTopRef.current = nextScrollTop;
            const nearEnd = measureTutorScrolledNearEnd(container, chatEndRef.current);
            const nextPinned = computeNextTutorPinnedState({
              wasPinned: isTutorPinnedToBottomRef.current,
              prevScrollTop,
              scrollTop: nextScrollTop,
              nearEnd,
            });
            isTutorPinnedToBottomRef.current = nextPinned;
            setIsTutorScrolledUp(!nextPinned && !nearEnd);
            if (nextPinned || nearEnd) {
              setHasUnseenTutorBelow(false);
            }
          }}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
        >
          <div
            role="region"
            aria-label="Tutor conversation"
            className="flex min-w-0 flex-col gap-4"
          >
            {(() => {
              let lastStepBeatId: string | null = null;
              let renderedCount = 0;

              return orderedTranscript.map((item) => {
                if (item.kind === 'message') {
                  const msg = item.message;
                  const isUser = msg.role === 'user';
                  const text = getMessagePlainText(msg);
                  if (!text) return null;

                  const opener = msg.role === 'assistant' && isOpenerMessage(msg);
                  const openerBeatId = opener ? extractStepOpenerBeatId(msg) : null;
                  const matchedBeat = openerBeatId ? beatById.get(openerBeatId) : undefined;
                  let hiddenPriorStepBeforeFirst = false;
                  if (renderedCount === 0 && openerBeatId && matchedBeat && matchedBeat.index === 0) {
                    for (const rawMsg of messages) {
                      if (rawMsg.id === msg.id) break;
                      if (rawMsg.role === 'assistant' && isOpenerMessage(rawMsg)) {
                        const rawBeatId = extractStepOpenerBeatId(rawMsg);
                        if (rawBeatId && rawBeatId !== openerBeatId) {
                          hiddenPriorStepBeforeFirst = true;
                          break;
                        }
                      }
                    }
                  }
                  const showStepDivider = Boolean(
                    openerBeatId &&
                      matchedBeat &&
                      openerBeatId !== lastStepBeatId &&
                      (renderedCount > 0 || matchedBeat.index > 0 || hiddenPriorStepBeforeFirst)
                  );

                  if (openerBeatId) {
                    lastStepBeatId = openerBeatId;
                  } else {
                    lastStepBeatId = null;
                  }
                  renderedCount += 1;

                  const newView = !isUser && !opener ? extractMessageNewView(msg) : null;

                  return (
                    <React.Fragment key={msg.id}>
                      {showStepDivider && matchedBeat && (
                        <div
                          data-testid="tutor-step-divider"
                          className="flex items-center gap-2.5 py-0.5"
                        >
                          <span aria-hidden="true" className="h-px flex-1 bg-line" />
                          <span className="max-w-[78%] truncate rounded-full border border-line bg-surface px-2.5 py-0.5 text-note text-ink-faint tabular-nums">
                            Step {matchedBeat.index + 1}
                            {matchedBeat.title ? (
                              <>
                                {' '}
                                · <InlineText text={matchedBeat.title} />
                              </>
                            ) : null}
                          </span>
                          <span aria-hidden="true" className="h-px flex-1 bg-line" />
                        </div>
                      )}

                      {isUser ? (
                        renderUserBubble(text)
                      ) : opener ? (
                        <div
                          data-testid="message-assistant"
                          data-message-kind="opener"
                          className="min-w-0 rounded-xl border border-line bg-surface px-4 py-3.5"
                        >
                          <span className="sr-only">Tutor said</span>
                          <CitationText
                            text={text}
                            citations={citations}
                            onOpenCitation={handleOpenCitation}
                            compact
                          />
                        </div>
                      ) : (
                        <div
                          data-testid="message-assistant"
                          data-message-kind="reply"
                          className="flex min-w-0 flex-col gap-1"
                        >
                          <span className="sr-only">Tutor said</span>
                          <CitationText
                            text={text}
                            citations={citations}
                            onOpenCitation={handleOpenCitation}
                            compact
                          />
                          {newView && renderNewViewLink(newView)}
                          {item.status === 'stopped' && (
                            <p
                              role="status"
                              data-testid="tutor-status-notice"
                              className="text-note text-ink-faint"
                            >
                              Stopped
                            </p>
                          )}
                        </div>
                      )}
                    </React.Fragment>
                  );
                }

                if (item.kind === 'live') {
                  lastStepBeatId = null;
                  renderedCount += 1;
                  const userText = item.userMessage ? getMessagePlainText(item.userMessage) : '';
                  return (
                    <React.Fragment key={`live_${item.logicalTurnId}`}>
                      {userText && renderUserBubble(userText)}
                      {item.assistantText && (
                        <div data-testid="message-assistant-streaming" className="flex min-w-0 flex-col gap-1">
                          <span className="sr-only">Tutor said</span>
                          <CitationText
                            text={item.assistantText}
                            citations={citations}
                            onOpenCitation={handleOpenCitation}
                            compact
                          />
                          {item.newView && renderNewViewLink(item.newView)}
                        </div>
                      )}
                    </React.Fragment>
                  );
                }

                if (item.kind === 'running') {
                  lastStepBeatId = null;
                  renderedCount += 1;
                  const userText = item.turn.userMessage
                    ? getMessagePlainText(item.turn.userMessage)
                    : '';
                  const partialText = item.turn.partialAssistantText ?? '';
                  return (
                    <React.Fragment key={`running_${item.turn.id}`}>
                      {userText && renderUserBubble(userText)}
                      {partialText && (
                        <div data-testid="message-assistant-streaming" className="flex min-w-0 flex-col gap-1">
                          <span className="sr-only">Tutor said</span>
                          <CitationText
                            text={partialText}
                            citations={citations}
                            onOpenCitation={handleOpenCitation}
                            compact
                          />
                        </div>
                      )}
                    </React.Fragment>
                  );
                }

                if (item.kind === 'unfinished') {
                  lastStepBeatId = null;
                  renderedCount += 1;
                  const userText = item.turn.userMessage
                    ? getMessagePlainText(item.turn.userMessage)
                    : '';
                  const partialText = item.turn.partialAssistantText ?? '';
                  const isStoppedEarly = item.turn.status === 'stopped';
                  return (
                    <React.Fragment key={`unfinished_${item.turn.id}`}>
                      {userText && renderUserBubble(userText)}
                      {partialText && (
                        <div
                          data-testid="message-assistant"
                          data-message-kind="reply"
                          className="flex min-w-0 flex-col gap-1"
                        >
                          <span className="sr-only">Tutor said</span>
                          <CitationText
                            text={partialText}
                            citations={citations}
                            onOpenCitation={handleOpenCitation}
                            compact
                          />
                        </div>
                      )}
                      {isStoppedEarly
                        ? renderStoppedEarly(item.canTryAgain, () => handleTryAgainTurn(item.turn))
                        : renderInterruptedError(item.canTryAgain, () => handleTryAgainTurn(item.turn))}
                    </React.Fragment>
                  );
                }

                // item.kind === 'local_interrupted'
                lastStepBeatId = null;
                renderedCount += 1;
                const localUserText = getMessagePlainText(item.local.userMessage);
                const localPartialText = item.local.partialAssistantText;
                return (
                  <React.Fragment key={`local_${item.local.logicalTurnId}`}>
                    {localUserText && renderUserBubble(localUserText)}
                    {localPartialText && (
                      <div
                        data-testid="message-assistant"
                        data-message-kind="reply"
                        className="flex min-w-0 flex-col gap-1"
                      >
                        <span className="sr-only">Tutor said</span>
                        <CitationText
                          text={localPartialText}
                          citations={citations}
                          onOpenCitation={handleOpenCitation}
                          compact
                        />
                        {item.local.kind === 'stopped_partial' && (
                          <p
                            role="status"
                            data-testid="tutor-status-notice"
                            className="text-note text-ink-faint"
                          >
                            Stopped
                          </p>
                        )}
                      </div>
                    )}
                    {item.local.kind === 'stopped_early'
                      ? renderStoppedEarly(item.canTryAgain, () => handleTryAgainLocal(item.local))
                      : item.local.kind === 'interrupted'
                        ? renderInterruptedError(item.canTryAgain, () => handleTryAgainLocal(item.local))
                        : null}
                  </React.Fragment>
                );
              });
            })()}

            {tutorBusy && (
              <div className="flex flex-col gap-1.5">
                <p
                  role="status"
                  data-testid="tutor-reasoning-status"
                  className="text-ui text-ink-muted"
                >
                  Tutor is thinking…
                </p>
                {stillWorking && (
                  <p
                    role="status"
                    data-testid="tutor-still-working"
                    className="text-note text-warn"
                  >
                    Still working on a grounded reply… You can stop anytime.
                  </p>
                )}
              </div>
            )}

            {statusNotice && !tutorBusy && (
              <p
                role="status"
                data-testid="tutor-status-notice"
                className="text-note text-ink-faint"
              >
                {statusNotice}
              </p>
            )}

            {incompleteTurn && !tutorBusy && (
              <div
                role="alert"
                data-testid="incomplete-reply-banner"
                className="panel border-warn p-4 text-ui"
              >
                <p className="text-ink">
                  {incompleteTurn.status === 'incomplete_length'
                    ? 'The Tutor reply hit its length limit before finishing. Your message is saved safely.'
                    : 'The Tutor returned an empty reply. Your message is saved safely.'}
                </p>
                <button
                  type="button"
                  disabled={Boolean(assessmentLock) || tutorBusy}
                  onClick={handleRetryIncomplete}
                  className="btn-secondary mt-3"
                  data-testid="retry-reply-button"
                >
                  Retry reply
                </button>
              </div>
            )}

            {(turnSignedOut || turnError) && !tutorBusy && (
              <div role="alert" data-testid="tutor-turn-error" className="panel border-bad p-4 text-ui text-bad">
                {turnSignedOut ? (
                  <SignedOutInlineMessage
                    signInHref={currentSignInHref}
                    onPrepareSignIn={handlePrepareSignIn}
                  />
                ) : turnError?.includes('GUEST_MESSAGE_LIMIT_REACHED') ? (
                  <div className="space-y-3 text-ink">
                    <p>{GUEST_MESSAGE_LIMIT_COPY}</p>
                    {renderGuestUpgradeActions()}
                  </div>
                ) : (
                  turnError
                )}
              </div>
            )}

            <div ref={chatEndRef} />
          </div>
        </div>

        {isTutorScrolledUp && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center px-4">
            <button
              type="button"
              data-testid="tutor-jump-to-bottom"
              onClick={scrollTutorToBottom}
              className="pointer-events-auto inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line-strong bg-raised px-3.5 py-2 text-note font-medium text-ink shadow-lg transition-colors hover:border-ink-muted hover:bg-raised-hover sm:min-h-9 sm:py-1.5"
            >
              <ArrowDown aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
              <span>{hasUnseenTutorBelow ? 'New messages' : 'Jump to bottom'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Per-Step Suggested Questions + "Show me another way" + Composer (or Guest Free-Account Prompt after 5 messages) */}
      <div
        data-testid="tutor-footer"
        className="shrink-0 border-t border-line bg-surface-pane px-4 py-2.5"
      >
        {guestTutorLimitReached ? (
          <div
            role="status"
            data-testid="guest-tutor-limit-prompt"
            className="panel space-y-3 border-line p-4 text-ui"
          >
            <p className="font-medium text-ink">
              You&apos;ve used all free guest Tutor messages for this lesson.
            </p>
            <p className="text-note text-ink-muted">
              Sign in or create a free account to keep asking the Tutor and save your progress. You
              can still finish this lesson, its activities, and the quiz right here.
            </p>
            <div className="pt-1">
              {renderGuestUpgradeActions({
                signUp: 'guest-tutor-signup-link',
                signIn: 'guest-tutor-signin-link',
              })}
            </div>
          </div>
        ) : (
          <>
            {lessonView === 'step' && (
              <TutorStartersPanel
                stepKey={currentBeat?.beatId ?? String(currentBeatIndex)}
                starters={stepStarters}
                hasAskedOnStep={hasAskedOnCurrentStep}
                disabled={Boolean(assessmentLock) || tutorBusy}
                showAnotherWayDisabled={Boolean(assessmentLock) || tutorBusy || !sessionId}
                composerRef={composerRef}
                onSelectStarter={handleSelectStarter}
                onShowAnotherWay={handleShowAnotherWay}
              />
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
            >
              <div className={TUTOR_COMPOSER_SHELL_CLASS}>
                <label htmlFor="lesson-tutor-composer" className="sr-only">
                  Ask about this step
                </label>
                <textarea
                  ref={composerRef}
                  id="lesson-tutor-composer"
                  rows={1}
                  enterKeyHint="send"
                  value={composerInput}
                  onChange={(e) => handleComposerChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      e.preventDefault();
                      handleSendMessage();
                    }
                  }}
                  placeholder={
                    assessmentLock
                      ? 'Tutor paused until your active test ends'
                      : 'Ask about this step'
                  }
                  className={`${TUTOR_COMPOSER_TEXTAREA_CLASS} [field-sizing:content]`}
                />
                {tutorBusy ? (
                  <button
                    type="button"
                    onClick={() => void handleStopTurn()}
                    className="btn-secondary"
                    data-testid="tutor-stop-button"
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!canSendTutorMessage}
                    className={
                      canSendTutorMessage
                        ? 'inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-ink-muted bg-raised-hover px-5 py-2 text-ui leading-tight font-semibold text-ink transition-colors hover:border-ink hover:bg-raised sm:min-h-10'
                        : 'btn-secondary'
                    }
                    data-testid="tutor-send-button"
                  >
                    Send
                  </button>
                )}
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  ) : null;

  return (
    <WidgetCallbacksContext.Provider value={widgetCallbacks}>
      <div className="lesson-page flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
        <div className="shrink-0" inert={sheetCoversLesson}>
          {guestMode ? (
            <header
              data-testid="guest-lesson-header"
              className="h-12 border-b border-line bg-canvas sm:h-[3.25rem]"
            >
              <div className="page flex h-full items-center gap-3 sm:gap-6">
                <Logo />
                <div className="ml-auto flex items-center gap-2.5 sm:gap-4">
                  <Link
                    href={`/sign-in?returnTo=${encodeURIComponent(guestReturnTo)}`}
                    onClick={handlePrepareSignIn}
                    data-testid="guest-header-signin-link"
                    className="btn-quiet whitespace-nowrap"
                  >
                    Sign in
                  </Link>
                  <Link
                    href={`/sign-up?returnTo=${encodeURIComponent(guestReturnTo)}`}
                    onClick={handlePrepareSignIn}
                    data-testid="guest-header-signup-link"
                    className="btn-secondary px-3 text-note whitespace-nowrap sm:min-h-9 sm:px-4 sm:text-ui"
                  >
                    Create a free account
                  </Link>
                </div>
              </div>
            </header>
          ) : (
            <TopNav learnerEmail={learnerEmail} />
          )}
        </div>

        {assessmentLock && (
          <AssessmentLockBanner
            lock={assessmentLock}
            checking={checkingLock}
            onCheckAgain={() => void checkAssessmentLockStatus()}
          />
        )}

        {degradationNotice && (
          <DegradationNotice
            mode={degradationNotice.mode}
            message={degradationNotice.message}
            retryAfterSeconds={degradationNotice.retryAfterSeconds}
            limit={degradationNotice.limit}
            onDismiss={() => setDegradationNotice(null)}
          />
        )}

        {refreshError && !sheetCoversLesson && !loading && !sessionError && (
          <div
            role="status"
            data-testid="lesson-refresh-notice"
            className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line px-4 py-2 text-note text-warn"
          >
            <span>{refreshError}</span>
            <button type="button" onClick={() => void fetchSession(true)} className="btn-quiet">
              Try again
            </button>
          </div>
        )}

        {/* Screen-reader live region announcing new Tutor messages */}
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
          data-testid="tutor-live-announcement"
        >
          {liveAnnouncement}
        </div>

        <main
          ref={mainRef}
          id="main-content"
          tabIndex={-1}
          onFocus={(e) => {
            // "Skip to main content" targets #main-content; move focus to the scrollable Lesson pane
            // so Page Down / Space / arrow keys / End work immediately (#151).
            if (e.target === e.currentTarget && lessonScrollRef.current && !sheetCoversLesson) {
              lessonScrollRef.current.focus({ preventScroll: true });
            }
          }}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
        >
          {loading ? (
            <div className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8">
              <p role="status" className="text-ui text-ink-muted">
                Opening your lesson…
              </p>
            </div>
          ) : sessionError ? (
            <div className="mx-auto w-full max-w-3xl px-5 py-8 sm:px-8">
              <div role="alert" className="panel p-6">
                <p className="text-ui text-bad">{sessionError}</p>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void fetchSession(false)}
                    className="btn-secondary"
                  >
                    Try again
                  </button>
                  {guestMode && (
                    <>
                      <Link
                        href={`/sign-up?returnTo=${encodeURIComponent(`/lessons/${lessonId}`)}`}
                        onClick={handlePrepareSignIn}
                        className="btn-primary"
                      >
                        Create a free account
                      </Link>
                      <Link
                        href={`/sign-in?returnTo=${encodeURIComponent(`/lessons/${lessonId}`)}`}
                        onClick={handlePrepareSignIn}
                        className="btn-quiet"
                      >
                        Sign in
                      </Link>
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
              {/* 1. Lesson Teaching Column + Persistent Bottom Bar (full width on < 1024px, flex-1 left column on >= 1024px) */}
              {lessonColumn}

              {/* 2. Tutor Column (>= 1024px, ~400px right side) OR Mobile Sheet (< 1024px when open) */}
              {isDesktop ? (
                <section
                  aria-label="Tutor"
                  data-testid="workspace-tutor-pane"
                  className="hidden min-h-0 lg:flex lg:w-[400px] lg:shrink-0 lg:flex-col lg:border-l lg:border-line"
                >
                  {tutorInner}
                </section>
              ) : tutorSheetOpen ? (
                <div
                  data-testid="tutor-sheet-backdrop"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) {
                      closeTutorSheet();
                    }
                  }}
                  className="absolute inset-0 z-50 flex flex-col justify-end bg-canvas/75"
                >
                  <div
                    ref={tutorSheetRef}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Tutor"
                    data-testid="tutor-sheet"
                    className="flex h-[92%] max-h-full w-full flex-col overflow-hidden overscroll-contain rounded-t-2xl border-t border-line bg-surface-pane"
                  >
                    {tutorInner}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </main>

        <SourceCard citation={activeCitation} excerpt={activeCitationExcerpt} />
      </div>
    </WidgetCallbacksContext.Provider>
  );
}
