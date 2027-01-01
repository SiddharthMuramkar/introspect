import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SourceCard } from '@/components/lesson/SourceCard';
import type { CitationRecord } from '@/lib/contracts';
import { formatSourceCardExcerpt } from '@/lib/lesson/source-card-excerpt';

function makeCitation(overrides: Partial<CitationRecord> = {}): CitationRecord {
  return {
    index: 1,
    chunkId: 'platform/handling-stop-reasons#handling-stop-reasons#000',
    docSlug: 'platform/handling-stop-reasons',
    sectionKey: 'platform/handling-stop-reasons#handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    headingPath: 'Claude API — Handling Stop Reasons > Handling stop reasons',
    citationUrl:
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#handling-stop-reasons',
    scopeStatus: 'core',
    excerpt: 'Check stop_reason to decide what to do next.',
    sourceStage: 'preload',
    ...overrides,
  };
}

describe('formatSourceCardExcerpt — core Issue #94 scenarios', () => {
  it('cleans the exact Issue #94 "Claude API — Handling Stop Reasons" excerpt', () => {
    const headingPath = 'Claude API — Handling Stop Reasons > Handling stop reasons';
    const rawWithClosedFence =
      '[Claude API — Handling Stop Reasons > Handling stop reasons] ' +
      'When Claude finishes generating a response, check `stop\\_reason` to see why the turn ended. ' +
      '<CodeGroup exclude="shell"> ```python def handle_truncation(response): return response.stop_reason ``` </CodeGroup> ' +
      'If the limit is hit, call handle_trunca...';

    const cleaned = formatSourceCardExcerpt(rawWithClosedFence, headingPath);

    expect(cleaned).toBe(
      'When Claude finishes generating a response, check stop_reason to see why the turn ended. If the limit is hit, call…'
    );
    expect(cleaned).not.toContain('\\_');
    expect(cleaned).not.toContain('```');
    expect(cleaned).not.toContain('<CodeGroup');
    expect(cleaned).not.toContain('</CodeGroup>');
    expect(cleaned).not.toContain('Claude API — Handling Stop Reasons');
    expect(cleaned).not.toContain('handle_trunca');
  });

  it('cleans the Issue #94 excerpt when cut off inside an unclosed code fence', () => {
    const headingPath = 'Claude API — Handling Stop Reasons > Handling stop reasons';
    const rawCutInCode =
      '[Claude API — Handling Stop Reasons > Handling stop reasons] ' +
      'Inspect `stop\\_reason` on every response: ' +
      '<CodeGroup exclude="shell"> ```python def handle_trunca...';

    const cleaned = formatSourceCardExcerpt(rawCutInCode, headingPath);

    expect(cleaned).toBe('Inspect stop_reason on every response…');
    expect(cleaned).not.toContain('\\_');
    expect(cleaned).not.toContain('```');
    expect(cleaned).not.toContain('<CodeGroup');
    expect(cleaned).not.toContain('handle_trunca');
  });

  it('preserves exact spelling of code identifiers including underscores', () => {
    const raw =
      'Inspect `stop\\_reason`, match every `tool\\_use\\_id`, and report failures with `is\\_error: true`.';

    expect(formatSourceCardExcerpt(raw)).toBe(
      'Inspect stop_reason, match every tool_use_id, and report failures with is_error: true.'
    );
  });

  it('leaves a plain prose excerpt word-for-word identical', () => {
    const prose =
      'Check stop_reason: tool_use runs tools, end_turn finishes, and max_tokens means the reply was cut off.';

    expect(
      formatSourceCardExcerpt(prose, 'Messages API > Handling stop reasons')
    ).toBe(prose);
  });
});

