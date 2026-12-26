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
import {
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Layers,
} from 'lucide-react';
import type { UIMessage } from 'ai';
import type {
  CitationRecord,
  DataA2uiPayload,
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
import { buildSurfaceProjections } from '@/lib/a2ui/client-surface-utils';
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
  describeRequestError,
  readTutorStream,
  TUTOR_REPLY_INTERRUPTED_MESSAGE,
} from '@/lib/a2ui/workspace-client';
import { DynamicA2uiSurface } from '@/components/a2ui/DynamicA2uiSurface';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/ccaf-catalog-react';
import { InlineText } from '@/components/a2ui/widgets/shared';
import { trapDialogTabKey } from '@/components/assessments/runner-sync';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';
import { resolveDeepLinkBeatIndex } from '@/lib/assessments/teaching-steps';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import type { DependencyDegradationMode } from '@/lib/limits/degradation';
import { Logo } from '@/components/chrome/Logo';
import { TopNav } from '@/components/chrome/TopNav';
import { AssessmentLockBanner } from './AssessmentLockBanner';
import { CitationText } from './CitationText';
import { DegradationNotice } from './DegradationNotice';
import {
  LessonEndScreen,
  LessonQuizNavButtons,
  LessonQuizPanel,
} from './LessonQuizPanel';
import {
  draftBaseFromSurface,
  learnerMessageWasSaved,
  reconcileDrafts,
  requestLessonSession,
  resolveSaveConflict,
  type DraftBase,
} from './lesson-workspace-logic';
import { SOURCE_CARD_ID, SourceCard } from './SourceCard';

const VALID_DEGRADATION_MODES = new Set<DependencyDegradationMode>([
  'lithosai_unavailable',
  'quota_exceeded',
  'guest_limit_reached',
  'spend_cap_reached',
  'answer_disclosure_paused',
  'pinecone_unavailable',
  'pinecone_ru_capped',
  'neon_unavailable',
  'auth_provider_unavailable',
]);

// Deduplicate concurrent initial /api/lesson/session calls per lessonId (e.g. React
// StrictMode dev-mode double mount) so a brand-new visitor only mints one guest cookie.
type SessionFetchOutcome = Awaited<ReturnType<typeof requestLessonSession>>;
const inflightInitialSessionFetches = new Map<string, Promise<SessionFetchOutcome>>();

function fetchLessonSessionOnce(lessonId: string, isGuest: boolean): Promise<SessionFetchOutcome> {
  const existing = inflightInitialSessionFetches.get(lessonId);
  if (existing) return existing;
  const promise = requestLessonSession(lessonId, isGuest ? 'POST' : 'GET').finally(() => {
    inflightInitialSessionFetches.delete(lessonId);
  });
  inflightInitialSessionFetches.set(lessonId, promise);
  return promise;
}

const CONTENT_REPLACED_NOTICE =
  'This activity was updated, so your unsaved changes to the old version were cleared.';

const GUEST_MESSAGE_LIMIT_COPY =
  "You've used all free guest Tutor messages for this lesson. Sign in or create a free account to keep asking the Tutor.";

const MACHINE_CODE_RE = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/;

function isGuestMessageLimitPayload(payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  return (
    payload.code === 'GUEST_MESSAGE_LIMIT_REACHED' ||
    payload.error === 'GUEST_MESSAGE_LIMIT_REACHED' ||
    payload.degradationMode === 'guest_limit_reached'
  );
}

interface DegradationNoticeState {
  mode: DependencyDegradationMode;
  message: string | null;
  retryAfterSeconds: number | null;
}

