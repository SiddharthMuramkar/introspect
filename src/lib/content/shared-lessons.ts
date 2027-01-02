import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import {
  examOfId,
  normalizeExamCode,
  type ExamCode,
} from './exam-registry';
import { computeCanonicalSha256 } from './hash';
import {
  SectionKeySchema,
  TaskStatementIdSchema,
  type CheckedFactDocument,
  type LessonDocument,
} from './schemas';

// ============================================================================
// Schemas: Public `shared-lessons` YAML & Private `shared-lesson-exam-answers`
// ============================================================================

export const SHARED_LESSON_ENTRY_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;
export const SHARED_LESSON_STEP_FIELDS = [
  'starters',
  'target_concept',
  'check_goal',
  'exam_traps',
] as const;

export type SharedLessonStepField = (typeof SHARED_LESSON_STEP_FIELDS)[number];
export type SharedLessonStepTargetField = 'explain' | SharedLessonStepField;

const NonBlankExactStringSchema = z
  .string()
  .refine((value) => value.trim().length > 0, 'Must be a non-empty string');

const EntrySlugSchema = z
  .string()
  .trim()
  .regex(
    SHARED_LESSON_ENTRY_ID_RE,
    'id must be a lowercase slug matching ^[a-z0-9][a-z0-9_-]*$'
  );

const IsoDateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be an ISO calendar date YYYY-MM-DD');

export const SharedLessonGuardrailSchema = z
  .object({
    rule_id: z.string().trim().min(1),
    guidance: z.string().trim().min(1),
  })
  .strict();

export type SharedLessonGuardrail = z.infer<typeof SharedLessonGuardrailSchema>;

export const SharedLessonStepSentenceSchema = z
  .object({
    step: z.string().trim().min(1),
    field: z.enum(SHARED_LESSON_STEP_FIELDS).optional(),
    home_says: NonBlankExactStringSchema,
    this_exam_says: NonBlankExactStringSchema.optional(),
    leave_out: z.literal(true).optional(),
    stays: z.literal(true).optional(),
    exam_answer: z.boolean().optional(),
    id: EntrySlugSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const modeCount =
      (val.this_exam_says !== undefined ? 1 : 0) +
      (val.leave_out === true ? 1 : 0) +
      (val.stays === true ? 1 : 0);
    if (modeCount !== 1) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Step sentence item must set exactly one of "this_exam_says", "leave_out: true", or "stays: true"',
      });
    }
    if (val.field === 'starters' && val.leave_out === true) {
      ctx.addIssue({
        code: 'custom',
        path: ['leave_out'],
        message: '"leave_out: true" is forbidden when field is "starters" (Lessons must keep exactly 3 starters)',
      });
    }
    if (val.exam_answer === true && !val.id) {
      ctx.addIssue({
        code: 'custom',
        path: ['id'],
        message: 'Step sentence item with "exam_answer: true" requires a Lesson-unique slug "id"',
      });
    }
  });

export type SharedLessonStepSentence = z.infer<typeof SharedLessonStepSentenceSchema>;

export const SharedLessonFactSentenceSchema = z
  .object({
    fact: z.string().trim().min(1),
    this_exam_says: NonBlankExactStringSchema.optional(),
    wrong_belief: NonBlankExactStringSchema.optional(),
    leave_out: z.literal(true).optional(),
    stays: z.literal(true).optional(),
    exam_answer: z.boolean().optional(),
    id: EntrySlugSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasReplacement =
      val.this_exam_says !== undefined || val.wrong_belief !== undefined;
    const modeCount =
      (hasReplacement ? 1 : 0) +
      (val.leave_out === true ? 1 : 0) +
      (val.stays === true ? 1 : 0);
    if (modeCount !== 1) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Fact sentence item must use exactly one mode: replacement ("this_exam_says" and/or "wrong_belief"), "leave_out: true", or "stays: true"',
      });
    }
  });

export type SharedLessonFactSentence = z.infer<typeof SharedLessonFactSentenceSchema>;

export const SharedLessonSentenceSchema = z.union([
  SharedLessonStepSentenceSchema,
  SharedLessonFactSentenceSchema,
]);

export type SharedLessonSentence = z.infer<typeof SharedLessonSentenceSchema>;

export function isSharedLessonStepSentence(
  item: SharedLessonSentence
): item is SharedLessonStepSentence {
  return 'step' in item;
}

export function isSharedLessonFactSentence(
  item: SharedLessonSentence
): item is SharedLessonFactSentence {
  return 'fact' in item;
}

/**
 * Returns the Lesson-scoped effective entry ID of a `sentences` item:
 * - `step` items: `item.id` (undefined when optional `id` is omitted)
 * - `fact` items: `item.id ?? item.fact`
 */
export function getEffectiveSentenceEntryId(item: SharedLessonSentence): string | undefined {
  if (isSharedLessonFactSentence(item)) {
    return item.id ?? item.fact;
  }
  return item.id;
}

export const SharedLessonEntrySchema = z
  .object({
    lesson_id: z.string().trim().min(1),
    topic_id: z.string().trim().min(1),
    display_order: z.number().int().min(1),
    skills: z.array(TaskStatementIdSchema).min(1),
    out_of_scope_guardrails: z.array(SharedLessonGuardrailSchema).optional(),
    sentences: z.array(SharedLessonSentenceSchema),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seenEntryIds = new Set<string>();
    const seenFactIds = new Set<string>();
    for (let i = 0; i < val.sentences.length; i++) {
      const sentence = val.sentences[i];
      if (isSharedLessonFactSentence(sentence)) {
        if (seenFactIds.has(sentence.fact)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sentences', i, 'fact'],
            message: `Duplicate fact entry for checked_facts id "${sentence.fact}" in Lesson "${val.lesson_id}"`,
          });
        }
        seenFactIds.add(sentence.fact);
      }
      const effectiveId = getEffectiveSentenceEntryId(sentence);
      if (effectiveId) {
        if (seenEntryIds.has(effectiveId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sentences', i, 'id'],
            message: `Duplicate effective sentence entry id "${effectiveId}" in Lesson "${val.lesson_id}"`,
          });
        }
        seenEntryIds.add(effectiveId);
      }
    }
  });

export type SharedLessonEntry = z.infer<typeof SharedLessonEntrySchema>;

export const SharedLessonsDocumentSchema = z
  .object({
    schema_version: z.literal(1).optional(),
    exam: z.string().trim().min(1),
    shared_lessons: z.array(SharedLessonEntrySchema).min(1),
  })
  .strict()
  .superRefine((val, ctx) => {
    let normalizedTargetExam: ExamCode;
    try {
      normalizedTargetExam = normalizeExamCode(val.exam);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        path: ['exam'],
        message: err instanceof Error ? err.message : `Unknown exam code "${val.exam}"`,
      });
      return;
    }

    const seenLessonIds = new Set<string>();
    const seenTopicOrders = new Set<string>();

    for (let i = 0; i < val.shared_lessons.length; i++) {
      const entry = val.shared_lessons[i];
      if (seenLessonIds.has(entry.lesson_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['shared_lessons', i, 'lesson_id'],
          message: `Duplicate shared lesson_id "${entry.lesson_id}"`,
        });
      }
      seenLessonIds.add(entry.lesson_id);

      try {
        const homeExam = examOfId(entry.lesson_id);
        if (homeExam === normalizedTargetExam) {
          ctx.addIssue({
            code: 'custom',
            path: ['shared_lessons', i, 'lesson_id'],
            message: `Shared Lesson "${entry.lesson_id}" belongs to "${homeExam}", which must differ from target exam "${normalizedTargetExam}"`,
          });
        }
      } catch (err) {
        ctx.addIssue({
          code: 'custom',
          path: ['shared_lessons', i, 'lesson_id'],
          message:
            err instanceof Error
              ? err.message
              : `Invalid lesson_id "${entry.lesson_id}"`,
        });
      }

      const topicOrderKey = `${entry.topic_id}::${entry.display_order}`;
      if (seenTopicOrders.has(topicOrderKey)) {
        ctx.addIssue({
          code: 'custom',
          path: ['shared_lessons', i, 'display_order'],
          message: `Duplicate display_order ${entry.display_order} within topic_id "${entry.topic_id}"`,
        });
      }
      seenTopicOrders.add(topicOrderKey);
    }
  });

