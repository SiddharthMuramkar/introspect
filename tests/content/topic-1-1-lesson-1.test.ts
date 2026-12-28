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

  it('F4: stop_reason concept check removes evaluative option details, aligns snippet to while (true), and uses in-scope Beat 2 distractors', async () => {
    const bundle = await loadLesson111();
    const check = bundle.assets.find(
      (a) => a.asset.asset_id === 'asset_d1_t1_l1_stop_reason_check'
    )?.asset;
    expect(check?.widget_kind).toBe('concept_check');
    if (check?.widget_kind !== 'concept_check') return;

    expect(check.check_id).toBe('chk_d1_t1_l1_stop_reason');
    expect(check.code_snippet).toContain('while (true)');
    expect(check.code_snippet).not.toContain('turn < 3');
    expect(check.tutor_notes).toContain('while-loop');

    expect(check.options).toHaveLength(4);
    expect(check.options.map((o) => o.option_id).sort()).toEqual([
      'opt_d39gyzmf',
      'opt_gb5qh55c',
      'opt_pczpg7hb',
      'opt_r9dwq6s4',
    ]);
    expect(check.server_only.correct_option_ids).toEqual(['opt_d39gyzmf']);

    for (const opt of check.options) {
      expect(opt.detail, `option ${opt.option_id} must not expose evaluative detail`).toBeUndefined();
      expect(opt.label).not.toMatch(/3-turn|turn 2|turn 3|three tools|safety cap|tool_choice|strip assistant/i);
    }

    const lengths = check.options.map((o) => o.label.trim().length);
    const median = computeMedian(lengths);
    const maxLen = Math.max(...lengths);
    expect(maxLen / median).toBeLessThanOrEqual(EDITORIAL_OPTION_LENGTH_MAX_RATIO);

    const learnerTexts = [
      check.title,
      check.prompt_markdown,
      ...check.options.map((o) => o.label),
      ...Object.values(check.server_only.per_option_rationales),
      check.server_only.explanation_summary,
    ];
    for (const text of learnerTexts) {
      expect(
        checkLearnerStringForBannedTerms({ text, followedByInterpolation: false }),
        `Banned term in stop_reason check text: ${text}`
      ).toEqual([]);
      expect(text).not.toMatch(TOKENS_AS_COST_RE);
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
    expect(beat2?.learner.opener).toContain('in this step');
  });
});
