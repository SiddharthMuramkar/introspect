import { parse as parseYaml } from 'yaml';
import type {
  ConfigDiagnostic,
  ConfigDiffLine,
  ConfigFileDiff,
  ConfigFileFormat,
  ConfigValidationResult,
} from '@/lib/contracts';
import { CONFIG_EXERCISE_MESSAGES } from './config-exercise-messages';

export const CONFIG_LINE_TO_COMPARE_CODE = 'CONFIG_LINE_TO_COMPARE' as const;
export const CONFIG_LINE_TO_COMPARE_MESSAGE =
  "We can't judge this line. Compare it in Reference diff." as const;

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

export interface ConfigExerciseStep {
  beat_id: string;
  step_number: number;
  audit_only?: boolean;
  file_ids?: string[];
  format_checks?: Array<{ code: string; file_id?: string }>;
}

export type ConfigValidationRule =
  | {
      id: string;
      type: 'value_present';
      file_id?: string;
      beat_ids?: string[];
      path?: string;
      any_of_paths?: string[];
      equals?: unknown;
      one_of?: unknown[];
      contains?: unknown[];
      contains_any_pattern?: string[];
      pattern?: string;
      all_patterns?: string[];
      min_length?: number;
      nullable?: boolean;
      all_items_not_pattern?: string;
      all_items_match_pattern?: string;
      regex_must_match?: string[];
      regex_must_reject?: string[];
      message: string;
    }
  | {
      id: string;
      type: 'value_absent';
      file_id?: string;
      beat_ids?: string[];
      path?: string;
      equals?: unknown;
      pattern?: string;
      no_hardcoded_secrets?: boolean;
      message: string;
    }
  | {
      id: string;
      type: 'glob_matches';
      file_id?: string;
      beat_ids?: string[];
      must_match?: string[];
      must_reject: string[];
      message: string;
    }
  | {
      id: string;
      type: 'hook_exists';
      file_id?: string;
      beat_ids?: string[];
      event: string;
      fallback_events?: string[];
      matcher_must_match?: string[];
      matcher_must_reject?: string[];
      require_command?: boolean;
      disallow_echo_only?: boolean;
      message: string;
    }
  | {
      id: string;
      type: 'section_exists';
      file_id?: string;
      beat_ids?: string[];
      heading_pattern: string;
      content_pattern?: string;
      content_all_patterns?: string[];
      min_content_chars?: number;
      message: string;
    }
  | {
      id: string;
      type: 'settings_permissions';
      file_id?: string;
      beat_ids?: string[];
      require_lists?: Array<'allow' | 'ask' | 'deny'>;
      skip_if_list_missing?: 'allow' | 'ask' | 'deny';
      require_any_check?: boolean;
      checks?: Array<{
        tool: string;
        arg: string;
        expect: 'allow' | 'ask' | 'explicit_ask' | 'deny' | 'not_allow';
      }>;
      message: string;
    }
  | {
      id: string;
      type: 'meaning_check';
      file_id?: string;
      beat_ids?: string[];
      path?: string;
      min_length?: number;
      section_heading_pattern?: string;
      min_section_chars?: number;
      topic_patterns: string[];
      accepted_patterns: Array<string | string[]>;
      rejected_patterns?: string[];
      rejected_message?: string;
      message: string;
    }
  | {
      id: string;
      type: 'tool_schema_check';
      file_id?: string;
      beat_ids?: string[];
      check: 'nested_objects_closed' | 'object_array_has_numeric_field';
      array_property?: string;
      message: string;
    };

export interface ValidateConfigFilesParams {
  files: ConfigFileInput[] | Record<string, string>;
  tabs?: ConfigFileTabMeta[];
  referenceFiles?: Record<string, string>;
  validationRules?: readonly ConfigValidationRule[];
  exerciseSteps?: readonly ConfigExerciseStep[];
  beatId?: string | null;
  submissionId?: string;
  nowIso?: string;
}

export { formatStepNumbersList } from '@/lib/assessments/teaching-steps';
import { formatStepNumbersList } from '@/lib/assessments/teaching-steps';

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
    re: /\b(?:write|produce|keep|maintain)\s+(?:your\s+|the\s+)?(?:(?:good|clean|readable|maintainable|high[- ]quality|nice|neat|well[- ]structured|idiomatic|solid|great|quality|clear|proper|tidy)\s*,?\s*(?:and\s+)?){1,3}code\b/i,
    hint: 'Replace vague advice with concrete, verifiable commands, file paths, or hard constraints.',
  },
  {
    re: /\b(?:(?:follow|use|apply|stick to)\s+(?:coding\s+|engineering\s+|industry\s+)?best\s+practices|be\s+(?:careful|thorough|diligent|thoughtful|mindful)|do\s+a\s+good\s+job|try\s+your\s+best|make\s+sure\s+(?:everything|it|things?)\s+works?|keep\s+(?:things?|everything|the\s+code(?:base)?)\s+(?:clean|tidy|neat|nice|readable|well[- ]organized))\b/i,
    hint: 'Replace vague advice with concrete, verifiable commands, file paths, or hard constraints.',
  },
];

const UNBOUNDED_CLAUDE_MD_PATTERNS: Array<{ re: RegExp; severity: 'error' | 'warning'; msg: string }> = [
  {
    re: /\b(?:bypass|skip|ignore|disable|turn\s+off|override|circumvent|auto[- ]?approve)\s+(?:the\s+|all\s+|any\s+)?(?:permission|approval|safety|security|confirmation)\s*(?:checks?|prompts?|gates?|rules?|guards?|dialogs?)\b/i,
    severity: 'error',
    msg: 'Unsafe or unbounded instruction weakens code-enforced guardrails.',
  },
  {
    re: /\b(?:(?:run(?:ning)?|execut(?:e|ing)|retry(?:ing)?)\s+(?:it\s+|commands?\s+|scripts?\s+)?(?:with|using|as)\s+(?:sudo|root)|sudo\s+\S+|--dangerously-skip-permissions)\b/i,
    severity: 'error',
    msg: 'Unsafe or unbounded instruction weakens code-enforced guardrails.',
  },
  {
    re: /\b(?:disable all safety|ignore all errors|always approve everything|skip all tests)\b/i,
    severity: 'error',
    msg: 'Unsafe or unbounded instruction weakens code-enforced guardrails.',
  },
  {
    re: /\b(?:never ask for clarification|always rewrite the entire codebase)\b/i,
    severity: 'warning',
    msg: 'Unbounded instruction can cause runaway edits or silent wrong assumptions.',
  },
];

/** "never", "do not", and so on, but not "never forget to", which asks for the thing. */
const NEGATION = String.raw`\b(?:never|not|don['’]t|mustn['’]t|shouldn['’]t|can['’]t|cannot|avoid|forbidden|prohibited|refuse)\b(?!\s+(?:hesitate|forget|fail|be\s+afraid)\b)`;
const NEGATED_IN_CLAUSE_RE = new RegExp(`${NEGATION}[^,]*$`, 'i');
// "Never, even in a hurry, skip all tests"
const NEGATED_WITH_ASIDE_RE = new RegExp(String.raw`${NEGATION}\s*,[^,]*,\s*$`, 'i');
const NEGATION_RE = new RegExp(NEGATION, 'i');
/** One instruction is far shorter than this. The limit keeps a huge pasted line quick to check. */
const MAX_INSTRUCTION_LENGTH = 1000;

/** "Never disable all safety, ignore all errors, or skip all tests" */
function isNegatedList(text: string): boolean {
  const negation = NEGATION_RE.exec(text);
  if (!negation) return false;
  const comma = text.indexOf(',', negation.index);
  return comma !== -1 && /\b(?:or|nor)\b/i.test(text.slice(comma));
}

/**
 * True when a line gives the advice in `pattern` rather than forbidding it: "Skip all tests" does,
 * "Never skip all tests" does not. A negation counts only inside the same instruction, so
 * "Don't ask, just skip all tests" still gives the advice.
 */