describe('formatSourceCardExcerpt — fenced code blocks (closed & unclosed)', () => {
  it('strips collapsed single-line backtick and tilde fences while keeping surrounding prose', () => {
    const raw =
      'First inspect `stop_reason`. ```python response = client.messages.create(...) ``` Then handle retries. ~~~json {"stop_reason": "tool_use"} ~~~ Finally finish.';

    expect(formatSourceCardExcerpt(raw)).toBe(
      'First inspect stop_reason. Then handle retries. Finally finish.'
    );
  });

  it('keeps prose after a tilde fence that contains literal triple backticks inside it', () => {
    const raw =
      'Before fence. ~~~markdown Use ``` to start a code block ~~~ After fence.';

    expect(formatSourceCardExcerpt(raw)).toBe('Before fence. After fence.');
  });

  it('supports 4-backtick fences wrapping 3-backtick snippets', () => {
    const raw = 'Intro ````markdown ```python x = 1 ``` ```` Outro.';

    expect(formatSourceCardExcerpt(raw)).toBe('Intro Outro.');
  });

  it('strips unclosed trailing tilde and backtick fences cleanly and preserves sentence endings without ".…"', () => {
    expect(
      formatSourceCardExcerpt(
        'Check stop_reason before exiting. ```python\ndef handle_trunca...'
      )
    ).toBe('Check stop_reason before exiting.');

    expect(
      formatSourceCardExcerpt(
        'Pass the tool result like this: ~~~json {"tool_use_id": "toolu_01...'
      )
    ).toBe('Pass the tool result like this…');
  });

  it('returns empty string when only a closed or unclosed code block is present', () => {
    expect(formatSourceCardExcerpt('```python\nprint("hi")\n```')).toBe('');
    expect(formatSourceCardExcerpt('```python def handle_trunca...')).toBe('');
    expect(formatSourceCardExcerpt('~~~bash curl https://api.anthropic.com/...')).toBe('');
  });
});

describe('formatSourceCardExcerpt — nested, complex, and unclosed MDX/JSX tags', () => {
  it('strips nested PascalCase MDX tags while preserving inner prose and punctuation', () => {
    const raw =
      '<Tabs><Tab title="Python"><Note>Check `stop\\_reason` before retrying.</Note></Tab>' +
      '<Tab title="TypeScript">Always match `tool\\_use\\_id`.</Tab></Tabs>';

    expect(formatSourceCardExcerpt(raw)).toBe(
      'Check stop_reason before retrying. Always match tool_use_id.'
    );
  });

  it('handles quoted ">" attributes, JSX brace expressions with ">", dotted tags, self-closing tags, and MDX comments', () => {
    const raw =
      '{/* internal note */}<Card title="A > B" check={count > 0 && label === "x>y"}>' +
      '<Tabs.Item><Tooltip tip="a -> b">Inspect `stop\\_reason`</Tooltip>.</Tabs.Item>' +
      '<Spacer size="sm" />Use `is\\_error: true`.</Card>';

    expect(formatSourceCardExcerpt(raw)).toBe(
      'Inspect stop_reason. Use is_error: true.'
    );
  });

  it('strips truncated unclosed opening and closing PascalCase tags at the end', () => {
    expect(
      formatSourceCardExcerpt('Inspect stop_reason when using <CodeGroup exclude="she...')
    ).toBe('Inspect stop_reason when using…');

    expect(
      formatSourceCardExcerpt('Inspect stop_reason when using <CodeGr...')
    ).toBe('Inspect stop_reason when using…');

    expect(
      formatSourceCardExcerpt('<Note>Inspect stop_reason before exiting</No...')
    ).toBe('Inspect stop_reason before exiting…');

    expect(
      formatSourceCardExcerpt('Inspect stop_reason. <Tabs><Tab title="Py...')
    ).toBe('Inspect stop_reason.');
  });

  it('does NOT strip lowercase HTML tags or comparison operators in prose', () => {
    expect(
      formatSourceCardExcerpt(
        '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> Always block refunds over $500'
      )
    ).toBe(
      '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> Always block refunds over $500'
    );

    expect(formatSourceCardExcerpt('Continue while count < MAX_TURNS and retries > 0.')).toBe(
      'Continue while count < MAX_TURNS and retries > 0.'
    );
  });
});

