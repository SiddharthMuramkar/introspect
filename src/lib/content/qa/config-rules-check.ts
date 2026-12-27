import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import type { LoadedContentRelease } from '@/lib/content/loader';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import type { QaFinding } from './types';

export type ConfigInspectorAsset = Extract<
  WidgetAssetDocument,
  { widget_kind: 'config_inspector' }
>;

export interface ConfigRulesCheckResult {
  ok: boolean;
  assetId: string;
  errors: string[];
}

function buildCombinedReferenceMap(asset: ConfigInspectorAsset): Record<string, string> {
  const referenceMap: Record<string, string> = { ...(asset.reference_solution ?? {}) };
  for (const tab of asset.tabs) {
    if (typeof tab.reference_content === 'string') {
      referenceMap[tab.id] = tab.reference_content;
    }
  }
  return referenceMap;
}

/**
 * Self-contained QA gate for ConfigInspector assets (#107):
 * Fails if:
 *  1. `validation_rules` is empty.
 *  2. The starting file(s) already pass validation.
 *  3. The reference solution is missing or fails validation.
 */
export function checkConfigAssetValidationRules(
  asset: ConfigInspectorAsset
): ConfigRulesCheckResult {
  const errors: string[] = [];

  if (!Array.isArray(asset.validation_rules) || asset.validation_rules.length === 0) {
    errors.push(
      `ConfigInspector "${asset.asset_id}" has empty validation_rules; every config exercise must define required repair outcomes.`
    );
    return { ok: false, assetId: asset.asset_id, errors };
  }

  const tabs = asset.tabs.map((tab) => ({
    id: tab.id,
    label: tab.label,
    path: tab.path,
    fileKind: tab.file_kind,
    language: tab.language,
    content: tab.content,
  }));

  const starterFiles: Record<string, string> = {};
  for (const tab of asset.tabs) {
    starterFiles[tab.id] = tab.content;
  }

  const starterResult = validateConfigFiles({
    files: starterFiles,
    tabs,
    validationRules: asset.validation_rules,
  });
  const starterErrorCount = starterResult.diagnostics.filter((d) => d.severity === 'error').length;
  const starterFailedOverall = !starterResult.valid && starterErrorCount > 0;
  if (!starterFailedOverall) {
    errors.push(
      `ConfigInspector "${asset.asset_id}" starting file(s) passed validation with 0 errors; starter state must fail until repaired.`
    );
  }

  const referenceMap = buildCombinedReferenceMap(asset);
  if (Object.keys(referenceMap).length === 0) {
    errors.push(
      `ConfigInspector "${asset.asset_id}" is missing a reference solution to verify validation_rules against.`
    );
    return { ok: false, assetId: asset.asset_id, errors };
  }

  const referenceFiles: Record<string, string> = { ...starterFiles, ...referenceMap };
  const refResult = validateConfigFiles({
    files: referenceFiles,
    tabs,
    validationRules: asset.validation_rules,
  });
  const refBlocking = refResult.diagnostics.filter(
    (d) => d.severity === 'error' || d.code === 'CONFIG_LINE_TO_COMPARE'
  );
  if (!refResult.valid || !refResult.passed || refBlocking.length > 0) {
    const summary = refBlocking
      .map((d) => `${d.path}:${d.line} [${d.code}] ${d.message}`)
      .join('; ');
    errors.push(
      `ConfigInspector "${asset.asset_id}" reference solution failed validation_rules (${refBlocking.length} diagnostic(s)): ${summary}`
    );
  }

  if (Array.isArray(asset.steps) && asset.steps.length > 0) {
    for (const step of asset.steps) {
      if (starterFailedOverall) {
        const stepStarter = validateConfigFiles({
          files: starterFiles,
          tabs,
          validationRules: asset.validation_rules,
          beatId: step.beat_id,
          exerciseSteps: asset.steps,
        });
        if (stepStarter.valid && stepStarter.diagnostics.length === 0) {
          errors.push(
            `ConfigInspector "${asset.asset_id}" starting file(s) already passed Step ${step.step_number} (${step.beat_id}); each Step must report its own starter problems.`
          );
        }
      }

      const stepRef = validateConfigFiles({
        files: referenceFiles,
        tabs,
        validationRules: asset.validation_rules,
        beatId: step.beat_id,
        exerciseSteps: asset.steps,
      });
      const stepRefBlocking = stepRef.diagnostics.filter(
        (d) => d.severity === 'error' || d.code === 'CONFIG_LINE_TO_COMPARE'
      );
      if (!stepRef.valid || !stepRef.passed || stepRefBlocking.length > 0) {
        const summary = stepRefBlocking
          .map((d) => `${d.path}:${d.line} [${d.code}] ${d.message}`)
          .join('; ');
        errors.push(
          `ConfigInspector "${asset.asset_id}" reference solution failed Step ${step.step_number} (${step.beat_id}): ${summary}`
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    assetId: asset.asset_id,
    errors,
  };
}

/**
 * Runs the ConfigInspector `validation_rules` QA gate across every config exercise in a loaded
 * ContentRelease. Every failure is a blocker, except that a release in which NO exercise has rules
 * only warns when it is a subset syllabus (test fixtures) or was published before #107, so that
 * going back to it always works.
 */
export function runConfigRulesQaCheck(
  loaded: Pick<LoadedContentRelease, 'lessons' | 'syllabus'>,
  options?: { publishedBeforeChecks?: boolean }
): QaFinding[] {
  const exercises = loaded.lessons.flatMap((bundle) =>
    bundle.assets.flatMap(({ asset }) =>
      asset.widget_kind === 'config_inspector'
        ? [{ asset, lesson: bundle.lesson }]
        : []
    )
  );
  const noneHasRules = exercises.every(({ asset }) => (asset.validation_rules ?? []).length === 0);
  const onlyWarn =
    noneHasRules &&
    (options?.publishedBeforeChecks === true || loaded.syllabus.syllabus_scope === 'subset');

  return exercises.flatMap(({ asset, lesson }) => {
    const errors = [...checkConfigAssetValidationRules(asset).errors];
    for (const step of asset.steps ?? []) {
      const beatIndex = lesson.teaching_beats.findIndex((b) => b.beat_id === step.beat_id);
      if (beatIndex === -1) {
        errors.push(
          `ConfigInspector "${asset.asset_id}" step "${step.beat_id}" does not exist in lesson "${lesson.lesson_id}".`
        );
      } else if (step.step_number !== beatIndex + 1) {
        errors.push(
          `ConfigInspector "${asset.asset_id}" step "${step.beat_id}" declares step_number ${step.step_number}, expected ${beatIndex + 1}.`
        );
      }
    }
    return errors.map((message) => ({
      code: noneHasRules
        ? 'CONFIG_VALIDATION_RULES_MISSING'
        : 'CONFIG_VALIDATION_RULES_CHECK_FAILED',
      severity: onlyWarn ? ('warning' as const) : ('blocker' as const),
      category: 'rpc_dry_run' as const,
      targetType: 'lesson_asset' as const,
      targetId: asset.asset_id,
      message,
      detail: { lessonId: lesson.lesson_id, widgetKind: 'config_inspector' },
    }));
  });
}
