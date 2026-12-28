import { describe, expect, it } from 'vitest';
import {
  createSourceMarkFilter,
  createSourceMarkLog,
  type MarkExcerptFound,
} from '@/lib/ai/source-mark-filter';
import type { SourcePassagePart } from '@/lib/content/step-sources';
import type { CitationRecord } from '@/lib/contracts';
import { makeSafeExcerpt } from '@/lib/lesson/citations';
import { markKey } from '@/lib/lesson/source-words';

function source(index: number, text: string | null, url = 'https://code.claude.com/docs/en/hooks') {
  const citation: CitationRecord = {
    index,
    chunkId: `c${index}`,
    docSlug: 'claude-code/hooks',
    sectionKey: `claude-code/hooks#s${index}`,
    docTitle: 'Hooks',
    headingPath: 'Hooks',
    citationUrl: url,
    scopeStatus: 'in_scope',
    excerpt: makeSafeExcerpt(text ?? 'Old excerpt.'),
    sourceStage: 'preload',
  };
  const parts: SourcePassagePart[] | null =
    text === null
      ? null
      : [{ chunkId: `c${index}`, chunkIndex: 0, contentSha256: 'x', citationUrl: url, text }];
  return { citation, parts };
}

const SOURCES = [
  source(1, 'Exit code 2 blocks the tool call.'),
  source(2, 'Compaction summarizes a long conversation.'),
  source(3, null),
  source(4, 'Exit code 2 sends stderr to the model.', 'https://evil.test/hooks'),
];

function run(text: string, chunk = text.length || 1, sources = SOURCES) {
  const found: MarkExcerptFound[] = [];
  const filter = createSourceMarkFilter({
    getCitations: () => sources.map((s) => s.citation),
    getPassages: () => new Map(sources.flatMap((s) => (s.parts ? [[s.citation.index, s.parts]] : []))),
    log: createSourceMarkLog((excerpt) => found.push(excerpt)),
  });
  const steps: string[] = [];
  for (let i = 0; i < text.length; i += chunk) steps.push(filter.write(text.slice(i, i + chunk)));
  steps.push(filter.finish());
  return { shown: steps.join(''), steps, found };
}

const CASES: Array<[name: string, reply: string, shown: string]> = [
  ['a mark that fits', 'Exit code 2 blocks the call [1].', 'Exit code 2 blocks the call [1].'],
  ['a missing passage', 'Exit code 2 blocks the call [9].', 'Exit code 2 blocks the call.'],
  ['no word in common', 'A hook blocks the call [2].', 'A hook blocks the call.'],
  [
    'a sentence that points back to the one before it (demonstrative at start, no chaining)',
    "Compaction makes a short version. That's why early details vanish [2]. Your teammate gets it with the next pull [2].",
    "Compaction makes a short version. That's why early details vanish [2]. Your teammate gets it with the next pull.",
  ],
  [
    'a sentence that points back across a blank line after a marked sentence',
    "Compaction makes a short version [2].\n\nThat's why early details vanish [2].",
    "Compaction makes a short version [2].\n\nThat's why early details vanish [2].",
  ],
  [
    'a sentence that points back with a mid-sentence pronoun (it/them)',
    'Compaction makes a short version. Your teammate reads it on the next turn [2].',
    'Compaction makes a short version. Your teammate reads it on the next turn [2].',
  ],
  [
    'a sentence about something new after one that fits',
    'Compaction makes a short version. Early details vanish [2].',
    'Compaction makes a short version. Early details vanish.',
  ],
  ['a passage we do not know', 'Anything at all [3].', 'Anything at all [3].'],
  ['a link that is not official', 'Exit code 2 blocks the call [4].', 'Exit code 2 blocks the call.'],
  ['one of two', 'Exit code 2 blocks the call [1][2]. Next.', 'Exit code 2 blocks the call [1]. Next.'],
  ['the first of two', 'Exit code 2 blocks the call [9][1]. Next.', 'Exit code 2 blocks the call [1]. Next.'],
  ['marks with commas', 'Exit code 2 blocks it [9], [1] and [2].', 'Exit code 2 blocks it [1].'],
  ['good marks with commas', 'Exit code 2 blocks it [1], [3] and more.', 'Exit code 2 blocks it [1], [3] and more.'],
  ['brackets around it', 'A hook blocks the call ([2]). Next.', 'A hook blocks the call. Next.'],
  ['"see" around it', 'A hook blocks the call (see [2]).', 'A hook blocks the call.'],
  ['brackets that say more', 'A hook runs ([2] and a script).', 'A hook runs (and a script).'],
  ['a mark after the full stop', 'A hook runs. [2] Exit code 2 blocks. [1]', 'A hook runs. Exit code 2 blocks. [1]'],
  ['a mark on its own line', 'Exit code 2 blocks.\n[1]\n\nHooks run.\n[2]\nDone.', 'Exit code 2 blocks.\n[1]\n\nHooks run.\n\nDone.'],
  ['a mark at the start', '[1] says exit code 2 blocks. [2] says hooks run.', '[1] says exit code 2 blocks. says hooks run.'],
  ['words after the mark', 'Unlike middleware [1], exit code 2 stops it.', 'Unlike middleware [1], exit code 2 stops it.'],
  ['list items', '- Exit code 2 blocks [1]\n- Hooks run [2]\n1. Hooks run [2]', '- Exit code 2 blocks [1]\n- Hooks run\n1. Hooks run'],
  ['bold text', '**Hooks run [2]** and **exit code 2 blocks [1]**.', '**Hooks run** and **exit code 2 blocks [1]**.'],
  ['a table', '| Exit code 2 | blocks [1] |\n| Hook | runs [2] |', '| Exit code 2 | blocks [1] |\n| Hook | runs |'],
  ['a short sentence after a full one', 'Exit code 2 is special. It blocks [1].', 'Exit code 2 is special. It blocks [1].'],
  ['inline code', 'Read `items[9]` and `a [2]` first.', 'Read `items[9]` and `a [2]` first.'],
  ['a lone backtick', 'A ` hook runs [2].\nNext', 'A ` hook runs.\nNext'],
  ['a code block', 'Look:\n```js\nx [9] = a[2]\n```\nHooks run [2].', 'Look:\n```js\nx [9] = a[2]\n```\nHooks run.'],
  ['a cut-off mark', 'Exit code 2 blocks [1', 'Exit code 2 blocks'],
  ['other brackets', 'Use [name] and (see below) and a [ b.', 'Use [name] and (see below) and a [ b.'],
  ['abbreviations', 'Some codes, e.g. [1] exit code 2, block.', 'Some codes, e.g. [1] exit code 2, block.'],
];

