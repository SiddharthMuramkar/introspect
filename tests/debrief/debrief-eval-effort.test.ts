import { expect, it, vi } from 'vitest';
import * as lithosai from '@/lib/ai/lithosai';
import { buildConversationTurnPrompt } from '../../scripts/eval-debrief';
import { DEBRIEF_EVAL_SET } from './debrief-eval-set';

const effort = vi.hoisted(() => ({ current: 'low' }));
vi.mock('@/lib/ai/lithosai', async original => ({
  ...(await original<typeof lithosai>()),
  resolveTutorReasoningEffort: () => effort.current,
}));

const build = () =>
  buildConversationTurnPrompt({ conversation: DEBRIEF_EVAL_SET[0], turnIndex: 0, priorAssistantReplies: [] });

it('accepts every effort in the server model table and refuses any other', () => {
  for (const allowed of ['none', 'low']) {
    effort.current = allowed;
    expect(build().reasoningEffort).toBe(allowed);
  }
  effort.current = 'max';
  expect(build).toThrow('none, low');
});
