import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { defaultGuideVersionForExam } from '@/lib/content/exam-contracts';
import type { ExamCode } from '@/lib/content/exam-registry';
import type { SelectedStepSources } from '@/lib/content/step-sources';
import { computeChunkSha256 } from '@/lib/lesson/citations';

/**
 * Shared multi-exam course-list registry for Vitest, Playwright, widget-height,
 * and content-sweep checks (#210).
 *
 * - Pins Architect Foundations (`ccar-f`) to exact 38 Lessons, 152 Steps, and 114 recall twins.
 * - Registers hidden Developer Foundations (`ccdv-f`), whose expected counts grow with each Topic (#232).
 * - Registers hidden Architect Professional (`ccar-p`) and Developer Professional (`ccdv-p`). Each Topic
 *   lists its Lessons in its own spot (#256, #275).
 * - Registers test-only `demo-f` (`tests/fixtures/demo-f`, outside `content/`) ONLY when the
 *   non-production test-adapter gate (`NODE_ENV === 'test' || INTROSPECT_TEST_ADAPTERS === '1'`,
 *   always off in `NODE_ENV === 'production'` or `VERCEL_ENV` `'production'`/`'preview'`) is on.
 * - Filters suites cleanly via `EXAM_CODE` (or explicit `--exam <code>` CLI option).
 */

export const SWEEP_REPO_ROOT = path.resolve(__dirname, '..', '..');

export interface CourseSweepEntry {
  readonly examCode: ExamCode;
  readonly aliases: readonly string[];
  readonly label: string;
  /** Repo-relative POSIX folder containing syllabus.yaml and release-manifest.yaml. */
  readonly contentDirRel: string;
  readonly manifestRelPath: string;
  readonly syllabusRelPath: string;
  readonly lessonsDirRel: string;
  readonly assetsDirRel: string;
  /** Lessons in this Course's own folder. A Shared Lesson is swept with its Home Course. */
  readonly expectedLessonCount: number;
  readonly expectedStepCount: number;
  readonly expectedTwinCount: number;
  /** Lessons that `shared-lessons.yaml` adds to a loaded release of this Course. */
  readonly expectedSharedLessonCount: number;
  readonly expectsRealPrivateFiles: boolean;
  readonly isHidden: boolean;
  readonly isTestOnly: boolean;
  readonly e2eReleasePrefix: string;
  readonly e2eNamespacePrefix: string;
}

export const CCAR_F_COURSE_SWEEP_ENTRY: CourseSweepEntry = {
  examCode: 'ccar-f',
  aliases: ['CCA-F', 'CCAR-F', 'ccar-f-v1.2'],
  label: 'Architect – Foundations',
  contentDirRel: 'content',
  manifestRelPath: 'content/release-manifest.yaml',
  syllabusRelPath: 'content/syllabus.yaml',
  lessonsDirRel: 'content/lessons',
  assetsDirRel: 'content/assets',
  expectedLessonCount: 38,
  expectedStepCount: 152,
  expectedTwinCount: 114,
  expectedSharedLessonCount: 0,
  expectsRealPrivateFiles: true,
  isHidden: false,
  isTestOnly: false,
  e2eReleasePrefix: 'rel-e2e-ccar-f',
  e2eNamespacePrefix: 'ns-e2e-ccar-f',
} as const;

