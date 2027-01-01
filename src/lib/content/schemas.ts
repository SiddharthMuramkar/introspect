import { z } from 'zod';
import { MAX_SURFACE_ID_LENGTH } from '@/lib/a2ui/surface-ids';
import {
  FINISHED_EXAMPLE_MAX_ANNOTATIONS,
  FINISHED_EXAMPLE_MAX_LINES,
  FINISHED_EXAMPLE_MAX_LINE_LENGTH,
  FINISHED_EXAMPLE_MAX_NOTE_WORDS,
  FINISHED_EXAMPLE_MIN_ANNOTATIONS,
  FINISHED_EXAMPLE_TAB_ID,
  countFinishedExampleWords,
  splitFinishedExampleLines,
} from '@/lib/a2ui/finished-example';
import { RequestLabSchema, WhatIfLabSchema } from '@/lib/labs/lab-schemas';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import {
  examOfId,
  findReservedExamPrefix,
  getExamRegistryEntry,
  hasReservedExamPrefix,
  listRegisteredExams,
  normalizeExamCode,
  type ExamCode,
} from './exam-registry';
import { SCENARIO_ARCHETYPES, type ScenarioArchetype } from './scenario-archetypes';

/**
 * Controlled 6-tag distractor flaw_type enum locked in CCAR-F content authoring spec.
 */
export const DISTRACTOR_FLAW_TYPES = [
  'probabilistic_vs_deterministic',
  'over_engineering',
  'invented_or_misnamed_mechanic',
  'wrong_scope_or_precedence',
  'broken_error_or_escalation_handling',
  'context_sla_or_isolation_mismatch',
] as const;

export type DistractorFlawType = (typeof DISTRACTOR_FLAW_TYPES)[number];

export const DistractorFlawTypeSchema = z.enum(DISTRACTOR_FLAW_TYPES);

export const SUPERSEDES_REASONS = [
  'equivalent_refresh',
  'objective_changed',
  'invalid_key',
] as const;

export type SupersedesReason = (typeof SUPERSEDES_REASONS)[number];

export const SupersedesReasonSchema = z.enum(SUPERSEDES_REASONS);

export const WIDGET_KINDS = [
  'config_inspector',
  'architecture_diagram',
  'simulation_lab',
  'scenario_walkthrough',
  'concept_check',
  'request_lab',
  'what_if_lab',
] as const;

export type ContentWidgetKind = (typeof WIDGET_KINDS)[number];

export { SCENARIO_ARCHETYPES, type ScenarioArchetype };

export const ITEM_DIFFICULTIES = [
  'foundational',
  'applied',
  'architectural',
  'easy',
  'medium',
  'hard',
] as const;
export type ItemDifficulty = (typeof ITEM_DIFFICULTIES)[number];

/**
 * Canonical 30 CCAR-F v1.2 Task Statements across Domains 1-5.
 */
export const CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS = [
  '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7',
  '2.1', '2.2', '2.3', '2.4', '2.5',
  '3.1', '3.2', '3.3', '3.4', '3.5', '3.6',
  '4.1', '4.2', '4.3', '4.4', '4.5', '4.6',
  '5.1', '5.2', '5.3', '5.4', '5.5', '5.6',
] as const;

// ============================================================================
// Entity-ID Grammar, Prefixed Rules & 60-Character Widget Surface Key Cap (#204)
// ============================================================================

export const CCAR_F_DOMAIN_ID_RE = /^d[1-5]$/;
export const CCAR_F_TASK_STATEMENT_ID_RE = /^[1-5]\.[1-9]$/;
export const NON_CCAR_F_DOMAIN_SUFFIX_RE = /^d[1-8]$/;
export const NON_CCAR_F_HYPHEN_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const NON_CCAR_F_WIDGET_SLUG_RE = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
export const NON_CCAR_F_DIGITS_NN_RE = /^[0-9]{2,}$/;
export const NON_CCAR_F_POSITIVE_INT_N_RE = /^[1-9][0-9]*$/;
const NON_CCAR_F_ITEM_SUFFIX_RE = /^q-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{2,}$/;
const NON_CCAR_F_SLOT_SUFFIX_RE = /^slot-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9]{2,}$/;

export const WIDGET_SURFACE_KEY_MAX_LENGTH = MAX_SURFACE_ID_LENGTH;

export type ClosedEntityIdKind =
  | 'domain'
  | 'task_statement'
  | 'topic'
  | 'lesson'
  | 'exam_word'
  | 'guide_difference'
  | 'topic_test'
  | 'mock_exam'
  | 'item'
  | 'slot'
  | 'widget_asset'
  | 'scenario';

/**
 * Ensures neither `stage_<asset_id>` nor `inline_<asset_id>` exceeds the 60-character
 * A2UI surface-key cap. Returns an error message on failure, or `null` when valid.
 */
export function validateWidgetSurfaceKeyLength(assetId: string): string | null {
  const trimmed = assetId.trim();
  const stageKey = `stage_${trimmed}`;
  const inlineKey = `inline_${trimmed}`;
  if (stageKey.length > WIDGET_SURFACE_KEY_MAX_LENGTH) {
    return `Widget asset_id "${trimmed}" produces stage key "${stageKey}" (${stageKey.length} chars), exceeding the ${WIDGET_SURFACE_KEY_MAX_LENGTH}-character limit`;
  }
  if (inlineKey.length > WIDGET_SURFACE_KEY_MAX_LENGTH) {
    return `Widget asset_id "${trimmed}" produces inline key "${inlineKey}" (${inlineKey.length} chars), exceeding the ${WIDGET_SURFACE_KEY_MAX_LENGTH}-character limit`;
  }
  return null;
}

/**
 * Validates a closed-list entity ID against the exact format, prefix, and clash rules
 * for `examCode`. Returns an error message on failure, or `null` when valid.
 */
export function validateEntityIdForExam(
  kind: ClosedEntityIdKind,
  rawId: string,
  examCode: ExamCode
): string | null {
  const id = rawId.trim();
  if (!id) {
    return `${kind} ID cannot be empty`;
  }

  const entry = getExamRegistryEntry(examCode);

  if (examCode === 'ccar-f') {
    const reservedPrefix = findReservedExamPrefix(id);
    if (reservedPrefix) {
      return `ccar-f ${kind} ID "${id}" must not begin with reserved exam prefix "${reservedPrefix}"`;
    }
    if (kind === 'domain' && !CCAR_F_DOMAIN_ID_RE.test(id)) {
      return `ccar-f domain_id "${id}" must be d1..d5`;
    }
    if (kind === 'task_statement' && !CCAR_F_TASK_STATEMENT_ID_RE.test(id)) {
      return `ccar-f task_statement_id "${id}" must match <domain>.<number> (1.1..5.9)`;
    }
    if (kind === 'widget_asset') {
      return validateWidgetSurfaceKeyLength(id);
    }
    return null;
  }

  let owner: ExamCode;
  try {
    owner = examOfId(id);
  } catch (err) {
    return `${examCode} ${kind} ID "${id}" uses an unregistered exam prefix (${
      err instanceof Error ? err.message : String(err)
    })`;
  }
  if (owner !== examCode) {
    const expectedPrefix = kind === 'widget_asset' ? entry.widgetPrefix : entry.idPrefix;
    return `${examCode} ${kind} ID "${id}" belongs to exam "${owner}" (expected prefix "${expectedPrefix}")`;
  }

  if (kind === 'widget_asset') {
    const widgetPrefix = entry.widgetPrefix!;
    if (!id.startsWith(widgetPrefix)) {
      return `${examCode} widget asset_id "${id}" must begin with lowercase underscore prefix "${widgetPrefix}"`;
    }
    const slug = id.slice(widgetPrefix.length);
    if (!NON_CCAR_F_WIDGET_SLUG_RE.test(slug)) {
      return `${examCode} widget asset_id "${id}" must match ${widgetPrefix}<slug> using lowercase letters, digits, and single underscores only (no hyphens)`;
    }
    return validateWidgetSurfaceKeyLength(id);
  }

  const idPrefix = entry.idPrefix!;
  if (!id.startsWith(idPrefix)) {
    return `${examCode} ${kind} ID "${id}" must begin with lowercase prefix "${idPrefix}"`;
  }
  const rest = id.slice(idPrefix.length);

  switch (kind) {
    case 'domain':
      if (!NON_CCAR_F_DOMAIN_SUFFIX_RE.test(rest)) {
        return `${examCode} domain_id "${id}" must match ${idPrefix}d1..${idPrefix}d8`;
      }
      return null;
    case 'task_statement':
    case 'topic':
    case 'lesson':
    case 'exam_word':
    case 'guide_difference':
    case 'scenario':
      if (!NON_CCAR_F_HYPHEN_SLUG_RE.test(rest)) {
        return `${examCode} ${kind} ID "${id}" must match ${idPrefix}<slug> using lowercase letters, digits, and single hyphens`;
      }
      return null;
    case 'topic_test':
      if (!rest.startsWith('tt-') || !NON_CCAR_F_HYPHEN_SLUG_RE.test(rest.slice(3))) {
        return `${examCode} topic_test ID "${id}" must match ${idPrefix}tt-<slug>`;
      }
      return null;
    case 'mock_exam':
      if (!rest.startsWith('mock-') || !NON_CCAR_F_POSITIVE_INT_N_RE.test(rest.slice(5))) {
        return `${examCode} mock_exam ID "${id}" must match ${idPrefix}mock-<N> (positive integer N >= 1, no leading zeros)`;
      }
      return null;
    case 'item':
      if (!NON_CCAR_F_ITEM_SUFFIX_RE.test(rest)) {
        return `${examCode} item_id "${id}" must match ${idPrefix}q-<slug>-<NN> (two or more zero-padded digits)`;
      }
      return null;
    case 'slot':
      if (!NON_CCAR_F_SLOT_SUFFIX_RE.test(rest)) {
        return `${examCode} slot_id "${id}" must match ${idPrefix}slot-<slug>-<NN> (two or more zero-padded digits)`;
      }
      return null;
  }
}

function isValidActivePrefixedDomainId(id: string): boolean {
  for (const entry of listRegisteredExams()) {
    if (entry.idPrefix && id.startsWith(entry.idPrefix)) {
      return NON_CCAR_F_DOMAIN_SUFFIX_RE.test(id.slice(entry.idPrefix.length));
    }
  }
  return false;
}

function isValidActivePrefixedTaskStatementId(id: string): boolean {
  for (const entry of listRegisteredExams()) {
    if (entry.idPrefix && id.startsWith(entry.idPrefix)) {
      return NON_CCAR_F_HYPHEN_SLUG_RE.test(id.slice(entry.idPrefix.length));
    }
  }
  return false;
}

