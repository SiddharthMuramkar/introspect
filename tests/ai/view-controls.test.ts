import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { checkNewView } from '@/lib/ai/view-checks';
import {
  checkViewText,
  controlLines,
  describeFinishedView,
  introductionToShow,
  introductionToShowForViews,
  type FinishedView,
} from '@/lib/ai/view-controls';
import { WidgetAssetSchema, type LessonDocument, type WidgetAssetDocument } from '@/lib/content/schemas';
import {
  conceptCheckAsTutorInput,
  configAsTutorInput,
  diagramAsTutorInput,
  loadPublicCourse,
  walkthroughAsTutorInput,
} from '../helpers/new-view-inputs';

type AnotherWayAsset = Exclude<
  WidgetAssetDocument,
  { widget_kind: 'request_lab' | 'what_if_lab' }
>;

const isAnotherWayAsset = (asset: WidgetAssetDocument): asset is AnotherWayAsset =>
  asset.widget_kind !== 'request_lab' && asset.widget_kind !== 'what_if_lab';

let lessons: LessonDocument[];
let assets: AnotherWayAsset[];
beforeAll(async () => {
  const course = await loadPublicCourse();
  const fixtureDiagram = WidgetAssetSchema.parse(
    parseYaml(
      fs.readFileSync(
        path.resolve('content/fixtures/look-lock/assets/asset_ll_d1_diagram.yaml'),
        'utf8'
      )
    )
  );
  lessons = course.lessons;
  assets = [
    ...course.assets.filter(isAnotherWayAsset),
    ...(isAnotherWayAsset(fixtureDiagram) ? [fixtureDiagram] : []),
  ];
});

function viewOf(asset: AnotherWayAsset): FinishedView {
  switch (asset.widget_kind) {
    case 'scenario_walkthrough':
      return describeFinishedView({ kind: asset.widget_kind, input: walkthroughAsTutorInput(asset) });
    case 'architecture_diagram':
      return describeFinishedView({ kind: asset.widget_kind, input: diagramAsTutorInput(asset) });
    case 'config_inspector':
      return describeFinishedView({ kind: asset.widget_kind, input: configAsTutorInput(asset) });
    case 'concept_check':
      return describeFinishedView({ kind: asset.widget_kind, input: conceptCheckAsTutorInput(asset) });
    case 'simulation_lab':
      return describeFinishedView({ kind: asset.widget_kind, asset });
  }
}
const view = (assetId: string) => viewOf(assets.find((asset) => asset.asset_id === assetId)!);
const codes = (text: string, shown: FinishedView, open?: FinishedView['questions']) =>
  checkViewText(text, shown, 'The introduction', open).map((problem) => problem.code);

const LOOP_SIM = 'asset_d1_t1_l2_loop_sim';
const HOOK_LAB = 'asset_d1_t3_l3_ex1_hook_lab';
const WALKTHROUGH = 'asset_d1_t3_l1_handoff_walkthrough';
const DIAGRAM = 'asset_ll_d1_diagram';
const CONFIG = 'asset_d1_t3_l2_hooks_config';