/** Every own Lesson of `ccdv-f` in study order. Each one has 4 Steps and 3 recall twins. */
export const CCDV_F_OWN_LESSON_IDS: readonly string[] = [
  // Topic 1: ccdvf-requests, position 2
  'ccdvf-build-a-request',
  // Topic 1: ccdvf-requests, position 3
  'ccdvf-read-a-stream',
  // Topic 1: ccdvf-requests, position 4
  'ccdvf-handle-api-errors',
  // Topic 2: ccdvf-claude-code, position 4
  'ccdvf-where-claude-code-runs',
  // Topic 2: ccdvf-claude-code, position 6
  'ccdvf-share-a-team-setup',
  // Topic 3: ccdvf-tools-and-mcp, position 3
  'ccdvf-fix-a-tool',
  // Topic 3: ccdvf-tools-and-mcp, position 5
  'ccdvf-run-an-mcp-server',
  // Topic 3: ccdvf-tools-and-mcp, position 6
  'ccdvf-tool-skill-or-server',
  // Topic 4: ccdvf-prompts-and-data, position 5
  'ccdvf-check-before-you-save',
  // Topic 5: ccdvf-documents-and-long-chats, position 2
  'ccdvf-answer-from-documents',
  // Topic 5: ccdvf-documents-and-long-chats, position 4
  'ccdvf-clean-up-a-long-chat',
  // Topic 6: ccdvf-agent-design, position 3
  'ccdvf-workflow-or-agent',
  // Topic 6: ccdvf-agent-design, position 5
  'ccdvf-who-runs-the-agent',
  // Topic 7: ccdvf-agent-rules, position 3
  'ccdvf-make-a-rule-hold',
  // Topic 7: ccdvf-agent-rules, position 5
  'ccdvf-fix-a-lost-agent',
  // Topic 8: ccdvf-test-and-debug, position 1
  'ccdvf-measure-your-app',
  // Topic 8: ccdvf-test-and-debug, position 2
  'ccdvf-read-a-trace',
  // Topic 8: ccdvf-test-and-debug, position 3
  'ccdvf-fix-a-prompt',
  // Topic 9: ccdvf-production, position 1
  'ccdvf-place-cache-marks',
  // Topic 9: ccdvf-production, position 4
  'ccdvf-what-reaches-claude',
  // Topic 9: ccdvf-production, position 5
  'ccdvf-pin-versions',
  // Topic 10: ccdvf-model-and-cost, position 1
  'ccdvf-effort-and-limits',
  // Topic 10: ccdvf-model-and-cost, position 2
  'ccdvf-choose-a-model',
  // Topic 10: ccdvf-model-and-cost, position 3
  'ccdvf-find-the-cost',
  // Topic 11: ccdvf-security, ccdvf-outside-text
  'ccdvf-outside-text',
  // Topic 11: ccdvf-security, ccdvf-stop-the-damage
  'ccdvf-stop-the-damage',
  // Topic 11: ccdvf-security, ccdvf-keep-keys-safe
  'ccdvf-keep-keys-safe',
];

export const CCDV_F_COURSE_SWEEP_ENTRY: CourseSweepEntry = {
  examCode: 'ccdv-f',
  aliases: ['CCDV-F', 'ccdv-f-v1.1'],
  label: 'Developer – Foundations',
  contentDirRel: 'content/courses/ccdv-f',
  manifestRelPath: 'content/courses/ccdv-f/release-manifest.yaml',
  syllabusRelPath: 'content/courses/ccdv-f/syllabus.yaml',
  lessonsDirRel: 'content/courses/ccdv-f/lessons',
  assetsDirRel: 'content/courses/ccdv-f/assets',
  expectedLessonCount: CCDV_F_OWN_LESSON_IDS.length,
  expectedStepCount: 4 * CCDV_F_OWN_LESSON_IDS.length,
  expectedTwinCount: 3 * CCDV_F_OWN_LESSON_IDS.length,
  expectedSharedLessonCount: 23,
  expectsRealPrivateFiles: false,
  isHidden: true,
  isTestOnly: false,
  e2eReleasePrefix: 'rel-e2e-ccdv-f',
  e2eNamespacePrefix: 'ns-e2e-ccdv-f',
} as const;

