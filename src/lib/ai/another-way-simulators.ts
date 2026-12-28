import type { SimulationArchetype } from '@/lib/contracts';
import type { WidgetAssetDocument } from '@/lib/content/schemas';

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
