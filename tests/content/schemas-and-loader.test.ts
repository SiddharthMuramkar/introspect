import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeCanonicalSha256,
  computeItemContentSha256,
  computeLessonBundleSha256,
  computeReleaseManifestHash,
} from '@/lib/content/hash';
import {
  AdjudicationRecordSchema,
  CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS,
  DISTRACTOR_FLAW_TYPES,
  MockExamItemSchema,
  MockExamManifestSchema,
  OpaqueOptionIdSchema,
  SyllabusSchema,
  TopicTestItemSchema,
  TopicTestSchema,
  WidgetAssetSchema,
} from '@/lib/content/schemas';
import { loadContentRelease } from '@/lib/content/loader';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function makeValidTopicTestItem(overrides: Record<string, unknown> = {}) {
  return {
    item_id: 'item_tt_d1_t3_test_v1',
    content_version: 1,
    slot_id: 'slot_tt_d1_t3_test',
    primary_task_statement_id: '1.5',
    secondary_task_statement_ids: ['1.4'],
    difficulty: 'applied',
    stem_markdown:
      'A support agent must deterministically block refund tool calls above $500 before execution. Which Agent SDK mechanism enforces this without relying on prompt compliance?',
    options: [
      {
        option_id: 'opt_k7m2p9x4',
        text_markdown:
          'Return permissionDecision: "deny" from a PreToolUse hook matched to process_refund when amount_usd > 500.',
        distractor_flaw_type: null,
      },
      {
        option_id: 'opt_r3v8n5q2',
        text_markdown:
          'Add an uppercase warning in the system prompt instructing Claude never to approve refunds over $500.',
        distractor_flaw_type: 'probabilistic_vs_deterministic',
      },
      {
        option_id: 'opt_m9c4w6t8',
        text_markdown:
          'Configure a PostToolUse hook to inspect the completed refund receipt and ask Claude to reverse it.',
        distractor_flaw_type: 'wrong_scope_or_precedence',
      },
      {
        option_id: 'opt_z2h6b8j5',
        text_markdown:
          'Set refund_cap_usd in tool_choice so the Messages API blocks refunds exceeding $500 automatically.',
        distractor_flaw_type: 'invented_or_misnamed_mechanic',
      },
    ],
    answer_key: {
      correct_option_id: 'opt_k7m2p9x4',
      per_option_rationales: {
        opt_k7m2p9x4:
          'PreToolUse intercepts the tool invocation before side effects occur and enforces a deterministic deny decision.',
        opt_r3v8n5q2:
          'Prompt instructions are probabilistic and have a non-zero compliance failure rate for financial controls.',
        opt_m9c4w6t8:
          'PostToolUse fires only after the refund tool has already executed, which is too late to prevent payout.',
        opt_z2h6b8j5:
          'tool_choice does not support arbitrary business-rule fields such as refund_cap_usd.',
      },
      explanation_summary:
        'Use PreToolUse with permissionDecision: "deny" for deterministic pre-execution policy enforcement.',
      grading_source_refs: [
        {
          ref_type: 'section_key',
          ref_value: 'agent-sdk/hooks#add-context-and-block-a-tool',
          scope_constraint: 'standard',
        },
      ],
    },
    ...overrides,
  };
}

