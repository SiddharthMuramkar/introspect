export const LOOK_LOCK_DOCKER_IMAGE =
  'mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199' as const;

export const LOOK_LOCK_VIEWPORTS = [
  { id: '1512x850', width: 1512, height: 850 },
  { id: '1728x990', width: 1728, height: 990 },
] as const;

export type LookLockViewportId = (typeof LOOK_LOCK_VIEWPORTS)[number]['id'];

export const LOOK_LOCK_BASELINES_REL_DIR = 'tests/visual/baselines' as const;
export const LOOK_LOCK_ALLOWED_CHANGES_REL_PATH = 'tests/visual/allowed-changes.txt' as const;
export const LOOK_LOCK_DESIGN_TOKENS_REL_PATH = 'tests/visual/design-tokens.baseline.json' as const;
export const LOOK_LOCK_DESIGN_TOKEN_MIGRATION_REL_PATH =
  'tests/visual/design-token-migration.json' as const;
export const LOOK_LOCK_SAMPLE_COURSE_REL_DIR = 'content/fixtures/look-lock' as const;
export const LOOK_LOCK_FROZEN_SAMPLES_REL_DIR = 'content/fixtures/look-lock-frozen' as const;

/** Fixed UTC timestamp used for server + browser clocks during visual capture. */
export const LOOK_LOCK_FIXED_NOW_ISO = '2026-06-15T14:00:00.000Z' as const;

export const LOOK_LOCK_SCREENSHOT_NAMES = [
  // Visitor pages (7)
  'landing',
  'sign-in',
  'sign-up',
  'reset-password',
  'forgot-password',
  'verify-email',
  'page-not-found',

  // Course (12)
  'course-new',
  'course-part-way',
  'course-test-failed',
  'course-next-fix',
  'course-questions',
  'topic',
  'topic-practice',
  'topic-test-failed',
  'about-exam',
  'about-exam-open',
  'about-exam-words',
  'about-exam-differences',

  // Lesson page (10)
  'lesson',
  'lesson-whole',
  'lesson-quiz',
  'lesson-quiz-answered',
  'lesson-quiz-done',
  'lesson-end',
  'lesson-end-missed',
  'lesson-signed-out',
  'lesson-not-found',
  'lesson-next-fix',

  // Tutor panel (14)
  'tutor-start',
  'tutor-reply',
  'tutor-source-open',
  'tutor-table',
  'tutor-new-view-link',
  'tutor-guest-limit',
  'tutor-limit',
  'tutor-few-left',
  'tutor-wait-a-minute',
  'tutor-long-replies',
  'tutor-shared-limit',
  'tutor-stopped',
  'tutor-stopped-early',
  'tutor-interrupted',

  // Quick check (4)
  'quick-check',
  'quick-check-wrong',
  'quick-check-right',
  'quick-check-no-answer',

  // Scenario Walkthrough (6)
  'walkthrough',
  'walkthrough-outcome',
  'walkthrough-others-open',
  'walkthrough-next-step',
  'walkthrough-complete',
  'walkthrough-row-open',

  // Simulator (8)
  'simulator',
  'simulator-running',
  'simulator-pass',
  'simulator-violation',
  'simulator-safety-stop',
  'simulator-rules-pass',
  'simulator-rules-changed',
  'simulator-no-answer',

  // Config inspector (9)
  'config',
  'config-errors',
  'config-pass',
  'config-compare',
  'config-step-done',
  'config-check-again',
  'config-compare-line',
  'config-conflict',
  'config-example',

  // Diagram (3)
  'diagram',
  'diagram-part-open',
  'diagram-guest-limit',

  // Request Lab (10)
  'request-lab',
  'request-lab-reply',
  'request-lab-done',
  'request-lab-build',
  'request-lab-error',
  'request-lab-two-results',
  'request-lab-size',
  'request-lab-size-reply',
  'request-lab-cache',
  'request-lab-cache-read',

  // What-if Lab (9)
  'what-if',
  'what-if-result',
  'what-if-goal',
  'what-if-run-again',
  'change-a-fact',
  'change-a-fact-wrong',
  'change-a-fact-switched',
  'change-a-fact-trick',
  'change-a-fact-done',

  // New view (1)
  'another-way',

  // Topic Test (13)
  'test-start',
  'test-start-practice',
  'test-start-running',
  'test-question',
  'test-offline',
  'test-review',
  'test-submit-blocked',
  'test-ended-elsewhere',
  'test-results-pass',
  'test-results-practice',
  'test-results-fail',
  'test-results-round-done',
  'test-results-difference',

  // Mock Exam (20)
  'mocks',
  'mocks-new-scenarios',
  'mock-start',
  'mock-start-readiness',
  'mock-start-readiness-open',
  'mock-start-running',
  'mock-start-no-reply',
  'mock-question',
  'mock-question-waiting',
  'mock-not-saved',
  'mock-offline',
  'mock-time-up-offline',
  'mock-ended-elsewhere',
  'mock-review',
  'mock-submit-blocked',
  'mock-submit-no-reply',
  'mock-results',
  'mock-results-blank',
  'mock-results-all-objectives',
  'mock-results-round-done',

  // Going over mistakes (3)
  'debrief',
  'debrief-question',
  'debrief-cited',

  // Daily recall questions (3)
  'questions',
  'questions-answered',
  'questions-end',

  // Two-course Home & account menu switcher (3)
  'landing-two-courses',
  'landing-signed-in-two-courses',
  'account-menu-two-courses',

  // Two-course Course, 8-area bar, Mock Exams, and About (#224) (4)
  'course-two-courses',
  'course-eight-areas',
  'mocks-two-courses',
  'about-exam-two-courses',

  // Flat Mock Exam & eight-area Topic Test results (#225) (5)
  'mock-start-flat',
  'mock-question-flat',
  'mock-review-flat',
  'mock-results-flat',
  'test-results-eight-areas',

  // Multiple-response Topic Test question & results (#226) (2)
  'test-question-multi',
  'test-results-multi',
] as const;

export type LookLockScreenshotName = (typeof LOOK_LOCK_SCREENSHOT_NAMES)[number];

export const LOOK_LOCK_SCREENSHOT_NAME_SET: ReadonlySet<string> = new Set(
  LOOK_LOCK_SCREENSHOT_NAMES
);

export function assertLinuxX64ForScreenshots(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): void {
  if (platform === 'darwin') {
    throw new Error(
      'Direct screenshot runs on macOS are refused because font rendering differs from Linux CI. ' +
        'Run `pnpm look:check` (or `bash scripts/look-lock.sh check`) to run inside the pinned linux/amd64 Playwright container.'
    );
  }
  if (platform !== 'linux' || arch !== 'x64') {
    throw new Error(
      `Look-lock screenshots must run inside the pinned linux/amd64 Playwright container (current: ${platform}/${arch}). ` +
        'Run `pnpm look:check` (or `bash scripts/look-lock.sh check`).'
    );
  }
}
