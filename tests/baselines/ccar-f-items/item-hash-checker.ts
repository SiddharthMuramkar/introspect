import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { computeItemContentSha256 } from '@/lib/content/hash';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import { getMockExamItems } from '@/lib/content/schemas';
import { resolvePrivateContentDir } from '@/lib/look-lock/private-overlap';

export const EXPECTED_TOPIC_TEST_FORMS = 22;
export const EXPECTED_TOPIC_TEST_ACTIVE_ITEMS = 162;
export const EXPECTED_MOCK_EXAM_FORMS = 4;
export const EXPECTED_MOCK_EXAM_ACTIVE_ITEMS = 240;
export const EXPECTED_TOTAL_ACTIVE_ITEMS =
  EXPECTED_TOPIC_TEST_ACTIVE_ITEMS + EXPECTED_MOCK_EXAM_ACTIVE_ITEMS;

export const SHA256_LOWER_HEX_RE = /^[0-9a-f]{64}$/;
export const TOPIC_TEST_ITEM_ID_RE = /^item_tt_[a-z0-9_]+$/;
export const MOCK_EXAM_ITEM_ID_RE = /^item_mk[1-4]_[a-z0-9_]+$/;
export const SAFE_ITEM_ID_RE = /^item_(?:tt|mk[1-4])_[a-z0-9_]+$/;

/**
 * Private question / answer-key / scenario field names that must NEVER appear
 * anywhere in a committed public item-hash manifest.
 */
export const FORBIDDEN_MANIFEST_FIELD_TOKENS: ReadonlyArray<string> = [
  'stem_markdown',
  'text_markdown',
  'options',
  'answer_key',
  'correct_option_id',
  'per_option_rationales',
  'explanation_summary',
  'grading_source_refs',
  'distractor_flaw_type',
  'body_markdown',
  'artifacts',
  'rationale',
  'scenario',
  'question',
  'tested_fact',
  'fingerprint',
];

export type ItemHashManifest = Record<string, string>;

export interface ActiveItemHashCounts {
  topicTestForms: number;
  topicTestActiveItems: number;
  mockExamForms: number;
  mockExamActiveItems: number;
  totalActiveItems: number;
}

export interface ActiveItemHashCollection {
  hashes: ItemHashManifest;
  counts: ActiveItemHashCounts;
}

export interface ItemHashMismatch {
  itemId: string;
  expectedHash: string;
  actualHash: string;
}

export interface MissingItemHash {
  itemId: string;
  expectedHash: string;
}

export interface UnexpectedItemHash {
  itemId: string;
  actualHash: string;
}

export interface ItemHashCheckResult {
  ok: boolean;
  checkedCount: number;
  mismatches: ItemHashMismatch[];
  missing: MissingItemHash[];
  unexpected: UnexpectedItemHash[];
}