describe('Canonical hashing & typed YAML content schemas', () => {
  it('computes key-order-invariant canonical SHA-256 and changes lesson bundle hash when any referenced widget asset changes', () => {
    const hashA = computeCanonicalSha256({ b: 2, a: { y: true, x: [1, 2] } });
    const hashB = computeCanonicalSha256({ a: { x: [1, 2], y: true }, b: 2 });
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).toBe(hashB);

    const lesson = { lesson_id: 'l1', title: 'Hooks Lab', teaching_beats: [{ beat_id: 'b1' }] };
    const asset1 = { asset_id: 'a1', title: 'Sim', initial_state: { limit: 500 } };
    const asset2 = { asset_id: 'a2', title: 'Check', prompt: 'Why?' };

    const bundleOrder1 = computeLessonBundleSha256(lesson, [asset1, asset2]);
    const bundleOrder2 = computeLessonBundleSha256(lesson, [asset2, asset1]);
    expect(bundleOrder1).toBe(bundleOrder2);

    const mutatedAssetBundle = computeLessonBundleSha256(lesson, [
      { ...asset1, initial_state: { limit: 400 } },
      asset2,
    ]);
    expect(mutatedAssetBundle).not.toBe(bundleOrder1);
  });

  it('rejects hinting option_ids and accepts opaque non-hinting option_ids', () => {
    const validIds = ['opt_k7m2p9x4', 'opt_r3v8n5q2', 'x9q4m2b7', 'v4p8n2w6'];
    for (const id of validIds) {
      expect(OpaqueOptionIdSchema.safeParse(id).success).toBe(true);
    }

    const hintingIds = [
      'a',
      'b',
      '1',
      'opt_a',
      'opt_b',
      'opt_1',
      'option_a',
      'option_2',
      'choice_c',
      'correct',
      'answer',
      'opt_correct_1',
      'opt_answer_x9',
      'wrong_option',
      'distractor_99',
      'opt_true_123',
      'opt_false_456',
      'aaaaaa',
    ];
    for (const badId of hintingIds) {
      expect(
        OpaqueOptionIdSchema.safeParse(badId).success,
        `expected hinting option_id "${badId}" to be rejected`
      ).toBe(false);
    }
  });

  it('enforces all 6 canonical distractor flaw types on wrong options and forbids flaw types on the correct option', () => {
    expect(DISTRACTOR_FLAW_TYPES).toEqual([
      'probabilistic_vs_deterministic',
      'over_engineering',
      'invented_or_misnamed_mechanic',
      'wrong_scope_or_precedence',
      'broken_error_or_escalation_handling',
      'context_sla_or_isolation_mismatch',
    ]);

    const validTest = {
      form_id: 'tt-test-1',
      stable_form_id: 'tt-test-1',
      form_kind: 'topic_test',
      form_role: 'end_of_topic',
      topic_id: 'topic-1-3',
      title: 'Topic Test 1.3',
      slug: 'tt-test-1',
      display_order: 1,
      items: [makeValidTopicTestItem()],
    };
    expect(TopicTestSchema.safeParse(validTest).success).toBe(true);

    // Invalid flaw type must fail
    const badFlawItem = makeValidTopicTestItem();
    (badFlawItem.options as Array<Record<string, unknown>>)[1].distractor_flaw_type = 'made_up_flaw';
    expect(TopicTestSchema.safeParse({ ...validTest, items: [badFlawItem] }).success).toBe(false);

    // Missing flaw type on a wrong option must fail
    const missingFlawItem = makeValidTopicTestItem();
    (missingFlawItem.options as Array<Record<string, unknown>>)[1].distractor_flaw_type = null;
    expect(TopicTestSchema.safeParse({ ...validTest, items: [missingFlawItem] }).success).toBe(
      false
    );

    // Non-null flaw type on the correct option must fail
    const flawOnCorrectItem = makeValidTopicTestItem();
    (flawOnCorrectItem.options as Array<Record<string, unknown>>)[0].distractor_flaw_type =
      'over_engineering';
    expect(TopicTestSchema.safeParse({ ...validTest, items: [flawOnCorrectItem] }).success).toBe(
      false
    );
  });

  it('requires stable slot_id on Topic Tests and validates supersedes reviewer confirmation rules', () => {
    const baseTest = {
      form_id: 'tt-test-2',
      stable_form_id: 'tt-test-2',
      form_kind: 'topic_test',
      form_role: 'end_of_topic',
      topic_id: 'topic-1-3',
      title: 'Topic Test 1.3',
      slug: 'tt-test-2',
      display_order: 1,
    };

    // Missing slot_id on Topic Test must fail
    const noSlot = makeValidTopicTestItem({ slot_id: undefined });
    expect(TopicTestSchema.safeParse({ ...baseTest, items: [noSlot] }).success).toBe(false);

    // equivalent_refresh WITHOUT confirmed_by / confirmed_at must fail
    const unconfirmedRefresh = makeValidTopicTestItem({
      supersedes: {
        item_id: 'item_tt_d1_t3_test_v0',
        reason: 'equivalent_refresh',
      },
    });
    expect(
      TopicTestSchema.safeParse({ ...baseTest, items: [unconfirmedRefresh] }).success
    ).toBe(false);

    // equivalent_refresh WITH confirmed_by & confirmed_at succeeds
    const confirmedRefresh = makeValidTopicTestItem({
      supersedes: {
        item_id: 'item_tt_d1_t3_test_v0',
        reason: 'equivalent_refresh',
        confirmed_by: 'reviewer@introspect.test',
        confirmed_at: '2026-12-23T10:00:00Z',
      },
    });
    expect(TopicTestSchema.safeParse({ ...baseTest, items: [confirmedRefresh] }).success).toBe(
      true
    );

    // Self-supersede must fail
    const selfSupersede = makeValidTopicTestItem({
      supersedes: {
        item_id: 'item_tt_d1_t3_test_v1',
        reason: 'objective_changed',
      },
    });
    expect(TopicTestSchema.safeParse({ ...baseTest, items: [selfSupersede] }).success).toBe(false);
  });

  it('enforces full syllabus 100% weight sum and 30 Task Statements while allowing explicit subset fixtures', () => {
    const partialSyllabus = {
      course_id: 'ccar-f-v1.2',
      title: 'CCA-F Course',
      exam_code: 'CCA-F',
      exam_guide_version: '1.2',
      summary: 'Course summary',
      exam_domains: [
        { domain_id: 'd1', title: 'Agentic Architecture', weight_percent: 27, display_order: 1 },
      ],
      task_statements: [
        {
          task_statement_id: '1.4',
          domain_id: 'd1',
          title: 'Workflows',
          description: 'Enforce workflows',
          exam_guide_version: '1.2',
          is_v1_2_addition: false,
          display_order: 4,
        },
      ],
      topics: [
        {
          topic_id: 'topic-1-3',
          domain_id: 'd1',
          title: 'Workflow Enforcement',
          summary: 'Hooks & handoffs',
          task_statement_ids: ['1.4'],
          display_order: 3,
        },
      ],
      out_of_scope_rules: [
        {
          rule_id: 'sec17_streaming',
          title: 'Streaming & SSE',
          section_ref: 'CCAR-F v1.2 §17',
          description: 'Streaming event formats are out of scope.',
          redirect_concept: 'Agentic loop stop_reason handling (Task Statement 1.1)',
          keywords: ['sse', 'text/event-stream'],
        },
      ],
    };

    // Default syllabus_scope is 'full', so partial syllabus MUST fail
    expect(SyllabusSchema.safeParse(partialSyllabus).success).toBe(false);

    // Explicit syllabus_scope: 'subset' succeeds for partial fixture
    expect(
      SyllabusSchema.safeParse({ ...partialSyllabus, syllabus_scope: 'subset' }).success
    ).toBe(true);

    // Full 5-domain (27/18/20/20/15 = 100%) + 30 Task Statements passes default 'full' mode
    const fullDomains = [
      { domain_id: 'd1', title: 'Domain 1', weight_percent: 27, display_order: 1 },
      { domain_id: 'd2', title: 'Domain 2', weight_percent: 18, display_order: 2 },
      { domain_id: 'd3', title: 'Domain 3', weight_percent: 20, display_order: 3 },
      { domain_id: 'd4', title: 'Domain 4', weight_percent: 20, display_order: 4 },
      { domain_id: 'd5', title: 'Domain 5', weight_percent: 15, display_order: 5 },
    ];
    const fullTaskStatements = CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS.map((tsId, idx) => ({
      task_statement_id: tsId,
      domain_id: `d${tsId.split('.')[0]}`,
      title: `Task Statement ${tsId}`,
      description: `Official CCAR-F v1.2 objective ${tsId}`,
      exam_guide_version: '1.2',
      is_v1_2_addition: tsId === '3.1' || tsId === '3.6' || tsId === '5.1',
      display_order: idx + 1,
    }));
    const fullSyllabus = {
      ...partialSyllabus,
      exam_domains: fullDomains,
      task_statements: fullTaskStatements,
    };
    expect(SyllabusSchema.safeParse(fullSyllabus).success).toBe(true);

    // Full syllabus with weights summing to 99% MUST fail
    const badWeights = fullDomains.map((d) =>
      d.domain_id === 'd5' ? { ...d, weight_percent: 14 } : d
    );
    expect(SyllabusSchema.safeParse({ ...fullSyllabus, exam_domains: badWeights }).success).toBe(
      false
    );
  });

  it('validates all 5 Interactive Widget asset kinds and rejects broken internal references', () => {
    const base = {
      lesson_id: 'topic-1-3-lesson-3',
      title: 'Widget Asset',
      task_statement_ids: ['1.5'],
      source_refs: [
        { ref_type: 'section_key', ref_value: 'agent-sdk/hooks#how-hooks-work', scope_constraint: 'standard' },
      ],
    };

    expect(
      WidgetAssetSchema.safeParse({
        ...base,
        asset_id: 'a_cfg',
        widget_kind: 'config_inspector',
        config_format: 'json',
        tabs: [
          { id: 'hooks', label: 'hooks.json', file_kind: 'hooks_json', language: 'json', content: '{}' },
        ],
      }).success
    ).toBe(true);

    expect(
      WidgetAssetSchema.safeParse({
        ...base,
        asset_id: 'a_diag',
        widget_kind: 'architecture_diagram',
        layout: 'dag_lr',
        nodes: [
          { id: 'agent', label: 'Agent', role: 'agent' },
          { id: 'hook', label: 'PreToolUse', role: 'hook' },
        ],
        edges: [{ from: 'agent', to: 'hook', label: 'intercept', kind: 'deny' }],
      }).success
    ).toBe(true);

    // Broken edge referencing unknown node must fail
    expect(
      WidgetAssetSchema.safeParse({
        ...base,
        asset_id: 'a_diag_bad',
        widget_kind: 'architecture_diagram',
        layout: 'dag_lr',
        nodes: [
          { id: 'agent', label: 'Agent', role: 'agent' },
          { id: 'hook', label: 'PreToolUse', role: 'hook' },
        ],
        edges: [{ from: 'agent', to: 'missing_node', label: 'intercept', kind: 'deny' }],
      }).success
    ).toBe(false);

    expect(
      WidgetAssetSchema.safeParse({
        ...base,
        asset_id: 'a_walk',
        widget_kind: 'scenario_walkthrough',
        stages: [
          {
            stage_id: 's1',
            prompt_markdown: 'Choose how to block over-limit refunds.',
            choices: [
              { choice_id: 'c1', label: 'PreToolUse deny', consequence_markdown: 'Blocked cleanly.', next_stage_id: null },
              { choice_id: 'c2', label: 'Prompt only', consequence_markdown: 'Non-deterministic.', next_stage_id: null },
            ],
          },
        ],
      }).success
    ).toBe(true);

    // Broken next_stage_id must fail
    expect(
      WidgetAssetSchema.safeParse({
        ...base,
        asset_id: 'a_walk_bad',
        widget_kind: 'scenario_walkthrough',
        stages: [
          {
            stage_id: 's1',
            prompt_markdown: 'Choose how to block over-limit refunds.',
            choices: [
              { choice_id: 'c1', label: 'PreToolUse deny', consequence_markdown: 'Blocked.', next_stage_id: 'nonexistent' },
              { choice_id: 'c2', label: 'Prompt only', consequence_markdown: 'Risky.', next_stage_id: null },
            ],
          },
        ],
      }).success
    ).toBe(false);
  });

  it('enforces positive integer time_limit_seconds and mutually exclusive scenarios/items on Mock Exam manifests', () => {
    const baseManifest = {
      form_id: 'mock-timer-test',
      stable_form_id: 'mock-timer-test',
      form_kind: 'mock_exam' as const,
      form_role: 'mock' as const,
      title: 'Timer & Shape Test Mock',
      slug: 'mock-timer-test',
      display_order: 1,
    };
    // Direct schema accepts any positive integer time_limit_seconds (contract timer is enforced by exam-aware loader/validator)
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: 3600,
        scenarios: ['scenarios/s1.yaml'],
      }).success
    ).toBe(true);
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: 7200,
        scenarios: ['scenarios/s1.yaml'],
      }).success
    ).toBe(true);
    // Rejects zero, negative, and non-integer time_limit_seconds
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: 0,
        scenarios: ['scenarios/s1.yaml'],
      }).success
    ).toBe(false);
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: -60,
        scenarios: ['scenarios/s1.yaml'],
      }).success
    ).toBe(false);
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: 90.5,
        scenarios: ['scenarios/s1.yaml'],
      }).success
    ).toBe(false);
    // Rejects neither scenarios nor items
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: 7200,
      }).success
    ).toBe(false);
  });

  it('loads and validates the Milestone 1 fixture slice with exact approval hashes and rejects tampered widget assets', async () => {
    const loaded = await loadContentRelease({ dir: MILESTONE_1_DIR });

    expect(loaded.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(loaded.syllabus.exam_domains).toHaveLength(1);
    expect(loaded.syllabus.topics.map((t) => t.topic_id)).toEqual(['topic-1-3']);
    expect(loaded.lessons).toHaveLength(1);
    expect(loaded.lessons[0].lesson.lesson_id).toBe('topic-1-3-lesson-3');
    expect(loaded.lessons[0].assets.length).toBeGreaterThanOrEqual(1);
    expect(loaded.topicTests).toHaveLength(1);
    expect(loaded.topicTests[0].form_id).toBe('tt-1-3-end');
    expect(loaded.topicTests[0].items).toHaveLength(6);
    expect(loaded.mockExams).toHaveLength(1);
    expect(loaded.mockExams[0].form_id).toBe('mock-1-fixture');
    expect(loaded.mockExams[0].scenarios).toHaveLength(1);
    expect(loaded.mockExams[0].scenarios![0].archetype).toBe('A1');

    // Verify all 6 canonical distractor flaw types are exercised in Milestone 1 fixtures
    const seenFlawTypes = new Set<string>();
    for (const item of loaded.topicTests[0].items) {
      expect(computeItemContentSha256(item)).toMatch(/^[a-f0-9]{64}$/);
      for (const opt of item.options) {
        if (opt.distractor_flaw_type) seenFlawTypes.add(opt.distractor_flaw_type);
      }
    }
    expect([...seenFlawTypes].sort()).toEqual([...DISTRACTOR_FLAW_TYPES].sort());

    // Tampering with a referenced widget asset MUST invalidate the Lesson's approval hash!
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t26-tamper-'));
    try {
      await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });
      const simAssetPath = path.join(tmpDir, 'assets/asset_ex1_hook_lifecycle_sim.yaml');
      const raw = await fs.readFile(simAssetPath, 'utf8');
      await fs.writeFile(simAssetPath, raw.replace('500', '501'), 'utf8');

      await expect(loadContentRelease({ dir: tmpDir })).rejects.toThrow(
        /approval.*content_sha256|hash mismatch/i
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports split public --dir and private --private-dir graded content loading', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t26-split-'));
    const pubDir = path.join(tmpRoot, 'public');
    const privDir = path.join(tmpRoot, 'private');
    try {
      await fs.cp(MILESTONE_1_DIR, pubDir, { recursive: true });
      await fs.mkdir(privDir, { recursive: true });

      // Move graded banks + approvals into private dir
      await fs.rename(path.join(pubDir, 'topic-tests'), path.join(privDir, 'topic-tests'));
      await fs.rename(path.join(pubDir, 'mock-exams'), path.join(privDir, 'mock-exams'));
      await fs.rename(path.join(pubDir, 'approvals.yaml'), path.join(privDir, 'approvals.yaml'));

      const baseline = await loadContentRelease({ dir: MILESTONE_1_DIR });
      const splitLoaded = await loadContentRelease({ dir: pubDir, privateDir: privDir });

      expect(splitLoaded.manifestHash).toBe(baseline.manifestHash);
      expect(splitLoaded.topicTests[0].items).toHaveLength(6);
      expect(splitLoaded.mockExams[0].scenarios).toHaveLength(1);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('widgets-runtime-F9: enforces single correct_option_id and required code_snippet on spot_the_bug ConceptCheckAssetSchema', () => {
    const baseSpot = {
      asset_id: 'asset_spot_bug_check',
      lesson_id: 'topic-1-1-lesson-1',
      widget_kind: 'concept_check' as const,
      title: 'Spot the Bug Check',
      check_id: 'chk_spot_bug_01',
      check_kind: 'spot_the_bug' as const,
      task_statement_ids: ['1.1'],
      source_refs: [
        { ref_type: 'section_key' as const, ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' as const },
      ],
      prompt_markdown: 'Find the bug in the PreToolUse hook snippet below.',
      code_snippet: 'export function hook() { return { allow: true }; }',
      options: [
        { option_id: 'opt_k7m2p9x4', label: 'Option one' },
        { option_id: 'opt_r3v8n5q2', label: 'Option two' },
      ],
      server_only: {
        correct_option_ids: ['opt_k7m2p9x4'],
        per_option_rationales: {
          opt_k7m2p9x4: 'This identifies the exact bug in the hook return payload.',
          opt_r3v8n5q2: 'This does not address the invalid return schema.',
        },
        explanation_summary: 'PreToolUse hooks must return hookSpecificOutput with permissionDecision.',
        grading_source_refs: [
          { ref_type: 'section_key' as const, ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' as const },
        ],
      },
    };

    expect(WidgetAssetSchema.safeParse(baseSpot).success).toBe(true);

    // Missing code_snippet on spot_the_bug MUST fail schema validation
    const withoutSnippet = { ...baseSpot, code_snippet: undefined };
    expect(WidgetAssetSchema.safeParse(withoutSnippet).success).toBe(false);

    // Multiple correct_option_ids on spot_the_bug MUST fail schema validation
    const multiCorrect = {
      ...baseSpot,
      server_only: {
        ...baseSpot.server_only,
        correct_option_ids: ['opt_k7m2p9x4', 'opt_r3v8n5q2'],
      },
    };
    expect(WidgetAssetSchema.safeParse(multiCorrect).success).toBe(false);
  });

  it('content-cli-qa-gates-F3: enforces accepted adjudication resolutions allowlist, rule_id, and asset section_17_boundary_note', () => {
    for (const badRes of ['rejected', 'needs_rewrite', 'blocked', 'pending']) {
      const parsed = AdjudicationRecordSchema.safeParse({
        category: 'near_duplicate',
        resolution: badRes,
        reviewer: 'lead@introspect.test',
        adjudicated_at: '2026-12-23T12:00:00Z',
        rationale: 'Not ready yet.',
      });
      expect(parsed.success, `expected resolution="${badRes}" to be rejected`).toBe(false);
    }

    for (const goodRes of [
      'resolved',
      'accepted',
      'confirmed',
      'kept_distinct',
      'scope_boundary_approved',
      'approved',
      'key_confirmed',
    ]) {
      const parsed = AdjudicationRecordSchema.safeParse({
        category: 'section_17_scope',
        resolution: goodRes,
        reviewer: 'lead@introspect.test',
        adjudicated_at: '2026-12-23T12:00:00Z',
        rationale: 'Reviewed and confirmed boundary note.',
        rule_id: 'sec17_third_party_cloud_providers',
        related_target_id: 'asset_demo_1',
      });
      expect(parsed.success, `expected resolution="${goodRes}" to be accepted`).toBe(true);
    }

    // Widget asset accepts optional section_17_boundary_note
    const assetWithNote = WidgetAssetSchema.safeParse({
      asset_id: 'a_diag_boundary',
      lesson_id: 'topic-1-3-lesson-3',
      widget_kind: 'architecture_diagram',
      title: 'Diagram',
      task_statement_ids: ['1.5'],
      source_refs: [
        { ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' },
      ],
      section_17_boundary_note: 'Explicit boundary contrast note.',
      layout: 'dag_lr',
      nodes: [
        { id: 'a', label: 'A', role: 'agent' },
        { id: 'b', label: 'B', role: 'hook' },
      ],
      edges: [{ from: 'a', to: 'b', label: 'call', kind: 'data' }],
    });
    expect(assetWithNote.success).toBe(true);
  });

  it('content-cli-qa-gates-F2: includes non-empty blind_solve_reviews in manifestHash while preserving byte-identical hashes when empty/omitted', () => {
    const baseInput = {
      version_label: 'v1',
      syllabus: { course_id: 'c1' },
      lessons: [],
      topic_tests: [],
      mock_exams: [],
      approvals: [],
    };
    const withoutReviews = computeReleaseManifestHash(baseInput);
    const withEmptyReviews = computeReleaseManifestHash({
      ...baseInput,
      blind_solve_reviews: [],
    });
    expect(withEmptyReviews).toBe(withoutReviews);

    const reviewA = {
      item_id: 'item_1',
      content_sha256: 'a'.repeat(64),
      reviewer: 'solver@introspect.test',
      solved_at: '2026-12-23T12:00:00Z',
      selected_option_id: 'opt_k7m2p9x4',
      blind_solve_status: 'agreed',
    };
    const withReviewA = computeReleaseManifestHash({
      ...baseInput,
      blind_solve_reviews: [reviewA],
    });
    const withReviewB = computeReleaseManifestHash({
      ...baseInput,
      blind_solve_reviews: [{ ...reviewA, blind_solve_status: 'disagreement' }],
    });
    expect(withReviewA).not.toBe(withoutReviews);
    expect(withReviewB).not.toBe(withReviewA);
  });

  it('content-cli-qa-gates-F13: rejects duplicate active slot_id declared on Mock Exam items colliding with Topic Test or another Mock Exam item', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-f13-slot-'));
    try {
      await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });
      const scenPath = path.join(tmpDir, 'mock-exams/mock-1-fixture/scenarios/s1.yaml');
      const raw = await fs.readFile(scenPath, 'utf8');
      // Replace first mock item's slot_id: null with Topic Test's active slot_id
      const mutated = raw.replace('    slot_id: null', '    slot_id: slot_tt_d1_t3_01');
      expect(mutated).not.toBe(raw);
      await fs.writeFile(scenPath, mutated, 'utf8');

      await expect(loadContentRelease({ dir: tmpDir, requireApprovals: false })).rejects.toThrow(
        /duplicate active slot_id/i
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('Issue #112: validates TopicTestSchema after_lesson_id and loader cross-references (same topic only)', async () => {
    const baseTest = {
      form_id: 'tt-1-2-mid',
      stable_form_id: 'tt-1-2-mid',
      form_kind: 'topic_test' as const,
      form_role: 'mid_topic' as const,
      topic_id: 'topic-1-2',
      title: 'Mid-topic check',
      slug: 'tt-1-2-mid',
      display_order: 1,
      description: 'Mid-topic checkpoint',
      items: [makeValidTopicTestItem()],
    };

    // Valid on mid_topic with after_lesson_id
    expect(
      TopicTestSchema.safeParse({ ...baseTest, after_lesson_id: 'topic-1-2-lesson-2' }).success
    ).toBe(true);

    // Rejected on end_of_topic
    const endWithAfter = TopicTestSchema.safeParse({
      ...baseTest,
      form_id: 'tt-1-2-end',
      stable_form_id: 'tt-1-2-end',
      form_role: 'end_of_topic',
      after_lesson_id: 'topic-1-2-lesson-2',
    });
    expect(endWithAfter.success).toBe(false);

    // Loader rejects unknown after_lesson_id
    const tmpUnknown = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-112-unknown-'));
    try {
      await fs.cp(MILESTONE_1_DIR, tmpUnknown, { recursive: true });
      const ttPath = path.join(tmpUnknown, 'topic-tests/tt-1-3-end.yaml');
      const raw = await fs.readFile(ttPath, 'utf8');
      const mutated = raw
        .replace('form_role: end_of_topic', 'form_role: mid_topic\nafter_lesson_id: topic-1-3-lesson-999');
      await fs.writeFile(ttPath, mutated, 'utf8');
      await expect(
        loadContentRelease({ dir: tmpUnknown, requireApprovals: false })
      ).rejects.toThrow(/unknown after_lesson_id/i);
    } finally {
      await fs.rm(tmpUnknown, { recursive: true, force: true });
    }

    // Loader accepts valid after_lesson_id in same Topic and includes it in manifestHash
    const tmpValid = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-112-valid-'));
    try {
      await fs.cp(MILESTONE_1_DIR, tmpValid, { recursive: true });
      const ttPath = path.join(tmpValid, 'topic-tests/tt-1-3-end.yaml');
      const raw = await fs.readFile(ttPath, 'utf8');
      const withoutAfter = await loadContentRelease({ dir: tmpValid, requireApprovals: false });
      const mutated = raw.replace(
        'form_role: end_of_topic',
        'form_role: mid_topic\nafter_lesson_id: topic-1-3-lesson-3'
      );
      await fs.writeFile(ttPath, mutated, 'utf8');
      const withAfter = await loadContentRelease({ dir: tmpValid, requireApprovals: false });
      expect(withAfter.topicTests[0].after_lesson_id).toBe('topic-1-3-lesson-3');
      expect(withAfter.manifestHash).not.toBe(withoutAfter.manifestHash);
    } finally {
      await fs.rm(tmpValid, { recursive: true, force: true });
    }
  });

  it('Issue #221: omits pick_count and correct_option_ids on single-answer items (preserving exact item hash) and parses valid pick-2 items', () => {
    const rawSingle = makeValidTopicTestItem();
    const parsedSingle = TopicTestItemSchema.parse(rawSingle);
    expect('pick_count' in parsedSingle).toBe(false);
    expect('correct_option_ids' in parsedSingle.answer_key).toBe(false);
    expect(computeItemContentSha256(parsedSingle as Record<string, unknown>)).toBe(
      computeItemContentSha256(
        TopicTestItemSchema.parse(structuredClone(rawSingle)) as Record<string, unknown>
      )
    );

    const pick2 = {
      ...rawSingle,
      item_id: 'demof-q-schema-01',
      slot_id: 'demof-slot-schema-01',
      primary_task_statement_id: 'demof-ts-1',
      secondary_task_statement_ids: [],
      pick_count: 2 as const,
      stem_markdown:
        'A refund guard workflow validates requests before executing tools. Which two practices enforce deterministic rules? Choose two.',
      options: [
        { ...rawSingle.options[0], distractor_flaw_type: null },
        { ...rawSingle.options[1], distractor_flaw_type: 'probabilistic_vs_deterministic' as const },
        { ...rawSingle.options[2], distractor_flaw_type: null },
        { ...rawSingle.options[3], distractor_flaw_type: 'invented_or_misnamed_mechanic' as const },
      ],
      answer_key: {
        ...rawSingle.answer_key,
        correct_option_id: 'opt_k7m2p9x4',
        correct_option_ids: ['opt_k7m2p9x4', 'opt_m9c4w6t8'],
      },
    };
    const parsedPick2 = TopicTestItemSchema.parse(pick2);
    expect(parsedPick2.pick_count).toBe(2);
    expect(parsedPick2.answer_key.correct_option_ids).toEqual(['opt_k7m2p9x4', 'opt_m9c4w6t8']);
    expect(MockExamItemSchema.safeParse({ ...pick2, slot_id: null }).success).toBe(true);
  });
});
