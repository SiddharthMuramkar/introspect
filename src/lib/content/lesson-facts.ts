import { z } from 'zod';
import { getDbPool } from '@/lib/db/pool';
import { getDefaultCcarFContract, listRegisteredExamContracts } from './exam-contracts';
import {
  getGuideDifferencesForLesson,
  getPublicLesson,
  type ActiveReleasePairDTO,
  type DbQueryable,
} from './projections';
import { CheckedFactSchema } from './schemas';
import {
  CopyCheckedFactSchema,
  CourseFitJsonSchema,
  applySentencesToRuntimeFacts,
  isGuideOfficialUrl,
  isGuideSectionKey,
} from './shared-lessons';
import { EXAM_GUIDE_DOC_SLUG } from './step-sources';

/** One checked fact of a Lesson (`checked_facts`), for the Tutor only. */
export interface LessonFact {
  id: string;
  wrongBelief: string;
  fact: string;
  /** Section keys of the official collection; empty when no passage in it states the fact. */
  sources: string[];
  officialUrl: string | null;
  /** The Steps where the fact matters. */
  beatIds: string[];
}

/** One Exam Guide vs. Today's Docs difference for a Lesson, for the Tutor only (#187). */
export interface LessonGuideDifference {
  diffId: string;
  situation: string;
  examGuideSays: string;
  todaySays: string;
  beatId: string;
  docUrl: string;
  docSlug: string;
}

const DEDUP_STOPWORDS = new Set([
  'that', 'this', 'with', 'from', 'when', 'only', 'also', 'they', 'them', 'then', 'than',
  'into', 'over', 'more', 'less', 'each', 'both', 'does', 'dont', 'have', 'been', 'will',
  'would', 'could', 'should', 'what', 'where', 'which', 'while', 'their', 'there', 'these',
  'those', 'about', 'after', 'before', 'under', 'make', 'makes', 'made', 'need', 'needs',
  'keep', 'keeps', 'just', 'some', 'many', 'much', 'most', 'very', 'like', 'used', 'uses',
  'using', 'exam', 'guide', 'docs', 'today', 'says', 'tool', 'tools', 'claude', 'code',
  'agent', 'agents', 'file', 'files', 'instead', 'without', 'other', 'same', 'first', 'still',
]);

function normalizeComparableUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx === -1) {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
  const base = trimmed.slice(0, hashIdx).replace(/\/+$/, '').toLowerCase();
  const hash = trimmed.slice(hashIdx).toLowerCase();
  return `${base}${hash}`;
}

function stripUrlAnchor(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const hashIdx = trimmed.indexOf('#');
  const base = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
  return base.replace(/\/+$/, '').toLowerCase();
}

function extractTechnicalIdentifiers(text: string): Set<string> {
  const matches =
    text.match(/(?:~\/|\.)?[a-zA-Z0-9]+(?:[-_./][a-zA-Z0-9]+)+|\/[a-zA-Z][a-zA-Z0-9_-]*/g) ?? [];
  const out = new Set<string>();
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?)'"`]+$/, '').toLowerCase();
    if (cleaned.length >= 3) {
      out.add(cleaned);
    }
  }
  return out;
}

function extractDistinctiveTokens(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
  const out = new Set<string>();
  for (const w of words) {
    if (!DEDUP_STOPWORDS.has(w)) {
      out.add(w);
    }
  }
  return out;
}

/**
 * Removes Lesson guide-difference entries whose exam-guide-vs-today distinction is already
 * covered by one of the Lesson's `#156` `checked_facts` so the Tutor prompt stays lean and
 * never repeats the same note twice.
 */
export function deduplicateLessonGuideDifferences(
  differences: readonly LessonGuideDifference[],
  facts: readonly LessonFact[]
): LessonGuideDifference[] {
  if (differences.length === 0 || facts.length === 0) {
    return [...differences];
  }

  const guideFacts = facts.filter((f) => /exam guide/i.test(f.fact));
  if (guideFacts.length === 0) {
    return [...differences];
  }

  return differences.filter((diff) => {
    const diffNormUrl = normalizeComparableUrl(diff.docUrl);
    const diffBaseUrl = stripUrlAnchor(diff.docUrl);
    const diffText = `${diff.situation} ${diff.examGuideSays} ${diff.todaySays}`;
    const diffIdentifiers = extractTechnicalIdentifiers(diffText);
    const diffTokens = extractDistinctiveTokens(diffText);

    const alreadyCovered = guideFacts.some((fact) => {
      const factNormUrl = fact.officialUrl ? normalizeComparableUrl(fact.officialUrl) : null;
      const factBaseUrl = fact.officialUrl ? stripUrlAnchor(fact.officialUrl) : null;

      // 1. Exact official URL match (including anchor when present)
      if (factNormUrl && factNormUrl === diffNormUrl) {
        return true;
      }

      const sameDocPage =
        (factBaseUrl !== null && factBaseUrl === diffBaseUrl) ||
        fact.sources.some((s) => s === diff.docSlug || s.startsWith(`${diff.docSlug}#`));
      if (!sameDocPage) {
        return false;
      }

      // Same doc page (e.g. claude-code/mcp or claude-code/skills may cover multiple diffs):
      // require subject overlap so distinct entries on the same page are never collapsed.
      const factTextLower = `${fact.fact} ${fact.wrongBelief}`.toLowerCase();
      for (const id of diffIdentifiers) {
        if (factTextLower.includes(id)) {
          return true;
        }
      }

      const factTokens = extractDistinctiveTokens(factTextLower);
      let overlap = 0;
      for (const token of diffTokens) {
        if (factTokens.has(token)) overlap += 1;
      }

      if (fact.beatIds.includes(diff.beatId) && overlap >= 2) {
        return true;
      }
      return overlap >= 3;
    });

    return !alreadyCovered;
  });
}

