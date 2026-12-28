import { describe, expect, it } from 'vitest';
import { createSseRedactionState } from '@/lib/a2ui/redaction';
import { createTutorProseFilter, runInOrder } from '@/lib/ai/prose-filters';
import type { CitationRecord } from '@/lib/contracts';

const source = { index: 1, citationUrl: 'https://code.claude.com/docs/en/hooks' } as CitationRecord;

function newFilter() {
  const redactionState = createSseRedactionState();
  redactionState.knownSecretLiterals.push('the second option is the right one');
  return createTutorProseFilter({
    isDebrief: false,
    redactionState,
    questionOnScreen: null,
    learnerText: '',
    getCitations: () => [source],
    getPassages: () => new Map(),
  });
}

function stream(text: string, chunkSize: number): string {
  const filter = newFilter();
  let shown = '';
  for (let i = 0; i < text.length; i += chunkSize) shown += filter.write(text.slice(i, i + chunkSize));
  return shown + filter.finish();
}

describe('Tutor prose filter', () => {
  it.each([1, 7, 1000])('hides secrets and links however the text is cut (%i characters)', (size) => {
    const shown = stream('Look: the second option is the right one. See https://x.test/a, then [1].', size);
    expect(shown).not.toContain('the second option is the right one');
    expect(shown).not.toContain('x.test');
    expect(shown).toContain('[unverified link removed]');
    expect(shown).toMatch(/then \[1\]\.$/);
  });

  it('gives back text that only looked like the start of a link', () => {
    expect(stream('It ends in http', 1)).toBe('It ends in http');
  });

  it('passes what one filter held back through the filters after it', () => {
    const holdAll = () => {
      let held = '';
      return {
        write: (delta: string) => ((held += delta), ''),
        finish: () => held,
      };
    };
    const upper = { write: (delta: string) => delta.toUpperCase(), finish: () => '!' };
    const filter = runInOrder([holdAll(), upper]);
    expect(filter.write('late')).toBe('');
    expect(filter.finish()).toBe('LATE!');
  });
});
