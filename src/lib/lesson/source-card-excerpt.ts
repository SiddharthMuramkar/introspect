/**
 * Display-time cleaner for `SourceCard` citation excerpts (Issue #94).
 *
 * Cleans markdown / MDX presentation noise ONLY at render time without mutating
 * stored DB excerpts or Tutor retrieval/prompt text. Output is always plain
 * untrusted text rendered via React children (never `dangerouslySetInnerHTML`).
 */

const MARKDOWN_ESCAPE_RE = /\\([\\`*_{}[\]()#+\-.!|<>])/g;
const READABLE_CHAR_RE = /[\p{L}\p{N}]/u;
const WORD_OR_ESCAPE_END_RE = /[\p{L}\p{N}_\\]$/u;
const CLOSING_PUNCT_RE = /[.,;:!?)\]\}'"\u201d\u2019]/;
const OPENING_PUNCT_RE = /[\(\[\{'"\u201c\u2018]/;
const DANGLING_TRAILING_PUNCT_RE = /[\s,;:\(\[\-\/–—]+$/;
const SENTENCE_END_RE = /[.!?…]["')\]\u201d\u2019]*$/;

function isEscaped(input: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && input[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function needsSeparatorSpace(prevChar: string | undefined, nextChar: string | undefined): boolean {
  if (!prevChar || !nextChar) return false;
  if (/\s/.test(prevChar) || /\s/.test(nextChar)) return false;
  if (OPENING_PUNCT_RE.test(prevChar)) return false;
  if (CLOSING_PUNCT_RE.test(nextChar)) return false;
  return true;
}

interface StripBlockResult {
  text: string;
  strippedUnclosed: boolean;
  strippedAtEnd: boolean;
}

/**
 * Strips fenced code blocks (`` ```...``` `` and `~~~...~~~`, length >= 3),
 * including collapsed single-line fences produced by `makeSafeExcerpt` and
 * unclosed trailing fences cut off before their closing delimiter.
 */
function stripFencedCodeBlocks(input: string): StripBlockResult {
  let out = '';
  let i = 0;
  let strippedUnclosed = false;
  let strippedAtEnd = false;

  while (i < input.length) {
    const ch = input[i];
    if ((ch === '`' || ch === '~') && !isEscaped(input, i)) {
      let openEnd = i;
      while (openEnd < input.length && input[openEnd] === ch) {
        openEnd += 1;
      }
      const openLen = openEnd - i;
      if (openLen >= 3) {
        let search = openEnd;
        let closeEnd = -1;
        while (search < input.length) {
          if (input[search] === ch && !isEscaped(input, search)) {
            let runEnd = search;
            while (runEnd < input.length && input[runEnd] === ch) {
              runEnd += 1;
            }
            if (runEnd - search >= openLen) {
              closeEnd = runEnd;
              break;
            }
            search = runEnd;
            continue;
          }
          search += 1;
        }

        if (closeEnd === -1) {
          strippedUnclosed = true;
          strippedAtEnd = true;
          break;
        }

        if (input.slice(closeEnd).trim().length === 0) {
          strippedAtEnd = true;
        }
        if (needsSeparatorSpace(out[out.length - 1], input[closeEnd])) {
          out += ' ';
        }
        i = closeEnd;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return { text: out, strippedUnclosed, strippedAtEnd };
}

/**
 * Strips MDX/JSX block comments and PascalCase MDX/JSX component tags
 * (opening, closing, self-closing, nested, dotted member components, quoted/brace
 * attributes containing `>`, and truncated unclosed tags at the end of the string).
 *
 * Lowercase HTML tags (`<img>`, `<script>`, etc.) are intentionally untouched so
 * React text escaping neutralizes them verbatim without swallowing prose.
 */
function stripPascalCaseMdxTags(input: string): StripBlockResult {
  let out = '';
  let i = 0;
  let strippedUnclosed = false;
  let strippedAtEnd = false;

  while (i < input.length) {
    // MDX/JSX comment: {/* ... */} (or unclosed trailing {/* ...)
    if (
      input[i] === '{' &&
      input[i + 1] === '/' &&
      input[i + 2] === '*' &&
      !isEscaped(input, i)
    ) {
      const closeIdx = input.indexOf('*/}', i + 3);
      if (closeIdx === -1) {
        strippedUnclosed = true;
        strippedAtEnd = true;
        break;
      }
      const end = closeIdx + 3;
      if (input.slice(end).trim().length === 0) {
        strippedAtEnd = true;
      }
      if (needsSeparatorSpace(out[out.length - 1], input[end])) {
        out += ' ';
      }
      i = end;
      continue;
    }

    if (input[i] === '<' && !isEscaped(input, i)) {
      const isClosing = input[i + 1] === '/';
      const nameStart = isClosing ? i + 2 : i + 1;
      const firstChar = input[nameStart];

      if (firstChar && firstChar >= 'A' && firstChar <= 'Z') {
        let nameEnd = nameStart + 1;
        while (nameEnd < input.length && /[A-Za-z0-9]/.test(input[nameEnd])) {
          nameEnd += 1;
        }
        // Support dotted PascalCase components such as <Tabs.Item>
        while (
          nameEnd + 1 < input.length &&
          input[nameEnd] === '.' &&
          input[nameEnd + 1] >= 'A' &&
          input[nameEnd + 1] <= 'Z'
        ) {
          nameEnd += 2;
          while (nameEnd < input.length && /[A-Za-z0-9]/.test(input[nameEnd])) {
            nameEnd += 1;
          }
        }

        const tagName = input.slice(nameStart, nameEnd);
        const afterName = input[nameEnd];
        const remainingTail = input.slice(nameEnd);
        const isTruncatedTail = remainingTail.length === 0 || /^(?:\.\.\.|…)$/.test(remainingTail);
        const validBoundary =
          isTruncatedTail ||
          afterName === '>' ||
          afterName === '/' ||
          (afterName !== undefined && /\s/.test(afterName));

        if (validBoundary) {
          if (isClosing) {
            let pos = nameEnd;
            while (pos < input.length && /\s/.test(input[pos])) {
              pos += 1;
            }
            if (pos < input.length && input[pos] === '>') {
              const end = pos + 1;
              if (input.slice(end).trim().length === 0) {
                strippedAtEnd = true;
              }
              if (needsSeparatorSpace(out[out.length - 1], input[end])) {
                out += ' ';
              }
              i = end;
              continue;
            }
            if (pos === input.length || /^(?:\.\.\.|…)$/.test(input.slice(pos))) {
              strippedUnclosed = true;
              strippedAtEnd = true;
              break;
            }
          } else {
            const attachedToWord = i > 0 && /[A-Za-z0-9_]/.test(input[i - 1]);
            if (isTruncatedTail) {
              if (!(tagName.length === 1 && attachedToWord)) {
                strippedUnclosed = true;
                strippedAtEnd = true;
                break;
              }
            } else {
              let j = nameEnd;
              let quote: '"' | "'" | null = null;
              let braceDepth = 0;
              let braceQuote: '"' | "'" | '`' | null = null;
              let sawJsxAttrSyntax = false;
              let foundClose = -1;
              let aborted = false;

              while (j < input.length) {
                const c = input[j];
                if (braceDepth > 0) {
                  if (braceQuote) {
                    if (c === '\\' && j + 1 < input.length) {
                      j += 2;
                      continue;
                    }
                    if (c === braceQuote) {
                      braceQuote = null;
                    }
                  } else if (c === '"' || c === "'" || c === '`') {
                    braceQuote = c;
                  } else if (c === '{') {
                    braceDepth += 1;
                  } else if (c === '}') {
                    braceDepth -= 1;
                  }
                  j += 1;
                  continue;
                }

                if (quote) {
                  if (c === '\\' && j + 1 < input.length) {
                    j += 2;
                    continue;
                  }
                  if (c === quote) {
                    quote = null;
                  }
                  j += 1;
                  continue;
                }

                if (c === '"' || c === "'") {
                  quote = c;
                  sawJsxAttrSyntax = true;
                  j += 1;
                  continue;
                }
                if (c === '{') {
                  braceDepth = 1;
                  sawJsxAttrSyntax = true;
                  j += 1;
                  continue;
                }
                if (c === '=' || c === '/') {
                  sawJsxAttrSyntax = true;
                }
                if (c === '>') {
                  foundClose = j + 1;
                  break;
                }
                if (c === '<') {
                  aborted = true;
                  break;
                }
                j += 1;
              }

              if (foundClose !== -1) {
                if (input.slice(foundClose).trim().length === 0) {
                  strippedAtEnd = true;
                }
                if (needsSeparatorSpace(out[out.length - 1], input[foundClose])) {
                  out += ' ';
                }
                i = foundClose;
                continue;
              }

              if (!aborted && !(tagName.length === 1 && attachedToWord && !sawJsxAttrSyntax)) {
                strippedUnclosed = true;
                strippedAtEnd = true;
                break;
              }
            }
          }
        }
      }
    }

    out += input[i];
    i += 1;
  }

  return { text: out, strippedUnclosed, strippedAtEnd };
}

interface TruncationInfo {
  text: string;
  wasTruncated: boolean;
  cutMidWord: boolean;
}

/**
 * Linear-time detector for a markdown link/image whose URL was cut off before
 * its closing `)`, e.g. `See [Handling stop reasons](https://platform.claude...`.
 */
function extractTruncatedLinkTail(trimmedEnd: string): TruncationInfo | null {
  const splitIdx = trimmedEnd.lastIndexOf('](');
  if (splitIdx <= 0) return null;

  let parenDepth = 1;
  let inTitleQuote = false;
  for (let j = splitIdx + 2; j < trimmedEnd.length; j += 1) {
    const ch = trimmedEnd[j];
    if (inTitleQuote) {
      if (ch === '\\' && j + 1 < trimmedEnd.length) {
        j += 1;
        continue;
      }
      if (ch === '"') inTitleQuote = false;
      continue;
    }
    if (ch === '"') {
      inTitleQuote = true;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        return null; // Link is properly closed, not truncated mid-URL
      }
    }
  }

  const openBracket = trimmedEnd.lastIndexOf('[', splitIdx - 1);
  if (openBracket === -1) return null;
  if (trimmedEnd.slice(openBracket + 1, splitIdx).includes(']')) return null;
  if (isEscaped(trimmedEnd, openBracket)) return null;

  const label = trimmedEnd.slice(openBracket + 1, splitIdx);
  if (!label) return null;

  const start =
    openBracket > 0 && trimmedEnd[openBracket - 1] === '!' && !isEscaped(trimmedEnd, openBracket - 1)
      ? openBracket - 1
      : openBracket;

  return {
    text: `${trimmedEnd.slice(0, start)}${label}`,
    wasTruncated: true,
    cutMidWord: false,
  };
}

/**
 * Inspects trailing truncation markers (`...`, `…`, or a truncated markdown link
 * whose URL was cut off before `)`) BEFORE inline markdown delimiters are removed,
 * so closed delimiters like `` `stop_reason`... `` or `**bold**...` are recognized
 * as complete tokens while mid-word cuts like `handle_trunca...` are flagged.
 */
function detectAndStripTrailingEllipsis(
  input: string,
  alreadyTruncated: boolean
): TruncationInfo {
  const trimmedEnd = input.trimEnd();

  const truncatedLink = extractTruncatedLinkTail(trimmedEnd);
  if (truncatedLink) {
    return truncatedLink;
  }

  const ellipsisMatch = /(?:\.{3}|…)$/.exec(trimmedEnd);
  if (!ellipsisMatch) {
    return {
      text: trimmedEnd,
      wasTruncated: alreadyTruncated,
      cutMidWord: false,
    };
  }

  const before = trimmedEnd.slice(0, ellipsisMatch.index);
  const lastChar = before.slice(-1);

  let cutMidWord = false;
  if (WORD_OR_ESCAPE_END_RE.test(lastChar)) {
    cutMidWord = true;
  } else if (lastChar === "'") {
    const lastToken = before.slice(before.lastIndexOf(' ') + 1);
    const hasEarlierApostrophe = lastToken.indexOf("'") < lastToken.length - 1;
    if (!lastToken.startsWith("'") && !hasEarlierApostrophe && /[\p{L}]'$/u.test(lastToken)) {
      cutMidWord = true;
    }
  }

  return {
    text: before,
    wasTruncated: true,
    cutMidWord,
  };
}

/**
 * Linear-time markdown link/image unwrapper (`[label](url)` -> `label`,
 * `![alt](url)` -> `alt`). Supports balanced parentheses in URLs and optional
 * quoted titles without regex backtracking.
 */
function unwrapMarkdownLinksOnce(input: string): string {
  let out = '';
  let i = 0;

  while (i < input.length) {
    const isImage = input[i] === '!' && input[i + 1] === '[' && !isEscaped(input, i);
    const isLink = input[i] === '[' && !isEscaped(input, i);

    if (isImage || isLink) {
      const openBracket = isImage ? i + 1 : i;
      let closeBracket = -1;
      for (let k = openBracket + 1; k < input.length; k += 1) {
        if (input[k] === '[' && !isEscaped(input, k)) {
          break;
        }
        if (input[k] === ']' && !isEscaped(input, k)) {
          closeBracket = k;
          break;
        }
      }

      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        let j = closeBracket + 2;
        let parenDepth = 1;
        let inTitleQuote = false;
        let valid = true;
        let closeParen = -1;

        while (j < input.length) {
          const ch = input[j];
          if (inTitleQuote) {
            if (ch === '\\' && j + 1 < input.length) {
              j += 2;
              continue;
            }
            if (ch === '"') inTitleQuote = false;
            j += 1;
            continue;
          }
          if (ch === '(') {
            parenDepth += 1;
          } else if (ch === ')') {
            parenDepth -= 1;
            if (parenDepth === 0) {
              closeParen = j;
              break;
            }
          } else if (/\s/.test(ch)) {
            let wsEnd = j + 1;
            while (wsEnd < input.length && /\s/.test(input[wsEnd])) {
              wsEnd += 1;
            }
            if (input[wsEnd] === '"') {
              inTitleQuote = true;
              j = wsEnd + 1;
              continue;
            }
            if (input[wsEnd] === ')') {
              j = wsEnd;
              continue;
            }
            valid = false;
            break;
          }
          j += 1;
        }

        if (valid && closeParen !== -1 && closeParen > closeBracket + 2) {
          out += input.slice(openBracket + 1, closeBracket);
          i = closeParen + 1;
          continue;
        }
      }
    }

    out += input[i];
    i += 1;
  }

  return out;
}

