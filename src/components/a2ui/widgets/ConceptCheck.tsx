'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { Bug, CheckCircle2, Code2, XCircle } from 'lucide-react';
import type {
  ConceptCheckFirstAttempt,
  ConceptCheckGradingResult,
  ConceptCheckKind,
  ConceptCheckOption,
} from '@/lib/contracts';
import {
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
    typeof props.taskStatement === 'string' ? props.taskStatement.match(/\d+\.\d+/)?.[0] : undefined;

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
    () =>
      codeSnippet
        ? resolveSnippetLanguage(ccState?.codeLanguage ?? props.codeLanguage, codeSnippet)
        : null,
    [codeSnippet, ccState?.codeLanguage, props.codeLanguage]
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
    setSelectedIds(initialSelectedIds);
  }, [initialSelectedIds]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRevealing, setIsRevealing] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);

  const groupName = useId();
  const resultRef = useRef<HTMLDivElement | null>(null);
  const answeredHereRef = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const focusBeforeRequestRef = useRef<HTMLElement | null>(null);
  const submittingRef = useRef(false);
  const pendingSubmissionRef = useRef<{ key: string; submissionId: string } | null>(null);
  const pendingRevealRef = useRef<{ key: string; submissionId: string } | null>(null);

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
    if (!rpcError || isBusy) return;
    if (!document.activeElement || document.activeElement === document.body) {
      focusBeforeRequestRef.current?.focus();
    }
  }, [rpcError, isBusy]);

  const handleSelectSingle = (optionId: string) => {
    if (isFinished || isBusy || (isBetweenTries && triedSet.has(optionId))) return;
    setSelectedIds([optionId]);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionId`, optionId);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionIds`, [optionId]);
    callbacks.onDraftChange(surfaceId, {
      selectedOptionId: optionId,
      selectedOptionIds: [optionId],
    });
  };

  const handleToggleMulti = (optionId: string) => {
    if (isFinished || isBusy) return;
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

  const handleSubmit = async () => {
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
    submittingRef.current = true;
    rememberFocus();
    setRpcError(null);
    setIsSubmitting(true);
    answeredHereRef.current = true;
    const attemptTag = firstAttempt?.submissionId ?? 'try1';
    const selectionKey = `${surfaceId}:${attemptTag}:${[...selectedIds].sort().join(',')}`;
    if (!pendingSubmissionRef.current || pendingSubmissionRef.current.key !== selectionKey) {
      pendingSubmissionRef.current = {
        key: selectionKey,
        submissionId: makeSubmissionId('cc_sub'),
      };
    }
    try {
      await callbacks.onSubmitConceptCheck(
        surfaceId,
        checkKind === 'multi_select' ? selectedIds : selectedIds[0],
        pendingSubmissionRef.current.submissionId
      );
    } catch (err) {
      answeredHereRef.current = false;
      setRpcError(err instanceof Error ? err.message : 'Could not check your answer. Please try again.');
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
      await callbacks.onRevealConceptAnswer(surfaceId, pendingRevealRef.current.submissionId);
    } catch (err) {
      answeredHereRef.current = false;
      setRpcError(err instanceof Error ? err.message : 'Could not show the answer. Please try again.');
    } finally {
      submittingRef.current = false;
      setIsRevealing(false);
    }
  };

  const handleDiscuss = () => {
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
      aria-label="Quick check"
      data-testid="concept-check-card"
      data-surface-id={surfaceId}
      data-check-kind={checkKind}
      data-attempt-state={isFinished ? 'finished' : isBetweenTries ? 'second_try' : 'unanswered'}
      className="panel min-w-0 p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!isFinished && !isBusy) void handleSubmit();
      }}
    >
      {showHeaderRow && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {!isLessonQuiz && (
              <span className="text-note font-semibold text-accent">
                Quick check
              </span>
            )}
            {checkKind === 'multi_select' && (
              <span className="text-note font-medium text-role-user">
                Select all that apply
              </span>
            )}
            {checkKind === 'spot_the_bug' && (
              <span className="inline-flex items-center gap-1 text-note font-medium text-role-hook">
                <Bug className="size-3.5" aria-hidden="true" />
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
          className={`${showHeaderRow ? 'mt-3 ' : ''}overflow-hidden rounded-xl border border-line bg-canvas`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line bg-raised px-3.5 py-2 text-note">
            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
              <Code2 className="size-3.5 shrink-0 text-role-user" aria-hidden="true" />
              {codeLanguageMeta.label}
            </span>
            <span className="text-note text-ink-faint tabular-nums">
              {codeLines.length} {codeLines.length === 1 ? 'line' : 'lines'}
            </span>
          </div>
          <div
            role="region"
            data-testid="concept-check-code-snippet"
            data-code-block="true"
            tabIndex={0}
            aria-label={`${codeLanguageMeta.label} code snippet`}
            className="max-h-72 overflow-x-auto overflow-y-auto py-2.5 font-mono text-note leading-6 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
          >
            <div className="w-full">
              {codeLines.map((line, lineIdx) => (
                <div key={lineIdx} className="flex min-w-0 px-3">
                  <span
                    aria-hidden="true"
                    className="mr-4 w-7 shrink-0 select-none text-right text-ink-faint tabular-nums"
                  >
                    {lineIdx + 1}
                  </span>
                  <code className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">
                    {highlightCodeLine(line, codeLanguageMeta.lang)}
                  </code>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <fieldset
        disabled={isFinished || isBusy}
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

            const chipClass = isRightPicked
              ? 'border-ok/50 bg-ok/20 text-ok'
              : isMissedCorrect
                ? 'border-ok/45 bg-ok/15 text-ok'
                : isWrongPick
                  ? 'border-bad/50 bg-bad/20 text-bad'
                  : isSingleTriedLocked
                    ? 'border-bad/40 bg-bad/12 text-bad'
                    : !grading && isChecked
                      ? 'border-accent/60 bg-accent/20 text-accent'
                      : 'border-line bg-raised text-ink-faint';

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
                  disabled={isFinished || isSingleTriedLocked}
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
                    <span className="mt-1.5 inline-flex items-center gap-1 rounded border border-ok/40 bg-ok/15 px-1.5 py-0.5 text-note leading-none font-semibold text-ok">
                      <CheckCircle2 aria-hidden="true" className="size-3.5" />
                      Correct
                    </span>
                  )}
                  {isMissedCorrect && (
                    <span className="mt-1.5 inline-flex items-center gap-1 rounded border border-ok/35 bg-ok/12 px-1.5 py-0.5 text-note leading-none font-semibold text-ok">
                      <CheckCircle2 aria-hidden="true" className="size-3.5" />
                      {checkKind === 'multi_select' ? 'Missed correct option' : 'Correct answer'}
                    </span>
                  )}
                  {isWrongPick && (
                    <span className="mt-1.5 inline-flex items-center gap-1 rounded border border-bad/40 bg-bad/15 px-1.5 py-0.5 text-note leading-none font-semibold text-bad">
                      <XCircle aria-hidden="true" className="size-3.5" />
                      Your selection
                    </span>
                  )}
                  {isSingleTriedLocked && (
                    <span
                      data-testid={`concept-check-tried-badge-${opt.id}`}
                      className="mt-1.5 inline-flex items-center gap-1 rounded border border-bad/35 bg-bad/10 px-1.5 py-0.5 text-note leading-none font-semibold text-bad"
                    >
                      <XCircle aria-hidden="true" className="size-3.5" />
                      Tried
                    </span>
                  )}
                  {isTriedBetween && checkKind === 'multi_select' && (
                    <span
                      data-testid={`concept-check-tried-badge-${opt.id}`}
                      className="mt-1.5 inline-flex items-center gap-1 rounded border border-line bg-raised px-1.5 py-0.5 text-note leading-none font-medium text-ink-muted"
                    >
                      Tried
                    </span>
                  )}
                  {optionRationale && (
                    <span className="mt-2 block border-t border-line/70 pt-1.5 text-note text-ink-muted">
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
        className="outline-none"
      >
        {isBetweenTries && firstAttempt && (
          <div className="mt-5 flex items-start gap-3 rounded-lg border border-bad/40 bg-bad/[0.08] px-4 py-3">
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
            className={`mt-5 flex items-start gap-3 rounded-lg border px-4 py-3 ${
              grading.isCorrect
                ? 'border-ok/40 bg-ok/[0.08]'
                : 'border-bad/40 bg-bad/[0.08]'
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

      {rpcError && (
        <div className="mt-5">
          <WidgetError detail={rpcError}>Your answer wasn’t checked. Try again.</WidgetError>
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {grading ? (
          <button
            key="discuss"
            type="button"
            onClick={handleDiscuss}
            disabled={callbacks.isTutorStreaming}
            className="btn-secondary"
          >
            Discuss with tutor
          </button>
        ) : (
          <>
            <button
              key="check"
              type="submit"
              disabled={selectedIds.length === 0 || isSameAsFirstTry || isBusy}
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
                disabled={isBusy || !callbacks.onRevealConceptAnswer}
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