/** Every own Lesson of `ccar-p` in study order. Each one has 4 Steps and 3 recall twins. */
export const CCAR_P_OWN_LESSON_IDS: readonly string[] = [
  // BEGIN Topic 1: ccarp-who-does-what (#257)
  // Position 1
  'ccarp-who-does-each-part',
  // Position 3. Position 2 is a Shared Lesson.
  'ccarp-one-skill-many-teams',
  // Position 4
  'ccarp-check-a-team-of-agents',
  // END Topic 1: ccarp-who-does-what

  // BEGIN Topic 2: ccarp-stop-misuse (#258)
  'ccarp-put-the-guard-in-the-way',
  'ccarp-pause-where-it-counts',
  // END Topic 2: ccarp-stop-misuse

  // BEGIN Topic 3: ccarp-test-before-launch (#259)
  // Topic 3, position 2
  'ccarp-test-what-matters',
  // Topic 3, position 3
  'ccarp-check-the-judge',
  // Topic 3, position 4
  'ccarp-compare-two-versions',
  // END Topic 3: ccarp-test-before-launch

  // BEGIN Topic 4: ccarp-model-and-request (#260)
  // Position 3
  'ccarp-fix-what-fails',
  // Position 5
  'ccarp-cut-what-costs-most',
  // Position 6
  'ccarp-keep-a-long-run-sharp',
  // END Topic 4: ccarp-model-and-request

  // BEGIN Topic 5: ccarp-connections (#261)
  // Position 1: ccarp-pick-the-connection
  'ccarp-pick-the-connection',
  // Position 3: ccarp-trim-an-agents-tools
  'ccarp-trim-an-agents-tools',
  // Position 4: ccarp-check-who-is-asking
  'ccarp-check-who-is-asking',
  // END Topic 5: ccarp-connections

  // BEGIN Topic 6: ccarp-search-and-uptime (#262)
  'ccarp-pick-a-way-to-search',
  'ccarp-stop-retries-piling-up',
  'ccarp-notice-a-hidden-failure',
  // END Topic 6: ccarp-search-and-uptime

  // BEGIN Topic 7: ccarp-whole-design (#267)
  // Position 2
  'ccarp-pick-where-claude-runs',
  // Position 3
  'ccarp-find-what-breaks-first',
  // Position 4
  'ccarp-pay-for-what-helps',
  // END Topic 7: ccarp-whole-design

  // BEGIN Topic 8: ccarp-fix-a-live-app (#268)
  // Position 1
  'ccarp-make-slow-answers-faster',
  // Position 2
  'ccarp-find-the-real-cause',
  // Position 3
  'ccarp-move-to-a-new-model',
  // END Topic 8: ccarp-fix-a-live-app

  // BEGIN Topic 9: ccarp-rules-and-risks (#269)
  // Topic 9: ccarp-rules-and-risks, position 1
  'ccarp-keep-each-data-rule',
  // Topic 9: ccarp-rules-and-risks, position 2
  'ccarp-rank-the-risks',
  // Topic 9: ccarp-rules-and-risks, position 3
  'ccarp-find-where-bias-begins',
  // END Topic 9: ccarp-rules-and-risks

  // BEGIN Topic 10: ccarp-claude-code-for-teams (#270)
  // Position 3
  'ccarp-run-with-nobody-watching',
  // Position 4
  'ccarp-package-and-lock-claude-code',
  // Position 5
  'ccarp-keep-code-owned',
  // END Topic 10: ccarp-claude-code-for-teams

  // BEGIN Topic 11: ccarp-explain-and-hand-over (#271)
  // Position 1
  'ccarp-promise-what-holds',
  // Position 2
  'ccarp-write-a-decision-record',
  // Position 3
  'ccarp-hand-over-a-live-app',
  // END Topic 11: ccarp-explain-and-hand-over
];

