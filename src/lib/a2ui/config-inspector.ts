import { parse as parseYaml } from 'yaml';
import type {
  ConfigDiagnostic,
  ConfigDiffLine,
  ConfigFileDiff,
  ConfigFileFormat,
  ConfigValidationResult,
} from '@/lib/contracts';

export const ALL_CONFIG_FILE_FORMATS: readonly ConfigFileFormat[] = [
  'claude_md',
  'rules_md',
  'mcp_json',
  'claude_json',
  'settings_json',
  'hooks_json',
  'review_md',
  'tool_schema_json',
] as const;

export const VALID_HOOK_LIFECYCLE_EVENTS = new Set([
  'SessionStart',
  'Setup',
  'UserPromptSubmit',
  'UserPromptExpansion',
  'PreSkillShellCommand',
  'PreToolUse',
  'PermissionRequest',
  'PermissionDenied',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'MessageDisplay',
  'SubagentStart',
  'SubagentStop',
  'TaskCreated',
  'TaskCompleted',
  'Stop',
  'StopFailure',
  'Interrupt',
  'TeammateIdle',
  'InstructionsLoaded',
  'ConfigChange',
  'CwdChanged',
  'DirectoryAdded',
  'FileChanged',
  'WorktreeCreate',
  'WorktreeRemove',
  'PreCompact',
  'PostCompact',
  'PreModelSwitch',
  'PostModelSwitch',
  'Elicitation',
  'ElicitationResult',
  'SessionEnd',
]);

export interface ConfigFileInput {
  fileId: string;
  path: string;
  format?: ConfigFileFormat;
  content: string;
  referenceContent?: string;
}

export interface ConfigFileTabMeta {
  id: string;
  label?: string;
  path?: string;
  filePath?: string;
  fileKind?: ConfigFileFormat;
  format?: ConfigFileFormat;
  language?: string;
  content?: string;
  referenceContent?: string;
}

export interface ValidateConfigFilesParams {
  files: ConfigFileInput[] | Record<string, string>;
  tabs?: ConfigFileTabMeta[];
  referenceFiles?: Record<string, string>;
  submissionId?: string;
  nowIso?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isConfigFileFormat(value: unknown): value is ConfigFileFormat {
  return typeof value === 'string' && (ALL_CONFIG_FILE_FORMATS as readonly string[]).includes(value);
}

export function inferConfigFileFormat(params: {
  format?: unknown;
  fileKind?: unknown;
  path?: string;
  label?: string;
  fileId?: string;
}): ConfigFileFormat {
  if (isConfigFileFormat(params.format)) return params.format;
  if (isConfigFileFormat(params.fileKind)) return params.fileKind;

  const hint = `${params.path ?? ''} ${params.label ?? ''} ${params.fileId ?? ''}`.toLowerCase();
  if (hint.includes('review.md') || hint.includes('review_md')) return 'review_md';
  if (hint.includes('.claude/rules') || hint.includes('rules_md') || hint.includes('rules/')) {
    return 'rules_md';
  }
  if (hint.includes('claude.md') || hint.includes('claude_md')) return 'claude_md';
  if (hint.includes('.mcp.json') || hint.includes('mcp_json') || /\bmcp\b/.test(hint)) {
    return 'mcp_json';
  }
  if (hint.includes('hooks.json') || hint.includes('hooks_json') || /\bhooks\b/.test(hint)) {
    return 'hooks_json';
  }
  if (
    hint.includes('schema.json') ||
    hint.includes('tool_schema') ||
    hint.includes('tool-schema')
  ) {
    return 'tool_schema_json';
  }
  if (hint.includes('claude.json') || hint.includes('claude_json')) return 'claude_json';
  if (hint.includes('settings') || hint.includes('settings_json')) return 'settings_json';
  if (hint.endsWith('.md')) return 'claude_md';
  return 'settings_json';
}

// ============================================================================
// Line-number & JSON parsing helpers
// ============================================================================

function offsetToLineColumn(content: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, content.length));
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < clamped; i++) {
    if (content.charCodeAt(i) === 10) {
      line += 1;
      lastNewline = i;
    }
  }
  return { line, column: clamped - lastNewline };
}

/**
 * Deterministic recursive-descent JSON syntax error locator so line & column are exact
 * even on Node/V8 versions whose SyntaxError omits `at position N`.
 */
function locateJsonSyntaxError(content: string): { line: number; column: number } {
  let pos = 0;
  const len = content.length;

  const skipWs = () => {
    while (pos < len) {
      const c = content.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) pos += 1;
      else break;
    }
  };

  const fail = (at = pos): never => {
    throw { offset: at };
  };

  const parseString = () => {
    if (content[pos] !== '"') fail();
    pos += 1;
    while (pos < len) {
      const ch = content[pos];
      if (ch === '"') {
        pos += 1;
        return;
      }
      if (ch === '\\') {
        pos += 1;
        if (pos >= len) fail();
        const esc = content[pos];
        if (!'"\\/bfnrtu'.includes(esc)) fail();
        if (esc === 'u') {
          if (!/^[0-9a-fA-F]{4}/.test(content.slice(pos + 1, pos + 5))) fail();
          pos += 5;
        } else {
          pos += 1;
        }
        continue;
      }
      if (content.charCodeAt(pos) < 0x20) fail();
      pos += 1;
    }
    fail();
  };

  const MAX_DEPTH = 256;

  const parseValue = (depth = 0) => {
    if (depth > MAX_DEPTH) fail();
    skipWs();
    if (pos >= len) fail();
    const ch = content[pos];
    if (ch === '{') {
      pos += 1;
      skipWs();
      if (content[pos] === '}') {
        pos += 1;
        return;
      }
      while (true) {
        skipWs();
        if (content[pos] !== '"') fail();
        parseString();
        skipWs();
        if (content[pos] !== ':') fail();
        pos += 1;
        parseValue(depth + 1);
        skipWs();
        if (content[pos] === ',') {
          pos += 1;
          continue;
        }
        if (content[pos] === '}') {
          pos += 1;
          return;
        }
        fail();
      }
    } else if (ch === '[') {
      pos += 1;
      skipWs();
      if (content[pos] === ']') {
        pos += 1;
        return;
      }
      while (true) {
        parseValue(depth + 1);
        skipWs();
        if (content[pos] === ',') {
          pos += 1;
          continue;
        }
        if (content[pos] === ']') {
          pos += 1;
          return;
        }
        fail();
      }
    } else if (ch === '"') {
      parseString();
    } else if (ch === 't' && content.startsWith('true', pos)) {
      pos += 4;
    } else if (ch === 'f' && content.startsWith('false', pos)) {
      pos += 5;
    } else if (ch === 'n' && content.startsWith('null', pos)) {
      pos += 4;
    } else {
      const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(content.slice(pos));
      if (!numMatch) return fail();
      pos += numMatch[0].length;
    }
  };

  try {
    parseValue();
    skipWs();
    if (pos < len) fail(pos);
    return { line: 1, column: 1 };
  } catch (err) {
    const offset =
      err && typeof err === 'object' && 'offset' in err && typeof err.offset === 'number'
        ? err.offset
        : pos;
    return offsetToLineColumn(content, offset);
  }
}

function parseJsonWithLineInfo(
  content: string
): { ok: true; value: unknown } | { ok: false; line: number; column: number; message: string } {
  try {
    return { ok: true, value: JSON.parse(content) };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Invalid JSON syntax';
    const lineColMatch = rawMsg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
    if (lineColMatch) {
      return {
        ok: false,
        line: Math.max(1, Number(lineColMatch[1])),
        column: Math.max(1, Number(lineColMatch[2])),
        message: rawMsg,
      };
    }
    const posMatch = rawMsg.match(/position\s+(\d+)/i);
    if (posMatch) {
      const { line, column } = offsetToLineColumn(content, Number(posMatch[1]));
      return { ok: false, line, column, message: rawMsg };
    }
    const located = locateJsonSyntaxError(content);
    return { ok: false, line: located.line, column: located.column, message: rawMsg };
  }
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findJsonKeyLine(lines: string[], key: string, afterLine = 1): number {
  const pattern = new RegExp(`"${escapeRegExp(key)}"\\s*:`);
  for (let i = Math.max(0, afterLine - 1); i < lines.length; i++) {
    if (pattern.test(lines[i])) return i + 1;
  }
  for (let i = 0; i < Math.min(afterLine - 1, lines.length); i++) {
    if (pattern.test(lines[i])) return i + 1;
  }
  return Math.max(1, Math.min(afterLine, lines.length));
}

function findLiteralLine(lines: string[], literal: string, afterLine = 1): number {
  if (!literal) return Math.max(1, Math.min(afterLine, lines.length));
  const quoted = JSON.stringify(literal);
  for (let i = Math.max(0, afterLine - 1); i < lines.length; i++) {
    if (lines[i].includes(quoted) || lines[i].includes(literal)) return i + 1;
  }
  for (let i = 0; i < Math.min(afterLine - 1, lines.length); i++) {
    if (lines[i].includes(quoted) || lines[i].includes(literal)) return i + 1;
  }
  return Math.max(1, Math.min(afterLine, lines.length));
}

const SECRET_KEY_RE =
  /(?:api[_-]?key|secret|token|password|passwd|auth(?:orization)?|bearer|credential|private[_-]?key)/i;
const HARDCODED_SECRET_VALUE_RE =
  /(?:^sk-[a-zA-Z0-9_-]{10,}|^sk-ant-[a-zA-Z0-9_-]{8,}|^gh[pousr]_[A-Za-z0-9]{12,}|^xox[baprs]-[A-Za-z0-9-]{10,}|^pcsk_[A-Za-z0-9_-]{10,}|^AIza[0-9A-Za-z_-]{20,}|^Bearer\s+[A-Za-z0-9._-]{12,})/i;
const EMBEDDED_SECRET_VALUE_RE =
  /(?:sk-[a-zA-Z0-9_-]{10,}|sk-ant-[a-zA-Z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|pcsk_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,})/i;
const ENV_EXPANSION_RE = /^\$\{[A-Z0-9_]+(?::-[^}]*)?\}$/;

