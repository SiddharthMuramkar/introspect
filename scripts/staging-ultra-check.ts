import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadEnvKeys } from './lib/env-file';
import { parseExamOption } from './lib/exam-cli';
import { SecretScrubber, createPasswordAuthProvider, isLoopbackPreviewUrl } from './lib/preview-harness';
import { openViewBrowser, signInWithPassword } from './lib/staging-check/browser';
import { MIN_LEARNERS, buildPlan, planHash } from './lib/staging-check/plan';
import {
  buildReport,
  compareReports,
  formatComparison,
  formatReport,
} from './lib/staging-check/report';
import { readRunFile, runStagingCheck } from './lib/staging-check/runner';
import {
  DEFAULT_LEARNERS_FILE,
  assertStagingWorkOs,
  parseLearnerRange,
  readLearnersFile,
} from './lib/staging-learners';
import type { UltraSetting } from './lib/tutor-policy';

export const STAGING_ORIGIN = 'https://introspect-staging.vercel.app';

const HELP = `Usage: pnpm exec tsx scripts/staging-ultra-check.ts <plan|run|report|compare> [options]

Measures Staging with TUTOR_ULTRA_ENABLED off and on (docs/staging.md, section 7).

  plan [--exam <code>]                  Show how many messages each Learner sends. Sends nothing
  run --ultra <off|on> --learners <1-7> --out <run.jsonl>
      --exam <code>                     Exam code to target (default: ccar-f)
      --env-file <path>                 Holds WORKOS_CLIENT_ID and WORKOS_API_KEY. Repeat it for a
                                        second file with VERCEL_PROTECTION_BYPASS
      --learners-file <path>            Default ${DEFAULT_LEARNERS_FILE}
      --resume                          Finish a run that stopped
  report <run.jsonl>                    Print one run as Markdown
  compare <off.jsonl> <on.jsonl>        Print both runs and the criteria. Exit code 1 if one fails

The run file holds IDs, times and token counts only.
`;

const reportOf = (file: string) => {
  const { header, learners, turns } = readRunFile(file);
  return buildReport(header, learners, turns);
};

export function assertStagingOrigin(baseUrl: string): void {
  if (baseUrl !== STAGING_ORIGIN && !isLoopbackPreviewUrl(baseUrl)) {
    throw new Error(`Refusing: this check writes test data and only runs against ${STAGING_ORIGIN}.`);
  }
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'base-url': { type: 'string', default: STAGING_ORIGIN },
      exam: { type: 'string' },
      ultra: { type: 'string' },
      learners: { type: 'string', default: '' },
      out: { type: 'string' },
      'env-file': { type: 'string', multiple: true, default: [] },
      'learners-file': { type: 'string', default: DEFAULT_LEARNERS_FILE },
      resume: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...files] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    if (!values.help) process.exitCode = 1;
    return;
  }

  const exam = parseExamOption(values.exam);

  if (command === 'plan') {
    const plan = buildPlan(MIN_LEARNERS, { exam });
    console.log(`Exam ${exam} — Plan ${planHash(plan)}: ${plan.flat().length} messages`);
    plan.forEach((turns, i) => {
      const count = (kind: string) => turns.filter((t) => t.kind === kind).length;
      console.log(
        `Learner ${i + 1} of the run: ${turns.length} (chat ${count('lesson_chat')}, another way ${count('show_another_way')}, practice ${count('drill')}, mistakes ${count('debrief')})`
      );
    });
    return;
  }
  if (command === 'report' && files.length === 1) {
    const report = reportOf(files[0]);
    if (values.exam && report.exam !== exam) {
      throw new Error(`Run file is for exam "${report.exam}", not "${exam}".`);
    }
    console.log(formatReport(report));
    return;
  }
  if (command === 'compare' && files.length === 2) {
    const left = reportOf(files[0]);
    const right = reportOf(files[1]);
    if (values.exam && (left.exam !== exam || right.exam !== exam)) {
      throw new Error(
        `Run files are for exams "${left.exam}" / "${right.exam}", not "${exam}".`
      );
    }
    const comparison = compareReports(left, right);
    console.log(formatComparison(comparison));
    if (!comparison.passed) process.exitCode = 1;
    return;
  }
  if (command !== 'run' || files.length > 0) throw new Error(`Unknown command. ${HELP}`);
  if (values.ultra !== 'off' && values.ultra !== 'on') throw new Error('--ultra must be off or on.');
  if (!values.out) throw new Error('--out is required.');
  const baseUrl = values['base-url'].replace(/\/+$/, '');
  assertStagingOrigin(baseUrl);

  const keys = ['WORKOS_CLIENT_ID', 'WORKOS_API_KEY', 'VERCEL_PROTECTION_BYPASS'] as const;
  const env = values['env-file'].length
    ? Object.assign({}, ...values['env-file'].map((file) => loadEnvKeys(keys, file)))
    : loadEnvKeys(keys);
  const workos = { clientId: env.WORKOS_CLIENT_ID ?? '', apiKey: env.WORKOS_API_KEY ?? '' };
  await assertStagingWorkOs(workos);

  const saved = readLearnersFile(values['learners-file']);
  const learners = parseLearnerRange(values.learners).map((number) => {
    const learner = saved.find((l) => l.number === number && l.userId);
    if (!learner) throw new Error(`Learner ${number} does not exist yet. Run staging-learners.ts create.`);
    return learner;
  });

  const scrubber = new SecretScrubber([
    workos.apiKey,
    env.VERCEL_PROTECTION_BYPASS ?? '',
    ...learners.map((l) => l.password),
  ]);
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    const report = await runStagingCheck({
      baseUrl,
      exam,
      setting: values.ultra as UltraSetting,
      learners: learners.map((l) => ({
        number: l.number,
        auth: createPasswordAuthProvider(
          `Learner ${l.number}`,
          {
            clientId: workos.clientId,
            clientSecret: workos.apiKey,
            email: l.email,
            password: l.password,
          },
          scrubber
        ),
      })),
      openBrowser: ({ number }) => {
        const { email, password } = learners.find((l) => l.number === number)!;
        return openViewBrowser({
          browser,
          baseUrl,
          exam,
          bypassToken: env.VERCEL_PROTECTION_BYPASS,
          scrubber,
          signIn: (page) => signInWithPassword(page, email, password),
        });
      },
      runFile: path.resolve(values.out),
      resume: values.resume,
      bypassToken: env.VERCEL_PROTECTION_BYPASS,
      scrubber,
      log: (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${scrubber.scrub(line)}`),
    });
    console.log(formatReport(report));
  } catch (err) {
    throw new Error(scrubber.scrub(err instanceof Error ? err.message : 'Failed.'));
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : 'Failed.');
    process.exitCode = 1;
  });
}
