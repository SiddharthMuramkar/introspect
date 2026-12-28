import { describe, expect, it } from 'vitest';
import {
  ARROW_TAG_MEANINGS,
  BOX_TAG_MEANINGS,
  RISK_TAG_MEANINGS,
  tagMeaningLines,
} from '@/lib/ai/view-tags';
import {
  ArchitectureDiagramAssetSchema,
  ScenarioWalkthroughAssetSchema,
} from '@/lib/content/schemas';

const boxTags = ArchitectureDiagramAssetSchema.shape.nodes.element.shape.role.options;
const arrowTags = ArchitectureDiagramAssetSchema.shape.edges.element.shape.kind.options;
const riskTags = ScenarioWalkthroughAssetSchema.shape.stages.element.shape.choices.element.shape
  .risk_level.unwrap().options;

describe('The meaning of each tag (#167)', () => {
  it('gives every tag that exists today one meaning, and adds no tag', () => {
    expect(Object.keys(BOX_TAG_MEANINGS).sort()).toEqual([...boxTags].sort());
    expect(Object.keys(ARROW_TAG_MEANINGS).sort()).toEqual([...arrowTags].sort());
    expect(Object.keys(RISK_TAG_MEANINGS).sort()).toEqual([...riskTags].sort());
  });

  it('tells the Tutor the tags of the kind it is about to open, one line each', () => {
    const diagram = tagMeaningLines('architecture_diagram');
    for (const tag of [...boxTags, ...arrowTags]) {
      expect(diagram.filter((line) => line.startsWith(`- ${tag}: `)), tag).toHaveLength(1);
    }
    const walkthrough = tagMeaningLines('scenario_walkthrough');
    for (const tag of riskTags) {
      expect(walkthrough.filter((line) => line.startsWith(`- ${tag}: `)), tag).toHaveLength(1);
    }
    expect(tagMeaningLines('concept_check')).toEqual([]);
  });
});
