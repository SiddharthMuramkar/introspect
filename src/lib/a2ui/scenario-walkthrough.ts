import type {
  ScenarioChoiceOutcome,
  ScenarioCommitResult,
  ScenarioHistoryEntry,
  ScenarioRiskLevel,
} from '@/lib/contracts';

export class ScenarioWalkthroughError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ScenarioWalkthroughError';
    this.statusCode = statusCode;
  }
}

export interface ScenarioChoiceInput {
  choiceId?: string;
  choice_id?: string;
  label: string;
  summary?: string;
  nextStageId?: string | null;
  next_stage_id?: string | null;
  consequence?: string;
  consequenceMarkdown?: string;
  consequence_markdown?: string;
  tradeoffNote?: string;
  tradeoff_note?: string;
  riskLevel?: ScenarioRiskLevel;
  risk_level?: ScenarioRiskLevel;
  citations?: Array<string | number>;
}

export interface ScenarioStageInput {
  stageId?: string;
  stage_id?: string;
  beatId?: string;
  beat_id?: string;
  title?: string;
  prompt?: string;
  promptMarkdown?: string;
  prompt_markdown?: string;
  contextNote?: string;
  context_note?: string;
  choices: ScenarioChoiceInput[];
}

export interface NormalizedScenarioChoice {
  choiceId: string;
  label: string;
  summary?: string;
  nextStageId: string | null;
  consequence: string;
  consequenceMarkdown: string;
  tradeoffNote?: string;
  riskLevel?: ScenarioRiskLevel;
  citations?: Array<string | number>;
}

export interface NormalizedScenarioStage {
  stageId: string;
  beatId?: string;
  title: string;
  prompt: string;
  promptMarkdown: string;
  contextNote?: string;
  choices: NormalizedScenarioChoice[];
}

export interface PublicScenarioChoice {
  choiceId: string;
  label: string;
}

export interface PublicScenarioStage {
  stageId: string;
  beatId?: string;
  title: string;
  prompt: string;
  contextNote?: string;
  choices: PublicScenarioChoice[];
}

export interface RemainingStageRange {
  min: number;
  max: number;
}

export function projectPublicScenarioStage(stage: NormalizedScenarioStage): PublicScenarioStage {
  return {
    stageId: stage.stageId,
    ...(stage.beatId ? { beatId: stage.beatId } : {}),
    title: stage.title,
    prompt: stage.prompt,
    ...(stage.contextNote ? { contextNote: stage.contextNote } : {}),
    choices: stage.choices.map((c) => ({
      choiceId: c.choiceId,
      label: c.label,
    })),
  };
}

/**
 * Computes cycle-guarded `(min, max)` remaining stages reachable from `fromStageId`
 * (inclusive of `fromStageId` itself = 1). Safe to expose publicly without leaking future stage data.
 */
export function computeRemainingStageRange(
  stages: readonly { stageId: string; choices: readonly { nextStageId?: string | null }[] }[],
  fromStageId: string
): RemainingStageRange {
  const byId = new Map(stages.map((s) => [s.stageId, s]));
  const start = byId.get(fromStageId);
  if (!start) return { min: 1, max: 1 };

  const dfs = (stageId: string, visited: Set<string>): RemainingStageRange => {
    const node = byId.get(stageId);
    if (!node) return { min: 1, max: 1 };

    let minChild = Infinity;
    let maxChild = 0;
    let sawChoice = false;

    for (const c of node.choices) {
      sawChoice = true;
      const nextId = c.nextStageId;
      if (!nextId || !byId.has(nextId) || visited.has(nextId)) {
        minChild = Math.min(minChild, 0);
        maxChild = Math.max(maxChild, 0);
      } else {
        const nextVisited = new Set(visited);
        nextVisited.add(nextId);
        const childRange = dfs(nextId, nextVisited);
        minChild = Math.min(minChild, childRange.min);
        maxChild = Math.max(maxChild, childRange.max);
      }
    }

    if (!sawChoice || !Number.isFinite(minChild)) {
      return { min: 1, max: 1 };
    }
    return { min: 1 + minChild, max: 1 + maxChild };
  };

  return dfs(fromStageId, new Set([fromStageId]));
}

