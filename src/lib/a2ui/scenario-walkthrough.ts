import type {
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
  title: string;
  prompt: string;
  promptMarkdown: string;
  contextNote?: string;
  choices: NormalizedScenarioChoice[];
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

  const entry: ScenarioHistoryEntry = {
    stageId: stage.stageId,
    stageTitle: stage.title,
    choiceId: choice.choiceId,
    choiceLabel: choice.label,
    consequence: choice.consequence,
    consequenceMarkdown: choice.consequenceMarkdown,
    ...(choice.tradeoffNote ? { tradeoffNote: choice.tradeoffNote } : {}),
    ...(choice.riskLevel ? { riskLevel: choice.riskLevel } : {}),
    ...(choice.citations ? { citations: choice.citations } : {}),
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
    nextStageId: choice.nextStageId,
    currentStageId,
    completed,
    history,
    committedHistory: history,
    committedAt: nowIso,
  };
}
