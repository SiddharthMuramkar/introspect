import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { z } from 'zod';
import { makeInlineSurfaceId, makeStageSurfaceId } from '@/lib/a2ui/surface-ids';
import {
  getExamContract,
  hasExamContract,
  resolveHomeGuideMetadata,
  type ExamContract,
} from './exam-contracts';
import { examOfId, normalizeExamCode, type ExamCode } from './exam-registry';
import {
  CopyCheckedFactSchema,
  SharedLessonExamAnswersDocumentSchema,
  SharedLessonsDocumentSchema,
  applySharedLessonSentences,
  buildCourseFitJson,
  computeSharedLessonApprovalSha256,
  isGuideSectionKey,
  normalizeSharedLessonEntry,
  normalizeSharedLessonExamAnswersMap,
  stripHomeGuideFromCheckedFacts,
  validateSharedLessonExamAnswerCoverage,
  type AppliedSharedLessonResult,
  type CopyCheckedFactDocument,
  type CourseFitJson,
  type NormalizedSharedLessonEntry,
  type SharedLessonEntry,
} from './shared-lessons';
import {
  computeCanonicalSha256,
  computeItemContentSha256,
  computeLessonBundleSha256,
  computeReleaseManifestHash,
  computeWidgetAssetSha256,
} from './hash';
import {
  ApprovalsLedgerSchema,
  ExamWordsDocumentSchema,
  GuideDifferencesDocumentSchema,
  LessonSchema,
  MockExamManifestSchema,
  MockScenarioSchema,
  QuestionDifferencesDocumentSchema,
  ReleaseManifestSchema,
  SyllabusSchema,
  TopicTestSchema,
  WidgetAssetSchema,
  compareExamWords,
  validateEntityIdForExam,
  validateWidgetSurfaceKeyLength,
  type BlindSolveRecordDocument,
  type ClosedEntityIdKind,
  type ContentApprovalDocument,
  type ExamWordEntryDocument,
  type GuideDifferenceEntryDocument,
  type LessonDocument,
  type MockExamItemDocument,
  type MockScenarioDocument,
  type ReleaseManifestDocument,
  type ResolvedMockExamDocument,
  type SyllabusDocument,
  type TopicTestDocument,
  type TopicTestItemDocument,
  type WidgetAssetDocument,
} from './schemas';

export function computeScenarioContentSha256(scenario: {
  scenario_id: string;
  archetype: string;
  title: string;
  body_markdown: string;
  artifacts: unknown[];
  source_refs: unknown[];
  display_order: number;
}): string {
  return computeCanonicalSha256({
    scenario_id: scenario.scenario_id,
    archetype: scenario.archetype,
    title: scenario.title,
    body_markdown: scenario.body_markdown,
    artifacts: scenario.artifacts,
    source_refs: scenario.source_refs,
    display_order: scenario.display_order,
  });
}

export class ContentValidationError extends Error {
  readonly issues: string[];

  constructor(message: string, issues: string[] = []) {
    super(issues.length > 0 ? `${message}:\n- ${issues.join('\n- ')}` : message);
    this.name = 'ContentValidationError';
    this.issues = issues;
  }
}

export interface LoadedWidgetAsset {
  asset: WidgetAssetDocument;
  contentSha256: string;
  sourcePath: string;
}

/**
 * A Shared Lesson copied into this exam's release (#207). The bundle's `lesson`, `assets` and
 * `contentSha256` stay the unchanged Home Lesson; everything exam-specific lives here.
 */
export interface LoadedSharedLessonCopy {
  /** `examOfId(lesson_id)`; always differs from the release's exam. */
  homeExamId: ExamCode;
  /** The normalized `shared-lessons` entry (placement, skills, sentences, guardrails). */
  entry: SharedLessonEntry;
  /** What publish stores in `lessons.course_fit_json`. */
  courseFit: CourseFitJson;
  /**
   * The Home Lesson with `sentences` applied, `task_statement_ids` replaced by `entry.skills`,
   * this exam's `topic_id`/`display_order`/`out_of_scope_guardrails`, and `checked_facts` reduced
   * to the retained facts with Home-guide `sources`/`official_url` stripped (copy-aware shape).
   * Use it for every check that reads Lesson text; never persist or hash it.
   */
  effectiveLesson: LessonDocument;
  /** `checked_facts` ids removed by `fact: { leave_out: true }`. */
  leftOutFactIds: string[];
  /** Exact span-tracking output of `applySharedLessonSentences` for exam-mention scanning. */
  appliedResult: AppliedSharedLessonResult;
}

export function buildLoadedSharedLessonCopy(params: {
  homeExamId: ExamCode;
  homeLesson: LessonDocument;
  entry: SharedLessonEntry;
  homeGuide: { docSlug: string; url: string | null };
}): { sharedCopy: LoadedSharedLessonCopy; errors: string[] } {
  const normalizedEntry = normalizeSharedLessonEntry(params.entry);
  const applied = applySharedLessonSentences(params.homeLesson, normalizedEntry.sentences, {
    mode: 'strict',
  });
  const errors = [...applied.errors];

  let strippedFacts: CopyCheckedFactDocument[] | undefined;
  if (params.homeLesson.checked_facts !== undefined) {
    const rawRetained = applied.retainedFacts.map((r) => r.fact);
    strippedFacts = stripHomeGuideFromCheckedFacts(rawRetained, {
      homeGuideDocSlug: params.homeGuide.docSlug,
      homeGuideUrl: params.homeGuide.url,
    });
    for (const fact of strippedFacts) {
      const parsed = CopyCheckedFactSchema.safeParse(fact);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ');
        errors.push(
          `Copied Lesson "${params.homeLesson.lesson_id}" checked_facts "${fact.id}" failed copy-aware validation: ${issues}`
        );
      }
    }
  }

  const effectiveLesson: LessonDocument = {
    ...applied.lesson,
    topic_id: normalizedEntry.topic_id,
    display_order: normalizedEntry.display_order,
    task_statement_ids: [...normalizedEntry.skills],
    out_of_scope_guardrails: [...(normalizedEntry.out_of_scope_guardrails ?? [])],
    core_source_refs: applied.lesson.core_source_refs.filter(
      (ref) => !isGuideSectionKey(ref.ref_value, params.homeGuide.docSlug)
    ),
    teaching_beats: applied.lesson.teaching_beats.map((beat) => ({
      ...beat,
      ...(beat.pinned_source_refs
        ? {
            pinned_source_refs: beat.pinned_source_refs.filter(
              (key) => !isGuideSectionKey(key, params.homeGuide.docSlug)
            ),
          }
        : {}),
    })),
    ...(strippedFacts !== undefined
      ? {
          checked_facts: strippedFacts as unknown as LessonDocument['checked_facts'],
        }
      : {}),
  };

  return {
    sharedCopy: {
      homeExamId: params.homeExamId,
      entry: normalizedEntry,
      courseFit: buildCourseFitJson(normalizedEntry),
      effectiveLesson,
      leftOutFactIds: applied.leftOutFactIds,
      appliedResult: applied,
    },
    errors,
  };
}

export interface LoadedLessonBundle {
  lesson: LessonDocument;
  assets: LoadedWidgetAsset[];
  contentSha256: string;
  sourcePath: string;
  /** Set only on a Shared Lesson copy. */
  sharedCopy?: LoadedSharedLessonCopy;
}

export interface LoadedContentRelease {
  manifest: ReleaseManifestDocument;
  manifestHash: string;
  syllabus: SyllabusDocument;
  lessons: LoadedLessonBundle[];
  topicTests: TopicTestDocument[];
  mockExams: ResolvedMockExamDocument[];
  approvals: ContentApprovalDocument[];
  blindSolveReviews: BlindSolveRecordDocument[];
  itemHashes: Map<string, string>;
  scenarioHashes: Map<string, string>;
  guideDifferences?: GuideDifferenceEntryDocument[];
  examWords?: ExamWordEntryDocument[];
  questionDifferences?: Record<string, string>;
  /** Normalized `shared-lessons` entries sorted by `lesson_id` (omitted when absent). */
  sharedLessons?: NormalizedSharedLessonEntry[];
  /** Canonical ID-only `entry_to_items` coverage map for `exam_answer: true` entries (omitted when absent). */
  sharedLessonExamAnswers?: Record<string, string[]>;
  /** Persisted DB `task_statements.learner_label` values (excluded from `syllabus` and `manifest_hash`). */
  taskStatementLearnerLabels?: Record<string, string>;
}

