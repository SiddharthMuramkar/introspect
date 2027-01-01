import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '../../src/lib/content/hash';
import { loadContentRelease, type LoadedLessonBundle } from '../../src/lib/content/loader';
import { activateRelease, publishRelease } from '../../src/lib/content/release-cli';
import {
  LOOK_LOCK_FIXED_NOW_ISO,
  type LookLockViewportId,
} from '../../src/lib/look-lock/manifest';
import { widgetHeightsFileName } from '../../src/lib/widget-heights/check';
import {
  buildFixtureStepSourcesForLessons,
  resolveCourseSweepPaths,
  resolveSweepCourses,
  type CourseSweepEntry,
} from '../helpers/course-registry';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

function resolveOutputDir(): string {
  return process.env.WIDGET_HEIGHTS_OUTPUT_DIR || '/tmp/introspect-widget-heights';
}

async function createCourseLessonsFixture(course: CourseSweepEntry): Promise<{
  dir: string;
  lessons: LoadedLessonBundle[];
  manifestHash: string;
  namespace: string;
  cleanup: () => Promise<void>;
}> {
  const paths = resolveCourseSweepPaths(course, process.cwd());
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `introspect-heights-${course.examCode}-`));
  const namespace = `ns-heights-${course.examCode}-v1`;

  const syllabus = parseYaml(await fs.readFile(paths.syllabusPath, 'utf8')) as Record<
    string,
    unknown
  >;
  await fs.writeFile(
    path.join(dir, 'syllabus.yaml'),
    stringifyYaml({ ...syllabus, syllabus_scope: 'subset' }),
    'utf8'
  );
  await fs.cp(paths.lessonsDir, path.join(dir, 'lessons'), {
    recursive: true,
  });
  await fs.cp(paths.assetsDir, path.join(dir, 'assets'), {
    recursive: true,
  });

  const isCcarF = course.examCode === 'ccar-f';
  if (isCcarF) {
    await fs.cp(path.join(MILESTONE_1_DIR, 'topic-tests'), path.join(dir, 'topic-tests'), {
      recursive: true,
    });
    await fs.cp(path.join(MILESTONE_1_DIR, 'mock-exams'), path.join(dir, 'mock-exams'), {
      recursive: true,
    });
  }

  const sourceManifest = parseYaml(await fs.readFile(paths.manifestPath, 'utf8')) as {
    version_label: string;
    corpus_version?: string;
    lessons: string[];
    widget_assets: string[];
  };

  const manifest = {
    schema_version: 1,
    version_label: `${sourceManifest.version_label}-heights-${course.examCode}`,
    pinecone_namespace: namespace,
    corpus_version: sourceManifest.corpus_version ?? '2026-12-25',
    syllabus: 'syllabus.yaml',
    lessons: sourceManifest.lessons,
    widget_assets: sourceManifest.widget_assets,
    topic_tests: isCcarF ? ['topic-tests/tt-1-3-end.yaml'] : [],
    mock_exams: isCcarF ? ['mock-exams/mock-1-fixture/manifest.yaml'] : [],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const loaded = await loadContentRelease({
    dir,
    requireApprovals: false,
  });

  const extraApprovals = isCcarF
    ? (
        parseYaml(
          await fs.readFile(path.join(MILESTONE_1_DIR, 'approvals.yaml'), 'utf8')
        ) as { approvals: Array<Record<string, unknown>> }
      ).approvals.filter((a) => a.target_type !== 'lesson')
    : [];

  const approvals = {
    schema_version: 1,
    approvals: [
      ...loaded.lessons.map((bundle) => ({
        target_type: 'lesson',
        target_id: bundle.lesson.lesson_id,
        content_sha256: computeLessonBundleSha256(
          bundle.lesson as unknown as Record<string, unknown>,
          bundle.assets.map((a) => a.asset)
        ),
        approved_by: 'heights-ci@introspect.test',
        approved_at: '2026-12-27T00:00:00Z',
        adjudications: [],
      })),
      ...extraApprovals,
    ],
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvals), 'utf8');

  return {
    dir,
    lessons: loaded.lessons,
    manifestHash: loaded.manifestHash,
    namespace,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

async function signInHeightLearner(page: Page, workosUserId: string): Promise<void> {
  await page.goto('/');
  const status = await page.evaluate(async (uid) => {
    const res = await fetch('/auth/test-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workosUserId: uid, email: `${uid}@example.com` }),
    });
    return res.status;
  }, workosUserId);
  expect(status).toBe(200);
}