export interface ScenarioResetResult {
  submissionId: string;
  action: 'reset';
  stageId: string;
  currentStageId: string;
  currentStage: PublicScenarioStage;
  stageCount: number;
  activeStageNumber: number;
  remainingStageRange: RemainingStageRange;
  completed: false;
  history: ScenarioHistoryEntry[];
  committedHistory: ScenarioHistoryEntry[];
  resetAt: string;
}

export function resetScenarioWalkthrough(params: {
  stages: readonly ScenarioStageInput[];
  submissionId: string;
  nowIso?: string;
}): ScenarioResetResult {
  const normalized = normalizeScenarioStages(params.stages);
  const firstStage = normalized[0];
  const nowIso = params.nowIso ?? new Date().toISOString();
  return {
    submissionId: params.submissionId,
    action: 'reset',
    stageId: firstStage.stageId,
    currentStageId: firstStage.stageId,
    currentStage: projectPublicScenarioStage(firstStage),
    stageCount: normalized.length,
    activeStageNumber: 1,
    remainingStageRange: computeRemainingStageRange(normalized, firstStage.stageId),
    completed: false,
    history: [],
    committedHistory: [],
    resetAt: nowIso,
  };
}

export interface ScenarioWalkthroughRuntimeState {
  stages: ScenarioStageInput[];
  currentStageId?: string;
  selectedChoiceId?: string | null;
  history?: ScenarioHistoryEntry[];
  committedHistory?: ScenarioHistoryEntry[];
  completed?: boolean;
}

export interface CommitScenarioStageParams {
  state: ScenarioWalkthroughRuntimeState;
  stageId?: string;
  choiceId: string;
  submissionId: string;
  nowIso?: string;
}

function normalizeRiskLevel(raw: unknown): ScenarioRiskLevel | undefined {
  if (raw === 'low' || raw === 'medium' || raw === 'high') return raw;
  return undefined;
}

function normalizeCitations(raw: unknown): Array<string | number> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const cleaned = raw.filter(
    (item): item is string | number =>
      (typeof item === 'string' && item.trim().length > 0) ||
      (typeof item === 'number' && Number.isInteger(item) && item > 0)
  );
  return cleaned.length > 0 ? cleaned : undefined;
}

/**
 * Validates and normalizes authored multi-stage branching ScenarioWalkthrough definitions
 * (supports both camelCase runtime payloads and snake_case authored YAML assets for #38 QA CLI).
 */
