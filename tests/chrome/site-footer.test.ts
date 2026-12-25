import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SiteFooter } from '@/components/chrome/SiteFooter';

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('SiteFooter', () => {
  it('renders the Introclaude brand name, independent-study disclaimer, and support email link with no Introspect text', () => {
    const html = renderToStaticMarkup(React.createElement(SiteFooter));
    const text = stripHtml(html);

    expect(html).toMatch(/^<footer\b[\s\S]*<\/footer>$/);
    expect(text).toContain('Introclaude');
    expect(text).toContain('Independent study course. Not made or endorsed by Anthropic.');
    expect(text).toContain('Write to us at support@introclaude.online');
    expect(html).not.toMatch(/introspect/i);
    expect(text).not.toMatch(/introspect/i);

    const linkMatch = html.match(
      /<a\b[^>]*href="mailto:support@introclaude\.online"[^>]*>([\s\S]*?)<\/a>/
    );
    expect(linkMatch).not.toBeNull();
    expect(stripHtml(linkMatch![1])).toBe('support@introclaude.online');
  });
});
