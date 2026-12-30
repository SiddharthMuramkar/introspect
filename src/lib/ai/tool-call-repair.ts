import { InvalidToolInputError, type Tool } from 'ai';
import {
  ALL_CONFIG_FILE_FORMATS,
  inferConfigFileFormat,
  isConfigFileFormat,
} from '@/lib/a2ui/config-inspector';
import {
  registerTurnSecrets,
  scrubSecretText,
  type SseRedactionState,
} from '@/lib/a2ui/redaction';
import type { ExamContract } from '@/lib/content/exam-contracts';
import { normalizeExamCode } from '@/lib/content/exam-registry';
import type { ConfigFileFormat } from '@/lib/contracts';
import { MAX_TASK_STATEMENT_FILTER_LENGTH } from '@/lib/pinecone/client';

const MAX_SEARCH_SYMBOL_LENGTH = 80;
const MAX_SEARCH_SYMBOLS = 6;
const MAX_CONFIG_ANNOTATION_LENGTH = 600;

const VALID_CONFIG_FORMATS = new Set<string>(ALL_CONFIG_FILE_FORMATS);
const VALID_TOP_LEVEL_CONFIG_FORMATS = new Set<string>([
  'json',
  'markdown',
  'yaml',
  ...ALL_CONFIG_FILE_FORMATS,
]);
const VALID_TAB_LANGUAGES = new Set<string>([
  'json',
  'markdown',
  'yaml',
  'typescript',
  'python',
]);
const NON_CONFIG_SCRIPT_EXT_RE =
  /\.(?:py|sh|bash|zsh|ts|tsx|js|jsx|mjs|cjs|go|rs|rb|java|php|pl|ps1|c|cpp|h|hpp|cs)$/i;
const CONFIG_HINT_RE =
  /\.(?:json|md|markdown|ya?ml)$|(?:claude\.md|claude_md|rules_md|\.claude\/rules|\.mcp\.json|mcp_json|hooks\.json|hooks_json|settings\.json|settings_json|claude\.json|claude_json|review\.md|review_md|tool[_-]?schema)/i;

const CONFIG_FORMAT_ALIASES: Record<string, ConfigFileFormat> = {
  hooks: 'hooks_json',
  hook: 'hooks_json',
  hooks_config: 'hooks_json',
  hook_json: 'hooks_json',
  mcp: 'mcp_json',
  mcp_config: 'mcp_json',
  mcp_servers: 'mcp_json',
  claude: 'claude_md',
  claudemd: 'claude_md',
  claude_memory: 'claude_md',
  rules: 'rules_md',
  rule: 'rules_md',
  rulesmd: 'rules_md',
  settings: 'settings_json',
  settings_config: 'settings_json',
  review: 'review_md',
  reviewmd: 'review_md',
  tool_schema: 'tool_schema_json',
  tools_schema: 'tool_schema_json',
  tool_schemas: 'tool_schema_json',
  schema_json: 'tool_schema_json',
  claude_config: 'claude_json',
};

const VALID_ARCH_LAYOUTS = new Set(['dag_lr', 'dag_tb', 'sequence']);
const VALID_ARCH_ROLES = new Set(['user', 'agent', 'hook', 'tool', 'human', 'policy']);
const VALID_ARCH_KINDS = new Set(['allow', 'deny', 'normalize', 'escalate', 'data']);

const ARCH_ROLE_ALIASES: Record<string, 'user' | 'agent' | 'hook' | 'tool' | 'human' | 'policy'> = {
  client: 'user',
  customer: 'user',
  learner: 'user',
  developer: 'user',
  model: 'agent',
  llm: 'agent',
  assistant: 'agent',
  claude: 'agent',
  orchestrator: 'agent',
  subagent: 'agent',
  worker: 'agent',
  harness: 'agent',
  guard: 'hook',
  pretooluse: 'hook',
  posttooluse: 'hook',
  callback: 'hook',
  validator: 'hook',
  interceptor: 'hook',
  mcp: 'tool',
  server: 'tool',
  api: 'tool',
  function: 'tool',
  database: 'tool',
  service: 'tool',
  reviewer: 'human',
  operator: 'human',
  supervisor: 'human',
  specialist: 'human',
  escalation: 'human',
  tier2: 'human',
  rule: 'policy',
  guardrail: 'policy',
  config: 'policy',
  system: 'policy',
  gate: 'policy',
};

const ARCH_KIND_ALIASES: Record<string, 'allow' | 'deny' | 'normalize' | 'escalate' | 'data'> = {
  approve: 'allow',
  approved: 'allow',
  pass: 'allow',
  permit: 'allow',
  ok: 'allow',
  success: 'allow',
  block: 'deny',
  blocked: 'deny',
  reject: 'deny',
  rejected: 'deny',
  error: 'deny',
  fail: 'deny',
  stop: 'deny',
  transform: 'normalize',
  sanitize: 'normalize',
  redact: 'normalize',
  format: 'normalize',
  clean: 'normalize',
  handoff: 'escalate',
  human: 'escalate',
  review: 'escalate',
  warn: 'escalate',
  warning: 'escalate',
  call: 'data',
  request: 'data',
  response: 'data',
  info: 'data',
  query: 'data',
  return: 'data',
  flow: 'data',
  message: 'data',
};

