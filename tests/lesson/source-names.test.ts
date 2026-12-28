import { describe, expect, it } from 'vitest';
import { citedSources } from '@/lib/lesson/cited-sources';
import { sourceName } from '@/lib/lesson/source-names';
import type { CitationRecord } from '@/lib/contracts';

const source = (index: number, extra: Partial<CitationRecord> = {}): CitationRecord =>
  ({ index, docTitle: `Doc ${index}`, headingPath: '', ...extra }) as CitationRecord;

describe('The name of a source (#159)', () => {
  it.each([
    [
      'Claude Code — Connect to MCP Servers',
      'Claude Code — Connect to MCP Servers > MCP installation scopes > Environment variable expansion in `.mcp.json`',
      'MCP installation scopes > Environment variable expansion in .mcp.json',
    ],
    ['Claude API — Handling Stop Reasons', 'Stop reason values > stop\\_sequence', 'Stop reason values > stop_sequence'],
    ['Extend with Skills', 'Troubleshooting > Angle brackets show as `&lt;` and `&gt;`', 'Troubleshooting > Angle brackets show as < and >'],
    ['Resources', 'Common URI Schemes > https\\://', 'Common URI Schemes > https://'],
    ['Hooks', 'Events {#hook-events} > <span id="x">PreToolUse</span>', 'Events > PreToolUse'],
    ['Hooks', 'Check your setup with `/doc', 'Check your setup with /doc'],
    ['Hooks', '**Matchers** > [Exit codes](/en/hooks#exit)', 'Matchers > Exit codes'],
    ['Hooks', 'Tools > Designing Clear Tool Boundaries', 'Tools > Designing Clear Tool Boundaries'],
    ['Exam Guide', 'page-7-task-statement-14-implement-multi-step-w', 'Page 7 task statement 14 implement multi step w'],
    ['Hooks', '', null],
    ['Hooks', 'Hooks', null],
  ])('%s: %s', (docTitle, headingPath, section) => {
    expect(sourceName({ docTitle, headingPath }).section).toBe(section);
  });

  it('names the page in words when only its address is stored', () => {
    expect(sourceName({ docTitle: 'agent-sdk/agent-loop', headingPath: '' }).page).toBe('Agent loop');
    expect(sourceName({ docTitle: 'CLAUDE.md', headingPath: '' }).page).toBe('CLAUDE.md');
  });

  it('gives a short label with the page and the section', () => {
    expect(
      sourceName({ docTitle: 'Claude Code — Hooks', headingPath: 'Events > PreToolUse' }).label
    ).toBe('Claude Code — Hooks: PreToolUse');
  });
});

describe('The sources a reply cites (#159)', () => {
  const sources = [1, 2, 3, 12].map((index) => source(index));

  it('holds only cited sources, lowest number first', () => {
    const replies = ['Hooks run first [12]. Then the tool [2].', 'As before [2].'];
    expect(citedSources(replies, sources).map((c) => c.index)).toEqual([2, 12]);
  });

  it('ignores code and numbers without a source', () => {
    const replies = ['Use `args[1]` here [9].', '```\nlist[3]\n```', 'No mark at all.'];
    expect(citedSources(replies, sources)).toEqual([]);
  });
});
