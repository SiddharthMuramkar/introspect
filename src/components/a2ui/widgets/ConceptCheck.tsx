'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { Bug, CheckCircle2, Code2, XCircle } from 'lucide-react';
import type {
  ConceptCheckFirstAttempt,
  ConceptCheckGradingResult,
  ConceptCheckKind,
  ConceptCheckOption,
} from '@/lib/contracts';
import {
  DOUBLE_CLICK_GUARD_MS,
  LESSON_NO_ANSWER_MESSAGE,
  QUIZ_CHECKING_AGAIN_MESSAGE,
  QUIZ_NOT_CHECKED_MESSAGE,
  QUIZ_RECHECK_INTERVAL_MS,
  createDoubleClickGuard,
  focusElementAfterAction,
  normalizeLessonActionError,
} from '@/lib/a2ui/step-resilience';
import {
  ASK_TUTOR_SECONDARY_ARIA_DISABLED_CLASS,
  highlightCodeLine,
  InlineText,
  isRecord,
  makeSubmissionId,
  resolveStatePath,
  resolveTextProp,
  Sources,
  TutorNote,
  useDataModelSlice,
  useWidgetCallbacks,
  WidgetError,
} from './shared';

function resolveSnippetLanguage(
  explicitLang: unknown,
  snippet: string
): { lang: 'typescript' | 'json' | 'markdown'; label: string } {
  const raw = typeof explicitLang === 'string' ? explicitLang.trim().toLowerCase() : '';
  if (raw === 'json' || raw === 'jsonc') {
    return { lang: 'json', label: 'JSON' };
  }
  if (raw === 'markdown' || raw === 'md' || raw === 'yaml' || raw === 'yml') {
    return { lang: 'markdown', label: raw === 'yaml' || raw === 'yml' ? 'YAML' : 'Markdown' };
  }
  if (
    raw === 'typescript' ||
    raw === 'ts' ||
    raw === 'tsx' ||
    raw === 'javascript' ||
    raw === 'js'
  ) {
    return { lang: 'typescript', label: 'TypeScript' };
  }
  const trimmed = snippet.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return { lang: 'json', label: 'JSON' };
  }
  if (/^(?:---|#{1,6}\s)/m.test(trimmed)) {
    return { lang: 'markdown', label: 'Markdown' };
  }
  return { lang: 'typescript', label: 'TypeScript' };
}