export type SharedLessonsDocument = z.infer<typeof SharedLessonsDocumentSchema>;

export const SharedLessonExamAnswerKeySchema = z
  .string()
  .trim()
  .superRefine((key, ctx) => {
    const colonIdx = key.indexOf(':');
    if (colonIdx <= 0 || colonIdx !== key.lastIndexOf(':')) {
      ctx.addIssue({
        code: 'custom',
        message: `Key "${key}" must use format "<lesson_id>:<entry_id>"`,
      });
      return;
    }
    const lessonId = key.slice(0, colonIdx);
    const entryId = key.slice(colonIdx + 1);
    if (!lessonId.trim() || !SHARED_LESSON_ENTRY_ID_RE.test(entryId)) {
      ctx.addIssue({
        code: 'custom',
        message: `Key "${key}" must have non-empty lesson_id and slug entry_id matching ^[a-z0-9][a-z0-9_-]*$`,
      });
    }
  });

export const SharedLessonExamAnswersDocumentSchema = z
  .object({
    schema_version: z.literal(1).optional(),
    checked_date: IsoDateOnlySchema.optional(),
    entry_to_items: z.record(
      SharedLessonExamAnswerKeySchema,
      z
        .array(z.string().trim().min(1))
        .min(1, 'Each entry_to_items value must map to at least one Topic Test item_id')
        .refine(
          (values) => new Set(values).size === values.length,
          'entry_to_items item_id list must be deduplicated'
        )
    ),
  })
  .strict();

export type SharedLessonExamAnswersDocument = z.infer<
  typeof SharedLessonExamAnswersDocumentSchema
>;

/**
 * Copy-aware schema for `checked_facts` on copied Shared Lessons (`home_exam_id IS NOT NULL`).
 * Permits `sources: []` without `official_url` when Home-guide sources/URLs are stripped on copy,
 * keeping those rows valid passage-less facts instead of failing array parsing to `[]`.
 */
export const CopyCheckedFactSchema = z
  .object({
    id: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/, 'id must be lowercase words joined by _ or -'),
    wrong_belief: z.string().trim().min(1),
    fact: z.string().trim().min(1),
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
    steps: z
      .array(z.string().trim().min(1))
      .min(1, 'Leave the field out instead of writing an empty list')
      .refine((values) => new Set(values).size === values.length, 'Names the same entry twice'),
  })
  .strict();

export type CopyCheckedFactDocument = z.infer<typeof CopyCheckedFactSchema>;

// ============================================================================
// Persistence (`course_fit_json`), Reconstruction & Canonical Hashing
// ============================================================================

export const CourseFitJsonSchema = z
  .object({
    skills: z.array(TaskStatementIdSchema).min(1),
    sentences: z.array(SharedLessonSentenceSchema),
    out_of_scope_guardrails: z.array(SharedLessonGuardrailSchema).optional(),
  })
  .strict();

export type CourseFitJson = z.infer<typeof CourseFitJsonSchema>;

export interface NormalizedSharedLessonEntry {
  lesson_id: string;
  topic_id: string;
  display_order: number;
  skills: string[];
  sentences: SharedLessonSentence[];
  out_of_scope_guardrails?: SharedLessonGuardrail[];
}

export function buildCourseFitJson(entry: SharedLessonEntry): CourseFitJson {
  return {
    skills: [...entry.skills],
    sentences: entry.sentences,
    ...(entry.out_of_scope_guardrails && entry.out_of_scope_guardrails.length > 0
      ? { out_of_scope_guardrails: entry.out_of_scope_guardrails }
      : {}),
  };
}

export function normalizeSharedLessonEntry(
  entry: SharedLessonEntry
): NormalizedSharedLessonEntry {
  return {
    lesson_id: entry.lesson_id,
    topic_id: entry.topic_id,
    display_order: entry.display_order,
    skills: [...entry.skills],
    sentences: entry.sentences,
    ...(entry.out_of_scope_guardrails && entry.out_of_scope_guardrails.length > 0
      ? { out_of_scope_guardrails: entry.out_of_scope_guardrails }
      : {}),
  };
}

/**
 * Reconstructs a `NormalizedSharedLessonEntry` from persisted `lessons` row columns
 * (`lesson_id`, `topic_id`, `display_order`, `course_fit_json`) for Gate 2 & manifest hashing.
 */
export function reconstructSharedLessonEntryFromRow(row: {
  lesson_id: string;
  topic_id: string;
  display_order: number;
  course_fit_json: unknown;
}): NormalizedSharedLessonEntry {
  const parsedFit = CourseFitJsonSchema.parse(row.course_fit_json);
  const parsedEntry = SharedLessonEntrySchema.parse({
    lesson_id: row.lesson_id,
    topic_id: row.topic_id,
    display_order: row.display_order,
    skills: parsedFit.skills,
    sentences: parsedFit.sentences,
    ...(parsedFit.out_of_scope_guardrails && parsedFit.out_of_scope_guardrails.length > 0
      ? { out_of_scope_guardrails: parsedFit.out_of_scope_guardrails }
      : {}),
  });
  return normalizeSharedLessonEntry(parsedEntry);
}

/**
 * Canonical SHA-256 hash for a `shared_lesson:<lesson_id>` approval target.
 */
export function computeSharedLessonApprovalSha256(entry: SharedLessonEntry): string {
  return computeCanonicalSha256(normalizeSharedLessonEntry(entry));
}

/**
 * Canonicalizes a `shared_lesson_exam_answers` ID-only map (sorted keys, sorted unique item IDs)
 * for deterministic `manifest_hash` inclusion and `content_releases.manifest_json` `qa_metadata` persistence.
 * Contains strictly IDs — zero public prose or private question text.
 */
export function normalizeSharedLessonExamAnswersMap(
  entryToItems: Readonly<Record<string, readonly string[]>>
): Record<string, string[]> {
  const sortedKeys = Object.keys(entryToItems).sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  const out: Record<string, string[]> = {};
  for (const key of sortedKeys) {
    out[key] = [...new Set(entryToItems[key])].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
  }
  return out;
}

// ============================================================================
// Applying `sentences` with Exact Span Tracking
// ============================================================================

export interface TextSpan {
  /** Inclusive start offset in the post-replacement string. */
  start: number;
  /** Exclusive end offset in the post-replacement string. */
  end: number;
}

export interface AppliedFieldResult {
  text: string;
  /** Exact spans retained verbatim via `stays: true` (exempt from generic & Home-exam checks). */
  staysSpans: TextSpan[];
  /** Exact spans inserted via `this_exam_says` / replacement `wrong_belief` (exempt from generic checks only). */
  replacementSpans: TextSpan[];
}