export interface LoadContentReleaseOptions {
  /** Primary content directory containing release-manifest.yaml and public Course YAML. */
  dir: string;
  /** Optional private graded-content directory containing topic-tests, mock-exams, approvals. */
  privateDir?: string;
  /** Optional direct override for a Home exam's public content folder (`--home-public-dir`). */
  homePublicDir?: string;
  /** Optional override for the directory containing per-exam sibling course folders (`--courses-dir`). */
  coursesDir?: string;
  /** Enforce exact-revision approval hashes for every Lesson (+ assets) and graded item (default true). */
  requireApprovals?: boolean;
  /** Validate ONLY public Course YAML (syllabus, lessons, widget assets), skipping private graded banks & approvals. */
  publicOnly?: boolean;
  /** Optional test-only exam contract override DI (e.g., Scenario-enabled `demo-f` contract). */
  examContractOverride?: ExamContract;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isFile();
  } catch {
    return false;
  }
}

export function assertRelativePathHasNoEscape(rawPath: string, label: string): void {
  if (rawPath.includes('\0')) {
    throw new ContentValidationError(`Invalid NUL byte in ${label} path`);
  }
  if (!path.isAbsolute(rawPath)) {
    const normalized = path.normalize(rawPath);
    if (normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
      throw new ContentValidationError(
        `Path traversal rejected for ${label}: relative path "${rawPath}" escapes working directory`
      );
    }
  }
}

/**
 * Enforces strict path containment using BOTH lexical resolution AND `fs.realpath`
 * canonicalization so neither `..` traversal nor symlinks can escape `rootDir`.
 */
