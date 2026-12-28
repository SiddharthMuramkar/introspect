import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadContentRelease } from '@/lib/content/loader';
import {
  assertNotInCi,
  buildEvalAnotherWayPlan,
  evaluateLivePressChecks,
  extractTutorNoteFromA2uiPayload,
  formatEvalAnotherWayMarkdown,
  openStepSession,
  parseEvalAnotherWayArgs,
  parseEvalSseTranscript,
  scoreThreePressSequence,
  summarizeLatency,
  type EvalAnotherWayReport,
  type LivePressResult,
} from '../../scripts/eval-another-way';

const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');

describe('scripts/eval-another-way (#167 post-merge live eval runner)', () => {
  it('parses CLI flags cleanly and rejects live execution in CI', () => {
    const help = parseEvalAnotherWayArgs(['--help']);
    expect(help).toEqual({ help: true });

    const dry = parseEvalAnotherWayArgs(['--list', '--mode', 'all', '--seed', '42', '--json']);
    expect(dry.help).toBe(false);
    if (!dry.help) {
      expect(dry.options.list).toBe(true);
      expect(dry.options.json).toBe(true);
      expect(dry.options.mode).toBe('all');
      expect(dry.options.seed).toBe(42);
    }

    expect(() => parseEvalAnotherWayArgs(['--mode', 'bogus'])).toThrow(/--mode/i);
    expect(() => parseEvalAnotherWayArgs(['--seed', 'abc'])).toThrow(/--seed/i);
    expect(() => assertNotInCi({ CI: 'true' })).toThrow(/CI/i);
    expect(() => assertNotInCi({ CI: '1' })).toThrow(/CI/i);
    expect(() => assertNotInCi({})).not.toThrow();
  });

  it('builds deterministic plans across all 38 Lessons, 10 Quick-check Steps, and 12 three-press Steps without network or DB calls', async () => {
    const release = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
      requireApprovals: false,
    });
    expect(release.lessons).toHaveLength(38);

    const planA = buildEvalAnotherWayPlan(release, { mode: 'all', seed: 167 });
    const planB = buildEvalAnotherWayPlan(release, { mode: 'all', seed: 167 });
    const planOtherSeed = buildEvalAnotherWayPlan(release, { mode: 'all', seed: 999 });

    expect(planA).toEqual(planB);
    expect(planA.presses38).toHaveLength(38);
    expect(new Set(planA.presses38.map((c) => c.lessonId)).size).toBe(38);
    expect(planA.presses38.every((c) => c.targetConcept.trim().length > 0)).toBe(true);
    // Different seed changes at least some chosen Steps
    expect(
      planA.presses38.some((c, i) => c.beatId !== planOtherSeed.presses38[i]?.beatId)
    ).toBe(true);

    expect(planA.wrongFirstTry10).toHaveLength(10);
    expect(new Set(planA.wrongFirstTry10.map((c) => c.lessonId)).size).toBe(10);
    for (const c of planA.wrongFirstTry10) {
      expect(c.assetId).toBeTruthy();
      expect(c.wrongOptionId).toBeTruthy();
      expect(c.wrongOptionLabel.trim().length).toBeGreaterThan(0);
      expect(c.rightOptionLabels.length).toBeGreaterThan(0);
      expect(c.rightOptionLabels).not.toContain(c.wrongOptionLabel);
    }

    expect(planA.threePresses12).toHaveLength(12);
    expect(new Set(planA.threePresses12.map((c) => c.lessonId)).size).toBe(12);

    // In --mode all, the three sub-modes pick disjoint (lessonId, beatId) Steps so they never collide on extra views or graded checks
    const keys38 = new Set(planA.presses38.map((c) => `${c.lessonId}::${c.beatId}`));
    const keysWrong = new Set(planA.wrongFirstTry10.map((c) => `${c.lessonId}::${c.beatId}`));
    const keysThree = new Set(planA.threePresses12.map((c) => `${c.lessonId}::${c.beatId}`));
    for (const k of keysWrong) expect(keys38.has(k), `wrong collides with 38: ${k}`).toBe(false);
    for (const k of keysThree) {
      expect(keys38.has(k), `three collides with 38: ${k}`).toBe(false);
      expect(keysWrong.has(k), `three collides with wrong: ${k}`).toBe(false);
    }

    const limited = buildEvalAnotherWayPlan(release, { mode: '38-presses', seed: 167, limit: 5 });
    expect(limited.presses38).toHaveLength(5);
    expect(limited.wrongFirstTry10).toHaveLength(0);
    expect(limited.threePresses12).toHaveLength(0);
  });

  it('scores latency median/p95 against 5s/8s targets and catches #167 regressions in live press checks', () => {
    const fast = summarizeLatency([1800, 2100, 2400, 2900, 3200, 3800, 4100, 4500, 5200, 6100]);
    expect(fast.count).toBe(10);
    expect(fast.medianMs).toBe(3500);
    expect(fast.p95Ms).toBeLessThanOrEqual(8000);
    expect(fast.meetsMedianTarget).toBe(true);
    expect(fast.meetsP95Target).toBe(true);

    const slow = summarizeLatency([5500, 6000, 9200]);
    expect(slow.meetsMedianTarget).toBe(false);
    expect(slow.meetsP95Target).toBe(false);

    const bad = evaluateLivePressChecks({
      viewOpened: false,
      introText: 'Try the diagram below <|DSML|invoke name="open_architecture_diagram">',
      rawSse: '{"rightChoiceId":"c1"}',
      measuredHeightPx: 1250,
    });
    expect(bad.hasRawToolMarkupOrJson).toBe(true);
    expect(bad.hasRightChoiceLeak).toBe(true);
    expect(bad.promisesUnopenedView).toBe(true);
    expect(bad.withinHeightLimit).toBe(false);

    const good = evaluateLivePressChecks({
      viewOpened: true,
      introText: 'Follow the arrows, and press any box to read what it does.',
      rawSse: '{"type":"data-a2ui","widgetKind":"architecture_diagram"}',
      measuredHeightPx: 720,
    });
    expect(good.hasRawToolMarkupOrJson).toBe(false);
    expect(good.hasRightChoiceLeak).toBe(false);
    expect(good.promisesUnopenedView).toBe(false);
    expect(good.withinHeightLimit).toBe(true);

    const sampleReport: EvalAnotherWayReport = {
      schemaVersion: 1,
      issueRef: 'issue-167',
      generatedAt: '2026-12-28T00:00:00.000Z',
      mode: '38-presses',
      seed: 167,
      baseUrl: 'http://127.0.0.1:3000',
      latency38: fast,
      presses38: [
        {
          lessonId: 'topic-1-1-lesson-1',
          domainId: 'domain-1',
          beatId: 'beat_1',
          beatIndex: 0,
          stepTitle: 'Agentic loop',
          targetConcept: 'The model calls tools until end_turn.',
          authoredWidgetKinds: ['simulation_lab'],
          viewOpened: true,
          widgetKind: 'architecture_diagram',
          surfaceId: 'stage_extra_1',
          viewTitle: 'Hospital lab loop',
          introText: 'Follow the arrows, and press any box to read what it does.',
          tutorAnnotation: 'Watch what returns to the model.',
          viewVisibleMs: 2400,
          totalMs: 3100,
          measuredHeightPx: 680,
          screenshotPath: 'shots/topic-1-1-lesson-1.png',
          checks: good,
        },
      ],
      wrongFirstTry10: [],
      threePresses12: [],
    };
    const md = formatEvalAnotherWayMarkdown(sampleReport);
    expect(md).toContain('# Ticket #167 Live Evaluation');
    expect(md).toContain('topic-1-1-lesson-1');
    expect(md).toContain('Hospital lab loop');
    expect(md).toContain('shots/topic-1-1-lesson-1.png');
    expect(md).toContain('3500 ms');
  });

  it('extracts tutorAnnotation from createSurface.dataModel SSE payloads, catches errors/null heights/all right-choice spellings, and scores three-press sequences accurately', () => {
    const a2uiEvent = {
      type: 'data-a2ui',
      data: {
        surfaceId: 'stage_extra_1',
        widgetKind: 'architecture_diagram',
        title: 'Badge gate',
        messages: [
          {
            createSurface: {
              surfaceId: 'stage_extra_1',
              dataModel: {
                diagram: {
                  title: 'Badge gate',
                  tutorAnnotation: 'Watch how the hook checks caller identity first.',
                },
              },
            },
          },
        ],
      },
    };
    expect(extractTutorNoteFromA2uiPayload(a2uiEvent.data as Record<string, unknown>)).toBe(
      'Watch how the hook checks caller identity first.'
    );

    const parsed = parseEvalSseTranscript(
      [
        `data: ${JSON.stringify(a2uiEvent)}`,
        `data: ${JSON.stringify({ type: 'text-delta', delta: 'Follow the arrows ' })}`,
        `data: ${JSON.stringify({ type: 'text-delta', delta: 'and press any box.' })}`,
        'data: [DONE]',
      ].join('\n')
    );
    expect(parsed.viewOpened).toBe(true);
    expect(parsed.widgetKind).toBe('architecture_diagram');
    expect(parsed.surfaceId).toBe('stage_extra_1');
    expect(parsed.tutorAnnotation).toBe('Watch how the hook checks caller identity first.');
    expect(parsed.introText).toBe('Follow the arrows and press any box.');

    // Error and missing height when screenshots requested MUST fail evaluateLivePressChecks
    const httpErr = evaluateLivePressChecks({
      viewOpened: false,
      introText: '',
      rawSse: '',
      measuredHeightPx: null,
      error: 'HTTP 500',
    });
    expect(httpErr.hasError).toBe(true);
    expect(httpErr.passed).toBe(false);

    const missingHeight = evaluateLivePressChecks({
      viewOpened: true,
      introText: 'Follow the arrows.',
      rawSse: '{}',
      measuredHeightPx: null,
      requireMeasuredHeight: true,
    });
    expect(missingHeight.withinHeightLimit).toBe(false);
    expect(missingHeight.passed).toBe(false);

    // Broadened leak detection covers rightChoice, correctChoice, isRight, is_right, and unquoted forms
    for (const leak of [
      '{"rightChoice":"a"}',
      '{"correctChoice":"b"}',
      '{"isRight":true}',
      'is_right: true',
      'rightChoiceId=block_hook',
    ]) {
      expect(
        evaluateLivePressChecks({
          viewOpened: true,
          introText: 'Pick a choice.',
          rawSse: leak,
          measuredHeightPx: 600,
        }).hasRightChoiceLeak,
        leak
      ).toBe(true);
    }

    const mkPress = (viewOpened: boolean, introText: string, error?: string): LivePressResult => ({
      lessonId: 'topic-1-1-lesson-1',
      domainId: 'domain-1',
      beatId: 'beat_1',
      beatIndex: 0,
      stepTitle: 'Step',
      targetConcept: 'Concept',
      authoredWidgetKinds: [],
      viewOpened,
      widgetKind: viewOpened ? 'architecture_diagram' : null,
      surfaceId: viewOpened ? 'stage_1' : null,
      viewTitle: viewOpened ? 'View' : null,
      introText,
      tutorAnnotation: null,
      viewVisibleMs: viewOpened ? 2000 : null,
      totalMs: 2500,
      measuredHeightPx: null,
      screenshotPath: null,
      checks: evaluateLivePressChecks({
        viewOpened,
        introText,
        rawSse: '{}',
        measuredHeightPx: null,
        error,
      }),
      ...(error ? { error } : {}),
    });

    // 0 views (3 failures) must NOT pass even though extraViewsCount <= 2
    const zeroViews = scoreThreePressSequence([
      mkPress(false, '', 'HTTP 500'),
      mkPress(false, '', 'HTTP 500'),
      mkPress(false, '', 'HTTP 500'),
    ]);
    expect(zeroViews.extraViewsCount).toBe(0);
    expect(zeroViews.passed).toBe(false);

    // 1 view + 2 words-only must NOT pass full 2-views + words check
    const oneView = scoreThreePressSequence([
      mkPress(true, 'Press any box.'),
      mkPress(false, 'Here is another example.'),
      mkPress(false, 'Here is a third example.'),
    ]);
    expect(oneView.extraViewsCount).toBe(1);
    expect(oneView.passed).toBe(false);

    // 2 views + 3rd press words-only passes cleanly
    const twoViews = scoreThreePressSequence([
      mkPress(true, 'Press any box.'),
      mkPress(true, 'Pick a choice.'),
      mkPress(false, 'Think of a bank teller verifying photo ID before opening the vault.'),
    ]);
    expect(twoViews.extraViewsCount).toBe(2);
    expect(twoViews.press3OpenedNoView).toBe(true);
    expect(twoViews.press3HasWords).toBe(true);
    expect(twoViews.passed).toBe(true);

    // 3 views fails cap
    const threeViews = scoreThreePressSequence([
      mkPress(true, 'One.'),
      mkPress(true, 'Two.'),
      mkPress(true, 'Three.'),
    ]);
    expect(threeViews.withinTwoViewCap).toBe(false);
    expect(threeViews.passed).toBe(false);
  });

  it('openStepSession navigates back to beatIndex 0 when a persisted session is parked on a non-zero beat or quiz view', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    let persistedBeat = 1;
    let persistedView: 'step' | 'quiz' = 'step';

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });

      if (url.includes('/api/lesson/progress') && method === 'POST') {
        const payload = body as { action: string; beatIndex: number };
        expect(payload.action).toBe('go_to_beat');
        persistedBeat = payload.beatIndex;
        persistedView = 'step';
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response(
        JSON.stringify({
          sessionId: 'sess_43',
          progress: { currentBeatIndex: persistedBeat },
          lessonView: persistedView,
          surfaces: [
            {
              surfaceId: `inline_beat_${persistedBeat}`,
              widgetKind: 'concept_check',
              assetId: `asset_beat_${persistedBeat}`,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    // 1. Session parked at beatIndex 1, target beatIndex 0 -> MUST call go_to_beat(0) and return refreshed surfaces
    const res0 = await openStepSession({
      baseUrl: 'http://127.0.0.1:3750',
      cookie: 'introspect_session=test',
      lessonId: 'topic-4-3-lesson-1',
      beatIndex: 0,
      fetchImpl: mockFetch,
    });
    expect(persistedBeat).toBe(0);
    expect(res0.surfaces[0]?.surfaceId).toBe('inline_beat_0');
    expect(calls.some((c) => c.url.includes('/api/lesson/progress') && (c.body as { beatIndex: number }).beatIndex === 0)).toBe(true);

    // 2. Already on beatIndex 0 in step view -> skips redundant POST /api/lesson/progress
    calls.length = 0;
    const resSame = await openStepSession({
      baseUrl: 'http://127.0.0.1:3750',
      cookie: 'introspect_session=test',
      lessonId: 'topic-4-3-lesson-1',
      beatIndex: 0,
      fetchImpl: mockFetch,
    });
    expect(resSame.surfaces[0]?.surfaceId).toBe('inline_beat_0');
    expect(calls.some((c) => c.url.includes('/api/lesson/progress'))).toBe(false);

    // 3. Parked in quiz view on beatIndex 0, target beatIndex 0 -> MUST call go_to_beat(0) to exit quiz view
    persistedView = 'quiz';
    calls.length = 0;
    await openStepSession({
      baseUrl: 'http://127.0.0.1:3750',
      cookie: 'introspect_session=test',
      lessonId: 'topic-4-3-lesson-1',
      beatIndex: 0,
      fetchImpl: mockFetch,
    });
    expect(persistedView).toBe('step');
    expect(calls.some((c) => c.url.includes('/api/lesson/progress') && (c.body as { beatIndex: number }).beatIndex === 0)).toBe(true);
  });
});