function extractEnvFallbackPayloads(val: string): string[] {
  const payloads: string[] = [];
  const re = /\$\{[A-Z0-9_]+:-([^}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(val)) !== null) {
    const fb = match[1].trim();
    if (fb) payloads.push(fb);
  }
  return payloads;
}

function isEnvExpansion(val: string): boolean {
  const trimmed = val.trim();
  if (ENV_EXPANSION_RE.test(trimmed)) return true;
  // Also allow "Bearer ${MY_TOKEN}" or "https://.../${API_KEY}" when no literal secret remains
  if (/\$\{[A-Z0-9_]+(?::-[^}]*)?\}/.test(trimmed)) {
    const stripped = trimmed.replace(/\$\{[A-Z0-9_]+(?::-[^}]*)?\}/g, '').trim();
    return stripped.length === 0 || /^(?:Bearer|Token|Basic)$/i.test(stripped);
  }
  return false;
}

function looksLikeHardcodedSecret(key: string, value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  // Inspect any `${VAR:-fallback}` default payloads first so literal credentials inside defaults are caught
  for (const fb of extractEnvFallbackPayloads(trimmed)) {
    if (HARDCODED_SECRET_VALUE_RE.test(fb) || EMBEDDED_SECRET_VALUE_RE.test(fb)) {
      return true;
    }
    if (
      SECRET_KEY_RE.test(key) &&
      fb.length >= 6 &&
      !/^(?:true|false|none|null|placeholder|changeme)$/i.test(fb)
    ) {
      return true;
    }
  }
  if (isEnvExpansion(trimmed)) return false;
  if (HARDCODED_SECRET_VALUE_RE.test(trimmed)) return true;
  if (
    SECRET_KEY_RE.test(key) &&
    trimmed.length >= 6 &&
    !/^(?:true|false|none|null|placeholder|changeme)$/i.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function looksLikeHardcodedArgSecret(arg: string): boolean {
  const trimmed = arg.trim();
  if (!trimmed) return false;
  for (const fb of extractEnvFallbackPayloads(trimmed)) {
    if (HARDCODED_SECRET_VALUE_RE.test(fb) || EMBEDDED_SECRET_VALUE_RE.test(fb)) {
      return true;
    }
  }
  if (isEnvExpansion(trimmed)) return false;
  return HARDCODED_SECRET_VALUE_RE.test(trimmed) || EMBEDDED_SECRET_VALUE_RE.test(trimmed);
}

// ============================================================================
// 1. CLAUDE.md Validator (`claude_md`)
// ============================================================================

const VAGUE_CLAUDE_MD_PATTERNS: Array<{ re: RegExp; hint: string }> = [
  {
    re: /\b(?:write clean code|follow best practices|be careful|do a good job|make sure everything works|be thorough)\b/i,
    hint: 'Replace vague advice with concrete, verifiable commands, file paths, or hard constraints.',
  },
];

const UNBOUNDED_CLAUDE_MD_PATTERNS: Array<{ re: RegExp; severity: 'error' | 'warning'; msg: string }> = [
  {
    re: /\b(?:bypass permission checks|disable all safety|ignore all errors|always approve everything|skip all tests)\b/i,
    severity: 'error',
    msg: 'Unsafe or unbounded instruction weakens code-enforced guardrails.',
  },
  {
    re: /\b(?:never ask for clarification|always rewrite the entire codebase)\b/i,
    severity: 'warning',
    msg: 'Unbounded instruction can cause runaway edits or silent wrong assumptions.',
  },
];

function validateClaudeMd(file: ConfigFileInput, format: ConfigFileFormat): ConfigDiagnostic[] {
  const diagnostics: ConfigDiagnostic[] = [];
  const lines = file.content.split(/\r?\n/);

  if (file.content.trim().length === 0) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'error',
      code: 'CLAUDE_MD_EMPTY',
      message: 'CLAUDE.md is empty; include concrete project commands, architecture pointers, or guardrails.',
      suggestion: 'Add concise Markdown sections (e.g., ## Commands, ## Architecture, ## Guardrails).',
    });
    return diagnostics;
  }

  let hasHeading = false;
  let hasConcreteRule = false;
  let inCodeFence = false;
  const positiveRules = new Map<string, number>();
  const negativeRules = new Map<string, number>();

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    if (/^#{1,6}\s+\S/.test(trimmed)) {
      hasHeading = true;
    }

    if (/^[-*]\s+\S/.test(trimmed) || /`[^`]+`/.test(trimmed)) {
      hasConcreteRule = true;
    }

    // Check @import path directives (line starting with @<target>; allow escaped spaces `\ `,
    // skip prose tags like `@note: ...` where `:` is not followed by `//`, `/`, or `\`)
    if (
      /^@/.test(trimmed) &&
      !/^@\w+\s*:(?!\/\/|[\\/])/.test(trimmed) &&
      !/(?<!\\)\s/.test(trimmed)
    ) {
      const target = trimmed.slice(1);
      if (!target) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: 'error',
          code: 'CLAUDE_MD_INVALID_IMPORT_PATH',
          message: 'Empty @import directive has no file path.',
          suggestion: 'Use a relative project path such as @docs/architecture.md.',
        });
      } else if (/^https?:\/\//i.test(target)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: 'error',
          code: 'CLAUDE_MD_REMOTE_IMPORT_UNSUPPORTED',
          message: `Remote URL @import "${trimmed}" is not supported in CLAUDE.md.`,
          suggestion: 'Reference a local relative Markdown file inside the repository.',
        });
      } else if (/(?:^[A-Za-z]:\\|\\(?!\s))/.test(target)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: 'error',
          code: 'CLAUDE_MD_INVALID_IMPORT_PATH',
          message: `Windows backslash separator in @import path "${trimmed}" fails to load.`,
          suggestion: 'Use forward slashes in a repository-relative path like @docs/conventions.md.',
        });
      } else if (/^(?:\/|[A-Za-z]:\/|\.\.\/\.\.\/)/.test(target)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: 'warning',
          code: 'CLAUDE_MD_EXTERNAL_IMPORT_PATH',
          message: `External or absolute @import path "${trimmed}" requires an interactive approval prompt and reduces team portability.`,
          suggestion: 'Prefer a repository-relative path like @docs/conventions.md when sharing instructions with a team.',
        });
      }
    }

    // Vague rules check
    for (const pat of VAGUE_CLAUDE_MD_PATTERNS) {
      if (pat.re.test(trimmed)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: 'warning',
          code: 'CLAUDE_MD_VAGUE_RULE',
          message: 'Rule is vague and non-verifiable; Claude performs best with concrete commands and constraints.',
          suggestion: pat.hint,
        });
      }
    }

    // Unbounded / unsafe rules check
    for (const pat of UNBOUNDED_CLAUDE_MD_PATTERNS) {
      if (pat.re.test(trimmed)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: pat.severity,
          code: 'CLAUDE_MD_UNBOUNDED_OR_UNSAFE_RULE',
          message: pat.msg,
          suggestion: 'Scope instructions explicitly and enforce hard security boundaries via hooks/permissions.',
        });
      }
    }

    // Simple contradiction detection (e.g., "Always run pnpm test" vs "Never run pnpm test")
    const alwaysMatch = trimmed.match(/\balways\s+(?:run|use)\s+([a-z0-9._-]+(?:\s+[a-z0-9._-]+)?)/i);
    if (alwaysMatch) {
      const subject = alwaysMatch[1].toLowerCase().trim();
      const negLine = negativeRules.get(subject);
      if (negLine !== undefined) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: 'error',
          code: 'CLAUDE_MD_CONTRADICTORY_RULES',
          message: `Directive "always ... ${subject}" contradicts negative directive on line ${negLine}.`,
          suggestion: 'Resolve conflicting rules so memory hierarchy instructions are unambiguous.',
        });
      }
      positiveRules.set(subject, lineNum);
    }

    const neverMatch = trimmed.match(
      /\b(?:never|do not|don't)\s+(?:run|use)\s+([a-z0-9._-]+(?:\s+[a-z0-9._-]+)?)/i
    );
    if (neverMatch) {
      const subject = neverMatch[1].toLowerCase().trim();
      const posLine = positiveRules.get(subject);
      if (posLine !== undefined) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: 'error',
          code: 'CLAUDE_MD_CONTRADICTORY_RULES',
          message: `Directive "never/do not ... ${subject}" contradicts positive directive on line ${posLine}.`,
          suggestion: 'Keep one authoritative instruction or scope exceptions into .claude/rules/*.md.',
        });
      }
      negativeRules.set(subject, lineNum);
    }
  }

  if (!hasHeading) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'warning',
      code: 'CLAUDE_MD_NO_STRUCTURE',
      message: 'CLAUDE.md lacks Markdown headings for clear memory hierarchy organization.',
      suggestion: 'Organize project memory with concise headings such as ## Commands and ## Architecture.',
    });
  }

  if (!hasConcreteRule) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'info',
      code: 'CLAUDE_MD_NO_ACTIONABLE_RULES',
      message: 'No bulleted rules or inline command snippets detected.',
      suggestion: 'Include concrete commands (e.g., `pnpm test`) and explicit verification criteria.',
    });
  }

  const approxTokens = Math.ceil(file.content.length / 4);
  if (file.content.length > 8_000 || lines.length > 200) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'warning',
      code: 'CLAUDE_MD_TOKEN_BLOAT',
      message: `CLAUDE.md is large (~${approxTokens} tokens, ${lines.length} lines) and loads on every session start.`,
      suggestion:
        'Move path-specific rules into .claude/rules/*.md with `paths:` frontmatter or on-demand workflows into skills (note: @import organizes files but does not reduce startup context).',
    });
  }

  return diagnostics;
}

