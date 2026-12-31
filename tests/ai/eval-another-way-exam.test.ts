import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadContentRelease } from '@/lib/content/loader';
import {
  buildEvalAnotherWayPlan,
  formatEvalAnotherWayMarkdown,
  openStepSession,
  parseEvalAnotherWayArgs,
  runLiveEvaluation,
  type EvalAnotherWayCliOptions,
} from '../../scripts/eval-another-way';

const DEMO_F_DIR = path.resolve(process.cwd(), 'content/fixtures/demo-f');

describe('scripts/eval-another-way --exam support (#222)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('parses --exam with default ccar-f, resolves demo-f default contentDir, and rejects unknown exams', () => {
    const def = parseEvalAnotherWayArgs(['--list']);
    expect(def.help).toBe(false);
    if (!def.help) {
      expect(def.options.exam).toBe('ccar-f');
      expect(def.options.contentDir).toBe('content');
      expect(def.options.mode).toBe('38-presses');
    }

    const demo = parseEvalAnotherWayArgs(['--exam', 'demo-f', '--list', '--mode', 'three-presses']);
    expect(demo.help).toBe(false);
    if (!demo.help) {
      expect(demo.options.exam).toBe('demo-f');
      expect(demo.options.contentDir).toBe(DEMO_F_DIR);
      expect(demo.options.mode).toBe('three-presses');
    }

    expect(() => parseEvalAnotherWayArgs(['--exam', 'unknown-exam', '--list'])).toThrow(
      /unknown exam/i
    );
  });

  it('plans demo-f Lessons using syllabus domains (never topic-<n>- regex), scales counts, and fails loudly on missing targets', async () => {
    const release = await loadContentRelease({
      dir: DEMO_F_DIR,
      publicOnly: true,
      requireApprovals: false,
    });

    // 38-presses keeps the exact JSON key and plans all demo-f Lessons (prefixed + Shared Lesson).
    const plan38 = buildEvalAnotherWayPlan(release, {
      exam: 'demo-f',
      mode: '38-presses',
      seed: 167,
    });
    expect(plan38.exam).toBe('demo-f');
    expect(plan38.presses38).toHaveLength(2);
    const byLesson = new Map(plan38.presses38.map((p) => [p.lessonId, p]));
    expect(byLesson.get('demof-lesson-own')?.domainId).toBe('demof-d1');
    // Shared Lesson `topic-1-1-lesson-1` maps to demo-f's `demof-d3` via syllabus (NOT AF's `d1` / `domain-1`).
    expect(byLesson.get('topic-1-1-lesson-1')?.domainId).toBe('demof-d3');
    for (const p of plan38.presses38) {
      expect(p.domainId).not.toBe('domain-0');
      expect(p.domainId).toMatch(/^demof-d\d+$/);
    }

    // three-presses scales to min(12, availableLessons) = 2 on demo-f.
    const planThree = buildEvalAnotherWayPlan(release, {
      exam: 'demo-f',
      mode: 'three-presses',
      seed: 167,
    });
    expect(planThree.threePresses12).toHaveLength(2);
    expect(new Set(planThree.threePresses12.map((p) => p.lessonId))).toEqual(
      new Set(['demof-lesson-own', 'topic-1-1-lesson-1'])
    );

    // Fails loudly when wrong-first-try has zero inline concept_check Steps.
    expect(() =>
      buildEvalAnotherWayPlan(release, {
        exam: 'demo-f',
        mode: 'wrong-first-try',
        seed: 167,
      })
    ).toThrow(/No Quick-check \(concept_check\) Steps.*demo-f/);

    // Fails loudly when release has zero Lessons.
    expect(() =>
      buildEvalAnotherWayPlan(
        { ...release, lessons: [] },
        { exam: 'demo-f', mode: '38-presses', seed: 167 }
      )
    ).toThrow(/No Lessons found.*demo-f/);

    // With an inline concept_check present on one demo-f Lesson, wrong-first-try scales to min(10, 1) = 1.
    const ownBundle = release.lessons.find((b) => b.lesson.lesson_id === 'demof-lesson-own')!;
    const quizCheckAsset = ownBundle.assets.find((a) => a.asset.widget_kind === 'concept_check')!;
    const clonedRelease = {
      ...release,
      lessons: release.lessons.map((b) => {
        if (b.lesson.lesson_id !== 'demof-lesson-own') return b;
        return {
          ...b,
          lesson: {
            ...b.lesson,
            teaching_beats: b.lesson.teaching_beats.map((beat, idx) =>
              idx === 0
                ? { ...beat, asset_ids: [...beat.asset_ids, quizCheckAsset.asset.asset_id] }
                : beat
            ),
          },
        };
      }),
    };
    const planAll = buildEvalAnotherWayPlan(clonedRelease, {
      exam: 'demo-f',
      mode: 'all',
      seed: 167,
    });
    expect(planAll.presses38).toHaveLength(2);
    expect(planAll.wrongFirstTry10).toHaveLength(1);
    expect(planAll.wrongFirstTry10[0].lessonId).toBe('demof-lesson-own');
    expect(planAll.wrongFirstTry10[0].domainId).toBe('demof-d1');
    expect(planAll.threePresses12).toHaveLength(2);
  });

  it('forwards exam across session GET, progress POST, a2ui RPC, and tutor POST, records exam, and refuses cross-exam --resume', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'eval-another-way-exam-'));
    tempDirs.push(tmp);
    const outBase = path.join(tmp, 'demof-run');

    const release = await loadContentRelease({
      dir: DEMO_F_DIR,
      publicOnly: true,
      requireApprovals: false,
    });
    const ownBundle = release.lessons.find((b) => b.lesson.lesson_id === 'demof-lesson-own')!;
    const quizCheckAsset = ownBundle.assets.find((a) => a.asset.widget_kind === 'concept_check')!;
    const clonedRelease = {
      ...release,
      lessons: release.lessons.map((b) => {
        if (b.lesson.lesson_id !== 'demof-lesson-own') return b;
        return {
          ...b,
          lesson: {
            ...b.lesson,
            teaching_beats: b.lesson.teaching_beats.map((beat, idx) =>
              idx === 0
                ? { ...beat, asset_ids: [...beat.asset_ids, quizCheckAsset.asset.asset_id] }
                : beat
            ),
          },
        };
      }),
    };
    const plan = buildEvalAnotherWayPlan(clonedRelease, {
      exam: 'demo-f',
      mode: 'all',
      seed: 167,
      limit: 1,
    });

    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      requests.push({ url, method, body });

      if (url.includes('/api/lesson/session')) {
        return new Response(
          JSON.stringify({
            sessionId: 'sess_demof_1',
            progress: { currentBeatIndex: 99 },
            lessonView: 'step',
            surfaces: [
              {
                surfaceId: `inline_${quizCheckAsset.asset.asset_id}`,
                widgetKind: 'concept_check',
                assetId: quizCheckAsset.asset.asset_id,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/lesson/progress') || url.includes('/api/a2ui/rpc')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/tutor')) {
        const sse = [
          `data: ${JSON.stringify({
            type: 'data-a2ui',
            data: {
              surfaceId: 'stage_extra_1',
              widgetKind: 'architecture_diagram',
              title: 'Cedarbrook flow',
            },
          })}`,
          `data: ${JSON.stringify({ type: 'text-delta', delta: 'Follow the Cedarbrook steps.' })}`,
          'data: [DONE]',
        ].join('\n');
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as typeof fetch;

    const options: EvalAnotherWayCliOptions = {
      exam: 'demo-f',
      mode: 'all',
      seed: 167,
      list: false,
      json: false,
      baseUrl: 'http://127.0.0.1:3750',
      cookie: 'introspect_session=test',
      out: outBase,
      resume: false,
      limit: 1,
      contentDir: DEMO_F_DIR,
      startsPerMinute: 60_000,
    };

    const report = await runLiveEvaluation(plan, options, {
      fetchImpl: mockFetch,
      skipCiGuard: true,
    });

    expect(report.exam).toBe('demo-f');
    expect(report.presses38).toHaveLength(1);
    expect(report.wrongFirstTry10).toHaveLength(1);
    expect(report.threePresses12).toHaveLength(1);

    const sessionGets = requests.filter((r) => r.url.includes('/api/lesson/session'));
    expect(sessionGets.length).toBeGreaterThan(0);
    for (const r of sessionGets) {
      expect(new URL(r.url).searchParams.get('exam')).toBe('demo-f');
    }

    const progressPosts = requests.filter((r) => r.url.includes('/api/lesson/progress'));
    expect(progressPosts.length).toBeGreaterThan(0);
    for (const r of progressPosts) {
      expect(r.body?.exam).toBe('demo-f');
    }

    const rpcPosts = requests.filter((r) => r.url.includes('/api/a2ui/rpc'));
    expect(rpcPosts.length).toBe(1);
    expect(rpcPosts[0].body?.exam).toBe('demo-f');

    const tutorPosts = requests.filter((r) => r.url.includes('/api/tutor'));
    expect(tutorPosts.length).toBe(5); // 1 (38-presses) + 1 (wrong-first-try) + 3 (three-presses)
    for (const r of tutorPosts) {
      expect(r.body?.exam).toBe('demo-f');
    }

    const md = formatEvalAnotherWayMarkdown(report);
    expect(md).toContain('- Exam: `demo-f`');

    // Cross-exam --resume MUST be refused loudly.
    await expect(
      runLiveEvaluation(
        plan,
        { ...options, exam: 'ccar-f', resume: true },
        { fetchImpl: mockFetch, skipCiGuard: true }
      )
    ).rejects.toThrow(/saved report is for exam "demo-f", not "ccar-f"/);

    // Legacy saved report without `exam` field defaults to `ccar-f` and refuses `--exam demo-f --resume`.
    const legacyBase = path.join(tmp, 'legacy-run');
    const legacyReport = { ...report };
    delete legacyReport.exam;
    await fs.writeFile(`${legacyBase}.json`, JSON.stringify(legacyReport));
    await expect(
      runLiveEvaluation(
        plan,
        { ...options, out: legacyBase, exam: 'demo-f', resume: true },
        { fetchImpl: mockFetch, skipCiGuard: true }
      )
    ).rejects.toThrow(/saved report is for exam "ccar-f", not "demo-f"/);

    // Direct openStepSession forwards exam on GET + POST.
    requests.length = 0;
    await openStepSession({
      baseUrl: 'http://127.0.0.1:3750',
      cookie: 'introspect_session=test',
      exam: 'demo-f',
      lessonId: 'topic-1-1-lesson-1',
      beatIndex: 0,
      fetchImpl: mockFetch,
    });
    expect(requests.some((r) => r.url.includes('/api/lesson/session?exam=demo-f&lessonId=topic-1-1-lesson-1'))).toBe(true);
    expect(requests.some((r) => r.url.includes('/api/lesson/progress') && r.body?.exam === 'demo-f')).toBe(true);
  });
});