export function normalizeScenarioStages(
  rawStages: readonly ScenarioStageInput[]
): NormalizedScenarioStage[] {
  if (!Array.isArray(rawStages) || rawStages.length === 0) {
    throw new ScenarioWalkthroughError('ScenarioWalkthrough requires at least 1 stage', 400);
  }

  const normalized: NormalizedScenarioStage[] = [];
  const stageIds = new Set<string>();

  for (let i = 0; i < rawStages.length; i++) {
    const raw = rawStages[i];
    const stageId = (raw.stageId ?? raw.stage_id ?? '').trim();
    if (!stageId) {
      throw new ScenarioWalkthroughError(
        `ScenarioWalkthrough stage at index ${i} is missing a non-empty stageId`,
        400
      );
    }
    if (stageIds.has(stageId)) {
      throw new ScenarioWalkthroughError(
        `ScenarioWalkthrough duplicate stageId "${stageId}"`,
        400
      );
    }
    stageIds.add(stageId);

    const promptText = (raw.prompt ?? raw.promptMarkdown ?? raw.prompt_markdown ?? '').trim();
    if (!promptText) {
      throw new ScenarioWalkthroughError(
        `ScenarioWalkthrough stage "${stageId}" requires a non-empty prompt`,
        400
      );
    }

    const title = (raw.title ?? '').trim() || `Stage ${i + 1}`;
    const beatId = (raw.beatId ?? raw.beat_id ?? '').trim() || undefined;
    const contextNote = (raw.contextNote ?? raw.context_note ?? '').trim() || undefined;

    if (!Array.isArray(raw.choices) || raw.choices.length < 2) {
      throw new ScenarioWalkthroughError(
        `ScenarioWalkthrough stage "${stageId}" requires at least 2 choices`,
        400
      );
    }

    const choiceIds = new Set<string>();
    const choices: NormalizedScenarioChoice[] = [];

    for (let j = 0; j < raw.choices.length; j++) {
      const c = raw.choices[j];
      const choiceId = (c.choiceId ?? c.choice_id ?? '').trim();
      if (!choiceId) {
        throw new ScenarioWalkthroughError(
          `ScenarioWalkthrough stage "${stageId}" choice at index ${j} is missing choiceId`,
          400
        );
      }
      if (choiceIds.has(choiceId)) {
        throw new ScenarioWalkthroughError(
          `ScenarioWalkthrough stage "${stageId}" has duplicate choiceId "${choiceId}"`,
          400
        );
      }
      choiceIds.add(choiceId);

      const label = (c.label ?? '').trim();
      if (!label) {
        throw new ScenarioWalkthroughError(
          `ScenarioWalkthrough choice "${choiceId}" in stage "${stageId}" requires a non-empty label`,
          400
        );
      }

      const consequenceText = (
        c.consequence ??
        c.consequenceMarkdown ??
        c.consequence_markdown ??
        ''
      ).trim();
      if (!consequenceText) {
        throw new ScenarioWalkthroughError(
          `ScenarioWalkthrough choice "${choiceId}" in stage "${stageId}" requires a non-empty consequence`,
          400
        );
      }

      const rawNext = c.nextStageId !== undefined ? c.nextStageId : c.next_stage_id;
      const nextStageId =
        typeof rawNext === 'string' && rawNext.trim().length > 0 ? rawNext.trim() : null;

      const summary = c.summary?.trim() || undefined;
      const tradeoffNote = (c.tradeoffNote ?? c.tradeoff_note ?? '').trim() || undefined;
      const riskLevel = normalizeRiskLevel(c.riskLevel ?? c.risk_level);
      const citations = normalizeCitations(c.citations);

      choices.push({
        choiceId,
        label,
        ...(summary ? { summary } : {}),
        nextStageId,
        consequence: consequenceText,
        consequenceMarkdown: consequenceText,
        ...(tradeoffNote ? { tradeoffNote } : {}),
        ...(riskLevel ? { riskLevel } : {}),
        ...(citations ? { citations } : {}),
      });
    }

    normalized.push({
      stageId,
      ...(beatId ? { beatId } : {}),
      title,
      prompt: promptText,
      promptMarkdown: promptText,
      ...(contextNote ? { contextNote } : {}),
      choices,
    });
  }

  for (const stage of normalized) {
    for (const choice of stage.choices) {
      if (choice.nextStageId !== null && !stageIds.has(choice.nextStageId)) {
        throw new ScenarioWalkthroughError(
          `ScenarioWalkthrough choice "${choice.choiceId}" references unknown nextStageId "${choice.nextStageId}"`,
          400
        );
      }
    }
  }

  return normalized;
}

/**
 * Deterministic $0 branching transition engine for `ScenarioWalkthrough`
 * (used by `commitScenarioStage` RPC and exported for #38 Content QA CLI dry-runs).
 */
