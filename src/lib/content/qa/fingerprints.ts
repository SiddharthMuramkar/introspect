import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  getExamRegistryEntry,
  isRegisteredExamCode,
  type ExamCode,
} from '@/lib/content/exam-registry';
import { computeCanonicalSha256 } from '@/lib/content/hash';
import type { NearDuplicatePairFlag } from './types';

export const CANONICAL_EXAM_GUIDE_SAMPLE_COUNT = 12 as const;

/**
 * Returns the default auto-discovered relative paths (YAML, then JSON) under `--private-dir`
 * for an exam's sample-question fingerprints:
 * - `ccar-f`: `fingerprints/exam-guide-v1.2-samples.{yaml,json}` (unchanged)
 * - non-`ccar-f` exam `<code>`: `fingerprints/exam-guide-<code>-samples.{yaml,json}`
 */
export function getDefaultSampleFingerprintRelPaths(
  examCode: ExamCode = 'ccar-f'
): readonly [string, string] {
  const stem =
    examCode === 'ccar-f' ? 'exam-guide-v1.2-samples' : `exam-guide-${examCode}-samples`;
  return [
    path.join('fingerprints', `${stem}.yaml`),
    path.join('fingerprints', `${stem}.json`),
  ] as const;
}
export const DEFAULT_SHINGLE_SIZE = 3 as const;
export const DEFAULT_SAMPLE_JACCARD_THRESHOLD = 0.5 as const;
export const DEFAULT_SAMPLE_CONTAINMENT_THRESHOLD = 0.7 as const;
export const DEFAULT_NEAR_DUPLICATE_JACCARD_THRESHOLD = 0.55 as const;

export const SampleQuestionFingerprintSchema = z
  .object({
    sample_id: z.string().trim().min(1),
    stem_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    full_text_sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    shingle_size: z.number().int().min(2).max(6).default(DEFAULT_SHINGLE_SIZE),
    shingle_hashes: z.array(z.string().trim().min(8)).default([]),
    overlap_threshold: z.number().min(0.2).max(DEFAULT_SAMPLE_JACCARD_THRESHOLD).optional(),
  })
  .strict();

export type SampleQuestionFingerprint = z.infer<typeof SampleQuestionFingerprintSchema>;

export const SampleFingerprintsFileSchema = z.union([
  z.array(SampleQuestionFingerprintSchema),
  z
    .object({
      schema_version: z.literal(1).optional(),
      guide: z.string().trim().min(1).optional(),
      samples: z.array(SampleQuestionFingerprintSchema),
    })
    .strict(),
  z
    .object({
      schema_version: z.literal(1).optional(),
      guide: z.string().trim().min(1).optional(),
      fingerprints: z.array(SampleQuestionFingerprintSchema),
    })
    .strict(),
]);

/**
 * Infers a human-readable guide label from a sample-question fingerprints filename stem
 * when the optional `guide` field is omitted:
 * - `exam-guide-v1.2-samples` → `Exam Guide v1.2`
 * - `exam-guide-<code>-samples` → registered exam code/label (or `<code>` if unregistered)
 */
export function inferGuideLabelFromFingerprintPath(filePath: string): string {
  const base = path.basename(filePath);
  const stem = base.replace(/\.(?:yaml|yml|json)$/i, '');
  if (stem === 'exam-guide-v1.2-samples') {
    return 'Exam Guide v1.2';
  }
  const examMatch = /^exam-guide-([a-z0-9-]+)-samples$/i.exec(stem);
  if (examMatch) {
    const code = examMatch[1].toLowerCase();
    if (isRegisteredExamCode(code)) {
      const entry = getExamRegistryEntry(code);
      return `${entry.code} (${entry.shortName})`;
    }
    return code;
  }
  return stem || 'Exam Guide';
}

export interface SampleFingerprintScanSet {
  guideLabel: string;
  fingerprints: ReadonlyArray<SampleQuestionFingerprint>;
  /** Optional resolved file path (never emitted in safe-aggregate reports). */
  filePath?: string;
}

