import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  CCAR_F_COURSE_SWEEP_ENTRY,
  CCAR_P_COURSE_SWEEP_ENTRY,
  CCAR_P_OWN_LESSON_IDS,
  CCAR_P_SHARED_LESSON_IDS,
  CCDV_F_COURSE_SWEEP_ENTRY,
  CCDV_F_OWN_LESSON_IDS,
  CCDV_P_COURSE_SWEEP_ENTRY,
  CCDV_P_OWN_LESSON_IDS,
  CCDV_P_SHARED_LESSON_IDS,
  DEMO_F_COURSE_SWEEP_ENTRY,
  getSweepCourseByCode,
  isCourseRegistryTestAdapterEnabled,
  listRegisteredSweepCourses,
  readCourseManifestFileList,
  resolveCourseSweepPaths,
  resolveSweepCourses,
  walkCourseYamlFiles,
} from './course-registry';

describe('Shared multi-exam course-list registry (tests/helpers/course-registry.ts)', () => {
  it('pins ccar-f to exact 38 Lessons, 152 Steps, and 114 recall twins with expectsRealPrivateFiles=true', () => {
    expect(CCAR_F_COURSE_SWEEP_ENTRY.examCode).toBe('ccar-f');
    expect(CCAR_F_COURSE_SWEEP_ENTRY.expectedLessonCount).toBe(38);
    expect(CCAR_F_COURSE_SWEEP_ENTRY.expectedStepCount).toBe(152);
    expect(CCAR_F_COURSE_SWEEP_ENTRY.expectedTwinCount).toBe(114);
    expect(CCAR_F_COURSE_SWEEP_ENTRY.expectsRealPrivateFiles).toBe(true);
    expect(CCAR_F_COURSE_SWEEP_ENTRY.isTestOnly).toBe(false);

    const manifest = readCourseManifestFileList(CCAR_F_COURSE_SWEEP_ENTRY);
    expect(manifest.lessons).toHaveLength(38);
    const { lessonsDir } = resolveCourseSweepPaths(CCAR_F_COURSE_SWEEP_ENTRY);
    expect(walkCourseYamlFiles(lessonsDir)).toHaveLength(38);
  });

  it('lists ccdv-f everywhere as a hidden Course with its own Lessons in study order and no private files', () => {
    expect(CCDV_F_COURSE_SWEEP_ENTRY).toMatchObject({
      examCode: 'ccdv-f',
      expectedSharedLessonCount: 23,
      expectsRealPrivateFiles: false,
      isHidden: true,
      isTestOnly: false,
    });
    const lessonFiles = readCourseManifestFileList(CCDV_F_COURSE_SWEEP_ENTRY).lessons;
    expect(lessonFiles.map((file) => path.basename(file, '.yaml'))).toEqual(CCDV_F_OWN_LESSON_IDS);
    const { lessonsDir } = resolveCourseSweepPaths(CCDV_F_COURSE_SWEEP_ENTRY);
    expect(walkCourseYamlFiles(lessonsDir)).toHaveLength(CCDV_F_OWN_LESSON_IDS.length);
  });

  it.each([
    [CCAR_P_COURSE_SWEEP_ENTRY, CCAR_P_OWN_LESSON_IDS, CCAR_P_SHARED_LESSON_IDS],
    [CCDV_P_COURSE_SWEEP_ENTRY, CCDV_P_OWN_LESSON_IDS, CCDV_P_SHARED_LESSON_IDS],
  ] as const)(
    'lists $examCode as a hidden Course whose files match the Lesson list of each Topic',
    (entry, ownIds, sharedIds) => {
      expect(entry).toMatchObject({
        expectsRealPrivateFiles: false,
        isHidden: true,
        isTestOnly: false,
      });
      const { contentDir, lessonsDir } = resolveCourseSweepPaths(entry);
      expect(
        readCourseManifestFileList(entry).lessons.map((file) => path.basename(file, '.yaml'))
      ).toEqual(ownIds);
      expect(walkCourseYamlFiles(lessonsDir)).toHaveLength(ownIds.length);
      const shared = parseYaml(
        fs.readFileSync(path.join(contentDir, 'shared-lessons.yaml'), 'utf8')
      ) as { shared_lessons: Array<{ lesson_id: string }> };
      expect(shared.shared_lessons.map((s) => s.lesson_id)).toEqual(sharedIds);
      const manifest = parseYaml(
        fs.readFileSync(path.join(contentDir, 'release-manifest.yaml'), 'utf8')
      ) as { shared_lessons?: string };
      expect(manifest.shared_lessons).toBe(
        sharedIds.length > 0 ? 'shared-lessons.yaml' : undefined
      );
    }
  );

  it('registers demo-f only when test-adapter gate is enabled and never in production or preview', () => {
    expect(isCourseRegistryTestAdapterEnabled({ NODE_ENV: 'test' })).toBe(true);
    expect(
      isCourseRegistryTestAdapterEnabled({ NODE_ENV: 'development', INTROSPECT_TEST_ADAPTERS: '1' })
    ).toBe(true);
    expect(isCourseRegistryTestAdapterEnabled({ NODE_ENV: 'development' })).toBe(false);
    expect(
      isCourseRegistryTestAdapterEnabled({ NODE_ENV: 'production', INTROSPECT_TEST_ADAPTERS: '1' })
    ).toBe(false);
    expect(
      isCourseRegistryTestAdapterEnabled({
        NODE_ENV: 'test',
        VERCEL_ENV: 'production',
        INTROSPECT_TEST_ADAPTERS: '1',
      })
    ).toBe(false);
    expect(
      isCourseRegistryTestAdapterEnabled({
        NODE_ENV: 'test',
        VERCEL_ENV: 'preview',
        INTROSPECT_TEST_ADAPTERS: '1',
      })
    ).toBe(false);

    expect(
      listRegisteredSweepCourses({ env: { NODE_ENV: 'test' } }).map((c) => c.examCode)
    ).toEqual(['ccar-f', 'ccdv-f', 'ccar-p', 'ccdv-p', 'demo-f']);
    expect(
      listRegisteredSweepCourses({ env: { NODE_ENV: 'development' } }).map((c) => c.examCode)
    ).toEqual(['ccar-f', 'ccdv-f', 'ccar-p', 'ccdv-p']);
    expect(
      listRegisteredSweepCourses({
        env: { NODE_ENV: 'development', INTROSPECT_TEST_ADAPTERS: '1' },
      }).map((c) => c.examCode)
    ).toEqual(['ccar-f', 'ccdv-f', 'ccar-p', 'ccdv-p', 'demo-f']);

    expect(DEMO_F_COURSE_SWEEP_ENTRY.expectsRealPrivateFiles).toBe(false);
    expect(DEMO_F_COURSE_SWEEP_ENTRY.isHidden).toBe(true);
    expect(DEMO_F_COURSE_SWEEP_ENTRY.isTestOnly).toBe(true);
    expect(DEMO_F_COURSE_SWEEP_ENTRY.expectedTwinCount).toBe(
      3 * DEMO_F_COURSE_SWEEP_ENTRY.expectedLessonCount
    );
  });

  it('filters courses via EXAM_CODE / aliases, excludes test-only courses on update mode, and fails closed on unknown codes', () => {
    expect(
      resolveSweepCourses({ env: { NODE_ENV: 'test', EXAM_CODE: 'CCA-F' } }).map((c) => c.examCode)
    ).toEqual(['ccar-f']);
    expect(
      resolveSweepCourses({ env: { NODE_ENV: 'test', EXAM_CODE: 'DEMO-F' } }).map((c) => c.examCode)
    ).toEqual(['demo-f']);
    expect(
      resolveSweepCourses({ env: { NODE_ENV: 'test' }, excludeTestOnly: true }).map(
        (c) => c.examCode
      )
    ).toEqual(['ccar-f', 'ccdv-f', 'ccar-p', 'ccdv-p']);
    expect(
      resolveSweepCourses({
        env: { NODE_ENV: 'test' },
        examCode: 'demo-f',
        excludeTestOnly: true,
      })
    ).toEqual([]);

    expect(getSweepCourseByCode('ccar-f-v1.2', { env: { NODE_ENV: 'production' } }).examCode).toBe(
      'ccar-f'
    );
    expect(() =>
      resolveSweepCourses({ env: { NODE_ENV: 'development' }, examCode: 'demo-f' })
    ).toThrow(/unknown or unregistered/i);
    expect(() =>
      resolveSweepCourses({ env: { NODE_ENV: 'test', EXAM_CODE: 'nonexistent-exam' } })
    ).toThrow(/unknown or unregistered/i);
  });
});
