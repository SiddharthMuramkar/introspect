import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';

const CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.join(CONTENT_DIR, 'fixtures/milestone-1');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

const NAMESPACE = 'ns-e2e-i112-main-button';
const TOPIC_ID = 'topic-1-2';
const LESSON_IDS = ['topic-1-2-lesson-1', 'topic-1-2-lesson-2', 'topic-1-2-lesson-3'];
/** The mid-topic test follows this Lesson because the fixture content below says so. */
const AFTER_LESSON_ID = 'topic-1-2-lesson-2';

/** Made-up questions. The right answer comes first. */
const QUESTIONS = {
  mid: {
    stem: 'A research subagent starts with an empty context. How does it learn the order number?',
    options: [
      'The coordinator writes it in the prompt.',
      'It reads the main chat by itself.',
      'It asks another subagent to guess.',
      'It waits until the session ends.',
    ],
  },
  end: {
    stem: 'Two lookups do not depend on each other. What saves the most time?',
    options: [
      'Start both in the same turn.',
      'Run one, summarize, then run the next.',
      'Merge every tool into one agent.',
      'Raise the output token limit.',
    ],
  },
};

type Yaml = Record<string, unknown>;

async function readYaml<T>(file: string): Promise<T> {
  return parseYaml(await fs.readFile(file, 'utf8')) as T;
}

/** A made-up one-question Topic Test for Topic 1.2. */
function makeTopicTest(role: 'mid_topic' | 'end_of_topic', taskStatementId: string): Yaml {
  const short = role === 'mid_topic' ? 'mid' : 'end';
  const sources = [
    { ref_type: 'doc_slug', ref_value: 'agent-sdk/subagents', scope_constraint: 'standard' },
  ];
  const question = QUESTIONS[short];
  const options = question.options.map((text_markdown, i) => ({
    option_id: `opt_i112${short}_${'abcd'[i]}`,
    text_markdown,
    ...(i > 0 ? { distractor_flaw_type: 'context_sla_or_isolation_mismatch' } : {}),
  }));
  return {
    form_id: `tt-1-2-${short}`,
    stable_form_id: `tt-1-2-${short}`,
    form_kind: 'topic_test',
    form_role: role,
    topic_id: TOPIC_ID,
    ...(role === 'mid_topic' ? { after_lesson_id: AFTER_LESSON_ID } : {}),
    title: `Topic 1.2 made-up ${short} test`,
    slug: `tt-1-2-${short}`,
    display_order: role === 'mid_topic' ? 1 : 2,
    description: 'Made-up question for the browser test.',
    items: [
      {
        item_id: `item_i112_${short}`,
        content_version: 1,
        slot_id: `slot_i112_${short}`,
        primary_task_statement_id: taskStatementId,
        secondary_task_statement_ids: [],
        difficulty: 'foundational',
        stem_markdown: question.stem,
        source_refs: sources,
        status: 'active',
        options,
        answer_key: {
          correct_option_id: options[0].option_id,
          per_option_rationales: Object.fromEntries(
            options.map((o, i) => [o.option_id, i === 0 ? 'This is right.' : 'This is wrong.'])
          ),
          explanation_summary: `The right answer is: ${question.options[0]}`,
          grading_source_refs: sources,
        },
      },
    ],
  };
}

