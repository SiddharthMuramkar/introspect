import crypto from 'node:crypto';
import {
  DOC_VERSION,
  EXAM_GUIDE_VERSION,
  type CuratedDocEntry,
  type ScopeStatus,
} from './corpus-manifest';

export interface ChunkDocument {
  _id: string;
  chunk_text: string;
  heading_path: string;
  identifiers: string;
  // Filterable metadata (exact 10 fields on cca-f-knowledge-staging-v20261223-1)
  section_key: string;
  doc_slug: string;
  source_portal: string;
  exam_domains: string[];
  task_statements: string[];
  product_area: string;
  scope_status: ScopeStatus;
  symbols: string[];
  exam_guide_version: string;
  doc_version: string;
  // Display-only metadata (unindexed)
  canonical_url: string;
  section_anchor: string;
  citation_url: string;
  doc_title: string;
  chunk_index: number;
  chunk_count: number;
  content_hash: string;
  pdf_page?: number;
}

const TARGET_MAX_CHARS = 1800; // ~450 tokens target
const HARD_MAX_CHARS = 3000; // ~750 tokens (<800 hard max)
const MIN_MERGE_CHARS = 420; // ~105 tokens min merge floor
const PROSE_OVERLAP_CHARS = 220; // ~12% prose-only overlap

export function slugifyAnchor(heading: string): string {
  const slug = heading
    .toLowerCase()
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
  return slug || 'overview';
}

/**
 * Extracts exact technical symbols/identifiers for both `identifiers` (BM25 string)
 * and `symbols` (exact case-/punctuation-preserving metadata array).
 */