const VALID_SIM_ARCHETYPES = new Set([
  'agentic_loop',
  'hook_lifecycle',
  'tool_choice_router',
  'context_compaction',
  'validation_retry',
]);

const VALID_RISK_LEVELS = new Set(['low', 'medium', 'high']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Scrubs secrets FIRST (unless `scrub: false`, used only for server-only ConceptCheck
 * secret fields that are never sent to the client), then trims oversized prose cleanly at
 * a word boundary while preserving UTF-16 surrogate pairs and avoiding partial `[1` citation
 * handles.
 */
export function boundProseText(
  raw: string,
  maxLen: number,
  knownSecretLiterals: readonly string[],
  options?: { scrub?: boolean }
): string {
  const scrubbed =
    options?.scrub === false ? raw : scrubSecretText(raw, knownSecretLiterals);
  if (scrubbed.length <= maxLen) return scrubbed;
  if (maxLen <= 1) return scrubbed.slice(0, maxLen);

  const budget = maxLen - 1;
  let prefix = scrubbed
    .slice(0, budget)
    .replace(/[\uD800-\uDBFF]$/, '')
    .replace(/\[\d*$/, '');

  // Trim cleanly to the last word boundary when it retains at least 70% of budget
  const lastWsIdx = prefix.search(/\s+\S*$/);
  if (lastWsIdx >= Math.floor(budget * 0.7)) {
    prefix = prefix.slice(0, lastWsIdx);
  }

  prefix = prefix.replace(/[\s,;:\-–—(]+$/, '').trimEnd();
  if (!prefix) {
    prefix = scrubbed
      .slice(0, budget)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd();
  }
  return `${prefix}…`;
}

function boundIdentifier(raw: string, maxLen: number): string {
  const trimmed = raw.trim();
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen).trimEnd();
}

function normalizePositiveIntArray(raw: unknown, maxLen: number): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const n = typeof item === 'number' ? item : typeof item === 'string' && /^\d+$/.test(item.trim()) ? Number(item.trim()) : NaN;
    if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
      if (out.length >= maxLen) break;
    }
  }
  return out;
}

function normalizeStringIdArray(raw: unknown, maxItemLen: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = boundIdentifier(item, maxItemLen);
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= maxLen) break;
    }
  }
  return out;
}

function applyProseBound(
  obj: Record<string, unknown>,
  key: string,
  maxLen: number,
  knownSecretLiterals: readonly string[],
  options?: { scrub?: boolean; trimFirst?: boolean }
): void {
  const val = obj[key];
  if (typeof val !== 'string') return;
  const source = options?.trimFirst ? val.trim() : val;
  obj[key] = boundProseText(source, maxLen, knownSecretLiterals, options);
}

function applyIdentifierBound(
  obj: Record<string, unknown>,
  key: string,
  maxLen: number,
  options?: { deleteIfEmpty?: boolean }
): void {
  const val = obj[key];
  if (typeof val !== 'string') return;
  const clean = boundIdentifier(val, maxLen);
  if (clean.length > 0) {
    obj[key] = clean;
  } else if (options?.deleteIfEmpty) {
    delete obj[key];
  }
}

function isNonConfigScriptTab(tab: Record<string, unknown>): boolean {
  const hasValidFormat =
    isConfigFileFormat(tab.fileKind) || isConfigFileFormat(tab.format);
  if (hasValidFormat) return false;

  const pathStr = typeof tab.path === 'string' ? tab.path.trim() : '';
  const labelStr = typeof tab.label === 'string' ? tab.label.trim() : '';
  const idStr = typeof tab.id === 'string' ? tab.id.trim() : '';
  if (
    NON_CONFIG_SCRIPT_EXT_RE.test(pathStr) ||
    NON_CONFIG_SCRIPT_EXT_RE.test(labelStr)
  ) {
    return true;
  }
  const lang = typeof tab.language === 'string' ? tab.language.trim().toLowerCase() : '';
  if (
    (lang === 'python' || lang === 'typescript' || lang === 'javascript' || lang === 'bash' || lang === 'shell') &&
    !CONFIG_HINT_RE.test(`${pathStr} ${labelStr} ${idStr}`)
  ) {
    return true;
  }
  return false;
}

function normalizeConfigFormatAlias(
  rawValue: unknown,
  tab: Record<string, unknown>,
  topLevelConfigFormat: unknown
): ConfigFileFormat | undefined {
  if (isConfigFileFormat(rawValue)) return rawValue;

  const pathStr = typeof tab.path === 'string' ? tab.path.trim() : '';
  const labelStr = typeof tab.label === 'string' ? tab.label.trim() : '';
  const idStr = typeof tab.id === 'string' ? tab.id.trim() : '';

  if (typeof rawValue === 'string') {
    const norm = rawValue.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (norm in CONFIG_FORMAT_ALIASES) {
      return CONFIG_FORMAT_ALIASES[norm];
    }
    if (norm === 'tools' && CONFIG_HINT_RE.test(`${pathStr} ${labelStr} ${idStr}`)) {
      return 'tool_schema_json';
    }
  }

  if (CONFIG_HINT_RE.test(`${pathStr} ${labelStr} ${idStr}`)) {
    return inferConfigFileFormat({
      path: pathStr || undefined,
      label: labelStr || undefined,
      fileId: idStr || undefined,
    });
  }

  if (isConfigFileFormat(topLevelConfigFormat)) {
    return topLevelConfigFormat;
  }

  return undefined;
}