export const ExamDomainIdSchema = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    if (CCAR_F_DOMAIN_ID_RE.test(val) || isValidActivePrefixedDomainId(val)) {
      return;
    }
    ctx.addIssue({
      code: 'custom',
      message: `domain_id "${val}" must be d1..d5 (ccar-f) or <p>-d1..<p>-d8 for an active registered exam`,
    });
  });

export const TaskStatementIdSchema = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    if (CCAR_F_TASK_STATEMENT_ID_RE.test(val) || isValidActivePrefixedTaskStatementId(val)) {
      return;
    }
    ctx.addIssue({
      code: 'custom',
      message: `Task Statement ID "${val}" must match <domain>.<number> (1.1..5.9) or <p>-<slug> for an active registered exam`,
    });
  });

export const Sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, 'Expected 64-character lowercase SHA-256 hex digest');

export const IsoTimestampSchema = z.iso.datetime({ offset: true });

const HINTING_OPTION_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /^(?:opt|option|choice|ans|answer|item)[_-]?[a-d1-4]$/i,
    reason: 'sequential letter/number option label hints at original order',
  },
  {
    pattern: /^[a-d][0-9]*$/i,
    reason: 'short lettered label hints at original option order',
  },
  {
    pattern: /^[0-9]+$/,
    reason: 'pure numeric option_id is non-opaque',
  },
  {
    pattern:
      /(?:^|[_-])(correct|right|true|valid|best|answer|ans|key|winner|pass|good|wrong|incorrect|false|invalid|distractor|dist|fake|trap|bad|fail|flaw|miss)(?:$|[_-]|[0-9])/i,
    reason: 'contains semantic keyword that leaks correctness or distractor role',
  },
  {
    pattern: /(correct|answer|distractor|wrong|incorrect|invalid|right_opt|true_opt|false_opt)/i,
    reason: 'contains hinting substring',
  },
];

export function validateOpaqueOptionId(id: string): string | null {
  if (!/^[a-z][a-z0-9_]{5,31}$/.test(id)) {
    return 'option_id must be 6-32 lowercase alphanumeric/underscore characters starting with a letter (e.g. opt_k7m2p9x4)';
  }
  const core = id.startsWith('opt_') ? id.slice(4) : id;
  if (core.length < 6) {
    return 'opaque token portion of option_id must be at least 6 characters (e.g. opt_k7m2p9x4)';
  }
  if (/^(.)\1+$/.test(core)) {
    return 'option_id cannot consist of a single repeated character';
  }
  for (const { pattern, reason } of HINTING_OPTION_PATTERNS) {
    if (pattern.test(id) || pattern.test(core)) {
      return `option_id "${id}" is not opaque: ${reason}`;
    }
  }
  return null;
}

export const OpaqueOptionIdSchema = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    const err = validateOpaqueOptionId(val);
    if (err) {
      ctx.addIssue({
        code: 'custom',
        message: err,
      });
    }
  });

export const SourceRefSchema = z
  .object({
    ref_type: z.enum(['section_key', 'doc_slug']),
    ref_value: z.string().trim().min(1),
    scope_constraint: z.enum(['standard', 'conceptual_only']).default('standard'),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.ref_type === 'section_key' && !val.ref_value.includes('#')) {
      ctx.addIssue({
        code: 'custom',
        path: ['ref_value'],
        message: 'section_key ref_value must include a "#" section anchor (e.g. agent-sdk/hooks#outputs)',
      });
    }
    if (val.ref_type === 'doc_slug' && val.ref_value.includes('#')) {
      ctx.addIssue({
        code: 'custom',
        path: ['ref_value'],
        message: 'doc_slug ref_value must not include a "#" anchor; use ref_type: "section_key" instead',
      });
    }
  });

export type SourceRefInput = z.infer<typeof SourceRefSchema>;

// ============================================================================
// Syllabus & §17 Exclusions Schema
// ============================================================================

export const OutOfScopeRuleSchema = z
  .object({
    rule_id: z.string().trim().min(1),
    title: z.string().trim().min(1),
    section_ref: z.string().trim().min(1),
    description: z.string().trim().min(1),
    redirect_concept: z.string().trim().min(1),
    keywords: z.array(z.string().trim().min(1)).min(1),
  })
  .strict();

export const ExamDomainSchema = z
  .object({
    domain_id: ExamDomainIdSchema,
    title: z.string().trim().min(1),
    weight_percent: z.number().int().min(1).max(100),
    display_order: z.number().int().min(1),
  })
  .strict();

export const TaskStatementSchema = z
  .object({
    task_statement_id: TaskStatementIdSchema,
    domain_id: ExamDomainIdSchema,
    title: z.string().trim().min(1),
    learner_label: z
      .string()
      .refine(
        (s) => !s.includes('\n') && !s.includes('\r'),
        'learner_label must be single-line (no line breaks)'
      )
      .transform((s) => s.trim())
      .refine((s) => s.length > 0, 'learner_label must be non-empty')
      .optional(),
    description: z.string().trim().min(1),
    exam_guide_version: z.string().trim().min(1),
    is_v1_2_addition: z.boolean().default(false),
    display_order: z.number().int().min(1),
  })
  .strict();

export const TopicDefinitionSchema = z
  .object({
    topic_id: z.string().trim().min(1),
    domain_id: ExamDomainIdSchema,
    title: z.string().trim().min(1),
    learner_title: z.string().trim().min(1).max(120).optional(),
    summary: z.string().trim().min(1),
    task_statement_ids: z.array(TaskStatementIdSchema).min(1),
    display_order: z.number().int().min(1),
  })
  .strict();

export const SyllabusSchema = z
  .object({
    syllabus_scope: z.enum(['full', 'subset']).default('full'),
    course_id: z.string().trim().min(1),
    title: z.string().trim().min(1),
    exam_code: z.string().trim().min(1),
    exam_guide_version: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    exam_domains: z.array(ExamDomainSchema).min(1),
    task_statements: z.array(TaskStatementSchema).min(1),
    topics: z.array(TopicDefinitionSchema).min(1),
    topic_study_order: z.array(z.string().trim().min(1)).min(1).optional(),
    out_of_scope_rules: z.array(OutOfScopeRuleSchema),
  })
  .strict()
  .superRefine((val, ctx) => {
    let examCode: ExamCode;
    try {
      examCode = normalizeExamCode(val.exam_code);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        path: ['exam_code'],
        message: err instanceof Error ? err.message : `Unknown exam_code "${val.exam_code}"`,
      });
      return;
    }

    if (examCode === 'ccar-f' && val.out_of_scope_rules.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['out_of_scope_rules'],
        message: 'ccar-f syllabus requires at least one out_of_scope_rules entry',
      });
    }

    const domainIds = new Set<string>();
    let weightSum = 0;
    for (let i = 0; i < val.exam_domains.length; i++) {
      const d = val.exam_domains[i];
      const domainIdErr = validateEntityIdForExam('domain', d.domain_id, examCode);
      if (domainIdErr) {
        ctx.addIssue({
          code: 'custom',
          path: ['exam_domains', i, 'domain_id'],
          message: domainIdErr,
        });
      }
      if (domainIds.has(d.domain_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['exam_domains', i, 'domain_id'],
          message: `Duplicate domain_id "${d.domain_id}"`,
        });
      }
      domainIds.add(d.domain_id);
      weightSum += d.weight_percent;
    }

    if (val.syllabus_scope === 'full') {
      if (examCode === 'ccar-f' && val.exam_domains.length !== 5) {
        ctx.addIssue({
          code: 'custom',
          path: ['exam_domains'],
          message: `Full ccar-f syllabus requires exactly 5 Exam Domains, got ${val.exam_domains.length}`,
        });
      }
      if (weightSum !== 100) {
        ctx.addIssue({
          code: 'custom',
          path: ['exam_domains'],
          message: `Full syllabus Exam Domain weights must sum to 100%, got ${weightSum}%`,
        });
      }
    } else if (weightSum > 100) {
      ctx.addIssue({
        code: 'custom',
        path: ['exam_domains'],
        message: `Subset syllabus Exam Domain weights cannot exceed 100%, got ${weightSum}%`,
      });
    }

    const tsMap = new Map<string, string>();
    for (let i = 0; i < val.task_statements.length; i++) {
      const ts = val.task_statements[i];
      const tsIdErr = validateEntityIdForExam('task_statement', ts.task_statement_id, examCode);
      if (tsIdErr) {
        ctx.addIssue({
          code: 'custom',
          path: ['task_statements', i, 'task_statement_id'],
          message: tsIdErr,
        });
      }
      const tsDomainErr = validateEntityIdForExam('domain', ts.domain_id, examCode);
      if (tsDomainErr) {
        ctx.addIssue({
          code: 'custom',
          path: ['task_statements', i, 'domain_id'],
          message: tsDomainErr,
        });
      }
      if (tsMap.has(ts.task_statement_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['task_statements', i, 'task_statement_id'],
          message: `Duplicate task_statement_id "${ts.task_statement_id}"`,
        });
      }
      if (!domainIds.has(ts.domain_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['task_statements', i, 'domain_id'],
          message: `Task Statement "${ts.task_statement_id}" references unknown domain_id "${ts.domain_id}"`,
        });
      }
      if (examCode === 'ccar-f') {
        const expectedDomain = `d${ts.task_statement_id.split('.')[0]}`;
        if (ts.domain_id !== expectedDomain) {
          ctx.addIssue({
            code: 'custom',
            path: ['task_statements', i, 'domain_id'],
            message: `Task Statement "${ts.task_statement_id}" must belong to domain "${expectedDomain}", got "${ts.domain_id}"`,
          });
        }
      }
      tsMap.set(ts.task_statement_id, ts.domain_id);
    }

    if (val.syllabus_scope === 'full' && examCode === 'ccar-f') {
      if (val.task_statements.length !== 30) {
        ctx.addIssue({
          code: 'custom',
          path: ['task_statements'],
          message: `Full syllabus requires all 30 Task Statements, got ${val.task_statements.length}`,
        });
      }
      for (const requiredId of CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS) {
        if (!tsMap.has(requiredId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['task_statements'],
            message: `Full syllabus missing canonical Task Statement "${requiredId}"`,
          });
        }
      }
    }

    const topicIds = new Set<string>();
    for (let i = 0; i < val.topics.length; i++) {
      const topic = val.topics[i];
      const topicIdErr = validateEntityIdForExam('topic', topic.topic_id, examCode);
      if (topicIdErr) {
        ctx.addIssue({
          code: 'custom',
          path: ['topics', i, 'topic_id'],
          message: topicIdErr,
        });
      }
      const topicDomainErr = validateEntityIdForExam('domain', topic.domain_id, examCode);
      if (topicDomainErr) {
        ctx.addIssue({
          code: 'custom',
          path: ['topics', i, 'domain_id'],
          message: topicDomainErr,
        });
      }
      if (topicIds.has(topic.topic_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['topics', i, 'topic_id'],
          message: `Duplicate topic_id "${topic.topic_id}"`,
        });
      }
      topicIds.add(topic.topic_id);
      if (!domainIds.has(topic.domain_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['topics', i, 'domain_id'],
          message: `Topic "${topic.topic_id}" references unknown domain_id "${topic.domain_id}"`,
        });
      }
      for (let j = 0; j < topic.task_statement_ids.length; j++) {
        const tsId = topic.task_statement_ids[j];
        const tsIdErr = validateEntityIdForExam('task_statement', tsId, examCode);
        if (tsIdErr) {
          ctx.addIssue({
            code: 'custom',
            path: ['topics', i, 'task_statement_ids', j],
            message: tsIdErr,
          });
        }
        const tsDomain = tsMap.get(tsId);
        if (!tsDomain) {
          ctx.addIssue({
            code: 'custom',
            path: ['topics', i, 'task_statement_ids'],
            message: `Topic "${topic.topic_id}" references unknown task_statement_id "${tsId}"`,
          });
        } else if (examCode === 'ccar-f' && tsDomain !== topic.domain_id) {
          ctx.addIssue({
            code: 'custom',
            path: ['topics', i, 'task_statement_ids'],
            message: `Topic "${topic.topic_id}" (${topic.domain_id}) cannot include Task Statement "${tsId}" from domain "${tsDomain}"`,
          });
        }
      }
    }

    if (val.topic_study_order !== undefined) {
      const seenOrder = new Set<string>();
      for (let i = 0; i < val.topic_study_order.length; i++) {
        const tid = val.topic_study_order[i];
        const orderIdErr = validateEntityIdForExam('topic', tid, examCode);
        if (orderIdErr) {
          ctx.addIssue({
            code: 'custom',
            path: ['topic_study_order', i],
            message: orderIdErr,
          });
        }
        if (seenOrder.has(tid)) {
          ctx.addIssue({
            code: 'custom',
            path: ['topic_study_order', i],
            message: `Duplicate topic_id "${tid}" in topic_study_order`,
          });
        } else if (!topicIds.has(tid)) {
          ctx.addIssue({
            code: 'custom',
            path: ['topic_study_order', i],
            message: `topic_study_order references unknown topic_id "${tid}"`,
          });
        }
        seenOrder.add(tid);
      }
      for (const tid of topicIds) {
        if (!seenOrder.has(tid)) {
          ctx.addIssue({
            code: 'custom',
            path: ['topic_study_order'],
            message: `topic_study_order is missing topic_id "${tid}" (must list every topic_id once)`,
          });
        }
      }
    }

    const ruleIds = new Set<string>();
    for (let i = 0; i < val.out_of_scope_rules.length; i++) {
      const rule = val.out_of_scope_rules[i];
      if (ruleIds.has(rule.rule_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['out_of_scope_rules', i, 'rule_id'],
          message: `Duplicate out_of_scope_rule rule_id "${rule.rule_id}"`,
        });
      }
      ruleIds.add(rule.rule_id);
    }
  });