async function grantHiddenCoursePreviews(workosUserIds: string[]): Promise<void> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    const res = await pool.query(
      `UPDATE learners
          SET can_open_hidden_courses = TRUE
        WHERE workos_user_id = ANY($1::text[])`,
      [workosUserIds]
    );
    expect(res.rowCount).toBe(workosUserIds.length);
  } finally {
    await pool.end();
  }
}

async function cleanupTestOnlyActiveRelease(course: CourseSweepEntry): Promise<void> {
  if (!course.isTestOnly) return;
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    await pool.query(`DELETE FROM active_release WHERE exam_id = $1`, [course.examCode]);
  } finally {
    await pool.end();
  }
}

const WIDGET_ROOT_TESTID: Record<string, string> = {
  scenario_walkthrough: 'scenario-walkthrough-widget',
  concept_check: 'concept-check-card',
  config_inspector: 'config-inspector-widget',
  simulation_lab: 'simulation-lab-widget',
  architecture_diagram: 'architecture-diagram-widget',
  request_lab: 'request-lab-widget',
  what_if_lab: 'what-if-lab-widget',
};

async function clickAndWaitForRpc(page: Page, clickAction: () => Promise<void>): Promise<void> {
  const rpcPromise = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/a2ui/rpc' &&
      res.request().method() === 'POST' &&
      res.status() === 200,
    { timeout: 15_000 }
  );
  await clickAction();
  await rpcPromise;
}

/**
 * Interacts with the active Step's widget per Ticket #142 Part 7:
 * - Walkthrough: takes the first option for each decision belonging to this Step (or earlier)
 * - ConceptCheck: selects the first option and presses Check answer once
 * - ConfigInspector: presses Check my work once
 * - SimulationLab: selects first option (if any) and presses its main button once
 * - Request Lab and What-if Lab: chooses the first card if one is needed, then presses the main
 *   button once. The form without a button gets a click on its first card.
 * - ArchitectureDiagram: no main button
 */
