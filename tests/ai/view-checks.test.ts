import { beforeAll, describe, expect, it } from 'vitest';
import {
  assertNewViewMayBeShown,
  checkNewView,
  checkTutorAnnotationScope,
  NewViewRefusedError,
} from '@/lib/ai/view-checks';
import { getExamContract, type ExamContract } from '@/lib/content/exam-contracts';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import {
  assetsOfKind,
  conceptCheckAsTutorInput,
  configAsTutorInput,
  loadPublicCourse,
  walkthroughAsTutorInput,
} from '../helpers/new-view-inputs';
import { PROFESSIONAL_EXAM_SPECS } from '../helpers/professional-exam-specs';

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

describe('A new Architecture Diagram (#167)', () => {
  type DiagramInput = Extract<
    Parameters<typeof checkNewView>[0],
    { kind: 'architecture_diagram' }
  >['input'];
  const loop = (): DiagramInput & {
    nodes: NonNullable<DiagramInput['nodes']>;
    edges: NonNullable<DiagramInput['edges']>;
  } => ({
    title: 'Model-Driven Agentic Loop Control Flow',
    subtitle: 'How stop_reason drives tool runs, clean endings, and cut-off replies',
    layout: 'dag_tb',
    nodes: [
      { id: 'user_goal', label: 'User Request', role: 'user', detail: 'Initial task prompt appended to messages history.' },
      { id: 'loop_harness', label: 'Agentic Loop Harness', role: 'agent', detail: 'Your program managing message history, tool definitions, and the safety round cap.' },
      { id: 'claude_model', label: 'Claude (Messages API)', role: 'agent', detail: 'Reads message history and tools, then replies with stop_reason and content blocks.' },
      { id: 'stop_router', label: 'stop_reason Evaluator', role: 'policy', detail: 'Code branch checking response.stop_reason: tool_use, end_turn, or max_tokens.' },
      { id: 'tool_runner', label: 'Tool Executor', role: 'tool', detail: 'Runs requested tools and bundles matched results for the next user turn.' },
      { id: 'final_output', label: 'Final Response', role: 'user', detail: 'Returned to the user only when stop_reason is end_turn.' },
      { id: 'truncation_guard', label: 'Truncation Handler', role: 'agent', detail: 'Handles cut-off max_tokens replies: try again with a higher limit, or stop with a clear error.' },
    ],
    edges: [
      { from: 'user_goal', to: 'loop_harness', label: 'Append user prompt', kind: 'data' },
      { from: 'loop_harness', to: 'claude_model', label: 'Send messages + tools', kind: 'data' },
      { from: 'claude_model', to: 'stop_router', label: 'Return stop_reason + blocks', kind: 'data' },
      { from: 'stop_router', to: 'tool_runner', label: "stop_reason === 'tool_use'", kind: 'data' },
      { from: 'tool_runner', to: 'loop_harness', label: 'Append tool_result(tool_use_id)', kind: 'data' },
      { from: 'stop_router', to: 'final_output', label: "stop_reason === 'end_turn'", kind: 'data' },
      { from: 'stop_router', to: 'truncation_guard', label: "stop_reason === 'max_tokens'", kind: 'data' },
    ],
  });
  const codes = (input: DiagramInput) =>
    checkNewView({ kind: 'architecture_diagram', input }).map((problem) => problem.code);
  /** A refund that a hook stops: person asks, Claude calls, the hook hands it to a person. */
  const box = (label: string, role: string, detail?: string): DiagramInput => ({
    title: 'A refund above the limit',
    layout: 'dag_lr',
    nodes: [
      { id: 'ask', label: 'Refund request', role: 'user' },
      { id: 'middle', label, role, ...(detail ? { detail } : {}) },
      { id: 'desk', label: 'Refund desk lead', role: 'human' },
    ],
    edges: [
      { from: 'ask', to: 'middle', label: 'Asks for a $900 refund', kind: 'data' },
      { from: 'middle', to: 'desk', label: 'Hands over the case', kind: 'escalate' },
    ],
  });

  it('passes the authored agent loop, which returns to the program and still ends', () => {
    expect(codes(loop())).toEqual([]);
  });

  it('passes a box for each tag that fits what it shows', () => {
    for (const [label, role, detail] of [
      ['Claude', 'agent'],
      ['Billing subagent', 'agent'],
      ['PreToolUse hook', 'hook'],
      ['Refund limit check', 'hook', 'A PreToolUse script that runs before process_refund.'],
      ['process_refund', 'tool'],
      ['File reader', 'tool'],
      ['Refund limit of $500', 'policy'],
      ['.claude/settings.json deny rule', 'policy'],
    ] as const) {
      expect(codes(box(label, role, detail)), `${label} as ${role}`).toEqual([]);
    }
  });

  it('fails a box whose tag is missing or is not one of the tags that exist', () => {
    for (const role of ['', 'config', 'reviewer', 'database']) {
      expect(codes(box('Refund ledger', role)), role).toEqual(['box_tag_missing']);
    }
  });

  it('fails a box whose tag says something that is not true of it', () => {
    for (const [label, role] of [
      ['Personal settings file', 'human'],
      ['~/.claude/settings.json', 'human'],
      ['Claude', 'human'],
      ['MCP server', 'human'],
      ['CLAUDE.md', 'agent'],
      ['orders.csv', 'tool'],
      ['Message history', 'policy'],
      ['Support specialist', 'policy'],
      ['Claude', 'tool'],
      ['Claude', 'user'],
      ['process_refund', 'hook'],
    ] as const) {
      expect(codes(box(label, role)), `${label} as ${role}`).toEqual(['box_tag_wrong']);
    }
  });

  it('fails a person whose box the page would show under another tag', () => {
    const input = box('Orders MCP server', 'tool');
    input.nodes![0].label = 'Customer prompt';
    expect(codes(input)).toEqual(['box_tag_wrong']);
  });

  it('fails an arrow without a tag, or without words for what is sent', () => {
    const untagged = loop();
    untagged.edges[0].kind = 'next';
    expect(codes(untagged)).toEqual(['arrow_tag_missing']);
    for (const label of ['', '->', 'then', 'Sends', 'data', 'Step 2']) {
      const input = loop();
      input.edges[0].label = label;
      expect(codes(input), label).toEqual(['arrow_says_nothing']);
    }
  });

  it('fails an arrow that leads to no box, or back to the same box', () => {
    const nowhere = loop();
    nowhere.edges.push({ from: 'tool_runner', to: 'ledger', label: 'Saves the order', kind: 'data' });
    expect(codes(nowhere)).toEqual(['arrow_to_nowhere']);
    const itself = loop();
    itself.edges.push({ from: 'claude_model', to: 'claude_model', label: 'Thinks again', kind: 'data' });
    expect(codes(itself)).toEqual(['arrow_to_itself']);
  });

  it('fails when nothing starts or nothing ends', () => {
    const noStart = loop();
    noStart.edges.push({ from: 'tool_runner', to: 'user_goal', label: 'Shows the result', kind: 'data' });
    expect(codes(noStart)).toEqual(['no_start']);
    const noEnd = loop();
    noEnd.edges.push(
      { from: 'final_output', to: 'loop_harness', label: 'Asks a new question', kind: 'data' },
      { from: 'truncation_guard', to: 'loop_harness', label: 'Asks again with more room', kind: 'data' }
    );
    expect(codes(noEnd)).toEqual(['no_end']);
  });

  it('fails when a box is on no path from the start to an end', () => {
    const loose = loop();
    loose.nodes.push({ id: 'audit', label: 'Audit trail writer', role: 'tool', detail: 'Writes a line.' });
    expect(codes(loose)).toEqual(['box_off_the_path']);
    const deadCircle = loop();
    deadCircle.nodes.push(
      { id: 'a', label: 'Flight search', role: 'tool', detail: 'Finds flights.' },
      { id: 'b', label: 'Hotel search', role: 'tool', detail: 'Finds hotels.' }
    );
    deadCircle.edges.push(
      { from: 'a', to: 'b', label: 'Sends the dates', kind: 'data' },
      { from: 'b', to: 'a', label: 'Returns the hotel', kind: 'data' }
    );
    expect(codes(deadCircle)).toEqual(['box_off_the_path']);
  });

  it('fails without any arrow', () => {
    expect(codes({ ...loop(), edges: [] })).toEqual(['no_arrows']);
  });

  const sequence = (): DiagramInput => ({
    title: 'One tool call',
    layout: 'sequence',
    participants: [
      { id: 'customer', label: 'Customer', role: 'user' },
      { id: 'claude', label: 'Claude', role: 'agent' },
      { id: 'lookup', label: 'lookup_order', role: 'tool' },
    ],
    messages: [
      { id: 'm1', from: 'customer', to: 'claude', label: 'Asks where order 41 is', kind: 'data' },
      { id: 'm2', from: 'claude', to: 'lookup', label: 'Sends order id 41', kind: 'data' },
      { id: 'm3', from: 'lookup', to: 'claude', label: 'Returns "in transit"', kind: 'data' },
      { id: 'm4', from: 'claude', to: 'customer', label: 'Says the order is on its way', kind: 'data' },
    ],
  });

  it('passes a sequence that returns to the person who asked', () => {
    expect(codes(sequence())).toEqual([]);
  });

  it('fails a sequence where somebody speaks before anything reached them, or never', () => {
    const outOfOrder = sequence();
    outOfOrder.messages!.reverse();
    expect(codes(outOfOrder)).toContain('box_off_the_path');
    const silent = sequence();
    silent.participants!.push({ id: 'lead', label: 'Shift lead', role: 'human' });
    expect(codes(silent)).toEqual(['box_off_the_path']);
  });
});

