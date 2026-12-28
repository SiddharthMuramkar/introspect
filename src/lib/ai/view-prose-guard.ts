import { givesAnswerAwayToQuestions, type OpenQuestion } from './view-controls';

/**
 * Strips leaked tool-call markup (DeepSeek DSML / XML tool tags) and raw widget-tool JSON payloads
 * from Tutor prose, and guards words-only fallbacks against promising a view that never opened (#167).
 */

const DSML_CLOSED_RE = /<[｜|]\s*DSML\s*[｜|][\s\S]*<\/[｜|]\s*DSML\s*[｜|][^>]*>/gi;
const DSML_UNCLOSED_RE = /<[｜|]\s*DSML\s*[｜|][\s\S]*$/i;
const XML_TOOL_BLOCK_RE =
  /<(?:function_calls|tool_call|invoke)\b[^>]*>[\s\S]*?(?:<\/(?:function_calls|tool_call|invoke)>|$)/gi;
const FENCED_JSON_RE = /```(?:json|jsonc)?\s*\n([\s\S]*?)```/gi;
const UNCLOSED_FENCED_JSON_RE = /```(?:json|jsonc)?\s*\n([\s\S]*)$/i;

const WIDGET_TOOL_KINDS = new Set([
  'scenario_walkthrough',
  'architecture_diagram',
  'config_inspector',
  'concept_check',
  'simulation_lab',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Matches truncated/malformed JSON carrying unmistakable internal widget-tool schema keys. */
function looksLikeTruncatedWidgetJson(trimmed: string): boolean {
  if (!trimmed.startsWith('{')) return false;
  if (
    /"(?:kind|tool|name)"\s*:\s*"(?:open_(?:architecture_diagram|simulation_lab|config_inspector|scenario_walkthrough|concept_check)|scenario_walkthrough|architecture_diagram|config_inspector|concept_check|simulation_lab)"/.test(
      trimmed
    )
  ) {
    return true;
  }
  const hasUniqueWidgetKey =
    /"(?:consequenceMarkdown|nextStageId|rightChoiceId|perOptionRationales|configFormat|scenarioSummary|tutorAnnotation|stageId|choiceId|answerKey|correctOptionIds|activeTraceNodeIds)"\s*:/.test(
      trimmed
    );
  const hasCollectionKey =
    /"(?:stages|choices|tabs|nodes|edges|participants|messages|options|archetype|layout)"\s*:/.test(
      trimmed
    );
  if (hasUniqueWidgetKey && hasCollectionKey) return true;
  if (/"layout"\s*:\s*"(?:dag_lr|dag_tb|sequence)"/.test(trimmed) && /"(?:nodes|participants)"\s*:/.test(trimmed)) {
    return true;
  }
  return false;
}

/** True ONLY for JSON objects shaped like a Tutor `open_*` widget tool payload (not teaching JSON). */
function looksLikeWidgetToolPayload(raw: string, allowTruncated = false): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return false;
  if (!allowTruncated && !trimmed.endsWith('}')) return false;

  if (trimmed.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!isRecord(parsed)) return false;

      const kind = typeof parsed.kind === 'string' ? parsed.kind : '';
      const tool =
        typeof parsed.tool === 'string'
          ? parsed.tool
          : typeof parsed.name === 'string'
            ? parsed.name
            : '';
      if (
        WIDGET_TOOL_KINDS.has(kind) ||
        /^open_(?:architecture_diagram|simulation_lab|config_inspector|scenario_walkthrough|concept_check)$/.test(
          tool
        )
      ) {
        return true;
      }

      // Walkthrough payload
      if (
        Array.isArray(parsed.stages) &&
        parsed.stages.some((s) => isRecord(s) && Array.isArray(s.choices))
      ) {
        return true;
      }
      // Diagram payload (DAG or sequence)
      if (
        typeof parsed.layout === 'string' &&
        ((Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) ||
          (Array.isArray(parsed.participants) && Array.isArray(parsed.messages)))
      ) {
        return true;
      }
      // Config inspector payload
      if (typeof parsed.configFormat === 'string' && Array.isArray(parsed.tabs)) {
        return true;
      }
      // Concept check payload
      if (
        Array.isArray(parsed.options) &&
        ('answerKey' in parsed || 'perOptionRationales' in parsed || 'correctOptionIds' in parsed)
      ) {
        return true;
      }
      // Simulation lab payload
      if (typeof parsed.archetype === 'string' && typeof parsed.scenarioSummary === 'string') {
        return true;
      }
      return false;
    } catch {
      return looksLikeTruncatedWidgetJson(trimmed);
    }
  }

  return looksLikeTruncatedWidgetJson(trimmed);
}

/** Finds balanced `{ ... }` spans at top level and removes any that look like a widget tool payload. */
function stripBareWidgetJsonObjects(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '{') {
      out += text[i];
      i += 1;
      continue;
    }
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (end === -1) {
      const tail = text.slice(i);
      if (looksLikeWidgetToolPayload(tail, true)) break;
      out += tail;
      break;
    }
    const candidate = text.slice(i, end);
    if (looksLikeWidgetToolPayload(candidate)) {
      i = end;
    } else {
      out += candidate;
      i = end;
    }
  }
  return out;
}

export function stripRawToolMarkupAndWidgetJson(text: string): string {
  if (!text) return '';
  let cleaned = text
    .replace(DSML_CLOSED_RE, '')
    .replace(DSML_UNCLOSED_RE, '')
    .replace(XML_TOOL_BLOCK_RE, '');
  cleaned = cleaned.replace(FENCED_JSON_RE, (full, body: string) =>
    looksLikeWidgetToolPayload(body, true) ? '' : full
  );
  cleaned = cleaned.replace(UNCLOSED_FENCED_JSON_RE, (full, body: string) =>
    looksLikeWidgetToolPayload(body, true) ? '' : full
  );
  cleaned = stripBareWidgetJsonObjects(cleaned);
  if (cleaned === text) return text;
  return cleaned.replace(/\n{3,}/g, '\n\n').trim();
}

const UNOPENED_VIEW_PROMISE_RE =
  /(?:\b(?:opened|created|built|added|put)\s+(?:a\s+|an\s+|the\s+|this\s+)?(?:new\s+)?(?:view|diagram|walkthrough|simulator|lab|quick check|config inspector|widget)\b|\bunder\s+["'“”]?Another way to see it["'“”]?\b|\b(?:view|diagram|walkthrough|simulator|widget|quick check|config inspector)\s+(?:below|under this step)\b|\b(?:here is|take a look at|try)\s+(?:a\s+|the\s+)?(?:new\s+)?(?:view|diagram|walkthrough|simulator|widget)\b|\b(?:click|press)\s+\*{0,2}(?:Choose|Ask about this|Check my work|Run event|Check rules|Check answer)\*{0,2}\s+below\b)/i;

export function promisesUnopenedView(text: string): boolean {
  return UNOPENED_VIEW_PROMISE_RE.test(text);
}

/** Keeps complete sentences up to `maxChars` without cutting mid-sentence. */
function completeSentenceSnippet(text: string, maxChars: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;
  const slice = cleaned.slice(0, maxChars);
  const lastEnd = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
  if (lastEnd >= 20) return slice.slice(0, lastEnd + 1).trim();
  return '';
}

export function buildSafeWordsOnlyFallback(
  stepTitle: string,
  stepIdea: string,
  openQuestions: readonly OpenQuestion[] = []
): string {
  const title = stepTitle.replace(/\s+/g, ' ').trim();
  const snippet = completeSentenceSnippet(stepIdea, 260);
  const ideaLeaksOpenAnswer =
    snippet.length > 0 &&
    openQuestions.length > 0 &&
    givesAnswerAwayToQuestions(snippet, openQuestions);

  if (snippet.length >= 20 && !ideaLeaksOpenAnswer) {
    const punctuated = /[.!?]$/.test(snippet) ? snippet : `${snippet}.`;
    return `Here is the same idea in plain words: ${punctuated} Look back at "${title || 'this step'}" and trace how that rule changes what happens next—ask me if you want another concrete example.`;
  }
  return `Here is another way to think through "${title || 'this step'}" in plain words: compare what each choice changes in the workflow and what problem it prevents, then ask me about any part that still feels unclear.`;
}
