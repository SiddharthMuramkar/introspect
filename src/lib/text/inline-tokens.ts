/**
 * Shared inline markdown & prose tokenizer used across CitationText, PlainMarkdown,
 * and widget InlineText so all surfaces follow one tested, XSS-safe parsing engine.
 *
 * Guarantees:
 * - Backtick code spans (`...`) are matched atomically first, so quotes, asterisks,
 *   brackets, and links inside code spans (e.g., `stop_reason: "tool_use"`) are never split.
 * - Un-backticked globs, math, and wildcard tokens (**\/*, db/migrations/**\/*.sql,
 *   services\/*\/routes/*.ts, 2 * 3 * 4, Bash(*), ".*") are preserved verbatim.
 * - Markdown links are either neutralized to plain text or strictly allowlisted to
 *   safe `http:` / `https:` URLs (never `javascript:`, `data:`, `vbscript:`, etc.).
 */

export type InlineQuoteMode = 'prose' | 'multiword_prose' | 'none';

export type InlineLinkMode = 'http' | 'neutralize' | 'none';

export type InlineToken =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'bold'; children: InlineToken[] }
  | { kind: 'italic'; children: InlineToken[] }
  | { kind: 'quote'; children: InlineToken[] }
  | { kind: 'link'; href: string; children: InlineToken[] }
  | {
      kind: 'citation';
      index: number;
      raw: string;
      /** Which mark of the reply it is (`markKey`), where the caller needs that. */
      mark?: string;
    };

export interface TokenizeInlineOptions {
  /**
   * Controls balanced double-quoted `"..."` prose spans:
   * - `'prose'`: wraps quotes containing >= 1 ASCII letter and inner length 2..72.
   * - `'multiword_prose'`: wraps quotes containing >= 1 ASCII letter, internal whitespace, and inner length 2..72.
   * - `'none'`: leaves all double quotes as literal text.
   */
  quoteMode?: InlineQuoteMode;
  /**
   * Controls `[label](url)` markdown links:
   * - `'http'`: emits `link` tokens only for valid `https://` / `http://` URLs (optionally checked by `isAllowedUrl`),
   *   neutralizing unsafe/disallowed URL schemes (`javascript:`, `data:`, etc.) to plain label text.
   * - `'neutralize'`: strips actual URL links (`http://`, `https://`, `mailto:`, `/`, `#`, dangerous schemes)
   *   down to tokenized label text (zero clickable anchors), leaving non-link bracket expressions like
   *   `[1](note)` or `[a](b)` untouched.
   * - `'none'`: leaves `[label](url)` untouched as literal text.
   */
  linkMode?: InlineLinkMode;
  /** Optional extra URL allowlist predicate applied when `linkMode === 'http'`. */
  isAllowedUrl?: (url: string) => boolean;
  /** When true, recognizes `[1]`..`[999]` citation handles. Defaults to false. */
  citations?: boolean;
}

const MAX_PROSE_QUOTE_CHARS = 72;
const MAX_URI_SCHEME_CHARS = 32;