function repairSearchDocs(
  input: Record<string, unknown>,
  knownSecrets: readonly string[]
): Record<string, unknown> | null {
  applyProseBound(input, 'query', 300, knownSecrets, { trimFirst: true });

  if (typeof input.taskStatement === 'string') {
    const trimmed = input.taskStatement.trim();
    if (trimmed.length === 0) {
      delete input.taskStatement;
    } else if (trimmed.length > MAX_TASK_STATEMENT_FILTER_LENGTH) {
      // Never truncate over-long taskStatement filter values (#211).
      return null;
    } else {
      input.taskStatement = trimmed;
    }
  }

  if (typeof input.topK === 'number' && Number.isFinite(input.topK)) {
    input.topK = Math.min(8, Math.max(1, Math.round(input.topK)));
  }

  const { symbols } = input;
  if (typeof symbols === 'string') {
    const trimmed = symbols.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_SEARCH_SYMBOL_LENGTH) {
      delete input.symbols;
    } else {
      input.symbols = trimmed;
    }
  } else if (Array.isArray(symbols)) {
    const boundedSymbols = symbols
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.trim())
      .filter((s) => s.length >= 1 && s.length <= MAX_SEARCH_SYMBOL_LENGTH)
      .slice(0, MAX_SEARCH_SYMBOLS);
    input.symbols = boundedSymbols;
  }

  return input;
}

function repairOpenConfigInspector(
  input: Record<string, unknown>,
  knownSecrets: readonly string[]
): Record<string, unknown> | null {
  applyIdentifierBound(input, 'surfaceId', 60);
  applyProseBound(input, 'title', 120, knownSecrets, { trimFirst: true });
  applyProseBound(input, 'subtitle', 240, knownSecrets);
  applyProseBound(input, 'tutorAnnotation', MAX_CONFIG_ANNOTATION_LENGTH, knownSecrets);
  applyProseBound(input, 'hint', 500, knownSecrets);

  if (input.citations !== undefined) {
    const cleaned = normalizePositiveIntArray(input.citations, 8);
    if (cleaned) input.citations = cleaned;
  }

  if (
    typeof input.configFormat === 'string' &&
    !VALID_TOP_LEVEL_CONFIG_FORMATS.has(input.configFormat)
  ) {
    const norm = input.configFormat.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (VALID_TOP_LEVEL_CONFIG_FORMATS.has(norm)) {
      input.configFormat = norm;
    } else if (norm in CONFIG_FORMAT_ALIASES) {
      input.configFormat = CONFIG_FORMAT_ALIASES[norm];
    } else if (norm === 'md') {
      input.configFormat = 'markdown';
    } else if (norm === 'yml') {
      input.configFormat = 'yaml';
    } else {
      input.configFormat = 'json';
    }
  }

  if (!Array.isArray(input.tabs)) return null;

  const droppedTabIds = new Set<string>();
  const keptRawTabs: Array<Record<string, unknown>> = [];

  for (const item of input.tabs) {
    if (!isPlainObject(item)) continue;
    if (isNonConfigScriptTab(item)) {
      if (typeof item.id === 'string' && item.id.trim()) {
        droppedTabIds.add(item.id.trim());
      }
    } else {
      keptRawTabs.push(item);
    }
  }

  // Only drop non-config script tabs when at least one valid config tab survives;
  // if EVERY tab is a non-config script, refuse to fabricate a fake config tab.
  if (keptRawTabs.length === 0) {
    return null;
  }

  const repairedTabs: Array<Record<string, unknown>> = [];
  for (const rawTab of keptRawTabs.slice(0, 10)) {
    const tab: Record<string, unknown> = { ...rawTab };
    applyIdentifierBound(tab, 'id', 48);
    applyProseBound(tab, 'label', 80, knownSecrets, { trimFirst: true });
    applyIdentifierBound(tab, 'path', 160, { deleteIfEmpty: true });
    applyProseBound(tab, 'summary', 300, knownSecrets);

    if (typeof tab.content === 'string') {
      tab.content = scrubSecretText(tab.content, knownSecrets);
    }
    if (typeof tab.referenceContent === 'string') {
      tab.referenceContent = scrubSecretText(tab.referenceContent, knownSecrets);
    }

    if (tab.fileKind !== undefined && !VALID_CONFIG_FORMATS.has(String(tab.fileKind))) {
      const normalized = normalizeConfigFormatAlias(
        tab.fileKind,
        tab,
        input.configFormat
      );
      if (normalized) {
        tab.fileKind = normalized;
      } else {
        delete tab.fileKind;
      }
    }

    if (tab.format !== undefined && !VALID_CONFIG_FORMATS.has(String(tab.format))) {
      const normalized = normalizeConfigFormatAlias(
        tab.format,
        tab,
        tab.fileKind ?? input.configFormat
      );
      if (normalized) {
        tab.format = normalized;
      } else {
        delete tab.format;
      }
    }

    if (tab.language !== undefined && !VALID_TAB_LANGUAGES.has(String(tab.language))) {
      const lang = String(tab.language).trim().toLowerCase();
      if (lang === 'md' || lang === 'mdx') {
        tab.language = 'markdown';
      } else if (lang === 'yml') {
        tab.language = 'yaml';
      } else if (lang === 'jsonc' || lang === 'json5') {
        tab.language = 'json';
      } else if (lang === 'ts' || lang === 'tsx') {
        tab.language = 'typescript';
      } else if (lang === 'py' || lang === 'python3') {
        tab.language = 'python';
      } else {
        const effectiveFmt = String(tab.format ?? tab.fileKind ?? '');
        if (effectiveFmt.endsWith('_md')) {
          tab.language = 'markdown';
        } else if (effectiveFmt.endsWith('_json')) {
          tab.language = 'json';
        } else {
          delete tab.language;
        }
      }
    }

    repairedTabs.push(tab);
  }

  if (repairedTabs.length === 0) return null;
  input.tabs = repairedTabs;

  const survivingTabIds = new Set(
    repairedTabs
      .map((t) => (typeof t.id === 'string' ? t.id : ''))
      .filter((id) => id.length > 0)
  );
  const firstTabId =
    typeof repairedTabs[0].id === 'string' ? repairedTabs[0].id : undefined;

  if (typeof input.activeTab === 'string') {
    const cleanActive = boundIdentifier(input.activeTab, 48);
    if (!survivingTabIds.has(cleanActive) && firstTabId) {
      input.activeTab = firstTabId;
    } else {
      input.activeTab = cleanActive;
    }
  }
  if (typeof input.activeFileId === 'string') {
    const cleanActive = boundIdentifier(input.activeFileId, 48);
    if (!survivingTabIds.has(cleanActive) && firstTabId) {
      input.activeFileId = firstTabId;
    } else {
      input.activeFileId = cleanActive;
    }
  }

  if (isPlainObject(input.referenceFiles)) {
    const nextRefFiles: Record<string, string> = {};
    for (const [key, val] of Object.entries(input.referenceFiles)) {
      if (droppedTabIds.has(key)) continue;
      if (typeof val === 'string') {
        nextRefFiles[key] = scrubSecretText(val, knownSecrets);
      }
    }
    input.referenceFiles = nextRefFiles;
  }

  return input;
}

