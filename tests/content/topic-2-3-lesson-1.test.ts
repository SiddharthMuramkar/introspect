import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import { loadContentRelease } from '@/lib/content/loader';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';

const REAL_CONTENT_DIR = path.resolve(process.cwd(), 'content');

const DOMAIN_2_BANNED_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['deterministic', /\bdeterministic\w*\b/i],
  ['probabilistic', /\bprobabilistic\w*\b/i],
  ['canonical', /\bcanonical\w*\b/i],
  ['orthogonal', /\borthogonal\w*\b/i],
  ['brittle', /\bbrittle\w*\b/i],
  ['harness', /\bharness\w*\b/i],
  ['$0', /(?<!\w)\$0(?![\d,])/],
  ['DAG', /\bDAG\b/],
  ['archetype', /\barchetype\w*\b/i],
  ['tokens', /\btokens?\b/i],
  ['version', /\bv\d+\.\d+(?:\.\d+)?\b/i],
  ['TS_ID', /\bTS\s+[1-5]\./],
  ['internal_id', /\b(?:beat_\d|asset_d\d|opt_[a-z0-9]{6}|topic-\d-\d|chk_d\d|sec17)\b/i],
  ['synced', /\bsynced\b/i],
];

async function loadTopic23Lesson1() {
  const loaded = await loadContentRelease({
    dir: REAL_CONTENT_DIR,
    publicOnly: true,
    requireApprovals: false,
  });
  const bundle = loaded.lessons.find((b) => b.lesson.lesson_id === 'topic-2-3-lesson-1');
  if (!bundle) {
    throw new Error('Missing lesson bundle topic-2-3-lesson-1');
  }
  return bundle;
}

