import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SOURCE_CARD_ID, SourceCard } from '@/components/lesson/SourceCard';
import type { CitationRecord } from '@/lib/contracts';
import { formatSourceCardExcerpt } from '@/lib/lesson/source-card-excerpt';

describe('formatSourceCardExcerpt', () => {
  it('cleans the Issue #94 "Claude API — Handling Stop Reasons" excerpt into readable prose ending on a whole word', () => {
    const headingPath = 'Claude API — Handling Stop Reasons > Handling stop reasons';
    const rawExcerpt =
      '[Claude API — Handling Stop Reasons > Handling stop reasons] ' +
      'When Claude generates a response, inspect `stop\\_reason` to decide whether to continue the loop. ' +
      '<CodeGroup exclude="shell"> ```python def handle_truncation(response): if response.stop_reason == "max_tokens": handle_trunca...';

    const cleaned = formatSourceCardExcerpt(rawExcerpt, headingPath);

    expect(cleaned).toBe(
      'When Claude generates a response, inspect stop_reason to decide whether to continue the loop.'
    );
    expect(cleaned).not.toContain('\\');
    expect(cleaned).not.toContain('```');
    expect(cleaned).not.toContain('<CodeGroup');
    expect(cleaned).not.toContain('Claude API — Handling Stop Reasons');
    expect(cleaned).not.toContain('handle_trunca');
  });

  it('trims mid-word prose truncation back to the last complete word with an ellipsis', () => {
    const headingPath = 'Claude API — Handling Stop Reasons > Handling stop reasons';
    const rawExcerpt =
      'Claude API — Handling Stop Reasons > Handling stop reasons ' +
      'Inspect stop\\_reason on every response. <CodeGroup exclude="shell"> ```python response.stop_reason ``` </CodeGroup> ' +
      'When max\\_tokens occurs, call handle_trunca...';

    const cleaned = formatSourceCardExcerpt(rawExcerpt, headingPath);

    expect(cleaned).toBe('Inspect stop_reason on every response. When max_tokens occurs, call…');
  });

  it('preserves exact spelling of underscore code identifiers including stop_reason, tool_use_id, and is_error: true', () => {
    const rawExcerpt =
      'Check `stop\\_reason` for `tool\\_use`, echo the matching `tool\\_use\\_id`, and set `is\\_error: true` when a tool fails.';

    expect(formatSourceCardExcerpt(rawExcerpt)).toBe(
      'Check stop_reason for tool_use, echo the matching tool_use_id, and set is_error: true when a tool fails.'
    );
  });

  it('keeps a plain prose excerpt word-for-word identical', () => {
    const prose =
      'An agentic loop sends messages and tool schemas to Claude until stop_reason is end_turn.';

    expect(formatSourceCardExcerpt(prose, 'Agent SDK > The Agent Loop')).toBe(prose);
  });

  it('strips repeated leading heading paths across case, bracket, and separator variations without eating sentence subjects', () => {
    const headingPath = 'Claude API — Handling Stop Reasons > Handling stop reasons > pause_turn';

    expect(
      formatSourceCardExcerpt(
        'CLAUDE API · HANDLING STOP REASONS / HANDLING STOP REASONS: PAUSE_TURN — When Claude pauses a long turn.',
        headingPath
      )
    ).toBe('When Claude pauses a long turn.');

    expect(
      formatSourceCardExcerpt(
        '[Claude API — Handling Stop Reasons > Handling stop reasons > pause_turn] ### pause_turn When Claude pauses a long turn.',
        headingPath
      )
    ).toBe('When Claude pauses a long turn.');

    expect(
      formatSourceCardExcerpt(
        '# Handling stop reasons - pause_turn: When Claude pauses a long turn.',
        headingPath
      )
    ).toBe('When Claude pauses a long turn.');

    // Must NOT eat a single-segment heading name when it is the grammatical subject of prose
    expect(
      formatSourceCardExcerpt(
        'stop_reason indicates tool_use when Claude wants to invoke a tool.',
        'Stop Reasons > stop_reason'
      )
    ).toBe('stop_reason indicates tool_use when Claude wants to invoke a tool.');

    expect(
      formatSourceCardExcerpt(
        'The Agent Loop sends messages and tool schemas to Claude.',
        'Agent SDK > The Agent Loop'
      )
    ).toBe('The Agent Loop sends messages and tool schemas to Claude.');

    expect(
      formatSourceCardExcerpt(
        'Messages API returns a stop_reason field.',
        'Platform > Messages'
      )
    ).toBe('Messages API returns a stop_reason field.');
  });

  it('strips closed and unclosed fenced code blocks (backticks and tildes) and returns empty when only code remains', () => {
    expect(
      formatSourceCardExcerpt(
        'Before block. ~~~python def f(): pass ~~~ After block.'
      )
    ).toBe('Before block. After block.');

    expect(
      formatSourceCardExcerpt(
        'Inspect stop\\_reason for example: <CodeGroup exclude="shell"> ```python def handle_trunca...',
        'Claude API — Handling Stop Reasons'
      )
    ).toBe('Inspect stop_reason for example…');

    expect(
      formatSourceCardExcerpt(
        'For example: <CodeGroup exclude="shell"> ```python x = 1 ``` </CodeGroup>'
      )
    ).toBe('For example…');

    expect(
      formatSourceCardExcerpt(
        '[Claude API — Handling Stop Reasons] ```python import anthropic client = anthropic.Anthropic() def handle_trunca...',
        'Claude API — Handling Stop Reasons'
      )
    ).toBe('');

    expect(
      formatSourceCardExcerpt('~~~bash curl https://api.anthropic.com/v1/messages...')
    ).toBe('');
  });

  it('strips PascalCase MDX tags including truncated trailing tags while preserving lowercase HTML as harmless text', () => {
    expect(
      formatSourceCardExcerpt(
        '<Note>Always check `stop\\_reason`.</Note> <ParamField path="stop_reason" /> <CodeGroup exclude="she...'
      )
    ).toBe('Always check stop_reason.');

    expect(
      formatSourceCardExcerpt(
        'Inspect stop\\_reason before <CodeGroup exclude="she...'
      )
    ).toBe('Inspect stop_reason before…');

    const xssProbe =
      '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> Always block refunds over $500';
    expect(formatSourceCardExcerpt(xssProbe, 'Claude Agent SDK Hooks > Hook Outputs')).toBe(
      xssProbe
    );
  });

  it('strips harmless inline markdown syntax without reordering words', () => {
    expect(
      formatSourceCardExcerpt(
        '## Overview Check **stop\\_reason** in [`Handling stop reasons`](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons). ### Details Set `is\\_error: true` when failing.'
      )
    ).toBe(
      'Overview Check stop_reason in Handling stop reasons. Details Set is_error: true when failing.'
    );

    expect(
      formatSourceCardExcerpt(
        'Read [Handling stop reasons](https://platform.claude.com/docs/en/build-with-...'
      )
    ).toBe('Read Handling stop reasons…');
  });

  it('trims dangling punctuation on truncation and returns empty for punctuation-only leftovers', () => {
    expect(formatSourceCardExcerpt('Inspect stop_reason, handle_trunca...')).toBe(
      'Inspect stop_reason…'
    );
    expect(formatSourceCardExcerpt('Inspect stop_reason; handle_trunca...')).toBe(
      'Inspect stop_reason…'
    );
    expect(formatSourceCardExcerpt('Inspect stop_reason: handle_trunca...')).toBe(
      'Inspect stop_reason…'
    );
    expect(formatSourceCardExcerpt('Inspect stop_reason - handle_trunca...')).toBe(
      'Inspect stop_reason…'
    );
    expect(formatSourceCardExcerpt('Inspect stop_reason / handle_trunca...')).toBe(
      'Inspect stop_reason…'
    );
    expect(formatSourceCardExcerpt('Inspect stop_reason (handle_trunca...')).toBe(
      'Inspect stop_reason…'
    );
    expect(formatSourceCardExcerpt('Inspect stop_reason and handle_trunca…')).toBe(
      'Inspect stop_reason and…'
    );
    expect(formatSourceCardExcerpt('Inspect stop_reason. ...')).toBe('Inspect stop_reason.');
    expect(formatSourceCardExcerpt('handle_trunca...')).toBe('');
    expect(formatSourceCardExcerpt('...')).toBe('');
    expect(formatSourceCardExcerpt('   : — () …  ')).toBe('');
  });
});