// ============================================================================
// 2. .claude/rules/*.md Validator (`rules_md`)
// ============================================================================

function hasUnbalancedBrackets(glob: string): boolean {
  let square = 0;
  let curly = 0;
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '[') square += 1;
    else if (ch === ']') {
      square -= 1;
      if (square < 0) return true;
    } else if (ch === '{') curly += 1;
    else if (ch === '}') {
      curly -= 1;
      if (curly < 0) return true;
    }
  }
  return square !== 0 || curly !== 0;
}

function splitCommaSeparatedGlobs(raw: string): string[] {
  const parts: string[] = [];
  let current = '';
  let curlyDepth = 0;
  let squareDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') curlyDepth += 1;
    else if (ch === '}' && curlyDepth > 0) curlyDepth -= 1;
    else if (ch === '[') squareDepth += 1;
    else if (ch === ']' && squareDepth > 0) squareDepth -= 1;

    if (ch === ',' && curlyDepth === 0 && squareDepth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current.trim());
  return parts;
}

function validateRulesMd(file: ConfigFileInput, format: ConfigFileFormat): ConfigDiagnostic[] {
  const diagnostics: ConfigDiagnostic[] = [];
  const lines = file.content.split(/\r?\n/);

  if (file.content.trim().length === 0) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'error',
      code: 'RULES_MD_EMPTY',
      message: 'Rule file is empty.',
      suggestion: 'Add optional YAML frontmatter with `paths:` globs followed by actionable Markdown rules.',
    });
    return diagnostics;
  }

  let bodyStartLineIndex = 0;

  if (lines[0].trim() === '---') {
    let closingIndex = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') {
        closingIndex = i;
        break;
      }
    }

    if (closingIndex === -1) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: 1,
        severity: 'error',
        code: 'RULES_MD_UNCLOSED_FRONTMATTER',
        message: 'YAML frontmatter starts with "---" on line 1 but is never closed.',
        suggestion: 'Add a closing "---" line after the frontmatter fields.',
      });
      return diagnostics;
    }

    const frontmatterLines = lines.slice(1, closingIndex);
    const frontmatterRaw = frontmatterLines.join('\n');
    bodyStartLineIndex = closingIndex + 1;

    let parsedFrontmatter: unknown;
    try {
      parsedFrontmatter = parseYaml(frontmatterRaw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid YAML frontmatter';
      const lineMatch = msg.match(/line\s+(\d+)/i);
      const errLine = lineMatch ? Number(lineMatch[1]) + 1 : 2;
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: Math.min(lines.length, Math.max(2, errLine)),
        severity: 'error',
        code: 'RULES_MD_INVALID_FRONTMATTER_YAML',
        message: `Invalid YAML frontmatter: ${msg}`,
        suggestion: 'Fix YAML indentation and quote glob strings containing `*` or `{}`.',
      });
      parsedFrontmatter = null;
    }

    if (parsedFrontmatter !== null && parsedFrontmatter !== undefined) {
      if (!isPlainObject(parsedFrontmatter)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: 2,
          severity: 'error',
          code: 'RULES_MD_INVALID_FRONTMATTER_YAML',
          message: 'YAML frontmatter must be a mapping (e.g., `paths: ["src/**/*.ts"]`).',
        });
      } else {
        if ('globs' in parsedFrontmatter) {
          const globKeyLine = findLiteralLine(lines.slice(0, closingIndex + 1), 'globs:', 2);
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: globKeyLine,
            severity: 'warning',
            code: 'RULES_MD_USE_PATHS_KEY',
            message: 'Claude Code `.claude/rules/*.md` uses `paths:` rather than `globs:` for path-scoped rules.',
            suggestion: 'Remove `globs:` and declare all globs under `paths:` in YAML frontmatter.',
          });
        }

        if ('paths' in parsedFrontmatter) {
          const pathsLine = findLiteralLine(lines.slice(0, closingIndex + 1), 'paths:', 2);
          const rawPaths = parsedFrontmatter.paths;
          let pathEntries: unknown[] | null = null;
          if (Array.isArray(rawPaths)) {
            pathEntries = rawPaths;
          } else if (typeof rawPaths === 'string' && rawPaths.trim().length > 0) {
            pathEntries = splitCommaSeparatedGlobs(rawPaths);
          }

          if (!pathEntries || pathEntries.length === 0) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: pathsLine,
              severity: 'error',
              code: 'RULES_MD_INVALID_PATHS_TYPE',
              message: '`paths:` must be a non-empty YAML list or comma-separated string of glob patterns.',
              suggestion: 'Provide one or more globs, e.g., `paths:\n  - "src/api/**/*.ts"` or `paths: "src/api/**/*.ts"`.',
            });
          } else {
            for (const item of pathEntries) {
              if (typeof item !== 'string' || item.trim().length === 0) {
                diagnostics.push({
                  fileId: file.fileId,
                  path: file.path,
                  format,
                  line: pathsLine,
                  severity: 'error',
                  code: 'RULES_MD_MALFORMED_GLOB',
                  message: 'Each entry in `paths:` must be a non-empty glob string.',
                });
                continue;
              }
              const glob = item.trim();
              const globLine = findLiteralLine(lines.slice(0, closingIndex + 1), glob, pathsLine);

              if (
                hasUnbalancedBrackets(glob) ||
                glob.includes('\\') ||
                glob.includes('***')
              ) {
                diagnostics.push({
                  fileId: file.fileId,
                  path: file.path,
                  format,
                  line: globLine,
                  severity: 'error',
                  code: 'RULES_MD_MALFORMED_GLOB',
                  message: `Malformed path glob "${glob}" (unbalanced brackets, backslashes, or invalid wildcard).`,
                  suggestion: 'Use forward-slash globs with balanced syntax like "src/lib/**/*.ts" (a leading "/" like "/*.md" anchors to the base folder).',
                });
              } else if (
                glob === '*' ||
                glob === '**' ||
                glob === '**/*' ||
                glob === '**/*.*' ||
                glob === './**/*'
              ) {
                diagnostics.push({
                  fileId: file.fileId,
                  path: file.path,
                  format,
                  line: globLine,
                  severity: 'warning',
                  code: 'RULES_MD_OVERLY_BROAD_GLOB',
                  message: `Overly broad glob "${glob}" matches every file in the repository.`,
                  suggestion: 'Narrow `paths:` to a specific subtree/extension or omit `paths:` for an unconditional rule.',
                });
              }
            }
          }
        }
      }
    }
  }

  const bodyContent = lines.slice(bodyStartLineIndex).join('\n').trim();
  if (bodyContent.length === 0) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: Math.min(lines.length, bodyStartLineIndex + 1),
      severity: 'error',
      code: 'RULES_MD_MISSING_BODY',
      message: 'Rule file has no Markdown rule body after frontmatter.',
      suggestion: 'Add concrete, path-scoped instructions below the closing "---" delimiter.',
    });
  } else if (bodyContent.length < 15) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: Math.min(lines.length, bodyStartLineIndex + 1),
      severity: 'warning',
      code: 'RULES_MD_VAGUE_BODY',
      message: 'Rule body is very short and may lack actionable context.',
    });
  }

  return diagnostics;
}

// ============================================================================
// 3. .mcp.json Validator (`mcp_json`)
// ============================================================================

