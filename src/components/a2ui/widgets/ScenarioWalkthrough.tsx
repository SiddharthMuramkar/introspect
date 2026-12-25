'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { CheckCircle2, MessageSquare, RotateCcw, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import type { RpcResponse, ScenarioCommitResult, ScenarioRiskLevel } from '@/lib/contracts';
import { computeRemainingStageRange } from '@/lib/a2ui/scenario-walkthrough';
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

interface WalkthroughChoiceView {
  choiceId: string;
  label: string;
  summary?: string;
  nextStageId: string | null;
}

interface WalkthroughStageView {
  stageId: string;
  title: string;
  prompt: string;
  contextNote?: string;
  choices: WalkthroughChoiceView[];
}

interface HistoryEntryView {
  stageId: string;
  stageTitle: string;
  contextNote?: string;
  choiceId: string;
  choiceLabel: string;
  consequence: string;
  tradeoffNote?: string;
  riskLevel?: ScenarioRiskLevel;
  committedAt?: string;
  submissionId?: string;
}

function parseWalkthroughStage(raw: unknown, idx: number): WalkthroughStageView | null {
  if (!isRecord(raw) || !Array.isArray(raw.choices)) return null;
  const stageId =
    typeof raw.stageId === 'string' && raw.stageId
      ? raw.stageId
      : typeof raw.stage_id === 'string'
        ? raw.stage_id
        : `stage_${idx + 1}`;
  const prompt =
    typeof raw.prompt === 'string' && raw.prompt
      ? raw.prompt
      : typeof raw.promptMarkdown === 'string'
        ? raw.promptMarkdown
        : typeof raw.prompt_markdown === 'string'
          ? raw.prompt_markdown
          : '';
  const stageTitle =
    typeof raw.title === 'string' && raw.title ? raw.title : `Decision ${idx + 1}`;
  const contextNote =
    typeof raw.contextNote === 'string' && raw.contextNote
      ? raw.contextNote
      : typeof raw.context_note === 'string' && raw.context_note
        ? raw.context_note
        : undefined;

  const choices: WalkthroughChoiceView[] = (raw.choices as unknown[])
    .filter(isRecord)
    .map((c, cIdx) => {
      const choiceId =
        typeof c.choiceId === 'string' && c.choiceId
          ? c.choiceId
          : typeof c.choice_id === 'string'
            ? c.choice_id
            : `choice_${cIdx + 1}`;
      const rawNext = c.nextStageId !== undefined ? c.nextStageId : c.next_stage_id;
      return {
        choiceId,
        label: typeof c.label === 'string' ? c.label : choiceId,
        ...(typeof c.summary === 'string' && c.summary ? { summary: c.summary } : {}),
        nextStageId: typeof rawNext === 'string' && rawNext ? rawNext : null,
      };
    });

  return {
    stageId,
    title: stageTitle,
    prompt,
    ...(contextNote ? { contextNote } : {}),
    choices,
  };
}

const RISK_STYLES: Record<
  ScenarioRiskLevel,
  { label: string; badgeClass: string; Icon: typeof ShieldCheck }
> = {
  low: {
    label: 'Low risk',
    badgeClass: 'border-ok/40 bg-ok/10 text-ok',
    Icon: ShieldCheck,
  },
  medium: {
    label: 'Medium risk',
    badgeClass: 'border-warn/40 bg-warn/10 text-warn',
    Icon: ShieldQuestion,
  },
  high: {
    label: 'High risk',
    badgeClass: 'border-bad/40 bg-bad/10 text-bad',
    Icon: ShieldAlert,
  },
};

export function buildScenarioDiscussTradeoffsPrompt(params: {
  title: string;
  hideHeader: boolean;
  latest?: {
    choiceLabel: string;
    stageTitle: string;
    consequence: string;
  };
  currentStageTitle?: string;
}): string {
  if (params.latest) {
    const body = `discuss the architectural trade-offs of choosing "${params.latest.choiceLabel}" during ${params.latest.stageTitle} (consequence: "${params.latest.consequence}").`;
    return params.hideHeader ? `Let's ${body}` : `In "${params.title}", let's ${body}`;
  }
  const body = `me evaluate the trade-offs of the available options in ${params.currentStageTitle ?? 'this decision'}.`;
  return params.hideHeader ? `Help ${body}` : `In "${params.title}", help ${body}`;
}