export function ConceptCheckView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'inline_concept_check';
  const statePath = resolveStatePath(props.statePath, '/conceptCheck');

  const ccState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const checkId = typeof props.checkId === 'string' ? props.checkId : 'concept_check';
  const prompt = resolveTextProp(context, props.prompt, 'Quick check');
  const examObjective =
    !callbacks.isNonHomeSharedLesson && typeof props.taskStatement === 'string'
      ? props.taskStatement.match(/\d+\.\d+/)?.[0]
      : undefined;

  const rawKind =
    typeof ccState?.checkKind === 'string'
      ? ccState.checkKind
      : typeof props.checkKind === 'string'
        ? props.checkKind
        : 'single_choice';
  const checkKind: ConceptCheckKind =
    rawKind === 'multi_select' || rawKind === 'spot_the_bug' || rawKind === 'single_choice'
      ? rawKind
      : 'single_choice';

  const codeSnippet = typeof ccState?.codeSnippet === 'string' ? ccState.codeSnippet : null;
  const codeLanguageMeta = useMemo(
    () => (codeSnippet ? resolveSnippetLanguage(ccState?.codeLanguage, codeSnippet) : null),
    [codeSnippet, ccState?.codeLanguage]
  );
  const codeLines = useMemo(
    () => (codeSnippet ? codeSnippet.replace(/\n$/, '').split('\n') : []),
    [codeSnippet]
  );

  const options: ConceptCheckOption[] = Array.isArray(ccState?.options)
    ? ccState.options.filter(
        (o): o is ConceptCheckOption =>
          isRecord(o) && typeof o.id === 'string' && typeof o.label === 'string'
      )
    : [];

  const rawGrading = ccState?.grading ?? ccState?.result ?? ccState?.lastResult;
  const grading: ConceptCheckGradingResult | undefined =
    isRecord(rawGrading) &&
    (typeof rawGrading.submissionId === 'string' || typeof rawGrading.isCorrect === 'boolean')
      ? (rawGrading as unknown as ConceptCheckGradingResult)
      : undefined;

  const rawFirstAttempt = ccState?.firstAttempt;
  const firstAttempt: ConceptCheckFirstAttempt | undefined =
    isRecord(rawFirstAttempt) &&
    typeof rawFirstAttempt.submissionId === 'string' &&
    rawFirstAttempt.submissionId.length > 0 &&
    typeof rawFirstAttempt.feedback === 'string'
      ? (rawFirstAttempt as unknown as ConceptCheckFirstAttempt)
      : undefined;

  const isFinished = Boolean(grading);
  const isBetweenTries = Boolean(!isFinished && firstAttempt);

  const triedOptionIds = useMemo<string[]>(() => {
    if (!firstAttempt) return [];
    if (Array.isArray(firstAttempt.selectedOptionIds) && firstAttempt.selectedOptionIds.length > 0) {
      return firstAttempt.selectedOptionIds.filter((v): v is string => typeof v === 'string');
    }
    return firstAttempt.selectedOptionId ? [firstAttempt.selectedOptionId] : [];
  }, [firstAttempt]);
  const triedSet = useMemo(() => new Set<string>(triedOptionIds), [triedOptionIds]);

  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId];
  const initialSelectedIds = useMemo<string[]>(() => {
    if (grading) {
      if (grading.selectedOptionIds && grading.selectedOptionIds.length > 0) {
        return grading.selectedOptionIds;
      }
      if (grading.selectedOptionId) {
        return [grading.selectedOptionId];
      }
      return [];
    }

    const filterSingleTried = (ids: string[]) =>
      isBetweenTries && checkKind !== 'multi_select'
        ? ids.filter((id) => !triedSet.has(id))
        : ids;

    if (Array.isArray(overlay?.selectedOptionIds)) {
      return filterSingleTried(
        overlay.selectedOptionIds.filter((v): v is string => typeof v === 'string')
      );
    }
    if (typeof overlay?.selectedOptionId === 'string' && overlay.selectedOptionId) {
      return filterSingleTried([overlay.selectedOptionId]);
    }
    // On a select-all question an empty saved list is the learner's own choice: they cleared it.
    if (
      Array.isArray(ccState?.selectedOptionIds) &&
      (ccState.selectedOptionIds.length > 0 || checkKind === 'multi_select')
    ) {
      return filterSingleTried(
        ccState.selectedOptionIds.filter((v): v is string => typeof v === 'string')
      );
    }
    if (typeof ccState?.selectedOptionId === 'string' && ccState.selectedOptionId) {
      return filterSingleTried([ccState.selectedOptionId]);
    }
    if (isBetweenTries && checkKind === 'multi_select' && triedOptionIds.length > 0) {
      return triedOptionIds;
    }
    return [];
  }, [
    grading,
    isBetweenTries,
    checkKind,
    triedSet,
    triedOptionIds,
    overlay?.selectedOptionIds,
    overlay?.selectedOptionId,
    ccState?.selectedOptionIds,
    ccState?.selectedOptionId,
  ]);

  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelectedIds);
  useEffect(() => {
    if (uncertainLookupRef.current && !grading) return;
    setSelectedIds(initialSelectedIds);
  }, [initialSelectedIds, grading]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRevealing, setIsRevealing] = useState(false);
  const [isCheckingAgain, setIsCheckingAgain] = useState(false);
  const [rpcError, setRpcError] = useState<{
    kind: 'signed_out' | 'no_answer' | 'not_checked';
    message: string;
  } | null>(null);

  const groupName = useId();
  const codeSnippetId = useId();
  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const [isCodeScrollable, setIsCodeScrollable] = useState(false);
  const resultRef = useRef<HTMLDivElement | null>(null);
  const discussBtnRef = useRef<HTMLButtonElement | null>(null);
  const answeredHereRef = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const focusBeforeRequestRef = useRef<HTMLElement | null>(null);
  const submittingRef = useRef(false);
  const pendingSubmissionRef = useRef<{ key: string; submissionId: string } | null>(null);
  const pendingRevealRef = useRef<{ key: string; submissionId: string; ambiguous?: boolean } | null>(
    null
  );
  const uncertainLookupRef = useRef<{
    submissionId: string;
    lockedSelectedIds: string[];
    hadFirstAttempt: boolean;
    inFlight: boolean;
  } | null>(null);
  const recheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actionSwapGuardRef = useRef(createDoubleClickGuard());
  const hadGradingRef = useRef<boolean>(Boolean(grading));

  const clearRecheckTimer = useCallback(() => {
    if (recheckTimerRef.current !== null) {
      clearTimeout(recheckTimerRef.current);
      recheckTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearRecheckTimer();
    };
  }, [clearRecheckTimer]);

  useEffect(() => {
    const el = codeScrollRef.current;
    if (!el || !codeSnippet) {
      setIsCodeScrollable(false);
      return;
    }
    const updateScrollable = () => {
      setIsCodeScrollable(
        el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
      );
    };
    updateScrollable();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateScrollable);
    ro.observe(el);
    return () => ro.disconnect();
  }, [codeSnippet]);

  // Arm 500 ms swap guard the moment "Check answer" swaps to "Discuss with tutor"
  useEffect(() => {
    const hasGradingNow = Boolean(grading);
    if (!hadGradingRef.current && hasGradingNow) {
      actionSwapGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    }
    hadGradingRef.current = hasGradingNow;
  }, [grading]);

  // Keep locked picks intact while checking again; clear uncertain state once server result arrives
  useEffect(() => {
    if (!uncertainLookupRef.current) return;
    if (grading || (!uncertainLookupRef.current.hadFirstAttempt && firstAttempt)) {
      clearRecheckTimer();
      uncertainLookupRef.current = null;
      setIsCheckingAgain(false);
      setRpcError(null);
    }
  }, [grading, firstAttempt, clearRecheckTimer]);

  // Depends on which result is shown, not on its object: a refresh that brings the first try again
  // must not use up the focus move meant for the second.
  const shownResultKey = grading
    ? `graded:${grading.submissionId ?? ''}`
    : firstAttempt
      ? `first:${firstAttempt.submissionId}`
      : null;
  useEffect(() => {
    if (shownResultKey && answeredHereRef.current) {
      answeredHereRef.current = false;
      resultRef.current?.focus();
    }
  }, [shownResultKey]);

  const isBusy = isSubmitting || isRevealing;

  // The controls are disabled during a request, which drops keyboard focus. Give it back on failure.
  const rememberFocus = () => {
    const active = document.activeElement;
    focusBeforeRequestRef.current =
      active instanceof HTMLElement && formRef.current?.contains(active) ? active : null;
  };
  useEffect(() => {
    if ((!rpcError && !isCheckingAgain) || isBusy) return;
    if (!document.activeElement || document.activeElement === document.body) {
      focusBeforeRequestRef.current?.focus();
    }
  }, [rpcError, isCheckingAgain, isBusy]);

  const handleSelectSingle = (optionId: string) => {
    if (isFinished || isBusy || isCheckingAgain || (isBetweenTries && triedSet.has(optionId))) {
      return;
    }
    setSelectedIds([optionId]);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionId`, optionId);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionIds`, [optionId]);
    callbacks.onDraftChange(surfaceId, {
      selectedOptionId: optionId,
      selectedOptionIds: [optionId],
    });
  };

  const handleToggleMulti = (optionId: string) => {
    if (isFinished || isBusy || isCheckingAgain) return;
    const next = selectedIds.includes(optionId)
      ? selectedIds.filter((id) => id !== optionId)
      : [...selectedIds, optionId];
    setSelectedIds(next);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionIds`, next);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionId`, next[0] ?? null);
    callbacks.onDraftChange(surfaceId, {
      selectedOptionIds: next,
    });
  };

  const isSameAsFirstTry = useMemo(() => {
    if (!isBetweenTries || triedOptionIds.length === 0) return false;
    if (selectedIds.length !== triedOptionIds.length) return false;
    const a = [...selectedIds].sort();
    const b = [...triedOptionIds].sort();
    return a.every((val, i) => val === b[i]);
  }, [isBetweenTries, selectedIds, triedOptionIds]);

  const runUncertainServerLookup = useCallback(async () => {
    const uncertain = uncertainLookupRef.current;
    if (!uncertain || uncertain.inFlight) return;
    clearRecheckTimer();

    if (!callbacks.onRefreshSurfaceState) {
      uncertainLookupRef.current = null;
      setIsCheckingAgain(false);
      setRpcError({ kind: 'not_checked', message: QUIZ_NOT_CHECKED_MESSAGE });
      return;
    }

    uncertain.inFlight = true;
    try {
      const freshSurface = await callbacks.onRefreshSurfaceState(surfaceId);
      if (uncertainLookupRef.current !== uncertain) return;

      const freshState = isRecord(freshSurface?.state) ? freshSurface.state : null;
      const freshRawGrading = freshState?.grading ?? freshState?.result ?? freshState?.lastResult;
      const freshHasGrading =
        isRecord(freshRawGrading) &&
        (typeof freshRawGrading.submissionId === 'string' ||
          typeof freshRawGrading.isCorrect === 'boolean');
      const freshRawFirst = freshState?.firstAttempt;
      const freshHasNewFirst =
        !uncertain.hadFirstAttempt &&
        isRecord(freshRawFirst) &&
        typeof freshRawFirst.submissionId === 'string' &&
        freshRawFirst.submissionId.length > 0;

      if (freshHasGrading || freshHasNewFirst) {
        uncertainLookupRef.current = null;
        setIsCheckingAgain(false);
        setRpcError(null);
        answeredHereRef.current = true;
        return;
      }

      // Server confirmed the answer was NOT graded -> unlock picks and replace message
      uncertainLookupRef.current = null;
      setIsCheckingAgain(false);
      setRpcError({ kind: 'not_checked', message: QUIZ_NOT_CHECKED_MESSAGE });
    } catch (err) {
      if (uncertainLookupRef.current !== uncertain) return;
      const normalized = normalizeLessonActionError(err);
      if (normalized.kind === 'signed_out') {
        uncertainLookupRef.current = null;
        setIsCheckingAgain(false);
        setRpcError({ kind: 'signed_out', message: normalized.message });
        return;
      }
      // Still no answer from the server -> keep pick locked and retry in 5 seconds
      recheckTimerRef.current = setTimeout(() => {
        recheckTimerRef.current = null;
        void runUncertainServerLookup();
      }, QUIZ_RECHECK_INTERVAL_MS);
    } finally {
      uncertain.inFlight = false;
    }
  }, [callbacks, clearRecheckTimer, surfaceId]);

  const handleSubmit = async () => {
    // When waiting to confirm whether an answer arrived, pressing "Check answer" rechecks at once.
    if (isCheckingAgain || uncertainLookupRef.current) {
      void runUncertainServerLookup();
      return;
    }
    if (
      selectedIds.length === 0 ||
      isSameAsFirstTry ||
      submittingRef.current ||
      isSubmitting ||
      isRevealing ||
      isFinished
    ) {
      return;
    }
    actionSwapGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    submittingRef.current = true;
    rememberFocus();
    setRpcError(null);
    setIsSubmitting(true);
    answeredHereRef.current = true;
    const lockedSelection = [...selectedIds];
    const hadFirstAttempt = Boolean(firstAttempt);
    const attemptTag = firstAttempt?.submissionId ?? 'try1';
    const selectionKey = `${surfaceId}:${attemptTag}:${[...lockedSelection].sort().join(',')}`;
    if (!pendingSubmissionRef.current || pendingSubmissionRef.current.key !== selectionKey) {
      pendingSubmissionRef.current = {
        key: selectionKey,
        submissionId: makeSubmissionId('cc_sub'),
      };
    }
    const submissionId = pendingSubmissionRef.current.submissionId;
    try {
      await callbacks.onSubmitConceptCheck(
        surfaceId,
        checkKind === 'multi_select' ? lockedSelection : lockedSelection[0],
        submissionId
      );
    } catch (err) {
      answeredHereRef.current = false;
      const normalized = normalizeLessonActionError(err, QUIZ_NOT_CHECKED_MESSAGE);
      if (normalized.kind === 'signed_out') {
        setRpcError({ kind: 'signed_out', message: normalized.message });
      } else if (normalized.kind === 'no_answer') {
        // Lock the pick, show checking-again copy, look up at once, then every 5s and on Check answer
        setSelectedIds(lockedSelection);
        setIsCheckingAgain(true);
        setRpcError(null);
        uncertainLookupRef.current = {
          submissionId,
          lockedSelectedIds: lockedSelection,
          hadFirstAttempt,
          inFlight: false,
        };
        void runUncertainServerLookup();
      } else {
        setRpcError({ kind: 'not_checked', message: QUIZ_NOT_CHECKED_MESSAGE });
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleRevealAnswer = async () => {
    if (
      !isBetweenTries ||
      !callbacks.onRevealConceptAnswer ||
      submittingRef.current ||
      isSubmitting ||
      isRevealing ||
      isCheckingAgain ||
      isFinished
    ) {
      return;
    }
    submittingRef.current = true;
    rememberFocus();
    setRpcError(null);
    setIsRevealing(true);
    answeredHereRef.current = true;
    const revealKey = `${surfaceId}:${firstAttempt?.submissionId ?? 'none'}:reveal`;
    if (!pendingRevealRef.current || pendingRevealRef.current.key !== revealKey) {
      pendingRevealRef.current = {
        key: revealKey,
        submissionId: makeSubmissionId('cc_rev'),
      };
    }
    try {
      if (pendingRevealRef.current.ambiguous && callbacks.onRefreshSurfaceState) {
        const freshSurface = await callbacks.onRefreshSurfaceState(surfaceId);
        const freshState = isRecord(freshSurface?.state) ? freshSurface.state : null;
        const freshRawGrading = freshState?.grading ?? freshState?.result ?? freshState?.lastResult;
        if (
          isRecord(freshRawGrading) &&
          (typeof freshRawGrading.submissionId === 'string' ||
            typeof freshRawGrading.isCorrect === 'boolean')
        ) {
          pendingRevealRef.current = null;
          return;
        }
        pendingRevealRef.current.ambiguous = false;
      }
      await callbacks.onRevealConceptAnswer(surfaceId, pendingRevealRef.current.submissionId);
      pendingRevealRef.current = null;
    } catch (err) {
      answeredHereRef.current = false;
      const normalized = normalizeLessonActionError(err);
      if (normalized.kind === 'signed_out') {
        if (pendingRevealRef.current) pendingRevealRef.current.ambiguous = false;
        setRpcError({ kind: 'signed_out', message: normalized.message });
      } else if (normalized.kind === 'no_answer') {
        if (pendingRevealRef.current) pendingRevealRef.current.ambiguous = true;
        setRpcError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else {
        setRpcError({ kind: 'not_checked', message: normalized.message });
      }
    } finally {
      submittingRef.current = false;
      setIsRevealing(false);
    }
  };

  const handleDiscuss = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (actionSwapGuardRef.current.isGuarded() || callbacks.isTutorStreaming) return;
    actionSwapGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    const fromPointer = e.detail > 0;
    callbacks.onTriggerCheckpoint({
      name: 'discuss_concept_check',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: grading?.submissionId ?? firstAttempt?.submissionId ?? makeSubmissionId('cc_chk'),
      context: {
        checkId,
        checkKind,
        prompt: "Let's discuss my answer to this quick check.",
        questionPrompt: prompt,
        selectedOptionIds: selectedIds,
        isCorrect: grading?.isCorrect ?? null,
      },
    });
    focusElementAfterAction(discussBtnRef.current, { fromPointer });
  };

  const correctSet = new Set<string>(
    grading?.correctOptionIds && grading.correctOptionIds.length > 0
      ? grading.correctOptionIds
      : grading?.correctOptionId
        ? [grading.correctOptionId]
        : []
  );
  const gradedSelectedSet = new Set<string>(
    grading?.selectedOptionIds && grading.selectedOptionIds.length > 0
      ? grading.selectedOptionIds
      : grading?.selectedOptionId
        ? [grading.selectedOptionId]
        : []
  );
  const isLessonQuiz = Boolean(callbacks.isLessonQuiz);
  const showHeaderRow =
    !isLessonQuiz || checkKind === 'multi_select' || checkKind === 'spot_the_bug';
  const hasVisibleInlineSources =
    !callbacks.hideInlineSources &&
    Boolean(
      grading &&
        Array.isArray(grading.citationIndices) &&
        grading.citationIndices.length > 0 &&
        (callbacks.citations ?? []).some((c) => grading.citationIndices.includes(c.index))
    );
  const showGradingFooterMeta = Boolean(grading && (hasVisibleInlineSources || examObjective));

  return (
    <form
      ref={formRef}
      aria-label={isLessonQuiz ? 'Quiz question' : 'Quick check'}
      data-testid="concept-check-card"
      data-surface-id={surfaceId}
      data-check-kind={checkKind}
      data-attempt-state={isFinished ? 'finished' : isBetweenTries ? 'second_try' : 'unanswered'}
      className="panel min-w-0 border-[color:var(--ccaf-surface-border)] bg-[var(--ccaf-surface-bg)] p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!isFinished && !isBusy) void handleSubmit();
      }}
    >
      {showHeaderRow && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {!isLessonQuiz && (
              <span className="text-note font-semibold text-ink-muted">
                Quick check
              </span>
            )}
            {checkKind === 'multi_select' && (
              <span className="text-note font-medium text-ink-muted">
                Select all that apply
              </span>
            )}
            {checkKind === 'spot_the_bug' && (
              <span className="inline-flex items-center gap-1 text-note font-medium text-ink-muted">
                <Bug className="size-3.5 text-ink-faint" aria-hidden="true" />
                Spot the bug
              </span>
            )}
          </div>
          {!isLessonQuiz && !isFinished && (
            <span
              data-testid="concept-check-ungraded-badge"
              className="text-note text-ink-faint"
            >
              Doesn&apos;t count towards your score
            </span>
          )}
        </div>
      )}

      {codeSnippet && codeLanguageMeta && (
        <div
          id={codeSnippetId}
          className={`${showHeaderRow ? 'mt-3 ' : ''}overflow-hidden rounded-xl border border-line bg-canvas`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line bg-raised px-3.5 py-2 text-note">
            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
              <Code2 className="size-3.5 shrink-0 text-ink-faint" aria-hidden="true" />
              {codeLanguageMeta.label}
            </span>
            <span className="text-note text-ink-faint tabular-nums">
              {codeLines.length} {codeLines.length === 1 ? 'line' : 'lines'}
            </span>
          </div>
          <div
            ref={codeScrollRef}
            role="region"
            data-testid="concept-check-code-snippet"
            data-code-block="true"
            tabIndex={isCodeScrollable ? 0 : undefined}
            aria-label={`${codeLanguageMeta.label} code snippet`}
            className="max-h-72 overflow-x-auto overflow-y-auto py-2.5 font-mono text-note leading-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            <div className="w-max min-w-full">
              {codeLines.map((line, lineIdx) => (
                <div key={lineIdx} className="flex min-w-0 px-3">
                  <span
                    aria-hidden="true"
                    className="mr-4 w-7 shrink-0 select-none text-right text-ink-faint tabular-nums"
                  >
                    {lineIdx + 1}
                  </span>
                  <code className="min-w-0 flex-1 whitespace-pre text-ink">
                    {highlightCodeLine(line, codeLanguageMeta.lang)}
                  </code>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <fieldset
        disabled={isFinished || isBusy || isCheckingAgain}
        aria-describedby={codeSnippet && codeLanguageMeta ? codeSnippetId : undefined}
        className={`${showHeaderRow || Boolean(codeSnippet && codeLanguageMeta) ? 'mt-4 ' : ''}min-w-0 w-full`}
      >
        <legend className="text-body leading-snug font-medium break-words text-ink">
          <InlineText text={prompt} />
        </legend>
        <div className="mt-4 flex min-w-0 flex-col gap-2.5">
          {options.map((opt, idx) => {
            const isChecked = selectedIds.includes(opt.id);
            const isCorrectOpt = Boolean(grading && correctSet.has(opt.id));
            const wasPicked = Boolean(grading && gradedSelectedSet.has(opt.id));
            const isRightPicked = isCorrectOpt && wasPicked;
            const isMissedCorrect = isCorrectOpt && !wasPicked;
            const isWrongPick = Boolean(grading && wasPicked && !isCorrectOpt);
            const isUnselectedDistractor = Boolean(grading && !isCorrectOpt && !wasPicked);
            const isTriedBetween = Boolean(isBetweenTries && triedSet.has(opt.id));
            const isSingleTriedLocked = isTriedBetween && checkKind !== 'multi_select';
            const letterBadge = String.fromCharCode(65 + idx);
            // SECURITY INVARIANT: Never expose opt.detail or any unsubmitted rationale before grading exists.
            const optionRationale = grading ? grading.perOptionRationales?.[opt.id] : undefined;

            const resultAttr = isRightPicked
              ? 'right'
              : isMissedCorrect
                ? 'missed'
                : isWrongPick
                  ? 'wrong'
                  : isSingleTriedLocked
                    ? 'tried'
                    : undefined;

            const chipClass =
              isRightPicked || isMissedCorrect
                ? 'border-line bg-raised text-ok'
                : isWrongPick || isSingleTriedLocked
                  ? 'border-line bg-raised text-bad'
                  : !grading && isChecked
                    ? 'border-accent bg-raised text-ink'
                    : 'border-line bg-raised text-ink-muted';

            return (
              <label
                key={opt.id}
                className={`choice min-w-0 transition-colors ${
                  isUnselectedDistractor || isSingleTriedLocked ? 'opacity-80' : ''
                }`}
                data-testid={`concept-check-option-${opt.id}`}
                data-display-letter={letterBadge}
                data-result={resultAttr}
                data-tried={isTriedBetween ? 'true' : undefined}
              >
                <input
                  type={checkKind === 'multi_select' ? 'checkbox' : 'radio'}
                  name={groupName}
                  value={opt.id}
                  checked={isChecked}
                  disabled={isFinished || isCheckingAgain || isSingleTriedLocked}
                  onChange={() =>
                    checkKind === 'multi_select'
                      ? handleToggleMulti(opt.id)
                      : handleSelectSingle(opt.id)
                  }
                />
                <span
                  aria-hidden="true"
                  className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border text-note font-semibold transition-colors ${chipClass}`}
                >
                  {letterBadge}
                </span>
                <span className="min-w-0 flex-1 text-ui break-words">
                  <span className="block text-ink">
                    <span className="sr-only">Option {letterBadge}: </span>
                    <InlineText text={opt.label} />
                  </span>
                  {isRightPicked && (
                    <span className="mt-1.5 inline-flex items-center gap-1 text-note leading-snug font-medium text-ok">
                      <CheckCircle2 aria-hidden="true" className="size-3.5" />
                      Correct
                    </span>
                  )}
                  {isMissedCorrect && (
                    <span className="mt-1.5 inline-flex items-center gap-1 text-note leading-snug font-medium text-ok">
                      <CheckCircle2 aria-hidden="true" className="size-3.5" />
                      {checkKind === 'multi_select' ? 'Missed correct option' : 'Correct answer'}
                    </span>
                  )}
                  {isWrongPick && (
                    <span className="mt-1.5 inline-flex items-center gap-1 text-note leading-snug font-medium text-bad">
                      <XCircle aria-hidden="true" className="size-3.5" />
                      Your selection
                    </span>
                  )}
                  {isSingleTriedLocked && (
                    <span
                      data-testid={`concept-check-tried-badge-${opt.id}`}
                      className="mt-1.5 inline-flex items-center gap-1 text-note leading-snug font-medium text-bad"
                    >
                      <XCircle aria-hidden="true" className="size-3.5" />
                      Tried
                    </span>
                  )}
                  {isTriedBetween && checkKind === 'multi_select' && (
                    <span
                      data-testid={`concept-check-tried-badge-${opt.id}`}
                      className="mt-1.5 inline-flex items-center text-note leading-snug font-medium text-ink-muted"
                    >
                      Tried
                    </span>
                  )}
                  {optionRationale && (
                    <span className="mt-2 block border-t border-line pt-1.5 text-note text-ink-muted">
                      <InlineText text={optionRationale} />
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <div
        ref={resultRef}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        tabIndex={-1}
        data-testid="concept-check-feedback"
        className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {isBetweenTries && firstAttempt && (
          <div className="mt-5 flex items-start gap-3 rounded-lg border border-line border-l-2 border-l-bad bg-raised px-4 py-3">
            <XCircle className="mt-0.5 size-5 shrink-0 text-bad" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-body font-semibold text-bad">
                Not quite — try once more.
              </p>
              <p className="mt-1 max-w-[68ch] text-ui break-words text-ink-muted">
                <InlineText text={firstAttempt.feedback} />
              </p>
            </div>
          </div>
        )}

        {grading && (
          <div
            className={`mt-5 flex items-start gap-3 rounded-lg border border-line border-l-2 bg-raised px-4 py-3 ${
              grading.isCorrect ? 'border-l-ok' : 'border-l-bad'
            }`}
          >
            {grading.isCorrect ? (
              <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden="true" />
            ) : (
              <XCircle className="mt-0.5 size-5 shrink-0 text-bad" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1">
              <p
                className={`text-body font-semibold ${
                  grading.isCorrect ? 'text-ok' : 'text-bad'
                }`}
              >
                {grading.isCorrect
                  ? 'Correct.'
                  : grading.revealedAnswer
                    ? 'Answer shown.'
                    : 'Not quite.'}
              </p>
              <p className="mt-1 max-w-[68ch] text-ui break-words text-ink-muted">
                <InlineText text={grading.rationale} />
              </p>
              {!isLessonQuiz && (
                <p className="mt-2 text-note text-ink-faint">
                  Practice only — doesn&apos;t count towards your score.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {showGradingFooterMeta && grading && (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-note text-ink-faint">
          <Sources indices={grading.citationIndices} />
          {examObjective && <p>Exam objective {examObjective}</p>}
        </div>
      )}

      <div className="mt-5 empty:hidden">
        <TutorNote state={grading ? { ...ccState, hint: undefined } : ccState} />
      </div>

      {isCheckingAgain && (
        <div
          role="status"
          aria-live="polite"
          data-testid="concept-check-checking-again"
          className="mt-5 border-l-2 border-line-strong pl-4 text-ui text-ink-muted"
        >
          <p>{QUIZ_CHECKING_AGAIN_MESSAGE}</p>
        </div>
      )}

      {!isCheckingAgain && rpcError && (
        <div className="mt-5">
          <WidgetError signedOut={rpcError.kind === 'signed_out'} testId="concept-check-error">
            {rpcError.message}
          </WidgetError>
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {grading ? (
          <button
            key="discuss"
            ref={discussBtnRef}
            type="button"
            onClick={handleDiscuss}
            aria-disabled={callbacks.isTutorStreaming || undefined}
            className={`btn-secondary ${ASK_TUTOR_SECONDARY_ARIA_DISABLED_CLASS}`}
          >
            Discuss with tutor
          </button>
        ) : (
          <>
            <button
              key="check"
              type="submit"
              disabled={
                !isCheckingAgain && (selectedIds.length === 0 || isSameAsFirstTry || isBusy)
              }
              data-testid="concept-check-submit"
              className="btn-primary"
            >
              {isSubmitting ? 'Checking…' : 'Check answer'}
            </button>
            {isBetweenTries && (
              <button
                key="show-answer"
                type="button"
                onClick={() => void handleRevealAnswer()}
                disabled={isBusy || isCheckingAgain || !callbacks.onRevealConceptAnswer}
                data-testid="concept-check-show-answer"
                className="btn-secondary"
              >
                {isRevealing ? 'Showing answer…' : 'Show the answer'}
              </button>
            )}
          </>
        )}
      </div>
    </form>
  );
}
