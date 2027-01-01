import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExamContract } from '@/lib/content/exam-contracts';
import { runEvalBlindCli, type BlindKey } from '../../scripts/eval-blind';
import {
  buildConversationTurnPrompt,
  buildSyntheticMockEvalTools,
  compareDebriefEvalRuns,
  evaluateDebriefReply,
  extractDiscussedQuestionNumbers,
  formatEvalRunMarkdown,
  runDebriefEval,
  runEvalDebriefCli,
} from '../../scripts/eval-debrief';
import {
  formatEvalReportMarkdown,
  parseEvalTutorArgs,
  runEvalTutor,
  type TutorReplyRequest,
} from '../../scripts/eval-tutor';
import { buildEvalSearchDocsTool } from '../../scripts/lib/eval-run';
import {
  readDocsSnapshot,
  selectSnapshotSources,
  snapshotDocs,
} from '../../scripts/lib/eval-sources';
import { UnregisteredEvalSetError } from '../../scripts/lib/exam-cli';
import {
  DEMO_F_TUTOR_EVAL_CASES,
  buildDemoFFlatMockDebriefConversation,
  isUnexpectedOutOfScopeRefusal,
} from './demo-f-eval-set';

describe('demo-f template eval set & multi-exam eval runners (#222)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-f-eval-'));
    vi.stubEnv('LITHOSAI_API_KEY', '');
    vi.stubEnv('PINECONE_API_KEY', '');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('buildEvalSearchDocsTool exam parameterization', () => {
    it('describes and validates demo-f domains and 80-char prefixed skill IDs while keeping ccar-f intact', () => {
      const demoTool = buildEvalSearchDocsTool('demo-f');
      expect(demoTool.description).toContain('Claude Certified Demo – Foundations (DEMO-F v1.0)');
      expect(demoTool.description).toContain('demof-d5');
      expect(demoTool.description).toContain('prefixed skill IDs');

      const demoSchema = demoTool.inputSchema as unknown as {
        safeParse: (input: unknown) => { success: boolean };
      };
      expect(
        demoSchema.safeParse({
          query: 'streaming events',
          examDomain: 'demof-d5',
          taskStatement: 'demof-ts-5-long-prefixed-skill-identifier-under-80-chars',
          productArea: 'anthropic-api',
        }).success
      ).toBe(true);
      expect(
        demoSchema.safeParse({
          query: 'streaming events',
          examDomain: 'd1',
        }).success
      ).toBe(false);

      const afTool = buildEvalSearchDocsTool('ccar-f');
      expect(afTool.description).toContain('CCA-F');
      const afSchema = afTool.inputSchema as unknown as {
        safeParse: (input: unknown) => { success: boolean };
      };
      expect(
        afSchema.safeParse({
          query: 'PreToolUse hooks',
          examDomain: 'd1',
          taskStatement: '1.5',
        }).success
      ).toBe(true);
      expect(
        afSchema.safeParse({
          query: 'PreToolUse hooks',
          examDomain: 'demof-d5',
        }).success
      ).toBe(false);
    });
  });

  describe('eval-tutor with --exam demo-f', () => {
    it('parses --exam demo-f, --namespace, and demo-f domains while rejecting invalid/unknown exams', () => {
      const parsed = parseEvalTutorArgs([
        '--exam',
        'demo-f',
        '--domain',
        'demof-d5',
        '--namespace',
        'demo-f-knowledge-v1',
        '--out',
        'reports/demof-before',
        '--label',
        'before',
      ]);
      expect(parsed.help).toBe(false);
      if (!parsed.help) {
        expect(parsed.options.exam).toBe('demo-f');
        expect(parsed.options.domain).toBe('demof-d5');
        expect(parsed.options.namespace).toBe('demo-f-knowledge-v1');
        expect(parsed.options.contentDir).toContain('demo-f');
      }

      expect(() => parseEvalTutorArgs(['--exam', 'demo-f', '--domain', 'd1'])).toThrow(/--domain/);
      expect(() => parseEvalTutorArgs(['--exam', 'nonexistent-exam'])).toThrow(/Unknown exam/i);
    });

    it('runs all 3 demo-f Tutor cases offline (allowed streaming, own lesson fact, shared lesson framing)', async () => {
      const captured: TutorReplyRequest[] = [];
      const outBase = path.join(tmpDir, 'demof-tutor-before');
      const report = await runEvalTutor(
        {
          exam: 'demo-f',
          contentDir: path.resolve('content/fixtures/demo-f'),
          label: 'before',
          out: outBase,
        },
        {
          generateReply: async (req) => {
            captured.push(req);
            if (req.evalCase.id === 'demof-01-allowed-streaming') {
              return {
                text: 'Consume each streaming event in order and append text deltas into one final assistant turn before checking `stop_reason` [1].',
                ttftMs: 250,
                totalMs: 600,
              };
            }
            if (req.evalCase.id === 'demof-02-own-lesson-fact') {
              return {
                text: 'Never skip the `tool_result` block. Enforce the ten-book checkout limit in server code and return a matching `tool_result` with `is_error: true` naming the rule [1].',
                ttftMs: 280,
                totalMs: 620,
              };
            }
            return {
              text: 'On Claude Certified Demo – Foundations, check `stop_reason` for `tool_use`, `end_turn`, and `max_tokens`, and discard any cut-off reply on `max_tokens` before retrying [1].',
              ttftMs: 290,
              totalMs: 650,
            };
          },
        }
      );

      expect(report.exam).toBe('demo-f');
      expect(report.run.exam).toBe('demo-f');
      expect(report.results).toHaveLength(DEMO_F_TUTOR_EVAL_CASES.length);
      expect(report.summary.passedCases).toBe(3);
      expect(Object.keys(report.summary.byDomain)).toContain('demof-d5');
      expect(Object.keys(report.summary.byDomain)).not.toContain('d1');

      // Case 1: allowed streaming — prompt omits AF §17 out-of-scope rules and reply is not a refusal
      const streamingReq = captured.find((r) => r.evalCase.id === 'demof-01-allowed-streaming')!;
      expect(streamingReq.system).toContain('Claude Certified Demo – Foundations (DEMO-F v1.0)');
      expect(streamingReq.system).not.toMatch(/§\s*17|CCA-F|CCAR-F/);
      const streamingResult = report.results.find((r) => r.caseId === 'demof-01-allowed-streaming')!;
      expect(isUnexpectedOutOfScopeRefusal(streamingResult.responseText)).toBe(false);

      // Case 2: own lesson fact
      const ownReq = captured.find((r) => r.evalCase.id === 'demof-02-own-lesson-fact')!;
      expect(ownReq.system).toContain('Catalog Intake, Patron Cards, Holds, Transfers, and Return Audits');

      // Case 3: shared lesson framing includes shared-chat exam-naming sentence
      const sharedReq = captured.find((r) => r.evalCase.id === 'demof-03-shared-lesson-framing')!;
      expect(sharedReq.system).toContain(
        "This chat is shared with another exam's course. When you say that something is or isn't on the exam, name the exam: Claude Certified Demo – Foundations."
      );

      // Markdown report prints Exam and demo-f domain rows
      const md = formatEvalReportMarkdown(report);
      expect(md).toContain('- **Exam:** `demo-f`');
      expect(md).toContain('| demof-d5 |');
      expect(fs.readFileSync(`${outBase}.md`, 'utf8')).toContain('- **Exam:** `demo-f`');
    });

    it('fails fast for unregistered exams (ccdv-f), missing --namespace on live Pinecone, and cross-exam --resume', async () => {
      await expect(
        runEvalTutor(
          { exam: 'ccdv-f', contentDir: path.resolve('content') },
          { generateReply: async () => ({ text: 'ok', ttftMs: 100, totalMs: 200 }) }
        )
      ).rejects.toThrow(UnregisteredEvalSetError);

      vi.stubEnv('PINECONE_API_KEY', 'pcsk_test_fake');
      await expect(
        runEvalTutor(
          { exam: 'demo-f', contentDir: path.resolve('content/fixtures/demo-f') },
          { generateReply: async () => ({ text: 'ok', ttftMs: 100, totalMs: 200 }) }
        )
      ).rejects.toThrow(/--namespace/i);
      vi.stubEnv('PINECONE_API_KEY', '');

      // Cross-exam --resume refused
      const outBase = path.join(tmpDir, 'resume-check');
      await runEvalTutor(
        {
          exam: 'demo-f',
          contentDir: path.resolve('content/fixtures/demo-f'),
          label: 'before',
          limit: 1,
          out: outBase,
        },
        { generateReply: async () => ({ text: 'Demo reply [1].', ttftMs: 100, totalMs: 200 }) }
      );
      await expect(
        runEvalTutor(
          {
            exam: 'ccar-f',
            contentDir: path.resolve('content'),
            label: 'before',
            limit: 1,
            out: outBase,
            resume: true,
          },
          { generateReply: async () => ({ text: 'AF reply [1].', ttftMs: 100, totalMs: 200 }) }
        )
      ).rejects.toThrow(/exam/);
    });

    it('snapshots demo-f official docs (including unnumbered Exam Guide PDF cutter) and selects with explicit docs-snapshot namespace', async () => {
      const demoContract = getExamContract('demo-f', '1.0');
      const snapshotPath = path.join(tmpDir, 'demo-f-docs.json');
      const pdfHeadingBlock = [
        'Claude Certified Demo – Foundations Exam Guide',
        '',
        '5. Exam Content Outline',
        '',
        'Domain 1: Demo Foundations Core Requests',
        'Construct valid Messages API requests with system instructions and content blocks for Cedarbrook lending services. '.repeat(
          10
        ),
        '',
        'Domain 2: Demo Prompt Clarity & Framing',
        'Separate system instructions from untrusted user input using explicit XML delimiters across lending prompts. '.repeat(
          10
        ),
      ].join('\n');

      const mdPage = `# Handle Tool Calls\n\n## Handling errors with is_error {#handling-errors-with-iserror}\n\n${'Every tool_use block requires a matching tool_result block; set is_error: true when server code rejects a request. '.repeat(12)}`;

      // Verify markdown docs snapshot + selection under exam='demo-f' (explicit 'docs-snapshot' namespace)
      const snapshot = await snapshotDocs(
        ['platform/handle-tool-calls', 'not-in-demof-manifest'],
        snapshotPath,
        (async () => new Response(mdPage)) as typeof fetch,
        { exam: 'demo-f', contract: demoContract }
      );
      expect(snapshot.exam).toBe('demo-f');
      expect(snapshot.chunks.length).toBeGreaterThan(0);
      expect(snapshot.missing.map((m) => m.docSlug)).toEqual(['not-in-demof-manifest']);

      const loaded = await readDocsSnapshot(snapshotPath);
      const selected = await selectSnapshotSources(
        loaded.snapshot,
        [{ type: 'page', docSlug: 'platform/handle-tool-calls' }],
        ['demof-ts-3'],
        { exam: 'demo-f' }
      );
      expect(selected.length).toBeGreaterThan(0);
      expect(selected[0].docSlug).toBe('platform/handle-tool-calls');

      // Snapshot exam mismatch is rejected explicitly
      await expect(
        selectSnapshotSources(
          loaded.snapshot,
          [{ type: 'page', docSlug: 'platform/handle-tool-calls' }],
          ['1.1'],
          { exam: 'ccar-f' }
        )
      ).rejects.toThrow(/Docs snapshot is for exam "demo-f", not "ccar-f"/);

      // Verify unnumbered exam guide PDF cutter works with demo-f's ExamContract
      const { buildUnnumberedExamGuideSpecFromContract, chunkUnnumberedExamGuidePdfText } =
        await import('@/lib/pinecone/chunker');
      const guideEntry = demoContract.corpusManifest.find((e) => e.kind === 'exam_guide_pdf')!;
      const guideChunks = chunkUnnumberedExamGuidePdfText(guideEntry, pdfHeadingBlock, {
        examCode: 'demo-f',
        guideVersion: demoContract.guideVersion,
        contract: demoContract,
        manifest: demoContract.corpusManifest,
        guideSpec: buildUnnumberedExamGuideSpecFromContract(demoContract),
      });
      expect(guideChunks.length).toBeGreaterThan(0);
    });
  });

  describe('eval-debrief with --exam demo-f (flat 70-item Mock Exam)', () => {
    it('omits load_scenario_misses, bounds load_attempt_item to 1..70 / 0..69, and recognizes Q65 in rubric checks', async () => {
      const conv = buildDemoFFlatMockDebriefConversation();
      expect(conv.results.totalItems).toBe(70);
      expect(conv.scenarios).toHaveLength(0);

      const tools = buildSyntheticMockEvalTools(conv);
      expect(Object.keys(tools)).toEqual(['load_attempt_item']);
      expect(tools.load_scenario_misses).toBeUndefined();
      expect(tools.load_attempt_item.description).toContain('1..70');
      expect(tools.load_attempt_item.description).toContain('0..69');

      const schema = tools.load_attempt_item.inputSchema as unknown as {
        safeParse: (input: unknown) => { success: boolean };
      };
      expect(schema.safeParse({ questionNumber: 65 }).success).toBe(true);
      expect(schema.safeParse({ questionNumber: 70 }).success).toBe(true);
      expect(schema.safeParse({ questionNumber: 71 }).success).toBe(false);
      expect(schema.safeParse({ itemPosition: 69 }).success).toBe(true);
      expect(schema.safeParse({ itemPosition: 70 }).success).toBe(false);

      // Late question (> 60) is extracted accurately when maxQuestionNumber = 70
      expect(extractDiscussedQuestionNumbers('In question 65, option A skips server code.', 70)).toEqual([
        65,
      ]);

      // Prompt uses #212 official guide skill names and zero Exam objective N.N
      const turn0Prompt = buildConversationTurnPrompt({
        conversation: conv,
        turnIndex: 0,
        priorAssistantReplies: [],
      });
      expect(turn0Prompt.immutableSystemPrompt).toContain(
        'Claude Certified Demo – Foundations (DEMO-F v1.0)'
      );
      expect(turn0Prompt.immutableSystemPrompt).toContain(
        'Define unambiguous tool schemas and return structured tool errors'
      );
      expect(turn0Prompt.immutableSystemPrompt).not.toContain('load_scenario_misses');
      expect(turn0Prompt.immutableSystemPrompt).not.toMatch(/\bExam\s+objectives?\b/i);

      // Evaluate Turn 1 (Q65) directly and confirm all checks pass
      const q65Eval = evaluateDebriefReply({
        replyText:
          'On question 65, option A is tempting because bold prompt text looks direct, but prompt wording alone cannot guarantee a numeric ten-book cap. Enforcing the quota in server tool code with `is_error: true` keeps every branch checkout consistent [1]. Ready for your next miss?',
        turn: conv.turns[1],
        conversation: conv,
        previousAssistantReply:
          'You missed 5 questions, so let us start with question 21 (4 left after this). You picked option A; what made skipping the tool result feel cleaner?',
      });
      expect(q65Eval.passedAllChecks).toBe(true);
    });

    it('runs offline via runDebriefEval / CLI, refuses cross-exam --compare and unregistered exams', async () => {
      const demoBeforePath = path.join(tmpDir, 'demof-debrief-before.json');
      const demoAfterPath = path.join(tmpDir, 'demof-debrief-after.json');
      const afAfterPath = path.join(tmpDir, 'af-debrief-after.json');

      const beforeRes = await runEvalDebriefCli(
        ['--exam', 'demo-f', '--label', 'before', '--out-json', demoBeforePath],
        {
          generateReply: async ({ turn }) =>
            turn.turnIndex === 0
              ? {
                  text: 'You missed 5 questions, so let us start with question 21 (4 left after this). Option A skips the tool result; what made that choice feel safer?',
                }
              : {
                  text: 'On question 65, option A relies on prompt wording instead of server code. Enforce the ten-book limit in server code and return `is_error: true` [1]. Ready for your next miss?',
                },
        }
      );
      expect(beforeRes.exitCode).toBe(0);
      expect(beforeRes.report?.exam).toBe('demo-f');
      expect(beforeRes.report?.conversations).toHaveLength(1);
      expect(beforeRes.report?.conversations[0].passedAllTurns).toBe(true);
      expect(formatEvalRunMarkdown(beforeRes.report!)).toContain('- Exam: `demo-f`');

      const afterReport = await runDebriefEval({
        exam: 'demo-f',
        label: 'after',
        outJson: demoAfterPath,
        generateReply: async ({ turn }) =>
          turn.turnIndex === 0
            ? {
                text: 'You missed 5 questions—let us begin with question 21 (4 left after this). You chose option A; what drew you to skipping the tool result?',
              }
            : {
                text: 'For question 65, prompt prose in option A cannot enforce a ten-book quota reliably. Put the check in server tool code with `is_error: true` [1]. Want to check the last miss next?',
              },
      });
      expect(afterReport.exam).toBe('demo-f');

      const afReport = await runDebriefEval({
        exam: 'ccar-f',
        label: 'after',
        ids: ['tt-01-d1-opener-triage-and-ask'],
        outJson: afAfterPath,
        generateReply: async () => ({ text: 'Short AF reply [1].' }),
      });

      // Cross-exam comparison refused
      expect(() => compareDebriefEvalRuns(beforeRes.report!, afReport)).toThrow(/different exams/i);

      // Unregistered exam refused immediately
      await expect(runDebriefEval({ exam: 'ccdv-f' })).rejects.toThrow(UnregisteredEvalSetError);

      // Blind packet works cleanly for demo-f Debrief and refuses pairing across exams
      const packetPath = path.join(tmpDir, 'demof-debrief-packet.md');
      const keyPath = path.join(tmpDir, 'demof-debrief-packet.key.json');
      const blindMsg = await runEvalBlindCli([
        '--exam',
        'demo-f',
        '--before',
        demoBeforePath,
        '--after',
        demoAfterPath,
        '--out',
        packetPath,
        '--key',
        keyPath,
        '--seed',
        '42',
      ]);
      expect(blindMsg).toContain('Wrote 1 pairs');
      expect(fs.readFileSync(packetPath, 'utf8')).toContain('Exam: `demo-f`');
      const key = JSON.parse(fs.readFileSync(keyPath, 'utf8')) as BlindKey;
      expect(key.exam).toBe('demo-f');

      // Refuses pairing demo-f before with ccar-f after
      await expect(
        runEvalBlindCli([
          '--before',
          demoBeforePath,
          '--after',
          afAfterPath,
          '--out',
          path.join(tmpDir, 'cross.md'),
        ])
      ).rejects.toThrow(/different exams/i);
    });
  });

  describe('eval-blind with --exam demo-f Tutor runs', () => {
    it('pairs demo-f before/after Tutor runs and refuses mismatched --exam flag', async () => {
      const beforeBase = path.join(tmpDir, 'tutor-before');
      const afterBase = path.join(tmpDir, 'tutor-after');
      const contentDir = path.resolve('content/fixtures/demo-f');

      await runEvalTutor(
        { exam: 'demo-f', contentDir, label: 'before', out: beforeBase },
        { generateReply: async () => ({ text: 'Before demo reply [1].', ttftMs: 120, totalMs: 250 }) }
      );
      await runEvalTutor(
        { exam: 'demo-f', contentDir, label: 'after', out: afterBase },
        { generateReply: async () => ({ text: 'After demo reply [1].', ttftMs: 110, totalMs: 240 }) }
      );

      const packetPath = path.join(tmpDir, 'tutor-packet.md');
      const msg = await runEvalBlindCli([
        '--exam',
        'demo-f',
        '--before',
        `${beforeBase}.json`,
        '--after',
        `${afterBase}.json`,
        '--out',
        packetPath,
        '--seed',
        '9',
      ]);
      expect(msg).toContain('Wrote 3 pairs');
      expect(fs.readFileSync(packetPath, 'utf8')).toContain('Exam: `demo-f`');

      await expect(
        runEvalBlindCli([
          '--exam',
          'ccar-f',
          '--before',
          `${beforeBase}.json`,
          '--after',
          `${afterBase}.json`,
          '--out',
          path.join(tmpDir, 'mismatch.md'),
        ])
      ).rejects.toThrow(/does not match/);
    });
  });
});