async function performStepAction(params: {
  page: Page;
  bundle: LoadedLessonBundle;
  beatIndex: number;
  beatId: string;
  assetId: string;
}): Promise<void> {
  const { page, bundle, beatIndex, beatId, assetId } = params;
  const asset = bundle.assets.find((a) => a.asset.asset_id === assetId)?.asset;
  if (!asset) return;

  const region = page.getByTestId('step-widget-region');

  if (asset.widget_kind === 'scenario_walkthrough') {
    const widget = region.getByTestId('scenario-walkthrough-widget');
    const beatOrder = bundle.lesson.teaching_beats.map((b) => b.beat_id);
    const stageBeatById = new Map(asset.stages.map((s) => [s.stage_id, s.beat_id ?? beatId]));

    // Commit every decision owned by this Step (or an earlier Step) in order, always picking first option.
    for (let guard = 0; guard < asset.stages.length + 1; guard += 1) {
      const completed = (await widget.getAttribute('data-completed')) === 'true';
      if (completed) break;
      const openStageId = (await widget.getAttribute('data-current-stage-id')) ?? '';
      const openStageBeatId = stageBeatById.get(openStageId);
      const openStageBeatPos = openStageBeatId ? beatOrder.indexOf(openStageBeatId) : beatIndex;
      if (openStageBeatPos > beatIndex) break;

      const firstChoice = widget.locator('label[data-testid^="scenario-choice-"]').first();
      await expect(firstChoice).toBeVisible({ timeout: 10_000 });
      await firstChoice.click();

      const commitBtn = widget.getByTestId('scenario-commit-choice');
      await expect(commitBtn).toBeEnabled({ timeout: 5_000 });
      await clickAndWaitForRpc(page, () => commitBtn.click());

      await expect
        .poll(
          async () => {
            const done = (await widget.getAttribute('data-completed')) === 'true';
            const nextStage = (await widget.getAttribute('data-current-stage-id')) ?? '';
            return done || nextStage !== openStageId;
          },
          { timeout: 10_000 }
        )
        .toBe(true);
    }
    return;
  }

  if (asset.widget_kind === 'concept_check') {
    const card = region.getByTestId('concept-check-card');
    const submitBtn = card.getByTestId('concept-check-submit');
    if ((await submitBtn.count()) > 0 && (await submitBtn.isVisible())) {
      const firstOption = card.locator('[data-testid^="concept-check-option-"]').first();
      if ((await firstOption.count()) > 0 && (await firstOption.isEnabled())) {
        await firstOption.click();
      }
      if (await submitBtn.isEnabled()) {
        await clickAndWaitForRpc(page, () => submitBtn.click());
        await expect(card.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 10_000 });
      }
    }
    return;
  }

  if (asset.widget_kind === 'config_inspector') {
    const examplePanel = region.getByTestId('config-finished-example-panel');
    if ((await examplePanel.count()) > 0 && (await examplePanel.isVisible())) {
      const surfaceEl = region.locator('[data-testid^="lesson-surface-"]').first();
      const exampleInitPx = await surfaceEl.evaluate((el) =>
        Math.ceil(el.getBoundingClientRect().height)
      );
      expect(
        exampleInitPx,
        `${bundle.lesson.lesson_id}/${beatId}/${assetId} Finished example opening height (${exampleInitPx}px) must be <= 800px`
      ).toBeLessThanOrEqual(800);

      // Click the annotated line with the longest note to check the tallest Finished example state
      const longestAnn = [...(asset.finished_example?.annotations ?? [])].sort(
        (a, b) => b.note.length - a.note.length
      )[0];
      let exampleClickedPx = exampleInitPx;
      if (longestAnn) {
        const lineBtn = region.getByTestId(`config-finished-example-line-${longestAnn.line}`);
        await lineBtn.click();
        await expect(lineBtn).toHaveAttribute('data-selected', 'true');
        exampleClickedPx = await surfaceEl.evaluate((el) =>
          Math.ceil(el.getBoundingClientRect().height)
        );
        expect(
          exampleClickedPx,
          `${bundle.lesson.lesson_id}/${beatId}/${assetId} Finished example clicked height (${exampleClickedPx}px) must be <= 800px`
        ).toBeLessThanOrEqual(800);
      }

      // Switch to the first Learner file tab before pressing Check my work
      const firstLearnerTabId = asset.tabs[0]?.id;
      if (firstLearnerTabId) {
        const patchDone = page.waitForResponse(
          (res) =>
            res.request().method() === 'PATCH' &&
            res.url().includes('/api/a2ui/surfaces/') &&
            res.status() === 200,
          { timeout: 10_000 }
        );
        await region.getByTestId(`config-file-tab-${firstLearnerTabId}`).click();
        await expect(region.getByTestId('config-inspector-editor')).toBeVisible({
          timeout: 10_000,
        });
        await patchDone;
        const learnerTabPx = await surfaceEl.evaluate((el) =>
          Math.ceil(el.getBoundingClientRect().height)
        );
        console.log(
          `[widget-heights][finished-example] ${bundle.lesson.lesson_id}/${beatId}/${assetId}: exampleInit=${exampleInitPx}px exampleClicked=${exampleClickedPx}px learnerTab=${learnerTabPx}px`
        );
      }
    }

    const validateBtn = region.getByTestId('config-inspector-validate-btn');
    await expect(validateBtn).toBeVisible({ timeout: 10_000 });
    await expect(validateBtn).toBeEnabled({ timeout: 5_000 });
    await clickAndWaitForRpc(page, () => validateBtn.click());
    await expect(region.getByTestId('config-validation-summary')).toBeVisible({
      timeout: 10_000,
    });
    return;
  }

  if (asset.widget_kind === 'simulation_lab') {
    const runConfigBtn = region.getByTestId('sim-run-config-button');
    if ((await runConfigBtn.count()) > 0 && (await runConfigBtn.isVisible())) {
      await expect(runConfigBtn).toBeEnabled({ timeout: 5_000 });
      await clickAndWaitForRpc(page, () => runConfigBtn.click());
      await expect(region.getByTestId('simulation-verdict')).toBeVisible({ timeout: 10_000 });
      return;
    }

    const stepBtn = region.getByTestId('sim-step-button');
    if ((await stepBtn.count()) > 0 && (await stepBtn.isVisible())) {
      const events = region.locator('[data-testid^="sim-event-"]');
      if ((await events.count()) > 0) {
        const checked = events.locator('input:checked');
        if ((await checked.count()) === 0) {
          await events.first().click();
        }
      }
      if (await stepBtn.isEnabled()) {
        const prevStepCount =
          (await region.getByTestId('simulation-step-count').textContent().catch(() => '')) ?? '';
        await clickAndWaitForRpc(page, () => stepBtn.click());
        await expect
          .poll(
            async () =>
              (await region.getByTestId('simulation-step-count').textContent().catch(() => '')) ??
              '',
            { timeout: 10_000 }
          )
          .not.toBe(prevStepCount);
      }
    }
    return;
  }

  if (asset.widget_kind === 'request_lab' || asset.widget_kind === 'what_if_lab') {
    const widget = region.getByTestId(WIDGET_ROOT_TESTID[asset.widget_kind]);
    const actBtn = widget.getByTestId('lab-act-button');
    if ((await actBtn.count()) === 0) {
      const firstCard = widget.locator('[data-testid^="lab-card-"]').first();
      await clickAndWaitForRpc(page, () => firstCard.click());
    } else {
      if (!(await actBtn.isEnabled())) {
        // The last group of cards is the one that waits for a choice: the guess or the pieces.
        await widget.locator('fieldset').last().locator('[data-testid^="lab-option-"]').first().click();
      }
      await clickAndWaitForRpc(page, () => actBtn.click());
    }
    await expect(widget).not.toHaveAttribute('data-lab-busy', 'true', { timeout: 10_000 });
  }
}

