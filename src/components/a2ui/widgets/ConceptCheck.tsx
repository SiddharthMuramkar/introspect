'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { Check, X } from 'lucide-react';
import type {
  ConceptCheckGradingResult,
  ConceptCheckKind,
  ConceptCheckOption,
} from '@/lib/contracts';
import {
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

const CHECK_KIND_LABELS: Record<ConceptCheckKind, string> = {
  single_choice: 'Single choice',
  multi_select: 'Select all that apply',
  spot_the_bug: 'Spot the bug',
};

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

  const options: ConceptCheckOption[] = Array.isArray(ccState?.options)
    ? ccState.options.filter(
        (o): o is ConceptCheckOption =>
          isRecord(o) && typeof o.id === 'string' && typeof o.label === 'string'
      )
    : [];

  const grading = (ccState?.grading ?? ccState?.result ?? ccState?.lastResult) as
    | ConceptCheckGradingResult
    | undefined;

  const overlay = callbacks.dirtyDraftOverlay?.[surfaceId];
  const initialSelectedIds = useMemo<string[]>(() => {
    if (Array.isArray(overlay?.selectedOptionIds)) {
      return overlay.selectedOptionIds.filter((v): v is string => typeof v === 'string');
    }
    if (typeof overlay?.selectedOptionId === 'string' && overlay.selectedOptionId) {
      return [overlay.selectedOptionId];
    }
    if (Array.isArray(ccState?.selectedOptionIds) && ccState.selectedOptionIds.length > 0) {
      return ccState.selectedOptionIds.filter((v): v is string => typeof v === 'string');
    }
    if (typeof ccState?.selectedOptionId === 'string' && ccState.selectedOptionId) {
      return [ccState.selectedOptionId];
    }
    if (grading?.selectedOptionIds && grading.selectedOptionIds.length > 0) {
      return grading.selectedOptionIds;
    }
    if (grading?.selectedOptionId) {
      return [grading.selectedOptionId];
    }
    return [];
  }, [
    overlay?.selectedOptionIds,
    overlay?.selectedOptionId,
    ccState?.selectedOptionIds,
    ccState?.selectedOptionId,
    grading?.selectedOptionIds,
    grading?.selectedOptionId,
  ]);

  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelectedIds);
  useEffect(() => {
    setSelectedIds(initialSelectedIds);
  }, [initialSelectedIds]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);

  const groupName = useId();
  const resultRef = useRef<HTMLDivElement | null>(null);
  const answeredHereRef = useRef(false);
  const submittingRef = useRef(false);
  const pendingSubmissionRef = useRef<{ key: string; submissionId: string } | null>(null);

  useEffect(() => {
    if (grading && answeredHereRef.current) {
      answeredHereRef.current = false;
      resultRef.current?.focus();
    }
  }, [grading]);

  const handleSelectSingle = (optionId: string) => {
    setSelectedIds([optionId]);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionId`, optionId);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionIds`, [optionId]);
    callbacks.onDraftChange(surfaceId, {
      selectedOptionId: optionId,
      selectedOptionIds: [optionId],
    });
  };

  const handleToggleMulti = (optionId: string) => {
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

  const handleSubmit = async () => {
    if (selectedIds.length === 0 || submittingRef.current || isSubmitting || Boolean(grading)) {
      return;
    }
    submittingRef.current = true;
    setRpcError(null);
    setIsSubmitting(true);
    answeredHereRef.current = true;
    const selectionKey = `${surfaceId}:${[...selectedIds].sort().join(',')}`;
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

  const handleDiscuss = () => {
    callbacks.onTriggerCheckpoint({
      name: 'discuss_concept_check',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: grading?.submissionId ?? makeSubmissionId('cc_chk'),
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

  return (
    <form
      aria-label="Quick check"
      data-testid="concept-check-card"
      data-surface-id={surfaceId}
      data-check-kind={checkKind}
      className="panel min-w-0 p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!grading && !isSubmitting) void handleSubmit();
      }}
    >
      <p className="flex flex-wrap items-baseline justify-between gap-2 text-ui">
        <span className="font-medium text-accent">
          {checkKind === 'single_choice'
            ? 'Quick check'
            : `Quick check · ${CHECK_KIND_LABELS[checkKind]}`}
        </span>
        <span data-testid="concept-check-ungraded-badge" className="text-note text-ink-faint">
          Doesn&apos;t count towards your score
        </span>
      </p>

      {codeSnippet && (
        <pre
          data-testid="concept-check-code-snippet"
          tabIndex={0}
          className="code-block mt-3 max-h-72 overflow-y-auto"
        >
          <code>{codeSnippet}</code>
        </pre>
      )}

      <fieldset disabled={Boolean(grading)} className="mt-3 min-w-0">
        <legend className="text-body leading-snug font-medium break-words text-ink">
          <InlineText text={prompt} />
        </legend>
        <div className="mt-4 grid gap-2">
          {options.map((opt, idx) => {
            const isChecked = selectedIds.includes(opt.id);
            const isRight = Boolean(grading && correctSet.has(opt.id));
            const isWrongPick = Boolean(
              grading && gradedSelectedSet.has(opt.id) && !correctSet.has(opt.id)
            );
            const letterBadge = opt.id.length <= 2 ? opt.id : String.fromCharCode(65 + idx);
            const optionRationale = grading?.perOptionRationales?.[opt.id];

            return (
              <label
                key={opt.id}
                className="choice"
                data-testid={`concept-check-option-${opt.id}`}
                data-result={isRight ? 'right' : isWrongPick ? 'wrong' : undefined}
              >
                <input
                  type={checkKind === 'multi_select' ? 'checkbox' : 'radio'}
                  name={groupName}
                  value={opt.id}
                  checked={isChecked}
                  onChange={() =>
                    checkKind === 'multi_select'
                      ? handleToggleMulti(opt.id)
                      : handleSelectSingle(opt.id)
                  }
                />
                <span className="min-w-0 flex-1 text-ui break-words">
                  <span className="mr-2 text-note text-ink-faint">{letterBadge}</span>
                  <InlineText text={opt.label} />
                  {isRight && (
                    <span className="mt-1 flex items-center gap-1.5 text-note font-medium text-ok">
                      <Check aria-hidden="true" className="size-4" />
                      Correct option
                    </span>
                  )}
                  {isWrongPick && (
                    <span className="mt-1 flex items-center gap-1.5 text-note font-medium text-bad">
                      <X aria-hidden="true" className="size-4" />
                      Your selection
                    </span>
                  )}
                  {optionRationale && (
                    <span className="mt-1 block text-note text-ink-muted">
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
        tabIndex={-1}
        data-testid="concept-check-feedback"
        className="outline-none"
      >
        {grading && (
          <div className="mt-5">
            <p className={`text-body font-medium ${grading.isCorrect ? 'text-ok' : 'text-warn'}`}>
              {grading.isCorrect ? 'Correct.' : 'Not quite.'}
            </p>
            <p className="mt-1 max-w-[68ch] text-ui break-words text-ink-muted">
              <InlineText text={grading.rationale} />
            </p>
            <p className="mt-2 text-note text-ink-faint">
              Practice only — doesn&apos;t count towards your score.
            </p>
          </div>
        )}
      </div>

      {grading && (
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

      <div className="mt-5">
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
          <button
            key="check"
            type="submit"
            disabled={selectedIds.length === 0 || isSubmitting}
            data-testid="concept-check-submit"
            className="btn-primary"
          >
            {isSubmitting ? 'Checking…' : 'Check answer'}
          </button>
        )}
      </div>
    </form>
  );
}
