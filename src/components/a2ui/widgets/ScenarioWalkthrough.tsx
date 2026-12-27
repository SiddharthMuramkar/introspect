'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import {
  CheckCircle2,
  ChevronDown,
  MessageSquare,
  RotateCcw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
} from 'lucide-react';
import type { RpcResponse, ScenarioCommitResult, ScenarioRiskLevel } from '@/lib/contracts';
import {
  computeRemainingStageRange,
  resolveScenarioWalkthroughPresentation,
} from '@/lib/a2ui/scenario-walkthrough';
import {
  DOUBLE_CLICK_GUARD_MS,
  LESSON_NO_ANSWER_MESSAGE,
  createDoubleClickGuard,
  focusElementAfterAction,
  normalizeLessonActionError,
} from '@/lib/a2ui/step-resilience';
import {
  ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS,
  ASK_TUTOR_SECONDARY_ARIA_DISABLED_CLASS,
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

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

interface WalkthroughChoiceView {
  choiceId: string;
  label: string;
  nextStageId: string | null;
}

interface WalkthroughStageView {
  stageId: string;
  beatId?: string;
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
  beatId?: string;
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
  const beatId =
    typeof raw.beatId === 'string' && raw.beatId
      ? raw.beatId
      : typeof raw.beat_id === 'string' && raw.beat_id
        ? raw.beat_id
        : undefined;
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
    ...(beatId ? { beatId } : {}),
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

function findVerticalScrollContainer(el: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const style = window.getComputedStyle(cur);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      cur.scrollHeight > cur.clientHeight
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function ScenarioOptionOutcomeCard({
  outcome,
  variant,
  asListItem = true,
  testId,
  yourChoiceBadgeTestId,
  riskBadgeTestId,
  tradeoffTestId,
}: {
  outcome: RevealedChoiceOutcomeView;
  variant: 'featured' | 'timeline';
  asListItem?: boolean;
  testId?: string;
  yourChoiceBadgeTestId?: string;
  riskBadgeTestId?: string;
  tradeoffTestId?: string;
}) {
  const oRiskMeta = outcome.riskLevel ? RISK_META[outcome.riskLevel] : null;
  const ORiskIcon = outcome.riskLevel ? RISK_ICONS[outcome.riskLevel] : null;
  const showSummary = Boolean(outcome.summary) && outcome.summary !== outcome.consequence;
  const containerClass = `min-w-0 space-y-2 rounded-lg border p-3 text-ui ${
    outcome.isSelected
      ? variant === 'featured'
        ? 'border-accent/55 border-l-2 border-l-accent bg-surface'
        : 'border-accent/55 border-l-2 border-l-accent bg-accent/[0.06]'
      : 'border-line bg-canvas/70'
  }`;

  const content = (
    <>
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
            <p
              className={`${
                variant === 'timeline' ? 'text-body' : 'text-ui'
              } leading-snug font-semibold break-words text-ink`}
            >
              <span className="sr-only">Option {outcome.displayLetter}: </span>
              <InlineText text={outcome.label} />
            </p>
            {outcome.isSelected && (
              <span
                data-testid={yourChoiceBadgeTestId}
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
            data-testid={riskBadgeTestId}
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

      <p className={`${variant === 'featured' ? 'text-ui ' : ''}break-words text-ink`}>
        <InlineText text={outcome.consequence} />
      </p>

      {outcome.tradeoffNote &&
        (variant === 'featured' ? (
          <div
            data-testid={tradeoffTestId}
            className="rounded-md border border-warn/30 bg-warn/[0.07] px-3 py-1.5 text-note break-words text-ink-muted"
          >
            <span className="inline-flex items-center gap-1 font-semibold text-warn">
              <Scale className="size-3.5 shrink-0" aria-hidden="true" />
              Trade-off:
            </span>{' '}
            <InlineText text={outcome.tradeoffNote} />
          </div>
        ) : (
          <div
            data-testid={tradeoffTestId}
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
        ))}
    </>
  );

  if (asListItem) {
    return (
      <li
        data-testid={testId}
        data-selected={outcome.isSelected ? 'true' : 'false'}
        data-display-letter={outcome.displayLetter}
        className={containerClass}
      >
        {content}
      </li>
    );
  }

  return (
    <div
      data-testid={testId}
      data-selected={outcome.isSelected ? 'true' : 'false'}
      data-display-letter={outcome.displayLetter}
      className={containerClass}
    >
      {content}
    </div>
  );
}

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
  const currentBeatId = callbacks.currentBeatId ?? null;
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'stage_scenario_walkthrough';
  const statePath = resolveStatePath(props.statePath, '/scenarioWalkthrough');

  const swState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const title = resolveTextProp(context, props.title, 'Scenario Walkthrough');
  const subtitle = resolveTextProp(context, props.subtitle, '');

  const [submitting, setSubmitting] = useState(false);
  const [rpcError, setRpcError] = useState<{
    kind: 'signed_out' | 'no_answer' | 'server_error';
    message: string;
  } | null>(null);
  const [lastCommittedKey, setLastCommittedKey] = useState<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');
  const [justCommitted, setJustCommitted] = useState<{
    beatId: string | null;
    historyIndex: number;
    stageId: string;
    scrollSeq: number;
  } | null>(null);
  const [openTimelineRowKey, setOpenTimelineRowKey] = useState<string | null>(null);

  const cachedSessionIdRef = useRef<string>('');
  const submittingRef = useRef(false);
  const latestOutcomeRef = useRef<HTMLElement | null>(null);
  const activeStageRef = useRef<HTMLElement | null>(null);
  const committedHereRef = useRef(false);
  const lastActionFromPointerRef = useRef(false);
  const pendingResetFocusRef = useRef<{
    fromPointer: boolean;
    waitForEmptyHistory: boolean;
  } | null>(null);
  const pendingScrollSeqRef = useRef<number | null>(null);
  const scrollSeqCounterRef = useRef(0);
  const rowRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const pendingRowAnchorRef = useRef<{
    rowKey: string;
    beforeTop: number;
    container: HTMLElement | null;
  } | null>(null);
  const prevBeatIdRef = useRef<string | null>(currentBeatId);
  const swapGuardRef = useRef(createDoubleClickGuard());
  const pendingCommitRef = useRef<{
    submissionId: string;
    stageId: string;
    choiceId: string;
    prevHistoryLen: number;
    ambiguous: boolean;
  } | null>(null);
  const pendingResetRef = useRef<{
    submissionId: string;
    ambiguous: boolean;
  } | null>(null);

  useEffect(() => {
    if (typeof swState?.sessionId === 'string' && swState.sessionId) {
      cachedSessionIdRef.current = swState.sessionId;
    }
  }, [swState?.sessionId]);

  // Clear local "just committed" and open-row state whenever the Learner moves to another Step
  useEffect(() => {
    if (prevBeatIdRef.current !== currentBeatId) {
      prevBeatIdRef.current = currentBeatId;
      setJustCommitted(null);
      setOpenTimelineRowKey(null);
      pendingScrollSeqRef.current = null;
      pendingRowAnchorRef.current = null;
    }
  }, [currentBeatId]);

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
      const beatId =
        typeof entry.beatId === 'string' && entry.beatId
          ? entry.beatId
          : typeof entry.beat_id === 'string' && entry.beat_id
            ? entry.beat_id
            : undefined;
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
        ...(beatId ? { beatId } : {}),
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
    if (swapGuardRef.current.isGuarded()) return;
    setLastCommittedKey(null);
    context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, choiceId);
    callbacks.onDraftChange(surfaceId, { selectedChoiceId: choiceId });
  };

  const handleCommit = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (swapGuardRef.current.isGuarded()) return;
    if (!currentStage || !selectedChoiceId || submittingRef.current || submitting || completed) return;
    const fromPointer = Boolean(e && e.detail > 0);
    lastActionFromPointerRef.current = fromPointer;
    submittingRef.current = true;
    committedHereRef.current = true;
    setRpcError(null);
    setSubmitting(true);
    const stageId = currentStage.stageId;
    const choiceId = selectedChoiceId;
    const prevHistoryLen = history.length;

    const existingPending = pendingCommitRef.current;
    let submissionId =
      existingPending &&
      existingPending.stageId === stageId &&
      existingPending.choiceId === choiceId
        ? existingPending.submissionId
        : makeSubmissionId('scn_sub');

    try {
      // After a lost request/reply, check server state FIRST so a dropped reply never double-commits
      if (existingPending?.ambiguous && callbacks.onRefreshSurfaceState) {
        const freshSurface = await callbacks.onRefreshSurfaceState(surfaceId);
        const freshState = isRecord(freshSurface?.state) ? freshSurface.state : null;
        const freshHistory = Array.isArray(freshState?.history)
          ? freshState.history.filter(isRecord)
          : Array.isArray(freshState?.committedHistory)
            ? freshState.committedHistory.filter(isRecord)
            : [];
        const alreadyCommitted =
          Boolean(freshState?.completed) ||
          freshHistory.length > existingPending.prevHistoryLen ||
          freshHistory.some(
            (entry) =>
              entry.submissionId === existingPending.submissionId ||
              entry.stageId === existingPending.stageId
          );
        if (alreadyCommitted) {
          pendingCommitRef.current = null;
          callbacks.onClearSurfaceDraft?.(surfaceId);
          setLastCommittedKey(`${existingPending.stageId}:${existingPending.choiceId}`);
          context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, null);
          return;
        }
        // Server confirmed the lost request was NOT carried out -> carry it out now
        if (
          existingPending.stageId === stageId &&
          existingPending.choiceId === choiceId
        ) {
          submissionId = existingPending.submissionId;
        } else {
          submissionId = makeSubmissionId('scn_sub');
        }
      }

      pendingCommitRef.current = {
        submissionId,
        stageId,
        choiceId,
        prevHistoryLen,
        ambiguous: false,
      };

      if (callbacks.onCommitScenarioStage) {
        await callbacks.onCommitScenarioStage(surfaceId, { stageId, choiceId, submissionId });
      } else {
        const sid = await resolveSessionId();
        const res = await fetch('/api/a2ui/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sid,
            surfaceId,
            submissionId,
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
      pendingCommitRef.current = null;
      setLastCommittedKey(`${stageId}:${choiceId}`);
      context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, null);
    } catch (err) {
      committedHereRef.current = false;
      const normalized = normalizeLessonActionError(err);
      if (normalized.kind === 'no_answer') {
        pendingCommitRef.current = {
          submissionId: existingPending?.ambiguous ? existingPending.submissionId : submissionId,
          stageId: existingPending?.ambiguous ? existingPending.stageId : stageId,
          choiceId: existingPending?.ambiguous ? existingPending.choiceId : choiceId,
          prevHistoryLen: existingPending?.ambiguous ? existingPending.prevHistoryLen : prevHistoryLen,
          ambiguous: true,
        };
        setRpcError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else if (normalized.kind === 'signed_out') {
        if (pendingCommitRef.current) pendingCommitRef.current.ambiguous = false;
        setRpcError({ kind: 'signed_out', message: normalized.message });
      } else {
        setRpcError({ kind: 'server_error', message: normalized.message });
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleResetWalkthrough = async (e?: React.MouseEvent<HTMLButtonElement>) => {
    if (swapGuardRef.current.isGuarded()) return;
    if (submittingRef.current || submitting) return;
    const fromPointer = Boolean(e && e.detail > 0);
    swapGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    submittingRef.current = true;
    setRpcError(null);
    setSubmitting(true);
    const existingPending = pendingResetRef.current;
    const submissionId = existingPending?.submissionId ?? makeSubmissionId('scn_rst');
    try {
      if (existingPending?.ambiguous && callbacks.onRefreshSurfaceState) {
        const freshSurface = await callbacks.onRefreshSurfaceState(surfaceId);
        const freshState = isRecord(freshSurface?.state) ? freshSurface.state : null;
        const freshHistory = Array.isArray(freshState?.history)
          ? freshState.history
          : Array.isArray(freshState?.committedHistory)
            ? freshState.committedHistory
            : [];
        if (freshHistory.length === 0 && !freshState?.completed) {
          pendingResetRef.current = null;
          pendingCommitRef.current = null;
          setLastCommittedKey(null);
          setJustCommitted(null);
          setOpenTimelineRowKey(null);
          pendingScrollSeqRef.current = null;
          pendingResetFocusRef.current = {
            fromPointer,
            waitForEmptyHistory: history.length > 0,
          };
          context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, null);
          return;
        }
      }

      pendingResetRef.current = { submissionId, ambiguous: false };
      if (callbacks.onResetScenarioWalkthrough) {
        await callbacks.onResetScenarioWalkthrough(surfaceId, submissionId);
      } else {
        const sid = await resolveSessionId();
        const res = await fetch('/api/a2ui/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sid,
            surfaceId,
            submissionId,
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
      pendingResetRef.current = null;
      pendingCommitRef.current = null;
      setLastCommittedKey(null);
      setJustCommitted(null);
      setOpenTimelineRowKey(null);
      pendingScrollSeqRef.current = null;
      pendingResetFocusRef.current = {
        fromPointer,
        waitForEmptyHistory: history.length > 0,
      };
      context.dataContext.dataModel.set(`${statePath}/selectedChoiceId`, null);
    } catch (err) {
      swapGuardRef.current.clear();
      const normalized = normalizeLessonActionError(err);
      if (normalized.kind === 'no_answer') {
        pendingResetRef.current = { submissionId, ambiguous: true };
        setRpcError({ kind: 'no_answer', message: LESSON_NO_ANSWER_MESSAGE });
      } else if (normalized.kind === 'signed_out') {
        pendingResetRef.current = null;
        setRpcError({ kind: 'signed_out', message: normalized.message });
      } else {
        setRpcError({ kind: 'server_error', message: normalized.message });
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleDiscussTradeoffs = (
    entry?: HistoryEntryView,
    e?: React.MouseEvent<HTMLButtonElement>
  ) => {
    if (swapGuardRef.current.isGuarded() || callbacks.isTutorStreaming) return;
    const buttonEl = e?.currentTarget ?? null;
    const fromPointer = Boolean(e && e.detail > 0);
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
    } else {
      callbacks.onTriggerCheckpoint({
        name: 'discuss_scenario_tradeoffs',
        surfaceId,
        sourceComponentId: context.componentModel.id,
        submissionId: makeSubmissionId('scn_ask'),
        context: { ...ctxPayload, prompt },
      });
    }
    focusElementAfterAction(buttonEl, { fromPointer });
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

  const activeJustCommittedIndex =
    justCommitted !== null &&
    justCommitted.beatId === currentBeatId &&
    history[justCommitted.historyIndex]?.stageId === justCommitted.stageId
      ? justCommitted.historyIndex
      : null;

  const presentation = useMemo(
    () =>
      resolveScenarioWalkthroughPresentation({
        history,
        completed,
        currentStageBeatId: currentStage?.beatId ?? null,
        currentBeatId,
        beatOrder: callbacks.beatOrder,
        justCommittedIndex: activeJustCommittedIndex,
      }),
    [
      history,
      completed,
      currentStage?.beatId,
      currentBeatId,
      callbacks.beatOrder,
      activeJustCommittedIndex,
    ]
  );

  const featuredOutcome =
    presentation.featuredOutcomeIndex !== null
      ? history[presentation.featuredOutcomeIndex] ?? null
      : null;
  const featuredOutcomeLabel = presentation.featuredOutcomeLabel;
  const timelineIndices = presentation.timelineEntryIndices;

  const prevCommitMetaRef = useRef({ historyLen: history.length, completed });

  useEffect(() => {
    const prev = prevCommitMetaRef.current;
    const historyGrew = history.length > prev.historyLen;
    const justCompleted = completed && !prev.completed;
    const wasReset = prev.historyLen > 0 && history.length === 0 && !completed;
    prevCommitMetaRef.current = { historyLen: history.length, completed };

    if (wasReset) {
      committedHereRef.current = false;
      pendingScrollSeqRef.current = null;
      setJustCommitted(null);
      setOpenTimelineRowKey(null);
      setStatusAnnouncement('Scenario walkthrough reset.');
      return;
    }

    if (justCompleted) {
      swapGuardRef.current.arm(DOUBLE_CLICK_GUARD_MS);
    }

    if (historyGrew || justCompleted) {
      const latest = history[history.length - 1];
      const parts: string[] = [];
      if (latest) {
        const riskLabel = latest.riskLevel ? RISK_META[latest.riskLevel].label : '';
        parts.push(
          `${latest.stageTitle}: ${latest.choiceLabel}.${riskLabel ? ` ${riskLabel}.` : ''}${latest.consequence ? ` ${latest.consequence}` : ''}`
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

      if (committedHereRef.current && latest) {
        committedHereRef.current = false;
        const nextSeq = ++scrollSeqCounterRef.current;
        pendingScrollSeqRef.current = nextSeq;
        setOpenTimelineRowKey(null);
        setJustCommitted({
          beatId: currentBeatId,
          historyIndex: history.length - 1,
          stageId: latest.stageId,
          scrollSeq: nextSeq,
        });
      }
    }
  }, [history, completed, riskTally, currentBeatId]);

  // After a choice (including the last choice), scroll the top of the outcome box into view and focus it (#142, #151).
  useIsomorphicLayoutEffect(() => {
    const seq = pendingScrollSeqRef.current;
    if (seq === null || !featuredOutcome || !latestOutcomeRef.current) return;
    if (justCommitted?.scrollSeq !== seq) return;
    pendingScrollSeqRef.current = null;
    latestOutcomeRef.current.scrollIntoView?.({ block: 'start', behavior: 'auto' });
    focusElementAfterAction(latestOutcomeRef.current, {
      fromPointer: lastActionFromPointerRef.current,
      scroll: 'never',
    });
  }, [featuredOutcome, justCommitted?.scrollSeq]);

  // After Start over completes, move focus to the first choice (scrolling only if out of view, #151).
  useEffect(() => {
    const req = pendingResetFocusRef.current;
    if (!req || submitting || completed || !currentStage) return;
    if (req.waitForEmptyHistory && history.length > 0) return;
    const firstRadio = activeStageRef.current?.querySelector<HTMLInputElement>(
      'input[type="radio"]:not(:disabled)'
    );
    if (!firstRadio) return;
    pendingResetFocusRef.current = null;
    focusElementAfterAction(firstRadio, { fromPointer: req.fromPointer });
  }, [submitting, completed, currentStage, history.length]);

  // Keep the clicked timeline row anchored in view when closing an earlier row above it.
  const handleToggleTimelineRow = useCallback(
    (rowKey: string, liEl: HTMLLIElement | null) => {
      setOpenTimelineRowKey((prev) => {
        if (prev === rowKey) {
          pendingRowAnchorRef.current = null;
          return null;
        }
        if (liEl && typeof window !== 'undefined') {
          pendingRowAnchorRef.current = {
            rowKey,
            beforeTop: liEl.getBoundingClientRect().top,
            container: findVerticalScrollContainer(liEl),
          };
        } else {
          pendingRowAnchorRef.current = null;
        }
        return rowKey;
      });
    },
    []
  );

  useIsomorphicLayoutEffect(() => {
    const anchor = pendingRowAnchorRef.current;
    if (!anchor || anchor.rowKey !== openTimelineRowKey) return;
    pendingRowAnchorRef.current = null;
    const liEl = rowRefs.current.get(anchor.rowKey);
    if (!liEl) return;

    const afterTop = liEl.getBoundingClientRect().top;
    const delta = afterTop - anchor.beforeTop;
    if (Math.abs(delta) > 0.5) {
      if (anchor.container) {
        anchor.container.scrollTop += delta;
      } else {
        window.scrollBy(0, delta);
      }
    }

    // Ensure the clicked row header remains inside the visible container/viewport bounds.
    const finalRect = liEl.getBoundingClientRect();
    const bounds = anchor.container
      ? anchor.container.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight };
    if (finalRect.top < bounds.top || finalRect.top > bounds.bottom - 48) {
      liEl.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
    }
  }, [openTimelineRowKey]);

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
      {/* 1. Progress dots (and header when shown outside a Lesson Step) */}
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

      {/* 2. Outcome box (only when an outcome comes first) */}
      {featuredOutcome && featuredOutcomeLabel && (() => {
        const riskMeta = featuredOutcome.riskLevel ? RISK_META[featuredOutcome.riskLevel] : null;
        const RiskIcon = featuredOutcome.riskLevel ? RISK_ICONS[featuredOutcome.riskLevel] : null;
        const borderTone =
          featuredOutcome.riskLevel === 'high'
            ? 'border-bad/40 bg-bad/[0.06]'
            : featuredOutcome.riskLevel === 'medium'
              ? 'border-warn/40 bg-warn/[0.06]'
              : featuredOutcome.riskLevel === 'low'
                ? 'border-ok/40 bg-ok/[0.06]'
                : 'border-accent/35 bg-surface';
        const featuredOutcomes = featuredOutcome.choiceOutcomes ?? [];
        const selectedOutcome = featuredOutcomes.find((o) => o.isSelected) ?? null;
        const otherOutcomes = featuredOutcomes.filter((o) => !o.isSelected);

        return (
          <section
            ref={latestOutcomeRef}
            tabIndex={-1}
            aria-label={featuredOutcomeLabel}
            data-testid="scenario-latest-outcome"
            className={`min-w-0 scroll-mt-4 space-y-3 rounded-xl border p-4 text-ui outline-none focus:outline-none focus-visible:outline-none ${borderTone}`}
          >
            <div className="min-w-0 space-y-0.5">
              <p
                data-testid="scenario-outcome-label"
                className="text-note font-semibold tracking-wide text-accent uppercase"
              >
                {featuredOutcomeLabel}
              </p>
              <p className="text-note font-medium text-ink-faint">
                <InlineText text={featuredOutcome.stageTitle} />
              </p>
            </div>

            {selectedOutcome ? (
              <ScenarioOptionOutcomeCard
                outcome={selectedOutcome}
                variant="featured"
                asListItem={false}
                testId={`scenario-latest-choice-outcome-${selectedOutcome.choiceId}`}
                yourChoiceBadgeTestId="scenario-latest-your-choice-badge"
                riskBadgeTestId="scenario-latest-risk-badge"
                tradeoffTestId="scenario-latest-tradeoff-note"
              />
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-ui leading-snug font-semibold break-words text-ink">
                      <InlineText text={featuredOutcome.choiceLabel} />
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
                      data-risk-level={featuredOutcome.riskLevel}
                      className={`tag shrink-0 gap-1 ${riskMeta.badgeClass}`}
                    >
                      <RiskIcon className="size-3.5" aria-hidden="true" />
                      {riskMeta.label}
                    </span>
                  )}
                </div>
                <p className="text-ui break-words text-ink">
                  <InlineText text={featuredOutcome.consequence} />
                </p>
                {featuredOutcome.tradeoffNote && (
                  <div
                    data-testid="scenario-latest-tradeoff-note"
                    className="rounded-md border border-warn/30 bg-warn/[0.07] px-3 py-1.5 text-note break-words text-ink-muted"
                  >
                    <span className="inline-flex items-center gap-1 font-semibold text-warn">
                      <Scale className="size-3.5 shrink-0" aria-hidden="true" />
                      Trade-off:
                    </span>{' '}
                    <InlineText text={featuredOutcome.tradeoffNote} />
                  </div>
                )}
              </>
            )}

            <details
              key={`others-${featuredOutcome.stageId}-${featuredOutcome.submissionId ?? presentation.featuredOutcomeIndex}`}
              data-testid="scenario-latest-other-options"
              className="group mt-2.5 border-t border-line/70 pt-2"
            >
              <summary
                data-testid="scenario-latest-other-options-toggle"
                className="flex cursor-pointer items-center justify-between gap-2 rounded py-1 text-note text-ink-faint select-none list-none hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:py-0.5 [&::-webkit-details-marker]:hidden"
              >
                <span>What the other options lead to</span>
                <ChevronDown
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                />
              </summary>
              <div className="mt-2.5 space-y-2.5">
                {featuredOutcome.contextNote && (
                  <div
                    data-testid="scenario-latest-context"
                    className="rounded-r-md border-l-2 border-role-user/50 bg-role-user/[0.05] px-3 py-1.5 text-note break-words text-ink-muted"
                  >
                    <span className="font-semibold text-role-user">Situation:</span>{' '}
                    <InlineText text={featuredOutcome.contextNote} />
                  </div>
                )}

                {otherOutcomes.length > 0 && (
                  <ul
                    data-testid="scenario-latest-outcomes-list"
                    aria-label={`Other option outcomes for ${featuredOutcome.stageTitle}`}
                    className="min-w-0 space-y-2.5"
                  >
                    {otherOutcomes.map((outcome) => (
                      <ScenarioOptionOutcomeCard
                        key={outcome.choiceId}
                        outcome={outcome}
                        variant="featured"
                        testId={`scenario-latest-choice-outcome-${outcome.choiceId}`}
                      />
                    ))}
                  </ul>
                )}

                <div className="pt-0.5">
                  <button
                    type="button"
                    aria-disabled={callbacks.isTutorStreaming || undefined}
                    onClick={(e) => handleDiscussTradeoffs(featuredOutcome, e)}
                    data-testid="scenario-latest-ask-tutor"
                    className={`btn-quiet inline-flex items-center gap-1.5 text-note text-accent ${ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS}`}
                  >
                    <MessageSquare className="size-3.5" aria-hidden="true" />
                    Ask Tutor about this decision
                  </button>
                </div>
              </div>
            </details>
          </section>
        );
      })()}

      {/* 3. Open decision, or the "Scenario walkthrough complete" box when all are made */}
      {currentStage && !completed && (
        <section
          ref={activeStageRef}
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
              onClick={(e) => void handleCommit(e)}
              data-testid="scenario-commit-choice"
              className="btn-primary"
            >
              {submitting ? 'Saving…' : 'Choose'}
            </button>

            <button
              type="button"
              aria-disabled={callbacks.isTutorStreaming || undefined}
              onClick={(e) => handleDiscussTradeoffs(undefined, e)}
              data-testid="scenario-discuss-tradeoffs"
              className={`btn-quiet inline-flex items-center gap-2 ${ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS}`}
            >
              <MessageSquare className="size-4" aria-hidden="true" />
              Discuss trade-offs with Tutor
            </button>

            {history.length > 0 && (
              <button
                type="button"
                disabled={submitting}
                onClick={(e) => void handleResetWalkthrough(e)}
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
              onClick={(e) => void handleResetWalkthrough(e)}
              data-testid="scenario-reset-walkthrough"
              className="btn-quiet inline-flex items-center gap-1.5"
            >
              <RotateCcw className="size-4" aria-hidden="true" />
              Start over
            </button>
            <button
              type="button"
              aria-disabled={callbacks.isTutorStreaming || undefined}
              onClick={(e) => handleDiscussTradeoffs(undefined, e)}
              data-testid="scenario-discuss-tradeoffs"
              className={`btn-secondary inline-flex items-center gap-2 ${ASK_TUTOR_SECONDARY_ARIA_DISABLED_CLASS}`}
            >
              <MessageSquare className="size-4" aria-hidden="true" />
              Discuss trade-offs with Tutor
            </button>
          </div>
        </section>
      )}

      {rpcError && (
        <WidgetError signedOut={rpcError.kind === 'signed_out'} testId="scenario-rpc-error">
          {rpcError.message}
        </WidgetError>
      )}

      {/* 4. Every other made decision as one closed row each (hidden completely when 0 rows) */}
      {timelineIndices.length > 0 && (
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
              timelineIndices.length > 1
                ? 'before:absolute before:top-6 before:bottom-6 before:left-[0.75rem] before:w-px before:bg-line'
                : ''
            }`}
          >
            {timelineIndices.map((origIdx) => {
              const entry = history[origIdx];
              const riskMeta = entry.riskLevel ? RISK_META[entry.riskLevel] : null;
              const RiskIcon = entry.riskLevel ? RISK_ICONS[entry.riskLevel] : null;
              const rowKey = `${entry.stageId}-${entry.choiceId}-${origIdx}`;
              const isRowOpen = openTimelineRowKey === rowKey;
              return (
                <li
                  key={rowKey}
                  ref={(node) => {
                    if (node) rowRefs.current.set(rowKey, node);
                    else rowRefs.current.delete(rowKey);
                  }}
                  data-testid={`scenario-history-entry-${origIdx}`}
                  className="relative"
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-4 -left-7 flex size-6 items-center justify-center rounded-full text-[0.75rem] font-semibold tabular-nums ring-4 ring-canvas ${
                      riskMeta ? riskMeta.className : 'bg-accent text-canvas'
                    }`}
                  >
                    {origIdx + 1}
                  </span>

                  <details
                    open={isRowOpen}
                    data-testid={`scenario-history-details-${origIdx}`}
                    className="group panel overflow-hidden transition-colors hover:border-ink-faint/35"
                  >
                    <summary
                      data-testid={`scenario-history-toggle-${origIdx}`}
                      onClick={(e) => {
                        e.preventDefault();
                        handleToggleTimelineRow(rowKey, rowRefs.current.get(rowKey) ?? null);
                      }}
                      className="flex min-h-12 cursor-pointer items-center justify-between gap-4 rounded-xl px-4 py-3 text-ui font-medium text-ink select-none list-none transition-colors hover:bg-raised/60 group-open:rounded-b-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent sm:px-5 [&::-webkit-details-marker]:hidden"
                    >
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 break-words text-ui font-medium text-ink">
                            <InlineText text={entry.stageTitle} />
                          </span>
                          {riskMeta && RiskIcon && (
                            <span
                              data-testid={`scenario-risk-badge-${origIdx}`}
                              data-risk-level={entry.riskLevel}
                              className={`tag shrink-0 gap-1 ${riskMeta.badgeClass}`}
                            >
                              <RiskIcon className="size-3.5" aria-hidden="true" />
                              {riskMeta.label}
                            </span>
                          )}
                        </span>
                        <span
                          data-testid={`scenario-history-choice-preview-${origIdx}`}
                          className="block truncate text-note font-normal text-ink-muted"
                        >
                          <InlineText text={entry.choiceLabel} />
                        </span>
                      </span>
                      <ChevronDown
                        aria-hidden="true"
                        className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                      />
                    </summary>

                    <div className="min-w-0 space-y-2.5 border-t border-line/70 px-4 pt-3.5 pb-4 text-ui sm:px-5">
                      {entry.contextNote && (
                        <div
                          data-testid={`scenario-history-context-${origIdx}`}
                          className="rounded-r-md border-l-2 border-role-user/50 bg-role-user/[0.05] px-3 py-1.5 text-note break-words text-ink-muted"
                        >
                          <span className="font-semibold text-role-user">Situation:</span>{' '}
                          <InlineText text={entry.contextNote} />
                        </div>
                      )}

                      {entry.choiceOutcomes && entry.choiceOutcomes.length > 0 ? (
                        <ul
                          data-testid={`scenario-outcomes-list-${origIdx}`}
                          aria-label={`Timeline decision ${origIdx + 1}: all option outcomes for ${entry.stageTitle}`}
                          className="min-w-0 space-y-2.5"
                        >
                          {entry.choiceOutcomes.map((outcome) => (
                            <ScenarioOptionOutcomeCard
                              key={outcome.choiceId}
                              outcome={outcome}
                              variant="timeline"
                              testId={`scenario-outcome-${origIdx}-${outcome.choiceId}`}
                              yourChoiceBadgeTestId={
                                outcome.isSelected
                                  ? `scenario-your-choice-badge-${origIdx}`
                                  : undefined
                              }
                              riskBadgeTestId={`scenario-outcome-risk-badge-${origIdx}-${outcome.choiceId}`}
                              tradeoffTestId={
                                outcome.isSelected
                                  ? `scenario-tradeoff-note-${origIdx}`
                                  : `scenario-outcome-tradeoff-${origIdx}-${outcome.choiceId}`
                              }
                            />
                          ))}
                        </ul>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <p className="text-body leading-snug font-semibold break-words text-ink">
                                <InlineText text={entry.choiceLabel} />
                              </p>
                              <span
                                data-testid={`scenario-your-choice-badge-${origIdx}`}
                                className="inline-flex items-center gap-1 rounded border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-note leading-none font-semibold text-accent"
                              >
                                <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
                                Your choice
                              </span>
                            </div>
                          </div>

                          <p className="break-words text-ink">
                            <InlineText text={entry.consequence} />
                          </p>

                          {entry.tradeoffNote && (
                            <div
                              data-testid={`scenario-tradeoff-note-${origIdx}`}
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
                          aria-disabled={callbacks.isTutorStreaming || undefined}
                          onClick={(e) => handleDiscussTradeoffs(entry, e)}
                          data-testid={`scenario-history-ask-tutor-${origIdx}`}
                          className={`btn-quiet inline-flex items-center gap-1.5 text-note text-accent ${ASK_TUTOR_QUIET_ARIA_DISABLED_CLASS}`}
                        >
                          <MessageSquare className="size-3.5" aria-hidden="true" />
                          Ask Tutor about this decision
                        </button>
                      </div>
                    </div>
                  </details>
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
