const CLOSED_FENCE_RE = /(`{3,}|~{3,})[\s\S]*?\1/g;
const UNCLOSED_FENCE_RE = /(?:`{3,}|~{3,})[\s\S]*$/;

const PASCAL_TAG_RE = /<\/?[A-Z][A-Za-z0-9]*(?:\s+[^>]*)?\/?>/g;
const UNCLOSED_PASCAL_TAG_RE = /<\/?[A-Z][A-Za-z0-9]*(?:\s+[^>]*)?$/;

const MARKDOWN_ESCAPE_RE = /\\([\\`*_{}[\]()#+\-.!|<>])/g;
const MARKDOWN_ESCAPABLE = new Set('\\`*_{}[]()#+-.!|<>');
const REGEX_META_RE = /[.*+?^${}()|[\]\\]/;

const MARKDOWN_LINK_RE = /(?<!\\)!?\[([^\]]+)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/g;
const TRUNCATED_LINK_RE = /(?<!\\)!?\[([^\]]+)\]\([^)]*$/;

const TRAILING_ELLIPSIS_RE = /(\.{3}|…)$/;
const WORD_CHAR_END_RE = /[\p{L}\p{N}_]$/u;
const SENTENCE_END_RE = /[.!?]["')\]]*$/;
const DANGLING_TRAILING_PUNCT_RE = /[\s,;:(\-/]+$/;
const READABLE_CHAR_RE = /[\p{L}\p{N}]/u;

function unescapeMarkdown(text: string): string {
  return text.replace(MARKDOWN_ESCAPE_RE, '$1');
}

function stripFencedCodeBlocks(input: string): { text: string; strippedTrailing: boolean } {
  let strippedTrailing = false;

  const trimmed = input.trimEnd();
  let lastClosedEnd = -1;
  CLOSED_FENCE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CLOSED_FENCE_RE.exec(trimmed)) !== null) {
    lastClosedEnd = match.index + match[0].length;
  }
  if (lastClosedEnd > 0) {
    const trailingAfterFence = trimmed.slice(lastClosedEnd);
    if (trailingAfterFence.replace(PASCAL_TAG_RE, '').trim().length === 0) {
      strippedTrailing = true;
    }
  }

  let text = input.replace(CLOSED_FENCE_RE, ' ');
  if (UNCLOSED_FENCE_RE.test(text)) {
    text = text.replace(UNCLOSED_FENCE_RE, ' ');
    strippedTrailing = true;
  }

  return { text, strippedTrailing };
}

function stripPascalCaseTags(input: string): { text: string; strippedTrailing: boolean } {
  let strippedTrailing = false;
  let text = input.replace(PASCAL_TAG_RE, ' ');

  if (UNCLOSED_PASCAL_TAG_RE.test(text)) {
    text = text.replace(UNCLOSED_PASCAL_TAG_RE, ' ');
    strippedTrailing = true;
  }

  return { text, strippedTrailing };
}

function segmentToPattern(segment: string): string {
  const inner = segment
    .trim()
    .split(/\s+/)
    .map((word) =>
      Array.from(word)
        .map((ch) => {
          const regexCh = REGEX_META_RE.test(ch) ? `\\${ch}` : ch;
          return MARKDOWN_ESCAPABLE.has(ch) ? `\\\\?${regexCh}` : regexCh;
        })
        .join('')
    )
    .join('\\s+');
  return `(?:\\*\\*|\`{1,2})?${inner}(?:\\*\\*|\`{1,2})?`;
}

function extractHeadingSegments(headingPath: string): string[] {
  const cleaned = unescapeMarkdown(headingPath)
    .replace(/`/g, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return [];

  return cleaned
    .split(/(?:\s*(?:>|·|\/|—|–|:)\s*|\s+(?:-|#+)\s+)/)
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0);
}

function stripLeadingHeadingOnce(text: string, segments: string[]): string | null {
  const trimmed = text.trimStart();
  if (!trimmed) return null;

  const sepPattern = '(?:\\s*[>·\\/—–:\\-#]+\\s*|\\s+)';

  for (let start = 0; start < segments.length; start++) {
    const slice = segments.slice(start);
    const body = slice.map(segmentToPattern).join(sepPattern);

    // 1. Bracketed chunker prefix, e.g. "[Doc Title > Section]"
    const bracketRe = new RegExp(
      `^\\[\\s*${body}\\s*\\](?:\\s*(?:[:—–·>\\/]|-\\s)\\s*|\\s+|$)`,
      'i'
    );
    const bracketMatch = bracketRe.exec(trimmed);
    if (bracketMatch) {
      return trimmed.slice(bracketMatch[0].length);
    }

    // 2. Unbracketed full path or trailing segment(s) with optional ATX '#' prefix
    const plainRe = new RegExp(
      `^(#{1,6}\\s+)?${body}(?:(\\s*[:—–·>\\/]\\s*|\\s+-\\s+)|(\\s+)|(?=$|[<\`]))`,
      'i'
    );
    const plainMatch = plainRe.exec(trimmed);
    if (!plainMatch) continue;

    const leadingHashes = Boolean(plainMatch[1]);
    const trailingSep = Boolean(plainMatch[2]);
    const trailingSpace = Boolean(plainMatch[3]);
    const rest = trimmed.slice(plainMatch[0].length);

    const isStrongHeadingMatch =
      leadingHashes ||
      slice.length >= 2 ||
      trailingSep ||
      rest.length === 0 ||
      /^[<`~]/.test(rest);

    if (isStrongHeadingMatch) {
      return rest;
    }

    if (trailingSpace) {
      const singleSegment = slice[0];
      const isMultiWordHeading = /\s/.test(singleSegment) && /^[A-Z`]/.test(rest);
      const isIdentifierHeading =
        singleSegment.includes('_') && /^[A-Z][a-z]/.test(rest);
      if (isMultiWordHeading || isIdentifierHeading) {
        return rest;
      }
    }
  }

  return null;
}