function validateMcpServersMap(params: {
  file: ConfigFileInput;
  format: ConfigFileFormat;
  lines: string[];
  mcpServers: unknown;
  parentLine: number;
}): ConfigDiagnostic[] {
  const { file, format, lines, mcpServers, parentLine } = params;
  const diagnostics: ConfigDiagnostic[] = [];

  if (!isPlainObject(mcpServers)) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: parentLine,
      severity: 'error',
      code: 'MCP_JSON_MISSING_MCP_SERVERS',
      message: '`mcpServers` must be a JSON object mapping server names to server definitions.',
      suggestion: 'Define `"mcpServers": { "server-name": { "command": "...", "args": [...] } }`.',
    });
    return diagnostics;
  }

  const serverEntries = Object.entries(mcpServers);
  if (serverEntries.length === 0) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: parentLine,
      severity: 'warning',
      code: 'MCP_JSON_EMPTY_SERVERS',
      message: '`mcpServers` is empty; no MCP servers are configured.',
    });
    return diagnostics;
  }

  for (const [serverName, rawServer] of serverEntries) {
    const serverLine = findJsonKeyLine(lines, serverName, parentLine);
    if (!isPlainObject(rawServer)) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: serverLine,
        severity: 'error',
        code: 'MCP_JSON_INVALID_SERVER_ENTRY',
        message: `MCP server "${serverName}" must be a JSON object.`,
      });
      continue;
    }

    const hasCommand = typeof rawServer.command === 'string' && rawServer.command.trim().length > 0;
    const hasUrl = typeof rawServer.url === 'string' && rawServer.url.trim().length > 0;

    if (!hasCommand && !hasUrl) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: serverLine,
        severity: 'error',
        code: 'MCP_JSON_MISSING_TRANSPORT',
        message: `MCP server "${serverName}" must specify either "command" (stdio) or "url" (http/streamable-http/sse/ws).`,
        suggestion: 'Add `"command": "npx", "args": [...]` for stdio or `"type": "http", "url": "https://..."`.',
      });
    } else if (hasCommand && hasUrl) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: serverLine,
        severity: 'error',
        code: 'MCP_JSON_AMBIGUOUS_TRANSPORT',
        message: `MCP server "${serverName}" specifies both "command" and "url" (dual transport is invalid).`,
        suggestion: 'Keep only one transport definition per server entry: either `"command"` (stdio) or `"type"` + `"url"` (remote).',
      });
    }

    const VALID_MCP_REMOTE_TYPES = new Set(['http', 'streamable-http', 'sse', 'ws']);
    const hasExplicitType = 'type' in rawServer && rawServer.type !== undefined;
    if (hasUrl && !hasCommand && !hasExplicitType) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: findJsonKeyLine(lines, 'url', serverLine),
        severity: 'error',
        code: 'MCP_JSON_MISSING_TYPE_FOR_URL',
        message: `MCP server "${serverName}" has a "url" but no "type"; add "type": "http" (or "sse" / "ws") to this entry.`,
        suggestion: 'Specify `"type": "http"` (or `"streamable-http"`, `"sse"`, `"ws"`) alongside `"url"`.',
      });
    }

    if (hasExplicitType) {
      const t = rawServer.type;
      const typeLine = findJsonKeyLine(lines, 'type', serverLine);
      if (t !== 'stdio' && (typeof t !== 'string' || !VALID_MCP_REMOTE_TYPES.has(t))) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: typeLine,
          severity: 'warning',
          code: 'MCP_JSON_UNKNOWN_TYPE',
          message: `MCP server "${serverName}" has unrecognized transport type "${String(t)}".`,
          suggestion: 'Use "stdio", "http", "streamable-http", "sse", or "ws".',
        });
      } else if (t === 'stdio' && hasUrl && !hasCommand) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: typeLine,
          severity: 'error',
          code: 'MCP_JSON_TRANSPORT_TYPE_MISMATCH',
          message: `MCP server "${serverName}" declares "type": "stdio" but provides "url" instead of "command".`,
          suggestion: 'Use `"command"` for stdio servers or change `"type"` to `"http"`, `"sse"`, or `"ws"` for remote URLs.',
        });
      } else if (typeof t === 'string' && VALID_MCP_REMOTE_TYPES.has(t) && hasCommand && !hasUrl) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: typeLine,
          severity: 'error',
          code: 'MCP_JSON_TRANSPORT_TYPE_MISMATCH',
          message: `MCP server "${serverName}" declares "type": "${t}" but provides "command" instead of "url".`,
          suggestion: `Provide a remote "url" for "${t}" or change "type" to "stdio" for local "command" servers.`,
        });
      }
    }

    if ('args' in rawServer) {
      if (
        !Array.isArray(rawServer.args) ||
        !rawServer.args.every((item) => typeof item === 'string')
      ) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: findJsonKeyLine(lines, 'args', serverLine),
          severity: 'error',
          code: 'MCP_JSON_INVALID_ARGS',
          message: `MCP server "${serverName}" "args" must be an array of strings.`,
        });
      } else {
        for (const arg of rawServer.args) {
          if (looksLikeHardcodedArgSecret(arg)) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: findLiteralLine(lines, arg, serverLine),
              severity: 'error',
              code: 'MCP_JSON_HARDCODED_SECRET',
              message: `MCP server "${serverName}" passes a hardcoded secret token inside "args".`,
              suggestion: 'Use `${ENV_VAR}` expansion (without literal secret defaults) instead of embedding credentials in .mcp.json.',
            });
          }
        }
      }
    }

    if (hasUrl) {
      const urlVal = (rawServer.url as string).trim();
      const urlLine = findJsonKeyLine(lines, 'url', serverLine);
      const isWs = rawServer.type === 'ws';
      const urlRe = isWs
        ? /^(?:wss?:\/\/|\$\{[A-Z0-9_]+(?::-[^}]*)?\})/i
        : /^(?:https?:\/\/|\$\{[A-Z0-9_]+(?::-[^}]*)?\})/i;
      if (!urlRe.test(urlVal)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: urlLine,
          severity: 'error',
          code: 'MCP_JSON_INVALID_URL',
          message: `MCP server "${serverName}" has invalid URL "${urlVal}".`,
          suggestion: isWs
            ? 'Use a wss:// URL or `${MCP_SERVER_URL}` environment expansion.'
            : 'Use an https:// URL or `${MCP_SERVER_URL}` environment expansion.',
        });
      }
    }

    for (const containerKey of ['env', 'headers'] as const) {
      if (!(containerKey in rawServer)) continue;
      const containerVal = rawServer[containerKey];
      const containerLine = findJsonKeyLine(lines, containerKey, serverLine);
      if (!isPlainObject(containerVal)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: containerLine,
          severity: 'error',
          code: 'MCP_JSON_INVALID_ENV_OR_HEADERS',
          message: `MCP server "${serverName}" "${containerKey}" must be a key-value string object.`,
        });
        continue;
      }

      for (const [k, v] of Object.entries(containerVal)) {
        const entryLine = findJsonKeyLine(lines, k, containerLine);
        if (typeof v !== 'string') {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: entryLine,
            severity: 'error',
            code: 'MCP_JSON_INVALID_ENV_OR_HEADERS',
            message: `MCP "${containerKey}.${k}" must be a string.`,
          });
          continue;
        }
        if (looksLikeHardcodedSecret(k, v)) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: entryLine,
            severity: 'error',
            code: 'MCP_JSON_HARDCODED_SECRET',
            message: `Hardcoded credential detected in "${serverName}.${containerKey}.${k}".`,
            suggestion: `Replace the literal credential with "\${${k.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}}" environment variable expansion.`,
          });
        }
      }
    }
  }

  return diagnostics;
}

function validateMcpJson(file: ConfigFileInput, format: ConfigFileFormat): ConfigDiagnostic[] {
  const parsed = parseJsonWithLineInfo(file.content);
  if (!parsed.ok) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: parsed.line,
        column: parsed.column,
        severity: 'error',
        code: 'MCP_JSON_SYNTAX_ERROR',
        message: `Invalid JSON syntax: ${parsed.message}`,
      },
    ];
  }

  const lines = file.content.split(/\r?\n/);
  if (!isPlainObject(parsed.value)) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: 1,
        severity: 'error',
        code: 'MCP_JSON_ROOT_NOT_OBJECT',
        message: '.mcp.json root must be a JSON object containing `mcpServers`.',
      },
    ];
  }

  if (!('mcpServers' in parsed.value)) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: 1,
        severity: 'error',
        code: 'MCP_JSON_MISSING_MCP_SERVERS',
        message: 'Missing required top-level `mcpServers` object.',
        suggestion: 'Wrap MCP server definitions inside `{ "mcpServers": { ... } }`.',
      },
    ];
  }

  const mcpLine = findJsonKeyLine(lines, 'mcpServers', 1);
  return validateMcpServersMap({
    file,
    format,
    lines,
    mcpServers: parsed.value.mcpServers,
    parentLine: mcpLine,
  });
}

// ============================================================================
// 5. Hooks JSON Validator (`hooks_json`, also reused inside `settings_json`)
// ============================================================================