describe('An introduction names only what the view has (#167)', () => {
  /** The authors wrote these texts for the five "Show me another way" widget kinds. */
  const authoredTexts = () =>
    lessons.flatMap((lesson) =>
      lesson.teaching_beats.flatMap((beat) => {
        const asset = assets.find((a) => a.asset_id === beat.asset_ids[0]);
        if (!asset) return [];
        return [
          {
            where: `${lesson.lesson_id}/${beat.beat_id}`,
            asset,
            tryIt: beat.learner.try_it,
            opener: beat.learner.opener,
          },
        ];
      })
    );

  it('accepts what the authors wrote next to every Step widget', () => {
    const refused = authoredTexts().flatMap(({ where, asset, tryIt, opener }) =>
      [tryIt, opener].flatMap((text) =>
        checkViewText(text, viewOf(asset), where).map((p) => `${where} ${p.code}: ${p.message}`)
      )
    );
    expect(refused).toEqual([]);
  });

  it('refuses nearly all of those tasks next to a view of another kind', () => {
    const others = [LOOP_SIM, WALKTHROUGH, DIAGRAM, CONFIG].map(view);
    let shown = 0;
    let refused = 0;
    for (const { asset, tryIt } of authoredTexts()) {
      for (const other of others) {
        if (other.kind === asset.widget_kind) continue;
        shown += 1;
        if (codes(tryIt, other).includes('names_missing_control')) refused += 1;
      }
    }
    expect(refused / shown).toBeGreaterThan(0.95);
  });

  it('refuses the low cap for the simulator whose cap is fixed, and allows the real Hook Lab label', () => {
    const lowCap = 'Run it twice, once with a low cap, and compare what the loop does.';
    expect(codes(lowCap, view(LOOP_SIM))).toEqual(['names_missing_control']);
    expect(codes('Set the cap to 2, then click Run event.', view(LOOP_SIM))).toEqual([
      'names_missing_control',
    ]);
    expect(codes('Lower the refund limit, then click Check rules.', view(HOOK_LAB))).toEqual([]);
    expect(codes('Click "Refund limit", then press Check rules.', view(HOOK_LAB))).toEqual([
      'names_missing_control',
    ]);
    expect(
      codes('Set "When a refund is over $" to 500, then click Check rules.', view(HOOK_LAB))
    ).toEqual([]);
  });

  it('refuses a button, a slider or a decision that is not there', () => {
    for (const [text, assetId] of [
      ['Click Run event and watch the counter.', WALKTHROUGH],
      ['Pick a plan, then press **Submit**.', WALKTHROUGH],
      ['Make Decision 9 first.', WALKTHROUGH],
      ['Drag the slider to see more turns.', LOOP_SIM],
      ['Press the "Retry policy" box.', DIAGRAM],
      ['Click Next to follow the request.', DIAGRAM],
      ['Fix the file and click Check my work.', DIAGRAM],
      ['Follow the arrows from the request.', CONFIG],
    ] as const) {
      expect(codes(text, view(assetId)), text).toEqual(['names_missing_control']);
    }
  });

  it('refuses a second decision when the view asks for one', () => {
    const shown = { ...view(WALKTHROUGH), decisions: 1 };
    for (const text of ['Make both decisions.', 'The second decision is harder.']) {
      expect(codes(text, shown), text).toEqual(['names_missing_control']);
      expect(codes(text, { ...shown, decisions: 2 }), text).toEqual([]);
    }
  });

  it('offers Reference diff only when the exercise has a reference', () => {
    const asset = assets.find((a) => a.asset_id === CONFIG)!;
    if (asset.widget_kind !== 'config_inspector') throw new Error('Expected an exercise');
    const input = configAsTutorInput(asset);
    const text = 'Repair the first hook, then compare it under Reference diff.';
    expect(codes(text, describeFinishedView({ kind: 'config_inspector', input }))).toEqual([]);
    const without = {
      ...input,
      referenceFiles: undefined,
      tabs: input.tabs.map((tab) => ({ ...tab, referenceContent: undefined })),
    };
    expect(codes(text, describeFinishedView({ kind: 'config_inspector', input: without }))).toEqual([
      'names_missing_control',
    ]);
  });

  it('refuses a choice named by its letter or place, because the page mixes the order', () => {
    for (const text of ['Think about option B first.', 'Look at the second choice.']) {
      expect(codes(text, view(WALKTHROUGH)), text).toEqual(['names_a_position']);
    }
  });

  it('says what is there instead, so the text can be put right in one go', () => {
    const [problem] = checkViewText('Click Play.', view(LOOP_SIM), 'The introduction');
    expect(problem.message).toContain('"Play"');
    expect(problem.message).toContain('"Run event"');
  });
});