const coursesToMeasure = resolveSweepCourses({
  excludeTestOnly: process.env.WIDGET_HEIGHTS_EXCLUDE_TEST_ONLY === '1',
}).filter((course) => course.expectedLessonCount > 0); // a Course with no Lessons has no widgets

for (const course of coursesToMeasure) {
  test.describe(`Widget opening height measurement (${course.examCode})`, () => {
    let fixtureCleanup: (() => Promise<void>) | null = null;
    let allLessons: LoadedLessonBundle[] = [];
    let activeNamespace = '';

    test.beforeAll(async () => {
      const fixture = await createCourseLessonsFixture(course);
      fixtureCleanup = fixture.cleanup;
      allLessons = fixture.lessons;
      activeNamespace = fixture.namespace;
      expect(allLessons).toHaveLength(course.expectedLessonCount);

      const releaseId = `rel-heights-${course.examCode}-v1-${fixture.manifestHash.slice(0, 10)}`;
      await publishRelease({
        dir: fixture.dir,
        exam: course.examCode,
        releaseId,
        namespace: fixture.namespace,
        releaseProfile: 'fixture_slice',
        ...(course.examCode !== 'ccar-f'
          ? { stepSources: buildFixtureStepSourcesForLessons(course.examCode, fixture.lessons) }
          : {}),
        actor: `widget-heights-${course.examCode}`,
        databaseUrl: TEST_DB_URL,
      });
      await activateRelease({
        exam: course.examCode,
        releaseId,
        namespace: fixture.namespace,
        releaseProfile: 'fixture_slice',
        actor: `widget-heights-${course.examCode}`,
        databaseUrl: TEST_DB_URL,
      });
    });

    test.afterAll(async () => {
      await cleanupTestOnlyActiveRelease(course);
      if (fixtureCleanup) {
        await fixtureCleanup();
      }
    });

    test(`walks every Step of every ${course.examCode} Lesson in order with fixed option order and records opening widget heights`, async ({
      page,
      browser,
      contextOptions,
    }, testInfo) => {
      test.setTimeout(360_000);
      const viewportId = testInfo.project.name as LookLockViewportId;
      const outputDir = resolveOutputDir();
      await fs.mkdir(outputDir, { recursive: true });

      const requestedConcurrency = Number(process.env.WIDGET_HEIGHTS_CONCURRENCY || 3);
      const workerCount = Math.max(
        1,
        Math.min(
          Number.isFinite(requestedConcurrency) && requestedConcurrency > 0
            ? Math.floor(requestedConcurrency)
            : 3,
          allLessons.length
        )
      );

      // Clean any prior heights learner rows so each course/viewport run starts completely fresh.
      const learnerPrefix = `heights_learner_${course.examCode}_${viewportId}`;
      const workerIds = Array.from({ length: workerCount }, (_, idx) =>
        idx === 0 ? learnerPrefix : `${learnerPrefix}_w${idx}`
      );
      const pool = new Pool({ connectionString: TEST_DB_URL });
      try {
        await pool.query(`DELETE FROM learners WHERE workos_user_id LIKE $1`, [
          `${learnerPrefix}%`,
        ]);
      } finally {
        await pool.end();
      }

      await signInHeightLearner(page, workerIds[0]);

      // Configure deterministic shuffle + fixed clock + synthetic Pinecone chunks for all doc slugs
      const uniqueDocSlugs = new Set<string>();
      for (const bundle of allLessons) {
        for (const ref of bundle.lesson.core_source_refs) {
          const slug = ref.ref_type === 'section_key' ? ref.ref_value.split('#')[0] : ref.ref_value;
          uniqueDocSlugs.add(slug);
        }
      }
      const seedChunks = [...uniqueDocSlugs].map((slug, idx) => ({
        id: `${slug}#overview#000`,
        chunkText: `Reference passage for ${slug} (#${idx + 1}).`,
        headingPath: `Official Docs > ${slug}`,
        sectionKey: `${slug}#overview`,
        docSlug: slug,
        docTitle: `Docs: ${slug}`,
        citationUrl: `https://docs.anthropic.com/en/docs/${slug}`,
        docVersion: '2026-12-25',
      }));

      const adapterStatus = await page.evaluate(
        async ({ namespace, chunks, fixedNowIso }) => {
          const res = await fetch('/api/tutor/test-adapter', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              reset: true,
              namespace,
              chunks,
              fixedNowIso,
              deterministicShuffle: true,
              replies: [],
            }),
          });
          return res.status;
        },
        { namespace: activeNamespace, chunks: seedChunks, fixedNowIso: LOOK_LOCK_FIXED_NOW_ISO }
      );
      expect(adapterStatus).toBe(200);

      const extraContexts: BrowserContext[] = [];
      const workerPages: Page[] = [page];

      try {
        for (let idx = 1; idx < workerCount; idx += 1) {
          const extraContext = await browser.newContext(contextOptions);
          extraContexts.push(extraContext);
          const extraPage = await extraContext.newPage();
          workerPages.push(extraPage);
        }

        if (workerCount > 1) {
          await Promise.all(
            workerPages.slice(1).map((workerPage, idx) =>
              signInHeightLearner(workerPage, workerIds[idx + 1])
            )
          );
        }

        if (course.isHidden) {
          await grantHiddenCoursePreviews(workerIds);
        }

        const measuredHeightsByKey = new Map<string, number>();
        let nextLessonIdx = 0;

        const walkLesson = async (workerPage: Page, bundle: LoadedLessonBundle) => {
          const lesson = bundle.lesson;
          const lessonUrl =
            course.examCode === 'ccar-f'
              ? `/lessons/${lesson.lesson_id}`
              : `/lessons/${lesson.lesson_id}?exam=${encodeURIComponent(course.examCode)}`;
          await workerPage.goto(lessonUrl, { waitUntil: 'domcontentloaded' });

          const stepTitle = workerPage.getByTestId('step-title');
          const stepSurface = workerPage
            .getByTestId('step-widget-region')
            .locator('[data-testid^="lesson-surface-"]');

          const totalBeats = lesson.teaching_beats.length;
          let lastStepAdvanceAt = 0;
          for (let beatIdx = 0; beatIdx < totalBeats; beatIdx += 1) {
            const beat = lesson.teaching_beats[beatIdx];
            if (beatIdx > 0) {
              // Respect #151's 500 ms bottom-bar double-click cooldown without sleeping past it.
              if (lastStepAdvanceAt > 0) {
                const remainingCooldownMs = 620 - (Date.now() - lastStepAdvanceAt);
                if (remainingCooldownMs > 0) {
                  await workerPage.waitForTimeout(remainingCooldownMs);
                }
              }
              const expectedIndicator = `Step ${beatIdx + 1} of ${totalBeats}`;
              const indicator = workerPage.getByTestId('step-indicator');
              await workerPage.getByTestId('step-next-button').click();
              lastStepAdvanceAt = Date.now();
              try {
                await expect(indicator).toHaveText(expectedIndicator, { timeout: 2_500 });
              } catch {
                // Retry once if the browser's 500 ms cooldown clock skewed past our local timer.
                await workerPage.waitForTimeout(600);
                await workerPage.getByTestId('step-next-button').click();
                lastStepAdvanceAt = Date.now();
                await expect(indicator).toHaveText(expectedIndicator, { timeout: 10_000 });
              }
            }

            await expect(stepTitle, `${lesson.lesson_id} step ${beatIdx + 1}`).toHaveText(
              beat.learner.title,
              { timeout: 15_000 }
            );
            await expect(
              workerPage.getByTestId('step-widget-error'),
              `${lesson.lesson_id} step ${beatIdx + 1} widget error`
            ).toHaveCount(0);
            await expect(stepSurface, `${lesson.lesson_id} step ${beatIdx + 1} widget`).toHaveCount(
              1,
              {
                timeout: 15_000,
              }
            );
            await expect(stepSurface.first()).toBeVisible({ timeout: 15_000 });

            const assetId = beat.asset_ids[0] ?? 'unknown_asset';
            const assetDoc = bundle.assets.find((a) => a.asset.asset_id === assetId)?.asset;
            const rootTestId = assetDoc ? WIDGET_ROOT_TESTID[assetDoc.widget_kind] : undefined;
            if (rootTestId) {
              await expect(
                stepSurface.first().getByTestId(rootTestId),
                `${lesson.lesson_id} step ${beatIdx + 1} hydrated widget (${rootTestId})`
              ).toBeVisible({ timeout: 15_000 });
            }

            await workerPage.evaluate(async () => {
              await document.fonts.ready;
            });

            const heightPx = await stepSurface.first().evaluate((el) => {
              return Math.ceil(el.getBoundingClientRect().height);
            });
            expect(
              heightPx,
              `${lesson.lesson_id}/${beat.beat_id}/${assetId} rendered suspiciously short (${heightPx}px)`
            ).toBeGreaterThan(80);
            const key = `${lesson.lesson_id}/${beat.beat_id}/${assetId}`;
            measuredHeightsByKey.set(key, heightPx);

            // Perform the Step's interaction before advancing to the next Step
            await performStepAction({
              page: workerPage,
              bundle,
              beatIndex: beatIdx,
              beatId: beat.beat_id,
              assetId,
            });
          }
        };

        await Promise.all(
          workerPages.map(async (workerPage) => {
            while (nextLessonIdx < allLessons.length) {
              const idx = nextLessonIdx;
              nextLessonIdx += 1;
              await walkLesson(workerPage, allLessons[idx]);
            }
          })
        );

        const measuredHeights: Record<string, number> = {};
        for (const bundle of allLessons) {
          for (const beat of bundle.lesson.teaching_beats) {
            const assetId = beat.asset_ids[0] ?? 'unknown_asset';
            const key = `${bundle.lesson.lesson_id}/${beat.beat_id}/${assetId}`;
            const val = measuredHeightsByKey.get(key);
            if (val !== undefined) {
              measuredHeights[key] = val;
            }
          }
        }

        expect(Object.keys(measuredHeights)).toHaveLength(course.expectedStepCount);

        const outPath = path.join(outputDir, widgetHeightsFileName(viewportId, course.examCode));
        await fs.writeFile(outPath, JSON.stringify(measuredHeights, null, 2) + '\n', 'utf8');
        console.log(
          `[widget-heights][${course.examCode}] ${viewportId}: recorded ${Object.keys(measuredHeights).length} step widgets to ${outPath}`
        );
      } finally {
        await Promise.all(extraContexts.map((ctx) => ctx.close().catch(() => {})));
      }
    });
  });
}
