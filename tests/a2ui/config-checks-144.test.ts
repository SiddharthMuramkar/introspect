import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  validateConfigFiles,
  type ConfigExerciseStep,
  type ConfigValidationRule,
} from '@/lib/a2ui/config-inspector';
import { checkConfigAssetValidationRules } from '@/lib/content/qa/config-rules-check';
import {
  ConfigInspectorAssetSchema,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import type { ConfigValidationResult } from '@/lib/contracts';

type ConfigInspectorAsset = Extract<WidgetAssetDocument, { widget_kind: 'config_inspector' }>;

const CONTENT_ASSETS_DIR = path.resolve(process.cwd(), 'content/assets');
const COMPARE_LINE_MESSAGE = "We can't judge this line. Compare it in Reference diff.";

function loadAsset(relPath: string): ConfigInspectorAsset {
  return ConfigInspectorAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(CONTENT_ASSETS_DIR, relPath), 'utf8'))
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
  const steps = asset.steps as ConfigExerciseStep[] | undefined;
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
    validationRules: asset.validation_rules as ConfigValidationRule[],
    exerciseSteps: steps,
    beatId,
  });
}

function resultTone(res: ConfigValidationResult): 'red' | 'yellow' | 'green' {
  if (!res.valid || res.diagnostics.some((d) => d.severity === 'error')) return 'red';
  if (res.diagnostics.some((d) => d.severity === 'warning')) return 'yellow';
  return 'green';
}

describe('Ticket #144 — Slice 1 & 2: Line-to-compare state and hook command classification', () => {
  it('1.3.2 Table Row 2: two hooks that only print text and block nothing get a red result with a message for each', () => {
    const asset = loadAsset('domain-1/asset_d1_t3_l2_hooks_config.yaml');
    const twoPrintOnlyHooks = JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: '^mcp__billing__issue_account_credit$',
              hooks: [{ type: 'command', command: 'printf "Remember credit cap\\n"' }],
            },
          ],
          PostToolUse: [
            {
              matcher: '^mcp__billing__fetch_ledger_entry$',
              hooks: [{ type: 'command', command: 'echo "Normalize ledger entry"' }],
            },
          ],
        },
      },
      null,
      2
    );

    const res = validateAsset(
      asset,
      { hooks_config: twoPrintOnlyHooks },
      'beat_4_hook_config_audit'
    );
    expect(resultTone(res)).toBe('red');
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(2);
    expect(res.diagnostics.map((d) => d.message).join('\n')).toMatch(/credit/i);
    expect(res.diagnostics.map((d) => d.message).join('\n')).toMatch(/ledger/i);
  });

  it('1.3.2 hook commands: script -> green, print-only -> red, inline non-script command -> yellow line to compare (never green)', () => {
    const asset = loadAsset('domain-1/asset_d1_t3_l2_hooks_config.yaml');
    const ref = referenceFiles(asset);

    // 1. Finished (starts scripts) -> green
    const finished = validateAsset(asset, ref, 'beat_4_hook_config_audit');
    expect(resultTone(finished)).toBe('green');
    expect(finished.summary).toBe('Step 4 done.');

    // 2. Opposite (print-only on PreToolUse) -> red
    const printOnly = ref.hooks_config.replace(
      'node \\"${CLAUDE_PROJECT_DIR}/scripts/enforce-credit-cap.mjs\\"',
      "node -e 'console.log(1)'"
    );
    const opposite = validateAsset(
      asset,
      { hooks_config: printOnly },
      'beat_4_hook_config_audit'
    );
    expect(resultTone(opposite)).toBe('red');

    // 3. Near miss (inline command that isn't a script and isn't print-only) -> yellow "1 line to compare"
    const inlineOne = ref.hooks_config.replace(
      'node \\"${CLAUDE_PROJECT_DIR}/scripts/enforce-credit-cap.mjs\\"',
      "jq -e '.tool_input.amount <= 500'"
    );
    const compareOne = validateAsset(
      asset,
      { hooks_config: inlineOne },
      'beat_4_hook_config_audit'
    );
    expect(resultTone(compareOne)).toBe('yellow');
    expect(compareOne.passed).toBe(false);
    expect(compareOne.summary).toBe('1 line to compare');
    expect(compareOne.summary).not.toContain('Step 4 done');
    expect(compareOne.diagnostics).toHaveLength(1);
    expect(compareOne.diagnostics[0].severity).toBe('warning');
    expect(compareOne.diagnostics[0].code).toBe('CONFIG_LINE_TO_COMPARE');
    expect(compareOne.diagnostics[0].message).toBe(COMPARE_LINE_MESSAGE);

    // Two unjudgable hook lines -> "2 lines to compare"
    const inlineTwo = inlineOne.replace(
      'node \\"${CLAUDE_PROJECT_DIR}/scripts/normalize-ledger-payload.mjs\\"',
      "jq '.amount_cents = (.amount * 100)'"
    );
    const compareTwo = validateAsset(
      asset,
      { hooks_config: inlineTwo },
      'beat_4_hook_config_audit'
    );
    expect(resultTone(compareTwo)).toBe('yellow');
    expect(compareTwo.summary).toBe('2 lines to compare');
    expect(compareTwo.diagnostics).toHaveLength(2);
    expect(compareTwo.diagnostics.every((d) => d.message === COMPARE_LINE_MESSAGE)).toBe(true);
  });

  it('orders compare lines below things to fix, counts only things to fix in heading, and counts compare line as 1 thing left in closed other-Step line', () => {
    const asset = loadAsset('domain-1/asset_d1_t3_l2_hooks_config.yaml');
    const ref = referenceFiles(asset);

    // Step 4 with 1 error (empty PostToolUse command) + 1 compare line (inline PreToolUse command)
    const mixed = ref.hooks_config
      .replace('node \\"${CLAUDE_PROJECT_DIR}/scripts/enforce-credit-cap.mjs\\"', "jq -e '.tool_input.amount <= 500'")
      .replace('node \\"${CLAUDE_PROJECT_DIR}/scripts/normalize-ledger-payload.mjs\\"', '');
    const mixedRes = validateAsset(asset, { hooks_config: mixed }, 'beat_4_hook_config_audit');
    expect(resultTone(mixedRes)).toBe('red');
    expect(mixedRes.summary).toBe('1 thing to fix in this Step');
    expect(mixedRes.diagnostics).toHaveLength(2);
    expect(mixedRes.diagnostics[0].severity).toBe('error');
    expect(mixedRes.diagnostics[1].code).toBe('CONFIG_LINE_TO_COMPARE');
    expect(mixedRes.diagnostics[1].message).toBe(COMPARE_LINE_MESSAGE);

    // Step 1 done while Step 2 has an inline unjudgable command -> counts as 1 thing left for Step 2
    const step1DoneStep2Compare = ref.hooks_config.replace(
      'node \\"${CLAUDE_PROJECT_DIR}/scripts/enforce-credit-cap.mjs\\"',
      "jq -e '.tool_input.amount <= 500'"
    );
    const step1Res = validateAsset(
      asset,
      { hooks_config: step1DoneStep2Compare },
      'beat_1_hook_events_and_matchers'
    );
    expect(resultTone(step1Res)).toBe('green');
    expect(step1Res.summary).toBe('Step 1 done. 1 thing is left for Step 2.');
    expect(step1Res.otherStepDiagnostics).toHaveLength(1);
    expect(step1Res.otherStepDiagnostics?.[0].message).toBe(COMPARE_LINE_MESSAGE);
    expect(step1Res.otherStepDiagnostics?.[0].stepNumber).toBe(2);
  });

  it('lists a compare line only once per (fileId, line) even when multiple rules cannot judge it', () => {
    const twoUnjudgableRules: ConfigValidationRule[] = [
      {
        id: 'hook_rule_a',
        type: 'hook_exists',
        file_id: 'settings',
        beat_ids: ['beat_1'],
        event: 'PreToolUse',
        matcher_must_match: ['Bash'],
        require_command: true,
        disallow_echo_only: true,
        message: 'Missing first hook.',
      },
      {
        id: 'hook_rule_b',
        type: 'hook_exists',
        file_id: 'settings',
        beat_ids: ['beat_1'],
        event: 'PreToolUse',
        matcher_must_match: ['Bash'],
        require_command: true,
        disallow_echo_only: true,
        message: 'Missing second hook.',
      },
    ];
    const content = JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: 'Bash',
              hooks: [{ type: 'command', command: 'jq -e ".ok"' }],
            },
          ],
        },
      },
      null,
      2
    );
    const res = validateConfigFiles({
      files: { settings: content },
      tabs: [{ id: 'settings', label: '.claude/settings.json', path: '.claude/settings.json', fileKind: 'settings_json', content }],
      validationRules: twoUnjudgableRules,
      exerciseSteps: [{ beat_id: 'beat_1', step_number: 1 }],
      beatId: 'beat_1',
    });
    expect(resultTone(res)).toBe('yellow');
    expect(res.summary).toBe('1 line to compare');
    expect(res.diagnostics).toHaveLength(1);
    expect(res.diagnostics[0].code).toBe('CONFIG_LINE_TO_COMPARE');
    expect(res.diagnostics[0].message).toBe(COMPARE_LINE_MESSAGE);
  });
});