/** Every Shared Lesson that `ccar-p/shared-lessons.yaml` lists, in study order. */
export const CCAR_P_SHARED_LESSON_IDS: readonly string[] = [
  // BEGIN Topic 1: ccarp-who-does-what (#257)
  'ccdvf-workflow-or-agent',
  // END Topic 1: ccarp-who-does-what

  // BEGIN Topic 2: ccarp-stop-misuse (#258)
  'ccdvf-outside-text',
  'ccdvf-stop-the-damage',
  // END Topic 2: ccarp-stop-misuse

  // BEGIN Topic 3: ccarp-test-before-launch (#259)
  'ccdvf-measure-your-app',
  // END Topic 3: ccarp-test-before-launch

  // BEGIN Topic 4: ccarp-model-and-request (#260)
  'ccdvf-effort-and-limits',
  'ccdvf-choose-a-model',
  'ccdvf-place-cache-marks',
  // END Topic 4: ccarp-model-and-request

  // BEGIN Topic 5: ccarp-connections (#261)
  'ccdvf-keep-keys-safe',
  // END Topic 5: ccarp-connections

  // BEGIN Topic 6: ccarp-search-and-uptime (#262)
  'ccdvf-answer-from-documents',
  'ccdvf-handle-api-errors',
  // END Topic 6: ccarp-search-and-uptime

  // BEGIN Topic 7: ccarp-whole-design (#267)
  'ccdvf-who-runs-the-agent',
  // END Topic 7: ccarp-whole-design

  // BEGIN Topic 8: ccarp-fix-a-live-app (#268)
  // END Topic 8: ccarp-fix-a-live-app

  // BEGIN Topic 9: ccarp-rules-and-risks (#269)
  // END Topic 9: ccarp-rules-and-risks

  // BEGIN Topic 10: ccarp-claude-code-for-teams (#270)
  'ccdvf-share-a-team-setup',
  'ccdvf-make-a-rule-hold',
  // END Topic 10: ccarp-claude-code-for-teams

  // BEGIN Topic 11: ccarp-explain-and-hand-over (#271)
  // END Topic 11: ccarp-explain-and-hand-over
];

export const CCAR_P_COURSE_SWEEP_ENTRY: CourseSweepEntry = {
  examCode: 'ccar-p',
  aliases: ['CCAR-P', 'ccar-p-v1.1'],
  label: 'Architect – Professional',
  contentDirRel: 'content/courses/ccar-p',
  manifestRelPath: 'content/courses/ccar-p/release-manifest.yaml',
  syllabusRelPath: 'content/courses/ccar-p/syllabus.yaml',
  lessonsDirRel: 'content/courses/ccar-p/lessons',
  assetsDirRel: 'content/courses/ccar-p/assets',
  expectedLessonCount: CCAR_P_OWN_LESSON_IDS.length,
  expectedStepCount: 4 * CCAR_P_OWN_LESSON_IDS.length,
  expectedTwinCount: 3 * CCAR_P_OWN_LESSON_IDS.length,
  expectedSharedLessonCount: CCAR_P_SHARED_LESSON_IDS.length,
  expectsRealPrivateFiles: false,
  isHidden: true,
  isTestOnly: false,
  e2eReleasePrefix: 'rel-e2e-ccar-p',
  e2eNamespacePrefix: 'ns-e2e-ccar-p',
} as const;

