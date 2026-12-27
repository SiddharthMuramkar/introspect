import { describe, expect, it } from 'vitest';
import {
  LOOK_LOCK_SCREENSHOT_NAMES,
  LOOK_LOCK_VIEWPORTS,
  assertLinuxX64ForScreenshots,
} from '@/lib/look-lock/manifest';

describe('Look-lock manifest and Linux x64 host guard', () => {
  it('defines all 58 unique canonical screenshot names across both laptop viewports (1512x850 and 1728x990)', () => {
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toHaveLength(58);
    expect(new Set(LOOK_LOCK_SCREENSHOT_NAMES).size).toBe(58);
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
