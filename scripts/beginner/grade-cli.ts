import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFlags, writeFileAtomic } from '../lib/eval-run';
import { UnregisteredEvalSetError, parseExamOption } from '../lib/exam-cli';
import { answerMarkSummary, checkAnswerMarks, readAnswerMarks } from './answer-mark';
import { GRADER_MODEL } from './claude-check';
import { checkControl, CONTROLS, makeControl, type Control } from './controls';
import { gradeRun } from './grader';
import { pickSample, readAgreement, readAgreements, regradeFile } from './regrade';
import { renderReport } from './report';
import { RUNS_DIR } from './run-files';
import { resolveRunDir } from './saved-run';
import { compare, EXIT, readBaseline, readScoredRun, saveBaseline } from './scores';

export const GRADER_MODES = ['--grade', '--report', '--save-baseline', '--control', '--regrade', '--answer-marks'] as const;

export const BASELINE_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../docs/tutor-eval/beginner-baseline.json'
);

export const GRADER_USAGE = `Start one of these by hand:
  --grade <run>                                 grade the saved replies, or go on after a stop
  --answer-marks <run>                          is there a mark on the sentence that answers the question?
  --report <run> [--out <file>]                 compare with the baseline and write report.md
  --save-baseline <run> <run> <run>             make the average of three runs the baseline
  --control false-sentence|wrong-marks --from <run> [--out <file>]
                                                break a copy of a run; the test has to fail
  --regrade 20 --model <id> --from <run>        let a second model grade a sample again

<run> is a folder, or the name of one in --runs-dir (default ${RUNS_DIR}).
Also: --concurrency <n>, --baseline <file>.
Exit codes add up: 1 no result, 2 questions, 4 conversations, 8 new views, 16 sources, 32 a limit,
64 a control that did not do its work.`;

/** Every run asks for the model that graded the baseline. */
export async function graderModel(baselineFile = BASELINE_FILE): Promise<string> {
  return (await readBaseline(baselineFile))?.graderModel ?? GRADER_MODEL;
}

export interface GraderCliOptions {
  log?: (line: string) => void;
  retryDelayMs?: number;
  /** Tests set this. They put a stand-in `claude` on PATH, so CI calls no model. */
  standIn?: boolean;
}