/** Every own Lesson of `ccdv-p` in study order. Each one has 4 Steps and 3 recall twins. */
export const CCDV_P_OWN_LESSON_IDS: readonly string[] = [
  // BEGIN Topic 1: ccdvp-monitoring (#276)
  // Position 1: ccdvp-record-a-run
  'ccdvp-record-a-run',
  // Position 2: ccdvp-alert-on-what-users-feel
  'ccdvp-alert-on-what-users-feel',
  // Position 3: ccdvp-find-the-pattern
  'ccdvp-find-the-pattern',
  // END Topic 1: ccdvp-monitoring

  // BEGIN Topic 2: ccdvp-evaluation (#277)
  // Topic 2, position 1
  'ccdvp-write-the-release-rule',
  // Topic 2, position 4
  'ccdvp-measure-live-quality',
  // END Topic 2: ccdvp-evaluation

  // BEGIN Topic 3: ccdvp-reliability (#278)
  // Position 1
  'ccdvp-stop-calling-a-dead-service',
  // Position 2
  'ccdvp-pick-a-fallback',
  // Position 3
  'ccdvp-find-the-full-limit',
  // END Topic 3: ccdvp-reliability

  // BEGIN Topic 4: ccdvp-releases-and-search (#279)
  // Position 1
  'ccdvp-release-and-roll-back',
  // Position 2
  'ccdvp-find-the-lost-passage',
  // Position 4
  'ccdvp-show-how-sure-you-are',
  // END Topic 4: ccdvp-releases-and-search

  // BEGIN Topic 5: ccdvp-agent-teams (#280)
  // Position 1
  'ccdvp-choose-a-team-shape',
  // Position 4. Positions 2 and 3 are Shared Lessons.
  'ccdvp-hold-a-workers-call',
  // Position 5
  'ccdvp-let-the-numbers-decide',
  // END Topic 5: ccdvp-agent-teams

  // BEGIN Topic 6: ccdvp-long-runs (#281)
  // Position 1
  'ccdvp-survive-a-restart',
  // Position 2
  'ccdvp-keep-a-long-run-small',
  // END Topic 6: ccdvp-long-runs

  // BEGIN Topic 7: ccdvp-incidents (#286)
  // Position 1
  'ccdvp-find-the-first-wrong-step',
  // Position 2
  'ccdvp-contain-and-roll-back',
  // Position 3
  'ccdvp-learn-from-the-incident',
  // END Topic 7: ccdvp-incidents

  // BEGIN Topic 8: ccdvp-cost-and-speed (#287)
  // Position 1
  'ccdvp-forecast-the-bill',
  // Position 2
  'ccdvp-share-limits-fairly',
  // Position 3
  'ccdvp-make-it-faster',
  // END Topic 8: ccdvp-cost-and-speed

  // BEGIN Topic 9: ccdvp-security (#288)
  // Position 1
  'ccdvp-choose-the-guards',
  // Position 2
  'ccdvp-attack-your-own-agent',
  // Position 3
  'ccdvp-give-agents-an-identity',
  // END Topic 9: ccdvp-security

  // BEGIN Topic 10: ccdvp-coding-fleets (#289)
  // Position 1
  'ccdvp-split-work-across-agents',
  // Position 3
  'ccdvp-let-a-reviewer-earn-the-gate',
  // END Topic 10: ccdvp-coding-fleets

  // BEGIN Topic 11: ccdvp-unattended-and-company (#290)
  // Position 1
  'ccdvp-leave-a-run-alone',
  // Position 2
  'ccdvp-set-rules-for-the-company',
  // END Topic 11: ccdvp-unattended-and-company
];

/** Every Shared Lesson that `ccdv-p/shared-lessons.yaml` lists, in study order. */
export const CCDV_P_SHARED_LESSON_IDS: readonly string[] = [
  // BEGIN Topic 1: ccdvp-monitoring (#276)
  // END Topic 1: ccdvp-monitoring

  // BEGIN Topic 2: ccdvp-evaluation (#277)
  'topic-5-3-lesson-1',
  //#check-the-judge# 'ccarp-check-the-judge',
  // END Topic 2: ccdvp-evaluation

  // BEGIN Topic 3: ccdvp-reliability (#278)
  // END Topic 3: ccdvp-reliability

  // BEGIN Topic 4: ccdvp-releases-and-search (#279)
  'topic-5-3-lesson-2',
  // END Topic 4: ccdvp-releases-and-search

  // BEGIN Topic 5: ccdvp-agent-teams (#280)
  // Position 2
  'topic-5-2-lesson-2',
  // Position 3, as soon as #257 is merged
  //#check-a-team-of-agents# 'ccarp-check-a-team-of-agents',
  // END Topic 5: ccdvp-agent-teams

  // BEGIN Topic 6: ccdvp-long-runs (#281)
  // END Topic 6: ccdvp-long-runs

  // BEGIN Topic 7: ccdvp-incidents (#286)
  // END Topic 7: ccdvp-incidents

  // BEGIN Topic 8: ccdvp-cost-and-speed (#287)
  // END Topic 8: ccdvp-cost-and-speed

  // BEGIN Topic 9: ccdvp-security (#288)
  // END Topic 9: ccdvp-security

  // BEGIN Topic 10: ccdvp-coding-fleets (#289)
  // Position 2: 3.4.2
  'topic-3-4-lesson-2',
  // END Topic 10: ccdvp-coding-fleets

  // BEGIN Topic 11: ccdvp-unattended-and-company (#290)
  // END Topic 11: ccdvp-unattended-and-company
];

