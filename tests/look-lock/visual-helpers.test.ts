import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureUnclippedLessonRegion, captureUnclippedWidget } from '../visual/helpers';

function createMockPage(boundingBox: {
  x: number;
  y: number;
  width: number;
  height: number;
}): {
  page: Page;
  screenshotCalls: Array<Record<string, unknown>>;
} {
  const screenshotCalls: Array<Record<string, unknown>> = [];
  const page = {
    mouse: {
      move: vi.fn(async () => undefined),
    },
    evaluate: vi.fn(async () => undefined),
    screenshot: vi.fn(async (opts: Record<string, unknown>) => {
      screenshotCalls.push(opts);
      return Buffer.from('fake-png');
    }),
    locator: vi.fn(() => ({
      first: () => ({
        boundingBox: vi.fn(async () => boundingBox),
      }),
    })),
  } as unknown as Page;

  return { page, screenshotCalls };
}

describe('tests/visual/helpers — captureUnclippedLessonRegion sub-pixel bottom edge', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('preserves exact default height when includeBottomEdge is omitted or false, and includes the bottom edge when true', async () => {
    const captureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-visual-clip-'));
    tempDirs.push(captureDir);

    // Sub-pixel y (200.6) + height (400.7) ends at 601.3.
    // Floor(y) = 200, ceil(height) = 401 -> stops at 601 (chops 0.3px / 1px bottom border).
    // With includeBottomEdge: true -> ceil(200.6 + 400.7) - 200 = 402 -> reaches 602.
    const subPixelBox = { x: 100.4, y: 200.6, width: 712, height: 400.7 };

    const defaultRun = createMockPage(subPixelBox);
    await captureUnclippedLessonRegion(
      defaultRun.page,
      captureDir,
      '1512x850',
      'default-clip',
      async () => subPixelBox
    );
    expect(defaultRun.screenshotCalls).toHaveLength(1);
    expect(defaultRun.screenshotCalls[0]?.clip).toEqual({
      x: 100,
      y: 200,
      width: 712,
      height: 401,
    });

    const falseRun = createMockPage(subPixelBox);
    await captureUnclippedLessonRegion(
      falseRun.page,
      captureDir,
      '1512x850',
      'false-clip',
      async () => subPixelBox,
      { includeBottomEdge: false }
    );
    expect(falseRun.screenshotCalls).toHaveLength(1);
    expect(falseRun.screenshotCalls[0]?.clip).toEqual({
      x: 100,
      y: 200,
      width: 712,
      height: 401,
    });

    const trueRun = createMockPage(subPixelBox);
    await captureUnclippedLessonRegion(
      trueRun.page,
      captureDir,
      '1512x850',
      'bottom-edge-clip',
      async () => subPixelBox,
      { includeBottomEdge: true }
    );
    expect(trueRun.screenshotCalls).toHaveLength(1);
    expect(trueRun.screenshotCalls[0]?.clip).toEqual({
      x: 100,
      y: 200,
      width: 712,
      height: 402,
    });

    const widgetRun = createMockPage(subPixelBox);
    await captureUnclippedWidget(
      widgetRun.page,
      '[data-testid="request-lab-widget"]',
      captureDir,
      '1512x850',
      'widget-bottom-edge',
      { includeBottomEdge: true }
    );
    expect(widgetRun.screenshotCalls).toHaveLength(1);
    expect(widgetRun.screenshotCalls[0]?.clip).toEqual({
      x: 100,
      y: 200,
      width: 712,
      height: 402,
    });
  });

  it('keeps integer bounds unchanged when includeBottomEdge is true', async () => {
    const captureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-visual-clip-'));
    tempDirs.push(captureDir);

    const exactBox = { x: 100, y: 200, width: 712, height: 400 };
    const run = createMockPage(exactBox);
    await captureUnclippedLessonRegion(
      run.page,
      captureDir,
      '1512x850',
      'exact-clip',
      async () => exactBox,
      { includeBottomEdge: true }
    );
    expect(run.screenshotCalls[0]?.clip).toEqual({
      x: 100,
      y: 200,
      width: 712,
      height: 400,
    });
  });
});
