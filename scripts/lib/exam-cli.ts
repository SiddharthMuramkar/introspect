import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  listRegisteredExamContracts,
  type RegisteredExamContract,
} from '../../src/lib/content/exam-contracts';
import {
  examOfId,
  getExamRegistryEntry,
  normalizeExamCode,
  type ExamCode,
} from '../../src/lib/content/exam-registry';

/**
 * Thrown when a CLI script or evaluation runner is invoked with a valid Exam
 * code that has no registered evaluation set, acceptance catalog, or benchmark
 * turn set for that runner. Never silently falls back to Architect Foundations.
 */
export class UnregisteredEvalSetError extends Error {
  readonly examCode: ExamCode;
  readonly runnerName: string;

  constructor(examCode: ExamCode, runnerName: string, detail?: string) {
    const suffix = detail ? ` ${detail}` : '';
    super(
      `No registered ${runnerName} evaluation set for exam "${examCode}".${suffix}`
    );
    this.name = 'UnregisteredEvalSetError';
    this.examCode = examCode;
    this.runnerName = runnerName;
  }
}

/**
 * Validates and normalizes an optional `--exam` value.
 * - Omitted / null -> `'ccar-f'` (preserves Architect Foundations defaults).
 * - Provided -> strictly normalized via `normalizeExamCode` (throws `UnknownExamCodeError`
 *   on unknown codes or `demo-f` outside test environments).
 */
export function parseExamOption(raw?: string | null): ExamCode {
  if (raw === undefined || raw === null) {
    return 'ccar-f';
  }
  return normalizeExamCode(raw);
}

/**
 * Returns the active registered Exam contract for `examCode` if one exists in
 * this environment, or `null` otherwise (e.g., `ccdv-f` before its contract ships).
 */
export function resolveRegisteredExamContract(
  examCode: ExamCode
): RegisteredExamContract | null {
  return (
    listRegisteredExamContracts().find((contract) => contract.examCode === examCode) ??
    null
  );
}

/**
 * Resolves the public content folder for `examCode`:
 * - Explicit override (`--content-dir` / `dir`) wins when provided.
 * - Otherwise uses `resolveDefaultPublicDirForExam(examCode)` (`content` for `ccar-f`,
 *   `content/courses/<code>` for non-`ccar-f`).
 * - For test-only `demo-f`, falls back to `content/fixtures/demo-f` when
 *   `content/courses/demo-f` does not exist on disk.
 */
export function resolveScriptPublicDirForExam(
  examCode: ExamCode,
  explicitDir?: string | null,
  cwd: string = process.cwd()
): string {
  if (explicitDir && explicitDir.trim().length > 0) {
    return path.resolve(cwd, explicitDir.trim());
  }
  const normalized = normalizeExamCode(examCode);
  const defaultRelDir =
    normalized === 'ccar-f' ? 'content' : path.join('content', 'courses', normalized);
  const canonical = path.resolve(cwd, defaultRelDir);
  if (examCode === 'demo-f' && !fs.existsSync(canonical)) {
    const fixtureDir = path.resolve(cwd, 'content', 'fixtures', 'demo-f');
    if (fs.existsSync(fixtureDir)) {
      return fixtureDir;
    }
  }
  return canonical;
}

/**
 * Returns the local Postgres `active_release` `(singleton_id, exam_id)` pair
 * for `examCode` matching migration `0033`'s check constraint
 * `(singleton_id = 1) = (exam_id = 'ccar-f')`.
 */
export function resolveActiveReleaseRowForExam(examCode: ExamCode): {
  singletonId: number;
  examId: ExamCode;
} {
  const entry = getExamRegistryEntry(examCode);
  return {
    singletonId: entry.liveRowId,
    examId: entry.code,
  };
}

/**
 * Resolves the valid Exam Domain IDs for `examCode` from its registered contract
 * or loaded syllabus, never hardcoding Architect Foundations' `d1`..`d5`.
 */
export function resolveExamDomains(
  examCode: ExamCode,
  syllabusDomains?: ReadonlyArray<{ domain_id: string }>
): string[] {
  const contract = resolveRegisteredExamContract(examCode);
  if (contract && contract.examDomains.length > 0) {
    return contract.examDomains.map((d) => d.domainId);
  }
  if (syllabusDomains && syllabusDomains.length > 0) {
    return syllabusDomains.map((d) => d.domain_id);
  }
  throw new Error(`No Exam Domains are registered or loaded for exam "${examCode}".`);
}

