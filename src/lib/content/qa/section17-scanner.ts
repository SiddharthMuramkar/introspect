import { detectOutOfScopeSubtree } from '@/lib/pinecone/corpus-manifest';

export interface Section17ScanInput {
  targetType: 'lesson' | 'lesson_asset' | 'scenario' | 'item';
  targetId: string;
  field: string;
  text: string;
}

export interface Section17Violation {
  targetType: 'lesson' | 'lesson_asset' | 'scenario' | 'item';
  targetId: string;
  field: string;
  ruleId: string;
  matchedText: string;
  reason: string;
}

export interface SyllabusOutOfScopeRuleLike {
  rule_id: string;
  title: string;
  keywords: string[];
}

export interface BuiltinSection17Rule {
  ruleId: string;
  reason: string;
  pattern: RegExp;
}

export interface ScanSection17Options {
  /** Optional server-side built-in off-limits rules (defaults to `SECTION_17_EXCLUSION_PATTERNS`). */
  builtinRules?: ReadonlyArray<BuiltinSection17Rule>;
  /** Optional URL subtree checker (defaults to `detectOutOfScopeSubtree`). */
  checkSubtreeUrl?: (url: string) => { excluded: boolean; ruleId?: string; reason?: string };
}

/**
 * Explicit CCAR-F v1.2 §17 out-of-scope product & topic exclusion rules aligned with
 * #27's `OUT_OF_SCOPE_SUBTREE_RULES` (ADR-0002).
 */
export const SECTION_17_EXCLUSION_PATTERNS: ReadonlyArray<BuiltinSection17Rule> = [
  {
    ruleId: 'sec17_third_party_cloud_providers',
    reason: 'Third-party cloud deployment providers (Amazon Bedrock, Google Vertex AI, Azure AI Foundry) are excluded by CCAR-F v1.2 §17',
    pattern:
      /\b(?:amazon\s+bedrock|aws\s+bedrock|google\s+vertex(?:\s+ai)?|vertex\s+ai|azure\s+ai\s+foundry|microsoft\s+foundry|azure\s+openai)\b/i,
  },
  {
    ruleId: 'sec17_voice_and_audio',
    reason: 'Claude Code Voice and audio/voice dictation modalities are excluded by CCAR-F v1.2 §17',
    pattern: /\b(?:claude\s+code\s+voice|voice\s+dictation|voice\s+mode)\b/i,
  },
  {
    ruleId: 'sec17_admin_enterprise_iam_sso_billing',
    reason: 'Enterprise SSO/SAML/SCIM, ZDR, billing arithmetic, and rate-limit pricing math are excluded by CCAR-F v1.2 §17',
    pattern:
      /\b(?:enterprise\s+sso|saml(?:\s*2(?:\.0)?)?|scim|zero\s+data\s+retention|billing\s+math|rate[- ]limit\s+math|token\s+pricing\s+calculation)\b/i,
  },
  {
    ruleId: 'sec17_non_ccaf_exams',
    reason: 'Non-CCA-F certifications (CCAR-P / Practitioner) are excluded by CCAR-F v1.2 §17',
    pattern: /\b(?:ccar-p|claude\s+certified\s+architect\s*[-–—]\s*practitioner)\b/i,
  },
  {
    ruleId: 'sec17_streaming_and_sse',
    reason: 'Low-level Messages API streaming and SSE transport protocols are excluded by CCAR-F v1.2 §17',
    pattern:
      /\b(?:text\/event-stream|content_block_delta|message_delta|sse\s+streaming|messages\s+api\s+streaming)\b/i,
  },
  {
    ruleId: 'sec17_vision_multimodal_computer_use',
    reason: 'Vision APIs, image/PDF pixel upload, Files API, and Computer Use are excluded by CCAR-F v1.2 §17',
    pattern:
      /\b(?:computer_use|computer\s+use\s+tool|image_block|vision\s+api|files\s+api)\b/i,
  },
  {
    ruleId: 'sec17_embeddings_and_finetuning',
    reason: 'Fine-tuning, embedding models, and vector database setup are excluded by CCAR-F v1.2 §17',
    pattern:
      /\b(?:fine[- ]tuning|finetuning|vector\s+database|embedding\s+model|text\s+embeddings)\b/i,
  },
  {
    ruleId: 'sec17_oauth_and_mcp_hosting',
    reason: 'OAuth server flows and remote MCP server hosting infrastructure are excluded by CCAR-F v1.2 §17',
    pattern:
      /\b(?:oauth(?:\s*2(?:\.0)?)?|remote\s+mcp\s+(?:server\s+)?hosting|mcp\s+server\s+hosting)\b/i,
  },
];

