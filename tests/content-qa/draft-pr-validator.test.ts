import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { loadContentRelease } from '@/lib/content/loader';
import { createSampleFingerprint } from '@/lib/content/qa/fingerprints';
import { formatDraftPrQaMarkdown } from '@/lib/content/qa/types';
import {
  runDraftPrQaOnLoadedRelease,
  validateContentRelease,
} from '@/lib/content/qa/validator';
import { createFullCourseFixture } from './full-course-fixture';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

async function copyDir(src: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t38-qa-'));
  await fs.cp(src, dir, { recursive: true });
  return { dir, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

describe('Draft PR Deterministic QA Validator (validateContentRelease)', () => {
  it('passes cleanly with 0 blockers and 0 editorial warnings on the valid full-course synthetic fixture and passes Milestone 1 fixture slice', async () => {
    const full = await createFullCourseFixture();
    try {
      const report = await validateContentRelease({ publicDir: full.dir });
      expect(report.ok).toBe(true);
      expect(report.blockers).toEqual([]);
      expect(report.warnings).toEqual([]);
      expect(report.summary.topics).toBe(19);
      expect(report.summary.lessons).toBe(38);
      expect(report.summary.topicTests).toBe(22);
      expect(report.summary.topicTestItems).toBe(162);
      expect(report.summary.mockExams).toBe(4);
      expect(report.summary.scenarios).toBe(16);
      expect(report.summary.mockExamItems).toBe(240);
      expect(report.summary.widgetDryRunsExecuted).toBe(152);

      const md = formatDraftPrQaMarkdown(report);
      expect(md).toContain('**Status:** PASS');
    } finally {
      await full.cleanup();
    }

    // Milestone 1 fixture slice also passes Draft PR QA with 0 blockers
    const m1Report = await validateContentRelease({ publicDir: MILESTONE_1_DIR });
    expect(m1Report.ok, `Milestone 1 blockers: ${JSON.stringify(m1Report.blockers)}`).toBe(true);
    expect(m1Report.blockers).toEqual([]);
  });

  it('hard-blocks on bad YAML schema, duplicate immutable IDs, leaky option_ids, and misaligned primary_task_statement_id', async () => {
    // 1. Bad schema (missing required title in syllabus)
    const badSchema = await copyDir(MILESTONE_1_DIR);
    try {
      const sylPath = path.join(badSchema.dir, 'syllabus.yaml');
      const syl = parseYaml(await fs.readFile(sylPath, 'utf8')) as Record<string, unknown>;
      delete syl.title;
      await fs.writeFile(sylPath, stringifyYaml(syl), 'utf8');
      const report = await validateContentRelease({ publicDir: badSchema.dir });
      expect(report.ok).toBe(false);
      expect(report.blockers.some((b) => b.category === 'schema')).toBe(true);
    } finally {
      await badSchema.cleanup();
    }

    // 2. Leaky option_id ("opt_a_correct" / "A")
    const leakyOpt = await copyDir(MILESTONE_1_DIR);
    try {
      const ttPath = path.join(leakyOpt.dir, 'topic-tests/tt-1-3-end.yaml');
      const raw = await fs.readFile(ttPath, 'utf8');
      await fs.writeFile(ttPath, raw.replaceAll('opt_k7m2p9x4', 'opt_a_correct'), 'utf8');
      const report = await validateContentRelease({ publicDir: leakyOpt.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => /option_id|opaque|schema/i.test(`${b.code} ${b.message}`))
      ).toBe(true);
    } finally {
      await leakyOpt.cleanup();
    }

    // 3. Duplicate immutable item_id across Topic Test and Mock Exam
    const dupId = await copyDir(MILESTONE_1_DIR);
    try {
      const mockScenPath = path.join(dupId.dir, 'mock-exams/mock-1-fixture/scenarios/s1.yaml');
      const raw = await fs.readFile(mockScenPath, 'utf8');
      await fs.writeFile(mockScenPath, raw.replace('item_mk1_s1_01_v1', 'item_tt_d1_t3_01_v1'), 'utf8');
      const report = await validateContentRelease({ publicDir: dupId.dir });
      expect(report.ok).toBe(false);
      expect(report.blockers.some((b) => /duplicate item_id/i.test(b.message))).toBe(true);
    } finally {
      await dupId.cleanup();
    }

    // 4. Misaligned primary_task_statement_id (Topic 1.3 only owns 1.4 & 1.5; assign 2.4)
    const badTs = await copyDir(MILESTONE_1_DIR);
    try {
      const ttPath = path.join(badTs.dir, 'topic-tests/tt-1-3-end.yaml');
      const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as { items: Array<Record<string, unknown>> };
      tt.items[0].primary_task_statement_id = '2.4';
      await fs.writeFile(ttPath, stringifyYaml(tt), 'utf8');
      const report = await validateContentRelease({ publicDir: badTs.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => /primary_task_statement_id/i.test(b.message))
      ).toBe(true);
    } finally {
      await badTs.cleanup();
    }
  });

  it('hard-blocks on invalid A2UI widget, failing RPC dry-runs, and leaked ConceptCheck secret', async () => {
    // 1. Failing stepSimulation dry-run (expected_passing_config fails 4-check hook policy)
    const badSim = await copyDir(MILESTONE_1_DIR);
    try {
      const assetPath = path.join(badSim.dir, 'assets/asset_ex1_hook_lifecycle_sim.yaml');
      const asset = parseYaml(await fs.readFile(assetPath, 'utf8')) as Record<string, unknown>;
      (asset.expected_passing_config as Record<string, unknown>).refundThresholdUsd = 9999;
      await fs.writeFile(assetPath, stringifyYaml(asset), 'utf8');
      const report = await validateContentRelease({ publicDir: badSim.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => b.category === 'rpc_dry_run' || b.category === 'a2ui_compilation')
      ).toBe(true);
    } finally {
      await badSim.cleanup();
    }

    // 2. Leaked ConceptCheck secret literal in prompt_markdown
    const leakyCc = await copyDir(MILESTONE_1_DIR);
    try {
      const ccPath = path.join(leakyCc.dir, 'assets/asset_ex1_hooks_concept_check.yaml');
      const cc = parseYaml(await fs.readFile(ccPath, 'utf8')) as {
        prompt_markdown: string;
        server_only: { explanation_summary: string };
      };
      cc.prompt_markdown = `${cc.prompt_markdown} LEAK: ${cc.server_only.explanation_summary}`;
      await fs.writeFile(ccPath, stringifyYaml(cc), 'utf8');
      const report = await validateContentRelease({ publicDir: leakyCc.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some((b) => /secret|leak|rpc_dry_run/i.test(`${b.code} ${b.category} ${b.message}`))
      ).toBe(true);
    } finally {
      await leakyCc.cleanup();
    }

    // 3. Invalid spot_the_bug ConceptCheck missing code_snippet (hard-blocked at schema level per widgets-runtime-F9)
    const badA2ui = await copyDir(MILESTONE_1_DIR);
    try {
      const ccPath = path.join(badA2ui.dir, 'assets/asset_ex1_hooks_concept_check.yaml');
      const cc = parseYaml(await fs.readFile(ccPath, 'utf8')) as Record<string, unknown>;
      cc.check_kind = 'spot_the_bug';
      await fs.writeFile(ccPath, stringifyYaml(cc), 'utf8');
      const report = await validateContentRelease({ publicDir: badA2ui.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some(
          (b) =>
            (b.category === 'schema' ||
              b.category === 'a2ui_compilation' ||
              b.category === 'rpc_dry_run') &&
            /code_snippet/i.test(b.message)
        )
      ).toBe(true);
    } finally {
      await badA2ui.cleanup();
    }
  });

  it('hard-blocks on explicit §17 exclusion violation, exact cross-bank duplicate, and Exam Guide v1.2 sample fingerprint match', async () => {
    // 1. Explicit §17 violation (Amazon Bedrock in item stem without boundary note)
    const sec17 = await copyDir(MILESTONE_1_DIR);
    try {
      const ttPath = path.join(sec17.dir, 'topic-tests/tt-1-3-end.yaml');
      const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as { items: Array<{ stem_markdown: string }> };
      tt.items[0].stem_markdown =
        'Your team deploys Claude on Amazon Bedrock using IAM roles and SAML SSO. Which hook blocks refunds?';
      await fs.writeFile(ttPath, stringifyYaml(tt), 'utf8');
      const report = await validateContentRelease({ publicDir: sec17.dir });
      expect(report.ok).toBe(false);
      expect(report.blockers.some((b) => b.category === 'section_17')).toBe(true);
    } finally {
      await sec17.cleanup();
    }

    // 2. Exact cross-bank duplicate between Topic Test and Mock Exam
    const exactDup = await copyDir(MILESTONE_1_DIR);
    try {
      const ttPath = path.join(exactDup.dir, 'topic-tests/tt-1-3-end.yaml');
      const mockPath = path.join(exactDup.dir, 'mock-exams/mock-1-fixture/scenarios/s1.yaml');
      const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as { items: Array<{ stem_markdown: string }> };
      const scen = parseYaml(await fs.readFile(mockPath, 'utf8')) as { items: Array<{ stem_markdown: string }> };
      scen.items[0].stem_markdown = tt.items[0].stem_markdown;
      await fs.writeFile(mockPath, stringifyYaml(scen), 'utf8');

      const report = await validateContentRelease({ publicDir: exactDup.dir });
      expect(report.ok).toBe(false);
      expect(report.blockers.some((b) => b.code === 'EXACT_DUPLICATE_ITEM')).toBe(true);
    } finally {
      await exactDup.cleanup();
    }

    // 3. Exam Guide v1.2 sample-question fingerprint match (exact + shingle overlap)
    const sampleMatch = await copyDir(MILESTONE_1_DIR);
    try {
      const ttPath = path.join(sampleMatch.dir, 'topic-tests/tt-1-3-end.yaml');
      const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as { items: Array<{ stem_markdown: string }> };
      const exactSampleFp = createSampleFingerprint('eg_v1_2_q01', tt.items[0].stem_markdown);
      const paraphraseSampleFp = createSampleFingerprint(
        'eg_v1_2_q02',
        `${tt.items[1].stem_markdown} extra trailing phrase`
      );

      const report = await validateContentRelease({
        publicDir: sampleMatch.dir,
        sampleFingerprints: [exactSampleFp, paraphraseSampleFp],
      });
      expect(report.ok).toBe(false);
      expect(report.blockers.some((b) => b.code === 'EXAM_GUIDE_SAMPLE_MATCH')).toBe(true);
      expect(report.blockers.some((b) => b.code === 'EXAM_GUIDE_SAMPLE_SHINGLE_MATCH')).toBe(true);
    } finally {
      await sampleMatch.cleanup();
    }
  });

  it('emits non-blocking editorial warnings (option length > 1.6x, negative stems > 5%, Mock difficulty skew, < 4 items/TS, near-duplicate) without failing valid PRs', async () => {
    const full = await createFullCourseFixture();
    try {
      // 1. Trigger option length imbalance (> 1.6x median) on one item
      const tt1Path = path.join(full.dir, 'topic-tests/tt-1-1-end.yaml');
      const tt1 = parseYaml(await fs.readFile(tt1Path, 'utf8')) as {
        items: Array<{
          item_id: string;
          stem_markdown: string;
          options: Array<{ text_markdown: string }>;
        }>;
      };
      tt1.items[0].options[0].text_markdown =
        'This single option is deliberately verbose and expanded with many extra architectural clauses, verification notes, operational caveats, and exhaustive details so its length exceeds 1.6x the median option length of the question by a huge margin.';

      // 2. Trigger negative stems > 5% across items (~25 items out of 402 -> > 6%)
      //    and also trigger near-duplicate similarity between two items
      for (let i = 0; i < tt1.items.length; i++) {
        tt1.items[i].stem_markdown = `Which of the following patterns is NOT recommended for ${tt1.items[i].stem_markdown}`;
      }
      await fs.writeFile(tt1Path, stringifyYaml(tt1), 'utf8');

      // Add negative stems to 20 items in Mock 1 AND skew Mock 1 difficulty to 100% foundational!
      const mock1S1Path = path.join(full.dir, 'mock-exams/mock-exam-1/scenarios/s1.yaml');
      const mock1S2Path = path.join(full.dir, 'mock-exams/mock-exam-1/scenarios/s2.yaml');
      const mock1S3Path = path.join(full.dir, 'mock-exams/mock-exam-1/scenarios/s3.yaml');
      const mock1S4Path = path.join(full.dir, 'mock-exams/mock-exam-1/scenarios/s4.yaml');

      for (const p of [mock1S1Path, mock1S2Path, mock1S3Path, mock1S4Path]) {
        const scen = parseYaml(await fs.readFile(p, 'utf8')) as {
          items: Array<{ difficulty: string; stem_markdown: string; primary_task_statement_id: string }>;
        };
        for (let i = 0; i < scen.items.length; i++) {
          scen.items[i].difficulty = 'foundational';
          if (i < 5) {
            scen.items[i].stem_markdown = `All of the following EXCEPT which pattern apply: ${scen.items[i].stem_markdown}`;
          }
        }
        await fs.writeFile(p, stringifyYaml(scen), 'utf8');
      }

      // Create a near-duplicate pair in mock-exam-2 s1
      const mock2S1Path = path.join(full.dir, 'mock-exams/mock-exam-2/scenarios/s1.yaml');
      const mock2S1 = parseYaml(await fs.readFile(mock2S1Path, 'utf8')) as {
        items: Array<{ stem_markdown: string }>;
      };
      mock2S1.items[1].stem_markdown = `${mock2S1.items[0].stem_markdown} variant`;
      await fs.writeFile(mock2S1Path, stringifyYaml(mock2S1), 'utf8');

      // Reduce Task Statement 1.7 count to < 4 by reassigning TS 1.7 items in mock exams 2..4 to 1.1
      for (const m of [1, 2, 3, 4]) {
        for (const s of [1, 2, 3, 4]) {
          const sp = path.join(full.dir, `mock-exams/mock-exam-${m}/scenarios/s${s}.yaml`);
          const scen = parseYaml(await fs.readFile(sp, 'utf8')) as {
            items: Array<{ primary_task_statement_id: string; teaching_steps?: unknown }>;
          };
          let changed = false;
          for (const item of scen.items) {
            if (item.primary_task_statement_id === '1.7') {
              item.primary_task_statement_id = '1.1';
              delete item.teaching_steps; // pointed at a Lesson that covers 1.7 only
              changed = true;
            }
          }
          if (changed) await fs.writeFile(sp, stringifyYaml(scen), 'utf8');
        }
      }
      // Also trim tt-1-4-end (which covers 1.7) down to 2 items so TS 1.7 has < 4 total items
      const tt14Path = path.join(full.dir, 'topic-tests/tt-1-4-end.yaml');
      const tt14 = parseYaml(await fs.readFile(tt14Path, 'utf8')) as { items: unknown[] };
      tt14.items = tt14.items.slice(0, 2);
      await fs.writeFile(tt14Path, stringifyYaml(tt14), 'utf8');

      const report = await validateContentRelease({ publicDir: full.dir });
      // NON-BLOCKING: ok MUST remain true!
      expect(report.ok, `Unexpected blockers: ${JSON.stringify(report.blockers)}`).toBe(true);
      expect(report.blockers).toEqual([]);

      const warningCodes = new Set(report.warnings.map((w) => w.code));
      expect(warningCodes.has('EDITORIAL_OPTION_LENGTH_IMBALANCE')).toBe(true);
      expect(warningCodes.has('EDITORIAL_NEGATIVE_STEM_RATIO')).toBe(true);
      expect(warningCodes.has('EDITORIAL_MOCK_DIFFICULTY_SKEW')).toBe(true);
      expect(warningCodes.has('EDITORIAL_TASK_STATEMENT_DEPTH')).toBe(true);
      expect(warningCodes.has('NEAR_DUPLICATE_ITEM')).toBe(true);
      expect(report.adjudicationFlags.nearDuplicates.length).toBeGreaterThanOrEqual(1);

      const md = formatDraftPrQaMarkdown(report);
      expect(md).toContain('## Non-Blocking Editorial Warnings');
      expect(md).toContain('EDITORIAL_OPTION_LENGTH_IMBALANCE');
    } finally {
      await full.cleanup();
    }
  });

  it('content-cli-qa-gates-F5: scans learner-facing beat/lesson fields, widget fields, and out-of-scope source_refs for §17 exclusions', async () => {
    // 1. §17 text inside beat.learner.explain + out-of-scope doc_slug in core_source_refs
    const learnerLeak = await copyDir(MILESTONE_1_DIR);
    try {
      const lessonPath = path.join(learnerLeak.dir, 'lessons/topic-1-3-lesson-3.yaml');
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
        core_source_refs: Array<{ ref_type: string; ref_value: string; scope_constraint: string }>;
        teaching_beats: Array<{ learner: { explain: string } }>;
      };
      lesson.teaching_beats[0].learner.explain +=
        '\n\nDeploy on Amazon Bedrock with SAML SSO and Computer Use tool.';
      lesson.core_source_refs.push({
        ref_type: 'doc_slug',
        ref_value: 'platform/amazon-bedrock',
        scope_constraint: 'standard',
      });
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');

      const report = await validateContentRelease({ publicDir: learnerLeak.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.message.includes('teaching_beats[0].learner.explain')
        )
      ).toBe(true);
      expect(
        report.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.message.includes('core_source_refs')
        )
      ).toBe(true);
    } finally {
      await learnerLeak.cleanup();
    }

    // 2. §17 text inside concept_check.code_snippet & lesson_asset without asset-level boundary note
    const assetLeak = await copyDir(MILESTONE_1_DIR);
    try {
      const lessonPath = path.join(assetLeak.dir, 'lessons/topic-1-3-lesson-3.yaml');
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as Record<string, unknown>;
      // F3: Lesson-level section_17_boundary_note MUST NOT waive asset-level §17 hits!
      lesson.section_17_boundary_note = 'Lesson boundary note only.';
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');

      const ccPath = path.join(assetLeak.dir, 'assets/asset_ex1_hooks_concept_check.yaml');
      const cc = parseYaml(await fs.readFile(ccPath, 'utf8')) as Record<string, unknown>;
      cc.code_snippet = '// Deploy on Amazon Bedrock with AWS Bedrock runtime';
      await fs.writeFile(ccPath, stringifyYaml(cc), 'utf8');

      const report = await validateContentRelease({ publicDir: assetLeak.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.targetType === 'lesson_asset' &&
            b.targetId === 'asset_ex1_hooks_concept_check'
        )
      ).toBe(true);
    } finally {
      await assetLeak.cleanup();
    }

    // 3. Out-of-scope section_key WITH #anchor (e.g. platform/amazon-bedrock#overview, claude-code/sso#saml) must NOT bypass §17 subtree rules
    const anchoredRefLeak = await copyDir(MILESTONE_1_DIR);
    try {
      const lessonPath = path.join(anchoredRefLeak.dir, 'lessons/topic-1-3-lesson-3.yaml');
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
        core_source_refs: Array<{ ref_type: string; ref_value: string; scope_constraint: string }>;
      };
      lesson.core_source_refs.push({
        ref_type: 'section_key',
        ref_value: 'platform/amazon-bedrock#overview',
        scope_constraint: 'standard',
      });
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');

      const ccPath = path.join(anchoredRefLeak.dir, 'assets/asset_ex1_hooks_concept_check.yaml');
      const cc = parseYaml(await fs.readFile(ccPath, 'utf8')) as {
        source_refs: Array<{ ref_type: string; ref_value: string; scope_constraint: string }>;
      };
      cc.source_refs.push({
        ref_type: 'section_key',
        ref_value: 'claude-code/sso#saml',
        scope_constraint: 'standard',
      });
      await fs.writeFile(ccPath, stringifyYaml(cc), 'utf8');

      const report = await validateContentRelease({ publicDir: anchoredRefLeak.dir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.targetType === 'lesson' &&
            b.message.includes('core_source_refs')
        )
      ).toBe(true);
      expect(
        report.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.targetType === 'lesson_asset' &&
            b.message.includes('source_refs')
        )
      ).toBe(true);
    } finally {
      await anchoredRefLeak.cleanup();
    }
  });

  it('content-cli-qa-gates-F13: scans retired graded items for §17 violations and Exam Guide v1.2 sample fingerprints', async () => {
    const retiredDir = await copyDir(MILESTONE_1_DIR);
    try {
      const ttPath = path.join(retiredDir.dir, 'topic-tests/tt-1-3-end.yaml');
      const tt = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
        items: Array<Record<string, unknown>>;
      };
      const sampleStem =
        'Retired question leaking an excluded Exam Guide v1.2 sample stem about Amazon Bedrock SAML SSO deployment.';
      const retiredItem = structuredClone(tt.items[0]);
      retiredItem.item_id = 'item_tt_d1_t3_01_v0';
      retiredItem.status = 'retired';
      retiredItem.stem_markdown = sampleStem;
      tt.items.push(retiredItem);
      await fs.writeFile(ttPath, stringifyYaml(tt), 'utf8');

      const fp = createSampleFingerprint('eg_v1_2_retired_q1', sampleStem);
      const report = await validateContentRelease({
        publicDir: retiredDir.dir,
        sampleFingerprints: [fp],
      });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' && b.targetId === 'item_tt_d1_t3_01_v0'
        )
      ).toBe(true);
      expect(
        report.blockers.some(
          (b) => b.code === 'EXAM_GUIDE_SAMPLE_MATCH' && b.targetId === 'item_tt_d1_t3_01_v0'
        )
      ).toBe(true);
    } finally {
      await retiredDir.cleanup();
    }
  });

  it('hard-blocks when a teaching beat referencing a simulation_lab asset tells learners to "click Next" in try_it or opener', async () => {
    const baseLoaded = await loadContentRelease({
      dir: MILESTONE_1_DIR,
      requireApprovals: false,
    });

    // Sanity check: unmodified Milestone 1 fixture has simulation_lab beats (0, 1, 3) and a concept_check beat (2)
    expect(runDraftPrQaOnLoadedRelease(baseLoaded).ok).toBe(true);

    // 1. Stale "click Next" in learner.try_it on a simulation_lab beat -> blocker
    const tryItVariants = [
      'Pick Send user request and click Next to advance.',
      'Click Next once to push the session over budget.',
      'Select an event and click "Next" to step forward.',
      "Select an event and click 'Next' to step forward.",
      'Select an event and click “Next” to step forward.',
      'Select an event and click `Next` to step forward.',
    ];
    for (const variant of tryItVariants) {
      const mutated = structuredClone(baseLoaded);
      mutated.lessons[0].lesson.teaching_beats[0].learner.try_it = variant;
      const report = runDraftPrQaOnLoadedRelease(mutated);
      expect(report.ok, `Expected blocker for try_it: ${variant}`).toBe(false);
      expect(
        report.blockers.some(
          (b) =>
            b.code === 'SIMULATION_LAB_STALE_NEXT_COPY' &&
            b.severity === 'blocker' &&
            b.targetType === 'lesson' &&
            b.targetId === mutated.lessons[0].lesson.lesson_id &&
            b.message.includes('beat_1_identity_gate') &&
            b.message.includes('learner.try_it')
        ),
        `Expected SIMULATION_LAB_STALE_NEXT_COPY blocker for try_it "${variant}", got: ${JSON.stringify(report.blockers)}`
      ).toBe(true);
    }

    // 2. Stale "click Next" in learner.opener on a simulation_lab beat -> blocker
    const openerMutated = structuredClone(baseLoaded);
    openerMutated.lessons[0].lesson.teaching_beats[1].learner.opener =
      'Click Next once in the lab to trigger normalization. What changed?';
    const openerReport = runDraftPrQaOnLoadedRelease(openerMutated);
    expect(openerReport.ok).toBe(false);
    expect(
      openerReport.blockers.some(
        (b) =>
          b.code === 'SIMULATION_LAB_STALE_NEXT_COPY' &&
          b.targetType === 'lesson' &&
          b.targetId === openerMutated.lessons[0].lesson.lesson_id &&
          b.message.includes('beat_2_post_tool_normalization') &&
          b.message.includes('learner.opener')
      )
    ).toBe(true);

    // 3. Both learner.try_it and learner.opener failing on the same simulation_lab beat -> both reported
    const bothMutated = structuredClone(baseLoaded);
    bothMutated.lessons[0].lesson.teaching_beats[0].learner.try_it =
      'Select an option and click Next.';
    bothMutated.lessons[0].lesson.teaching_beats[0].learner.opener =
      'Click next to see what fails first.';
    const bothReport = runDraftPrQaOnLoadedRelease(bothMutated);
    expect(bothReport.ok).toBe(false);
    const staleFindings = bothReport.blockers.filter(
      (b) => b.code === 'SIMULATION_LAB_STALE_NEXT_COPY'
    );
    expect(staleFindings).toHaveLength(2);
    expect(staleFindings.some((b) => b.message.includes('learner.try_it'))).toBe(true);
    expect(staleFindings.some((b) => b.message.includes('learner.opener'))).toBe(true);

    // 4. Valid "click Run event" on a simulation_lab beat -> passes cleanly
    const runEventValid = structuredClone(baseLoaded);
    runEventValid.lessons[0].lesson.teaching_beats[0].learner.try_it =
      'Pick Send user request and click Run event to advance.';
    runEventValid.lessons[0].lesson.teaching_beats[0].learner.opener =
      'Click Run event once in the lab. What changed?';
    const runEventReport = runDraftPrQaOnLoadedRelease(runEventValid);
    expect(runEventReport.ok, `Unexpected blockers: ${JSON.stringify(runEventReport.blockers)}`).toBe(
      true
    );
    expect(runEventReport.blockers).toEqual([]);

    // 5. Does NOT false-positive on "click Next step" (the lesson step-advance button)
    const nextStepValid = structuredClone(baseLoaded);
    nextStepValid.lessons[0].lesson.teaching_beats[0].learner.try_it =
      'Run the check, then click Next step to continue.';
    nextStepValid.lessons[0].lesson.teaching_beats[0].learner.opener =
      'When you finish inspecting the trace, click "Next step" to move on.';
    const nextStepReport = runDraftPrQaOnLoadedRelease(nextStepValid);
    expect(nextStepReport.ok, `Unexpected blockers: ${JSON.stringify(nextStepReport.blockers)}`).toBe(
      true
    );
    expect(nextStepReport.blockers).toEqual([]);

    // 6. Does NOT trigger on teaching beats without a simulation_lab asset (e.g. concept_check)
    const nonSimBeat = structuredClone(baseLoaded);
    nonSimBeat.lessons[0].lesson.teaching_beats[2].learner.try_it =
      'Review the options and click Next to continue.';
    nonSimBeat.lessons[0].lesson.teaching_beats[2].learner.opener =
      'Click Next after checking your answer.';
    const nonSimReport = runDraftPrQaOnLoadedRelease(nonSimBeat);
    expect(nonSimReport.ok, `Unexpected blockers: ${JSON.stringify(nonSimReport.blockers)}`).toBe(
      true
    );
    expect(nonSimReport.blockers).toEqual([]);
  });
});
