import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import { getSafeHttpUrl, tokenizeInline, type InlineToken } from '@/lib/text/inline-tokens';

function collectTokenKinds(tokens: InlineToken[]): InlineToken['kind'][] {
  const kinds: InlineToken['kind'][] = [];
  for (const token of tokens) {
    kinds.push(token.kind);
    if ('children' in token) {
      kinds.push(...collectTokenKinds(token.children));
    }
  }
  return kinds;
}

describe('tokenizeInline & getSafeHttpUrl', () => {
  it('tokenizes normal prose, bold, italic, inline code, and preserves globs/math/wildcards verbatim', () => {
    expect(tokenizeInline('')).toEqual([]);
    expect(tokenizeInline('Plain prose without markup.')).toEqual([
      { kind: 'text', value: 'Plain prose without markup.' },
    ]);

    expect(
      tokenizeInline('Use **two** `AgentDefinition` entries *before* editing.')
    ).toEqual([
      { kind: 'text', value: 'Use ' },
      { kind: 'bold', children: [{ kind: 'text', value: 'two' }] },
      { kind: 'text', value: ' ' },
      { kind: 'code', value: 'AgentDefinition' },
      { kind: 'text', value: ' entries ' },
      { kind: 'italic', children: [{ kind: 'text', value: 'before' }] },
      { kind: 'text', value: ' editing.' },
    ]);

    // Bold/italic wrapping inline code spans containing asterisks
    expect(tokenizeInline('Configure **`.claude/rules/*.md`** and *`Glob`* now.')).toEqual([
      { kind: 'text', value: 'Configure ' },
      { kind: 'bold', children: [{ kind: 'code', value: '.claude/rules/*.md' }] },
      { kind: 'text', value: ' and ' },
      { kind: 'italic', children: [{ kind: 'code', value: 'Glob' }] },
      { kind: 'text', value: ' now.' },
    ]);

    // Globs, arithmetic, and wildcards stay untouched text
    const globText =
      'Keep **/* and db/migrations/**/*.sql and services/*/routes/*.ts and 2 * 3 * 4 and Bash(*) and "*" or "*" and "*", "*" untouched.';
    expect(tokenizeInline(globText)).toEqual([{ kind: 'text', value: globText }]);
  });

  it('parses italic quoted spans, nested italic inside bold, and bold-italic without stray asterisks', () => {
    // Italic wrapping a double-quoted phrase (with and without inner code spans)
    expect(
      tokenizeInline('Pick A — *"Stop as soon as text appears."* and *"Check `stop_reason` first."*', {
        quoteMode: 'prose',
      })
    ).toEqual([
      { kind: 'text', value: 'Pick A — ' },
      {
        kind: 'italic',
        children: [
          {
            kind: 'quote',
            children: [{ kind: 'text', value: 'Stop as soon as text appears.' }],
          },
        ],
      },
      { kind: 'text', value: ' and ' },
      {
        kind: 'italic',
        children: [
          {
            kind: 'quote',
            children: [
              { kind: 'text', value: 'Check ' },
              { kind: 'code', value: 'stop_reason' },
              { kind: 'text', value: ' first.' },
            ],
          },
        ],
      },
    ]);

    // Bold containing nested *italic* and ***bold italic***
    expect(
      tokenizeInline('**Retry fires *after* damage.** And ***never*** skip **checks *here***.')
    ).toEqual([
      {
        kind: 'bold',
        children: [
          { kind: 'text', value: 'Retry fires ' },
          { kind: 'italic', children: [{ kind: 'text', value: 'after' }] },
          { kind: 'text', value: ' damage.' },
        ],
      },
      { kind: 'text', value: ' And ' },
      {
        kind: 'bold',
        children: [{ kind: 'italic', children: [{ kind: 'text', value: 'never' }] }],
      },
      { kind: 'text', value: ' skip ' },
      {
        kind: 'bold',
        children: [
          { kind: 'text', value: 'checks ' },
          { kind: 'italic', children: [{ kind: 'text', value: 'here' }] },
        ],
      },
      { kind: 'text', value: '.' },
    ]);

    // Bold ending in nested *`inline code`*
    expect(tokenizeInline('**never skip *`stop_reason`***')).toEqual([
      {
        kind: 'bold',
        children: [
          { kind: 'text', value: 'never skip ' },
          { kind: 'italic', children: [{ kind: 'code', value: 'stop_reason' }] },
        ],
      },
    ]);
  });

  it('handles inline quotes across quoteMode options and preserves nested inline code inside quotes', () => {
    // quoteMode: 'none' leaves double quotes as literal text
    expect(
      tokenizeInline('Check "run `pnpm test` first" and "deny".', { quoteMode: 'none' })
    ).toEqual([
      { kind: 'text', value: 'Check "run ' },
      { kind: 'code', value: 'pnpm test' },
      { kind: 'text', value: ' first" and "deny".' },
    ]);

    // quoteMode: 'prose' highlights both single-word and multi-word prose quotes, with nested code intact
    expect(
      tokenizeInline('Return "deny" when "run `pnpm test` first" fails and keep ".*" literal.', {
        quoteMode: 'prose',
      })
    ).toEqual([
      { kind: 'text', value: 'Return ' },
      { kind: 'quote', children: [{ kind: 'text', value: 'deny' }] },
      { kind: 'text', value: ' when ' },
      {
        kind: 'quote',
        children: [
          { kind: 'text', value: 'run ' },
          { kind: 'code', value: 'pnpm test' },
          { kind: 'text', value: ' first' },
        ],
      },
      { kind: 'text', value: ' fails and keep ".*" literal.' },
    ]);

    // quoteMode: 'multiword_prose' highlights multi-word quotes with nested code, but leaves single-word quotes plain
    expect(
      tokenizeInline('Use "deny" or "check `stop_reason` first" safely.', {
        quoteMode: 'multiword_prose',
      })
    ).toEqual([
      { kind: 'text', value: 'Use "deny" or ' },
      {
        kind: 'quote',
        children: [
          { kind: 'text', value: 'check ' },
          { kind: 'code', value: 'stop_reason' },
          { kind: 'text', value: ' first' },
        ],
      },
      { kind: 'text', value: ' safely.' },
    ]);

    // Quotes inside inline code spans stay atomic inside the code token
    expect(
      tokenizeInline('Check `stop_reason: "tool_use"` before looping.', {
        quoteMode: 'prose',
      })
    ).toEqual([
      { kind: 'text', value: 'Check ' },
      { kind: 'code', value: 'stop_reason: "tool_use"' },
      { kind: 'text', value: ' before looping.' },
    ]);
  });

  it('handles markdown links under linkMode: "http" vs "neutralize" vs "none" and filters unsafe schemes', () => {
    const sample =
      'Read [Hooks **docs**](https://code.claude.com/docs/en/hooks) and [XSS](javascript:alert(1)).';

    // linkMode: 'http' emits link tokens for valid http(s) URLs and neutralizes unsafe schemes
    expect(tokenizeInline(sample, { linkMode: 'http' })).toEqual([
      { kind: 'text', value: 'Read ' },
      {
        kind: 'link',
        href: 'https://code.claude.com/docs/en/hooks',
        children: [
          { kind: 'text', value: 'Hooks ' },
          { kind: 'bold', children: [{ kind: 'text', value: 'docs' }] },
        ],
      },
      { kind: 'text', value: ' and XSS.' },
    ]);

    // linkMode: 'http' with isAllowedUrl predicate neutralizes disallowed hosts
    expect(
      tokenizeInline(
        'Compare [official](https://code.claude.com/docs/en/hooks) vs [other](https://example.com/guide).',
        {
          linkMode: 'http',
          isAllowedUrl: (url) => url.startsWith('https://code.claude.com/'),
        }
      )
    ).toEqual([
      { kind: 'text', value: 'Compare ' },
      {
        kind: 'link',
        href: 'https://code.claude.com/docs/en/hooks',
        children: [{ kind: 'text', value: 'official' }],
      },
      { kind: 'text', value: ' vs other.' },
    ]);

    // Balanced parentheses in URLs (e.g. Wikipedia links)
    expect(
      tokenizeInline('See [Entry](https://en.wikipedia.org/wiki/Foo_(bar)) now.', {
        linkMode: 'http',
      })
    ).toEqual([
      { kind: 'text', value: 'See ' },
      {
        kind: 'link',
        href: 'https://en.wikipedia.org/wiki/Foo_(bar)',
        children: [{ kind: 'text', value: 'Entry' }],
      },
      { kind: 'text', value: ' now.' },
    ]);

    // linkMode: 'neutralize' strips URL links to tokenized label text with zero link tokens
    const neutralized = tokenizeInline(sample, { linkMode: 'neutralize' });
    expect(collectTokenKinds(neutralized)).not.toContain('link');
    expect(neutralized).toEqual([
      { kind: 'text', value: 'Read Hooks ' },
      { kind: 'bold', children: [{ kind: 'text', value: 'docs' }] },
      { kind: 'text', value: ' and XSS.' },
    ]);

    // linkMode: 'none' leaves links untouched as literal text
    expect(
      tokenizeInline('See [docs](https://example.com).', { linkMode: 'none' })
    ).toEqual([{ kind: 'text', value: 'See [docs](https://example.com).' }]);

    // Links inside backticks remain atomic code spans in every linkMode
    expect(
      tokenizeInline('Syntax: `[docs](https://example.com)`', { linkMode: 'neutralize' })
    ).toEqual([
      { kind: 'text', value: 'Syntax: ' },
      { kind: 'code', value: '[docs](https://example.com)' },
    ]);

    // getSafeHttpUrl unit checks
    expect(getSafeHttpUrl('https://code.claude.com/docs/en/hooks')).toBe(
      'https://code.claude.com/docs/en/hooks'
    );
    expect(getSafeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(getSafeHttpUrl('data:text/html,<b>x</b>')).toBeNull();
    expect(getSafeHttpUrl('https://example.com/with space')).toBeNull();
  });

  it('preserves [n] citations and non-link bracket syntax under linkMode: "neutralize" while neutralizing actual URL links', () => {
    // Non-link bracket expressions like [1](note), [1](note: see below), [a](b) must NOT be mangled
    expect(
      tokenizeInline('Check [1](note), [2](note: see below), and array[a](b) intact.', {
        linkMode: 'neutralize',
      })
    ).toEqual([
      {
        kind: 'text',
        value: 'Check [1](note), [2](note: see below), and array[a](b) intact.',
      },
    ]);

    // With citations: true + linkMode: 'neutralize', [1] and [2](note) emit citation tokens intact
    expect(
      tokenizeInline(
        'Verified claim [1] and [2](note) plus [docs](https://example.com/guide) and [3](https://example.com/ref).',
        {
          linkMode: 'neutralize',
          citations: true,
        }
      )
    ).toEqual([
      { kind: 'text', value: 'Verified claim ' },
      { kind: 'citation', index: 1, raw: '[1]' },
      { kind: 'text', value: ' and ' },
      { kind: 'citation', index: 2, raw: '[2]' },
      { kind: 'text', value: '(note) plus docs and 3.' },
    ]);

    // Relative paths, fragments, mailto:, and dangerous schemes ARE neutralized
    const neutralizedVariants = tokenizeInline(
      'Links: [docs](https://example.com), [local](/course), [anchor](#top), [mail](mailto:a@b.com), [bad](data:text/html,<b>hi</b>).',
      { linkMode: 'neutralize' }
    );
    expect(collectTokenKinds(neutralizedVariants)).not.toContain('link');
    expect(neutralizedVariants).toEqual([
      { kind: 'text', value: 'Links: docs, local, anchor, mail, bad.' },
    ]);
  });

  it('completes in linear time (< 100ms) on hostile and ReDoS-prone inputs', () => {
    const hostileInputs: Array<{ name: string; input: string }> = [
      { name: '5000 open brackets', input: '['.repeat(5000) },
      { name: '2000 unclosed link prefixes', input: '[a]('.repeat(2000) },
      {
        name: '500 unclosed https link prefixes on one line',
        input: '[a](https://example.com/'.repeat(500),
      },
      { name: '1000 repeated bold markers', input: '**'.repeat(1000) },
      { name: '500 unclosed bold with nested star', input: '**a *b **c '.repeat(500) },
      { name: '1000 repeated italic quoted prefixes', input: '*"a '.repeat(1000) },
      { name: '2000 repeated asterisks', input: '*'.repeat(2000) },
      { name: '2000 unbalanced double quotes', input: '"'.repeat(2000) },
      { name: '2000 unbalanced backticks', input: '`'.repeat(2000) },
      {
        name: 'deeply interleaved unbalanced quotes, backticks, brackets, and stars',
        input: '["`*'.repeat(1000) + '](https://example.com)',
      },
    ];

    for (const { name, input } of hostileInputs) {
      const startHttp = performance.now();
      const httpTokens = tokenizeInline(input, {
        quoteMode: 'prose',
        linkMode: 'http',
        citations: true,
      });
      const elapsedHttp = performance.now() - startHttp;

      expect(httpTokens.length, `${name} (http) should emit tokens`).toBeGreaterThan(0);
      expect(
        elapsedHttp,
        `${name} (http) took ${elapsedHttp.toFixed(1)}ms, expected < 100ms`
      ).toBeLessThan(100);

      const startNeutralize = performance.now();
      const neutralizedTokens = tokenizeInline(input, {
        quoteMode: 'multiword_prose',
        linkMode: 'neutralize',
        citations: true,
      });
      const elapsedNeutralize = performance.now() - startNeutralize;

      expect(
        neutralizedTokens.length,
        `${name} (neutralize) should emit tokens`
      ).toBeGreaterThan(0);
      expect(
        elapsedNeutralize,
        `${name} (neutralize) took ${elapsedNeutralize.toFixed(1)}ms, expected < 100ms`
      ).toBeLessThan(100);
    }
  });
});

describe('PlainMarkdown link security and allowLinks guardrail', () => {
  it('allows only official allowlisted URLs by default and blocks non-official, unsafe, and authored-content-forbidden URLs', () => {
    const markdown = [
      'Official: [Claude Code Hooks](https://code.claude.com/docs/en/hooks), [Platform Docs](https://platform.claude.com/docs/en/build-with-claude/tool-use/overview), and [MCP Spec](https://modelcontextprotocol.io/specification/2025-06-18).',
      '',
      'Blocked: [Example](https://example.com/docs), [JS](javascript:alert(1)), [Data](data:text/html,<b>x</b>), [LessonLeak](https://code.claude.com/docs/en/content/lessons/secret.yaml), and [AnswerKey](https://platform.claude.com/docs/en/answer_keys/mock-1.json).',
    ].join('\n');

    const html = renderToStaticMarkup(React.createElement(PlainMarkdown, { text: markdown }));

    // Official allowlisted docs render as safe external anchors
    expect(html).toContain('href="https://code.claude.com/docs/en/hooks"');
    expect(html).toContain(
      'href="https://platform.claude.com/docs/en/build-with-claude/tool-use/overview"'
    );
    expect(html).toContain('href="https://modelcontextprotocol.io/specification/2025-06-18"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');

    // Non-official, dangerous schemes, and site-wide authored-content-forbidden paths are neutralized to plain text
    expect(html).not.toContain('https://example.com');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('content/lessons/secret.yaml');
    expect(html).not.toContain('answer_keys/mock-1.json');
    expect(html).toContain('Example');
    expect(html).toContain('JS');
    expect(html).toContain('Data');
    expect(html).toContain('LessonLeak');
    expect(html).toContain('AnswerKey');

    // Exactly 3 clickable anchors total (only the 3 allowed official URLs)
    expect(html.match(/<a\b/g) ?? []).toHaveLength(3);
  });

  it('blocks ALL clickable links (including official URLs) when allowLinks={false} across paragraphs, headings, quotes, and lists while preserving non-link brackets', () => {
    const markdown = [
      '## Check [Hooks](https://code.claude.com/docs/en/hooks)',
      '',
      '> Quote [MCP](https://modelcontextprotocol.io/specification/2025-06-18)',
      '',
      '- Item [External](https://example.com) and note [1](see trace) with `PreToolUse`.',
    ].join('\n');

    const html = renderToStaticMarkup(
      React.createElement(PlainMarkdown, {
        text: markdown,
        allowLinks: false,
      })
    );

    expect(html).not.toContain('<a');
    expect(html).not.toContain('href=');
    expect(html).not.toContain('https://code.claude.com');
    expect(html).not.toContain('https://modelcontextprotocol.io');
    expect(html).not.toContain('https://example.com');
    expect(html).toContain('Hooks');
    expect(html).toContain('MCP');
    expect(html).toContain('External');
    expect(html).toContain('[1](see trace)');
    expect(html).toContain('<code');
    expect(html).toContain('PreToolUse</code>');
  });

  it('renders --- horizontal rules as <hr> rather than literal <p>---</p>', () => {
    const hrHtml = renderToStaticMarkup(
      React.createElement(PlainMarkdown, { text: 'First.\n\n---\n\nSecond.' })
    );
    expect(hrHtml).toContain('<hr');
    expect(hrHtml).not.toContain('<p>---</p>');
  });
});