describe('No text gives away an open answer (#167)', () => {
  const asking = () =>
    assets.filter(
      (asset) => asset.widget_kind === 'concept_check' || asset.widget_kind === 'scenario_walkthrough'
    );

  it('refuses a text that states the right option, for every authored question', () => {
    const missed = asking().flatMap((asset) => {
      const shown = viewOf(asset);
      return shown.questions
        .filter((q) => !codes(`Here is what works: ${q.right.join(' and ')}.`, shown).includes('gives_answer_away'))
        .map((q) => `${asset.asset_id}: ${q.right.join(' | ')}`);
    });
    expect(missed).toEqual([]);
  });

  it('allows a text that sets all options side by side, and the question itself', () => {
    const refused = asking().flatMap((asset) => {
      const shown = viewOf(asset);
      return shown.questions.flatMap((q) =>
        [q.prompt, `Compare these: ${[...q.wrong, ...q.right].join('; ')}.`]
          // A later decision may build on the right answer to an earlier one, so judge each alone.
          .filter((text) =>
            codes(text, { ...shown, questions: [q] }).includes('gives_answer_away')
          )
          .map((text) => `${asset.asset_id}: ${text}`)
      );
    });
    expect(refused).toEqual([]);
  });

  it('refuses a verdict on a wrong choice, a risk level, and "the right choice is"', () => {
    const shown = view(WALKTHROUGH);
    const [question] = shown.questions;
    for (const text of [
      `Avoid this one: ${question.wrong[0]}.`,
      'One of these is the low-risk way.',
      'The right choice is the one the hook can read.',
    ]) {
      expect(codes(text, shown), text).toContain('gives_answer_away');
    }
  });

  it('refuses a line from the solved file, and allows the line that has to change', () => {
    const shown = view(CONFIG);
    expect(shown.solution.length).toBeGreaterThan(0);
    expect(codes(`Write \`${shown.solution[0]}\` in the first hook.`, shown)).toContain(
      'gives_answer_away'
    );
  });

  it('protects a check that is still open elsewhere on the page', () => {
    const open = view('asset_d1_t3_l2_hook_choice_check').questions;
    const text = `Notice that ${open[0].right[0]}.`;
    expect(codes(text, view(DIAGRAM))).toEqual([]);
    expect(codes(text, view(DIAGRAM), open)).toEqual(['gives_answer_away']);
  });
});

describe('The box "From your tutor" passes the same check before a view is shown (#167)', () => {
  const walkthrough = () => {
    const asset = assets.find((a) => a.asset_id === WALKTHROUGH)!;
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('Expected a walkthrough');
    const input = walkthroughAsTutorInput(asset);
    return { ...input, stages: input.stages.slice(0, 1) };
  };
  const boxCodes = (note: object, openQuestions?: FinishedView['questions']) =>
    checkNewView(
      { kind: 'scenario_walkthrough', input: { ...walkthrough(), ...note } },
      { openQuestions }
    )
      .map((problem) => problem.code)
      .filter((code) => /^(names_|gives_)/.test(code));

  it('reads all three texts of the box', () => {
    for (const field of ['tutorAnnotation', 'explanationNote', 'hint']) {
      expect(boxCodes({ [field]: 'Click Run event to begin.' }), field).toEqual([
        'names_missing_control',
      ]);
    }
    expect(boxCodes({ hint: 'Think about who can stop the call, then click Choose.' })).toEqual([]);
  });

  it('refuses the right choice in the box without repeating it in the reason', () => {
    const input = walkthrough();
    const right = input.stages[0].choices.find(
      (choice) => choice.choiceId === input.stages[0].rightChoiceId
    )!.label;
    const problems = checkNewView({
      kind: 'scenario_walkthrough',
      input: { ...input, hint: `Go for this: ${right}.` },
    }).filter((problem) => problem.code === 'gives_answer_away');
    expect(problems).toHaveLength(1);
    expect(problems[0].message).not.toContain(right);
  });

  it('protects an open check on the page', () => {
    const open = view('asset_d1_t3_l2_hook_choice_check').questions;
    const note = { explanationNote: `Notice that ${open[0].right[0]}.` };
    expect(boxCodes(note)).toEqual([]);
    expect(boxCodes(note, open)).toEqual(['gives_answer_away']);
  });

  it('rejects view body content that gives away an open Step check or the view’s own question', () => {
    const open = view('asset_d1_t3_l2_hook_choice_check').questions;
    const leakSentence = `The right answer is: ${open[0].right[0]}.`;

    // 1. Diagram body leaks open Step check
    const diagramAsset = assets.find((a) => a.asset_id === DIAGRAM)!;
    if (diagramAsset.widget_kind !== 'architecture_diagram') throw new Error('Expected diagram');
    const diagramInput = diagramAsTutorInput(diagramAsset);
    diagramInput.nodes[0].detail = leakSentence;
    expect(
      checkNewView({ kind: 'architecture_diagram', input: diagramInput }, { openQuestions: open }).map(
        (p) => p.code
      )
    ).toContain('gives_answer_away');

    // 2. Walkthrough prompt leaks its own right choice AND leaks open Step check
    const wtOwnLeak = walkthrough();
    const ownRight = wtOwnLeak.stages[0].choices.find(
      (c) => c.choiceId === wtOwnLeak.stages[0].rightChoiceId
    )!.label;
    wtOwnLeak.stages[0].contextNote = `Always choose this: ${ownRight}.`;
    expect(
      checkNewView({ kind: 'scenario_walkthrough', input: wtOwnLeak }).map((p) => p.code)
    ).toContain('gives_answer_away');

    const wtPageLeak = walkthrough();
    wtPageLeak.subtitle = leakSentence;
    expect(
      checkNewView(
        { kind: 'scenario_walkthrough', input: wtPageLeak },
        { openQuestions: open }
      ).map((p) => p.code)
    ).toContain('gives_answer_away');

    // 3. Config inspector summary leaks open Step check
    const cfgAsset = assets.find((a) => a.asset_id === CONFIG)!;
    if (cfgAsset.widget_kind !== 'config_inspector') throw new Error('Expected config');
    const cfgInput = configAsTutorInput(cfgAsset);
    cfgInput.tabs[0].summary = leakSentence;
    expect(
      checkNewView({ kind: 'config_inspector', input: cfgInput }, { openQuestions: open }).map(
        (p) => p.code
      )
    ).toContain('gives_answer_away');

    // 4. Concept check prompt leaks open Step check
    const ccAsset = assets.find((a) => a.asset_id === 'asset_d1_t3_l2_hook_choice_check')!;
    if (ccAsset.widget_kind !== 'concept_check') throw new Error('Expected concept_check');
    const ccInput = conceptCheckAsTutorInput(ccAsset);
    ccInput.prompt = `Remember: ${open[0].right[0]}. Which choice matches?`;
    expect(
      checkNewView({ kind: 'concept_check', input: ccInput }, { openQuestions: open }).map(
        (p) => p.code
      )
    ).toContain('gives_answer_away');
  });
});

