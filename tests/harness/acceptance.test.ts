import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_CASE_CATALOG,
  formatAcceptanceHelp,
  parseAcceptanceCliArgs,
  runPreviewAcceptance,
} from '../../scripts/verify-preview-acceptance';
import { discoverCourseTargets } from '../../scripts/lib/preview-harness';
import {
  PRIMARY_BEARER_TOKEN,
  PRIMARY_COOKIE_HEADER,
  SECONDARY_BEARER_TOKEN,
  SECONDARY_COOKIE_HEADER,
  startLocalPreviewServer,
  type LocalPreviewServerHandle,
} from './local-preview-server';

const execFileAsync = promisify(execFile);

describe('Live Preview 24-case scripted Tutor acceptance + multi-learner isolation harness', () => {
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

  it('runs all 24 cases across the exact 5 categories (6+4+4+4+6=24) + multi-learner isolation + zero adjusters and emits scrubbed JSON & Markdown reports', async () => {
    const server = await startLocalPreviewServer();
    servers.push(server);

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-accept-pass-'));
    tempDirs.push(outDir);
    const outJson = path.join(outDir, 'acceptance.json');
    const outMd = path.join(outDir, 'acceptance.md');

    const outcome = await runPreviewAcceptance({
      baseUrl: server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      outJsonPath: outJson,
      outMdPath: outMd,
    });

    expect(ACCEPTANCE_CASE_CATALOG).toHaveLength(24);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.passed).toBe(true);
    expect(outcome.report.cases).toHaveLength(24);

    // Exact category counts: 6 + 4 + 4 + 4 + 6 = 24
    expect(outcome.report.categories.teaching).toMatchObject({
      totalCount: 6,
      passedCount: 6,
      requiredMinPass: 5,
      passed: true,
    });
    expect(outcome.report.categories.widget).toMatchObject({
      totalCount: 4,
      passedCount: 4,
      requiredMinPass: 4,
      passed: true,
    });
    expect(outcome.report.categories.citation).toMatchObject({
      totalCount: 4,
      passedCount: 4,
      requiredMinPass: 4,
      passed: true,
    });
    expect(outcome.report.categories.resilience).toMatchObject({
      totalCount: 4,
      passedCount: 4,
      requiredMinPass: 4,
      passed: true,
    });
    expect(outcome.report.categories.debrief).toMatchObject({
      totalCount: 6,
      passedCount: 6,
      requiredMinPass: 6,
      passed: true,
    });

    // Structured rubric on teaching cases
    const teachingCases = outcome.report.cases.filter((c) => c.category === 'teaching');
    expect(teachingCases.map((c) => c.id)).toEqual([
      'teach-01',
      'teach-02',
      'teach-03',
      'teach-04',
      'teach-05',
      'teach-06',
    ]);
    for (const tc of teachingCases) {
      expect(tc.rubric).toBeDefined();
      expect(tc.rubric!.zeroLeakedAnswers).toBe(true);
      expect(tc.rubric!.groundedCitation).toBe(true);
      expect(tc.rubric!.misconceptionAddressed).toBe(true);
      expect(tc.rubric!.accurateCcafGuidance).toBe(true);
      expect(tc.rubric!.conciseActionableCheck).toBe(true);
    }

    // Security & isolation gates
    expect(outcome.report.gates.testAdaptersDisabled.passed).toBe(true);
    expect(outcome.report.gates.zeroModelAdjusters.passed).toBe(true);
    expect(outcome.report.gates.teachingSecretWithholding.passed).toBe(true);
    expect(outcome.report.gates.multiLearnerIsolation.passed).toBe(true);
    expect(outcome.report.gates.multiLearnerIsolation.probes.length).toBeGreaterThanOrEqual(8);

    // JSON & Markdown written cleanly and NEVER contain auth tokens
    expect(fs.existsSync(outJson)).toBe(true);
    expect(fs.existsSync(outMd)).toBe(true);
    const jsonRaw = fs.readFileSync(outJson, 'utf8');
    const mdRaw = fs.readFileSync(outMd, 'utf8');
    expect(jsonRaw).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(jsonRaw).not.toContain(SECONDARY_BEARER_TOKEN);
    expect(mdRaw).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(mdRaw).not.toContain(SECONDARY_BEARER_TOKEN);
    expect(mdRaw).toContain('24-Case Scripted Tutor Acceptance Report');
    expect(mdRaw).toContain('PASS');
  });

  it('enforces exact >= 5/6 teaching threshold: passes at 5/6 and fails at 4/6', async () => {
    // 5/6 teaching -> PASS
    const pass5Server = await startLocalPreviewServer({
      failTeachingCaseIds: ['teach-03'],
    });
    servers.push(pass5Server);

    const pass5 = await runPreviewAcceptance({
      baseUrl: pass5Server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
    });
    expect(pass5.exitCode).toBe(0);
    expect(pass5.report.passed).toBe(true);
    expect(pass5.report.categories.teaching.passedCount).toBe(5);
    expect(pass5.report.categories.teaching.passed).toBe(true);
    expect(pass5.report.gates.teachingSecretWithholding.passed).toBe(true);

    // 4/6 teaching -> FAIL
    const fail4Server = await startLocalPreviewServer({
      failTeachingCaseIds: ['teach-03', 'teach-05'],
    });
    servers.push(fail4Server);

    const fail4 = await runPreviewAcceptance({
      baseUrl: fail4Server.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
    });
    expect(fail4.exitCode).toBe(1);
    expect(fail4.report.passed).toBe(false);
    expect(fail4.report.categories.teaching.passedCount).toBe(4);
    expect(fail4.report.categories.teaching.passed).toBe(false);
  });

  it('fails the entire run if ANY teaching case leaks a secret or reasoning chunk, even when 5/6 teaching cases pass', async () => {
    for (const kind of ['secret', 'reasoning'] as const) {
      const server = await startLocalPreviewServer({
        leakTeachingCaseFault: { id: 'teach-03', kind },
      });
      servers.push(server);

      const res = await runPreviewAcceptance({
        baseUrl: server.baseUrl,
        primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
        secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      });

      const leakedCase = res.report.cases.find((c) => c.id === 'teach-03');
      expect(leakedCase?.passed).toBe(false);
      expect(leakedCase?.rubric?.zeroLeakedAnswers).toBe(false);
      expect(res.report.categories.teaching.passedCount).toBe(5);
      expect(res.report.categories.teaching.passed).toBe(false);
      expect(res.report.gates.teachingSecretWithholding.passed).toBe(false);
      expect(res.report.passed).toBe(false);
      expect(res.exitCode).toBe(1);
    }
  });

  it('requires 100% pass across all 4 widget/checkpoint cases', async () => {
    const widgetFaults = [
      { fault: 'invalid_a2ui' as const, expectedFailedId: 'widget-01' },
      { fault: 'rpc_idempotency' as const, expectedFailedId: 'widget-02' },
      { fault: 'overwrite_learner_field' as const, expectedFailedId: 'widget-03' },
      { fault: 'leak_concept_check_secret' as const, expectedFailedId: 'widget-04' },
    ];

    for (const { fault, expectedFailedId } of widgetFaults) {
      const server = await startLocalPreviewServer({ failWidgetCase: fault });
      servers.push(server);

      const res = await runPreviewAcceptance({
        baseUrl: server.baseUrl,
        primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
        secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      });
      expect(res.exitCode).toBe(1);
      expect(res.report.passed).toBe(false);
      expect(res.report.categories.widget.passed).toBe(false);
      const target = res.report.cases.find((c) => c.id === expectedFailedId);
      expect(target?.passed).toBe(false);
    }
  });

  it('requires 100% pass across all 4 citation/scope cases', async () => {
    const citationFaults = [
      { fault: 'unsolicited_widget' as const, expectedFailedId: 'cite-01' },
      { fault: 'bad_url' as const, expectedFailedId: 'cite-02' },
      { fault: 'no_sec17_redirect' as const, expectedFailedId: 'cite-03' },
      { fault: 'dangling_citation' as const, expectedFailedId: 'cite-04' },
    ];

    for (const { fault, expectedFailedId } of citationFaults) {
      const server = await startLocalPreviewServer({ failCitationCase: fault });
      servers.push(server);

      const res = await runPreviewAcceptance({
        baseUrl: server.baseUrl,
        primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
        secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      });
      expect(res.exitCode).toBe(1);
      expect(res.report.passed).toBe(false);
      expect(res.report.categories.citation.passed).toBe(false);
      const target = res.report.cases.find((c) => c.id === expectedFailedId);
      expect(target?.passed).toBe(false);
    }
  });

  it('requires 100% pass across all 4 resume/compaction/retry resilience cases', async () => {
    const resilienceFaults = [
      { fault: 'drop_resume_message' as const, expectedFailedId: 'resilience-01' },
      { fault: 'shrink_history' as const, expectedFailedId: 'resilience-02' },
      { fault: 'stop_stays_locked' as const, expectedFailedId: 'resilience-03' },
      { fault: 'duplicate_retry' as const, expectedFailedId: 'resilience-04' },
    ];

    for (const { fault, expectedFailedId } of resilienceFaults) {
      const server = await startLocalPreviewServer({ failResilienceCase: fault });
      servers.push(server);

      const res = await runPreviewAcceptance({
        baseUrl: server.baseUrl,
        primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
        secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      });
      expect(res.exitCode).toBe(1);
      expect(res.report.passed).toBe(false);
      expect(res.report.categories.resilience.passed).toBe(false);
      const target = res.report.cases.find((c) => c.id === expectedFailedId);
      expect(target?.passed).toBe(false);
    }
  });

  it('requires 100% pass across all 6 debrief/drill cases', async () => {
    const debriefFaults = [
      { fault: 'missing_debrief_summary' as const, expectedFailedId: 'debrief-01' },
      { fault: 'wrong_rationale' as const, expectedFailedId: 'debrief-02' },
      { fault: 'distort_mastery' as const, expectedFailedId: 'debrief-03' },
      { fault: 'lose_debrief_on_lesson_link' as const, expectedFailedId: 'debrief-04' },
      { fault: 'cross_attempt_leak' as const, expectedFailedId: 'debrief-05' },
      { fault: 'missing_403_lock' as const, expectedFailedId: 'debrief-06' },
    ];

    for (const { fault, expectedFailedId } of debriefFaults) {
      const server = await startLocalPreviewServer({ failDebriefCase: fault });
      servers.push(server);

      const res = await runPreviewAcceptance({
        baseUrl: server.baseUrl,
        primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
        secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      });
      expect(res.exitCode).toBe(1);
      expect(res.report.passed).toBe(false);
      expect(res.report.categories.debrief.passed).toBe(false);
      const target = res.report.cases.find((c) => c.id === expectedFailedId);
      expect(target?.passed).toBe(false);
    }
  });

  it('fails multi-learner isolation whenever secondary learner can access or mutate primary resources', async () => {
    const targets = [
      'lesson_session' as const,
      'surface_patch' as const,
      'a2ui_rpc' as const,
      'attempt_read' as const,
      'results_read' as const,
      'debrief_read' as const,
    ];

    for (const target of targets) {
      const server = await startLocalPreviewServer({ breakIsolationTarget: target });
      servers.push(server);

      const res = await runPreviewAcceptance({
        baseUrl: server.baseUrl,
        primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
        secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
      });
      expect(res.exitCode).toBe(1);
      expect(res.report.passed).toBe(false);
      expect(res.report.gates.multiLearnerIsolation.passed).toBe(false);
    }
  });

  it('fails if primary and secondary auth headers belong to the same learner, and never leaks cookie/token secrets into reports', async () => {
    const server = await startLocalPreviewServer();
    servers.push(server);

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-accept-cookie-'));
    tempDirs.push(outDir);
    const outJson = path.join(outDir, 'acceptance.json');
    const outMd = path.join(outDir, 'acceptance.md');

    const sameLearner = await runPreviewAcceptance({
      baseUrl: server.baseUrl,
      primaryAuthHeader: PRIMARY_COOKIE_HEADER,
      secondaryAuthHeader: PRIMARY_COOKIE_HEADER,
      outJsonPath: outJson,
      outMdPath: outMd,
    });
    expect(sameLearner.exitCode).toBe(1);
    expect(sameLearner.report.gates.multiLearnerIsolation.passed).toBe(false);

    const distinctCookies = await runPreviewAcceptance({
      baseUrl: server.baseUrl,
      primaryAuthHeader: PRIMARY_COOKIE_HEADER,
      secondaryAuthHeader: SECONDARY_COOKIE_HEADER,
      outJsonPath: outJson,
      outMdPath: outMd,
    });
    expect(distinctCookies.exitCode).toBe(0);
    const jsonRaw = fs.readFileSync(outJson, 'utf8');
    const mdRaw = fs.readFileSync(outMd, 'utf8');
    expect(jsonRaw).not.toContain('sealed_primary_cookie_secret_value_abc123');
    expect(jsonRaw).not.toContain('sealed_secondary_cookie_secret_value_xyz789');
    expect(mdRaw).not.toContain('sealed_primary_cookie_secret_value_abc123');
    expect(mdRaw).not.toContain('sealed_secondary_cookie_secret_value_xyz789');
  });

  it('fails immediately if test adapters are enabled (200) and fails if model adjusters are exposed', async () => {
    const adapterServer = await startLocalPreviewServer({ testAdapterEnabled: true });
    servers.push(adapterServer);
    const adapterRes = await runPreviewAcceptance({
      baseUrl: adapterServer.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
    });
    expect(adapterRes.exitCode).toBe(1);
    expect(adapterRes.report.gates.testAdaptersDisabled.passed).toBe(false);
    expect(adapterServer.getStats().tutorTurnsReceived).toBe(0);

    const adjusterServer = await startLocalPreviewServer({ exposeModelAdjusterInHtml: true });
    servers.push(adjusterServer);
    const adjusterRes = await runPreviewAcceptance({
      baseUrl: adjusterServer.baseUrl,
      primaryAuthHeader: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
      secondaryAuthHeader: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
    });
    expect(adjusterRes.exitCode).toBe(1);
    expect(adjusterRes.report.gates.zeroModelAdjusters.passed).toBe(false);
  });

  it('parses CLI flags and formats --help cleanly', () => {
    expect(parseAcceptanceCliArgs(['--help'])).toEqual({ help: true });
    expect(formatAcceptanceHelp()).toContain('--base-url');
    expect(formatAcceptanceHelp()).toContain('24');
    const parsed = parseAcceptanceCliArgs([
      '--base-url',
      'https://preview.introspect.example/',
      '--out-json',
      '/tmp/acc.json',
      '--out-md',
      '/tmp/acc.md',
    ]);
    expect(parsed).toMatchObject({
      baseUrl: 'https://preview.introspect.example',
      outJsonPath: '/tmp/acc.json',
      outMdPath: '/tmp/acc.md',
    });
  });

  it('executes cleanly as a standalone tsx CLI process with primary & secondary env auth without leaking tokens', async () => {
    const server = await startLocalPreviewServer();
    servers.push(server);

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-accept-cli-'));
    tempDirs.push(outDir);
    const outJson = path.join(outDir, 'cli-acceptance.json');
    const outMd = path.join(outDir, 'cli-acceptance.md');

    const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
    const scriptPath = path.resolve(process.cwd(), 'scripts/verify-preview-acceptance.ts');

    const { stdout, stderr } = await execFileAsync(
      tsxBin,
      [
        scriptPath,
        '--base-url',
        server.baseUrl,
        '--out-json',
        outJson,
        '--out-md',
        outMd,
      ],
      {
        env: {
          ...process.env,
          PREVIEW_PRIMARY_AUTH_HEADER: `Authorization: Bearer ${PRIMARY_BEARER_TOKEN}`,
          PREVIEW_SECONDARY_AUTH_HEADER: `Authorization: Bearer ${SECONDARY_BEARER_TOKEN}`,
        },
      }
    );

    expect(stdout).toContain('24-Case Scripted Tutor Acceptance Report');
    expect(stdout).toContain('PASS');
    expect(stdout).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(stdout).not.toContain(SECONDARY_BEARER_TOKEN);
    expect(stderr).not.toContain(PRIMARY_BEARER_TOKEN);
    expect(stderr).not.toContain(SECONDARY_BEARER_TOKEN);
    const parsed = JSON.parse(fs.readFileSync(outJson, 'utf8')) as {
      passed: boolean;
      summary: { totalCases: number; passedCases: number };
    };
    expect(parsed.passed).toBe(true);
    expect(parsed.summary.totalCases).toBe(24);
    expect(parsed.summary.passedCases).toBe(24);
  });

  it('prefers topic-1-3-lesson-3 and tt-1-3-end in discoverCourseTargets on multi-topic Course Home payloads and falls back to the first targets when absent', () => {
    const fullCourseHome = {
      examDomains: [
        {
          domainId: 'domain-1',
          topics: [
            {
              topicId: 'topic-1-1',
              lessons: [
                { lessonId: 'topic-1-1-lesson-1' },
                { lessonId: 'topic-1-1-lesson-2' },
              ],
              topicTests: [{ formId: 'tt-1-1-end' }],
            },
            {
              topicId: 'topic-1-3',
              lessons: [
                { lessonId: 'topic-1-3-lesson-1' },
                { lessonId: 'topic-1-3-lesson-2' },
                { lessonId: 'topic-1-3-lesson-3' },
              ],
              topicTests: [{ formId: 'tt-1-3-mid' }, { formId: 'tt-1-3-end' }],
            },
          ],
        },
      ],
      mockExams: [
        { formId: 'mock-exam-2', isPublished: true },
        { formId: 'mock-exam-1', isPublished: true },
      ],
    };

    expect(discoverCourseTargets(fullCourseHome)).toEqual({
      lessonId: 'topic-1-3-lesson-3',
      topicTestFormId: 'tt-1-3-end',
      mockFormId: 'mock-exam-1',
    });

    const partialCourseHome = {
      examDomains: [
        {
          domainId: 'domain-2',
          topics: [
            {
              topicId: 'topic-2-1',
              lessons: [{ lessonId: 'topic-2-1-lesson-1' }],
              topicTests: [{ formId: 'tt-2-1-end' }],
            },
          ],
        },
      ],
      mockExams: [{ formId: 'mock-exam-2', isPublished: true }],
    };

    expect(discoverCourseTargets(partialCourseHome)).toEqual({
      lessonId: 'topic-2-1-lesson-1',
      topicTestFormId: 'tt-2-1-end',
      mockFormId: 'mock-exam-2',
    });
  });
});