function resolveHomeGuideInfo(homeExamId: string): {
  docSlug: string;
  url: string | null;
} {
  if (homeExamId === 'ccar-f') {
    const ccarf = getDefaultCcarFContract();
    return { docSlug: ccarf.guide.docSlug, url: ccarf.guide.url };
  }
  const match = listRegisteredExamContracts().find((c) => c.examCode === homeExamId);
  return {
    docSlug: match?.guide.docSlug ?? EXAM_GUIDE_DOC_SLUG,
    url: match?.guide.url ?? null,
  };
}

/**
 * The checked facts of a Lesson, read from the ACTIVE release so that a finished Lesson, which
 * stays on its own release, has them too. None when that release has no facts or no such Lesson.
 *
 * For copied Shared Lessons (`home_exam_id IS NOT NULL`), strips Home-guide `sources` and
 * `official_url`, parses with copy-aware `CopyCheckedFactSchema` (so passage-less facts without
 * `official_url` remain valid), and applies `course_fit_json.sentences` `fact` replacements.
 */
export async function loadLessonFacts(input: {
  activeRelease: ActiveReleasePairDTO | null;
  lessonId: string;
  db?: DbQueryable;
}): Promise<LessonFact[]> {
  if (!input.activeRelease) return [];
  const db = input.db ?? (await getDbPool());
  const lesson = await getPublicLesson(
    db,
    input.lessonId,
    input.activeRelease.contentReleaseId
  );
  if (!lesson) return [];

  if (lesson.homeExamId) {
    const rawFacts = lesson.blueprint.checked_facts;
    if (!Array.isArray(rawFacts)) return [];
    const homeGuide = resolveHomeGuideInfo(lesson.homeExamId);
    const sanitizedRaw = rawFacts.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
      const obj = { ...(entry as Record<string, unknown>) };
      if (Array.isArray(obj.sources)) {
        obj.sources = obj.sources.filter(
          (src) => typeof src === 'string' && !isGuideSectionKey(src, homeGuide.docSlug)
        );
      }
      if (
        typeof obj.official_url === 'string' &&
        isGuideOfficialUrl(obj.official_url, homeGuide.url)
      ) {
        delete obj.official_url;
      }
      return obj;
    });
    const parsed = z.array(CopyCheckedFactSchema).safeParse(sanitizedRaw);
    if (!parsed.success) return [];
    const baseFacts: LessonFact[] = parsed.data.map((fact) => ({
      id: fact.id,
      wrongBelief: fact.wrong_belief,
      fact: fact.fact,
      sources: fact.sources,
      officialUrl: fact.official_url ?? null,
      beatIds: fact.steps,
    }));
    const parsedFit = CourseFitJsonSchema.safeParse(lesson.courseFitJson);
    if (!parsedFit.success || parsedFit.data.sentences.length === 0) {
      return baseFacts;
    }
    const applied = applySentencesToRuntimeFacts(
      input.lessonId,
      baseFacts,
      parsedFit.data.sentences,
      { onWarning: (msg) => console.warn('[content/lesson-facts]', msg) }
    );
    return applied.facts;
  }

  const parsed = z.array(CheckedFactSchema).safeParse(lesson.blueprint.checked_facts);
  if (!parsed.success) return [];
  return parsed.data.map((fact) => ({
    id: fact.id,
    wrongBelief: fact.wrong_belief,
    fact: fact.fact,
    sources: fact.sources,
    officialUrl: fact.official_url ?? null,
    beatIds: fact.steps,
  }));
}

/**
 * Loads the Exam Guide vs. Today's Docs differences for a Lesson from the ACTIVE release so
 * the Lesson Tutor can answer both sides accurately whenever asked (#187).
 */
export async function loadLessonGuideDifferences(input: {
  activeRelease: ActiveReleasePairDTO | null;
  lessonId: string;
  db?: DbQueryable;
}): Promise<LessonGuideDifference[]> {
  if (!input.activeRelease) return [];
  const db = input.db ?? (await getDbPool());
  const rows = await getGuideDifferencesForLesson(
    db,
    input.lessonId,
    input.activeRelease.contentReleaseId
  );
  return rows.map((row) => ({
    diffId: row.diffId,
    situation: row.situation,
    examGuideSays: row.examGuideSays,
    todaySays: row.todaySays,
    beatId: row.beatId,
    docUrl: row.docUrl,
    docSlug: row.docSlug,
  }));
}
