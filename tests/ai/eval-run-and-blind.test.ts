import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simulateReadableStream, type LanguageModel } from 'ai';
import * as aiTest from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildBlindPacket,
  runEvalBlindCli,
  type BlindCase,
  type BlindKey,
} from '../../scripts/eval-blind';
import { runDebriefEval } from '../../scripts/eval-debrief';
import { runEvalTutor } from '../../scripts/eval-tutor';
import {
  buildEvalSearchDocsTool,
  collectReply,
  createStartPacer,
  streamEvalReply,
  stripCode,
} from '../../scripts/lib/eval-run';

async function* parts(...list: Array<{ type: string; text?: string; error?: unknown; toolName?: string }>) {
  yield* list;
}

describe('createStartPacer', () => {
  it('spaces starts evenly, counting the time a reply took', async () => {
    let now = 0;
    const starts: number[] = [];
    const wait = createStartPacer(5, { now: () => now, sleep: async (ms) => void (now += ms) });
    for (const replyMs of [2_000, 15_000, 1_000]) {
      await wait();
      starts.push(now);
      now += replyMs;
    }
    expect(starts).toEqual([0, 12_000, 27_000]);
  });
});

describe('collectReply', () => {
  it('starts the first-words clock at visible text, not at whitespace', async () => {
    let clock = 0;
    const reply = await collectReply(
      parts(
        { type: 'start-step' },
        { type: 'text-delta', text: '\n ' },
        { type: 'text-delta', text: 'Hello' },
        { type: 'text-delta', text: ' there.' }
      ),
      0,
      () => (clock += 100)
    );
    expect(reply).toEqual({ text: 'Hello there.', ttftMs: 100, totalMs: 200 });
  });

  it('reports a provider error or an empty reply instead of passing it off as an answer', async () => {
    const failed = await collectReply(
      parts({ type: 'text-delta', text: 'Half' }, { type: 'error', error: new Error('Upstream 503') }),
      0,
      () => 1
    );
    expect(failed).toMatchObject({ text: 'Half', error: 'Upstream 503' });
    expect((await collectReply(parts({ type: 'finish' }), 0, () => 1)).error).toMatch(/no visible text/);
  });

  it('keeps text from separate steps apart and records tool calls', async () => {
    const reply = await collectReply(
      parts(
        { type: 'start-step' },
        { type: 'text-delta', text: 'One moment.' },
        { type: 'tool-call', toolName: 'load_attempt_item' },
        { type: 'start-step' },
        { type: 'text-delta', text: 'Question 52.' }
      ),
      0,
      () => 1
    );
    expect(reply.text).toBe('One moment.\n\nQuestion 52.');
    expect(reply.toolCalls).toEqual(['load_attempt_item']);
  });
});

describe('streamEvalReply with a mock model', () => {
  const MockModel = Object.entries(aiTest).find(([name]) => /^MockLanguageModelV\d+$/.test(name))![1] as new (
    options: Record<string, unknown>
  ) => LanguageModel;
  const params = {
    system: 'You are the Tutor.',
    messages: [{ role: 'user' as const, content: 'Hi' }],
    tools: { search_docs: buildEvalSearchDocsTool() },
    maxSteps: 2,
    maxOutputTokens: 100,
  };

  it('reads a streamed reply', async () => {
    const model = new MockModel({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: 'A hook runs ' },
            { type: 'text-delta', id: 't', delta: 'every time [1].' },
            { type: 'text-end', id: 't' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            },
          ],
        }),
      }),
    });
    const reply = await streamEvalReply({ ...params, model });
    expect(reply.error).toBeUndefined();
    expect(reply.text).toBe('A hook runs every time [1].');
    expect(reply.ttftMs).toBeGreaterThanOrEqual(0);
  });

  it('returns the error when the call fails, after one attempt', async () => {
    const doStream = vi.fn(async () => {
      throw new Error('Unauthorized');
    });
    const reply = await streamEvalReply({ ...params, model: new MockModel({ doStream }) });
    expect(reply).toMatchObject({ text: '', ttftMs: null, error: 'Unauthorized' });
    expect(doStream).toHaveBeenCalledTimes(1);
  });
});

describe('stripCode', () => {
  it('removes fenced and inline code, closed or not', () => {
    expect(stripCode('a `x[1]` b').replace(/\s+/g, ' ')).toBe('a b');
    expect(stripCode('a\n```bash\n# note\n```\nb')).not.toContain('note');
    expect(stripCode('a\n```\n# unclosed')).not.toContain('unclosed');
  });
});