function repairOpenSimulationLab(
  input: Record<string, unknown>,
  knownSecrets: readonly string[]
): Record<string, unknown> | null {
  applyIdentifierBound(input, 'surfaceId', 60);
  applyProseBound(input, 'title', 120, knownSecrets, { trimFirst: true });
  applyProseBound(input, 'scenarioSummary', 600, knownSecrets, { trimFirst: true });
  applyProseBound(input, 'tutorAnnotation', 600, knownSecrets);

  if (typeof input.archetype === 'string' && !VALID_SIM_ARCHETYPES.has(input.archetype)) {
    const norm = input.archetype.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (VALID_SIM_ARCHETYPES.has(norm)) {
      input.archetype = norm;
    }
  }

  if (input.citations !== undefined) {
    const cleaned = normalizePositiveIntArray(input.citations, 8);
    if (cleaned) input.citations = cleaned;
  }

  return input;
}

function repairOpenScenarioWalkthrough(
  input: Record<string, unknown>,
  knownSecrets: readonly string[],
  strictNewViewTags = false
): Record<string, unknown> | null {
  applyIdentifierBound(input, 'surfaceId', 60);
  applyIdentifierBound(input, 'scenarioId', 60);
  applyProseBound(input, 'title', 120, knownSecrets, { trimFirst: true });
  applyProseBound(input, 'subtitle', 240, knownSecrets);
  applyProseBound(input, 'tutorAnnotation', 600, knownSecrets);
  applyProseBound(input, 'explanationNote', 600, knownSecrets);
  applyProseBound(input, 'hint', 500, knownSecrets);

  if (input.citations !== undefined) {
    const cleaned = normalizePositiveIntArray(input.citations, 8);
    if (cleaned) input.citations = cleaned;
  }

  if (!Array.isArray(input.stages)) return null;

  const validStages: Array<Record<string, unknown>> = [];
  const seenStageIds = new Set<string>();

  for (const rawStage of input.stages) {
    if (!isPlainObject(rawStage)) continue;
    if (typeof rawStage.stageId !== 'string' || !rawStage.stageId.trim()) continue;
    const stageId = boundIdentifier(rawStage.stageId, 48);
    if (!stageId || seenStageIds.has(stageId)) continue;

    // Require a valid choices array with at least 2 valid choices — never fabricate choices!
    if (!Array.isArray(rawStage.choices)) continue;

    const stage: Record<string, unknown> = { ...rawStage, stageId };
    applyIdentifierBound(stage, 'rightChoiceId', 48, { deleteIfEmpty: true });
    applyProseBound(stage, 'title', 120, knownSecrets, { trimFirst: true });
    if (typeof stage.title === 'string' && stage.title.length === 0) delete stage.title;
    applyProseBound(stage, 'prompt', 1200, knownSecrets, { trimFirst: true });
    applyProseBound(stage, 'promptMarkdown', 1200, knownSecrets, { trimFirst: true });
    if (typeof stage.prompt === 'string' && stage.prompt.length === 0) delete stage.prompt;
    if (typeof stage.promptMarkdown === 'string' && stage.promptMarkdown.length === 0) {
      delete stage.promptMarkdown;
    }
    applyProseBound(stage, 'contextNote', 500, knownSecrets);

    const hasValidPrompt =
      (typeof stage.prompt === 'string' && stage.prompt.trim().length >= 5) ||
      (typeof stage.promptMarkdown === 'string' && stage.promptMarkdown.trim().length >= 5);
    if (!hasValidPrompt) continue;

    const validChoices: Array<Record<string, unknown>> = [];
    const seenChoiceIds = new Set<string>();
    for (const rawChoice of rawStage.choices) {
      if (!isPlainObject(rawChoice)) continue;
      if (typeof rawChoice.choiceId !== 'string' || !rawChoice.choiceId.trim()) continue;
      const choiceId = boundIdentifier(rawChoice.choiceId, 48);
      if (!choiceId || seenChoiceIds.has(choiceId)) continue;

      const choice: Record<string, unknown> = { ...rawChoice, choiceId };
      applyProseBound(choice, 'label', 240, knownSecrets, { trimFirst: true });
      applyProseBound(choice, 'summary', 320, knownSecrets);
      applyProseBound(choice, 'consequence', 800, knownSecrets, { trimFirst: true });
      applyProseBound(choice, 'consequenceMarkdown', 800, knownSecrets, { trimFirst: true });
      if (typeof choice.consequence === 'string' && choice.consequence.length === 0) {
        delete choice.consequence;
      }
      if (
        typeof choice.consequenceMarkdown === 'string' &&
        choice.consequenceMarkdown.length === 0
      ) {
        delete choice.consequenceMarkdown;
      }
      applyProseBound(choice, 'tradeoffNote', 500, knownSecrets);

      if (typeof choice.label !== 'string' || choice.label.trim().length < 2) continue;
      const hasValidConsequence =
        (typeof choice.consequence === 'string' && choice.consequence.trim().length >= 5) ||
        (typeof choice.consequenceMarkdown === 'string' &&
          choice.consequenceMarkdown.trim().length >= 5);
      if (!hasValidConsequence) continue;

      if (
        !strictNewViewTags &&
        choice.riskLevel !== undefined &&
        !VALID_RISK_LEVELS.has(String(choice.riskLevel))
      ) {
        const normRisk = String(choice.riskLevel).trim().toLowerCase();
        if (normRisk === 'critical' || normRisk === 'severe') {
          choice.riskLevel = 'high';
        } else if (normRisk === 'moderate' || normRisk === 'med') {
          choice.riskLevel = 'medium';
        } else if (normRisk === 'minimal' || normRisk === 'none') {
          choice.riskLevel = 'low';
        } else {
          delete choice.riskLevel;
        }
      }

      if (Array.isArray(choice.citations)) {
        const cleanedCitations: Array<string | number> = [];
        for (const c of choice.citations) {
          if (typeof c === 'number' && Number.isInteger(c) && c > 0) {
            cleanedCitations.push(c);
          } else if (typeof c === 'string' && c.trim().length > 0) {
            cleanedCitations.push(boundIdentifier(c, 32));
          }
          if (cleanedCitations.length >= 6) break;
        }
        choice.citations = cleanedCitations;
      }

      seenChoiceIds.add(choiceId);
      validChoices.push(choice);
      if (validChoices.length >= 5) break;
    }

    if (validChoices.length < 2) continue;

    stage.choices = validChoices;
    seenStageIds.add(stageId);
    validStages.push(stage);
    if (validStages.length >= 10) break;
  }

  if (validStages.length === 0) return null;

  // Scrub/clear any nextStageId pointing to a dropped or non-existent stage so
  // normalizeScenarioStages never throws on dangling links.
  const survivingStageIds = new Set(validStages.map((s) => String(s.stageId)));
  for (const stage of validStages) {
    const choices = stage.choices as Array<Record<string, unknown>>;
    for (const choice of choices) {
      if (typeof choice.nextStageId === 'string') {
        const cleanNext = boundIdentifier(choice.nextStageId, 48);
        choice.nextStageId = survivingStageIds.has(cleanNext) ? cleanNext : null;
      } else if (choice.nextStageId !== undefined && choice.nextStageId !== null) {
        choice.nextStageId = null;
      }
    }
  }

  input.stages = validStages;
  return input;
}

