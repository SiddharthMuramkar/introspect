import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../../helpers/pg-test-db';
import {
  captureDailyQuestionsPromptsViaFakeTransport,
  type CapturedDailyQuestionsPrompts,
} from './daily-questions-capture';
import {
  DAILY_ANSWERED_MANIFEST_KEY,
  DAILY_UNANSWERED_MANIFEST_KEY,
  DEBRIEF_MANIFEST_KEY,
  FIXED_RELEASE_ID,
  SHA256_HEX_RE,
  assertDigestManifestMatches,
  assertGoldenFilesMatchManifest,
  buildArchitectFoundationsLessonPrompts,
  buildCanonicalMockExamDebriefPrompt,
  compareAscii,
  lessonManifestKey,
  sha256Hex,
  type LoadedArchitectFoundationsPrompts,
  type PromptBaselineManifest,
  type PromptGoldenManifest,
} from './helpers';

const BASELINE_DIR = import.meta.dirname;
const MANIFEST_PATH = path.join(BASELINE_DIR, 'manifest.json');
const GOLDEN_MANIFEST_PATH = path.join(BASELINE_DIR, 'prompt-golden-manifest.json');
const GOLDEN_DIR = path.resolve(BASELINE_DIR, '../../ai/prompt-golden');
const GOLDEN_TEST_PATH = path.resolve(BASELINE_DIR, '../../ai/prompt-golden.test.ts');

const MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as PromptBaselineManifest;
const GOLDEN_MANIFEST = JSON.parse(
  fs.readFileSync(GOLDEN_MANIFEST_PATH, 'utf8')
) as PromptGoldenManifest;

function mutateSingleChar(text: string): string {
  const idx = Math.floor(text.length / 2);
  const replacement = text[idx] === 'X' ? 'Y' : 'X';
  return `${text.slice(0, idx)}${replacement}${text.slice(idx + 1)}`;
}