describe('A new view passes the checks that authored widgets pass (#167)', () => {
  const config = () => configAsTutorInput(assetById('config_inspector', 'asset_d2_t3_l1_mcp_config_inspector'));
  const check = () =>
    conceptCheckAsTutorInput(
      structuredClone(assetsOfKind(assets, 'concept_check').find((a) => a.check_kind === 'single_choice')!)
    );
  const walkthrough = () =>
    walkthroughAsTutorInput(assetById('scenario_walkthrough', 'asset_d1_t3_l1_handoff_walkthrough'));
  const problems = (view: Parameters<typeof checkNewView>[0]) => checkNewView(view);
  const codes = (view: Parameters<typeof checkNewView>[0]) => problems(view).map((p) => p.code);

  it('passes every authored exercise and check when the Tutor would send the same words', () => {
    const failed = [
      ...assetsOfKind(assets, 'config_inspector').map((asset) => ({
        id: asset.asset_id,
        found: problems({ kind: 'config_inspector', input: configAsTutorInput(asset) }),
      })),
      ...assetsOfKind(assets, 'concept_check').map((asset) => ({
        id: asset.asset_id,
        found: problems({ kind: 'concept_check', input: conceptCheckAsTutorInput(asset) }),
      })),
    ].filter(({ found }) => found.length > 0);
    expect(failed).toEqual([]);
  });

  it('fails an exercise whose reference file does not pass its own check', () => {
    const input = config();
    const [tab] = input.tabs;
    input.referenceFiles = { [tab.id]: '{ "mcpServers": ' };
    tab.referenceContent = undefined;
    expect(codes({ kind: 'config_inspector', input })).toEqual(['authored_check_failed']);
  });

  it('fails an exercise that is already solved when it opens', () => {
    const input = config();
    const solved = input.tabs.map((tab) => ({
      ...tab,
      content: input.referenceFiles?.[tab.id] ?? tab.referenceContent ?? tab.content,
    }));
    expect(codes({ kind: 'config_inspector', input: { ...input, tabs: solved } })).toEqual([
      'nothing_to_fix',
    ]);
  });

  it('fails a walkthrough that never ends, or with a decision nobody can reach', () => {
    const circle = walkthrough();
    for (const choice of circle.stages[1].choices) choice.nextStageId = circle.stages[0].stageId;
    for (const choice of circle.stages[0].choices) choice.nextStageId = circle.stages[1].stageId;
    expect(codes({ kind: 'scenario_walkthrough', input: circle })).toContain('authored_check_failed');

    const orphan = walkthrough();
    for (const choice of orphan.stages[0].choices) choice.nextStageId = null;
    expect(codes({ kind: 'scenario_walkthrough', input: orphan })).toEqual(['authored_check_failed']);
  });

  it('fails a check whose answer is not one of its options, or has two answers', () => {
    const unknown = check();
    unknown.correctOptionIds = ['opt_nowhere1'];
    expect(codes({ kind: 'concept_check', input: unknown })).toEqual(['authored_check_failed']);
    const two = check();
    two.correctOptionIds = two.options.slice(0, 2).map((option) => option.id);
    expect(codes({ kind: 'concept_check', input: two })).toEqual(['authored_check_failed']);
  });

  it('fails a check that does not explain each option, and says which one', () => {
    const input = check();
    const [first] = input.options;
    delete input.perOptionRationales[first.id];
    const found = problems({ kind: 'concept_check', input });
    expect(found.map((p) => p.code)).toEqual(['authored_check_failed']);
    expect(found[0].message).toContain(first.label);
  });

  it('takes the short ids and the answerKey that the Tutor sends today', () => {
    const input = check();
    const letters = new Map(input.options.map((option, i) => [option.id, 'abcd'[i]]));
    expect(
      codes({
        kind: 'concept_check',
        input: {
          ...input,
          options: input.options.map((o) => ({ ...o, id: letters.get(o.id)! })),
          correctOptionIds: undefined,
          answerKey: letters.get(input.correctOptionIds[0]),
          perOptionRationales: Object.fromEntries(
            Object.entries(input.perOptionRationales).map(([id, why]) => [letters.get(id)!, why])
          ),
        },
      })
    ).toEqual([]);
  });

  it('fails a view about something the exam guide leaves out', () => {
    const input = walkthrough();
    input.stages[1].choices[0].consequenceMarkdown = 'The team moves the agent to Amazon Bedrock.';
    expect(codes({ kind: 'scenario_walkthrough', input })).toEqual(['out_of_scope']);
  });
});