function repairOpenArchitectureDiagram(
  input: Record<string, unknown>,
  knownSecrets: readonly string[],
  strictNewViewTags = false
): Record<string, unknown> | null {
  applyIdentifierBound(input, 'surfaceId', 60);
  applyProseBound(input, 'title', 120, knownSecrets, { trimFirst: true });
  applyProseBound(input, 'subtitle', 240, knownSecrets);
  applyProseBound(input, 'tutorAnnotation', 600, knownSecrets);

  if (typeof input.layout === 'string' && !VALID_ARCH_LAYOUTS.has(input.layout)) {
    const norm = input.layout.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (norm === 'dag' || norm === 'lr' || norm === 'horizontal') {
      input.layout = 'dag_lr';
    } else if (norm === 'tb' || norm === 'vertical' || norm === 'dag_vertical') {
      input.layout = 'dag_tb';
    } else if (norm === 'seq' || norm === 'sequence_diagram') {
      input.layout = 'sequence';
    }
  }

  const normalizeActorList = (raw: unknown) => {
    if (!Array.isArray(raw)) return raw;
    return raw.map((item) => {
      if (!isPlainObject(item)) return item;
      const next: Record<string, unknown> = { ...item };
      applyIdentifierBound(next, 'id', 48);
      applyProseBound(next, 'label', 120, knownSecrets, { trimFirst: true });
      applyProseBound(next, 'detail', 300, knownSecrets);
      if (!strictNewViewTags && typeof next.role === 'string' && !VALID_ARCH_ROLES.has(next.role)) {
        const norm = next.role.trim().toLowerCase().replace(/[\s_-]+/g, '');
        if (norm in ARCH_ROLE_ALIASES) {
          next.role = ARCH_ROLE_ALIASES[norm];
        }
      }
      return next;
    });
  };

  const normalizeLinkList = (raw: unknown, maxIdLen: number, maxLabelLen: number) => {
    if (!Array.isArray(raw)) return raw;
    return raw.map((item) => {
      if (!isPlainObject(item)) return item;
      const next: Record<string, unknown> = { ...item };
      applyIdentifierBound(next, 'id', maxIdLen);
      applyIdentifierBound(next, 'from', 48);
      applyIdentifierBound(next, 'to', 48);
      applyProseBound(next, 'label', maxLabelLen, knownSecrets, { trimFirst: true });
      applyProseBound(next, 'detail', 300, knownSecrets);
      if (!strictNewViewTags && typeof next.kind === 'string' && !VALID_ARCH_KINDS.has(next.kind)) {
        const norm = next.kind.trim().toLowerCase().replace(/[\s_-]+/g, '');
        if (norm in ARCH_KIND_ALIASES) {
          next.kind = ARCH_KIND_ALIASES[norm];
        }
      }
      return next;
    });
  };

  if (input.nodes !== undefined) input.nodes = normalizeActorList(input.nodes);
  if (input.participants !== undefined) input.participants = normalizeActorList(input.participants);
  if (input.edges !== undefined) input.edges = normalizeLinkList(input.edges, 60, 160);
  if (input.messages !== undefined) input.messages = normalizeLinkList(input.messages, 48, 180);

  if (input.activeTraceNodeIds !== undefined) {
    const cleaned = normalizeStringIdArray(input.activeTraceNodeIds, 48, 12);
    if (cleaned) input.activeTraceNodeIds = cleaned;
  }
  if (input.activeTraceEdgeIds !== undefined) {
    const cleaned = normalizeStringIdArray(input.activeTraceEdgeIds, 60, 16);
    if (cleaned) input.activeTraceEdgeIds = cleaned;
  }
  if (input.citations !== undefined) {
    const cleaned = normalizePositiveIntArray(input.citations, 8);
    if (cleaned) input.citations = cleaned;
  }

  return input;
}