// Atomic inline code span (always highest precedence)
const RE_CODE = /`[^`]+`/;
// Bounded ***bold italic*** before **bold**
const RE_BOLD_ITALIC =
  /(?<![/*A-Za-z0-9])\*\*\*(?:`[^`]+`|[^\s*/`)\]}])(?:(?:`[^`]+`|[^*\n`])*?(?:`[^`]+`|[^\s*/`]))?\*\*\*(?![/*A-Za-z0-9])/;
// Bounded **bold** that may wrap inline code spans and nested *italic* while protecting globs/wildcards
const RE_BOLD =
  /(?<![/*A-Za-z0-9])\*\*(?:`[^`]+`|[^\s*/`)\]}])(?:(?:`[^`]+`|(?!\*\*)\*|[^*\n`])*?(?:`[^`]+`|[^\s*/`]|(?<=[^\s*/])\*(?=\*\*(?![/*A-Za-z0-9]))))?\*\*(?![/*A-Za-z0-9])/;
// Bounded *italic* that may wrap inline code spans or opening-quoted spans while protecting globs/math/wildcards
const RE_ITALIC =
  /(?<![/*A-Za-z0-9.])\*(?:`[^`]+`|["'](?=[A-Za-z0-9`(\[{])|[^\s*/`)\]}.,;:"'!?])(?:(?:`[^`]+`|[^*\n`])*?(?:`[^`]+`|[^\s*/`(\[{]))?\*(?![/*A-Za-z0-9])/;
// Balanced prose double-quoted span that may wrap inline code spans without splitting quotes inside backticks
const RE_QUOTE = /(?<![A-Za-z0-9_\\])"(?:`[^`]+`|[^"\n`])+"(?![A-Za-z0-9_])/;
// Inline numeric citation handle `[1]`..`[999]`
const RE_CITATION = /\[(?<citNum>\d{1,3})\]/;

const RE_KNOWN_URL_SCHEME =
  /^(?:https?:\/\/|ftps?:\/\/|mailto:|tel:|javascript:|data:|vbscript:|file:|blob:)/i;

const PATTERN_CACHE = new Map<string, string>();

function getTokenPattern(includeQuotes: boolean, includeCitations: boolean): string {
  const key = `${includeQuotes ? 1 : 0}${includeCitations ? 1 : 0}`;
  const cached = PATTERN_CACHE.get(key);
  if (cached) return cached;

  const branches: string[] = [
    RE_CODE.source,
    RE_BOLD_ITALIC.source,
    RE_BOLD.source,
    RE_ITALIC.source,
  ];
  if (includeQuotes) branches.push(RE_QUOTE.source);
  if (includeCitations) branches.push(RE_CITATION.source);

  const pattern = branches.join('|');
  PATTERN_CACHE.set(key, pattern);
  return pattern;
}

/**
 * Returns a normalized safe `http:` or `https:` URL string, or `null` for any
 * invalid, whitespace-containing, non-HTTP(S), or disallowed URL.
 */
export function getSafeHttpUrl(
  rawUrl: string,
  isAllowedUrl?: (url: string) => boolean
): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (isAllowedUrl && !isAllowedUrl(parsed.href)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function isInlineWhitespace(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 13 ||
    code === 11 ||
    code === 12 ||
    code === 160
  );
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isSchemeContinuationChar(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === 43 /* + */ ||
    code === 45 /* - */ ||
    code === 46 /* . */
  );
}

/**
 * Checks in O(1) time (given the precomputed `hasInternalWhitespace` flag) whether
 * `text[urlStart..trimmedEnd)` looks like a real URL, path, fragment, or URI scheme
 * (e.g. `https://`, `http://`, `mailto:`, `/`, `#`, `//`, `javascript:`, `data:`),
 * rather than prose/identifier parentheticals such as `(b)` or `(note: see below)`.
 */
function sliceLooksLikeUrlOrScheme(
  text: string,
  urlStart: number,
  trimmedEnd: number,
  hasInternalWhitespace: boolean
): boolean {
  if (urlStart >= trimmedEnd) return false;
  const first = text.charCodeAt(urlStart);

  // Relative path (`/`, `/docs/...`), protocol-relative (`//host/...`), or fragment (`#id`)
  if (first === 47 /* / */ || first === 35 /* # */) {
    return !hasInternalWhitespace;
  }

  if (!isAsciiLetter(first)) return false;

  const scanLimit = Math.min(trimmedEnd, urlStart + MAX_URI_SCHEME_CHARS);
  let p = urlStart + 1;
  while (p < scanLimit && isSchemeContinuationChar(text.charCodeAt(p))) {
    p += 1;
  }
  if (p >= trimmedEnd || text.charCodeAt(p) !== 58 /* : */) {
    return false;
  }

  if (!hasInternalWhitespace) {
    return true;
  }
  // When whitespace appears inside parens (e.g. `javascript: alert(1)` or `data:text/html, <b>`),
  // only match known URL/dangerous schemes so prose like `[1](note: see below)` stays untouched.
  const schemePrefix = text.slice(urlStart, Math.min(trimmedEnd, p + 3));
  return RE_KNOWN_URL_SCHEME.test(schemePrefix);
}

interface ParsedMarkdownLink {
  start: number;
  end: number;
  label: string;
  rawUrl: string;
}

/**
 * Strictly linear O(N) markdown link scanner for `[label](url)` spans.
 * - Skips atomic backtick code spans (`...`) outside links while permitting them inside labels.
 * - Disallows un-backticked nested `[` and newlines inside links, eliminating ReDoS/quadratic
 *   backtracking on adversarial inputs like `'['.repeat(2000)` or `'[a]('.repeat(2000)`.
 * - Emits only spans whose target passes `sliceLooksLikeUrlOrScheme`, leaving citations like
 *   `[1](note)` and bracket expressions like `[a](b)` untouched.
 */
function findMarkdownLinks(text: string): ParsedMarkdownLink[] {
  const links: ParsedMarkdownLink[] = [];
  const len = text.length;
  let i = 0;

  // Monotonic lookahead pointers keep every scan O(N) worst-case across the full string.
  let nextNewline = -1;
  let nextCloseParen = -1;
  let nextOpenParen = -1;
  let nextWhitespace = -1;
  let cachedParenPos = -1;
  let cachedParenTrimmedEnd = -1;
  let unbalancedParenLineEnd = -1;
  let noMoreBackticks = false;

  while (i < len) {
    const ch = text.charCodeAt(i);

    // Skip atomic backtick code spans outside links
    if (ch === 96 /* ` */) {
      if (!noMoreBackticks) {
        const closeTick = text.indexOf('`', i + 1);
        if (closeTick === -1) {
          noMoreBackticks = true;
        } else if (closeTick > i + 1) {
          i = closeTick + 1;
          continue;
        }
      }
      i += 1;
      continue;
    }

    if (ch !== 91 /* [ */) {
      i += 1;
      continue;
    }

    // Scan link label up to matching `]` on the same line
    let j = i + 1;
    let foundCloseBracket = -1;
    while (j < len) {
      const c = text.charCodeAt(j);
      if (c === 10 /* \n */ || c === 91 /* [ */) {
        break;
      }
      if (c === 96 /* ` */) {
        if (noMoreBackticks) break;
        const closeTick = text.indexOf('`', j + 1);
        if (closeTick === -1) {
          noMoreBackticks = true;
          break;
        }
        if (closeTick === j + 1) {
          break;
        }
        if (nextNewline < j) {
          const nl = text.indexOf('\n', j);
          nextNewline = nl === -1 ? len : nl;
        }
        if (closeTick > nextNewline) {
          // Multi-line code span belongs to RE_CODE; skip past it
          j = closeTick;
          break;
        }
        j = closeTick + 1;
        continue;
      }
      if (c === 93 /* ] */) {
        foundCloseBracket = j;
        break;
      }
      j += 1;
    }

    if (foundCloseBracket === -1) {
      if (j < len && text.charCodeAt(j) === 91 /* [ */) {
        i = j;
      } else {
        i = j + 1;
      }
      continue;
    }

    const labelStart = i + 1;
    const labelEnd = foundCloseBracket;
    const urlOpenPos = foundCloseBracket + 1;
    if (
      labelEnd <= labelStart ||
      urlOpenPos >= len ||
      text.charCodeAt(urlOpenPos) !== 40 /* ( */
    ) {
      i = foundCloseBracket + 1;
      continue;
    }

    // Locate next `\n` and `)` monotonically in amortized O(1)
    if (nextNewline < urlOpenPos) {
      const nl = text.indexOf('\n', urlOpenPos);
      nextNewline = nl === -1 ? len : nl;
    }
    if (nextCloseParen <= urlOpenPos) {
      const cp = text.indexOf(')', urlOpenPos + 1);
      nextCloseParen = cp === -1 ? len : cp;
    }

    if (nextCloseParen >= nextNewline) {
      // No `)` left on this line — no later `[...](` on this line can close either
      i = nextNewline + 1;
      continue;
    }

    const foundCloseParen = nextCloseParen;

    // Trim leading inline whitespace inside `(...)`
    let urlStart = urlOpenPos + 1;
    while (urlStart < foundCloseParen && isInlineWhitespace(text.charCodeAt(urlStart))) {
      urlStart += 1;
    }

    // Cache trailing-whitespace trim per distinct `foundCloseParen` for amortized O(1)
    if (cachedParenPos !== foundCloseParen) {
      let end = foundCloseParen;
      while (end > urlOpenPos + 1 && isInlineWhitespace(text.charCodeAt(end - 1))) {
        end -= 1;
      }
      cachedParenPos = foundCloseParen;
      cachedParenTrimmedEnd = end;
    }
    const trimmedEnd = cachedParenTrimmedEnd;

    if (urlStart >= trimmedEnd) {
      i = urlOpenPos + 1;
      continue;
    }

    // Advance monotonic inline-whitespace pointer to test for internal whitespace in O(1)
    if (nextWhitespace < urlStart) {
      let w = urlStart;
      while (w < len && !isInlineWhitespace(text.charCodeAt(w))) {
        w += 1;
      }
      nextWhitespace = w;
    }
    const hasInternalWhitespace = nextWhitespace < trimmedEnd;

    if (sliceLooksLikeUrlOrScheme(text, urlStart, trimmedEnd, hasInternalWhitespace)) {
      let finalCloseParen = foundCloseParen;
      let finalTrimmedEnd = trimmedEnd;

      // Support single-line balanced parentheses inside URLs (e.g. `javascript:alert(1)`
      // or Wikipedia URLs like `Foo_(bar)`), while guaranteeing O(N) worst-case time.
      if (nextOpenParen < urlStart) {
        const op = text.indexOf('(', urlStart);
        nextOpenParen = op === -1 ? len : op;
      }
      if (nextOpenParen < foundCloseParen && nextNewline !== unbalancedParenLineEnd) {
        let depth = 1;
        let k = urlStart;
        let balancedClose = -1;
        while (k < nextNewline) {
          const kc = text.charCodeAt(k);
          if (kc === 40 /* ( */) {
            depth += 1;
          } else if (kc === 41 /* ) */) {
            depth -= 1;
            if (depth === 0) {
              balancedClose = k;
              break;
            }
          }
          k += 1;
        }
        if (balancedClose !== -1) {
          finalCloseParen = balancedClose;
          let end = finalCloseParen;
          while (end > urlStart && isInlineWhitespace(text.charCodeAt(end - 1))) {
            end -= 1;
          }
          finalTrimmedEnd = end;
        } else {
          unbalancedParenLineEnd = nextNewline;
        }
      }

      links.push({
        start: i,
        end: finalCloseParen + 1,
        label: text.slice(labelStart, labelEnd),
        rawUrl: text.slice(urlStart, finalTrimmedEnd),
      });
      i = finalCloseParen + 1;
      continue;
    }

    // Non-URL bracket expression like `[1](note)` or `[a](b)` — preserve verbatim,
    // advancing past `(` so any real link nested inside parens is still scanned.
    i = urlOpenPos + 1;
  }

  return links;
}

function shouldHighlightQuote(inner: string, quoteMode: InlineQuoteMode): boolean {
  if (quoteMode === 'none') return false;
  const trimmed = inner.trim();
  if (trimmed.length < 2 || inner.length > MAX_PROSE_QUOTE_CHARS) return false;
  if (!/[A-Za-z]/.test(trimmed)) return false;
  if (quoteMode === 'multiword_prose') {
    return /\s/.test(trimmed);
  }
  return true;
}

function pushText(tokens: InlineToken[], value: string): void {
  if (!value) return;
  const prev = tokens[tokens.length - 1];
  if (prev && prev.kind === 'text') {
    prev.value += value;
  } else {
    tokens.push({ kind: 'text', value });
  }
}

function appendTokens(target: InlineToken[], children: InlineToken[]): void {
  for (const child of children) {
    if (child.kind === 'text') {
      pushText(target, child.value);
    } else {
      target.push(child);
    }
  }
}

function tokenizeInternal(
  text: string,
  opts: Required<Pick<TokenizeInlineOptions, 'quoteMode' | 'linkMode' | 'citations'>> & {
    isAllowedUrl?: (url: string) => boolean;
  },
  inQuote: boolean,
  inLink: boolean
): InlineToken[] {
  if (!text) return [];

  const includeLinks = !inLink && opts.linkMode !== 'none';
  const includeQuotes = !inQuote && opts.quoteMode !== 'none';
  const links = includeLinks ? findMarkdownLinks(text) : [];
  let linkIdx = 0;

  const regex = new RegExp(getTokenPattern(includeQuotes, opts.citations), 'g');
  let regexMatch: RegExpExecArray | null = regex.exec(text);

  const tokens: InlineToken[] = [];
  let lastIdx = 0;

  while (true) {
    while (linkIdx < links.length && links[linkIdx].start < lastIdx) {
      linkIdx += 1;
    }
    const nextLink = linkIdx < links.length ? links[linkIdx] : null;

    if (regexMatch && regexMatch.index < lastIdx) {
      regex.lastIndex = lastIdx;
      regexMatch = regex.exec(text);
    }

    if (!nextLink && !regexMatch) break;

    // On tie at the same `[` start index (e.g. `[1](https://...)` vs citation `[1]`), link wins.
    if (nextLink && (!regexMatch || nextLink.start <= regexMatch.index)) {
      if (nextLink.start > lastIdx) {
        pushText(tokens, text.slice(lastIdx, nextLink.start));
      }

      if (opts.linkMode === 'neutralize') {
        appendTokens(tokens, tokenizeInternal(nextLink.label, opts, inQuote, true));
      } else if (opts.linkMode === 'http') {
        const safeHref = getSafeHttpUrl(nextLink.rawUrl, opts.isAllowedUrl);
        if (safeHref) {
          tokens.push({
            kind: 'link',
            href: safeHref,
            children: tokenizeInternal(nextLink.label, opts, inQuote, true),
          });
        } else {
          appendTokens(tokens, tokenizeInternal(nextLink.label, opts, inQuote, true));
        }
      }

      lastIdx = nextLink.end;
      linkIdx += 1;
      continue;
    }

    const match = regexMatch!;
    if (match.index > lastIdx) {
      pushText(tokens, text.slice(lastIdx, match.index));
    }

    const token = match[0];
    const groups = match.groups;

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      tokens.push({ kind: 'code', value: token.slice(1, -1) });
    } else if (token.startsWith('***') && token.endsWith('***') && token.length >= 7) {
      tokens.push({
        kind: 'bold',
        children: [
          {
            kind: 'italic',
            children: tokenizeInternal(token.slice(3, -3), opts, inQuote, inLink),
          },
        ],
      });
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 5) {
      tokens.push({
        kind: 'bold',
        children: tokenizeInternal(token.slice(2, -2), opts, inQuote, inLink),
      });
    } else if (
      token.startsWith('*') &&
      token.endsWith('*') &&
      !token.startsWith('**') &&
      token.length >= 3
    ) {
      tokens.push({
        kind: 'italic',
        children: tokenizeInternal(token.slice(1, -1), opts, inQuote, inLink),
      });
    } else if (!inQuote && token.startsWith('"') && token.endsWith('"') && token.length >= 3) {
      const inner = token.slice(1, -1);
      if (shouldHighlightQuote(inner, opts.quoteMode)) {
        tokens.push({
          kind: 'quote',
          children: tokenizeInternal(inner, opts, true, inLink),
        });
      } else {
        pushText(tokens, '"');
        appendTokens(tokens, tokenizeInternal(inner, opts, true, inLink));
        pushText(tokens, '"');
      }
    } else if (groups?.citNum !== undefined) {
      tokens.push({
        kind: 'citation',
        index: Number(groups.citNum),
        raw: token,
      });
    } else {
      pushText(tokens, token);
    }

    lastIdx = match.index + token.length;
    regexMatch = regex.exec(text);
  }

  if (lastIdx < text.length) {
    pushText(tokens, text.slice(lastIdx));
  }

  return tokens;
}

export function tokenizeInline(text: string, options: TokenizeInlineOptions = {}): InlineToken[] {
  return tokenizeInternal(
    text,
    {
      quoteMode: options.quoteMode ?? 'none',
      linkMode: options.linkMode ?? 'none',
      citations: options.citations ?? false,
      isAllowedUrl: options.isAllowedUrl,
    },
    false,
    false
  );
}
