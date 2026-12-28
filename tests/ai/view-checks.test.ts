import { beforeAll, describe, expect, it } from 'vitest';
import { checkNewView } from '@/lib/ai/view-checks';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import { assetsOfKind, loadPublicCourse, walkthroughAsTutorInput } from '../helpers/new-view-inputs';

let assets: WidgetAssetDocument[];
beforeAll(async () => {
  assets = (await loadPublicCourse()).assets;
});

function assetById<K extends WidgetAssetDocument['widget_kind']>(kind: K, id: string) {
  const found = assetsOfKind(assets, kind).find((asset) => asset.asset_id === id);
  if (!found) throw new Error(`No authored ${kind} ${id}`);
  return structuredClone(found);
}

describe('A new Scenario Walkthrough (#167)', () => {
  const walkthrough = () =>
    walkthroughAsTutorInput(assetById('scenario_walkthrough', 'asset_d1_t3_l1_handoff_walkthrough'));
  const codes = (input: ReturnType<typeof walkthrough>) =>
    checkNewView({ kind: 'scenario_walkthrough', input }).map((problem) => problem.code);

  it('passes with two decisions, a tag on every choice and the right choice tagged lowest', () => {
    expect(codes(walkthrough())).toEqual([]);
  });

  it('fails when one choice has no risk tag, or a tag that does not exist', () => {
    for (const tag of [undefined, '', 'moderate']) {
      const input = walkthrough();
      input.stages[1].choices[0].riskLevel = tag;
      expect(codes(input), String(tag)).toEqual(['risk_tag_missing']);
    }
  });

  it('fails when the right choice is tagged riskier than a wrong one', () => {
    const input = walkthrough();
    const [stage] = input.stages;
    for (const choice of stage.choices) {
      choice.riskLevel = choice.choiceId === stage.rightChoiceId ? 'medium' : 'low';
    }
    expect(codes(input)).toEqual(['right_choice_riskier']);
  });

  it('fails when only one of the wrong choices is tagged safer than the right one', () => {
    const input = walkthrough();
    const [stage] = input.stages;
    const wrong = stage.choices.filter((choice) => choice.choiceId !== stage.rightChoiceId);
    stage.choices.find((choice) => choice.choiceId === stage.rightChoiceId)!.riskLevel = 'medium';
    for (const choice of wrong) choice.riskLevel = 'high';
    wrong[0].riskLevel = 'low';
    expect(codes(input)).toEqual(['right_choice_riskier']);
  });

  it('allows the right choice to share its tag with a wrong one', () => {
    const input = walkthrough();
    for (const choice of input.stages[0].choices) choice.riskLevel = 'medium';
    expect(codes(input)).toEqual([]);
  });

  it('fails when a decision does not say which of its own choices is right', () => {
    for (const mark of [undefined, '', 'choice_from_nowhere']) {
      const input = walkthrough();
      (input.stages[0] as { rightChoiceId?: string }).rightChoiceId = mark;
      expect(codes(input), String(mark)).toEqual(['right_choice_unknown']);
    }
  });

  it('fails with more than two decisions', () => {
    const input = walkthrough();
    const [first, second] = input.stages;
    for (const choice of second.choices) choice.nextStageId = 'third';
    input.stages.push({
      ...structuredClone(first),
      stageId: 'third',
      choices: structuredClone(first).choices.map((c) => ({ ...c, nextStageId: null })),
    });
    expect(codes(input)).toEqual(['too_many_decisions']);
  });

  it('fails when a choice id gives the right choice away, because ids reach the browser', () => {
    const input = walkthrough();
    const [stage] = input.stages;
    stage.choices.find((choice) => choice.choiceId === stage.rightChoiceId)!.choiceId = 'choice_correct';
    stage.rightChoiceId = 'choice_correct';
    expect(codes(input)).toEqual(['telling_id']);
  });

  it('accepts the tags and the right choices of every authored walkthrough', () => {
    const wrongTags = assetsOfKind(assets, 'scenario_walkthrough').flatMap((asset) =>
      checkNewView({ kind: 'scenario_walkthrough', input: walkthroughAsTutorInput(asset) })
        .filter((problem) => problem.code !== 'too_many_decisions')
        .map((problem) => `${asset.asset_id}: ${problem.code}`)
    );
    expect(wrongTags).toEqual([]);
  });
});
