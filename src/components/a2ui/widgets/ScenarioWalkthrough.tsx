'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { CheckCircle2, MessageSquare, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import type { RpcResponse, ScenarioCommitResult, ScenarioRiskLevel } from '@/lib/contracts';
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
  consequence: string;
  tradeoffNote?: string;
  riskLevel?: ScenarioRiskLevel;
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
  choiceId: string;
  choiceLabel: string;
  consequence: string;
  tradeoffNote?: string;
  riskLevel?: ScenarioRiskLevel;
  committedAt?: string;
  submissionId?: string;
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

export function ScenarioWalkthroughView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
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

  useEffect(() => {
    if (typeof swState?.sessionId === 'string' && swState.sessionId) {
      cachedSessionIdRef.current = swState.sessionId;
    }
  }, [swState?.sessionId]);

  const stages = useMemo<WalkthroughStageView[]>(() => {
    if (!Array.isArray(swState?.stages)) return [];
    return swState.stages
      .filter((s): s is Record<string, unknown> => isRecord(s) && Array.isArray(s.choices))
      .map((s, idx) => {
        const stageId =
          typeof s.stageId === 'string' && s.stageId
            ? s.stageId
            : typeof s.stage_id === 'string'
              ? s.stage_id
              : `stage_${idx + 1}`;
        const prompt =
          typeof s.prompt === 'string' && s.prompt
            ? s.prompt
            : typeof s.promptMarkdown === 'string'
              ? s.promptMarkdown
              : typeof s.prompt_markdown === 'string'
                ? s.prompt_markdown
                : '';
        const stageTitle =
          typeof s.title === 'string' && s.title ? s.title : `Stage ${idx + 1}`;
        const contextNote =
          typeof s.contextNote === 'string' && s.contextNote
            ? s.contextNote
            : typeof s.context_note === 'string' && s.context_note
              ? s.context_note
              : undefined;

        const choices: WalkthroughChoiceView[] = (s.choices as unknown[])
          .filter(isRecord)
          .map((c, cIdx) => {
            const choiceId =
              typeof c.choiceId === 'string' && c.choiceId
                ? c.choiceId
                : typeof c.choice_id === 'string'
                  ? c.choice_id
                  : `choice_${cIdx + 1}`;
            const consequence =
              typeof c.consequence === 'string' && c.consequence
                ? c.consequence
                : typeof c.consequenceMarkdown === 'string'
                  ? c.consequenceMarkdown
                  : typeof c.consequence_markdown === 'string'
                    ? c.consequence_markdown
                    : '';
            const rawRisk = c.riskLevel ?? c.risk_level;
            const riskLevel: ScenarioRiskLevel | undefined =
              rawRisk === 'low' || rawRisk === 'medium' || rawRisk === 'high'
                ? rawRisk
                : undefined;
            const rawNext = c.nextStageId !== undefined ? c.nextStageId : c.next_stage_id;
            return {
              choiceId,
              label: typeof c.label === 'string' ? c.label : choiceId,
              ...(typeof c.summary === 'string' && c.summary ? { summary: c.summary } : {}),
              consequence,
              ...(typeof c.tradeoffNote === 'string' && c.tradeoffNote
                ? { tradeoffNote: c.tradeoffNote }
                : typeof c.tradeoff_note === 'string' && c.tradeoff_note
                  ? { tradeoffNote: c.tradeoff_note }
                  : {}),
              ...(riskLevel ? { riskLevel } : {}),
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
      });
  }, [swState?.stages]);

  const currentStageId =
    typeof swState?.currentStageId === 'string' && swState.currentStageId
      ? swState.currentStageId
      : stages[0]?.stageId ?? '';
  const currentStage = useMemo(
    () => stages.find((s) => s.stageId === currentStageId) ?? stages[0] ?? null,
    [stages, currentStageId]
  );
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
            : `Stage ${idx + 1}`,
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
      const query = match ? `?lessonId=${encodeURIComponent(decodeURIComponent(match[1]))}` : '';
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
    throw new Error('Unable to resolve active lesson session for scenario commit.');
  }, [swState?.sessionId]);

  const handleSelectChoice = (choiceId: string) => {
    setLastCommittedKey(null);
    context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, choiceId);
    callbacks.onDraftChange(surfaceId, { selectedChoiceId: choiceId });
  };

  const handleCommit = async () => {
    if (!currentStage || !selectedChoiceId || submitting || completed) return;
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
        const commitResult = body.result as ScenarioCommitResult;
        context.dataContext.dataModel.set(`${statePath}/currentStageId`, commitResult.currentStageId);
        context.dataContext.dataModel.set(`${statePath}/completed`, commitResult.completed);
        context.dataContext.dataModel.set(`${statePath}/history`, commitResult.history);
        context.dataContext.dataModel.set(
          `${statePath}/committedHistory`,
          commitResult.committedHistory
        );
      }
      setLastCommittedKey(`${stageId}:${choiceId}`);
      context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, null);
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Failed to commit scenario choice');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDiscussTradeoffs = (entry?: HistoryEntryView) => {
    if (callbacks.isTutorStreaming) return;
    const latest = entry ?? history[history.length - 1];
    const prompt = latest
      ? `In ScenarioWalkthrough "${title}", let's discuss the architectural trade-offs of choosing "${latest.choiceLabel}" during ${latest.stageTitle} (consequence: "${latest.consequence}").`
      : `In ScenarioWalkthrough "${title}", help me evaluate the trade-offs of the available options in ${currentStage?.title ?? 'the current stage'}.`;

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

  const activeStageNumber = currentStage
    ? Math.max(1, stages.findIndex((s) => s.stageId === currentStage.stageId) + 1)
    : 1;

  return (
    <div
      className="space-y-5"
      data-testid="scenario-walkthrough-widget"
      data-surface-id={surfaceId}
      data-current-stage-id={currentStageId}
      data-completed={completed ? 'true' : 'false'}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-[68ch] break-words">
          <h3 className="text-lead leading-snug font-medium text-ink">{title}</h3>
          {subtitle && (
            <p className="mt-1 text-ui text-ink-muted">
              <InlineText text={subtitle} />
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <span
            data-testid="scenario-stage-progress"
            className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-note text-ink-muted tabular-nums"
          >
            {completed
              ? `Completed · ${history.length} ${history.length === 1 ? 'decision' : 'decisions'}`
              : `Stage ${activeStageNumber} of ${Math.max(1, stages.length)}`}
          </span>
          <span className="rounded-full border border-line bg-raised px-2.5 py-0.5 text-note text-ink-muted">
            $0 deterministic
          </span>
        </div>
      </div>

      {/* Calm Tutor Feedback (patched via allowlisted patch_widget fields) */}
      <TutorNote state={swState} />

      {/* Active Branching Decision Stage */}
      {currentStage && !completed && (
        <section
          aria-label={currentStage.title}
          data-testid="scenario-active-stage"
          className="panel space-y-4 p-5"
        >
          <div className="space-y-2">
            <p className="text-note font-medium text-accent">{currentStage.title}</p>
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

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              disabled={!selectedChoiceId || submitting}
              onClick={() => void handleCommit()}
              data-testid="scenario-commit-choice"
              className="btn-primary"
            >
              {submitting ? 'Committing…' : 'Commit choice ($0)'}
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
                Review your decision timeline below or unpack the architectural trade-offs with your
                Tutor.
              </p>
            </div>
          </div>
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
                        {idx + 1}. {entry.stageTitle}
                      </span>
                      <p className="font-medium break-words text-ink">
                        <InlineText text={entry.choiceLabel} />
                      </p>
                    </div>
                    {riskMeta && RiskIcon && (
                      <span
                        data-testid={`scenario-risk-badge-${idx}`}
                        data-risk-level={entry.riskLevel}
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-note ${riskMeta.badgeClass}`}
                      >
                        <RiskIcon className="size-3.5" aria-hidden="true" />
                        {riskMeta.label}
                      </span>
                    )}
                  </div>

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