describe('formatSourceCardExcerpt — repeated leading heading path stripping', () => {
  it('strips bracketed, ATX, and multi-separator repeated heading paths case-insensitively', () => {
    const hp = 'Claude API — Handling Stop Reasons > Handling stop reasons';

    expect(
      formatSourceCardExcerpt(
        '[Claude API — Handling Stop Reasons > Handling stop reasons] ### Handling stop reasons When Claude finishes, check stop_reason.',
        hp
      )
    ).toBe('When Claude finishes, check stop_reason.');

    expect(
      formatSourceCardExcerpt(
        'claude api / handling stop reasons · handling stop reasons: When Claude finishes, check stop_reason.',
        hp
      )
    ).toBe('When Claude finishes, check stop_reason.');

    expect(
      formatSourceCardExcerpt(
        '## Handling stop reasons — When Claude finishes, check stop_reason.',
        hp
      )
    ).toBe('When Claude finishes, check stop_reason.');
  });

  it('handles headings with regex metacharacters, parentheses, dots, and acronyms like CI/CD', () => {
    expect(
      formatSourceCardExcerpt(
        '[Claude Code — Run Programmatically (CI/CD & Headless) > CLAUDE.md] Use -p for headless runs.',
        'Claude Code — Run Programmatically (CI/CD & Headless) > CLAUDE.md'
      )
    ).toBe('Use -p for headless runs.');
  });

  it('does NOT strip a trailing heading segment when it is the grammatical subject of the opening sentence', () => {
    expect(
      formatSourceCardExcerpt(
        'stop_reason indicates tool_use when Claude wants to invoke a tool.',
        'Stop Reasons > stop_reason'
      )
    ).toBe('stop_reason indicates tool_use when Claude wants to invoke a tool.');

    expect(
      formatSourceCardExcerpt(
        'Handling stop reasons is essential for reliable agent loops.',
        'Claude API — Handling Stop Reasons > Handling stop reasons'
      )
    ).toBe('Handling stop reasons is essential for reliable agent loops.');

    expect(
      formatSourceCardExcerpt(
        'stop_reason: tool_use runs tools and end_turn finishes.',
        'Stop Reasons > stop_reason'
      )
    ).toBe('stop_reason: tool_use runs tools and end_turn finishes.');
  });

  it('preserves non-repeated subheading words while removing their ATX # prefix', () => {
    expect(
      formatSourceCardExcerpt(
        '[Claude API — Handling Stop Reasons > Overview] ### Handling max_tokens When the limit is reached, inspect stop_reason.',
        'Claude API — Handling Stop Reasons > Overview'
      )
    ).toBe('Handling max_tokens When the limit is reached, inspect stop_reason.');
  });

  it('does NOT mangle a leading markdown link whose label matches the heading', () => {
    expect(
      formatSourceCardExcerpt(
        '[Handling stop reasons](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons) explains every stop_reason value.',
        'Claude API — Handling Stop Reasons > Handling stop reasons'
      )
    ).toBe('Handling stop reasons explains every stop_reason value.');
  });
});

describe('formatSourceCardExcerpt — escapes & inline markdown', () => {
  it('unescapes markdown punctuation escapes without mangling non-markdown escapes or dunder identifiers', () => {
    const raw =
      'Use `stop\\_reason`, `tool\\_use\\_id`, `is\\_error: true`, `__init__`, and \\*literal\\* stars with \\n newlines.';

    expect(formatSourceCardExcerpt(raw)).toBe(
      'Use stop_reason, tool_use_id, is_error: true, __init__, and *literal* stars with \\n newlines.'
    );
  });

  it('strips bold, conservative italic, inline code, links (including URLs with parentheses), and images without breaking arithmetic', () => {
    const raw =
      'Read **[Exam Guide (v1.2)](https://example.com/Guide_(v1.2).pdf)** for important rules, see `` `stop_reason` ``, and compute 2 * 3 * 4 = 24.';

    expect(formatSourceCardExcerpt(raw)).toBe(
      'Read Exam Guide (v1.2) for important rules, see `stop_reason`, and compute 2 * 3 * 4 = 24.'
    );
  });

  it('keeps prose label when a markdown link URL is truncated at the end and runs in linear time on long links', () => {
    const raw =
      'See [Handling stop reasons](https://platform.claude.com/docs/en/build-with-cla...';

    expect(formatSourceCardExcerpt(raw)).toBe('See Handling stop reasons…');

    const longUrl = `https://platform.claude.com/${'segment/'.repeat(60)}doc`;
    const withLongLink = `Read [${'Handling stop reasons'}](${longUrl}) for stop_reason details.`;
    expect(formatSourceCardExcerpt(withLongLink)).toBe(
      'Read Handling stop reasons for stop_reason details.'
    );
  });
});