function extractDegradationNotice(
  payload: unknown
): DegradationNoticeState | null {
  if (!isRecord(payload)) return null;
  const mode = payload.degradationMode;
  if (typeof mode !== 'string' || !VALID_DEGRADATION_MODES.has(mode as DependencyDegradationMode)) {
    return null;
  }
  const rawError = typeof payload.error === 'string' ? payload.error.trim() : '';
  const message =
    rawError === 'GUEST_MESSAGE_LIMIT_REACHED' || mode === 'guest_limit_reached'
      ? GUEST_MESSAGE_LIMIT_COPY
      : rawError && !MACHINE_CODE_RE.test(rawError)
        ? rawError
        : null;
  return {
    mode: mode as DependencyDegradationMode,
    message,
    retryAfterSeconds:
      typeof payload.retryAfterSeconds === 'number' && Number.isFinite(payload.retryAfterSeconds)
        ? payload.retryAfterSeconds
        : null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOpenerMessage(msg: UIMessage): boolean {
  return typeof msg.id === 'string' && msg.id.startsWith('step_opener_');
}

function extractOpenerBeatId(msg: UIMessage): string | null {
  if (typeof msg.id !== 'string' || !msg.id.startsWith('step_opener_')) return null;
  const rest = msg.id.slice('step_opener_'.length);
  const lastUnderscore = rest.lastIndexOf('_');
  if (lastUnderscore <= 0) return rest || null;
  return rest.slice(0, lastUnderscore);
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

function mergeCitations(
  existing: CitationRecord[],
  incoming: CitationRecord[]
): CitationRecord[] {
  const map = new Map<number, CitationRecord>();
  for (const c of existing) map.set(c.index, c);
  for (const c of incoming) map.set(c.index, c);
  return [...map.values()].sort((a, b) => a.index - b.index);
}

function extractClientSurfaceState(surface: PersistedSurfaceDTO): Record<string, unknown> {
  if (isRecord(surface.state)) return surface.state;
  const cs = isRecord(surface.createSurfaceMessage.createSurface)
    ? surface.createSurfaceMessage.createSurface
    : undefined;
  const dm = isRecord(cs?.dataModel) ? cs.dataModel : {};
  const firstKey = Object.keys(dm)[0];
  if (firstKey && isRecord(dm[firstKey])) {
    return dm[firstKey] as Record<string, unknown>;
  }
  return {};
}

function extractSurfaceCitationIndices(surface: PersistedSurfaceDTO): number[] {
  const state = extractClientSurfaceState(surface);
  const raw = Array.isArray(state.citations)
    ? state.citations
    : Array.isArray(state.citationIndices)
      ? state.citationIndices
      : [];
  return raw
    .map((v) => Number(v))
    .filter((n) => Number.isInteger(n) && n > 0);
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

function formatConflictValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '(empty)';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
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
  completedBeats: number[];
  lessonView: LessonViewMode;
  progressBusy: boolean;
  onGoToStep: (beatIndex: number) => void;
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
  completedBeats,
  lessonView,
  progressBusy,
  onGoToStep,
}: LessonWorkspaceHeaderProps) {
  const showPositionInTopic =
    topicLessonCount !== null &&
    topicLessonCount > 1 &&
    lessonPositionInTopic !== null &&
    lessonPositionInTopic >= 1;

  const stepStatusLabel =
    lessonView === 'quiz'
      ? 'Quiz'
      : lessonView === 'complete'
        ? 'Complete'
        : `Step ${currentBeatIndex + 1} of ${totalBeats}`;

  return (
    <header
      className="space-y-2 border-b border-line/65 pb-2.5"
      data-release-id={pinnedReleaseId || undefined}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-0.5 sm:flex sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-0.5">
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
          <span aria-hidden="true" className="hidden text-note text-ink-faint/45 sm:inline">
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

        <p
          className="order-2 shrink-0 justify-self-end rounded-full border border-line/90 bg-surface px-2 py-0.5 text-xs leading-tight font-medium text-ink-muted tabular-nums sm:order-none sm:ml-auto"
          data-testid="step-indicator"
        >
          {stepStatusLabel}
        </p>
      </div>

      <div
        role="group"
        aria-label="Lesson steps"
        data-testid="step-progress-segments"
        className="flex min-w-0 items-center gap-1.5"
      >
        {Array.from({ length: totalBeats }, (_, idx) => {
          const beat = beats[idx];
          const isCurrent = lessonView === 'step' && idx === currentBeatIndex;
          const isVisited =
            lessonView !== 'step' ||
            idx < currentBeatIndex ||
            completedBeats.includes(idx);
          const statusLabel = isCurrent ? 'Current step' : isVisited ? 'Visited' : 'Upcoming';
          const rawStepTitle = beat?.learner?.title || beat?.title;
          const labelText = rawStepTitle || `Step ${idx + 1}`;
          const tooltipTitle = rawStepTitle
            ? `Step ${idx + 1}: ${rawStepTitle} (${statusLabel})`
            : `Step ${idx + 1} (${statusLabel})`;
          return (
            <button
              key={beat?.beatId ?? idx}
              type="button"
              disabled={progressBusy}
              title={tooltipTitle}
              aria-current={isCurrent ? 'step' : undefined}
              aria-label={`Step ${idx + 1} of ${totalBeats}: ${labelText} (${statusLabel})`}
              data-testid={`step-segment-${idx}`}
              data-active={isCurrent ? 'true' : 'false'}
              onClick={() => onGoToStep(idx)}
              className="group -my-1.5 flex min-h-10 min-w-0 flex-1 items-center py-3 sm:-my-1.5 sm:min-h-6 sm:py-1.5"
            >
              <span className="sr-only">{statusLabel}</span>
              <span
                className={`block h-1.5 w-full rounded-full transition-colors ${
                  isCurrent
                    ? 'bg-accent'
                    : isVisited
                      ? 'bg-accent/60 group-hover:bg-accent'
                      : 'bg-line group-hover:bg-ink-faint/60'
                }`}
              />
            </button>
          );
        })}
      </div>
    </header>
  );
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
  assessmentLocked?: boolean;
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
  assessmentLocked = false,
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
  const bottomBarShellClass =
    'shrink-0 border-t border-line bg-surface/95 shadow-[inset_0_1px_0_rgb(252_224_177/0.09),0_-10px_24px_-12px_rgba(0,0,0,0.85)] backdrop-blur-sm';

  const errorBanner = progressError ? (
    <p role="alert" data-testid="step-navigation-error" className="text-note text-bad">
      {progressError}
    </p>
  ) : null;

  const mobileAskTutorButton = (
    <button
      ref={openTutorSheetBtnRef}
      type="button"
      onClick={onOpenTutorSheet}
      data-testid="open-tutor-sheet-button"
      className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-full border border-accent/35 bg-raised px-3 py-2 text-ui leading-tight font-medium whitespace-nowrap text-ink transition-colors hover:border-accent/65 hover:bg-[#232c3b] lg:hidden"
    >
      Ask the Tutor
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
          className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-3.5 py-2.5 sm:px-7"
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
        className={`${bottomBarShellClass} ${progressError ? '' : 'lg:hidden'}`}
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-3.5 py-2.5 sm:px-7">
          {errorBanner}
          <div className="flex items-center justify-end lg:hidden">
            <button
              ref={openTutorSheetBtnRef}
              type="button"
              onClick={onOpenTutorSheet}
              data-testid="open-tutor-sheet-button"
              className="inline-flex min-h-10 w-full items-center justify-center rounded-full border border-accent/35 bg-raised px-4 py-2 text-ui leading-tight font-medium text-ink transition-colors hover:border-accent/65 hover:bg-[#232c3b]"
            >
              Ask the Tutor
            </button>
          </div>
        </div>
      </div>
    );
  }

  const backDisabled = progressBusy || currentBeatIndex <= 0;

  return (
    <div
      data-testid="lesson-bottom-bar"
      className={bottomBarShellClass}
    >
      <nav
        aria-label="Step navigation"
        data-testid="step-navigation"
        className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-3.5 py-2.5 sm:px-7"
      >
        {errorBanner}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 sm:gap-x-3">
          <button
            type="button"
            disabled={backDisabled}
            onClick={() => onGoToStep(currentBeatIndex - 1)}
            data-testid="step-back-button"
            className={`inline-flex min-h-10 shrink-0 items-center justify-center gap-1 rounded-full border px-3 py-2 text-ui leading-tight font-medium transition-colors sm:px-4 ${
              backDisabled
                ? 'cursor-not-allowed border-line/80 bg-canvas/55 text-ink-faint'
                : 'border-[#3b475c] bg-raised text-ink hover:border-ink-faint hover:bg-[#232c3b]'
            }`}
          >
            <ChevronLeft aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>Back</span>
          </button>

          <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 sm:gap-3">
            {mobileAskTutorButton}

            {currentBeatIndex < totalBeats - 1 ? (
              <button
                type="button"
                disabled={progressBusy}
                onClick={() => onAdvanceStep(currentBeatIndex)}
                data-testid="step-next-button"
                className="btn-primary !min-h-10 gap-1 !px-3.5 whitespace-nowrap shadow-[0_1px_12px_rgb(252_224_177/0.16)] sm:!px-5"
              >
                <span>Next step</span>
                <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
              </button>
            ) : (
              <button
                type="button"
                disabled={progressBusy || assessmentLocked}
                title={
                  assessmentLocked
                    ? 'Finish your active assessment to take the quiz'
                    : undefined
                }
                aria-describedby={assessmentLocked ? 'take-quiz-lock-helper' : undefined}
                onClick={onStartQuiz}
                data-testid="take-quiz-button"
                className="btn-primary !min-h-10 gap-1 !px-3.5 whitespace-nowrap shadow-[0_1px_12px_rgb(252_224_177/0.16)] sm:!px-5"
              >
                <span>Take the quiz</span>
                <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
              </button>
            )}
          </div>
        </div>
        {assessmentLocked && currentBeatIndex >= totalBeats - 1 && (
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
  draftSyncNotice: string | null;
  assessmentLocked?: boolean;
  stepHeadingRef?: React.RefObject<HTMLHeadingElement | null>;
  onOpenCitation: (index: number, pill: HTMLElement) => void;
  onRetryLoad: () => void;
  onContinueInChat: () => void;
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
  draftSyncNotice,
  assessmentLocked = false,
  stepHeadingRef,
  onOpenCitation,
  onRetryLoad,
  onContinueInChat,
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
            className="font-display text-display text-balance text-ink outline-none"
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
              className="mt-4 mb-1 flex items-start gap-2.5 border-l-2 border-accent/70 py-0.5 pl-3.5 text-ui leading-snug text-ink"
            >
              <p className="min-w-0 leading-snug">
                <span className="font-semibold text-accent">Try it.</span>{' '}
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
              className="rounded-xl border border-line bg-surface/80 px-4 py-3 text-ui text-ink-muted"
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
              data-testid="another-way-heading"
              className="text-lead font-semibold text-ink"
            >
              Another way to see it
            </h3>
            {extraSurfaces.map((surface) => (
              <div
                key={surface.surfaceId}
                data-testid={`lesson-surface-${surface.surfaceId}`}
                data-surface-id={surface.surfaceId}
              >
                {renderConflictBanner(surface.surfaceId)}
                <DynamicA2uiSurface
                  surface={surface}
                  simulateRenderError={Boolean(faultedSurfaceIds[surface.surfaceId])}
                  onContinueInChat={onContinueInChat}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Named Official Document Sources directly below the widget */}
      {namedStepSources.length > 0 && (
        <section
          aria-label="Step sources"
          data-testid="lesson-sources"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line/55 pt-2.5 text-note text-ink-faint"
        >
          <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-ink-faint">
            <BookOpen aria-hidden="true" className="h-3.5 w-3.5 text-accent/75" />
            Sources:
          </span>
          {namedStepSources.map((source, idx) => (
            <React.Fragment key={`${source.docSlug}-${source.index}`}>
              {idx > 0 && <span aria-hidden="true">·</span>}
              <button
                type="button"
                popoverTarget={SOURCE_CARD_ID}
                data-testid="lesson-source-link"
                data-citation-index={source.index}
                data-doc-slug={source.docSlug}
                onClick={(e) => onOpenCitation(source.index, e.currentTarget)}
                className="text-left text-ink-muted underline decoration-accent/40 underline-offset-4 transition-colors hover:text-ink hover:decoration-accent"
              >
                {source.docTitle}
              </button>
            </React.Fragment>
          ))}
        </section>
      )}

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
}

export function ProductionLessonWorkspace({
  lessonId,
  learnerEmail,
  isGuest = false,
  stillWorkingDelayMs = 10_000,
  initialBeatId = null,
  initialStepNumber = null,
}: ProductionLessonWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [guestMode, setGuestMode] = useState<boolean>(isGuest);
  const [guestMessagesUsed, setGuestMessagesUsed] = useState<number>(0);
  const [guestMessageLimit, setGuestMessageLimit] = useState<number>(5);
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
  const [quizRetakeEpoch, setQuizRetakeEpoch] = useState<number>(0);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [surfaces, setSurfaces] = useState<PersistedSurfaceDTO[]>([]);
  const [widgetErrors, setWidgetErrors] = useState<StepWidgetLoadErrorDTO[]>([]);
  const [citations, setCitations] = useState<CitationRecord[]>([]);
  const [incompleteTurn, setIncompleteTurn] = useState<{
    logicalTurnId: string;
    submissionId?: string;
    showAnotherWay?: boolean;
    status: 'incomplete_length' | 'incomplete_empty';
  } | null>(null);

  // A reply the server is still writing that this page did not start (after a reload)
  const [runningTurn, setRunningTurn] = useState<TurnSummaryDTO | null>(null);

  // Responsive mobile sheet state (< 1024px)
  const [isDesktop, setIsDesktop] = useState(true);
  const [tutorSheetOpen, setTutorSheetOpen] = useState(false);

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

  // Step navigation busy, error & heading focus states
  const [progressBusy, setProgressBusy] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);
  const [focusRequestSeq, setFocusRequestSeq] = useState(0);

  // Citation popover
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);

  // Per-surface fault isolation state (supports deterministic E2E testing of SurfaceErrorBoundary)
  const [faultedSurfaceIds, setFaultedSurfaceIds] = useState<Record<string, boolean>>({});

  // Refs for scroll preservation, focus return, timers, and latest state
  const activeAbortRef = useRef<AbortController | null>(null);
  const activeTurnRef = useRef<ActiveTurn | null>(null);
  // Goes up when a step or quiz change is applied, so an older refresh cannot undo it
  const navigationEpochRef = useRef(0);
  const stillWorkingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const citationPillRef = useRef<HTMLElement | null>(null);
  const lessonScrollRef = useRef<HTMLDivElement | null>(null);
  const tutorScrollRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const openTutorSheetBtnRef = useRef<HTMLButtonElement | null>(null);
  const tutorSheetRef = useRef<HTMLDivElement | null>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const quizHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const endHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pendingHeadingFocusRef = useRef<boolean>(false);
  const savedLessonScrollTopRef = useRef<number>(0);
  const savedFocusBeforeSheetRef = useRef<HTMLElement | null>(null);
  const hasHydratedRef = useRef<boolean>(false);
  const lastAnnouncedMessageIdRef = useRef<string | null>(null);
  const appliedDeepLinkKeyRef = useRef<string | null>(null);

  // Also true while the server is still writing a reply that was started before a reload
  const tutorBusy = isStreaming || runningTurn !== null;
  const guestTutorLimitReached = guestMode && guestMessagesUsed >= guestMessageLimit;

  const draftBaseStateRef = useRef<Record<string, DraftBase>>({});
  const draftDebounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const draftVersionCounterRef = useRef<Record<string, number>>({});
  const latestState = {
    sessionId,
    learnerId,
    pinnedReleaseId,
    messages,
    surfaces,
    widgetErrors,
    dirtyDraftOverlay,
    incompleteTurn,
    runningTurn,
    isDesktop,
    composerInput,
    assessmentLock,
    tutorBusy,
    guestTutorLimitReached,
  };
  const stateRef = useRef(latestState);
  stateRef.current = latestState;

  // Updates the ref too, so a save that finishes before the next render sees the newest edit
  const replaceDraftOverlay = useCallback((next: Record<string, Record<string, unknown>>) => {
    stateRef.current = { ...stateRef.current, dirtyDraftOverlay: next };
    setDirtyDraftOverlay(next);
  }, []);

  const cancelDraftSave = useCallback((surfaceId: string): boolean => {
    const timer = draftDebounceTimersRef.current.get(surfaceId);
    if (!timer) return false;
    clearTimeout(timer);
    draftDebounceTimersRef.current.delete(surfaceId);
    return true;
  }, []);

  const clearDraft = useCallback(
    (surfaceId: string) => {
      cancelDraftSave(surfaceId);
      const { sessionId: sid, learnerId: lid, dirtyDraftOverlay: overlay } = stateRef.current;
      if (overlay[surfaceId]) {
        const next = { ...overlay };
        delete next[surfaceId];
        replaceDraftOverlay(next);
      }
      setDraftConflicts((prev) => {
        if (!prev[surfaceId]) return prev;
        const next = { ...prev };
        delete next[surfaceId];
        return next;
      });
      if (lid && sid) clearLocalSurfaceDraft(lid, sid, surfaceId);
    },
    [cancelDraftSave, replaceDraftOverlay]
  );

  // Shows a full set of server surfaces and keeps the unsaved edits that still apply to them
  const applyServerSurfaces = useCallback(
    (
      next: PersistedSurfaceDTO[],
      errors: StepWidgetLoadErrorDTO[],
      scope: { learnerId: string; sessionId: string }
    ) => {
      const drafts = reconcileDrafts({
        surfaces: next,
        overlay: stateRef.current.dirtyDraftOverlay,
        bases: draftBaseStateRef.current,
        readStored: (id) => readLocalSurfaceDraft(scope.learnerId, scope.sessionId, id),
        failedSurfaceIds: new Set(
          errors.flatMap((e) => [makeStageSurfaceId(e.assetId), makeInlineSurfaceId(e.assetId)])
        ),
      });
      for (const id of drafts.discarded) {
        clearDraft(id);
        clearLocalSurfaceDraft(scope.learnerId, scope.sessionId, id);
      }
      draftBaseStateRef.current = drafts.bases;
      replaceDraftOverlay(drafts.overlay);
      setSurfaces(next);
      setWidgetErrors(errors);
      if (drafts.contentReplaced) setDraftSyncNotice(CONTENT_REPLACED_NOTICE);
    },
    [clearDraft, replaceDraftOverlay]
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

  const openTutorSheet = useCallback(() => {
    if (stateRef.current.isDesktop) return;
    savedLessonScrollTopRef.current = lessonScrollRef.current?.scrollTop ?? 0;
    savedFocusBeforeSheetRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTutorSheetOpen(true);
    requestAnimationFrame(() => {
      (composerRef.current ?? tutorSheetRef.current)?.focus({ preventScroll: true });
      chatEndRef.current?.scrollIntoView({ block: 'nearest' });
    });
  }, []);

  const closeTutorSheet = useCallback(() => {
    setTutorSheetOpen(false);
    const savedScroll = savedLessonScrollTopRef.current;
    const returnFocusEl = savedFocusBeforeSheetRef.current ?? openTutorSheetBtnRef.current;
    requestAnimationFrame(() => {
      if (lessonScrollRef.current) {
        lessonScrollRef.current.scrollTop = savedScroll;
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

  const hydrateFromSession = useCallback((data: SessionStateResponse) => {
    if (data.learnerId) {
      ensureBrowserDraftScopeForLearner(data.learnerId);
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
    setProgress(data.progress ?? null);
    setLessonView(data.lessonView ?? 'step');
    setQuizQuestionIndex(data.quizQuestionIndex ?? 0);
    setQuizQuestions(data.quizQuestions ?? []);
    setNextStep(data.nextStep ?? null);

    const hydratedMessages = data.messages ?? [];
    if (!hasHydratedRef.current) {
      hasHydratedRef.current = true;
      const lastAssistant = [...hydratedMessages]
        .reverse()
        .find((m) => m.role === 'assistant');
      lastAnnouncedMessageIdRef.current = lastAssistant?.id ?? null;
    }
    setMessages(hydratedMessages);
    setCitations(data.citations ?? []);

    applyServerSurfaces(data.surfaces ?? [], data.widgetErrors ?? [], data);
    setRunningTurn(data.runningTurn ?? null);

    const inc: TurnSummaryDTO | null | undefined = data.latestIncompleteTurn;
    if (inc && (inc.status === 'incomplete_length' || inc.status === 'incomplete_empty')) {
      setIncompleteTurn({
        logicalTurnId: inc.logicalTurnId,
        submissionId: inc.submissionId ?? undefined,
        showAnotherWay: Boolean(inc.showAnotherWay),
        status: inc.status,
      });
    } else {
      setIncompleteTurn(null);
    }
  }, [applyServerSurfaces]);

  // Announce newly committed Tutor messages (replies or step openers) politely to screen readers
  useEffect(() => {
    if (!hasHydratedRef.current || messages.length === 0) return;
    const latestAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    if (!latestAssistant || latestAssistant.id === lastAnnouncedMessageIdRef.current) return;
    lastAnnouncedMessageIdRef.current = latestAssistant.id;
    const text = getMessagePlainText(latestAssistant).trim();
    if (text) {
      setLiveAnnouncement((prev) => {
        const next = `Tutor: ${text}`;
        return prev === next ? `${next}\u200B` : next;
      });
    }
  }, [messages]);

  /** A silent refresh that fails leaves the Lesson on screen and only shows a notice. */
  const fetchSession = useCallback(
    async (silent = false): Promise<SessionStateResponse | 'failed' | 'superseded'> => {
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
          ? await requestLessonSession(lessonId, 'GET')
          : await fetchLessonSessionOnce(lessonId, isGuest);
        if (epoch !== navigationEpochRef.current) return 'superseded';
        if (status === 401) {
          window.location.href = `/sign-in?returnTo=${encodeURIComponent(`/lessons/${lessonId}`)}`;
          return 'failed';
        }
        if (status >= 200 && status < 300 && body) {
          const sessionData = body as SessionStateResponse;
          hydrateFromSession(sessionData);
          setRefreshError(null);

          // Apply `/lessons/[lessonId]?beat=<beatId>` or `?step=<1..N>` deep-link once on initial load.
          if (!silent && (initialBeatId || initialStepNumber !== null)) {
            const deepLinkKey = `${lessonId}::${initialBeatId ?? ''}::${initialStepNumber ?? ''}`;
            const targetBeatIndex = resolveDeepLinkBeatIndex(sessionData.beats ?? [], {
              beatId: initialBeatId,
              stepNumber: initialStepNumber,
            });
            if (targetBeatIndex !== null && appliedDeepLinkKeyRef.current !== deepLinkKey) {
              appliedDeepLinkKeyRef.current = deepLinkKey;
              const alreadyOnTarget =
                (sessionData.lessonView ?? 'step') === 'step' &&
                (sessionData.progress?.currentBeatIndex ?? 0) === targetBeatIndex;
              if (!alreadyOnTarget && sessionData.sessionId) {
                try {
                  const navRes = await fetch('/api/lesson/progress', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      sessionId: sessionData.sessionId,
                      action: 'go_to_beat',
                      beatIndex: targetBeatIndex,
                    }),
                  });
                  const navBody = (await navRes.json().catch(() => null)) as
                    | ({
                        progress?: LessonProgressDTO;
                        lessonView?: LessonViewMode;
                        quizQuestionIndex?: number;
                        pinnedContentReleaseId?: string;
                        surfaces?: PersistedSurfaceDTO[];
                        messages?: UIMessage[];
                        widgetErrors?: StepWidgetLoadErrorDTO[];
                        error?: string;
                      } & Record<string, unknown>)
                    | null;
                  if (epoch !== navigationEpochRef.current) return 'superseded';
                  if (navRes.status === 403 && navBody?.error === 'assessment_lock_active') {
                    // During an active assessment lock, move to the requested step read-only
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
                  } else if (navRes.ok && navBody) {
                    if (navBody.progress) setProgress(navBody.progress);
                    setLessonView(navBody.lessonView ?? 'step');
                    if (typeof navBody.quizQuestionIndex === 'number') {
                      setQuizQuestionIndex(navBody.quizQuestionIndex);
                    }
                    if (Array.isArray(navBody.messages)) {
                      setMessages(navBody.messages);
                    }
                    if (Array.isArray(navBody.surfaces)) {
                      applyServerSurfaces(navBody.surfaces, navBody.widgetErrors ?? [], {
                        learnerId: sessionData.learnerId,
                        sessionId: sessionData.sessionId,
                      });
                    } else if (navBody.widgetErrors !== undefined) {
                      setWidgetErrors(navBody.widgetErrors);
                    }
                    if (navBody.pinnedContentReleaseId) {
                      setPinnedReleaseId(navBody.pinnedContentReleaseId);
                    }
                  }
                } catch {
                  // Leave hydrated session intact if deep-link navigation hits transient error
                }
              }
              pendingHeadingFocusRef.current = true;
              setFocusRequestSeq((n) => n + 1);
            }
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
      if (silent) setRefreshError(failure);
      else setSessionError(failure);
      return 'failed';
    },
    [lessonId, isGuest, initialBeatId, initialStepNumber, hydrateFromSession, applyServerSurfaces]
  );

  // After a reload during a reply, check back until the server has finished it
  useEffect(() => {
    if (!runningTurn || isStreaming) return;
    const timer = setTimeout(() => void fetchSession(true), 4_000);
    return () => clearTimeout(timer);
  }, [runningTurn, isStreaming, fetchSession]);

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

  const checkAssessmentLockStatus = useCallback(async () => {
    setCheckingLock(true);
    try {
      const res = await fetch('/api/assessments/gate-status', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!res.ok) return;
      const status = (await res.json()) as AssessmentGateStatusDTO;
      setAssessmentLock(status.activeAttempt ?? null);
    } catch {
      // Ignore transient network errors; existing banner/draft stays intact
    } finally {
      setCheckingLock(false);
    }
  }, []);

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
    void fetchSession(false);
    return () => {
      clearStillWorkingTimer();
      activeAbortRef.current?.abort();
      for (const timer of draftDebounceTimersRef.current.values()) {
        clearTimeout(timer);
      }
    };
  }, [fetchSession, clearStillWorkingTimer]);

  // Keep latest Tutor message scrolled into view inside the Tutor pane
  useEffect(() => {
    if (isDesktop || tutorSheetOpen) {
      chatEndRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [messages.length, streamingAssistantText, isStreaming, isDesktop, tutorSheetOpen]);

  // Auto-grow Tutor composer height so multi-line questions expand cleanly without clipping
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
    }
  }, [composerInput, isDesktop, tutorSheetOpen, guestTutorLimitReached, loading]);

  // Optimistic Draft Synchronization (PATCH + 409 3-way merge / conflict UI)
  const syncSurfaceDraft = useCallback(
    async (
      surfaceId: string,
      options?: {
        overrideRevision?: number;
        overridePatch?: Record<string, unknown>;
        activeStageTab?: boolean;
        keepalive?: boolean;
      }
    ) => {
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
              }),
            });

        if (res.ok) {
          const okBody = (await res.json()) as SurfaceStatePatchResponse;
          setSurfaces((prev) =>
            prev.map((s) => (s.surfaceId === surfaceId ? okBody.surface : s))
          );
          draftBaseStateRef.current[surfaceId] = {
            ...draftBaseFromSurface(okBody.surface),
            revision: okBody.revision,
            ...(okBody.state ? { state: okBody.state } : {}),
          };
          setDraftConflicts((prev) => {
            if (!prev[surfaceId]) return prev;
            const next = { ...prev };
            delete next[surfaceId];
            return next;
          });

          if ((draftVersionCounterRef.current[surfaceId] ?? 0) === versionAtStart) {
            clearDraft(surfaceId);
          }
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
            stateRef.current.dirtyDraftOverlay[surfaceId] ?? patchToSend ?? {};
          const outcome = resolveSaveConflict({ base: baseEntry, patch: latestPatch, server });

          if (outcome.kind === 'conflict') {
            setDraftConflicts((prev) => ({
              ...prev,
              [surfaceId]: {
                surfaceId,
                currentRevision: server.revision,
                currentState: server.state,
                currentSurface: conflictBody.surface,
                localPatch: latestPatch,
                conflicts: outcome.conflicts,
              },
            }));
            return;
          }

          setSurfaces((prev) =>
            prev.map((s) => (s.surfaceId === surfaceId ? conflictBody.surface : s))
          );
          draftBaseStateRef.current[surfaceId] = server;
          if (outcome.kind === 'resend') {
            setDraftSyncNotice('Merged updates cleanly with latest saved state.');
            await syncSurfaceDraft(surfaceId, {
              overrideRevision: server.revision,
              overridePatch: outcome.patch,
            });
            return;
          }
          clearDraft(surfaceId);
          if (outcome.kind === 'content-replaced') setDraftSyncNotice(CONTENT_REPLACED_NOTICE);
        }
      } catch {
        // Keep local draft intact in browser storage for retry
      }
    },
    [extractAssessmentLockFrom403, clearDraft]
  );

  const scheduleDraftSave = useCallback(
    (surfaceId: string) => {
      cancelDraftSave(surfaceId);
      const timer = setTimeout(() => {
        draftDebounceTimersRef.current.delete(surfaceId);
        void syncSurfaceDraft(surfaceId);
      }, 450);
      draftDebounceTimersRef.current.set(surfaceId, timer);
    },
    [cancelDraftSave, syncSurfaceDraft]
  );

  // Flush dirty drafts via `fetch(..., { keepalive: true })` on visibilitychange (hidden) & pagehide
  useEffect(() => {
    const flushAllDirty = () => {
      const { sessionId: sid, surfaces: curSurfaces, dirtyDraftOverlay: curOverlay } =
        stateRef.current;
      if (!sid) return;
      for (const [surfaceId, patch] of Object.entries(curOverlay)) {
        if (!patch || Object.keys(patch).length === 0) continue;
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
  }, []);

  const handleDraftChange = useCallback(
    (surfaceId: string, draftPatch: Record<string, unknown>) => {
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

      scheduleDraftSave(surfaceId);
    },
    [replaceDraftOverlay, scheduleDraftSave]
  );

  const handleResolveConflictKeepLocal = useCallback(
    async (surfaceId: string) => {
      const conflict = draftConflicts[surfaceId];
      if (!conflict) return;
      await syncSurfaceDraft(surfaceId, {
        overrideRevision: conflict.currentRevision,
        overridePatch: stateRef.current.dirtyDraftOverlay[surfaceId] ?? conflict.localPatch,
      });
    },
    [draftConflicts, syncSurfaceDraft]
  );

  const handleResolveConflictUseServer = useCallback(
    (surfaceId: string) => {
      const conflict = draftConflicts[surfaceId];
      if (!conflict) return;
      setSurfaces((prev) =>
        prev.map((s) => (s.surfaceId === surfaceId ? conflict.currentSurface : s))
      );
      draftBaseStateRef.current[surfaceId] = {
        ...draftBaseFromSurface(conflict.currentSurface),
        revision: conflict.currentRevision,
        state: conflict.currentState,
      };
      clearDraft(surfaceId);
    },
    [draftConflicts, clearDraft]
  );

  // Server-evaluated interactive widget RPC caller (`POST /api/a2ui/rpc`).
  // `usesDraft`: the request carries the learner's unsaved edit, so a success replaces that edit.
  const invokeSurfaceRpc = useCallback(
    async (
      req: Omit<RpcRequest, 'sessionId'>,
      options?: { usesDraft?: boolean }
    ): Promise<RpcResponse> => {
      const { sessionId: sid, pinnedReleaseId: releaseId, surfaces: curSurfaces } =
        stateRef.current;
      if (!sid) throw new Error('Lesson session not initialized');

      const { surfaceId } = req;
      const authoredSha =
        draftBaseStateRef.current[surfaceId]?.authoredContentSha256 ??
        curSurfaces.find((s) => s.surfaceId === surfaceId)?.authoredContentSha256;
      const versionAtStart = draftVersionCounterRef.current[surfaceId] ?? 0;
      const heldSave = options?.usesDraft ? cancelDraftSave(surfaceId) : false;
      let succeeded = false;

      try {
        const res = await fetch('/api/a2ui/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sid,
            ...req,
            ...(authoredSha ? { expectedAuthoredContentSha256: authoredSha } : {}),
            ...(releaseId ? { expectedContentReleaseId: releaseId } : {}),
          }),
        });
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
        if (res.status === 409 && body?.error === 'surface_stale_conflict' && body.surface) {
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
          throw new Error(
            describeRequestError(body, "That didn't go through. Try again.", res.status)
          );
        }

        succeeded = true;
        setSurfaces((prev) => prev.map((s) => (s.surfaceId === surfaceId ? body.surface : s)));
        draftBaseStateRef.current[surfaceId] = {
          ...draftBaseFromSurface(body.surface),
          revision: body.revision,
        };
        if (
          options?.usesDraft &&
          (draftVersionCounterRef.current[surfaceId] ?? 0) === versionAtStart
        ) {
          clearDraft(surfaceId);
        }
        return body;
      } finally {
        if (heldSave && !succeeded) scheduleDraftSave(surfaceId);
      }
    },
    [
      extractAssessmentLockFrom403,
      applyServerSurfaces,
      fetchSession,
      cancelDraftSave,
      clearDraft,
      scheduleDraftSave,
    ]
  );

  const handleStepSimulation = useCallback(
    async (
      surfaceId: string,
      args: {
        action: 'step' | 'inject' | 'reset' | 'run_config';
        event?: string;
        config?: SimulationConfigDraft;
      }
    ) => {
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: makeClientId('sim_sub'),
          fn: 'stepSimulation',
          args: args as unknown as Record<string, unknown>,
        },
        { usesDraft: args.action === 'run_config' }
      );
    },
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

  // The server checks these files but does not save them, so the draft stays and saves as usual
  const handleValidateConfig = useCallback(
    (surfaceId: string, args: { files: Record<string, string>; activeFileId: string | null }) =>
      invokeSurfaceRpc({
        surfaceId,
        submissionId: makeClientId('cfg_val'),
        fn: 'validateConfig',
        args: currentBeatIdRef.current ? { ...args, beatId: currentBeatIdRef.current } : args,
      }),
    [invokeSurfaceRpc]
  );

  const handleCommitScenarioStage = useCallback(
    async (surfaceId: string, args: { stageId: string; choiceId: string }) => {
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: makeClientId('scn_sub'),
          fn: 'commitScenarioStage',
          args,
        },
        { usesDraft: true }
      );
    },
    [invokeSurfaceRpc]
  );

  const handleResetScenarioWalkthrough = useCallback(
    async (surfaceId: string) => {
      await invokeSurfaceRpc(
        {
          surfaceId,
          submissionId: makeClientId('scn_rst'),
          fn: 'commitScenarioStage',
          args: { action: 'reset' },
        },
        { usesDraft: true }
      );
    },
    [invokeSurfaceRpc]
  );

  const handleOpenCitation = useCallback((index: number, pill: HTMLElement) => {
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current !== pill && card?.matches(':popover-open')) {
      card.hidePopover();
    }
    citationPillRef.current = pill;
    setActiveCitationIndex(index);
  }, []);

  const executeTutorTurn = useCallback(
    async (params: {
      userText?: string;
      /** The learner typed `userText`, so it goes back in the composer if it is not saved. */
      typed?: boolean;
      logicalTurnId: string;
      retry: boolean;
      showAnotherWay?: boolean;
      submissionId?: string;
      widgetEvent?: WidgetActionEvent;
    }) => {
      if (!sessionId || activeTurnRef.current) return;

      setTurnError(null);
      setStatusNotice(null);
      setStreamingAssistantText('');
      setIsStreaming(true);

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

      const { messages: messagesBefore, incompleteTurn: incompleteBefore } = stateRef.current;
      let optimisticUserMsg: UIMessage | null = null;
      if (!params.retry && params.userText) {
        optimisticUserMsg = {
          id: makeClientId('usr'),
          role: 'user',
          parts: [{ type: 'text', text: params.userText }],
        };
        setMessages((prev) => [...prev, optimisticUserMsg!]);
      }

      if (params.retry) {
        setIncompleteTurn(null);
      }

      const projections = buildSurfaceProjections(
        stateRef.current.surfaces,
        stateRef.current.dirtyDraftOverlay
      );

      let reply = '';
      let turnStatus: DataTurnStatusPayload | null = null;
      let saved = false;
      let stopped = false;
      let failure: string | null = null;
      let refresh = true;

      try {
        const res = await fetch('/api/tutor', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            sessionId,
            logicalTurnId: params.logicalTurnId,
            retry: params.retry,
            ...(params.showAnotherWay ? { showAnotherWay: true } : {}),
            ...(params.submissionId ? { submissionId: params.submissionId } : {}),
            ...(params.widgetEvent ? { widgetEvent: params.widgetEvent } : {}),
            ...(projections.length > 0 ? { surfaceProjections: projections } : {}),
            messages: optimisticUserMsg ? [optimisticUserMsg] : [],
          }),
        });

        const serverTurnId = res.headers.get('X-Introspect-Turn-Id');
        if (serverTurnId) {
          activeTurn.turnId = serverTurnId;
        }

        if (res.status === 204) {
          stopped = true;
        } else if (!res.ok) {
          const errJson = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const lockInfo = res.status === 403 ? extractAssessmentLockFrom403(errJson) : null;
          const notice =
            res.status === 429 || res.status === 503 ? extractDegradationNotice(errJson) : null;
          if (errJson?.code === 'TURN_FENCED') {
            stopped = true;
          } else if (lockInfo) {
            setAssessmentLock(lockInfo);
            refresh = false;
          } else if (
            isGuestMessageLimitPayload(errJson) ||
            notice?.mode === 'guest_limit_reached'
          ) {
            setGuestMode(true);
            setGuestMessagesUsed((prev) => Math.max(prev, guestMessageLimit));
            setDegradationNotice(null);
            refresh = false;
          } else if (notice) {
            setDegradationNotice(notice);
            refresh = false;
          } else {
            failure = describeRequestError(
              errJson,
              "The Tutor couldn't reply. Try again.",
              res.status
            );
          }
        } else {
          setDegradationNotice(null);
          if ((res.headers.get('content-type') ?? '').includes('application/json')) {
            saved = true;
          } else if (res.body) {
            // A widget that can't be built shows only the Tutor's plain explanation (#66)
            const result = await readTutorStream(res.body, {
              onText: (replySoFar) => {
                reply = replySoFar;
                setStreamingAssistantText(replySoFar);
              },
              onCitations: (incoming) => setCitations((prev) => mergeCitations(prev, incoming)),
              onSurface: (payload) =>
                setSurfaces((prev) => applyDataA2uiToSurfaces(prev, payload)),
            });
            turnStatus = result.turnStatus;
            saved = turnStatus !== null;
            if (result.errorText?.includes('GUEST_MESSAGE_LIMIT_REACHED')) {
              setGuestMode(true);
              setGuestMessagesUsed((prev) => Math.max(prev, guestMessageLimit));
              setDegradationNotice(null);
              failure = null;
              refresh = false;
            } else {
              failure = result.errorText ?? (saved ? null : TUTOR_REPLY_INTERRUPTED_MESSAGE);
            }
          } else {
            failure = TUTOR_REPLY_INTERRUPTED_MESSAGE;
          }
        }
      } catch {
        failure = TUTOR_REPLY_INTERRUPTED_MESSAGE;
      }

      try {
        if (controller.signal.aborted && !saved) stopped = true;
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

        const session = refresh ? await fetchSession(true) : 'failed';
        if (typeof session === 'object') {
          // The connection can drop after the save, so the saved conversation decides
          if (
            !saved &&
            params.userText &&
            learnerMessageWasSaved(messagesBefore, session.messages ?? [], params.userText)
          ) {
            saved = true;
            failure = null;
          }
          // The Retry banner or the "still replying" state already covers these
          if (
            failure === TUTOR_REPLY_INTERRUPTED_MESSAGE &&
            (params.retry || session.runningTurn?.logicalTurnId === params.logicalTurnId)
          ) {
            failure = null;
          }
        } else if (session === 'failed') {
          if (saved && reply) {
            setMessages((prev) => [
              ...prev,
              { id: makeClientId('ast'), role: 'assistant', parts: [{ type: 'text', text: reply }] },
            ]);
          } else if (!saved && optimisticUserMsg) {
            setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg!.id));
          }
          if (!saved && params.retry) setIncompleteTurn(incompleteBefore);
        }

        if (!saved && params.typed && params.userText) {
          setComposerInput((prev) => (prev.trim().length > 0 ? prev : params.userText!));
        }
        if (stopped) setStatusNotice('Reply stopped.');
        else if (failure) setTurnError(failure);
      } finally {
        clearStillWorkingTimer();
        activeAbortRef.current = null;
        activeTurnRef.current = null;
        setStreamingAssistantText('');
        setIsStreaming(false);
      }
    },
    [
      sessionId,
      stillWorkingDelayMs,
      guestMessageLimit,
      clearStillWorkingTimer,
      fetchSession,
      extractAssessmentLockFrom403,
    ]
  );

  const guestReturnTo =
    lessonView === 'complete' && nextStep?.href ? nextStep.href : `/lessons/${lessonId}`;

  const handleSendMessage = useCallback(
    (overrideText?: string, extra?: { widgetEvent?: WidgetActionEvent }) => {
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
      if (!overrideText) setComposerInput('');
      void executeTutorTurn({
        userText: trimmed,
        typed: !overrideText,
        logicalTurnId: makeClientId('lt'),
        retry: false,
        widgetEvent: extra?.widgetEvent,
      });
    },
    [executeTutorTurn]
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
      const { tutorBusy: curTutorBusy, sessionId: curSessionId, isDesktop: curIsDesktop } =
        stateRef.current;
      if (curTutorBusy || !curSessionId) return;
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
      const { tutorBusy: curTutorBusy, sessionId: curSessionId, isDesktop: curIsDesktop } =
        stateRef.current;
      if (curTutorBusy || !curSessionId) return;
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

    const stopRequest = fetch('/api/tutor/stop', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: sid,
        logicalTurnId: target.logicalTurnId,
        turnId: target.turnId,
      }),
    }).catch(() => {});
    if (activeTurn) {
      activeTurn.stopRequest = stopRequest;
      activeAbortRef.current?.abort();
    }
    await stopRequest;
    return true;
  }, [clearStillWorkingTimer]);

  const handleStopTurn = async () => {
    const startedHere = activeTurnRef.current !== null;
    // A turn started here finishes its own cleanup in executeTutorTurn
    if (!(await stopRunningReply()) || startedHere) return;
    setStatusNotice('Reply stopped.');
    await fetchSession(true);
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

  // Shared part of a successful step or quiz change
  const applyNavigation = useCallback(
    (
      body: {
        surfaces?: PersistedSurfaceDTO[];
        widgetErrors?: StepWidgetLoadErrorDTO[];
        pinnedContentReleaseId?: string;
      } | null,
      stoppedReply: boolean
    ) => {
      navigationEpochRef.current += 1;
      setRunningTurn(null);
      const { sessionId: sid, learnerId: lid, pinnedReleaseId: releaseId } = stateRef.current;
      if (Array.isArray(body?.surfaces)) {
        applyServerSurfaces(body.surfaces, body.widgetErrors ?? [], {
          learnerId: lid,
          sessionId: sid,
        });
      } else if (body?.widgetErrors !== undefined) {
        setWidgetErrors(body.widgetErrors);
      }
      const nextReleaseId = body?.pinnedContentReleaseId || releaseId;
      setPinnedReleaseId(nextReleaseId);
      if (stoppedReply || nextReleaseId !== releaseId) void fetchSession(true);
    },
    [applyServerSurfaces, fetchSession]
  );

  const applyLocalReadOnlyStep = useCallback(
    (targetBeatIndex: number) => {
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
      pendingHeadingFocusRef.current = true;
      setFocusRequestSeq((n) => n + 1);
    },
    [beats.length, lessonId]
  );

  const runStepNavigationAction = useCallback(
    async (
      payload:
        | { action: 'go_to_beat'; beatIndex: number }
        | { action: 'advance_beat'; beatIndex: number }
    ) => {
      if (progressBusy) return;
      const safeTotal = Math.max(1, beats.length);
      if (payload.beatIndex < 0 || payload.beatIndex >= safeTotal) return;
      const targetBeatIndex =
        payload.action === 'advance_beat'
          ? Math.min(safeTotal - 1, payload.beatIndex + 1)
          : payload.beatIndex;
      // Keep the lesson genuinely readable while an assessment lock is active without firing 403 mutations
      if (stateRef.current.assessmentLock) {
        applyLocalReadOnlyStep(targetBeatIndex);
        return;
      }
      if (!sessionId) return;
      setProgressBusy(true);
      setProgressError(null);
      try {
        const stoppedReply = await stopRunningReply();
        const res = await fetch('/api/lesson/progress', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            ...payload,
          }),
        });
        const body = (await res.json().catch(() => null)) as
          | ({
              progress?: LessonProgressDTO;
              lessonView?: LessonViewMode;
              quizQuestionIndex?: number;
              pinnedContentReleaseId?: string;
              surfaces?: PersistedSurfaceDTO[];
              messages?: UIMessage[];
              widgetErrors?: StepWidgetLoadErrorDTO[];
              error?: string;
            } & Record<string, unknown>)
          | null;
        if (res.status === 403) {
          const lockInfo = extractAssessmentLockFrom403(body);
          if (lockInfo) {
            setAssessmentLock(lockInfo);
            applyLocalReadOnlyStep(targetBeatIndex);
            return;
          }
        }
        if (!res.ok) {
          throw new Error(
            describeRequestError(body, "We couldn't change the step. Try again.", res.status)
          );
        }
        applyNavigation(body, stoppedReply);
        if (body?.progress) {
          setProgress(body.progress);
        }
        setLessonView(body?.lessonView ?? 'step');
        if (typeof body?.quizQuestionIndex === 'number') {
          setQuizQuestionIndex(body.quizQuestionIndex);
        }
        if (Array.isArray(body?.messages)) {
          setMessages(body.messages);
        }
        pendingHeadingFocusRef.current = true;
        setFocusRequestSeq((n) => n + 1);
      } catch (err) {
        setProgressError(err instanceof Error ? err.message : 'Unable to change step');
      } finally {
        setProgressBusy(false);
      }
    },
    [
      sessionId,
      progressBusy,
      beats.length,
      applyLocalReadOnlyStep,
      extractAssessmentLockFrom403,
      stopRunningReply,
      applyNavigation,
    ]
  );

  const handleGoToStep = useCallback(
    (targetBeatIndex: number) =>
      runStepNavigationAction({ action: 'go_to_beat', beatIndex: targetBeatIndex }),
    [runStepNavigationAction]
  );

  const handleAdvanceStep = useCallback(
    (fromBeatIndex: number) =>
      runStepNavigationAction({ action: 'advance_beat', beatIndex: fromBeatIndex }),
    [runStepNavigationAction]
  );

  const runQuizProgressAction = useCallback(
    async (
      payload:
        | { action: 'start_quiz'; questionIndex?: number }
        | { action: 'go_to_quiz_question'; questionIndex: number }
        | { action: 'complete_lesson' }
        | { action: 'retake_quiz' }
    ) => {
      if (!sessionId || progressBusy || stateRef.current.assessmentLock) return;
      setProgressBusy(true);
      setProgressError(null);

      if (payload.action === 'retake_quiz') {
        for (const { surfaceId } of quizQuestions) {
          clearDraft(surfaceId);
          delete draftBaseStateRef.current[surfaceId];
        }
      }

      try {
        const stoppedReply = await stopRunningReply();
        const res = await fetch('/api/lesson/progress', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, ...payload }),
        });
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
            return;
          }
        }
        if (!res.ok) {
          throw new Error(
            describeRequestError(body, "We couldn't update the quiz. Try again.", res.status)
          );
        }
        applyNavigation(body, stoppedReply);
        if (body?.progress) setProgress(body.progress);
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
        setProgressError(err instanceof Error ? err.message : 'Unable to update quiz state');
      } finally {
        setProgressBusy(false);
      }
    },
    [
      sessionId,
      progressBusy,
      quizQuestions,
      extractAssessmentLockFrom403,
      stopRunningReply,
      applyNavigation,
      clearDraft,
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
    void runQuizProgressAction({ action: 'retake_quiz' });
  }, [runQuizProgressAction]);

  const widgetCallbacks = useMemo<WidgetCallbacksValue>(
    () => ({
      onDraftChange: handleDraftChange,
      onRunSimulation: handleRunSimulation,
      onStepSimulation: handleStepSimulation,
      onSubmitConceptCheck: handleSubmitConceptCheck,
      onRevealConceptAnswer: handleRevealConceptAnswer,
      onValidateConfig: handleValidateConfig,
      onCommitScenarioStage: handleCommitScenarioStage,
      onResetScenarioWalkthrough: handleResetScenarioWalkthrough,
      onAskTutorAboutElement: handleAskTutorAboutElement,
      onTriggerCheckpoint: handleTriggerCheckpoint,
      isTutorStreaming: tutorBusy,
      citations,
      onOpenCitation: handleOpenCitation,
      dirtyDraftOverlay,
      hideInlineSources: true,
    }),
    [
      handleDraftChange,
      handleRunSimulation,
      handleStepSimulation,
      handleSubmitConceptCheck,
      handleRevealConceptAnswer,
      handleValidateConfig,
      handleCommitScenarioStage,
      handleResetScenarioWalkthrough,
      handleAskTutorAboutElement,
      handleTriggerCheckpoint,
      tutorBusy,
      citations,
      handleOpenCitation,
      dirtyDraftOverlay,
    ]
  );

  const currentBeatIndex = progress?.currentBeatIndex ?? 0;
  const totalBeats = progress?.totalBeats ?? Math.max(1, beats.length);
  const currentBeat = beats[currentBeatIndex] ?? beats[0];
  currentBeatIdRef.current = currentBeat?.beatId ?? null;
  const displayLessonTitle = useMemo(
    () => formatLearnerTitle(lessonTitle, lessonLearnerTitle),
    [lessonTitle, lessonLearnerTitle]
  );

  // Move focus to the active step / quiz / end heading and scroll top after user-initiated navigation
  useEffect(() => {
    if (!pendingHeadingFocusRef.current) return;
    pendingHeadingFocusRef.current = false;
    if (lessonScrollRef.current) {
      lessonScrollRef.current.scrollTop = 0;
    }
    const target =
      lessonView === 'quiz' && quizQuestions.length > 0
        ? quizHeadingRef.current
        : lessonView === 'complete'
          ? endHeadingRef.current
          : stepHeadingRef.current;
    target?.focus({ preventScroll: true });
  }, [focusRequestSeq, lessonView, currentBeatIndex, quizQuestionIndex, quizQuestions.length]);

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

  // Deduplicated named official documents shown under the step's widget
  const namedStepSources = useMemo(() => {
    const verified = citations.filter((c) => isAllowedOfficialUrl(c.citationUrl));
    if (verified.length === 0) return [];

    const byIndex = new Map(verified.map((c) => [c.index, c]));
    const prioritized: CitationRecord[] = [];
    const seenDocs = new Set<string>();

    const addUnique = (c: CitationRecord) => {
      const key = (c.docSlug || c.docTitle).trim().toLowerCase();
      if (!key || seenDocs.has(key)) return;
      seenDocs.add(key);
      prioritized.push(c);
    };

    for (const s of stepSurfaces) {
      for (const idx of extractSurfaceCitationIndices(s)) {
        const cit = byIndex.get(idx);
        if (cit) addUnique(cit);
      }
    }
    for (const c of verified) {
      addUnique(c);
    }
    return prioritized;
  }, [citations, stepSurfaces]);

  const stepStarters = currentBeat?.learner?.starters ?? [];

  const activeCitation = useMemo(
    () => citations.find((c) => c.index === activeCitationIndex),
    [citations, activeCitationIndex]
  );

  const renderConflictBanner = (surfaceId: string) => {
    const conflict = draftConflicts[surfaceId];
    if (!conflict) return null;
    return (
      <div
        role="alert"
        data-testid="draft-conflict-banner"
        data-surface-id={surfaceId}
        className="panel mb-4 border-warn p-4 text-ui"
      >
        <p className="font-medium text-ink">Draft conflict detected</p>
        <p className="mt-1 text-ink-muted">
          Another tab or device updated the same field while you were editing. Choose which version
          to keep:
        </p>
        <ul className="mt-2 space-y-1 text-note text-ink-muted">
          {conflict.conflicts.map((c) => (
            <li key={c.path}>
              <span className="font-mono text-ink">{c.path}</span>: yours{' '}
              <code className="rounded bg-raised px-1 text-accent">
                {formatConflictValue(c.localValue)}
              </code>{' '}
              vs server{' '}
              <code className="rounded bg-raised px-1 text-ink">
                {formatConflictValue(c.serverValue)}
              </code>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleResolveConflictKeepLocal(surfaceId)}
            data-testid="conflict-keep-local"
            className="btn-primary"
          >
            Keep my edit
          </button>
          <button
            type="button"
            onClick={() => handleResolveConflictUseServer(surfaceId)}
            data-testid="conflict-use-server"
            className="btn-secondary"
          >
            Use latest server state
          </button>
        </div>
      </div>
    );
  };

  const sheetCoversLesson = !isDesktop && tutorSheetOpen;

  // LEFT COLUMN: scrolling Lesson content + persistent bottom navigation bar
  const lessonColumn = (
    <div
      inert={sheetCoversLesson}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div
        ref={lessonScrollRef}
        data-testid="lesson-teaching-pane"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pt-2.5 pb-8 sm:px-7 sm:pt-3 sm:pb-8">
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
            completedBeats={progress?.completedBeats ?? []}
            lessonView={lessonView}
            progressBusy={progressBusy}
            onGoToStep={(idx) => void handleGoToStep(idx)}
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
              onSelectQuestion={handleSelectQuizQuestion}
              onGoToStep={(beatIndex) => void handleGoToStep(beatIndex)}
              onRetryLoad={() => void fetchSession(true)}
              onContinueInChat={handleContinueInChat}
              renderConflictBanner={renderConflictBanner}
            />
          ) : lessonView === 'complete' ? (
            <LessonEndScreen
              quizQuestions={quizQuestions}
              surfaces={surfaces}
              nextStep={nextStep}
              busy={progressBusy}
              isGuest={guestMode}
              headingRef={endHeadingRef}
              onGoToStep={(beatIndex) => void handleGoToStep(beatIndex)}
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
              draftSyncNotice={draftSyncNotice}
              assessmentLocked={Boolean(assessmentLock)}
              stepHeadingRef={stepHeadingRef}
              onOpenCitation={handleOpenCitation}
              onRetryLoad={() => void fetchSession(true)}
              onContinueInChat={handleContinueInChat}
              renderConflictBanner={renderConflictBanner}
            />
          )}
        </div>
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
        assessmentLocked={Boolean(assessmentLock)}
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

  // RIGHT COLUMN (>= 1024px, ~400px) / MODAL SHEET (< 1024px): Tutor
  const hasLearnerMessages = messages.some((m) => m.role === 'user');
  const tutorInner = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-pane">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            data-testid="tutor-status-dot"
            className={`h-2 w-2 shrink-0 rounded-full ${
              assessmentLock ? 'bg-warn' : 'bg-ok'
            }`}
          />
          <h2 className="text-body font-semibold text-ink">Tutor</h2>
          {assessmentLock && (
            <span
              data-testid="tutor-paused-badge"
              className="tag border-warn/40 bg-warn/10 text-warn"
            >
              Paused
            </span>
          )}
          {guestMode && (
            <span
              data-testid="guest-tutor-remaining"
              className="tag border-accent/30 bg-surface text-ink-muted"
            >
              {Math.max(0, guestMessageLimit - guestMessagesUsed)} of {guestMessageLimit} free left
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

      {!isDesktop && tutorSheetOpen && assessmentLock && (
        <AssessmentLockBanner
          lock={assessmentLock}
          checking={checkingLock}
          onCheckAgain={() => void checkAssessmentLockStatus()}
        />
      )}

      {!isDesktop && tutorSheetOpen && degradationNotice && (
        <DegradationNotice
          mode={degradationNotice.mode}
          message={degradationNotice.message}
          retryAfterSeconds={degradationNotice.retryAfterSeconds}
          onDismiss={() => setDegradationNotice(null)}
        />
      )}

      {/* Chat Transcript */}
      <div
        ref={tutorScrollRef}
        data-testid="tutor-scroll-container"
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        <div aria-label="Tutor conversation" className="flex flex-col gap-4">
          {(() => {
            let lastStepBeatId: string | null = null;
            let renderedCount = 0;

            return messages.map((msg) => {
              const isUser = msg.role === 'user';
              const text = getMessagePlainText(msg);
              if (!text) return null;

              const opener = !isUser && isOpenerMessage(msg);
              const openerBeatId = opener ? extractOpenerBeatId(msg) : null;
              const matchedBeat = openerBeatId ? beatById.get(openerBeatId) : undefined;
              const showStepDivider =
                renderedCount > 0 &&
                Boolean(openerBeatId && matchedBeat && openerBeatId !== lastStepBeatId);

              if (openerBeatId) {
                lastStepBeatId = openerBeatId;
              }
              renderedCount += 1;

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
                    <div
                      data-testid="message-user"
                      data-message-kind="user"
                      className="flex justify-end"
                    >
                      <span className="sr-only">You said</span>
                      <p className="max-w-[85%] rounded-2xl border border-line/60 bg-raised px-3.5 py-2 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                        {text}
                      </p>
                    </div>
                  ) : opener ? (
                    <div
                      data-testid="message-assistant"
                      data-message-kind="opener"
                      className="rounded-xl bg-surface px-4 py-3.5"
                    >
                      <span className="sr-only">Tutor said</span>
                      {hasLearnerMessages && (
                        <p aria-hidden="true" className="mb-1.5 text-note font-semibold text-accent/90">
                          Tutor
                        </p>
                      )}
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
                      className="flex flex-col gap-1"
                    >
                      <span className="sr-only">Tutor said</span>
                      <p aria-hidden="true" className="text-note font-medium text-accent/80">
                        Tutor
                      </p>
                      <CitationText
                        text={text}
                        citations={citations}
                        onOpenCitation={handleOpenCitation}
                        compact
                      />
                    </div>
                  )}
                </React.Fragment>
              );
            });
          })()}

          {isStreaming && streamingAssistantText && (
            <div data-testid="message-assistant-streaming" className="flex flex-col gap-1">
              <p aria-hidden="true" className="text-note font-medium text-accent/80">
                Tutor
              </p>
              <CitationText
                text={streamingAssistantText}
                citations={citations}
                onOpenCitation={handleOpenCitation}
                compact
              />
            </div>
          )}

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

          {turnError && !tutorBusy && (
            <div role="alert" data-testid="tutor-turn-error" className="panel border-bad p-4 text-ui text-bad">
              {turnError.includes('GUEST_MESSAGE_LIMIT_REACHED') ? (
                <div className="space-y-3 text-ink">
                  <p>{GUEST_MESSAGE_LIMIT_COPY}</p>
                  <div className="flex flex-wrap items-center gap-3">
                    <Link
                      href={`/sign-up?returnTo=${encodeURIComponent(guestReturnTo)}`}
                      className="btn-primary"
                    >
                      Create a free account
                    </Link>
                    <Link
                      href={`/sign-in?returnTo=${encodeURIComponent(guestReturnTo)}`}
                      className="btn-quiet"
                    >
                      Sign in
                    </Link>
                  </div>
                </div>
              ) : (
                turnError
              )}
            </div>
          )}

          <div ref={chatEndRef} />
        </div>
      </div>

      {/* Per-Step Suggested Questions + "Show me another way" + Composer (or Guest Free-Account Prompt after 5 messages) */}
      <div className="shrink-0 border-t border-line bg-surface-pane px-4 py-2.5">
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
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href={`/sign-up?returnTo=${encodeURIComponent(guestReturnTo)}`}
                data-testid="guest-tutor-signup-link"
                className="btn-primary"
              >
                Create a free account
              </Link>
              <Link
                href={`/sign-in?returnTo=${encodeURIComponent(guestReturnTo)}`}
                data-testid="guest-tutor-signin-link"
                className="btn-quiet"
              >
                Sign in
              </Link>
            </div>
          </div>
        ) : (
          <>
            {lessonView === 'step' && (
              <div className="mb-3">
                {stepStarters.length > 0 && (
                  <div>
                    <p className="mb-0.5 text-note text-ink-faint">Try asking</p>
                    <div
                      aria-label="Suggested questions"
                      data-testid="tutor-starters"
                      className="flex flex-col"
                    >
                      {stepStarters.map((prompt, idx) => (
                        <button
                          key={`${currentBeat?.beatId ?? currentBeatIndex}-${idx}`}
                          type="button"
                          disabled={Boolean(assessmentLock) || tutorBusy}
                          onClick={() => handleSendMessage(prompt)}
                          data-testid={`tutor-starter-${idx}`}
                          className="group -mx-2 flex min-h-10 items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-ui text-ink-body transition-colors hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <span className="min-w-0 flex-1 break-words">{prompt}</span>
                          <ArrowUpRight
                            aria-hidden="true"
                            className="size-4 shrink-0 text-ink-faint transition-colors group-hover:text-accent"
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className={stepStarters.length > 0 ? 'mt-2' : ''}>
                  <button
                    type="button"
                    disabled={Boolean(assessmentLock) || tutorBusy || !sessionId}
                    onClick={handleShowAnotherWay}
                    data-testid="show-another-way-button"
                    className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-line px-3.5 py-2.5 text-ui font-medium text-ink-body transition-colors hover:border-accent/50 hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Layers aria-hidden="true" className="size-4 shrink-0 text-accent/90" />
                    <span>Show me another way</span>
                  </button>
                </div>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
            >
              <div className="flex items-end gap-2 rounded-3xl border border-[#5e6b84] bg-canvas p-1.5 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent">
                <label htmlFor="lesson-tutor-composer" className="sr-only">
                  Ask about this step
                </label>
                <textarea
                  ref={composerRef}
                  id="lesson-tutor-composer"
                  rows={1}
                  value={composerInput}
                  onChange={(e) => setComposerInput(e.target.value)}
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
                  className="max-h-32 min-h-10 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-3 py-2 text-[16px] leading-normal text-ink outline-none lg:text-ui placeholder:text-ink-faint"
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
                        ? 'inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-accent px-5 py-2 text-ui leading-tight font-semibold text-canvas transition-colors hover:bg-accent-hover sm:min-h-10'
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
  );

  return (
    <WidgetCallbacksContext.Provider value={widgetCallbacks}>
      <div className="lesson-page flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
        <div className="shrink-0" inert={sheetCoversLesson}>
          {guestMode ? (
            <header
              data-testid="guest-lesson-header"
              className="sticky top-0 z-30 h-12 border-b border-line bg-canvas/95 backdrop-blur-sm sm:h-[3.25rem]"
            >
              <div className="page flex h-full items-center gap-3 sm:gap-6">
                <Logo />
                <div className="ml-auto flex items-center gap-2.5 sm:gap-4">
                  <Link
                    href={`/sign-in?returnTo=${encodeURIComponent(guestReturnTo)}`}
                    className="btn-quiet whitespace-nowrap"
                  >
                    Sign in
                  </Link>
                  <Link
                    href={`/sign-up?returnTo=${encodeURIComponent(guestReturnTo)}`}
                    data-testid="guest-header-signup-link"
                    className="btn-secondary !min-h-9 px-3 text-note whitespace-nowrap sm:!min-h-9 sm:px-4 sm:text-ui"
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

        {assessmentLock && (isDesktop || !tutorSheetOpen) && (
          <AssessmentLockBanner
            lock={assessmentLock}
            checking={checkingLock}
            onCheckAgain={() => void checkAssessmentLockStatus()}
          />
        )}

        {degradationNotice && (isDesktop || !tutorSheetOpen) && (
          <DegradationNotice
            mode={degradationNotice.mode}
            message={degradationNotice.message}
            retryAfterSeconds={degradationNotice.retryAfterSeconds}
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
          id="main-content"
          tabIndex={-1}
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
                        className="btn-primary"
                      >
                        Create a free account
                      </Link>
                      <Link
                        href={`/sign-in?returnTo=${encodeURIComponent(`/lessons/${lessonId}`)}`}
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
                  className="fixed inset-0 z-50 flex flex-col justify-end bg-canvas/75"
                >
                  <div
                    ref={tutorSheetRef}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Tutor"
                    data-testid="tutor-sheet"
                    className="flex h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-line bg-surface-pane"
                  >
                    {tutorInner}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </main>

        <SourceCard citation={activeCitation} />
      </div>
    </WidgetCallbacksContext.Provider>
  );
}
