import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { captureFullViewportSnapshot } from '../baselines/ccar-f-pages/capture';
import {
  assertStrictBaselineMatch,
  type SingleCourseViewportBaseline,
} from '../baselines/ccar-f-pages/schema';
import {
  resetSingleCourseBaselineLearners,
  seedSingleCourseBaselineRelease,
} from '../baselines/ccar-f-pages/seed-single-course';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const BASELINES_DIR = path.resolve(process.cwd(), 'tests/baselines/ccar-f-pages');

async function readCommittedBaseline(fileName: string): Promise<SingleCourseViewportBaseline> {
  const raw = await fs.readFile(path.join(BASELINES_DIR, fileName), 'utf8');
  return JSON.parse(raw) as SingleCourseViewportBaseline;
}

test.describe('Issue #203 — Single-course Architect Foundations page, account menu, metadata & viewport baselines', () => {
  test.beforeAll(async () => {
    await seedSingleCourseBaselineRelease(TEST_DB_URL);
  });

  test.beforeEach(async () => {
    await resetSingleCourseBaselineLearners(TEST_DB_URL);
  });

  test('matches committed laptop (1512x850) single-course baseline across home, Course, Mock exams, About the exam, Lesson 1.1.1, and open account menu @desktop-only', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const actual = await captureFullViewportSnapshot(page, {
      name: 'laptop-1512x850',
      width: 1512,
      height: 850,
    });
    const expected = await readCommittedBaseline('laptop-1512x850.baseline.json');
    assertStrictBaselineMatch(actual, expected, 'laptop-1512x850.baseline.json');
    expect(actual).toStrictEqual(expected);
  });

  test('matches committed phone (390x844) single-course baseline across home, Course, Mock exams, About the exam, Lesson 1.1.1, and open account menu', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const actual = await captureFullViewportSnapshot(page, {
      name: 'phone-390x844',
      width: 390,
      height: 844,
    });
    const expected = await readCommittedBaseline('phone-390x844.baseline.json');
    assertStrictBaselineMatch(actual, expected, 'phone-390x844.baseline.json');
    expect(actual).toStrictEqual(expected);
  });
});