export type SyllabusDocument = z.infer<typeof SyllabusSchema>;

// ============================================================================
// Interactive Widget Asset Schemas
// ============================================================================

const WidgetAssetIdSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((val, ctx) => {
    const lengthErr = validateWidgetSurfaceKeyLength(val);
    if (lengthErr) {
      ctx.addIssue({ code: 'custom', message: lengthErr });
    }
    if (hasReservedExamPrefix(val)) {
      let owner: ExamCode;
      try {
        owner = examOfId(val);
      } catch (err) {
        ctx.addIssue({
          code: 'custom',
          message:
            err instanceof Error
              ? err.message
              : `Widget asset_id "${val}" uses an unregistered exam prefix`,
        });
        return;
      }
      const idErr = validateEntityIdForExam('widget_asset', val, owner);
      if (idErr) {
        ctx.addIssue({ code: 'custom', message: idErr });
      }
    }
  });

const WidgetAssetBaseFields = {
  asset_id: WidgetAssetIdSchema,
  lesson_id: z.string().trim().min(1),
  title: z.string().trim().min(1),
  task_statement_ids: z.array(TaskStatementIdSchema).min(1),
  source_refs: z.array(SourceRefSchema).min(1),
  tutor_notes: z.string().trim().min(1).optional(),
  section_17_boundary_note: z.string().trim().min(1).optional(),
};

/** Regex source that compiles, so a typo fails here instead of when a Learner checks their work. */
const RegexSourceSchema = z
  .string()
  .min(1)
  .refine(
    (source) => {
      try {
        new RegExp(source);
        return true;
      } catch {
        return false;
      }
    },
    { message: 'Invalid regular expression' }
  );

const ConfigValidationRuleBaseFields = {
  id: z.string().trim().min(1),
  file_id: z.string().trim().min(1).optional(),
  beat_ids: z.array(z.string().trim().min(1)).min(1).optional(),
  message: z.string().trim().min(1),
};

export const ConfigValidationRuleSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...ConfigValidationRuleBaseFields,
      type: z.literal('value_present'),
      path: z.string().trim().min(1).optional(),
      any_of_paths: z.array(z.string().trim().min(1)).min(1).optional(),
      equals: z.unknown().optional(),
      one_of: z.array(z.unknown()).min(1).optional(),
      contains: z.array(z.unknown()).min(1).optional(),
      contains_any_pattern: z.array(RegexSourceSchema).min(1).optional(),
      pattern: RegexSourceSchema.optional(),
      all_patterns: z.array(RegexSourceSchema).min(1).optional(),
      min_length: z.number().int().min(1).optional(),
      nullable: z.boolean().optional(),
      all_items_not_pattern: RegexSourceSchema.optional(),
      all_items_match_pattern: RegexSourceSchema.optional(),
      regex_must_match: z.array(z.string()).min(1).optional(),
      regex_must_reject: z.array(z.string()).min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...ConfigValidationRuleBaseFields,
      type: z.literal('value_absent'),
      path: z.string().trim().min(1).optional(),
      equals: z.unknown().optional(),
      pattern: RegexSourceSchema.optional(),
      no_hardcoded_secrets: z.boolean().optional(),
    })
    .strict()
    .refine((rule) => rule.path || rule.pattern || rule.no_hardcoded_secrets, {
      message: 'value_absent needs a path, a pattern or no_hardcoded_secrets, or it always passes',
    }),
  z
    .object({
      ...ConfigValidationRuleBaseFields,
      type: z.literal('glob_matches'),
      must_match: z.array(z.string().trim().min(1)).min(1).optional(),
      must_reject: z.array(z.string().trim().min(1)).min(1),
    })
    .strict(),
  z
    .object({
      ...ConfigValidationRuleBaseFields,
      type: z.literal('hook_exists'),
      event: z.string().trim().min(1),
      fallback_events: z.array(z.string().trim().min(1)).min(1).optional(),
      matcher_must_match: z.array(z.string().trim().min(1)).min(1).optional(),
      matcher_must_reject: z.array(z.string().trim().min(1)).min(1).optional(),
      require_command: z.boolean().optional(),
      disallow_echo_only: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      ...ConfigValidationRuleBaseFields,
      type: z.literal('section_exists'),
      heading_pattern: RegexSourceSchema,
      content_pattern: RegexSourceSchema.optional(),
      content_all_patterns: z.array(RegexSourceSchema).min(1).optional(),
      min_content_chars: z.number().int().min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...ConfigValidationRuleBaseFields,
      type: z.literal('settings_permissions'),
      require_lists: z.array(z.enum(['allow', 'ask', 'deny'])).min(1).optional(),
      skip_if_list_missing: z.enum(['allow', 'ask', 'deny']).optional(),
      require_any_check: z.boolean().optional(),
      checks: z
        .array(
          z
            .object({
              tool: z.string().trim().min(1),
              arg: z.string(),
              expect: z.enum(['allow', 'ask', 'explicit_ask', 'deny', 'not_allow']),
            })
            .strict()
        )
        .min(1)
        .optional(),
    })
    .strict()
    .refine((rule) => (rule.require_lists && rule.require_lists.length > 0) || (rule.checks && rule.checks.length > 0), {
      message: 'settings_permissions needs require_lists or checks',
    }),
  z
    .object({
      ...ConfigValidationRuleBaseFields,
      type: z.literal('meaning_check'),
      path: z.string().trim().min(1).optional(),
      min_length: z.number().int().min(1).optional(),
      section_heading_pattern: RegexSourceSchema.optional(),
      min_section_chars: z.number().int().min(1).optional(),
      topic_patterns: z.array(RegexSourceSchema).min(1),
      accepted_patterns: z
        .array(z.union([RegexSourceSchema, z.array(RegexSourceSchema).min(1)]))
        .min(1),
      rejected_patterns: z.array(RegexSourceSchema).default([]),
      rejected_message: z.string().trim().min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...ConfigValidationRuleBaseFields,
      type: z.literal('tool_schema_check'),
      check: z.enum(['nested_objects_closed', 'object_array_has_numeric_field']),
      array_property: z.string().trim().min(1).optional(),
    })
    .strict()
    .refine(
      (rule) =>
        rule.check !== 'object_array_has_numeric_field' || Boolean(rule.array_property),
      {
        message: 'object_array_has_numeric_field requires array_property',
      }
    ),
]);

export type ConfigValidationRuleDocument = z.infer<typeof ConfigValidationRuleSchema>;

export const ConfigExerciseStepSchema = z
  .object({
    beat_id: z.string().trim().min(1),
    step_number: z.number().int().min(1),
    audit_only: z.boolean().optional(),
    file_ids: z.array(z.string().trim().min(1)).min(1).optional(),
    format_checks: z
      .array(
        z
          .object({
            code: z.string().trim().min(1),
            file_id: z.string().trim().min(1).optional(),
          })
          .strict()
      )
      .min(1)
      .optional(),
  })
  .strict();

export type ConfigExerciseStepDocument = z.infer<typeof ConfigExerciseStepSchema>;

export const ConfigFinishedExampleSchema = z
  .object({
    company_line: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .refine((s) => !s.includes('\n') && !s.includes('\r'), { message: 'Must be one line' }),
    path: z.string().trim().min(1).max(160),
    file_kind: z.enum([
      'mcp_json',
      'claude_md',
      'rules_md',
      'claude_json',
      'hooks_json',
      'settings_json',
      'review_md',
      'tool_schema_json',
    ]),
    language: z.enum(['json', 'markdown', 'yaml', 'text']).optional(),
    content: z.string().min(1),
    annotations: z
      .array(
        z
          .object({
            line: z.number().int().min(1),
            note: z.string().trim().min(1),
          })
          .strict()
      )
      .min(FINISHED_EXAMPLE_MIN_ANNOTATIONS)
      .max(FINISHED_EXAMPLE_MAX_ANNOTATIONS),
  })
  .strict();

