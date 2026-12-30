import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeItemContentSha256 } from '@/lib/content/hash';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import { MockExamItemSchema, TopicTestItemSchema } from '@/lib/content/schemas';
import {
  createFullCourseFixture,
  type FullCourseFixtureHandle,
} from '../../content-qa/full-course-fixture';
import {
  assertItemHashManifestMatches,
  collectActiveItemHashesFromRelease,
  EXPECTED_MOCK_EXAM_ACTIVE_ITEMS,
  EXPECTED_MOCK_EXAM_FORMS,
  EXPECTED_TOPIC_TEST_ACTIVE_ITEMS,
  EXPECTED_TOPIC_TEST_FORMS,
  EXPECTED_TOTAL_ACTIVE_ITEMS,
  ItemHashBaselineMismatchError,
  MOCK_EXAM_ITEM_ID_RE,
  parseAndValidateManifestJson,
  resolveCompletePrivateContentDir,
  SHA256_LOWER_HEX_RE,
  TOPIC_TEST_ITEM_ID_RE,
  verifyRealBankOrManifestIntegrity,
  type ItemHashManifest,
} from './item-hash-checker';

const REPO_ROOT = process.cwd();
const BASELINE_DIR = path.join(REPO_ROOT, 'tests/baselines/ccar-f-items');
const REAL_MANIFEST_PATH = path.join(BASELINE_DIR, 'real-item-hashes.json');
const SYNTHETIC_MANIFEST_PATH = path.join(BASELINE_DIR, 'synthetic-item-hashes.json');

const MANIFEST_ENTRY_LINE_RE = /^  "item_(?:tt|mk[1-4])_[a-z0-9_]+": "[0-9a-f]{64}",?$/;

function assertStrictIdAndDigestOnlyLines(rawJson: string, label: string): void {
  const lines = rawJson.trimEnd().split('\n');
  expect(lines[0], `${label} must open with "{"`).toBe('{');
  expect(lines[lines.length - 1], `${label} must close with "}"`).toBe('}');
  const entryLines = lines.slice(1, -1);
  expect(entryLines).toHaveLength(EXPECTED_TOTAL_ACTIVE_ITEMS);
  for (let i = 0; i < entryLines.length; i++) {
    expect(
      MANIFEST_ENTRY_LINE_RE.test(entryLines[i]),
      `${label} line ${i + 2} must contain ONLY an opaque item_id and a 64-char lowercase SHA-256 hex digest`
    ).toBe(true);
  }
}

