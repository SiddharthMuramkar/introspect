import type { Pool, PoolClient } from 'pg';
import { stripExamObjectiveText } from '@/lib/a2ui/shared-lesson-projection';
import { normalizeExamCode } from '@/lib/content/exam-registry';
import { activeReleaseForExam } from '@/lib/content/exam-visibility';
import type { SimulationArchetype } from '@/lib/contracts';
import {
  SimulationArchetypeSchema,
  WidgetAssetSchema,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';

/**
 * Which simulator "Show me another way" may open on a Step (#167). A simulator has fixed content, so
 * it fits only the Steps whose idea it shows. The Lesson content lists them. It always opens with the
 * title and the case from its own Lesson: whatever the Tutor writes for it is ignored.
 */

export type SimulatorAsset = Extract<WidgetAssetDocument, { widget_kind: 'simulation_lab' }>;

export interface SimulatorStep {
  /** The widgets that the authors put on this Step. */
  assetIds: readonly string[];
  /** The Step's `another_way_simulators`. Without a list, none may open. */
  allowed?: readonly SimulationArchetype[];
  /** Simulators that an earlier new view on this Step already opened. */
  opened?: readonly SimulationArchetype[];
}

export type SimulatorLookup = { ok: true; asset: SimulatorAsset } | { ok: false; reason: string };

const isSimulator = (asset: WidgetAssetDocument): asset is SimulatorAsset =>
  asset.widget_kind === 'simulation_lab';

/** `assets` holds the simulators of the whole release, because most Steps borrow one. */
export function simulatorForStep(
  archetype: string,
  step: SimulatorStep,
  assets: readonly WidgetAssetDocument[]
): SimulatorLookup {
  const refuse = (why: string): SimulatorLookup => ({
    ok: false,
    reason: `${why} Open another kind of view that fits the Step's idea.`,
  });
  if (!step.allowed?.some((listed) => listed === archetype)) {
    return refuse(`The ${archetype} simulator doesn't show this Step's idea.`);
  }
  const simulators = assets.filter(isSimulator).filter((asset) => asset.archetype === archetype);
  if (simulators.some((asset) => step.assetIds.includes(asset.asset_id))) {
    return refuse(`This Step already shows the ${archetype} simulator.`);
  }
  if (step.opened?.some((opened) => opened === archetype)) {
    return refuse(`The ${archetype} simulator is already open on this Step.`);
  }
  if (simulators.length === 0) return refuse(`The ${archetype} simulator isn't in this Course.`);
  return { ok: true, asset: simulators[0] };
}

/** What the Tutor may offer on this Step. When it is empty, leave the simulator tool out. */
export function openableSimulators(
  step: SimulatorStep,
  assets: readonly WidgetAssetDocument[]
): SimulatorAsset[] {
  return (step.allowed ?? []).flatMap((archetype) => {
    const found = simulatorForStep(archetype, step, assets);
    return found.ok ? [found.asset] : [];
  });
}

/** For publishing: a listed simulator must exist, and must not be the one the Step already shows. */
export function findSimulatorListProblems(
  steps: ReadonlyArray<{
    beat_id: string;
    asset_ids: readonly string[];
    another_way_simulators?: readonly string[];
  }>,
  assets: readonly WidgetAssetDocument[]
): Array<{ beatId: string; message: string }> {
  return steps.flatMap((step) =>
    (step.another_way_simulators ?? []).flatMap((archetype) => {
      const simulators = assets.filter(isSimulator).filter((a) => a.archetype === archetype);
      const message =
        simulators.length === 0
          ? `No Lesson has a "${archetype}" simulator, so Step "${step.beat_id}" can't open it.`
          : simulators.some((asset) => step.asset_ids.includes(asset.asset_id))
            ? `Step "${step.beat_id}" lists the "${archetype}" simulator, which it already shows.`
            : null;
      return message ? [{ beatId: step.beat_id, message }] : [];
    })
  );
}

/** Reads `another_way_simulators` for one Step from a Lesson blueprint JSON object. */
export function readAllowedSimulatorsForBeat(
  blueprint: Record<string, unknown> | null | undefined,
  beatId: string | undefined,
  beatIndex: number
): SimulationArchetype[] {
  const beats = Array.isArray(blueprint?.teaching_beats)
    ? (blueprint.teaching_beats as Array<Record<string, unknown>>)
    : [];
  const beat =
    (beatId ? beats.find((b) => b && typeof b === 'object' && b.beat_id === beatId) : undefined) ??
    beats[beatIndex];
  const rawList = beat?.another_way_simulators;
  if (!Array.isArray(rawList)) return [];
  const out: SimulationArchetype[] = [];
  for (const item of rawList) {
    const parsed = SimulationArchetypeSchema.safeParse(item);
    if (parsed.success && !out.includes(parsed.data)) {
      out.push(parsed.data);
    }
  }
  return out;
}

export interface LoadReleaseSimulatorAssetsOptions {
  /**
   * Active exam code. When provided, filters via `content_releases.exam_id = $2` (or
   * `active_release.exam_id = $2` when `requireLiveRelease` is true) so simulator borrowing
   * can never cross into another exam's release (#212).
   */
  examCode?: string;
  /**
   * When `true`, joins `active_release` so only the currently live release's simulator assets
   * are returned (rejecting superseded or inactive releases; #212).
   */
  requireLiveRelease?: boolean;
  /**
   * When `true` (outside Home Course), strips `"Exam objective(s) ..."` forms from
   * `scenario_summary` on returned assets without mutating persisted DB rows (#207, #212).
   */
  sanitizeNonHome?: boolean;
}

/**
 * Picks the live release ID for simulator borrowing (#212), preferring the active live
 * release (`activeReleaseId`) over any session-pinned release (`pinnedReleaseId`).
 */
export function resolveLiveSimulatorReleaseId(params: {
  activeReleaseId?: string | null;
  pinnedReleaseId?: string | null;
}): string | null {
  const active = params.activeReleaseId?.trim();
  if (active) return active;
  const pinned = params.pinnedReleaseId?.trim();
  return pinned || null;
}

/** Loads all authored simulator assets in a release so any allowed Step can borrow one. */
export async function loadReleaseSimulatorAssets(
  db: Pick<Pool | PoolClient, 'query'>,
  releaseId: string,
  options?: LoadReleaseSimulatorAssetsOptions
): Promise<SimulatorAsset[]> {
  const trimmedReleaseId = releaseId.trim();
  if (!trimmedReleaseId) return [];

  const normalizedExam = options?.examCode ? normalizeExamCode(options.examCode) : null;
  const requireLive = options?.requireLiveRelease === true;

  let sql: string;
  let queryParams: unknown[];
  if (requireLive && normalizedExam) {
    sql = `SELECT la.asset_json
     FROM lesson_assets la
     INNER JOIN active_release ar
       ON ar.content_release_id = la.content_release_id
     WHERE la.content_release_id = $1
       AND ar.exam_id = $2
       AND la.widget_kind = 'simulation_lab'
     ORDER BY la.lesson_id ASC, la.display_order ASC, la.asset_id ASC`;
    queryParams = [trimmedReleaseId, normalizedExam];
  } else if (requireLive) {
    sql = `SELECT la.asset_json
     FROM lesson_assets la
     INNER JOIN active_release ar
       ON ar.content_release_id = la.content_release_id
     WHERE la.content_release_id = $1
       AND la.widget_kind = 'simulation_lab'
     ORDER BY la.lesson_id ASC, la.display_order ASC, la.asset_id ASC`;
    queryParams = [trimmedReleaseId];
  } else if (normalizedExam) {
    sql = `SELECT la.asset_json
     FROM lesson_assets la
     INNER JOIN content_releases cr
       ON cr.id = la.content_release_id
     WHERE la.content_release_id = $1
       AND cr.exam_id = $2
       AND la.widget_kind = 'simulation_lab'
     ORDER BY la.lesson_id ASC, la.display_order ASC, la.asset_id ASC`;
    queryParams = [trimmedReleaseId, normalizedExam];
  } else {
    sql = `SELECT asset_json
     FROM lesson_assets
     WHERE content_release_id = $1 AND widget_kind = 'simulation_lab'
     ORDER BY lesson_id ASC, display_order ASC, asset_id ASC`;
    queryParams = [trimmedReleaseId];
  }

  const res = await db.query<{ asset_json: unknown }>(sql, queryParams);
  const assets: SimulatorAsset[] = [];
  for (const row of res.rows) {
    let raw = row.asset_json;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        continue;
      }
    }
    const parsed = WidgetAssetSchema.safeParse(raw);
    if (parsed.success && parsed.data.widget_kind === 'simulation_lab') {
      if (options?.sanitizeNonHome) {
        assets.push({
          ...parsed.data,
          title: stripExamObjectiveText(parsed.data.title),
          scenario_summary: stripExamObjectiveText(parsed.data.scenario_summary),
        });
      } else {
        assets.push(parsed.data);
      }
    }
  }
  return assets;
}

/**
 * Loads simulator assets strictly from the active live release (`releaseId` or the live
 * `active_release` row for `examCode`), never borrowing from an inactive release or another
 * exam's release (#212).
 */
export async function loadActiveReleaseSimulatorAssets(
  db: Pick<Pool | PoolClient, 'query'>,
  params: {
    releaseId?: string | null;
    examCode?: string;
    sanitizeNonHome?: boolean;
  }
): Promise<SimulatorAsset[]> {
  const explicitReleaseId = params.releaseId?.trim();
  if (explicitReleaseId) {
    return loadReleaseSimulatorAssets(db, explicitReleaseId, {
      examCode: params.examCode,
      requireLiveRelease: true,
      sanitizeNonHome: params.sanitizeNonHome,
    });
  }
  if (!params.examCode) return [];
  const active = await activeReleaseForExam(params.examCode, db);
  if (!active) return [];
  return loadReleaseSimulatorAssets(db, active.releaseId, {
    examCode: active.examCode,
    requireLiveRelease: true,
    sanitizeNonHome: params.sanitizeNonHome,
  });
}