export type ConfigFinishedExampleDocument = z.infer<typeof ConfigFinishedExampleSchema>;

export const ConfigInspectorAssetSchema = z
  .object({
    ...WidgetAssetBaseFields,
    widget_kind: z.literal('config_inspector'),
    subtitle: z.string().trim().min(1).optional(),
    config_format: z.enum(['json', 'markdown', 'yaml']).default('json'),
    tabs: z
      .array(
        z
          .object({
            id: z.string().trim().min(1),
            label: z.string().trim().min(1),
            file_kind: z.enum([
              'mcp_json',
              'claude_md',
              'rules_md',
              'claude_json',
              'hooks_json',
              'settings_json',
              'review_md',
              'tool_schema_json',
            ]),
            path: z.string().trim().min(1).optional(),
            language: z.enum(['json', 'markdown', 'yaml', 'typescript', 'python']),
            content: z.string(),
            reference_content: z.string().optional(),
            summary: z.string().trim().min(1).optional(),
          })
          .strict()
      )
      .min(1),
    finished_example: ConfigFinishedExampleSchema.optional(),
    steps: z.array(ConfigExerciseStepSchema).min(1).optional(),
    validation_rules: z.array(ConfigValidationRuleSchema).default([]),
    reference_solution: z.record(z.string(), z.string()).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    for (let i = 0; i < val.tabs.length; i++) {
      if (val.tabs[i].id === FINISHED_EXAMPLE_TAB_ID) {
        ctx.addIssue({
          code: 'custom',
          path: ['tabs', i, 'id'],
          message: `Tab id "${FINISHED_EXAMPLE_TAB_ID}" is reserved for finished_example`,
        });
      }
    }

    const fe = val.finished_example;
    if (!fe) return;

    if (fe.content.trim().length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['finished_example', 'content'],
        message: 'finished_example.content must not be blank',
      });
      return;
    }

    const lines = splitFinishedExampleLines(fe.content);
    if (lines.length < 1 || lines.length > FINISHED_EXAMPLE_MAX_LINES) {
      ctx.addIssue({
        code: 'custom',
        path: ['finished_example', 'content'],
        message: `finished_example.content must be between 1 and ${FINISHED_EXAMPLE_MAX_LINES} lines (got ${lines.length})`,
      });
    }

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > FINISHED_EXAMPLE_MAX_LINE_LENGTH) {
        ctx.addIssue({
          code: 'custom',
          path: ['finished_example', 'content'],
          message: `finished_example.content line ${i + 1} exceeds ${FINISHED_EXAMPLE_MAX_LINE_LENGTH} characters (${lines[i].length})`,
        });
      }
    }

    const seenLines = new Set<number>();
    for (let j = 0; j < fe.annotations.length; j++) {
      const ann = fe.annotations[j];
      if (ann.line < 1 || ann.line > lines.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['finished_example', 'annotations', j, 'line'],
          message: `Annotation line ${ann.line} is out of range (1..${lines.length})`,
        });
      } else if (seenLines.has(ann.line)) {
        ctx.addIssue({
          code: 'custom',
          path: ['finished_example', 'annotations', j, 'line'],
          message: `Duplicate annotation for line ${ann.line}`,
        });
      } else {
        seenLines.add(ann.line);
      }

      const words = countFinishedExampleWords(ann.note);
      if (words > FINISHED_EXAMPLE_MAX_NOTE_WORDS) {
        ctx.addIssue({
          code: 'custom',
          path: ['finished_example', 'annotations', j, 'note'],
          message: `Annotation note must be at most ${FINISHED_EXAMPLE_MAX_NOTE_WORDS} words (got ${words})`,
        });
      }
    }
  });

export const ArchitectureDiagramAssetSchema = z
  .object({
    ...WidgetAssetBaseFields,
    widget_kind: z.literal('architecture_diagram'),
    subtitle: z.string().trim().min(1).optional(),
    layout: z.enum(['dag_lr', 'dag_tb', 'sequence']).default('dag_lr'),
    nodes: z
      .array(
        z
          .object({
            id: z.string().trim().min(1),
            label: z.string().trim().min(1),
            role: z.enum(['user', 'agent', 'hook', 'tool', 'human', 'policy']),
            detail: z.string().trim().min(1).optional(),
          })
          .strict()
      )
      .min(2),
    edges: z
      .array(
        z
          .object({
            from: z.string().trim().min(1),
            to: z.string().trim().min(1),
            label: z.string().trim().min(1),
            kind: z.enum(['allow', 'deny', 'normalize', 'escalate', 'data']),
          })
          .strict()
      )
      .min(1),
  })
  .strict()
  .superRefine((val, ctx) => {
    const nodeIds = new Set(val.nodes.map((n) => n.id));
    if (nodeIds.size !== val.nodes.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['nodes'],
        message: 'ArchitectureDiagram node ids must be unique',
      });
    }
    for (let i = 0; i < val.edges.length; i++) {
      const edge = val.edges[i];
      if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
        ctx.addIssue({
          code: 'custom',
          path: ['edges', i],
          message: `ArchitectureDiagram edge (${edge.from} -> ${edge.to}) references unknown node`,
        });
      }
    }
  });

export const SimulationArchetypeSchema = z.enum([
  'agentic_loop',
  'hook_lifecycle',
  'tool_choice_router',
  'context_compaction',
  'validation_retry',
]);

export const SimulationLabAssetSchema = z
  .object({
    ...WidgetAssetBaseFields,
    widget_kind: z.literal('simulation_lab'),
    archetype: SimulationArchetypeSchema,
    scenario_summary: z.string().trim().min(10),
    initial_state: z.record(z.string(), z.unknown()),
    expected_passing_config: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const ScenarioWalkthroughAssetSchema = z
  .object({
    ...WidgetAssetBaseFields,
    widget_kind: z.literal('scenario_walkthrough'),
    subtitle: z.string().trim().min(1).optional(),
    stages: z
      .array(
        z
          .object({
            stage_id: z.string().trim().min(1),
            beat_id: z.string().trim().min(1).optional(),
            title: z.string().trim().min(1).optional(),
            prompt_markdown: z.string().trim().min(1),
            context_note: z.string().trim().min(1).optional(),
            choices: z
              .array(
                z
                  .object({
                    choice_id: z.string().trim().min(1),
                    label: z.string().trim().min(1),
                    summary: z.string().trim().min(1).optional(),
                    consequence_markdown: z.string().trim().min(1),
                    tradeoff_note: z.string().trim().min(1).optional(),
                    risk_level: z.enum(['low', 'medium', 'high']).optional(),
                    next_stage_id: z.string().trim().min(1).nullable().optional(),
                  })
                  .strict()
              )
              .min(2),
          })
          .strict()
      )
      .min(1),
  })
  .strict()
  .superRefine((val, ctx) => {
    const stageIds = new Set(val.stages.map((s) => s.stage_id));
    for (let i = 0; i < val.stages.length; i++) {
      const stage = val.stages[i];
      for (let j = 0; j < stage.choices.length; j++) {
        const nextId = stage.choices[j].next_stage_id;
        if (nextId && !stageIds.has(nextId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['stages', i, 'choices', j, 'next_stage_id'],
            message: `ScenarioWalkthrough next_stage_id "${nextId}" does not match any stage_id`,
          });
        }
      }
    }
  });

export const ConceptCheckAssetSchema = z
  .object({
    ...WidgetAssetBaseFields,
    widget_kind: z.literal('concept_check'),
    check_id: z.string().trim().min(1),
    check_kind: z.enum(['single_choice', 'multi_select', 'spot_the_bug']),
    pick_count: z
      .number()
      .int()
      .refine((n): n is 2 | 3 => n === 2 || n === 3, {
        message: 'pick_count must be 2 or 3 (omit pick_count when not needed)',
      })
      .optional(),
    covers_beat_id: z.string().trim().min(1).optional(),
    twin_of_asset_id: z.string().trim().min(1).optional(),
    prompt_markdown: z.string().trim().min(10),
    code_snippet: z.string().trim().min(4).optional(),
    code_language: z.string().trim().min(1).optional(),
    options: z
      .array(
        z
          .object({
            option_id: OpaqueOptionIdSchema,
            label: z.string().trim().min(1),
            detail: z.string().trim().min(1).optional(),
          })
          .strict()
      )
      .min(2),
    server_only: z
      .object({
        correct_option_ids: z.array(OpaqueOptionIdSchema).min(1),
        per_option_rationales: z.record(z.string(), z.string().trim().min(8)),
        explanation_summary: z.string().trim().min(10),
        grading_source_refs: z.array(SourceRefSchema).min(1),
      })
      .strict(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const optionIds = new Set(val.options.map((o) => o.option_id));
    if (optionIds.size !== val.options.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'ConceptCheck options must have unique option_ids',
      });
    }
    if (
      (val.check_kind === 'single_choice' || val.check_kind === 'spot_the_bug') &&
      val.server_only.correct_option_ids.length !== 1
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['server_only', 'correct_option_ids'],
        message: `${val.check_kind} ConceptCheck must have exactly 1 correct_option_id`,
      });
    }
    if (val.pick_count !== undefined) {
      if (val.check_kind !== 'multi_select') {
        ctx.addIssue({
          code: 'custom',
          path: ['pick_count'],
          message: 'pick_count is only allowed on multi_select ConceptCheck assets',
        });
      } else {
        const distinctCorrectCount = new Set(val.server_only.correct_option_ids).size;
        if (distinctCorrectCount !== val.pick_count) {
          ctx.addIssue({
            code: 'custom',
            path: ['pick_count'],
            message: `pick_count (${val.pick_count}) must equal the number of distinct correct_option_ids (${distinctCorrectCount})`,
          });
        }
      }
    }
    if (
      val.check_kind === 'spot_the_bug' &&
      (!val.code_snippet || val.code_snippet.trim().length < 4)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['code_snippet'],
        message: 'spot_the_bug ConceptCheck requires a non-empty code_snippet (at least 4 characters)',
      });
    }
    for (const cid of val.server_only.correct_option_ids) {
      if (!optionIds.has(cid)) {
        ctx.addIssue({
          code: 'custom',
          path: ['server_only', 'correct_option_ids'],
          message: `correct_option_id "${cid}" does not exist in options`,
        });
      }
    }
    for (const opt of val.options) {
      if (!val.server_only.per_option_rationales[opt.option_id]) {
        ctx.addIssue({
          code: 'custom',
          path: ['server_only', 'per_option_rationales'],
          message: `Missing per_option_rationale for option "${opt.option_id}"`,
        });
      }
    }
  });

