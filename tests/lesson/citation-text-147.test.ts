import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CitationText } from '@/components/lesson/CitationText';
import type { CitationRecord } from '@/lib/contracts';

const SAMPLE_CITATIONS: CitationRecord[] = [
  {
    index: 1,
    chunkId: 'chunk-1',
    docSlug: 'platform/handle-tool-calls',
    sectionKey: 'platform/handle-tool-calls#errors',
    docTitle: 'Claude API — Handle Tool Calls',
    headingPath: 'Tools > Errors',
    citationUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
    scopeStatus: 'in_scope',
    excerpt: 'Return is_error: true on recoverable tool errors.',
    sourceStage: 'preload',
  },
];

function renderTutor(text: string, compact = true): string {
  return renderToStaticMarkup(
    React.createElement(CitationText, {
      text,
      citations: SAMPLE_CITATIONS,
      onOpenCitation: () => {},
      compact,
    })
  );
}

describe('CitationText tables and numbered lists (#147)', () => {
  describe('Markdown tables', () => {
    it('renders a pipe table inside a scrollable wrapper with bold header cells and inline tokens', () => {
      const md = [
        'Compare the two hook events:',
        '',
        '| Hook | When it runs | Typical use |',
        '| --- | :---: | ---: |',
        '| `PreToolUse` | **Before** the tool runs | Block or allow calls [1] |',
        '| `PostToolUse` | After the tool returns | Clean noisy output |',
      ].join('\n');

      const html = renderTutor(md);
      expect(html).toContain(
        '<div role="region" aria-label="Data table" tabindex="0" class="prose-table-wrap">'
      );
      expect(html).toContain('<table>');
      expect(html).toContain('<thead><tr><th>Hook</th><th>When it runs</th><th>Typical use</th></tr></thead>');
      expect(html).toContain('<tbody>');
      expect(html).toContain('<td><code>PreToolUse</code></td>');
      expect(html).toContain('<td><strong>Before</strong> the tool runs</td>');
      expect(html).toContain('data-citation-index="1"');
      expect(html).toContain('<td><code>PostToolUse</code></td>');
      expect(html).not.toContain('| --- |');
    });

    it('handles pipes inside inline code spans and escaped pipes without splitting cells', () => {
      const md = [
        '| Expression | Meaning |',
        '| --- | --- |',
        '| `a | b` | Union type |',
        '| left \\| right | Literal pipe |',
      ].join('\n');

      const html = renderTutor(md);
      expect(html).toContain('<td><code>a | b</code></td><td>Union type</td>');
      expect(html).toContain('<td>left | right</td><td>Literal pipe</td>');
    });

    it('escapes raw HTML inside table cells and neutralizes markdown links', () => {
      const md = [
        '| Input | Notes |',
        '| --- | --- |',
        '| <script>alert(1)</script> | [click](https://evil.example) |',
      ].join('\n');

      const html = renderTutor(md);
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('<a ');
      expect(html).toContain('click');
    });

    it('hides pipes and dashes during streaming once the second line of the table arrives', () => {
      const partialSnapshots = [
        '| Tool | Purpose |\n|---',
        '| Tool | Purpose |\n|---|---',
        '| Tool | Purpose |\n|---|---|\n',
        '| Tool | Purpose |\n|---|---|\n|',
        '| Tool | Purpose |\n|---|---|\n| `Read`',
        '| Tool | Purpose |\n|---|---|\n| `Read` |',
        '| Tool | Purpose |\n|---|---|\n| `Read` | Reads files',
      ];

      for (const snap of partialSnapshots) {
        const html = renderTutor(snap);
        const visibleText = html.replace(/<[^>]+>/g, '');
        expect(html, `Snapshot should render <table>: ${JSON.stringify(snap)}`).toContain('<table>');
        expect(visibleText, `Snapshot leaked pipe: ${JSON.stringify(snap)}`).not.toContain('|');
        expect(visibleText, `Snapshot leaked dashes: ${JSON.stringify(snap)}`).not.toContain('---');
      }
    });

    it('recognizes a table even without a blank line after a preceding paragraph', () => {
      const md = [
        'Summary:',
        '| Field | Value |',
        '| --- | --- |',
        '| `strict` | `true` |',
      ].join('\n');

      const html = renderTutor(md);
      expect(html).toContain('<p>Summary:</p>');
      expect(html).toContain('<table>');
      expect(html).toContain('<td><code>strict</code></td><td><code>true</code></td>');
    });
  });

  describe('Numbered lists', () => {
    it('preserves an explicit starting number such as 5', () => {
      const md = [
        '5. Check `stop_reason` before leaving the loop.',
        '6. Return a matching `tool_result` block.',
      ].join('\n');

      const html = renderTutor(md);
      expect(html).toContain('<ol start="5">');
      expect(html).toContain('<li>Check <code>stop_reason</code> before leaving the loop.</li>');
      expect(html).toContain('<li>Return a matching <code>tool_result</code> block.</li>');
    });

    it('keeps explicit numbering when code blocks and paragraphs appear between items, keeping code/text as top-level blocks', () => {
      const md = [
        '1. Define the input schema.',
        '',
        '```json',
        '{ "type": "object" }',
        '```',
        '',
        '2. Check the stop reason.',
        '',
        'Remember to inspect `stop_reason` on every turn.',
        '',
        '3. Return the final answer.',
      ].join('\n');

      const html = renderTutor(md);
      // Code and text remain direct sibling blocks (not indented inside <li>)
      expect(html).toContain('</ol><pre><code>{ &quot;type&quot;: &quot;object&quot; }</code></pre><ol start="2">');
      expect(html).toContain('</ol><p>Remember to inspect <code>stop_reason</code> on every turn.</p><ol start="3">');
    });

    it('counts up when the Tutor writes "1." for every item, including across blank lines, code blocks, and continuation paragraphs', () => {
      const mdTight = ['1. Alpha', '1. Beta', '1. Gamma'].join('\n');
      const htmlTight = renderTutor(mdTight);
      expect(htmlTight).toContain('<ol><li>Alpha</li><li>Beta</li><li>Gamma</li></ol>');

      const mdLoose = ['1. Alpha', '', '1. Beta', '', '1. Gamma'].join('\n');
      const htmlLoose = renderTutor(mdLoose);
      expect(htmlLoose).toContain('<ol><li>Alpha</li><li>Beta</li><li>Gamma</li></ol>');

      const mdWithCode = [
        '1. First step.',
        '',
        '```ts',
        'stepOne();',
        '```',
        '',
        '1. Second step.',
        '',
        'A short note between items.',
        '',
        '1. Third step.',
      ].join('\n');
      const htmlWithCode = renderTutor(mdWithCode);
      expect(htmlWithCode).toContain('<ol><li>First step.</li></ol>');
      expect(htmlWithCode).toContain('<ol start="2"><li>Second step.</li></ol>');
      expect(htmlWithCode).toContain('<ol start="3"><li>Third step.</li></ol>');
    });

    it('resets numbering to 1 for a separate new list after a heading, rule, or intro ending in a colon', () => {
      const md = [
        'First checklist:',
        '1. Check inputs',
        '2. Check outputs',
        '',
        'Second checklist:',
        '1. Test timeouts',
        '2. Test retries',
      ].join('\n');

      const html = renderTutor(md);
      expect(html).not.toContain('start="3"');
      expect(html.match(/<ol>/g)?.length).toBe(2);

      const mdRepeatedWithHeading = [
        '1. First item',
        '',
        '### Next section',
        '',
        '1. Fresh first item',
      ].join('\n');
      const htmlHeading = renderTutor(mdRepeatedWithHeading);
      expect(htmlHeading).not.toContain('start="2"');
      expect(htmlHeading.match(/<ol>/g)?.length).toBe(2);
    });

    it('preserves non-sequential explicit jumps using <li value>', () => {
      const md = ['5. Fifth', '8. Eighth'].join('\n');
      const html = renderTutor(md);
      expect(html).toContain('<ol start="5">');
      expect(html).toContain('<li value="8">Eighth</li>');
    });

    it('keeps standard 1. 2. 3. lists byte-identical to standard <ol> markup', () => {
      const md = ['1. One', '2. Two', '3. Three'].join('\n');
      const html = renderTutor(md);
      expect(html).toContain('<ol><li>One</li><li>Two</li><li>Three</li></ol>');
    });
  });
});