export function compareLexicographically(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function formatMismatchSummary(label: string, result: ItemHashCheckResult): string {
  const lines: string[] = [
    `${label} hash baseline failed: ${result.mismatches.length} mismatch(es), ${result.missing.length} missing, ${result.unexpected.length} unexpected (checked ${result.checkedCount}).`,
  ];
  for (const mismatch of result.mismatches) {
    lines.push(
      `  mismatch item_id=${mismatch.itemId} expected=${mismatch.expectedHash} actual=${mismatch.actualHash}`
    );
  }
  for (const missing of result.missing) {
    lines.push(`  missing item_id=${missing.itemId} expected=${missing.expectedHash}`);
  }
  for (const unexpected of result.unexpected) {
    lines.push(`  unexpected item_id=${unexpected.itemId} actual=${unexpected.actualHash}`);
  }
  return lines.join('\n');
}

/**
 * Failure thrown when computed item hashes drift from a pinned baseline manifest.
 * By construction, messages contain ONLY item IDs and expected/actual SHA-256 hex digests —
 * never question wording, options, scenarios, answer keys, rationales, or private tested facts.
 */
export class ItemHashBaselineMismatchError extends Error {
  readonly label: string;
  readonly result: ItemHashCheckResult;

  constructor(label: string, result: ItemHashCheckResult) {
    super(formatMismatchSummary(label, result));
    this.name = 'ItemHashBaselineMismatchError';
    this.label = label;
    this.result = result;
  }
}

/**
 * Collects canonical SHA-256 hashes for all active graded items (`status === 'active'`)
 * from a schema-validated `LoadedContentRelease`, sorted lexicographically by `item_id`.
 */
export function collectActiveItemHashesFromRelease(
  release: Pick<LoadedContentRelease, 'topicTests' | 'mockExams'>
): ActiveItemHashCollection {
  const unsorted = new Map<string, string>();
  let topicTestActiveItems = 0;
  let mockExamActiveItems = 0;

  const recordActiveItem = (itemId: string, hash: string) => {
    if (unsorted.has(itemId)) {
      throw new Error(`Duplicate active graded item_id encountered: ${itemId}`);
    }
    unsorted.set(itemId, hash);
  };

  for (const topicTest of release.topicTests) {
    for (const item of topicTest.items) {
      if (item.status !== 'active') continue;
      topicTestActiveItems += 1;
      recordActiveItem(item.item_id, computeItemContentSha256(item as Record<string, unknown>));
    }
  }

  for (const mockExam of release.mockExams) {
    for (const item of getMockExamItems(mockExam)) {
      if (item.status !== 'active') continue;
      mockExamActiveItems += 1;
      recordActiveItem(item.item_id, computeItemContentSha256(item as Record<string, unknown>));
    }
  }

  const sortedIds = [...unsorted.keys()].sort(compareLexicographically);
  const hashes: ItemHashManifest = {};
  for (const itemId of sortedIds) {
    hashes[itemId] = unsorted.get(itemId)!;
  }

  return {
    hashes,
    counts: {
      topicTestForms: release.topicTests.length,
      topicTestActiveItems,
      mockExamForms: release.mockExams.length,
      mockExamActiveItems,
      totalActiveItems: topicTestActiveItems + mockExamActiveItems,
    },
  };
}

/**
 * Parses and validates a committed public item-hash manifest JSON string.
 * Enforces strict JSON syntax, unique keys, sorted item IDs, exact 402-item breakdown
 * (162 Topic Test + 240 Mock Exam), strict 64-character lowercase SHA-256 hex digests,
 * and zero private text fields.
 */
export function parseAndValidateManifestJson(rawJson: string, label: string): ItemHashManifest {
  const lowerRaw = rawJson.toLowerCase();
  for (const forbidden of FORBIDDEN_MANIFEST_FIELD_TOKENS) {
    if (lowerRaw.includes(forbidden)) {
      throw new Error(
        `Manifest "${label}" contains forbidden private field token "${forbidden}"`
      );
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(
      `Manifest "${label}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // Enforce duplicate-key rejection (JSON.parse silently overwrites duplicate object keys).
  try {
    parseYaml(rawJson, { uniqueKeys: true });
  } catch (err) {
    throw new Error(
      `Manifest "${label}" failed unique-key validation: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Manifest "${label}" must be a flat JSON object mapping item_id to sha256`);
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  const keys = entries.map(([key]) => key);

  if (keys.length !== EXPECTED_TOTAL_ACTIVE_ITEMS) {
    throw new Error(
      `Manifest "${label}" must contain exactly ${EXPECTED_TOTAL_ACTIVE_ITEMS} unique items (found ${keys.length})`
    );
  }

  let topicTestCount = 0;
  let mockExamCount = 0;
  const manifest: ItemHashManifest = {};

  for (let i = 0; i < entries.length; i++) {
    const [itemId, digest] = entries[i];

    if (!SAFE_ITEM_ID_RE.test(itemId)) {
      throw new Error(
        `Manifest "${label}" contains non-conforming item key at index ${i} (expected opaque item_id only)`
      );
    }

    if (i > 0 && compareLexicographically(keys[i - 1], itemId) >= 0) {
      throw new Error(
        `Manifest "${label}" item IDs are not strictly sorted lexicographically around index ${i} ("${keys[i - 1]}" vs "${itemId}")`
      );
    }

    if (typeof digest !== 'string' || !SHA256_LOWER_HEX_RE.test(digest)) {
      throw new Error(
        `Manifest "${label}" entry "${itemId}" must be a 64-character lowercase SHA-256 hex digest`
      );
    }

    if (TOPIC_TEST_ITEM_ID_RE.test(itemId)) {
      topicTestCount += 1;
    } else if (MOCK_EXAM_ITEM_ID_RE.test(itemId)) {
      mockExamCount += 1;
    }

    manifest[itemId] = digest;
  }

  if (
    topicTestCount !== EXPECTED_TOPIC_TEST_ACTIVE_ITEMS ||
    mockExamCount !== EXPECTED_MOCK_EXAM_ACTIVE_ITEMS
  ) {
    throw new Error(
      `Manifest "${label}" must contain ${EXPECTED_TOPIC_TEST_ACTIVE_ITEMS} Topic Test items and ${EXPECTED_MOCK_EXAM_ACTIVE_ITEMS} Mock Exam items (found ${topicTestCount} Topic Test and ${mockExamCount} Mock Exam)`
    );
  }

  return manifest;
}

/**
 * Compares computed active item hashes against an expected baseline manifest.
 */
export function checkItemHashManifest(
  actual: ItemHashManifest,
  expected: ItemHashManifest
): ItemHashCheckResult {
  const allIds = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort(
    compareLexicographically
  );
  const mismatches: ItemHashMismatch[] = [];
  const missing: MissingItemHash[] = [];
  const unexpected: UnexpectedItemHash[] = [];

  for (const itemId of allIds) {
    const hasExpected = Object.prototype.hasOwnProperty.call(expected, itemId);
    const hasActual = Object.prototype.hasOwnProperty.call(actual, itemId);

    if (hasExpected && !hasActual) {
      missing.push({ itemId, expectedHash: expected[itemId] });
    } else if (!hasExpected && hasActual) {
      unexpected.push({ itemId, actualHash: actual[itemId] });
    } else if (actual[itemId] !== expected[itemId]) {
      mismatches.push({
        itemId,
        expectedHash: expected[itemId],
        actualHash: actual[itemId],
      });
    }
  }

  return {
    ok: mismatches.length === 0 && missing.length === 0 && unexpected.length === 0,
    checkedCount: allIds.length,
    mismatches,
    missing,
    unexpected,
  };
}

/**
 * Asserts strict byte-for-byte digest equality between computed hashes and a pinned manifest.
 * Throws `ItemHashBaselineMismatchError` containing ONLY item IDs and expected/actual hashes.
 */
export function assertItemHashManifestMatches(
  actual: ItemHashManifest,
  expected: ItemHashManifest,
  label: string
): void {
  const result = checkItemHashManifest(actual, expected);
  if (!result.ok) {
    throw new ItemHashBaselineMismatchError(label, result);
  }
}

/**
 * Resolves the private `introspect-content` directory (via explicit override,
 * `INTROSPECT_PRIVATE_CONTENT_DIR`, `content-private`, or sibling checkout)
 * only when both `topic-tests/` and `mock-exams/` exist.
 */
export function resolveCompletePrivateContentDir(
  repoRoot: string,
  explicitDir?: string | null
): string | null {
  const resolved = resolvePrivateContentDir(repoRoot, explicitDir);
  if (!resolved) return null;
  if (
    !fs.existsSync(path.join(resolved, 'topic-tests')) ||
    !fs.existsSync(path.join(resolved, 'mock-exams'))
  ) {
    return null;
  }
  return resolved;
}

export type RealBankVerificationResult =
  | {
      mode: 'real-verified';
      verifiedItemCount: number;
      counts: ActiveItemHashCounts;
    }
  | {
      mode: 'manifest-integrity-only';
      verifiedItemCount: number;
    };

/**
 * Always validates the committed real manifest's structure and zero-leak invariants.
 * When `introspect-content` is present, also parses all 402 active real items through
 * `loadContentRelease(..., { requireApprovals: false })` and asserts byte-for-byte hash equality.
 * When `introspect-content` is absent (app-only CI), returns `manifest-integrity-only` cleanly
 * without skipping.
 */
export async function verifyRealBankOrManifestIntegrity(options: {
  repoRoot: string;
  realManifestRaw: string;
  privateDir?: string | null;
}): Promise<RealBankVerificationResult> {
  const expectedManifest = parseAndValidateManifestJson(
    options.realManifestRaw,
    'real-item-hashes.json'
  );

  const privateDir =
    options.privateDir !== undefined
      ? options.privateDir
        ? resolveCompletePrivateContentDir(options.repoRoot, options.privateDir)
        : null
      : resolveCompletePrivateContentDir(options.repoRoot);

  if (!privateDir) {
    return {
      mode: 'manifest-integrity-only',
      verifiedItemCount: Object.keys(expectedManifest).length,
    };
  }

  const release = await loadContentRelease({
    dir: path.join(options.repoRoot, 'content'),
    privateDir,
    requireApprovals: false,
  });

  const collected = collectActiveItemHashesFromRelease(release);
  if (
    collected.counts.topicTestForms !== EXPECTED_TOPIC_TEST_FORMS ||
    collected.counts.topicTestActiveItems !== EXPECTED_TOPIC_TEST_ACTIVE_ITEMS ||
    collected.counts.mockExamForms !== EXPECTED_MOCK_EXAM_FORMS ||
    collected.counts.mockExamActiveItems !== EXPECTED_MOCK_EXAM_ACTIVE_ITEMS ||
    collected.counts.totalActiveItems !== EXPECTED_TOTAL_ACTIVE_ITEMS
  ) {
    throw new Error(
      `Real Architect Foundations bank counts drifted: expected ${EXPECTED_TOPIC_TEST_FORMS} Topic Tests (${EXPECTED_TOPIC_TEST_ACTIVE_ITEMS} active) + ${EXPECTED_MOCK_EXAM_FORMS} Mock Exams (${EXPECTED_MOCK_EXAM_ACTIVE_ITEMS} active) = ${EXPECTED_TOTAL_ACTIVE_ITEMS}; found ${collected.counts.topicTestForms} Topic Tests (${collected.counts.topicTestActiveItems} active) + ${collected.counts.mockExamForms} Mock Exams (${collected.counts.mockExamActiveItems} active) = ${collected.counts.totalActiveItems}`
    );
  }

  assertItemHashManifestMatches(
    collected.hashes,
    expectedManifest,
    'real Architect Foundations graded items'
  );

  return {
    mode: 'real-verified',
    verifiedItemCount: collected.counts.totalActiveItems,
    counts: collected.counts,
  };
}