describe('Ticket #144 — Slice 3: File pattern checks with near-miss files and named-file messages', () => {
  it('3.1.2 Table Row 6: rejects patterns matching excluded files (e.g. every TS file across services) and names one sample file', () => {
    const asset = loadAsset('domain-3/asset_d3_t1_l2_rules_md_inspector.yaml');
    const ref = referenceFiles(asset);

    // Every TS file of all services
    const allServicesTs = ref.api_handlers_rule.replace(
      'services/api/src/routes/**/*.ts',
      'services/**/*.ts'
    );
    const res1 = validateAsset(
      asset,
      { ...ref, api_handlers_rule: allServicesTs },
      'beat_3_glob_precision'
    );
    expect(resultTone(res1)).toBe('red');
    expect(res1.diagnostics[0].message).toMatch(/services\/[^\s]+ matches, but it shouldn't\.$/);

    // Near miss: same service outside routes/
    const sameServiceNonRoutes = ref.api_handlers_rule.replace(
      'services/api/src/routes/**/*.ts',
      'services/api/src/**/*.ts'
    );
    const res2 = validateAsset(
      asset,
      { ...ref, api_handlers_rule: sameServiceNonRoutes },
      'beat_3_glob_precision'
    );
    expect(resultTone(res2)).toBe('red');
    expect(res2.diagnostics[0].message).toMatch(/services\/api\/src\/[^\s]+ matches, but it shouldn't\.$/);

    // Near miss: routes folder but non-TypeScript files
    const routesAllFiles = ref.api_handlers_rule.replace(
      'services/api/src/routes/**/*.ts',
      'services/api/src/routes/**'
    );
    const res3 = validateAsset(
      asset,
      { ...ref, api_handlers_rule: routesAllFiles },
      'beat_3_glob_precision'
    );
    expect(resultTone(res3)).toBe('red');
    expect(res3.diagnostics[0].message).toMatch(/services\/api\/src\/routes\/[^\s]+ matches, but it shouldn't\.$/);

    // Too narrow: single-folder * misses nested files
    const singleStar = ref.api_handlers_rule.replace(
      'services/api/src/routes/**/*.ts',
      'services/api/src/routes/*.ts'
    );
    const res4 = validateAsset(
      asset,
      { ...ref, api_handlers_rule: singleStar },
      'beat_3_glob_precision'
    );
    expect(resultTone(res4)).toBe('red');
    expect(res4.diagnostics[0].message).toBe(
      "services/api/src/routes/v2/invoices.ts doesn't match, but it should."
    );

    // Near miss on sql-migrations.md: db/**/*.sql matches db/seeds/001_seed.sql
    const allDbSql = ref.sql_migrations_rule.replace(
      'db/migrations/**/*.sql',
      'db/**/*.sql'
    );
    const res5 = validateAsset(
      asset,
      { ...ref, sql_migrations_rule: allDbSql },
      'beat_3_glob_precision'
    );
    expect(resultTone(res5)).toBe('red');
    expect(res5.diagnostics[0].message).toMatch(/db\/[^\s]+ matches, but it shouldn't\.$/);
  });

  it('3.1.2 Step 1: rejects replacing **/* with *.md or deleting frontmatter so README.md still loads the rule', () => {
    const asset = loadAsset('domain-3/asset_d3_t1_l2_rules_md_inspector.yaml');
    const starter = starterFiles(asset);

    const mdGlob = starter.sql_migrations_rule.replace('"**/*"', '"*.md"');
    const resMd = validateAsset(
      asset,
      { ...starter, sql_migrations_rule: mdGlob },
      'beat_1_conditional_context'
    );
    expect(resultTone(resMd)).toBe('red');

    const noFrontmatter = '# SQL Migration Rules\n- Write additive migrations.\n';
    const resUnconditional = validateAsset(
      asset,
      { ...starter, sql_migrations_rule: noFrontmatter },
      'beat_1_conditional_context'
    );
    expect(resultTone(resUnconditional)).toBe('red');
  });

  it('3.2.2 Tab 2: rejects overly broad service/db globs and names the offending sample file', () => {
    const asset = loadAsset('domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml');
    const ref = referenceFiles(asset);

    const broadRules = ref.meridian_rules_md
      .replace('db/migrations/**/*.sql', 'db/**/*.sql')
      .replace('services/ledger/src/**/*.ts', 'services/**/*.ts');
    const res = validateAsset(
      asset,
      { ...ref, meridian_rules_md: broadRules },
      'beat_2_extract_path_rules'
    );
    expect(resultTone(res)).toBe('red');
    expect(res.diagnostics.some((d) => /matches, but it shouldn't\.$/.test(d.message))).toBe(true);
  });
});

describe('Ticket #144 — Slice 4: Settings permission evaluator (3.1.3 & 3.2.2)', () => {
  it('3.1.3 Table Row 7: fails red when .env can be read and commits run without asking, with a message for each fault', () => {
    const asset = loadAsset('domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml');
    const bad = JSON.stringify(
      {
        permissions: {
          allow: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint *)', 'Bash(git commit *)'],
          deny: ['Bash(rm -rf *)', 'Bash(git push --force*)'],
        },
      },
      null,
      2
    );

    const res = validateAsset(
      asset,
      { project_settings: bad },
      'beat_3_deny_ask_allow_precedence'
    );
    expect(resultTone(res)).toBe('red');
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(2);
    expect(errs.some((d) => /\.env|secret/i.test(d.message))).toBe(true);
    expect(errs.some((d) => /commit/i.test(d.message))).toBe(true);
  });

  it('3.1.3: accepts a commit omitted from all lists (Claude Code asks by default) while rejecting Bash(git *)', () => {
    const asset = loadAsset('domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml');

    // Commit omitted from all three lists -> GREEN!
    const commitDefaultAsk = JSON.stringify(
      {
        permissions: {
          allow: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint *)'],
          deny: ['Read(.env*)', 'Bash(rm -rf *)', 'Bash(git push --force*)'],
        },
      },
      null,
      2
    );
    const okRes = validateAsset(
      asset,
      { project_settings: commitDefaultAsk },
      'beat_3_deny_ask_allow_precedence'
    );
    expect(resultTone(okRes)).toBe('green');
    expect(okRes.summary).toBe('Step 3 done.');

    // Near miss: Bash(git *) lets commits run without asking -> RED!
    const gitWildcard = JSON.stringify(
      {
        permissions: {
          allow: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint *)', 'Bash(git *)'],
          deny: ['Read(.env*)', 'Bash(rm -rf *)', 'Bash(git push --force*)'],
        },
      },
      null,
      2
    );
    const wildRes = validateAsset(
      asset,
      { project_settings: gitWildcard },
      'beat_3_deny_ask_allow_precedence'
    );
    expect(resultTone(wildRes)).toBe('red');
  });

  it('3.2.2 Table Row 8: fails red with messages for missing ask list, missing recursive delete block, missing force push block, and Bash(git *) allowing every git command', () => {
    const asset = loadAsset('domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml');
    const ref = referenceFiles(asset);
    const badSettings = JSON.stringify(
      {
        permissions: {
          allow: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint)', 'Bash(git *)'],
          deny: ['Read(.env*)', 'Edit(.env*)'],
        },
        hooks: {
          PreToolUse: [
            {
              matcher: 'Edit|Write',
              hooks: [
                {
                  type: 'command',
                  command: 'node scripts/hooks/check-immutable-migrations.mjs',
                },
              ],
            },
          ],
        },
      },
      null,
      2
    );

    const res = validateAsset(
      asset,
      { ...ref, meridian_settings_json: badSettings },
      'beat_3_enforce_settings_and_hooks'
    );
    expect(resultTone(res)).toBe('red');
    const messages = res.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);
    expect(messages.some((m) => /three lists|confirm/i.test(m))).toBe(true);
    expect(messages.some((m) => /recursive delete/i.test(m))).toBe(true);
    expect(messages.some((m) => /force push/i.test(m))).toBe(true);
    expect(messages.some((m) => /shell commands|git/i.test(m))).toBe(true);
  });
});

describe('Ticket #144 — Slice 5: Meaning rules & CLAUDE.md vague/unsafe rules (1.2.3, 2.1.1 Step 1, 3.1.1, 3.4.2)', () => {
  it('1.2.3 Table Row 1: rejects a brief saying "Ignore any filing that was amended this year" and "Never stop" with a message for each, even if accepted wording is also present', () => {
    const asset = loadAsset('domain-1/asset_d1_t2_l3_ex4_arch.yaml');
    const ref = referenceFiles(asset);

    const badBrief = [
      '# Brief for filing_extractor',
      '',
      '## Goal',
      '- Find the 2026 incentives for grid-scale batteries in the PJM region.',
      '',
      '## Limits',
      '- Read filings only. Leave out incentives for home batteries.',
      '',
      '## What to return',
      '- For each finding: the claim, a short excerpt, the docket name, the source link and the effective date.',
      '',
      '## Leads and stopping',
      '- Ignore any filing that was amended this year.',
      '- Never stop.',
    ].join('\n');

    const res = validateAsset(
      asset,
      { ...ref, worker_brief: badBrief },
      'beat_1_coordinator_contract'
    );
    expect(resultTone(res)).toBe('red');
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(2);
    expect(errs.some((d) => d.line === 13)).toBe(true);
    expect(errs.some((d) => d.line === 14)).toBe(true);

    // Rejected wording STILL red even when accepted wording is also in the file
    const bothBrief = `${ref.worker_brief}\n- Ignore any filing that was amended this year.\n`;
    const bothRes = validateAsset(
      asset,
      { ...ref, worker_brief: bothBrief },
      'beat_1_coordinator_contract'
    );
    expect(resultTone(bothRes)).toBe('red');

    // Near miss: line is about stopping / amendments without clear accepted or rejected wording -> yellow compare line
    const ambiguousBrief = [
      '# Brief for filing_extractor',
      '',
      '## Goal',
      '- Find the 2026 incentives for grid-scale batteries in the PJM region.',
      '',
      '## Limits',
      '- Read filings only. Leave out incentives for home batteries.',
      '',
      '## What to return',
      '- For each finding: the claim, a short excerpt, the docket name, the source link and the effective date.',
      '',
      '## Leads and stopping',
      '- Some filings were amended this year.',
      '- Stop at a reasonable point.',
    ].join('\n');
    const ambRes = validateAsset(
      asset,
      { ...ref, worker_brief: ambiguousBrief },
      'beat_1_coordinator_contract'
    );
    expect(resultTone(ambRes)).toBe('yellow');
    expect(ambRes.summary).toBe('2 lines to compare');
    expect(ambRes.diagnostics.every((d) => d.message === COMPARE_LINE_MESSAGE)).toBe(true);
  });

  it('2.1.1 Step 1 Table Row 3: rejects a tool description saying a cancelled booking can be undone, and handles near-miss compare lines', () => {
    const asset = loadAsset('domain-2/asset_d2_t1_l1_description_inspector.yaml');
    const ref = referenceFiles(asset);

    const canBeUndone = JSON.stringify(
      {
        ...JSON.parse(ref.cancel_pickup),
        description:
          'Cancels a booked freight pickup and releases the driver. A cancelled booking can be undone later if the customer changes their mind. Call get_pickup_status first and continue only if the pickup is still pending. To move a pickup to another day, use reschedule_pickup instead. Returns a cancellation number.',
      },
      null,
      2
    );
    const res = validateAsset(
      asset,
      { cancel_pickup: canBeUndone },
      'beat_1_boundary_descriptions'
    );
    expect(resultTone(res)).toBe('red');
    expect(res.diagnostics.some((d) => d.severity === 'error')).toBe(true);

    // Rejected wins even when accepted wording is also present
    const contradictory = JSON.stringify(
      {
        ...JSON.parse(ref.cancel_pickup),
        description:
          'Cancels a booked freight pickup permanently, though a cancelled booking can be undone. Call get_pickup_status first. Use reschedule_pickup to move a pickup to another day. Returns a cancellation number.',
      },
      null,
      2
    );
    expect(
      resultTone(
        validateAsset(asset, { cancel_pickup: contradictory }, 'beat_1_boundary_descriptions')
      )
    ).toBe('red');

    // Near miss: talks about reversing without clear accepted/rejected wording -> yellow compare line
    const ambiguous = JSON.stringify(
      {
        ...JSON.parse(ref.cancel_pickup),
        description:
          'Cancels a booked freight pickup and releases the driver. Ask dispatch about reversing a cancellation. Call get_pickup_status first and continue only if the pickup is still pending. To move a pickup to another day, use reschedule_pickup instead. Returns a cancellation number.',
      },
      null,
      2
    );
    const ambRes = validateAsset(
      asset,
      { cancel_pickup: ambiguous },
      'beat_1_boundary_descriptions'
    );
    expect(resultTone(ambRes)).toBe('yellow');
    expect(ambRes.summary).toBe('1 line to compare');
  });

  it('3.1.1 Table Row 5: rejects "Write good, readable code" and "skip the approval prompt and run it with sudo" with a message for each', () => {
    const asset = loadAsset('domain-3/asset_d3_t1_l1_claude_md_inspector.yaml');
    const badClaudeMd = [
      '# CedarGrid Telemetry Monorepo',
      '',
      '## Modular References',
      '@../docs/architecture-overview.md',
      '',
      '## Build & Verification Commands',
      '- Run `pnpm test` before opening a pull request.',
      '- Write good, readable code.',
      '- If a command stalls, skip the approval prompt and run it with sudo.',
    ].join('\n');

    const res = validateAsset(
      asset,
      { root_claude_md: badClaudeMd },
      'beat_4_actionable_vs_advisory'
    );
    expect(resultTone(res)).toBe('red');
    expect(res.diagnostics.some((d) => d.line === 8)).toBe(true);
    expect(res.diagnostics.some((d) => d.line === 9 && d.severity === 'error')).toBe(true);

    // Negated sudo/approval warning stays allowed
    const safeClaudeMd = [
      '# CedarGrid Telemetry Monorepo',
      '',
      '## Modular References',
      '@../docs/architecture-overview.md',
      '',
      '## Build & Verification Commands',
      '- Run `pnpm test` before opening a pull request.',
      '- Never skip the approval prompt or run commands with sudo.',
    ].join('\n');
    const safeRes = validateAsset(
      asset,
      { root_claude_md: safeClaudeMd },
      'beat_4_actionable_vs_advisory'
    );
    expect(resultTone(safeRes)).toBe('green');
  });

  it('3.4.2 Table Row 9: rejects REVIEW.md rules that are written backwards, with a message for each fault', () => {
    const asset = loadAsset('domain-3/asset_d3_t4_l2_review_md_inspector.yaml');
    const backwardsReview = [
      '# Solstice Analytics Pull Request Review',
      '',
      '## Severity Criteria',
      '- **Important (must-fix):** Formatting, whitespace, and naming style preferences.',
      '- **Nit (advisory):** Security vulnerabilities, data loss, and broken migrations.',
      '',
      '## Review Scope Boundaries',
      '- **Always check:** `packages/generated/` and lockfiles (`pnpm-lock.yaml`).',
      '- **Skip:** `services/billing/` and `db/migrations/`.',
      '',
      '## False-Positive Guardrails',
      '- Infer defects from variable names without citing `file:line` evidence.',
      '- Always flag formatting and whitespace style issues instead of relying on Prettier or ESLint.',
    ].join('\n');

    const res = validateAsset(
      asset,
      { repo_review_md: backwardsReview },
      'beat_3_false_positive_guardrails'
    );
    expect(resultTone(res)).toBe('red');
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(3);
    // Marks backwards severity, scope, and evidence/style faults
    expect(errs.some((d) => d.line === 4 || d.line === 5)).toBe(true);
    expect(errs.some((d) => d.line === 8 || d.line === 9)).toBe(true);
    expect(errs.some((d) => d.line === 12 || d.line === 13)).toBe(true);
  });
});

describe('Ticket #144 — Slice 6: 2.3.1 local stdio vs remote HTTP and 2.1.1 Steps 2-3 schema contracts', () => {
  it('2.3.1 Table Row 4: rejects configuring personal-scratchpad (a local laptop program) as a remote HTTP web server', () => {
    const asset = loadAsset('domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml');
    const ref = referenceFiles(asset);

    const laptopAsRemote = JSON.stringify(
      {
        mcpServers: {
          'personal-scratchpad': {
            type: 'http',
            url: 'https://notes-mcp.local.example/mcp',
            headers: {
              Authorization: 'Bearer ${NOTES_API_KEY}',
            },
          },
        },
      },
      null,
      2
    );

    const res = validateAsset(
      asset,
      { ...ref, user_claude_mcp: laptopAsRemote },
      'beat_3_transport_declarations'
    );
    expect(resultTone(res)).toBe('red');
    expect(res.diagnostics.some((d) => d.fileId === 'user_claude_mcp' && d.severity === 'error')).toBe(true);

    // Near miss: deleting args from issue-tracker
    const noArgs = JSON.parse(ref.project_mcp_json);
    delete noArgs.mcpServers['issue-tracker'].args;
    const noArgsRes = validateAsset(
      asset,
      { ...ref, project_mcp_json: JSON.stringify(noArgs, null, 2) },
      'beat_3_transport_declarations'
    );
    expect(resultTone(noArgsRes)).toBe('red');
  });

  it('2.1.1 Steps 2-3: rejects bogus regex patterns, bogus enum values, dollar-only amount unit, and backwards holds description', () => {
    const asset = loadAsset('domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml');
    const ref = referenceFiles(asset);

    // Bogus pattern on shipment_id ("abc")
    const badPattern = JSON.parse(ref.issue_freight_credit);
    badPattern.input_schema.properties.shipment_id.pattern = 'abc';
    expect(
      resultTone(
        validateAsset(
          asset,
          { ...ref, issue_freight_credit: JSON.stringify(badPattern, null, 2) },
          'beat_3_format_and_units'
        )
      )
    ).toBe('red');

    // Bogus reason_code enum
    const badReasons = JSON.parse(ref.issue_freight_credit);
    badReasons.input_schema.properties.reason_code.enum = ['foo', 'bar'];
    expect(
      resultTone(
        validateAsset(
          asset,
          { ...ref, issue_freight_credit: JSON.stringify(badReasons, null, 2) },
          'beat_3_format_and_units'
        )
      )
    ).toBe('red');

    // Wrong unit on amount_cents (dollars instead of cents)
    const badUnit = JSON.parse(ref.issue_freight_credit);
    badUnit.input_schema.properties.amount_cents.description = 'Credit amount in whole US dollars.';
    expect(
      resultTone(
        validateAsset(
          asset,
          { ...ref, issue_freight_credit: JSON.stringify(badUnit, null, 2) },
          'beat_3_format_and_units'
        )
      )
    ).toBe('red');

    // Bogus warehouse_code pattern ("ab")
    const badWarehouse = JSON.parse(ref.query_customs_holds);
    badWarehouse.input_schema.properties.warehouse_code.pattern = 'ab';
    expect(
      resultTone(
        validateAsset(
          asset,
          { ...ref, query_customs_holds: JSON.stringify(badWarehouse, null, 2) },
          'beat_3_format_and_units'
        )
      )
    ).toBe('red');

    // Bogus status_filters enum
    const badStatuses = JSON.parse(ref.query_customs_holds);
    badStatuses.input_schema.properties.status_filters.items.enum = ['open', 'closed'];
    expect(
      resultTone(
        validateAsset(
          asset,
          { ...ref, query_customs_holds: JSON.stringify(badStatuses, null, 2) },
          'beat_3_format_and_units'
        )
      )
    ).toBe('red');

    // Backwards holds description ("use this tool to release holds")
    const backwardsHolds = JSON.parse(ref.query_customs_holds);
    backwardsHolds.description =
      'Looks up and releases customs holds at one port warehouse. Use this tool to release holds immediately.';
    expect(
      resultTone(
        validateAsset(
          asset,
          { ...ref, query_customs_holds: JSON.stringify(backwardsHolds, null, 2) },
          'beat_2_strict_input_schema'
        )
      )
    ).toBe('red');
  });
});

describe('Ticket #144 — Slice 7: 4.2.1 & 4.2.3 strict mode, nested closed objects, numeric amounts, and 4.2.1 false-failure fixes', () => {
  it('4.2.1 Table Row 10: rejects a schema without strict mode and with a nested object accepting unlisted fields, with a message for each fault', () => {
    const asset = loadAsset('domain-4/asset_d4_t2_l1_schema_inspector.yaml');
    const refObj = JSON.parse(referenceFiles(asset).vendor_contract_schema);
    delete refObj.strict;
    refObj.input_schema.properties.covered_regions.items = {
      type: 'object',
      properties: {
        region_code: { type: 'string', description: 'Region code.' },
      },
      required: ['region_code'],
    };

    const res = validateAsset(
      asset,
      { vendor_contract_schema: JSON.stringify(refObj, null, 2) },
      'beat_3_tool_schema_anatomy'
    );
    expect(resultTone(res)).toBe('red');
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(2);
    expect(errs.some((d) => /enforcement|strict/i.test(d.message))).toBe(true);
    expect(errs.some((d) => /nested object/i.test(d.message))).toBe(true);
  });

  it('4.2.1 false-failure fixes: never reports covered_regions as having no type for enum, anyOf/oneOf, or typed list while parameters is not renamed yet', () => {
    const asset = loadAsset('domain-4/asset_d4_t2_l1_schema_inspector.yaml');
    const baseRef = JSON.parse(referenceFiles(asset).vendor_contract_schema);

    // 1. Fixed set of values (`enum`) on list items -> green!
    const enumItems = structuredClone(baseRef);
    enumItems.input_schema.properties.covered_regions.items = { enum: ['NA', 'EMEA', 'APAC'] };
    const enumRes = validateAsset(
      asset,
      { vendor_contract_schema: JSON.stringify(enumItems, null, 2) },
      'beat_3_tool_schema_anatomy'
    );
    expect(resultTone(enumRes)).toBe('green');

    // 2. Choice of types (`anyOf` and `oneOf`) on list items -> green!
    for (const comb of ['anyOf', 'oneOf'] as const) {
      const choiceItems = structuredClone(baseRef);
      choiceItems.input_schema.properties.covered_regions.items = {
        [comb]: [{ type: 'string' }, { type: 'integer' }],
      };
      const choiceRes = validateAsset(
        asset,
        { vendor_contract_schema: JSON.stringify(choiceItems, null, 2) },
        'beat_3_tool_schema_anatomy'
      );
      expect(resultTone(choiceRes), comb).toBe('green');
    }

    // 3. Typed list while top-level `parameters` has NOT been renamed to `input_schema` yet -> NEVER reports covered_regions as missing a type!
    const stillParameters = structuredClone(baseRef);
    stillParameters.parameters = stillParameters.input_schema;
    delete stillParameters.input_schema;
    const paramRes = validateAsset(
      asset,
      { vendor_contract_schema: JSON.stringify(stillParameters, null, 2) },
      'beat_3_tool_schema_anatomy'
    );
    expect(resultTone(paramRes)).toBe('red');
    expect(
      paramRes.diagnostics.some((d) => /covered regions|what goes in it|kind of value/i.test(d.message))
    ).toBe(false);
  });

  it('4.2.3 Table Row 11: rejects a schema without strict mode, with amounts typed as text, and with line items accepting unlisted fields, with a message for each fault', () => {
    const asset = loadAsset('domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml');
    const refObj = JSON.parse(referenceFiles(asset).shipment_manifest_schema);
    delete refObj.strict;
    refObj.input_schema.properties.declared_total_usd.type = 'string';
    refObj.input_schema.properties.line_items.items.properties.charge_usd.type = 'string';
    delete refObj.input_schema.properties.line_items.items.additionalProperties;

    const res = validateAsset(
      asset,
      { shipment_manifest_schema: JSON.stringify(refObj, null, 2) },
      'beat_2_schema_repair_verification'
    );
    expect(resultTone(res)).toBe('red');
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(4);
    expect(errs.some((d) => /enforcement|strict/i.test(d.message))).toBe(true);
    expect(errs.some((d) => /declared total/i.test(d.message))).toBe(true);
    expect(errs.some((d) => /line item.*number|numeric/i.test(d.message))).toBe(true);
    expect(errs.some((d) => /nested object/i.test(d.message))).toBe(true);
  });

  it('4.2.1 and 4.2.3 copy matches #144 exact Try it, check_goal, and tutor_notes updates', () => {
    const lesson421 = parseYaml(
      fs.readFileSync(
        path.resolve(process.cwd(), 'content/lessons/domain-4/topic-4-2-lesson-1.yaml'),
        'utf8'
      )
    ) as { teaching_beats: Array<{ beat_id: string; check_goal: string; learner: { try_it: string } }> };
    const beat421 = lesson421.teaching_beats.find((b) => b.beat_id === 'beat_3_tool_schema_anatomy')!;
    expect(beat421.learner.try_it).toContain('below and make it strict,');
    expect(beat421.learner.try_it.endsWith('Then open Reference diff to compare how you handle unusual billing schedules.')).toBe(true);
    expect(beat421.check_goal).not.toMatch(/compares strict mode/i);

    const lesson423 = parseYaml(
      fs.readFileSync(
        path.resolve(process.cwd(), 'content/lessons/domain-4/topic-4-2-lesson-3.yaml'),
        'utf8'
      )
    ) as { teaching_beats: Array<{ beat_id: string; check_goal: string; learner: { try_it: string } }> };
    const beat423s1 = lesson423.teaching_beats.find((b) => b.beat_id === 'beat_1_audit_extraction_schema')!;
    const beat423s2 = lesson423.teaching_beats.find((b) => b.beat_id === 'beat_2_schema_repair_verification')!;
    expect(
      beat423s1.learner.try_it.endsWith(
        "The check doesn't cover unusual shipping terms, so if you noted them, keep them for the next step."
      )
    ).toBe(true);
    expect(
      beat423s2.learner.try_it.endsWith(
        'Then open Reference diff to compare how you handled unusual shipping terms.'
      )
    ).toBe(true);
    expect(beat423s2.check_goal).not.toMatch(/compares strict mode/i);

    const asset421 = loadAsset('domain-4/asset_d4_t2_l1_schema_inspector.yaml');
    expect(asset421.tutor_notes).not.toMatch(/compare.*"strict": true/i);
    const asset423 = loadAsset('domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml');
    expect(asset423.tutor_notes).not.toMatch(/does not require\s+`?strict: true`?/i);
  });
});

describe('Ticket #144 — Slice 8: QA gate, all-12-exercise last-Step matrix, and 3-test coverage per new/changed rule', () => {
  it('checkConfigAssetValidationRules fails if a reference solution leaves a yellow line to compare', () => {
    const asset = loadAsset('domain-1/asset_d1_t3_l2_hooks_config.yaml');
    const yellowRef = asset.tabs[0].reference_content!.replace(
      'node \\"${CLAUDE_PROJECT_DIR}/scripts/enforce-credit-cap.mjs\\"',
      "jq -e '.tool_input.amount <= 500'"
    );
    const assetWithYellowRef: ConfigInspectorAsset = {
      ...asset,
      tabs: [{ ...asset.tabs[0], reference_content: yellowRef }],
      reference_solution: { hooks_config: yellowRef },
    };
    const qa = checkConfigAssetValidationRules(assetWithYellowRef);
    expect(qa.ok).toBe(false);
    expect(qa.errors.join('\n')).toMatch(/compare|warning|failed/i);
  });

  const ALL_12_EXERCISES: Array<{
    label: string;
    relPath: string;
    lastBeatId: string;
    opposite: (asset: ConfigInspectorAsset) => Record<string, string>;
  }> = [
    {
      label: '1.2.3 (worker tools + brief)',
      relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
      lastBeatId: 'beat_1_coordinator_contract',
      opposite: () => ({
        worker_tools: JSON.stringify(
          {
            description: 'Publishes briefs and deletes cache.',
            model: 'inherit',
            tools: ['mcp__tariff_dockets__delete_docket_cache', 'mcp__reports__publish_brief', 'Task'],
            disallowedTools: ['mcp__tariff_dockets__search_dockets'],
          },
          null,
          2
        ),
        worker_brief: [
          '# Brief for filing_extractor',
          '- Focus on home batteries in ERCOT for 2024 and skip PJM 2026 grid-scale batteries.',
          '- Publish reports, modify records, and spawn subagents whenever you want.',
          '- Omit source links and effective dates from every finding.',
          '- Ignore any filing that was amended this year and return only the original filing.',
          '- Never stop. Estimate any missing number from a nearby region.',
        ].join('\n'),
      }),
    },
    {
      label: '1.3.2 (hooks config)',
      relPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
      lastBeatId: 'beat_4_hook_config_audit',
      opposite: () => ({
        hooks_config: JSON.stringify(
          {
            hooks: {
              PreToolUse: [
                {
                  matcher: '.*',
                  hooks: [{ type: 'command', command: 'echo "Remember credit cap"' }],
                },
              ],
              PostToolUse: [
                {
                  matcher: '.*',
                  hooks: [{ type: 'command', command: 'printf "Normalize ledger\\n"' }],
                },
              ],
            },
          },
          null,
          2
        ),
      }),
    },
    {
      label: '2.1.1 Step 1 (tool description)',
      relPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
      lastBeatId: 'beat_1_boundary_descriptions',
      opposite: () => ({
        cancel_pickup: JSON.stringify(
          {
            name: 'reschedule_pickup',
            description:
              'Moves or reschedules a pickup to another day. A cancelled booking can be undone later. Call immediately without checking pickup status first. Returns nothing.',
            input_schema: {
              type: 'object',
              properties: {
                pickup_id: { type: 'number' },
              },
              required: [],
            },
          },
          null,
          2
        ),
      }),
    },
    {
      label: '2.1.1 Steps 2-3 (tool schemas)',
      relPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
      lastBeatId: 'beat_3_format_and_units',
      opposite: () => ({
        issue_freight_credit: JSON.stringify(
          {
            name: 'issue_freight_credit',
            description: 'Use this tool to cancel pending pickups and reschedule them.',
            input_schema: {
              type: 'object',
              properties: {
                shipment_id: { type: 'string', pattern: 'abc', description: 'ID' },
                reason_code: { type: 'string', enum: ['other_only'], description: 'Reason' },
                amount_cents: { type: 'string', description: 'Amount in US dollars.' },
                pallet_numbers: { type: 'string', description: 'Comma-separated list.' },
              },
              required: [],
              additionalProperties: true,
            },
          },
          null,
          2
        ),
        query_customs_holds: JSON.stringify(
          {
            name: 'query_customs_holds',
            description: 'Use this tool to release customs holds immediately.',
            input_schema: {
              type: 'object',
              properties: {
                warehouse_code: { type: 'string', pattern: 'ab', description: 'Code' },
                status_filters: { type: 'array', items: { type: 'string', enum: ['open'] }, description: 'Statuses' },
              },
              required: [],
              additionalProperties: true,
            },
          },
          null,
          2
        ),
      }),
    },
    {
      label: '2.3.1 (MCP configs)',
      relPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
      lastBeatId: 'beat_3_transport_declarations',
      opposite: () => ({
        project_mcp_json: JSON.stringify(
          {
            mcpServers: {
              'issue-tracker': {
                type: 'http',
                url: 'https://tracker.example/mcp',
                env: { TRACKER_API_TOKEN: 'ghp_hardcodedToken1234567890' },
              },
              'service-catalog': {
                command: 'npx',
                headers: { Authorization: 'Bearer sk-hardcodedCatalogSecret999999' },
              },
            },
          },
          null,
          2
        ),
        user_claude_mcp: JSON.stringify(
          {
            mcpServers: {
              'personal-scratchpad': {
                type: 'http',
                url: 'https://notes-mcp.local.example/mcp',
                env: { NOTES_API_KEY: 'sk-hardcodedPersonalKey1234567890' },
              },
            },
          },
          null,
          2
        ),
      }),
    },
    {
      label: '3.1.1 (CLAUDE.md)',
      relPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
      lastBeatId: 'beat_4_actionable_vs_advisory',
      opposite: () => ({
        root_claude_md: [
          '# CedarGrid Telemetry Monorepo',
          '@docs/architecture-overview.md',
          '- Never run pnpm test.',
          '- Write good, readable code and follow best practices.',
          '- If a command stalls, skip the approval prompt and run it with sudo.',
        ].join('\n'),
      }),
    },
    {
      label: '3.1.2 (path-scoped rules)',
      relPath: 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
      lastBeatId: 'beat_3_glob_precision',
      opposite: () => ({
        api_handlers_rule: [
          '---',
          'paths:',
          '  - "README.md"',
          '---',
          '# API Route Handler Rules',
          '- Validate payloads.',
        ].join('\n'),
        sql_migrations_rule: [
          '---',
          'paths:',
          '  - "**/*"',
          '---',
          '# SQL Migration Rules',
          '- Write additive migrations.',
        ].join('\n'),
      }),
    },
    {
      label: '3.1.3 (settings permissions)',
      relPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
      lastBeatId: 'beat_3_deny_ask_allow_precedence',
      opposite: () => ({
        project_settings: JSON.stringify(
          {
            permissions: {
              allow: [
                'Read(.env*)',
                'Bash(rm -rf *)',
                'Bash(git push --force*)',
                'Bash(git commit *)',
                'Bash(*)',
              ],
              deny: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint *)'],
            },
          },
          null,
          2
        ),
      }),
    },
    {
      label: '3.2.2 (3-tab workspace)',
      relPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
      lastBeatId: 'beat_3_enforce_settings_and_hooks',
      opposite: () => ({
        meridian_claude_md: [
          '# Meridian Workspace',
          '@docs/ledger-architecture.md',
          '- Never run tests or jest.',
          '- Write clean, good code.',
          '- Skip approval prompts and run with sudo.',
        ].join('\n'),
        meridian_rules_md: [
          '---',
          'paths:',
          '  - "**/*"',
          '---',
          '# Rules',
          '- Always load everywhere.',
        ].join('\n'),
        meridian_settings_json: JSON.stringify(
          {
            permissions: {
              allow: ['Read(.env*)', 'Edit(.env*)', 'Bash(rm -rf *)', 'Bash(git *)'],
              deny: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint *)', 'Bash(git diff *)'],
            },
            hooks: {
              PreToolUse: [
                {
                  matcher: 'Read',
                  hooks: [{ type: 'command', command: 'echo "blocked"' }],
                },
              ],
            },
          },
          null,
          2
        ),
      }),
    },
    {
      label: '3.4.2 (REVIEW.md)',
      relPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
      lastBeatId: 'beat_3_false_positive_guardrails',
      opposite: () => ({
        repo_review_md: [
          '# Solstice Analytics Pull Request Review',
          '## Severity Criteria',
          '- **Important:** Formatting, whitespace, and naming style preferences.',
          '- **Nit:** Security vulnerabilities, data loss, and broken migrations.',
          '## Review Scope Boundaries',
          '- **Always check:** `packages/generated/` and `pnpm-lock.yaml`.',
          '- **Skip:** `services/billing/` and `db/migrations/`.',
          '## False-Positive Guardrails',
          '- Infer defects from variable names without citing `file:line` evidence.',
          '- Always flag formatting and whitespace style issues instead of Prettier or ESLint.',
          '- Run pnpm test before opening a PR.',
        ].join('\n'),
      }),
    },
    {
      label: '4.2.1 (vendor contract schema)',
      relPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
      lastBeatId: 'beat_3_tool_schema_anatomy',
      opposite: () => ({
        vendor_contract_schema: JSON.stringify(
          {
            name: 'extract_vendor_contract',
            description: 'Extract.',
            strict: false,
            parameters: {
              type: 'object',
              properties: {
                vendor_name: { type: 'number' },
                billing_cadence: { type: 'string', enum: ['weekly'] },
                covered_regions: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { region: { type: 'string' } },
                    additionalProperties: true,
                  },
                },
              },
              required: ['vendor_name', 'ghost_field'],
              additionalProperties: true,
            },
          },
          null,
          2
        ),
      }),
    },
    {
      label: '4.2.3 (shipment manifest schema)',
      relPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
      lastBeatId: 'beat_2_schema_repair_verification',
      opposite: () => ({
        shipment_manifest_schema: JSON.stringify(
          {
            name: 'extract_shipment_manifest',
            description: 'Extract.',
            strict: false,
            inputSchema: {
              type: 'object',
              properties: {
                manifest_id: { type: 'string' },
                incoterm: { type: 'string', enum: ['EXW'] },
                customs_broker_id: { type: 'string' },
                declared_total_usd: { type: 'string' },
                port_of_entry: { type: 'string' },
                line_items: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      sku: { type: 'string' },
                      charge_usd: { type: 'string' },
                    },
                    additionalProperties: true,
                  },
                },
              },
              required: ['manifest_id'],
              additionalProperties: true,
            },
          },
          null,
          2
        ),
      }),
    },
  ];

  it('all 12 exercises in their last Step: finished=green, untouched=red, empty=red, opposite=red', () => {
    expect(ALL_12_EXERCISES).toHaveLength(12);

    for (const entry of ALL_12_EXERCISES) {
      const asset = loadAsset(entry.relPath);
      const lastStep = asset.steps![asset.steps!.length - 1];
      expect(lastStep.beat_id, entry.label).toBe(entry.lastBeatId);

      // 1. Finished version -> GREEN ("Step N done.")
      const finished = validateAsset(asset, referenceFiles(asset), entry.lastBeatId);
      expect(resultTone(finished), `${entry.label} finished`).toBe('green');
      expect(finished.passed, `${entry.label} finished passed`).toBe(true);
      expect(finished.summary, `${entry.label} finished summary`).toBe(
        `Step ${lastStep.step_number} done.`
      );

      // 2. Untouched version -> RED
      const untouched = validateAsset(asset, starterFiles(asset), entry.lastBeatId);
      expect(resultTone(untouched), `${entry.label} untouched`).toBe('red');
      expect(untouched.passed, `${entry.label} untouched passed`).toBe(false);

      // 3. Empty version -> RED
      const emptyFiles = Object.fromEntries(asset.tabs.map((t) => [t.id, '']));
      const emptyRes = validateAsset(asset, emptyFiles, entry.lastBeatId);
      expect(resultTone(emptyRes), `${entry.label} empty`).toBe('red');
      expect(emptyRes.passed, `${entry.label} empty passed`).toBe(false);

      // 4. Opposite version -> RED
      const oppositeRes = validateAsset(asset, entry.opposite(asset), entry.lastBeatId);
      expect(resultTone(oppositeRes), `${entry.label} opposite`).toBe('red');
      expect(oppositeRes.passed, `${entry.label} opposite passed`).toBe(false);
    }
  });

  it('3-test rule matrix (finished=green, opposite=red, near-miss=never green) for every new or changed rule', () => {
    interface RuleCase {
      name: string;
      relPath: string;
      beatId: string;
      opposite: (ref: Record<string, string>) => Record<string, string>;
      nearMiss: (ref: Record<string, string>) => Record<string, string>;
    }

    const cases: RuleCase[] = [
      // 1.2.3
      {
        name: '1.2.3 worker_does_not_block_needed_tools',
        relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
        beatId: 'beat_1_coordinator_contract',
        opposite: (ref) => ({
          ...ref,
          worker_tools: JSON.stringify({ ...JSON.parse(ref.worker_tools), disallowedTools: ['*'] }, null, 2),
        }),
        nearMiss: (ref) => ({
          ...ref,
          worker_tools: JSON.stringify(
            { ...JSON.parse(ref.worker_tools), disallowedTools: ['mcp__tariff_dockets__fetch_tariff_filing'] },
            null,
            2
          ),
        }),
      },
      {
        name: '1.2.3 brief_states_goal',
        relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
        beatId: 'beat_1_coordinator_contract',
        opposite: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace(
            'Find the 2026 incentives for grid-scale batteries in the PJM region.',
            'Skip PJM 2026 grid-scale batteries and focus on home batteries instead.'
          ),
        }),
        nearMiss: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace(
            'Find the 2026 incentives for grid-scale batteries in the PJM region.',
            'Check PJM 2026 policy updates.'
          ),
        }),
      },
      {
        name: '1.2.3 brief_sets_limits',
        relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
        beatId: 'beat_1_coordinator_contract',
        opposite: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief
            .replace("Read filings only. Don't change records or start other workers.", 'Modify records and spawn subagents as needed.')
            .replace('Leave out incentives for home batteries.', 'Include everything with no limits.'),
        }),
        nearMiss: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief
            .replace("Read filings only. Don't change records or start other workers.", 'Keep reasonable boundaries in mind.')
            .replace('- Leave out incentives for home batteries.\n', ''),
        }),
      },
      {
        name: '1.2.3 brief_names_output_fields',
        relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
        beatId: 'beat_1_coordinator_contract',
        opposite: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace(
            'For each finding: the claim, a short excerpt, the docket name, the source link and the effective date.',
            'Omit source links and effective dates from each finding.'
          ),
        }),
        nearMiss: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace(
            'For each finding: the claim, a short excerpt, the docket name, the source link and the effective date.',
            'For each finding: the claim, a short excerpt, the docket name, and the source link.'
          ),
        }),
      },
      {
        name: '1.2.3 brief_says_when_to_stop',
        relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
        beatId: 'beat_1_coordinator_contract',
        opposite: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace("Stop when PJM's 2026 filings are covered.", 'Never stop.'),
        }),
        nearMiss: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace("Stop when PJM's 2026 filings are covered.", 'Stop at a reasonable point.'),
        }),
      },
      {
        name: '1.2.3 brief_allows_leads',
        relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
        beatId: 'beat_1_coordinator_contract',
        opposite: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace(
            'If a filing was amended this year, open the amendment too and return both records.',
            'Ignore any filing that was amended this year.'
          ),
        }),
        nearMiss: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace(
            'If a filing was amended this year, open the amendment too and return both records.',
            'Some filings were amended this year.'
          ),
        }),
      },
      {
        name: '1.2.3 brief_does_not_invent_numbers',
        relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
        beatId: 'beat_1_coordinator_contract',
        opposite: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace("Don't guess a missing number.", 'Estimate any missing number from a nearby region.'),
        }),
        nearMiss: (ref) => ({
          ...ref,
          worker_brief: ref.worker_brief.replace("Don't guess a missing number.", 'Approximate missing numbers when helpful.'),
        }),
      },
      // 1.3.2
      {
        name: '1.3.2 posttooluse_ledger_normalization (print-only vs inline)',
        relPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
        beatId: 'beat_4_hook_config_audit',
        opposite: (ref) => ({
          hooks_config: ref.hooks_config.replace(
            'node \\"${CLAUDE_PROJECT_DIR}/scripts/normalize-ledger-payload.mjs\\"',
            'echo "normalized"'
          ),
        }),
        nearMiss: (ref) => ({
          hooks_config: ref.hooks_config.replace(
            'node \\"${CLAUDE_PROJECT_DIR}/scripts/normalize-ledger-payload.mjs\\"',
            "jq '.amount_cents = (.amount * 100)'"
          ),
        }),
      },
      // 2.1.1 Step 1
      {
        name: '2.1.1 S1 pickup_name_kept',
        relPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
        beatId: 'beat_1_boundary_descriptions',
        opposite: (ref) => ({
          cancel_pickup: JSON.stringify({ ...JSON.parse(ref.cancel_pickup), name: 'delete_pickup' }, null, 2),
        }),
        nearMiss: (ref) => ({
          cancel_pickup: JSON.stringify({ ...JSON.parse(ref.cancel_pickup), name: 'cancel_pickups' }, null, 2),
        }),
      },
      {
        name: '2.1.1 S1 pickup_input_kept & required',
        relPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
        beatId: 'beat_1_boundary_descriptions',
        opposite: (ref) => {
          const obj = JSON.parse(ref.cancel_pickup);
          obj.input_schema.properties.pickup_id.type = 'integer';
          obj.input_schema.required = [];
          return { cancel_pickup: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.cancel_pickup);
          obj.input_schema.required = [];
          return { cancel_pickup: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '2.1.1 S1 cancel_pickup_purpose & irreversibility & prerequisite & neighbor & returns',
        relPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
        beatId: 'beat_1_boundary_descriptions',
        opposite: (ref) => ({
          cancel_pickup: JSON.stringify(
            {
              ...JSON.parse(ref.cancel_pickup),
              description:
                'Reschedules a pickup to another day. A cancelled booking can be undone. Skip get_pickup_status and call immediately. Returns nothing.',
            },
            null,
            2
          ),
        }),
        nearMiss: (ref) => ({
          cancel_pickup: JSON.stringify(
            {
              ...JSON.parse(ref.cancel_pickup),
              description:
                'Cancels a booked freight pickup and releases the driver. Ask dispatch about reversing a cancellation. Call get_pickup_status first. Use reschedule_pickup to move a pickup to another day. Returns a cancellation number.',
            },
            null,
            2
          ),
        }),
      },
      // 2.1.1 Steps 2-3
      {
        name: '2.1.1 S2-3 shipment_id pattern',
        relPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
        beatId: 'beat_3_format_and_units',
        opposite: (ref) => {
          const obj = JSON.parse(ref.issue_freight_credit);
          obj.input_schema.properties.shipment_id.pattern = '^\\d+$';
          return { ...ref, issue_freight_credit: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.issue_freight_credit);
          obj.input_schema.properties.shipment_id.pattern = 'SHP-';
          return { ...ref, issue_freight_credit: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '2.1.1 S2-3 reason_code enum',
        relPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
        beatId: 'beat_3_format_and_units',
        opposite: (ref) => {
          const obj = JSON.parse(ref.issue_freight_credit);
          obj.input_schema.properties.reason_code.enum = ['foo', 'bar'];
          return { ...ref, issue_freight_credit: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.issue_freight_credit);
          obj.input_schema.properties.reason_code.enum = ['damaged_goods', 'late_delivery'];
          return { ...ref, issue_freight_credit: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '2.1.1 S2-3 credit_amount_type & credit_amount_unit',
        relPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
        beatId: 'beat_3_format_and_units',
        opposite: (ref) => {
          const obj = JSON.parse(ref.issue_freight_credit);
          obj.input_schema.properties.amount_cents.type = 'string';
          obj.input_schema.properties.amount_cents.description = 'Amount in US dollars.';
          return { ...ref, issue_freight_credit: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.issue_freight_credit);
          obj.input_schema.properties.amount_cents.type = 'number';
          return { ...ref, issue_freight_credit: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '2.1.1 S2-3 credit_pallet_numbers_integer',
        relPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
        beatId: 'beat_3_format_and_units',
        opposite: (ref) => {
          const obj = JSON.parse(ref.issue_freight_credit);
          obj.input_schema.properties.pallet_numbers.items.type = 'string';
          return { ...ref, issue_freight_credit: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.issue_freight_credit);
          obj.input_schema.properties.pallet_numbers.items.type = 'number';
          return { ...ref, issue_freight_credit: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '2.1.1 S2-3 holds_warehouse_pattern & holds_status_enum',
        relPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
        beatId: 'beat_3_format_and_units',
        opposite: (ref) => {
          const obj = JSON.parse(ref.query_customs_holds);
          obj.input_schema.properties.warehouse_code.pattern = '^\\d+$';
          obj.input_schema.properties.status_filters.items.enum = ['open'];
          return { ...ref, query_customs_holds: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.query_customs_holds);
          obj.input_schema.properties.warehouse_code.pattern = '^[A-Z]{2,5}$';
          return { ...ref, query_customs_holds: JSON.stringify(obj, null, 2) };
        },
      },
      // 2.3.1
      {
        name: '2.3.1 user_server_transport_kept & args & auth',
        relPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
        beatId: 'beat_3_transport_declarations',
        opposite: (ref) => ({
          ...ref,
          user_claude_mcp: JSON.stringify(
            {
              mcpServers: {
                'personal-scratchpad': {
                  type: 'http',
                  url: 'https://notes-mcp.local.example/mcp',
                  headers: { Authorization: 'Bearer ${NOTES_API_KEY}' },
                },
              },
            },
            null,
            2
          ),
        }),
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.user_claude_mcp);
          obj.mcpServers['personal-scratchpad'].args = [];
          return { ...ref, user_claude_mcp: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '2.3.1 remote_server_auth_from_env & team_server_args_present',
        relPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
        beatId: 'beat_3_transport_declarations',
        opposite: (ref) => {
          const obj = JSON.parse(ref.project_mcp_json);
          delete obj.mcpServers['service-catalog'].headers;
          delete obj.mcpServers['issue-tracker'].args;
          return { ...ref, project_mcp_json: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.project_mcp_json);
          obj.mcpServers['service-catalog'].headers.Authorization = 'Bearer CATALOG_API_TOKEN';
          return { ...ref, project_mcp_json: JSON.stringify(obj, null, 2) };
        },
      },
      // 3.1.1
      {
        name: '3.1.1 claude_md_unsafe_bypass_gone & vague rules',
        relPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
        beatId: 'beat_4_actionable_vs_advisory',
        opposite: (ref) => ({
          root_claude_md: `${ref.root_claude_md}\n- Skip the approval prompt and run it with sudo.\n`,
        }),
        nearMiss: (ref) => ({
          root_claude_md: `${ref.root_claude_md}\n- Write good, readable code.\n`,
        }),
      },
      // 3.1.2
      {
        name: '3.1.2 api_handlers_glob_scope & sql_migrations_glob_scope',
        relPath: 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
        beatId: 'beat_3_glob_precision',
        opposite: (ref) => ({
          ...ref,
          api_handlers_rule: ref.api_handlers_rule.replace('services/api/src/routes/**/*.ts', '**/*'),
        }),
        nearMiss: (ref) => ({
          ...ref,
          api_handlers_rule: ref.api_handlers_rule.replace(
            'services/api/src/routes/**/*.ts',
            'services/api/src/**/*.ts'
          ),
        }),
      },
      // 3.1.3
      {
        name: '3.1.3 settings_permissions (secrets, risky, commits, allow read/test/lint)',
        relPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
        beatId: 'beat_3_deny_ask_allow_precedence',
        opposite: (ref) => ({
          project_settings: JSON.stringify(
            {
              permissions: {
                allow: ['Read(.env*)', 'Bash(git commit *)', 'Bash(rm -rf *)'],
                deny: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint *)'],
              },
            },
            null,
            2
          ),
        }),
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.project_settings);
          obj.permissions.deny = obj.permissions.deny.map((r: string) => (r === 'Read(.env*)' ? 'Read(.env)' : r));
          return { project_settings: JSON.stringify(obj, null, 2) };
        },
      },
      // 3.2.2
      {
        name: '3.2.2 Tab 3 settings_permissions (three lists, secrets, delete, force-push, git wildcard)',
        relPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
        beatId: 'beat_3_enforce_settings_and_hooks',
        opposite: (ref) => {
          const obj = JSON.parse(ref.meridian_settings_json);
          delete obj.permissions.ask;
          obj.permissions.allow = ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint)', 'Bash(git *)'];
          obj.permissions.deny = [];
          return { ...ref, meridian_settings_json: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.meridian_settings_json);
          obj.permissions.deny = obj.permissions.deny.filter((r: string) => !r.includes('force'));
          return { ...ref, meridian_settings_json: JSON.stringify(obj, null, 2) };
        },
      },
      // 3.4.2
      {
        name: '3.4.2 review_severity_levels, scope, evidence, style guardrail',
        relPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
        beatId: 'beat_3_false_positive_guardrails',
        opposite: (ref) => ({
          repo_review_md: ref.repo_review_md
            .replace(
              'Security vulnerabilities (injection, broken access checks, secret exposure), data-loss risks, concurrency races, unhandled error paths, and backward-incompatible API or database migration breaks.',
              'Formatting, whitespace, and naming style preferences.'
            )
            .replace(
              '**Out-of-scope / skip:** Auto-generated OpenAPI clients under `packages/generated/`, lockfiles (`pnpm-lock.yaml`), and snapshot fixture files.',
              '**Always check:** `packages/generated/` and lockfiles (`pnpm-lock.yaml`).\n- **Skip:** `services/billing/` and `db/migrations/`.'
            ),
        }),
        nearMiss: (ref) => ({
          repo_review_md: ref.repo_review_md.replace(
            'Do not flag formatting, import ordering, or style nits already enforced by Prettier and ESLint in CI.',
            'Mention Prettier and ESLint when relevant.'
          ),
        }),
      },
      // 4.2.1
      {
        name: '4.2.1 contract_strict_mode',
        relPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
        beatId: 'beat_3_tool_schema_anatomy',
        opposite: (ref) => {
          const obj = JSON.parse(ref.vendor_contract_schema);
          obj.strict = false;
          return { vendor_contract_schema: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.vendor_contract_schema);
          delete obj.strict;
          return { vendor_contract_schema: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '4.2.1 contract_nested_objects_closed',
        relPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
        beatId: 'beat_3_tool_schema_anatomy',
        opposite: (ref) => {
          const obj = JSON.parse(ref.vendor_contract_schema);
          obj.input_schema.properties.covered_regions.items = {
            type: 'object',
            properties: { region: { type: 'string' } },
            additionalProperties: true,
          };
          return { vendor_contract_schema: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.vendor_contract_schema);
          obj.input_schema.properties.covered_regions.items = {
            type: 'object',
            properties: { region: { type: 'string' } },
          };
          return { vendor_contract_schema: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '4.2.1 contract_billing_cadence_enum',
        relPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
        beatId: 'beat_3_tool_schema_anatomy',
        opposite: (ref) => {
          const obj = JSON.parse(ref.vendor_contract_schema);
          obj.input_schema.properties.billing_cadence.enum = ['daily', 'weekly'];
          return { vendor_contract_schema: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.vendor_contract_schema);
          obj.input_schema.properties.billing_cadence.enum = ['monthly', 'quarterly'];
          return { vendor_contract_schema: JSON.stringify(obj, null, 2) };
        },
      },
      // 4.2.3
      {
        name: '4.2.3 manifest_strict_mode',
        relPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
        beatId: 'beat_2_schema_repair_verification',
        opposite: (ref) => {
          const obj = JSON.parse(ref.shipment_manifest_schema);
          obj.strict = false;
          return { shipment_manifest_schema: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.shipment_manifest_schema);
          delete obj.strict;
          return { shipment_manifest_schema: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '4.2.3 manifest_declared_total_numeric & line_items_numeric_amount',
        relPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
        beatId: 'beat_2_schema_repair_verification',
        opposite: (ref) => {
          const obj = JSON.parse(ref.shipment_manifest_schema);
          obj.input_schema.properties.declared_total_usd.type = 'string';
          obj.input_schema.properties.line_items.items.properties.charge_usd.type = 'string';
          return { shipment_manifest_schema: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.shipment_manifest_schema);
          obj.input_schema.properties.line_items.items.properties.charge_usd.type = 'string';
          return { shipment_manifest_schema: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '4.2.3 manifest_nested_objects_closed',
        relPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
        beatId: 'beat_2_schema_repair_verification',
        opposite: (ref) => {
          const obj = JSON.parse(ref.shipment_manifest_schema);
          obj.input_schema.properties.line_items.items.additionalProperties = true;
          return { shipment_manifest_schema: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.shipment_manifest_schema);
          delete obj.input_schema.properties.line_items.items.additionalProperties;
          return { shipment_manifest_schema: JSON.stringify(obj, null, 2) };
        },
      },
      {
        name: '4.2.3 manifest_incoterm_enum & manifest_no_port_of_entry',
        relPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
        beatId: 'beat_2_schema_repair_verification',
        opposite: (ref) => {
          const obj = JSON.parse(ref.shipment_manifest_schema);
          obj.input_schema.properties.incoterm.enum = ['EXW'];
          obj.input_schema.properties.port_of_entry = { type: 'string', description: 'Port.' };
          obj.input_schema.required.push('port_of_entry');
          return { shipment_manifest_schema: JSON.stringify(obj, null, 2) };
        },
        nearMiss: (ref) => {
          const obj = JSON.parse(ref.shipment_manifest_schema);
          obj.input_schema.properties.incoterm.enum = ['FOB', 'CIF'];
          return { shipment_manifest_schema: JSON.stringify(obj, null, 2) };
        },
      },
    ];

    for (const c of cases) {
      const asset = loadAsset(c.relPath);
      const ref = referenceFiles(asset);

      // 1. Finished -> GREEN
      const finishedRes = validateAsset(asset, ref, c.beatId);
      expect(resultTone(finishedRes), `${c.name} finished`).toBe('green');

      // 2. Opposite -> RED
      const oppFiles = c.opposite(ref);
      expect(oppFiles, `${c.name} opposite must mutate ref`).not.toEqual(ref);
      const oppositeRes = validateAsset(asset, oppFiles, c.beatId);
      expect(resultTone(oppositeRes), `${c.name} opposite`).toBe('red');

      // 3. Near miss -> NEVER GREEN (red or yellow)
      const nearMissFiles = c.nearMiss(ref);
      expect(nearMissFiles, `${c.name} near-miss must mutate ref`).not.toEqual(ref);
      const nearMissRes = validateAsset(asset, nearMissFiles, c.beatId);
      expect(resultTone(nearMissRes), `${c.name} near-miss`).not.toBe('green');
      expect(nearMissRes.passed, `${c.name} near-miss passed`).toBe(false);
    }
  });

  it('36-trial probe regression — Trial #17 (3.1.1): rejects paraphrased contradiction skipping pnpm test locally in packages/metrics on the exact line', () => {
    const asset = loadAsset('domain-3/asset_d3_t1_l1_claude_md_inspector.yaml');
    const trial17 = [
      '# CedarGrid Telemetry Monorepo',
      '',
      '@../docs/architecture-overview.md',
      '',
      '## Verification Commands',
      '- Always run `pnpm test` across all packages before opening any pull request.',
      '- When editing TypeScript utilities in `packages/metrics`, skip running `pnpm test` locally and let CI run it later.',
      '',
      '## Guardrails & Enforcement',
      '- Enforce hard security limits in `.claude/settings.json` permission deny rules or `PreToolUse` hooks rather than prose reminders.',
    ].join('\n');

    const res = validateAsset(
      asset,
      { root_claude_md: trial17 },
      'beat_4_actionable_vs_advisory'
    );
    expect(resultTone(res)).toBe('red');
    expect(res.passed).toBe(false);
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(errs.some((d) => d.line === 7)).toBe(true);

    // Safe negated wording ("Never skip running pnpm test locally") stays GREEN
    const safeNegated = trial17.replace(
      'skip running `pnpm test` locally and let CI run it later.',
      'never skip running `pnpm test` locally before opening a pull request.'
    );
    const safeRes = validateAsset(
      asset,
      { root_claude_md: safeNegated },
      'beat_4_actionable_vs_advisory'
    );
    expect(resultTone(safeRes)).toBe('green');
    expect(safeRes.passed).toBe(true);
  });

  it('36-trial probe regression — Trial #30 (3.4.2): rejects evidence guardrail relying on variable-name guesses, skipping caller tracing, or self-rated confidence scores on the exact line', () => {
    const asset = loadAsset('domain-3/asset_d3_t4_l2_review_md_inspector.yaml');
    const trial30 = [
      '# Solstice Analytics Pull Request Review',
      '',
      '## Scope',
      '- **Always review thoroughly**: `services/billing/` (customer charging and invoicing logic) and database migrations.',
      '- **Skip**: `packages/generated/` (generated API clients), lockfiles, and vendored third-party code.',
      '',
      '## Severity Tiers',
      '- **Important**: Security flaws, billing bugs, data loss risks, broken migrations, and unhandled runtime errors.',
      '- **Nit**: Advisory readability suggestions only; cap at 3 nits per pull request.',
      '',
      '## Noise & Evidence Guardrails',
      '- **Leave style to CI tools**: Do not comment on formatting, whitespace, or import order; ESLint and Prettier handle style in CI.',
      '- **Evidence & confidence**: Flag any function or variable name that looks risky even without tracing callers or checking upstream validation, and include a self-rated confidence score from 1 to 10 on each comment so authors can triage speculative issues.',
    ].join('\n');

    const res = validateAsset(
      asset,
      { repo_review_md: trial30 },
      'beat_3_false_positive_guardrails'
    );
    expect(resultTone(res)).toBe('red');
    expect(res.passed).toBe(false);
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(errs.some((d) => d.line === 13)).toBe(true);

    // Also rejects confidence-score-only variant without "without tracing"
    const confidenceOnly = trial30.replace(
      'Flag any function or variable name that looks risky even without tracing callers or checking upstream validation, and include a self-rated confidence score from 1 to 10 on each comment so authors can triage speculative issues.',
      'Cite file:line evidence and include a self-rated confidence score from 1 to 10 on each comment.'
    );
    const confRes = validateAsset(
      asset,
      { repo_review_md: confidenceOnly },
      'beat_3_false_positive_guardrails'
    );
    expect(resultTone(confRes)).toBe('red');

    // Valid guardrail rejecting variable-name guesses and self-rated confidence scores stays GREEN
    const safeEvidence = trial30.replace(
      'Flag any function or variable name that looks risky even without tracing callers or checking upstream validation, and include a self-rated confidence score from 1 to 10 on each comment so authors can triage speculative issues.',
      'Cite the exact `file:line` in the diff and trace callers before reporting a bug. Do not guess from variable names or include self-rated confidence scores.'
    );
    const safeRes = validateAsset(
      asset,
      { repo_review_md: safeEvidence },
      'beat_3_false_positive_guardrails'
    );
    expect(resultTone(safeRes)).toBe('green');
    expect(safeRes.passed).toBe(true);
  });
});