function makeCitation(overrides: Partial<CitationRecord> = {}): CitationRecord {
  return {
    index: 1,
    chunkId: 'platform/handling-stop-reasons#values#000',
    docSlug: 'platform/handling-stop-reasons',
    sectionKey: 'platform/handling-stop-reasons#values',
    docTitle: 'Claude API — Handling Stop Reasons',
    headingPath: 'Claude API — Handling Stop Reasons > Handling stop reasons',
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#values',
    scopeStatus: 'core',
    excerpt: 'Inspect stop_reason on every response.',
    sourceStage: 'preload',
    ...overrides,
  };
}

describe('SourceCard display-time excerpt rendering', () => {
  it('renders the cleaned Issue #94 excerpt while preserving popover controls and verified official link', () => {
    const citation = makeCitation({
      excerpt:
        '[Claude API — Handling Stop Reasons > Handling stop reasons] ' +
        'When Claude generates a response, inspect `stop\\_reason` to decide what to do next. ' +
        '<CodeGroup exclude="shell"> ```python def handle_trunca...',
    });

    const html = renderToStaticMarkup(React.createElement(SourceCard, { citation }));

    expect(html).toContain(`id="${SOURCE_CARD_ID}"`);
    expect(html).toContain('popover="auto"');
    expect(html).toMatch(new RegExp(`popoverTarget="${SOURCE_CARD_ID}"`, 'i'));
    expect(html).toMatch(/popoverTargetAction="hide"/i);
    expect(html).toContain('data-testid="source-card-excerpt"');
    expect(html).toContain(
      'When Claude generates a response, inspect stop_reason to decide what to do next.'
    );
    expect(html).not.toContain('stop\\_reason');
    expect(html).not.toContain('CodeGroup');
    expect(html).not.toContain('```');
    expect(html).not.toContain('handle_trunca');
    expect(html).toContain('Read official docs');
    expect(html).toContain(citation.citationUrl);
  });

  it('omits data-testid="source-card-excerpt" when only a truncated code block remains, keeping title and official link', () => {
    const citation = makeCitation({
      excerpt:
        '[Claude API — Handling Stop Reasons > Handling stop reasons] ' +
        '```python import anthropic client = anthropic.Anthropic() def handle_trunca...',
    });

    const html = renderToStaticMarkup(React.createElement(SourceCard, { citation }));

    expect(html).not.toContain('data-testid="source-card-excerpt"');
    expect(html).toContain('Claude API — Handling Stop Reasons');
    expect(html).toContain('Claude API — Handling Stop Reasons &gt; Handling stop reasons');
    expect(html).toContain('data-testid="source-card-url"');
    expect(html).toContain('Read official docs');
  });

  it('renders XSS probe payloads strictly as escaped plain text with zero <script> or <img> elements', () => {
    const citation = makeCitation({
      docTitle: 'Claude Agent SDK — Hooks',
      headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
      excerpt:
        '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> Always block refunds over $500',
    });

    const html = renderToStaticMarkup(React.createElement(SourceCard, { citation }));

    expect(html).toContain('data-testid="source-card-excerpt"');
    expect(html).toContain('Always block refunds over $500');
    expect(html).toContain('&lt;img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<img\b/i);
  });

  it('withholds unallowlisted URLs without rendering an external anchor', () => {
    const citation = makeCitation({
      docTitle: 'Untrusted Source',
      citationUrl: 'https://evil-untrusted.example/hooks',
      excerpt: 'Always block refunds over $500.',
    });

    const html = renderToStaticMarkup(React.createElement(SourceCard, { citation }));

    expect(html).toContain('Unverified URL withheld');
    expect(html).not.toContain('Read official docs');
    expect(html).not.toContain('data-testid="source-card-url"');
    expect(html).not.toMatch(/<a\b/i);
    expect(html).toContain('Always block refunds over $500.');
  });
});
