'use client';

import { useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import {
  InlineText,
  isRecord,
  resolveStatePath,
  resolveTextProp,
  Sources,
  TutorNote,
  useDataModelSlice,
  useWidgetCallbacks,
  WidgetError,
} from './shared';

interface WalkthroughChoice {
  choiceId: string;
  label: string;
  consequenceMarkdown: string;
  nextStageId?: string | null;
}

interface WalkthroughStage {
  stageId: string;
  promptMarkdown: string;
  choices: WalkthroughChoice[];
}

export function ScenarioWalkthroughView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'scenario_walkthrough_surface';
  const statePath = resolveStatePath(props.statePath, '/scenarioWalkthrough');

  const swState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Scenario Walkthrough');
  const subtitle = resolveTextProp(context, props.subtitle, '');

  const stages: WalkthroughStage[] = Array.isArray(swState?.stages)
    ? swState.stages.filter(
        (s): s is WalkthroughStage =>
          isRecord(s) && typeof s.stageId === 'string' && Array.isArray(s.choices)
      )
    : [];

  const currentStageId =
    typeof swState?.currentStageId === 'string' ? swState.currentStageId : stages[0]?.stageId ?? '';
  const currentStage = stages.find((s) => s.stageId === currentStageId) ?? stages[0] ?? null;
  const completed = Boolean(swState?.completed);

  const history = Array.isArray(swState?.committedHistory)
    ? swState.committedHistory.filter(isRecord)
    : [];

  const overlayChoice = callbacks.dirtyDraftOverlay?.[surfaceId]?.selectedChoiceId;
  const [selectedChoiceId, setSelectedChoiceId] = useState<string>(
    typeof overlayChoice === 'string'
      ? overlayChoice
      : typeof swState?.selectedChoiceId === 'string'
        ? swState.selectedChoiceId
        : ''
  );
  const [submitting, setSubmitting] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);

  const handleSelectChoice = (choiceId: string) => {
    setSelectedChoiceId(choiceId);
    context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, choiceId);
    callbacks.onDraftChange(surfaceId, { selectedChoiceId: choiceId });
  };

  const handleCommit = async () => {
    if (!currentStage || !selectedChoiceId || submitting || !callbacks.onCommitScenarioStage) return;
    setRpcError(null);
    setSubmitting(true);
    try {
      await callbacks.onCommitScenarioStage(surfaceId, {
        stageId: currentStage.stageId,
        choiceId: selectedChoiceId,
      });
      setSelectedChoiceId('');
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Failed to commit scenario choice');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="scenario-walkthrough-widget">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="max-w-[68ch] break-words">
          <h3 className="text-lead leading-snug font-medium text-ink">{title}</h3>
          {subtitle && <p className="mt-1 text-ui text-ink-muted">{subtitle}</p>}
        </div>
        <span className="rounded-full border border-line bg-raised px-2.5 py-0.5 text-note text-ink-muted">
          $0 deterministic
        </span>
      </div>

      <TutorNote state={swState} />

      {currentStage && !completed && (
        <div className="panel space-y-4 p-5">
          <p className="text-body text-ink">
            <InlineText text={currentStage.promptMarkdown} />
          </p>
          <div role="radiogroup" aria-label={title} className="grid gap-2">
            {currentStage.choices.map((choice) => (
              <label key={choice.choiceId} className="choice">
                <input
                  type="radio"
                  name={`${surfaceId}-${currentStage.stageId}`}
                  checked={selectedChoiceId === choice.choiceId}
                  onChange={() => handleSelectChoice(choice.choiceId)}
                />
                <span className="text-ui text-ink">
                  <InlineText text={choice.label} />
                </span>
              </label>
            ))}
          </div>
          <button
            type="button"
            disabled={!selectedChoiceId || submitting}
            onClick={() => void handleCommit()}
            className="btn-primary"
          >
            {submitting ? 'Committing…' : 'Commit decision ($0)'}
          </button>
        </div>
      )}

      {rpcError && <WidgetError detail={rpcError}>Could not commit your decision.</WidgetError>}

      {history.length > 0 && (
        <ol className="panel divide-y divide-line">
          {history.map((entry, idx) => (
            <li key={idx} className="p-4 text-ui">
              <p className="font-medium text-ink">
                {String(entry.choiceLabel ?? entry.choiceId ?? `Decision ${idx + 1}`)}
              </p>
              <p className="mt-1 text-ink-muted">
                <InlineText text={String(entry.consequenceMarkdown ?? '')} />
              </p>
            </li>
          ))}
        </ol>
      )}

      <Sources indices={swState?.citations} />
    </div>
  );
}
