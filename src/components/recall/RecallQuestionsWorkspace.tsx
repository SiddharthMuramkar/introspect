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
import type { UIMessage } from 'ai';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type {
  CitationRecord,
  LessonQuizQuestionMetaDTO,
  PersistedSurfaceDTO,
  RpcResponse,
  StepWidgetLoadErrorDTO,
  StoredMessageStatus,
} from '@/lib/contracts';
import { buildSurfaceProjections, mergeCitations } from '@/lib/a2ui/client-surface-utils';
import {
  DEFAULT_TUTOR_SILENCE_TIMEOUT_MS,
  TUTOR_REPLY_INTERRUPTED_MESSAGE,
  TutorStreamSilenceError,
  buildOrderedTutorTranscript,
  describeRequestError,
  extractDegradationNotice,
  readTutorStream,
  type DegradationNoticeState,
  type LiveStreamingTurnItem,
  type LocalInterruptedTurnState,
} from '@/lib/a2ui/workspace-client';
import {
  LessonActionError,
  createDoubleClickGuard,
} from '@/lib/a2ui/step-resilience';
import {
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from '@/components/a2ui/ccaf-catalog-react';
import { SignedOutInlineMessage } from '@/components/a2ui/widgets/shared';
import { trapDialogTabKey } from '@/components/assessments/runner-sync';
import { TopNav } from '@/components/chrome/TopNav';
import { CitationText } from '@/components/lesson/CitationText';
import { DegradationNotice } from '@/components/lesson/DegradationNotice';
import {
  LESSON_BOTTOM_BAR_SHELL_CLASS,
  MOBILE_ASK_TUTOR_BUTTON_CLASS,
  MOBILE_ASK_TUTOR_FULL_WIDTH_BUTTON_CLASS,
  TUTOR_COMPOSER_SHELL_CLASS,
  TUTOR_COMPOSER_TEXTAREA_CLASS,
} from '@/components/lesson/lesson-chrome-styles';
import {
  LessonEndScreen,
  LessonQuizPanel,
  computeLessonQuizProgress,
} from '@/components/lesson/LessonQuizPanel';
import { SOURCE_CARD_ID, SourceCard } from '@/components/lesson/SourceCard';
import { useTutorUsage } from '@/components/lesson/useTutorUsage';
import { readTutorUsageHeaders } from '@/lib/limits/tutor-usage';
import { normalizeRecallExamId } from '@/lib/recall/links';
import type {
  RecallAnswerRevealDTO,
  RecallQuestionMetaDTO,
  RecallSessionStateDTO,
} from '@/lib/recall/types';
import { isUserMessageWithinLimit, TUTOR_MESSAGE_TOO_LONG_MESSAGE } from '@/lib/tutor/message-limits';
import {
  computeNextTutorPinnedState,
  measureTutorScrolledNearEnd,
} from '@/lib/tutor/scroll-helpers';

export interface RecallQuestionsWorkspaceProps {
  initialSession: RecallSessionStateDTO;
  initialMessages: UIMessage[];
  initialMessageSeqs?: Record<string, number>;
  initialMessageStatuses?: Record<string, StoredMessageStatus>;
  initialCitations: CitationRecord[];
  learnerEmail: string | null;
  examId?: string;
  courseHref?: string;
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

export function RecallQuestionsWorkspace({
  initialSession,
  initialMessages,
  initialMessageSeqs = {},
  initialMessageStatuses = {},
  initialCitations,
  learnerEmail,
  examId,
  courseHref = '/course',
}: RecallQuestionsWorkspaceProps) {
  const resolvedExamId = normalizeRecallExamId(examId ?? initialSession.examId);
  const [sessionId] = useState(initialSession.sessionId);
  const [questions, setQuestions] = useState<RecallQuestionMetaDTO[]>(initialSession.questions);
  const [surfaces, setSurfaces] = useState<PersistedSurfaceDTO[]>(initialSession.surfaces);
  const [questionIndex, setQuestionIndex] = useState(initialSession.currentQuestionIndex);
  const [completed, setCompleted] = useState(initialSession.completed);
  const [navBusy, setNavBusy] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);
  const [navSignedOut, setNavSignedOut] = useState(false);
  const [widgetErrors, setWidgetErrors] = useState<StepWidgetLoadErrorDTO[]>([]);

  const [messages, setMessages] = useState<UIMessage[]>(initialMessages);
  const [messageSeqs, setMessageSeqs] =
    useState<Record<string, number>>(initialMessageSeqs);
  const [messageStatuses, setMessageStatuses] =
    useState<Record<string, StoredMessageStatus>>(initialMessageStatuses);
  const [citations, setCitations] = useState<CitationRecord[]>(initialCitations);
  const [activeCitationIndex, setActiveCitationIndex] = useState<number | null>(null);
  const [activeCitationExcerpt, setActiveCitationExcerpt] = useState<string | undefined>(
    undefined
  );

  const [composerInput, setComposerInput] = useState('');
  const [liveTurn, setLiveTurn] = useState<LiveStreamingTurnItem | null>(null);
  const [localInterruptedTurn, setLocalInterruptedTurn] =
    useState<LocalInterruptedTurnState | null>(null);
  const [tutorBusy, setTutorBusy] = useState(false);
  const [turnError, setTurnError] = useState<string | null>(null);
  const [turnSignedOut, setTurnSignedOut] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [degradationNotice, setDegradationNotice] = useState<DegradationNoticeState | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const { fewLeftText, applyTutorUsage } = useTutorUsage();

  const [isDesktop, setIsDesktop] = useState(true);
  const [tutorSheetOpen, setTutorSheetOpen] = useState(false);

  const lessonScrollRef = useRef<HTMLDivElement | null>(null);
  const quizHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const quizProgressRef = useRef<HTMLParagraphElement | null>(null);
  const endHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const tutorScrollRef = useRef<HTMLDivElement | null>(null);
  const tutorSheetRef = useRef<HTMLDivElement | null>(null);
  const openTutorSheetBtnRef = useRef<HTMLButtonElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const citationPillRef = useRef<HTMLElement | null>(null);
  const isTutorPinnedToBottomRef = useRef(true);
  const lastTutorScrollTopRef = useRef(0);
  const activeAbortRef = useRef<{
    controller: AbortController;
    logicalTurnId: string;
    turnId: string | null;
    stoppedByLearner: boolean;
  } | null>(null);
  const clickGuardRef = useRef(createDoubleClickGuard());
  const nextSeqRef = useRef<number>(
    Math.max(
      initialMessages.length,
      ...Object.values(initialMessageSeqs),
      0
    )
  );

  const stateRef = useRef({
    surfaces,
    questions,
    questionIndex,
    tutorBusy,
    isDesktop,
    tutorSheetOpen,
  });
  stateRef.current = {
    surfaces,
    questions,
    questionIndex,
    tutorBusy,
    isDesktop,
    tutorSheetOpen,
  };

  useLayoutEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!tutorSheetOpen || isDesktop) return;
    const sheetEl = tutorSheetRef.current;
    sheetEl?.focus({ preventScroll: true });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.getElementById(SOURCE_CARD_ID)?.matches(':popover-open')) {
          return;
        }
        e.preventDefault();
        setTutorSheetOpen(false);
        openTutorSheetBtnRef.current?.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Tab' && sheetEl) {
        trapDialogTabKey(e, sheetEl);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tutorSheetOpen, isDesktop]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [composerInput]);

  useEffect(() => {
    if (!isTutorPinnedToBottomRef.current) return;
    const container = tutorScrollRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
    lastTutorScrollTopRef.current = container.scrollTop;
  }, [messages, liveTurn, localInterruptedTurn, tutorBusy]);

  const recallMetaByQuestionIndex = useMemo(() => {
    const map = new Map<number, RecallQuestionMetaDTO>();
    for (const q of questions) {
      map.set(q.questionIndex, q);
    }
    return map;
  }, [questions]);

  // Build neutral synthetic quiz question metadata; never expose hidden Lesson/Step/Beat fields before answered.
  const quizQuestions = useMemo<LessonQuizQuestionMetaDTO[]>(
    () =>
      questions.map((q) => ({
        questionIndex: q.questionIndex,
        assetId: q.surfaceId,
        surfaceId: q.surfaceId,
        coversBeatId: q.answered ? (q.beatId ?? '') : '',
        coversBeatIndex: q.answered ? (q.beatIndex ?? 0) : 0,
        coversStepTitle: q.answered ? (q.stepTitle ?? '') : '',
      })),
    [questions]
  );

  const openTutorSheet = useCallback(() => {
    setTutorSheetOpen(true);
  }, []);

  const closeTutorSheet = useCallback(() => {
    setTutorSheetOpen(false);
    openTutorSheetBtnRef.current?.focus({ preventScroll: true });
  }, []);

  const refreshRecallSession = useCallback(async (): Promise<PersistedSurfaceDTO[] | null> => {
    try {
      const res = await fetch(`/api/recall/session?exam=${encodeURIComponent(resolvedExamId)}`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (res.status === 401) {
        setNavSignedOut(true);
        return null;
      }
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        session?: RecallSessionStateDTO | null;
      } | null;
      if (!res.ok || !body?.ok || !body.session) return null;
      setQuestions(body.session.questions);
      setSurfaces(body.session.surfaces);
      setCompleted(body.session.completed);
      setWidgetErrors([]);
      return body.session.surfaces;
    } catch {
      return null;
    }
  }, [resolvedExamId]);

  const handleRefreshSurfaceState = useCallback(
    async (surfaceId: string): Promise<PersistedSurfaceDTO | null> => {
      const refreshed = await refreshRecallSession();
      return refreshed?.find((s) => s.surfaceId === surfaceId) ?? null;
    },
    [refreshRecallSession]
  );

  const handleOpenCitation = useCallback((index: number, pill: HTMLElement, excerpt?: string) => {
    const card = document.getElementById(SOURCE_CARD_ID);
    if (citationPillRef.current !== pill && card?.matches(':popover-open')) {
      card.hidePopover();
    }
    citationPillRef.current = pill;
    setActiveCitationIndex(index);
    setActiveCitationExcerpt(excerpt);
  }, []);

  const handleSelectQuestion = useCallback(
    async (targetIdx: number) => {
      if (targetIdx < 0 || targetIdx >= questions.length || navBusy) return;
      const prevIdx = stateRef.current.questionIndex;
      setQuestionIndex(targetIdx);
      setNavError(null);
      setNavSignedOut(false);
      lessonScrollRef.current?.scrollTo({ top: 0 });
      try {
        const res = await fetch('/api/recall/session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            action: 'go_to_question',
            questionIndex: targetIdx,
            exam: resolvedExamId,
          }),
        });
        if (res.status === 401) {
          setQuestionIndex(prevIdx);
          setNavSignedOut(true);
          return;
        }
        if (!res.ok) {
          setQuestionIndex(prevIdx);
          const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          setNavError(describeRequestError(body, "Couldn't switch questions. Try again.", res.status));
        }
      } catch {
        setQuestionIndex(prevIdx);
        setNavError("Couldn't switch questions. Try again.");
      }
    },
    [questions.length, navBusy, sessionId, resolvedExamId]
  );

  const handleFinishQuiz = useCallback(async () => {
    if (navBusy || clickGuardRef.current.isGuarded()) return;
    clickGuardRef.current.arm();
    setNavBusy(true);
    setNavError(null);
    setNavSignedOut(false);
    try {
      const res = await fetch('/api/recall/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          action: 'complete',
          exam: resolvedExamId,
        }),
      });
      if (res.status === 401) {
        setNavSignedOut(true);
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: unknown;
      } | null;
      if (!res.ok || !body?.ok) {
        setNavError(
          describeRequestError(body, "Couldn't finish today's questions. Try again.", res.status)
        );
        return;
      }
      setCompleted(true);
      lessonScrollRef.current?.scrollTo({ top: 0 });
      requestAnimationFrame(() => endHeadingRef.current?.focus({ preventScroll: true }));
    } catch {
      setNavError("Couldn't finish today's questions. Try again.");
    } finally {
      setNavBusy(false);
    }
  }, [navBusy, sessionId, resolvedExamId]);

  const handleSubmitConceptCheck = useCallback(
    async (
      surfaceId: string,
      selected: string | string[],
      submissionId?: string
    ): Promise<void> => {
      const effectiveSubmissionId = submissionId ?? makeClientId('sub');
      let res: Response;
      try {
        res = await fetch('/api/a2ui/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            surfaceId,
            fn: 'checkConceptAnswer',
            args: Array.isArray(selected)
              ? { selectedOptionIds: selected }
              : { selectedOptionId: selected },
            submissionId: effectiveSubmissionId,
            exam: resolvedExamId,
          }),
        });
      } catch {
        throw new LessonActionError('no_answer');
      }

      if (res.status === 401) {
        setNavSignedOut(true);
        throw new LessonActionError('signed_out', undefined, 401);
      }

      const body = (await res.json().catch(() => null)) as
        | (RpcResponse & {
            error?: string;
            recallMeta?: RecallAnswerRevealDTO;
          } & Record<string, unknown>)
        | null;

      if (res.status === 409 && body?.surface) {
        setSurfaces((prev) =>
          prev.map((s) => (s.surfaceId === surfaceId ? body.surface : s))
        );
      }
      if (res.status === 429 || res.status === 503) {
        const notice = extractDegradationNotice(body);
        if (notice) setDegradationNotice(notice);
      }
      if (!res.ok || !body?.ok) {
        if (body === null && res.status >= 500) {
          throw new LessonActionError('no_answer');
        }
        throw new LessonActionError(
          'server_error',
          describeRequestError(body, "That didn't go through. Try again.", res.status),
          res.status
        );
      }

      setSurfaces((prev) =>
        prev.map((s) => (s.surfaceId === surfaceId ? body.surface : s))
      );

      const resultObj =
        body.result && typeof body.result === 'object' && !Array.isArray(body.result)
          ? (body.result as Record<string, unknown>)
          : null;
      const isCorrect =
        typeof resultObj?.isCorrect === 'boolean' ? resultObj.isCorrect : null;

      if (body.recallMeta) {
        const meta = body.recallMeta;
        setQuestions((prev) =>
          prev.map((q) =>
            q.surfaceId === surfaceId
              ? {
                  ...q,
                  answered: true,
                  isCorrect,
                  lessonId: meta.lessonId,
                  beatId: meta.beatId,
                  beatIndex: meta.beatIndex,
                  lessonTitle: meta.lessonTitle,
                  stepTitle: meta.stepTitle,
                  stepHref: meta.stepHref,
                }
              : q
          )
        );
      } else if (body.idempotentReplay) {
        await refreshRecallSession();
      } else {
        setQuestions((prev) =>
          prev.map((q) =>
            q.surfaceId === surfaceId
              ? { ...q, answered: true, isCorrect }
              : q
          )
        );
      }
    },
    [sessionId, refreshRecallSession, resolvedExamId]
  );

  const sendTutorTurn = useCallback(
    async (
      promptText: string,
      options?: { logicalTurnId?: string; retry?: boolean }
    ) => {
      const trimmed = promptText.trim();
      if (!trimmed || stateRef.current.tutorBusy) return;
      if (!isUserMessageWithinLimit(trimmed)) {
        setTurnError(TUTOR_MESSAGE_TOO_LONG_MESSAGE);
        return;
      }

      const logicalTurnId = options?.logicalTurnId ?? makeClientId('lt');
      const userMsg: UIMessage = {
        id: makeClientId('u'),
        role: 'user',
        parts: [{ type: 'text', text: trimmed }],
      };
      const curIdx = stateRef.current.questionIndex;
      const curQuestion = stateRef.current.questions[curIdx];
      const curSurface = curQuestion
        ? stateRef.current.surfaces.find((s) => s.surfaceId === curQuestion.surfaceId)
        : undefined;
      const projections = curSurface ? buildSurfaceProjections([curSurface], {}) : [];
      const anchorSeq = nextSeqRef.current + 1;

      setTurnError(null);
      setTurnSignedOut(false);
      setStatusNotice(null);
      setLocalInterruptedTurn(null);
      setComposerInput('');
      setTutorBusy(true);
      setLiveTurn({
        logicalTurnId,
        userMessage: userMsg,
        assistantText: '',
        anchorSeq,
      });
      isTutorPinnedToBottomRef.current = true;

      const controller = new AbortController();
      const activeTurn = {
        controller,
        logicalTurnId,
        turnId: null as string | null,
        stoppedByLearner: false,
      };
      activeAbortRef.current = activeTurn;

      let assistantText = '';
      let turnConfirmed = false;
      let stopped = false;
      let refused = false;
      let failure: string | null = null;
      let preHeaderTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        if (!activeTurn.stoppedByLearner) controller.abort('pre_header_silence');
      }, DEFAULT_TUTOR_SILENCE_TIMEOUT_MS);

      try {
        const res = await fetch('/api/tutor', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            sessionId,
            logicalTurnId,
            ...(options?.retry ? { retry: true } : {}),
            lessonView: 'quiz',
            quizQuestionIndex: curIdx,
            ...(projections.length > 0 ? { surfaceProjections: projections } : {}),
            messages: [userMsg],
            exam: resolvedExamId,
          }),
        });
        if (preHeaderTimer) {
          clearTimeout(preHeaderTimer);
          preHeaderTimer = null;
        }

        const serverTurnId = res.headers.get('X-Introspect-Turn-Id');
        if (serverTurnId) activeTurn.turnId = serverTurnId;
        applyTutorUsage(readTutorUsageHeaders(res.headers));

        if (res.status === 204) {
          stopped = Boolean(activeTurn.stoppedByLearner);
        } else if (res.status === 401) {
          setTurnSignedOut(true);
          refused = true;
        } else if (!res.ok) {
          const errJson = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          const notice =
            res.status === 429 || res.status === 503 ? extractDegradationNotice(errJson) : null;
          if (notice) {
            setDegradationNotice(notice);
          } else {
            failure = describeRequestError(
              errJson,
              "The Tutor couldn't reply. Try again.",
              res.status
            );
          }
          refused = true;
        } else if (res.body) {
          const result = await readTutorStream(
            res.body,
            {
              onText: (text) => {
                assistantText = text;
                setLiveTurn((prev) =>
                  prev && prev.logicalTurnId === logicalTurnId
                    ? { ...prev, assistantText: text }
                    : prev
                );
              },
              onCitations: (incoming) => {
                setCitations((prev) => mergeCitations(prev, incoming));
              },
            },
            { silenceTimeoutMs: DEFAULT_TUTOR_SILENCE_TIMEOUT_MS }
          );

          if (result.turnStatus) {
            turnConfirmed = true;
            const status = result.turnStatus.status;
            const userSeq = nextSeqRef.current + 1;
            const assistantSeq = userSeq + 1;
            nextSeqRef.current = assistantSeq;
            const assistantMsg: UIMessage | null = assistantText
              ? {
                  id: makeClientId('a'),
                  role: 'assistant',
                  parts: [{ type: 'text', text: assistantText }],
                }
              : null;
            setMessages((prev) => [
              ...prev,
              userMsg,
              ...(assistantMsg ? [assistantMsg] : []),
            ]);
            setMessageSeqs((prev) => ({
              ...prev,
              [userMsg.id]: userSeq,
              ...(assistantMsg ? { [assistantMsg.id]: assistantSeq } : {}),
            }));
            if (assistantMsg && status === 'stopped') {
              setMessageStatuses((prev) => ({ ...prev, [assistantMsg.id]: 'stopped' }));
            }
            if (assistantMsg) {
              setLiveAnnouncement(assistantText.slice(0, 280));
            }
          } else if (result.errorText) {
            failure = result.errorText;
          } else if (activeTurn.stoppedByLearner) {
            stopped = true;
          }
        }
      } catch (err) {
        if (activeTurn.stoppedByLearner) {
          stopped = true;
        } else if (err instanceof TutorStreamSilenceError) {
          failure = TUTOR_REPLY_INTERRUPTED_MESSAGE;
        } else {
          failure = TUTOR_REPLY_INTERRUPTED_MESSAGE;
        }
      } finally {
        if (preHeaderTimer) clearTimeout(preHeaderTimer);
        if (activeAbortRef.current === activeTurn) {
          activeAbortRef.current = null;
        }
        setLiveTurn(null);
        setTutorBusy(false);
      }

      if (stopped && !turnConfirmed) {
        setLocalInterruptedTurn({
          logicalTurnId,
          userMessage: userMsg,
          partialAssistantText: assistantText,
          anchorSeq,
          kind: assistantText ? 'stopped_partial' : 'stopped_early',
        });
        setStatusNotice(
          assistantText ? 'Stopped.' : 'Stopped before the reply began.'
        );
      } else if (failure && !turnConfirmed) {
        if (refused) {
          setTurnError(failure);
          setComposerInput(trimmed);
        } else {
          setLocalInterruptedTurn({
            logicalTurnId,
            userMessage: userMsg,
            partialAssistantText: assistantText,
            anchorSeq,
            kind: 'interrupted',
          });
        }
      }
    },
    [sessionId, applyTutorUsage, resolvedExamId]
  );

  const handleStopTurn = useCallback(async () => {
    const active = activeAbortRef.current;
    if (!active) return;
    active.stoppedByLearner = true;
    active.controller.abort('learner_stop');
    if (active.turnId) {
      await fetch('/api/tutor/stop', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          turnId: active.turnId,
          logicalTurnId: active.logicalTurnId,
          exam: resolvedExamId,
        }),
      }).catch(() => {});
    }
  }, [sessionId, resolvedExamId]);

  const handleContinueInChat = useCallback(() => {
    if (!stateRef.current.isDesktop) {
      setTutorSheetOpen(true);
    }
    requestAnimationFrame(() => composerRef.current?.focus());
  }, []);

  const widgetCallbacks = useMemo<WidgetCallbacksValue>(
    () => ({
      onDraftChange: () => {},
      onRunSimulation: () => {},
      onSubmitConceptCheck: handleSubmitConceptCheck,
      onRefreshSurfaceState: handleRefreshSurfaceState,
      onTriggerCheckpoint: () => {},
      isTutorStreaming: tutorBusy,
      citations,
      onOpenCitation: handleOpenCitation,
      hideInlineSources: true,
      hideHeader: true,
      isLessonQuiz: true,
      signInHref: '/sign-in?returnTo=%2Fquestions',
    }),
    [
      handleSubmitConceptCheck,
      handleRefreshSurfaceState,
      tutorBusy,
      citations,
      handleOpenCitation,
    ]
  );

  const orderedTranscript = useMemo(
    () =>
      buildOrderedTutorTranscript({
        messages,
        messageSeqs,
        messageStatuses,
        liveTurn,
        runningTurn: null,
        unfinishedTurns: [],
        latestRetryableTurnId: null,
        localInterruptedTurn,
        retryDismissed: false,
      }),
    [messages, messageSeqs, messageStatuses, liveTurn, localInterruptedTurn]
  );

  const sheetCoversContent = !isDesktop && tutorSheetOpen;
  const canSendTutorMessage = Boolean(composerInput.trim() && sessionId && !tutorBusy);
  const bottomBarShellClass = LESSON_BOTTOM_BAR_SHELL_CLASS;
  const { safeIndex, currentGrading, firstUnansweredIndex, allGraded, isLastQuestion } =
    computeLessonQuizProgress(quizQuestions, questionIndex, surfaces);

  const errorBanner = navSignedOut ? (
    <p role="alert" data-testid="step-navigation-error" className="text-note text-bad">
      <SignedOutInlineMessage signInHref="/sign-in?returnTo=%2Fquestions" />
    </p>
  ) : navError ? (
    <p role="alert" data-testid="step-navigation-error" className="text-note text-bad">
      {navError}
    </p>
  ) : null;

  const mobileAskTutorButton = (
    <button
      ref={openTutorSheetBtnRef}
      type="button"
      onClick={openTutorSheet}
      data-testid="open-tutor-sheet-button"
      className={MOBILE_ASK_TUTOR_BUTTON_CLASS}
    >
      Ask the Tutor
    </button>
  );

  const tutorInner = (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-pane">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="text-body font-semibold text-ink">Tutor</h2>
          {fewLeftText && (
            <span
              data-testid="tutor-messages-left"
              className="tag text-ink-muted"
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

      {!isDesktop && tutorSheetOpen && degradationNotice && (
        <DegradationNotice
          mode={degradationNotice.mode}
          message={degradationNotice.message}
          retryAfterSeconds={degradationNotice.retryAfterSeconds}
          limit={degradationNotice.limit}
          onDismiss={() => setDegradationNotice(null)}
        />
      )}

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
          isTutorPinnedToBottomRef.current = computeNextTutorPinnedState({
            wasPinned: isTutorPinnedToBottomRef.current,
            prevScrollTop,
            scrollTop: nextScrollTop,
            nearEnd,
          });
        }}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        <section aria-label="Tutor conversation" className="flex min-w-0 flex-col gap-4">
          {orderedTranscript.length === 0 && !tutorBusy && (
            <div
              data-testid="recall-tutor-empty-state"
              className="panel p-4 text-ui text-ink-muted"
            >
              <p className="font-medium text-ink">Need a hint?</p>
              <p className="mt-1">
                Ask about the current question or why an option works — without giving away the
                answer before you pick.
              </p>
            </div>
          )}

          {orderedTranscript.map((item) => {
            if (item.kind === 'message') {
              const msg = item.message;
              const isUser = msg.role === 'user';
              const text = getMessagePlainText(msg);
              if (!text) return null;
              return isUser ? (
                <div
                  key={msg.id}
                  data-testid="message-user"
                  data-message-kind="user"
                  className="flex justify-end"
                >
                  <span className="sr-only">You said</span>
                  <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                    {text}
                  </p>
                </div>
              ) : (
                <div
                  key={msg.id}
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
                  {item.status === 'stopped' && (
                    <p role="status" data-testid="tutor-status-notice" className="text-note text-ink-faint">
                      Stopped
                    </p>
                  )}
                </div>
              );
            }

            if (item.kind === 'live') {
              const userText = item.userMessage ? getMessagePlainText(item.userMessage) : '';
              return (
                <React.Fragment key={`live_${item.logicalTurnId}`}>
                  {userText && (
                    <div
                      data-testid="message-user"
                      data-message-kind="user"
                      className="flex justify-end"
                    >
                      <span className="sr-only">You said</span>
                      <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                        {userText}
                      </p>
                    </div>
                  )}
                  {item.assistantText && (
                    <div
                      data-testid="message-assistant-streaming"
                      className="flex min-w-0 flex-col gap-1"
                    >
                      <span className="sr-only">Tutor said</span>
                      <CitationText
                        text={item.assistantText}
                        citations={citations}
                        onOpenCitation={handleOpenCitation}
                        compact
                      />
                    </div>
                  )}
                </React.Fragment>
              );
            }

            if (item.kind === 'local_interrupted') {
              const userText = getMessagePlainText(item.local.userMessage);
              return (
                <React.Fragment key={`local_${item.local.logicalTurnId}`}>
                  {userText && (
                    <div
                      data-testid="message-user"
                      data-message-kind="user"
                      className="flex justify-end"
                    >
                      <span className="sr-only">You said</span>
                      <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-ui leading-normal break-words whitespace-pre-wrap text-ink">
                        {userText}
                      </p>
                    </div>
                  )}
                  {item.local.partialAssistantText && (
                    <div
                      data-testid="message-assistant"
                      data-message-kind="reply"
                      className="flex min-w-0 flex-col gap-1"
                    >
                      <span className="sr-only">Tutor said</span>
                      <CitationText
                        text={item.local.partialAssistantText}
                        citations={citations}
                        onOpenCitation={handleOpenCitation}
                        compact
                      />
                    </div>
                  )}
                  {item.local.kind === 'interrupted' && !tutorBusy && (
                    <div
                      role="alert"
                      data-testid="tutor-turn-error"
                      className="panel border-l-2 border-l-bad p-4 text-ui text-ink"
                    >
                      <p>{TUTOR_REPLY_INTERRUPTED_MESSAGE}</p>
                      <button
                        type="button"
                        onClick={() =>
                          void sendTutorTurn(userText, {
                            logicalTurnId: item.local.logicalTurnId,
                            retry: true,
                          })
                        }
                        className="btn-secondary mt-3"
                        data-testid="tutor-try-again-button"
                      >
                        Try again
                      </button>
                    </div>
                  )}
                </React.Fragment>
              );
            }

            return null;
          })}

          {tutorBusy && (
            <p role="status" data-testid="tutor-reasoning-status" className="text-ui text-ink-muted">
              Tutor is thinking…
            </p>
          )}

          {statusNotice && !tutorBusy && (
            <p role="status" data-testid="tutor-status-notice" className="text-note text-ink-faint">
              {statusNotice}
            </p>
          )}

          {(turnSignedOut || turnError) && !tutorBusy && (
            <div
              role="alert"
              data-testid="tutor-turn-error"
              className="panel border-l-2 border-l-bad p-4 text-ui text-ink"
            >
              {turnSignedOut ? (
                <SignedOutInlineMessage signInHref="/sign-in?returnTo=%2Fquestions" />
              ) : (
                turnError
              )}
            </div>
          )}

          <div ref={chatEndRef} />
        </section>
      </div>

      <div
        data-testid="tutor-footer"
        className="shrink-0 border-t border-line bg-surface-pane px-4 py-2.5"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendTutorTurn(composerInput);
          }}
        >
          <div className={TUTOR_COMPOSER_SHELL_CLASS}>
            <label htmlFor="recall-tutor-composer" className="sr-only">
              Ask about this question
            </label>
            <textarea
              ref={composerRef}
              id="recall-tutor-composer"
              rows={1}
              enterKeyHint="send"
              value={composerInput}
              onChange={(e) => setComposerInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  void sendTutorTurn(composerInput);
                }
              }}
              placeholder="Ask about this question"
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
      </div>
    </div>
  );

  const activeCitation = useMemo(
    () =>
      activeCitationIndex !== null
        ? citations.find((c) => c.index === activeCitationIndex)
        : undefined,
    [citations, activeCitationIndex]
  );

  return (
    <WidgetCallbacksContext.Provider value={widgetCallbacks}>
      <div className="lesson-page flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
        <div className="shrink-0" inert={sheetCoversContent}>
          <TopNav learnerEmail={learnerEmail} />
        </div>

        {degradationNotice && (isDesktop || !tutorSheetOpen) && (
          <DegradationNotice
            mode={degradationNotice.mode}
            message={degradationNotice.message}
            retryAfterSeconds={degradationNotice.retryAfterSeconds}
            limit={degradationNotice.limit}
            onDismiss={() => setDegradationNotice(null)}
          />
        )}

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
          onFocus={(e) => {
            if (e.target === e.currentTarget && lessonScrollRef.current && !sheetCoversContent) {
              lessonScrollRef.current.focus({ preventScroll: true });
            }
          }}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
            <div
              inert={sheetCoversContent}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            >
              <div
                ref={lessonScrollRef}
                tabIndex={-1}
                data-testid="lesson-teaching-pane"
                className="min-h-0 min-w-0 flex-1 overflow-y-auto"
              >
                <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pt-4 pb-8 sm:px-7 sm:pt-5 sm:pb-8">
                  <header className="border-b border-line pb-3">
                    <h1
                      data-testid="questions-header-title"
                      className="min-w-0 font-display text-display text-balance text-ink"
                    >
                      Questions from earlier lessons
                    </h1>
                  </header>

                  {completed ? (
                    <div className="min-w-0 [&_[data-testid=lesson-quiz-score]]:text-title">
                      <LessonEndScreen
                        mode="recall"
                        recallMetaByQuestionIndex={recallMetaByQuestionIndex}
                        quizQuestions={quizQuestions}
                        surfaces={surfaces}
                        nextStep={{
                          kind: 'course_home',
                          href: courseHref,
                          label: 'Back to course',
                          title: 'Course',
                        }}
                        busy={navBusy}
                        headingRef={endHeadingRef}
                        onGoToStep={() => {}}
                        onRetakeQuiz={() => {}}
                      />
                    </div>
                  ) : (
                    <div className="min-w-0 [&_[data-testid=quiz-heading]]:sr-only">
                      <LessonQuizPanel
                        mode="recall"
                        recallMetaByQuestionIndex={recallMetaByQuestionIndex}
                        quizQuestions={quizQuestions}
                        questionIndex={questionIndex}
                        surfaces={surfaces}
                        retakeEpoch={0}
                        busy={navBusy}
                        widgetErrors={widgetErrors}
                        faultedSurfaceIds={{}}
                        headingRef={quizHeadingRef}
                        questionProgressRef={quizProgressRef}
                        onSelectQuestion={(idx) => void handleSelectQuestion(idx)}
                        onGoToStep={() => {}}
                        onRetryLoad={() => void refreshRecallSession()}
                        onContinueInChat={handleContinueInChat}
                        renderConflictBanner={() => null}
                      />
                    </div>
                  )}
                </div>
              </div>

              {completed ? (
                <div
                  data-testid="lesson-bottom-bar"
                  className={`${bottomBarShellClass} ${navError || navSignedOut ? '' : 'lg:hidden'}`}
                >
                  <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-3.5 py-2.5 sm:px-7">
                    {errorBanner}
                    <div className="flex items-center justify-end lg:hidden">
                      <button
                        ref={openTutorSheetBtnRef}
                        type="button"
                        onClick={openTutorSheet}
                        data-testid="open-tutor-sheet-button"
                        className={MOBILE_ASK_TUTOR_FULL_WIDTH_BUTTON_CLASS}
                      >
                        Ask the Tutor
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div data-testid="lesson-bottom-bar" className={bottomBarShellClass}>
                  <nav
                    aria-label="Questions navigation"
                    data-testid="quiz-navigation"
                    className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-3.5 py-2.5 sm:px-7"
                  >
                    {errorBanner}
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                      {safeIndex > 0 ? (
                        <button
                          type="button"
                          disabled={navBusy}
                          onClick={() => void handleSelectQuestion(safeIndex - 1)}
                          data-testid="quiz-prev-button"
                          className="btn-secondary gap-1.5"
                        >
                          <ChevronLeft aria-hidden="true" className="h-4 w-4 shrink-0" />
                          <span>Previous question</span>
                        </button>
                      ) : (
                        <Link
                          href={courseHref}
                          data-testid="quiz-back-to-course-link"
                          className="btn-secondary gap-1.5"
                        >
                          <ChevronLeft aria-hidden="true" className="h-4 w-4 shrink-0" />
                          <span>Back to course</span>
                        </Link>
                      )}

                      <div className="ml-auto flex flex-wrap items-center justify-end gap-2 sm:gap-3">
                        {mobileAskTutorButton}

                        {currentGrading &&
                          (!isLastQuestion ? (
                            <button
                              type="button"
                              disabled={navBusy}
                              onClick={() => void handleSelectQuestion(safeIndex + 1)}
                              data-testid="quiz-next-button"
                              className="btn-primary gap-1.5"
                            >
                              <span>Next question</span>
                              <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
                            </button>
                          ) : allGraded ? (
                            <button
                              type="button"
                              disabled={navBusy}
                              onClick={() => void handleFinishQuiz()}
                              data-testid="quiz-finish-button"
                              className="btn-primary gap-1.5"
                            >
                              <span>Finish recall</span>
                              <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={navBusy}
                              onClick={() =>
                                void handleSelectQuestion(
                                  firstUnansweredIndex >= 0 ? firstUnansweredIndex : 0
                                )
                              }
                              data-testid="quiz-next-button"
                              className="btn-primary gap-1.5"
                            >
                              <span>Answer remaining question</span>
                              <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0" />
                            </button>
                          ))}
                      </div>
                    </div>
                  </nav>
                </div>
              )}
            </div>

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
                  if (e.target === e.currentTarget) closeTutorSheet();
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
        </main>

        <SourceCard citation={activeCitation} excerpt={activeCitationExcerpt} />
      </div>
    </WidgetCallbacksContext.Provider>
  );
}