export interface AppliedBeatFieldSpans {
  beatId: string;
  explain: AppliedFieldResult;
  starters: AppliedFieldResult[];
  targetConcept: AppliedFieldResult;
  checkGoal: AppliedFieldResult;
  examTraps: AppliedFieldResult[];
}

export interface AppliedFactResult {
  fact: CopyCheckedFactDocument;
  wrongBelief: AppliedFieldResult;
  factText: AppliedFieldResult;
}

export interface AppliedSharedLessonResult {
  lesson: LessonDocument;
  retainedFacts: AppliedFactResult[];
  leftOutFactIds: string[];
  beatSpans: AppliedBeatFieldSpans[];
  errors: string[];
  warnings: string[];
}

export interface ApplySentencesOptions {
  /** `'strict'` collects validation errors for publish/validate; `'runtime'` falls back to Home text with warnings. */
  mode?: 'strict' | 'runtime';
  onWarning?: (message: string) => void;
}

interface IndexedStringMatch {
  entry: SharedLessonStepSentence;
  start: number;
  end: number;
}

function findUniqueSubstringSpan(
  haystack: string,
  needle: string
): { ok: true; start: number; end: number } | { ok: false; count: 0 | 2 } {
  const first = haystack.indexOf(needle);
  if (first === -1) {
    return { ok: false, count: 0 };
  }
  const second = haystack.indexOf(needle, first + 1);
  if (second !== -1) {
    return { ok: false, count: 2 };
  }
  return { ok: true, start: first, end: first + needle.length };
}

interface OutputPiece {
  text: string;
  kind: 'original' | 'stays' | 'replacement';
}

function applyStepMatchesToSingleString(
  original: string,
  matches: ReadonlyArray<IndexedStringMatch>
): AppliedFieldResult {
  if (matches.length === 0) {
    return { text: original, staysSpans: [], replacementSpans: [] };
  }

  const sorted = [...matches].sort((a, b) => a.start - b.start);
  const pieces: OutputPiece[] = [];
  let cursor = 0;

  for (let i = 0; i < sorted.length; i++) {
    const m = sorted[i];
    const nextMatchStart = i + 1 < sorted.length ? sorted[i + 1].start : original.length;
    if (m.start > cursor) {
      pieces.push({ text: original.slice(cursor, m.start), kind: 'original' });
    }
    if (m.entry.stays === true) {
      pieces.push({ text: m.entry.home_says, kind: 'stays' });
    } else if (m.entry.this_exam_says !== undefined) {
      pieces.push({ text: m.entry.this_exam_says, kind: 'replacement' });
    } else if (m.entry.leave_out === true) {
      // Collapse adjacent whitespace across the removal boundary without eating into the next match.
      const prev = pieces.length > 0 ? pieces[pieces.length - 1] : null;
      const nextRaw = original.slice(m.end, nextMatchStart);
      const nextPeek = original.slice(m.end);
      const prevEndsHorizontalWs = prev !== null && /[ \t]+$/.test(prev.text);
      const nextWsLen = nextRaw.match(/^[ \t]+/)?.[0].length ?? 0;
      const nextStartsHorizontalWs = nextWsLen > 0;
      const prevEmptyOrNewline =
        prev === null || prev.text.length === 0 || /\n$/.test(prev.text);
      const nextEmptyOrNewlineOrPunct =
        nextPeek.length === 0 || /^[\n.,;:!?)}\]]/.test(nextPeek);

      if (prevEndsHorizontalWs && nextStartsHorizontalWs && prev && prev.kind === 'original') {
        prev.text = prev.text.replace(/[ \t]+$/, ' ');
        cursor = m.end + nextWsLen;
        continue;
      }
      if (prevEmptyOrNewline && nextStartsHorizontalWs) {
        cursor = m.end + nextWsLen;
        continue;
      }
      if (nextEmptyOrNewlineOrPunct && prevEndsHorizontalWs && prev && prev.kind === 'original') {
        prev.text = prev.text.replace(/[ \t]+$/, '');
        cursor = m.end;
        continue;
      }
    }
    cursor = m.end;
  }

  if (cursor < original.length) {
    pieces.push({ text: original.slice(cursor), kind: 'original' });
  }

  // Only trim outer whitespace / collapse 3+ newlines if a `leave_out` occurred.
  const hadLeaveOut = sorted.some((m) => m.entry.leave_out === true);
  if (hadLeaveOut) {
    // Trim leading whitespace on first non-empty original piece
    for (const p of pieces) {
      if (p.text.length === 0) continue;
      if (p.kind === 'original') {
        p.text = p.text.replace(/^[ \t]+/, '').replace(/^\n+/, '');
      }
      break;
    }
    // Trim trailing whitespace on last non-empty original piece
    for (let i = pieces.length - 1; i >= 0; i--) {
      if (pieces[i].text.length === 0) continue;
      if (pieces[i].kind === 'original') {
        pieces[i].text = pieces[i].text.replace(/[ \t]+$/, '').replace(/\n+$/, '');
      }
      break;
    }
    // Collapse 3+ consecutive newlines inside original pieces
    for (const p of pieces) {
      if (p.kind === 'original') {
        p.text = p.text.replace(/\n{3,}/g, '\n\n');
      }
    }
  }

  let out = '';
  const staysSpans: TextSpan[] = [];
  const replacementSpans: TextSpan[] = [];

  for (const p of pieces) {
    if (p.text.length === 0) continue;
    const start = out.length;
    out += p.text;
    const end = out.length;
    if (p.kind === 'stays') {
      staysSpans.push({ start, end });
    } else if (p.kind === 'replacement') {
      replacementSpans.push({ start, end });
    }
  }

  return { text: out, staysSpans, replacementSpans };
}

function checkOverlappingMatches(
  matches: ReadonlyArray<IndexedStringMatch>,
  label: string,
  errors: string[]
): boolean {
  const sorted = [...matches].sort((a, b) => a.start - b.start);
  let hasOverlap = false;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.start < prev.end) {
      hasOverlap = true;
      errors.push(
        `Overlapping home_says matches in ${label}: "${prev.entry.home_says}" and "${curr.entry.home_says}"`
      );
    }
  }
  return hasOverlap;
}

/**
 * Applies `sentences` (both `step` and `fact` items) to a Home Lesson without mutating the input.
 *
 * - In `'strict'` mode (publish/validate), every mismatch, ambiguity, empty post-`leave_out` field,
 *   or unknown `step`/`fact` is recorded in `errors`.
 * - In `'runtime'` mode (pinned release fallback), absent steps/facts or unmatched `home_says`
 *   emit warnings and retain the Home text safely.
 */