export const CCDV_P_COURSE_SWEEP_ENTRY: CourseSweepEntry = {
  examCode: 'ccdv-p',
  aliases: ['CCDV-P', 'ccdv-p-v1.0'],
  label: 'Developer – Professional',
  contentDirRel: 'content/courses/ccdv-p',
  manifestRelPath: 'content/courses/ccdv-p/release-manifest.yaml',
  syllabusRelPath: 'content/courses/ccdv-p/syllabus.yaml',
  lessonsDirRel: 'content/courses/ccdv-p/lessons',
  assetsDirRel: 'content/courses/ccdv-p/assets',
  expectedLessonCount: CCDV_P_OWN_LESSON_IDS.length,
  expectedStepCount: 4 * CCDV_P_OWN_LESSON_IDS.length,
  expectedTwinCount: 3 * CCDV_P_OWN_LESSON_IDS.length,
  expectedSharedLessonCount: CCDV_P_SHARED_LESSON_IDS.length,
  expectsRealPrivateFiles: false,
  isHidden: true,
  isTestOnly: false,
  e2eReleasePrefix: 'rel-e2e-ccdv-p',
  e2eNamespacePrefix: 'ns-e2e-ccdv-p',
} as const;

export const DEMO_F_COURSE_SWEEP_ENTRY: CourseSweepEntry = {
  examCode: 'demo-f',
  aliases: ['DEMO-F'],
  label: 'Demo – Foundations',
  contentDirRel: 'tests/fixtures/demo-f',
  manifestRelPath: 'tests/fixtures/demo-f/release-manifest.yaml',
  syllabusRelPath: 'tests/fixtures/demo-f/syllabus.yaml',
  lessonsDirRel: 'tests/fixtures/demo-f/lessons',
  assetsDirRel: 'tests/fixtures/demo-f/assets',
  expectedLessonCount: 1,
  expectedStepCount: 4,
  expectedTwinCount: 3,
  expectedSharedLessonCount: 0,
  expectsRealPrivateFiles: false,
  isHidden: true,
  isTestOnly: true,
  e2eReleasePrefix: 'rel-e2e-demo-f',
  e2eNamespacePrefix: 'ns-e2e-demo-f',
} as const;

const ALL_SWEEP_COURSE_ENTRIES: readonly CourseSweepEntry[] = [
  CCAR_F_COURSE_SWEEP_ENTRY,
  CCDV_F_COURSE_SWEEP_ENTRY,
  CCAR_P_COURSE_SWEEP_ENTRY,
  CCDV_P_COURSE_SWEEP_ENTRY,
  DEMO_F_COURSE_SWEEP_ENTRY,
] as const;

/**
 * Returns true iff the non-production test-adapter gate is active:
 * `NODE_ENV === 'test' || INTROSPECT_TEST_ADAPTERS === '1'`, and strictly false whenever
 * `NODE_ENV === 'production'` or `VERCEL_ENV` is `'production'` or `'preview'`.
 */
export function isCourseRegistryTestAdapterEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (
    env.NODE_ENV === 'production' ||
    env.VERCEL_ENV === 'production' ||
    env.VERCEL_ENV === 'preview'
  ) {
    return false;
  }
  return env.NODE_ENV === 'test' || env.INTROSPECT_TEST_ADAPTERS === '1';
}

/**
 * Lists all courses registered in the shared sweep registry for the active environment.
 */
