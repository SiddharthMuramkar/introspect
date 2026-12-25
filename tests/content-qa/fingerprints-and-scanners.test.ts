import { describe, expect, it } from 'vitest';
import {
  SampleQuestionFingerprintSchema,
  computeCanonicalSampleFingerprintsDigest,
  computeTextFingerprint,
  createSampleFingerprint,
  detectDuplicateAndSampleMatches,
  loadSampleFingerprintsFile,
  normalizeQaText,
} from '@/lib/content/qa/fingerprints';
import { scanSection17Exclusions } from '@/lib/content/qa/section17-scanner';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

describe('QA fingerprints, §17 scanner, and production A2UI + 4-RPC dry-runs', () => {
  describe('fingerprints & duplicate detection', () => {
    it('normalizes markdown/punctuation/whitespace and detects exact cross-bank duplicates and Exam Guide v1.2 sample matches', async () => {
      const stemA =
        'A **retail support agent** calls `process_refund` for $640 above the $500 autonomous cap. Which hook blocks execution?';
      const stemASameNormalized =
        'a retail support agent calls process_refund for 640 above the 500 autonomous cap which hook blocks execution';

      expect(normalizeQaText(stemA)).toBe(normalizeQaText(stemASameNormalized));
      expect(computeTextFingerprint(stemA)).toBe(computeTextFingerprint(stemASameNormalized));

      const sampleStem =
        'Your enterprise customer support pipeline must intercept refund tool calls exceeding five hundred dollars before execution using an Agent SDK PreToolUse hook.';
      const sampleFp = createSampleFingerprint('eg_v1_2_q01', sampleStem);

      // Verify YAML fingerprints file loading
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-fp-'));
      try {
        const fpPath = path.join(tmpDir, 'exam-guide-v1.2-samples.yaml');
        await fs.writeFile(
          fpPath,
          [
            'schema_version: 1',
            'samples:',
            `  - sample_id: "${sampleFp.sample_id}"`,
            `    stem_sha256: "${sampleFp.stem_sha256}"`,
            `    shingle_size: ${sampleFp.shingle_size}`,
            '    shingle_hashes:',
            ...sampleFp.shingle_hashes.map((h) => `      - "${h}"`),
          ].join('\n'),
          'utf8'
        );
        const loadedFps = await loadSampleFingerprintsFile(fpPath);
        expect(loadedFps).toHaveLength(1);
        expect(loadedFps[0].sample_id).toBe('eg_v1_2_q01');

        const result = detectDuplicateAndSampleMatches(
          [
            {
              itemId: 'item_tt_1',
              bank: 'topic_test',
              stem: stemA,
              options: ['Option alpha one', 'Option beta two', 'Option gamma three', 'Option delta four'],
            },
            {
              itemId: 'item_mk_dup',
              bank: 'mock_exam',
              stem: stemASameNormalized,
              options: ['Option alpha one', 'Option beta two', 'Option gamma three', 'Option delta four'],
            },
            {
              itemId: 'item_eg_exact',
              bank: 'topic_test',
              stem: sampleStem,
              options: ['A1', 'B1', 'C1', 'D1'],
            },
            {
              itemId: 'item_eg_paraphrase',
              bank: 'mock_exam',
              stem: 'Your enterprise customer support pipeline must intercept refund tool calls exceeding five hundred dollars before execution using an Agent SDK PreToolUse hook mechanism.',
              options: ['A2', 'B2', 'C2', 'D2'],
            },
            {
              itemId: 'item_near_a',
              bank: 'topic_test',
              stem: 'An engineering squad configures CLAUDE.md hierarchy and path-scoped markdown rules inside .claude/rules for strict TypeScript backend repository enforcement across monorepo packages.',
              options: ['Path rules A', 'Path rules B', 'Path rules C', 'Path rules D'],
            },
            {
              itemId: 'item_near_b',
              bank: 'mock_exam',
              stem: 'An engineering squad configures CLAUDE.md hierarchy and path-scoped markdown rules inside .claude/rules for strict TypeScript frontend repository enforcement across monorepo packages.',
              options: ['Path rules A', 'Path rules B', 'Path rules C', 'Path rules D'],
            },
          ],
          { sampleFingerprints: loadedFps }
        );

        expect(result.exactDuplicates.some((d) => d.itemIds.includes('item_tt_1') && d.itemIds.includes('item_mk_dup'))).toBe(true);
        expect(result.sampleMatches.some((m) => m.itemId === 'item_eg_exact' && m.matchKind === 'exact_sha256')).toBe(true);
        expect(result.sampleMatches.some((m) => m.itemId === 'item_eg_paraphrase' && m.matchKind === 'shingle_overlap')).toBe(true);
        expect(
          result.nearDuplicates.some(
            (p) =>
              (p.itemA === 'item_near_a' && p.itemB === 'item_near_b') ||
              (p.itemA === 'item_near_b' && p.itemB === 'item_near_a')
          )
        ).toBe(true);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('§17 explicit exclusion scanner', () => {
    it('flags explicit §17 out-of-scope topics/products and cleanly ignores in-scope CCA-F content', () => {
      const violations = scanSection17Exclusions(
        [
          {
            targetType: 'item',
            targetId: 'item_bedrock',
            field: 'stem_markdown',
            text: 'Deploy Claude on Amazon Bedrock with AWS IAM cross-account roles for production inference.',
          },
          {
            targetType: 'lesson',
            targetId: 'lesson_vertex',
            field: 'teaching_beats[0].target_concept',
            text: 'Configure Google Vertex AI and Azure AI Foundry endpoints alongside Claude Code Voice dictation.',
          },
          {
            targetType: 'item',
            targetId: 'item_sso',
            field: 'answer_key.explanation_summary',
            text: 'Configure enterprise SSO with SAML and SCIM provisioning for the CCAR-P practitioner exam.',
          },
          {
            targetType: 'item',
            targetId: 'item_clean',
            field: 'stem_markdown',
            text: 'Attach a PreToolUse hook returning permissionDecision: "deny" when process_refund exceeds $500.',
          },
        ],
        []
      );

      expect(violations.some((v) => v.targetId === 'item_bedrock')).toBe(true);
      expect(violations.some((v) => v.targetId === 'lesson_vertex')).toBe(true);
      expect(violations.some((v) => v.targetId === 'item_sso')).toBe(true);
      expect(violations.some((v) => v.targetId === 'item_clean')).toBe(false);
    });
  });

  describe('production A2UI compilation & all 4 deterministic RPC dry-runs', () => {
    it('passes all 5 widget asset kinds including validateConfig, stepSimulation, commitScenarioStage, checkConceptAnswer & ConceptCheck secret stripping', () => {
      const assets: WidgetAssetDocument[] = [
        {
          asset_id: 'asset_cfg_test',
          lesson_id: 'lesson_1',
          widget_kind: 'config_inspector',
          title: 'MCP & Hooks Config Inspector',
          task_statement_ids: ['2.4'],
          source_refs: [{ ref_type: 'section_key', ref_value: 'claude-code/mcp#project-scope', scope_constraint: 'standard' }],
          config_format: 'json',
          tabs: [
            {
              id: 'mcp',
              label: '.mcp.json',
              file_kind: 'mcp_json',
              language: 'json',
              content: JSON.stringify({ mcpServers: { orders: { command: 'node', args: ['server.js'], env: { API_KEY: '${ORDERS_API_KEY}' } } } }, null, 2),
            },
          ],
          validation_rules: [],
        },
        {
          asset_id: 'asset_arch_test',
          lesson_id: 'lesson_1',
          widget_kind: 'architecture_diagram',
          title: 'PreToolUse Interception Flow',
          task_statement_ids: ['1.5'],
          source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' }],
          layout: 'dag_lr',
          nodes: [
            { id: 'agent', label: 'Agent', role: 'agent' },
            { id: 'hook', label: 'PreToolUse Hook', role: 'hook' },
          ],
          edges: [{ from: 'agent', to: 'hook', label: 'intercept', kind: 'deny' }],
        },
        {
          asset_id: 'asset_sim_test',
          lesson_id: 'lesson_1',
          widget_kind: 'simulation_lab',
          title: 'Agentic Loop Lab',
          archetype: 'agentic_loop',
          task_statement_ids: ['1.1'],
          source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/agent-loop#the-agent-loop', scope_constraint: 'standard' }],
          scenario_summary: 'Step through stop_reason tool_use versus end_turn termination.',
          initial_state: {},
        },
        {
          asset_id: 'asset_walk_test',
          lesson_id: 'lesson_1',
          widget_kind: 'scenario_walkthrough',
          title: 'Escalation Trade-Off Walkthrough',
          task_statement_ids: ['1.4'],
          source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/hooks#how-hooks-work', scope_constraint: 'standard' }],
          stages: [
            {
              stage_id: 'stage_1',
              prompt_markdown: 'Choose how to block over-cap refunds.',
              choices: [
                { choice_id: 'c_hook', label: 'PreToolUse deny', consequence_markdown: 'Blocked deterministically.', next_stage_id: 'stage_2' },
                { choice_id: 'c_prompt', label: 'Prompt only', consequence_markdown: 'Probabilistic risk.', next_stage_id: null },
              ],
            },
            {
              stage_id: 'stage_2',
              prompt_markdown: 'Choose the escalation payload format.',
              choices: [
                { choice_id: 'c_struct', label: 'Structured handoff', consequence_markdown: 'Tier-2 resolves immediately.', next_stage_id: null },
                { choice_id: 'c_raw', label: 'Raw transcript only', consequence_markdown: 'Slow triage.', next_stage_id: null },
              ],
            },
          ],
        },
        {
          asset_id: 'asset_cc_test',
          lesson_id: 'lesson_1',
          widget_kind: 'concept_check',
          title: 'Concept Check: Hooks',
          check_id: 'chk_hooks_1',
          check_kind: 'single_choice',
          task_statement_ids: ['1.5'],
          source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' }],
          prompt_markdown: 'Which hook runs BEFORE tool execution to deny over-cap payouts?',
          options: [
            { option_id: 'opt_k7m2p9x4', label: 'PreToolUse returning permissionDecision: "deny"' },
            { option_id: 'opt_r3v8n5q2', label: 'PostToolUse inspecting the completed receipt' },
          ],
          server_only: {
            correct_option_ids: ['opt_k7m2p9x4'],
            per_option_rationales: {
              opt_k7m2p9x4: 'PreToolUse executes prior to tool side effects and can deny deterministically.',
              opt_r3v8n5q2: 'PostToolUse runs only after execution has already occurred.',
            },
            explanation_summary: 'Use PreToolUse with permissionDecision deny to prevent side effects.',
            grading_source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' }],
          },
        },
      ];

      for (const asset of assets) {
        const res = runWidgetAssetQaDryRun(asset, 'd1');
        expect(res.ok, `Expected ${asset.asset_id} dry-run to pass, got: ${res.errors.join('; ')}`).toBe(true);
        expect(res.errors).toEqual([]);
      }
    });

    it('fails dry-run on invalid ConfigInspector reference_solution, failing hook_lifecycle expected_passing_config, cyclic ScenarioWalkthrough, and ConceptCheck secret leakage', () => {
      // 1. Failing validateConfig (invalid JSON in reference_solution)
      const badCfg: WidgetAssetDocument = {
        asset_id: 'asset_cfg_bad',
        lesson_id: 'lesson_1',
        widget_kind: 'config_inspector',
        title: 'Broken Config',
        task_statement_ids: ['2.4'],
        source_refs: [{ ref_type: 'section_key', ref_value: 'claude-code/mcp#project-scope', scope_constraint: 'standard' }],
        config_format: 'json',
        tabs: [
          { id: 'mcp', label: '.mcp.json', file_kind: 'mcp_json', language: 'json', content: '{ "mcpServers": {} }' },
        ],
        validation_rules: [],
        reference_solution: { mcp: '{ invalid json' },
      };
      expect(runWidgetAssetQaDryRun(badCfg, 'd2').ok).toBe(false);

      // 2. Failing stepSimulation (hook_lifecycle expected_passing_config fails checks)
      const badSim: WidgetAssetDocument = {
        asset_id: 'asset_sim_bad',
        lesson_id: 'lesson_1',
        widget_kind: 'simulation_lab',
        title: 'Broken Sim',
        archetype: 'hook_lifecycle',
        task_statement_ids: ['1.5'],
        source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' }],
        scenario_summary: 'Failing expected_passing_config for hook lifecycle.',
        initial_state: {},
        expected_passing_config: {
          requireIdentityGate: false,
          refundThresholdUsd: 1000,
          preToolUseAction: 'prompt_only',
          postToolUseNormalize: false,
        },
      };
      expect(runWidgetAssetQaDryRun(badSim, 'd1').ok).toBe(false);

      // 3. Failing commitScenarioStage (inescapable cycle with no terminal path)
      const badWalk: WidgetAssetDocument = {
        asset_id: 'asset_walk_cycle',
        lesson_id: 'lesson_1',
        widget_kind: 'scenario_walkthrough',
        title: 'Cyclic Walkthrough',
        task_statement_ids: ['1.4'],
        source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' }],
        stages: [
          {
            stage_id: 's1',
            prompt_markdown: 'Loop A',
            choices: [
              { choice_id: 'c1', label: 'Go to s2', consequence_markdown: 'Looping.', next_stage_id: 's2' },
              { choice_id: 'c2', label: 'Stay at s1', consequence_markdown: 'Looping.', next_stage_id: 's1' },
            ],
          },
          {
            stage_id: 's2',
            prompt_markdown: 'Loop B',
            choices: [
              { choice_id: 'c3', label: 'Back to s1', consequence_markdown: 'Looping.', next_stage_id: 's1' },
              { choice_id: 'c4', label: 'Stay at s2', consequence_markdown: 'Looping.', next_stage_id: 's2' },
            ],
          },
        ],
      };
      expect(runWidgetAssetQaDryRun(badWalk, 'd1').ok).toBe(false);

      // 4. Failing ConceptCheck (secret explanation_summary leaked into prompt_markdown!)
      const secretSummary = 'SECRET_EXPLANATION_UNIQUE_TOKEN_9941_PRETOOLUSE_DENIES_BEFORE_EXECUTION';
      const leakyCc: WidgetAssetDocument = {
        asset_id: 'asset_cc_leaky',
        lesson_id: 'lesson_1',
        widget_kind: 'concept_check',
        title: 'Leaky Check',
        check_id: 'chk_leaky',
        check_kind: 'single_choice',
        task_statement_ids: ['1.5'],
        source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' }],
        prompt_markdown: `Hint leaked accidentally: ${secretSummary}. Which hook runs first?`,
        options: [
          { option_id: 'opt_k7m2p9x4', label: 'PreToolUse' },
          { option_id: 'opt_r3v8n5q2', label: 'PostToolUse' },
        ],
        server_only: {
          correct_option_ids: ['opt_k7m2p9x4'],
          per_option_rationales: {
            opt_k7m2p9x4: 'PreToolUse blocks before execution.',
            opt_r3v8n5q2: 'PostToolUse runs after execution.',
          },
          explanation_summary: secretSummary,
          grading_source_refs: [{ ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' }],
        },
      };
      expect(runWidgetAssetQaDryRun(leakyCc, 'd1').ok).toBe(false);
    });

    it('content-cli-qa-gates-F9: caps overlap_threshold at 0.5 and binds explicit overlap_threshold into canonical digest', () => {
      const baseFp = createSampleFingerprint(
        'eg_v1_2_q01',
        'An agentic workflow uses PreToolUse hooks to block refunds above the policy limit deterministically.'
      );
      expect(SampleQuestionFingerprintSchema.safeParse({ ...baseFp, overlap_threshold: 0.4 }).success).toBe(
        true
      );
      expect(SampleQuestionFingerprintSchema.safeParse({ ...baseFp, overlap_threshold: 0.5 }).success).toBe(
        true
      );
      expect(SampleQuestionFingerprintSchema.safeParse({ ...baseFp, overlap_threshold: 0.51 }).success).toBe(
        false
      );
      expect(SampleQuestionFingerprintSchema.safeParse({ ...baseFp, overlap_threshold: 1.0 }).success).toBe(
        false
      );

      const digestDefault = computeCanonicalSampleFingerprintsDigest([baseFp]);
      const digestTight = computeCanonicalSampleFingerprintsDigest([
        { ...baseFp, overlap_threshold: 0.35 },
      ]);
      expect(digestTight).not.toBe(digestDefault);
    });

    it('content-cli-qa-gates-F11 & F13: detects concept_check exact/cross-bank duplicates and scans retired items against sample fingerprints without false duplicate collisions', () => {
      const stem =
        'Your customer support orchestrator intercepts process_refund tool calls exceeding five hundred dollars with a PreToolUse hook before any backend payout runs.';
      const nearStem =
        'Your customer support orchestrator intercepts process_refund tool calls exceeding five hundred dollars with a PreToolUse hook before any backend payout executes.';
      const retiredSampleStem =
        'A retired assessment stem matching the excluded Exam Guide sample question about deterministic multi-agent coordination.';
      const sampleFp = createSampleFingerprint('eg_v1_2_retired', retiredSampleStem);

      const res = detectDuplicateAndSampleMatches(
        [
          { itemId: 'cc_exact', bank: 'concept_check', stem },
          { itemId: 'tt_exact', bank: 'topic_test', stem },
          { itemId: 'cc_near', bank: 'concept_check', stem: nearStem },
          {
            itemId: 'cc_peer_near',
            bank: 'concept_check',
            stem: `${nearStem} carefully`,
          },
          {
            itemId: 'tt_retired_copy',
            bank: 'topic_test',
            stem,
            retired: true,
          },
          {
            itemId: 'tt_retired_sample',
            bank: 'topic_test',
            stem: retiredSampleStem,
            retired: true,
          },
        ],
        { sampleFingerprints: [sampleFp] }
      );

      // Exact duplicate catches concept_check <-> topic_test, but NOT retired item!
      const exactGroup = res.exactDuplicates.find((d) => d.itemIds.includes('cc_exact'));
      expect(exactGroup?.itemIds).toEqual(['cc_exact', 'tt_exact']);

      // Cross-bank (concept_check, topic_test) near-duplicate detected
      expect(
        res.nearDuplicates.some(
          (p) =>
            (p.itemA === 'cc_near' && p.itemB === 'tt_exact') ||
            (p.itemA === 'tt_exact' && p.itemB === 'cc_near')
        )
      ).toBe(true);

      // (concept_check, concept_check) near-duplicate skipped
      expect(
        res.nearDuplicates.some(
          (p) =>
            (p.itemA === 'cc_near' && p.itemB === 'cc_peer_near') ||
            (p.itemA === 'cc_peer_near' && p.itemB === 'cc_near')
        )
      ).toBe(false);

      // Retired item still caught against Exam Guide sample fingerprints!
      expect(
        res.sampleMatches.some(
          (m) => m.itemId === 'tt_retired_sample' && m.sampleId === 'eg_v1_2_retired'
        )
      ).toBe(true);
    });

    it('content-cli-qa-gates-F12: catches trapped sub-cycles in ScenarioWalkthrough and reference_content precedence/divergence in ConfigInspector', () => {
      // 1. Trapped reachable sub-cycle even though choice c1 terminates immediately!
      const trappedWalk: WidgetAssetDocument = {
        asset_id: 'asset_walk_trapped_subcycle',
        lesson_id: 'lesson_1',
        widget_kind: 'scenario_walkthrough',
        title: 'Trapped Subcycle Walkthrough',
        task_statement_ids: ['1.4'],
        source_refs: [
          { ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' },
        ],
        stages: [
          {
            stage_id: 's1',
            prompt_markdown: 'Start stage',
            choices: [
              { choice_id: 'c_exit', label: 'Exit cleanly', consequence_markdown: 'Done.', next_stage_id: null },
              { choice_id: 'c_trap', label: 'Enter sub-cycle', consequence_markdown: 'Trapped.', next_stage_id: 's2' },
            ],
          },
          {
            stage_id: 's2',
            prompt_markdown: 'Trap A',
            choices: [
              { choice_id: 'c_2a', label: 'Go to s3', consequence_markdown: 'Loop.', next_stage_id: 's3' },
              { choice_id: 'c_2b', label: 'Stay s2', consequence_markdown: 'Loop.', next_stage_id: 's2' },
            ],
          },
          {
            stage_id: 's3',
            prompt_markdown: 'Trap B',
            choices: [
              { choice_id: 'c_3a', label: 'Back to s2', consequence_markdown: 'Loop.', next_stage_id: 's2' },
              { choice_id: 'c_3b', label: 'Stay s3', consequence_markdown: 'Loop.', next_stage_id: 's3' },
            ],
          },
        ],
      };
      const walkRes = runWidgetAssetQaDryRun(trappedWalk, 'd1');
      expect(walkRes.ok).toBe(false);
      expect(walkRes.errors.some((e) => /s2|s3|cycle|terminat/i.test(e))).toBe(true);

      // 2. ConfigInspector: tab.reference_content invalid JSON overrides valid reference_solution (production precedence!)
      const validMcp = JSON.stringify({
        mcpServers: {
          orders: { command: 'node', args: ['server.js'], env: { API_KEY: '${ORDERS_API_KEY}' } },
        },
      });
      const brokenTabRef: WidgetAssetDocument = {
        asset_id: 'asset_cfg_tab_ref_broken',
        lesson_id: 'lesson_1',
        widget_kind: 'config_inspector',
        title: 'Broken Tab Ref',
        task_statement_ids: ['2.4'],
        source_refs: [
          { ref_type: 'section_key', ref_value: 'claude-code/mcp#project-scope', scope_constraint: 'standard' },
        ],
        config_format: 'json',
        tabs: [
          {
            id: 'mcp',
            label: '.mcp.json',
            file_kind: 'mcp_json',
            language: 'json',
            content: validMcp,
            reference_content: '{ broken json',
          },
        ],
        validation_rules: [],
        reference_solution: { mcp: validMcp },
      };
      const cfgRes = runWidgetAssetQaDryRun(brokenTabRef, 'd2');
      expect(cfgRes.ok).toBe(false);
      expect(cfgRes.errors.some((e) => /validateConfig|conflict|diverg/i.test(e))).toBe(true);

      // 3. ConfigInspector: divergent valid reference_solution vs tab.reference_content fails QA
      const divergentValidMcp = JSON.stringify({
        mcpServers: {
          billing: { command: 'node', args: ['billing.js'], env: { API_KEY: '${BILLING_API_KEY}' } },
        },
      });
      const divergentCfg: WidgetAssetDocument = {
        ...brokenTabRef,
        asset_id: 'asset_cfg_divergent',
        tabs: [{ ...brokenTabRef.tabs[0], reference_content: divergentValidMcp }],
        reference_solution: { mcp: validMcp },
      };
      const divRes = runWidgetAssetQaDryRun(divergentCfg, 'd2');
      expect(divRes.ok).toBe(false);
      expect(divRes.errors.some((e) => /conflict|reference_content|reference_solution/i.test(e))).toBe(
        true
      );
    });
  });
});