function isCcarFExamCode(examCode: string | undefined): boolean {
  if (examCode === undefined) return true;
  return normalizeExamCode(examCode) === 'ccar-f';
}

export interface ResolveConceptCheckFallbackTaskStatementParams {
  examCode?: string;
  focusedTaskStatementId?: string | null;
  preloadedTaskStatementId?: string | null;
  lessonTaskStatementIds?: readonly string[] | null;
  contract?: Pick<ExamContract, 'taskStatements' | 'examDomains'> | null;
}

/**
 * Resolves the fallback `taskStatement` for `open_concept_check` (#212):
 * prefers the focused item, first preloaded item, active Lesson skill, or active contract's
 * primary skill/domain, and keeps the `'1.5'` fallback strictly for `ccar-f` only.
 */
export function resolveConceptCheckFallbackTaskStatement(
  params: ResolveConceptCheckFallbackTaskStatementParams = {}
): string | undefined {
  const candidates: Array<string | null | undefined> = [
    params.focusedTaskStatementId,
    params.preloadedTaskStatementId,
    params.lessonTaskStatementIds?.find((id) => typeof id === 'string' && id.trim().length > 0),
    params.contract?.taskStatements[0]?.taskStatementId,
    params.contract?.examDomains[0]?.domainId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const clean = boundIdentifier(candidate, MAX_TASK_STATEMENT_FILTER_LENGTH);
      if (clean.length > 0) return clean;
    }
  }
  return isCcarFExamCode(params.examCode) ? '1.5' : undefined;
}

interface RepairOpenConceptCheckOptions {
  examCode?: string;
  defaultTaskStatement?: string;
  contract?: Pick<ExamContract, 'taskStatements' | 'examDomains'> | null;
}