export interface LoadedSampleFingerprintsFile {
  fingerprints: SampleQuestionFingerprint[];
  guide?: string;
  guideLabel: string;
  filePath: string;
}

/**
 * Normalizes prose/markdown for deterministic duplicate & sample-question fingerprinting:
 * - lowercases text
 * - strips markdown links, formatting symbols, and punctuation
 * - collapses whitespace to single spaces
 */
export function normalizeQaText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-z0-9_-]*/gi, ' ').replace(/```/g, ' '))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[^a-z0-9_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeTextFingerprint(raw: string): string {
  const normalized = normalizeQaText(raw);
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function extractWordShingles(raw: string, k: number = DEFAULT_SHINGLE_SIZE): string[] {
  const normalized = normalizeQaText(raw);
  if (!normalized) return [];
  const words = normalized.split(' ').filter(Boolean);
  if (words.length <= k) {
    return [words.join(' ')];
  }
  const shingles = new Set<string>();
  for (let i = 0; i <= words.length - k; i++) {
    shingles.add(words.slice(i, i + k).join(' '));
  }
  return [...shingles];
}

export function hashShingle(shingle: string): string {
  return crypto.createHash('sha256').update(shingle, 'utf8').digest('hex').slice(0, 16);
}

export function computeShingleHashes(raw: string, k: number = DEFAULT_SHINGLE_SIZE): string[] {
  return extractWordShingles(raw, k).map(hashShingle);
}

export function createSampleFingerprint(
  sampleId: string,
  stemText: string,
  options?: {
    shingleSize?: number;
    fullText?: string;
    overlapThreshold?: number;
  }
): SampleQuestionFingerprint {
  const shingleSize = options?.shingleSize ?? DEFAULT_SHINGLE_SIZE;
  return {
    sample_id: sampleId,
    stem_sha256: computeTextFingerprint(stemText),
    ...(options?.fullText ? { full_text_sha256: computeTextFingerprint(options.fullText) } : {}),
    shingle_size: shingleSize,
    shingle_hashes: computeShingleHashes(stemText, shingleSize),
    ...(options?.overlapThreshold !== undefined
      ? { overlap_threshold: options.overlapThreshold }
      : {}),
  };
}

export interface CanonicalSampleFingerprintsValidation {
  ok: boolean;
  distinctCount: number;
  digestSha256: string | null;
  errors: string[];
}

/**
 * Computes the canonical SHA-256 digest over a set of Exam Guide v1.2 sample fingerprints
 * (sorted deterministically by sample_id, excluding raw sample text).
 */
export function computeCanonicalSampleFingerprintsDigest(
  fingerprints: ReadonlyArray<SampleQuestionFingerprint>
): string {
  const normalized = [...fingerprints]
    .map((fp) => ({
      sample_id: fp.sample_id,
      stem_sha256: fp.stem_sha256,
      full_text_sha256: fp.full_text_sha256 ?? null,
      shingle_size: fp.shingle_size ?? DEFAULT_SHINGLE_SIZE,
      shingle_hashes: [...new Set(fp.shingle_hashes)].sort(),
      ...(fp.overlap_threshold !== undefined
        ? { overlap_threshold: fp.overlap_threshold }
        : {}),
    }))
    .sort((a, b) => (a.sample_id < b.sample_id ? -1 : a.sample_id > b.sample_id ? 1 : 0));
  return computeCanonicalSha256({
    canonical_count: normalized.length,
    samples: normalized,
  });
}

/**
 * Computes the immutable release binding digest linking an exact content release
 * (`manifestHash`) to the verified 12-fingerprint canonical Exam Guide v1.2 set.
 */
export function computeSampleFingerprintsReleaseBinding(
  manifestHash: string,
  fingerprintsDigestSha256: string,
  distinctCount: number
): string {
  return computeCanonicalSha256({
    manifest_hash: manifestHash,
    sample_fingerprints_digest_sha256: fingerprintsDigestSha256,
    sample_fingerprints_checked: distinctCount,
  });
}

/**
 * Strictly validates that the canonical sample-question fingerprints prerequisite is met:
 * EXACTLY `requiredCount` (default 12 for `ccar-f`) distinct sample_ids, distinct
 * stem_sha256 digests, and non-empty shingle_hashes on every entry.
 */
export function validateCanonicalSampleFingerprints(
  fingerprints: ReadonlyArray<SampleQuestionFingerprint>,
  options?: { requiredCount?: number; label?: string }
): CanonicalSampleFingerprintsValidation {
  const requiredCount = options?.requiredCount ?? CANONICAL_EXAM_GUIDE_SAMPLE_COUNT;
  const label = options?.label ?? 'Exam Guide v1.2';
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const seenHashes = new Set<string>();

  for (let i = 0; i < fingerprints.length; i++) {
    const fp = fingerprints[i];
    if (seenIds.has(fp.sample_id)) {
      errors.push(`Duplicate ${label} sample_id "${fp.sample_id}"`);
    }
    seenIds.add(fp.sample_id);

    if (!/^[a-f0-9]{64}$/.test(fp.stem_sha256)) {
      errors.push(`Invalid stem_sha256 digest on sample "${fp.sample_id}"`);
    } else if (seenHashes.has(fp.stem_sha256)) {
      errors.push(
        `Duplicate ${label} stem_sha256 digest on sample "${fp.sample_id}" (${requiredCount} distinct canonical fingerprints required)`
      );
    }
    seenHashes.add(fp.stem_sha256);

    if (!Array.isArray(fp.shingle_hashes) || fp.shingle_hashes.length === 0) {
      errors.push(
        `${label} sample fingerprint "${fp.sample_id}" is missing non-empty shingle_hashes`
      );
    }
  }

  const distinctCount = Math.min(seenIds.size, seenHashes.size);
  if (fingerprints.length !== requiredCount || distinctCount !== requiredCount) {
    errors.push(
      `Full-release QA requires exactly ${requiredCount} distinct canonical ${label} sample fingerprints, found ${distinctCount} (${fingerprints.length} total)`
    );
  }

  const ok = errors.length === 0;
  return {
    ok,
    distinctCount,
    digestSha256: ok ? computeCanonicalSampleFingerprintsDigest(fingerprints) : null,
    errors,
  };
}

export async function loadSampleFingerprintsFileWithMetadata(
  filePath: string
): Promise<LoadedSampleFingerprintsFile> {
  const raw = await fs.readFile(filePath, 'utf8');
  const parsed: unknown = filePath.endsWith('.json')
    ? JSON.parse(raw)
    : parseYaml(raw, { uniqueKeys: true });

  const validated = SampleFingerprintsFileSchema.safeParse(parsed);
  if (!validated.success) {
    const details = validated.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid sample fingerprints file "${filePath}": ${details}`);
  }

  if (Array.isArray(validated.data)) {
    return {
      fingerprints: validated.data,
      guideLabel: inferGuideLabelFromFingerprintPath(filePath),
      filePath,
    };
  }
  const guide = validated.data.guide;
  const fingerprints =
    'samples' in validated.data ? validated.data.samples : validated.data.fingerprints;
  return {
    fingerprints,
    ...(guide !== undefined ? { guide } : {}),
    guideLabel: guide ?? inferGuideLabelFromFingerprintPath(filePath),
    filePath,
  };
}