export function commitScenarioStageDecision(
  params: CommitScenarioStageParams
): ScenarioCommitResult {
  const { state, submissionId } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();

  if (state.completed === true) {
    throw new ScenarioWalkthroughError(
      'ScenarioWalkthrough is already completed; no further choices can be committed.',
      400
    );
  }

  const stages = normalizeScenarioStages(state.stages);
  const activeStageId =
    typeof state.currentStageId === 'string' && state.currentStageId.trim().length > 0
      ? state.currentStageId.trim()
      : stages[0].stageId;

  const requestedStageId =
    typeof params.stageId === 'string' && params.stageId.trim().length > 0
      ? params.stageId.trim()
      : activeStageId;

  if (requestedStageId !== activeStageId) {
    throw new ScenarioWalkthroughError(
      `Stage mismatch: expected active stage "${activeStageId}" but received "${requestedStageId}".`,
      400
    );
  }

  const choiceId = typeof params.choiceId === 'string' ? params.choiceId.trim() : '';
  if (!choiceId) {
    throw new ScenarioWalkthroughError(
      'args.choiceId is required for commitScenarioStage',
      400
    );
  }

  const stage = stages.find((s) => s.stageId === activeStageId);
  if (!stage) {
    throw new ScenarioWalkthroughError(
      `Unknown ScenarioWalkthrough stage "${activeStageId}"`,
      400
    );
  }

  const choice = stage.choices.find((c) => c.choiceId === choiceId);
  if (!choice) {
    throw new ScenarioWalkthroughError(
      `Unknown choice "${choiceId}" for stage "${stage.stageId}"`,
      400
    );
  }

  const rawPriorHistory = Array.isArray(state.history)
    ? state.history
    : Array.isArray(state.committedHistory)
      ? state.committedHistory
      : [];

  const choiceOutcomes: ScenarioChoiceOutcome[] = stage.choices.map((c, idx) => ({
    choiceId: c.choiceId,
    label: c.label,
    ...(c.summary ? { summary: c.summary } : {}),
    consequence: c.consequence,
    consequenceMarkdown: c.consequenceMarkdown,
    ...(c.tradeoffNote ? { tradeoffNote: c.tradeoffNote } : {}),
    ...(c.riskLevel ? { riskLevel: c.riskLevel } : {}),
    ...(c.citations ? { citations: c.citations } : {}),
    isSelected: c.choiceId === choice.choiceId,
    displayLetter: String.fromCharCode(65 + idx),
  }));

  const entry: ScenarioHistoryEntry & { contextNote?: string } = {
    stageId: stage.stageId,
    stageTitle: stage.title,
    ...(stage.beatId ? { beatId: stage.beatId } : {}),
    ...(stage.contextNote ? { contextNote: stage.contextNote } : {}),
    choiceId: choice.choiceId,
    choiceLabel: choice.label,
    consequence: choice.consequence,
    consequenceMarkdown: choice.consequenceMarkdown,
    ...(choice.tradeoffNote ? { tradeoffNote: choice.tradeoffNote } : {}),
    ...(choice.riskLevel ? { riskLevel: choice.riskLevel } : {}),
    ...(choice.citations ? { citations: choice.citations } : {}),
    choiceOutcomes,
    nextStageId: choice.nextStageId,
    committedAt: nowIso,
    submissionId,
  };

  const history: ScenarioHistoryEntry[] = [...rawPriorHistory, entry];
  const completed = choice.nextStageId === null;
  const currentStageId = choice.nextStageId ?? stage.stageId;

  return {
    submissionId,
    stageId: stage.stageId,
    stageTitle: stage.title,
    choiceId: choice.choiceId,
    choiceLabel: choice.label,
    consequence: choice.consequence,
    consequenceMarkdown: choice.consequenceMarkdown,
    ...(choice.tradeoffNote ? { tradeoffNote: choice.tradeoffNote } : {}),
    ...(choice.riskLevel ? { riskLevel: choice.riskLevel } : {}),
    ...(choice.citations ? { citations: choice.citations } : {}),
    choiceOutcomes,
    nextStageId: choice.nextStageId,
    currentStageId,
    completed,
    history,
    committedHistory: history,
    committedAt: nowIso,
  };
}