interface RawManifestYaml {
  syllabus?: string;
  lessons?: unknown[];
  shared_lessons?: string;
}

interface RawSharedLessonsYaml {
  shared_lessons?: Array<{
    lesson_id?: string;
    topic_id?: string;
  }>;
}

interface RawSyllabusYaml {
  topics?: Array<{
    topic_id?: string;
    domain_id?: string;
  }>;
}

interface RawLessonHeaderYaml {
  lesson_id?: string;
  topic_id?: string;
}

function readYamlFile<T>(filePath: string): T {
  return parseYaml(fs.readFileSync(filePath, 'utf8')) as T;
}

/**
 * Discovers all Lesson IDs belonging to an Exam from its `release-manifest.yaml`
 * and optional `shared-lessons.yaml` (supporting both unprefixed `ccar-f` IDs
 * and prefixed IDs such as `ccdvf-`, `ccarp-`, `ccdvp-`, `demof-`).
 *
 * Returns a deduplicated, lexicographically sorted array of Lesson IDs.
 */
export function discoverManifestLessonIds(contentDir: string): string[] {
  const resolvedDir = path.resolve(contentDir);
  const manifestPath = path.join(resolvedDir, 'release-manifest.yaml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing release-manifest.yaml in "${resolvedDir}".`);
  }

  const manifest = readYamlFile<RawManifestYaml>(manifestPath);
  const lessonIds = new Set<string>();

  for (const relEntry of manifest.lessons ?? []) {
    if (typeof relEntry !== 'string' || !relEntry.trim()) continue;
    const lessonPath = path.resolve(resolvedDir, relEntry);
    if (fs.existsSync(lessonPath)) {
      const parsed = readYamlFile<RawLessonHeaderYaml>(lessonPath);
      if (typeof parsed?.lesson_id === 'string' && parsed.lesson_id.trim()) {
        lessonIds.add(parsed.lesson_id.trim());
        continue;
      }
    }
    const base = path.basename(relEntry).replace(/\.ya?ml$/i, '');
    if (base) lessonIds.add(base);
  }

  if (typeof manifest.shared_lessons === 'string' && manifest.shared_lessons.trim()) {
    const sharedPath = path.resolve(resolvedDir, manifest.shared_lessons);
    if (fs.existsSync(sharedPath)) {
      const shared = readYamlFile<RawSharedLessonsYaml>(sharedPath);
      for (const entry of shared?.shared_lessons ?? []) {
        if (typeof entry?.lesson_id === 'string' && entry.lesson_id.trim()) {
          lessonIds.add(entry.lesson_id.trim());
        }
      }
    }
  }

  return [...lessonIds].sort();
}

/**
 * Resolves `lessonId -> domainId` strictly from the Exam's `syllabus.yaml`,
 * `release-manifest.yaml`, and optional `shared-lessons.yaml` (never parsing
 * `topic-<n>-` from Lesson filenames).
 */
