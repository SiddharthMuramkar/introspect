import { beforeAll, describe, expect, it } from 'vitest';
import { compileScenarioWalkthroughSurface } from '@/lib/a2ui/server-compiler';
import { stripServerOnlyToolInput } from '@/lib/a2ui/redaction';
import type { ScenarioStageInput } from '@/lib/a2ui/scenario-walkthrough';
import { withoutRightChoices } from '@/lib/ai/view-right-choice';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import { assetsOfKind, loadPublicCourse, walkthroughAsTutorInput } from '../helpers/new-view-inputs';

let assets: WidgetAssetDocument[];
beforeAll(async () => {
  assets = (await loadPublicCourse()).assets;
});

const walkthrough = () =>
  walkthroughAsTutorInput(
    structuredClone(
      assetsOfKind(assets, 'scenario_walkthrough').find(
        (asset) => asset.asset_id === 'asset_d1_t3_l1_handoff_walkthrough'
      )!
    )
  );

describe('The marked right choice never reaches the browser (#167)', () => {
  it('takes the mark out of every decision and leaves the rest of the view as it was', () => {
    const input = walkthrough();
    const expected = structuredClone(input) as { stages: Array<{ rightChoiceId?: string }> };
    for (const stage of expected.stages) delete stage.rightChoiceId;
    expect(withoutRightChoices(input)).toEqual(expected);
  });

  it('does not change what it was given, because the server still checks it', () => {
    const input = walkthrough();
    const before = structuredClone(input);
    withoutRightChoices(input);
    expect(input).toEqual(before);
  });

  it('finds the mark at any level and in any spelling', () => {
    expect(
      withoutRightChoices({
        title: 'A case',
        rightChoices: { s1: 'a' },
        right_choice_id: 'a',
        stages: [
          {
            stageId: 's1',
            RightChoiceID: 'a',
            correctChoiceId: 'a',
            choices: [
              { choiceId: 'a', label: 'Ask first', isRight: true },
              { choiceId: 'b', label: 'Ship it', is_correct: false },
            ],
          },
        ],
      })
    ).toEqual({
      title: 'A case',
      stages: [
        {
          stageId: 's1',
          choices: [
            { choiceId: 'a', label: 'Ask first' },
            { choiceId: 'b', label: 'Ship it' },
          ],
        },
      ],
    });
  });

  it('drops a call that arrives as one broken string with the mark in it', () => {
    expect(withoutRightChoices('{"stages":[{"rightChoiceId":"a"')).toBe('');
    expect(withoutRightChoices({ stages: '[{"right_choice_id":"a"}' })).toEqual({ stages: '' });
    expect(withoutRightChoices('is_right: true')).toBe('');
    expect(withoutRightChoices('Which choice do you take?')).toBe('Which choice do you take?');
  });

  it('preserves ordinary English walkthrough prose mentioning "is correct", "is right", or code identifiers', () => {
    const input = walkthrough();
    input.title = 'Verify the extracted total is correct before refunding';
    input.stages[0].promptMarkdown =
      'How do you check if the policy is right and verify whether isCorrect was computed in code?';
    input.stages[0].choices[0].label = 'Validate the schema is right before calling refund';
    input.stages[0].choices[0].consequenceMarkdown =
      'Choosing the right choice depends on checking that the amount is correct in PreToolUse.';
    const cleaned = withoutRightChoices(input);
    expect(cleaned.title).toBe(input.title);
    expect(cleaned.stages[0].promptMarkdown).toBe(input.stages[0].promptMarkdown);
    expect(cleaned.stages[0].choices[0].label).toBe(input.stages[0].choices[0].label);
    expect(cleaned.stages[0].choices[0].consequenceMarkdown).toBe(
      input.stages[0].choices[0].consequenceMarkdown
    );
    expect(cleaned.stages[0]).not.toHaveProperty('rightChoiceId');
  });

  it('leaves no trace in the streamed tool call, the page state or the saved surface', () => {
    const cleaned = withoutRightChoices(walkthrough());
    const compiled = compileScenarioWalkthroughSurface({
      ...cleaned,
      stages: cleaned.stages as ScenarioStageInput[],
    });
    const toBrowser = JSON.stringify([
      stripServerOnlyToolInput('open_scenario_walkthrough', cleaned),
      compiled.createSurfaceMessage,
      compiled.state,
    ]);
    expect(toBrowser).toContain(cleaned.stages[0].choices[0].choiceId);
    expect(toBrowser).not.toMatch(/right_?choice|riskLevel/i);
  });
});