export interface ScenarioWalkthroughPresentation {
  /** Index in `history` shown in the top outcome box, or `null` when no outcome comes first. */
  featuredOutcomeIndex: number | null;
  /** Label for the top outcome box: `'Latest decision outcome'` or `'Decision outcome'`. */
  featuredOutcomeLabel: 'Latest decision outcome' | 'Decision outcome' | null;
  /** Chronological `history` indices shown as closed rows in the timeline below. */
  timelineEntryIndices: number[];
}

/**
 * Determines which committed outcome (if any) appears first above the open decision or
 * completion box, what its heading label is, and which other committed decisions appear
 * as closed rows in the timeline underneath (Spec #136 / Ticket #142 Parts 2–4).
 */
export function resolveScenarioWalkthroughPresentation(params: {
  history: ReadonlyArray<{ stageId: string; beatId?: string }>;
  completed: boolean;
  currentStageBeatId?: string | null;
  currentBeatId?: string | null;
  beatOrder?: ReadonlyArray<string>;
  justCommittedIndex: number | null;
}): ScenarioWalkthroughPresentation {
  const { history, completed, currentStageBeatId, currentBeatId, beatOrder, justCommittedIndex } =
    params;

  if (history.length === 0) {
    return {
      featuredOutcomeIndex: null,
      featuredOutcomeLabel: null,
      timelineEntryIndices: [],
    };
  }

  let featuredOutcomeIndex: number | null = null;

  if (
    justCommittedIndex !== null &&
    Number.isInteger(justCommittedIndex) &&
    justCommittedIndex >= 0 &&
    justCommittedIndex < history.length
  ) {
    featuredOutcomeIndex = justCommittedIndex;
  } else {
    const currentBeatPos =
      currentBeatId && beatOrder ? beatOrder.indexOf(currentBeatId) : -1;
    const hasStepOwnership =
      currentBeatPos !== -1 &&
      (Boolean(currentStageBeatId) || history.some((entry) => Boolean(entry.beatId)));

    if (!hasStepOwnership) {
      // Walkthrough without Steps (e.g., Tutor-built): open decision first, or last outcome when all are made.
      featuredOutcomeIndex = completed ? history.length - 1 : null;
    } else {
      const openStageBeatPos =
        !completed && currentStageBeatId && beatOrder
          ? beatOrder.indexOf(currentStageBeatId)
          : -1;

      if (!completed && openStageBeatPos !== -1 && openStageBeatPos <= currentBeatPos) {
        // One of this Step's decisions or an earlier Step's decision is still open.
        featuredOutcomeIndex = null;
      } else {
        // Otherwise show the outcome of this Step's last made decision.
        let lastForBeat = -1;
        for (let i = history.length - 1; i >= 0; i -= 1) {
          if (history[i]?.beatId === currentBeatId) {
            lastForBeat = i;
            break;
          }
        }
        if (lastForBeat !== -1) {
          featuredOutcomeIndex = lastForBeat;
        } else if (completed) {
          featuredOutcomeIndex = history.length - 1;
        } else {
          featuredOutcomeIndex = null;
        }
      }
    }
  }

  const featuredOutcomeLabel: 'Latest decision outcome' | 'Decision outcome' | null =
    featuredOutcomeIndex === null
      ? null
      : featuredOutcomeIndex < history.length - 1
        ? 'Decision outcome'
        : 'Latest decision outcome';

  const timelineEntryIndices: number[] = [];
  for (let i = 0; i < history.length; i += 1) {
    if (i !== featuredOutcomeIndex) {
      timelineEntryIndices.push(i);
    }
  }

  return {
    featuredOutcomeIndex,
    featuredOutcomeLabel,
    timelineEntryIndices,
  };
}