export function applySharedLessonSentences(
  homeLesson: LessonDocument,
  sentences: ReadonlyArray<SharedLessonSentence>,
  options: ApplySentencesOptions = {}
): AppliedSharedLessonResult {
  const mode = options.mode ?? 'strict';
  const errors: string[] = [];
  const warnings: string[] = [];

  const reportIssue = (message: string) => {
    if (mode === 'runtime') {
      warnings.push(message);
      options.onWarning?.(message);
    } else {
      errors.push(message);
    }
  };

  const stepEntriesByBeat = new Map<string, SharedLessonStepSentence[]>();
  const factEntryById = new Map<string, SharedLessonFactSentence>();

  const beatIdSet = new Set(homeLesson.teaching_beats.map((b) => b.beat_id));
  const homeFacts = homeLesson.checked_facts ?? [];
  const factIdSet = new Set(homeFacts.map((f) => f.id));

  for (const sentence of sentences) {
    if (isSharedLessonStepSentence(sentence)) {
      if (sentence.field === 'starters' && sentence.leave_out === true) {
        reportIssue(
          `Lesson "${homeLesson.lesson_id}" step "${sentence.step}": "leave_out: true" is forbidden on "starters"`
        );
        continue;
      }
      if (!beatIdSet.has(sentence.step)) {
        reportIssue(
          `Lesson "${homeLesson.lesson_id}": sentences entry references unknown step "${sentence.step}"`
        );
        continue;
      }
      const list = stepEntriesByBeat.get(sentence.step) ?? [];
      list.push(sentence);
      stepEntriesByBeat.set(sentence.step, list);
    } else {
      if (!factIdSet.has(sentence.fact)) {
        reportIssue(
          `Lesson "${homeLesson.lesson_id}": sentences entry references unknown checked_facts id "${sentence.fact}"`
        );
        continue;
      }
      if (factEntryById.has(sentence.fact)) {
        reportIssue(
          `Lesson "${homeLesson.lesson_id}": duplicate sentences entry for checked_facts id "${sentence.fact}"`
        );
        continue;
      }
      factEntryById.set(sentence.fact, sentence);
    }
  }

  const processSingleField = (
    beatId: string,
    fieldLabel: string,
    original: string,
    entries: ReadonlyArray<SharedLessonStepSentence>,
    allowEmptyResult: boolean
  ): AppliedFieldResult => {
    if (entries.length === 0) {
      return { text: original, staysSpans: [], replacementSpans: [] };
    }
    const matches: IndexedStringMatch[] = [];
    for (const entry of entries) {
      const found = findUniqueSubstringSpan(original, entry.home_says);
      if (!found.ok) {
        reportIssue(
          found.count === 0
            ? `Lesson "${homeLesson.lesson_id}" step "${beatId}" (${fieldLabel}): home_says "${entry.home_says}" not found`
            : `Lesson "${homeLesson.lesson_id}" step "${beatId}" (${fieldLabel}): home_says "${entry.home_says}" matched more than once (must match exactly once)`
        );
        continue;
      }
      matches.push({ entry, start: found.start, end: found.end });
    }
    const overlapErrors: string[] = [];
    const overlapped = checkOverlappingMatches(
      matches,
      `Lesson "${homeLesson.lesson_id}" step "${beatId}" (${fieldLabel})`,
      overlapErrors
    );
    if (overlapped) {
      for (const msg of overlapErrors) reportIssue(msg);
      return { text: original, staysSpans: [], replacementSpans: [] };
    }
    const applied = applyStepMatchesToSingleString(original, matches);
    if (!allowEmptyResult && applied.text.trim().length === 0) {
      reportIssue(
        `Lesson "${homeLesson.lesson_id}" step "${beatId}" (${fieldLabel}): field became empty after applying leave_out`
      );
      return { text: original, staysSpans: [], replacementSpans: [] };
    }
    return applied;
  };

  const processArrayField = (
    beatId: string,
    fieldLabel: 'starters' | 'exam_traps',
    items: readonly string[],
    entries: ReadonlyArray<SharedLessonStepSentence>,
    dropEmptiedItems: boolean
  ): AppliedFieldResult[] => {
    if (entries.length === 0) {
      return items.map((text) => ({ text, staysSpans: [], replacementSpans: [] }));
    }
    const matchesByItemIndex = new Map<number, IndexedStringMatch[]>();

    for (const entry of entries) {
      const hits: Array<{ itemIndex: number; start: number; end: number }> = [];
      let multiInOneItem = false;
      for (let i = 0; i < items.length; i++) {
        const first = items[i].indexOf(entry.home_says);
        if (first === -1) continue;
        if (items[i].indexOf(entry.home_says, first + 1) !== -1) {
          multiInOneItem = true;
          break;
        }
        hits.push({ itemIndex: i, start: first, end: first + entry.home_says.length });
      }
      if (multiInOneItem || hits.length > 1) {
        reportIssue(
          `Lesson "${homeLesson.lesson_id}" step "${beatId}" (${fieldLabel}): home_says "${entry.home_says}" matched more than once across ${fieldLabel} items (must match exactly once)`
        );
        continue;
      }
      if (hits.length === 0) {
        reportIssue(
          `Lesson "${homeLesson.lesson_id}" step "${beatId}" (${fieldLabel}): home_says "${entry.home_says}" not found in ${fieldLabel}`
        );
        continue;
      }
      const hit = hits[0];
      const bucket = matchesByItemIndex.get(hit.itemIndex) ?? [];
      bucket.push({ entry, start: hit.start, end: hit.end });
      matchesByItemIndex.set(hit.itemIndex, bucket);
    }

    const results: AppliedFieldResult[] = [];
    for (let i = 0; i < items.length; i++) {
      const itemMatches = matchesByItemIndex.get(i) ?? [];
      if (itemMatches.length === 0) {
        results.push({ text: items[i], staysSpans: [], replacementSpans: [] });
        continue;
      }
      const overlapErrors: string[] = [];
      const overlapped = checkOverlappingMatches(
        itemMatches,
        `Lesson "${homeLesson.lesson_id}" step "${beatId}" (${fieldLabel}[${i}])`,
        overlapErrors
      );
      if (overlapped) {
        for (const msg of overlapErrors) reportIssue(msg);
        results.push({ text: items[i], staysSpans: [], replacementSpans: [] });
        continue;
      }
      const applied = applyStepMatchesToSingleString(items[i], itemMatches);
      if (applied.text.trim().length === 0) {
        if (dropEmptiedItems) {
          continue;
        }
        reportIssue(
          `Lesson "${homeLesson.lesson_id}" step "${beatId}" (${fieldLabel}[${i}]): item became empty`
        );
        results.push({ text: items[i], staysSpans: [], replacementSpans: [] });
        continue;
      }
      results.push(applied);
    }

    return results;
  };

  const beatSpans: AppliedBeatFieldSpans[] = [];
  const nextBeats: LessonDocument['teaching_beats'] = homeLesson.teaching_beats.map((beat) => {
    const beatEntries = stepEntriesByBeat.get(beat.beat_id) ?? [];
    const explainEntries = beatEntries.filter((e) => e.field === undefined);
    const starterEntries = beatEntries.filter((e) => e.field === 'starters');
    const targetConceptEntries = beatEntries.filter((e) => e.field === 'target_concept');
    const checkGoalEntries = beatEntries.filter((e) => e.field === 'check_goal');
    const examTrapEntries = beatEntries.filter((e) => e.field === 'exam_traps');

    const explain = processSingleField(
      beat.beat_id,
      'learner.explain',
      beat.learner.explain,
      explainEntries,
      false
    );
    const starters = processArrayField(
      beat.beat_id,
      'starters',
      beat.learner.starters,
      starterEntries,
      false
    );
    const targetConcept = processSingleField(
      beat.beat_id,
      'target_concept',
      beat.target_concept,
      targetConceptEntries,
      false
    );
    const checkGoal = processSingleField(
      beat.beat_id,
      'check_goal',
      beat.check_goal,
      checkGoalEntries,
      false
    );
    const examTraps = processArrayField(
      beat.beat_id,
      'exam_traps',
      beat.exam_traps,
      examTrapEntries,
      true
    );

    beatSpans.push({
      beatId: beat.beat_id,
      explain,
      starters,
      targetConcept,
      checkGoal,
      examTraps,
    });

    return {
      ...beat,
      target_concept: targetConcept.text,
      check_goal: checkGoal.text,
      exam_traps: examTraps.map((t) => t.text),
      learner: {
        ...beat.learner,
        explain: explain.text,
        starters: starters.map((s) => s.text),
      },
    };
  });

  const retainedFacts: AppliedFactResult[] = [];
  const leftOutFactIds: string[] = [];

  for (const fact of homeFacts) {
    const entry = factEntryById.get(fact.id);
    if (!entry) {
      retainedFacts.push({
        fact: { ...fact, sources: [...fact.sources], steps: [...fact.steps] },
        wrongBelief: { text: fact.wrong_belief, staysSpans: [], replacementSpans: [] },
        factText: { text: fact.fact, staysSpans: [], replacementSpans: [] },
      });
      continue;
    }

    if (entry.leave_out === true) {
      leftOutFactIds.push(fact.id);
      continue;
    }

    if (entry.stays === true) {
      retainedFacts.push({
        fact: { ...fact, sources: [...fact.sources], steps: [...fact.steps] },
        wrongBelief: {
          text: fact.wrong_belief,
          staysSpans: [{ start: 0, end: fact.wrong_belief.length }],
          replacementSpans: [],
        },
        factText: {
          text: fact.fact,
          staysSpans: [{ start: 0, end: fact.fact.length }],
          replacementSpans: [],
        },
      });
      continue;
    }

    const nextWrongBelief = entry.wrong_belief ?? fact.wrong_belief;
    const nextFactText = entry.this_exam_says ?? fact.fact;
    retainedFacts.push({
      fact: {
        ...fact,
        wrong_belief: nextWrongBelief,
        fact: nextFactText,
        sources: [...fact.sources],
        steps: [...fact.steps],
      },
      wrongBelief: {
        text: nextWrongBelief,
        staysSpans: [],
        replacementSpans:
          entry.wrong_belief !== undefined
            ? [{ start: 0, end: nextWrongBelief.length }]
            : [],
      },
      factText: {
        text: nextFactText,
        staysSpans: [],
        replacementSpans:
          entry.this_exam_says !== undefined
            ? [{ start: 0, end: nextFactText.length }]
            : [],
      },
    });
  }

  const nextLesson: LessonDocument = {
    ...homeLesson,
    teaching_beats: nextBeats,
    ...(homeLesson.checked_facts !== undefined
      ? {
          checked_facts: retainedFacts.map((r) => r.fact as CheckedFactDocument),
        }
      : {}),
  };

  return {
    lesson: nextLesson,
    retainedFacts,
    leftOutFactIds,
    beatSpans,
    errors,
    warnings,
  };
}

