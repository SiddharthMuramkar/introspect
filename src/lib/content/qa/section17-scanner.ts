import { getDefaultCcarFContract, type ExamContract } from '@/lib/content/exam-contracts';
import {
  detectOutOfScopeSubtree,
  type OutOfScopeSubtreeRule,
} from '@/lib/lesson/official-urls';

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
  /**
   * Optional server-only ExamContract driving both built-in off-limits text rules and
   * exam-scoped URL-subtree rules:
   * - When omitted (`undefined`), defaults to the canonical `ccar-f` v1.2 contract so direct
   *   callers and existing tests keep Architect Foundations strictness unchanged.
   * - When explicitly `null` (e.g., `publicOnly`/`subset` fallback on a registered production
   *   exam without a contract yet), runs zero exam-scoped text or URL-subtree rules while
   *   keeping site-wide `authored_content_forbidden` unconditionally active.
   */
  contract?: ExamContract | null;
  /** Optional server-side built-in off-limits rules (overrides `contract.offLimitsPolicy.contentScannerPatterns`). */
  builtinRules?: ReadonlyArray<BuiltinSection17Rule>;
  /** Optional contract-scoped URL-subtree rules (overrides `contract.offLimitsPolicy.excludedUrlSubtreeRules`; `authored_content_forbidden` stays active). */
  excludedUrlSubtreeRules?: ReadonlyArray<OutOfScopeSubtreeRule>;
  /** Optional URL subtree checker (overrides `detectOutOfScopeSubtree` + `excludedUrlSubtreeRules`). */
  checkSubtreeUrl?: (url: string) => { excluded: boolean; ruleId?: string; reason?: string };
}

/**
 * Explicit CCAR-F v1.2 §17 out-of-scope product & topic exclusion rules read directly from
 * the server-only `('ccar-f', '1.2')` Exam contract (#204, #210).
 * Never moved into `content/syllabus.yaml` so syllabus hashes and Tutor prompts stay unchanged
 * and existing `section_17_scope` approvals remain valid.
 */
export const SECTION_17_EXCLUSION_PATTERNS: ReadonlyArray<BuiltinSection17Rule> =
  getDefaultCcarFContract().offLimitsPolicy.contentScannerPatterns;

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
  const effectiveContract =
    options && 'contract' in options ? options.contract : getDefaultCcarFContract();
  const builtinRules =
    options?.builtinRules ?? effectiveContract?.offLimitsPolicy.contentScannerPatterns ?? [];
  const excludedUrlSubtreeRules =
    options?.excludedUrlSubtreeRules ??
    effectiveContract?.offLimitsPolicy.excludedUrlSubtreeRules ??
    [];
  const checkSubtreeUrl =
    options?.checkSubtreeUrl ??
    ((url: string) =>
      detectOutOfScopeSubtree(url, undefined, {
        examScopedRules: excludedUrlSubtreeRules,
      }));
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
