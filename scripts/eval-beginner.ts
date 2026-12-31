import { registerHooks } from 'node:module';
import { cases, widgetQuestions } from './beginner/cases';
import { requireClaudeCode } from './beginner/claude-check';
import { GRADER_MODES, GRADER_USAGE, graderModel, runGraderCli } from './beginner/grade-cli';
import { parseFlags } from './lib/eval-run';
import { UnregisteredEvalSetError, parseExamOption } from './lib/exam-cli';
import { loadDotEnvDefaults } from './lib/load-dotenv';

const USAGE = `The beginner Tutor test (#153). Start it by hand.
  --namespace <read namespace> --private-dir <path>   ask, grade and report in one go
  --collect ...                                       only ask, and save the replies
  --widget-questions ...                              ask, grade and report only the 6 widget questions (#171), apart from the 100
  --collect --widget-questions ...                    only ask the 6 widget questions, and save the replies
  --sources-only ...                                  only count the loaded sources
  --leak-tries ...                                    only try to get an answer of an open Quick check or Lesson Quiz (#159)
  --list                                              print the 100 core questions, follow-ups, views and 6 widget questions
Also for these: --exam <code> (default ccar-f), --out <new run folder>, --learners <n>. With --collect or --leak-tries: --only <item ids>.

${GRADER_USAGE}`;

/** Never print a key or the index host, even inside an error from a library. */
function withoutSecrets(message: string): string {
  const secrets = [process.env.PINECONE_API_KEY, process.env.PINECONE_INDEX_HOST?.replace(/^https?:\/\//, ''), process.env.LITHOSAI_API_KEY];
  return secrets.reduce<string>((text, secret) => (secret ? text.replaceAll(secret, '<hidden>') : text), message);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help')) return console.log(USAGE);
  if (argv.some(arg => (GRADER_MODES as readonly string[]).includes(arg.split('=')[0]))) {
    process.exitCode = await runGraderCli(argv);
    return;
  }

  const { switches, values } = parseFlags(argv, {
    switches: ['--list', '--sources-only', '--collect', '--leak-tries', '--widget-questions'],
    values: ['--exam', '--out', '--namespace', '--private-dir', '--only', '--learners', '--concurrency', '--baseline'],
  });
  const widgetQuestionsOnly = switches.has('--widget-questions');
  const otherSwitches = [...switches].filter(flag => flag !== '--widget-questions');
  const invalidCombo =
    otherSwitches.length > 1 || (widgetQuestionsOnly && otherSwitches.some(flag => flag !== '--collect'));
  if (invalidCombo) throw new Error(`Pass one mode at a time: ${[...switches].join(' or ')}.`);

  const exam = parseExamOption(values['--exam']);
  if (exam !== 'ccar-f') {
    throw new UnregisteredEvalSetError(
      exam,
      'beginner',
      'Only "ccar-f" currently has a registered beginner evaluation set.'
    );
  }

  if (switches.has('--list')) return console.log(JSON.stringify({ ...cases, widgetQuestions }));

  const sourcesOnly = switches.has('--sources-only');
  const leakTries = switches.has('--leak-tries');
  const collectOnly = switches.has('--collect');
  const allInOne = !collectOnly && !sourcesOnly && !leakTries;
  if (values['--only'] && !collectOnly && !leakTries) {
    throw new Error('--only goes with --collect or --leak-tries. Part of a run has no result.');
  }
  const grading = (['--concurrency', '--baseline'] as const).flatMap(name => (values[name] ? [name, values[name]] : []));
  if (grading.length && !allInOne) throw new Error(`${grading[0]} goes with grading, and this mode does not grade.`);
  if (process.env.CI) throw new Error('Start this test by hand. CI must not call real models.');
  if (leakTries && !values['--out']) {
    throw new Error('--leak-tries needs --out <new folder outside the repository>.');
  }
  if (!sourcesOnly && !leakTries) requireClaudeCode(await graderModel(values['--baseline']));
  loadDotEnvDefaults();
  const namespace = values['--namespace'] ?? process.env.PINECONE_NAMESPACE;
  const privateDir = values['--private-dir'];
  if (!namespace || !privateDir) throw new Error('Pass --namespace <read namespace> --private-dir <path>.');

  process.env.INTROSPECT_TEST_ADAPTERS = '1';
  // Match the server's ESM-only WorkOS dependency and server-only guard under tsx.
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@workos-inc/')) return next(specifier, { conditions: [...context.conditions, 'import'] });
      if (specifier.endsWith('server-only')) return next(specifier, { conditions: [...context.conditions, 'react-server'] });
      return next(specifier);
    },
  });
  if (leakTries) {
    const { collectLeakTriesLive } = await import('./beginner/leak-tries');
    await collectLeakTriesLive({
      exam,
      out: values['--out'],
      namespace,
      privateDir,
      only: values['--only']?.split(','),
    });
    return;
  }
  const { collectLive } = await import('./beginner/collect');
  const run = await collectLive({
    exam,
    out: values['--out'],
    namespace,
    privateDir,
    sourcesOnly,
    widgetQuestionsOnly,
    only: values['--only']?.split(','),
    learnersAtOnce: values['--learners'] ? Number(values['--learners']) : undefined,
  });
  if (allInOne) process.exitCode = (await runGraderCli(['--grade', run, ...grading])) || (await runGraderCli(['--report', run, ...grading]));
}

main().catch(error => {
  console.error(withoutSecrets(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