export type ConceptCheckAssetDocument = z.infer<typeof ConceptCheckAssetSchema>;

/** Request Lab (#138): the Learner sends a request and sees Claude's reply. */
export const RequestLabAssetSchema = z
  .object({
    ...WidgetAssetBaseFields,
    widget_kind: z.literal('request_lab'),
    lab: RequestLabSchema,
  })
  .strict();

/** What-if Lab (#138): the Learner changes one thing and sees the result. */
export const WhatIfLabAssetSchema = z
  .object({
    ...WidgetAssetBaseFields,
    widget_kind: z.literal('what_if_lab'),
    lab: WhatIfLabSchema,
  })
  .strict();

export const WidgetAssetSchema = z.discriminatedUnion('widget_kind', [
  ConfigInspectorAssetSchema,
  ArchitectureDiagramAssetSchema,
  SimulationLabAssetSchema,
  ScenarioWalkthroughAssetSchema,
  ConceptCheckAssetSchema,
  RequestLabAssetSchema,
  WhatIfLabAssetSchema,
]);

export type WidgetAssetDocument = z.infer<typeof WidgetAssetSchema>;

// ============================================================================
// Lesson Blueprint Schema
// ============================================================================

export const TeachingBeatLearnerSchema = z
  .object({
    title: z.string().trim().min(1).max(60),
    explain: z.string().trim().min(1),
    try_it: z.string().trim().min(1),
    opener: z.string().trim().min(1),
    starters: z.array(z.string().trim().min(1)).length(3),
  })
  .strict();

/** A section of the official collection, spelled as the collection does: `slug#section_key`. */
export const SectionKeySchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9][a-z0-9._/-]*#[a-z0-9._-]+$/i,
    'must be a section of the official collection, written as slug#section (e.g. agent-sdk/hooks#outputs)'
  );

function uniqueList<T extends z.ZodType<string>>(item: T) {
  return z
    .array(item)
    .min(1, 'Leave the field out instead of writing an empty list')
    .refine((values) => new Set(values).size === values.length, 'Names the same entry twice');
}

/** A fact the Tutor must get right in this Lesson. The Learner never sees it. */
export const CheckedFactSchema = z
  .object({
    id: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/, 'id must be lowercase words joined by _ or -'),
    wrong_belief: z.string().trim().min(1),
    fact: z.string().trim().min(1),
    /** Empty when no passage in the official collection states the fact. */
    sources: z
      .array(SectionKeySchema)
      .refine((values) => new Set(values).size === values.length, 'Names the same entry twice'),
    official_url: z
      .string()
      .trim()
      .refine(
        (url) => isAllowedOfficialUrl(url, { includeExamScopedRules: false }),
        'official_url must be a page of the official docs'
      )
      .optional(),
    /** The Steps where the fact matters. */
    steps: uniqueList(z.string().trim().min(1)),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.sources.length === 0 && !val.official_url) {
      ctx.addIssue({
        code: 'custom',
        path: ['official_url'],
        message: 'A fact without sources needs an official_url',
      });
    }
  });

export type CheckedFactDocument = z.infer<typeof CheckedFactSchema>;

/**
 * The fields marked "Tutor" are optional and must never get a default: a default is written into
 * the parsed Lesson and would change the hash, and so the approval, of every Lesson (ADR-0004).
 */
export const TeachingBeatSchema = z
  .object({
    beat_id: z.string().trim().min(1),
    title: z.string().trim().min(1),
    target_concept: z.string().trim().min(1),
    exam_traps: z.array(z.string().trim().min(1)).default([]),
    check_goal: z.string().trim().min(1),
    asset_ids: z
      .array(z.string().trim().min(1))
      .length(1, 'Each step must show exactly 1 widget'),
    learner: TeachingBeatLearnerSchema,
    /** Tutor: passages that always come with this Step, first and within its 14. */
    pinned_source_refs: uniqueList(SectionKeySchema).max(14).optional(),
    /** Tutor: passages that never come with this Step. */
    excluded_source_refs: uniqueList(SectionKeySchema).optional(),
    /** Tutor: simulators that "Show me another way" may open on this Step. */
    another_way_simulators: uniqueList(SimulationArchetypeSchema).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const excluded = new Set(val.excluded_source_refs);
    for (const [i, key] of (val.pinned_source_refs ?? []).entries()) {
      if (excluded.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['pinned_source_refs', i],
          message: `"${key}" is both pinned and excluded`,
        });
      }
    }
  });

export const LessonSchema = z
  .object({
    lesson_id: z.string().trim().min(1),
    topic_id: z.string().trim().min(1),
    title: z.string().trim().min(1),
    learner_title: z.string().trim().min(1).max(60).optional(),
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be URL-safe lowercase kebab-case'),
    display_order: z.number().int().min(1),
    is_lab: z.boolean().default(false),
    learning_goal: z.string().trim().min(10),
    summary: z.string().trim().min(10),
    task_statement_ids: z.array(TaskStatementIdSchema).min(1),
    v1_2_flags: z.array(z.string().trim().min(1)).default([]),
    core_source_refs: z.array(SourceRefSchema).min(1),
    out_of_scope_guardrails: z
      .array(
        z
          .object({
            rule_id: z.string().trim().min(1),
            guidance: z.string().trim().min(1),
          })
          .strict()
      )
      .default([]),
    teaching_beats: z.array(TeachingBeatSchema).min(1),
    widget_asset_ids: z.array(z.string().trim().min(1)).default([]),
    quiz_asset_ids: z
      .array(z.string().trim().min(1))
      .length(3, 'Each Lesson must have exactly 3 quiz questions'),
    section_17_boundary_note: z.string().trim().min(1).optional(),
    /** Tutor: see CheckedFactSchema. */
    checked_facts: z.array(CheckedFactSchema).min(1).max(3).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const beatIds = new Set<string>();
    const declaredAssets = new Set(val.widget_asset_ids);
    const stepAssetIds = new Set<string>();
    for (let i = 0; i < val.teaching_beats.length; i++) {
      const beat = val.teaching_beats[i];
      if (beatIds.has(beat.beat_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['teaching_beats', i, 'beat_id'],
          message: `Duplicate beat_id "${beat.beat_id}"`,
        });
      }
      beatIds.add(beat.beat_id);
      for (const aid of beat.asset_ids) {
        stepAssetIds.add(aid);
        if (!declaredAssets.has(aid)) {
          ctx.addIssue({
            code: 'custom',
            path: ['teaching_beats', i, 'asset_ids'],
            message: `Teaching beat "${beat.beat_id}" references asset_id "${aid}" not listed in widget_asset_ids`,
          });
        }
      }
    }
    const seenFactIds = new Set<string>();
    for (const [i, fact] of (val.checked_facts ?? []).entries()) {
      if (seenFactIds.has(fact.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['checked_facts', i, 'id'],
          message: `Duplicate checked_facts id "${fact.id}"`,
        });
      }
      seenFactIds.add(fact.id);
      for (const [j, beatId] of fact.steps.entries()) {
        if (!beatIds.has(beatId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['checked_facts', i, 'steps', j],
            message: `checked_facts "${fact.id}" names beat_id "${beatId}", which this Lesson doesn't have`,
          });
        }
      }
    }
    const seenQuizIds = new Set<string>();
    for (let i = 0; i < val.quiz_asset_ids.length; i++) {
      const qid = val.quiz_asset_ids[i];
      if (seenQuizIds.has(qid)) {
        ctx.addIssue({
          code: 'custom',
          path: ['quiz_asset_ids', i],
          message: `Duplicate quiz asset_id "${qid}" in quiz_asset_ids`,
        });
      }
      seenQuizIds.add(qid);
      if (stepAssetIds.has(qid)) {
        ctx.addIssue({
          code: 'custom',
          path: ['quiz_asset_ids', i],
          message: `Quiz asset_id "${qid}" must not also appear in any teaching beat asset_ids`,
        });
      }
    }
  });

export type LessonDocument = z.infer<typeof LessonSchema>;

// ============================================================================
// Graded Assessment Item, Topic Test & Mock Exam Schemas
// ============================================================================

export const SupersedesSchema = z
  .object({
    item_id: z.string().trim().min(1),
    reason: SupersedesReasonSchema,
    confirmed_by: z.string().trim().min(1).optional(),
    confirmed_at: IsoTimestampSchema.optional(),
    notes: z.string().trim().min(1).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.reason === 'equivalent_refresh') {
      if (!val.confirmed_by) {
        ctx.addIssue({
          code: 'custom',
          path: ['confirmed_by'],
          message: 'equivalent_refresh requires explicit independent reviewer confirmed_by',
        });
      }
      if (!val.confirmed_at) {
        ctx.addIssue({
          code: 'custom',
          path: ['confirmed_at'],
          message: 'equivalent_refresh requires explicit independent reviewer confirmed_at ISO timestamp',
        });
      }
    }
    if ((val.confirmed_by && !val.confirmed_at) || (!val.confirmed_by && val.confirmed_at)) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmed_at'],
        message: 'confirmed_by and confirmed_at must either both be set or both omitted',
      });
    }
  });

export const GradedOptionSchema = z
  .object({
    option_id: OpaqueOptionIdSchema,
    text_markdown: z.string().trim().min(1),
    distractor_flaw_type: DistractorFlawTypeSchema.nullable().optional(),
  })
  .strict();

export const ItemAnswerKeySchema = z
  .object({
    correct_option_id: OpaqueOptionIdSchema,
    correct_option_ids: z.array(OpaqueOptionIdSchema).optional(),
    per_option_rationales: z.record(z.string(), z.string().trim().min(8)),
    explanation_summary: z.string().trim().min(10),
    grading_source_refs: z.array(SourceRefSchema).min(1),
  })
  .strict();

const PICK_WORD_TO_COUNT: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

const MULTIPLE_RESPONSE_PICK_RANGE_RE =
  /\b(?:choose|select|pick)\s+(?:(?:the|any|all|exactly|which|best|correct|right|valid|applicable|appropriate)\s+){0,2}(?:one|two|three|four|five|[1-9])\s*(?:or|to|-|–)\s*(?:one|two|three|four|five|[1-9])\b/i;

const MULTIPLE_RESPONSE_PICK_INSTRUCTION_RE =
  /\b(?:choose|select|pick)\s+(?:(?:the|any|all|exactly|which|best|correct|right|valid|applicable|appropriate)\s+){0,2}(one|two|three|four|five|[1-9])\b/gi;

/**
 * Validates that a Multiple-Response Question stem explicitly instructs the learner
 * to choose/select/pick `two`/`2` (for `pick_count: 2`) or `three`/`3` (for `pick_count: 3`),
 * case-insensitive, without omitting or contradicting `pick_count`.
 * Returns `null` when valid, or an error description when invalid.
 */