export function listRegisteredSweepCourses(options?: {
  env?: NodeJS.ProcessEnv;
  excludeTestOnly?: boolean;
}): readonly CourseSweepEntry[] {
  const env = options?.env ?? process.env;
  const includeTestOnly = !options?.excludeTestOnly && isCourseRegistryTestAdapterEnabled(env);
  return includeTestOnly
    ? ALL_SWEEP_COURSE_ENTRIES
    : ALL_SWEEP_COURSE_ENTRIES.filter((entry) => !entry.isTestOnly);
}

function matchRegisteredEntry(
  rawExamCode: string,
  registered: readonly CourseSweepEntry[]
): CourseSweepEntry | null {
  const normalized = rawExamCode.trim().toLowerCase();
  if (!normalized) return null;
  for (const entry of registered) {
    if (entry.examCode.toLowerCase() === normalized) return entry;
    if (entry.aliases.some((alias) => alias.toLowerCase() === normalized)) return entry;
  }
  return null;
}

/**
 * Resolves the active course list for a Vitest, Playwright, or CLI sweep, applying an explicit
 * `examCode` option or the `EXAM_CODE` environment variable.
 *
 * Fails closed (throws) when `examCode` / `EXAM_CODE` names an unknown course or a test-only
 * course (`demo-f`) while the test-adapter gate is disabled.
 */
export function resolveSweepCourses(options?: {
  examCode?: string | null;
  env?: NodeJS.ProcessEnv;
  excludeTestOnly?: boolean;
}): readonly CourseSweepEntry[] {
  const env = options?.env ?? process.env;
  const registered = listRegisteredSweepCourses({ env });
  const rawFilter =
    options?.examCode !== undefined ? (options.examCode ?? '').trim() : (env.EXAM_CODE ?? '').trim();

  if (!rawFilter) {
    return options?.excludeTestOnly
      ? registered.filter((entry) => !entry.isTestOnly)
      : registered;
  }

  const matched = matchRegisteredEntry(rawFilter, registered);
  if (!matched) {
    const known = registered.map((c) => c.examCode).join(', ');
    throw new Error(
      `Unknown or unregistered sweep exam code "${rawFilter}" (available in this environment: ${known})`
    );
  }

  if (options?.excludeTestOnly && matched.isTestOnly) {
    return [];
  }
  return [matched];
}

export function getSweepCourseByCode(
  examCode: string,
  options?: { env?: NodeJS.ProcessEnv }
): CourseSweepEntry {
  const matches = resolveSweepCourses({ examCode, env: options?.env });
  return matches[0];
}

export interface ResolvedCourseSweepPaths {
  readonly contentDir: string;
  readonly manifestPath: string;
  readonly syllabusPath: string;
  readonly lessonsDir: string;
  readonly assetsDir: string;
}

export function resolveCourseSweepPaths(
  entry: CourseSweepEntry,
  repoRoot: string = SWEEP_REPO_ROOT
): ResolvedCourseSweepPaths {
  return {
    contentDir: path.resolve(repoRoot, entry.contentDirRel),
    manifestPath: path.resolve(repoRoot, entry.manifestRelPath),
    syllabusPath: path.resolve(repoRoot, entry.syllabusRelPath),
    lessonsDir: path.resolve(repoRoot, entry.lessonsDirRel),
    assetsDir: path.resolve(repoRoot, entry.assetsDirRel),
  };
}

export interface CourseManifestFileList {
  readonly versionLabel: string;
  readonly syllabus: string;
  readonly lessons: readonly string[];
  readonly widgetAssets: readonly string[];
}

export function readCourseManifestFileList(
  entry: CourseSweepEntry,
  repoRoot: string = SWEEP_REPO_ROOT
): CourseManifestFileList {
  const { manifestPath } = resolveCourseSweepPaths(entry, repoRoot);
  const parsed = parseYaml(fs.readFileSync(manifestPath, 'utf8')) as {
    version_label?: unknown;
    syllabus?: unknown;
    lessons?: unknown;
    widget_assets?: unknown;
  };
  return {
    versionLabel: typeof parsed?.version_label === 'string' ? parsed.version_label : entry.examCode,
    syllabus: typeof parsed?.syllabus === 'string' ? parsed.syllabus : 'syllabus.yaml',
    lessons: Array.isArray(parsed?.lessons) ? parsed.lessons.map(String) : [],
    widgetAssets: Array.isArray(parsed?.widget_assets) ? parsed.widget_assets.map(String) : [],
  };
}