/** The public Milestone 1 release (Topic 1.3) with Topic 1.2 and two made-up tests put before it. */
async function createFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-i112-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });
  const write = (rel: string, value: unknown) =>
    fs.writeFile(path.join(dir, rel), stringifyYaml(value), 'utf8');

  const full = await readYaml<{ task_statements: Yaml[]; topics: Yaml[] }>(
    path.join(CONTENT_DIR, 'syllabus.yaml')
  );
  const syllabus = await readYaml<{ task_statements: Yaml[]; topics: Yaml[] }>(
    path.join(dir, 'syllabus.yaml')
  );
  const topic = full.topics.find((t) => t.topic_id === TOPIC_ID)!;
  const taskIds = topic.task_statement_ids as string[];
  const known = new Set(syllabus.task_statements.map((t) => t.task_statement_id));
  syllabus.task_statements.unshift(
    ...full.task_statements.filter(
      (t) => taskIds.includes(t.task_statement_id as string) && !known.has(t.task_statement_id)
    )
  );
  syllabus.topics.unshift(topic);
  await write('syllabus.yaml', syllabus);

  const manifest = await readYaml<{
    lessons: string[];
    widget_assets: string[];
    topic_tests: string[];
  }>(path.join(dir, 'release-manifest.yaml'));
  const lessonFiles: string[] = [];
  const assetFiles: string[] = [];
  for (const lessonId of LESSON_IDS) {
    const source = path.join(CONTENT_DIR, `lessons/domain-1/${lessonId}.yaml`);
    await fs.copyFile(source, path.join(dir, `lessons/${lessonId}.yaml`));
    lessonFiles.push(`lessons/${lessonId}.yaml`);
    const lesson = await readYaml<{ widget_asset_ids: string[]; quiz_asset_ids: string[] }>(source);
    for (const assetId of [...lesson.widget_asset_ids, ...lesson.quiz_asset_ids]) {
      await fs.copyFile(
        path.join(CONTENT_DIR, `assets/domain-1/${assetId}.yaml`),
        path.join(dir, `assets/${assetId}.yaml`)
      );
      assetFiles.push(`assets/${assetId}.yaml`);
    }
  }
  manifest.lessons.unshift(...lessonFiles);
  manifest.widget_assets.unshift(...assetFiles);
  manifest.topic_tests.unshift('topic-tests/tt-1-2-mid.yaml', 'topic-tests/tt-1-2-end.yaml');
  await write('topic-tests/tt-1-2-mid.yaml', makeTopicTest('mid_topic', taskIds[0]));
  await write('topic-tests/tt-1-2-end.yaml', makeTopicTest('end_of_topic', taskIds[1]));
  await write('release-manifest.yaml', manifest);

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvals = await readYaml<{ approvals: Yaml[] }>(path.join(dir, 'approvals.yaml'));
  const approve = (target_type: string, target_id: string, content_sha256: unknown) =>
    approvals.approvals.push({
      target_type,
      target_id,
      content_sha256,
      approved_by: 'e2e-i112@introspect.test',
      approved_at: '2026-12-26T00:00:00Z',
      adjudications: [],
    });
  for (const bundle of loaded.lessons.filter((b) => LESSON_IDS.includes(b.lesson.lesson_id))) {
    approve(
      'lesson',
      bundle.lesson.lesson_id,
      computeLessonBundleSha256(
        bundle.lesson as unknown as Record<string, unknown>,
        bundle.assets.map((a) => a.asset)
      )
    );
  }
  for (const itemId of ['item_i112_mid', 'item_i112_end']) {
    approve('item', itemId, loaded.itemHashes.get(itemId));
  }
  await write('approvals.yaml', approvals);

  return { dir, manifestHash: loaded.manifestHash };
}

