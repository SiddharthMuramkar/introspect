import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  makeInlineSurfaceId,
  makeStageSurfaceId,
} from '@/lib/a2ui/ccaf-catalog-shared';
import {
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileLabSurface,
  compileScenarioWalkthroughSurface,
  compileSimulationLabSurface,
} from '@/lib/a2ui/server-compiler';
import {
  ReleaseChangedError,
  listProductionSurfaces,
  upsertProductionSurface,
} from '@/lib/a2ui/surface-store';
import {
  buildTaskStatementDomainMap,
  getDefaultCcarFContract,
  listRegisteredExamContracts,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { examOfId, type ExamCode } from '@/lib/content/exam-registry';
import type { DbQueryable } from '@/lib/content/projections';
import {
  WidgetAssetSchema,
  type ContentWidgetKind,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import type {
  CitationRecord,
  PersistedSurfaceDTO,
  SimulationConfigDraft,
  StepWidgetLoadErrorDTO,
  SurfacePlacement,
  TeachingBeatDTO,
  WidgetKind,
} from '@/lib/contracts';
import { getDbPool } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const STEP_WIDGET_LOAD_ERROR_MESSAGE =
  "This exercise couldn't load. Try again." as const;

export interface RawLessonAssetRow {
  asset_id: string;
  widget_kind: ContentWidgetKind;
  title: string;
  asset_json: unknown;
  content_sha256: string;
}

export async function loadLessonAssetsForRelease(
  pool: Pool,
  contentReleaseId: string,
  lessonId: string
): Promise<Map<string, RawLessonAssetRow>> {
  const res = await pool.query<RawLessonAssetRow>(
    `SELECT asset_id, widget_kind, title, asset_json, content_sha256
       FROM lesson_assets
      WHERE content_release_id = $1
        AND lesson_id = $2
      ORDER BY display_order ASC, asset_id ASC`,
    [contentReleaseId, lessonId]
  );
  return new Map(res.rows.map((row) => [row.asset_id, row]));
}

export interface CompiledAuthoredWidget {
  surfaceId: string;
  placement: SurfacePlacement;
  widgetKind: WidgetKind;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  state: Record<string, unknown>;
  serverSecrets: Record<string, unknown> | null;
}

export function canonicalSurfaceIdForAuthoredAsset(
  assetId: string,
  widgetKind: ContentWidgetKind
): string {
  return widgetKind === 'concept_check'
    ? makeInlineSurfaceId(assetId)
    : makeStageSurfaceId(assetId);
}

export type TaskStatementDomainLookup =
  | ReadonlyMap<string, string>
  | Readonly<Record<string, string>>;

let cachedDefaultCcarFDomainMap: ReadonlyMap<string, string> | null = null;

function getDefaultCcarFTaskStatementDomainMap(): ReadonlyMap<string, string> {
  if (!cachedDefaultCcarFDomainMap) {
    cachedDefaultCcarFDomainMap = buildTaskStatementDomainMap(getDefaultCcarFContract());
  }
  return cachedDefaultCcarFDomainMap;
}

function lookupDomainId(
  lookup: TaskStatementDomainLookup,
  taskStatementId: string
): string | undefined {
  if (lookup instanceof Map) {
    return lookup.get(taskStatementId);
  }
  const record = lookup as Readonly<Record<string, string>>;
  return Object.prototype.hasOwnProperty.call(record, taskStatementId)
    ? record[taskStatementId]
    : undefined;
}

/**
 * Resolves a quick check's `examDomain` label from an explicit `taskStatementId -> domainId`
 * lookup (defaulting to the canonical `('ccar-f', '1.2')` contract when omitted).
 *
 * - Throws if `taskStatementId` is missing/empty or unknown in the lookup (zero `'1.1'`/`'D1'`/`'d1'` fallback).
 * - Emits `D1`–`D5` for bare `ccar-f` domain IDs (`d1`–`d5`) and verbatim `domain_id`
 *   (e.g. `demof-d1`–`demof-d8`) for non-`ccar-f` exams.
 */
export function resolveQuickCheckExamDomain(
  taskStatementId: string | undefined,
  taskStatementToDomain?: TaskStatementDomainLookup
): string {
  const trimmedId = taskStatementId?.trim();
  if (!trimmedId) {
    throw new Error(
      'Cannot resolve quick check examDomain: missing task_statement_id'
    );
  }
  const lookup = taskStatementToDomain ?? getDefaultCcarFTaskStatementDomainMap();
  const rawDomainId = lookupDomainId(lookup, trimmedId)?.trim();
  if (!rawDomainId) {
    throw new Error(
      `Cannot resolve quick check examDomain: unknown task_statement_id "${trimmedId}"`
    );
  }
  if (/^d[1-5]$/.test(rawDomainId)) {
    return rawDomainId.toUpperCase();
  }
  return rawDomainId;
}

/**
 * Resolves the explicit `taskStatementId -> domainId` lookup for a Lesson's own `concept_check`
 * Step widgets and Lesson Quizzes (#210):
 * - Returns `provided` untouched if caller already supplied a lookup.
 * - Returns `undefined` for `ccar-f` (zero extra DB queries; `compileAuthoredWidgetAsset` uses
 *   the cached `('ccar-f', '1.2')` contract).
 * - For non-`ccar-f` own Lessons (`examOfId(lessonId) !== 'ccar-f'`), queries the pinned release's
 *   `task_statements` table first and falls back to the exam's registered contract (`openExams` or
 *   `listRegisteredExamContracts()`).
 */
export async function resolveTaskStatementDomainLookupForLesson(params: {
  lessonId: string;
  pinnedContentReleaseId: string;
  pool?: DbQueryable;
  provided?: TaskStatementDomainLookup;
  openExams?: readonly { examCode: ExamCode; contract?: ExamContract | null }[];
}): Promise<TaskStatementDomainLookup | undefined> {
  if (params.provided) {
    return params.provided;
  }

  let homeExamId: ExamCode;
  try {
    homeExamId = examOfId(params.lessonId);
  } catch {
    return undefined;
  }
  if (homeExamId === 'ccar-f') {
    return undefined;
  }

  if (params.pinnedContentReleaseId) {
    try {
      const db = params.pool ?? (await getDbPool());
      const res = await db.query<{ task_statement_id: string; domain_id: string }>(
        `SELECT task_statement_id, domain_id
           FROM task_statements
          WHERE content_release_id = $1`,
        [params.pinnedContentReleaseId]
      );
      if (res.rows.length > 0) {
        return new Map(
          res.rows.map((row) => [row.task_statement_id, row.domain_id] as const)
        );
      }
    } catch (err) {
      if (isNeonOutageError(err)) {
        throw err;
      }
    }
  }

  const fromOpen = params.openExams?.find((e) => e.examCode === homeExamId)?.contract;
  if (fromOpen) {
    return buildTaskStatementDomainMap(fromOpen);
  }
  const fromRegistered = listRegisteredExamContracts().find((c) => c.examCode === homeExamId);
  if (fromRegistered) {
    return buildTaskStatementDomainMap(fromRegistered);
  }
  return undefined;
}

export function resolveAssetCitationIndices(
  asset: WidgetAssetDocument,
  citations: CitationRecord[]
): number[] {
  if (citations.length === 0 || asset.source_refs.length === 0) return [];
  const matched: number[] = [];
  const seenDocs = new Set<string>();
  const seenIndices = new Set<number>();
  for (const ref of asset.source_refs) {
    for (const c of citations) {
      if (c.sourceStage === 'step_source' || seenIndices.has(c.index)) continue;
      const matchesRef =
        (ref.ref_type === 'section_key' && c.sectionKey === ref.ref_value) ||
        (ref.ref_type === 'doc_slug' && c.docSlug === ref.ref_value);
      if (!matchesRef) continue;
      const docKey = (c.docSlug || c.docTitle || `idx:${c.index}`).trim().toLowerCase();
      if (seenDocs.has(docKey)) continue;
      seenDocs.add(docKey);
      seenIndices.add(c.index);
      matched.push(c.index);
      break;
    }
  }
  return matched;
}

/**
 * Authored SimulationLab scenario variables: the primitive `initial_state` entries, without
 * the reserved `config` and `currentState` keys. Shared with the content QA dry-run.
 */
export function extractInitialSimulationVariables(
  initialState: Record<string, unknown>
): Record<string, unknown> {
  const initialVariables: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(initialState)) {
    if (k === 'config' || k === 'currentState') continue;
    if (
      v === null ||
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
    ) {
      initialVariables[k] = v;
    }
  }
  return initialVariables;
}

/**
 * Deterministically compiles any authored Lesson widget asset kinds into a
 * validated A2UI v1.0 surface with zero model calls.
 * ConceptCheck `server_only` keys/rationales are isolated strictly into `serverSecrets`.
 */
export function compileAuthoredWidgetAsset(params: {
  asset: WidgetAssetDocument;
  sessionId: string;
  citationIndices: number[];
  fallbackTaskStatement?: string;
  taskStatementToDomain?: TaskStatementDomainLookup;
  maxAttempts?: 1 | 2;
  openingBeatId?: string;
}): CompiledAuthoredWidget {
  const { asset, sessionId, citationIndices } = params;

  if (asset.widget_kind === 'config_inspector') {
    const finishedExample = asset.finished_example
      ? {
          companyLine: asset.finished_example.company_line,
          path: asset.finished_example.path,
          fileKind: asset.finished_example.file_kind,
          ...(asset.finished_example.language
            ? { language: asset.finished_example.language }
            : {}),
          content: asset.finished_example.content,
          annotations: asset.finished_example.annotations.map((ann) => ({
            line: ann.line,
            note: ann.note,
          })),
        }
      : undefined;
    const firstExerciseBeatId = asset.steps?.[0]?.beat_id;
    const openingOnLaterStep =
      Boolean(finishedExample) &&
      Boolean(firstExerciseBeatId) &&
      Boolean(params.openingBeatId) &&
      params.openingBeatId !== firstExerciseBeatId;
    const compiled = compileConfigInspectorSurface({
      surfaceId: asset.asset_id,
      useStagePrefix: true,
      sessionId,
      title: asset.title,
      subtitle: asset.subtitle,
      configFormat: asset.config_format,
      tabs: asset.tabs.map((tab) => ({
        id: tab.id,
        label: tab.label,
        path: tab.path,
        fileKind: tab.file_kind,
        language: tab.language,
        content: tab.content,
        referenceContent: tab.reference_content,
        summary: tab.summary,
      })),
      ...(finishedExample ? { finishedExample } : {}),
      ...(openingOnLaterStep && asset.tabs[0] ? { activeTab: asset.tabs[0].id } : {}),
      referenceFiles: asset.reference_solution,
      validationRules: asset.validation_rules,
      exerciseSteps: asset.steps,
      citations: citationIndices,
    });
    return {
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'config_inspector',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown> | null,
    };
  }

  if (asset.widget_kind === 'architecture_diagram') {
    const compiled = compileArchitectureDiagramSurface({
      surfaceId: asset.asset_id,
      useStagePrefix: true,
      title: asset.title,
      subtitle: asset.subtitle,
      layout: asset.layout,
      nodes: asset.nodes,
      edges: asset.edges,
      citations: citationIndices,
    });
    return {
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'architecture_diagram',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      serverSecrets: null,
    };
  }

  if (asset.widget_kind === 'simulation_lab') {
    const initialConfig =
      asset.initial_state.config &&
      typeof asset.initial_state.config === 'object' &&
      !Array.isArray(asset.initial_state.config)
        ? (asset.initial_state.config as SimulationConfigDraft)
        : undefined;
    const initialVariables = extractInitialSimulationVariables(asset.initial_state);
    const compiled = compileSimulationLabSurface({
      surfaceId: asset.asset_id,
      useStagePrefix: true,
      archetype: asset.archetype,
      title: asset.title,
      scenarioSummary: asset.scenario_summary,
      ...(Object.keys(initialVariables).length > 0 ? { initialVariables } : {}),
      ...(initialConfig ? { config: initialConfig } : {}),
      citations: citationIndices,
    });
    return {
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      serverSecrets: null,
    };
  }

  if (asset.widget_kind === 'scenario_walkthrough') {
    const compiled = compileScenarioWalkthroughSurface({
      surfaceId: asset.asset_id,
      sessionId,
      scenarioId: asset.asset_id,
      title: asset.title,
      subtitle: asset.subtitle,
      stages: asset.stages,
      citations: citationIndices,
    });
    return {
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'scenario_walkthrough',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
    };
  }

  if (asset.widget_kind === 'request_lab' || asset.widget_kind === 'what_if_lab') {
    const compiled = compileLabSurface({
      kind: asset.widget_kind,
      assetId: asset.asset_id,
      title: asset.title,
      lab: asset.lab,
      citations: citationIndices,
    });
    return {
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: asset.widget_kind,
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
    };
  }

  // concept_check: inline, ungraded & excluded from Mastery; server_only keys NEVER leave server
  const primaryTaskStatement =
    asset.task_statement_ids[0]?.trim() || params.fallbackTaskStatement?.trim();
  if (!primaryTaskStatement) {
    throw new Error(
      `ConceptCheck "${asset.asset_id}" is missing a task_statement_id`
    );
  }
  const examDomain = resolveQuickCheckExamDomain(
    primaryTaskStatement,
    params.taskStatementToDomain
  );
  const compiled = compileConceptCheckSurface({
    surfaceId: asset.asset_id,
    useInlinePrefix: true,
    checkId: asset.check_id,
    checkKind: asset.check_kind,
    ...(asset.pick_count !== undefined ? { pickCount: asset.pick_count } : {}),
    maxAttempts: params.maxAttempts,
    prompt: asset.prompt_markdown,
    codeSnippet: asset.code_snippet,
    codeLanguage: asset.code_language,
    examDomain,
    taskStatement: primaryTaskStatement,
    options: asset.options.map((o) => ({
      id: o.option_id,
      label: o.label,
    })),
    correctOptionIds: asset.server_only.correct_option_ids,
    rationale: asset.server_only.explanation_summary,
    perOptionRationales: asset.server_only.per_option_rationales,
    citationIndices,
  });

  return {
    surfaceId: compiled.surfaceId,
    placement: 'inline',
    widgetKind: 'concept_check',
    title: compiled.title,
    createSurfaceMessage: compiled.createSurfaceMessage,
    state: compiled.state,
    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
  };
}

function isAssetAlreadyOpen(
  assetId: string,
  surfaces: readonly PersistedSurfaceDTO[]
): boolean {
  const stageId = makeStageSurfaceId(assetId);
  const inlineId = makeInlineSurfaceId(assetId);
  return surfaces.some(
    (s) =>
      s.assetId === assetId ||
      s.surfaceId === stageId ||
      s.surfaceId === inlineId
  );
}

/**
 * Ensures every authored widget attached to the active Teaching beat is compiled and
 * opened on the server with zero LithosAI calls:
 * - Already-open widgets are untouched (zero DB writes, zero extra queries on warm reload).
 * - Loads raw `lesson_assets.asset_json` directly on the server so ConceptCheck `server_only`
 *   answer keys & rationales are stored strictly in `surfaces.server_secrets_json`.
 * - If any widget fails to build, logs the redacted failure and returns an explicit
 *   `widgetErrors` entry ("This exercise couldn't load. Try again.") so the step's text
 *   still opens normally.
 */
export async function ensureStepWidgetsOpened(params: {
  sessionId: string;
  learnerId: string;
  lessonId: string;
  pinnedContentReleaseId: string;
  beat: TeachingBeatDTO | undefined;
  existingSurfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  lessonTaskStatementIds?: string[];
  taskStatementToDomain?: TaskStatementDomainLookup;
  pool?: Pool;
}): Promise<{
  surfaces: PersistedSurfaceDTO[];
  widgetErrors: StepWidgetLoadErrorDTO[];
  openedCount: number;
}> {
  const { beat, existingSurfaces } = params;
  if (!beat || beat.assetIds.length === 0) {
    return { surfaces: existingSurfaces, widgetErrors: [], openedCount: 0 };
  }

  const orderedUniqueAssetIds: string[] = [];
  const seen = new Set<string>();
  for (const rawId of beat.assetIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    orderedUniqueAssetIds.push(id);
  }

  const missingAssetIds = orderedUniqueAssetIds.filter(
    (assetId) => !isAssetAlreadyOpen(assetId, existingSurfaces)
  );
  if (missingAssetIds.length === 0) {
    return { surfaces: existingSurfaces, widgetErrors: [], openedCount: 0 };
  }

  const pool = params.pool ?? (await getDbPool());
  const [res, resolvedTaskStatementToDomain] = await Promise.all([
    pool.query<RawLessonAssetRow>(
      `SELECT asset_id, widget_kind, title, asset_json, content_sha256
         FROM lesson_assets
        WHERE content_release_id = $1
          AND lesson_id = $2
          AND asset_id = ANY($3::text[])`,
      [params.pinnedContentReleaseId, params.lessonId, missingAssetIds]
    ),
    resolveTaskStatementDomainLookupForLesson({
      lessonId: params.lessonId,
      pinnedContentReleaseId: params.pinnedContentReleaseId,
      pool,
      provided: params.taskStatementToDomain,
    }),
  ]);

  const rowByAssetId = new Map(res.rows.map((r) => [r.asset_id, r]));
  const widgetErrors: StepWidgetLoadErrorDTO[] = [];
  let openedCount = 0;

  for (const assetId of missingAssetIds) {
    const buildStartMs = performance.now();
    try {
      const row = rowByAssetId.get(assetId);
      if (!row) {
        const missingErr = new Error(
          `Lesson widget asset "${assetId}" was not found in lesson_assets`
        ) as Error & { errorClass?: string };
        missingErr.errorClass = 'widget_asset_not_found';
        throw missingErr;
      }

      const parsed = WidgetAssetSchema.safeParse(row.asset_json);
      if (!parsed.success) {
        const invalidErr = new Error(
          `Lesson widget asset "${assetId}" failed schema validation`
        ) as Error & { errorClass?: string };
        invalidErr.errorClass = 'widget_schema_invalid';
        throw invalidErr;
      }

      const asset = parsed.data;
      const citationIndices = resolveAssetCitationIndices(asset, params.citations);
      const compiled = compileAuthoredWidgetAsset({
        asset,
        sessionId: params.sessionId,
        citationIndices,
        fallbackTaskStatement: params.lessonTaskStatementIds?.[0],
        taskStatementToDomain: resolvedTaskStatementToDomain,
        maxAttempts: 2,
        openingBeatId: beat.beatId,
      });

      await upsertProductionSurface({
        sessionId: params.sessionId,
        surfaceId: compiled.surfaceId,
        placement: compiled.placement,
        widgetKind: compiled.widgetKind,
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets,
        activateStageTab: compiled.placement === 'stage',
        assetId: asset.asset_id,
        authoredContentSha256: row.content_sha256,
        expectedContentReleaseId: params.pinnedContentReleaseId,
      });

      openedCount += 1;
    } catch (err) {
      if (isNeonOutageError(err) || err instanceof ReleaseChangedError) {
        throw err;
      }
      const errorClass = normalizeRedactedErrorClass(err) ?? 'widget_build_error';
      console.error('[lesson/step-widgets] failed to build step widget:', {
        sessionId: params.sessionId,
        lessonId: params.lessonId,
        releaseId: params.pinnedContentReleaseId,
        beatIndex: beat.beatIndex,
        assetId,
        errorClass,
      });
      await recordOperationalTelemetry({
        requestId: `step_widget_${params.sessionId}_${crypto.randomUUID().slice(0, 8)}`,
        traceId: params.sessionId,
        learnerId: params.learnerId,
        mode: 'lesson',
        provider: 'widget_compiler',
        providerStatus: 'build_failed',
        latencyMs: Math.round(performance.now() - buildStartMs),
        redactedErrorClass: errorClass,
      }).catch(() => {});

      widgetErrors.push({
        assetId,
        beatIndex: beat.beatIndex,
        message: STEP_WIDGET_LOAD_ERROR_MESSAGE,
      });
    }
  }

  const surfaces =
    openedCount > 0 ? await listProductionSurfaces(params.sessionId) : existingSurfaces;

  return {
    surfaces,
    widgetErrors,
    openedCount,
  };
}