describe('topic-2-3-lesson-1 content audit regressions (F3, F5, F6)', () => {
  it('F3: compiles ~/.claude.json tab in asset_d2_t3_l1_mcp_config_inspector as claude_json and passes QA dry-run', async () => {
    const bundle = await loadTopic23Lesson1();
    const inspector = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d2_t3_l1_mcp_config_inspector'
    )?.asset;
    expect(inspector?.widget_kind).toBe('config_inspector');
    if (inspector?.widget_kind !== 'config_inspector') return;

    const projectTab = inspector.tabs.find((t) => t.id === 'project_mcp_json');
    const userTab = inspector.tabs.find((t) => t.id === 'user_claude_mcp');
    expect(projectTab?.file_kind).toBe('mcp_json');
    expect(userTab?.path).toBe('~/.claude.json');
    expect(userTab?.file_kind).toBe('claude_json');

    const compiled = compileAuthoredWidgetAsset({
      asset: inspector,
      sessionId: 'test_session_d2_t3_l1',
      citationIndices: [1],
    });
    const compiledTabs = compiled.state.tabs as Array<{
      id: string;
      fileKind: string;
      format: string;
    }>;
    expect(compiledTabs.find((t) => t.id === 'project_mcp_json')?.format).toBe('mcp_json');
    expect(compiledTabs.find((t) => t.id === 'user_claude_mcp')?.format).toBe('claude_json');
    expect(compiledTabs.find((t) => t.id === 'user_claude_mcp')?.fileKind).toBe('claude_json');

    const dryRun = runWidgetAssetQaDryRun(inspector, 'd2');
    expect(dryRun.ok, dryRun.errors.join('; ')).toBe(true);
    expect(dryRun.errors).toEqual([]);
  });

  it('F5: aligns Beat 2 and Beat 3 check_goal and Beat 2 try_it with actual shared-surface validation behavior', async () => {
    const bundle = await loadTopic23Lesson1();
    const inspector = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d2_t3_l1_mcp_config_inspector'
    )?.asset;
    expect(inspector?.widget_kind).toBe('config_inspector');
    if (inspector?.widget_kind !== 'config_inspector') return;

    // Ground truth on the shared inspector (#143 Step-scoped validation): fixing ONLY the two
    // hardcoded credentials in Step 2 passes Step 2 cleanly while tucking Step 3 transport errors
    // into otherStepDiagnostics.
    const step2Files: Record<string, string> = {};
    for (const tab of inspector.tabs) {
      step2Files[tab.id] = tab.content
        .replace('ghp_demoTokenForConfigLab987654', '${TRACKER_API_TOKEN}')
        .replace('sk-demoPersonalKey1234567890', '${NOTES_API_KEY}');
    }
    const step2Validation = validateConfigFiles({
      files: step2Files,
      tabs: inspector.tabs.map((tab) => ({
        id: tab.id,
        label: tab.label,
        path: tab.path,
        fileKind: tab.file_kind,
        content: tab.content,
      })),
      validationRules: inspector.validation_rules,
      beatId: 'beat_2_env_var_expansion',
      exerciseSteps: inspector.steps,
    });
    expect(step2Validation.valid).toBe(true);
    expect(step2Validation.diagnostics).toHaveLength(0);
    expect(step2Validation.summary).toMatch(/^Step 2 done\./);
    expect((step2Validation.otherStepDiagnostics ?? []).length).toBeGreaterThan(0);

    const beat2 = bundle.lesson.teaching_beats.find(
      (b) => b.beat_id === 'beat_2_env_var_expansion'
    );
    const beat3 = bundle.lesson.teaching_beats.find(
      (b) => b.beat_id === 'beat_3_transport_declarations'
    );
    expect(beat2).toBeDefined();
    expect(beat3).toBeDefined();

    // Beat 2 check_goal targets clearing hardcoded-credential errors in both files while Step 3 handles transport.
    expect(beat2!.check_goal).toMatch(/\.mcp\.json/);
    expect(beat2!.check_goal).toMatch(/~\/\.claude\.json/);
    expect(beat2!.check_goal).toMatch(/credential|secret/i);
    expect(beat2!.check_goal).toMatch(/transport/i);
    expect(beat2!.check_goal).toMatch(/Step 3/i);

    // Beat 2 learner.try_it focuses on credentials and does NOT tell the learner to ignore Step 3 findings (#143).
    expect(beat2!.learner?.try_it).toMatch(/credential|secret/i);
    expect(beat2!.learner?.try_it).not.toMatch(/Leave any finding/i);

    // Beat 3 check_goal must include BOTH .mcp.json and ~/.claude.json (including personal-scratchpad).
    expect(beat3!.check_goal).toMatch(/\.mcp\.json/);
    expect(beat3!.check_goal).toMatch(/~\/\.claude\.json/);
    expect(beat3!.check_goal).toMatch(/personal-scratchpad/);

    // Verify Beat 2 & Beat 3 learner copy still satisfies all learner authoring rules & banned-word checks.
    for (const beat of bundle.lesson.teaching_beats) {
      const l = beat.learner!;
      expect(l.title.length).toBeLessThanOrEqual(60);
      const words = l.explain.trim().split(/\s+/).filter(Boolean).length;
      expect(words).toBeGreaterThanOrEqual(60);
      expect(words).toBeLessThanOrEqual(120);
      expect(l.starters).toHaveLength(3);
      for (const text of [l.title, l.explain, l.try_it, l.opener, ...l.starters]) {
        expect(checkLearnerStringForBannedTerms({ text, followedByInterpolation: false })).toEqual(
          []
        );
        for (const [ruleName, re] of DOMAIN_2_BANNED_PATTERNS) {
          expect(re.test(text), `${beat.beat_id} matched banned ${ruleName}: ${text}`).toBe(false);
        }
      }
    }
  });

  it('F6: keeps Step 1 concept check free of ${ENV_VAR} forward-references and answer-telegraphing details', async () => {
    const bundle = await loadTopic23Lesson1();
    const conceptCheck = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d2_t3_l1_concept_check'
    )?.asset;
    expect(conceptCheck?.widget_kind).toBe('concept_check');
    if (conceptCheck?.widget_kind !== 'concept_check') return;

    const allStrings = [
      conceptCheck.tutor_notes ?? '',
      conceptCheck.prompt_markdown,
      ...conceptCheck.options.flatMap((o) => [o.label, o.detail ?? '']),
      ...Object.values(conceptCheck.server_only.per_option_rationales),
      conceptCheck.server_only.explanation_summary,
    ];

    // No forward-reference to ${...} env-var expansion syntax or API token handling before Step 2.
    for (const text of allStrings) {
      expect(text, `Unexpected env-var forward reference in: ${text}`).not.toMatch(/\$\{[A-Z0-9_]+/);
      expect(text, `Unexpected token forward reference in: ${text}`).not.toMatch(/\btokens?\b/i);
    }

    // Preserves the scoping contrast: a private server for one project only goes in
    // ~/.claude.json in local scope, not in the shared .mcp.json and not in user scope.
    expect(conceptCheck.prompt_markdown).toMatch(/glossary/i);
    expect(conceptCheck.prompt_markdown).toMatch(/teammates/i);
    expect(conceptCheck.prompt_markdown).toMatch(/other projects/i);
    expect(conceptCheck.server_only.correct_option_ids).toEqual(['opt_sb8vnz54']);

    const correctOpt = conceptCheck.options.find((o) => o.option_id === 'opt_sb8vnz54');
    expect(correctOpt?.label).toMatch(/~\/\.claude\.json/);
    expect(correctOpt?.label).toMatch(/local scope/);
    const otherLabels = conceptCheck.options
      .filter((o) => o.option_id !== 'opt_sb8vnz54')
      .map((o) => o.label)
      .join('\n');
    expect(otherLabels).toMatch(/\.mcp\.json/);
    expect(otherLabels).toMatch(/user scope/);

    // Details must not telegraph the correct answer with value-laden giveaway phrasing.
    for (const opt of conceptCheck.options) {
      const detail = opt.detail ?? '';
      expect(detail).not.toMatch(/\b(?:cleanly|safely|properly|without leaking)\b/i);
      expect(
        checkLearnerStringForBannedTerms({ text: opt.label, followedByInterpolation: false })
      ).toEqual([]);
      expect(
        checkLearnerStringForBannedTerms({ text: detail, followedByInterpolation: false })
      ).toEqual([]);
    }

    // Passes production ConceptCheck compilation, secret-stripping, and correct/wrong grading dry-run.
    const dryRun = runWidgetAssetQaDryRun(conceptCheck, 'd2');
    expect(dryRun.ok, dryRun.errors.join('; ')).toBe(true);
    expect(dryRun.errors).toEqual([]);
  });
});
