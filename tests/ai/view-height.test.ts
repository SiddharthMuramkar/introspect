import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { checkNewView, type NewView } from '@/lib/ai/view-checks';
import { estimateOpeningHeight } from '@/lib/ai/view-height';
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
    const compared = authoredViews().filter(({ id }) => measured.has(id));
    expect(compared.length).toBeGreaterThan(90);
    const off = compared.flatMap(({ id, view }) => {
      const real = measured.get(id)!;
      const guess = Math.round(estimateOpeningHeight(view).bodyPx);
      return guess < real - 12 || guess > real * 1.15 ? [`${id}: ${guess} for ${real}`] : [];
    });
    expect(off).toEqual([]);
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
});
