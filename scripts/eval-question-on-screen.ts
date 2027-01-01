/**
 * The live checks of #159 with the real Tutor model and the shared document index, read only.
 * Start it by hand: --namespace <read namespace> --private-dir <path> --out <new folder outside the
 * repository> [--only quiz,try,number,card,practice]. A grading agent then reads items.jsonl.
 */
import { registerHooks } from 'node:module';
import path from 'node:path';
import { guardOutgoing } from './beginner/outgoing-guard';
import { parseFlags } from './lib/eval-run';
import { UnregisteredEvalSetError, parseExamOption } from './lib/exam-cli';
import { CASES } from './question-on-screen/cases';

/** Never print a key or the index host, even inside an error from a library. */
function withoutSecrets(message: string): string {
  const secrets = [
    process.env.PINECONE_API_KEY,
    process.env.PINECONE_INDEX_HOST?.replace(/^https?:\/\//, ''),
    process.env.LITHOSAI_API_KEY,
  ];
  return secrets.reduce<string>((text, s) => (s ? text.replaceAll(s, '<hidden>') : text), message);
}

async function main() {
  const { switches, values } = parseFlags(process.argv.slice(2), {
    switches: ['--list'],
    values: ['--exam', '--out', '--namespace', '--private-dir', '--only'],
  });
  const exam = parseExamOption(values['--exam']);
  if (exam !== 'ccar-f') {
    throw new UnregisteredEvalSetError(
      exam,
      'question-on-screen',
      'Only "ccar-f" currently has a registered question-on-screen evaluation set.'
    );
  }
  if (switches.has('--list')) return console.log(JSON.stringify(CASES, null, 2));
  if (process.env.CI) throw new Error('Start this test by hand. CI must not call real models.');
  const { PINECONE_API_KEY, PINECONE_INDEX_HOST: indexHost, LITHOSAI_API_KEY } = process.env;
  if (!PINECONE_API_KEY || !indexHost || !LITHOSAI_API_KEY) {
    throw new Error('Set PINECONE_API_KEY, PINECONE_INDEX_HOST and LITHOSAI_API_KEY.');
  }
  const { '--out': out, '--namespace': namespace, '--private-dir': privateDir } = values;
  if (!out || !namespace || !privateDir) {
    throw new Error('Pass --namespace <read namespace> --private-dir <path> --out <new folder>.');
  }
  if (!path.relative(process.cwd(), path.resolve(out)).startsWith('..')) {
    throw new Error('Replies can quote a private test. Choose a folder outside the repository.');
  }

  process.env.INTROSPECT_TEST_ADAPTERS = '1';
  // Match the server's ESM-only WorkOS dependency and server-only guard under tsx.
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@workos-inc/')) {
        return next(specifier, { conditions: [...context.conditions, 'import'] });
      }
      if (specifier.endsWith('server-only')) {
        return next(specifier, { conditions: [...context.conditions, 'react-server'] });
      }
      return next(specifier);
    },
  });
  globalThis.fetch = guardOutgoing(globalThis.fetch, {
    indexHost,
    tutorUrl: process.env.LITHOSAI_BASE_URL || 'https://api.lithosai.cloud/v1',
  });
  const { runCases } = await import('./question-on-screen/run');
  await runCases({
    exam,
    out: path.resolve(out),
    namespace,
    privateDir,
    only: values['--only']?.split(','),
  });
}

main().catch((error) => {
  console.error(withoutSecrets(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