describe('buildBlindPacket', () => {
  const cases: BlindCase[] = Array.from({ length: 10 }, (_, i) => ({
    caseId: `case-${i}`,
    context: [],
    checklist: ['Is clear'],
    before: [{ learnerMessage: 'Why?', reply: `old ${i}` }],
    after: [{ learnerMessage: 'Why?', reply: `new ${i}` }],
  }));

  it('puts each run first in half of the pairs, and the key matches the packet', () => {
    const { markdown, key } = buildBlindPacket({ evalName: 'tutor', cases, seed: 7 });
    expect(key.pairs.filter((p) => p.A === 'before')).toHaveLength(5);
    expect(key.pairs.map((p) => p.caseId)).not.toEqual(cases.map((c) => c.caseId));

    const sections = markdown.split(/^## Pair \d+$/m).slice(1);
    for (const { pair, caseId, A, B } of key.pairs) {
      const [, a, b] = sections[pair - 1].split(/^### Reply [AB]$/m);
      const n = caseId.split('-')[1];
      const text = { before: `> old ${n}`, after: `> new ${n}` };
      expect(a).toContain(text[A]);
      expect(b).toContain(text[B]);
      expect(A).not.toBe(B);
    }
  });

  it('gives the same packet for the same seed only', () => {
    const packet = (seed: number) => buildBlindPacket({ evalName: 'tutor', cases, seed });
    expect(packet(7)).toEqual(packet(7));
    expect(packet(7).key.pairs).not.toEqual(packet(8).key.pairs);
  });
});

describe('eval-blind command', () => {
  let dir: string;
  const file = (name: string) => path.join(dir, name);
  const read = (name: string) => fs.readFileSync(file(name), 'utf8');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-blind-'));
    vi.stubEnv('PINECONE_API_KEY', '');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const tutorRun = (label: 'before' | 'after', failId?: string) =>
    runEvalTutor(
      { contentDir: path.resolve('content'), domain: 'd1', limit: 4, label, out: file(label) },
      {
        generateReply: async ({ evalCase }) =>
          evalCase.id === failId
            ? { text: '', ttftMs: null, totalMs: 5, error: 'Upstream 503' }
            : { text: `${label === 'before' ? 'Long' : 'Short'} reply [1].`, ttftMs: 4321, totalMs: 9876 },
      }
    );
  const args = (...extra: string[]) => [
    '--before', file('before.json'), '--after', file('after.json'), '--out', file('packet.md'), ...extra,
  ];

  it('writes a Tutor packet that hides everything that could name the run', async () => {
    await tutorRun('before');
    await tutorRun('after');
    const message = await runEvalBlindCli(args('--seed', '3'));
    expect(message).toContain('Wrote 4 pairs');
    expect(message).toContain('same prompt');

    const packet = read('packet.md');
    const key = JSON.parse(read('packet.key.json')) as BlindKey;
    expect(key).toMatchObject({ evalName: 'tutor', seed: 3, omittedCaseIds: [] });
    expect(packet).toContain('> Long reply [1].');
    expect(packet).toContain('Unanswered check on screen for this reply: A)');
    expect(packet).toContain('Says what would go wrong before giving the right idea');
    // No timings, verdicts, file names or seed.
    expect(packet).not.toMatch(/4321|9876|\bPASS\b|\bFAIL\b|\.json|\bseed\b/);
    for (const { caseId } of key.pairs) expect(packet).not.toContain(caseId);
  });

  it('refuses unfinished, swapped or mismatched runs', async () => {
    await tutorRun('before', 'd1-02-confused-agent-loop');
    await tutorRun('after');
    await expect(runEvalBlindCli(args())).rejects.toThrow(/unfinished.*d1-02-confused-agent-loop/);
    expect(fs.existsSync(file('packet.md'))).toBe(false);
    expect(await runEvalBlindCli(args('--allow-missing'))).toContain('Wrote 3 pairs');

    await expect(
      runEvalBlindCli(['--before', file('after.json'), '--after', file('before.json'), '--out', file('p.md')])
    ).rejects.toThrow(/labelled "after"/);
    await expect(runEvalBlindCli(args('--key', file('packet.md')))).rejects.toThrow(/four different files/);

    await runDebriefEval({ label: 'after', outJson: file('debrief.json') });
    await expect(
      runEvalBlindCli(['--before', file('before.json'), '--after', file('debrief.json'), '--out', file('p.md')])
    ).rejects.toThrow(/debrief run, not a tutor run/);
  });

  it('writes a Debrief packet with whole conversations', async () => {
    for (const label of ['before', 'after'] as const) {
      await runDebriefEval({
        label,
        ids: ['tt-02-d1-ask-once-never-twice', 'mock-01-opening-top-gap-cluster'],
        outJson: file(`${label}.json`),
        generateReply: async ({ turn }) => ({
          text: `${label === 'before' ? 'Long' : 'Short'} reply ${turn.turnIndex + 1} [1].`,
        }),
      });
    }
    await runEvalBlindCli(args('--key', file('secret.json')));
    const packet = read('packet.md');
    expect(packet.match(/> Long reply 3 \[1\]\./g)).toHaveLength(1);
    expect(packet).not.toMatch(/\bold\b|previous prompt/i);
    expect((JSON.parse(read('secret.json')) as BlindKey).pairs).toHaveLength(2);
  });
});
