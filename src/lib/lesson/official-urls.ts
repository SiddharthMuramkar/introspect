export const EXAM_GUIDE_V1_2_PDF_URL =
  'https://cc.sj-cdn.net/instructor/34hhd92iyp94a0gtbr15cy5jk/public/1796944047/Claude+Certified+Architect+-+Foundations+Exam+Guide+%28v1.2%29.pdf' as const;

/**
 * Client- and server-safe strict official CCA-F citation URL allowlist (ADR-0002 & Issue #28).
 * Only HTTPS links to approved official Anthropic, Claude Code/Platform,
 * MCP specification, or Exam Guide v1.2 PDF anchor URLs are allowed.
 */
export function isAllowedOfficialUrl(rawUrl: string | null | undefined): boolean {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return false;
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;

    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;

    if (host === 'code.claude.com') return true;
    if (host === 'platform.claude.com') return true;
    if (host === 'modelcontextprotocol.io') return true;
    if (
      host === 'www.anthropic.com' &&
      (pathname === '/research' || pathname.startsWith('/research/'))
    ) {
      return true;
    }
    if (
      host === 'claude.com' &&
      (pathname === '/resources/articles' || pathname.startsWith('/resources/articles/'))
    ) {
      return true;
    }
    if (
      `${parsed.origin}${parsed.pathname}` === EXAM_GUIDE_V1_2_PDF_URL &&
      parsed.search === '' &&
      (parsed.hash === '' || /^#page=\d+$/.test(parsed.hash))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