function validateHooksMap(params: {
  file: ConfigFileInput;
  format: ConfigFileFormat;
  lines: string[];
  hooksObj: Record<string, unknown>;
  parentLine: number;
}): ConfigDiagnostic[] {
  const { file, format, lines, hooksObj, parentLine } = params;
  const diagnostics: ConfigDiagnostic[] = [];
  const entries = Object.entries(hooksObj);

  if (entries.length === 0) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: parentLine,
      severity: 'warning',
      code: 'HOOKS_EMPTY_CONFIG',
      message: 'No lifecycle hook events are registered.',
      suggestion: 'Register events such as PreToolUse, PostToolUse, SessionStart, or Stop.',
    });
    return diagnostics;
  }

  for (const [eventName, rawEventRules] of entries) {
    const eventLine = findJsonKeyLine(lines, eventName, parentLine);
    const isPreToolLikeEvent =
      eventName === 'PreToolUse' ||
      (!VALID_HOOK_LIFECYCLE_EVENTS.has(eventName) && /(?:pre|before).*tool/i.test(eventName));
    if (!VALID_HOOK_LIFECYCLE_EVENTS.has(eventName)) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: eventLine,
        severity: 'error',
        code: 'HOOKS_INVALID_EVENT_NAME',
        message: `Unknown hook lifecycle event "${eventName}".`,
        suggestion:
          'Use a valid Claude Code lifecycle event such as PreToolUse, PostToolUse, PostToolUseFailure, SessionStart, Stop, PreCompact, or PostCompact (all 35 official lifecycle events are supported).',
      });
    }

    if (!Array.isArray(rawEventRules)) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: eventLine,
        severity: 'error',
        code: 'HOOKS_EVENT_NOT_ARRAY',
        message: `Hook event "${eventName}" must map to an array of matcher rules.`,
      });
      continue;
    }

    for (let idx = 0; idx < rawEventRules.length; idx++) {
      const rule = rawEventRules[idx];
      if (!isPlainObject(rule)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: eventLine,
          severity: 'error',
          code: 'HOOKS_INVALID_RULE_ENTRY',
          message: `Entry #${idx + 1} under "${eventName}" must be a JSON object.`,
        });
        continue;
      }

      let ruleAnchorLine = eventLine;
      if ('matcher' in rule && rule.matcher !== undefined) {
        const matcherLine = findJsonKeyLine(lines, 'matcher', eventLine);
        ruleAnchorLine = matcherLine;
        if (typeof rule.matcher !== 'string') {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: matcherLine,
            severity: 'error',
            code: 'HOOKS_INVALID_MATCHER_TYPE',
            message: `Hook matcher under "${eventName}" must be a string regex or tool name.`,
          });
        } else {
          try {
            // Verify matcher compiles as a valid JS/RegExp pattern
            new RegExp(rule.matcher);
          } catch (err) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: findLiteralLine(lines, rule.matcher, matcherLine),
              severity: 'error',
              code: 'HOOKS_INVALID_MATCHER_REGEX',
              message: `Invalid matcher regex "${rule.matcher}": ${err instanceof Error ? err.message : 'syntax error'}.`,
              suggestion: 'Fix regex syntax (e.g., "^process_refund$" or "Bash|Write").',
            });
          }

          if (
            (rule.matcher.trim() === '.*' || rule.matcher.trim() === '*') &&
            isPreToolLikeEvent
          ) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: findLiteralLine(lines, rule.matcher, matcherLine),
              severity: 'warning',
              code: 'HOOKS_OVERLY_BROAD_MATCHER',
              message: `Overly broad ${eventName} matcher "${rule.matcher}" runs on every tool invocation.`,
              suggestion: 'Narrow matcher to specific high-risk tools (e.g., "^process_refund$" or "Bash").',
            });
          }
        }
      }

      // Support nested `hooks: [...]` (standard Claude Code format) or inline `{ type, command }`
      const handlers: unknown[] = Array.isArray(rule.hooks)
        ? rule.hooks
        : 'type' in rule || 'command' in rule
          ? [rule]
          : [];

      if (handlers.length === 0) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: ruleAnchorLine,
          severity: 'error',
          code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
          message: `Hook rule under "${eventName}" must contain a non-empty "hooks" array with type and command.`,
          suggestion: 'Add `"hooks": [{ "type": "command", "command": "node scripts/hook.js" }]`.',
        });
        continue;
      }

      for (const rawHandler of handlers) {
        if (!isPlainObject(rawHandler)) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: ruleAnchorLine,
            severity: 'error',
            code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
            message: `Hook handler under "${eventName}" must be an object with "type" and "command".`,
          });
          continue;
        }

        const handlerType = rawHandler.type;
        const typeLine = findJsonKeyLine(lines, 'type', ruleAnchorLine);
        if (typeof handlerType !== 'string' || !handlerType.trim()) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: ruleAnchorLine,
            severity: 'error',
            code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
            message: `Hook handler under "${eventName}" is missing required "type" ("command" | "http" | "mcp_tool" | "prompt" | "agent").`,
          });
          continue;
        }

        if (
          handlerType !== 'command' &&
          handlerType !== 'http' &&
          handlerType !== 'mcp_tool' &&
          handlerType !== 'prompt' &&
          handlerType !== 'agent'
        ) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: typeLine,
            severity: 'error',
            code: 'HOOKS_INVALID_HANDLER_TYPE',
            message: `Unsupported hook handler type "${handlerType}".`,
            suggestion: 'Use "command", "http", "mcp_tool", "prompt", or "agent".',
          });
        }

        if (handlerType === 'command') {
          const cmd = rawHandler.command;
          if (typeof cmd !== 'string' || cmd.trim().length === 0) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: typeLine,
              severity: 'error',
              code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
              message: `Command hook under "${eventName}" is missing a non-empty "command" string.`,
              suggestion: 'Specify an executable command that returns exit code 2 or JSON `hookSpecificOutput`.',
            });
          } else if (isPreToolLikeEvent) {
            const trimmedCmd = cmd.trim();
            const cmdLine = findLiteralLine(lines, trimmedCmd, typeLine);
            const looksLikeLoggingOnly =
              /^echo\b/i.test(trimmedCmd) &&
              !/permissionDecision|hookSpecificOutput|exit\s+2/i.test(trimmedCmd);
            if (looksLikeLoggingOnly) {
              diagnostics.push({
                fileId: file.fileId,
                path: file.path,
                format,
                line: cmdLine,
                severity: 'warning',
                code: 'HOOKS_NON_DETERMINISTIC_PRETOOL',
                message: `${eventName} echo command only logs text and does not block or allow the tool call.`,
                suggestion:
                  'Return exit code 2 or emit JSON `hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" }` from a script.',
              });
            }
          }
        } else if (handlerType === 'http') {
          const url = rawHandler.url;
          if (typeof url !== 'string' || url.trim().length === 0) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: typeLine,
              severity: 'error',
              code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
              message: `HTTP hook under "${eventName}" is missing a non-empty "url" string.`,
              suggestion: 'Specify an `https://` endpoint URL or `${ENV_VAR}` placeholder.',
            });
          } else if (!/^(?:https?:\/\/|\$\{[A-Z0-9_]+(?::-[^}]*)?\})/i.test(url.trim())) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: findJsonKeyLine(lines, 'url', typeLine),
              severity: 'error',
              code: 'HOOKS_INVALID_URL',
              message: `HTTP hook under "${eventName}" has invalid URL "${url.trim()}".`,
              suggestion: 'Use an `http://` or `https://` URL (or `${ENV_VAR}` expansion).',
            });
          }
        } else if (handlerType === 'mcp_tool') {
          const server = rawHandler.server;
          const tool = rawHandler.tool;
          if (
            typeof server !== 'string' ||
            server.trim().length === 0 ||
            typeof tool !== 'string' ||
            tool.trim().length === 0
          ) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: typeLine,
              severity: 'error',
              code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
              message: `MCP tool hook under "${eventName}" requires both non-empty "server" and "tool" strings.`,
              suggestion: 'Specify `"server": "<mcp-server-name>"` and `"tool": "<tool-name>"`.',
            });
          }
        } else if (handlerType === 'prompt' || handlerType === 'agent') {
          if (typeof rawHandler.prompt !== 'string' || rawHandler.prompt.trim().length === 0) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: typeLine,
              severity: 'error',
              code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
              message: `${handlerType === 'agent' ? 'Agent' : 'Prompt'} hook under "${eventName}" is missing a non-empty "prompt" string.`,
            });
          }
        }

        if ('timeout' in rawHandler && rawHandler.timeout !== undefined) {
          if (typeof rawHandler.timeout !== 'number' || !Number.isFinite(rawHandler.timeout) || rawHandler.timeout <= 0) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: findJsonKeyLine(lines, 'timeout', typeLine),
              severity: 'error',
              code: 'HOOKS_INVALID_TIMEOUT',
              message: 'Hook "timeout" must be a positive number.',
            });
          }
        }
      }
    }
  }

  return diagnostics;
}

function validateHooksJson(file: ConfigFileInput, format: ConfigFileFormat): ConfigDiagnostic[] {
  const parsed = parseJsonWithLineInfo(file.content);
  if (!parsed.ok) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: parsed.line,
        column: parsed.column,
        severity: 'error',
        code: 'HOOKS_JSON_SYNTAX_ERROR',
        message: `Invalid JSON syntax: ${parsed.message}`,
      },
    ];
  }

  if (!isPlainObject(parsed.value)) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: 1,
        severity: 'error',
        code: 'HOOKS_JSON_ROOT_NOT_OBJECT',
        message: 'Hooks configuration must be a JSON object.',
      },
    ];
  }

  const lines = file.content.split(/\r?\n/);
  if ('hooks' in parsed.value) {
    const hooksLine = findJsonKeyLine(lines, 'hooks', 1);
    if (!isPlainObject(parsed.value.hooks)) {
      return [
        {
          fileId: file.fileId,
          path: file.path,
          format,
          line: hooksLine,
          severity: 'error',
          code: 'HOOKS_JSON_ROOT_NOT_OBJECT',
          message: '`hooks` property must be an object mapping lifecycle event names to rule arrays.',
        },
      ];
    }
    return validateHooksMap({
      file,
      format,
      lines,
      hooksObj: parsed.value.hooks,
      parentLine: hooksLine,
    });
  }

  return validateHooksMap({
    file,
    format,
    lines,
    hooksObj: parsed.value,
    parentLine: 1,
  });
}

// ============================================================================
// 4. ~/.claude.json & .claude/settings*.json Validator (`claude_json` / `settings_json`)
// ============================================================================

const RECOGNIZED_SETTINGS_KEYS = new Set([
  'permissions',
  'hooks',
  'env',
  'mcpServers',
  'model',
  'allowedTools',
  'disallowedTools',
  'enableAllProjectMcpServers',
  'enabledMcpjsonServers',
  'disabledMcpjsonServers',
  'cleanupPeriodDays',
  'includeCoAuthoredBy',
  'statusLine',
  'sandbox',
  'projects',
  'theme',
]);