export function validateMultipleResponseStemPickCount(
  stem: string,
  pickCount: 2 | 3
): string | null {
  const plain = stem.replace(/[*_`~]/g, '');
  if (MULTIPLE_RESPONSE_PICK_RANGE_RE.test(plain)) {
    return `Multiple-response stem uses an ambiguous pick-count range instead of matching pick_count: ${pickCount}`;
  }
  const matchedCounts = new Set<number>();
  MULTIPLE_RESPONSE_PICK_INSTRUCTION_RE.lastIndex = 0;
  for (const match of plain.matchAll(MULTIPLE_RESPONSE_PICK_INSTRUCTION_RE)) {
    const raw = match[1].toLowerCase();
    const count = PICK_WORD_TO_COUNT[raw] ?? Number(raw);
    if (Number.isInteger(count)) {
      matchedCounts.add(count);
    }
  }
  for (const found of matchedCounts) {
    if (found !== pickCount) {
      return `Multiple-response stem pick-count instruction (${found}) contradicts pick_count: ${pickCount}`;
    }
  }
  if (!matchedCounts.has(pickCount)) {
    const expectedPhrase = pickCount === 2 ? 'two (2)' : 'three (3)';
    return `Multiple-response stem must explicitly instruct learners to choose/select/pick ${expectedPhrase} options to match pick_count: ${pickCount}`;
  }
  return null;
}

export interface MultipleResponseStructureIssue {
  path: Array<string | number>;
  message: string;
}

/**
 * Shared structural validator for Multiple-Response Question invariants, used both by
 * Zod (`refineGradedItem`) and defense-in-depth QA (`validator.ts`) on DB-rebuilt items.
 */
export function validateMultipleResponseItemStructure(item: {
  item_id: string;
  pick_count?: number;
  stem_markdown: string;
  options: ReadonlyArray<{ option_id: string; distractor_flaw_type?: string | null }>;
  answer_key: {
    correct_option_id: string;
    correct_option_ids?: ReadonlyArray<string>;
  };
}): MultipleResponseStructureIssue[] {
  const issues: MultipleResponseStructureIssue[] = [];
  const hasPickCount = item.pick_count !== undefined;
  const hasCorrectIds = item.answer_key.correct_option_ids !== undefined;

  if (hasPickCount !== hasCorrectIds) {
    issues.push({
      path: hasPickCount ? ['answer_key', 'correct_option_ids'] : ['pick_count'],
      message:
        'Multiple-response items must declare both pick_count and answer_key.correct_option_ids together (single-answer items must omit both)',
    });
    return issues;
  }
  if (!hasPickCount || !hasCorrectIds) {
    return issues;
  }

  const pickCount = item.pick_count!;
  const correctIds = item.answer_key.correct_option_ids!;

  if (pickCount !== 2 && pickCount !== 3) {
    issues.push({
      path: ['pick_count'],
      message: `pick_count must be 2 or 3 (found ${pickCount}); omit pick_count on single-answer items`,
    });
  }

  if (correctIds.length !== pickCount) {
    issues.push({
      path: ['answer_key', 'correct_option_ids'],
      message: `answer_key.correct_option_ids length (${correctIds.length}) must equal pick_count (${pickCount})`,
    });
  }

  const optionIndexById = new Map<string, number>();
  for (let i = 0; i < item.options.length; i++) {
    if (!optionIndexById.has(item.options[i].option_id)) {
      optionIndexById.set(item.options[i].option_id, i);
    }
  }

  const seenCorrect = new Set<string>();
  let prevIdx = -1;
  for (let i = 0; i < correctIds.length; i++) {
    const cid = correctIds[i];
    if (seenCorrect.has(cid)) {
      issues.push({
        path: ['answer_key', 'correct_option_ids', i],
        message: `Duplicate option_id "${cid}" in answer_key.correct_option_ids`,
      });
      continue;
    }
    seenCorrect.add(cid);

    const optIdx = optionIndexById.get(cid);
    if (optIdx === undefined) {
      issues.push({
        path: ['answer_key', 'correct_option_ids', i],
        message: `answer_key.correct_option_ids[${i}] ("${cid}") does not match any option_id`,
      });
    } else {
      if (optIdx <= prevIdx) {
        issues.push({
          path: ['answer_key', 'correct_option_ids', i],
          message: `answer_key.correct_option_ids must be listed in authored option order ("${cid}" appears out of order)`,
        });
      }
      prevIdx = optIdx;
    }
  }

  if (correctIds.length > 0 && item.answer_key.correct_option_id !== correctIds[0]) {
    issues.push({
      path: ['answer_key', 'correct_option_id'],
      message: `answer_key.correct_option_id ("${item.answer_key.correct_option_id}") must equal answer_key.correct_option_ids[0] ("${correctIds[0]}")`,
    });
  }

  if (pickCount === 2 || pickCount === 3) {
    const stemErr = validateMultipleResponseStemPickCount(item.stem_markdown, pickCount);
    if (stemErr) {
      issues.push({
        path: ['stem_markdown'],
        message: stemErr,
      });
    }
  }

  return issues;
}

function refineGradedItem(
  val: {
    item_id: string;
    pick_count?: 2 | 3;
    stem_markdown: string;
    supersedes?: z.infer<typeof SupersedesSchema>;
    primary_task_statement_id: string;
    secondary_task_statement_ids: string[];
    options: Array<z.infer<typeof GradedOptionSchema>>;
    answer_key: z.infer<typeof ItemAnswerKeySchema>;
    teaching_steps?: Array<{ lesson_id: string; beat_id: string }>;
  },
  ctx: z.RefinementCtx
): void {
  const stepKeys = new Set<string>();
  for (const [i, step] of (val.teaching_steps ?? []).entries()) {
    const key = JSON.stringify([step.lesson_id, step.beat_id]);
    if (stepKeys.has(key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['teaching_steps', i],
        message: `Duplicate teaching step "${step.beat_id}" in lesson "${step.lesson_id}"`,
      });
    }
    stepKeys.add(key);
  }

  if (val.supersedes && val.supersedes.item_id === val.item_id) {
    ctx.addIssue({
      code: 'custom',
      path: ['supersedes', 'item_id'],
      message: `Item "${val.item_id}" cannot supersede itself`,
    });
  }

  const secondarySet = new Set<string>();
  for (let i = 0; i < val.secondary_task_statement_ids.length; i++) {
    const secId = val.secondary_task_statement_ids[i];
    if (secId === val.primary_task_statement_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['secondary_task_statement_ids', i],
        message: `secondary_task_statement_ids cannot repeat primary_task_statement_id "${secId}"`,
      });
    }
    if (secondarySet.has(secId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['secondary_task_statement_ids', i],
        message: `Duplicate secondary_task_statement_id "${secId}"`,
      });
    }
    secondarySet.add(secId);
  }

  const optionIds = new Set<string>();
  for (let i = 0; i < val.options.length; i++) {
    const opt = val.options[i];
    if (optionIds.has(opt.option_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['options', i, 'option_id'],
        message: `Duplicate option_id "${opt.option_id}" within item "${val.item_id}"`,
      });
    }
    optionIds.add(opt.option_id);
  }

  if (!optionIds.has(val.answer_key.correct_option_id)) {
    ctx.addIssue({
      code: 'custom',
      path: ['answer_key', 'correct_option_id'],
      message: `correct_option_id "${val.answer_key.correct_option_id}" does not match any option_id`,
    });
  }

  for (const mrIssue of validateMultipleResponseItemStructure(val)) {
    ctx.addIssue({
      code: 'custom',
      path: mrIssue.path,
      message: mrIssue.message,
    });
  }

  const correctOptionIdSet = new Set<string>(
    val.answer_key.correct_option_ids ?? [val.answer_key.correct_option_id]
  );
  for (let i = 0; i < val.options.length; i++) {
    const opt = val.options[i];
    const isCorrect = correctOptionIdSet.has(opt.option_id);
    const hasFlaw = opt.distractor_flaw_type !== null && opt.distractor_flaw_type !== undefined;
    if (isCorrect && hasFlaw) {
      ctx.addIssue({
        code: 'custom',
        path: ['options', i, 'distractor_flaw_type'],
        message: `Correct option "${opt.option_id}" must have distractor_flaw_type: null`,
      });
    }
    if (!isCorrect && !hasFlaw) {
      ctx.addIssue({
        code: 'custom',
        path: ['options', i, 'distractor_flaw_type'],
        message: `Wrong option "${opt.option_id}" must declare one of the 6 canonical distractor_flaw_type tags`,
      });
    }
  }

  const rationaleKeys = Object.keys(val.answer_key.per_option_rationales);
  for (const oid of optionIds) {
    if (!val.answer_key.per_option_rationales[oid]) {
      ctx.addIssue({
        code: 'custom',
        path: ['answer_key', 'per_option_rationales'],
        message: `Missing per_option_rationale for option_id "${oid}"`,
      });
    }
  }
  for (const rKey of rationaleKeys) {
    if (!optionIds.has(rKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['answer_key', 'per_option_rationales', rKey],
        message: `per_option_rationales contains unknown option_id "${rKey}"`,
      });
    }
  }
}

export const TeachingStepRefSchema = z
  .object({
    lesson_id: z.string().trim().min(1),
    beat_id: z.string().trim().min(1),
  })
  .strict();

export type TeachingStepRef = z.infer<typeof TeachingStepRefSchema>;

const BaseGradedItemFields = {
  item_id: z.string().trim().min(1),
  content_version: z.number().int().min(1).default(1),
  supersedes: SupersedesSchema.optional(),
  primary_task_statement_id: TaskStatementIdSchema,
  secondary_task_statement_ids: z.array(TaskStatementIdSchema).default([]),
  difficulty: z.enum(ITEM_DIFFICULTIES),
  pick_count: z
    .number()
    .int()
    .refine((v): v is 2 | 3 => v === 2 || v === 3, {
      message: 'pick_count must be 2 or 3 (omit pick_count on single-answer items)',
    })
    .optional(),
  stem_markdown: z.string().trim().min(10),
  source_refs: z.array(SourceRefSchema).default([]),
  teaching_steps: z.array(TeachingStepRefSchema).min(1).max(2).optional(),
  status: z.enum(['active', 'retired']).default('active'),
  section_17_boundary_note: z.string().trim().min(1).optional(),
  options: z.array(GradedOptionSchema).length(4, 'Graded items must have exactly 4 options (A-D)'),
  answer_key: ItemAnswerKeySchema,
};

export const TopicTestItemSchema = z
  .object({
    ...BaseGradedItemFields,
    slot_id: z.string().trim().min(1, 'Topic Test items require a stable non-empty slot_id'),
  })
  .strict()
  .superRefine(refineGradedItem);

export type TopicTestItemDocument = z.infer<typeof TopicTestItemSchema>;

export const MockExamItemSchema = z
  .object({
    ...BaseGradedItemFields,
    slot_id: z.string().trim().min(1).nullable().optional(),
  })
  .strict()
  .superRefine(refineGradedItem);

export type MockExamItemDocument = z.infer<typeof MockExamItemSchema>;

export const TopicTestSchema = z
  .object({
    form_id: z.string().trim().min(1),
    stable_form_id: z.string().trim().min(1),
    form_kind: z.literal('topic_test'),
    form_role: z.enum(['end_of_topic', 'mid_topic']),
    topic_id: z.string().trim().min(1),
    after_lesson_id: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1),
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    display_order: z.number().int().min(1),
    description: z.string().trim().default(''),
    items: z.array(TopicTestItemSchema).min(1),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.after_lesson_id !== undefined && val.form_role !== 'mid_topic') {
      ctx.addIssue({
        code: 'custom',
        path: ['after_lesson_id'],
        message: `Topic Test "${val.form_id}" declares after_lesson_id "${val.after_lesson_id}" but has form_role "${val.form_role}" (only mid_topic tests may declare after_lesson_id)`,
      });
    }
    const itemIds = new Set<string>();
    const activeSlotIds = new Set<string>();
    for (let i = 0; i < val.items.length; i++) {
      const item = val.items[i];
      if (itemIds.has(item.item_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', i, 'item_id'],
          message: `Duplicate item_id "${item.item_id}" in Topic Test "${val.form_id}"`,
        });
      }
      itemIds.add(item.item_id);
      if (item.status === 'active') {
        if (activeSlotIds.has(item.slot_id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['items', i, 'slot_id'],
            message: `Duplicate active slot_id "${item.slot_id}" in Topic Test "${val.form_id}"`,
          });
        }
        activeSlotIds.add(item.slot_id);
      }
    }
  });

export type TopicTestDocument = z.infer<typeof TopicTestSchema>;

export const ScenarioArtifactSchema = z
  .object({
    artifact_id: z.string().trim().min(1),
    title: z.string().trim().min(1),
    kind: z.enum(['markdown', 'json', 'yaml', 'code', 'log', 'table']),
    content: z.string().min(1),
  })
  .strict();

export const MockScenarioSchema = z
  .object({
    scenario_id: z.string().trim().min(1),
    archetype: z.enum(SCENARIO_ARCHETYPES),
    title: z.string().trim().min(1),
    body_markdown: z.string().trim().min(20),
    artifacts: z.array(ScenarioArtifactSchema).default([]),
    source_refs: z.array(SourceRefSchema).default([]),
    display_order: z.number().int().min(1),
    section_17_boundary_note: z.string().trim().min(1).optional(),
    items: z.array(MockExamItemSchema).min(1),
  })
  .strict()
  .superRefine((val, ctx) => {
    const itemIds = new Set<string>();
    for (let i = 0; i < val.items.length; i++) {
      const item = val.items[i];
      if (itemIds.has(item.item_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', i, 'item_id'],
          message: `Duplicate item_id "${item.item_id}" in Scenario "${val.scenario_id}"`,
        });
      }
      itemIds.add(item.item_id);
    }
  });

export type MockScenarioDocument = z.infer<typeof MockScenarioSchema>;

export const MockExamManifestSchema = z
  .object({
    form_id: z.string().trim().min(1),
    stable_form_id: z.string().trim().min(1),
    form_kind: z.literal('mock_exam'),
    form_role: z.literal('mock'),
    title: z.string().trim().min(1),
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    time_limit_seconds: z.number().int().positive(),
    display_order: z.number().int().min(1),
    description: z.string().trim().default(''),
    scenarios: z
      .array(z.union([z.string().trim().min(1), MockScenarioSchema]))
      .min(1)
      .optional(),
    items: z.array(MockExamItemSchema).min(1).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasScenarios = val.scenarios !== undefined;
    const hasItems = val.items !== undefined;
    if (!hasScenarios && !hasItems) {
      ctx.addIssue({
        code: 'custom',
        path: ['items'],
        message: `Mock Exam "${val.form_id}" must declare either non-empty scenarios or non-empty flat items`,
      });
      return;
    }
    if (hasScenarios && hasItems) {
      ctx.addIssue({
        code: 'custom',
        path: ['items'],
        message: `Mock Exam "${val.form_id}" cannot declare both scenarios and flat items`,
      });
      return;
    }
    if (val.items) {
      const itemIds = new Set<string>();
      const activeSlotIds = new Set<string>();
      for (let i = 0; i < val.items.length; i++) {
        const item = val.items[i];
        if (itemIds.has(item.item_id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['items', i, 'item_id'],
            message: `Duplicate item_id "${item.item_id}" in flat Mock Exam "${val.form_id}"`,
          });
        }
        itemIds.add(item.item_id);
        if (item.status === 'active' && item.slot_id) {
          if (activeSlotIds.has(item.slot_id)) {
            ctx.addIssue({
              code: 'custom',
              path: ['items', i, 'slot_id'],
              message: `Duplicate active slot_id "${item.slot_id}" in flat Mock Exam "${val.form_id}"`,
            });
          }
          activeSlotIds.add(item.slot_id);
        }
      }
    }
  });

export type MockExamManifestDocument = z.infer<typeof MockExamManifestSchema>;

export interface ResolvedMockExamDocument
  extends Omit<MockExamManifestDocument, 'scenarios' | 'items'> {
  scenarios?: MockScenarioDocument[];
  items?: MockExamItemDocument[];
}

/**
 * Returns every item belonging to a Mock Exam regardless of whether the form uses
 * Scenario-grouped items or flat top-level `items` (in authored / display order).
 */
export function getMockExamItems(
  mock: Pick<ResolvedMockExamDocument, 'scenarios' | 'items'>
): MockExamItemDocument[] {
  const out: MockExamItemDocument[] = [];
  if (mock.scenarios) {
    for (const scenario of mock.scenarios) {
      out.push(...scenario.items);
    }
  }
  if (mock.items) {
    out.push(...mock.items);
  }
  return out;
}

// ============================================================================
// Exact-Revision Approvals Ledger & Release Manifest Schemas
// ============================================================================

export const ACCEPTED_ADJUDICATION_RESOLUTIONS = [
  'resolved',
  'accepted',
  'confirmed',
  'kept_distinct',
  'scope_boundary_approved',
  'approved',
  'key_confirmed',
] as const;

export type AcceptedAdjudicationResolution = (typeof ACCEPTED_ADJUDICATION_RESOLUTIONS)[number];

export const AcceptedAdjudicationResolutionSchema = z.enum(ACCEPTED_ADJUDICATION_RESOLUTIONS);

const ACCEPTED_ADJUDICATION_RESOLUTION_SET = new Set<string>(ACCEPTED_ADJUDICATION_RESOLUTIONS);

export function isAcceptedAdjudicationResolution(value: string | undefined): boolean {
  if (typeof value !== 'string') return false;
  return ACCEPTED_ADJUDICATION_RESOLUTION_SET.has(value.trim());
}

export interface AdjudicationMatchOptions {
  relatedTargetId?: string;
  requireRelatedTargetId?: boolean;
  ruleId?: string;
  requireRuleId?: boolean;
  rejectUnrelatedTargetId?: string;
}

/**
 * Shared fail-closed adjudication verifier used by both Draft PR QA (`validator.ts`)
 * and Release-Blocking Gate 2 (`release-gates.ts`).
 */
export function hasValidAdjudication(
  approval: ContentApprovalDocument | undefined,
  category: AdjudicationRecordDocument['category'],
  match?: AdjudicationMatchOptions
): boolean {
  if (!approval) return false;
  return approval.adjudications.some((adj) => {
    if (adj.category !== category) return false;
    const hasReviewer = Boolean(adj.reviewer?.trim());
    const hasTimestamp = Boolean((adj.adjudicated_at ?? adj.reviewed_at)?.trim());
    const hasRationale = Boolean((adj.rationale ?? adj.notes)?.trim());
    if (!hasReviewer || !hasTimestamp || !hasRationale) return false;

    const hasStatus = adj.status !== undefined && adj.status.trim().length > 0;
    const hasResolution = adj.resolution !== undefined && adj.resolution.trim().length > 0;
    if (!hasStatus && !hasResolution) return false;
    if (hasStatus && !isAcceptedAdjudicationResolution(adj.status)) return false;
    if (hasResolution && !isAcceptedAdjudicationResolution(adj.resolution)) return false;

    if (match?.requireRelatedTargetId) {
      if (!match.relatedTargetId || adj.related_target_id?.trim() !== match.relatedTargetId) {
        return false;
      }
    } else if (match?.rejectUnrelatedTargetId) {
      if (
        adj.related_target_id?.trim() &&
        adj.related_target_id.trim() !== match.rejectUnrelatedTargetId
      ) {
        return false;
      }
    }

    if (match?.requireRuleId) {
      if (!match.ruleId || adj.rule_id?.trim() !== match.ruleId) {
        return false;
      }
    } else if (match?.ruleId && adj.rule_id?.trim()) {
      if (adj.rule_id.trim() !== match.ruleId) {
        return false;
      }
    }

    return true;
  });
}

export const AdjudicationRecordSchema = z
  .object({
    category: z.enum([
      'near_duplicate',
      'section_17_scope',
      'blind_solve_disagreement',
      'equivalent_refresh',
      'editorial',
    ]),
    status: z.enum(['resolved', 'accepted', 'confirmed']).optional(),
    resolution: AcceptedAdjudicationResolutionSchema.optional(),
    reviewer: z.string().trim().min(1),
    reviewed_at: IsoTimestampSchema.optional(),
    adjudicated_at: IsoTimestampSchema.optional(),
    notes: z.string().trim().min(1).optional(),
    rationale: z.string().trim().min(1).optional(),
    related_target_id: z.string().trim().min(1).optional(),
    rule_id: z.string().trim().min(1).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.status && !val.resolution) {
      ctx.addIssue({
        code: 'custom',
        path: ['resolution'],
        message: 'Adjudication requires either status or resolution',
      });
    }
    if (!val.reviewed_at && !val.adjudicated_at) {
      ctx.addIssue({
        code: 'custom',
        path: ['adjudicated_at'],
        message: 'Adjudication requires either reviewed_at or adjudicated_at ISO timestamp',
      });
    }
    if (!val.notes && !val.rationale) {
      ctx.addIssue({
        code: 'custom',
        path: ['rationale'],
        message: 'Adjudication requires written notes or rationale',
      });
    }
  });

export type AdjudicationRecordDocument = z.infer<typeof AdjudicationRecordSchema>;

export const BlindSolveRecordSchema = z
  .object({
    item_id: z.string().trim().min(1),
    content_sha256: Sha256HexSchema.optional(),
    reviewer: z.string().trim().min(1),
    solved_at: IsoTimestampSchema,
    selected_option_id: OpaqueOptionIdSchema,
    selected_option_ids: z.array(OpaqueOptionIdSchema).min(1).max(3).optional(),
    blind_solve_status: z.enum(['agreed', 'disagreement']),
    notes: z.string().trim().min(1).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.selected_option_ids !== undefined) {
      const seen = new Set<string>();
      for (let i = 0; i < val.selected_option_ids.length; i++) {
        const oid = val.selected_option_ids[i];
        if (seen.has(oid)) {
          ctx.addIssue({
            code: 'custom',
            path: ['selected_option_ids', i],
            message: `Duplicate option_id "${oid}" in blind-solve selected_option_ids`,
          });
        }
        seen.add(oid);
      }
      if (val.selected_option_id !== val.selected_option_ids[0]) {
        ctx.addIssue({
          code: 'custom',
          path: ['selected_option_id'],
          message: `selected_option_id ("${val.selected_option_id}") must equal selected_option_ids[0] ("${val.selected_option_ids[0]}")`,
        });
      }
    }
  });

export type BlindSolveRecordDocument = z.infer<typeof BlindSolveRecordSchema>;

export const ContentApprovalSchema = z
  .object({
    target_type: z.enum([
      'lesson',
      'shared_lesson',
      'item',
      'scenario',
      'topic_test',
      'mock_exam',
      'guide_differences',
      'exam_words',
    ]),
    target_id: z.string().trim().min(1),
    content_sha256: Sha256HexSchema,
    approved_by: z.string().trim().min(1),
    approved_at: IsoTimestampSchema,
    blind_solve_status: z.enum(['agreed', 'disagreement', 'not_applicable']).optional(),
    blind_solver: z.string().trim().min(1).optional(),
    blind_solved_at: IsoTimestampSchema.optional(),
    blind_solve_selected_option_id: OpaqueOptionIdSchema.optional(),
    blind_solve_selected_option_ids: z.array(OpaqueOptionIdSchema).min(1).max(3).optional(),
    adjudications: z.array(AdjudicationRecordSchema).default([]),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.blind_solve_selected_option_ids !== undefined) {
      const seen = new Set<string>();
      for (let i = 0; i < val.blind_solve_selected_option_ids.length; i++) {
        const oid = val.blind_solve_selected_option_ids[i];
        if (seen.has(oid)) {
          ctx.addIssue({
            code: 'custom',
            path: ['blind_solve_selected_option_ids', i],
            message: `Duplicate option_id "${oid}" in blind_solve_selected_option_ids`,
          });
        }
        seen.add(oid);
      }
      if (!val.blind_solve_selected_option_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['blind_solve_selected_option_id'],
          message:
            'blind_solve_selected_option_id is required and must equal blind_solve_selected_option_ids[0] when blind_solve_selected_option_ids is set',
        });
      } else if (val.blind_solve_selected_option_id !== val.blind_solve_selected_option_ids[0]) {
        ctx.addIssue({
          code: 'custom',
          path: ['blind_solve_selected_option_id'],
          message: `blind_solve_selected_option_id ("${val.blind_solve_selected_option_id}") must equal blind_solve_selected_option_ids[0] ("${val.blind_solve_selected_option_ids[0]}")`,
        });
      }
    }
  });

export type ContentApprovalDocument = z.infer<typeof ContentApprovalSchema>;

export const ApprovalsLedgerSchema = z
  .object({
    schema_version: z.literal(1),
    approvals: z.array(ContentApprovalSchema),
    blind_solve_reviews: z.array(BlindSolveRecordSchema).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < val.approvals.length; i++) {
      const a = val.approvals[i];
      const key = `${a.target_type}:${a.target_id}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['approvals', i],
          message: `Duplicate approval entry for ${key}`,
        });
      }
      seen.add(key);
    }
  });

