#!/usr/bin/env tsx
/**
 * Evaluates candidate config file edits against any of the 12 production
 * ConfigInspector exercises in their last Step, using the exact production
 * `validateConfigFiles` validator.
 *
 * Usage:
 *   pnpm exec tsx scripts/probe-config-exercise.ts --list
 *   pnpm exec tsx scripts/probe-config-exercise.ts --exercise 1.2.3 --files-json /path/to/files.json
 *   cat files.json | pnpm exec tsx scripts/probe-config-exercise.ts --exercise 3.1.3 --files-json -
 *   pnpm exec tsx scripts/probe-config-exercise.ts --batch-json /path/to/trials.json
 *
 * `files.json` is an object mapping tab IDs (or tab paths/labels) to file contents.
 * Any tab omitted from `files.json` defaults to its untouched starter content.
 * `trials.json` is an array of `{ exercise: string, label?: string, files: Record<string, string> }`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  validateConfigFiles,
  type ConfigExerciseStep,
  type ConfigValidationRule,
} from '../src/lib/a2ui/config-inspector';
import { ConfigInspectorAssetSchema, type WidgetAssetDocument } from '../src/lib/content/schemas';

type ConfigInspectorAsset = Extract<WidgetAssetDocument, { widget_kind: 'config_inspector' }>;

interface ExerciseEntry {
  exerciseKey: string;
  assetRelPath: string;
  lessonRelPath: string;
}

const EXERCISES: readonly ExerciseEntry[] = [
  {
    exerciseKey: '1.2.3',
    assetRelPath: 'content/assets/domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    lessonRelPath: 'content/lessons/domain-1/topic-1-2-lesson-3.yaml',
  },
  {
    exerciseKey: '1.3.2',
    assetRelPath: 'content/assets/domain-1/asset_d1_t3_l2_hooks_config.yaml',
    lessonRelPath: 'content/lessons/domain-1/topic-1-3-lesson-2.yaml',
  },
  {
    exerciseKey: '2.1.1-step-1',
    assetRelPath: 'content/assets/domain-2/asset_d2_t1_l1_description_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-2/topic-2-1-lesson-1.yaml',
  },
  {
    exerciseKey: '2.1.1-steps-2-3',
    assetRelPath: 'content/assets/domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-2/topic-2-1-lesson-1.yaml',
  },
  {
    exerciseKey: '2.3.1',
    assetRelPath: 'content/assets/domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-2/topic-2-3-lesson-1.yaml',
  },
  {
    exerciseKey: '3.1.1',
    assetRelPath: 'content/assets/domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-3/topic-3-1-lesson-1.yaml',
  },
  {
    exerciseKey: '3.1.2',
    assetRelPath: 'content/assets/domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-3/topic-3-1-lesson-2.yaml',
  },
  {
    exerciseKey: '3.1.3',
    assetRelPath: 'content/assets/domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-3/topic-3-1-lesson-3.yaml',
  },
  {
    exerciseKey: '3.2.2',
    assetRelPath: 'content/assets/domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-3/topic-3-2-lesson-2.yaml',
  },
  {
    exerciseKey: '3.4.2',
    assetRelPath: 'content/assets/domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-3/topic-3-4-lesson-2.yaml',
  },
  {
    exerciseKey: '4.2.1',
    assetRelPath: 'content/assets/domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-4/topic-4-2-lesson-1.yaml',
  },
  {
    exerciseKey: '4.2.3',
    assetRelPath: 'content/assets/domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    lessonRelPath: 'content/lessons/domain-4/topic-4-2-lesson-3.yaml',
  },
];

const REPO_ROOT = path.resolve(__dirname, '..');

function loadExerciseAsset(entry: ExerciseEntry): ConfigInspectorAsset {
  const fullPath = path.join(REPO_ROOT, entry.assetRelPath);
  return ConfigInspectorAssetSchema.parse(parseYaml(fs.readFileSync(fullPath, 'utf8')));
}

function findExercise(query: string): { entry: ExerciseEntry; asset: ConfigInspectorAsset } {
  const q = query.trim().toLowerCase();
  for (const entry of EXERCISES) {
    const asset = loadExerciseAsset(entry);
    if (
      entry.exerciseKey.toLowerCase() === q ||
      asset.asset_id.toLowerCase() === q ||
      (asset.lesson_id.toLowerCase() === q && !entry.exerciseKey.includes('-step'))
    ) {
      return { entry, asset };
    }
  }
  throw new Error(
    `Unknown exercise "${query}". Valid keys: ${EXERCISES.map((e) => e.exerciseKey).join(', ')}`
  );
}

function resolveFilesForTabs(
  asset: ConfigInspectorAsset,
  provided: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const tab of asset.tabs) {
    if (Object.prototype.hasOwnProperty.call(provided, tab.id)) {
      out[tab.id] = provided[tab.id];
    } else if (tab.path && Object.prototype.hasOwnProperty.call(provided, tab.path)) {
      out[tab.id] = provided[tab.path];
    } else if (Object.prototype.hasOwnProperty.call(provided, tab.label)) {
      out[tab.id] = provided[tab.label];
    } else {
      out[tab.id] = tab.content;
    }
  }
  return out;
}

function evaluateCandidate(
  query: string,
  providedFiles: Record<string, string>,
  beatIdOverride?: string
) {
  const { entry, asset } = findExercise(query);
  const steps = (asset.steps ?? []) as ConfigExerciseStep[];
  const lastStep = steps[steps.length - 1];
  const beatId = beatIdOverride ?? lastStep?.beat_id;
  const files = resolveFilesForTabs(asset, providedFiles);

  const res = validateConfigFiles({
    files,
    tabs: asset.tabs.map((t) => ({
      id: t.id,
      label: t.label,
      path: t.path,
      fileKind: t.file_kind,
      language: t.language,
      content: t.content,
    })),
    validationRules: asset.validation_rules as ConfigValidationRule[],
    exerciseSteps: steps,
    beatId,
  });

  const hasError = !res.valid || res.diagnostics.some((d) => d.severity === 'error');
  const hasWarning = res.diagnostics.some((d) => d.severity === 'warning');
  const tone: 'red' | 'yellow' | 'green' = hasError ? 'red' : hasWarning ? 'yellow' : 'green';

  return {
    exerciseKey: entry.exerciseKey,
    assetId: asset.asset_id,
    lessonId: asset.lesson_id,
    beatId: res.beatId ?? beatId ?? null,
    stepNumber: res.stepNumber ?? lastStep?.step_number ?? null,
    tone,
    valid: res.valid,
    passed: res.passed,
    summary: res.summary,
    diagnostics: res.diagnostics.map((d) => ({
      fileId: d.fileId,
      path: d.path,
      line: d.line,
      severity: d.severity,
      code: d.code,
      message: d.message,
    })),
    otherStepDiagnostics: (res.otherStepDiagnostics ?? []).map((d) => ({
      fileId: d.fileId,
      path: d.path,
      line: d.line,
      stepNumber: d.stepNumber,
      severity: d.severity,
      code: d.code,
      message: d.message,
    })),
  };
}

function readJsonArg(fileArg: string): unknown {
  const raw = fileArg === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(fileArg, 'utf8');
  return JSON.parse(raw);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--list')) {
    const items = EXERCISES.map((entry) => {
      const asset = loadExerciseAsset(entry);
      const lastStep = asset.steps?.[asset.steps.length - 1];
      return {
        exerciseKey: entry.exerciseKey,
        assetId: asset.asset_id,
        lessonId: asset.lesson_id,
        lessonRelPath: entry.lessonRelPath,
        lastBeatId: lastStep?.beat_id ?? null,
        lastStepNumber: lastStep?.step_number ?? null,
        tabs: asset.tabs.map((t) => ({
          id: t.id,
          label: t.label,
          path: t.path,
          fileKind: t.file_kind,
          language: t.language,
        })),
      };
    });
    console.log(JSON.stringify(items, null, 2));
    return;
  }

  const batchIdx = args.indexOf('--batch-json');
  if (batchIdx !== -1 && args[batchIdx + 1]) {
    const trials = readJsonArg(args[batchIdx + 1]) as Array<{
      exercise: string;
      label?: string;
      beatId?: string;
      files: Record<string, string>;
    }>;
    const results = trials.map((t) => ({
      label: t.label ?? null,
      ...evaluateCandidate(t.exercise, t.files, t.beatId),
    }));
    console.log(
      JSON.stringify(
        {
          total: results.length,
          greenCount: results.filter((r) => r.tone === 'green').length,
          yellowCount: results.filter((r) => r.tone === 'yellow').length,
          redCount: results.filter((r) => r.tone === 'red').length,
          results,
        },
        null,
        2
      )
    );
    return;
  }

  const exIdx = args.indexOf('--exercise');
  const filesIdx = args.indexOf('--files-json');
  const beatIdx = args.indexOf('--beat-id');
  if (exIdx === -1 || !args[exIdx + 1] || filesIdx === -1 || !args[filesIdx + 1]) {
    console.error(
      'Usage: probe-config-exercise.ts --list | --exercise <key> --files-json <path|-> [--beat-id <id>] | --batch-json <path|->'
    );
    process.exit(2);
  }
  const files = readJsonArg(args[filesIdx + 1]) as Record<string, string>;
  const beatId = beatIdx !== -1 ? args[beatIdx + 1] : undefined;
  console.log(JSON.stringify(evaluateCandidate(args[exIdx + 1], files, beatId), null, 2));
}

main();