const DANGEROUS_ALLOW_PATTERNS: RegExp[] = [
  /^Bash\(\s*\*\s*\)$/i,
  /^Bash\(\s*\*\s+\*\s*\)$/i,
  /^Bash$/i,
  /^Bash\(\s*rm\s+-rf/i,
  /^Bash\(\s*sudo\b/i,
  /^Bash\(.*\|\s*(?:sh|bash)\b/i,
  /^\*$/,
];

function validateSettingsOrClaudeJson(
  file: ConfigFileInput,
  format: ConfigFileFormat
): ConfigDiagnostic[] {
  const parsed = parseJsonWithLineInfo(file.content);
  if (!parsed.ok) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: parsed.line,
        column: parsed.column,
        severity: 'error',
        code: 'SETTINGS_JSON_SYNTAX_ERROR',
        message: `Invalid JSON syntax: ${parsed.message}`,
      },
    ];
  }

  if (!isPlainObject(parsed.value)) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: 1,
        severity: 'error',
        code: 'SETTINGS_JSON_ROOT_NOT_OBJECT',
        message: 'Settings file root must be a JSON object.',
      },
    ];
  }

  const diagnostics: ConfigDiagnostic[] = [];
  const lines = file.content.split(/\r?\n/);
  const root = parsed.value;

  const hasRecognized = Object.keys(root).some((k) => RECOGNIZED_SETTINGS_KEYS.has(k));
  if (!hasRecognized) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'warning',
      code: 'SETTINGS_UNRECOGNIZED_SCHEMA',
      message: 'No recognized Claude Code settings keys (`permissions`, `hooks`, `env`, `mcpServers`) found.',
    });
  }

  if ('permissions' in root) {
    const permLine = findJsonKeyLine(lines, 'permissions', 1);
    if (!isPlainObject(root.permissions)) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: permLine,
        severity: 'error',
        code: 'SETTINGS_PERMISSIONS_INVALID',
        message: '`permissions` must be a JSON object containing `allow`, `deny`, and/or `ask` arrays.',
      });
    } else {
      const perms = root.permissions;
      if (perms.defaultMode === 'bypassPermissions') {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: findJsonKeyLine(lines, 'defaultMode', permLine),
          severity: 'error',
          code: 'SETTINGS_UNGUARDED_BYPASS_MODE',
          message: 'Unguarded `defaultMode: "bypassPermissions"` disables interactive permission gates.',
          suggestion: 'Use scoped `permissions.allow` + explicit `permissions.deny` rules instead of global bypass.',
        });
      }

      const allowSet = new Set<string>();
      const denySet = new Set<string>();

      for (const bucket of ['allow', 'deny', 'ask'] as const) {
        if (!(bucket in perms)) continue;
        const bucketLine = findJsonKeyLine(lines, bucket, permLine);
        const rawList = perms[bucket];
        if (!Array.isArray(rawList) || !rawList.every((v) => typeof v === 'string' && v.trim().length > 0)) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: bucketLine,
            severity: 'error',
            code: 'SETTINGS_PERMISSION_LIST_INVALID',
            message: `\`permissions.${bucket}\` must be an array of non-empty permission rule strings.`,
          });
          continue;
        }

        for (const rule of rawList) {
          const trimmedRule = rule.trim();
          const ruleLine = findLiteralLine(lines, trimmedRule, bucketLine);
          if (bucket === 'allow') {
            allowSet.add(trimmedRule);
            if (DANGEROUS_ALLOW_PATTERNS.some((re) => re.test(trimmedRule))) {
              diagnostics.push({
                fileId: file.fileId,
                path: file.path,
                format,
                line: ruleLine,
                severity: 'error',
                code: 'SETTINGS_DANGEROUS_WILDCARD_ALLOW',
                message: `Dangerous wildcard shell permission "${trimmedRule}" in \`permissions.allow\`.`,
                suggestion: 'Scope shell allows to safe command prefixes (e.g., "Bash(pnpm test *)") and pair with explicit `deny` rules.',
              });
            }
          } else if (bucket === 'deny') {
            denySet.add(trimmedRule);
          }
        }
      }

      for (const overlap of allowSet) {
        if (denySet.has(overlap)) {
          const denyLine = findJsonKeyLine(lines, 'deny', permLine);
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: findLiteralLine(lines, overlap, denyLine),
            severity: 'warning',
            code: 'SETTINGS_ALLOW_DENY_OVERLAP',
            message: `Permission rule "${overlap}" appears in both \`allow\` and \`deny\` (\`deny\` always wins).`,
            suggestion: 'Remove the conflicting rule from `allow` to keep policy intent clear.',
          });
        }
      }
    }
  }

  if ('hooks' in root) {
    const hooksLine = findJsonKeyLine(lines, 'hooks', 1);
    if (!isPlainObject(root.hooks)) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: hooksLine,
        severity: 'error',
        code: 'HOOKS_JSON_ROOT_NOT_OBJECT',
        message: '`hooks` must be an object mapping lifecycle event names to rule arrays.',
      });
    } else {
      diagnostics.push(
        ...validateHooksMap({
          file,
          format,
          lines,
          hooksObj: root.hooks,
          parentLine: hooksLine,
        })
      );
    }
  }

  if ('env' in root) {
    const envLine = findJsonKeyLine(lines, 'env', 1);
    if (!isPlainObject(root.env)) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: envLine,
        severity: 'error',
        code: 'SETTINGS_ENV_INVALID',
        message: '`env` must be an object mapping environment variable names to string values.',
      });
    } else {
      for (const [k, v] of Object.entries(root.env)) {
        const keyLine = findJsonKeyLine(lines, k, envLine);
        if (typeof v !== 'string') {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: keyLine,
            severity: 'error',
            code: 'SETTINGS_ENV_INVALID',
            message: `Environment variable "${k}" must have a string value.`,
          });
        } else if (looksLikeHardcodedSecret(k, v)) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: keyLine,
            severity: 'error',
            code: 'SETTINGS_HARDCODED_SECRET',
            message: `Hardcoded secret detected in \`env.${k}\`.`,
            suggestion: 'Keep credentials out of shared settings files; inject them via process environment or `.claude/settings.local.json`.',
          });
        }
      }
    }
  }

  if ('mcpServers' in root) {
    const mcpLine = findJsonKeyLine(lines, 'mcpServers', 1);
    diagnostics.push(
      ...validateMcpServersMap({
        file,
        format,
        lines,
        mcpServers: root.mcpServers,
        parentLine: mcpLine,
      })
    );
  }

  return diagnostics;
}

// ============================================================================
// 6. REVIEW.md Validator (`review_md`)
// ============================================================================

function validateReviewMd(file: ConfigFileInput, format: ConfigFileFormat): ConfigDiagnostic[] {
  const diagnostics: ConfigDiagnostic[] = [];
  const lines = file.content.split(/\r?\n/);

  if (file.content.trim().length === 0) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'error',
      code: 'REVIEW_MD_EMPTY',
      message: 'REVIEW.md is empty.',
      suggestion: 'Define blocking severity criteria, scope boundaries, and false-positive guardrails.',
    });
    return diagnostics;
  }

  const lower = file.content.toLowerCase();

  const hasSeverityCriteria =
    /\b(?:blocking|non-blocking|must[- ]fix|severity|critical|high[- ]severity|p0|p1|advisory|blocker|what important means)\b/.test(
      lower
    ) || (/\bimportant\b/.test(lower) && /\bnits?\b/.test(lower));
  if (!hasSeverityCriteria) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'error',
      code: 'REVIEW_MD_MISSING_SEVERITY_CRITERIA',
      message: 'REVIEW.md lacks structured severity or blocking vs advisory review criteria.',
      suggestion: 'Explicitly define what blocks merge (e.g., Important/blocking security, correctness, data loss) versus advisory Nit suggestions.',
    });
  }

  const hasScopeBoundaries =
    /\b(?:scope|in[- ]scope|out[- ]of[- ]scope|ignore|skip|generated|lockfile|migrations|always check|paths)\b/.test(
      lower
    );
  if (!hasScopeBoundaries) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'warning',
      code: 'REVIEW_MD_MISSING_SCOPE_BOUNDARIES',
      message: 'REVIEW.md does not specify explicit review scope boundaries.',
      suggestion: 'Document which directories/areas to inspect and which files (e.g., generated artifacts, lockfiles) to skip.',
    });
  }

  const hasFalsePositiveGuardrails =
    /\b(?:false[- ]positive|do not flag|don't flag|do not report|don't report|do not comment on style|avoid nit|cap (?:the )?nits|at most \w+ nits|file:line|citation|linter|formatter|eslint|prettier|ci already enforces|backed by evidence|concrete (?:code )?evidence|evidence|verify before)\b/.test(
      lower
    );
  if (!hasFalsePositiveGuardrails) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 1,
      severity: 'warning',
      code: 'REVIEW_MD_MISSING_FALSE_POSITIVE_GUARDRAILS',
      message: 'REVIEW.md lacks false-positive guardrails to keep automated reviews high-signal.',
      suggestion: 'Instruct reviewers to cite concrete file:line evidence and skip style/formatting nits handled by linters.',
    });
  }

  const noisyRuleRe =
    /\b(?:flag every possible|comment on formatting|whitespace style nits|block (?:pr|merge) on style)\b/i;
  const negatedNoisyRuleRe =
    /\b(?:do not|don't|never|avoid|skip|exclude|stop)\b[^.!;\n]{0,50}\b(?:flag every possible|comment on formatting|whitespace style nits|block (?:pr|merge) on style)\b/i;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (noisyRuleRe.test(trimmed) && !negatedNoisyRuleRe.test(trimmed)) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: i + 1,
        severity: 'warning',
        code: 'REVIEW_MD_NOISY_REVIEW_RULE',
        message: 'Directive encourages low-signal style/formatting noise in automated code reviews.',
        suggestion: 'Leave formatting to automated linters and formatters, and focus REVIEW.md on correctness and security.',
      });
    }
  }

  return diagnostics;
}

// ============================================================================
// 7. Custom Tool JSON Schema Validator (`tool_schema_json`)
// ============================================================================

const VALID_JSON_SCHEMA_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
  'null',
]);