/**
 * Runtime convenience helper for applying `sentences` to `TeachingBeatDTO`-like beat structures
 * (Lesson sessions & daily recall) with pinned-release fallback warnings.
 */
export function applySentencesToRuntimeBeats<
  TBeat extends {
    beatId: string;
    targetConcept: string;
    checkGoal: string;
    examTraps: string[];
    learner?: {
      title: string;
      explain: string;
      tryIt: string;
      opener: string;
      starters: string[];
    };
  },
>(
  lessonId: string,
  beats: ReadonlyArray<TBeat>,
  sentences: ReadonlyArray<SharedLessonSentence>,
  options: { onWarning?: (message: string) => void } = {}
): { beats: TBeat[]; warnings: string[] } {
  const stepSentences = sentences.filter(isSharedLessonStepSentence);
  if (stepSentences.length === 0) {
    return { beats: [...beats], warnings: [] };
  }

  const syntheticLesson = {
    lesson_id: lessonId,
    teaching_beats: beats.map((b) => ({
      beat_id: b.beatId,
      title: b.beatId,
      target_concept: b.targetConcept,
      check_goal: b.checkGoal,
      exam_traps: [...b.examTraps],
      asset_ids: ['_placeholder'],
      learner: {
        title: b.learner?.title ?? b.beatId,
        explain: b.learner?.explain ?? '',
        try_it: b.learner?.tryIt ?? '',
        opener: b.learner?.opener ?? '',
        starters: b.learner?.starters ? [...b.learner.starters] : [],
      },
    })),
  } as unknown as LessonDocument;

  const applied = applySharedLessonSentences(syntheticLesson, stepSentences, {
    mode: 'runtime',
    onWarning: options.onWarning,
  });

  const updatedBeats = beats.map((beat, i) => {
    const next = applied.lesson.teaching_beats[i];
    return {
      ...beat,
      targetConcept: next.target_concept,
      checkGoal: next.check_goal,
      examTraps: next.exam_traps,
      ...(beat.learner
        ? {
            learner: {
              ...beat.learner,
              explain: next.learner.explain,
              starters: next.learner.starters,
            },
          }
        : {}),
    };
  });

  return { beats: updatedBeats, warnings: applied.warnings };
}

/**
 * Runtime convenience helper for applying `fact` entries from `sentences` to `checked_facts` rows
 * (for `loadLessonFacts` and `getRecallQuestionContextForTutor`) with pinned-release fallback warnings.
 */
export function applySentencesToRuntimeFacts<
  TFact extends { id: string; wrongBelief: string; fact: string },
>(
  lessonId: string,
  facts: ReadonlyArray<TFact>,
  sentences: ReadonlyArray<SharedLessonSentence>,
  options: { onWarning?: (message: string) => void } = {}
): { facts: TFact[]; leftOutFactIds: string[]; warnings: string[] } {
  const factSentences = sentences.filter(isSharedLessonFactSentence);
  if (factSentences.length === 0) {
    return { facts: [...facts], leftOutFactIds: [], warnings: [] };
  }

  const warnings: string[] = [];
  const factById = new Map(facts.map((f) => [f.id, f]));
  const entryById = new Map<string, SharedLessonFactSentence>();

  for (const entry of factSentences) {
    if (!factById.has(entry.fact)) {
      const msg = `Lesson "${lessonId}": shared-lessons fact "${entry.fact}" absent from pinned release; keeping Home facts`;
      warnings.push(msg);
      options.onWarning?.(msg);
      continue;
    }
    entryById.set(entry.fact, entry);
  }

  const nextFacts: TFact[] = [];
  const leftOutFactIds: string[] = [];
  for (const fact of facts) {
    const entry = entryById.get(fact.id);
    if (!entry) {
      nextFacts.push(fact);
      continue;
    }
    if (entry.leave_out === true) {
      leftOutFactIds.push(fact.id);
      continue;
    }
    if (entry.stays === true) {
      nextFacts.push(fact);
      continue;
    }
    nextFacts.push({
      ...fact,
      wrongBelief: entry.wrong_belief ?? fact.wrongBelief,
      fact: entry.this_exam_says ?? fact.fact,
    });
  }

  return { facts: nextFacts, leftOutFactIds, warnings };
}

// ============================================================================
// Exam-Mention Scanner with Exact-Span Suppression
// ============================================================================

export type ExamMentionCategory = 'generic_exam_mention' | 'home_exam_token';

export interface ExamMentionPatternSpec {
  readonly id: string;
  readonly category: ExamMentionCategory;
  readonly source: string;
  readonly flags: string;
}

