'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { Check, X } from 'lucide-react';
import type { ConceptCheckGradingResult, ConceptCheckOption } from '@/lib/contracts';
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

export function ConceptCheckView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'concept_check_surface';
  const statePath = resolveStatePath(props.statePath, '/conceptCheck');

  const ccState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const checkId = typeof props.checkId === 'string' ? props.checkId : 'concept_check';
  const prompt = resolveTextProp(context, props.prompt, 'Concept Check');
  const examObjective =
    typeof props.taskStatement === 'string' ? props.taskStatement.match(/\d+\.\d+/)?.[0] : undefined;

  const options: ConceptCheckOption[] = Array.isArray(ccState?.options)
    ? ccState.options.filter(
        (o): o is ConceptCheckOption =>
          isRecord(o) && typeof o.id === 'string' && typeof o.label === 'string',
      )
    : [];

  const grading = (ccState?.grading ?? ccState?.result ?? ccState?.lastResult) as
    | ConceptCheckGradingResult
    | undefined;

  const overlaySelected = callbacks.dirtyDraftOverlay?.[surfaceId]?.selectedOptionId;
  const [selectedOptionId, setSelectedOptionId] = useState<string>(() => {
    if (typeof overlaySelected === 'string') return overlaySelected;
    if (typeof ccState?.selectedOptionId === 'string') return ccState.selectedOptionId;
    if (grading?.selectedOptionId) return grading.selectedOptionId;
    return '';
  });

  useEffect(() => {
    if (typeof overlaySelected === 'string') {
      setSelectedOptionId(overlaySelected);
    } else if (typeof ccState?.selectedOptionId === 'string') {
      setSelectedOptionId(ccState.selectedOptionId);
    } else if (grading?.selectedOptionId) {
      setSelectedOptionId(grading.selectedOptionId);
    }
  }, [overlaySelected, ccState?.selectedOptionId, grading?.selectedOptionId]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);

  // The same check can appear twice in one conversation, so the radio group is named per instance.
  const groupName = useId();
  const resultRef = useRef<HTMLDivElement | null>(null);
  const answeredHereRef = useRef(false);

  // Grading removes the button that had focus. Move focus to the result so the keyboard keeps its place.
  useEffect(() => {
    if (grading && answeredHereRef.current) {
      answeredHereRef.current = false;
      resultRef.current?.focus();
    }
  }, [grading]);

  const handleSelectOption = (optionId: string) => {
    setSelectedOptionId(optionId);
    context.dataContext.dataModel.set(`${statePath}/selectedOptionId`, optionId);
    callbacks.onDraftChange(surfaceId, { selectedOptionId: optionId });
  };

  const handleSubmit = async () => {
    if (!selectedOptionId) return;
    setRpcError(null);
    setIsSubmitting(true);
    answeredHereRef.current = true;
    try {
      await callbacks.onSubmitConceptCheck(surfaceId, selectedOptionId);
    } catch (err) {
      answeredHereRef.current = false;
      setRpcError(err instanceof Error ? err.message : 'Concept check RPC failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDiscuss = () => {
    callbacks.onTriggerCheckpoint({
      name: 'discuss_concept_check',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: makeSubmissionId('cc_chk'),
      context: {
        checkId,
        prompt,
        selectedOptionId,
        isCorrect: grading?.isCorrect ?? null,
      },
    });
  };

  return (
    <form
      className="panel p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!grading && !isSubmitting) void handleSubmit();
      }}
    >
      <p className="flex items-baseline justify-between gap-4 text-ui">
        <span className="font-medium text-accent">Concept Check</span>
        <span className="text-note text-ink-faint">Not graded</span>
      </p>

      <fieldset disabled={Boolean(grading)} className="mt-3 min-w-0">
        <legend className="text-body leading-snug font-medium break-words">
          <InlineText text={prompt} />
        </legend>
        <div className="mt-4 grid gap-2">
          {options.map((opt) => {
            const isRight = grading?.correctOptionId === opt.id;
            const isWrongPick = Boolean(
              grading && !grading.isCorrect && grading.selectedOptionId === opt.id,
            );
            return (
              <label
                key={opt.id}
                className="choice"
                data-result={isRight ? 'right' : isWrongPick ? 'wrong' : undefined}
              >
                <input
                  type="radio"
                  name={groupName}
                  value={opt.id}
                  checked={selectedOptionId === opt.id}
                  onChange={() => handleSelectOption(opt.id)}
                />
                <span className="min-w-0 flex-1 text-ui break-words">
                  {opt.id.length <= 3 && <span className="mr-2 text-ink-faint">{opt.id}</span>}
                  <InlineText text={opt.label} />
                  {opt.detail && (
                    <span className="mt-0.5 block text-ink-muted">
                      <InlineText text={opt.detail} />
                    </span>
                  )}
                  {isRight && (
                    <span className="mt-1 flex items-center gap-1.5 text-note font-medium text-ok">
                      <Check aria-hidden="true" className="size-4" />
                      Right answer
                    </span>
                  )}
                  {isWrongPick && (
                    <span className="mt-1 flex items-center gap-1.5 text-note font-medium text-bad">
                      <X aria-hidden="true" className="size-4" />
                      Your answer
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <div ref={resultRef} role="status" tabIndex={-1} className="outline-none">
        {grading && (
          <div className="mt-5">
            <p className={`text-body font-medium ${grading.isCorrect ? 'text-ok' : ''}`}>
              {grading.isCorrect ? 'Correct.' : 'Not quite.'}
            </p>
            <p className="mt-1 max-w-[68ch] text-ui break-words text-ink-muted">
              <InlineText text={grading.rationale} />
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

      {/* A hint is only useful before the answer is shown. Later notes from the tutor still are. */}
      <div className="mt-5 empty:hidden">
        <TutorNote state={grading ? { ...ccState, hint: undefined } : ccState} />
      </div>

      {rpcError && (
        <div className="mt-5">
          <WidgetError detail={rpcError}>Your answer wasn’t checked. Try again.</WidgetError>
        </div>
      )}

      {/* Separate keys: reusing one button would let a double click on "Check answer" message the tutor. */}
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
            disabled={!selectedOptionId || isSubmitting}
            className="btn-primary"
          >
            {isSubmitting ? 'Checking…' : 'Check answer'}
          </button>
        )}
      </div>
    </form>
  );
}