describe('CCAR-F Architect Foundations Tutor prompt baselines (#203)', () => {
  let loadedLessons: LoadedArchitectFoundationsPrompts;
  let debriefPrompt: string;
  let dailyPrompts: CapturedDailyQuestionsPrompts;
  let isolatedDb: IsolatedTestDatabase | null = null;
  let prevDatabaseUrl: string | undefined;
  let prevDatabaseUrlUnpooled: string | undefined;

  beforeAll(async () => {
    loadedLessons = await buildArchitectFoundationsLessonPrompts();
    debriefPrompt = buildCanonicalMockExamDebriefPrompt(loadedLessons.outOfScopeRules);

    isolatedDb = await createIsolatedTestDatabase('ccar_f_prompts_baseline');
    prevDatabaseUrl = process.env.DATABASE_URL;
    prevDatabaseUrlUnpooled = process.env.DATABASE_URL_UNPOOLED;
    process.env.DATABASE_URL = isolatedDb.connectionString;
    process.env.DATABASE_URL_UNPOOLED = isolatedDb.connectionString;

    await closeDbPools();
    await runMigrations({ connectionString: isolatedDb.connectionString });
    dailyPrompts = await captureDailyQuestionsPromptsViaFakeTransport(isolatedDb.connectionString);
  }, 60_000);

  afterAll(async () => {
    await closeDbPools();
    if (prevDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = prevDatabaseUrl;
    }
    if (prevDatabaseUrlUnpooled === undefined) {
      delete process.env.DATABASE_URL_UNPOOLED;
    } else {
      process.env.DATABASE_URL_UNPOOLED = prevDatabaseUrlUnpooled;
    }
    if (isolatedDb) {
      await isolatedDb.drop();
      isolatedDb = null;
    }
  }, 30_000);

  describe('manifest structure and integrity', () => {
    it('stores exactly 41 lowercase 64-char SHA-256 digests in canonical key order (38 sorted Lessons + Debrief + 2 Daily Questions)', () => {
      expect(MANIFEST.schemaVersion).toBe(1);
      expect(MANIFEST.examCode).toBe('CCAR-F');
      expect(MANIFEST.examGuideVersion).toBe('1.2');
      expect(MANIFEST.fixedReleaseId).toBe(FIXED_RELEASE_ID);
      expect(MANIFEST.sourceMode).toBe('default_inline_preload_excerpts');
      expect(MANIFEST.counts).toEqual({
        lessons: 38,
        debrief: 1,
        dailyQuestions: 2,
        total: 41,
      });

      const keys = Object.keys(MANIFEST.entries);
      expect(keys).toHaveLength(41);

      const lessonKeys = keys.slice(0, 38);
      expect(lessonKeys.every((k) => k.startsWith('lesson:'))).toBe(true);
      expect(lessonKeys).toEqual([...lessonKeys].sort(compareAscii));

      expect(keys[38]).toBe(DEBRIEF_MANIFEST_KEY);
      expect(keys[39]).toBe(DAILY_UNANSWERED_MANIFEST_KEY);
      expect(keys[40]).toBe(DAILY_ANSWERED_MANIFEST_KEY);

      for (const [key, digest] of Object.entries(MANIFEST.entries)) {
        expect(digest, `manifest digest for ${key}`).toMatch(SHA256_HEX_RE);
      }
    });
  });

  describe('38 real Architect Foundations Lesson immutable system prompts', () => {
    it('loads real public Lessons with non-twin widget assets, out-of-scope rules, checked facts, and guide differences in default inline source mode', () => {
      expect(loadedLessons.stats.lessonCount).toBe(38);
      expect(loadedLessons.outOfScopeRules.length).toBe(7);
      expect(loadedLessons.stats.excludedTwinAssets).toBeGreaterThan(0);
      expect(loadedLessons.stats.includedNonTwinAssets).toBeGreaterThan(0);
      expect(
        loadedLessons.stats.excludedTwinAssets + loadedLessons.stats.includedNonTwinAssets
      ).toBe(loadedLessons.stats.totalLoadedAssets);
      expect(loadedLessons.stats.lessonsWithCheckedFacts).toBe(38);
      expect(loadedLessons.stats.totalCheckedFacts).toBeGreaterThan(0);
      expect(loadedLessons.stats.rawGuideDifferencesCount).toBe(20);
      expect(loadedLessons.stats.distinctGuideDifferenceLessons).toBe(14);

      const samplePrompt = loadedLessons.lessonPrompts[lessonManifestKey('topic-1-1-lesson-1')];
      expect(samplePrompt).toContain(`Release: ${FIXED_RELEASE_ID}`);
      expect(samplePrompt).toContain('<official_source index="1"');
      expect(samplePrompt).not.toContain('under `step_sources`');
      for (const rule of loadedLessons.outOfScopeRules) {
        expect(samplePrompt).toContain(rule.title);
      }
    });

    it('matches all 38 Lesson SHA-256 digests with strict equality', () => {
      expect(loadedLessons.lessonIds).toHaveLength(38);
      expect(loadedLessons.lessonIds).toEqual([...loadedLessons.lessonIds].sort(compareAscii));

      for (const lessonId of loadedLessons.lessonIds) {
        const key = lessonManifestKey(lessonId);
        const prompt = loadedLessons.lessonPrompts[key];
        expect(prompt).toBeTypeOf('string');
        expect(sha256Hex(prompt)).toBe(MANIFEST.entries[key]);
      }
    });
  });

  describe('1 canonical Architect Foundations Mock Exam Debrief immutable system prompt', () => {
    it('includes real syllabus out-of-scope rules and inline preloaded sources and matches its pinned SHA-256 digest', () => {
      expect(debriefPrompt).toContain('CCAR-F Canonical Mock Exam 1');
      expect(debriefPrompt).toContain('## Pinned Attempt Items & Rationales (Immutable Prefix)');
      expect(debriefPrompt).toContain('## Preloaded Official CCA-F Sources (Immutable Prefix)');
      expect(debriefPrompt).toContain('<official_source index="1"');
      expect(debriefPrompt).not.toContain('under `question_sources`');
      for (const rule of loadedLessons.outOfScopeRules) {
        expect(debriefPrompt).toContain(rule.title);
      }
      expect(sha256Hex(debriefPrompt)).toBe(MANIFEST.entries[DEBRIEF_MANIFEST_KEY]);
    });
  });

  describe('2 Daily Questions immutable system prompts captured via fake transport', () => {
    it('captures the unanswered Daily Questions prompt with fixed facts, source refs, step sources, and open question state and matches its pinned SHA-256 digest', () => {
      const prompt = dailyPrompts.unansweredPrompt;
      expect(prompt).toContain(
        'Do not name the Topic, Lesson, or Step this question came from before the Learner answers.'
      );
      expect(prompt).not.toContain('Author tutor notes');
      expect(prompt).toContain('Checked facts for this concept');
      expect(prompt).toContain('(no passage)');
      expect(prompt).not.toContain('maximum turn cap');
      expect(prompt).toContain('Grounded source references:');
      expect(prompt).toContain('step_sources:');
      expect(prompt).toContain('<official_source index="1"');
      expect(prompt).toContain('<official_source index="2"');
      expect(prompt).toContain('question_on_screen:');
      expect(prompt).toContain('NOT ANSWERED YET');

      expect(sha256Hex(prompt)).toBe(MANIFEST.entries[DAILY_UNANSWERED_MANIFEST_KEY]);
    });

    it('captures the answered Daily Questions prompt with origin policy, author Tutor notes, facts, source refs, step sources, and graded question state and matches its pinned SHA-256 digest', () => {
      const prompt = dailyPrompts.answeredPrompt;
      expect(prompt).toContain('The Learner has answered this question.');
      expect(prompt).toContain('Author tutor notes (explain in your own words):');
      expect(prompt).toContain('Checked facts for this concept');
      expect(prompt).toContain('(no passage)');
      expect(prompt).not.toContain('maximum turn cap');
      expect(prompt).toContain('Grounded source references:');
      expect(prompt).toContain('step_sources:');
      expect(prompt).toContain('<official_source index="1"');
      expect(prompt).toContain('<official_source index="2"');
      expect(prompt).toContain('question_on_screen:');
      expect(prompt).toContain('ANSWERED, the Learner got it right');
      expect(prompt).toContain('explanation:');

      expect(prompt).not.toBe(dailyPrompts.unansweredPrompt);
      expect(sha256Hex(prompt)).toBe(MANIFEST.entries[DAILY_ANSWERED_MANIFEST_KEY]);
    });
  });

  describe('combined 41-entry baseline and 28-file golden overwrite guard', () => {
    it('passes assertDigestManifestMatches across all 41 Architect Foundations prompt digests', () => {
      const all41Prompts: Record<string, string> = {
        ...loadedLessons.lessonPrompts,
        [DEBRIEF_MANIFEST_KEY]: debriefPrompt,
        [DAILY_UNANSWERED_MANIFEST_KEY]: dailyPrompts.unansweredPrompt,
        [DAILY_ANSWERED_MANIFEST_KEY]: dailyPrompts.answeredPrompt,
      };
      expect(Object.keys(all41Prompts)).toHaveLength(41);
      expect(() =>
        assertDigestManifestMatches(MANIFEST.entries, all41Prompts, 'ccar-f-prompts')
      ).not.toThrow();
    });

    it('pins all 28 Architect Foundations prompt golden files on disk and removes auto-updating snapshot calls', () => {
      expect(GOLDEN_MANIFEST.schemaVersion).toBe(1);
      expect(GOLDEN_MANIFEST.examCode).toBe('CCAR-F');
      expect(GOLDEN_MANIFEST.totalFiles).toBe(28);
      expect(Object.keys(GOLDEN_MANIFEST.files)).toHaveLength(28);

      expect(() =>
        assertGoldenFilesMatchManifest({
          goldenDir: GOLDEN_DIR,
          expectedFiles: GOLDEN_MANIFEST.files,
        })
      ).not.toThrow();

      const goldenTestSource = fs.readFileSync(GOLDEN_TEST_PATH, 'utf8');
      expect(goldenTestSource).not.toContain('toMatchFileSnapshot');
      expect(goldenTestSource).not.toContain('toMatchSnapshot');
      expect(goldenTestSource).not.toContain('toMatchInlineSnapshot');
    });
  });

  describe('negative mutation guards (1-character drift must fail immediately)', () => {
    function buildAll41Prompts(): Record<string, string> {
      return {
        ...loadedLessons.lessonPrompts,
        [DEBRIEF_MANIFEST_KEY]: debriefPrompt,
        [DAILY_UNANSWERED_MANIFEST_KEY]: dailyPrompts.unansweredPrompt,
        [DAILY_ANSWERED_MANIFEST_KEY]: dailyPrompts.answeredPrompt,
      };
    }

    it('fails when a single character in a Lesson system prompt is mutated', () => {
      const key = lessonManifestKey('topic-1-1-lesson-1');
      const mutated = buildAll41Prompts();
      mutated[key] = mutateSingleChar(mutated[key]);
      expect(() =>
        assertDigestManifestMatches(MANIFEST.entries, mutated, 'ccar-f-prompts')
      ).toThrow(new RegExp(`Digest mismatch for "${key}": expected ${MANIFEST.entries[key]}`));
    });

    it('fails when a single character in the Mock Exam Debrief system prompt is mutated', () => {
      const mutated = buildAll41Prompts();
      mutated[DEBRIEF_MANIFEST_KEY] = mutateSingleChar(mutated[DEBRIEF_MANIFEST_KEY]);
      expect(() =>
        assertDigestManifestMatches(MANIFEST.entries, mutated, 'ccar-f-prompts')
      ).toThrow(
        new RegExp(
          `Digest mismatch for "${DEBRIEF_MANIFEST_KEY}": expected ${MANIFEST.entries[DEBRIEF_MANIFEST_KEY]}`
        )
      );
    });

    it('fails when a single character in the unanswered Daily Questions system prompt is mutated', () => {
      const mutated = buildAll41Prompts();
      mutated[DAILY_UNANSWERED_MANIFEST_KEY] = mutateSingleChar(
        mutated[DAILY_UNANSWERED_MANIFEST_KEY]
      );
      expect(() =>
        assertDigestManifestMatches(MANIFEST.entries, mutated, 'ccar-f-prompts')
      ).toThrow(
        new RegExp(
          `Digest mismatch for "${DAILY_UNANSWERED_MANIFEST_KEY}": expected ${MANIFEST.entries[DAILY_UNANSWERED_MANIFEST_KEY]}`
        )
      );
    });

    it('fails when a single character in the answered Daily Questions system prompt is mutated', () => {
      const mutated = buildAll41Prompts();
      mutated[DAILY_ANSWERED_MANIFEST_KEY] = mutateSingleChar(mutated[DAILY_ANSWERED_MANIFEST_KEY]);
      expect(() =>
        assertDigestManifestMatches(MANIFEST.entries, mutated, 'ccar-f-prompts')
      ).toThrow(
        new RegExp(
          `Digest mismatch for "${DAILY_ANSWERED_MANIFEST_KEY}": expected ${MANIFEST.entries[DAILY_ANSWERED_MANIFEST_KEY]}`
        )
      );
    });

    it('fails when a single character in a pinned prompt golden file is mutated', () => {
      const goldenContents: Record<string, string> = {};
      for (const fileName of Object.keys(GOLDEN_MANIFEST.files)) {
        goldenContents[fileName] = fs.readFileSync(path.join(GOLDEN_DIR, fileName), 'utf8');
      }
      const targetFile = 'lesson-system-full.txt';
      goldenContents[targetFile] = mutateSingleChar(goldenContents[targetFile]);

      expect(() =>
        assertDigestManifestMatches(GOLDEN_MANIFEST.files, goldenContents, 'prompt-golden-disk')
      ).toThrow(
        new RegExp(
          `Digest mismatch for "${targetFile}": expected ${GOLDEN_MANIFEST.files[targetFile]}`
        )
      );
    });

    it('fails when a manifest key is missing or an unexpected key is added', () => {
      const withMissing = buildAll41Prompts();
      const missingKey = lessonManifestKey('topic-5-3-lesson-2');
      delete withMissing[missingKey];
      expect(() =>
        assertDigestManifestMatches(MANIFEST.entries, withMissing, 'ccar-f-prompts')
      ).toThrow(new RegExp(`missing=\\[${missingKey}\\]`));

      const withUnexpected = {
        ...buildAll41Prompts(),
        'lesson:unexpected-extra': 'extra',
      };
      expect(() =>
        assertDigestManifestMatches(MANIFEST.entries, withUnexpected, 'ccar-f-prompts')
      ).toThrow(/unexpected=\[lesson:unexpected-extra\]/);
    });
  });
});