export type ApprovalsLedgerDocument = z.infer<typeof ApprovalsLedgerSchema>;

const IsoDateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be an ISO calendar date YYYY-MM-DD');

/**
 * Normalizes a guide-difference `domain_id` without any silent `'d1'` fallback:
 * - `d1`..`d5` and `domain-1`..`domain-5` -> `'d1'`..`'d5'`
 * - Active prefixed `<p>-d1`..`<p>-d8` -> verbatim `domain_id`
 * - Anything else throws an Error.
 */
export function normalizeGuideDifferenceDomainId(raw: string): string {
  const trimmed = raw.trim();
  const ccarMatch = /^(?:domain-|d)([1-5])$/i.exec(trimmed);
  if (ccarMatch) {
    return `d${ccarMatch[1]}`;
  }
  if (isValidActivePrefixedDomainId(trimmed)) {
    return trimmed;
  }
  throw new Error(
    `Unknown guide difference domain_id "${raw}" (expected d1..d5, domain-1..domain-5, or <p>-d1..<p>-d8 for an active registered exam)`
  );
}

const GuideDiffDomainIdInputSchema = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    try {
      normalizeGuideDifferenceDomainId(val);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof Error ? err.message : `Invalid guide difference domain_id "${val}"`,
      });
    }
  })
  .transform((val) => normalizeGuideDifferenceDomainId(val));

