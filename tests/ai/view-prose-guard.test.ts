import { describe, expect, it } from 'vitest';
import {
  buildSafeWordsOnlyFallback,
  promisesUnopenedView,
  stripRawToolMarkupAndWidgetJson,
} from '@/lib/ai/view-prose-guard';

describe('stripRawToolMarkupAndWidgetJson (#167)', () => {
  it('strips raw fullwidth and ASCII DSML tool markup (view-d2-06 guard)', () => {
    const fullwidth =
      'Here is a walkthrough.<｜DSML｜function_calls><｜DSML｜invoke name="open_scenario_walkthrough"><｜DSML｜parameter name="title">Refund</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>';
    expect(stripRawToolMarkupAndWidgetJson(fullwidth)).toBe('Here is a walkthrough.');

    const ascii = '<|DSML|invoke name="none"></|DSML|invoke>';
    expect(stripRawToolMarkupAndWidgetJson(ascii)).toBe('');

    const toolCallTag =
      'Try this instead.\n<tool_call>{"name":"open_architecture_diagram","arguments":{"title":"Loop"}}</tool_call>';
    expect(stripRawToolMarkupAndWidgetJson(toolCallTag)).toBe('Try this instead.');
  });

  it('strips fenced and bare raw widget tool JSON payloads (view-d5-01 guard)', () => {
    const fencedWalkthrough = [
      'Here is another look:',
      '```json',
      JSON.stringify(
        {
          title: 'Over-limit refund',
          stages: [
            {
              stageId: 's1',
              prompt: 'What should happen?',
              rightChoiceId: 'block',
              choices: [
                {
                  choiceId: 'block',
                  label: 'Block in PreToolUse',
                  riskLevel: 'low',
                  consequenceMarkdown: 'Stopped before payout.',
                  nextStageId: null,
                },
              ],
            },
          ],
        },
        null,
        2
      ),
      '```',
    ].join('\n');
    expect(stripRawToolMarkupAndWidgetJson(fencedWalkthrough)).toBe('Here is another look:');

    const bareDiagramJson = JSON.stringify({
      title: 'Agent loop',
      layout: 'dag_tb',
      nodes: [{ id: 'u', label: 'User', role: 'user' }],
      edges: [{ id: 'e1', from: 'u', to: 'u', label: 'User sends task', kind: 'data' }],
    });
    expect(stripRawToolMarkupAndWidgetJson(bareDiagramJson)).toBe('');

    const fencedConfigWidget = [
      '```json',
      JSON.stringify({
        title: 'Fix hook',
        configFormat: 'hooks_json',
        tabs: [{ id: 't1', label: 'settings.json', content: '{}' }],
      }),
      '```',
    ].join('\n');
    expect(stripRawToolMarkupAndWidgetJson(fencedConfigWidget)).toBe('');

    const fencedCheckWidget = [
      '```json',
      JSON.stringify({
        prompt: 'Which runs first?',
        options: [
          { id: 'a', label: 'PreToolUse' },
          { id: 'b', label: 'PostToolUse' },
        ],
        answerKey: 'a',
        perOptionRationales: { a: 'Runs before tool.', b: 'Runs after tool.' },
      }),
      '```',
    ].join('\n');
    expect(stripRawToolMarkupAndWidgetJson(fencedCheckWidget)).toBe('');
  });

  it('preserves normal teaching JSON examples in prose', () => {
    const hookExample = [
      'Return a deny decision from your PreToolUse hook [1]:',
      '```json',
      '{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny"}}',
      '```',
    ].join('\n');
    expect(stripRawToolMarkupAndWidgetJson(hookExample)).toBe(hookExample);

    const mcpErrorExample = [
      'Return structured error details so Claude can recover [2]:',
      '```json',
      '{"isError": true, "errorCategory": "validation", "isRetryable": true}',
      '```',
    ].join('\n');
    expect(stripRawToolMarkupAndWidgetJson(mcpErrorExample)).toBe(mcpErrorExample);
  });

  it('strips truncated/unclosed bare widget JSON, unclosed fenced widget JSON, and unclosed DSML/XML tails while preserving normal truncated teaching JSON', () => {
    const truncatedBareWalkthrough =
      'Here is a look: {"title":"Loop","stages":[{"stageId":"s1","consequenceMarkdown":"Stopped before';
    expect(stripRawToolMarkupAndWidgetJson(truncatedBareWalkthrough)).toBe('Here is a look:');

    const truncatedFencedDiagram = [
      'Try this:',
      '```json',
      '{"title":"Badge gate","layout":"dag_tb","nodes":[{"id":"u","label":"Nurse"',
    ].join('\n');
    expect(stripRawToolMarkupAndWidgetJson(truncatedFencedDiagram)).toBe('Try this:');

    const unclosedDsml = 'Let us compare this rule.<｜DSML｜invoke name="open_architecture_diagram"';
    expect(stripRawToolMarkupAndWidgetJson(unclosedDsml)).toBe('Let us compare this rule.');

    const unclosedToolCall = 'Check the rule first.\n<tool_call>{"name":"open_concept_check"';
    expect(stripRawToolMarkupAndWidgetJson(unclosedToolCall)).toBe('Check the rule first.');

    const normalTruncatedTeachingJson =
      'Example hook payload: {"hookSpecificOutput": {"permissionDecision": "deny"';
    expect(stripRawToolMarkupAndWidgetJson(normalTruncatedTeachingJson)).toBe(
      normalTruncatedTeachingJson
    );
  });
});

describe('promisesUnopenedView & buildSafeWordsOnlyFallback (#167)', () => {
  it('flags replies that promise a view that never opened', () => {
    expect(promisesUnopenedView('I opened a diagram below so you can trace the flow.')).toBe(true);
    expect(
      promisesUnopenedView('Look at the walkthrough under "Another way to see it" and click Choose.')
    ).toBe(true);
    expect(promisesUnopenedView('Here is a new view below showing the same rule.')).toBe(true);
  });

  it('allows normal words-only explanations', () => {
    expect(
      promisesUnopenedView(
        'Think of PreToolUse like a clerk checking a withdrawal slip before handing over cash: if the amount exceeds $500, the clerk stops it before money leaves the drawer.'
      )
    ).toBe(false);
  });

  it('builds a topic-neutral words-only fallback without promising a view, mentioning errors, or leaking an open Quick-check answer', () => {
    const fallback = buildSafeWordsOnlyFallback(
      'Choosing clear escalation criteria',
      'Define explicit escalation triggers before the agent responds so ambiguous cases reach a human promptly.'
    );
    expect(fallback.length).toBeGreaterThan(20);
    expect(promisesUnopenedView(fallback)).toBe(false);
    expect(fallback).not.toMatch(/error|failed|retry|limit|couldn't open/i);
    // Topic-neutral: does NOT hardcode hook/code-enforcement wording
    expect(fallback).not.toMatch(/run in code|enforces before the next step/i);

    // When stepIdea directly answers an open Quick check, fallback must NOT emit stepIdea verbatim!
    const openQuestion = {
      prompt: 'When should the support agent escalate to a human?',
      right: ['Missing required evidence or an explicit customer request for a human'],
      wrong: ['Whenever the customer asks a routine shipping question'],
    };
    const safeFallback = buildSafeWordsOnlyFallback(
      'Escalation triggers',
      'Escalate whenever there is missing required evidence or an explicit customer request for a human.',
      [openQuestion]
    );
    expect(promisesUnopenedView(safeFallback)).toBe(false);
    expect(safeFallback).not.toContain('missing required evidence');
    expect(safeFallback).toContain('Escalation triggers');
  });
});