const URL_IN_TEXT_RE = /https?:\/\/[^\s"'<>)\]]+/gi;

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Scans authored Lesson, Widget Asset, Scenario, and Item text segments for explicit §17
 * out-of-scope topics, products, URL subtrees, and syllabus out_of_scope_rules keywords.
 */
export function scanSection17Exclusions(
  inputs: ReadonlyArray<Section17ScanInput>,
  syllabusRules: ReadonlyArray<SyllabusOutOfScopeRuleLike> = [],
  options?: ScanSection17Options
): Section17Violation[] {
  const builtinRules = options?.builtinRules ?? SECTION_17_EXCLUSION_PATTERNS;
  const checkSubtreeUrl = options?.checkSubtreeUrl ?? ((url: string) => detectOutOfScopeSubtree(url));
  const violations: Section17Violation[] = [];
  const seenKeys = new Set<string>();

  const dynamicKeywordRules: Array<{ ruleId: string; title: string; keyword: string; regex: RegExp }> = [];
  for (const rule of syllabusRules) {
    for (const kw of rule.keywords) {
      const trimmed = kw.trim();
      if (trimmed.length < 3) continue;
      dynamicKeywordRules.push({
        ruleId: rule.rule_id,
        title: rule.title,
        keyword: trimmed,
        regex: new RegExp(`(?<![a-z0-9_])${escapeRegExp(trimmed)}(?![a-z0-9_])`, 'i'),
      });
    }
  }

  const record = (v: Section17Violation) => {
    const key = `${v.targetType}:${v.targetId}:${v.field}:${v.ruleId}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    violations.push(v);
  };

  for (const input of inputs) {
    if (!input.text || !input.text.trim()) continue;

    // 1. Built-in off-limits rules (defaulting to CCAR-F §17 rules; server-side DI for other exams)
    for (const rule of builtinRules) {
      const match = rule.pattern.exec(input.text);
      if (match) {
        record({
          targetType: input.targetType,
          targetId: input.targetId,
          field: input.field,
          ruleId: rule.ruleId,
          matchedText: match[0],
          reason: rule.reason,
        });
      }
    }

    // 2. Any URLs pointing to excluded documentation subtrees
    const urls = input.text.match(URL_IN_TEXT_RE) ?? [];
    for (const rawUrl of urls) {
      const subtree = checkSubtreeUrl(rawUrl);
      if (subtree.excluded) {
        record({
          targetType: input.targetType,
          targetId: input.targetId,
          field: input.field,
          ruleId: subtree.ruleId ?? 'sec17_excluded_url',
          matchedText: '[redacted_url]',
          reason: `References excluded §17 documentation subtree (${subtree.ruleId ?? 'sec17_excluded_url'})`,
        });
      }
    }

    // 3. Syllabus-declared out_of_scope_rules keywords
    for (const kwRule of dynamicKeywordRules) {
      const match = kwRule.regex.exec(input.text);
      if (match) {
        record({
          targetType: input.targetType,
          targetId: input.targetId,
          field: input.field,
          ruleId: kwRule.ruleId,
          matchedText: match[0],
          reason: `Matches syllabus §17 out_of_scope_rule "${kwRule.ruleId}" (${kwRule.title}) keyword "${kwRule.keyword}"`,
        });
      }
    }
  }

  return violations;
}