export const GuideDifferenceEntrySchema = z
  .object({
    id: z.string().trim().min(1),
    source_comment_row: z.number().int().positive().optional(),
    domain_id: GuideDiffDomainIdInputSchema,
    exam_objective: TaskStatementIdSchema,
    situation: z.string().trim().min(1),
    exam_guide_says: z.string().trim().min(1),
    today_says: z.string().trim().min(1),
    lesson_id: z.string().trim().min(1),
    lesson_title: z.string().trim().min(1),
    beat_id: z.string().trim().min(1),
    step_number: z.number().int().min(1),
    doc_title: z.string().trim().min(1),
    doc_url: z.string().trim().url(),
    doc_slug: z.string().trim().min(1),
    corpus_watch_status: z.string().trim().min(1).optional(),
    canonical_redirect_note: z.string().trim().min(1).optional(),
    checked_date: IsoDateOnlySchema,
  })
  .strict();

export type GuideDifferenceEntryDocument = z.infer<typeof GuideDifferenceEntrySchema>;

export const GuideDifferencesDocumentSchema = z
  .object({
    schema_version: z.literal(1).optional(),
    checked_date: IsoDateOnlySchema.optional(),
    exam_guide_version: z.string().trim().min(1).optional(),
    page_title: z.string().trim().min(1).optional(),
    intro: z.string().trim().min(1).optional(),
    domains: z
      .array(
        z
          .object({
            domain_id: GuideDiffDomainIdInputSchema,
            title: z.string().trim().min(1),
          })
          .strict()
      )
      .optional(),
    new_watched_urls: z
      .array(
        z
          .object({
            doc_slug: z.string().trim().min(1),
            doc_url: z.string().trim().url(),
            fetch_url: z.string().trim().url().optional(),
            diff_ids: z.array(z.string().trim().min(1)).default([]),
          })
          .strict()
      )
      .optional(),
    differences: z.array(GuideDifferenceEntrySchema),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seenIds = new Set<string>();
    for (let i = 0; i < val.differences.length; i++) {
      const diff = val.differences[i];
      if (seenIds.has(diff.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['differences', i, 'id'],
          message: `Duplicate guide_differences id "${diff.id}"`,
        });
      }
      seenIds.add(diff.id);
    }
  });

export type GuideDifferencesDocument = z.infer<typeof GuideDifferencesDocumentSchema>;

export const ExamWordEntrySchema = z
  .object({
    id: z.string().trim().min(1),
    word: z.string().trim().min(1),
    plain_sentence: z.string().trim().min(1),
    web_dev_comparison: z.string().trim().min(1).optional(),
    lesson_id: z.string().trim().min(1),
    lesson_title: z.string().trim().min(1),
    beat_id: z.string().trim().min(1),
    step_number: z.number().int().min(1),
    doc_url: z.string().trim().url(),
  })
  .strict();

export type ExamWordEntryDocument = z.infer<typeof ExamWordEntrySchema>;

/** Alphabetical order of exam words, ignoring case and leading punctuation. */
export function compareExamWords(
  a: Pick<ExamWordEntryDocument, 'word'>,
  b: Pick<ExamWordEntryDocument, 'word'>
): number {
  const key = (word: string) => word.replace(/^[^a-zA-Z0-9]+/, '').toLowerCase();
  return key(a.word).localeCompare(key(b.word), 'en');
}

export const ExamWordsDocumentSchema = z
  .object({
    course_id: z.string().trim().min(1).optional(),
    exam_guide_version: z.string().trim().min(1).optional(),
    verified_date: IsoDateOnlySchema.optional(),
    entries: z.array(ExamWordEntrySchema),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seenIds = new Set<string>();
    for (let i = 0; i < val.entries.length; i++) {
      const entry = val.entries[i];
      if (seenIds.has(entry.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', i, 'id'],
          message: `Duplicate exam_words id "${entry.id}"`,
        });
      }
      seenIds.add(entry.id);
    }
  });

export type ExamWordsDocument = z.infer<typeof ExamWordsDocumentSchema>;

export const QuestionDifferencesDocumentSchema = z
  .object({
    schema_version: z.literal(1).optional(),
    checked_date: IsoDateOnlySchema.optional(),
    item_to_diff: z.record(z.string().trim().min(1), z.string().trim().min(1)),
  })
  .strict();

export type QuestionDifferencesDocument = z.infer<typeof QuestionDifferencesDocumentSchema>;

export const ReleaseManifestSchema = z
  .object({
    schema_version: z.literal(1),
    version_label: z.string().trim().min(1),
    pinecone_namespace: z.string().trim().min(1),
    corpus_version: z.string().trim().min(1).optional(),
    syllabus: z.string().trim().min(1),
    lessons: z.array(z.string().trim().min(1)).default([]),
    widget_assets: z.array(z.string().trim().min(1)).default([]),
    topic_tests: z.array(z.string().trim().min(1)).default([]),
    mock_exams: z.array(z.string().trim().min(1)).default([]),
    approvals: z.string().trim().min(1),
    fingerprints: z.string().trim().min(1).optional(),
    guide_differences: z.string().trim().min(1).optional(),
    exam_words: z.string().trim().min(1).optional(),
    question_differences: z.string().trim().min(1).optional(),
    shared_lessons: z.string().trim().min(1).optional(),
    shared_lesson_exam_answers: z.string().trim().min(1).optional(),
  })
  .strict();

export type ReleaseManifestDocument = z.infer<typeof ReleaseManifestSchema>;