export const GENERIC_EXAM_MENTION_PATTERNS: readonly ExamMentionPatternSpec[] = [
  { id: 'generic_the_exam', category: 'generic_exam_mention', source: '\\bthe exam\\b', flags: 'gi' },
  { id: 'generic_exam_guide', category: 'generic_exam_mention', source: '\\bexam guide\\b', flags: 'gi' },
  { id: 'generic_on_the_exam', category: 'generic_exam_mention', source: '\\bon the exam\\b', flags: 'gi' },
  { id: 'generic_exam_says', category: 'generic_exam_mention', source: '\\bexam says\\b', flags: 'gi' },
  { id: 'generic_exam_calls', category: 'generic_exam_mention', source: '\\bexam calls\\b', flags: 'gi' },
  { id: 'generic_exam_expects', category: 'generic_exam_mention', source: '\\bexam expects\\b', flags: 'gi' },
  { id: 'generic_exam_tests', category: 'generic_exam_mention', source: '\\bexam tests?\\b', flags: 'gi' },
  { id: 'generic_exam_only', category: 'generic_exam_mention', source: '\\bexam-only\\b', flags: 'gi' },
] as const;

export const HOME_EXAM_TOKEN_PATTERNS: readonly ExamMentionPatternSpec[] = [
  { id: 'home_cca_f', category: 'home_exam_token', source: '\\bCCA-?F\\b', flags: 'gi' },
  { id: 'home_ccar_f', category: 'home_exam_token', source: '\\bCCAR-?F\\b', flags: 'gi' },
  { id: 'home_task_statement', category: 'home_exam_token', source: '\\bTask Statements?\\b', flags: 'gi' },
  { id: 'home_exam_objective', category: 'home_exam_token', source: '\\bExam objectives?\\b', flags: 'gi' },
  { id: 'home_v1_2', category: 'home_exam_token', source: '\\bv1\\.2\\b', flags: 'gi' },
  { id: 'home_section_17', category: 'home_exam_token', source: '\\bSection 17\\b', flags: 'gi' },
  { id: 'home_sec_symbol_17', category: 'home_exam_token', source: '§17', flags: 'gi' },
] as const;

export interface ExamMentionViolation {
  lessonId: string;
  target: string;
  category: ExamMentionCategory;
  patternId: string;
  matchedText: string;
  rawStart: number;
  rawEnd: number;
}

/**
 * Strips inline markdown emphasis characters (`*`, `_`, `` ` ``) while preserving an exact
 * character-by-character index map back to `rawText` so span suppression stays character-exact.
 */
function stripInlineEmphasisWithIndexMap(rawText: string): {
  cleaned: string;
  indexMap: number[];
} {
  let cleaned = '';
  const indexMap: number[] = [];
  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (ch === '*' || ch === '_' || ch === '`') {
      continue;
    }
    cleaned += ch;
    indexMap.push(i);
  }
  return { cleaned, indexMap };
}

function isCleanRangeCoveredByRawSpans(
  cleanStart: number,
  cleanEnd: number,
  indexMap: readonly number[],
  exemptRawSpans: readonly TextSpan[]
): boolean {
  if (exemptRawSpans.length === 0 || cleanStart >= cleanEnd) return false;
  for (let ci = cleanStart; ci < cleanEnd; ci++) {
    const rawIdx = indexMap[ci];
    const covered = exemptRawSpans.some(
      (span) => rawIdx >= span.start && rawIdx < span.end
    );
    if (!covered) {
      return false;
    }
  }
  return true;
}

/**
 * Scans a single post-replacement field for unaddressed generic exam mentions and Home-exam tokens:
 * - Generic exam mentions are checked everywhere outside `staysSpans` AND `replacementSpans`.
 * - Home-exam tokens are checked everywhere outside `staysSpans` (including inside `replacementSpans`).
 */
export function scanFieldForExamMentions(params: {
  lessonId: string;
  target: string;
  field: AppliedFieldResult;
}): ExamMentionViolation[] {
  const { lessonId, target, field } = params;
  if (!field.text || !field.text.trim()) return [];

  const { cleaned, indexMap } = stripInlineEmphasisWithIndexMap(field.text);
  if (!cleaned) return [];

  const genericExempt = [...field.staysSpans, ...field.replacementSpans];
  const homeExempt = field.staysSpans;

  const violations: ExamMentionViolation[] = [];
  const seenSpanKeys = new Set<string>();

  const runSpecs = (
    specs: readonly ExamMentionPatternSpec[],
    exemptSpans: readonly TextSpan[]
  ) => {
    for (const spec of specs) {
      const re = new RegExp(spec.source, spec.flags);
      let match: RegExpExecArray | null;
      while ((match = re.exec(cleaned)) !== null) {
        const cleanStart = match.index;
        const cleanEnd = cleanStart + match[0].length;
        if (cleanEnd <= cleanStart) {
          re.lastIndex += 1;
          continue;
        }
        if (isCleanRangeCoveredByRawSpans(cleanStart, cleanEnd, indexMap, exemptSpans)) {
          continue;
        }
        const rawStart = indexMap[cleanStart];
        const rawEnd = indexMap[cleanEnd - 1] + 1;
        const dedupKey = `${spec.category}:${rawStart}:${rawEnd}`;
        if (seenSpanKeys.has(dedupKey)) continue;
        seenSpanKeys.add(dedupKey);

        violations.push({
          lessonId,
          target,
          category: spec.category,
          patternId: spec.id,
          matchedText: match[0],
          rawStart,
          rawEnd,
        });
      }
    }
  };

  runSpecs(GENERIC_EXAM_MENTION_PATTERNS, genericExempt);
  runSpecs(HOME_EXAM_TOKEN_PATTERNS, homeExempt);

  return violations;
}

/**
 * Scans every required post-replacement target of a copied Shared Lesson:
 * `learner.explain`, `learner.starters`, `target_concept`, `check_goal`, `exam_traps`,
 * and both `wrong_belief` and `fact` of every retained `checked_facts` row.
 *
 * Explicitly excludes copied Lessons' Home `lesson.summary` and lab `tutor_notes`.
 */
export function scanCopiedLessonExamMentions(
  applied: AppliedSharedLessonResult
): ExamMentionViolation[] {
  const lessonId = applied.lesson.lesson_id;
  const violations: ExamMentionViolation[] = [];

  for (const beat of applied.beatSpans) {
    violations.push(
      ...scanFieldForExamMentions({
        lessonId,
        target: `step:${beat.beatId}:learner.explain`,
        field: beat.explain,
      })
    );
    for (let i = 0; i < beat.starters.length; i++) {
      violations.push(
        ...scanFieldForExamMentions({
          lessonId,
          target: `step:${beat.beatId}:starters[${i}]`,
          field: beat.starters[i],
        })
      );
    }
    violations.push(
      ...scanFieldForExamMentions({
        lessonId,
        target: `step:${beat.beatId}:target_concept`,
        field: beat.targetConcept,
      })
    );
    violations.push(
      ...scanFieldForExamMentions({
        lessonId,
        target: `step:${beat.beatId}:check_goal`,
        field: beat.checkGoal,
      })
    );
    for (let i = 0; i < beat.examTraps.length; i++) {
      violations.push(
        ...scanFieldForExamMentions({
          lessonId,
          target: `step:${beat.beatId}:exam_traps[${i}]`,
          field: beat.examTraps[i],
        })
      );
    }
  }

  for (const retained of applied.retainedFacts) {
    violations.push(
      ...scanFieldForExamMentions({
        lessonId,
        target: `fact:${retained.fact.id}:wrong_belief`,
        field: retained.wrongBelief,
      })
    );
    violations.push(
      ...scanFieldForExamMentions({
        lessonId,
        target: `fact:${retained.fact.id}:fact`,
        field: retained.factText,
      })
    );
  }

  return violations;
}