function validateToolSchemaJson(file: ConfigFileInput, format: ConfigFileFormat): ConfigDiagnostic[] {
  const parsed = parseJsonWithLineInfo(file.content);
  if (!parsed.ok) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: parsed.line,
        column: parsed.column,
        severity: 'error',
        code: 'TOOL_SCHEMA_SYNTAX_ERROR',
        message: `Invalid JSON syntax: ${parsed.message}`,
      },
    ];
  }

  if (!isPlainObject(parsed.value)) {
    return [
      {
        fileId: file.fileId,
        path: file.path,
        format,
        line: 1,
        severity: 'error',
        code: 'TOOL_SCHEMA_ROOT_NOT_OBJECT',
        message: 'Custom tool definition must be a JSON object.',
      },
    ];
  }

  const diagnostics: ConfigDiagnostic[] = [];
  const lines = file.content.split(/\r?\n/);
  const root = parsed.value;

  // Validate `name`
  if (typeof root.name !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(root.name)) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 'name' in root ? findJsonKeyLine(lines, 'name', 1) : 1,
      severity: 'error',
      code: 'TOOL_SCHEMA_INVALID_NAME',
      message:
        'Tool `name` must be a 1–128 character identifier matching `^[a-zA-Z0-9_-]{1,128}$` (no spaces or punctuation).',
      suggestion: 'Use a clear snake_case tool name such as `"process_refund"`.',
    });
  }

  // Validate `description`
  if (typeof root.description !== 'string' || root.description.trim().length === 0) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 'description' in root ? findJsonKeyLine(lines, 'description', 1) : 1,
      severity: 'error',
      code: 'TOOL_SCHEMA_MISSING_DESCRIPTION',
      message: 'Tool definition is missing a non-empty `description`.',
      suggestion: 'Document purpose, required preconditions, and boundaries so Claude selects the right tool.',
    });
  } else if (root.description.trim().length < 40) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: findJsonKeyLine(lines, 'description', 1),
      severity: 'warning',
      code: 'TOOL_SCHEMA_SPARSE_DESCRIPTION',
      message: 'Tool `description` is very brief (< 40 chars); sparse descriptions increase misrouted tool calls.',
      suggestion: 'State what the tool does, when to call it, and key constraints.',
    });
  }

  // Validate `input_schema` (also inspect `inputSchema` / `parameters` when used so nested schema issues surface on first check)
  let schema: Record<string, unknown>;
  let schemaLine: number;
  if (!('input_schema' in root)) {
    const altKey = 'inputSchema' in root ? 'inputSchema' : 'parameters' in root ? 'parameters' : null;
    const altLine = altKey ? findJsonKeyLine(lines, altKey, 1) : 1;
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: altLine,
      severity: 'error',
      code: altKey ? 'TOOL_SCHEMA_USE_INPUT_SCHEMA' : 'TOOL_SCHEMA_MISSING_INPUT_SCHEMA',
      message: altKey
        ? `Found \`${altKey}\` instead of Anthropic Messages API \`input_schema\`.`
        : 'Missing required `input_schema` object.',
      suggestion: 'Define `"input_schema": { "type": "object", "properties": { ... }, "required": [...] }`.',
    });
    if (!altKey || !isPlainObject(root[altKey])) {
      return diagnostics;
    }
    schema = root[altKey];
    schemaLine = altLine;
  } else {
    schemaLine = findJsonKeyLine(lines, 'input_schema', 1);
    if (!isPlainObject(root.input_schema)) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: schemaLine,
        severity: 'error',
        code: 'TOOL_SCHEMA_INVALID_INPUT_SCHEMA_TYPE',
        message: '`input_schema` must be a JSON Schema object with `"type": "object"`.',
      });
      return diagnostics;
    }
    schema = root.input_schema;
  }
  if (schema.type !== 'object') {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 'type' in schema ? findJsonKeyLine(lines, 'type', schemaLine) : schemaLine,
      severity: 'error',
      code: 'TOOL_SCHEMA_INVALID_INPUT_SCHEMA_TYPE',
      message: `\`input_schema.type\` must be "object" (found ${JSON.stringify(schema.type ?? null)}).`,
      suggestion: 'Set `"type": "object"` at the root of `input_schema`.',
    });
  }

  let propNames = new Set<string>();
  if (!('properties' in schema) || !isPlainObject(schema.properties)) {
    diagnostics.push({
      fileId: file.fileId,
      path: file.path,
      format,
      line: 'properties' in schema ? findJsonKeyLine(lines, 'properties', schemaLine) : schemaLine,
      severity: 'error',
      code: 'TOOL_SCHEMA_MISSING_PROPERTIES',
      message: '`input_schema.properties` must be a JSON object describing tool parameters.',
    });
  } else {
    const propsLine = findJsonKeyLine(lines, 'properties', schemaLine);
    propNames = new Set(Object.keys(schema.properties));

    for (const [propName, rawProp] of Object.entries(schema.properties)) {
      const propLine = findJsonKeyLine(lines, propName, propsLine);
      if (!isPlainObject(rawProp)) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: propLine,
          severity: 'error',
          code: 'TOOL_SCHEMA_INVALID_PROP',
          message: `Parameter "${propName}" schema must be a JSON object.`,
        });
        continue;
      }

      const hasCombinatorOrEnum =
        'enum' in rawProp || 'const' in rawProp || 'anyOf' in rawProp || 'oneOf' in rawProp;

      if (!('type' in rawProp) && !hasCombinatorOrEnum) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: propLine,
          severity: 'warning',
          code: 'TOOL_SCHEMA_MISSING_PROP_TYPE',
          message: `Parameter "${propName}" is missing an explicit JSON Schema \`type\` or \`enum\`.`,
        });
      } else if ('type' in rawProp) {
        const typeLine = findJsonKeyLine(lines, 'type', propLine);
        if (typeof rawProp.type === 'string') {
          if (!VALID_JSON_SCHEMA_TYPES.has(rawProp.type)) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: typeLine,
              severity: 'warning',
              code: 'TOOL_SCHEMA_AMBIGUOUS_PROP_TYPE',
              message: `Parameter "${propName}" uses non-standard type "${rawProp.type}".`,
              suggestion: 'Use a standard JSON Schema type: string, number, integer, boolean, object, or array.',
            });
          }
        } else if (Array.isArray(rawProp.type)) {
          if (rawProp.type.length === 0) {
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: typeLine,
              severity: 'error',
              code: 'TOOL_SCHEMA_INVALID_PROP_TYPE',
              message: `Parameter "${propName}" has an empty \`type\` union array.`,
              suggestion: 'Provide a valid JSON Schema type string or a non-empty union such as `["string", "null"]`.',
            });
          } else {
            const invalidItems = rawProp.type.filter(
              (entry) => typeof entry !== 'string' || !VALID_JSON_SCHEMA_TYPES.has(entry)
            );
            const hasDuplicates = new Set(rawProp.type).size !== rawProp.type.length;
            if (invalidItems.length > 0) {
              diagnostics.push({
                fileId: file.fileId,
                path: file.path,
                format,
                line: typeLine,
                severity: 'error',
                code: 'TOOL_SCHEMA_INVALID_PROP_TYPE',
                message: `Parameter "${propName}" \`type\` union contains invalid JSON Schema type(s): ${invalidItems.map((x) => JSON.stringify(x)).join(', ')}.`,
                suggestion: 'Use standard JSON Schema types: string, number, integer, boolean, object, array, or null.',
              });
            } else if (hasDuplicates) {
              diagnostics.push({
                fileId: file.fileId,
                path: file.path,
                format,
                line: typeLine,
                severity: 'error',
                code: 'TOOL_SCHEMA_INVALID_PROP_TYPE',
                message: `Parameter "${propName}" \`type\` union contains duplicate entries.`,
                suggestion: 'Remove duplicate types from the JSON Schema `type` array.',
              });
            }
            if (rawProp.type.length > 2) {
              diagnostics.push({
                fileId: file.fileId,
                path: file.path,
                format,
                line: typeLine,
                severity: 'warning',
                code: 'TOOL_SCHEMA_AMBIGUOUS_PROP_TYPE',
                message: `Parameter "${propName}" allows ${rawProp.type.length} union types, which can cause ambiguous tool arguments.`,
              });
            }
          }
        } else {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: typeLine,
            severity: 'error',
            code: 'TOOL_SCHEMA_INVALID_PROP_TYPE',
            message: `Parameter "${propName}" \`type\` must be a JSON Schema type string or array of type strings.`,
            suggestion: 'Use a standard JSON Schema type string or union array such as `["string", "null"]`.',
          });
        }

        const isArrayProp =
          rawProp.type === 'array' ||
          (Array.isArray(rawProp.type) && rawProp.type.includes('array'));
        if (isArrayProp && !('items' in rawProp)) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: propLine,
            severity: 'error',
            code: 'TOOL_SCHEMA_ARRAY_MISSING_ITEMS',
            message: `Array parameter "${propName}" must specify an \`items\` schema.`,
            suggestion: 'Define `"items": { "type": "..." }` for every array parameter.',
          });
        }
      }

      if ('enum' in rawProp) {
        if (!Array.isArray(rawProp.enum) || rawProp.enum.length === 0) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: findJsonKeyLine(lines, 'enum', propLine),
            severity: 'warning',
            code: 'TOOL_SCHEMA_AMBIGUOUS_PROP_TYPE',
            message: `Parameter "${propName}" has an empty or non-array \`enum\`.`,
          });
        }
      }

      if (typeof rawProp.description !== 'string' || rawProp.description.trim().length === 0) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: propLine,
          severity: 'warning',
          code: 'TOOL_SCHEMA_MISSING_PROP_DESCRIPTION',
          message: `Parameter "${propName}" is missing a \`description\`.`,
          suggestion: 'Describe expected format, units, and constraints for every tool parameter.',
        });
      }
    }
  }

  if ('required' in schema) {
    const reqLine = findJsonKeyLine(lines, 'required', schemaLine);
    if (!Array.isArray(schema.required) || !schema.required.every((r) => typeof r === 'string')) {
      diagnostics.push({
        fileId: file.fileId,
        path: file.path,
        format,
        line: reqLine,
        severity: 'error',
        code: 'TOOL_SCHEMA_INVALID_REQUIRED',
        message: '`input_schema.required` must be an array of parameter name strings.',
      });
    } else {
      const seen = new Set<string>();
      for (const reqField of schema.required) {
        const entryLine = findLiteralLine(lines, reqField, reqLine);
        if (seen.has(reqField)) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: entryLine,
            severity: 'warning',
            code: 'TOOL_SCHEMA_DUPLICATE_REQUIRED',
            message: `Duplicate parameter "${reqField}" in \`input_schema.required\`.`,
          });
        }
        seen.add(reqField);

        if (propNames.size > 0 && !propNames.has(reqField)) {
          diagnostics.push({
            fileId: file.fileId,
            path: file.path,
            format,
            line: entryLine,
            severity: 'error',
            code: 'TOOL_SCHEMA_REQUIRED_NOT_IN_PROPERTIES',
            message: `Required parameter "${reqField}" is not defined in \`input_schema.properties\`.`,
            suggestion: `Add "${reqField}" under \`properties\` or remove it from \`required\`.`,
          });
        }
      }
    }
  }

  return diagnostics;
}