/**
 * Strips harmless inline markdown wrappers (`[label](url)`, `![alt](url)`,
 * `` `code` ``, `` ``code`` ``, `**bold**`, `*italic*`) while preserving
 * underscores inside identifiers (`stop_reason`, `tool_use_id`, `__init__`)
 * and respecting backslash-escaped delimiters (`\*literal\*`).
 */
function stripInlineMarkdown(input: string): string {
  let text = input;
  // Two passes handle nested image-inside-link patterns like [![alt](img)](url).
  for (let pass = 0; pass < 2; pass += 1) {
    const next = unwrapMarkdownLinksOnce(text);
    if (next === text) break;
    text = next;
  }
  // Combined single-pass double-backtick & single-backtick inline code (linear time)
  text = text.replace(
    /(?<!\\)(?:(?<!`)``(?!`)([^`\n]*(?:`(?!`)[^`\n]*)*)(?<!`)``(?!`)|(?<!`)`(?!`)([^`\n]+?)(?<!\\)`(?!`))/g,
    (_match, doubleInner: string | undefined, singleInner: string | undefined) => {
      if (doubleInner !== undefined) return doubleInner.trim();
      return singleInner ?? '';
    }
  );
  // Bold (**text**) and empty **** remnants (skipping backslash-escaped \**)
  text = text.replace(/(?<!\\)\*\*([^*\n]+?)(?<!\\)\*\*/g, '$1');
  text = text.replace(/(?<!\\)\*{4}/g, '');
  // Conservative *italic* (requires non-space & unescaped delimiters so `2 * 3 * 4` and `\*literal\*` stay intact)
  text = text.replace(/(?<![*\\])\*(?!\s)([^*\n]+?)(?<![\s\\])\*(?!\*)/g, '$1');
  return text;
}