// ============================================================================
// Private `shared-lesson-exam-answers` Coverage Validation
// ============================================================================

export interface ExamAnswerCoverageIssue {
  code:
    | 'SHARED_LESSON_EXAM_ANSWER_UNKNOWN_KEY'
    | 'SHARED_LESSON_EXAM_ANSWER_INVALID_ITEM'
    | 'SHARED_LESSON_EXAM_ANSWER_UNCOVERED';
  severity: 'blocker' | 'warning';
  lessonId: string;
  entryKey: string;
  message: string;
}

/**
 * Lists all `<lesson_id>:<entry_id>` keys marked `exam_answer: true` across `shared_lessons`.
 */
export function listExamAnswerEntryKeys(
  sharedLessons: ReadonlyArray<SharedLessonEntry>
): Array<{ lessonId: string; entryId: string; entryKey: string }> {
  const out: Array<{ lessonId: string; entryId: string; entryKey: string }> = [];
  for (const entry of sharedLessons) {
    for (const sentence of entry.sentences) {
      if (sentence.exam_answer !== true) continue;
      const entryId = getEffectiveSentenceEntryId(sentence);
      if (!entryId) continue;
      out.push({
        lessonId: entry.lesson_id,
        entryId,
        entryKey: `${entry.lesson_id}:${entryId}`,
      });
    }
  }
  return out;
}

/**
 * Validates `entry_to_items` coverage against declared `exam_answer: true` entries and the release's
 * active Topic Test item IDs (works identically from YAML or DB-only `qa_metadata`).
 *
 * - Unknown keys and non-active / non-Topic-Test item IDs ALWAYS produce `'blocker'`.
 * - Uncovered `exam_answer: true` entries produce `'warning'` under `hidden_course` and
 *   `'blocker'` under `full_course` / `open-course`.
 */
export function validateSharedLessonExamAnswerCoverage(params: {
  sharedLessons: ReadonlyArray<SharedLessonEntry>;
  entryToItems?: Readonly<Record<string, readonly string[]>> | null;
  activeTopicTestItemIds: ReadonlySet<string>;
  uncoveredSeverity: 'warning' | 'blocker';
}): ExamAnswerCoverageIssue[] {
  const issues: ExamAnswerCoverageIssue[] = [];
  const requiredEntries = listExamAnswerEntryKeys(params.sharedLessons);
  const requiredKeyMap = new Map(requiredEntries.map((e) => [e.entryKey, e]));
  const entryToItems = params.entryToItems ?? {};

  // 1. Every key in entry_to_items must match an exam_answer: true entry; every item_id must be an active Topic Test item
  for (const [key, itemIds] of Object.entries(entryToItems)) {
    const colonIdx = key.indexOf(':');
    const keyLessonId = colonIdx > 0 ? key.slice(0, colonIdx) : key;
    const req = requiredKeyMap.get(key);
    if (!req) {
      issues.push({
        code: 'SHARED_LESSON_EXAM_ANSWER_UNKNOWN_KEY',
        severity: 'blocker',
        lessonId: keyLessonId,
        entryKey: key,
        message: `shared_lesson_exam_answers key "${key}" does not match any exam_answer: true entry in shared_lessons`,
      });
      continue;
    }
    for (const itemId of itemIds) {
      if (!params.activeTopicTestItemIds.has(itemId)) {
        issues.push({
          code: 'SHARED_LESSON_EXAM_ANSWER_INVALID_ITEM',
          severity: 'blocker',
          lessonId: req.lessonId,
          entryKey: key,
          message: `shared_lesson_exam_answers key "${key}" maps to "${itemId}", which is not an active Topic Test item in this release`,
        });
      }
    }
  }

  // 2. Every exam_answer: true entry must map to >= 1 active Topic Test item
  for (const req of requiredEntries) {
    const mapped = entryToItems[req.entryKey] ?? [];
    const validMapped = mapped.filter((id) => params.activeTopicTestItemIds.has(id));
    if (validMapped.length === 0) {
      issues.push({
        code: 'SHARED_LESSON_EXAM_ANSWER_UNCOVERED',
        severity: params.uncoveredSeverity,
        lessonId: req.lessonId,
        entryKey: req.entryKey,
        message: `Shared Lesson exam_answer entry "${req.entryKey}" has no covering active Topic Test item in shared_lesson_exam_answers`,
      });
    }
  }

  return issues;
}

// ============================================================================
// Home-Guide Stripping Helpers for Copied Lessons
// ============================================================================

function normalizeUrlBase(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const hashIdx = trimmed.indexOf('#');
  const base = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  return base.replace(/\/+$/, '').toLowerCase();
}

export function isGuideSectionKey(sectionKey: string, guideDocSlug: string): boolean {
  const trimmed = sectionKey.trim();
  return trimmed === guideDocSlug || trimmed.startsWith(`${guideDocSlug}#`);
}

export function isGuideOfficialUrl(
  url: string,
  guideUrl?: string | null
): boolean {
  if (!guideUrl) return false;
  return normalizeUrlBase(url) === normalizeUrlBase(guideUrl);
}

/**
 * Strips Home-guide `sources` entries and Home-guide `official_url` from a copied Lesson's
 * `checked_facts` without mutating the input array. Returns copy-aware facts where passage-less
 * facts (`sources: []`, `official_url: undefined`) remain valid.
 */
export function stripHomeGuideFromCheckedFacts(
  facts: ReadonlyArray<CopyCheckedFactDocument>,
  options: {
    homeGuideDocSlug: string;
    homeGuideUrl?: string | null;
  }
): CopyCheckedFactDocument[] {
  return facts.map((fact) => {
    const filteredSources = fact.sources.filter(
      (src) => !isGuideSectionKey(src, options.homeGuideDocSlug)
    );
    const shouldStripUrl =
      typeof fact.official_url === 'string' &&
      isGuideOfficialUrl(fact.official_url, options.homeGuideUrl);
    const next: CopyCheckedFactDocument = {
      id: fact.id,
      wrong_belief: fact.wrong_belief,
      fact: fact.fact,
      sources: filteredSources,
      steps: [...fact.steps],
      ...(!shouldStripUrl && fact.official_url !== undefined
        ? { official_url: fact.official_url }
        : {}),
    };
    return next;
  });
}

// ============================================================================
// Disk-Based Home Sibling Scanner (Zero Extra DB Queries)
// ============================================================================

export interface HomeSiblingWarning {
  code:
    | 'SHARED_LESSON_DEPENDENT_EDITED'
    | 'SHARED_LESSON_HOME_MISSING'
    | 'SHARED_LESSON_BROKEN_REPLACEMENT'
    | 'SHARED_LESSON_UNADDRESSED_MENTION'
    | 'SHARED_LESSON_SIBLING_INVALID';
  siblingExam: string;
  lessonId?: string;
  message: string;
}

export interface ScanDependentSharedLessonsOptions {
  homeExamCode: ExamCode;
  homeLessons: ReadonlyArray<LessonDocument>;
  /**
   * Directory holding sibling per-exam course subdirectories (e.g. `content/courses`).
   * All manifest and shared-lessons paths are strictly contained inside each exam folder.
   */
  coursesDir: string;
  /** Optional set of Home Lesson IDs modified in this publish to emit dependent-copy notices. */
  editedLessonIds?: ReadonlySet<string>;
}