describe('The reason for the one retry (#167)', () => {
  const walkthrough = () =>
    walkthroughAsTutorInput(assetById('scenario_walkthrough', 'asset_d1_t3_l1_handoff_walkthrough'));
  const refusal = (input: ReturnType<typeof walkthrough>): NewViewRefusedError => {
    try {
      assertNewViewMayBeShown({ kind: 'scenario_walkthrough', input });
    } catch (error) {
      if (error instanceof NewViewRefusedError) return error;
      throw error;
    }
    throw new Error('The view was not refused');
  };

  it('lets a good view through', () => {
    expect(() =>
      assertNewViewMayBeShown({ kind: 'scenario_walkthrough', input: walkthrough() })
    ).not.toThrow();
  });

  it('names every problem at once, because there is no second retry', () => {
    const input = walkthrough();
    delete (input.stages[0].choices[0] as { riskLevel?: string }).riskLevel;
    input.stages[1].choices.find((c) => c.choiceId === input.stages[1].rightChoiceId)!.riskLevel =
      'high';
    const { message, problems } = refusal(input);
    expect(problems.map((p) => p.code).sort()).toEqual(['right_choice_riskier', 'risk_tag_missing']);
    expect(message.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(2);
    expect(message).toContain(input.stages[0].choices[0].label);
  });

  it('never says which choice is right, because the reason is streamed with the tool result', () => {
    const input = walkthrough();
    const [stage] = input.stages;
    const right = stage.choices.find((c) => c.choiceId === stage.rightChoiceId)!;
    right.riskLevel = 'high';
    const { message } = refusal(input);
    expect(message).not.toContain(right.choiceId);
    expect(message).not.toContain(right.label);
  });

  it('stays short when a view is wrong in many places', () => {
    const input = walkthrough();
    for (const stage of input.stages) {
      for (const choice of stage.choices) {
        choice.riskLevel = undefined;
        choice.consequenceMarkdown = 'x'.repeat(900);
        choice.nextStageId = 'nowhere';
      }
    }
    expect(refusal(input).message.length).toBeLessThanOrEqual(1500);
  });
});

describe('Exam-aware off-limits scope checks (#212)', () => {
  const walkthrough = () =>
    walkthroughAsTutorInput(assetById('scenario_walkthrough', 'asset_d1_t3_l1_handoff_walkthrough'));

  it('never blocks streaming, vision, files, caching, batches, OAuth, remote MCP hosting or pricing on ccdv-f (#232)', () => {
    const input = walkthrough();
    input.stages[1].choices[0].consequenceMarkdown =
      'The app streams with SSE, sends vision input and Files API uploads, caches its prompt, runs a batch, signs in with OAuth, uses a hosted remote MCP server, and compares pricing.';
    expect(checkNewView({ kind: 'scenario_walkthrough', input }).map((p) => p.code)).toContain(
      'out_of_scope'
    );
    expect(
      checkNewView(
        { kind: 'scenario_walkthrough', input },
        { contract: getExamContract('ccdv-f', '1.1') }
      )
    ).toEqual([]);
  });

  it.each(PROFESSIONAL_EXAM_SPECS)(
    'never blocks a topic that only Architect Foundations leaves out on $examCode (#256, #275)',
    ({ examCode, guideVersion }) => {
      const input = walkthrough();
      input.stages[1].choices[0].consequenceMarkdown =
        'The team runs Claude on Amazon Bedrock, streams with SSE, signs in with OAuth, caches its prompt, runs a batch, hosts a remote MCP server and compares pricing.';
      expect(checkNewView({ kind: 'scenario_walkthrough', input }).map((p) => p.code)).toContain(
        'out_of_scope'
      );
      expect(
        checkNewView(
          { kind: 'scenario_walkthrough', input },
          { contract: getExamContract(examCode, guideVersion) }
        )
      ).toEqual([]);
    }
  );

  it('uses active exam contract off-limits rules (demo-f empty rules allow ccar-f §17 topics while still enforcing syllabus & authored-content rules)', () => {
    const demoContract = getExamContract('demo-f', '1.0');
    const input = walkthrough();
    input.stages[1].choices[0].consequenceMarkdown =
      'The team deploys the agent on Amazon Bedrock with SSE streaming (see https://platform.claude.com/docs/en/build-with-claude/bedrock).';

    // Default (ccar-f) and explicit `{ contract: undefined }` both enforce ccar-f §17 rules
    // (Amazon Bedrock + bedrock URL share ruleId `sec17_third_party_cloud_providers`, plus `sec17_streaming_and_sse`)
    expect(checkNewView({ kind: 'scenario_walkthrough', input }).map((p) => p.code)).toEqual([
      'out_of_scope',
      'out_of_scope',
    ]);
    expect(
      checkNewView({ kind: 'scenario_walkthrough', input }, { contract: undefined }).map(
        (p) => p.code
      )
    ).toEqual(['out_of_scope', 'out_of_scope']);

    // Excluded ccar-f URL subtree alone fails under default ccar-f and passes under demo-f
    const urlOnlyInput = walkthrough();
    urlOnlyInput.stages[1].choices[0].consequenceMarkdown =
      'Read https://platform.claude.com/docs/en/build-with-claude/bedrock for hosting details.';
    expect(checkNewView({ kind: 'scenario_walkthrough', input: urlOnlyInput }).map((p) => p.code)).toEqual([
      'out_of_scope',
    ]);
    expect(
      checkNewView({ kind: 'scenario_walkthrough', input: urlOnlyInput }, { contract: demoContract })
    ).toEqual([]);

    // demo-f contract has empty off-limits policy -> permits Amazon Bedrock, SSE streaming, and bedrock URL
    expect(
      checkNewView({ kind: 'scenario_walkthrough', input }, { contract: demoContract })
    ).toEqual([]);

    // Active syllabus out_of_scope_rules still apply under demo-f
    const withSyllabusKeyword = walkthrough();
    withSyllabusKeyword.stages[1].choices[0].consequenceMarkdown =
      'The team routes the escalation through a legacy SOAP XML bridge.';
    expect(
      checkNewView(
        { kind: 'scenario_walkthrough', input: withSyllabusKeyword },
        {
          contract: demoContract,
          syllabusRules: [
            { rule_id: 'demo_no_soap', title: 'No SOAP XML', keywords: ['SOAP XML'] },
          ],
        }
      ).map((p) => p.code)
    ).toEqual(['out_of_scope']);

    // Site-wide authored_content_forbidden URL rule stays active unconditionally even under empty contract
    const withForbiddenAuthoredUrl = walkthrough();
    withForbiddenAuthoredUrl.stages[1].choices[0].consequenceMarkdown =
      'Read https://code.claude.com/docs/en/content/lessons/secret-key.yaml for details.';
    expect(
      checkNewView(
        { kind: 'scenario_walkthrough', input: withForbiddenAuthoredUrl },
        { contract: demoContract }
      ).map((p) => p.code)
    ).toEqual(['out_of_scope']);
  });

  it('enforces a custom non-ccar-f contract off-limits policy without inheriting ccar-f §17 rules', () => {
    const baseDemo = getExamContract('demo-f', '1.0');
    const customContract: ExamContract = {
      ...baseDemo,
      offLimitsPolicy: {
        ...baseDemo.offLimitsPolicy,
        contentScannerPatterns: [
          {
            ruleId: 'custom_no_quantum_flux',
            reason: 'Quantum flux calculators are excluded from this custom exam',
            pattern: /\bquantum\s+flux\b/i,
          },
        ],
        excludedUrlSubtreeRules: [
          {
            ruleId: 'custom_legacy_v0_url',
            description: 'Legacy v0 docs are excluded',
            pattern: /(?:^|\/)legacy-v0(?:\/|$)/i,
          },
        ],
      },
    };

    const bedrockView = walkthrough();
    bedrockView.stages[1].choices[0].consequenceMarkdown =
      'The service runs on Amazon Bedrock and uses SSE streaming.';
    expect(
      checkNewView({ kind: 'scenario_walkthrough', input: bedrockView }, { contract: customContract })
    ).toEqual([]);

    const quantumView = walkthrough();
    quantumView.stages[1].choices[0].consequenceMarkdown =
      'The worker invokes a quantum flux estimator before responding.';
    expect(
      checkNewView({ kind: 'scenario_walkthrough', input: quantumView }, { contract: customContract }).map(
        (p) => p.code
      )
    ).toEqual(['out_of_scope']);

    const legacyUrlView = walkthrough();
    legacyUrlView.stages[1].choices[0].consequenceMarkdown =
      'Check https://platform.claude.com/docs/en/legacy-v0/overview for older defaults.';
    expect(
      checkNewView(
        { kind: 'scenario_walkthrough', input: legacyUrlView },
        { contract: customContract }
      ).map((p) => p.code)
    ).toEqual(['out_of_scope']);
  });

  it('checks simulator tutorAnnotation against the active exam contract and syllabus rules', () => {
    const demoContract = getExamContract('demo-f', '1.0');
    const customContract: ExamContract = {
      ...demoContract,
      offLimitsPolicy: {
        ...demoContract.offLimitsPolicy,
        contentScannerPatterns: [
          {
            ruleId: 'custom_no_fax',
            reason: 'Fax routing is excluded',
            pattern: /\bfax\s+gateway\b/i,
          },
        ],
      },
    };

    // Blank/absent annotation passes
    expect(checkTutorAnnotationScope(undefined)).toEqual([]);
    expect(checkTutorAnnotationScope('   ')).toEqual([]);

    // Default (ccar-f) & explicit `{ contract: undefined }` reject Amazon Bedrock
    expect(
      checkTutorAnnotationScope('Compare this hook with an Amazon Bedrock policy.').map(
        (p) => p.code
      )
    ).toEqual(['out_of_scope']);
    expect(
      checkTutorAnnotationScope('Compare this hook with an Amazon Bedrock policy.', {
        contract: undefined,
      }).map((p) => p.code)
    ).toEqual(['out_of_scope']);

    // demo-f (empty off-limits) permits Amazon Bedrock, still checks syllabusRules
    expect(
      checkTutorAnnotationScope('Compare this hook with an Amazon Bedrock policy.', {
        contract: demoContract,
      })
    ).toEqual([]);
    expect(
      checkTutorAnnotationScope('Route via SOAP XML bridge.', {
        contract: demoContract,
        syllabusRules: [
          { rule_id: 'demo_no_soap', title: 'No SOAP XML', keywords: ['SOAP XML'] },
        ],
      }).map((p) => p.code)
    ).toEqual(['out_of_scope']);

    // Custom contract enforces its own rule while allowing ccar-f §17 terms
    expect(
      checkTutorAnnotationScope('Compare Amazon Bedrock with SSE streaming.', {
        contract: customContract,
      })
    ).toEqual([]);
    expect(
      checkTutorAnnotationScope('Send the trace to a fax gateway.', {
        contract: customContract,
      }).map((p) => p.code)
    ).toEqual(['out_of_scope']);
  });
});