export function ScenarioWalkthroughView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const hideHeader = Boolean(callbacks.hideHeader);
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'stage_scenario_walkthrough';
  const statePath = resolveStatePath(props.statePath, '/scenarioWalkthrough');

  const swState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Scenario Walkthrough');
  const subtitle = resolveTextProp(context, props.subtitle, '');

  const [submitting, setSubmitting] = useState(false);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [lastCommittedKey, setLastCommittedKey] = useState<string | null>(null);
  const cachedSessionIdRef = useRef<string>('');
  const submittingRef = useRef(false);

  useEffect(() => {
    if (typeof swState?.sessionId === 'string' && swState.sessionId) {
      cachedSessionIdRef.current = swState.sessionId;
    }
  }, [swState?.sessionId]);

  const legacyStages = useMemo<WalkthroughStageView[]>(() => {
    if (!Array.isArray(swState?.stages)) return [];
    return swState.stages
      .map((s, idx) => parseWalkthroughStage(s, idx))
      .filter((s): s is WalkthroughStageView => s !== null);
  }, [swState?.stages]);

  const projectedCurrentStage = useMemo<WalkthroughStageView | null>(() => {
    if (!isRecord(swState?.currentStage)) return null;
    return parseWalkthroughStage(swState.currentStage, 0);
  }, [swState?.currentStage]);

  const currentStageId =
    typeof swState?.currentStageId === 'string' && swState.currentStageId
      ? swState.currentStageId
      : projectedCurrentStage?.stageId ?? legacyStages[0]?.stageId ?? '';

  const currentStage = useMemo(() => {
    if (projectedCurrentStage) return projectedCurrentStage;
    return legacyStages.find((s) => s.stageId === currentStageId) ?? legacyStages[0] ?? null;
  }, [projectedCurrentStage, legacyStages, currentStageId]);
  const completed = Boolean(swState?.completed);

  const history = useMemo<HistoryEntryView[]>(() => {
    const rawList = Array.isArray(swState?.history)
      ? swState.history
      : Array.isArray(swState?.committedHistory)
        ? swState.committedHistory
        : [];
    return rawList.filter(isRecord).map((entry, idx) => {
      const rawRisk = entry.riskLevel;
      const riskLevel: ScenarioRiskLevel | undefined =
        rawRisk === 'low' || rawRisk === 'medium' || rawRisk === 'high' ? rawRisk : undefined;
      return {
        stageId: typeof entry.stageId === 'string' ? entry.stageId : `stage_${idx + 1}`,
        stageTitle:
          typeof entry.stageTitle === 'string' && entry.stageTitle
            ? entry.stageTitle
            : `Decision ${idx + 1}`,
        ...(typeof entry.contextNote === 'string' && entry.contextNote
          ? { contextNote: entry.contextNote }
          : {}),
        choiceId: typeof entry.choiceId === 'string' ? entry.choiceId : `choice_${idx + 1}`,
        choiceLabel:
          typeof entry.choiceLabel === 'string' && entry.choiceLabel
            ? entry.choiceLabel
            : String(entry.choiceId ?? `Decision ${idx + 1}`),
        consequence:
          typeof entry.consequence === 'string' && entry.consequence
            ? entry.consequence
            : typeof entry.consequenceMarkdown === 'string'
              ? entry.consequenceMarkdown
              : '',
        ...(typeof entry.tradeoffNote === 'string' && entry.tradeoffNote
          ? { tradeoffNote: entry.tradeoffNote }
          : {}),
        ...(riskLevel ? { riskLevel } : {}),
        ...(typeof entry.committedAt === 'string' ? { committedAt: entry.committedAt } : {}),
        ...(typeof entry.submissionId === 'string' ? { submissionId: entry.submissionId } : {}),
      };
    });
  }, [swState?.history, swState?.committedHistory]);

  // Derive selected choice strictly from overlay + state, validated against currentStage choices
  const overlayChoice = callbacks.dirtyDraftOverlay?.[surfaceId]?.selectedChoiceId;
  const selectedChoiceId = useMemo(() => {
    if (!currentStage || completed) return '';
    const candidate =
      typeof overlayChoice === 'string' && overlayChoice
        ? overlayChoice
        : typeof swState?.selectedChoiceId === 'string' && swState.selectedChoiceId
          ? swState.selectedChoiceId
          : '';
    if (!candidate) return '';
    if (lastCommittedKey === `${currentStage.stageId}:${candidate}`) return '';
    return currentStage.choices.some((c) => c.choiceId === candidate) ? candidate : '';
  }, [overlayChoice, swState?.selectedChoiceId, currentStage, completed, lastCommittedKey]);

  const resolveSessionId = useCallback(async (): Promise<string> => {
    if (typeof swState?.sessionId === 'string' && swState.sessionId) {
      cachedSessionIdRef.current = swState.sessionId;
      return swState.sessionId;
    }
    if (cachedSessionIdRef.current) return cachedSessionIdRef.current;
    if (typeof window !== 'undefined') {
      const match = window.location.pathname.match(/^\/lessons\/([^/]+)/);
      if (match) {
        const query = `?lessonId=${encodeURIComponent(decodeURIComponent(match[1]))}`;
        const res = await fetch(`/api/lesson/session${query}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (res.ok) {
          const data = (await res.json()) as { sessionId?: string };
          if (typeof data.sessionId === 'string' && data.sessionId) {
            cachedSessionIdRef.current = data.sessionId;
            return data.sessionId;
          }
        }
      }
    }
    throw new Error('Unable to resolve active lesson session for scenario commit.');
  }, [swState?.sessionId]);

  const handleSelectChoice = (choiceId: string) => {
    setLastCommittedKey(null);
    context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, choiceId);
    callbacks.onDraftChange(surfaceId, { selectedChoiceId: choiceId });
  };

  const handleCommit = async () => {
    if (!currentStage || !selectedChoiceId || submittingRef.current || submitting || completed) return;
    submittingRef.current = true;
    setRpcError(null);
    setSubmitting(true);
    const stageId = currentStage.stageId;
    const choiceId = selectedChoiceId;
    try {
      if (callbacks.onCommitScenarioStage) {
        await callbacks.onCommitScenarioStage(surfaceId, { stageId, choiceId });
      } else {
        const sid = await resolveSessionId();
        const res = await fetch('/api/a2ui/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sid,
            surfaceId,
            submissionId: makeSubmissionId('scn_sub'),
            fn: 'commitScenarioStage',
            args: { stageId, choiceId },
          }),
        });
        const body = (await res.json().catch(() => null)) as
          | (RpcResponse & { error?: string })
          | null;
        if (!res.ok || !body?.ok) {
          throw new Error(body?.error || `Commit RPC failed (${res.status})`);
        }
        const commitResult = body.result as ScenarioCommitResult & {
          currentStage?: unknown;
          activeStageNumber?: number;
          remainingStageRange?: { min: number; max: number };
        };
        const returnedState = isRecord(body.surface?.state) ? body.surface.state : undefined;
        context.dataContext.dataModel.set(`${statePath}/currentStageId`, commitResult.currentStageId);
        context.dataContext.dataModel.set(`${statePath}/completed`, commitResult.completed);
        context.dataContext.dataModel.set(`${statePath}/history`, commitResult.history);
        context.dataContext.dataModel.set(
          `${statePath}/committedHistory`,
          commitResult.committedHistory
        );
        const nextCurrentStage =
          returnedState && 'currentStage' in returnedState
            ? returnedState.currentStage
            : commitResult.currentStage;
        if (nextCurrentStage !== undefined) {
          context.dataContext.dataModel.set(`${statePath}/currentStage`, nextCurrentStage);
        }
        const nextStageNum =
          typeof returnedState?.activeStageNumber === 'number'
            ? returnedState.activeStageNumber
            : commitResult.activeStageNumber;
        if (typeof nextStageNum === 'number') {
          context.dataContext.dataModel.set(`${statePath}/activeStageNumber`, nextStageNum);
        }
        const nextRemaining =
          isRecord(returnedState?.remainingStageRange)
            ? returnedState.remainingStageRange
            : commitResult.remainingStageRange;
        if (nextRemaining) {
          context.dataContext.dataModel.set(`${statePath}/remainingStageRange`, nextRemaining);
        }
      }
      setLastCommittedKey(`${stageId}:${choiceId}`);
      context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, null);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Failed to commit scenario choice');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleResetWalkthrough = async () => {
    if (submittingRef.current || submitting) return;
    submittingRef.current = true;
    setRpcError(null);
    setSubmitting(true);
    try {
      if (callbacks.onResetScenarioWalkthrough) {
        await callbacks.onResetScenarioWalkthrough(surfaceId);
      } else {
        const sid = await resolveSessionId();
        const res = await fetch('/api/a2ui/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sid,
            surfaceId,
            submissionId: makeSubmissionId('scn_rst'),
            fn: 'commitScenarioStage',
            args: { action: 'reset' },
          }),
        });
        const body = (await res.json().catch(() => null)) as
          | (RpcResponse & { error?: string })
          | null;
        if (!res.ok || !body?.ok) {
          throw new Error(body?.error || `Reset RPC failed (${res.status})`);
        }
        const returnedState = isRecord(body.surface?.state) ? body.surface.state : undefined;
        const resetResult = isRecord(body.result) ? body.result : undefined;
        const nextCurrentStageId =
          typeof returnedState?.currentStageId === 'string'
            ? returnedState.currentStageId
            : typeof resetResult?.currentStageId === 'string'
              ? resetResult.currentStageId
              : '';
        if (nextCurrentStageId) {
          context.dataContext.dataModel.set(`${statePath}/currentStageId`, nextCurrentStageId);
        }
        const nextCurrentStage =
          returnedState && 'currentStage' in returnedState
            ? returnedState.currentStage
            : resetResult?.currentStage;
        if (nextCurrentStage !== undefined) {
          context.dataContext.dataModel.set(`${statePath}/currentStage`, nextCurrentStage);
        }
        context.dataContext.dataModel.set(`${statePath}/activeStageNumber`, 1);
        const nextRemaining = isRecord(returnedState?.remainingStageRange)
          ? returnedState.remainingStageRange
          : resetResult?.remainingStageRange;
        if (nextRemaining) {
          context.dataContext.dataModel.set(`${statePath}/remainingStageRange`, nextRemaining);
        }
        context.dataContext.dataModel.set(`${statePath}/completed`, false);
        context.dataContext.dataModel.set(`${statePath}/history`, []);
        context.dataContext.dataModel.set(`${statePath}/committedHistory`, []);
      }
      setLastCommittedKey(null);
      context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, null);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Failed to reset scenario walkthrough');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleDiscussTradeoffs = (entry?: HistoryEntryView) => {
    if (callbacks.isTutorStreaming) return;
    const latest = entry ?? history[history.length - 1];
    const prompt = buildScenarioDiscussTradeoffsPrompt({
      title,
      hideHeader,
      latest,
      currentStageTitle: currentStage?.title,
    });

    const ctxPayload: Record<string, unknown> = {
      surfaceId,
      title,
      stageId: latest?.stageId ?? currentStage?.stageId ?? null,
      choiceId: latest?.choiceId ?? selectedChoiceId ?? null,
      completed,
      decisionCount: history.length,
    };

    if (callbacks.onAskTutorAboutElement) {
      callbacks.onAskTutorAboutElement(prompt, ctxPayload);
      return;
    }
    callbacks.onTriggerCheckpoint({
      name: 'discuss_scenario_tradeoffs',
      surfaceId,
      sourceComponentId: context.componentModel.id,
      submissionId: makeSubmissionId('scn_ask'),
      context: { ...ctxPayload, prompt },
    });
  };

  const decisionNumber = history.length + 1;
  const remainingRange = useMemo(() => {
    const rawRange = swState?.remainingStageRange;
    if (
      isRecord(rawRange) &&
      typeof rawRange.min === 'number' &&
      typeof rawRange.max === 'number' &&
      rawRange.min >= 1 &&
      rawRange.max >= rawRange.min
    ) {
      return { min: Math.floor(rawRange.min), max: Math.floor(rawRange.max) };
    }
    if (currentStage && legacyStages.length > 0) {
      return computeRemainingStageRange(legacyStages, currentStage.stageId);
    }
    const fallbackTotal =
      typeof swState?.stageCount === 'number' && swState.stageCount >= 1
        ? Math.floor(swState.stageCount)
        : Math.max(1, legacyStages.length);
    const rem = Math.max(1, fallbackTotal - history.length);
    return { min: rem, max: rem };
  }, [swState?.remainingStageRange, swState?.stageCount, currentStage, legacyStages, history.length]);

  const progressLabel = completed
    ? `Completed · ${history.length} ${history.length === 1 ? 'decision' : 'decisions'}`
    : remainingRange.min === remainingRange.max
      ? `Decision ${decisionNumber} of ${history.length + remainingRange.max}`
      : `Decision ${decisionNumber} of ${history.length + remainingRange.min}–${history.length + remainingRange.max}`;

  return (
    <div
      className="min-w-0 space-y-5"
      data-testid="scenario-walkthrough-widget"
      data-surface-id={surfaceId}
      data-current-stage-id={currentStageId}
      data-completed={completed ? 'true' : 'false'}
      {...(hideHeader ? { role: 'region', 'aria-label': 'Scenario walkthrough' } : {})}
    >
      {/* Header */}
      {hideHeader ? (
        <div className="flex items-center">
          <span
            data-testid="scenario-stage-progress"
            className="tag shrink-0 bg-surface"
          >
            {progressLabel}
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 max-w-[68ch] break-words">
            <h3 className="text-lead leading-snug font-medium text-ink">
              <InlineText text={title} />
            </h3>
            {subtitle && (
              <p className="mt-1 text-ui text-ink-muted">
                <InlineText text={subtitle} />
              </p>
            )}
          </div>
          <span
            data-testid="scenario-stage-progress"
            className="tag shrink-0 bg-surface"
          >
            {progressLabel}
          </span>
        </div>
      )}

      {/* Calm Tutor Feedback (patched via allowlisted patch_widget fields) */}
      <TutorNote state={swState} />

      {/* Active Branching Decision */}
      {currentStage && !completed && (
        <section
          aria-label={currentStage.title}
          data-testid="scenario-active-stage"
          className="panel min-w-0 space-y-4 p-4 sm:p-5"
        >
          <div className="space-y-2">
            <p className="text-note font-medium text-accent">
              <InlineText text={currentStage.title} />
            </p>
            {currentStage.contextNote && (
              <p className="border-l-2 border-line pl-3 text-note text-ink-muted">
                <InlineText text={currentStage.contextNote} />
              </p>
            )}
            <p className="text-body break-words text-ink">
              <InlineText text={currentStage.prompt} />
            </p>
          </div>

          <div
            role="radiogroup"
            aria-label={currentStage.title}
            className="grid gap-2.5"
          >
            {currentStage.choices.map((choice) => (
              <label
                key={choice.choiceId}
                data-testid={`scenario-choice-${choice.choiceId}`}
                className="choice"
              >
                <input
                  type="radio"
                  name={`${surfaceId}-${currentStage.stageId}`}
                  value={choice.choiceId}
                  checked={selectedChoiceId === choice.choiceId}
                  onChange={() => handleSelectChoice(choice.choiceId)}
                />
                <span className="min-w-0 flex-1 space-y-0.5 break-words">
                  <span className="block text-ui font-medium text-ink">
                    <InlineText text={choice.label} />
                  </span>
                  {choice.summary && (
                    <span className="block text-note text-ink-muted">
                      <InlineText text={choice.summary} />
                    </span>
                  )}
                </span>
              </label>
            ))}
          </div>

          <div className="action-row pt-1">
            <button
              type="button"
              disabled={!selectedChoiceId || submitting}
              onClick={() => void handleCommit()}
              data-testid="scenario-commit-choice"
              className="btn-primary"
            >
              {submitting ? 'Saving…' : 'Choose'}
            </button>

            <button
              type="button"
              disabled={callbacks.isTutorStreaming}
              onClick={() => handleDiscussTradeoffs()}
              data-testid="scenario-discuss-tradeoffs"
              className="btn-quiet inline-flex items-center gap-2"
            >
              <MessageSquare className="size-4" aria-hidden="true" />
              Discuss trade-offs with Tutor
            </button>

            {history.length > 0 && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleResetWalkthrough()}
                data-testid="scenario-reset-walkthrough"
                className="btn-quiet inline-flex items-center gap-1.5"
              >
                <RotateCcw className="size-4" aria-hidden="true" />
                Start over
              </button>
            )}
          </div>
        </section>
      )}

      {/* Completion Banner */}
      {completed && (
        <section
          aria-label="Scenario walkthrough complete"
          data-testid="scenario-completed-banner"
          className="panel flex flex-wrap items-center justify-between gap-4 border-ok/40 p-5"
        >
          <div className="flex min-w-0 items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <p className="text-ui font-medium text-ink">Scenario walkthrough complete</p>
              <p className="text-note text-ink-muted">
                Review your decision timeline below, start over to compare another path, or unpack
                the trade-offs with your Tutor.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleResetWalkthrough()}
              data-testid="scenario-reset-walkthrough"
              className="btn-quiet inline-flex items-center gap-1.5"
            >
              <RotateCcw className="size-4" aria-hidden="true" />
              Start over
            </button>
            <button
              type="button"
              disabled={callbacks.isTutorStreaming}
              onClick={() => handleDiscussTradeoffs()}
              data-testid="scenario-discuss-tradeoffs"
              className="btn-secondary inline-flex items-center gap-2"
            >
              <MessageSquare className="size-4" aria-hidden="true" />
              Discuss trade-offs with Tutor
            </button>
          </div>
        </section>
      )}

      {rpcError && <WidgetError detail={rpcError}>Could not commit your choice.</WidgetError>}

      {/* Ordered Committed Decision Timeline */}
      {history.length > 0 && (
        <section aria-label="Decision timeline" className="space-y-2">
          <p className="text-note font-medium text-ink-faint">Committed decision timeline</p>
          <ol
            data-testid="scenario-decision-history"
            className="panel divide-y divide-line"
          >
            {history.map((entry, idx) => {
              const riskMeta = entry.riskLevel ? RISK_STYLES[entry.riskLevel] : null;
              const RiskIcon = riskMeta?.Icon;
              return (
                <li
                  key={`${entry.stageId}-${entry.choiceId}-${idx}`}
                  data-testid={`scenario-history-entry-${idx}`}
                  className="space-y-2 p-4 text-ui"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-note text-ink-faint">
                        {idx + 1}. <InlineText text={entry.stageTitle} />
                      </span>
                      <p className="font-medium break-words text-ink">
                        <InlineText text={entry.choiceLabel} />
                      </p>
                    </div>
                    {riskMeta && RiskIcon && (
                      <span
                        data-testid={`scenario-risk-badge-${idx}`}
                        data-risk-level={entry.riskLevel}
                        className={`tag shrink-0 gap-1 ${riskMeta.badgeClass}`}
                      >
                        <RiskIcon className="size-3.5" aria-hidden="true" />
                        {riskMeta.label}
                      </span>
                    )}
                  </div>

                  {entry.contextNote && (
                    <p
                      data-testid={`scenario-history-context-${idx}`}
                      className="border-l-2 border-line pl-3 text-note break-words text-ink-faint"
                    >
                      <InlineText text={entry.contextNote} />
                    </p>
                  )}

                  <p className="break-words text-ink-muted">
                    <InlineText text={entry.consequence} />
                  </p>

                  {entry.tradeoffNote && (
                    <p
                      data-testid={`scenario-tradeoff-note-${idx}`}
                      className="border-l-2 border-line pl-3 text-note break-words text-ink-muted"
                    >
                      <span className="font-medium text-ink">Trade-off:</span>{' '}
                      <InlineText text={entry.tradeoffNote} />
                    </p>
                  )}

                  <div className="pt-1">
                    <button
                      type="button"
                      disabled={callbacks.isTutorStreaming}
                      onClick={() => handleDiscussTradeoffs(entry)}
                      className="btn-quiet text-note text-accent"
                    >
                      Ask Tutor about this decision
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      <Sources indices={swState?.citations} />
    </div>
  );
}