// ============================================================================
// Deterministic Line-by-Line Reference Diff Engine (LCS DP)
// ============================================================================

export function computeLineReferenceDiff(params: {
  fileId: string;
  path: string;
  currentContent: string;
  referenceContent: string;
}): ConfigFileDiff {
  const oldLines = params.currentContent.replace(/\r\n/g, '\n').split('\n');
  const newLines = params.referenceContent.replace(/\r\n/g, '\n').split('\n');

  const n = oldLines.length;
  const m = newLines.length;

  let hunks: ConfigDiffLine[];

  // Exact LCS DP for normal config sizes (up to ~600x600 lines); linear fallback for huge inputs
  if (n * m <= 400_000) {
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (oldLines[i] === newLines[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    hunks = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (oldLines[i] === newLines[j]) {
        hunks.push({
          type: 'equal',
          line: oldLines[i],
          oldLineNumber: i + 1,
          newLineNumber: j + 1,
        });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        hunks.push({
          type: 'removed',
          line: oldLines[i],
          oldLineNumber: i + 1,
          newLineNumber: null,
        });
        i += 1;
      } else {
        hunks.push({
          type: 'added',
          line: newLines[j],
          oldLineNumber: null,
          newLineNumber: j + 1,
        });
        j += 1;
      }
    }
    while (i < n) {
      hunks.push({
        type: 'removed',
        line: oldLines[i],
        oldLineNumber: i + 1,
        newLineNumber: null,
      });
      i += 1;
    }
    while (j < m) {
      hunks.push({
        type: 'added',
        line: newLines[j],
        oldLineNumber: null,
        newLineNumber: j + 1,
      });
      j += 1;
    }
  } else {
    hunks = [];
    const maxLen = Math.max(n, m);
    for (let k = 0; k < maxLen; k++) {
      if (k < n && k < m && oldLines[k] === newLines[k]) {
        hunks.push({ type: 'equal', line: oldLines[k], oldLineNumber: k + 1, newLineNumber: k + 1 });
      } else {
        if (k < n) {
          hunks.push({ type: 'removed', line: oldLines[k], oldLineNumber: k + 1, newLineNumber: null });
        }
        if (k < m) {
          hunks.push({ type: 'added', line: newLines[k], oldLineNumber: null, newLineNumber: k + 1 });
        }
      }
    }
  }

  let addedCount = 0;
  let removedCount = 0;
  const unifiedLines: string[] = [
    `--- current/${params.path}`,
    `+++ reference/${params.path}`,
  ];

  for (const h of hunks) {
    if (h.type === 'added') {
      addedCount += 1;
      unifiedLines.push(`+ ${h.line}`);
    } else if (h.type === 'removed') {
      removedCount += 1;
      unifiedLines.push(`- ${h.line}`);
    } else {
      unifiedLines.push(`  ${h.line}`);
    }
  }

  return {
    fileId: params.fileId,
    path: params.path,
    hasChanges: addedCount > 0 || removedCount > 0,
    addedCount,
    removedCount,
    hunks,
    unifiedDiff: unifiedLines.join('\n'),
  };
}

// ============================================================================
// Public Entry Point: `validateConfigFiles` (also used by #38 Content QA CLI)
// ============================================================================

function normalizeFilesToValidate(params: ValidateConfigFilesParams): ConfigFileInput[] {
  const refMap = params.referenceFiles ?? {};

  if (Array.isArray(params.files)) {
    return params.files.map((f) => ({
      fileId: f.fileId,
      path: f.path || f.fileId,
      format: inferConfigFileFormat({ format: f.format, path: f.path, fileId: f.fileId }),
      content: typeof f.content === 'string' ? f.content : '',
      referenceContent: f.referenceContent ?? refMap[f.fileId] ?? refMap[f.path],
    }));
  }

  const tabsById = new Map<string, ConfigFileTabMeta>();
  for (const tab of params.tabs ?? []) {
    tabsById.set(tab.id, tab);
  }

  const orderedIds = [
    ...(params.tabs ?? []).map((t) => t.id),
    ...Object.keys(params.files).filter((id) => !tabsById.has(id)),
  ];

  const out: ConfigFileInput[] = [];
  for (const fileId of orderedIds) {
    const tab = tabsById.get(fileId);
    const content =
      typeof params.files[fileId] === 'string'
        ? params.files[fileId]
        : typeof tab?.content === 'string'
          ? tab.content
          : '';
    const filePath = tab?.filePath || tab?.path || tab?.label || fileId;
    const format = inferConfigFileFormat({
      format: tab?.format,
      fileKind: tab?.fileKind,
      path: filePath,
      label: tab?.label,
      fileId,
    });
    const referenceContent =
      tab?.referenceContent ?? refMap[fileId] ?? refMap[filePath];

    out.push({
      fileId,
      path: filePath,
      format,
      content,
      ...(typeof referenceContent === 'string' ? { referenceContent } : {}),
    });
  }
  return out;
}

export function validateConfigFiles(params: ValidateConfigFilesParams): ConfigValidationResult {
  const checkedAt = params.nowIso ?? new Date().toISOString();
  const normalizedFiles = normalizeFilesToValidate(params);

  const diagnostics: ConfigDiagnostic[] = [];
  const referenceDiff: ConfigFileDiff[] = [];

  for (const file of normalizedFiles) {
    const format = inferConfigFileFormat({
      format: file.format,
      path: file.path,
      fileId: file.fileId,
    });

    let fileDiags: ConfigDiagnostic[];
    switch (format) {
      case 'claude_md':
        fileDiags = validateClaudeMd(file, format);
        break;
      case 'rules_md':
        fileDiags = validateRulesMd(file, format);
        break;
      case 'mcp_json':
        fileDiags = validateMcpJson(file, format);
        break;
      case 'claude_json':
      case 'settings_json':
        fileDiags = validateSettingsOrClaudeJson(file, format);
        break;
      case 'hooks_json':
        fileDiags = validateHooksJson(file, format);
        break;
      case 'review_md':
        fileDiags = validateReviewMd(file, format);
        break;
      case 'tool_schema_json':
        fileDiags = validateToolSchemaJson(file, format);
        break;
      default:
        fileDiags = validateSettingsOrClaudeJson(file, 'settings_json');
        break;
    }

    diagnostics.push(...fileDiags);

    if (typeof file.referenceContent === 'string') {
      referenceDiff.push(
        computeLineReferenceDiff({
          fileId: file.fileId,
          path: file.path,
          currentContent: file.content,
          referenceContent: file.referenceContent,
        })
      );
    }
  }

  const highlightLines: Record<string, number[]> = {};
  for (const diag of diagnostics) {
    if (diag.severity === 'error' || diag.severity === 'warning') {
      if (!highlightLines[diag.fileId]) highlightLines[diag.fileId] = [];
      if (!highlightLines[diag.fileId].includes(diag.line)) {
        highlightLines[diag.fileId].push(diag.line);
      }
    }
  }
  for (const key of Object.keys(highlightLines)) {
    highlightLines[key].sort((a, b) => a - b);
  }

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const valid = errorCount === 0;
  const fileCount = normalizedFiles.length;
  const fileWord = fileCount === 1 ? 'file' : 'files';

  const summary = valid
    ? warningCount === 0
      ? `Validated ${fileCount} ${fileWord}: all checks passed with 0 errors.`
      : `Validated ${fileCount} ${fileWord}: 0 errors, ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}.`
    : `Validation failed across ${fileCount} ${fileWord}: ${errorCount} ${errorCount === 1 ? 'error' : 'errors'}${warningCount > 0 ? `, ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}` : ''}.`;

  return {
    ...(params.submissionId ? { submissionId: params.submissionId } : {}),
    valid,
    passed: valid,
    summary,
    diagnostics,
    highlightLines,
    referenceDiff,
    checkedAt,
    validatedAt: checkedAt,
  };
}
