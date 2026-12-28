import type { ScenarioRiskLevel, WidgetKind } from '@/lib/contracts';

/**
 * The one meaning of each tag that a new view can carry (#167). The meanings come from how authored
 * widgets use the tags:
 * - Boxes: the authored agent loop diagram, and the hook simulator for `hook` and `human`.
 * - Arrows: the same diagram, and the outcomes that the simulators show.
 * - Risk: the 59 decisions in the authored walkthroughs. In each one, exactly one choice is `low`,
 *   and it is the one that does the job.
 *
 * The Tutor reads these lines when it writes a view, and `view-checks.ts` holds it to them.
 */

export type BoxTag = 'user' | 'agent' | 'hook' | 'tool' | 'human' | 'policy';
export type ArrowTag = 'allow' | 'deny' | 'normalize' | 'escalate' | 'data';

export const BOX_TAG_MEANINGS: Readonly<Record<BoxTag, string>> = {
  user: 'the person who asks, or what that person sends or gets back, such as a request or the final answer.',
  agent: 'Claude, a subagent, or the program that runs the loop around Claude.',
  hook: 'your code that runs at a fixed moment around a tool call, such as PreToolUse, and can stop or change it. The label or detail names the hook.',
  tool: 'something that is called to do work or fetch data, such as lookup_order or an MCP server.',
  human:
    'a person on your side who checks, decides or takes over. The page shows this tag as "Reviewer", so never use it for a file, a setting or a program.',
  policy: 'a rule or a check that decides what happens next, such as a limit, a deny rule or a test of stop_reason.',
};

export const ARROW_TAG_MEANINGS: Readonly<Record<ArrowTag, string>> = {
  data: 'passes something on. Use it unless one of the others is what happens.',
  allow: 'a rule or check lets the step go ahead.',
  deny: 'a rule or check stops the step.',
  normalize: 'data is cleaned or reshaped before Claude reads it.',
  escalate: 'the case goes to a person.',
};

export const RISK_TAG_MEANINGS: Readonly<Record<ScenarioRiskLevel, string>> = {
  low: 'does the job, and nothing important is left open.',
  medium: 'safe or partly right, but it leaves something undone or costs more than it needs to.',
  high: 'the problem still happens, or something breaks or comes out wrong.',
};

const lines = (meanings: Readonly<Record<string, string>>) =>
  Object.entries(meanings).map(([tag, meaning]) => `- ${tag}: ${meaning}`);

/** The tag meanings for the Tutor's instructions. Empty for a kind that has no tags to pick. */
export function tagMeaningLines(kind: WidgetKind): string[] {
  if (kind === 'architecture_diagram') {
    return [
      'Box tags (role). Pick by meaning. If no tag fits a thing, draw no box for it and name it on an arrow:',
      ...lines(BOX_TAG_MEANINGS),
      'Arrow tags (kind):',
      ...lines(ARROW_TAG_MEANINGS),
    ];
  }
  if (kind === 'scenario_walkthrough') {
    return ['Risk tags (riskLevel), one on every choice:', ...lines(RISK_TAG_MEANINGS)];
  }
  return [];
}
