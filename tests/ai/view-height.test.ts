import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { checkNewView, type NewView } from '@/lib/ai/view-checks';
import {
  HEIGHT_MARGIN_PX,
  estimateOpeningHeight,
  estimateSimulationOpeningHeight,
} from '@/lib/ai/view-height';
import { WIDGET_MAX_DEFAULT_HEIGHT_PX } from '@/lib/widget-heights/check';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import {
  assetsOfKind,
  conceptCheckAsTutorInput,
  configAsTutorInput,
  diagramAsTutorInput,
  loadPublicCourse,
  walkthroughAsTutorInput,
} from '../helpers/new-view-inputs';

let assets: WidgetAssetDocument[];
/** The saved height of each widget on the first Step that shows it, before anything was pressed. */
const measured = new Map<string, number>();
beforeAll(async () => {
  assets = (await loadPublicCourse()).assets;
  const saved = JSON.parse(fs.readFileSync('tests/visual/widget-heights.baseline.json', 'utf8')) as {
    viewports: Record<string, Record<string, number>>;
  };
  for (const [key, height] of Object.entries(saved.viewports['1512x850'])) {
    const assetId = key.split('/').at(-1)!;
    if (!measured.has(assetId)) measured.set(assetId, height);
  }
});

function authoredViews(): Array<{ id: string; view: NewView }> {
  return [
    ...assetsOfKind(assets, 'scenario_walkthrough').map((a) => ({
      id: a.asset_id,
      view: { kind: a.widget_kind, input: walkthroughAsTutorInput(a) },
    })),
    ...assetsOfKind(assets, 'architecture_diagram').map((a) => ({
      id: a.asset_id,
      view: { kind: a.widget_kind, input: diagramAsTutorInput(a) },
    })),
    ...assetsOfKind(assets, 'config_inspector').map((a) => ({
      id: a.asset_id,
      view: { kind: a.widget_kind, input: configAsTutorInput(a) },
    })),
    ...assetsOfKind(assets, 'concept_check').map((a) => ({
      id: a.asset_id,
      view: { kind: a.widget_kind, input: conceptCheckAsTutorInput(a) },
    })),
  ];
}