function repairOpenConceptCheck(
  input: Record<string, unknown>,
  redactionState: SseRedactionState,
  options?: RepairOpenConceptCheckOptions
): Record<string, unknown> | null {
  // CRITICAL SECURITY INVARIANT: Register raw rationale & perOptionRationales into
  // redactionState IMMEDIATELY before any processing so no secret literal can EVER leak
  // into public fields, error messages, or prose even if repair fails.
  registerTurnSecrets(redactionState, {
    rationale: typeof input.rationale === 'string' ? input.rationale : undefined,
    perOptionRationales: isPlainObject(input.perOptionRationales)
      ? input.perOptionRationales
      : undefined,
  });

  const knownSecrets = redactionState.knownSecretLiterals;

  applyIdentifierBound(input, 'surfaceId', 60, { deleteIfEmpty: true });
  applyIdentifierBound(input, 'checkId', 60, { deleteIfEmpty: true });
  if (typeof input.checkKind === 'string') {
    const normKind = input.checkKind.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (
      normKind === 'single_choice' ||
      normKind === 'multi_select' ||
      normKind === 'spot_the_bug'
    ) {
      input.checkKind = normKind;
    }
  }
  applyIdentifierBound(input, 'codeLanguage', 32);

  const fallbackTaskStatement =
    typeof options?.defaultTaskStatement === 'string' &&
    options.defaultTaskStatement.trim().length > 0
      ? boundIdentifier(options.defaultTaskStatement, MAX_TASK_STATEMENT_FILTER_LENGTH)
      : resolveConceptCheckFallbackTaskStatement({
          examCode: options?.examCode,
          contract: options?.contract,
        });

  if (typeof input.taskStatement === 'string') {
    const clean = boundIdentifier(input.taskStatement, MAX_TASK_STATEMENT_FILTER_LENGTH);
    if (clean.length > 0) {
      input.taskStatement = clean;
    } else if (fallbackTaskStatement) {
      input.taskStatement = fallbackTaskStatement;
    } else {
      delete input.taskStatement;
    }
  } else if (input.taskStatement === null) {
    if (fallbackTaskStatement) {
      input.taskStatement = fallbackTaskStatement;
    } else {
      delete input.taskStatement;
    }
  } else if (input.taskStatement === undefined && fallbackTaskStatement) {
    // Only fill missing taskStatement with '1.5' for ccar-f (or with the active exam's
    // explicit fallback / contract skill outside ccar-f).
    input.taskStatement = fallbackTaskStatement;
  }

  applyProseBound(input, 'examDomain', 120, knownSecrets, { trimFirst: true });
  applyProseBound(input, 'prompt', 600, knownSecrets, { trimFirst: true });

  if (typeof input.codeSnippet === 'string') {
    const scrubbedCode = scrubSecretText(input.codeSnippet, knownSecrets);
    if (scrubbedCode.length > 3000) {
      let cut = scrubbedCode.slice(0, 2999);
      const lastNl = cut.lastIndexOf('\n');
      if (lastNl >= 2000) cut = cut.slice(0, lastNl);
      input.codeSnippet = `${cut.trimEnd()}…`;
    } else {
      input.codeSnippet = scrubbedCode;
    }
  }

  if (Array.isArray(input.options)) {
    input.options = input.options.slice(0, 6).map((opt) => {
      if (!isPlainObject(opt)) return opt;
      const next: Record<string, unknown> = { ...opt };
      applyIdentifierBound(next, 'id', 32);
      applyProseBound(next, 'label', 260, knownSecrets, { trimFirst: true });
      applyProseBound(next, 'detail', 320, knownSecrets);
      return next;
    });
  }

  // Bound server-only secret fields WITHOUT scrubbing them (compileConceptCheckSurface
  // strips them strictly into server_secrets_json; scrubbing would corrupt the rationale).
  applyIdentifierBound(input, 'answerKey', 32);
  if (input.correctOptionIds !== undefined) {
    const cleaned = normalizeStringIdArray(input.correctOptionIds, 32, 6);
    if (cleaned && cleaned.length > 0) input.correctOptionIds = cleaned;
  }
  applyProseBound(input, 'rationale', 1000, [], { scrub: false, trimFirst: true });

  if (isPlainObject(input.perOptionRationales)) {
    const boundedRationales: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.perOptionRationales)) {
      if (typeof v === 'string') {
        boundedRationales[k] = boundProseText(v.trim(), 600, [], { scrub: false });
      }
    }
    input.perOptionRationales = boundedRationales;
  }

  if (isPlainObject(input.flawTypes)) {
    const boundedFlaws: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.flawTypes)) {
      if (typeof v === 'string') {
        boundedFlaws[k] = boundProseText(v.trim(), 80, [], { scrub: false });
      }
    }
    input.flawTypes = boundedFlaws;
  }

  if (input.citationIndices !== undefined) {
    const cleaned = normalizePositiveIntArray(input.citationIndices, 6);
    if (cleaned && cleaned.length > 0) {
      input.citationIndices = cleaned;
    }
  }

  // Re-register bounded rationale strings so truncated variants are also tracked
  registerTurnSecrets(redactionState, {
    rationale: typeof input.rationale === 'string' ? input.rationale : undefined,
    perOptionRationales: isPlainObject(input.perOptionRationales)
      ? input.perOptionRationales
      : undefined,
  });

  return input;
}

