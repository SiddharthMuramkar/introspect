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
  if (starterResult.valid || starterErrorCount === 0) {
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
  const refErrors = refResult.diagnostics.filter((d) => d.severity === 'error');
  if (!refResult.valid || refErrors.length > 0) {
    const summary = refErrors
      .map((d) => `${d.path}:${d.line} [${d.code}] ${d.message}`)
      .join('; ');
    errors.push(
      `ConfigInspector "${asset.asset_id}" reference solution failed validation_rules (${refErrors.length} error(s)): ${summary}`
    );
  }

  return {
    ok: errors.length === 0,
    assetId: asset.asset_id,
    errors,
  };
}

/**
 * Runs the ConfigInspector `validation_rules` QA gate across every config exercise
 * in a loaded ContentRelease. Every failure is a blocker, with one exception: a release
 * in which NO exercise has rules was authored before #107. It gets warnings instead, so
 * that content still validates and an older published release can still be re-activated.
 */
export function runConfigRulesQaCheck(loaded: Pick<LoadedContentRelease, 'lessons'>): QaFinding[] {
  const exercises = loaded.lessons.flatMap((bundle) =>
    bundle.assets.flatMap(({ asset }) =>
      asset.widget_kind === 'config_inspector'
        ? [{ asset, lessonId: bundle.lesson.lesson_id }]
        : []
    )
  );
  const predatesRules = exercises.every(
    ({ asset }) => (asset.validation_rules ?? []).length === 0
  );

  return exercises.flatMap(({ asset, lessonId }) =>
    checkConfigAssetValidationRules(asset).errors.map((message) => ({
      code: predatesRules
        ? 'CONFIG_VALIDATION_RULES_MISSING'
        : 'CONFIG_VALIDATION_RULES_CHECK_FAILED',
      severity: predatesRules ? ('warning' as const) : ('blocker' as const),
      category: 'rpc_dry_run' as const,
      targetType: 'lesson_asset' as const,
      targetId: asset.asset_id,
      message,
      detail: { lessonId, widgetKind: 'config_inspector' },
    }))
  );
}