describe('How tall a new view opens (#167)', () => {
  it('comes close to the saved height of every authored widget, and is never much lower', () => {
    // Ticket #178 removed the 3rd tab (`.claude/settings.json`) from this inspector, shrinking its
    // tab bar from 2 rows (648 px in the frozen pre-Spec-4 baseline) to 1 row (~602 px).
    const NARROWED_IN_SPEC4 = new Set(['asset_d3_t2_l2_ex2_workspace_inspector']);
    const compared = authoredViews().filter(
      ({ id }) => measured.has(id) && !NARROWED_IN_SPEC4.has(id)
    );
    // Spec 4 replaced 16 legacy checks/diagrams with new Labs (not in the pre-Spec-4 baseline)
    // and narrowed 1 inspector from 3 tabs to 2, leaving 73 unchanged authored legacy views.
    expect(compared.length).toBeGreaterThan(70);
    const off = compared.flatMap(({ id, view }) => {
      const real = measured.get(id)!;
      const guess = Math.round(estimateOpeningHeight(view).bodyPx);
      return guess < real - 12 || guess > real * 1.15 ? [`${id}: ${guess} for ${real}`] : [];
    });
    expect(off).toEqual([]);

    const narrowed = authoredViews().find(({ id }) => id === 'asset_d3_t2_l2_ex2_workspace_inspector')!;
    expect(Math.round(estimateOpeningHeight(narrowed.view).bodyPx)).toBeLessThan(
      measured.get('asset_d3_t2_l2_ex2_workspace_inspector')!
    );
  });

  /**
   * Views of made-up words, with a title and mostly with the box "From your tutor". They were drawn
   * by the real components with the real styles and fonts in Chromium, 712 px wide, on 2026-12-28.
   */
  const drawn = JSON.parse(
    fs.readFileSync('tests/ai/fixtures/new-view-heights.json', 'utf8')
  ) as Array<{ name: string; measuredPx: number; view: NewView }>;

  it('comes close to the drawn height of new views, with their title and their box', () => {
    const off = drawn.flatMap(({ name, measuredPx, view }) => {
      const guess = Math.round(estimateOpeningHeight(view).totalPx);
      return guess < measuredPx - 30 || guess > measuredPx * 1.15
        ? [`${name}: ${guess} for ${measuredPx}`]
        : [];
    });
    expect(off).toEqual([]);
  });

  it('refuses every view that is really taller than 1,140 px when it opens', () => {
    for (const { name, measuredPx, view } of drawn) {
      const codes = checkNewView(view).map((problem) => problem.code);
      if (measuredPx > 1140) expect(codes, name).toContain('too_tall');
      if (measuredPx < 950) expect(codes, name).not.toContain('too_tall');
    }
  });

  it('counts the box "From your tutor"', () => {
    const { view } = drawn.find(({ name }) => name === 'conf4')!;
    if (view.kind !== 'config_inspector') throw new Error('Expected an exercise');
    const tooTall = (input: typeof view.input) =>
      checkNewView({ kind: view.kind, input }).some((problem) => problem.code === 'too_tall');
    expect(tooTall(view.input)).toBe(false);
    expect(tooTall({ ...view.input, explanationNote: 'One more thing to know. '.repeat(24) })).toBe(true);
  });

  it('estimates concept_check opening height and refuses oversized checks', () => {
    const compact = {
      kind: 'concept_check' as const,
      input: {
        prompt: 'Which hook runs before a tool executes?',
        options: [
          { id: 'a', label: 'PreToolUse' },
          { id: 'b', label: 'PostToolUse' },
          { id: 'c', label: 'Stop' },
        ],
        answerKey: 'a',
        rationale: 'PreToolUse intercepts calls before the tool runs.',
        perOptionRationales: {
          a: 'PreToolUse runs before the tool executes.',
          b: 'PostToolUse runs after the tool finishes.',
          c: 'Stop runs at the end of a turn.',
        },
      },
    };
    expect(estimateOpeningHeight(compact).totalPx).toBeLessThan(700);
    expect(checkNewView(compact).map((p) => p.code)).not.toContain('too_tall');

    const tall = {
      kind: 'concept_check' as const,
      input: {
        ...compact.input,
        prompt:
          'Analyze the full hook configuration below carefully and decide which enforcement layer stops an over-cap refund before execution. '.repeat(
            6
          ),
        codeSnippet: Array.from({ length: 14 }, (_, i) => `const rule_${i} = checkLimit(order_${i});`).join('\n'),
        options: [
          {
            id: 'a',
            label:
              'PreToolUse intercepts the tool call before execution and returns permissionDecision deny when the requested refund exceeds the store cap. '.repeat(
                3
              ),
          },
          {
            id: 'b',
            label:
              'PostToolUse inspects the result after execution and normalizes timestamps and status fields into readable strings for the model. '.repeat(
                3
              ),
          },
          {
            id: 'c',
            label:
              'System prompt instructions remind the assistant to double-check every refund amount before calling any payment tool on behalf of a customer. '.repeat(
                3
              ),
          },
          {
            id: 'd',
            label:
              'Stop hook verifies the final assistant output after all tool calls finish and appends an audit summary to the session log. '.repeat(
                3
              ),
          },
          {
            id: 'e',
            label:
              'Client-side UI formatting highlights the dollar amount in amber after the refund response has already been sent back to the caller. '.repeat(
                3
              ),
          },
        ],
        perOptionRationales: {
          a: 'PreToolUse runs before the tool executes.',
          b: 'PostToolUse runs after the tool finishes.',
          c: 'Prompts are not deterministic code gates.',
          d: 'Stop runs after tools already executed.',
          e: 'UI formatting does not block tool calls.',
        },
      },
    };
    expect(estimateOpeningHeight(tall).totalPx).toBeGreaterThan(WIDGET_MAX_DEFAULT_HEIGHT_PX);
    expect(checkNewView(tall).map((p) => p.code)).toContain('too_tall');
  });

  it('calibrates simulation_lab extra-view opening height against all 5 authored baselines and flags overflowing tutorAnnotation', () => {
    const sims = assetsOfKind(assets, 'simulation_lab');
    expect(sims).toHaveLength(5);

    const limit = WIDGET_MAX_DEFAULT_HEIGHT_PX - HEIGHT_MARGIN_PX;
    for (const sim of sims) {
      const savedHeight = measured.get(sim.asset_id);
      expect(savedHeight, sim.asset_id).toBeDefined();
      const withoutNote = estimateSimulationOpeningHeight(sim);
      // Authored bodyPx matches baseline closely and fits <= 1,140 - margin without a tutorAnnotation
      expect(withoutNote.bodyPx, sim.asset_id).toBeGreaterThanOrEqual(savedHeight! - 12);
      expect(withoutNote.totalPx, sim.asset_id).toBeLessThanOrEqual(limit);
    }

    // Adding a multi-sentence tutorAnnotation pushes the 4 tall simulators above the opening height ceiling
    const note = {
      tutorAnnotation:
        'Try stepping through each event carefully and compare how the policy handles repeated retries versus stopping early.',
    };
    for (const archetype of [
      'agentic_loop',
      'tool_choice_router',
      'context_compaction',
      'validation_retry',
    ] as const) {
      const sim = sims.find((a) => a.archetype === archetype)!;
      expect(estimateSimulationOpeningHeight(sim, note).totalPx, archetype).toBeGreaterThan(limit);
    }
  });
});