describe('source mark filter', () => {
  describe.each(CASES)('%s', (_name, reply, shown) => {
    it.each([1, 2, 3, 7, 1000])('in pieces of %i', (chunk) => {
      expect(run(reply, chunk).shown).toBe(shown);
    });
  });

  it('never shows a wrong mark for a moment', () => {
    let visible = '';
    for (const step of run('A hook runs [2]. Exit code 2 blocks [1]. More [9].', 1).steps) {
      visible += step;
      expect(visible).not.toMatch(/\[(?:2|9)|\[$/);
    }
  });

  it('sends text on at once, except behind a mark that does not fit so far', () => {
    const { steps } = run('A hook runs before the call', 1);
    expect(steps.slice(0, 7).join('')).toBe('A hook');
    const filter = run('Exit code 2 blocks [1] at', 25);
    expect(filter.steps[0]).toBe('Exit code 2 blocks [1] at');
  });

  it('opens the same number at two facts', () => {
    const text = [
      'Hooks are shell commands that run at set points in the loop. '.repeat(7),
      'Exit code 2 blocks the tool call.',
      'Filler about nothing in particular. '.repeat(12),
      'The timeout for a command is 60 seconds.',
    ].join('\n\n');
    const reply = 'Exit code 2 blocks the tool call [1]. The timeout is 60 seconds [1].';
    for (const chunk of [1, 5, 1000]) {
      const { shown, found } = run(reply, chunk, [source(1, text)]);
      expect(shown).toBe(reply);
      expect(found.map((f) => f.excerpt.slice(0, 34))).toEqual([
        'Exit code 2 blocks the tool call. ',
        'The timeout for a command is 60 se',
      ]);
      expect(found.map((f) => f.mark)).toEqual([
        markKey(reply.slice(0, reply.indexOf('[1]'))),
        markKey(reply.slice(0, reply.lastIndexOf('[1]'))),
      ]);
    }
  });

  it('opens the card at the fact for a pointing-back sentence and a mid-sentence mark', () => {
    const text = [
      'Hooks are shell commands that run at set points in the loop. '.repeat(7),
      'Exit code 2 blocks the tool call before it runs.',
    ].join('\n\n');
    const pointingBackDemonstrative =
      'Exit code 2 stops the tool call.\n\nThat is why nothing changes on disk [1].';
    const pointingBackPronoun =
      'Exit code 2 stops the tool call. Your teammate sees it in stderr [1].';
    const midSentence = 'Unlike middleware [1], exit code 2 stops the call.';
    for (const reply of [pointingBackDemonstrative, pointingBackPronoun, midSentence]) {
      for (const chunk of [1, 7, 1000]) {
        const { shown, found } = run(reply, chunk, [source(1, text)]);
        expect(shown).toBe(reply);
        expect(found).toHaveLength(1);
        expect(found[0].excerpt).toMatch(/^Exit code 2 blocks the tool call/);
      }
    }
  });

  it('opens the card at the fact for every mark in an "and"/"or" group', () => {
    const filler = 'Hooks are shell commands that run at set points in the loop. '.repeat(7);
    const fact1 = 'Exit code 2 blocks the tool call before it runs.';
    const fact2 = 'Stderr output is sent back to the model as feedback.';
    const sources = [
      source(1, `${filler}\n\n${fact1}`),
      source(2, `${filler}\n\n${fact2}`),
    ];
    const replies = [
      'Exit code 2 blocks the tool call and sends stderr [1] and [2].',
      'Exit code 2 blocks the tool call and sends stderr [1] or [2].',
      'Exit code 2 blocks the tool call and sends stderr (see [1] and [2]).',
      'Exit code 2 blocks the tool call and sends stderr [1], [2] and [1].',
    ];
    for (const reply of replies) {
      for (const chunk of [1, 5, 1000]) {
        const { shown, found } = run(reply, chunk, sources);
        expect(shown).toBe(reply);
        const expected = [...reply.matchAll(/\[(\d+)\]/g)].map((m) => ({
          index: Number(m[1]),
          mark: markKey(reply.slice(0, m.index)),
          prefix: Number(m[1]) === 1 ? fact1 : fact2,
        }));
        expect(found).toHaveLength(expected.length);
        for (const item of expected) {
          const hit = found.find((f) => f.index === item.index && f.mark === item.mark);
          expect(hit, `${reply} [${item.index}] @ ${item.mark}`).toBeDefined();
          expect(hit?.excerpt.startsWith(item.prefix)).toBe(true);
        }
      }
    }
  });

  it('names no other place when the card already shows the fact', () => {
    expect(run('Exit code 2 blocks the call [1].').found).toEqual([]);
  });

  it('stays fast on a long line without a full stop', () => {
    const start = performance.now();
    run('word [2] '.repeat(400), 4);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