function splitHeadingSegments(headingPath: string): string[] {
  const cleaned = headingPath
    .replace(MARKDOWN_ESCAPE_RE, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
  if (!cleaned) return [];

  const primaryParts = cleaned
    .split(/\s*(?:>|·|—|–)\s*|\s+[-/]\s+|:\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const segments: string[] = [];
  for (const part of primaryParts) {
    // Split slash-separated paths like "Docs/Stop Reasons" only outside parentheses
    // and without splitting short uppercase acronyms like "CI/CD".
    if (
      part.includes('/') &&
      !part.includes('(') &&
      !part.includes(')') &&
      !/^[A-Z]{1,4}\/[A-Z]{1,4}$/.test(part)
    ) {
      for (const sub of part.split('/')) {
        const trimmed = sub.trim();
        if (trimmed) segments.push(trimmed);
      }
    } else {
      segments.push(part);
    }
  }
  return segments;
}

function buildSegmentPattern(segment: string): string {
  return segment
    .trim()
    .split(/\s+/)
    .map((word) => escapeRegExp(word).replace(/[-–—]/g, '[-–—]'))
    .join('\\s+');
}

const HEADING_JOIN_SEP = '(?:\\s*(?:>|·|/|—|–|:|-)\\s*|\\s+)';
const EXPLICIT_TRAILING_SEP = '(?:\\s*[>·—–]\\s*|\\s+[-/]\\s+|:\\s*)';

/**
 * Strips a repeated leading heading path (or its trailing segment(s)) from the
 * start of an excerpt, allowing `#`, `[...]`, `>`, `·`, `/`, `—`, `–`, `-`, `:`
 * and whitespace variations case-insensitively.
 *
 * Avoids stripping a bare single trailing segment when it serves as the
 * grammatical subject of the opening sentence (e.g. "stop_reason indicates...").
 */
function stripRepeatedLeadingHeadingPath(input: string, headingPath?: string): string {
  if (!headingPath || !headingPath.trim()) return input;
  const segments = splitHeadingSegments(headingPath);
  if (segments.length === 0) return input;

  // Candidate suffixes ordered longest -> shortest
  const candidates = segments.map((_, startIdx) => {
    const slice = segments.slice(startIdx);
    const pattern = slice.map(buildSegmentPattern).join(HEADING_JOIN_SEP);
    return {
      segmentCount: slice.length,
      bracketedRe: new RegExp(
        `^\\[\\s*(?:${pattern})\\s*\\](?!\\()(?:$|${EXPLICIT_TRAILING_SEP}|\\s+)`,
        'i'
      ),
      atxRe: new RegExp(
        `^#{1,6}\\s+(?:${pattern})(?:$|${EXPLICIT_TRAILING_SEP}|\\s+)`,
        'i'
      ),
      multiPlainRe:
        slice.length >= 2
          ? new RegExp(`^(?:${pattern})(?:$|${EXPLICIT_TRAILING_SEP}|\\s+)`, 'i')
          : null,
      singlePrefixRe: slice.length === 1 ? new RegExp(`^(?:${pattern})`, 'i') : null,
    };
  });

  let text = input.trimStart();
  for (let pass = 0; pass < 3 && text.length > 0; pass += 1) {
    let matched = false;
    for (const candidate of candidates) {
      const m =
        candidate.bracketedRe.exec(text) ??
        candidate.atxRe.exec(text) ??
        candidate.multiPlainRe?.exec(text);

      if (m) {
        text = text.slice(m[0].length).trimStart();
        matched = true;
        break;
      }

      if (candidate.singlePrefixRe) {
        const prefixMatch = candidate.singlePrefixRe.exec(text);
        if (prefixMatch) {
          const rest = text.slice(prefixMatch[0].length);
          // End of string or explicit newline after heading
          if (rest.length === 0 || /^\n+/.test(rest)) {
            text = rest.trimStart();
            matched = true;
            break;
          }
          // Explicit heading separator (> · — – / -)
          const explicitSep = /^(?:\s*[>·—–]\s*|\s+[-/]\s+)/.exec(rest);
          if (explicitSep) {
            text = rest.slice(explicitSep[0].length).trimStart();
            matched = true;
            break;
          }
          // Colon separator followed by end-of-string or case-sensitive sentence/heading start
          const colonSep = /^:\s*/.exec(rest);
          if (colonSep) {
            const afterColon = rest.slice(colonSep[0].length);
            if (afterColon.length === 0 || /^[A-Z#\[]/.test(afterColon)) {
              text = afterColon.trimStart();
              matched = true;
              break;
            }
          }
          // Plain whitespace followed by case-sensitive sentence/heading start (uppercase A-Z or #)
          const wsSep = /^\s+/.exec(rest);
          if (wsSep) {
            const afterWs = rest.slice(wsSep[0].length);
            if (/^[A-Z#]/.test(afterWs)) {
              text = afterWs.trimStart();
              matched = true;
              break;
            }
          }
        }
      }
    }
    if (!matched) break;
  }

  return text;
}

function stripUnmatchedTruncationDelimiters(input: string): string {
  let text = input;
  const backticks = text.match(/`/g)?.length ?? 0;
  if (backticks % 2 === 1) {
    const lastIdx = text.lastIndexOf('`');
    text = `${text.slice(0, lastIdx)}${text.slice(lastIdx + 1)}`;
  }
  const boldMarkers = text.match(/\*\*/g)?.length ?? 0;
  if (boldMarkers % 2 === 1) {
    const lastIdx = text.lastIndexOf('**');
    text = `${text.slice(0, lastIdx)}${text.slice(lastIdx + 2)}`;
  }
  return text.replace(/\s+/g, ' ').trim();
}

export function formatSourceCardExcerpt(rawExcerpt: string, headingPath?: string): string {
  if (typeof rawExcerpt !== 'string') return '';
  const normalized = rawExcerpt.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';

  // 1. Strip fenced code blocks (closed and unclosed trailing)
  const afterFences = stripFencedCodeBlocks(normalized);

  // 2. Strip PascalCase MDX/JSX tags & comments (closed, nested, and unclosed trailing)
  const afterMdx = stripPascalCaseMdxTags(afterFences.text);

  const strippedUnclosed = afterFences.strippedUnclosed || afterMdx.strippedUnclosed;
  const strippedTrailingBlock = afterFences.strippedAtEnd || afterMdx.strippedAtEnd;

  // 3. Detect truncation before inline markdown stripping removes closing delimiters
  const truncation = detectAndStripTrailingEllipsis(afterMdx.text, strippedUnclosed);

  // 4. Strip harmless inline markdown wrappers (preserving identifiers & underscores)
  let text = stripInlineMarkdown(truncation.text);

  // 5. Unescape markdown backslash escapes (`stop\_reason` -> `stop_reason`)
  text = text.replace(MARKDOWN_ESCAPE_RE, '$1');

  // 6. Strip repeated leading heading path (while ATX `#` markers are still visible)
  text = stripRepeatedLeadingHeadingPath(text, headingPath);

  // 7. Strip remaining harmless ATX `# ` heading prefixes (leading + collapsed mid-chunk `##+ `)
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
  text = text.replace(/(?<=\s)#{2,6}\s+/g, '');

  // 8. Collapse whitespace runs and trim
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // 9. Whole-word ending on truncation & dangling punctuation cleanup
  if (truncation.wasTruncated) {
    if (truncation.cutMidWord) {
      const lastSpace = text.lastIndexOf(' ');
      if (lastSpace <= 0) {
        return '';
      }
      text = text.slice(0, lastSpace).trimEnd();
    }

    text = stripUnmatchedTruncationDelimiters(text);
    text = text.replace(DANGLING_TRAILING_PUNCT_RE, '').trimEnd();

    if (!text || !READABLE_CHAR_RE.test(text)) {
      return '';
    }

    if (!SENTENCE_END_RE.test(text)) {
      text = `${text}…`;
    }
  } else if (strippedTrailingBlock) {
    text = text.replace(DANGLING_TRAILING_PUNCT_RE, '').trimEnd();
  }

  // 10. Omit if nothing readable remains (empty or only punctuation/ellipsis)
  if (!text || !READABLE_CHAR_RE.test(text)) {
    return '';
  }

  return text;
}
