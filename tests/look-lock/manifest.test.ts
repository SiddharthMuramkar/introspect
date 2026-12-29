import { describe, expect, it } from 'vitest';
import {
  LOOK_LOCK_SCREENSHOT_NAMES,
  LOOK_LOCK_VIEWPORTS,
  assertLinuxX64ForScreenshots,
} from '@/lib/look-lock/manifest';

describe('Look-lock manifest and Linux x64 host guard', () => {
  it('defines all 132 unique canonical screenshot names across both laptop viewports (1512x850 and 1728x990)', () => {
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toHaveLength(132);
    expect(new Set(LOOK_LOCK_SCREENSHOT_NAMES).size).toBe(132);
    for (const name of [
      'lesson-quiz-done',
      'course-test-failed',
      'topic-test-failed',
      'mock-start-readiness',
      'mock-start-readiness-open',
      'mock-results-all-objectives',
      'lesson-next-fix',
      'course-next-fix',
      'mock-results-round-done',
      'test-results-round-done',
    ]) {
      expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain(name);
    }
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('config-step-done');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('config-check-again');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('config-compare-line');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('config-example');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('mock-question-waiting');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('mock-start-running');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('test-start-running');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('walkthrough-others-open');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('walkthrough-row-open');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('simulator-safety-stop');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('simulator-rules-pass');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('simulator-rules-changed');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('tutor-stopped');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('tutor-stopped-early');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('tutor-interrupted');
    for (const name of [
      'mock-not-saved',
      'mock-offline',
      'test-offline',
      'mock-submit-blocked',
      'test-submit-blocked',
      'mock-submit-no-reply',
      'mock-time-up-offline',
      'mock-results-blank',
      'mock-start-no-reply',
      'mock-ended-elsewhere',
      'test-ended-elsewhere',
    ]) {
      expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain(name);
    }
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('tutor-table');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('tutor-new-view-link');
    for (const name of [
      'lesson-signed-out',
      'lesson-not-found',
      'config-conflict',
      'simulator-no-answer',
      'quick-check-no-answer',
    ]) {
      expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain(name);
    }
    for (const name of [
      'tutor-few-left',
      'tutor-wait-a-minute',
      'tutor-long-replies',
      'tutor-shared-limit',
      'diagram-guest-limit',
      'debrief-cited',
      'course-questions',
      'questions',
      'questions-answered',
      'questions-end',
      'mocks-new-scenarios',
      'about-exam-words',
      'about-exam-differences',
      'test-results-difference',
    ]) {
      expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain(name);
    }
    expect(LOOK_LOCK_VIEWPORTS).toEqual([
      { id: '1512x850', width: 1512, height: 850 },
      { id: '1728x990', width: 1728, height: 990 },
    ]);
  });

  it('refuses direct macOS and non-linux-x64 screenshot runs while allowing linux/x64', () => {
    expect(() => assertLinuxX64ForScreenshots('darwin', 'arm64')).toThrow(/macOS.*refused/i);
    expect(() => assertLinuxX64ForScreenshots('darwin', 'x64')).toThrow(/macOS.*refused/i);
    expect(() => assertLinuxX64ForScreenshots('linux', 'arm64')).toThrow(/linux\/amd64/i);
    expect(() => assertLinuxX64ForScreenshots('win32', 'x64')).toThrow(/linux\/amd64/i);
    expect(() => assertLinuxX64ForScreenshots('linux', 'x64')).not.toThrow();
  });
});
