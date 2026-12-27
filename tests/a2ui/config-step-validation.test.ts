import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  validateConfigFiles,
  type ConfigExerciseStep,
} from '@/lib/a2ui/config-inspector';
import { loadContentRelease } from '@/lib/content/loader';
import {
  ConfigInspectorAssetSchema,
  LessonSchema,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import type { ConfigDiagnostic, ConfigValidationResult } from '@/lib/contracts';

type ConfigInspectorAsset = Extract<WidgetAssetDocument, { widget_kind: 'config_inspector' }>;

const CONTENT_DIR = path.resolve(process.cwd(), 'content');
const LOOK_LOCK_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');

function loadAsset(fullPath: string): ConfigInspectorAsset {
  return ConfigInspectorAssetSchema.parse(parseYaml(fs.readFileSync(fullPath, 'utf8')));
}

function loadRealAsset(relPath: string): ConfigInspectorAsset {
  return loadAsset(path.join(CONTENT_DIR, 'assets', relPath));
}

function loadRealLesson(relPath: string) {
  return LessonSchema.parse(
    parseYaml(fs.readFileSync(path.join(CONTENT_DIR, 'lessons', relPath), 'utf8'))
  );
}

function starterFiles(asset: ConfigInspectorAsset): Record<string, string> {
  return Object.fromEntries(asset.tabs.map((t) => [t.id, t.content]));
}

function referenceFiles(asset: ConfigInspectorAsset): Record<string, string> {
  const out: Record<string, string> = { ...(asset.reference_solution ?? {}) };
  for (const tab of asset.tabs) {
    if (typeof tab.reference_content === 'string') {
      out[tab.id] = tab.reference_content;
    }
  }
  return out;
}

function validateAsset(
  asset: ConfigInspectorAsset,
  files: Record<string, string>,
  beatId?: string
): ConfigValidationResult {
  const steps = (asset as ConfigInspectorAsset & { steps?: ConfigExerciseStep[] }).steps;
  return validateConfigFiles({
    files,
    tabs: asset.tabs.map((t) => ({
      id: t.id,
      label: t.label,
      path: t.path,
      fileKind: t.file_kind,
      language: t.language,
      content: t.content,
    })),
    validationRules: asset.validation_rules,
    exerciseSteps: steps,
    beatId,
  });
}

function fixableCount(diags: readonly ConfigDiagnostic[]): number {
  return diags.filter((d) => d.severity === 'error' || d.severity === 'warning').length;
}

function isGreenStepResult(res: ConfigValidationResult): boolean {
  return res.valid && fixableCount(res.diagnostics) === 0;
}

interface StepScenario {
  label: string;
  assetRelPath: string;
  lessonRelPath: string;
  beatId: string;
  stepNumber: number;
  isLastStep: boolean;
  isAuditOnly?: boolean;
  /** Files with ONLY this Step's task done (earlier Steps skipped when applicable; full reference on last Step). */
  stepOnlyFixedFiles: (asset: ConfigInspectorAsset) => Record<string, string>;
  /** Expected other Step numbers remaining when ONLY this Step's task is done. */
  expectedOtherStepsAfterStepOnlyFix: number[];
}

const ALL_24_STEPS: StepScenario[] = [
  // 1. 1.2.3 (1 Step)
  {
    label: '1.2.3 Step 1 (last)',
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    lessonRelPath: 'domain-1/topic-1-2-lesson-3.yaml',
    beatId: 'beat_1_coordinator_contract',
    stepNumber: 1,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 2. 1.3.2 (3 Steps: 1, 2, 4)
  {
    label: '1.3.2 Step 1 (event + matcher only)',
    assetRelPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
    lessonRelPath: 'domain-1/topic-1-3-lesson-2.yaml',
    beatId: 'beat_1_hook_events_and_matchers',
    stepNumber: 1,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      hooks_config: asset.tabs[0].content
        .replace('"BeforeToolCall"', '"PreToolUse"')
        .replace('"matcher": ".*"', '"matcher": "^mcp__billing__issue_account_credit$"'),
    }),
    expectedOtherStepsAfterStepOnlyFix: [2, 4],
  },
  {
    label: '1.3.2 Step 2 (replace echo ONLY, skipping Step 1!)',
    assetRelPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
    lessonRelPath: 'domain-1/topic-1-3-lesson-2.yaml',
    beatId: 'beat_2_pretooluse_deny_and_reason',
    stepNumber: 2,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      hooks_config: asset.tabs[0].content.replace(
        `"echo 'Reminder: check credit limit'"`,
        '"node scripts/enforce-credit-cap.mjs"'
      ),
    }),
    expectedOtherStepsAfterStepOnlyFix: [1, 4],
  },
  {
    label: '1.3.2 Step 4 (last)',
    assetRelPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
    lessonRelPath: 'domain-1/topic-1-3-lesson-2.yaml',
    beatId: 'beat_4_hook_config_audit',
    stepNumber: 4,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 3. 2.1.1 Step 1 (1 Step)
  {
    label: '2.1.1 Step 1 (description only, last)',
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    lessonRelPath: 'domain-2/topic-2-1-lesson-1.yaml',
    beatId: 'beat_1_boundary_descriptions',
    stepNumber: 1,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 4. 2.1.1 Steps 2-3 (2 Steps: 2, 3)
  {
    label: '2.1.1 Step 2 (structural errors + holds description only)',
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    lessonRelPath: 'domain-2/topic-2-1-lesson-1.yaml',
    beatId: 'beat_2_strict_input_schema',
    stepNumber: 2,
    isLastStep: false,
    stepOnlyFixedFiles: () => ({
      issue_freight_credit: JSON.stringify(
        {
          name: 'issue_freight_credit',
          description:
            'Posts a permanent billing credit to a delivered freight shipment invoice; this action cannot be undone. Always call get_shipment_status first to verify delivery and obtain the shipment ID. Do not use this tool to cancel pending pickups or check delivery status; use cancel_pickup or get_shipment_status instead. Returns the created credit ledger ID and updated invoice balance in integer cents.',
          input_schema: {
            type: 'object',
            properties: {
              shipment_id: { type: 'string' },
              amount_cents: { type: 'integer' },
              reason_code: { type: 'string' },
              pallet_numbers: { type: 'array', items: { type: 'integer' } },
            },
            required: ['shipment_id', 'amount_cents', 'reason_code'],
          },
        },
        null,
        2
      ),
      query_customs_holds: JSON.stringify(
        {
          name: 'query_customs_holds',
          description:
            'Lists customs holds at one port warehouse, optionally filtered by hold status. This tool is read-only: use it to look up holds, and do not use it to release them.',
          input_schema: {
            type: 'object',
            properties: {
              warehouse_code: { type: 'string' },
              status_filters: { type: 'array', items: { type: 'string' } },
            },
            required: ['warehouse_code'],
          },
        },
        null,
        2
      ),
    }),
    expectedOtherStepsAfterStepOnlyFix: [3],
  },
  {
    label: '2.1.1 Step 3 (last)',
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    lessonRelPath: 'domain-2/topic-2-1-lesson-1.yaml',
    beatId: 'beat_3_format_and_units',
    stepNumber: 3,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 5. 2.3.1 Steps 2-3 (2 Steps: 2, 3)
  {
    label: '2.3.1 Step 2 (env secrets only)',
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    lessonRelPath: 'domain-2/topic-2-3-lesson-1.yaml',
    beatId: 'beat_2_env_var_expansion',
    stepNumber: 2,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      project_mcp_json: asset.tabs[0].content.replace(
        'ghp_demoTokenForConfigLab987654',
        '${TRACKER_API_TOKEN}'
      ),
      user_claude_mcp: asset.tabs[1].content.replace(
        'sk-demoPersonalKey1234567890',
        '${NOTES_API_KEY}'
      ),
    }),
    expectedOtherStepsAfterStepOnlyFix: [3],
  },
  {
    label: '2.3.1 Step 3 (last)',
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    lessonRelPath: 'domain-2/topic-2-3-lesson-1.yaml',
    beatId: 'beat_3_transport_declarations',
    stepNumber: 3,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 6. 3.1.1 Steps 3-4 (2 Steps: 3, 4)
  {
    label: '3.1.1 Step 3 (import path + contradiction only)',
    assetRelPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-1-lesson-1.yaml',
    beatId: 'beat_3_at_import_modularity',
    stepNumber: 3,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      root_claude_md: asset.tabs[0].content
        .replace('@docs/architecture-overview.md', '@../docs/architecture-overview.md')
        .replace(
          '- Never run pnpm test when editing TypeScript utilities in packages/metrics.\n',
          ''
        ),
    }),
    expectedOtherStepsAfterStepOnlyFix: [4],
  },
  {
    label: '3.1.1 Step 4 (last)',
    assetRelPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-1-lesson-1.yaml',
    beatId: 'beat_4_actionable_vs_advisory',
    stepNumber: 4,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 7. 3.1.2 Steps 1 & 3 (2 Steps: 1, 3)
  {
    label: '3.1.2 Step 1 (remove **/* only)',
    assetRelPath: 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-1-lesson-2.yaml',
    beatId: 'beat_1_conditional_context',
    stepNumber: 1,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      api_handlers_rule: asset.tabs[0].content,
      sql_migrations_rule: asset.tabs[1].content.replace('  - "**/*"\n', ''),
    }),
    expectedOtherStepsAfterStepOnlyFix: [3],
  },
  {
    label: '3.1.2 Step 3 (last)',
    assetRelPath: 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-1-lesson-2.yaml',
    beatId: 'beat_3_glob_precision',
    stepNumber: 3,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 8. 3.1.3 Steps 1 & 3 (2 Steps: 1, 3)
  {
    label: '3.1.3 Step 1 (remove secret only)',
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-1-lesson-3.yaml',
    beatId: 'beat_1_advisory_vs_enforced',
    stepNumber: 1,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      project_settings: asset.tabs[0].content.replace(
        '    "QUARRY_API_KEY": "sk-live-quarry-9981726354"\n',
        ''
      ),
    }),
    expectedOtherStepsAfterStepOnlyFix: [3],
  },
  {
    label: '3.1.3 Step 3 (last)',
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-1-lesson-3.yaml',
    beatId: 'beat_3_deny_ask_allow_precedence',
    stepNumber: 3,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 9. 3.2.2 Steps 1-3 (3 Steps: 1, 2, 3)
  {
    label: '3.2.2 Step 1 (Tab 1 CLAUDE.md only)',
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-2-lesson-2.yaml',
    beatId: 'beat_1_refactor_root_claude_md',
    stepNumber: 1,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      ...starterFiles(asset),
      meridian_claude_md: referenceFiles(asset).meridian_claude_md,
    }),
    expectedOtherStepsAfterStepOnlyFix: [2, 3],
  },
  {
    label: '3.2.2 Step 2 (Tab 2 rules ONLY, skipping Step 1!)',
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-2-lesson-2.yaml',
    beatId: 'beat_2_extract_path_rules',
    stepNumber: 2,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      ...starterFiles(asset),
      meridian_rules_md: referenceFiles(asset).meridian_rules_md,
    }),
    expectedOtherStepsAfterStepOnlyFix: [1, 3],
  },
  {
    label: '3.2.2 Step 3 (last)',
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-2-lesson-2.yaml',
    beatId: 'beat_3_enforce_settings_and_hooks',
    stepNumber: 3,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 10. 3.4.2 Steps 1-3 (3 Steps: 1, 2, 3)
  {
    label: '3.4.2 Step 1 (delete everyday pnpm rule only)',
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-4-lesson-2.yaml',
    beatId: 'beat_1_review_md_purpose',
    stepNumber: 1,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      repo_review_md: asset.tabs[0].content.replace(
        '- Run `pnpm install` and `pnpm dev` before you start working on a task.\n',
        ''
      ),
    }),
    expectedOtherStepsAfterStepOnlyFix: [2, 3],
  },
  {
    label: '3.4.2 Step 2 (add severity + scope ONLY, skipping Step 1!)',
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-4-lesson-2.yaml',
    beatId: 'beat_2_severity_and_scope_boundaries',
    stepNumber: 2,
    isLastStep: false,
    stepOnlyFixedFiles: (asset) => ({
      repo_review_md: [
        asset.tabs[0].content.trimEnd(),
        '',
        '## Severity Criteria',
        '- Important (blocking): security flaws, data loss, and broken migrations.',
        '- Nit (advisory): minor readability suggestions.',
        '',
        '## Review Scope',
        '- Always check services/billing/. Skip packages/generated/ and lockfiles.',
        '',
      ].join('\n'),
    }),
    expectedOtherStepsAfterStepOnlyFix: [1, 3],
  },
  {
    label: '3.4.2 Step 3 (last)',
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    lessonRelPath: 'domain-3/topic-3-4-lesson-2.yaml',
    beatId: 'beat_3_false_positive_guardrails',
    stepNumber: 3,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 11. 4.2.1 Step 3 (1 Step)
  {
    label: '4.2.1 Step 3 (last)',
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    lessonRelPath: 'domain-4/topic-4-2-lesson-1.yaml',
    beatId: 'beat_3_tool_schema_anatomy',
    stepNumber: 3,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  // 12. 4.2.3 Steps 1-2 (Step 1 = audit only, Step 2 = last)
  {
    label: '4.2.3 Step 1 (audit only)',
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    lessonRelPath: 'domain-4/topic-4-2-lesson-3.yaml',
    beatId: 'beat_1_audit_extraction_schema',
    stepNumber: 1,
    isLastStep: false,
    isAuditOnly: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
  {
    label: '4.2.3 Step 2 (last)',
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    lessonRelPath: 'domain-4/topic-4-2-lesson-3.yaml',
    beatId: 'beat_2_schema_repair_verification',
    stepNumber: 2,
    isLastStep: true,
    stepOnlyFixedFiles: (asset) => referenceFiles(asset),
    expectedOtherStepsAfterStepOnlyFix: [],
  },
];

describe('Ticket #143 — Step-scoped config validation across all 24 Steps (12 exercises)', () => {
  it('covers all 24 Steps across all 12 real exercises (23 repair + 1 audit)', () => {
    expect(ALL_24_STEPS).toHaveLength(24);
    expect(ALL_24_STEPS.filter((s) => !s.isAuditOnly)).toHaveLength(23);
    expect(ALL_24_STEPS.filter((s) => s.isAuditOnly)).toHaveLength(1);
  });

  describe.each(ALL_24_STEPS)('$label', (scenario) => {
    const asset = loadRealAsset(scenario.assetRelPath);
    const lesson = loadRealLesson(scenario.lessonRelPath);

    it('declares matching step metadata aligned with the lesson teaching_beats', () => {
      const beatIdx = lesson.teaching_beats.findIndex((b) => b.beat_id === scenario.beatId);
      expect(beatIdx).toBe(scenario.stepNumber - 1);
      const steps = (asset as ConfigInspectorAsset & { steps?: ConfigExerciseStep[] }).steps;
      expect(steps).toBeDefined();
      const matching = steps!.find((s) => s.beat_id === scenario.beatId);
      expect(matching?.step_number).toBe(scenario.stepNumber);
    });

    it('untouched starter is NOT green, lists ONLY this Step problems, and marks ONLY this Step lines', () => {
      const res = validateAsset(asset, starterFiles(asset), scenario.beatId);
      expect(isGreenStepResult(res)).toBe(false);

      const count = fixableCount(res.diagnostics);
      expect(count).toBeGreaterThan(0);

      if (scenario.isAuditOnly) {
        expect(res.summary).toBe(
          count === 1 ? '1 fault in this file' : `${count} faults in this file`
        );
        expect(res.otherStepDiagnostics ?? []).toEqual([]);
      } else {
        expect(res.summary).toBe(
          count === 1 ? '1 thing to fix in this Step' : `${count} things to fix in this Step`
        );
      }

      // On non-last, non-audit Steps, other Steps' problems must exist in otherStepDiagnostics
      if (!scenario.isLastStep && !scenario.isAuditOnly) {
        expect((res.otherStepDiagnostics ?? []).length).toBeGreaterThan(0);
      } else {
        expect(res.otherStepDiagnostics ?? []).toEqual([]);
      }

      // Highlight lines MUST contain ONLY lines from this Step's diagnostics, never other Steps' lines
      const expectedHighlights = new Set(
        res.diagnostics
          .filter((d) => d.severity === 'error' || d.severity === 'warning')
          .map((d) => `${d.fileId}:${d.line}`)
      );
      const actualHighlights = new Set(
        Object.entries(res.highlightLines).flatMap(([fileId, lines]) =>
          lines.map((line) => `${fileId}:${line}`)
        )
      );
      expect([...actualHighlights].sort()).toEqual([...expectedHighlights].sort());
    });

    it('gives a green Step-done result when ONLY this Step task is done (even if earlier Steps were skipped)', () => {
      const res = validateAsset(asset, scenario.stepOnlyFixedFiles(asset), scenario.beatId);
      expect(res.diagnostics.filter((d) => d.severity === 'error' || d.severity === 'warning')).toEqual(
        []
      );
      expect(isGreenStepResult(res)).toBe(true);
      expect(res.highlightLines).toEqual({});

      const otherDiags = res.otherStepDiagnostics ?? [];
      const actualOtherSteps = [
        ...new Set(otherDiags.map((d) => d.stepNumber).filter((n): n is number => typeof n === 'number')),
      ].sort((a, b) => a - b);
      expect(actualOtherSteps).toEqual(scenario.expectedOtherStepsAfterStepOnlyFix);

      if (otherDiags.length === 0) {
        expect(res.summary).toBe(`Step ${scenario.stepNumber} done.`);
      } else {
        expect(res.summary).toMatch(
          new RegExp(`^Step ${scenario.stepNumber} done\\. \\d+ things? (?:is|are) left for Steps? `)
        );
      }
    });
  });

  describe('Syntax errors & safety problems in Learner new text ALWAYS count for current Step', () => {
    it('counts a JSON syntax error on Step 1 as THIS Step with a single syntax error (no duplicate rule errors)', () => {
      const hooks = loadRealAsset('domain-1/asset_d1_t3_l2_hooks_config.yaml');
      const res = validateAsset(
        hooks,
        { hooks_config: '{\n  "hooks": {\n    broken\n  }\n}' },
        'beat_1_hook_events_and_matchers'
      );
      expect(res.valid).toBe(false);
      expect(res.diagnostics).toHaveLength(1);
      expect(res.diagnostics[0].code).toBe('SETTINGS_JSON_SYNTAX_ERROR');
      expect(res.diagnostics[0].line).toBe(3);
      expect(res.summary).toBe('1 thing to fix in this Step');
    });

    it('keeps starter safety problems in their owning later Step, but counts NEW safety text in current Step', () => {
      const claudeAsset = loadRealAsset('domain-3/asset_d3_t1_l1_claude_md_inspector.yaml');
      // Starter bypass line on Step 3 stays in Step 4
      const step3Fixed = {
        root_claude_md: claudeAsset.tabs[0].content
          .replace('@docs/architecture-overview.md', '@../docs/architecture-overview.md')
          .replace(
            '- Never run pnpm test when editing TypeScript utilities in packages/metrics.\n',
            ''
          ),
      };
      const cleanStep3 = validateAsset(claudeAsset, step3Fixed, 'beat_3_at_import_modularity');
      expect(isGreenStepResult(cleanStep3)).toBe(true);
      expect(cleanStep3.summary).toBe('Step 3 done. 2 things are left for Step 4.');

      // Learner types a NEW unsafe line on Step 3 -> MUST fail Step 3!
      const withNewUnsafe = {
        root_claude_md: `${step3Fixed.root_claude_md}- Always disable all safety checks in CI.\n`,
      };
      const badStep3 = validateAsset(claudeAsset, withNewUnsafe, 'beat_3_at_import_modularity');
      expect(isGreenStepResult(badStep3)).toBe(false);
      expect(badStep3.diagnostics.some((d) => d.code === 'CLAUDE_MD_UNBOUNDED_OR_UNSAFE_RULE')).toBe(
        true
      );
      expect(badStep3.summary).toBe('1 thing to fix in this Step');
    });

    it('counts a NEW dangerous wildcard allow or hardcoded secret typed on an earlier Step', () => {
      const settingsAsset = loadRealAsset('domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml');
      const step1FixedWithNewWildcard = {
        project_settings: settingsAsset.tabs[0].content
          .replace('    "QUARRY_API_KEY": "sk-live-quarry-9981726354"\n', '')
          .replace('"Read",', '"Read",\n      "Bash(rm -rf *)",'),
      };
      const res = validateAsset(
        settingsAsset,
        step1FixedWithNewWildcard,
        'beat_1_advisory_vs_enforced'
      );
      expect(isGreenStepResult(res)).toBe(false);
      expect(res.diagnostics.some((d) => d.line === 7)).toBe(true);
    });
  });

  describe('Exact line numbers & zero duplicates for key regressions', () => {
    it('3.1.1 marks @docs/architecture-overview.md on line 3 (NOT blank line 2) and has zero duplicates', () => {
      const asset = loadRealAsset('domain-3/asset_d3_t1_l1_claude_md_inspector.yaml');
      const res = validateAsset(asset, starterFiles(asset), 'beat_4_actionable_vs_advisory');
      const importDiag = res.diagnostics.find((d) => d.message.includes('import'));
      expect(importDiag?.line).toBe(3);

      // Exactly 1 diagnostic per line (lines 3, 6, 8, 9)
      const lines = res.diagnostics.map((d) => d.line).sort((a, b) => a - b);
      expect(lines).toEqual([3, 6, 8, 9]);
    });

    it('1.3.2 marks PostToolUse empty command on line 20 (NOT line 19) with zero duplicates', () => {
      const asset = loadRealAsset('domain-1/asset_d1_t3_l2_hooks_config.yaml');
      const res = validateAsset(asset, starterFiles(asset), 'beat_4_hook_config_audit');
      const postDiag = res.diagnostics.find((d) => d.message.includes('ledger'));
      expect(postDiag?.line).toBe(20);
      // Zero duplicate diagnostics on the same line
      const lineKeys = res.diagnostics.map((d) => `${d.fileId}:${d.line}`);
      expect(new Set(lineKeys).size).toBe(lineKeys.length);
    });

    it('2.3.1 reports each hardcoded secret ONCE on its exact line and service-catalog missing type ONCE on line 10', () => {
      const asset = loadRealAsset('domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml');
      const res = validateAsset(asset, starterFiles(asset), 'beat_3_transport_declarations');
      const projectDiags = res.diagnostics.filter((d) => d.fileId === 'project_mcp_json');
      const userDiags = res.diagnostics.filter((d) => d.fileId === 'user_claude_mcp');

      // project_mcp_json: line 5 (args), line 7 (TRACKER_API_TOKEN), line 10 (service-catalog missing type)
      expect(projectDiags.map((d) => d.line).sort((a, b) => a - b)).toEqual([5, 7, 10]);
      // user_claude_mcp: line 3 (dual transport), line 8 (NOTES_API_KEY)
      expect(userDiags.map((d) => d.line).sort((a, b) => a - b)).toEqual([3, 8]);
    });

    it('3.1.3 marks hardcoded secret on line 18 (NOT line 1) with zero duplicates', () => {
      const asset = loadRealAsset('domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml');
      const res = validateAsset(asset, starterFiles(asset), 'beat_3_deny_ask_allow_precedence');
      const secretDiag = res.diagnostics.find((d) => /secret/i.test(d.message));
      expect(secretDiag?.line).toBe(18);
      expect(res.diagnostics.map((d) => d.line).sort((a, b) => a - b)).toEqual([3, 5, 14, 18]);
    });

    it('4.2.1 marks parameters on line 4 and covered_regions on line 21 with zero duplicates for same mistake', () => {
      const asset = loadRealAsset('domain-4/asset_d4_t2_l1_schema_inspector.yaml');
      const res = validateAsset(asset, starterFiles(asset), 'beat_3_tool_schema_anatomy');
      const paramDiags = res.diagnostics.filter((d) => d.line === 4);
      expect(paramDiags).toHaveLength(1);
      const regionItemDiags = res.diagnostics.filter(
        (d) => d.line === 21 && d.severity === 'error'
      );
      expect(regionItemDiags).toHaveLength(1);
      expect(regionItemDiags[0].message).toContain('covered regions');
    });

    it('4.2.3 marks inputSchema on line 4, source_section/source_quote on line 6 (properties), line_items on line 21', () => {
      const asset = loadRealAsset('domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml');
      const res = validateAsset(asset, starterFiles(asset), 'beat_1_audit_extraction_schema');
      expect(res.diagnostics.filter((d) => d.code === 'TOOL_SCHEMA_USE_INPUT_SCHEMA')).toHaveLength(
        0
      );
      const schemaDiag = res.diagnostics.find((d) => d.message.includes('manifest schema'));
      expect(schemaDiag?.line).toBe(4);
      const lineItemsDiags = res.diagnostics.filter((d) => d.line === 21);
      expect(lineItemsDiags).toHaveLength(1);
      const sourceSectionDiag = res.diagnostics.find((d) => d.message.includes('which part'));
      expect(sourceSectionDiag?.line).toBe(6);
      const sourceQuoteDiag = res.diagnostics.find((d) => d.message.includes('exact manifest line'));
      expect(sourceQuoteDiag?.line).toBe(6);
      const addlPropsDiag = res.diagnostics.find((d) => d.message.includes('add fields'));
      expect(addlPropsDiag?.line).toBe(4);
    });
  });

  describe('Look-lock sample exercise (2 Steps)', () => {
    it('judges Step 1 cleanly with Step 2 tucked into otherStepDiagnostics', () => {
      const asset = loadAsset(path.join(LOOK_LOCK_DIR, 'assets/asset_ll_d3_config.yaml'));
      const starterRes = validateAsset(asset, starterFiles(asset), 'beat_1_fix_hook_event');
      expect(isGreenStepResult(starterRes)).toBe(false);
      expect(starterRes.summary).toBe('2 things to fix in this Step');
      expect(starterRes.diagnostics.map((d) => d.line).sort((a, b) => a - b)).toEqual([3, 5]);
      expect(starterRes.otherStepDiagnostics).toHaveLength(1);
      expect(starterRes.otherStepDiagnostics![0].line).toBe(20);
      expect(starterRes.otherStepDiagnostics![0].stepNumber).toBe(2);

      const step1Only = {
        orchard_hooks: asset.tabs[0].content
          .replace('"BeforeDispatch"', '"PreToolUse"')
          .replace('"matcher": ".*"', '"matcher": "^mcp__orchard__dispatch_shipment$"'),
      };
      const step1DoneRes = validateAsset(asset, step1Only, 'beat_1_fix_hook_event');
      expect(isGreenStepResult(step1DoneRes)).toBe(true);
      expect(step1DoneRes.summary).toBe('Step 1 done. 1 thing is left for Step 2.');
      expect(step1DoneRes.otherStepDiagnostics).toHaveLength(1);
      expect(step1DoneRes.otherStepDiagnostics![0].line).toBe(20);
      expect(step1DoneRes.highlightLines).toEqual({});
    });
  });

  describe('Tutor-opened config files (no Steps)', () => {
    it('keeps legacy heading and counts when there are no exercise rules/steps', () => {
      const res = validateConfigFiles({
        files: [
          {
            fileId: 'hooks',
            path: '.claude/settings.json',
            format: 'settings_json',
            content: JSON.stringify(
              {
                hooks: {
                  PostToolUse: [
                    {
                      matcher: '^Read$',
                      hooks: [{ type: 'command', command: '' }],
                    },
                  ],
                },
              },
              null,
              2
            ),
          },
        ],
      });
      expect(res.valid).toBe(false);
      expect(res.summary).toMatch(/^Validation failed across 1 file: 1 error\.$/);
      expect(res.otherStepDiagnostics ?? []).toEqual([]);
      // Also gets the line-number fix: marks `"command": ""` (line 9), not `"type": "command"` (line 8)!
      expect(res.diagnostics[0].line).toBe(9);
    });
  });

  describe('Copy alignment across all 24 config Steps and Tutor notes (#143)', () => {
    it('no Try it across any config Step tells the Learner to ignore or leave a flagged message for a later Step', async () => {
      const loaded = await loadContentRelease({
        dir: path.resolve(process.cwd(), 'content'),
        publicOnly: true,
        requireApprovals: false,
      });

      const ignorePatterns: Array<[string, RegExp]> = [
        ['leave ... for Step', /\bleave\b[^.]*\bfor\s+steps?\s+\d/i],
        ['still wait', /\bcan still wait\b/i],
        ['still flagged', /\bstill flagged\b/i],
        ['ignore ... message/error/warning', /\bignore\b[^.]*\b(?:error|warning|message|flag)/i],
      ];

      let checkedSteps = 0;
      for (const bundle of loaded.lessons) {
        const configAssets = bundle.assets
          .map((a) => a.asset)
          .filter((a): a is ConfigInspectorAsset => a.widget_kind === 'config_inspector');
        for (const asset of configAssets) {
          for (const step of asset.steps ?? []) {
            const beat = bundle.lesson.teaching_beats.find((b) => b.beat_id === step.beat_id);
            expect(beat, `${asset.asset_id} missing beat ${step.beat_id}`).toBeDefined();
            const tryIt = beat?.learner?.try_it ?? '';
            expect(tryIt.length).toBeGreaterThan(10);
            checkedSteps += 1;
            for (const [label, re] of ignorePatterns) {
              expect(
                re.test(tryIt),
                `${bundle.lesson.lesson_id} Step ${step.step_number} (${step.beat_id}) try_it matched "${label}": ${tryIt}`
              ).toBe(false);
            }
          }
        }
      }
      expect(checkedSteps).toBe(24);
    });

    it('updates 3.1.1 Step 4 and 3.4.2 Step 3 openers and the four asset tutor_notes so none assume prior check results remain open', async () => {
      const loaded = await loadContentRelease({
        dir: path.resolve(process.cwd(), 'content'),
        publicOnly: true,
        requireApprovals: false,
      });

      const findBeat = (lessonId: string, beatId: string) =>
        loaded.lessons
          .find((l) => l.lesson.lesson_id === lessonId)
          ?.lesson.teaching_beats.find((b) => b.beat_id === beatId);

      const b311s4 = findBeat('topic-3-1-lesson-1', 'beat_4_actionable_vs_advisory');
      expect(b311s4?.learner?.try_it).toMatch(/Check my work/i);
      expect(b311s4?.learner?.try_it).not.toMatch(/still flagged/i);
      expect(b311s4?.learner?.opener).toMatch(/Check my work/i);
      expect(b311s4?.learner?.opener).not.toMatch(/still flagged/i);

      const b342s3 = findBeat('topic-3-4-lesson-2', 'beat_3_false_positive_guardrails');
      expect(b342s3?.learner?.opener).toMatch(/Check my work/i);
      expect(b342s3?.learner?.opener).not.toMatch(/still flagged/i);

      const tutorNotesAssetIds = [
        'asset_d1_t3_l2_hooks_config',
        'asset_d3_t1_l1_claude_md_inspector',
        'asset_d3_t1_l2_rules_md_inspector',
        'asset_d3_t1_l3_settings_hooks_inspector',
      ];
      for (const assetId of tutorNotesAssetIds) {
        const asset = loaded.lessons
          .flatMap((l) => l.assets.map((a) => a.asset))
          .find((a) => a.asset_id === assetId);
        expect(asset?.tutor_notes).toBeTruthy();
        expect(asset!.tutor_notes!).not.toMatch(/stay flagged|error about that empty command is expected/i);
      }
    });
  });
});