/** The Lessons of a loaded release that live in the Course's own folder. */
export function ownLessonsOf<T extends { sharedCopy?: unknown }>(release: {
  lessons: readonly T[];
}): T[] {
  return release.lessons.filter((bundle) => !bundle.sharedCopy);
}

export function walkCourseYamlFiles(dirAbs: string): string[] {
  if (!fs.existsSync(dirAbs)) return [];
  const results: string[] = [];
  const walk = (cur: string): void => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.(?:ya?ml)$/i.test(entry.name)) {
        results.push(full);
      }
    }
  };
  walk(dirAbs);
  return results.sort();
}

/**
 * Builds deterministic synthetic `SelectedStepSources[]` (1 official docs passage +
 * 1 exam-guide passage per Step) so non-`ccar-f` test fixtures (e.g. `demo-f`) satisfy
 * Gate 3 (`checkStepSources`) when published and activated in Vitest/Playwright runs
 * without hitting live Pinecone.
 */
export function buildFixtureStepSourcesForLessons(
  examCode: ExamCode,
  lessons: ReadonlyArray<{
    lesson: {
      lesson_id: string;
      teaching_beats: ReadonlyArray<{ beat_id: string }>;
    };
  }>
): SelectedStepSources[] {
  const guideDocSlug = `exam-guide/${examCode}-v${defaultGuideVersionForExam(examCode)}`;
  const docsDocSlug = 'platform/streaming';
  const docsUrl = 'https://platform.claude.com/docs/en/build-with-claude/streaming';
  const guideUrl = 'https://platform.claude.com/docs/en/build-with-claude/overview';
  const docsText = `Official ${examCode} reference documentation for Messages API request structure and streaming events.`;
  const guideText = `Official ${examCode} exam guide scope summary for Messages API requests and streamed responses.`;
  const docsSha = computeChunkSha256(docsText);
  const guideSha = computeChunkSha256(guideText);

  const out: SelectedStepSources[] = [];
  for (const bundle of lessons) {
    for (const beat of bundle.lesson.teaching_beats) {
      out.push({
        lessonId: bundle.lesson.lesson_id,
        beatId: beat.beat_id,
        sources: [
          {
            rank: 1,
            origin: 'docs',
            sectionKey: `${docsDocSlug}#overview`,
            docSlug: docsDocSlug,
            docTitle: 'Streaming Messages',
            headingPath: 'Build with Claude > Streaming',
            citationUrl: docsUrl,
            scopeStatus: 'in_scope',
            corpusVersion: '2026-12-27',
            closestChunkId: `${docsDocSlug}#overview#000`,
            parts: [
              {
                chunkId: `${docsDocSlug}#overview#000`,
                chunkIndex: 0,
                contentSha256: docsSha,
                citationUrl: docsUrl,
                text: docsText,
              },
            ],
          },
          {
            rank: 2,
            origin: 'exam_guide',
            sectionKey: `${guideDocSlug}#overview`,
            docSlug: guideDocSlug,
            docTitle: `${examCode.toUpperCase()} Exam Guide`,
            headingPath: 'Exam Guide > Overview',
            citationUrl: guideUrl,
            scopeStatus: 'in_scope',
            corpusVersion: '2026-12-27',
            closestChunkId: `${guideDocSlug}#overview#000`,
            parts: [
              {
                chunkId: `${guideDocSlug}#overview#000`,
                chunkIndex: 0,
                contentSha256: guideSha,
                citationUrl: guideUrl,
                text: guideText,
              },
            ],
          },
        ],
      });
    }
  }
  return out;
}