describe('Architect Foundations 402 graded question baseline hashes (#203)', () => {
  let realManifestRaw: string;
  let syntheticManifestRaw: string;
  let expectedSyntheticManifest: ItemHashManifest;
  let syntheticFixture: FullCourseFixtureHandle;
  let loadedSyntheticRelease: LoadedContentRelease;

  beforeAll(async () => {
    [realManifestRaw, syntheticManifestRaw] = await Promise.all([
      fs.readFile(REAL_MANIFEST_PATH, 'utf8'),
      fs.readFile(SYNTHETIC_MANIFEST_PATH, 'utf8'),
    ]);
    expectedSyntheticManifest = parseAndValidateManifestJson(
      syntheticManifestRaw,
      'synthetic-item-hashes.json'
    );

    syntheticFixture = await createFullCourseFixture();
    loadedSyntheticRelease = await loadContentRelease({
      dir: syntheticFixture.dir,
      requireApprovals: false,
    });
  });

  afterAll(async () => {
    if (syntheticFixture) {
      await syntheticFixture.cleanup();
    }
  });

  describe('Committed public manifests (integrity and zero private wording)', () => {
    it('pins 402 unique sorted real Architect Foundations item IDs with lowercase 64-char SHA-256 digests and zero private text fields', () => {
      assertStrictIdAndDigestOnlyLines(realManifestRaw, 'real-item-hashes.json');

      const manifest = parseAndValidateManifestJson(realManifestRaw, 'real-item-hashes.json');
      const ids = Object.keys(manifest);
      expect(ids).toHaveLength(EXPECTED_TOTAL_ACTIVE_ITEMS);
      expect(new Set(ids).size).toBe(EXPECTED_TOTAL_ACTIVE_ITEMS);
      expect(ids.filter((id) => TOPIC_TEST_ITEM_ID_RE.test(id))).toHaveLength(
        EXPECTED_TOPIC_TEST_ACTIVE_ITEMS
      );
      expect(ids.filter((id) => MOCK_EXAM_ITEM_ID_RE.test(id))).toHaveLength(
        EXPECTED_MOCK_EXAM_ACTIVE_ITEMS
      );
      for (const digest of Object.values(manifest)) {
        expect(digest).toMatch(SHA256_LOWER_HEX_RE);
      }
    });

    it('pins 402 unique sorted synthetic full-course item IDs with lowercase 64-char SHA-256 digests and zero private text fields', () => {
      assertStrictIdAndDigestOnlyLines(syntheticManifestRaw, 'synthetic-item-hashes.json');

      const ids = Object.keys(expectedSyntheticManifest);
      expect(ids).toHaveLength(EXPECTED_TOTAL_ACTIVE_ITEMS);
      expect(new Set(ids).size).toBe(EXPECTED_TOTAL_ACTIVE_ITEMS);
      expect(ids.filter((id) => TOPIC_TEST_ITEM_ID_RE.test(id))).toHaveLength(
        EXPECTED_TOPIC_TEST_ACTIVE_ITEMS
      );
      expect(ids.filter((id) => MOCK_EXAM_ITEM_ID_RE.test(id))).toHaveLength(
        EXPECTED_MOCK_EXAM_ACTIVE_ITEMS
      );
    });
  });

  describe('Full synthetic course fixture baseline (runs in both local and app-only CI)', () => {
    it('loads all 402 active synthetic graded items from disk through the content loader (approvals off) and matches synthetic-item-hashes.json byte-for-byte', () => {
      const collected = collectActiveItemHashesFromRelease(loadedSyntheticRelease);

      expect(collected.counts).toEqual({
        topicTestForms: EXPECTED_TOPIC_TEST_FORMS,
        topicTestActiveItems: EXPECTED_TOPIC_TEST_ACTIVE_ITEMS,
        mockExamForms: EXPECTED_MOCK_EXAM_FORMS,
        mockExamActiveItems: EXPECTED_MOCK_EXAM_ACTIVE_ITEMS,
        totalActiveItems: EXPECTED_TOTAL_ACTIVE_ITEMS,
      });

      assertItemHashManifestMatches(
        collected.hashes,
        expectedSyntheticManifest,
        'synthetic full-course graded items'
      );

      for (const [itemId, digest] of Object.entries(collected.hashes)) {
        expect(loadedSyntheticRelease.itemHashes.get(itemId)).toBe(digest);
      }
    });
  });

  describe('Real Architect Foundations graded bank baseline (zero skipped tests)', () => {
    it('verifies all 402 active real items when introspect-content is present, or verifies real manifest integrity without skipping when absent', async () => {
      const resolvedPrivateDir = resolveCompletePrivateContentDir(REPO_ROOT);
      const verification = await verifyRealBankOrManifestIntegrity({
        repoRoot: REPO_ROOT,
        realManifestRaw,
      });

      expect(verification.verifiedItemCount).toBe(EXPECTED_TOTAL_ACTIVE_ITEMS);
      if (resolvedPrivateDir) {
        expect(verification.mode).toBe('real-verified');
        if (verification.mode === 'real-verified') {
          expect(verification.counts).toEqual({
            topicTestForms: EXPECTED_TOPIC_TEST_FORMS,
            topicTestActiveItems: EXPECTED_TOPIC_TEST_ACTIVE_ITEMS,
            mockExamForms: EXPECTED_MOCK_EXAM_FORMS,
            mockExamActiveItems: EXPECTED_MOCK_EXAM_ACTIVE_ITEMS,
            totalActiveItems: EXPECTED_TOTAL_ACTIVE_ITEMS,
          });
        }
      } else {
        expect(verification.mode).toBe('manifest-integrity-only');
      }
    });

    it('runs app-only CI manifest integrity fallback cleanly without skipping when the private checkout is absent', async () => {
      const absentDir = path.join(os.tmpdir(), 'introspect-absent-private-content-203');
      const verification = await verifyRealBankOrManifestIntegrity({
        repoRoot: REPO_ROOT,
        realManifestRaw,
        privateDir: absentDir,
      });

      expect(verification).toEqual({
        mode: 'manifest-integrity-only',
        verifiedItemCount: EXPECTED_TOTAL_ACTIVE_ITEMS,
      });
    });
  });

  describe('Negative tests and zero-leak failure reporting', () => {
    it('fails with ONLY item ID, expected hash, and actual hash when a Topic Test item field is mutated on disk', async () => {
      const mutatedFixture = await createFullCourseFixture();
      try {
        const ttPath = path.join(mutatedFixture.dir, 'topic-tests/tt-1-1-end.yaml');
        const ttDoc = parseYaml(await fs.readFile(ttPath, 'utf8')) as {
          items: Array<{
            item_id: string;
            stem_markdown: string;
            options: Array<{ option_id: string; text_markdown: string }>;
            answer_key: {
              correct_option_id: string;
              explanation_summary: string;
              per_option_rationales: Record<string, string>;
            };
          }>;
        };
        const target = ttDoc.items[0];
        const canary = 'CANARY_PRIVATE_STEM_WORDING_DO_NOT_LEAK_203';
        target.stem_markdown = `${target.stem_markdown} ${canary}`;
        await fs.writeFile(ttPath, stringifyYaml(ttDoc), 'utf8');

        const mutatedRelease = await loadContentRelease({
          dir: mutatedFixture.dir,
          requireApprovals: false,
        });
        const actual = collectActiveItemHashesFromRelease(mutatedRelease);

        let caught: unknown;
        try {
          assertItemHashManifestMatches(
            actual.hashes,
            expectedSyntheticManifest,
            'mutated Topic Test item'
          );
        } catch (err) {
          caught = err;
        }

        expect(caught).toBeInstanceOf(ItemHashBaselineMismatchError);
        const err = caught as ItemHashBaselineMismatchError;
        expect(err.result.ok).toBe(false);
        expect(err.result.missing).toEqual([]);
        expect(err.result.unexpected).toEqual([]);
        expect(err.result.mismatches).toHaveLength(1);

        const [mismatch] = err.result.mismatches;
        expect(mismatch.itemId).toBe(target.item_id);
        expect(mismatch.expectedHash).toBe(expectedSyntheticManifest[target.item_id]);
        expect(mismatch.actualHash).toMatch(SHA256_LOWER_HEX_RE);
        expect(mismatch.actualHash).not.toBe(mismatch.expectedHash);

        // Failure message MUST include item ID, expected hash, and actual hash ONLY.
        expect(err.message).toContain(mismatch.itemId);
        expect(err.message).toContain(mismatch.expectedHash);
        expect(err.message).toContain(mismatch.actualHash);

        // Failure message MUST NEVER leak wording, options, answer key, or rationales.
        expect(err.message).not.toContain(canary);
        expect(err.message).not.toContain(target.stem_markdown);
        expect(err.message).not.toContain(target.answer_key.correct_option_id);
        expect(err.message).not.toContain(target.answer_key.explanation_summary);
        for (const opt of target.options) {
          expect(err.message).not.toContain(opt.text_markdown);
        }
        for (const rationale of Object.values(target.answer_key.per_option_rationales)) {
          expect(err.message).not.toContain(rationale);
        }
      } finally {
        await mutatedFixture.cleanup();
      }
    });

    it('fails with ONLY item ID, expected hash, and actual hash when a Mock Exam item field is mutated on disk or a schema default field is introduced', async () => {
      // 1. Single-field mutation in a Mock Exam scenario YAML file on disk
      const mutatedFixture = await createFullCourseFixture();
      try {
        const scenPath = path.join(mutatedFixture.dir, 'mock-exams/mock-exam-1/scenarios/s1.yaml');
        const scenDoc = parseYaml(await fs.readFile(scenPath, 'utf8')) as {
          items: Array<{
            item_id: string;
            options: Array<{ option_id: string; text_markdown: string }>;
          }>;
        };
        const target = scenDoc.items[0];
        const canary = 'CANARY_MOCK_OPTION_SECRET_203';
        target.options[0].text_markdown = `${target.options[0].text_markdown} ${canary}`;
        await fs.writeFile(scenPath, stringifyYaml(scenDoc), 'utf8');

        const mutatedRelease = await loadContentRelease({
          dir: mutatedFixture.dir,
          requireApprovals: false,
        });
        const actual = collectActiveItemHashesFromRelease(mutatedRelease);

        let caught: unknown;
        try {
          assertItemHashManifestMatches(
            actual.hashes,
            expectedSyntheticManifest,
            'mutated Mock Exam item'
          );
        } catch (err) {
          caught = err;
        }

        expect(caught).toBeInstanceOf(ItemHashBaselineMismatchError);
        const err = caught as ItemHashBaselineMismatchError;
        expect(err.result.mismatches).toHaveLength(1);
        expect(err.result.mismatches[0].itemId).toBe(target.item_id);
        expect(err.message).toContain(target.item_id);
        expect(err.message).toContain(expectedSyntheticManifest[target.item_id]);
        expect(err.message).toContain(err.result.mismatches[0].actualHash);
        expect(err.message).not.toContain(canary);
        expect(err.message).not.toContain(target.options[0].text_markdown);
      } finally {
        await mutatedFixture.cleanup();
      }

      // 2. Simulated new schema default injected into a schema-parsed item (e.g., exam_code default)
      const parsedMockItem = MockExamItemSchema.parse(
        loadedSyntheticRelease.mockExams[0].scenarios![0].items[0]
      );
      const itemWithDefault = {
        ...parsedMockItem,
        exam_code: 'CCA-F',
      };
      const driftedHash = computeItemContentSha256(itemWithDefault);
      const driftedManifest: ItemHashManifest = {
        ...expectedSyntheticManifest,
        [parsedMockItem.item_id]: driftedHash,
      };

      let schemaCaught: unknown;
      try {
        assertItemHashManifestMatches(
          driftedManifest,
          expectedSyntheticManifest,
          'schema default drift'
        );
      } catch (err) {
        schemaCaught = err;
      }

      expect(schemaCaught).toBeInstanceOf(ItemHashBaselineMismatchError);
      const schemaErr = schemaCaught as ItemHashBaselineMismatchError;
      expect(schemaErr.result.mismatches).toEqual([
        {
          itemId: parsedMockItem.item_id,
          expectedHash: expectedSyntheticManifest[parsedMockItem.item_id],
          actualHash: driftedHash,
        },
      ]);
      expect(schemaErr.message).toContain(parsedMockItem.item_id);
      expect(schemaErr.message).toContain(expectedSyntheticManifest[parsedMockItem.item_id]);
      expect(schemaErr.message).toContain(driftedHash);
      expect(schemaErr.message).not.toContain('CCA-F');
      expect(schemaErr.message).not.toContain(parsedMockItem.stem_markdown);
    });

    it('reports missing and unexpected item IDs with hashes only', () => {
      const ids = Object.keys(expectedSyntheticManifest);
      const removedId = ids[0];
      const extraId = 'item_tt_9_9_end_99_v1';
      const extraHash = 'a'.repeat(64);

      const altered: ItemHashManifest = { ...expectedSyntheticManifest };
      delete altered[removedId];
      altered[extraId] = extraHash;

      let caught: unknown;
      try {
        assertItemHashManifestMatches(altered, expectedSyntheticManifest, 'missing/unexpected');
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ItemHashBaselineMismatchError);
      const err = caught as ItemHashBaselineMismatchError;
      expect(err.result.missing).toEqual([
        { itemId: removedId, expectedHash: expectedSyntheticManifest[removedId] },
      ]);
      expect(err.result.unexpected).toEqual([{ itemId: extraId, actualHash: extraHash }]);
      expect(err.message).toContain(`missing item_id=${removedId}`);
      expect(err.message).toContain(`unexpected item_id=${extraId}`);
    });

    it('filters strictly to active items (excluding retired Topic Test and Mock Exam items)', () => {
      const cloned = structuredClone(loadedSyntheticRelease);
      const retiredTtItem = TopicTestItemSchema.parse({
        ...cloned.topicTests[0].items[0],
        item_id: 'item_tt_1_1_end_99_v0',
        slot_id: 'slot_retired_tt_99',
        status: 'retired',
      });
      const retiredMockItem = MockExamItemSchema.parse({
        ...cloned.mockExams[0].scenarios![0].items[0],
        item_id: 'item_mk1_s1_99_v0',
        status: 'retired',
      });
      cloned.topicTests[0].items.push(retiredTtItem);
      cloned.mockExams[0].scenarios![0].items.push(retiredMockItem);

      const collected = collectActiveItemHashesFromRelease(cloned);
      expect(collected.counts.totalActiveItems).toBe(EXPECTED_TOTAL_ACTIVE_ITEMS);
      expect(collected.hashes[retiredTtItem.item_id]).toBeUndefined();
      expect(collected.hashes[retiredMockItem.item_id]).toBeUndefined();
      assertItemHashManifestMatches(
        collected.hashes,
        expectedSyntheticManifest,
        'active-only filtering'
      );
    });

    it('rejects manifests with wrong counts, invalid digests, unsorted keys, duplicate keys, or private text fields', () => {
      const baseEntries = Object.entries(expectedSyntheticManifest);

      // 1. Fewer than 402 entries
      const truncatedJson = JSON.stringify(Object.fromEntries(baseEntries.slice(0, 401)), null, 2);
      expect(() => parseAndValidateManifestJson(truncatedJson, 'truncated')).toThrow(
        /exactly 402 unique items/
      );

      // 2. Uppercase hex digest
      const upperEntries = baseEntries.map(([id, hash], idx) =>
        idx === 0 ? [id, hash.toUpperCase()] : [id, hash]
      );
      expect(() =>
        parseAndValidateManifestJson(JSON.stringify(Object.fromEntries(upperEntries)), 'uppercase')
      ).toThrow(/64-character lowercase SHA-256 hex digest/);

      // 3. Leaked non-digest string value
      const leakedValEntries = baseEntries.map(([id, hash], idx) =>
        idx === 0 ? [id, 'Leaked question stem text'] : [id, hash]
      );
      expect(() =>
        parseAndValidateManifestJson(JSON.stringify(Object.fromEntries(leakedValEntries)), 'leaked')
      ).toThrow(/forbidden private field token|64-character lowercase SHA-256 hex digest/);

      // 4. Unsorted keys
      const swappedEntries = [baseEntries[1], baseEntries[0], ...baseEntries.slice(2)];
      expect(() =>
        parseAndValidateManifestJson(JSON.stringify(Object.fromEntries(swappedEntries)), 'unsorted')
      ).toThrow(/not strictly sorted lexicographically/);

      // 5. Duplicate keys in raw JSON
      const dupRawJson = `{\n  "${baseEntries[0][0]}": "${baseEntries[0][1]}",\n  "${baseEntries[0][0]}": "${baseEntries[0][1]}"\n}`;
      expect(() => parseAndValidateManifestJson(dupRawJson, 'duplicate')).toThrow(
        /unique-key validation/
      );

      // 6. Forbidden private field token
      const privateFieldEntries = [
        ['stem_markdown', 'a'.repeat(64)],
        ...baseEntries.slice(1),
      ];
      expect(() =>
        parseAndValidateManifestJson(
          JSON.stringify(Object.fromEntries(privateFieldEntries)),
          'private-field'
        )
      ).toThrow(/forbidden private field token "stem_markdown"/);
    });
  });
});
