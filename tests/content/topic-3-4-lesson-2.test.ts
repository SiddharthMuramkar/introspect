import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import { compileConceptCheckSurface } from '@/lib/a2ui/server-compiler';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';

const CONTENT_ROOT = path.resolve(process.cwd(), 'content');

async function loadLesson() {
  const raw = await fs.readFile(
    path.join(CONTENT_ROOT, 'lessons/domain-3/topic-3-4-lesson-2.yaml'),
    'utf8'
  );
  return LessonSchema.parse(parseYaml(raw));
}

async function loadAsset(assetId: string) {
  const raw = await fs.readFile(
    path.join(CONTENT_ROOT, `assets/domain-3/${assetId}.yaml`),
    'utf8'
  );
  return WidgetAssetSchema.parse(parseYaml(raw));
}

describe('topic-3-4-lesson-2 content hardening', () => {
  it('F1: omits evaluative pre-submit detail verdicts from asset_d3_t4_l2_review_check while keeping server_only rationales', async () => {
    const asset = await loadAsset('asset_d3_t4_l2_review_check');
    expect(asset.widget_kind).toBe('concept_check');
    if (asset.widget_kind !== 'concept_check') return;

    for (const option of asset.options) {
      expect(option.detail).toBeUndefined();
      expect(asset.server_only.per_option_rationales[option.option_id]?.length).toBeGreaterThan(20);
    }

    const compiled = compileConceptCheckSurface({
      surfaceId: asset.asset_id,
      checkId: asset.check_id,
      checkKind: asset.check_kind,
      prompt: asset.prompt_markdown,
      examDomain: 'd3',
      taskStatement: '3.6',
      options: asset.options.map((opt) => ({
        id: opt.option_id,
        label: opt.label,
        ...(opt.detail ? { detail: opt.detail } : {}),
      })),
      correctOptionIds: asset.server_only.correct_option_ids,
      rationale: asset.server_only.explanation_summary,
      perOptionRationales: asset.server_only.per_option_rationales,
      citationIndices: [1],
    });

    const publicOptions = (compiled.state.options ?? []) as Array<{
      id: string;
      label: string;
      detail?: string;
    }>;
    expect(publicOptions).toHaveLength(4);
    for (const opt of publicOptions) {
      expect(opt.detail).toBeUndefined();
    }
  });

  it('F2: uses concrete file:line evidence criteria instead of confidence-based phrasing and passes validateConfigFiles cleanly', async () => {
    const lesson = await loadLesson();
    const beat3 = lesson.teaching_beats.find((b) => b.beat_id === 'beat_3_false_positive_guardrails');
    expect(beat3).toBeDefined();
    expect(beat3!.target_concept).not.toMatch(/high[- ]confidence|only report/i);
    expect(beat3!.target_concept).toMatch(/file:line/i);

    const inspector = await loadAsset('asset_d3_t4_l2_review_md_inspector');
    expect(inspector.widget_kind).toBe('config_inspector');
    if (inspector.widget_kind !== 'config_inspector') return;

    const tab = inspector.tabs[0];
    expect(tab.path).toBe('REVIEW.md');
    const tabPath = tab.path ?? 'REVIEW.md';
    const refContent = tab.reference_content ?? '';
    const refSolution = inspector.reference_solution?.repo_review_md ?? '';

    expect(refContent).toBe(refSolution);
    expect(refContent).not.toMatch(/high[- ]confidence|only report/i);
    expect(refContent).toMatch(/file:line/i);

    // Starter must still trigger expected diagnostics
    const starterValidation = validateConfigFiles({
      files: [
        {
          fileId: tab.id,
          path: tabPath,
          format: tab.file_kind,
          content: tab.content,
        },
      ],
    });
    expect(starterValidation.valid).toBe(false);
    expect(starterValidation.diagnostics.some((d) => d.code === 'REVIEW_MD_MISSING_SEVERITY_CRITERIA')).toBe(true);

    // Reference solution must pass current config-inspector with 0 errors and 0 warnings
    const refValidation = validateConfigFiles({
      files: [
        {
          fileId: tab.id,
          path: tabPath,
          format: tab.file_kind,
          content: refSolution,
        },
      ],
    });
    expect(refValidation.valid).toBe(true);
    expect(refValidation.diagnostics).toEqual([]);
  });

  it('F4: accurately describes protected default-branch scope (lowering severity, exclusions, nit caps) and maps Important/Nit tiers', async () => {
    const lesson = await loadLesson();
    const beat1 = lesson.teaching_beats.find((b) => b.beat_id === 'beat_1_review_md_purpose');
    const beat2 = lesson.teaching_beats.find(
      (b) => b.beat_id === 'beat_2_severity_and_scope_boundaries'
    );
    expect(beat1?.learner?.explain).toBeDefined();
    expect(beat2?.learner?.explain).toBeDefined();

    const beat1Explain = beat1!.learner!.explain;
    expect(beat1Explain).not.toMatch(/severity overrides/i);
    expect(beat1Explain).toMatch(/lowering a finding's severity/i);
    expect(beat1Explain).toMatch(/exclu/i);
    expect(beat1Explain).toMatch(/nit/i);

    const beat2Explain = beat2!.learner!.explain;
    expect(beat2Explain).toMatch(/blocking \(Important\)/);
    expect(beat2Explain).toMatch(/advisory \(Nit\)/);
  });

  it('F5: replaces strawman distractors in quiz 1 and quiz 3 with realistic misconceptions and matching rationales', async () => {
    const quiz1 = await loadAsset('asset_d3_t4_l2_quiz_1');
    expect(quiz1.widget_kind).toBe('concept_check');
    if (quiz1.widget_kind !== 'concept_check') return;

    expect(quiz1.server_only.correct_option_ids).toEqual(['opt_n8w3k6p2']);
    const quiz1Opt4 = quiz1.options.find((o) => o.option_id === 'opt_d9f4q7h6');
    expect(quiz1Opt4).toBeDefined();
    expect(quiz1Opt4!.label).not.toMatch(/pnpm-lock\.yaml/i);
    expect(quiz1.server_only.per_option_rationales.opt_d9f4q7h6).not.toMatch(/lockfiles/i);
    expect(quiz1.server_only.per_option_rationales.opt_d9f4q7h6).toMatch(/SKILL\.md/i);

    const quiz3 = await loadAsset('asset_d3_t4_l2_quiz_3');
    expect(quiz3.widget_kind).toBe('concept_check');
    if (quiz3.widget_kind !== 'concept_check') return;

    expect(quiz3.server_only.correct_option_ids).toEqual(['opt_b9t5m3k7']);
    const distractors = quiz3.options.filter((o) => o.option_id !== 'opt_b9t5m3k7');
    expect(distractors).toHaveLength(3);
    for (const d of distractors) {
      expect(d.label).not.toMatch(
        /loses read access|allowed to run ESLint and Prettier|even if you paste it into chat/i
      );
      expect(quiz3.server_only.per_option_rationales[d.option_id]).toBeDefined();
      expect(quiz3.server_only.per_option_rationales[d.option_id].length).toBeGreaterThan(40);
    }

    // Verify zero banned learner-copy terms across edited learner-visible copy
    const lesson = await loadLesson();
    const stringsToScan: string[] = [];
    for (const beat of lesson.teaching_beats) {
      if (beat.learner) {
        stringsToScan.push(
          beat.learner.title,
          beat.learner.explain,
          beat.learner.try_it,
          beat.learner.opener,
          ...beat.learner.starters
        );
      }
    }
    for (const assetId of [
      'asset_d3_t4_l2_review_check',
      'asset_d3_t4_l2_quiz_1',
      'asset_d3_t4_l2_quiz_2',
      'asset_d3_t4_l2_quiz_3',
    ]) {
      const a = await loadAsset(assetId);
      if (a.widget_kind === 'concept_check') {
        stringsToScan.push(a.title, a.prompt_markdown, a.server_only.explanation_summary);
        for (const opt of a.options) {
          stringsToScan.push(opt.label);
        }
        stringsToScan.push(...Object.values(a.server_only.per_option_rationales));
      }
    }

    for (const text of stringsToScan) {
      expect(
        checkLearnerStringForBannedTerms({ text, followedByInterpolation: false }),
        `Banned term found in: ${text}`
      ).toEqual([]);
    }
  });
});