function stripLeadingHeadingPath(text: string, headingPath?: string): string {
  if (!headingPath?.trim()) return text;
  const segments = extractHeadingSegments(headingPath);
  if (segments.length === 0) return text;

  let current = text;
  for (let pass = 0; pass < 3; pass++) {
    const next = stripLeadingHeadingOnce(current, segments);
    if (next === null || next === current) break;
    current = next;
  }
  return current;
}

function stripInlineMarkdown(
  input: string,
  hasTruncationSignal: boolean
): { text: string; strippedTrailingLink: boolean } {
  let text = input;
  let strippedTrailingLink = false;

  // Links and images: [label](url) -> label
  text = text.replace(MARKDOWN_LINK_RE, '$1');
  if (TRUNCATED_LINK_RE.test(text)) {
    text = text.replace(TRUNCATED_LINK_RE, '$1');
    strippedTrailingLink = true;
  }

  // Inline code spans: ``code`` and `code` -> code
  text = text.replace(/``([^`]+)``/g, '$1');
  text = text.replace(/`([^`]+)`/g, '$1');
  if (hasTruncationSignal || TRAILING_ELLIPSIS_RE.test(text.trimEnd())) {
    text = text.replace(/(?<!\\)`([^`]*)$/, '$1');
  }

  // Bold / bold-italic (never touch underscores so code identifiers stay intact)
  text = text.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '$1');
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '$1');
  if (hasTruncationSignal || TRAILING_ELLIPSIS_RE.test(text.trimEnd())) {
    text = text.replace(/(?<!\\)\*\*([^*]*)$/, '$1');
  }

  // ATX heading prefixes at start of excerpt or collapsed H2-H6 in body
  text = text.replace(/^\s*#{1,6}(?:\s+|$)/, '');
  text = text.replace(/(^|\s)#{2,6}\s+/g, '$1');
  text = text.replace(/\s+#{2,6}$/, '');

  // Unescape markdown backslash escapes (e.g. stop\_reason -> stop_reason)
  text = unescapeMarkdown(text);

  return { text, strippedTrailingLink };
}

function finalizeTruncation(text: string, strippedTrailing: boolean): string {
  const ellipsisMatch = TRAILING_ELLIPSIS_RE.exec(text);

  if (ellipsisMatch) {
    let base = text.slice(0, ellipsisMatch.index);
    let trimmedPartialOrDangling = false;

    // If ellipsis was attached directly to a word character, drop the cut-off token.
    if (WORD_CHAR_END_RE.test(base)) {
      base = base.replace(/\S+$/, '');
      trimmedPartialOrDangling = true;
    }

    base = base.trimEnd();
    const withoutDangling = base.replace(DANGLING_TRAILING_PUNCT_RE, '');
    if (withoutDangling !== base) {
      base = withoutDangling;
      trimmedPartialOrDangling = true;
    }

    if (!base || !READABLE_CHAR_RE.test(base)) {
      return '';
    }

    if (!trimmedPartialOrDangling && SENTENCE_END_RE.test(base)) {
      return base;
    }

    return `${base}…`;
  }

  if (strippedTrailing) {
    const trimmed = text.trimEnd();
    const withoutDangling = trimmed.replace(DANGLING_TRAILING_PUNCT_RE, '');
    const removedDangling = withoutDangling !== trimmed;

    if (!withoutDangling || !READABLE_CHAR_RE.test(withoutDangling)) {
      return '';
    }

    if (!removedDangling && SENTENCE_END_RE.test(withoutDangling)) {
      return withoutDangling;
    }

    return `${withoutDangling}…`;
  }

  return text;
}

/**
 * Cleans stored source excerpts at display time for SourceCard without mutating
 * DB records or Tutor retrieval text. Output is intended to be rendered strictly
 * as plain untrusted React text.
 */
export function formatSourceCardExcerpt(rawExcerpt: string, headingPath?: string): string {
  if (!rawExcerpt) return '';

  const fenced = stripFencedCodeBlocks(rawExcerpt);
  const tags = stripPascalCaseTags(fenced.text);
  const withoutHeading = stripLeadingHeadingPath(tags.text, headingPath);

  const hadTrailingStrip = fenced.strippedTrailing || tags.strippedTrailing;
  const inline = stripInlineMarkdown(withoutHeading, hadTrailingStrip);

  const collapsed = inline.text.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';

  const finalized = finalizeTruncation(
    collapsed,
    hadTrailingStrip || inline.strippedTrailingLink
  );
  const trimmed = finalized.replace(/\s+/g, ' ').trim();

  if (!trimmed || !READABLE_CHAR_RE.test(trimmed)) {
    return '';
  }

  return trimmed;
}