/** Runs one grading mode and returns the exit code. Throws when it can't start. */
export async function runGraderCli(argv: readonly string[], options: GraderCliOptions = {}): Promise<number> {
  const log = options.log ?? console.log;
  const modes = argv.map((arg) => arg.split('=')[0]).filter((arg) => (GRADER_MODES as readonly string[]).includes(arg));
  if (modes.length !== 1) throw new Error(`Pass exactly one mode.\n${GRADER_USAGE}`);
  const [mode] = modes;
  const { values, runs } = parseArguments(argv);
  if (values['--exam'] !== undefined) {
    const exam = parseExamOption(values['--exam']);
    if (exam !== 'ccar-f') {
      throw new UnregisteredEvalSetError(
        exam,
        'beginner',
        'Only "ccar-f" currently has a registered beginner evaluation set.'
      );
    }
  }
  const refuse = (names: string[]) => {
    const extra = names.find((name) => values[name] !== undefined);
    if (extra) throw new Error(`${extra} does not go with ${mode}.`);
  };
  if (mode !== '--regrade') refuse(['--model']);
  if (mode !== '--control' && mode !== '--regrade') refuse(['--from']);
  if (mode !== '--report' && mode !== '--control') refuse(['--out']);

  const callsModel = mode !== '--report' && mode !== '--save-baseline';
  if (callsModel && process.env.CI && !options.standIn) {
    throw new Error('Start this test by hand. CI must not call real models.');
  }
  const concurrency = Number(values['--concurrency'] ?? 6);
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('--concurrency must be a whole number of at least 1.');

  const dirOf = (run: string) => resolveRunDir(run, values['--runs-dir'] ?? RUNS_DIR);
  const from = () => {
    if (!values['--from']) throw new Error(`${mode} needs --from <run>.`);
    return dirOf(values['--from']);
  };
  const baselineFile = values['--baseline'] ?? BASELINE_FILE;
  const baseline = await readBaseline(baselineFile);
  const grading = {
    model: await graderModel(baselineFile),
    concurrency,
    log,
    retryDelayMs: options.retryDelayMs,
  };

  const writeReport = async (dir: string, control?: Control): Promise<number> => {
    const run = await readScoredRun(dir);
    const verdict = compare(run, baseline);
    const resolvedControl = control ?? CONTROLS.find((name) => name === run.info.control);
    const controlProblem = resolvedControl && !verdict.gaps.length ? checkControl(resolvedControl, run, verdict) : null;
    const report = renderReport({ run, verdict, baseline, agreements: await readAgreements(dir), controlProblem,
      answerMarks: answerMarkSummary(await readAnswerMarks(dir), run.items),
    });
    const files = [path.join(dir, 'report.md'), ...(values['--out'] ? [path.resolve(values['--out'])] : [])];
    for (const file of files) await writeFileAtomic(file, report);
    const exitCode = verdict.exitCode | (controlProblem ? EXIT.brokenControl : 0);
    log(report.slice(0, report.indexOf('\n## ')).trimEnd());
    for (const { label, itemIds } of resolvedControl ? [] : verdict.lower) log(`Lower than before, ${label}: ${itemIds.join(', ')}`);
    log(`Report: ${files.join(', ')} (exit code ${exitCode})`);
    return exitCode;
  };

  switch (mode) {
    case '--grade': {
      const left = await gradeRun(dirOf(values['--grade']!), grading);
      log(left ? `${left} replies have no grade. Start the same command again.` : 'Every reply has a grade.');
      return left ? EXIT.noResult : 0;
    }
    case '--answer-marks': {
      const left = await checkAnswerMarks(dirOf(values['--answer-marks']!), grading);
      log(left ? `${left} replies have no result. Start the same command again.` : 'Every reply has a result.');
      return left ? EXIT.noResult : 0;
    }
    case '--report':
      return writeReport(dirOf(values['--report']!));
    case '--save-baseline': {
      const saved = await saveBaseline(baselineFile, runs.map(dirOf));
      log(`Saved ${baselineFile} from ${saved.runs.map((run) => run.runId).join(', ')}.`);
      return 0;
    }
    case '--control': {
      const control = CONTROLS.find((name) => name === values['--control']);
      if (!control) throw new Error(`--control must be ${CONTROLS.join(' or ')}.`);
      const dir = await makeControl(control, from());
      if (await gradeRun(dir, grading)) return EXIT.noResult;
      return writeReport(dir, control);
    }
    default: {
      const model = values['--model'];
      if (!model) throw new Error('--regrade needs --model <id>.');
      const dir = from();
      const sample = await pickSample(dir, Number(values['--regrade']));
      const left = await gradeRun(dir, { ...grading, model, file: regradeFile(model), only: new Set(sample) });
      if (left) return EXIT.noResult;
      const agreement = await readAgreement(dir, model);
      log(`Both graders agree on ${agreement.agreed} of ${agreement.of} replies. At least 17 of 20 are needed.`);
      for (const d of agreement.different) log(`${d.itemId}: first ${d.first}, second ${d.second}. ${d.reason}`);
      return agreement.enough ? 0 : EXIT.noResult;
    }
  }
}

/** `--save-baseline` takes three values, which the shared flag parser can't read. */
function parseArguments(argv: readonly string[]) {
  const at = argv.indexOf('--save-baseline');
  let rest = [...argv];
  let runs: string[] = [];
  if (at >= 0) {
    const next = argv.findIndex((arg, i) => i > at && arg.startsWith('--'));
    const end = next < 0 ? argv.length : next;
    runs = argv.slice(at + 1, end);
    rest = [...argv.slice(0, at), ...argv.slice(end)];
  }
  const { values } = parseFlags(rest, {
    switches: [],
    values: ['--exam', '--grade', '--report', '--control', '--regrade', '--answer-marks', '--from', '--model', '--out', '--runs-dir', '--baseline', '--concurrency'],
  });
  return { values, runs };
}