test.describe('Issue #112 — the main button leads through a Topic with a mid-topic test', () => {
  let fixtureDir = '';

  test.beforeAll(async () => {
    const fixture = await createFixture();
    fixtureDir = fixture.dir;
    const release = {
      releaseId: `rel-e2e-i112-${fixture.manifestHash.slice(0, 10)}`,
      namespace: NAMESPACE,
      releaseProfile: 'fixture_slice' as const,
      actor: 'e2e-i112',
      databaseUrl: TEST_DB_URL,
    };
    await publishRelease({ dir: fixture.dir, ...release });
    await activateRelease(release);
  });

  test.afterAll(async () => {
    if (fixtureDir) await fs.rm(fixtureDir, { recursive: true, force: true });
  });

  /** Presses the page's only main button, after checking that it is the only one. */
  async function pressMainButton(page: Page): Promise<void> {
    const main = page.locator('main .btn-primary:visible');
    await expect(main).toHaveCount(1);
    await main.click();
  }

  async function finishLesson(page: Page, lessonId: string): Promise<void> {
    await expect(page).toHaveURL(new RegExp(`/lessons/${lessonId}$`), { timeout: 20_000 });
    const indicator = page.getByTestId('step-indicator');
    await expect(indicator).toContainText('Step 1 of', { timeout: 20_000 });
    const total = Number((await indicator.innerText()).match(/of (\d+)/)![1]);
    for (let step = 2; step <= total; step += 1) {
      if (step > 2) await page.waitForTimeout(550);
      await page.getByTestId('step-next-button').click();
      await expect(indicator).toHaveText(`Step ${step} of ${total}`);
    }
    await page.waitForTimeout(550);
    await page.getByTestId('take-quiz-button').click();
    for (let question = 1; question <= 3; question += 1) {
      await expect(page.getByTestId('quiz-progress-indicator')).toContainText(
        `Question ${question} of 3`
      );
      const quiz = page.getByTestId('lesson-quiz-panel');
      await quiz.locator('[data-testid^="concept-check-option-"]').first().click();
      await quiz.getByTestId('concept-check-submit').click();
      await page.waitForTimeout(550);
      await page.getByTestId(question < 3 ? 'quiz-next-button' : 'quiz-finish-button').click();
    }
    await expect(page.getByTestId('lesson-end-screen')).toBeVisible();
  }

  async function passTest(page: Page, which: 'mid' | 'end'): Promise<void> {
    await expect(page).toHaveURL(new RegExp(`/topics/${TOPIC_ID}/tests/tt-1-2-${which}$`), {
      timeout: 20_000,
    });
    await page.getByTestId('start-assessment-button').click();
    await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
    await page.locator('[data-testid^="option-"]').filter({ hasText: QUESTIONS[which].options[0] }).click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved');
    await page.getByTestId('review-submit-button').click();
    await page.waitForTimeout(550);
    await page.getByTestId('confirm-submit-button').click();
    await expect(page).toHaveURL(/\/results$/, { timeout: 20_000 });
    await expect(page.getByTestId('results-accuracy-pct')).toHaveText('100%');
  }

  test('presses only the main button through Topic 1.2, its mid-topic and end tests, and into Topic 1.3', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    await page.goto('/');
    const uid = `wos_e2e_i112_${testInfo.project.name}_${Date.now()}`;
    const status = await page.evaluate(async (workosUserId) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workosUserId, email: `${workosUserId}@example.com` }),
      });
      return res.status;
    }, uid);
    expect(status).toBe(200);

    // The Topic page lists the mid-topic test right after the Lesson it follows
    await page.goto(`/topics/${TOPIC_ID}`);
    const hrefs = await page
      .locator('main a[href*="/lessons/"], main a[href*="/tests/"]')
      .evaluateAll((links) =>
        links
          .filter((a) => !a.classList.contains('btn-primary'))
          .map((a) => a.getAttribute('href')!)
      );
    expect([...new Set(hrefs)]).toEqual([
      '/lessons/topic-1-2-lesson-1',
      '/lessons/topic-1-2-lesson-2',
      '/topics/topic-1-2/tests/tt-1-2-mid',
      '/lessons/topic-1-2-lesson-3',
      '/topics/topic-1-2/tests/tt-1-2-end',
    ]);

    await page.goto('/course');
    await pressMainButton(page);
    await finishLesson(page, 'topic-1-2-lesson-1');
    await pressMainButton(page);
    await finishLesson(page, 'topic-1-2-lesson-2');

    // A Learner who leaves here and comes back to the Course page is offered the same test
    const endScreenHref = await page.getByTestId('lesson-end-next-cta').getAttribute('href');
    expect(endScreenHref).toBe('/topics/topic-1-2/tests/tt-1-2-mid');
    await page.goto('/course');
    await expect(page.getByTestId('primary-action-cta')).toHaveAttribute('href', endScreenHref!);
    await pressMainButton(page);
    await passTest(page, 'mid');

    // Results, then the Topic page, lead on to the Lesson after the test
    await pressMainButton(page);
    await expect(page).toHaveURL(new RegExp(`/topics/${TOPIC_ID}$`), { timeout: 20_000 });
    await pressMainButton(page);
    await finishLesson(page, 'topic-1-2-lesson-3');
    await pressMainButton(page);
    await passTest(page, 'end');

    // The Topic is finished, so its page leads back to the Course and on to Topic 1.3
    await pressMainButton(page);
    await expect(page).toHaveURL(new RegExp(`/topics/${TOPIC_ID}$`), { timeout: 20_000 });
    await pressMainButton(page);
    await expect(page).toHaveURL(/\/course$/, { timeout: 20_000 });
    await pressMainButton(page);
    await expect(page).toHaveURL(/\/lessons\/topic-1-3-lesson-3$/, { timeout: 20_000 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    ).toBeLessThanOrEqual(1);
  });
});