export async function assertPathStrictlyContained(
  rootDir: string,
  candidatePath: string,
  label = 'content file'
): Promise<string> {
  if (candidatePath.includes('\0') || rootDir.includes('\0')) {
    throw new ContentValidationError(`Invalid NUL byte in ${label} path`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(resolvedRoot, candidatePath);
  const lexicalRel = path.relative(resolvedRoot, resolvedCandidate);
  if (
    lexicalRel === '..' ||
    lexicalRel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(lexicalRel)
  ) {
    throw new ContentValidationError(
      `Path traversal rejected for ${label}: "${candidatePath}" escapes base directory "${resolvedRoot}"`
    );
  }

  let realRoot: string;
  try {
    realRoot = await fs.realpath(resolvedRoot);
  } catch (err) {
    throw new ContentValidationError(
      `Failed resolving root directory "${resolvedRoot}" for ${label}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  let realCandidate: string;
  try {
    realCandidate = await fs.realpath(resolvedCandidate);
  } catch (err) {
    throw new ContentValidationError(
      `Content file not found or unresolvable (${label}): "${candidatePath}" (${
        err instanceof Error ? err.message : String(err)
      })`
    );
  }

  const realRel = path.relative(realRoot, realCandidate);
  if (realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) {
    throw new ContentValidationError(
      `Path containment violation for ${label}: symlink or canonical path "${candidatePath}" escapes root directory "${realRoot}"`
    );
  }

  return realCandidate;
}

function safeJoin(baseDir: string, relPath: string): string {
  if (relPath.includes('\0')) {
    throw new ContentValidationError(`Invalid NUL byte in path "${relPath}"`);
  }
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.resolve(resolvedBase, relPath);
  const relative = path.relative(resolvedBase, candidate);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ContentValidationError(
      `Path traversal rejected: "${relPath}" escapes base directory "${resolvedBase}"`
    );
  }
  return candidate;
}

async function resolveContentFilePath(
  relPath: string,
  publicDir: string,
  privateDir: string | undefined,
  allowPrivateFallback: boolean
): Promise<string> {
  if (relPath.startsWith('private:')) {
    if (!privateDir) {
      throw new ContentValidationError(
        `Manifest references private path "${relPath}" but no --private-dir was provided`
      );
    }
    const stripped = relPath.slice('private:'.length);
    const privPath = safeJoin(privateDir, stripped);
    if (!(await fileExists(privPath))) {
      throw new ContentValidationError(`Private content file not found: ${relPath}`);
    }
    return assertPathStrictlyContained(privateDir, stripped, relPath);
  }

  if (allowPrivateFallback && privateDir) {
    const privCandidate = safeJoin(privateDir, relPath);
    if (await fileExists(privCandidate)) {
      return assertPathStrictlyContained(privateDir, relPath, relPath);
    }
  }

  const pubCandidate = safeJoin(publicDir, relPath);
  if (await fileExists(pubCandidate)) {
    return assertPathStrictlyContained(publicDir, relPath, relPath);
  }

  throw new ContentValidationError(
    `Content file not found: "${relPath}" (checked ${publicDir}${
      allowPrivateFallback && privateDir ? ` and ${privateDir}` : ''
    })`
  );
}

async function readAndParseYaml<TSchema extends z.ZodTypeAny>(
  filePath: string,
  schema: TSchema,
  label: string
): Promise<z.infer<TSchema>> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    throw new ContentValidationError(
      `Failed reading ${label} (${filePath}): ${err instanceof Error ? err.message : String(err)}`
    );
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(raw, { uniqueKeys: true });
  } catch (err) {
    throw new ContentValidationError(
      `Invalid YAML syntax in ${label} (${filePath}): ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const loc = issue.path.length > 0 ? issue.path.join('.') : '<root>';
      return `${loc}: ${issue.message}`;
    });
    throw new ContentValidationError(`Schema validation failed for ${label} (${filePath})`, issues);
  }
  return result.data;
}

async function dirExists(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

interface HomeExamDiskCatalog {
  homeExamId: ExamCode;
  homeDir: string;
  syllabus: SyllabusDocument;
  lessonsById: Map<string, { lesson: LessonDocument; sourcePath: string }>;
  assetsById: Map<string, LoadedWidgetAsset>;
}

async function resolveHomePublicDirOnDisk(params: {
  homeExamId: ExamCode;
  targetPublicDir: string;
  homePublicDirOverride?: string;
  coursesDirOverride?: string;
}): Promise<string> {
  const { homeExamId, targetPublicDir, homePublicDirOverride, coursesDirOverride } = params;
  if (homePublicDirOverride) {
    return path.resolve(homePublicDirOverride);
  }
  if (coursesDirOverride) {
    const resolvedCoursesDir = path.resolve(coursesDirOverride);
    if (homeExamId === 'ccar-f') {
      const nestedCcarF = safeJoin(resolvedCoursesDir, 'ccar-f');
      if (await fileExists(path.join(nestedCcarF, 'release-manifest.yaml'))) {
        return nestedCcarF;
      }
      const parentOfCourses = path.dirname(resolvedCoursesDir);
      if (await fileExists(path.join(parentOfCourses, 'release-manifest.yaml'))) {
        return parentOfCourses;
      }
      return path.resolve('content');
    }
    return safeJoin(resolvedCoursesDir, homeExamId);
  }

  // Infer from #205 layout: `ccar-f` at `<root>`, non-`ccar-f` at `<root>/courses/<code>`
  if (path.basename(path.dirname(targetPublicDir)) === 'courses') {
    const inferredCoursesDir = path.dirname(targetPublicDir);
    const inferredRootDir = path.dirname(inferredCoursesDir);
    if (homeExamId === 'ccar-f') {
      if (await fileExists(path.join(inferredRootDir, 'release-manifest.yaml'))) {
        return inferredRootDir;
      }
    } else {
      const siblingDir = safeJoin(inferredCoursesDir, homeExamId);
      if (await fileExists(path.join(siblingDir, 'release-manifest.yaml'))) {
        return siblingDir;
      }
    }
  }

  if (homeExamId === 'ccar-f') {
    return path.resolve('content');
  }
  return path.resolve('content', 'courses', homeExamId);
}

async function loadHomeExamDiskCatalog(params: {
  homeExamId: ExamCode;
  targetPublicDir: string;
  homePublicDirOverride?: string;
  coursesDirOverride?: string;
}): Promise<HomeExamDiskCatalog> {
  const homeDir = await resolveHomePublicDirOnDisk(params);
  if (!(await dirExists(homeDir))) {
    throw new ContentValidationError(
      `Home public content directory not found for "${params.homeExamId}": ${homeDir}`
    );
  }
  const manifestCandidate = safeJoin(homeDir, 'release-manifest.yaml');
  if (!(await fileExists(manifestCandidate))) {
    throw new ContentValidationError(
      `Home exam "${params.homeExamId}" release-manifest.yaml not found in ${homeDir}`
    );
  }
  const manifestPath = await assertPathStrictlyContained(
    homeDir,
    'release-manifest.yaml',
    `home:${params.homeExamId}:release-manifest.yaml`
  );
  const homeManifest = await readAndParseYaml(
    manifestPath,
    ReleaseManifestSchema,
    `home:${params.homeExamId}:release-manifest`
  );

  const homeSyllabusPath = await resolveContentFilePath(
    homeManifest.syllabus,
    homeDir,
    undefined,
    false
  );
  const homeSyllabus = await readAndParseYaml(
    homeSyllabusPath,
    SyllabusSchema,
    `home:${params.homeExamId}:${homeManifest.syllabus}`
  );
  const actualHomeExam = normalizeExamCode(homeSyllabus.exam_code);
  if (actualHomeExam !== params.homeExamId) {
    throw new ContentValidationError(
      `Home public directory "${homeDir}" declares exam_code "${homeSyllabus.exam_code}" (normalized "${actualHomeExam}"), expected "${params.homeExamId}"`
    );
  }

  const assetsById = new Map<string, LoadedWidgetAsset>();
  for (const relAssetPath of homeManifest.widget_assets) {
    const assetPath = await resolveContentFilePath(relAssetPath, homeDir, undefined, false);
    const asset = await readAndParseYaml(
      assetPath,
      WidgetAssetSchema,
      `home:${params.homeExamId}:${relAssetPath}`
    );
    assetsById.set(asset.asset_id, {
      asset,
      contentSha256: computeWidgetAssetSha256(asset as Record<string, unknown>),
      sourcePath: `home:${params.homeExamId}:${relAssetPath}`,
    });
  }

  const lessonsById = new Map<string, { lesson: LessonDocument; sourcePath: string }>();
  for (const relLessonPath of homeManifest.lessons) {
    const lessonPath = await resolveContentFilePath(relLessonPath, homeDir, undefined, false);
    const lesson = await readAndParseYaml(
      lessonPath,
      LessonSchema,
      `home:${params.homeExamId}:${relLessonPath}`
    );
    lessonsById.set(lesson.lesson_id, {
      lesson,
      sourcePath: `home:${params.homeExamId}:${relLessonPath}`,
    });
  }

  return {
    homeExamId: params.homeExamId,
    homeDir,
    syllabus: homeSyllabus,
    lessonsById,
    assetsById,
  };
}

export async function loadContentRelease(
  options: LoadContentReleaseOptions
): Promise<LoadedContentRelease> {
  assertRelativePathHasNoEscape(options.dir, '--public-dir');
  if (options.privateDir) {
    assertRelativePathHasNoEscape(options.privateDir, '--private-dir');
  }
  if (options.homePublicDir) {
    assertRelativePathHasNoEscape(options.homePublicDir, '--home-public-dir');
  }
  if (options.coursesDir) {
    assertRelativePathHasNoEscape(options.coursesDir, '--courses-dir');
  }
  const publicDir = path.resolve(options.dir);
  const privateDir = options.privateDir ? path.resolve(options.privateDir) : undefined;
  const publicOnly = options.publicOnly === true;
  const requireApprovals = publicOnly ? false : (options.requireApprovals ?? true);

  const manifestCandidate = safeJoin(publicDir, 'release-manifest.yaml');
  if (!(await fileExists(manifestCandidate))) {
    throw new ContentValidationError(`release-manifest.yaml not found in ${publicDir}`);
  }
  const manifestPath = await assertPathStrictlyContained(
    publicDir,
    'release-manifest.yaml',
    'release-manifest.yaml'
  );
  const manifest = await readAndParseYaml(manifestPath, ReleaseManifestSchema, 'release-manifest');

  // 1. Syllabus
  const syllabusPath = await resolveContentFilePath(manifest.syllabus, publicDir, privateDir, false);
  const syllabus = await readAndParseYaml(syllabusPath, SyllabusSchema, manifest.syllabus);
  const examCode: ExamCode = normalizeExamCode(syllabus.exam_code);
  const guideVersion = syllabus.exam_guide_version.trim();
  const examContract: ExamContract | null =
    options.examContractOverride &&
    options.examContractOverride.examCode === examCode &&
    options.examContractOverride.guideVersion === guideVersion
      ? options.examContractOverride
      : hasExamContract(examCode, guideVersion)
        ? getExamContract(examCode, guideVersion)
        : null;

  const topicById = new Map(syllabus.topics.map((t) => [t.topic_id, t]));
  const taskStatementById = new Map(
    syllabus.task_statements.map((ts) => [ts.task_statement_id, ts])
  );
  const outOfScopeRuleIds = new Set(syllabus.out_of_scope_rules.map((r) => r.rule_id));

  // 2. Widget assets
  const assetsById = new Map<string, LoadedWidgetAsset>();
  const stageSurfaceKeyOwner = new Map<string, string>();
  const inlineSurfaceKeyOwner = new Map<string, string>();
  const crossIssues: string[] = [];

  const checkClosedEntityId = (
    kind: ClosedEntityIdKind,
    id: string,
    context: string
  ) => {
    const err = validateEntityIdForExam(kind, id, examCode);
    if (err) {
      crossIssues.push(`${context}: ${err}`);
    }
  };

  for (const relAssetPath of manifest.widget_assets) {
    const assetPath = await resolveContentFilePath(relAssetPath, publicDir, privateDir, false);
    const asset = await readAndParseYaml(assetPath, WidgetAssetSchema, relAssetPath);
    if (assetsById.has(asset.asset_id)) {
      crossIssues.push(`Duplicate widget asset_id "${asset.asset_id}"`);
      continue;
    }

    checkClosedEntityId('widget_asset', asset.asset_id, `Widget asset "${asset.asset_id}"`);
    checkClosedEntityId('lesson', asset.lesson_id, `Widget asset "${asset.asset_id}" lesson_id`);
    if (asset.widget_kind === 'concept_check' && asset.twin_of_asset_id) {
      checkClosedEntityId(
        'widget_asset',
        asset.twin_of_asset_id,
        `Widget asset "${asset.asset_id}" twin_of_asset_id`
      );
    }

    const surfaceLenErr = validateWidgetSurfaceKeyLength(asset.asset_id);
    if (surfaceLenErr) {
      crossIssues.push(surfaceLenErr);
    }
    const stageKey = makeStageSurfaceId(asset.asset_id);
    const prevStageOwner = stageSurfaceKeyOwner.get(stageKey);
    if (prevStageOwner && prevStageOwner !== asset.asset_id) {
      crossIssues.push(
        `Widget surface key collision: "${asset.asset_id}" and "${prevStageOwner}" both map to stage key "${stageKey}"`
      );
    } else {
      stageSurfaceKeyOwner.set(stageKey, asset.asset_id);
    }
    const inlineKey = makeInlineSurfaceId(asset.asset_id);
    const prevInlineOwner = inlineSurfaceKeyOwner.get(inlineKey);
    if (prevInlineOwner && prevInlineOwner !== asset.asset_id) {
      crossIssues.push(
        `Widget surface key collision: "${asset.asset_id}" and "${prevInlineOwner}" both map to inline key "${inlineKey}"`
      );
    } else {
      inlineSurfaceKeyOwner.set(inlineKey, asset.asset_id);
    }

    for (const tsId of asset.task_statement_ids) {
      checkClosedEntityId(
        'task_statement',
        tsId,
        `Widget asset "${asset.asset_id}" task_statement_ids`
      );
      if (!taskStatementById.has(tsId)) {
        crossIssues.push(
          `Widget asset "${asset.asset_id}" references unknown task_statement_id "${tsId}"`
        );
      }
    }
    assetsById.set(asset.asset_id, {
      asset,
      contentSha256: computeWidgetAssetSha256(asset as Record<string, unknown>),
      sourcePath: relAssetPath,
    });
  }

  // 3. Lessons
  const lessons: LoadedLessonBundle[] = [];
  const lessonIds = new Set<string>();
  const lessonTopicById = new Map<string, string>();
  const lessonSlugs = new Set<string>();
  const referencedAssetIds = new Set<string>();
  const topicDisplayOrderOwner = new Map<string, string>();
  const sharedLessonIdSet = new Set<string>();
  const normalizedSharedLessons: NormalizedSharedLessonEntry[] = [];

  for (const relLessonPath of manifest.lessons) {
    const lessonPath = await resolveContentFilePath(relLessonPath, publicDir, privateDir, false);
    const lesson = await readAndParseYaml(lessonPath, LessonSchema, relLessonPath);

    checkClosedEntityId('lesson', lesson.lesson_id, `Lesson "${lesson.lesson_id}"`);
    checkClosedEntityId('topic', lesson.topic_id, `Lesson "${lesson.lesson_id}" topic_id`);

    if (lessonIds.has(lesson.lesson_id)) {
      crossIssues.push(`Duplicate lesson_id "${lesson.lesson_id}"`);
    }
    lessonIds.add(lesson.lesson_id);
    lessonTopicById.set(lesson.lesson_id, lesson.topic_id);

    if (lessonSlugs.has(lesson.slug)) {
      crossIssues.push(`Duplicate lesson slug "${lesson.slug}"`);
    }
    lessonSlugs.add(lesson.slug);
    topicDisplayOrderOwner.set(
      `${lesson.topic_id}::${lesson.display_order}`,
      lesson.lesson_id
    );

    const topic = topicById.get(lesson.topic_id);
    if (!topic) {
      crossIssues.push(`Lesson "${lesson.lesson_id}" references unknown topic_id "${lesson.topic_id}"`);
    }
    for (const tsId of lesson.task_statement_ids) {
      checkClosedEntityId(
        'task_statement',
        tsId,
        `Lesson "${lesson.lesson_id}" task_statement_ids`
      );
      if (!taskStatementById.has(tsId)) {
        crossIssues.push(
          `Lesson "${lesson.lesson_id}" references unknown task_statement_id "${tsId}"`
        );
      }
    }
    for (const aid of lesson.widget_asset_ids) {
      checkClosedEntityId(
        'widget_asset',
        aid,
        `Lesson "${lesson.lesson_id}" widget_asset_ids`
      );
    }
    for (const qid of lesson.quiz_asset_ids) {
      checkClosedEntityId(
        'widget_asset',
        qid,
        `Lesson "${lesson.lesson_id}" quiz_asset_ids`
      );
    }
    for (const beat of lesson.teaching_beats) {
      for (const aid of beat.asset_ids) {
        checkClosedEntityId(
          'widget_asset',
          aid,
          `Lesson "${lesson.lesson_id}" beat "${beat.beat_id}" asset_ids`
        );
      }
    }
    for (const guardrail of lesson.out_of_scope_guardrails) {
      if (!outOfScopeRuleIds.has(guardrail.rule_id)) {
        crossIssues.push(
          `Lesson "${lesson.lesson_id}" guardrail references unknown §17 rule_id "${guardrail.rule_id}"`
        );
      }
    }

    const beatIds = new Set(lesson.teaching_beats.map((b) => b.beat_id));
    const stepAssetIds = new Set(lesson.teaching_beats.flatMap((b) => b.asset_ids));
    const lessonAssets: LoadedWidgetAsset[] = [];
    const seenLessonAssets = new Set<string>();

    for (const assetId of lesson.widget_asset_ids) {
      const loadedAsset = assetsById.get(assetId);
      if (!loadedAsset) {
        crossIssues.push(
          `Lesson "${lesson.lesson_id}" references missing widget asset "${assetId}"`
        );
        continue;
      }
      if (loadedAsset.asset.lesson_id !== lesson.lesson_id) {
        crossIssues.push(
          `Widget asset "${assetId}" declares lesson_id "${loadedAsset.asset.lesson_id}" but is referenced by "${lesson.lesson_id}"`
        );
      }
      if (
        loadedAsset.asset.widget_kind === 'concept_check' &&
        loadedAsset.asset.covers_beat_id &&
        !beatIds.has(loadedAsset.asset.covers_beat_id)
      ) {
        crossIssues.push(
          `ConceptCheck "${assetId}" declares unknown covers_beat_id "${loadedAsset.asset.covers_beat_id}" for Lesson "${lesson.lesson_id}"`
        );
      }
      referencedAssetIds.add(assetId);
      if (!seenLessonAssets.has(assetId)) {
        seenLessonAssets.add(assetId);
        lessonAssets.push(loadedAsset);
      }
    }

    for (const quizAssetId of lesson.quiz_asset_ids) {
      if (stepAssetIds.has(quizAssetId)) {
        crossIssues.push(
          `Lesson "${lesson.lesson_id}" quiz_asset_ids entry "${quizAssetId}" must not also appear in a teaching beat`
        );
      }
      const loadedAsset = assetsById.get(quizAssetId);
      if (!loadedAsset) {
        crossIssues.push(
          `Lesson "${lesson.lesson_id}" quiz_asset_ids references missing widget asset "${quizAssetId}"`
        );
        continue;
      }
      if (loadedAsset.asset.lesson_id !== lesson.lesson_id) {
        crossIssues.push(
          `Quiz asset "${quizAssetId}" declares lesson_id "${loadedAsset.asset.lesson_id}" but is referenced by "${lesson.lesson_id}"`
        );
      }
      if (loadedAsset.asset.widget_kind !== 'concept_check') {
        crossIssues.push(
          `Lesson "${lesson.lesson_id}" quiz_asset_ids entry "${quizAssetId}" must have widget_kind "concept_check" (found "${loadedAsset.asset.widget_kind}")`
        );
      } else if (!loadedAsset.asset.covers_beat_id) {
        crossIssues.push(
          `Quiz ConceptCheck "${quizAssetId}" for Lesson "${lesson.lesson_id}" must declare covers_beat_id naming the step it covers`
        );
      } else if (!beatIds.has(loadedAsset.asset.covers_beat_id)) {
        crossIssues.push(
          `Quiz ConceptCheck "${quizAssetId}" declares unknown covers_beat_id "${loadedAsset.asset.covers_beat_id}" for Lesson "${lesson.lesson_id}"`
        );
      }
      referencedAssetIds.add(quizAssetId);
      if (!seenLessonAssets.has(quizAssetId)) {
        seenLessonAssets.add(quizAssetId);
        lessonAssets.push(loadedAsset);
      }
    }

    // Optional quiz twin ConceptChecks (Issue #184): referenced via twin_of_asset_id,
    // never listed in widget_asset_ids, quiz_asset_ids, or teaching beats.
    const quizIdSet = new Set(lesson.quiz_asset_ids);
    const seenTwinParents = new Set<string>();
    for (const [assetId, loadedAsset] of assetsById) {
      if (loadedAsset.asset.lesson_id !== lesson.lesson_id) continue;
      if (loadedAsset.asset.widget_kind !== 'concept_check') continue;
      const twinParentId = loadedAsset.asset.twin_of_asset_id;
      if (!twinParentId) continue;

      if (seenTwinParents.has(twinParentId)) {
        crossIssues.push(
          `Multiple twin assets declare twin_of_asset_id "${twinParentId}" in Lesson "${lesson.lesson_id}"`
        );
      }
      seenTwinParents.add(twinParentId);

      if (
        lesson.widget_asset_ids.includes(assetId) ||
        quizIdSet.has(assetId) ||
        stepAssetIds.has(assetId)
      ) {
        crossIssues.push(
          `Twin ConceptCheck "${assetId}" must not appear in widget_asset_ids, quiz_asset_ids, or teaching beats for Lesson "${lesson.lesson_id}"`
        );
      }
      if (!quizIdSet.has(twinParentId)) {
        crossIssues.push(
          `Twin ConceptCheck "${assetId}" declares twin_of_asset_id "${twinParentId}" which is not in quiz_asset_ids for Lesson "${lesson.lesson_id}"`
        );
      } else {
        const parentAsset = assetsById.get(twinParentId)?.asset;
        if (!loadedAsset.asset.covers_beat_id) {
          crossIssues.push(
            `Twin ConceptCheck "${assetId}" for Lesson "${lesson.lesson_id}" must declare covers_beat_id matching its quiz question`
          );
        } else if (!beatIds.has(loadedAsset.asset.covers_beat_id)) {
          crossIssues.push(
            `Twin ConceptCheck "${assetId}" declares unknown covers_beat_id "${loadedAsset.asset.covers_beat_id}" for Lesson "${lesson.lesson_id}"`
          );
        } else if (
          parentAsset?.widget_kind === 'concept_check' &&
          parentAsset.covers_beat_id &&
          loadedAsset.asset.covers_beat_id !== parentAsset.covers_beat_id
        ) {
          crossIssues.push(
            `Twin ConceptCheck "${assetId}" covers_beat_id "${loadedAsset.asset.covers_beat_id}" does not match parent quiz "${twinParentId}" covers_beat_id "${parentAsset.covers_beat_id}"`
          );
        }
      }
      if (loadedAsset.asset.check_kind !== 'single_choice') {
        crossIssues.push(
          `Twin ConceptCheck "${assetId}" must use check_kind "single_choice" (found "${loadedAsset.asset.check_kind}")`
        );
      }
      if (loadedAsset.asset.options.length !== 4) {
        crossIssues.push(
          `Twin ConceptCheck "${assetId}" must have exactly 4 options (found ${loadedAsset.asset.options.length})`
        );
      }
      if (loadedAsset.asset.server_only.correct_option_ids.length !== 1) {
        crossIssues.push(
          `Twin ConceptCheck "${assetId}" must have exactly 1 correct_option_id (found ${loadedAsset.asset.server_only.correct_option_ids.length})`
        );
      }
      referencedAssetIds.add(assetId);
      if (!seenLessonAssets.has(assetId)) {
        seenLessonAssets.add(assetId);
        lessonAssets.push(loadedAsset);
      }
    }

    const seenStepConceptCheckIds = new Set<string>();
    for (const beat of lesson.teaching_beats) {
      for (const stepAssetId of beat.asset_ids) {
        const loadedAsset = assetsById.get(stepAssetId);
        if (loadedAsset?.asset.widget_kind === 'concept_check') {
          if (seenStepConceptCheckIds.has(stepAssetId)) {
            crossIssues.push(
              `ConceptCheck widget "${stepAssetId}" is repeated across steps in Lesson "${lesson.lesson_id}" (each Concept Check may appear in one step only)`
            );
          }
          seenStepConceptCheckIds.add(stepAssetId);
        }
      }
    }

    const contentSha256 = computeLessonBundleSha256(
      lesson as Record<string, unknown>,
      lessonAssets.map((entry) => entry.asset)
    );
    lessons.push({
      lesson,
      assets: lessonAssets,
      contentSha256,
      sourcePath: relLessonPath,
    });
  }

  for (const [assetId, loadedAsset] of assetsById) {
    if (!lessonIds.has(loadedAsset.asset.lesson_id)) {
      crossIssues.push(
        `Widget asset "${assetId}" references unknown lesson_id "${loadedAsset.asset.lesson_id}"`
      );
    } else if (!referencedAssetIds.has(assetId)) {
      crossIssues.push(
        `Widget asset "${assetId}" is declared in release-manifest.yaml but not listed in Lesson "${loadedAsset.asset.lesson_id}" widget_asset_ids, quiz_asset_ids, or as a quiz twin`
      );
    }
  }

  // 3b. Shared Lessons (#207): copy unchanged Home Lessons & widgets from disk with exam-specific fit
  if (manifest.shared_lessons) {
    const sharedPath = await resolveContentFilePath(
      manifest.shared_lessons,
      publicDir,
      privateDir,
      false
    );
    const sharedDoc = await readAndParseYaml(
      sharedPath,
      SharedLessonsDocumentSchema,
      manifest.shared_lessons
    );
    const sharedDocExam = normalizeExamCode(sharedDoc.exam);
    if (sharedDocExam !== examCode) {
      crossIssues.push(
        `shared_lessons file declares exam "${sharedDoc.exam}" (normalized "${sharedDocExam}"), which does not match syllabus exam_code "${examCode}"`
      );
    }

    const homeCatalogCache = new Map<ExamCode, HomeExamDiskCatalog>();
    const getHomeCatalog = async (homeExamId: ExamCode): Promise<HomeExamDiskCatalog> => {
      const cached = homeCatalogCache.get(homeExamId);
      if (cached) return cached;
      const loadedHome = await loadHomeExamDiskCatalog({
        homeExamId,
        targetPublicDir: publicDir,
        homePublicDirOverride: options.homePublicDir,
        coursesDirOverride: options.coursesDir,
      });
      homeCatalogCache.set(homeExamId, loadedHome);
      return loadedHome;
    };

    for (const entry of sharedDoc.shared_lessons) {
      const homeExamId = examOfId(entry.lesson_id);

      checkClosedEntityId('topic', entry.topic_id, `Shared Lesson "${entry.lesson_id}" topic_id`);
      if (!topicById.has(entry.topic_id)) {
        crossIssues.push(
          `Shared Lesson "${entry.lesson_id}" references unknown topic_id "${entry.topic_id}"`
        );
      }

      const topicOrderKey = `${entry.topic_id}::${entry.display_order}`;
      const existingOrderOwner = topicDisplayOrderOwner.get(topicOrderKey);
      if (existingOrderOwner && existingOrderOwner !== entry.lesson_id) {
        crossIssues.push(
          `Shared Lesson "${entry.lesson_id}" display_order ${entry.display_order} collides with Lesson "${existingOrderOwner}" in topic_id "${entry.topic_id}"`
        );
      } else {
        topicDisplayOrderOwner.set(topicOrderKey, entry.lesson_id);
      }

      for (const tsId of entry.skills) {
        checkClosedEntityId(
          'task_statement',
          tsId,
          `Shared Lesson "${entry.lesson_id}" skills`
        );
        if (!taskStatementById.has(tsId)) {
          crossIssues.push(
            `Shared Lesson "${entry.lesson_id}" references unknown task_statement_id "${tsId}" in skills`
          );
        }
      }

      for (const guardrail of entry.out_of_scope_guardrails ?? []) {
        if (!outOfScopeRuleIds.has(guardrail.rule_id)) {
          crossIssues.push(
            `Shared Lesson "${entry.lesson_id}" guardrail references unknown out_of_scope_rule "${guardrail.rule_id}"`
          );
        }
      }

      if (lessonIds.has(entry.lesson_id)) {
        crossIssues.push(
          `Duplicate lesson_id "${entry.lesson_id}" across own and shared Lessons`
        );
        continue;
      }

      const homeCatalog = await getHomeCatalog(homeExamId);
      const homeEntry = homeCatalog.lessonsById.get(entry.lesson_id);
      if (!homeEntry) {
        crossIssues.push(
          `Shared Lesson "${entry.lesson_id}" not found in Home exam "${homeExamId}" (${homeCatalog.homeDir})`
        );
        continue;
      }

      const { lesson: homeLesson, sourcePath: homeSourcePath } = homeEntry;
      const homeLessonIdErr = validateEntityIdForExam('lesson', homeLesson.lesson_id, homeExamId);
      if (homeLessonIdErr) {
        crossIssues.push(`Shared Lesson "${entry.lesson_id}": ${homeLessonIdErr}`);
      }

      if (lessonSlugs.has(homeLesson.slug)) {
        crossIssues.push(
          `Duplicate lesson slug "${homeLesson.slug}" (collides with Shared Lesson "${entry.lesson_id}")`
        );
      }
      lessonSlugs.add(homeLesson.slug);

      // Gather Home Lesson's unchanged widget assets, quiz assets, and quiz twins
      const copiedAssets: LoadedWidgetAsset[] = [];
      const seenCopiedAssetIds = new Set<string>();
      const registerCopiedAsset = (loadedAsset: LoadedWidgetAsset) => {
        const aid = loadedAsset.asset.asset_id;
        if (seenCopiedAssetIds.has(aid)) return;
        seenCopiedAssetIds.add(aid);

        const assetIdErr = validateEntityIdForExam('widget_asset', aid, homeExamId);
        if (assetIdErr) {
          crossIssues.push(`Shared Lesson "${entry.lesson_id}" asset "${aid}": ${assetIdErr}`);
        }
        if (assetsById.has(aid)) {
          crossIssues.push(
            `Copied widget asset_id "${aid}" from Shared Lesson "${entry.lesson_id}" collides with an own widget asset`
          );
        }
        const surfaceLenErr = validateWidgetSurfaceKeyLength(aid);
        if (surfaceLenErr) {
          crossIssues.push(surfaceLenErr);
        }
        const stageKey = makeStageSurfaceId(aid);
        const prevStageOwner = stageSurfaceKeyOwner.get(stageKey);
        if (prevStageOwner && prevStageOwner !== aid) {
          crossIssues.push(
            `Widget surface key collision: "${aid}" and "${prevStageOwner}" both map to stage key "${stageKey}"`
          );
        } else {
          stageSurfaceKeyOwner.set(stageKey, aid);
        }
        const inlineKey = makeInlineSurfaceId(aid);
        const prevInlineOwner = inlineSurfaceKeyOwner.get(inlineKey);
        if (prevInlineOwner && prevInlineOwner !== aid) {
          crossIssues.push(
            `Widget surface key collision: "${aid}" and "${prevInlineOwner}" both map to inline key "${inlineKey}"`
          );
        } else {
          inlineSurfaceKeyOwner.set(inlineKey, aid);
        }

        copiedAssets.push(loadedAsset);
      };

      for (const assetId of [...homeLesson.widget_asset_ids, ...homeLesson.quiz_asset_ids]) {
        const loadedAsset = homeCatalog.assetsById.get(assetId);
        if (!loadedAsset) {
          crossIssues.push(
            `Shared Lesson "${entry.lesson_id}" references missing Home widget asset "${assetId}" in "${homeExamId}"`
          );
          continue;
        }
        if (loadedAsset.asset.lesson_id !== homeLesson.lesson_id) {
          crossIssues.push(
            `Home widget asset "${assetId}" declares lesson_id "${loadedAsset.asset.lesson_id}" but is referenced by Shared Lesson "${entry.lesson_id}"`
          );
        }
        registerCopiedAsset(loadedAsset);
      }

      const homeQuizIdSet = new Set(homeLesson.quiz_asset_ids);
      for (const loadedAsset of homeCatalog.assetsById.values()) {
        if (loadedAsset.asset.lesson_id !== homeLesson.lesson_id) continue;
        if (loadedAsset.asset.widget_kind !== 'concept_check') continue;
        if (!loadedAsset.asset.twin_of_asset_id) continue;
        if (!homeQuizIdSet.has(loadedAsset.asset.twin_of_asset_id)) continue;
        registerCopiedAsset(loadedAsset);
      }

      const homeGuide = resolveHomeGuideMetadata(
        homeExamId,
        homeCatalog.syllabus.exam_guide_version
      );
      const built = buildLoadedSharedLessonCopy({
        homeExamId,
        homeLesson,
        entry,
        homeGuide,
      });
      crossIssues.push(...built.errors);

      // Keep Home's unchanged Lesson bundle SHA-256 in `contentSha256`
      const homeContentSha256 = computeLessonBundleSha256(
        homeLesson as Record<string, unknown>,
        copiedAssets.map((a) => a.asset)
      );

      lessonIds.add(entry.lesson_id);
      lessonTopicById.set(entry.lesson_id, entry.topic_id);
      sharedLessonIdSet.add(entry.lesson_id);
      normalizedSharedLessons.push(built.sharedCopy.entry);

      lessons.push({
        lesson: homeLesson,
        assets: copiedAssets,
        contentSha256: homeContentSha256,
        sourcePath: homeSourcePath,
        sharedCopy: built.sharedCopy,
      });
    }
  }

  // A Home Step can borrow a simulator from a Lesson that this Course doesn't have.
  const courseSimulators = new Set<string>(
    lessons.flatMap((bundle) =>
      bundle.assets.flatMap(({ asset }) =>
        asset.widget_kind === 'simulation_lab' ? [asset.archetype] : []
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

  const checkLessonRefId = (id: string, context: string) => {
    if (sharedLessonIdSet.has(id)) return;
    checkClosedEntityId('lesson', id, context);
  };

  // 4. Topic Tests & Mock Exams
  const formIds = new Set<string>();
  const stableFormIds = new Set<string>();
  const formSlugs = new Set<string>();
  const globalItemIds = new Set<string>();
  const globalActiveSlotIds = new Set<string>();
  const scenarioIds = new Set<string>();
  const itemHashes = new Map<string, string>();
  const scenarioHashes = new Map<string, string>();

  const validateGradedItemCrossRefs = (
    item: TopicTestItemDocument | MockExamItemDocument,
    contextLabel: string,
    allowedTopicTaskStatements?: Set<string>
  ) => {
    checkClosedEntityId('item', item.item_id, `${contextLabel} item_id`);
    if (item.supersedes) {
      checkClosedEntityId(
        'item',
        item.supersedes.item_id,
        `${contextLabel} item "${item.item_id}" supersedes.item_id`
      );
    }
    if (item.slot_id) {
      checkClosedEntityId(
        'slot',
        item.slot_id,
        `${contextLabel} item "${item.item_id}" slot_id`
      );
    }
    checkClosedEntityId(
      'task_statement',
      item.primary_task_statement_id,
      `${contextLabel} item "${item.item_id}" primary_task_statement_id`
    );
    for (const secId of item.secondary_task_statement_ids) {
      checkClosedEntityId(
        'task_statement',
        secId,
        `${contextLabel} item "${item.item_id}" secondary_task_statement_ids`
      );
    }
    for (const step of item.teaching_steps ?? []) {
      checkLessonRefId(
        step.lesson_id,
        `${contextLabel} item "${item.item_id}" teaching_steps.lesson_id`
      );
    }

    if (globalItemIds.has(item.item_id)) {
      crossIssues.push(`Duplicate item_id "${item.item_id}" (${contextLabel})`);
    }
    globalItemIds.add(item.item_id);

    if (!taskStatementById.has(item.primary_task_statement_id)) {
      crossIssues.push(
        `Item "${item.item_id}" references unknown primary_task_statement_id "${item.primary_task_statement_id}"`
      );
    } else if (
      allowedTopicTaskStatements &&
      !allowedTopicTaskStatements.has(item.primary_task_statement_id)
    ) {
      crossIssues.push(
        `Topic Test item "${item.item_id}" primary_task_statement_id "${item.primary_task_statement_id}" is not mapped to ${contextLabel}'s Topic`
      );
    }
    for (const secId of item.secondary_task_statement_ids) {
      if (!taskStatementById.has(secId)) {
        crossIssues.push(
          `Item "${item.item_id}" references unknown secondary_task_statement_id "${secId}"`
        );
      }
    }

    const isMultipleResponse =
      item.pick_count !== undefined || item.answer_key.correct_option_ids !== undefined;
    if (isMultipleResponse && examContract?.mockShape.allowsMultipleResponse !== true) {
      crossIssues.push(
        `Item "${item.item_id}" (${contextLabel}) uses multiple-response fields (pick_count / correct_option_ids), but Exam contract (${examCode}, ${guideVersion}) does not allow multiple-response questions (allowsMultipleResponse=${examContract ? String(examContract.mockShape.allowsMultipleResponse) : 'unregistered'})`
      );
    }

    itemHashes.set(item.item_id, computeItemContentSha256(item as Record<string, unknown>));
  };

  const topicTests: TopicTestDocument[] = [];
  for (const relTestPath of publicOnly ? [] : manifest.topic_tests) {
    const testPath = await resolveContentFilePath(relTestPath, publicDir, privateDir, true);
    const tt = await readAndParseYaml(testPath, TopicTestSchema, relTestPath);

    checkClosedEntityId('topic_test', tt.form_id, `Topic Test "${tt.form_id}" form_id`);
    checkClosedEntityId(
      'topic_test',
      tt.stable_form_id,
      `Topic Test "${tt.form_id}" stable_form_id`
    );
    checkClosedEntityId('topic', tt.topic_id, `Topic Test "${tt.form_id}" topic_id`);
    if (tt.after_lesson_id !== undefined) {
      checkLessonRefId(
        tt.after_lesson_id,
        `Topic Test "${tt.form_id}" after_lesson_id`
      );
    }

    if (formIds.has(tt.form_id)) crossIssues.push(`Duplicate form_id "${tt.form_id}"`);
    formIds.add(tt.form_id);
    if (stableFormIds.has(tt.stable_form_id)) {
      crossIssues.push(`Duplicate stable_form_id "${tt.stable_form_id}"`);
    }
    stableFormIds.add(tt.stable_form_id);
    if (formSlugs.has(tt.slug)) crossIssues.push(`Duplicate assessment form slug "${tt.slug}"`);
    formSlugs.add(tt.slug);

    const topic = topicById.get(tt.topic_id);
    if (!topic) {
      crossIssues.push(`Topic Test "${tt.form_id}" references unknown topic_id "${tt.topic_id}"`);
    }
    if (tt.after_lesson_id !== undefined) {
      const afterLessonTopicId = lessonTopicById.get(tt.after_lesson_id);
      if (!afterLessonTopicId) {
        crossIssues.push(
          `Topic Test "${tt.form_id}" references unknown after_lesson_id "${tt.after_lesson_id}"`
        );
      } else if (afterLessonTopicId !== tt.topic_id) {
        crossIssues.push(
          `Topic Test "${tt.form_id}" declares after_lesson_id "${tt.after_lesson_id}" which belongs to Topic "${afterLessonTopicId}", not "${tt.topic_id}"`
        );
      }
    }
    const topicTsSet = topic ? new Set(topic.task_statement_ids) : undefined;

    for (const item of tt.items) {
      if (item.status === 'active') {
        if (globalActiveSlotIds.has(item.slot_id)) {
          crossIssues.push(`Duplicate active slot_id "${item.slot_id}" across Topic Tests`);
        }
        globalActiveSlotIds.add(item.slot_id);
      }
      validateGradedItemCrossRefs(item, `Topic Test ${tt.form_id}`, topicTsSet);
    }
    topicTests.push(tt);
  }

  const hasGradedManifestForms =
    !publicOnly && (manifest.topic_tests.length > 0 || manifest.mock_exams.length > 0);
  if (hasGradedManifestForms && !examContract) {
    crossIssues.push(
      `No registered Exam contract for (${examCode}, ${guideVersion}); non-public-only graded content requires a registered Exam contract`
    );
  }

  const mockExams: ResolvedMockExamDocument[] = [];
  for (const relMockPath of publicOnly ? [] : manifest.mock_exams) {
    const mockPath = await resolveContentFilePath(relMockPath, publicDir, privateDir, true);
    const mockManifest = await readAndParseYaml(mockPath, MockExamManifestSchema, relMockPath);

    checkClosedEntityId('mock_exam', mockManifest.form_id, `Mock Exam "${mockManifest.form_id}" form_id`);
    checkClosedEntityId(
      'mock_exam',
      mockManifest.stable_form_id,
      `Mock Exam "${mockManifest.form_id}" stable_form_id`
    );

    if (formIds.has(mockManifest.form_id)) {
      crossIssues.push(`Duplicate form_id "${mockManifest.form_id}"`);
    }
    formIds.add(mockManifest.form_id);
    if (stableFormIds.has(mockManifest.stable_form_id)) {
      crossIssues.push(`Duplicate stable_form_id "${mockManifest.stable_form_id}"`);
    }
    stableFormIds.add(mockManifest.stable_form_id);
    if (formSlugs.has(mockManifest.slug)) {
      crossIssues.push(`Duplicate assessment form slug "${mockManifest.slug}"`);
    }
    formSlugs.add(mockManifest.slug);

    if (examContract) {
      if (examContract.mockShape.scenariosEnabled && !mockManifest.scenarios) {
        crossIssues.push(
          `Mock Exam "${mockManifest.form_id}" declares flat items, but Exam contract (${examCode}, ${guideVersion}) requires Scenarios (scenariosEnabled=true)`
        );
      } else if (!examContract.mockShape.scenariosEnabled && !mockManifest.items) {
        crossIssues.push(
          `Mock Exam "${mockManifest.form_id}" declares scenarios, but Exam contract (${examCode}, ${guideVersion}) requires flat items (scenariosEnabled=false)`
        );
      }
      const expectedTimeLimitSeconds = examContract.mockShape.timeLimitMinutes * 60;
      if (mockManifest.time_limit_seconds !== expectedTimeLimitSeconds) {
        crossIssues.push(
          `Mock Exam "${mockManifest.form_id}" declares time_limit_seconds=${mockManifest.time_limit_seconds}, but Exam contract (${examCode}, ${guideVersion}) requires ${expectedTimeLimitSeconds} seconds (${examContract.mockShape.timeLimitMinutes} minutes)`
        );
      }
    }

    const { scenarios: rawScenarios, items: rawFlatItems, ...manifestRest } = mockManifest;

    if (rawScenarios) {
      const mockBaseDir = path.dirname(mockPath);
      const resolvedScenarios: MockScenarioDocument[] = [];

      for (const scenarioRef of rawScenarios) {
        let scenario: MockScenarioDocument;
        if (typeof scenarioRef === 'string') {
          const scenarioCandidate = safeJoin(mockBaseDir, scenarioRef);
          if (!(await fileExists(scenarioCandidate))) {
            throw new ContentValidationError(
              `Mock Exam "${mockManifest.form_id}" scenario file not found: ${scenarioRef}`
            );
          }
          const scenarioPath = await assertPathStrictlyContained(
            mockBaseDir,
            scenarioRef,
            `${relMockPath}:${scenarioRef}`
          );
          scenario = await readAndParseYaml(
            scenarioPath,
            MockScenarioSchema,
            `${relMockPath}:${scenarioRef}`
          );
        } else {
          scenario = scenarioRef;
        }

        checkClosedEntityId(
          'scenario',
          scenario.scenario_id,
          `Mock Exam "${mockManifest.form_id}" scenario_id`
        );
        if (scenarioIds.has(scenario.scenario_id)) {
          crossIssues.push(`Duplicate scenario_id "${scenario.scenario_id}"`);
        }
        scenarioIds.add(scenario.scenario_id);
        scenarioHashes.set(scenario.scenario_id, computeScenarioContentSha256(scenario));

        for (const item of scenario.items) {
          if (item.status === 'active' && item.slot_id) {
            if (globalActiveSlotIds.has(item.slot_id)) {
              crossIssues.push(
                `Duplicate active slot_id "${item.slot_id}" across assessment items (Mock Exam ${mockManifest.form_id}/${scenario.scenario_id})`
              );
            }
            globalActiveSlotIds.add(item.slot_id);
          }
          validateGradedItemCrossRefs(item, `Mock Exam ${mockManifest.form_id}/${scenario.scenario_id}`);
        }
        resolvedScenarios.push(scenario);
      }

      mockExams.push({
        ...manifestRest,
        scenarios: resolvedScenarios,
      });
    } else if (rawFlatItems) {
      for (const item of rawFlatItems) {
        if (item.status === 'active' && item.slot_id) {
          if (globalActiveSlotIds.has(item.slot_id)) {
            crossIssues.push(
              `Duplicate active slot_id "${item.slot_id}" across assessment items (Mock Exam ${mockManifest.form_id})`
            );
          }
          globalActiveSlotIds.add(item.slot_id);
        }
        validateGradedItemCrossRefs(item, `Mock Exam ${mockManifest.form_id}`);
      }

      mockExams.push({
        ...manifestRest,
        items: rawFlatItems,
      });
    }
  }

  // 4b. Guide differences (#187), Exam words (#188), and server-only question_differences mapping
  const lessonById = new Map(lessons.map((l) => [l.lesson.lesson_id, l.lesson]));
  let guideDifferences: GuideDifferenceEntryDocument[] = [];
  if (manifest.guide_differences) {
    const diffPath = await resolveContentFilePath(
      manifest.guide_differences,
      publicDir,
      privateDir,
      false
    );
    const diffDoc = await readAndParseYaml(
      diffPath,
      GuideDifferencesDocumentSchema,
      manifest.guide_differences
    );
    guideDifferences = diffDoc.differences;

    for (const domainEntry of diffDoc.domains ?? []) {
      checkClosedEntityId(
        'domain',
        domainEntry.domain_id,
        `Guide differences domains entry "${domainEntry.domain_id}"`
      );
    }
    for (const watched of diffDoc.new_watched_urls ?? []) {
      for (const diffId of watched.diff_ids) {
        checkClosedEntityId(
          'guide_difference',
          diffId,
          `Guide differences new_watched_urls diff_id "${diffId}"`
        );
      }
    }

    for (const diff of guideDifferences) {
      checkClosedEntityId('guide_difference', diff.id, `Guide difference "${diff.id}" id`);
      checkClosedEntityId('domain', diff.domain_id, `Guide difference "${diff.id}" domain_id`);
      checkClosedEntityId(
        'task_statement',
        diff.exam_objective,
        `Guide difference "${diff.id}" exam_objective`
      );
      checkLessonRefId(diff.lesson_id, `Guide difference "${diff.id}" lesson_id`);

      const objectiveTs = taskStatementById.get(diff.exam_objective);
      if (!objectiveTs) {
        crossIssues.push(
          `Guide difference "${diff.id}" references unknown exam_objective "${diff.exam_objective}"`
        );
      } else if (diff.domain_id !== objectiveTs.domain_id) {
        crossIssues.push(
          `Guide difference "${diff.id}" declares domain_id "${diff.domain_id}" but exam_objective "${diff.exam_objective}" belongs to "${objectiveTs.domain_id}"`
        );
      }
      const lesson = lessonById.get(diff.lesson_id);
      if (!lesson) {
        crossIssues.push(
          `Guide difference "${diff.id}" references unknown lesson_id "${diff.lesson_id}"`
        );
      } else {
        const beatIdx = lesson.teaching_beats.findIndex((b) => b.beat_id === diff.beat_id);
        if (beatIdx < 0) {
          crossIssues.push(
            `Guide difference "${diff.id}" references unknown beat_id "${diff.beat_id}" in Lesson "${diff.lesson_id}"`
          );
        } else if (beatIdx + 1 !== diff.step_number) {
          crossIssues.push(
            `Guide difference "${diff.id}" declares step_number ${diff.step_number} for beat "${diff.beat_id}" in Lesson "${diff.lesson_id}", but beat is Step ${beatIdx + 1}`
          );
        }
      }
    }
  }

  let examWords: ExamWordEntryDocument[] = [];
  if (manifest.exam_words) {
    const wordsPath = await resolveContentFilePath(
      manifest.exam_words,
      publicDir,
      privateDir,
      false
    );
    const wordsDoc = await readAndParseYaml(
      wordsPath,
      ExamWordsDocumentSchema,
      manifest.exam_words
    );
    // Topic branches each add words under their own comment. Learners see one alphabetical list.
    examWords = [...wordsDoc.entries].sort(compareExamWords);

    for (const entry of examWords) {
      checkClosedEntityId('exam_word', entry.id, `Exam word "${entry.id}" id`);
      checkLessonRefId(entry.lesson_id, `Exam word "${entry.id}" lesson_id`);
      const lesson = lessonById.get(entry.lesson_id);
      if (!lesson) {
        crossIssues.push(
          `Exam word "${entry.id}" references unknown lesson_id "${entry.lesson_id}"`
        );
      } else {
        const beatIdx = lesson.teaching_beats.findIndex((b) => b.beat_id === entry.beat_id);
        if (beatIdx < 0) {
          crossIssues.push(
            `Exam word "${entry.id}" references unknown beat_id "${entry.beat_id}" in Lesson "${entry.lesson_id}"`
          );
        } else if (beatIdx + 1 !== entry.step_number) {
          crossIssues.push(
            `Exam word "${entry.id}" declares step_number ${entry.step_number} for beat "${entry.beat_id}" in Lesson "${entry.lesson_id}", but beat is Step ${beatIdx + 1}`
          );
        }
      }
    }
  }

  let questionDifferences: Record<string, string> = {};
  if (!publicOnly && manifest.question_differences) {
    let qDiffPath: string | null = null;
    if (manifest.question_differences.startsWith('private:')) {
      if (privateDir) {
        const stripped = manifest.question_differences.slice('private:'.length);
        const candidate = safeJoin(privateDir, stripped);
        if (await fileExists(candidate)) {
          qDiffPath = await assertPathStrictlyContained(
            privateDir,
            stripped,
            manifest.question_differences
          );
        }
      }
    } else {
      qDiffPath = await resolveContentFilePath(
        manifest.question_differences,
        publicDir,
        privateDir,
        true
      );
    }

    if (qDiffPath) {
      const qDiffDoc = await readAndParseYaml(
        qDiffPath,
        QuestionDifferencesDocumentSchema,
        manifest.question_differences
      );
      questionDifferences = qDiffDoc.item_to_diff;
      const diffIdSet = new Set(guideDifferences.map((d) => d.id));
      for (const [itemId, diffId] of Object.entries(questionDifferences)) {
        checkClosedEntityId('item', itemId, `Question difference mapping item_id "${itemId}"`);
        checkClosedEntityId(
          'guide_difference',
          diffId,
          `Question difference mapping diff_id "${diffId}"`
        );
        if (!diffIdSet.has(diffId)) {
          crossIssues.push(
            `Question difference mapping for "${itemId}" references unknown diff_id "${diffId}"`
          );
        }
        if (globalItemIds.size > 0 && !globalItemIds.has(itemId)) {
          crossIssues.push(
            `Question difference mapping references unknown graded item_id "${itemId}"`
          );
        }
      }
    }
  }

  let sharedLessonExamAnswers: Record<string, string[]> | undefined;
  if (!publicOnly && manifest.shared_lesson_exam_answers) {
    let answersPath: string | null = null;
    if (manifest.shared_lesson_exam_answers.startsWith('private:') && !privateDir) {
      if (requireApprovals) {
        throw new ContentValidationError(
          `Manifest references private path "${manifest.shared_lesson_exam_answers}" but no --private-dir was provided`
        );
      }
    } else {
      answersPath = await resolveContentFilePath(
        manifest.shared_lesson_exam_answers,
        publicDir,
        privateDir,
        true
      );
    }

    if (answersPath) {
      const answersDoc = await readAndParseYaml(
        answersPath,
        SharedLessonExamAnswersDocumentSchema,
        manifest.shared_lesson_exam_answers
      );
      sharedLessonExamAnswers = normalizeSharedLessonExamAnswersMap(answersDoc.entry_to_items);

      const activeTopicTestItemIds = new Set<string>();
      for (const tt of topicTests) {
        for (const item of tt.items) {
          if (item.status === 'active') {
            activeTopicTestItemIds.add(item.item_id);
          }
        }
      }
      for (const [entryKey, itemIds] of Object.entries(sharedLessonExamAnswers)) {
        for (const itemId of itemIds) {
          checkClosedEntityId(
            'item',
            itemId,
            `shared_lesson_exam_answers "${entryKey}" item_id`
          );
        }
      }
      const coverageIssues = validateSharedLessonExamAnswerCoverage({
        sharedLessons: normalizedSharedLessons,
        entryToItems: sharedLessonExamAnswers,
        activeTopicTestItemIds,
        uncoveredSeverity: 'warning',
      });
      for (const issue of coverageIssues) {
        if (issue.severity === 'blocker') {
          crossIssues.push(issue.message);
        }
      }
    }
  }

  // 5. Approvals ledger & exact-revision SHA-256 verification
  let approvalsLedger: {
    approvals: ContentApprovalDocument[];
    blind_solve_reviews?: BlindSolveRecordDocument[];
  } = { approvals: [] };
  if (!publicOnly) {
    try {
      const approvalsPath = await resolveContentFilePath(
        manifest.approvals,
        publicDir,
        privateDir,
        true
      );
      approvalsLedger = await readAndParseYaml(
        approvalsPath,
        ApprovalsLedgerSchema,
        manifest.approvals
      );
    } catch (err) {
      if (requireApprovals) {
        throw err;
      }
      // Draft PR validation may run before approvals.yaml exists; only swallow missing-file errors.
      const msg = err instanceof Error ? err.message : String(err);
      if (!/not found|no --private-dir/i.test(msg)) {
        throw err;
      }
    }
  }

  const approvalByKey = new Map(
    approvalsLedger.approvals.map((a) => [`${a.target_type}:${a.target_id}`, a])
  );

  if (requireApprovals) {
    for (const lessonBundle of lessons) {
      if (lessonBundle.sharedCopy) {
        const expectedHash = computeSharedLessonApprovalSha256(lessonBundle.sharedCopy.entry);
        const key = `shared_lesson:${lessonBundle.lesson.lesson_id}`;
        const approval = approvalByKey.get(key);
        if (!approval) {
          crossIssues.push(
            `Missing exact-revision approval for ${key} (expected content_sha256=${expectedHash})`
          );
        } else if (approval.content_sha256 !== expectedHash) {
          crossIssues.push(
            `Approval content_sha256 hash mismatch for ${key}: ledger=${approval.content_sha256}, computed=${expectedHash}`
          );
        }
        continue;
      }

      const key = `lesson:${lessonBundle.lesson.lesson_id}`;
      const approval = approvalByKey.get(key);
      if (!approval) {
        crossIssues.push(
          `Missing exact-revision approval for ${key} (expected content_sha256=${lessonBundle.contentSha256})`
        );
      } else if (approval.content_sha256 !== lessonBundle.contentSha256) {
        crossIssues.push(
          `Approval content_sha256 hash mismatch for ${key}: ledger=${approval.content_sha256}, computed=${lessonBundle.contentSha256}`
        );
      }
    }

    for (const [itemId, computedHash] of itemHashes) {
      const key = `item:${itemId}`;
      const approval = approvalByKey.get(key);
      if (!approval) {
        crossIssues.push(
          `Missing exact-revision approval for ${key} (expected content_sha256=${computedHash})`
        );
      } else if (approval.content_sha256 !== computedHash) {
        crossIssues.push(
          `Approval content_sha256 hash mismatch for ${key}: ledger=${approval.content_sha256}, computed=${computedHash}`
        );
      }
    }
  }

  if (crossIssues.length > 0) {
    throw new ContentValidationError('Content release cross-validation failed', crossIssues);
  }

  const manifestHash = computeReleaseManifestHash({
    version_label: manifest.version_label,
    syllabus,
    lessons: lessons.map((l) => ({
      lesson_id: l.lesson.lesson_id,
      content_sha256: l.contentSha256,
      lesson: l.lesson,
      assets: l.assets.map((a) => ({
        asset_id: a.asset.asset_id,
        content_sha256: a.contentSha256,
        asset: a.asset,
      })),
    })),
    topic_tests: topicTests.map((tt) => ({ form_id: tt.form_id, data: tt })),
    mock_exams: mockExams.map((me) => ({ form_id: me.form_id, data: me })),
    approvals: approvalsLedger.approvals.map((a) => ({
      target_type: a.target_type,
      target_id: a.target_id,
      data: a,
    })),
    blind_solve_reviews: approvalsLedger.blind_solve_reviews ?? [],
    ...(guideDifferences.length > 0
      ? {
          guide_differences: guideDifferences.map((d, idx) => ({
            diff_id: d.id,
            domain_id: d.domain_id,
            exam_objective: d.exam_objective,
            situation: d.situation,
            exam_guide_says: d.exam_guide_says,
            today_says: d.today_says,
            lesson_id: d.lesson_id,
            lesson_title: d.lesson_title,
            beat_id: d.beat_id,
            step_number: d.step_number,
            doc_title: d.doc_title,
            doc_url: d.doc_url,
            doc_slug: d.doc_slug,
            checked_date: d.checked_date,
            display_order: idx,
          })),
        }
      : {}),
    ...(examWords.length > 0
      ? {
          exam_words: examWords.map((w, idx) => ({
            word_id: w.id,
            word: w.word,
            plain_sentence: w.plain_sentence,
            web_dev_comparison: w.web_dev_comparison ?? null,
            lesson_id: w.lesson_id,
            lesson_title: w.lesson_title,
            beat_id: w.beat_id,
            step_number: w.step_number,
            doc_url: w.doc_url,
            display_order: idx,
          })),
        }
      : {}),
    ...(Object.keys(questionDifferences).length > 0
      ? {
          question_differences: Object.entries(questionDifferences).map(([item_id, diff_id]) => ({
            item_id,
            diff_id,
          })),
        }
      : {}),
    ...(normalizedSharedLessons.length > 0
      ? {
          shared_lessons: [...normalizedSharedLessons].sort((a, b) =>
            a.lesson_id < b.lesson_id ? -1 : a.lesson_id > b.lesson_id ? 1 : 0
          ),
        }
      : {}),
    ...(sharedLessonExamAnswers && Object.keys(sharedLessonExamAnswers).length > 0
      ? {
          shared_lesson_exam_answers: sharedLessonExamAnswers,
        }
      : {}),
  });

  const sortedSharedLessons =
    normalizedSharedLessons.length > 0
      ? [...normalizedSharedLessons].sort((a, b) =>
          a.lesson_id < b.lesson_id ? -1 : a.lesson_id > b.lesson_id ? 1 : 0
        )
      : undefined;

  return {
    manifest,
    manifestHash,
    syllabus,
    lessons,
    topicTests,
    mockExams,
    approvals: approvalsLedger.approvals,
    blindSolveReviews: approvalsLedger.blind_solve_reviews ?? [],
    itemHashes,
    scenarioHashes,
    guideDifferences,
    examWords,
    questionDifferences,
    ...(sortedSharedLessons ? { sharedLessons: sortedSharedLessons } : {}),
    ...(sharedLessonExamAnswers ? { sharedLessonExamAnswers } : {}),
  };
}