function repairPatchWidget(
  input: Record<string, unknown>,
  knownSecrets: readonly string[]
): Record<string, unknown> | null {
  applyIdentifierBound(input, 'surfaceId', 64);
  applyProseBound(input, 'tutorAnnotation', 800, knownSecrets);
  applyProseBound(input, 'explanationNote', 800, knownSecrets);
  applyProseBound(input, 'hint', 500, knownSecrets);

  if (typeof input.highlightedTopicId === 'string') {
    input.highlightedTopicId = boundIdentifier(input.highlightedTopicId, 80);
  }

  if (Array.isArray(input.diagnostics)) {
    input.diagnostics = input.diagnostics.slice(0, 12).map((d) =>
      typeof d === 'string' ? boundProseText(d, 300, knownSecrets) : d
    );
  }

  if (typeof input.referenceDiff === 'string') {
    input.referenceDiff = boundProseText(input.referenceDiff, 4000, knownSecrets);
  } else if (isPlainObject(input.referenceDiff)) {
    const bounded: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.referenceDiff)) {
      if (typeof v === 'string') {
        bounded[k] = boundProseText(v, 4000, knownSecrets);
      }
    }
    input.referenceDiff = bounded;
  } else if (Array.isArray(input.referenceDiff)) {
    input.referenceDiff = input.referenceDiff.slice(0, 10);
  }

  if (input.activeTraceNodeIds !== undefined) {
    const cleaned = normalizeStringIdArray(input.activeTraceNodeIds, 48, 12);
    if (cleaned) input.activeTraceNodeIds = cleaned;
  }
  if (input.activeTraceEdgeIds !== undefined) {
    const cleaned = normalizeStringIdArray(input.activeTraceEdgeIds, 60, 16);
    if (cleaned) input.activeTraceEdgeIds = cleaned;
  }
  if (input.citations !== undefined) {
    const cleaned = normalizePositiveIntArray(input.citations, 8);
    if (cleaned) input.citations = cleaned;
  }
  if (typeof input.highlightStepIndex === 'number' && Number.isFinite(input.highlightStepIndex)) {
    input.highlightStepIndex = Math.min(50, Math.max(0, Math.round(input.highlightStepIndex)));
  }

  return input;
}

export interface RepairTutorToolCallParams<
  TToolCall extends { toolName: string; input: string },
> {
  toolCall: TToolCall;
  error: unknown;
  tools: Record<string, Tool>;
  redactionState: SseRedactionState;
  /** When true (Lesson "Show me another way"), never guess or alias invented tags (#167). */
  strictNewViewTags?: boolean;
  /** Active exam code for exam-aware repairs (defaults to `'ccar-f'` when omitted; #212). */
  examCode?: string;
  /** Active-exam fallback `taskStatement` for `open_concept_check` when missing/blank (#212). */
  defaultTaskStatement?: string;
  /** Optional active ExamContract used for non-`ccar-f` fallback skill/domain lookup (#212). */
  contract?: Pick<ExamContract, 'taskStatements' | 'examDomains'> | null;
}

/**
 * Generalized, secret-safe `repairToolCall` handler for all Tutor widget tools and
 * `search_docs`. Repairs narrow schema edge cases (oversized prose, non-config script
 * tabs or format aliases in `open_config_inspector`, incomplete trailing stages in
 * `open_scenario_walkthrough`, unambiguous role/kind aliases, symbol length bounds)
 * while ALWAYS scrubbing secrets BEFORE truncation and verifying strict Zod schema
 * validity before returning a repaired call.
 */
export function repairTutorToolCall<
  TToolCall extends { toolName: string; input: string },
>(params: RepairTutorToolCallParams<TToolCall>): TToolCall | null {
  const {
    toolCall,
    error,
    tools,
    redactionState,
    strictNewViewTags = false,
    examCode,
    defaultTaskStatement,
    contract,
  } = params;
  if (!InvalidToolInputError.isInstance(error)) {
    return null;
  }

  const targetTool = tools[toolCall.toolName];
  if (!targetTool) {
    return null;
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(toolCall.input);
  } catch {
    return null;
  }
  if (!isPlainObject(parsedRaw)) {
    return null;
  }

  const originalSerialized = JSON.stringify(parsedRaw);
  const working: Record<string, unknown> = structuredClone(parsedRaw);
  const knownSecrets = redactionState.knownSecretLiterals;

  let repaired: Record<string, unknown> | null;
  switch (toolCall.toolName) {
    case 'search_docs':
      repaired = repairSearchDocs(working, knownSecrets);
      break;
    case 'open_config_inspector':
      repaired = repairOpenConfigInspector(working, knownSecrets);
      break;
    case 'open_simulation_lab':
      repaired = repairOpenSimulationLab(working, knownSecrets);
      break;
    case 'open_scenario_walkthrough':
      repaired = repairOpenScenarioWalkthrough(working, knownSecrets, strictNewViewTags);
      break;
    case 'open_architecture_diagram':
      repaired = repairOpenArchitectureDiagram(working, knownSecrets, strictNewViewTags);
      break;
    case 'open_concept_check':
      repaired = repairOpenConceptCheck(working, redactionState, {
        examCode,
        defaultTaskStatement,
        contract,
      });
      break;
    case 'patch_widget':
      repaired = repairPatchWidget(working, knownSecrets);
      break;
    default:
      return null;
  }

  if (!repaired) {
    return null;
  }

  const nextSerialized = JSON.stringify(repaired);
  if (nextSerialized === originalSerialized) {
    return null;
  }

  // Strictly verify the repaired input passes the tool's Zod inputSchema before returning
  const maybeSchema = targetTool.inputSchema as {
    safeParse?: (v: unknown) => { success: boolean };
  };
  if (typeof maybeSchema?.safeParse === 'function') {
    const check = maybeSchema.safeParse(repaired);
    if (!check.success) {
      return null;
    }
  }

  return {
    ...toolCall,
    input: nextSerialized,
  };
}