export function extractTechnicalSymbols(text: string, headingPath: string): {
  symbols: string[];
  identifiers: string;
} {
  const combined = `${headingPath}\n${text}`;
  const found = new Set<string>();

  const patterns: RegExp[] = [
    // CLI flags like --max-turns, --output-format, --json-schema, --allowedTools, -p
    /(?:^|[\s(`"'])(--[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}|-[pP]\b)/g,
    // File paths & config files (.mcp.json, ~/.claude.json, .claude/settings.json, CLAUDE.md, REVIEW.md, SKILL.md)
    /(?:^|[\s(`"'])((?:~\/|\.?\/)?(?:\.claude\/[a-zA-Z0-9_./*-]+|\.mcp\.json|~\/\.claude\.json|CLAUDE\.md|REVIEW\.md|SKILL\.md|settings\.json|settings\.local\.json))/g,
    // Env var templates like ${ENV_VAR} or ALL_CAPS_ENV
    /\$\{[A-Z][A-Z0-9_]{2,40}\}/g,
    // Slash commands like /compact, /memory
    /(?:^|[\s(`"'])(\/(?:compact|memory|permissions|hooks|mcp|clear|resume|init|review|agents))\b/g,
    // MCP JSON-RPC methods like tools/call, resources/read
    /\b(?:tools|resources|prompts)\/(?:list|call|read|subscribe|get)\b/g,
    // Inline code tokens that look like identifiers, hook events, keys, types
    /`([A-Za-z_$.-][A-Za-z0-9_.:/\-${}-]{1,48})`/g,
    // Well-known CCA-F camelCase / snake_case / PascalCase protocol identifiers
    /\b(PreToolUse|PostToolUse|PostToolUseFailure|UserPromptSubmit|SubagentStart|SubagentStop|Notification|PermissionRequest|SessionStart|SessionEnd|PreCompact|Stop|hookEventName|permissionDecision|permissionDecisionReason|updatedInput|additionalContext|continue|stopReason|suppressOutput|systemMessage|stop_reason|tool_use|end_turn|max_tokens|tool_choice|input_schema|tool_result|is_error|isError|errorCategory|isRetryable|AgentDefinition|allowedTools|disallowedTools|canUseTool|permissionMode|bypassPermissions|acceptEdits|dontAsk|fork_session|forkSession|custom_id|context:\s*fork|allowed-tools|argument-hint|matcher|mcpServers)\b/g,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(combined)) !== null) {
      const token = (match[1] ?? match[0]).trim();
      if (token.length >= 2 && token.length <= 64 && !/^\d+$/.test(token)) {
        found.add(token);
      }
    }
  }

  // Prioritize known CCA-F exact identifiers first, then remaining extracted tokens, cap at 40
  const priority = new Set([
    'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'hookEventName',
    'permissionDecision', 'permissionDecisionReason', 'updatedInput', 'additionalContext',
    'stop_reason', 'tool_use', 'end_turn', 'max_tokens', 'tool_choice', 'isError', 'is_error',
    'AgentDefinition', 'Task', 'allowedTools', 'canUseTool', 'permissionMode',
    'CLAUDE.md', 'REVIEW.md', 'SKILL.md', '.mcp.json', '~/.claude.json', '.claude/settings.json',
    '.claude/rules/', 'fork_session', '--resume', '--max-turns', '--max-budget-usd',
    '--output-format', '--json-schema', '--system-prompt', '--append-system-prompt', '-p',
    'custom_id', '/compact', '/memory', 'tools/call', 'resources/read', 'mcpServers',
  ]);

  const sorted = Array.from(found).sort((a, b) => {
    const pa = priority.has(a) ? 0 : 1;
    const pb = priority.has(b) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return a.localeCompare(b);
  });

  const symbols = sorted.slice(0, 40);
  const identifiers = sorted.slice(0, 80).join(' ');
  return { symbols, identifiers };
}

interface RawSection {
  headingPath: string;
  sectionAnchor: string;
  body: string;
  scopeStatusOverride?: ScopeStatus;
  pdfPage?: number;
}

/**
 * Splits a markdown file into heading-scoped sections (H1–H4), preserving fenced code blocks
 * so `#` comments inside code fences are never misparsed as headings.
 */
function parseMarkdownSections(
  markdown: string,
  docTitle: string,
  overviewOnly?: boolean
): RawSection[] {
  // Strip YAML frontmatter if present
  let clean = markdown.replace(/^---\n[\s\S]*?\n---\n/, '');
  // Strip MDX import/export lines or JSX self-closing callout noise lightly while preserving text
  clean = clean.replace(/^(?:import|export)\s+.*$/gm, '').trim();

  const lines = clean.split('\n');
  const headingStack: Array<{ level: number; text: string }> = [];
  const sections: RawSection[] = [];
  let currentHeadingPath = docTitle;
  let currentAnchor = 'overview';
  let buffer: string[] = [];
  let inFence = false;
  let fenceChar = '';
  const anchorCounts = new Map<string, number>();

  const flush = () => {
    const body = buffer.join('\n').trim();
    if (body.length > 0) {
      sections.push({
        headingPath: currentHeadingPath,
        sectionAnchor: currentAnchor,
        body,
      });
    }
    buffer = [];
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[2][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      buffer.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
      if (headingMatch) {
        flush();
        const level = headingMatch[1].length;
        const text = headingMatch[2].replace(/\s*\{#[^}]+\}\s*$/, '').trim();
        const explicitIdMatch = headingMatch[2].match(/\{#([^}]+)\}/);

        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop();
        }
        headingStack.push({ level, text });

        const pathParts = [docTitle, ...headingStack.map((h) => h.text)];
        // Deduplicate if H1 equals docTitle
        if (pathParts.length > 1 && pathParts[0].toLowerCase() === pathParts[1].toLowerCase()) {
          pathParts.shift();
        }
        currentHeadingPath = pathParts.join(' > ');

        const baseAnchor = explicitIdMatch ? explicitIdMatch[1] : slugifyAnchor(text);
        const count = anchorCounts.get(baseAnchor) ?? 0;
        anchorCounts.set(baseAnchor, count + 1);
        currentAnchor = count === 0 ? baseAnchor : `${baseAnchor}-${count}`;
        continue;
      }
    }

    buffer.push(line);
  }
  flush();

  if (overviewOnly) {
    // Keep only conceptual overview / how-it-works sections (first ~2-3 sections, excluding API implementation/code)
    return sections.slice(0, 3).map((s) => ({
      ...s,
      scopeStatusOverride: 'conceptual_only' as ScopeStatus,
    }));
  }

  // Merge tiny sections under MIN_MERGE_CHARS with their neighbor if same document
  const merged: RawSection[] = [];
  for (const sec of sections) {
    if (
      merged.length > 0 &&
      sec.body.length < MIN_MERGE_CHARS &&
      merged[merged.length - 1].body.length + sec.body.length < TARGET_MAX_CHARS
    ) {
      merged[merged.length - 1].body += `\n\n### ${sec.headingPath.split(' > ').pop()}\n${sec.body}`;
    } else {
      merged.push(sec);
    }
  }
  return merged;
}

interface ContentBlock {
  kind: 'prose' | 'code' | 'table';
  text: string;
}

/**
 * Splits a section body into atomic blocks: prose paragraphs, intact fenced code blocks, and markdown tables.
 */
function splitIntoBlocks(body: string): ContentBlock[] {
  const lines = body.split('\n');
  const blocks: ContentBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[2][0];
      const codeLines = [line];
      i++;
      while (i < lines.length) {
        codeLines.push(lines[i]);
        if (new RegExp(`^\\s*${ch}{3,}\\s*$`).test(lines[i])) {
          i++;
          break;
        }
        i++;
      }
      blocks.push({ kind: 'code', text: codeLines.join('\n') });
      continue;
    }

    // Markdown table (header + separator row)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const tableLines = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        tableLines.push(lines[i]);
        i++;
      }
      blocks.push({ kind: 'table', text: tableLines.join('\n') });
      continue;
    }

    // Blank line separator
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Prose paragraph / list block
    const proseLines = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^\s*(`{3,}|~{3,})/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]))
    ) {
      proseLines.push(lines[i]);
      i++;
    }
    blocks.push({ kind: 'prose', text: proseLines.join('\n') });
  }

  return blocks;
}

/**
 * Splits an oversized code block (>HARD_MAX_CHARS) only at newline boundaries, preserving fence markers.
 */
function splitOversizedCode(codeText: string, maxChars: number): string[] {
  if (codeText.length <= maxChars) return [codeText];
  const lines = codeText.split('\n');
  const openFence = lines[0];
  const closeFence = /^\s*(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1])
    ? lines[lines.length - 1]
    : '```';
  const inner = lines.slice(1, lines[lines.length - 1] === closeFence ? -1 : undefined);
  const parts: string[] = [];
  let cur: string[] = [];
  let curLen = openFence.length + closeFence.length + 4;

  for (const l of inner) {
    if (cur.length > 0 && curLen + l.length + 1 > maxChars) {
      parts.push([openFence, ...cur, closeFence].join('\n'));
      cur = [l];
      curLen = openFence.length + closeFence.length + 4 + l.length;
    } else {
      cur.push(l);
      curLen += l.length + 1;
    }
  }
  if (cur.length > 0) parts.push([openFence, ...cur, closeFence].join('\n'));
  return parts;
}

/**
 * Splits an oversized markdown table by row groups, repeating header + separator row.
 */
function splitOversizedTable(tableText: string, maxChars: number): string[] {
  if (tableText.length <= maxChars) return [tableText];
  const lines = tableText.split('\n');
  if (lines.length < 3) return [tableText.slice(0, maxChars)];
  const header = `${lines[0]}\n${lines[1]}`;
  const rows = lines.slice(2);
  const parts: string[] = [];
  let cur: string[] = [];
  let curLen = header.length + 1;

  for (const row of rows) {
    if (cur.length > 0 && curLen + row.length + 1 > maxChars) {
      parts.push(`${header}\n${cur.join('\n')}`);
      cur = [row];
      curLen = header.length + 1 + row.length;
    } else {
      cur.push(row);
      curLen += row.length + 1;
    }
  }
  if (cur.length > 0) parts.push(`${header}\n${cur.join('\n')}`);
  return parts;
}

function splitOversizedProse(proseText: string, maxChars: number): string[] {
  if (proseText.length <= maxChars) return [proseText];
  const sentences = proseText.split(/(?<=[.!?])\s+/);
  const parts: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length + 1 > maxChars) {
      parts.push(cur.trim());
      cur = s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function chunkSectionBlocks(section: RawSection): string[] {
  const headerPrefix = `[${section.headingPath}]\n\n`;
  const maxBodyChars = HARD_MAX_CHARS - headerPrefix.length;
  const targetBodyChars = TARGET_MAX_CHARS - headerPrefix.length;

  const rawBlocks = splitIntoBlocks(section.body);
  const normalized: ContentBlock[] = [];
  for (const block of rawBlocks) {
    if (block.text.length <= maxBodyChars) {
      normalized.push(block);
    } else if (block.kind === 'code') {
      for (const p of splitOversizedCode(block.text, maxBodyChars)) {
        normalized.push({ kind: 'code', text: p });
      }
    } else if (block.kind === 'table') {
      for (const p of splitOversizedTable(block.text, maxBodyChars)) {
        normalized.push({ kind: 'table', text: p });
      }
    } else {
      for (const p of splitOversizedProse(block.text, maxBodyChars)) {
        normalized.push({ kind: 'prose', text: p });
      }
    }
  }

  const chunks: string[] = [];
  let curBlocks: ContentBlock[] = [];
  let curLen = 0;

  const emitChunk = () => {
    if (curBlocks.length === 0) return;
    const text = curBlocks.map((b) => b.text).join('\n\n').trim();
    if (text) chunks.push(`${headerPrefix}${text}`);
  };

  for (const block of normalized) {
    const wouldBe = curLen + (curLen > 0 ? 2 : 0) + block.text.length;
    if (curBlocks.length > 0 && wouldBe > targetBodyChars) {
      emitChunk();
      // 10–15% prose-only overlap from tail of previous chunk
      const lastProse = [...curBlocks].reverse().find((b) => b.kind === 'prose');
      if (lastProse && block.kind === 'prose') {
        const tail = lastProse.text.slice(-PROSE_OVERLAP_CHARS).trim();
        const cleanTail = tail.replace(/^\S*\s+/, '');
        curBlocks = cleanTail.length > 40 ? [{ kind: 'prose', text: cleanTail }, block] : [block];
      } else {
        curBlocks = [block];
      }
      curLen = curBlocks.reduce((acc, b) => acc + b.text.length + 2, 0);
    } else {
      curBlocks.push(block);
      curLen = wouldBe;
    }
  }
  emitChunk();

  return chunks;
}

export function chunkMarkdownDocument(
  entry: CuratedDocEntry,
  markdown: string
): ChunkDocument[] {
  const sections = parseMarkdownSections(markdown, entry.docTitle, entry.overviewOnly);
  return materializeSections(entry, sections);
}

/**
 * Parses Exam Guide v1.2 PDF page-separated text (from `pdftotext`), keeping §4–§8 & §17
 * while strictly EXCLUDING §9 (the 12 public sample questions) per ADR-0002 / Issue #10.
 */
export function chunkExamGuidePdfText(
  entry: CuratedDocEntry,
  rawPdfText: string
): ChunkDocument[] {
  const pages = rawPdfText.split('\f');
  const sections: RawSection[] = [];

  let currentSectionTitle = 'Overview';
  let currentSectionNumber = 0;
  let currentAnchor = 'overview';
  let currentPage = 1;
  let buffer: string[] = [];
  let excludedSampleSection = false;

  const flush = () => {
    const body = buffer.join('\n').trim();
    if (!body || excludedSampleSection) {
      buffer = [];
      return;
    }
    // Only include exam blueprint, domains, scenarios, exercises, and §17 scope rules (skip §9 sample questions and boilerplate admin sections if needed)
    const isOutOfScopeSection =
      currentSectionNumber === 17 ||
      /out[- ]of[- ]scope/i.test(currentSectionTitle);
    const keep =
      currentSectionNumber === 3 ||
      (currentSectionNumber >= 4 && currentSectionNumber <= 8) ||
      isOutOfScopeSection ||
      /domain\s+[1-5]|task statement|exercise\s+[1-4]|out[- ]of[- ]scope|in[- ]scope|scenario/i.test(
        currentSectionTitle
      );

    if (keep && body.length > 60) {
      sections.push({
        headingPath: `${entry.docTitle} > ${currentSectionTitle}`,
        sectionAnchor: currentAnchor,
        body,
        scopeStatusOverride: isOutOfScopeSection ? 'out_of_scope_rule' : 'in_scope',
        pdfPage: currentPage,
      });
    }
    buffer = [];
  };

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const pageNum = pIdx + 1;
    const lines = pages[pIdx].split('\n').map((l) => l.trimEnd());
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        buffer.push('');
        continue;
      }
      // Match major numbered section headers in Exam Guide v1.2 e.g. "4. Exam Content Outline", "9. Sample Questions", "17. In-Scope and Out-of-Scope"
      const secMatch = trimmed.match(/^(\d{1,2})\.\s+([A-Z][^\n]{3,90})$/);
      const domainMatch = trimmed.match(/^(Domain\s+[1-5]\s*[:–-].{3,100})$/i);
      const taskMatch = trimmed.match(/^(Task Statement\s+\d\.\d\s*[:–-].{3,120})$/i);
      const exMatch = trimmed.match(/^(Exercise\s+[1-4]\s*[:–-].{3,120})$/i);
      const outScopeSub = trimmed.match(/^(Out-of-Scope Topics|Explicitly Out-of-Scope|In-Scope Technologies.*)$/i);

      if (secMatch) {
        flush();
        const num = Number(secMatch[1]);
        currentSectionNumber = num;
        currentSectionTitle = `${num}. ${secMatch[2]}`;
        currentAnchor = `page-${pageNum}-${slugifyAnchor(secMatch[2]).slice(0, 40)}`;
        currentPage = pageNum;
        // Strictly exclude §9 Sample Questions (and §10 Answer Key if separate)
        excludedSampleSection =
          num === 9 || /sample question|answer key/i.test(secMatch[2]);
        continue;
      }

      if (!excludedSampleSection && (domainMatch || taskMatch || exMatch || outScopeSub)) {
        flush();
        const heading = (domainMatch?.[1] || taskMatch?.[1] || exMatch?.[1] || outScopeSub?.[1])!;
        currentSectionTitle = heading;
        currentAnchor = `page-${pageNum}-${slugifyAnchor(heading).slice(0, 40)}`;
        currentPage = pageNum;
        continue;
      }

      if (!excludedSampleSection) {
        buffer.push(line);
      }
    }
  }
  flush();

  return materializeSections(entry, sections);
}

function materializeSections(
  entry: CuratedDocEntry,
  sections: RawSection[]
): ChunkDocument[] {
  const docs: ChunkDocument[] = [];
  const usedSectionKeys = new Map<string, number>();

  for (const sec of sections) {
    const rawKey = `${entry.docSlug}#${sec.sectionAnchor}`;
    const keyCount = usedSectionKeys.get(rawKey) ?? 0;
    usedSectionKeys.set(rawKey, keyCount + 1);
    const sectionAnchor = keyCount === 0 ? sec.sectionAnchor : `${sec.sectionAnchor}-${keyCount}`;
    const sectionKey = `${entry.docSlug}#${sectionAnchor}`;

    const chunkTexts = chunkSectionBlocks(sec);
    const chunkCount = chunkTexts.length;

    for (let idx = 0; idx < chunkCount; idx++) {
      const chunkText = chunkTexts[idx];
      const { symbols, identifiers } = extractTechnicalSymbols(chunkText, sec.headingPath);
      const contentHash = crypto.createHash('sha256').update(chunkText).digest('hex').slice(0, 16);
      const padded = String(idx).padStart(3, '0');
      const _id = `${sectionKey}#${padded}`;
      const citationUrl =
        entry.kind === 'exam_guide_pdf' && sec.pdfPage
          ? `${entry.canonicalUrl}#page=${sec.pdfPage}`
          : `${entry.canonicalUrl}#${sectionAnchor}`;

      const doc: ChunkDocument = {
        _id,
        chunk_text: chunkText,
        heading_path: sec.headingPath,
        identifiers: identifiers || sec.headingPath,
        section_key: sectionKey,
        doc_slug: entry.docSlug,
        source_portal: entry.sourcePortal,
        exam_domains: entry.examDomains,
        task_statements: entry.taskStatements,
        product_area: entry.productArea,
        scope_status: sec.scopeStatusOverride ?? entry.scopeStatus,
        symbols,
        exam_guide_version: EXAM_GUIDE_VERSION,
        doc_version: DOC_VERSION,
        canonical_url: entry.canonicalUrl,
        section_anchor: sectionAnchor,
        citation_url: citationUrl,
        doc_title: entry.docTitle,
        chunk_index: idx,
        chunk_count: chunkCount,
        content_hash: contentHash,
      };
      if (sec.pdfPage !== undefined) {
        doc.pdf_page = sec.pdfPage;
      }
      docs.push(doc);
    }
  }

  return docs;
}
