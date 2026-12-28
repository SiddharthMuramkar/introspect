import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ArchitectureDiagramView } from '@/components/a2ui/widgets/ArchitectureDiagram';
import { compileArchitectureDiagramSurface } from '@/lib/a2ui/server-compiler';
import { loadContentRelease } from '@/lib/content/loader';
import { EDITORIAL_OPTION_LENGTH_MAX_RATIO } from '@/lib/content/qa/validator';
import type { ArchitectureDiagramAssetSchema } from '@/lib/content/schemas';
import { collectLabTexts } from '@/lib/labs/lab-schemas';
import type { z } from 'zod';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';
import { TOKENS_AS_COST_RE } from '../helpers/price-tokens';

function computeMedian(values: ReadonlyArray<number>): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');

type ArchitectureAsset = z.infer<typeof ArchitectureDiagramAssetSchema>;

function renderArchitectureDiagramHtml(asset: ArchitectureAsset): string {
  const compiled = compileArchitectureDiagramSurface({
    surfaceId: `stage_${asset.asset_id}`,
    title: asset.title,
    subtitle: asset.subtitle,
    layout: asset.layout,
    nodes: asset.nodes,
    edges: asset.edges,
  });

  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(compiled.surfaceId);
    expect(model).toBeDefined();
    const ctx = new ComponentContext(model!, 'root');
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
          },
        },
        React.createElement(ArchitectureDiagramView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

async function loadLesson111() {
  const loaded = await loadContentRelease({
    dir: PUBLIC_CONTENT_DIR,
    publicOnly: true,
    requireApprovals: false,
  });
  const bundle = loaded.lessons.find((l) => l.lesson.lesson_id === 'topic-1-1-lesson-1');
  expect(bundle, 'topic-1-1-lesson-1 must exist in public content').toBeDefined();
  return bundle!;
}

describe('topic-1-1-lesson-1 audit hardening regressions', () => {
  it('F1: loop architecture diagram uses dag_tb top-to-bottom layout, accurate node roles, and data-only edges without hook/policy outcome prefixes', async () => {
    const bundle = await loadLesson111();
    const arch = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_loop_arch'
    )?.asset;
    expect(arch?.widget_kind).toBe('architecture_diagram');
    if (arch?.widget_kind !== 'architecture_diagram') return;

    expect(arch.layout).toBe('dag_tb');
    expect(arch.tutor_notes).toContain('top-to-bottom');
    expect(arch.tutor_notes).not.toMatch(/left-to-right/i);

    const finalOutput = arch.nodes.find((n) => n.id === 'final_output');
    const truncationGuard = arch.nodes.find((n) => n.id === 'truncation_guard');
    expect(finalOutput?.role).toBe('user');
    expect(['agent', 'policy']).toContain(truncationGuard?.role);

    // Claude is its own box between the harness and the stop_reason check.
    const claude = arch.nodes.find((n) => n.id === 'claude_model');
    expect(claude?.role).toBe('agent');
    expect(arch.edges.some((e) => e.to === 'claude_model')).toBe(true);
    expect(arch.edges.some((e) => e.from === 'claude_model')).toBe(true);

    expect(arch.edges).toHaveLength(7);
    for (const edge of arch.edges) {
      expect(edge.kind, `edge ${edge.from} -> ${edge.to}`).toBe('data');
    }

    const html = renderArchitectureDiagramHtml(arch);
    expect(html).not.toContain('Human reviewer');
    expect(html).not.toContain('>Hook<');
    expect(html).not.toContain('Allowed:');
    expect(html).not.toContain('Normalized:');
    expect(html).not.toContain('Escalated:');
    expect(html).toContain('Append tool_result(tool_use_id)');
  });

  it('F2: lesson, loop diagram, and Quiz 2 cite platform/handle-tool-calls for tool_result and is_error grounding', async () => {
    const bundle = await loadLesson111();
    const expectedRef = {
      ref_type: 'doc_slug',
      ref_value: 'platform/handle-tool-calls',
      scope_constraint: 'standard',
    };

    expect(bundle.lesson.core_source_refs).toContainEqual(expectedRef);

    const arch = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_loop_arch'
    )?.asset;
    expect(arch?.source_refs).toContainEqual(expectedRef);

    const quiz2 = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_quiz_2'
    )?.asset;
    expect(quiz2?.widget_kind).toBe('concept_check');
    if (quiz2?.widget_kind !== 'concept_check') return;

    expect(quiz2.source_refs).toContainEqual(expectedRef);
    expect(quiz2.server_only.grading_source_refs).toContainEqual(expectedRef);
  });

  it('F3: Quiz 3 covers beat_1_loop_structure with balanced 4-option single_choice item, preserved opaque IDs, and zero banned learner copy', async () => {
    const bundle = await loadLesson111();
    const quiz3 = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_quiz_3'
    )?.asset;
    expect(quiz3?.widget_kind).toBe('concept_check');
    if (quiz3?.widget_kind !== 'concept_check') return;

    expect(quiz3.check_id).toBe('chk_d1_t1_l1_quiz_3');
    expect(quiz3.check_kind).toBe('single_choice');
    expect(quiz3.covers_beat_id).toBe('beat_1_loop_structure');
    expect(quiz3.options).toHaveLength(4);
    expect(quiz3.options.map((o) => o.option_id).sort()).toEqual([
      'opt_c3j6p2v9',
      'opt_r5t8b4n6',
      'opt_w9f3k7m2',
      'opt_x7d2q5h4',
    ]);
    expect(quiz3.server_only.correct_option_ids).toEqual(['opt_w9f3k7m2']);
    expect(Object.keys(quiz3.server_only.per_option_rationales).sort()).toEqual([
      'opt_c3j6p2v9',
      'opt_r5t8b4n6',
      'opt_w9f3k7m2',
      'opt_x7d2q5h4',
    ]);
    expect(quiz3.server_only.grading_source_refs.length).toBeGreaterThanOrEqual(1);

    const lengths = quiz3.options.map((o) => o.label.trim().length);
    const median = computeMedian(lengths);
    const maxLen = Math.max(...lengths);
    expect(maxLen / median).toBeLessThanOrEqual(EDITORIAL_OPTION_LENGTH_MAX_RATIO);

    const correctOpt = quiz3.options.find((o) => o.option_id === 'opt_w9f3k7m2')!;
    const distractorLengths = quiz3.options
      .filter((o) => o.option_id !== 'opt_w9f3k7m2')
      .map((o) => o.label.trim().length);
    const medianDistractor = computeMedian(distractorLengths);
    expect(correctOpt.label.trim().length / medianDistractor).toBeLessThanOrEqual(
      EDITORIAL_OPTION_LENGTH_MAX_RATIO
    );

    // No banned learner copy
    const learnerTexts = [
      quiz3.title,
      quiz3.prompt_markdown,
      ...quiz3.options.map((o) => o.label),
      ...Object.values(quiz3.server_only.per_option_rationales),
      quiz3.server_only.explanation_summary,
    ];
    for (const text of learnerTexts) {
      expect(
        checkLearnerStringForBannedTerms({ text, followedByInterpolation: false }),
        `Banned term in Quiz 3 text: ${text}`
      ).toEqual([]);
      expect(text).not.toMatch(TOKENS_AS_COST_RE);
    }
  });

  it('F4: Steps 2 and 4 use guess_and_run What-if Labs with zero banned learner copy, no cost-meaning tokens, and no internal widget name', async () => {
    const bundle = await loadLesson111();

    const stopRule = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_stop_rule_lab'
    )?.asset;
    expect(stopRule?.widget_kind).toBe('what_if_lab');
    if (stopRule?.widget_kind !== 'what_if_lab') return;
    expect(stopRule.lab.form).toBe('guess_and_run');
    if (stopRule.lab.form !== 'guess_and_run') return;
    expect(stopRule.lab.goal).toBe('Handle all four example replies the right way.');
    expect(stopRule.lab.controls).toHaveLength(2);
    expect(stopRule.lab.rows).toHaveLength(4);
    expect(stopRule.lab.guess.options).toHaveLength(3);

    const roundLimit = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_round_limit_lab'
    )?.asset;
    expect(roundLimit?.widget_kind).toBe('what_if_lab');
    if (roundLimit?.widget_kind !== 'what_if_lab') return;
    expect(roundLimit.lab.form).toBe('guess_and_run');
    if (roundLimit.lab.form !== 'guess_and_run') return;
    expect(roundLimit.lab.goal).toContain('eight warehouses');
    expect(roundLimit.lab.controls).toHaveLength(2);
    expect(roundLimit.lab.rows).toHaveLength(2);
    expect(roundLimit.lab.guess.options).toHaveLength(3);

    for (const labAsset of [stopRule, roundLimit]) {
      const learnerTexts = [
        labAsset.title,
        ...collectLabTexts(labAsset.lab).map((slice) => slice.text),
      ];
      for (const text of learnerTexts) {
        expect(
          checkLearnerStringForBannedTerms({ text, followedByInterpolation: false }),
          `Banned term in ${labAsset.asset_id} text: ${text}`
        ).toEqual([]);
        expect(text, `Cost-meaning token in ${labAsset.asset_id}: ${text}`).not.toMatch(
          TOKENS_AS_COST_RE
        );
        expect(text, `Internal widget name in ${labAsset.asset_id}: ${text}`).not.toMatch(
          /\bWhat-?if\s+Lab\b/i
        );
      }
    }
  });

  it('F5: teaching beat openers use layout-agnostic phrasing without "on the left" or "on the right"', async () => {
    const bundle = await loadLesson111();

    for (const beat of bundle.lesson.teaching_beats) {
      expect(beat.learner.opener, `${beat.beat_id} opener`).not.toMatch(/\bon the (?:left|right)\b/i);
      expect(beat.learner.try_it, `${beat.beat_id} try_it`).not.toMatch(/\bon the (?:left|right)\b/i);
    }

    const beat1 = bundle.lesson.teaching_beats.find((b) => b.beat_id === 'beat_1_loop_structure');
    const beat2 = bundle.lesson.teaching_beats.find(
      (b) => b.beat_id === 'beat_2_stop_reason_branching'
    );
    expect(beat1?.learner.opener).toContain('in the diagram');
    expect(beat2?.learner.opener).toContain('four example replies in this step');
  });
});