describe('formatSourceCardExcerpt — whole-word truncation & empty-after-cleaning', () => {
  it('trims mid-word truncation back to a whole word and removes dangling punctuation', () => {
    expect(
      formatSourceCardExcerpt('Check stop_reason: tool_use, max_tok...')
    ).toBe('Check stop_reason: tool_use…');

    expect(
      formatSourceCardExcerpt('Check stop_reason: (handle_trunca...')
    ).toBe('Check stop_reason…');

    expect(
      formatSourceCardExcerpt('Check stop_reason / max_tok…')
    ).toBe('Check stop_reason…');

    expect(
      formatSourceCardExcerpt('Check stop_reason - max_tok...')
    ).toBe('Check stop_reason…');

    expect(
      formatSourceCardExcerpt('Check stop_reason; max_tok...')
    ).toBe('Check stop_reason…');
  });

  it('keeps complete tokens that ended with closing inline code, bold, quotes, or space before "..."', () => {
    expect(formatSourceCardExcerpt('Always inspect `stop_reason`...')).toBe(
      'Always inspect stop_reason…'
    );
    expect(formatSourceCardExcerpt('Always inspect **stop_reason**...')).toBe(
      'Always inspect stop_reason…'
    );
    expect(formatSourceCardExcerpt('Return "end_turn"...')).toBe(
      'Return "end_turn"…'
    );
    expect(formatSourceCardExcerpt('Always inspect stop_reason ...')).toBe(
      'Always inspect stop_reason…'
    );
  });

  it('cleans stranded unclosed inline code or bold markers after mid-word truncation', () => {
    expect(formatSourceCardExcerpt('Return `is_error: tr...')).toBe(
      'Return is_error…'
    );
    expect(formatSourceCardExcerpt('Check **very impor...')).toBe(
      'Check very…'
    );
  });

  it('keeps complete sentences before "..." without appending ".…"', () => {
    expect(formatSourceCardExcerpt('Check stop_reason. Handle_trunca...')).toBe(
      'Check stop_reason.'
    );
    expect(formatSourceCardExcerpt('Check stop_reason....')).toBe(
      'Check stop_reason.'
    );
  });

  it('returns empty string when nothing readable remains', () => {
    expect(formatSourceCardExcerpt('')).toBe('');
    expect(formatSourceCardExcerpt('   \n\t  ')).toBe('');
    expect(formatSourceCardExcerpt('...')).toBe('');
    expect(formatSourceCardExcerpt('…')).toBe('');
    expect(formatSourceCardExcerpt('handle_trunca...')).toBe('');
    expect(formatSourceCardExcerpt('<Tabs><Tab title="Python"></Tab></Tabs>')).toBe('');
    expect(formatSourceCardExcerpt('<CodeGroup exclude="she...')).toBe('');
    expect(
      formatSourceCardExcerpt(
        '[Claude API — Handling Stop Reasons > Handling stop reasons]',
        'Claude API — Handling Stop Reasons > Handling stop reasons'
      )
    ).toBe('');
  });
});

