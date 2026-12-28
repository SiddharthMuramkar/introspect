import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabWidgetKind } from '@/lib/labs/kinds';

export type LabAsset = Extract<WidgetAssetDocument, { widget_kind: LabWidgetKind }>;

/** One complete sample per form, with an invented story. The pictures use the same files. */
export const LAB_SAMPLES = {
  turns: 'asset_ll_frozen_lab_turns',
  build: 'asset_ll_frozen_lab_build',
  size: 'asset_ll_frozen_lab_size',
  order: 'asset_ll_frozen_lab_order',
  guess_and_run: 'asset_ll_frozen_lab_guess',
  change_a_fact: 'asset_ll_frozen_lab_fact',
} as const;

export type LabSampleForm = keyof typeof LAB_SAMPLES;

const SAMPLE_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock-frozen/labs/assets');

/** The sample as written, for tests that break one field. */
export function readRawLabSample(form: LabSampleForm): Record<string, unknown> {
  const file = path.join(SAMPLE_DIR, `${LAB_SAMPLES[form]}.yaml`);
  return parseYaml(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
}

export function readLabSample(form: LabSampleForm): LabAsset {
  return WidgetAssetSchema.parse(readRawLabSample(form)) as LabAsset;
}

/** A real Lesson's lab by its asset id, for the tests of that Lesson. */
export function readLabAsset(assetId: string): LabAsset {
  const domain = /^asset_d(\d)_/.exec(assetId)?.[1];
  const file = path.resolve(process.cwd(), `content/assets/domain-${domain}/${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8'))) as LabAsset;
}
