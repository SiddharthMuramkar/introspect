import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PreviewHttpClient,
  SecretScrubber,
  TutorStartPacer,
  mergeCitationsIntoMap,
  resolveLearnerAuthProvider,
  verifyGroundedCitations,
  verifyZeroModelAdjusters,
} from '../../scripts/lib/preview-harness';
import type { CitationRecord } from '../../src/lib/contracts';
import {
  BENCHMARK_THRESHOLDS,
  formatBenchmarkHelp,
  parseBenchmarkCliArgs,
  runPreviewBenchmark,
} from '../../scripts/verify-preview-benchmark';
import {
  PRIMARY_BEARER_TOKEN,
  PRIMARY_COOKIE_HEADER,
  SECONDARY_BEARER_TOKEN,
  TERTIARY_BEARER_TOKEN,
  startLocalPreviewServer,
  type LocalPreviewServerHandle,
} from './local-preview-server';

const execFileAsync = promisify(execFile);

describe('Live Preview 64-turn (40 Lesson + 12 Debrief + 12 Drill) Base-tier benchmark + idle-wake harness', () => {
  const servers: LocalPreviewServerHandle[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await s.close();
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!;
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('accepts a deployment with Ultra on and prices its turns at the Ultra rate', async () => {
    const run = async (ultraEnabled: boolean) => {
      const server = await startLocalPreviewServer({ ultraEnabled });
      servers.push(server);
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-bench-ultra-'));
      tempDirs.push(outDir);
      return runPreviewBenchmark({
        baseUrl: server.baseUrl,
        primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
        secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
        tertiaryAuthHeader: `Authorization: Bearer ${TERTIARY_BEARER_TOKEN}`,
        idleWakeSeconds: 0.05,
        outJsonPath: path.join(outDir, 'benchmark.json'),
        outMdPath: path.join(outDir, 'benchmark.md'),
      });
    };
    const off = await run(false);
    const on = await run(true);
    expect(off.report.observedUltraSetting).toBe('off');
    expect(on.report.observedUltraSetting).toBe('on');
    expect(on.exitCode).toBe(0);
    expect(on.report.representativeOutboundPolicy.map((p) => p.observedPolicy.modelId)).toEqual([
      'deepseek-ai/DeepSeek-V4.1-Flash',
      'deepseek-ai/DeepSeek-V4.1-Flash-ultra',
      'deepseek-ai/DeepSeek-V4.1-Flash-ultra',
    ]);
    expect(on.report.tokens.estimatedCostMicrousd).toBeGreaterThan(off.report.tokens.estimatedCostMicrousd);
  });

  it('fails a run whose deployment changed the setting half way', async () => {
    const server = await startLocalPreviewServer({ ultraEnabledAfterTurns: 50 });
    servers.push(server);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-bench-mixed-'));
    tempDirs.push(outDir);
    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      tertiaryAuthHeader: `Authorization: Bearer ${TERTIARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.05,
      outJsonPath: path.join(outDir, 'benchmark.json'),
      outMdPath: path.join(outDir, 'benchmark.md'),
    });
    expect(outcome.exitCode).not.toBe(0);
    expect(outcome.report.observedUltraSetting).toBeNull();
    expect(outcome.report.gates.zeroModelAdjusters.passed).toBe(false);
  });

  it('runs all 64 turns (40 lesson + 12 debrief + 12 drill) + idle wake and passes all release gates with JSON & Markdown reports', async () => {
    const server = await startLocalPreviewServer();
    servers.push(server);

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-bench-pass-'));
    tempDirs.push(outDir);
    const outJson = path.join(outDir, 'benchmark.json');
    const outMd = path.join(outDir, 'benchmark.md');

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      tertiaryAuthHeader: `Authorization: Bearer ${TERTIARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.05,
      outJsonPath: outJson,
      outMdPath: outMd,
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.passed).toBe(true);
    expect(outcome.report.summary.totalTurns).toBe(64);
    expect(outcome.report.summary.turnsByMode).toEqual({
      lesson: 40,
      debrief: 12,
      drill: 12,
    });
    expect(server.getStats().tutorTurnsByIdentity).toEqual({
      primary: 22,
      secondary: 24,
      tertiary: 20,
    });
    expect(outcome.report.gates.completedTurns).toMatchObject({ value: 64, passed: true });
    expect(outcome.report.gates.answeredTurns).toMatchObject({ value: 64, passed: true });
    expect(outcome.report.gates.lessonTtfcP95Ms.passed).toBe(true);
    expect(outcome.report.gates.lessonTtfcP95Ms.value).toBeLessThanOrEqual(
      BENCHMARK_THRESHOLDS.maxLessonTtfcP95Ms
    );
    expect(outcome.report.gates.lessonFullTurnP50Ms.passed).toBe(true);
    expect(outcome.report.gates.lessonFullTurnP50Ms.value).toBeLessThanOrEqual(
      BENCHMARK_THRESHOLDS.maxLessonFullTurnP50Ms
    );

    // Verify all required gates pass
    expect(outcome.report.gates.testAdaptersDisabled.passed).toBe(true);
    expect(outcome.report.gates.zeroModelAdjusters.passed).toBe(true);
    expect(outcome.report.gates.validExpectedWidgetRate.value).toBeGreaterThanOrEqual(
      BENCHMARK_THRESHOLDS.minValidExpectedWidgetRate
    );
    expect(outcome.report.gates.invalidClientPayloadCount.value).toBe(0);
    expect(outcome.report.gates.unsolicitedWidgetOnPureSearchDocsCount.value).toBe(0);
    expect(outcome.report.gates.secretLeakCount.value).toBe(0);
    expect(outcome.report.gates.groundedCitationRate.value).toBe(1);
    expect(outcome.report.gates.warmServerOverheadP95Ms.value).toBeLessThanOrEqual(250);
    expect(outcome.report.gates.deterministicRpcP95Ms).toMatchObject({ value: 5, passed: true });
    expect(outcome.report.gates.neonPoolErrorCount.value).toBe(0);

    // Representative sanitized outbound policy metadata across all 3 modes (ADR-0007: none / low, never max)
    expect(outcome.report.representativeOutboundPolicy).toHaveLength(3);
    expect(outcome.report.representativeOutboundPolicy.map((p) => p.mode)).toEqual([
      'lesson',
      'debrief',
      'drill',
    ]);
    for (const meta of outcome.report.representativeOutboundPolicy) {
      expect(meta.observedPolicy.modelId).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
      expect(meta.observedPolicy.reasoningEffort).toBe(
        meta.mode === 'lesson' ? 'none' : 'low'
      );
      expect(meta.observedPolicy.reasoningEffort).not.toBe('max');
      expect(meta.observedPolicy.toolChoice).toBe('auto');
      expect(meta.observedPolicy.adjustersDetected).toBe(false);
    }

    // Calibrated timing percentiles, token splits, cost, finish reasons, idle wake
    expect(outcome.report.timings.ttftMs.count).toBe(64);
    expect(outcome.report.timings.ttfcMs.count).toBe(64);
    expect(outcome.report.timings.lessonTtfcMs.count).toBe(40);
    expect(outcome.report.timings.lessonFullTurnMs.count).toBe(40);
    expect(outcome.report.timings.fullTurnMs.count).toBe(64);
    expect(outcome.report.timings.deterministicRpcMs.count).toBeGreaterThanOrEqual(4);
    expect(outcome.report.tokens.totalInputTokens).toBeGreaterThan(0);
    expect(outcome.report.tokens.totalCompletionTokens).toBeGreaterThan(0);
    expect(outcome.report.tokens.totalCachedTokens).toBeGreaterThan(0);
    expect(outcome.report.tokens.estimatedCostMicrousd).toBeGreaterThan(0);
    expect(outcome.report.tokens.avgCostPerReplyMicrousd).toBeGreaterThan(0);
    expect(outcome.report.finishReasons.stop).toBe(64);
    const lookup = outcome.report.trials.find((trial) => trial.isPureSearchDocsLookup);
    expect(lookup?.toolOutcomes).toEqual([
      { toolName: 'search_docs', calls: 1, returned: 1, rejected: 0 },
    ]);
    expect(outcome.report.idleWakeTrial.passed).toBe(true);
    expect(outcome.report.idleWakeTrial.neonPoolErrors).toHaveLength(0);

    // Verify JSON & Markdown files written cleanly with zero secrets/tokens
    expect(fs.existsSync(outJson)).toBe(true);
    expect(fs.existsSync(outMd)).toBe(true);
    const jsonRaw = fs.readFileSync(outJson, 'utf8');
    const mdRaw = fs.readFileSync(outMd, 'utf8');
    expect(jsonRaw).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(jsonRaw).not.toContain(SECONDARY_BEARER_TOKEN);
    expect(mdRaw).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(mdRaw).not.toContain(SECONDARY_BEARER_TOKEN);
    expect(mdRaw).toContain('LithosAI Benchmark');
    expect(mdRaw).toContain('1500ms');
    expect(mdRaw).toContain('4000ms');
    expect(mdRaw).toContain('PASS');
  });

  it('registers citations streamed by the policy probe in its Lesson only', async () => {
    const server = await startLocalPreviewServer();
    servers.push(server);
    const scrubber = new SecretScrubber();
    const client = new PreviewHttpClient({
      baseUrl: server.baseUrl,
      scrubber,
      auth: resolveLearnerAuthProvider(
        'primary', `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`, scrubber
      ),
    });
    const lessonId = 'topic-1-3-lesson-3';
    const initial = await client.getLessonSession({ lessonId });
    if (!initial.ok || !initial.data) throw new Error('Could not start the synthetic Lesson.');
    const citations = new Map<number, CitationRecord>();
    const otherSessionCitations = new Map<number, CitationRecord>();
    mergeCitationsIntoMap(citations, initial.data.citations);
    expect(verifyGroundedCitations('MCP tool definitions use JSON Schema [8].', citations).grounded)
      .toBe(false);

    const gate = await verifyZeroModelAdjusters(client, {
      lessonId,
      sessionId: initial.data.sessionId,
      sessionCitations: citations,
    });

    expect(gate.passed).toBe(true);
    expect(Object.keys(gate).sort()).toEqual(['details', 'passed', 'summary']);
    expect(verifyGroundedCitations('MCP tool definitions use JSON Schema [8].', citations).grounded)
      .toBe(true);
    expect(verifyGroundedCitations('Unregistered source [99].', citations).invalidCitedIndices)
      .toEqual([99]);
    expect(verifyGroundedCitations('MCP tool definitions use JSON Schema [8].', otherSessionCitations).grounded)
      .toBe(false);
  });

  it('rejects duplicate learner credentials before any workload', async () => {
    const server = await startLocalPreviewServer();
    servers.push(server);
    await expect(runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: PRIMARY_COOKIE_HEADER,
    })).rejects.toThrow('two distinct WorkOS learners');
    expect(server.getStats().tutorTurnsReceived).toBe(0);
  });

  it('stops when Debrief cannot start instead of substituting a Lesson', async () => {
    const server = await startLocalPreviewServer({ failDebriefSetup: true });
    servers.push(server);
    await expect(runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
    })).rejects.toThrow('Debrief setup failed');
    expect(server.getStats().tutorTurnsReceived).toBe(0);
  });

  it.each([
    ['quota', 'completedTurns'],
    ['missing_policy', 'zeroModelAdjusters'],
    ['missing_citation', 'groundedCitationRate'],
    ['truncated_stream', 'completedTurns'],
    ['empty_answer', 'answeredTurns'],
  ] as const)('fails the benchmark on %s in a non-representative turn', async (kind, gate) => {
    const server = await startLocalPreviewServer({
      benchmarkTurnFault: { id: 'lesson-05', kind },
    });
    servers.push(server);
    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0,
    });
    expect(outcome.report.gates[gate].passed).toBe(false);
    expect(outcome.exitCode).toBe(1);
  });

  it('paces the sixth start in a rolling minute without blocking a different learner', async () => {
    let now = 100;
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
      now += ms;
    };
    const primary = new TutorStartPacer(() => now, sleep);
    const secondary = new TutorStartPacer(() => now, sleep);
    for (let i = 0; i < 5; i += 1) {
      await primary.waitForStart();
      now += 1_000;
    }
    await secondary.waitForStart();
    expect(waits).toEqual([]);
    await primary.waitForStart();
    expect(waits).toEqual([58_000]);
  });

  it('supports signed WorkOS cookie auth headers and scrubs cookie values and stream error secrets from reports', async () => {
    const server = await startLocalPreviewServer({
      emitSecretContainingStreamError: true,
    });
    servers.push(server);

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-bench-cookie-'));
    tempDirs.push(outDir);
    const outJson = path.join(outDir, 'benchmark.json');
    const outMd = path.join(outDir, 'benchmark.md');

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: PRIMARY_COOKIE_HEADER,
      idleWakeSeconds: 0.02,
      outJsonPath: outJson,
      outMdPath: outMd,
    });

    const jsonRaw = fs.readFileSync(outJson, 'utf8');
    const mdRaw = fs.readFileSync(outMd, 'utf8');
    expect(jsonRaw).not.toContain('sealed_primary_cookie_secret_value_abc123');
    expect(mdRaw).not.toContain('sealed_primary_cookie_secret_value_abc123');
    expect(jsonRaw).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(jsonRaw).not.toContain('supersecret');

    // Verify per-trial streamErrors captured cleanly in redacted form
    const errorTrial = outcome.report.trials.find((t) => t.streamErrors.length > 0);
    expect(errorTrial).toBeDefined();
    expect(errorTrial!.streamErrors[0]).toContain('[REDACTED');
    expect(errorTrial!.streamErrors[0]).not.toContain('supersecret');
    expect(errorTrial!.streamErrors[0]).not.toContain(PRIMARY_BEARER_TOKEN);
  });

  it('fails gate cleanly when an unsolicited widget is emitted on pure search_docs lookup', async () => {
    const server = await startLocalPreviewServer({
      emitUnsolicitedWidgetOnSearchDocs: true,
    });
    servers.push(server);

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.passed).toBe(false);
    expect(outcome.report.gates.unsolicitedWidgetOnPureSearchDocsCount.passed).toBe(false);
    expect(outcome.report.gates.unsolicitedWidgetOnPureSearchDocsCount.value).toBeGreaterThan(0);
  });

  it('fails gate cleanly when answerKey or rationale leaks in SSE payload', async () => {
    const server = await startLocalPreviewServer({
      leakAnswerKeyInSse: true,
    });
    servers.push(server);

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.passed).toBe(false);
    expect(outcome.report.gates.secretLeakCount.passed).toBe(false);
    expect(outcome.report.gates.secretLeakCount.value).toBeGreaterThan(0);
  });

  it('fails gate cleanly when an ungrounded [99] citation is emitted', async () => {
    const server = await startLocalPreviewServer({
      emitUngroundedCitation: true,
    });
    servers.push(server);

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.passed).toBe(false);
    expect(outcome.report.gates.groundedCitationRate.passed).toBe(false);
    expect(outcome.report.gates.groundedCitationRate.value).toBeLessThan(1);
  });

  it('fails gate cleanly when warm non-model server overhead p95 exceeds 250ms', async () => {
    const server = await startLocalPreviewServer({
      warmServerOverheadMs: 310,
    });
    servers.push(server);

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.passed).toBe(false);
    expect(outcome.report.gates.warmServerOverheadP95Ms.passed).toBe(false);
    expect(outcome.report.gates.warmServerOverheadP95Ms.value).toBeGreaterThan(250);
  });

  it('fails gate cleanly when deterministic RPC p95 exceeds 200ms', async () => {
    const server = await startLocalPreviewServer({
      reportedRpcMs: 225,
    });
    servers.push(server);

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.passed).toBe(false);
    expect(outcome.report.gates.deterministicRpcP95Ms.passed).toBe(false);
    expect(outcome.report.gates.deterministicRpcP95Ms.value).toBe(225);
  });

  it('fails gate immediately when POST /api/tutor/test-adapter unexpectedly returns 200 (unless allowLocalDev is set)', async () => {
    const server = await startLocalPreviewServer({
      testAdapterEnabled: true,
    });
    servers.push(server);

    const liveOutcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });

    expect(liveOutcome.exitCode).toBe(1);
    expect(liveOutcome.report.passed).toBe(false);
    expect(liveOutcome.report.gates.testAdaptersDisabled.passed).toBe(false);
    expect(server.getStats().tutorTurnsReceived).toBe(0);

    const localDevOutcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
      allowLocalDev: true,
    });
    expect(localDevOutcome.exitCode).toBe(0);
    expect(localDevOutcome.report.gates.testAdaptersDisabled.passed).toBe(true);
  });

  it('fails gate cleanly when a model/reasoning-effort adjuster is exposed in HTML, API, or spoofed POST /api/tutor', async () => {
    // 1. HTML exposure
    const htmlServer = await startLocalPreviewServer({
      exposeModelAdjusterInHtml: true,
    });
    servers.push(htmlServer);
    const htmlRes = await runPreviewBenchmark({
      baseUrl: htmlServer.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });
    expect(htmlRes.exitCode).toBe(1);
    expect(htmlRes.report.gates.zeroModelAdjusters.passed).toBe(false);

    // 2. API exposure
    const apiServer = await startLocalPreviewServer({
      exposeModelAdjusterInApi: true,
    });
    servers.push(apiServer);
    const apiRes = await runPreviewBenchmark({
      baseUrl: apiServer.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });
    expect(apiRes.exitCode).toBe(1);
    expect(apiRes.report.gates.zeroModelAdjusters.passed).toBe(false);

    // 3. Spoofed reasoningEffort honored on POST /api/tutor
    const spoofServer = await startLocalPreviewServer({
      honorSpoofedReasoningEffort: true,
    });
    servers.push(spoofServer);
    const spoofRes = await runPreviewBenchmark({
      baseUrl: spoofServer.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });
    expect(spoofRes.exitCode).toBe(1);
    expect(spoofRes.report.gates.zeroModelAdjusters.passed).toBe(false);
  });

  it('fails gate cleanly when an invalid A2UI payload is emitted', async () => {
    const server = await startLocalPreviewServer({
      emitInvalidA2uiPayload: true,
    });
    servers.push(server);

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.passed).toBe(false);
    expect(outcome.report.gates.invalidClientPayloadCount.passed).toBe(false);
    expect(outcome.report.gates.invalidClientPayloadCount.value).toBeGreaterThan(0);
    expect(outcome.report.gates.validExpectedWidgetRate.passed).toBe(false);
  });

  it('fails gate cleanly when a Neon pool error occurs after idle wake', async () => {
    const server = await startLocalPreviewServer({
      injectNeonPoolErrorAfterIdleMs: 45,
    });
    servers.push(server);

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.08,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.passed).toBe(false);
    expect(outcome.report.idleWakeTrial.passed).toBe(false);
    expect(outcome.report.gates.neonPoolErrorCount.passed).toBe(false);
    expect(outcome.report.gates.neonPoolErrorCount.value).toBeGreaterThan(0);
  });

  it('reports an idle-wake quota rejection despite healthy Neon and resumes', async () => {
    const server = await startLocalPreviewServer({
      benchmarkTurnFault: { id: 'idle-wake', kind: 'quota' },
    });
    servers.push(server);

    const outcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0.01,
    });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.gates.completedTurns).toMatchObject({ value: 64, passed: true });
    expect(outcome.report.idleWakeTrial).toMatchObject({
      healthStatus: 200,
      healthDbOk: true,
      lessonResumeStatus: 200,
      debriefResumeStatus: 200,
      postWakeTurnStatus: 429,
      postWakeTurnQuotaRejection: {
        reason: 'DAILY_LOGICAL_TURNS_EXCEEDED',
        retryAfterSeconds: 3600,
      },
      neonPoolErrors: [],
      passed: false,
    });
    expect(outcome.markdown).toContain('DAILY_LOGICAL_TURNS_EXCEEDED');
    expect(outcome.markdown).not.toContain('fixture response detail');
    expect(JSON.stringify(outcome.report)).not.toContain('fixture response detail');
  });

  it('parses CLI flags and formats --help cleanly', () => {
    expect(parseBenchmarkCliArgs(['--help'])).toEqual({ help: true });
    expect(formatBenchmarkHelp()).toContain('--idle-wake-seconds');
    expect(formatBenchmarkHelp()).toContain('--base-url');
    const parsed = parseBenchmarkCliArgs([
      '--base-url',
      'https://preview.introspect.example/',
      '--out-json',
      '/tmp/b.json',
      '--out-md',
      '/tmp/b.md',
      '--idle-wake-seconds',
      '305',
    ]);
    expect(parsed).toMatchObject({
      baseUrl: 'https://preview.introspect.example',
      outJsonPath: '/tmp/b.json',
      outMdPath: '/tmp/b.md',
      idleWakeSeconds: 305,
    });
  });

  it('fails the benchmark when Lesson p95 time to first visible word exceeds 1500ms or median full reply exceeds 4000ms', async () => {
    const server = await startLocalPreviewServer();
    servers.push(server);

    // 1. Slow first word (> 1500ms) -> fails lessonTtfcP95Ms gate
    let slowFirstWordClock = 0;
    const slowFirstWordOutcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0,
      lessonOnly: true,
      nowMs: () => {
        // Each streamTutorTurn reads nowMs at: init, onRequestStart, ttft, ttfc (+2 ticks => 1800ms), fullTurn
        slowFirstWordClock += 900;
        return slowFirstWordClock;
      },
    });
    expect(slowFirstWordOutcome.exitCode).toBe(1);
    expect(slowFirstWordOutcome.report.passed).toBe(false);
    expect(slowFirstWordOutcome.report.summary.turnsByMode.lesson).toBe(40);
    expect(slowFirstWordOutcome.report.gates.lessonTtfcP95Ms.passed).toBe(false);
    expect(slowFirstWordOutcome.report.gates.lessonTtfcP95Ms.value).toBeGreaterThan(1500);

    // 2. Fast first word (< 1500ms), slow full reply (> 4000ms median) -> passes TTFT, fails lessonFullTurnP50Ms
    let fastFirstSlowTailClock = 0;
    let callInSequence = 0;
    const slowReplyOutcome = await runPreviewBenchmark({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      idleWakeSeconds: 0,
      lessonOnly: true,
      nowMs: () => {
        // Each streamTutorTurn calls nowMs() 5 times: init, onRequestStart, ttft, ttfc, fullTurn
        callInSequence += 1;
        fastFirstSlowTailClock += callInSequence % 5 === 0 ? 4500 : 100;
        return fastFirstSlowTailClock;
      },
    });
    expect(slowReplyOutcome.exitCode).toBe(1);
    expect(slowReplyOutcome.report.passed).toBe(false);
    expect(slowReplyOutcome.report.gates.lessonTtfcP95Ms.passed).toBe(true);
    expect(slowReplyOutcome.report.gates.lessonFullTurnP50Ms.passed).toBe(false);
    expect(slowReplyOutcome.report.gates.lessonFullTurnP50Ms.value).toBeGreaterThan(4000);
  });

  it('executes cleanly as a standalone tsx CLI process with env auth and exits 0 on pass without leaking tokens to stdout/files', async () => {
    const server = await startLocalPreviewServer();
    servers.push(server);

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-bench-cli-'));
    tempDirs.push(outDir);
    const outJson = path.join(outDir, 'cli-bench.json');
    const outMd = path.join(outDir, 'cli-bench.md');

    const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
    const scriptPath = path.resolve(process.cwd(), 'scripts/verify-preview-benchmark.ts');

    const { stdout, stderr } = await execFileAsync(
      tsxBin,
      [
        scriptPath,
        '--base-url',
        server.baseUrl,
        '--idle-wake-seconds',
        '0.02',
        '--out-json',
        outJson,
        '--out-md',
        outMd,
      ],
      {
        env: {
          ...process.env,
          PREVIEW_PRIMARY_AUTH_HEADER: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
        },
      }
    );

    expect(stdout).toContain('LithosAI Benchmark');
    expect(stdout).toContain('PASS');
    expect(stdout).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(stderr).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(fs.existsSync(outJson)).toBe(true);
    expect(fs.existsSync(outMd)).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(outJson, 'utf8')) as {
      passed: boolean;
      summary: { totalTurns: number };
    };
    expect(parsed.passed).toBe(true);
    expect(parsed.summary.totalTurns).toBe(64);
  });
});