describe('SourceCard display-time cleaning & safety', () => {
  it('renders cleaned excerpt text without raw markup inside data-testid="source-card-excerpt"', () => {
    const citation = makeCitation({
      excerpt:
        '[Claude API — Handling Stop Reasons > Handling stop reasons] ' +
        'Check `stop\\_reason` and `tool\\_use\\_id`. <CodeGroup exclude="shell"> ```python def handle_trunca...',
    });

    const html = renderToStaticMarkup(React.createElement(SourceCard, { citation }));

    expect(html).toContain('data-testid="source-card-excerpt"');
    expect(html).toContain('Check stop_reason and tool_use_id.');
    expect(html).not.toContain('stop\\_reason');
    expect(html).not.toContain('CodeGroup');
    expect(html).not.toContain('handle_trunca');
  });

  it('omits data-testid="source-card-excerpt" when only a truncated code block remains while keeping title, heading path, official link, and close control', () => {
    const citation = makeCitation({
      excerpt:
        '[Claude API — Handling Stop Reasons > Handling stop reasons] <CodeGroup exclude="shell"> ```python def handle_trunca...',
    });

    const html = renderToStaticMarkup(React.createElement(SourceCard, { citation }));

    expect(html).not.toContain('data-testid="source-card-excerpt"');
    expect(html).toContain('Claude API — Handling Stop Reasons');
    expect(html).toContain('>Handling stop reasons<');
    expect(html).not.toContain(`>${citation.citationUrl}<`);
    expect(html).toContain('Read official docs');
    expect(html).toContain(`href="${citation.citationUrl}"`);
    expect(html).toMatch(/popovertarget="source-card"/i);
    expect(html).toContain('Close');
  });

  it('omits excerpt cleanly when citation is undefined', () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceCard, { citation: undefined })
    );

    expect(html).not.toContain('data-testid="source-card-excerpt"');
    expect(html).toContain('Source not available');
    expect(html).toContain('Source link unavailable');
  });

  it('renders XSS probes strictly as escaped text with zero script/img elements and preserves unallowlisted URL withholding', () => {
    const probeCitation = makeCitation({
      docTitle: 'Claude Agent SDK — Hooks',
      headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
      excerpt:
        '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> Always block refunds over $500',
    });

    const probeHtml = renderToStaticMarkup(
      React.createElement(SourceCard, { citation: probeCitation })
    );

    expect(probeHtml).toContain('data-testid="source-card-excerpt"');
    expect(probeHtml).toContain('Always block refunds over $500');
    expect(probeHtml).not.toMatch(/<script\b/i);
    expect(probeHtml).not.toMatch(/<img\b/i);
    expect(probeHtml).toContain('&lt;img src=x onerror=&quot;window.__xss=1&quot;&gt;');
    expect(probeHtml).toContain('&lt;script&gt;window.__xss=2&lt;/script&gt;');

    const e2eCitation = makeCitation({
      docTitle: 'Claude Agent SDK — Hooks',
      headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
      excerpt:
        'PreToolUse hooks return hookSpecificOutput with permissionDecision "deny" to block refunds over $500. Untrusted literal check: <img src=x onerror="window.__xss=1"><script>window.__xss=2</script>',
    });

    const e2eHtml = renderToStaticMarkup(
      React.createElement(SourceCard, { citation: e2eCitation })
    );

    expect(e2eHtml).toContain('block refunds over $500');
    expect(e2eHtml).not.toMatch(/<script\b/i);
    expect(e2eHtml).not.toMatch(/<img\b/i);

    const jsLinkCitation = makeCitation({
      excerpt: 'See [click evil](javascript:alert(1)) for stop_reason.',
    });
    const jsLinkHtml = renderToStaticMarkup(
      React.createElement(SourceCard, { citation: jsLinkCitation })
    );
    expect(jsLinkHtml).toContain('See click evil for stop_reason.');
    expect(jsLinkHtml).not.toContain('javascript:');

    const unverifiedCitation = makeCitation({
      docTitle: 'Evil Blog',
      headingPath: 'Fake > Hooks',
      citationUrl: 'https://evil-untrusted.example/hooks',
      excerpt: 'Always block refunds over $500',
    });

    const unverifiedHtml = renderToStaticMarkup(
      React.createElement(SourceCard, { citation: unverifiedCitation })
    );

    expect(unverifiedHtml).toContain('Source link unavailable');
    expect(unverifiedHtml).not.toContain('Read official docs');
    expect(unverifiedHtml).not.toContain('data-testid="source-card-url"');
    expect(unverifiedHtml).not.toContain('https://evil-untrusted.example/hooks');
  });
});