export function loadExamLessonDomainMap(contentDir: string): Map<string, string> {
  const resolvedDir = path.resolve(contentDir);
  const manifestPath = path.join(resolvedDir, 'release-manifest.yaml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing release-manifest.yaml in "${resolvedDir}".`);
  }
  const manifest = readYamlFile<RawManifestYaml>(manifestPath);
  const syllabusRel =
    typeof manifest.syllabus === 'string' && manifest.syllabus.trim()
      ? manifest.syllabus.trim()
      : 'syllabus.yaml';
  const syllabusPath = path.resolve(resolvedDir, syllabusRel);
  if (!fs.existsSync(syllabusPath)) {
    throw new Error(`Missing syllabus file "${syllabusRel}" in "${resolvedDir}".`);
  }
  const syllabus = readYamlFile<RawSyllabusYaml>(syllabusPath);
  const domainByTopicId = new Map<string, string>();
  for (const topic of syllabus?.topics ?? []) {
    if (
      typeof topic?.topic_id === 'string' &&
      topic.topic_id.trim() &&
      typeof topic?.domain_id === 'string' &&
      topic.domain_id.trim()
    ) {
      domainByTopicId.set(topic.topic_id.trim(), topic.domain_id.trim());
    }
  }

  const domainByLessonId = new Map<string, string>();

  for (const relEntry of manifest.lessons ?? []) {
    if (typeof relEntry !== 'string' || !relEntry.trim()) continue;
    const lessonPath = path.resolve(resolvedDir, relEntry);
    if (!fs.existsSync(lessonPath)) continue;
    const parsed = readYamlFile<RawLessonHeaderYaml>(lessonPath);
    const lessonId =
      typeof parsed?.lesson_id === 'string' && parsed.lesson_id.trim()
        ? parsed.lesson_id.trim()
        : path.basename(relEntry).replace(/\.ya?ml$/i, '');
    const topicId = typeof parsed?.topic_id === 'string' ? parsed.topic_id.trim() : '';
    const domainId = topicId ? domainByTopicId.get(topicId) : undefined;
    if (lessonId && domainId) {
      domainByLessonId.set(lessonId, domainId);
    }
  }

  if (typeof manifest.shared_lessons === 'string' && manifest.shared_lessons.trim()) {
    const sharedPath = path.resolve(resolvedDir, manifest.shared_lessons);
    if (fs.existsSync(sharedPath)) {
      const shared = readYamlFile<RawSharedLessonsYaml>(sharedPath);
      for (const entry of shared?.shared_lessons ?? []) {
        const lessonId = typeof entry?.lesson_id === 'string' ? entry.lesson_id.trim() : '';
        const topicId = typeof entry?.topic_id === 'string' ? entry.topic_id.trim() : '';
        const domainId = topicId ? domainByTopicId.get(topicId) : undefined;
        if (lessonId && domainId) {
          domainByLessonId.set(lessonId, domainId);
        }
      }
    }
  }

  return domainByLessonId;
}

/**
 * Resolves the on-disk YAML path for `lessonId` inside an Exam's public content
 * folder (consulting `release-manifest.yaml`, then `shared-lessons.yaml` -> Home
 * Exam public folder when the Lesson is shared from another Exam).
 */
export function resolveLessonYamlPathForExam(
  lessonId: string,
  contentDir: string,
  repoRoot: string = process.cwd()
): string {
  const resolvedDir = path.resolve(contentDir);
  const manifestPath = path.join(resolvedDir, 'release-manifest.yaml');
  if (fs.existsSync(manifestPath)) {
    const manifest = readYamlFile<RawManifestYaml>(manifestPath);
    for (const relEntry of manifest.lessons ?? []) {
      if (typeof relEntry !== 'string' || !relEntry.trim()) continue;
      const candidate = path.resolve(resolvedDir, relEntry);
      if (!fs.existsSync(candidate)) continue;
      if (path.basename(candidate) === `${lessonId}.yaml`) {
        return candidate;
      }
      const parsed = readYamlFile<RawLessonHeaderYaml>(candidate);
      if (parsed?.lesson_id === lessonId) {
        return candidate;
      }
    }

    if (typeof manifest.shared_lessons === 'string' && manifest.shared_lessons.trim()) {
      const sharedPath = path.resolve(resolvedDir, manifest.shared_lessons);
      if (fs.existsSync(sharedPath)) {
        const shared = readYamlFile<RawSharedLessonsYaml>(sharedPath);
        const isShared = (shared?.shared_lessons ?? []).some(
          (entry) => entry?.lesson_id === lessonId
        );
        if (isShared) {
          const homeExam = examOfId(lessonId);
          const homeDir = resolveScriptPublicDirForExam(homeExam, undefined, repoRoot);
          if (path.resolve(homeDir) !== resolvedDir) {
            return resolveLessonYamlPathForExam(lessonId, homeDir, repoRoot);
          }
        }
      }
    }
  }

  // Direct fallback inside `<contentDir>/lessons` for minimal test fixtures without manifests
  const lessonsDir = path.join(resolvedDir, 'lessons');
  if (fs.existsSync(lessonsDir)) {
    for (const rel of fs.readdirSync(lessonsDir, { recursive: true, encoding: 'utf8' })) {
      if (path.basename(rel) === `${lessonId}.yaml`) {
        return path.join(lessonsDir, rel);
      }
    }
  }

  throw new Error(`No Lesson file found for "${lessonId}" under "${resolvedDir}".`);
}