export interface ScanDependentSharedLessonsResult {
  scannedExams: string[];
  warnings: HomeSiblingWarning[];
}

async function resolveContainedDiskFile(
  rootDir: string,
  relPath: string
): Promise<string | null> {
  if (relPath.includes('\0') || rootDir.includes('\0')) return null;
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, relPath);
  const lexicalRel = path.relative(resolvedRoot, candidate);
  if (
    lexicalRel === '..' ||
    lexicalRel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(lexicalRel)
  ) {
    return null;
  }
  try {
    const [realRoot, realCandidate] = await Promise.all([
      fs.realpath(resolvedRoot),
      fs.realpath(candidate),
    ]);
    const realRel = path.relative(realRoot, realCandidate);
    if (
      realRel === '..' ||
      realRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(realRel)
    ) {
      return null;
    }
    const stat = await fs.stat(realCandidate);
    return stat.isFile() ? realCandidate : null;
  } catch {
    return null;
  }
}

/**
 * Scans sibling course folders under `coursesDir` on disk for `shared-lessons` YAML files
 * referencing Lessons owned by `homeExamCode`, returning strictly non-blocking warnings for
 * edited Lessons, broken `home_says`/`fact_id` entries, and newly introduced exam mentions.
 * Performs zero database queries.
 */
export async function scanDependentSharedLessonsOnDisk(
  options: ScanDependentSharedLessonsOptions
): Promise<ScanDependentSharedLessonsResult> {
  const warnings: HomeSiblingWarning[] = [];
  const scannedExams: string[] = [];

  let realCoursesDir: string;
  try {
    const stat = await fs.stat(options.coursesDir);
    if (!stat.isDirectory()) {
      return { scannedExams, warnings };
    }
    realCoursesDir = await fs.realpath(options.coursesDir);
  } catch {
    return { scannedExams, warnings };
  }

  const homeLessonById = new Map(
    options.homeLessons.map((lesson) => [lesson.lesson_id, lesson])
  );

  const dirEntries = await fs.readdir(realCoursesDir, { withFileTypes: true });
  const subdirs = dirEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const subdir of subdirs) {
    const examDir = path.join(realCoursesDir, subdir);
    const manifestFile = await resolveContainedDiskFile(examDir, 'release-manifest.yaml');
    if (!manifestFile) continue;

    let manifestObj: Record<string, unknown>;
    try {
      const rawManifest = await fs.readFile(/*turbopackIgnore: true*/ manifestFile, 'utf8');
      const parsed = parseYaml(rawManifest, { uniqueKeys: true });
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      manifestObj = parsed as Record<string, unknown>;
    } catch (err) {
      warnings.push({
        code: 'SHARED_LESSON_SIBLING_INVALID',
        siblingExam: subdir,
        message: `Sibling course "${subdir}" release-manifest.yaml could not be parsed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
      continue;
    }

    const sharedRelPath = manifestObj.shared_lessons;
    if (typeof sharedRelPath !== 'string' || !sharedRelPath.trim()) continue;

    const sharedFile = await resolveContainedDiskFile(examDir, sharedRelPath.trim());
    if (!sharedFile) {
      warnings.push({
        code: 'SHARED_LESSON_SIBLING_INVALID',
        siblingExam: subdir,
        message: `Sibling course "${subdir}" references missing or out-of-bounds shared_lessons file "${sharedRelPath}"`,
      });
      continue;
    }

    let doc: SharedLessonsDocument;
    try {
      const rawShared = await fs.readFile(/*turbopackIgnore: true*/ sharedFile, 'utf8');
      const parsed = parseYaml(rawShared, { uniqueKeys: true });
      doc = SharedLessonsDocumentSchema.parse(parsed);
    } catch (err) {
      warnings.push({
        code: 'SHARED_LESSON_SIBLING_INVALID',
        siblingExam: subdir,
        message: `Sibling course "${subdir}" shared-lessons YAML failed validation: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
      continue;
    }

    const siblingExam = normalizeExamCode(doc.exam);
    if (siblingExam === options.homeExamCode) continue;
    scannedExams.push(siblingExam);

    for (const entry of doc.shared_lessons) {
      let entryHomeExam: ExamCode;
      try {
        entryHomeExam = examOfId(entry.lesson_id);
      } catch {
        continue;
      }
      if (entryHomeExam !== options.homeExamCode) continue;

      const homeLesson = homeLessonById.get(entry.lesson_id);
      if (!homeLesson) {
        warnings.push({
          code: 'SHARED_LESSON_HOME_MISSING',
          siblingExam,
          lessonId: entry.lesson_id,
          message: `Sibling course "${siblingExam}" shares Lesson "${entry.lesson_id}", which is absent from the published "${options.homeExamCode}" release`,
        });
        continue;
      }

      if (options.editedLessonIds?.has(entry.lesson_id)) {
        warnings.push({
          code: 'SHARED_LESSON_DEPENDENT_EDITED',
          siblingExam,
          lessonId: entry.lesson_id,
          message: `Home Lesson "${entry.lesson_id}" was edited and is copied by sibling course "${siblingExam}" (re-publish "${siblingExam}" if replacements or approvals need refresh)`,
        });
      }

      const applied = applySharedLessonSentences(homeLesson, entry.sentences, {
        mode: 'strict',
      });
      for (const errMsg of applied.errors) {
        warnings.push({
          code: 'SHARED_LESSON_BROKEN_REPLACEMENT',
          siblingExam,
          lessonId: entry.lesson_id,
          message: `Sibling course "${siblingExam}" shared-lessons replacement broken: ${errMsg}`,
        });
      }

      if (applied.errors.length === 0) {
        const mentionViolations = scanCopiedLessonExamMentions(applied);
        for (const v of mentionViolations) {
          warnings.push({
            code: 'SHARED_LESSON_UNADDRESSED_MENTION',
            siblingExam,
            lessonId: entry.lesson_id,
            message: `Sibling course "${siblingExam}" Lesson "${entry.lesson_id}" (${v.target}) has unaddressed ${v.category} "${v.matchedText}"`,
          });
        }
      }
    }
  }

  return { scannedExams, warnings };
}

/**
 * Strips `another_way_simulators` entries from copied Shared Lessons when the borrowed simulator
 * archetype does not exist in the borrowing Course's release assets. Shared by both disk loading
 * (`loadContentRelease`) and persisted Postgres readback (`loadPersistedReleaseForGates`).
 */
export function pruneUnavailableSharedSimulators(
  lessons: ReadonlyArray<{
    assets: ReadonlyArray<{ asset: { widget_kind: string; archetype?: string } }>;
    sharedCopy?: {
      effectiveLesson: LessonDocument;
    };
  }>
): void {
  const courseSimulators = new Set<string>(
    lessons.flatMap((bundle) =>
      bundle.assets.flatMap(({ asset }) =>
        asset.widget_kind === 'simulation_lab' && typeof asset.archetype === 'string'
          ? [asset.archetype]
          : []
      )
    )
  );
  for (const { sharedCopy } of lessons) {
    if (!sharedCopy) continue;
    sharedCopy.effectiveLesson.teaching_beats = sharedCopy.effectiveLesson.teaching_beats.map(
      ({ another_way_simulators, ...beat }) => {
        const kept = another_way_simulators?.filter((name) => courseSimulators.has(name)) ?? [];
        return kept.length > 0 ? { ...beat, another_way_simulators: kept } : beat;
      }
    );
  }
}