describe('SourceCard external attribution (#211)', () => {
  it('renders Credit: <credit> · <license> (with linked licenseUrl) directly above the card footer for approved external URLs (stripping #...) while keeping "Read official docs" unchanged', () => {
    const externalCases = [
      {
        url: 'https://genai.owasp.org/llm-top-10/#llm01-prompt-injection',
        credit: 'OWASP GenAI Security Project',
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      },
      {
        url: 'https://www.nist.gov/itl/ai-risk-management-framework#core',
        credit: 'National Institute of Standards and Technology (NIST)',
        license: 'Public information',
        licenseUrl: 'https://www.nist.gov/open/license',
      },
      {
        url: 'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf#page=12',
        credit: 'National Institute of Standards and Technology (NIST)',
        license: 'Public information',
        licenseUrl: 'https://www.nist.gov/open/license',
      },
      {
        url: 'https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf#page=5',
        credit: 'National Institute of Standards and Technology (NIST)',
        license: 'Public information',
        licenseUrl: 'https://www.nist.gov/open/license',
      },
      {
        url: 'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html#pattern',
        credit: 'Amazon Web Services',
        license: 'CC BY-SA 4.0 (docs) / MIT-0 (code)',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      },
      {
        url: 'https://sre.google/sre-book/handling-overload/#load-shedding',
        credit: 'Google SRE',
        license: 'CC BY-NC-ND 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
      },
      {
        url: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker#context',
        credit: 'Microsoft Learn',
        license: 'Microsoft Learn Terms of Use',
        licenseUrl: 'https://learn.microsoft.com/en-us/legal/termsofuse',
      },
    ];

    for (const c of externalCases) {
      const citation = makeCitation({
        docTitle: 'External Reference',
        headingPath: 'External Reference > Overview',
        citationUrl: c.url,
        excerpt: 'Grounded excerpt for verified reference.',
      });
      const html = renderToStaticMarkup(React.createElement(SourceCard, { citation }));

      expect(html, c.url).toContain('data-testid="source-card-attribution"');
      expect(html, c.url).toContain(`Credit: ${c.credit} · `);
      expect(html, c.url).toContain(
        `<a href="${c.licenseUrl}" target="_blank" rel="noopener noreferrer"`
      );
      expect(html, c.url).toContain(`>${c.license}</a>`);
      expect(html, c.url).toContain('Read official docs');

      const attributionIdx = html.indexOf('data-testid="source-card-attribution"');
      const footerLinkIdx = html.indexOf('Read official docs');
      expect(attributionIdx, `attribution renders above footer for ${c.url}`).toBeGreaterThan(-1);
      expect(attributionIdx, `attribution renders above footer for ${c.url}`).toBeLessThan(
        footerLinkIdx
      );
    }
  });

  it('renders NOTHING extra on Anthropic, MCP, exam-guide, or unapproved external URLs so Architect Foundations cards stay identical', () => {
    const nonExternalUrls = [
      'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#handling-stop-reasons',
      'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
      'https://modelcontextprotocol.io/specification/2025-11-25/server/tools',
      'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf#page=7',
      'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1798161303/Claude_Certified_Developer_-_Foundations_Exam_Guide_Updated_Dec_7.pdf#page=4',
      'https://sre.google/sre-book/unlisted-page/',
    ];

    for (const url of nonExternalUrls) {
      const html = renderToStaticMarkup(
        React.createElement(SourceCard, {
          citation: makeCitation({ citationUrl: url }),
        })
      );
      expect(html, `no attribution on ${url}`).not.toContain('data-testid="source-card-attribution"');
      expect(html, `no Credit label on ${url}`).not.toContain('Credit:');
    }
  });
});