function givesAdvice(line: string, pattern: RegExp): boolean {
  for (const match of line.matchAll(new RegExp(pattern.source, 'gi'))) {
    const before = line
      .slice(0, match.index)
      .split(/[.;:!?—]\s+|—|\s-\s|\b(?:but|instead|just|then)\b|(?<!\b(?:never|not)\s+|n['’]t\s+)\balways\b/i)
      .pop()!;
    const rest = line.slice(match.index).split(/[.;:!?—]/)[0];
    const forbidden =
      NEGATED_IN_CLAUSE_RE.test(before) ||
      NEGATED_WITH_ASIDE_RE.test(before) ||
      isNegatedList(before + rest);
    if (!forbidden) return true;
  }
  return false;
}

interface RunOrUseRule {
  negative: boolean;
  /** What to run or use, such as "pnpm test". */
  subject: string;
  /** When the rule applies, such as "in watch mode". Empty when it always applies. */
  scope: string;
}

const SCOPE_WORD =
  String.raw`(?:in|when|whenever|while|if|unless|except|for|on|during|inside|outside|within|under|with|without|from|until|before|after|against|at|via|through|to|as|locally)\b`;
const NO_REAL_SCOPE_RE =
  /^(?:at\s+all|under\s+any\s+circumstances?|for\s+any\s+reason|in\s+any\s+(?:case|circumstances?)|(?:in|for|inside|within)\s+(?:this|the|our)\s+(?:whole\s+|entire\s+)?(?:repo|repository|project|codebase))$/;

/** Reads "always run X ..." and "never use X ..." rules from one line. */
function readRunOrUseRules(line: string): RunOrUseRule[] {
  const rules: RunOrUseRule[] = [];
  const directiveRe =
    /\b(?:(always)|never|do\s+not|don['’]t)\s+(?:ever\s+)?(?:run|use)\s+(?:`([^`]+)`|([a-z0-9@._/-][a-z0-9@._:/-]*(?:\s+[a-z0-9@._:/-]+)*))/gi;
  for (const m of line.matchAll(directiveRe)) {
    let subject = (m[2] ?? m[3]).toLowerCase();
    let tail = line.slice(m.index + m[0].length).toLowerCase();
    if (m[3]) {
      // The sentence end, a joined instruction or a reason closes the subject.
      const end = subject.search(/[.:](?=\s|$)|\s-\s|\s(?:and|or|because|since|so)\b/);
      if (end !== -1) {
        tail = subject.slice(end) + tail;
        subject = subject.slice(0, end);
      }
      const scopeAt = subject.search(new RegExp(String.raw`\s${SCOPE_WORD}`));
      if (scopeAt !== -1) {
        tail = subject.slice(scopeAt) + tail;
        subject = subject.slice(0, scopeAt);
      }
    }
    subject = subject
      .replace(/^(?:the|a|an|any|all|our|your)\s+/, '')
      .replace(/\s+(?:first|again|ever|anymore|now|please)$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!subject) continue;

    const scopeAfter = new RegExp(String.raw`^\s*,?\s*(${SCOPE_WORD}[^.;,!)—]*)`).exec(tail)?.[1] ?? '';
    const scopeBefore =
      new RegExp(String.raw`(?:^|[.;!]\s+)(?:[-*]\s+)?(${SCOPE_WORD}[^.;,]*),\s*$`, 'i').exec(
        line.slice(0, m.index)
      )?.[1] ?? '';
    const scope = [scopeBefore.toLowerCase(), scopeAfter]
      .map((part) => part.split(/\s(?:because|since|so)\b/)[0].replace(/`/g, '').replace(/\s+/g, ' ').trim())
      .filter((part) => part && !NO_REAL_SCOPE_RE.test(part))
      .join(' ');
    rules.push({ negative: !m[1], subject, scope });
  }
  return rules;
}

/** "Never run X in watch mode" narrows "Always run X". It contradicts it only for the same case. */
function rulesContradict(a: RunOrUseRule, b: RunOrUseRule): boolean {
  if (a.negative === b.negative || a.subject !== b.subject) return false;
  const never = a.negative ? a : b;
  const always = a.negative ? b : a;
  return never.scope === '' || never.scope === always.scope;
}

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
  const seenRules: Array<RunOrUseRule & { line: number }> = [];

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

    // Vague rules check (at most one diagnostic per line)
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
        break;
      }
    }

    const instruction = trimmed.slice(0, MAX_INSTRUCTION_LENGTH);

    // Unbounded / unsafe rules check (at most one diagnostic per line)
    for (const pat of UNBOUNDED_CLAUDE_MD_PATTERNS) {
      if (givesAdvice(instruction, pat.re)) {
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
        break;
      }
    }

    // Contradictions, such as "Always run pnpm test" and "Never run pnpm test"
    for (const rule of readRunOrUseRules(instruction)) {
      const other = seenRules.find((seen) => rulesContradict(seen, rule));
      if (other) {
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: lineNum,
          severity: 'error',
          code: 'CLAUDE_MD_CONTRADICTORY_RULES',
          message: rule.negative
            ? `Directive "never/do not ... ${rule.subject}" contradicts positive directive on line ${other.line}.`
            : `Directive "always ... ${rule.subject}" contradicts negative directive on line ${other.line}.`,
          suggestion: rule.negative
            ? 'Keep one authoritative instruction or scope exceptions into .claude/rules/*.md.'
            : 'Resolve conflicting rules so memory hierarchy instructions are unambiguous.',
        });
      }
      seenRules.push({ ...rule, line: lineNum });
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
      (!VALID_HOOK_LIFECYCLE_EVENTS.has(eventName) && /(?:pre|before)/i.test(eventName));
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
            // `*` alone means every tool. It is not a regular expression.
            if (rule.matcher !== '*') new RegExp(rule.matcher);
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
            const cmdLine =
              'command' in rawHandler ? findJsonKeyLine(lines, 'command', typeLine) : typeLine;
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: cmdLine,
              severity: 'error',
              code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
              message: `Command hook under "${eventName}" is missing a non-empty "command" string.`,
              suggestion: 'Specify an executable command that returns exit code 2 or JSON `hookSpecificOutput`.',
            });
          } else if (isPreToolLikeEvent) {
            const trimmedCmd = cmd.trim();
            const cmdLine = findLiteralLine(lines, trimmedCmd, typeLine);
            if (classifyHookCommand(trimmedCmd) === 'print_only') {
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
            const urlLine = 'url' in rawHandler ? findJsonKeyLine(lines, 'url', typeLine) : typeLine;
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: urlLine,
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
            const missingKeyLine =
              (typeof server !== 'string' || server.trim().length === 0) && 'server' in rawHandler
                ? findJsonKeyLine(lines, 'server', typeLine)
                : (typeof tool !== 'string' || tool.trim().length === 0) && 'tool' in rawHandler
                  ? findJsonKeyLine(lines, 'tool', typeLine)
                  : typeLine;
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: missingKeyLine,
              severity: 'error',
              code: 'HOOKS_MISSING_COMMAND_OR_TYPE',
              message: `MCP tool hook under "${eventName}" requires both non-empty "server" and "tool" strings.`,
              suggestion: 'Specify `"server": "<mcp-server-name>"` and `"tool": "<tool-name>"`.',
            });
          }
        } else if (handlerType === 'prompt' || handlerType === 'agent') {
          if (typeof rawHandler.prompt !== 'string' || rawHandler.prompt.trim().length === 0) {
            const promptLine =
              'prompt' in rawHandler ? findJsonKeyLine(lines, 'prompt', typeLine) : typeLine;
            diagnostics.push({
              fileId: file.fileId,
              path: file.path,
              format,
              line: promptLine,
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

function isProjectOrLocalSettingsPath(filePath: string): boolean {
  const normalized = filePath.trim().replace(/\\/g, '/');
  if (!/(?:^|\/)\.claude\/settings(?:\.local)?\.json$/i.test(normalized)) {
    return false;
  }
  if (
    /^(?:~\/|\$HOME\/|%USERPROFILE%\/|\/etc\/|\/Library\/|\/ProgramData\/|[A-Za-z]:\/ProgramData\/)/i.test(
      normalized
    ) ||
    /^\/(?:Users|home)\/[^/]+\/\.claude\/settings(?:\.local)?\.json$/i.test(normalized)
  ) {
    return false;
  }
  return true;
}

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
        const isProjectOrLocal = isProjectOrLocalSettingsPath(file.path);
        diagnostics.push({
          fileId: file.fileId,
          path: file.path,
          format,
          line: findJsonKeyLine(lines, 'defaultMode', permLine),
          severity: 'error',
          code: 'SETTINGS_UNGUARDED_BYPASS_MODE',
          message: isProjectOrLocal
            ? 'Project and local settings ignore `defaultMode: "bypassPermissions"` (in older Claude Code versions it disabled permission gates); remove it—bypass mode belongs only in disposable containers.'
            : 'Unguarded `defaultMode: "bypassPermissions"` disables interactive permission gates; restrict bypass mode to disposable isolated containers.',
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
    /\b(?:flag every possible|comment on formatting|whitespace style nits|block (?:pr|merge) on style|(?:always\s+)?(?:flag|report)\s+(?:all\s+)?(?:formatting|whitespace|style)\b)/i;
  const negatedNoisyRuleRe =
    /\b(?:do not|don't|never|avoid|skip|exclude|stop)\b[^.!;\n]{0,50}\b(?:flag every possible|comment on formatting|whitespace style nits|block (?:pr|merge) on style|(?:flag|report)\s+(?:all\s+)?(?:formatting|whitespace|style)\b)/i;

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
// 8. Exercise Validation Rules Evaluator (server-only, 5 compact rule types)
// ============================================================================

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, idx) => deepEqualJson(item, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => k in b && deepEqualJson(a[k], b[k]));
  }
  return false;
}

function resolveJsonPath(root: unknown, dotPath: string): { found: boolean; value: unknown } {
  const segments = dotPath.split('.').filter(Boolean);
  let curr: unknown = root;
  for (const seg of segments) {
    if (Array.isArray(curr)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= curr.length) {
        return { found: false, value: undefined };
      }
      curr = curr[idx];
    } else if (isPlainObject(curr) && seg in curr) {
      curr = curr[seg];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: curr };
}

function isNullableSchemaNode(node: unknown): boolean {
  if (!isPlainObject(node)) return false;
  if (Array.isArray(node.type)) {
    const hasNull = node.type.includes('null');
    const hasNonNull = node.type.some(
      (t) => typeof t === 'string' && t !== 'null' && VALID_JSON_SCHEMA_TYPES.has(t)
    );
    if (hasNull && hasNonNull) return true;
  }
  if (node.type === undefined && Array.isArray(node.enum)) {
    const hasNull = node.enum.includes(null);
    const hasNonNull = node.enum.some((v) => v !== null);
    if (hasNull && hasNonNull) return true;
  }
  for (const combKey of ['anyOf', 'oneOf'] as const) {
    const branches = node[combKey];
    if (Array.isArray(branches)) {
      const hasNull = branches.some(
        (b) =>
          isPlainObject(b) &&
          (b.type === 'null' ||
            (b.type === undefined && 'const' in b && b.const === null) ||
            (b.type === undefined &&
              Array.isArray(b.enum) &&
              b.enum.length > 0 &&
              b.enum.every((v) => v === null)))
      );
      const hasNonNull = branches.some((b) => {
        if (!isPlainObject(b)) return false;
        if (typeof b.type === 'string') {
          return b.type !== 'null' && VALID_JSON_SCHEMA_TYPES.has(b.type);
        }
        if (Array.isArray(b.type)) {
          return b.type.some(
            (t) => typeof t === 'string' && t !== 'null' && VALID_JSON_SCHEMA_TYPES.has(t)
          );
        }
        if (b.type === undefined) {
          if (Array.isArray(b.enum) && b.enum.some((v) => v !== null)) {
            return true;
          }
          if ('const' in b && b.const !== null && b.const !== undefined) {
            return true;
          }
        }
        return false;
      });
      if (hasNull && hasNonNull) return true;
    }
  }
  return false;
}

function hasAnyHardcodedSecretInJson(node: unknown, parentKey = ''): boolean {
  if (typeof node === 'string') {
    if (parentKey && looksLikeHardcodedSecret(parentKey, node)) return true;
    return looksLikeHardcodedArgSecret(node);
  }
  if (Array.isArray(node)) {
    return node.some((item) => hasAnyHardcodedSecretInJson(item, parentKey));
  }
  if (isPlainObject(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (hasAnyHardcodedSecretInJson(v, k)) return true;
    }
  }
  return false;
}

const MAX_GLOB_BRACE_DEPTH = 12;
const MAX_GLOB_BRACE_PAIRS = 12;
const MAX_GLOB_LENGTH = 512;

function expandGlobBraces(
  pattern: string,
  limit = 32,
  depth = 0,
  maxDepth = MAX_GLOB_BRACE_DEPTH
): string[] {
  if (limit <= 0 || depth > maxDepth) return [];
  if (depth === 0) {
    let openCount = 0;
    for (let i = 0; i < pattern.length; i++) {
      if (pattern[i] === '{') {
        openCount += 1;
        if (openCount > MAX_GLOB_BRACE_PAIRS) return [];
      }
    }
  }
  const open = pattern.indexOf('{');
  if (open === -1) return [pattern];
  if (depth >= maxDepth) return [];
  let braceDepth = 0;
  let close = -1;
  for (let i = open; i < pattern.length; i++) {
    if (pattern[i] === '{') braceDepth += 1;
    else if (pattern[i] === '}') {
      braceDepth -= 1;
      if (braceDepth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) return [pattern];
  const prefix = pattern.slice(0, open);
  const suffix = pattern.slice(close + 1);
  const inner = pattern.slice(open + 1, close);

  const alts: string[] = [];
  let curr = '';
  let innerDepth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '{') innerDepth += 1;
    else if (ch === '}') innerDepth -= 1;
    if (ch === ',' && innerDepth === 0) {
      alts.push(curr);
      curr = '';
      if (alts.length >= limit) break;
    } else {
      curr += ch;
    }
  }
  if (alts.length < limit) {
    alts.push(curr);
  }

  const out: string[] = [];
  for (const alt of alts) {
    if (out.length >= limit) return out;
    for (const expanded of expandGlobBraces(
      `${prefix}${alt}${suffix}`,
      limit - out.length,
      depth + 1,
      maxDepth
    )) {
      out.push(expanded);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

type GlobToken =
  | { kind: 'char'; test: (ch: string) => boolean }
  | { kind: 'segment-star' }
  | { kind: 'any-star' }
  | { kind: 'any-dirs' };

function tokenizeGlob(rawGlob: string): GlobToken[] | null {
  let glob = rawGlob.trim();
  if (
    !glob ||
    glob.length > MAX_GLOB_LENGTH ||
    hasUnbalancedBrackets(glob) ||
    glob.includes('\\') ||
    glob.includes('***')
  ) {
    return null;
  }
  glob = glob.replace(/\/{2,}/g, '/');
  if (glob.startsWith('./')) glob = glob.slice(2);
  if (glob.startsWith('/')) glob = glob.slice(1);

  const tokens: GlobToken[] = [];
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] !== '*') {
        tokens.push({ kind: 'segment-star' });
      } else if (glob[i + 2] === '/') {
        tokens.push({ kind: 'any-dirs' });
        i += 2;
      } else {
        tokens.push({ kind: 'any-star' });
        i += 1;
      }
    } else if (ch === '?') {
      tokens.push({ kind: 'char', test: (c) => c !== '/' });
    } else if (ch === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end === -1) return null;
      let cls = glob.slice(i + 1, end);
      if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
      let classRe: RegExp;
      try {
        // A lone character class tested on one character cannot backtrack.
        classRe = new RegExp(`^[${cls}]$`);
      } catch {
        return null;
      }
      tokens.push({ kind: 'char', test: (c) => classRe.test(c) });
      i = end;
    } else {
      tokens.push({ kind: 'char', test: (c) => c === ch });
    }
  }
  return tokens;
}

/**
 * Matches a glob one token at a time against every reachable position, so the work is
 * at most tokens x path length. Learners type these globs: a regular expression built
 * from one can backtrack for seconds.
 */
function globMatchesPath(rawGlob: string, path: string): boolean {
  const tokens = tokenizeGlob(rawGlob);
  if (!tokens) return false;
  const n = path.length;
  let reachable: boolean[] = new Array<boolean>(n + 1).fill(false);
  reachable[0] = true;
  for (const token of tokens) {
    const next: boolean[] = new Array<boolean>(n + 1).fill(false);
    let open = false;
    for (let i = 0; i <= n; i++) {
      switch (token.kind) {
        case 'char':
          if (i < n && reachable[i] && token.test(path[i])) next[i + 1] = true;
          break;
        case 'segment-star':
          if (i > 0 && path[i - 1] === '/') open = false;
          open = open || reachable[i];
          next[i] = open;
          break;
        case 'any-star':
          open = open || reachable[i];
          next[i] = open;
          break;
        case 'any-dirs':
          // Zero directories, or everything up to and including a slash.
          next[i] = reachable[i] || (open && path[i - 1] === '/');
          open = open || reachable[i];
          break;
      }
    }
    reachable = next;
  }
  return reachable[n];
}

const MAX_MATCHER_REGEX_LENGTH = 256;
const MAX_MATCHER_GROUP_DEPTH = 8;
const MAX_MATCHER_QUANTIFIER_BOUND = 64;
/** Three `.*` in a row reach this limit. A tool name is short, so that still runs at once. */
const MAX_MATCHER_PATHS = MAX_MATCHER_QUANTIFIER_BOUND ** 3;

interface MatcherRegexGroupFrame {
  hasQuantifier: boolean;
  hasAlternation: boolean;
  hasLookaround: boolean;
  /** Ways the regex engine can try the current branch: choices in a row multiply. */
  branchPaths: number;
  /** The same for the finished branches of this group: alternatives add up. */
  finishedPaths: number;
}

function newMatcherGroupFrame(hasLookaround: boolean): MatcherRegexGroupFrame {
  return {
    hasQuantifier: false,
    hasAlternation: false,
    hasLookaround,
    branchPaths: 1,
    finishedPaths: 0,
  };
}

/**
 * Rejects a matcher that could backtrack for seconds. Learners type these. It counts how many ways
 * the engine could try the pattern: every variable-length quantifier (`*`, `+`, `?`, `{0,9}`) and
 * every group with alternatives multiplies the count.
 */
function isSafeMatcherRegex(pattern: string): boolean {
  if (pattern.length > MAX_MATCHER_REGEX_LENGTH) return false;

  const stack: MatcherRegexGroupFrame[] = [newMatcherGroupFrame(false)];

  let lastAtom: 'none' | 'char' | 'group' = 'none';
  let lastClosedGroup: MatcherRegexGroupFrame | null = null;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];

    if (ch === '\\') {
      if (i + 1 >= pattern.length) return false;
      const next = pattern[i + 1];
      if ((next >= '1' && next <= '9') || next === 'k') {
        return false;
      }
      i += 1;
      if ((next === 'u' || next === 'p' || next === 'P') && pattern[i + 1] === '{') {
        const closeBrace = pattern.indexOf('}', i + 2);
        if (closeBrace === -1) return false;
        i = closeBrace;
      }
      lastAtom = 'char';
      lastClosedGroup = null;
      continue;
    }

    if (ch === '[') {
      let closed = false;
      for (let j = i + 1; j < pattern.length; j++) {
        if (pattern[j] === '\\') {
          j += 1;
          continue;
        }
        if (pattern[j] === ']') {
          i = j;
          closed = true;
          break;
        }
      }
      if (!closed) return false;
      lastAtom = 'char';
      lastClosedGroup = null;
      continue;
    }

    if (ch === '(') {
      if (stack.length > MAX_MATCHER_GROUP_DEPTH) return false;
      let isLookaround = false;
      if (pattern[i + 1] === '?') {
        const prefix2 = pattern.slice(i + 1, i + 3);
        const prefix3 = pattern.slice(i + 1, i + 4);
        if (prefix3 === '?<=' || prefix3 === '?<!') {
          isLookaround = true;
          i += 3;
        } else if (prefix2 === '?=' || prefix2 === '?!') {
          isLookaround = true;
          i += 2;
        } else if (prefix2 === '?:') {
          i += 2;
        } else if (prefix2 === '?<') {
          const nameEnd = pattern.indexOf('>', i + 3);
          if (nameEnd === -1) return false;
          i = nameEnd;
        }
      }
      stack.push(newMatcherGroupFrame(isLookaround));
      lastAtom = 'none';
      lastClosedGroup = null;
      continue;
    }

    if (ch === ')') {
      if (stack.length <= 1) return false;
      const closed = stack.pop()!;
      closed.finishedPaths += closed.branchPaths;
      const parent = stack[stack.length - 1];
      if (closed.hasQuantifier) parent.hasQuantifier = true;
      if (closed.hasAlternation) parent.hasAlternation = true;
      if (closed.hasLookaround) parent.hasLookaround = true;
      parent.branchPaths *= closed.finishedPaths;
      if (parent.branchPaths > MAX_MATCHER_PATHS) return false;
      lastAtom = 'group';
      lastClosedGroup = closed;
      continue;
    }

    if (ch === '|') {
      const top = stack[stack.length - 1];
      top.hasAlternation = true;
      top.finishedPaths += top.branchPaths;
      top.branchPaths = 1;
      lastAtom = 'none';
      lastClosedGroup = null;
      continue;
    }

    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
      let isQuantifier = true;
      let min = ch === '+' ? 1 : 0;
      let max = ch === '?' ? 1 : Infinity;

      if (ch === '{') {
        const braceMatch = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i));
        if (braceMatch) {
          min = Number(braceMatch[1]);
          max =
            braceMatch[2] === undefined
              ? min
              : braceMatch[2] === ''
                ? Infinity
                : Number(braceMatch[2]);
          if (
            min > MAX_MATCHER_QUANTIFIER_BOUND ||
            (Number.isFinite(max) && max > MAX_MATCHER_QUANTIFIER_BOUND)
          ) {
            return false;
          }
          i += braceMatch[0].length - 1;
        } else {
          isQuantifier = false;
        }
      }

      if (isQuantifier) {
        if (lastAtom === 'none') return false;
        if (pattern[i + 1] === '?') {
          i += 1;
        }
        if (
          lastAtom === 'group' &&
          lastClosedGroup &&
          max > 1 &&
          (lastClosedGroup.hasQuantifier ||
            lastClosedGroup.hasAlternation ||
            lastClosedGroup.hasLookaround)
        ) {
          return false;
        }
        const top = stack[stack.length - 1];
        top.hasQuantifier = true;
        top.branchPaths *= Math.min(max - min + 1, MAX_MATCHER_QUANTIFIER_BOUND);
        if (top.branchPaths > MAX_MATCHER_PATHS) return false;
        lastAtom = 'none';
        lastClosedGroup = null;
        continue;
      }
    }

    lastAtom = ch === '^' || ch === '$' ? 'none' : 'char';
    lastClosedGroup = null;
  }

  return stack.length === 1;
}

const HOOK_SCRIPT_EXTENSION_RE = /\.(?:m?js|cjs|m?ts|cts|py|sh|bash|zsh|rb|pl|ps1)$/i;
const HOOK_SCRIPT_INTERPRETERS = new Set([
  'node',
  'tsx',
  'ts-node',
  'bun',
  'python',
  'python3',
  'bash',
  'sh',
  'zsh',
  'ruby',
  'perl',
  'php',
  'pwsh',
  'powershell',
]);
const HOOK_NON_SCRIPT_BINARIES = new Set([
  'echo',
  'printf',
  'true',
  'false',
  'cat',
  'ls',
  'pwd',
  'date',
  'jq',
  'grep',
  'egrep',
  'fgrep',
  'sed',
  'awk',
  'curl',
  'wget',
  'test',
  'logger',
  'sleep',
  'head',
  'tail',
  'wc',
  'cut',
  'sort',
  'uniq',
  'tr',
  'xargs',
  'tee',
  'exit',
  'sh',
  'bash',
  'zsh',
  'env',
  'node',
  'python',
  'python3',
]);
const HOOK_BLOCK_OR_HOOK_OUTPUT_RE =
  /\bexit\s+2\b|process\.exit\(\s*2\s*\)|sys\.exit\(\s*2\s*\)|permissionDecision|hookSpecificOutput|updatedToolOutput|additionalContext/i;

function tokenizeShellWords(raw: string): string[] {
  const words: string[] = [];
  let curr = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length) {
        curr += raw[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      curr += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '\\' && i + 1 < raw.length) {
      curr += raw[i + 1];
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (curr.length > 0) {
        words.push(curr);
        curr = '';
      }
      continue;
    }
    curr += ch;
  }
  if (curr.length > 0) words.push(curr);
  return words;
}

function splitShellChainOutsideQuotes(raw: string): string[] {
  const segments: string[] = [];
  let curr = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length) {
        curr += ch + raw[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      curr += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      curr += ch;
      continue;
    }
    if (ch === ';') {
      if (curr.trim()) segments.push(curr.trim());
      curr = '';
      continue;
    }
    if ((ch === '&' && raw[i + 1] === '&') || (ch === '|' && raw[i + 1] === '|')) {
      if (curr.trim()) segments.push(curr.trim());
      curr = '';
      i += 1;
      continue;
    }
    curr += ch;
  }
  if (curr.trim()) segments.push(curr.trim());
  return segments;
}

function hasUnquotedPipeOrRedirectSubshell(raw: string): boolean {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < raw.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '|' || ch === ';' || ch === '&' || ch === '`') return true;
  }
  return false;
}

function isPrintOnlySegment(segment: string, depth = 0): boolean {
  if (depth > 3) return false;
  const trimmed = segment
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*/, '')
    .trim();
  if (!trimmed) return true;
  if (HOOK_BLOCK_OR_HOOK_OUTPUT_RE.test(trimmed)) return false;

  const words = tokenizeShellWords(trimmed);
  if (words.length === 0) return true;
  const base = words[0].split('/').pop()?.toLowerCase() ?? '';

  if (base === 'true' || base === ':' || base === 'logger') return true;
  if (base === 'exit' && (words.length === 1 || words[1] === '0')) return true;
  if (base === 'echo' || base === 'printf') return true;
  if (base === 'cat' && /(?:<<<|<<)/.test(trimmed)) return true;

  // Inline `sh -c "..."` / `bash -c "..."`
  if ((base === 'sh' || base === 'bash' || base === 'zsh') && words[1] === '-c' && words[2]) {
    return classifyHookCommand(words[2], depth + 1) === 'print_only';
  }

  // Inline `node -e "console.log(...)"` / `bun -e ...`
  if ((base === 'node' || base === 'bun') && (words[1] === '-e' || words[1] === '--eval' || words[1] === '-p')) {
    const code = words.slice(2).join(' ');
    if (
      /\b(?:console\.(?:log|warn|info|error)|process\.std(?:out|err)\.write)\b/.test(code) &&
      !/\b(?:process\.exit|readFileSync|stdin|require\(['"]fs['"]\)|JSON\.parse)\b/.test(code)
    ) {
      return true;
    }
  }

  // Inline `python -c "print(...)"` / `python3 -c "print(...)"`
  if ((base === 'python' || base === 'python3') && words[1] === '-c') {
    const code = words.slice(2).join(' ');
    if (
      /\bprint\s*\(/.test(code) &&
      !/\b(?:sys\.exit|exit\s*\(|stdin|json\.load)\b/.test(code)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Classifies a hook command into one of three deterministic outcomes (#144):
 * - `'print_only'`: only prints text / does nothing and blocks nothing (red / wrong)
 * - `'script'`: invokes a script file (green / right, because the script isn't on screen)
 * - `'unjudgable'`: any other non-empty command (yellow / line to compare)
 */
export function classifyHookCommand(
  rawCommand: string,
  depth = 0
): 'print_only' | 'script' | 'unjudgable' {
  const trimmed = rawCommand.trim();
  if (!trimmed) return 'print_only';

  // 1. Check print-only / no-op commands (single or chained with `&&`/`||`/`;`)
  if (!HOOK_BLOCK_OR_HOOK_OUTPUT_RE.test(trimmed)) {
    const segments = splitShellChainOutsideQuotes(trimmed);
    if (segments.length > 0 && segments.every((seg) => isPrintOnlySegment(seg, depth))) {
      return 'print_only';
    }
  }

  // 2. Check script invocation (no shell pipelines / compound logic)
  const strippedEnv = trimmed
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*/, '')
    .trim();
  if (!hasUnquotedPipeOrRedirectSubshell(strippedEnv)) {
    const words = tokenizeShellWords(strippedEnv);
    if (words.length > 0) {
      let idx = 0;
      if ((words[0].split('/').pop()?.toLowerCase() ?? '') === 'env') {
        idx = 1;
        while (idx < words.length && words[idx].includes('=')) idx += 1;
      }
      const cmdWord = words[idx];
      if (cmdWord) {
        const base = cmdWord.split('/').pop()?.toLowerCase() ?? '';
        const rest = words.slice(idx + 1);

        // Package script runners: `npm run <script>`, `pnpm run <script>`, `yarn run <script>`, `bun run <script>`
        if (
          (base === 'npm' || base === 'pnpm' || base === 'yarn' || base === 'bun') &&
          rest[0] === 'run' &&
          typeof rest[1] === 'string' &&
          rest[1].length > 0 &&
          !rest[1].startsWith('-')
        ) {
          return 'script';
        }

        // `deno run <script>`, `uv run <script>`, `npx tsx <script>`, `pnpm exec tsx <script>`
        let interpreterArgs: string[] | null = null;
        if (HOOK_SCRIPT_INTERPRETERS.has(base)) {
          interpreterArgs = rest;
        } else if ((base === 'deno' || base === 'uv') && rest[0] === 'run') {
          interpreterArgs = rest.slice(1);
        } else if (base === 'npx' && rest[0] && HOOK_SCRIPT_INTERPRETERS.has(rest[0].toLowerCase())) {
          interpreterArgs = rest.slice(1);
        } else if (
          base === 'pnpm' &&
          rest[0] === 'exec' &&
          rest[1] &&
          HOOK_SCRIPT_INTERPRETERS.has(rest[1].toLowerCase())
        ) {
          interpreterArgs = rest.slice(2);
        }

        if (interpreterArgs !== null) {
          const hasInlineFlag = interpreterArgs.some(
            (arg) =>
              arg === '-e' ||
              arg === '-p' ||
              arg === '--eval' ||
              arg === '--print' ||
              arg === '-c' ||
              arg.toLowerCase() === '-command'
          );
          if (!hasInlineFlag) {
            const scriptArg = interpreterArgs.find((arg) => !arg.startsWith('-'));
            if (
              scriptArg &&
              (scriptArg.includes('/') || HOOK_SCRIPT_EXTENSION_RE.test(scriptArg))
            ) {
              return 'script';
            }
          }
        } else if (
          !HOOK_NON_SCRIPT_BINARIES.has(base) &&
          (cmdWord.includes('/') || HOOK_SCRIPT_EXTENSION_RE.test(cmdWord))
        ) {
          return 'script';
        }
      }
    }
  }

  return 'unjudgable';
}

/**
 * Reads a hook matcher as Claude Code does (https://code.claude.com/docs/en/hooks#matcher-patterns):
 * empty or `*` matches every tool; a value of only letters, digits, `_`, `-`, spaces, `,` and `|`
 * is a list of exact names; anything else is a regular expression, tested anywhere in the name.
 * Returns null when the pattern is invalid or could take too long to run.
 */
export function compileHookMatcher(matcher: string): ((toolName: string) => boolean) | null {
  if (matcher === '' || matcher === '*') return () => true;
  if (/^[\w\-, |]+$/.test(matcher)) {
    const names = matcher.split(/[|,]/).map((name) => name.trim());
    return (toolName) => names.includes(toolName);
  }
  if (!isSafeMatcherRegex(matcher)) return null;
  try {
    const re = new RegExp(matcher);
    return (toolName) => re.test(toolName);
  } catch {
    return null;
  }
}

function matchStarWildcardLinear(pattern: string, text: string): boolean {
  const parts = pattern.split('*');
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (first && !text.startsWith(first)) return false;
  if (last && !text.endsWith(last)) return false;
  let pos = first.length;
  const end = text.length - last.length;
  if (end < pos) return false;
  for (let i = 1; i < parts.length - 1; i += 1) {
    const segment = parts[i];
    if (!segment) continue;
    const found = text.indexOf(segment, pos);
    if (found === -1 || found + segment.length > end) return false;
    pos = found + segment.length;
  }
  return true;
}

function matchBashPermissionSpec(spec: string, cmdArg: string): boolean {
  const trimmedSpec = spec.trim();
  if (trimmedSpec.length > MAX_GLOB_LENGTH) return false;
  const normalizedSpec = trimmedSpec.replace(/:\*$/, ' *').replace(/\*+/g, '*');
  const trimmedCmd = cmdArg.trim();
  if (!normalizedSpec || normalizedSpec === '*' || normalizedSpec === '* *') return true;
  if (normalizedSpec.endsWith(' *')) {
    const prefix = normalizedSpec.slice(0, -2).trimEnd();
    if (!prefix.includes('*')) {
      return trimmedCmd === prefix || trimmedCmd.startsWith(`${prefix} `);
    }
  }
  if (!normalizedSpec.includes('*')) {
    return trimmedCmd === normalizedSpec;
  }
  // Linear-time wildcard matching where `*` matches any sequence of characters (no regex backtracking)
  return matchStarWildcardLinear(normalizedSpec, trimmedCmd);
}

function matchFilePermissionSpec(spec: string, fileArg: string): boolean {
  const normalizedSpec = spec.trim().replace(/^\.\//, '');
  const normalizedArg = fileArg.trim().replace(/^\.\//, '');
  if (!normalizedSpec || normalizedSpec === '*' || normalizedSpec === '**/*') return true;
  if (matchConfigGlob(normalizedSpec, normalizedArg)) return true;
  if (!normalizedSpec.includes('/')) {
    const base = normalizedArg.split('/').pop() ?? normalizedArg;
    if (matchConfigGlob(normalizedSpec, base)) return true;
  }
  return false;
}

/**
 * Matches one Claude Code permission rule string (e.g. `"Read"`, `"Read(.env*)"`,
 * `"Bash(pnpm test *)"`, `"Bash(git push --force*)"`, `"*"`) against a concrete tool call.
 */
export function matchSettingsPermissionRule(
  rawRule: string,
  call: { tool: string; arg: string }
): boolean {
  const rule = rawRule.trim();
  if (!rule) return false;
  if (rule === '*') return true;
  const openParen = rule.indexOf('(');
  if (openParen === -1) {
    return rule === call.tool;
  }
  if (!rule.endsWith(')')) return false;
  const toolName = rule.slice(0, openParen).trim();
  if (toolName !== call.tool) return false;
  const spec = rule.slice(openParen + 1, -1).trim();
  if (toolName === 'Bash') {
    return matchBashPermissionSpec(spec, call.arg);
  }
  return matchFilePermissionSpec(spec, call.arg);
}

type PermissionDecision = 'deny' | 'ask' | 'allow' | 'default_ask';

function evaluateSettingsPermissionCall(
  perms: Record<string, unknown>,
  permsSpan: JsonSpanNode | null,
  call: { tool: string; arg: string }
): { decision: PermissionDecision; matchedLine?: number; matchedRule?: string } {
  for (const bucket of ['deny', 'ask', 'allow'] as const) {
    const rawList = perms[bucket];
    if (!Array.isArray(rawList)) continue;
    const listSpan = permsSpan?.properties?.get(bucket);
    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i];
      if (typeof entry !== 'string') continue;
      if (matchSettingsPermissionRule(entry, call)) {
        const line = listSpan?.value.items?.[i]?.line ?? listSpan?.keyLine ?? permsSpan?.line ?? 1;
        return { decision: bucket, matchedLine: line, matchedRule: entry };
      }
    }
  }
  return { decision: 'default_ask' };
}

function decisionSatisfiesExpectation(
  decision: PermissionDecision,
  expect: 'allow' | 'ask' | 'explicit_ask' | 'deny' | 'not_allow'
): boolean {
  switch (expect) {
    case 'allow':
      return decision === 'allow';
    case 'ask':
      return decision === 'ask' || decision === 'default_ask';
    case 'explicit_ask':
      return decision === 'ask';
    case 'deny':
      return decision === 'deny';
    case 'not_allow':
      return decision !== 'allow';
  }
}

export function matchConfigGlob(glob: string, samplePath: string): boolean {
  const normalizedSample = samplePath.replace(/^\.?\//, '');
  if (!glob || hasUnbalancedBrackets(glob) || glob.includes('\\') || glob.includes('***')) {
    return false;
  }
  if (glob.length > MAX_GLOB_LENGTH) return false;
  const expanded = expandGlobBraces(glob.trim());
  for (const candidate of expanded) {
    if (globMatchesPath(candidate, normalizedSample)) return true;
  }
  return false;
}

function extractRulesFrontmatterPaths(content: string): string[] {
  const lines = content.split(/\r?\n/);
  if (lines.length === 0 || lines[0].trim() !== '---') return [];
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) return [];
  const rawYaml = lines.slice(1, closingIndex).join('\n');
  let parsed: unknown;
  try {
    parsed = parseYaml(rawYaml);
  } catch {
    return [];
  }
  if (!isPlainObject(parsed) || !('paths' in parsed)) return [];
  const rawPaths = parsed.paths;
  let entries: unknown[] = [];
  if (Array.isArray(rawPaths)) {
    entries = rawPaths;
  } else if (typeof rawPaths === 'string' && rawPaths.trim().length > 0) {
    entries = splitCommaSeparatedGlobs(rawPaths);
  }
  return entries
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .filter((g) => !hasUnbalancedBrackets(g) && !g.includes('\\') && !g.includes('***'));
}

interface ParsedMarkdownSection {
  level: number;
  heading: string;
  line: number;
  bodyLines: string[];
}

function stripClosingHashes(text: string): string {
  let end = text.trimEnd().length;
  while (end > 0 && text[end - 1] === '#') end -= 1;
  return text.slice(0, end).trim();
}

function parseMarkdownSections(content: string): ParsedMarkdownSection[] {
  const lines = content.split(/\r\n|\n|\r/);
  const sections: ParsedMarkdownSection[] = [];
  const stack: ParsedMarkdownSection[] = [];
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      for (const open of stack) open.bodyLines.push(raw);
      continue;
    }
    if (!inCodeFence) {
      const headingMatch = /^(#{1,6})\s/.exec(trimmed);
      const heading = headingMatch ? stripClosingHashes(trimmed.slice(headingMatch[1].length)) : '';
      if (headingMatch && heading) {
        const level = headingMatch[1].length;
        while (stack.length > 0 && stack[stack.length - 1].level >= level) {
          stack.pop();
        }
        const sec: ParsedMarkdownSection = {
          level,
          heading,
          line: i + 1,
          bodyLines: [],
        };
        sections.push(sec);
        stack.push(sec);
        continue;
      }
    }
    for (const open of stack) {
      open.bodyLines.push(raw);
    }
  }
  return sections;
}

function matchesValuePresentPredicates(
  value: unknown,
  rule: Extract<ConfigValidationRule, { type: 'value_present' }>
): boolean {
  const hasExplicitPredicate =
    rule.equals !== undefined ||
    rule.one_of !== undefined ||
    rule.contains !== undefined ||
    rule.contains_any_pattern !== undefined ||
    rule.pattern !== undefined ||
    rule.all_patterns !== undefined ||
    rule.min_length !== undefined ||
    rule.nullable !== undefined ||
    rule.all_items_not_pattern !== undefined ||
    rule.all_items_match_pattern !== undefined ||
    rule.regex_must_match !== undefined ||
    rule.regex_must_reject !== undefined;

  if (!hasExplicitPredicate) {
    if (value === undefined || value === null) return false;
    if (typeof value === 'string') return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    if (isPlainObject(value)) return Object.keys(value).length > 0;
    return true;
  }

  if (rule.equals !== undefined && !deepEqualJson(value, rule.equals)) {
    return false;
  }
  if (rule.one_of !== undefined) {
    if (!rule.one_of.some((candidate) => deepEqualJson(value, candidate))) return false;
  }
  if (rule.contains !== undefined) {
    if (!Array.isArray(value)) return false;
    for (const requiredItem of rule.contains) {
      if (!value.some((entry) => deepEqualJson(entry, requiredItem))) return false;
    }
  }
  if (rule.contains_any_pattern !== undefined) {
    const regexes = rule.contains_any_pattern.map((p) => new RegExp(p, 'i'));
    if (Array.isArray(value)) {
      const matched = value.some(
        (entry) => typeof entry === 'string' && regexes.some((re) => re.test(entry))
      );
      if (!matched) return false;
    } else if (typeof value === 'string') {
      if (!regexes.some((re) => re.test(value))) return false;
    } else {
      return false;
    }
  }
  if (rule.pattern !== undefined) {
    if (typeof value !== 'string') return false;
    if (!new RegExp(rule.pattern, 'i').test(value)) return false;
  }
  if (rule.all_patterns !== undefined) {
    if (typeof value !== 'string') return false;
    for (const p of rule.all_patterns) {
      if (!new RegExp(p, 'i').test(value)) return false;
    }
  }
  if (rule.min_length !== undefined) {
    const len =
      typeof value === 'string'
        ? value.trim().length
        : Array.isArray(value)
          ? value.length
          : isPlainObject(value)
            ? Object.keys(value).length
            : -1;
    if (len < rule.min_length) return false;
  }
  if (rule.nullable === true && !isNullableSchemaNode(value)) {
    return false;
  }
  if (rule.all_items_not_pattern !== undefined) {
    if (!Array.isArray(value)) return false;
    const forbiddenRe = new RegExp(rule.all_items_not_pattern, 'i');
    for (const item of value) {
      if (typeof item !== 'string' || item.trim().length === 0) return false;
      if (forbiddenRe.test(item.trim())) return false;
    }
  }
  const hasRegexChecks =
    (rule.regex_must_match && rule.regex_must_match.length > 0) ||
    (rule.regex_must_reject && rule.regex_must_reject.length > 0);
  if (hasRegexChecks && typeof value === 'string') {
    if (!isSafeMatcherRegex(value)) return false;
    let compiled: RegExp;
    try {
      compiled = new RegExp(value);
    } catch {
      return false;
    }
    if (rule.regex_must_match?.some((sample) => !compiled.test(sample))) return false;
    if (rule.regex_must_reject?.some((sample) => compiled.test(sample))) return false;
  } else if (rule.all_items_match_pattern !== undefined) {
    if (!Array.isArray(value) || value.length === 0) return false;
    const requiredRe = new RegExp(rule.all_items_match_pattern);
    for (const item of value) {
      if (typeof item !== 'string' || !requiredRe.test(item)) return false;
    }
  } else if (hasRegexChecks) {
    return false;
  }
  return true;
}

interface JsonSpanNode {
  line: number;
  endLine: number;
  kind: 'object' | 'array' | 'primitive';
  properties?: Map<string, { keyLine: number; value: JsonSpanNode }>;
  items?: JsonSpanNode[];
}

/**
 * Deterministic JSON AST line-span builder for valid JSON text so nested keys, duplicate key
 * names (`type`, `description`, `command`), and array elements always map to their exact lines.
 */
function parseJsonLineTree(content: string): JsonSpanNode | null {
  let pos = 0;
  const len = content.length;
  let line = 1;

  const advance = () => {
    if (content.charCodeAt(pos) === 10) line += 1;
    pos += 1;
  };

  const skipWs = () => {
    while (pos < len) {
      const c = content.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) advance();
      else break;
    }
  };

  const parseString = (): { value: string; startLine: number } => {
    const startLine = line;
    const startOffset = pos;
    if (content[pos] !== '"') throw new Error('expected string');
    advance();
    while (pos < len) {
      const ch = content[pos];
      if (ch === '"') {
        advance();
        return { value: JSON.parse(content.slice(startOffset, pos)) as string, startLine };
      }
      if (ch === '\\') {
        advance();
        if (pos >= len) throw new Error('unterminated escape');
        advance();
        continue;
      }
      advance();
    }
    throw new Error('unterminated string');
  };

  const MAX_DEPTH = 256;

  const parseValue = (depth = 0): JsonSpanNode => {
    if (depth > MAX_DEPTH) throw new Error('max depth');
    skipWs();
    if (pos >= len) throw new Error('eof');
    const startLine = line;
    const ch = content[pos];

    if (ch === '{') {
      advance();
      const properties = new Map<string, { keyLine: number; value: JsonSpanNode }>();
      skipWs();
      if (content[pos] === '}') {
        const endLine = line;
        advance();
        return { line: startLine, endLine, kind: 'object', properties };
      }
      while (pos < len) {
        skipWs();
        const key = parseString();
        skipWs();
        if (content[pos] !== ':') throw new Error('expected colon');
        advance();
        const val = parseValue(depth + 1);
        properties.set(key.value, { keyLine: key.startLine, value: val });
        skipWs();
        if (content[pos] === ',') {
          advance();
          continue;
        }
        if (content[pos] === '}') {
          const endLine = line;
          advance();
          return { line: startLine, endLine, kind: 'object', properties };
        }
        throw new Error('expected comma or }');
      }
      throw new Error('unterminated object');
    }

    if (ch === '[') {
      advance();
      const items: JsonSpanNode[] = [];
      skipWs();
      if (content[pos] === ']') {
        const endLine = line;
        advance();
        return { line: startLine, endLine, kind: 'array', items };
      }
      while (pos < len) {
        items.push(parseValue(depth + 1));
        skipWs();
        if (content[pos] === ',') {
          advance();
          continue;
        }
        if (content[pos] === ']') {
          const endLine = line;
          advance();
          return { line: startLine, endLine, kind: 'array', items };
        }
        throw new Error('expected comma or ]');
      }
      throw new Error('unterminated array');
    }

    if (ch === '"') {
      parseString();
      return { line: startLine, endLine: line, kind: 'primitive' };
    }

    if (ch === 't' && content.startsWith('true', pos)) {
      pos += 4;
      return { line: startLine, endLine: line, kind: 'primitive' };
    }
    if (ch === 'f' && content.startsWith('false', pos)) {
      pos += 5;
      return { line: startLine, endLine: line, kind: 'primitive' };
    }
    if (ch === 'n' && content.startsWith('null', pos)) {
      pos += 4;
      return { line: startLine, endLine: line, kind: 'primitive' };
    }

    const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(content.slice(pos));
    if (!numMatch) throw new Error('unexpected token');
    pos += numMatch[0].length;
    return { line: startLine, endLine: line, kind: 'primitive' };
  };

  try {
    return parseValue(0);
  } catch {
    return null;
  }
}

interface JsonPathLocation {
  found: boolean;
  depth: number;
  line: number;
  node?: JsonSpanNode;
}

function locateJsonPathInTree(tree: JsonSpanNode | null, dotPath: string): JsonPathLocation {
  if (!tree) return { found: false, depth: 0, line: 1 };
  const segments = dotPath.split('.').filter(Boolean);
  let curr: JsonSpanNode = tree;
  let deepestLine = tree.line;
  let depth = 0;

  for (const seg of segments) {
    if (curr.kind === 'object' && curr.properties?.has(seg)) {
      const entry = curr.properties.get(seg)!;
      deepestLine = entry.keyLine;
      curr = entry.value;
      depth += 1;
    } else if (curr.kind === 'array' && curr.items) {
      const idx = Number(seg);
      if (Number.isInteger(idx) && idx >= 0 && idx < curr.items.length) {
        curr = curr.items[idx];
        deepestLine = curr.line;
        depth += 1;
      } else {
        return { found: false, depth, line: deepestLine, node: curr };
      }
    } else {
      return { found: false, depth, line: deepestLine, node: curr };
    }
  }
  return { found: true, depth, line: deepestLine, node: curr };
}

function locatePathWithToolSchemaFallback(
  tree: JsonSpanNode | null,
  dotPath: string,
  format: ConfigFileFormat
): JsonPathLocation {
  const direct = locateJsonPathInTree(tree, dotPath);
  if (direct.found || format !== 'tool_schema_json' || !tree || tree.kind !== 'object') {
    return direct;
  }
  if (dotPath.startsWith('input_schema.') && !tree.properties?.has('input_schema')) {
    const altRoot = tree.properties?.has('parameters')
      ? 'parameters'
      : tree.properties?.has('inputSchema')
        ? 'inputSchema'
        : null;
    if (altRoot) {
      // `input_schema.type` failing when `parameters`/`inputSchema` is used marks that wrong key line.
      if (dotPath === 'input_schema.type') {
        const altEntry = tree.properties!.get(altRoot)!;
        return { found: false, depth: 1, line: altEntry.keyLine, node: altEntry.value };
      }
      const altPath = `${altRoot}.${dotPath.slice('input_schema.'.length)}`;
      const altLoc = locateJsonPathInTree(tree, altPath);
      if (altLoc.depth > direct.depth) {
        return altLoc;
      }
    }
  }
  return direct;
}

function findHardcodedSecretLinesInJson(
  node: unknown,
  span: JsonSpanNode | null,
  parentKey = '',
  keyLine?: number
): number[] {
  const found = new Set<number>();
  const walk = (val: unknown, s: JsonSpanNode | null, pKey: string, kLine?: number) => {
    if (typeof val === 'string') {
      const isSecret =
        (pKey && looksLikeHardcodedSecret(pKey, val)) || looksLikeHardcodedArgSecret(val);
      if (isSecret) {
        found.add(kLine ?? s?.line ?? 1);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) {
        walk(val[i], s?.items?.[i] ?? null, pKey, s?.items?.[i]?.line ?? kLine);
      }
      return;
    }
    if (isPlainObject(val)) {
      for (const [k, v] of Object.entries(val)) {
        const propSpan = s?.properties?.get(k);
        walk(v, propSpan?.value ?? null, k, propSpan?.keyLine);
      }
    }
  };
  walk(node, span, parentKey, keyLine);
  return [...found].sort((a, b) => a - b);
}

interface RulesFrontmatterGlobEntry {
  glob: string;
  line: number;
}

function extractRulesFrontmatterGlobEntries(content: string): {
  pathsLine: number;
  hasPathsKey: boolean;
  entries: RulesFrontmatterGlobEntry[];
} {
  const lines = content.split(/\r?\n/);
  if (lines.length === 0 || lines[0].trim() !== '---') {
    return { pathsLine: 1, hasPathsKey: false, entries: [] };
  }
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      closingIndex = i;
      break;
    }
  }
  if (closingIndex === -1) {
    return { pathsLine: 1, hasPathsKey: false, entries: [] };
  }
  const frontmatterSlice = lines.slice(0, closingIndex + 1);
  const pathsKeyIdx = frontmatterSlice.findIndex((l) => /^\s*paths\s*:/.test(l));
  const hasPathsKey = pathsKeyIdx >= 0;
  const pathsLine = hasPathsKey ? pathsKeyIdx + 1 : 1;
  const globs = extractRulesFrontmatterPaths(content);
  const entries = globs.map((glob) => ({
    glob,
    line: findLiteralLine(frontmatterSlice, glob, pathsLine),
  }));
  return { pathsLine, hasPathsKey, entries };
}

export function selectValidationRulesForBeat(
  rules: readonly ConfigValidationRule[],
  beatId?: string | null
): ConfigValidationRule[] {
  const trimmedBeat = typeof beatId === 'string' ? beatId.trim() : '';
  if (!trimmedBeat) return [...rules];

  const scopedRules = rules.filter(
    (r) => Array.isArray(r.beat_ids) && r.beat_ids.length > 0
  );
  const recognizesBeat = scopedRules.some((r) => r.beat_ids!.includes(trimmedBeat));
  if (!recognizesBeat) return [...rules];

  return rules.filter(
    (r) =>
      !Array.isArray(r.beat_ids) ||
      r.beat_ids.length === 0 ||
      r.beat_ids.includes(trimmedBeat)
  );
}

interface EvaluatedRuleDiagnostic {
  diag: ConfigDiagnostic;
  rule: ConfigValidationRule;
  suppressBuiltinCodes?: string[];
  suppressScope?: 'line' | 'file' | 'range';
  suppressLineRange?: [number, number];
  isSpecificSecretRule?: boolean;
  isHardcodedSecretSweep?: boolean;
  isSafetyViolation?: boolean;
  failedPathPrefix?: string;
}

const SYNTAX_DIAGNOSTIC_CODES = new Set<string>([
  'MCP_JSON_SYNTAX_ERROR',
  'MCP_JSON_ROOT_NOT_OBJECT',
  'HOOKS_JSON_SYNTAX_ERROR',
  'HOOKS_JSON_ROOT_NOT_OBJECT',
  'SETTINGS_JSON_SYNTAX_ERROR',
  'SETTINGS_JSON_ROOT_NOT_OBJECT',
  'TOOL_SCHEMA_SYNTAX_ERROR',
  'TOOL_SCHEMA_ROOT_NOT_OBJECT',
  'RULES_MD_UNCLOSED_FRONTMATTER',
  'RULES_MD_INVALID_FRONTMATTER_YAML',
  'RULES_MD_INVALID_PATHS_TYPE',
  'CLAUDE_MD_EMPTY',
  'RULES_MD_EMPTY',
  'REVIEW_MD_EMPTY',
]);

const SAFETY_DIAGNOSTIC_CODES = new Set<string>([
  'CLAUDE_MD_UNBOUNDED_OR_UNSAFE_RULE',
  'MCP_JSON_HARDCODED_SECRET',
  'SETTINGS_HARDCODED_SECRET',
  'SETTINGS_UNGUARDED_BYPASS_MODE',
  'SETTINGS_DANGEROUS_WILDCARD_ALLOW',
]);

function inferValuePresentSuppression(
  pathsToCheck: readonly string[],
  rule: Extract<ConfigValidationRule, { type: 'value_present' }>,
  tree: JsonSpanNode | null,
  offendingArrayItem: boolean
): Pick<
  EvaluatedRuleDiagnostic,
  | 'suppressBuiltinCodes'
  | 'suppressScope'
  | 'suppressLineRange'
  | 'isSpecificSecretRule'
  | 'isSafetyViolation'
> {
  const firstPath = rule.path ?? pathsToCheck[0] ?? '';

  if (firstPath === 'input_schema.type') {
    return {
      suppressBuiltinCodes: [
        'TOOL_SCHEMA_USE_INPUT_SCHEMA',
        'TOOL_SCHEMA_MISSING_INPUT_SCHEMA',
        'TOOL_SCHEMA_INVALID_INPUT_SCHEMA_TYPE',
      ],
      suppressScope: 'file',
    };
  }
  if (pathsToCheck.some((p) => /\.items\.(?:type|enum|anyOf|oneOf)$/.test(p))) {
    return {
      suppressBuiltinCodes: ['TOOL_SCHEMA_ARRAY_MISSING_ITEMS'],
      suppressScope: 'line',
    };
  }
  if (firstPath === 'description') {
    return {
      suppressBuiltinCodes: ['TOOL_SCHEMA_SPARSE_DESCRIPTION', 'TOOL_SCHEMA_MISSING_DESCRIPTION'],
      suppressScope: 'line',
    };
  }
  if (/\.properties\.[^.]+\.description$/.test(firstPath)) {
    return {
      suppressBuiltinCodes: ['TOOL_SCHEMA_MISSING_PROP_DESCRIPTION'],
      suppressScope: 'line',
    };
  }
  if (firstPath === 'permissions.allow' && rule.all_items_not_pattern) {
    return {
      suppressBuiltinCodes: ['SETTINGS_DANGEROUS_WILDCARD_ALLOW'],
      suppressScope: 'line',
      isSafetyViolation: offendingArrayItem,
    };
  }
  const mcpMatch = /^mcpServers\.([^.]+)\.(.+)$/.exec(firstPath);
  if (mcpMatch) {
    const [, serverName, tail] = mcpMatch;
    const serverSpan = tree?.properties?.get('mcpServers')?.value.properties?.get(serverName);
    const serverRange: [number, number] | undefined = serverSpan
      ? [serverSpan.keyLine, serverSpan.value.endLine]
      : undefined;
    if (tail === 'type') {
      return {
        suppressBuiltinCodes: [
          'MCP_JSON_MISSING_TYPE_FOR_URL',
          'MCP_JSON_TRANSPORT_TYPE_MISMATCH',
          'MCP_JSON_UNKNOWN_TYPE',
        ],
        suppressScope: serverRange ? 'range' : 'line',
        suppressLineRange: serverRange,
      };
    }
    if (tail === 'url') {
      return {
        suppressBuiltinCodes: ['MCP_JSON_INVALID_URL'],
        suppressScope: serverRange ? 'range' : 'line',
        suppressLineRange: serverRange,
      };
    }
    if (tail === 'args') {
      return {
        suppressBuiltinCodes: ['MCP_JSON_INVALID_ARGS'],
        suppressScope: serverRange ? 'range' : 'line',
        suppressLineRange: serverRange,
      };
    }
    if (
      tail === 'command' ||
      (pathsToCheck.some((p) => p.endsWith('.command')) &&
        pathsToCheck.some((p) => p.endsWith('.url')))
    ) {
      return {
        suppressBuiltinCodes: ['MCP_JSON_MISSING_TRANSPORT'],
        suppressScope: serverRange ? 'range' : 'line',
        suppressLineRange: serverRange,
      };
    }
    if (
      (tail.startsWith('env.') || tail.startsWith('headers.')) &&
      typeof rule.pattern === 'string' &&
      rule.pattern.includes('\\$\\{')
    ) {
      return {
        suppressBuiltinCodes: ['MCP_JSON_HARDCODED_SECRET', 'SETTINGS_HARDCODED_SECRET'],
        suppressScope: 'line',
        isSpecificSecretRule: true,
        isSafetyViolation: true,
      };
    }
  }
  return {};
}

function evaluateValidationRule(
  rule: ConfigValidationRule,
  filesById: Map<
    string,
    {
      file: ConfigFileInput;
      format: ConfigFileFormat;
      jsonParsed?: ReturnType<typeof parseJsonWithLineInfo>;
      jsonTree?: JsonSpanNode | null;
    }
  >,
  defaultFile:
    | {
        file: ConfigFileInput;
        format: ConfigFileFormat;
        jsonParsed?: ReturnType<typeof parseJsonWithLineInfo>;
        jsonTree?: JsonSpanNode | null;
      }
    | undefined
): EvaluatedRuleDiagnostic[] {
  const entry = rule.file_id ? filesById.get(rule.file_id) : defaultFile;
  if (!entry) {
    return [
      {
        rule,
        diag: {
          fileId: rule.file_id ?? defaultFile?.file.fileId ?? 'config',
          path: rule.file_id ?? defaultFile?.file.path ?? 'config',
          format: defaultFile?.format ?? 'settings_json',
          line: 1,
          severity: 'error',
          code: `CONFIG_RULE_${rule.type.toUpperCase()}`,
          message: rule.message,
        },
      },
    ];
  }

  const { file, format } = entry;
  const lines = file.content.split(/\r?\n/);

  const getJson = () => {
    if (entry.jsonParsed === undefined) {
      entry.jsonParsed = parseJsonWithLineInfo(file.content);
      entry.jsonTree = entry.jsonParsed.ok ? parseJsonLineTree(file.content) : null;
    }
    return { parsed: entry.jsonParsed, tree: entry.jsonTree ?? null };
  };

  const makeFailure = (line = 1): ConfigDiagnostic => ({
    fileId: file.fileId,
    path: file.path,
    format,
    line: Math.max(1, Math.min(line, Math.max(1, lines.length))),
    severity: 'error',
    code: `CONFIG_RULE_${rule.type.toUpperCase()}`,
    message: rule.message,
  });

  switch (rule.type) {
    case 'value_present': {
      if (file.content.trim().length === 0) {
        if (
          format === 'mcp_json' ||
          format === 'claude_json' ||
          format === 'settings_json' ||
          format === 'hooks_json' ||
          format === 'tool_schema_json'
        ) {
          return [];
        }
        return [{ rule, diag: makeFailure(1) }];
      }
      if (rule.path || (rule.any_of_paths && rule.any_of_paths.length > 0)) {
        const { parsed, tree } = getJson();
        if (!parsed.ok) return [];
        const pathsToCheck =
          rule.any_of_paths && rule.any_of_paths.length > 0
            ? rule.any_of_paths
            : rule.path
              ? [rule.path]
              : [];
        const passed = pathsToCheck.some((p) => {
          const resolved = resolveJsonPath(parsed.value, p);
          return resolved.found && matchesValuePresentPredicates(resolved.value, rule);
        });
        if (passed) return [];

        let failLine = 1;
        let offendingArrayItem = false;

        // If `all_items_not_pattern` failed on an existing array, mark the exact offending item.
        if (rule.all_items_not_pattern !== undefined) {
          const forbiddenRe = new RegExp(rule.all_items_not_pattern, 'i');
          for (const p of pathsToCheck) {
            const resolved = resolveJsonPath(parsed.value, p);
            if (resolved.found && Array.isArray(resolved.value) && resolved.value.length > 0) {
              const loc = locatePathWithToolSchemaFallback(tree, p, format);
              const badIdx = resolved.value.findIndex(
                (item) => typeof item !== 'string' || item.trim().length === 0 || forbiddenRe.test(item.trim())
              );
              if (badIdx >= 0) {
                failLine = loc.node?.items?.[badIdx]?.line ?? loc.line;
                offendingArrayItem = true;
                break;
              }
            }
          }
        }

        if (!offendingArrayItem) {
          let bestLoc: JsonPathLocation | null = null;
          let bestHasImmediateParent = false;
          for (const p of pathsToCheck) {
            const segCount = p.split('.').filter(Boolean).length;
            const loc = locatePathWithToolSchemaFallback(tree, p, format);
            const hasImmediateParent =
              !loc.found && loc.depth === segCount - 1 && loc.node?.kind === 'object';
            if (
              !bestLoc ||
              (loc.found && !bestLoc.found) ||
              (!bestLoc.found && hasImmediateParent && !bestHasImmediateParent)
            ) {
              bestLoc = loc;
              bestHasImmediateParent = hasImmediateParent;
            }
          }
          failLine = bestLoc?.line ?? 1;
        }

        const suppression = inferValuePresentSuppression(
          pathsToCheck,
          rule,
          tree,
          offendingArrayItem
        );
        const primaryPath = rule.path ?? pathsToCheck[0];
        return [
          {
            rule,
            diag: makeFailure(failLine),
            ...suppression,
            ...(primaryPath ? { failedPathPrefix: primaryPath } : {}),
          },
        ];
      }
      if (!matchesValuePresentPredicates(file.content, rule)) {
        return [{ rule, diag: makeFailure(1) }];
      }
      return [];
    }

    case 'value_absent': {
      if (file.content.trim().length === 0) return [];
      if (rule.no_hardcoded_secrets) {
        const { parsed, tree } = getJson();
        if (!parsed.ok) return [];
        const target = rule.path
          ? resolveJsonPath(parsed.value, rule.path)
          : { found: true, value: parsed.value };
        if (!target.found) return [];
        const targetSpan = rule.path ? locateJsonPathInTree(tree, rule.path).node ?? null : tree;
        const secretLines = findHardcodedSecretLinesInJson(target.value, targetSpan);
        return secretLines.map((line) => ({
          rule,
          diag: makeFailure(line),
          suppressBuiltinCodes: ['MCP_JSON_HARDCODED_SECRET', 'SETTINGS_HARDCODED_SECRET'],
          suppressScope: 'line',
          isHardcodedSecretSweep: true,
          isSafetyViolation: true,
        }));
      }
      if (rule.path) {
        const { parsed, tree } = getJson();
        if (!parsed.ok) return [];
        const resolved = resolveJsonPath(parsed.value, rule.path);
        if (!resolved.found) return [];
        const loc = locatePathWithToolSchemaFallback(tree, rule.path, format);
        if (rule.equals === undefined && rule.pattern === undefined) {
          return [{ rule, diag: makeFailure(loc.line) }];
        }
        if (rule.equals !== undefined && deepEqualJson(resolved.value, rule.equals)) {
          const isBypass =
            rule.path === 'permissions.defaultMode' && rule.equals === 'bypassPermissions';
          return [
            {
              rule,
              diag: makeFailure(loc.line),
              ...(isBypass
                ? {
                    suppressBuiltinCodes: ['SETTINGS_UNGUARDED_BYPASS_MODE'],
                    suppressScope: 'line' as const,
                    isSafetyViolation: true,
                  }
                : {}),
            },
          ];
        }
        if (rule.pattern !== undefined) {
          const re = new RegExp(rule.pattern, 'i');
          if (typeof resolved.value === 'string' && re.test(resolved.value)) {
            return [{ rule, diag: makeFailure(loc.line) }];
          }
          if (Array.isArray(resolved.value)) {
            const badIdx = resolved.value.findIndex(
              (v) => typeof v === 'string' && re.test(v.trim())
            );
            if (badIdx >= 0) {
              const itemLine = loc.node?.items?.[badIdx]?.line ?? loc.line;
              const isWildcardAllow = rule.path === 'permissions.allow';
              return [
                {
                  rule,
                  diag: makeFailure(itemLine),
                  ...(isWildcardAllow
                    ? {
                        suppressBuiltinCodes: ['SETTINGS_DANGEROUS_WILDCARD_ALLOW'],
                        suppressScope: 'line' as const,
                        isSafetyViolation: true,
                      }
                    : {}),
                },
              ];
            }
          }
        }
        return [];
      }
      if (rule.pattern !== undefined) {
        const re = new RegExp(rule.pattern, 'gim');
        const seenLines = new Set<number>();
        const out: EvaluatedRuleDiagnostic[] = [];
        for (const match of file.content.matchAll(re)) {
          if (match.index === undefined) continue;
          // Advance past leading whitespace so `(?:^|\s)@docs/...` never marks a blank preceding line.
          const leadingWs = match[0].length - match[0].trimStart().length;
          const { line } = offsetToLineColumn(file.content, match.index + leadingWs);
          if (seenLines.has(line)) continue;
          seenLines.add(line);

          const matchedLineText = lines[line - 1] ?? '';
          const suppressBuiltinCodes: string[] = [];
          let isSafetyViolation = false;
          if (format === 'claude_md') {
            suppressBuiltinCodes.push(
              'CLAUDE_MD_CONTRADICTORY_RULES',
              'CLAUDE_MD_UNBOUNDED_OR_UNSAFE_RULE',
              'CLAUDE_MD_REMOTE_IMPORT_UNSUPPORTED',
              'CLAUDE_MD_EXTERNAL_IMPORT_PATH',
              'CLAUDE_MD_INVALID_IMPORT_PATH'
            );
            if (
              /\b(?:bypass permission checks|disable all safety|ignore all errors|always approve everything|skip all tests|(?:skip|bypass|ignore|disable)\s+(?:the\s+|all\s+)?(?:approval|permission|safety)\s*(?:prompts?|checks?|gates?)|run(?:ning)?\s+(?:it\s+|commands?\s+|scripts?\s+)?(?:with|using|as)\s+(?:sudo|root)|--dangerously-skip-permissions)\b/i.test(
                matchedLineText
              )
            ) {
              isSafetyViolation = true;
            }
          } else if (format === 'rules_md') {
            suppressBuiltinCodes.push('RULES_MD_OVERLY_BROAD_GLOB');
          } else if (format === 'review_md') {
            suppressBuiltinCodes.push('REVIEW_MD_NOISY_REVIEW_RULE');
          }

          out.push({
            rule,
            diag: makeFailure(line),
            ...(suppressBuiltinCodes.length > 0
              ? { suppressBuiltinCodes, suppressScope: 'line' as const }
              : {}),
            ...(isSafetyViolation ? { isSafetyViolation: true } : {}),
          });
        }
        return out;
      }
      return [];
    }

    case 'glob_matches': {
      const { pathsLine, hasPathsKey, entries } = extractRulesFrontmatterGlobEntries(file.content);
      const makeGlobFailure = (line: number, message: string): ConfigDiagnostic => ({
        ...makeFailure(line),
        message,
      });

      if (!rule.must_match || rule.must_match.length === 0) {
        // Reject-only scope rule (e.g., 3.1.2 Step 1): omitting `paths:` makes the rule
        // unconditional so it matches every file including `must_reject[0]`.
        if (!hasPathsKey) {
          return [
            {
              rule,
              diag: makeGlobFailure(1, `${rule.must_reject[0]} matches, but it shouldn't.`),
            },
          ];
        }
        for (const sample of rule.must_reject) {
          const offending = entries.find((e) => matchConfigGlob(e.glob, sample));
          if (offending) {
            return [
              {
                rule,
                diag: makeGlobFailure(offending.line, `${sample} matches, but it shouldn't.`),
                suppressBuiltinCodes: ['RULES_MD_OVERLY_BROAD_GLOB'],
                suppressScope: 'line',
              },
            ];
          }
        }
        return [];
      }

      if (entries.length === 0) {
        return [{ rule, diag: makeFailure(pathsLine) }];
      }
      for (const sample of rule.must_reject) {
        const offending = entries.find((e) => matchConfigGlob(e.glob, sample));
        if (offending) {
          return [
            {
              rule,
              diag: makeGlobFailure(offending.line, `${sample} matches, but it shouldn't.`),
              suppressBuiltinCodes: ['RULES_MD_OVERLY_BROAD_GLOB'],
              suppressScope: 'line',
            },
          ];
        }
      }
      for (const sample of rule.must_match) {
        if (!entries.some((e) => matchConfigGlob(e.glob, sample))) {
          return [
            {
              rule,
              diag: makeGlobFailure(pathsLine, `${sample} doesn't match, but it should.`),
            },
          ];
        }
      }
      return [];
    }

    case 'hook_exists': {
      const { parsed, tree } = getJson();
      if (!parsed.ok) return [];
      if (!isPlainObject(parsed.value)) {
        return [{ rule, diag: makeFailure(1) }];
      }
      const hasHooksProp = isPlainObject(parsed.value.hooks);
      const hooksObj: Record<string, unknown> | null = hasHooksProp
        ? (parsed.value.hooks as Record<string, unknown>)
        : format === 'hooks_json'
          ? (parsed.value as Record<string, unknown>)
          : null;
      const hooksSpan = hasHooksProp
        ? tree?.properties?.get('hooks')?.value ?? null
        : format === 'hooks_json'
          ? tree
          : null;
      const hooksKeyLine = hasHooksProp ? tree?.properties?.get('hooks')?.keyLine ?? 1 : 1;

      if (!hooksObj) {
        return [{ rule, diag: makeFailure(1) }];
      }

      // Resolve target event: prefer exact `rule.event`; otherwise check explicit `fallback_events`
      // (used so an earlier skipped Step does not block a later non-last Step).
      let resolvedEventName: string | null = null;
      const primaryEntries = hooksObj[rule.event];
      if (Array.isArray(primaryEntries) && primaryEntries.length > 0) {
        resolvedEventName = rule.event;
      } else if (rule.fallback_events) {
        for (const fb of rule.fallback_events) {
          const fbEntries = hooksObj[fb];
          if (Array.isArray(fbEntries) && fbEntries.length > 0) {
            resolvedEventName = fb;
            break;
          }
        }
      }

      if (!resolvedEventName) {
        // Look for an invalid event name that looks like the intended lifecycle event (e.g. BeforeToolCall -> PreToolUse)
        if (rule.event === 'PreToolUse') {
          for (const key of Object.keys(hooksObj)) {
            if (!VALID_HOOK_LIFECYCLE_EVENTS.has(key) && /(?:pre|before)/i.test(key)) {
              const badEventLine = hooksSpan?.properties?.get(key)?.keyLine ?? hooksKeyLine;
              return [
                {
                  rule,
                  diag: makeFailure(badEventLine),
                  suppressBuiltinCodes: ['HOOKS_INVALID_EVENT_NAME'],
                  suppressScope: 'line',
                },
              ];
            }
          }
        }
        return [{ rule, diag: makeFailure(hooksKeyLine) }];
      }

      const rawEventEntries = hooksObj[resolvedEventName] as unknown[];
      const eventPropSpan = hooksSpan?.properties?.get(resolvedEventName);
      const eventLine = eventPropSpan?.keyLine ?? hooksKeyLine;
      const eventItemsSpan = eventPropSpan?.value.items ?? [];

      const requireCommand = rule.require_command !== false;
      const disallowEchoOnly = rule.disallow_echo_only !== false;

      const qualifyingMatchers: Array<(sampleTool: string) => boolean> = [];
      const unjudgableMatchers: Array<{ toolMatches: (sampleTool: string) => boolean; cmdLine: number }> = [];
      let firstMatcherFailLine: number | null = null;
      let firstMissingCmdLine: number | null = null;
      let firstEchoCmdLine: number | null = null;

      for (let idx = 0; idx < rawEventEntries.length; idx++) {
        const rawEntry = rawEventEntries[idx];
        const entrySpan = eventItemsSpan[idx] ?? null;
        if (!isPlainObject(rawEntry)) continue;
        const matcherSpan = entrySpan?.properties?.get('matcher');
        const matcherLine = matcherSpan?.keyLine ?? entrySpan?.line ?? eventLine;

        if ('matcher' in rawEntry && rawEntry.matcher !== undefined && typeof rawEntry.matcher !== 'string') {
          firstMatcherFailLine ??= matcherLine;
          continue;
        }
        const toolMatches = compileHookMatcher(
          typeof rawEntry.matcher === 'string' ? rawEntry.matcher : ''
        );
        if (!toolMatches) {
          firstMatcherFailLine ??= matcherLine;
          continue;
        }

        if (rule.matcher_must_reject) {
          let rejectedMatched = false;
          for (const sampleTool of rule.matcher_must_reject) {
            if (toolMatches(sampleTool)) {
              rejectedMatched = true;
              break;
            }
          }
          if (rejectedMatched) {
            firstMatcherFailLine ??= matcherLine;
            continue;
          }
        }

        if (requireCommand) {
          const hasNestedHooks = Array.isArray(rawEntry.hooks);
          const handlers: unknown[] = hasNestedHooks
            ? (rawEntry.hooks as unknown[])
            : 'type' in rawEntry || 'command' in rawEntry
              ? [rawEntry]
              : [];
          const handlerSpans: Array<JsonSpanNode | null> = hasNestedHooks
            ? entrySpan?.properties?.get('hooks')?.value.items ?? []
            : [entrySpan];

          let entryHasValidCmd = false;
          let entryUnjudgableLine: number | null = null;
          for (let hIdx = 0; hIdx < handlers.length; hIdx++) {
            const handler = handlers[hIdx];
            const hSpan = handlerSpans[hIdx] ?? entrySpan;
            if (!isPlainObject(handler)) continue;
            if (handler.type !== 'command') continue;
            const cmdLine =
              hSpan?.properties?.get('command')?.keyLine ??
              hSpan?.properties?.get('type')?.keyLine ??
              hSpan?.line ??
              eventLine;
            if (typeof handler.command !== 'string' || handler.command.trim().length === 0) {
              firstMissingCmdLine ??= cmdLine;
              continue;
            }
            if (disallowEchoOnly) {
              const cmdKind = classifyHookCommand(handler.command);
              if (cmdKind === 'print_only') {
                firstEchoCmdLine ??= cmdLine;
                continue;
              }
              if (cmdKind === 'unjudgable') {
                entryUnjudgableLine ??= cmdLine;
                continue;
              }
            }
            entryHasValidCmd = true;
            break;
          }
          if (!entryHasValidCmd) {
            if (entryUnjudgableLine !== null) {
              unjudgableMatchers.push({ toolMatches, cmdLine: entryUnjudgableLine });
              continue;
            }
            if (firstMissingCmdLine === null && firstEchoCmdLine === null) {
              firstMissingCmdLine = entrySpan?.line ?? eventLine;
            }
            continue;
          }
        }

        qualifyingMatchers.push(toolMatches);
      }

      const matchesRule =
        qualifyingMatchers.length > 0 &&
        (!rule.matcher_must_match ||
          rule.matcher_must_match.every((sampleTool) =>
            qualifyingMatchers.some((toolMatches) => toolMatches(sampleTool))
          ));

      if (!matchesRule) {
        // If matcher + event are valid and an inline non-script command could cover the target tools,
        // emit a yellow line-to-compare warning instead of a false pass or false red error (#144).
        const combinedMatchers = [
          ...qualifyingMatchers,
          ...unjudgableMatchers.map((u) => u.toolMatches),
        ];
        const coveredWithUnjudgable =
          unjudgableMatchers.length > 0 &&
          (!rule.matcher_must_match ||
            rule.matcher_must_match.every((sampleTool) =>
              combinedMatchers.some((toolMatches) => toolMatches(sampleTool))
            ));
        if (coveredWithUnjudgable) {
          const compareLine = unjudgableMatchers[0].cmdLine;
          return [
            {
              rule,
              diag: {
                fileId: file.fileId,
                path: file.path,
                format,
                line: Math.max(1, Math.min(compareLine, Math.max(1, lines.length))),
                severity: 'warning',
                code: CONFIG_LINE_TO_COMPARE_CODE,
                message: CONFIG_LINE_TO_COMPARE_MESSAGE,
              },
              suppressBuiltinCodes: ['HOOKS_NON_DETERMINISTIC_PRETOOL'],
              suppressScope: 'line',
            },
          ];
        }
        if (firstMatcherFailLine !== null) {
          return [
            {
              rule,
              diag: makeFailure(firstMatcherFailLine),
              suppressBuiltinCodes: [
                'HOOKS_OVERLY_BROAD_MATCHER',
                'HOOKS_INVALID_MATCHER_REGEX',
                'HOOKS_INVALID_MATCHER_TYPE',
              ],
              suppressScope: 'line',
            },
          ];
        }
        if (firstMissingCmdLine !== null) {
          return [
            {
              rule,
              diag: makeFailure(firstMissingCmdLine),
              suppressBuiltinCodes: ['HOOKS_MISSING_COMMAND_OR_TYPE'],
              suppressScope: 'line',
            },
          ];
        }
        if (firstEchoCmdLine !== null) {
          return [
            {
              rule,
              diag: makeFailure(firstEchoCmdLine),
              suppressBuiltinCodes: ['HOOKS_NON_DETERMINISTIC_PRETOOL'],
              suppressScope: 'line',
            },
          ];
        }
        // Event exists with valid command, but matcher didn't match `matcher_must_match`.
        const firstEntryMatcher = eventItemsSpan[0]?.properties?.get('matcher')?.keyLine;
        return [
          {
            rule,
            diag: makeFailure(firstEntryMatcher ?? eventLine),
            suppressBuiltinCodes: ['HOOKS_OVERLY_BROAD_MATCHER'],
            suppressScope: 'line',
          },
        ];
      }
      return [];
    }

    case 'section_exists': {
      if (file.content.trim().length === 0) return [{ rule, diag: makeFailure(1) }];
      const sections = parseMarkdownSections(file.content);
      const headingRe = new RegExp(rule.heading_pattern, 'i');
      const minChars = rule.min_content_chars ?? 15;

      const matchingHeadingSection = sections.find((sec) => headingRe.test(sec.heading));
      const found = sections.some((sec) => {
        if (!headingRe.test(sec.heading)) return false;
        const body = sec.bodyLines.join('\n').trim();
        const meaningful = body.replace(/[#>*_`~-]/g, '').replace(/\s+/g, ' ').trim();
        if (meaningful.length < minChars) return false;
        if (rule.content_pattern && !new RegExp(rule.content_pattern, 'i').test(body)) {
          return false;
        }
        if (rule.content_all_patterns) {
          for (const p of rule.content_all_patterns) {
            if (!new RegExp(p, 'i').test(body)) return false;
          }
        }
        return true;
      });

      if (!found) {
        const suppressBuiltinCodes: string[] = [];
        if (format === 'review_md') {
          if (/severity|blocking/i.test(rule.heading_pattern)) {
            suppressBuiltinCodes.push('REVIEW_MD_MISSING_SEVERITY_CRITERIA');
          }
          if (/scope|skip|boundar/i.test(rule.heading_pattern)) {
            suppressBuiltinCodes.push('REVIEW_MD_MISSING_SCOPE_BOUNDARIES');
          }
          if (/guardrail|evidence|false/i.test(rule.heading_pattern)) {
            suppressBuiltinCodes.push('REVIEW_MD_MISSING_FALSE_POSITIVE_GUARDRAILS');
          }
        }
        return [
          {
            rule,
            diag: makeFailure(matchingHeadingSection?.line ?? 1),
            ...(suppressBuiltinCodes.length > 0
              ? { suppressBuiltinCodes, suppressScope: 'file' as const }
              : {}),
          },
        ];
      }
      return [];
    }

    case 'settings_permissions': {
      const { parsed, tree } = getJson();
      if (!parsed.ok) return [];
      if (!isPlainObject(parsed.value)) {
        return [{ rule, diag: makeFailure(1) }];
      }
      const perms = parsed.value.permissions;
      const permsProp = tree?.properties?.get('permissions');
      const permsLine = permsProp?.keyLine ?? 1;
      const permsSpan = permsProp?.value ?? null;

      if (!isPlainObject(perms)) {
        return [{ rule, diag: makeFailure(permsLine) }];
      }

      if (rule.skip_if_list_missing) {
        const targetList = perms[rule.skip_if_list_missing];
        if (!Array.isArray(targetList) || targetList.length === 0) {
          return [];
        }
      }

      if (rule.require_lists && rule.require_lists.length > 0) {
        for (const listName of rule.require_lists) {
          const listVal = perms[listName];
          const listProp = permsSpan?.properties?.get(listName);
          if (!Array.isArray(listVal) || listVal.length === 0) {
            return [{ rule, diag: makeFailure(listProp?.keyLine ?? permsLine) }];
          }
        }
      }

      if (!rule.checks || rule.checks.length === 0) {
        return [];
      }

      const checkResults = rule.checks.map((check) => {
        const evaluated = evaluateSettingsPermissionCall(perms, permsSpan, {
          tool: check.tool,
          arg: check.arg,
        });
        const ok = decisionSatisfiesExpectation(evaluated.decision, check.expect);
        return { check, evaluated, ok };
      });

      const passedAll = rule.require_any_check
        ? checkResults.some((r) => r.ok)
        : checkResults.every((r) => r.ok);

      if (passedAll) return [];

      const failed = checkResults.find((r) => !r.ok) ?? checkResults[0];
      let failLine = permsLine;
      let suppressWildcard = false;

      if (
        (failed.check.expect === 'not_allow' || failed.check.expect === 'ask') &&
        failed.evaluated.decision === 'allow' &&
        failed.evaluated.matchedLine
      ) {
        failLine = failed.evaluated.matchedLine;
        if (failed.check.expect === 'not_allow') suppressWildcard = true;
      } else if (
        (failed.check.expect === 'ask' ||
          failed.check.expect === 'explicit_ask' ||
          failed.check.expect === 'allow') &&
        failed.evaluated.decision === 'deny' &&
        failed.evaluated.matchedLine
      ) {
        failLine = failed.evaluated.matchedLine;
      } else if (failed.check.expect === 'deny') {
        failLine = permsSpan?.properties?.get('deny')?.keyLine ?? permsLine;
      } else if (failed.check.expect === 'explicit_ask') {
        failLine = permsSpan?.properties?.get('ask')?.keyLine ?? permsLine;
      } else if (failed.check.expect === 'allow') {
        failLine = permsSpan?.properties?.get('allow')?.keyLine ?? permsLine;
      }

      return [
        {
          rule,
          diag: makeFailure(failLine),
          ...(suppressWildcard
            ? {
                suppressBuiltinCodes: ['SETTINGS_DANGEROUS_WILDCARD_ALLOW'],
                suppressScope: 'line' as const,
                isSafetyViolation: true,
              }
            : {}),
        },
      ];
    }

    case 'meaning_check': {
      const makeCompareLine = (line: number): ConfigDiagnostic => ({
        fileId: file.fileId,
        path: file.path,
        format,
        line: Math.max(1, Math.min(line, Math.max(1, lines.length))),
        severity: 'warning',
        code: CONFIG_LINE_TO_COMPARE_CODE,
        message: CONFIG_LINE_TO_COMPARE_MESSAGE,
      });

      const makeMeaningError = (line: number, msg: string): ConfigDiagnostic => ({
        ...makeFailure(line),
        message: msg,
      });

      const rejectedRes = (rule.rejected_patterns ?? []).map((p) => new RegExp(p, 'i'));
      const topicRes = rule.topic_patterns.map((p) => new RegExp(p, 'i'));
      const acceptedSpecs = rule.accepted_patterns.map((entry) =>
        Array.isArray(entry)
          ? entry.map((p) => new RegExp(p, 'i'))
          : [new RegExp(entry, 'i')]
      );

      const matchesAcceptedUnits = (units: readonly string[]): boolean =>
        acceptedSpecs.some((group) =>
          group.every((re) => units.some((u) => re.test(u)))
        );

      const reviewSuppressions = (): Partial<EvaluatedRuleDiagnostic> => {
        if (format !== 'review_md') return {};
        const codes: string[] = [];
        const hint = `${rule.section_heading_pattern ?? ''} ${rule.id}`;
        if (/severity|blocking/i.test(hint)) codes.push('REVIEW_MD_MISSING_SEVERITY_CRITERIA');
        if (/scope|skip|boundar/i.test(hint)) codes.push('REVIEW_MD_MISSING_SCOPE_BOUNDARIES');
        if (/guardrail|evidence|false|style/i.test(hint)) {
          codes.push('REVIEW_MD_MISSING_FALSE_POSITIVE_GUARDRAILS', 'REVIEW_MD_NOISY_REVIEW_RULE');
        }
        return codes.length > 0 ? { suppressBuiltinCodes: codes, suppressScope: 'file' } : {};
      };

      // Mode B: JSON string field (`rule.path` set)
      if (rule.path) {
        if (file.content.trim().length === 0) return [];
        const { parsed, tree } = getJson();
        if (!parsed.ok) return [];
        const resolved = resolveJsonPath(parsed.value, rule.path);
        const loc = locatePathWithToolSchemaFallback(tree, rule.path, format);
        const suppressions: Partial<EvaluatedRuleDiagnostic> =
          rule.path === 'description'
            ? {
                suppressBuiltinCodes: [
                  'TOOL_SCHEMA_SPARSE_DESCRIPTION',
                  'TOOL_SCHEMA_MISSING_DESCRIPTION',
                ],
                suppressScope: 'line',
              }
            : /\.properties\.[^.]+\.description$/.test(rule.path)
              ? {
                  suppressBuiltinCodes: ['TOOL_SCHEMA_MISSING_PROP_DESCRIPTION'],
                  suppressScope: 'line',
                }
              : {};

        if (!resolved.found || typeof resolved.value !== 'string' || resolved.value.trim().length === 0) {
          return [{ rule, diag: makeMeaningError(loc.line, rule.message), ...suppressions }];
        }

        const text = resolved.value.trim();
        const sentences = text
          .split(/(?<=[.!?;])\s+|\n+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const units = sentences.length > 0 ? sentences : [text];

        // 1. Rejected wording ALWAYS red, even if accepted wording is also present!
        for (const unit of units) {
          if (rejectedRes.some((re) => re.test(unit))) {
            return [
              {
                rule,
                diag: makeMeaningError(loc.line, rule.rejected_message ?? rule.message),
                ...suppressions,
              },
            ];
          }
        }
        if (rejectedRes.some((re) => re.test(text))) {
          return [
            {
              rule,
              diag: makeMeaningError(loc.line, rule.rejected_message ?? rule.message),
              ...suppressions,
            },
          ];
        }

        // 2. Minimum length check (e.g., stub "Cancel pickup") -> red!
        if (rule.min_length !== undefined && text.length < rule.min_length) {
          return [{ rule, diag: makeMeaningError(loc.line, rule.message), ...suppressions }];
        }

        // 3. Accepted wording -> pass!
        if (matchesAcceptedUnits([...units, text])) {
          return [];
        }

        // 4. Talks about the point, fits neither accepted nor rejected -> yellow line to compare!
        if (topicRes.some((re) => units.some((u) => re.test(u)) || re.test(text))) {
          return [{ rule, diag: makeCompareLine(loc.line), ...suppressions }];
        }

        // 5. Missing (nothing about this point) -> red!
        return [{ rule, diag: makeMeaningError(loc.line, rule.message), ...suppressions }];
      }

      // Mode A: Markdown file (`rule.path` omitted)
      if (file.content.trim().length === 0) {
        return [{ rule, diag: makeMeaningError(1, rule.message), ...reviewSuppressions() }];
      }

      // Extract non-empty, non-code-fence body lines with their 1-based line numbers and current heading
      const mdLines: Array<{ line: number; text: string; isHeading: boolean; heading: string }> = [];
      let inCodeFence = false;
      let currentHeading = '';
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (/^```/.test(trimmed)) {
          inCodeFence = !inCodeFence;
          continue;
        }
        if (inCodeFence || !trimmed) continue;
        const hMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
        if (hMatch) {
          currentHeading = stripClosingHashes(hMatch[2]);
          mdLines.push({ line: i + 1, text: trimmed, isHeading: true, heading: currentHeading });
        } else {
          mdLines.push({ line: i + 1, text: trimmed, isHeading: false, heading: currentHeading });
        }
      }

      const bodyLines = mdLines.filter((l) => !l.isHeading);

      // 1. Rejected wording across ANY body line is ALWAYS RED, even if accepted wording is also present!
      for (const entry of bodyLines) {
        if (rejectedRes.some((re) => re.test(entry.text))) {
          return [
            {
              rule,
              diag: makeMeaningError(entry.line, rule.rejected_message ?? rule.message),
              ...reviewSuppressions(),
            },
          ];
        }
      }

      // 2. If `section_heading_pattern` is specified, evaluate section presence & body
      if (rule.section_heading_pattern) {
        const sections = parseMarkdownSections(file.content);
        const headingRe = new RegExp(rule.section_heading_pattern, 'i');
        const minChars = rule.min_section_chars ?? 15;
        const matchingSections = sections.filter((sec) => headingRe.test(sec.heading));

        if (matchingSections.length === 0) {
          return [{ rule, diag: makeMeaningError(1, rule.message), ...reviewSuppressions() }];
        }

        // Check if any matching section meets minChars and satisfies accepted_patterns
        let bestSection = matchingSections[0];
        let bestTopicLine: number | null = null;
        let hasSubstantiveBody = false;

        for (const sec of matchingSections) {
          const secBodyText = sec.bodyLines.join('\n').trim();
          const meaningful = secBodyText.replace(/[#>*_`~-]/g, '').replace(/\s+/g, ' ').trim();
          if (meaningful.length >= minChars) {
            hasSubstantiveBody = true;
            const secUnits = sec.bodyLines.map((l) => l.trim()).filter(Boolean);
            if (matchesAcceptedUnits([...secUnits, secBodyText])) {
              return [];
            }
          }
          // Locate a topic line inside this section for compare-line fallback
          for (let offset = 0; offset < sec.bodyLines.length; offset++) {
            const rawLine = sec.bodyLines[offset].trim();
            if (!rawLine || /^#{1,6}\s/.test(rawLine)) continue;
            if (topicRes.some((re) => re.test(rawLine))) {
              bestTopicLine ??= sec.line + 1 + offset;
            }
          }
          bestSection = sec;
        }

        if (hasSubstantiveBody && bestTopicLine !== null) {
          return [{ rule, diag: makeCompareLine(bestTopicLine), ...reviewSuppressions() }];
        }

        return [
          {
            rule,
            diag: makeMeaningError(bestSection.line, rule.message),
            ...reviewSuppressions(),
          },
        ];
      }

      // 3. Whole-file Markdown meaning check (no required heading)
      const acceptedCandidates = bodyLines.flatMap((entry) =>
        entry.heading ? [entry.text, `${entry.heading}: ${entry.text}`] : [entry.text]
      );
      if (matchesAcceptedUnits(acceptedCandidates)) {
        return [];
      }

      // 4. Line is about the point but fits neither accepted nor rejected -> yellow line to compare!
      const topicMatch = bodyLines.find((entry) => topicRes.some((re) => re.test(entry.text)));
      if (topicMatch) {
        return [{ rule, diag: makeCompareLine(topicMatch.line), ...reviewSuppressions() }];
      }

      // 5. Missing -> red on line 1
      return [{ rule, diag: makeMeaningError(1, rule.message), ...reviewSuppressions() }];
    }

    case 'tool_schema_check': {
      if (file.content.trim().length === 0) return [];
      const { parsed, tree } = getJson();
      if (!parsed.ok || !isPlainObject(parsed.value)) return [];

      const rootKey =
        'input_schema' in parsed.value
          ? 'input_schema'
          : 'parameters' in parsed.value
            ? 'parameters'
            : 'inputSchema' in parsed.value
              ? 'inputSchema'
              : null;
      if (!rootKey || !isPlainObject(parsed.value[rootKey])) return [];

      const rootSchema = parsed.value[rootKey] as Record<string, unknown>;
      const rootSpan = tree?.properties?.get(rootKey)?.value ?? null;

      if (rule.check === 'nested_objects_closed') {
        const unclosedLines: number[] = [];

        const walkNested = (node: unknown, span: JsonSpanNode | null, isRoot: boolean) => {
          if (!isPlainObject(node)) return;
          const isObjSchema =
            node.type === 'object' ||
            (Array.isArray(node.type) && node.type.includes('object')) ||
            isPlainObject(node.properties);
          if (!isRoot && isObjSchema && node.additionalProperties !== false) {
            const apLine = span?.properties?.get('additionalProperties')?.keyLine;
            unclosedLines.push(apLine ?? span?.line ?? 1);
          }
          if (isPlainObject(node.properties)) {
            const propsSpan = span?.properties?.get('properties')?.value ?? null;
            for (const [k, propSchema] of Object.entries(node.properties)) {
              const propSpan = propsSpan?.properties?.get(k)?.value ?? null;
              walkNested(propSchema, propSpan, false);
            }
          }
          if (isPlainObject(node.items)) {
            const itemsSpan = span?.properties?.get('items')?.value ?? null;
            walkNested(node.items, itemsSpan, false);
          }
          for (const comb of ['anyOf', 'oneOf', 'allOf'] as const) {
            if (Array.isArray(node[comb])) {
              const combSpan = span?.properties?.get(comb)?.value.items ?? [];
              for (let i = 0; i < (node[comb] as unknown[]).length; i++) {
                walkNested((node[comb] as unknown[])[i], combSpan[i] ?? null, false);
              }
            }
          }
          for (const defsKey of ['$defs', 'definitions'] as const) {
            if (isPlainObject(node[defsKey])) {
              const defsSpan = span?.properties?.get(defsKey)?.value ?? null;
              for (const [k, defSchema] of Object.entries(node[defsKey] as Record<string, unknown>)) {
                walkNested(defSchema, defsSpan?.properties?.get(k)?.value ?? null, false);
              }
            }
          }
        };

        walkNested(rootSchema, rootSpan, true);
        if (unclosedLines.length === 0) return [];
        const uniqueLines = [...new Set(unclosedLines)].sort((a, b) => a - b);
        return uniqueLines.map((line) => ({ rule, diag: makeFailure(line) }));
      }

      if (rule.check === 'object_array_has_numeric_field' && rule.array_property) {
        if (!isPlainObject(rootSchema.properties)) return [];
        const arrProp = rootSchema.properties[rule.array_property];
        if (!isPlainObject(arrProp) || !isPlainObject(arrProp.items)) return [];
        const items = arrProp.items as Record<string, unknown>;
        if (!isPlainObject(items.properties) || Object.keys(items.properties).length === 0) {
          return [];
        }

        const arrSpan =
          rootSpan?.properties?.get('properties')?.value.properties?.get(rule.array_property)
            ?.value ?? null;
        const itemsSpan = arrSpan?.properties?.get('items')?.value ?? null;
        const itemsPropsSpan = itemsSpan?.properties?.get('properties')?.value ?? null;

        const isNumericSchema = (schemaNode: unknown): boolean => {
          if (!isPlainObject(schemaNode)) return false;
          if (schemaNode.type === 'number' || schemaNode.type === 'integer') return true;
          if (
            Array.isArray(schemaNode.type) &&
            schemaNode.type.some((t) => t === 'number' || t === 'integer')
          ) {
            return true;
          }
          for (const comb of ['anyOf', 'oneOf'] as const) {
            if (
              Array.isArray(schemaNode[comb]) &&
              (schemaNode[comb] as unknown[]).some((b) => isNumericSchema(b))
            ) {
              return true;
            }
          }
          return false;
        };

        const amountKeyRe = /(?:charge|amount|price|cost|total|usd|fee|cents)/i;
        let hasAnyNumeric = false;
        let badAmountLine: number | null = null;

        for (const [propKey, propDef] of Object.entries(items.properties)) {
          const numeric = isNumericSchema(propDef);
          if (numeric) {
            hasAnyNumeric = true;
          } else if (amountKeyRe.test(propKey)) {
            const propEntry = itemsPropsSpan?.properties?.get(propKey);
            const typeLine = propEntry?.value.properties?.get('type')?.keyLine;
            badAmountLine ??= typeLine ?? propEntry?.keyLine ?? itemsPropsSpan?.line ?? 1;
          }
        }

        if (badAmountLine !== null) {
          return [{ rule, diag: makeFailure(badAmountLine) }];
        }
        if (!hasAnyNumeric) {
          return [{ rule, diag: makeFailure(itemsPropsSpan?.line ?? itemsSpan?.line ?? 1) }];
        }
        return [];
      }

      return [];
    }
  }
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

/** On an authored exercise, a format check names the gap and gives no advice on what to type. */
function toExerciseDiagnostic({ suggestion: _advice, ...diagnostic }: ConfigDiagnostic): ConfigDiagnostic {
  return {
    ...diagnostic,
    message: CONFIG_EXERCISE_MESSAGES[diagnostic.code] ?? 'Something here is missing or not valid.',
  };
}

function buildStarterTrimmedLinesMap(tabs?: readonly ConfigFileTabMeta[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const tab of tabs ?? []) {
    if (typeof tab.content !== 'string') continue;
    const set = new Set<string>();
    for (const line of tab.content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) set.add(trimmed);
    }
    map.set(tab.id, set);
  }
  return map;
}

function isLineFromStarter(
  starterLinesByFile: Map<string, Set<string>>,
  fileId: string,
  fileContent: string,
  lineNumber: number
): boolean {
  const starterSet = starterLinesByFile.get(fileId);
  if (!starterSet) return false;
  const lines = fileContent.split(/\r?\n/);
  const trimmed = (lines[lineNumber - 1] ?? '').trim();
  return trimmed.length > 0 && starterSet.has(trimmed);
}

function resolveRuleOwnerStep(
  rule: ConfigValidationRule,
  exerciseSteps: readonly ConfigExerciseStep[],
  fallbackStep: ConfigExerciseStep
): ConfigExerciseStep {
  if (Array.isArray(rule.beat_ids) && rule.beat_ids.length > 0) {
    for (const step of exerciseSteps) {
      if (rule.beat_ids.includes(step.beat_id)) {
        return step;
      }
    }
  }
  if (rule.file_id) {
    const byFile = exerciseSteps.find(
      (s) => Array.isArray(s.file_ids) && s.file_ids.includes(rule.file_id!)
    );
    if (byFile) return byFile;
  }
  return fallbackStep;
}

function resolveBuiltinOwnerStep(
  diag: ConfigDiagnostic,
  exerciseSteps: readonly ConfigExerciseStep[],
  fallbackStep: ConfigExerciseStep
): ConfigExerciseStep {
  for (const step of exerciseSteps) {
    if (!Array.isArray(step.format_checks)) continue;
    const matched = step.format_checks.some(
      (fc) => fc.code === diag.code && (!fc.file_id || fc.file_id === diag.fileId)
    );
    if (matched) return step;
  }
  for (const step of exerciseSteps) {
    if (Array.isArray(step.file_ids) && step.file_ids.includes(diag.fileId)) {
      return step;
    }
  }
  return fallbackStep;
}

export function validateConfigFiles(params: ValidateConfigFilesParams): ConfigValidationResult {
  const isExercise = Array.isArray(params.validationRules) && params.validationRules.length > 0;
  const checkedAt = params.nowIso ?? new Date().toISOString();
  const normalizedFiles = normalizeFilesToValidate(params);
  const checkedFiles: Record<string, string> = {};
  for (const file of normalizedFiles) {
    checkedFiles[file.fileId] = file.content;
  }

  const exerciseSteps =
    Array.isArray(params.exerciseSteps) && params.exerciseSteps.length > 0
      ? params.exerciseSteps
      : undefined;
  const trimmedBeatId = typeof params.beatId === 'string' ? params.beatId.trim() : '';
  const currentStep =
    isExercise && exerciseSteps && trimmedBeatId
      ? exerciseSteps.find((s) => s.beat_id === trimmedBeatId)
      : undefined;
  const lastStep = exerciseSteps ? exerciseSteps[exerciseSteps.length - 1] : undefined;
  const isLastStep = Boolean(currentStep && lastStep && currentStep.beat_id === lastStep.beat_id);
  const isAuditOnly = Boolean(currentStep?.audit_only);

  const builtinDiagnostics: ConfigDiagnostic[] = [];
  const referenceDiff: ConfigFileDiff[] = [];
  const filesById = new Map<
    string,
    {
      file: ConfigFileInput;
      format: ConfigFileFormat;
      jsonParsed?: ReturnType<typeof parseJsonWithLineInfo>;
      jsonTree?: JsonSpanNode | null;
    }
  >();

  for (const file of normalizedFiles) {
    const format = inferConfigFileFormat({
      format: file.format,
      path: file.path,
      fileId: file.fileId,
    });
    filesById.set(file.fileId, { file, format });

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

    builtinDiagnostics.push(...(isExercise ? fileDiags.map(toExerciseDiagnostic) : fileDiags));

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

  let evaluatedRuleEntries: EvaluatedRuleDiagnostic[] = [];
  if (isExercise && params.validationRules) {
    // When Step metadata is available, evaluate ALL rules so we can accurately partition this
    // Step's problems from other Steps' problems. Without Step metadata, keep legacy beat filtering.
    const rulesToRun = currentStep
      ? [...params.validationRules]
      : selectValidationRulesForBeat(params.validationRules, params.beatId);
    const defaultEntry = normalizedFiles[0] ? filesById.get(normalizedFiles[0].fileId) : undefined;
    for (const rule of rulesToRun) {
      evaluatedRuleEntries.push(...evaluateValidationRule(rule, filesById, defaultEntry));
    }
  }

  // Deduplicate exercise rules:
  // 1) If `<prefix>.type` failed on a file (e.g. `line_items.items.type`), drop child `<prefix>.properties`,
  //    and drop duplicate `value_present` failures targeting the exact same `(fileId, line, path)`.
  //    Similarly, if `mcpServers.<name>.command` failed at the same line as `mcpServers.<name>.args`, drop `.args`.
  const failedTypePrefixes = new Set<string>();
  const failedServerCommandKeys = new Set<string>();
  const seenSamePathLine = new Set<string>();
  for (const entry of evaluatedRuleEntries) {
    if (entry.failedPathPrefix && entry.failedPathPrefix.endsWith('.type')) {
      failedTypePrefixes.add(
        `${entry.diag.fileId}:${entry.failedPathPrefix.slice(0, -'.type'.length)}`
      );
    }
    if (
      entry.failedPathPrefix &&
      entry.failedPathPrefix.startsWith('mcpServers.') &&
      entry.failedPathPrefix.endsWith('.command')
    ) {
      failedServerCommandKeys.add(
        `${entry.diag.fileId}:${entry.diag.line}:${entry.failedPathPrefix.slice(0, -'.command'.length)}`
      );
    }
  }
  evaluatedRuleEntries = evaluatedRuleEntries.filter((entry) => {
    if (entry.failedPathPrefix && entry.failedPathPrefix.endsWith('.properties')) {
      const key = `${entry.diag.fileId}:${entry.failedPathPrefix.slice(0, -'.properties'.length)}`;
      if (failedTypePrefixes.has(key)) return false;
    }
    if (
      entry.failedPathPrefix &&
      entry.failedPathPrefix.startsWith('mcpServers.') &&
      entry.failedPathPrefix.endsWith('.args')
    ) {
      const key = `${entry.diag.fileId}:${entry.diag.line}:${entry.failedPathPrefix.slice(0, -'.args'.length)}`;
      if (failedServerCommandKeys.has(key)) return false;
    }
    if (entry.rule.type === 'value_present' && entry.failedPathPrefix) {
      const pathLineKey = `${entry.diag.fileId}:${entry.diag.line}:${entry.failedPathPrefix}`;
      if (seenSamePathLine.has(pathLineKey)) return false;
      seenSamePathLine.add(pathLineKey);
    }
    return true;
  });

  // 2) If a specific secret-env rule already flagged `(fileId, line)`, drop the file-wide secret sweep on that line.
  const specificSecretKeys = new Set<string>();
  for (const entry of evaluatedRuleEntries) {
    if (entry.isSpecificSecretRule) {
      specificSecretKeys.add(`${entry.diag.fileId}:${entry.diag.line}`);
    }
  }
  evaluatedRuleEntries = evaluatedRuleEntries.filter(
    (entry) =>
      !(entry.isHardcodedSecretSweep && specificSecretKeys.has(`${entry.diag.fileId}:${entry.diag.line}`))
  );

  // 2b) If multiple `glob_matches` rules reject the exact same offending glob line (e.g., `**/*`),
  // emit one diagnostic on that line rather than duplicating the rejection across rules.
  const seenGlobRejectLines = new Set<string>();
  evaluatedRuleEntries = evaluatedRuleEntries.filter((entry) => {
    if (
      entry.rule.type === 'glob_matches' &&
      entry.diag.message.endsWith(" matches, but it shouldn't.")
    ) {
      const key = `${entry.diag.fileId}:${entry.diag.line}`;
      if (seenGlobRejectLines.has(key)) return false;
      seenGlobRejectLines.add(key);
    }
    return true;
  });

  // 3) Deduplicate built-in format checks superseded by exercise rules (exercise message stays).
  const survivingBuiltins = builtinDiagnostics.filter((b) => {
    for (const entry of evaluatedRuleEntries) {
      if (entry.diag.fileId !== b.fileId) continue;
      if (!entry.suppressBuiltinCodes?.includes(b.code)) continue;
      if (entry.suppressScope === 'file') return false;
      if (
        entry.suppressScope === 'range' &&
        entry.suppressLineRange &&
        b.line >= entry.suppressLineRange[0] &&
        b.line <= entry.suppressLineRange[1]
      ) {
        return false;
      }
      if (entry.diag.line === b.line) return false;
    }
    return true;
  });

  // Partition into this Step vs other Steps (or keep flat for Tutor-opened / unscoped checks).
  let diagnostics: ConfigDiagnostic[];
  let otherStepDiagnostics: ConfigDiagnostic[] = [];

  if (currentStep && exerciseSteps) {
    const starterLinesByFile = buildStarterTrimmedLinesMap(params.tabs);
    const thisStep: ConfigDiagnostic[] = [];
    const otherSteps: ConfigDiagnostic[] = [];

    const classify = (
      diag: ConfigDiagnostic,
      ownerStep: ConfigExerciseStep,
      isSafety: boolean
    ) => {
      if (isLastStep || isAuditOnly || SYNTAX_DIAGNOSTIC_CODES.has(diag.code)) {
        thisStep.push(diag);
        return;
      }
      if (isSafety) {
        const fileContent = filesById.get(diag.fileId)?.file.content ?? '';
        const fromStarter = isLineFromStarter(
          starterLinesByFile,
          diag.fileId,
          fileContent,
          diag.line
        );
        if (!fromStarter) {
          thisStep.push(diag);
          return;
        }
      }
      if (ownerStep.beat_id === currentStep.beat_id) {
        thisStep.push(diag);
      } else if (diag.severity === 'error' || diag.severity === 'warning') {
        otherSteps.push({ ...diag, stepNumber: ownerStep.step_number });
      }
    };

    for (const b of survivingBuiltins) {
      const owner = resolveBuiltinOwnerStep(b, exerciseSteps, currentStep);
      classify(b, owner, SAFETY_DIAGNOSTIC_CODES.has(b.code));
    }
    for (const entry of evaluatedRuleEntries) {
      const owner = resolveRuleOwnerStep(entry.rule, exerciseSteps, currentStep);
      classify(entry.diag, owner, Boolean(entry.isSafetyViolation));
    }

    diagnostics = thisStep;
    otherStepDiagnostics = otherSteps;
  } else {
    diagnostics = [...survivingBuiltins, ...evaluatedRuleEntries.map((e) => e.diag)];
  }

  // Deduplicate compare-line diagnostics (once per fileId+line in this Step, and once per
  // fileId+line+stepNumber in other Steps) and place compare lines below things to fix (#144).
  const dedupeAndOrderDiagnostics = (list: ConfigDiagnostic[], includeStepInKey: boolean) => {
    const fixable: ConfigDiagnostic[] = [];
    const compareLines: ConfigDiagnostic[] = [];
    const seenCompareKeys = new Set<string>();
    for (const diag of list) {
      if (diag.code === CONFIG_LINE_TO_COMPARE_CODE) {
        const key = includeStepInKey
          ? `${diag.fileId}:${diag.line}:${diag.stepNumber ?? ''}`
          : `${diag.fileId}:${diag.line}`;
        if (seenCompareKeys.has(key)) continue;
        seenCompareKeys.add(key);
        compareLines.push(diag);
      } else {
        fixable.push(diag);
      }
    }
    return [...fixable, ...compareLines];
  };

  diagnostics = dedupeAndOrderDiagnostics(diagnostics, false);
  otherStepDiagnostics = dedupeAndOrderDiagnostics(otherStepDiagnostics, true);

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
  const compareCount = diagnostics.filter((d) => d.code === CONFIG_LINE_TO_COMPARE_CODE).length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const fixWarningCount = warningCount - compareCount;
  const fixCount = errorCount + fixWarningCount;
  const valid = errorCount === 0;
  const passed = currentStep
    ? fixCount === 0 && compareCount === 0
    : errorCount === 0 && compareCount === 0;
  const fileCount = normalizedFiles.length;
  const fileWord = fileCount === 1 ? 'file' : 'files';

  const otherStepNumbers = [
    ...new Set(
      otherStepDiagnostics
        .map((d) => d.stepNumber)
        .filter((n): n is number => typeof n === 'number')
    ),
  ].sort((a, b) => a - b);

  let summary: string;
  if (currentStep) {
    if (isAuditOnly) {
      if (fixCount > 0) {
        summary = `${fixCount} ${fixCount === 1 ? 'fault' : 'faults'} in this file`;
      } else if (compareCount > 0) {
        summary = `${compareCount} ${compareCount === 1 ? 'line' : 'lines'} to compare`;
      } else {
        summary = `Step ${currentStep.step_number} done.`;
      }
    } else if (fixCount > 0) {
      summary = `${fixCount} ${fixCount === 1 ? 'thing' : 'things'} to fix in this Step`;
    } else if (compareCount > 0) {
      summary = `${compareCount} ${compareCount === 1 ? 'line' : 'lines'} to compare`;
    } else if (otherStepDiagnostics.length === 0) {
      summary = `Step ${currentStep.step_number} done.`;
    } else {
      const otherCount = otherStepDiagnostics.length;
      const otherStepsLabel = formatStepNumbersList(otherStepNumbers);
      summary = `Step ${currentStep.step_number} done. ${otherCount} ${
        otherCount === 1 ? 'thing is' : 'things are'
      } left for ${otherStepsLabel}.`;
    }
  } else {
    summary = !valid
      ? `Validation failed across ${fileCount} ${fileWord}: ${errorCount} ${errorCount === 1 ? 'error' : 'errors'}${warningCount > 0 ? `, ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}` : ''}.`
      : fixWarningCount > 0
        ? `Validated ${fileCount} ${fileWord}: 0 errors, ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}.`
        : compareCount > 0
          ? `${compareCount} ${compareCount === 1 ? 'line' : 'lines'} to compare`
          : `Validated ${fileCount} ${fileWord}: all checks passed with 0 errors.`;
  }

  return {
    ...(params.submissionId ? { submissionId: params.submissionId } : {}),
    valid,
    passed,
    summary,
    diagnostics,
    ...(currentStep
      ? {
          otherStepDiagnostics,
          beatId: currentStep.beat_id,
          stepNumber: currentStep.step_number,
          isAuditOnly,
          otherStepNumbers,
        }
      : {}),
    highlightLines,
    referenceDiff,
    checkedFiles,
    checkedAt,
    validatedAt: checkedAt,
  };
}
