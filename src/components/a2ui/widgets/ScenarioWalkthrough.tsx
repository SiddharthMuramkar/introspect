'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import {
  CheckCircle2,
  MessageSquare,
  RotateCcw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
} from 'lucide-react';
import type { RpcResponse, ScenarioCommitResult, ScenarioRiskLevel } from '@/lib/contracts';
import { computeRemainingStageRange } from '@/lib/a2ui/scenario-walkthrough';
import {
  InlineText,
  isRecord,
  makeSubmissionId,
  resolveStatePath,
  resolveTextProp,
  RISK_META,
  Sources,
  TutorNote,
  useDataModelSlice,
  useWidgetCallbacks,
  WidgetError,
} from './shared';

interface WalkthroughChoiceView {
  choiceId: string;
  label: string;
  nextStageId: string | null;
}

interface WalkthroughStageView {
  stageId: string;
  title: string;
  prompt: string;
  contextNote?: string;
  choices: WalkthroughChoiceView[];
}

interface RevealedChoiceOutcomeView {
  choiceId: string;
  label: string;
  summary?: string;
  consequence: string;
  tradeoffNote?: string;
  riskLevel?: ScenarioRiskLevel;
  isSelected: boolean;
  displayLetter: string;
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
  choiceOutcomes?: RevealedChoiceOutcomeView[];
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

const RISK_ICONS: Record<ScenarioRiskLevel, typeof ShieldCheck> = {
  low: ShieldCheck,
  medium: ShieldQuestion,
  high: ShieldAlert,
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
  const [statusAnnouncement, setStatusAnnouncement] = useState('');
  const cachedSessionIdRef = useRef<string>('');
  const submittingRef = useRef(false);
  const latestOutcomeRef = useRef<HTMLElement | null>(null);
  const completionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const committedHereRef = useRef(false);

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
      const selectedChoiceId =
        typeof entry.choiceId === 'string' ? entry.choiceId : `choice_${idx + 1}`;
      const rawChoiceOutcomes = Array.isArray(entry.choiceOutcomes) ? entry.choiceOutcomes : [];
      const choiceOutcomes: RevealedChoiceOutcomeView[] = rawChoiceOutcomes
        .filter(isRecord)
        .map((o, oIdx) => {
          const oChoiceId =
            typeof o.choiceId === 'string' && o.choiceId ? o.choiceId : `choice_${oIdx + 1}`;
          const oRisk: ScenarioRiskLevel | undefined =
            o.riskLevel === 'low' || o.riskLevel === 'medium' || o.riskLevel === 'high'
              ? o.riskLevel
              : undefined;
          const oConsequence =
            typeof o.consequence === 'string' && o.consequence
              ? o.consequence
              : typeof o.consequenceMarkdown === 'string'
                ? o.consequenceMarkdown
                : '';
          const displayLetter =
            typeof o.displayLetter === 'string' && o.displayLetter
              ? o.displayLetter
              : String.fromCharCode(65 + oIdx);
          return {
            choiceId: oChoiceId,
            label: typeof o.label === 'string' && o.label ? o.label : oChoiceId,
            ...(typeof o.summary === 'string' && o.summary ? { summary: o.summary } : {}),
            consequence: oConsequence,
            ...(typeof o.tradeoffNote === 'string' && o.tradeoffNote
              ? { tradeoffNote: o.tradeoffNote }
              : {}),
            ...(oRisk ? { riskLevel: oRisk } : {}),
            isSelected:
              typeof o.isSelected === 'boolean' ? o.isSelected : oChoiceId === selectedChoiceId,
            displayLetter,
          };
        });

      return {
        stageId: typeof entry.stageId === 'string' ? entry.stageId : `stage_${idx + 1}`,
        stageTitle:
          typeof entry.stageTitle === 'string' && entry.stageTitle
            ? entry.stageTitle
            : `Decision ${idx + 1}`,
        ...(typeof entry.contextNote === 'string' && entry.contextNote
          ? { contextNote: entry.contextNote }
          : {}),
        choiceId: selectedChoiceId,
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
        ...(choiceOutcomes.length > 0 ? { choiceOutcomes } : {}),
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
    committedHereRef.current = true;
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
      committedHereRef.current = false;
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

  const totalDots = Math.min(
    8,
    completed ? Math.max(1, history.length) : Math.max(1, history.length + remainingRange.max)
  );

  const riskTally = useMemo(() => {
    let low = 0;
    let medium = 0;
    let high = 0;
    for (const entry of history) {
      if (entry.riskLevel === 'low') low += 1;
      else if (entry.riskLevel === 'medium') medium += 1;
      else if (entry.riskLevel === 'high') high += 1;
    }
    return { low, medium, high, total: low + medium + high };
  }, [history]);

  const latestOutcome = history.length > 0 ? history[history.length - 1] : null;
  const prevCommitMetaRef = useRef({ historyLen: history.length, completed });

  useEffect(() => {
    const prev = prevCommitMetaRef.current;
    const historyGrew = history.length > prev.historyLen;
    const justCompleted = completed && !prev.completed;
    const wasReset = prev.historyLen > 0 && history.length === 0 && !completed;
    prevCommitMetaRef.current = { historyLen: history.length, completed };

    if (wasReset) {
      committedHereRef.current = false;
      setStatusAnnouncement('Scenario walkthrough reset.');
      return;
    }

    if (historyGrew || justCompleted) {
      const latest = history[history.length - 1];
      const parts: string[] = [];
      if (latest) {
        const riskLabel = latest.riskLevel ? RISK_META[latest.riskLevel].label : '';
        const allOptionsNote =
          latest.choiceOutcomes && latest.choiceOutcomes.length > 1
            ? ` Outcomes for all ${latest.choiceOutcomes.length} options are now shown.`
            : '';
        parts.push(
          `${latest.stageTitle}: ${latest.choiceLabel}.${riskLabel ? ` ${riskLabel}.` : ''}${latest.consequence ? ` ${latest.consequence}` : ''}${allOptionsNote}`
        );
      }
      if (completed) {
        const tallyParts: string[] = [];
        if (riskTally.low > 0) tallyParts.push(`${riskTally.low} low-risk`);
        if (riskTally.medium > 0) tallyParts.push(`${riskTally.medium} moderate-risk`);
        if (riskTally.high > 0) tallyParts.push(`${riskTally.high} high-risk`);
        const tallyText = tallyParts.length > 0 ? ` (${tallyParts.join(', ')})` : '';
        parts.push(
          `Scenario walkthrough complete after ${history.length} ${history.length === 1 ? 'decision' : 'decisions'}${tallyText}.`
        );
      }
      if (parts.length > 0) {
        setStatusAnnouncement(parts.join(' '));
      }

      if (committedHereRef.current) {
        committedHereRef.current = false;
        if (completed) {
          completionHeadingRef.current?.focus();
        } else {
          latestOutcomeRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }
  }, [history, completed, riskTally]);

  const CompletionHeadingTag = hideHeader ? 'h3' : 'h4';

  const progressCluster = (
    <div className="flex flex-wrap items-center gap-2.5">
      <div className="flex items-center gap-1.5" aria-hidden="true">
        {Array.from({ length: totalDots }).map((_, dotIdx) => {
          const isDone = dotIdx < history.length;
          const isActive = !completed && dotIdx === history.length;
          const doneRisk = isDone ? history[dotIdx]?.riskLevel : undefined;
          const dotColor = isDone
            ? doneRisk === 'high'
              ? 'bg-bad'
              : doneRisk === 'medium'
                ? 'bg-warn'
                : 'bg-ok'
            : isActive
              ? 'bg-accent'
              : 'bg-line';
          return (
            <span
              key={dotIdx}
              className={`size-2 rounded-full transition-colors ${dotColor}`}
            />
          );
        })}
      </div>
      <span
        data-testid="scenario-stage-progress"
        className={`inline-flex shrink-0 items-center gap-1.5 text-note font-medium tabular-nums ${
          completed ? 'text-ok' : 'text-ink-muted'
        }`}
      >
        {completed && <CheckCircle2 className="size-3.5" aria-hidden="true" />}
        {progressLabel}
      </span>
    </div>
  );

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
        <div className="flex items-center">{progressCluster}</div>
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
          {progressCluster}
        </div>
      )}

      {/* Persistent live region announcing committed decision outcomes & completion */}
      <div
        role="status"
        aria-live="polite"
        data-testid="scenario-status-live"
        className="sr-only"
      >
        {statusAnnouncement}
      </div>

      {/* Calm Tutor Feedback (patched via allowlisted patch_widget fields) */}
      <TutorNote state={swState} />

      {/* Immediate Latest Decision Outcome directly above active stage */}
      {latestOutcome && !completed && (() => {
        const riskMeta = latestOutcome.riskLevel ? RISK_META[latestOutcome.riskLevel] : null;
        const RiskIcon = latestOutcome.riskLevel ? RISK_ICONS[latestOutcome.riskLevel] : null;
        const borderTone =
          latestOutcome.riskLevel === 'high'
            ? 'border-bad/40 bg-bad/[0.06]'
            : latestOutcome.riskLevel === 'medium'
              ? 'border-warn/40 bg-warn/[0.06]'
              : latestOutcome.riskLevel === 'low'
                ? 'border-ok/40 bg-ok/[0.06]'
                : 'border-accent/35 bg-surface';
        const latestOutcomes = latestOutcome.choiceOutcomes ?? [];
        return (
          <section
            ref={latestOutcomeRef}
            aria-label="Latest decision outcome"
            data-testid="scenario-latest-outcome"
            className={`min-w-0 space-y-3 rounded-xl border p-4 text-ui ${borderTone}`}
          >
            <div className="min-w-0 space-y-0.5">
              <p className="text-note font-semibold tracking-wide text-accent uppercase">
                Latest decision outcome
              </p>
              <p className="text-note font-medium text-ink-faint">
                <InlineText text={latestOutcome.stageTitle} />
              </p>
            </div>

            {latestOutcomes.length > 0 ? (
              <ul
                data-testid="scenario-latest-outcomes-list"
                aria-label={`Latest decision: all option outcomes for ${latestOutcome.stageTitle}`}
                className="min-w-0 space-y-2.5"
              >
                {latestOutcomes.map((outcome) => {
                  const oRiskMeta = outcome.riskLevel ? RISK_META[outcome.riskLevel] : null;
                  const ORiskIcon = outcome.riskLevel ? RISK_ICONS[outcome.riskLevel] : null;
                  const showSummary =
                    Boolean(outcome.summary) && outcome.summary !== outcome.consequence;
                  return (
                    <li
                      key={outcome.choiceId}
                      data-testid={`scenario-latest-choice-outcome-${outcome.choiceId}`}
                      data-selected={outcome.isSelected ? 'true' : 'false'}
                      data-display-letter={outcome.displayLetter}
                      className={`min-w-0 space-y-2 rounded-lg border p-3 text-ui ${
                        outcome.isSelected
                          ? 'border-accent/55 border-l-2 border-l-accent bg-surface'
                          : 'border-line bg-canvas/70'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-start gap-2">
                          <span
                            aria-hidden="true"
                            className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded border text-[0.75rem] font-semibold ${
                              outcome.isSelected
                                ? 'border-accent/60 bg-accent/20 text-accent'
                                : 'border-line bg-raised text-ink-faint'
                            }`}
                          >
                            {outcome.displayLetter}
                          </span>
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="text-ui leading-snug font-semibold break-words text-ink">
                              <span className="sr-only">Option {outcome.displayLetter}: </span>
                              <InlineText text={outcome.label} />
                            </p>
                            {outcome.isSelected && (
                              <span
                                data-testid="scenario-latest-your-choice-badge"
                                className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-note leading-none font-semibold text-accent"
                              >
                                <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                                Your choice
                              </span>
                            )}
                          </div>
                        </div>
                        {oRiskMeta && ORiskIcon && (
                          <span
                            data-testid={
                              outcome.isSelected ? 'scenario-latest-risk-badge' : undefined
                            }
                            data-risk-level={outcome.riskLevel}
                            className={`tag shrink-0 gap-1 ${oRiskMeta.badgeClass}`}
                          >
                            <ORiskIcon className="size-3.5" aria-hidden="true" />
                            {oRiskMeta.label}
                          </span>
                        )}
                      </div>
                      {showSummary && outcome.summary && (
                        <p className="text-note break-words text-ink-muted">
                          <InlineText text={outcome.summary} />
                        </p>
                      )}
                      <p className="text-ui break-words text-ink">
                        <InlineText text={outcome.consequence} />
                      </p>
                      {outcome.tradeoffNote && (
                        <div
                          data-testid={
                            outcome.isSelected ? 'scenario-latest-tradeoff-note' : undefined
                          }
                          className="rounded-md border border-warn/30 bg-warn/[0.07] px-3 py-1.5 text-note break-words text-ink-muted"
                        >
                          <span className="inline-flex items-center gap-1 font-semibold text-warn">
                            <Scale className="size-3.5 shrink-0" aria-hidden="true" />
                            Trade-off:
                          </span>{' '}
                          <InlineText text={outcome.tradeoffNote} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-ui leading-snug font-semibold break-words text-ink">
                      <InlineText text={latestOutcome.choiceLabel} />
                    </p>
                    <span
                      data-testid="scenario-latest-your-choice-badge"
                      className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-note leading-none font-semibold text-accent"
                    >
                      <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                      Your choice
                    </span>
                  </div>
                  {riskMeta && RiskIcon && (
                    <span
                      data-testid="scenario-latest-risk-badge"
                      data-risk-level={latestOutcome.riskLevel}
                      className={`tag shrink-0 gap-1 ${riskMeta.badgeClass}`}
                    >
                      <RiskIcon className="size-3.5" aria-hidden="true" />
                      {riskMeta.label}
                    </span>
                  )}
                </div>
                <p className="text-ui break-words text-ink">
                  <InlineText text={latestOutcome.consequence} />
                </p>
                {latestOutcome.tradeoffNote && (
                  <div
                    data-testid="scenario-latest-tradeoff-note"
                    className="rounded-md border border-warn/30 bg-warn/[0.07] px-3 py-1.5 text-note break-words text-ink-muted"
                  >
                    <span className="inline-flex items-center gap-1 font-semibold text-warn">
                      <Scale className="size-3.5 shrink-0" aria-hidden="true" />
                      Trade-off:
                    </span>{' '}
                    <InlineText text={latestOutcome.tradeoffNote} />
                  </div>
                )}
              </>
            )}
          </section>
        );
      })()}

      {/* Active Branching Decision */}
      {currentStage && !completed && (
        <section
          aria-label={currentStage.title}
          data-testid="scenario-active-stage"
          className="panel min-w-0 space-y-4 p-4 sm:p-5"
        >
          <div className="space-y-2.5">
            <p className="text-note font-semibold text-accent">
              <InlineText text={currentStage.title} />
            </p>
            {currentStage.contextNote && (
              <div className="border-l-2 border-role-user/60 py-0.5 pl-3.5">
                <p className="text-note font-semibold text-role-user">
                  Situation
                </p>
                <p className="mt-1 text-note break-words text-ink-muted">
                  <InlineText text={currentStage.contextNote} />
                </p>
              </div>
            )}
            <p className="text-body break-words text-ink">
              <InlineText text={currentStage.prompt} />
            </p>
          </div>

          <div
            role="radiogroup"
            aria-label={`Choices for ${currentStage.title}`}
            className="grid gap-2.5"
          >
            {currentStage.choices.map((choice, cIdx) => {
              const isSelected = selectedChoiceId === choice.choiceId;
              const letter = String.fromCharCode(65 + cIdx);
              return (
                <label
                  key={choice.choiceId}
                  data-testid={`scenario-choice-${choice.choiceId}`}
                  data-display-letter={letter}
                  className={`choice min-w-0 transition-colors ${
                    isSelected ? '' : 'hover:border-accent/45'
                  }`}
                >
                  <input
                    type="radio"
                    name={`${surfaceId}-${currentStage.stageId}`}
                    value={choice.choiceId}
                    checked={isSelected}
                    onChange={() => handleSelectChoice(choice.choiceId)}
                  />
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border text-note font-semibold transition-colors ${
                      isSelected
                        ? 'border-accent/60 bg-accent/20 text-accent'
                        : 'border-line bg-raised text-ink-faint'
                    }`}
                  >
                    {letter}
                  </span>
                  <span className="min-w-0 flex-1 space-y-0.5 break-words">
                    <span className="block text-ui font-semibold text-ink">
                      <span className="sr-only">Option {letter}: </span>
                      <InlineText text={choice.label} />
                    </span>
                  </span>
                </label>
              );
            })}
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
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-ok/40 bg-ok/[0.07] p-5"
        >
          <div className="flex min-w-0 items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden="true" />
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <CompletionHeadingTag
                  ref={completionHeadingRef}
                  tabIndex={-1}
                  className="rounded-sm text-ui font-semibold text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Scenario walkthrough complete
                </CompletionHeadingTag>
                {riskTally.total > 0 && (
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-note tabular-nums">
                    {riskTally.low > 0 && (
                      <span className={`rounded border px-1.5 py-0.5 text-[0.75rem] font-medium ${RISK_META.low.badgeClass}`}>
                        {riskTally.low} low-risk
                      </span>
                    )}
                    {riskTally.medium > 0 && (
                      <span className={`rounded border px-1.5 py-0.5 text-[0.75rem] font-medium ${RISK_META.medium.badgeClass}`}>
                        {riskTally.medium} moderate-risk
                      </span>
                    )}
                    {riskTally.high > 0 && (
                      <span className={`rounded border px-1.5 py-0.5 text-[0.75rem] font-medium ${RISK_META.high.badgeClass}`}>
                        {riskTally.high} high-risk
                      </span>
                    )}
                  </span>
                )}
              </div>
              <p className="text-note text-ink-muted">
                Review your decision timeline below, choose Start over to explore alternate paths,
                or unpack the trade-offs with your Tutor.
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

      {/* Ordered Connected Decision Timeline */}
      {history.length > 0 && (
        <section aria-label="Decision timeline" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-note font-medium text-ink-faint">Committed decision timeline</p>
            <div
              role="group"
              data-testid="scenario-risk-legend"
              aria-label="Risk level legend"
              className="flex flex-wrap items-center gap-3 text-note text-ink-faint"
            >
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 rounded-full bg-ok" />
                {RISK_META.low.label}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 rounded-full bg-warn" />
                {RISK_META.medium.label}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 rounded-full bg-bad" />
                {RISK_META.high.label}
              </span>
            </div>
          </div>
          <ol
            data-testid="scenario-decision-history"
            className={`relative space-y-3 pl-7 ${
              history.length > 1
                ? 'before:absolute before:top-6 before:bottom-6 before:left-[0.75rem] before:w-px before:bg-line'
                : ''
            }`}
          >
            {history.map((entry, idx) => {
              const riskMeta = entry.riskLevel ? RISK_META[entry.riskLevel] : null;
              const RiskIcon = entry.riskLevel ? RISK_ICONS[entry.riskLevel] : null;
              const isLatest = idx === history.length - 1;
              return (
                <li
                  key={`${entry.stageId}-${entry.choiceId}-${idx}`}
                  data-testid={`scenario-history-entry-${idx}`}
                  className="relative"
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-4 -left-7 flex size-6 items-center justify-center rounded-full text-[0.75rem] font-semibold tabular-nums ring-4 ring-canvas ${
                      riskMeta ? riskMeta.className : 'bg-accent text-canvas'
                    }`}
                  >
                    {idx + 1}
                  </span>

                  <div
                    className={`min-w-0 space-y-2.5 rounded-xl border bg-surface p-4 text-ui ${
                      isLatest ? 'border-accent/40' : 'border-line'
                    }`}
                  >
                    <p className="text-note font-medium text-ink-faint">
                      <InlineText text={entry.stageTitle} />
                    </p>

                    {entry.contextNote && (
                      <div
                        data-testid={`scenario-history-context-${idx}`}
                        className="rounded-r-md border-l-2 border-role-user/50 bg-role-user/[0.05] px-3 py-1.5 text-note break-words text-ink-muted"
                      >
                        <span className="font-semibold text-role-user">Situation:</span>{' '}
                        <InlineText text={entry.contextNote} />
                      </div>
                    )}

                    {entry.choiceOutcomes && entry.choiceOutcomes.length > 0 ? (
                      <ul
                        data-testid={`scenario-outcomes-list-${idx}`}
                        aria-label={`Timeline decision ${idx + 1}: all option outcomes for ${entry.stageTitle}`}
                        className="min-w-0 space-y-2.5"
                      >
                        {entry.choiceOutcomes.map((outcome) => {
                          const oRiskMeta = outcome.riskLevel ? RISK_META[outcome.riskLevel] : null;
                          const ORiskIcon = outcome.riskLevel
                            ? RISK_ICONS[outcome.riskLevel]
                            : null;
                          const showSummary =
                            Boolean(outcome.summary) && outcome.summary !== outcome.consequence;
                          return (
                            <li
                              key={outcome.choiceId}
                              data-testid={`scenario-outcome-${idx}-${outcome.choiceId}`}
                              data-selected={outcome.isSelected ? 'true' : 'false'}
                              data-display-letter={outcome.displayLetter}
                              className={`min-w-0 space-y-2 rounded-lg border p-3 text-ui ${
                                outcome.isSelected
                                  ? 'border-accent/55 border-l-2 border-l-accent bg-accent/[0.06]'
                                  : 'border-line bg-canvas/70'
                              }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="flex min-w-0 flex-1 items-start gap-2">
                                  <span
                                    aria-hidden="true"
                                    className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded border text-[0.75rem] font-semibold ${
                                      outcome.isSelected
                                        ? 'border-accent/60 bg-accent/20 text-accent'
                                        : 'border-line bg-raised text-ink-faint'
                                    }`}
                                  >
                                    {outcome.displayLetter}
                                  </span>
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <p className="text-body leading-snug font-semibold break-words text-ink">
                                      <span className="sr-only">
                                        Option {outcome.displayLetter}:{' '}
                                      </span>
                                      <InlineText text={outcome.label} />
                                    </p>
                                    {outcome.isSelected && (
                                      <span
                                        data-testid={`scenario-your-choice-badge-${idx}`}
                                        className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-note leading-none font-semibold text-accent"
                                      >
                                        <CheckCircle2
                                          className="size-3.5 shrink-0"
                                          aria-hidden="true"
                                        />
                                        Your choice
                                      </span>
                                    )}
                                  </div>
                                </div>
                                {oRiskMeta && ORiskIcon && (
                                  <span
                                    data-testid={
                                      outcome.isSelected
                                        ? `scenario-risk-badge-${idx}`
                                        : `scenario-outcome-risk-badge-${idx}-${outcome.choiceId}`
                                    }
                                    data-risk-level={outcome.riskLevel}
                                    className={`tag shrink-0 gap-1 ${oRiskMeta.badgeClass}`}
                                  >
                                    <ORiskIcon className="size-3.5" aria-hidden="true" />
                                    {oRiskMeta.label}
                                  </span>
                                )}
                              </div>

                              {showSummary && outcome.summary && (
                                <p className="text-note break-words text-ink-muted">
                                  <InlineText text={outcome.summary} />
                                </p>
                              )}

                              <p className="break-words text-ink">
                                <InlineText text={outcome.consequence} />
                              </p>

                              {outcome.tradeoffNote && (
                                <div
                                  data-testid={
                                    outcome.isSelected
                                      ? `scenario-tradeoff-note-${idx}`
                                      : `scenario-outcome-tradeoff-${idx}-${outcome.choiceId}`
                                  }
                                  className="rounded-md border border-warn/30 bg-warn/[0.07] px-3 py-2 text-note break-words text-ink-muted"
                                >
                                  <p className="inline-flex items-center gap-1.5 font-semibold text-warn">
                                    <Scale className="size-3.5 shrink-0" aria-hidden="true" />
                                    Trade-off
                                  </p>
                                  <p className="mt-1">
                                    <InlineText text={outcome.tradeoffNote} />
                                  </p>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <p className="text-body leading-snug font-semibold break-words text-ink">
                              <InlineText text={entry.choiceLabel} />
                            </p>
                            <span
                              data-testid={`scenario-your-choice-badge-${idx}`}
                              className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-note leading-none font-semibold text-accent"
                            >
                              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                              Your choice
                            </span>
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

                        <p className="break-words text-ink">
                          <InlineText text={entry.consequence} />
                        </p>

                        {entry.tradeoffNote && (
                          <div
                            data-testid={`scenario-tradeoff-note-${idx}`}
                            className="rounded-md border border-warn/30 bg-warn/[0.07] px-3 py-2 text-note break-words text-ink-muted"
                          >
                            <p className="inline-flex items-center gap-1.5 font-semibold text-warn">
                              <Scale className="size-3.5 shrink-0" aria-hidden="true" />
                              Trade-off
                            </p>
                            <p className="mt-1">
                              <InlineText text={entry.tradeoffNote} />
                            </p>
                          </div>
                        )}
                      </>
                    )}

                    <div className="pt-0.5">
                      <button
                        type="button"
                        disabled={callbacks.isTutorStreaming}
                        onClick={() => handleDiscussTradeoffs(entry)}
                        className="btn-quiet inline-flex items-center gap-1.5 text-note text-accent"
                      >
                        <MessageSquare className="size-3.5" aria-hidden="true" />
                        Ask Tutor about this decision
                      </button>
                    </div>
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