export async function loadSampleFingerprintsFile(
  filePath: string
): Promise<SampleQuestionFingerprint[]> {
  const loaded = await loadSampleFingerprintsFileWithMetadata(filePath);
  return loaded.fingerprints;
}

export interface FingerprintCandidateItem {
  itemId: string;
  bank: 'topic_test' | 'mock_exam' | 'concept_check';
  stem: string;
  options?: string[];
  retired?: boolean;
}

export interface ExactDuplicateMatch {
  fingerprint: string;
  itemIds: string[];
  banks: string[];
}

export interface DuplicateOptionMatch {
  itemId: string;
  duplicateNormalizedText: string;
}

export interface ExamGuideSampleMatch {
  itemId: string;
  sampleId: string;
  guideLabel: string;
  matchKind: 'exact_sha256' | 'shingle_overlap';
  jaccard?: number;
  containment?: number;
}

export interface DuplicateAndSampleScanResult {
  exactDuplicates: ExactDuplicateMatch[];
  duplicateOptions: DuplicateOptionMatch[];
  sampleMatches: ExamGuideSampleMatch[];
  nearDuplicates: NearDuplicatePairFlag[];
}

function computeSetOverlap(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>
): { intersection: number; jaccard: number; containment: number } {
  if (a.size === 0 || b.size === 0) {
    return { intersection: 0, jaccard: 0, containment: 0 };
  }
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const val of smaller) {
    if (larger.has(val)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const containment = intersection / smaller.size;
  return { intersection, jaccard, containment };
}

export function detectDuplicateAndSampleMatches(
  items: ReadonlyArray<FingerprintCandidateItem>,
  options?: {
    sampleFingerprints?: ReadonlyArray<SampleQuestionFingerprint>;
    defaultGuideLabel?: string;
    sampleFingerprintSets?: ReadonlyArray<SampleFingerprintScanSet>;
    nearDuplicateThreshold?: number;
  }
): DuplicateAndSampleScanResult {
  const sampleFingerprints = options?.sampleFingerprints ?? [];
  const defaultGuideLabel = options?.defaultGuideLabel ?? 'Exam Guide v1.2';
  const scanSets: SampleFingerprintScanSet[] = [
    ...(sampleFingerprints.length > 0
      ? [{ guideLabel: defaultGuideLabel, fingerprints: sampleFingerprints }]
      : []),
    ...(options?.sampleFingerprintSets ?? []),
  ];
  const nearThreshold =
    options?.nearDuplicateThreshold ?? DEFAULT_NEAR_DUPLICATE_JACCARD_THRESHOLD;

  const exactDuplicates: ExactDuplicateMatch[] = [];
  const duplicateOptions: DuplicateOptionMatch[] = [];
  const sampleMatches: ExamGuideSampleMatch[] = [];
  const nearDuplicates: NearDuplicatePairFlag[] = [];

  // Precompute normalized hashes & default 3-gram shingle sets
  const byStemHash = new Map<string, Array<{ itemId: string; bank: string }>>();
  const nearCandidateItems: Array<{
    itemId: string;
    bank: FingerprintCandidateItem['bank'];
    stemHash: string;
    shingles: Set<string>;
  }> = [];

  // Cache per shingle size for sample comparisons across all scanned guides
  const sampleShingleSets = scanSets.flatMap((set) =>
    set.fingerprints.map((fp) => ({
      guideLabel: set.guideLabel,
      fp,
      shingles: new Set(fp.shingle_hashes),
    }))
  );

  for (const item of items) {
    const stemHash = computeTextFingerprint(item.stem);
    const fullText =
      item.options && item.options.length > 0
        ? `${item.stem} ${item.options.join(' ')}`
        : item.stem;
    const fullHash = computeTextFingerprint(fullText);

    // 1. Check duplicate options within the same item
    if (item.options && item.options.length > 1) {
      const seenOpts = new Set<string>();
      for (const optText of item.options) {
        const normOpt = normalizeQaText(optText);
        if (normOpt && seenOpts.has(normOpt)) {
          duplicateOptions.push({
            itemId: item.itemId,
            duplicateNormalizedText: normOpt,
          });
        }
        seenOpts.add(normOpt);
      }
    }

    // 2. Track exact duplicates and near-duplicate candidates across all ACTIVE items
    //    (including concept_check; retired items are still checked against sample fingerprints below)
    if (!item.retired) {
      const bucket = byStemHash.get(stemHash) ?? [];
      bucket.push({ itemId: item.itemId, bank: item.bank });
      byStemHash.set(stemHash, bucket);

      nearCandidateItems.push({
        itemId: item.itemId,
        bank: item.bank,
        stemHash,
        shingles: new Set(computeShingleHashes(item.stem, DEFAULT_SHINGLE_SIZE)),
      });
    }

    // 3. Compare against all scanned Exam Guide sample-question fingerprint sets
    const shingleCacheBySize = new Map<number, Set<string>>();
    for (const { guideLabel, fp, shingles: sampleShingles } of sampleShingleSets) {
      if (
        stemHash === fp.stem_sha256 ||
        (fp.full_text_sha256 && fullHash === fp.full_text_sha256)
      ) {
        sampleMatches.push({
          itemId: item.itemId,
          sampleId: fp.sample_id,
          guideLabel,
          matchKind: 'exact_sha256',
          jaccard: 1,
          containment: 1,
        });
        continue;
      }

      if (sampleShingles.size > 0) {
        const size = fp.shingle_size ?? DEFAULT_SHINGLE_SIZE;
        let itemShingles = shingleCacheBySize.get(size);
        if (!itemShingles) {
          itemShingles = new Set(computeShingleHashes(item.stem, size));
          shingleCacheBySize.set(size, itemShingles);
        }

        const { jaccard, containment } = computeSetOverlap(itemShingles, sampleShingles);
        const minSize = Math.min(itemShingles.size, sampleShingles.size);
        const jaccardGate = fp.overlap_threshold ?? DEFAULT_SAMPLE_JACCARD_THRESHOLD;
        const containmentGate =
          fp.overlap_threshold !== undefined
            ? Math.min(0.95, fp.overlap_threshold + 0.15)
            : DEFAULT_SAMPLE_CONTAINMENT_THRESHOLD;

        if (jaccard >= jaccardGate || (minSize >= 4 && containment >= containmentGate)) {
          sampleMatches.push({
            itemId: item.itemId,
            sampleId: fp.sample_id,
            guideLabel,
            matchKind: 'shingle_overlap',
            jaccard: Number(jaccard.toFixed(4)),
            containment: Number(containment.toFixed(4)),
          });
        }
      }
    }
  }

  for (const [fingerprint, entries] of byStemHash) {
    if (entries.length > 1) {
      exactDuplicates.push({
        fingerprint,
        itemIds: entries.map((e) => e.itemId),
        banks: [...new Set(entries.map((e) => e.bank))],
      });
    }
  }

  // 4. Fast inverted-index candidate generation + exact Jaccard near-duplicate check
  const invertedIndex = new Map<string, number[]>();
  for (let i = 0; i < nearCandidateItems.length; i++) {
    for (const sh of nearCandidateItems[i].shingles) {
      const list = invertedIndex.get(sh);
      if (list) list.push(i);
      else invertedIndex.set(sh, [i]);
    }
  }

  // Generate candidate pairs using selective shingles (skipping ubiquitous boilerplate shingles),
  // then evaluate EXACT Jaccard similarity over full shingle sets so common words never under-count.
  const maxPostingSize = Math.max(40, Math.floor(nearCandidateItems.length * 0.25));
  const candidatePairs = new Set<string>();
  for (const indices of invertedIndex.values()) {
    if (indices.length < 2 || indices.length > maxPostingSize) continue;
    for (let a = 0; a < indices.length; a++) {
      for (let b = a + 1; b < indices.length; b++) {
        candidatePairs.add(`${indices[a]}:${indices[b]}`);
      }
    }
  }

  for (const key of candidatePairs) {
    const [iStr, jStr] = key.split(':');
    const itemA = nearCandidateItems[Number(iStr)];
    const itemB = nearCandidateItems[Number(jStr)];
    if (itemA.stemHash === itemB.stemHash) continue; // already reported as exact duplicate
    // Skip (concept_check, concept_check) near-duplicates; check (graded, graded) and cross-bank (concept_check, graded)
    if (itemA.bank === 'concept_check' && itemB.bank === 'concept_check') continue;

    const { jaccard } = computeSetOverlap(itemA.shingles, itemB.shingles);
    if (jaccard >= nearThreshold) {
      nearDuplicates.push({
        itemA: itemA.itemId,
        itemB: itemB.itemId,
        similarity: Number(jaccard.toFixed(4)),
      });
    }
  }

  return {
    exactDuplicates,
    duplicateOptions,
    sampleMatches,
    nearDuplicates,
  };
}