describe('The introduction that the Learner reads (#167)', () => {
  it('supports multi-view turns via introductionToShowForViews while still enforcing controls and open answers', () => {
    const diagramView = view(DIAGRAM);
    const checkView = view('asset_d1_t3_l2_hook_choice_check');
    const bothIntro = 'Opened the diagram and quick check below [1].';
    expect(introductionToShowForViews(bothIntro, [diagramView, checkView])).toBe(bothIntro);

    // Rejects a control that neither view has
    const badControl = introductionToShowForViews(
      'Click Run event on the diagram and quick check.',
      [diagramView, checkView]
    );
    expect(badControl).not.toContain('Run event');

    // Rejects leaking the open check's right answer
    const leaky = introductionToShowForViews(
      `Opened the diagram and quick check — the right answer is ${checkView.questions[0].right[0]}.`,
      [diagramView, checkView]
    );
    expect(leaky).not.toContain(checkView.questions[0].right[0]);
  });
  it('keeps a good one, and replaces a bad one by a plain one about the finished view', () => {
    const shown = view(LOOP_SIM);
    const good = 'Click Run event after each choice and watch what the loop does next.';
    expect(introductionToShow(good, shown)).toBe(good);
    const plain = introductionToShow('Run it twice, once with a low cap.', shown);
    expect(plain).toContain('Run event');
    expect(introductionToShow('  ', shown)).toBe(plain);
  });

  it('has a plain one that passes its own check for every authored widget', () => {
    const problems = assets.flatMap((asset) => {
      const shown = viewOf(asset);
      return checkViewText(introductionToShow('', shown), shown, asset.asset_id);
    });
    expect(problems).toEqual([]);
  });

  it('is written from lines that list the controls and never the answer', () => {
    const lines = controlLines(view(WALKTHROUGH)).join('\n');
    expect(lines).toContain('"Choose"');
    expect(controlLines(view(LOOP_SIM)).join('\n')).toContain('"Run event"');
    for (const asset of assets) {
      const shown = viewOf(asset);
      const text = controlLines(shown).join('\n');
      for (const right of shown.questions.flatMap((question) => question.right)) {
        expect(text.includes(right), asset.asset_id).toBe(false);
      }
    }
  });
});
